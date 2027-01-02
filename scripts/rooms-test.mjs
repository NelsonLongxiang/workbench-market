#!/usr/bin/env node
// ci-suite: identity
/**
 * 聊天室的服务端（services/rooms.ts、routes/rooms.ts）：隔离实例、真数据库、三个假节点。全是合成数据。
 *
 * 房里的话以属主本人的名义送进会话，房里的记录只给他看，所以逐条试「怎么让它送错、多送、漏看、带进别处的」：
 * - 名单只有那台说的那一份；那台还没有这个地址的，照它给邻居看的名片认；两样都没有的照实说，不说成一间都没有；
 * - 他说的一句走到哪一步：到它眼前、它接着说的头一句、收尾；在别处聊的、别的队交的活、早先说过的同一句，都不进来；
 * - 网络上他们互相交的活和回执进来；太长的收尾接着读全；两个页面一起来问只读一趟；
 * - 没收到准信的留着，拿同一个编号再送，节点那头只办一次；换了浏览器、换了人、隔了半天、撤回过、停过那一轮的，不自己送；
 * - 等他在那台点「允许」的：同一个编号再来一次就成，中间不留下两条；
 * - 没登录、管理口令、命令行、同事、智能体、别的网站、不是从页面来的，一概 401／403，节点收不到请求；
 * - 编号不漏给会话页和智能体，原话、浏览器编号不进日志，像密码的送到以后遮住。
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { quoteOf } from '../server/src/closing-words.ts';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const U = '/__dsh_a2a/user', HOUR = 3_600_000, DAY = 24 * HOUR;
/** 像令牌的一段，合成的 */
const KEY = 'ghp_' + 'Ab1'.repeat(12);
const talks = new Map(), teams = [], ledgers = new Map();
const refuse = (status, code, more) => [status, { ok: false, code, error: '合成', ...more }];

/** 一个会话。far：别的电脑上开着的窗口；on：列在哪个节点上；queues：忙的时候只收排着的 */
function talk(more = {}) {
  const t = { id: (more.far ? 'claude-code:' : 'session-') + randomUUID(), on: 'one', now: { state: 'idle' }, events: [], queue: [], done: new Map(), gone: new Set(), script: [], ...more };
  talks.set(t.id, t);
  return t;
}
const put = (t, e) => { const seq = (t.events.at(-1)?.seq ?? 0) + 2; t.events.push({ time: Date.now(), ...e, seq }); return seq; };
/** 它听见一句，它说一句（steps：说完又调了几个工具） */
const hears = (t, text, source = {}) => put(t, { type: 'user/message', data: { source: { kind: 'user', ...source }, content: [{ type: 'text', text }] } });
const tells = (t, text, steps) => put(t, { type: 'assistant/message', ...(steps ? { steps } : {}), data: { message: { content: [{ type: 'text', text }] } } });
const ends = (t, text) => { const seq = tells(t, text); t.now = { state: 'idle' }; return seq; };
const sent = (task, text, from = '别的席位') => [`[A2A direct] (task ${task}) 已核验 from "${from}" (routed to 合成队) sent:\n\n${text}`, { kind: 'a2a-relay' }];

/** 节点自己的会话在网络上的地址：区名/编号开头八位 */
const addressOf = (t) => 'dsh/' + t.id.slice('session-'.length).slice(0, 8);
const member = (name, t, more) => ({ handle: `${name}/${randomUUID().slice(0, 8)}`, name, ...(t ? { session: t.id, harness: t.far ? 'claude-code' : 'dsh' } : { harness: 'claude-code' }), machine: { name: '合成办公室电脑' }, joined: true, live: true, ...more });
/** 一间房：名单写着谁在里面 */
const team = (label, ...members) => { const name = 'team/' + randomUUID().slice(0, 8); teams.push({ name, label, members }); return name; };

const rowsOf = (on) => [200, { ok: true, truncated: false, machine: { id: 'node-' + on, name: '合成节点' }, sessions: [...talks.values()].filter((t) => t.on === on && !t.unlisted).map((t) => ({ id: t.id, name: t.name ?? '合成会话', team: t.far ? null : addressOf(t), state: t.now.state, mtimeMs: Date.now(),
  ...(t.far ? { harness: 'claude-code', machine: { id: 'm-1', name: '合成办公室电脑', seenAt: new Date().toISOString() }, can: ['read', 'say', 'steer', 'queue', 'stop', 'recall'] } : { live: true, can: ['read', 'say', 'stop'] }) })) }];
const answers = (on) => ({
  [U + '/sessions']: async () => rowsOf(on),
  [U + '/session']: async ({ query }) => {
    const t = talks.get(query.id);
    if (!t || t.on !== on) return refuse(404, 'unknown-session');
    if (t.mute) return refuse(504, 'machine-silent');
    await t.slow;
    const n = (v, or) => (v === undefined ? or : Number(v)), skip = n(query.skip, 0), chars = n(query.chars, 500);
    const all = t.events.filter((e) => e.seq > n(query.after, -1) && e.seq < n(query.before, Infinity)), events = all.slice(-n(query.limit, 20));
    const part = (b) => ({ ...b, text: b.text.slice(skip, skip + chars), ...(b.text.length > skip + chars ? { cut: true } : {}) });
    return [200, { ok: true, id: t.id, format: 'events', ...(all.length > events.length ? { next: events[0].seq } : {}), ...(query.before === undefined ? { now: t.now, queued: t.queue } : {}),
      events: events.map((e) => ({ ...e, data: e.type === 'user/message' ? { ...e.data, content: e.data.content.map(part) } : { message: { content: e.data.message.content.map(part) } } })) }];
  },
  [U + '/session/prompt']: async ({ body, by }) => {
    const t = talks.get(body.id), { request_id, text, mode, speaker, browser } = body, busy = t.now.state === 'working';
    if (by !== 1 || speaker?.kind !== 'owner') return refuse(403, 'owner-voice-required');
    // 节点自己的会话带上浏览器，那台就不说这句算谁说的了；窗口不带，那台不收
    if (!t.far === !!browser || (browser && (!/^[\w-]{43}$/.test(browser.id) || !browser.name))) return refuse(400, 'browser');
    const was = t.done.get(request_id);
    if (!was && !t.far && mode === 'trigger' && busy) return refuse(409, 'busy');
    const step = t.script.shift();
    if (Array.isArray(step)) return step;
    if (step === 'silent') return refuse(504, 'machine-silent');
    if (was) return was.text === text ? [200, { ...was.told, replayed: true }] : refuse(409, 'request-id-conflict');
    const waits = busy && t.queues, told = { ok: true, id: t.id, speaker, request_id, delivered: waits ? 'queued' : 'steered', ...(waits ? { until: 'turn' } : {}), ...(mode === 'trigger' ? { woken: true } : {}) };
    t.done.set(request_id, { text, told });
    // deaf：那台说收下了，记录里一直没有
    if (waits) t.queue.push({ said: request_id, at: Date.now() }); else if (step !== 'deaf') { hears(t, text, { speaker, request_id }); t.now = { state: 'working' }; }
    return step === 'lost' ? refuse(504, 'machine-silent') : [200, told];
  },
  [U + '/session/recall']: async ({ body, by }) => {
    const t = talks.get(body.id), n = t.queue.findIndex((q) => q.said === body.said);
    if (by !== 1 || !t.far === !!body.browser) return refuse(403, 'browser');
    if (n >= 0) t.queue.splice(n, 1);
    return [200, { ok: true, id: t.id, ...(n >= 0 ? { recalled: true } : { recalled: false, why: 'read' }) }];
  },
  // keeps：点下去的时候它刚好做完了，那台说没有在做的可停；early：停的时候，问它记录走到哪的那一趟还没答完
  [U + '/session/stop']: async ({ body }) => { const t = talks.get(body.id); t.early = !!t.slow; if (!t.keeps) t.now = { state: 'idle' }; return [200, { ok: true, id: body.id, stopped: !t.keeps }]; },
  // 另外两个节点还没升级：不认得这两个地址
  ...(on !== 'one' ? {} : {
    [U + '/teams']: async () => [200, { ok: true, teams }],
    [U + '/team']: async ({ query }) => { const all = ledgers.get(query.name) ?? [], seq = Math.max(0, ...all.map((m) => m.seq)); return [200, { ok: true, seq, messages: all.filter((m) => m.seq > Number(query.after ?? 0)).slice(0, Number(query.limit)) }]; },
  }),
});
const SEAT = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const [one, two, three] = ['one', 'two', 'three'].map((on) => fakeDshNode(on, [SEAT, ['session.owner-voice']], answers(on))), NODES = [one, two, three];
one.version = '0.8.49'; two.version = three.version = '0.8.44';

