#!/usr/bin/env node
// ci-suite: identity
/**
 * 「<智能体>可以对他说话」（services/session-lets.ts）：隔离实例、真数据库、假节点。
 *
 * 别的电脑上开着的窗口只收属主本人的话。他给一个会话打开开关，指定的那一个智能体才说得进去，所以逐条试「怎么让它多说一句」：
 * - 没开就说、关了再说、别的登记名、拿一个会话的开关说另一个、智能体自己去开、自称属主：都不成，节点收不到这句；
 * - 市场正等着节点的时候，他关了开关、收回了登记、不再是属主：都不发；开和关同时点，后点的算数；开着的又点一次「开」、还没答复就点「关」，这几秒里也说不进去；
 * - 到了节点的一句，写明说话的是智能体，用的是开它的那一份委托；命令不送；撤回只撤得了自己说的，换了指定的那一个也一样；
 * - 关掉当场就算，不等那台；那台没应答的，下一次读到它的清单就补关；撤下来的记在账上；
 * - 那台不让，只算这一件没办成：属主本人说话的那一份照用。旧的那台不认得这个开关，不拿他的授权去问；
 * - 别的智能体看不出哪个会话开着、凭哪一份委托；没写 WM_SESSION_SPEAKER 的，这个开关整个没有。
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const P = '/__dsh_a2a/user/session', WORDS = '合成的一句：把点检表第二页补齐', NAMED = 'synthetic-planner', OTHER = 'synthetic-helper', DSH = 'session-' + randomUUID();
const SEAT = ['session.list', 'session.read', 'session.prompt', 'session.stop'], HANDS = ['session.owner-voice', 'session.model', 'session.reset'];
const windows = new Map();
/** 另一台电脑上开着的一个窗口，照 0.8.49 的样子答：开关记在这里，认得是哪个智能体、凭哪一份委托开的 */
function win(more = {}) {
  const w = { id: `${more.harness ?? 'claude-code'}:${randomUUID()}`, opened: [], queue: [], typed: [], script: {}, can: ['read', 'say', 'steer', 'queue', 'stop', 'recall', 'lets'], busy: false, ...more };
  windows.set(w.id, w);
  return w;
}
const refuse = (status, code, more) => [status, { ok: false, code, error: '合成', ...more }];
const next = (w, what) => w.script[what]?.shift();
/** 头一行那台自己写：是谁说的、不算属主本人的 */
const headed = (name, text) => `（智能体「${name}」发来的，不是属主本人说的；要属主点头的事，等属主本人。）\n\n${text}`;
/** 说话、撤回的是不是开着的那一个：编号、名字、委托三样都对上 */
const lent = (w, { body, by }) => w.opened.find((x) => x.id === body.speaker?.id && x.name === body.speaker?.name && x.by === 'delegate-' + by);
const node = fakeDshNode('one', [SEAT, ['session.owner-voice'], HANDS], {
  [P + 's']: async () => [200, { ok: true, count: windows.size, truncated: false, machine: { id: 'node-one', name: '合成节点' }, sessions: [{ id: DSH, name: '合成巡检', live: true, status: 'idle', can: ['read', 'say', 'stop'], mtimeMs: Date.now() },
    ...[...windows.values()].filter((w) => !w.unlisted).map((w) => ({ id: w.id, name: '合成窗口', harness: w.id.split(':')[0], machine: { id: 'm-1', name: '合成办公室电脑', seenAt: new Date().toISOString() }, state: w.busy ? 'working' : 'idle', can: w.can, ...(w.cannot ? { cannot: w.cannot } : {}), ...(w.opened.length ? { opened: w.opened } : {}), mtimeMs: Date.now() }))] }],
  [P + '/lets']: async ({ body, by }) => {
    const w = windows.get(body.id), told = next(w, 'lets');
    if (told) return told;
    if (by !== 1 && by !== 2) return refuse(403, 'owner-delegate-scope');
    const mine = (x) => x.id === body.agent.id;
    if (!body.on) {
      const back = w.queue.filter((x) => mine(x.from)).map((x) => x.said), going = w.going ?? [];
      w.queue = w.queue.filter((x) => !mine(x.from)); w.opened = w.opened.filter((x) => !mine(x));
      return [200, { ok: true, id: w.id, opened: w.opened, recalled: back, going }];
    }
    if (body.speaker?.kind !== 'owner' || body.speaker.via || !/^[\w-]{32,64}$/.test(body.browser?.id ?? '')) return refuse(403, 'owner-voice-required');
    w.opened = [...w.opened.filter((x) => !mine(x)), { id: body.agent.id, name: body.agent.name, at: Date.now(), by: 'delegate-' + by }];
    return [200, { ok: true, id: w.id, opened: w.opened, recalled: [], going: [] }];
  },
  [P + '/prompt']: async ({ body, by }) => {
    if (body.id === DSH) return [200, body.mode === 'trigger' ? { delivered: 'steered', woken: true } : { delivered: body.mode === 'steer' ? 'steered' : 'queued' }];
    const w = windows.get(body.id), told = next(w, 'say'), agent = body.speaker?.kind === 'agent';
    if (told) return told;
    if (agent ? !lent(w, { body, by }) : by !== 1 && by !== 2) return refuse(403, agent ? 'speaker-not-open' : 'owner-voice-required');
    if (agent && /^[/!]/.test(body.text)) return refuse(422, 'command');
    const steer = body.mode === 'steer' && !w.busy;
    if (steer) w.typed.push(agent ? headed(body.speaker.name, body.text) : body.text); else w.queue.push({ said: body.request_id, text: body.text, from: body.speaker });
    return [200, { ok: true, id: w.id, delivered: steer ? 'steered' : 'queued', ...(steer ? {} : { until: body.mode === 'steer' ? 'step' : 'turn' }), request_id: body.request_id }];
  },
  [P + '/recall']: async ({ body, by }) => {
    const w = windows.get(body.id), told = next(w, 'recall');
    if (told) return told;
    if (body.speaker?.kind === 'agent' && !lent(w, { body, by })) return refuse(403, 'speaker-not-open');
    const n = w.queue.findIndex((x) => x.said === body.said && x.from.id === body.speaker.id);
    if (n >= 0) w.queue.splice(n, 1);
    return [200, { ok: true, id: w.id, ...(n < 0 ? { recalled: false, why: 'gone' } : { recalled: true }) }];
  },
});
node.version = '0.8.49';

