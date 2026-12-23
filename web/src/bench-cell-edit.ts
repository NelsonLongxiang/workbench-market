/**
 * #1285 表格块行内编辑：纯逻辑，不碰 React。可编辑的判定、按主键认行、输入框里的字和存的值怎么互换、本地预检、没存上的说法。
 * 这里判的只是「能不能进入编辑、请求怎么组」；真正的校验与授权在服务端（updateCell 逐项再判），这些不替代它。
 */
import type { BlockColumn } from './bench-blocks/blocks-view';
import { columnNumberSpec } from '../../server/src/value-format.ts';

/** 编辑要用的列信息：声明了 editable 的表格块在取数应答的列上带（见 BlockColumn） */
export type EditableColumn = BlockColumn & { values?: Record<string, string> };
export type EditableInput = { editable: unknown; can_submit: unknown; columns: EditableColumn[] };

/** 这张表现在能不能改：声明了可编辑列、这个人有 can_submit、取回来的列里有主键（没有就认不出是哪一行） */
export function tableEditable(input: EditableInput): boolean {
  return input.can_submit === true && keyColumns(input.columns).length > 0 && editableNames(input.editable).some((n) => editableColumn(input.columns, n) !== null);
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

/** 这一行的编号：主键值连起来。主键给不齐的没有编号，也就改不了 */
export function rowId(columns: EditableColumn[], row: Record<string, unknown>): string | null {
  const key = cellKey(columns, row);
  return key && JSON.stringify(Object.values(key));
}

/** 编号 → 行。两行撞了同一个编号（对不回唯一的一行原行），两行都不收 */
export function rowsById<R extends Record<string, unknown>>(columns: EditableColumn[], rows: R[]): Map<string, R> {
  const out = new Map<string, R>(), twice = new Set<string>();
  for (const r of rows) {
    const id = rowId(columns, r);
    if (id === null) continue;
    if (out.has(id)) twice.add(id); else out.set(id, r);
  }
  for (const id of twice) out.delete(id);
  return out;
}

const isNumber = (col: EditableColumn) => col.values === undefined && (col.type === 'integer' || col.type === 'decimal');
/** 去掉换算带出来的浮点尾巴：0.07 / 0.01 是 7，不是 7.000000000000001 */
const tidy = (n: number) => Number(n.toPrecision(15));
/** 数字列在格子里是按什么写的：百分比、带单位的，输入框也按那个写，看到什么就改什么。by 是「输入框里的 1 等于存的多少」 */
export function numberScale(col: EditableColumn): { by: number; suffix: string } {
  const f = isNumber(col) && col.format ? columnNumberSpec(col.format) : null;
  if (!f?.ok) return { by: 1, suffix: '' };
  return f.spec.style === 'percent' ? { by: 0.01, suffix: '%' } : { by: f.spec.divisor, suffix: f.spec.suffix };
}

/** 存的值写成输入框里的字 */
export function draftText(col: EditableColumn, value: unknown): string {
  if (value === null || value === undefined) return '';
  return isNumber(col) && typeof value === 'number' ? String(tidy(value / numberScale(col).by)) : String(value);
}

/** 输入框里的字换回要存的值。数字列认全角数字、千分位和自带的单位；认不出是数的原样给，由 precheckValue 说原因 */
export function readDraft(col: EditableColumn, text: string): unknown {
  if (!isNumber(col)) return text;
  const { by, suffix } = numberScale(col);
  let s = text.normalize('NFKC').replace(/[,\s]/g, '');
  if (suffix && s.endsWith(suffix)) s = s.slice(0, -suffix.length);
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? tidy(n * by) : text;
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

/** 没存上怎么说。状态码为准；服务端说了具体原因（400 的说明、引用对不上时 409 逐条的 details）就带上 */
export function cellSaveFailure(status: number, body: { message?: string; details?: unknown } | null): string {
  const why = Array.isArray(body?.details) && typeof body.details[0] === 'string' ? body.details[0] : '';
  if (status === 400) return `没存上：${(typeof body?.message === 'string' && body.message) || '这一格的值不合要求'}`;
  if (status === 409 && why) return `没存上：${why}`;
  if (status === 409) return '没存上：这一格刚刚有变化。现在显示的是最新的值，要改请再改一次。';
  if (status === 404) return '没存上：这一行已经不在了。';
  if (status === 403) return '没存上：你没有改这张表的权限。';
  if (status === 401) return '没存上：登录过期了，请重新登录后再改。';
  if (status === 413) return '没存上：内容太长了。';
  return '没存上：网络或服务暂时不通。';
}

/** 失败之后这张表要不要整个退回只读：没有权限、登录过期是稳定的；网络、冲突、校验都只影响这一格 */
export function tableGoesReadOnly(status: number): boolean {
  return status === 403 || status === 401;
}
