/**
 * 筛选栏：受控（value / onChange）。字段四种——月份、日期、下拉、搜索，都是点开选（搜索也能打字，SearchPick.tsx）。
 * 值都是文本：月份 YYYY-MM，日期 YYYY-MM-DD。
 * 清空一个字段就是「全部」。
 */
import { DatePicker, Select } from 'antd';
import dayjs from 'dayjs';
import { BlockFrame, type BlockFrameProps } from './Frame';
import { filterOptions } from './blocks-view';
import { SearchPick } from './SearchPick';
import type { SearchValues } from './search-values';

export type FilterField = {
  name: string; kind: 'month' | 'date' | 'select' | 'search'; label?: string;
  /** 下拉的选项：一组文本，或者 { value, label } */
  options?: (string | { value: string; label: string })[];
};
export interface FilterBarProps extends Omit<BlockFrameProps, 'data' | 'empty'> {
  fields: FilterField[];
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  /** 视图描述里的 value_labels（字段名 → 取值 → 说法）：下拉里照说法显示，选中的值仍是原文（#1118） */
  valueLabels?: unknown;
  /** 每个搜索框点开能选的取值（use-search-values.ts） */
  searchValues?: SearchValues;
}

/** 日历旁边一点就填好的几个 */
const quick = (unit: 'day' | 'month', list: [string, number][]) => list.map(([label, n]) => ({ label, value: () => dayjs().add(n, unit) }));
const DAYS = quick('day', [['今天', 0], ['昨天', -1], ['前天', -2], ['明天', 1]]), MONTHS = quick('month', [['这个月', 0], ['上个月', -1]]);

export function FilterBar({ fields, value, onChange, valueLabels, searchValues, span = 12, ...frame }: FilterBarProps) {
  const set = (name: string, v: string) => {
    const next = { ...value };
    if (v) next[name] = v; else delete next[name];
    onChange(next);
  };
  return (
    <BlockFrame {...frame} span={span} kind="filter-bar" skipEmpty>
      <div className="wm-bb-filters">
        {fields.map((f) => {
          const label = f.label || f.name, v = value[f.name] ?? '';
          return (
            <label key={f.name} className="wm-bb-filter" data-filter={f.name}>
              <span className="wm-bb-filter-label">{label}</span>
              {f.kind === 'month' || f.kind === 'date' ? (
                <DatePicker
                  picker={f.kind === 'month' ? 'month' : 'date'} allowClear placeholder="全部" presets={f.kind === 'month' ? MONTHS : DAYS} showNow={false}
                  value={v && dayjs(v).isValid() ? dayjs(v) : null}
                  onChange={(d) => set(f.name, d ? d.format(f.kind === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD') : '')}
                />
              ) : f.kind === 'select' ? (
                <Select
                  allowClear placeholder="全部" className="wm-bb-filter-select" value={v || undefined} popupMatchSelectWidth={false}
                  options={filterOptions(f.name, f.options, valueLabels)}
                  onChange={(x) => set(f.name, typeof x === 'string' ? x : '')}
                />
              ) : (
                <SearchPick value={v} picks={searchValues && Object.hasOwn(searchValues, f.name) ? searchValues[f.name] : undefined} onPick={(x) => set(f.name, x)} />
              )}
            </label>
          );
        })}
      </div>
    </BlockFrame>
  );
}
