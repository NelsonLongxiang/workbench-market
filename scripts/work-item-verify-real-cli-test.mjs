#!/usr/bin/env node
/**
 * #1431 第二轮：用**真实 ygl-trees CLI**（市场钉的 0.130.0）走一遍市场接口的正样本。
 * 复核判词核心是「经市场接口跑真实 CLI 每次 503」，这条用真 CLI 跑通才有说服力。
 * 做法：在市场配置的 YGL_HOME 里真冻结一份 spec（submit→prepare），再造事项/清单/绑定，
 * 经 POST /api/work-items/:id/verify/runs 触发，断言 definitely-not-503、overall=PASS、archive_verified=true。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 真实 CLI 的位置：优先 WM_REAL_YGL_CLI，其次几个常见的本地安装位。
 * 都没有就**跳过**（打印一行 SKIP 并 exit 0）——托管 CI 的 tsc-and-syntax 没有装 ygl-trees，
 * 不跳过会让整条 `&&` 链变红（#1431 第二轮复审必修）。想在本机强制跑：WM_REQUIRE_REAL_YGL=1。
 */
// 显式给了 WM_REAL_YGL_CLI 就**只认它**（便于在空环境里验证跳过分支，也避免"设了却被别的路径顶替"）；
// 没给才在几个常见本地安装位里找。
const CLI_CANDIDATES = process.env.WM_REAL_YGL_CLI
  ? [process.env.WM_REAL_YGL_CLI]
  : [
      '/home/jf_serve_prod/.npm-global/lib/node_modules/ygl-trees/dist/bundle/bin.cjs',
      resolve(root, 'deploy/ygl-trees/node_modules/ygl-trees/dist/bundle/bin.cjs'),
    ];
const CLI = CLI_CANDIDATES.find((c) => existsSync(c)) ?? '';
if (CLI === '') {
  const why = process.env.WM_REAL_YGL_CLI ? `WM_REAL_YGL_CLI=${process.env.WM_REAL_YGL_CLI} 不存在` : '未找到已安装的 ygl-trees CLI（可用 WM_REAL_YGL_CLI 指定）';
  if (process.env.WM_REQUIRE_REAL_YGL === '1') {
    console.error(`✗ 端到端真实 CLI 测试要求真 CLI，但${why}`);
    process.exit(1);
  }
  console.log(`SKIP: 真实 CLI 未安装 —— ${why}。本条需要 ygl-trees CLI 才能跑；本机装好后重跑，或设 WM_REQUIRE_REAL_YGL=1 让缺失直接失败。`);
  process.exit(0);
}
const tmp = mkdtempSync(join(root, 'tmp', 'work-item-verify-real-'));
const data = join(tmp, 'data'), ext = join(tmp, 'ext'), home = join(tmp, 'ygl');
for (const d of [data, ext, home]) mkdirSync(d, { recursive: true });

