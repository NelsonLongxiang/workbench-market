/**
 * 全景上的一张单子「要你动手」（web/src/todo-view.ts）：哪些上单子、怎么排、写什么话；别家会话写成一句话的选择题怎么拆（web/src/choice-view.ts 的 offeredIn）。
 * 例子都是现编的。
 *   node scripts/todo-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { offeredIn } from '../web/src/choice-view.ts';
import { allRows, askedIn, askLine, movedAt, newMarks, optionsOf, partOf, parts, sinceOf, untilOf, withDrafts, withTail } from '../web/src/sessions-view.ts';
import { clickLines, clickTitle, decideTodos, dueText, inOrder, sideTodos, todoLine } from '../web/src/todo-view.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e.message).split('\n').slice(0, 14).join('\n    ')); }
}
const NOW = Date.parse('2026-12-24T12:00:00+08:00'), MIN = 60_000, HOUR = 60 * MIN, ago = (hours) => NOW - hours * HOUR, later = (hours) => NOW + hours * HOUR;
const marks = newMarks(NOW), look = { marks, now: NOW };
const node = (id, more = {}) => ({ id, address: `${id}.example:1`, url: `http://${id}.example:1`, paired: true, voice: true, ...more });
const session = (id, more = {}) => ({ id, name: `会话${id}`, harness: 'dsh', state: 'idle', can: ['read', 'say'], at: ago(30), ...more });
const waits = (what, hours, more = {}) => ({ waiting: [{ what, since: ago(hours), ...more }] });
const entry = (id, session, more = {}, todo = {}) => ({ id, node: 'peer_a', session, by: '合成智能体', text: '', at: ago(1), todo: { title: `办${id}`, ...todo }, ...more });
/** 一张清单上的几样排好以后，各是哪一件 */
const list = (lists, placed = [], m = marks) => { const rows = withDrafts(allRows(lists), placed); return inOrder(sideTodos(lists, rows, placed, m, NOW)); };
const keys = (all) => all.map((t) => t.key.replace('peer_a ', ''));
const on = (sessions, more = {}) => [{ node: node('peer_a'), sessions, ...more }];

