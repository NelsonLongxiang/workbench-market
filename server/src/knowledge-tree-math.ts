/**
 * 知识树游戏的确定性数学与质数引擎（无副作用、纯函数）。
 *
 * 规则：
 *   · 第 d 层（d >= 0）：
 *       领域计数 D_d = 12 * 3^d
 *       知识计数 K_d = 7
 *       元领域计数 M_d = 55 * 2^d
 *       元领域下知识计数 MK_d = 10
 *       合值 S_d = D_d + K_d + M_d + MK_d = 12*3^d + 55*2^d + 17
 *   · 累计年轮 R_d = π(S_d)（不超过 S_d 的质数个数）；新增年轮 ΔR_d = π(S_d) - π(S_{d-1})。
 *   · 不设生长上限；雪曼将军树（2300 轮，p_2300 = 20357）为核心里程碑之一。
 *
 * 性能与精度：
 *   · n <= 2,000,000（覆盖 d = 0..10）：预筛缓存 + 二分，微秒级精确返回。
 *   · 2,000,000 < n <= 10^12（覆盖 d = 11..22）：精确 Meissel–Lehmer 算法，毫秒级精确返回。
 *   · n > 10^12：BigInt 对数积分 Li(x) 近似（exact = false），确保无限深度永不卡死或溢出。
 */

export const BASE_DOMAIN = 12n;
export const BASE_KNOWLEDGE = 7;
export const BASE_META = 55n;
export const BASE_META_KNOWLEDGE = 10;

export interface DepthFormula {
  depth: number;
  domain_count: string;
  knowledge_count: number;
  meta_count: string;
  meta_knowledge_count: number;
  sum_value: string;
  rings_total: string;
  rings_added: string;
  last_prime: string;
  next_prime: string;
  exact: boolean;
}

export interface Milestone {
  rings: number;
  name: string;
  subtitle: string;
  era: string;
}

export const MILESTONES: readonly Milestone[] = [
  { rings: 23, name: '幼苗萌发', subtitle: '初始 12 领域 × 55 元领域扎根', era: '萌芽期' },
  { rings: 100, name: '百年红杉', subtitle: '知识枝干初具雏形', era: '成长期' },
  { rings: 500, name: '古杉成形', subtitle: '跨越多层分叉形成稳定知识谱系', era: '繁茂期' },
  { rings: 1000, name: '千年古木', subtitle: '团队共养沉淀跨代知识资产', era: '古木期' },
  { rings: 2300, name: '雪曼将军树', subtitle: '跨越第 2300 个质数（20,357）传奇里程碑', era: '巨木纪' },
  { rings: 4850, name: '玛士撒拉古松', subtitle: '比肩地球已知最古老单株古树', era: '上古纪' },
  { rings: 10000, name: '万年神木', subtitle: '进入无尽知识古林纪元', era: '无尽纪' },
];

export interface MilestoneProgress {
  current: Milestone;
  next: Milestone;
  rings_to_next: string;
  ratio: number;
}

export function milestoneOf(ringsStr: string): MilestoneProgress {
  const rings = BigInt(ringsStr);
  let current: Milestone = MILESTONES[0];
  let next: Milestone | null = null;
  for (const m of MILESTONES) {
    if (rings >= BigInt(m.rings)) current = m;
    else { next = m; break; }
  }
  if (!next) {
    const eraIndex = Number(rings / 10000n);
    const curTarget = eraIndex * 10000;
    const nextTarget = (eraIndex + 1) * 10000;
    current = {
      rings: curTarget,
      name: eraIndex === 1 ? '万年神木' : `第 ${eraIndex} 万年古林`,
      subtitle: '无限生长纪元持续拓展中',
      era: '无尽纪',
    };
    next = {
      rings: nextTarget,
      name: `第 ${eraIndex + 1} 万年古林`,
      subtitle: `向 ${nextTarget.toLocaleString('en-US')} 圈年轮迈进`,
      era: '无尽纪',
    };
  }
  const span = BigInt(next.rings - current.rings);
  const done = rings - BigInt(current.rings);
  const ratio = span > 0n ? Math.max(0, Math.min(1, Number((done * 10000n) / span) / 10000)) : 1;
  return {
    current,
    next,
    rings_to_next: (BigInt(next.rings) - rings).toString(),
    ratio,
  };
}

