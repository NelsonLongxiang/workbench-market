#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107：助理凭本人签的代办委托（作用域 ask:answer）替本人回答团队的提问。只给两个工具：ask_list、ask_answer。
 * 起真实服务器（隔离数据目录 + 假登录提供方），走真的换席位令牌、真的签委托、真的 MCP 调用。全是合成值。
 *   造数据：别的团队在本人的事上问（两件）、助理自己团队问的一件、别人的事一件、认不出节点的一件。
 *   一 没签委托：工具看不到、调不了。
 *   二 签委托：只有答提问时不用选台；按台的作用域照旧要选台。
 *   三 只列得出「本人的事 + 别的团队问的」；其余答不了。
 *   四 答成一次：记在本人名下带「经助理」。
 *   五 别人拿不走；不能当普通授权发给任何会话。
 *   六 每次现判：撤委托、撤助理标记、本人停用、开关关着。本人在页面上答照旧。
 *
 *   node scripts/delegated-ask-test.mjs
 */
import { spawn } from './owned-script-fixture.mjs';
import { spawnSync } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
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
const DATA = join(ROOT, 'tmp', 'delegated-ask-' + process.pid);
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

/** 每件事：谁建的、问的是哪一队 */
const CASES = {
  other: { by: 'user:alpha', team: H2.team, url: H2.root, q: '用哪个仓？' },
  second: { by: 'user:alpha', team: H2.team, url: H2.root, q: '几号前要？' },
  own: { by: 'user:alpha', team: H1.team, url: H1.root, q: '自己队问的' },
  theirs: { by: 'user:beta', team: H2.team, url: H2.root, q: '别人的事' },
  ghost: { by: 'user:alpha', team: 'ghost/canvas/main', url: 'https://ghost.example.test', q: '认不出的节点' },
  // 助理自己那台宿主上的另一支队：合法的跨团队对照
  side: { by: 'user:alpha', team: 'node-one/canvas/side', url: H1.root, q: '同一台机器上别的队问的' },
  // 下面这些投递上的团队名都对不上名册里的任何一队
  ownCase: { by: 'user:alpha', team: 'Node-One/canvas/Main', url: H1.root, q: '自己队换了大小写' },
  ownSlash: { by: 'user:alpha', team: 'node-one/canvas/main/', url: H1.root, q: '自己队多一个斜杠' },
  ownSpace: { by: 'user:alpha', team: 'node-one/canvas/ main', url: H1.root, q: '自己队里夹空格' },
  ownWide: { by: 'user:alpha', team: 'node-one/canvas/ｍａｉｎ', url: H1.root, q: '自己队写成全角' },
  forged: { by: 'user:alpha', team: 'node-one/canvas/not-a-team', url: H1.root, q: '自己宿主上编的队名' },
  unknown: { by: 'user:alpha', team: 'node-two/canvas/not-a-team', url: H2.root, q: '认得的宿主上没有的队' },
  otherCase: { by: 'user:alpha', team: 'Node-Two/canvas/main', url: H2.root, q: '别的队换了大小写' },
};
/** 团队名对不上名册的、和自己队写法等价的：一律留给本人 */
const REFUSED_TEAMS = ['ownCase', 'ownSlash', 'ownSpace', 'ownWide', 'forged', 'unknown', 'otherCase'];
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
  db.prepare("UPDATE workbench_event_deliveries SET target_team = ?, target_url = ?, status = 'sent', sent_at = '2026-01-01 00:00:00', decision = 'ask', decision_reason = ?, decided_by = 'bob', decided_at = '2026-01-01 00:00:01' WHERE id = ?").run(c.team, c.url, c.q, delivery);
  db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'market', 'sent', '{}')").run(e, delivery);
  const ask = Number(db.prepare("INSERT INTO workbench_event_log (event_id, delivery_id, actor, action, detail) VALUES (?, ?, 'receiver:bob', 'decision:ask', ?)").run(e, delivery, JSON.stringify({ reason: c.q })).lastInsertRowid);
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
async function seatToken(h, seatId) {
  const b = { v: 1, root: h.root, host: h.id, seat_id: seatId, ts: Date.now(), nonce: `n${String(++nonce).padStart(15, '0')}`, aud: BASE };
  const sig = edSign(undefined, Buffer.from(JSON.stringify(['wm-seat-token/1', b.root, b.host, b.seat_id, b.ts, b.nonce, b.aud])), h.key).toString('base64');
  const r = await fetch(BASE + '/api/a2a/seat-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...b, sig }) });
  const j = await r.json();
  if (!j.token) throw new Error('换不到席位令牌：' + JSON.stringify(j));
  return j.token;
}
const rpc = async (token, method, params) => (await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
async function tool(token, name, args) {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  const text = r.result?.content?.[0]?.text ?? '';
  let json = null; try { json = JSON.parse(text); } catch {}
  return { answered: r.result !== undefined && r.result.isError !== true, failed: r.result?.isError === true, rpcError: r.error?.code ?? null, json, text };
}
const ASK_TOOLS = ['ask_list', 'ask_answer'];
const listed = async (token) => ((await rpc(token, 'tools/list', {})).result?.tools ?? []).map((t) => t.name).filter((n) => ASK_TOOLS.includes(n));
const can = async (token) => (await tool(token, 'ask_list', {})).answered;

try {
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SEED], { env: ENV, encoding: 'utf8' });
  const m = /SEEDED (.*)/.exec(seeded.stdout);
  if (!m) throw new Error('造数据失败：' + seeded.stderr.slice(-1200));
  const S = JSON.parse(m[1]);
  const logged = (name) => sql("SELECT actor, detail FROM work_item_log WHERE item_id = ? AND fact = 'answer' AND rejected = ''", S[name].item_id).map((r) => ({ actor: r.actor, ...JSON.parse(r.detail) }));
  await start();
  const A = SESSIONS.alpha;
  await api('GET', '/api/person/delegations', A);
  await api('GET', '/api/person/delegations', SESSIONS.beta);
  seedHost(H1, [['node-one/00000001', 'seat-mine'], ['node-one/00000002', 'seat-else'], ['node-one/00000003', 'seat-side', 'node-one/canvas/side']]);
  seedHost(H2, [['node-two/00000001', 'seat-mine']]);
  const assignment = Number(sql("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, assistant, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, 'user:alpha', 'cli', ?, 1, ?, ?) RETURNING id", MINE.host, MINE.team, MINE.seat, MINE.seat_id, Date.now(), H1.root, H1.full)[0].id);
  const mine = await seatToken(H1, 'seat-mine');
  const sibling = await seatToken(H1, 'seat-else');
  const twin = await seatToken(H2, 'seat-mine');

  console.log('代建事项（问二）');
  const request = { title: '助理代建测试', intent: '测试本人授权', deliverable: '合成结果', team: 'dsh/canvas/team-a', idempotency_key: 'create-assistant-01' };
  const tasksCount = () => sql('SELECT COUNT(*) AS n FROM work_item_requests')[0].n;
  const beforeCreate = tasksCount();
  const make = (token, args = request) => tool(token, 'work_create', args);
  const deniedCreate = async (token, args = request) => (await make(token, args)).rpcError === -32601;
  ok('无委托无法代建', await deniedCreate(mine) && tasksCount() === beforeCreate);
  const issueCreate = (scopes) => api('POST', '/api/person/delegations', A, { seat: MINE, scopes, expires_in_days: 7 });
  const answerOnly = await issueCreate(['ask:answer']);
  ok('只持答复委托时无法代建', answerOnly.status === 201 && await deniedCreate(mine));
  await api('DELETE', '/api/person/delegations/' + (answerOnly.body?.delegation?.id ?? answerOnly.body?.id), A);
  const createGrant = await issueCreate(['work:create']);
  const createId = createGrant.body?.delegation?.id ?? createGrant.body?.id;
  ok('本人签发不按台的代建委托', createGrant.status === 201 && !!createId);
  ok('其他席位、另节点同名席位均无法冒用委托', await deniedCreate(sibling, { ...request, delegation_id: createId }) && await deniedCreate(twin, { ...request, delegation_id: createId }) && tasksCount() === beforeCreate);
  ok('伪造创建人字段被拒', (await make(mine, { ...request, principal: 'user:beta' })).failed && tasksCount() === beforeCreate);
  const over = await make(mine, { ...request, area: 'missing-area' });
  ok('当前没有领域触发权限时拒绝且未写入', over.failed && tasksCount() === beforeCreate, over);
  const created = await make(mine);
  const createdId = created.json?.item_id;
  ok('代建结果只进入待过目并带来源', created.answered && created.json?.held === true && created.json?.created_via === 'assistant' && typeof createdId === 'string', created);
  const createdDetail = await api('GET', '/api/work-items/' + createdId, A);
  ok('本人读到代建标记且可撤回', createdDetail.status === 200 && createdDetail.body?.item?.creator_principal === 'user:alpha' && createdDetail.body?.item?.created_via === 'assistant' && createdDetail.body?.can_withdraw_delegated === true, createdDetail.status);
  const replay = await make(mine);
  ok('同键同请求只返回原事项', replay.answered && replay.json?.duplicate === true && replay.json?.item_id === createdId && tasksCount() === beforeCreate + 1, replay);
  ok('同键不同请求拒绝且不新增事项', (await make(mine, { ...request, title: '修改标题' })).failed && tasksCount() === beforeCreate + 1);
  const revokeCreate = await api('DELETE', '/api/person/delegations/' + createId, A);
  ok('撤销后现有令牌对重放和新建均被拒绝', revokeCreate.status === 200 && await deniedCreate(mine) && await deniedCreate(mine, { ...request, idempotency_key: 'create-assistant-02' }) && tasksCount() === beforeCreate + 1);
  const withdrawPath = '/api/work-items/' + createdId + '/decision';
  const otherWithdrawal = await api('POST', withdrawPath, SESSIONS.beta, { answer: 'withdraw' });
  const ownerWithdrawal = await api('POST', withdrawPath, A, { answer: 'withdraw' });
  const final = await api('GET', '/api/work-items/' + createdId, A);
  ok('仅本人可撤回，撤回后事项处于 cancelled', otherWithdrawal.status === 404 && ownerWithdrawal.status === 200 && final.body?.item?.state === 'cancelled' && !final.body?.can_withdraw_delegated, [otherWithdrawal.status, ownerWithdrawal.status, final.body?.item?.state]);

  console.log('一、没签委托');
  ok('目录里没有这两个工具', (await listed(mine)).length === 0);
  const before = await tool(mine, 'ask_answer', { ...S.other, text: '仓甲' });
  ok('调不了，事项上没有多出答复', before.rpcError === -32601 && !(await can(mine)) && logged('other').length === 0, before);

  console.log('二、签委托');
  const seed = legacySeed(join(DATA, 'workbench-market.db'));
  seed.department('alpha', '合成部门甲');
  seed.grant('user:alpha', 'dept-member', 'dept:alpha');
  sql("INSERT INTO bench_views (slug, title, created_by, created_at, department_id, team_host, team, workbench_id) VALUES ('bench-pd', '合成台', 'test', ?, 'alpha', '', '', NULL)", Date.now());
  const readOnly = await api('POST', '/api/person/delegations', A, { seat: MINE, scopes: ['bench:read'], benches: ['bench-pd'], expires_in_days: 7 });
  const readOnlyAnswer = await tool(mine, 'ask_answer', { ...S.other, text: 'x' });
  ok('只有读台的委托：拿不到提问工具', readOnly.status === 201 && (await listed(mine)).length === 0 && readOnlyAnswer.rpcError === -32601 && logged('other').length === 0, [readOnly.status, readOnlyAnswer]);
  await api('DELETE', `/api/person/delegations/${readOnly.body?.delegation?.id ?? readOnly.body?.id}`, A);
  const noBench = await api('POST', '/api/person/delegations', A, { seat: MINE, scopes: ['bench:read'], benches: [], expires_in_days: 7 });
  ok('按台的作用域没选台：照旧 400', noBench.status === 400, noBench);
  const extra = await api('POST', '/api/person/delegations', A, { seat: MINE, scopes: ['ask:answer'], benches: ['any-bench'], expires_in_days: 7 });
  ok('只选答提问却带了台：400', extra.status === 400, extra);
  const sign = () => api('POST', '/api/person/delegations', A, { seat: MINE, scopes: ['ask:answer'], expires_in_days: 7 });
  const issued = await sign();
  ok('只选答提问、不选台：签成', issued.status === 201, issued);
  const delegationId = issued.body?.delegation?.id ?? issued.body?.id;
  ok('目录里有这两个工具了', (await listed(mine)).sort().join() === [...ASK_TOOLS].sort().join(), await listed(mine));

  console.log('三、能看到、能答哪些');
  const list = await tool(mine, 'ask_list', {});
  const ids = (list.json?.asks ?? []).map((a) => a.ask_id).sort();
  ok('只列出本人的事上、名册里核得出的别的团队问的那三条', list.answered && ids.join() === [S.other.ask_id, S.second.ask_id, S.side.ask_id].sort().join(), list.text.slice(0, 300));
  const one = (list.json?.asks ?? []).find((a) => a.ask_id === S.other.ask_id);
  ok('带事项编号和问题原文', one?.item_id === S.other.item_id && one?.question === CASES.other.q, one);
  const own = await tool(mine, 'ask_answer', { ...S.own, text: '我替你答' });
  ok('自己团队问的：不让代答，说明要本人去页面', own.failed && own.text.includes('seat_ask_from_own_team') && logged('own').length === 0, own);
  const ghost = await tool(mine, 'ask_answer', { ...S.ghost, text: 'x' });
  ok('认不出是哪一队问的：同样不让', ghost.failed && ghost.text.includes('seat_ask_from_own_team') && logged('ghost').length === 0, ghost);
  for (const name of REFUSED_TEAMS) {
    const r = await tool(mine, 'ask_answer', { ...S[name], text: 'x' });
    ok(`${CASES[name].q}（${CASES[name].team}）：不让代答`, r.failed && r.text.includes('seat_ask_from_own_team') && logged(name).length === 0, r.text.slice(0, 200));
  }
  // 节点把助理这个席位挪到了 side 队（分配记录上还是原来的队）：side 队的提问就成了「自己队问的」
  sql("UPDATE a2a_roster_node_seats SET team = 'node-one/canvas/side' WHERE peer_root = ? AND seat_id = 'seat-mine'", H1.root);
  const moved = await tool(mine, 'ask_answer', { ...S.side, text: 'x' });
  const stillOld = await tool(mine, 'ask_answer', { ...S.own, text: 'x' });
  sql("UPDATE a2a_roster_node_seats SET team = ? WHERE peer_root = ? AND seat_id = 'seat-mine'", H1.team, H1.root);
  ok('席位现在挪到了哪一队，那一队和分配上记的队都不让代答', moved.failed && moved.text.includes('seat_ask_from_own_team') && stillOld.failed && logged('side').length === 0 && logged('own').length === 0, [moved.text, stillOld.text]);
  const side = await tool(mine, 'ask_answer', { ...S.side, text: '可以' });
  ok('同一台机器上别的队问的（名册里核得出）：能答', side.answered && logged('side').length === 1, side);
  const theirs = await tool(mine, 'ask_answer', { ...S.theirs, text: 'x' });
  const missing = await tool(mine, 'ask_answer', { item_id: S.theirs.item_id, ask_id: 999999, text: 'x' });
  ok('别人的事：和不存在回同一句', theirs.failed && theirs.text === missing.text && theirs.text.includes('seat_ask_not_found') && logged('theirs').length === 0, [theirs.text, missing.text]);
  const crossed = await tool(mine, 'ask_answer', { item_id: S.own.item_id, ask_id: S.other.ask_id, text: 'x' });
  ok('事项和提问编号对不上：当不存在', crossed.failed && crossed.text.includes('seat_ask_not_found'), crossed);
  const blank = await tool(mine, 'ask_answer', { ...S.other, text: '   ' });
  ok('空答复不收', blank.failed && logged('other').length === 0, blank);

  // 本人是那支团队的负责人（看得到别人的事），又持管理层授予（自己在页面上能替别人答）；这条路不开给助理
  sql("INSERT INTO team_leads (host, team, principal_id, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, 'user:alpha', 'cli', ?, ?, ?)", H2.id, H2.team, Date.now(), H2.root, H2.full);
  seed.grant('user:alpha', 'management', '*');
  const seen = await api('GET', `/api/work-items/${S.theirs.item_id}`, A);
  ok('前提：本人在页面上看得到这件别人的事、也能答', seen.status === 200 && seen.body?.can?.answer === true, [seen.status, seen.body?.can]);
  const asManager = await tool(mine, 'ask_answer', { ...S.theirs, text: 'x' });
  const managerList = (await tool(mine, 'ask_list', {})).json?.asks ?? [];
  ok('本人持管理层授予：助理照样看不到、答不了别人的事', asManager.failed && asManager.text.includes('seat_ask_not_found') && !managerList.some((a) => a.ask_id === S.theirs.ask_id) && logged('theirs').length === 0, [asManager.text, managerList.length]);
  sql("UPDATE grants SET status = 'revoked' WHERE principal_id = 'user:alpha' AND role = 'management'");
  sql("UPDATE team_leads SET ended_at = ?, ended_by = 'cli' WHERE principal_id = 'user:alpha'", Date.now() + 1000);

  console.log('四、答成一次');
  const done = await tool(mine, 'ask_answer', { ...S.other, text: '仓甲' });
  ok('答成了', done.answered, done);
  const rows = logged('other');
  ok('事项上记在本人名下，带「经助理」', rows.length === 1 && rows[0].actor === 'user:alpha' && rows[0].via === 'assistant' && rows[0].answer === '仓甲', rows);
  ok('服务端日志记下替谁、凭哪份委托', out.split('\n').some((l) => l.includes('"source":"delegated-ask"') && l.includes('"by":"user:alpha"') && l.includes(delegationId)), out.slice(-300));
  ok('列表里没有它了', !(await tool(mine, 'ask_list', {})).json?.asks.some((a) => a.ask_id === S.other.ask_id));
  await tool(mine, 'ask_answer', { ...S.other, text: '仓乙' });
  ok('再答一次不会多记一条、不改原答复', logged('other').length === 1 && logged('other')[0].answer === '仓甲', logged('other'));

  console.log('五、别人拿不走');
  for (const [who, token] of [['同一宿主的别的席位', sibling], ['别的宿主上同一个席位号', twin]]) {
    const r = await tool(token, 'ask_answer', { ...S.second, text: 'x' });
    ok(`${who}：看不到、调不了`, (await listed(token)).length === 0 && r.rpcError === -32601, r);
  }
  const asAdmin = async (method, path, body) => fetch(BASE + path, { method, headers: { 'x-admin-token': 'delegated-admin', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const plain = await (await asAdmin('POST', '/api/mcp/sessions', { name: 'plain-session' })).json();
  const granted = await asAdmin('PUT', `/api/mcp/sessions/${plain.id}/grants`, { grants: ['ask_answer'] });
  ok('管理员不能把它当普通授权发给会话', granted.status === 400, `${granted.status} ${await granted.text()}`);
  const catalog = await (await fetch(BASE + '/api/mcp/tools', { headers: { 'x-admin-token': 'delegated-admin' } })).json();
  ok('管理员的工具清单里标着「只凭委托」，授权页据此不列', [...ASK_TOOLS, 'work_create'].every((n) => catalog.find((t) => t.name === n)?.delegated_only === true) && catalog.filter((t) => t.delegated_only).length === ASK_TOOLS.length + 1, catalog.filter((t) => t.delegated_only));
  const p = await tool(plain.token, 'ask_answer', { ...S.second, text: 'x' });
  ok('普通 MCP 会话：看不到、调不了', typeof plain.token === 'string' && (await listed(plain.token)).length === 0 && p.rpcError === -32601, p);
  const asked = await tool(plain.token, 'access_request', { tools: ['ask_answer'], reason: '合成申请' });
  ok('也申请不了', asked.failed, asked);
  ok('以上都没有写进事项', logged('second').length === 0);

  console.log('六、每次现判');
  ok('前提：现在读得到', await can(mine));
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
  const revoked = await api('DELETE', `/api/person/delegations/${delegationId}`, A);
  const after = await tool(mine, 'ask_answer', { ...S.second, text: 'x' });
  ok('本人撤销 → 立即调不了，目录里也没了', revoked.status === 200 && after.rpcError === -32601 && (await listed(mine)).length === 0 && logged('second').length === 0, after);
  await sign();
  ok('前提：重新签了又行', await can(mine));
  const page = await api('POST', `/api/work-items/${S.second.item_id}/asks/${S.second.ask_id}/answer`, A, { text: '周五' });
  ok('本人在页面上答照旧，记录里没有「经助理」', page.status === 200 && logged('second').length === 1 && logged('second')[0].via === undefined, [page, logged('second')]);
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
console.log(`delegated-ask-test: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
