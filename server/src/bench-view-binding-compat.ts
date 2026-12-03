/** #1113: compare only a binding's data contract; no store writes or UI behavior. */
import { planQuery, type DatasetDef } from './bench-query.ts';
import type { ViewDoc } from './bench-views.ts';
type Obj = Record<string, unknown>;
const object = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const canonical = (x: unknown): string => JSON.stringify(x, function (_key, value) { return object(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value; });
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const optionValues = (options: unknown) => Array.isArray(options) ? options.map(o => object(o) && typeof o.value === 'string' ? o.value : o) : options;
const parameters = (view: ViewDoc['views'][number]) => new Map(view.blocks.filter(b => b.type === 'filter-bar').flatMap(b => (b.fields as Obj[]).map(f => { const { label: _label, ...meaning } = f; return [String(f.name), Object.hasOwn(meaning, 'options') ? { ...meaning, options: optionValues(meaning.options) } : meaning] as const; })));
const queryCore = (q: Obj) => { const { select: _select, measures: _measures, ...rest } = q; return rest; };
const expression = (q: Obj, name: string) => { const m = Array.isArray(q.measures) ? q.measures.find(x => object(x) && x.as === name) : undefined; if (!object(m)) return { column: name }; const { label: _label, ...meaning } = m; return meaning; };
export function compatibleBindingSlots(before: ViewDoc | null, after: ViewDoc, slots: unknown, datasets: Map<string, DatasetDef>): { slots: unknown; errors: { slot: string; reason: string }[] } {
  const errors: { slot: string; reason: string }[] = [];
  if (!before || !object(slots)) return { slots, errors: [{ slot: '*', reason: '原视图或槽记录不可确认' }] };
  const next: Obj = Object.create(null);
  for (const [name, raw] of Object.entries(slots)) {
    const reject = (reason: string) => errors.push({ slot: name, reason });
    if (!object(raw) || typeof raw.view !== 'string' || !Number.isSafeInteger(raw.block)) { reject('原绑定位置无效'); continue; }
    const oldView = before.views.find(v => v.key === raw.view), newView = after.views.find(v => v.key === raw.view);
    const oldBlock = oldView?.blocks[Number(raw.block)];
    if (!oldView || !newView || !oldBlock) { reject('绑定的视图或块已不存在'); continue; }
    let index = Number(raw.block);
    if (typeof oldBlock.key === 'string') {
      const matches = newView.blocks.map((b, i) => b.key === oldBlock.key ? i : -1).filter(i => i >= 0);
      if (matches.length !== 1) { reject('块 key 已删除或不能唯一对应'); continue; }
      index = matches[0];
    }
    const block = newView.blocks[index];
    if (!block || block.type !== oldBlock.type || !object(block.query) || !object(oldBlock.query)) { reject('绑定块被删、移位或不再是同一种取数块'); continue; }
    if (!same(queryCore(oldBlock.query), queryCore(block.query))) { reject('数据集、筛选、分组、排序或上限已改变'); continue; }
    try {
      const oldPlan = planQuery(oldBlock.query, datasets), plan = planQuery(block.query, datasets);
      const fields = object(raw.columns) ? Object.values(raw.columns) : oldPlan.columns.map(c => c.name);
      const oldParams = parameters(oldView), newParams = parameters(newView);
      const usedParams = new Set([...oldPlan.params, ...Object.keys(object(raw.params) ? raw.params : {})]);
      for (const param of usedParams) if (!oldParams.has(param) || !same(oldParams.get(param), newParams.get(param))) reject('参数声明已改变：' + param);
      for (const field of new Set(fields)) {
        const old = oldPlan.columns.find(c => c.name === field), current = plan.columns.find(c => c.name === field);
        if (typeof field !== 'string' || !old || !current || old.type !== current.type || old.role !== current.role || !same(expression(oldBlock.query, field), expression(block.query, field))) reject('槽使用的列已删除、改名或改变含义：' + String(field));
      }
    } catch { reject('绑定查询或所用列不能按现有数据集确认'); }
    next[name] = { ...raw, block: index };
  }
  return { slots: next, errors };
}
