/**
 * 会话用平常的话问过他、他还没答的几件（web/src/owner-asks.ts）：问了就挂上，他答了才撤，它自己收回的也撤；别的会话替他答的，写明是谁、怎么答的；
 * 在全景、窗口里答过的马上不再提；浏览器里只存编号和时刻，刷新以后照编号读回来；几时该去看它又说了什么。
 * 例句都是现编的，每一条规矩配一个该撤的、一个差一点不该撤的。
 *   node scripts/owner-asks-unit.mjs
 */
import assert from 'node:assert/strict';
import { asksText, due, follow, lostSeqs, newer, NOTHING, noteSaid, parseAsks, recall, settles, watched, withAsks } from '../web/src/owner-asks.ts';
import { allRows, answerable, letAsk, letGo, needsOf, noteReplied, PHRASES, stillAsked, withSeen } from '../web/src/sessions-view.ts';
import { askIn, stillOpen } from '../server/src/closing-words.ts';
import { replyText } from '../web/src/todo-view.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e.message).split('\n').slice(0, 16).join('\n    ')); }
}
/** 看的人自己的钟：12 月 24 日几点几分 */
const at = (h, m = 0, d = 24) => new Date(2026, 11, d, h, m).getTime(), HOUR = 3_600_000, NOW = at(20);
const event = (type, seq, time, text, more) => ({ type, seq, time, content: [{ type: 'text', text }], ...more });
/** 他自己说的、它说的、别的会话说的、定时叫它的 */
const he = (seq, time, text) => event('user/message', seq, time, text, { from: 'user' }), it = (seq, time, text, more) => event('assistant/message', seq, time, text, more);
const other = (seq, time, text, name = '甲') => event('user/message', seq, time, `[A2A direct] (task t) 已验证来源 http://a.example:1 from "${name}" (routed to 乙) sent:\n\n${text}`, { from: 'a2a-relay' });
const timer = (seq, time) => event('user/message', seq, time, '看一眼甲表', { from: 'schedule' });
/** 他让对这个窗口说话的那个智能体说的：最前面那一行是那台固定接的 */
const planner = (seq, time, text) => event('user/message', seq, time, `（智能体「合成策划」发来的，不是属主本人说的；要属主点头的事，等属主本人。）\n\n${text}`, { speaker: { kind: 'agent', name: '合成策划' } });
const STOP = '三号泵今晚停不停？', BUY = '四号的备件订哪一家？', WHO = '巡检报告要不要发给班组长？';
const TWO = '两件要你定：\n1. 三号泵今晚停两小时。同意就回「今晚停」\n2. 四号泵的保养往后挪。同意就回「周五做」', ELSE = '两件要你定：\n1. 垫片今天就下单。同意就回「今天下」\n2. 八月的图纸作废。同意就回「作废」';
const see = (...events) => follow(NOTHING, events, true), open = (w) => w.open.map((a) => a.ask);

