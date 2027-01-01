#!/usr/bin/env node
// ci-suite: unit
/**
 * 「眼前那一行不动」的单测（web/src/cordis-shell/seat-conversation/stay-put.ts）：字在哪一层长高都知道·认哪一行·按多久·他自己动了就松手。
 * 页面是假的，只有竖着排的一块块；一帧一帧往前走，先排版、再报谁的大小变了，次序照浏览器的。
 */
import assert from 'node:assert/strict';
import { stayPut } from '../web/src/cordis-shell/seat-conversation/stay-put.ts';

let passed = 0, failed = 0;
const test = (name, run) => { try { run(); passed++; console.log('✓', name); } catch (e) { failed++; console.log('✗', name); console.log(e); } };

/** 屏幕上的会话：顶边在 100，高 600（edge、seen） */
const TOP = 100, HIGH = 600;

/** 一块：自己多高（high），或者里头几块加起来。row 是一条消息，piece 是一段字里能认的一小块；flat 是只套了一层、自己没有大小的，里头的照样占地方 */
class Block {
  high = 0; kids = []; parentElement = null;
  constructor(name, { kids = [], ...what } = {}) { Object.assign(this, { name, ...what }); this.put(...kids); }
  put(...kids) { for (const kid of this.kids) kid.parentElement = null; this.kids = kids; for (const kid of kids) kid.parentElement = this; }
  height() { return this.high || this.kids.reduce((sum, kid) => sum + kid.height(), 0); }
  all() { return this.kids.flatMap((kid) => [kid, ...kid.all()]); }
  top() { const up = this.parentElement; return (up.root ? up.edge - up.scrollTop : up.top()) + up.kids.slice(0, up.kids.indexOf(this)).reduce((sum, kid) => sum + kid.height(), 0); }
  get children() { return this.kids; }
  get isConnected() { return !!this.root || !!this.parentElement?.isConnected; }
  contains(el) { return el === this || this.all().includes(el); }
  querySelectorAll(which) { return this.all().filter((el) => (which === '[data-chat-node-key]' ? el.row : el.piece)); }
  get size() { return this.flat ? 0 : this.height(); }
  getBoundingClientRect() { const top = this.top(), height = this.size; return { top, height, bottom: top + height }; }
}
const block = (name, what) => new Block(name, what);

/**
 * 一扇窗口。里头照真的页面隔着好几层：滚动的那一格 > 插槽（自己没有大小） > 装正文的 > 一列消息；输入框在插槽旁边。
 * step(毫秒, 改什么)：过这么久到下一帧，先改，再叫该叫的，最后报大小变了的。
 */
