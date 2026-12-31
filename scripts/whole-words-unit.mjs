#!/usr/bin/env node
// ci-suite: unit
/** 长话读全的单测（web/src/whole-words.ts）：和原文一字不差·段乱着回来·断在半个字上·没读成的隔多久再试、几时写「没读到」·太长的先停。时钟是假的，一步一步往前拨 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { joined, leftOf, partial, PIECE, restText, wholeReader } from '../web/src/whole-words.ts';

let passed = 0, failed = 0;
const SECOND = 1_000, MINUTE = 60 * SECOND;
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((yes) => { setImmediate(yes); }); };
const pass = async (ms) => { await settle(); for (let left = ms; left > 0; left -= SECOND) { mock.timers.tick(Math.min(left, SECOND)); await settle(); } };
const test = async (name, run) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try { await run(); passed++; console.log('✓', name); } catch (e) { failed++; console.log('✗', name); console.log(e); } finally { mock.timers.reset(); }
};

/** 一篇有表格的长话，凑够 n 个字；每一行都不一样，接错一处就对不上 */
const essay = (n, name = '泵站巡检') => {
  let text = `## ${name}\n\n| 序号 | 位置 | 读数 |\n| --- | --- | --- |\n`;
  for (let i = 1; text.length < n; i++) text += `| ${i} | ${name}第 ${i} 号阀门 | ${(i * 7919) % 9973} |\n`;
  return text.slice(0, n);
};
/** 照节点的规矩切一段：头一段断在半个字上的少给一个；从第几个字起要的，一共多长一定写着 */
const cutOf = (b, skip, chars) => {
  if (b.text === undefined) return b;
  if (skip === undefined && b.text.length <= chars) return b;
  let end = (skip ?? 0) + chars;
  if (skip === undefined && /[\ud800-\udbff]/.test(b.text[end - 1])) end--;
  return { ...b, text: b.text.slice(skip ?? 0, end), ...(b.text.length > end ? { cut: true } : {}), ...(skip === undefined && b.text.length <= end ? {} : { total: b.text.length }) };
};
const answer = (seq, ...content) => ({ type: 'assistant/message', seq, time: 5, content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c } : c)) });

/** 去掉「一共多长」 */
const unsized = (e) => ({ ...e, content: e.content.map(({ total: _, ...b }) => b) });

/** 一台假的节点和一扇窗口：full 是原文，held 是窗口手上的。how(第几次读, 问的) 说这一次怎么答：'fail'｜'none'｜'plain'（旧的，不认 skip：又给开头，也不写一共多长）｜数字（隔多少毫秒再答） */
function desk(full, { chars = PIECE, how = () => undefined, order = (cut) => cut, alter = (e) => e } = {}) {
  const t0 = Date.now(), it = { asks: [], told: 0, puts: [], quiet: 0, most: 0 };
  let flying = 0;
  it.held = full.map((e) => alter({ ...e, content: e.content.map((b) => cutOf(b, undefined, chars)) }));
  it.reader = wholeReader({
    read: async (ask) => {
      const n = it.asks.push([Math.round((Date.now() - t0) / SECOND), ask.before - 1, ask.skip]), e = full.find((x) => x.seq === ask.before - 1), said = how(n, ask);
      assert.deepEqual([Object.keys(ask).sort(), ask.limit], [['before', 'limit', 'skip'], 1]);
      it.most = Math.max(it.most, ++flying);
      if (typeof said === 'number') await new Promise((yes) => { setTimeout(yes, said); }); else await null;
      flying--;
      if (said === 'fail') return { events: [], problem: { text: '没读到', unavailable: true } };
      if (said === 'throw') throw new Error('断了');
      if (said === 'none') return { events: [] };
      if (said === 'plain') return { events: [unsized({ ...e, content: e.content.map((b) => cutOf(b, undefined, PIECE)) })] };
      return { events: [{ ...e, content: e.content.map((b) => cutOf(b, ask.skip, PIECE)) }] };
    },
    order: () => order(it.held.filter(partial)),
    put: (e) => { it.puts.push([e.seq, e.content.map((b) => b.text?.length)]); it.held = it.held.map((x) => (x.seq === e.seq ? e : x)); },
    told: () => { it.told++; },
    quiet: () => { it.quiet++; },
  });
  it.rest = (seq) => it.reader.rest(it.held.find((e) => e.seq === seq));
  return it;
}
/** 手上的和原文一字不差，「没给全」的记号也没有留下 */
const whole = (d, full) => assert.deepEqual(d.held, full);