console.log('一、跟着两边说的话');
test('问了就挂上：后来定时的、别的会话叫它做了别的，又说了一堆，还在；他说了一句，才撤', () => {
  const asked = [he(1, at(9), '看一下三号泵'), it(2, at(9, 5), STOP)], after = [timer(3, at(10)), it(4, at(10, 1), '八台都正常。'), other(5, at(11), '钥匙放哪了'), it(6, at(11, 1), '在二号柜。')];
  assert.deepEqual(open(see(...asked)), [STOP]);
  assert.deepEqual(open(see(...asked, ...after)), [STOP]);
  assert.deepEqual(open(see(...asked, ...after, he(7, at(12), '停'))), []);
  // 分几次看，和一次看完是一样的；看过的不再算一遍
  assert.deepEqual(follow(see(...asked), [...asked, ...after], true), see(...asked, ...after));
  assert.deepEqual([see(...asked, ...after).seq, see(...asked, ...after).time, see().seq], [6, at(11, 1), -1]);
  // 问的是叫它做事的那个会话；从半截又看一遍，不会当成是问他
  const others = [other(1, at(9), '三号泵停了吗'), it(2, at(9, 5), '你那边今晚停不停？'), timer(3, at(10)), it(4, at(10, 1), '八台都正常。')];
  assert.deepEqual(follow(see(...others), others.slice(1), true), see(...others));
});
test('叫它说说做到哪、先别动，不是答；按了停、宿主塞进来的几样、他打给程序的命令，不是他说的话', () => {
  const asked = [he(1, at(9), '看一下三号泵'), it(2, at(9, 5), STOP)];
  for (const more of [{}, { speaker: { kind: 'owner', name: '甲' } }]) { const typed = { ...he(3, at(10), '/goal 停三号泵'), from: 'command', ...more }; assert.deepEqual([open(see(...asked, typed)), settles(typed)], [[STOP], false]); }
  for (const text of [PHRASES[2], PHRASES[3], `${PHRASES[3]}。`, '[Request interrupted by user for tool use]', '<system-reminder>context: 41% used</system-reminder>']) assert.deepEqual([open(see(...asked, he(3, at(10), text))), settles(he(3, at(10), text))], [[STOP], false], text);
  for (const text of ['停', PHRASES[0], PHRASES[1], '先别动四号，三号停']) assert.deepEqual([open(see(...asked, he(3, at(10), text))), settles(he(3, at(10), text))], [[], true], text);
  assert.ok(!settles(other(3, at(10), '停')) && !settles(it(3, at(10), '停')), '别的会话说的、它自己说的');
});
test('一样的又问一遍，只留后一次；问的是两件，两件都在；列全了的那张单子，顶掉以前零散问的；顺带提一句的，有新的就不留', () => {
  const go = (...texts) => see(he(1, at(8), '都看一下'), ...texts.map((text, n) => it(n + 2, at(9, n), text)));
  assert.deepEqual(open(go(STOP, BUY)), [STOP, BUY]);
  assert.deepEqual(go(STOP, BUY, `${STOP}备件齐了。`).open.map((a) => [a.ask, a.seq]), [[BUY, 3], [`${STOP}备件齐了。`, 4]]);
  assert.deepEqual(open(go(STOP, BUY, '还在等你定的一件：巡检报告发不发。')), ['还在等你定的一件：巡检报告发不发。']);
  // 两次都只写「选哪家？」：前面说的是两件的，两件都在；是同一件的，只留后一次
  const seal = '密封圈两家都报了价，近的那家贵 3%。', belt = '传送带要换新的，三家的样品都到了。';
  assert.deepEqual(go(`${seal}\n\n选哪家？`, `${belt}\n\n选哪家？`).open.map((a) => a.about), [seal, belt]);
  assert.deepEqual(go(`${seal}\n\n选哪家？`, `${seal}\n\n选哪家？`).open.map((a) => [a.about, a.seq]), [[seal, 3]]);
  assert.deepEqual(open(go('五台都排好了，你点头后我再动。', BUY)), [BUY]);
  assert.deepEqual(open(go(BUY, '五台都排好了，你点头后我再动。')), [BUY, '五台都排好了，你点头后我再动。']);
});
test('它自己收回的撤掉，说的是哪一件就撤哪一件；还接着做的、做到一半说的一句不算收尾', () => {
  const asked = [he(1, at(8), '都看一下'), it(2, at(9), STOP), it(3, at(9, 1), BUY)];
  assert.deepEqual(open(see(...asked, it(4, at(10), '三号泵今晚停不停，不用你定了：班组改到明早。'))), [BUY]);
  assert.deepEqual(open(see(...asked, it(4, at(10), '巡检报告发不发，不用你定了。'))), [STOP, BUY]);
  assert.deepEqual(open(see(he(1, at(8), '都看一下'), it(2, at(9), STOP, { steps: 3 }))), [], '说完又接着做了，不是收尾');
});
test('别的会话叫它做的那一轮，话里的「你」是那个会话，写明属主的才算；定时叫的算；开在自己窗口里的，话都是对他说的', () => {
  const round = (text, dsh = true) => follow(NOTHING, [other(1, at(9), '三号泵的事你看着办'), it(2, at(9, 5), text)], dsh);
  assert.deepEqual([open(round(STOP)), open(round(STOP, false)), open(see(timer(1, at(9)), it(2, at(9, 5), STOP)))], [[], [STOP], [STOP]]);
  assert.deepEqual(round('三号泵今晚停不停，请属主定。').open.map((a) => [a.ask, a.agent]), [['三号泵今晚停不停，请属主定。', true]]);
  // 他叫它做的，别的会话半途插了一句，还是他那一轮；收过尾以后再来的，另算一轮
  assert.deepEqual(open(see(he(1, at(8), '看一下三号泵'), other(2, at(8, 1), '快一点'), it(3, at(9), STOP))), [STOP]);
  assert.deepEqual(open(see(he(1, at(8), '看一下三号泵'), it(2, at(8, 1), '看过了，都正常。'), other(3, at(8, 2), '再看一眼'), it(4, at(9), STOP))), []);
});
test('他让说话的那个智能体在窗口里开头的一轮，收尾问的是它，写明属主的才算；他自己开头的、别的会话来信开头的，照旧', () => {
  const window = (...events) => follow(NOTHING, events, false), TELL = '三号泵的事你看着办', PLEASE = '三号泵今晚停不停，请属主定。';
  assert.deepEqual(open(window(planner(1, at(9), TELL), it(2, at(9, 5), STOP))), []);
  assert.deepEqual(window(planner(1, at(9), TELL), it(2, at(9, 5), PLEASE)).open.map((a) => [a.ask, a.agent]), [[PLEASE, true]]);
  // 他叫它做的，它半途插了一句，还是他那一轮；收过尾以后它再说的，另算一轮；他又开了口，话又是对他说的
  const his = [he(1, at(8), '看一下三号泵'), planner(2, at(8, 1), '快一点'), it(3, at(9), STOP)];
  assert.deepEqual(open(window(...his)), [STOP]);
  assert.deepEqual(open(window(...his, planner(4, at(9, 1), '四号也看'), it(5, at(9, 5), BUY))), [STOP]);
  assert.deepEqual(open(window(planner(1, at(8), TELL), he(2, at(8, 1), '先看四号'), it(3, at(9), BUY))), [BUY]);
  assert.deepEqual(open(window(planner(1, at(8), TELL), it(2, at(8, 5), '看过了。'), other(3, at(8, 6), '备件呢'), it(4, at(9), BUY))), [BUY], '别的会话来信开头的');
  // 刷新以后接着看：这一轮是它开的头，还记着
  const half = { ...window(planner(1, at(9), TELL)), at: at(12), looked: NOW, rested: true }, kept = parseAsks(asksText('admin', { k: half }), 'admin').k;
  assert.deepEqual([kept.lets, open(follow(kept, [it(2, at(9, 5), STOP)], false)), open(follow({ ...kept, lets: undefined }, [it(2, at(9, 5), STOP)], false))], [true, [], [STOP]]);
});
test('末尾那几行「当前任务」每次收尾都带着，不算又问了一件；正文里问的照样算', () => {
  const task = '【当前任务】\n做到哪：看过八台\n下一步：等你定三号泵停不停\n建议改成：先看四号';
  assert.deepEqual([open(see(he(1, at(8), '看一下'), it(2, at(9), `八台都正常。\n\n${task}`))), open(see(he(1, at(8), '看一下'), it(2, at(9), `${STOP}\n\n${task}`)))], [[], [STOP]]);
});
test('别的会话替他答了：写着替他定了、又说得出是哪一件的，挪出来，写着是谁、哪一句；只有一样的，还留着', () => {
  const asked = [he(1, at(8), '看一下三号泵'), it(2, at(9, 5), STOP)], told = (text, h = 10, d = 24) => see(...asked, other(3, at(h, 0, d), text)), both = (w) => [open(w), w.handled.map((h) => h.text)];
  for (const text of ['你 9:05 问的那件我替属主定了：先停。', '接你 09:05 的回报，照你的建议办。', '你 12-24 9:05 问的那件，属主已经批了。', '你 8:30、9:05 问的两件我接了，都照你的推荐办。', '三号泵今晚停，属主昨晚批了。']) assert.deepEqual(both(told(text)), [[], [text]], text);
  for (const text of ['你 9:05 问的那件我看到了。', '你 9:15 问的那件我替属主定了：先停。', '你 12-23 9:05 问的那件我替属主定了：先停。', '替属主定了：报告今晚发。', '你 9:05 问的那件，等属主点头以后再停。', '三号泵今晚停不停，我也想知道。']) assert.deepEqual(both(told(text)), [[STOP], []], text);
  assert.deepEqual(both(see(...asked, { ...timer(3, at(10)), content: [{ type: 'text', text: '照你的推荐办：三号泵今晚停。' }] })), [[STOP], []], '定时叫它的那一段，不是谁替他答的');
  // 没写日子的，两天以前的就说不准是哪天的 9:05
  assert.deepEqual([both(told('你 9:05 问的那件我替属主定了：先停。', 9, 26))[0], both(told('你 9:05 问的那件我替属主定了：先停。', 10, 26))[0]], [[], [STOP]]);
  assert.deepEqual(told('前面的都看过了。\n你 9:05 问的那件我替属主定了：先停。\n别的照旧。').handled, [{ seq: 3, at: at(10), who: '甲', text: '你 9:05 问的那件我替属主定了：先停。', ask: STOP, asked: 2, askedAt: at(9, 5) }]);
  // 几件里只答了一件；他自己开了口，替他答过的就不用再提；最多留三件
  assert.deepEqual(both(see(...asked, it(3, at(9, 10), BUY), other(4, at(10), '你 9:05 问的那件我替属主定了：先停。'))), [[BUY], ['你 9:05 问的那件我替属主定了：先停。']]);
  assert.deepEqual(both(see(...asked, other(3, at(10), '你 9:05 问的那件我替属主定了：先停。'), he(4, at(11), '改成明早停'))), [[], []]);
  const many = ['三号泵停不停？', '备件订不订？', '报告发不发？', '图纸换不换？'].flatMap((text, n) => [it(10 + n, at(9, 10 + n), text)]);
  assert.deepEqual(see(...asked.slice(0, 1), ...many, ...many.map((e, n) => other(20 + n, at(12, n), `你 9:${10 + n} 问的那件我替属主定了。`))).handled.map((h) => h.ask), ['备件订不订？', '报告发不发？', '图纸换不换？']);
});