console.log('一、哪些上单子');
test('在等他的会话、智能体请他办的、等他点「允许」的都在一张上；说完了没看的、空着的、停了的不上', () => {
  const click = { id: 'p1', kind: 'terminal', name: '合成程序', since: ago(0.1), until: later(0.1), link: '/__x/?pairing=p1' };
  const all = list(on([session('s1', waits('选哪家？', 3)), session('s2', { said: { text: '做完了。', at: ago(1) } }), session('s3'), session('s4', { state: 'stopped', why: 'error' })], { clicks: [click] }), [entry('d1', 's3')]);
  assert.deepEqual(all.map((t) => t.kind), ['click', 'talk', 'entry']);
  assert.deepEqual(keys(all), ['click p1', 'talk s1', 'entry d1']);
});
test('同一个会话：请他办的事已经写着了，就不为它再列一行会话；会话自己还问着别的，两样都列', () => {
  assert.deepEqual(keys(list(on([session('s1')]), [entry('d1', 's1')])), ['entry d1']);
  assert.deepEqual(keys(list(on([session('s1', waits('选哪家？', 3))]), [entry('d1', 's1')])), ['talk s1', 'entry d1']);
  const draft = { id: 'd2', node: 'peer_a', session: 's1', by: '合成智能体', text: '接着做', at: ago(2) };
  assert.deepEqual(keys(list(on([session('s1')]), [entry('d1', 's1'), draft])), ['talk s1', 'entry d1'], '替他拟好的话也等着发');
});
test('钉在「会话」页最上面的，在等他就照样上单子', () => {
  const lists = on([session('s1', waits('选哪家？', 3))]), pinned = { ...marks, pins: [allRows(lists)[0].key] };
  assert.deepEqual(parts(allRows(lists), { marks: pinned, now: NOW }).map((g) => g.part), ['pinned']);
  assert.deepEqual(keys(list(lists, [], pinned)), ['talk s1']);
});
test('会话不在清单上（归档了、那台没应答）的，请他办的事照列：写在哪台，不写名字；那台认不认他本人的话照节点说的', () => {
  const lists = [{ node: node('peer_a', { address: '192.0.2.65:80', voice: false }), sessions: null, problem: '没应答' }], [one] = list(lists, [entry('d1', 'gone')]);
  assert.deepEqual([one.name, one.where, one.voice], ['', '.65', false]);
  const [found] = list(on([session('s1')]), [entry('d1', 's1')]);
  assert.deepEqual([found.name, found.voice], ['会话s1', true]);
});
test('等他点「允许」的：去处拼在那台登记的地址后面；去处不是那台自己的路径、已经过期的，不列；说不出来的那台不出错', () => {
  const click = (id, more) => ({ id, kind: 'terminal', name: '合成程序', link: '/__x/?pairing=1&a=%2F', ...more });
  const [one] = list(on([], { clicks: [click('p1', { since: ago(1) })] }));
  assert.deepEqual([one.href, one.where, one.until, one.at], ['http://peer_a.example:1/__x/?pairing=1&a=%2F', 'peer_a.example', undefined, ago(1)]);
  const odd = ['//evil.example/', '/\\evil.example/', 'https://evil.example/', 'javascript:alert(1)', '__x/', ''].map((link, i) => click('o' + i, { link }));
  assert.deepEqual(list(on([], { clicks: [...odd, click('old', { until: NOW }), click('gone', { until: ago(1) })] })), []);
  assert.deepEqual(list(on([])), []);
  assert.equal(list(on([], { clicks: [click('p1')] }))[0].at, NOW, '没说从几时起的，算刚来的');
});
test('「关注」里：等他拍板的、他要到别处办的上单子；别人的事、停太久的、折起来的陈旧运行不上；时刻认不出的也列', () => {
  const item = (source_id, more = {}) => ({ source: 'x', source_id, category: 'review', title: '', waiting_for: '', since: '2026-12-24 01:00:00', answers: [], object: '', phase: '', link: '', mine: true, ...more });
  const all = decideTodos([item('here', { answers: ['approve'] }), item('there'), item('proxy', { answers: ['approve'], mine: false }), item('others', { mine: false }), item('stuck', { source: 'work-items-stuck' }),
    item('market:run-1', { source: 'tasks', kind: 'sop-run', title: '进行中（未指派）', since: '2026-11-01 00:00:00' }), item('odd', { since: '前天' })], (x) => x.answers, NOW);
  assert.deepEqual(all.map((t) => [t.kind, t.item.source_id, t.at]), [['decide', 'here', Date.parse('2026-12-24T01:00:00Z')], ['decide', 'there', Date.parse('2026-12-24T01:00:00Z')], ['decide', 'odd', NOW]]);
  assert.equal(new Set(inOrder(all).map((t) => t.key)).size, 3);
});

console.log('二、怎么排');
test('有期限的在前，近的更前；都没有期限的，等得久的在前；几种混在一起也这么排', () => {
  const lists = on([session('s1', waits('甲？', 2)), session('s2', waits('乙？', 9)), session('s3', { ...waits('丙？', 1), waiting: [{ what: '丙？', since: ago(1), by: new Date(later(3)).toISOString() }] })], { clicks: [{ id: 'p1', kind: 'host', name: '合成机器', since: ago(4), link: '/x' }] });
  assert.deepEqual(keys(list(lists, [entry('d1', 'sx', { at: ago(5) }), entry('d2', 'sx', { at: ago(6) }, { by: later(1) })])), ['entry d2', 'talk s3', 'talk s2', 'entry d1', 'click p1', 'talk s1']);
});
test('停下来让人选、还没过时的，按它等到几时排；会话从几时等起、到几时为止', () => {
  const choice = { seq: 5, at: ago(0.1), until: later(0.2), questions: [{ question: '停哪台？', options: [{ label: '三号' }] }] };
  const [r] = allRows(on([session('s1')])), asks = { ...r, choice };
  assert.deepEqual([untilOf(asks), sinceOf(asks)], [later(0.2), ago(0.1)]);
  assert.deepEqual([untilOf({ ...asks, choice: { ...choice, over: ago(0) } }), untilOf(r)], [undefined, undefined]);
  assert.equal(untilOf({ ...r, waiting: [{ what: '甲？', since: ago(1), by: '下周' }] }), undefined, '期限认不出是几时的，不当有期限');
});
test('会话页「等你」那一组：请他办的事有期限的，照它的期限排', () => {
  const lists = on([session('s1', waits('甲？', 1)), session('s2')]), rows = withDrafts(allRows(lists), [entry('d1', 's2', { at: ago(20) }, { by: later(2) })]);
  assert.deepEqual(parts(rows, look).find((g) => g.part === 'waiting').rows.map((r) => r.id), ['s2', 's1']);
});

