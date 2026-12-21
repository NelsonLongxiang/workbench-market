#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 问二：助理凭本人签的「替我安排事项」委托（work:create）代建事项——对抗组与撤回边界。
 * 起真实服务器（隔离数据目录 + 假登录提供方），走真的换席位令牌、真的签委托、真的 MCP 调用。全是合成值。
 *   一 领域权限（本人当下的权限，不是签委托那一次）：真实已启用、有负责人的领域。
 *       本人没有这个领域的授予 → 403 area_trigger_forbidden，不写；给了 area-member → 建成、落在领域上；
 *       收回本人领域权之后 → 新建和同键重放都 403。
 *   二 强制待过目：本人是目标团队负责人（页面上建会免过目直派）、本人是属主（有放行权）时，助理代建仍进 held，不直派。
 *   三 每次现判：本人停用、席位改派、撤助理标记、委托到期 → 下一次就调不了；改回来又行。
 *   四 普通会话拿不到：管理员不能授、会话不能申请、调不了；目录里标着只凭委托。
 *   五 撤回边界（POST /api/work-items/:id/withdraw）：
 *       本人自建的 held 事项不能走代建撤回；已放行（delivered）后撤回被拒；
 *       看得见事项的团队负责人、管理层不能撤；本人撤回后投递行是 cancelled；
 *       /decision 对 withdraw 仍回 400 creator_answer_not_allowed（旧契约不变）。
 *
 *   node scripts/delegated-work-create-test.mjs
 *   node scripts/delegated-work-create-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed, seedArea } from './lib/area-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const PRELOAD = pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href;