console.log('二、他答过的');
test('点的回答只答它引着的那一件：别的还在，那一件里另写着怎么回的也还在；他自己打的一句，前面的都算答过了', () => {
  const w = see(he(1, at(8), '都看一下'), it(2, at(9), WHO), it(3, at(9, 1), TWO)), [first, both] = w.open, [stop, move] = both.replies, need = (a) => ({ ask: a.ask });
  const left = (text) => stillOpen(w.open, text).map((a) => [a.ask, (a.replies ?? []).map((r) => r.text), !!a.part]);
  assert.deepEqual([w.open.length, first.ask, both.replies.map((r) => r.text)], [2, WHO, ['今晚停', '周五做']]);
  assert.deepEqual(left(replyText(need(both), [stop])), [[WHO, [], false], [move.says, ['周五做'], true]]);
  assert.deepEqual(left(replyText(need(both), [stop, move])), [[WHO, [], false]]);
  assert.deepEqual(left(replyText(need(first), [{ text: '发' }])).map(([ask]) => ask), [both.ask]);
  assert.deepEqual([left('都行，按你说的办'), left('「三号泵」先停，别的明天再说')], [[], []], '不是点出来的那种写法，就是他自己说的话');
  assert.equal(left('「一件没问过的事」：好').length, 2, '引的哪一件都不是');
  // 几样回法里选了一样，这一件就答过了；一句里说着两件的，看回的是哪几个字
  const ways = see(he(1, at(8), '都看一下'), it(2, at(9), TWO.replace('同意就回「今晚停」', '回「今晚停」或者「先不停」'))).open, one = see(he(1, at(8), '都看一下'), it(2, at(9), '停机和备件那两件你回「停」「订」就行。')).open;
  assert.deepEqual(stillOpen(ways, replyText(need(ways[0]), [ways[0].replies[1]])).map((a) => a.replies.map((r) => r.text)), [['周五做']]);
  assert.deepEqual(['停', '订'].map((words, n) => stillOpen(one, replyText(need(one[0]), [one[0].replies[n]])).map((a) => a.replies.map((r) => r.text))), [[['订']], [['停']]]);
  // 三件都照它建议的办，回的字一样：看引的是哪一句，只撤那一件
  const same = see(he(1, at(8), '都看一下'), it(2, at(9), '等你定的三件：\n1. 二号柜换锁，建议换。\n2. 旧货架拆掉，建议拆。\n3. 门禁过期了，建议在值班室点一下「登录」。')).open, [lock, , gate] = same[0].replies;
  assert.deepEqual([[lock], [lock, gate]].map((picked) => stillOpen(same, replyText(need(same[0]), picked)).map((a) => a.replies.map((r) => r.says))), [[['2. 旧货架拆掉，建议拆。', '3. 门禁过期了，建议在值班室点一下「登录」。']], [['2. 旧货架拆掉，建议拆。']]]);
  // 记录里也是这样写着的：读到这一句，只撤它引着的
  assert.deepEqual(open(follow(w, [he(4, at(10), replyText(need(both), [stop]))], true)), [WHO, move.says]);
  assert.ok(!settles(he(4, at(10), replyText(need(both), [stop]))), '更早的还没看，要接着往前翻');
});
/** 清单上的一行：在这台机器上歇着，九点零一分说完的 */
const row = (more = {}) => ({ ...allRows([{ node: { id: 'peer_a', address: 'a.example:1', url: 'http://a.example:1', paired: true }, sessions: [{ id: 's', name: '巡检', harness: 'dsh', state: 'idle', can: ['read', 'say', 'stop'], at: at(12) }] }])[0], ...more });
const NONE = { since: 0, seen: {}, pins: [] }, KEY = row().key;
test('在窗口里说成了一句，答过的几件马上不再提，不等那边的记录读回来；只答了一样的，剩下的还在', () => {
  const w = { ...see(he(1, at(8), '都看一下'), it(2, at(9), WHO), it(3, at(9, 1), TWO)), at: at(12), looked: NOW, rested: true }, r = withAsks(row(), w, NONE, NOW);
  const after = (text) => withAsks(row(), w, withSeen(NONE, noteSaid(r, text, NOW)), NOW).owed?.map((a) => a.ask) ?? [];
  assert.equal(r.owed.length, 2);
  assert.deepEqual([after('都行'), after(PHRASES[3]), after('你先做别的')], [[], r.owed.map((a) => a.ask), []]);
  assert.deepEqual(after(replyText(r.owed[0], r.owed[0].replies.slice(0, 1))), [r.owed[0].replies[1].says, WHO]);
});

