/**
 * 「开一个新会话」：能开在哪几处、没开成怎么说、没收到准信的再点不会开出两个（web/src/session-open.ts），
 * 选到哪、写到哪记在浏览器里（web/src/open-draft.ts），它动手前问的那一步怎么写、怎么答（web/src/permit-view.ts）；它停下来让人选的几题，点了怎么记、怎么一次交齐（web/src/choice-view.ts）。
 * 接口、钟、浏览器的存储都是假的，例子是现编的。
 *   node scripts/session-open-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { answerText, answerTo, pickOne, skips, writeOne } from '../web/src/choice-view.ts';
import { OPEN_KEY, openDraft } from '../web/src/open-draft.ts';
import { answersOf, namedIn, permitLine, permitTitle, shown } from '../web/src/permit-view.ts';
import { answerPermit, answerQuestion, asksFirst, getOffer, newIn, openSession, pathParts, shutIn, spotsIn, startSession, takeUp } from '../web/src/session-open.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00+08:00') });

/** 市场那一头收到的，和接下来依次怎么答：[状态, 内容]；'断' 是没收到答复。答完了的照最后一样答 */
let sent = [], asked = [], replies = [];
globalThis.fetch = async (url, init = {}) => {
  const how = replies.length > 1 ? replies.shift() : replies[0];
  if (init.method === 'POST') sent.push({ to: url, ...JSON.parse(init.body) }); else asked.push(url);
  if (how === '断') throw new TypeError('fetch failed');
  return how[1] === undefined ? new Response('', { status: how[0] }) : Response.json(how[1], { status: how[0] });
};
const start = (...how) => { sent = []; asked = []; replies = how; };
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const later = async (ms) => { await settle(); mock.timers.tick(ms); await settle(); };
/** 等它办完；要等的，每次拨三秒，最多拨这么多次 */
async function done(promise, turns = 0) {
  let over; void promise.then((r) => { over = r; });
  for (let i = 0; i < turns && !over; i++) await later(3_000);
  await settle();
  return over;
}
const HAND = { own: true, time_zone: 'Asia/Shanghai' }, live = () => new AbortController().signal;
const waits = () => { const codes = [], stop = new AbortController(); return { codes, confirm: (c) => codes.push(c), stop: stop.signal, quit: () => stop.abort() }; };
/** 只记在这里的一份；真的那份在下面单独测 */
const book = () => { let now = { words: '先看看目录' }; return { get: () => now, set: (next) => (now = { ...now, ...next }) }; };
const ids = () => sent.map((x) => x.request_id);
const ID = 'claude-code:synthetic-1', MADE = [200, { ok: true, id: ID }], ASKS = [409, { ok: false, code: 'browser-asks', confirm: 'KQXD', error: 'synthetic' }], SILENT = [504, { ok: false, code: 'machine-silent', error: 'synthetic' }];
const no = (status, code, more = {}) => [status, { ok: false, code, error: 'synthetic', ...more }];
const WHAT = { machine: 'm1', home: 'h1', harness: 'claude-code', folder: '/Users/synthetic/a', asks_first: true };
const open = (on, what = WHAT, w = waits(), signal = live(), harness = 'claude-code') => openSession('peer_a', what, harness, on, HAND, signal, w);

