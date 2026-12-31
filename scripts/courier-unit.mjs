#!/usr/bin/env node
// ci-suite: unit
/** 排着的话替他送进去，页面这一头的单测（web/src/courier.ts）：多久来问一次、一次送几句、没送成的隔多久再试、哪些不再来问、几时停。时钟是假的，一步一步往前拨 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createCourier, hurry, onSent, startCourier } from '../web/src/courier.ts';

let passed = 0, failed = 0;
const SECOND = 1_000, MINUTE = 60 * SECOND;
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((yes) => { setImmediate(yes); }); };
/** 往前拨，一秒一秒地走：到点的先办完，再往后走 */
const pass = async (ms) => { await settle(); for (let left = ms; left > 0; left -= SECOND) { mock.timers.tick(Math.min(left, SECOND)); await settle(); } };
const test = async (name, run) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try { await run(); passed++; console.log('✓', name); } catch (e) { failed++; console.log('✗', name); console.log(e); } finally { mock.timers.reset(); }
};

/** 一扇假的门：held 照 rows 答，deliver 照 say(会话, 那一句) 答；记下什么时候（从开始算的秒）来问、来送 */
function door(rows = [], say = () => ({ put: 'in' })) {
  const t0 = Date.now(), at = () => Math.round((Date.now() - t0) / SECOND), asked = [], gave = [], moved = [];
  const it = {
    rows, asked, gave, moved, signal: null,
    held: async (signal) => { it.signal = signal; asked.push(at()); return typeof it.rows === 'function' ? it.rows() : it.rows; },
    deliver: async (node, session, said, signal) => { it.signal = signal; gave.push([at(), session, said]); return say(session, said); },
    sent: (node, session) => { moved.push(`${node} ${session}`); },
  };
  return it;
}
const row = (session, ...said) => ({ node: 'peer_a', session, said });
/** 送这一个会话的，都在第几秒 */
const times = (d, session = 'c1') => d.gave.filter((x) => x[1] === session).map((x) => x[0]);

await test('刚打开的页面先读自己的，三秒以后才来问；没有要送的半分钟问一次，有的十秒一次', async () => {
  const d = door(), c = createCourier(d);
  await pass(2 * SECOND); assert.deepEqual(d.asked, []);
  await pass(MINUTE + 2 * SECOND); assert.deepEqual(d.asked, [3, 33, 63]);
  d.rows = [row('c1', 'a')]; const busy = door([row('c1', 'a')], () => ({ put: 'kept', why: 'working' })), e = createCourier(busy);
  await pass(24 * SECOND); assert.deepEqual(busy.asked, [3, 13, 23]);
  c.stop(); e.stop();
});

await test('送进去一句，接着送后面的；同一个会话一次只送一句，几个会话一次最多两个', async () => {
  const waits = [], d = door([row('c1', 'a', 'b'), row('c2', 'x'), row('c3', 'y')], () => new Promise((yes) => { waits.push(yes); })), c = createCourier(d);
  await pass(3 * SECOND);
  assert.deepEqual(d.gave, [[3, 'c1', 'a'], [3, 'c2', 'x']], '第三个等着，c1 的第二句也等着');
  await pass(20 * SECOND); assert.equal(d.gave.length, 2, '前面的没有结果，不再加');
  waits[0]({ put: 'in' }); await pass(SECOND);
  assert.deepEqual(d.gave.slice(2).map((x) => x.slice(1)), [['c1', 'b']], '这一句完了马上接着');
  waits[1]({ put: 'in' }); await pass(SECOND);
  assert.deepEqual(d.gave.slice(3).map((x) => x.slice(1)), [['c3', 'y']]);
  assert.deepEqual(d.moved, ['peer_a c1', 'peer_a c2']);
  c.stop();
});

await test('它又忙起来了：十秒一试，试了六回以后半分钟一试；没应答的半分钟一试', async () => {
  const d = door([row('c1', 'a'), row('c2', 'x')], (session) => ({ put: 'kept', why: session === 'c1' ? 'working' : 'silent' })), c = createCourier(d);
  await pass(2 * MINUTE + 13 * SECOND);
  assert.deepEqual(times(d), [3, 13, 23, 33, 43, 53, 83, 113]);
  assert.deepEqual(times(d, 'c2'), [3, 33, 63, 93, 123]);
  assert.deepEqual(d.moved, [], '什么都没动，不叫窗口再读');
  c.stop();
});

await test('窗口不收字、弹着框、没送成：隔一分钟、两分钟，越等越久，五分钟为止；放回去换了编号的也接着算', async () => {
  for (const say of [() => ({ put: 'back', why: 'draft' }), () => ({ put: 'kept', why: 'dialog' }), () => null]) {
    let n = 0; const d = door(() => [row('c1', 'a' + n)], () => { n++; return say(); }), c = createCourier(d);
    await pass(22 * MINUTE);
    const at = times(d), gaps = at.slice(1).map((t, i) => Math.round((t - at[i]) / 60));
    assert.deepEqual(gaps, [1, 2, 3, 4, 5, 5], say.toString());
    c.stop();
  }
});

