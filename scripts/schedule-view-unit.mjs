/**
 * 各台机器上的定时（web/src/schedule-view.ts、use-schedules.ts 读的 getSchedules）：多久跑一次怎么说、晚没晚、是不是刚被停下、送得到送不到、怎么排、哪几条要提醒他、那台答不了的写什么。
 * 「多久跑一次」右边的字，是拿 DSH 自己「自动化任务」页那个函数说出来的，抄在这里：同一条在两处读到的要是同一句。名字都是现编的。
 *   node scripts/schedule-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { getSchedules } from '../web/src/node-session.ts';
import { justPaused, laidOut, lateBy, noted, noticesOf, ruleText, shutOut, timerLine } from '../web/src/schedule-view.ts';
import { clockOf, newMarks, withSeen, forget } from '../web/src/sessions-view.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, NOW = Date.parse('2026-12-24T12:00:00+08:00'), HERE = 'Asia/Shanghai';
const says = (all) => assert.deepEqual(all.map(([rule]) => ruleText(rule, HERE)), all.map(([, text]) => text));
const cron = (all, zone = HERE) => says(all.map(([expression, text]) => [{ kind: 'cron', expression, zone }, text]));
const calendar = (all, start = 'DTSTART;TZID=Asia/Shanghai:20260501T090000') => says(all.map(([rule, text]) => [{ kind: 'rrule', expression: `${start}\nRRULE:${rule}` }, text]));
/** 一条照常跑着的：每天 09:00，下次明天，上次今天 */
const daily = (more = {}) => ({ id: 's1', title: '每日点检汇总', status: 'active', rule: { kind: 'daily', time: '09:00:00.000', zone: HERE }, target: 'session', session: 'session-1', session_name: '点检排班', next_at: NOW + 21 * HOUR, last_at: NOW - 3 * HOUR, last_due: NOW - 3 * HOUR, updated_at: NOW - 3 * HOUR, ...more });