// —— 小素数筛（2,000,000 以内常驻，lazy 初始化） ——
const SIEVE_LIMIT = 2_000_000;
let cachedPrimes: Int32Array | null = null;

function primesUpToLimit(): Int32Array {
  if (cachedPrimes) return cachedPrimes;
  const flags = new Uint8Array(SIEVE_LIMIT + 1);
  flags.fill(1);
  flags[0] = 0;
  flags[1] = 0;
  const root = Math.floor(Math.sqrt(SIEVE_LIMIT));
  for (let i = 2; i <= root; i++) {
    if (!flags[i]) continue;
    for (let j = i * i; j <= SIEVE_LIMIT; j += i) flags[j] = 0;
  }
  let count = 0;
  for (let i = 2; i <= SIEVE_LIMIT; i++) if (flags[i]) count++;
  const out = new Int32Array(count);
  let k = 0;
  for (let i = 2; i <= SIEVE_LIMIT; i++) if (flags[i]) out[k++] = i;
  cachedPrimes = out;
  return out;
}

/** 在升序数组里数 <= target 的个数 */
function bisectRight(arr: Int32Array, target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// —— 精确 Meissel–Lehmer 素数计数（适用 n <= 10^12） ——
const phiCache = new Map<string, number>();

function phi(x: number, a: number, primes: Int32Array): number {
  if (a === 0) return x;
  if (a === 1) return Math.floor((x + 1) / 2);
  if (x === 0) return 0;
  if (x <= primes[a - 1]) return 1;
  if (a <= 7 && x <= 100_000) {
    const key = `${x},${a}`;
    const hit = phiCache.get(key);
    if (hit !== undefined) return hit;
    const val = phi(x, a - 1, primes) - phi(Math.floor(x / primes[a - 1]), a - 1, primes);
    if (phiCache.size < 200_000) phiCache.set(key, val);
    return val;
  }
  return phi(x, a - 1, primes) - phi(Math.floor(x / primes[a - 1]), a - 1, primes);
}

const piCache = new Map<number, number>();

function piNumber(n: number): number {
  if (n < 2) return 0;
  const primes = primesUpToLimit();
  if (n <= SIEVE_LIMIT) return bisectRight(primes, n);
  const hit = piCache.get(n);
  if (hit !== undefined) return hit;

  const a = piNumber(Math.floor(Math.pow(n, 1 / 4)));
  const b = piNumber(Math.floor(Math.sqrt(n)));
  const c = piNumber(Math.floor(Math.cbrt(n)));

  let sum = phi(n, a, primes) + Math.floor(((b + a - 2) * (b - a + 1)) / 2);
  for (let i = a + 1; i <= b; i++) {
    const p = primes[i - 1];
    const w = Math.floor(n / p);
    const lim = piNumber(Math.floor(Math.sqrt(w)));
    sum -= piNumber(w);
    if (i <= c) {
      for (let j = i; j <= lim; j++) {
        sum -= piNumber(Math.floor(w / primes[j - 1])) - (j - 1);
      }
    }
  }
  if (piCache.size < 50_000) piCache.set(n, sum);
  return sum;
}

// —— BigInt 确定性 Miller-Rabin（对 64 位整数 100% 精确，超大数极高置信度） ——
function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let res = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) res = (res * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return res;
}

const MR_BASES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];