await test('哪些要接着读：两边说的话里没给全的；工具的结果和入参、它想的、系统塞的提示不算', async () => {
  const cut = [{ type: 'text', text: '头', cut: true }], user = { type: 'user/message', seq: 1 };
  assert.equal(partial({ ...answer(1), content: cut }), true);
  assert.equal(partial({ ...user, from: 'user', content: cut }), true);
  assert.equal(partial({ ...user, speaker: { kind: 'owner', name: '合成' }, content: cut }), true);
  assert.equal(partial({ ...user, from: 'system-reminder', content: cut }), false);
  assert.equal(partial({ type: 'tool/result', seq: 1, call: 'c', content: cut }), false);
  assert.equal(partial(answer(1, '头')), false);
  assert.equal(partial(answer(1, { type: 'reasoning', text: '想', cut: true }, '答')), false);
  assert.equal(partial(answer(1, { type: 'tool-call', id: 'c', name: 'run', arguments: '{', cut: true })), false);
});

await test('接一段：字接在后面，原来的几样不动；重着的那几个字不写两遍；到头了，「没给全」的记号去掉', async () => {
  const held = { ...answer(7, '引子', { type: 'text', text: '甲乙丙', cut: true, total: 7 }), speaker: { kind: 'agent', name: '合成' } };
  const got = joined(held, answer(7, { type: 'text', text: '', total: 2 }, { type: 'text', text: '丙丁戊', cut: true, total: 7 }), 2);
  assert.deepEqual(got, { ...held, content: [{ type: 'text', text: '引子' }, { type: 'text', text: '甲乙丙丁戊', cut: true, total: 7 }] });
  assert.deepEqual(joined(got, answer(7, { type: 'text', text: '', total: 2 }, { type: 'text', text: '己庚', total: 7 }), 5).content, [{ type: 'text', text: '引子' }, { type: 'text', text: '甲乙丙丁戊己庚' }]);
});
await test('接不上的不接：不是同一件、换了样子、中间缺着字、那台没说一共多长（不认「从第几个字起」）', async () => {
  const held = answer(7, { type: 'text', text: '甲乙丙', cut: true, total: 7 }), more = { type: 'text', text: '丁', cut: true, total: 7 };
  assert.ok(joined(held, answer(7, more), 3));
  assert.equal(joined(held, undefined, 3), null);
  assert.equal(joined(held, answer(8, more), 3), null);
  assert.equal(joined(held, { ...answer(7, more), type: 'user/message' }, 3), null);
  assert.equal(joined(held, answer(7, more, more), 3), null);
  assert.equal(joined(held, answer(7, { ...more, type: 'reasoning' }), 3), null);
  assert.equal(joined(held, answer(7, more), 4), null);
  assert.equal(joined(held, answer(7, { type: 'text', text: '甲乙丙丁', cut: true }), 3), null);
});
await test('它想的跟着一起接；接不上的留着原来的开头，不拖住它说的那一段', async () => {
  const text = essay(9_000), full = [answer(3, { type: 'reasoning', text: essay(6_000, '想') }, text)], d = desk(full);
  d.reader.go(); await settle();
  whole(d, full);
  const thin = desk(full, { alter: (e) => ({ ...e, content: e.content.map((b, i) => (i ? b : { ...b, text: b.text.slice(0, 2_000) })) }) });
  thin.reader.go(); await settle();
  assert.equal(thin.held[0].content[1].text, text);
  assert.deepEqual([thin.held[0].content[0].text.length, thin.held[0].content[0].cut], [2_000, true]);
});

