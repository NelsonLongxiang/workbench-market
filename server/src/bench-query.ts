/**
 * 数据视图的查询描述（docs/data-views.md 第五节）：台的作者和 agent 不写 SQL，只给一份描述；这里把它核对并翻成参数化语句。
 *
 * 纯函数，不碰库：数据集的定义由调用方给。两处用它——台库读数据（services/bench-store.ts），和保存视图描述时核对里面的查询（bench-views.ts）。
 *
 * 安全口径：
 *   · 数据集名、列名、别名只认白名单写法，而且必须是已定义的；拼进语句的只有这些核对过的名字（加固定前缀或双引号），值一律走参数。
 *   · 没有连表、没有子查询、没有任意表达式。
 *   · 行数有硬上限；数据集本身的行数也有上限（见 BENCH_LIMITS），所以一次查询的代价有界。
 * 两种库都认的写法：排序写明 NULLS LAST。「包含」随库不同，这里不写：由调用方把 db.ts 台库一段里的写法递进来（opts.contains）。
 * 这个文件运行时不引用 db.ts（只引用类型），所以引用它不会顺带打开主库。
 */
import type { BenchColumnType } from './db.ts';
import { columnNumberSpec } from './value-format.ts';

export const BENCH_LIMITS = {
  datasets: 50, columns: 60, keyColumns: 8, rows: 500_000, rowsPerWrite: 5_000, textChars: 10_000,
  snapshots: 5, bigRows: 50_000, bigSnapshots: 2, viewVersions: 100, viewBytes: 200_000, queryLimit: 5_000, queryDefault: 200,
  noteChars: 200, writeLog: 5_000, changeLog: 2_000, filters: 20, measures: 12, inValues: 200,
  // 数据量（UTF-8 字节：文本按字节数，数字和布尔算 8，空算 1）：单个数据集、一个台的在用数据合计、一次写入、一次整份替换的请求体。
  // 快照不把行读进内存（逐行扫一遍只算摘要，再在库里直接 INSERT … SELECT 复制），放大行数不放大快照的内存占用，只放大磁盘与用时（见 docs/data-views.md 性能节的 50 万行实测）；
  // 整份替换的内存由 replaceBytes 封顶，不跟 datasetBytes 走（#1438 裁定：数据集能装多少和一次请求能带多少是两回事）。
  // #1437：行数上限 5 万 → 50 万（属主 2026-12-08 定），字节上限按同一比例放大：单个数据集 32 MB → 320 MB，单台在用合计 256 MB → 2.56 GB。
  // #1438 裁定（属主 2026-12-08，卡 d-fb1ed370）：一次 replace 的请求体另封 32 MB（放大前的数据集字节上限）。50 万行窄表约 22 MB 仍可一次替换；
  // 更宽的表用现有追加（5000 行 / 16 MB）分批到位。库存上限（datasetBytes 320 MB / storeBytes 2.56 GB）不动。
  datasetBytes: 320_000_000, storeBytes: 2_560_000_000, writeBytes: 16_000_000, replaceBytes: 32_000_000,
  // 列定义的历史版本每个数据集留最近多少版
  datasetVersions: 100,
  // 一次查询取回的内容（各格的字符数加起来）的上限：再大就不该一次取
  resultChars: 8_000_000,
  // 时限（毫秒）：读、写各一个；到了时限加宽限还没停下来，才强行终止工作线程
  queryMs: 3_000, writeMs: 15_000, killGraceMs: 2_000,
  // 排着队等工作线程的读写个数的上限
  queue: 200,
} as const;

export const NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const COLUMN_TYPES: readonly BenchColumnType[] = ['text', 'integer', 'decimal', 'date', 'datetime', 'boolean', 'image'];

/** 图片列（docs/image-step1.md）：格子里存图片链接，最长这么多个字符 */
export const IMAGE_REF_CHARS = 2048;
/** 格子里的值写法对不对（写入时核）：http(s) 完整链接，或图库内的相对路径（不以 / 开头、不含 .. 段、没有协议、没有反斜杠和空白） */
export function imageRefOk(v: string): boolean {
  if (!v || v.length > IMAGE_REF_CHARS || /[\s\u0000-\u001f\u007f\\]/.test(v)) return false;
  if (/^https?:\/\//i.test(v)) {
    try { const u = new URL(v); return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname && !u.username && !u.password; } catch { return false; }
  }
  if (v.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(v)) return false;
  return galleryPathOk(v);
}
/** 图库内的路径（相对路径，或完整链接去掉图库前缀后的部分）：每一段解码后都不能是 . 或 ..，也不能解码出 / 或 \（%2f、%5c 拐出前缀） */
export function galleryPathOk(p: string): boolean {
  return p.split(/[?#]/)[0].split('/').every((seg) => {
    let d: string;
    try { d = decodeURIComponent(seg); } catch { return false; }
    return d !== '.' && d !== '..' && !/[/\\]/.test(d);
  });
}

