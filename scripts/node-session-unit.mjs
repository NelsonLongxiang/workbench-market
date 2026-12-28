/**
 * 「会话」页说一句话的那一头（web/src/node-session.ts 的 sessionChannel）：一句一个编号，没收到答复的再送还用同一个，不会送两遍；
 * 别的电脑上开着的窗口，没应答自己再送几次；头一次从这个浏览器说，等他去那台电脑上点「允许」。接口和钟都是假的，例子是现编的。
 *   node scripts/node-session-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { decideDraft, getTail, pickAnswer, sessionChannel } from '../web/src/node-session.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00+08:00') });

/** 市场那一头收到的（POST 的内容、GET 的地址；left：页面关掉也照样送完的是哪几次），和接下来依次怎么答：[状态, 内容]；'断' 是没收到答复，'等' 是等人叫它答；读的可以照地址答（函数）。答完了的照最后一样答 */
let sent = [], left = [], queries = [], replies = [], held = [];
globalThis.fetch = async (url, init = {}) => {
  if (init.method !== 'POST') { const q = new URL(url, 'http://market.example').searchParams, [status, body] = typeof replies[0] === 'function' ? replies[0](q) : replies[0]; queries.push(q); return Response.json(body, { status }); }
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
  for (const lost of ['断', SILENT, no(502, 'node-unavailable')]) {
    start(lost);
    const got = await done(sessionChannel('peer_a', id).act(say('接着做'), live()));
    assert.equal(sent.length, 1, '不自己再送'); assert.match(got.text, UNSURE);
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
await test('打进去了：开始做了、它在忙排着，两种话分开写；不管他选的是哪一种送法', async () => {
  for (const [answer, words, more] of [[STEERED, '送到了，它开始做了。'], [QUEUED, '送到了。它在忙，手上这一步完了就看到。', { queued: true }]]) for (const how of ['steer', 'queue']) {
    start(answer);
    assert.deepEqual(await done(sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', how), live())), { ok: true, data: words, ...more });
  }
});
await test('排着的那句几时看得到：那台说了就照它说的；没说的，照是哪一家、是不是从网页上开的写', async () => {
  const STEP = '送到了。它在忙，手上这一步完了就看到。', TURN = '送到了。它在忙，手上这一轮完了就看到。';
  for (const [harness, until, web, words] of [
    ['claude-code', undefined, false, STEP], ['claude-code', undefined, true, TURN], ['antigravity', undefined, false, TURN], ['antigravity', undefined, true, TURN],
    ['claude-code', 'turn', false, TURN], ['claude-code', 'step', true, STEP], ['antigravity', 'step', false, STEP], ['claude-code', 'soon', false, STEP], ['antigravity', 'soon', false, TURN],
  ]) {
    start([200, { ...QUEUED[1], ...(until ? { until } : {}) }]);
    assert.deepEqual(await done(sessionChannel('peer_a', fresh(`${harness}:synthetic-1`), web).act(say('接着做', 'steer'), live())), { ok: true, data: words, queued: true }, `${harness} ${until} ${web}`);
  }
  start(STEERED); assert.equal((await done(sessionChannel('peer_a', fresh('antigravity:synthetic-1')).act(say('接着做', 'steer'), live()))).data, '送到了，它开始做了。');
});
await test('Codex、Pi Web 的收条写它们自己的话：进了哪个队、几时处理，不说成窗口收下了', async () => {
  for (const [harness, answer, words] of [['codex', QUEUED, '已进入 Codex 队列。如果会话已关闭，下次打开时处理。'], ['pi-web', QUEUED, '已排队，当前一轮结束后处理。'], ['pi-web', [200, { ...QUEUED[1], until: 'turn' }], '已排队，当前一轮结束后处理。'], ['pi-web', STEERED, '原会话已接收消息。']]) {
    start(answer);
    assert.deepEqual(await done(sessionChannel('peer_a', fresh(`${harness}:synthetic-1`)).act(say('接着做', 'steer'), live())), { ok: true, data: words }, harness);
  }
});
await test('没应答自己再送，每次隔三秒，还是同一个编号；三次都没有，写明不知道送到没有', async () => {
  for (const lost of ['断', SILENT, no(502, 'node-unavailable')]) {
    start(lost, lost, STEERED);
    const going = sessionChannel('peer_a', fresh(WINDOW)).act(say('接着做', 'steer'), live());
    await later(2_900); assert.equal(sent.length, 1); await later(200); assert.equal(sent.length, 2, '三秒到了');
    assert.equal((await done(going, 1)).ok, true); assert.equal(sent.length, 3); assert(same(ids()));
    const id = fresh(WINDOW); start(lost);
    const gone = await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live()), 9);
    assert.equal(sent.length, 3); assert.match(gone.text, UNSURE);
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
  for (const [status, body, ok, words] of [[...STEERED, true, /开始做了/], [...ASKS, false, /^没有再等，这句没有送过去/], [...SILENT, false, UNSURE]]) {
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
  const said = { off: /没开「替你打字」/, window: /不在能代打的窗口里/, exited: /已经结束了/, dialog: /先去那里答它/, draft: /打了一半没发的字/, view: /看不到输入框/, closed: /已经不在它的窗口里/, access: /「终端」现在不收字/, unsent: /去那个窗口看一眼/ };
  for (const [answer, words] of [...Object.entries(said).map(([why, w]) => [no(409, 'window', { why }), w]), [no(409, 'window'), /去那边看一眼/], [no(403, 'browser-refused'), /点了「不允许」.*十分钟后/], [no(422, 'command'), /开头的是命令/], [no(503, 'audit'), /稍后再试/]]) {
    const id = fresh(WINDOW); start(answer);
    const got = await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()), 9);
    assert.deepEqual([got.ok, sent.length], [false, 1], JSON.stringify(answer)); assert.match(got.text, words);
    assert.equal(/没有送过去/.test(got.text), !['unsent', undefined].includes(answer[1].why) || answer[1].code !== 'window' && answer[1].code !== 'audit', JSON.stringify(answer));
    await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()), 9);
    assert.equal(new Set(ids()).size, 2);
  }
});
await test('发的是智能体拟的那份：没收到答复，再送时草稿已经收走了，多半是送到了；不说没发，他再点还是同一个编号', async () => {
  const id = fresh(WINDOW), gone = [409, { code: 'session_draft_gone', error: '这一份刚被收回，这一下没有发出去。' }]; start('断', gone);
  const got = await done(sessionChannel('peer_a', id).act({ ...say('接着做', 'steer'), draft: 'd1' }, live(), waits()), 9);
  assert.deepEqual([got.ok, got.gone, sent.length], [false, true, 2]); assert.match(got.text, UNSURE);
  replies = [STEERED]; await done(sessionChannel('peer_a', id).act(say('接着做', 'steer'), live(), waits()));
  assert(same(ids()));
  start(gone); assert.match((await done(sessionChannel('peer_a', fresh(WINDOW)).act({ ...say('接着做', 'steer'), draft: 'd1' }, live(), waits()))).text, /没有发出去/, '头一次就收走了的，照实写');
});

console.log('三、读，和首页上点的');
await test('只要手上那一件以后的：写进地址；记录换过、读的时候它在做什么，都递出来', async () => {
  start([200, { ok: true, events: [], anew: true, now: { state: 'working' }, voice: true }]);
  assert.deepEqual(await sessionChannel('peer_a', fresh(WINDOW)).read({ after: 41, limit: 20 }, live()), { ok: true, data: { events: [], anew: true, now: { state: 'working' }, voice: true } });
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
await test('首页上点一个回答，那台要他点「允许」：写明去哪点、短码是什么，点完再点一次', async () => {
  start(ASKS);
  assert.equal((await done(pickAnswer('d1', 0, OWN))).text, '第一次从这个浏览器对它说话，这句没有送过去。去那台电脑上点「允许」（短码 KQXD），再点一次。');
  start(SILENT); assert.match((await done(pickAnswer('d1', 0, OWN))).text, UNSURE);
  start([200, { ok: true }]); assert.equal((await done(decideDraft('d1', 'drop'))).ok, true);
});

mock.timers.reset();
console.log(`\nnode-session-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
