#!/usr/bin/env node
/** 各页卡顿的单测：网页那头怎么量（web/src/page-stalls.ts）、市场这头怎么收（server/src/page-stalls.ts）。钟是假的，全是合成值。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OPEN_MS, USE_MS, pageShown, stallMeter, watchStalls } from '../web/src/page-stalls.ts';
import { pageKind } from '../web/src/page-paths.ts';
import { notePageStall, pageStalls, resetPageStalls } from '../server/src/page-stalls.ts';

/** 一个假的网页：钟自己拨；busy 是占住主线程，任务结束时浏览器才记下，下一次收才交 */
function fake() {
  let now = 0, timers = [], seen = [];
  const sent = [];
  const meter = stallMeter({
    now: () => now,
    after: (ms, run) => { const t = { at: now + ms, run }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
    drain: () => seen.splice(0),
    send: (report) => sent.push(report),
  });
  const wait = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next); now = Math.max(now, next.at); next.run();
    }
    now = end;
  };
  const busy = (ms, inside = () => {}) => { now += ms - 10; inside(); now += 10; seen.push(ms); }; // 换页发生在任务中间
  return { meter, sent, wait, busy, deliver: () => meter.add(seen.splice(0)) };
}

test('整个网页刚装载：装载期间的也算，满 10 秒报一次，次次相加、最长的一下另记', () => {
  const { meter, sent, wait, busy, deliver } = fake();
  busy(180); wait(300); meter.enter('sessions'); deliver();
  busy(402.4); deliver(); meter.shown('sessions', 'lists'); wait(2_000); meter.shown('sessions'); busy(90); meter.shown('sessions', 'settled'); wait(OPEN_MS);
  assert.deepEqual(sent, [{ page: 'sessions', open: { fresh: true, total: 672, longest: 402, shown: 2_882, lists: 882, settled: 2_972 } }], '等了多久从网页开始装载算起');
});

test('从别的页点过来：点的那一下里画出来的算新页面的，之前的算旧页面的', () => {
  const { meter, sent, wait, busy } = fake();
  meter.enter('home'); wait(1_200); meter.shown('home'); wait(OPEN_MS + 38_800); busy(70); wait(1_000);
  busy(500, () => meter.enter('sessions')); meter.shown('sessions', 'lists'); wait(100); meter.shown('sessions'); busy(60); meter.shown('sessions', 'settled'); wait(OPEN_MS);
  assert.deepEqual(sent.map(({ page, open, use }) => [page, open ? { ...open } : { ...use }]), [
    ['home', { fresh: true, total: 0, longest: 0, shown: 1_200 }],
    ['home', { seconds: 42, total: 70, longest: 70 }],
    ['sessions', { fresh: false, total: 560, longest: 500, shown: 110, lists: 10, settled: 170 }],
  ]);
});

test('主要内容几时摆出来：只认这一页自己说的头一次；离开再回来重新算；满 10 秒还没摆出来，记到那时；不会说的页没有这一项', () => {
  const { meter, sent, wait } = fake(), waits = () => sent.splice(0).filter((r) => r.open).map((r) => [r.page, 'shown' in r.open, r.open.shown]);
  meter.enter('sessions'); wait(300); meter.shown('home'); wait(200); meter.shown('sessions'); wait(400); meter.shown('sessions'); wait(OPEN_MS);
  assert.deepEqual(waits(), [['sessions', true, 500]]);
  meter.enter('home'); wait(OPEN_MS); assert.deepEqual(waits(), [['home', true, 10_000]]);
  meter.enter('sessions'); wait(70); meter.shown('sessions'); wait(OPEN_MS); assert.deepEqual(waits(), [['sessions', true, 70]]);
  meter.enter('attention'); wait(OPEN_MS); assert.deepEqual(waits(), [['attention', false, undefined]]);
});

