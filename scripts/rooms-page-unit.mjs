/**
 * 聊天室的页面，不碰 React、不碰网：服务端的一行行变成一句句（web/src/room-says.ts），走到哪了写什么、还能点什么、怎么摆开（room-view.ts），
 * 房里的一位写成什么（room-members.ts），手上的东西怎么读、怎么送、怎么收回（rooms-store.ts），接口答了什么写成哪一句、替他送进去（rooms-api.ts）。
 * 接口和钟都是假的，例句都是现编的。
 *   node scripts/rooms-page-unit.mjs
 */
process.env.TZ = 'Asia/Shanghai';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { askedIn } from '../server/src/room-asks.ts';
import { ROOM } from '../web/src/node-session.ts';
import { memberOf } from '../web/src/room-members.ts';
import { saidOf } from '../web/src/room-says.ts';
import { aboutIn, answered, atFirst, entriesOf, firstTo, headOf, insteads, isLink, leadOf, quoteHead, recallable, roomSign, shortNames, spanText, spotOf, stepsOf, takesBack, undelivered, waitsOf, wayOf, whoText } from '../web/src/room-view.ts';
import { deliverSaid, getRooms, getSays, sayAgain, sayIn, takeBack, whyNot } from '../web/src/rooms-api.ts';
import { RoomsStore, roomId, strayOf } from '../web/src/rooms-store.ts';
import { allRows } from '../web/src/sessions-view.ts';
import { replyText } from '../web/src/todo-view.ts';

const checks = [], test = (name, run) => checks.push([name, run]);
/** 北京时间 2031 年 5 月 6 日 11:00 */
const NOW = Date.UTC(2031, 4, 6, 3, 0, 0), SECOND = 1_000, MIN = 60 * SECOND, HOUR = 60 * MIN;
const ME = { kind: 'person', id: 'user:lin', name: '林一' }, HIM = { kind: 'person', id: 'user:he', name: '何苗' };
const A = { kind: 'agent', id: 'dsh/00000071', name: '点检-三号线', harness: 'dsh' }, B = { kind: 'agent', id: 'dsh/00000072', name: '盘点-备件库', harness: 'dsh' };
const page = (id, at, text, more = {}) => ({ id, at: NOW + at, kind: 'page', by: ME, to: A, text, ...more });
const net = (task, at, text, more = {}) => ({ id: `net:${task}`, at: NOW + at, kind: 'net', by: B, to: A, text, ...more });
const back = (task, at, text, more = {}) => ({ id: `net:${task}:back`, at: NOW + at, kind: 'back', by: A, to: B, text, re: `net:${task}`, ...more });
const asks = (text) => { const found = askedIn({ text }); return found ? { asked: { ask: found.ask, ...(found.about ? { about: found.about } : {}), ...(found.replies ? { replies: found.replies } : {}) } } : {}; };
const end = (seq, at, text, more = {}) => ({ id: `end:s1:${seq}`, at: NOW + at, kind: 'end', by: A, text, ...asks(text), ...more });
const LOCK = '备件柜的旧锁要不要换？同意就回「换」，先放着就回「先不换」。', TWO = '两件要你定：\n1. 月底再排一版。同意就回「再排」\n2. 夜班加一个人。同意就回「加人」';
const click = (text, ...picks) => { const { ask, replies } = askedIn({ text }); return replyText({ ask }, picks.map((p) => replies.find((r) => r.text === p))); };
const said = (rows, open = [], mine = []) => saidOf(rows, open, ME, mine), brief = (list) => list.map((s) => [s.id, s.text]);

// —— 一、一行行变成一句句 ——

test('他说的一句和那一轮的收尾：收尾写着回执，指得到是回哪一句；送到哪了跟着他那一句', () => {
  const [one, two] = said([end(3, 60_000, '对完了，差两行。', { re: 'a', to: ME }), page('a', 0, '把三号线的台账对一遍', { trip: { got_at: NOW + 1, done_at: NOW + 60_000 } })]);
  assert.deepEqual([one.id, one.by, one.to, one.trip, one.receipt, one.re], ['a', ME, A, { got_at: NOW + 1, done_at: NOW + 60_000 }, undefined, undefined]);
  assert.deepEqual([two.by, two.receipt, two.re, two.reText, two.to, two.trip], [A, true, 'a', '把三号线的台账对一遍', undefined, undefined], '说给人的不写「说给」');
});
test('半路先回的一句照常摆，不写回执；在那台宿主上发的认不出是谁，不写成哪个人', () => {
  const [word, host] = said([{ ...end(2, 1, '先看清单，马上对。'), id: 'word:s1:2', kind: 'word', re: 'a' }, net('t1', 2, '催一下', { by: { kind: 'host', name: '合成宿主' } })]);
  assert.deepEqual([word.receipt, word.re, host.by, whoText(host.by, ME.id)], [undefined, undefined, { kind: 'host', name: '合成宿主' }, '合成宿主（在那台宿主上发的）'], '他那一句没读来，就不写回的是哪一句');
});
test('别的智能体交给它的一件：收尾和网络上的回执说的是同一件事，只摆一份；没问负责人的摆回执，只读到开头的用收尾补全', () => {
  const long = `对完了。${'一共三百行，差两行。'.repeat(30)}`;
  const rows = [net('t1', 0, '把清单对一遍'), end(4, 50, long, { re: 'net:t1', to: B }), back('t1', 60, `${long.slice(0, 199)}…`, { cut: true })];
  const out = said(rows);
  assert.deepEqual([out.map((s) => s.id), out[1].text === long, out[1].cut, out[1].receipt, out[1].re, out[1].reText], [['net:t1', 'net:t1:back'], true, undefined, true, 'net:t1', '把清单对一遍']);
  assert.deepEqual(said([rows[0], rows[1]]).map((s) => [s.id, s.receipt]), [['net:t1', undefined], ['end:s1:4', true]], '回执还没来，先摆收尾');
  const other = said([rows[0], end(4, 50, '顺手把架子也理了。', { re: 'net:t1', to: B }), back('t1', 60, '对完了，差两行。')]);
  assert.deepEqual(brief(other), [['net:t1', '把清单对一遍'], ['net:t1:back', '对完了，差两行。']], '说的不是一回事，回执是它自己交的那一份');
});
test('替别的智能体做的那一轮里问了负责人：摆收尾，按钮才有地方放；说给那份回执的，指到收尾上', () => {
  const text = `对完了。${LOCK}`, rows = [net('t1', 0, '把清单对一遍'), end(4, 50, text, { re: 'net:t1', to: B }), back('t1', 60, text), { ...net('t2', 90, '收到，差哪两行？'), re: 'net:t1:back' }];
  const out = said(rows, [{ id: 'end:s1:4' }]);
  assert.deepEqual([out.map((s) => s.id), out[1].ask.left.map((r) => r.text), out[1].receipt, out[2].re], [['net:t1', 'end:s1:4', 'net:t2'], ['换', '先不换'], true, 'end:s1:4']);
  const apart = said([rows[0], rows[1], back('t1', 60, '都对过了。')], [{ id: 'end:s1:4' }]);
  assert.deepEqual(apart.map((s) => [s.id, !!s.receipt]), [['net:t1', false], ['end:s1:4', false], ['net:t1:back', true]], '两份说的不一样：都摆，只有回执写回执');
});
test('点出来的回答：只写他回的那几个字，整句留着；一句里回了两件的照原样写；自己打的字一个不动', () => {
  const ask = end(3, 0, TWO), one = click(TWO, '再排'), both = click(TWO, '再排', '加人');
  const out = said([ask, page('a', 10, one, { re: ask.id }), page('b', 20, both, { re: ask.id }), page('c', 30, '「随手引一句」：不是回它的'), page('d', 40, '都行', { re: ask.id })]);
  assert.deepEqual(out.slice(1).map((s) => [s.text, s.full, s.reText]), [['再排', one, '1. 月底再排一版。同意就回『再排』'], [both, undefined, headOf(ask.asked.ask)], ['「随手引一句」：不是回它的', undefined, undefined], ['都行', undefined, headOf(ask.asked.ask)]]);
});

