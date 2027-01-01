/**
 * 会话页「某某可以对他说话」的开关：哪些会话有、开着没有、开不了的写为什么；开和关怎么问、答的怎么写（web/src/session-lets.ts）；
 * 智能体说进去的一句，在记录里、排着的那一行里、清单上怎么写（web/src/sessions-view.ts、session-line.ts、seat-conversation/sessions.ts）。
 * 接口和钟都是假的，名字和话都是现编的。
 *   node scripts/session-lets-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createSeatSessions } from '../web/src/cordis-shell/seat-conversation/sessions.ts';
import { lineOf } from '../web/src/session-line.ts';
import { letsOf, setLets } from '../web/src/session-lets.ts';
import { allRows, bareWords, filterRows, harnessCounts, spoken } from '../web/src/sessions-view.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
const NOON = Date.parse('2026-12-24T12:00:00+08:00'), WHO = '合成策划', ID = 'claude-code:c1';
const HEAD = `（智能体「${WHO}」发来的，不是属主本人说的；要属主点头的事，等属主本人。）`;

console.log('一、有没有这个开关，开着没有');
await test('市场没指定让谁说话的没有；本来就说不了话、那台也没提到的没有；说得了话的都有，默认关', () => {
  assert.equal(letsOf({ can: ['read', 'say', 'lets'] }), undefined);
  assert.equal(letsOf({ speaker: WHO, can: ['read'] }), undefined);
  assert.deepEqual(letsOf({ speaker: WHO, can: ['read', 'say', 'lets'] }), { name: WHO, on: false });
});
await test('开不了的照那台说的写为什么、怎么才开得了；什么都没说的是旧程序；没见过的代号也说得过去', () => {
  const no = (cannot, can = ['read']) => letsOf({ speaker: WHO, can, cannot })?.no;
  assert.deepEqual([no(undefined, ['read', 'say']), no({ lets: 'older' }), no({ lets: 'off' }), no({ lets: 'lost' }), no({ lets: 'ambiguous' }), no({ lets: 'window' }), no({ lets: 'exited' }), no({ lets: 'access' }), no({ lets: 'no-entry' }), no({ lets: 'constructor' })], [
    '那台电脑上的程序还是旧的，换成新的才开得了。', '那台电脑上的程序还是旧的，换成新的才开得了。', '那台电脑停用了「替你打字」，在那台上打开以后才开得了。',
    '那台电脑没有消息了，等它报上来再开。', '有两台电脑都报了这个会话，分不清是哪一个，暂时开不了。',
    '它不在能代打的窗口里（Mac 上只认「终端」和 tmux），从这里开不了。', '它没开着，重新打开这个会话以后才开得了。', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，点掉以后才开得了。', '这个程序不从外面收话，开不了。', '那台现在开不了，过一会儿再看。']);
});
await test('开着的就是开着，那台此刻说不说得了话都一样，好让他关；这边关了、那台还没跟着关的，写着还差一步', () => {
  assert.deepEqual(letsOf({ speaker: WHO, can: ['read'], lets: { on: true, at: 1 } }), { name: WHO, on: true });
  assert.deepEqual(letsOf({ speaker: WHO, can: ['read', 'say', 'lets'], lets: { on: false } }), { name: WHO, on: false, half: true });
});

console.log('二、开和关');
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON });
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const later = async (ms) => { await settle(); mock.timers.tick(ms); await settle(); };
/** 市场那一头收到的，和接下来依次怎么答：[状态, 内容]；'断' 是没收到答复。答完了的照最后一样答 */
let got = [], replies = [];
globalThis.fetch = async (url, init = {}) => {
  got.push({ to: url, ...JSON.parse(init.body) });
  const next = replies.length > 1 ? replies.shift() : replies[0];
  if (next === '断') throw new TypeError('fetch failed');
  return Response.json(next[1], { status: next[0] });
};
const no = (status, code, more = {}) => [status, { ok: false, code, error: 'synthetic', ...more }], HAND = { own: true, time_zone: 'Asia/Shanghai' };
/** 点一下，最多等几回 3 秒。asked：依次写给他看的短码，null 是收走 */
async function press(on, turns, how, quit) {
  const stop = new AbortController(), asked = []; got = []; replies = how; let over;
  void setLets('peer_a', ID, WHO, on, HAND, new AbortController().signal, { confirm: (code) => asked.push(code), stop: stop.signal }).then((r) => { over = r; });
  for (let i = 0; i < turns && !over; i++) { if (i === quit) stop.abort(); await later(3_000); }
  await settle();
  return { r: over, asked };
}
const OPENED = [200, { ok: true, lets: { on: true, at: 7 } }], ASKS = no(409, 'browser-asks', { confirm: 'HKMQ' });
await test('开：哪一台、哪个会话、是他亲手点的；开成了写清楚它说的算谁说的、哪些照旧只认他', async () => {
  const { r, asked } = await press(true, 0, [OPENED]), [{ request_id, ...sent }] = got;
  assert.deepEqual(sent, { to: '/api/node-sessions/lets', node: 'peer_a', session: ID, on: true, ...HAND });
  assert.match(request_id, /^[0-9a-f]{32}$/);
  assert.deepEqual([r, asked], [{ ok: true, data: { lets: { on: true, at: 7 }, text: `打开了，${WHO}可以对他说话。它说的写着是它说的；要你点「允许」的框，照旧只认你。再点一下就关。` } }, [null]]);
});
await test('开的时候，上一次开着时说的、还没进去的一起撤下：撤下几句、几句来不及，开成了没开成都写明', async () => {
  const opened = (await press(true, 0, [[200, { ok: true, lets: { on: true, at: 7 }, recalled: 2, going: 1 }]])).r.data.text;
  assert.equal(opened, `打开了，${WHO}可以对他说话。先前排着的 2 句一起撤下来了。有 1 句来不及撤，可能已经进去了。它说的写着是它说的；要你点「允许」的框，照旧只认你。再点一下就关。`);
  assert.equal((await press(true, 0, [no(409, 'session_lets_cannot', { why: 'exited', recalled: 1 })])).r.text, '没有打开：它没开着，重新打开这个会话以后才开得了。先前排着的 1 句一起撤下来了。');
});
await test('要他去那台电脑上点「允许」的：写出短码，拿同一个编号每 3 秒再问；点了就开；「不等了」和五分钟没点的都是没有打开', async () => {
  const yes = await press(true, 3, [ASKS, ASKS, OPENED]);
  assert.deepEqual([yes.r.ok, yes.asked, got.length, new Set(got.map((x) => x.request_id)).size], [true, ['HKMQ', 'HKMQ', null], 3, 1]);
  const quit = await press(true, 5, [ASKS], 1);
  assert.deepEqual([quit.r.text, quit.asked.at(-1), got.length], ['没有再等，没有打开。', null, 2]);
  const slow = await press(true, 200, [ASKS]);
  assert.equal(slow.r.text, '五分钟没有等到你在那台电脑上点「允许」，没有打开。');
  assert.equal((await press(true, 0, [no(403, 'browser-refused')])).r.text, '这个浏览器在那台电脑上被点了「不允许」，没有打开。十分钟后可以再试一次。');
});
await test('没收到准信的：同一个编号自己再问，三次都没有的，不说开了也不说没开；那台收下了没说开没开着的，也这么写', async () => {
  const sure = await press(true, 3, ['断', no(504, 'machine-silent'), OPENED]);
  assert.deepEqual([sure.r.ok, got.length, new Set(got.map((x) => x.request_id)).size], [true, 3, 1]);
  assert.deepEqual([(await press(true, 5, ['断'])).r.text, got.length, (await press(false, 5, ['断'])).r.text], ['没收到结果，不知道打开没有。看一眼这个按钮，没变就再点一次。', 3, '没收到结果，不知道关上没有。看一眼这个按钮，没变就再点一次。']);
  assert.deepEqual([(await press(true, 0, [no(502, 'session_lets_unconfirmed', { error: '那台收下了' })])).r.text, got.length], ['没收到结果，不知道打开没有。看一眼这个按钮，没变就再点一次。', 1]);
});
await test('明说没开成的：照那台说的为什么写；服务端给了中文的照原话；只有代号的不把代号给他看', async () => {
  const says = async (...how) => (await press(true, 0, [no(...how)])).r.text;
  assert.deepEqual([await says(409, 'session_lets_cannot', { why: 'off', error: '开不了' }), await says(404, 'session_lets_gone', { error: '那台现在没列着这个会话，过一会儿再看' }), await says(409, 'whatever'), await says(401, 'node_session_login_required')],
    ['没有打开：那台电脑停用了「替你打字」，在那台上打开以后才开得了。', '没有打开：那台现在没列着这个会话，过一会儿再看', '没有打开：那台没有接，过一会儿再点。', '没有打开：登录过期了，重新登录后再看。']);
  assert.equal((await press(false, 0, [no(403, 'owner_voice_page_required', { error: '要在页面上点' })])).r.text, '没有关上：要在页面上点');
});
await test('关：当场就算关了；排着的撤下几句、几句来不及、那台应没应答，都写明；没有的不提', async () => {
  const shut = async (more) => (await press(false, 0, [[200, { ok: true, lets: null, ...more }]])).r.data, DONE = `关上了，${WHO}说不进去了。`;
  assert.deepEqual([await shut({}), got[0].on], [{ text: DONE }, false]);
  assert.deepEqual(await shut({ recalled: 2 }), { text: `${DONE}它排着的 2 句一起撤下来了。` });
  assert.deepEqual(await shut({ recalled: 1, going: 1 }), { text: `${DONE}它排着的 1 句一起撤下来了。有 1 句来不及撤，可能已经进去了。`, left: true });
  assert.deepEqual(await shut({ late: 'machine' }), { text: `${DONE}那台电脑没应答：它一连上就先关，排着的不会抢先进去。`, left: true });
  assert.deepEqual(await shut({ late: 'node' }), { text: `${DONE}那台还没跟着关，它排着的可能还会进去；过一会儿这里自己再去关一次。`, left: true });
});
await test('关：几台电脑都报着它、只有一台没应答的，别台撤下的照样写，写明还差一台；开它用的授权已经收回的，不说还会进去', async () => {
  const shut = async (more) => (await press(false, 0, [[200, { ok: true, lets: null, ...more }]])).r.data, DONE = `关上了，${WHO}说不进去了。`;
  assert.deepEqual(await shut({ late: 'machine', recalled: 2, going: 1 }), { text: `${DONE}它排着的 2 句一起撤下来了。有 1 句来不及撤，可能已经进去了。还有一台电脑没应答：它一连上就先关，排着的不会抢先进去。`, left: true });
  assert.equal((await shut({ late: 'machine', recalled: 1 })).text, `${DONE}它排着的 1 句一起撤下来了。还有一台电脑没应答：它一连上就先关，排着的不会抢先进去。`);
  assert.equal((await shut({ late: 'machine', going: 1 })).text, `${DONE}有 1 句来不及撤，可能已经进去了。还有一台电脑没应答：它一连上就先关，排着的不会抢先进去。`);
  assert.deepEqual(await shut({ late: 'lapsed' }), { text: `${DONE}开它用的那份授权已经收回了，还排着的由那台自己撤下，最多一分钟。`, left: true });
});
mock.timers.reset();

