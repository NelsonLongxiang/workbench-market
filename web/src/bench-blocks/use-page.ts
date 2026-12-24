/** 表格、记录卡翻到第几页。换了筛选条件就是另一份结果，从第一页看起；后台自动刷新不动它 */
import { createContext, useContext, useState } from 'react';

/** 眼前这份结果是按哪些筛选值取的，由 BenchView 给 */
export const FilterKeyContext = createContext('');
/** 第几页、翻页、筛选值的指纹 */
export function usePage(): [number, (page: number) => void, string] {
  const key = useContext(FilterKeyContext), [at, setAt] = useState({ key, page: 1 });
  return [at.key === key ? at.page : 1, (page) => setAt({ key, page }), key];
}