console.log('三、写什么话');
test('那一句：几件要他动手，别的另说；都没有才说「没有」', () => {
  assert.deepEqual([todoLine(3, {}), todoLine(0, {}), todoLine(2, { news: 4 }, { proxy: 1, others: 5, stuck: 2, stale: 7 }), todoLine(0, { news: 4 })], [
    '有 3 件要你动手。', '眼下没有要你动手的。', '有 2 件要你动手。另有 4 个会话说完了你还没看，1 件别人的事你可以代办，5 件别人的事要到别处处理，2 件停太久，7 件陈旧 SOP 运行（已折叠）。', '眼下没有要你动手的，另有 4 个会话说完了你还没看。']);
});
test('有机器没读到、会话读不成、还在读：不说「没有」，写明缺哪一块', () => {
  assert.deepEqual([todoLine(0, { missed: 1 }), todoLine(0, { missed: 2, news: 1 }), todoLine(1, { missed: 1 }), todoLine(0, { down: true }), todoLine(2, { busy: true })], [
    '眼下没看到要你动手的。1 台机器的会话没读到。', '眼下没看到要你动手的，另有 1 个会话说完了你还没看。2 台机器的会话没读到。', '有 1 件要你动手。1 台机器的会话没读到。', '眼下没看到要你动手的。会话这会儿读不到。', '有 2 件要你动手。会话还在读。']);
});
test('到几时为止：一小时以内写还剩几分钟，今天、明天写几点前，再远带上哪天', () => {
  const now = new Date(2026, 11, 29, 21, 0).getTime(), at = (...d) => dueText(new Date(...d).getTime(), now);
  assert.deepEqual([at(2026, 11, 29, 21, 9), at(2026, 11, 29, 22, 0), at(2026, 11, 30, 5, 0), at(2026, 11, 31, 18, 30), at(2027, 0, 2, 9, 5)], ['还剩 9 分钟', '今天 22:00 前', '明天 05:00 前', '12月31日 18:30 前', '1月2日 09:05 前']);
});
test('等他点「允许」的：名字当普通文字，短码摆在旁边；权限写成人看得懂的，没见过的照原样；认不出是哪一种的不乱说', () => {
  const one = { id: 'p', kind: 'terminal', name: '合成程序', code: 'K7QX', scope: ['session.read', 'x.y'], days: 30, link: '/x' };
  assert.deepEqual([clickTitle(one), clickLines(one)], ['「合成程序」（短码 K7QX）想替你在这台上办事', ['短码和它自己那边显示的一样，才点「允许」', '它要的权限：看会话内容、x.y，管 30 天']]);
  assert.deepEqual(clickLines({ ...one, scope: ['*'], days: undefined })[1], '它要的权限：没有限定，大多数事都能替你做');
  assert.deepEqual([clickTitle({ kind: 'host', name: '合成机器' }), clickLines({ kind: 'host' })], ['「合成机器」想和这台配对', ['到那台的页面上先核对指纹，对得上才点「允许」']]);
  assert.deepEqual([clickTitle({ kind: 'later' }), clickLines({ kind: 'later' })], ['「有一个程序」在等你点「允许」', []]);
});

