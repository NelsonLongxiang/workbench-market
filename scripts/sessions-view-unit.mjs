/**
 * 「会话」页的判断（web/src/sessions-view.ts）：清单怎么分、怎么排、怎么找，窗口里一句话是谁说的。
 *   node scripts/sessions-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { addPhrase, allRows, answered, askText, clockOf, draftText, firstUp, goalOpen, harnessText, inlineOnly, lastSaid, letGo, longText, marksText, movedAt, newMarks, nextRead, offerText, parseMarks, partOf, parts, PHRASES, placesOf, plain, rowState, SOON, spoken, standingOf, stateText, summary, tailOf, taskOf, taskText, unanswered, unread, unsure, withDrafts, withPin, withSeen, withTail } from '../web/src/sessions-view.ts';
import { besidesTask, nextOf, taskIn } from '../server/src/task-lines.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e.message).split('\n').slice(0, 14).join('\n    ')); }
}
const node = (id, address = `${id}.example:1`) => ({ id, address, url: `http://${address}`, paired: true });
const NOW = Date.parse('2026-12-24T12:00:00+08:00'), HOUR = 3_600_000, ago = (hours) => NOW - hours * HOUR;
const ALL = ['read', 'say', 'stop'];
const session = (id, more = {}) => ({ id, name: `会话${id}`, harness: 'dsh', state: 'idle', can: ALL, at: ago(5), ...more });
/** 从头到尾都看过、什么都没钉 */
const SEEN = { since: NOW, seen: {}, pins: [] }, look = { marks: SEEN, now: NOW };
const listOf = (...sessions) => allRows([{ node: node('peer_a'), sessions }]);
const ids = (rows, l = look) => parts(rows, l).map((g) => [g.part, ...g.rows.map((r) => r.id)]);