// 各组各用各的房，一起跑；要问清单的那组单独跑。一组没过，别的照跑完，各报各的
let count = 0, fails = 0;
async function check(name, fn) {
  try { await fn(); count++; console.log('  ✓ ' + name); }
  catch (err) { fails++; console.log(`  ✗ ${name}\n${String(err.stack).split('\n').filter((l) => !/node:internal/.test(l)).join('\n').slice(0, 2_400)}`); }
}
const { start, close } = nodeMarket('rooms-test', () => NODES.map((n, i) => [`peer_0${i + 1}`, 'http://127.0.0.1:' + n.server.address().port, 'active', n]));
const ROOMS = '/api/node-sessions/rooms', SAYS = ROOMS + '/says';

// 每一组各用各的房，名单一上来就写全：那一份市场会留十秒
const lead = talk(), quiet = talk(), plain = team('点检协作', member('点检-排班', lead), member('点检-归档', quiet, { lead: true }), member('点检-看图', null), { name: '没有地址的' });
teams.push({ name: 'team/broken', label: '不成样子的' }, { label: '没有名字的', members: [] });
const night = talk(), nightRoom = team('夜班', member('夜班-记录', night));
const busy = talk({ now: { state: 'working' } }), busyRoom = team('忙着的', member('忙着的那位', busy));
const win = talk({ far: true }), winRoom = team('窗口', member('窗口那位', win));
const lost = talk({ far: true }), lostRoom = team('没连上', member('没连上那位', lost));
const halted = talk({ far: true }), haltedRoom = team('停过', member('停过那位', halted));
const cut = talk(), cutRoom = team('停在半路', member('停在半路那位', cut));
const quick = talk(), quickRoom = team('说完就停', member('说完就停那位', quick)), alone = talk();
const tardy = talk({ far: true, queues: true }), tardyRoom = team('答得慢', member('答得慢那位', tardy));
const back = talk(), backRoom = team('断过一阵', member('断过一阵那位', back));
const mute = talk({ now: { state: 'working' } }), muteRoom = team('收下了没动静', member('没动静那位', mute));
const line = talk({ far: true, queues: true, now: { state: 'working' } }), lineRoom = team('排队', member('排队那位', line));
const boss = talk(), hand = talk(), net = [member('牵头', boss), member('干活', hand)], netRoom = team('网络上的', ...net);
const asker = talk(), askRoom = team('等他定', member('问他的那位', asker));
const there = talk({ on: 'two' }), thereRoom = team('别的节点', member('在别的节点上', there));
const wordy = talk(), wordyRoom = team('长话', member('话多的', wordy));
const gap = talk(), gapRoom = team('断了一段', member('断了一段的', gap));
const secret = talk(), secretRoom = team('密码', member('收密码的', secret));
const ghost = talk({ unlisted: true }), ghostRoom = team('找不到', member('哪台都没有的', ghost));
const longRoom = team('说过很多的', member('话多的', talk())), idle = member('没人看的', talk()), idleRoom = team('没人打开的', idle);
// 第三个节点的队写在它给邻居看的名片上，只有地址：自己的会话、别的宿主上的（后面带着那台的钥匙）、窗口里的身份
const near = talk({ on: 'three', name: '装配-排产' }), away = talk({ name: '装配-备料' }), FIRST = 'zone-a/' + '1'.repeat(16), SECOND = 'synthetic-drawing/' + '2'.repeat(16);
three.org = {
  canvasOrg: [{ name: '装配协作', team: 'dsh/canvas/装配协作', label: '装配一组', members: [FIRST, addressOf(near), `${addressOf(away)}@${one.fp.slice(7, 15)}`, `${SECOND}@${two.fp.slice(7, 15)}`, 'dsh/00000000', addressOf(near), 7] },
    { name: '写错了宿主的', members: [`${addressOf(away)}@${two.fp.slice(7, 15)}`] }, { name: '自己派活的', members: [FIRST], superagentTeam: true }, { name: '不成样子的' }, { members: [] }, null, { name: '空着的', members: [] }],
  sessionTeams: [{ team: FIRST, name: '装配-检验', harness: 'codex', offline: true }, { team: addressOf(near), name: '名片上的旧名字' }, null],
};
ledgers.set(idleRoom, [{ seq: 1, task: 'direct-idle', at: Date.now() - 1_000, from: { handle: idle.handle, name: idle.name, kind: 'agent' }, to: { handle: idle.handle, name: idle.name }, text: '没人看的时候交的活', state: 'taken' }]);