/**
 * 列定义。values：这一列各个取值是什么意思（业务口径，比如 { ok: '正常', bad: '异常' }），由定义数据集的人写，dataset_list 原样给出；
 * auto：主键由服务端分配（只用于唯一的整数主键列；追加时没给这一列的行，按现有最大值往上数）
 */
/** #1095 列的显示格式（写法见 server/src/value-format.ts 的 columnNumberSpec，只用于整数列、小数列）；detail_only：只在行详情里显示 */
export type ColumnFormat = Record<string, unknown>;
/** #1247 S1 写前引用守卫：这一列的值必须指向同一台另一份数据集里的一行，并可要求那行满足若干等值条件（比如规格已签认） */
/**
 * #1247 S1 写前引用守卫。group：同一组里的几个引用列必须落到**同一行**（比如「规格」与「发送许可」都指同一份规格那一行），
 * 不给就各自独立核。这是「用别的规格的发送许可也能过」那个口子的堵法。
 */
export type ColumnRef = { dataset: string; column: string; require?: Record<string, string>; group?: string };
/** #1248 S1 跨行谱系：「这一列是本数据集里的原件、派生还是同源副本」 */
export type LineageKind = 'original' | 'derived' | 'copy';
/**
 * #1248 S1：谱系按列声明（和 #1247 的 ref 同一形态，不加表、零迁移）。一个数据集里每个角色最多一列：
 * kind 列的值取自 LineageKind；origin 列指向本数据集里原件那一行的主键值；sha256 列是内容摘要（副本要与原件一致）。
 */
export type LineageRole = 'kind' | 'origin' | 'sha256';
export type ColumnDef = { name: string; type: BenchColumnType; label: string; required: boolean; values?: Record<string, string>; auto?: true; system?: true; format?: ColumnFormat; scale?: number; detail_only?: true; ref?: ColumnRef; lineage?: LineageRole };

/**
 * 来源列（公共区：领域之间的产出物）。只在建数据集时由服务端带 provenance 开关加上，普通的定义建不出来（列名必须小写字母开头）；
 * 写入方给了就拒，只由服务端在追加时填。读的时候和普通列一样能选、能筛、能排序。
 *   _area 写入方领域 · _task 任务 · _batch 批次 · _grant 任务写授权号 · _upstream 用到的上游产出物（JSON 数组的文本）· _supersedes 这一行更正的是哪一行（那一行的 _row）
 * _row 不是存的列：是行号（库里的 rid），只读；更正、引用上游都按它指认一行。
 */
export const SYSTEM_COLUMNS: readonly ColumnDef[] = [
  { name: '_area', type: 'text', label: '写入方领域', required: true, system: true },
  { name: '_task', type: 'text', label: '任务', required: true, system: true },
  { name: '_batch', type: 'text', label: '批次', required: true, system: true },
  { name: '_grant', type: 'text', label: '写授权', required: true, system: true },
  { name: '_upstream', type: 'text', label: '上游', required: false, system: true },
  { name: '_supersedes', type: 'integer', label: '更正的行', required: false, system: true },
];
export const ROW_COLUMN: ColumnDef = { name: '_row', type: 'integer', label: '行号', required: true, system: true };
/** 带来源列的数据集（公共区的）：只能经公共区的写入口追加 */
export const hasProvenance = (ds: Pick<DatasetDef, 'columns'>): boolean => ds.columns.some((c) => c.system === true);
export type DatasetDef = {
  name: string; title: string; version: number; columns: ColumnDef[]; key: string[];
  /** #1287：数据集说明（用途/来源/口径/维护方）。旧行没有时为空串——这是新增列的默认值，不改存量。 */
  description: string;
  row_count: number; data_bytes: number; created_at: number; updated_at: number; updated_by: string;
  /** 系统数据集（#1118 第 2 项）：服务端由别的表现算出来的只读数据集，名字以 _ 开头；source 是它的取数子查询（列名照 c_<列>、行号 rid）。写入口、表单都不收 */
  source?: string;
};
/** 系统数据集的名字：下划线开头，台的作者建不出这种名字，所以撞不上自己的数据集 */
export const SYSTEM_DATASET_RE = /^_[a-z][a-z0-9_]{0,46}$/;
/** 本台的报告清单（#1118 第 2 项） */
export const REPORT_LIST_DATASET = '_reports';
/** 报告清单的表格操作缺报告读权限时 BenchError 带的细目：路由据此回 403（不当成写法错误） */
export const REPORT_READ_REQUIRED = 'report_read_required';
/** labeled：这一列有人起过说明名（数据集列定义的 label、聚合的 label）；没有时 label 退回列名。只在服务端内部用，不进应答 */
/**
 * #1285 行内编辑：声明了 editable 的表格块，取数应答的列上多带四个可选项，页面据此按主键定位这一格、在本地先拦必填与取值。
 * 只在那一种块上出现；服务端 updateCell 仍逐项再判。labeled 是内部用的，应答里由 publicColumn 去掉。
 */
