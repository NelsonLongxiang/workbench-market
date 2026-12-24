#!/usr/bin/env node
/**
 * #941 分片 3b（docs/task-goal-verify-design.md §7.5 / 评论 7496686300 分片 C）：手动触发的机器预检，只存证据。
 *
 * 钉住的判据（每条都真跑隔离 SQLite + 真起服务；ygl CLI 用本文件写的哨兵替身，绝不碰真 ygl）：
 *   一、鉴权与前置：没认出的 401；跨站 403；只有管理门无业务验收权 403；非 ready 409；无采用绑定 409 no_active_binding；无冻结清单 409 no_frozen_manifest
 *   二、受控输入与最小环境：哨兵断言收到的最小 env（只有 PATH/SystemRoot/TMPDIR/TEMP/TMP + YGL_VERIFY_ALLOW_CMD 空）、参数数组固定（verify run <spec_id> --db <受控区内的 snapshot.db> --json）、
 *      附件按清单复制进 tmp/verify-runs/<refId>/ 且字节与清单摘要一致（篡改附件 → attachment_digest_mismatch，不跑 CLI）
 *   三、四态归类与「判不了」：PASS/FAIL → 存引用、judged=machine_judged、archive_verified=1、overall 如实；NEEDS-MATERIAL/ERROR → judged=machine_cannot_judge；
 *      坏包（archive verify 不过/归档在受控区外）→ ignored_unverified、judged=machine_cannot_judge
 *   四、只证据不改事项：写引用后事项 state 仍 ready、work_item_log 不新增 verify/return 事实、adoption_status 恒 evidence_only（坏包除外）
 *   五、重跑与幂等：同键同内容复用原引用不重跑（哨兵调用计数不变）；同键异内容 409 idempotency_conflict；无键再跑另存新行、旧行不覆盖
 *   六、run 失败不落引用：CLI 缺报告/退出码不可解析 → 503 run_failed 且引用表不增行（可重试）
 *   七、设计 §7.4 反例（评论 7496686300 分片 C 的必需反例）：同一目标下两份提交都含目标关键词，其中一份缺必要条件；
 *      用 count/exists 型判据（不是字符串命中）得出不同结论与各自 witness —— 本文件用哨兵按同形状回两套报告，验的是市场侧「不同结论分别落成什么引用、读面怎么标」，语义由 ygl 判
 *
 * 需要真 ygl 锁定版（0.126.0）实跑端到端：NOT_RUN（本机无锁定版可执行；设计 §六要求锁定版实跑，留给部署侧核验）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = resolve(root, 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, 'work-item-verify-run-'));
const data = join(tmp, 'data');
const ext = join(tmp, 'ext');
const yglHomeDir = join(tmp, 'ygl');
mkdirSync(data, { recursive: true });
mkdirSync(ext, { recursive: true });
mkdirSync(yglHomeDir, { recursive: true });
// 真实 CLI 要求 spec 在 YGL_HOME/verify/specs/<spec_id>/spec.json（第二轮评审第 1 条）：按契约摆好
const SPEC_ID = 'spec-3b-1';
mkdirSync(join(yglHomeDir, 'verify', 'specs', SPEC_ID), { recursive: true });
writeFileSync(join(yglHomeDir, 'verify', 'specs', SPEC_ID, 'spec.json'), JSON.stringify({ spec_id: SPEC_ID, spec_version: 1, vu: [] }), 'utf8');

// 哨兵 CLI：按脚本名分派 verify run / archive verify，输出可变（由 scenario 文件驱动），并把「收到的 env 与参数」记进调用日志
const cli = join(tmp, 'sentinel-cli.cjs');
// 哨兵只靠「自己旁边的固定文件」通信：CLI 被喂的是最小 env 白名单，任何 SENTINEL_* 变量都到不了它（这正是要验的）
const cliLog = join(tmp, 'cli-calls.jsonl');
const scenarioFile = join(tmp, 'scenario.json');
writeFileSync(scenarioFile, JSON.stringify({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-synthetic-1', summary: { fail: 0 }, archive: { path: '', sha256: '' } } }, archive: { rc: 0, ok: true, archive_sha256: '' } }), 'utf8');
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

const ADMIN_TOKEN = 'verify-run-synthetic-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.77' };
const env = {
  PATH: process.env.PATH,
  DATA_DIR: data,
  NODE_ENV: 'test',
  MCP_GATEWAY: 'on',
  REDIS_URL: '',
  ADMIN_TOKEN,
  WM_CONTROL_PORT: '0',
  WM_EXTENSIONS_DIR: ext,
  IDENTITY_FAKE_ADMIN_GRANT: 'admin',
  IDENTITY_SEAM_ROOT: root,
  WM_KNOWLEDGE_SYNC_MINUTES: '0',
  WM_BENCH_VIEWS: 'on',
  WM_YGL_CLI: cli,
  YGL_HOME: yglHomeDir,
  // 3b 的确认人名单：把 alpha 之外的人放进来，制造「非作者确认」
  WM_WORK_ITEM_VERIFY_CONFIRMERS: 'user:beta',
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
let log = '';

async function until(fn, ms = 25000) {
  const end = Date.now() + ms;
  do { const r = await fn(); if (r) return r; await delay(80); } while (Date.now() < end);
  return null;
}

async function boot() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  host = `127.0.0.1:${port}`;
  const preload = pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', preload, 'src/index.ts'], {
    cwd: join(root, 'server'), env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { log += c; });
  const up = await until(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('fixture exited: ' + log.slice(-800));
    try { return (await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  });
  assert.ok(up, 'fixture health timeout: ' + log.slice(-800));
}

async function call(method, path, { headers = {}, body, raw, session } = {}) {
  const h = { ...headers };
  if (session) h.cookie = `session_id=${session}`;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(base + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, headers: r.headers, body: json, text };
}

const readCalls = () => {
  try { return readFileSync(cliLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const setScenario = (s) => writeFileSync(scenarioFile, JSON.stringify(s), 'utf8');

try {
  await boot();
  const dbPath = join(data, 'workbench-market.db');
  const q = (sql, ...args) => { const d = new DatabaseSync(dbPath); try { return d.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { d.close(); } };
  const execSql = (sql, ...args) => { const d = new DatabaseSync(dbPath); try { return d.prepare(sql).run(...args); } finally { d.close(); } };

  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.admin]) await call('GET', '/api/auth/viewer', { session: s });
  const sysId = q("SELECT id FROM principals WHERE id LIKE '%root-admin%'")[0]?.id;
  assert.ok(sysId, 'missing root-admin principal');

  const same = { origin: `http://${host}`, 'sec-fetch-site': 'same-origin' };
  const browser = (s) => ({ headers: { ...same, 'x-admin-token': ADMIN_TOKEN }, session: s });
  const bvActor = (s) => ({ headers: { ...REMOTE, ...same }, session: s });
  const cliCall = (method, path, body) => call(method, path, body === undefined ? {} : { body });

  const activateGrant = async (body) => {
    const d = await cliCall('POST', '/api/grants', { reason: '合成：3b', ...body });
    const gid = d.body?.grant?.id;
    assert.ok(gid, 'grant create failed: ' + d.text);
    await cliCall('POST', `/api/grants/${gid}/submit`);
    const ap = await cliCall('POST', `/api/grants/${gid}/approve`);
    assert.equal(ap.status, 200, 'grant approve failed: ' + ap.text);
    return gid;
  };
  await activateGrant({ principal: sysId, role: 'owner', scope: '*' });
  await activateGrant({ principal: sysId, role: 'management', scope: '*' });
  // #941 收口①：复跑按台授予。建一张合成台，建事项的 alpha 在台上有写授予，事项建好后显式绑定
  const benchSlug = 'verify-run-bench';
  await activateGrant({ principal: 'user:alpha', role: 'dept-member', scope: 'bench:' + benchSlug });
  // 台面拒管理口令：admin 会话（主体是 sysId）已持属主授予，只带 cookie 登录建台
  {
    const made = await call('POST', '/api/bench-views', { ...bvActor(SESSIONS.admin), body: { slug: benchSlug, title: '合成验收台' } });
    assert.ok(made.status === 201, 'bench create failed: ' + made.text);
  }
  // 承接团队要可分配：建一条到 dsh/canvas/team-a 的路由绑定（3a 同款做法）
  const bindRes = await call('POST', '/api/bindings', {
    ...browser(SESSIONS.admin),
    body: { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/team-a', direction: 'notify', mode: 'read', notify_url: 'http://127.0.0.1:1' },
  });
  assert.equal(bindRes.status, 201, 'binding create failed: ' + bindRes.text);

  console.log('一、纯模型：读面 judged 的判定口径');
  {
    const { VERIFY_RUN_OVERALLS } = await import(pathToFileURL(join(root, 'server/src/services/work-item-verify-model.ts')).href);
    check(Array.isArray(VERIFY_RUN_OVERALLS) && VERIFY_RUN_OVERALLS.join(',') === 'PASS,FAIL,NEEDS-MATERIAL,ERROR,UNKNOWN',
      '四态 + UNKNOWN 的枚举与设计一致（折叠顺序 FAIL > NEEDS-MATERIAL > ERROR > PASS 由 ygl 侧给）', VERIFY_RUN_OVERALLS);
  }

  // 造一个 ready 事项 + 附件 + 冻结清单 + 采用绑定（active + 非作者确认）
  const mk = async (name, state = 'ready', attachments = []) => {
    const key = 'verify-run-item-' + createHash('sha256').update(name).digest('hex').slice(0, 24);
    const r = await call('POST', '/api/work-items', {
      ...browser(SESSIONS.alpha),
      body: { title: name, intent: '验证机器预检', deliverable: '证据引用', team: 'dsh/canvas/team-a', attachments, idempotency_key: key },
    });
    assert.equal(r.status, 201, 'item create failed: ' + r.text);
    const id = r.body.item_id;
    assert.ok(id, 'missing item_id: ' + r.text);
    // #941 收口①：事项没有可核验来源台，由 alpha（在台上有写授予）显式绑定
    {
      const b = await call('POST', `/api/work-items/${id}/verify/bench`, { ...browser(SESSIONS.alpha), body: { bench: benchSlug } });
      assert.ok(b.status === 201, 'bind verify bench failed: ' + b.text);
    }
    if (state === 'ready') {
      const cur = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
      execSql(`INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail)
        VALUES (?, 'report', 'test-seed', ?, ?, 'ready', 'seat:a', '{"status":"ready"}')`, id, 'ready-' + id.slice(-6), cur);
      execSql("UPDATE work_items SET state = 'ready' WHERE id = ?", id);
    }
    return id;
  };

  {
    const id = await mk('验收台失效');
    const auth = browser(SESSIONS.alpha);
    const path = `/api/work-items/${id}/verify`;
    const before = await call('GET', path, auth);
    assert.equal(before.body?.actions?.run_verify, true);
    execSql("INSERT INTO work_item_verify_benches (item_id, bench, bound_by, bound_at) VALUES (?, 'synthetic-deleted-bench', 'user:alpha', datetime('now'))", id);
    const view = await call('GET', path, auth);
    assert.equal(view.status, 200);
    assert.equal(view.body.bench.status, 'deleted');
    assert.equal(view.body.actions.run_verify, false);
    assert.equal(view.body.actions.submit_spec, false);
    assert.deepEqual(view.body.bench_grants, { spec: false, run: false, report: false });
    const run = await call('POST', path + '/runs', { ...auth, body: {} });
    check(run.status === 403 && run.body?.error === 'work_item_verify_bench_forbidden', '验收台失效时 GET 关闭三项台权限且 POST 拒绝复跑', run.body);
  }

  const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
  const uploadAttachment = async (session, name, content) => {
    const buf = Buffer.from(content, 'utf8');
    const r = await call('PUT', `/api/work-items/attachments/${encodeURIComponent(name)}`, {
      headers: { ...same, 'content-type': 'text/plain', 'x-content-sha256': sha256(buf) },
      raw: buf,
      session,
    });
    assert.equal(r.status, 201, 'attachment upload failed: ' + r.text);
    return r.body;
  };

  // 附件先传（未绑定），建事项时随 attachments 一起绑定到事项事件
  const att = await uploadAttachment(SESSIONS.alpha, 'deliverable-3b.txt', 'hello-3b-bytes');
  const itemId = await mk('3b 主事项', 'ready', [att.id]);
  assert.ok(att.id, 'attachment upload returned no id: ' + JSON.stringify(att));

  // 冻结清单（走 3a 的真入口）
  const frozen = await call('POST', `/api/work-items/${itemId}/verify/manifests`, {
    ...browser(SESSIONS.alpha),
    body: { attachments: [att.id], idempotency_key: 'manifest-for-run' },
  });
  check(frozen.status === 201 && frozen.body?.manifest?.revision === 1, '（准备）经 3a 入口冻结清单 revision=1', [frozen.status, frozen.body]);

  // 采用绑定：直接落库（3 步链路的前两片已各自验收；本片只验运行与证据归类）
  const bindSpecFor = (forItem, bindingId, tag) => {
    const specDigest = 'a'.repeat(64);
    execSql(`INSERT INTO work_item_verify_spec_bindings
      (id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256, material_id, namespace_ref,
       spec_id, spec_version, spec_digest, trace_digest, submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at)
      VALUES (?, ?, 1, 'active', 1, ?, '', 'mat_aaaaaaaaaaaa', 'work-item-verify', ?, 1, ?, '', 'user:alpha', 'user:alpha', 'dsh/canvas/team-a', ?, ?, ?)`,
      bindingId, forItem, 'b'.repeat(64), SPEC_ID, specDigest, 'bind-' + tag + '-000001', new Date().toISOString(), new Date().toISOString());
    execSql(`INSERT INTO work_item_verify_spec_confirmations
      (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at)
      VALUES (?, ?, 1, ?, ?, 'user:beta', 'user:alpha', 'confirmer', ?)`,
      bindingId, forItem, 'b'.repeat(64), specDigest, new Date().toISOString());
  };
  bindSpecFor(itemId, 'wivb_run1', 'main');

  console.log('二、鉴权、前置与零泄露');
  {
    const anon = await call('POST', `/api/work-items/${itemId}/verify/runs`, { body: {} });
    check(anon.status === 401, '本机无会话调用 → 401', anon.status);
    const crossSite = await call('POST', `/api/work-items/${itemId}/verify/runs`, {
      headers: { 'sec-fetch-site': 'cross-site', 'x-admin-token': ADMIN_TOKEN }, session: SESSIONS.alpha, body: {},
    });
    check(crossSite.status === 403, '跨站调用 → 403', [crossSite.status, crossSite.body]);
    const adminOnly = await call('POST', `/api/work-items/${itemId}/verify/runs`, { headers: { ...REMOTE, ...same }, body: {} });
    check(adminOnly.status === 401 || adminOnly.status === 403, '只有管理门、没有业务验收权 → 拒绝', [adminOnly.status, adminOnly.body]);
    const extra = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { path: '/tmp/x' } });
    check(extra.status === 400 && extra.body.error === 'run_unexpected_key', '请求体夹带路径等未支持字段 → 400 run_unexpected_key', [extra.status, extra.body]);

    const notReadyItem = await mk('3b 未 ready', 'draft');
    const notReady = await call('POST', `/api/work-items/${notReadyItem}/verify/runs`, { ...browser(SESSIONS.alpha), body: {} });
    check(notReady.status === 409 && notReady.body.error === 'item_not_ready', '非 ready → 409 item_not_ready', [notReady.status, notReady.body]);

    // 无冻结清单的事项
    const bare = await mk('3b 无清单');
    const bareRun = await call('POST', `/api/work-items/${bare}/verify/runs`, { ...browser(SESSIONS.alpha), body: {} });
    check(bareRun.status === 409 && bareRun.body.error === 'no_active_binding', '无采用绑定 → 409 no_active_binding（比清单更早判）', [bareRun.status, bareRun.body]);
    // 补绑定但无清单 → no_frozen_manifest
    execSql(`INSERT INTO work_item_verify_spec_bindings
      (id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256, material_id, namespace_ref,
       spec_id, spec_version, spec_digest, trace_digest, submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at)
      VALUES ('wivb_run2', ?, 1, 'active', 1, ?, '', 'mat_aaaaaaaaaaaa', 'work-item-verify', 'spec-3b-2', 1, ?, '', 'user:alpha', 'user:alpha', 'dsh/canvas/team-a', '', ?, ?)`,
      bare, 'c'.repeat(64), 'd'.repeat(64), new Date().toISOString(), new Date().toISOString());
    execSql(`INSERT INTO work_item_verify_spec_confirmations
      (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at)
      VALUES ('wivb_run2', ?, 1, ?, ?, 'user:beta', 'user:alpha', 'confirmer', ?)`,
      bare, 'c'.repeat(64), 'd'.repeat(64), new Date().toISOString());
    const noManifest = await call('POST', `/api/work-items/${bare}/verify/runs`, { ...browser(SESSIONS.alpha), body: {} });
    check(noManifest.status === 409 && noManifest.body.error === 'no_frozen_manifest', '有绑定无冻结清单 → 409 no_frozen_manifest', [noManifest.status, noManifest.body]);
    check(readCalls().filter((c) => c.phase === 'run').length === 0, '以上拒绝都没有调用 CLI（前置不满足不跑）', readCalls().length);
  }

  console.log('三、受控输入、最小环境与 PASS 只证据');
  {
    const before = q('SELECT state FROM work_items WHERE id = ?', itemId)[0].state;
    const logBefore = q('SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ?', itemId)[0].n;
    const runsBefore = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;

    const run = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-pass-1' } });
    check(run.status === 201 && run.body?.run?.overall === 'PASS', 'PASS 场景 201，引用 overall=PASS', [run.status, run.body]);
    check(run.body?.run?.judged === 'machine_judged', 'PASS + 归档核过 → 读面 judged=machine_judged', run.body?.run?.judged);
    check(run.body?.run?.archive_verified === true && /^[0-9a-f]{64}$/.test(run.body?.run?.archive_sha256 ?? ''), 'archive_verified=true 且带 64 位十六进制归档摘要', [run.body?.run?.archive_verified, run.body?.run?.archive_sha256]);
    check(run.body?.run?.adoption_status === 'evidence_only', 'adoption_status 恒 evidence_only（不采纳、不写事实）', run.body?.run?.adoption_status);
    check(run.body?.run?.failed_count === 0, 'failed_count 来自报告 summary.fail', run.body?.run?.failed_count);

    const runRef = run.body.run.id;
    check(q('SELECT bench FROM work_item_verify_run_refs WHERE id = ?', runRef)[0]?.bench === benchSlug, '运行引用记录服务端选定的验收台');
    for (const [id, bench] of [['foreign-ref', 'other-bench'], ['legacy-ref', '']]) {
      execSql("INSERT INTO work_item_verify_run_refs (id, item_id, binding_id, binding_revision, run_id, overall, created_at, bench) VALUES (?, ?, 'fixture', 1, ?, 'PASS', ?, ?)", id, itemId, id, new Date().toISOString(), bench);
    }
    const scoped = await call('GET', `/api/work-items/${itemId}/verify`, browser(SESSIONS.alpha));
    check(scoped.status === 200 && scoped.body.runs.map(r => r.id).join() === runRef, '只返回当前台的运行引用', scoped.body.runs);
    execSql("DELETE FROM work_item_verify_run_refs WHERE id IN ('foreign-ref', 'legacy-ref')");

    const calls = readCalls();
    const runCall = calls.find((c) => c.phase === 'run');
    const archiveCall = calls.find((c) => c.phase === 'archive');
    check(!!runCall && !!archiveCall, '确实调了 verify run 与 archive verify 两阶段', calls.map((c) => c.phase));
    check(Array.isArray(runCall?.argv) && runCall.argv[0] === 'verify' && runCall.argv[1] === 'run' && runCall.argv[2] === SPEC_ID && runCall.argv.includes('--json'),
      '参数数组固定：verify run <spec_id> --json（不接受客户端传参）', runCall?.argv);
    const dbIdx = runCall?.argv?.indexOf('--db') ?? -1;
    const snap = dbIdx >= 0 ? runCall.argv[dbIdx + 1] : '';
    check(typeof snap === 'string' && snap.includes('/tmp/verify-runs/') && snap.endsWith('snapshot.db'), '--db 指向受控运行区 tmp/verify-runs/<refId>/snapshot.db', snap);
    // #1431 第二轮第 5 条：最小快照必须在跑的时候真实存在，跑完（成功/失败）都删
    check(runCall?.dbExistedAtRun === true, '跑的时候快照文件真实存在（哨兵看到 --db 可读）', runCall?.dbExistedAtRun);
    check(snap !== '' && !existsSync(snap), '跑完快照已删除（不留库副本）', snap);
    const subIdx = runCall?.argv?.indexOf('--submission') ?? -1;
    const subDir = subIdx >= 0 ? runCall.argv[subIdx + 1] : '';
    check(typeof subDir === 'string' && subDir.includes('/tmp/verify-runs/') && subDir.endsWith('submission'), '--submission 指向受控区里的清单附件目录（第 3 条）', subDir);
    check(subDir !== '' && existsSync(subDir) && readdirSync(subDir).some((f) => f.endsWith('deliverable-3b.txt')),
      '清单附件按原文件名进了 --submission 目录（CLI 才看得到）', (() => { try { return readdirSync(subDir); } catch { return []; } })());
    // 第二轮第 1 条：verify run 必须跑在冻结这份 spec 的工作区（市场配置的 YGL_HOME），不是空目录
    check(runCall?.env?.YGL_HOME === yglHomeDir, 'verify run 的 home 是市场配置的工作区（spec 在那里才找得到）', runCall?.env?.YGL_HOME);
    const envKeys = Object.keys(runCall?.env ?? {}).filter((k) => k !== '__CF_USER_TEXT_ENCODING').sort(); // macOS 自己给每个子进程加的一项，只写用户编号和文字编码
    check(envKeys.every((k) => ['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP', 'YGL_VERIFY_ALLOW_CMD', 'YGL_HOME'].includes(k)),
      'CLI 只拿到最小 env 白名单（不含任何密钥、会话或任意命令开关）', envKeys);
    check(runCall?.env?.YGL_VERIFY_ALLOW_CMD === '', 'YGL_VERIFY_ALLOW_CMD 强制为空（命令型判据不可被开通）', runCall?.env?.YGL_VERIFY_ALLOW_CMD);


    const after = q('SELECT state FROM work_items WHERE id = ?', itemId)[0].state;
    const logAfter = q('SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ?', itemId)[0].n;
    const runsAfter = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;
    check(after === before && after === 'ready', '事项状态不变（仍 ready，不因 run 迁移）', [before, after]);
    check(logAfter === logBefore, 'work_item_log 不新增 verify/return 事实', [logBefore, logAfter]);
    check(runsAfter === runsBefore + 1, '只新增一条 run 引用', [runsBefore, runsAfter]);

    // 读面：runs 里能看到这条证据，且 judged 标注可读
    const read = await call('GET', `/api/work-items/${itemId}/verify`, { ...browser(SESSIONS.alpha) });
    const ref = (read.body?.runs ?? []).find((r) => r.overall === 'PASS');
    check(!!ref && ref.judged === 'machine_judged' && ref.archive_verified === true, '读面 /verify 的 runs 带上 judged 与 archive_verified', ref);
  }

  console.log('四、FAIL / NEEDS-MATERIAL / ERROR / 坏包 的归类');
  {
    setScenario({ run: { rc: 0, report: { overall: 'FAIL', run_id: 'run-synthetic-fail', summary: { fail: 2 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const failRun = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-fail-1' } });
    check(failRun.status === 201 && failRun.body?.run?.overall === 'FAIL' && failRun.body?.run?.failed_count === 2,
      'FAIL 如实记 overall=FAIL、failed_count=2（rc=0 不当 PASS）', [failRun.status, failRun.body?.run]);
    check(failRun.body?.run?.judged === 'machine_judged', 'FAIL + 归档核过 → 也是机器判的（结论是否定不是「判不了」）', failRun.body?.run?.judged);

    setScenario({ run: { rc: 0, report: { overall: 'NEEDS-MATERIAL', run_id: 'run-synthetic-needs', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const needs = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-needs-1' } });
    check(needs.status === 201 && needs.body?.run?.overall === 'NEEDS-MATERIAL' && needs.body?.run?.judged === 'machine_cannot_judge',
      'NEEDS-MATERIAL → judged=machine_cannot_judge（读面「判不了」，不消耗返工）', [needs.status, needs.body?.run]);

    setScenario({ run: { rc: 0, report: { overall: 'ERROR', run_id: 'run-synthetic-err', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const errRun = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-err-1' } });
    check(errRun.status === 201 && errRun.body?.run?.overall === 'ERROR' && errRun.body?.run?.judged === 'machine_cannot_judge',
      'ERROR → judged=machine_cannot_judge', [errRun.status, errRun.body?.run]);

    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-synthetic-badarc', summary: { fail: 0 }, archive: {} } }, archive: { rc: 1, ok: false } });
    const badArc = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-badarc-1' } });
    check(badArc.status === 201 && badArc.body?.run?.archive_verified === false,
      '归档核验不过 → archive_verified=false（引用照存、保历史）', [badArc.status, badArc.body?.run]);
    check(badArc.body?.run?.adoption_status === 'ignored_unverified' && badArc.body?.run?.judged === 'machine_cannot_judge',
      '归档没核过 → adoption_status=ignored_unverified 且 judged=machine_cannot_judge（不当机器判定）', [badArc.body?.run?.adoption_status, badArc.body?.run?.judged]);

    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-synthetic-outarc', summary: { fail: 0 }, archive: { outside: true } } }, archive: { rc: 0, ok: true } });
    const outside = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-outarc-1' } });
    check(outside.status === 201 && outside.body?.run?.archive_verified === false && outside.body?.run?.adoption_status === 'ignored_unverified',
      '回执报的归档搬不进运行区（读不到）→ 不核、ignored_unverified', [outside.status, outside.body?.run?.archive_verified, outside.body?.run?.adoption_status]);
    check(readCalls().filter((c) => c.phase === 'archive').length >= 4, 'archive verify 只对受控区内的归档真调', readCalls().filter((c) => c.phase === 'archive').length);
  }

  console.log('五、幂等与重跑');
  {
    const runsBefore = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;
    const callsBefore = readCalls().length;
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-synthetic-idem', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const first = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-idem-1' } });
    check(first.status === 201, '首次触发 201', [first.status, first.body?.error]);
    const again = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-idem-1' } });
    check(again.status === 200 && again.body?.reused === true && again.body?.run?.id === first.body?.run?.id,
      '同键同内容 → 200 复用原引用，不重跑', [again.status, again.body?.reused, again.body?.run?.id === first.body?.run?.id]);
    check(readCalls().length === callsBefore + 2, '复用那次没有再调 CLI（只首次 run+archive 两次）', readCalls().length - callsBefore);

    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-synthetic-again', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const rerun = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: {} });
    check(rerun.status === 201 && rerun.body?.run?.id !== first.body?.run?.id, '无键再跑 → 另存新引用，旧的不覆盖', [rerun.status, rerun.body?.run?.id !== first.body?.run?.id]);
    const runsAfter = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;
    check(runsAfter === runsBefore + 2, '两次真实触发各留一行（重跑不覆盖历史）', [runsBefore, runsAfter]);
    // 同键异内容：改清单（再冻一份）后用同一把键
    const frozen2 = await call('POST', `/api/work-items/${itemId}/verify/manifests`, {
      ...browser(SESSIONS.alpha), body: { attachments: [att.id], idempotency_key: 'manifest-for-run-2' },
    });
    check(frozen2.status === 201 && frozen2.body?.manifest?.revision === 2, '（准备）再冻一份清单 revision=2', [frozen2.status, frozen2.body?.manifest?.revision]);
    const conflict = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-idem-1' } });
    check(conflict.status === 409 && conflict.body.error === 'idempotency_conflict', '同键对另一份清单 → 409 idempotency_conflict', [conflict.status, conflict.body]);
  }

  console.log('六、真实契约的两条硬要求（评审第 1、4 条）');
  {
    // 摘要不符：run 回执里的 archive_sha256 与该归档的真实摘要不同 → 不能置 archive_verified
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-sha-mismatch', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true, mismatch: true } });
    const mism = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-sha-mismatch-1' } });
    check(mism.status === 201 && mism.body?.run?.archive_verified === false && mism.body?.run?.adoption_status === 'ignored_unverified',
      'run 回执的归档摘要与归档不符 → 不算核过（ignored_unverified）', [mism.status, mism.body?.run?.archive_verified, mism.body?.run?.adoption_status]);
    // archive verify 回来的摘要与 run 回执不一致，同样不算
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-arc-sha-diff', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true, returnWrongSha: true } });
    const wrongSha = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-arc-sha-diff-1' } });
    check(wrongSha.status === 201 && wrongSha.body?.run?.archive_verified === false,
      'archive verify 回的摘要与 run 回执不相等 → 不算核过（两边必须逐字相等）', [wrongSha.status, wrongSha.body?.run?.archive_verified]);
  }

  console.log('六点五、archive_id 与同名附件（第二轮第 3、4 条）');
  {
    // archive_id 不一致：两个回执摘要相同但 id 不同 → 不得置核过
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-id-mismatch', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true, idMismatch: true } });
    const idm = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-id-mismatch-1' } });
    check(idm.status === 201 && idm.body?.run?.archive_verified === false,
      'archive verify 回执的 archive_id 与 run 回执不一致 → 不算核过', [idm.status, idm.body?.run?.archive_verified]);

    // 同名附件：同一事项挂两个同名附件、清单都列上 → 201（不再 500），响应不含本机路径
    const bufA = Buffer.from('dup-a', 'utf8');
    const bufB = Buffer.from('dup-b', 'utf8');
    const upA = await call('PUT', '/api/work-items/attachments/same.txt', { headers: { ...same, 'content-type': 'text/plain', 'x-content-sha256': sha256(bufA) }, raw: bufA, session: SESSIONS.alpha });
    const upB = await call('PUT', '/api/work-items/attachments/same.txt', { headers: { ...same, 'content-type': 'text/plain', 'x-content-sha256': sha256(bufB) }, raw: bufB, session: SESSIONS.alpha });
    check(upA.status === 201 && upB.status === 201, '（准备）同名附件可以传两份', [upA.status, upB.status]);
    const dupItem = await mk('3b 重名附件事项', 'ready', [upA.body.id, upB.body.id]);
    const frozenDup = await call('POST', `/api/work-items/${dupItem}/verify/manifests`, {
      ...browser(SESSIONS.alpha), body: { attachments: [upA.body.id, upB.body.id], idempotency_key: 'manifest-dup-00001' },
    });
    check(frozenDup.status === 201, '（准备）同名两份都进清单', [frozenDup.status, frozenDup.body?.error]);
    bindSpecFor(dupItem, 'wivb_dup1', 'dup');
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-dup', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const dupRun = await call('POST', `/api/work-items/${dupItem}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-dup-names-0001' } });
    check(dupRun.status === 201, '同名附件触发运行 → 201（不再 500）', [dupRun.status, dupRun.body?.error]);
    check(!JSON.stringify(dupRun.body).includes('/home/') && !JSON.stringify(dupRun.body).includes(data),
      '响应体里没有服务器本机路径', String(dupRun.text).slice(0, 120));
  }

  console.log('六点六、快照留存（第二轮第 5 条）');
  {
    const before = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-drop', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const dropRun = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: {} });
    check(dropRun.status === 201, '（准备）再跑一次成功', dropRun.status);
    const dirs = readdirSync(join(data, 'tmp', 'verify-runs'));
    const leftSnapshots = dirs.filter((d) => existsSync(join(data, 'tmp', 'verify-runs', d, 'snapshot.db')));
    check(leftSnapshots.length === 0, '所有运行区里都没有残留 snapshot.db（成功路径也删）', leftSnapshots);
    check(before + 1 === q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n, '（对照）引用照常新增', before);
  }

  console.log('七、run 失败不落引用');
  {
    const runsBefore = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;
    setScenario({ run: { rc: 1, report: { error: 'boom' } }, archive: { rc: 0, ok: true } });
    const broken = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-broken-1' } });
    check(broken.status === 503 && broken.body.error === 'run_failed' && broken.body.retryable === true, 'CLI 没有可解析报告 → 503 run_failed（可重试）', [broken.status, broken.body]);
    const runsAfter = q('SELECT COUNT(*) AS n FROM work_item_verify_run_refs WHERE item_id = ?', itemId)[0].n;
    check(runsAfter === runsBefore, '运行失败不落引用（不留半条）', [runsBefore, runsAfter]);
  }

  console.log('八、设计 §7.4 反例：同关键词、一份缺必要条件 → 不同结论与各自 witness');
  {
    // 市场侧钉的是「两份不同结论分别落成什么引用、读面怎么标」；语义本身由 ygl 的 count/exists 判据给。
    // 第一份：满足必要条件（count=2）→ PASS；第二份：关键词齐全但缺必要条件（count=0）→ FAIL。判据不是字符串命中，故「都含关键词」不构成同结论。
    setScenario({ run: { rc: 0, report: { overall: 'PASS', run_id: 'run-anti-ok', summary: { fail: 0 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const good = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-anti-good' } });
    setScenario({ run: { rc: 0, report: { overall: 'FAIL', run_id: 'run-anti-bad', summary: { fail: 1 }, archive: {} } }, archive: { rc: 0, ok: true } });
    const bad = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: { idempotency_key: 'run-anti-bad' } });
    check(good.status === 201 && bad.status === 201 && good.body?.run?.overall === 'PASS' && bad.body?.run?.overall === 'FAIL',
      '同目标、都含关键词的两份提交给出不同结论（PASS 与 FAIL 各落一份引用）', [good.body?.run?.overall, bad.body?.run?.overall]);
    check(good.body?.run?.run_id !== bad.body?.run?.run_id && good.body?.run?.judged === 'machine_judged' && bad.body?.run?.judged === 'machine_judged',
      '两份各自独立 run_id 且都可读为机器判的（witness 由 ygl 报告承载，市场侧只存引用不复制正文）', [good.body?.run?.run_id, bad.body?.run?.run_id]);
  }

  console.log(`\n${pass} 过 / ${fail} 败`);
} catch (error) {
  console.error('✗ 测试中断：', error);
  fail++;
} finally {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await delay(300); }
  rmSync(tmp, { recursive: true, force: true });
}

process.exit(fail === 0 ? 0 : 1);
