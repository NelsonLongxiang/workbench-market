/**
 * 搜索筛选：点开就列着能选的取值，点一个就筛。也能打字：先在这些取值里缩小，按回车或点第一行「找「…」」就照打的字去库里找，
 * 没列出来的也找得到。清空就是「全部」。
 */
import { useMemo, useState } from 'react';
import { Select } from 'antd';
import { findText, findWords, hasWords } from './blocks-view';
import { SEARCH_MAX, type SearchPicks } from './search-values';

export function SearchPick({ value, picks, onPick }: { value: string; picks?: SearchPicks; onPick: (value: string) => void }) {
  const [text, setText] = useState(''), typed = text.trim();
  const options = useMemo(() => {
    const all = picks?.options ?? [], words = findWords(typed);
    if (!words.length) return all;
    const same = all.find((o) => o.value === typed);
    return [same ?? { value: typed, label: typed, typed: true }, ...all.filter((o) => o !== same && hasWords(findText([o.label, o.value]), words))];
  }, [picks, typed]);
  return (
    <Select
      showSearch allowClear placeholder="全部" className="wm-bb-filter-search" popupMatchSelectWidth={320}
      value={value || undefined} onChange={(v) => onPick(typeof v === 'string' ? v : '')}
      options={options} filterOption={false} searchValue={text} onSearch={(t) => setText(t.slice(0, SEARCH_MAX))}
      optionRender={(o) => ('typed' in o.data ? `找「${typed}」` : o.label)}
      notFoundContent="取回来的数据里没有能选的，打字找"
      popupRender={(menu) => <>{menu}{picks?.partial && options.length ? <div className="wm-bb-filter-more">这里列的不是全部，没有的打字找</div> : null}</>}
    />
  );
}