try {
  for (const n of NODES) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry((i) => start('rooms-' + i, 'on', {}));
  const pair = async (viewer, node) => {
    for (const [path, use] of [['/api/teams/seat-session/pair', null], ['/api/node-sessions/pair', 'voice']]) {
      const asked = await srv.call('POST', path, { viewer, body: use ? { use, action: 'start', node } : { action: 'start', peer_id: node } });
      const done = await srv.call('POST', path, { viewer, body: { ...(use ? { use } : {}), action: 'poll', handle: asked.json.handle } });
      assert.equal(done.json.state, 'approved', done.text);
    }
  };
  for (const node of ['peer_01', 'peer_02', 'peer_03']) await pair(SESSIONS.admin, node);

  /** 一个浏览器：第一次说话时市场给它一个编号，后面都带着 */
  const browser = (viewer = SESSIONS.admin) => {
    let kept = '';
    return { go: async (method, path, body, headers = {}) => {
      const r = await srv.call(method, path, { body, headers: { cookie: ['session_id=' + viewer, kept].filter(Boolean).join('; '), ...headers } });
      kept = r.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('wm_browser=')) ?? kept;
      return r;
    }, key: () => kept.slice('wm_browser='.length) };
  };
  const his = browser(), other = browser();
  await his.go('POST', '/api/node-sessions/messages', { node: 'peer_02', session: there.id, action: 'steer', text: '占个号', request_id: 'seed-1', own: true });
  ends(there, '好。');

  const toOf = (room, n = 0) => teams.find((t) => t.name === room).members[n].handle;
  const words = (room, more = {}) => ({ node: 'peer_01', team: room, action: 'say', to: toOf(room), text: '合成原话', request_id: 'say-' + randomUUID(), own: true, ...more });
  /** 说一句，回来的是那一行 */
  const say = async (room, text, { from = his, ...more } = {}) => { const r = await from.go('POST', SAYS, words(room, { text, ...more })); assert.equal(r.status, 200, r.text); return r.json.said; };
  const act = (action, room, said, { from = his, headers, ...more } = {}) => from.go('POST', SAYS, { node: 'peer_01', team: room, action, said, request_id: 'do-' + randomUUID(), ...more }, headers);
  const askAt = new Map();
  let listedAt = 0, cardAt = 0;
  /** 房里此刻说过的。同一间房两趟之间隔两秒才真去读（问一次清单，也会顺带跟几间房），等够了再问 */
  const look = async (room, more = '', from = his) => {
    await sleep(Math.max(0, 2_200 - (Date.now() - Math.max(askAt.get(room) ?? 0, listedAt))));
    const r = await from.go('GET', `${SAYS}?node=peer_01&team=${encodeURIComponent(room)}${more}`);
    askAt.set(room, Date.now());
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  const texts = (page, kind) => page.says.filter((s) => s.kind === kind).map((s) => s.text);
  const tries = (t, path = '/session/prompt') => NODES.flatMap((n) => n.requests).filter((r) => r.path === U + path && (r.body?.id ?? r.query.id) === t.id);
  const numbers = (t) => tries(t).map((r) => r.body.request_id);
  /** 页面该去再送的几句：和排着的话问的是同一个地址 */
  const held = async (room, from = his) => { const r = await from.go('GET', '/api/node-sessions/held'); assert.equal(r.status, 200, r.text); return (r.json.rooms ?? []).filter((x) => x.team === room).map((x) => x.said); };
  const row = (id) => srv.db.prepare('SELECT * FROM room_says WHERE id = ?').get(id);
  /** 这一会儿问它的记录，那台都答得慢 */
  const slowly = (t, ms) => { const wait = sleep(ms).then(() => { if (t.slow === wait) t.slow = undefined; }); t.slow = wait; };
  const set = (id, what) => { for (const [k, v] of Object.entries(what)) srv.db.prepare(`UPDATE room_says SET ${k} = ? WHERE id = ?`).run(v, id); };
  const rooms = async (from = his, node = 'peer_01') => { const r = await from.go('GET', `${ROOMS}?node=${node}`); listedAt = Date.now(); return r.json; };

  await check('没登录、管理口令、命令行、同事、智能体、别的网站、不是从页面来的：几个口子都进不去，节点一个请求都收不到', async () => {
    const agent = (await srv.call('POST', '/api/mcp/sessions', { headers: { ...LOCAL, 'x-admin-token': ADMIN }, body: { name: 'synthetic-agent-rooms', responsibility: 'system' } })).json;
    assert.equal((await srv.call('PUT', `/api/mcp/sessions/${agent.id}/grants`, { viewer: SESSIONS.admin, body: { grants: ['session_list', 'session_read', 'session_say'] } })).status, 200);
    const before = one.requests.length, cross = { viewer: SESSIONS.admin, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } };
    const ways = [{}, { headers: { 'x-admin-token': ADMIN } }, { headers: LOCAL }, { viewer: SESSIONS.alpha }, { headers: { authorization: 'Bearer ' + agent.token } }, cross];
    const body = words(plain);
    for (const path of [`${ROOMS}?node=peer_01`, `${SAYS}?node=peer_01&team=${encodeURIComponent(plain)}`, '/api/node-sessions/held']) assert.deepEqual(await Promise.all(ways.map(async (w) => (await srv.call('GET', path, w)).status)), [401, 401, 401, 403, 401, 403], path);
    for (const action of ['say', 'recall', 'again']) assert.deepEqual(await Promise.all(ways.map(async (w) => (await srv.call('POST', SAYS, { ...w, body: { ...body, action, said: body.request_id } })).status)), [403, 401, 401, 403, 403, 403], action);
    // 登录着的属主本人，但不是在页面上亲手点的：说和撤回不行，再送一遍也得从市场的页面上来
    const asked = async (what, headers) => { const r = await his.go('POST', SAYS, { ...body, said: body.request_id, ...what }, headers); return [r.status, r.json.code]; };
    assert.deepEqual([await asked({ own: undefined }), await asked({ action: 'recall', own: undefined }), await asked({}, { origin: null, 'sec-fetch-site': null }), await asked({ action: 'again', own: undefined }, { origin: null, 'sec-fetch-site': null })],
      [[403, 'owner_voice_by_hand'], [403, 'owner_voice_by_hand'], [403, 'owner_voice_page_required'], [403, 'owner_voice_page_required']]);
    assert.deepEqual([one.requests.length - before, srv.db.prepare('SELECT COUNT(*) AS n FROM room_says').get().n], [0, 0]);
    // 智能体读得到会话，看不到他说话用的编号；会话页也不给
    hears(quiet, '带着编号的一句', { request_id: 'say-number-1' }); ends(quiet, '好。');
    const read = await srv.call('POST', '/api/mcp-rest/tools/session_read', { headers: { authorization: 'Bearer ' + agent.token }, body: { node: 'peer_01', session: quiet.id } });
    const page = await his.go('GET', `/api/node-sessions/messages?node=peer_01&session=${quiet.id}&steps=none`);
    assert.deepEqual([read.status, read.text.includes('带着编号的一句'), read.text.includes('say-number-1'), page.status, page.text.includes('带着编号的一句'), page.text.includes('say-number-1')], [200, true, false, 200, true, false]);
  });

  await check('写法不对的当场回 400，房里没有这一位、没报上来的、命令、回错了人的各说各的；一句都没有送出去，也不留下记录', async () => {
    const before = one.requests.filter((r) => r.path.endsWith('/prompt')).length, said = async (more, room = plain) => { const r = await his.go('POST', SAYS, words(room, more)); return [r.status, r.json.code]; };
    assert.deepEqual([await said({ text: ' \n' }), await said({ text: '字'.repeat(8001) }), await said({ text: 7 }), await said({ aside: 'yes' }), await said({ re: 'net:1' }), await said({ request_id: '有空格 的' }), await said({ to: 'a\nb' }), await said({ team: '' }), await said({ node: 'x' }), await said({ action: 'shout' }), await said({ own: 'yes' })].map(([s]) => s), Array(11).fill(400));
    assert.deepEqual([await said({ to: 'nobody/1' }), await said({ to: toOf(plain, 2) }), await said({ text: '/goal 换一个目标' }), await said({ re: 'end:没有这一件' }), await said({}, ghostRoom), await said({ team: 'team/none' })],
      [[404, 'room_member_gone'], [409, 'room_member_unknown'], [409, 'room_command'], [409, 'room_re_invalid'], [404, 'room_session_unknown'], [404, 'room_member_gone']]);
    const pages = await Promise.all(['&since=1&before=2', '&since=x', '&before=0'].map(async (q) => (await his.go('GET', `${SAYS}?node=peer_01&team=${encodeURIComponent(plain)}${q}`)).status));
    assert.deepEqual([pages, one.requests.filter((r) => r.path.endsWith('/prompt')).length - before, srv.db.prepare('SELECT COUNT(*) AS n FROM room_says').get().n, srv.db.prepare('SELECT COUNT(*) AS n FROM room_people').get().n], [[400, 400, 400], 0, 0, 0]);
  });

  await check('名单照那台说的：牵头的写着，没报上来的不写会话，不成样子的去掉；负责人先写看着它的属主，看一眼不算定下；还没升级的那台照实说', async () => {
    srv.db.prepare("INSERT INTO room_says (node, team, id, rev, at, kind, by_kind, text) VALUES ('peer_01', ?, 'net:old', 1, ?, 'net', 'agent', '三个月以前的')").run(plain, Date.now() - 91 * DAY);
    const got = await rooms(), mine = got.rooms.find((r) => r.team === plain);
    assert.deepEqual([got.ok, got.old, got.rooms.length, got.rooms.map((r) => r.team).includes('team/broken')], [true, undefined, teams.length - 2, false]);
    assert.deepEqual([mine.name, mine.chief, mine.asks, mine.last, mine.members.map((m) => [m.name, m.harness, m.session, m.lead, m.machine, m.live])], ['点检协作', { kind: 'person', id: 'user:root-admin', name: mine.chief.name }, [], undefined,
      [['点检-排班', 'dsh', lead.id, undefined, '合成办公室电脑', true], ['点检-归档', 'dsh', quiet.id, true, '合成办公室电脑', true], ['点检-看图', 'claude-code', undefined, undefined, '合成办公室电脑', true]]]);
    assert.ok(mine.chief.name);
    assert.deepEqual([await rooms(his, 'peer_02'), srv.db.prepare('SELECT COUNT(*) AS n FROM room_people').get().n, row('net:old')], [{ ok: true, rooms: [], old: true }, 0, undefined], '还没升级、也没把市场列成邻居的那台；看一眼不记负责人；过了九十天的清掉');
  });

  await check('还没有「名单」那个地址的宿主：照它给邻居看的名片认出有哪些队；自己的会话、别的宿主上的会话都对得上是哪一个，窗口里的身份空着；在那间房里说一句，送到那个会话，回执回到房里', async () => {
    cardAt = Date.now();
    const got = await rooms(his, 'peer_03'), who = got.rooms[0].members.map((m) => [m.id, m.name, m.harness, m.session, m.live]);
    assert.deepEqual([got.ok, got.old, got.rooms.map((r) => [r.team, r.name, r.members.length])], [true, undefined, [['装配协作', '装配一组', 5], ['写错了宿主的', '写错了宿主的', 1], ['空着的', '空着的', 0]]]);
    assert.deepEqual(who, [[FIRST, '装配-检验', 'codex', undefined, false], [addressOf(near), '装配-排产', 'dsh', near.id, true], [addressOf(away), '装配-备料', 'dsh', away.id, true], [SECOND, 'synthetic-drawing', 'other', undefined, true], ['dsh/00000000', 'dsh/00000000', 'dsh', undefined, true]]);
    assert.deepEqual([got.rooms[1].members[0].session, (await rooms(his, 'peer_03')).rooms.length, three.claims, three.requests.filter((r) => r.path === U + '/teams').length], [undefined, 3, 1, 1], '写着别的宿主的钥匙，不认成这一位；留着的一份接着用，没有的地址不一遍遍去问');
    const to = (t) => ({ node: 'peer_03', team: '装配协作', action: 'say', to: addressOf(t), text: '把料单对一遍', request_id: 'say-' + randomUUID(), own: true });
    const near1 = await his.go('POST', SAYS, to(near)), away1 = await his.go('POST', SAYS, to(away)), deaf = await his.go('POST', SAYS, { ...to(near), to: FIRST });
    assert.deepEqual([near1.status, away1.status, deaf.status, deaf.json.code], [200, 200, 409, 'room_member_unknown'], near1.text + away1.text);
    assert.deepEqual([tries(near).map((r) => r.body.request_id), tries(away).map((r) => r.body.request_id)], [[near1.json.said.id], [away1.json.said.id]]);
    assert.deepEqual([three, one].map((n) => n.requests.filter((r) => r.path === U + '/session/prompt').length), [1, 1], '各送到它自己那一台');
    ends(near, '对完了，差两件。'); ends(away, '备料单也对上了。');
    await sleep(2_200);
    const page = (await his.go('GET', `${SAYS}?node=peer_03&team=${encodeURIComponent('装配协作')}`)).json;
    assert.deepEqual([page.ledger, page.trouble, texts(page, 'end').sort(), page.says.filter((s) => s.kind === 'page').map((s) => typeof s.trip.done_at)], [false, undefined, ['备料单也对上了。', '对完了，差两件。'], ['number', 'number']]);
  });

  await Promise.all([
    check('说给空着的一位：原文一字不差送进去一次；到它眼前、收尾都跟着写；它在别处聊的、别的队交的活、更早说过的同一句都不进来', async () => {
      const TEXT = '夜班的记录归一下档\n第二行  两个空格 ';
      hears(night, TEXT); ends(night, '早先那次归完了。');
      const said = await say(nightRoom, TEXT), at = tries(night);
      assert.deepEqual([said.text, said.by, said.to.id, said.trip, said.kind], [TEXT, { kind: 'person', id: 'user:root-admin', name: said.by.name }, toOf(nightRoom), {}, 'page']);
      assert.deepEqual([at.length, at[0].body.text, at[0].body.mode, at[0].body.request_id, 'browser' in at[0].body, at[0].by], [1, TEXT, 'trigger', said.id, false, 1]);
      let page = await look(nightRoom);
      assert.deepEqual([page.says.length, typeof page.says[0].trip.got_at, page.says[0].trip.done_at], [1, 'number', undefined], '早先那次的收尾不算这一句的');
      tells(night, '我先找一找在哪。', 2); ends(night, '归好了，一共 12 份。');
      // 别处的：他在会话页说的，定时来的，别的队交的活
      hears(night, '他在会话页说的'); ends(night, '回会话页的。');
      hears(night, '到点了，核一遍', { kind: 'schedule' }); ends(night, '定时那一轮的收尾。');
      hears(night, ...sent('task-foreign', '别的队交的活')); ends(night, '给别的队的收尾。');
      const since = page.rev;
      page = await look(nightRoom, '&since=' + since);
      const end = page.says.find((s) => s.kind === 'end');
      assert.deepEqual([page.says.length, end.text, end.re, end.by.id, end.to, page.says.find((s) => s.id === said.id).trip.done_at >= end.at - 1, page.rev > since], [2, '归好了，一共 12 份。', said.id, toOf(nightRoom), undefined, true, true]);
      assert.deepEqual([(await look(nightRoom, '&since=' + page.rev)).says, (await look(nightRoom)).says.map((s) => s.id)], [[], [said.id, end.id]], '没有新的就不再给；头一次打开给全的');
      assert.deepEqual([(await look(nightRoom, '&before=' + end.at)).says.map((s) => s.id)], [[said.id]], '往前翻');
      assert.equal(srv.db.prepare("SELECT person FROM room_people WHERE team = ? AND role = 'chief'").get(nightRoom).person, 'user:root-admin', '在房里说了话，才记下负责人');
    }),

    check('它正干着：插进手上这一轮，接着说的头一句先摆出来，整轮的收尾才是回执；同一个编号再来不多送，换了话的不收', async () => {
      hears(busy, '它自己的事'); tells(busy, '在算第一遍。', 3);
      const said = await say(busyRoom, '先把第三台的数给我');
      assert.deepEqual([said.trip, tries(busy).map((r) => r.body.mode), new Set(numbers(busy)).size], [{ held: 'step' }, ['trigger', 'steer'], 1]);
      tells(busy, '第三台是 41.2。', 2);
      let page = await look(busyRoom);
      assert.deepEqual([texts(page, 'word'), texts(page, 'end'), page.says.find((s) => s.kind === 'word').re, page.says[0].trip.done_at], [['第三台是 41.2。'], [], said.id, undefined]);
      ends(busy, '三台都算完了。');
      page = await look(busyRoom);
      assert.deepEqual([texts(page, 'word'), texts(page, 'end'), typeof page.says[0].trip.done_at], [['第三台是 41.2。'], ['三台都算完了。'], 'number']);
      const n = tries(busy).length, twice = await his.go('POST', SAYS, words(busyRoom, { text: said.text, request_id: said.id })), swapped = await his.go('POST', SAYS, words(busyRoom, { text: '换了一句', request_id: said.id }));
      assert.deepEqual([twice.status, twice.json.said.id, swapped.status, swapped.json.code, tries(busy).length - n], [200, said.id, 409, 'room_say_conflict', 0]);
    }),

    check('别的电脑上的窗口：报上是哪个浏览器。那台要他点「允许」的，四个字母原样带回来，同一个编号再来就成，中间不留下两条', async () => {
      win.script.push(refuse(409, 'browser-asks', { confirm: 'KXRT' }), refuse(409, 'browser-asks', { confirm: 'KXRT' }));
      const body = words(winRoom, { text: '把图纸核一遍' }), first = await his.go('POST', SAYS, body), again = await his.go('POST', SAYS, body);
      assert.deepEqual([first.status, first.json.code, first.json.confirm, again.json.confirm, (await look(winRoom)).says.filter((s) => !s.gone)], [409, 'browser-asks', 'KXRT', 'KXRT', []]);
      const done = await his.go('POST', SAYS, body), page = await look(winRoom), ids = new Set(tries(win).map((r) => r.body.browser.id));
      assert.deepEqual([done.status, done.json.said.trip, page.says.map((s) => [s.id, typeof s.trip.got_at]), new Set(numbers(win)).size, ids.size], [200, {}, [[body.request_id, 'number']], 1, 1]);
      const key = his.key(), shown = JSON.stringify(page) + done.text;
      assert.deepEqual([key.length, shown.includes(key), shown.includes([...ids][0]), row(body.request_id).browser.includes(key), srv.log.includes(key)], [43, false, false, false, false], '浏览器的编号哪里都不露');
      // 那台说没开「替他打字」的：当场回掉，话不留在房里
      ends(win, '核完了。'); win.script.push(refuse(409, 'window', { why: 'off' }));
      const no = await his.go('POST', SAYS, words(winRoom, { text: '再核一遍' }));
      assert.deepEqual([no.status, no.json.code, no.json.why, (await look(winRoom)).says.filter((s) => !s.gone).map((s) => s.kind)], [409, 'window', 'off', ['page', 'end']]);
    }),

    check('没收到准信的留着，只有他当时那个浏览器拿同一个编号再送，那台只办一次；换了浏览器、换了人、隔了半天的不送，他点了「再送一次」才送', async () => {
      lost.script.push('lost');
      const said = await say(lostRoom, '把这一批补齐'), undo = await srv.makeOwner('user:beta'), beta = browser(SESSIONS.beta);
      assert.deepEqual([said.trip, await held(lostRoom), await held(lostRoom, other), await held(lostRoom, beta)], [{ held: 'lost' }, [said.id], [], []]);
      const n = tries(lost).length, asked = [await act('again', lostRoom, said.id, { from: other }), await act('again', lostRoom, said.id, { from: beta, own: true }), await act('again', nightRoom, said.id)];
      assert.deepEqual([asked.map((r) => [r.status, r.json.kept ?? r.json.code]), tries(lost).length - n], [[[200, 'browser'], [404, 'room_said_unknown'], [404, 'room_said_unknown']], 0]);
      await undo();
      const tripFor = async (from) => (await look(lostRoom, '', from)).says.find((s) => s.id === said.id).trip;
      assert.deepEqual([await tripFor(his), await tripFor(other)], [{ held: 'lost' }, { held: 'lost', elsewhere: true }], '换一个浏览器来看的，写明它不会从这里自己送');
      const back = await act('again', lostRoom, said.id);
      assert.deepEqual([back.status, back.json.said.trip, new Set(numbers(lost)).size, lost.events.length, await held(lostRoom)], [200, {}, 1, 1, []], '那台其实收到了：同一个编号，只有一句');
      ends(lost, '补齐了。');
      assert.deepEqual(texts(await look(lostRoom), 'end'), ['补齐了。']);
      // 隔了半天的
      lost.script.push('silent');
      const late = await say(lostRoom, '昨天夜里的一句'); set(late.id, { at: Date.now() - 12 * HOUR - 60_000 });
      const auto = await act('again', lostRoom, late.id), m = tries(lost).length;
      assert.deepEqual([auto.json.kept, await held(lostRoom), tries(lost).length - m], ['old', [], 0]);
      assert.deepEqual([(await act('again', lostRoom, late.id, { own: true })).json.said.trip, lost.events.at(-1).data.source.request_id], [{}, late.id]);
      // 窗口里有半句命令：过一会儿自己会好，照旧等着；那台收回了「允许」：停在那里写明，他点了才再试，试不成的写为什么
      lost.now = { state: 'idle' }; lost.script.push('silent', refuse(409, 'window', { why: 'draft' }), refuse(403, 'browser-refused'), refuse(409, 'browser-asks', { confirm: 'PQMN' }));
      const third = await say(lostRoom, '第三句'), steps = [await act('again', lostRoom, third.id), await act('again', lostRoom, third.id), await act('again', lostRoom, third.id)];
      assert.deepEqual([steps.map((r) => r.json.said.trip), await held(lostRoom), row(third.id).tries], [[{ held: 'lost', failed: 'window:draft' }, { held: 'no', failed: 'browser-refused' }, { held: 'no', failed: 'browser-refused' }], [], 3]);
      const byHand = await act('again', lostRoom, third.id, { own: true });
      assert.deepEqual([byHand.status, byHand.json.confirm, (await act('again', lostRoom, third.id, { own: true })).json.said.trip], [409, 'PQMN', {}]);
      // 送到一半服务重启了：过几分钟照没收到准信的再送
      lost.script.push('silent'); lost.now = { state: 'idle' };
      const broken = await say(lostRoom, '第四句'); set(broken.id, { held: 'sending', held_at: Date.now() - 60_000 });
      assert.deepEqual([await held(lostRoom), (await act('recall', lostRoom, broken.id, { own: true })).json.code], [[], 'room_said_going']);
      set(broken.id, { held_at: Date.now() - 200_000 });
      assert.deepEqual([await held(lostRoom), (await act('again', lostRoom, broken.id)).json.said.trip], [[broken.id], {}]);
    }),

    check('停过那一轮的、撤回过的，不再自己送；撤回来的别的页面也跟着去掉', async () => {
      halted.script.push('silent', 'silent');
      const [a, b] = [await say(haltedRoom, '停之前说的'), await say(haltedRoom, '反悔了的')], n = tries(halted).length;
      const gone = await act('recall', haltedRoom, b.id, { own: true });
      assert.equal((await his.go('POST', '/api/node-sessions/messages', { node: 'peer_01', session: halted.id, action: 'stop', request_id: 'stop-1' })).status, 200);
      assert.deepEqual([gone.json.recalled, tries(halted, '/session/recall').length, await held(haltedRoom), (await act('again', haltedRoom, a.id)).json.kept, (await act('again', haltedRoom, b.id)).json.said, tries(halted).length - n], [true, 0, [], 'stopped', { id: b.id, gone: true }, 0]);
      const page = await look(haltedRoom, '&since=1');
      assert.deepEqual(page.says.map((s) => [s.id, s.gone ?? s.trip]).sort(), [[a.id, { held: 'lost', failed: 'stopped' }], [b.id, true]].sort());
      assert.deepEqual([(await act('again', haltedRoom, a.id, { own: true })).json.said.trip, tries(halted).length - n], [{}, 1], '他点了「再送一次」才送');
      // 没收到准信就撤回来的，那一下其实送到了：在它的记录里看见了，照实写回来
      halted.now = { state: 'idle' }; halted.script.push('lost');
      const c = await say(haltedRoom, '撤得晚了的'), off = await act('recall', haltedRoom, c.id, { own: true }), seen = (await look(haltedRoom)).says.find((s) => s.id === c.id);
      assert.deepEqual([c.trip, off.json.recalled, seen?.text, seen?.trip.held, typeof seen?.trip.got_at], [{ held: 'lost' }, true, '撤得晚了的', undefined, 'number']);
    }),

    check('他停了的一轮：那一句写没做完、被停下了；停以前它说到一半的照常摆，不当回执，里面像在问他的也不算等他定；一个字没说的也收得了尾；没停成的，做完照旧是回执', async () => {
      const stop = async (id) => { const r = await his.go('POST', '/api/node-sessions/messages', { node: 'peer_01', session: cut.id, action: 'stop', request_id: id }); assert.equal(r.status, 200, r.text); }, of = (page, { id }) => { const { trip } = page.says.find((s) => s.id === id); return [trip.failed, typeof trip.done_at]; };
      const one = await say(cutRoom, '把这一批都对一遍'); await look(cutRoom);
      const two = await say(cutRoom, '先对急的'); tells(cut, '对了前三行。要不要接着对后面的？'); await stop('stop-cut-1');
      let page = await look(cutRoom);
      assert.deepEqual([of(page, one), of(page, two), texts(page, 'end'), texts(page, 'word'), page.asks], [['stopped', 'number'], ['stopped', 'number'], [], ['对了前三行。要不要接着对后面的？'], []]);
      const three = await say(cutRoom, '那就从头来'); await look(cutRoom); await stop('stop-cut-2');
      assert.deepEqual(of(await look(cutRoom), three), ['stopped', 'number']);
      cut.keeps = true;
      const four = await say(cutRoom, '再看一眼'); await look(cutRoom); await stop('stop-cut-3'); ends(cut, '看完了，要不要存档？');
      page = await look(cutRoom);
      assert.deepEqual([of(page, four), texts(page, 'end'), page.asks.length, of(page, one)], [[undefined, 'number'], ['看完了，要不要存档？'], 1, ['stopped', 'number']]);
    }),

    check('说完就去会话页停下，房间还没来得及读：一样写没做完；停的是别处起的头的一轮，房里早做完的那一件照旧有回执；先看一眼记录走到哪了再停，那台答得慢就不等，没有房间看着的不多问', async () => {
      const stop = async (id, t = quick) => { const r = await his.go('POST', '/api/node-sessions/messages', { node: 'peer_01', session: t.id, action: 'stop', request_id: id }); assert.equal(r.status, 200, r.text); }, of = (page, { id }) => { const { trip } = page.says.find((s) => s.id === id); return [trip.failed, typeof trip.done_at]; };
      const one = await say(quickRoom, '说完就停的一句'); slowly(quick, 200); await stop('stop-quick-1');
      assert.equal(quick.early, false, '停在前、看在后的，停了以后才来的分不开');
      alone.now = { state: 'working' }; await stop('stop-alone-1', alone);
      assert.deepEqual([tries(alone, '/session/stop').length, tries(alone, '/session').length], [1, 0], '没有房间看着的，停它不多问一趟');
      assert.deepEqual(of(await look(quickRoom), one), ['stopped', 'number']);
      // 他回到房间以前就读过了：看着的是别的页面，也不用等他回来
      const two = await say(quickRoom, '这一件早做完了'); ends(quick, '早做完了，放在柜里。'); hears(quick, '顺手看看库存'); tells(quick, '看了一半'); quick.now = { state: 'working' }; await stop('stop-quick-2');
      const over = () => srv.db.prepare('SELECT done_at FROM room_says WHERE id = ?').get(two.id).done_at !== null;
      for (let n = 0; n < 50 && !over(); n++) await sleep(100);
      assert.ok(over(), '停了以后自己接着读');
      const page = await look(quickRoom);
      assert.deepEqual([of(page, two), texts(page, 'end'), texts(page, 'word')], [[undefined, 'number'], ['早做完了，放在柜里。'], []]);
      const three = await say(quickRoom, '从头再来一遍'); await look(quickRoom); slowly(quick, 900); await stop('stop-quick-3');
      assert.equal(quick.early, true, '那台答得慢，他点的停不跟着等');
      await quick.slow;
      assert.deepEqual(of(await look(quickRoom), three), ['stopped', 'number'], '答得再慢，中间没有另起一轮的，还是这一轮停了');
    }),

    check('那台答得慢，停先去了，排着的下一句接着就进去了：晚答的那个位置已经在下一句后面，不把下一句写成停了，它照常有回执', async () => {
      const one = await say(tardyRoom, '先看甲'); await look(tardyRoom); tells(tardy, '甲看了一半', 1);
      const two = await say(tardyRoom, '再看乙'); assert.equal(tardy.queue.length, 1);
      slowly(tardy, 1_500); const wait = tardy.slow, stopping = his.go('POST', '/api/node-sessions/messages', { node: 'peer_01', session: tardy.id, action: 'stop', request_id: 'stop-tardy-1' });
      for (let n = 0; n < 140 && !tries(tardy, '/session/stop').length; n++) await sleep(10);
      assert.equal(tardy.early, true); tardy.queue.shift(); hears(tardy, '再看乙', { speaker: { kind: 'owner', id: 'user:root-admin', name: 'x' }, request_id: two.id }); tells(tardy, '乙在看', 1); tardy.now = { state: 'working' };
      assert.equal((await stopping).status, 200); await wait; await sleep(200); ends(tardy, '乙看完了。');
      askAt.set(tardyRoom, Date.now()); // 停了以后市场自己读过一趟，隔两秒才再去读
      const page = await look(tardyRoom), of = ({ id }) => { const { trip } = page.says.find((s) => s.id === id); return [trip.failed, typeof trip.done_at]; };
      assert.deepEqual([of(one), of(two), texts(page, 'end')], [[undefined, 'number'], [undefined, 'number'], ['乙看完了。']]);
    }),

    check('刚才读不到的那一位，歇二十秒才再读；话送得进去了就马上接着读', async () => {
      await say(backRoom, '第一句'); back.mute = true; await look(backRoom);
      back.mute = false; ends(back, '第一句做完了。');
      assert.deepEqual(texts(await look(backRoom), 'end'), [], '还歇着');
      await say(backRoom, '第二句'); ends(back, '第二句也做完了。');
      assert.deepEqual(texts(await look(backRoom), 'end'), ['第一句做完了。', '第二句也做完了。']);
    }),

    check('那台说收下了，它停着、记录里和排着的里面都没有：两分钟以后写明没看到，不一直写着在干活；后来看见了照常跟着写', async () => {
      mute.script.push('deaf');
      const said = await say(muteRoom, '把清单念一遍'), of = async () => (await look(muteRoom)).says.find((s) => s.id === said.id).trip;
      assert.deepEqual(said.trip, { held: 'step' });
      set(said.id, { held_at: Date.now() - 3 * 60_000 });
      assert.deepEqual(await of(), { held: 'step' }, '它还在干活，不下结论');
      mute.now = { state: 'idle' };
      assert.deepEqual(await of(), { failed: 'unseen' });
      hears(mute, said.text, { request_id: said.id }); ends(mute, '念完了。');
      srv.db.prepare('UPDATE room_reads SET read_at = 0 WHERE team = ?').run(muteRoom);
      const now = await of();
      assert.deepEqual([now.failed, now.held, typeof now.got_at, typeof now.done_at], [undefined, undefined, 'number', 'number']);
    }),

    check('只收排着的那种：排着的撤得回来，已经进去的撤不回；撤的是那台手上的那一句', async () => {
      const [a, b] = [await say(lineRoom, '排着的一句'), await say(lineRoom, '排着的第二句')];
      assert.deepEqual([a.trip, b.trip], [{ held: 'round' }, { held: 'round' }]);
      const back = await act('recall', lineRoom, a.id, { own: true });
      assert.deepEqual([back.json, tries(line, '/session/recall').map((r) => r.body.said), line.queue.map((q) => q.said)], [{ ok: true, recalled: true }, [a.id], [b.id]]);
      line.queue = []; hears(line, b.text, { request_id: b.id });
      assert.deepEqual([(await act('recall', lineRoom, b.id, { own: true })).json.recalled, (await look(lineRoom)).says.map((s) => [s.id, typeof s.trip.got_at])], [false, [[b.id, 'number']]]);
      assert.deepEqual([(await act('recall', lineRoom, a.id, { own: true })).json.recalled, (await act('recall', lineRoom, 'say-nothing', { own: true })).status], [true, 404]);
      // 从它的会话窗口里撤的：房里那一句跟着收掉，别的几句不动；换过编号送进去的也认得出；来不及撤的照旧留着
      const outside = (said) => his.go('POST', '/api/node-sessions/messages', { node: 'peer_01', session: line.id, action: 'recall', said, request_id: 'out-' + randomUUID(), own: true }), listed = async () => (await look(lineRoom)).says.map((s) => s.id);
      const [d, e] = [await say(lineRoom, '从窗口里撤的'), await say(lineRoom, '留着的')];
      assert.deepEqual([(await outside(d.id)).json.recalled, await listed()], [true, [b.id, e.id]]);
      assert.equal(srv.db.prepare('UPDATE session_owner_says SET carry_as = ? WHERE request_id = ?').run('carried-e', e.id).changes, 1);
      srv.db.prepare('INSERT INTO session_owner_says (request_id, principal, node, session, created_at, text) SELECT ?, principal, node, session, created_at, text FROM session_owner_says WHERE request_id = ?').run('carried-e', e.id);
      line.queue = [{ said: 'carried-e', at: Date.now() }];
      assert.deepEqual([(await outside('carried-e')).json.recalled, await listed()], [true, [b.id]]);
      const late = await say(lineRoom, '撤得晚了'); line.queue = [];
      assert.deepEqual([(await outside(late.id)).json.recalled, await listed()], [false, [b.id, late.id]]);
      srv.db.prepare('DELETE FROM room_says WHERE id = ?').run(late.id);
      // 页面自动替他送进去的换过一个编号（session-deliver.ts）：认得出是同一句
      const c = await say(lineRoom, '换过编号送进去的'); line.queue = [];
      assert.equal(srv.db.prepare('UPDATE session_owner_says SET carry_as = ? WHERE request_id = ?').run('carried-1', c.id).changes, 1);
      hears(line, '早先的同一句', { request_id: 'carried-0' }); hears(line, c.text, { request_id: 'carried-1' });
      assert.equal(typeof (await look(lineRoom)).says.find((s) => s.id === c.id).trip.got_at, 'number');
    }),

    check('网络上他们互相交的活：谁交给谁、收到没有、回执是什么；牵头的那位照回执接着说的收尾也进来，账上没有的编号不进来', async () => {
      const task = 'direct-' + randomUUID().slice(0, 12), at = Date.now(), [a, b] = net.map(({ handle, name }) => ({ handle, name }));
      await look(netRoom);
      const said = await say(netRoom, '你们两个把这批核掉');
      tells(boss, '好，我分给干活的那位。', 1);
      ledgers.set(netRoom, [{ seq: 5, task, at, from: { ...a, kind: 'agent' }, to: b, text: '核第三批', state: 'taken', taken_at: at + 10 }]);
      hears(hand, ...sent(task, '核第三批', '牵头')); tells(hand, '第三批核完了，两处不符。要不要我顺手改掉？'); hand.now = { state: 'idle' };
      let page = await look(netRoom);
      const line = () => page.says.find((s) => s.id === 'net:' + task);
      assert.deepEqual([line().by.id, line().by.harness, line().to.id, line().text, line().trip, page.says.find((s) => s.kind === 'end').re], [a.handle, 'dsh', b.handle, '核第三批', { got_at: at + 10 }, 'net:' + task]);
      ledgers.set(netRoom, [{ seq: 9, task, at, from: { ...a, kind: 'agent' }, to: b, text: '核第', cut: true, state: 'done', taken_at: at + 10, done_at: at + 20, receipt: { text: `两处不符 ${KEY}`, cut: true, at: at + 20 } }, { seq: 11, task: 'direct-host', at, from: { kind: 'host', handle: 'host/12345678', name: '那台的工作台' }, to: b, text: `顺手看一眼 ${KEY}`, cut: true, state: 'dead' }]);
      tells(boss, '等他的回执。'); hears(boss, ...sent('receipt-1', `[A2A receipt] task ${task} 两处不符\n{"ok":true}`, '干活')); ends(boss, '核完了：两处不符，要不要重做？');
      hears(hand, ...sent('direct-foreign', '别的队的')); ends(hand, '给别的队的。');
      page = await look(netRoom);
      const back = page.says.find((s) => s.kind === 'back'), closing = page.says.filter((s) => s.kind === 'end');
      assert.deepEqual([line().text, line().cut], ['核第三批', undefined], '读到过整句的，留着整句');
      assert.deepEqual([line().trip, back.text, back.cut, back.re, back.by.id, back.to.id], [{ got_at: at + 10, done_at: at + 20 }, '两处不符 ［遮住了］', true, 'net:' + task, b.handle, a.handle]);
      assert.deepEqual(closing.map((s) => [s.text, s.re]).sort(), [['第三批核完了，两处不符。要不要我顺手改掉？', 'net:' + task], ['等他的回执。', said.id], ['核完了：两处不符，要不要重做？', `net:${task}:back`]].sort());
      const host = page.says.find((s) => s.id === 'net:direct-host');
      assert.deepEqual([host.by, host.cut, host.trip.failed, host.text], [{ kind: 'host', name: '那台的工作台' }, true, 'dead', '顺手看一眼 ［遮住了］'], '认不出是谁发的，不写成属主');
      assert.deepEqual(page.asks.map((q) => q.id), [closing.find((s) => s.re.endsWith(':back')).id], '干活的那位问的是交给它活的那位，不算等他定');
      // 那台重启过，账上的先后从头数起了：整本再读，不漏
      ledgers.set(netRoom, [{ seq: 2, task: 'direct-after', at: Date.now(), from: { ...b, kind: 'agent' }, to: a, text: '重启以后交的', state: 'waiting' }]);
      assert.deepEqual([(await look(netRoom)).says.find((s) => s.id === 'net:direct-after')?.text, (await look(netRoom)).says.filter((s) => s.kind === 'net').length], ['重启以后交的', 3]);
    }),

    check('队里的一位在别的节点上：话送到那一台；单独聊的写明是单独聊的，它的收尾也是', async () => {
      const said = await say(thereRoom, '你那边的数给我', { aside: true });
      ends(there, '数是 7。');
      const page = await look(thereRoom), end = page.says.find((s) => s.kind === 'end');
      assert.deepEqual([tries(there).at(-1).body.request_id, two.requests.some((r) => r.body?.request_id === said.id), one.requests.some((r) => r.body?.request_id === said.id), said.aside, end.aside, end.text], [said.id, true, false, toOf(thereRoom), toOf(thereRoom), '数是 7。']);
    }),

    check('太长的收尾接着读全；两个页面一起来问，只读一趟', async () => {
      const long = Array.from({ length: 900 }, (_, n) => `第 ${n} 行，合成的一段话`).join('\n');
      await say(wordyRoom, '写长一点'); ends(wordy, long);
      await sleep(2_100);
      const from = tries(wordy, '/session').length, ask = () => his.go('GET', `${SAYS}?node=peer_01&team=${encodeURIComponent(wordyRoom)}`), [a, b] = await Promise.all([ask(), ask()]);
      const reads = tries(wordy, '/session').slice(from).filter((r) => r.query.before === undefined).length, end = a.json.says.find((s) => s.kind === 'end');
      assert.deepEqual([long.length > 12_000, end.text === long, end.cut, b.json.says.length, reads], [true, true, undefined, 2, 1]);
    }),

    check('中间隔得太久、没读全的一段：那一句写明没跟上，不猜哪一句是它的收尾', async () => {
      const said = await say(gapRoom, '慢慢做'); await look(gapRoom);
      for (let n = 0; n < 3_200; n++) tells(gap, '第 ' + n + ' 步', 1);
      ends(gap, '隔了很久的收尾。');
      const page = await look(gapRoom);
      assert.deepEqual([page.says.find((s) => s.id === said.id).trip.failed, texts(page, 'end')], ['gap', []]);
    }),

    check('像密码的一段原样送到，送到以后房里的记录遮住；原话不进日志', async () => {
      const said = await say(secretRoom, `登录用 ${KEY} 这一个，合成暗语甲`);
      assert.ok(tries(secret)[0].body.text.includes(KEY));
      ends(secret, `用 ${KEY} 登上了。`);
      const page = await look(secretRoom);
      assert.deepEqual([JSON.stringify(page).includes(KEY), page.says.map((s) => s.text), srv.log.includes(KEY), srv.log.includes('合成暗语甲')], [false, ['登录用 ［遮住了］ 这一个，合成暗语甲', '用 ［遮住了］ 登上了。'], false, false]);
      assert.equal(row(said.id).text.includes(KEY), false);
    }),
  ]);

  // 问一次清单，有话等着的几间房服务端都会顺带去读一趟：和上面几组一起跑，它们紧接着问就只拿到两秒以内的那一趟
  await check('问他的那一件：清单上写几件，房里就摆几件；他在房里回了、在会话页回过了的不再列，几件里只回了一件的留剩下的；「说说做到哪了」不算回', async () => {
    const listed = async () => (await rooms()).rooms.find((r) => r.team === askRoom), again = async () => { srv.db.prepare('UPDATE room_reads SET read_at = 0 WHERE team = ?').run(askRoom); const page = await look(askRoom), r = await listed(); assert.deepEqual(r.asks.map((a) => a.id), page.asks.map((a) => a.id)); return page; };
    const newest = (page) => page.says.filter((s) => s.kind === 'end').at(-1), of = (ask, pick) => `「${quoteOf(ask.replies.find((r) => r.text === pick).says)}」：${pick}`;
    const first = await say(askRoom, '排下周的班'); ends(asker, '排好了两版。要不要用第二版？');
    let page = await again();
    const end = newest(page);
    assert.deepEqual([end.re, end.asked, page.asks, (await listed()).last.text], [first.id, { ask: '要不要用第二版？', about: '排好了两版。' }, [{ id: end.id }], '排好了两版。要不要用第二版？']);
    const answer = await say(askRoom, '用第二版', { re: end.id }), after = await listed();
    assert.deepEqual([answer.re, after.asks, after.last.id], [end.id, [], answer.id]);
    ends(asker, '两件要你定：\n1. 月底再排一版。同意就回「再排」\n2. 夜班加一个人。同意就回「加人」');
    page = await again();
    const two = newest(page);
    assert.deepEqual([page.asks, two.asked.replies.map((r) => r.text)], [[{ id: two.id }], ['再排', '加人']]);
    await say(askRoom, of(two.asked, '再排'), { re: two.id }); ends(asker, '月底那版排上了。');
    page = await again();
    assert.deepEqual(page.asks.map((a) => [a.id, a.replies.map((r) => r.text)]), [[two.id, ['加人']]]);
    hears(asker, '说说做到哪了、卡在哪'); ends(asker, '在排夜班。');
    assert.equal((await again()).asks.length, 1);
    // 剩下那一件是在全景上点的：房里写着点的是什么；在会话页打的字只算答过了，打的是什么不带进来
    hears(asker, of(two.asked, '加人')); ends(asker, '加好了。');
    page = await again();
    assert.deepEqual([page.asks, page.says.find((s) => s.id === two.id).moved, texts(page, 'end').includes('加好了。')], [[], of(two.asked, '加人'), false]);
    await say(askRoom, '把班表发出来'); ends(asker, '发了。要不要同时贴一份？');
    assert.equal((await again()).asks.length, 1);
    hears(asker, '不用贴，合成暗语丙'); ends(asker, '好。');
    page = await again();
    const last = page.says.filter((s) => s.asked).at(-1);
    assert.deepEqual([page.asks, typeof last.moved_at, last.moved, page.says.length > 0 && JSON.stringify(page).includes('合成暗语丙'), srv.db.prepare("SELECT COUNT(*) AS n FROM room_says WHERE text LIKE '%合成暗语丙%' OR moved LIKE '%合成暗语丙%'").get().n], [[], 'number', undefined, false, 0]);
  });

  await check('说过很多的一间房：头一次给最近两百句，从哪一刻往前还有写着；还等着他的哪怕早过这些也一起给；接着往前翻，一句不漏、不重', async () => {
    const at = Date.now() - 2 * HOUR, put = srv.db.prepare("INSERT INTO room_says (node, team, id, rev, at, kind, by_kind, by_id, by_name, text, session) VALUES ('peer_01', ?, ?, ?, ?, ?, 'agent', 'x/1', '话多的', ?, 'session-00000000-0000-4000-8000-000000000001')");
    // 第 60 到 69 句是同一毫秒记下的：翻页正好切在中间
    srv.db.exec('BEGIN'); for (let n = 0; n < 265; n++) put.run(longRoom, `word:many:${n}`, n + 1, at + (n >= 60 && n < 70 ? 65 : n), n === 3 ? 'end' : 'word', n === 3 ? '旧货架要不要拆？' : `第 ${n} 句`); srv.db.exec('COMMIT');
    const page = await look(longRoom), older = (await look(longRoom, '&before=' + page.more)), ids = (r) => r.says.map((s) => s.id);
    assert.deepEqual([page.says.length, ids(page)[0], page.asks, page.more <= at + 66, older.more], [201, 'word:many:3', [{ id: 'word:many:3' }], true, undefined]);
    assert.deepEqual([new Set([...ids(page), ...ids(older)]).size, ids(older).includes('word:many:0')], [265, true]);
  });

  await check('没人打开、也没有等着的房，页面开着就轮着跟一趟，跟过的隔五分钟再跟：网络那本账那台只留最近的几十条', async () => {
    const seen = () => srv.db.prepare('SELECT COUNT(*) AS n FROM room_says WHERE team = ?').get(idleRoom).n, reads = () => one.requests.filter((r) => r.path === U + '/team' && r.query.name === idleRoom).length;
    for (const t0 = Date.now(); !seen() && Date.now() - t0 < 10_000;) { await rooms(); await sleep(100); }
    assert.deepEqual([seen(), (await rooms()).rooms.find((r) => r.team === idleRoom).last.text, reads()], [1, '没人看的时候交的活', 1]);
    for (let i = 0; i < 12; i++) { await rooms(); await sleep(30); }
    assert.equal(reads(), 1);
  });

  await check('没有「名单」那个地址的那台：名片隔一会儿重读，那个地址先不再去问', async () => {
    await sleep(Math.max(0, 20_500 - (Date.now() - cardAt)));
    const got = await rooms(his, 'peer_03');
    assert.deepEqual([got.rooms.length, three.claims > 1, three.requests.filter((r) => r.path === U + '/teams').length], [3, true, 1]);
  });
  await check('另一位属主进来：负责人还是头一个在房里说话的那位，看得到房里说过的；她说的写她自己的名字', async () => {
    const undo = await srv.makeOwner('user:beta'), beta = browser(SESSIONS.beta);
    await pair(SESSIONS.beta, 'peer_01');
    const room = (await rooms(beta)).rooms.find((r) => r.team === nightRoom), seen = await look(nightRoom, '', beta), hers = await say(nightRoom, '我也问一句', { from: beta });
    assert.deepEqual([room.chief.id, seen.says.length, hers.by.id, srv.db.prepare("SELECT COUNT(*) AS n FROM room_people WHERE team = ?").get(nightRoom).n], ['user:root-admin', 2, 'user:beta', 1]);
    const all = (await rooms()).rooms, chiefOf = (team) => all.find((r) => r.team === team).chief.id;
    assert.deepEqual([(await act('recall', nightRoom, hers.id, { own: true })).status, chiefOf(netRoom), chiefOf(nightRoom)], [404, 'user:root-admin', 'user:root-admin'], '撤不了别人的一句；她说过了，负责人也不换');
    // 正读着的时候不再是属主了：手上有的也不给
    let free; night.slow = new Promise((go) => { free = go; });
    await sleep(2_200);
    const late = beta.go('GET', `${SAYS}?node=peer_01&team=${encodeURIComponent(nightRoom)}`);
    await sleep(300); await undo(); free();
    const shut = await late;
    assert.deepEqual([shut.status, shut.text.includes('我也问一句')], [403, false]);
    assert.deepEqual([(await beta.go('GET', `${ROOMS}?node=peer_01`)).status, (await beta.go('POST', SAYS, words(nightRoom))).status], [403, 403], '不再是属主，当场就不行');
  });
  console.log(`rooms-test: ${count} 过 / ${fails} 败`);
  process.exitCode = fails ? 1 : 0;
} catch (error) {
  console.error(error);
  console.log(`rooms-test: ${count} 过 / 没跑完`);
  process.exitCode = 1;
} finally {
  await close();
  for (const n of NODES) { n.server.closeAllConnections(); n.server.close(); }
}
