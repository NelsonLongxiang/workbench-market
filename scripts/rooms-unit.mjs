/**
 * 聊天室的判断，不碰库、不碰网：
 * - 他从房里说的一句，在那个会话的记录里走到哪了（server/src/room-rounds.ts）。记录里混着别处的事：一条一条照真记录的样子摆，看哪几句认得出、哪几轮的收尾带进房里、哪几轮一个字也不带；
 * - 它们收尾时问他的，还剩哪几件在等（server/src/room-asks.ts）。
 * 例句都是现编的。
 *   node scripts/rooms-unit.mjs
 */
import assert from 'node:assert/strict';
import { quoteOf } from '../server/src/closing-words.ts';
import { answeredIn, askedIn, waitingIn } from '../server/src/room-asks.ts';
import { look } from '../server/src/room-rounds.ts';

const checks = [], test = (name, run) => checks.push([name, run]);
const NOW = Date.UTC(2031, 4, 6, 3, 0, 0), REST = 20_000;
const words = (text, more = {}) => [{ type: 'text', text, ...more }];
const he = (seq, text, said, more = {}) => ({ type: 'user/message', seq, time: NOW + seq, from: 'user', ...(said ? { said, speaker: { kind: 'owner' } } : {}), content: words(text), ...more });
const it = (seq, text, steps, more = {}) => ({ type: 'assistant/message', seq, time: NOW + seq, ...(steps ? { steps } : {}), content: words(text), ...more });
const host = (seq, text, from) => ({ type: 'user/message', seq, time: NOW + seq, ...(from ? { from } : {}), content: words(text) });
const net = (seq, task, text = '把清单对一遍') => host(seq, `[A2A direct] (task ${task}) 已验证来源 合成组 from "点检" (routed to 合成房) sent:\n\n${text}`, 'a2a-relay');
const back = (seq, id, task) => net(seq, id, `[A2A receipt] task ${task} 对完了\n{"status":"ready"}`);
const mine = (id, text, more = {}) => ({ id, names: [id], text, base: 0, ...more });
const START = { seq: 0, round: null }, BUSY = { seq: 0, round: { mine: [], net: [] } };
const idle = { state: 'idle' }, working = { state: 'working' };
const see = (events, { from = START, says = [], tasks = [], at = NOW + 60_000, ...more } = {}) => look(from, { events, now: idle, at, ...more }, says, new Set(tasks));
const texts = (list) => list.map((x) => x.text), ids = (list) => list.map((x) => x.id);

