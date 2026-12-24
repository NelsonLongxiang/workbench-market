/**
 * 数据视图组件（bench-blocks）里的判断：数字怎么写、表格的格子按什么画、图表的系列怎么拼、出错时说什么。
 * 纯函数，不碰 React；只引 server/src/value-format.ts（数字的显示格式和报告共用一个实现，同样是纯函数），单测直接用 Node 加载这个文件。
 *
 * 数据的形状就是台库查询的应答：{ columns, rows, truncated }。驾驶舱用这些组件时，把自己的数据转成这个形状递进来。
 */
import { columnNumberSpec, formatNumber, plainNumber } from '../../../server/src/value-format.ts';
export type BlockColType = 'text' | 'integer' | 'decimal' | 'date' | 'datetime' | 'boolean' | 'image';
/** 表格里这一列按什么画；不给就按列的类型推（数字 → number，时间 → time，其余 → text） */
export type CellKind = 'text' | 'number' | 'time' | 'date' | 'bool' | 'person' | 'seat' | 'status' | 'image';
/** format：#1095 列的显示格式（写法见 server/src/value-format.ts 的 columnNumberSpec）；detail_only：只在行详情里显示，主表不占列 */
/**
 * #1285 行内编辑：声明了 editable 的表格块，取数应答的列上多带四项（服务端 bench-query.ts 的 OutColumn 同名同义）：
 * key 是主键列（组 cell.key 用）、auto 是自增列、required 必填、values 是取值表（键为写回的值）。只在那一种块上出现。
 */
export type BlockColumn = { name: string; type: BlockColType; label?: string; role?: string; display?: CellKind; format?: Record<string, unknown>; scale?: number; detail_only?: boolean; key?: true; auto?: true; required?: true; values?: Record<string, string> };
export type BlockData = { columns: BlockColumn[]; rows: Record<string, unknown>[]; truncated?: boolean };
export type BlockError = { code: string; message?: string };

/** 一个系列最多几个：再多就看不清了，后面的并成「其他」（和现有看板的规则一致） */
/**
 * 筛选栏显示的值、下一次改动基于的值：视图里写的缺省值，上面盖页面自己拿着的「人最新选的」（台页面是地址里的，驾驶舱面板是它自己记着的）。
 * 不拿上一次取数回来的 params：那一份可能还是改动之前的（取数还在路上），在它上面算下一次改动，会把刚改、还没取回来的那一项冲掉。
 */
export function filterBarValue(fields: { name: string; default?: unknown }[], chosen: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) if (typeof f.default === 'string' && f.default !== '') out[f.name] = f.default;
  for (const [k, v] of Object.entries(chosen)) if (typeof v === 'string' && v !== '') out[k] = v;
  return out;
}