console.log('一、清单');
test('机器名写短：地址末段；一台上有几个节点的带上端口；还分不开的、不是这种地址的照原样。全名和整个地址在 place 里', () => {
  const at = (id, address, name) => ({ node: node(id, address), ...(name ? { machine: { id: 'm-' + id, name } } : {}) });
  const places = placesOf([at('a', '192.0.2.65:13080', '机器甲'), at('b', '192.0.2.156:12080', '机器乙'), at('c', '192.0.2.156:13080', '机器乙'), at('d', '192.0.2.7:80'), at('e', '198.51.100.7:80'), at('f', 'jia.example:80'), at('g', 'yi.example')]);
  assert.deepEqual([...places.values()].map((p) => [p.where, p.place]), [['.65', '机器甲 · 192.0.2.65:13080'], ['.156:12080', '机器乙 · 192.0.2.156:12080'], ['.156:13080', '机器乙 · 192.0.2.156:13080'],
    ['192.0.2.7:80', '192.0.2.7:80'], ['198.51.100.7:80', '198.51.100.7:80'], ['jia.example', 'jia.example:80'], ['yi.example', 'yi.example']]);
});
test('各节点的合成一张，没应答的节点不挡别的。别家的会话写它在哪台：那台上有我们的节点就写末段，没有就写机器名', () => {
  const told = (id, m, name) => session(id, { harness: 'claude-code', machine: { id: m, name } });
  const rows = allRows([
    { node: node('peer_a', '192.0.2.65:80'), sessions: [session('s1')] },
    { node: node('peer_b', '192.0.2.156:80'), machine: { id: 'm2', name: '机器二' }, sessions: [session('s2'), told('c1', 'm2', '机器二'), told('c2', 'm3', '机器三')] },
    { node: node('peer_c', '192.0.2.9:80'), sessions: null, problem: '没应答' },
    { node: node('peer_d', '192.0.2.156:81'), machine: { id: 'm2', name: '机器二' }, sessions: [session('s4')] },
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.node, r.where, r.place]), [['s1', 'peer_a', '.65', '192.0.2.65:80'], ['s2', 'peer_b', '.156:80', '机器二 · 192.0.2.156:80'], ['c1', 'peer_b', '.156', '机器二 · 192.0.2.156'], ['c2', 'peer_b', '机器三', '机器三'], ['s4', 'peer_d', '.156:81', '机器二 · 192.0.2.156:81']]);
});
test('同一台机器上两个节点报了同一个别家会话，只列一次；两个节点各自的会话编号一样也各算各的', () => {
  const other = session('claude-code:1', { harness: 'claude-code', can: ['read'], machine: { id: 'm1', name: '机器一' } });
  const rows = allRows([{ node: node('peer_a'), sessions: [other, session('s1')] }, { node: node('peer_b'), sessions: [other, session('s1')] }]);
  assert.deepEqual(rows.map((r) => [r.id, r.node]), [['claude-code:1', 'peer_a'], ['s1', 'peer_a'], ['s1', 'peer_b']]);
  assert.equal(new Set(rows.map((r) => r.key)).size, 3);
  // 一个节点还没升级、打不开它，另一个打得开：经打得开的那个
  const both = allRows([{ node: node('peer_a'), asked: 1, sessions: [{ ...other, can: [] }] }, { node: node('peer_b'), asked: 2, sessions: [other] }]);
  assert.deepEqual(both.map((r) => [r.node, r.can, r.asked]), [['peer_b', ['read'], 2]]);
});
test('节点开始报机器名以后，钉住的、看过的还认得；一台机器有两个名字，写成一个', () => {
  const before = allRows([{ node: node('peer_a'), sessions: [session('s1')] }]), after = allRows([{ node: node('peer_a'), machine: { id: 'm1', name: '机器一' }, sessions: [session('s1')] }]);
  assert.equal(after[0].key, before[0].key);
  const told = (id, name) => session(id, { harness: 'antigravity', can: [], machine: { id: 'm1', name } });
  assert.deepEqual(allRows([{ node: node('peer_a'), sessions: [told('antigravity:1', '机器一'), told('antigravity:2', '机器一的 Linux')] }]).map((r) => r.where), ['机器一', '机器一']);
});
test('它那台 DSH 的网页：节点自己的 DSH 会话才有，别家的、别的机器上的没有', () => {
  const rows = allRows([{ node: node('peer_a'), sessions: [session('s1'), session('claude-code:1', { harness: 'claude-code' }), session('s2', { machine: { id: 'm2', name: '机器二' } })] }]);
  assert.deepEqual(rows.map((r) => r.site), ['http://peer_a.example:1', undefined, undefined]);
});
test('在等人的不管什么状态都进「等你」；没见过的状态进「其他」，原样写出来', () => {
  const at = (more) => partOf(listOf(session('s', more))[0], look);
  assert.deepEqual([at({ state: 'stopped', waiting: [{ what: '选一个' }] }), at({ waiting: [] }), at({ state: 'paused' })], ['waiting', 'idle', 'other']);
  assert.equal(stateText({ state: 'paused' }), 'paused');
});
test('停了写明为什么；没见过的原因原样写', () => {
  assert.equal(stateText({ state: 'stopped', why: 'limit' }), '停了：额度用完');
  assert.equal(stateText({ state: 'stopped', why: 'error' }), '停了：出错');
  assert.equal(stateText({ state: 'stopped', why: 'dialog' }), '停了：等弹窗');
  assert.equal(stateText({ state: 'stopped', why: 'exited' }), '停了：进程没了');
  assert.equal(stateText({ state: 'stopped', why: 'quota-2' }), '停了：quota-2');
  assert.equal(stateText({ state: 'working' }), '在干活');
  assert.equal(harnessText('claude-code'), 'Claude Code');
  assert.equal(harnessText('new-one'), 'new-one');
});
test('在干活、可是五分钟没有新记录的写出多久，段名说了在干活也写；动过的、没报时刻的、在等人的、不在干活的不写', () => {
  const text = (minutes, more = {}) => stateText(session('s', { state: 'working', at: minutes === undefined ? undefined : NOW - minutes * 60_000, ...more }), NOW);
  assert.deepEqual([text(12), text(5), text(4.9), text(130), text()], ['在干活 · 12 分钟没有新记录', '在干活 · 5 分钟没有新记录', '在干活', '在干活 · 2 小时没有新记录', '在干活']);
  assert.deepEqual([text(12, { waiting: [{ what: '选' }] }), text(12, { state: 'idle' }), text(12, { state: 'lost' })], ['在干活', '空着', '断了']);
  const state = (part, minutes) => rowState(listOf(session('s', { state: 'working', at: NOW - minutes * 60_000 }))[0], part, look);
  assert.deepEqual([state('working', 12), state('working', 1), state('pinned', 12)], ['12 分钟没有新记录', '', '在干活 · 12 分钟没有新记录']);
});
test('在干活的几个都刚动过：按名字排，谁先动一下都不换位置；很久没动的在后面', () => {
  const at = (...minutes) => ids(listOf(...minutes.map((m, i) => session('s' + i, { name: ['丙席', '甲席', '乙席'][i], state: 'working', at: NOW - m * 60_000 }))))[0].slice(1);
  const calm = at(1, 2, 3);
  assert.deepEqual([at(3, 1, 2), at(2, 3, 1)], [calm, calm]);
  assert.equal(at(30, 1, 2).at(-1), 's0');
});
const rows = allRows([{ node: node('peer_a', '甲机:1'), sessions: [
  session('s1', { name: '对账席', at: ago(9) }), session('s2', { name: '采购席', state: 'working', at: ago(3) }), session('s3', { name: '选品席', state: 'working', at: ago(1) }),
  session('s4', { name: '日报席', state: 'stopped', why: 'limit' }), session('s5', { name: '巡检席', state: 'lost' }), session('s6', { name: '怪席', state: 'paused' }),
  session('s7', { name: '客服席', waiting: [{ what: '要不要停 Ａ 计划' }] }), session('s8', { name: '没有时间的席', at: undefined }), session('s9', { name: '合同席', at: ago(4), said: { text: '三份都看完了', at: ago(4) } }), session('s10', { name: '翻译席' }),
] }]);
test('先等你的、说完了你还没看的，再停了、断了、在干活、其他、空着，最后是三天没动的；每段里最近的在前，没有的段不出现', () => {
  assert.deepEqual(parts(rows, { marks: { ...SEEN, since: ago(6) }, now: NOW }).map((p) => [p.title, p.rows.map((r) => r.id)]), [
    ['等你', ['s7']], ['说完了你还没看', ['s9']], ['停了', ['s4']], ['断了', ['s5']], ['在干活', ['s3', 's2']], ['其他', ['s6']], ['空着', ['s10', 's1']], ['三天没动的', ['s8']]]);
  assert.deepEqual(parts(rows.filter((r) => r.state === 'working'), look).map((p) => p.title), ['在干活']);
});
test('按名字、机器（短的、全名、地址都行）、在等什么、问了什么找，大小写和全角半角不分；找不到就是空的', () => {
  const found = (find) => parts(rows, { ...look, find }).flatMap((p) => p.rows.map((r) => r.id));
  assert.deepEqual([found('采购'), found('a 计划'), found('没有这个词')], [['s2'], ['s7'], []]);
  assert.equal(found('甲机').length, rows.length);
  const one = allRows([{ node: node('peer_a', '192.0.2.65:80'), machine: { id: 'm1', name: '合成车间' }, sessions: [session('s')] }]).map((r) => ({ ...r, left: { ask: '三号泵停不停', at: ago(1) } }));
  assert.deepEqual(['.65', '192.0.2.65', '合成车间', '三号泵', '.66'].map((find) => parts(one, { ...look, find }).length), [1, 1, 1, 1, 0]);
});
test('等你的：有期限的在前，期限近的更前，然后是等得久的', () => {
  const ask = (hours, by) => ({ waiting: [{ what: '定一下', since: ago(hours), ...(by ? { by } : {}) }] });
  assert.deepEqual(ids(listOf(session('late', ask(1)), session('early', ask(9)), session('due-2', ask(1, '2026-12-27')), session('due-1', ask(1, '2026-12-26')))), [['waiting', 'due-1', 'due-2', 'early', 'late']]);
});