console.log('三、清单上这一行');
const kept = (...events) => ({ ...see(...events), at: at(12), looked: NOW, rested: true });
const five = kept(he(1, at(8), '都看一下'), ...['三号泵停不停？', '备件订不订？', '报告发不发？', '图纸换不换？', '名单改不改？'].map((text, n) => it(2 + n, at(9, n), text)));
test('新问的在前，最多摆三件，更早的收在一处；最后那句正问着的占一个位置，同一句不占两个', () => {
  const on = (r) => { const x = withAsks(r, five, NONE, NOW); return [x.owed?.map((a) => a.ask[0]).join(''), x.older?.map((a) => a.ask[0]).join('')]; };
  assert.deepEqual(on(row()), ['名图报', '备三']);
  assert.deepEqual([on(row({ asks: { ask: '另一件？', at: at(12) } })), on(row({ asks: { ask: '名单改不改？', at: at(9, 4) } }))], [['名图', '报备三'], ['名图报', '备三']]);
  assert.deepEqual([withAsks(row(), undefined, NONE, NOW), withAsks(row({ mute: 'exited' }), five, NONE, NOW)], [row(), row({ mute: 'exited' })], '没看过的、进程没了的照原样');
  const [need] = needsOf(withAsks(row({ asks: { ask: '另一件？', at: at(12) } }), five, NONE, NOW), NOW);
  assert.deepEqual([need.ask, need.past, needsOf(withAsks(row(), five, NONE, NOW), NOW).map((n) => [n.past, n.more])], ['另一件？', undefined, [[true, undefined], [true, undefined], [true, 2]]]);
});
test('目标在转的，以前问过的「要不要接着做」不摆，问着别的那件还在；目标停了又摆回来', () => {
  const w = { ...see(he(1, at(8), '一张一张排'), it(2, at(9), '第 44 张排好了。\n\n要我继续找第 45 张吗？'), it(3, at(9, 1), TWO)), at: at(12), looked: NOW, rested: true };
  const on = (state, why) => { const r = withAsks(row({ goal: { state, why, rounds: 3, maxRounds: 9 } }), w, NONE, NOW); return [...(r.owed ?? []), ...(r.older ?? [])].filter((a) => a.ask.includes('第 45 张')).length; }, all = (r) => (r.owed ?? []).length;
  assert.deepEqual([on('active'), on('stopped', 'paused')], [0, 1]);
  assert.equal(all(withAsks(row({ goal: { state: 'stopped', why: 'paused', rounds: 3, maxRounds: 9 } }), w, NONE, NOW)) - all(withAsks(row({ goal: { state: 'active', rounds: 3, maxRounds: 9 } }), w, NONE, NOW)), 1);
});
test('点了「不用管了」的那一件、在全景上回过的，不再提；标题栏上一起收走的，那以前的都不提', () => {
  const names = (m) => { const x = withAsks(row(), five, m, NOW); return [...(x.owed ?? []), ...(x.older ?? [])].map((a) => a.ask[0]).join(''); }, one = five.open[3];
  assert.deepEqual([names(withSeen(NONE, letAsk(KEY, one.at, NOW))), names(withSeen(NONE, letGo(KEY, at(9, 2))))], ['名报备三', '名图']);
  const two = kept(he(1, at(8), '都看一下'), it(2, at(9), TWO)), [need] = needsOf(withAsks(row(), two, NONE, NOW), NOW), after = (picked) => withAsks(row(), two, withSeen(NONE, noteReplied(row(), need, picked, NOW)), NOW).owed?.map((a) => a.ask);
  assert.deepEqual([after(need.replies.slice(0, 1)), after(need.replies), after([])], [[need.replies[1].says], undefined, undefined]);
});
test('清单照最后几句说在等他的那件，从头跟着看已经不算了的，不再摆：它自己收回了，别的会话替他答了，话里的「你」是叫它做事的那个会话', () => {
  const asks = { ask: STOP, at: at(9) }, start = [he(1, at(8), '都看一下'), it(2, at(9), STOP)], on = (w, more = {}) => { const r = withAsks(row({ asks: { ...asks, ...more } }), w, NONE, NOW); return [!!r.asks, r.owed?.length ?? 0, r.handled?.length ?? 0]; };
  assert.deepEqual(on(kept(...start)), [true, 1, 0]);
  assert.deepEqual(on(kept(...start, it(3, at(10), '三号泵今晚停不停，不用你定了：班组改到明早。'))), [false, 0, 0]);
  assert.deepEqual(on(kept(...start, other(3, at(10), '你 9:00 问的那件我替属主定了：先停。'))), [false, 0, 1]);
  assert.deepEqual(on(kept(other(1, at(8), '三号泵的事你看着办'), it(2, at(9), STOP))), [false, 0, 0]);
  // 写在「当前任务」里的这边不跟；还没看到那里的、刷新以后还没读回来的，照清单的
  const gone = kept(...start, it(3, at(10), '三号泵今晚停不停，不用你定了：班组改到明早。'));
  assert.deepEqual([on(gone, { task: { parts: [] } })[0], on(gone, { step: true })[0], on(gone, { at: at(11) })[0], on({ ...gone, lost: { q: [], d: [] } })[0]], [true, true, true, true]);
});
test('太旧的不提：顺带一提的两天半，明着问的两周；它另外记着的那几件里已经有的、有人照着替他拟好一句的，不数两遍', () => {
  const one = (text, more, days = 0) => withAsks(row(more), kept(he(1, at(8), '看一下'), it(2, at(9), text)), NONE, NOW + days * 24 * HOUR).owed?.length ?? 0;
  assert.deepEqual([one(STOP), one(STOP, {}, 13), one(STOP, {}, 14)], [1, 1, 0]);
  assert.deepEqual([one('都排好了，你点头后我再动。', {}, 2), one('都排好了，你点头后我再动。', {}, 3)], [1, 0]);
  assert.deepEqual([one(STOP, { waiting: [{ what: '三号泵今晚停不停？建议停。', since: at(9) }] }), one(STOP, { waiting: [{ what: '报告发给谁？', since: at(9) }] })], [0, 1]);
  const draft = (time) => ({ held: [{ id: 'd', session: 's', by: '甲', at: time }] });
  assert.deepEqual([one(STOP, draft(at(9, 30))), one(STOP, draft(at(8, 30)))], [0, 1], '它问过以后才拟的，才是照着拟的');
});
test('别的会话替他答了的，看过就退；正开着的按打开那一刻算，不在眼前收走；点了「知道了」的也退', () => {
  const w = kept(he(1, at(8), '看一下三号泵'), it(2, at(9, 5), STOP), other(3, at(10), '你 9:05 问的那件我替属主定了：先停。'), it(4, at(10, 5), '停好了。'));
  const told = (marks, from) => stillAsked(withAsks(row(), w, marks, NOW), { marks, ...(from ? { open: { key: KEY, stay: false, from } } : {}) }).handled?.map((h) => h.ask);
  const read = { ...NONE, seen: { [KEY]: at(12) } };
  assert.deepEqual([told(NONE), told(read), told(read, at(9, 30)), told(read, at(11))], [[STOP], undefined, [STOP], undefined]);
  assert.deepEqual(told(withSeen(read, letAsk(KEY, at(9, 5), NOW)), at(9, 30)), undefined);
  assert.deepEqual(needsOf(withAsks(row(), w, NONE, NOW), NOW), [], '不算在等他');
});