const at = (p) => pathToFileURL(join(ROOT, p)).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`.slice(0, 600)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const show = (v) => JSON.stringify(v).slice(0, 400);
const freePort = async () => { const s = netServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const OUT = join(ROOT, 'tmp', `delegated-work-create-${process.pid}`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const DATA = join(OUT, 'data');
mkdirSync(DATA, { recursive: true });
const DB = join(DATA, 'workbench-market.db');
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const ENV = { ...process.env, IDENTITY_SEAM_ROOT: ROOT, DATA_DIR: DATA, PORT: String(PORT), WM_CONTROL_PORT: '0', NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN: 'delegated-create-admin', MARKET_PUBLIC_URL: BASE, WM_OUTBOUND: 'off', REDIS_URL: '', WM_LOGIN_GATE: '' };

/** 一台合成宿主（名册节点 + 对端登记） */
function host(name) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pk = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const full = 'sha256:' + createHash('sha256').update(Buffer.from(pk, 'base64')).digest('hex');
  return { name, key: privateKey, pk, full, id: full.slice(7, 15), root: `https://${name}.example.test`, team: `${name}/canvas/team-a` };
}
const H1 = host('node-one');
const MINE = { host: H1.id, team: H1.team, seat: 'node-one/00000001', seat_id: 'seat-mine' };
const TEAM = H1.team; // 事项都派给这一队：它就是助理所在的那队，本人要当它的负责人时直接指定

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
const sql = (text, ...args) => { const d = new DatabaseSync(DB, { timeout: 5000 }); try { d.exec('PRAGMA busy_timeout = 5000'); return /^\s*select|returning/i.test(text) ? d.prepare(text).all(...args) : d.prepare(text).run(...args); } finally { d.close(); } };
const api = async (method, path, session, body) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: `session_id=${session}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, body: json };
};
const asAdmin = async (method, path, body) => {
  const r = await fetch(BASE + path, { method, headers: { 'x-admin-token': ENV.ADMIN_TOKEN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, body: json };
};
const now = () => new Date().toISOString();
function seedHost(h, seats) {
  sql("INSERT INTO a2a_peers (id, root_url, zone, public_key, key_fingerprint, status, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'test', ?, ?)", `peer_${h.id}`, h.root, h.name, h.pk, h.full, now(), now());
  sql('INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, ?, ?, ?)', h.id, h.root, h.full, h.name, now(), now());
  for (const [seat, seatId] of seats) sql("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成席', 'assistant', ?)", h.root, h.full, h.id, h.team, seat, seatId, now());
}
let nonce = 0;
async function seatToken(seatId) {
  const b = { v: 1, root: H1.root, host: H1.id, seat_id: seatId, ts: Date.now(), nonce: `n${String(++nonce).padStart(15, '0')}`, aud: BASE };
  const sig = edSign(undefined, Buffer.from(JSON.stringify(['wm-seat-token/1', b.root, b.host, b.seat_id, b.ts, b.nonce, b.aud])), H1.key).toString('base64');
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
const listed = async (token) => ((await rpc(token, 'tools/list', {})).result?.tools ?? []).map((t) => t.name).filter((n) => n === 'work_create');
const make = (token, args) => tool(token, 'work_create', args);
const A = SESSIONS.alpha;
const delegationId = (r) => r.body?.delegation?.id ?? r.body?.id;
const issue = async (scopes, days = 7) => api('POST', '/api/person/delegations', A, { seat: MINE, scopes, expires_in_days: days });
const revoke = (id) => api('DELETE', '/api/person/delegations/' + id, A);
const detail = (id, session = A) => api('GET', '/api/work-items/' + id, session);
const withdraw = (id, session = A) => api('POST', `/api/work-items/${id}/withdraw`, session, {});
const stateOf = (id) => sql('SELECT state FROM work_items WHERE id = ?', id)[0]?.state ?? null;
const deliveriesOf = (id) => sql('SELECT d.status FROM workbench_event_deliveries d JOIN workbench_events e ON e.event_id = d.event_id JOIN work_items w ON w.source_ref = e.event_id WHERE w.id = ? ORDER BY d.id', id).map((r) => r.status);
const requests = () => sql('SELECT COUNT(*) AS n FROM work_item_requests')[0].n;
const errOf = (r) => r.body?.error ?? r.body?.result?.error ?? null;
function isError(r, status, error) {
  try {
    const detail = JSON.parse(r.text.split('\n').at(-1));
    return r.failed && detail.status === status && detail.error === error;
  } catch { return false; }
}

const SEED = `
const { db } = await import("${at('server/src/db.ts')}");
db.prepare("INSERT INTO bindings (target_type, target_slug, agent_node, direction, mode, notify_url, created_by) VALUES ('sop', 'task-center', ?, 'notify', 'read', ?, 'seed')").run(${JSON.stringify(TEAM)}, ${JSON.stringify(H1.root)});
// 已启用的领域。服务器启动后给 beta 生效的负责人授予，alpha 权限单独变更。
const t = Date.now();
db.prepare("INSERT INTO areas (id, name, status, spec_version, team_host, team, source, created_at, created_by, updated_at, updated_by) VALUES ('delegate-area', '合成代建领域', 'active', NULL, '', '', 'manual', ?, 'cli', ?, 'cli')").run(t, t);
console.log('SEEDED');
process.exit(0);
`;
try {
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SEED], { env: ENV, encoding: 'utf8' });
  if (seeded.status !== 0 || !seeded.stdout.includes('SEEDED')) throw new Error('造数据失败：' + seeded.stderr.slice(-1200));
  await start();
  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.admin]) await api('GET', '/api/auth/me', s);
  // 「安排一件事」对每人限流（缺省每分钟 5 件）：对抗组要连着建十几件，这里经设置项调高，不绕过限流本身
  const limits = await asAdmin('PUT', '/api/settings', { arrange_rate_per_minute: 1000, arrange_rate_per_day: 1000 });
  if (limits.status !== 200) throw new Error('限流设置没写进去：' + show(limits).slice(0, 200));
  seedHost(H1, [['node-one/00000001', 'seat-mine']]);
  const assignment = Number(sql("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, assistant, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, 'user:alpha', 'cli', ?, 1, ?, ?) RETURNING id", MINE.host, MINE.team, MINE.seat, MINE.seat_id, Date.now(), H1.root, H1.full)[0].id);
  const mine = await seatToken('seat-mine');
  const body = (extra = {}) => ({ title: '助理代建测试', intent: '测试本人授权', deliverable: '合成结果', team: TEAM, idempotency_key: 'create-assistant-01', ...extra });
  let keySeq = 0;
const key = () => 'create-assistant-' + String(++keySeq).padStart(4, '0');

  console.log('一、领域权限按本人当下的权限判');
  const onlyAsk = await issue(['ask:answer']);
  const scopeDenied = await make(mine, body());
  ok('只持答复委托无法代建', onlyAsk.status === 201 && scopeDenied.rpcError === -32601 && requests() === 0, scopeDenied);
  await revoke(delegationId(onlyAsk));
  const d0 = await issue(['work:create']);
  const del0 = delegationId(d0);
  ok('前提：签了代建委托，目录里有 work_create', d0.status === 201 && (await listed(mine)).length === 1, [d0.status, await listed(mine)]);
  const before = requests();
  const forged = await make(mine, body({ principal: 'user:beta' }));
  ok('伪造创建人字段被拒', isError(forged, 400, 'work_create_invalid') && requests() === before, forged);
  const seed = areaSeed(DB);
  const scope = 'area:delegate-area';
  seed.grant('user:beta', 'area-lead', scope);
  // 唯一变更的是签委托人 alpha 的领域成员授予。beta 一直是生效的领域负责人。
  const noArea = await make(mine, body({ area: 'delegate-area' }));
  ok('本人没有这个领域的触发权：403 area_trigger_forbidden，没有写', isError(noArea, 403, 'area_trigger_forbidden') && requests() === before, noArea.text.slice(0, 200));
  const areaGrant = seed.grant('user:alpha', 'area-member', scope);
  const inArea = await make(mine, body({ area: 'delegate-area' }));
  const inAreaId = inArea.json?.item_id;
  const inAreaDetail = await detail(inAreaId);
  ok('本人有这个领域的触发权：建成，事项落在领域上、标着助理代建', inArea.answered && inArea.json?.held === true && inAreaDetail.body?.area?.id === 'delegate-area' && inAreaDetail.body?.item?.created_via === 'assistant', [inArea.text.slice(0, 200), inAreaDetail.body?.area, inAreaDetail.body?.item?.created_via]);
  const replay = await make(mine, body({ area: 'delegate-area' }));
  ok('同键同请求只返回原事项', replay.answered && replay.json?.duplicate === true && replay.json?.item_id === inAreaId && requests() === before + 1, replay);
  const conflict = await make(mine, body({ area: 'delegate-area', title: '同键异文' }));
  ok('同键不同请求返回 409 并且没有新增事项', isError(conflict, 409, 'idempotency_conflict') && requests() === before + 1, conflict);
  // 收回本人的领域权：新建 403；同一个键原样重放也 403（不把之前建的那件还给它）
  sql("UPDATE grants SET status = 'revoked' WHERE id = ?", areaGrant);
  const afterLost = await make(mine, body({ area: 'delegate-area', idempotency_key: key() }));
  const replayLost = await make(mine, body({ area: 'delegate-area' }));
  ok('收回本人领域权之后：新建 403，同键重放也 403，没有多写', isError(afterLost, 403, 'area_trigger_forbidden') && isError(replayLost, 403, 'area_trigger_forbidden') && requests() === before + 1, [afterLost.text.slice(0, 160), replayLost.text.slice(0, 160), requests()]);
  const revoked = await revoke(del0);
  ok('撤销代建委托后重放与新建均失效', revoked.status === 200 && (await make(mine, body({ area: 'delegate-area' }))).rpcError === -32601 && (await make(mine, body({ idempotency_key: key() }))).rpcError === -32601 && requests() === before + 1);

  console.log('二、强制待过目');
  // 本人（alpha）是目标团队的负责人：页面上安排会免过目直派
  // 团队认领到一个领域（部门已清退，认领只认领域）：属主建领域、指定 alpha 为领域负责人的替身（scripts/lib/area-seed.mjs）
  seedArea(DB, 'delegate-lead-area', '合成代建团队领域', 'user:alpha');
  const claim = await api('POST', '/api/teams/claim', SESSIONS.admin, { host: H1.id, team: TEAM, department: 'delegate-lead-area' });
  // 派发总开关打开：负责人才会免过目直派（canDispatchWithoutReview 要求 centerOn）
  const policyOn = await asAdmin('PUT', '/api/task-center/policy', { agent_dispatch_enabled: true });
  // 另外直接指定 alpha 为这个团队的负责人（属主带拍板直接生效），和领域负责人自动带出的那一层并存
  const lead = await api('POST', '/api/teams/leads', SESSIONS.admin, { host: H1.id, team: TEAM, principal: 'user:alpha' });
  ok('前提：派发开关开着，团队认领了，alpha 是负责人', policyOn.status === 200 && claim.status === 200 && lead.status >= 200 && lead.status < 300 && lead.body?.added === true, [policyOn.status, claim.status, lead.status, lead.body]);
  const mineArranged = await api('POST', '/api/work-items', A, { title: '本人自建', intent: 'i', deliverable: 'd', team: TEAM, idempotency_key: 'self-created-0001' });
  const selfId = mineArranged.body?.item_id;
  ok('对照：本人是负责人，自己建直接派出（delivered），不是 held', mineArranged.status === 201 && mineArranged.body?.state === 'delivered' && stateOf(selfId) === 'delivered', [mineArranged.status, mineArranged.body?.state, stateOf(selfId)]);
  const d1 = await issue(['work:create']);
  const del1 = delegationId(d1);
  const asLead = await make(mine, body({ idempotency_key: key() }));
  const asLeadId = asLead.json?.item_id;
  ok('本人是目标团队负责人：助理代建仍进 held，不直派', asLead.answered && asLead.json?.held === true && stateOf(asLeadId) === 'held' && deliveriesOf(asLeadId).join() === 'held', [asLead.text.slice(0, 200), stateOf(asLeadId), deliveriesOf(asLeadId)]);
  // 本人再成为属主（有放行权）
  const og = Number(sql("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES ('user:alpha', 'owner', '*', NULL, '合成', 'cli', ?, ?) RETURNING id", Date.now(), Date.now())[0].id);
  sql("UPDATE grants SET status = 'pending' WHERE id = ?", og);
  sql("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?", og);
  const asOwner = await make(mine, body({ idempotency_key: key() }));
  const asOwnerId = asOwner.json?.item_id;
  ok('本人是属主：助理代建仍进 held，不直派', asOwner.answered && asOwner.json?.held === true && stateOf(asOwnerId) === 'held', [asOwner.text.slice(0, 200), stateOf(asOwnerId)]);
  sql("UPDATE grants SET status = 'revoked' WHERE id = ?", og);
  await revoke(del1);

  console.log('三、每次现判');
  const d2 = await issue(['work:create']);
  const del2 = delegationId(d2);
  const pre = await make(mine, body({ idempotency_key: key() }));
  ok('前提：现在调得了', pre.answered, [pre.rpcError, pre.text.slice(0, 300)]);
  const fresh = () => make(mine, body({ idempotency_key: key() }));
  const live = fresh;
  for (const [name, change, undo, args] of [
    ['本人停用', "UPDATE principals SET status = 'disabled' WHERE id = ?", "UPDATE principals SET status = 'active' WHERE id = ?", ['user:alpha']],
    ['席位改派给别人', "UPDATE seat_assignments SET principal_id = 'user:beta' WHERE id = ?", "UPDATE seat_assignments SET principal_id = 'user:alpha' WHERE id = ?", [assignment]],
    ['撤掉助理标记', 'UPDATE seat_assignments SET assistant = 0 WHERE id = ?', 'UPDATE seat_assignments SET assistant = 1 WHERE id = ?', [assignment]],
  ]) {
    const n = requests();
    sql(change, ...args);
    const during = await live();
    const duringListed = (await listed(mine)).length;

    sql(undo, ...args);
    ok(name + ' → 下一次就调不了、目录里没有、没有多写；改回来又行', !during.answered && duringListed === 0 && requests() === n && (await live()).answered, { rpcError: during.rpcError, text: during.text.slice(0, 120), duringListed });
  }
  await revoke(del2);
  // 委托自然到期：签发接口最短 1 天，这里直接造一条已经到期的委托（和真实签发行同形；只增不改）
  const t = Date.now();
  sql("INSERT INTO person_delegations (id, principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, created_at, expires_at) VALUES ('expired-fixture-0001', 'user:alpha', ?, ?, ?, ?, ?, ?, '[]', ?, ?)", assignment, MINE.host, MINE.team, MINE.seat, MINE.seat_id, JSON.stringify(['work:create']), t - 2000, t - 1000);
  ok('委托已到期：调不了、目录里没有', (await live()).rpcError === -32601 && (await listed(mine)).length === 0);
  // 这一行留在库里：委托只增不删；它已经到期，后面的用例不会再用到它

  console.log('四、普通会话拿不到');
  const d3 = await issue(['work:create']);
  const del3 = delegationId(d3);
  const plain = (await asAdmin('POST', '/api/mcp/sessions', { name: 'plain-session' })).body;
  const granted = await asAdmin('PUT', '/api/mcp/sessions/' + plain.id + '/grants', { grants: ['work_create'] });
  ok('管理员不能把 work_create 当普通授权发给会话', granted.status === 400, granted.status + ' ' + JSON.stringify(granted.body).slice(0, 200));
  const catalog = await (await fetch(BASE + '/api/mcp/tools', { headers: { 'x-admin-token': ENV.ADMIN_TOKEN } })).json();
  ok('管理员的工具清单里 work_create 标着只凭委托', catalog.find((x) => x.name === 'work_create')?.delegated_only === true, catalog.find((x) => x.name === 'work_create'));
  const beforePlain = requests();
  const called = await make(plain.token, body({ idempotency_key: key() }));
  ok('普通会话调不了、目录里看不到', typeof plain.token === 'string' && called.rpcError === -32601 && (await listed(plain.token)).length === 0, called.rpcError);
  const asked = await tool(plain.token, 'access_request', { tools: ['work_create'], reason: '合成申请' });
  ok('普通会话也申请不了', asked.failed, asked.text.slice(0, 200));
  const pending = (await asAdmin('GET', '/api/mcp/access-requests')).body;
  ok('没有留下待批的申请，也没有多写事项', !JSON.stringify(pending).includes('work_create') && requests() === beforePlain, show(pending).slice(0, 200));

  console.log('五、撤回边界');
  const byAssistant = await make(mine, body({ idempotency_key: key() }));
  const heldId = byAssistant.json?.item_id;
  const heldDetail = await detail(heldId);
  ok('前提：助理代建的在 held，本人看得到撤回入口', heldDetail.body?.item?.state === 'held' && heldDetail.body?.can_withdraw_delegated === true, [heldDetail.body?.item?.state, heldDetail.body?.can_withdraw_delegated]);
  const selfDetail = await detail(selfId);
  ok('本人自建的事项没有代建标记，也没有撤回入口', !!selfId && selfDetail.body?.item?.created_via === undefined && selfDetail.body?.can_withdraw_delegated === undefined, [selfDetail.body?.item?.created_via, selfDetail.body?.can_withdraw_delegated]);
  // 本人自建的 held：关掉派发开关再建一件，它会停在 held
  await asAdmin('PUT', '/api/task-center/policy', { agent_dispatch_enabled: false });
  const selfHeld = await api('POST', '/api/work-items', A, { title: '本人自建待过目', intent: 'i', deliverable: 'd', team: TEAM, idempotency_key: 'self-held-000001' });
  const selfHeldId = selfHeld.body?.item_id;
  await asAdmin('PUT', '/api/task-center/policy', { agent_dispatch_enabled: true });
  const selfHeldWithdraw = await withdraw(selfHeldId);
  ok('本人自建的 held 事项不能走代建撤回：404，事项不动', selfHeld.status === 201 && stateOf(selfHeldId) === 'held' && selfHeldWithdraw.status === 404 && errOf(selfHeldWithdraw) === 'work_item_not_found' && stateOf(selfHeldId) === 'held', [selfHeld.status, stateOf(selfHeldId), selfHeldWithdraw.status, errOf(selfHeldWithdraw)]);
  // 看得见这件事项、但不是建立人：团队负责人（beta 另外指定）、管理层
  sql("INSERT INTO team_leads (host, team, principal_id, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, 'user:beta', 'cli', ?, ?, ?)", H1.id, TEAM, Date.now(), H1.root, H1.full);
  const leadSees = await detail(heldId, SESSIONS.beta);
  const leadWithdraw = await withdraw(heldId, SESSIONS.beta);
  const mgmtSees = await detail(heldId, SESSIONS.admin);
  const mgmtWithdraw = await withdraw(heldId, SESSIONS.admin);
  ok('看得见事项的团队负责人、管理层不能撤：404，事项不动', leadSees.status === 200 && mgmtSees.status === 200 && leadWithdraw.status === 404 && mgmtWithdraw.status === 404 && stateOf(heldId) === 'held', [leadSees.status, mgmtSees.status, leadWithdraw.status, mgmtWithdraw.status, stateOf(heldId)]);
  const anon = await api('POST', '/api/work-items/' + heldId + '/withdraw', 'not-a-session', {});
  const cross = await fetch(BASE + '/api/work-items/' + heldId + '/withdraw', { method: 'POST', headers: { cookie: 'session_id=' + A, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, body: '{}' });
  ok('没登录 401、跨站 403，事项不动', anon.status === 401 && cross.status === 403 && stateOf(heldId) === 'held', [anon.status, cross.status, stateOf(heldId)]);
  // 已放行：负责人 beta 放行后事项进 delivered，再撤回被拒
  const release = await api('POST', '/api/work-items/' + heldId + '/release', SESSIONS.beta, {});
  const afterRelease = await detail(heldId);
  const lateWithdraw = await withdraw(heldId);
  ok('已放行（delivered）后撤回被拒：409 work_item_not_held', release.status === 200 && afterRelease.body?.item?.state === 'delivered' && lateWithdraw.status === 409 && errOf(lateWithdraw) === 'work_item_not_held' && stateOf(heldId) === 'delivered', [release.status, release.body, afterRelease.body?.item?.state, lateWithdraw.status, errOf(lateWithdraw)]);
  // 本人撤回：投递行变 cancelled
  const second = await make(mine, body({ idempotency_key: key() }));
  const secondId = second.json?.item_id;
  const done = await withdraw(secondId);
  ok('本人撤回：200，事项 cancelled，投递行 cancelled', done.status === 200 && done.body?.withdrawn === true && stateOf(secondId) === 'cancelled' && deliveriesOf(secondId).join() === 'cancelled', [done.status, done.body, stateOf(secondId), deliveriesOf(secondId)]);
  const again = await withdraw(secondId);
  ok('撤回过的再撤：409，事项不动', again.status === 409 && errOf(again) === 'work_item_not_held' && stateOf(secondId) === 'cancelled', [again.status, errOf(again)]);
  const viaDecision = await api('POST', '/api/work-items/' + asLeadId + '/decision', A, { answer: 'withdraw' });
  ok('/decision 对 withdraw 仍是 400 creator_answer_not_allowed（旧契约不变）', viaDecision.status === 400 && viaDecision.body?.result?.error === 'creator_answer_not_allowed' && stateOf(asLeadId) === 'held', [viaDecision.status, viaDecision.body?.result, stateOf(asLeadId)]);
  await revoke(del3);
  ok('撤回权来自建立人身份：委托撤销后本人仍能撤回自己那件', (await withdraw(asLeadId)).status === 200 && stateOf(asLeadId) === 'cancelled');

  const liveAtRestart = await issue(['work:create']);
  ok('前提：开关关闭前有一份有效代建委托', liveAtRestart.status === 201 && (await listed(mine)).length === 1);
  await stop();
  await start({ WM_ASSISTANT_SEAT_MARK: 'off' });
  const againToken = await seatToken('seat-mine');
  ok('助理标记开关关着：看不到、调不了', (await listed(againToken)).length === 0 && (await make(againToken, body({ idempotency_key: key() }))).rpcError === -32601, await listed(againToken));
} catch (e) {
  fail++;
  console.log('  ✗ 跑不下去：' + String(e?.stack ?? e).slice(0, 1200));
} finally {
  await stop();
  rmSync(OUT, { recursive: true, force: true });
}
console.log('delegated-work-create-test: ' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