console.log('一、能开在哪');
const node = (id, address) => ({ id, address, url: `http://${id}.example`, paired: true });
const row = (id, name) => ({ id: `claude-code:${id}`, name: id, harness: 'claude-code', state: 'idle', can: ['read'], machine: { id: `m-${name}`, name } });
const desk = (more = {}) => ({ machine: { id: 'm-1', name: "synthetic's 办公室" }, home: 'h1', opens: ['claude-code', 'antigravity'], folders: ['/Users/synthetic', '/Users/synthetic/a/web/'], ...more });
const LISTS = [{ node: node('peer_b', '192.0.2.88:80'), machine: { id: 'h-b' }, sessions: [] }, { node: node('peer_a', '192.0.2.9:80'), machine: { id: 'h-a' }, sessions: [row('x', "synthetic's 办公室")] }];
await test('路径拆成文件夹名和它在哪：各人的主目录写成「~」，末尾的斜杠不算，Windows 的写法也认；在哪太长的留后几层', () => {
  const at = (p) => { const { name, under } = pathParts(p); return `${name}｜${under}`; };
  assert.deepEqual(['/Users/me/work/web', '/Users/me/work/', '/Users/me', '/home/me/a b/项目', '/srv/app', '/srv', '/', 'D:\\work\\loop\\', 'C:\\Users\\me\\code', 'C:\\Users\\me'].map(at),
    ['web｜~/work', 'work｜~', '个人目录｜~', '项目｜~/a b', 'app｜/srv', 'srv｜/', '/｜', 'loop｜D:\\work', 'code｜~', '个人目录｜~']);
  assert.equal(at('/Users/me2/x'), 'x｜~'); assert.equal(at('/srv/Users/me/x'), 'x｜/srv/Users/me', '只有真的主目录才写成「~」');
  // 同名的两个，靠后几层分得出来
  assert.deepEqual([at('/Users/me/workspace/one-repository/.trees/web'), at('/Users/me/workspace/two-repository/.trees/web'), at('C:\\Users\\me\\workspace\\one-repository\\.trees\\web')], ['web｜…/one-repository/.trees', 'web｜…/two-repository/.trees', 'web｜…\\one-repository\\.trees']);
  assert.equal(at(`/Users/me/${'a'.repeat(26)}/x`), `x｜~/${'a'.repeat(26)}`); assert.equal(at(`/Users/me/b/${'a'.repeat(40)}/x`), `x｜~/b/${'a'.repeat(40)}`, '一层就太长的照写');
});
await test('别的电脑在前，一台上装了几家就是几处；再是各台 DSH，按地址里的数排。文件夹照节点给的原样留着，好还回去', () => {
  const offers = new Map([['peer_b', { here: { workspaces: [{ id: 'w1', title: '日报' }], presets: [] }, machines: [] }],
    ['peer_a', { here: { workspaces: [{ id: 'w2', title: '巡检', path: '/home/dsh/xj', preset: 'p1' }], presets: [{ id: 'p1', name: '助理' }] }, machines: [desk()] }]]);
  const { spots, shut } = spotsIn(LISTS, offers);
  assert.deepEqual(spots.map((s) => [s.key, s.harness, s.where, s.node]), [['m-1 h1 claude-code', 'claude-code', '办公室', 'peer_a'], ['m-1 h1 antigravity', 'antigravity', '办公室', 'peer_a'], ['peer_a dsh', 'dsh', '.9', 'peer_a'], ['peer_b dsh', 'dsh', '.88', 'peer_b']]);
  assert.deepEqual(spots[0].folders.map((f) => [f.id, f.name, f.under]), [['/Users/synthetic', '个人目录', '~'], ['/Users/synthetic/a/web/', 'web', '~/a']]);
  assert.deepEqual([spots[2].folders, spots[2].roles, spots[3].folders], [[{ id: 'w2', name: '巡检', path: '/home/dsh/xj', under: '~/xj', role: 'p1' }], [{ id: 'p1', name: '助理' }], [{ id: 'w1', name: '日报', path: '', under: '' }]]);
  assert.deepEqual(shut, []);
});
await test('同一台电脑报给两个节点，只算一处；一个放行的文件夹都没有、什么都没装、还没答的，不列；说不出名字的照实写', () => {
  const at = (offers) => spotsIn(LISTS, new Map(offers)).spots.map((s) => `${s.key}@${s.node} ${s.where}`);
  assert.deepEqual(at([['peer_a', { machines: [desk({ opens: ['claude-code'] })] }], ['peer_b', { machines: [desk({ opens: ['claude-code'] })] }]]), ['m-1 h1 claude-code@peer_b 办公室']);
  assert.deepEqual(at([['peer_a', { machines: [desk({ folders: [] }), desk({ home: 'h2', opens: [] })] }], ['peer_b', { here: { workspaces: [], presets: [] }, machines: [] }]]), []);
  assert.deepEqual(at([]), []);
  assert.deepEqual(at([['peer_a', { machines: [desk({ machine: { id: 'm-9' }, opens: ['claude-code'] })] }], ['gone', { machines: [desk()] }]]), ['m-9 h1 claude-code@peer_a 没写名字的电脑']);
  assert.equal(at([['peer_a', { machines: [desk(), desk({ home: 'h2' })] }]]).length, 4, '一台电脑上两个人各有各的，分开');
});
await test('最近关掉的：刚关的在前，一个只列一次；哪一家看编号；那台没说有没有的，不列', () => {
  const closed = [{ id: 'claude-code:c1', name: '改页面', folder: '/Users/synthetic/a', at: 100 }, { id: 'antigravity:c2', name: '查日志', at: 300 }], machines = [desk({ closed })];
  const { shut } = spotsIn(LISTS, new Map([['peer_a', { machines }], ['peer_b', { machines: [desk({ closed: [...closed, { id: 'claude-code:c3', name: '没写几时' }] })] }]]));
  assert.deepEqual(shut.map((s) => [s.id, s.harness, s.name, s.where, s.node, s.folder]), [['antigravity:c2', 'antigravity', '查日志', '办公室', 'peer_b', undefined], ['claude-code:c1', 'claude-code', '改页面', '办公室', 'peer_b', '/Users/synthetic/a'], ['claude-code:c3', 'claude-code', '没写几时', '办公室', 'peer_b', undefined]]);
  assert.deepEqual(takeUp(shut[1]), { machine: 'm-1', home: 'h1', session: 'claude-code:c1', asks_first: true });
  assert.equal(takeUp(shut[0]).asks_first, false, 'Antigravity 先勾上「跳过权限」，是定过的');
  assert.deepEqual([takeUp(shut[1], true), takeUp(shut[1], false), takeUp(shut[0], false)].map((x) => x.asks_first), [false, true, true], '他勾了、取消了，照他的');
});
await test('结束了的那一行要接着用，到那台关掉的里面找它：找得到才有，带着哪台、哪个人的目录', () => {
  const offer = { machines: [desk({ closed: [] }), desk({ home: 'h2', closed: [{ id: 'claude-code:c1', name: '改页面' }] }), desk({ home: 'h3' })] };
  assert.deepEqual(takeUp(shutIn(offer, 'claude-code:c1')), { machine: 'm-1', home: 'h2', session: 'claude-code:c1', asks_first: true });
  assert.deepEqual([shutIn(offer, 'claude-code:c2'), shutIn({ machines: [] }, 'claude-code:c1')], [undefined, undefined]);
});
await test('交给节点的：别的电脑写明哪台、哪个人的目录、哪一家、哪个文件夹、动手前问不问；DSH 写工作区，选了角色才带', () => {
  const { spots } = spotsIn(LISTS, new Map([['peer_a', { here: { workspaces: [{ id: 'w2', title: '巡检' }], presets: [] }, machines: [desk()] }]]));
  assert.deepEqual(newIn(spots[0], spots[0].folders[1], { asks: true, role: 'p1' }), { machine: 'm-1', home: 'h1', harness: 'claude-code', folder: '/Users/synthetic/a/web/', asks_first: true });
  assert.deepEqual([newIn(spots[2], spots[2].folders[0], { asks: true }), newIn(spots[2], spots[2].folders[0], { asks: false, role: 'p1' })], [{ harness: 'dsh', workspace: 'w2' }, { harness: 'dsh', workspace: 'w2', preset: 'p1' }]);
  assert.deepEqual(['claude-code', 'antigravity', 'codex', 'dsh'].map(asksFirst), [true, false, true, true]);
});
await test('问一个节点能开在哪：答了的照用；没应答、版本旧、不是属主，各写各的', async () => {
  start([200, { ok: true, machines: [desk()] }]);
  const got = await done(getOffer('peer_a', live()));
  assert.deepEqual([got.ok, got.data.machines.length, asked], [true, 1, ['/api/node-sessions/open?node=peer_a']]);
  const text = async (...how) => { start(...how); const r = await done(getOffer('peer_a', live())); return [r.ok, r.text]; };
  assert.deepEqual(await text('断'), [false, '连不上市场。']);
  assert.deepEqual(await text([409, { ok: false, code: 'session_open_node_version', error: '那台的 A2A-NET 还没升级，还不能从这里开会话' }]), [false, '那台的 A2A-NET 还没升级，还不能从这里开会话']);
  assert.deepEqual(await text(SILENT), [false, '这台没应答。']);
  assert.match((await text([403, { error: 'node_session_owner_required' }]))[1], /只有市场属主/);
  assert.equal((await text([200, { ok: true }]))[0], false, '答得不对的不当成什么都没有');
});

