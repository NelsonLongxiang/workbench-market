/**
 * 「会话」页说一句话的那一头（web/src/node-session.ts 的 sessionChannel）：一句一个编号，没收到答复的再送还用同一个，不会送两遍；
 * 别的电脑上开着的窗口，没应答自己再送几次；头一次从这个浏览器说，等他去那台电脑上点「允许」。接口和钟都是假的，例子是现编的。
 *   node scripts/node-session-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { decideDraft, deliverHeld, getChoice, getHeld, getSaid, getTail, getThose, pickAnswer, sessionChannel, untouched } from '../web/src/node-session.ts';
import { noStopText } from '../web/src/sessions-view.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00+08:00') });

/** 市场那一头收到的（POST 的内容、GET 的地址；left：页面关掉也照样送完的是哪几次），和接下来依次怎么答：[状态, 内容]；'断' 是没收到答复，'等' 是等人叫它答；读的可以照地址答（函数）。答完了的照最后一样答 */
let sent = [], left = [], queries = [], replies = [], held = [];
globalThis.fetch = async (url, init = {}) => {
  if (init.method !== 'POST') { const q = new URL(url, 'http://market.example').searchParams; queries.push(q); const [status, body] = await (typeof replies[0] === 'function' ? replies[0](q) : replies[0]); return Response.json(body, { status }); }
  sent.push(JSON.parse(init.body)); left.push(!!init.keepalive);
  const how = replies.length > 1 ? replies.shift() : replies[0];
  if (how === '断') throw new TypeError('fetch failed');
  if (how === '等') return new Promise((go) => held.push((status, body) => go(Response.json(body, { status }))));
  return Response.json(how[1], { status: how[0] });
};
const start = (...how) => { sent = []; left = []; queries = []; held = []; replies = how; };
/** 让排着的都做完，再把钟拨过去 */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const later = async (ms) => { await settle(); mock.timers.tick(ms); await settle(); };
/** 等它办完；一直要人等的，每次拨三秒，最多拨这么多次 */
async function done(promise, turns = 0) {
  let over; void promise.then((r) => { over = r; });
  for (let i = 0; i < turns && !over; i++) await later(3_000);
  await settle();
  return over;
}
const DSH = 'session-00000000-0000-4000-8000-000000000001', WINDOW = 'claude-code:synthetic-1';
const OWN = { own: true, time_zone: 'Asia/Shanghai' }, say = (text, action = 'queue') => ({ action, text, ...OWN });
const live = () => new AbortController().signal;
/** 等他去点「允许」的：依次给出过的短码 */
const waits = () => { const codes = [], stop = new AbortController(); return { codes, confirm: (c) => codes.push(c), stop: stop.signal, quit: () => stop.abort() }; };
const ids = () => sent.map((x) => x.request_id), same = (list) => new Set(list).size === 1;
const STEERED = [200, { ok: true, delivered: 'steered', window: true, replayed: false }], QUEUED = [200, { ok: true, delivered: 'queued', window: true, replayed: false }];
const WOKE = [200, { ok: true, delivered: 'queued', woken: true, replayed: false }], ASKS = [409, { code: 'browser-asks', confirm: 'KQXD', error: 'synthetic' }], SILENT = [504, { code: 'machine-silent', error: 'synthetic' }];
const no = (status, code, more = {}) => [status, { code, error: 'synthetic', ...more }];
/** 答是答了，看不出收没收下：市场正在重启（网关答的没有代号）、它自己出了错，那台答的不成样子、代号没见过 */
const VAGUE = [[502, null], [504, null], [500, { error: 'internal' }], no(502, 'node_session_node_response', { error: '节点返回了无效操作结果' }), no(502, 'failed'), no(504, 'synthetic-odd')];
const UNSURE = /^没收到结果，不知道送到没有。.*同一句不会送两遍/;
/** 每个例子用自己的会话：不知道送到没有的那一句，按会话记着 */
let n = 0;
const fresh = (id) => `${id}-${++n}`;

