/** 数据集退役与恢复页（/bench-datasets/<台>，#1015 首版）的纯函数：应答整形、阻断的说法、占用、确认前的检查、凭据剩余时间、没成的说法。
 *  不碰网络、不碰 DOM，单测见 scripts/dataset-lifecycle-page-unit.mjs。谁能做、能不能做都由服务端说：页面只照应答显示。 */
import { crossOriginError } from './admin-token.ts';

export type LifecycleAction = 'retire' | 'restore';
export type ActiveDataset = { name: string; title: string; description: string; version: number; rows: number | null; updatedAt: number | null; updatedBy: string };
/** 占了几个位置、谁在用。users 里没有的数据集就是没有视图、也没有别的表在用；before 是这些表以前在视图里的最后一次，老版本服务端没有这一段是 null */
export type DatasetUsage = { limit: number; used: number; retired: number; users: Map<string, { views: string[]; datasets: string[] }>; before: UsedBefore | null };
/** last：最后用它的那一版视图、在哪几个视图里、从哪一版起不用了（后来退回了更早的一版就没有 next）；from：更早的版本已经清掉，从什么时候起有记录 */
export type UsedBefore = { from: number | null; last: Map<string, { version: number; at: number; views: string[]; next: { version: number; at: number } | null }> };
/** 谁直接查过（不经视图），最近的在前。since 是从什么时候记起的：没有记录的表，只能说从那时起没被查过 */
export type DatasetReads = { since: number | null; by: Map<string, { reader: string; at: number; hits: number }[]> };
/** at、by、reason 是最近一次退役的回执：什么时候、谁、为什么。没有回执的回 null 和空串 */
export type RetiredDataset = { name: string; title: string; row_count: number; data_bytes: number; revision: number; at: number | null; by: string; reason: string };
/** 删掉的、还能找回的。title 是空的：删的时候还没记名称和说明 */
export type DroppedDataset = { name: string; title: string; rows: number; snapshotId: number; by: string; at: number };
export type Blocker = { kind: string; reason?: string; view?: string; block?: number; dimension?: string; dataset?: string };
export type Precheck = { dataset: string; title: string; rows: number; bytes: number; state: string; blockers: Blocker[]; ticket: string | null; ticket_ref: string | null; expires_at: number | null };
export type OperationReceipt = {
  bench: string;
  operation_id: string;
  dataset: string;
  action: LifecycleAction;
  actor: string;
  reason: string;
  at: number;
  state: 'active' | 'retired';
  revision: number;
  current_generation: boolean;
};