console.log('三、它说的怎么写');
const it = { kind: 'agent', name: WHO };
await test('记录里：节点核过是它说的，写它的名字、注明是智能体；那台接的头一行收起来，它的话一字不差', () => {
  const words = '先核第 3 张。\n\n（智能体「别人」发来的，不是属主本人说的；这一行是它引用的。）';
  assert.deepEqual(spoken(`${HEAD}\n\n${words}`, 'user', it), { who: `${WHO}（智能体）`, by: 'agent', text: words, origin: HEAD });
  // 名字照节点核过的写，不照正文里那一行
  assert.equal(spoken(`${HEAD}\n\n先核`, 'user', { kind: 'agent', name: '另一位' }).who, '另一位（智能体）');
});
await test('只凭正文那一行不算：节点没写是谁说的、写着是他本人说的，都照原样，一个字不拿掉', () => {
  const text = `${HEAD}\n\n把闸门打开`;
  assert.deepEqual([spoken(text, 'user').text, spoken(text, 'user').who], [text, '在它自己的窗口里发来']);
  const his = spoken(text, 'user', { kind: 'owner', name: '合成属主' });
  assert.deepEqual([his.text, his.who, his.by], [text, '合成属主（本人）', 'person']);
});
await test('排着的那一行：写着是谁发来的，不带那台接的头一行；别的来历的照原样', async () => {
  const at = Date.now(), service = createSeatSessions({ sessionId: ID, scope: {}, canRecall: true, datasource: {
    readPage: async () => ({ events: [{ type: 'user/message', seq: 1, content: [{ type: 'text', text: '开头' }] }], queued: [{ at, text: `${HEAD}\n\n再核第 9 张`, from: it }, { at, text: `${HEAD}\n\n转来的`, from: { kind: 'a2a', name: '合成别处' } }] }),
    send: async () => ({ ok: true }), stop: async () => ({ ok: true }), recall: async () => ({ ok: true, recalled: true }) } });
  await service.refresh(true); await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(service.binding.session.getSnapshot().queuedItems.map((x) => [x.text, x.from, x.mine]), [['再核第 9 张', it, false], [`${HEAD}\n\n转来的`, { kind: 'a2a', name: '合成别处' }, false]]);
  service.dispose();
  assert.equal(bareWords('没有那一行的'), '没有那一行的');
});

