#!/usr/bin/env node
/**
 * #1532 变异测试均衡分片与 LPT 排程单测（scripts/lib/identity-mutation-shard.mjs + identity-seam-mutation.mjs + ci.yml）。
 *
 * 守住零覆盖损失：
 *   1. 全量真实 237 变体在任意 N 分片下构成精确划分（两两互斥、并集等于全量、零遗漏、零重复）；
 *   2. LPT 排序把最慢的套件排在最前，1 号分片预留基线 headroom 后总权重均衡；
 *   3. --shard 与 --skip-baseline 的非法组合一律 fail-closed（退出码 2），不建临时目录；
 *   4. .github/workflows/ci.yml 确实把全部分片 1..N 接进 identity-seam-shard，且同名汇聚作业 identity-seam 依赖它。
 *
 *   node scripts/identity-mutation-shard-test.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assignShard,
  estimateBaselineHeadroom,
  mutantWeight,
  orderMutantsByWeight,
  orderSuitesByWeight,
  parseShardSpec,
  suiteWeight,
} from './lib/identity-mutation-shard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  const good = cond === true;
  if (good) pass++; else fail++;
  const why = typeof cond === 'boolean' ? detail : `条件不是布尔值：${typeof cond}`;
  console.log(`  ${good ? '✓' : '✗'} ${label}${good || !why ? '' : `（${why}）`}`);
};

console.log('一、--shard 参数校验（fail-closed）');
ok('合法 1/4 → { index: 1, total: 4 }', JSON.stringify(parseShardSpec('1/4')) === '{"index":1,"total":4}');
ok('合法 4/4 → { index: 4, total: 4 }', JSON.stringify(parseShardSpec('4/4')) === '{"index":4,"total":4}');
for (const bad of ['', '0/4', '5/4', '1/0', '-1/4', '1/33', 'abc', '1/2/3', null, undefined]) {
  let threw = false;
  try { parseShardSpec(bad); } catch { threw = true; }
  ok(`非法 ${JSON.stringify(bad)} 抛错`, threw);
}

console.log('二、LPT 排序与基线 headroom 估算');
const baseline = [
  'identity-contract-test.mjs',
  'principal-service-test.mjs',
  'principal-fold-test.mjs',
  'identity-seam-smoke.mjs',
  'feishu-login-smoke.mjs',
  'feishu-offboard-smoke.mjs',
  'grants-smoke.mjs',
  'judgment-compare-smoke.mjs',
  'judgment-compare-zero-test.mjs',
];
const orderedBase = orderSuitesByWeight(baseline);
ok('最慢的 judgment-compare-zero-test.mjs 排第 1 位', orderedBase[0] === 'judgment-compare-zero-test.mjs', orderedBase[0]);
ok('其次 feishu-login-smoke.mjs、grants-smoke.mjs', orderedBase[1] === 'feishu-login-smoke.mjs' && orderedBase[2] === 'grants-smoke.mjs', orderedBase.slice(0, 4).join(','));
ok('重排不丢套也不重复', orderedBase.length === baseline.length && new Set(orderedBase).size === baseline.length);
const headroom = estimateBaselineHeadroom(baseline, 2);
ok('2 并发基线 headroom 等于 2×max(slot) = 480', headroom === 480, String(headroom));

console.log('三、真实全量变体的精确划分与负载均衡');
const listOut = execFileSync(process.execPath, [join(HERE, 'identity-seam-mutation.mjs'), '--list'], { encoding: 'utf8' });
const realIds = listOut.trim().split('\n').filter(Boolean).map((l) => l.split('\t')[0]);
const srcText = readFileSync(join(HERE, 'identity-seam-mutation.mjs'), 'utf8');
// 从源码常量映射恢复每个真实变体的套件，用来验证真实权重分布
const CONSTS = {};
for (const m of srcText.matchAll(/\b([A-Z_]+)\s*=\s*'([^']+\.mjs)'/g)) CONSTS[m[1]] = m[2];
const realMutants = [];
for (const m of srcText.matchAll(/\{\s*id:\s*'([^']+)'[^}]*?suites:\s*\[([^\]]+)\]/g)) {
  const suites = m[2].split(',').map((t) => t.trim()).map((t) => t.startsWith("'") ? t.slice(1, -1) : (CONSTS[t] ?? t));
  realMutants.push({ id: m[1], suites });
}
ok(`--list 变体数（${realIds.length}）与源码解析数一致且不少于 200`, realIds.length >= 200 && realIds.length === realMutants.length, `${realIds.length} vs ${realMutants.length}`);

for (const total of [1, 2, 4, 6]) {
  const seen = new Set();
  const counts = [];
  const loads = [];
  for (let i = 1; i <= total; i++) {
    const part = assignShard(realMutants, i, total, { shardOneHeadroom: total > 1 ? headroom : 0 });
    counts.push(part.length);
    let w = i === 1 && total > 1 ? headroom : 0;
    let prev = Infinity;
    let mono = true;
    for (const item of part) {
      if (seen.has(item.id)) ok(`分片 ${total} 无重复 ${item.id}`, false);
      seen.add(item.id);
      const mw = mutantWeight(item);
      if (mw > prev) mono = false;
      prev = mw;
      w += mw;
    }
    ok(`分片 ${i}/${total} 内部按 LPT 非递增排程`, mono);
    loads.push(w);
  }
  ok(`N=${total} 全部分片并集精确覆盖全部 ${realMutants.length} 个变体`, seen.size === realMutants.length && counts.reduce((a, b) => a + b, 0) === realMutants.length, `seen=${seen.size}`);
  const spread = Math.max(...loads) - Math.min(...loads);
  ok(`N=${total} 各分片含基线总权重均衡（极差 ${spread} <= 最重单变体权重）`, spread <= Math.max(...realMutants.map(mutantWeight)), JSON.stringify(loads));
}
ok('空清单分片返回空数组且不抛错', assignShard([], 2, 4, { shardOneHeadroom: headroom }).length === 0);
ok('orderMutantsByWeight 保持确定性（最重变体排第一）', mutantWeight(orderMutantsByWeight(realMutants)[0]) === Math.max(...realMutants.map(mutantWeight)));
ok('未知套件走默认权重', suiteWeight('unknown-future-suite.mjs') === 10);
const ZERO = 'judgment-compare-zero-test.mjs';
ok('判定比对在变体里按见红就停算，基线照整套回放算', mutantWeight({ suites: [ZERO] }) * 4 < suiteWeight(ZERO) && mutantWeight({ suites: [ZERO, 'grants-smoke.mjs'] }) === mutantWeight({ suites: [ZERO] }) + suiteWeight('grants-smoke.mjs') && estimateBaselineHeadroom([ZERO], 2) === 2 * suiteWeight(ZERO));

console.log('四、CLI fail-closed 守卫');
const runCli = (args) => spawnSync(process.execPath, [join(HERE, 'identity-seam-mutation.mjs'), ...args], { encoding: 'utf8', timeout: 5000 });
ok('--help 返回 0 且说明 --shard 与 --skip-baseline', (() => { const r = runCli(['--help']); return r.status === 0 && r.stdout.includes('--shard') && r.stdout.includes('--skip-baseline'); })());
ok('--skip-baseline 不带 --shard 退出码 2', runCli(['--skip-baseline']).status === 2);
ok('--shard 1/4 --skip-baseline 退出码 2（1 号分片禁止跳基线）', runCli(['--shard', '1/4', '--skip-baseline']).status === 2);
ok('--shard 5/4 非法范围退出码 2', runCli(['--shard', '5/4']).status === 2);
ok('--shard bad 格式非法退出码 2', runCli(['--shard', 'bad']).status === 2);

console.log('五、.github/workflows/ci.yml 分片接线核对');
const require = createRequire(join(ROOT, 'server/package.json'));
const workflow = require('yaml').parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const shardJob = workflow.jobs['identity-seam-shard'];
const gateJob = workflow.jobs['identity-seam'];
const matrixShards = shardJob?.strategy?.matrix?.shard;
ok('ci.yml 存在 identity-seam-shard 且 matrix.shard 为 [1,2,3,4]', JSON.stringify(matrixShards) === '[1,2,3,4]', JSON.stringify(matrixShards));
ok('identity-seam-shard 关闭 fail-fast（便于一次看全所有分片结果）', shardJob?.strategy?.['fail-fast'] === false);
const shardRuns = (shardJob?.steps ?? []).map((s) => s.run ?? '').join('\n');
ok('分片 1 跑 --shard 1/4（不带 --skip-baseline）、ci-suite identity 与 seat-sessions-smoke',
  shardRuns.includes('--shard 1/4') && shardRuns.includes('node scripts/ci-suite.mjs identity') && shardRuns.includes('seat-sessions-smoke.mjs'));
ok('分片 2..4 跑 --shard ${{ matrix.shard }}/4 --skip-baseline',
  shardRuns.includes('--shard ${{ matrix.shard }}/4 --skip-baseline'));
ok('同名汇聚作业 identity-seam 保留且 needs identity-seam-shard、if: always()',
  Array.isArray(gateJob?.needs) && gateJob.needs.includes('identity-seam-shard') && gateJob?.if === 'always()');

console.log(`identity-mutation-shard-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