function page(rows, { from = 0, clicked = () => null } = {}) {
  const column = block('一列消息', { kids: rows }), slot = block('插槽', { flat: true, kids: [block('装正文的', { kids: [column] })] }), box = block('滚动的那一格', { root: true, kids: [slot, block('输入框')] });
  const hear = new Map(), watches = new Set(); let now = 1_000, asked = new Map(), n = 0, at = from;
  Object.defineProperty(box, 'scrollTop', { get: () => at, set: (v) => { at = Math.max(0, Math.min(v, slot.height() - box.seen)); } });
  Object.assign(box, { edge: TOP, seen: HIGH, getBoundingClientRect: () => ({ top: box.edge, height: box.seen, bottom: box.edge + box.seen }) });
  const size = (el) => (el === box ? box.seen : el.size);
  globalThis.performance = { now: () => now };
  globalThis.requestAnimationFrame = (run) => { asked.set(++n, run); return n; };
  globalThis.cancelAnimationFrame = (id) => { asked.delete(id); };
  // 浏览器的规矩：刚盯上的，下一帧总报一次；以后大小变了才报
  globalThis.ResizeObserver = class { constructor(run) { this.run = run; this.had = new Map(); watches.add(this); } observe(el) { this.had.set(el, undefined); } disconnect() { watches.delete(this); } };
  const heard = (type, { capture = false } = {}) => `${type} ${capture}`;
  const container = { querySelector: () => (box.gone ? null : box), addEventListener: (type, run, how) => { hear.set(heard(type, how), run); }, removeEventListener: (type, run, how) => { if (hear.get(heard(type, how)) === run) hear.delete(heard(type, how)); } };
  const still = stayPut(container, clicked);
  return {
    box, column, still, him: (type) => hear.get(`${type} true`)(),
    /** 还在忙的：盯着几处、排着几帧、听着几样 */
    busy: () => [watches.size, asked.size, hear.size],
    step(ms, change) {
      now += ms; change?.();
      const due = asked; asked = new Map(); for (const run of due.values()) run(now);
      for (const watch of [...watches]) { const moved = [...watch.had].filter(([el, was]) => size(el) !== was); for (const [el] of moved) watch.had.set(el, size(el)); if (moved.length && watches.has(watch)) watch.run(); }
    },
    /** 平平常常地过这么久，一帧 16 毫秒 */
    pass(ms) { for (let left = ms; left > 0; left -= 16) this.step(Math.min(left, 16)); },
  };
}
/** 离会话原来的顶边多高 */
const high = (el) => el.getBoundingClientRect().top - TOP;
/** 一条消息，里头几段 */
const row = (name, ...highs) => block(name, { row: true, kids: highs.map((x, i) => block(`${name}·${i + 1}`, { piece: true, high: x })) });
const grow = (el, by) => () => { el.high += by; };