console.log('四、几时去看');
test('没看过的，三天以内动过才看；看过的，动过才再看：停下来的、刚又动起来的马上，一直在干活的隔五分钟，挂着问题的隔一分钟', () => {
  const w = { ...kept(he(1, at(8), '看一下'), it(2, at(9), '好了')), at: at(12), looked: NOW }, held = { ...w, open: five.open }, later = row({ at: at(13) }), busy = row({ at: at(13), state: 'working' }), on = (r, was, minutes = 0) => due(r, was, NOW + minutes * 60_000);
  assert.deepEqual([on(row()), on(row({ at: NOW - 71 * HOUR })), on(row({ at: NOW - 73 * HOUR })), on(row({ at: undefined }))], [true, true, false, false]);
  assert.deepEqual([on(row(), w, 60), on(later, w)], [false, true]);
  assert.deepEqual([on(busy, { ...w, rested: true }), on(busy, { ...w, rested: false }), on(busy, { ...w, rested: false }, 4.9), on(busy, { ...w, rested: false }, 5)], [true, false, false, true]);
  assert.deepEqual([on(busy, { ...held, rested: false }, .9), on(busy, { ...held, rested: false }, 1)], [false, true]);
});
test('清单上最后那句在问他、这里还没记下的：没再动过的过一分钟再看，又动起来的马上看，别等那句被盖住', () => {
  const asks = { ask: STOP, at: at(12) }, w = { ...kept(he(1, at(8), '看一下'), it(2, at(9), '好了')), rested: false }, on = (more, minutes = 0) => due(row({ asks, ...more }), w, NOW + minutes * 60_000);
  assert.deepEqual([on({}, .9), on({}, 1), on({ at: at(13), state: 'working' }), due(row({ asks: { ...asks, at: at(9) } }), w, NOW + 10 * 60_000)], [false, true, true, false]);
});
test('读不了的、说不清是哪台的、只给看状态的、进程没了的、刷新以后还没读回来的，不去看', () => {
  for (const more of [{ can: ['say'] }, { ambiguous: true }, { harness: 'codex' }, { harness: 'pi-web' }, { mute: 'exited' }]) assert.ok(!due(row(more), undefined, NOW), JSON.stringify(more));
  assert.ok(!due(row({ at: at(13) }), { ...five, lost: { q: [[1, 1, 0]], d: [] } }, NOW));
});
test('中间漏了一段没读到的，这一轮是谁叫它做的就说不准了；那边的记录换过，从头来；它另外记着的那几件，以后也由它自己收', () => {
  const was = kept(other(1, at(8), '三号泵的事你看着办')), next = (page, r = row({ at: at(13) }), from = was) => watched(from, r, { events: [it(2, at(9), STOP)], ...page }, NOW);
  assert.deepEqual([open(next({ whole: true })), open(next({ whole: false }))], [[], [STOP]]);
  assert.deepEqual([next({ whole: true }).at, next({ whole: true }).looked, next({ whole: true }).rested, next({ whole: true }, row({ at: at(13), state: 'working' })).rested], [at(13), NOW, true, false]);
  assert.deepEqual(open(next({ whole: true, anew: true }, row({ at: at(13) }), five)), [STOP]);
  assert.deepEqual(open(next({ whole: false }, row({ at: at(13), waiting: [{ what: STOP, since: at(9) }] }))), []);
});