console.log('二、开一个');
await test('开成了：带着他亲手点的、选的那几样和一个编号，给出那个会话；编号留到全办完，再点还是那一个', async () => {
  const on = book(); start(MADE);
  assert.deepEqual(await done(open(on)), { ok: true, id: ID, joined: true });
  const { to, request_id: id, ...body } = sent[0];
  assert.deepEqual([to, body, typeof id, on.get().words, on.get().sent.id], ['/api/node-sessions/open', { node: 'peer_a', ...WHAT, ...HAND }, 'string', '先看看目录', id]);
  await done(open(on)); assert.equal(new Set(ids()).size, 1);
  start([200, { ok: true, id: 'session-1', joined: false }]);
  assert.deepEqual(await done(open(book())), { ok: true, id: 'session-1', joined: false }, '开成了、没接进网络的要说出来');
});
await test('没收到准信：自己拿同一个编号再送两次；还没有，就说不知道开了没有。再点同样的还用它，换了选的、过了一小时才换', async () => {
  for (const lost of ['断', SILENT, no(502, 'node-unavailable'), [502], [500, { error: 'internal' }]]) {
    const on = book(); start(lost);
    const got = await done(open(on), 4), [first] = ids();
    assert.match(got.text, /不知道开了没有.*不会再开一个/); assert.equal(got.ok, false);
    assert.deepEqual([ids().length, new Set(ids()).size, on.get().sent.id, on.get().words], [3, 1, first, '先看看目录'], JSON.stringify(lost));
    start(MADE); assert.equal((await done(open(on, { ...WHAT }))).ok, true); assert.deepEqual(ids(), [first]);
  }
  const again = async (change, wait = 0) => {
    const on = book(); start('断'); await done(open(on), 4); const [first] = ids();
    await later(wait); start(MADE); await done(change(on)); return ids()[0] === first;
  };
  assert.deepEqual([await again((on) => open(on)), await again((on) => open(on, { ...WHAT, folder: '/Users/synthetic/b' })), await again((on) => openSession('peer_b', WHAT, 'claude-code', on, HAND, live(), waits())), await again((on) => open(on), 59 * 60_000), await again((on) => open(on), 60 * 60_000)], [true, false, false, true, false]);
});
await test('编号在送出去之前就留下了：还没答就关掉、刷新这一页，回来再点还是它；离开这一页就不再送', async () => {
  const on = book(), page = new AbortController(); start('断');
  const going = open(on, WHAT, waits(), page.signal); await settle();
  assert.deepEqual([on.get().sent.id, ids().length], [ids()[0], 1]);
  page.abort(); await done(going, 4);
  assert.deepEqual([ids().length, on.get().sent.id], [1, ids()[0]]);
});
await test('那台收下了、没说清开的是哪一个：照实写，不自己再送；编号留着', async () => {
  const on = book(); start([502, { ok: false, code: 'node_session_node_response', error: '节点收下了，没说清开的是哪一个。看看清单里有没有多出来' }]);
  assert.deepEqual(await done(open(on), 4), { ok: false, text: '节点收下了，没说清开的是哪一个。看看清单里有没有多出来' });
  assert.deepEqual([ids().length, on.get().sent.id], [1, ids()[0]]);
});
await test('头一次从这个浏览器来：把短码给他看，每三秒拿同一个编号再问，他点了「允许」就开成；没等到的，说为什么，写的都还在', async () => {
  const on = book(), w = waits(); start(ASKS, ASKS, MADE);
  assert.equal((await done(open(on, WHAT, w), 4)).ok, true);
  assert.deepEqual([w.codes, ids().length, new Set(ids()).size], [['KQXD', 'KQXD', null], 3, 1]);
  const stop = waits(), left = book(); start(ASKS);
  const going = open(left, WHAT, stop); await later(3_000); stop.quit();
  assert.deepEqual([await done(going), left.get().sent, stop.codes.at(-1)], [{ ok: false, text: '没有再等，没有开。写的都还在。' }, undefined, null]);
  start(ASKS); const five = await done(open(book()), 110);
  assert.equal(five.text, '五分钟没有等到你在那台电脑上点「允许」，没有开。写的都还在。'); assert(ids().length > 95 && ids().length < 105, String(ids().length));
});
await test('那台说了为什么没开的，照着写清楚：是哪一家没登录、没装，哪一样要换；清单旧了的要重新问一次', async () => {
  const why = async (code, more, harness = 'claude-code') => { const on = book(); start(no(409, code, more)); const r = await done(open(on, WHAT, waits(), live(), harness)); assert.equal(on.get().sent, undefined, code); assert.equal(sent.length, 1, code); return `${r.stale ? '重问 ' : ''}${r.text}`; };
  assert.match(await why('browser-refused'), /^这个浏览器在那台电脑上被点了「不允许」，没有开。/);
  assert.deepEqual([await why('not-signed-in'), await why('not-signed-in', {}, 'antigravity'), await why('harness', {}, 'antigravity')], ['那台电脑上的 Claude Code 还没登录，先到那边登录。', '那台电脑上的 Antigravity 还没登录，先到那边登录。', '那台电脑上没装 Antigravity。']);
  assert.match(await why('not-live', { why: 'memory' }), /^那台内存不够/); assert.match(await why('busy'), /已经满了/); assert.match(await why('in-window'), /^它正开在那台电脑的窗口里/);
  for (const code of ['folder', 'workspace', 'preset', 'unknown-machine', 'unknown-session']) assert.match(await why(code), /^重问 [^a-z]+$/, code);
  for (const code of ['model', 'open-failed', 'failed', 'no-open-api', 'audit']) assert.match(await why(code), /^(?!重问)/, code);
  assert.equal(await why('later'), '没开成，稍后再试。', '没见过的代号不照抄给他看');
  assert.equal(await why('later', { error: '那台说了一句中文' }), '那台说了一句中文');
  assert.equal(await why('owner_voice_refused', { error: '这台现在不认你本人的授权，没有开。' }), '这台现在不认你本人的授权，没有开。');
});
await test('编号那台记着开过别的：换一个再开，只换一次', async () => {
  const on = book(); start(no(409, 'request-id-conflict'), MADE);
  assert.equal((await done(open(on))).ok, true); assert.equal(new Set(ids()).size, 2);
  start(no(409, 'request-id-conflict')); assert.equal((await done(open(book()))).ok, false); assert.equal(ids().length, 2);
});

