#!/usr/bin/env node
/** 界面深浅的判断（web/src/theme.ts，属主 2026-12-25「尽快先上深色模式」）：默认浅色、记在本机、跟随系统、别的标签页换了跟着换、打印一律浅色；
 *  再把 web/index.html 里抢先跑的那一小段放进沙箱，同样的情形两处判出来要一样，不然刷新时会闪一下。假窗口，不起浏览器。 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { THEME_CHOICES, THEME_KEY, themeStore } from '../web/src/theme.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}`, extra); } };

function fakeWindow({ kept, osDark = false, denied = false } = {}) {
  const on = {}, store = new Map(kept === undefined ? [] : [[THEME_KEY, kept]]), os = { matches: osDark, listeners: [] };
  const no = () => { throw new Error('denied'); };
  const root = { dataset: {}, getBoundingClientRect() {} };
  const styles = { now: 0, most: 0 };
  return {
    root, store, styles,
    localStorage: denied ? { getItem: no, setItem: no } : { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } },
    matchMedia: (q) => { if (q !== '(prefers-color-scheme: dark)') throw new Error(q); return { get matches() { return os.matches; }, addEventListener: (_e, f) => os.listeners.push(f) }; },
    addEventListener: (e, f) => { (on[e] ??= []).push(f); },
    document: { documentElement: root, head: { append() { styles.now++; styles.most = Math.max(styles.most, styles.now); } }, createElement: () => ({ textContent: '', remove() { styles.now--; } }) },
    fire: (e, data = {}) => (on[e] ?? []).forEach((f) => f(data)),
    turnOs(dark) { os.matches = dark; os.listeners.forEach((f) => f()); },
  };
}
const shown = (w) => w.root.dataset.theme ?? 'light';

ok('三档按「浅色、深色、跟随系统」排', THEME_CHOICES.map((c) => c.name).join() === '浅色,深色,跟随系统');
{
  const w = fakeWindow({ osDark: true }), s = themeStore(w);
  ok('没选过：浅色，电脑是深色也不跟；什么都没写进本机', s.choice() === 'light' && s.mode() === 'light' && shown(w) === 'light' && w.store.size === 0);
  const seen = []; const off = s.subscribe(() => seen.push([s.mode(), s.painting(), shown(w), w.styles.now]));
  s.choose('dark');
  ok('选深色：只叫醒一次，那一刻页面已经标成深的、正在换色、过渡停着', JSON.stringify(seen) === '[["dark",true,"dark",1]]', seen);
  ok('换完：不在换色了，停过渡的那段样式收走了，记下来了', s.painting() === false && w.styles.now === 0 && w.styles.most === 1 && w.store.get(THEME_KEY) === 'dark');
  s.choose('system');
  ok('电脑也是深色时改成跟随系统：颜色不用动，按钮要跟着亮（叫醒一次，不算换色）', seen.length === 2 && seen[1][0] === 'dark' && seen[1][1] === false && s.choice() === 'system', seen);
  w.turnOs(false); ok('跟随系统：电脑换成浅色就换', s.mode() === 'light' && shown(w) === 'light');
  w.turnOs(true); ok('再换回深色也跟', s.mode() === 'dark' && shown(w) === 'dark');
  s.choose('light'); w.turnOs(false); w.turnOs(true); ok('选定浅色以后电脑怎么换都不动', s.mode() === 'light');
  off(); const n = seen.length; s.choose('dark'); ok('退订以后不再叫', seen.length === n && s.mode() === 'dark');
}
for (const bad of ['blue', '', 'DARK', '{"a":1}']) ok(`本机存着认不得的 ${JSON.stringify(bad)}：当浅色`, themeStore(fakeWindow({ kept: bad, osDark: true })).choice() === 'light');
{
  const w = fakeWindow({ kept: 'dark' }), s = themeStore(w);
  w.fire('storage', { key: 'wm.recent', newValue: 'light' }); ok('别的键变了不理', s.mode() === 'dark');
  w.fire('storage', { key: THEME_KEY, newValue: 'light' }); ok('别的标签页换成浅色：跟着换，自己不再写一遍', s.mode() === 'light' && s.choice() === 'light' && w.store.get(THEME_KEY) === 'dark');
  w.fire('storage', { key: THEME_KEY, newValue: 'dark' }); w.fire('storage', { key: null, newValue: null }); ok('本机存的全清了：回到浅色', s.choice() === 'light' && shown(w) === 'light');
}
{
  const w = fakeWindow({ kept: 'dark' }), s = themeStore(w); let synced = 0; const t = themeStore(w, (f) => { synced++; f(); });
  w.fire('beforeprint'); ok('打印前换成浅色，选的还是深色', s.mode() === 'light' && shown(w) === 'light' && s.choice() === 'dark' && t.mode() === 'light' && synced === 1, synced);
  s.choose('dark'); ok('打印开着时点深色也不会把纸印黑', s.mode() === 'light');
  w.fire('afterprint'); ok('印完换回深色', s.mode() === 'dark' && shown(w) === 'dark');
}
{
  const w = fakeWindow({ denied: true }), s = themeStore(w); ok('浏览器不让读：浅色', s.mode() === 'light');
  s.choose('dark'); ok('浏览器不让存：这一页照换', s.mode() === 'dark' && shown(w) === 'dark');
}
{
  const w = fakeWindow({ kept: 'light' }), s = themeStore(w); s.subscribe(() => { throw new Error('画坏了'); });
  try { s.choose('dark'); } catch { /* 画的时候出错照样抛给调用方 */ }
  ok('画的时候出错：停过渡的样式也收走，不会一直算「正在换色」', w.styles.now === 0 && s.painting() === false);
}

const html = readFileSync('web/index.html', 'utf8');
const early = [...html.matchAll(/<script>([^]*?)<\/script>/g)].map((m) => m[1]).filter((x) => x.includes(THEME_KEY));
ok('index.html 里有且只有一段抢先判断的脚本，排在页面脚本前面', early.length === 1 && html.indexOf(early[0]) < html.indexOf('type="module"'), early.length);
const differ = [];
for (const kept of [undefined, 'light', 'dark', 'system', 'blue']) for (const osDark of [false, true]) for (const denied of [false, true]) {
  const a = fakeWindow({ kept, osDark, denied }), c = fakeWindow({ kept, osDark, denied }); themeStore(c);
  vm.runInNewContext(early[0] ?? '', { localStorage: a.localStorage, matchMedia: a.matchMedia, document: a.document });
  if (shown(a) !== shown(c)) differ.push([kept, osDark, denied, shown(a), shown(c)]);
}
ok('抢先判断的和页面自己判断的，20 种情形都一样', differ.length === 0, differ);

console.log(`theme-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
