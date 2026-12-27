/**
 * 说出去了、还没在会话里看到的几句，记在这个浏览器里：刷新、换一页再回来，照样写着排在那里，不会当成没发出去又说一遍。
 * 在会话里看到了就抹掉，过了半天的也不留。换了人登录不给看，退出登录时整份清掉（api.ts）。浏览器不让存，就只在那一次打开里算数。
 */
export const UNSEEN_KEY = 'wm.unseen';
const HALF_DAY = 12 * 3_600_000;
const PLACES = ['transcript', 'queued', 'steering'] as const;

/** placement：接在最后一句后面，排在队里，插进当前轮（上游 PendingSubmission 的取值）；after：说的时候，会话的记录到哪一件 */
export interface Unseen { id: string; placement: (typeof PLACES)[number]; time: number; text: string; after: number }
export interface Shelf { list(): Unseen[]; keep(now: readonly Unseen[]): void }

interface Kept extends Unseen { session: string }
const whole = (x: Partial<Kept> | null): x is Kept => !!x && [x.session, x.id, x.text].every((v) => typeof v === 'string') && [x.time, x.after].every(Number.isFinite) && PLACES.includes(x.placement!);

/** who 对 session 说的那几句。别的标签页也在记：只动自己见过的 */
export function unseenIn(who: string, session: string): Shelf {
  const mine = new Set<string>();
  const all = (): Kept[] => {
    try {
      const was = JSON.parse(localStorage.getItem(UNSEEN_KEY) ?? 'null');
      return was?.who === who && Array.isArray(was.said) ? was.said.filter((x: Partial<Kept> | null) => whole(x) && Date.now() - x.time < HALF_DAY) : [];
    } catch { return []; }
  };
  const only = ({ id, placement, time, text, after }: Unseen): Unseen => ({ id, placement, time, text, after });
  return {
    list: () => {
      const list = all().filter((x) => x.session === session).map(only);
      for (const { id } of list) mine.add(id);
      return list;
    },
    keep: (now) => {
      const said = [...all().filter((x) => !mine.has(x.id)), ...now.map((x) => ({ session, ...only(x) }))];
      for (const { id } of now) mine.add(id);
      try {
        if (who && said.length) localStorage.setItem(UNSEEN_KEY, JSON.stringify({ who, said }));
        else if (who) localStorage.removeItem(UNSEEN_KEY);
      } catch { /* 存不了就只在这一次打开里记着 */ }
    },
  };
}