await test('5,000 字带表格的：问一次就读齐，整条一次换上，一字不差', async () => {
  const full = [answer(3, '短的'), answer(5, essay(5_000))], d = desk(full);
  assert.deepEqual(d.rest(5), { left: 1_000, missed: false });
  d.reader.go(); await settle();
  whole(d, full);
  assert.deepEqual([d.asks, d.puts], [[[0, 5, 4_000]], [[5, [5_000]]]]);
});
await test('两万字的：同时最多问三段，后问的先回来也拼得对，读齐了才换上，只换一次', async () => {
  const full = [answer(5, essay(20_000))], d = desk(full, { how: (n) => 5_000 - n * 1_000 });
  d.reader.go(); await pass(30 * SECOND);
  whole(d, full);
  assert.deepEqual([d.asks.map((x) => x[2]), d.puts, d.most], [[4_000, 8_000, 12_000, 16_000], [[5, [20_000]]], 3]);
});
await test('头一页每段只要 2,000 字的（线路慢的那台）：好几条都没给全，照排好的先后一条条读齐，不止最后几条', async () => {
  const full = [3, 5, 7, 9, 11].map((seq) => answer(seq, essay(1_500 + seq * 500, `第${seq}处`))), d = desk(full, { chars: 2_000, order: (cut) => [...cut].reverse() });
  d.reader.go(); await settle();
  whole(d, full);
  assert.deepEqual([...new Set(d.asks.map((x) => x[1]))], [11, 9, 7, 5, 3]);
  assert.deepEqual(d.asks.filter((x) => x[1] === 11).map((x) => x[2]), [2_000, 6_000]);
});
await test('断在半个字上的（表情占两个位置）：从手上的最后一个字接着读，不缺不重', async () => {
  const text = `${'字'.repeat(PIECE - 1)}😀${'尾'.repeat(PIECE - 2)}😀完`, full = [answer(5, text, essay(9_000))], d = desk(full);
  assert.deepEqual(d.held[0].content.map((b) => b.text.length), [PIECE - 1, PIECE], '同一条里两段断的地方差一个字，从短的那段起');
  d.reader.go(); await settle();
  whole(d, full);
});
await test('一条里有两段长话：各接各的，都齐', async () => {
  const full = [answer(5, essay(5_000, '甲'), { type: 'tool-call', id: 'c', name: 'run', arguments: '{}' }, essay(13_000, '乙'))], d = desk(full);
  assert.equal(d.rest(5).left, 1_000 + 9_000);
  d.reader.go(); await settle();
  whole(d, full);
});
await test('手上的没写一共多长：先问一段，知道了再照着排；说得出差多少以前只写「正在读」', async () => {
  const full = [answer(5, essay(20_000))], d = desk(full, { alter: unsized });
  assert.deepEqual([d.rest(5), leftOf(d.held[0])], [{ left: undefined, missed: false }, undefined]);
  d.reader.go(); await settle();
  whole(d, full);
  assert.deepEqual(d.asks.map((x) => x[2]), [4_000, 8_000, 12_000, 16_000]);
  assert.deepEqual(d.puts.map((x) => x[1][0]), [8_000, 20_000]);
});

await test('一段没读成：接得上的先换上，两秒后从断的地方接着读。先只问一段，读成了再同时问几段，读齐', async () => {
  const full = [answer(5, essay(20_000))], d = desk(full, { how: (n) => (n === 2 ? 'fail' : n > 4 ? SECOND : undefined) });
  d.reader.go(); await settle();
  assert.deepEqual([d.puts, d.rest(5)], [[[5, [8_000]]], { left: 12_000, missed: false }]);
  await pass(SECOND); assert.equal(d.puts.length, 1);
  await pass(4 * SECOND);
  whole(d, full);
  assert.deepEqual(d.asks.filter((x) => x[0] > 0), [[2, 5, 8_000], [3, 5, 12_000], [3, 5, 16_000]]);
});
await test('一直读不成：两秒、五秒各再试一次，第三次起写「没读到」；自己还接着试，越隔越久，一次只问一段', async () => {
  const d = desk([answer(5, essay(20_000))], { how: (n) => (n > 3 ? 'throw' : 'fail') });
  d.reader.go(); await settle();
  assert.equal(d.rest(5).missed, false);
  await pass(3 * SECOND); assert.equal(d.rest(5).missed, false);
  await pass(6 * SECOND); assert.deepEqual(d.rest(5), { left: 16_000, missed: true });
  await pass(20 * MINUTE);
  assert.deepEqual(d.asks.map((x) => x[0]), [0, 0, 0, 2, 7, 67, 187, 427, 1027]);
  assert.deepEqual([d.puts, d.told], [[], 7]);
});
await test('试过两回、读到一截又断了：从头数起，两秒后就再试，不写「没读到」', async () => {
  const full = [answer(5, essay(20_000))], d = desk(full, { how: (n) => (n < 5 || n === 6 ? 'fail' : undefined) });
  d.reader.go(); await pass(7 * SECOND);
  assert.deepEqual([d.asks.map((x) => x[0]), d.puts, d.rest(5)], [[0, 0, 0, 2, 7, 7, 7, 7], [[5, [8_000]]], { left: 12_000, missed: false }]);
  await pass(2 * SECOND); whole(d, full);
});
await test('点了「再试一次」马上就读，字跟着变回「正在读」；没到「没读到」的点了没用（那里没有按钮）', async () => {
  let down = true;
  const full = [answer(5, essay(9_000))], d = desk(full, { how: () => (down ? 'none' : undefined) });
  d.reader.go(); await settle();
  const before = d.asks.length;
  d.reader.again(5); await settle(); assert.equal(d.asks.length, before);
  await pass(8 * SECOND); assert.equal(d.rest(5).missed, true);
  down = false;
  const told = d.told; d.reader.again(5);
  assert.deepEqual([d.rest(5).missed, d.told], [false, told + 1]);
  await settle(); whole(d, full);
  d.reader.again(5); d.reader.again(99);
});
await test('那台不认「从第几个字起」的：给的又是开头，不拼上去，写「没读到」，手上的一个字不变', async () => {
  const d = desk([answer(5, essay(9_000))], { how: () => 'plain', alter: unsized }), was = structuredClone(d.held);
  d.reader.go(); await pass(9 * SECOND);
  assert.deepEqual([d.held, d.puts, d.rest(5).missed], [was, [], true]);
});
await test('那台说后面还有、给的却是空的：当没读成，不一直问下去', async () => {
  const text = essay(9_000), d = desk([answer(5, text)]), asks = [];
  const reader = wholeReader({ read: async (ask) => { asks.push(ask.skip); return { events: [answer(5, { type: 'text', text: '', cut: true, total: 9_000 })] }; }, order: () => d.held.filter(partial), put: () => assert.fail('没有多读到'), told: () => {}, quiet: () => {} });
  reader.go(); await settle();
  assert.ok(asks.length <= 3, String(asks));
  reader.stop();
});
await test('长到二十万字的先停，写「没读到」；点一次再往后读二十万字', async () => {
  const full = [answer(5, essay(450_000))], d = desk(full);
  d.reader.go(); await settle(); await pass(SECOND);
  assert.deepEqual(d.rest(5), { left: 450_000 - 200_000, missed: true });
  await pass(30 * MINUTE); assert.equal(d.held[0].content[0].text.length, 200_000);
  d.reader.again(5); await pass(SECOND); assert.equal(d.held[0].content[0].text.length, 400_000);
  d.reader.again(5); await pass(SECOND); whole(d, full);
});