console.log('一、多久跑一次');
await test('隔一阵跑一次的、只跑一次的、每天每周的；时刻去掉零秒，不照这个浏览器时区走的写明是哪个', () => says([
  [{ kind: 'every', seconds: 30 }, '每 30 秒'], [{ kind: 'every', seconds: 90 }, '每 90 秒'], [{ kind: 'every', seconds: 300 }, '每 5 分钟'], [{ kind: 'every', seconds: 5400 }, '每 90 分钟'], [{ kind: 'every', seconds: 7200 }, '每 2 小时'], [{ kind: 'every', seconds: 86400 }, '每 1 天'],
  [{ kind: 'at' }, '仅一次'], [{ kind: 'after' }, '仅一次'],
  [{ kind: 'daily', time: '09:00:00.000', zone: HERE }, '每天 09:00'], [{ kind: 'daily', time: '07:05:20.000', zone: HERE }, '每天 07:05:20'], [{ kind: 'daily', time: '09:00:00.000', zone: 'UTC' }, '每天 09:00（UTC）'],
  [{ kind: 'weekly', time: '09:30:00.000', zone: HERE, days: [1, 3] }, '每周一、三 09:30'], [{ kind: 'weekly', time: '09:30:00.000', zone: 'America/New_York', days: [7] }, '每周日 09:30（America/New_York）'],
]));
await test('五格的写法：每几分钟、每几小时、哪几点、点里头每几分钟', () => {
  cron([['* * * * *', '每分钟'], ['*/5 * * * *', '每 5 分钟'], ['0,30 * * * *', '每 30 分钟'], ['0 * * * *', '每小时'], ['30 * * * *', '每天 每小时的第 30 分钟'], ['0 */2 * * *', '每 2 小时'],
    ['0 9 * * *', '每天 09:00'], ['0 9,15 * * *', '每天 09:00、15:00'], ['0 0-23 * * *', '每天 00 至 23 点的第 0 分钟'], ['*/5 9-17 * * *', '每天 09 至 17 点内每 5 分钟'], ['* 9 * * *', '每天 09 点的每分钟'], ['5,20,35,50 9,15 * * *', '每天 09、15 点的第 5、20、35、50 分钟']]);
  cron([['*/5 * * * *', '每 5 分钟（UTC）']], 'UTC');
});
await test('五格的写法：哪几天、哪几个月；几号和周几都写了的，两样都要对上还是对上一样就跑，分清', () => cron([
  ['30 9-17 * * 1-5', '周一至周五 09 至 17 点的第 30 分钟'], ['0 9 * * 5-7', '周五至周日 09:00'], ['0 9 * * 6,0', '周六、周日 09:00'], ['0 9 * * 1,3', '周一、周三 09:00'],
  ['0 9 1,15 * *', '每月 1、15 日 09:00'], ['0 9 1 1,6 *', '每月 1 日（一月、六月） 09:00'], ['0 9 * */3 *', '每天（一月、四月、七月、十月） 09:00'],
  ['0 9 1 * 1-5', '每月 1 日或周一至周五 09:00'], ['0 9 */10 * 1-5', '每月 1、11、21、31 日且周一至周五 09:00'],
]));
await test('日历规则：表单选得出来的那几种', () => {
  calendar([['FREQ=DAILY;COUNT=1', '仅一次'], ['FREQ=MINUTELY;INTERVAL=15', '每 15 分钟'], ['FREQ=HOURLY', '每 1 小时'], ['FREQ=DAILY', '每天 09:00'], ['FREQ=DAILY;INTERVAL=3', '每 3 天 09:00'], ['FREQ=DAILY;BYHOUR=8;BYMINUTE=5', '每天 08:05'],
    ['FREQ=WEEKLY;BYDAY=MO,WE', '每周一、三 09:00'], ['FREQ=WEEKLY;INTERVAL=2;BYDAY=SU', '每 2 周的周日 09:00'], ['FREQ=MONTHLY;BYMONTHDAY=5,-1;BYSETPOS=1', '每月 5 日 09:00，不足该日则月末'], ['FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=31,-1;BYSETPOS=1', '每 2 个月的 31 日 09:00，不足该日则月末']]);
  calendar([['FREQ=DAILY', '每天 01:30（UTC）']], 'DTSTART:20260501T013000Z');
  calendar([['FREQ=DAILY;COUNT=1', '仅一次'], ['FREQ=HOURLY;INTERVAL=2', '每 2 小时']], 'DTSTART;TZID=America/New_York:20260501T013000');
});
await test('日历规则：智能体自己写的，那边的表单选不出来，这里照样说得出来', () => {
  calendar([['FREQ=DAILY;BYHOUR=10,17;BYMINUTE=0', '每天 10:00、17:00'], ['FREQ=DAILY;BYMINUTE=0;BYHOUR=17,9,10', '每天 09:00、10:00、17:00'], ['FREQ=DAILY;BYHOUR=8', '每天 08:00'], ['FREQ=DAILY;BYHOUR=9,10,11,12,13,14,15,16,17,18;BYMINUTE=0,30', '每天 09 至 18 点内每 30 分钟'],
    [`FREQ=DAILY;BYHOUR=${[...Array(24).keys()]};BYMINUTE=0`, '每小时'], ['FREQ=DAILY;BYHOUR=0,2,4,6,8,10,12,14,16,18,20,22;BYMINUTE=0', '每 2 小时'], ['FREQ=DAILY;INTERVAL=2;BYHOUR=9,21;BYMINUTE=30;BYSECOND=0', '每 2 天 09:30、21:30'], ['FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '每周一、二、三、四、五 09:00'], ['FREQ=DAILY;BYMONTH=1,4', '每天（一月、四月） 09:00'],
    ['FREQ=WEEKLY', '每周五 09:00'], ['FREQ=WEEKLY;BYDAY=TH,MO;BYHOUR=9,15;BYMINUTE=0', '每周一、四 09:00、15:00'], ['FREQ=MONTHLY', '每月 1 日 09:00'], ['FREQ=MONTHLY;BYMONTHDAY=15,1', '每月 1、15 日 09:00'], ['FREQ=MONTHLY;BYMONTHDAY=-1;BYHOUR=18;BYMINUTE=0', '每月最后一天 18:00'], ['FREQ=MONTHLY;BYMONTHDAY=15,-1', '每月 15 日和最后一天 09:00'],
    ['FREQ=MONTHLY;BYDAY=1MO,-1FR', '每月第 1 个周一、最后一个周五 09:00'], ['FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2', '每月第 2 个周一 09:00'], ['FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '每月最后一个工作日（周一至周五） 09:00'], ['FREQ=YEARLY', '每年 5 月 1 日 09:00'], ['FREQ=YEARLY;BYMONTH=1,7;BYMONTHDAY=5', '每年 1、7 月 5 日 09:00']]);
  calendar([['FREQ=WEEKLY', '每周日 09:00']], 'DTSTART;TZID=Asia/Shanghai:20260503T090000');
  // 几秒不说
  calendar([['FREQ=DAILY', '每天 09:00']], 'DTSTART;TZID=Asia/Shanghai:20260501T090020');
});
await test('日历规则：有个头的，写明共几次，或者到哪一刻；那一刻照它自己的时区说', () => {
  calendar([['FREQ=DAILY;COUNT=4', '每天 09:00，共 4 次'], ['FREQ=MINUTELY;INTERVAL=5;COUNT=3', '每 5 分钟，共 3 次'], ['FREQ=WEEKLY;BYDAY=MO;COUNT=1', '仅一次'], ['FREQ=DAILY;BYHOUR=10,17;BYMINUTE=0;UNTIL=20260630T160000Z', '每天 10:00、17:00，到 2026-07-01 00:00 为止']]);
  calendar([['FREQ=DAILY;UNTIL=20260630T160000Z', '每天 09:00（America/New_York），到 2026-06-30 12:00 为止']], 'DTSTART;TZID=America/New_York:20260501T090000');
});
await test('认不出来的只写「自定义」：不猜，也不把原样的写法摆给人看', () => {
  const own = (all) => all.map((x) => [x, '自定义']);
  cron(own(['0 9 L * *', '0 9 * *', '0 9 * * 1 2027', '0 24 * * *', '*/0 * * * *', '0 9 * * MON', '9-5 * * * *']));
  cron(own(['0 9 L * *']), 'UTC');
  // 一个月里挑的、一年里数第几周的、倒着数第几天的、对不上数的：说不准的都不说
  calendar(own(['FREQ=DAILY;BYHOUR=8,9;BYMINUTE=5;BYSETPOS=2', 'FREQ=DAILY;BYHOUR=8;BYMINUTE=5;BYSETPOS=2', 'FREQ=DAILY;INTERVAL=2;BYDAY=MO', 'FREQ=DAILY;INTERVAL=2;BYMONTH=1', 'FREQ=WEEKLY;BYDAY=1MO', 'FREQ=WEEKLY;BYDAY=MO,WE;BYSETPOS=1', 'FREQ=WEEKLY;BYDAY=周一',
    'FREQ=MONTHLY;BYDAY=MO', 'FREQ=MONTHLY;BYDAY=MO,WE;BYSETPOS=1', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1;BYHOUR=9,10', 'FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=3', 'FREQ=MONTHLY;BYDAY=-2FR', 'FREQ=MONTHLY;BYMONTHDAY=-2', 'FREQ=MONTHLY;BYMONTHDAY=5,-1;BYSETPOS=1;BYHOUR=9,10', 'FREQ=MONTHLY;BYMONTHDAY=1,2;BYSETPOS=1', 'FREQ=MONTHLY;BYMONTHDAY=0',
    'FREQ=YEARLY;BYWEEKNO=3', 'FREQ=YEARLY;BYMONTHDAY=5', 'FREQ=YEARLY;INTERVAL=2', 'FREQ=YEARLY;BYDAY=1MO', 'FREQ=HOURLY;BYMINUTE=5', 'FREQ=DAILY;BYHOUR=24', 'FREQ=DAILY;BYHOUR=', 'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;UNTIL=20260630', 'FREQ=SECONDLY', 'INTERVAL=2']));
  calendar(own(['FREQ=DAILY;UNTIL=20260630T160000Z']), 'DTSTART;TZID=Nowhere/Land:20260501T090000');
  says([[{ kind: 'moon' }, '自定义'], [{ kind: 'every' }, '自定义'], [{ kind: 'weekly', time: '09:00:00.000', days: [] }, '自定义'], [{ kind: 'rrule', expression: '看不懂的' }, '自定义'], [{ kind: 'rrule', expression: 'RRULE:FREQ=DAILY' }, '自定义'], [{ kind: 'cron' }, '自定义']]);
});

console.log('二、晚没晚、停没停、送不送得到');
await test('晚过 15 分钟、也晚过它自己的一个周期才算；周期比一天长的照一天算；头一次还没跑过的照 15 分钟', () => {
  const late = (by, every) => lateBy(daily({ next_at: NOW - by, last_due: every && NOW - by - every }), NOW);
  assert.deepEqual([late(15 * MIN, 5 * MIN), late(15 * MIN + 1, 5 * MIN)], [0, 15 * MIN + 1]);
  assert.deepEqual([late(HOUR, HOUR), late(HOUR + 1, HOUR)], [0, HOUR + 1]);
  assert.deepEqual([late(DAY, 7 * DAY), late(DAY + 1, 7 * DAY)], [0, DAY + 1]);
  assert.deepEqual([late(15 * MIN), late(16 * MIN)], [0, 16 * MIN]);
  assert.equal(lateBy(daily({ next_at: NOW - HOUR, last_due: NOW }), NOW), HOUR, '上一次的时刻反倒在后面的，不拿它算周期');
});
await test('还没到点的、正在跑的、停着的、结束了的，都不算晚；送不到的另说', () => {
  const at = { next_at: NOW - 3 * DAY, last_due: undefined };
  assert.deepEqual([daily(), daily({ ...at, running: true }), daily({ ...at, status: 'paused' }), daily({ ...at, status: 'ended' }), daily({ next_at: undefined }), daily({ ...at, archived: true })].map((s) => lateBy(s, NOW)), [0, 0, 0, 0, 0, 0]);
  assert.equal(shutOut(daily({ ...at, archived: true })), true);
  // 每次新开一个会话的，上一个归档了不碍事
  const fresh = daily({ ...at, archived: true, target: 'new' });
  assert.deepEqual([shutOut(fresh), lateBy(fresh, NOW)], [false, 3 * DAY]);
  assert.deepEqual([shutOut(daily()), shutOut(daily({ archived: true, status: 'paused' }))], [false, false]);
});
await test('两天以内停的才算刚停下；头两分钟先不说：重置会话的时候，那台自己停一下又放回去', () => {
  const off = (ago) => justPaused(daily({ status: 'paused', updated_at: ago === undefined ? undefined : NOW - ago }), NOW);
  assert.deepEqual([off(MIN), off(2 * MIN), off(3 * MIN), off(DAY), off(2 * DAY), off(3 * DAY), off()], [false, false, true, true, false, false, false]);
  assert.equal(justPaused(daily({ updated_at: NOW - HOUR }), NOW), false);
});

console.log('三、一行写什么');
const line = (more, fresh) => { const { sign, when, into } = timerLine(daily(more), NOW, HERE, fresh); return [sign && `${sign.text} ${sign.tone}`, when, into]; };
const at = (ms) => clockOf(ms, NOW);
await test('照常跑着的：下次、多久一次、上次、送进哪个会话，没有签；在跑的不写下次', () => {
  assert.deepEqual(line(), [undefined, `下次 ${at(NOW + 21 * HOUR)} · 每天 09:00 · 上次 ${at(NOW - 3 * HOUR)}`, '送进 点检排班']);
  assert.deepEqual(line({ running: true }), ['在跑 working', `每天 09:00 · 上次 ${at(NOW - 3 * HOUR)}`, '送进 点检排班']);
  assert.deepEqual(line({ next_at: undefined, last_at: undefined }), [undefined, '每天 09:00', '送进 点检排班']);
});
await test('晚了的写晚了多久、该几点跑；停着的写几时动的、谁停的没有记录；已结束的、送不到的各写各的', () => {
  assert.deepEqual(line({ next_at: NOW - 3 * HOUR, last_at: undefined, last_due: undefined }), ['晚了 3 小时 broken', `该在 ${at(NOW - 3 * HOUR)} 跑 · 每天 09:00`, '送进 点检排班']);
  const off = { status: 'paused', next_at: undefined, last_at: undefined, updated_at: NOW - HOUR };
  assert.deepEqual(line(off), ['已暂停 plain', `${at(NOW - HOUR)} 停的或改的，谁停的没有记录 · 每天 09:00`, '送进 点检排班']);
  assert.equal(line(off, true)[0], '已暂停 waiting');
  assert.equal(line({ ...off, updated_at: undefined })[1], '几时停的、谁停的，都没有记录 · 每天 09:00');
  assert.deepEqual(line({ status: 'ended', next_at: undefined })[0], '已结束 plain');
  assert.deepEqual([line({ archived: true })[0], line({ archived: true })[2]], ['送不到 broken', '送进 点检排班，它已经归档了']);
});
await test('送到哪里：每次新开的、头一次才新开的、那台没说名字的', () => {
  assert.equal(line({ target: 'new', session: undefined, session_name: undefined })[2], '每次新开一个会话');
  assert.equal(line({ target: 'new_once', session: undefined, session_name: undefined })[2], '头一次跑的时候新开一个会话，以后都送进那一个');
  assert.equal(line({ target: 'new_once' })[2], '送进 点检排班');
  assert.equal(line({ session_name: undefined })[2], '送进哪个会话，那台没说');
});

console.log('四、提醒他的几条');
const timed = (schedules, more = {}) => ({ node: 'n1', where: '.10', timers: { now: NOW, total: schedules.length, schedules }, at: NOW, ...more });
const late = daily({ id: 'a', next_at: NOW - 3 * HOUR, last_due: undefined }), off = daily({ id: 'b', status: 'paused', updated_at: NOW - HOUR });
await test('只提醒两种：该跑没跑、刚被停下；晚了的在前。照常的、早就停着的、送不到的不提醒；没读到的那台不当成没有事，也不编', () => {
  const all = [timed([off, daily({ id: 'c' }), late, daily({ id: 'd', status: 'paused', updated_at: NOW - 9 * DAY }), daily({ id: 'e', archived: true, next_at: NOW - 9 * DAY })]), { node: 'n2', where: '.11', problem: '那台没读成' }];
  assert.deepEqual(noticesOf(all, {}).map((n) => [n.key, n.kind, n.at]), [['timer n1 a', 'late', NOW - 3 * HOUR], ['timer n1 b', 'paused', NOW - HOUR]]);
});
await test('点过「知道了」就不再说，能撤回；同一条下一次又晚了、又停了，再说一次。那台的钟快也收得掉', () => {
  const marks = newMarks(NOW), all = [timed([late, off])], [first] = noticesOf(all, marks.seen);
  const told = withSeen(marks, noted(first, NOW + MIN));
  assert.deepEqual(noticesOf(all, told.seen).map((n) => n.key), ['timer n1 b']);
  assert.deepEqual(noticesOf(all, forget(told, noted(first)).seen).length, 2);
  const again = [timed([{ ...late, next_at: NOW + 2 * DAY }], { timers: { now: NOW + 5 * DAY, total: 1, schedules: [{ ...late, next_at: NOW + 2 * DAY }] } })];
  assert.deepEqual(noticesOf(again, told.seen).map((n) => n.key), ['timer n1 a']);
  const ahead = [timed([daily({ id: 'b', status: 'paused', updated_at: NOW + HOUR })], { timers: { now: NOW + 2 * HOUR, total: 1, schedules: [daily({ id: 'b', status: 'paused', updated_at: NOW + HOUR })] } })];
  assert.deepEqual(noticesOf(ahead, withSeen(marks, noted(noticesOf(ahead, {})[0], NOW)).seen), []);
  // 停了好几天、早就晚了的，也收得掉：不看「一天以前的都当看过」那条线
  const old = [timed([daily({ id: 'a', next_at: NOW - 9 * DAY, last_due: undefined })])];
  assert.equal(noticesOf(old, marks.seen).length, 1);
  assert.deepEqual(noticesOf(old, withSeen(marks, noted(noticesOf(old, {})[0], NOW)).seen), []);
});

console.log('五、怎么摆');
const s = (id, more) => daily({ id, ...more }), ids = (list) => list.map((v) => v.id), both = (list) => list.map(({ of, s: one }) => `${of.where} ${one.id}`);
await test('在用的，几台的合在一起：晚了的在前，再是正在跑的，别的照下次几点，近的在前；到点也送不到的单独一组；停着的、已结束的一条不混进来', () => {
  const all = [timed([s('later', { next_at: NOW + DAY }), s('off', { status: 'paused' }), s('late', { next_at: NOW - 5 * DAY }), s('shut-far', { archived: true, next_at: NOW + 2 * DAY })]),
    timed([s('soon', { next_at: NOW + HOUR }), s('gone', { status: 'ended' }), s('runs', { running: true, next_at: NOW + 9 * DAY }), s('someday', { next_at: undefined }), s('shut-near', { archived: true, next_at: NOW + HOUR })], { node: 'n2', where: '.11' })];
  const { on, shut } = laidOut(all, new Set());
  assert.deepEqual([both(on), both(shut)], [['.10 late', '.11 runs', '.11 soon', '.10 later', '.11 someday'], ['.11 shut-near', '.10 shut-far']]);
});
await test('晚没晚照各台自己的钟：同一刻该跑的，钟慢的那台还没到', () => {
  const at = (now, where) => timed([s('x', { next_at: NOW - HOUR, last_due: undefined }), s('y', { next_at: NOW - 2 * HOUR, last_due: undefined })], { node: where, where, timers: { now, total: 2, schedules: [s('x', { next_at: NOW - HOUR, last_due: undefined }), s('y', { next_at: NOW - 2 * HOUR, last_due: undefined })] } });
  assert.deepEqual(both(laidOut([at(NOW - 2 * HOUR, '慢'), at(NOW, '快')], new Set()).on), ['快 y', '快 x', '慢 y', '慢 x']);
});
await test('每台一行：几条在用、几条送不到；停着的、已结束的收在里头，新动过的在前；要看一眼的已经摆在上面，在用的里头不再摆，这一行说的是那台一共几条，照样算着；没读到的那台也有一行', () => {
  const mine = timed([s('a', { next_at: NOW - 5 * DAY }), s('b'), s('shut', { archived: true }), s('off-old', { status: 'paused', updated_at: NOW - 9 * DAY }), s('off-new', { status: 'paused', updated_at: NOW - 3 * DAY }), s('off-now', { status: 'paused', updated_at: NOW - HOUR }), s('end-old', { status: 'ended', updated_at: NOW - 9 * DAY }), s('end-new', { status: 'ended', updated_at: NOW - DAY })]);
  const all = [mine, { node: 'n2', where: '.11', problem: '那台没读成' }], { on, places } = laidOut(all, new Set(noticesOf(all, {}).map((n) => n.key)));
  assert.deepEqual(both(on), ['.10 b']);
  assert.deepEqual(places.map((p) => [p.of.where, p.on, p.shut, ids(p.paused), ids(p.ended)]), [['.10', 2, 1, ['off-now', 'off-new', 'off-old'], ['end-new', 'end-old']], ['.11', 0, 0, [], []]]);
});

console.log('六、那台答不了的');
const answer = async (status, body) => { const real = globalThis.fetch; globalThis.fetch = async (url) => { asked = String(url); return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }; try { return await getSchedules('n 1', new AbortController().signal); } finally { globalThis.fetch = real; } };
let asked = '';
await test('答得上的原样给；没装的、版本不对的、没升级的、不认他的、没读成的，各写各的', async () => {
  const good = { ok: true, now: NOW, total: 1, schedules: [daily()] };
  assert.deepEqual(await answer(200, good), { ok: true, data: good });
  assert.equal(asked, '/api/node-sessions/schedules?node=n+1');
  const no = async (status, body) => { const r = await answer(status, body); return [r.text, !!r.unavailable]; };
  assert.deepEqual(await no(501, { code: 'no-schedules', why: 'absent' }), ['那台没装定时。', true]);
  assert.deepEqual(await no(501, { code: 'no-schedules', why: 'version' }), ['那台的定时版本不对，读不出来。', true]);
  assert.deepEqual(await no(501, { code: 'no-schedules', why: 'constructor' }), ['那台现在读不到定时。', true]);
  assert.deepEqual(await no(502, { code: 'schedules-failed' }), ['那台没读成，过一会儿再看。', false]);
  assert.deepEqual(await no(409, { code: 'node_schedules_node_version', error: '那台的 A2A-NET 还没升级，还看不到它的定时' }), ['那台的 A2A-NET 还没升级，还看不到它的定时', false]);
  assert.deepEqual((await no(409, { code: 'owner_voice_refused', error: '这台现在不认你本人的话，看不到它的定时。' }))[0], '这台现在不认你本人的话，看不到它的定时。');
  assert.deepEqual((await no(200, { ok: true }))[0].length > 0, true);
});

console.log(`\nschedule-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