// —— 二、等谁定 ——

test('一件等他定：写着能点的几样；点了还没送出去的，按钮当场换成他回的那几个字，几秒内收得回', () => {
  const ask = end(3, 0, LOCK), open = [{ id: ask.id }], text = click(LOCK, '换');
  const [before] = said([ask], open);
  assert.deepEqual([before.ask.of, before.ask.left.map((r) => r.text), before.ask.answers], [ME, ['换', '先不换'], []]);
  const [soon, ...rest] = said([ask], open, [page('x', 20, text, { re: ask.id, soon: 'x' })]);
  assert.deepEqual([soon.ask.left, soon.ask.answers.map((a) => [a.text, a.soon, a.said, a.picked, a.at]), rest], [undefined, [['换', 'x', undefined, true, NOW + 20]], []], '还没送出去的，不另摆一句');
  const [going, row] = said([ask], open, [page('x', 20, text, { re: ask.id, trip: { held: 'sending' } })]);
  assert.deepEqual([going.ask.left, going.ask.answers[0].said, row.text, row.trip], [undefined, 'x', '换', { held: 'sending' }], '正在送的，摆出来');
  const [done] = said([ask, page('x', 20, text, { re: ask.id, trip: { got_at: NOW + 25 } })], []);
  assert.deepEqual([done.ask.left, done.ask.answers.map((a) => [a.text, a.said, answered(a)])], [undefined, [['换', 'x', '定了']]]);
});
test('两件一起问的：答了一件，剩的那一件还挂着；两件的回答各写明答的是哪一件', () => {
  const ask = end(3, 0, TWO), rest = [askedIn({ text: TWO }).replies[1]], one = page('x', 20, click(TWO, '再排'), { re: ask.id });
  const [half] = said([ask, one], [{ id: ask.id, replies: rest }]);
  assert.deepEqual([half.ask.left.map((r) => r.text), half.ask.answers.map((a) => a.text)], [['加人'], [`「${headOf('1. 月底再排一版。同意就回「再排」'.replace(/「|」/g, '').slice(0, 40), 12)}」再排`]]);
  const [quick] = said([ask], [{ id: ask.id }], [page('x', 20, click(TWO, '再排'), { re: ask.id, soon: 'x' })]);
  assert.deepEqual(quick.ask.left.map((r) => r.text), ['加人'], '服务端还没数到的，先在这里算上');
  const [all] = said([ask, one, page('y', 30, click(TWO, '加人'), { re: ask.id })], []);
  assert.deepEqual([all.ask.left, all.ask.answers.length, all.ask.answers.every((a) => a.picked)], [undefined, 2, true]);
});
test('自己打字回的写「回了」，不写成定了；叫它说说做到哪了不算回；同一件回过两遍的只留后一遍', () => {
  const ask = end(3, 0, LOCK), by = (...rows) => said([ask, ...rows], [])[0].ask?.answers.map((a) => [answered(a), a.text]);
  assert.deepEqual([by(page('a', 1, '换，顺便把钥匙也配两把', { re: ask.id })), by(page('a', 1, '说说做到哪了、卡在哪', { re: ask.id })), by(page('a', 1, '换', { re: ask.id }))], [[['回了', '换，顺便把钥匙也配两把']], undefined, [['定了', '换']]]);
  assert.deepEqual(by(page('a', 1, click(LOCK, '换'), { re: ask.id }), page('b', 2, click(LOCK, '先不换').replace('：', '：改主意了，'), { re: ask.id })), [['定了', '改主意了，先不换']]);
});
test('在房间外面回过的：点的写是哪几个字，自己打的只写回过了，不写打的是什么；自己又说不用定了的，什么都不留', () => {
  const at = (more) => said([end(3, 0, LOCK, more)], [])[0].ask;
  assert.deepEqual(at({ moved: click(LOCK, '换') }).answers, [{ by: ME, away: true, text: '换', pairs: [['备件柜的旧锁要不要换？同意就回『换』，先放着就回『先不换』。', '换']], picked: true }]);
  assert.deepEqual([at({ moved_at: NOW + 9 }).answers, at({})], [[{ by: ME, away: true, at: NOW + 9 }], undefined]);
  const half = said([end(3, 0, TWO, { moved: click(TWO, '再排'), moved_at: NOW + 9 })], [])[0].ask.answers;
  assert.deepEqual(half.map((a) => [a.away, a.picked, a.at]), [[true, true, undefined], [true, undefined, NOW + 9]], '点了一件、另一件自己打字回的：两行');
});
test('改主意时现成的几句：只有没选的那几样，写着「改主意了」；收得回的时候才收得回', () => {
  const ask = end(3, 0, LOCK), [s] = said([ask, page('x', 20, click(LOCK, '换'), { re: ask.id, trip: { got_at: NOW + 25 } })], []);
  assert.deepEqual(insteads(s.ask), [{ button: '改主意了，先不换', words: click(LOCK, '先不换').replace('：', '：改主意了，') }]);
  const two = said([end(3, 0, TWO), page('x', 20, click(TWO, '再排'), { re: 'end:s1:3' })], [{ id: 'end:s1:3', replies: [askedIn({ text: TWO }).replies[1]] }])[0].ask;
  assert.deepEqual(insteads(two), [], '还等着的那一件直接点，不走改主意');
  const says = [{ id: 'x', trip: { held: 'round' } }, { id: 'y', trip: { held: 'step' } }, { id: 'z', trip: { got_at: 1 } }];
  assert.deepEqual([{ soon: 'q' }, { said: 'x' }, { said: 'y' }, { said: 'z' }, { said: '没了' }, { away: true }].map((a) => takesBack(a, says)), [true, true, false, false, false, false]);
});
test('接着打的字算回哪一件：它最后问的那件；点过「不回这句」的不算；说给别的一位的不算', () => {
  const says = said([end(3, 0, LOCK), end(9, 50, '皮带哪天换？'), { ...end(4, 70, '垫片订不订？'), id: 'end:s2:4', by: B }], [{ id: 'end:s1:3' }, { id: 'end:s1:9' }, { id: 'end:s2:4' }]);
  assert.deepEqual([aboutIn(says, A.id, ME.id)?.id, aboutIn(says, B.id, ME.id)?.id, aboutIn(says, A.id, ME.id, null), aboutIn(says, A.id, ME.id, 'end:s1:3')?.id, aboutIn(says, A.id, HIM.id)], ['end:s1:9', 'end:s2:4', undefined, 'end:s1:3', undefined]);
});

// —— 三、走到哪了、还能点什么 ——

