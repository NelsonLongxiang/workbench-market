#!/usr/bin/env node
/**
 * 「关注」的答（阶段八 8d）。规格见产品化文档 02 附录 8d。起一个隔离实例（假的登录提供方，NODE_ENV=test）。
 *
 *   一、每个转给原路由的来源：同样的两条待决，一条从新入口答、一条从旧入口答，状态、留痕、应答逐字段相同
 *       （变更申请的拒绝和批准失败、MCP 权限申请的批准、待对接的绑定、事项的放行和撤回；待属主看板 #1094 退役，答它回 404 attention_source_unknown 且不写常量）
 *   二、无权的人从新入口答，被拒的方式和旧入口一样；看得到但不在列表里的 404
 *   三、重复答返回第一次的结果、不再生效；并发答一个生效、另一个被告知
 *   三之二、重放答过的一条：先判权再认重复——无权的人、别的答的人、换了答法的，拿到的和这一条不存在时一模一样
 *   四、转发的硬约束：路径只来自写死的表（id 核形状、编码；转不到表外、转不回入口自己）；身份原样（留痕里的人和旧入口一样）；
 *       请求体只由答法换算（多带的字段不透传）；原路由的状态码和正文原样交回
 *   五、新写的两类：席位提问的答复（记在事项上、合上提问、对 v1 不发）、事项的验收和退回
 *
 *   node scripts/attention-answer-test.mjs              测本仓库
 *   node scripts/attention-answer-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `attention-answer-${process.pid}-${Date.now().toString(36)}`);
const at = (p) => pathToFileURL(join(ROOT, p)).href;
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'attention-answer-synthetic-admin';
const { SESSIONS } = await import('./identity-fake-provider.mjs');

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (v) => JSON.stringify(v);

const SEED = `
const at = (p) => ${JSON.stringify(pathToFileURL(ROOT).href)} + '/' + p;
const { db } = await import(at('server/src/db.ts'));
const { root } = await import(at('server/src/root-context.ts'));
const events = await import(at('server/src/workbench-events.ts'));
const { WorkItemService } = await import(at('server/src/services/work-item.ts'));
events.initWorkbenchEvents();
await root.plugin(WorkItemService);
const items = root.get('workItems');
const out = {};
const cr = (slug) => Number(db.prepare("INSERT INTO change_requests (kind, slug, op, target_version, reason, requested_by) VALUES ('app', ?, 'rollback', 1, '合成', 'mcp:synthetic')").run(slug).lastInsertRowid);
out.cr = Object.fromEntries(['rejectNew', 'rejectOld', 'approveNew', 'approveOld', 'dup', 'race', 'extra'].map((k) => [k, cr('no-such-app-' + k)]));
out.mcp = {};
for (const k of ['new', 'old']) {
  const s = Number(db.prepare("INSERT INTO mcp_sessions (name, token_sha256) VALUES (?, ?)").run('session-' + k, (k === 'new' ? 'a' : 'b').repeat(64)).lastInsertRowid);
  out.mcp[k] = Number(db.prepare("INSERT INTO mcp_access_requests (session_id, tools, reason) VALUES (?, '[\\"app_sync\\"]', '合成')").run(s).lastInsertRowid);
}
const wb = db.prepare("INSERT INTO workbenches (name, url, type) VALUES ('看板', '/owner-pending', 'web')").run().lastInsertRowid;
out.board = Number(wb);
const putVar = (key, value, owner) => db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value, owner, updated_by) VALUES (?, ?, 'const', ?, ?, ?)").run(wb, key, JSON.stringify(value), owner, owner);
putVar('config.owner', { owner_principal: 'user:root-admin', writers: ['mcp:writer'] }, 'user:root-admin');
putVar('item.1', { question: '问题一', source: '登记方' }, 'mcp:writer');
putVar('item.2', { question: '问题二', source: '登记方' }, 'mcp:writer');
for (const id of ['ext-new', 'ext-old', 'ext-extra', 'ext-title']) db.prepare("INSERT INTO principal_pending (provider, external_id, display_name) VALUES ('synthetic', ?, ?)").run(id, 'Name ' + id);
db.prepare("INSERT INTO bindings (target_type, target_slug, agent_node, direction, notify_url) VALUES ('sop', 'task-center', 'team-a', 'notify', 'http://team-a.synthetic.invalid/a2a')").run();
const publish = (id, open) => { db.exec('BEGIN IMMEDIATE'); const e = events.recordTaskCenterEvent({ id, data: {}, stepValue: () => '', publishedBy: 'alpha', templateVersion: 1, materialSha256: 'c'.repeat(64), agentDispatch: open, centerOn: open , arranged: { team: 'team-a', submitter: 'human:alpha' } }); db.exec('COMMIT'); return e; };
out.release = { new: publish(801, false), old: publish(802, false) };
for (const id of [803, 804]) db.prepare("INSERT INTO tasks (id, title, status, published_at, published_by) VALUES (?, ?, 'published', datetime('now'), 'alpha')").run(id, '任务 ' + id);
out.withdraw = { new: publish(803, false), old: publish(804, false) };
out.withdrawTask = { new: 803, old: 804 };
const asked = publish(901, true);
const d = db.prepare("SELECT id FROM workbench_event_deliveries WHERE event_id = ? ORDER BY id LIMIT 1").get(asked).id;
db.prepare("UPDATE workbench_event_deliveries SET status = 'sent', decision = 'ask', decision_reason = '哪个店？', decided_by = 'bob', decided_at = datetime('now') WHERE id = ?").run(d);
db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'market', 'sent', '{}')").run(asked, d);
db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'receiver:bob', 'decision:ask', ?)").run(asked, d, JSON.stringify({ reason: '哪个店？' }));
items.syncEvent(asked);
out.ask = { event: asked, delivery: d };
const ready = (n) => { const it = items.create({ title: '待验收 ' + n, created_by: 'user:alpha', source_kind: 'agent' }); for (const [k, x] of [['submit', { dispatch_open: true }], ['eval', { verdict: 'accept' }], ['report', { status: 'progress' }], ['report', { status: 'ready' }]]) items.apply(it.id, { kind: k, source: 'seed', id: it.id + ':' + k + ':' + (x.status ?? ''), ...x }); return it.id; };
out.ready = { verify: ready(1), ret: ready(2), again: ready(3) };
for (const id of ['ext-round', 'ext-crash']) db.prepare("INSERT INTO principal_pending (provider, external_id, display_name) VALUES ('synthetic', ?, ?)").run(id, 'Name ' + id);
out.cr.ttl = cr('no-such-app-ttl'); out.cr.fresh = cr('no-such-app-fresh'); out.cr.crash = cr('no-such-app-crash');
console.log('SEEDED ' + JSON.stringify(out));
`;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let child = null, log = '';
try {
  // ---------- 四·一：转发只收表里的路径（进程内） ----------
  {
    const { forwardable } = await import(at('server/src/attention-forward.ts'));
    const no = [['POST', '/api/attention/answer'], ['POST', '/API/Attention/answer'], ['GET', '/api/change-requests'], ['POST', '/api/x/../attention/answer'], ['POST', '/api/change-requests/1/approve?x=1'], ['DELETE', '/api/bindings/1'], ['POST', '/login'], ['POST', '/api/a b']];
    const leaked = no.filter(([m, p]) => forwardable(m, p));
    check(leaked.length === 0 && forwardable('POST', '/api/change-requests/1/reject'), '转发只收 /api/ 下的 POST、PUT：转不回「关注」入口自己、不收 GET/DELETE、不收带查询串和 .. 的路径', show(leaked));
  }
  {
    // 换算表本身：id 先核形状再编码；请求体只有这一种答法要的字段（入口另有「在不在列表里」一道，这里单独钉住表）
    const { forwardRoute } = await import(at('server/src/attention-answers.ts'));
    const badIds = ['1/../../attention/answer', '1?x=1', '0x1', '1 ', '%2e%2e', '-1', ''];
    const through = badIds.filter((id) => { const r = forwardRoute('mcp-access', 'approve', id, {}); return !r || !('error' in r); });
    const ok = forwardRoute('mcp-access', 'reject', '12', { note: ' n ', status: 'approved', path: '/x' });
    // 台的 MCP 授予申请：条目 id 是「台的标识:申请编号」，两段都先核形状；请求体只有 approve 和 note，不批要有理由
    const benchBad = ['demo', 'demo:', ':1', 'demo:0', 'demo:1:2', 'Demo:1', '../demo:1', 'demo/..:1', 'demo:1/../../x', 'demo:1?x=1', 'demo:0x1', 'demo: 1', 'a b:1', 'demo:-1', `${'a'.repeat(65)}:1`, 'demo:1#x', 'demo#x:1', 'demo:abc', 'demo:1e3', `demo:${'9'.repeat(10)}`, 'demo:01', 'demo:1:', ':demo:1', 'demo::1', 'demo:1\n', 'demo%2f..:1', 'démo:1'];
    const benchThrough = benchBad.filter((id) => { const r = forwardRoute('bench-mcp', 'approve', id, {}); return !r || !('error' in r); });
    const benchOk = forwardRoute('bench-mcp', 'approve', 'sales-1:12', { note: ' 可以 ', approve: false, session: 'x', tools: ['view_put'] });
    const benchNo = forwardRoute('bench-mcp', 'reject', 'sales-1:12', { reason: ' 不行 ', note: '不取这个' });
    check(benchThrough.length === 0 && benchOk.path === '/api/bench-views/sales-1/mcp-requests/12' && benchOk.method === 'POST' && show(benchOk.body) === show({ approve: true, note: '可以' })
      && show(benchNo.body) === show({ approve: false, note: '不行' }) && show(forwardRoute('bench-mcp', 'reject', 'sales-1:12', { note: ' 只写了 note ' }).body) === show({ approve: false, note: '只写了 note' }) && forwardRoute('bench-mcp', 'reject', 'sales-1:12', { note: '  ' }).error?.body?.error === 'reason_required' && forwardRoute('bench-mcp', 'grant', 'sales-1:12', {}) === null,
      '换算表·台的 MCP 授予申请：坏 id 一律拒；路径固定；请求体只有 approve 和 note（夹带的 approve、session、tools 不进去）；不批没有理由拒；表外的答法没有', show({ benchThrough, benchOk, benchNo }));
    // 条目自带的答复地址：只收同源的、/api/ 开头的相对路径；每种答法另写的地址同样核
    const { answerVia } = await import(at('server/src/services/attention.ts'));
    const throwsOn = (path, answers = { ok: { body: {} } }) => { try { answerVia('POST', path, answers); return false; } catch { return true; } };
    const viaBad = ['https://elsewhere.example/api/x', '//elsewhere.example/api/x', 'api/x', '/apix', '/api/', '/login/x', '/api/x?y=1', '/api/x#y', '/api/../x', '/api/x/../y', '/api/x//y', '/api/x y', '/api/x\\y', '/API/x'];
    const viaThrough = viaBad.filter((x) => !throwsOn(x));
    const viaOk = answerVia('POST', '/api/work-items/wi_1/release', { release: { body: {} }, withdraw: { path: '/api/work-items/wi_1/withdraw', body: {} }, answer: { body: {}, input: { pick: { to: 'answer', required: true, options: ['a', 'b'] } } } });
    check(viaThrough.length === 0 && throwsOn('/api/x', { a: { path: 'https://elsewhere.example/api/x', body: {} } }) && throwsOn('/api/x', { a: { path: '/api/../x', body: {} } })
      && viaOk.path === '/api/work-items/wi_1/release' && viaOk.answers.withdraw.path === '/api/work-items/wi_1/withdraw' && viaOk.answers.answer.input.pick.options.join() === 'a,b',
      '条目自带的答复地址：外部地址、不是 /api/ 开头、带查询串或 ..、双斜杠一律不收（顶层和每种答法另写的都核）；合规的原样带出', show({ viaThrough }));
    const bind = forwardRoute('principal-pending', 'bind', 'synthetic:a/b?c', { principal: 'user:x', create: true, reason: 'r', display_name: 'd', provider: 'evil' });
    check(through.length === 0 && ok.path === '/api/mcp/access-requests/12/reject' && ok.method === 'POST' && show(ok.body) === show({ note: 'n' })
      && bind.path === '/api/principals/bind' && show(Object.keys(bind.body).sort()) === show(['create', 'external_id', 'principal', 'provider', 'reason']) && bind.body.provider === 'synthetic' && bind.body.external_id === 'a/b?c'
      && forwardRoute('mcp-access', 'delete', '1', {}) === null && forwardRoute('mcp-access', 'approve', '../1', {}).error && forwardRoute('change-requests', 'approve', '1', {}) === null,
      '换算表：坏 id 一律拒；路径固定、id 编码；请求体只取这一种答法的字段（夹带的 status、path、display_name、provider 都不进去）；表外的答法没有；变更申请不再转发（直接调同一处判断）', show({ through, ok, bind }));
  }

  const data = join(OUT, 'data'), home = join(OUT, 'home');
  for (const d of [data, home, join(OUT, 'ext')]) mkdirSync(d, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, DATA_DIR: data, NODE_ENV: 'test', ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'on', WM_CONTROL_PORT: '0', IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(OUT, 'ext'), MARKET_PUBLIC_URL: 'http://market.synthetic.invalid', A2A_OUTBOX_BACKOFF_SCALE: '100000' };
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SEED], { env, encoding: 'utf8' });
  const m = /SEEDED (.*)/.exec(seeded.stdout);
  if (!m) throw new Error(`造数据失败：${seeded.stderr.slice(-800)}`);
  const S = JSON.parse(m[1]);
  let base = '';
  const boot = async () => {
    const port = await freePort();
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { log += String(d); }); child.stderr.on('data', (d) => { log += String(d); });
    base = `http://127.0.0.1:${port}`;
    for (let i = 0, ok = false; !ok; i++) {
      if (i > 200 || child.exitCode !== null) throw new Error(`实例没起来：${log.slice(-800)}`);
      try { ok = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
      if (!ok) await new Promise((r) => setTimeout(r, 200));
    }
  };
  /** 被杀：不给它收尾的机会 */
  const kill = async () => { child.kill('SIGKILL'); await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r))); };
  await boot();
  const SAME = { 'sec-fetch-site': 'same-origin' };
  const ADMIN = { ...SAME, cookie: `session_id=${SESSIONS.admin}` }; // 会话登录的管理员（user:root-admin）：留痕里看得出是谁
  const call = async (method, path, headers, body) => {
    const r = await fetch(base + path, { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    let json = null; try { json = await r.json(); } catch { /* 不是 JSON */ }
    return { status: r.status, body: json };
  };
  const MGMT = { ...SAME, cookie: `session_id=${SESSIONS.noAdminFlag}` };
  const answer = (source, source_id, ans, input = {}, headers = ADMIN, extra = {}) => call('POST', '/api/attention/answer', headers, { source, source_id: String(source_id), answer: ans, input, ...extra });
  // 属主处理站内管理事项，纯管理层会话核代办放行和席位答复。
  {
    await call('GET', '/api/auth/me', ADMIN);
    await call('GET', '/api/auth/viewer', MGMT);
    const g = await call('POST', '/api/grants', {}, { principal: 'user:no-flag', role: 'management', scope: '*', reason: '合成：持有管理层授予的人' });
    await call('POST', `/api/grants/${g.body?.grant?.id}/submit`, {}, {});
    const ok = await call('POST', `/api/grants/${g.body?.grant?.id}/approve`, {}, {});
    if (ok.status !== 200) throw new Error(`管理层授予没放成：${JSON.stringify(ok)}`);
  }
  const db = () => new DatabaseSync(join(data, 'workbench-market.db'), { readOnly: true });
  const q = (sql, ...a) => { const c = db(); try { return c.prepare(sql).all(...a); } finally { c.close(); } };
  /** 比较时去掉每一行里必然不同的：自增 id、时间、指向各自那一条的外键 */
  const strip = (rows, drop = []) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !['id', 'at', 'created_at', 'updated_at', 'decided_at', 'reviewed_at', 'published_at', 'last_seen', ...drop].includes(k))));
  const same = (a, b) => show(a) === show(b);
  // 新入口和原路由各调一次是两次独立的写：时间列可能跨秒。比对这两份时把时间列抹成占位符，别的字段照旧逐字段比。
  // 「同一轮再答返回第一次的结果」那几处仍用 same（必须逐字节相同，时间也不能变）
  const TIME_KEYS = new Set(['at', 'created_at', 'updated_at', 'decided_at', 'reviewed_at', 'published_at', 'last_seen']);
  const untimed = (x) => JSON.parse(JSON.stringify(x ?? null, (k, v) => (TIME_KEYS.has(k) ? '<时间>' : v)));
  const sameApart = (a, b) => same(untimed(a), untimed(b));

  // ---------- 一、新入口和旧入口逐字段相同 ----------
  {
    // 新入口：审核人是认出来的管理员（user:root-admin），自报的 reviewed_by 不收；不通过要写理由。旧入口照旧收 reviewed_by（这里填同一个人）、理由可选
    const n = await answer('change-requests', S.cr.rejectNew, 'reject', { reviewed_by: 'alice', reason: '合成理由' });
    const o = await call('POST', `/api/change-requests/${S.cr.rejectOld}/reject`, ADMIN, { reviewed_by: 'user:root-admin', reason: '合成理由' });
    const rows = (id) => strip(q('SELECT * FROM change_requests WHERE id = ?', id), ['slug']);
    check(n.status === o.status && sameApart({ ...n.body.result, id: 0 }, { ...o.body, id: 0 }) && same(rows(S.cr.rejectNew), rows(S.cr.rejectOld)) && rows(S.cr.rejectNew)[0].status === 'rejected'
      && rows(S.cr.rejectNew)[0].reviewed_by === 'user:root-admin' && rows(S.cr.rejectNew)[0].reviewed_by_principal === 'user:root-admin' && rows(S.cr.rejectNew)[0].review_note === '合成理由',
      '变更申请·拒绝：和旧入口同一处判断——状态码、应答、申请那一行（状态、审核人、认出来的审核人、理由）逐字段相同；自报的 reviewed_by 不收', show({ n, o, rows: [rows(S.cr.rejectNew), rows(S.cr.rejectOld)] }));
    const noReason = await answer('change-requests', S.cr.dup, 'reject', { reviewed_by: 'alice' });
    check(noReason.status === 400 && noReason.body?.result?.error === 'reason_required' && q('SELECT status FROM change_requests WHERE id = ?', S.cr.dup)[0].status === 'pending', '新入口不通过不写理由：400，申请不动', show(noReason));
    const na = await answer('change-requests', S.cr.approveNew, 'approve', { reviewed_by: 'alice' });
    const oa = await call('POST', `/api/change-requests/${S.cr.approveOld}/approve`, ADMIN, { reviewed_by: 'user:root-admin' });
    const norm = (b) => JSON.parse(JSON.stringify(b).replaceAll(String(S.cr.approveNew), 'X').replaceAll(String(S.cr.approveOld), 'X').replaceAll('approveNew', 'Y').replaceAll('approveOld', 'Y'));
    check(na.status === oa.status && na.status >= 400 && sameApart(norm(na.body.result), norm(oa.body)) && same(rows(S.cr.approveNew), rows(S.cr.approveOld)),
      `变更申请·批准失败（台不存在）：原路由的失败（${oa.status}）原样交回，不吞；申请那一行两边一样没变`, show({ na, oa }));
    check(q('SELECT 1 FROM attention_answers WHERE source = ? AND source_id = ?', 'change-requests', String(S.cr.approveNew)).length === 0, '失败的那次不记账：还可以再答');
  }
  {
    const n = await answer('mcp-access', S.mcp.new, 'approve', { note: '同意' });
    const o = await call('POST', `/api/mcp/access-requests/${S.mcp.old}/approve`, ADMIN, { note: '同意' });
    const req = (id) => strip(q('SELECT * FROM mcp_access_requests WHERE id = ?', id), ['session_id']);
    const grants = (name) => q('SELECT grants FROM mcp_sessions WHERE name = ?', name)[0].grants;
    const norm = (b) => JSON.parse(JSON.stringify(b).replace(/"(id|session_id)":\d+/g, '"$1":0').replace(/session-(new|old)/g, 'session-X'));
    check(n.status === o.status && n.status === 200 && sameApart(norm(n.body.result), norm(o.body)) && same(req(S.mcp.new), req(S.mcp.old)) && grants('session-new') === grants('session-old') && req(S.mcp.new)[0].decided_by.length > 0,
      'MCP 权限申请·批准：应答、申请那一行（状态、批准人、备注）、会话的授权逐字段相同', show({ n, o, rows: [req(S.mcp.new), req(S.mcp.old)] }));
  }
  {
    const n = await answer('owner-pending', '1', 'answer', { summary: '可以' });
    const v = q('SELECT key FROM workbench_vars WHERE workbench_id = ? AND key LIKE ?', S.board, 'answer.%');
    const audit = q('SELECT key FROM workbench_var_audit WHERE workbench_id = ? AND key LIKE ?', S.board, 'answer.%');
    check(n.status === 404 && n.body?.error === 'attention_source_unknown' && v.length === 0 && audit.length === 0,
      '#1094 待属主看板已退役：从「关注」答它回 404 attention_source_unknown，看板台上不写答复常量、不留审计', show({ n, v, audit }));
  }
  {
    const n = await answer('principal-pending', 'synthetic:ext-new', 'bind', { principal: 'user:bound-x', create: true, reason: '对接' });
    const o = await call('POST', '/api/principals/bind', ADMIN, { provider: 'synthetic', external_id: 'ext-old', principal: 'user:bound-y', create: true, reason: '对接' });
    const ident = (e) => strip(q('SELECT * FROM principal_identities WHERE provider = ? AND external_id = ?', 'synthetic', e), ['external_id', 'external_key', 'principal_id']);
    const princ = (p) => strip(q('SELECT * FROM principals WHERE id = ?', p), ['id_key']).map((r) => ({ ...r, id: undefined }));
    const norm = (b) => JSON.parse(JSON.stringify(b).replace(/bound-[xy]/g, 'bound-Z').replace(/ext-(new|old)/g, 'ext-Z'));
    check(n.status === o.status && n.status === 200 && sameApart(norm(n.body.result), norm(o.body)) && same(ident('ext-new'), ident('ext-old')) && ident('ext-new').length === 1 && same(princ('user:bound-x'), princ('user:bound-y')),
      '待对接·绑定：外部身份那一行、新建的主体、应答逐字段相同', show({ n: norm(n.body.result), o: norm(o.body), i: [ident('ext-new'), ident('ext-old')], p: [princ('user:bound-x'), princ('user:bound-y')] }));
  }
  {
    const itemOf = (ev) => `wi_${ev}`;
    const n = await answer('work-items', itemOf(S.release.new), 'release', {}, MGMT);
    // 「关注」的放行转给事项的放行入口（团队没有负责人，管理层代办）：和直接调那个入口逐字段相同
    const o = await call('POST', `/api/work-items/${itemOf(S.release.old)}/release`, MGMT, {});
    // 放行之后投递 worker 会马上去试发（发不出去会记 retry、改 attempts），那是 worker 的事、先后不定：只比两个入口造成的那几种动作
    const dl = (ev) => strip(q('SELECT target_team, status FROM workbench_event_deliveries WHERE event_id = ?', ev)).map((d) => ({ ...d, status: d.status === 'held' ? 'held' : d.status === 'cancelled' ? 'cancelled' : 'released' }));
    const lg = (ev) => strip(q("SELECT actor, action, detail FROM workbench_event_log WHERE event_id = ? AND action IN ('recorded', 'held', 'queued', 'released', 'cancelled') ORDER BY id", ev));
    const st = (ev) => q('SELECT state FROM work_items WHERE id = ?', itemOf(ev))[0]?.state;
    const norm = (b) => JSON.parse(JSON.stringify(b).replace(/wbe-[0-9a-f]{16}/g, 'wbe-X').replace(/"(id|delivery_id)":\d+/g, '"$1":0'));
    const acting = lg(S.release.new).filter((r) => r.action === 'released').map((r) => JSON.parse(r.detail).acting_for);
    check(n.status === o.status && n.status === 200 && sameApart(norm(n.body.result), norm(o.body)) && same(dl(S.release.new), dl(S.release.old)) && same(lg(S.release.new), lg(S.release.old)) && st(S.release.new) === 'delivered' && st(S.release.old) === 'delivered' && acting.length > 0 && acting.every((a) => a === 'team-lead') && lg(S.release.new).filter((r) => r.action === 'released').every((r) => r.actor === 'user:no-flag'),
      '事项·放行（转给事项的放行入口，管理层代办）：投递、事件日志（谁放行的、代谁办）、事项状态、应答逐字段相同', show({ n, o, logs: [lg(S.release.new), lg(S.release.old)] }));
    const nw = await answer('work-items', itemOf(S.withdraw.new), 'withdraw');
    const ow = await call('POST', `/api/task-center/tasks/${S.withdrawTask.old}/withdraw`, ADMIN, {});
    const task = (id) => strip(q('SELECT status FROM tasks WHERE id = ?', id));
    const tev = (id) => strip(q('SELECT type, actor, actor_kind, payload_json FROM task_events WHERE task_id = ? ORDER BY id', id));
    const normW = (b) => JSON.parse(JSON.stringify(b).replace(/"id":\d+/g, '"id":0'));
    check(nw.status === ow.status && nw.status === 200 && sameApart(normW(nw.body.result), normW(ow.body)) && same(task(S.withdrawTask.new), task(S.withdrawTask.old)) && same(tev(S.withdrawTask.new), tev(S.withdrawTask.old)) && same(dl(S.withdraw.new), dl(S.withdraw.old)) && st(S.withdraw.new) === 'cancelled' && st(S.withdraw.old) === 'cancelled',
      '事项·撤回（转给任务中心的撤回）：任务状态、任务事件（谁撤回的）、投递、事项状态、应答逐字段相同', show({ nw, ow, tev: [tev(S.withdrawTask.new), tev(S.withdrawTask.old)] }));
  }

  // ---------- 二、无权的人 ----------
  for (const [who, h] of [['会话登录的非管理员', { ...SAME, cookie: `session_id=${SESSIONS.alpha}` }], ['远程匿名', { ...SAME, 'x-forwarded-for': '198.51.100.7' }], ['口令不对', { ...SAME, 'x-admin-token': 'nope' }]]) {
    const n = await answer('change-requests', S.cr.dup, 'reject', { reviewed_by: 'mallory' }, h);
    const o = await call('POST', `/api/change-requests/${S.cr.dup}/reject`, h, { reviewed_by: 'mallory' });
    check(n.status === o.status && n.status === 403 && same(n.body, o.body) && q('SELECT status FROM change_requests WHERE id = ?', S.cr.dup)[0].status === 'pending', `${who}从新入口答：被拒的方式（状态码、正文）和旧入口一样，申请没动`, show({ n, o }));
  }
  {
    // 过得了写请求总门、但这个来源看不到：本机命令行（回环直连、不带浏览器标记）不过写门，但变更申请的管理门不认它。
    // 入口自己回旧入口无权时那个拒绝（同一个守卫写出来的）
    const oldList = await call('GET', '/api/change-requests', {});
    const n = await answer('change-requests', S.cr.dup, 'reject', { reviewed_by: 'cli' }, {});
    check(oldList.status === 403 && n.status === 403 && same(n.body, oldList.body) && q('SELECT status FROM change_requests WHERE id = ?', S.cr.dup)[0].status === 'pending',
      '看不到这个来源的人（本机命令行之于变更申请）从新入口答：状态码、正文和旧入口无权时一样，没转、没动', show({ n, oldList }));
  }
  {
    const r = await answer('change-requests', 999999, 'reject', { reviewed_by: 'alice' });
    check(r.status === 404 && r.body?.error === 'attention_item_not_found', '看得到这个来源、但列表里没有这一条（也没答过）：404，不转给原路由', show(r));
    const u = await answer('no-such-source', '1', 'approve');
    const t = await answer('tasks', 'market:run-1', 'approve');
    const x = await answer('change-requests', S.cr.dup, 'delete', { reviewed_by: 'alice' });
    check(u.status === 404 && t.status === 400 && x.status === 400 && x.body.error === 'attention_answer_not_offered', '不认识的来源 404；统一待办没有答法、表里没有的答法 400', show({ u, t, x }));
  }

  // ---------- 三、重复答、并发答 ----------
  {
    const a = await answer('change-requests', S.cr.dup, 'reject', { reason: '第一次' });
    const b = await answer('change-requests', S.cr.dup, 'reject', { reason: '第二次' });
    const row = q('SELECT status, reviewed_by, review_note FROM change_requests WHERE id = ?', S.cr.dup)[0];
    check(a.status === 200 && !a.body.duplicate && b.status === 200 && b.body.duplicate === true && same(b.body.result, a.body.result) && row.review_note === '第一次',
      '同一条答两次：第二次返回第一次的结果（duplicate），不再生效（理由还是第一次的）', show({ a, b, row }));
    const [r1, r2] = await Promise.all([answer('change-requests', S.cr.race, 'reject', { reason: 'p1' }), answer('change-requests', S.cr.race, 'reject', { reason: 'p2' })]);
    const done = [r1, r2].filter((r) => r.status === 200 && !r.body.duplicate), told = [r1, r2].filter((r) => r.status === 409 || r.body?.duplicate === true);
    const who = q('SELECT reviewed_by FROM change_requests WHERE id = ?', S.cr.race)[0].reviewed_by;
    check(done.length === 1 && told.length === 1 && who === done[0].body.result.reviewed_by, '两个人同时答：一个生效，另一个被告知已处理（正在处理或已答过）', show({ r1, r2, who }));
  }

  // ---------- 三之一、「我处理过的」写得出是哪一件 ----------
  {
    const board = async (h) => (await call('GET', '/api/attention', h)).body.items;
    const mine = async (h) => (await call('GET', '/api/knowledge/remember/recent', h));
    const written = (await board(ADMIN)).find((x) => x.source === 'principal-pending' && x.source_id === 'synthetic:ext-title')?.title;
    const forged = { title: '伪造的标题' };
    const kept = () => q("SELECT title FROM attention_answers WHERE source = 'principal-pending' AND source_id LIKE 'synthetic:ext-title%'").map((r) => r.title);
    const bad = await answer('principal-pending', 'synthetic:ext-title', 'bind', { principal: '不成样子', ...forged }, ADMIN, forged);
    const afterBad = kept();
    const a = await answer('principal-pending', 'synthetic:ext-title', 'bind', { principal: 'user:bound-title', create: true, ...forged }, ADMIN, forged);
    const b = await answer('principal-pending', 'synthetic:ext-title', 'bind', { principal: 'user:bound-title', create: true, title: '再答一次的标题' }, ADMIN, { title: '再答一次的标题' });
    const row = (await mine(ADMIN)).body.items.find((x) => x.source === 'principal-pending' && x.source_id === 'synthetic:ext-title');
    const others = await Promise.all([MGMT, { ...SAME, cookie: `session_id=${SESSIONS.alpha}` }].map(mine));
    check(!!written && bad.status >= 400 && afterBad.length === 0 && a.status === 200 && b.body?.duplicate === true && same(kept(), [written]) && row?.title === written,
      '答过的在「我处理过的」里写得出是哪一件：记的是清单里写着的标题，外层和 input 里自带的 title 都不算；没办成的不留，再答一次不改', show({ written, bad, afterBad, a: a.status, b: b.body?.duplicate, kept: kept(), row }));
    check(others.every((r) => !JSON.stringify(r.body).includes(written)), '别人的「我处理过的」里没有这一条，也看不到它的标题', show(others));
  }

  // ---------- 三之二、重放答过的一条：先判权，再认重复 ----------
  {
    // 事项来源（无权的人、换答法）的重放在 work-item-creator-test 的 L20 节
    const TOKEN = { ...SAME, 'x-admin-token': ADMIN_TOKEN };
    // 管理员放行过的待过目事项：普通登录的人（什么都看不到）、员工对它发另一种答法或同一种答法，和对不存在的事项一样，不是 200、不带上一次的结果
    {
      const released = `wi_${S.release.new}`, ghostItem = 'wi_no_such_item_replay';
      const out = [];
      for (const [who, h] of [['alpha', { ...SAME, cookie: `session_id=${SESSIONS.alpha}` }], ['beta', { ...SAME, cookie: `session_id=${SESSIONS.beta}` }]]) {
        for (const ans of ['withdraw', 'release']) {
          const got = await answer('work-items', released, ans, {}, h), ghost = await answer('work-items', ghostItem, ans, {}, h);
          out.push({ who, ans, same: got.status === ghost.status && same(got.body, ghost.body), got });
        }
      }
      check(out.every((o) => o.same && o.got.status !== 200 && !o.got.body?.result), '管理员放行过的事项：不是当事人的人用任意答法重放，应答和不存在的事项一样，不是 200、不带上一次的事件号和结果', show(out.filter((o) => !o.same || o.got.status === 200)));
    }
    // 管理员里换一个人（口令）重放会话管理员答过的变更申请：和不存在的一样，不拿别人的结果
    const tReplay = await answer('change-requests', S.cr.dup, 'reject', { reason: '口令重放' }, TOKEN);
    const tGhost = await answer('change-requests', 999998, 'reject', { reason: '口令重放' }, TOKEN);
    check(tReplay.status === tGhost.status && tReplay.status === 404 && same(tReplay.body, tGhost.body), '别的答的人（管理口令）重放会话管理员答过的一条：和不存在时一样', show({ tReplay, tGhost }));
  }

  // ---------- 四、转发的硬约束 ----------
  {
    const bad = ['1/../../attention/answer', '1?x=1', '../principals/bind', '0x1', '1 ', '%2e%2e'];
    const rs = [];
    for (const id of bad) rs.push(await answer('change-requests', id, 'reject', { reason: '合成' }));
    check(rs.every((r) => r.status === 404 || r.status === 400), '路径只来自写死的表：id 不是数字（含 ..、查询串、编码过的路径）就到不了任何路由', show(rs.map((r) => r.status)));
    const e = await answer('change-requests', S.cr.extra, 'reject', { reason: '合成', reviewed_by: 'alice', status: 'approved', reviewed_at: 'x' }, ADMIN, { path: '/api/principals/bind', method: 'PUT' });
    const row = q('SELECT status, reviewed_by FROM change_requests WHERE id = ?', S.cr.extra)[0];
    check(e.status === 200 && row.status === 'rejected' && row.reviewed_by === 'user:root-admin', '请求体只取这一种答法的字段：input 里多带的 status、reviewed_at、自报的 reviewed_by，外层多带的 path 和 method 都不起作用', show({ e, row }));
    const b2 = await answer('principal-pending', 'synthetic:ext-extra', 'bind', { principal: 'user:bound-e', create: true, reason: '对接', display_name: '夹带的名字' });
    const p = q('SELECT display_name FROM principals WHERE id = ?', 'user:bound-e')[0];
    check(b2.status === 200 && p && p.display_name !== '夹带的名字', '绑定时夹带 display_name：不透传给原路由', show({ b2, p }));
    // 身份原样：留痕里记「谁」的那一处（MCP 申请的批准人），是会话登录的那个管理员，不是本机命令行、不是口令
    const decided = q('SELECT decided_by FROM mcp_access_requests WHERE id = ?', S.mcp.new)[0]?.decided_by;
    check(decided === q('SELECT decided_by FROM mcp_access_requests WHERE id = ?', S.mcp.old)[0]?.decided_by && !/^(cli|admin-token)$/.test(decided), '身份原样带过去：MCP 申请的批准人是会话登录的那个管理员（和旧入口一样），不是本机命令行或口令', show({ decided }));
  }

  // ---------- 五、新写的两类 ----------
  {
    // 席位的提问：管理门（口令）看得到全部，但答复是替建立人做业务决定（L21）——口令不带答法、答了被拒；持有管理层授予的人（user:no-flag）代办
    const TOKEN = { ...SAME, 'x-admin-token': ADMIN_TOKEN };
    const before = await call('GET', '/api/attention', TOKEN);
    const tokenRow = before.body.items.find((x) => x.source === 'seat-asks' && x.source_id === String(S.ask.delivery));
    const byToken = await answer('seat-asks', S.ask.delivery, 'answer', { text: '口令答' }, TOKEN);
    const stillOpen = JSON.parse(q('SELECT open_asks FROM work_items WHERE id = ?', `wi_${S.ask.event}`)[0].open_asks).length;
    check(tokenRow && tokenRow.answers.length === 0 && [400, 403].includes(byToken.status) && stillOpen === 1,
      '席位的提问在「关注」里；口令看得到但不带答法，答了被拒（L21：只过了管理门不能替建立人做决定），提问还开着', show({ tokenRow, byToken, stillOpen }));
    const mrow = (await call('GET', '/api/attention', MGMT)).body?.items?.find((x) => x.source === 'seat-asks' && x.source_id === String(S.ask.delivery));
    check(JSON.stringify(mrow?.answers) === JSON.stringify(['answer']), '持有管理层授予的人：「关注」里这条带答法', show(mrow));
    const a = await answer('seat-asks', S.ask.delivery, 'answer', { text: '店铺 A' }, MGMT);
    const it = q('SELECT state, open_asks FROM work_items WHERE id = ?', `wi_${S.ask.event}`)[0];
    const after = await call('GET', '/api/attention', ADMIN);
    check(a.status === 200 && a.body.result.sent === false && a.body.result.reason === 'receiver_is_v1' && JSON.parse(it.open_asks).length === 0 && !after.body.items.some((x) => x.source === 'seat-asks'),
      '答席位的提问：记在事项上、合上提问，「关注」里不再有它；对方是 v1，按 06 不发回答事件（sent:false 写明原因）', show({ a, it }));
    const again = await answer('seat-asks', S.ask.delivery, 'answer', { text: '店铺 B' }, MGMT);
    check(again.status === 200 && again.body.duplicate === true && again.body.result.item_id === a.body.result.item_id, '再答一次：返回第一次的结果');
    const v = await answer('work-items', S.ready.verify, 'verify');
    const r0 = await answer('work-items', S.ready.ret, 'return', {});
    const r = await answer('work-items', S.ready.ret, 'return', { reason: '差异没标' });
    const st = (id) => q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
    const last = q("SELECT fact, actor, detail FROM work_item_log WHERE item_id = ? ORDER BY seq DESC LIMIT 1", S.ready.ret)[0];
    check(v.status === 200 && st(S.ready.verify) === 'done' && r0.status === 400 && r.status === 200 && st(S.ready.ret) === 'progress' && last.fact === 'return' && last.actor === 'user:root-admin' && JSON.parse(last.detail).reason === '差异没标' && JSON.parse(last.detail).acting_for === 'creator',
      '事项的验收（ready → done）和退回（要理由，ready → progress；日志记谁、为什么、代建立人办）', show({ v, r0, r, last }));
  }

  // ---------- 六、同一个 id 再次进入待处理；占位的期限；被杀之后重启 ----------
  {
    const rw = () => { const c = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 }); c.exec('PRAGMA busy_timeout = 5000'); return c; };
    const facts = (id, list) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
      const at = (p) => ${JSON.stringify(pathToFileURL(ROOT).href)} + '/' + p;
      const { root } = await import(at('server/src/root-context.ts'));
      const { WorkItemService } = await import(at('server/src/services/work-item.ts'));
      await root.plugin(WorkItemService);
      for (const f of ${JSON.stringify(list)}) { const r = root.get('workItems').apply(${JSON.stringify(id)}, f); if (!r.ok) { console.log('FAIL ' + JSON.stringify(r)); process.exit(1); } }
      console.log('DONE');`], { env: { ...env }, encoding: 'utf8' });
    // 事项：退回 → 席位再报 ready → 「关注」又列出 → 验收，要真的生效
    const id = S.ready.again;
    const r1 = await answer('work-items', id, 'return', { reason: '再核一遍' });
    const f = facts(id, [{ kind: 'report', status: 'ready', source: 'seat', id: 'again-ready-2', actor: 'seat:checker' }]);
    const listed = (await call('GET', '/api/attention', ADMIN)).body.items.some((x) => x.source === 'work-items' && x.source_id === id && x.category === 'accept');
    const v = await answer('work-items', id, 'verify');
    const st = q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
    check(r1.status === 200 && f.stdout.includes('DONE') && listed && v.status === 200 && v.body.duplicate === false && st === 'done',
      '事项退回之后再次进入「等验收」：「关注」又列出它，验收真的生效（不是返回上次退回的结果）', show({ r1: r1.body, f: f.stdout + f.stderr.slice(-200), listed, v: v.body, st }));
    const v2 = await answer('work-items', id, 'verify');
    check(v2.status === 200 && v2.body.duplicate === true && same(v2.body.result, v.body.result), '这一轮再验收一次：返回这一轮第一次的结果', show({ v2, v: v.body }));

    // 待对接：绑定 → 解绑、这个人又来登录（又出现在清单里，比上一轮答成的时间晚）→ 能再对接
    const b1 = await answer('principal-pending', 'synthetic:ext-round', 'bind', { principal: 'user:round-1', create: true, reason: '第一次' });
    const c = rw();
    c.prepare("DELETE FROM principal_identities WHERE provider = 'synthetic' AND external_id = 'ext-round'").run();
    // 同一秒里又出现（不能靠时间分轮）：清单那一行是新插入的
    c.prepare("INSERT INTO principal_pending (provider, external_id, display_name) VALUES ('synthetic', 'ext-round', 'again')").run();
    c.close();
    const b2 = await answer('principal-pending', 'synthetic:ext-round', 'bind', { principal: 'user:round-2', create: true, reason: '第二次' });
    const bound = q("SELECT principal_id FROM principal_identities WHERE provider = 'synthetic' AND external_id = 'ext-round'")[0]?.principal_id;
    const b3 = await answer('principal-pending', 'synthetic:ext-round', 'bind', { principal: 'user:round-3', create: true, reason: '第三次' });
    check(b1.status === 200 && b2.status === 200 && b2.body.duplicate === false && bound === 'user:round-2' && b3.body.duplicate === true && b3.body.result.principal.id === 'user:round-2',
      '待对接：绑定之后这条外部身份又出现在清单里（同一秒里也算），是新的一轮，能再对接；这一轮再答返回这一轮的结果', show({ b1: b1.status, b2: b2.body, bound, b3: b3.body }));

    // 出现序号本身：还在清单里时再来登录（主体服务的 upsert）不换号；删掉再插入换一个更大的号，删光之后也不回退
    const c4 = rw();
    const up = () => c4.prepare("INSERT INTO principal_pending (provider, external_id, display_name) VALUES ('synthetic', 'ext-seq', 'x') ON CONFLICT(provider, external_id) DO UPDATE SET display_name = excluded.display_name, last_seen = datetime('now')").run();
    const num = () => c4.prepare("SELECT appearance FROM principal_pending WHERE provider = 'synthetic' AND external_id = 'ext-seq'").get().appearance;
    up(); const a1 = num(); up(); const a2 = num();
    c4.prepare('DELETE FROM principal_pending').run(); up(); const a3 = num();
    c4.close();
    check(a1 > 0 && a2 === a1 && a3 > a1, '出现序号：还在清单里时再来不换号；删掉（清单删光）再进来换一个更大的号', show({ a1, a2, a3 }));

    // 占位的期限：过期的占位当它不存在；没过期的照旧告诉对方「正在处理」
    const c2 = rw();
    c2.prepare("INSERT INTO attention_answers (source, source_id, answer, state, at) VALUES ('change-requests', ?, 'reject', 'pending', datetime('now', '-10 minutes'))").run(String(S.cr.ttl));
    c2.prepare("INSERT INTO attention_answers (source, source_id, answer, state) VALUES ('change-requests', ?, 'reject', 'pending')").run(String(S.cr.fresh));
    c2.close();
    const t1 = await answer('change-requests', S.cr.ttl, 'reject', { reason: '合成' });
    const t2 = await answer('change-requests', S.cr.fresh, 'reject', { reason: '合成' });
    check(t1.status === 200 && !t1.body.duplicate && t2.status === 409 && t2.body.result.error === 'attention_answer_in_progress', '占位有期限：过了期限的占位不再挡人；没过期的照旧回「正在处理」', show({ t1: t1.status, t2 }));

    // 进程在答的途中被杀：占位留在库里；重启之后清掉，能再答
    const c3 = rw();
    c3.prepare("INSERT INTO attention_answers (source, source_id, answer, state) VALUES ('change-requests', ?, 'reject', 'pending')").run(String(S.cr.crash));
    c3.close();
    const stuck = await answer('change-requests', S.cr.crash, 'reject', { reason: '合成' });
    await kill();
    await boot();
    const after = await answer('change-requests', S.cr.crash, 'reject', { reason: '合成' });
    check(stuck.status === 409 && after.status === 200 && after.body.duplicate === false && q('SELECT status FROM change_requests WHERE id = ?', S.cr.crash)[0].status === 'rejected' && log.includes('启动时清掉'),
      '占位后进程被杀：重启时清掉残留的占位（日志里留一行），这一条能再答', show({ stuck: stuck.status, after: after.status }));
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}`);
  if (log) console.log(log.split("\n").filter((l) => !l.includes("self-probe")).slice(-40).join("\n"));
} finally {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); }); if (child.exitCode === null) child.kill('SIGKILL'); }
  rmSync(OUT, { recursive: true, force: true });
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
