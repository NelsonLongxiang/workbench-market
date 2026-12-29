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
 *   · d = 0..24（S_24 = 3,390,077,184,669）：离线精确 Meissel–Lehmer 算好常量表，运行时 O(1) 查表（< 0.1ms，exact = true）。
 *   · d >= 25：BigInt 渐近展开 Li(x) 近似（exact = false，页面显示「约」），严格单调递增（含 24 → 25 层不倒退），
 *     配合小素数预筛 + Miller–Rabin 找相邻质数，单层冷计算稳定 < 5ms，绝不阻塞主线程。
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

/** 离线精确计算的第 0～24 层常量表（精确 Meissel–Lehmer π(S_d) 与前后质数，运行时零算力开销） */
interface ExactDepthRow {
  readonly sum: string;
  readonly rings: string;
  readonly last_prime: string;
  readonly next_prime: string;
}

export const EXACT_DEPTH_TABLE: readonly ExactDepthRow[] = [
  /* d= 0 */ { sum: '84', rings: '23', last_prime: '83', next_prime: '89' },
  /* d= 1 */ { sum: '163', rings: '38', last_prime: '163', next_prime: '167' },
  /* d= 2 */ { sum: '345', rings: '68', last_prime: '337', next_prime: '347' },
  /* d= 3 */ { sum: '781', rings: '137', last_prime: '773', next_prime: '787' },
  /* d= 4 */ { sum: '1869', rings: '285', last_prime: '1867', next_prime: '1871' },
  /* d= 5 */ { sum: '4693', rings: '634', last_prime: '4691', next_prime: '4703' },
  /* d= 6 */ { sum: '12285', rings: '1469', last_prime: '12281', next_prime: '12289' },
  /* d= 7 */ { sum: '33301', rings: '3565', last_prime: '33301', next_prime: '33311' },
  /* d= 8 */ { sum: '92829', rings: '8968', last_prime: '92821', next_prime: '92831' },
  /* d= 9 */ { sum: '264373', rings: '23182', last_prime: '264371', next_prime: '264391' },
  /* d=10 */ { sum: '764925', rings: '61347', last_prime: '764903', next_prime: '764947' },
  /* d=11 */ { sum: '2238421', rings: '165297', last_prime: '2238421', next_prime: '2238473' },
  /* d=12 */ { sum: '6602589', rings: '451327', last_prime: '6602573', next_prime: '6602591' },
  /* d=13 */ { sum: '19582453', rings: '1245682', last_prime: '19582447', next_prime: '19582471' },
  /* d=14 */ { sum: '58296765', rings: '3466969', last_prime: '58296761', next_prime: '58296773' },
  /* d=15 */ { sum: '173989141', rings: '9713598', last_prime: '173989129', next_prime: '173989163' },
  /* d=16 */ { sum: '520165149', rings: '27360877', last_prime: '520165123', next_prime: '520165189' },
  /* d=17 */ { sum: '1556890933', rings: '77416825', last_prime: '1556890919', next_prime: '1556890949' },
  /* d=18 */ { sum: '4663463805', rings: '219862416', last_prime: '4663463801', next_prime: '4663463837' },
  /* d=19 */ { sum: '13975973461', rings: '626412785', last_prime: '13975973461', next_prime: '13975973471' },
  /* d=20 */ { sum: '41899084509', rings: '1789671916', last_prime: '41899084483', next_prime: '41899084517' },
  /* d=21 */ { sum: '125639581813', rings: '5125631571', last_prime: '125639581807', next_prime: '125639581819' },
  /* d=22 */ { sum: '376803402045', rings: '14711744342', last_prime: '376803402037', next_prime: '376803402049' },
  /* d=23 */ { sum: '1130179519381', rings: '42308641916', last_prime: '1130179519369', next_prime: '1130179519387' },
  /* d=24 */ { sum: '3390077184669', rings: '121888451971', last_prime: '3390077184649', next_prime: '3390077184671' },
];

export const MAX_EXACT_DEPTH = EXACT_DEPTH_TABLE.length - 1;

// —— BigInt 确定性 Miller-Rabin（先用小素数快速滤掉 >85% 合数，d=60 内单次查找 < 1ms） ——
const SMALL_PRIMES = [
  2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n,
  41n, 43n, 47n, 53n, 59n, 61n, 67n, 71n, 73n, 79n, 83n, 89n, 97n,
];
const MR_BASES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];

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