const begin = (on, w = waits(), signal = live(), what = WHAT) => { const told = []; return { told, over: startSession('peer_a', what, 'claude-code', on, HAND, signal, w, () => told.push(ids().length)) }; };
await test('开好了接着说第一句：当他亲手说的发进那个会话；说完字和编号都收掉，动手前问不问也不记到下一次', async () => {
  const on = book(); on.set({ asks: false, folder: '/a' }); start(MADE, [200, { ok: true, delivered: 'steered', window: true }]);
  const { told, over } = begin(on);
  assert.deepEqual(await done(over), { ok: true, id: ID, joined: true, queued: false });
  const { request_id: id, ...body } = sent[1];
  assert.deepEqual([told, body, id === ids()[0], on.get()], [[1], { to: '/api/node-sessions/messages', node: 'peer_a', session: ID, action: 'steer', text: '先看看目录', ...HAND }, false, { words: '', sent: undefined, asks: undefined, folder: '/a' }]);
  const none = book(); none.set({ words: ' \n' }); start(MADE); const quiet = begin(none);
  assert.deepEqual([await done(quiet.over), quiet.told, ids().length, none.get().words], [{ ok: true, id: ID, joined: true }, [], 1, ''], '没写话的，只开');
});
await test('开好了，第一句没说成：写明为什么，字交给页面放进它的输入框；没接进网络、在这里说不了话的，字留在这一页', async () => {
  const on = book(); start(MADE, no(409, 'window', { why: 'draft' }));
  const r = await done(begin(on).over); assert.deepEqual([r.ok, r.id, on.get().words, on.get().sent], [true, ID, '', undefined]); assert.match(r.unsaid.text, /这句没有送过去/);
  const vague = book(); start(MADE, '断'); const v = await done(begin(vague).over, 9); assert.deepEqual([v.ok, v.id, vague.get().words, v.unsaid.unsure, r.unsaid.unsure], [true, ID, '', true, undefined], '没收到答复的，不说没送到'); assert.match(v.unsaid.text, /^没收到结果/);
  const off = book(); start([200, { ok: true, id: 'session-1', joined: false }]);
  assert.deepEqual([await done(begin(off).over), ids().length, off.get()], [{ ok: true, id: 'session-1', joined: false }, 1, { words: '先看看目录', sent: undefined, asks: undefined }]);
  const bad = book(); start(no(409, 'busy')); assert.equal((await done(begin(bad).over)).ok, false); assert.equal(bad.get().words, '先看看目录', '没开成的，写的都还在');
});
await test('开好了、话还没说完就离开这一页：回来再点同样的，还是那一个会话，话也不会送两遍', async () => {
  const on = book(), page = new AbortController(); start(MADE, '断');
  const { over } = begin(on, waits(), page.signal); await settle(); page.abort(); await done(over, 2);
  const [opened, said] = ids(); assert.deepEqual([ids().length, on.get().words, on.get().sent.id], [2, '先看看目录', opened]);
  start(MADE, [200, { ok: true, delivered: 'queued', window: true }]);
  assert.deepEqual([await done(begin(on).over), ids()], [{ ok: true, id: ID, joined: true, queued: true }, [opened, said]]);
});
await test('说第一句时那台又要认一次浏览器：短码照样给他看，等他点了接着送', async () => {
  const w = waits(); start(MADE, ASKS, [200, { ok: true, delivered: 'steered', window: true }]);
  assert.deepEqual([(await done(begin(book(), w).over, 4)).unsaid, w.codes], [undefined, [null, 'KQXD', null]]);
});