/** 服务端操作号格式（8～64 位字母、数字、下划线或连字符，与 bench-views.ts LIFECYCLE_OP_ID_RE 一致） */
export const OPERATION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** GET /datasets：在用的数据集。应答不像样回 null（当读取出错，不显示成「没有数据集」） */
export function asActive(body: unknown): ActiveDataset[] | null {
  const list = obj(body)?.datasets;
  if (!Array.isArray(list)) return null;
  const out: ActiveDataset[] = [];
  for (const d of list) {
    const o = obj(d);
    if (!o || !str(o.name)) return null;
    out.push({ name: str(o.name), title: str(o.title), description: str(o.description).trim(), version: num(o.version) ?? 0, rows: num(o.row_count), updatedAt: num(o.updated_at), updatedBy: str(o.updated_by) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /retired-datasets 的 usage。老版本服务端没有这一段，或读不全，都回 null：页面不出位置和「谁在用」，不瞎猜成「没人用」 */
export function asUsage(body: unknown): DatasetUsage | null {
  const o = obj(obj(body)?.usage), by = obj(o?.by);
  const limit = num(o?.limit), used = num(o?.used), retired = num(o?.retired);
  if (!by || limit === null || used === null || retired === null) return null;
  const list = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : null);
  const users: DatasetUsage['users'] = new Map();
  for (const [name, u] of Object.entries(by)) {
    const views = list(obj(u)?.views), datasets = list(obj(u)?.datasets);
    if (!views || !datasets) return null;
    users.set(name, { views, datasets });
  }
  return { limit, used, retired, users, before: asBefore(obj(o?.before)) };
}
/** usage 的 before：读不全就当没有这一段，页面不说「没进过视图」 */
function asBefore(o: Record<string, unknown> | null): UsedBefore | null {
  const last = obj(o?.last), out: UsedBefore['last'] = new Map();
  if (!o || !last || (o.from !== null && num(o.from) === null)) return null;
  const point = (v: unknown) => { const version = num(obj(v)?.version), at = num(obj(v)?.at); return version === null || at === null ? null : { version, at }; };
  for (const [name, u] of Object.entries(last)) {
    const at = point(u), views = obj(u)?.views;
    if (!at || !Array.isArray(views)) return null;
    out.set(name, { ...at, views: views.map(str).filter(Boolean), next: point(obj(u)?.next) });
  }
  return { from: num(o.from), last: out };
}
/** 占位怎么说：满了说清建不了新的、怎么腾；没满只报数 */
export function slotsText(u: DatasetUsage, canDrop: boolean): { full: boolean; text: string } {
  const split = u.retired ? `（在用 ${u.used - u.retired}、已退役 ${u.retired}）` : '';
  if (u.used < u.limit) return { full: false, text: `占了 ${u.used} 个位置${split}，最多 ${u.limit} 个` };
  return { full: true, text: `${u.limit} 个位置占满了${split}，建不了新的数据集。${canDrop ? '删掉不用的' : '请有删除权限的人删掉不用的'}才腾得出来${u.retired ? '；已退役的也占位置，要先恢复再删' : ''}。` };
}
/** 谁在用：没有就是空数组 */
export function usersText(u: DatasetUsage, name: string): string[] {
  const at = u.users.get(name);
  return at ? [...at.views.map((v) => `视图「${v}」`), ...at.datasets.map((d) => `数据集 ${d}`)] : [];
}
/** GET …/retired-datasets 的 reads：谁直接查过。没有这一段或读不全，当成还没开始记 */
export function asReads(body: unknown): DatasetReads {
  const o = obj(obj(body)?.reads), out: DatasetReads['by'] = new Map();
  for (const [name, list] of Object.entries(obj(o?.by) ?? {})) {
    if (Array.isArray(list)) out.set(name, list.map(obj).filter((r): r is Record<string, unknown> => !!r && !!str(r.reader) && num(r.last_at) !== null).map((r) => ({ reader: str(r.reader), at: num(r.last_at)!, hits: num(r.hits) ?? 0 })));
  }
  return { since: num(o?.since), by: out };
}
/** 多久之内被直接查过算「还有人用」 */
export const READ_RECENT_DAYS = 7;
const RECENT_MS = READ_RECENT_DAYS * 86_400_000;
/** 夹在中文里的日期：今天写钟点，别的写几月几日；数字挨着中文的那一边空一格 */
export function dayText(at: number, now: number): string {
  const d = new Date(at), two = (n: number) => String(n).padStart(2, '0');
  return d.toDateString() === new Date(now).toDateString() ? `今天 ${two(d.getHours())}:${two(d.getMinutes())} ` : ` ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}
/** 一张表有没有被直接查过：recent 是 7 天内有；text 是一句话；readers 一个一行，最近的在前 */
export function readsText(r: DatasetReads, name: string, now: number): { recent: boolean; text: string; readers: string[] } {
  const list = r.by.get(name) ?? [];
  if (!list.length) return { recent: false, text: r.since === null ? '还没开始记有没有被直接查过' : `${dayText(r.since, now)}起没被直接查过`.trim(), readers: [] };
  return {
    recent: now - list[0].at < RECENT_MS, text: `${dayText(list[0].at, now)}被直接查过`.trim(),
    readers: list.map((x) => `${x.reader.startsWith('mcp:') ? `AI 会话「${x.reader.slice(4)}」` : `${x.reader} `}查过 ${x.hits} 次，最近一次是${dayText(x.at, now)}`.trim()),
  };
}
/** 没有视图也没有别的表在用的，以前视图用过没有：text 放表格里，full 是整句。有人在用、或服务端没说，回 null */
export function beforeText(u: DatasetUsage, name: string, now: number): { text: string; full: string } | null {
  if (!u.before || u.users.has(name)) return null;
  const { from, last } = u.before, b = last.get(name), day = (at: number) => dayText(at, now).trimStart();
  if (!b) return from === null ? { text: '没进过视图', full: '没有哪个视图用过它' } : { text: '最近没进视图', full: `${day(from)}以来没有视图用过它，更早的版本已经清掉，查不到` };
  const views = `视图${b.views.map((v) => `「${v}」`).join('')}`;
  return b.next ? { text: `用到 ${new Date(b.next.at).toLocaleDateString()}`, full: `${views}用过它，${day(b.next.at)}存的第 ${b.next.version} 版起不用了` }
    : { text: '以前用过', full: `${views}用过它（${day(b.at)}存的第 ${b.version} 版），后来退回了更早的一版` };
}
/** 「只看没人用的」凭什么说没人用；记的时间不够长就照实说 */
export function idleNote(r: DatasetReads, now: number): string {
  const short = r.since === null ? '直接查的还没开始记' : now - r.since < RECENT_MS ? `直接查的从${dayText(r.since, now)}才开始记` : '';
  return `没有视图在用，没有别的表指着，${READ_RECENT_DAYS} 天里也没被直接查过。${short ? `${short}，记满 ${READ_RECENT_DAYS} 天之前不作准。` : ''}删之前先问一声最近改它的人。`;
}

/** 两张表的最小宽度：定宽列之和，再给没定宽的那一列（在用的是「说明」，已退役的是「为什么退役」）留 170。
 *  窄屏下表格横向滚动，不把没定宽的那一列挤成 0 宽、逐字竖排（#1287 走查）。在用的表 1366 宽时放得下（竖着的滚动条占去 17 也放得下），操作按钮不用横着找 */
export const DATASET_FLEX_MIN_WIDTH = 170;
export const DATASET_TABLE_MIN_WIDTH = {
  /** 数据集（名称和标识叠在一列）、行数、最近改动、谁在用、操作（退回快照、退役） */
  active: 220 + 70 + 108 + 112 + 180 + DATASET_FLEX_MIN_WIDTH,
  /** 能编辑说明时操作列多「编辑说明」「删除」两个按钮；能删的再多一列勾选 */
  activeDescribe: 36 + 220 + 70 + 108 + 112 + 310 + DATASET_FLEX_MIN_WIDTH,
  /** 数据集（名称和标识叠在一列）、行数、占用、什么时候退的、恢复。125% 缩放（1093 宽）放得下，「恢复」不用横着找 */
  retired: 190 + 76 + 84 + 160 + 80 + DATASET_FLEX_MIN_WIDTH,
} as const;

/** 说明列只显示第一行；还有没显示出来的行时末尾加省略号（全文在悬停里）。没写说明回空串 */
export function descriptionFirstLine(text: string): string {
  const [first = '', ...rest] = text.trim().split(/\r?\n/);
  return rest.some((line) => line.trim()) ? `${first.trim()}…` : first.trim();
}

/** #1287「编辑说明」：服务端说能改才出按钮（GET /retired-datasets 的 can.describe，只认 true） */
export const mayDescribe = (body: unknown): boolean => obj(obj(body)?.can)?.describe === true;
export const DESCRIPTION_MAX = 1000;
export const DESCRIPTION_HINTS = ['用途：', '来源：采集／分析／复制自 <台>/<数据集>', '口径：', '维护方：'] as const;
/** 点一条提示：插在光标处，不在行首就先换行。回插完的全文和新的光标位置 */
export function insertHint(text: string, start: number, end: number, hint: string): { text: string; cursor: number } {
  const head = text.slice(0, start), piece = `${head && !head.endsWith('\n') ? '\n' : ''}${hint}`;
  return { text: head + piece + text.slice(end), cursor: head.length + piece.length };
}
/** 保存前：超长就地拦下（按去掉首尾空白算，和服务端一个量法）。没问题回空串 */
export function descriptionProblem(text: string): string {
  return text.trim().length > DESCRIPTION_MAX ? `说明最多 ${DESCRIPTION_MAX} 个字` : '';
}
/** 保存没成怎么说；版本对不上单列（页面给「刷新」按钮，不覆盖别人的改动） */
export function describeError(status: number, body: unknown): { text: string; stale: boolean } {
  if (status === 409) return { text: str(obj(body)?.message).includes('退役') ? '这个数据集已退役，请刷新' : '数据集定义已经变了，请刷新后再改', stale: true };
  if (status === 0) return { text: '没收到应答，不确定是否存上了；请刷新后核对', stale: true };
  if (status === 403) return { text: crossOriginError(body) ?? '你不能改这个台的数据集说明', stale: false };
  return { text: lifecycleError(status, body), stale: false };
}

/** GET /retired-datasets：已退役的数据集。应答不像样回 null */
export function asRetired(body: unknown): RetiredDataset[] | null {
  const list = obj(body)?.datasets;
  if (!Array.isArray(list)) return null;
  const out: RetiredDataset[] = [];
  for (const d of list) {
    const o = obj(d);
    const rows = num(o?.row_count), bytes = num(o?.data_bytes), rev = num(o?.revision);
    if (!o || !str(o.name) || rows === null || bytes === null || rev === null) return null;
    out.push({ name: str(o.name), title: str(o.title), row_count: rows, data_bytes: bytes, revision: rev, at: num(o.retired_at), by: str(o.retired_by), reason: str(o.reason) });
  }
  return out;
}

/** 删掉的数据集，后删的在前。只有能删的人收得到；读不全的那条不列 */
export function asDropped(body: unknown): DroppedDataset[] {
  const list = obj(body)?.dropped;
  return (Array.isArray(list) ? list : []).flatMap((d) => {
    const o = obj(d), rows = num(o?.row_count), snapshotId = num(o?.snapshot_id), at = num(o?.at);
    return o && str(o.name) && rows !== null && snapshotId !== null && at !== null ? [{ name: str(o.name), title: str(o.title), rows, snapshotId, by: str(o.by), at }] : [];
  });
}
/** 没找回的说法：服务端写了原因就照它说 */
export function undropError(status: number, body: unknown): string {
  if (status === 401) return '请先登录';
  if (status === 403) return crossOriginError(body) ?? '你不能找回这个台的数据集（能删的人才能找回）';
  return str(obj(body)?.message) || '这次没成，稍后再试';
}

/** 预检应答：有票必须同时有到期时刻；阻断必须是数组。不像样回 null */
export function asPrecheck(body: unknown): Precheck | null {
  const o = obj(body);
  if (!o || !str(o.dataset) || num(o.rows) === null || num(o.bytes) === null || !Array.isArray(o.blockers)) return null;
  const ticket = str(o.ticket) || null, expires = num(o.expires_at);
  if (ticket && expires === null) return null;
  const blockers = o.blockers.map(obj).filter((b): b is Record<string, unknown> => !!b && !!str(b.kind)).map((b) => ({
    kind: str(b.kind), ...(str(b.reason) ? { reason: str(b.reason) } : {}), ...(str(b.view) ? { view: str(b.view) } : {}),
    ...(num(b.block) !== null ? { block: num(b.block)! } : {}), ...(str(b.dimension) ? { dimension: str(b.dimension) } : {}), ...(str(b.dataset) ? { dataset: str(b.dataset) } : {}),
  }));
  if (blockers.length !== o.blockers.length) return null;
  if (ticket && blockers.length) return null;
  return { dataset: str(o.dataset), title: str(o.title), rows: num(o.rows)!, bytes: num(o.bytes)!, state: str(o.state), blockers, ticket, ticket_ref: str(o.ticket_ref) || null, expires_at: ticket ? expires : null };
}

/** 一条阻断怎么说：写清在哪、下一步做什么。认不出的照实写，不当成没有阻断 */
export function blockerText(b: Blocker): string {
  if (b.kind === 'view') return `视图「${b.view ?? '？'}」第 ${(b.block ?? 0) + 1} 个块在用它：先在视图里改指别的数据集或删掉这个块，再预检`;
  if (b.kind === 'report' && b.reason === 'unresolvable') return `报告维度「${b.dimension ?? '？'}」的现行绑定解析不了：先改绑或停用生成，再预检`;
  if (b.kind === 'report') return `报告维度「${b.dimension ?? '？'}」的现行绑定用到它：先改绑到别的取数块或停用生成，再预检`;
  if (b.kind === 'dataset') return `数据集 ${b.dataset ?? '？'} 有一列指着它：先改掉那一列，再预检`;
  if (b.kind === 'state' && b.reason === 'already_retired') return '它已经退役了，不用再退役';
  if (b.kind === 'state' && b.reason === 'not_retired') return '它没有退役，不用恢复';
  if (b.kind === 'public_area') return '公共区的数据集首版不能退役';
  if (b.kind === 'state' && b.reason === 'not_active') return '它不在用（已退役），不用删除：先恢复再删，或者走退役清理';
  if (b.kind === 'public_area' && b.reason === 'public_area_not_droppable') return '公共区的数据集不能删除';
  return `还有一项阻断（${b.kind}${b.reason ? '：' + b.reason : ''}），先处理再预检`;
}

/** 占用：字节 → 「12.3 KB」 */
export function bytesText(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** 确认前：复述的名字要一字不差，理由 1～500 字。没问题回空串（服务端也核） */
export function confirmProblem(name: string, typed: string, reason: string): string {
  if (typed !== name) return `请一字不差地输入数据集名「${name}」`;
  if (!reason.trim()) return '请写理由，会留在审计记录里';
  if (reason.trim().length > 500) return '理由最多 500 个字';
  return '';
}

/** 操作号：一次确认一个，16 字节随机十六进制（服务端要 8～64 位字母数字、下划线或连字符） */
export function newOperationId(bytes: Uint8Array): string {
  return 'op-' + Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
}

/** 查询历史回执前校验操作号格式；合法回空串 */
export function operationIdProblem(raw: string): string {
  const id = raw.trim();
  if (!id) return '请输入操作号（8～64 位字母、数字、下划线或连字符）';
  if (!OPERATION_ID_RE.test(id)) return '操作号须为 8～64 位字母、数字、下划线或连字符';
  return '';
}

/** GET /dataset-operations/:operationId：历史操作回执。字段缺失、格式不合规或归属台不匹配回 null */
export function asOperationReceipt(body: unknown, expectedBench?: string): OperationReceipt | null {
  const o = obj(body);
  if (!o) return null;
  const bench = str(o.bench), opId = str(o.operation_id), dataset = str(o.dataset), actor = str(o.actor);
  const action = o.action === 'retire' || o.action === 'restore' ? o.action : null;
  const state = o.state === 'active' || o.state === 'retired' ? o.state : null;
  const at = num(o.at), revision = num(o.revision);
  if (!bench || (expectedBench !== undefined && bench !== expectedBench) || !OPERATION_ID_RE.test(opId) || !dataset || !actor || !action || !state || typeof o.reason !== 'string' ||
    at === null || at < 0 || revision === null || !Number.isSafeInteger(revision) || revision < 0 || typeof o.current_generation !== 'boolean') {
    return null;
  }
  return { bench, operation_id: opId, dataset, action, actor, reason: o.reason, at, state, revision, current_generation: o.current_generation };
}

/** 回执查询的防串台/防过期应答守卫：新查询、换台、卸载时中止在途 AbortController 并推进序号，晚到应答一律丢弃 */
export interface ReceiptLookupGuard {
  start(bench: string): { seq: number; bench: string; signal: AbortSignal };
  isCurrent(token: { seq: number; bench: string }): boolean;
  cancel(): void;
}
export function createReceiptLookupGuard(): ReceiptLookupGuard {
  let seq = 0;
  let activeBench = '';
  let controller: AbortController | null = null;
  const cancel = () => {
    seq++;
    activeBench = '';
    if (controller) { controller.abort(); controller = null; }
  };
  return {
    start(bench: string) {
      if (controller) controller.abort();
      seq++;
      activeBench = bench;
      controller = new AbortController();
      return { seq, bench, signal: controller.signal };
    },
    isCurrent(token: { seq: number; bench: string }) {
      return token.seq === seq && token.bench === activeBench;
    },
    cancel,
  };
}

/** 最近一次提交的操作号按台暂存（sessionStorage）：断网刷新页面后仍可一键查回执，不存业务行 */
export type SubmittedOperation = { operationId: string; dataset: string; action: LifecycleAction; outcome: 'ok' | 'unknown' };
const LAST_OP_PREFIX = 'wm:ds-last-op:';
export function readLastOperation(bench: string, storage?: Pick<Storage, 'getItem'> | null): SubmittedOperation | null {
  if (!bench || !storage) return null;
  try {
    const raw = storage.getItem(LAST_OP_PREFIX + bench);
    if (!raw) return null;
    const o = obj(JSON.parse(raw));
    if (!o) return null;
    const operationId = str(o.operationId), dataset = str(o.dataset);
    const action = o.action === 'retire' || o.action === 'restore' ? o.action : null;
    const outcome = o.outcome === 'ok' || o.outcome === 'unknown' ? o.outcome : null;
    if (!OPERATION_ID_RE.test(operationId) || !dataset || !action || !outcome) return null;
    return { operationId, dataset, action, outcome };
  } catch { return null; }
}
export function writeLastOperation(bench: string, op: SubmittedOperation, storage?: Pick<Storage, 'setItem'> | null): void {
  if (!bench || !storage) return;
  try { storage.setItem(LAST_OP_PREFIX + bench, JSON.stringify(op)); } catch { /* 隐私模式等只降级到内存态 */ }
}

/** 回执提交时间格式化（统一 UTC，避免跨时区歧义） */
export function receiptTimeText(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return '—';
  return new Date(at).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

/** 按操作号查历史回执失败时的提示：区分 404 未命中与 403 缺对应动作授予；403 优先采用服务端具体说明 */
export function receiptError(status: number, body: unknown): string {
  const o = obj(body);
  const msg = str(o?.message);
  if (status === 400) return msg || '操作号写法不对';
  if (status === 401) return '请先登录';
  if (status === 403) return crossOriginError(body) ?? (msg || '你没有查看这条操作回执的权限（要有范围「全部」且覆盖对应动作的专用授予）');
  if (status === 404) return o?.error === 'bench_views_off' ? '这个实例没有开数据视图' : msg || '没有这条操作回执';
  if (status === 0) return '连不上服务，稍后再试';
  return '这次没成，稍后再试';
}

/** 凭据还剩多久：「4:59」；过期回 null */
export function ticketLeft(expiresAt: number, now: number): string | null {
  const s = Math.floor((expiresAt - now) / 1000);
  if (s <= 0) return null;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 读清单、预检、确认没成时的说法：400、404、409 照服务端说；没登录、没权限、断网各一句；别的不透露原文 */
export function lifecycleError(status: number, body: unknown): string {
  const o = obj(body);
  const msg = str(o?.message);
  if (status === 400) return msg || '填的内容不对';
  if (status === 401) return '请先登录';
  if (status === 403) return crossOriginError(body) ?? '你不能退役或恢复这个台的数据集（要有范围「全部」的专用授予）';
  if (status === 404) return o?.error === 'bench_views_off' ? '这个实例没有开数据视图' : msg || '没有这个台，或者没有这个数据集';
  if (status === 409) return msg || '数据集已经变了，请重新预检';
  if (status === 429) return msg || '未用的确认凭据太多，稍后再试';
  if (status === 0) return '连不上服务，稍后再试';
  return '这次没成，稍后再试';
}

/** 确认时没收到应答：凭据可能已经用掉了，不自动重发，先刷新看结果 */
/** 页面出不出「删除…」：服务端在清单应答里给的 can.drop（和 DELETE …/datasets/:name 同一个判法）。没给就是不给 */
export function mayRestoreSnapshot(body: unknown): boolean {
  return obj(obj(body)?.can)?.snapshotRestore === true;
}

export function restoreSuccess(snapshotId: number, body: unknown): string {
  const note = str(obj(body)?.rollback_note);
  const message = `已退回到快照 #${snapshotId}`;
  return note ? `${message}。${note}` : message;
}

export function mayDrop(body: unknown): boolean {
  const c = obj(obj(body)?.can);
  return c?.drop === true;
}

/** 删除预检/删除的错误文案（#1439 §2）：与退役恢复同一套结构，只是权限与冲突的说法不同 */
export function dropError(status: number, body: unknown): string {
  const o = obj(body);
  const msg = str(o?.message);
  if (status === 400) return msg || '填的内容不对';
  if (status === 401) return '请先登录';
  if (status === 403) return crossOriginError(body) ?? '你不能删除这个台的数据集（要有范围「全部」的专用授予）';
  if (status === 404) return o?.error === 'bench_views_off' ? '这个实例没有开数据视图' : msg || '没有这个台，或者没有这个数据集';
  if (status === 409) return msg || '确认票无效、已过期、已用过或数据集已变化，请重新预检';
  if (status === 429) return msg || '未用的确认票太多，稍后再试';
  if (status === 0) return '连不上服务，稍后再试';
  return '这次没成，稍后再试';
}
export const UNKNOWN_RESULT_TEXT = '没收到确认结果，可能已经办成了。已刷新清单，请先核对再决定要不要重新预检';

export const ACTION_TEXT: Record<LifecycleAction, { verb: string; done: string }> = {
  retire: { verb: '退役', done: '已退役' },
  restore: { verb: '恢复', done: '已恢复' },
};

/** #1456 B：退回快照对话框的错误文案（纯函数，页面照它显示）。 */
export function restoreSnapshotError(status: number, body: unknown): string {
  const code = (body as { error?: unknown } | null)?.error;
  if (status === 403) return '没有退回快照的授权（bench-store.snapshot-restore）';
  if (status === 404 && code === 'snapshot_not_found') return '这份快照已经不在了（可能被淘汰档清掉），刷新清单后另选一份';
  if (status === 404) return '数据集或快照不存在，刷新后重试';
  if (status === 400) return typeof (body as { message?: unknown } | null)?.message === 'string' ? (body as { message: string }).message : '请求不完整，稍后再试';
  if (status === 409) {
    const detail = (body as { message?: unknown } | null)?.message;
    return typeof detail === 'string' ? detail : '有别的写入正在进行，稍后再试';
  }
  if (status === 0) return '读不到服务，请检查网络后重试';
  return '退回没有完成，稍后再试';
}
/** #1456 B：快照清单应答整形（纯函数）：不是数组/缺字段当读不到；行数必须是数。 */
export type SnapshotItem = { id: number; reason: string; row_count: number; at: number; rollback_ready?: boolean };
export function asSnapshots(body: unknown): SnapshotItem[] | null {
  const rows = (body as { snapshots?: unknown } | null)?.snapshots;
  if (!Array.isArray(rows)) return null;
  const out: SnapshotItem[] = [];
  for (const r of rows) {
    const o = r as Record<string, unknown>;
    if (typeof o?.id !== 'number' || typeof o?.reason !== 'string' || typeof o?.row_count !== 'number' || typeof o?.at !== 'number') return null;
    if (o.reason === 'before-write' && typeof o.rollback_ready !== 'boolean') return null;
    out.push({ id: o.id, reason: o.reason, row_count: o.row_count, at: o.at, ...(typeof o.rollback_ready === 'boolean' ? { rollback_ready: o.rollback_ready } : {}) });
  }
  return out;
}

// —— #1456 第三片：最近写入与「撤销本批」 ——
/** 一条写入批次：id 是批次号；can_undo 由服务端按 undoWrite 同一口径判，undo_blocked 是不能撤的原因码（能撤时为 null）；emptied 是整份替换以后整列变空的列、原来几行有值 */
export type DatasetWrite = { id: number; op: string; rows: number; actor: string; at: number; undo_of: number | null; note: string | null; can_undo: boolean; undo_blocked: string | null; emptied: { column: string; had: number }[] };
const UNDO_OPS = ['append', 'upsert', 'cell-update'];
/** GET …/datasets/:name/writes 的应答整形。不像样回 null（当读取出错） */
export function asWrites(body: unknown): DatasetWrite[] | null {
  const list = obj(body)?.writes;
  if (!Array.isArray(list)) return null;
  const out: DatasetWrite[] = [];
  for (const w of list) {
    const o = obj(w);
    const id = num(o?.id), rows = num(o?.rows), at = num(o?.at);
    if (!o || id === null || rows === null || at === null || typeof o.op !== 'string' || typeof o.actor !== 'string' || typeof o.can_undo !== 'boolean') return null;
    const undo_of = o.undo_of === null || o.undo_of === undefined ? null : num(o.undo_of);
    if (o.undo_of !== null && o.undo_of !== undefined && undo_of === null) return null;
    const emptied = (Array.isArray(o.emptied) ? o.emptied : []).flatMap((x) => { const e = obj(x), column = str(e?.column), had = num(e?.had); return column && had !== null ? [{ column, had }] : []; });
    out.push({ id, op: o.op, rows, actor: o.actor, at, undo_of, note: typeof o.note === 'string' ? o.note : null, can_undo: o.can_undo, undo_blocked: typeof o.undo_blocked === 'string' ? o.undo_blocked : null, emptied });
  }
  return out;
}
export const OP_TEXT: Record<string, string> = { append: '追加', upsert: '按主键更新', replace: '整份替换', delete: '按主键删行', undo: '撤销批次', 'cell-update': '改格' };
export const opText = (op: string): string => OP_TEXT[op] ?? op;
/** 撤销批次行上的一句话：撤了哪一批、当时的理由 */
export const undoLine = (w: DatasetWrite): string => (w.undo_of !== null ? `撤销了批次 #${w.undo_of}${w.note ? `：${w.note}` : ''}` : '');
/** 整份替换以后哪几列空了：格子里一句，悬停写全。没有就回 null */
export function emptiedText(w: DatasetWrite): { text: string; full: string } | null {
  if (!w.emptied.length) return null;
  return { text: `${w.emptied[0].column} ${w.emptied.length > 1 ? `等 ${w.emptied.length} 列` : '一列'}空了`,
    full: `这次换完，${w.emptied.map((x) => `${x.column}（原来 ${x.had.toLocaleString()} 行有值）`).join('、')}整列都空了。换之前的那一份留了快照${w.note ? `。写的人说：${w.note}` : ''}` };
}
/** 不能撤的原因（undo_blocked 原因码 → 说法）。能撤或没有原因码回空串 */
export function undoBlockedText(w: DatasetWrite): string {
  switch (w.undo_blocked) {
    case 'other': return '别人提交的批次，只有台管理员能撤';
    case 'op': return '这种写入不按行撤，请用退回快照';
    case 'undone': return '这一批已经撤销过了';
    case 'nokey': return '数据集没有主键，不能按行撤';
    case 'images': return '这一批没有可用的行前像';
    case 'stale': return '数据集结构或写入历史已变化';
    case 'touched': return '这批里的行已被后来的批次改过';
    default: return '';
  }
}
/** 撤销没成时的说法（和 lifecycleError / dropError 同一结构，权限与冲突的说法不同） */
export function undoError(status: number, body: unknown): string {
  const o = obj(body);
  const msg = str(o?.message);
  if (status === 400) return msg || '填的内容不对';
  if (status === 401) return '请先登录';
  if (status === 403) return o?.error === 'forbidden' ? '只能撤销自己提交的批次；撤销他人的批次需要该台管理员权限' : (crossOriginError(body) ?? '你不能撤销这个台的数据写入');
  if (status === 404) return o?.error === 'bench_views_off' ? '这个实例没有开数据视图' : msg || '没有这个台、数据集或批次';
  if (status === 409) return msg || '这一批现在撤不了，请刷新后再看';
  if (status === 0) return '连不上服务，稍后再试';
  return '这次没成，稍后再试';
}