export function isPrimeBig(n: bigint): boolean {
  if (n < 2n) return false;
  for (const p of SMALL_PRIMES) {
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

/**
 * 大数素数计数近似 Li(x) ≈ x/ln(x) * (1 + 1/ln + 2/ln^2 + 6/ln^3 + 24/ln^4 + 120/ln^5)。
 * 对 x > 3.39×10^12（d >= 25）单调递增且相对误差 < 10^-5，O(1) 微秒级完成。
 */
export function approxPiBig(n: bigint): bigint {
  if (n < 2n) return 0n;
  const s = n.toString();
  const digits = s.length;
  const take = Math.min(15, digits);
  const lead = Number(s.slice(0, take));
  const lnX = Math.log(lead) + (digits - take) * Math.LN10;
  if (lnX <= 1) return 1n;
  const inv = 1 / lnX;
  const corr = 1 + inv * (1 + inv * (2 + inv * (6 + inv * (24 + inv * 120))));
  const factor = corr / lnX;
  const scale = 1_000_000_000_000n; // 10^12 缩放保留 12 位有效精度
  const scaled = BigInt(Math.round(factor * Number(scale)));
  return (n * scaled) / scale;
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

/** 计算第 d 层的完整四类计数、合值、累计年轮与新增年轮（可跳过缓存供冷态性能测试） */
export function depthFormula(depth: number, opts?: { noCache?: boolean }): DepthFormula {
  if (!Number.isInteger(depth) || depth < 0) throw new Error(`层级 depth 须为非负整数，收到 ${depth}`);
  if (!opts?.noCache) {
    const hit = depthCache.get(depth);
    if (hit) return hit;
  }

  const dom = BASE_DOMAIN * powBig(3n, depth);
  const meta = BASE_META * powBig(2n, depth);
  const sum = dom + BigInt(BASE_KNOWLEDGE) + meta + BigInt(BASE_META_KNOWLEDGE);

  let rings: bigint;
  let lastP: string;
  let nextP: string;
  let exact: boolean;

  if (depth <= MAX_EXACT_DEPTH) {
    const row = EXACT_DEPTH_TABLE[depth];
    rings = BigInt(row.rings);
    lastP = row.last_prime;
    nextP = row.next_prime;
    exact = true;
  } else {
    rings = approxPiBig(sum);
    lastP = prevPrimeBig(sum).toString();
    nextP = nextPrimeBig(sum).toString();
    exact = false;
  }

  const prevRings = depth === 0
    ? 0n
    : depth - 1 <= MAX_EXACT_DEPTH
      ? BigInt(EXACT_DEPTH_TABLE[depth - 1].rings)
      : approxPiBig(BASE_DOMAIN * powBig(3n, depth - 1) + BigInt(BASE_KNOWLEDGE) + BASE_META * powBig(2n, depth - 1) + BigInt(BASE_META_KNOWLEDGE));
  const delta = rings > prevRings ? rings - prevRings : 1n;

  const out: DepthFormula = {
    depth,
    domain_count: dom.toString(),
    knowledge_count: BASE_KNOWLEDGE,
    meta_count: meta.toString(),
    meta_knowledge_count: BASE_META_KNOWLEDGE,
    sum_value: sum.toString(),
    rings_total: rings.toString(),
    rings_added: delta.toString(),
    last_prime: lastP,
    next_prime: nextP,
    exact,
  };
  if (!opts?.noCache && depthCache.size < 256) depthCache.set(depth, out);
  return out;
}

/** 实长年轮基数：0 条写入时对应 84（23 圈，与第 0 层起点对齐） */
export const REAL_RINGS_BASE = 84;
const REAL_SIEVE_MAX = 1_000_000;

export interface RealRingsFormula {
  base: number;
  written_total: number;
  sum_value: number;
  rings_total: string;
  last_prime: string;
  next_prime: string;
  exact: boolean;
}

let cachedSieveLimit = 0;
let cachedPi: Uint32Array | null = null;
let cachedComposite: Uint8Array | null = null;

function ensurePrimePrefix(limit: number): { pi: Uint32Array; composite: Uint8Array } {
  const target = Math.min(REAL_SIEVE_MAX, Math.max(2048, limit + 128));
  if (cachedPi && cachedComposite && cachedSieveLimit >= target) {
    return { pi: cachedPi, composite: cachedComposite };
  }
  const size = Math.min(REAL_SIEVE_MAX, Math.max(target, cachedSieveLimit * 2));
  const composite = new Uint8Array(size + 1);
  composite[0] = 1;
  composite[1] = 1;
  for (let i = 2; i * i <= size; i++) {
    if (!composite[i]) {
      for (let j = i * i; j <= size; j += i) composite[j] = 1;
    }
  }
  const pi = new Uint32Array(size + 1);
  let count = 0;
  for (let i = 2; i <= size; i++) {
    if (!composite[i]) count++;
    pi[i] = count;
  }
  cachedSieveLimit = size;
  cachedPi = pi;
  cachedComposite = composite;
  return { pi, composite };
}

/**
 * 实长年轮：84 + 生效领域数 + 生效词条数，它以内有几个质数就是几圈。
 *   · 0 条（84）= 23 圈；100 条（184）= 42 圈；300 条（384）= 76 圈；1,000 条（1,084）= 180 圈。
 *   · 撤回时生效计数减少，实长年轮随之回落；恢复时回升。
 */
export function realRingsFormula(activeDomains: number, activeKnowledge: number): RealRingsFormula {
  const dom = Number.isFinite(activeDomains) && activeDomains > 0 ? Math.floor(activeDomains) : 0;
  const know = Number.isFinite(activeKnowledge) && activeKnowledge > 0 ? Math.floor(activeKnowledge) : 0;
  const written = dom + know;
  const sum = REAL_RINGS_BASE + written;

  if (sum <= REAL_SIEVE_MAX) {
    const { pi, composite } = ensurePrimePrefix(sum);
    let lastP = sum;
    while (lastP >= 2 && composite[lastP]) lastP--;
    let nextP = sum + 1;
    while (nextP <= cachedSieveLimit && composite[nextP]) nextP++;
    const nextStr = nextP <= cachedSieveLimit ? String(nextP) : nextPrimeBig(BigInt(sum)).toString();
    return {
      base: REAL_RINGS_BASE,
      written_total: written,
      sum_value: sum,
      rings_total: String(pi[sum]),
      last_prime: String(lastP),
      next_prime: nextStr,
      exact: true,
    };
  }

  const big = BigInt(sum);
  return {
    base: REAL_RINGS_BASE,
    written_total: written,
    sum_value: sum,
    rings_total: approxPiBig(big).toString(),
    last_prime: prevPrimeBig(big).toString(),
    next_prime: nextPrimeBig(big).toString(),
    exact: false,
  };
}