export type OutColumn = { name: string; type: BenchColumnType; label: string; role: 'dimension' | 'measure'; labeled?: boolean; format?: ColumnFormat; scale?: number; detail_only?: true; key?: true; auto?: true; required?: true; values?: Record<string, string> };
/** #1095 原样选出、按它分组的列带上列定义里的格式和「只在行详情」 */
const carry = (c: ColumnDef): Pick<OutColumn, 'format' | 'scale' | 'detail_only'> => ({ ...(c.format ? { format: c.format } : {}), ...(c.scale !== undefined ? { scale: c.scale } : {}), ...(c.detail_only ? { detail_only: true as const } : {}) });
/** 应答里的列：去掉内部用的 labeled */
export const publicColumn = ({ labeled: _l, ...c }: OutColumn): OutColumn => c;
export type QueryPlan = { dataset: string; columns: OutColumn[]; params: string[]; sql: string; args: unknown[]; limit: number };

export class BenchError extends Error {
  /**
   * internal：库或运行环境报了意料之外的错。说明文字是固定的一句，原始的错只放在 cause 里，不对外。
   * timeout：超过时限被中止。busy：排队的读写太多，这一次没有受理。
   */
  code: 'invalid' | 'forbidden' | 'not_found' | 'conflict' | 'limit' | 'unsupported' | 'internal' | 'timeout' | 'busy';
  http: number;
  details: string[];
  constructor(code: BenchError['code'], message: string, details: string[] = [], cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.http = code === 'forbidden' ? 403 : code === 'not_found' ? 404 : code === 'conflict' ? 409 : code === 'limit' ? 413 : code === 'internal' ? 500 : code === 'timeout' ? 504 : code === 'busy' ? 503 : 400;
    this.details = details;
  }
}
const invalid = (m: string): never => { throw new BenchError('invalid', m); };

/** 数据集的表名、列名在库里的写法：加固定前缀，避开保留字；名字先过 NAME_RE */
export const physTable = (dataset: string) => `ds_${dataset}`;
export const physCol = (col: string) => (col === '_row' ? 'rid' : `c_${col}`);
const quoted = (alias: string) => `"${alias}"`; // 别名过了 NAME_RE，不含引号

const realDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const t = new Date(Date.UTC(2000, Number(m[2]) - 1, Number(m[3])));
  t.setUTCFullYear(Number(m[1]));
  return t.getUTCMonth() === Number(m[2]) - 1 && t.getUTCDate() === Number(m[3]);
};
const DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/;

/**
 * 把一个值按列类型核对并转成入库的形态；不合格返回说明文字（{ error }）。
 * null / undefined 一律算空。lenient=true 时接受文本形态的数字和布尔（筛选栏传来的参数都是文本）。
 */
export function coerceValue(type: BenchColumnType, v: unknown, lenient = false): { value: string | number | null } | { error: string } {
  if (v === null || v === undefined) return { value: null };
  if (type === 'text') {
    if (typeof v !== 'string') return { error: '须为文本' };
    if (v.length > BENCH_LIMITS.textChars) return { error: `文本超过 ${BENCH_LIMITS.textChars} 个字符` };
    return { value: v };
  }
  if (type === 'image') {
    if (typeof v !== 'string' || !imageRefOk(v)) return { error: '图片须为 http(s) 链接或图库内的相对路径（不以 / 开头、不含 ..），最长 ' + IMAGE_REF_CHARS + ' 个字符' };
    return { value: v };
  }
  if (type === 'integer') {
    if (lenient && typeof v === 'string' && /^-?\d{1,15}$/.test(v.trim())) v = Number(v.trim());
    if (typeof v !== 'number' || !Number.isSafeInteger(v)) return { error: '须为整数' };
    return { value: v };
  }
  if (type === 'decimal') {
    if (lenient && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) v = Number(v.trim());
    if (typeof v !== 'number' || !Number.isFinite(v)) return { error: '须为数字' };
    return { value: v };
  }
  if (type === 'boolean') {
    if (lenient && typeof v === 'string') v = v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : v;
    if (typeof v !== 'boolean') return { error: '须为 true 或 false' };
    return { value: v ? 1 : 0 };
  }
  if (typeof v !== 'string') return { error: type === 'date' ? '日期须为 YYYY-MM-DD 的文本' : '时间须为带时区的 ISO 文本' };
  if (type === 'date') return realDate(v) ? { value: v } : { error: '日期须为 YYYY-MM-DD，且是日历上存在的一天' };
  const m = DATETIME_RE.exec(v);
  if (!m || !realDate(m[1])) return { error: '时间须为带时区的 ISO 写法，如 2026-01-31T08:00:00+08:00' };
  const t = Date.parse(v);
  return Number.isNaN(t) ? { error: '时间无法解析' } : { value: new Date(t).toISOString() };
}

/** 库里取出来的值转回给调用方的形态（布尔从 0/1 转回） */
export function decodeValue(type: BenchColumnType, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (type === 'boolean') return Number(v) !== 0;
  if (type === 'integer' || type === 'decimal') return Number(v);
  return String(v);
}

