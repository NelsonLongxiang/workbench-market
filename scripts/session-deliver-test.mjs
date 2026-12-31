#!/usr/bin/env node
// ci-suite: identity
/**
 * 排着的话，会话空下来了由市场送进去（services/session-deliver.ts）：隔离实例、真数据库、假节点。
 *
 * 送的是属主亲手发过的话，用的是他发那一句时的授权，所以逐条试「怎么让它送错、多送、替别人送」：
 * - 绑死会话、那一句的编号、他当时发话的那个浏览器，换一样都不送；请求里夹带的字不送，只送记着的原文；
 * - 一句只送成一次：两个页面同时来问、服务断在任何一步、没收到答复，都不会送第二遍；拿不准的停在那里，不再送；
 * - 隔了半天的、撤过的、停过那一轮的、带图的不自动送，他点了「还要」才送；在窗口里亲手又说过一遍的收掉；
 * - 又忙起来的放回去照旧排着；窗口不收字的放回去；都不成的还留着给他看，撤得回来；那台整个不收字的、自己说得出卡在哪的，不去撤；
 * - 没登录的、管理口令、命令行、同事、另一位属主、智能体、别的网站，一概 401／403，节点收不到请求；
 * - 账上写明是自动的，原话和浏览器编号不进账、不进日志。
 * 连带：空着的窗口，说的话当场打进去，页面还是旧的（写着 queue）也一样；前面还排着他的话，就排在后面。
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const P = '/__dsh_a2a/user/session', HOUR = 3_600_000, WORDS = '合成原话：把这一批点检表补齐';
const windows = new Map(), lists = [];
/** 一个开着的窗口，照 0.8.45 的样子答：排着的要等它的输入框里没有字，灰字也当有字；同一个编号只办一次，没按键的不算办过 */
function win(more = {}) {
  const id = `${more.harness ?? 'claude-code'}:${randomUUID()}`;
  const w = { id, now: { state: 'idle' }, queue: [], typed: [], events: [], done: new Map(), gone: new Set(), script: {}, before: {}, can: ['read', 'say', 'steer', 'queue', 'stop', 'recall'], ...more };
  windows.set(id, w);
  return w;
}
const refuse = (status, code, more) => [status, { ok: false, code, error: '合成', ...more }];
/** 先做安排好的一件事，再看这一次要不要照写好的答 */
const turn = async (w, what) => { await w.before[what]?.(); return w.script[what]?.shift(); };
const voiced = ({ body, by }) => (by !== 1 || body.speaker?.kind !== 'owner' ? refuse(403, 'owner-voice-required') : !/^[\w-]{32,64}$/.test(body.browser?.id ?? '') || !body.browser?.name ? refuse(400, 'browser') : null);
const say = (text, { time = Date.now(), speaker } = {}) => ({ type: 'user/message', time, data: { source: { kind: 'user', ...(speaker ? { speaker } : {}) }, content: [{ type: 'text', text }] } });

const node = fakeDshNode('one', [['session.list', 'session.read', 'session.prompt', 'session.stop'], ['session.owner-voice']], {
  [P + 's']: async () => lists.shift() ?? [200, { ok: true, count: windows.size, truncated: false, machine: { id: 'node-one', name: '合成节点' }, sessions: [...windows.values()].filter((w) => !w.unlisted).map((w) => ({
    id: w.id, name: '合成窗口', harness: w.id.split(':')[0], machine: { id: 'm-1', name: '合成办公室电脑', seenAt: new Date().toISOString() }, state: w.now.state, ...(w.now.why ? { why: w.now.why } : {}), ...(w.mute ? { mute: w.mute } : {}), can: w.can, queued: w.queue.filter((x) => !x.lost).length, mtimeMs: Date.now() })) }],
  [P]: async ({ query }) => {
    const w = windows.get(query.id), told = await turn(w, 'read');
    return told ?? [200, { ok: true, id: w.id, format: 'events', events: w.events.map((e, seq) => ({ ...e, seq })).slice(-Number(query.limit)), now: w.now, ...(w.old ? {} : { queued: w.queue.map(({ said, at, lost }) => ({ said, at, ...(lost ? { lost } : w.stuck ? { why: w.stuck } : {}) })) }) }];
  },
  [P + '/prompt']: async (req) => {
    const { body } = req, w = windows.get(body.id), no = voiced(req) ?? await turn(w, 'say');
    const was = w.done.get(body.request_id);
    // 按过键、答复丢了的：打进去了，只是没人知道
    if (no && no !== 'lost' && no !== 'silent') return no;
    if (was) return no ? refuse(504, 'machine-silent') : was.text === body.text ? [200, { ...was.told, replayed: true }] : refuse(409, 'request-id-conflict');
    if (no === 'silent') return refuse(504, 'machine-silent');
    const steer = body.mode === 'steer', told = { ok: true, id: w.id, speaker: body.speaker, delivered: steer ? 'steered' : 'queued', ...(steer ? {} : { until: 'turn' }), request_id: body.request_id };
    if (steer) { w.typed.push(body.text); w.now = { state: 'working' }; w.events.push(say(body.text, { speaker: body.speaker })); }
    else w.queue.push({ said: body.request_id, at: Date.now(), text: body.text });
    w.done.set(body.request_id, { text: body.text, told });
    return no === 'lost' ? refuse(504, 'machine-silent') : [200, told];
  },
  [P + '/recall']: async (req) => {
    const { body } = req, w = windows.get(body.id), no = voiced(req) ?? await turn(w, 'recall');
    if (no && no !== 'lost' && no !== 'silent') return no;
    if (no === 'silent') return refuse(504, 'machine-silent');
    const n = w.queue.findIndex((x) => x.said === body.said), told = w.gone.has(body.said) ? { recalled: true, replayed: true } : n < 0 ? { recalled: false, why: w.read?.has(body.said) ? 'read' : 'gone' } : { recalled: true };
    if (n >= 0) { w.queue.splice(n, 1); w.gone.add(body.said); }
    return no === 'lost' ? refuse(504, 'machine-silent') : [200, { ok: true, id: w.id, ...told }];
  },
  [P + '/stop']: async ({ body }) => { windows.get(body.id).now = { state: 'idle' }; return [200, { ok: true, id: body.id, stopped: true }]; },
});

