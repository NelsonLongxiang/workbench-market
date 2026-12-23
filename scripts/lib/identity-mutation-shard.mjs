/**
 * #1532：身份接缝变异测试的确定性均衡分片与长耗时优先（LPT）排程。
 *
 * 原则：零覆盖损失。
 *   - 任意 N 分片（1..N）构成对全量变体的精确划分（两两互斥、并集等于全量、零遗漏、零重复）；
 *   - 按各套件实测权重从重到轻（LPT）贪心装箱，避免把最慢的套件（judgment-compare-zero-test / feishu-login-smoke / grants-smoke）
 *     扎堆排在队尾拖长墙钟；
 *   - 1 号分片同时承担「没改过的副本」基线与身份单测/对抗组，可按基线权重预留 headroom，使各分片墙钟尽量对齐。
 *
 * 纯函数、无副作用，便于单测验证划分完备性与均衡度。
 */

export const MAX_SHARDS = 32;

/**
 * 各套件在 CI（ubuntu-24.04）上的参考墙钟权重（秒，2026-12-23 按四个分片的日志拟合），用于 LPT 排序与分片均衡。
 * 未列出的套件走默认权重（10 秒）；权重只影响排程顺序与分片均衡，绝不影响跑哪些或判定强度。
 */
export const SUITE_WEIGHT = Object.freeze({
  'judgment-compare-zero-test.mjs': 240,
  'feishu-login-smoke.mjs': 45,
  'grants-smoke.mjs': 42,
  'principal-fold-test.mjs': 15,
  'judgment-compare-smoke.mjs': 15,
  'feishu-offboard-smoke.mjs': 12,
  'local-accounts-test.mjs': 12,
  'system-admin-boundary-test.mjs': 8,
  'portal-access-test.mjs': 7,
  'session-persistence-test.mjs': 6,
  'identity-seam-smoke.mjs': 6,
  'team-assistant-mark-test.mjs': 6,
  'workbench-const-owner-smoke.mjs': 6,
  'judgment-compare-sweep-test.mjs': 5,
  'portal-odoo-session-smoke.mjs': 5,
  'custom-roles-smoke.mjs': 3,
  'role-presets-test.mjs': 2,
  'work-item-views-test.mjs': 2,
  'identity-contract-test.mjs': 2,
  'principal-service-test.mjs': 2,
});

export const DEFAULT_SUITE_WEIGHT = 10;

/** 在变体里比单独跑快的套件：判定比对见到第一条不一致就停，不用把回放跑完（没改过的副本照样跑完，按上面的算）。 */
export const EARLY_STOP_WEIGHT = Object.freeze({ 'judgment-compare-zero-test.mjs': 45 });

export function suiteWeight(script) {
  return SUITE_WEIGHT[script] ?? DEFAULT_SUITE_WEIGHT;
}

export function mutantWeight(mutant) {
  const suites = Array.isArray(mutant?.suites) ? mutant.suites : [];
  if (suites.length === 0) return DEFAULT_SUITE_WEIGHT;
  let total = 0;
  for (const s of suites) total += EARLY_STOP_WEIGHT[s] ?? suiteWeight(s);
  return total;
}

/** 解析 `--shard k/N`（1 <= k <= N <= MAX_SHARDS）；格式非法直接抛错（fail-closed）。 */
export function parseShardSpec(raw) {
  if (typeof raw !== 'string') throw new Error('--shard 需要 <k>/<N> 格式（例如 1/4）');
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw.trim());
  if (!m) throw new Error(`--shard 格式非法：${raw}（应为 <k>/<N>，如 1/4）`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || total > MAX_SHARDS || index < 1 || index > total) {
    throw new Error(`--shard 超出范围：${raw}（要求 1 <= k <= N <= ${MAX_SHARDS}）`);
  }
  return { index, total };
}

/** 按套件权重从重到轻排序（同权重保原序），用于基线并行时把最慢的套件放在第 0 秒启动。 */
export function orderSuitesByWeight(suites) {
  return suites
    .map((script, idx) => ({ script, idx, w: suiteWeight(script) }))
    .sort((a, b) => b.w - a.w || a.idx - b.idx)
    .map((x) => x.script);
}

/** 按变体权重从重到轻排序（同权重保原序），消除并发池尾部拖尾。 */
export function orderMutantsByWeight(mutants) {
  return mutants
    .map((mutant, idx) => ({ mutant, idx, w: mutantWeight(mutant) }))
    .sort((a, b) => b.w - a.w || a.idx - b.idx)
    .map((x) => x.mutant);
}

/**
 * 估算并行跑 baselineSuites 时 1 号分片额外承担的墙钟权重（按 jobs 并发估算，并按 jobs 折算回单工位等价权重）。
 */
export function estimateBaselineHeadroom(baselineSuites, jobs = 2) {
  if (!Array.isArray(baselineSuites) || baselineSuites.length === 0) return 0;
  const slots = Math.max(1, Number(jobs) || 1);
  const loads = new Array(slots).fill(0);
  for (const script of orderSuitesByWeight(baselineSuites)) {
    let minSlot = 0;
    for (let s = 1; s < slots; s++) if (loads[s] < loads[minSlot]) minSlot = s;
    loads[minSlot] += suiteWeight(script);
  }
  const wall = Math.max(...loads);
  return wall * slots;
}

/**
 * 把 mutants 确定性地划分为 total 份并返回第 index 份（1-based），份内按 LPT 重到轻排序。
 * shardOneHeadroom：1 号分片预置的基线等价权重（只在 total > 1 时生效），使 1 号分片少分摊部分变体以对齐墙钟。
 */
export function assignShard(mutants, index, total, options = {}) {
  if (!Array.isArray(mutants)) throw new TypeError('mutants must be an array');
  if (!Number.isInteger(total) || total < 1 || total > MAX_SHARDS) throw new RangeError(`invalid total: ${total}`);
  if (!Number.isInteger(index) || index < 1 || index > total) throw new RangeError(`invalid index: ${index}/${total}`);
  const ordered = orderMutantsByWeight(mutants);
  if (total === 1) return ordered;
  const headroom = Math.max(0, Number(options.shardOneHeadroom) || 0);
  const bins = Array.from({ length: total }, (_, i) => ({ load: i === 0 ? headroom : 0, items: [] }));
  for (const mutant of ordered) {
    let best = 0;
    for (let i = 1; i < total; i++) {
      if (bins[i].load < bins[best].load) best = i;
    }
    bins[best].items.push(mutant);
    bins[best].load += mutantWeight(mutant);
  }
  return bins[index - 1].items;
}
