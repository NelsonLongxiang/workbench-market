/**
 * #1285 表格块行内编辑：纯逻辑，不碰 React。可编辑的判定、按主键组 cell.key、本地预检、保存失败的说法。
 * 这里判的只是「能不能进入编辑、请求怎么组」；真正的校验与授权在服务端（updateCell 逐项再判），这些不替代它。
 */
import type { BlockColumn } from './bench-blocks/blocks-view';

/** 编辑要用的列信息：声明了 editable 的表格块在取数应答的列上带（见 BlockColumn） */
export type EditableColumn = BlockColumn & { values?: Record<string, string> };
export type EditableInput = { editable: unknown; can_submit: unknown; columns: EditableColumn[]; disabled?: boolean; reportOnly?: boolean; aggregated?: boolean };

/** 这张表现在能不能改：声明了可编辑列、有 can_submit、页面没禁用、不在只读报告里、也不是分组汇总的结果 */
export function tableEditable(input: EditableInput): boolean {
  if (input.disabled === true || input.reportOnly === true || input.aggregated === true) return false;
  if (input.can_submit !== true) return false;
  const names = editableNames(input.editable);
  return names.length > 0 && names.some((n) => editableColumn(input.columns, n) !== null);
}

/** 视图描述里声明的可编辑列名（只收非空字符串、去重，保持声明次序） */
export function editableNames(editable: unknown): string[] {
  if (!Array.isArray(editable)) return [];
  const out: string[] = [];
  for (const v of editable) if (typeof v === 'string' && v && !out.includes(v)) out.push(v);
  return out;
}

/** 这一列能不能改：在 editable 里、存在、不是主键、不是自增列（服务端保存视图时已挡主键与自增，这里再挡一道是为了不发出注定被拒的请求） */
export function editableColumn(columns: EditableColumn[], name: string): EditableColumn | null {
  const c = columns.find((x) => x.name === name);
  return c && c.key !== true && c.auto !== true ? c : null;
}

/** 数据集的主键列名（取数应答里 key 为 true 的列），按列的次序 */
export function keyColumns(columns: EditableColumn[]): EditableColumn[] {
  return columns.filter((c) => c.key === true);
}

/** 按主键从这一行取值组 cell.key。主键取不到、或取到空，返回 null：这一行改不了，不要发请求 */
export function cellKey(columns: EditableColumn[], row: Record<string, unknown>): Record<string, unknown> | null {
  const keys = keyColumns(columns);
  if (!keys.length) return null;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = row[k.name];
    if (v === null || v === undefined || v === '') return null;
    out[k.name] = v;
  }
  return out;
}

/** 这一列在不在视图声明的 editable 名单里（名单只是声明；列本身能不能改另见 editableColumn） */
export function declaredEditable(input: Pick<EditableInput, 'editable'>, column: string): boolean {
  return editableNames(input.editable).includes(column);
}

/** 这一格现在能不能进入编辑：表可改、这一列在 editable 里声明过、列本身能改、这一行对得回唯一的一行原行（主键给得齐） */
export function cellEditable(input: EditableInput, column: string, row: Record<string, unknown>): boolean {
  if (!tableEditable(input)) return false;
  if (!declaredEditable(input, column)) return false;
  const c = editableColumn(input.columns, column);
  return !!c && cellKey(input.columns, row) !== null;
}

export type Precheck = { ok: true; value: unknown } | { ok: false; message: string };
const TEXT_MAX = 10000;

/**
 * 发请求之前在本地先拦一道，省一次注定被拒的往返。规则与服务端一致（服务端仍逐项再判）：
 * 必填列不能清空；文本不超上限；有 values 的列写回的必须是取值表里的键；数字要是有限数。
 * 过了就给「要发出去的值」：文本去首尾空白，空串当清空（null）。
 */
export function precheckValue(col: EditableColumn, raw: unknown): Precheck {
  const label = (typeof col.label === 'string' && col.label.trim()) || col.name;
  let value = raw;
  if (col.type === 'text') {
    if (typeof value === 'string') value = value.trim();
    if (value === '') value = null;
    if (value !== null && typeof value !== 'string') return { ok: false, message: '这一列要填文字' };
    if (typeof value === 'string' && value.length > TEXT_MAX) return { ok: false, message: '内容太长了（上限 ' + TEXT_MAX + ' 字）' };
  }
  if (value === null || value === undefined || value === '') {
    return col.required === true ? { ok: false, message: '请填' + label } : { ok: true, value: null };
  }
  if (col.type === 'integer' || col.type === 'decimal') {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (!Number.isFinite(n)) return { ok: false, message: label + '要是数字' };
    if (col.type === 'integer' && !Number.isInteger(n)) return { ok: false, message: label + '要是整数' };
    return { ok: true, value: n };
  }
  if (col.type === 'boolean') {
    if (typeof value !== 'boolean') return { ok: false, message: label + '只能是是或否' };
    return { ok: true, value };
  }
  if (col.values !== undefined) {
    if (typeof value !== 'string' || !Object.hasOwn(col.values, value)) return { ok: false, message: label + '只能是：' + Object.keys(col.values).join('、') };
    return { ok: true, value };
  }
  if (col.type === 'image') {
    if (typeof value !== 'string') return { ok: false, message: label + '要是图片链接' };
    return { ok: true, value };
  }
  return { ok: true, value };
}

/** 新旧值在「要不要发请求」的意义上一样吗。
 *  归一的规则与 precheckValue 一致：null、undefined、去空白后的空串都是「清空」，算同一个值；文本去首尾空白再比。
 *  数字与其字符串（1 和 '1'）、日期与它的别的写法不强行判同：那种交给服务端判，应答说 unchanged 就不动格子。 */
export function sameValue(a: unknown, b: unknown): boolean {
  const n = (v: unknown) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
    return v;
  };
  const x = n(a), y = n(b);
  return x === y;
}

/** 保存失败后怎么说。状态码为准；服务端给了 message（400 invalid 的逐条说明）就带上 */
export function cellSaveFailure(status: number, body: { error?: string; message?: string } | null): string {
  if (status === 400) {
    const m = typeof body?.message === 'string' ? body.message : '';
    return '没改成：' + (m || '这一格的值不合要求');
  }
  if (status === 409) return '这一行已经被别人改过，已恢复为原值，请刷新后再改。';
  if (status === 404) return '这一行已经不在了，请刷新。';
  if (status === 403) return '你没有改这张表的权限。';
  if (status === 401) return '请先登录';
  if (status === 413) return '没改成：内容太长了';
  if (status === 0) return '没保存上，请稍后再试。';
  return '没保存上，请稍后再试。';
}

/** 失败之后这张表要不要整个退回只读：只有「没有权限」是稳定的（403）；网络、冲突、校验都只影响这一格 */
export function tableGoesReadOnly(status: number): boolean {
  return status === 403 || status === 401;
}