const member = (more = {}) => ({ who: A, line: { at: NOW - HOUR }, busy: false, can: true, home: { node: 'peer_a', session: 's1', to: '/sessions?s=s1' }, ...more });
const way = (trip, it = member(), at = 0, now = NOW + MIN, told = false) => { const { text, acts, steps } = wayOf({ at: NOW + at, trip }, it, now, whyNot, told); return [text ?? steps.map((s) => `${s.on} ${s.text}`).join(' / '), acts.join(' ')]; };
test('一句话的每一步：写的是那边真说了的，能点的是此刻真办得到的', () => {
  for (const [trip, words, acts, it, at, now, told] of [
    [{ held: 'sending' }, /^正在送…$/, ''],
    [{}, /^wait 已收到 \/ wait 在工作 \/ wait 回执$/, ''],
    [{ held: 'step' }, /做完手上这一步就看到/, ''],
    [{ held: 'round' }, /手上这一轮完了就看到/, 'back'],
    [{ held: 'round' }, /它停下了，这句还没进去/, 'back see', member({ rests: true }), 0, NOW + 3 * MIN],
    [{ held: 'round' }, /手上这一轮完了就看到/, 'back', member({ rests: true, line: { at: NOW + MIN } }), 0, NOW + 2 * MIN],
    [{ held: 'click' }, /点一下收下/, 'back'],
    [{ held: 'lost' }, /那台电脑没连上。连上以后，有一个市场的页面开着，就自己送进去/, 'back'],
    [{ held: 'lost', elsewhere: true }, /要在你说这句的那个浏览器里开着市场/, 'again back'],
    [{ held: 'lost', failed: 'stopped' }, /你停了它那一轮，不再自己送/, 'again back'],
    [{ held: 'lost' }, /隔得太久了，不再自己送/, 'again back', undefined, 0, NOW + 13 * HOUR],
    [{ held: 'lost', failed: 'window:draft' }, /^还没送进去：.+，这一句自己会进去。$/, 'back'],
    [{ held: 'no', failed: 'window:dialog' }, /\S/, 'again back'],
    [{ held: 'lost', code: 'KQXD' }, /短码是「KQXD」就点「允许」/, 'quit'],
    [{ held: 'sending', code: '' }, /那边弹出了一个框，点「允许」/, 'quit'],
    [{ failed: 'unseen' }, /它的记录里没有这一句/, 'see'],
    [{ got_at: NOW }, /^done 已收到 11:00 \/ now 在工作 1 分钟 \/ wait 回执$/, 'how'],
    [{ got_at: NOW }, /^done 已收到 11:00 \/ bad 停着等你答 \/ wait 回执$/, 'see', member({ halt: { text: '停着等你答', box: true } })],
    [{ got_at: NOW }, /bad 停在半路：额度用完了/, 'how', member({ halt: { text: '停在半路：额度用完了' } })],
    [{ got_at: NOW }, /在工作/, 'how', member({ can: false })],
    [{ got_at: NOW }, /在工作/, '', member({ home: undefined })],
    [{ got_at: NOW, done_at: NOW + 20 * MIN }, /^done 已收到 11:00 \/ done 干了 20 分钟 \/ done 回执 11:20$/, 'how', undefined, 0, NOW + HOUR],
    [{ got_at: NOW, done_at: NOW + 20 * MIN }, /done 回执 11:20$/, '', undefined, 0, NOW + HOUR, true],
    [{ got_at: NOW, done_at: NOW + MIN, failed: 'stopped' }, /^done 已收到 11:00 \/ done 干了 1 分钟 \/ bad 没做完 11:01 \/ bad 被停下了$/, 'how'],
    [{ got_at: NOW, done_at: NOW + MIN, failed: 'gap' }, /^done 已收到 11:00 \/ wait 没看到收尾 \/ wait 中间断过一段，没读到$/, 'how'],
    [{ got_at: NOW, done_at: NOW + MIN, failed: 'quiet' }, /done 完了 11:01 \/ done 它没留话$/, 'how'],
    [{ done_at: NOW + MIN, failed: 'dead' }, /^bad 作废了 11:01 \/ bad 网络上这一件过期，没人接$/, ''],
  ]) {
    const [text, can] = way(trip, it, at, now, told), on = JSON.stringify([trip, told]);
    assert.match(text, words, on); assert.equal(can, acts, on);
  }
  assert.deepEqual([way({ failed: 'unseen' }, undefined)[1], way({ failed: 'unseen' }, member({ home: undefined }))[1]], ['see', ''], '不知道它的会话页在哪的，不给这个按钮');
});
test('撤不撤得回、看到了没有，照那边说的算', () => {
  assert.deepEqual([{ held: 'round' }, { held: 'click' }, { held: 'lost' }, { held: 'no' }, { held: 'sending' }, { held: 'step' }, {}, { held: 'round', got_at: 1 }].map(recallable), [true, true, true, true, false, false, false, false]);
  assert.deepEqual([undefined, {}, { held: 'lost' }, { got_at: 1 }, { done_at: 1, failed: 'dead' }].map((trip) => undelivered({ trip })), [false, true, true, false, false]);
});
test('「看它怎么做的」翻到哪：他那一句，它看到的那一刻；回执、半路先说的，从他那一句看起；找不到他那一句的，看它说的这一句；还没进去的、网络上的几件没有', () => {
  const list = said([page('a', 0, '对一遍', { trip: { got_at: NOW + 5 } }), { ...end(2, 10, '先看清单。', { re: 'a' }), id: 'word:s1:2', kind: 'word' }, end(3, 20, LOCK, { re: 'a' }), page('b', 30, click(LOCK, '换'), { re: 'end:s1:3', trip: { got_at: NOW + 31 } }), page('c', 40, '还没进去', { trip: { held: 'round' } }), end(12, 50, '柜子锁好了。'), net('t1', 60, '借个扳手'), back('t1', 70, '借了。')]);
  const first = { text: '对一遍', time: NOW + 5 };
  assert.deepEqual(list.map((s) => spotOf(s, list)), [first, first, first, { text: click(LOCK, '换'), time: NOW + 31 }, undefined, { text: '柜子锁好了。', time: NOW + 50, seq: 12 }, undefined, undefined]);
  assert.deepEqual(spotOf(list[2], list.slice(1)), { text: LOCK, time: NOW + 20, seq: 3 }, '他那一句没摆出来，就看它说的这一句');
  assert.deepEqual(spotOf(list[2], said([page('a', 0, '对一遍'), end(3, 20, LOCK, { re: 'a' })])), { text: LOCK, time: NOW + 20, seq: 3 }, '他那一句几时进去的还不知道，也看它说的这一句');
});
test('多久、头几个字', () => {
  assert.deepEqual([quoteHead('回「换」就换'), quoteHead('一二三四五六', 4)], ['「回『换』就换」', '「一二三四…」']);
  assert.deepEqual([0, 59_000, 60_000, 59 * MIN, HOUR, 125 * MIN].map(spanText), ['不到 1 分钟', '不到 1 分钟', '1 分钟', '59 分钟', '1 小时', '2 小时 5 分']);
  assert.deepEqual([headOf('短的一句'), headOf('**很长的**一句话，写到第十八个字以后就该截断了'), stepsOf({}, NOW).length], ['短的一句', '很长的一句话，写到第十八个字以后就该…', 3]);
});

// —— 四、从早到晚摆开 ——

const talk = (id, at, more = {}) => ({ id, at: NOW + at, by: ME, text: id, ...more });
test('按天隔开；单独聊的收成一张，后面说的长在同一张里，停了十分钟以上另起一张；和两位各聊各的', () => {
  const aside = { aside: A.id }, other = { aside: B.id };
  const out = entriesOf([talk('a', -30 * HOUR), talk('b', 0), talk('c', MIN, aside), talk('d', 2 * MIN), talk('e', 3 * MIN, aside), talk('f', 4 * MIN, other), talk('g', 14 * MIN, aside), talk('h', 15 * MIN, aside)], NOW + HOUR);
  assert.deepEqual(out.map((e) => (e.kind === 'aside' ? [e.withId, e.says.map((s) => s.id).join('')] : e.kind === 'said' ? e.said.id : e.text)), ['昨天', 'a', '今天', 'b', [A.id, 'ce'], 'd', [B.id, 'f'], [A.id, 'gh']]);
  assert.equal(new Set(out.map((e) => e.key)).size, out.length, '每一格的记号都不重');
});
test('只读来了还等着的几件：和后面的隔开，写明中间说过的没摆出来；去年的写上年份', () => {
  const out = entriesOf([talk('a', -400 * 24 * HOUR), talk('b', -3 * 24 * HOUR), talk('c', 0)], NOW + HOUR, NOW - HOUR);
  assert.deepEqual(out.map((e) => e.text ?? e.said.id), ['2030 年 4 月 1 日', 'a', '5 月 3 日', 'b', '上面这几件问得早，还等着；中间说过的没摆出来。', '今天', 'c']);
  assert.deepEqual(entriesOf([talk('c', 0)], NOW, NOW - HOUR).map((e) => e.kind), ['day', 'said'], '前面没有的，不写这一句');
});