// 用 Map 查，不用对象下标：对象下标会把 constructor、toString 这些原型上的名字也当成「有」
const OPS = new Map<string, string>([
  ['=', 'eq'], ['eq', 'eq'], ['!=', 'ne'], ['ne', 'ne'], ['>', 'gt'], ['gt', 'gt'], ['>=', 'gte'], ['gte', 'gte'], ['<', 'lt'], ['lt', 'lt'], ['<=', 'lte'], ['lte', 'lte'],
  ['in', 'in'], ['is_null', 'is_null'], ['not_null', 'not_null'], ['is_blank', 'is_blank'], ['contains', 'contains'], ['prefix', 'prefix'],
]);
/** #1401：is_blank 认的空白，和 JavaScript 的 trim() 同一套（含全角空格 U+3000、不换行空格 U+00A0） */
const BLANK_CHARS = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
/** 别的地方用来表示「没填」的写法：空串、只有空白、null、none、nan、n/a、横线 */
const blankWord = (v: unknown): boolean => typeof v === 'string' && v.length <= 40 && /^(null|none|nan|undefined|n\/a|-*)$/i.test(v.trim());
const unknownOp = (at: string, op: unknown): string => `${at}：不认识的比较符 ${String(op).slice(0, 40)}。能用的：${[...OPS.keys()].filter((k) => !CMP.has(k)).join('、')}`;
const CMP = new Map<string, string>([['eq', '='], ['ne', '<>'], ['gt', '>'], ['gte', '>='], ['lt', '<'], ['lte', '<=']]);
const FNS = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'];
/** 没给「包含」的写法时占位用：这样的语句只用来核对，拿去执行会被库拒绝，不会悄悄算出别的结果 */
const CONTAINS_UNSET = (col: string) => `bench_contains_unset(${col}, ?)`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[], where: string) => {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length) invalid(`${where} 有不认识的键：${extra.join('、')}。能用的键：${allowed.join('、')}`);
};

/**
 * 核对一份查询描述并翻成语句。
 * params：筛选栏当前的值（$名字 引用它）；某个参数没给或为空，这条筛选就不生效（相当于「全部」）。
 * 不给 params（保存视图描述时核对用）：所有 $ 引用都当作没给，只收集引用了哪些名字。
 * contains：「包含」在所用的库上怎么写（db.ts 的 benchSqlKit）；要执行语句就必须给，只核对可以不给。
 * guard：把整段筛选条件包一层（扫描守卫，同样出自 benchSqlKit）；参数是条件（没有筛选时是 null），返回包好的条件。
 */
/** tellNames：数据集名、列名写错时，细目里列出能用的。只给直接查数据集的人用——台上有哪些数据集、有哪些列，他本来就读得到；看视图的人不一定读得到，不给 */
export type PlanOpts = { params?: Record<string, unknown>; contains?: (col: string) => string; guard?: (cond: string | null) => string | null; tellNames?: boolean };
/** 数据集名写错时给的细目 */
export const datasetsHere = (names: string[]): string => (names.length ? `这个台有：${names.join('、')}` : '这个台还没有数据集');
type Bucket = { col: ColumnDef; as: string; order: string; bounds: number[]; labels: string[]; label: string };
const fmtBound = (n: number) => String(n);
/** 分段的写法核对（#1118 第 1 项）：只用于整数列、小数列；边界 1～20 个、严格递增的有限数；labels 不写就按边界生成（<a、a–b、≥z） */
function bucketOf(g: Record<string, unknown>, at: string, colOf: (name: unknown, where: string) => ColumnDef): Bucket {
  onlyKeys(g, ['col', 'as', 'bucket', 'labels', 'label'], at);
  const col = colOf(g.col, at);
  if (col.type !== 'integer' && col.type !== 'decimal') invalid(`${at}：分段只用于整数列和小数列，${col.name} 是 ${col.type}`);
  if (typeof g.as !== 'string' || !NAME_RE.test(g.as) || g.as.length > 50) invalid(`${at}：as 须为别名（小写字母开头，字母、数字、下划线，50 个字符以内）`);
  // 分段的说法列 <as>、序号列 <as>_order 都按别名进 GROUP BY；SQLite（PostgreSQL 同样）在 GROUP BY 里先认表的列，台库物理列叫 c_<列名> 和 rid，
  // 别名撞上就会静默按原始列分组、数字错（#1195 评审 R1）。两个名字都要核：as 是单字母 c 时序号列是 c_order，正是数据列 order 的物理列（#1195 增量复评 R1）
  const orderName = `${g.as as string}_order`;
  const clash = (n: string) => n === 'rid' || n.startsWith('c_');
  if (clash(g.as as string) || clash(orderName)) invalid(`${at}：as 不能是 rid、不能以 c_ 开头，它派生的序号列 ${orderName} 也不能以 c_ 开头（都会和台库内部列名冲突），换一个别名`);
  const b = g.bucket;
  if (!Array.isArray(b) || b.length < 1 || b.length > 20 || !b.every((x) => typeof x === 'number' && Number.isFinite(x))) invalid(`${at}：bucket 须为 1～20 个数字边界`);
  const bounds = b as number[];
  for (let k = 1; k < bounds.length; k++) if (!(bounds[k] > bounds[k - 1])) invalid(`${at}：bucket 的边界须严格递增`);
  let labels: string[];
  if (g.labels === undefined) labels = [`<${fmtBound(bounds[0])}`, ...bounds.slice(1).map((v, k) => `${fmtBound(bounds[k])}–${fmtBound(v)}`), `≥${fmtBound(bounds[bounds.length - 1])}`];
  else {
    if (!Array.isArray(g.labels) || g.labels.length !== bounds.length + 1 || !g.labels.every((x) => typeof x === 'string' && x.length >= 1 && x.length <= 64)) invalid(`${at}：labels 须为 ${bounds.length + 1} 个（边界数加 1）1～64 个字符的文本`);
    labels = g.labels as string[];
  }
  if (g.label !== undefined && (typeof g.label !== 'string' || g.label.length > 64)) invalid(`${at}：label 须为 64 个字符以内的文本`);
  return { col, as: g.as as string, order: orderName, bounds, labels, label: (g.label as string) ?? '' };
}

