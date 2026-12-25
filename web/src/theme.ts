/** 界面深浅（属主 2026-12-25「尽快先上深色模式」）：浅色、深色、跟随系统，默认浅色，记在这台电脑的浏览器里。
 *  <html data-theme="dark"> 是唯一的开关：样式读 --wm-* 变量，跟着换（tokens-dark.css）；拿不到变量的地方
 *  （antd 主题、图表的画布）用 useTokens()。index.html 里有同样的一小段判断，抢在第一笔画出来之前落好，刷新不闪白。
 *  打印一律浅色：纸是白的。 */
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { DESIGN_TOKENS } from './design-tokens.ts';

export type ThemeChoice = 'light' | 'dark' | 'system';
export const THEME_CHOICES: { key: ThemeChoice; name: string }[] = [
  { key: 'light', name: '浅色' }, { key: 'dark', name: '深色' }, { key: 'system', name: '跟随系统' },
];
export const THEME_KEY = 'wm.theme';

type Values<T> = { readonly [K in keyof T]: string };
export type Tokens = Omit<typeof DESIGN_TOKENS, 'colors' | 'elevation' | 'dark'> & {
  readonly colors: Values<typeof DESIGN_TOKENS.colors>; readonly elevation: Values<typeof DESIGN_TOKENS.elevation>;
};
const { dark: DARK, ...LIGHT } = DESIGN_TOKENS;
const TOKENS: Record<'light' | 'dark', Tokens> = { light: LIGHT, dark: { ...LIGHT, ...DARK } };

const read = (v: string | null): ThemeChoice => (v === 'dark' || v === 'system' ? v : 'light');

type Win = Pick<Window, 'localStorage' | 'matchMedia' | 'addEventListener' | 'document'>;
/** 换的那一下同步画完（sync）：打印预览在 beforeprint 返回时就截图，图表也要在这之前重画好 */
export function themeStore(win: Win, sync: (f: () => void) => void = (f) => f()) {
  const system = win.matchMedia('(prefers-color-scheme: dark)');
  const listeners = new Set<() => void>();
  let choice: ThemeChoice = 'light', printing = false, painting = false;
  try { choice = read(win.localStorage.getItem(THEME_KEY)); } catch { /* 浏览器不让读：用默认的浅色 */ }
  const wanted = () => (!printing && (choice === 'dark' || (choice === 'system' && system.matches)) ? 'dark' as const : 'light' as const);
  let mode = wanted();
  const root = win.document.documentElement;
  const mark = () => { if (mode === 'dark') root.dataset.theme = 'dark'; else delete root.dataset.theme; };
  mark();
  const apply = () => {
    const next = wanted();
    if (next === mode) { listeners.forEach((f) => f()); return; }
    mode = next;
    // 换色的这一下不要过渡，不然按钮、边框各走各的，几百毫秒里深浅混在一起
    const still = win.document.createElement('style');
    still.textContent = '*,*::before,*::after{transition:none!important}';
    win.document.head.append(still);
    painting = true;
    try { mark(); sync(() => listeners.forEach((f) => f())); root.getBoundingClientRect(); } finally { painting = false; still.remove(); }
  };
  system.addEventListener('change', apply);
  win.addEventListener('storage', (e) => { // 别的标签页换了，这里跟着换；key 是 null = 本机存的全清了
    if (e.key !== THEME_KEY && e.key !== null) return;
    choice = read(e.key === null ? null : e.newValue);
    apply();
  });
  win.addEventListener('beforeprint', () => { printing = true; apply(); });
  win.addEventListener('afterprint', () => { printing = false; apply(); });
  return {
    subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; },
    choice: () => choice,
    mode: () => mode,
    /** 正在换色：图表这一下不放入场动画，打印也就不会印出一张空图 */
    painting: () => painting,
    choose(next: ThemeChoice) {
      choice = next;
      try { win.localStorage.setItem(THEME_KEY, next); } catch { /* 存不下：这一页照换，刷新后回到浅色 */ }
      apply();
    },
  };
}

// 路由清单脚本（cordis-shell 的 --check-routes）把整个应用放在没有页面的环境里载入：没有页面就没有深浅
const store = typeof document === 'undefined' || !document.documentElement ? null : themeStore(window, flushSync);
const subscribe = (f: () => void) => store?.subscribe(f) ?? (() => {});
export const chooseTheme = (c: ThemeChoice) => store?.choose(c);
export const repainting = () => store?.painting() ?? false;
export const useThemeChoice = () => useSyncExternalStore(subscribe, () => store?.choice() ?? 'light');
export const useThemeMode = () => useSyncExternalStore(subscribe, () => store?.mode() ?? 'light');
/** 当前这一套取值；深浅各是同一个对象，可以直接放进依赖 */
export const useTokens = (): Tokens => TOKENS[useThemeMode()];