test('会话页另说清单几时读齐、停在哪几时都看清：各认头一次，换一页重新算；没说到的记到满 10 秒；全景没有这两项', () => {
  const { meter, sent, wait } = fake(), waits = () => sent.splice(0).filter((r) => r.open).map(({ open: { fresh, total, longest, ...told } }) => told);
  meter.enter('sessions'); wait(80); meter.shown('sessions', 'lists'); wait(600); meter.shown('sessions'); meter.shown('sessions', 'lists'); wait(3_000); meter.shown('sessions', 'settled'); wait(50); meter.shown('sessions', 'settled'); wait(OPEN_MS);
  assert.deepEqual(waits(), [{ shown: 680, lists: 80, settled: 3_680 }]);
  meter.enter('home'); wait(90); for (const what of ['shown', 'lists', 'settled']) meter.shown('home', what); wait(OPEN_MS); assert.deepEqual(waits(), [{ shown: 90 }]);
  meter.enter('sessions'); wait(70); meter.shown('sessions', 'lists'); meter.shown('sessions'); wait(OPEN_MS); assert.deepEqual(waits(), [{ shown: 70, lists: 70, settled: 10_000 }]);
});

test('头 10 秒没看完就走了、切到后台了，那一次不报', () => {
  const a = fake(); a.meter.enter('sessions'); a.wait(4_000); a.busy(300); a.meter.enter('home'); a.wait(OPEN_MS - 1);
  assert.deepEqual(a.sent, []);
  const b = fake(); b.meter.enter('sessions'); b.busy(300); b.wait(2_000); b.meter.hide(); b.wait(60_000); b.meter.show(); b.wait(31_000); b.meter.hide();
  assert.deepEqual(b.sent, [{ page: 'sessions', use: { seconds: 31, total: 0, longest: 0 } }]);
});

test('停在这一页：满 5 分钟报一次，离开时再报；不到半分钟不报', () => {
  const { meter, sent, wait, busy } = fake();
  meter.enter('sessions'); wait(OPEN_MS); busy(120); wait(USE_MS); busy(80); wait(45_000); meter.hide(); meter.show(); wait(20_000); busy(400); meter.hide();
  assert.deepEqual(sent.map((r) => r.open ?? r.use), [
    { fresh: true, total: 0, longest: 0, shown: 10_000, lists: 10_000, settled: 10_000 }, { seconds: 300, total: 120, longest: 120 }, { seconds: 45, total: 80, longest: 80 },
  ]);
});

test('看不见的时间不算，那时记下的卡也不算；一直看不见就一直不报', () => {
  const { meter, sent, wait, busy } = fake();
  meter.enter('attention'); wait(OPEN_MS); meter.hide(); busy(900); wait(USE_MS * 3); busy(700); meter.show(); wait(40_000); meter.hide();
  assert.deepEqual(sent.slice(1), [{ page: 'attention', use: { seconds: 40, total: 0, longest: 0 } }]);
  const hidden = fake(); hidden.meter.enter('home', false); hidden.wait(USE_MS); hidden.meter.hide(); assert.deepEqual(hidden.sent, []);
});

test('同一页里换会话、换标签不算重新点开；认不出的页不量，从那里回来不算刚装载', () => {
  const { meter, sent, wait, busy } = fake();
  meter.enter(undefined); busy(300); wait(OPEN_MS * 2); assert.deepEqual(sent, []);
  meter.enter('team'); wait(3_000); meter.enter('team'); wait(7_000);
  assert.deepEqual(sent, [{ page: 'team', open: { fresh: false, total: 0, longest: 0 } }]);
  assert.deepEqual(['/', '/sessions?node=n1', '/use/7/reports', '/work-items/wi_1', '/private-page', '/constructor'].map((at) => pageKind(at.split('?')[0])),
    ['home', 'sessions', 'use', 'work-items', undefined, undefined]);
});