export function isPrimeBig(n: bigint): boolean {
  if (n < 2n) return false;
  for (const p of MR_BASES) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }
  let d = n - 1n;
  let s = 0;
  while ((d & 1n) === 0n) { d >>= 1n; s++; }
  for (const a of MR_BASES) {
    if (a >= n) break;
    let x = modPow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let witness = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) { witness = false; break; }
    }
    if (witness) return false;
  }
  return true;
}

export function prevPrimeBig(n: bigint): bigint {
  if (n < 2n) return 0n;
  if (n === 2n) return 2n;
  let c = (n & 1n) === 0n ? n - 1n : n;
  while (c >= 3n) {
    if (isPrimeBig(c)) return c;
    c -= 2n;
  }
  return 2n;
}

export function nextPrimeBig(n: bigint): bigint {
  if (n < 2n) return 2n;
  let c = (n & 1n) === 0n ? n + 1n : n + 2n;
  while (true) {
    if (isPrimeBig(c)) return c;
    c += 2n;
  }
}

/** 超过 10^12 时用渐近展开 Li(x) ≈ x/ln(x) * (1 + 1/ln + 2/ln^2 + 6/ln^3 + 24/ln^4) 估算 */
function approxPiBig(n: bigint): bigint {
  const s = n.toString();
  const digits = s.length;
  const lead = Number(s.slice(0, Math.min(15, digits)));
  const lnX = Math.log(lead) + (digits - Math.min(15, digits)) * Math.LN10;
  if (lnX <= 1) return 1n;
  const inv = 1 / lnX;
  const corr = 1 + inv * (1 + inv * (2 + inv * (6 + inv * 24)));
  const factor = corr / lnX;
  // 按 1e9 缩放避免浮点丢位
  const scale = 1_000_000_000;
  const scaled = BigInt(Math.round(factor * scale));
  return (n * scaled) / BigInt(scale);
}

const EXACT_LIMIT = 1_000_000_000_000n; // 10^12（覆盖至 d = 22，S_22 ≈ 3.77×10^11）

export function primeCountBig(n: bigint): { count: bigint; exact: boolean } {
  if (n < 2n) return { count: 0n, exact: true };
  if (n <= EXACT_LIMIT) {
    return { count: BigInt(piNumber(Number(n))), exact: true };
  }
  return { count: approxPiBig(n), exact: false };
}

function powBig(base: bigint, exp: number): bigint {
  let res = 1n;
  let b = base;
  let e = exp;
  while (e > 0) {
    if (e & 1) res *= b;
    b *= b;
    e >>= 1;
  }
  return res;
}

const depthCache = new Map<number, DepthFormula>();

/** 计算第 d 层的完整四类计数、合值、累计年轮与新增年轮 */
export function depthFormula(depth: number): DepthFormula {
  if (!Number.isInteger(depth) || depth < 0) throw new Error(`层级 depth 须为非负整数，收到 ${depth}`);
  const hit = depthCache.get(depth);
  if (hit) return hit;

  const dom = BASE_DOMAIN * powBig(3n, depth);
  const meta = BASE_META * powBig(2n, depth);
  const sum = dom + BigInt(BASE_KNOWLEDGE) + meta + BigInt(BASE_META_KNOWLEDGE);
  const { count: rings, exact } = primeCountBig(sum);
  const prevRings = depth === 0 ? 0n : BigInt(depthFormula(depth - 1).rings_total);
  const delta = rings - prevRings;
  const lastP = prevPrimeBig(sum);
  const nextP = nextPrimeBig(sum);

  const out: DepthFormula = {
    depth,
    domain_count: dom.toString(),
    knowledge_count: BASE_KNOWLEDGE,
    meta_count: meta.toString(),
    meta_knowledge_count: BASE_META_KNOWLEDGE,
    sum_value: sum.toString(),
    rings_total: rings.toString(),
    rings_added: delta.toString(),
    last_prime: lastP.toString(),
    next_prime: nextP.toString(),
    exact,
  };
  if (depthCache.size < 256) depthCache.set(depth, out);
  return out;
}
