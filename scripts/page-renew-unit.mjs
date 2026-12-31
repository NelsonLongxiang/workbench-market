#!/usr/bin/env node
// ci-suite: unit
/** 开着的标签页自己换到新版（web/src/renew.ts）：几时去看、几时换、什么时候不换、换几次。时钟是假的，一分钟一分钟往前拨 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { renewal } from '../web/src/renew.ts';

let passed = 0, failed = 0;
const SECOND = 1_000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((yes) => { setImmediate(yes); }); };
const pass = async (ms, step = MINUTE) => { await settle(); for (let left = ms; left > 0; left -= step) { mock.timers.tick(Math.min(left, step)); await settle(); } };
const test = async (name, run) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try { await run(); passed++; console.log('✓', name); } catch (e) { failed++; console.log('✗', name); console.log(e); } finally { mock.timers.reset(); }
};
/** 一个标签页：asked、reloads 是第几分钟读了外壳、换了；away 是问「有没有放不下的」时说的多久没碰过（分钟） */
function tab(more = {}) {
  const t0 = Date.now(), at = () => Math.round((Date.now() - t0) / SECOND) / 60;
  const it = { hidden: true, page: 'sessions', held: false, serves: 'new', kept: null, keeps: true, asked: [], away: [], reloads: [], timers: 0, ...more };
  it.mine = renewal({
    now: () => Date.now(), after: (ms, run) => { it.timers++; const timer = setTimeout(() => { it.timers--; run(); }, ms); return () => { it.timers--; clearTimeout(timer); }; },
    hidden: () => it.hidden, page: () => it.page, current: 'old',
    holding: (away) => { it.away.push(Math.round(away / MINUTE)); return typeof it.held === 'function' ? it.held(away) : it.held; },
    latest: async () => { it.asked.push(at()); return typeof it.serves === 'function' ? it.serves() : it.serves; },
    tried: { get: () => it.kept, set: (to) => { if (it.keeps) it.kept = to; } },
    reload: () => { it.reloads.push(at()); },
  });
  return it;
}

await test('在后台、十分钟没碰过就换；刚碰过的从那时候数起', async () => {
  const t = tab(); await pass(12 * MINUTE);
  assert.deepEqual([t.asked, t.reloads], [[10], [10]], '第五分钟那一回还不去读');
  const u = tab(); await pass(3 * MINUTE); u.mine.used(); await pass(9 * MINUTE);
  assert.deepEqual(u.reloads, [], '第十分钟时才过了七分钟'); await pass(3 * MINUTE); assert.deepEqual(u.reloads, [15]);
});

await test('一直摆在眼前：鼠标动过也算在用，半小时没动过才换', async () => {
  const t = tab({ hidden: false }); await pass(20 * MINUTE); t.mine.moved(); await pass(29 * MINUTE);
  assert.deepEqual([t.asked, t.reloads], [[], []]); await pass(2 * MINUTE); assert.deepEqual(t.reloads, [50]);
});

await test('离开够久刚回来、还没动手：当场换。没离开多久的不看', async () => {
  const t = tab({ serves: 'old' }); await pass(14 * MINUTE); assert.deepEqual([t.asked, t.reloads], [[10], []]);
  t.serves = 'new'; t.hidden = false; t.mine.back(); await settle(); assert.deepEqual(t.reloads, [14]);
  const u = tab(); await pass(4 * MINUTE); u.hidden = false; u.mine.back(); await settle(); assert.deepEqual([u.asked, u.reloads], [[], []]);
});

await test('刚回来就动手了的、外壳读得慢的：不在他手底下换。鼠标滑过不算动手', async () => {
  for (const [name, act, want] of [['按下了', (t) => t.mine.used(), 0], ['读了两秒', () => mock.timers.tick(2 * SECOND), 0], ['鼠标滑过', (t) => t.mine.moved(), 1]]) {
    let give; const t = tab({ serves: () => new Promise((yes) => { give = yes; }) });
    // 合着盖子睡了一觉：这段时间一回也没看过
    mock.timers.setTime(Date.now() + 9 * HOUR); await settle(); if (give) give(null); await settle(); t.asked.length = 0; give = undefined;
    t.hidden = false; t.mine.back(); await settle(); assert.equal(t.asked.length, 1, name);
    act(t); give('new'); await settle(); assert.equal(t.reloads.length, want, name);
  }
});

await test('读不到、还是这一版的：不换，过五分钟再看', async () => {
  for (const serves of [null, 'old', () => { throw new Error('网断了'); }]) {
    const t = tab({ serves }); await pass(21 * MINUTE); assert.deepEqual([t.asked, t.reloads], [[10, 15, 20], []]);
    t.serves = 'new'; await pass(5 * MINUTE); assert.deepEqual(t.reloads, [25], '市场换好了，下一回就换');
  }
});

await test('同一版只换一次：换完还是旧的，不一直换。又上了新的一版，照换', async () => {
  const t = tab({ kept: 'new' }); await pass(30 * MINUTE); assert.deepEqual(t.reloads, []);
  t.serves = 'newer'; await pass(5 * MINUTE); assert.deepEqual([t.reloads, t.kept], [[35], 'newer']);
  const u = tab({ keeps: false }); await pass(30 * MINUTE); assert.deepEqual(u.reloads, [], '记不下来的不换');
});

await test('别的页、重新载入会丢东西的：连外壳都不去读；放下了，下一回就换', async () => {
  const t = tab({ page: 'access' }); await pass(20 * MINUTE); assert.deepEqual([t.asked, t.reloads], [[], []]);
  t.page = undefined; await pass(5 * MINUTE); assert.deepEqual(t.asked, [], '认不出的也不换'); t.page = 'home'; await pass(5 * MINUTE); assert.deepEqual(t.reloads, [30]);
  const u = tab({ held: (away) => away < HOUR }); await pass(50 * MINUTE); assert.deepEqual([u.asked, u.away.slice(0, 2)], [[], [10, 15]], '说的是多久没碰过');
  await pass(10 * MINUTE); assert.deepEqual(u.reloads, [60]);
});

await test('读外壳那一下里他回来了、开始写了、去了别的页：不换', async () => {
  for (const [name, act] of [['开始写了', (t) => { t.held = true; }], ['回来了', (t) => { t.hidden = false; }], ['动过了', (t) => t.mine.used()], ['去了别的页', (t) => { t.page = 'access'; }], ['这一页收了', (t) => t.mine.stop()]]) {
    let give; const t = tab({ serves: () => new Promise((yes) => { give = yes; }) }); await pass(10 * MINUTE); assert.equal(t.asked.length, 1);
    act(t); give('new'); await settle(); assert.deepEqual(t.reloads, [], name);
  }
});

await test('一回没读完，不叠着再读；收了就不再看', async () => {
  const t = tab({ serves: () => new Promise(() => {}) }); await pass(40 * MINUTE); assert.deepEqual(t.asked, [10]);
  const u = tab({ serves: 'old' }); await pass(10 * MINUTE); u.mine.stop(); await pass(HOUR); assert.deepEqual([u.asked, u.timers], [[10], 0], '钟也停了');
});

console.log(`page-renew-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