test('接到浏览器上：打开网页之前的也收，切到后台和关掉各结一段；浏览器没有这个接口就不量', (t) => {
  assert.equal(watchStalls(() => {}), undefined); pageShown('sessions'); // Node 自己就没有；页面照样说，没人听也不出错
  const kept = Object.fromEntries(['PerformanceObserver', 'document', 'window'].map((k) => [k, globalThis[k]]));
  t.after(() => Object.assign(globalThis, kept));
  let clock = 0, timers = [], late = [], observer;
  t.mock.method(performance, 'now', () => clock);
  const on = {}, listens = { addEventListener: (kind, run) => { on[kind] = run; } };
  globalThis.document = { hidden: false, ...listens };
  globalThis.window = { ...listens, setTimeout: (run, ms) => timers.push({ at: clock + ms, run }), clearTimeout: (id) => { delete timers[id - 1]; } };
  globalThis.PerformanceObserver = class {
    static supportedEntryTypes = ['longtask'];
    constructor(give) { observer = { give: (...tasks) => give({ getEntries: () => tasks }) }; }
    observe(what) { observer.what = what; }
    takeRecords() { return late.splice(0); }
  };
  const pass = (ms) => { clock += ms; timers.forEach((x, i) => { if (x.at <= clock) { delete timers[i]; x.run(); } }); };
  const sent = [], toPage = watchStalls((report) => sent.push(report));
  assert.deepEqual(observer.what, { type: 'longtask', buffered: true });
  clock = 200; toPage('sessions'); observer.give({ duration: 90 }); pageShown('sessions', 'lists'); pass(450); pageShown('sessions'); pass(100); pageShown('sessions', 'settled'); pass(OPEN_MS);
  assert.deepEqual(sent.splice(0), [{ page: 'sessions', open: { fresh: true, total: 90, longest: 90, shown: 650, lists: 200, settled: 750 } }]);
  pass(40_000); late.push({ duration: 250 }); document.hidden = true; on.visibilitychange();
  assert.deepEqual(sent.splice(0), [{ page: 'sessions', use: { seconds: 40, total: 250, longest: 250 } }]);
  pass(60_000); document.hidden = false; on.visibilitychange(); pass(35_000); on.pagehide?.();
  assert.deepEqual(sent, [{ page: 'sessions', use: { seconds: 35, total: 0, longest: 0 } }]);
});

const build = '/assets/index-NowNow12.js', now = (b) => b === build;
const open = (total, longest, more = {}) => ({ build, page: 'sessions', open: { fresh: false, total, longest }, ...more });

test('市场这头：给次数、中位数和最长的一下，只留最近 20 次；停在一页的折成每分钟', () => {
  resetPageStalls(); assert.deepEqual(pageStalls(), { older: 0, pages: {} });
  for (const [total, longest] of [[2_214, 402], [2_556, 408], [2_265, 428]]) assert.equal(notePageStall(open(total, longest), now), 'kept');
  notePageStall({ build, page: 'home', open: { fresh: true, total: 300, longest: 120 } }, now);
  notePageStall({ build, page: 'home', use: { seconds: 120, total: 500, longest: 90 } }, now);
  assert.deepEqual(pageStalls(), { older: 0, pages: {
    home: { load: { n: 1, total_ms: 300, longest_ms: 120, worst_ms: 120 }, use: { n: 1, per_minute_ms: 250, longest_ms: 90, worst_ms: 90 } },
    sessions: { enter: { n: 3, total_ms: 2_265, longest_ms: 408, worst_ms: 428 } },
  } });
  for (let i = 0; i < 5_000; i++) notePageStall(open(100, 60), now);
  assert.deepEqual(pageStalls().pages.sessions, { enter: { n: 20, total_ms: 100, longest_ms: 60, worst_ms: 60 } });
});

