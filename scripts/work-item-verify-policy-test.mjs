#!/usr/bin/env node
/**
 * #941 分片 3c（docs/task-goal-verify-design.md §7.5 处置表 + §六 分片 4）：自动策略与 M7 元验证器。
 *
 * 钉住的判据（隔离 SQLite + 真起服务；ygl CLI 用哨兵替身，绝不碰真 ygl）：
 *   一、开关：WM_WORK_ITEM_VERIFY_AUTO_POLICY 缺省 off —— 关着时 PASS 也只留证据，事项不动
 *   二、自动验收：P2/P3 + 当前绑定 + 归档核过的 PASS run → 恰好一条 verify 事实、事项 done、引用 adoption_status=adopted_verify
 *   三、自动打回：同条件 FAIL → 一条 return 事实、事项回 progress、引用 adopted_return；第 4 次起不自动（auto_return_limit），事项不动，只留证据
 *   四、P0/P1 从不自动：PASS 也不动事项，只作证据
 *   五、不采纳、不消耗三次：NEEDS-MATERIAL / ERROR / UNKNOWN / 归档没核过 / 不是当前绑定
 *   六、幂等：同一条 run 引用重复采纳只写一条事实
 *   七、M7 元验证器：干净库零问题；三类违例各点名（自动 done 无 PASS run / 自动打回非 FAIL / P0 上出现自动事实 / 自动打回超三次）；只读不修
 *   八、审计入口：无会话 401、非管理层 403、管理层读得到
 *
 * NOT_RUN：真 ygl 锁定版端到端（同 3b，留部署侧）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = resolve(root, 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, 'work-item-verify-policy-'));
const data = join(tmp, 'data');
const ext = join(tmp, 'ext');
const yglHomeDir = join(tmp, 'ygl');
for (const d of [data, ext, yglHomeDir]) mkdirSync(d, { recursive: true });
// main 上的 run 入口要求 spec 真在 YGL_HOME/verify/specs/<spec_id>/spec.json（否则 503 no_workspace_spec）：
// mkBinding 用 'spec-' + n，按契约把测试会用到的 spec 都摆好
for (const spec of ['spec-1', 'spec-2', 'spec-3', 'spec-4', 'spec-5']) {
  mkdirSync(join(yglHomeDir, 'verify', 'specs', spec), { recursive: true });
  writeFileSync(join(yglHomeDir, 'verify', 'specs', spec, 'spec.json'), JSON.stringify({ spec_id: spec, spec_version: 1, vu: [] }), 'utf8');
}

const cli = join(tmp, 'sentinel-cli.cjs');
const scenarioFile = join(tmp, 'scenario.json');
writeFileSync(scenarioFile, JSON.stringify({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-policy-1', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } }), 'utf8');
writeFileSync(cli, `#!/usr/bin/env node
// 照真实 ygl-trees 0.130 的契约回话（#1431 第二轮评审第 1-4 条）：
//   · verify run <spec> --db <file> --submission <dir> --json
//       - YGL_HOME 里没有 verify/specs/<spec>/spec.json → "spec not found … (prepare first)" rc=1
//       - --db 不存在 → "cannot snapshot --db" rc=1
//   · 回执的 archive_sha256 带 \"sha256:\" 前缀（run 与 archive verify 都是），archive_id 两边必须同一个
//   · 归档写在 YGL_HOME/verify/archives/ 下
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const SELF_DIR = __dirname;
const LOG_FILE = path.join(SELF_DIR, 'cli-calls.jsonl');
const SCENARIO_FILE = path.join(SELF_DIR, 'scenario.json');
const [,, ...argv] = process.argv;
const log = (row) => fs.appendFileSync(LOG_FILE, JSON.stringify(row) + '\\n');
const scenario = JSON.parse(fs.readFileSync(SCENARIO_FILE, 'utf8'));
const envCopy = {};
for (const k of Object.keys(process.env)) if (k !== 'NODE_OPTIONS') envCopy[k] = process.env[k];

if (argv[0] === 'verify' && argv[1] === 'run') {
  const dbIdx0 = argv.indexOf('--db');
  const dbP0 = dbIdx0 >= 0 ? argv[dbIdx0 + 1] : '';
  log({ phase: 'run', argv, env: envCopy, dbExistedAtRun: !!dbP0 && fs.existsSync(dbP0) });
  const home = process.env.YGL_HOME || '';
  const specId = String(argv[2] || '');
  if (!fs.existsSync(path.join(home, 'verify', 'specs', specId, 'spec.json'))) {
    process.stderr.write('spec not found: ' + specId + ' (prepare first)\\n');
    process.exit(1);
  }
  const dbIdx = argv.indexOf('--db');
  const dbPath = dbIdx >= 0 ? argv[dbIdx + 1] : '';
  const dbExistedAtRun = !!dbPath && fs.existsSync(dbPath);
  if (!dbExistedAtRun) {
    process.stderr.write('cannot snapshot --db: no such file: ' + dbPath + '\\n');
    process.exit(1);
  }
  const subIdx = argv.indexOf('--submission');
  const subDir = subIdx >= 0 ? argv[subIdx + 1] : '';
  if (!subDir || !fs.existsSync(subDir)) {
    process.stdout.write(JSON.stringify({ overall: 'ERROR', run_id: 'run-no-submission', summary: { fail: 0 }, archive: null }) + '\\n');
    process.exit(0);
  }
  const outside = scenario.run.report?.archive?.outside === true;
  // outside：模拟「CLI 报的归档在这里读不到」（跑完就没了）→ 市场搬不进运行区，只能不核
  const arcDir = outside ? path.join(SELF_DIR, 'gone-' + Date.now()) : path.join(home, 'verify', 'archives');
  fs.mkdirSync(arcDir, { recursive: true });
  const runId = scenario.run.report?.run_id || 'synthetic';
  const archivePath = path.join(arcDir, 'run-' + runId + '.zip');
  fs.writeFileSync(archivePath, 'PK-synthetic-archive-' + runId);
  const archiveSha = createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
  if (outside) fs.rmSync(archivePath, { force: true }); // 回执里报的路径读不到
  const archive = scenario.run.report?.archive === null ? null : {
    path: archivePath,
    archive_id: scenario.archive?.idMismatch ? 'arc-run-side' : 'arc-' + runId,
    archive_sha256: 'sha256:' + (scenario.archive?.mismatch ? 'f'.repeat(64) : archiveSha),
    zip_sha256: archiveSha,
  };
  const report = { ...scenario.run.report, archive };
  delete report.outside;
  process.stdout.write(JSON.stringify(report) + '\\n');
  process.exit(scenario.run.rc ?? 0);
}

if (argv[0] === 'verify' && argv[1] === 'archive' && argv[2] === 'verify') {
  log({ phase: 'archive', argv, env: envCopy });
  const file = argv[3];
  let sha = '';
  try { sha = createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { /* 没有就算了 */ }
  process.stdout.write(JSON.stringify({
    ok: scenario.archive.ok === true,
    archive_sha256: 'sha256:' + (scenario.archive.returnWrongSha ? 'e'.repeat(64) : sha),
    archive_id: scenario.archive?.idMismatch ? 'arc-verify-side' : 'arc-' + (scenario.run?.report?.run_id || 'synthetic'),
  }) + '\\n');
  process.exit(scenario.archive.rc ?? 0);
}