test('别的电脑上的，清单写的时刻和记录里的可能差一点：还是同一件，不摆成两张；还没读到以前点过「不用管了」的，读到以后也不再冒出来；读过了，不为它一直重读', () => {
  const said = (text, time) => ({ said: { text, at: time }, asks: { ask: text.split('\n').at(-1), at: time } }), away = (more) => row({ harness: 'claude-code', machine: { id: 'm', name: '合成 Mac', seen_at: NOW }, ...more }), whole = { events: [he(1, at(8), '看一下'), it(2, at(9), STOP)], whole: true };
  const r = away({ at: at(9), ...said(`都看过了。\n\n${STOP}`, at(9) + 300) }), w = watched(undefined, r, whole, NOW), asks = (m, x = r, y = w) => needsOf(withAsks(x, y, m, NOW), NOW).map((n) => n.ask);
  assert.deepEqual([asks(NONE), asks(withSeen(NONE, letAsk(KEY, at(9) + 300, NOW)), { ...r, asks: undefined })], [[STOP], []]);
  assert.deepEqual([w.open.map((a) => a.at), due(r, w, NOW + HOUR), due({ ...r, asks: { ...r.asks, at: at(9, 2) } }, w, NOW + HOUR)], [[at(9) + 300], false, true]);
  const back = recall(parseAsks(asksText('user:a', { [KEY]: w }), 'user:a')[KEY], new Map([[2, whole.events[1]]]));
  assert.deepEqual(back.open, w.open, '刷新以后还是那个时刻');
  // 不是同一句、差得远的、DSH 自己的会话，都照记录里的时刻
  const kept = (x) => watched(undefined, x, whole, NOW).open.map((a) => a.at);
  assert.deepEqual([kept(away(said(BUY, at(9) + 300))), kept(away(said(STOP, at(9, 1)))), kept(row(said(STOP, at(9) + 300)))], [[at(9)], [at(9)], [at(9)]]);
});

