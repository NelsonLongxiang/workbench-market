/**
 * 点了发送、没送到的那一句，按会话记在这个浏览器里：是哪一句、为什么。字官方输入框自己留着，原因跟着它留：
 * 刷新了、换个标签打开，框里还是那一句，上面就还写着为什么。送到了、他清空了，就不记了。
 * 换了人登录不给看，退出登录时整份清掉（api.ts）；浏览器不让存，就只在这一次打开里算数。
 */
export const TRIED_KEY = 'wm.tried';
/** 最多记几个会话的：只留最近的 */
export const TRIED_MOST = 20;
/** 一个编号那台记多久：这么久以内照样拿它送，那台认得出是同一句 */
export const SAME_FOR = 9 * 60_000;

/** at：几时点的；after：那时会话的记录到哪一件；images：带着几张图。end 是不算明说没送到的两种：unsure 没收到准信，可能送到了；answered 送到了，那台答的是现在办不了。
 *  as：没准信以前，是拿哪个编号、怎么送的，头一次是几时；there：后来见到它了 */
export interface Try {
  readonly text: string; readonly why: string; readonly at: number; readonly after: number; readonly images?: number;
  readonly end?: 'unsure' | 'answered'; readonly as?: { readonly id: string; readonly how: 'steer' | 'queue'; readonly at: number }; readonly there?: true;
}
export interface TryBook {
  /** 框里的字（words）正是没送到的那一句，才给 */
  of(words: string): Try | undefined;
  keep(now: Try): void;
  drop(): void;
}

const whole = (x?: Partial<Try>): x is Try => !!x && typeof x.text === 'string' && typeof x.why === 'string' && Number.isFinite(x.at) && Number.isFinite(x.after);

/** who 在 place 这个会话里的。别的标签页也在记：这一页自己点的那一句另留一份，不会被它换掉 */
export function tryBook(who: string, place: string): TryBook {
  let here: Try | undefined, raw: string | null = null, read: Record<string, Try> = {};
  // 每敲一个字都要看一眼：存着的没变，就不再拆一遍
  const all = (): Record<string, Try> => {
    try {
      const now = localStorage.getItem(TRIED_KEY);
      if (now !== raw) { raw = now; read = {}; const was = JSON.parse(now ?? 'null'); if (was?.who === who && was.at && typeof was.at === 'object') read = was.at; }
      return read;
    } catch { return read; }
  };
  const set = (now?: Try) => {
    here = now;
    if (!who) return;
    const { [place]: _, ...rest } = all();
    try { localStorage.setItem(TRIED_KEY, JSON.stringify({ who, at: Object.fromEntries([...Object.entries(rest).slice(1 - TRIED_MOST), ...(now ? [[place, now]] : [])]) })); } catch { /* 就照 here 的 */ }
  };
  return {
    of: (words) => {
      const is = words.trim();
      return is ? [here, all()[place]].filter(whole).filter((t) => t.text.trim() === is).sort((a, b) => b.at - a.at)[0] : undefined;
    },
    keep: set,
    drop: () => { if (here || all()[place]) set(); },
  };
}