await test('放回去照旧排着的（它又忙起来了）：换了编号，十秒以后接着试', async () => {
  let n = 0; const d = door(() => (n < 3 ? [row('c1', 'a' + n)] : []), () => (n++ < 2 ? { put: 'back' } : { put: 'in' })), c = createCourier(d);
  await pass(24 * SECOND);
  assert.deepEqual(d.gave, [[3, 'c1', 'a0'], [13, 'c1', 'a1'], [23, 'c1', 'a2']]);
  assert.equal(d.moved.length, 3, '放回去也算动过：窗口要再读');
  c.stop();
});

await test('要他点「还要」的先放着，后面的照送；他点过了、又列出来的接着送。说不准的、他自己说过的不再问', async () => {
  for (const why of ['old', 'browser', 'stopped', 'recalled', 'images', 'words']) {
    let wants = false; const d = door([row('c1', 'a', 'b')], (s, said) => (said === 'b' || wants ? { put: 'in' } : { put: 'kept', why })), c = createCourier(d);
    await pass(5 * SECOND); assert.deepEqual(d.gave.map((x) => x.slice(1)), [['c1', 'a'], ['c1', 'b']], why);
    d.rows = []; await pass(2 * MINUTE); wants = true; d.rows = [row('c1', 'a')]; await pass(MINUTE);
    assert.deepEqual(d.gave.slice(2).map((x) => x[2]), ['a'], why);
    c.stop();
  }
  for (const got of [{ put: 'unsure' }, { put: 'twice' }]) {
    const d = door([row('c1', 'a', 'b')], (s, said) => (said === 'a' ? got : { put: 'in' })), c = createCourier(d);
    await pass(30 * MINUTE); assert.deepEqual(d.gave.map((x) => x[2]), ['a', 'b'], JSON.stringify(got));
    c.stop();
  }
});

await test('那台已经没有它了：过六分钟再问一次；那台说没送成的，十分钟再问', async () => {
  for (const [got, gap] of [[{ put: 'gone' }, 6], [{ put: 'kept', why: 'lost' }, 10]]) {
    const d = door([row('c1', 'a')], () => got), c = createCourier(d);
    await pass(gap * MINUTE - 10 * SECOND); assert.deepEqual(times(d), [3]);
    await pass(30 * SECOND); assert.equal(times(d).length, 2, JSON.stringify(got));
    c.stop();
  }
});

await test('没问到的接着问；不许问了、登录过期了，就此停下', async () => {
  const d = door(() => null), c = createCourier(d);
  await pass(64 * SECOND); assert.deepEqual(d.asked, [3, 33, 63]);
  d.rows = undefined; await pass(5 * MINUTE); assert.equal(d.asked.length, 4, '不许问，不再问');
  const e = door([row('c1', 'a')], () => undefined), f = createCourier(e);
  await pass(5 * MINUTE); assert.deepEqual([e.gave.length, e.asked.length, e.signal.aborted], [1, 1, true]);
  c.stop(); f.stop();
});

await test('他正看着的那个会话空下来了：不等下一回，正歇着的也马上去送', async () => {
  let idle = false; const d = door([row('c1', 'a')], () => (idle ? { put: 'in' } : { put: 'kept', why: 'dialog' })), c = createCourier(d);
  await pass(10 * SECOND); assert.deepEqual(times(d), [3]);
  idle = true; c.hurry('peer_a', 'c1'); await pass(SECOND);
  assert.deepEqual(times(d), [3, 11]);
  c.hurry('peer_a', '别的'); await pass(SECOND); assert.equal(times(d).length, 2, '送完的不再送');
  c.stop();
});

await test('一停就断：在路上的不再管，也不再来问', async () => {
  let yes; const d = door([row('c1', 'a', 'b')], () => new Promise((ok) => { yes = ok; })), c = createCourier(d);
  await pass(3 * SECOND); c.stop();
  assert.equal(d.signal.aborted, true);
  yes({ put: 'in' }); await pass(MINUTE);
  assert.deepEqual([d.gave.length, d.asked.length, d.moved], [1, 1, []]);
});

await test('整个页面只有一个在送：再起一个，前一个就停；停过的不碍着后来的。动过一句，看着那个会话的窗口听得到', async () => {
  const heard = [], off = onSent((node, session) => heard.push(`${node} ${session}`));
  const a = door([row('c1', 'a')], () => ({ put: 'kept', why: 'working' })), stopA = startCourier(a);
  await pass(4 * SECOND);
  const b = door([row('c2', 'x')]), stopB = startCourier(b);
  await pass(4 * SECOND); assert.deepEqual([a.gave.length, b.gave.length, heard], [1, 1, ['peer_a c2']]);
  await pass(15 * SECOND); assert.deepEqual([a.asked.length, a.gave.length], [1, 1], '前一个不再来问');
  stopA(); hurry('peer_a', 'c2'); b.rows = [row('c2', 'z')]; await pass(SECOND); assert.equal(b.gave.length, 2, '前一个的「停」不碍着后来的');
  off(); b.rows = [row('c2', 'w')]; hurry('peer_a', 'c2'); await pass(SECOND); assert.deepEqual([b.gave.length, heard.length], [3, 2]);
  stopB(); hurry('peer_a', 'c2'); await pass(MINUTE); assert.equal(b.gave.length, 3);
});

console.log(`courier-unit: ${passed} 过 / ${failed} 败`);
process.exitCode = failed ? 1 : 0;