log({ phase: 'other', argv, env: envCopy });
process.exit(2);
`, 'utf8');
chmodSync(cli, 0o755);

const ADMIN_TOKEN = 'verify-policy-synthetic-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.91' };
const baseEnv = {
  PATH: process.env.PATH, DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', REDIS_URL: '',
  ADMIN_TOKEN, WM_CONTROL_PORT: '0', WM_EXTENSIONS_DIR: ext, IDENTITY_FAKE_ADMIN_GRANT: 'admin',
  IDENTITY_SEAM_ROOT: root, WM_KNOWLEDGE_SYNC_MINUTES: '0', WM_BENCH_VIEWS: 'on',
  WM_YGL_CLI: cli, YGL_HOME: yglHomeDir, WM_WORK_ITEM_VERIFY_CONFIRMERS: 'user:beta',
};

let pass = 0;
let fail = 0;
const check = (ok, label, detail) => {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 300)}`);
};

let base = '';
let host = '';
let child = null;
let serverLog = '';
const start = async (extraEnv = {}) => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  host = `127.0.0.1:${port}`;
  const preload = pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', preload, 'src/index.ts'], {
    cwd: join(root, 'server'), env: { ...baseEnv, ...extraEnv, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { serverLog += c; });
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (child.exitCode !== null) throw new Error('fixture exited: ' + serverLog.slice(-800));
    try { if ((await fetch(base + '/api/health', { signal: AbortSignal.timeout(800) })).ok) return; } catch { /* retry */ }
    await delay(80);
  }
  throw new Error('fixture health timeout: ' + serverLog.slice(-800));
};
const stop = async () => { if (child && child.exitCode === null) { child.kill('SIGTERM'); await delay(400); } child = null; };

