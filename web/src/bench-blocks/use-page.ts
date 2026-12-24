/** 表格、记录卡翻到第几页。换了筛选条件、换了要找的字就是另一份结果，从第一页看起；后台自动刷新不动它 */
import { createContext, useContext, useState } from 'react';

/** 眼前这份结果是按哪些筛选值取的，由 BenchView 给 */
export const FilterKeyContext = createContext('');
/** 第几页、翻页、这份结果的指纹（筛选值，加上调用方另外给的，比如在表里找的字） */
export function usePage(more = ''): [number, (page: number) => void, string] {
  const key = `${useContext(FilterKeyContext)}\n${more}`, [at, setAt] = useState({ key, page: 1 });
  return [at.key === key ? at.page : 1, (page) => setAt({ key, page }), key];
}
