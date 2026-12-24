/** 每个搜索框能点哪些取值，跟着取回来的结果走。选了一个以后别的还在（search-values.ts）；内容没变就还是原来那一份，筛选栏不用重画 */
import { useMemo, useRef } from 'react';
import { keepSame } from './draw-steps';
import { searchValues, type SearchValues } from './search-values';

/** results 是一起用这排筛选的几份结果；换了才重算，由调用方用 useMemo 给 */
export function useSearchValues(results: Parameters<typeof searchValues>[0]): SearchValues {
  const last = useRef<SearchValues>({});
  return useMemo(() => (last.current = keepSame(last.current, searchValues(results, last.current))), [results]);
}