export function planQuery(spec: unknown, datasets: Map<string, DatasetDef>, opts: PlanOpts = {}): QueryPlan {
  if (!isObj(spec)) invalid('查询描述须为对象');
  const q = spec as Record<string, unknown>;
  onlyKeys(q, ['dataset', 'select', 'filter', 'group', 'measures', 'sort', 'limit', 'offset', 'current_only'], '查询描述');
  if (typeof q.dataset !== 'string' || !(NAME_RE.test(q.dataset) || (SYSTEM_DATASET_RE.test(q.dataset) && datasets.get(q.dataset)?.source !== undefined))) invalid(q.dataset === undefined ? '查询描述里缺 dataset：写要查的数据集名' : 'dataset 须为数据集名');
  const ds = datasets.get(q.dataset as string);
  if (!ds) throw new BenchError('not_found', `没有数据集 ${String(q.dataset)}`, opts.tellNames ? [datasetsHere([...datasets.values()].filter((d) => d.source === undefined).map((d) => d.name))] : []);
  const prov = hasProvenance(ds);
  // 带来源列的数据集：来源列和行号也能读（选、筛、排序、分组）
  const readable = prov ? [...ds.columns, ROW_COLUMN] : ds.columns;
  const colName = (name: unknown): boolean => typeof name === 'string' && (NAME_RE.test(name) || (prov && readable.some((x) => x.system && x.name === name)));
  const colOf = (name: unknown, where: string): ColumnDef => {
    if (!colName(name)) invalid(`${where}：列名写法不对`);
    const c = readable.find((x) => x.name === name);
    if (!c) throw new BenchError('invalid', `${where}：数据集 ${ds.name} 没有列 ${String(name)}`, opts.tellNames ? [`${ds.name} 的列（列名:类型）：${readable.map((x) => `${x.name}:${x.type}`).join('、')}`] : []);
    return c as ColumnDef;
  };
  const strList = (v: unknown, where: string, max: number): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > max) invalid(`${where} 须为数组（最多 ${max} 项）`);
    return v as string[];
  };

  // 筛选。条件的写法在 filter 和度量的 where（#1118 第 1 项）里共用这一份：compileConds 把一组条件编成 SQL 片段和参数
  const where: string[] = [], args: unknown[] = [], paramNames: string[] = [];
  const compileConds = (list: unknown, label: string, outSql: string[], outArgs: unknown[]): void => {
  const filters = list === undefined ? [] : list;
  if (!Array.isArray(filters) || filters.length > BENCH_LIMITS.filters) invalid(`${label} 须为数组（最多 ${BENCH_LIMITS.filters} 条）`);
  (filters as unknown[]).forEach((f, i) => {
    const at = `${label} 第 ${i + 1} 条`;
    const where = outSql, args = outArgs;
    if (!isObj(f)) invalid(`${at} 须为对象`);
    const fo = f as Record<string, unknown>;
    onlyKeys(fo, ['col', 'op', 'value', 'values'], at);
    const c = colOf(fo.col, at), col = physCol(c.name);
    const op = typeof fo.op === 'string' ? OPS.get(fo.op) : undefined;
    if (!op) return invalid(unknownOp(at, fo.op));
    if (op === 'is_null' || op === 'not_null') { where.push(`${col} IS ${op === 'is_null' ? '' : 'NOT '}NULL`); return; }
    // #1401「没填」：NULL，或文本列里只有空白。别的类型写不进空串，等同 is_null。trim 带第二个参数的写法 SQLite、PostgreSQL 都认
    if (op === 'is_blank') {
      if (c.type !== 'text') { where.push(`${col} IS NULL`); return; }
      where.push(`(${col} IS NULL OR trim(${col}, ?) = '')`); args.push(BLANK_CHARS); return;
    }
    // 别的类型写不进空串，「不等于空串」就只有「填了的」一个意思，和文本列上的结果也一样（那里 NULL 同样不算）。
    // 「等于空串」不认：文本列上它不含 NULL，用在别的列上一行也没有，来问的人多半是想查没填的
    if (op === 'ne' && fo.value === '' && c.type !== 'text') { where.push(`${col} IS NOT NULL`); return; }
    if (c.type === 'image') invalid(`${at}：图片列只能判空（is_null、not_null、is_blank），不能按值筛选`);
    // 取值：字面值，或 $名字 引用筛选栏
    let raw: unknown = op === 'in' && fo.values !== undefined ? fo.values : fo.value, fromParam = false;
    if (typeof raw === 'string' && raw.startsWith('$')) {
      const name = raw.slice(1);
      if (!NAME_RE.test(name)) invalid(`${at}：参数名写法不对`);
      if (!paramNames.includes(name)) paramNames.push(name);
      raw = opts.params && Object.hasOwn(opts.params, name) ? opts.params[name] : undefined; // 只认参数自己带的键
      fromParam = true;
      if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) return; // 没给：这条筛选不生效
    } else if (raw === undefined) invalid(`${at}：缺 value`);
    const one = (v: unknown): string | number => {
      const r = coerceValue(c.type, v, fromParam);
      // 数字、日期这些列写不进空串：拿空串或「null」这类字来查没填的，直接说该用哪个比较符，不让人一列一列地试。
      // 数字、true / false 写成了带引号的，也直说。值本身不写进报错：报错会进调用记录，那里不存参数
      if ('error' in r) return invalid(`${at}（列 ${c.name}）：${r.error}${blankWord(v) ? '。查没填的用 is_blank，查填了的用 not_null，都不写 value' : 'value' in coerceValue(c.type, v, true) ? '，不加引号' : ''}`);
      if (r.value === null) return invalid(`${at}：值不能为空（判空用 is_null）`);
      return r.value;
    };
    if (op === 'in') {
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.length || list.length > BENCH_LIMITS.inValues) invalid(`${at}：in 的取值须为 1～${BENCH_LIMITS.inValues} 个`);
      where.push(`${col} IN (${list.map(() => '?').join(', ')})`);
      args.push(...list.map(one));
    } else if (op === 'contains' || op === 'prefix') {
      if (!['text', 'date', 'datetime'].includes(c.type) || (op === 'contains' && c.type !== 'text')) invalid(`${at}：${op} 只用于文本列${op === 'prefix' ? '、日期列和时间列' : ''}，${c.name} 是 ${c.type}。${c.type === 'date' || c.type === 'datetime' ? '按年月取用 prefix（如 2026-12），按范围取用 >=、<' : '换成 =、>、< 或 in'}`);
      if (typeof raw !== 'string' || !raw || raw.length > 200) invalid(`${at}：取值须为 1～200 个字符的文本`);
      if (op === 'contains') { where.push((opts.contains ?? CONTAINS_UNSET)(col)); args.push(raw); }
      else { where.push(`substr(${col}, 1, ?) = ?`); args.push((raw as string).length, raw); }
    } else {
      const cmp = CMP.get(op);
      if (!cmp) return invalid(unknownOp(at, fo.op));
      where.push(`${col} ${cmp} ?`);
      args.push(one(raw));
    }
  });
  };
  compileConds(q.filter, 'filter', where, args);

  // 输出列：有分组或聚合就是聚合查询，否则是明细
  // group 的一项：列名，或分段 { col, as, bucket: [边界…], labels? }（#1118 第 1 项：按边界切段，自动带排序序号 <as>_order）
  const groupRaw = q.group === undefined ? [] : q.group;
  if (!Array.isArray(groupRaw) || groupRaw.length > BENCH_LIMITS.columns) invalid(`group 须为数组（最多 ${BENCH_LIMITS.columns} 项）`);
  const buckets: Bucket[] = [];
  const group = (groupRaw as unknown[]).flatMap((g, i) => {
    if (!isObj(g)) return [colOf(g, 'group')];
    const at = `group 第 ${i + 1} 项`;
    const b = bucketOf(g as Record<string, unknown>, at, colOf);
    buckets.push(b);
    return [];
  });
  if (new Set(group.map((g) => g.name)).size !== group.length) invalid('group 里有重复的列');
  for (const g of group) if (g.type === 'image') invalid(`group：图片列 ${g.name} 不能拿来分组`);
  const selArgs: unknown[] = []; // SELECT 里的占位参数（分段边界、度量条件），排在 WHERE 的参数前面
  const groupKeys: string[] = group.map((g) => physCol(g.name));
  const measuresRaw = q.measures === undefined ? [] : q.measures;
  if (!Array.isArray(measuresRaw) || measuresRaw.length > BENCH_LIMITS.measures) invalid(`measures 须为数组（最多 ${BENCH_LIMITS.measures} 项）`);
  const measures = measuresRaw as unknown[];
  const columns: OutColumn[] = [], selects: string[] = [];
  const aggregate = group.length > 0 || buckets.length > 0 || measures.length > 0;
  if (aggregate) {
    if (q.select !== undefined) invalid('有 group 或 measures 时不能再写 select');
    for (const g of group) { columns.push({ name: g.name, type: g.type, label: g.label || g.name, role: 'dimension', labeled: !!g.label, ...carry(g) }); selects.push(`${physCol(g.name)} AS ${quoted(g.name)}`); }
    for (const b of buckets) {
      for (const n of [b.as, b.order]) if (columns.some((c) => c.name === n)) invalid(`group：分段的输出列 ${n} 和别的输出列重名`);
      const col = physCol(b.col.name);
      // 序号：空值是 NULL（排最后）；小于第 1 个边界是 0，依次往上，大于等于最后一个边界是边界个数
      const idx = `CASE WHEN ${col} IS NULL THEN NULL ${b.bounds.map(() => `WHEN ${col} < ? THEN ?`).join(' ')} ELSE ? END`;
      const lbl = `CASE WHEN ${col} IS NULL THEN NULL ${b.bounds.map(() => `WHEN ${col} < ? THEN ?`).join(' ')} ELSE ? END`;
      selects.push(`${lbl} AS ${quoted(b.as)}`, `${idx} AS ${quoted(b.order)}`);
      b.bounds.forEach((v, k) => selArgs.push(v, b.labels[k])); selArgs.push(b.labels[b.bounds.length]);
      b.bounds.forEach((v, k) => selArgs.push(v, k)); selArgs.push(b.bounds.length);
      columns.push({ name: b.as, type: 'text', label: b.label || b.as, role: 'dimension', labeled: !!b.label }, { name: b.order, type: 'integer', label: `${b.label || b.as}（序号）`, role: 'dimension', labeled: false });
      groupKeys.push(quoted(b.as), quoted(b.order)); // 说法和序号都进 GROUP BY（两者都由同一列算出；PostgreSQL 要求输出列都在分组里）
    }
    measures.forEach((m, i) => {
      const at = `measures 第 ${i + 1} 项`;
      if (!isObj(m)) invalid(`${at} 须为对象`);
      const mo = m as Record<string, unknown>;
      onlyKeys(mo, ['as', 'fn', 'col', 'label', 'where', 'format'], at);
      // 条件度量（#1118 第 1 项）：where 和 filter 同一套写法，只对满足条件的行算；引用的参数没给时这一条不生效
      const condSql: string[] = [], condArgs: unknown[] = [];
      if (mo.where !== undefined) compileConds(mo.where, `${at} 的 where`, condSql, condArgs);
      const when = condSql.length ? condSql.join(' AND ') : null;
      const on = (x: string) => when ? `CASE WHEN ${when} THEN ${x} END` : x;
      // #1118 第 1 项 1b：度量可以自己给显示格式（比如小数位 { decimals: 1 }），盖过从原列沿用的；写法同列定义的 format
      let ownFormat: ColumnFormat | undefined;
      if (mo.format !== undefined) { const f = columnNumberSpec(mo.format); if (!f.ok) invalid(`${at}：${f.error}`); ownFormat = mo.format as ColumnFormat; }
      if (typeof mo.as !== 'string' || !NAME_RE.test(mo.as)) invalid(`${at}：as 须为别名（小写字母开头，字母、数字、下划线）`);
      if (columns.some((c) => c.name === mo.as)) invalid(`${at}：别名 ${String(mo.as)} 和别的输出列重名`);
      if (typeof mo.fn !== 'string' || !FNS.includes(mo.fn)) invalid(`${at}：fn 须为 ${FNS.join(' / ')}`);
      if (mo.label !== undefined && (typeof mo.label !== 'string' || mo.label.length > 64)) invalid(`${at}：label 须为 64 个字符以内的文本`);
      const fn = mo.fn as string, label = (mo.label as string) || (mo.as as string), labeled = !!mo.label;
      if (fn === 'count' && mo.col === undefined) { selects.push(`COUNT(${when ? on('1') : '*'}) AS ${quoted(mo.as as string)}`); selArgs.push(...condArgs); columns.push({ name: mo.as as string, type: 'integer', label, role: 'measure', labeled, ...(ownFormat ? { format: ownFormat } : {}) }); return; }
      const c = colOf(mo.col, at), col = physCol(c.name);
      if ((fn === 'sum' || fn === 'avg') && c.type !== 'integer' && c.type !== 'decimal') invalid(`${at}：${fn} 只用于整数列和小数列`);
      if ((fn === 'min' || fn === 'max') && c.type === 'boolean') invalid(`${at}：${fn} 不用于布尔列`);
      if (c.type === 'image' && fn !== 'count' && fn !== 'count_distinct') invalid(`${at}：图片列只能计数（count、count_distinct）`);
      const expr = fn === 'count' ? `COUNT(${on(col)})` : fn === 'count_distinct' ? `COUNT(DISTINCT ${on(col)})` : `${fn.toUpperCase()}(${on(col)})`;
      selArgs.push(...condArgs);
      const type: BenchColumnType = fn === 'count' || fn === 'count_distinct' ? 'integer' : fn === 'avg' ? 'decimal' : c.type;
      selects.push(`${expr} AS ${quoted(mo.as as string)}`);
      // #1095 合计、平均、最小、最大和原列同一个量纲：沿用原列的格式；计数不沿用
      const inheritsFormat = fn === 'sum' || fn === 'avg' || fn === 'min' || fn === 'max';
      columns.push({ name: mo.as as string, type, label, role: 'measure', labeled,
        ...(ownFormat ? { format: ownFormat } : inheritsFormat && c.format ? { format: c.format } : {}),
        ...(inheritsFormat && c.scale !== undefined ? { scale: c.scale } : {}) });
    });
  } else {
    const picked = q.select === undefined ? readable : strList(q.select, 'select', BENCH_LIMITS.columns).map((s) => colOf(s, 'select'));
    if (!picked.length) invalid('select 不能为空');
    if (new Set(picked.map((c) => c.name)).size !== picked.length) invalid('select 里有重复的列');
    for (const c of picked) {
      columns.push({ name: c.name, type: c.type, label: c.label || c.name, role: (c.type === 'integer' || c.type === 'decimal') && !ds.key.includes(c.name) ? 'measure' : 'dimension', labeled: !!c.label, ...carry(c) });
      selects.push(`${physCol(c.name)} AS ${quoted(c.name)}`);
    }
  }

  // 排序：聚合查询只能按输出列排；明细可以按数据集的任何列排。末尾补一个确定的次序
  const order: string[] = [];
  const sort = q.sort === undefined ? [] : q.sort;
  if (!Array.isArray(sort) || sort.length > 8) invalid('sort 须为数组（最多 8 项）');
  (sort as unknown[]).forEach((s, i) => {
    const at = `sort 第 ${i + 1} 项`;
    if (!isObj(s)) invalid(`${at} 须为对象`);
    const so = s as Record<string, unknown>;
    onlyKeys(so, ['col', 'dir'], at);
    const dir = so.dir === undefined || so.dir === 'asc' ? 'ASC' : so.dir === 'desc' ? 'DESC' : invalid(`${at}：dir 须为 asc 或 desc`);
    if (!colName(so.col)) invalid(`${at}：列名写法不对`);
    if (aggregate) {
      if (!columns.some((c) => c.name === so.col)) invalid(`${at}：聚合查询只能按输出列排序，没有 ${String(so.col)}`);
      const bk = buckets.find((b) => b.as === so.col); // 按分段的说法排，实际按它的序号排
      order.push(`${quoted(bk ? bk.order : so.col as string)} ${dir} NULLS LAST`);
    } else {
      const c = colOf(so.col, at);
      if (c.type === 'image') invalid(`${at}：图片列 ${c.name} 不能拿来排序`);
      order.push(`${physCol(c.name)} ${dir} NULLS LAST`);
    }
  });
  if (aggregate) { for (const g of group) order.push(`${quoted(g.name)} ASC NULLS LAST`); for (const b of buckets) order.push(`${quoted(b.order)} ASC NULLS LAST`); }
  else order.push('rid ASC');

  const int = (v: unknown, def: number, min: number, max: number, name: string): number => {
    if (v === undefined) return def;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) invalid(`${name} 须为 ${min}～${max} 的整数`);
    return v as number;
  };
  const limit = int(q.limit, BENCH_LIMITS.queryDefault, 1, BENCH_LIMITS.queryLimit, 'limit');
  const offset = int(q.offset, 0, 0, BENCH_LIMITS.rows, 'offset');
  // 只取每条更正链上最新的那行：本行没有被别的行更正过（不改旧行，读的时候排除）
  if (q.current_only !== undefined && typeof q.current_only !== 'boolean') invalid('current_only 须为 true 或 false');
  if (q.current_only === true) {
    if (!prov) invalid(`current_only 只用于带来源列的数据集（公共区的），${ds.name} 不是`);
    const sup = physCol('_supersedes');
    where.push(`rid NOT IN (SELECT ${sup} FROM ${physTable(ds.name)} WHERE ${sup} IS NOT NULL)`);
  }
  const cond = where.length ? where.join(' AND ') : null, guarded = opts.guard ? opts.guard(cond) : cond;
  const sql = `SELECT ${selects.join(', ')} FROM ${ds.source !== undefined ? `(${ds.source}) AS ${physTable(ds.name)}` : physTable(ds.name)}`
    + (guarded ? ` WHERE ${guarded}` : '')
    + (groupKeys.length ? ` GROUP BY ${groupKeys.join(', ')}` : '')
    + (order.length ? ` ORDER BY ${order.join(', ')}` : '')
    + ` LIMIT ? OFFSET ?`;
  return { dataset: ds.name, columns, params: paramNames, sql, args: [...selArgs, ...args, limit + 1, offset], limit };
}