// —— 五、房间和房里的人 ——

const PEER = { id: 'peer_a', address: '192.0.2.10:13080', url: 'http://192.0.2.10:13080/', paired: true, voice: true };
const row = (more = {}) => ({ id: 's1', name: '点检-三号线', harness: 'dsh', state: 'idle', can: ['read', 'say', 'stop'], at: NOW, node: 'peer_a', key: 'peer_a s1', where: '10', place: '192.0.2.10', asked: NOW, site: PEER.url, ...more });
const listed = (more = {}) => ({ id: A.id, name: A.name, harness: 'dsh', session: 's1', joined: true, live: true, ...more });
test('名单上的一位：对到会话清单上的那一行，说得进去的能说；说不了的每一种都写为什么', () => {
  const at = (it, r, node = PEER, all = true) => { const m = memberOf(it, r, node, all, NOW); return [m.can, m.busy, !!m.rests, !!m.mute, !!m.home, m.line.sign, m.no]; };
  assert.deepEqual(at(listed(), row()).slice(0, 5), [true, false, true, false, true]);
  assert.deepEqual(at(listed(), row({ state: 'working' })).slice(0, 5), [true, true, false, false, true]);
  assert.deepEqual(at(listed(), row({ state: 'lost', can: ['read'] })).slice(0, 2), [true, false], '断了的先记在这里，连上了再送');
  assert.match(at(listed(), row(), { ...PEER, voice: false })[6], /^那台还没开通「你本人的话」/);
  for (const more of [{ can: ['read'] }, {}, { state: 'lost' }]) { const got = at(listed(), row({ mute: 'exited', ...more })); assert.equal(got[0], false, '关了的说不了，那台还写着能说也一样'); assert.match(got[6], /^它没开着/); }
  const win = { harness: 'claude-code', session: undefined, id: 'synthetic-window-1/0000000000000001', name: '图纸整理' };
  assert.deepEqual(at(listed(win), undefined, undefined), [false, false, false, true, false, '还没报上来', '那台换上新版就能说。']);
  assert.deepEqual(at(listed({ ...win, live: false }), undefined, undefined)[5], '不在线');
  assert.deepEqual(at(listed(), undefined, undefined, false).slice(5), ['正在看', '正在看它在哪台上。']);
  assert.deepEqual(at(listed(), undefined, undefined).slice(3), [false, false, '没找到', '哪台的清单上都没有它，先说不了。']);
});
test('停在半路的：弹着题、等他批的写「停着等你答」，打开它的会话去答；别的写为什么；那台好几分钟没报过的不说停在哪', () => {
  const at = (more) => memberOf(listed(), row(more), PEER, true, NOW);
  assert.deepEqual(at({ state: 'stopped', why: 'choice', permits: [{ key: 'k', at: NOW, tool: 'Bash' }] }).halt, { text: '停着等你答', box: true });
  assert.match(at({ state: 'stopped', why: 'limit' }).halt.text, /^停在半路/);
  assert.deepEqual([at({ state: 'idle' }).halt, at({ state: 'stopped', why: 'limit', machine: { id: 'm', seen_at: NOW - HOUR } }).halt], [undefined, undefined]);
  assert.equal(at({ state: 'stopped', why: 'error' }).rests, true, '出错停下的，手上没有在做的');
});
test('没点名归谁：牵头的说得进去就是它，不然是头一位说得进去的；只有两位的、名字里写明直连的不算房间', () => {
  const some = (...cans) => cans.map((can, i) => member({ who: { ...A, id: `m${i}` }, can, ...(i === 1 ? { lead: true } : {}) }));
  assert.deepEqual([firstTo(some(true, true))?.who.id, firstTo(some(true, false, true))?.who.id, firstTo(some(false, false)), leadOf(some(true, true)).who.id, leadOf([member()]).who.id], ['m1', 'm0', undefined, 'm1', A.id]);
  assert.deepEqual([['备件对齐', 2], ['备件对齐', 3], ['备件四位直连', 4], ['', 0]].map(([name, n]) => isLink({ name, members: some(...Array(n).fill(true)) })), [true, false, true, true]);
});
test('刚进来先看着哪一位：没点名先说给的那位；一位都说不进去的，先看在干活的，再是看得到会话的，再是名单上头一位', () => {
  const at = (...all) => atFirst(all.map((more, i) => member({ who: { ...A, id: `m${i}` }, ...more })))?.who.id, no = { can: false }, blind = { can: false, home: undefined };
  assert.deepEqual([at({}, { lead: true }), at(blind, { lead: true, ...no }, {}), at(blind, no, { ...no, busy: true }), at(blind, no), at(blind, blind), at()], ['m1', 'm2', 'm2', 'm1', 'm0', undefined]);
});
test('房里几位的名字：开头和别的一位一样的去掉，留下看得出是谁的那一截；去掉以后分不清的写全名', () => {
  for (const [names, short] of [
    [['滨海车间--巡检组--夜班点检--排班', '滨海车间--仓库--备件盘点', '滨海车间--巡检组--滤芯对照', '滨海车间--仓库--润滑油用量', 'line3-overhaul-office'], ['夜班点检--排班', '备件盘点', '滤芯对照', '润滑油用量', 'line3-overhaul-office']],
    [['点检-三号线', '点检-四号线'], ['点检-三号线', '点检-四号线']],
    [['一组--排班', '二组--排班'], ['一组--排班', '二组--排班']],
    [['一组--早班--排班', '一组--夜班--排班'], ['早班--排班', '夜班--排班']],
    [['一组--排班', '一组--排班'], ['一组--排班', '一组--排班']],
    [['一组--排班', '一组--盘点', '排班'], ['一组--排班', '盘点', '排班']],
    [['一组', '一组--排班'], ['一组', '排班']],
    [['一组--', '一组--排班'], ['一组--', '排班']],
    [['一组--排班', '一组--排班--夜里'], ['排班', '夜里']],
    [['一组--排班--夜里', '一组--盘点', '排班--夜里', '排班--白天'], ['一组--排班--夜里', '盘点', '夜里', '白天']],
    [[], []],
  ]) assert.deepEqual(shortNames(names), short, names.join('，'));
});
test('房间清单上的签：等你定的最前，断了的其次，再是在干活的；一位都看不清的不说都空着', () => {
  const sign = (members, n = 0, chief = ME) => roomSign({ members, chief, asks: Array.from({ length: n }, (_, i) => ({ id: String(i), at: 0 })) }, ME.id).text, idle = member(), busy = member({ busy: true }), lost = member({ line: { state: 'lost' } }), blind = member({ home: undefined });
  assert.deepEqual([sign([lost, busy], 2), sign([lost, busy]), sign([busy, idle]), sign([idle]), sign([blind]), sign([]), sign([idle], 2, HIM)], ['等你定 2 件', '1 个断了', '1 个在干活', '都空着', '还没报上来', '还没有人', '都空着']);
  assert.deepEqual([waitsOf({ chief: ME, asks: [{ id: 'e1', at: 1 }] }, ME.id), waitsOf({ chief: HIM, asks: [{ id: 'e1', at: 1 }] }, ME.id)?.text, waitsOf({ chief: ME, asks: [] }, ME.id)], [{ text: '等你定 1 件', mine: true, first: 'e1' }, '等 何苗 定 1 件', undefined]);
});

