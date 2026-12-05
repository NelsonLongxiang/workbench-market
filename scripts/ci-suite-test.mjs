#!/usr/bin/env node
/**
 * scripts/ci-suite.mjs 的单测：归属标记怎么认、ci.yml 里跑了哪些套件、收集结果，以及身份套件的存量基线。
 *
 * 基线是改成自动收集那一刻 ci.yml 里串着的 42 个身份脚本：它们必须一直带着归属标记（防止哪个被悄悄摘出 CI）。
 * 新增身份测试只在脚本开头写 `// ci-suite: identity`，不用改这里。
 *
 *   node scripts/ci-suite-test.mjs
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectSuite, suiteOf, suitesRunIn } from './ci-suite.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (cond, label, detail = '') => { if (cond) pass++; else fail++; console.log(`  ${cond ? '✓' : '✗'} ${label}${cond || !detail ? '' : `（${detail}）`}`); };

ok('归属：shebang 后一行、文件第一行都认', suiteOf('#!/usr/bin/env node\n// ci-suite: identity\n') === 'identity' && suiteOf('// ci-suite: identity\nimport x;') === 'identity');
ok('归属：没写、写在注释正文里、前面有空格、大写、超过 20 行都不认',
  suiteOf('') === null && suiteOf(' * ci-suite: identity') === null && suiteOf('  // ci-suite: identity') === null
  && suiteOf('// ci-suite: Identity') === null && suiteOf('\n'.repeat(20) + '// ci-suite: identity') === null);
ok('ci.yml：认出 node scripts/ci-suite.mjs <名>，前缀相同的名字不混', J([...suitesRunIn('run: node scripts/ci-suite.mjs identity > log 2>&1 &\nnode scripts/ci-suite.mjs identity-x')].sort()) === J(['identity', 'identity-x'])
  && suitesRunIn('node scripts/ci-suite.mjs').size === 0);

const BASELINE = [
  "scripts/access-decision-matrix-test.mjs",
  "scripts/access-smoke.mjs",
  "scripts/area-task-test.mjs",
  "scripts/areas-lead-test.mjs",
  "scripts/areas-scope-test.mjs",
  "scripts/areas-test.mjs",
  "scripts/custom-roles-smoke.mjs",
  "scripts/departments-smoke.mjs",
  "scripts/dept-write-stop-test.mjs",
  "scripts/export-reveal-smoke.mjs",
  "scripts/feishu-login-smoke.mjs",
  "scripts/feishu-offboard-smoke.mjs",
  "scripts/grants-smoke.mjs",
  "scripts/identity-contract-test.mjs",
  "scripts/identity-seam-smoke.mjs",
  "scripts/identity-source-timeout-test.mjs",
  "scripts/judgment-compare-smoke.mjs",
  "scripts/judgment-compare-snapshot-test.mjs",
  "scripts/judgment-compare-sweep-test.mjs",
  "scripts/judgment-compare-zero-test.mjs",
  "scripts/judgment-enforce-test.mjs",
  "scripts/judgment-migration-test.mjs",
  "scripts/local-accounts-create-only-test.mjs",
  "scripts/local-accounts-signup-guard-test.mjs",
  "scripts/local-accounts-test.mjs",
  "scripts/local-login-limits-test.mjs",
  "scripts/odoo-offboard-preflight-test.mjs",
  "scripts/ops-retire-owner-pending-test.mjs",
  "scripts/owner-member-closure-test.mjs",
  "scripts/principal-fold-test.mjs",
  "scripts/principal-service-test.mjs",
  "scripts/red-lines-test.mjs",
  "scripts/report-dimensions-test.mjs",
  "scripts/report-governance-proposal-test.mjs",
  "scripts/retired-env-test.mjs",
  "scripts/role-matrix-judgment-test.mjs",
  "scripts/role-presets-test.mjs",
  "scripts/session-persistence-test.mjs",
  "scripts/system-admin-boundary-test.mjs",
  "scripts/team-assistant-mark-test.mjs",
  "scripts/team-node-binding-test.mjs",
  "scripts/teams-smoke.mjs"
];
const collected = collectSuite(ROOT, 'identity');
const missing = BASELINE.filter((f) => !collected.includes(f));
ok(`身份套件：存量基线 ${BASELINE.length} 个脚本都还带着归属标记`, missing.length === 0, J(missing));
ok('身份套件：收集结果按文件名排序、没有重复', J(collected) === J([...new Set(collected)].sort()));
ok('ci.yml 实际跑了身份套件', suitesRunIn(readCi()).has('identity'));

const run = (args) => spawnSync(process.execPath, ['scripts/ci-suite.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
const empty = run(['no-such-suite-x', '--list']);
ok('收集不到脚本直接失败，不空跑成绿', empty.status === 1 && /一个脚本也没收集到/.test(empty.stderr), empty.status);
const bad = run(['Bad_Name']);
ok('套件名写法不对给用法并失败', bad.status === 2 && /用法/.test(bad.stderr), bad.status);
const list = run(['identity', '--list']);
ok('--list 只列出不跑', list.status === 0 && list.stdout.includes(`收集到 ${collected.length} 个脚本`) && !list.stdout.includes('==='), list.status);

function J(v) { return JSON.stringify(v); }
function readCi() { return readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'); }
console.log(`\nci-suite-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