test('列着三件、有两件它另外记着：从头跟着看也只剩第三件，那两件办了、收走了也不回来；别的电脑上的，时刻差一点也还是一张', () => {
  const THREE = '三件要你定：\n1. 三号泵今晚停两小时。同意就回「今晚停」\n2. 四号泵的保养往后挪。同意就回「周五做」\n3. 巡检报告发给班组长。同意就回「发给他们」';
  const waiting = ['三号泵今晚停两小时，停不停？建议停。', '四号泵的保养往后挪到周五，行不行？建议挪。'].map((what) => ({ what, since: at(9) })), page = { events: [he(1, at(8), '都看一下'), it(2, at(9), THREE)], whole: true };
  const list = (time, more) => ({ asks: { ...answerable(askIn(THREE), THREE), at: time }, said: { text: THREE, at: time }, ...more }), third = list(0).asks.replies[2].says;
  const left = (r, w) => needsOf(withAsks(r, w, NONE, NOW), NOW).filter((n) => n.kind === 'asks').map((n) => [n.ask, n.replies.length, n.past]);
  const away = (more) => row({ harness: 'claude-code', machine: { id: 'm', name: '合成 Mac', seen_at: NOW }, ...more });
  for (const [r, time] of [[row, at(9)], [away, at(9) + 300]]) {
    const now = r({ at: at(9), ...list(time, { waiting }) }), w = watched(undefined, now, page, NOW);
    assert.deepEqual([w.open.map((a) => [a.replies.length, a.part, a.at]), left(now, w), left(r({ at: at(9), ...list(time) }), w)], [[[1, true, time]], [[third, 1, undefined]], [[third, 1, undefined]]]);
    // 它又说了别的，那张单子成了以前问的：也只有第三件
    assert.deepEqual(left(r({ at: at(11), waiting }), w), [[third, 1, true]]);
  }
  // 还没从头看过它：照清单上那句摆，也只摆第三件；全都记着的，那张单子整张不要
  assert.deepEqual(left(row(list(at(9), { waiting })), undefined), [[third, 1, undefined]]);
  const all = [...waiting, { what: '巡检报告发给班组长，发不发？建议发。', since: at(9) }];
  assert.deepEqual([watched(undefined, row({ at: at(9), ...list(at(9), { waiting: all }) }), page, NOW).open, left(row(list(at(9), { waiting: all })), undefined)], [[], []]);
});

