/** 表格、记录卡翻到第几页、一页几行。换了筛选条件、换了要找的字就是另一份结果，从第一页看起；后台自动刷新不动它 */
import { createContext, useContext, useState } from 'react';
import type { PaginationProps } from 'antd';
import { firstRows, PAGE_ROWS, pickedRows, pickRows, rowChoices, samePlace } from './page-rows';

/** 眼前这份结果是按哪些筛选值取的，由 BenchView 给 */
export const FilterKeyContext = createContext('');
/** 这一块在哪个台、哪份视图、第几块：选过的每页几行按它记。空的就不记 */
export const BlockPlaceContext = createContext('');
/** 正在打印：一页至少画视图里写的那么多行，纸上不缺 */
export const PrintingContext = createContext(false);

/** 翻了页从头看起：这一块的开头已经滚出去了就滚回来，还看得见就不动 */
const toHead = (el: Element | null | undefined) => (el?.closest('[data-bb]')?.querySelector('.wm-dash-card-head, thead, .wm-rec-head') ?? el)?.scrollIntoView({ block: 'nearest' });

/** total 一共几行；asked 视图里写的每页几行；more 是这份结果的指纹里另外要算上的（在表里找的字）；at 给出这一块画在哪儿 */
export function usePager({ total, asked = PAGE_ROWS, more = '', at }: { total: number; asked?: number; more?: string; at: () => Element | null | undefined }) {
  const key = `${useContext(FilterKeyContext)}\n${more}`, [turned, setTurned] = useState({ key, page: 1 });
  const place = useContext(BlockPlaceContext), printing = useContext(PrintingContext);
  const [picked, setPicked] = useState(() => pickedRows(place));
  const first = firstRows(total, asked), size = Math.max(first, picked ?? 0), page = turned.key === key ? turned.page : 1;
  const setPage = (n: number) => setTurned({ key, page: n });
  const pageSize = printing ? Math.max(size, asked) : size;
  const pager: PaginationProps | false = total > first && {
    size: 'small', pageSize, current: samePlace(page, size, pageSize), showSizeChanger: true, pageSizeOptions: rowChoices(total, first),
    // 自己选的一页放得完，页码也留着：要换回去得有地方点
    hideOnSinglePage: size === first || printing,
    onChange: (to, rows) => {
      if (rows === size) setPage(to);
      else { setPicked(rows); pickRows(place, rows === first ? null : rows); setPage(samePlace(page, size, rows)); }
      if (rows <= size) toHead(at());
    },
  };
  return { key, setPage, pager };
}
