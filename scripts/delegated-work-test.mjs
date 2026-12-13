#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 第 5 项第一片：助理凭本人签的代办委托（作用域 work:read）看本人安排的事的进度。只给两个只读工具：work_list、work_get。
 * 起真实服务器（隔离数据目录 + 假登录提供方），走真的换席位令牌、真的签委托、真的 MCP 调用。全是合成值。
 *   一 没签委托、只签了答提问：看不到、调不了。
 *   二 签了：只列本人建的事；看得到进度和提问；别人的事和不存在回同一句。
 *   三 本人是负责人又持管理层授予：照样看不到别人的事。
 *   四 只读：看多少次事项上都不多一行。
 *   五 别人拿不走；不能当普通授权发给任何会话。
 *   五补 席位换票重放被拒、只持 work:read 时事项答复被拒，事项原样保留。
 *   六 委托自然到期后，原令牌的读取被拒，目录隐藏只读工具。
 *   七 每次现判：撤委托、撤助理标记、本人停用、开关关着。
 *
 *   node scripts/delegated-work-test.mjs
 */
import { spawn } from './owned-script-fixture.mjs';
import { spawnSync } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { createHash, generateKeyPairSync, randomUUID, sign as edSign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SESSIONS } from './identity-fake-provider.mjs';
import { legacySeed } from './lib/legacy-dept-seed.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href;
const at = (p) => pathToFileURL(join(ROOT, p)).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`.slice(0, 500)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => { const s = netServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const DATA = join(ROOT, 'tmp', 'delegated-work-' + process.pid);
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const ENV = { ...process.env, IDENTITY_SEAM_ROOT: ROOT, DATA_DIR: DATA, PORT: String(PORT), WM_CONTROL_PORT: '0', NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN: 'delegated-admin', MARKET_PUBLIC_URL: BASE, WM_OUTBOUND: 'off', REDIS_URL: '', WM_LOGIN_GATE: '' };

/** 一台合成宿主 */
function host(name) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pk = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const full = 'sha256:' + createHash('sha256').update(Buffer.from(pk, 'base64')).digest('hex');
  return { name, key: privateKey, pk, full, id: full.slice(7, 15), root: `https://${name}.example.test`, team: `${name}/canvas/main` };
}
const H1 = host('node-one'), H2 = host('node-two');
const MINE = { host: H1.id, team: H1.team, seat: 'node-one/00000001', seat_id: 'seat-mine' };

/** 本人两件（一件团队在问）、别人一件 */
const CASES = {
  asked: { by: 'user:alpha', team: H2.team, url: H2.root, q: '用哪个仓？' },
  quiet: { by: 'user:alpha', team: H2.team, url: H2.root, q: '' },
  theirs: { by: 'user:beta', team: H2.team, url: H2.root, q: '别人的事' },
};
const SEED = `
const { db } = await import(${JSON.stringify(at('server/src/db.ts'))});
const ev = await import(${JSON.stringify(at('server/src/workbench-events.ts'))});
const { root } = await import(${JSON.stringify(at('server/src/root-context.ts'))});
const { WorkItemService } = await import(${JSON.stringify(at('server/src/services/work-item.ts'))});
ev.initWorkbenchEvents();
await root.plugin(WorkItemService);
const items = root.get('workItems');
db.prepare("INSERT INTO bindings (target_type, target_slug, agent_node, direction, mode, notify_url, created_by) VALUES ('sop', 'task-center', 'dsh/canvas/team-a', 'notify', 'read', 'http://127.0.0.1:1', 'seed')").run();
const out = {};
for (const [name, c] of Object.entries(${JSON.stringify(CASES)})) {
  const id = Number(db.prepare("INSERT INTO tasks (title, status, published_at, published_by) VALUES (?, 'published', '2026-01-01 00:00:00', 'root-admin')").run('合成事项 ' + name).lastInsertRowid);
  const fields = { title: '合成事项 ' + name, intent: 'i', references: '', deliverable: 'd', target: '', due: '' };
  db.exec('BEGIN IMMEDIATE');
  const e = ev.recordTaskCenterEvent({ id, data: fields, stepValue: (k) => fields[k], publishedBy: 'root-admin', requesterPrincipal: c.by, publisherPrincipal: 'user:root-admin', templateVersion: 1, materialSha256: 'h', agentDispatch: true, centerOn: true, arranged: { team: 'dsh/canvas/team-a', submitter: 'human:root-admin' } });
  db.exec('COMMIT');
  const delivery = db.prepare('SELECT id FROM workbench_event_deliveries WHERE event_id = ?').get(e).id;
  db.prepare("UPDATE workbench_event_deliveries SET target_team = ?, target_url = ?, status = 'sent', sent_at = '2026-01-01 00:00:00' WHERE id = ?").run(c.team, c.url, delivery);
  db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'market', 'sent', '{}')").run(e, delivery);
  let ask = 0;
  if (c.q) {
    db.prepare("UPDATE workbench_event_deliveries SET decision = 'ask', decision_reason = ?, decided_by = 'bob', decided_at = '2026-01-01 00:00:01' WHERE id = ?").run(c.q, delivery);
    ask = Number(db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'receiver:bob', 'decision:ask', ?)").run(e, delivery, JSON.stringify({ reason: c.q })).lastInsertRowid);
  }
  items.syncEvent(e);
  out[name] = { item_id: 'wi_' + e, ask_id: ask };
}
console.log('SEEDED ' + JSON.stringify(out));
process.exit(0);
`;

