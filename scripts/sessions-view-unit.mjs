/**
 * 「会话」页的判断（web/src/sessions-view.ts）：清单怎么分、怎么排、怎么找，窗口里一句话是谁说的。
 *   node scripts/sessions-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { addPhrase, allRows, alone, answered, answeredBy, askText, AT_DIALOG, badgeOf, barredBy, beside, boxed, canReply, choosing, CLICK_IT, clockOf, compareHarness, countText, covered, deskPlace, draftText, elsewhere, filterRows, firstUp, forget, goalLine, goalNow, goalOpen, goOf, HARNESS_ORDER, harnessCounts, harnessText, heldText, includesDsh, inlineOnly, inPlace, inRound, keptText, lastSaid, letAllGo, letAsk, letGo, letNeed, longText, lookFirst, marksText, modelWay, MORE_ROUNDS, moreRounds, movedAt, muteText, needsOf, newMarks, nextRead, noStopText, noteAsleep, noteAwake, noteReplied, noteStopped, offerText, outsideRows, parseMarks, partOf, parts, pauseFirst, PHRASES, phrasesFor, pickedSession, picks, placesOf, plain, putText, readsWhen, sessionParams, siteOf, SOON, spoken, standingOf, stillAsked, stillAsks, stillAsleep, stillTold, swapPhrase, tailOf, tally, taskOf, taskText, taskWords, tellsAsks, tellsHeld, toggleHarness, toneOf, unanswered, unread, unsent, WATCH_ADD_ROUNDS_DESC, WATCH_NO_DEPUTY, WATCH_NO_NUDGE, WATCH_STALE, WATCH_STALE_MS, WATCH_WAITING, watchCanNudge, watchLine, watchRoundLine, withAnswered, withChoice, withDrafts, withLive, withPin, withSeen, withTail, worthAsk, worthLook, worthScan } from '../web/src/sessions-view.ts';
import { besidesTask, nextOf, taskIn } from '../server/src/task-lines.ts';
import { chosenText, choiceText, leftText, nameOf } from '../web/src/choice-view.ts';
import { notWoken } from '../web/src/seat-session.ts';
import { aboutOf as besideOf, lineOf, taskOn } from '../web/src/session-line.ts';
import { reportCommands, reportStatus } from '../web/src/session-report.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e.message).split('\n').slice(0, 14).join('\n    ')); }
}
const node = (id, address = `${id}.example:1`) => ({ id, address, url: `http://${address}`, paired: true });
const NOW = Date.parse('2026-12-24T12:00:00+08:00'), HOUR = 3_600_000, ago = (hours) => NOW - hours * HOUR;
/** 先打开哪个：照写死的这个「现在」算，不看今天几号 */
const first = (rows, marks) => firstUp(rows, marks, NOW);
const ALL = ['read', 'say', 'stop'];
const session = (id, more = {}) => ({ id, name: `会话${id}`, harness: 'dsh', state: 'idle', can: ALL, at: ago(5), ...more });
/** 从头到尾都看过、什么都没钉 */
const SEEN = { since: NOW, seen: {}, pins: [] }, look = { marks: SEEN, now: NOW };
const listOf = (...sessions) => allRows([{ node: node('peer_a'), sessions }]);
const ids = (rows, l = look) => parts(rows, l).map((g) => [g.part, ...g.rows.map((r) => r.id)]);
/** 一行的状态：签上的字，有几件等他的小标，后面跟着没说完的 */
const sign = (r, l = look) => [badgeOf(r, l).text, countText(r, l.now), beside(r, l.now)].filter(Boolean).join('｜');
/** 清单上写的那一句、它前面说的；全景上单独摆出来怎么写、按钮上写什么。都看最要紧的那一件 */
const askLine = (r) => needsOf(r, NOW)[0]?.ask ?? '', aboutOf = (r) => needsOf(r, NOW)[0]?.about ?? '';
const homeLine = (r) => { const [need] = needsOf(r, NOW); return need ? need.alone ?? need.ask : plain(r.said?.text ?? ''); }, homeGo = (r) => { const [need] = needsOf(r, NOW); return need ? goOf(r, need) : '去看'; };
/** 页头的几张小卡 */
const top = (rows, l = look) => tally(rows, l).map((x) => `${x.n} ${x.text}`).join('，');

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
  const owned = (...names) => allRows([{ node: node('peer_a'), sessions: names.map((name, i) => session(`x${i}`, { machine: { id: `m${i}`, name } })) }]).map((r) => [r.where, r.place]);
  assert.deepEqual([owned("synthetic's Mac mini", '合成办公室电脑'), owned('synthetic’s Mac mini', 'other’s Mac mini'), owned("synthetic's Mac mini", 'Mac mini'), owned("it's")],
    [[['Mac mini', "synthetic's Mac mini"], ['合成办公室电脑', '合成办公室电脑']], [['synthetic’s Mac mini', 'synthetic’s Mac mini'], ['other’s Mac mini', 'other’s Mac mini']], [["synthetic's Mac mini", "synthetic's Mac mini"], ['Mac mini', 'Mac mini']], [["it's", "it's"]]], '「谁的 Mac mini」只写机器，悬停看全名；写短了分不开的写全');
  const told = (id, name) => session(id, { harness: 'antigravity', can: [], machine: { id: 'm1', name } });
  assert.deepEqual(allRows([{ node: node('peer_a'), sessions: [told('antigravity:1', '机器一'), told('antigravity:2', '机器一的 Linux')] }]).map((r) => r.where), ['机器一', '机器一']);
});
test('它那台 DSH 的网页：节点自己的 DSH 会话才有，别家的、别的机器上的没有', () => {
  const rows = allRows([{ node: node('peer_a'), sessions: [session('s1'), session('claude-code:1', { harness: 'claude-code' }), session('s2', { machine: { id: 'm2', name: '机器二' } })] }]);
  assert.deepEqual(rows.map((r) => r.site), ['http://peer_a.example:1', undefined, undefined]);
});
test('「在 DSH 打开」：那台认得的，地址直接到这个会话，写明没登录的要再点一次；不认得的开首页，写明按名字找', () => {
  const at = (direct) => siteOf(allRows([{ node: node('peer_a'), direct, sessions: [session('session-0a', { name: '点检排班' })] }])[0]);
  assert.deepEqual(at(true), { href: 'http://peer_a.example:1/#a2a-session=session-0a', title: '直接打开这个会话。那台还没登录的话，先登录，再点一次' });
  assert.deepEqual([at(false), at(undefined)], Array(2).fill({ href: 'http://peer_a.example:1', title: '打开后按名字找：点检排班' }));
  assert.equal(siteOf({ site: 'http://peer_a.example:1', direct: true, id: 'a&b=c#d', name: '甲' }).href, 'http://peer_a.example:1/#a2a-session=a%26b%3Dc%23d', '编号里有什么都只是编号');
});
test('在等人的不管什么状态都进「等你」；没见过的状态进「其他」，原样写出来', () => {
  const at = (more) => partOf(listOf(session('s', more))[0], look);
  assert.deepEqual([at({ state: 'stopped', waiting: [{ what: '选一个' }] }), at({ state: 'working', waiting: [{ what: '选一个' }] }), at({ waiting: [] }), at({ state: 'paused' })], ['waiting', 'waiting', 'idle', 'other']);
  assert.equal(sign(listOf(session('s', { state: 'paused' }))[0]), 'paused');
});
test('签只说它自己此刻怎样：有事等他、还在干活的写在干活，几件另放小标；真停下来、不答就动不了的才写「停着等你」，只有那一件的不再放小标', () => {
  const two = [{ what: '留不留旧表？', since: ago(3) }, { what: '日报几点发？', since: ago(2) }], one = two.slice(0, 1), at = (more) => sign(listOf(session('s', { at: NOW, ...more }))[0]);
  assert.deepEqual([at({ state: 'working', waiting: two }), at({ state: 'working', waiting: one }), at({ waiting: two }), at({ waiting: one }), at({ state: 'lost', waiting: one }), at({ state: 'stopped', why: 'error', waiting: one, harness: 'claude-code' }), at({ state: 'paused', waiting: one })],
    ['在干活｜2 件等你定', '在干活｜1 件等你定', '空着｜2 件等你定', '空着｜1 件等你定', '断了｜1 件等你定', '停了｜1 件等你定｜出错', 'paused｜1 件等你定'], '因为出错停下的，答了那一件也动不了：不写停着等你');
  assert.deepEqual([at({ state: 'stopped', why: 'dialog', waiting: one }), at({ state: 'stopped', why: 'dialog', waiting: two }), at({ state: 'working', waiting: [{ what: '停哪台？ 选项：1. 三号；2. 四号。去它的窗口里点。', since: ago(1) }] }), at({ state: 'working', waiting: [...one, { what: '停哪台？ 选项：1. 三号；2. 四号。去它的窗口里点。', since: ago(1) }] })],
    ['停着等你', '停着等你｜2 件等你定', '停着等你', '停着等你｜2 件等你定'], '弹着一道题的，报上来写着在干活，也动不了');
});
test('一个会话里等他的几件：不答就动不了的在前，再是有期限的、近的更前，其余新挂的在前；它最后那句在问他的也算一件，他问了没答完的，上面一件都没有才算', () => {
  const [r] = listOf(session('s', { at: NOW, state: 'working', waiting: [{ what: '甲？', since: ago(1) }, { what: '乙？', since: ago(9) }, { what: '丙？', since: ago(2), by: '2026-12-25' }, { what: '丁？ 选项：1. 是；2. 否。去它的窗口里点。', since: ago(0.1) }] }));
  const held = [{ id: 'd1', session: 's', by: '甲助理', at: ago(5) }, { id: 'd2', session: 's', by: '乙助理', at: ago(4), todo: { title: '去量一下', by: NOW + HOUR } }];
  assert.deepEqual(needsOf({ ...r, held }, NOW).map((n) => [n.kind, n.ask, n.at, n.until]), [['asked', '丁？', ago(0.1), undefined], ['todo', '去量一下', ago(4), NOW + HOUR], ['asked', '12月25日前 · 丙？', ago(2), new Date(2026, 11, 26).getTime() - 1],
    ['asked', '甲？', ago(1), undefined], ['draft', '甲助理替你拟了一句，等你发', ago(5), undefined], ['asked', '乙？', ago(9), undefined]]);
  assert.equal(new Set(needsOf({ ...r, held }, NOW).map((n) => n.key)).size, 6);
  const rest = { ...listOf(session('s', { at: ago(1) }))[0], asks: { ask: '停不停？', at: ago(1) } };
  assert.deepEqual([needsOf(rest, NOW), needsOf({ ...rest, held }, NOW), needsOf({ ...rest, state: 'working' }, NOW)].map((all) => all.map((n) => n.kind)), [['asks'], ['todo', 'asks', 'draft'], []]);
  assert.deepEqual(needsOf({ ...rest, asks: undefined, left: { ask: '排到哪了', at: ago(1) }, held }, NOW).map((n) => n.kind), ['todo', 'draft']);
  assert.deepEqual([badgeOf(rest, look).text, badgeOf({ ...rest, held }, look).text, badgeOf({ ...rest, asks: undefined, held }, look).text], ['停着等你', '停着等你', '空着'], '它最后在问他，记着别的事也一样是停着等他');
  const stand = { ...listOf(session('s', { at: NOW, state: 'stopped', why: 'dialog', waiting: [{ what: '停哪台？', since: ago(0.1) }] }))[0], choice: { at: ago(0.1), until: NOW + HOUR, questions: [{ question: '停哪台？', options: [] }] } };
  assert.deepEqual([needsOf(stand, NOW).map((n) => n.kind), needsOf({ ...stand, choice: { ...stand.choice, over: NOW } }, NOW).map((n) => n.kind)], [['choice'], ['asked', 'choice']], '停在那道题上，节点也说了：是同一件；过了时间没人答的，另有在问的照算');
});
const Q = (key, more = {}) => ({ what: '停哪台？', key, since: ago(0.1), questions: [{ id: 'a', question: '停哪台？', options: [{ label: '三号（推荐）' }, { label: '四号' }] }], ...more }), MAC = { harness: 'claude-code', machine: { id: 'm1', name: '合成 Mac', seen_at: NOW } };
test('那台给了编号和选项的几题：停在弹窗上的，不答它就动不了，几题、还剩多久写在状态旁边；问了没停手的（Codex）几件各是一件，签上照写它在干活', () => {
  const say = (more) => { const [r] = listOf(session('s', more)); return [needsOf(r, NOW).map((n) => [n.key, n.stops, n.until, n.rest, n.choose?.questions.length]), sign(r), partOf(r, look)]; }, stop = { state: 'stopped', why: 'dialog', at: ago(0.1) };
  assert.deepEqual(say({ ...stop, waiting: [Q('k1', { until: NOW + 9 * 60_000 })] }), [[['choice k1', true, NOW + 9 * 60_000, '', 1]], '停着等你｜还剩 9 分钟', 'waiting']);
  assert.deepEqual(say({ ...stop, ...MAC, can: ['read'], mute: 'window', waiting: [Q('k2', { questions: [...Q().questions, { id: 'b', question: '几点？', options: [] }] })] }), [[['choice k2', true, undefined, '一共 2 题', 2]], '停着等你｜2 题', 'waiting']);
  assert.deepEqual(say({ state: 'working', at: NOW, harness: 'codex', machine: MAC.machine, waiting: [Q('k3', { since: ago(1) }), Q('k4')] }), [[['choice k4', false, undefined, '', 1], ['choice k3', false, undefined, '', 1]], '在干活｜2 件等你定', 'waiting']);
});
test('同一道题两种写法都报了，留带编号的；写成一句话的那份、记录里认出来的那份，都不再当成另一件', () => {
  const line = { what: '第 1 题：停哪台？ 选项：1. 三号；2. 四号。去它的窗口里点。', since: ago(0.1) }, noted = { what: '留不留旧表？', since: ago(3) }, at = (more) => listOf(session('s', { ...MAC, state: 'stopped', why: 'dialog', at: ago(0.1), ...more }))[0];
  assert.deepEqual([needsOf(at({ waiting: [line, Q('k1'), noted] }), NOW).map((n) => n.key.split(' ')[0]), needsOf(at({ waiting: [line] }), NOW).map((n) => n.kind)], [['choice', 'asked'], ['asked']]);
  const choice = { seq: 9, at: ago(0.1), questions: Q().questions, what: '' }, near = (more) => withChoice(listOf(session('s', { goal: null, state: 'working', at: ago(0.1), ...more }))[0], { choice }, { ...SEEN, since: ago(9) });
  assert.deepEqual([near({ waiting: [Q('k1')], state: 'stopped', why: 'dialog' }).choice, near({}).choice, near({ goal: undefined }).choice?.seq, near({ waiting: [{ what: '选停机窗口' }] }).choice?.seq], [undefined, undefined, 9, 9], '说得出题目的那台以它为准；说不出来的、只给了一句话的，照记录');
  assert.deepEqual([{ goal: null }, { goal: { state: 'active', rounds: 1, maxRounds: 9 } }, {}, { goal: null, waiting: [{ what: '选' }] }, { goal: null, waiting: [Q('k')] }].map(tellsAsks), [true, true, false, false, true]);
});
test('在这里答了的先收走：它停着等的都答了，就算接着干活；还有别的在等的照旧停着；没答的那几件不动', () => {
  const at = (...waiting) => listOf(session('s', { state: 'stopped', why: 'dialog', at: ago(0.1), waiting }))[0], out = new Set(['talk peer_a s choice k1']), say = (r) => [r.state, r.why, r.waiting?.map((w) => w.key ?? w.what)];
  assert.deepEqual([say(withAnswered(at(Q('k1')), out)), say(withAnswered(at(Q('k1'), Q('k2')), out)), say(withAnswered(at(Q('k2')), out))], [['working', undefined, []], ['stopped', 'dialog', ['k2']], ['stopped', 'dialog', ['k2']]]);
  const one = at(Q('k2')); assert.equal(withAnswered(one, out), one, '没变的原样还回去');
  const permit = { ...at(Q('k1')), permits: [{ key: 'p', options: [] }] }; assert.equal(withAnswered(permit, out).state, 'stopped', '还等他批一步的');
});
test('先打开哪个：能在这里答的题，它自己的窗口说不了话也先打开；写成一句话、要去别处点的不先开', () => {
  const at = (id, more) => session(id, { ...MAC, can: ['read'], state: 'stopped', why: 'dialog', at: ago(0.1), ...more });
  assert.equal(first(listOf(at('claude-code:1', { waiting: [{ what: '选哪家？ 选项：1. 甲；2. 乙。去它的窗口里点。' }] }), at('claude-code:2', { at: ago(0.2), waiting: [Q('k1', { since: ago(0.2) })] })), SEEN).id, 'claude-code:2');
});
test('摆出来的不挪位置，后来的接在后面；没了的拿掉，回来了也算后来的', () => {
  const at = (was, ...keys) => inPlace(was, keys.map((key) => ({ key }))).map((x) => x.key).join('');
  assert.deepEqual([at([], 'a', 'b'), at(['b', 'c'], 'a', 'b', 'c', 'd'), at(['b', 'x'], 'a', 'b'), at(['a'])], ['ab', 'bcad', 'ba', '']);
});
test('期限只写了哪天的，算到那天结束：写今天的，今天没过完就不算过了；写了几点的照那个时刻；认不出是几时的不算有期限', () => {
  const until = (by) => needsOf(listOf(session('s', { waiting: [{ what: '定一下', by }] }))[0], NOW)[0].until;
  assert.deepEqual([until('2026-12-24'), until('2026-12-31'), until(' 2026-12-24 ')], [new Date(2026, 11, 24, 23, 59, 59, 999).getTime(), new Date(2027, 0, 1).getTime() - 1, new Date(2026, 11, 25).getTime() - 1]);
  assert.deepEqual([until('2026-12-24T18:00:00+08:00'), until('下周'), until(''), until(undefined), until('2026-13-45')], [Date.parse('2026-12-24T10:00:00Z'), undefined, undefined, undefined, undefined]);
  const says = (by) => { const { ask, alone } = needsOf(listOf(session('s', { waiting: [{ what: '用哪家的油？', by }] }))[0], NOW)[0]; return [ask, alone]; };
  assert.deepEqual([says('2026-12-31'), says('下周')], [['12月31日前 · 用哪家的油？', '用哪家的油？'], ['下周前 · 用哪家的油？', undefined]], '全景上几时前另有一栏：认得出是几时的，不写两遍；认不出的留在那一句里');
});
test('停在它自己窗口弹窗上的算「等你」，写明要到那台上去点；说了问什么的照它说的写', () => {
  const marks = newMarks(NOW), stop = (more = {}) => listOf(session('claude-code:1', { harness: 'claude-code', state: 'stopped', why: 'dialog', can: [], ...more }))[0], at = (r, m = marks) => withTail(r, undefined, m, NOW);
  const r = at(stop());
  assert.deepEqual([partOf(r, { marks, now: NOW }), askLine(r), homeLine(r), homeGo(r), sign(r, { marks, now: NOW })], ['waiting', AT_DIALOG, AT_DIALOG, '去看', '停着等你']);
  assert.deepEqual([standingOf(r).stopped, top([r], { marks, now: NOW })], [false, '1 个在等你'], '在等人的不算停了');
  assert.equal(partOf(at(stop({ at: ago(24 * 9) })), { marks, now: NOW }), 'waiting', '停了九天的也还在等');
  assert.equal(partOf(at(stop({ at: undefined })), { marks, now: NOW }), 'waiting', '没写几时动过的也算');
  const told = at(stop({ waiting: [{ what: '选哪家？' }] }));
  assert.deepEqual([told.dialog, askLine(told)], [undefined, '选哪家？']);
  for (const more of [{ why: 'limit' }, { why: 'error' }, { why: undefined }, { state: 'working' }]) assert.equal(at(stop(more)).dialog, undefined, JSON.stringify(more));
});
test('别的电脑上的窗口停在一个没说问什么的弹窗上，又记着别的事：弹窗单算一件、排最前；点了「不用管了」，只剩记着的几件，签上写停了、为什么', () => {
  const two = [{ what: '留不留旧表？', since: ago(3) }, { what: '日报几点发？', since: ago(2) }], from = (more) => allRows([{ node: node('peer_a'), asked: NOW, sessions: [session('claude-code:1', { harness: 'claude-code', can: ['read', 'say'], state: 'stopped', why: 'dialog', at: ago(1), machine: { id: 'm1', name: '机器一', seen_at: NOW }, waiting: two, ...more })] }])[0];
  const see = (more, marks = newMarks(NOW)) => { const r = withTail(from(more), undefined, marks, NOW); return [needsOf(r, NOW).map((n) => n.kind), sign(r)]; };
  assert.deepEqual(see({}), [['dialog', 'asked', 'asked'], '停着等你｜3 件等你定']);
  assert.deepEqual(see({}, withSeen(newMarks(NOW), letGo(from({}).key, ago(1)))), [['asked', 'asked'], '停了｜2 件等你定｜在等你答']);
  assert.deepEqual(see({ waiting: [...two, { what: '停哪台？ 选项：1. 三号；2. 四号。去它的窗口里点。', since: ago(1) }] }), [['asked', 'asked', 'asked'], '停着等你｜3 件等你定'], '弹着的那一题说了，不另算');
  assert.deepEqual(see({ asks_first: true, waiting: two.slice(0, 1) }), [['asked'], '停着等你'], '从网页上开的会话没有窗口：它停着，等的就是写着的那一件');
});
test('从网页上开的会话，动手前停下来等他批：一步一件，照它问的先后，排在最前；写着要做什么、点了去批；记着的别的事另算；窗口先读到它又动了，就收起', () => {
  const step = (key, at, more) => ({ key, at, kind: 'execute', command: `echo ${key}`, options: [{ key: 'y', kind: 'allow_once' }], ...more }), marks = newMarks(NOW);
  const from = (more) => allRows([{ node: node('peer_a'), asked: NOW, sessions: [session('claude-code:1', { harness: 'claude-code', state: 'stopped', why: 'dialog', at: ago(1), machine: { id: 'm1', name: '机器一', seen_at: NOW }, asks_first: true, folder: '/srv/a', ...more })] }])[0];
  const r = withTail(from({ permits: [step('乙', ago(0.1)), step('甲', ago(0.2))], waiting: [{ what: '留不留旧表？', since: ago(0.05) }, { what: '月报几号交？', since: ago(9), by: '2026-12-24' }] }), undefined, marks, NOW);
  assert.deepEqual(needsOf(r, NOW).map((n) => [n.kind, n.stops, n.ask]), [['permit', true, '要跑一条命令，等你批：echo 甲'], ['permit', true, '要跑一条命令，等你批：echo 乙'], ['asked', true, '12月24日前 · 月报几号交？'], ['asked', true, '留不留旧表？']]);
  const one = withTail(from({ permits: [step('甲', ago(0.2))] }), undefined, marks, NOW);
  assert.deepEqual([partOf(one, look), sign(one), goOf(one, needsOf(one, NOW)[0]), elsewhere(one), new Set(needsOf(r, NOW).map((n) => n.key)).size], ['waiting', '停着等你', '去批', false, 4]);
  assert.deepEqual([needsOf(withTail(from({}), undefined, marks, NOW), NOW), goOf({ ...one, can: ['read'] }, needsOf(one, NOW)[0])], [[], '去看'], '停着、没说在等什么的，不编一个弹窗出来；说不了话的，去看');
  const moved = withLive(from({ permits: [step('甲', ago(0.2))] }), { key: one.key, state: 'working', heard: NOW + 1, at: NOW });
  assert.deepEqual([needsOf(moved, NOW + 2), sign(moved, { marks, now: NOW + 2 })], [[], '在干活']);
  assert.equal(needsOf(withLive(from({ permits: [step('甲', ago(0.2))] }), { key: one.key, state: 'stopped', why: 'dialog', heard: NOW + 1 }), NOW + 2).length, 1, '还停在那里的，留着');
});
test('一台电脑怎么称呼，和清单上写的一样：那台上有我们的节点写末段，没有的写机器名；没在清单上露过面的也叫得出', () => {
  const lists = [{ node: node('peer_a', '192.0.2.9:80'), machine: { id: 'h1', name: '机房一' }, sessions: [session('claude-code:1', { machine: { id: 'h1', name: '机房一' } }), session('claude-code:2', { machine: { id: 'd1', name: "甲's 笔记本" } }), session('claude-code:3', { machine: { id: 'd2', name: "乙's 笔记本" } })] }];
  assert.deepEqual(allRows(lists).map((r) => [r.where, r.place]), ['h1', 'd1', 'd2'].map((id) => { const { where, place } = deskPlace(lists, { id, name: { h1: '机房一', d1: "甲's 笔记本", d2: "乙's 笔记本" }[id] }); return [where, place]; }));
  assert.deepEqual([deskPlace(lists, { id: 'd9', name: "丙's 台式机" }), deskPlace(lists, { id: 'd9' }), deskPlace([], { id: 'd9', name: '台式机' })?.where], [{ where: '台式机', place: "丙's 台式机" }, undefined, '台式机']);
});
test('停在弹窗上的点了「不用管了」：不再提，它又动过才再提', () => {
  const marks = newMarks(NOW), stop = (at) => withTail(listOf(session('claude-code:1', { harness: 'claude-code', state: 'stopped', why: 'dialog', can: [], at }))[0], undefined, now, NOW);
  let now = marks;
  const r = stop(ago(2));
  now = withSeen(marks, letAllGo(r, NOW));
  assert.deepEqual([partOf(stop(ago(2)), { marks: now, now: NOW }), partOf(stop(ago(1)), { marks: now, now: NOW })], ['stopped', 'waiting']);
});
test('别的机器报来的，读清单时五分钟没报过：归「断了」，写几分钟没报，不再说它在干活；在等人的留在「等你」', () => {
  const marks = newMarks(NOW), look = { marks, now: NOW }, MIN = 60_000;
  const row = (quiet, more = {}, asked = NOW) => withTail(allRows([{ node: node('peer_a'), asked, sessions: [session('claude-code:1', { harness: 'claude-code', can: ['read'], state: 'working', at: NOW - MIN, machine: { id: 'm1', name: '机器一', seen_at: asked - quiet }, ...more })] }])[0], undefined, marks, NOW);
  const says = (r) => [partOf(r, look), sign(r, look), standingOf(r).running];
  assert.deepEqual(says(row(5 * MIN - 1)), ['working', '在干活', true]);
  assert.deepEqual(says(row(5 * MIN)), ['lost', '断了｜这台 5 分钟没报了', false]);
  assert.deepEqual(says(row(20 * MIN, { state: 'lost' })), ['lost', '断了｜这台 20 分钟没报了', false]);
  assert.deepEqual(says(row(20 * MIN, { state: 'stopped', why: 'limit' })), ['lost', '断了｜这台 20 分钟没报了', false], '它停下来的原因是那时候的，不写');
  assert.deepEqual(says(row(8 * MIN, { state: 'idle', said: { text: '好了。', at: NOW - MIN } })).slice(0, 2), ['lost', '断了｜这台 8 分钟没报了'], '不算说完了没看');
  assert.deepEqual(says(row(8 * MIN, { state: 'stopped', why: 'dialog' })).slice(0, 2), ['waiting', '断了｜1 件等你定｜这台 8 分钟没报了'], '还等没等他说不准，照实写那台没报了');
  assert.deepEqual(says(row(8 * MIN, { state: 'stopped', why: 'dialog', waiting: [{ what: '选哪家？ 选项：1. 甲；2. 乙。去它的窗口里点。' }] })).slice(0, 2), ['waiting', '断了｜1 件等你定｜这台 8 分钟没报了']);
  assert.equal(partOf(row(20_000, {}, NOW - 30 * MIN), look), 'working', '清单是半小时前读的、那时它刚报过：等清单重读，不先说断了');
  assert.equal(partOf(listOf(session('s1', { state: 'working', at: NOW - MIN }))[0], look), 'working', '节点自己的会话没有这一说');
});
test('停了写明为什么；没见过的原因原样写', () => {
  const of = (more) => sign(listOf(session('s', more))[0]);
  assert.deepEqual(['limit', 'error', 'exited', 'quota-2'].map((why) => of({ state: 'stopped', why })), ['停了｜额度用完', '停了｜出错', '停了｜进程没了', '停了｜quota-2']);
  assert.equal(of({ state: 'working', at: NOW }), '在干活');
  assert.deepEqual(['dsh', 'claude-code', 'antigravity', 'codex', 'pi-web', 'new-one'].map(harnessText), ['DSH', 'Claude Code', 'Antigravity', 'Codex', 'Pi Web', 'new-one']);
});
test('额度用完停下的：那一家说了几时恢复就接着写，不是当天的带上日期，过了那个时刻的写已经恢复；没说的、别的原因停下的照旧', () => {
  const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime(), now = at(24, 12), of = (more) => beside(listOf(session('s', { harness: 'claude-code', state: 'stopped', why: 'limit', at: now - HOUR, ...more }))[0], now);
  assert.deepEqual([{ until: at(24, 14, 30) }, { until: at(26, 9) }, { until: at(24, 11, 5) }, { until: at(23, 22) }, {}, { why: 'error', until: at(24, 14, 30) }, { why: 'interrupted', until: at(24, 14, 30) }].map(of), [
    '额度用完，14:30 恢复', '额度用完，12月26日 09:00 恢复', '额度用完，11:05 已经恢复', '额度用完，12月23日 22:00 已经恢复', '额度用完', '出错', of({ why: 'interrupted' })]);
});
test('几十个停着的要一个个去看：你还没看过的在前，再是最近动过的；一个都不用看的没有', () => {
  const spoke = (id, hours) => session(id, { at: ago(hours), said: { text: '好了。', at: ago(hours) } }), rows = listOf(spoke('a', 9), spoke('b', 2), spoke('c', 5), session('d', { at: undefined }), spoke('e', 30)), marks = withSeen({ ...newMarks(NOW), since: ago(20) }, { 'peer_a b': ago(1) }), order = [];
  for (let left = rows, r; (r = lookFirst(left, marks, NOW)); left = left.filter((x) => x !== r)) order.push(r.id);
  assert.deepEqual([order, lookFirst([], marks, NOW)], [['c', 'a', 'b', 'e', 'd'], undefined]);
});
test('一轮做到一半被打断的，算歇着：不上红，写明上一轮中断了；断以前说到一半的，不当成说完了没看；有事等他的照旧', () => {
  const l = { marks: { ...SEEN, since: ago(100) }, now: NOW }, cut = (more = {}) => listOf(session('s', { harness: 'codex', can: ['read'], state: 'stopped', why: 'interrupted', at: ago(2), ...more }))[0], half = { said: { text: '先看第一张', at: ago(2) } }, see = (r) => [partOf(r, l), badgeOf(r, l).tone, sign(r, l)];
  assert.deepEqual([see(cut()), see(withTail(cut(half), undefined, l.marks, NOW))], [['idle', 'plain', '空着｜上一轮中断了'], ['idle', 'plain', '空着｜上一轮中断了']]);
  assert.deepEqual([see(cut({ waiting: [{ what: '留哪一版？' }] })), see(cut({ at: ago(61) })), see(cut({ why: 'error' }))], [['waiting', 'plain', '空着｜1 件等你定｜上一轮中断了'], ['old', 'plain', '空着｜上一轮中断了'], ['stopped', 'broken', '停了｜出错']]);
  assert.equal(tally([cut(), cut(half)], l).length, 0, '页头也不数');
});
test('停了、断了三天的，也归进三天没动的那一段：照旧写停了、断了和为什么，只是不再上红，页头不数；在干活的、有事等他的不归', () => {
  const of = (more) => { const [r] = listOf(session('s', { harness: 'pi-web', can: ['read'], state: 'stopped', why: 'error', at: ago(59), ...more })); return [partOf(r, look), badgeOf(r, look).tone, sign(r), top([r])]; };
  assert.deepEqual([of({}), of({ at: ago(61) }), of({ at: ago(24 * 56), why: 'limit' })], [['stopped', 'broken', '停了｜出错', '1 个停了'], ['old', 'plain', '停了｜出错', ''], ['old', 'plain', '停了｜额度用完', '']]);
  assert.deepEqual([of({ state: 'lost', why: undefined }), of({ state: 'lost', why: undefined, at: ago(61) })], [['lost', 'broken', '断了', '1 个断了'], ['old', 'plain', '断了', '']]);
  assert.deepEqual([of({ state: 'working', why: undefined, at: ago(61) }), of({ at: ago(61), waiting: [{ what: '留哪一版？' }] })], [['working', 'working', '在干活｜2 天没有新记录', '1 个在干活'], ['waiting', 'broken', '停了｜1 件等你定｜出错', '1 个在等你，1 个停了']]);
  const [quiet] = allRows([{ node: node('peer_a'), asked: NOW, sessions: [session('claude-code:1', { harness: 'claude-code', state: 'working', at: ago(61), machine: { id: 'm1', name: '机器一', seen_at: ago(61) } })] }]);
  assert.deepEqual([partOf(quiet, look), badgeOf(quiet, look).text], ['old', '断了'], '那台三天没报过的，连着它上面的会话');
});
test('外部会话须点开才读正文，未读、在等人和缺少上报时刻也不自动打开或后台翻页', () => {
  const marks = newMarks(NOW);
  for (const harness of ['codex', 'pi-web']) {
    for (const machine of [{ id: 'remote', seen_at: NOW }, { id: 'remote' }]) {
      const [chat] = listOf(session(harness + ':t', { harness, machine, can: ['read'], said: { text: '已核对', at: ago(1) } }));
      assert.equal(first([chat], marks), undefined);
      for (const heard of [false, true]) assert.ok(muteText(chat, heard).endsWith(`在这里只能看。要说话，去 ${chat.where} 的 ${harnessText(harness)} 里说。`));
      assert.equal(first([{ ...chat, state: 'stopped', why: 'dialog', dialog: NOW }], marks), undefined);
      assert.deepEqual([worthLook(chat, marks, NOW), worthAsk({ ...chat, state: 'working' }, undefined, NOW), worthScan(chat, marks, NOW)], [false, false, false]);
      const [dsh] = listOf(session('kept', { said: { text: '核对完成', at: ago(2) } }));
      assert.equal(first([chat, dsh], marks)?.id, 'kept');
    }
  }
});
test('外部会话的链接同时认节点和机器，迁走、同号或旧书签含糊时不能打开另一台的正文', () => {
  const id = 'codex:same', chat = (idOfMachine) => session(id, { harness: 'codex', machine: { id: idOfMachine } });
  const many = allRows([{ node: node('first'), sessions: [chat('one'), chat('two')] }, { node: node('second'), sessions: [chat('three')] }]);
  assert.deepEqual(sessionParams(many[1]), { node: 'first', s: id, machine: 'two' });
  assert.equal(pickedSession(many, 'first', id, 'two'), many[1]);
  assert.equal(pickedSession(many, 'second', id), many[2]);
  for (const [at, machine] of [['first', 'three'], ['first', 'gone'], ['gone', 'three'], ['first', ''], ['', '']]) {
    assert.equal(pickedSession(many, at, id, machine), undefined);
  }
  const [dsh] = listOf(session('local'));
  assert.deepEqual(sessionParams(dsh), { node: 'peer_a', s: 'local' });
  assert.equal(pickedSession([dsh], 'old', 'local'), dsh);
});
test('只为已配对的节点生成命令，默认源码版，只拿上报权限，来源从已知选项中取', () => {
  const list = { node: node('n', 'node.example:1234'), sessions: [] };
  assert.deepEqual(reportCommands(list, ['pi-web', 'codex', 'codex', 'unknown'], false), {
    option: '--sources "codex,pi-web"', dropsDefault: true,
    pair: 'node cli/a2a.mjs user pair --home "http://node.example:1234" --scope session.report',
    report: 'node cli/a2a.mjs user report --home "http://node.example:1234" --sources "codex,pi-web" --interval 30',
  });
  assert.equal(reportCommands(list, ['claude-code', 'antigravity', 'pi-web'], true).report,
    'a2a-net user report --home "http://node.example:1234" --sources "claude-code,antigravity,pi-web" --interval 30');
  const original = reportCommands(list, ['claude-code', 'antigravity'], true);
  assert.equal(original.option, '');
  assert.equal(original.report, 'a2a-net user report --home "http://node.example:1234" --interval 30');
  const full = reportCommands(list, ['codex', 'pi-web', 'antigravity', 'claude-code']);
  assert.equal(full.option, '--sources "claude-code,antigravity,codex,pi-web"');
  assert.equal(full.dropsDefault, false);
  for (const selected of [[], [';echo x'], ['CODEx'], ['agy']]) assert.equal(reportCommands(list, selected, false), undefined);
  for (const changes of [{ node: { ...list.node, paired: false } }, { problem: '未配对' }]) assert.equal(reportCommands({ ...list, ...changes }, ['codex'], false), undefined);
});
test('终端命令只收普通节点地址，拒绝凭据、参数、转义、重定向字符和路径跳转', () => {
  const pair = (url) => reportCommands({ node: { ...node('n'), url }, sessions: [] }, ['codex'], false)?.pair;
  for (const url of ['https://node.example/mount/sub/', 'http://[::1]:12480', 'https://192.0.2.3:1234']) {
    assert.equal(pair(url), 'node cli/a2a.mjs user pair --home "' + url.replace(/\/$/, '') + '" --scope session.report');
  }
  for (const u of ['file:///tmp', 'http://host:99999', 'http://name:token@host', 'http://node@host', 'http://host?x', 'http://host#foo',
    'http://host/%22', 'http://host/../a', 'http://host/"', 'http://host/;a', 'http://host/$(echo)', 'http://host/`name`',
    'http://host/\na', 'http://host\r\n', 'http://host/zz & start', 'http://host/|x', 'http://host/!var!']) assert.equal(pair(u), undefined, u);
});
test('按节点、来源和上报时间区分未配对、暂时读不到、清单不全和没有上报', () => {
  const list = { node: node('n'), asked: NOW, sessions: [] }, state = (change) => reportStatus({ ...list, ...change }, 'codex').text;
  assert.equal(state({ node: { ...list.node, paired: false }, problem: '缺配对' }), '市场尚未配对');
  assert.equal(state({ sessions: null }), '正在读取清单');
  assert.equal(state({ sessions: [session('pi-web:s', { harness: 'pi-web' })] }), '暂未收到会话');
  assert.equal(state({ truncated: true }), '清单不完整');
  const one = (seen_at, can = ['read']) => session('codex:x', { harness: 'codex', machine: { seen_at }, can });
  assert.equal(state({ sessions: [one(NOW)], problem: '节点没应答' }), '节点清单读取失败');
  assert.equal(state({ sessions: [one(NOW - 300_000)] }), '1 个会话 · 最近没有上报');
  assert.equal(state({ sessions: [{ ...one(NOW), state: 'lost' }] }), '1 个会话 · 最近没有上报');
  assert.equal(state({ sessions: [one(NOW, [])] }), '1 个会话 · 仅有清单');
  const sends = one(NOW, ['read', 'say']);
  const messages = (voice) => state({ node: { ...list.node, voice }, sessions: [sends, one(NOW), { ...sends, why: 'dialog' }] });
  assert.equal(messages(true), '3 个会话 · 可读 3 · 可发 1');
  assert.equal(messages(false), '3 个会话 · 3 个可读详情');
  assert.equal(muteText(sends, false), '这个节点尚未授权市场以你的身份发送消息。');
  assert.deepEqual(reportStatus({ ...list, sessions: [one(ago(1)), one(NOW), one(NOW - 1000, [])] }, 'codex'), { text: '3 个会话 · 1 个可读详情', last: NOW });
});
test('Codex 和 Pi Web 明确中断、出错或用完额度时，最后一句进展不算办完；等人或原来的 DSH 沿用原判法', () => {
  const ended = (harness, why, state = 'stopped') => standingOf(listOf(session('s', { harness, can: ['read'], state, why }))[0]).aborted;
  for (const h of ['codex', 'pi-web']) {
    for (const why of ['interrupted', 'error', 'limit']) assert.equal(ended(h, why), true);
    assert.equal(ended(h, 'dialog'), undefined);
    assert.equal(ended(h, 'interrupted', 'working'), undefined);
  }
  assert.equal(ended('dsh', 'error'), undefined);
});
test('已在使用的 Claude Code 和 agy 沿用节点能力、等人优先级与原有链接，汇总使用同一套状态', () => {
  for (const harness of ['claude-code', 'antigravity']) {
    const raw = session(harness + ':prod', { harness, machine: { id: 'mac', seen_at: NOW }, can: ['read', 'say'], waiting: [{ what: '请决定' }] });
    const [r] = listOf(raw);
    assert.equal(first([r], SEEN), r);
    assert.equal(homeGo(r), '去回话');
    assert.deepEqual(sessionParams(r), { node: 'peer_a', s: r.id });
    assert.equal(reportStatus({ node: node('n'), sessions: [raw], asked: NOW }, harness).text, '1 个会话 · 1 个可读详情');
    if (harness === 'antigravity') assert.deepEqual(ids([r], { ...look, find: 'agy' }), [['waiting', r.id]]);
  }
});
const broke = (code, more = {}) => session('s', { state: 'stopped', why: 'error', failed: code, ...more });
test('上一轮怎么断的，照 DSH 的代号写成一句话；它自己也没认出来的只写出错，没见过的把代号带上；停了不是因为出错的照旧', () => {
  const told = (codes) => [...new Set(codes.split(' ').map((code) => sign(listOf(broke(code))[0])))];
  assert.deepEqual(told('SERVER TIMEOUT TRANSPORT STREAM_CLOSED EMPTY_RESPONSE MALFORMED_RESPONSE INVALID_RESPONSE PI_AI_ERROR HTTP_502 HTTP_529'), ['停了｜模型断了']);
  assert.deepEqual(told('RATE_LIMIT HTTP_429'), ['停了｜模型限流']);
  assert.deepEqual(told('QUOTA ACCOUNT_QUOTA'), ['停了｜模型的额度用完']);
  assert.deepEqual(told('AUTH MISSING_CREDENTIAL INVALID_CREDENTIAL NO_CREDENTIAL_STORE ACCOUNT_SIGN_IN_REQUIRED ACCOUNT_TOKEN_INVALID HTTP_401 HTTP_403'), ['停了｜模型的凭据不能用']);
  assert.deepEqual(told('UNKNOWN_MODEL MODEL_UNSUPPORTED NO_ADAPTER'), ['停了｜它用的模型没有了']);
  assert.deepEqual([told('CONTEXT_WINDOW_EXCEEDED'), told('max-tokens'), told('interrupted')], [['停了｜上下文满了'], ['停了｜一次写得太长，被截断'], ['停了｜做到一半，那台停过']]);
  assert.deepEqual([told('UNKNOWN error'), told('INVALID_REQUEST'), told('HTTP_418'), told('QUOTA_2')], [['停了｜出错'], ['停了｜出错（INVALID_REQUEST）'], ['停了｜出错（HTTP_418）'], ['停了｜出错（QUOTA_2）']]);
  assert.deepEqual([undefined, 'SERVER'].map((code) => sign(listOf(broke(code, code && { why: 'limit' }))[0])), ['停了｜出错', '停了｜额度用完']);
});
const goal = (why, rounds = 3) => ({ state: why ? 'stopped' : 'active', ...(why ? { why } : {}), rounds, maxRounds: 9 });
test('目标在转的，问的只是要不要接着做：不当成在等他；目标停了、没有目标、问的是别的事，照旧', () => {
  const see = (now, ask) => { const r = withTail(listOf(session('s', { goal: now, at: ago(0.2), said: { text: ask, at: ago(0.2) } }))[0], { asks: { ask, at: ago(0.2) }, at: ago(0.2) }, { ...SEEN, since: ago(9) }, NOW); return [!!r.asks, badgeOf(r, look).text]; }, more = '要我继续找第 45 张吗？';
  assert.deepEqual([see(goal(), more), see(goal('paused'), more), see(goal('round-limit', 9), more), see(null, more), see(undefined, more), see(goal(), '四号泵停不停？')], [[false, '空着'], [true, '停着等你'], [true, '停着等你'], [true, '停着等你'], [true, '停着等你'], [true, '停着等你']]);
});
test('目标走到哪写在状态后面：在转、按停了、停着、它说做不下去、轮数用完，都带着转了几轮；没有目标的、做完了的不写；没见过的停法只写停着', () => {
  assert.deepEqual([goal(), goal('paused'), goal('disarmed'), goal('blocked'), goal('round-limit', 9), goal('将来的停法'), { state: 'stopped', rounds: 0, maxRounds: 9 }].map(goalLine),
    ['目标在转 3/9 轮', '目标按停了 3/9 轮', '目标停着 3/9 轮', '它说目标做不下去 3/9 轮', '目标的轮数用完了 9/9 轮', '目标停着 3/9 轮', '目标停着 0/9 轮']);
  assert.deepEqual([undefined, null, goal('complete')].map(goalLine), ['', '', '']);
  const text = (more) => sign(listOf(session('s', more))[0]);
  assert.deepEqual([text({ goal: goal('paused') }), text({ goal: goal('disarmed') }), text({ waiting: [{ what: '选' }], goal: goal('blocked') }), text({ goal: null }), text(broke('SERVER', { goal: goal('disarmed') }))],
    ['空着｜目标按停了 3/9 轮', '停了｜目标停着 3/9 轮', '停了｜1 件等你定｜它说目标做不下去 3/9 轮', '空着', '停了｜模型断了 · 目标停着 3/9 轮']);
  assert.equal(text({ state: 'working', at: NOW - 12 * 60_000, goal: goal() }), '在干活｜12 分钟没有新记录 · 目标在转 3/9 轮');
});
test('目标没做完、停在那里要他说一声的，算「停了」；他自己按停的、做完了的、没有目标的还是「空着」；没看过的、在等他的、三天没动的照旧', () => {
  const at = (more, marks = SEEN) => partOf(listOf(session('s', more))[0], { ...look, marks });
  assert.deepEqual(['disarmed', 'blocked', 'round-limit', '将来的停法', 'paused', 'complete'].map((why) => at({ goal: goal(why) })), ['stopped', 'stopped', 'stopped', 'stopped', 'idle', 'idle']);
  assert.deepEqual([at({ goal: null }), at({ goal: goal() }), at({ state: 'working', goal: goal() })], ['idle', 'idle', 'working']);
  const said = { said: { text: '做了一半', at: ago(5) } };
  assert.deepEqual([at({ ...said, goal: goal('blocked') }, { ...SEEN, since: ago(9) }), at({ goal: goal('blocked'), waiting: [{ what: '选' }] }), at({ goal: goal('blocked'), at: ago(90) })], ['unread', 'waiting', 'old']);
});
test('窗口里目标那一行：写的和清单上是同一句；在转的能停，停着的能接着转；做不下去的写明先答它；轮数用完的一条命令加不了，只能改', () => {
  const at = (more, asleep) => goalNow(listOf(session('s', more))[0], asleep, NOW), line = (g) => sign(listOf(session('s', { goal: g }))[0]).split('｜')[1];
  for (const [why, act] of [[undefined, 'pause'], ['paused', 'resume'], ['disarmed', 'resume'], ['将来的停法', 'resume']]) assert.deepEqual(at({ goal: goal(why) }), { line: line(goal(why)), act, edit: true }, String(why));
  assert.deepEqual(at({ goal: goal('blocked') }), { line: '它说目标做不下去 3/9 轮，先答它缺什么', act: 'resume', edit: true });
  assert.deepEqual(at({ goal: goal('round-limit', 9) }), { line: '目标的轮数用完了 9/9 轮', edit: true });
  assert.deepEqual([['paused', '目标按停了 9/9 轮'], ['blocked', '它说目标做不下去 9/9 轮，先答它缺什么']].map(([why, line]) => [at({ goal: goal(why, 9) }), { line, edit: true }]).filter(([is, want]) => JSON.stringify(is) !== JSON.stringify(want)), [], '停的时候正好也用完了的，那台不让恢复：不摆一个点了没用的');
  assert.equal(at({ goal: goal(undefined, 9) }).act, 'pause', '最后一轮还在转');
  assert.deepEqual([goal('paused'), goal('complete')].map((g) => standingOf(listOf(session('s', { goal: { id: 'g-1', ...g } }))[0]).goalId), ['g-1', 'g-1'], '是哪一个目标：这个浏览器里记着的那句，靠它认；做完了的也写，不然在别处另立了一个看不出来');
  assert.deepEqual([at({ goal: goal('complete') }), at({ goal: null }), at({})], [null, null, undefined], '做完了的、没有的不摆；说不出来的照记录认');
  assert.deepEqual([at({ goal: goal() }, true), at({ goal: goal('paused') }, true), at({}, true), at(broke('AUTH', { goal: goal('disarmed') })), at(broke('NO_ADAPTER'))], Array(5).fill(null), '叫不醒的、模型用不了的，命令送过去也没用');
  assert.equal(at(broke('SERVER', { goal: goal('disarmed') })).act, 'resume');
  assert.deepEqual([standingOf(listOf(session('s', { goal: goal('paused') }))[0]).goal?.act, 'goal' in standingOf(listOf(session('s'))[0]), standingOf(listOf(session('s', { goal: null }))[0]).goal], ['resume', false, null]);
});
test('输入框上面那一排：等着他的只有一件、又要他亲手办的，头一句换成「我弄好了」；还等着别的、是以前问的、不用他动手的，照旧', () => {
  const by = (text, more) => ({ ask: '请你到值班室的电脑上点一下「登录」。', at: NOW, replies: [{ text }], ...more }), of = (more) => phrasesFor({ ...listOf(session('s'))[0], ...more }, NOW), said = '登录过期了。建议：在值班室的电脑上点一下「登录」。';
  assert.deepEqual([of({ asks: by('我弄好了') }), of({ waiting: [{ what: said }] })], Array(2).fill(['我弄好了', ...PHRASES.slice(1)]));
  for (const more of [{}, { asks: by(PHRASES[0]) }, { asks: by('我弄好了', { past: true }) }, { asks: by('我弄好了'), waiting: [{ what: '备件换不换？建议换。' }] }, { waiting: [{ what: said }, { what: '备件换不换？建议换。' }] }, { asks: by('', { replies: [{ text: '我弄好了', says: '1. 登录' }, { text: PHRASES[0], says: '2. 换锁' }] }) }]) assert.equal(of(more), PHRASES, JSON.stringify(more));
});
test('「再加 20 轮」只给 DSH 停着、轮数用完的：别的停法、没有目标的不给；在干活、在等人、叫不醒、模型用不了的也不给', () => {
  const at = (more, asleep = false) => moreRounds(listOf(session('s', { goal: goal('round-limit', 9), ...more }))[0], asleep);
  assert.deepEqual([at({}), ...['paused', 'blocked', 'disarmed'].map((why) => at({ goal: goal(why, 9) }))], Array(4).fill(true), '停的时候正好也用完了的一样给');
  assert.deepEqual([at({ goal: goal('complete', 9) }), at({ goal: goal(undefined, 9) })], [false, false]);
  assert.deepEqual([...['paused', 'disarmed', 'blocked', 'complete', '将来的停法', undefined].map((why) => at({ goal: goal(why) })), at({ goal: null }), at({ goal: undefined })], Array(8).fill(false));
  assert.deepEqual([at({ state: 'working' }), at({ waiting: [{ what: '选' }] }), at({ state: 'lost' }), at({}, true), at(broke('AUTH')), at(broke('RATE_LIMIT'))], [false, false, false, false, false, true]);
});
const GOALS = [undefined, null, goal(), ...['paused', 'disarmed', 'blocked', 'round-limit', 'complete', '将来的停法'].map(goal)];
test('「先别动，等我看完」：目标在转、停着随时会接着转的，先按停目标；别的不用按', () => {
  for (const words of [PHRASES[3], ` ${PHRASES[3]}。\n`]) for (const at of GOALS) {
    const plan = pauseFirst(words, at);
    if (at?.state !== 'active' && at?.why !== 'disarmed') { assert.equal(plan, undefined, JSON.stringify(at)); continue; }
    assert.equal(plan.command, '/goal pause');
    assert(plan.done.startsWith('目标先按停了') && plan.refused.startsWith('目标没停住'));
  }
});
test('「继续」「接着做」和别的话，不管目标停没停、怎么停的，都不替他动目标', () => {
  for (const words of ['继续', ' 继续。\n', PHRASES[1], `${PHRASES[1]}！`, '接着做第二件', '先别动', `${PHRASES[3]}这一页`, '/goal resume', '/goal pause', MORE_ROUNDS, PHRASES[0], PHRASES[2]]) for (const at of GOALS) assert.equal(pauseFirst(words, at), undefined, `${words} ${JSON.stringify(at)}`);
});
test('没入网、目标没做完的另列：写着在哪台、那台认得就直接开到它；按机器、按名字一样找；没报的没有', () => {
  const list = (id, address, more) => ({ node: node(id, address), sessions: [], ...more }), one = (id, name) => ({ id, name, goal: goal('disarmed') });
  const lists = [list('peer_a', '192.0.2.7:1', { direct: true, outside: [one('session-0a', '润滑周期表'), one('session-0b', '点检排班')] }), list('peer_b', '192.0.2.8:1', { outside: [one('session-0a', '能耗日报')] }), list('peer_c', '192.0.2.9:1')];
  assert.deepEqual(outsideRows(lists).map((s) => [s.name, s.where, siteOf(s).href]), [['润滑周期表', '.7', 'http://192.0.2.7:1/#a2a-session=session-0a'], ['点检排班', '.7', 'http://192.0.2.7:1/#a2a-session=session-0b'], ['能耗日报', '.8', 'http://192.0.2.8:1']]);
  assert.equal(new Set(outsideRows(lists).map((s) => s.key)).size, 3, '两台上编号一样的各算各的');
  assert.deepEqual([outsideRows(lists, '.8'), outsideRows(lists, undefined, '点检'), outsideRows(lists, '.8', '点检'), outsideRows(lists, undefined, '192.0.2.7')].map((rows) => rows.map((s) => s.name)), [['能耗日报'], ['点检排班'], [], ['润滑周期表', '点检排班']]);
  assert.deepEqual(allRows(lists), [], '不混进会话里数');
});
test('在干活、可是五分钟没有新记录的写出多久，记着有事等他的也写；动过的、没报时刻的、停在一道题上的、不在干活的不写', () => {
  const text = (minutes, more = {}) => sign(listOf(session('s', { state: 'working', at: minutes === undefined ? undefined : NOW - minutes * 60_000, ...more }))[0]);
  assert.deepEqual([text(12), text(5), text(4.9), text(130), text()], ['在干活｜12 分钟没有新记录', '在干活｜5 分钟没有新记录', '在干活', '在干活｜2 小时没有新记录', '在干活']);
  assert.deepEqual([text(12, { waiting: [{ what: '选' }] }), text(12, { waiting: [{ what: '停哪台？ 选项：1. 三号；2. 四号。去它的窗口里点。' }] }), text(12, { state: 'idle' }), text(12, { state: 'lost' })], ['在干活｜1 件等你定｜12 分钟没有新记录', '停着等你', '空着', '断了']);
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
test('先等你的、说完了你还没看的，再停了、断了、在干活、其他、空着，再是三天没动的，窗口关掉了的在最后；每段里最近的在前，没有的段不出现', () => {
  assert.deepEqual(parts(rows, { marks: { ...SEEN, since: ago(6) }, now: NOW }).map((p) => [p.title, p.rows.map((r) => r.id)]), [
    ['等你', ['s7']], ['说完了你还没看', ['s9']], ['停了', ['s4']], ['断了', ['s5']], ['在干活', ['s3', 's2']], ['其他', ['s6']], ['空着', ['s10', 's1']], ['三天没动的', ['s8']]]);
  assert.deepEqual(parts(rows.filter((r) => r.state === 'working'), look).map((p) => p.title), ['在干活']);
  const shut = (id, hours) => session(id, { state: 'stopped', why: 'exited', mute: 'exited', can: ['read'], at: ago(hours) });
  assert.deepEqual(parts([...listOf(shut('c1', 90), shut('c2', 2)), ...rows], look).slice(-2).map((p) => [p.title, p.rows.map((r) => r.id)]), [['三天没动的', ['s8']], ['没开着', ['c2', 'c1']]]);
});
test('按名字、机器（短的、全名、地址都行）、在等什么、问了什么找，大小写和全角半角不分；找不到就是空的', () => {
  const found = (find) => parts(rows, { ...look, find }).flatMap((p) => p.rows.map((r) => r.id));
  assert.deepEqual([found('采购'), found('a 计划'), found('没有这个词')], [['s2'], ['s7'], []]);
  assert.equal(found('甲机').length, rows.length);
  const one = allRows([{ node: node('peer_a', '192.0.2.65:80'), machine: { id: 'm1', name: '合成车间' }, sessions: [session('s')] }]).map((r) => ({ ...r, left: { ask: '三号泵停不停', at: ago(1) } }));
  assert.deepEqual(['.65', '192.0.2.65', '合成车间', '三号泵', '.66'].map((find) => parts(one, { ...look, find }).length), [1, 1, 1, 1, 0]);
});
test('等你的：有期限的在前，期限近的更前；没有期限的，新的在前', () => {
  const ask = (hours, by) => ({ waiting: [{ what: '定一下', since: ago(hours), ...(by ? { by } : {}) }] });
  assert.deepEqual(ids(listOf(session('late', ask(1)), session('early', ask(9)), session('due-2', ask(1, '2026-12-27')), session('due-1', ask(1, '2026-12-26')))), [['waiting', 'due-1', 'due-2', 'late', 'early']]);
  // 智能体请他办的事写了几点前的，也按期限
  const [due, late, todo] = listOf(session('due-1', ask(1, '2026-12-26')), session('late', ask(1)), session('todo', ask(9)));
  assert.deepEqual(ids([due, late, { ...todo, held: [{ id: 'd', session: 'todo', by: '甲', at: ago(9), todo: { title: '报修', by: NOW + 3_600_000 } }] }]), [['waiting', 'todo', 'due-1', 'late']]);
  // 几件的：照最近的那个期限；都没有期限的，照最后来的那一件
  const more = (id, ...waiting) => session(id, { waiting: waiting.map(([hours, by]) => ({ what: '定一下', since: ago(hours), ...(by ? { by } : {}) })) });
  assert.deepEqual(ids(listOf(more('a', [1], [2, '2026-12-27']), more('b', [8, '2026-12-26'], [9]), more('c', [9], [0.5]), more('d', [1]))), [['waiting', 'b', 'a', 'c', 'd']]);
});

console.log('二、看过没看过、三天没动、钉住');
const said = (hours, text = '做完了') => ({ said: { text, at: ago(hours) } });
test('头一次用：最近一天说完的算没看过，更早的不翻旧账', () => {
  const marks = newMarks(NOW);
  assert.deepEqual(ids(listOf(session('today', { at: ago(2), ...said(2) }), session('before', { at: ago(30), ...said(30) })), { marks, now: NOW }), [['unread', 'today'], ['idle', 'before']]);
});
test('看到哪一刻，之后又说了才再算；宿主插提示、重启只改了记录的时刻，不算', () => {
  const key = 'peer_a s', marks = { ...SEEN, since: ago(48), seen: { [key]: ago(3) } };
  assert.equal(unread(listOf(session('s', said(2)))[0], marks, NOW), true);
  assert.equal(unread(listOf(session('s', { ...said(3), at: ago(0.1) }))[0], marks, NOW), false);
});
test('还在干活的、在等你定的、停了的，说了话也不进「说完了你还没看」', () => {
  const marks = newMarks(NOW), rows = listOf(session('a', { state: 'working', ...said(1) }), session('b', { waiting: [{ what: '选' }], ...said(1) }), session('c', { state: 'stopped', ...said(1) }));
  assert.deepEqual(ids(rows, { marks, now: NOW }), [['waiting', 'b'], ['stopped', 'c'], ['working', 'a']]);
});
test('要不要去会话里看一眼：停下来的都看，清单只带最后一句的开头；在干活的、节点说在等你定的、停了的、这里打不开的、三天没动的不看；三天没动、开头写着出了事、他还没看过的还看', () => {
  const rows = listOf(session('new', { at: ago(2) }), session('after', { at: ago(1), ...said(2) }), session('told', { at: ago(2) + 900, ...said(2) }), session('claude-code:1', { at: ago(2), can: [] }), session('busy', { at: ago(2), state: 'working' }), session('asks', { at: ago(2), waiting: [{ what: '选' }] }), session('stopped', { at: ago(2), state: 'stopped' }), session('old', { at: ago(61), ...said(61) }), session('bad', { at: ago(61), ...said(61, '甲表没取到。') }));
  const looked = (marks) => rows.filter((r) => worthLook(r, marks, NOW)).map((r) => r.id), before = { ...SEEN, since: ago(70) };
  assert.deepEqual([looked(before), looked(withSeen(before, { 'peer_a bad': ago(61) }))], [['new', 'after', 'told', 'bad'], ['new', 'after', 'told']]);
});
test('别的机器报上来的：不为了分组去它那里取；停着的，照带来的最后一句看它是不是在等人，窗口里看过的以窗口为准', () => {
  const marks = newMarks(NOW), look = { marks, now: NOW }, one = (more = {}, machine = { id: 'm1', name: '机器一', seen_at: NOW - 20_000 }) => listOf(session('claude-code:1', { harness: 'claude-code', can: ['read'], at: ago(1), machine, ...more }))[0];
  const goes = (...how) => [worthLook(one({}, ...how), marks, NOW), worthAsk(one({ state: 'working', at: NOW - 60_000 }, ...how), undefined, NOW), worthScan(one({}, ...how), marks, NOW), worthAsk(one({ waiting: [{ what: '选' }] }, ...how), undefined, NOW)];
  assert.deepEqual([goes(), goes({ id: 'm1', name: '机器一' })], [[false, false, false, false], [true, true, true, true]], '就在节点那台的照旧去看');
  const asking = { said: { text: '五台排好了。\n先停三号，还是四号？', at: ago(1) } }, at = (r, tail) => { const now = withTail(r, tail, marks, NOW); return [partOf(now, look), askLine(now)]; };
  assert.deepEqual(at(one(asking)), ['waiting', '先停三号，还是四号？']);
  assert.deepEqual([at(one({ said: { text: '五台排好了。', at: ago(1) } })), at(one({ ...asking, state: 'working' })), at(one({ said: { text: '停三号还是四号？' } })), at(one(asking, { id: 'm1' }))], [['unread', ''], ['working', ''], ['idle', ''], ['unread', '']], '没在问、在干活、没写几时说的不算；去看得了的等看过再说');
  assert.deepEqual([at(one(asking), { at: ago(1) }), at(one(asking), { at: ago(2) })], [['unread', ''], ['waiting', '先停三号，还是四号？']], '窗口看到他回过了就不算；那以后它又说了，再照清单');
  assert.deepEqual([at(one({ said: { text: '·', at: ago(1) } })), at(one({ said: { text: '五台排好了。\n·', at: ago(1) } }))], [['routine', ''], ['unread', '']], '只回了一个记号、一个字没写的，不算说完了你还没看');
  assert.deepEqual([at(one({ said: { text: '第 3 次巡检：没有新增提交。', at: ago(1) } })), at(one({ said: { text: '第 3 次巡检：节点没应答，报错了。', at: ago(1) } }))], [['routine', ''], ['unread', '']]);
});
test('那句问得太短、单看不懂的，后面带上它前面说的；这一行写的是别的事，就不带', () => {
  const marks = newMarks(NOW), row = (more = {}, asks = { ask: '你定 A 还是 B？', about: '建议 A：备件齐。', at: ago(1) }) => withTail(listOf(session('s', { ...said(1), at: ago(1), ...more }))[0], { asks, at: ago(1) }, marks, NOW);
  assert.deepEqual([aboutOf(row()), askLine(row())], ['前面说的是：建议 A：备件齐。', '你定 A 还是 B？']);
  const draft = (todo) => withDrafts([row()], [{ id: 'd', session: 's', by: '仓库助理', at: ago(1), ...(todo ? { todo: { title: '去量一下' } } : {}) }])[0];
  assert.deepEqual([row({}, { ask: '停三号泵还是四号泵，哪一个先停？', at: ago(1) }), row({ waiting: [{ what: '选哪家？' }] }), { ...row(), left: { ask: '停不停', at: ago(1) } }, draft(false), draft(true)].map(aboutOf), Array(5).fill(''));
});
/** 一份「当前任务」 */
const FOUR = ['做成什么样：八台泵的润滑周期排成一张表', '做到哪：五台排好，三台缺温度', '下一步：温度一到就补这三台', '能动什么：能改这张表，停机要你点头'], OFFER = '建议改成：先发五台，三台下周一补发';
const BLOCK = ['【当前任务】', ...FOUR].join('\n'), PARTS = FOUR.map((l) => l.split('：'));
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
  const deputy = they('总调度安排（非属主本人）：接着做', 5), timer = { ...they('看一眼甲表', 5), from: 'schedule' }, stop = they('[Request interrupted by user for tool use]', 6), typed = { ...they('/usage', 8), from: 'command' };
  for (const after of [[], [note], [typed], [relay], [deputy, timer], [it([words('先看看'), use], 4)], [it([use], 4)], [{ ...it('先看看', 4), steps: 3 }]]) assert.equal(unanswered([it('上一件好了', 1), ask, ...after]), ask, JSON.stringify(after));
  for (const after of [[it('停', 4)], [stop], [it('停', 4), relay], [it('停', 4), note], [it('停', 4), typed]]) assert.equal(unanswered([ask, ...after]), undefined, JSON.stringify(after));
  for (const none of [[], [note], [typed], [relay, deputy, timer], [it([use], 4)]]) assert.equal(unanswered(none), null, JSON.stringify(none));
  assert.deepEqual([tailOf([it('上一件好了', 1), ask, note]), tailOf([ask, it('停', 4)]), tailOf([relay])].map((t) => t.tail), [{ said: { text: '上一件好了', at: 1 }, left: { ask: '三号泵停不停', at: 3 }, spoke: 3 }, { said: { text: '停', at: 4 }, spoke: 3 }, { said: undefined }]);
});
test('没答完就停了的进「等你」，写着问的是哪句话的时刻；它后来又说过话、又在干活、还不到一分钟的不算；「不用管了」以后不再提，又问了再提', () => {
  const left = (hours) => ({ said: undefined, left: { ask: '三号泵停不停', at: ago(hours) }, at: ago(hours) }), marks = { ...newMarks(NOW), since: ago(100) };
  const now = (more, tail, m = marks) => { const row = withTail(listOf(session('s', { at: ago(2), ...more }))[0], tail, m, NOW); return [partOf(row, { marks: m, now: NOW }), sign(row, { marks: m, now: NOW })]; };
  const waits = ['waiting', '停着等你｜没答完就停了'];
  assert.deepEqual([now({}, left(2)), now(said(9), left(2)), now({}, left(59))], [waits, waits, waits]);
  assert.deepEqual([now(said(1), left(2))[0], now({ state: 'working', at: NOW }, left(2))[0], now({ waiting: [{ what: '选' }] }, left(2))[1], now({}, { ...left(2), left: { ask: '刚问', at: NOW - SOON + 1 } })[0], now({ at: ago(61) }, left(61))[0]], ['unread', 'working', '停着等你｜没答完就停了', 'idle', 'old']);
  const done = withSeen(marks, letGo('peer_a s', ago(2)));
  assert.deepEqual([now({}, left(2), done)[0], now({}, left(1), done), now({}, left(30), newMarks(NOW))[0]], ['idle', waits, 'idle'], '头一次用，一天以前的不翻出来');
  const asked = (id, hours) => listOf(session(id)).map((r) => ({ ...r, left: { ask: '停不停', at: ago(hours) } }));
  assert.deepEqual(ids([...asked('new', 1), ...listOf(session('asks', { waiting: [{ what: '选', since: ago(3) }] })), ...asked('old', 5)]), [['waiting', 'new', 'asks', 'old']], '刚停的在前');
  assert.equal(movedAt({ ...asked('s', 3)[0], ...said(9), at: ago(2) }), ago(3), '写的是几时问的，不是它上次几时说的');
});
const relayed = (text, time) => ({ ...they(`[A2A direct] (task t) 已验证来源 http://a.example:1 from "甲" (routed to 乙) sent:\n\n${text}`, time), from: 'a2a-relay' }), timer = (time) => ({ ...they('看一眼甲表', time), from: 'schedule' });
const round = (time) => ({ ...they('<goal_round>\nObjective: "八台泵的润滑周期排成一张表"\nRound: 3/9', time), from: 'goal' }), tail = (...events) => tailOf(events).tail;
const ASK = '三号泵要不要先停？', five = `五台排好了。\n\n${ASK}`;
test('它说完了、话里在问他：记下问的是哪一句、几时说的；他回过、智能体替他回过就不算了；别的智能体、定时的、宿主自己叫它接着做的插进来都不算回', () => {
  const now = { ask: ASK, about: '五台排好了。', at: 2, whole: five }, asks = { ...now, past: true }, start = [they('把周期排成一张表', 1), it(five, 2)];
  assert.deepEqual(tail(...start), { said: { text: five, at: 2 }, asks: now, spoke: 1 });
  assert.deepEqual(tail(...start, relayed('温度表给你了', 3), it('收到，已经补进表里。', 4), timer(5), it('又到了两台的温度，补好了。', 6), round(7), it('第六台也排好了。', 8)).asks, asks, '那以后它又收过尾：还在等，写明不在对话末尾了');
  for (const reply of [they('先停', 3), they('总调度安排（非属主本人）：先停', 3)]) assert.equal(tail(...start, reply, it('停好了。', 4)).asks, undefined);
  assert.deepEqual(tail(...start, it('四号泵也要停吗？', 4)).asks, { ask: '四号泵也要停吗？', at: 4, whole: '四号泵也要停吗？' }, '问了两回，写后一回');
  assert.equal(tail(they('把周期排成一张表', 1), it([words(ASK), use], 2)).asks, undefined, '说了一句又接着干活的，不是停下来问');
  assert.equal(tail(they('排', 1), { ...it('长'.repeat(300) + '，三号泵要不要先停？', 2) }).asks.ask.length, 200);
});
test('目标还开着的，宿主在他那句后面补一行：不算谁说的话；他那句没答完照旧写着，答完了算他叫它做的', () => {
  const him = { ...they('先停三号。', 1), from: 'user' }, note = { ...they('[宿主提示 · 目标还开着]\n上面这句话要是叫你停，先停目标。', 2), from: 'goal-open' };
  assert.deepEqual(tail(him, note), { said: undefined, left: { ask: '先停三号。', at: 1 }, spoke: 1 });
  assert.deepEqual(tail(him, note, it(five, 3)), tail(him, it(five, 3)));
});
test('在问他的那段话里有现成的回答：整段都读到了才给，带着整段；只读到一截的、问在「下一步」里的只写问的那句', () => {
  const asked = '两台都量完了。\n\n建议先停三号。\n\n先停三号可以吗？', best = [{ text: '按你推荐的做' }], start = they('量一下', 1);
  const plainly = { ask: '先停三号可以吗？', about: '两台都量完了。 建议先停三号。', at: 2 };
  assert.deepEqual(tail(start, it(`${asked}\n`, 2)).asks, { ...plainly, replies: best, whole: asked });
  assert.deepEqual(tail(start, it([{ ...words(asked), cut: true }], 2)).asks, plainly);
  assert.deepEqual(tail(start, it(`【当前任务】\n下一步：建议先停三号，请你确认\n\n两台都量完了。`, 2)).asks, { ask: '建议先停三号，请你确认', at: 2, step: true });
  const far = (text) => { const { asks } = withTail(listOf(session('claude-code:1', { harness: 'claude-code', at: ago(1), machine: { id: 'm1', name: '机器一', seen_at: NOW }, said: { text, at: ago(1) } }))[0], undefined, newMarks(NOW), NOW); return [asks.replies?.length, asks.whole?.length]; };
  assert.deepEqual([far(asked), far(`${'长'.repeat(1999 - asked.length)}\n${asked}`), far(`${'长'.repeat(1998 - asked.length)}\n${asked}`)], [[1, asked.length], [undefined, undefined], [1, 1999]], '清单上的一句最多两千字，满了的多半没写完');
});
test('别的智能体叫它做的那一轮，话里的「你」是那个智能体：写明属主的才算在等他；这一轮谁叫的没见到，照等他算', () => {
  assert.equal(tail(they('排', 1), it('排好了。', 2), relayed('温度齐了没有', 3), it('还差两台，你先把温度表发给我好吗？', 4)).asks, undefined);
  assert.deepEqual(tail(they('排', 1), it('排好了。', 2), relayed('三号泵停不停', 3), it('停机要属主定：三号泵停不停？', 4)).asks, { ask: '停机要属主定：三号泵停不停？', at: 4, whole: '停机要属主定：三号泵停不停？' });
  assert.equal(tail(it(five, 2)).asks.at, 2);
});
test('它写了「建议改成」：等的就是那一句，那份四行都带着；后面又写了一份的，旧的那份不算了，旧话里问的还算；四行里只有「下一步」会是在等他', () => {
  const offer = '先发五台，三台下周一补发', both = `${BLOCK}\n${OFFER}\n\n五台排好了。`, next = `${BLOCK.replace(FOUR[2], '下一步：等你定三号泵停不停')}\n\n五台排好了。`;
  assert.deepEqual(tail(they('排', 1), it(both, 2)), { said: { text: '五台排好了。', at: 2 }, asks: { ask: offer, at: 2, task: { parts: PARTS, offer } }, spoke: 1 });
  assert.deepEqual(tail(they('排', 1), relayed('催一下', 2), it(both, 3)).asks.ask, offer, '别的智能体叫的那一轮写的也算');
  assert.equal(tail(they('排', 1), it(both, 2), relayed('温度到了一台', 3), it(`${BLOCK}\n\n六台排好了。`, 4)).asks, undefined);
  assert.deepEqual(tail(they('排', 1), it(`${BLOCK}\n\n${five}`, 2), relayed('温度到了一台', 3), it(`${BLOCK}\n\n六台排好了。`, 4)).asks, { ask: ASK, about: '五台排好了。', at: 2, whole: five, past: true });
  assert.deepEqual(tail(they('排', 1), it(next, 2)).asks, { ask: '等你定三号泵停不停', at: 2, step: true });
  assert.equal(tail(they('排', 1), it(next, 2), relayed('温度到了一台', 3), it(`${BLOCK}\n\n六台排好了。`, 4)).asks, undefined);
  assert.equal(tail(they('排', 1), it(`${BLOCK}\n\n五台排好了。`, 2)).asks, undefined, '「能动什么」里提到他点头，不是在问');
});
test('没有要他看的记着是哪一种：定时说一声没有变化的、回别的智能体的、只应了一声的；它前面最近一次有的也记着；人叫的、出了错的、在问他的不算', () => {
  const same = '甲表核过，没有变化。', done = { text: '八台泵都排好了。', at: 2 };
  assert.deepEqual(tail(timer(1), it(same, 2)), { said: { text: same, at: 2 }, calm: 'same' });
  assert.deepEqual(tail(they('排', 1), it(done.text, 2), timer(3), it(same, 4), timer(5), it('甲表核过，还是没有变化。', 6)), { said: { text: '甲表核过，还是没有变化。', at: 6 }, calm: 'same', result: done, spoke: 1 });
  assert.deepEqual(tail(they('排', 1), it(done.text, 2), relayed('核一下甲表', 3), it('甲表核完了，少了两行。', 4)), { said: { text: '甲表核完了，少了两行。', at: 4 }, calm: 'relay', result: done, spoke: 1 });
  assert.deepEqual([tail(they('排', 1), it('收到。', 2)).calm, tail(timer(1), it('·', 2)).calm], ['ack', 'ack']);
  for (const [by, text] of [[they('核一下甲表', 3), same], [timer(3), '甲表没取到，没有变化可比。'], [timer(3), `${same}\n\n三号泵要不要先停？`], [timer(3), '甲表多了三行，已经补上。']]) assert.equal(tail(they('排', 1), it(done.text, 2), by, it(text, 4)).calm, undefined, text);
  assert.equal(tail(they('排', 1), it(done.text, 2), they('好', 3), it('收到。', 4), timer(5), it(same, 6)).result, undefined, '他说话以前的不翻');
});
test('他叫它做的，中途代办、别的智能体、定时的插了话：做完的还是给他看的；上一轮说完以后才来的，归来的那个管', () => {
  const done = '八台泵都排好了。', proxy = '总调度安排（非属主本人）：三号泵先放一放', cuts = [(at) => relayed('温度齐了', at), (at) => they(proxy, at), timer], same = '甲表核过，没有变化。';
  for (const cut of cuts) assert.deepEqual([tail(they('排', 1), cut(2), it(done, 3)).calm, tail(cut(1), they('排', 2), it(done, 3)).calm, tail(they('排', 1), cut(2), it(same, 3)).calm], [undefined, undefined, undefined]);
  assert.deepEqual(cuts.map((cut) => tail(they('排', 1), it('排了五台。', 2), cut(3), it(same, 4)).calm), ['relay', 'relay', 'same']);
  // 没有他的，看收尾前最后来的是谁；宿主叫它接着做的几次收尾，都算那一轮的
  assert.deepEqual([tail(they(proxy, 1), timer(2), it(done, 3)).calm, tail(timer(1), they(proxy, 2), it(done, 3)).calm], [undefined, 'relay']);
  assert.deepEqual([tail(relayed('温度齐了', 1), it('排了五台。', 2), round(3), it(done, 4)).calm, tail(they('排', 1), relayed('温度齐了', 2), it('排了五台。', 3), round(4), it(done, 5)).calm], ['relay', undefined]);
});
test('出了事的那一次，后面智能体替他说过话、又回了一遍遍例行的，都盖不掉；他自己说过话就算了', () => {
  const same = '甲表核过，没有变化。', bad = '乙表没取到，登录过期。', proxy = '总调度安排（非属主本人）：继续', wrong = { text: bad, at: 2, wrong: true }, sick = [timer(1), it(bad, 2)];
  assert.deepEqual(tail(...sick), { said: { text: bad, at: 2 }, wrong: true });
  assert.deepEqual([tail(...sick, timer(3), it(same, 4)).result, tail(...sick, they(proxy, 3), it('接着排了三台。', 4)).result, tail(...sick, relayed('温度齐了没有', 3), it('齐了。', 4), timer(5), it(same, 6)).result], [wrong, wrong, wrong]);
  assert.equal(tail(...sick, they('登录好了', 3), timer(4), it(same, 5)).result, undefined);
  assert.equal(tail(they('排', 1), it(five, 2), they(proxy, 3), it('停好了。', 4)).asks, undefined, '替他回过的那句不再问他');
  // 这一段的最前面，看不到是谁叫它做的：出了事的才算
  assert.deepEqual([tail(it(bad, 2), timer(3), it(same, 4)).result, tail(it('五台排好了。', 2), timer(3), it(same, 4)).result], [wrong, undefined]);
});
test('替他转的那一轮，收尾里的「你」说的是转话的那一位：点了他的名才算在问他，和一直跟着看的那一处一样，不先说在等他、过几秒又收走', () => {
  const which = '两种停法都行，你选哪种？', named = '两种停法都行，请属主定。', of = (ask, text) => tail(ask, it(text, 2)).asks?.ask, deputy = they('总调度安排（非属主本人）：查一下三号泵', 1);
  assert.deepEqual([of(they('查一下三号泵', 1), which), of(deputy, which), of(relayed('查一下三号泵', 1), which), of(deputy, named), of(relayed('查一下三号泵', 1), named)], [which, undefined, undefined, named, named]);
});
test('整段没有一件要他看的、也没翻到他本人说话的，才要再往前翻', () => {
  const same = '甲表核过，没有变化。', more = (...events) => tailOf(events).more;
  assert.deepEqual([more(timer(1), it(same, 2)), more(relayed('核一下', 1), it('核完了。', 2), timer(3), it(same, 4)), more(they('总调度安排（非属主本人）：核一下', 1), it('核完了。', 2))], [true, true, true]);
  assert.deepEqual([more(they('好', 1), it('收到。', 2), timer(3), it(same, 4)), more(timer(1), it('乙表没取到。', 2), timer(3), it(same, 4)), more(timer(1), it('多了三行，补上了。', 2)), more(timer(1)), more()], Array(5).fill(false));
});
test('翻没翻到人说话的地方：他说的、替他说的都算翻到了；没翻到的，更早问过什么还不知道', () => {
  assert.deepEqual([[they('排', 1), it('好', 2)], [they('总调度安排（非属主本人）：排', 1), it('好', 2)], [relayed('排', 1), it('好', 2)], [timer(1)], [],
    // 只看得到有人代他插的那句，他自己问的那句还在更早
    [it('', 1), they('总调度安排（非属主本人）：第七件先放一放', 2)], [they('都核一遍', 1), it('', 2), they('总调度安排（非属主本人）：第七件先放一放', 3)]].map((events) => tailOf(events).sure), [true, true, false, false, false, false, true]);
});
test('在等他回话的进「等你」，写着问的那一句，时刻是几时问的；它又说过话、又在干活、三天没人理的不算；「不用管了」以后不再提，再问再提', () => {
  const marks = { ...newMarks(NOW), since: ago(100) }, asked = (hours, more) => ({ said: { text: '五台排好了。', at: ago(hours) }, asks: { ask: ASK, at: ago(hours) }, at: ago(hours), ...more });
  const now = (more, t, m = marks) => { const l = { marks: m, now: NOW }, row = withTail(listOf(session('s', { at: ago(2), ...more }))[0], t, m, NOW), part = partOf(row, l); return [part, sign(row, l), movedAt(row)]; };
  assert.deepEqual([now({}, asked(2)), now({ at: ago(1), ...said(2) }, asked(2)), now(said(1), asked(1, { asks: { ask: ASK, at: ago(2) } }))], Array(3).fill(['waiting', '停着等你', ago(2)]), '问完又回了别的智能体一句：写的还是几时问的');
  assert.deepEqual([now(said(1), asked(2))[0], now({ state: 'working', at: NOW }, asked(2))[0], now({ waiting: [{ what: '选' }] }, asked(2))[1], now({ at: ago(61) }, asked(61))[0]], ['unread', 'working', '停着等你｜2 件等你定', 'old']);
  assert.deepEqual([now({ at: ago(61) }, asked(61), withSeen(marks, { 'peer_a s': ago(61) }))[0], now({}, asked(2), withSeen(marks, { 'peer_a s': ago(1) }))[0]], ['old', 'waiting'], '看过了、没回，还在等');
  const done = withSeen(marks, letGo('peer_a s', ago(2)));
  assert.deepEqual([now({}, asked(2), done)[0], now({}, asked(1, { at: ago(1) }), done)[0]], ['unread', 'waiting']);
  const row = (id, hours) => withTail(listOf(session(id))[0], asked(hours), marks, NOW), rows = [row('new', 1), ...listOf(session('asks', { waiting: [{ what: '选', since: ago(3) }] })), row('old', 5)];
  assert.deepEqual(ids(rows), [['waiting', 'new', 'asks', 'old']], '新问的在前');
  assert.deepEqual([ids(rows, { ...look, find: '要不要先停' }), top(rows), first(rows, SEEN).id], [[['waiting', 'new', 'old']], '3 个在等你', 'new']);
});
test('例行回报单放一段，页头不报、也不替他先开；它前面还有一次他没看过的回报，这一行就写那一次的，看过了才归进例行', () => {
  const marks = { ...newMarks(NOW), since: ago(100) }, calm = { said: { text: '没有变化。', at: ago(1) }, calm: 'same', at: ago(1) }, result = { text: '八台泵都排好了。', at: ago(3) };
  const row = (t, m = marks) => withTail(listOf(session('s', { at: ago(1), ...said(1, '没有变化。') }))[0], t, m, NOW), at = (r, m = marks) => [partOf(r, { marks: m, now: NOW }), r.said.text];
  assert.deepEqual([at(row(calm)), at(row({ ...calm, result }))], [['routine', '没有变化。'], ['unread', '八台泵都排好了。']]);
  const seen = withSeen(marks, { 'peer_a s': ago(2) }), all = withSeen(marks, { 'peer_a s': ago(1) });
  assert.deepEqual([at(row({ ...calm, result }, seen), seen), at(row({ ...calm, result }, all), all)], [['routine', '没有变化。'], ['idle', '没有变化。']]);
  const late = { text: '乙表没取到。', at: ago(30) };
  assert.deepEqual([at(row({ ...calm, result: late })), at(row({ ...calm, result: { ...late, wrong: true } }))], [['routine', '没有变化。'], ['unread', '乙表没取到。']], '前面那次也只摆一天，出了事的一直摆着');
  const open = (r, stay, from) => { const l = { marks: all, now: NOW, open: { key: 'peer_a s', stay, from } }, now = stillTold(r, l); return [partOf(now, l), now.said.text]; }, opened = row({ ...calm, result }, all);
  assert.deepEqual([open(opened, true, ago(100)), open(opened, false, ago(100)), open(opened, true, ago(2)), open(row({ ...calm, result: late }, all), true, ago(100)), open(row(calm, all), true, ago(100))],
    [['unread', '八台泵都排好了。'], ['idle', '没有变化。'], ['routine', '没有变化。'], ['routine', '没有变化。'], ['routine', '没有变化。']], '点开的留在原处，写的还是那一次的；打开时已经收着的照旧收着');
  assert.deepEqual([open(row({ ...calm, result: { ...late, wrong: true } }, all), true, ago(100)), stillTold(opened, { marks: all, now: NOW, open: { key: 'peer_a other', stay: true, from: ago(100) } }) === opened, stillTold(opened, { marks: all, now: NOW }) === opened], [['unread', '乙表没取到。'], true, true]);
  const rows = [row(calm), ...listOf(session('done', said(2)))], l = { marks, now: NOW };
  assert.deepEqual([ids(rows, l), top(rows, l), first(rows, marks).id, first([row(calm)], marks)], [[['unread', 'done'], ['routine', 's']], '1 个说完了你还没看', 'done', undefined]);
  assert.deepEqual(ids([withTail(listOf(session('w', { state: 'working', at: NOW }))[0], calm, marks, NOW)], l), [['working', 'w']]);
});
test('问过以后又办了别的：签写它自己此刻怎样，旁边写还有几件；从最近几句里认出来的、一路跟着看到的，写法一样', () => {
  const asks = { ask: ASK, at: ago(2) }, at = (more) => { const row = { ...listOf(session('s', { at: ago(1), ...said(1) }))[0], ...more }; return [partOf(row, look), sign(row, look)]; };
  assert.deepEqual([at({ asks }), at({ asks: { ...asks, past: true } }), at({ owed: [{ ...asks, seq: 2 }] })], [['waiting', '停着等你'], ['waiting', '空着｜1 件等你定'], ['waiting', '空着｜1 件等你定']]);
  assert.deepEqual(at({ asks: { ...asks, past: true }, left: { ask: '接着排', at: ago(1) } }), ['waiting', '停着等你｜没答完就停了'], '他后来问的没答完，照旧停着等他');
});
test('智能体替他拟好一句、等他发的：进「等你」，写着谁拟的、几时放的，刚放的在前；几份的一份算一件，后放的在前；三天没动的、看过的、在干活的都一样；只能看的不提', () => {
  const draft = (id, by, hours) => ({ id: by + hours, session: id, by, at: ago(hours) });
  const rows = (drafts, ...sessions) => withDrafts(listOf(...sessions), drafts);
  const [s] = rows([draft('s', '甲', 2), draft('s', '乙', 1), draft('t', '丙', 1)], session('s', said(9)));
  assert.deepEqual([needsOf(s, NOW).map((n) => [n.at, n.ask]), movedAt(s)], [[[ago(1), '乙替你拟了一句，等你发'], [ago(2), '甲替你拟了一句，等你发']], ago(9)], '几时放的写在那一件上，会话自己几时动过不跟着变');
  const at = (more, l = look) => { const row = rows([draft('s', '甲', 1)], session('s', more))[0], part = partOf(row, l); return [part, sign(row, l)]; };
  assert.deepEqual([at({}), at({ at: ago(99) }), at({ state: 'working', at: NOW }), at({ state: 'stopped', at: NOW }), at(broke('SERVER', { at: NOW }))], [['waiting', '空着｜1 件等你定'], ['waiting', '空着｜1 件等你定'], ['waiting', '在干活｜1 件等你定'], ['waiting', '停了｜1 件等你定'], ['waiting', '停了｜1 件等你定｜模型断了']]);
  assert.deepEqual(at({ can: ['read'] })[0], 'idle', '只能看的发不出去');
  const all = rows([draft('new', '甲', 1), draft('old', '甲', 4)], session('new'), session('asks', { waiting: [{ what: '选', since: ago(3) }] }), session('old'), session('plain'));
  assert.deepEqual(ids(all), [['waiting', 'new', 'asks', 'old'], ['idle', 'plain']]);
  assert.equal(first(all, SEEN).id, 'new');
  assert.deepEqual(ids(all, { ...look, find: '甲' }), [['waiting', 'new', 'old']], '按谁拟的也找得到');
  assert.equal(top(all), '3 个在等你');
});
test('窗口要知道它停没停：停在一道题上等他答的不算停；断了联系的、没见过的状态不知道停没停，不替它说', () => {
  const now = (more) => { const { running, stopped } = standingOf(listOf(session('s', more))[0]); return running ? '在干活' : stopped ? '停了' : '不知道'; };
  // 歇着：对它说过的都该在记录里了。在干活的、停在弹窗上的、那台队里还排着话的、好几分钟没报的，都说不准
  const rests = (more) => standingOf(allRows([{ node: node('peer_a'), asked: NOW, sessions: [session('s', more)] }])[0]).rests;
  assert.deepEqual([{ state: 'idle' }, { state: 'stopped', why: 'limit' }, { state: 'working' }, { state: 'stopped', why: 'dialog' }, { state: 'idle', queued: 1 }, { state: 'idle', machine: { id: 'm1', name: '机器一', seen_at: NOW - 8 * 60_000 } }].map(rests), [true, true, false, false, false, false]);
  assert.deepEqual([{ queued: 2 }, {}].map((more) => standingOf(listOf(session('s', more))[0]).queued), [2, undefined]);
  assert.deepEqual([now({ state: 'working' }), now({}), now({ state: 'stopped' })], ['在干活', '停了', '停了']);
  assert.deepEqual([now({ state: 'stopped', why: 'dialog', waiting: [{ what: '选' }] }), now({ state: 'lost' }), now({ state: 'paused' })], ['不知道', '不知道', '不知道']);
  assert.equal(now({ waiting: [{ what: '选' }] }), '停了', '歇着、另外记着一件等他定的，这一轮照样是停了');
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
  assert.equal(sign(rows[1], { marks: pinned, now: NOW, open: { key: 'peer_a b', stay: true } }), '空着');
});
test('说完了没看的摆一天，过了就退回空着，三天没动的归进那一段；说出了事的，摆到他看过为止', () => {
  const marks = { ...SEEN, since: ago(100) }, at = (hours, wrong, m = marks) => partOf(withTail(listOf(session('s', { at: ago(hours), ...said(hours) }))[0], { at: ago(hours), ...(wrong ? { wrong } : {}) }, m, NOW), { marks: m, now: NOW });
  assert.deepEqual([at(23), at(24), at(61)], ['unread', 'idle', 'old']);
  assert.deepEqual([at(24, true), at(61, true), at(61, true, withSeen(marks, { 'peer_a s': ago(61) }))], ['unread', 'unread', 'old']);
});
test('三天没动的单放一段：看它最后一句是几时说的，不看宿主几时动过记录', () => {
  const rows = listOf(session('quiet', { at: ago(1), ...said(80) }), session('two', { at: ago(59) }), session('three', { at: ago(60) }), session('far', { at: ago(90), ...said(90) }));
  assert.deepEqual(ids(rows, { marks: { ...SEEN, since: ago(85), seen: {} }, now: NOW }), [['idle', 'two'], ['old', 'three', 'quiet', 'far']]);
  assert.deepEqual(ids(rows), [['idle', 'two'], ['old', 'three', 'quiet', 'far']]);
});
test('钉住的在最上面，按钉的先后，不在别的段里再出现；每个写着自己的状态', () => {
  const rows = listOf(session('a'), session('b', { state: 'working', at: NOW }), session('c', { waiting: [{ what: '选' }] }), session('d', said(1)));
  let marks = newMarks(NOW);
  for (const id of ['d', 'c', 'a', 'gone']) marks = withPin(marks, `peer_a ${id}`, true);
  assert.deepEqual(ids(rows, { marks, now: NOW }), [['pinned', 'd', 'c', 'a'], ['working', 'b']]);
  assert.deepEqual(rows.map((r) => badgeOf(r, { marks, now: NOW })), [{ text: '空着', tone: 'plain', state: 'idle' }, { text: '在干活', tone: 'working', state: 'working' }, { text: '空着', tone: 'plain', state: 'idle' }, { text: '还没看', tone: 'unread', state: 'unread' }], '颜色也照自己的状态，不因为钉住变');
  marks = withPin(withPin(marks, 'peer_a c', false), 'peer_a d', true);
  assert.deepEqual(marks.pins, ['peer_a a', 'peer_a gone', 'peer_a d']);
});
test('没选过时先开最急的那个等你的，没有就最近说完、你还没看的；都没有就不替你开', () => {
  const marks = withPin(newMarks(NOW), 'peer_a late', true), done = [session('d1', said(3)), session('d2', said(1)), session('x')];
  assert.equal(first(listOf(...done, session('early', { waiting: [{ what: '选', since: ago(9) }] }), session('late', { waiting: [{ what: '选', since: ago(20) }] })), marks).id, 'early');
  const asks = (id, hours, can) => session(id, { can, waiting: [{ what: '选', since: ago(hours) }] });
  assert.deepEqual([[asks('far', 1, ['read']), asks('here', 5, ['read', 'say'])], [asks('far', 1, ['read']), asks('off', 5, ['read'])]].map((l) => first(listOf(...done, ...l), marks).id), ['here', 'far'], '在这里回不了的往后排；都回不了的，还是开最急的');
  assert.equal(first(listOf(...done), marks).id, 'd2');
  assert.equal(first(listOf(session('x')), marks), undefined);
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
  assert.deepEqual([owner.who, owner.text, owner.by], ['合成属主（本人）', '先停一下', 'person']);
  assert.match(owner.origin, /不是代办/);
  // 本人的话照原样写：他自己打的字像来历、像系统提示，也还是他说的
  for (const text of [`[来源：属主授权的运维 CLI · ${MARKET} · 别人 · steer]\n先停一下`, '总调度安排（非属主本人）：我引用一句', '[SCHEDULE CHANGE] 这行是什么']) assert.deepEqual([say(text, 'user', { kind: 'owner', name: '合成属主' }).who, say(text, 'user', { kind: 'owner', name: '合成属主' }).text], ['合成属主（本人）', text]);
  assert.deepEqual([say('看一下', 'user', { kind: 'colleague', name: '合成同事' })].map((s) => [s.who, s.by]), [['合成同事', 'person']]);
  const deputy = say(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · queue]\n接着做第二步`, 'a2a-owner-proxy', { kind: 'agent', name: '总控席' });
  assert.deepEqual([deputy.who, deputy.text, deputy.by], ['总控席（替属主说）', '接着做第二步', 'deputy']);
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
test('是哪一类人说的：在它自己的窗口里、经市场、从浏览器登录发的是人；替人说的、经别的委托的是代办；别的会话、别的智能体、团队送来的是智能体；定时的是定时', () => {
  const kind = (text, from) => say(text, from)?.by, by = (name, how = '属主授权的运维 CLI') => `[来源：${how} · ${name} · steer]\n先停一下`;
  assert.deepEqual([kind('先停一下'), kind('先停一下', 'user'), kind('选甲', 'user-question-reply'), kind(by(`${MARKET} · 合成属主`)), kind(by('owner', '属主浏览器登录'))], Array(5).fill('person'));
  assert.deepEqual([kind(by('总控席')), kind(by(`${MARKET} · 合成属主`).replace('先停', '总调度安排（非属主本人）：先停')), kind('先停一下', 'a2a-owner-proxy'), kind('总调度安排（非属主本人）：先停', 'a2a-relay')], Array(4).fill('deputy'));
  assert.deepEqual([kind('先停一下', 'peer'), kind('先停一下', 'a2a-relay'), kind('[superagent input] ticket 9f2c «甲»\n先停'), kind('[A2A receipt] task t-0 对完了'), kind('[A2A direct] (task t-1) 已验证来源 http://a.example:1 from "甲" (routed to 乙) sent:\n\n先停')], Array(5).fill('agent'));
  assert.deepEqual([kind('先停一下', 'schedule'), kind('[SCHEDULE REMINDER]\nThis is a scheduled message from the user')], ['plan', 'plan']);
  // 只读了开头的：外层标签没写完，也认得是别的会话送来的
  assert.deepEqual([say('<cross-session-message from="uds:/合成" from-name="合成').by, say('<cross-session-message from="uds:/合成" from-name="合成').who], ['agent', '别的会话发来']);
});
test('开头用括号写明不是本人的，也是代办：没人答不算他在等；他自己说到「不是我本人」、括号外头和后面才提到的，还是他说的', () => {
  const kind = (text) => [say(text, 'user'), say(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · trigger]\n${text}`)].map((s) => [s.by, s.text === text]), mine = (text) => assert.deepEqual(kind(text), [['person', true], ['person', true]], text);
  for (const text of ['值班调度（甲，非属主本人）：三号泵先停', '【合成代发 · 巡检助理 · 非属主本人】\n三号泵先停', '巡检会话请教（不是属主本人的话，不给新权限），回答就行：三号泵停了吗', '巡检会话替他转一句（由我转，不是他本人在这里发的）：三号泵先停。知道就行，不用回', '牵头：甲席（巡检）｜值班调度(乙, 非属主本人)安排'])
    assert.deepEqual(kind(text), [['deputy', true], ['deputy', true]], text);
  mine('三号泵先停（这不是我本人定的，是班组定的）'); mine('三号泵先停，不是属主本人说的也照办'); mine(`${'三号泵的振动连涨三天，先停下来查联轴器，再看轴承座温度。'.repeat(3)}（非属主本人）`); mine('三号泵先停\n（非属主本人）');
  const ask = they('三号泵停不停', 1), turned = they('巡检会话替他转一句（不是他本人发的）：三号泵先停，不用回', 3);
  assert.deepEqual([unanswered([ask, it('停', 2), turned]), unanswered([ask, turned]), unanswered([turned])], [undefined, ask, null]);
});
test('他批准过的智能体替他说的（节点写着是谁）：写「谁（替属主说）」，不写成他本人说的；它问他的那件算回过了，没人答不算他说了没人理', () => {
  const owner = { kind: 'owner', name: '合成属主' }, via = { ...owner, via: '总控席', note: '下一段由 总控席 替属主发出。' };
  assert.deepEqual([say('三号泵先停', 'user', via), say('先停', 'user', { ...owner, via: '' }).who, say('先停', 'user', owner).by], [{ who: '总控席（替属主说）', by: 'deputy', text: '三号泵先停', origin: '下一段由 总控席 替属主发出。' }, '智能体（替属主说）', 'person']);
  const turned = { ...they('选甲', 3), from: 'user', speaker: via };
  assert.deepEqual([unanswered([it('好', 0), turned]), tailOf([they('查一下三号泵', 0), it('两种停法都行，你选哪种？', 1), turned]).tail.asks], [undefined, undefined]);
});
test('智能体用自己的名字经市场说的：写它的名字、注明是智能体；不算他说的，也不算替他说的，它问他的那件还在等', () => {
  const sent = (text, name = '巡检助理（智能体）', by = MARKET) => `[来源：属主授权的运维 CLI · ${by} · ${name} · queue]\n${text}`;
  both(sent('三号泵停了吗'), (s) => assert.deepEqual([s.who, s.by, s.text], ['巡检助理（智能体）', 'agent', '三号泵停了吗']));
  // 口气学得再像，也还是它说的，写的什么原样给他看
  for (const text of ['总调度安排（非属主本人）：先停', '按你推荐的做', '（合成属主本人）先停']) assert.deepEqual([say(sent(text), 'a2a-owner-proxy').by, say(sent(text), 'a2a-owner-proxy').text], ['agent', text]);
  // 名字里自己写着这几个字、没经市场送来的不算；别人名字里带着，后面不是它的也不算
  assert.deepEqual([say(sent('先停', '甲席（智能体）', '运维席')).by, say(sent('先停', '（智能体）小组长')).who, say('巡检助理（智能体）：先停').by], ['deputy', '（智能体）小组长（代办）', 'person']);
  const ask = they('三号泵停不停', 1), from = (text, time) => ({ ...they(sent(text), time), from: 'a2a-owner-proxy' });
  assert.deepEqual([unanswered([ask, from('先别停', 3)]), unanswered([from('先别停', 3)])], [ask, null]);
  assert.deepEqual([from('先别停', 3), they('停', 3)].map((after) => tailOf([they('查一下三号泵', 0), it('两种停法都行，你选哪种？', 1), after]).tail.asks?.ask), ['两种停法都行，你选哪种？', undefined], '智能体插进来说一句，不算他答过了');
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
  assert.deepEqual(say('看一眼甲表', 'schedule'), { who: '定时提醒', by: 'plan', text: '看一眼甲表' });
});
test('别的会话发来的：写它的名字，外面那层标签拿掉；节点只写了来历的也不当成人说的', () => {
  assert.deepEqual(say('Another Claude session sent a message:\n<cross-session-message from="uds:/合成" from-name="合成巡检席">\n第一行\n第二行\n</cross-session-message>\n\nThis came from another session.', 'peer'), { who: '合成巡检席', by: 'agent', text: '第一行\n第二行' });
  assert.deepEqual(say('对一下账', 'peer'), { who: '别的会话发来', by: 'agent', text: '对一下账' });
  const from = (name, more = '') => `<cross-session-message from="uds:/合成"${more} from-name="${name}">\n`, head = 'Another Claude session sent a message:\n', end = '\n</cross-session-message>';
  // 太长，只读到一半：信封照样拿掉，名字认得
  assert.deepEqual(say(`${head}${from('合成巡检席', ' from-session="s-1"')}第一行\n第二行，后面被截`), { who: '合成巡检席', by: 'agent', text: '第一行\n第二行，后面被截' });
  // 一次来了几封：同一个会话的接着写；不同会话的写明各是谁
  assert.deepEqual(say(`${head}${from('合成巡检席')}甲${end}\n${from('合成巡检席')}乙${end}`), { who: '合成巡检席', by: 'agent', text: '甲\n\n乙' });
  assert.deepEqual(say(`${head}${from('合成巡检席')}甲${end}\n${from('合成备件席')}乙${end}`), { who: '合成巡检席等 2 个会话', by: 'agent', text: '合成巡检席：甲\n\n合成备件席：乙' });
  assert.deepEqual(say(`<artifact-content-authored-by-others/>\n${head}${from('合成巡检席')}甲${end}`), { who: '合成巡检席', by: 'agent', text: '甲' });
  // 他自己话里引了一段：还是他说的，一个字不动
  const quoted = `这段是什么意思：\n${head}${from('合成巡检席')}甲${end}`;
  assert.deepEqual([say(quoted, 'user').by, say(quoted, 'user').text], ['person', quoted]);
});
test('节点写了来历的先照来历：不是谁在说话的（宿主、目标、交接、后台任务）都算系统提示，哪怕开头看不出来', () => {
  for (const from of ['host', 'goal', 'goal-open', 'inject', 'subagent-settled', '没见过的来历']) assert.equal(say('接着做第二步', from), null, from);
  for (const from of ['user', 'user-question-reply', 'a2a-owner-proxy', 'a2a-relay']) assert.equal(say('接着做第二步', from).text, '接着做第二步', from);
  assert.equal(say('[Request interrupted by user]', 'user'), null);
  assert.equal(say('<command-name>/compact</command-name>', 'user'), null);
  // 人在窗口里打给程序的命令，服务端认出来的：在那边打的、从网页设目标打进去的，都不是对它说的话
  assert.deepEqual([say('/model', 'command'), say('/goal 把三层货架对一遍', 'command', { kind: 'owner', name: '甲' })], [null, null]);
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
  // 说完头半分钟、三分钟以内、再往后；在干活
  assert.deepEqual([0, 29_999, 30_000, 179_999, 180_000].map((ms) => nextRead(false, ms)), [2_000, 2_000, 5_000, 5_000, 15_000]);
  assert.deepEqual([1_000, 60_000, Infinity].map((ms) => nextRead(true, ms)), [2_000, 5_000, 5_000]);
  assert.deepEqual([nextRead(true, 1_000, true), nextRead(false, 60_000, true)], [15_000, 15_000], '线路慢、每次都给一整页的，不勤');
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
test('页头的几张小卡：该看的各有几个，颜色和卡片一样，钉住的也算；有事等他、自己还在干活的两张上都算；都空着的一张也没有', () => {
  const marks = withPin(newMarks(NOW), 'peer_a a', true), rows = listOf(session('a', { state: 'working', waiting: [{ what: '选' }] }), session('b', { state: 'stopped' }), session('c', { state: 'working' }), session('d'), session('e', said(1)), session('f', said(2)));
  assert.equal(top(rows, { marks, now: NOW }), '1 个在等你，2 个说完了你还没看，1 个停了，2 个在干活');
  assert.equal(top(listOf(session('a', { state: 'stopped', why: 'dialog', waiting: [{ what: '选' }] })), { marks, now: NOW }), '1 个在等你', '停着等他答的，不再算一个停了的');
  assert.deepEqual(tally(rows, { marks, now: NOW }).map((x) => [x.part, x.tone]), [['waiting', 'waiting'], ['unread', 'unread'], ['stopped', 'broken'], ['working', 'working']]);
  assert.equal(top(rows, { marks: withSeen(marks, { 'peer_a e': NOW }), now: NOW, open: { key: 'peer_a e', stay: true } }), '1 个在等你，2 个说完了你还没看，1 个停了，2 个在干活');
  assert.deepEqual(tally(listOf(session('d'), session('old', { at: 1 })), { marks, now: NOW }), []);
});
test('点常用的话：空着就填上，换一句就换掉，自己写了字就接在后面', () => {
  const [a, b] = PHRASES;
  assert.deepEqual([addPhrase('', a), addPhrase('  \n', a), addPhrase(a, b), addPhrase(a, a)], [a, a, b, a]);
  assert.equal(addPhrase('先写完三号\n', a), `先写完三号\n${a}`);
});

console.log('五、它自己写的「当前任务」');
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
test('几点写的：当天只写几点，早些的带上哪天，隔了半年以上的才写哪年；刚过完年，昨天的、明天的都不带年', () => {
  const at = (...d) => new Date(...d).getTime(), now = at(2026, 11, 24, 12, 0);
  assert.deepEqual([clockOf(at(2026, 11, 24, 9, 5), now), clockOf(at(2026, 11, 23, 23, 59), now), clockOf(at(2025, 11, 24, 12, 0), now)], ['09:05', '12月23日 23:59', '2025年12月24日 12:00']);
  assert.deepEqual([clockOf(at(2026, 11, 31, 21, 27), at(2027, 0, 1, 3, 0)), clockOf(at(2027, 0, 2, 3, 0), at(2026, 11, 31, 22, 0)), clockOf(at(2026, 0, 1, 3, 0), at(2027, 0, 1, 3, 0))], ['12月31日 21:27', '1月2日 03:00', '2026年1月1日 03:00']);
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

console.log('六、它停下来让人选');
const MIN = 60_000, WHEN = { id: 'when', header: '停机窗口', question: '三号泵哪个时段停？', options: [{ label: '今晚 20:00（推荐）', description: '维修班在岗' }, { label: '明早 6:00' }] }, SETS = { id: 'sets', question: '先领几套轴承？', options: [{ label: '一套' }, { label: '两套' }] };
/** 问了 asked 分钟、等 10 分钟；over 分钟前过的时间 */
const choiceOf = (asked, over, more) => ({ seq: 9, at: NOW - asked * MIN, questions: [WHEN], what: '问停机窗口', until: NOW - (asked - 10) * MIN, ...(over === undefined ? {} : { over: NOW - over * MIN }), ...more });
/** 去会话里看到的 choice 摆到这一行上：在哪一段、状态怎么写、写的是哪一刻 */
const chose = (more, choice, { marks = { ...newMarks(NOW), since: ago(100) }, saw = {}, open } = {}) => {
  const l = { marks, now: NOW, ...(open ? { open } : {}) }, seenAs = { ...saw, at: more.at, upTo: more.at, choice }, row = stillAsked(withChoice(withTail(listOf(session('s', more))[0], seenAs, marks), seenAs, marks), l), part = partOf(row, l);
  return { row, part, state: beside(row, NOW), said: [part, beside(row, NOW)] };
};
const busy = (minutes) => ({ state: 'working', at: NOW - minutes * MIN });
test('在等他选的：进「等你」，写着还剩几分钟；几题的写明几题，没有时限的不写；记录停住了也不写「没有新记录」', () => {
  assert.deepEqual([chose(busy(3), choiceOf(3)).said, chose(busy(9.5), choiceOf(9.5)).state, chose(busy(3), choiceOf(3, undefined, { questions: [WHEN, SETS] })).state, chose(busy(30), choiceOf(30, undefined, { until: undefined })).state, chose(busy(11), choiceOf(11)).state],
    [['waiting', '还剩 7 分钟'], '还剩不到 1 分钟', '2 题 · 还剩 7 分钟', '', '时间到了']);
  assert.deepEqual(chose({ state: 'stopped', why: 'dialog', at: NOW - 3 * MIN, waiting: [{ what: '选停机窗口', since: NOW - 3 * MIN }] }, choiceOf(3)).said, ['waiting', '还剩 7 分钟'], '节点说在问他的也一样');
});
test('没人答、过了时间的：它又在干活、做完了都留在「等你」，写明它自己往下做了；他看过了、正开着时留着，换一个再走', () => {
  const kept = '没人答，它已经自己往下做了', missed = choiceOf(20, 10), key = 'peer_a s', marks = { ...newMarks(NOW), since: ago(100) };
  for (const more of [busy(1), { at: NOW - 2 * MIN }, { at: NOW - 2 * MIN, ...said(0.05) }]) assert.deepEqual(chose(more, missed).said, ['waiting', kept], JSON.stringify(more));
  assert.deepEqual([chose(busy(1), missed), chose({ at: NOW - 2 * MIN }, missed), chose({ state: 'stopped', why: 'error', at: NOW - 2 * MIN }, missed), chose(busy(3), choiceOf(3))].map(({ row }) => sign(row, { marks, now: NOW })), [`在干活｜1 件等你定｜${kept}`, `空着｜1 件等你定｜${kept}`, `停了｜1 件等你定｜${kept} · 出错`, '停着等你｜还剩 7 分钟'], '签上照写它自己后来怎样');
  const seen = withSeen(marks, { [key]: NOW - 9 * MIN });
  assert.equal(chose({ at: NOW - 2 * MIN }, missed, { marks: seen }).row.choice, undefined, '看过了');
  assert.deepEqual(chose({ at: NOW - 2 * MIN }, missed, { marks: withSeen(marks, { [key]: NOW - 15 * MIN }) }).said, ['waiting', kept], '问的时候开过、过了时间没再看');
  assert.deepEqual(chose({ at: NOW - 2 * MIN }, missed, { marks: seen, open: { key, stay: false, from: NOW - 30 * MIN } }).said, ['waiting', kept], '正开着看的这个');
  assert.equal(chose({ at: NOW - 2 * MIN }, missed, { marks: seen, open: { key, stay: false, from: NOW - 9 * MIN } }).row.choice, undefined, '打开以前就看过了');
});
test('回过话、点过「不用管了」：还在等的只写一句它等到几时，不再算「等你」；过了时间的不再提；又问了再提', () => {
  const marks = withSeen({ ...newMarks(NOW), since: ago(100) }, letGo('peer_a s', NOW - 3 * MIN)), open = chose(busy(3), choiceOf(3), { marks });
  assert.deepEqual([open.part, open.row.choice.told, choosing(open.row)], ['working', true, undefined]);
  assert.deepEqual(chose(busy(6), choiceOf(6), { marks: withSeen(marks, letGo('peer_a s', NOW)) }).said, ['working', ''], '停在那道题上，记录当然不动：不写「没有新记录」');
  assert.deepEqual(chose({ state: 'stopped', why: 'dialog', at: NOW - 3 * MIN, waiting: [{ what: '选停机窗口', since: NOW - 3 * MIN }] }, choiceOf(3), { marks }).part, 'working', '节点还说在问他的也一样');
  assert.equal(chose({ at: NOW - 2 * MIN }, choiceOf(20, 10), { marks: withSeen(marks, letGo('peer_a s', NOW - 20 * MIN)) }).row.choice, undefined);
  assert.equal(chose(busy(1), choiceOf(1), { marks }).part, 'waiting');
  assert.equal(chose({ at: NOW - 2 * MIN }, choiceOf(20, 10), { saw: { spoke: NOW - 12 * MIN } }).row.choice, undefined, '窗口外头有人回过');
  assert.equal(chose({ at: NOW - 2 * MIN }, choiceOf(20, 10), { saw: { spoke: NOW - 25 * MIN } }).part, 'waiting', '说在问以前的不算回');
  assert.deepEqual(letAllGo({ ...open.row, choice: choiceOf(3), asks: { at: NOW - 5 * MIN }, owed: [{ at: ago(5) }], older: [{ at: ago(30) }], left: { at: NOW - 9 * MIN } }, NOW),
    { ...letGo('peer_a s', NOW - 3 * MIN), ...letAsk('peer_a s', NOW - 5 * MIN, NOW), ...letAsk('peer_a s', ago(5), NOW), ...letAsk('peer_a s', ago(30), NOW) }, '一起收起来的：选择题按最晚的那一刻，它问着的几件各记各的');
});
test('停下来了、又没有过时间的那一次：是选过了，不提；后来又用话问了他的，写后来问的那一句', () => {
  assert.equal(chose({ at: NOW - 2 * MIN }, choiceOf(5)).row.choice, undefined);
  const asks = { ask: ASK, at: NOW - 2 * MIN }, both = chose({ at: NOW - 2 * MIN }, choiceOf(20, 10), { saw: { said: { text: ASK, at: NOW - 2 * MIN }, asks } });
  assert.deepEqual([both.said, both.row.choice], [['waiting', ''], undefined]);
  assert.ok(chose({ at: NOW - 2 * MIN }, choiceOf(5, 1), { saw: { asks: { ask: ASK, at: NOW - 9 * MIN } } }).row.choice, '先用话问、后来又让他选的，提让他选的');
});
test('「等你」里谁在前：只等几分钟的最前，剩得少的更前；再是有期限的；别的照新旧', () => {
  const marks = { ...newMarks(NOW), since: ago(100) }, row = (id, choice, more = busy(1)) => withChoice(listOf(session(id, more))[0], { choice }, marks), asks = (id, hours, by) => listOf(session(id, { waiting: [{ what: '选', since: ago(hours), ...(by ? { by } : {}) }] }))[0];
  const rows = [asks('new', 0.01), asks('due', 9, '2026-12-25'), row('missed', choiceOf(20, 5)), row('late', choiceOf(2)), row('soon', choiceOf(8)), row('open', choiceOf(1, undefined, { until: undefined })), asks('old', 5)];
  assert.deepEqual(ids(rows, { marks, now: NOW }), [['waiting', 'soon', 'late', 'due', 'new', 'open', 'missed', 'old']]);
  assert.deepEqual([first(rows, marks).id, top(rows, { marks, now: NOW }), ids(rows, { marks, now: NOW, find: '时段停' })], ['soon', '7 个在等你，1 个在干活', [['waiting', 'soon', 'late', 'open', 'missed']]]);
});
test('要不要去看它是不是在等人选：在干活、记录停住十秒以上的，节点说在等人的，上次看到在等的；记录没再动、打不开的、三天前的不看', () => {
  const at = (more, saw) => worthAsk(listOf(session('s', more))[0], saw, NOW), old = NOW - 20_000;
  assert.deepEqual([at({ state: 'working', at: old }), at({ state: 'working', at: NOW - 9_000 }), at({ state: 'working', at: old }, { upTo: old }), at({ state: 'working', at: old, can: [] }), at({ at: old }), at({ at: old, waiting: [{ what: '选' }] }), at({ state: 'working', at: ago(61) })], [true, false, false, false, false, true, false]);
  const open = { upTo: old, choice: choiceOf(3) };
  assert.deepEqual([at({ at: NOW }, open), at({ state: 'working', at: NOW }, open), at({ state: 'working', at: old }, open), at({ state: 'working', at: NOW }, { upTo: old, choice: choiceOf(20, 10) }), at({ state: 'working', at: NOW }, { upTo: old, choice: null })], [true, true, false, false, false]);
});
test('要不要往前翻、看有没有让人选过没人答：他看过以后又动过的才翻', () => {
  const marks = withSeen({ ...newMarks(NOW), since: ago(48) }, { 'peer_a s': ago(3) }), at = (more, id = 's') => worthScan(listOf(session(id, more))[0], marks, NOW);
  assert.deepEqual([at({ at: ago(2) }), at({ state: 'working', at: NOW }), at({ at: ago(3) }), at({ at: ago(2), can: [] }), at({ at: ago(61) }, 'x'), at({ at: ago(40) }, 'x'), at({ at: ago(50) }, 'x')], [true, true, false, false, false, true, false]);
});
test('题目和选项怎么写：推荐的那一样不把「推荐」写进名字；选了的写成一句，几题一题一行；没选的不写', () => {
  assert.deepEqual([nameOf(WHEN.options[0]), nameOf({ label: 'Tonight (Recommended)' }), nameOf({ label: '推荐的那台' }), nameOf({ label: '（推荐）' })], [{ name: '今晚 20:00', best: true }, { name: 'Tonight', best: true }, { name: '推荐的那台', best: false }, { name: '（推荐）', best: true }]);
  const both = [WHEN, SETS], one = '你问的「停机窗口」，我选：今晚 20:00';
  assert.deepEqual([chosenText(both, []), chosenText(both, [['今晚 20:00（推荐）']]), chosenText(both, [['今晚 20:00（推荐）'], ['两套']]), chosenText(both, [[], ['一套', '两套']]), chosenText([{ ...SETS, question: '问'.repeat(40) }], [['一套']])],
    ['', one, '你问我的，我选：\n停机窗口：今晚 20:00\n先领几套轴承？：两套', '你问的「先领几套轴承？」，我选：一套、两套', `你问的「${'问'.repeat(30)}…」，我选：一套`]);
  assert.deepEqual([choiceText(choiceOf(1)), choiceText(choiceOf(1, undefined, { questions: [] })), choiceText({ questions: [], what: '' })], ['三号泵哪个时段停？', '问停机窗口', '它在问你一件事，题目在这里读不出来']);
  assert.deepEqual([leftText(NOW + 5 * MIN, NOW), leftText(NOW + 5 * MIN - 1, NOW), leftText(NOW + 59_000, NOW), leftText(NOW, NOW)], ['还剩 5 分钟', '还剩 4 分钟', '还剩不到 1 分钟', '时间到了']);
});
test('点选项放进输入框：换着点，那一句跟着换；前后写了字的，只换那一句，别的不动；取消了就拿掉', () => {
  const a = '你问的「停机窗口」，我选：今晚 20:00', b = '你问的「停机窗口」，我选：明早 6:00';
  assert.deepEqual([swapPhrase('', '', a), swapPhrase(a, a, b), swapPhrase(a, a, ''), swapPhrase(`先说一句\n${a}\n备件带齐`, a, b), swapPhrase(`${a}，不要拖`, a, b), swapPhrase('先别动，等我看完', '', a, ['先别动，等我看完']), swapPhrase('先说一句', '', a), swapPhrase('他自己改过的话', a, b)],
    [a, b, '', `先说一句\n${b}\n备件带齐`, `${b}，不要拖`, a, `先说一句\n${a}`, `他自己改过的话\n${b}`]);
});

test('全景上一个会话一行：在等什么就写什么，没答完的、没人答的把状态合成一句，说完了的写它最后说的；点过去办什么写在按钮上', () => {
  const [r] = listOf(session('a', { said: { text: '## 对完了\n\n差 **两件**。', at: ago(1) } })), at = (more) => [homeLine({ ...r, ...more }), homeGo({ ...r, ...more })];
  const pickOne = { seq: 1, at: NOW, what: '问停机窗口', questions: [{ question: '几点停？', options: [{ label: '20:00' }, { label: '22:00' }] }] };
  assert.deepEqual(at({}), ['对完了 差 两件。', '去看']);
  assert.deepEqual(at({ choice: { ...pickOne, until: NOW + 60_000 } }), ['几点停？', '去选']);
  assert.deepEqual(at({ choice: { ...pickOne, over: NOW } }), ['没人答，它已经自己往下做了：几点停？', '去选']);
  assert.deepEqual(at({ waiting: [{ what: '班次怎么排？' }] }), ['班次怎么排？', '去回话']);
  assert.deepEqual(at({ held: [{ id: 'd', session: 'a', by: '排班助理', at: NOW }] }), ['排班助理替你拟了一句，等你发', '去发']);
  assert.deepEqual(at({ held: [{ id: 'd', session: 'a', by: '排班助理', at: NOW, todo: { title: '去量一下' } }] }), ['去量一下', '去回话']);
  assert.deepEqual(at({ left: { ask: '领了几套？', at: ago(2) } }), ['没答完就停了，问的是：领了几套？', '去回话']);
  assert.deepEqual(at({ asks: { ask: '要不要先拿掉？', at: ago(2) } }), ['要不要先拿掉？', '去回话']);
  assert.deepEqual(at({ said: undefined }), ['', '去看']);
  for (const more of [{ waiting: [{ what: '选哪家？' }] }, { choice: pickOne }, { asks: { ask: '行吗？', at: ago(2) } }]) assert.equal(homeGo({ ...r, ...more, can: ['read'] }), '去看', '在这里回不了话的，只能去看');
});

test('没叫醒、话没送到：照那台说的为什么写，没说的多半也是内存不够；内存那一关没过的，都写明先别从 DSH 打开；要停的，它本来就没在跑', () => {
  const say = (why, action = 'queue') => notWoken(action === 'stop' ? { action } : { action, text: '看一下' }, { ok: false, code: 'not-live', error: 'synthetic', ...(why === undefined ? {} : { why }) });
  assert.deepEqual(say('memory'), { ok: false, unavailable: false, asleep: true, text: '这台内存不够，暂时叫不醒它。你这句还留在输入框，过一会儿再发。先别去 DSH 打开它，会把整台拖停。' });
  for (const why of [undefined, 'else']) assert.deepEqual(say(why), { ok: false, unavailable: false, asleep: true, text: '暂时叫不醒它，多半是这台内存不够。你这句还留在输入框，过一会儿再发。先别去 DSH 打开它，会把整台拖停。' });
  assert.deepEqual([say('excluded').asleep, say('excluded').text], [true, '那台设定了不叫醒它，只能在那台的 DSH 里打开。那样打开不看内存，装不下会把整台拖停，先看看那台还剩多少内存。你这句还留在输入框。']);
  for (const [why, word] of [['loading', '过半分钟再发'], ['reset', '重置还没收尾'], ['failed', 'a2a/plugin.log']]) assert.deepEqual([say(why).asleep, say(why).text.includes(word), say(why).text.includes('拖停')], [undefined, true, false], why);
  for (const why of ['memory', undefined, 'excluded', 'loading', 'reset', 'failed']) assert.match(say(why).text, /你这句还留在输入框/);
  assert.deepEqual(say('memory', 'stop'), { ok: false, unavailable: false, text: '它没在跑，没有要停的。' });
  for (const body of [null, {}, { code: 'busy', why: 'memory' }]) assert.equal(notWoken({ action: 'queue', text: '看一下' }, body), null);
  // 在单子上点了回答、没送进去的：字不在输入框里，写明事情还在单子上
  const onList = (why, of = 'list') => notWoken({ action: 'steer' }, { ok: false, code: 'not-live', error: 'synthetic', why }, of).text;
  assert.equal(onList('memory'), '这台内存不够，暂时叫不醒它。这件事还在单子上，过一会儿再点。先别去 DSH 打开它，会把整台拖停。');
  for (const why of ['memory', undefined, 'excluded', 'loading', 'reset', 'failed']) assert.deepEqual([onList(why).includes('这件事还在单子上'), onList(why).includes('输入框'), onList(why).includes('再发')], [true, false, false], String(why));
  // 点的是停目标、恢复目标：没有哪一句话留在输入框里，写明目标没动
  assert.equal(onList('memory', 'goal'), '这台内存不够，暂时叫不醒它。目标没动，过一会儿再试。先别去 DSH 打开它，会把整台拖停。');
  for (const why of ['memory', undefined, 'excluded', 'loading', 'reset', 'failed']) assert.deepEqual([onList(why, 'goal').includes('目标没动'), /输入框|单子|再发|再点/.test(onList(why, 'goal'))], [true, false], String(why));
});

test('没叫醒的记到它再动为止：和看到哪儿记在一处，存一遍读回来还在；它在干活、记录又动过，就不再先问', () => {
  const [r, other] = listOf(session('a', { at: NOW - 60_000 }), session('b', { at: NOW - 60_000 })), fresh = newMarks(NOW);
  const marks = parseMarks(marksText('我', withSeen(fresh, noteAsleep(r.key, NOW + 1))), '我');
  assert.deepEqual([stillAsleep(r, fresh), stillAsleep(r, marks), stillAsleep(other, marks)], [false, true, false]);
  assert.deepEqual([stillAsleep({ ...r, state: 'working' }, marks), stillAsleep({ ...r, at: NOW + 5_000 }, marks), stillAsleep({ ...r, at: undefined }, marks)], [false, false, true]);
  assert.equal(unread({ ...r, said: { text: '好了。', at: NOW + 1 } }, marks, NOW + 2), true, '只记没叫醒，不当成看过了');
  const both = withSeen(marks, noteAsleep(other.key, NOW + 1)), awake = noteAwake(both, r.key);
  assert.deepEqual([stillAsleep(r, awake), stillAsleep(other, awake)], [false, true], '后来又有一句送到了的，撤掉这一个');
  assert.equal(noteAwake(awake, r.key), awake, '没记过的原样还回去，不用再存一遍');
});

console.log('七、状态的颜色');
test('一种状态一种颜色：等你的、在干活的、停了断了的、说完了没看的各一种，别的不上色；签上几个字，原因写在签后面', () => {
  const l = { marks: { ...newMarks(NOW), since: ago(100) }, now: NOW }, of = (more, tail) => { const r = withTail(listOf(session('s', more))[0], tail, l.marks, NOW); return [badgeOf(r, l), beside(r, NOW)]; };
  const wait = { text: '停着等你', tone: 'waiting', state: 'waiting' }, busy = { text: '在干活', tone: 'working', state: 'working' }, stop = { text: '停了', tone: 'broken', state: 'stopped' }, none = (text, state = 'idle') => ({ text, tone: 'plain', state });
  assert.deepEqual([of({ state: 'stopped', why: 'dialog', at: NOW }), of({ state: 'stopped', why: 'dialog', waiting: [{ what: '选哪个' }] })], [[wait, ''], [wait, '']], '签上写了停着等你，后面不再写它在等你答');
  assert.deepEqual([of({ waiting: [{ what: '选哪个' }] }), of({ state: 'working', at: NOW, waiting: [{ what: '选哪个' }] })], [[none('空着'), ''], [busy, '']], '颜色跟着它自己的状态，不因为有事等他就变橙');
  assert.deepEqual([of({ state: 'working', at: NOW - 60_000 }), of({ state: 'working', at: NOW - 12 * 60_000 })], [[busy, ''], [{ ...busy, quiet: true }, '12 分钟没有新记录']], '很久没动静的认得出来');
  assert.deepEqual([of({ state: 'stopped', why: 'limit' }), of(broke('SERVER')), of({ state: 'stopped' }), of({ goal: goal('disarmed') }), of({ state: 'lost' })],
    [[stop, '额度用完'], [stop, '模型断了'], [stop, ''], [stop, '目标停着 3/9 轮'], [{ text: '断了', tone: 'broken', state: 'lost' }, '']]);
  assert.deepEqual([of({ ...said(1) }), ...['same', 'relay', 'ack'].map((calm) => of({ ...said(1) }, { said: { text: '没有变化。', at: ago(1) }, calm, at: ago(1) })), of({ at: ago(101) }), of({ at: ago(5) }), of({ state: 'paused' })],
    [[{ text: '还没看', tone: 'unread', state: 'unread' }, ''], [none('没有变化', 'routine'), ''], [none('智能体之间', 'routine'), ''], [none('应了一声', 'routine'), ''], [none('空着', 'old'), ''], [none('空着'), ''], [none('paused', 'other'), '']]);
  assert.deepEqual(['pinned', 'waiting', 'unread', 'routine', 'stopped', 'lost', 'working', 'other', 'idle', 'old'].map(toneOf), ['plain', 'waiting', 'unread', 'plain', 'broken', 'broken', 'working', 'plain', 'plain', 'plain']);
});
test('点过「不用管了」的弹窗算停了，这时写明它停在哪：签上看不出来', () => {
  const marks = withSeen(newMarks(NOW), letGo('peer_a s', NOW)), r = withTail(listOf(session('s', { state: 'stopped', why: 'dialog', at: ago(1) }))[0], undefined, marks, NOW);
  assert.deepEqual([badgeOf(r, { marks, now: NOW }).text, beside(r, NOW)], ['停了', '在等你答']);
});

console.log('八、断线自己接回的，别的电脑上开着的窗口');
const clock = (h, m, day = 24) => new Date(2026, 11, day, h, m).getTime(), NOON = clock(12, 0);
const at12 = (g, more = {}) => { const [r] = listOf(session('s', { goal: g, at: NOON - HOUR, ...more })), l = { marks: { ...SEEN, since: NOON }, now: NOON }; return [partOf(r, l), badgeOf(r, l).text, beside(r, NOON)]; };
const taken = (pickup, why = 'disarmed') => ({ ...goal(why), pickup: { times: 0, ...pickup } });
test('目标断了、那台到点自己接的：不算停了，写明几点接、第几次，明天才接的带上日子；因为那台重启停下的另写', () => {
  assert.deepEqual(at12(taken({ next: clock(12, 5) })), ['idle', '等着接回', '模型断线，12:05 自动接回（第 1 次） · 3/9 轮']);
  assert.deepEqual(at12(taken({ times: 2, at: clock(11, 50), next: clock(0, 10, 25) }), { state: 'stopped', why: 'error', failed: 'RATE_LIMIT' }), ['idle', '等着接回', '模型限流，12月25日 00:10 自动接回（第 3 次） · 3/9 轮'], '怎么断的照上一轮写，不写两遍');
  assert.deepEqual(at12(taken({ next: clock(12, 5), why: 'restart' }), { state: 'stopped', why: 'error', failed: 'interrupted' }), ['idle', '等着接回', '那台重启过，12:05 自动接着做 · 3/9 轮']);
  assert.deepEqual([toneOf(at12(taken({ next: clock(12, 5) }))[0]), at12(taken({ next: clock(12, 5) }), { said: { text: '算完五套。', at: NOON + 1 } })], ['plain', ['unread', '还没看', '模型断线，12:05 自动接回（第 1 次） · 3/9 轮']], '说完了没看的照旧在「还没看」');
});
test('不再自己接的，算停了、等他处理，写明为什么；接回来了的只留一句；没说几时接的照旧写停着', () => {
  assert.deepEqual(at12(taken({ times: 3, at: clock(11, 50), over: true }), { state: 'stopped', why: 'error', failed: 'SERVER' }), ['stopped', '停了', '模型断了，自动接了 3 次没成，等你处理 · 3/9 轮']);
  assert.deepEqual(at12(taken({ times: 10, next: clock(12, 5), over: true })), ['stopped', '停了', '模型断线，自动接了 10 次没成，等你处理 · 3/9 轮'], '说了不再接，就不算在等着接');
  assert.deepEqual([at12(taken({ why: 'restart-old' })), at12(taken({ why: 'restart-twice', over: true }))], [['stopped', '停了', '那台停了太久，没有自动接，等你处理 · 3/9 轮'], ['stopped', '停了', '那台连着重启，没有自动接，等你处理 · 3/9 轮']]);
  assert.deepEqual(at12({ ...goal(), pickup: { times: 1, at: clock(11, 50) } }, { state: 'working', at: NOON }), ['working', '在干活', '目标在转 3/9 轮 · 模型断过，11:50 已自动接回']);
  assert.deepEqual([at12(taken({})), at12({ ...goal(), pickup: { times: 0 } }, { state: 'working', at: NOON })], [['stopped', '停了', '目标停着 3/9 轮'], ['working', '在干活', '目标在转 3/9 轮']]);
});
test('还在转、自己歇一会儿的目标：不写在转，也不写断过，写明几点再看；一直停在同一句报错上的，写明是工具出错；在干活的、说完了没看的，签上照旧', () => {
  const rests = (pickup) => ({ ...goal(), pickup: { times: 0, at: clock(11, 45), next: clock(12, 30), ...pickup } });
  assert.deepEqual([at12(rests({ why: 'rest' })), at12(rests({ why: 'same-error', next: clock(0, 10, 25) }))], [['idle', '歇着', '目标歇着，12:30 再看 · 3/9 轮'], ['idle', '歇着', '同一个工具连着出错，目标歇着，12月25日 00:10 再试 · 3/9 轮']]);
  assert.equal(toneOf('idle'), 'plain');
  assert.deepEqual([at12(rests({ why: 'rest' }), { state: 'working', at: NOON }), at12(rests({ why: 'rest' }), { said: { text: '眼下没有要做的。', at: NOON + 1 } })], [['working', '在干活', '目标歇着，12:30 再看 · 3/9 轮'], ['unread', '还没看', '目标歇着，12:30 再看 · 3/9 轮']]);
  assert.deepEqual([at12(rests({ why: 'rest', next: undefined })), at12(rests({ why: 'rest', times: 2, next: undefined })), at12(rests({ why: 'same-mark', next: undefined }))], Array(3).fill(['idle', '空着', '目标在转 3/9 轮']), '没说几时再看的，不写歇着，也不写断过');
  assert.deepEqual([at12(rests({ why: 'constructor' })), at12(rests({ why: undefined })), at12({ ...rests({ why: 'rest' }), state: 'stopped', why: 'paused' })], [...Array(2).fill(['idle', '歇着', '目标歇着，12:30 再看 · 3/9 轮']), ['idle', '等着接回', '模型断线，12:30 自动接回（第 1 次） · 3/9 轮']], 'active 且带 next 的不认识原因按歇着算，stopped 照旧');
});
test('0.8.44 目标歇着：same-mark 与编出来的原因都写「歇着」不写「在转」「模型断过」，真的模型断过仍照旧', () => {
  const rests = (pickup) => ({ ...goal(), pickup: { times: 0, at: clock(11, 45), next: clock(12, 30), ...pickup } });
  const sameMark = at12(rests({ why: 'same-mark' }));
  assert.deepEqual(sameMark, ['idle', '歇着', '连着几轮停在同一处，目标歇着，12:30 再看 · 3/9 轮']);
  assert.equal(sameMark.join(' ').includes('在转'), false);
  assert.equal(sameMark.join(' ').includes('模型断过'), false);
  const madeUp = at12(rests({ why: 'future-nap-reason' }));
  assert.deepEqual(madeUp, ['idle', '歇着', '目标歇着，12:30 再看 · 3/9 轮']);
  assert.equal(madeUp.join(' ').includes('在转'), false);
  assert.equal(madeUp.join(' ').includes('模型断过'), false);
  // 真的模型断过并已自动接回：state 为 active 且没有 next；真的模型断线等着接回：state 为 stopped 且带 next
  assert.deepEqual(at12({ ...goal(), pickup: { times: 1, at: clock(11, 50) } }), ['idle', '空着', '目标在转 3/9 轮 · 模型断过，11:50 已自动接回']);
  assert.deepEqual(at12({ ...goal(), pickup: { times: 1, at: clock(11, 50) } }, { state: 'working', at: NOON }), ['working', '在干活', '目标在转 3/9 轮 · 模型断过，11:50 已自动接回']);
  assert.deepEqual(at12(taken({ next: clock(12, 5) })), ['idle', '等着接回', '模型断线，12:05 自动接回（第 1 次） · 3/9 轮']);
});
const PICK = '第 1 题：几点停？ 选项：1. 20:00：夜班之前；2. 22:00：夜班之后。去它在 Mac 上的窗口里点。';
const farRow = (more = {}, id = 'claude-code:1') => allRows([{ node: node('peer_a'), asked: NOW, sessions: [session(id, { harness: 'claude-code', can: ['read', 'say'], at: NOW - 60_000, machine: { id: 'm1', name: '机器一', seen_at: NOW - 20_000 }, ...more })] }])[0];
const onList = (r) => withTail(r, undefined, SEEN, NOW);
test('别的电脑上开着的窗口，能说话的在这里就回得了；停在它自己窗口一道题上的，打字进不去，写明去那边点', () => {
  const at = (more) => { const r = onList(farRow(more)); return [elsewhere(r), homeGo(r)]; };
  assert.deepEqual([at({}), at({ waiting: [{ what: '选哪家？' }] }), at({ waiting: [{ what: PICK }] }), at({ state: 'stopped', why: 'dialog' }), at({ waiting: [{ what: '选哪家？' }], can: ['read'] })], [[false, '去看'], [false, '去回话'], [true, '去看'], [true, '去看'], [true, '去看']]);
  const [dsh] = listOf(session('s', { waiting: [{ what: PICK }] }));
  assert.deepEqual([elsewhere(dsh), homeGo(dsh)], [false, '去回话'], 'DSH 自己的会话，不管问的是什么都在这里回');
  const rows = [onList(farRow({ state: 'stopped', why: 'dialog', at: NOW }, 'claude-code:1')), onList(farRow({ waiting: [{ what: '选哪家？', since: ago(3) }] }, 'claude-code:2'))];
  assert.deepEqual([first(rows, SEEN)?.id, first(rows.slice(0, 1), SEEN)?.id], ['claude-code:2', 'claude-code:1'], '先替他开在这里回得了的');
});
/** 窗口里挂着一个让不让做的框，那台说了是几时弹出来的；默认是它后台的帮手弹的，它自己还在干活 */
const BOXED = { state: 'working', at: NOW - 8 * MIN, dialog_since: NOW - 12 * MIN, can: ['read', 'say', 'steer', 'queue'], cannot: { stop: 'dialog' } }, STANDS = { ...BOXED, state: 'stopped', why: 'dialog' };
test('窗口里的框挂满十分钟没人点：它自己还在干活也算「等你」，签照写在干活，后面写挂了多久；停在那上面的写停着等你。清单上写办了会怎样，单独摆出来的写是什么事', () => {
  const l = { marks: newMarks(NOW), now: NOW }, onto = (more) => withTail(farRow(more), undefined, l.marks, NOW), says = (r) => [partOf(r, l), sign(r, l), askLine(r), homeLine(r), homeGo(r), needsOf(r, NOW).map((n) => [n.key, n.at, n.stops])], since = BOXED.dialog_since;
  assert.deepEqual(says(onto(BOXED)), ['waiting', '在干活｜1 件等你定｜有个框等你点，已经 12 分钟', CLICK_IT, AT_DIALOG, '去看', [[`dialog ${since}`, since, false]]]);
  assert.deepEqual([badgeOf(onto(BOXED), l), badgeOf(onto({ ...BOXED, dialog_since: undefined }), l).quiet], [{ text: '在干活', tone: 'working', state: 'working' }, true], '八分钟没有新记录是在等那个框，不另写；没有框的照旧写');
  assert.deepEqual(says(onto(STANDS)), ['waiting', '停着等你｜有个框等你点，已经 12 分钟', CLICK_IT, AT_DIALOG, '去看', [[`dialog ${since}`, since, true]]]);
  assert.deepEqual(says(onto({ ...STANDS, dialog_since: undefined })), ['waiting', '停着等你', AT_DIALOG, AT_DIALOG, '去看', [['dialog ', NOW - 8 * MIN, true]]], '头十分钟那台不说几时弹的：照记录停下的时刻');
  assert.deepEqual(says(onto({ ...STANDS, why: 'limit' })), ['waiting', '停了｜1 件等你定｜额度用完 · 有个框等你点，已经 12 分钟', CLICK_IT, AT_DIALOG, '去看', [[`dialog ${since}`, since, false]]], '额度用完停下的，它后台的帮手又弹着一个：点了框它也接不下去，两样都写');
  assert.deepEqual(says(onto({ ...BOXED, machine: { id: 'm1', name: '机器一', seen_at: NOW - 8 * MIN } })).slice(0, 3), ['waiting', '断了｜1 件等你定｜这台 8 分钟没报了', AT_DIALOG], '好几分钟没报过的，挂了多久说不准：只写那台没报，清单上照旧写是什么事');
  const two = onto({ ...BOXED, waiting: [{ what: '留不留旧表？', since: ago(3) }] });
  assert.deepEqual([needsOf(two, NOW).map((n) => n.kind), sign(two, l)], [['dialog', 'asked'], '在干活｜2 件等你定｜有个框等你点，已经 12 分钟']);
  const line = lineOf(onto(BOXED), l); assert.deepEqual([line.full, line.words, line.rest, 'full' in lineOf(onto({ state: 'working', at: NOW }), l)], [true, '有个框等你点，已经 12 分钟', '机器一', false]);
});
test('窗口里的框，点过「不用管了」的收起来，它又动过也不再提；再弹一个才提。签后面照写挂了多久', () => {
  const marks = newMarks(NOW), onto = (more, m = marks) => withTail(farRow({ ...BOXED, ...more }), undefined, m, NOW), gone = withSeen(marks, letAllGo(onto(), NOW)), l = { marks: gone, now: NOW };
  for (const r of [onto({}, gone), onto({ at: NOW }, gone)]) assert.deepEqual([partOf(r, l), needsOf(r, NOW).length, sign(r, l)], ['working', 0, '在干活｜有个框等你点，已经 12 分钟']);
  assert.equal(sign(onto({ ...STANDS }, gone), l), '停了｜有个框等你点，已经 12 分钟', '停在框上只说一遍');
  assert.deepEqual([needsOf(onto({ dialog_since: NOW - 11 * MIN }, gone), NOW).length, needsOf(onto({ dialog_since: undefined }, gone), NOW).length], [1, 0]);
  assert.equal(needsOf(onto(STANDS, withSeen(marks, noteStopped(farRow().key, NOW - 9 * MIN))), NOW).length, 0, '按过停以前弹的，也不再提');
});
test('窗口里弹着框，照样说得了话：不用去别处回，全景上能直接回它问的别的事；停在那上面的先不给，框只能去那边点。弹着题的、打不进字的照旧', () => {
  const at = (more, voice = true) => { const r = onList(farRow(more)); return [boxed(r), elsewhere(r), canReply(r, SEEN, voice), homeGo(r)]; };
  assert.deepEqual([at(BOXED), at(BOXED, false), at(STANDS)], [[true, false, true, '去看'], [true, false, false, '去看'], [true, false, false, '去看']]);
  assert.deepEqual([at({ ...STANDS, can: ['read'], cannot: { stop: 'dialog' }, mute: 'dialog' }), at({ ...BOXED, can: ['read'], cannot: undefined, mute: 'off' }), at({ ...STANDS, cannot: { stop: 'no-entry' } })], Array(3).fill([false, true, false, '去看']));
  assert.deepEqual([onList(farRow(STANDS)), onList(farRow(BOXED))].map((r) => [standingOf(r).running, standingOf(r).stopped, standingOf(r).rests]), [[false, false, false], [true, false, false]], '停在框上的不算停下、也不算歇着');
  const old = { ...BOXED, machine: { id: 'm-1', name: '机器一', seen_at: NOW - 6 * MIN } }, stood = [BOXED, STANDS, old, { state: 'working', at: NOW }, { state: 'idle' }, { state: 'stopped', why: 'limit' }].map((more) => onList(farRow(more)));
  assert.deepEqual(stood.map((r) => [picks(r), standingOf(r).picks]), [[true, undefined], [true, true], [true, true], [true, undefined], [false, undefined], [false, undefined]], '给他挑先后的，没算在干活也照他挑的送');
});
test('空着的窗口，说的话直接打进去，不当排着的送；在干活的、停在框上的照他挑的，从网页上开的、别家的、插不了话的、DSH 的照旧', () => {
  const at = (more, id) => standingOf(onList(farRow({ state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop'], ...more }, id))).straight;
  assert.deepEqual([at(), at({ state: 'stopped', why: 'interrupted' }), at({ harness: 'antigravity' }, 'antigravity:1')], [true, true, true]);
  assert.deepEqual([at({ state: 'working', at: NOW }), at(BOXED), at(STANDS), at({ asks_first: false }), at({ harness: 'codex' }, 'codex:1'), at({ harness: 'pi-web' }, 'pi-web:1'), at({ can: ['read', 'say', 'queue'] }), at({ harness: 'dsh' }, 'dsh:1')], Array(8).fill(undefined));
});
test('排着的话由市场替他送的，只有空着、那台又撤得回的窗口：在干活的、停在框上的、额度用完的、关了的、撤不回的，那台自己等；别家的不归它送', () => {
  const at = (more, id) => { const s = standingOf(onList(farRow({ state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'recall'], ...more }, id))); return [s.typed, s.sends]; };
  assert.deepEqual([at(), at({ state: 'stopped', why: 'error' }), at({ harness: 'antigravity' }, 'antigravity:1')], Array(3).fill([true, true]));
  assert.deepEqual([at({ state: 'working', at: NOW }), at(STANDS), at({ state: 'stopped', why: 'limit' }), at({ state: 'stopped', why: 'interrupted' }), at({ can: ['read', 'say', 'steer', 'queue'] })], Array(5).fill([true, undefined]));
  assert.deepEqual([at({ asks_first: false }), at({ harness: 'codex' }, 'codex:1'), at({ harness: 'pi-web' }, 'pi-web:1'), at({ harness: 'dsh' }, 'dsh:1')], Array(4).fill([undefined, undefined]));
  // 清单上那一行：空着的不写「排着」
  const line = (more) => besideOf(onList(farRow({ state: 'idle', queued: 2, can: ['read', 'say', 'steer', 'queue', 'recall'], ...more })), { now: NOW }).rest.split(' · ').at(-1);
  assert.deepEqual([line(), line({ state: 'working', at: NOW }), line({ queued: 0 }).includes('句')], ['还有 2 句没进去', '排着 2 句', false]);
});
test('没自动送的那一句写为什么；他点了「还要」没当场进去的，写接下来怎样；进去了的、那一句自己写着的，不再写一遍', () => {
  assert.deepEqual(['old', 'browser', 'stopped', 'recalled', 'images', '新的一种'].map(keptText), ['隔太久没送，还要不要', '不是从这个浏览器说的，没自动送', '你停过那一轮，没自动送', '你点过撤回，没自动送', '带着图，没自动送。撤回来，再点一次发送', '没自动送，还要不要']);
  assert.deepEqual(['in', 'twice', 'unsure'].map((put) => putText({ put })), [undefined, undefined, undefined]);
  assert.deepEqual([putText({ put: 'back', why: 'draft' }), putText({ put: 'kept', why: 'refused' }), putText({ put: 'kept', why: 'lost' }), putText({ put: 'kept' })], Array(4).fill(undefined), '那一句自己写着');
  assert.deepEqual([putText({ put: 'back' }), putText({ put: 'kept', why: 'working' }), putText({ put: 'gone' }), putText({ put: 'kept', why: 'silent' })], ['它又忙起来了，这一轮完了就送进去。', '它又忙起来了，这一轮完了就送进去。', '那台已经没有这一句了，到会话里看一眼。', '那台这会儿没应答，过一会儿再送。']);
  for (const why of ['busy', 'behind', 'dialog', 'exited', 'limit', 'mute', 'no-recall', 'words']) assert.match(putText({ put: 'kept', why }), /。$/, why);
});
test('窗口刚读到它又动了：它自己停在上面的那个框收起；它帮手弹的、它一直在干活的，等那台再报。先打开哪个：在这里回得了的在前，只有框的垫底', () => {
  const live = (more) => ({ key: farRow().key, state: 'working', heard: NOW, at: NOW - 1_000, ...more }), after = (more, l) => { const r = onList(withLive(farRow(more), l)); return [r.dialog_since, needsOf(r, NOW).length, partOf(r, look)]; }, since = BOXED.dialog_since;
  assert.deepEqual([after(STANDS, live()), after(BOXED, live()), after(STANDS, live({ state: 'stopped', why: 'dialog' }))], [[undefined, 0, 'working'], [since, 1, 'waiting'], [since, 1, 'waiting']]);
  const rows = [onList(farRow({ ...BOXED, at: NOW }, 'claude-code:1')), onList(farRow({ ...BOXED, waiting: [{ what: '留不留旧表？', since: ago(3) }] }, 'claude-code:2'))];
  assert.deepEqual([first(rows, SEEN)?.id, first(rows.slice(0, 1), SEEN)?.id], ['claude-code:2', 'claude-code:1']);
});
test('它在忙的时候说一句，几时读得到：两种都行的给他挑，只有一种的写明是哪种；没说的（旧版）不猜', () => {
  const can = (...more) => readsWhen(farRow({ can: ['read', 'say', ...more] }));
  assert.deepEqual([can('steer', 'queue', 'stop'), can('queue', 'steer'), can('steer', 'stop'), can('queue'), can(), can('stop')], ['both', 'both', 'step', 'turn', undefined, undefined]);
  assert.deepEqual(['codex:1', 'pi-web:1', 'antigravity:1'].map((id) => readsWhen(farRow({ harness: id.split(':')[0], can: ['read', 'say', 'queue'] }, id))), ['turn', 'turn', 'turn'], '哪一家都照行上写的');
  assert.equal(readsWhen(listOf(session('session-1', { can: ['read', 'say', 'stop'] }))[0]), 'both', '节点自己的会话两种都行，行上不写');
});
test('停不了的写明为什么、去哪停；没说的、说了别的都不写。手上有一轮才说得上停：在干活，或者停在要他批的一步上', () => {
  const told = ['no-entry', 'no-server', 'older'].map((why) => noStopText(why));
  assert.deepEqual(told, ['要停下它，去它的窗口里按 Esc：这个程序没留从外面停的入口。', '要停下它，去它自己的窗口里停：桌面版和管理员终端里的 Codex，从外面停不了，也插不了话；在普通终端里开的可以。', '要停下它，去它自己的窗口里停：那台电脑上的程序还是旧的，换成新的才能从这里停、插话。']);
  for (const why of [undefined, '', 'off', 'window', 'access', 'exited', 'dialog', 'lost', 'ambiguous', 'new-one', 'constructor', '__proto__', 'toString']) assert.equal(noStopText(why), undefined, String(why));
  const round = (more) => inRound(farRow(more)), permit = { key: 'p1', tool: 'Bash', at: ago(3) };
  assert.deepEqual([round({ state: 'working' }), round({ state: 'stopped', permits: [permit] }), round({ state: 'idle' }), round({ state: 'stopped', permits: [] }), round({})], [true, true, false, false, false]);
});
test('只能看的，写明为什么：那台没打开、窗口不对、没开着、「终端」不收字、那台不认他从这里说的话；没说为什么的照旧', () => {
  const at = (mute, heard = true) => muteText(farRow({ can: ['read'], ...(mute ? { mute } : {}) }), heard);
  assert.deepEqual(['exited', 'off'].map((mute) => muteText(farRow({ can: ['read'], mute }), true, true)), ['它没开着。要接着说，点「接着用」，或者到「机器一」上重新打开。', at('off')], '那台列着它、从这里就能接着用的');
  assert.deepEqual([at('off'), at('window'), at('exited'), at(undefined, false), at(), at('new-one')], ['那台电脑上还没打开「替你打字」，在这里只能看。要说话，去它自己的窗口里说。', '它不在能代打的窗口里（Mac 上只认「终端」和 tmux），在这里只能看。要说话，去它自己的窗口里说。', '它没开着。要接着说，到「机器一」上重新打开。',
    '那台现在不认你从这里说的话，在这里只能看。要说话，去它自己的窗口里说。', '这个会话在这里只能看。要说话，去它自己的窗口里说。', '这个会话在这里只能看。要说话，去它自己的窗口里说。']);
  assert.equal(at('access'), '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，在这里只能看。点过以后一两分钟，这里就又能说了。要说话，去它自己的窗口里说。');
  // 弹着一道题、一个框的：题和要批的上面就能答，先答；这里答不了的，写去哪答
  assert.equal(at('dialog'), '它的窗口里弹着一道题，或者一个要你点的框，在这里只能看。去它自己的窗口里答了以后，这里就能接着说。');
  const above = '先答上面那一件。答了以后，这里就能接着说。', asks = (more) => muteText(farRow({ can: ['read'], mute: 'dialog', state: 'stopped', why: 'dialog', ...more }), true);
  assert.deepEqual([asks({ waiting: [{ what: '选哪家？', since: ago(3), key: 'k1', questions: [{ id: 'a', question: '选哪家？', options: [{ label: '近的' }, { label: '远的' }] }] }] }), asks({ permits: [{ key: 'p1', tool: 'Bash', at: ago(3) }] })], [above, above]);
  for (const more of [{ waiting: [{ what: '选哪家？\n1. 近的\n2. 远的', since: ago(3) }] }, { held: [{ id: 1, by: '合成备料席', at: ago(3), todo: { title: '领两套轴承' } }] }]) assert.equal(asks(more), at('dialog'), '上面写着、可是在这里答不了的，或者说的是另一件');
  const other = (harness, mute, heard = true) => muteText(farRow({ harness, can: ['read'], ...(mute ? { mute } : {}) }), heard);
  assert.deepEqual([other('codex'), other('pi-web'), other('codex', 'off'), other('pi-web', undefined, false), other('codex', 'exited')], ['Codex 的会话在这里只能看。要说话，去 机器一 的 Codex 里说。', 'Pi Web 的会话在这里只能看。要说话，去 机器一 的 Pi Web 里说。',
    '那台电脑上还没打开「替你打字」，在这里只能看。要说话，去 机器一 的 Codex 里说。', '那台现在不认你从这里说的话，在这里只能看。要说话，去 机器一 的 Pi Web 里说。', '它没开着。要接着说，到「机器一」上重新打开。'], '一个程序管着好些会话的，写去哪台的哪一个里说');
});
test('在全景上回过的一件：它记着的，先不再提，等它自己收起来；它后来又说了话、歇下来还挂着的再提，写明回过、不再给现成的回答；别的几件照旧', () => {
  const hung = { what: '两家报价差 8%，选哪家？建议选近的那家。', since: ago(5) }, other = { what: '旧表留不留？', since: ago(6) }, MIN = 60_000;
  const at = (seen, more = {}) => needsOf(withTail(listOf(session('s', { at: ago(1), waiting: [hung, other], ...more }))[0], undefined, { ...SEEN, seen }, NOW), NOW), show = (all) => all.map((n) => [n.ask, n.replies?.length, n.about]);
  const [one] = at({}), told = noteReplied({ key: 'peer_a s' }, one, [], NOW - 30 * MIN);
  assert.deepEqual(show(at({})), [[hung.what, 1, undefined], [other.what, undefined, undefined]]);
  assert.deepEqual([show(at(told)), show(at(told, { said: { text: '在看。', at: NOW - 40 * MIN } })), show(at(told, { state: 'working', said: { text: '在看。', at: NOW - 10 * MIN } }))], Array(3).fill([[other.what, undefined, undefined]]), '还没说话的、说的是以前的、又在干活的：都还没轮到它收起来');
  const again = at(told, { said: { text: '记下了。', at: NOW - 10 * MIN } });
  assert.deepEqual(show(again), [[hung.what, undefined, `你 ${clockOf(NOW - 30 * MIN, NOW)} 回过它，它还挂着`], [other.what, undefined, undefined]]);
  assert.notEqual(again[0].key, one.key, '单子上收走的是上一次那件，这一次的照样摆得出来');
  assert.deepEqual(show(at(told, { waiting: [{ ...hung, since: ago(0.1) }] })), [[hung.what, 1, undefined]], '同样的话重新挂上来的，是又一次');
  assert.equal(at(told, { waiting: [{ what: '新来的？', since: ago(0.2) }, other, hung] }).length, 2, '前面添了别的，也认得回过的是哪一件');
  assert.deepEqual(show(at(noteReplied({ key: 'peer_a s' }, at({}, { waiting: [hung, { ...other, since: hung.since }] })[0], [], NOW - 30 * MIN), { waiting: [hung, { ...other, since: hung.since }] })), [[other.what, undefined, undefined]], '同一刻记下的两件，只收回过的那件');
  assert.ok(!JSON.stringify(told).includes('报价'), '只留一个短记号，原话不存');
  const far = (seen, more) => withTail(farRow({ at: ago(1), waiting: [hung], said: { text: '都核完了。\n还等你一句：两家选哪家？', at: ago(1) }, ...more }), undefined, { ...SEEN, since: ago(9), seen }, NOW), both = (seen, more) => needsOf(far(seen, more), NOW).map((n) => n.kind);
  const here = noteReplied(far({}), needsOf(far({}), NOW)[0], [], NOW - 30 * MIN);
  assert.deepEqual([both({}), both(here), both(here, { waiting: [] }), both(here, { waiting: [], said: { text: '那四号泵停不停？', at: NOW - 10 * MIN } })], [['asked'], [], [], ['asks']], '它最后那句问的也是这一件：一起算回过了；后来又问的照提');
  const last = { ...listOf(session('s', { ...said(1), at: ago(1) }))[0], asks: { ask: '停不停？', at: ago(1) } };
  assert.deepEqual(noteReplied(last, needsOf(last, NOW)[0], [], NOW), { ...letAsk('peer_a s', ago(1), NOW), 'peer_a s': ago(1) }, '最后问他的那句，和「不用管了」记在一起；那一段也算看过了');
});
/** 清单上歇着的一行，添上它问着他的几件 */
const owing = (more, s = {}) => ({ ...listOf(session('s', { ...said(1), at: ago(1), ...s }))[0], ...more });
const OLD_ONE = { ask: '备件订哪一家？', at: ago(3), seq: 4 }, MORE_OLD = [{ ask: '报告发给谁？', at: ago(9), seq: 2 }, { ask: '图纸换不换？', at: ago(10), seq: 1 }];
test('它以前问过、他还没答的几件，和最后正问着的一起列：新的在前，写明是以前问的，更早的只说还有几件；它又干上活了也列', () => {
  const asks = { ask: ASK, at: ago(1), whole: five }, show = (r) => needsOf(r, NOW).map((n) => [n.ask, n.at, n.past, n.more]);
  assert.deepEqual(show(owing({ asks, owed: [{ ...asks, seq: 6 }, OLD_ONE], older: MORE_OLD })), [[ASK, ago(1), undefined, undefined], [OLD_ONE.ask, ago(3), true, 2]]);
  assert.deepEqual(show(owing({ owed: [{ ...asks, seq: 6 }, OLD_ONE] }, { state: 'working', at: NOW })), [[ASK, ago(1), true, undefined], [OLD_ONE.ask, ago(3), true, undefined]]);
  assert.deepEqual(show(owing({ asks: { ...asks, past: true } })), [[ASK, ago(1), true, undefined]], '那以后它又收过尾的');
  const [need] = needsOf(owing({ owed: [{ ...OLD_ONE, about: '两家都报了价。', whole: '两家都报了价。\n备件订哪一家？', replies: [{ text: '近的' }] }] }), NOW);
  assert.deepEqual([need.kind, need.about, need.whole, need.replies], ['asks', '前面说的是：两家都报了价。', '两家都报了价。\n备件订哪一家？', [{ text: '近的' }]]);
  assert.deepEqual([partOf(owing({ owed: [OLD_ONE] }), look), partOf(owing({ owed: [OLD_ONE] }, { at: ago(90), ...said(90) }), look)], ['waiting', 'waiting'], '它三天没动过，问的事还在等');
  assert.deepEqual(ids([owing({ owed: [OLD_ONE], older: MORE_OLD })], { ...look, find: '报告发给' }), [['waiting', 's']], '更早的那几件也找得到');
});
test('它另外记着的、请他办的事里已经有的，不数两遍；提到首页的，要真说挂上了才算；它问过以后有人照着拟好一句的，等他发的就是那一句', () => {
  const has = (ask, what = '三号泵停不停？', more = {}) => covered({ ask, ...more }, { waiting: [{ what }] }), show = (r) => needsOf(r, NOW).map((n) => [n.kind, n.ask]);
  assert.deepEqual([has('三号泵要不要停？停不停都行'), has('备件订哪一家？'), covered({ ask: '备件订哪一家？' }, { held: [{ todo: { title: '定一下备件订哪一家' } }] })], [true, false, true]);
  for (const ask of ['评分停不停那件，我也挂上首页了，回「停」就行。', '在首页等你回一句', '首页那条你点头，它就能动。', '那件写进全景了，请你定']) assert.ok(has(ask), ask);
  for (const ask of ['首页要不要加一栏？', '首页上的字改不改大？', '单子要不要重排？']) assert.ok(!has(ask), ask);
  assert.deepEqual([has('都排好了，你点头后我再动。', '旧表留不留？', { kind: 'aside' }), has('等你定的三件', '旧表留不留？', { kind: 'list' }), has('等你定的三件：备件订哪一家、报告发给谁、图纸换不换。', '旧表留不留？', { kind: 'list' })], [true, true, false], '列着是哪几件的，照旧摆出来');
  assert.ok(!covered({ ask: '都排好了，你点头后我再动。', kind: 'aside' }, {}), '什么都没另外记着的，顺带一提的也算');
  assert.ok(has('选哪种？', '班次怎么排：每人连上三天，还是隔天轮？', { about: '两种排法都行：每人连上三天，或者隔天轮。' }), '记着的那件，它末尾只写了「选哪种？」');
  assert.deepEqual(show(owing({ asks: { ask: ASK, at: ago(1) } }, { waiting: [{ what: `${ASK}建议先停。`, since: ago(1) }] })), [['asked', `${ASK}建议先停。`]]);
  const draft = (at) => ({ held: [{ id: 'd', session: 's', by: '甲', at }] });
  assert.deepEqual([show(owing({ owed: [OLD_ONE], ...draft(ago(2)) })), show(owing({ owed: [OLD_ONE], ...draft(ago(4)) }))], [[['draft', '甲替你拟了一句，等你发']], [['asks', OLD_ONE.ask], ['draft', '甲替你拟了一句，等你发']]]);
});
test('一段里列着几件，有几件它另外记着、各有自己的一张：那几件不再列，剩下的照旧摆；记着的办了、收走了，列着的那几件也不再冒出来', () => {
  const day = (d) => `2026-12-${d}`, [write, space, rack] = ['1. 3105 台那 12 月的，写进去还是先放着？最晚 12-30。', '2. 仓储台已经满了，1 月的新表没有位子，最晚 12-31。', '3. 旧货架拆不拆？'];
  const [r1, r2, r3] = [{ text: '写', says: write }, { text: '按你推荐的做', says: space }, { text: '按你推荐的做', says: rack }], asks = { ask: rack, at: ago(1), whole: '还在等你定的三件', replies: [r1, r2, r3] };
  const late = { what: '到货明细补不补进 3105 台。少的那几车班组核过，都签收了。推荐补：是我们自己的台，补错了整批撤得回。', since: ago(9), by: day(30) }, full = { what: '仓储台满了，1 月的新表没有位子。推荐删四张旧表：早就并进合集了，一行不少。', since: ago(8), by: day(31) };
  const left = (r) => needsOf(r, NOW).filter((n) => n.kind === 'asks').map((n) => [n.ask, n.replies.map((x) => x.says), n.past, n.whole]), row = (more, a = asks) => owing({ asks: a }, more);
  assert.deepEqual(left(row({})), [[rack, [write, space, rack], undefined, asks.whole]]);
  assert.deepEqual(left(row({ waiting: [late, full] })), [[rack, [rack], undefined, asks.whole]], '点之前看得到的还是它说的整段');
  assert.deepEqual([left(row({ waiting: [late] }))[0][1], left(row({ waiting: [late, full] }, { ...asks, replies: [r1, r2] }))], [[space, rack], []]);
  const held = (what, by) => left({ ...row({}), held: [{ id: 'k', session: 's', by: '甲', at: ago(2), todo: { title: what, by } }] })[0][1];
  assert.deepEqual([held(full.what), held(late.what, new Date(2026, 11, 30, 18).getTime()), held(late.what)], [[write, rack], [space, rack], [write, space, rack]], '请他办的事里已经有的也一样');
  assert.deepEqual(left(owing({ owed: [{ ...asks, seq: 4 }] }, { waiting: [late, full] })), [[rack, [rack], true, asks.whole]], '以前问的那张单子也一样，还写着是以前问的');
  // 头一件说的就是记着的那件，别的两件不跟着收走；写着「前两件挂在首页」的，记着的不够这么多件，不当成全挂上了
  const first = { ...asks, ask: `等你定的三件：${space}`, replies: [r2, r1, r3] };
  assert.deepEqual([alone(first, { waiting: [full] }).replies, alone({ ...first, ask: '还有三件等你定，前两件挂在首页了：1. 换不换锁？' }, { waiting: [{ what: '夜班排几个人？' }, { what: '钥匙放哪？' }] }).replies.length], [[r1, r3], 3]);
  assert.equal(alone({ ...first, ask: '三件都挂到首页了，等你定。' }, { waiting: [{ what: '夜班排几个人？' }, { what: '钥匙放哪？' }, { what: '锁换不换？' }] }), undefined);
  // 从全景回了记着的一件、点了它的「不用管了」：记着的收走以后，列着的那两件都不再提，别的一件还在
  const r = row({ waiting: [late, full] }), [need] = needsOf(r, NOW), gone = row({});
  for (const marks of [noteReplied(r, need, [], NOW), letNeed(r, need, NOW)]) assert.deepEqual(left({ ...gone, asks: stillAsks(asks, r.key, withSeen(newMarks(NOW), marks)) }), [[rack, [rack], undefined, asks.whole]]);
  assert.equal(stillAsks(asks, r.key, withSeen(newMarks(NOW), noteReplied(row({ waiting: [late] }, { ...asks, replies: [r1] }), { ...need, key: 'x' }, [], NOW)))?.replies.length, 3, '单独的一件，要说的就是它才算');
});
test('一段里写着好几件、只回了其中一件的：剩下的还在，写的是剩下的那一句；同一件的几样回法，回了一样就都算回过；都回过了、点过「不用管了」的没有了', () => {
  const [stop, wait, move] = [{ text: '停', says: '1. 三号泵今晚停两小时。', or: true }, { text: '先不停', says: '1. 三号泵今晚停两小时。', or: true }, { text: '周五做', says: '2. 四号泵的保养往后挪。' }];
  const a = { ask: '两件要你定：1. 三号泵今晚停两小时。', about: '都看过了。', at: ago(2), whole: '两件要你定', replies: [stop, wait, move] }, r = owing({ asks: a });
  const need = needsOf(r, NOW)[0], after = (...picked) => stillAsks(a, r.key, withSeen(newMarks(NOW), noteReplied(r, need, picked, NOW)));
  assert.deepEqual(after(stop), { ...a, about: undefined, part: true, ask: move.says, replies: [move] });
  assert.deepEqual(after(move).replies, [stop, wait]);
  assert.deepEqual([after(stop, move), after(), stillAsks(a, r.key, withSeen(newMarks(NOW), letAsk(r.key, a.at, NOW)))], [undefined, undefined, undefined]);
  assert.deepEqual(stillAsks(a, r.key, withSeen(newMarks(NOW), letAsk(r.key, ago(9), NOW))), a, '不是这一件');
  assert.notEqual(needsOf({ ...r, asks: after(stop) }, NOW)[0].key, need.key, '单子上收走的是答过的那张，剩下的照样摆得出来');
  assert.ok(!JSON.stringify(noteReplied(r, need, [stop], NOW)).includes('三号'), '只留短记号，原话不存');
  assert.deepEqual(Object.keys(noteReplied(r, need, [stop], NOW)).length, 2, '这一样，和那一段看过了');
});
test('按了停：没答完的那句、停在弹窗上的不再提，它问他的还在；头一次用这个浏览器，它三天前问的照样摆', () => {
  const at = (tail, more, seen = {}, since = ago(100)) => { const r = withTail(listOf(session('s', { at: ago(2), ...more }))[0], tail, { ...newMarks(NOW), since, seen }, NOW); return [!!r.left, !!r.asks, !!r.dialog]; };
  const left = { left: { ask: '停不停', at: ago(2) }, at: ago(2) }, asks = { asks: { ask: ASK, at: ago(2) }, at: ago(2) }, dialog = { state: 'stopped', why: 'dialog', harness: 'claude-code' };
  assert.deepEqual([at(left), at(asks), at(undefined, dialog)], [[true, false, false], [false, true, false], [false, false, true]]);
  const stopped = noteStopped('peer_a s', ago(1));
  assert.deepEqual([at(left, {}, stopped), at(asks, {}, stopped), at(undefined, dialog, stopped)], [[false, false, false], [false, true, false], [false, false, false]]);
  assert.deepEqual([at(asks, {}, {}, NOW), at(left, {}, {}, NOW)], [[false, true, false], [false, false, false]]);
});
test('别的会话替他答了：写着谁、怎么答的，照原话引；收尾再平常也放在「说完了你还没看」；撤回记号，只撤这几条', () => {
  assert.deepEqual([answeredBy({ who: '甲', text: '你 9:05 问的那件，**先停**。' }), answeredBy({ who: '系统设计（替属主说）', text: '回「停」就行。' }), answeredBy({ who: 'agent-7', text: '先停' })], ['甲替你答了：「你 9:05 问的那件，先停。」', '系统设计替你答了：「回『停』就行。」', 'agent-7 替你答了：「先停」']);
  const marks = { ...newMarks(NOW), since: ago(100) }, calm = { calm: 'same' }, handled = [{ seq: 9, at: ago(1), who: '甲', text: '先停。', ask: ASK, asked: 6, askedAt: ago(2) }];
  assert.deepEqual([partOf(owing(calm), { marks, now: NOW }), partOf(owing({ ...calm, handled }), { marks, now: NOW })], ['routine', 'unread']);
  const both = withSeen(marks, { ...letAsk('peer_a s', ago(2), NOW), 'peer_a t': ago(1) });
  assert.deepEqual(forget(both, letAsk('peer_a s', ago(2), NOW)).seen, { 'peer_a t': ago(1) });
});
test('它记着的一件太长、多半没写完的，和它停在那里等着选的，不给现成的回答', () => {
  const at = (what, more) => needsOf(listOf(session('s', { waiting: [{ what, since: ago(1) }], ...more }))[0], NOW)[0].replies?.length, ask = '选哪家？建议选近的那家。';
  assert.deepEqual([at(ask), at(ask, { state: 'stopped', why: 'dialog' }), at('长'.repeat(500 - ask.length) + ask), at('长。'.repeat(20) + ask)], [1, undefined, undefined, 1]);
});
test('不用进它的窗口就能回：说得了话、叫得醒、没停在弹窗上、没有等他批的；别的电脑上的，那台要认他本人的话', () => {
  const at = (r, voice, m = SEEN) => canReply(r, m, voice), dsh = (more) => listOf(session('s', more))[0], far = (more) => onList(farRow(more)), permits = [{ key: 'a', at: NOW, kind: 'execute', options: [] }];
  assert.deepEqual([at(dsh()), at(dsh(), false), at(far(), true), at(dsh({ why: 'limit', state: 'stopped' })), at(far({ asks_first: true }), true)], Array(5).fill(true));
  assert.deepEqual([at(far()), at(far(), false), at(dsh({ can: ['read'] })), at(dsh({ why: 'dialog', state: 'stopped' })), at(dsh({ permits })), at(dsh({ failed: 'AUTH' })), at(dsh(), true, { ...SEEN, seen: noteAsleep('peer_a s', NOW) }), at(far({ waiting: [{ what: PICK }] }), true)], Array(8).fill(false));
});
test('窗口刚读到它在做什么：比清单新的先照窗口的，在等什么、停没停、断没断都跟着变；清单又报过了、说的是别的会话、节点自己的会话，照清单', () => {
  const key = farRow().key, live = (more = {}) => ({ key, state: 'working', heard: NOW, at: NOW - 1_000, ...more }), seen = (row, now) => { const r = onList(withLive(row, now)); return [partOf(r, look), sign(r), r.at]; };
  assert.deepEqual([seen(farRow(), live()), seen(farRow({ state: 'working' }), live({ state: 'idle' })), seen(farRow(), live({ state: 'stopped', why: 'dialog' })), seen(farRow(), live({ state: 'stopped', why: 'limit', at: undefined }))],
    [['working', '在干活', NOW - 1_000], ['idle', '空着', NOW - 1_000], ['waiting', '停着等你', NOW - 1_000], ['stopped', '停了｜额度用完', NOW - 60_000]]);
  const asks = farRow({ state: 'stopped', why: 'dialog', waiting: [{ what: PICK }] });
  assert.deepEqual([seen(asks, live())[0], askLine(onList(withLive(asks, live({ state: 'stopped', why: 'dialog' }))))], ['working', askLine(asks)], '他在那边点了，就不再等他；还停在那儿的，问的是什么照旧写着');
  const both = farRow({ state: 'stopped', why: 'dialog', waiting: [{ what: PICK }, { what: '留不留旧表？', since: ago(3) }] });
  assert.deepEqual([needsOf(onList(withLive(both, live())), NOW).map((n) => n.ask), seen(both, live()).slice(0, 2)], [['留不留旧表？'], ['waiting', '在干活｜1 件等你定']], '它记着等他定的，不因为窗口读到它在干活就不见了');
  const quiet = farRow({ machine: { id: 'm1', name: '机器一', seen_at: NOW - 8 * 60_000 } });
  assert.deepEqual([seen(quiet)[1], seen(quiet, live())[1]], ['断了｜这台 8 分钟没报了', '在干活'], '刚从那台读到了，它就没断');
  const row = farRow(), [own] = listOf(session('s'));
  for (const [r, l] of [[row, live({ heard: NOW - 20_000 })], [row, live({ key: 'peer_a claude-code:9' })], [row, undefined], [own, live({ key: own.key })]]) assert.equal(withLive(r, l), r);
});
/** 窗口关掉了的，那台报上来是这样 */
const CLOSED = { state: 'stopped', why: 'exited', mute: 'exited', can: ['read'] };
test('窗口关掉了的写「没开着」：不上色、不算停了，三天没动、那台后来没消息了也还是它，页头不数。从网页上开的没有窗口，进程没了照旧写停了', () => {
  const see = (more) => { const r = onList(farRow(more)); return [partOf(r, look), badgeOf(r, look).tone, sign(r), top([r])]; }, silent = { state: 'lost', why: undefined, machine: { id: 'm1', name: '机器一', seen_at: NOW - 20 * MIN } };
  assert.deepEqual([CLOSED, { ...CLOSED, at: ago(100) }, { ...CLOSED, mute: undefined }, { ...CLOSED, said: { text: '三份都看完了', at: ago(1) } }].map(see), Array(4).fill(['closed', 'plain', '没开着', '']));
  assert.deepEqual([see({ ...CLOSED, ...silent }), see(silent)], [['closed', 'plain', '没开着｜这台 20 分钟没报了', ''], ['lost', 'broken', '断了｜这台 20 分钟没报了', '1 个断了']]);
  assert.deepEqual(see({ state: 'stopped', why: 'exited', failed: 'interrupted', asks_first: true, folder: '/work/图纸' }), ['stopped', 'broken', '停了｜进程没了', '1 个停了']);
});
test('没开着的收在最后一段，按名字找得到；钉住的还在常用里。不替它提要办的事：它问过的、停在那里等点的、拟好的话都办不了了；请他办的事和它开没开着无关，照旧提', () => {
  const at = (more, id) => onList(farRow({ ...CLOSED, ...more }, id)), one = at({ name: '图纸归档' }, 'claude-code:7'), keyed = { what: '用哪一版？', since: ago(1), key: 'k1', questions: [{ id: 'a', question: '用哪一版？', options: [{ label: '新的' }, { label: '旧的' }] }] };
  assert.deepEqual([ids([one, ...listOf(session('old', { at: ago(90) }), session('new'))]), ids([one], { ...look, find: '归档' }), ids([one], { ...look, marks: { ...SEEN, pins: [one.key] } })], [[['idle', 'new'], ['old', 'old'], ['closed', 'claude-code:7']], [['closed', 'claude-code:7']], [['pinned', 'claude-code:7']]]);
  const held = (todo) => [{ id: 1, session: 'claude-code:1', by: '合成备料席', at: ago(3), ...(todo ? { todo: { title: '领两套轴承' } } : { text: '照甲的做' }) }], choice = { at: ago(1), questions: keyed.questions };
  const quiet = [{ waiting: [{ what: '留不留旧表？', since: ago(3) }] }, { waiting: [{ what: PICK }] }, { waiting: [keyed] }, { held: held(false) }].map((more) => at(more)).concat({ ...at(), choice }, { ...at(), dialog: ago(1), dialog_since: ago(1) });
  assert.deepEqual(quiet.map((r) => [needsOf(r, NOW).length, partOf(r, look), sign(r)]), Array(6).fill([0, 'closed', '没开着']));
  const todo = at({ held: held(true), waiting: [{ what: '留不留旧表？', since: ago(3) }] });
  assert.deepEqual([needsOf(todo, NOW).map((n) => n.ask), partOf(todo, look), badgeOf(todo, look).tone, sign(todo), homeGo(todo), top([todo])], [['领两套轴承'], 'waiting', 'plain', '没开着｜1 件等你定', '去看', '1 个在等你']);
});
test('知道几时关的写几点关的，最近关的在前；不知道的，清单上右边就是它最后动过的时刻，窗口的标题里没有那个时刻，写成字', () => {
  const at = (id, more) => onList(farRow({ ...CLOSED, ...more }, id)), told = at('claude-code:1', { closed_at: ago(2), at: ago(30) }), plain = at('claude-code:2', { at: ago(3) }), never = at('claude-code:3', { at: undefined });
  const words = (r) => [besideOf(r, { now: NOW }), besideOf(r, { full: true, now: NOW })].map((x) => `${x.words}｜${x.rest}`), clock = (hours) => clockOf(ago(hours), NOW);
  assert.deepEqual([told, plain, never].map(words), [Array(2).fill(`${clock(2)} 关的｜机器一`), ['｜机器一', `最后动过 ${clock(3)}｜机器一`], ['｜机器一', '｜机器一']]);
  assert.deepEqual([told, plain].map((r) => lineOf(r, look).at), [ago(2), ago(3)], '右边写的时刻，和排先后照的是同一个');
  assert.deepEqual(ids([at('claude-code:4', { at: ago(4) }), plain, told]), [['closed', 'claude-code:1', 'claude-code:2', 'claude-code:4']]);
  assert.deepEqual(words({ ...told, state: 'lost', why: undefined, machine: { ...told.machine, seen_at: NOW - 20 * MIN } })[0], `${clock(2)} 关的 · 这台 20 分钟没报了｜机器一`);
  assert.deepEqual(words(onList(farRow({ at: ago(3) })))[1], '｜机器一', '开着的不写');
});
test('他说的话没送进去、窗口就关了（或者那台停了代打）：算一件等他定的，写明为什么没送、几时才送；没有话排着的不提，开着的也不算', () => {
  const HELD = { ...CLOSED, can: ['read', 'files', 'recall'] }, OFF = { can: ['read', 'recall'], mute: 'off' }, at = (more) => onList(farRow(more)), told = (r) => [needsOf(r, NOW).map((n) => [n.kind, n.ask, n.at, !!n.stops]), partOf(r, look), sign(r), toneOf(partOf(r, look))];
  const SHUT = '你说的话没送进去，它的窗口关了';
  assert.deepEqual(told(at({ ...HELD, closed_at: ago(2) })), [[['unsent', SHUT, ago(2), false]], 'waiting', `没开着｜1 件等你定｜${clockOf(ago(2), NOW)} 关的`, 'waiting']);
  assert.deepEqual(told(at({ ...HELD, at: ago(3) })).slice(0, 2), [[['unsent', SHUT, ago(3), false]], 'waiting'], '不知道几时关的，从它最后动过的时候等起');
  assert.deepEqual(told(at({ ...OFF, at: ago(3) })).slice(0, 2), [[['unsent', '你说的话没送进去，那台停了「替你打字」', ago(3), false]], 'waiting']);
  const quiet = [CLOSED, { ...OFF, can: ['read'] }, { can: ['read', 'say', 'queue', 'recall'] }, { can: ['read', 'recall'], mute: 'access' }, { can: ['read', 'recall'] }];
  assert.deepEqual(quiet.map((more) => [unsent(at(more)), heldText(at(more)), needsOf(at(more), NOW).length]), Array(5).fill([false, undefined, 0]));
  // 窗口里没有输入框，几时才送得进去写在排着的那几句下面；提「接着用」的，写明那几句不跟过去
  assert.deepEqual([HELD, OFF].map((more) => standingOf(at(more)).shut), ['它在那台上重新打开，这几句才送得进去；说过一天还没送成，就不送了。', '那台又打开「替你打字」，这几句才送得进去；说过一天还没送成，就不送了。']);
  assert.equal('shut' in standingOf(at(CLOSED)), false);
  assert.deepEqual([[HELD, true], [HELD, false], [CLOSED, true]].map(([more, offer]) => muteText(at(more), true, offer).includes('没送进去的那几句不会跟到「接着用」里，要用先撤回。')), [true, false, false]);
  // 首页上那一张点过去看；又关了一次的是另一件
  const r = at({ ...HELD, closed_at: ago(2) });
  assert.deepEqual([homeGo(r), needsOf(at({ ...HELD, closed_at: ago(1) }), NOW)[0].key === needsOf(r, NOW)[0].key], ['去看', false]);
});
/** 他说的话排着，它歇着，六分钟了还没进去；why 是那台说的卡在哪 */
const stuckAt = (why, more = {}) => onList(farRow({ can: ['read', 'say', 'steer', 'queue', 'recall'], stuck: { since: NOW - 6 * MIN, why }, ...more }));
test('他说的话排着、它歇着，好几分钟还没进去：算一件等他的，写明卡在哪、他去做什么。只是在忙的、不认得的不提', () => {
  const since = NOW - 6 * MIN, told = (r) => needsOf(r, NOW).map((n) => [n.kind, n.ask.replace('你说的话还没送进去：', ''), n.rest, n.at, !!n.stops]);
  assert.deepEqual(['draft', 'dialog', 'closed', 'off', 'access'].map((why) => told(stuckAt(why))), [
    ['它的输入框里有没发出去的字', '去那边发掉或者删掉'], ['它的窗口弹着框或别的画面', '去那边点掉或者退出来'], ['它的窗口关了', '重新打开这个会话'],
    ['那台停用了「替你打字」', '到那台上打开'], ['那台没给打字的权限', '到那台屏幕上点「允许」'],
  ].map(([at, go]) => [['unsent', at, `${go}，话自己会进去。`, since, false]]));
  const r = stuckAt('draft');
  assert.deepEqual([needsOf(r, NOW)[0].ask, homeLine(r), partOf(r, look), sign(r), homeGo(r), top([r])], [...Array(2).fill('你说的话还没送进去：它的输入框里有没发出去的字'), 'waiting', '空着｜1 件等你定', '去看', '1 个在等你']);
  assert.deepEqual(['busy', 'moon', 'constructor', '__proto__', undefined].map((why) => [told(stuckAt(why)), partOf(stuckAt(why), look)]), Array(5).fill([[], 'idle']));
  // 同一次卡着，只算一件；进去了又卡住的是另一件
  assert.deepEqual([needsOf(stuckAt('dialog'), NOW)[0].key === needsOf(r, NOW)[0].key, needsOf(stuckAt('draft', { stuck: { since: since + 1, why: 'draft' } }), NOW)[0].key === needsOf(r, NOW)[0].key], [true, false]);
});
test('话卡着，和别的几件怎么摆：停在一道题、一个框上的，要他点的就是那一件；窗口关了、那台停了代打的照原来的说；它没停的事各算各的', () => {
  const kinds = (why, more) => needsOf(stuckAt(why, more), NOW).map((n) => n.kind), at = { state: 'stopped', why: 'dialog' }, keyed = { what: '用哪一版？', since: ago(1), key: 'k1', questions: [{ id: 'a', question: '用哪一版？', options: [{ label: '新的' }, { label: '旧的' }] }] };
  assert.deepEqual([kinds('dialog', { ...at, waiting: [{ what: PICK }] }), kinds('dialog', { ...at, waiting: [keyed] }), kinds('dialog', at), kinds('dialog', { dialog_since: ago(1) })], [['asked'], ['choice'], ['dialog'], ['dialog']]);
  assert.deepEqual([kinds('dialog', { waiting: [{ what: '留不留旧表？', since: ago(3) }] }), kinds('draft', { ...at, waiting: [{ what: PICK }] })], [['unsent', 'asked'], ['asked', 'unsent']]);
  const HELD = { ...CLOSED, can: ['read', 'files', 'recall'] }, SHUT = '你说的话没送进去，它的窗口关了', OFF = '你说的话没送进去，那台停了「替你打字」';
  assert.deepEqual([stuckAt('closed', HELD), stuckAt('off', { can: ['read', 'recall'], mute: 'off' })].map((r) => needsOf(r, NOW).map((n) => n.ask)), [[SHUT], [OFF]]);
  // 那台八分钟没报过了：现在还卡不卡，说不准
  assert.deepEqual(needsOf(stuckAt('draft', { machine: { id: 'm1', name: '机器一', seen_at: NOW - 8 * MIN } }), NOW), []);
  // 窗口刚读到它又干起活来的，话正往里进；还歇着的照旧
  const live = (state) => onList(withLive(stuckAt('draft'), { key: farRow().key, state, heard: NOW, at: NOW - 1_000 }));
  assert.deepEqual([needsOf(live('working'), NOW).length, sign(live('working')), needsOf(live('idle'), NOW).length], [0, '在干活', 1]);
});
test('先打开哪个：话卡着的，要去那边弄，在这里办不了，排在能办的后面。排着的那几句自己写不写着为什么：在窗口里的、关了的写着，别的要另外说', () => {
  const asks = session('here', { waiting: [{ what: '选哪家？', since: ago(9) }] }), rows = [stuckAt('draft'), ...listOf(asks)];
  assert.deepEqual([first(rows, SEEN).id, first(rows.slice(0, 1), SEEN).id], ['here', 'claude-code:1']);
  const pi = stuckAt('closed', { harness: 'pi-web' }), shut = onList(farRow({ ...CLOSED, can: ['read', 'recall'] }));
  assert.deepEqual([stuckAt('draft'), shut, pi, onList(farRow())].map(tellsHeld), [true, true, false, false]);
});
test('排着的一句卡没卡着：那台说得出卡在哪的才算；只说在忙的、没说的，它一空下来就去送；没送进去的、市场不替他送的另有写法', () => {
  assert.deepEqual([{ why: 'draft' }, { why: 'busy' }, {}, { why: 'draft', lost: 'draft' }, { why: 'draft', kept: 'old' }].map((x) => barredBy(x)), ['draft', undefined, undefined, undefined, undefined]);
});
test('窗口刚读到它关掉了：马上写没开着，说话的地方也收起来，不等那台再报；读到它又开着了，照窗口的。从网页上开的不变', () => {
  const live = (more) => ({ key: farRow().key, state: 'idle', heard: NOW, at: NOW - 1_000, ...more }), gone = live({ state: 'stopped', why: 'exited' }), ALLOWED = ['read', 'files', 'rename', 'say', 'steer', 'queue', 'goal'];
  const after = (more, l) => { const r = onList(withLive(farRow(more), l)); return [sign(r), r.can.join(), elsewhere(r), muteText(r, true)]; }, CANNOT = '这个会话在这里只能看。要说话，去它自己的窗口里说。', SHUT = '它没开着。要接着说，到「机器一」上重新打开。';
  assert.deepEqual([after({ can: ALLOWED }, gone), after({ ...BOXED, can: ALLOWED }, gone)], Array(2).fill(['没开着', 'read,files', true, SHUT]));
  // 刚关的，能不能撤要等那台报上来；报过了的照它说的。又打开了的，不再写几点关的
  const HELD = { ...CLOSED, can: ['read', 'files', 'recall'], closed_at: ago(1) }, back = withLive(farRow(HELD), live());
  assert.deepEqual([withLive(farRow({ can: [...ALLOWED, 'recall'] }), gone).can, withLive(farRow(HELD), gone).can, withLive(farRow(HELD), gone).closed_at, back.closed_at, back.mute], [['read', 'files'], ['read', 'files', 'recall'], ago(1), undefined, undefined]);
  assert.deepEqual([after(CLOSED), after(CLOSED, gone), after(CLOSED, live()), after(CLOSED, live({ state: 'working' }))], [['没开着', 'read', true, SHUT], ['没开着', 'read', true, SHUT], ['空着', 'read', true, CANNOT], ['在干活', 'read', true, CANNOT]]);
  assert.deepEqual(after({ asks_first: false }, gone).slice(0, 3), ['停了｜进程没了', 'read,say', false]);
  assert.match(after({ can: ['read'], mute: 'off' }, live())[3], /^那台电脑上还没打开「替你打字」/, '别的原因说不了话的，读到它在动，照旧说不了');
});
test('帮我盯：标题下小字（未看过/已看过/超时一小时）与只读窗口说明', () => {
  assert.equal(watchCanNudge({ id: 'session-11223344-5566-4788-8900-aabbccddeeff', can: ['read', 'say'] }), true);
  assert.equal(watchCanNudge({ id: 'session-11223344-5566-4788-8900-aabbccddeeff', can: ['read'] }), false);
  assert.equal(watchCanNudge({ id: 'claude-code:abc', can: ['read', 'say'] }), false);

  const day = (h, m) => new Date(2026, 11, 24, h, m, 0).getTime();
  const baseNow = day(3, 40);
  // 还没看过且未满一小时
  const fresh = watchLine({ enabled: true, enabled_by: 'user:owner', enabled_at: baseNow - 5 * 60_000 }, true, baseNow);
  assert.deepEqual(fresh, { text: WATCH_WAITING, stale: false, title: WATCH_WAITING });
  // 看过且在一小时内
  const checked = watchLine({ enabled: true, enabled_by: 'user:owner', enabled_at: day(2, 0), last_checked_by: '统筹', last_checked_at: day(3, 10), last_action: '断线停了，已接上' }, true, baseNow);
  assert.deepEqual(checked, { text: '统筹 03:10 看过：断线停了，已接上', stale: false, title: '统筹 03:10 看过：断线停了，已接上' });
  // 超过一小时没人看（不装作在盯）
  const staleChecked = watchLine({ enabled: true, enabled_by: 'user:owner', enabled_at: day(1, 0), last_checked_by: '统筹', last_checked_at: day(3, 10), last_action: '断线停了，已接上' }, true, day(3, 10) + WATCH_STALE_MS + 1);
  assert.equal(staleChecked.text, WATCH_STALE);
  assert.equal(staleChecked.stale, true);
  assert.ok(staleChecked.title.includes('统筹 03:10 看过：断线停了，已接上'));
  // 打开超一小时从未看过
  const staleNever = watchLine({ enabled: true, enabled_by: 'user:owner', enabled_at: baseNow - WATCH_STALE_MS - 1 }, false, baseNow);
  assert.equal(staleNever.text, WATCH_STALE);
  assert.equal(staleNever.stale, true);
  assert.equal(staleNever.hint, WATCH_NO_NUDGE);

  // 代办加轮提示：节点已开通展示 20 轮/3 次规则，未开通提示去开通
  const deputyReady = watchLine({ enabled: true, enabled_by: 'user:owner', enabled_at: baseNow - 5 * 60_000 }, true, baseNow, true);
  assert.equal(deputyReady.hint, WATCH_ADD_ROUNDS_DESC);
  assert.equal(deputyReady.needsDeputy, undefined);
  const deputyMissing = watchLine({ enabled: true, enabled_by: 'user:owner', enabled_at: baseNow - 5 * 60_000 }, true, baseNow, false);
  assert.equal(deputyMissing.hint, WATCH_NO_DEPUTY);
  assert.equal(deputyMissing.needsDeputy, true);

  // 最近一次替属主加轮展示：当天带「今天第 N 次」，跨天不误标今天，结果不明写明结果不明
  assert.equal(watchRoundLine({ enabled: true, enabled_by: 'user:owner', enabled_at: baseNow }, baseNow), null);
  const addedToday = watchRoundLine({
    enabled: true, enabled_by: 'user:owner', enabled_at: day(1, 0),
    last_round_add: { by: '全局统筹', at: day(3, 25), rounds: 20, achievement: '完成单测', achievement_seq: 18, day_seq: 2, day_key: '2026-12-24', today: true, state: 'sent', result: 'queued' },
  }, baseNow);
  assert.equal(addedToday?.text, '全局统筹替你加了 20 轮，03:25，今天第 2 次');
  assert.equal(addedToday?.uncertain, false);
  assert.ok(addedToday?.title.includes('成果：完成单测'));
  const addedUncertain = watchRoundLine({
    enabled: true, enabled_by: 'user:owner', enabled_at: day(1, 0),
    last_round_add: { by: '全局统筹', at: day(3, 30), rounds: 20, achievement: '修复回归', achievement_seq: 22, day_seq: 3, day_key: '2026-12-24', today: true, state: 'unknown', result: 'node-unavailable' },
  }, baseNow);
  assert.equal(addedUncertain?.text, '全局统筹尝试替你加 20 轮（结果不明），03:30，今天第 3 次');
  assert.equal(addedUncertain?.uncertain, true);
  const addedEarlier = watchRoundLine({
    enabled: true, enabled_by: 'user:owner', enabled_at: day(1, 0),
    last_round_add: { by: '全局统筹', at: day(3, 25) - 86_400_000, rounds: 20, achievement: '昨日成果', achievement_seq: 9, day_seq: 1, day_key: '2026-12-23', today: false, state: 'sent', result: 'queued' },
  }, baseNow);
  assert.ok(addedEarlier?.text.includes('全局统筹替你加了 20 轮') && !addedEarlier?.text.includes('今天第'));
});

test('harness 多选筛选：固定顺序、多选切换、空选等于全部、DSH 判定与组合筛选', () => {
  assert.deepEqual([...HARNESS_ORDER], ['dsh', 'claude-code', 'codex', 'antigravity', 'pi-web']);
  assert.deepEqual(['zeta', 'pi-web', 'codex', 'alpha', 'dsh', 'antigravity', 'claude-code'].sort(compareHarness),
    ['dsh', 'claude-code', 'codex', 'antigravity', 'pi-web', 'alpha', 'zeta']);

  // 多选切换：依次点亮 Claude Code 和 Codex，再点 Codex 取消，再点 Claude Code 回到全部（空数组）
  let picked = toggleHarness([], 'claude-code');
  assert.deepEqual(picked, ['claude-code']);
  picked = toggleHarness(picked, 'codex');
  assert.deepEqual(picked, ['claude-code', 'codex']);
  picked = toggleHarness(picked, 'codex');
  assert.deepEqual(picked, ['claude-code']);
  picked = toggleHarness(picked, 'claude-code');
  assert.deepEqual(picked, []);

  // includesDsh：全选（空）或包含 dsh 时为真，仅选非 DSH 来源时为假
  assert.equal(includesDsh([]), true);
  assert.equal(includesDsh(['dsh']), true);
  assert.equal(includesDsh(['claude-code', 'dsh']), true);
  assert.equal(includesDsh(['claude-code']), false);
  assert.equal(includesDsh(['claude-code', 'codex']), false);

  const watch = { enabled: true, enabled_by: 'user:owner', enabled_at: NOW };
  const office = { id: 'm-office', name: '合成办公室电脑', seen_at: NOW };
  const rows = allRows([
    {
      node: node('peer_a', '192.0.2.10:80'),
      sessions: [
        session('d1', { harness: 'dsh', watch }),
        session('d2', { harness: 'dsh' }),
        session('c1', { harness: 'claude-code', machine: office, watch }),
        session('x1', { harness: 'codex', machine: office }),
        session('a1', { harness: 'antigravity', machine: office }),
        session('p1', { harness: 'pi-web', machine: office }),
        session('z1', { harness: 'zebra', machine: office }),
      ],
    },
  ]);

  // 全部（sources 为空）
  assert.deepEqual(filterRows(rows, { sources: [] }).map((r) => r.id), ['d1', 'd2', 'c1', 'x1', 'a1', 'p1', 'z1']);
  // 多选 Claude Code + Codex
  assert.deepEqual(filterRows(rows, { sources: ['claude-code', 'codex'] }).map((r) => r.id), ['c1', 'x1']);
  // 机器 + 多选 harness
  assert.deepEqual(filterRows(rows, { where: '合成办公室电脑', sources: ['claude-code', 'codex'] }).map((r) => r.id), ['c1', 'x1']);
  assert.deepEqual(filterRows(rows, { where: '.10', sources: ['claude-code', 'codex'] }).map((r) => r.id), []);
  // 在帮你盯 + 多选 harness
  assert.deepEqual(filterRows(rows, { watched: true, sources: ['claude-code', 'codex'] }).map((r) => r.id), ['c1']);
  assert.deepEqual(filterRows(rows, { watched: true, sources: ['dsh', 'claude-code'] }).map((r) => r.id), ['d1', 'c1']);
});

test('harness 计数与刷新稳定：按机器和在帮你盯计算，搜名字时不写个数，0 会话的已选来源保留原位', () => {
  const watch = { enabled: true, enabled_by: 'user:owner', enabled_at: NOW };
  const office = { id: 'm-office', name: '合成办公室电脑', seen_at: NOW };
  const rows = allRows([
    {
      node: node('peer_a', '192.0.2.10:80'),
      sessions: [
        session('p1', { harness: 'pi-web', machine: office }),
        session('z1', { harness: 'zebra', machine: office }),
        session('d1', { harness: 'dsh', watch }),
        session('d2', { harness: 'dsh' }),
        session('c1', { harness: 'claude-code', machine: office, watch }),
        session('c2', { harness: 'claude-code', machine: office }),
        session('x1', { harness: 'codex', machine: office }),
        session('a1', { harness: 'antigravity', machine: office }),
      ],
    },
  ]);

  // 即使输入 rows 乱序，输出按钮仍按固定次序，且多选本身不影响各 harness 计数
  assert.deepEqual(
    harnessCounts(rows, { sources: ['claude-code', 'codex'], find: '' }),
    [
      { source: 'dsh', count: 2, active: false },
      { source: 'claude-code', count: 2, active: true },
      { source: 'codex', count: 1, active: true },
      { source: 'antigravity', count: 1, active: false },
      { source: 'pi-web', count: 1, active: false },
      { source: 'zebra', count: 1, active: false },
    ],
  );

  // 按机器筛：计数跟着机器变，按钮位置不变
  assert.deepEqual(
    harnessCounts(rows, { where: '.10', sources: ['codex'], find: '   ' }).map((x) => [x.source, x.count, x.active]),
    [['dsh', 2, false], ['claude-code', 0, false], ['codex', 0, true], ['antigravity', 0, false], ['pi-web', 0, false], ['zebra', 0, false]],
  );

  // 按「在帮你盯」筛：只数开着帮我盯的会话
  assert.deepEqual(
    harnessCounts(rows, { watched: true, sources: [], find: '' }).map((x) => [x.source, x.count]),
    [['dsh', 1], ['claude-code', 1], ['codex', 0], ['antigravity', 0], ['pi-web', 0], ['zebra', 0]],
  );

  // 按名字找时：不写个数（count 为 undefined）
  const searching = harnessCounts(rows, { sources: ['claude-code'], find: '会话' });
  assert.deepEqual(searching.map((x) => [x.source, x.count, x.active]),
    [['dsh', undefined, false], ['claude-code', undefined, true], ['codex', undefined, false], ['antigravity', undefined, false], ['pi-web', undefined, false], ['zebra', undefined, false]]);

  // 刷新后某个已选 harness 一时没有会话：按钮留着，且顺序不变、仍为选中态
  const afterRefresh = rows.filter((r) => r.harness !== 'codex');
  assert.deepEqual(
    harnessCounts(afterRefresh, { sources: ['codex'], find: '' }).map((x) => [x.source, x.count, x.active]),
    [['dsh', 2, false], ['claude-code', 2, false], ['codex', 0, true], ['antigravity', 1, false], ['pi-web', 1, false], ['zebra', 1, false]],
  );
});

test('别的电脑上的窗口，报了 can: goal 的才有目标那一行；轮数用完的，一条命令再加 20 轮', () => {
  const win = (harness, id, more) => listOf(session(id, { harness, machine: { id: 'm-office', name: '合成办公室电脑', seen_at: NOW }, can: ['read', 'say', 'goal'], ...more }))[0];
  const ran = { state: 'active', rounds: 4, maxRounds: 20 }, held = (why, rounds = 4) => ({ state: 'stopped', why, rounds, maxRounds: 20 }), at = (r) => goalNow(r, false, NOW);
  for (const [harness, id] of [['codex', 'codex:019b67d2-1071-70a6-b254-012345678901'], ['claude-code', 'claude-code:c1'], ['antigravity', 'antigravity:a1']]) {
    const of = (more) => at(win(harness, id, more));
    for (const state of ['working', 'idle']) assert.deepEqual(of({ state, goal: ran }), { line: '目标在转 4/20 轮', act: 'pause', edit: true }, `${harness} ${state}：两轮之间也算在转`);
    assert.deepEqual([held('paused'), held('blocked')].map((goal) => of({ goal }).act), ['resume', 'resume']);
    assert.deepEqual(of({ goal: held('round-limit', 20) }), { line: '目标的轮数用完了 20/20 轮', act: 'more', edit: true });
    assert.equal(of({ goal: held('paused', 20) }).act, 'more', '按停的时候正好也用完了：那台恢复时会再加 20 轮，写在按钮上');
    assert.deepEqual([of({}), of({ goal: held('complete') }), of({ can: ['read', 'say'], goal: ran }), of({ can: ['read', 'say'], goal: held('paused') })], [null, null, null, null], `${harness}：没报 can: goal 的，命令送不过去`);
    assert.equal(moreRounds(win(harness, id, { goal: held('round-limit', 20) }), false), false, '一条命令就加，不用叫它自己加');
  }
});

console.log('清单上的一行写什么');
/** 一行里三样只写一样的那几样，和两个按钮 */
const shows = (r, l = look) => { const { ask, before, answered, about, said, offers } = lineOf(r, l); return JSON.parse(JSON.stringify({ ask, before, answered, about, said, offers })); };
test('有事等他的写那件事，别的会话替他答了的写谁怎么答的、问的是哪句，都没有的写它最后说的', () => {
  const said = { text: '**八台**排好了。', at: ago(2) }, marks = { ...newMarks(NOW), since: ago(100) }, asks = { ask: '先发五台', at: ago(2), about: '还差三台' }, handled = [{ seq: 5, at: ago(3), who: '乙', text: '两套。', ask: '领几套？', asked: 4, askedAt: ago(4) }, { seq: 9, at: ago(1), who: '甲', text: '先停。', ask: '**停**不停？', asked: 6, askedAt: ago(2) }];
  const of = (more) => withTail(listOf(session('s', { said, at: ago(2) }))[0], more && { ...more, said, at: ago(2) }, marks, NOW), l = { marks, now: NOW };
  assert.deepEqual([shows(of(), l), shows(of({ asks }), l), shows({ ...of(), handled }, l), shows({ ...of({ asks }), handled }, l)], [
    { said: '八台排好了。', offers: false }, { ask: '先发五台', before: '前面说的是：还差三台', offers: false },
    { answered: '甲替你答了：「先停。」', about: '停不停？', offers: false }, { ask: '先发五台', before: '前面说的是：还差三台', offers: false }]);
  assert.deepEqual([shows(listOf(session('t'))[0]), lineOf({ ...of(), handled }, l).at, lineOf(of({ asks }), l).at], [{ offers: false }, ago(1), ago(2)], '什么都没说过的不写；替他答了的写几时答的');
});
test('「就按这个」「改」：它最后在问他、又写了建议的那件才有；这里说不了话的、问过以后又办了别的、行上写的是另一件的，没有', () => {
  const task = { parts: [['下一步', '补三台']], offer: '先发五台' }, asks = { ask: task.offer, at: ago(2), task };
  const of = (more, tail) => withTail(listOf(session('s', { at: ago(2), ...more }))[0], { asks: { ...asks, ...tail }, at: ago(2) }, { ...newMarks(NOW), since: ago(100) }, NOW);
  assert.deepEqual([of(), of({ can: ['read'] }), of({}, { past: true }), of({}, { task: undefined }), of({ waiting: [{ what: '停三号泵吗？', since: ago(1) }] })].map((r) => [needsOf(r, NOW).length, taskOn(r, NOW), lineOf(r, look).offers]), [[1, task, true], [1, undefined, false], [1, undefined, false], [1, undefined, false], [2, undefined, false]]);
});
test('来源那一行：签没写完的说明、哪台机器、从网页开的在哪个文件夹、排着几句；文件夹就是名字的不写第二遍，动手前先问他的只在窗口里写，跳过的挂一个签', () => {
  const of = (more) => besideOf(listOf(session('s', more))[0], { now: NOW }), full = (more) => besideOf(listOf(session('s', more))[0], { full: true, now: NOW }).rest;
  assert.deepEqual([of({}), of({ queued: 2, folder: '/合成/台账' }), of({ name: '台账', folder: '/合成/台账' }), of({ state: 'stopped', why: 'error', queued: 1 })],
    [{ words: '', rest: 'peer_a.example' }, { words: '', rest: 'peer_a.example · 台账 · 排着 2 句' }, { words: '', rest: 'peer_a.example' }, { words: '出错', rest: 'peer_a.example · 排着 1 句' }]);
  assert.deepEqual([full({}), full({ asks_first: true }), full({ asks_first: false }), of({ asks_first: false }).rest], ['peer_a.example', 'peer_a.example · 动手前先问你', 'peer_a.example', 'peer_a.example']);
  const tag = (more) => lineOf(listOf(session('s', more))[0], look).skips;
  assert.deepEqual([tag({}), tag({ asks_first: true }), tag({ asks_first: false }), tag({ asks_first: false, mute: 'exited' })], [undefined, undefined, true, undefined], '跳过权限的清单上也一直写着；不是从网页开的、每步都问的、关了的不写');
});
test('几件等他、还剩多久，都照清单给的那个时刻算，不各看各的钟', () => {
  const asks = { ask: '先发五台？', at: ago(2) }, choice = { what: '用哪种泵？', key: 'k1', since: ago(1), until: NOW + 600_000, questions: [{ question: '用哪种泵？', options: [{ label: '甲' }, { label: '乙' }] }] };
  const of = (more) => lineOf(withTail(listOf(session('s', { at: ago(2), ...more }))[0], { asks, at: ago(2) }, { ...newMarks(NOW), since: ago(100) }, NOW), look);
  assert.deepEqual([of({ waiting: [{ what: '停三号泵吗？', since: ago(1) }] }).count, of({ state: 'stopped', why: 'dialog', waiting: [choice] }).words], ['2 件等你定', '还剩 10 分钟']);
});
test('同一份清单再读一遍，每一行写的都一样、每一样都是字、数或记号：没变的行才认得出来，不重画', () => {
  const lists = () => [{ node: node('peer_a', '192.0.2.65:1'), sessions: [
    session('a', { state: 'working', at: ago(0.1), watch: { enabled: true }, folder: '/合成/台账', queued: 1 }), session('b', { waiting: [{ what: '停三号泵吗？', since: ago(1) }, { what: '周五前定：备件先领几套', since: ago(2), by: '周五' }] }),
    session('c', { said: { text: '排好了。', at: ago(3) } }), session('d', { state: 'stopped', why: 'error', harness: 'codex', can: ['read'], machine: { id: 'm9', name: '机器九' } })] }];
  const once = () => allRows(lists()).map((r) => lineOf(r, look)), [first, second] = [once(), once()];
  assert.deepEqual(first, second);
  assert.deepEqual([...new Set(first.flatMap((line) => Object.values(line).map((v) => typeof v)))].sort(), ['boolean', 'number', 'string', 'undefined']);
  assert.deepEqual(first.map((x) => [x.name, x.part, x.sign, x.watched, x.count]), [['会话a', 'working', '在干活', true, ''], ['会话b', 'waiting', '空着', false, '2 件等你定'], ['会话c', 'idle', '空着', false, ''], ['会话d', 'stopped', '停了', false, '']]);
});

console.log('它在用哪个模型的那一处');
test('那台说能换的，在这里就换；节点自己的会话看那台开通了没有，还不知道的先不摆', () => {
  const own = listOf(session('dsh:1'))[0], there = listOf(session('claude-code:1', { harness: 'claude-code', machine: { id: 'm1', name: '合成办公室电脑' }, can: [...ALL, 'model'] }))[0];
  assert.deepEqual([modelWay(own, undefined), modelWay(own, true), modelWay(own, false)], [null, 'pick', 'open']);
  assert.deepEqual([modelWay(there, undefined), modelWay(there, false)], ['pick', 'pick'], '别的电脑上的窗口不看「开通换模型」');
});
test('别的电脑上的 Claude Code 窗口还换不了的，点开写着为什么、现在要换去哪；旧版没写原因的，就是那台还没升级', () => {
  const why = (cannot) => modelWay(listOf(session('claude-code:1', { harness: 'claude-code', machine: { id: 'm1', name: '合成办公室电脑' }, ...(cannot ? { cannot: { model: cannot } } : {}) }))[0], true).why;
  const THERE = '现在就要换：去它自己的窗口里打 /model，模型和思考等级都在那里选。', OLD = ['要等那台电脑升级，才能从这里换。', THERE];
  assert.deepEqual([why(), why('older')], [OLD, OLD]);
  assert.deepEqual([why('ambiguous'), why('something-new')], Array(2).fill(['现在还不能从这里换。', THERE]));
  assert.deepEqual(why('dialog'), ['它的窗口里弹着一道题，或者一个要你点的框。先答了它，就能从这里换。'], '弹着框的时候那边也打不进 /model，不叫人去打');
});
test('别家的、从网页上开的：只写着在用哪个，不给点了没用的按钮', () => {
  const of = (harness, more) => modelWay(listOf(session(`${harness}:1`, { harness, machine: { id: 'm1', name: '合成办公室电脑' }, ...more }))[0], true);
  assert.deepEqual([of('codex'), of('antigravity', { cannot: { model: 'no-entry' } }), of('pi-web')], Array(3).fill({ title: '要换，在它自己的窗口里换' }));
  assert.deepEqual([of('claude-code', { asks_first: true }), of('antigravity', { asks_first: false })], Array(2).fill({ title: '现在还不能从这里换' }));
});

console.log(`\nsessions-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
