/**
 * 大视图怎么画才不卡：首屏先画，其余的一小步一小步补上；取回新数据时，没变的部分沿用上一次的对象、不重画。
 * 起因：有的视图三十来张表、每张两百行，一口气画完浏览器要停住一秒到四秒，这期间点什么都没反应。
 * 纯函数，不碰 React、不碰 DOM，Node 直接加载做单测。
 */
import { firstRows, PAGE_ROWS } from './page-rows.ts';

/** 一步大约画多少格。整份视图不超过这个数就一次画完（多数视图是这样），和不分步时一样 */
export const STEP_CELLS = 800;

type Sized = { type?: unknown; page_size?: unknown; columns?: unknown; data?: { columns?: unknown; rows?: unknown } | null };
const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
/** 这一页要画几行（没写每页几行时照组件的缺省）；picked 是看的人上次选的每页几行 */
const pageRows = (b: Sized, fallback: number, picked = 0): number => { const all = count(b.data?.rows); return Math.min(all, Math.max(picked, firstRows(all, typeof b.page_size === 'number' ? b.page_size : fallback))); };
const CHARTS = new Set<unknown>(['bar', 'line', 'pie', 'dag', 'flow', 'gantt']);

/** 画一块的分量，拿表格的一格当尺子：表格＝行数 ×（列数＋操作列）；记录卡一张约合 8 格；一张图约合 300 格；统计卡、筛选栏这些算 1 格 */
export function cellsOf(b: Sized, picked?: number): number {
  if (b.type === 'table') return 1 + pageRows(b, PAGE_ROWS, picked) * ((count(b.columns) || count(b.data?.columns)) + 1);
  if (b.type === 'records') return 1 + pageRows(b, 20, picked) * 8;
  return CHARTS.has(b.type) ? 300 : 1;
}

/** 从第 from 块起，这一步能画到第几块（不含这一块）。第一步可能一块也画不下（头一张表就很大），那张表留给下一步 */
export function drawTo(cells: readonly number[], from = 0): number {
  let sum = 0, to = from;
  while (to < cells.length && sum + cells[to] <= STEP_CELLS) sum += cells[to++];
  return to;
}
/** 下一步画到第几块：至少往前一块。一张表不拆开，再大也是一步 */
export const nextTo = (cells: readonly number[], from: number): number => Math.max(from + 1, drawTo(cells, from));

const ROW = 47, ROW_DENSE = 33, HEAD = 105, PAGER = 59, CHART = 300;
/** 还没画出来的块先占多高（像素）：和画出来的差不多，滚动条、本页目录和带 # 的链接就不会跟着跳。不占高的给 undefined */
export function heightOf(b: Sized, dense = false, picked?: number): number | undefined {
  if (CHARTS.has(b.type)) return count(b.data?.rows) ? CHART : undefined;
  if (b.type !== 'table' || !count(b.data?.rows)) return undefined;
  const rows = pageRows(b, PAGE_ROWS, picked);
  return HEAD + rows * (dense ? ROW_DENSE : ROW) + (count(b.data?.rows) > rows ? PAGER : 0);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** 新取回来的结果里，和上一次一样的部分沿用上一次的对象（只认 JSON 里会有的值）。别人改了台里的一处，只有那一处对应的块换成新对象 */
export function keepSame<T>(prev: unknown, next: T): T {
  if (prev === next) return next;
  if (Array.isArray(prev) && Array.isArray(next)) {
    const out = next.map((v, i) => keepSame(prev[i], v));
    return (out.length === prev.length && out.every((v, i) => v === prev[i]) ? prev : out) as T;
  }
  if (isObj(prev) && isObj(next)) {
    const keys = Object.keys(next), out: Record<string, unknown> = { ...next };
    let same = keys.length === Object.keys(prev).length;
    for (const k of keys) {
      if (!Object.hasOwn(prev, k)) { same = false; continue; }
      out[k] = keepSame(prev[k], next[k]);
      if (out[k] !== prev[k]) same = false;
    }
    return (same ? prev : out) as T;
  }
  return next;
}