let child, out = '';
async function start(extra = {}) {
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env: { ...ENV, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const end = Date.now() + 40_000;
  while (Date.now() < end && child.exitCode === null) { try { if ((await fetch(BASE + '/api/health')).status === 200) return; } catch {} await sleep(200); }
  throw new Error('服务器没起来：' + out.slice(-1500));
}
async function stop() { if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } }
const sql = (text, ...args) => { const d = new DatabaseSync(join(DATA, 'workbench-market.db'), { timeout: 5000 }); try { d.exec('PRAGMA busy_timeout = 5000'); return /^\s*select|returning/i.test(text) ? d.prepare(text).all(...args) : d.prepare(text).run(...args); } finally { d.close(); } };
const api = async (method, path, session, body) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: `session_id=${session}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, body: json };
};
const now = () => new Date().toISOString();
function seedHost(h, seats) {
  sql("INSERT INTO a2a_peers (id, root_url, zone, public_key, key_fingerprint, status, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'test', ?, ?)", `peer_${h.id}`, h.root, h.name, h.pk, h.full, now(), now());
  sql('INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, ?, ?, ?)', h.id, h.root, h.full, h.name, now(), now());
  for (const [seat, seatId, team = h.team] of seats) sql("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成席', 'assistant', ?)", h.root, h.full, h.id, team, seat, seatId, now());
}
let nonce = 0;
/** 签一份换令牌的请求体（sig 用节点私钥）；发出前的样子留着，重放就是把这一份原样再发一次 */
function signedSeatTokenRequest(h, seatId) {
  const b = { v: 1, root: h.root, host: h.id, seat_id: seatId, ts: Date.now(), nonce: `n${String(++nonce).padStart(15, '0')}`, aud: BASE };
  const sig = edSign(undefined, Buffer.from(JSON.stringify(['wm-seat-token/1', b.root, b.host, b.seat_id, b.ts, b.nonce, b.aud])), h.key).toString('base64');
  return JSON.stringify({ ...b, sig });
}
const postSeatToken = async (body) => { const r = await fetch(BASE + '/api/a2a/seat-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body }); return { status: r.status, body: await r.json() }; };
async function seatToken(h, seatId) {
  const j = await postSeatToken(signedSeatTokenRequest(h, seatId));
  if (!j.body.token) throw new Error('换不到席位令牌：' + JSON.stringify(j.body));
  return j.body.token;
}
const rpc = async (token, method, params) => (await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
async function tool(token, name, args) {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  const text = r.result?.content?.[0]?.text ?? '';
  let json = null; try { json = JSON.parse(text); } catch {}
  return { answered: r.result !== undefined && r.result.isError !== true, failed: r.result?.isError === true, rpcError: r.error?.code ?? null, json, text };
}
const WORK_TOOLS = ['work_list', 'work_get'];
const listed = async (token) => ((await rpc(token, 'tools/list', {})).result?.tools ?? []).map((t) => t.name).filter((n) => WORK_TOOLS.includes(n));
const can = async (token) => (await tool(token, 'work_list', {})).answered;

try {
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SEED], { env: ENV, encoding: 'utf8' });
  const m = /SEEDED (.*)/.exec(seeded.stdout);
  if (!m) throw new Error('造数据失败：' + seeded.stderr.slice(-1200));
  const S = JSON.parse(m[1]);
  await start();
  const A = SESSIONS.alpha;
  await api('GET', '/api/person/delegations', A);
  await api('GET', '/api/person/delegations', SESSIONS.beta);
  seedHost(H1, [['node-one/00000001', 'seat-mine'], ['node-one/00000002', 'seat-else']]);
  seedHost(H2, [['node-two/00000001', 'seat-mine']]);
  const assignment = Number(sql("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, assistant, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, 'user:alpha', 'cli', ?, 1, ?, ?) RETURNING id", MINE.host, MINE.team, MINE.seat, MINE.seat_id, Date.now(), H1.root, H1.full)[0].id);
  const mine = await seatToken(H1, 'seat-mine');
  const sibling = await seatToken(H1, 'seat-else');
  const twin = await seatToken(H2, 'seat-mine');
  const sign = (scopes) => api('POST', '/api/person/delegations', A, { seat: MINE, scopes, expires_in_days: 7 });
  const idOf = (r) => r.body?.delegation?.id ?? r.body?.id;

  console.log('一、没签、签别的');
  const none = await tool(mine, 'work_list', {});
  ok('没签委托：看不到、调不了', (await listed(mine)).length === 0 && none.rpcError === -32601, none);
  const asksOnly = await sign(['ask:answer']);
  const stillNone = await tool(mine, 'work_get', { item_id: S.asked.item_id });
  ok('只签了答提问：拿不到看进度的工具', asksOnly.status === 201 && (await listed(mine)).length === 0 && stillNone.rpcError === -32601, [asksOnly.status, stillNone]);
  await api('DELETE', `/api/person/delegations/${idOf(asksOnly)}`, A);

  console.log('二、签了以后');
  const issued = await sign(['work:read']);
  ok('只选「看我安排的事」、不选台：签成', issued.status === 201, issued);
  const delegationId = idOf(issued);
  ok('目录里有这两个工具，没有答提问的', (await listed(mine)).sort().join() === [...WORK_TOOLS].sort().join() && !((await rpc(mine, 'tools/list', {})).result?.tools ?? []).some((t) => t.name === 'ask_answer'), await listed(mine));
  const logRows = () => sql('SELECT COUNT(*) AS n FROM work_item_log')[0].n;
  const before = logRows();
  const list = await tool(mine, 'work_list', {});
  const ids = (list.json?.items ?? []).map((i) => i.item_id).sort();
  ok('只列本人建的两件', list.answered && ids.join() === [S.asked.item_id, S.quiet.item_id].sort().join(), list.text.slice(0, 300));
  const asked = (list.json?.items ?? []).find((i) => i.item_id === S.asked.item_id);
  const quiet = (list.json?.items ?? []).find((i) => i.item_id === S.quiet.item_id);
  ok('说得出哪件在等本人回答', asked?.waiting_on_you?.includes('answer') && !quiet?.waiting_on_you?.includes('answer'), [asked, quiet]);
  const one = await tool(mine, 'work_get', { item_id: S.asked.item_id });
  ok('单件：带标题、状态、提问原文和经过', one.answered && one.json?.title === '合成事项 asked' && typeof one.json.state === 'string' && JSON.stringify(one.json.asks).includes('用哪个仓？') && Array.isArray(one.json.timeline) && one.json.timeline.length > 0, one.text.slice(0, 300));
  const theirs = await tool(mine, 'work_get', { item_id: S.theirs.item_id });
  const missing = await tool(mine, 'work_get', { item_id: 'wi_wbe-0000000000000000' });
  ok('别人的事：和不存在回同一句', theirs.failed && theirs.text === missing.text && theirs.text.includes('work_item_not_found') && !theirs.text.includes('合成事项'), [theirs.text, missing.text]);
  const bad = await tool(mine, 'work_list', { state: 'no-such-state' });
  ok('状态写错：说清楚', bad.failed && bad.text.includes('work_items_state_invalid'), bad);
  ok('服务端日志记下替谁、凭哪份委托', out.split('\n').some((l) => l.includes('"source":"delegated-work"') && l.includes('"by":"user:alpha"') && l.includes(delegationId)), out.slice(-300));

  console.log('三、本人在页面上看得到别人的事');
  const seed = legacySeed(join(DATA, 'workbench-market.db'));
  sql("INSERT INTO team_leads (host, team, principal_id, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, 'user:alpha', 'cli', ?, ?, ?)", H2.id, H2.team, Date.now(), H2.root, H2.full);
  seed.grant('user:alpha', 'management', '*');
  const seen = await api('GET', `/api/work-items/${S.theirs.item_id}`, A);
  ok('前提：本人是那队负责人又持管理层授予，页面上看得到', seen.status === 200, seen.status);
  const asManager = await tool(mine, 'work_get', { item_id: S.theirs.item_id });
  const managerList = (await tool(mine, 'work_list', {})).json?.items ?? [];
  ok('助理照样看不到', asManager.failed && asManager.text.includes('work_item_not_found') && managerList.length === 2, [asManager.text, managerList.length]);
  ok('看了这么多次，事项上一行都没多', logRows() === before, [before, logRows()]);

  console.log('四、别人拿不走');
  for (const [who, token] of [['同一宿主的别的席位', sibling], ['别的宿主上同一个席位号', twin]]) {
    const r = await tool(token, 'work_list', {});
    ok(`${who}：看不到、调不了`, (await listed(token)).length === 0 && r.rpcError === -32601, r);
  }
  const asAdmin = async (method, path, body) => fetch(BASE + path, { method, headers: { 'x-admin-token': 'delegated-admin', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const plain = await (await asAdmin('POST', '/api/mcp/sessions', { name: 'plain-session' })).json();
  const granted = await asAdmin('PUT', `/api/mcp/sessions/${plain.id}/grants`, { grants: ['work_list'] });
  ok('管理员不能把它当普通授权发给会话', granted.status === 400, granted.status);
  const catalog = await (await fetch(BASE + '/api/mcp/tools', { headers: { 'x-admin-token': 'delegated-admin' } })).json();
  ok('管理员的工具清单里标着「只凭委托」', WORK_TOOLS.every((n) => catalog.find((t) => t.name === n)?.delegated_only === true), catalog.filter((t) => t.delegated_only));
  const p = await tool(plain.token, 'work_list', {});
  ok('普通 MCP 会话：看不到、调不了', typeof plain.token === 'string' && (await listed(plain.token)).length === 0 && p.rpcError === -32601, p);
  ok('也申请不了', (await tool(plain.token, 'access_request', { tools: ['work_get'], reason: '合成申请' })).failed);

  console.log('五、同一份席位换票签名只接受一次');
  const replayBody = signedSeatTokenRequest(H1, 'seat-mine');
  const sigHash = createHash('sha256').update(Buffer.from(JSON.parse(replayBody).sig, 'base64')).digest('hex');
  const sigCount = () => sql('SELECT COUNT(*) AS n FROM a2a_sig_seen WHERE sig_hash = ?', sigHash)[0].n;
  const tokenCount = () => sql('SELECT COUNT(*) AS n FROM a2a_seat_tokens')[0].n;
  const tokensBefore = tokenCount();
  const first = await postSeatToken(replayBody);
  ok('首次换票登记签名并发一张令牌', first.status === 200 && typeof first.body?.token === 'string' && sigCount() === 1 && tokenCount() === tokensBefore + 1, first.status);
  const replay = await postSeatToken(replayBody);
  ok('原样重放返回 401 且不发新令牌', replay.status === 401 && replay.body?.error === 'seat_token_refused' && !replay.body?.token && tokenCount() === tokensBefore + 1 && sigCount() === 1, replay.status);
  const replayLog = sql('SELECT outcome, reason, verified FROM a2a_seat_token_log WHERE host = ? AND seat_id = ? ORDER BY id DESC LIMIT 1', H1.id, 'seat-mine')[0];
  ok('审计记录验签通过的重放拒绝', replayLog?.outcome === 'refused' && replayLog.reason === 'replay' && replayLog.verified === 1, replayLog);
  ok('重放后原有令牌仍可读', await can(mine));

  console.log('六、只持 work:read 时禁止写同一事项');
  const answerArgs = { ...S.asked, text: '合成答复' };
  const itemSnapshot = () => JSON.stringify({
    item: sql('SELECT * FROM work_items WHERE id = ?', S.asked.item_id),
    log: sql('SELECT * FROM work_item_log WHERE item_id = ? ORDER BY seq', S.asked.item_id),
  });
  const itemBefore = itemSnapshot();
  const denied = await tool(mine, 'ask_answer', answerArgs);
  ok('work:read 不能回答本人事项的提问', denied.rpcError === -32601 && !denied.answered, denied);
  ok('答复被拒后事项行与经过不变', itemSnapshot() === itemBefore);
  ok('同一令牌仍可读该事项', (await tool(mine, 'work_get', { item_id: S.asked.item_id })).answered);

  console.log('七、委托随时间到期');
  // 签发接口的最短有效期是一天。在隔离测试库从原委托复制一条短期夹具，保留签发记录的不可变约束。
  const revokedForExpiry = await api('DELETE', `/api/person/delegations/${delegationId}`, A);
  ok('原委托已撤销，仅短期夹具可用于到期对照', revokedForExpiry.status === 200 && !(await can(mine)));
  const expiringId = randomUUID();
  const createdAt = Date.now();
  const expiresAt = createdAt + 2500;
  const inserted = sql(`INSERT INTO person_delegations
    (id, principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, created_at, expires_at)
    SELECT ?, principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, ?, ?
    FROM person_delegations WHERE id = ?`, expiringId, createdAt, expiresAt, delegationId);
  ok('短期委托夹具已写入', inserted.changes === 1);
  ok('截止前同一张令牌可读', await can(mine) && Date.now() < expiresAt);
  await sleep(Math.max(0, expiresAt - Date.now()) + 20);
  const afterExpiry = await tool(mine, 'work_list', {});
  ok('委托到期后，同一张令牌的读取被拒', afterExpiry.rpcError === -32601 && !afterExpiry.answered, afterExpiry);
  ok('到期后目录隐藏两个只读工具', (await listed(mine)).length === 0);
  const expiryRow = sql('SELECT expires_at, revoked_at FROM person_delegations WHERE id = ?', expiringId)[0];
  ok('到期的委托仍保留且没有撤销标记', expiryRow?.expires_at === expiresAt && expiryRow.revoked_at === null, expiryRow);
  await api('DELETE', `/api/person/delegations/${expiringId}`, A);

  console.log('八、每次现判');
  const renewed = await sign(['work:read']);
  const renewedId = idOf(renewed);
  ok('到期后重新签发可读委托', renewed.status === 201 && !!renewedId);
  ok('前提：现在看得到', await can(mine));
  for (const [name, change, undo, args] of [
    ['撤掉助理标记', 'UPDATE seat_assignments SET assistant = 0 WHERE id = ?', 'UPDATE seat_assignments SET assistant = 1 WHERE id = ?', [assignment]],
    ['席位改派给别人', "UPDATE seat_assignments SET principal_id = 'user:beta' WHERE id = ?", "UPDATE seat_assignments SET principal_id = 'user:alpha' WHERE id = ?", [assignment]],
    ['本人停用', "UPDATE principals SET status = 'disabled' WHERE id = ?", "UPDATE principals SET status = 'active' WHERE id = ?", ['user:alpha']],
  ]) {
    sql(change, ...args);
    const during = await can(mine);
    sql(undo, ...args);
    ok(`${name} → 下一次就不行；改回来又行`, !during && await can(mine));
  }
  const revoked = await api('DELETE', `/api/person/delegations/${renewedId}`, A);
  ok('本人撤销 → 立即看不到，目录里也没了', revoked.status === 200 && !(await can(mine)) && (await listed(mine)).length === 0, revoked);
  await sign(['work:read']);
  ok('前提：重新签了又行', await can(mine));
  const answerGrant = await sign(['ask:answer']);
  ok('对照前提：本人签发答提问委托', answerGrant.status === 201);
  const beforeAllowedAnswer = itemSnapshot();
  const allowedAnswer = await tool(mine, 'ask_answer', answerArgs);
  ok('签发 ask:answer 后，相同请求成功并写入事项', allowedAnswer.answered && itemSnapshot() !== beforeAllowedAnswer, allowedAnswer);
  await stop();
  await start({ WM_ASSISTANT_SEAT_MARK: 'off' });
  const again = await seatToken(H1, 'seat-mine');
  ok('助理标记开关关着：看不到、调不了', !(await can(again)) && (await listed(again)).length === 0);
} catch (e) {
  fail++;
  console.log('  ✗ 跑不下去：' + String(e?.stack ?? e).slice(0, 900));
} finally {
  await stop();
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`delegated-work-test: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