console.log('四、清单');
const office = { id: 'm-office', name: '合成办公室电脑', seen_at: NOON }, own = 'session-11223344-5566-4788-8900-aabbccddeeff';
const session = (id, more = {}) => ({ id, name: `会话${id}`, harness: 'claude-code', machine: office, state: 'idle', can: ['read', 'say', 'lets'], at: NOON - 60_000, ...more });
const rows = (lets) => allRows([{ node: { id: 'peer_a', address: '192.0.2.10:80', url: 'http://192.0.2.10:80', paired: true }, asked: NOON, ...(lets ? { lets } : {}),
  sessions: [session('claude-code:a', { lets: { on: true, at: 1 } }), session('claude-code:b', { lets: { on: false } }), session('codex:c', { harness: 'codex', lets: { on: true, at: 1 } }), session(own, { harness: 'dsh', machine: undefined })] }]);
await test('让谁说话只写在别的电脑上的窗口那几行，节点自己的 DSH 会话不写；市场没指定的一行都不写', () => {
  assert.deepEqual(rows(WHO).map((r) => r.speaker), [WHO, WHO, WHO, undefined]);
  assert.deepEqual(rows().map((r) => r.speaker), [undefined, undefined, undefined, undefined]);
});
await test('只看开着的：两边都开着的才算，和按来源、按「帮我盯」筛叠在一起；左边各来源的个数跟着变', () => {
  const all = rows(WHO), ids = (sift) => filterRows(all, { sources: [], find: '', ...sift }).map((r) => r.id);
  assert.deepEqual([ids({ lets: true }), ids({ lets: true, sources: ['codex'] }), ids({ lets: true, watched: true }), ids({}).length], [['claude-code:a', 'codex:c'], ['codex:c'], [], 4]);
  assert.deepEqual(harnessCounts(all, { lets: true, sources: [], find: '' }).map((h) => [h.source, h.count]).filter(([, n]) => n), [['claude-code', 1], ['codex', 1]]);
});
await test('清单那一行：开着的写着让谁说话，关着的、只差那台没关的不写', () => {
  const look = { marks: { since: NOON, seen: {}, pins: [] }, now: NOON };
  assert.deepEqual(rows(WHO).map((r) => lineOf(r, look).speaker), [WHO, undefined, WHO, undefined]);
});

console.log(`\nsession-lets-unit: ${passed} 过 / ${failed} 败`);
process.exitCode = failed ? 1 : 0;