test('上面的长话补全，一下长了好几屏：眼前那一条不动。隔着好几层才长高的也知道，前后脚又长一次照样不动', () => {
  const [far, near] = [row('甲', 400), row('乙', 300, 300)], see = page([far, near, row('丙', 900)], { from: 350 });
  assert.equal(high(near), 50);
  see.still.hold(true); see.step(16, grow(far.kids[0], 2_400));
  assert.deepEqual([high(near), see.box.scrollTop], [50, 2_750]);
  // 没有再说一声「要变了」，它自己又长了：盯错了一层的，头一回碰巧对，这一回就跑了
  see.pass(200); see.step(16, grow(far.kids[0], 1_700));
  assert.equal(high(near), 50);
});
test('页面卡住的时候不算过去了：画一篇几万字的卡了两秒，紧跟着又长出来的那一段照样按得住', () => {
  const [far, near] = [row('甲', 400), row('乙', 600)], see = page([far, near, row('丙', 900)], { from: 350 });
  see.still.hold(true); see.step(2_000, grow(far.kids[0], 2_400)); see.step(2_000); see.step(16, grow(far.kids[0], 900));
  assert.equal(high(near), 50);
});
test('变完半秒就松手：那以后又长了的，是别的事，不挪他的画面', () => {
  const [far, near] = [row('甲', 400), row('乙', 600)], see = page([far, near, row('丙', 900)], { from: 350 });
  see.still.hold(true); see.pass(480); see.step(16, grow(far.kids[0], 100));
  assert.deepEqual([high(near), see.busy()], [50, [1, 1, 4]]);
  see.pass(40); see.step(16, grow(far.kids[0], 100));
  assert.deepEqual([high(near), see.busy()], [150, [0, 0, 4]]);
});
test('几段前后脚补全：每说一声「要变了」，从那时起再按半秒；照头一次记下的位置，不照挪歪了的', () => {
  const [far, near] = [row('甲', 400), row('乙', 600)], see = page([far, near, row('丙', 900)], { from: 350 });
  see.still.hold(true); see.pass(400);
  // 字已经长了、还没来得及挪，下一段又到了：这一眼看见的位置是歪的，不能认
  far.kids[0].high += 2_400; assert.equal(high(near), 2_450); see.still.hold(true); see.step(16);
  assert.equal(high(near), 50);
  see.pass(400); see.step(16, grow(far.kids[0], 700));
  assert.equal(high(near), 50, '头一声过去快一秒了，第二声还没过半秒');
});
for (const how of ['wheel', 'touchstart', 'pointerdown', 'keydown']) test(`他自己动了（${how}）就松手，他翻到哪就在哪`, () => {
  const [far, near] = [row('甲', 400), row('乙', 600)], see = page([far, near, row('丙', 900)], { from: 350 });
  see.still.hold(true); see.step(16); see.him(how); see.box.scrollTop -= 200; see.step(16, grow(far.kids[0], 100));
  assert.deepEqual([high(near), see.busy()], [350, [0, 0, 4]]);
});
test('要替他翻到别处去：先松手，翻过去不被拉回来；到了那里再按住，照那里的认', () => {
  const [far, near, last] = [row('甲', 400), row('乙', 600), row('丙', 900)]; let on = null; const see = page([far, near, last], { from: 350, clicked: () => on });
  see.still.hold(); see.step(16); see.still.release(); assert.deepEqual(see.busy(), [0, 0, 4]);
  see.box.scrollTop = 990; on = last; see.still.hold(); see.step(16, grow(near.kids[0], 300));
  assert.deepEqual([high(last), see.box.scrollTop], [10, 1_290]);
});
test('认离顶上三分之一屏的那一条，不认只剩个尾巴露在顶上的：长的正是它', () => {
  const [far, near] = [row('甲', 400), row('乙', 600)], see = page([far, near, row('丙', 900)], { from: 250 });
  assert.deepEqual([high(far), high(near)], [-250, 150]);
  see.still.hold(true); see.step(16, grow(far.kids[0], 2_400));
  assert.equal(high(near), 150);
});
test('一条话比屏幕还长，头在上面好几屏：认里头看得见头的那一小块，它前面的字变高了也不动', () => {
  const long = row('甲', 800, 500, 200, 900), see = page([long, row('乙', 700)], { from: 1_000 }), [, over, line] = long.kids;
  assert.deepEqual([high(over), high(line)], [-200, 300]);
  see.still.hold(true); see.step(16, grow(over, 330));
  assert.equal(high(line), 300);
});
test('整屏都是一小块，哪一块的头都看不见：照它露着的样子留着', () => {
  const long = row('甲', 300, 3_000), see = page([long, row('乙', 700)], { from: 1_000 });
  see.still.hold(true); see.step(16, () => { long.kids[1].high += 5_000; });
  assert.deepEqual([high(long), high(long.kids[1])], [-1_000, -700]);
});
test('认的那一块换上来就没了（「后面还有约 N 字」那一行）：照下一块认；几块都没了就松手，不乱挪', () => {
  const long = row('甲', 800, 40, 200, 300), see = page([long, row('乙', 700)], { from: 700 }), [cut, rest, next, last] = long.kids;
  assert.deepEqual([high(rest), high(next)], [100, 140]);
  see.still.hold(true); see.step(16, () => { cut.high += 2_400; long.put(cut, next, last); });
  assert.equal(high(next), 140);
  const gone = page([row('甲', 400), row('乙', 600), row('丙', 900)], { from: 350 }), was = gone.box.scrollTop;
  gone.still.hold(true); gone.step(16, () => { gone.column.put(row('丁', 3_000)); });
  assert.deepEqual([gone.box.scrollTop, gone.busy()], [was, [0, 0, 4]]);
});
test('按住的几块刚没了、还没来得及松手，又说一声「要变了」：照眼前的重记', () => {
  const [far, old] = [row('甲', 400), row('乙', 600)], see = page([far, old, row('丙', 900)], { from: 350 }), near = row('乙，换过的', 700);
  see.still.hold(true); see.step(16); old.parentElement.put(far, near); see.still.hold(true); see.step(16, grow(far.kids[0], 2_400));
  assert.equal(high(near), 50);
});
test('消息都很短、挤在顶上那一截的：认最后一条，挪不到原来那么高的，能挪多少挪多少', () => {
  const [far, near] = [row('甲', 60), row('乙', 60)], see = page([far, near]);
  see.still.hold(true); see.step(16, grow(far.kids[0], 2_400));
  assert.deepEqual([high(near), see.box.scrollTop], [540, 1_920]);
});
test('会话的顶边自己挪了（上头多出一条提示）：看得见头的，在屏幕上的高度不变，会被盖住的挪到顶边下面；露着半截的，照旧露那么多', () => {
  const at = (lower) => { const near = row('乙', 600), see = page([row('甲', 400), near, row('丙', 900)], { from: 350 }); see.still.hold(true); see.step(16, () => { see.box.edge += lower; }); return high(near); };
  assert.deepEqual([at(30), at(80)], [50, 88]);
  const long = row('甲', 300, 3_000), see = page([long, row('乙', 700)], { from: 1_000 });
  see.still.hold(true); see.step(16, () => { see.box.edge += 30; });
  assert.equal(high(long), -970);
});
test('他刚点过、还露着的那一处最要紧：露着半截的，看文件时挪到看得全；是字自己变长的，照旧露半截。已经翻走看不见了的不认', () => {
  const at = (asIs, from) => {
    const long = row('甲', 300, 200, 200, 900), it = long.kids[1], see = page([long, row('乙', 700)], { from, clicked: () => it }), was = long.kids.slice(1).map(high);
    see.still.hold(asIs); see.step(16, grow(long.kids[0], 500)); return [was, long.kids.slice(1).map(high)];
  };
  assert.deepEqual([at(false, 350), at(true, 350)], [[[-50, 150, 350], [8, 208, 408]], [[-50, 150, 350], [-50, 150, 350]]]);
  assert.deepEqual([at(false, 200), at(true, 200)].map(([was, now]) => [was[0], now[0]]), Array(2).fill([100, 100]));
  // 点过的在顶上外头了：眼前看得见头的是第四块，它不动
  assert.deepEqual(at(false, 550), Array(2).fill([-250, -50, 150]));
});
test('刚点过的换了一处，照新点的那一处重记；点的那一处已经不在页面上了，照眼前的认', () => {
  const long = row('甲', 300, 200, 200, 900), [head, one, two] = long.kids; let on = one;
  const see = page([long, row('乙', 700)], { from: 200, clicked: () => on });
  see.still.hold(); see.step(16); see.box.scrollTop -= 40; on = two; see.still.hold(); see.step(16, () => { head.high += 100; one.high += 100; });
  assert.equal(high(two), 340);
  const lost = page([long, row('丙', 700)], { from: 400, clicked: () => block('不在了', { piece: true, high: 20 }) }), was = high(two);
  lost.still.hold(); lost.step(16, grow(head, 100)); assert.equal(high(two), was);
});
test('窗口变矮了，原来那个高度到了外头：挪到边上看得见的地方', () => {
  const rows = [row('甲', 400), row('乙', 60), row('丙', 900)], see = page(rows, { clicked: () => rows[1].kids[0] });
  assert.equal(high(rows[1]), 400);
  see.still.hold(); see.step(16, () => { see.box.seen = 300; });
  assert.equal(high(rows[1]), 252);
});
test('还没有消息、还没画出来的，叫它按住也不出错；窗口关了，不再盯、不再听', () => {
  const empty = page([]); empty.still.hold(); empty.step(16); assert.deepEqual(empty.busy(), [0, 0, 4]);
  const early = page([row('甲', 400)]); early.box.gone = true; early.still.hold(); early.step(16); assert.deepEqual(early.busy(), [0, 0, 4]);
  const see = page([row('甲', 400), row('乙', 900)], { from: 350 });
  see.still.hold(); see.step(16); assert.deepEqual(see.busy(), [1, 1, 4]); see.still.dispose(); assert.deepEqual(see.busy(), [0, 0, 0]);
});

console.log(`stay-put-unit: ${passed} 过 / ${failed} 败`);
process.exitCode = failed ? 1 : 0;