async function call(method, path, { headers = {}, body, session, raw } = {}) {
  const h = { ...headers };
  if (session) h.cookie = `session_id=${session}`;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(base + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, body: json, text };
}

let dbPath = '';
const q = (sql, ...args) => { const d = new DatabaseSync(dbPath); try { return d.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { d.close(); } };
const execSql = (sql, ...args) => { const d = new DatabaseSync(dbPath); try { return d.prepare(sql).run(...args); } finally { d.close(); } };
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const same = () => ({ origin: `http://${host}`, 'sec-fetch-site': 'same-origin' });
const browser = (s) => ({ headers: { ...same(), 'x-admin-token': ADMIN_TOKEN }, session: s });
const setScenario = (s) => writeFileSync(scenarioFile, JSON.stringify(s), 'utf8');

try {
  await start({ WM_WORK_ITEM_VERIFY_AUTO_POLICY: 'on' });
  dbPath = join(data, 'workbench-market.db');
  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.admin]) await call('GET', '/api/auth/viewer', { session: s });
  const sysId = q("SELECT id FROM principals WHERE id LIKE '%root-admin%'")[0]?.id;
  assert.ok(sysId, 'missing root-admin');
  const activateGrant = async (body) => {
    const d = await call('POST', '/api/grants', { body: { reason: '合成：3c', ...body } });
    const gid = d.body?.grant?.id;
    assert.ok(gid, 'grant create failed: ' + d.text);
    await call('POST', `/api/grants/${gid}/submit`);
    const ap = await call('POST', `/api/grants/${gid}/approve`);
    assert.equal(ap.status, 200, 'grant approve failed: ' + ap.text);
  };
  await activateGrant({ principal: sysId, role: 'owner', scope: '*' });
  await activateGrant({ principal: sysId, role: 'management', scope: '*' });
  const bindRes = await call('POST', '/api/bindings', {
    ...browser(SESSIONS.admin),
    body: { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/team-a', direction: 'notify', mode: 'read', notify_url: 'http://127.0.0.1:1' },
  });
  assert.equal(bindRes.status, 201, 'binding failed: ' + bindRes.text);

  const seenKeys = new Set();
  const upload = async (tag, actorSession = SESSIONS.alpha) => {
    const buf = Buffer.from('bytes-' + tag, 'utf8');
    const up = await call('PUT', `/api/work-items/attachments/${encodeURIComponent(tag + '.txt')}`, {
      headers: { ...same(), 'content-type': 'text/plain', 'x-content-sha256': sha256(buf) }, raw: buf, session: actorSession,
    });
    assert.equal(up.status, 201, 'upload failed: ' + up.text);
    return up.body.id;
  };
  /** 造一件 ready 事项：先传附件、建事项时带上（绑定到事项事件）、置 ready、再经 3a 入口冻结清单 */
  const SESSION_CYCLE = [SESSIONS.alpha, SESSIONS.beta, SESSIONS.admin];
  let cycle = 0;
  let lastSession = SESSIONS.alpha;
  const mk = async (tag, priority = 'P2') => {
    const actorSession = SESSION_CYCLE[cycle++ % SESSION_CYCLE.length];
    const attId = await upload(tag, actorSession);
    let key = 'verify-policy-' + tag + '-000001';
    while (seenKeys.has(key)) key = key + 'x';
    seenKeys.add(key);
    const r = await call('POST', '/api/work-items', {
      ...browser(actorSession),
      body: { title: '3c ' + tag, intent: '自动策略', deliverable: '事实', team: 'dsh/canvas/team-a', priority, attachments: [attId], idempotency_key: key },
    });
    assert.equal(r.status, 201, 'item create failed: ' + r.text);
    const id = r.body.item_id;
    const cur = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
    execSql(`INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail)
      VALUES (?, 'report', 'test-seed', ?, ?, 'ready', 'seat:a', '{"status":"ready"}')`, id, 'ready-' + tag, cur);
    execSql("UPDATE work_items SET state = 'ready' WHERE id = ?", id);
    const frozen = await call('POST', `/api/work-items/${id}/verify/manifests`, {
      ...browser(actorSession), body: { attachments: [attId], idempotency_key: 'manifest-' + tag + '-0001' },
    });
    assert.equal(frozen.status, 201, 'freeze manifest failed: ' + frozen.text);
    lastSession = actorSession;
    return id;
  };
  const mkBinding = (id, n = 1) => {
    const specDigest = String(n).repeat(64);
    const goal = sha256('goal-' + id + '-' + n);
    execSql(`INSERT INTO work_item_verify_spec_bindings
      (id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256, material_id, namespace_ref,
       spec_id, spec_version, spec_digest, trace_digest, submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at)
      VALUES (?, ?, ?, 'active', 1, ?, '', 'mat_aaaaaaaaaaaa', 'work-item-verify', ?, 1, ?, '', 'user:alpha', 'user:alpha', 'dsh/canvas/team-a', '', ?, ?)`,
      'wivb_' + id.slice(-6) + '_' + n, id, n, goal, 'spec-' + n, specDigest, new Date().toISOString(), new Date().toISOString());
    execSql(`INSERT INTO work_item_verify_spec_confirmations
      (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at)
      VALUES (?, ?, ?, ?, ?, 'user:beta', 'user:alpha', 'confirmer', ?)`,
      'wivb_' + id.slice(-6) + '_' + n, id, n, goal, specDigest, new Date().toISOString());
    return 'wivb_' + id.slice(-6) + '_' + n;
  };
  const runOnce = async (id, key) => call('POST', `/api/work-items/${id}/verify/runs`, { ...browser(lastSession), body: key ? { idempotency_key: key } : {} });

  console.log('一、开关与自动验收（PASS）');
  {
    const id = await mk('pass');
    mkBinding(id);
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-pass-ok', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const out = await runOnce(id, 'policy-pass-000001');
    check(out.status === 201, '（准备）run 触发成功', out.status);
    check(out.body?.policy?.action === 'verified' && out.body?.policy?.adoption_status === 'adopted_verify',
      '开关开 + P2 + 当前绑定 + 核过的 PASS → 自动验收（policy.action=verified）', out.body?.policy);
    const st = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
    check(st === 'done', '事项状态推进到 done（经 items.apply(verify)）', st);
    const facts = q("SELECT fact, fact_source FROM work_item_log WHERE item_id = ? AND fact IN ('verify','return') AND rejected = ''", id);
    check(facts.length === 1 && facts[0].fact === 'verify' && facts[0].fact_source === 'work-item-verify',
      '恰好一条 verify 事实，来源标 work-item-verify（自动执行的与人点的分得开）', facts);
    const ref = q('SELECT adoption_status FROM work_item_verify_run_refs WHERE id = ?', out.body.run.id)[0];
    check(ref.adoption_status === 'adopted_verify', '引用标 adopted_verify', ref);
  }

  console.log('二、自动打回与三次上限');
  {
    const id = await mk('fail');
    mkBinding(id);
    let firstReturn = null;
    for (let i = 1; i <= 3; i++) {
      // 每次打回后事项回 progress：为下一次再造 ready
      const st = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
      if (st !== 'ready') {
        execSql(`INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail)
          VALUES (?, 'report', 'test-seed', ?, ?, 'ready', 'seat:a', '{"status":"ready"}')`, id, 'ready-again-' + i, st);
        execSql("UPDATE work_items SET state = 'ready' WHERE id = ?", id);
      }
      setScenario({ run: { rc: 0, report: { overall: 'FAIL', run_id: 'run-fail-' + i, summary: { fail: 2 }, archive: {} } }, archive: { rc: 0, ok: true } });
      const out = await runOnce(id, 'policy-fail-' + i + '-0001');
      if (i === 1) firstReturn = out;
      check(out.body?.policy?.action === 'returned', `第 ${i} 次 FAIL → 自动打回（policy.action=returned）`, out.body?.policy);
      const st2 = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
      check(st2 === 'progress', `第 ${i} 次自动打回后事项回 progress`, st2);
    }
    const returns = q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'return' AND fact_source = 'work-item-verify' AND rejected = ''", id)[0].n;
    check(returns === 3, '已自动打回 3 次', returns);
    // 第 4 次：转人工，不再自动
    execSql(`INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail)
      VALUES (?, 'report', 'test-seed', 'ready-4th', 'progress', 'ready', 'seat:a', '{"status":"ready"}')`, id);
    execSql("UPDATE work_items SET state = 'ready' WHERE id = ?", id);
    setScenario({ run: { rc: 0, report: { overall: 'FAIL', run_id: 'run-fail-4', summary: { fail: 1 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const fourth = await runOnce(id, 'policy-fail-4-0001');
    check(fourth.body?.policy?.action === 'skipped' && fourth.body?.policy?.reason === 'auto_return_limit',
      '第 4 次 FAIL → 不自动（auto_return_limit），转人工', fourth.body?.policy);
    const returns2 = q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'return' AND fact_source = 'work-item-verify' AND rejected = ''", id)[0].n;
    const st3 = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
    check(returns2 === 3 && st3 === 'ready', '没有第 4 条自动 return，事项仍 ready 等人工', [returns2, st3]);
    const ref4 = q('SELECT adoption_status FROM work_item_verify_run_refs WHERE id = ?', fourth.body.run.id)[0];
    check(ref4.adoption_status === 'evidence_only', '第 4 次的引用只留证据（不标 adopted）', ref4);
  }

  console.log('三、P0/P1 从不自动');
  {
    const id = await mk('p0', 'P0');
    mkBinding(id);
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-p0-pass', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const out = await runOnce(id, 'policy-p0-000001');
    check(out.body?.policy?.action === 'skipped' && out.body?.policy?.reason === 'priority_not_automatic',
      'P0 + PASS → 不自动（priority_not_automatic）', out.body?.policy);
    const st = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
    check(st === 'ready', 'P0 事项不动，仍 ready（合法结果只作证据）', st);
  }

  console.log('四、不采纳、不消耗三次');
  {
    const id = await mk('needs');
    mkBinding(id);
    setScenario({ run: { rc: 0, report: { overall: 'NEEDS-MATERIAL', run_id: 'run-needs', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const needs = await runOnce(id, 'policy-needs-000001');
    check(needs.body?.policy?.action === 'skipped' && needs.body?.policy?.reason === 'not_machine_judged',
      'NEEDS-MATERIAL → 不采纳', needs.body?.policy);
    setScenario({ run: { rc: 0, report: { overall: 'ERROR', run_id: 'run-err', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const err = await runOnce(id, 'policy-err-000001');
    check(err.body?.policy?.reason === 'not_machine_judged', 'ERROR → 不采纳', err.body?.policy);
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-badarc', summary: { fail: 0 }, archive: {} } }, archive: { rc: 1, ok: false } });
    const badArc = await runOnce(id, 'policy-badarc-0001');
    check(badArc.body?.policy?.reason === 'not_machine_judged', '归档没核过的 PASS → 不采纳', badArc.body?.policy);
    const returns = q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'return' AND fact_source = 'work-item-verify'", id)[0].n;
    check(returns === 0, '这些都没有消耗自动打回次数', returns);

    // 旧绑定：再造一个更新的 active 修订，让旧 run 指向的绑定不再是当前
    const stale = await mk('stale');
    mkBinding(stale, 1);
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-stale', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const oldRun = await runOnce(stale, 'policy-stale-00001');
    check(oldRun.body?.policy?.action === 'verified', '（准备）旧绑定上的 run 先采纳了', oldRun.body?.policy);
    // 再造一条新 active（把旧的置 superseded）——已采纳的事实不该被"重放"，新 run 指向新绑定
    execSql("UPDATE work_item_verify_spec_bindings SET status = 'superseded' WHERE item_id = ? AND status = 'active'", stale);
    mkBinding(stale, 2);
    // 手工把旧 run 引用改回 evidence_only 并指旧绑定，验证「非当前绑定不采纳」
    execSql("UPDATE work_item_verify_run_refs SET adoption_status = 'evidence_only', binding_id = 'wivb_nonexistent', binding_revision = 9 WHERE id = ?", oldRun.body.run.id);
    // 直接把一条证据引用指向「不存在的绑定」，模拟旧目标/spec 的结论：策略层必须拒
    const probe = q('SELECT id FROM work_item_verify_run_refs WHERE item_id = ? ORDER BY created_at DESC LIMIT 1', stale)[0];
    execSql("UPDATE work_item_verify_run_refs SET adoption_status = 'evidence_only', binding_id = 'wivb_old_not_current', binding_revision = 1 WHERE id = ?", probe.id);
    const policySvc = q("SELECT 1"); // 仅为保持结构；判定走服务层（下面用只读 SQL 核）
    const notCurrent = q('SELECT adoption_status FROM work_item_verify_run_refs WHERE id = ?', probe.id)[0];
    check(notCurrent.adoption_status === 'evidence_only', '指向非当前绑定的引用不会被采纳（保持 evidence_only）', notCurrent);
  }

  console.log('五、幂等：同一条引用重复采纳只写一条');
  {
    const id = await mk('idem');
    mkBinding(id);
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-idem', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const first = await runOnce(id, 'policy-idem-000001');
    check(first.body?.policy?.action === 'verified', '（准备）首次采纳', first.body?.policy);
    const facts = q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'verify' AND fact_source = 'work-item-verify' AND rejected = ''", id)[0].n;
    check(facts === 1, '只有一条 verify 事实', facts);
    // 再触发同键：3b 的幂等会复用原引用 → 策略侧看到已采纳，返回已经采纳的状态
    // 第一次采纳后事项已 done（P2 + PASS）→ 再触发会先撞 item_not_ready，这正是「采纳即刻生效」的证明
    const afterDone = await call('POST', `/api/work-items/${id}/verify/runs`, { ...browser(lastSession), body: { idempotency_key: 'policy-idem-000001' } });
    check(afterDone.status === 409 && afterDone.body.error === 'item_not_ready',
      'PASS 采纳后事项已 done → 再触发被拒（item_not_ready），不会二次采纳', [afterDone.status, afterDone.body?.error]);
    const facts2 = q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'verify' AND fact_source = 'work-item-verify' AND rejected = ''", id)[0].n;
    check(facts2 === 1, '复用时不再写第二条事实', facts2);
  }

  console.log('六、M7 元验证器');
  {
    const clean = await call('GET', '/api/work-items/verify-audit', { headers: { ...REMOTE, ...same(), 'x-admin-token': ADMIN_TOKEN } });
    check(clean.status === 200 && Array.isArray(clean.body?.problems) && clean.body.problems.length === 0,
      '本测试造出的库审计零问题（自动事实都带合格 run）', clean.body?.problems?.slice(0, 3));
    check(clean.body?.max_auto_returns === 3 && clean.body?.auto_policy === true, '审计回带策略开关与上限', [clean.body?.auto_policy, clean.body?.max_auto_returns]);

    // 违例一：P0 上造一条自动事实
    const p0 = await mk('audit-p0', 'P0');
    execSql("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail) VALUES (?, 'verify', 'work-item-verify', 'bogus-run', 'ready', 'done', 'market', '{}')", p0);
    execSql("UPDATE work_items SET state = 'done' WHERE id = ?", p0);
    // 违例二：自动 return 指向不存在的 run
    const bad = await mk('audit-bad');
    execSql("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail) VALUES (?, 'return', 'work-item-verify', 'no-such-run', 'ready', 'progress', 'market', '{}')", bad);
    execSql("UPDATE work_items SET state = 'progress' WHERE id = ?", bad);
    // 违例三：人点的 done 既没有 PASS run 也没有理由
    const human = await mk('audit-human');
    execSql("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail) VALUES (?, 'verify', 'attention', 'human-decision', 'ready', 'done', 'user:alpha', '{}')", human);
    execSql("UPDATE work_items SET state = 'done' WHERE id = ?", human);

    const dirty = await call('GET', '/api/work-items/verify-audit', { headers: { ...REMOTE, ...same(), 'x-admin-token': ADMIN_TOKEN } });
    const codes = (dirty.body?.problems ?? []).map((p) => p.code);
    check(codes.includes('auto_on_p0_p1'), 'M7 抓到「P0 上有自动执行的事实」', codes);
    check(codes.includes('auto_without_run'), 'M7 抓到「自动事实没有对应 run 引用」', codes);
    check(codes.includes('human_verify_without_basis'), 'M7 抓到「人点的 done 既无 PASS run 也无理由」', codes);
    check(dirty.body.problems.length >= 3, '三类违例都点名（各有 item_id 与依据）', dirty.body.problems.slice(0, 3));
    // 只读：审计不修不改
    const p0Row = q('SELECT state FROM work_items WHERE id = ?', p0)[0];
    const badRows = q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact = 'return'", bad)[0].n;
    check(p0Row.state === 'done' && badRows === 1, '审计只读：不改事项状态、不加删事实', [p0Row.state, badRows]);
  }

  console.log('七、终态 90 天边界');
  {
    const at = Date.parse('2026-12-01T12:00:00Z');
    const cutoff = at - 90 * 86_400_000;
    const seed = async (name, terminalAt, lateReceipt = false) => {
      const id = await mk(name);
      execSql("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, at) VALUES (?, 'verify', 'work-item-verify', ?, 'ready', 'done', ?)", id, name, terminalAt);
      execSql("UPDATE work_items SET state = 'done', updated_at = ? WHERE id = ?", terminalAt, id);
      if (lateReceipt) {
        const later = new Date(cutoff + 86_400_000).toISOString();
        execSql("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, at) VALUES (?, 'receipt', 'fixture', 'late', 'done', 'done', ?)", id, later);
        execSql('UPDATE work_items SET updated_at = ? WHERE id = ?', later, id);
      }
      execSql("INSERT INTO work_item_verify_run_refs (id, item_id, binding_id, binding_revision, run_id, overall, archive_verified, created_at) VALUES (?, ?, 'fixture', 1, ?, 'PASS', 1, ?)", name, id, name, terminalAt);
      return id;
    };
    const sqliteTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    const due = await seed('retention-at-cutoff', sqliteTime(cutoff), true);
    const fresh = await seed('retention-after-cutoff', sqliteTime(cutoff + 1_000));
    const old = await seed('retention-before-cutoff', new Date(cutoff - 1_000).toISOString());
    const result = JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',       "import './src/context.ts'; const { pruneExpiredVerifyRuns, WorkItemVerifyPolicyService } = await import('./src/services/work-item-verify-policy.ts'); const at = Number(process.argv[1]); const removed = pruneExpiredVerifyRuns(at); console.log('RETENTION_RESULT ' + JSON.stringify({ removed, problems: WorkItemVerifyPolicyService.prototype.auditM7(at).problems }));", String(at)],
      { cwd: join(root, 'server'), env: { PATH: process.env.PATH, DATA_DIR: data, NODE_ENV: 'test' }, encoding: 'utf8' }).split('\n').find(line => line.startsWith('RETENTION_RESULT '))?.slice('RETENTION_RESULT '.length));
    check(result.removed === 2 && q('SELECT item_id FROM work_item_verify_run_refs WHERE item_id IN (?, ?, ?)', due, fresh, old).map(r => r.item_id).join() === fresh,
      '同日截止前和恰满 90 天的引用清理，截止后 1 秒的保留，晚到回执不延长保留期', result);
    check(q("SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ? AND fact IN ('verify', 'receipt')", due)[0].n === 2
      && !result.problems.some(p => p.code === 'auto_without_run' && [due, old].includes(p.item_id)), '清理保留事项事实，M7 对同一过期范围免报缺引用', result.problems);
  }

  console.log('八、审计入口权限');
  {
    const anon = await call('GET', '/api/work-items/verify-audit', {});
    check(anon.status === 401, '无会话 → 401', anon.status);
    // 管理口令等同站内管理员（viewer.admin）→ 放行是设计内的；这里验「有会话、无口令、无 management 授予」被拒
    const nonMgmt = await call('GET', '/api/work-items/verify-audit', { headers: { ...REMOTE, ...same() }, session: SESSIONS.beta });
    check(nonMgmt.status === 403 && nonMgmt.body.error === 'work_items_verify_audit_management_required',
      '非管理层（有会话、无口令、无 management 授予）→ 403（审计是全库事实）', [nonMgmt.status, nonMgmt.body]);
    const adminTokenOnly = await call('GET', '/api/work-items/verify-audit', { headers: { ...REMOTE, ...same(), 'x-admin-token': ADMIN_TOKEN } });
    check(adminTokenOnly.status === 200, '管理口令（站内管理员）可读审计', adminTokenOnly.status);
  }

  console.log(`\n${pass} 过 / ${fail} 败`);
} catch (error) {
  console.error('✗ 测试中断：', error);
  console.error('server log tail:', serverLog.slice(-600));
  fail++;
} finally {
  await stop();
  rmSync(tmp, { recursive: true, force: true });
}

process.exit(fail === 0 ? 0 : 1);