// —— 六、手上的东西：怎么读、怎么送、怎么收回 ——

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((yes) => { setImmediate(yes); }); };
const pass = async (ms) => { await settle(); for (let left = ms; left > 0; left -= SECOND) { mock.timers.tick(Math.min(left, SECOND)); await settle(); } };
const live = () => new AbortController().signal;
const KEY = { node: 'peer_a', team: 'overhaul' }, ID = roomId(KEY), HAND = { own: true, time_zone: 'Asia/Shanghai' };
/** 一个假的市场。says 依次照 pages 答（最后一份一直用）；say、recall、again 照 how 答，能是一个答法，也能是一个函数 */
function world(over = {}) {
  let n = 0;
  const w = {
    log: [], told: [], lives: true, me: ME, nodes: [PEER], sessions: { peer_a: [row()] }, lists: { peer_a: { rooms: [{ team: KEY.team, name: '三号线大修', chief: { id: ME.id, name: '' }, members: [listed(), listed({ id: B.id, name: B.name, session: 's2' })], asks: [] }] } },
    pages: [{ rev: 1, says: [], asks: [] }], say: { ok: true }, recall: { ok: true, recalled: true }, again: { ok: true }, ...over,
  };
  const how = async (kind, ...args) => { w.log.push([kind, ...args]); const x = w[kind]; return typeof x === 'function' ? x(...args) : x; };
  const ok = (data) => ({ ok: true, data }), refuse = { ok: false, text: '合成的不行', unavailable: false };
  w.store = new RoomsStore({
    me: async () => w.me, rooms: async (id) => (typeof w.lists[id] === 'function' ? w.lists[id]() : w.lists[id] ? ok(w.lists[id]) : refuse),
    says: async (_key, ask) => { w.log.push(['says', ask]); const p = w.pages.length > 1 ? w.pages.shift() : w.pages[0]; return typeof p === 'function' ? p(ask) : p.ok === false ? p : ok(p); },
    say: (key, words, hand, _signal, waits, last) => how('say', words, { key, hand, waits, last }), again: (key, id, hand) => how('again', id, { key, hand }), recall: (key, id, hand) => how('recall', id, { key, hand }),
    id: () => `id-${++n}`, live: () => w.lives,
  });
  w.store.onTold((text) => w.told.push(text));
  /** 会话清单又读到一回：和「会话」页同一份，读到了就交过来。sessions 里没有的那台，还没读到 */
  w.urged = [];
  w.hear = async (more = {}) => {
    const lists = w.nodes && w.nodes.map((node) => ({ node, sessions: w.sessions[node.id] ?? null, asked: Date.now() }));
    w.store.hear({ lists, rows: allRows(lists ?? []), known: true, again: (id) => { w.urged.push(id); }, ...more }); await settle();
  };
  w.readAll = async () => { await w.hear(); await w.store.readAll(live()); await settle(); };
  w.open = async () => { w.store.enter(); await w.readAll(); w.store.pick(ID); await w.store.follow(live()); await settle(); return w; };
  w.room = () => w.store.get().rooms.find((r) => r.id === ID);
  w.sent = () => w.log.filter(([k]) => k === 'say').map(([, words]) => words);
  w.read = () => w.log.filter(([k]) => k === 'says').map(([, ask]) => ask);
  return w;
}
const timed = (name, run) => test(name, async () => { mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW }); try { await run(); } finally { mock.timers.reset(); } });