const ygl = (args, stdin) => {
  try { return { rc: 0, out: execFileSync(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, YGL_HOME: home, YGL_VERIFY_ALLOW_CMD: '' }, input: stdin, encoding: 'utf8', timeout: 120000 }) }; }
  catch (e) { return { rc: e.status, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') }; }
};

let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 240)}`); };

const ver = ygl(['--version']).out.trim();
check(/^\d+\.\d+\.\d+/.test(ver), '（准备）真实 ygl CLI 可执行', ver);
ygl(['db', 'init', '--json']);

// 真冻结一份 spec：判据读 records 表
const snapDb = join(tmp, 'prepare-snap.sqlite');
const seed = new DatabaseSync(snapDb);
// prepare 阶段只需要一个能建 spec 的库；运行期判据读的是市场主库里的 work_items（最小快照会导出它）
seed.exec("CREATE TABLE work_items (id TEXT PRIMARY KEY); INSERT INTO work_items VALUES ('wi_seed');");
seed.close();
const clause = 'C1 事项表至少有 1 条记录。';
const sub = JSON.parse(ygl(['verify', 'submit', '--title', '真实端到端正样本', '--text', '-', '--json'], clause).out);
const cand = join(tmp, 'cand.json'), revp = join(tmp, 'rev.json');
writeFileSync(cand, JSON.stringify([{ source_clause: clause, anchor: { quote: clause, locator: 'material.md#C1' }, checker: { type: 'count', predicate: { from: 'work_items', select: ['id'] }, op: '>=', value: 1 } }]));
writeFileSync(revp, JSON.stringify({ reviews: [{ source_clause: clause, findings: [
  { question: 'faithful', verdict: 'ok', reason: '逐字摘录', anchor: { quote: clause, locator: 'material.md#C1' } },
  { question: 'decidable', verdict: 'ok', reason: '可判定检查器' },
  { question: 'not-vacuous', verdict: 'ok', reason: '空表 0 < 1 必判 FAIL' }] }] }));
const prep = ygl(['verify', 'prepare', sub.material_id, '--candidates', cand, '--reviews', revp, '--db', snapDb, '--as-of', '2026-12-07T00:00:00Z', '--json']);
const prepJson = JSON.parse(prep.out || '{}');
const SPEC_ID = prepJson.spec_id;
check(prep.rc === 0 && typeof SPEC_ID === 'string' && prepJson.verdict === 'ready', '（准备）真实 CLI 冻结出一份 ready spec', { rc: prep.rc, spec: SPEC_ID, verdict: prepJson.verdict });

// 起市场（YGL_HOME 指到这个真工作区，CLI 也指到真 CLI）
const ADMIN_TOKEN = 'verify-real-synthetic-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.93' };
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const host = `127.0.0.1:${port}`;
const preload = pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href;
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', preload, 'src/index.ts'], {
  cwd: join(root, 'server'),
  env: {
    PATH: process.env.PATH, DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', REDIS_URL: '', ADMIN_TOKEN,
    WM_CONTROL_PORT: '0', WM_EXTENSIONS_DIR: ext, IDENTITY_FAKE_ADMIN_GRANT: 'admin', IDENTITY_SEAM_ROOT: root,
    WM_KNOWLEDGE_SYNC_MINUTES: '0', WM_BENCH_VIEWS: 'on', WM_YGL_CLI: CLI, YGL_HOME: home,
    WM_WORK_ITEM_VERIFY_CONFIRMERS: 'user:beta', PORT: String(port),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { log += c; });

const call = async (method, path, { headers = {}, body, session, raw } = {}) => {
  const h = { ...headers };
  if (session) h.cookie = `session_id=${session}`;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(base + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(120000) });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: r.status, body: json, text };
};

try {
  const end = Date.now() + 30000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('fixture exited: ' + log.slice(-600));
    try { if ((await fetch(base + '/api/health', { signal: AbortSignal.timeout(800) })).ok) break; } catch { /* retry */ }
    if (Date.now() > end) throw new Error('health timeout: ' + log.slice(-600));
    await delay(80);
  }
  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.admin]) await call('GET', '/api/auth/viewer', { session: s });
  const dbPath = join(data, 'workbench-market.db');
  const q = (sql, ...args) => { const d = new DatabaseSync(dbPath); try { return d.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { d.close(); } };
  const execSql = (sql, ...args) => { const d = new DatabaseSync(dbPath); try { return d.prepare(sql).run(...args); } finally { d.close(); } };
  const same = { origin: `http://${host}`, 'sec-fetch-site': 'same-origin' };
  const browser = (s) => ({ headers: { ...same, 'x-admin-token': ADMIN_TOKEN }, session: s });
  const sha256 = (s) => createHash('sha256').update(s).digest('hex');

  const sysId = q("SELECT id FROM principals WHERE id LIKE '%root-admin%'")[0]?.id;
  const grant = async (role) => {
    const d = await call('POST', '/api/grants', { body: { reason: '合成：真实端到端', principal: sysId, role, scope: '*' } });
    const gid = d.body?.grant?.id; await call('POST', `/api/grants/${gid}/submit`); await call('POST', `/api/grants/${gid}/approve`);
  };
  await grant('owner'); await grant('management');
  await call('POST', '/api/bindings', { ...browser(SESSIONS.admin), body: { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/team-a', direction: 'notify', mode: 'read', notify_url: 'http://127.0.0.1:1' } });

  const buf = Buffer.from('真实端到端交付物', 'utf8');
  const up = await call('PUT', '/api/work-items/attachments/deliverable.txt', { headers: { ...same, 'content-type': 'text/plain', 'x-content-sha256': sha256(buf) }, raw: buf, session: SESSIONS.alpha });
  const item = await call('POST', '/api/work-items', { ...browser(SESSIONS.alpha), body: { title: '真实 ygl 端到端', intent: '验证机器预检', deliverable: '证据引用', team: 'dsh/canvas/team-a', priority: 'P2', attachments: [up.body.id], idempotency_key: 'verify-real-item-000001' } });
  check(item.status === 201, '（准备）事项建立', [item.status, item.body?.error]);
  const itemId = item.body.item_id;
  const cur = q('SELECT state FROM work_items WHERE id = ?', itemId)[0].state;
  execSql("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor, detail) VALUES (?, 'report', 'test-seed', 'ready-real', ?, 'ready', 'seat:a', '{\"status\":\"ready\"}')", itemId, cur);
  execSql("UPDATE work_items SET state = 'ready' WHERE id = ?", itemId);
  const frozen = await call('POST', `/api/work-items/${itemId}/verify/manifests`, { ...browser(SESSIONS.alpha), body: { attachments: [up.body.id], idempotency_key: 'manifest-real-0001' } });
  check(frozen.status === 201, '（准备）清单冻结', [frozen.status, frozen.body?.error]);
  execSql(`INSERT INTO work_item_verify_spec_bindings
    (id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256, material_id, namespace_ref,
     spec_id, spec_version, spec_digest, trace_digest, submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at)
    VALUES ('wivb_real', ?, 1, 'active', 1, ?, '', ?, 'work-item-verify', ?, 1, ?, '', 'user:alpha', 'user:alpha', 'dsh/canvas/team-a', 'bind-real-0001', ?, ?)`,
    itemId, 'b'.repeat(64), String(sub.material_id ?? ''), SPEC_ID, 'a'.repeat(64), new Date().toISOString(), new Date().toISOString());
  execSql(`INSERT INTO work_item_verify_spec_confirmations
    (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at)
    VALUES ('wivb_real', ?, 1, ?, ?, 'user:beta', 'user:alpha', 'confirmer', ?)`, itemId, 'b'.repeat(64), 'a'.repeat(64), new Date().toISOString());

  const run = await call('POST', `/api/work-items/${itemId}/verify/runs`, { ...browser(SESSIONS.alpha), body: {} });
  check(run.status === 201, '经市场接口跑真实 CLI → 201（不再是 503）', [run.status, run.body?.error ?? run.body]);
  check(run.body?.run?.overall === 'PASS', '真实 CLI 判出 PASS 并如实落库', run.body?.run?.overall);
  check(run.body?.run?.archive_verified === true, '归档核过：两边 archive_sha256（去前缀）相等且 archive_id 一致', run.body?.run?.archive_verified);
  check(/^[0-9a-f]{64}$/.test(String(run.body?.run?.archive_sha256 ?? '')), '落库的归档摘要是裸 64 位十六进制（已剥 sha256: 前缀）', String(run.body?.run?.archive_sha256 ?? '').slice(0, 20));
  check(run.body?.run?.judged === 'machine_judged', '读面标为机器判的', run.body?.run?.judged);
  const dirs = q("SELECT 1");
  void dirs;
  console.log(`\n${pass} 过 / ${fail} 败`);
} catch (e) {
  console.error('✗ 中断：', e && e.message);
  console.error('server log tail:', log.slice(-800));
  fail++;
} finally {
  if (child.exitCode === null) { child.kill('SIGTERM'); await delay(400); }
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(fail === 0 ? 0 : 1);