let count = 0;
async function check(name, fn) {
  try { await fn(); } catch (err) { if (err instanceof assert.AssertionError) console.log('  ✗ ' + name); throw err; }
  count++;
  console.log('  ✓ ' + name);
}
let known = false;
const { start, close } = nodeMarket('session-lets-test', () => (known ? [] : [['peer_01', 'http://127.0.0.1:' + node.server.address().port, 'active', node]]));
const URL_ = '/api/node-sessions/lets', LIST = '/api/node-sessions?node=peer_01';
const wait = (ms) => new Promise((go) => setTimeout(go, ms));
const until = async (is, ms = 5_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (await is()) return true; return false; };

try {
  node.server.listen(0, '127.0.0.1'); await once(node.server, 'listening');
  let label, srv = await startWithEnvironmentRetry((i) => start(label = 'lets-' + i, 'on', { WM_SESSION_SPEAKER: ` ${NAMED} ` }));
  known = true;
  /** 停掉再起，还是那份数据 */
  const restart = async (env) => {
    srv.child.kill('SIGTERM'); if (srv.child.exitCode === null) await once(srv.child, 'exit');
    srv.db.close(); srv.db = undefined; srv = await start(label, 'on', env);
  };
  const pair = async (on, path, use) => {
    const asked = await on.call('POST', path, { viewer: SESSIONS.admin, body: use ? { use, action: 'start', node: 'peer_01' } : { action: 'start', peer_id: 'peer_01' } });
    assert.equal((await on.call('POST', path, { viewer: SESSIONS.admin, body: { ...(use ? { use } : {}), action: 'poll', handle: asked.json.handle } })).json.state, 'approved');
  };
  const agentOn = async (on, name, grants = ['session_list', 'session_read', 'session_say'], display = '') => {
    const a = (await on.call('POST', '/api/mcp/sessions', { headers: { ...LOCAL, 'x-admin-token': ADMIN }, body: { name, responsibility: 'system', ...(display ? { display_name: display } : {}) } })).json;
    assert.equal((await on.call('PUT', `/api/mcp/sessions/${a.id}/grants`, { viewer: SESSIONS.admin, body: { grants } })).status, 200);
    const tool = async (what, args) => srv.call('POST', '/api/mcp-rest/tools/' + what, { headers: { authorization: 'Bearer ' + a.token }, body: args });
    return { ...a, tool, bearer: { authorization: 'Bearer ' + a.token }, say: (w, more = {}) => tool('session_say', { node: 'peer_01', session: w.id, text: WORDS, ...more }) };
  };
  await pair(srv, '/api/teams/seat-session/pair'); await pair(srv, '/api/node-sessions/pair', 'voice');

  /** 他的浏览器：市场给它的编号一直带着 */
  const browser = (viewer = SESSIONS.admin) => {
    let kept = '';
    return async (method, path, body, headers = {}) => {
      const r = await srv.call(method, path, { body, headers: { cookie: ['session_id=' + viewer, kept].filter(Boolean).join('; '), ...headers } });
      kept = r.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('wm_browser=')) ?? kept;
      return r;
    };
  };
  const his = browser();
  const turn = (w, on, { from = his, headers, ...more } = {}) => from('POST', URL_, { node: 'peer_01', session: w.id, on, request_id: 'lets-' + randomUUID(), own: true, ...more }, headers);
  const opened = async (more) => { const w = win(more), r = await turn(w, true); assert.deepEqual([r.status, r.json.lets?.on, w.opened.length], [200, true, 1], r.text); return w; };
  const calls = (w, what) => node.requests.filter((r) => r.path === P + what && r.body?.id === w.id);
  const line = async (w, as = SESSIONS.admin) => (await srv.call('GET', LIST, { viewer: as })).json.sessions.find((s) => s.id === w.id);
  const ledger = (w) => srv.db.prepare('SELECT id, author, how, text, state, result FROM session_says WHERE session = ? ORDER BY created_at').all(w.id).map((r) => ({ ...r }));
  const kept = (w) => srv.db.prepare('SELECT * FROM session_lets WHERE session = ?').get(w.id);
  let planner, helper;

  await check('指定的那一个还没登记，或者没给它「对会话说话」这一项：清单上没有这个开关，点了也开不开，节点收不到请求', async () => {
    const w = win(), from = node.requests.filter((r) => r.path === P + '/lets').length, none = [(await srv.call('GET', LIST, { viewer: SESSIONS.admin })).json.lets, (await turn(w, true)).json.code];
    planner = await agentOn(srv, NAMED, ['session_list', 'session_read'], '合成策划');
    const less = [(await srv.call('GET', LIST, { viewer: SESSIONS.admin })).json.lets, (await turn(w, true)).json.code];
    assert.equal((await srv.call('PUT', `/api/mcp/sessions/${planner.id}/grants`, { viewer: SESSIONS.admin, body: { grants: ['session_list', 'session_read', 'session_say'] } })).status, 200);
    helper = await agentOn(srv, OTHER);
    assert.deepEqual([none, less, (await srv.call('GET', LIST, { viewer: SESSIONS.admin })).json.lets, node.requests.filter((r) => r.path === P + '/lets').length - from], [[undefined, 'session_lets_none'], [undefined, 'session_lets_none'], '合成策划', 0]);
  });

  await check('没开就说：不成，写明要属主本人打开；节点收不到这句，账上也没有', async () => {
    const w = win(), r = await planner.say(w);
    assert.deepEqual([r.status, r.json.code, /要属主本人在会话页上给它打开「合成策划可以对他说话」/.test(r.text), calls(w, '/prompt').length, ledger(w)], [409, 'session_say_shut', true, 0, []], r.text);
  });

  await check('他打开以后说得进去：到节点的写明说话的是这个智能体，用的是开它的那一份委托，不带浏览器；会话看到的头一行写着不是属主说的', async () => {
    const w = await opened(), [ask] = calls(w, '/lets'), r = await planner.say(w), [sent] = calls(w, '/prompt');
    assert.deepEqual([ask.by, ask.body.on, ask.body.agent, ask.body.speaker.kind, typeof ask.body.browser.id], [1, true, { id: 'mcp:' + NAMED, name: '合成策划' }, 'owner', 'string']);
    assert.deepEqual([r.status, r.json.delivered, sent.by, sent.body.speaker, sent.body.text, sent.body.mode, 'browser' in sent.body], [200, 'steered', 1, { kind: 'agent', id: 'mcp:' + NAMED, name: '合成策划' }, WORDS, 'steer', false], r.text);
    assert.deepEqual([w.typed, ledger(w)], [[headed('合成策划', WORDS)], [{ id: r.json.id, author: '合成策划', how: 'steer', text: WORDS, state: 'sent', result: 'steered' }]]);
    const { opened_by, grant_use, delegate, closed_at } = kept(w);
    assert.deepEqual([opened_by, grant_use, delegate, closed_at], ['user:root-admin', 'voice', 'delegate-1', null]);
  });

  await check('不写怎么送的就是现在插进去，写明排着的排在后面，都写着几时看得到；没收到答复的，照原样再说一遍还是那一个编号', async () => {
    const w = await opened({ busy: true }), now = await planner.say(w), later = await planner.say(w, { how: 'queue' });
    assert.deepEqual([now, later].map((r) => [r.json.delivered, r.json.until]), [['queued', 'step'], ['queued', 'turn']]); assert.deepEqual(calls(w, '/prompt').map((x) => x.body.mode), ['steer', 'queue']);
    w.script.say = [refuse(504, 'machine-silent')];
    const lost = await planner.say(w, { text: '合成的第二句' }), again = await planner.say(w, { text: '合成的第二句' }), ids = calls(w, '/prompt').slice(2).map((x) => x.body.request_id);
    assert.deepEqual([lost.status, lost.json.code, again.status, ids[0] === ids[1], again.json.id === ids[0]], [504, 'session_say_unknown', 200, true, true], lost.text + again.text);
  });

  await check('关了再说：不成。关掉当场就算，排着没进去的一起撤下，账上写着撤回了；来不及的几句也告诉他', async () => {
    const w = await opened({ busy: true }), said = (await planner.say(w)).json.id; w.going = ['say_going'];
    const shut = await turn(w, false), after = await planner.say(w);
    assert.deepEqual([shut.status, shut.json.lets, shut.json.recalled, shut.json.going, w.queue, w.opened, ledger(w).map((x) => [x.id, x.result])], [200, null, 1, 1, [], [], [[said, 'recalled']]], shut.text);
    assert.deepEqual([after.status, after.json.code, calls(w, '/prompt').length, typeof kept(w).closed_at, kept(w).closed_by, calls(w, '/lets').at(-1).body.on], [409, 'session_say_shut', 1, 'number', 'user:root-admin', false]);
    // 再开一次，照常能说
    assert.equal((await turn(w, true)).json.lets.on, true); assert.deepEqual([(await planner.say(w, { text: '合成的又一句' })).status, kept(w).closed_at], [200, null]);
  });

  await check('别的登记名：开着也说不进去，答的和没有这个开关一样；节点收不到这句', async () => {
    const w = await opened(), r = await helper.say(w), back = await helper.tool('session_say', { node: 'peer_01', session: w.id, recall: 'say_' + '0'.repeat(24) });
    assert.deepEqual([r.status, r.json.code, back.json.code, calls(w, '/prompt').length + calls(w, '/recall').length, ledger(w)], [409, 'session_say_mute', 'session_say_mute', 0, []], r.text);
  });

  await check('拿一个会话的开关说另一个：不成，那一个收不到', async () => {
    const [a, b] = [await opened(), win()], r = await planner.say(b);
    assert.deepEqual([r.status, r.json.code, calls(b, '/prompt').length, (await planner.say(a)).status], [409, 'session_say_shut', 0, 200]);
  });

  await check('智能体自己去开、去关：没登录的、它的令牌、管理口令、命令行、同事、别的网站、没标亲手点的、不是从页面来的，一概不收，节点收不到请求', async () => {
    const w = win(), on = await opened(), from = node.requests.length, body = (x, value) => ({ node: 'peer_01', session: x.id, on: value, request_id: 'lets-x', own: true });
    const tries = [[{}, 403], [{ headers: planner.bearer }, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401], [{ viewer: SESSIONS.alpha }, 403], [{ viewer: SESSIONS.admin, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403], [{ viewer: SESSIONS.admin, headers: { origin: null } }, 403]];
    for (const [x, value] of [[w, true], [on, false]]) {
      const got = [];
      for (const [opts] of tries) got.push((await srv.call('POST', URL_, { body: body(x, value), ...opts })).status);
      got.push((await srv.cli('POST', URL_, body(x, value))).status, (await srv.call('POST', URL_, { viewer: SESSIONS.admin, body: { ...body(x, value), own: undefined } })).status);
      assert.deepEqual(got, [...tries.map(([, status]) => status), 401, 403], String(value));
    }
    assert.deepEqual([node.requests.length - from, w.opened, on.opened.length, kept(w), kept(on).closed_at], [0, [], 1, undefined, null]);
    for (const bad of [{ on: 'yes' }, { on: undefined }, { session: 'nope' }, { request_id: undefined }]) assert.equal((await turn(w, true, bad)).status, 400, JSON.stringify(bad));
  });

  await check('自称属主：说话的时候夹带谁说的、亲手发的、哪个浏览器，一律不收；命令也不送', async () => {
    const w = await opened();
    for (const more of [{ speaker: { kind: 'owner', id: 'user:root-admin', name: '属主' } }, { own: true }, { browser: { id: 'x'.repeat(40), name: '合成' } }, { via: '属主' }, { images: ['0'.repeat(32)] }]) {
      const r = await planner.say(w, more); assert.deepEqual([r.status, calls(w, '/prompt').length], [400, 0], JSON.stringify(more) + r.text);
    }
    for (const text of ['/goal 合成', '!ls', ' /clear', '\n!pwd']) { const r = await planner.say(w, { text }); assert.deepEqual([r.status, r.json.code, calls(w, '/prompt').length], [422, 'session_say_command', 0], JSON.stringify(text) + r.text); }
    assert.deepEqual([ledger(w).map((x) => x.state), w.typed, w.queue], [['refused', 'refused', 'refused', 'refused'], [], []]);
  });

  await check('撤回只撤得了自己对这个会话说过、还排着的；别的编号、别的会话的，节点收不到请求', async () => {
    const w = await opened({ busy: true }), b = await opened({ busy: true }), said = (await planner.say(w)).json.id, there = (await planner.say(b)).json.id, take = (x, recall, more) => planner.tool('session_say', { node: 'peer_01', session: x.id, recall, ...more });
    assert.deepEqual([(await take(w, 'say_' + '0'.repeat(24))).status, (await take(w, there)).json.code, (await take(w, said, { text: WORDS })).json.code, calls(w, '/recall').length], [404, 'session_say_unknown_id', 'session_say_recall_alone', 0]);
    const r = await take(w, said), [sent] = calls(w, '/recall');
    assert.deepEqual([r.json.recalled, sent.body.said, sent.body.speaker.kind, 'browser' in sent.body, w.queue, ledger(w)[0].result], [true, said, 'agent', false, [], 'recalled'], r.text);
    const late = await take(w, said); assert.deepEqual([late.status, late.json.recalled], [200, false]);
    assert.equal((await planner.tool('session_say', { node: 'peer_01', session: DSH, recall: said })).json.code, 'session_say_recall_window');
  });

  await check('市场正等着节点的时候，他关了、收回了它的登记、收回了这一项：这一句不发', async () => {
    const during = async (what, fn) => {
      const w = await opened(), from = calls(w, '/prompt').length;
      let once_ = 0; node.onCard = async () => { if (once_++ === 0) await fn(w); };
      try { const r = await planner.say(w); assert.deepEqual([r.status >= 400, calls(w, '/prompt').length - from, ledger(w).map((x) => x.state)], [true, 0, ['refused']], what + r.text); return r.json.code; } finally { node.onCard = undefined; }
    };
    const shut = (w) => { srv.db.prepare('UPDATE session_lets SET closed_at = 1 WHERE session = ?').run(w.id); };
    const grants = (list) => srv.db.prepare('UPDATE mcp_sessions SET grants = ? WHERE id = ?').run(JSON.stringify(list), planner.id);
    assert.equal(await during('关了', shut), 'session_say_shut');
    assert.equal(await during('收回这一项', () => { grants(['session_list']); }), 'session_agent_revoked'); grants(['session_list', 'session_read', 'session_say']);
  });

  await check('开它的人不再是市场属主：不算开着；撤了那份授予，节点收不到这句', async () => {
    const undo = await srv.makeOwner('user:beta'), beta = browser(SESSIONS.beta), w = win(), no = await turn(w, true, { from: beta });
    assert.deepEqual([no.status, no.json.code, w.opened], [409, 'owner_voice_refused', []], '他没配过自己的委托，借不到别人的');
    const b = await opened(); srv.db.prepare("UPDATE session_lets SET opened_by = 'user:beta' WHERE session = ?").run(b.id); await undo();
    const r = await planner.say(b); assert.deepEqual([r.status, r.json.code, calls(b, '/prompt').length, (await line(b)).lets], [409, 'session_say_shut', 0, undefined]);
    // 别的属主照样关得掉那台上的
    srv.db.prepare("UPDATE session_lets SET opened_by = 'user:root-admin' WHERE session = ?").run(b.id); assert.deepEqual([(await turn(b, false)).json.lets, b.opened], [null, []]);
  });

  await check('那台上关掉了，或者说不是这一份开的：照实说要再开一次；属主本人的话照样送得到', async () => {
    const w = await opened({ busy: true }); w.opened = [];
    const r = await planner.say(w), mine = await his('POST', '/api/node-sessions/messages', { node: 'peer_01', session: w.id, action: 'queue', text: '合成：属主说的', request_id: 'say-' + randomUUID(), own: true });
    assert.deepEqual([r.status, r.json.code, mine.status, w.queue.map((x) => x.from.kind)], [409, 'session_say_shut', 200, ['owner']], r.text + mine.text);
  });

  await check('他换过授权，那台清单上还写着开着、说话却答没开着：市场这边当场也算关了，页面上不再写着开着；他这时新点开的不动', async () => {
    const w = await opened(); w.script.say = [refuse(403, 'speaker-not-open')];
    const r = await planner.say(w), { closed_at, closed_by } = kept(w);
    assert.deepEqual([r.status, r.json.code, typeof closed_at, closed_by, (await line(w)).lets], [409, 'session_say_shut', 'number', 'node', { on: false }], r.text);
    assert.ok(await until(() => !w.opened.length), '没去把那台的也关上'); assert.deepEqual([(await line(w)).lets, calls(w, '/lets').at(-1).body.on], [undefined, false]);
    const b = await opened(); let go; b.script.say = [new Promise((done) => { go = () => done(refuse(403, 'speaker-not-open')); })];
    const old = planner.say(b); assert.ok(await until(() => calls(b, '/prompt').length === 1)); assert.equal((await turn(b, true)).json.lets?.on, true); go();
    assert.deepEqual([(await old).json.code, kept(b).closed_at, (await line(b)).lets.on, (await planner.say(b)).status], ['session_say_shut', null, true, 200]);
  });

  await check('旧的那台不认得这个开关、会话在那里开不了的：不拿他的授权去问，说为什么；属主本人的话照样送得到', async () => {
    const old = win({ can: ['read', 'say', 'steer', 'queue'] }), off = win({ can: ['read', 'say', 'steer', 'queue'], cannot: { lets: 'off' } }), gone = win({ unlisted: true });
    const got = []; for (const w of [old, off, gone]) { const r = await turn(w, true); got.push([r.status, r.json.code, r.json.why]); }
    assert.deepEqual([got, [old, off, gone].flatMap((w) => calls(w, '/lets'))], [[[409, 'session_lets_cannot', 'older'], [409, 'session_lets_cannot', 'off'], [404, 'session_lets_gone', undefined]], []]);
    const w = win(); w.script.lets = [refuse(403, 'owner-delegate-scope')];
    const no = await turn(w, true), mine = await his('POST', '/api/node-sessions/messages', { node: 'peer_01', session: w.id, action: 'queue', text: '合成：属主说的', request_id: 'say-' + randomUUID(), own: true });
    assert.deepEqual([no.status, kept(w), mine.status], [403, undefined, 200], no.text + mine.text);
    assert.deepEqual((await turn({ id: DSH }, true)).json.code, 'session_lets_window');
  });

  await check('头一次用这个浏览器：四个字交给页面，市场不记开着；他在那台点了允许，拿同一个编号再问就开了；那台没说清开没开的，不算开着', async () => {
    const w = win(), id = 'lets-' + randomUUID(); w.script.lets = [refuse(409, 'browser-asks', { confirm: 'KQ7M' })];
    const asks = await turn(w, true, { request_id: id }); assert.deepEqual([asks.status, asks.json.code, asks.json.confirm, kept(w)], [409, 'browser-asks', 'KQ7M', undefined]);
    assert.deepEqual([(await turn(w, true, { request_id: id })).json.lets.on, new Set(calls(w, '/lets').map((x) => x.body.request_id)).size], [true, 1]);
    for (const answer of [{ ok: true, id: w.id }, { ok: true, id: w.id, opened: [{ id: 'mcp:' + NAMED, name: '合成策划', at: 1 }] }, { ok: true, id: w.id, opened: [{ id: 'mcp:' + OTHER, name: 'x', at: 1, by: 'delegate-1' }] }]) {
      const b = win(); b.script.lets = [[200, answer]]; const r = await turn(b, true);
      assert.deepEqual([r.status, r.json.code, kept(b)], [502, 'session_lets_unconfirmed', undefined], r.text);
    }
  });

  await check('关的时候那台没应答：市场这边当场就关，照实说；下一次读到它的清单，写着还没关上、自己补关；关上了就不再写', async () => {
    const w = await opened({ busy: true }); await planner.say(w); w.script.lets = [refuse(502, 'failed')];
    const r = await turn(w, false), said = await planner.say(w, { text: '合成的又一句' });
    assert.deepEqual([r.status, r.json.lets, r.json.late, said.json.code, w.opened.length], [200, null, 'node', 'session_say_shut', 1], r.text);
    assert.deepEqual([(await line(w)).lets, (await line(w)).lets, calls(w, '/lets').length], [{ on: false }, { on: false }, 2], '刚试过的，一分钟里不再试');
    const silent = await opened(); silent.script.lets = [refuse(504, 'machine-silent')];
    assert.deepEqual([(await turn(silent, false)).json.late, (await planner.say(silent)).json.code], ['machine', 'session_say_shut']);
    // 服务重启以后：开着的照样开着；没关上的，读一次清单就去补关，用的是开它的那一份委托
    const open = await opened(); await restart({ WM_SESSION_SPEAKER: NAMED });
    const first = [(await line(w)).lets, (await line(open)).lets.on]; assert.ok(await until(() => !w.opened.length && !silent.opened.length), '没去补关');
    const last = calls(w, '/lets').at(-1); assert.deepEqual([first, last.by, last.body.on, last.body.agent.id, (await line(w)).lets, w.queue, (await planner.say(open)).status], [[{ on: false }, true], 1, false, 'mcp:' + NAMED, undefined, [], 200]);
  });

  await check('那台没跟着关，他又点了「开」：读清单带出来的那次补关排在后面，轮到它时看见已经开着，就不关', async () => {
    const w = await opened(); w.script.lets = [refuse(502, 'failed')]; assert.equal((await turn(w, false)).json.late, 'node'); await restart({ WM_SESSION_SPEAKER: NAMED });
    let go, waits = false; const held = new Promise((r) => { go = r; }); node.onCard = async () => { if (!waits) { waits = true; await held; } };
    try {
      const on = turn(w, true); assert.ok(await until(() => waits)); assert.deepEqual((await line(w)).lets, { on: false }, '还没开好，清单上写着还没关上');
      go(); assert.equal((await on).json.lets?.on, true); await wait(300);
      assert.deepEqual([calls(w, '/lets').map((x) => x.body.on), w.opened.length, (await line(w)).lets?.on, (await planner.say(w)).status], [[true, false, true], 1, true, 200]);
    } finally { node.onCard = undefined; go(); }
  });

  await check('「开」还没答复他就点了「关」：后点的算数，那台最后收到的是关', async () => {
    const w = win(); let go; const held = new Promise((r) => { go = r; });
    node.onCard = async () => { if (!w.held) { w.held = true; await held; } };
    try {
      const on = turn(w, true); assert.ok(await until(() => w.held)); const off = turn(w, false); await wait(50); go();
      const got = await Promise.all([on, off]); assert.deepEqual([got[1].json.lets, w.opened, typeof kept(w).closed_at, (await planner.say(w)).json.code, calls(w, '/prompt').length], [null, [], 'number', 'session_say_shut', 0], got.map((r) => r.text).join());
    } finally { node.onCard = undefined; go(); }
  });

  await check('开着的他又点了一次「开」，那台还没答复，接着点「关」：这几秒里也说不进去，节点收不到；答复来了照样是关着的', async () => {
    const w = await opened(); let go; w.script.lets = [new Promise((done) => { go = () => done([200, { ok: true, id: w.id, opened: w.opened, recalled: [], going: [] }]); })];
    try {
      const on = turn(w, true); assert.ok(await until(() => calls(w, '/lets').length === 2)); const off = turn(w, false); await until(() => kept(w).closed_at !== null, 1_000);
      const r = await planner.say(w); assert.deepEqual([r.status, r.json.code, calls(w, '/prompt').length], [409, 'session_say_shut', 0], r.text);
      go(); const got = await Promise.all([on, off]); assert.deepEqual([got[1].json.lets, w.opened, typeof kept(w).closed_at, (await planner.say(w)).json.code, calls(w, '/prompt').length], [null, [], 'number', 'session_say_shut', 0], got.map((x) => x.text).join());
    } finally { go(); }
  });

  await check('后来给这台开通了「亲手办的几样」：以前开着的照旧用原来那一份，新开的用新的那一份', async () => {
    const w = await opened(); await pair(srv, '/api/node-sessions/pair', 'hands');
    const old = await planner.say(w), fresh = await opened(), r = await planner.say(fresh);
    assert.deepEqual([old.status, calls(w, '/prompt')[0].by, r.status, calls(fresh, '/lets')[0].by, calls(fresh, '/prompt')[0].by, kept(fresh).grant_use], [200, 1, 200, 2, 2, 'hands'], old.text + r.text);
    assert.deepEqual([(await turn(w, false)).json.lets, calls(w, '/lets').at(-1).by, w.opened], [null, 1, []]);
  });

  await check('那台自己的页面上开的、别的授权开的，不算这边开着；智能体的清单上只少一个「说不了」，看不出谁开的、凭什么开的', async () => {
    const w = await opened(), there = win({ opened: [{ id: 'mcp:' + NAMED, name: '合成策划', at: 1 }] }), other = win({ opened: [{ id: 'mcp:' + NAMED, name: '合成策划', at: 1, by: 'delegate-9' }] });
    assert.deepEqual([(await line(there)).lets, (await line(other)).lets, (await planner.say(there)).json.code, (await planner.say(other)).json.code], [undefined, undefined, 'session_say_shut', 'session_say_shut']);
    const taken = await opened(); taken.opened[0].by = 'delegate-9'; assert.deepEqual([(await line(taken)).lets, (await planner.say(taken)).json.code, taken.typed, taken.queue], [undefined, 'session_say_shut', [], []], '他开过、后来被别的授权重新开了的');
    const his_ = await line(w); assert.deepEqual([Object.keys(his_.lets).sort(), 'opened' in his_], [['at', 'on'], false]);
    const seen = async (a) => (await a.tool('session_list', { node: 'peer_01' })).json.nodes[0].sessions, of = (list, x) => list.find((s) => s.id === x.id), [mine, theirs] = [await seen(planner), await seen(helper)];
    assert.deepEqual([of(mine, w).say, of(mine, there).say, of(theirs, w).say], [undefined, false, false]);
    assert.doesNotMatch(JSON.stringify([mine, theirs]), /opened|"lets"|delegate-/);
  });

  await check('节点自己的 DSH 会话和原来一样：智能体用自己的名字说，走的是席位那一份', async () => {
    const from = node.requests.length, r = await helper.tool('session_say', { node: 'peer_01', session: DSH, text: WORDS }), [sent] = node.requests.slice(from).filter((x) => x.path === P + '/prompt');
    assert.deepEqual([r.status, sent.by, sent.body.speaker?.kind ?? null], [200, 0, null], r.text);
  });

  await check('记账只写谁、哪台、哪个会话、做了什么，不写说的话', async () => {
    const lines = srv.log.split('\n').filter((l) => l.includes('"source":"node-sessions"')).map((l) => JSON.parse(l.slice(l.indexOf('{'))));
    assert.ok(lines.some((l) => l.action === 'lets-on' && l.by === 'user:root-admin' && l.own === true) && lines.some((l) => l.action === 'lets-off') && lines.some((l) => l.by === 'mcp:' + NAMED && l.status === 200), JSON.stringify(lines.slice(-4)));
    assert.doesNotMatch(srv.log, /合成的一句|合成的又一句|合成的第二句/);
  });

  await check('部署方换了指定的那一个：原来开着的不算，要属主再开一次；原来那个说过、还排着的，新的这个撤不回，节点收不到请求', async () => {
    const w = await opened({ busy: true }), said = (await planner.say(w)).json.id; await restart({ WM_SESSION_SPEAKER: OTHER });
    const before = (await helper.say(w)).json.code; assert.equal((await turn(w, true)).json.lets?.on, true);
    const back = await helper.tool('session_say', { node: 'peer_01', session: w.id, recall: said });
    assert.deepEqual([before, back.status, back.json.code, calls(w, '/recall').length, w.queue.map((x) => x.said), ledger(w).map((x) => [x.id, x.result]), (await planner.say(w)).json.code], ['session_say_shut', 404, 'session_say_unknown_id', 0, [said], [[said, 'queued']], 'session_say_mute'], back.text);
  });

  await check('部署方没写 WM_SESSION_SPEAKER：整个没有这个开关，以前开着的也不算，说不进去，和从来没有时一样', async () => {
    const w = await opened(); await restart({}); const from = node.requests.filter((r) => r.path === P + '/lets').length, list = (await srv.call('GET', LIST, { viewer: SESSIONS.admin })).json, r = await planner.say(w);
    assert.deepEqual([list.lets, list.sessions.find((s) => s.id === w.id).lets, (await turn(win(), true)).json.code, r.status, r.json.code, calls(w, '/prompt').length, node.requests.filter((x) => x.path === P + '/lets').length - from], [undefined, undefined, 'session_lets_none', 409, 'session_say_mute', 0, 0], r.text);
  });
} finally { await close(); node.server.close(); }
console.log(`session-lets-test: ${count} 过 / 0 败`);