test('会说几时摆出来的页，另给等了多久的中位数和最久的一次；从别的页点过来的、刚装载的分开算；没说的不算 0', () => {
  resetPageStalls();
  const waited = (shown, fresh = false) => notePageStall({ build, page: 'sessions', open: { fresh, total: 0, longest: 0, shown } }, now);
  assert.deepEqual([70, 2_558, 90, 0].map((ms) => waited(ms)), ['kept', 'kept', 'kept', 'kept']);
  waited(3_100, true); notePageStall(open(0, 0), now); notePageStall({ build, page: 'team', open: { fresh: false, total: 0, longest: 0 } }, now);
  const calm = { total_ms: 0, longest_ms: 0, worst_ms: 0 };
  assert.deepEqual(pageStalls().pages, {
    sessions: { enter: { n: 5, ...calm, shown_ms: 80, shown_worst_ms: 2_558 }, load: { n: 1, ...calm, shown_ms: 3_100, shown_worst_ms: 3_100 } },
    team: { enter: { n: 1, ...calm } },
  });
  // 会话页的另两个时刻各给中位数；有的次数没说，就只在说了的里头取
  resetPageStalls();
  for (const waits of [{ shown: 700, lists: 90, settled: 3_900 }, { shown: 690, lists: 110, settled: 4_100 }, { shown: 71, lists: 20 }, {}]) notePageStall({ build, page: 'sessions', open: { fresh: false, total: 0, longest: 0, ...waits } }, now);
  assert.deepEqual(pageStalls().pages, { sessions: { enter: { n: 4, ...calm, shown_ms: 690, shown_worst_ms: 700, lists_ms: 90, settled_ms: 4_000 } } });
});

test('旧版网页报来的只数个数，不混进这一版', () => {
  resetPageStalls(); assert.equal(notePageStall(open(9_000, 900, { build: '/assets/index-OldOld12.js' }), now), 'older');
  assert.deepEqual(pageStalls(), { older: 1, pages: {} });
});

test('只认固定的页名和毫秒数：别的一律不收，也不出现在谁都能读的应答里', () => {
  resetPageStalls();
  const wrong = [
    undefined, null, 'x', [], {}, { build }, { build, page: 'sessions' }, { ...open(1, 1), page: 'private-page' }, { ...open(1, 1), page: '/sessions?s=abc' },
    ...['__proto__', 'constructor', 'toString', ['sessions'], { toString: () => 'sessions' }, 7].map((page) => ({ ...open(1, 1), page })),
    ...['shown', 'lists', 'settled'].flatMap((what) => ['70', null, -1, Number.NaN, 3_600_001, [70]].map((ms) => ({ build, page: 'sessions', open: { fresh: false, total: 1, longest: 1, [what]: ms } }))),
    { build, page: 'sessions', open: 'x' }, { build, page: 'sessions', open: [] }, open('100', 1), open(100, '1'), open(-1, -1), open(100, 101), open(Number.NaN, 1), open(Infinity, 1), open(3_600_001, 1),
    { ...open(1, 1), use: { seconds: 60, total: 1, longest: 1 } }, { build, page: 'sessions', open: { total: 1, longest: 1 } }, { build, page: 'sessions', open: { fresh: 'yes', total: 1, longest: 1 } },
    { build, page: 'sessions', use: { total: 1, longest: 1 } }, { build, page: 'sessions', use: { seconds: 0, total: 1, longest: 1 } },
    ...[undefined, 7, [build], '', 'index-NowNow12.js', '/assets/../index-a.js', '/assets/index-a.js?x', '/assets/index-<b>.js', `/assets/index-${'a'.repeat(65)}.js`].map((b) => open(1, 1, { build: b })),
  ];
  for (const body of wrong) assert.equal(notePageStall(body, () => true), 'bad', JSON.stringify(body));
  assert.deepEqual(pageStalls(), { older: 0, pages: {} });
  notePageStall({ ...open(10, 10), session: '合成会话', who: '合成同事', open: { fresh: true, total: 10, longest: 10, url: '/sessions?s=abc' } }, now);
  assert.equal(JSON.stringify(pageStalls()), '{"older":0,"pages":{"sessions":{"load":{"n":1,"total_ms":10,"longest_ms":10,"worst_ms":10}}}}');
});
