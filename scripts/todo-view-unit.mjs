/**
 * 全景上的一张单子「要你动手」（web/src/todo-view.ts）：哪些上单子、怎么排、写什么话，哪些当场就能答、发出去的是哪几个字；别家会话写成一句话的选择题怎么拆（web/src/choice-view.ts 的 offeredIn）。
 * 例子都是现编的。
 *   node scripts/todo-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { offeredIn } from '../web/src/choice-view.ts';
import { allRows, askedIn, forget, letNeed, movedAt, needsOf, newMarks, noteReplied, partOf, parts, signOf, withDrafts, withSeen, withTail } from '../web/src/sessions-view.ts';
import { clickLines, clickTitle, decideTodos, dueText, handledOf, inOrder, isOlder, olderCount, olderMarks, replyText, seekingText, sideTodos, titleOf, todoLine } from '../web/src/todo-view.ts';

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
/** 会话的写明是它等着他的哪一种 */
const keys = (all) => all.map((t) => (t.kind === 'talk' ? `talk ${t.row.id} ${t.need.kind}` : t.key.replace('peer_a ', '')));
const on = (sessions, more = {}) => [{ node: node('peer_a'), sessions, ...more }];

console.log('一、哪些上单子');
test('在等他的会话、智能体请他办的、等他点「允许」的都在一张上；说完了没看的、空着的、停了的不上', () => {
  const click = { id: 'p1', kind: 'terminal', name: '合成程序', since: ago(0.1), until: later(0.1), link: '/__x/?pairing=p1' };
  const all = list(on([session('s1', waits('选哪家？', 3)), session('s2', { said: { text: '做完了。', at: ago(1) } }), session('s3'), session('s4', { state: 'stopped', why: 'error' })], { clicks: [click] }), [entry('d1', 's3')]);
  assert.deepEqual(all.map((t) => t.kind), ['click', 'entry', 'talk']);
  assert.deepEqual(keys(all), ['click p1', 'entry d1', 'talk s1 asked']);
});
test('同一个会话：请他办的事已经写着了，就不为它再列一行会话；会话自己还问着别的，两样都列', () => {
  assert.deepEqual(keys(list(on([session('s1')]), [entry('d1', 's1')])), ['entry d1']);
  assert.deepEqual(keys(list(on([session('s1', waits('选哪家？', 3))]), [entry('d1', 's1')])), ['entry d1', 'talk s1 asked']);
  const draft = { id: 'd2', node: 'peer_a', session: 's1', by: '合成智能体', text: '接着做', at: ago(2) };
  assert.deepEqual(keys(list(on([session('s1')]), [entry('d1', 's1'), draft])), ['entry d1', 'talk s1 draft'], '替他拟好的话也等着发');
});
test('一个会话有几件等着他，就是几条，各写各的、各算各的件数；每一条都看得出那个会话此刻在不在动', () => {
  const two = { waiting: [{ what: '留不留旧表？', since: ago(3) }, { what: '日报几点发？', since: ago(5), by: '2026-12-25' }] };
  const all = list(on([session('s1', { ...two, state: 'working', at: NOW }), session('s2')]), [entry('d1', 's1'), entry('d2', 's2')]);
  assert.deepEqual(all.map((t) => [t.kind, t.need?.ask ?? t.entry.todo.title, signOf(t.row, NOW).text, t.at]), [['talk', '12月25日前 · 日报几点发？', '在干活', ago(5)], ['entry', '办d1', '在干活', ago(1)], ['entry', '办d2', '空着', ago(1)], ['talk', '留不留旧表？', '在干活', ago(3)]]);
  assert.equal(new Set(all.map((t) => t.key)).size, 4);
  assert.deepEqual(all.map((t) => t.until), [new Date(2026, 11, 26).getTime() - 1, undefined, undefined, undefined], '只写了哪天的，算到那天结束');
});
test('动手前等他批的几步：先问的在前，和它窗口里一样；这一串排在哪，照最后问的那一步', () => {
  const permits = [{ key: 'b', at: ago(3), kind: 'execute', command: 'ls', options: [] }, { key: 'a', at: ago(1), kind: 'edit', changes: [{ path: 'x.ts', after: '' }], options: [] }];
  const web = (id, more) => session(id, { harness: 'claude-code', machine: { id: 'm1', name: '合成 Mac', seen_at: NOW }, asks_first: true, state: 'stopped', why: 'dialog', permits, ...more });
  const all = list(on([session('s1', waits('选哪家？', 2)), web('claude-code:w1'), session('s2', waits('留不留？', 0.5))]));
  assert.deepEqual(all.map((t) => [t.need.ask, t.at]), [['留不留？', ago(0.5)], ['要跑一条命令，等你批：ls', ago(3)], ['要改文件，等你批：x.ts', ago(1)], ['选哪家？', ago(2)]], '写的还是各自从几时等起');
  const both = list(on([web('claude-code:w2'), web('claude-code:w1')]));
  assert.deepEqual(both.map((t) => [t.row.id, t.need.key]), [['claude-code:w1', 'permit b'], ['claude-code:w1', 'permit a'], ['claude-code:w2', 'permit b'], ['claude-code:w2', 'permit a']], '两个会话同一刻问的，各自的挨在一起');
});
test('写明了怎么回、旁边就有它的建议的，单子上当场就能答，连它说的整段一起给；进不去它的窗口、说不了话、那台不认他本人的，只写去哪', () => {
  const ask = '两家都报了价，差 8%。\n建议选近的那家。\n选近的可以吗？', said = { said: { text: ask, at: ago(1) }, at: ago(1) }, asks = (more) => ({ waiting: [{ what: '两家报价差 8%，选哪家？建议选近的那家。', since: ago(3) }], ...more });
  const mac = { harness: 'claude-code', machine: { id: 'm1', name: '合成 Mac', seen_at: NOW } }, tails = (lists) => allRows(lists).map((r) => withTail(r, undefined, marks, NOW));
  const at = (more, voice = true) => { const lists = on([session('claude-code:1', { ...mac, ...more })], { node: node('peer_a', { voice }) }); return sideTodos(lists, tails(lists), [], marks, NOW).map(({ need }) => [need.kind, need.replies?.map((r) => r.text), need.whole]); };
  const best = ['按你推荐的做'];
  assert.deepEqual([at(said), at(asks())], [[['asks', best, ask]], [['asked', best, undefined]]], '它记着的那一件，写出来的就是全部');
  assert.deepEqual([at(asks({ can: ['read'] })), at(asks({ why: 'dialog', state: 'stopped' })), at(asks(), false), at(asks({ failed: 'AUTH' }))], [[['asked', undefined, undefined]], [['asked', undefined, undefined], ['dialog', undefined, undefined]].reverse(), [['asked', undefined, undefined]], [['asked', undefined, undefined]]]);
  const near = (voice) => { const lists = on([session('s1', asks())], { node: node('peer_a', { voice }) }); return sideTodos(lists, allRows(lists), [], marks, NOW)[0]; };
  assert.deepEqual([near(false), near(true)].map((t) => [t.need.replies?.length, t.voice]), [[1, false], [1, true]], '节点自己的会话，不认他本人的那台照样说得了，写明当代办');
});
test('会话以前问过、他还没答的几件：一件一条，各有各的键；说不了话的那台，整段照样给他看，不给现成的回答', () => {
  const owed = [{ ask: '三号泵停不停？', at: ago(3), seq: 6, whole: '三号泵停不停？', replies: [{ text: '停', says: '三号泵停不停？' }] }, { ask: '备件订哪一家？', at: ago(5), seq: 4 }], one = (more) => on([session('s1', { said: { text: '好了。', at: ago(1) }, at: ago(1), ...more })]);
  const at = (more) => sideTodos(one(more), allRows(one(more)).map((r) => ({ ...r, owed })), [], marks, NOW);
  assert.deepEqual(at().map((t) => [t.key, t.at, t.need.past, t.need.replies?.length]), [[`talk peer_a s1 asks ${ago(3)}`, ago(3), true, 1], [`talk peer_a s1 asks ${ago(5)}`, ago(5), true, undefined]]);
  assert.deepEqual(at({ can: ['read'] }).map((t) => [t.need.whole, t.need.replies]), [['三号泵停不停？', undefined], [undefined, undefined]]);
});
test('停下来让他选的几题：那台认他本人的，单子上当场就能选，说不了话的窗口也一样；不认的只写去哪答。键和窗口里收走它用的是同一个', () => {
  const ask = { what: '停哪台？', key: 'k1', since: ago(0.1), questions: [{ id: 'a', question: '停哪台？', options: [{ label: '三号' }, { label: '四号' }] }] }, at = (voice, more) => sideTodos(...[on([session('claude-code:1', { harness: 'claude-code', machine: { id: 'm1', name: '合成 Mac', seen_at: NOW }, state: 'stopped', why: 'dialog', waiting: [ask], ...more })], { node: node('peer_a', { voice }) })].flatMap((l) => [l, allRows(l)]), [], marks, NOW).map((t) => [t.key, t.need.kind, t.need.choose?.key, t.need.options.length]);
  assert.deepEqual([at(true), at(true, { can: ['read'], mute: 'access' }), at(false)], [[['talk m1 claude-code:1 choice k1', 'choice', 'k1', 2]], [['talk m1 claude-code:1 choice k1', 'choice', 'k1', 2]], [['talk m1 claude-code:1 choice k1', 'choice', undefined, 2]]]);
});
test('钉在「会话」页最上面的，在等他就照样上单子', () => {
  const lists = on([session('s1', waits('选哪家？', 3))]), pinned = { ...marks, pins: [allRows(lists)[0].key] };
  assert.deepEqual(parts(allRows(lists), { marks: pinned, now: NOW }).map((g) => g.part), ['pinned']);
  assert.deepEqual(keys(list(lists, [], pinned)), ['talk s1 asked']);
});
test('会话不在清单上（归档了、那台没应答）的，请他办的事照列：写在哪台，不写名字；那台认不认他本人的话照节点说的', () => {
  const lists = [{ node: node('peer_a', { address: '192.0.2.65:80', voice: false }), sessions: null, problem: '没应答' }], [one] = list(lists, [entry('d1', 'gone')]);
  assert.deepEqual([one.name, one.where, one.voice, one.row], ['', '.65', false, undefined]);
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
test('有期限的在前，近的更前；都没有期限的，新来的在前；几种混在一起也这么排', () => {
  const lists = on([session('s1', waits('甲？', 2)), session('s2', waits('乙？', 9)), session('s3', { ...waits('丙？', 1), waiting: [{ what: '丙？', since: ago(1), by: new Date(later(3)).toISOString() }] })], { clicks: [{ id: 'p1', kind: 'host', name: '合成机器', since: ago(4), link: '/x' }] });
  assert.deepEqual(keys(list(lists, [entry('d1', 'sx', { at: ago(5) }), entry('d2', 'sx', { at: ago(6) }, { by: later(1) })])), ['entry d2', 'talk s3 asked', 'talk s1 asked', 'click p1', 'entry d1', 'talk s2 asked']);
});
test('同一个会话先后挂了几件：一件一条，都露出来；后挂的在前，有期限的更前，哪怕是早挂的；会话清单上只写得下一件的，写的就是最前面那件', () => {
  const three = [{ what: '旧表留不留？', since: ago(30) }, { what: '泵停不停？', since: ago(0.2) }, { what: '月报几号交？', since: ago(50), by: new Date(later(40)).toISOString() }], lists = on([session('s1', { waiting: three })]);
  assert.deepEqual(list(lists).map((t) => t.need.alone ?? t.need.ask), ['月报几号交？', '泵停不停？', '旧表留不留？']);
  assert.deepEqual(needsOf(allRows(on([session('s1', { waiting: three.slice(0, 2) })]))[0], NOW).map((n) => n.ask), ['泵停不停？', '旧表留不留？']);
});
test('停下来让人选、还没过时的，按它等到几时排；会话从几时等起、到几时为止', () => {
  const choice = { seq: 5, at: ago(0.1), until: later(0.2), questions: [{ question: '停哪台？', options: [{ label: '三号' }] }] };
  const [r] = allRows(on([session('s1')])), at = (more) => needsOf({ ...r, ...more }, NOW).map((n) => [n.until, n.at]);
  assert.deepEqual([at({ choice }), at({ choice: { ...choice, over: ago(0) } }), at({})], [[[later(0.2), ago(0.1)]], [[undefined, ago(0)]], []]);
  assert.deepEqual(at({ waiting: [{ what: '甲？', since: ago(1), by: '下周' }] }), [[undefined, ago(1)]], '期限认不出是几时的，不当有期限');
});
test('会话页「等你」那一组：请他办的事有期限的，照它的期限排', () => {
  const lists = on([session('s1', waits('甲？', 1)), session('s2')]), rows = withDrafts(allRows(lists), [entry('d1', 's2', { at: ago(20) }, { by: later(2) })]);
  assert.deepEqual(parts(rows, look).find((g) => g.part === 'waiting').rows.map((r) => r.id), ['s2', 's1']);
});

console.log('三、早先没答的收成一行');
/** 本地时间几号几点：哪个时区跑都一样 */
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime(), asks = (when, ask, more = {}) => ({ kind: 'talk', key: `talk ${when} ${ask}`, at: when, row: { key: 'peer_a s1', name: '会话s1' }, need: { kind: 'asks', key: `asks ${when}`, ask, options: [], rest: '', at: when, ...more } });
test('昨天以前问的才算早先；半天以内的都算今天的，昨晚问的早上打开还在单子上', () => {
  const old = (when, now) => isOlder(asks(when, '旧表留不留？'), now);
  assert.deepEqual([old(at(23, 23, 59), at(24, 20)), old(at(24, 0), at(24, 20)), old(at(24, 7), at(24, 20))], [true, false, false], '晚上看：过了零点的都是今天的');
  assert.deepEqual([old(at(23, 20, 59), at(24, 9)), old(at(23, 21), at(24, 9)), old(at(23, 23, 59), at(24, 9))], [true, false, false], '早上看：昨晚九点以后问的还在');
});
test('写着期限的不收：句子里写的、它前面说的、几件里哪一件写的、另起一行写的都算；说的是多久以前、哪几样的，不当期限', () => {
  const old = (ask, more) => isOlder(asks(at(22, 9), ask, more), at(24, 20));
  for (const ask of ['旧表留不留？最晚周三告诉我。', '旧表留不留？周五前要定。', '12-31 前定一下：旧表留不留？', '旧表留不留？月底之前要清。', '今天 18:00 前回一句：旧表留不留？', '旧表留不留？三十日前要交。', '旧表留不留？委托 1 月 9 日到期。', '旧表留不留？这一批截止到周末。'])
    assert.equal(old(ask), false, ask);
  for (const ask of ['旧表留不留？', '三天前说的那张旧表留不留？', '以前的旧表留不留？', '前面几张旧表留不留？', '今天前面三张旧表留不留？', '周三前面那几张留不留？']) assert.equal(old(ask), true, ask);
  const whole = '柜子的锁坏了。\n\n要你定：二号柜换不换新锁？\n\n- 建议：换。\n';
  assert.deepEqual([old('订近的那家，可以吗？', { about: '前面说的是：最晚周四要答复。' }), old('要你定两件', { replies: [{ text: '换', says: '1. 换锁。' }, { text: '拆', says: '2. 拆货架，周五前。' }] }), old('二号柜换不换新锁？', { whole: `${whole}- **最晚**：周三。` }), old('二号柜换不换新锁？', { whole: `${whole}* 期限：周三。` })], [false, false, false, false]);
  assert.equal(old('二号柜换不换新锁？', { whole: `${whole}日报 12-30 前补齐，我来办。` }), true, '别处写的日子不是这一件的');
});
test('会话问他的几种都收：用平常的话问的、没答完的、另外记着的；停在那里等的、有期限的、请他办的、等他点的、等他拍板的不收', () => {
  const kind = (more) => isOlder(asks(at(22, 9), '旧表留不留？', more), at(24, 20)), when = at(22, 9);
  assert.deepEqual([kind({}), kind({ kind: 'left' }), kind({ kind: 'asked', stops: false })], [true, true, true]);
  assert.deepEqual([kind({ kind: 'asked', stops: true }), kind({ kind: 'permit', stops: true }), kind({ kind: 'choice', stops: true }), kind({ kind: 'choice' }), kind({ kind: 'dialog', stops: true }), kind({ kind: 'draft' })], [false, false, false, false, false, false]);
  assert.equal(isOlder({ ...asks(when, '旧表留不留？', { kind: 'asked' }), until: at(26, 9) }, at(24, 20)), false);
  for (const other of [{ kind: 'entry', key: 'entry d1', at: when, entry: entry('d1', 's1') }, { kind: 'click', key: 'click p1', at: when }, { kind: 'decide', key: 'decide x', at: when }]) assert.equal(isOlder(other, at(24, 20)), false, other.kind);
});
test('几件：摆不下的更早几件也数进去；都不用管了，摆着的、摆不下的各记各的，撤回全都回来', () => {
  const row = { key: 'peer_a s1', older: [{ at: 7, ask: '丙？' }, { at: 5, ask: '丁？' }] }, all = [asks(9, '甲？', { more: 2 }), asks(8, '乙？', { kind: 'left' })].map((t) => ({ ...t, row }));
  assert.deepEqual([olderCount(all), olderCount([all[1]]), olderCount([])], [4, 1, 0]);
  assert.deepEqual([olderMarks(all, NOW), olderMarks([all[1]], NOW)], [{ 'peer_a s1 ask 9': NOW, 'peer_a s1 ask 7': NOW, 'peer_a s1 ask 5': NOW, 'peer_a s1 left': 8 }, { 'peer_a s1 left': 8 }]);
});
test('它另外记着的一件，不用管了：那边一直挂着也不再提，它后来又说了话也一样；同一件事它用平常的话问的，不会跟着冒出来；回过的那种照旧，还挂着就再提', () => {
  const what = '三号库的旧货架拆不拆？', said = { text: '三号库的旧货架拆不拆？', at: ago(30) }, lists = (more) => on([session('s1', { harness: 'claude-code', machine: { id: 'm1', name: '合成 Mac', seen_at: NOW }, ...waits(what, 30), said, at: ago(30), ...more })]);
  const rows = (m, more) => allRows(lists(more)).map((r) => withTail(r, undefined, m, NOW)), left = (m, more) => sideTodos(lists(more), rows(m, more), [], m, NOW), [one] = left(marks), later = { said: { text: '归档好了。', at: NOW + MIN }, at: NOW + MIN };
  const gone = withSeen(marks, olderMarks([one], NOW)), told = withSeen(marks, noteReplied(one.row, one.need, [], NOW));
  assert.deepEqual([keys(left(marks)), isOlder(one, NOW), Object.keys(gone.seen).length], [['talk s1 asked'], true, 2]);
  assert.deepEqual([keys(left(gone)), keys(left(gone, later)), keys(left(gone, { waiting: [] }))], [[], [], []]);
  assert.deepEqual([keys(left(told)), keys(left(told, later))], [[], ['talk s1 asked']]);
  const [still] = left(told, later); assert.deepEqual([still.need.key.endsWith(' still'), keys(left(withSeen(told, letNeed(still.row, still.need, NOW)), later))], [true, []], '回过又提起来的，也收得走');
  assert.deepEqual(keys(left(forget(gone, olderMarks([one], NOW)))), ['talk s1 asked'], '撤回就回来');
  assert.deepEqual(keys(left(gone, waits('五号库的旧货架拆不拆？', 1))), ['talk s1 asked'], '换了一件的照样提');
  const dsh = { harness: 'dsh', machine: undefined }, [two] = left(marks, dsh), off = withSeen(marks, olderMarks([two], NOW)); assert.deepEqual([keys(left(off, dsh)), keys(left(off, { ...dsh, state: 'stopped', why: 'dialog' }))], [[], ['talk s1 asked']], '真停在这一件上了，照样提');
});
test('那一句里另说有几件早先没答的，不算在要他动手的数里', () => {
  assert.deepEqual([todoLine(2, { older: 20, done: 1 }), todoLine(0, { older: 3 })], ['有 2 件要你动手。另有 20 件早先没答的，1 件别的会话替你答了。', '眼下没有要你动手的，另有 3 件早先没答的。']);
});

console.log('四、写什么话');
test('那一句：几件要他动手，别的另说；都没有才说「没有」', () => {
  assert.deepEqual([todoLine(3, {}), todoLine(0, {}), todoLine(2, { news: 4 }, { proxy: 1, others: 5, stuck: 2, stale: 7 }), todoLine(0, { news: 4 })], [
    '有 3 件要你动手。', '眼下没有要你动手的。', '有 2 件要你动手。另有 4 个会话说完了你还没看，1 件别人的事你可以代办，5 件别人的事要到别处处理，2 件停太久，7 件陈旧 SOP 运行（已折叠）。', '眼下没有要你动手的，另有 4 个会话说完了你还没看。']);
});
test('别的会话替他答了、他还没看过的几件：不上单子，另列着，新的在前，一件一条；那一句里也说有几件', () => {
  const told = (hours, ask) => ({ seq: 9, at: ago(hours), who: '甲', text: '先停。', ask, asked: 6, askedAt: ago(hours + 1) }), done = [[told(5, '停不停？'), told(1, '换不换？')], [told(3, '发不发？')], undefined];
  const lists = on([session('s1'), session('s2'), session('s3')]), rows = allRows(lists).map((r, n) => ({ ...r, handled: done[n] })), all = handledOf(rows);
  assert.deepEqual([all.map((x) => [x.row.id, x.done.ask]), new Set(all.map((x) => x.key)).size, sideTodos(lists, rows, [], marks, NOW)], [[['s1', '换不换？'], ['s2', '发不发？'], ['s1', '停不停？']], 3, []]);
  assert.deepEqual([todoLine(2, { done: 1, news: 4 }), todoLine(0, { done: 2 })], ['有 2 件要你动手。另有 1 件别的会话替你答了，4 个会话说完了你还没看。', '眼下没有要你动手的，另有 2 件别的会话替你答了。']);
});
test('有机器没读到、会话读不成、还在读：不说「没有」，写明缺哪一块', () => {
  assert.deepEqual([todoLine(0, { missed: 1 }), todoLine(0, { missed: 2, news: 1 }), todoLine(1, { missed: 1 }), todoLine(0, { down: true }), todoLine(2, { busy: true })], [
    '眼下没看到要你动手的。1 台机器的会话没读到。', '眼下没看到要你动手的，另有 1 个会话说完了你还没看。2 台机器的会话没读到。', '有 1 件要你动手。1 台机器的会话没读到。', '眼下没看到要你动手的。会话这会儿读不到。', '有 2 件要你动手。会话还在读。']);
});
test('清单先摆出来了、有几个会话还没看清停在哪：不说「没有」，写明还有几个正在看；读不到、还在读的，那一句先说', () => {
  assert.deepEqual([todoLine(0, { seeking: 12 }), todoLine(3, { seeking: 1 }), todoLine(0, { seeking: 2, missed: 1, news: 4 }), todoLine(0, { seeking: 2, busy: true }), todoLine(0, { seeking: 2, down: true }), todoLine(0, { seeking: 0 }), seekingText(7)], [
    '眼下没看到要你动手的。还有 12 个会话正在看。', '有 3 件要你动手。还有 1 个会话正在看。', '眼下没看到要你动手的，另有 4 个会话说完了你还没看。还有 2 个会话正在看。1 台机器的会话没读到。', '眼下没看到要你动手的。会话还在读。', '眼下没看到要你动手的。会话这会儿读不到。', '眼下没有要你动手的。', '还有 7 个会话正在看']);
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
test('只能替同事问一个接待台的：写明是哪一台、看得到什么；没写台名的、台名不合规矩的照原样，不把别的字说成台名；认不得的权限不拿去查别的东西', () => {
  const says = (scope, days) => clickLines({ kind: 'terminal', scope: [scope], days })[0], longest = '0'.repeat(31) + 'z';
  assert.equal(says('desk.ask:spare-parts-2', 365), '它要的权限：替同事问接待台「spare-parts-2」，只看同事发来的那一页和使用说明，管 365 天');
  assert.equal(says(`desk.ask:${longest}`), `它要的权限：替同事问接待台「${longest}」，只看同事发来的那一页和使用说明`);
  for (const raw of ['desk.ask', 'desk.ask:', `desk.ask:${longest}z`, 'desk.ask:Spare', 'desk.ask:备件', 'desk.ask:a b', 'desk.ask:a\n', 'desk.ask:a」，什么都能看', 'x.desk.ask:a', 'deskxask:a', 'constructor', '__proto__', 'toString']) assert.equal(says(raw), `它要的权限：${raw}`, raw);
});

test('一段里写着好几件的，题目说有几件；一件有几样回法的，写的还是那一件；题目上不带期限', () => {
  const [stop, wait, move] = [{ text: '停', says: '1. 三号泵今晚停。', or: true }, { text: '先不停', says: '1. 三号泵今晚停。', or: true }, { text: '周五做', says: '2. 四号泵往后挪。' }];
  assert.deepEqual([titleOf({ ask: '两件要你定：1. 三号泵今晚停。', replies: [stop, wait, move] }), titleOf({ ask: '三号泵停不停？', replies: [stop, wait] }), titleOf({ ask: '12月25日前 · 停不停？', alone: '停不停？' }), titleOf({ ask: '停不停？' })], ['有 2 件等你答', '三号泵停不停？', '停不停？', '停不停？']);
});
test('点了现成的回答，发出去的写明答的是哪一件：它写着回哪几个字的，引那一句；照它建议办的，引它问的；几件一起答的一行一件', () => {
  const need = { ask: '12月25日前 · 三号泵停不停？', alone: '三号泵停不停？' }, stop = { text: '今晚停', says: '1. 三号泵今晚停两小时。同意就回「今晚停」' }, later = { text: '周五做', says: '2. 四号泵的保养往后挪到周五，班组和备件都排好了，不影响夜班，也不影响白班。同意就回「周五做」' };
  assert.equal(replyText(need, [{ text: '按你推荐的做' }]), '「三号泵停不停？」：按你推荐的做', '写在那一条上的期限不算它问的话');
  assert.equal(replyText({ ask: '**停**三号，还是「四号」？' }, [{ text: '按你推荐的做' }]), '「停三号，还是『四号』？」：按你推荐的做');
  assert.equal(replyText(need, [stop]), '「1. 三号泵今晚停两小时。同意就回『今晚停』」：今晚停', '只点了其中一件，也不写成答的是另一件');
  const job = (n) => ({ text: '按你推荐的做', says: `${n}. ${n} 号柜换锁。` });
  assert.equal(replyText(need, [job(1), job(2)]), '「1. 1 号柜换锁。」：按你推荐的做\n「2. 2 号柜换锁。」：按你推荐的做', '几件都照它建议的办，也看得出各答哪一件');
  assert.equal(replyText(need, [stop, later]), `「1. 三号泵今晚停两小时。同意就回『今晚停』」：今晚停\n「${later.says.slice(0, 40)}…」：周五做`);
});

console.log('五、别家的会话把选择题写成一句话');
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
  const [r] = allRows(on([session('s1', waits(ASKED, 1))])), first = (row) => { const [{ ask, options, rest }] = needsOf(row, NOW); return [ask, options.length, rest]; };
  assert.deepEqual(first(r), ['第 1 题：先换哪一台？（可多选）', 3, '去它在合成 Mac 上的窗口里点']);
  assert.equal(askedIn({ what: ASKED, by: '周五下班' }).text, '周五下班前 · 第 1 题：先换哪一台？（可多选）');
  const choice = { seq: 5, at: ago(0.1), questions: [{ question: '甲？', options: [{ label: '一' }] }, { question: '乙？', options: [{ label: '二' }] }] };
  assert.deepEqual([first({ ...r, choice }), needsOf({ ...r, choice }, NOW).length], [['甲？', 1, '一共 2 题'], 1], 'DSH 的题目先列第一题，写明一共几题；节点说它停在这里问人的，是同一件');
});

console.log('六、「会话」页的清单上');
test('有事请他办的归在「等你」，写的是做什么、几时放的；只能看的会话也一样，草稿不提', () => {
  const only = session('s1', { can: ['read'] }), draft = { id: 'd2', node: 'peer_a', session: 's1', by: '合成智能体', text: '接着做', at: ago(2) };
  const [r] = withDrafts(allRows(on([only])), [draft, entry('d1', 's1', { at: ago(4) }), entry('d3', 's1')]);
  assert.deepEqual([partOf(r, look), movedAt(r), needsOf(r, NOW).map((n) => [n.ask, n.at])], ['waiting', ago(30), [['办d3', ago(1)], ['办d1', ago(4)]]], '会话自己几时动过照旧写，不跟着放的那件变');
  const [s] = withDrafts(allRows(on([session('s1')])), [draft, entry('d1', 's1', { text: '先量三号。' })]);
  assert.deepEqual(needsOf(s, NOW).map((n) => n.kind), ['todo', 'draft'], '请他办的事顺带拟了一句的，是一件');
});
test('它自己还问着别的：先写后挂的那一件；它最后那句只是像在问的，写请他办的那件，不数成两件', () => {
  const [r] = withDrafts(allRows(on([session('s1', { ...waits('选哪家？', 3), said: { text: '两家都报了。', at: ago(3) } })])), [entry('d1', 's1', { at: ago(1) })]);
  assert.deepEqual([needsOf(r, NOW).map((n) => n.ask), movedAt(r)], [['办d1', '选哪家？'], ago(3)]);
  const read = withTail(withDrafts(allRows(on([session('s2', { said: { text: '停三号，还是四号？', at: ago(6) }, at: ago(6) })])), [entry('d1', 's2', { at: ago(1) })])[0], undefined, marks, NOW);
  assert.deepEqual([partOf(read, look), needsOf(read, NOW).map((n) => n.ask), movedAt(read)], ['waiting', ['办d1'], ago(6)]);
});

console.log(`\ntodo-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