console.log('三、选到哪、写到哪');
/** 一个浏览器：存在里面的一直在；full：不让存 */
async function inBrowser(fn) {
  const kept = new Map(), store = { full: false, kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { if (store.full) throw new Error('QuotaExceeded'); kept.set(k, String(v)); }, removeItem: (k) => kept.delete(k) };
  const was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true });
  try { await fn(store); } finally { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; }
}
const FULL = { words: '先看看目录', spot: 'm-1 h1 claude-code', folder: '/Users/synthetic/a', role: 'p1', asks: false, sent: { id: 'r1', key: 'k', at: 5 } };
await test('写了一半的，刷新回来还在；只改给了的几样，写着 undefined 的抹掉；换了人登录看不到上一个人的', () => inBrowser(({ kept }) => {
  assert.deepEqual(openDraft('甲').get(), { words: '' });
  openDraft('甲').set(FULL);
  assert.deepEqual([openDraft('甲').get(), openDraft('乙').get(), [...kept.keys()]], [FULL, { words: '' }, [OPEN_KEY]]);
  openDraft('甲').set({ words: '改了', sent: undefined });
  assert.deepEqual(openDraft('甲').get(), { words: '改了', spot: FULL.spot, folder: FULL.folder, role: 'p1', asks: false });
  openDraft('乙').set({ words: '乙的' });
  assert.deepEqual([openDraft('乙').get(), openDraft('甲').get()], [{ words: '乙的' }, { words: '' }]);
}));
await test('存着的认不出、少了几样、类型不对：认得的留下，别的当没有，不出错', () => inBrowser(({ kept }) => {
  const read = (v) => { kept.set(OPEN_KEY, typeof v === 'string' ? v : JSON.stringify(v)); return openDraft('甲').get(); };
  for (const bad of ['', '{', 'null', '[]', '"x"', { words: '没写是谁' }, { who: '甲' }, { who: '甲', words: 5 }]) assert.deepEqual(read(bad), { words: '' }, JSON.stringify(bad));
  assert.deepEqual(read({ who: '甲', words: '在', spot: 1, folder: null, role: {}, asks: 'yes', sent: { id: 'r' }, more: 1 }), { words: '在' });
  assert.deepEqual(read({ who: '甲', words: '在', sent: { id: 'r', key: 'k', at: '5' } }), { words: '在' });
}));
await test('浏览器不让存、还没问清是谁：这一次打开里照样记着；能存了就存进去，也不把没问清时写的当成别人的', () => inBrowser((store) => {
  store.full = true; openDraft('丙').set({ words: '存不进' }); openDraft('丙').set({ folder: '/x' });
  assert.deepEqual([openDraft('丙').get(), store.kept.size], [{ words: '存不进', folder: '/x' }, 0]);
  store.full = false; openDraft('丙').set({ words: '又能存了' });
  assert.deepEqual([JSON.parse(store.kept.get(OPEN_KEY)), openDraft('丙').get()], [{ who: '丙', words: '又能存了', folder: '/x' }, { words: '又能存了', folder: '/x' }]);
  openDraft('').set({ words: '还不知道是谁' });
  assert.deepEqual([openDraft('').get().words, openDraft('丙').get().words, JSON.parse(store.kept.get(OPEN_KEY)).who], ['还不知道是谁', '又能存了', '丙']);
}));