console.log('五、存在他自己浏览器里的');
const talk = [it(2, at(9, 5), STOP), it(3, at(9, 10), ELSE), other(4, at(10), '你 9:05 问的那件我替属主定了：先停。')], done = kept(he(1, at(8), '都看一下'), ...talk), all = new Map(talk.map((e) => [e.seq, e]));
test('只存编号和时刻，一个字的原话都没有；换了人、存坏了的，当没有', () => {
  const text = asksText('user:a', { [KEY]: done });
  assert.ok(!/[\u4e00-\u9fff]/.test(text.replace(KEY, '')), text);
  const back = parseAsks(text, 'user:a')[KEY];
  assert.deepEqual([back.seq, back.time, back.by, !!back.closed, back.at, back.open, back.handled, back.lost], [4, at(10), 'agent', false, at(12), [], [], { q: [[3, at(9, 10), 0]], d: [[2, at(9, 5), 0, 4, at(10)]] }]);
  for (const [raw, who] of [[text, 'user:b'], [text, ''], [null, 'user:a'], ['{', 'user:a'], ['{"who":"user:a"}', 'user:a'], ['{"who":"user:a","at":{"x":{"s":"1"}}}', 'user:a'], [`{"who":"user:a","at":{"x":{"s":1,"t":1,"a":1,"q":[[1,2]]}}}`, 'user:a']]) assert.deepEqual(parseAsks(raw, who), {}, raw);
  assert.equal(asksText('user:a', parseAsks(text, 'user:a')), text, '还没读回来就又存一遍，不会丢');
  const many = Object.fromEntries(Array.from({ length: 301 }, (_, n) => [`k${n}`, { ...done, at: at(12) + n }]));
  assert.deepEqual([Object.keys(JSON.parse(asksText('user:a', many)).at).length, 'k0' in JSON.parse(asksText('user:a', many)).at], [300, false], '太多了去掉最早的');
});
test('刷新以后照编号读回来，和原来一样；时刻差得远的（重置过，编号从头来了）、那边没有了的不要；没读到的留着下次读', () => {
  const back = parseAsks(asksText('user:a', { [KEY]: done }), 'user:a')[KEY], got = (events) => new Map(events), pick = (w) => [w.open.map((a) => a.ask), w.handled.map((h) => [h.who, h.text]), w.lost];
  const whole = recall(back, all);
  assert.deepEqual([whole.open, whole.handled, whole.lost], [done.open, done.handled, undefined]);
  assert.deepEqual(pick(recall(back, got([[2, all.get(2)], [3, undefined], [4, all.get(4)]]))), [[], [['甲', done.handled[0].text]], undefined]);
  const late = (ms) => recall(back, got([...all].map(([seq, e]) => [seq, { ...e, time: e.time + ms }])));
  assert.deepEqual([pick(late(60_000)), pick(late(-60_000)), late(300).open], [[[], [], undefined], [[], [], undefined], done.open]);
  assert.deepEqual(pick(recall(back, got([[3, all.get(3)]]))), [[done.open[0].ask], [], { q: [], d: back.lost.d }]);
  // 原来那一轮是别的会话叫它做的，照旧要写明属主才算
  const agent = kept(other(1, at(8), '看一下'), it(2, at(9), '三号泵今晚停不停，请属主定。')), again = parseAsks(asksText('user:a', { [KEY]: agent }), 'user:a')[KEY];
  assert.deepEqual(recall(again, got([[2, it(2, at(9), '三号泵今晚停不停，请属主定。')]])).open, agent.open);
});
test('先读回来的是最新的三件，和替他答了的那几句；别的标签页看得更靠后的，照它的存', () => {
  const back = parseAsks(asksText('user:a', { [KEY]: { ...five, handled: done.handled } }), 'user:a')[KEY];
  assert.deepEqual([lostSeqs(back), lostSeqs(five)], [[4, 5, 6, 2], []]);
  const early = { ...done, at: at(11) }, merged = newer({ a: done, b: early, c: done }, { a: early, b: done });
  assert.deepEqual([merged.a, merged.b, merged.c], [done, done, done]);
});

console.log(`\nowner-asks-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