node.version = '0.8.45';

let count = 0;
async function check(name, fn) {
  try { await fn(); } catch (err) { if (err instanceof assert.AssertionError) console.log('  ✗ ' + name); throw err; }
  count++;
  console.log('  ✓ ' + name);
}
const { start, close } = nodeMarket('session-deliver-test', () => [['peer_01', 'http://127.0.0.1:' + node.server.address().port, 'active', node]]);
const URL_ = '/api/node-sessions/messages';

try {
  node.server.listen(0, '127.0.0.1'); await once(node.server, 'listening');
  const srv = await startWithEnvironmentRetry((i) => start('deliver-' + i, 'on', {}));
  for (const [path, use] of [['/api/teams/seat-session/pair', null], ['/api/node-sessions/pair', 'voice']]) {
    const asked = await srv.call('POST', path, { viewer: SESSIONS.admin, body: use ? { use, action: 'start', node: 'peer_01' } : { action: 'start', peer_id: 'peer_01' } });
    assert.equal((await srv.call('POST', path, { viewer: SESSIONS.admin, body: { ...(use ? { use } : {}), action: 'poll', handle: asked.json.handle } })).json.state, 'approved');
  }

  /** 一个浏览器：第一次发话时市场给它一个编号，后面都带着 */
  const browser = (viewer = SESSIONS.admin) => {
    let kept = '';
    const go = async (method, path, body, headers = {}) => {
      const r = await srv.call(method, path, { body, headers: { cookie: ['session_id=' + viewer, kept].filter(Boolean).join('; '), ...headers } });
      kept = r.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('wm_browser=')) ?? kept;
      return r;
    };
    return { go, get key() { return kept.slice('wm_browser='.length); } };
  };
  const his = browser(), other = browser();
  /** 他亲手说一句；他的页面照会话此刻的样子选送法 */
  const speak = async (w, text = WORDS, { from = his, action = 'queue', ...more } = {}) => {
    const said = 'say-' + randomUUID();
    const r = await from.go('POST', URL_, { node: 'peer_01', session: w.id, action, text, request_id: said, own: true, ...more });
    assert.equal(r.status, 200, r.text);
    return said;
  };
  /** 忙着的时候说一句，排着；然后它做完了 */
  const waiting = async (more, text) => { const w = win({ now: { state: 'working' }, ...more }), said = await speak(w, text); w.now = { state: 'idle' }; return [w, said]; };
  const push = (w, said, { from = his, headers, ...more } = {}) => from.go('POST', URL_, { node: 'peer_01', session: w.id, action: 'deliver', said, request_id: 'go-' + randomUUID(), ...more }, headers);
  const put = async (...args) => { const r = await push(...args); assert.equal(r.status, 200, r.text); return r.json; };
  const calls = (w, what) => node.requests.filter((r) => r.path === P + what && (r.body?.id ?? r.query.id) === w.id);
  /** 真去打过的：几次、用的几个编号 */
  const tries = (w) => { const sent = calls(w, '/prompt').filter((r) => r.body.mode === 'steer'); return [sent.length, new Set(sent.map((r) => r.body.request_id)).size]; };
  const held = async (w, from = his) => (await from.go('GET', '/api/node-sessions/held')).json.held?.find((x) => x.session === w.id)?.said;
  const seen = async (w, from = his) => (await from.go('GET', `${URL_}?node=peer_01&session=${encodeURIComponent(w.id)}&steps=none`)).json.queued;
  const row = (said) => srv.db.prepare('SELECT * FROM session_owner_says WHERE request_id = ?').get(said);
  const set = (said, what) => { for (const [k, v] of Object.entries(what)) srv.db.prepare(`UPDATE session_owner_says SET ${k} = ? WHERE request_id = ?`).run(v, said); };

  await check('它忙的时候说的，空下来了：先撤回、核它还空着，再当场打进去，只送一次，原文一字不差', async () => {
    const [w, said] = await waiting({}, WORDS + '\n第二行  两个空格');
    assert.deepEqual(await held(w), [said]);
    const got = await put(w, said), at = node.requests.filter((r) => (r.body?.id ?? r.query.id) === w.id).map((r) => r.path.slice(P.length) || 'read');
    assert.deepEqual([got.put, w.typed, w.queue.length], ['in', [WORDS + '\n第二行  两个空格'], 0]);
    assert.deepEqual(at.slice(-4), ['read', '/recall', 'read', '/prompt'], '先看、撤回、再看、才打');
    assert.deepEqual([await held(w), await seen(w), row(said).text, row(got.as).text], [undefined, [], '', ''], '送完不再列着，原文不留');
    assert.deepEqual([(await put(w, said)).put, w.typed.length], ['in', 1], '再来问一遍，只说送过了');
  });

  await check('没登录、管理口令、命令行、同事、智能体、别的网站、不是从页面来的：401／403，节点一个请求都收不到', async () => {
    const [w, said] = await waiting(), body = { node: 'peer_01', session: w.id, action: 'deliver', said, request_id: 'go-x' };
    const agent = (await srv.call('POST', '/api/mcp/sessions', { headers: { ...LOCAL, 'x-admin-token': ADMIN }, body: { name: 'synthetic-agent-deliver', responsibility: 'system' } })).json;
    assert.equal((await srv.call('PUT', `/api/mcp/sessions/${agent.id}/grants`, { viewer: SESSIONS.admin, body: { grants: ['session_list', 'session_read', 'session_say'] } })).status, 200);
    const from = node.requests.length, status = async (opts) => (await srv.call('POST', URL_, { body, ...opts })).status;
    assert.deepEqual([await status({}), await status({ headers: { 'x-admin-token': ADMIN } }), (await srv.cli('POST', URL_, body)).status, await status({ viewer: SESSIONS.alpha }), await status({ headers: { authorization: 'Bearer ' + agent.token } }),
      await status({ viewer: SESSIONS.admin, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }), await status({ viewer: SESSIONS.admin, headers: { origin: null } })], [403, 401, 401, 403, 403, 403, 403]);
    // 还排着哪几句，也只有他本人问得到
    const ask = async (opts) => (await srv.call('GET', '/api/node-sessions/held', opts)).status;
    assert.deepEqual([await ask({}), await ask({ headers: { 'x-admin-token': ADMIN } }), (await srv.cli('GET', '/api/node-sessions/held')).status, await ask({ viewer: SESSIONS.alpha }), await ask({ headers: { authorization: 'Bearer ' + agent.token } }), await ask({ viewer: SESSIONS.admin, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } })], [401, 401, 401, 403, 401, 403]);
    assert.deepEqual([node.requests.length - from, w.typed], [0, []]);
    // 智能体看得到会话，看不到他排着哪几句、送到哪了
    for (const [tool, args] of [['session_list', {}], ['session_read', { node: 'peer_01', session: w.id }]]) {
      const told = await srv.call('POST', '/api/mcp-rest/tools/' + tool, { headers: { authorization: 'Bearer ' + agent.token }, body: args });
      assert.deepEqual([told.status, /"held"|"kept"|"going"/.test(told.text), told.text.includes(said)], [200, false, false], tool);
    }
  });

  await check('另一位属主送不了他的话：403，节点收不到请求', async () => {
    const [w, said] = await waiting(), undo = await srv.makeOwner('user:beta'), beta = browser(SESSIONS.beta);
    const from = node.requests.length, r = await push(w, said, { from: beta, own: true }), asked = await beta.go('GET', '/api/node-sessions/held');
    assert.deepEqual([r.status, r.json.code, asked.status, asked.json.held, node.requests.length - from, w.typed], [403, 'session_deliver_not_yours', 200, [], 0, []]);
    await undo();
  });

  await check('换了会话、编号、节点都不送；请求里夹带的字不送，只送记着的原文', async () => {
    const [w, said] = await waiting(), w2 = win(), from = node.requests.length;
    const [a, b, c] = [await push(w2, said), await push(w, 'say-' + randomUUID()), await his.go('POST', URL_, { node: 'peer_02', session: w.id, action: 'deliver', said, request_id: 'go-n' })];
    assert.deepEqual([a.status, b.status, c.status >= 400, node.requests.length - from], [403, 403, true, 0]);
    assert.equal((await put(w, said, { text: '夹带的一句', own: undefined })).put, 'in');
    assert.deepEqual([w.typed, w2.typed], [[WORDS], []]);
  });

  await check('换一个浏览器来问、浏览器没有编号：不送，写明认不出；他在这个浏览器里点了「还要」才送', async () => {
    const [w, said] = await waiting();
    await speak(win(), '另一个浏览器先说过话', { from: other });
    assert.deepEqual([await held(w, other), await held(w, browser())], [undefined, undefined]);
    for (const from of [other, browser()]) { const got = await put(w, said, { from }); assert.deepEqual([got.put, got.why], ['kept', 'browser']); }
    assert.deepEqual([(await seen(w, other))[0]?.kept, (await seen(w))[0]?.kept, calls(w, '/recall').length, w.typed], ['browser', undefined, 0, []]);
    assert.deepEqual([(await put(w, said, { from: other, own: true })).put, w.typed], ['in', [WORDS]]);
  });

  await check('两个页面同时来问，只送一遍', async () => {
    const [w, said] = await waiting(), got = await Promise.all([1, 2, 3, 4].map(() => put(w, said)));
    assert.deepEqual([got.filter((x) => x.put === 'in' && x.as).length >= 1, w.typed, tries(w)], [true, [WORDS], [1, 1]]);
    assert.ok(got.every((x) => x.put === 'in' || (x.put === 'kept' && x.why === 'busy')), JSON.stringify(got));
  });

  await check('服务断在撤回那一步：下一趟接着，用同一个编号再问；断在手上那一步：不再撤，直接核空着再打', async () => {
    const [w, said] = await waiting();
    set(said, { carry: 'taking', carry_at: Date.now() });
    assert.deepEqual([(await put(w, said)).why, calls(w, '/recall').length], ['busy', 0], '刚开始的不抢');
    // 那台已经撤掉了，答复没来得及记
    w.queue.length = 0; w.gone.add(said); set(said, { carry_at: Date.now() - 10 * 60_000 });
    assert.deepEqual([(await put(w, said)).put, w.typed, calls(w, '/recall').length], ['in', [WORDS], 1]);
    const [v, next] = await waiting();
    v.queue.length = 0; v.gone.add(next); set(next, { carry: 'taken', carry_at: Date.now() - 10 * 60_000 });
    assert.deepEqual([(await put(v, next)).put, v.typed, calls(v, '/recall').length], ['in', [WORDS], 0]);
  });

  await check('服务断在正打进去那一步：说不准进没进去，停在那里写明，再问多少遍都不再打；他点「还要」也不打', async () => {
    const [w, said] = await waiting();
    w.queue.length = 0; w.gone.add(said); set(said, { carry: 'sending', carry_at: Date.now() - 10 * 60_000, carry_as: 'say-half-way' });
    assert.deepEqual([(await put(w, said)).put, (await put(w, said, { own: true })).put, w.typed, tries(w)], ['unsure', 'unsure', [], [0, 0]]);
    const shown = (await seen(w)).find((x) => x.said === said);
    assert.deepEqual([shown.lost, shown.text, shown.mine], ['unsure', WORDS, true]);
    // 他看过了，不要了：市场自己收掉，不去问那台
    const r = await his.go('POST', URL_, { node: 'peer_01', session: w.id, action: 'recall', said, request_id: 'rc-1', own: true });
    assert.deepEqual([r.json.recalled, calls(w, '/recall').length, await seen(w), row(said).text], [true, 0, [], '']);
  });

  await check('自己这边记账出了岔子：停在真走到的那一步，下一趟马上接着，不用等三分钟；已经打了的说不准，不再打', async () => {
    const broken = async (to) => {
      const [w, said] = await waiting();
      srv.db.exec(`CREATE TRIGGER synthetic_break BEFORE UPDATE OF carry ON session_owner_says WHEN NEW.request_id = '${said}' AND NEW.carry = '${to}' BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
      try { assert.equal((await push(w, said)).status, 500, to); } finally { srv.db.exec('DROP TRIGGER synthetic_break'); }
      return [w, said, [row(said).carry, row(said).carry_at, calls(w, '/recall').length, w.typed.length]];
    };
    for (const [to, left] of [['taking', [null, 0, 0, 0]], ['taken', ['taking', 0, 1, 0]], ['sending', ['taken', 0, 1, 0]]]) {
      const [w, said, now] = await broken(to);
      assert.deepEqual([now, (await put(w, said)).put, w.typed], [left, 'in', [WORDS]], to);
    }
    const [w, said, now] = await broken('in');
    assert.deepEqual([now[0], now[3], (await put(w, said)).put, w.typed], ['unsure', 1, 'unsure', [WORDS]]);
  });

  await check('撤回没收到答复：同一个编号再问一次，还没有就不送；下一趟再问，那台认得出是同一次', async () => {
    const [w, said] = await waiting({ script: { recall: ['lost', 'silent'] } });
    assert.deepEqual([(await put(w, said)).why, w.typed, w.queue.length], ['silent', [], 0]);
    assert.deepEqual([(await seen(w)).find((x) => x.said === said)?.going, (await seen(w)).find((x) => x.said === said)?.text], [true, WORDS], '话不会不见');
    assert.deepEqual([(await put(w, said)).put, w.typed, new Set(calls(w, '/recall').map((r) => r.body.request_id)).size], ['in', [WORDS], 1]);
  });

  await check('打进去没收到答复：同一个编号再问一次就有准信；还没有就停在说不准，以后都不再打', async () => {
    const [w, said] = await waiting({ script: { say: ['', 'lost'] } });
    // 第一句是他自己说的那一次，写着空串照常办
    assert.deepEqual([(await put(w, said)).put, w.typed, tries(w)], ['in', [WORDS], [2, 1]]);
    const [v, next] = await waiting({ script: { say: ['', 'silent', 'silent'] } });
    assert.deepEqual([(await put(v, next)).put, tries(v)], ['unsure', [2, 1]]);
    for (let i = 0; i < 3; i++) assert.equal((await put(v, next, i === 2 ? { own: true } : {})).put, 'unsure');
    assert.deepEqual([tries(v), v.typed, await held(v)], [[2, 1], [], undefined]);
  });

  await check('说不准的那一句，后来在记录里看到了：不再摆着', async () => {
    const [w, said] = await waiting({ script: { say: ['', 'lost', 'silent'] } });
    assert.deepEqual([(await put(w, said)).put, w.typed], ['unsure', [WORDS]]);
    assert.deepEqual([await seen(w), row(said).text, row(said).carry], [[], '', 'in']);
  });

  await check('说过半天的不自动送，写明隔太久；他点了「还要」就送', async () => {
    const [w, said] = await waiting();
    set(said, { created_at: Date.now() - 13 * HOUR });
    assert.deepEqual([await held(w), (await put(w, said)).why, (await seen(w))[0]?.kept, calls(w, '/recall').length], [undefined, 'old', 'old', 0]);
    assert.deepEqual([(await put(w, said, { own: true })).put, w.typed], ['in', [WORDS]]);
    const [v, next] = await waiting();
    set(next, { created_at: Date.now() - 11 * HOUR });
    assert.deepEqual([await held(v), (await put(v, next)).put], [[next], 'in'], '半天以内的照送');
  });

  await check('他撤过的不自动送：撤成的收掉，没收到答复的也算撤过', async () => {
    const recall = (w, said) => his.go('POST', URL_, { node: 'peer_01', session: w.id, action: 'recall', said, request_id: 'rc-' + randomUUID(), own: true });
    const [w, said] = await waiting();
    assert.equal((await recall(w, said)).json.recalled, true);
    assert.deepEqual([(await put(w, said)).why, w.typed], ['recalled', []]);
    const [v, next] = await waiting({ script: { recall: ['silent'] } });
    assert.equal((await recall(v, next)).status, 504);
    assert.deepEqual([await held(v), (await put(v, next)).why, (await seen(v))[0]?.kept, v.typed], [undefined, 'recalled', 'recalled', []]);
    assert.deepEqual([(await put(v, next, { own: true })).put, v.typed], ['in', [WORDS]], '反悔了，点「还要」照送');
  });

  await check('送到一半他点了撤回：撤到手上的不打了，收掉；正打着的说来不及了', async () => {
    const [w, said] = await waiting();
    let asked;
    // 撤回来了，正要再看一眼的时候
    w.before.recall = () => { w.before.read = async () => { w.before = {}; asked = await his.go('POST', URL_, { node: 'peer_01', session: w.id, action: 'recall', said, request_id: 'rc-mid', own: true }); }; };
    const got = await put(w, said);
    assert.deepEqual([got.put, got.why, asked.json.recalled, w.typed, tries(w), await seen(w)], ['kept', 'recalled', true, [], [0, 0], []]);
    const [v, next] = await waiting();
    v.before.recall = () => { v.before = { say: async () => { v.before = {}; asked = await his.go('POST', URL_, { node: 'peer_01', session: v.id, action: 'recall', said: next, request_id: 'rc-late', own: true }); } }; };
    assert.deepEqual([(await put(v, next)).put, asked.json.recalled, asked.json.why, v.typed], ['in', false, 'read', [WORDS]]);
  });

  await check('那台自己说得出卡在哪的（0.8.49 起）：留在它那里，不去撤，为什么写在那一句上；好了，下一趟就送。它只是说在忙的，空下来照旧送', async () => {
    for (const why of ['draft', 'dialog', 'closed', 'off', 'access']) {
      const [w, said] = await waiting({ stuck: why }), got = await put(w, said);
      assert.deepEqual([got.put, got.why, got.no, calls(w, '/recall').length, tries(w), w.queue.map((x) => x.said)], ['kept', 'refused', why, 0, [0, 0], [said]], why);
      assert.deepEqual([(await seen(w)).map((x) => [x.said, x.text, x.why, x.kept]), await held(w), (await put(w, said, { own: true })).no], [[[said, WORDS, why, undefined]], [said], why], '他点「还要」也一样：打不进去');
      w.stuck = undefined;
      assert.deepEqual([(await put(w, said)).put, w.typed], ['in', [WORDS]]);
    }
    const [w, said] = await waiting({ stuck: 'busy' });
    assert.deepEqual([(await put(w, said)).put, w.typed], ['in', [WORDS]]);
  });

  await check('为什么没进去，那台此刻说了的照它的；没说的，照上一回那个窗口怎么答的', async () => {
    const [w, said] = await waiting({ script: { say: ['', refuse(409, 'window', { why: 'draft' })] } }), got = await put(w, said), why = async () => (await seen(w)).map((x) => [x.said, x.why]);
    assert.deepEqual([got.put, await why()], ['back', [[got.as, 'draft']]]);
    for (const now of ['dialog', 'busy']) { w.stuck = now; assert.deepEqual(await why(), [[got.as, now]]); }
    w.stuck = undefined; assert.deepEqual(await why(), [[got.as, 'draft']]);
  });

  await check('他停过那一轮：在页面上停的、在窗口里打断的，那以前排着的都不自动送', async () => {
    const w = win({ now: { state: 'working' } }), said = await speak(w);
    assert.equal((await his.go('POST', URL_, { node: 'peer_01', session: w.id, action: 'stop', request_id: 'stop-1' })).status, 200);
    assert.deepEqual([await held(w), (await put(w, said)).why, (await seen(w))[0]?.kept, w.typed], [undefined, 'stopped', 'stopped', []]);
    assert.deepEqual([(await put(w, said, { own: true })).put, w.typed], ['in', [WORDS]]);
    const [v, next] = await waiting();
    v.events.push(say('[Request interrupted by user]', { time: Date.now() + 5 }));
    assert.deepEqual([(await put(v, next)).why, calls(v, '/recall').length, await held(v), v.typed], ['stopped', 0, undefined, []]);
    const [u, last] = await waiting({ events: [say('[Request interrupted by user]', { time: Date.now() - HOUR })] });
    assert.equal((await put(u, last)).put, 'in', '早先打断过的不算');
  });

  await check('他在那个窗口里亲手又说过一遍：收掉不送，写明；以前说过的、市场送过去的同一句不算', async () => {
    const [w, said] = await waiting();
    w.events.push(say(' ' + WORDS + '\n', { time: Date.now() + 5 }));
    assert.deepEqual([(await put(w, said)).put, w.typed, w.queue.length, (await seen(w)).map((x) => [x.lost, x.text])], ['twice', [], 0, [['twice', WORDS]]]);
    const [v, next] = await waiting({ events: [say('继续', { time: Date.now() - HOUR })] }, '继续');
    v.events.push(say('继续', { time: Date.now() + 5, speaker: { kind: 'owner', id: 'user:admin', name: '合成属主' } }), say('继续做完', { time: Date.now() + 6 }));
    assert.deepEqual([(await put(v, next)).put, v.typed], ['in', ['继续']]);
    // 卡着的时候他自己在那边说了：也收掉，不然那边一好，同一句又进去一遍
    const [u, last] = await waiting({ stuck: 'draft' });
    u.events.push(say(WORDS, { time: Date.now() + 5 }));
    assert.deepEqual([(await put(u, last)).put, u.typed, u.queue.length], ['twice', [], 0]);
  });

  await check('撤回来以后它又忙起来了：放回去照旧排着，不插进手上这一轮；下次空下来接着送，先后和原来的时刻不变', async () => {
    const [w, said] = await waiting(), at = row(said).created_at;
    w.before.recall = () => { w.now = { state: 'working' }; w.before = {}; };
    const got = await put(w, said);
    assert.deepEqual([got.put, w.typed, tries(w), w.queue.map((x) => [x.said, x.text])], ['back', [], [0, 0], [[got.as, WORDS]]]);
    assert.deepEqual([(await put(w, got.as)).why, (await seen(w)).map((x) => [x.said, x.text, x.mine]), await held(w)], ['working', [[got.as, WORDS, true]], [got.as]]);
    const later = await speak(w, '后说的一句');
    w.now = { state: 'idle' };
    assert.deepEqual([row(got.as).said_at, await held(w)], [at, [got.as, later]]);
    assert.deepEqual([(await put(w, got.as)).put, w.typed], ['in', [WORDS]]);
  });

  await check('他先说的先送；自己送不了的不挡后面的', async () => {
    const w = win({ now: { state: 'working' } }), a = await speak(w, '第一句'), b = await speak(w, '第二句');
    w.now = { state: 'idle' };
    const got = await put(w, b);
    assert.deepEqual([got.put, got.why, got.first, w.typed], ['kept', 'behind', a, []]);
    set(a, { created_at: Date.now() - 13 * HOUR });
    assert.deepEqual([(await put(w, b)).put, w.typed], ['in', ['第二句']]);
  });

  await check('窗口这会儿不收字：放回去让那台等；放也放不回去的，还留着给他看，下一趟再送，也撤得掉', async () => {
    const [w, said] = await waiting({ script: { say: ['', refuse(409, 'window', { why: 'draft' })] } }), got = await put(w, said);
    assert.deepEqual([got.put, got.why, w.queue.map((x) => x.text), w.typed], ['back', 'draft', [WORDS], []]);
    // 刚说过不收字的，别的页面来问先不去碰那台；为什么写在那一句上。过一会儿再试，他点了「还要」当时就试
    const asked = calls(w, '').length + calls(w, '/recall').length, soon = await put(w, got.as);
    assert.deepEqual([soon.why, soon.no, calls(w, '').length + calls(w, '/recall').length - asked, (await seen(w)).map((x) => [x.said, x.why, x.kept])], ['refused', 'draft', 0, [[got.as, 'draft', undefined]]]);
    w.script.say = [refuse(409, 'window', { why: 'draft' })];
    const third = await put(w, got.as, { own: true });
    assert.deepEqual([third.put, third.why, w.queue.length], ['back', 'draft', 1]);
    set(third.as, { created_at: Date.now() - 60_000 });
    assert.deepEqual([(await put(w, third.as)).put, w.typed], ['in', [WORDS]]);
    const shut = () => [refuse(409, 'window', { why: 'draft' }), refuse(409, 'queue-full')];
    const [v, next] = await waiting({ script: { say: ['', ...shut(), ...shut()] } }), no = await put(v, next);
    assert.deepEqual([no.put, no.why, no.no, v.typed, v.queue.length], ['kept', 'refused', 'queue-full', [], 0]);
    assert.deepEqual((await seen(v)).map((x) => [x.said, x.text, x.going, x.why]), [[next, WORDS, true, 'queue-full']]);
    assert.deepEqual([await held(v), (await put(v, next)).why, calls(v, '/recall').length], [[next], 'refused', 1]);
    const r = await his.go('POST', URL_, { node: 'peer_01', session: v.id, action: 'recall', said: next, request_id: 'rc-kept', own: true });
    assert.deepEqual([r.json.recalled, calls(v, '/recall').length, await seen(v), (await put(v, next)).why], [true, 1, [], 'recalled']);
  });

  await check('那台停了「替你打字」、清单上没有它、清单问不到：不去撤，那一句还好好排在那台；他点「还要」也一样。又收字了照送', async () => {
    const [w, said] = await waiting(), can = w.can, still = async (more) => [(await put(w, said, more)).why, calls(w, '/recall').length, w.queue.map((x) => x.said), (await seen(w)).map((x) => [x.said, x.going, x.why]), row(said).carry];
    const untouched = (why) => [why, 0, [said], [[said, undefined, undefined]], null];
    Object.assign(w, { can: ['read', 'files'], mute: 'off' });
    assert.deepEqual([await still(), await still({ own: true })], [untouched('mute'), untouched('mute')]);
    Object.assign(w, { can, mute: undefined, unlisted: true });
    assert.deepEqual(await still(), untouched('silent'));
    w.unlisted = false; lists.push(refuse(503, 'node-busy'));
    assert.deepEqual(await still(), untouched('silent'));
    assert.deepEqual([(await put(w, said)).put, w.typed], ['in', [WORDS]]);
  });

  await check('忙着、弹着框、窗口关了、额度用完、说不清：不撤也不送；那台没有这一句了：说送完了；那台说没送成的不碰', async () => {
    for (const [now, why] of [[{ state: 'working' }, 'working'], [{ state: 'stopped', why: 'dialog' }, 'dialog'], [{ state: 'stopped', why: 'exited' }, 'exited'], [{ state: 'stopped', why: 'limit' }, 'limit'], [{ state: 'lost' }, 'silent'], [{}, 'silent']]) {
      const [w, said] = await waiting();
      w.now = now;
      assert.deepEqual([(await put(w, said)).why, calls(w, '/recall').length, w.typed], [why, 0, []], JSON.stringify(now));
    }
    const [w, said] = await waiting({}), [v, next] = await waiting({}), [u, last] = await waiting({}), [t, erred] = await waiting({});
    w.queue.length = 0; v.queue[0].lost = 'draft'; u.script.read = [refuse(503, 'node-busy')]; t.now = { state: 'stopped', why: 'error' };
    assert.equal((await put(w, said)).why, 'silent', '刚说的，可能还在路上');
    set(said, { created_at: Date.now() - 2 * 60_000 });
    assert.deepEqual([(await put(w, said)).put, row(said).text, (await put(v, next)).why, (await put(u, last)).why, (await put(t, erred)).put], ['gone', WORDS, 'lost', 'silent', 'in']);
    assert.deepEqual([w.typed, v.typed, calls(v, '/recall').length, u.typed, t.typed], [[], [], 0, [], [WORDS]]);
    set(said, { created_at: Date.now() - 6 * 60_000 });
    assert.deepEqual([(await put(w, said)).put, row(said).text, await held(w)], ['gone', '', undefined], '它早就自己打进去了：原话不再留，也不再来问');
  });

  await check('那台没提排着哪几句：撤得回来的，就是一句都没排着，当它自己打进去了，不一直来问；连版本都说不清的不去撤，说撤不回来', async () => {
    const [w, said] = await waiting({ old: true });
    assert.deepEqual([(await put(w, said)).why, (await held(w))?.length], ['silent', 1], '刚说的，可能还在路上');
    set(said, { created_at: Date.now() - 6 * 60_000 });
    assert.deepEqual([(await put(w, said)).put, row(said).text, await held(w)], ['gone', '', undefined]);
    const known = node.version; node.version = '合成';
    try {
      const [v, next] = await waiting({ old: true, unlisted: true });
      set(next, { created_at: Date.now() - 6 * 60_000 });
      assert.deepEqual([(await put(v, next)).why, row(next).text, row(next).carry, await held(v)], ['no-recall', '', null, undefined], '说不清的旧程序，过了五分钟照旧不留原话');
      assert.deepEqual([w, v].flatMap((x) => [x.typed.length, calls(x, '/recall').length]), [0, 0, 0, 0]);
    } finally { node.version = known; }
  });

  await check('只是去看了一眼、还没去撤：页面上不写正在送。看的时候他撤了它、停了那一轮，就不去撤，也不送', async () => {
    const [w, said] = await waiting(); let shown;
    w.before.read = async () => { w.before.read = undefined; w.queue.length = 0; shown = [await seen(w), row(said).carry]; };
    assert.deepEqual([(await put(w, said)).why, shown, row(said).carry], ['silent', [[], null], null], '它自己刚打进去的那一句，不冒出来一下');
    for (const [what, why] of [['wanted_at', 'recalled'], ['stopped_at', 'stopped']]) {
      const [v, next] = await waiting(); v.before.read = () => { v.before.read = undefined; set(next, { [what]: Date.now() }); };
      assert.deepEqual([(await put(v, next)).why, calls(v, '/recall').length, v.typed, v.queue.length, row(next).carry], [why, 0, [], 1, null]);
    }
    const [u, last] = await waiting(); u.before.recall = async () => { u.before.recall = undefined; shown = (await seen(u)).map((x) => [x.said === last, x.going]); };
    u.script.recall = [undefined]; assert.deepEqual([(await put(u, last)).put, shown], ['in', [[true, undefined]]], '还列在那台的，照那台说的摆，不摆两遍');
  });

  await check('撤回时那台说读过了：算送到；说没有这一句：不送；明说不行的，那一句还排在那里', async () => {
    const [w, said] = await waiting();
    w.before.recall = () => { w.queue.length = 0; w.read = new Set([said]); };
    assert.deepEqual([(await put(w, said)).put, w.typed], ['in', []]);
    const [v, next] = await waiting();
    v.before.recall = () => { v.queue.length = 0; };
    assert.deepEqual([(await put(v, next)).put, v.typed], ['gone', []]);
    // 我们撤过它、没收到答复，那台现在说没有：说不准它去哪了
    const [x, odd] = await waiting({ script: { recall: ['silent', 'silent'] } });
    assert.equal((await put(x, odd)).why, 'silent');
    x.queue.length = 0;
    assert.deepEqual([(await put(x, odd)).put, x.typed], ['unsure', []]);
    const [u, last] = await waiting({ script: { recall: [refuse(409, 'no-recall', { why: 'no-entry' }), refuse(409, 'browser-asks', { confirm: 'HKMQ' })] } });
    assert.deepEqual([(await put(u, last)).why, (await put(u, last)).why, u.queue.length, (await seen(u))[0].text, row(last).carry], ['no-recall', 'asks', 1, WORDS, null]);
    // 他亲手点了「还要」的，短码给他看
    u.script.recall = [refuse(409, 'browser-asks', { confirm: 'HKMQ' })];
    const asks = await push(u, last, { own: true });
    assert.deepEqual([asks.status, asks.json.code, asks.json.confirm, u.queue.length], [409, 'browser-asks', 'HKMQ', 1]);
  });

  await check('带图的不自动送，点「还要」也不送：图撤回来就没了', async () => {
    const w = win({ now: { state: 'working' } }), said = await speak(w, '合成：看这张图', { images: ['a'.repeat(32)] });
    w.now = { state: 'idle' };
    assert.deepEqual([await held(w), (await put(w, said)).why, (await put(w, said, { own: true })).why, (await seen(w))[0]?.kept, w.queue.length, w.typed], [undefined, 'images', 'images', 'images', 1, []]);
  });

  await check('DSH 自己的会话、Codex、Pi Web 的不归市场送', async () => {
    for (const harness of ['codex', 'pi-web']) {
      const w = win({ harness, now: { state: 'working' } }), said = await speak(w);
      w.now = { state: 'idle' };
      assert.deepEqual([await held(w), (await push(w, said)).json.code, calls(w, '/recall').length], [undefined, 'session_deliver_not_here', 0], harness);
    }
    const dsh = await his.go('POST', URL_, { node: 'peer_01', session: 'session-11223344-5566-7788-9900-aabbccddeeff', action: 'deliver', said: 'x', request_id: 'go-d' });
    assert.deepEqual([dsh.status, dsh.json.code], [409, 'session_deliver_not_here']);
  });

  await check('空着的窗口，旧页面写着 queue 送来的也当场打进去；忙着的、说不清的、弹着框的照旧排着', async () => {
    const sent = async (now, more = {}, was = {}) => { const w = win({ now, ...was }), said = await speak(w, WORDS, more); return calls(w, '/prompt').filter((r) => r.body.request_id === said).map((r) => r.body.mode); };
    assert.deepEqual([await sent({ state: 'idle' }), await sent({ state: 'stopped', why: 'error' }), await sent({ state: 'idle' }, {}, { harness: 'antigravity' })], [['steer'], ['steer'], ['steer']]);
    assert.deepEqual([await sent({ state: 'working' }), await sent({ state: 'stopped', why: 'dialog' }), await sent({}), await sent({ state: 'idle' }, {}, { script: { read: [refuse(503, 'node-busy')] } })], [['queue'], ['queue'], ['queue'], ['queue']]);
    // 它的输入框里有他打了一半的字：一个键都没按，照他选的排着，编号不变
    assert.deepEqual(await sent({ state: 'idle' }, {}, { script: { say: [refuse(409, 'window', { why: 'draft' })] } }), ['steer', 'queue']);
    assert.deepEqual([await sent({ state: 'idle' }, {}, { harness: 'codex' }), await sent({ state: 'working' }, { action: 'steer' })], [['queue'], ['steer']]);
  });

  await check('前面还排着他说过的：空着的窗口也排在后面，先说的先进去；那几句已经不在排着了，就当场打', async () => {
    const [w, a] = await waiting({}, '先说的'), b = await speak(w, '后说的', { action: 'steer' }), modes = () => calls(w, '/prompt').map((r) => r.body.mode);
    assert.deepEqual([modes(), await held(w)], [['queue', 'queue'], [a, b]]);
    // 送先说的那一句时，后面那一句还排着：不能把它也当成「前面还有话」
    assert.deepEqual([(await put(w, a)).put, w.typed, (await put(w, b)).why], ['in', ['先说的'], 'working']);
    w.now = { state: 'idle' };
    assert.deepEqual([(await put(w, b)).put, w.typed], ['in', ['先说的', '后说的']]);
    // 忙着的时候他点的插话，照他点的
    const [v] = await waiting();
    v.now = { state: 'working' };
    await speak(v, '插进去', { action: 'steer' });
    assert.deepEqual(v.typed, ['插进去']);
    // 那台自己已经把前面的打进去了；前面的隔太久不自动送了
    const [u, gone] = await waiting(), [t, old] = await waiting();
    u.queue.length = 0; set(gone, { created_at: Date.now() - 2 * 60_000 }); set(old, { created_at: Date.now() - 13 * HOUR });
    await speak(u, '当场打', { action: 'steer' }); await speak(t, '当场打', { action: 'steer' });
    assert.deepEqual([u.typed, t.typed], [['当场打'], ['当场打']]);
    // 他点的是插话，那个窗口不收字：照实说，不替他改成排着
    const [s, went] = await waiting({ script: { say: ['', refuse(409, 'window', { why: 'draft' })] } });
    s.queue.length = 0; set(went, { created_at: Date.now() - 2 * 60_000 });
    const r = await his.go('POST', URL_, { node: 'peer_01', session: s.id, action: 'steer', text: '当场打', request_id: 'say-' + randomUUID(), own: true });
    assert.deepEqual([r.status, r.json.code, calls(s, '/prompt').map((x) => x.body.mode)], [409, 'window', ['queue', 'steer']]);
  });

  await check('那台不再认他本人的授权：说明白，不送', async () => {
    const [w, said] = await waiting({ script: { recall: [refuse(403, 'owner-delegate')] } }), r = await push(w, said);
    assert.deepEqual([r.status, r.json.code, w.queue.length, w.typed], [409, 'owner_voice_refused', 1, []]);
  });

  await check('账上写明是自动送的还是他点的；原话、浏览器编号不进账，也不进日志', async () => {
    const rows = srv.db.prepare("SELECT * FROM session_recall_audit WHERE result LIKE 'auto:%' OR result LIKE 'hand:%'").all(), kinds = new Set(rows.map((r) => r.result));
    for (const want of ['auto:in', 'auto:back', 'auto:unsure', 'auto:twice', 'hand:in']) assert.ok(kinds.has(want), want + ' 不在 ' + [...kinds]);
    assert.deepEqual(rows.filter((r) => !(r.by === 'user:root-admin' && r.node === 'peer_01' && r.session && r.said && r.request_id && r.at > 0)), []);
    const ids = [...new Set(node.requests.map((r) => r.body?.browser?.id).filter(Boolean))], kept = JSON.stringify(srv.db.prepare('SELECT * FROM session_recall_audit').all()) + srv.log, marks = JSON.stringify(srv.db.prepare('SELECT browser FROM session_owner_says').all());
    assert.ok(ids.length >= 2 && his.key.length === 43);
    for (const secret of [...ids, his.key, other.key]) assert.ok(!kept.includes(secret) && !marks.includes(secret), '浏览器编号漏出来了');
    assert.ok(!kept.includes(WORDS) && !kept.includes('第二句'), '原话漏出来了');
    assert.ok(srv.log.includes('"action":"deliver"') && srv.log.includes('"auto":true') && srv.log.includes('"auto":false'));
  });

  console.log(`\nsession-deliver-test: ${count} passed / 0 failed`);
} finally {
  await close();
  node.server.close(); node.server.closeAllConnections();
}