await test('读着的时候记录换过了、窗口关了：迟到的不接，也不再问', async () => {
  const full = [answer(5, essay(9_000))], d = desk(full, { how: () => 3_000 });
  d.reader.go(); await pass(SECOND);
  d.held = []; d.reader.go();
  await pass(5 * SECOND);
  assert.deepEqual([d.puts, d.asks.length], [[], 2]);
  const c = desk([answer(5, essay(20_000))], { how: () => 3_000 });
  c.reader.go(); await pass(SECOND); c.reader.stop();
  await pass(5 * SECOND);
  assert.deepEqual([c.puts, c.asks.length], [[], 3]);
  const e = desk(full, { how: () => 'fail' });
  e.reader.go(); await settle(); e.reader.stop();
  const n = e.asks.length; await pass(20 * MINUTE);
  assert.equal(e.asks.length, n);
});
await test('读着的时候手上换成了另一份（重读过）：照新的那一份从头接', async () => {
  const full = [answer(5, essay(9_000))], d = desk(full, { how: (n) => (n <= 2 ? 3_000 : undefined) });
  d.reader.go(); await pass(SECOND);
  d.held = d.held.map((e) => ({ ...e }));
  d.reader.go(); await settle(); whole(d, full);
  await pass(5 * SECOND);
  assert.equal(d.puts.length, 1); whole(d, full);
});
await test('都读完了说一声；给全的一个字都不问', async () => {
  const d = desk([answer(5, essay(9_000))]);
  d.reader.go(); assert.equal(d.quiet, 0);
  await settle(); assert.ok(d.quiet > 0);
  const e = desk([answer(5, '短的')]);
  e.reader.go(); await settle(); assert.deepEqual([e.asks, e.puts], [[], []]);
});

await test('写在那段话底下的几个字：差多少、正在读还是没读到；不知道差多少的不编数', async () => {
  assert.equal(restText({ left: 12_964, missed: false }), '后面还有约 12,964 字，正在读');
  assert.equal(restText({ left: 964, missed: true }), '还有约 964 字没读到');
  assert.equal(restText({ missed: false }), '后面还有字，正在读');
  assert.equal(restText({ missed: true }), '后面还有字没读到');
});

console.log(`\n${passed} 过，${failed} 败`);
process.exit(failed ? 1 : 0);