timed('读：名单、清单、说过的话各自到了就摆；没变的照旧是原来那一个，不叫页面重画；次序定了就不跑', async () => {
  const w = await world({ pages: [{ rev: 3, says: [page('a', 0, '对一遍')], asks: [] }, { rev: 3, says: [], asks: [] }] }).open(), now = w.store.get();
  assert.deepEqual([now.rooms.length, now.rooms[0].name, now.rooms[0].chief, now.rooms[0].members.map((m) => m.can), brief(now.rooms[0].says), now.silent], [1, '三号线大修', ME, [true, false], [['a', '对一遍']], []]);
  let drawn = 0; w.store.subscribe(() => { drawn++; });
  await pass(6_000); await w.store.follow(live()); await settle();
  assert.deepEqual([w.store.get() === now, drawn, w.read()], [true, 0, [{ since: undefined }, { since: 3 }]], '只问那以后变过的');
  w.lists.peer_a = { rooms: [{ ...w.lists.peer_a.rooms[0], team: 'night', last: page('z', MIN, '刚说的') }, w.lists.peer_a.rooms[0]] };
  await w.readAll();
  assert.deepEqual(w.store.get().rooms.map((r) => r.id), [ID, 'peer_a:night'], '新来的接在后面，看着的那一行不跑');
  w.store.enter();
  assert.deepEqual(w.store.get().rooms.map((r) => r.id), ['peer_a:night', ID], '离开再进来，重排一遍');
});
timed('换去看别的房：刚才在那一间读到的「等你定」照旧算数，不等半分钟一遍的清单；清单上有比它新的，照清单', async () => {
  const w = world({ pages: [{ rev: 3, says: [], asks: [] }, { rev: 4, says: [end(1, 0, LOCK)], asks: [{ id: 'end:s1:1' }] }] }), { rooms: [one] } = w.lists.peer_a, night = { ...one, team: 'night' }, mine = () => [w.room().asks.map((a) => a.id), w.room().last?.text];
  w.lists.peer_a = { rooms: [one, night] }; await w.open();
  assert.deepEqual(mine(), [[], undefined]);
  await pass(6_000); await w.store.follow(live()); await settle(); w.store.pick(roomId({ ...KEY, team: 'night' }));
  assert.deepEqual(mine(), [['end:s1:1'], LOCK]);
  await pass(SECOND); w.lists.peer_a = { rooms: [{ ...one, last: page('z', MIN, '换') }, night] }; await w.readAll();
  assert.deepEqual(mine(), [[], '换']);
});
timed('读：哪台慢，等两秒半就先摆别的；给不出名单的、读不到的写明哪台为什么；这一回没读成，留着上回读到的几间', async () => {
  const slow = { ...PEER, id: 'peer_b', address: '198.51.100.7:13080', url: 'http://198.51.100.7:13080/' }, w = world({ nodes: [PEER, slow], lists: { ...world().lists, peer_b: () => new Promise(() => {}) } });
  w.store.enter(); void w.readAll(); await settle();
  assert.equal(w.store.get().rooms, null);
  await pass(3_000);
  assert.deepEqual([w.store.get().rooms.length, w.store.get().canvases.length], [1, 2]);
  w.lists.peer_b = { rooms: [], old: true }; await w.readAll();
  assert.match(w.store.get().silent[0].text, /^那台的版本还给不出队的名单/);
  const lists = w.lists.peer_a; w.lists.peer_a = undefined; await w.readAll();
  assert.deepEqual([w.store.get().rooms.length, w.store.get().silent.map((s) => s.text).includes('合成的不行')], [1, true]);
  await w.hear({ problem: '合成的不行' });
  assert.deepEqual([w.store.get().problem, w.store.get().rooms.length], ['合成的不行', 1]);
  const { nodes } = w; w.nodes = null; await w.hear({ known: false }); assert.equal(w.store.get().rooms.length, 1, '换一页再回来，还没问清是谁：照旧摆上一回的');
  await w.hear({ problem: '只给市场属主看。', gone: true }); assert.deepEqual([w.store.get().rooms, w.store.get().problem], [[], '只给市场属主看。'], '不让看了的，一间都不留');
  w.nodes = nodes; w.lists.peer_a = lists; const back = w.hear(); assert.equal(w.store.get().rooms.length, 0, '又让看了：从头读，不摆以前手上的'); await back; assert.equal(w.store.get().rooms.length, 1);
});
timed('读：那边换过一份记录（回数倒退），手上的都不算，从头再读；收走了的去掉；往前翻的不盖掉新的', async () => {
  const w = await world({ pages: [{ rev: 9, says: [page('a', 0, '旧的'), page('b', 1, '要收走的')], asks: [], more: NOW }, { rev: 10, says: [{ id: 'b', gone: true }], asks: [] }, { rev: 10, says: [page('a', 0, '往前翻到的旧样子'), page('o', -50, '更早的')], asks: [] }, { rev: 2, says: [], asks: [] }, { rev: 2, says: [page('n', 5, '新的一份')], asks: [] }] }).open();
  await pass(6_000); await w.store.follow(live()); await settle();
  assert.deepEqual([brief(w.room().says), w.room().more, w.room().loose], [[['a', '旧的']], true, NOW - 1]);
  assert.equal(await w.store.older(ID), undefined);
  assert.deepEqual([brief(w.room().says), w.room().more, w.read().at(-1)], [[['o', '更早的'], ['a', '旧的']], undefined, { before: NOW }]);
  await pass(6_000); await w.store.follow(live()); await settle();
  assert.deepEqual([brief(w.room().says), w.read().slice(-2)], [[['n', '新的一份']], [{ since: 10 }, { since: undefined }]]);
});
timed('说一句：框里的字当场清掉，先摆「正在送」，服务端记下的换上来；同一句只送一次，照原样送，带着他亲手发的那一样', async () => {
  let yes; const w = await world({ say: () => new Promise((go) => { yes = go; }) }).open();
  w.store.write(ID, { words: '  把三号线的件列一张单  ' });
  const going = w.store.send(ID, A.id, {}, HAND); await settle();
  assert.deepEqual([w.store.draft(ID).words, w.room().says.map((s) => [s.text, s.to.id, s.trip])], ['', [['把三号线的件列一张单', A.id, { held: 'sending' }]]]);
  yes({ ok: true, said: page('id-1', 0, '把三号线的件列一张单', { trip: { got_at: NOW + 1 } }) }); await going; await settle();
  const [[, words, { hand, key }]] = w.log.filter(([k]) => k === 'say');
  assert.deepEqual([words, hand, key, w.room().says.map((s) => s.trip)], [{ to: A.id, text: '把三号线的件列一张单', id: 'id-1' }, HAND, KEY, [{ got_at: NOW + 1 }]]);
});
timed('没送过去的：字放回框里，写明为什么；这会儿又写了的接在后面，一个字不丢；那一句不留在房里', async () => {
  const w = await world({ say: { ok: false, text: '它刚离开。', unavailable: false } }).open();
  w.store.write(ID, { words: '第一句' }); const going = w.store.send(ID, B.id, { re: 'end:s2:1' }, HAND); w.store.write(ID, { words: '第二句' }); await going; await settle();
  assert.deepEqual([w.store.draft(ID), w.room().says], [{ words: '第一句\n第二句', to: B.id, why: '它刚离开。' }, []]);
  w.store.write(ID, { words: '再说一次', to: B.id, about: 'end:s2:1' }); await w.store.send(ID, B.id, { re: 'end:s2:1' }, HAND);
  assert.deepEqual(w.store.draft(ID), { words: '再说一次', to: B.id, about: 'end:s2:1', why: '它刚离开。' }, '说给谁、回的哪一件也照旧');
});
const C = { ...A, id: 'dsh/00000073', name: '选型-滤芯' }, three = () => { const w = world(); w.lists.peer_a.rooms[0].members.push(listed({ id: C.id, name: C.name, session: 's3' })); return w; };
timed('全页选中的只有一位：换了人，框里的字留着，写明原来是写给谁的，照着它问的那一件不带过去；换回去、改成别的话了就不写', async () => {
  const w = await three().open(), now = () => w.store.draft(ID), type = (words, more) => w.store.write(ID, { ...now(), words, ...more });
  w.store.aim(ID, A.id); assert.deepEqual([now(), strayOf(now())], [{ words: '', to: A.id }, undefined]);
  w.store.aim(ID, B.id); assert.deepEqual([now(), strayOf(now())], [{ words: '', to: B.id }, undefined], '还没写字的，换了就换了');
  w.store.aim(ID, A.id); type('先对三号线', { about: 'end:s1:3', why: '它刚离开。' }); const before = now();
  w.store.aim(ID, A.id); assert.equal(now(), before, '点的就是这一位，什么都不动');
  w.store.aim(ID, B.id); assert.deepEqual([now(), strayOf(now())], [{ words: '先对三号线', to: B.id, meant: { to: A.id, words: '先对三号线' } }, A.id]);
  w.store.aim(ID, C.id); assert.equal(strayOf(now()), A.id, '又换了一位，还是写给头一位的');
  type('先对三号线，再对四号线'); assert.equal(strayOf(now()), A.id, '接着写了几个字的，照样写明');
  w.store.aim(ID, A.id); assert.equal(strayOf(now()), undefined);
  w.store.aim(ID, B.id); assert.deepEqual([now().meant, strayOf(now())], [{ to: A.id, words: '先对三号线，再对四号线' }, A.id]);
  type('你那边呢'); assert.equal(strayOf(now()), undefined, '换成别的话了');
  w.store.aim(ID, C.id); assert.deepEqual([now().meant, strayOf(now())], [{ to: B.id, words: '你那边呢' }, B.id]);
});
timed('说完还停在这一位；没送过去的那几个字放回来时，他正看着别的一位，不把他带走，写明是写给谁的', async () => {
  const w = await three().open(), now = () => w.store.draft(ID);
  w.store.aim(ID, B.id); w.store.write(ID, { ...now(), words: '你数一下' }); await w.store.send(ID, B.id, {}, HAND); await settle();
  assert.deepEqual([now(), w.sent().map((x) => x.to)], [{ words: '', to: B.id }, [B.id]], '不跳回牵头的');
  w.say = { ok: false, text: '它刚离开。', unavailable: false }; w.store.write(ID, { ...now(), words: '再数一遍', about: null });
  const going = w.store.send(ID, B.id, {}, HAND); w.store.aim(ID, C.id); await going; await settle();
  assert.deepEqual([now(), strayOf(now())], [{ words: '再数一遍', to: C.id, why: '它刚离开。', meant: { to: B.id, words: '再数一遍' } }, B.id]);
  w.store.giveBack(ID, { words: '先别动那一批', to: C.id, about: 'end:s3:1' });
  assert.deepEqual([now().words, now().to, now().about, strayOf(now())], ['先别动那一批\n再数一遍', C.id, undefined, B.id], '框里还有写给别人的，照旧写明');
});
timed('各台的清单到齐了，才说得准先看着哪一位；哪台太慢，两秒半以后不再等它', async () => {
  const w = world({ sessions: {} }), done = () => [w.store.get().rooms !== null, w.store.get().settled];
  w.store.enter(); await w.readAll(); assert.deepEqual([done(), w.room().members[0].no], [[true, false], '正在看它在哪台上。']);
  w.sessions.peer_a = [row()]; await w.hear(); assert.deepEqual([done(), w.room().members[0].can], [[true, true], true]);
  const slow = world({ sessions: {} }); slow.store.enter(); await slow.readAll(); await pass(3_000);
  assert.equal(slow.store.get().settled, true);
});
timed('会话清单和「会话」页是同一份：交过来新的，名单上马上是新的；没变的不叫页面重画；头一次见到的那台，房间马上去读', async () => {
  const w = world(); w.store.enter(); await w.store.readAll(live()); assert.equal(w.store.get().rooms, null, '还不知道有哪几台');
  await w.hear(); assert.deepEqual(w.store.get().rooms.map((r) => r.id), [ID]);
  w.store.pick(ID); let rung = 0; w.store.subscribe(() => { rung++; }); const room = w.room();
  await pass(SECOND); await w.hear(); assert.deepEqual([rung, w.room() === room], [0, true]);
  w.sessions.peer_a = [row({ state: 'working' })]; await w.hear(); assert.deepEqual([rung, w.room().members[0].busy], [1, true]);
});
timed('右边打开的是选中那一位的会话；哪个会话是这间房里谁的，也认得出', async () => {
  const w = await three().open(), { node, session } = w.room().members[0].home;
  assert.equal(w.store.seat(), '', '还没点过谁');
  w.store.aim(ID, A.id); assert.deepEqual([w.store.seat(), w.store.whoIs(node, session), w.store.whoIs(node, '没有'), w.store.whoIs('peer_b', session)], [`${node} ${session}`, A.id, undefined, undefined]);
  w.store.aim(ID, B.id); assert.equal(w.store.seat(), '', '它还没报上来自己是哪个会话');
});
timed('房里有人在做的，那几位在的那台清单看得勤一点；刚读过、刚催过的不再催；都歇着的不催', async () => {
  const w = await world().open(); await pass(MIN); w.store.homes(); assert.deepEqual(w.urged, []);
  w.sessions.peer_a = [row({ state: 'working' })]; await w.hear(); w.store.homes(); assert.deepEqual(w.urged, [], '刚读过');
  await pass(11_000); w.store.homes(); w.store.homes(); assert.deepEqual(w.urged, ['peer_a']);
  await pass(11_000); w.store.homes(); assert.deepEqual(w.urged, ['peer_a', 'peer_a']);
});
timed('名字只留看得出是谁的那一截：名单、说过的话、最近一句都一个叫法，全名带着；已经离开的照那时候记的', async () => {
  const long = (who, name) => ({ ...who, name }), gone = { kind: 'agent', id: 'dsh/00000079', name: '三组--旧岗位', harness: 'dsh' }, [a, b] = ['三组--点检', '三组--盘点'];
  const w = world({ pages: [{ rev: 1, says: [page('a', 0, '对一遍', { to: long(A, a) }), net('t1', 5, '催一下', { by: long(B, b), to: long(A, a) }), net('t2', 9, '走了', { by: gone, to: long(A, a) })], asks: [] }] }); w.lists.peer_a.rooms[0].members = [listed({ name: a }), listed({ id: B.id, name: b, session: 's2' })];
  w.lists.peer_a.rooms.push({ ...w.lists.peer_a.rooms[0], team: 'night', last: net('t3', 1, '夜里说的', { by: long(B, b) }) }); await w.open();
  const night = w.store.get().rooms.find((r) => r.id === 'peer_a:night');
  assert.deepEqual([w.room().members.map((m) => [m.who.name, m.who.full]), w.room().says.map((s) => [s.by.name, s.to.name, s.to.full]), w.room().last.by.name, night.last.by.name], [[['点检', a], ['盘点', b]], [['林一', '点检', a], ['盘点', '点检', a], ['三组--旧岗位', '点检', a]], '三组--旧岗位', '盘点']);
});
timed('没收到准信的：再说同一句还用原来的编号，那边认得出，不会送两遍；记录里已经有了的就算送到了；隔了九分钟、换了字的是新的一句', async () => {
  const unsure = { ok: false, text: '没收到答复。', unavailable: false, unsure: true }, w = await world({ say: unsure }).open(), say = (text) => w.store.say(ID, A.id, text, {}, HAND);
  await say('对一遍'); await say('对一遍'); await say('再对一遍'); await pass(10 * MIN); await say('对一遍');
  assert.deepEqual(w.sent().map((x) => x.id), ['id-1', 'id-1', 'id-2', 'id-3']);
  w.pages = [{ rev: 2, says: [page('id-4', 0, '归档')], asks: [] }];
  assert.equal(await say('归档'), undefined, '记录里有这一句了');
  w.say = { ok: true }; await say('归档');
  assert.equal(w.sent().at(-1).id, 'id-5', '送到了的，再说就是又一句');
});
timed('登录换过了、它已经不在房里：一个字都不送，写明没有送出去', async () => {
  const w = await world().open();
  assert.match(await w.store.say(ID, '不在了', '好', {}, HAND), /没有送出去/);
  w.lives = false; w.store.write(ID, { words: '好' }); await w.store.send(ID, A.id, {}, HAND);
  assert.deepEqual([w.sent(), w.store.draft(ID).words], [[], '好']);
});
timed('点现成的回答：留五秒给他收回，收回了就一个字都没送；到点送一次，回的是哪一件、整句写法都带着；手快点两下只算一下', async () => {
  const ask = end(3, 0, LOCK), w = await world({ pages: [{ rev: 1, says: [ask], asks: [{ id: ask.id }] }] }).open(), s = () => w.room().says[0], [yes, no] = s().ask.left;
  w.store.settle(ID, s(), [yes], HAND); w.store.settle(ID, s(), [yes], HAND);
  assert.deepEqual([s().ask.left, s().ask.answers.length, w.room().asks, w.room().says.length], [undefined, 1, [], 1]);
  await pass(4_000);
  assert.equal(await w.store.undo(ID, s().ask.answers[0], HAND), undefined);
  assert.deepEqual([s().ask.left.length, w.sent()], [2, []]);
  await pass(10_000); assert.deepEqual(w.sent(), []);
  w.store.settle(ID, s(), [no], HAND); await pass(4_000); assert.deepEqual(w.sent(), []); await pass(2_000);
  assert.deepEqual(w.sent(), [{ to: A.id, text: click(LOCK, '先不换'), id: 'id-2', re: ask.id }]);
  await pass(20_000); assert.equal(w.sent().length, 1);
});
timed('点了还没送出去就关页面：马上送，告诉浏览器关了也要送完；没送过去的弹一句，写明是哪几个字', async () => {
  const ask = end(3, 0, LOCK, { aside: A.id }), w = await world({ pages: [{ rev: 1, says: [ask], asks: [{ id: ask.id }] }], say: { ok: false, text: '它刚离开。', unavailable: false } }).open();
  assert.equal(w.store.drafted, false);
  w.store.settle(ID, w.room().says[0], [w.room().says[0].ask.left[0]], HAND); assert.equal(w.store.drafted, true, '这会儿别换成新版');
  w.store.flush(); await settle();
  const [[, words, { last }]] = w.log.filter(([k]) => k === 'say');
  assert.deepEqual([words.aside, words.re, last, w.told], [true, ask.id, true, ['对「点检-三号线」说的「换」没有送过去。它刚离开。']]);
  await pass(10_000); assert.equal(w.sent().length, 1);
});
timed('撤回：原话和说给谁的还给他；来不及的照实说，那一句留着；没办成的写为什么', async () => {
  const lost = page('a', 0, '先别动那一批', { trip: { held: 'lost' }, re: 'end:s1:3' }), w = await world({ pages: [{ rev: 1, says: [lost], asks: [] }] }).open();
  w.recall = { ok: true, recalled: false }; assert.match(await w.store.recall(ID, 'a', HAND), /^来不及了/); assert.equal(w.room().says.length, 1);
  w.recall = { ok: false, text: '没问到。', unavailable: false }; assert.equal(await w.store.recall(ID, 'a', HAND), '没问到。');
  w.recall = { ok: true, recalled: true }; w.pages = [{ rev: 2, says: [{ id: 'a', gone: true }], asks: [] }];
  assert.deepEqual([await w.store.recall(ID, 'a', HAND), w.room().says], [{ words: '先别动那一批', to: A.id, about: 'end:s1:3' }, []]);
});
timed('再送一次：服务端说还没送过去，照实写；送过去了马上再读', async () => {
  const w = await world({ pages: [{ rev: 1, says: [page('a', 0, '归档', { trip: { held: 'lost', elsewhere: true } })], asks: [] }] }).open(), before = w.read().length;
  w.again = { ok: true, kept: 'browser' }; assert.match(await w.store.again(ID, 'a', HAND), /^还没送过去/);
  w.again = { ok: true }; assert.equal(await w.store.again(ID, 'a', HAND), undefined);
  assert.deepEqual([w.read().length > before, w.log.filter(([k]) => k === 'again').map(([, id, { hand }]) => [id, hand])], [true, [['a', HAND], ['a', HAND]]]);
});
timed('等他到那台去点「允许」：短码写在那一句旁边；不等了就停', async () => {
  let stopped = false; const w = await world({ say: (_words, { waits }) => new Promise((go) => { waits.confirm('KQXD'); waits.stop.addEventListener('abort', () => { stopped = true; waits.confirm(null); go({ ok: false, text: '没有再等，这句没有送过去，字还在。', unavailable: false }); }); }) }).open();
  w.store.write(ID, { words: '归档' }); const going = w.store.send(ID, A.id, {}, HAND); await settle();
  assert.equal(w.room().says[0].trip.code, 'KQXD');
  w.store.quit(w.room().says[0].id); await going;
  assert.deepEqual([stopped, w.store.draft(ID).words, w.room().says], [true, '归档', []]);
});
timed('几时再读：那边还没读完的一秒后再问；刚说过话的两秒一问；没有动静的五秒；换了一间马上读', async () => {
  const w = await world({ pages: [{ rev: 1, says: [], asks: [], reading: true }, { rev: 1, says: [], asks: [] }] }).open(), at = async (ms) => { const n = w.read().length; await pass(ms); await w.store.follow(live()); await settle(); return w.read().length - n; };
  assert.deepEqual([await at(0), await at(1_000), await at(4_000), await at(1_000)], [0, 1, 0, 1]);
  await w.store.say(ID, A.id, '好', {}, HAND); await settle();
  assert.deepEqual([await at(1_000), await at(1_000)], [0, 1]);
  w.store.pick(''); w.store.pick(ID); assert.equal(await at(0), 1);
});

