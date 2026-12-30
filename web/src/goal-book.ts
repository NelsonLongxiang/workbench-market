/**
 * 「一直做下去」在这个浏览器里记着的两样，按会话记：在这里立的、改的、问来的那一句，和写了一半没设上的。
 * 换了人登录不给看，退出登录时整份清掉（api.ts）；浏览器不让存，就只在这一次打开里算数。
 */
import type { GoalSaid } from './session-goal.ts';

export const GOALS_KEY = 'wm.goals';
/** 最多记几个会话的：只留最近写过的，不越攒越多 */
export const BOOK_MOST = 50;
/** aim：那一句，seq 是记下的时候记录到了哪一件，id 是哪一个目标的；half：写了一半的，of 是照着哪一句改的 */
interface Kept { aim?: { text: string; seq: number; id?: string }; half?: { of: string; text: string } }
export interface GoalBook {
  /** 目标的原话照哪一份写。他用命令改的，那台要到下一轮开头才写进记录，这之前照这里记的；记录里有更新的（read），记录整个换过、还没记到那里的（last），这里的就不要了。
   *  id：它现在的是哪一个目标。刚记下的头一次看到编号就记上，以后对不上的，是在别处换了一个，也不要了 */
  best(read: GoalSaid | undefined, last?: number, id?: string): GoalSaid | undefined;
  /** 立上了、改好了、问到了；撤掉了 */
  keep(text: string, seq: number): void;
  drop(): void;
  /** 写了一半的。换了一句目标，照旧的那句改的就不算了 */
  half(of: string): string | undefined;
  write(of: string, text?: string): void;
}

/** who 在 place 这个会话里的。每次都从存着的那份里读：他走开又回来、开着两页，记的是同一份 */
export function goalBook(who: string, place: string): GoalBook {
  const all = (): Record<string, Kept> => {
    try { const was = JSON.parse(localStorage.getItem(GOALS_KEY) ?? 'null'); return was?.who === who && was.at && typeof was.at === 'object' ? was.at : {}; } catch { return {}; }
  };
  /** 存不了的，只在这一次打开里记着 */
  let here: Kept | undefined;
  const mine = (): Kept => {
    if (here) return here;
    const { aim, half } = all()[place] ?? {};
    return {
      ...(typeof aim?.text === 'string' && Number.isFinite(aim.seq) ? { aim } : {}),
      ...(typeof half?.text === 'string' && typeof half.of === 'string' ? { half } : {}),
    };
  };
  const set = (next: Kept) => {
    const now = { ...mine(), ...next }, { [place]: _, ...rest } = all(), others = Object.entries(rest).slice(1 - BOOK_MOST);
    here = now;
    if (!who) return;
    try { localStorage.setItem(GOALS_KEY, JSON.stringify({ who, at: Object.fromEntries(now.aim || now.half ? [...others, [place, now]] : others) })); here = undefined; } catch { /* 就照 here 的 */ }
  };
  return {
    best: (read, last, id) => {
      const { aim } = mine();
      if (!aim) return read;
      if ((read && read.seq > aim.seq) || (last !== undefined && aim.seq > last) || (id && aim.id && id !== aim.id)) { set({ aim: undefined }); return read; }
      if (id && !aim.id) set({ aim: { ...aim, id } });
      return aim;
    },
    keep: (text, seq) => set({ aim: { text, seq } }),
    drop: () => { if (mine().aim) set({ aim: undefined }); },
    half: (of) => { const { half } = mine(); return half?.of === of ? half.text : undefined; },
    write: (of, text) => { if (text !== undefined || mine().half) set({ half: text === undefined ? undefined : { of, text } }); },
  };
}