test('空着的时候说的一句：到了、做完了，收尾就是回它的', () => {
  const r = see([he(1, '把台账对一遍', 'a'), it(2, '我先看清单', 3), it(3, '对完了，差两行')], { says: [mine('a', '把台账对一遍')] });
  assert.deepEqual([r.got, r.ends, r.firsts, r.over, r.reader], [[{ id: 'a', seq: 1, at: NOW + 1 }], [{ seq: 3, at: NOW + 3, text: '对完了，差两行', cut: false, mine: ['a'], net: [] }], [], [], { seq: 3, round: null }]);
});
test('还在干活：看着像收尾的那一句先不算，下一次从它起再看；后面接着调了工具的就不是', () => {
  const says = [mine('a', '对一遍')], one = see([he(1, '对一遍', 'a'), it(2, '对完了')], { says, now: working });
  assert.deepEqual([one.ends, one.reader], [[], { seq: 1, round: { mine: ['a'], net: [], from: 1 } }]);
  const got = [{ ...says[0], got: true }], more = see([it(2, '对完了', 2), it(5, '真对完了')], { from: one.reader, says: got });
  assert.deepEqual([texts(more.ends), more.reader], [['真对完了'], { seq: 5, round: null }]);
  assert.deepEqual(texts(see([it(2, '对完了')], { from: one.reader, says: got }).ends), ['对完了']);
  for (const now of [undefined, { state: 'stopped', why: 'dialog' }]) assert.deepEqual(see([it(2, '对完了')], { from: one.reader, says: got, now }).ends, [], JSON.stringify(now) ?? '没说');
});
test('又有别的话进来：前面那一句就是收尾，不用等它停下；后面那一轮不是房里的', () => {
  const r = see([he(1, '对一遍', 'a'), it(2, '对完了'), host(3, '<goal_round>第 4 轮</goal_round>', 'goal'), it(4, '别的项目做完了'), it(6, '又一件')], { says: [mine('a', '对一遍')], now: working });
  assert.deepEqual([texts(r.ends), r.reader], [['对完了'], { seq: 5, round: { mine: [], net: [] } }]);
});
test('不是从房里起头的，一个字也不带出来：他在别处说的、定时、目标、别的会话来信、别的队的网络消息', () => {
  const starts = [he(1, '顺手看看库存'), he(1, '顺手看看库存', 'z'), host(1, '[SCHEDULE REMINDER] 到点了', 'schedule'), host(1, '<goal_round>第 2 轮</goal_round>', 'goal'), host(1, '<cross-session-message from-name="盘点">看一下</cross-session-message>', 'peer'),
    net(1, 't9'), back(1, 't8', 't9'), host(1, 'background job j-1 (exit 0)', 'tool-jobs')];
  for (const first of starts) for (const now of [idle, working]) {
    const r = see([first, it(2, '看过了', 2), it(3, '库存少两件')], { says: [mine('a', '对一遍')], tasks: ['t1'], now });
    assert.deepEqual([r.got, r.ends, r.firsts, r.over, r.stuck], [[], [], [], [], undefined], JSON.stringify(first));
  }
  assert.deepEqual(see([it(2, '接着上一段说的', 1), it(3, '说完了')]).ends, [], '一上来就是它在说');
});
test('插进它手上的一轮：接着说的头一句先摆出来，这一轮的收尾也算回他', () => {
  const says = [mine('a', '几点能好')], r = see([he(1, '几点能好', 'a'), it(2, '大约五点', 2), it(3, '第三步好了', 4), it(9, '都做完了')], { from: BUSY, says });
  assert.deepEqual([r.firsts.map((x) => [x.text, x.mine]), r.ends.map((x) => [x.text, x.mine])], [[['大约五点', ['a']]], [['都做完了', ['a']]]]);
  // 头一句就是收尾的，只摆一次
  assert.deepEqual([texts(see([he(1, '几点能好', 'a'), it(2, '大约五点')], { from: BUSY, says }).firsts), texts(see([he(1, '几点能好', 'a'), it(2, '大约五点')], { from: BUSY, says }).ends)], [[], ['大约五点']]);
  // 看着像收尾、后来又接着说的：那一句是头一句，不重复给
  const one = see([he(1, '几点能好', 'a'), it(2, '大约五点')], { from: BUSY, says, now: working }), two = see([it(2, '大约五点'), it(3, '做完了')], { from: one.reader, says: [{ ...says[0], got: true }] });
  assert.deepEqual([texts(one.firsts), texts(two.firsts), texts(two.ends)], [[], ['大约五点'], ['做完了']]);
  // 空着的时候说的，是它起的头：半路说的不摆，只等收尾
  assert.deepEqual(see([he(1, '几点能好', 'a'), it(2, '大约五点', 2), it(3, '好了')], { says }).firsts, []);
});
test('一轮里他说了几句：一个收尾回这几句', () => {
  const says = [mine('a', '先看甲'), mine('b', '再看乙')], r = see([he(1, '先看甲', 'a'), it(2, '看甲', 1), he(3, '再看乙', 'b'), it(4, '乙也看', 1), it(6, '都看了')], { says });
  assert.deepEqual([ids(r.got), r.ends.map((x) => x.mine), r.firsts.map((x) => [x.text, x.mine])], [['a', 'b'], [['a', 'b']], [['乙也看', ['b']]]]);
});
test('按编号认：换过编号送进去的也认得；编号是别处的，字一样也不算', () => {
  assert.deepEqual(ids(see([he(1, '接着做', 'a-2')], { says: [mine('a', '接着做', { names: ['a', 'a-2'] })] }).got), ['a']);
  assert.deepEqual(see([he(1, '接着做', 'z')], { says: [mine('a', '接着做')] }).got, []);
});
test('没写编号的照字认：一模一样、并在一条里的整行、末尾添了括号、太长只给了开头；说之前的、像一半的都不算', () => {
  const says = [mine('a', '接着做'), mine('b', '第一行\n第二行')], got = (text, more, list = says) => ids(see([he(5, text, undefined, more)], { says: list }).got);
  assert.deepEqual([got('接着做'), got('接着做\n第一行\n第二行'), got('接着做（本人从网页发来）'), got('第一行\n第二行 （本人从网页发来）'), got('[来源：某某市场 · 委托 · 合成属主 · 直接送] 接着做')], [['a'], ['a', 'b'], ['a'], ['b'], ['a']]);
  assert.deepEqual([got('接着做吧'), got('第二行'), got('先别接着做'), got('接着做', {}, [mine('a', '接着做', { base: 5 })])], [[], [], [], []]);
  assert.deepEqual(got('第一行', { content: words('第一行', { cut: true }) }), ['b']);
  // 连着说了两遍一样的：来了一条，只算先说的那一句
  assert.deepEqual([got('接着做', {}, [mine('a', '接着做'), mine('b', '接着做')]), got('接着做\n接着做', {}, [mine('a', '接着做'), mine('b', '接着做')])], [['a'], ['a', 'b']]);
  // 是别人说的，字一样也不算
  for (const more of [{ from: 'schedule' }, { from: 'peer' }, { from: 'a2a-relay' }, { speaker: { kind: 'agent' } }, { speaker: { kind: 'owner', via: '某某' } }]) assert.deepEqual(got('接着做', more), [], JSON.stringify(more));
});
test('网络上这间房的事：交给它的、它交出去有了回执的，收尾带进来，写明是哪一件起的头', () => {
  const r = see([net(1, 't1'), it(2, '在对', 2), it(3, '对完了'), back(4, 't7', 't2'), it(5, '两边都齐了，要不要发？')], { tasks: ['t1', 't2'] });
  assert.deepEqual(r.ends.map((x) => [x.text, x.mine, x.net]), [['对完了', [], [{ task: 't1' }]], ['两边都齐了，要不要发？', [], [{ task: 't2', back: true }]]]);
  assert.deepEqual([r.got, r.firsts, r.strangers], [[], [], []]);
});
test('网络的事插进别处的一轮：分不清后面说的是哪一件，不带', () => {
  assert.deepEqual(see([net(1, 't1'), it(2, '对完了')], { from: BUSY, tasks: ['t1'] }).ends, []);
  // 反过来：房里网络起头的一轮，半路进来了别处的事
  for (const other of [he(3, '顺手看看库存'), net(3, 't9'), host(3, '[SCHEDULE REMINDER] 到点了', 'schedule')]) assert.deepEqual(see([net(1, 't1'), it(2, '在对', 2), other, it(4, '说完了')], { tasks: ['t1'] }).ends, [], JSON.stringify(other));
  // 他在房里说的那一句还等着，照旧给
  assert.deepEqual(texts(see([he(1, '对一遍', 'a'), it(2, '在对', 2), host(3, '[SCHEDULE REMINDER] 到点了', 'schedule'), it(4, '说完了')], { says: [mine('a', '对一遍')] }).ends), ['说完了']);
});
test('宿主随着一轮塞进去的不算另起一轮', () => {
  for (const note of [host(2, 'Time sampled while preparing turn 3', 'runtime-context'), host(2, '摘要', 'compact-checkpoint'), host(2, '<system-reminder>41%</system-reminder>'), host(2, '[model changed: workshop/pump-3]'), host(2, '/usage', 'command'), host(2, '额度用了 41%', 'host')]) {
    assert.deepEqual(texts(see([net(1, 't1'), note, it(3, '对完了')], { tasks: ['t1'] }).ends), ['对完了'], JSON.stringify(note));
    assert.deepEqual(texts(see([{ ...note, seq: 1 }, net(2, 't1'), it(3, '对完了')], { tasks: ['t1'] }).ends), ['对完了'], JSON.stringify(note));
  }
});
test('他在窗口里打给程序的命令：不算他在房间外面说了话；点名叫的技能做出来的，不带进房里', () => {
  const r = see([host(1, '/pack 蓝箱子', 'command'), it(2, '在装', 2), it(3, '蓝箱子装好了')], { says: [mine('a', '/pack 蓝箱子')] });
  assert.deepEqual([r.got, r.ends, r.firsts, r.outside], [[], [], [], []]);
  // 他那句的收尾已经说完了才打的命令：照样算说完了
  assert.deepEqual(texts(see([he(1, '对一遍', 'a'), it(2, '对完了'), host(3, '/usage', 'command')], { says: [mine('a', '对一遍')], now: working }).ends), ['对完了']);
});
test('来历是人写的，抄着网络消息的开头，不当网络送来的', () => {
  const r = see([{ ...net(1, 't1'), from: 'user' }, it(2, '看到了')], { tasks: ['t1'] });
  assert.deepEqual([r.ends, r.strangers], [[], []]);
});
test('不认得的编号报出来：账上读到以后，照原来的地方再看一遍就认得', () => {
  const events = [net(1, 't5'), it(2, '对完了')], r = see(events), again = see(events, { tasks: ['t5'] });
  assert.deepEqual([r.ends, r.strangers, texts(again.ends), again.strangers], [[], ['t5'], ['对完了'], []]);
  assert.deepEqual(see([back(1, 't7', 't2')]).strangers, ['t2']);
});
test('有人停了这一轮：没有收尾；停之前那半句不当收尾；后面的不是房里的', () => {
  const r = see([he(1, '对一遍', 'a'), it(2, '我先看'), host(3, '[Request interrupted by user for tool use]', 'user'), it(4, '别处的')], { says: [mine('a', '对一遍')] });
  assert.deepEqual([r.ends, r.over], [[], [{ mine: ['a'], why: 'stopped', at: NOW + 3 }]]);
});
test('他从市场停了这一轮：停的那一刻开着的才算，写没做完；停之前那半句照常摆，不当收尾', () => {
  const says = [mine('a', '对一遍')], halts = [{ seq: 2, at: NOW + 50 }], stopped = [{ mine: ['a'], why: 'stopped', at: NOW + 50 }], half = [he(1, '对一遍', 'a'), it(2, '对了前三行')];
  const r = see(half, { says, halts });
  assert.deepEqual([texts(r.ends), r.firsts.map((x) => [x.text, x.mine]), r.over, r.stuck, r.reader.round], [[], [['对了前三行', ['a']]], stopped, undefined, null]);
  // 说完就停，它一个字还没说
  const at_once = see([he(1, '对一遍', 'a')], { says, halts: [{ seq: 1, at: NOW + 50 }] });
  assert.deepEqual([at_once.over, at_once.firsts, ids(at_once.got)], [stopped, [], ['a']]);
  // 那台还没说歇下：下一次再认，那时许已经往后看过了
  const going = see([...half, it(3, '第四行', 1)], { says, halts, now: working }), got = [{ ...says[0], got: true }];
  assert.deepEqual([going.over, see([], { from: going.reader, says: got, halts }).over], [[], stopped]);
  for (const now of [{ state: 'stopped', why: 'interrupted' }, { state: 'stopped', why: 'limit' }]) assert.deepEqual([see(half, { says, halts, now }).over, see(half, { says, halts, now }).stuck], [stopped, undefined]);
});
test('停过的不连累别的几轮：停以前就完了的照旧是回执；停以后又说的、别处又起的头，照旧等它收尾', () => {
  const says = [mine('a', '先看甲'), mine('b', '再看乙')], done = [he(1, '先看甲', 'a'), it(2, '甲看了')], at = NOW + 50, over = (r) => r.over.map((x) => [x.mine, x.why, x.at]);
  // 房里那一轮早完了，停的是他在别处起的那一轮
  const before = see([...done, he(3, '顺手看看库存'), it(4, '看了一半')], { says: says.slice(0, 1), halts: [{ seq: 4, at }] });
  assert.deepEqual([texts(before.ends), before.firsts, before.over], [['甲看了'], [], []]);
  // 停了第一轮，接着又说一句：后一句照常有收尾
  const after = see([...done, he(3, '再看乙', 'b'), it(4, '乙看了')], { says, halts: [{ seq: 2, at }] });
  assert.deepEqual([texts(after.ends), after.ends[0].mine, texts(after.firsts), over(after)], [['乙看了'], ['b'], ['甲看了'], [[['a'], 'stopped', at]]]);
  // 后一轮里他又插了一句，它先回了半句：还是照常有收尾
  const steered = see([...done, he(3, '再看乙', 'b'), it(4, '在看乙', 1), he(5, '也看丙', 'c'), it(6, '丙也看', 1), it(7, '都看了')], { says: [...says, mine('c', '也看丙')], halts: [{ seq: 2, at }] });
  assert.deepEqual([texts(steered.ends), steered.ends[0]?.mine, over(steered)], [['都看了'], ['b', 'c'], [[['a'], 'stopped', at]]]);
  // 停下以后自己又动起来的（目标、排着的别处的话）：前一轮还是停了的
  for (const next of [host(3, '<goal_round>2</goal_round>', 'goal'), host(3, '[Request interrupted by user]', 'user')]) assert.deepEqual([see([...done, next, it(4, '又做了些', 1)], { says: says.slice(0, 1), halts: [{ seq: 2, at }], now: working }).over, texts(see([...done, next, it(4, '别处的')], { says: says.slice(0, 1), halts: [{ seq: 2, at }] }).ends)], [[{ mine: ['a'], why: 'stopped', at }], []]);
  // 一前一后停了两轮，一口气看：各算各的
  assert.deepEqual(over(see([...done, he(3, '再看乙', 'b'), it(4, '乙看了一半')], { says, halts: [{ seq: 2, at }, { seq: 4, at: at + 9 }] })), [[['a'], 'stopped', at], [['b'], 'stopped', at + 9]]);
  // 那台答得慢，只知道停在 since 和 seq 之间：中间没有另起一轮的，照旧写停了；又起了一轮的说不准，哪一轮都不写，后一轮照常有收尾
  const wide = (events, since, seq) => { const r = see(events, { says, halts: [{ since, seq, at }] }); return [over(r), r.ends.at(-1)?.mine ?? null]; };
  assert.deepEqual([wide(done, 1, 2), wide([...done, he(3, '再看乙', 'b'), it(4, '乙看了')], 2, 2), wide([...done, he(3, '再看乙', 'b'), it(4, '乙看了')], 2, 4), wide(done, 0, 2)],
    [[[[['a'], 'stopped', at]], null], [[[['a'], 'stopped', at]], ['b']], [[], ['b']], [[], ['a']]]);
  // 中间进来的那一句，看着像插进手上这一轮的也一样：许是停了以后才轮到它。他的、网络送来的、他在别处说的，都分不出；停之前就进来了的分得出
  const half = [he(1, '先看甲', 'a'), it(2, '甲看了一半', 1)];
  for (const [next, whose] of [[he(3, '再看乙', 'b'), ['a', 'b']], [net(3, 't1'), ['a']], [he(3, '顺手看看库存'), ['a']]]) {
    const wider = (since, seq) => { const r = see([...half, next, it(4, '都看了')], { says, tasks: ['t1'], halts: [{ since, seq, at }] }); return [over(r), texts(r.ends)]; };
    assert.deepEqual([wider(2, 4), wider(2, 3), wider(3, 4)], [[[], ['都看了']], [[], ['都看了']], [[[whose, 'stopped', at]], []]], whose.join());
    assert.deepEqual(over(see([...half, next, it(4, '又看了些', 1)], { says, tasks: ['t1'], halts: [{ seq: 4, at }] })), [[whose, 'stopped', at]], '按准了的照旧');
  }
  // 随着来的报时、压缩后的摘要不算话：照旧写停了
  assert.deepEqual(over(see([...half, host(3, '<system-reminder>10:00</system-reminder>'), it(4, '又看了些', 1)], { says, halts: [{ since: 2, seq: 4, at }] })), [[['a'], 'stopped', at]]);
  // 别处正忙着的那一轮被停了，他才说的：不是这一句停了
  const later = see([he(5, '先看甲', 'a'), it(6, '甲看了')], { from: { seq: 4, round: { mine: [], net: [] } }, says: says.slice(0, 1), halts: [{ seq: 4, at }] });
  assert.deepEqual([texts(later.ends), later.over], [['甲看了'], []]);
  // 网络交给它的那件：停了没有他的话要写，那半句也不当回执
  const task = see([net(1, 't1'), it(2, '对了一半')], { tasks: ['t1'], halts: [{ seq: 2, at }] });
  assert.deepEqual([task.ends, task.firsts.map((x) => x.net), task.over], [[], [[{ task: 't1' }]], []]);
});
test('停在半路：写明为什么，接着做了照样等它收尾', () => {
  const says = [mine('a', '对一遍')], one = see([he(1, '对一遍', 'a'), it(2, '在对', 2)], { says, now: { state: 'stopped', why: 'limit' } });
  assert.deepEqual([one.stuck, one.over, one.reader.round], [{ mine: ['a'], why: 'limit' }, [], { mine: ['a'], net: [], from: 1 }]);
  // 停得再久也还等着
  const later = see([], { from: one.reader, now: { state: 'stopped', why: 'limit' }, at: NOW + 3_600_000 });
  assert.deepEqual([later.stuck?.why, later.over, later.reader.round], ['limit', [], { mine: ['a'], net: [], from: 1 }]);
  const done = see([host(3, 'background job j-1 (exit 0)', 'tool-jobs'), it(4, '对完了')], { from: later.reader });
  assert.deepEqual([texts(done.ends), done.stuck], [['对完了'], undefined]);
  // 弹着框、在干活的不是停了
  for (const now of [working, { state: 'stopped', why: 'dialog' }, undefined]) assert.equal(see([he(1, '对一遍', 'a')], { says, now }).stuck, undefined);
});
test('做完了一句话也没留：停稳二十秒才算，刚送到、还没动起来的不算', () => {
  const says = [mine('a', '对一遍')], one = see([he(1, '对一遍', 'a')], { says, at: NOW }), from = one.reader;
  assert.deepEqual([one.over, from], [[], { seq: 1, round: { mine: ['a'], net: [], from: 1 }, still: NOW }]);
  assert.deepEqual([see([], { from, at: NOW + REST - 1 }).over, see([], { from, at: NOW + REST - 1 }).reader], [[], from]);
  assert.deepEqual([see([], { from, at: NOW + REST }).over, see([], { from, at: NOW + REST }).reader], [[{ mine: ['a'], why: 'quiet', at: NOW }], { seq: 1, round: null }]);
  // 中间动过的，重新算起
  assert.deepEqual(see([], { from: see([], { from, now: working, at: NOW + REST }).reader, at: NOW + REST + 1 }).over, []);
  assert.deepEqual(see([it(2, '在对', 1)], { from, at: NOW + REST + 1 }).over, []);
});
test('别处的一轮停稳了就算完：后面网络送来的房里的事，是新起的头', () => {
  const from = see([he(1, '顺手看看库存')], { at: NOW }).reader, rested = see([], { from, at: NOW + REST }).reader;
  assert.deepEqual([rested, texts(see([net(2, 't1'), it(3, '对完了')], { from: rested, tasks: ['t1'] }).ends)], [{ seq: 1, round: null }, ['对完了']]);
  const stopped = see([], { from: see([he(1, '顺手看看库存')], { at: NOW, now: { state: 'stopped', why: 'limit' } }).reader, at: NOW + REST, now: { state: 'stopped', why: 'limit' } });
  assert.deepEqual(stopped.reader, { seq: 1, round: null });
});
test('那个会话的记录重新开始了：到过它眼前、还没收尾的，写明等不到了；没到的接着等，只认编号', () => {
  const says = [mine('a', '对一遍', { got: true }), mine('b', '接着做')];
  const r = see([it(1, '新的一段', 1), he(2, '接着做', 'b'), it(3, '好了')], { from: { seq: 900, round: { mine: ['a'], net: [] } }, says, anew: true });
  assert.deepEqual([r.over, ids(r.got), texts(r.ends), r.reader.seq], [[{ mine: ['a'], why: 'anew', at: NOW + 60_000 }], ['b'], ['好了'], 3]);
  assert.deepEqual(see([he(2, '接着做')], { from: { seq: 900, round: null }, says, anew: true }).got, []);
});
test('他在房间外面说过话的时刻：人说的算，替他说的、程序写的不算', () => {
  const at = (...events) => see(events).outside.map((x) => x.text);
  assert.deepEqual(at(he(1, '改成四号'), he(2, '好', 'z'), { ...he(3, '替他说的'), speaker: { kind: 'owner', via: '某某' } }, { ...he(4, '智能体说的'), speaker: { kind: 'agent' } }, host(5, '<system-reminder>41%</system-reminder>', 'user'), host(6, '【帮我盯】停了', 'user'), host(7, '[来源：某某] 好', 'a2a-owner-proxy'), { ...he(8, '同事说的'), speaker: { kind: 'colleague' } }), ['改成四号', '好', '同事说的']);
  assert.deepEqual(see([he(1, '对一遍', 'a')], { says: [mine('a', '对一遍')] }).outside, []);
});
test('那台的钟快了：时刻不晚于读的这一刻', () => {
  const r = see([he(1, '对一遍', 'a', { time: NOW + 9e6 }), it(2, '好了', 0, { time: undefined })], { says: [mine('a', '对一遍')], at: NOW + 5 });
  assert.deepEqual([r.got[0].at, r.ends[0].at], [NOW + 5, NOW + 5]);
});
test('看过的不再看：同一段又给了一遍，什么也不多', () => {
  const events = [he(1, '对一遍', 'a'), it(2, '好了')], one = see(events, { says: [mine('a', '对一遍')] }), two = see(events, { from: one.reader, says: [] });
  assert.deepEqual([two.got, two.ends, two.outside, two.reader], [[], [], [], one.reader]);
});
test('一段一段看，和一口气看，结果一样', () => {
  const says = [mine('a', '先看甲'), mine('b', '再看乙')], tasks = ['t1', 't2'];
  const events = [he(1, '先看甲', 'a'), it(2, '看甲', 1), he(3, '再看乙', 'b'), it(4, '乙也看', 1), it(6, '都看了'), host(7, '<goal_round>2</goal_round>', 'goal'), it(8, '别处的', 1), it(9, '别处的收尾'), net(10, 't1'), it(11, '对着', 2), it(13, '对完了'), back(14, 't7', 't2'), it(15, '齐了')];
  const all = see(events, { says, tasks });
  for (let size = 1; size <= events.length; size++) {
    let from = START, open = says;
    const sum = { got: [], ends: [], firsts: [], over: [] };
    for (let n = 0; n < events.length; n += size) {
      const last = n + size >= events.length, r = see(events.filter((e) => e.seq > from.seq && events.indexOf(e) < n + size), { from, says: open, tasks, now: last ? idle : working });
      for (const k of Object.keys(sum)) sum[k].push(...r[k]);
      open = open.map((m) => (r.got.some((g) => g.id === m.id) ? { ...m, got: true } : m));
      from = r.reader;
    }
    assert.deepEqual([sum.got, sum.ends, sum.firsts, sum.over, from], [all.got, all.ends, all.firsts, all.over, all.reader], `一次 ${size} 条`);
  }
});