export const MAX_SERIES = 5;
export const OTHER = '其他';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 数字的写法：千分位；小数最多两位，整数不带小数点；不是数字的给「-」 */
export function fmtNumber(v: unknown): string {
  if (!isNum(v)) return '-';
  const neg = v < 0, abs = Math.abs(v);
  const fixed = Number.isInteger(abs) ? String(abs) : abs.toFixed(2).replace(/\.?0+$/, '');
  const [int, frac] = fixed.split('.');
  return `${neg ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
}

export function cellKind(col: BlockColumn): CellKind {
  if (col.display) return col.display;
  if (col.type === 'integer' || col.type === 'decimal') return 'number';
  if (col.type === 'datetime') return 'time';
  if (col.type === 'date') return 'date';
  if (col.type === 'boolean') return 'bool';
  if (col.type === 'image') return 'image';
  return 'text';
}

/**
 * 图片列（docs/image-step1.md 第五节、用例 9）：浏览器不直接访问图片链接，一律经市场的代取地址。
 * 代取按引用判（Q9）：地址里带上来源视图——就是这次取数用的台、视图、版本和筛选值，服务端照这组参数重渲染这份视图、核对图片列里确实有这条链接。
 */
export type ImageSource = { bench: string; view: string; version?: number; params?: Record<string, string> };
export function imageSrc(ref: unknown, src: ImageSource | null | undefined): string | null {
  if (typeof ref !== 'string' || ref === '' || !src || !src.bench || !src.view) return null;
  const q = new URLSearchParams();
  q.set('u', ref);
  q.set('view', src.view);
  if (typeof src.version === 'number' && Number.isInteger(src.version) && src.version > 0) q.set('version', String(src.version));
  for (const [k, v] of Object.entries(src.params ?? {})) if (typeof v === 'string' && v !== '') q.set(`p.${k}`, v);
  return `/api/bench-views/${encodeURIComponent(src.bench)}/image?${q.toString()}`;
}

/** #1095 数据视图里的数：列配了 format 按它写（和报告共用一个实现）；没配（或配得不对）原样写，只加千分位，不截断、不补零。不是数写「-」 */
type ColumnNumberStyle = Pick<BlockColumn, 'scale'> & { format?: unknown };
export function fmtColumnNumber(v: unknown, col?: ColumnNumberStyle | null): string {
  const format = col?.format ?? (col?.scale === undefined ? undefined : { decimals: col.scale });
  if (format !== undefined) {
    const parsed = columnNumberSpec(format);
    if (parsed.ok) return formatNumber(v, parsed.spec) ?? '-';
  }
  return plainNumber(v) ?? '-';
}
/** 主表里占列的：去掉只在行详情里显示的 */
export const mainColumns = <C extends { detail_only?: boolean }>(cols: C[]): C[] => cols.filter((c) => !c.detail_only);

/** 格子里的文字（人、席位、状态、时间由组件自己画，这里给不出的返回原文）；数按这一列的格式写 */
export function cellText(v: unknown, kind: CellKind, col?: ColumnNumberStyle | null): string {
  if (v === null || v === undefined || v === '') return '-';
  if (kind === 'number') return fmtColumnNumber(v, col);
  if (kind === 'bool') return v === true ? '是' : v === false ? '否' : '-';
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '-';
}

export const colLabel = (data: BlockData | null | undefined, name: string): string => {
  const c = data?.columns.find((x) => x.name === name);
  return c?.label || name;
};

/** 统计卡：取第一行的那一列 */
export function statOf(data: BlockData | null | undefined, value: string): number | null {
  const v = data?.rows[0]?.[value];
  return isNum(v) ? v : null;
}

/** 进度：值和总数都取第一行；总数可以是写死的数字。比例夹在 0～1 之间；总数不是正数时没有比例 */
export function progressOf(data: BlockData | null | undefined, value: string, total: string | number): { value: number; total: number; ratio: number | null } | null {
  const row = data?.rows[0];
  if (!row) return null;
  const v = row[value], t = typeof total === 'number' ? total : row[total];
  if (!isNum(v) || !isNum(t)) return null;
  return { value: v, total: t, ratio: t > 0 ? Math.min(1, Math.max(0, v / t)) : null };
}

/** 下拉筛选的选项（#1118）：一组文本时按 value_labels（字段名 → 取值 → 说法）显示说法，值仍是原文；已写成 { value, label } 的照用 */
export function filterOptions(field: string, options: unknown, labels?: unknown): { value: string; label: string }[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((o): { value: string; label: string }[] => {
    if (typeof o === 'string') return [{ value: o, label: valueLabel(labels, field, o)?.text ?? o }];
    if (o && typeof o === 'object' && typeof (o as { value?: unknown }).value === 'string') {
      const x = o as { value: string; label?: unknown };
      return [{ value: x.value, label: typeof x.label === 'string' && x.label ? x.label : x.value }];
    }
    return [];
  });
}

export type SeriesModel = {
  categories: string[];
  series: { name: string; values: (number | null)[] }[];
  /** 系列超过上限、后面的并成了「其他」 */
  merged: boolean;
  /** 每个类目对应的原始行（点了图上的一格，把它交给调用方） */
  rowsAt: Record<string, unknown>[][];
};
const text = (v: unknown) => (v === null || v === undefined || v === '' ? '（空）' : String(v));

/**
 * 柱和线的系列。两种写法：给多个 y（每个 y 一个系列），或者给一个 y 加 series 列（按那一列的取值分系列）。
 * 类目按数据里出现的先后排；同一个类目、同一个系列出现多行时相加。
 * labels 是视图描述里的 value_labels（列名 → 取值 → 说法，#1118）：横轴类目和拆系列的名字照说法显示；
 * 类目和系列都按原值分组（两个取值配了同一句说法也各自一格、各自一个系列，不相加）；显示名撞了就在后面带上原值区分。没配说法的照原值。
 */
export function toSeries(data: BlockData | null | undefined, x: string, y: string | string[], seriesCol?: string, labels?: unknown): SeriesModel {
  const rows = data?.rows ?? [], ys = Array.isArray(y) ? y : [y];
  const shown = (col: string, v: unknown) => (v === null || v === undefined || v === '' ? text(v) : valueLabel(labels, col, v)?.text ?? text(v));
  /** 显示名重名的，各自带上原值：「同一区（e）」「同一区（w）」 */
  const distinct = (items: { key: string; name: string }[]) => {
    const n = new Map<string, number>();
    for (const it of items) n.set(it.name, (n.get(it.name) ?? 0) + 1);
    return items.map((it) => ((n.get(it.name) ?? 0) > 1 && it.name !== it.key ? `${it.name}（${it.key}）` : it.name));
  };
  const catItems: { key: string; name: string }[] = [], catIndex = new Map<string, number>(), rowsAt: Record<string, unknown>[][] = [];
  for (const r of rows) {
    const c = text(r[x]);
    if (!catIndex.has(c)) { catIndex.set(c, catItems.length); catItems.push({ key: c, name: shown(x, r[x]) }); rowsAt.push([]); }
    rowsAt[catIndex.get(c) as number].push(r);
  }
  const categories = distinct(catItems);
  const acc = new Map<string, { name: string; values: (number | null)[] }>();
  const add = (key: string, name: string, cat: string, v: unknown) => {
    if (!acc.has(key)) acc.set(key, { name, values: categories.map(() => null) });
    if (!isNum(v)) return;
    const arr = (acc.get(key) as { values: (number | null)[] }).values, i = catIndex.get(cat) as number;
    arr[i] = (arr[i] ?? 0) + v;
  };
  if (seriesCol) for (const r of rows) add(text(r[seriesCol]), shown(seriesCol, r[seriesCol]), text(r[x]), r[ys[0]]);
  else for (const name of ys) { const label = colLabel(data, name); for (const r of rows) add(label, label, text(r[x]), r[name]); }
  const entries = [...acc.entries()];
  const names = distinct(entries.map(([key, v]) => ({ key, name: v.name })));
  let series = entries.map(([, v], i) => ({ name: names[i], values: v.values }));
  const merged = series.length > MAX_SERIES;
  if (merged) {
    const rest = series.slice(MAX_SERIES - 1);
    const other = categories.map((_, i) => { const vs = rest.map((s) => s.values[i]).filter(isNum); return vs.length ? vs.reduce((a, b) => a + b, 0) : null; });
    series = [...series.slice(0, MAX_SERIES - 1), { name: OTHER, values: other }];
  }
  return { categories, series, merged, rowsAt };
}

export type Slice = { name: string; value: number; rows: Record<string, unknown>[] };
/** 饼：按标签合并，从大到小；超过上限的并成「其他」；不是正数的不画 */
export function toSlices(data: BlockData | null | undefined, label: string, value: string): { slices: Slice[]; merged: boolean; total: number } {
  const by = new Map<string, Slice>();
  for (const r of data?.rows ?? []) {
    const v = r[value];
    if (!isNum(v) || v <= 0) continue;
    const name = text(r[label]);
    const s = by.get(name) ?? { name, value: 0, rows: [] };
    s.value += v; s.rows.push(r);
    by.set(name, s);
  }
  let slices = [...by.values()].sort((a, b) => b.value - a.value);
  const total = slices.reduce((a, s) => a + s.value, 0), merged = slices.length > MAX_SERIES;
  if (merged) {
    const rest = slices.slice(MAX_SERIES - 1);
    slices = [...slices.slice(0, MAX_SERIES - 1), { name: OTHER, value: rest.reduce((a, s) => a + s.value, 0), rows: rest.flatMap((s) => s.rows) }];
  }
  return { slices, merged, total };
}

/** 出错时对人说的话（调用方可以整个换掉）。不把服务端的原话和代号直接给人看 */
export function errorText(e: BlockError): string {
  if (e.code === 'timeout') return '这块数据算得太久，已经停下了。把筛选范围缩小一点再试。';
  if (e.code === 'limit') return '数据太多，一次取不回来。把筛选范围缩小一点；还不行就请负责这个台的人减少列或行数。';
  if (e.code === 'invalid') return '这一块的设置和现在的数据对不上（可能有列被改过）。请负责这个台的人看一下。';
  if (e.code === 'not_found') return '这一块要的数据已经不在了。请负责这个台的人看一下。';
  if (e.code === 'busy') return '现在读写的人太多，稍后再试。';
  if (e.code === 'unavailable') return '这一块引用的常量或变量暂时读不到，请稍后刷新。';
  if (e.code === 'forbidden') return '你的账号现在不能看这块数据。';
  return '读不到这块数据，稍后再试。';
}

export type Tone = 'danger' | 'warning' | 'success';
/** 按值着色的一条规则：某一列的值满足条件，就用这种语气的颜色。颜色只有三种语义色，不能给任意色值 */
export type ToneRule = { col: string; op: '<' | '<=' | '>' | '>=' | '=' | '!='; value: number; tone: Tone };
export const MAX_TONE_RULES = 2;
const TONE_OPS: Record<string, (a: number, b: number) => boolean> = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '=': (a, b) => a === b, '!=': (a, b) => a !== b };
const TONES = ['danger', 'warning', 'success'];
/** 只留写得对的规则，最多两条（保存视图描述时服务端核对过；这里再守一道，写错的当作没有） */
export function toneRules(v: unknown): ToneRule[] {
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is ToneRule => !!r && typeof r === 'object' && typeof r.col === 'string' && Object.hasOwn(TONE_OPS, r.op) && isNum(r.value) && TONES.includes(r.tone)).slice(0, MAX_TONE_RULES);
}
/** 这一行按规则该用什么语气：按先后，第一条满足的算；都不满足、或者那一列不是数字，就没有 */
export function toneOf(row: Record<string, unknown> | undefined, rules: ToneRule[]): Tone | null {
  if (!row) return null;
  for (const r of rules) { const v = Object.hasOwn(row, r.col) ? row[r.col] : undefined; if (isNum(v) && TONE_OPS[r.op](v, r.value)) return r.tone; }
  return null;
}
const TONE_WORD: Record<Tone, string> = { danger: '红', warning: '黄', success: '绿' };
const OP_WORD: Record<string, string> = { '<': '低于', '<=': '不高于', '>': '高于', '>=': '不低于', '=': '等于', '!=': '不等于' };
/** 图下那一行说明：「红 = 毛利率低于 20；黄 = …」。只有一列在算的时候可以不写列名 */
export function toneNote(rules: ToneRule[], data: BlockData | null | undefined, unit = ''): string {
  return rules.map((r) => `${TONE_WORD[r.tone]} = ${colLabel(data, r.col)}${OP_WORD[r.op]} ${fmtNumber(r.value)}${unit}`).join('；');
}

export type ValueLabel = { text: string; tone?: 'success' | 'warning' | 'danger' | 'default' };
/**
 * 视图描述里表格的「取值 → 说法」对照（value_labels：列名 → 取值 → 说法，说法可以只写文字，也可以带颜色）。
 * 返回这个取值该怎么说；没给对照的返回 null（表格把它显示成灰色的原文，不报错）。只认对照自己带的键。
 */
export function valueLabel(labels: unknown, column: string, value: unknown): ValueLabel | null {
  if (!labels || typeof labels !== 'object' || !Object.hasOwn(labels, column)) return null;
  const map = (labels as Record<string, unknown>)[column], key = String(value);
  if (!map || typeof map !== 'object' || !Object.hasOwn(map, key)) return null;
  const hit = (map as Record<string, unknown>)[key];
  if (typeof hit === 'string' && hit) return { text: hit };
  if (hit && typeof hit === 'object' && typeof (hit as ValueLabel).text === 'string' && (hit as ValueLabel).text) {
    const tone = (hit as ValueLabel).tone;
    return { text: (hit as ValueLabel).text, tone: tone === 'success' || tone === 'warning' || tone === 'danger' ? tone : 'default' };
  }
  return null;
}
/** 表格的表头：只用说明名；没配的写「第 N 列」（i 是页面上的次序，从 0 起），不拿列名（键名）兜底 */
export const tableHead = (c: BlockColumn, i: number): string => (typeof c.label === 'string' && c.label.trim() ? c.label : `第 ${i + 1} 列`);

/** 有对照的列按「状态」画（标签），别的列不动 */
export function withLabelColumns(data: BlockData | null | undefined, labels: unknown): BlockData | null {
  if (!data) return null;
  if (!labels || typeof labels !== 'object') return data;
  return { ...data, columns: data.columns.map((c) => (Object.hasOwn(labels, c.name) && !c.display ? { ...c, display: 'status' as const } : c)) };
}

/**
 * 空块怎么说。没有起作用的条件（没写，或只引用了筛选栏里没选的那几项）就不给，由块说「还没有数据」；
 * 筛选栏里选了的在起作用，就请人换一个再看；只有视图里写死的条件，说没有符合条件的。
 * params 是这一次取数用的筛选值。拼进驾驶舱时视图自己的筛选栏不画，但那几项都在顶上那一排里，一样能换
 */
export function emptyText(query: unknown, params: Record<string, string> | undefined): string | undefined {
  const q = (query && typeof query === 'object' ? query : {}) as { filter?: unknown; current_only?: unknown };
  let fixed = q.current_only === true, picked = false;
  for (const f of Array.isArray(q.filter) ? q.filter as { value?: unknown; values?: unknown }[] : []) {
    const raw = f?.values ?? f?.value;
    if (typeof raw !== 'string' || !raw.startsWith('$')) fixed = true;
    else if (params && Object.hasOwn(params, raw.slice(1)) && params[raw.slice(1)]) picked = true;
  }
  return picked ? '按现在选的条件没有数据，换一个再看' : fixed ? '没有符合条件的数据' : undefined;
}

/** 一个块是不是「空」：没有数据，或者一行也没有 */
export const isEmptyData = (data: BlockData | null | undefined): boolean => !data || !Array.isArray(data.rows) || data.rows.length === 0;

/**
 * 一页里各块的宽度：先按 snapSpan 取，再按 12 栏从左往右排行。给了 span 的照给的来；没给的：
 *  · 一个人占了一整行（前面一行放不下它）：撑满这一行，不留半边空白（统计卡一行放满之后，后面的图独占下一行时原来只有 6 栏宽）。
 *  · 统计卡、进度卡（缺省 3 栏）：这一行没放满时，剩下的栏数平分给这一行里没给 span 的统计卡、进度卡，让右边缘和面板对齐——
 *    三张卡各 4 栏、两张各 6 栏、一张卡加一张 6 栏的图各 6 栏。平分后落不到 4 / 6 / 12 上（比如两张卡加一个写了 3 栏的块，余 3 栏）就不分，照旧。
 * blocks 是真正要画出来的块（隐藏的筛选栏、不认识的类型不在里面）
 */
export function layoutSpans(blocks: { type: string; span?: unknown }[]): (3 | 4 | 6 | 12)[] {
  const spans = blocks.map((b) => snapSpan(b.span, b.type));
  const rows: number[][] = [];
  let used = 12;
  spans.forEach((s, i) => {
    if (used + s > 12) { rows.push([i]); used = s; } else { (rows[rows.length - 1] as number[]).push(i); used += s; }
  });
  const auto = (i: number) => typeof blocks[i]?.span !== 'number';
  for (const r of rows) {
    if (r.length === 1) { if (auto(r[0] as number)) spans[r[0] as number] = 12; continue; }
    const cards = r.filter((i) => auto(i) && (blocks[i]?.type === 'stat' || blocks[i]?.type === 'progress'));
    const left = 12 - r.reduce((n, i) => n + (spans[i] as number), 0);
    if (!cards.length || left <= 0 || left % cards.length) continue;
    const to = 3 + left / cards.length;
    if (to === 4 || to === 6 || to === 12) for (const i of cards) spans[i] = to;
  }
  return spans;
}

/**
 * 短值列不折行：数字、日期、时间、是否、状态这几类按这一页里最长的值（和列标题）估一个像素宽度，表格据此给列宽；
 * 文本列给 undefined，分剩下的宽度、超长省略。中日韩字符按两个单位算
 */
export function nowrapWidth(kind: CellKind, title: string, values: string[]): number | undefined {
  if (kind === 'text' || kind === 'person' || kind === 'seat') return undefined;
  // 图片列：缩略图 48px 见方，列宽按表头和缩略图里大的那个给
  if (kind === 'image') return Math.min(240, Math.max(80, [...title].length * 15 + 32));
  const units = (s: string) => [...s].reduce((n, ch) => n + (/[\u2E80-\uFFFF]/.test(ch) ? 2 : 1), 0);
  const longest = Math.max(units(title), kind === 'time' ? 10 : 0, ...values.map(units));
  return Math.min(240, Math.max(64, Math.ceil(longest * 7.5) + 32));
}

/** 排序时一格当什么比：数、文字，或者空（null） */
export type SortKey = number | string | null;
/** 整格就是一个数的文字：1,234.50、¥12、-3、12%。带别的字的（「约 3 件」「3 天」「2026-01」）和逗号隔开的几个数（「12,15」）照文字比 */
const NUMBER_TEXT = /^(?:[-+]?[¥￥$]?|[¥￥$][-+]?)(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/;
/** 库里不少数是存在文字列里的：照数比，不然 100 排在 20 前面。十五位以上的编号当数会丢尾数，照文字比（比法认得出里面的数） */
export function sortKey(v: unknown): SortKey {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = String(v).trim();
  return !s ? null : NUMBER_TEXT.test(s) && s.replace(/\D/g, '').length <= 15 ? Number(s.replace(/[^\d.-]/g, '')) : s;
}
/** 状态列照什么比：要留意的在前（红、橙、灰、绿），同一种颜色的按说法排；没配说法的取值再往后。对照里谁先谁后用不上，存视图时键按字母排过 */
export const statusKey = (v: unknown, said: { text: string; tone?: string } | null | undefined): SortKey =>
  (said ? `${['danger', 'warning', 'default', 'success'].indexOf(said.tone ?? 'default')} ${said.text}` : v === null || v === undefined || v === '' ? null : `9 ${String(v)}`);
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true });
const compareKeys = (a: number | string, b: number | string): number =>
  (typeof a === 'number' ? (typeof b === 'number' ? a - b : -1) : typeof b === 'number' ? 1 : collator.compare(a, b));
/** 排好的新数组，原来的不动。空的不管正倒都在最后；一样大的保持原来的先后 */
export function sortRows<T>(rows: readonly T[], keyOf: (row: T) => SortKey, desc: boolean): T[] {
  return rows.map((row, i) => ({ row, i, k: keyOf(row) }))
    .sort((a, b) => (a.k === null || b.k === null ? Number(a.k === null) - Number(b.k === null) : (desc ? -1 : 1) * compareKeys(a.k, b.k)) || a.i - b.i)
    .map((x) => x.row);
}
/** 表头第一下往哪边排：数、日期、是否先看大的、新的、是的；文字和状态先正序。文字列里装的全是数，也当数 */
export function bigFirst(kind: CellKind, values: readonly unknown[]): boolean {
  if (kind !== 'text') return ['number', 'date', 'time', 'bool'].includes(kind);
  let numbers = false;
  for (const v of values) { const k = sortKey(v); if (typeof k === 'string') return false; if (k !== null) numbers = true; } // 遇到文字就停，几千行也不费事
  return numbers;
}
/** 悬停时说点一下会怎样。first 是第一下往哪边排（bigFirst），desc 是现在的次序，没排是 null；点三下回到原来的次序 */
export function sortHint(kind: CellKind, first: boolean, desc: boolean | null): string {
  if (desc !== null && desc !== first) return '点一下回到原来的次序';
  const down = desc === null ? first : !first;
  const way = kind === 'date' || kind === 'time' ? (down ? '从新到旧排' : '从旧到新排') : kind === 'bool' ? (down ? '把「是」排在前' : '把「否」排在前')
    : first ? (down ? '从大到小排' : '从小到大排') : kind === 'status' ? (down ? '反过来排' : '按状态排') : down ? '按倒序排' : '按正序排';
  return `点一下${desc === null ? '' : '改成'}${way}`;
}

/** 在表里找：空格隔开的几个词，一行里每个词都要出现。大小写、全角半角、字中间的空格都不计较；全是空格就是没在找 */
export const findWords = (find: string): string[] => find.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
/** 一行的字，格和格之间隔开：一个词不会跨着两格对上 */
export const findText = (cells: readonly string[]): string => cells.map((s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')).join('\n');
export const hasWords = (text: string, words: readonly string[]): boolean => words.every((w) => text.includes(w));
/** 表头和第一行之间的那句话：找到几行；数据没显示全时说清只在显示出来的里找、排。没什么要说的给空串 */
export function tableNote({ found, sorted, rows, truncated }: { /** 没在找给 null */ found: number | null; sorted: boolean; rows: number; truncated: boolean }): string {
  const did = [found === null ? '' : '找', sorted ? '排' : ''].filter(Boolean).join('和');
  return `${found === null ? '' : found ? `找到 ${found} 行。` : '没有找到。'}${truncated && did ? `只在显示出来的 ${rows} 行里${did}，没显示的行不在内。` : ''}`;
}

/** 视图描述里的 span（1～12）落到看板只认的四种宽度上；不给时按组件类型取 */
export function snapSpan(span: unknown, type: string): 3 | 4 | 6 | 12 {
  if (typeof span === 'number') return span <= 3 ? 3 : span <= 4 ? 4 : span <= 6 ? 6 : 12;
  if (type === 'stat' || type === 'progress') return 3;
  if (type === 'table' || type === 'records' || type === 'filter-bar' || type === 'dag' || type === 'gantt' || type === 'flow') return 12;
  return 6;
}

// —— 记录卡（records，#858）——

/**
 * 来源链接只认 http(s) 的完整网址，规则和服务端 server/src/bench-views.ts 的 safeLink 一样（两边各核一次）：
 * javascript:、data:、相对地址、以 // 开头的协议相对地址、带账号密码的都不认。认的给 { href, host }（host 只是主机名），不认的给 null。
 */
export function safeLink(v: unknown): { href: string; host: string } | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!/^https?:\/\/[^/\s]/i.test(t) || t.length > 2000) return null;
  let u: URL;
  try { u = new URL(t); } catch { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) return null;
  return { href: u.href, host: u.hostname };
}

/** image：图片列的原值（格子里的链接）；有它时卡片上画缩略图，不画 text */
export type RecordField = { name: string; label: string; text: string; empty: boolean; image?: string };
export type RecordBadge = { text: string; tone: 'success' | 'warning' | 'danger' | 'default'; undefinedValue: boolean };
/** 链接三种：来源网址（href/host）、来源地址无效（invalid）、跳到本台另一份视图并带这一行的筛选（view/params，#1118） */
export type RecordLink = { label: string; href: string; host: string } | { label: string; invalid: true } | { label: string; view: string; params: Record<string, string> };
export type RecordLinkSpec = { col: string; label: string } | { view: string; params?: Record<string, string>; label: string };
export type RecordCard = { key: string; title: string; badges: RecordBadge[]; date: string | null; fields: RecordField[]; details: RecordField[]; links: RecordLink[] };
export type RecordsSpec = { title_col: string; badges?: string[]; fields?: string[]; details?: string[]; date_col?: string; links?: RecordLinkSpec[]; value_labels?: unknown };

const fmtDate = (v: unknown, kind: CellKind): string => {
  if (typeof v !== 'string' || !v) return '未填';
  if (kind === 'date') return v.slice(0, 10);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * 一行数据 → 一张卡片要显示的东西。全部是纯文本：页面原样当文字显示，不解析 HTML、markdown。
 * 空值写「—」（日期写「未填」），不当成完成；取值在 value_labels 里有说法的照说法，没有的照原值、标「未定义的取值」。
 * linkTargets 是服务端核过的这一行的链接（[{ href, host } | null]）；页面再用 safeLink 核一次，两边都认才渲染成链接。
 */
export function recordCards(data: BlockData | null | undefined, spec: RecordsSpec, linkTargets?: unknown): RecordCard[] {
  if (!data) return [];
  const col = (name: string) => data.columns.find((c) => c.name === name);
  const label = (name: string) => col(name)?.label || '';
  const field = (row: Record<string, unknown>, name: string): RecordField => {
    const c = col(name), v = row[name];
    const hit = valueLabel(spec.value_labels, name, v);
    const empty = v === null || v === undefined || v === '';
    const kind = c ? cellKind(c) : 'text';
    if (kind === 'image') return { name, label: label(name), text: empty ? '—' : '图片', empty, ...(empty || typeof v !== 'string' ? {} : { image: v }) };
    const text = empty ? (kind === 'date' || kind === 'time' ? '未填' : '—') : hit ? hit.text : kind === 'date' || kind === 'time' ? fmtDate(v, kind) : cellText(v, kind === 'status' ? 'text' : kind, c);
    return { name, label: label(name), text, empty };
  };
  const targets = Array.isArray(linkTargets) ? linkTargets : [];
  return data.rows.map((row, i) => {
    const t = row[spec.title_col];
    const title = t === null || t === undefined || t === '' ? '（没有标题）' : typeof t === 'string' ? t : String(t);
    const badges = (spec.badges ?? []).map((name): RecordBadge | null => {
      const v = row[name];
      if (v === null || v === undefined || v === '') return null;
      const hit = valueLabel(spec.value_labels, name, v);
      return hit ? { text: hit.text, tone: hit.tone ?? 'default', undefinedValue: false } : { text: String(v), tone: 'default', undefinedValue: true };
    }).filter((b): b is RecordBadge => !!b);
    const dc = spec.date_col ? col(spec.date_col) : undefined;
    const date = spec.date_col ? fmtDate(row[spec.date_col], dc ? cellKind(dc) : 'date') : null;
    const rowTargets = Array.isArray(targets[i]) ? targets[i] as unknown[] : [];
    const links = (spec.links ?? []).map((l, li): RecordLink | null => {
      if ('view' in l) {
        // 台内下钻：筛选值取这一行的列；有一项是空的（或不是文字、数字、布尔）就不给这条链接，免得跳过去看到的是没筛的全部
        const params: Record<string, string> = {};
        for (const [name, c] of Object.entries(l.params ?? {})) {
          const v = row[c];
          if (v === null || v === undefined || v === '' || (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) return null;
          params[name] = String(v);
        }
        return { label: l.label, view: l.view, params };
      }
      const raw = row[l.col];
      if (raw === null || raw === undefined || raw === '') return null; // 这一行没有这项来源：不显示
      const server = rowTargets[li] as { href?: unknown } | null | undefined;
      const mine = safeLink(raw);
      // 两边都认、而且认出来是同一个地址，才给链接
      return mine && server && server.href === mine.href ? { label: l.label, href: mine.href, host: mine.host } : { label: l.label, invalid: true };
    }).filter((x): x is RecordLink => !!x);
    // #1095 只在行详情里显示的列：写在 fields 里也挪到展开后的 details 里
    const fieldNames = (spec.fields ?? []).filter((n) => !col(n)?.detail_only);
    const detailNames = [...(spec.details ?? []), ...(spec.fields ?? []).filter((n) => col(n)?.detail_only && !(spec.details ?? []).includes(n))];
    return { key: String(i), title, badges, date, fields: fieldNames.map((n) => field(row, n)), details: detailNames.map((n) => field(row, n)), links };
  });
}

/** 长文字要不要先收起：超过这么多字，或者有换行 */
export const RECORD_CLAMP_CHARS = 120;
export const isLongText = (s: string): boolean => s.length > RECORD_CLAMP_CHARS || s.includes('\n');