console.log('四、别家的会话把选择题写成一句话');
const ASKED = '第 1 题：先换哪一台？（可多选） 选项：1. 二号（推荐）：轴承已经到货；可以今晚换；2. 三号；3. 两台一起：要停一整天。去它在合成 Mac 上的窗口里点。';
test('拆成题目、几样选项、去哪答；说明里自己带着分号、句号的不拆错', () => {
  assert.deepEqual(offeredIn(ASKED), { question: '第 1 题：先换哪一台？（可多选）', rest: '去它在合成 Mac 上的窗口里点', options: [{ label: '二号（推荐）', description: '轴承已经到货；可以今晚换' }, { label: '三号' }, { label: '两台一起', description: '要停一整天' }] });
  assert.deepEqual(offeredIn('换吗？ 选项：1. 换：备件到了。去库房领；2. 不换。去它的窗口里点。'), { question: '换吗？', rest: '去它的窗口里点', options: [{ label: '换', description: '备件到了。去库房领' }, { label: '不换' }] });
});
test('不是这个样子的照原样写：没给选项、编号不是从 1 连着数、只是提到「选项」两个字', () => {
  for (const what of ['先换哪一台？', '先换哪一台？ 选项：1. 二号；3. 三号。', '先换哪一台？ 选项：二号、三号。', '把选项：1. 填好', '']) assert.equal(offeredIn(what), undefined, what);
  assert.deepEqual(askedIn({ what: '先换哪一台？' }), { text: '先换哪一台？', options: [], rest: '' });
});
test('太长被截断的：截在哪算哪，前面的照列，不说去哪答', () => {
  assert.deepEqual(offeredIn('换哪台？ 选项：1. 二号：轴承到货；2. 三号：密封圈还…'), { question: '换哪台？', rest: '', options: [{ label: '二号', description: '轴承到货' }, { label: '三号', description: '密封圈还…' }] });
  assert.deepEqual(offeredIn('换哪台？ 选项：1. 二号；2…').options, [{ label: '二号；2…' }], '截在编号上的那一截，跟在前一样后面');
});
test('清单和单子上只写题目，几样选项另列；期限照写', () => {
  const [r] = allRows(on([session('s1', waits(ASKED, 1))]));
  assert.equal(askLine(r), '第 1 题：先换哪一台？（可多选）');
  assert.deepEqual([optionsOf(r).options.length, optionsOf(r).rest], [3, '去它在合成 Mac 上的窗口里点']);
  assert.equal(askedIn({ what: ASKED, by: '周五下班' }).text, '周五下班前 · 第 1 题：先换哪一台？（可多选）');
  assert.deepEqual(optionsOf(allRows(on([session('s1')]))[0]), { options: [], rest: '' });
  const choice = { seq: 5, at: ago(0.1), questions: [{ question: '甲？', options: [{ label: '一' }] }, { question: '乙？', options: [{ label: '二' }] }] };
  assert.deepEqual(optionsOf({ ...r, choice }), { options: [{ label: '一' }], rest: '一共 2 题' }, 'DSH 的题目先列第一题，写明一共几题');
});

console.log('五、「会话」页的清单上');
test('有事请他办的归在「等你」，写的是做什么、几时放的；只能看的会话也一样，草稿不提', () => {
  const only = session('s1', { can: ['read'] }), draft = { id: 'd2', node: 'peer_a', session: 's1', by: '合成智能体', text: '接着做', at: ago(2) };
  const [r] = withDrafts(allRows(on([only])), [draft, entry('d1', 's1', { at: ago(4) }), entry('d3', 's1')]);
  assert.deepEqual([partOf(r, look), askLine(r), movedAt(r), r.draft, r.todo], ['waiting', '办d1', ago(4), undefined, { title: '办d1', at: ago(4), by: undefined }]);
});
test('它自己还问着别的：清单上写它问的那句，时刻也是那句的', () => {
  const [r] = withDrafts(allRows(on([session('s1', { ...waits('选哪家？', 3), said: { text: '两家都报了。', at: ago(3) } })])), [entry('d1', 's1', { at: ago(1) })]);
  assert.deepEqual([askLine(r), movedAt(r)], ['选哪家？', ago(3)]);
  const read = withTail(withDrafts(allRows(on([session('s2', { said: { text: '停三号，还是四号？', at: ago(6) }, at: ago(6) })])), [entry('d1', 's2', { at: ago(1) })])[0], undefined, marks, NOW);
  assert.deepEqual([partOf(read, look), askLine(read), movedAt(read)], ['waiting', '办d1', ago(1)], '只是像在问的，写请他办的那件');
});

console.log(`\ntodo-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
