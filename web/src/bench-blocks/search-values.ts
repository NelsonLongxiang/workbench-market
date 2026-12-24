/**
 * 搜索筛选能点的取值（属主 2026-12-24 的 OA 规范：筛选条件外露，不藏在输入式搜索里；打字换成选择）。
 * 从取回来的行里来：查询里引用这个筛选项的是哪几列，那几列里有过的取值就是。不多取一次数。
 * 纯函数，单测直接加载。
 */
import { cellKind, valueLabel, type BlockColumn, type BlockData } from './blocks-view.ts';
import { seatLabel, who } from '../people.ts';

export type SearchOption = { value: string; label: string };
/** partial：没列全（数据没显示全，或者打开时就已经筛过） */
export type SearchPicks = { options: SearchOption[]; partial: boolean };
export type SearchValues = Record<string, SearchPicks>;
type Block = { type: string; fields?: unknown; query?: unknown; value_labels?: unknown; data?: BlockData | null };
type Result = { blocks?: Block[]; params?: Record<string, string> } | null | undefined;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const byName = new Intl.Collator('zh-CN', { numeric: true });
/** 台库收的筛选值最长 200 个字 */
export const SEARCH_MAX = 200;

/** 表格里这个取值写成什么，这里就写什么 */
const say = (b: Block, c: BlockColumn, v: unknown): string => {
  const kind = cellKind(c);
  return valueLabel(b.value_labels, c.name, v)?.text ?? (kind === 'person' ? who(v) : kind === 'seat' ? seatLabel(who(v)) : '') ?? '';
};

/** before 是上一次的：已经选了一个的时候，取回来的只剩对得上的行，没选它时见过的那些留着，换一个不用先清空 */
export function searchValues(results: readonly Result[], before: SearchValues = {}): SearchValues {
  const blocks = results.flatMap((r) => r?.blocks ?? []), out: SearchValues = {};
  for (const f of blocks.filter((b) => b.type === 'filter-bar').flatMap((b) => listOf(b.fields))) {
    const name = f.name;
    if (f.kind !== 'search' || typeof name !== 'string' || Object.hasOwn(out, name)) continue;
    const seen = new Map<string, string>(), chosen = results.some((r) => r?.params?.[name]);
    let partial = false;
    for (const b of blocks) {
      const cols = new Set(listOf(isObj(b.query) ? b.query.filter : null).filter((x) => x.value === `$${name}` || x.values === `$${name}`).map((x) => x.col));
      if (!cols.size || !b.data) continue;
      partial ||= b.data.truncated === true;
      for (const c of b.data.columns) if (cols.has(c.name)) for (const row of b.data.rows) {
        const v = row[c.name], key = v === null || v === undefined ? '' : String(v);
        if (key && key.length <= SEARCH_MAX && !seen.has(key)) seen.set(key, say(b, c, v) || key);
      }
    }
    if (chosen) {
      const kept = Object.hasOwn(before, name) ? before[name] : undefined;
      partial ||= kept?.partial ?? true;
      for (const o of kept?.options ?? []) if (!seen.has(o.value)) seen.set(o.value, o.label);
    }
    out[name] = { options: [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => byName.compare(a.label, b.label)), partial };
  }
  return out;
}