console.log('四、它动手前问的那一步');
const PERMIT = { key: 'k1', kind: 'execute', title: 'Run it', command: 'pnpm test --run\nrm -r build', options: [{ key: 'always', kind: 'allow_always', name: 'Always allow pnpm' }, { key: 'no', kind: 'reject_once', name: 'No' }, { key: 'yes', kind: 'allow_once', name: 'Yes' }] };
await test('写明要做哪一类事、具体是什么：命令的头一行，后面还有的写「…」；改的是哪几个文件；都没有的写它自己起的名字', () => {
  assert.deepEqual([permitTitle(PERMIT), permitLine(PERMIT)], ['要跑一条命令，等你批', '要跑一条命令，等你批：pnpm test --run…']);
  assert.deepEqual(['cd a && \\\n  ls', 'ls', 'echo \\', ' \n '].map((command) => permitLine({ key: 'k', kind: 'execute', title: '它起的', command, options: [] }).slice(11)), ['cd a &&…', 'ls', 'echo', '它起的'], '一行没写完的反斜杠不写出来');
  assert.equal(permitLine({ key: 'k', kind: 'edit', title: 'x', changes: [{ path: '/a/b/页面.tsx', after: '1' }, { path: 'C:\\w\\n.md', after: '' }], options: [] }), '要改文件，等你批：页面.tsx、n.md');
  assert.deepEqual([permitLine({ key: 'k', kind: 'later', title: '换一把钥匙', options: [] }), permitLine({ key: 'k', options: [] }), permitTitle({ key: 'k', command: 'ls', options: [] }), permitTitle({ key: 'k', changes: [{ path: 'a', after: '' }], options: [] })], ['要做一步，等你批：换一把钥匙', '要做一步，等你批', '要跑一条命令，等你批', '要改文件，等你批']);
  assert.equal(permitLine({ key: 'k', command: 'x'.repeat(999), options: [] }), `要跑一条命令，等你批：${'x'.repeat(160)}…`);
});
await test('它自己起的名字：和下面写着的命令、改的那个文件是一回事的，不写第二遍；说的是别的才写', () => {
  const at = (p) => namedIn({ key: 'k', options: [], ...p });
  for (const same of [{ title: 'pnpm test --run', command: 'pnpm test --run' }, { title: '`pnpm test`', command: 'pnpm test --run' }, { title: 'pnpm te…', command: 'pnpm test' }, { title: 'Write 页面.tsx', changes: [{ path: '/a/页面.tsx', after: '' }] }, { title: 'Edit C:\\w\\n.md', changes: [{ path: 'C:\\w\\n.md', after: '' }] }, {}, { title: ' ' }]) assert.equal(at(same), '', JSON.stringify(same));
  assert.equal(at({ title: '清掉旧的构建\u200b', command: 'rm -r build' }), '清掉旧的构建⟨U+200B⟩');
  assert.equal(at({ title: 'Edit 页面.tsx', changes: [{ path: '/a/页面.tsx', after: '' }, { path: '/a/b.ts', after: '' }] }), 'Edit 页面.tsx', '不止改这一个');
  assert.equal(at({ title: 'Fetch https://example.invalid/a' }), 'Fetch https://example.invalid/a');
});
await test('批的就是看到的：看不见的字、倒着排的字写成编号，换行、缩进、表情照旧；命令里藏着的一行看得到', () => {
  assert.equal(shown('rm \u202e txt.x\u200b/\u3164\u00a0'), 'rm ⟨U+202E⟩ txt.x⟨U+200B⟩/⟨U+3164⟩⟨U+00A0⟩');
  assert.equal(shown('a\r\n\tb\rc\u0007\u2028\u{E0041}'), 'a\n\tb⟨U+000D⟩c⟨U+0007⟩⟨U+2028⟩⟨U+E0041⟩');
  for (const fine of ['第 1 步：👩‍🔧 去看 ❤️ 和 1️⃣', '👩🏽‍💻', '全角　空格', 'ls -la "$HOME"']) assert.equal(shown(fine), fine, fine);
  assert.equal(shown('a\ufe0fb\u200dc'), 'a⟨U+FE0F⟩b⟨U+200D⟩c', '不在表情里的，照样写出来');
  assert.equal(permitLine({ key: 'k', command: 'ls\u202e', options: [] }), '要跑一条命令，等你批：ls⟨U+202E⟩');
});
await test('能点的几样：先是只管这一次的，再是以后都照办的；说法和按钮不一样的附上原话；认不出的照原话写在最后', () => {
  assert.deepEqual(answersOf(PERMIT), [{ key: 'yes', text: '这次可以', says: 'Yes', yes: true, lasting: false }, { key: 'no', text: '不行', says: 'No', yes: false, lasting: false }, { key: 'always', text: '以后都可以', says: 'Always allow pnpm', yes: true, lasting: true }]);
  const two = answersOf({ key: 'k', options: [{ key: 'x', name: 'Ask\u200b me' }, { key: 'y' }, { key: 'a', kind: 'allow_always', name: 'this folder' }, { key: 'b', kind: 'allow_always', name: 'every folder' }, { key: 'n', kind: 'reject_always' }] });
  assert.deepEqual(two.map((a) => [a.key, a.text, a.says, a.yes, a.lasting]), [['a', '以后都可以：this folder', undefined, true, true], ['b', '以后都可以：every folder', undefined, true, true], ['n', '以后都不行', undefined, false, true], ['x', 'Ask⟨U+200B⟩ me', undefined, false, false], ['y', 'y', undefined, false, false]]);
});
const answer = (w = waits(), signal = live()) => answerPermit('peer_a', ID, 'k1', 'yes', HAND, signal, w);
await test('答上了；没收到结果的自己再送，还没有就请他看一眼；过去了的、回到窗口里的，不用再答', async () => {
  start([200, { ok: true, taken: true }]);
  assert.deepEqual(await done(answer()), { ok: true });
  const { request_id: id, ...body } = sent[0];
  assert.deepEqual([body, typeof id], [{ to: '/api/node-sessions/permits', node: 'peer_a', session: ID, key: 'k1', option: 'yes', ...HAND }, 'string']);
  start('断', SILENT, [200, { ok: true, taken: true }]); assert.deepEqual([await done(answer(), 4), new Set(ids()).size, ids().length], [{ ok: true }, 1, 3]);
  start('断'); assert.match((await done(answer(), 4)).text, /^没收到结果，不知道答上没有/);
  const says = async (code, more) => { start(no(409, code, more)); const r = await done(answer()); return [r.ok, r.text, r.gone]; };
  assert.deepEqual(await says('gone'), [false, '这一步已经过去了，不用再答。', true]);
  assert.deepEqual(await says('not-held'), [false, '它回到那台电脑的窗口里了，去那边答。', true]);
  assert.deepEqual([(await says('option'))[1], (await says('later'))[1]], ['它给的回答变了，过几秒看看再点。', '没有答上，再点一次。']);
  assert.match((await says('browser-refused'))[1], /「不允许」，没有答上/);
  start([200, { ok: true }]); assert.equal((await done(answer())).ok, false, '没说收下的不算答上');
});
await test('答的时候那台电脑也要先认这个浏览器：给出短码、接着等；不等了就说没有答上', async () => {
  const w = waits(); start(ASKS, [200, { ok: true, taken: true }]);
  assert.deepEqual([await done(answer(w), 4), w.codes], [{ ok: true }, ['KQXD', null]]);
  const stop = waits(); start(ASKS); const going = answer(stop); await later(3_000); stop.quit();
  assert.deepEqual(await done(going), { ok: false, text: '没有再等，没有答上，再点一次。' });
});

