/**
 * 一页画几行（属主 2026-12-24 的 OA 规范：长清单分页，不给没有尽头的页面）。
 * 视图里写的每页几行，20 以内照写的来；写得更多的，整张不超过 31 行（一个月）一页放完，再多就先画 20 行。
 * 要多看，在页码旁边选；选过的记在这个浏览器里，下次打开还是那么多。
 * 纯函数加一份本地记录，不碰 React，单测直接加载。
 */

/** 视图里没写每页几行时，一页的行数 */
export const PAGE_ROWS = 10;
const FIRST = 20, WHOLE = 31, SIZES = [20, 50, 100, 200];

/** 打开时一页画几行；asked 是视图里写的 */
export const firstRows = (total: number, asked = PAGE_ROWS): number => (asked <= FIRST ? asked : total <= WHOLE ? WHOLE : FIRST);
/** 页码旁边能选的每页几行：从打开时的往上，到一页放得完为止 */
export const rowChoices = (total: number, first: number): number[] => [first, ...SIZES.filter((n, i) => n > first && (SIZES[i - 1] ?? 0) < total)];
/** 每页几行换了：原来那一页的第一行，在新的分法里是第几页 */
export const samePlace = (page: number, from: number, to: number): number => Math.floor(((page - 1) * from) / to) + 1;

/** 浏览器里记着的：[哪张表, 每页几行] 的清单，最近选的在最后，只留最近 100 张 */
export const ROWS_KEY = 'wm.rows';
const KEEP = 100;
type Picked = [string, number][];
export function parsePicked(text: string | null): Picked {
  try {
    const list: unknown = JSON.parse(text ?? '');
    return Array.isArray(list) ? list.filter((x): x is Picked[number] => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && SIZES.includes(x[1])) : [];
  } catch { return []; }
}
/** 记下这张表选了多少；rows 给 null 是选回了打开时的，不用再记 */
export const withPicked = (list: Picked, id: string, rows: number | null): Picked =>
  [...list.filter(([k]) => k !== id), ...(rows === null ? [] : [[id, rows] as [string, number]])].slice(-KEEP);

const read = (): Picked => { try { return parsePicked(localStorage.getItem(ROWS_KEY)); } catch { return []; } };
/** 这张表上次选的每页几行；没选过、浏览器不让存，都给 undefined */
export const pickedRows = (id: string): number | undefined => (id ? read().find(([k]) => k === id)?.[1] : undefined);
export function pickRows(id: string, rows: number | null): void {
  if (!id) return;
  try { localStorage.setItem(ROWS_KEY, JSON.stringify(withPicked(read(), id, rows))); } catch { /* 存不了就只在这一次打开里有效 */ }
}