console.log('一、一句一个编号');
await test('有了答复的，再说同一句换一个编号；带着他亲手说的、时区照样带过去', async () => {
  start(WOKE);
  const chat = sessionChannel('peer_a', fresh(DSH));
  assert.deepEqual(await done(chat.act(say('接着做'), live())), { ok: true, data: '已叫醒它，正在处理这句话。' });
  await done(chat.act(say('接着做'), live()));
  assert.equal(new Set(ids()).size, 2);
  assert.deepEqual([sent[0].node, sent[0].text, sent[0].own, sent[0].time_zone], ['peer_a', '接着做', true, 'Asia/Shanghai']);
});
await test('DSH 的会话没收到答复：不自己再送；他再点同一句，用原来的编号；关掉窗口再开也认得', async () => {
  const id = fresh(DSH);
  for (const lost of ['断', SILENT, no(502, 'node-unavailable'), ...VAGUE]) {
    start(lost);
    const got = await done(sessionChannel('peer_a', id).act(say('接着做'), live()));
    assert.equal(sent.length, 1, '不自己再送'); assert.match(got.text, UNSURE); assert.equal(got.unsure, true);
    replies = [WOKE];
    assert.equal((await done(sessionChannel('peer_a', id).act(say('接着做'), live()))).ok, true);
    assert.equal(sent.length, 2); assert(same(ids()), ids().join());
    await done(sessionChannel('peer_a', id).act(say('接着做'), live()));
    assert.equal(new Set(ids()).size, 2, '送到了，下一句就是另一句');
  }
});
await test('换了字、换了会话、不是他亲手的、过了九分钟：都是另一句', async () => {
  for (const [other, wait = 0] of [[(id) => ['peer_a', id, say('说说做到哪了')]], [() => ['peer_a', fresh(DSH), say('接着做')]], [(id) => ['peer_b', id, say('接着做')]], [(id) => ['peer_a', id, { action: 'queue', text: '接着做' }]], [(id) => ['peer_a', id, say('接着做')], 9 * 60_000]]) {
    const id = fresh(DSH); start('断', WOKE);
    await done(sessionChannel('peer_a', id).act(say('接着做'), live()));
    if (wait) await later(wait);
    const [node, where, what] = other(id);
    await done(sessionChannel(node, where).act(what, live()));
    assert.equal(new Set(ids()).size, 2, JSON.stringify(what) + wait);
  }
  const id = fresh(DSH); start('断', '断', WOKE);
  await done(sessionChannel('peer_a', id).act(say('接着做'), live())); await later(5 * 60_000);
  await done(sessionChannel('peer_a', id).act(say('接着做'), live())); await later(5 * 60_000);
  await done(sessionChannel('peer_a', id).act(say('接着做'), live()));
  assert.deepEqual([ids()[0] === ids()[1], ids()[1] === ids()[2]], [true, false], '九分钟从头一次算起：那台只记十分钟');
});
await test('没收到答复以后，它从空着变成在忙、从在忙变成空着，送法跟着变了：再点还是同一个编号、照头一次的送法，那台才认得出', async () => {
  for (const id of [fresh(DSH), fresh(WINDOW)]) for (const [first, then] of [['queue', 'steer'], ['steer', 'queue']]) {
    start(no(502, 'node-unavailable')); const chat = sessionChannel('peer_a', id);
    await done(chat.act(say('接着做', first), live()), 3); const n = sent.length; replies = [[200, { ok: true, delivered: first === 'steer' ? 'steered' : 'queued', woken: false, replayed: true }]];
    assert.equal((await done(sessionChannel('peer_a', id).act(say('接着做', then), live()))).ok, true);
    assert.equal(sent.length, n + 1); assert(same(ids()), ids().join()); assert(sent.every((x) => x.action === first), sent.map((x) => x.action).join());
  }
});
await test('在会话里见到那一句了，再说一样的就是另一句；以前说过的那句不算，别人写的也不算', async () => {
  const id = fresh(DSH), chat = sessionChannel('peer_a', id), read = async (...events) => { replies = [[200, { ok: true, events }]]; await chat.read({ limit: 20 }, live()); };
  const he = (seq, text, type = 'user/message') => ({ type, seq, content: [{ type: 'text', text }] });
  start(); await read(he(5, '接着做')); replies = ['断'];
  await done(chat.act(say('接着做'), live()));
  await read(he(5, '接着做'), he(6, '接着做', 'assistant/message')); replies = ['断'];
  await done(chat.act(say('接着做'), live()));
  await read(he(5, '接着做'), he(7, '[来源：合成]\n接着做')); replies = [WOKE];
  await done(chat.act(say('接着做'), live()));
  assert.deepEqual([ids()[0] === ids()[1], ids()[1] === ids()[2]], [true, false]);
});
await test('这一页要关了才发的那一句：交给浏览器送完，不跟着页面一起断；平常说的不用', async () => {
  start(WOKE);
  const chat = sessionChannel('peer_a', fresh(DSH));
  await done(chat.act(say('先停三号'), live())); await done(chat.act(say('再停四号'), live(), undefined, true));
  assert.deepEqual([sent.map((x) => x.text), left], [['先停三号', '再停四号'], [false, true]]);
});
await test('停这一轮不记：没收到答复也不当成一句话', async () => {
  const id = fresh(DSH); start('断');
  const chat = sessionChannel('peer_a', id);
  await done(chat.act({ action: 'stop' }, live())); await done(chat.act({ action: 'stop' }, live()));
  assert.equal(new Set(ids()).size, 2);
});