// —— 七、接口答了什么，写成哪一句 ——

/** 市场那一头：依次照 how 答，[状态, 内容]；'断' 是没收到答复 */
let posts = [], gets = [], replies = [];
globalThis.fetch = async (url, init = {}) => {
  const how = replies.length > 1 ? replies.shift() : replies[0];
  if (init.method === 'POST') posts.push([url, JSON.parse(init.body), !!init.keepalive]); else gets.push(url);
  if (how === '断') throw new TypeError('fetch failed');
  return Response.json(how[1], { status: how[0] });
};
const start = (...how) => { posts = []; gets = []; replies = how; };
const words = { to: A.id, text: '对一遍', id: 'id-1' };
timed('说一句：报上哪一间、说给谁、编号、他亲手发的；记下的那一行拿得回来', async () => {
  const back1 = page('id-1', 0, '对一遍', { trip: {} }); start([200, { ok: true, said: back1 }]);
  assert.deepEqual(await sayIn(KEY, { ...words, re: 'end:s1:3', aside: true }, HAND, live(), undefined, true), { ok: true, said: back1 });
  assert.deepEqual(posts, [['/api/node-sessions/rooms/says', { ...KEY, action: 'say', to: A.id, text: '对一遍', re: 'end:s1:3', aside: true, request_id: 'id-1', ...HAND }, true]]);
});
timed('没收到答复的自己再送几次，编号不换；还没有的写不知道送到没有；明说了不行的写那一句，不说不知道', async () => {
  start('断', [504, { code: 'machine-silent' }], [200, { ok: true }]); let over; void sayIn(KEY, words, HAND, live()).then((r) => { over = r; }); await pass(10_000);
  assert.deepEqual([over, posts.length, new Set(posts.map(([, b]) => b.request_id)).size], [{ ok: true }, 3, 1]);
  start('断'); over = undefined; void sayIn(KEY, words, HAND, live()).then((r) => { over = r; }); await pass(30_000);
  assert.deepEqual([over.ok, over.unsure, posts.length], [false, true, 3]);
  start([404, { code: 'room_member_gone', error: '它已经不在这间房里了。' }]);
  assert.deepEqual(await sayIn(KEY, words, HAND, live()), { ok: false, text: '它已经不在这间房里了。', unavailable: false });
  start([401, { code: 'node_session_login_required', error: 'synthetic' }]); const out = await sayIn(KEY, words, HAND, live());
  assert.deepEqual([out.unavailable, out.unsure], [true, undefined]);
});
timed('头一次从这个浏览器说：把短码交出去，三秒一问；他不等了就停，写明没有送过去', async () => {
  const codes = [], stop = new AbortController(), waits = { confirm: (c) => codes.push(c), stop: stop.signal }; let over;
  start([409, { code: 'browser-asks', confirm: 'KQXD' }]); void sayIn(KEY, words, HAND, live(), waits).then((r) => { over = r; }); await pass(7_000);
  assert.deepEqual([posts.length, codes[0], over], [3, 'KQXD', undefined]);
  stop.abort(); await pass(3_000);
  assert.deepEqual([over.ok, /没有送过去，字还在/.test(over.text), codes.at(-1)], [false, true, null]);
});
timed('读一间房：从头读的不带回数，接着读的带；往前翻的带时刻；没给全的不当成空的', async () => {
  start([200, { ok: true, rev: 4, says: [], asks: [], more: 7, ledger: false, trouble: { code: 'x', error: '那台没应答。' } }]);
  const first = await getSays(KEY, {}, live()); await getSays(KEY, { since: 4 }, live()); await getSays(KEY, { before: 7 }, live());
  assert.deepEqual([first.data.rev, first.data.more, first.data.ledger, first.data.reading, typeof first.data.trouble], [4, 7, false, undefined, 'string']);
  assert.deepEqual(gets.map((u) => [...new URL(u, 'http://market.example').searchParams.keys()].slice(2)), [[], ['since'], ['before']]);
  start([200, { ok: true }]); assert.deepEqual([(await getSays(KEY, {}, live())).ok, (await getRooms('peer_a', live())).ok], [false, false]);
  start([200, { ok: true, rooms: [], old: true }]); assert.deepEqual(await getRooms('peer_a', live()), { ok: true, data: { rooms: [], old: true } });
});
timed('替他送进去的：只报编号，不说是他亲手点的；还没进去的写为什么，登录过期了就不再来问；「会话」页说的照旧走那一条', async () => {
  const give = async (how, session = `${ROOM}overhaul`) => { start(how); return deliverSaid('peer_a', session, 'id-1', live()); };
  assert.deepEqual(await give([200, { ok: true, said: page('id-1', 0, '好', { trip: {} }) }]), { put: 'in' });
  const [[url, { request_id, ...body }]] = posts; assert.deepEqual([url, body, /^\S{16,}$/.test(request_id)], ['/api/node-sessions/rooms/says', { ...KEY, action: 'again', said: 'id-1' }, true]);
  assert.deepEqual([await give([200, { ok: true, kept: 'old' }]), await give([200, { ok: true, said: page('id-1', 0, '好', { trip: { held: 'lost' } }) }]), await give([200, { ok: true, said: page('id-1', 0, '好', { trip: { held: 'lost', failed: 'window:draft' } }) }])], [{ put: 'kept', why: 'old' }, { put: 'kept', why: 'silent' }, { put: 'kept', why: 'draft' }]);
  assert.deepEqual([await give([500, {}]), await give('断'), await give([401, { code: 'node_session_login_required' }]), await give([403, { code: 'node_session_owner_required' }])], [null, null, undefined, undefined]);
  assert.deepEqual([await give([200, { put: 'in' }], 's1'), posts[0][0], posts[0][1].action], [{ put: 'in' }, '/api/node-sessions/messages', 'deliver']);
});
timed('撤回、再送一次各带各的新编号；没问到的写不知道撤没撤', async () => {
  start([200, { ok: true, recalled: true }]); assert.deepEqual(await takeBack(KEY, 'id-1', HAND, live()), { ok: true, recalled: true });
  assert.deepEqual([posts[0][1].action, posts[0][1].said, posts[0][1].own, posts[0][1].request_id !== 'id-1'], ['recall', 'id-1', true, true]);
  start('断'); let over; void takeBack(KEY, 'id-1', HAND, live()).then((r) => { over = r; }); await pass(30_000); assert.match(over.text, /不知道撤没撤/);
  start([200, { ok: true, kept: 'browser' }]); assert.deepEqual(await sayAgain(KEY, 'id-1', HAND, live()), { ok: true, kept: 'browser' });
});

let bad = 0;
for (const [name, run] of checks) {
  try { await run(); console.log(`✓ ${name}`); } catch (e) { bad++; console.log(`✗ ${name}\n${String(e.stack).slice(0, 1600)}`); }
}
console.log(`rooms-page-unit: ${checks.length - bad} 过 / ${bad} 败`);
process.exit(bad ? 1 : 0);