const SHELF = { id: '0', header: '货架', question: '旧货架拆掉还是留着？', options: [{ label: '拆掉（推荐）' }, { label: '留着' }] }, DAYS = { id: '1', question: '哪几天方便关库？', multiSelect: true, options: [{ label: '周六' }, { label: '周日' }, { label: '元旦' }] }, FREE = { id: '2', question: '新的超时写多少秒？', options: [] };
await test('点了哪几样：只能选一样的换成新点的那样，再点一次是不选；能选几样的一样一样加；自己写的那句，只能选一样的写了就不算选的', () => {
  const tap = (q, ...labels) => labels.reduce((p, l) => pickOne(q, p, l), undefined);
  assert.deepEqual([tap(SHELF, '留着').selected, tap(SHELF, '留着', '拆掉（推荐）').selected, tap(SHELF, '留着', '留着').selected, tap(DAYS, '元旦', '周六').selected, tap(DAYS, '元旦', '周六', '元旦').selected], [['留着'], ['拆掉（推荐）'], [], ['元旦', '周六'], ['周六']]);
  const wrote = { ...writeOne(SHELF, tap(SHELF, '留着'), true), words: '卖给三号库' };
  assert.deepEqual([wrote.selected, answerTo(SHELF, wrote), answerTo(SHELF, pickOne(SHELF, wrote, '留着')), answerTo(SHELF, writeOne(SHELF, wrote, false))], [[], { id: '0', selected: [], custom: '卖给三号库' }, { id: '0', selected: ['留着'] }, { id: '0', selected: [] }], '收起来的、换成选项的，写过的字不交');
  assert.deepEqual(answerTo(DAYS, { ...writeOne(DAYS, tap(DAYS, '周日'), true), words: ' 下午 ' }), { id: '1', selected: ['周日'], custom: '下午' }, '能选几样的，选的和写的都算');
});
await test('交回去的照题目里的先后、照选项的原文；没给选项的直接写；一样没选、也没写字的是跳过', () => {
  assert.deepEqual([answerTo(DAYS, { selected: ['元旦', '周六', '早就没有的'] }), answerTo(FREE, { selected: [], words: '30 秒' }), answerTo(FREE), answerTo(SHELF, { selected: [], words: '  ', writes: true })], [{ id: '1', selected: ['周六', '元旦'] }, { id: '2', selected: [], custom: '30 秒' }, { id: '2', selected: [] }, { id: '0', selected: [] }]);
  assert.deepEqual([answerTo(DAYS), answerTo(FREE, { selected: [], words: '30 秒' }), answerTo(SHELF, { selected: ['留着'] })].map(skips), [true, false, false]);
  const twice = { ...DAYS, options: [{ label: '周六' }, { label: '周六' }] }; assert.deepEqual(answerTo(twice, { selected: ['周六'] }).selected, ['周六'], '两样写着一样的字，只交一次');
});
await test('写在「撤回」旁边的那一句：只有一题的不重复题目，几题的写明各答什么、跳过几题；自己写的长了只引开头', () => {
  const all = [SHELF, DAYS, FREE], says = (...a) => answerText(all, a), shelf = { id: '0', selected: ['拆掉（推荐）'] }, none = (id) => ({ id, selected: [] });
  assert.equal(says(shelf, { id: '1', selected: ['周六', '周日'], custom: '只要下午' }, none('2')), '货架：拆掉；哪几天方便关库？：周六、周日，「只要下午」；另 1 题跳过');
  assert.deepEqual([says(none('0'), none('1'), none('2')), answerText([SHELF], [shelf]), answerText([SHELF], [none('0')]), answerText([FREE], [{ id: '2', selected: [], custom: '长'.repeat(80) }])], ['跳过，让它自己定', '拆掉', '跳过，让它自己定', `「${'长'.repeat(60)}…」`]);
});
const ANSWERS = [{ id: 'when', selected: ['明早 6:00'] }], put = (last) => answerQuestion('peer_a', ID, 'k9', ANSWERS, HAND, last);
await test('答它问的几题：一次交齐，和批一步走同一个地址；收下了、排着的各写一句，没说清的不算答上；没收到准信的用同一个编号再送', async () => {
  start([200, { ok: true, taken: true }]); assert.deepEqual(await done(put()), { ok: true, text: '收下了，接着往下做。' });
  const { request_id: id, ...body } = sent[0]; assert.deepEqual([body, typeof id], [{ to: '/api/node-sessions/permits', node: 'peer_a', session: ID, key: 'k9', answers: ANSWERS, ...HAND }, 'string']);
  const queued = async (more) => { start([200, { ok: true, taken: false, delivered: 'queued', ...more }]); return (await done(put())).text; };
  assert.deepEqual([await queued({ until: 'turn' }), await queued({})], ['在忙，手上这一轮完了就看到。', '那边排着，轮到就看到。']);
  start([200, { ok: true, taken: false }]); assert.equal((await done(put())).ok, false);
  start('断', SILENT, [200, { ok: true, taken: true }]); assert.deepEqual([(await done(put(), 4)).ok, new Set(ids()).size, ids().length], [true, 1, 3]);
  start('断'); assert.match((await done(put(), 4)).text, /^没收到结果，不知道答上没有/);
});
await test('答不上的写明为什么：过去了的不用再答；头一次从这个浏览器办的，写明短码，不在这里干等；别的都能再点', async () => {
  const says = async (status, code, more) => { start([status, { ok: false, code, error: 'x', ...more }]); const r = await done(put()); assert.equal(sent.length, 1, code); return [r.ok, r.text, !!r.gone]; };
  assert.deepEqual(await says(409, 'gone'), [false, '这道题已经过去了：在它那边答了，或者它已经自己往下做了。', true]);
  assert.deepEqual(await says(409, 'browser-asks', { confirm: 'KQXD' }), [false, '第一次从这个浏览器在那台电脑上办事，没有答上。去那台电脑上点「允许」（短码 KQXD），再点一次。', false]);
  assert.match((await says(409, 'browser-asks'))[1], /点「允许」，再点一次。$/);
  assert.deepEqual([(await says(400, 'answers'))[1], (await says(502, 'failed'))[1], (await says(409, 'constructor'))[1]], ['题目变了，过几秒看看再点。', '送过去了，看不出它收下了没有。去那个窗口看一眼。', '没有答上，再点一次。']);
  assert.match((await says(403, 'browser-refused'))[1], /「不允许」，没有答上/); assert.match((await says(409, 'ambiguous-session'))[1], /分不清是哪一台的/); assert.match((await says(503, 'audit'))[1], /记不了账/);
  assert.match((await says(403, 'node_session_owner_required'))[1], /只有市场属主/);
});
await test('题弹在别的电脑的窗口里、没替他按进去的：照那台说的原因写，都写明没有答上、去哪答；看不出收没收下的，叫他先去看，别再点', async () => {
  const says = async (why) => { start([409, { ok: false, code: 'window', error: 'x', ...(why === undefined ? {} : { why }) }]); const r = await done(put()); assert.equal(sent.length, 1, String(why)); return [r.ok, r.text, !!r.gone]; };
  for (const [why, text] of [
    ['draft', '你在那个窗口里已经答了一半，没有答上。去那个窗口里答完。'], ['view', '在这里答不了这道题，去那个窗口里答。'], ['unsent', '按下去了，看不出它收下没有。去那个窗口看一眼，先别再点。'],
    ['off', '那台电脑上没开「替你打字」，没有答上。'], ['window', '它不在能代打的窗口里，没有答上。要答，去它自己的窗口里答。'], ['exited', '它没开着，没有答上。'],
    ['closed', '那个会话已经不在它的窗口里了，没有答上。'], ['access', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，没有答上。'],
  ]) assert.deepEqual(await says(why), [false, text, false], why);
  for (const why of [undefined, 'dialog', 'new-one', 'constructor', '__proto__']) assert.deepEqual(await says(why), [false, '没有答上，去那个窗口里答。', false], String(why));
});

mock.timers.reset();
console.log(`\nsession-open-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