// —— 还有哪几件在等他 ——

const MIN = 60_000, HOUR = 60 * MIN;
const end = (id, at, text, more = {}) => ({ id, by: 's1', at: NOW + at, text, ...more }), said = (re, at, text) => ({ re, at: NOW + at, text });
const waits = (closings, answers = [], now = NOW + HOUR) => waitingIn(closings, answers, now).map((a) => [a.id, a.ask, ...(a.part ? [a.replies.map((r) => r.text)] : [])]);
/** 点了现成的回答，发出去的样子：引的是写着它的那一句 */
const click = (text, pick) => { const { replies } = askedIn({ text }), r = replies.find((x) => x.text === pick); return `「${quoteOf(r.says)}」：${pick}`; };
const LOCK = '备件柜的旧锁要不要换？', BELT = '三号线的皮带哪天换？', TWO = '两件要你定：\n1. 月底再排一版。同意就回「再排」\n2. 夜班加一个人。同意就回「加人」';

test('收尾问了他，就挂着；他回了那一件才去掉，叫它说说做到哪了不算回；没在问的收尾不挂', () => {
  assert.deepEqual(waits([end('e1', 1, `清点完了。${LOCK}`), end('e2', 2, '归好档了，一共 12 份。')]), [['e1', LOCK]]);
  assert.deepEqual([waits([end('e1', 1, LOCK)], [said('e1', 5, '换')]), waits([end('e1', 1, LOCK)], [said('e1', 5, '说说做到哪了、卡在哪')]), waits([end('e1', 1, LOCK)], [said('e9', 5, '换')])], [[], [['e1', LOCK]], [['e1', LOCK]]]);
});
test('写着两件的，点了一件只去掉那一件；自己打字回的，两件都算回了', () => {
  const two = end('e1', 1, TWO), first = waits([two], [said('e1', 5, click(TWO, '再排'))]);
  assert.deepEqual(first, [['e1', '2. 夜班加一个人。同意就回「加人」', ['加人']]]);
  assert.deepEqual([waits([two], [said('e1', 5, click(TWO, '再排')), said('e1', 6, click(TWO, '加人'))]), waits([two], [said('e1', 5, `${click(TWO, '加人')}\n${click(TWO, '再排')}`)]), waits([two], [said('e1', 5, '都行，你看着办')])], [[], [], []]);
});
test('同一位又问了一遍，只留后一次；列全了的单子顶掉零散问的；说不用定了的收回；别的一位问的不受影响', () => {
  const was = end('e1', 1, LOCK), other = end('o1', 2, LOCK, { by: 's2' });
  assert.deepEqual(waits([was, other, end('e2', 3, `还等你一句：${LOCK}`)]).map(([id]) => id), ['o1', 'e2']);
  assert.deepEqual(waits([was, end('e2', 3, LOCK)], [said('e2', 5, '换')]), [], '回了后一次，前一次也不再提');
  assert.deepEqual(waits([was, other, end('e2', 3, BELT)]).map(([id]) => id), ['e1', 'o1', 'e2'], '另一件');
  assert.deepEqual(waits([was, other, end('e2', 3, `等你定的两件：\n1. 皮带周五换。同意就回「周五换」\n2. 垫片先不订。同意就回「先不订」`)]).map(([id]) => id), ['o1', 'e2'], '列全了的');
  assert.deepEqual(waits([was, other, end('e2', 3, '备件柜的旧锁要不要换，不用你定了，库里有新的。')]).map(([id]) => id), ['o1']);
});
test('别的智能体交给它做的那一轮，话里的「你」是那个智能体：写明属主的才算；照回执接着说的算', () => {
  assert.deepEqual([waits([end('e1', 1, LOCK, { agents: true })]), waits([end('e1', 1, '备件柜的旧锁要不要换，请属主定。', { agents: true })]).length, waits([end('e1', 1, LOCK, { agents: false })]).length], [[], 1, 1]);
});
test('只有开头的一段：在问他就挂着，能点的回答一个都不给', () => {
  assert.deepEqual([askedIn({ text: TWO }).replies.map((r) => r.text), askedIn({ text: TWO, cut: true }).replies, waits([end('e1', 1, TWO, { cut: true })]).length], [['再排', '加人'], undefined, 1]);
});
test('「当前任务」那四行不看；顺带提一句的摆两天半，明白问的摆两周', () => {
  assert.deepEqual(waits([end('e1', 1, '归好了。\n\n【当前任务】\n做成什么样：台账对齐\n做到哪：对到九月\n下一步：要不要接着对十月？\n能动什么：只动副本')]), []);
  const aside = end('e1', 1, '柜子先空着，你点头后我再动。'), day = 24 * HOUR;
  assert.deepEqual([waits([aside], [], NOW + 2 * day).length, waits([aside], [], NOW + 3 * day).length, waits([end('e2', 1, LOCK)], [], NOW + 13 * day).length, waits([end('e2', 1, LOCK)], [], NOW + 15 * day).length], [1, 0, 1, 0]);
});
test('他在房间外面回过的：自己打的字，那以前问的都算答过了，打的是什么不留；点的现成回答只答那一件，在房里再答另一件就都完了', () => {
  const two = end('e1', 1, TWO);
  assert.deepEqual([answeredIn(two, '都行，合成暗语乙'), answeredIn(two, '先别动，等我看完'), answeredIn(end('e1', 1, '归好了。'), '好'), answeredIn(two, '「备件订哪一家？」：订甲家')], [{ moved: '', over: true }, undefined, undefined, undefined]);
  const one = answeredIn(two, `${click(TWO, '再排')}\n「别处问的一件？」：好`), half = { ...two, moved: one.moved };
  assert.deepEqual([one, waits([half])], [{ moved: click(TWO, '再排'), over: false }, [['e1', '2. 夜班加一个人。同意就回「加人」', ['加人']]]], '别处那一件的字不留');
  assert.deepEqual([answeredIn(half, click(TWO, '再排')), answeredIn(half, click(TWO, '加人')), waits([half], [said('e1', 5, click(TWO, '加人'))]), waits([{ ...two, over: true }])], [undefined, { moved: `${click(TWO, '再排')}\n${click(TWO, '加人')}`, over: true }, [], []]);
});

let bad = 0;
for (const [name, run] of checks) {
  try { run(); console.log(`✓ ${name}`); } catch (e) { bad++; console.log(`✗ ${name}\n${String(e.message).slice(0, 1200)}`); }
}
console.log(`rooms-unit: ${checks.length - bad} 过 / ${bad} 败`);
process.exit(bad ? 1 : 0);