console.log('二、看过没看过、三天没动、钉住');
const said = (hours, text = '做完了') => ({ said: { text, at: ago(hours) } });
test('头一次用：最近一天说完的算没看过，更早的不翻旧账', () => {
  const marks = newMarks(NOW);
  assert.deepEqual(ids(listOf(session('today', { at: ago(2), ...said(2) }), session('before', { at: ago(30), ...said(30) })), { marks, now: NOW }), [['unread', 'today'], ['idle', 'before']]);
});
test('看到哪一刻，之后又说了才再算；宿主插提示、重启只改了记录的时刻，不算', () => {
  const key = 'peer_a s', marks = { ...SEEN, since: ago(48), seen: { [key]: ago(3) } };
  assert.equal(unread(listOf(session('s', said(2)))[0], marks), true);
  assert.equal(unread(listOf(session('s', { ...said(3), at: ago(0.1) }))[0], marks), false);
});
test('还在干活的、在等你定的、停了的，说了话也不进「说完了你还没看」', () => {
  const marks = newMarks(NOW), rows = listOf(session('a', { state: 'working', ...said(1) }), session('b', { waiting: [{ what: '选' }], ...said(1) }), session('c', { state: 'stopped', ...said(1) }));
  assert.deepEqual(ids(rows, { marks, now: NOW }), [['waiting', 'b'], ['stopped', 'c'], ['working', 'a']]);
});
test('要不要去会话里看一眼：清单没带最后一句的、它说完以后记录又动过的；在干活的、在等你定的、这里打不开的、三天没动的不看', () => {
  const rows = listOf(session('new', { at: ago(2) }), session('after', { at: ago(1), ...said(2) }), session('told', { at: ago(2) + 900, ...said(2) }), session('claude-code:1', { at: ago(2), can: [] }), session('busy', { at: ago(2), state: 'working' }), session('asks', { at: ago(2), waiting: [{ what: '选' }] }), session('stopped', { at: ago(2), state: 'stopped' }), session('old', { at: ago(61) }));
  assert.deepEqual(rows.filter((r) => unsure(r, NOW)).map((r) => r.id), ['new', 'after']);
});
const MARKET = 'WorkBench Market seat sessions';
const words = (text) => ({ type: 'text', text }), use = { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' };
const it = (content, time) => ({ type: 'assistant/message', seq: time ?? 0, time, content: Array.isArray(content) ? content : [words(content)] });
const they = (text, time) => ({ type: 'user/message', seq: time, time, from: 'user', content: [words(text)] });
test('一段会话里它自己说的最后一句：后面跟着的系统提示、别人的话都不算，只想了想、只调了工具的和没写时刻的也不算；只留开头', () => {
  assert.deepEqual(lastSaid([it('先说一句', 1), it([words('做完了'), use], 5), they('[A2A nudge] 催一下', 8), it('  ', 9), it([{ type: 'reasoning', text: '想一下' }, use], 10), it('没写时刻')]), { text: '做完了', at: 5 });
  assert.equal(lastSaid([they('在吗', 3)]), undefined);
  assert.equal(lastSaid([it('长'.repeat(500), 5)]).text.length, 200);
});
test('说没说完：写了字、又没有接着调工具的才算；只读了说的话时，看它写着后面又做了几步没有', () => {
  assert.deepEqual([answered(it('做完了', 11)), answered(it([words('先看看'), use], 11)), answered(it([use], 11)), answered(they('做完了吗', 11)), answered({ ...it('先看看', 11), steps: 2 })], [true, false, false, false, false]);
});
test('人问的它答了没有：从最后往回看，中间隔着提示、别人的话、它做的事都不算答；它答完了的、人自己按停的就到头；一样都没见到是说不准', () => {
  const ask = they(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · queue]\n三号泵停不停`, 3), note = they('[SCHEDULE CHANGE] 改了', 8), relay = { ...they('[A2A direct] (task t) 已验证来源 http://a.example:1 from "甲" (routed to 乙) sent:\n\n到了没', 7), from: 'a2a-relay' };
  const deputy = they('总调度安排（非属主本人）：接着做', 5), timer = { ...they('看一眼甲表', 5), from: 'schedule' }, stop = they('[Request interrupted by user for tool use]', 6);
  for (const after of [[], [note], [relay], [deputy, timer], [it([words('先看看'), use], 4)], [it([use], 4)], [{ ...it('先看看', 4), steps: 3 }]]) assert.equal(unanswered([it('上一件好了', 1), ask, ...after]), ask, JSON.stringify(after));
  for (const after of [[it('停', 4)], [stop], [it('停', 4), relay], [it('停', 4), note]]) assert.equal(unanswered([ask, ...after]), undefined, JSON.stringify(after));
  for (const none of [[], [note], [relay, deputy, timer], [it([use], 4)]]) assert.equal(unanswered(none), null, JSON.stringify(none));
  assert.deepEqual([tailOf([it('上一件好了', 1), ask, note]), tailOf([ask, it('停', 4)]), tailOf([relay])], [{ said: { text: '上一件好了', at: 1 }, left: { ask: '三号泵停不停', at: 3 } }, { said: { text: '停', at: 4 } }, null]);
});
test('没答完就停了的进「等你」，写着问的是哪句话的时刻；它后来又说过话、又在干活、还不到一分钟的不算；「不用管了」以后不再提，又问了再提', () => {
  const left = (hours) => ({ said: undefined, left: { ask: '三号泵停不停', at: ago(hours) }, at: ago(hours) }), marks = { ...newMarks(NOW), since: ago(100) };
  const now = (more, tail, m = marks) => { const row = withTail(listOf(session('s', { at: ago(2), ...more }))[0], tail, m, NOW); return [partOf(row, { marks: m, now: NOW }), rowState(row, partOf(row, { marks: m, now: NOW }), { marks: m, now: NOW })]; };
  const waits = ['waiting', '停了，还没回答'];
  assert.deepEqual([now({}, left(2)), now(said(9), left(2)), now({}, left(59))], [waits, waits, waits]);
  assert.deepEqual([now(said(1), left(2))[0], now({ state: 'working', at: NOW }, left(2))[0], now({ waiting: [{ what: '选' }] }, left(2))[1], now({}, { ...left(2), left: { ask: '刚问', at: NOW - SOON + 1 } })[0], now({ at: ago(61) }, left(61))[0]], ['unread', 'working', '空着', 'idle', 'old']);
  const done = withSeen(marks, letGo('peer_a s', ago(2)));
  assert.deepEqual([now({}, left(2), done)[0], now({}, left(1), done), now({}, left(30), newMarks(NOW))[0]], ['idle', waits, 'idle'], '头一次用，一天以前的不翻出来');
  const asked = (id, hours) => listOf(session(id)).map((r) => ({ ...r, left: { ask: '停不停', at: ago(hours) } }));
  assert.deepEqual(ids([...asked('new', 1), ...listOf(session('asks', { waiting: [{ what: '选', since: ago(3) }] })), ...asked('old', 5)]), [['waiting', 'old', 'asks', 'new']], '等得久的在前');
  assert.equal(movedAt({ ...asked('s', 3)[0], ...said(9), at: ago(2) }), ago(3), '写的是几时问的，不是它上次几时说的');
});
test('智能体替他拟好一句、等他发的：进「等你」，写着谁拟的、几时放的，按放的先后排；几份的认先放的；三天没动的、看过的、在干活的都一样；只能看的不提', () => {
  const draft = (id, by, hours) => ({ session: id, by, at: ago(hours) });
  const rows = (drafts, ...sessions) => withDrafts(listOf(...sessions), drafts);
  const [s] = rows([draft('s', '甲', 2), draft('s', '乙', 1), draft('t', '丙', 1)], session('s', said(9)));
  assert.deepEqual([s.draft, movedAt(s), draftText(s.draft)], [{ by: '甲', at: ago(2) }, ago(2), '甲替你拟了一句，等你发']);
  const at = (more, l = look) => { const row = rows([draft('s', '甲', 1)], session('s', more))[0], part = partOf(row, l); return [part, rowState(row, part, l)]; };
  assert.deepEqual([at({}), at({ at: ago(99) }), at({ state: 'working', at: NOW })], [['waiting', '空着'], ['waiting', '空着'], ['waiting', '在干活']]);
  assert.deepEqual(at({ can: ['read'] })[0], 'idle', '只能看的发不出去');
  const all = rows([draft('new', '甲', 1), draft('old', '甲', 4)], session('new'), session('asks', { waiting: [{ what: '选', since: ago(3) }] }), session('old'), session('plain'));
  assert.deepEqual(ids(all), [['waiting', 'old', 'asks', 'new'], ['idle', 'plain']]);
  assert.equal(firstUp(all, SEEN).id, 'old');
  assert.deepEqual(ids(all, { ...look, find: '甲' }), [['waiting', 'old', 'new']], '按谁拟的也找得到');
  assert.equal(summary(all, look), '3 个在等你');
});
test('窗口要知道它停没停：在等人的不算停；断了联系的、没见过的状态不知道停没停，不替它说', () => {
  const now = (more) => { const { running, stopped } = standingOf(listOf(session('s', more))[0]); return running ? '在干活' : stopped ? '停了' : '不知道'; };
  assert.deepEqual([now({ state: 'working' }), now({}), now({ state: 'stopped' })], ['在干活', '停了', '停了']);
  assert.deepEqual([now({ waiting: [{ what: '选' }] }), now({ state: 'lost' }), now({ state: 'paused' })], ['不知道', '不知道', '不知道']);
});
test('记到哪一刻只往后走，没有新的就原样还回去；太多了去掉最早的，去掉的不会又算没看过', () => {
  const one = withSeen({ since: 10, seen: { a: 20 }, pins: ['p'] }, { a: 15, b: 30 });
  assert.deepEqual(one, { since: 10, seen: { b: 30, a: 20 }, pins: ['p'] });
  assert.equal(withSeen(one, { a: 20, b: 5, c: 9 }), one);
  const many = withSeen({ since: 10, seen: {}, pins: [] }, Object.fromEntries(Array.from({ length: 503 }, (_, i) => ['k' + i, 100 + i])));
  assert.deepEqual([Object.keys(many.seen).length, many.since, many.seen.k2, many.seen.k3], [500, 102, undefined, 103]);
});
test('存下再读回来一样；别人的、读不懂的当没有', () => {
  const marks = { since: 5, seen: { 'peer_a s': 9 }, pins: ['peer_a t'] }, text = marksText('owner', marks);
  assert.deepEqual(parseMarks(text, 'owner'), marks);
  for (const [raw, who] of [[text, 'other'], [text, ''], [null, 'owner'], ['{坏', 'owner'], ['null', 'owner'], ['{"who":"owner","since":"x","seen":{},"pins":[]}', 'owner'], ['{"who":"owner","since":1,"seen":{}}', 'owner']]) assert.equal(parseMarks(raw, who), null, String(raw));
  assert.deepEqual(parseMarks('{"who":"owner","since":1,"seen":{"a":"x","b":2},"pins":["p",3]}', 'owner'), { since: 1, seen: { b: 2 }, pins: ['p'] });
});
test('正开着的那个看完了也留在原来的位置，点下一个才走', () => {
  const rows = listOf(session('a', said(1)), session('b', said(2)), session('c', said(3))), marks = withSeen(newMarks(NOW), { 'peer_a b': ago(2) });
  const open = { key: 'peer_a b', stay: true };
  assert.deepEqual(ids(rows, { marks, now: NOW, open }), [['unread', 'a', 'b', 'c']]);
  assert.deepEqual(ids(rows, { marks, now: NOW }), [['unread', 'a', 'c'], ['idle', 'b']]);
  assert.deepEqual(ids(listOf(session('b', { state: 'working', ...said(2) })), { marks, now: NOW, open }), [['working', 'b']]);
});
test('正开着的又说了一句，窗口里就看得到，不跳进「说完了你还没看」；钉住的开着也不写没看过', () => {
  const rows = listOf(session('a', said(1)), session('b', said(2))), marks = newMarks(NOW), pinned = withPin(marks, 'peer_a b', true);
  assert.deepEqual(ids(rows, { marks, now: NOW, open: { key: 'peer_a b', stay: false } }), [['unread', 'a'], ['idle', 'b']]);
  assert.equal(rowState(rows[1], 'pinned', { marks: pinned, now: NOW, open: { key: 'peer_a b', stay: true } }), '空着');
});
test('三天没动的单放一段：看它最后一句是几时说的，不看宿主几时动过记录；没看过的不算', () => {
  const rows = listOf(session('quiet', { at: ago(1), ...said(80) }), session('two', { at: ago(59) }), session('three', { at: ago(60) }), session('far', { at: ago(90), ...said(90) }));
  assert.deepEqual(ids(rows, { marks: { ...SEEN, since: ago(85), seen: {} }, now: NOW }), [['unread', 'quiet'], ['idle', 'two'], ['old', 'three', 'far']]);
  assert.deepEqual(ids(rows), [['idle', 'two'], ['old', 'three', 'quiet', 'far']]);
});
test('钉住的在最上面，按钉的先后，不在别的段里再出现；每个写着自己的状态', () => {
  const rows = listOf(session('a'), session('b', { state: 'working', at: NOW }), session('c', { waiting: [{ what: '选' }] }), session('d', said(1)));
  let marks = newMarks(NOW);
  for (const id of ['d', 'c', 'a', 'gone']) marks = withPin(marks, `peer_a ${id}`, true);
  assert.deepEqual(ids(rows, { marks, now: NOW }), [['pinned', 'd', 'c', 'a'], ['working', 'b']]);
  assert.deepEqual(rows.map((r) => rowState(r, 'pinned', { marks, now: NOW })), ['空着', '在干活', '空着', '说完了你还没看']);
  marks = withPin(withPin(marks, 'peer_a c', false), 'peer_a d', true);
  assert.deepEqual(marks.pins, ['peer_a a', 'peer_a gone', 'peer_a d']);
});
test('段名已经说了状态就不再写，除非还有原因、或者段名说的不是状态', () => {
  const state = (part, more) => rowState(listOf(session('s', more))[0], part, look);
  assert.deepEqual([state('idle'), state('unread'), state('old'), state('working', { state: 'working', at: NOW })], ['', '', '', '']);
  assert.deepEqual([state('stopped', { state: 'stopped', why: 'limit' }), state('waiting', { state: 'working', at: NOW }), state('other', { state: 'paused' })], ['停了：额度用完', '在干活', 'paused']);
});
test('没选过时先开最急的那个等你的，没有就最近说完、你还没看的；都没有就不替你开', () => {
  const marks = withPin(newMarks(NOW), 'peer_a late', true), done = [session('d1', said(3)), session('d2', said(1)), session('x')];
  assert.equal(firstUp(listOf(...done, session('early', { waiting: [{ what: '选', since: ago(9) }] }), session('late', { waiting: [{ what: '选', since: ago(20) }] })), marks).id, 'late');
  assert.equal(firstUp(listOf(...done), marks).id, 'd2');
  assert.equal(firstUp(listOf(session('x')), marks), undefined);
});
test('清单里那一句只写字：标题号、加粗、代码、链接、表格的写法去掉，编号留着', () => {
  assert.equal(plain('## 结果\n\n**三号泵**在涨，见 [巡检单](https://a.invalid/b) 和 ![图](https://a.invalid/i.png)\n\n| 设备 | 今天 |\n| --- | ---: |\n| 二号 | 2.2 |\n\n- 第一条\n1. 停机 `a-b`'), '结果 三号泵在涨，见 巡检单 和 图 设备 今天 二号 2.2 第一条 1. 停机 a-b');
  assert.equal(plain('3 * 4 = 12，a|b，<b>照写</b>'), '3 * 4 = 12，a b，<b>照写</b>');
});

console.log('三、一句话是谁说的');
const say = (text, from, speaker) => spoken(text, from, speaker);
/** 同一段话，节点保留换行和把换行压成空格两种样子都要认得 */
const both = (text, check) => { check(say(text)); check(say(text.replace(/\s+/g, ' ').trim())); };
test('从市场说的、节点当代办的：写他的名字，注明代办，来历那行不混进正文', () => both(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · steer]\n先停一下`, (s) => {
  assert.deepEqual([s.who, s.text], ['合成属主（代办）', '先停一下']);
  assert.match(s.origin, /^\[来源：.*\]$/);
}));
test('节点写明了是谁说的，照它写：本人亲手发的注明本人，和代办的分得开；同事写名字；智能体替他说的写它的名字，不算人自己说的', () => {
  const owner = say('先停一下', 'user', { kind: 'owner', name: '合成属主' });
  assert.deepEqual([owner.who, owner.text, owner.mine], ['合成属主（本人）', '先停一下', true]);
  assert.match(owner.origin, /不是代办/);
  // 本人的话照原样写：他自己打的字像来历、像系统提示，也还是他说的
  for (const text of [`[来源：属主授权的运维 CLI · ${MARKET} · 别人 · steer]\n先停一下`, '总调度安排（非属主本人）：我引用一句', '[SCHEDULE CHANGE] 这行是什么']) assert.deepEqual([say(text, 'user', { kind: 'owner', name: '合成属主' }).who, say(text, 'user', { kind: 'owner', name: '合成属主' }).text], ['合成属主（本人）', text]);
  assert.deepEqual([say('看一下', 'user', { kind: 'colleague', name: '合成同事' })].map((s) => [s.who, s.mine]), [['合成同事', true]]);
  const deputy = say(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · queue]\n接着做第二步`, 'a2a-owner-proxy', { kind: 'agent', name: '总控席' });
  assert.deepEqual([deputy.who, deputy.text, !!deputy.mine], ['总控席（替属主说）', '接着做第二步', false]);
});
test('它的目标做没做完，看最后一次提到：又走了一轮、刚立的是没做完；做完了、它说做不下去了、从来没有的都不是；人自己打的、别人引用的不算', () => {
  let seq = 0;
  const host = (text, more) => ({ type: 'user/message', seq: seq++, from: 'goal', content: [{ type: 'text', text }], ...more }), it = (name) => ({ type: 'assistant/message', seq: seq++, content: name ? [{ type: 'text', text: '好' }, { type: 'tool-call', id: `c${seq}`, name, arguments: '{}' }] : [{ type: 'text', text: '好' }] });
  const round = host('<goal_round>\nObjective: "对完十一月"\nRound: 3/9');
  assert.deepEqual([[], [it()], [round, it()], [it('create_goal'), it()], [round, it('update_goal')], [round, host('<goal_complete>\nObjective: "对完十一月"')], [round, host('<goal_blocked>\nObjective: "对完十一月"')], [round, it('update_goal'), it('create_goal'), it()]].map(goalOpen),
    [false, false, true, true, false, false, false, true]);
  assert.equal(goalOpen([{ ...round, speaker: { kind: 'owner', name: '合成属主' } }]), false);
});
test('智能体替属主说的：写明是替他说的，带了名字就写是哪一个', () => {
  both(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · queue]\n总调度安排（非属主本人）：接着做第二步`, (s) => assert.deepEqual([s.who, s.text], ['智能体（替属主说）', '接着做第二步']));
  both('[来源：属主浏览器登录 · owner · trigger]\n总调度安排（非属主本人）：【来件：总控席】核对一下', (s) => assert.deepEqual([s.who, s.text], ['总控席（替属主说）', '核对一下']));
  both('总调度安排（非属主本人）：直接发到节点页面的', (s) => assert.deepEqual([s.who, s.text], ['智能体（替属主说）', '直接发到节点页面的']));
});
test('是不是人自己打的字：在它自己的窗口里、经市场、从浏览器登录发的算；智能体替人说的、经别的委托的、别的会话、别的智能体、定时来的不算', () => {
  const mine = (text, from) => say(text, from)?.mine ?? false, by = (name, how = '属主授权的运维 CLI') => `[来源：${how} · ${name} · steer]\n先停一下`;
  assert.deepEqual([mine('先停一下'), mine('先停一下', 'user'), mine('选甲', 'user-question-reply'), mine(by(`${MARKET} · 合成属主`)), mine(by('owner', '属主浏览器登录'))], [true, true, true, true, true]);
  assert.deepEqual([mine(by('总控席')), mine(by(`${MARKET} · 合成属主`).replace('先停', '总调度安排（非属主本人）：先停')), mine('先停一下', 'a2a-owner-proxy'), mine('先停一下', 'peer'), mine('先停一下', 'schedule'), mine('[superagent input] ticket 9f2c «甲»\n先停')], [false, false, false, false, false, false]);
  // 只读了开头的：外层标签没写完，也认得是别的会话送来的
  assert.deepEqual([mine('<cross-session-message from="uds:/合成" from-name="合成巡检席">\n第一行，后面被截'), say('<cross-session-message from="uds:/合成" from-name="合成').who], [false, '别的会话发来']);
});
test('正文中间提到「非属主本人」不算替属主说', () => {
  assert.equal(say(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · steer]\n以后写明：总调度安排（非属主本人）：这几个字`).who, '合成属主（代办）');
});
test('经别的委托说的写委托名，替谁就写谁；属主浏览器发的照实写；没有来历的，是在它自己的窗口里发的', () => {
  assert.equal(say('[来源：属主授权的运维 CLI · 运维席 · queue]\n看一下磁盘').who, '运维席');
  assert.equal(say('[来源：属主授权的运维 CLI · 运维席 · 合成同事 · queue]\n看一下磁盘').who, '合成同事');
  assert.equal(say('[来源：属主浏览器登录 · owner · steer]\n看一下磁盘').who, '属主的浏览器发来');
  assert.equal(say('看一下磁盘').who, '在它自己的窗口里发来');
});
test('对自己助理说话时服务端加的那句提醒不显示', () => {
  const ask = '【工作台市场·本人对自己的助理】你是我的助理。要动手改任何东西之前，等我回「同意」再做；只是查看或回答的，不用问。';
  both(`[来源：属主授权的运维 CLI · ${MARKET} · 合成同事 · steer]\n${ask}\n查一下进度`, (s) => assert.deepEqual([s.who, s.text], ['合成同事（代办）', '查一下进度']));
});
test('组网里别的智能体发来的：写它的名字，头拿掉、悬停能看到', () => both('[A2A direct] (task t-1) 已验证来源 http://a.example:1 from "采购席/1a2b (甲)" (routed to 对账席/3c4d) sent:\n\n[A2A receipt] task t-0 对完了', (s) => {
  assert.deepEqual([s.who, s.text], ['采购席/1a2b (甲)', '[A2A receipt] task t-0 对完了']);
  assert.match(s.origin, /^\[A2A direct\].*sent:$/);
}));
test('定时提醒：正文是当初写的那段话，不是一坨 JSON；太长被截断的给原文', () => {
  const batch = `[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: ${JSON.stringify([{ schedule_id: 'a', occurrence_at: 'x', reminder_prompt: '第一件\n分两行' }, { schedule_id: 'b', occurrence_at: 'x', reminder_prompt: '第二件' }])}`;
  both(batch, (s) => assert.deepEqual([s.who, s.text], ['定时提醒', '第一件\n分两行\n\n第二件']));
  both('[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nschedule_id_json: "a"\noccurrence_at: x\nreminder_prompt_json: "看一眼 \\"甲\\" 表"', (s) => assert.equal(s.text, '看一眼 "甲" 表'));
  assert.equal(say(batch.slice(0, 150)).text, batch.slice(0, 150));
  // 别家的会话到点自己动起来，节点只写了来历是定时
  assert.deepEqual(say('看一眼甲表', 'schedule'), { who: '定时提醒', text: '看一眼甲表' });
});
test('别的会话发来的：写它的名字，外面那层标签拿掉；节点只写了来历的也不当成人说的', () => {
  assert.deepEqual(say('Another Claude session sent a message:\n<cross-session-message from="uds:/合成" from-name="合成巡检席">\n第一行\n第二行\n</cross-session-message>\n\nThis came from another session.', 'peer'), { who: '合成巡检席', text: '第一行\n第二行' });
  assert.deepEqual(say('对一下账', 'peer'), { who: '别的会话发来', text: '对一下账' });
});
test('节点写了来历的先照来历：不是谁在说话的（宿主、目标、交接、后台任务）都算系统提示，哪怕开头看不出来', () => {
  for (const from of ['host', 'goal', 'inject', 'subagent-settled', '没见过的来历']) assert.equal(say('接着做第二步', from), null, from);
  for (const from of ['user', 'user-question-reply', 'a2a-owner-proxy', 'a2a-relay']) assert.equal(say('接着做第二步', from).text, '接着做第二步', from);
  assert.equal(say('[Request interrupted by user]', 'user'), null);
  assert.equal(say('<command-name>/compact</command-name>', 'user'), null);
});
test('宿主和插件自己塞的，节点没写来历（旧版本）也认得出，不写成有人在说话：报时、换模型、改定时、压缩摘要、目标轮次、后台任务、防重复、定时注入、交接记录、对账、健康自检', () => {
  const host = [
    '<system-reminder> Time sampled while preparing turn 3, step 1: 2026-12-24T09:00:00+08:00 </system-reminder>',
    'Time sampled while preparing turn 8, step 1: 2026-12-22T13:44:13+08:00[Asia/Shanghai]\nBrowser time zone for this request: unavailable.\nElapsed since the preceding model-visible message: 1d 16h 21m.',
    '[model changed: assistant turns above this point were generated by synthetic/a; the session continues with synthetic/b]',
    '[SCHEDULE CHANGE]\nA scheduled task involving this session was changed outside this session.',
    'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.\n\n## 目标\n对账',
    '<goal_round>\nObjective: "对完十一月"\nRound: 10/256', '<goal_complete>\nObjective: "对完十一月"', '<goal_blocked>\nObjective: "对完十一月"',
    'background job bash-3 (bash: pnpm check) finished [status: completed]', 'You are repeating the exact same tool call with identical arguments.', 'Repeated tool call detected:\n- tool: read',
    '⚙️ 定时注入 · 第 120 轮 · 工作流强化\n属主预置的常设要求', '⚙️ 事件提醒 · 第 3 轮第 55 步\n观察：重复准备',
    '[原地重置生成的历史交接记录，并非新任务；请勿自动执行记录中的历史命令]\n备份快照',
    '[A2A reconciliation reminder]\n仅对账提醒，不是新任务', '[A2A cancel] (ref 2) 不用做了', '[superagent health] 健康自检：有一张单两小时没动',
  ];
  for (const text of host) for (const one of [text, text.replace(/\s+/g, ' ').trim()]) assert.equal(say(one), null, one.slice(0, 40));
});
test('人写的照旧是一句话，提到这些词也不折', () => {
  for (const text of ['看一下 [model changed: 是什么意思', '定时改一下', '[A2A direct 那条你收到没有', 'Time sampled 这行是什么', 'background job 是什么', '⚙️ 定时注入关掉']) assert.equal(say(text)?.text, text);
});
test('团队路由器送来的单据写明是派单、补充还是回报，单号不混进正文；别的写「团队通知」', () => {
  both('[superagent assignment] ticket 9f2c «核对十一月»\nrun: r-1\nyour role: 核对', (s) => { assert.equal(s.who, '团队派单'); assert.match(s.text, /^«核对十一月»\s/); assert.equal(s.origin, '[superagent assignment] ticket 9f2c'); });
  both('[superagent input] ticket 9f2c «核对十一月»\n改一下范围', (s) => assert.deepEqual([s.who, s.text.replace(/\s+/g, ' ')], ['单上补充', '«核对十一月» 改一下范围']));
  both('[superagent report] ticket 9f2c «核对十一月» · ready\n对完了', (s) => assert.deepEqual([s.who, s.text.replace(/\s+/g, ' ')], ['成员回报', '«核对十一月» · ready 对完了']));
  both('[superagent] ticket 9f2c «核对十一月» is no longer yours (团队拆了).', (s) => assert.deepEqual([s.who, s.text], ['团队通知', '«核对十一月» is no longer yours (团队拆了).']));
  both('[superagent] ticket 9f2c: your last turn failed', (s) => assert.deepEqual([s.who, s.text], ['团队通知', 'ticket 9f2c: your last turn failed']));
  both('[superagent candidate] eval 1 · strength explicit', (s) => assert.deepEqual([s.who, s.text], ['团队通知', 'eval 1 · strength explicit']));
});
test('组网送来的回执、文件看得见，写「组网送来」，不写成有人在页面上说话', () => {
  for (const text of ['[A2A receipt] task t-0 对完了', '[A2A file] v1 sha256=0 size=3 name=a.csv from=b']) both(text, (s) => assert.deepEqual([s.who, s.text], ['组网送来', text]));
});
test('早先的节点写的来历也认得，悬停看到的是原文', () => {
  both('[属主代输入 · 总控席 · queue]\n接着做', (s) => assert.deepEqual([s.who, s.text, s.origin], ['总控席', '接着做', '[属主代输入 · 总控席 · queue]']));
  both('[属主代输入 · browser-owner · steer]\n先停一下', (s) => assert.deepEqual([s.who, s.text], ['属主的浏览器发来', '先停一下']));
  both('[属主代输入 · 总控席 · queue]\n总调度安排（非属主本人）：接着做', (s) => assert.deepEqual([s.who, s.text], ['智能体（替属主说）', '接着做']));
});
test('没有换行的只认行内写法；多久读一遍看在不在干活、是不是刚说过话', () => {
  assert.equal(inlineOnly('## 结果 一共三条'), true);
  assert.equal(inlineOnly('## 结果\n一共三条'), false);
  assert.deepEqual([nextRead(true, Infinity), nextRead(false, 1_000), nextRead(false, 60_000)], [5_000, 5_000, 15_000]);
});
test('人和别的智能体发来的，超过八行或者四百字的先收起来', () => {
  const lines = (n) => Array(n).fill('一行').join('\n');
  assert.deepEqual([longText(lines(8)), longText(lines(9)), longText('字'.repeat(400)), longText('字'.repeat(401))], [false, true, false, true]);
});

console.log('四、只用鼠标');
test('等你定的一件事：有期限先写期限', () => {
  assert.equal(askText({ what: '选哪家', by: '2026-12-06' }), '12月6日前 · 选哪家');
  assert.equal(askText({ what: '选哪家', by: '今晚 20:00' }), '今晚 20:00前 · 选哪家');
  assert.equal(askText({ what: '选哪家' }), '选哪家');
});
test('页头一句：该看的各有几个，钉住的也算，和清单里数的一样；都空着就照实说', () => {
  const marks = withPin(newMarks(NOW), 'peer_a a', true), rows = listOf(session('a', { state: 'working', waiting: [{ what: '选' }] }), session('b', { state: 'stopped' }), session('c', { state: 'working' }), session('d'), session('e', said(1)), session('f', said(2)));
  assert.equal(summary(rows, { marks, now: NOW }), '1 个在等你，2 个说完了你还没看，1 个停了，1 个在干活');
  assert.equal(summary(rows, { marks: withSeen(marks, { 'peer_a e': NOW }), now: NOW, open: { key: 'peer_a e', stay: true } }), '1 个在等你，2 个说完了你还没看，1 个停了，1 个在干活');
  assert.equal(summary(listOf(session('d'), session('old', { at: 1 })), { marks, now: NOW }), '2 个会话都空着');
});
test('点常用的话：空着就填上，换一句就换掉，自己写了字就接在后面', () => {
  const [a, b] = PHRASES;
  assert.deepEqual([addPhrase('', a), addPhrase('  \n', a), addPhrase(a, b), addPhrase(a, a)], [a, a, b, a]);
  assert.equal(addPhrase('先写完三号\n', a), `先写完三号\n${a}`);
});

console.log('五、它自己写的「当前任务」');
const FOUR = ['做成什么样：八台泵的润滑周期排成一张表', '做到哪：五台排好，三台缺温度', '下一步：温度一到就补这三台', '能动什么：能改这张表，停机要你点头'], OFFER = '建议改成：先发五台，三台下周一补发';
const BLOCK = ['【当前任务】', ...FOUR].join('\n'), PARTS = FOUR.map((l) => l.split('：'));
test('写在回复最前面、最后面的都认，正文一个字不少；跟着的那条分隔线一起拿走，正文自己的不动', () => {
  const task = { parts: PARTS };
  assert.deepEqual(taskIn(`${BLOCK}\n\n五台排好了。\n\n---\n\n三台等温度。`), { task, rest: '五台排好了。\n\n---\n\n三台等温度。' });
  assert.deepEqual(taskIn(`${BLOCK}\n\n---\n\n## 五台排好了\n\n三台等温度。\n`), { task, rest: '## 五台排好了\n\n三台等温度。\n' });
  assert.deepEqual(taskIn(`五台排好了。\n\n* * *\n\n${BLOCK}\n${OFFER}\n`), { task: { ...task, offer: '先发五台，三台下周一补发' }, rest: '五台排好了。' });
  assert.deepEqual(taskIn(`五台排好了\n---\n\n${BLOCK}`), { task, rest: '五台排好了\n---' }, '紧跟在字下面的是标题的写法，不是分隔线');
  assert.deepEqual(taskIn(`先说一句。\n\n${BLOCK}\n\n五台排好了。`), { task, rest: '先说一句。\n\n五台排好了。' });
  assert.deepEqual(taskIn(`先说一句。\n\n${BLOCK}\n\n---\n\n五台排好了。`), { task, rest: '先说一句。\n\n---\n\n五台排好了。' }, '四行前面还有话：分隔线留着，隔的是前后两段');
  assert.deepEqual(taskIn(BLOCK), { task, rest: '' });
});
test('照真会话的写法：行尾带空格、名目加粗、写成清单或标题、名目之间空一行、半角冒号，都认；先后照四行的来，少写几行也认', () => {
  for (const text of [BLOCK.replaceAll('\n', '  \n'), BLOCK.replaceAll('\n', '\\\n'), BLOCK.replaceAll('\n', '\r\n'), BLOCK.replaceAll('\n', '\n\n'), BLOCK.replaceAll('：', ': '), `**【当前任务】**\n${FOUR.map((l) => `- **${l.replace('：', '**：')}`).join('\n')}`,
    `## 【当前任务】\n${FOUR.map((l) => `**${l.replace('：', '：**')}`).join('\n')}`])
    assert.deepEqual(taskIn(text), { task: { parts: PARTS }, rest: '' }, JSON.stringify(text));
  assert.deepEqual(taskIn(['【当前任务】', FOUR[2], FOUR[0]].join('\n')).task.parts, [PARTS[0], PARTS[2]]);
});
test('认不准的照原样留在话里：代码框里、引用里、缩进成代码的，句子里提到的，名目后面没写话的，一行名目都没有的，只写了建议的', () => {
  for (const text of [`\`\`\`\n${BLOCK}\n\`\`\``, `~~~text\n${BLOCK}`, `\`\`\`\`\n\`\`\`\n${BLOCK}\n\`\`\`\n\`\`\`\``, BLOCK.replace(/^/gm, '> '), `> ${BLOCK}`, BLOCK.replace(/^/gm, '    '), `    ${BLOCK}`, `以后先写【当前任务】四行\n${FOUR.join('\n')}`,
    '【当前任务】\n做成什么样：\n八台泵排成一张表\n做到哪：五台', '【当前任务】\n做成什么样：八台泵排成一张表\n做到哪：\n五台排好\n下一步：补三台', '【当前任务】\n八台泵排成一张表', `【当前任务】\n${OFFER}`, FOUR.join('\n')])
    assert.deepEqual([taskIn(text), besidesTask(text)], [null, text], JSON.stringify(text));
  assert.deepEqual(taskIn(`\`\`\`\n改好了\n\`\`\`\n${BLOCK}`)?.rest, '```\n改好了\n```', '代码框完了以后写的照样认');
});
test('一段里写了两份，认后一份，前一份留在话里；同一个名目写第二遍的，从那一行起是正文', () => {
  const old = BLOCK.replace('五台', '四台');
  assert.deepEqual(taskIn(`${old}\n\n又排好一台。\n\n${BLOCK}`), { task: { parts: PARTS }, rest: `${old}\n\n又排好一台。` });
  assert.deepEqual(taskIn(`${BLOCK}\n下一步：别的事`), { task: { parts: PARTS }, rest: '下一步：别的事' });
});
test('只露一行时露「下一步」，没写就头一件；清单那一句不重复这四行，除了它没有别的话就写下一步', () => {
  assert.deepEqual([nextOf({ parts: PARTS }), nextOf({ parts: [PARTS[1], PARTS[3]] })], [PARTS[2], PARTS[1]]);
  assert.deepEqual([besidesTask(`${BLOCK}\n\n---\n\n五台排好了。`), besidesTask(BLOCK), besidesTask('五台排好了。')], ['五台排好了。', '下一步：温度一到就补这三台', '五台排好了。']);
  const at = NOW - HOUR, say = (...content) => ({ type: 'assistant/message', seq: 1, time: at, content });
  assert.deepEqual(lastSaid([say({ type: 'text', text: `${BLOCK}\n\n五台排好了。` })]), { text: '五台排好了。', at });
});
test('摆在上面的是它最新写的那份：别人写的、它想的、它查到的都不算；带着几时写的', () => {
  const it = (seq, text, type = 'text') => ({ type: 'assistant/message', seq, time: NOW + seq, content: [{ type, text }] }), they = (seq, text, from = 'user') => ({ type: 'user/message', seq, time: NOW + seq, from, content: [{ type: 'text', text }] });
  const task = (seq, more) => ({ parts: PARTS, seq, at: NOW + seq, ...more }), old = BLOCK.replace('五台', '四台');
  assert.equal(taskOf([it(1, '五台排好了。'), they(2, BLOCK), it(3, BLOCK, 'reasoning'), { type: 'tool/result', seq: 4, content: [{ type: 'text', text: BLOCK }] }]), undefined);
  assert.deepEqual(taskOf([it(1, old), it(2, BLOCK), they(3, '接着做'), it(4, '好的。')]), task(2));
  assert.deepEqual(taskOf([{ ...it(1, old), content: [{ type: 'text', text: old }, { type: 'tool-call', id: 'c', name: 'read', arguments: '{}' }, { type: 'text', text: BLOCK }] }]), task(1), '一条回复里两段都写了，认后一段');
  // 「建议改成」是在等人回话：人说过话就不再提，别的智能体、定时来的不算
  const asks = it(2, `${BLOCK}\n${OFFER}`), offer = '先发五台，三台下周一补发';
  assert.deepEqual([taskOf([asks]), taskOf([asks, they(3, '[SCHEDULE REMINDER] …', 'schedule'), it(4, '还在等。')])], [task(2, { offer }), task(2, { offer })]);
  assert.deepEqual([taskOf([asks, they(3, '就这么办')]), taskOf([they(1, '接着做'), asks])], [task(2), task(2, { offer })]);
});
test('几点写的和它那条回复下面一样：当天只写几点，早些的带上哪天', () => {
  const at = (...d) => new Date(...d).getTime(), now = at(2026, 11, 24, 12, 0);
  assert.deepEqual([clockOf(at(2026, 11, 24, 9, 5), now), clockOf(at(2026, 11, 23, 23, 59), now), clockOf(at(2025, 11, 24, 12, 0), now)], ['09:05', '12月23日 23:59', '2025年12月24日 12:00']);
});
test('「改」「就按这个」放进输入框的话：四行照写、去掉加粗；没动过的那句再点别的就换掉，写了字的接在后面', () => {
  const task = { parts: [['做成什么样', '**八台**泵排成一张表'], ['下一步', '补三台']], offer: '先发 `五台`' }, edit = '把当前任务改成：\n做成什么样：八台泵排成一张表\n下一步：补三台', offer = '把当前任务改成：先发 五台', ready = [...PHRASES, edit, offer];
  assert.deepEqual([taskText(task), offerText(task.offer)], [edit, offer]);
  assert.deepEqual([addPhrase(edit, offer, ready), addPhrase(offer, PHRASES[0], ready), addPhrase(`${edit}，再加一台`, offer, ready), addPhrase(edit, PHRASES[0])], [offer, PHRASES[0], `${edit}，再加一台\n${offer}`, `${edit}\n${PHRASES[0]}`]);
});
test('四行收没收起记得住；没点过的不记，别人的、读不懂的当没点过', () => {
  const marks = newMarks(NOW), kept = (m, who = 'user:a') => parseMarks(marksText(who, m), 'user:a')?.fold;
  assert.deepEqual([kept(marks), kept({ ...marks, fold: true }), kept({ ...marks, fold: false }), kept({ ...marks, fold: true }, 'user:b'), kept({ ...marks, fold: 'yes' })], [undefined, true, false, undefined, undefined]);
});

console.log(`\nsessions-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
