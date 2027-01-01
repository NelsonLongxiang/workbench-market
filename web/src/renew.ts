/**
 * 开着的标签页自己换到新版。市场一天上线好几次，标签页一开就是几天：修好的东西，那一页上还是旧的，他也想不到要刷新。
 * 换就是把整页重新载入，还是原来的地址。只在他不在用的时候换：
 *  · 标签页在后台，十分钟没碰过；一直摆在眼前的，要半小时没动过；
 *  · 离开够久、刚回到这一页，还没动手；
 *  · 只有全景、「会话」和「聊天室」三页：一开就是几天的是它们，别的页表单多；
 *  · 重新载入就没了的东西还在（cordis-shell/page-resources.ts 的 holding），先不换，过几分钟再看。
 * 换之前现读一遍外壳：市场正在换版、网不通、登录过期，都读不到新的，就不动。同一版在一个标签页里只换一次。
 */
import { pageKind } from './page-paths.ts';

const MINUTE = 60_000;
/** 每隔多久看一回；在后台、摆在眼前的，各要多久没碰过；刚回来的，几秒之内换得成才换 */
export const LOOK_MS = 5 * MINUTE, AWAY_MS = 10 * MINUTE, IDLE_MS = 30 * MINUTE, BACK_MS = 2_000;
const PAGES: ReadonlySet<string | undefined> = new Set(['home', 'sessions', 'rooms']);

export function renewal({ now, after, hidden, page, holding, current, latest, tried, reload }: {
  now: () => number;
  /** 到点叫一次，返回取消 */
  after: (ms: number, run: () => void) => () => void;
  hidden: () => boolean;
  page: () => string | undefined;
  /** 重新载入就没了的还在不在；away：多久没碰过这一页 */
  holding: (away: number) => boolean;
  /** 这一页用的入口文件；latest：市场现在发的是哪个，读不到是 null */
  current: string;
  latest: () => Promise<string | null>;
  /** 这个标签页上一回换的是哪一版 */
  tried: { get(): string | null; set(to: string): void };
  reload: () => void;
}) {
  let used = now(), moved = used, looking = false, live = true, cancel = () => {};
  const still = () => now() - Math.max(used, moved);
  async function look(quiet: () => boolean) {
    const may = () => live && PAGES.has(page()) && quiet() && !holding(still());
    if (looking || !may()) return;
    looking = true;
    const to = await latest().catch(() => null);
    looking = false;
    if (!to || to === current || to === tried.get() || !may()) return;
    tried.set(to);
    // 记不下来的不换：万一换完还是旧的，会一直换下去
    if (tried.get() === to) reload();
  }
  const next = () => { cancel = after(LOOK_MS, () => { next(); void look(() => still() >= (hidden() ? AWAY_MS : IDLE_MS)); }); };
  next();
  return {
    /** 按下、敲键、滚动 */
    used() { used = now(); },
    /** 鼠标在这一页上动 */
    moved() { moved = now(); },
    /** 又看得见了 */
    back() {
      if (still() < AWAY_MS) return;
      const was = used, at = now();
      void look(() => used === was && now() - at < BACK_MS);
    },
    stop() { live = false; cancel(); },
  };
}

const KEY = 'wm.renewed';
/** 在浏览器里接上，返回停下 */
export function watchRenewal(current: string, latest: (signal: AbortSignal) => Promise<string | null>, holding: (away: number) => boolean): () => void {
  const off = new AbortController(), on = { signal: off.signal, capture: true, passive: true };
  const mine = renewal({
    now: () => Date.now(), hidden: () => document.hidden, page: () => pageKind(window.location.pathname), holding, current,
    after: (ms, run) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
    latest: () => latest(AbortSignal.any([off.signal, AbortSignal.timeout(5_000)])),
    tried: {
      get: () => { try { return sessionStorage.getItem(KEY); } catch { return null; } },
      set: (to) => { try { sessionStorage.setItem(KEY, to); } catch { /* 记不下就不换 */ } },
    },
    reload: () => window.location.reload(),
  });
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, mine.used, on);
  window.addEventListener('pointermove', mine.moved, on);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) mine.back(); }, on);
  return () => { off.abort(); mine.stop(); };
}