console.log('二、别的电脑上开着的窗口');
await test('打进去了：读到了、它在忙排着，两种话分开写；不管他选的是哪一种送法', async () => {
  for (const [answer, words, more] of [[STEERED, '送到了，它已经读到。'], [QUEUED, '送到了。它在忙，手上这一步完了就看到。', { queued: true }]]) for (const how of ['steer', 'queue']) {
    start(answer);
    assert.deepEqual(await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', how), live())), { ok: true, data: words, ...more });
  }
});
await test('排着的那句几时看得到：那台说了就照它说的；没说的，照是哪一家、是不是从网页上开的写', async () => {
  const STEP = '送到了。它在忙，手上这一步完了就看到。', TURN = '送到了。它在忙，手上这一轮完了就看到。', CLICK = '送到那个窗口了，它先扣着：要你在那边点一下，它才收。';
  for (const [harness, until, web, words] of [
    ['claude-code', 'click', false, CLICK], ['codex', 'step', false, STEP], ['codex', 'turn', false, TURN], ['pi-web', 'step', false, STEP], ['pi-web', 'turn', false, TURN], ['claude-code', 'constructor', false, STEP],
    ['claude-code', undefined, false, STEP], ['claude-code', undefined, true, TURN], ['antigravity', undefined, false, TURN], ['antigravity', undefined, true, TURN],
    ['claude-code', 'turn', false, TURN], ['claude-code', 'step', true, STEP], ['antigravity', 'step', false, STEP], ['claude-code', 'soon', false, STEP], ['antigravity', 'soon', false, TURN],
  ]) {
    start([200, { ...QUEUED[1], ...(until ? { until } : {}) }]);
    assert.deepEqual(await done(sessionChannel('peer_a', fresh(`${harness}:synthetic-1`), web).act(say('接着做', 'steer'), live())), { ok: true, data: words, queued: true }, `${harness} ${until} ${web}`);
  }
  start(STEERED); assert.equal((await done(sessionChannel('peer_a', fresh('antigravity:synthetic-1')).act(say('接着做', 'steer'), live()))).data, '送到了，它已经读到。');
});
await test('它的窗口里弹着让不让做的框：插的话写明先替他留着、框点掉了就给它；排在后面的，框点掉了、这一轮也完了才看到；框没了的、读到了的照旧写', async () => {
  let up = true; const channel = sessionChannel('peer_a', fresh(WINDOW), false, () => up), sends = async (until, how) => { start(until ? [200, { ...QUEUED[1], until }] : STEERED); return (await done(channel.act(say('接着做', how), live()))).data; };
  assert.deepEqual([await sends('step', 'steer'), await sends('turn', 'queue'), await sends(undefined, 'steer')], ['送到那台了，先替你留着：它窗口里那个框点掉了，马上给它。', '送到那台了，排在后面：它窗口里那个框点掉了、手上这一轮也完了，就看到。', '送到了，它已经读到。']);
  up = false; assert.deepEqual([await sends('step', 'steer'), await sends('turn', 'queue')], ['送到了。它在忙，手上这一步完了就看到。', '送到了。它在忙，手上这一轮完了就看到。'], '发的那一刻框还在不在，现问');
});
await test('收不了图的：认编号，写中文；不照抄那台答的英文。Codex 是哪个会话都收不了，写出是它', async () => {
  for (const [id, words] of [['codex:synthetic-1', 'Codex 收不了图'], [WINDOW, '这个会话收不了图']]) {
    start([409, { ok: false, code: 'no-images', error: 'images are not supported' }]);
    const got = await done(sessionChannel('peer_a', fresh(id)).act({ ...say('看这张图', 'steer'), images: ['r1'] }, live())); assert.deepEqual([got.ok, got.text], [false, words], id);
  }
});
await test('旧版没说几时看得到的 Codex、Pi Web，写它们自己的话：进了哪个队、几时处理', async () => {
  for (const [harness, answer, words, more] of [['codex', QUEUED, '已进入 Codex 队列。如果会话已关闭，下次打开时处理。', { queued: true }], ['pi-web', QUEUED, '已排队，当前一轮结束后处理。', { queued: true }], ['pi-web', STEERED, '送到了，它已经读到。'], ['codex', STEERED, '送到了，它已经读到。']]) {
    start(answer);
    assert.deepEqual(await done(sessionChannel('peer_a', fresh(`${harness}:synthetic-1`)).act(say('接着做', 'steer'), live())), { ok: true, data: words, ...more }, harness);
  }
});
await test('停下别的电脑上的一轮：真停了才说停了；跟着停的、还在后台跑的命令，马上接着看的话，照那台说的写', async () => {
  const at = (more) => [200, { ok: true, id: 'x', stopped: true, replayed: false, ...more }], stop = (id = fresh(WINDOW)) => done(sessionChannel('peer_a', id).act({ action: 'stop' }, live()), 9);
  for (const [more, want] of [
    [{}, { ok: true, data: '停下了。' }], [{ command: 'ended' }, { ok: true, data: '停下了。正在跑的命令也停了。' }], [{ command: 'goes-on' }, { ok: true, data: '停下了。正在跑的那条命令没停，还在后台跑着。' }],
    [{ command: 'goes-on', resumed: true }, { ok: true, data: '停下了。正在跑的那条命令没停，还在后台跑着。前面排着的话，它马上接着看了。', resumed: true }],
    [{ stopped: false }, { ok: true, data: '它没在干活，没有要停的。' }], [{ stopped: false, why: 'helpers' }, { ok: true, data: '它手上没有一轮可停，在等后台的帮手做完。' }],
  ]) for (const id of [fresh(WINDOW), fresh('codex:synthetic-1'), fresh('antigravity:synthetic-1')]) { start(at(more)); assert.deepEqual(await stop(id), want, JSON.stringify(more)); }
  start([200, { ok: true, stopped: true }]); assert.deepEqual(await stop(fresh(DSH)), { ok: true, data: '已停止当前轮，队列保留。' }, 'DSH 自己的会话照旧说');
});
await test('没停成的写明为什么、去哪停，不说成一句话没送过去；停不了的那几种，和窗口里一直摆着的是同一句', async () => {
  const stop = (id = fresh(WINDOW)) => done(sessionChannel('peer_a', id).act({ action: 'stop' }, live()), 9), there = (why) => noStopText(why);
  const window = { off: /没开「替你打字」，没有停它。$/, window: /，没有停它。要停，去它自己的窗口里停。$/, exited: /^它没开着，没有停它。$/, dialog: /弹着一道题或者一个框，要先去那边点。没有停它。$/, draft: /打了一半没发的字，先去发掉或删掉。没有停它。$/, view: /看不到输入框。没有停它。$/, closed: /已经不在它的窗口里了，没有停它。$/, access: /「终端」现在不收字.*，没有停它。$/, 'new-one': /^没有停它，去那边看一眼。$/, constructor: /^没有停它，去那边看一眼。$/ };
  for (const [why, words] of Object.entries(window)) { start(no(409, 'window', { why })); const got = await stop(); assert.deepEqual([got.ok, sent.length], [false, 1], why); assert.match(got.text, words); }
  for (const why of ['no-entry', 'no-server', 'older']) { start(no(409, 'no-stop', { why })); assert.deepEqual([(await stop()).text, there(why).startsWith('要停下它，去它')], [there(why), true]); }
  for (const [why, words] of [['off', window.off], ['window', window.window], ['access', window.access], ['exited', window.exited], ['dialog', window.dialog], ['ambiguous', /^有两台电脑都报了这个会话/], ['lost', /^那台电脑没有消息了，没有停它。$/], ['new-one', /^从这里停不了它。要停，去它自己的窗口里停。$/], [undefined, /^从这里停不了它。/]]) { start(no(409, 'no-stop', why ? { why } : {})); assert.match((await stop()).text, words); }
  start(no(503, 'stop-unconfirmed')); assert.equal((await stop()).text, '按了停，还没看到它停下来。看一眼它的状态，还在干活就再点一次。'); assert.equal(sent.length, 1, '已经按过了，不自己再按');
  start(no(409, 'ambiguous-session')); assert.match((await stop()).text, /^有两台电脑都报了这个会话/);
  start(no(503, 'audit')); assert.equal((await stop()).text, '没有停成，稍后再试。');
  // 没应答的，拿同一个编号再问两次：那台记着，不会按第二下
  for (const lost of ['断', SILENT, ...VAGUE]) { start(lost); assert.equal((await stop()).text, '没收到那台的答复，不知道停了没有。看一眼它的状态，还在干活就再点一次。'); assert.equal(sent.length, 3); assert(same(ids())); }
});
await test('没应答自己再送，每次隔三秒，还是同一个编号；三次都没有，写明不知道送到没有', async () => {
  for (const lost of ['断', SILENT, no(502, 'node-unavailable'), ...VAGUE]) {
    start(lost, lost, STEERED);
    const going = sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live());
    await later(2_900); assert.equal(sent.length, 1); await later(200); assert.equal(sent.length, 2, '三秒到了');
    assert.equal((await done(going, 1)).ok, true); assert.equal(sent.length, 3); assert(same(ids()));
    const id = fresh(WINDOW); start(lost);
    const gone = await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live()), 9);
    assert.equal(sent.length, 3); assert.match(gone.text, UNSURE); assert.equal(gone.unsure, true);
    replies = [STEERED]; await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live()));
    assert(same(ids()), '他再点，还是那一句');
  }
});
await test('要他去那台电脑上点「允许」：短码递出来，每三秒原样再问，编号、内容都不变；他点了就打进去，短码收掉', async () => {
  start(ASKS, ASKS, ASKS, STEERED);
  const w = waits(), got = await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), w), 9);
  assert.deepEqual([got.ok, sent.length, w.codes], [true, 4, ['KQXD', 'KQXD', 'KQXD', null]]);
  assert(same(sent.map((x) => JSON.stringify(x))));
});
await test('等他去点的时候线路断几下，不算完；一直断着，九次以后写明不知道送到没有', async () => {
  start(ASKS, ...Array(8).fill('断'), ASKS, SILENT, STEERED);
  assert.equal((await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), waits()), 20)).ok, true); assert.equal(sent.length, 12);
  start(ASKS, '断');
  const w = waits(), gone = await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), w), 30);
  assert.deepEqual([sent.length, w.codes], [10, ['KQXD', null]]); assert.match(gone.text, UNSURE);
});
await test('五分钟没人点：不再问，写明没有送过去；再点换一个编号', async () => {
  const id = fresh(WINDOW); start(ASKS);
  const got = await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()), 200);
  assert.equal(got.text, '五分钟没有等到你在那台电脑上点「允许」，这句没有送过去，字还在。'); assert(sent.length >= 99 && sent.length <= 102, String(sent.length));
  const was = sent.length; replies = [STEERED];
  await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()));
  assert.notEqual(ids()[was], ids()[0]);
});
await test('「不等了」：不再问；正在路上的那一次等它的答复，送到了就是送到了，不说没送', async () => {
  start(ASKS); const w = waits(), going = sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), w);
  await later(3_000); assert.equal(sent.length, 2); w.quit();
  assert.deepEqual([(await done(going)).text, sent.length, w.codes.at(-1)], ['没有再等，这句没有送过去，字还在。', 2, null]);
  for (const [status, body, ok, words] of [[...STEERED, true, /已经读到/], [...ASKS, false, /^没有再等，这句没有送过去/], [...SILENT, false, UNSURE]]) {
    start(ASKS, '等'); const x = waits(), on = sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), x);
    await later(3_000); x.quit(); await settle(); held[0](status, body);
    const got = await done(on); assert.deepEqual([got.ok, sent.length], [ok, 2], String(words)); assert.match(got.ok ? got.data : got.text, words);
  }
});
await test('窗口关了（换了一个会话）：马上收住，不在后面接着送', async () => {
  start(ASKS); const gone = new AbortController(), going = sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), gone.signal, waits());
  await later(3_000); gone.abort(); await done(going); await later(60_000);
  assert.equal(sent.length, 2);
});
await test('明说没打进去的，写明为什么，不自己再送；再点是另一句', async () => {
  const said = { off: /没开「替你打字」/, window: /不在能代打的窗口里/, exited: /^它没开着，/, dialog: /弹着一道题或者一个框，要先去那边点/, draft: /打了一半没发的字/, view: /看不到输入框/, closed: /已经不在它的窗口里/, access: /「终端」现在不收字/, unsent: /去那个窗口看一眼/ };
  for (const [answer, words] of [...Object.entries(said).map(([why, w]) => [no(409, 'window', { why }), w]), [no(409, 'window'), /去那边看一眼/], [no(403, 'browser-refused'), /点了「不允许」.*十分钟后/], [no(422, 'command'), /开头的是命令/], [no(503, 'audit'), /稍后再试/]]) {
    const id = fresh(WINDOW); start(answer);
    const got = await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()), 9);
    assert.deepEqual([got.ok, sent.length, got.unsure ?? false], [false, 1, answer[1].why === 'unsent'], JSON.stringify(answer)); assert.match(got.text, words);
    assert.equal(/没有送过去/.test(got.text), !['unsent', undefined].includes(answer[1].why) || answer[1].code !== 'window' && answer[1].code !== 'audit', JSON.stringify(answer));
    await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()), 9);
    assert.equal(new Set(ids()).size, 2);
  }
  // 图没到那台的，一个字都没打进去：自己再送几次，还不成就写明没送过去，不说「不知道」
  start(no(502, 'image-lost')); const lost = await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), waits()), 9);
  assert.deepEqual([lost, sent.length, same(ids())], [{ ok: false, text: '图没有送到那台电脑上，这句没有送过去。再点一次发送。', unavailable: false }, 3, true]);
  // 答是答了，没说清是哪一种：说不准的那一类，不说没送到
  start([200, { ok: true, delivered: 'synthetic-odd', window: true }]); const odd = await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live(), waits()), 9);
  assert.deepEqual([odd.ok, odd.unsure, sent.length], [false, true, 1]); assert.match(odd.text, /没说清结果。先看看会话里有没有这句话/);
});
await test('发的是智能体拟的那份：没收到答复，再送时草稿已经收走了，多半是送到了；不说没发，他再点还是同一个编号', async () => {
  const id = fresh(WINDOW), gone = [409, { code: 'session_draft_gone', error: '这一份刚被收回，这一下没有发出去。' }]; start('断', gone);
  const got = await done(sessionChannel('peer_a', id).act({ ...say('接着做', 'steer'), draft: 'd1' }, live(), waits()), 9);
  assert.deepEqual([got.ok, got.gone, got.unsure, sent.length], [false, true, true, 2]); assert.match(got.text, UNSURE);
  replies = [STEERED]; await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()));
  assert(same(ids()));
  start(gone); assert.match((await done(sessionChannel('peer_a', fresh(WINDOW)).act({ ...say('接着做', 'steer'), draft: 'd1' }, live(), waits()))).text, /没有发出去/, '头一次就收走了的，照实写');
});

