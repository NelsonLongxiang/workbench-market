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
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectSuite, suiteOf, suitesRunIn } from './ci-suite.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** 断言工具：参数顺序是（说明，条件，失败时的细节）。条件必须是布尔值，传成别的（比如把说明和条件写反）一律记失败，不会空过。 */
function makeChecker(log = console.log) {
  const c = { pass: 0, fail: 0 };
  c.ok = (label, cond, detail = '') => {
    const good = cond === true;
    if (good) c.pass++; else c.fail++;
    const why = typeof cond === 'boolean' ? detail : `条件不是布尔值：${typeof cond}`;
    log(`  ${good ? '✓' : '✗'} ${label}${good || !why ? '' : `（${why}）`}`);
  };
  return c;
}
const checker = makeChecker();
const ok = checker.ok;

// 反例：断言工具自己必须会红。故意失败的条件、把说明和条件写反，都要记成失败，否则下面的断言可能全是空跑。
{
  const probe = makeChecker(() => {});
  probe.ok('故意失败', false);
  probe.ok(true, '说明和条件写反');
  probe.ok('说明和条件写反（字符串当条件）', 'identity');
  probe.ok('正常通过', true);
  ok('断言工具会红：故意失败、参数写反、非布尔条件都记失败，正常的记通过', probe.fail === 3 && probe.pass === 1, J(probe));
}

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

// 失败即停：在临时目录里放一份原样的 ci-suite.mjs 和三份夹具（按文件名先后：通过、process.exit(1)、其后一个），
// 用临时套件名跑，不碰真实 scripts/ 下的套件。断言整套退出非 0、日志点名失败脚本、其后的脚本没跑。
{
  const FIX = join(ROOT, 'tmp', `ci-suite-test-${process.pid}`);
  const AFTER_MARK = join(FIX, 'after-ran');
  const tag = '// ci-suite: zz-fail-fast-probe\n';
  try {
    mkdirSync(join(FIX, 'scripts'), { recursive: true });
    copyFileSync(join(ROOT, 'scripts/ci-suite.mjs'), join(FIX, 'scripts/ci-suite.mjs'));
    writeFileSync(join(FIX, 'scripts/a-pass.mjs'), tag + "console.log('probe-a-ran');\n");
    writeFileSync(join(FIX, 'scripts/b-fail.mjs'), tag + 'process.exit(1);\n');
    writeFileSync(join(FIX, 'scripts/c-after.mjs'), tag + `import { writeFileSync } from 'node:fs';\nwriteFileSync(${J(AFTER_MARK)}, 'x');\n`);
    const ff = spawnSync(process.execPath, ['scripts/ci-suite.mjs', 'zz-fail-fast-probe'], { cwd: FIX, encoding: 'utf8' });
    ok('失败即停：某脚本 process.exit(1) 时整套退出非 0', typeof ff.status === 'number' && ff.status !== 0, J({ status: ff.status, signal: ff.signal }));
    ok('失败即停：日志点名失败的脚本', /在 scripts\/b-fail\.mjs 失败/.test(ff.stderr), ff.stderr.slice(-300));
    ok('失败即停：失败前的脚本照常跑过', ff.stdout.includes('probe-a-ran'), ff.stdout.slice(-300));
    ok('失败即停：失败之后的脚本不再跑', !existsSync(AFTER_MARK) && !ff.stdout.includes('=== scripts/c-after.mjs'), ff.stdout.slice(-300));
  } finally {
    rmSync(FIX, { recursive: true, force: true });
  }
}

function J(v) { return JSON.stringify(v); }
function readCi() { return readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'); }
console.log(`\nci-suite-test: ${checker.pass} 过 / ${checker.fail} 败`);
process.exit(checker.fail ? 1 : 0);