console.log('三、读，和首页上点的');
await test('只要手上那一件以后的：写进地址；记录换过、读的时候它在做什么、目标写着什么，都递出来', async () => {
  const now = { state: 'working', goal: { id: 'g-1', objective: '算完十二套', cut: true } }; start([200, { ok: true, events: [], anew: true, now, voice: true }]);
  assert.deepEqual(await sessionChannel('peer_a', fresh(WINDOW)).read({ after: 41, limit: 20 }, live()), { ok: true, data: { events: [], anew: true, now, voice: true } });
  assert.deepEqual([queries[0].get('after'), queries[0].get('before'), queries[0].get('limit')], ['41', null, '20']);
});
await test('看它停在哪：整页没有一件要他看的，再往前翻一页，只多翻这一页；翻到他看过的那一刻、有一件要他看的、到头了，都不翻；那一页没读到，先照这一页说', async () => {
  const content = (text) => [{ type: 'text', text }], timer = (seq) => ({ seq, time: seq * 1000, type: 'user/message', from: 'schedule', content: content('[SCHEDULE REMINDER] 核一遍甲表') }), it = (seq, text) => ({ seq, time: seq * 1000, type: 'assistant/message', content: content(text) });
  const same = '甲表核过，没有变化。', bad = '乙表没取到，登录过期。', newest = [timer(51), it(52, same), timer(53), it(54, same)], page = (events, next) => [200, { ok: true, events, ...(next === undefined ? {} : { next }) }];
  const look = async (since, older, first = page(newest, 51)) => { start((q) => (q.has('before') ? older : first)); return (await getTail('peer_a', DSH, live(), since)).data; }, wrong = { text: bad, at: 42_000, wrong: true };
  assert.deepEqual(await look(0, page([timer(41), it(42, bad)], 41)), { said: { text: same, at: 54_000 }, calm: 'same', result: wrong });
  assert.deepEqual(queries.map((q) => [q.get('before'), q.get('limit'), q.get('chars'), q.get('steps')]), [[null, '20', '4000', 'none'], ['51', '100', '4000', 'none']]);
  assert.equal((await look(0, page([timer(41), it(42, same)], 41))).result, undefined); assert.equal(queries.length, 2, '那一页也没有，不接着翻');
  assert.equal((await look(50_999, page([timer(41), it(42, bad)], 41))).result.text, bad); assert.equal(queries.length, 2);
  for (const [since, first] of [[51_000], [0, page(newest)], [0, page([timer(49), it(50, bad), ...newest], 49)], [0, page([{ ...timer(49), from: 'user', content: content('接着核') }, ...newest], 49)]]) { await look(since, page([it(42, bad)]), first); assert.equal(queries.length, 1); }
  assert.deepEqual(await look(0, [502, { code: 'node-unavailable', error: 'synthetic' }]), { said: { text: same, at: 54_000 }, calm: 'same' });
  start([502, { code: 'node-unavailable', error: 'synthetic' }]); assert.equal((await getTail('peer_a', DSH, live())).ok, false);
});
const words = (text) => [{ type: 'text', text }], one = (seq, from) => ({ seq, time: seq * 1000, type: from ? 'user/message' : 'assistant/message', ...(from ? { from } : {}), content: words(from ? '接着做' : '好了。') });
const pageOf = (events, next, more = {}) => [200, { ok: true, events, ...(next === undefined ? {} : { next }), ...more }];
await test('跟着看它又说了什么：接着上次那一件往后读；差着的往前翻，翻到接上、翻到他本人说话的地方、到头了为止；一整页只有步骤、一句话也没有的，接着翻', async () => {
  const look = async (ask, first, ...older) => { start((q) => (q.has('before') ? older.shift() : first)); const r = await getSaid('peer_a', DSH, live(), { since: 0, most: 5, ...ask }); return [r.ok, r.data?.events.map((e) => e.seq), r.data?.whole, !!r.data?.anew]; }, asked = () => queries.map((q) => [q.get('after'), q.get('before')]);
  assert.deepEqual(await look({ after: 41 }, pageOf([one(42), one(43)])), [true, [42, 43], true, false]);
  assert.deepEqual([asked(), ['limit', 'chars', 'steps'].map((k) => queries[0].get(k))], [[['41', null]], ['100', '4000', 'none']]);
  assert.deepEqual([await look({ after: 41 }, pageOf([one(90)], 80), pageOf([], 60), pageOf([one(42), one(50)], 42)), asked()], [[true, [42, 50, 90], true, false], [['41', null], [null, '80'], [null, '60']]]);
  assert.deepEqual([await look({ after: 41 }, pageOf([one(90)], 43), pageOf([one(42)], 42)), await look({ after: 41 }, pageOf([one(90)], 42)), queries.length], [[true, [42, 90], true, false], [true, [90], true, false], 1], '差一件也没接上');
  assert.deepEqual([await look({ after: 41 }, pageOf([one(85, 'user'), one(90)], 80)), queries.length], [[true, [85, 90], true, false], 1], '他说过话，那以前问的都算答过了');
  assert.deepEqual([await look({ after: 41 }, pageOf([one(85, 'schedule'), one(90)], 80), pageOf([one(60)], 42)), queries.length], [[true, [60, 85, 90], true, false], 2], '定时叫它的不算');
  // 头一次看：翻到那么久以前为止
  assert.deepEqual([await look({ since: 60_000 }, pageOf([one(90)], 80), pageOf([one(60), one(70)], 60)), asked()], [[true, [60, 70, 90], true, false], [[null, null], [null, '80']]]);
  // 那边的记录换过：上次看到哪不作数了，从头看
  assert.deepEqual([await look({ after: 900 }, pageOf([one(30)], 20, { anew: true }), pageOf([one(1)])), await look({ after: 41 }, pageOf([one(90)], 42, { anew: true }), pageOf([one(20)]))], [[true, [1, 30], true, true], [true, [20, 90], true, true]], '新的编号比上次的大，也一样');
  assert.deepEqual([await look({ after: 900 }, pageOf([one(1), one(30)])), await look({ after: 41 }, pageOf([one(90)], 60), pageOf([one(30)], 20))], [[true, [1, 30], true, true], [true, [30, 90], true, false]], '旧版的不会说换过了，看编号；往前翻到的比它小，不是换过');
  assert.deepEqual([await look({ after: 1, most: 2 }, pageOf([one(90)], 80), pageOf([one(70)], 60)), queries.length], [[true, [70, 90], false, false], 2], '翻了这么多页还没接上，写明中间漏了一段');
  assert.equal((await look({ after: 1 }, pageOf([one(90)], 80), [502, { code: 'node-unavailable', error: 'synthetic' }]))[0], false);
});
await test('照编号把几句原话读回来：一件问一次；那边没有这一件了，给回来的是更早的一件，不当成它；有一件没读到，这一批都等下次', async () => {
  start((q) => { const seq = +q.get('before') - 1; return pageOf([one(seq === 7 ? 6 : seq)]); });
  const { data } = await getThose('peer_a', DSH, live(), [5, 7]);
  assert.deepEqual([[...data.keys()], data.get(5).seq, data.get(7), queries.map((q) => [q.get('before'), q.get('limit')])], [[5, 7], 5, undefined, [['6', '1'], ['8', '1']]]);
  start((q) => (q.get('before') === '6' ? pageOf([one(5)]) : [502, { code: 'node-unavailable', error: 'synthetic' }]));
  assert.equal((await getThose('peer_a', DSH, live(), [5, 7])).ok, false);
});
await test('后台一次不占满：补看以前说过什么的最不急，已经有两条在读就等着；看停在哪的到三条为止；问是不是在等他选的还能再上一条', async () => {
  const go = [], free = async () => { go.shift()(); await settle(); }; start(() => new Promise((ok) => go.push(() => ok(pageOf([])))));
  const at = () => queries.map((q) => (!q.get('steps') ? '选择题' : q.get('limit') === '100' ? '补看' : '停在哪'));
  const all = [...['a', 'b', 'c'].map((s) => getSaid('peer_a', s, live(), { since: 0, most: 1 })), ...['d', 'e'].map((s) => getTail('peer_a', s, live())), getChoice('peer_a', 'f', live())];
  await settle(); assert.deepEqual(at(), ['补看', '补看', '停在哪', '选择题']);
  await free(); assert.deepEqual(at().slice(4), [], '还有三条在读');
  await free(); assert.deepEqual(at().slice(4), ['停在哪'], '剩两条了，先轮到急的');
  while (go.length) await free();
  assert.deepEqual([at().slice(5), (await Promise.all(all)).every((r) => r.ok)], [['补看'], true]);
});
await test('首页上点一个回答，那台要他点「允许」：写明去哪点、短码是什么，点完再点一次', async () => {
  start(ASKS);
  assert.equal((await done(pickAnswer('d1', 0, OWN))).text, '第一次从这个浏览器对它说话，这句没有送过去。去那台电脑的屏幕上点「允许」（短码 KQXD），再点一次。');
  start(SILENT); assert.match((await done(pickAnswer('d1', 0, OWN))).text, UNSURE);
  start([200, { ok: true }]); assert.equal((await done(decideDraft('d1', 'drop'))).ok, true);
});
await test('窗口会话 /goal 命令：办成回 decision，办不了照实写，没报 goal 的回 409 no-goal', async () => {
  start([200, { ok: true, delivered: 'command', done: true, result: '目标在做，第 1/20 轮', window: true, replayed: false }]);
  assert.deepEqual(await done(sessionChannel('peer_a', fresh('codex:019b67d2-1071-70a6-b254-0123456789ab')).act(say('/goal 接着做', 'queue'), live())),
    { ok: true, data: '目标在做，第 1/20 轮', decision: true });
  start([200, { ok: true, delivered: 'command', done: true, result: 'the goal is paused, round 3/20', window: true, replayed: false }]);
  assert.deepEqual(await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('/goal pause', 'queue'), live())),
    { ok: true, data: '目标停着，第 3/20 轮。', decision: true });
  start([200, { ok: true, delivered: 'command', done: false, result: '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改', window: true, replayed: false }]);
  assert.deepEqual(await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('/goal 新目标', 'queue'), live())),
    { ok: false, text: '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改', unavailable: false, answered: true });
  start(no(409, 'no-goal'));
  assert.deepEqual(await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('/goal 接着做', 'queue'), live())),
    { ok: false, text: '这个窗口会话不支持目标，这句没有发出去。', unavailable: false });
});
await test('目标的命令没办成：没收到答复的写先看目标变了没有；没等到他点「允许」、没叫醒的写目标没动。都不说「字还在」', async () => {
  const LOST = '没收到那台的答复，不知道办成没有。看一眼它的目标变了没有，没变就再试一次。';
  for (const lost of ['断', SILENT, no(502, 'node-unavailable'), ...VAGUE]) { start(lost); assert.equal((await done(sessionChannel('peer_a', fresh(DSH)).act(say('/goal pause'), live()))).text, LOST); assert.equal(sent.length, 1); }
  start('断'); assert.equal((await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('/goal 排十二台'), live(), waits()), 9)).text, LOST); assert(same(ids()), '窗口的自己多送几次，还是同一个编号');
  start(ASKS); const w = waits(), going = sessionChannel('peer_a', fresh(WINDOW)).act(say('/goal 排十二台'), live(), w);
  await later(3_000); w.quit(); assert.equal((await done(going)).text, '没有再等，目标没动。');
  start(ASKS); assert.equal((await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('/目标 排十二台'), live(), waits()), 200)).text, '五分钟没有等到你在那台电脑上点「允许」，目标没动。');
  start(no(409, 'not-live', { why: 'memory' })); assert.equal((await done(sessionChannel('peer_a', fresh(DSH)).act(say('/goal resume'), live()))).text, '这台内存不够，暂时叫不醒它。目标没动，过一会儿再试。先别去 DSH 打开它，会把整台拖停。');
  const REFUSES = no(409, 'owner_voice_refused', { error: '这台现在不认你本人的话，这句没有发出去。再发一次，会按代办发。' });
  start(REFUSES); assert.deepEqual(await done(sessionChannel('peer_a', fresh(DSH)).act(say('/goal pause'), live())), { ok: false, text: '这台现在不认你本人的话，目标没动。', unavailable: false, unheard: true });
  start(REFUSES); assert.equal((await done(sessionChannel('peer_a', fresh(DSH)).act(say('/goal'), live()))).text, '这台现在不认你本人的话，目标没动。', '光问一声的也一样');
  start(REFUSES); assert.equal((await done(sessionChannel('peer_a', fresh(DSH)).act(say('接着做'), live()))).text, '这台现在不认你本人的话，这句没有发出去。再发一次，会按代办发。');
  const BY_HAND = '它的目标只认市场属主本人亲手点：这句没有发出去，目标没动。'; start(no(409, 'owner_voice_by_hand', { error: BY_HAND }));
  assert.deepEqual(await done(sessionChannel('peer_a', fresh(DSH)).act(say('/goal pause'), live())), { ok: false, text: BY_HAND, unavailable: false }, '不是他亲手点的，照市场说的写');
});
await test('一条目标的命令没收到答复：再点同一条还用原来的编号；中间别的目标命令有了答复，就是另一条了，那台不会拿上回的答复来回', async () => {
  const DONE = [200, { ok: true, delivered: 'command', done: true, result: 'Goal paused\nStatus: paused', replayed: false }];
  for (const [between, reused] of [[[], true], [[['/goal resume', DONE]], false], [[['/goal resume', [200, { ...DONE[1], done: false, result: 'The goal command is not valid for the current state.' }]]], false], [[['接着做', WOKE]], true]]) {
    const id = fresh(DSH); start('断');
    await done(sessionChannel('peer_a', id).act(say('/goal pause'), live()));
    for (const [words, answer] of between) { replies = [answer]; await done(sessionChannel('peer_a', id).act(say(words), live())); }
    replies = [DONE]; assert.equal((await done(sessionChannel('peer_a', id).act(say('/goal pause'), live()))).ok, true);
    assert.equal(ids().at(-1) === ids()[0], reused, JSON.stringify(between.map(([words]) => words)));
  }
  // 光问一声「/goal」的什么都没动：没收到答复的，下次是新的一问，免得那台拿上回的答复来回；先前那条没准信的，还是那一条
  const ask = fresh(DSH); start('断'); assert.deepEqual(await done(sessionChannel('peer_a', ask).act(say('/goal'), live())), { ok: false, text: '没收到那台的答复。', unavailable: false, unsure: true });
  replies = [DONE]; await done(sessionChannel('peer_a', ask).act(say('/goal'), live())); assert.notEqual(ids()[1], ids()[0], '再问一次是新的一问');
  const both = fresh(DSH); start('断'); await done(sessionChannel('peer_a', both).act(say('/goal pause'), live()));
  for (const answer of [DONE, '断']) { replies = [answer]; await done(sessionChannel('peer_a', both).act(say('/目标'), live())); }
  replies = [DONE]; await done(sessionChannel('peer_a', both).act(say('/goal pause'), live())); assert.equal(ids()[3], ids()[0], '中间问过两声，停的还是同一条');
  // 没准信的是一句话，中间停了一下目标：那句话还是同一句
  const id = fresh(DSH); start('断'); await done(sessionChannel('peer_a', id).act(say('接着做'), live()));
  replies = [DONE]; await done(sessionChannel('peer_a', id).act(say('/goal pause'), live()));
  replies = [WOKE]; await done(sessionChannel('peer_a', id).act(say('接着做'), live())); assert.equal(ids()[2], ids()[0]);
});
await test('排着的话替他送：来问的不带会话；送的只报编号，不说是他亲手点的；没登录、不是属主的回「不许问」，别的没成都回「没问到」', async () => {
  const rows = [{ node: 'peer_a', session: WINDOW, said: ['q-1', 'q-2'] }];
  start([200, { ok: true, held: rows }]); assert.deepEqual([await getHeld(live()), queries.length, [...queries[0].keys()]], [rows, 1, []]);
  for (const [status, want] of [[401, undefined], [403, undefined], [500, null], [404, null]]) { start(no(status, 'synthetic')); assert.equal(await getHeld(live()), want, String(status)); }
  start([200, { ok: true, id: WINDOW, said: 'q-1', put: 'kept', why: 'working', no: 'x' }]);
  assert.deepEqual(await deliverHeld('peer_a', WINDOW, 'q-1', live()), { put: 'kept', why: 'working' });
  assert.deepEqual([Object.keys(sent[0]).sort(), sent[0].action, sent[0].said], [['action', 'node', 'request_id', 'said', 'session'], 'deliver', 'q-1']);
  for (const [answer, want] of [[no(401, 'node_session_login_required'), undefined], [no(403, 'node_session_owner_required'), undefined], [no(403, 'session_deliver_not_yours'), null], [no(409, 'owner_voice_refused'), null], ['断', null], [[200, { ok: true }], null]]) {
    start(answer); assert.equal(await deliverHeld('peer_a', WINDOW, 'q-1', live()), want, JSON.stringify(answer)); assert.equal(sent.length, 1, '不自己再送，下一回再来');
  }
});
await test('他点了「还要」：写明是他亲手点的；要他在那台点一次「允许」的，短码给他看，点了就送，编号不换；不等了的照说；没送成的写为什么', async () => {
  const IN = [200, { ok: true, id: WINDOW, said: 'q-1', put: 'in', as: 'x' }], again = (w) => sessionChannel('peer_a', fresh(WINDOW)).deliver('q-1', live(), OWN, w);
  start(IN); assert.deepEqual(await done(again(waits())), { ok: true, data: { put: 'in' } });
  assert.deepEqual([sent[0].action, sent[0].said, sent[0].own, sent[0].time_zone, 'text' in sent[0]], ['deliver', 'q-1', true, 'Asia/Shanghai', false]);
  start(ASKS, ASKS, IN); const w = waits(); assert.deepEqual(await done(again(w), 9), { ok: true, data: { put: 'in' } });
  assert.deepEqual([w.codes[0], w.codes.at(-1), sent.length, same(ids())], ['KQXD', null, 3, true]);
  start(ASKS); const v = waits(), going = again(v); await later(3_000); v.quit(); assert.equal((await done(going)).text, '没有再等，这句还排着。');
  start(no(409, 'owner_voice_refused', { error: '这台现在不认你本人的话。' })); assert.deepEqual([(await done(again(waits()))).ok, (await done(again(waits()))).text.includes('不认你本人的话')], [false, true]);
});
await test('排着的一句为什么没进去：他弄得好的五样写卡在哪、去做什么、弄好了自己会进去；说一句新的没送成，还照原来的说；不认得的不编', () => {
  assert.deepEqual(['draft', 'dialog', 'closed', 'off', 'access'].map((why) => untouched(why, 'held')), [
    '它的输入框里有没发出去的字，去那边发掉或者删掉，这一句自己会进去。', '它的窗口弹着框或别的画面，去那边点掉或者退出来，这一句自己会进去。', '它的窗口关了，重新打开这个会话，这一句自己会进去。',
    '那台停用了「替你打字」，到那台上打开，这一句自己会进去。', '那台没给打字的权限，到那台屏幕上点「允许」，这一句自己会进去。']);
  assert.deepEqual([untouched('draft'), untouched('exited', 'held'), untouched('moon', 'held'), untouched('busy', 'held')], ['那个窗口里有你打了一半没发的字，先去发掉或删掉。这句没有送过去。', '它没开着，还没送进去。', undefined, undefined]);
});

mock.timers.reset();
console.log(`\nnode-session-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
