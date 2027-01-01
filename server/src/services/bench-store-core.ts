/**
 * 台库的数据访问（数据视图，docs/data-views.md 第二、四、五、七节）——逻辑本体。
 *
 * 每个视图台一份自己的库，在数据目录的 bench-stores/ 下，一台一个文件。这个台的全部内容都在里面：
 * 数据集和行、列定义的历史版本、视图描述的历史版本和生效指针、快照、写入记录、变更记录。
 *
 * 这个文件在工作线程里跑（入口是 bench-store-worker.ts），市场进程经 bench-store.ts 调它，自己不直接用。
 * 它运行时不引用 db.ts（只引类型）：引用就会在线程里再开一次主库。建表语句和随库不同的写法由调用方递进来（BenchSqlKit）。
 *
 * 和主库的数据库规划守同一条纪律（产品化文档 13）：
 *   · 对外接口全部是异步的；后面是哪种库，由下面的 Conn 定（现在只有 SQLite 一种实现）。
 *   · 时间由调用方给（毫秒），不在语句里取。
 *   · 只用两种库都认的写法；随库不同的收在 Conn 和 db.ts 的台库那一段里。
 *   · 别的代码不直接打开台库的文件，只经这里。
 *   · 表结构登记在 db.ts；这里只执行。
 *
 * 一个台的所有读写排成一队，一次只跑一个：单连接上写到一半的内容不会被别的读看见，两个写也不会交错。
 * 这一层不判权限：谁能调，由上面的入口判。现在还没有对外的入口。
 *
 * 时限：每次读写可以带一个时限（withBudget），从轮到它开始跑的那一刻算。到时限就中止——
 * 查询靠语句里的扫描守卫当场停下，写入在行与行之间和提交之前各看一次——整批回滚，报 timeout。这种超时是确定的：没有生效。
 *
 * 出错只有一种形态：BenchError。库或运行环境报了意料之外的错，对外是固定的一句「内部错误」，原始的错放在 cause 里给日志用——
 * 库的报错原文里有表名、列名和语句片段，不往外带。
 */
import { columnNumberSpec, MAX_FRACTION_DIGITS } from '../value-format.ts';
import { DatabaseSync } from 'node:sqlite';
import { compatibleBindingSlots } from '../bench-view-binding-compat.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { BenchDialect, BenchSqlKit } from '../db.ts';
import { normalizeDefinition } from './bench-report-guards.ts';
import { isInsideRoot } from '../path-inside.ts';
import { isVarRef } from '../bench-bindings.ts';
import {
  BENCH_LIMITS, BenchError, COLUMN_TYPES, NAME_RE, REPORT_LIST_DATASET, REPORT_READ_REQUIRED, SYSTEM_COLUMNS, coerceValue, decodeValue, hasProvenance, physCol, physTable, planQuery, publicColumn,
  type ColumnDef, type ColumnRef, type DatasetDef, type LineageKind, type LineageRole, type OutColumn,
} from '../bench-query.ts';
import { blockDatasets, DAG_LIMITS, dagGraphMeta, diffJson, safeLink, validateViewDoc, type JsonDiff, type ViewDoc, type ViewBlock } from '../bench-views.ts';
import { tableTarget, tableDigest, type TableTarget } from '../bench-table.ts';

/** 变更游标：取数修订加启用的视图版本，再摘一次，不露内部编号 */
const cursorOf = (revision: string, active: number): string => tableDigest([revision, active]);
import { DB_BUSY_TIMEOUT_MS, openWithWAL } from '../db-busy.ts';
import { reportSubjectName } from './bench-report-subject.ts';
import { readReview, moveReview, replaceReviewColumns, reviewEvents, reviewMoveInput, reviewColumnsInput, reviewEventQuery } from './bench-report-review-store.ts';

export const BENCH_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const IDEM_RE = /^[\x21-\x7e]{8,128}$/;

/** 这一层对外开放的操作，和各自算读还是写（时限不同）。工作线程只认这张表里的名字 */
export const BENCH_METHODS = new Map<string, 'read' | 'write'>([
  ['datasets', 'read'], ['datasetVersions', 'read'], ['snapshots', 'read'], ['query', 'read'], ['getView', 'read'],
  ['viewVersions', 'read'], ['diffViews', 'read'], ['changes', 'read'], ['writes', 'read'], ['datasetWrites', 'read'], ['renderView', 'read'], ['changeCursor', 'read'], ['tableExport', 'read'], ['tableRow', 'read'],
  ['grantRows', 'read'],
  ['defineDataset', 'write'], ['describeDataset', 'write'], ['replace', 'write'], ['append', 'write'], ['upsert', 'write'], ['deleteRows', 'write'], ['undoWrite', 'write'], ['openRound', 'write'], ['decideRound', 'write'],
  ['snapshot', 'write'], ['restore', 'write'], ['putView', 'write'], ['rollbackView', 'write'], ['backupTo', 'write'], ['submitForm', 'write'],
  ['updateCell', 'write'], ['dropDataset', 'write'], ['droppedDatasets', 'read'], ['undropDataset', 'write'], ['retirePurge', 'write'],
  ['varsList', 'read'], ['varGet', 'read'], ['varCount', 'read'], ['varsDigest', 'read'],
  ['varsSyncGet', 'read'],
  ['varInsert', 'write'], ['varUpdate', 'write'], ['varDelete', 'write'], ['varsImport', 'write'], ['varForce', 'write'], ['varsSynced', 'write'], ['varsReplace', 'write'], ['varsHotPending', 'write'], ['varsApplyHot', 'write'],
  ['appDigest', 'read'], ['appCounts', 'read'], ['appDataPage', 'read'], ['appDataByIdem', 'read'], ['appFileById', 'read'], ['appFileIdsExisting', 'read'], ['appFilePage', 'read'], ['appFilesByIds', 'read'], ['appFileCount', 'read'],
  ['appDataPut', 'write'], ['appFilePut', 'write'], ['appDataDrop', 'write'], ['appFileDrop', 'write'], ['appReplace', 'write'],
  ['reportBindingGet', 'read'], ['reportSlots', 'read'], ['reportGet', 'read'], ['reportList', 'read'], ['reportCounts', 'read'], ['reportSupersedeCheck', 'read'],
  ['responsesOf', 'read'],
  ['reportReviewGet', 'write'], ['reportReviewMove', 'write'], ['reportReviewColumnsPut', 'write'], ['reportReviewEvents', 'write'],
  ['reportBindingPut', 'write'], ['reportInsert', 'write'], ['responseInsert', 'write'],
  ['datasetStorageTotals', 'read'], ['datasetFence', 'read'], ['datasetPrecheck', 'read'], ['retiredDatasets', 'read'], ['datasetUsage', 'read'], ['datasetLifecycle', 'write'], ['datasetLifecycleReceipt', 'read'], ['reportBindingContext', 'read'], ['reportBindingSnapshot', 'read'], ['reportBindingStop', 'write'], ['reportBindingReceipt', 'read'],
]);

/** 删前快照里另记的四样：目录行一删就没了，找回要靠它 */
type DropRecord = { title: string; description: string; by: string; at: number };
const dropRecordOf = (content: string): DropRecord | undefined => (JSON.parse(content) as { dropped?: DropRecord }).dropped;
/** 「删掉的数据集」一次最多列多少个（后删的在前） */
const DROPPED_LISTED = 200;
/** 卡片的一个常量或变量（和主库 workbench_vars 的一行同形，只是不带 workbench_id） */
/** 一组常量、变量行的摘要（主库和台库算法一样，才比得上） */
export function varsDigestOf(rows: { key: string; kind: string; value: string; revision: number; owner: string }[]): string {
  const h = createHash('sha256');
  for (const r of [...rows].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) h.update(`${r.key}\u0000${r.kind}\u0000${r.revision}\u0000${r.owner}\u0000${createHash('sha256').update(r.value).digest('hex')}\n`);
  return h.digest('hex');
}
/** 台的提交记录、附件元数据的一行（列和主库的 app_data / app_files 一一对应，不带 app_slug） */
export type AppDataRow = { id: number; data: string; created_by: string; created_at: string; deleted_at: string; idempotency_key: string; submitter_principal: string | null };
export type AppFileRow = { id: number; original_name: string; mime: string; size: number; storage_path: string; created_by: string; created_at: string; note: string; sha256: string; deleted_at: string };
/** 提交记录和附件的摘要：每一行全部的列（data 取 sha256）按 id 排好再整体取 sha256。主库那份和台库那份用同一个算法比，不给内容本身 */
export function appDigestOf(data: AppDataRow[], files: AppFileRow[]): string {
  const h = createHash('sha256');
  for (const r of [...data].sort((a, b) => a.id - b.id)) h.update(`d\u0000${r.id}\u0000${createHash('sha256').update(r.data).digest('hex')}\u0000${r.created_by}\u0000${r.created_at}\u0000${r.deleted_at}\u0000${r.idempotency_key}\u0000${r.submitter_principal ?? '\u0001'}\n`);
  for (const r of [...files].sort((a, b) => a.id - b.id)) h.update(`f\u0000${r.id}\u0000${r.original_name}\u0000${r.mime}\u0000${r.size}\u0000${r.storage_path}\u0000${r.created_by}\u0000${r.created_at}\u0000${r.note}\u0000${r.sha256}\u0000${r.deleted_at}\n`);
  return h.digest('hex');
}
export const appDataRowOf = (r: Record<string, unknown>): AppDataRow => ({ id: Number(r.id), data: String(r.data), created_by: String(r.created_by), created_at: String(r.created_at), deleted_at: String(r.deleted_at ?? ''), idempotency_key: String(r.idempotency_key ?? ''), submitter_principal: r.submitter_principal === null || r.submitter_principal === undefined ? null : String(r.submitter_principal) });
export const appFileRowOf = (r: Record<string, unknown>): AppFileRow => ({ id: Number(r.id), original_name: String(r.original_name), mime: String(r.mime), size: Number(r.size), storage_path: String(r.storage_path), created_by: String(r.created_by), created_at: String(r.created_at), note: String(r.note ?? ''), sha256: String(r.sha256 ?? ''), deleted_at: String(r.deleted_at ?? '') });
export type BenchVarRow = { key: string; kind: 'var' | 'const'; value: string; revision: number; updated_by: string; owner: string; created_at: string; updated_at: string };

export type MainStoreFence = { revision: number; expiresAt?: number };
export type DatasetFence = { name: string; id: string; revision: number; generation: string; state: 'active' | 'retired' };
export type DatasetContext = DatasetFence & { viewRevision: number; bindingRevision: number };
export type DatasetTransition = { expected: DatasetContext; operationId: string; action: 'retire' | 'restore'; reason: string; actor: string; at: number };
export type DatasetLifecycleReceipt = { operation_id: string; dataset: string; action: 'retire' | 'restore'; actor: string; reason: string; at: number; state: 'active' | 'retired'; revision: number; current_generation: boolean };
export type BindingContext = { view: number; viewRevision: number; generation: string; datasets: DatasetFence[] };
export type PublicationFence = BindingContext & { main: MainStoreFence };
export type ReportBindingOperation = { id: string; snapshotSha256: string };
export type WriteCtx = { actor: string; at: number; idemKey?: string; idemActor?: string; note?: string; provenance?: Provenance; rollback?: boolean; benchAdmin?: boolean };
/** #1456 第一片：行级前像的单批上限。一批被改行的前像合计超过它就不记（本次写入没有逐行退回点），写入本身照常 */
export const ROW_IMAGE_LIMITS = { bytesPerWrite: 2 * 1024 * 1024 };
/**
 * 公共区写入口给的来源（只有它给；带来源列的数据集只收带这个的追加）。每行的来源列由服务端照这里填，写入方的行里不能有。
 * supersedes：和这批的行一一对应，给了就是「这一行更正那一行」（那一行的 _row）；不更正的写 null。
 */
export type Provenance = { area: string; task: string; batch: string; grant: string; upstream?: string[]; supersedes?: (number | null)[] };
/** 可回滚写入留的写前快照。它和别的快照各算各的名额：不占那几份的，也不挤掉它们；一个数据集只有最近一份还退得回去，每台最多同时留 perBench 个数据集的 */
const WRITE_ROLLBACK_REASON = 'before-write';
const WRITE_ROLLBACK_LIMITS = { rows: 10_000, bytes: 4 * 1024 * 1024, perBench: 8 };

const PROV_TEXT_RE = /^[\x21-\x7e]{1,128}$/;
/** #1456：一行前像。key 是主键值（按数据集定义的主键列序），row 是整行旧值（按列定义序）；新插入的行 row 为 null */
export type RowImage = { op: string; key: unknown[]; row: unknown[] | null; seq: number };
export type WriteResult = { write_id?: number; undo_of?: number; note?: string; dataset: string; op: string; rows: number; row_count: number; data_bytes?: number; snapshot_id?: number; rollback?: boolean; rollback_note?: string; inserted?: number; updated?: number; deleted?: number; duplicate?: boolean; ids?: number[]; emptied?: EmptiedColumn[] };
/** 整份替换以后整列变空的一列，和替换前它有几行有值 */
export type EmptiedColumn = { column: string; had: number };
export type DatasetInput = { name: string; title?: string; description?: string; columns: { name: string; type: string; label?: string; required?: boolean; values?: Record<string, string>; auto?: boolean; format?: unknown; scale?: unknown; detail_only?: unknown; ref?: unknown; lineage?: unknown }[]; key?: string[] };
export type ViewVersion = { version: number; sha256: string; author: string; note: string; at: number; active: boolean };
/** last：现在没人用的数据集，以前最后用过它的那一版视图、在哪几个视图里、从哪一版起不用了；from：再早的版本已经清掉了，从什么时候起有记录 */
export type UsedBefore = { from: number | null; last: Record<string, { version: number; at: number; views: string[]; next: { version: number; at: number } | null }> };
export type BenchChange = { kind: string; bench: string; target: string; from: number; to: number; actor: string; at: number; note?: string; undo_of?: number; write_id?: number };

// —— 库连接：随库不同的写法只在这里 ——
interface Conn {
  readonly dialect: BenchDialect;
  all(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  /** 逐行取，取到一行调一次 onRow：结果可能很大的地方用它，边取边数，超了就停，不先整个装进内存 */
  scan(sql: string, params: unknown[], onRow: (row: Record<string, unknown>) => void): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<number>;
  /** 定这一次读写的时限：at 是到期的时刻（performance.now 的刻度，Infinity 是不限），budget 是给了多少毫秒（报错时用） */
  setDeadline(at: number, budget: number): void;
  /** 过了时限就抛 timeout；没过什么都不做。where 是停在哪一步，放进报错的细目里（调用方排查用，也让「停在了哪」可验） */
  check(where: string): void;
  begin(): Promise<void>;
  assertCurrentFile(): void;
  attachPrimary(file: string): void;
  detachPrimary(): void;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  backupTo(file: string): Promise<void>;
  close(): void;
}
/**
 * 台库文件读多少走内存映射：SQLite 自己的上限（2 GB 差 64 KB），超出的部分照旧一页一页读。
 * 整表扫大表时，不在内存里的页一缺就连附近的一起读进来，在内存里的也不用再拷一份。在生产同样的盘上量过，
 * 六张大表（近 1 GB）整扫一遍：没进内存 13.7～14.8 秒降到 5.7～6.4 秒，已在内存 0.48 秒降到 0.33 秒。
 */
const MMAP_BYTES = 0x7fff0000;
class SqliteConn implements Conn {
  readonly dialect: BenchDialect = 'sqlite';
  private db: DatabaseSync;
  private cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private deadline = Infinity;
  private budget = 0;
  private file: string;
  private opened: { dev: number; ino: number };
  constructor(file: string) {
    this.file = file;
    this.db = new DatabaseSync(file, { timeout: DB_BUSY_TIMEOUT_MS });
    try {
      this.opened = statSync(file);
      openWithWAL(this.db, ''); // #1510：两个 worker 同时第一次打开一个台库时，切 WAL 不报 locked
      this.db.exec(`PRAGMA main.mmap_size = ${MMAP_BYTES}`); // 只管这个台库，临时附加的主库照旧
      this.db.function('bench_protocol_v2', { deterministic: true }, () => 1);
      // 扫描守卫（db.ts 的 scanGuard 模板引用它）：库每扫过若干行回到这里看一眼时限，过了就抛错，语句当场停下
      this.db.function('bench_tick', { deterministic: false }, () => { this.check('扫描数据的中途'); return 1; });
    } catch (e) {
      try { this.db.close(); } catch { /* 没开成 */ }
      throw e;
    }
  }
  setDeadline(at: number, budget: number) {
    this.deadline = at; this.budget = budget;
    // 等写锁最多等多久：DB_BUSY_TIMEOUT_MS 和这一次的时限取小的（等锁的时候扫描守卫看不到时限，等过了会被看门狗强行中止）
    const wait = budget > 0 ? Math.max(1, Math.min(DB_BUSY_TIMEOUT_MS, Math.floor(budget))) : DB_BUSY_TIMEOUT_MS;
    if (wait !== this.busyWait) { this.db.exec(`PRAGMA busy_timeout = ${wait}`); this.busyWait = wait; }
  }
  private busyWait = DB_BUSY_TIMEOUT_MS;
  check(where: string) {
    if (performance.now() > this.deadline) throw new BenchError('timeout', `台库操作超过时限（${this.budget} 毫秒），已中止；这一次没有生效`, [`停在：${where}`]);
  }
  /**
   * 出过错的语句不再复用：逐行取到一半被打断（超时、结果太大）的语句，下一次再用会先报一次上回的错。
   * 实测只有逐行取有这个问题；三种用法一律这样处理，省得记哪种有哪种没有。
   */
  private use<T>(sql: string, fn: (s: ReturnType<DatabaseSync['prepare']>) => T): T {
    try { return fn(this.stmt(sql)); } catch (e) { this.cache.delete(sql); throw e; }
  }
  async scan(sql: string, params: unknown[], onRow: (row: Record<string, unknown>) => void) {
    this.use(sql, (s) => { for (const row of s.iterate(...(params as never[]))) onRow(row as Record<string, unknown>); });
  }
  private stmt(sql: string) {
    let s = this.cache.get(sql);
    if (!s) {
      if (this.cache.size > 200) this.cache.clear();
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }
  async all(sql: string, params: unknown[] = []) { return this.use(sql, (s) => s.all(...(params as never[])) as Record<string, unknown>[]); }
  async run(sql: string, params: unknown[] = []) { return this.use(sql, (s) => Number(s.run(...(params as never[])).changes)); }
  assertCurrentFile() {
    const current = statSync(this.file, { throwIfNoEntry: false });
    if (!current || current.dev !== this.opened.dev || current.ino !== this.opened.ino) {
      throw new BenchError('conflict', '台库文件已经替换或移除，旧句柄不可用');
    }
  }
  attachPrimary(file: string) { this.db.prepare('ATTACH DATABASE ? AS authority').run(file); }
  detachPrimary() { this.cache.clear(); this.db.exec('DETACH DATABASE authority'); }
  async begin() { this.db.exec('BEGIN IMMEDIATE'); }
  async commit() { this.db.exec('COMMIT'); }
  async rollback() { try { this.db.exec('ROLLBACK'); } catch { /* 没有开着的事务 */ } }
  async backupTo(file: string) { this.cache.clear(); this.db.prepare('VACUUM INTO ?').run(file); }
  close() { this.cache.clear(); this.db.close(); }
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** 键按字典序排好再序列化：同一份内容，键的先后不同也是同一个摘要 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const asBenchError = (e: unknown): BenchError => (e instanceof BenchError ? e : new BenchError('internal', '台库内部错误', [], e));
/** 填模板里的 {名字}；模板出自 db.ts 的 benchSqlKit，填进去的名字都已经核对过 */
const fill = (tpl: string, vars: Record<string, string>) => tpl.replace(/\{([a-z]+)\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? vars[k] : m));

function checkCtx(ctx: WriteCtx, noteRequired = false): { actor: string; at: number; note: string } {
  if (!ctx || typeof ctx.actor !== 'string' || !ctx.actor.trim() || ctx.actor.length > 128) throw new BenchError('invalid', '缺操作者（actor，128 个字符以内）');
  if (!Number.isSafeInteger(ctx.at) || ctx.at <= 0) throw new BenchError('invalid', '缺时间（at，毫秒）');
  const note = typeof ctx.note === 'string' ? ctx.note.trim() : '';
  if (note.length > BENCH_LIMITS.noteChars) throw new BenchError('invalid', `说明最多 ${BENCH_LIMITS.noteChars} 个字符`);
  if (noteRequired && !note) throw new BenchError('invalid', '要写一句说明（note）');
  if (ctx.idemKey !== undefined && (typeof ctx.idemKey !== 'string' || !IDEM_RE.test(ctx.idemKey))) throw new BenchError('invalid', '幂等键须为 8～128 个可见 ASCII 字符');
  if (ctx.provenance !== undefined) checkProvenance(ctx.provenance);
  return { actor: ctx.actor.trim(), at: ctx.at, note };
}

function checkProvenance(p: Provenance): void {
  if (!isObj(p)) throw new BenchError('invalid', '来源须为对象');
  for (const k of ['area', 'task', 'batch', 'grant'] as const) if (typeof p[k] !== 'string' || !PROV_TEXT_RE.test(p[k])) throw new BenchError('invalid', `来源的 ${k} 须为 1～128 个可见 ASCII 字符`);
  if (p.upstream !== undefined && (!Array.isArray(p.upstream) || p.upstream.length > 64 || p.upstream.some((u) => typeof u !== 'string' || !PROV_TEXT_RE.test(u)))) throw new BenchError('invalid', '来源的 upstream 须为最多 64 个引用（每个 1～128 个可见 ASCII 字符）');
  if (p.supersedes !== undefined && (!Array.isArray(p.supersedes) || p.supersedes.some((x) => x !== null && (!Number.isSafeInteger(x) || x <= 0)))) throw new BenchError('invalid', '来源的 supersedes 须为行号（正整数）或 null 的数组');
}

/**
 * #1247 S1：列定义里的引用声明（ref）的核对与规范化。
 * ref.dataset / ref.column 与列名、数据集名同一条写法规则；require 是「那一行还得满足的等值条件」，最多 8 项、值必须是文本。
 * 这里只核形状：目标数据集在不在、列在不在，要到真正写入时再核（数据集可能后建）。
 */
function normalizeColumnRef(col: string, raw: unknown, at: string): ColumnRef | undefined {
  if (raw === undefined) return undefined;
  const where = `${at}（${col}）`;
  if (!isObj(raw)) throw new BenchError('invalid', `${where}：ref 须为对象，写 { dataset, column, require? }`);
  const ex = Object.keys(raw).filter((k) => !['dataset', 'column', 'require', 'group'].includes(k));
  if (ex.length) throw new BenchError('invalid', `${where}：ref 有不认识的键：${ex.join('、')}`);
  if (typeof raw.dataset !== 'string' || !NAME_RE.test(raw.dataset)) throw new BenchError('invalid', `${where}：ref.dataset 须为数据集名（小写字母开头，只含小写字母、数字、下划线，最多 48 个字符）`);
  if (typeof raw.column !== 'string' || !NAME_RE.test(raw.column)) throw new BenchError('invalid', `${where}：ref.column 须为列名（小写字母开头，只含小写字母、数字、下划线，最多 48 个字符）`);
  let require: Record<string, string> | undefined;
  if (raw.require !== undefined) {
    if (!isObj(raw.require)) throw new BenchError('invalid', `${where}：ref.require 须为对象，写「列名: 必须等于的值」`);
    const ents = Object.entries(raw.require as Record<string, unknown>);
    if (ents.length > 8) throw new BenchError('limit', `${where}：ref.require 最多 8 项`);
    for (const [k, v] of ents) {
      if (!NAME_RE.test(k)) throw new BenchError('invalid', `${where}：ref.require 的键 ${k.slice(0, 48)} 须为列名`);
      if (typeof v !== 'string' || v.length > 200) throw new BenchError('invalid', `${where}：ref.require 的 ${k} 须为 200 个字符以内的文本`);
    }
    require = Object.fromEntries(ents.map(([k, v]) => [k, v as string]));
  }
  let group: string | undefined;
  if (raw.group !== undefined) {
    if (typeof raw.group !== 'string' || !NAME_RE.test(raw.group)) throw new BenchError('invalid', `${where}：ref.group 须为 1～48 个字符的标识（小写字母开头，只含小写字母、数字、下划线）`);
    group = raw.group;
  }
  return { dataset: raw.dataset, column: raw.column, ...(require ? { require } : {}), ...(group ? { group } : {}) };
}

/**
 * #1248 S1：列上的谱系声明的核对。lineage 只能是 'kind' | 'origin' | 'sha256'（三个角色各管一件事）；
 * 同一个数据集里每个角色最多声明一列——两列都自称 kind，写入时无法判断听谁的。
 */
function normalizeColumnLineage(col: string, raw: unknown, at: string): LineageRole | undefined {
  if (raw === undefined) return undefined;
  if (raw !== 'kind' && raw !== 'origin' && raw !== 'sha256') throw new BenchError('invalid', `${at}（${col}）：lineage 只能是 kind、origin、sha256 之一`);
  return raw;
}

/** 点名的列：改定义时要删的（drop_columns）、整份替换时确实整列都空的（empty_columns）；没给就是一列都没点 */
function namedColumns(raw: unknown, param: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) throw new BenchError('invalid', `${param} 须为一组列名`);
  return raw as string[];
}
/** 两张表算「列几乎一样」：列名和类型都对得上的占到两边合起来的八成。列太少的表（不到 4 列）碰巧对上的多，不算 */
const ALIKE = { columns: 4, share: 0.8 };
function alike(a: ColumnDef[], b: ColumnDef[]): { same: number; differ: string[] } | null {
  const sig = (cols: ColumnDef[]) => new Map(cols.filter((c) => !c.name.startsWith('_')).map((c) => [`${c.name}:${c.type}`, c.name]));
  const x = sig(a), y = sig(b), differ = [...x, ...y].filter(([k]) => !(x.has(k) && y.has(k))).map(([, n]) => n), same = [...x.keys()].filter((k) => y.has(k)).length;
  return Math.min(x.size, y.size) >= ALIKE.columns && same / (same + differ.length) >= ALIKE.share ? { same, differ: [...new Set(differ)] } : null;
}

/** 列几乎一样的归成一组（像甲的又像乙，三张就在一组），张数多的在前 */
function alikeGroups(defs: DatasetDef[]): string[][] {
  let groups: DatasetDef[][] = [];
  for (const d of defs) {
    const near = groups.filter((g) => g.some((x) => alike(x.columns, d.columns)));
    groups = [...groups.filter((g) => !near.includes(g)), [...near.flat(), d]];
  }
  return groups.filter((g) => g.length > 1).sort((a, b) => b.length - a.length).map((g) => g.map((d) => d.name).sort());
}
const SIMILAR_NOTE = '台里已经有列几乎一样的表（见 similar）。装的是同一种东西、只差月份、批次或站点的，写进那一张、用一列区分，再把这张空的删掉；'
  + '单位、币种、口径或一行代表什么不一样的，就留着这一张，把差别写进 description';

/** 整份替换时，一列原来至少有这么多行有值，照原来的比例这一份里也该有这么多行，却一行都没有，才当是漏带了：该有 5 行，碰巧一行都没有的机会不到 1% */
const EMPTIED_MIN = 5;

/** 说明写长了：报出这一份有多长、至少要减掉多少。来写的多半是程序，只说上限它算不准，会一次次地试 */
function checkDescriptionLength(text: string): void {
  if (text.length > 1000) throw new BenchError('invalid', `数据集说明最多 1000 个字符，这一份有 ${text.length} 个，至少要减掉 ${text.length - 1000} 个`);
}

/** 把一份数据集定义核对并规范化（列名、类型、主键）；主键列一律必填 */
function normalizeDataset(input: DatasetInput): { name: string; title: string; description: string | undefined; columns: ColumnDef[]; key: string[] } {
  if (!isObj(input)) throw new BenchError('invalid', '数据集定义须为对象');
  const extra = Object.keys(input).filter((k) => !['name', 'title', 'description', 'columns', 'key'].includes(k));
  if (extra.length) throw new BenchError('invalid', `数据集定义有不认识的键：${extra.join('、')}`);
  if (typeof input.name !== 'string' || !NAME_RE.test(input.name)) throw new BenchError('invalid', '数据集名须为小写字母开头，只含小写字母、数字、下划线，最多 48 个字符');
  const title = input.title === undefined ? input.name : input.title;
  if (typeof title !== 'string' || !title.trim() || title.length > 64) throw new BenchError('invalid', '标题须为 1～64 个字符');
  // #1287 数据集说明：用途/来源/口径/维护方，一段话（≤1000 字符），可以不写（旧定义照旧能建）。
  if (input.description !== undefined && typeof input.description !== 'string') throw new BenchError('invalid', '数据集说明须为文本');
  // #1287 评审必改 2：不写（undefined）和写空串是两回事——不写表示「这次不动说明」，写空串才是清空。
  // 旧调用方给的是完整定义但不认识这个字段，不能因为省略就把别人写的说明抹掉。
  const description = typeof input.description === 'string' ? input.description.trim() : undefined;
  if (description !== undefined) checkDescriptionLength(description);
  if (!Array.isArray(input.columns) || !input.columns.length) throw new BenchError('invalid', '至少要有一列');
  if (input.columns.length > BENCH_LIMITS.columns) throw new BenchError('limit', `列数超过上限 ${BENCH_LIMITS.columns}`);
  const key = input.key ?? [];
  if (!Array.isArray(key) || key.length > BENCH_LIMITS.keyColumns || key.some((k) => typeof k !== 'string') || new Set(key).size !== key.length) throw new BenchError('invalid', `主键须为不重复的列名数组（最多 ${BENCH_LIMITS.keyColumns} 列）`);
  const seen = new Set<string>();
  const columns = input.columns.map((c, i) => {
    const at = `第 ${i + 1} 列`;
    if (!isObj(c)) throw new BenchError('invalid', `${at} 须为对象`);
    const ex = Object.keys(c).filter((k) => !['name', 'type', 'label', 'required', 'values', 'auto', 'format', 'scale', 'detail_only', 'ref', 'lineage'].includes(k));
    if (ex.length) throw new BenchError('invalid', `${at} 有不认识的键：${ex.join('、')}`);
    if (typeof c.name !== 'string' || !NAME_RE.test(c.name)) throw new BenchError('invalid', `${at}：列名须为小写字母开头，只含小写字母、数字、下划线，最多 48 个字符`);
    if (seen.has(c.name)) throw new BenchError('invalid', `列名重复：${c.name}`);
    seen.add(c.name);
    if (!COLUMN_TYPES.includes(c.type as never)) throw new BenchError('invalid', `${at}（${c.name}）：类型须为 ${COLUMN_TYPES.join(' / ')}`);
    if (c.label !== undefined && (typeof c.label !== 'string' || c.label.length > 64)) throw new BenchError('invalid', `${at}（${c.name}）：显示名须为 64 个字符以内的文本`);
    if (c.required !== undefined && typeof c.required !== 'boolean') throw new BenchError('invalid', `${at}（${c.name}）：required 须为 true 或 false`);
    // 取值说明：{ 取值: 意思 }，最多 100 项；取值、意思都是文本（取值最多 200 个字符，意思最多 64 个字符）
    let values: Record<string, string> | undefined;
    if (c.values !== undefined) {
      if (!isObj(c.values)) throw new BenchError('invalid', `${at}（${c.name}）：values 须为对象，写「取值: 意思」，比如 { "bad": "异常" }`);
      const ents = Object.entries(c.values as Record<string, unknown>);
      if (ents.length > 100) throw new BenchError('limit', `${at}（${c.name}）：values 最多 100 项`);
      for (const [v, m] of ents) if (v.length > 200 || typeof m !== 'string' || !m.trim() || m.length > 64) throw new BenchError('invalid', `${at}（${c.name}）：values 里每一项都要写「取值: 意思」，意思是 1～64 个字符的文本`);
      if (ents.length) values = Object.fromEntries(ents.map(([v, m]) => [v, (m as string).trim()]));
    }
    if (c.auto !== undefined && typeof c.auto !== 'boolean') throw new BenchError('invalid', `${at}（${c.name}）：auto 须为 true 或 false`);
    // #1095 显示格式：只用于整数列、小数列，写法和报告共用一个实现（value-format.ts）
    if (c.format !== undefined) {
      if (c.type !== 'integer' && c.type !== 'decimal') throw new BenchError('invalid', `${at}（${c.name}）：format 只用于整数列和小数列`);
      const spec = columnNumberSpec(c.format);
      if (!spec.ok) throw new BenchError('invalid', `${at}（${c.name}）：${spec.error}`);
    }
    if (c.scale !== undefined && (c.type !== 'decimal' || typeof c.scale !== 'number' || !Number.isInteger(c.scale) || c.scale < 0 || c.scale > MAX_FRACTION_DIGITS)) {
      throw new BenchError('invalid', `${at}（${c.name}）：scale 只用于小数列，须为 0～${MAX_FRACTION_DIGITS} 的整数`);
    }
    if (c.detail_only !== undefined && typeof c.detail_only !== 'boolean') throw new BenchError('invalid', `${at}（${c.name}）：detail_only 须为 true 或 false`);
    // #1247 S1 写前引用守卫：ref 声明「这一列的值必须指向同一台另一份数据集里的一行」。只加在列定义上，不新增表、不新增路由；旧数据集不声明时整条路径不变。
    const ref = normalizeColumnRef(c.name, c.ref, at);
    if (c.auto === true && !(c.type === 'integer' && key.length === 1 && key[0] === c.name)) throw new BenchError('invalid', `${at}（${c.name}）：auto 只用于唯一的整数主键列`);
    const lineage = normalizeColumnLineage(c.name, c.lineage, at);
    return { name: c.name, type: c.type as ColumnDef['type'], label: c.label ?? '', required: c.required === true || key.includes(c.name), ...(values ? { values } : {}), ...(c.auto === true ? { auto: true as const } : {}), ...(c.format !== undefined ? { format: c.format as Record<string, unknown> } : {}), ...(typeof c.scale === 'number' ? { scale: c.scale } : {}), ...(c.detail_only === true ? { detail_only: true as const } : {}), ...(ref ? { ref } : {}), ...(lineage ? { lineage } : {}) };
});
  // #1247 评审必改 1：同组引用必须指同一个数据集、同一组附加条件——否则「两列各核各的」会放过「用别的规格的发送许可」
  {
    const groups = new Map<string, typeof columns>();
    for (const c of columns) if (c.ref?.group) {
      const g = groups.get(c.ref.group) ?? [];
      g.push(c);
      groups.set(c.ref.group, g);
    }
    for (const [g, cs] of groups) {
      if (cs.length < 2) throw new BenchError('invalid', `引用组 ${g} 只有一列（${cs[0].name}）；分组是为了要求几列落到同一行，一列不必分组`);
      const ds0 = cs[0].ref!.dataset;
      for (const c of cs) if (c.ref!.dataset !== ds0) throw new BenchError('invalid', `引用组 ${g} 里的 ${c.name} 指向 ${c.ref!.dataset}，同组其他列指向 ${ds0}；同组必须指同一个数据集（各列可以各自附加 require）`);
    }
  }
  // #1248 S1：三个谱系角色各最多一列；kind 与 origin 必须成对出现（单列 origin 会让 verifyLineage 静默跳过）；sha256 只能跟 kind 一起出现
  for (const role of ['kind', 'origin', 'sha256'] as const) {
    const hits = columns.filter((x) => x.lineage === role);
    if (hits.length > 1) throw new BenchError('invalid', `谱系角色 ${role} 只能声明一列，现在是 ${hits.map((x) => x.name).join('、')}`);
  }
  const hasLineage = columns.some((x) => x.lineage !== undefined);
  if (columns.some((x) => x.lineage === 'kind') && !columns.some((x) => x.lineage === 'origin')) throw new BenchError('invalid', '声明了 kind 列就要同时声明 origin 列（派生/副本指向哪一行）');
  if (columns.some((x) => x.lineage === 'sha256') && !columns.some((x) => x.lineage === 'kind')) throw new BenchError('invalid', '声明了 sha256 列就要同时声明 kind 列（只有副本才比对摘要）');
  if (columns.some((x) => x.lineage === 'origin') && !columns.some((x) => x.lineage === 'kind')) throw new BenchError('invalid', '声明了 origin 列就要同时声明 kind 列（缺少 kind 会跳过整套谱系校验）');
  // #1248 评审 R2 / 定义期补全：谱系靠单列主键指向原件，无主键或复合主键一律定义期拒收（fail-loud）
  if (hasLineage && (key ?? []).length !== 1) throw new BenchError('invalid', `声明了谱系的数据集须用单列主键（现在是 ${(key ?? []).length ? (key ?? []).join('、') : '无主键'}）：跨行谱系要靠主键指向原件那一行`);
  for (const k of key) {
    const c = columns.find((x) => x.name === k);
    if (!c) throw new BenchError('invalid', `主键里的列 ${k} 不在列定义里`);
    if (c.type === 'decimal' || c.type === 'boolean') throw new BenchError('invalid', `主键列 ${k} 不能是小数或布尔`);
  }
  if (hasLineage) {
    for (const c of columns) {
      if (c.lineage === undefined) continue;
      if (key.includes(c.name)) throw new BenchError('invalid', `谱系列 ${c.name}（${c.lineage}）不能同时作主键列`);
      if ((c.lineage === 'kind' || c.lineage === 'sha256') && c.type !== 'text') throw new BenchError('invalid', `谱系列 ${c.name}（${c.lineage}）类型须为 text，现在是 ${c.type}`);
      if (c.lineage === 'origin' && (c.type === 'decimal' || c.type === 'boolean')) throw new BenchError('invalid', `谱系列 ${c.name}（origin）不能是小数或布尔`);
    }
  }
  return { name: input.name, title: title.trim(), description, columns, key: [...key] };
}

type CheckedRow = { cols: string[]; vals: (string | number | null)[] };
/** 存下来的视图描述（保存时已经由 bench-views.ts 核对过，这里只取用到的形状） */
type FilterField = { name: string; kind: string; label?: string; default?: string; options?: (string | { value: string; label: string })[] | { dataset: string; col: string } };
type ReportSource = { dataset: string; digest: string };
/** 报告（报告第 1 步 PR B）：绑定、冻结的报告、论断。JSON 的列在这一层是文本，由编排那一层解析 */
export type ReportBindingRow = { dimension_id: string; version: number; template_version: number; slots: unknown; view_version?: number; view_sha256?: string; created_by: string; created_at: number; disabled?: true; disabled_reason?: string };
export type ReportRow = {
  id: number; dimension_id: string; template_version: number; template_sha256: string; binding_version: number; subject: string;
  inputs: string; body: string; sources: string; content_sha256: string; producer: string; producer_kind: 'human' | 'ai'; supersedes: number | null; created_at: number;
};
export type ReportClaimRow = { claim_key: string; kind: string; text: string; basis: string };
export type ReportResponseRow = {
  id: number; report_id: number; claim_key: string; stance: 'agree' | 'dispute' | 'supplement'; reason: string;
  responder: string; responder_kind: 'human' | 'ai'; position: string; supersedes: number | null; created_at: number;
};
export type ReportListItem = Omit<ReportRow, 'inputs' | 'body' | 'sources' | 'template_sha256'> & { superseded_by: number | null; subject_name?: string };
export { reportSubjectName } from './bench-report-subject.ts';
/** 一个数据槽按绑定取回来的数：视图的版本、这一版视图描述的 sha256 由台库填 */
export type ReportSlotData = { slot: string; view: string; block: number; block_type: string; view_version: number; view_sha256: string; columns: { name: string; type: string; label?: string }[]; rows: Record<string, unknown>[]; truncated: boolean };
const reportBindingOf = (r: Record<string, unknown>): ReportBindingRow => ({
  dimension_id: String(r.dimension_id), version: Number(r.version), template_version: Number(r.template_version), slots: JSON.parse(String(r.slots)), created_by: String(r.created_by), created_at: Number(r.created_at),
});
const reportRowOf = (r: Record<string, unknown>): ReportRow => ({
  id: Number(r.id), dimension_id: String(r.dimension_id), template_version: Number(r.template_version), template_sha256: String(r.template_sha256), binding_version: Number(r.binding_version),
  subject: String(r.subject), inputs: String(r.inputs), body: String(r.body), sources: String(r.sources), content_sha256: String(r.content_sha256), producer: String(r.producer),
  producer_kind: String(r.producer_kind) === 'ai' ? 'ai' : 'human', supersedes: r.supersedes === null || r.supersedes === undefined ? null : Number(r.supersedes), created_at: Number(r.created_at),
});
/** 三道数据量上限（字节）；默认取 BENCH_LIMITS，测试可以给小的 */
export type BenchCaps = { datasetBytes: number; storeBytes: number; writeBytes: number; replaceBytes: number };
/** #1456 行级前像的保留：留最近多少次写入的前像（跟 bs_writes 同一清旧口径）。null = 不记前像 */
export type RowImageRetention = { writes: number | null };
const DEFAULT_ROW_IMAGE_RETENTION: RowImageRetention = { writes: 5000 };
const mb = (n: number) => `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 0)} MB`;
/** 一格占多少字节：文本按 UTF-8 字节数，数字和布尔算 8，空算 1。和 measure() 里库那一侧的算法是同一个 */
const cellBytes = (v: string | number | null) => (typeof v === 'string' ? Buffer.byteLength(v, 'utf8') : v === null ? 1 : 8);

/**
 * 写入的行可以是已经解析好的数组，也可以是原始字节（JSON 文本，UTF-8）。
 * 给字节的好处：大的请求体不用在市场进程里解析，原样递过来在这里解析；大小也在解析之前就能卡住。
 */
function decodeInput(input: unknown, maxBytes: number): unknown {
  if (!(input instanceof Uint8Array)) return input;
  if (input.byteLength > maxBytes) throw new BenchError('limit', `这次写入有 ${mb(input.byteLength)}，超过一次写入的上限 ${mb(maxBytes)}`);
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(input); } catch { throw new BenchError('invalid', '写入的内容不是合法的 UTF-8 文本'); }
  try { return JSON.parse(text) as unknown; } catch { throw new BenchError('invalid', '写入的内容不是合法的 JSON'); }
}
/**
 * 逐行按列定义核对。full：每行都落全部列（没给的可空列记空）；partial：只落给了的列，但主键列和必填列必须给。
 * 不合格整批拒收，逐条说明（最多列 50 条）。
 */
/**
 * 取值说明（values）里的键与落库的值是不是同一个（#1860 账单详情）：
 * 文本按原样比；整数、小数按数值相等比（键写 1.0、值落 1 也算同一个）；布尔列的键写 true/false 时对上 1/0。
 */
function valueKeyMatches(values: Record<string, string>, type: string, value: string | number | null): boolean {
  if (value === null) return false
  const text = String(value)
  const keys = Object.keys(values)
  if (keys.some((k) => k === text)) return true
  if (type === 'integer' || type === 'decimal') return keys.some((k) => k.trim() !== '' && Number(k) === Number(text))
  if (type === 'boolean') return keys.some((k) => (k === 'true' && text === '1') || (k === 'false' && text === '0'))
  return false
}

function checkRows(ds: DatasetDef, rows: unknown, mode: 'full' | 'partial', max: number, maxBytes: number, opts: { readonly enforceValues?: boolean } = {}): CheckedRow[] {
  if (!Array.isArray(rows)) throw new BenchError('invalid', 'rows 须为数组');
  if (rows.length > max) throw new BenchError('limit', `一次最多 ${max} 行（收到 ${rows.length} 行）`);
  const byName = new Map(ds.columns.map((c) => [c.name, c]));
  const errs: string[] = [], out: CheckedRow[] = [];
  let total = 0, bytes = 0;
  const push = (m: string) => { total++; if (errs.length < 50) errs.push(m); };
  rows.forEach((row, i) => {
    const at = `第 ${i + 1} 行`;
    if (!isObj(row)) { push(`${at}：须为对象`); return; }
    for (const k of Object.keys(row)) if (!byName.has(k)) push(`${at}：数据集 ${ds.name} 没有列 ${k.slice(0, 60)}`);
    const cols: string[] = [], vals: (string | number | null)[] = [];
    for (const c of ds.columns) {
      const given = Object.prototype.hasOwnProperty.call(row, c.name);
      if (!given && mode === 'partial' && !c.required) continue;
      const r = coerceValue(c.type, given ? row[c.name] : null);
      if ('error' in r) { push(`${at} 列 ${c.name}：${r.error}`); continue; }
      if (r.value === null && c.required) { push(`${at} 列 ${c.name}：必填`); continue; }
      // 表单提交限定取值（列定义带 values 时）：写错一个键，按取值汇总的块就会漏掉这一行
      if (opts.enforceValues === true && r.value !== null && c.values !== undefined && !valueKeyMatches(c.values, c.type, r.value)) { push(`${at} 列 ${c.name}：只能是 ${Object.keys(c.values).join('、')} 之一`); continue; }
      cols.push(c.name); vals.push(r.value);
      bytes += cellBytes(r.value);
    }
    out.push({ cols, vals });
  });
  if (ds.key.length) {
    const seen = new Map<string, number>();
    out.forEach((r, i) => {
      const k = JSON.stringify(ds.key.map((kc) => r.vals[r.cols.indexOf(kc)]));
      if (seen.has(k)) push(`第 ${i + 1} 行：主键和第 ${seen.get(k)! + 1} 行重复`);
      else seen.set(k, i);
    });
  }
  if (total) throw new BenchError('invalid', `有 ${total} 处不合格，整批未写入`, total > errs.length ? [...errs, `……只列前 ${errs.length} 条`] : errs);
  if (bytes > maxBytes) throw new BenchError('limit', `这次写入有 ${mb(bytes)}，超过一次写入的上限 ${mb(maxBytes)}，整批未写入`);
  return out;
}


/**
 * 报告清单系统数据集 _reports 的结论、下一步两列每列最多合并几条论断（#1197 复评非阻断建议）。
 * 原先按台里最大的论断条数展开，一份报告上百条论断时每次渲染、轮询重取、导出、行详情的 SQL 长度和耗时都线性变长；
 * 现在展开条数封顶，超出的在列末标「；……（共 N 条）」，全文看报告本身。
 */
export const REPORT_LIST_CLAIMS_MAX = 20;
/**
 * _reports 的取数子查询（纯函数，测试直接量它的长度）：maxClaims 是台里最大的论断条数，展开条数取它和上限的小者。
 * 只用两种库都认的写法：LIMIT 1 OFFSET k 逐条取、|| 连、COALESCE / NULLIF / CASE、CAST(… AS TEXT)；不用 group_concat、instr
 */
export function reportListSource(maxClaims: number): string {
  const expand = Math.max(1, Math.min(Math.floor(maxClaims) || 1, REPORT_LIST_CLAIMS_MAX));
  const truncates = maxClaims > REPORT_LIST_CLAIMS_MAX;
  // 某一类论断按论断键的序号用「；」连起来；一条都没有是 NULL（NULL || x 两种库都是 NULL）；超过上限的标出共几条
  const joined = (kind: 'conclusion' | 'next-step') => {
    const of = `FROM bs_report_claims c WHERE c.report_id = r.id AND c.kind = '${kind}'`;
    const nth = (k: number) => `(SELECT c.text ${of} ORDER BY length(c.claim_key), c.claim_key LIMIT 1 OFFSET ${k})`;
    const parts = [`COALESCE(${nth(0)}, '')`, ...Array.from({ length: expand - 1 }, (_, i) => `COALESCE('；' || ${nth(i + 1)}, '')`)];
    if (truncates) parts.push(`CASE WHEN (SELECT COUNT(*) ${of}) > ${REPORT_LIST_CLAIMS_MAX} THEN '；……（共 ' || CAST((SELECT COUNT(*) ${of}) AS TEXT) || ' 条）' ELSE '' END`);
    return `NULLIF(${parts.join(' || ')}, '')`;
  };
  return `SELECT r.id AS rid, r.id AS c_id, r.dimension_id AS c_dimension, r.subject AS c_subject,
          substr(r.subject, 1, length(r.subject) - length(ltrim(r.subject, 'abcdefghijklmnopqrstuvwxyz0123456789-'))) AS c_layer,
          ${joined('conclusion')} AS c_conclusion,
          ${joined('next-step')} AS c_next_step,
          r.producer_kind AS c_producer_kind, r.created_at AS c_created_at, (SELECT n.id FROM bs_reports n WHERE n.supersedes = r.id) AS c_superseded_by
        FROM bs_reports r`;
}

export class BenchStoreCore {
  readonly slug: string;
  private conn: Conn;
  private kit: BenchSqlKit;
  private emit: (c: BenchChange) => void;
  private chain: Promise<unknown> = Promise.resolve();
  private pending: BenchChange[] = [];
  private closed = false;
  private budgetMs = 0;
  private caps: BenchCaps;
  private rowImages: RowImageRetention;
  private primaryPath?: string;
  /** #1015 物理清理保留期（毫秒；null=通道停用）：从 BenchHost 递进来，本文件不直接读环境变量 */
  private retirePurgeAfterMs: number | null;

  constructor(slug: string, conn: Conn, kit: BenchSqlKit, emit: (c: BenchChange) => void, caps: BenchCaps, primaryPath?: string, retirePurgeAfterMs: number | null = null, rowImages: RowImageRetention = DEFAULT_ROW_IMAGE_RETENTION) {
    this.slug = slug; this.conn = conn; this.kit = kit; this.emit = emit; this.caps = caps; this.primaryPath = primaryPath; this.retirePurgeAfterMs = retirePurgeAfterMs; this.rowImages = rowImages;
  }

  private sqlType(t: string): string {
    const hit = this.kit.types.find(([k]) => k === t);
    if (!hit) throw new BenchError('invalid', `不认识的列类型 ${String(t).slice(0, 40)}`);
    return hit[1];
  }
  /** 扫描守卫：把筛选条件包一层，让长时间的扫描中途能停（见 db.ts 的 scanGuard） */
  private guard = (cond: string | null): string | null => (this.kit.scanGuard ? fill(this.kit.scanGuard, { cond: cond ?? '1' }) : cond);

  /**
   * 给 fn 里发起的那一次读写定时限（毫秒；0 是不限）。时限从轮到它开始跑的那一刻算，排队的时间不算。
   * fn 要同步地调到这个台的某个操作（它们都是一进来就排队），时限就是在排队的那一刻记下的。
   */
  withBudget<T>(ms: number, fn: () => Promise<T>): Promise<T> {
    this.budgetMs = ms;
    try { return fn(); } finally { this.budgetMs = 0; }
  }

  /** 这个台的读写排成一队。已经关掉的句柄一律拒绝：台被删了或库被关了之后，手里还拿着旧句柄的调用方要重新取 */
  private serial<T>(fn: () => Promise<T>, verifyFile = true): Promise<T> {
    if (this.closed) return Promise.reject(new BenchError('conflict', `台库 ${this.slug} 已经关闭，重新取一次再用`));
    const budget = this.budgetMs;
    const run = async () => {
      if (verifyFile) this.conn.setDeadline(budget > 0 ? performance.now() + budget : Infinity, budget);
      try {
        if (verifyFile) this.conn.assertCurrentFile();
        return await fn();
      } catch (e) { throw asBenchError(e); } finally { if (verifyFile) this.conn.setDeadline(Infinity, 0); }
    };
    const r = this.chain.then(run, run);
    this.chain = r.catch(() => undefined);
    return r;
  }
  private tx<T>(fn: () => Promise<T>, fence?: MainStoreFence): Promise<T> {
    return this.serial(async () => {
      if (fence !== undefined) {
        if (!this.primaryPath || this.conn.dialect !== 'sqlite') throw new BenchError('unsupported', '台库未配置跨库提交围栏');
        this.conn.attachPrimary(this.primaryPath);
      }
      try {
        // SQLite 对附着数据库一并取写锁。本事务只改 main（台库），主库 authority 只读。
        await this.conn.begin();
        this.pending = [];
        let r: T;
        try {
          if (fence !== undefined) await this.checkMainFence(fence);
          r = await fn();
          if (fence?.expiresAt !== undefined && Date.now() >= fence.expiresAt) throw new BenchError('conflict', '授予已到期，重新判定后再提交');
          this.conn.assertCurrentFile();
          this.conn.check('提交之前');
          await this.conn.commit();
        } catch (e) {
          await this.conn.rollback();
          this.pending = [];
          // 延迟建表可能随事务回滚（SQLite 撤销建表和守卫），下一次重新建：三张延迟建的表都要清，
          // 否则同一连接的下一次写入会跳过建表、去访问不存在的表
          this.reportsReady = false;
          this.reviewReady = false;
          this.rowImagesReady = false;
          if (!(e instanceof BenchError) && /unique|duplicate/i.test(String((e as Error)?.message ?? ''))) throw new BenchError('conflict', '主键重复：已有同主键的行');
          throw e;
        }
        const fired = this.pending; this.pending = [];
        for (const c of fired) { try { this.emit(c); } catch { /* 通知失败不影响已提交的写入 */ } }
        return r;
      } finally {
        if (fence !== undefined) this.conn.detachPrimary();
      }
    });
  }

  private async checkMainFence(fence: MainStoreFence): Promise<void> {
    const row = (await this.conn.all('SELECT revision FROM authority.bench_storage_fence WHERE id = 1'))[0];
    const registered = (await this.conn.all('SELECT identity FROM authority.bench_storage_identities WHERE slug = ?', [this.slug]))[0];
    if (!row || Number(row.revision) !== fence.revision || !registered) throw new BenchError('conflict', '台登记或主库授权已改变，重新判定后再提交');
    const bound = await this.meta('bench_identity');
    if (bound && registered.identity !== bound) throw new BenchError('conflict', '台库属于另一代登记，拒绝提交');
    if (!bound) await this.setMeta('bench_identity', String(registered.identity));
  }

  /** 建好固定的几张表；库比这份代码新就拒绝打开（旧代码不认识新结构，不碰它） */
  async init(): Promise<void> {
    await this.serial(async () => {
      const mine = this.kit.schemaVersion;
      await this.conn.begin();
      try {
        await this.conn.run(this.kit.schema[0]);
        const v = await this.meta('schema_version');
        if (v !== null && Number(v) > mine) throw new BenchError('unsupported', `台库 ${this.slug} 的结构是第 ${v} 版，比这份代码认识的第 ${mine} 版新，不打开`);
        if (v === null || Number(v) === 1) {
          for (const sql of this.kit.schema.slice(1)) await this.conn.run(sql);
          try { await this.conn.all('SELECT data_bytes FROM bs_datasets WHERE 1 = 0'); }
          catch (e) { throw new BenchError('unsupported', '原台库结构不符，缺少数据集固定列，未升级', [], e); }
          for (const sql of this.kit.datasetLifecycleSchema) await this.conn.run(sql);
          // #1287 评审必改 1：真正的第 1 版旧库没有 description 列（CREATE IF NOT EXISTS 在已存在的表上不生效），
          // 改名成 bs_dataset_catalog 后必须补这一列，否则下面的试读会「no such column」、旧库打不开。
          await this.ensureDatasetDescriptionColumn();
          for (const row of await this.conn.all('SELECT name FROM bs_dataset_catalog')) {
            await this.conn.run("INSERT INTO bs_dataset_lifecycle (name, dataset_id, revision, state) VALUES (?, ?, 1, 'active')", [row.name, randomUUID()]);
          }
          await this.setMeta('dataset_generation', randomUUID());
          await this.setMeta('bench_slug', this.slug);
          // 发布事务必须从升级提交的瞬间即受保护，包括还没生成过报告的台。
          await this.ensureReports();
          await this.setMeta('schema_version', String(mine));
        } else if (Number(v) === 2) {
          // #1287 第 2 版 → 第 3 版：只加 description 列（NOT NULL DEFAULT ''），旧行内容一个字节不改。
          await this.ensureDatasetDescriptionColumn();
          if (!(await this.meta('dataset_generation')) || await this.meta('bench_slug') !== this.slug) {
            throw new BenchError('unsupported', '台库结构或数据集恢复代次不受支持');
          }
          await this.setMeta('schema_version', String(mine));
        } else if (Number(v) !== mine || !(await this.meta('dataset_generation')) || await this.meta('bench_slug') !== this.slug) {
          throw new BenchError('unsupported', '台库结构或数据集恢复代次不受支持');
        }
        await this.conn.run(this.kit.bindingOperationSchema);
        // #1456：行级前像表是附加的表（同 bs_vars）：开库不建，第一次记前像时由 ensureRowImages 建表、装守卫。
        // 这样 main 档不记前像时台库结构和第 3 版固定表清单逐字一样，不记前像的台库不多出一张空表
        // #994 路线 B：清旧表的窄规则守卫每次开库都跑一遍（CREATE IF NOT EXISTS / CREATE OR REPLACE），
        // 这样第 3 版及更早的存量台库打开后也带守卫；只加守卫，不动清旧的 DELETE。
        for (const sql of this.kit.retentionGuards) await this.conn.run(sql);
        // #994：三张只插入的记录表同样每次开库补守护（放在 bindingOperationSchema 之后，三张表此时都在）
        for (const sql of this.kit.ledgerGuards) await this.conn.run(sql);
        await this.upgradeReportGuards();
        // bs_vars 是附加的表：开库不建，有没有由 hasVars 现查，第一次写由 ensureVars 建
        // 版本号对得上，结构也要对得上：固定的几张表各试读一遍该有的列
        for (const probe of this.kit.probes) {
          try { await this.conn.all(probe); } catch (e) { throw new BenchError('unsupported', `台库 ${this.slug} 的结构和这份代码不符，不打开`, [], e); }
        }
        await this.conn.commit();
      } catch (e) { await this.conn.rollback(); throw e; }
    });
  }
  /** 存量台库上装着上一版报告守护的，换成现在的（和开库在同一个事务里）；没装、已是新版、认不出的都不动——认不出的由只读核账报出来 */
  private async upgradeReportGuards(): Promise<void> {
    for (const g of this.kit.reportGuardUpgrades) {
      const have = (await this.conn.all(this.kit.reportGuardInstalled, [g.name]))[0];
      if (!have || normalizeDefinition(String(have.sql)) !== normalizeDefinition(g.from)) continue;
      await this.conn.run(`DROP TRIGGER ${g.name}`);
      await this.conn.run(g.to);
    }
  }
  /** #1287：bs_dataset_catalog 上没有 description 列就补上（新建库建表就带，这里只对旧库生效） */
  private async ensureDatasetDescriptionColumn(): Promise<void> {
    const has = await this.conn.all(this.kit.datasetDescriptionExists);
    if (has.length) return;
    for (const sql of this.kit.datasetDescriptionSchema) await this.conn.run(sql);
  }

  private async meta(k: string): Promise<string | null> {
    const r = await this.conn.all('SELECT v FROM bs_meta WHERE k = ?', [k]);
    return r.length ? String(r[0].v) : null;
  }
  private async setMeta(k: string, v: string): Promise<void> {
    if (!(await this.conn.run('UPDATE bs_meta SET v = ? WHERE k = ?', [v, k]))) await this.conn.run('INSERT INTO bs_meta (k, v) VALUES (?, ?)', [k, v]);
  }
  private async recordChangeRow(kind: string, target: string, from: number, to: number, c: { actor: string; at: number; note: string }): Promise<void> {
    await this.conn.run('INSERT INTO bs_changes (kind, target, from_version, to_version, actor, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)', [kind, target, from, to, c.actor, c.note, c.at]);
    const max = await this.conn.all('SELECT MAX(id) AS m FROM bs_changes');
    await this.conn.run('DELETE FROM bs_changes WHERE id <= ?', [Number(max[0].m ?? 0) - BENCH_LIMITS.changeLog]);
  }
  private async change(kind: string, target: string, from: number, to: number, c: { actor: string; at: number; note: string }): Promise<void> {
    await this.recordChangeRow(kind, target, from, to, c);
    this.pending.push({ kind, bench: this.slug, target, from, to, actor: c.actor, at: c.at });
  }

  // —— 数据集 ——
  private async load(): Promise<Map<string, DatasetDef>> {
    const rows = await this.conn.all("SELECT d.* FROM bs_dataset_catalog d JOIN bs_dataset_lifecycle l ON l.name = d.name WHERE l.state = 'active' ORDER BY d.name");
    return new Map(rows.map((r) => [String(r.name), {
      name: String(r.name), title: String(r.title), description: String(r.description ?? ''), version: Number(r.version), columns: JSON.parse(String(r.columns)), key: JSON.parse(String(r.key_cols)),
      row_count: Number(r.row_count), data_bytes: Number(r.data_bytes), created_at: Number(r.created_at), updated_at: Number(r.updated_at), updated_by: String(r.updated_by),
    } as DatasetDef]));
  }
  /**
   * 系统数据集（#1118 第 2 项「报告清单不再手填」）：_reports，一份正式报告一行，由报告表现算、只读。
   * 结论取这份报告 conclusion 类论断的正文（多条按论断键顺序用「；」连起来）；层取事物标识冒号前的前缀（entry、ptype、item…）；
   * next_step 取 next-step 类论断，取法同结论（统筹 2026-12-01 定）；维度没声明这一类的为空。superseded_by 是被哪一份更正了（链头为空）。试算（dry_run）不写报告表，自然不进来。
   * 台里还没有报告表时是一份空的同形数据集（视图可以先配好）。只给视图取数、表格导出与行详情用，且都要读者有本台的报告读权限（opts.reports）；
   * 不进 dataset_list / dataset_query、报告绑定、写入口和表单。
   * 只用两种库都认的写法（#1197 评审 R3）：层用 ltrim 去掉事物种类的字符（SUBJECT_RE 限定为 a-z0-9-）、再按长度差截取，不用 instr；
   * 多条论断按论断键的序号逐条取（同一类前缀相同，先比长度再比文本就是数字顺序，#1197 复评 N1：第 10 条不排到第 2 条前）（LIMIT 1 OFFSET k）用 || 连，不用 group_concat。条数取现有报告里最多的论断数（claim_count），所以不会截断。
   */
  private async withSystem(defs: Map<string, DatasetDef>): Promise<Map<string, DatasetDef>> {
    // 结论、下一步每列最多合并 REPORT_LIST_CLAIMS_MAX 条（#1197 复评非阻断建议）：多出来的在末尾标「……（共 N 条）」，全文看报告本身
    const col = (name: string, type: 'integer' | 'text', label: string) => ({ name, type, label, required: false });
    const has = await this.hasReports();
    const most = has ? Math.max(1, Number((await this.conn.all('SELECT MAX(claim_count) AS n FROM bs_reports'))[0]?.n ?? 0)) : 1;
    const source = has
      ? reportListSource(most)
      : 'SELECT NULL AS rid, NULL AS c_id, NULL AS c_dimension, NULL AS c_subject, NULL AS c_layer, NULL AS c_conclusion, NULL AS c_next_step, NULL AS c_producer_kind, NULL AS c_created_at, NULL AS c_superseded_by WHERE 1 = 0';
    const out = new Map(defs);
    out.set(REPORT_LIST_DATASET, {
      name: REPORT_LIST_DATASET, title: '报告清单（系统）', description: '', version: 1, key: ['id'], row_count: 0, data_bytes: 0, created_at: 0, updated_at: 0, updated_by: 'system',
      columns: [col('id', 'integer', '报告编号'), col('dimension', 'text', '维度'), col('subject', 'text', '事物'), col('layer', 'text', '层'), col('conclusion', 'text', '结论'), col('next_step', 'text', '下一步'),
        col('producer_kind', 'text', '产出方'), col('created_at', 'integer', '生成时间（毫秒）'), col('superseded_by', 'integer', '被哪一份更正')],
      source,
    });
    return out;
  }
  /** 要改已有行的操作（替换、按主键改、删、退回快照、表单）：带来源列的数据集一律不收，只能经公共区的写入口追加 */
  /**
   * #1247 S1 写前引用守卫：把这一批要写的行里、带 ref 声明的列逐个核一遍——
   * 目标数据集必须在、目标列必须在、每个值都必须在目标列里找得到一行，且那一行满足 ref.require 的等值条件。
   * 在写入事务内、真正 INSERT/UPDATE 之前调；不合规整批拒绝（409 conflict），details 里逐条点名第几行第几列缺了什么，不落半条。
   * 没有声明 ref 的数据集在这里一行 SQL 都不会跑，行为与改动前完全一致。
   */
  private async checkRefs(ds: DatasetDef, rows: { cols: string[]; vals: (string | number | null)[] }[], keyVals?: { column: string; value: string | number | null }[]): Promise<void> {
    const refs = ds.columns.filter((c): c is ColumnDef & { ref: ColumnRef } => c.ref !== undefined);
    if (!refs.length) return;
    const defs = await this.load(), errs: string[] = [];
    // 每一行单独记「这一行为什么不行」：details 里要带行号，收尾才拼得出来（评审必改 4）
    const rowMiss = new Map<number, string[]>();
    const note = (row: number | null, msg: string) => {
      if (row === null) { errs.push(msg); return; }
      const a = rowMiss.get(row) ?? [];
      a.push(msg);
      rowMiss.set(row, a);
    };
    const badCols = new Set<string>();
    const missedVals = new Map<string, Set<string>>();
    for (const col of refs) {
      // 这一批要写的值：append/replace/upsert/restore 整批都在 rows 里；按主键改单格时只有 keyVals 给的那一格
      const want: { v: string | number | null; row: number | null }[] = [];
      rows.forEach((r, i) => { const at = r.cols.indexOf(col.name); if (at >= 0) want.push({ v: r.vals[at], row: i }); });
      if (keyVals) for (const kv of keyVals) if (kv.column === col.name) want.push({ v: kv.value, row: null });
      // #1247 评审 R1 第③条：这一批根本没给这一列的值（全空），就不构成引用关系，不必要求目标存在——
      // 否则目标一退役，引用它的数据集连「只写别的列」都写不了。
      if (!want.some((w) => w.v !== null)) continue;
      const target = defs.get(col.ref.dataset);
      const describe = `列 ${col.name} 引用 ${col.ref.dataset}.${col.ref.column}`;
      if (!target) { badCols.add(col.name); errs.push(`${describe}：目标数据集不存在`); continue; }
      if (!target.columns.some((x) => x.name === col.ref.column)) { badCols.add(col.name); errs.push(`${describe}：目标数据集里没有列 ${col.ref.column}`); continue; }
      const req = Object.entries(col.ref.require ?? {});
      const missing = req.map(([n]) => n).filter((n) => !target.columns.some((x) => x.name === n));
      if (missing.length) { badCols.add(col.name); errs.push(`${describe}：要求列 ${missing.join('、')} 不在目标数据集里`); continue; }
      const seen = new Set<string>();
      const missed = new Set<string>();
      missedVals.set(col.name, missed);
      const tbl = physTable(target.name);
      let n = 0;
      for (const { v, row } of want) {
        if (v === null) continue; // 可空列写空值不算引用
        const key = String(v);
        if (seen.has(key)) continue;
        seen.add(key);
        if ((n++ & 63) === 0) this.conn.check('核对引用的目标行');
        const cond = [`${physCol(col.ref.column)} = ?`, ...req.map(([k]) => `${physCol(k)} = ?`)].join(' AND ');
        const hit = await this.conn.all(`SELECT 1 AS x FROM ${tbl} WHERE ${cond} LIMIT 1`, [v, ...req.map(([, x]) => x)]);
        if (!hit.length) {
          missed.add(key);
          note(row, `${describe}：找不到 ${col.ref.column} = ${key.slice(0, 60)}${req.length ? ` 且 ${req.map(([k, x]) => `${k} = ${x}`).join('、')}` : ''} 的那一行`);
        }
      }
    }
    // 同组引用要落到**同一条记录**上：与 verifyRefGroups 同口径，单条合并 WHERE 核目标表里是否存在一行同时满足
    // 组内各非空列的值以及各自 require（不逐列 LIMIT 1 比 rid，否则目标列不唯一时会误拒非首行的合规记录）。
    const groups = new Map<string, (ColumnDef & { ref: ColumnRef })[]>();
    for (const c of refs) if (c.ref.group) { const g = groups.get(c.ref.group) ?? []; g.push(c); groups.set(c.ref.group, g); }
    let gn = 0;
    for (const [g, cs] of groups) {
      const target = defs.get(cs[0].ref.dataset);
      if (!target) continue; // 目标不存在上面已经报过
      const has = (name: string) => target.columns.some((x) => x.name === name);
      const tgtTbl = physTable(target.name);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const set: { c: ColumnDef & { ref: ColumnRef }; v: string | number }[] = [];
        for (const c of cs) {
          const at = r.cols.indexOf(c.name);
          if (at < 0) continue;
          const v = r.vals[at];
          if (v === null) continue; // 可空列写空值：不参与
          if (badCols.has(c.name) || missedVals.get(c.name)?.has(String(v))) continue; // 缺列或单列已未命中，不重复查 SQL / 不重复报组错
          const req = Object.entries(c.ref.require ?? {});
          if (!has(c.ref.column) || req.some(([k]) => !has(k))) continue; // 兜底防缺列 SQL 错
          set.push({ c, v });
        }
        if (set.length < 2) continue; // 这一批这一行有效命中不足两列，不判
        if ((gn++ & 63) === 0) this.conn.check('核对引用组');
        const conds: string[] = [], vals: (string | number)[] = [];
        for (const { c, v } of set) {
          const req = Object.entries(c.ref.require ?? {});
          conds.push(`${physCol(c.ref.column)} = ?`, ...req.map(([k]) => `${physCol(k)} = ?`));
          vals.push(v, ...req.map(([, x]) => x));
        }
        const hit = await this.conn.all(`SELECT 1 AS x FROM ${tgtTbl} WHERE ${conds.join(' AND ')} LIMIT 1`, vals);
        if (!hit.length) {
          const shown = set.map(({ c, v }) => `${c.name} = ${String(v).slice(0, 40)}`);
          note(i, `引用组 ${g}：${shown.join('、')} 必须指同一行，现在指的不是同一行`);
        }
      }
    }
    // 行号拼进 details（评审必改 4：注释说要点名第几行，details 里就得有）
    for (const [row, msgs] of [...rowMiss].sort((a, b) => a[0] - b[0])) errs.push(`第 ${row + 1} 行：${msgs.join('；')}`);
    if (errs.length) throw new BenchError('conflict', `有 ${errs.length} 处引用不合格，整批未写入`, errs.slice(0, 50));
  }

  /**
   * 改已有行（按主键更新、改单格）之后，按**写后的整行**核「同组引用落同一行」：这两个入口只带一部分列，
   * 只看带来的值比不出组里是否一致（#1247 守护补全）。在写入事务里、写完之后调，不合格整笔回滚。
   * 只核这次动到了组内某一列的组（与组无关的修改照旧，不回头查旧引用）；组里非空值不足两个不比（和新增行的空值口径一致）。
   * 口径和整行写入一样：要有一行同时对上组里各列的值，并且满足这些列各自的 require。
   */
  private async verifyRefGroups(ds: DatasetDef, writes: { key: (string | number | null)[]; cols: string[]; row: number | null }[]): Promise<void> {
    const groups = new Map<string, (ColumnDef & { ref: ColumnRef })[]>();
    for (const c of ds.columns) if (c.ref?.group) { const g = groups.get(c.ref.group) ?? []; g.push(c as ColumnDef & { ref: ColumnRef }); groups.set(c.ref.group, g); }
    if (!groups.size) return;
    const defs = await this.load(), tbl = physTable(ds.name), where = ds.key.map((k) => `${physCol(k)} = ?`).join(' AND ');
    const errs: string[] = [];
    let n = 0;
    for (const w of writes) {
      for (const [g, cs] of groups) {
        if (!cs.some((c) => w.cols.includes(c.name))) continue;
        if ((n++ & 63) === 0) this.conn.check('按写后整行核对引用组');
        const now = (await this.conn.all(`SELECT ${cs.map((c, i) => `${physCol(c.name)} AS v${i}`).join(', ')} FROM ${tbl} WHERE ${where}`, w.key))[0];
        if (!now) continue;
        const set = cs.map((c, i) => ({ c, v: now[`v${i}`] as string | number | null })).filter((x) => x.v !== null && x.v !== undefined);
        if (set.length < 2) continue;
        const target = defs.get(set[0].c.ref.dataset);
        const has = (name: string) => Boolean(target?.columns.some((x) => x.name === name));
        const conds: string[] = [], vals: (string | number | null)[] = [];
        let broken = !target;
        for (const { c, v } of set) {
          const req = Object.entries(c.ref.require ?? {});
          if (!has(c.ref.column) || req.some(([k]) => !has(k))) { broken = true; break; }
          conds.push(`${physCol(c.ref.column)} = ?`, ...req.map(([k]) => `${physCol(k)} = ?`));
          vals.push(v, ...req.map(([, x]) => x));
        }
        const hit = broken ? [] : await this.conn.all(`SELECT 1 AS x FROM ${physTable(target!.name)} WHERE ${conds.join(' AND ')} LIMIT 1`, vals);
        if (hit.length) continue;
        const shown = set.map(({ c, v }) => `${c.name} = ${String(v).slice(0, 40)}`).join('、');
        errs.push(`${w.row === null ? '' : `第 ${w.row + 1} 行：`}引用组 ${g}：${shown} 必须指同一行，写完之后指的不是同一行`);
      }
    }
    if (errs.length) throw new BenchError('conflict', `有 ${errs.length} 处引用不合格，整批未写入`, errs.slice(0, 50));
  }

  /**
   * #1248 S1 跨行谱系守卫：**在写入事务内、写完这一批之后**把整表扫一遍再核——
   * ① kind 必须是 original / derived / copy 之一；② 非 original 行必须给 origin，且指向本数据集里已存在的一行；
   * ③ 声明了 sha256 列时，copy 行给的摘要必须与它那张原件一致（原件那一行自己的摘要）。
   * 写完再核（评审 R2）：只核这一批给的行看不出「改完之后整表是否自洽」，所以按最终状态核。
   * 不合规整批拒绝（409 conflict），details 逐条点名哪一行哪一列；不落半条。没有声明 lineage 的数据集在这里一行 SQL 都不跑。
   */
  private async verifyLineage(ds: DatasetDef): Promise<void> {
    const kindCol = ds.columns.find((c) => c.lineage === 'kind'), originCol = ds.columns.find((c) => c.lineage === 'origin'), shaCol = ds.columns.find((c) => c.lineage === 'sha256');
    if (!kindCol || !originCol) return;
    if (!ds.key.length) throw new BenchError('unsupported', `数据集 ${ds.name} 声明了谱系但没有主键，无法指向原件那一行`);
    const tbl = physTable(ds.name), keyCol = ds.key[0];
    const KINDS: LineageKind[] = ['original', 'derived', 'copy'];
    // 先把整表读进内存：一条行的角色、指向谁、摘要各是什么。两列 + 主键，按单集上限是可控的
    const rows: { key: unknown; kind: unknown; origin: unknown; sha: unknown }[] = [];
    const cols = [physCol(keyCol), physCol(kindCol.name), physCol(originCol.name)];
    if (shaCol) cols.push(physCol(shaCol.name));
    let n = 0;
    await this.conn.scan(`SELECT ${cols.join(', ')} FROM ${tbl}`, [], (r) => {
      if ((n++ & 1023) === 0) this.conn.check('核对谱系');
      rows.push({ key: r[physCol(keyCol)], kind: r[physCol(kindCol.name)], origin: r[physCol(originCol.name)], sha: shaCol ? r[physCol(shaCol.name)] : undefined });
    });
    const byKey = new Map<string, { kind: unknown; sha: unknown }>();
    for (const r of rows) if (r.key !== null && r.key !== undefined) byKey.set(String(r.key), { kind: r.kind, sha: r.sha });
    const errs: string[] = [];
    let seen = 0;
    for (const r of rows) {
      if ((seen++ & 1023) === 0) this.conn.check('核对谱系');
      const who = `${keyCol} = ${String(r.key).slice(0, 40)}`;
      if (!KINDS.includes(r.kind as LineageKind)) { errs.push(`${who}（${kindCol.name}）：须为 ${KINDS.join(' / ')} 之一，是 ${JSON.stringify(r.kind).slice(0, 40)}`); continue; }
      // 摘要的格式：有值就必须是 64 位十六进制（评审 R2：两边都写 'x' 曾经能过）
      if (shaCol) {
        const mine = r.sha === undefined || r.sha === null || r.sha === '' ? undefined : String(r.sha);
        if (mine !== undefined && !/^[0-9a-f]{64}$/i.test(mine)) { errs.push(`${who}（${shaCol.name}）：摘要须为 64 位十六进制`); continue; }
      }
      const hasOrigin = r.origin !== undefined && r.origin !== null && r.origin !== '';
      // 原件可以不写 origin；写了就要核——留着一条指向不存在行的 origin，比空着更容易误导后面读的人
      if (!hasOrigin) {
        if (r.kind !== 'original') errs.push(`${who}（${originCol.name}）：${String(r.kind)} 行必须指向原件那一行的 ${keyCol}`);
        continue;
      }
      if (String(r.origin) === String(r.key)) { errs.push(`${who}（${originCol.name}）：不能指向自己`); continue; }
      const parent = byKey.get(String(r.origin));
      if (!parent) { errs.push(`${who}（${originCol.name}）：本数据集里没有 ${keyCol} = ${String(r.origin).slice(0, 60)} 的那一行`); continue; }
      if (r.kind === 'original') continue; // 原件的 origin 只做存在性核对，不要求父行也是原件
      if (parent.kind !== 'original') { errs.push(`${who}（${originCol.name}）：只能指向原件（original）行，${String(r.origin).slice(0, 60)} 是 ${JSON.stringify(parent.kind).slice(0, 20)}`); continue; }
      if (r.kind === 'copy' && shaCol) {
        // 空值不参与比对（评审 R2：null 与字符串 'null' 曾经能对上）
        const mine = r.sha === undefined || r.sha === null || r.sha === '' ? undefined : String(r.sha);
        const theirs = parent.sha === undefined || parent.sha === null || parent.sha === '' ? undefined : String(parent.sha);
        if (mine === undefined) { errs.push(`${who}（${shaCol.name}）：副本必须写内容摘要，用来和原件比对`); continue; }
        if (theirs === undefined) { errs.push(`${who}（${shaCol.name}）：原件 ${String(r.origin).slice(0, 60)} 没有摘要，无法比对`); continue; }
        if (mine !== theirs) errs.push(`${who}（${shaCol.name}）：副本的摘要与原件 ${String(r.origin).slice(0, 60)} 不一致`);
      }
    }
    if (errs.length) throw new BenchError('conflict', `有 ${errs.length} 处谱系不合格，整批未写入`, errs.slice(0, 50));
  }
  private async needOpen(name: string, what: string): Promise<DatasetDef> {
    const ds = await this.need(name);
    if (hasProvenance(ds)) throw new BenchError('unsupported', `数据集 ${ds.name} 是公共区的，只能追加（${what}不收）`);
    return ds;
  }
  /** 公共区对账用：这个数据集里有几行是凭这个写授权写的（_grant 列；不带来源列的数据集返回 0） */
  grantRows(name: string, grant: string) {
    return this.serial(async () => {
      const ds = await this.need(name);
      if (!hasProvenance(ds)) return 0;
      if (typeof grant !== 'string' || !PROV_TEXT_RE.test(grant)) throw new BenchError('invalid', '写授权号须为 1～128 个可见 ASCII 字符');
      return Number((await this.conn.all(`SELECT COUNT(*) AS n FROM ${physTable(ds.name)} WHERE ${physCol('_grant')} = ?`, [grant]))[0].n);
    });
  }
  private async need(name: string): Promise<DatasetDef> {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw new BenchError('invalid', '数据集名写法不对');
    const ds = (await this.load()).get(name);
    if (!ds) {
      await this.rejectRetired(name);
      throw new BenchError('not_found', '没有数据集 ' + name);
    }
    return ds;
  }
  /** 位置占满时怎么说：占了多少、怎么腾，点名现在就能删的空表 */
  private async fullText(slots: { limit: number; used: number; retired: number }): Promise<string> {
    const by = await this.usedBy();
    const defs = [...(await this.load()).values()], alikes = alikeGroups(defs);
    const empty = defs.filter((d) => d.row_count === 0 && !hasProvenance(d) && !Object.hasOwn(by, d.name)).map((d) => d.name);
    return `数据集个数已到上限 ${slots.limit}${slots.retired ? `（在用 ${slots.used - slots.retired}、已退役 ${slots.retired}，退役的也占位置）` : ''}，建不了新的。`
      + '先删掉不用的（要有删除权限，数据集管理页上标着哪些没有视图在用），或者把数据并进已有的数据集'
      + (empty.length ? `。空着、也没有视图和别的数据集在用的：${empty.slice(0, 10).join('、')}${empty.length > 10 ? ` 等 ${empty.length} 个` : ''}` : '')
      + (alikes.length ? `。列几乎一样、口径也一样的话可以并成一张的：${alikes.slice(0, 3).map((g) => `${g.slice(0, 3).join('、')}${g.length > 3 ? ` 等 ${g.length} 个` : ''}`).join('；')}` : '');
  }
  private async rejectRetired(name: string): Promise<void> {
    if ((await this.conn.all("SELECT name FROM bs_dataset_lifecycle WHERE name = ? AND state = 'retired'", [name])).length) {
      throw new BenchError('conflict', '这个数据集已退役');
    }
  }
  datasets(): Promise<DatasetDef[]> { return this.serial(async () => [...(await this.load()).values()]); }
  /** 已退役的数据集（元数据，不含行）：退役页面「已退役数据集」用。什么时候、谁、为什么退的取最近一次退役的回执；没有回执的（老数据）回 null */
  retiredDatasets(): Promise<{ name: string; title: string; row_count: number; data_bytes: number; revision: number; retired_at: number | null; retired_by: string | null; reason: string | null }[]> {
    return this.serial(async () => (await this.conn.all(`SELECT d.name, d.title, d.row_count, d.data_bytes, l.revision, o.at, o.actor, o.reason FROM bs_dataset_catalog d JOIN bs_dataset_lifecycle l ON l.name = d.name
      LEFT JOIN bs_dataset_operations o ON o.operation_id = (SELECT x.operation_id FROM bs_dataset_operations x WHERE x.dataset_id = l.dataset_id AND x.action = 'retire' ORDER BY x.at DESC LIMIT 1)
      WHERE l.state = 'retired' ORDER BY d.name`))
      .map(r => ({ name: String(r.name), title: String(r.title), row_count: Number(r.row_count), data_bytes: Number(r.data_bytes), revision: Number(r.revision),
        retired_at: r.at === null ? null : Number(r.at), retired_by: r.actor === null ? null : String(r.actor), reason: r.reason === null ? null : String(r.reason) })));
  }
  /**
   * 退役预检：和退役时的引用检查是同一套规则，但不抛错、逐条列出。读不出来的现行报告槽也算一条阻断（解析失败继续阻断退役）。
   * 公共区数据集首版不退役，也在这里说明。恢复预检（数据集已退役）references 为空。
   * pointed_by 是有引用列指着它的别的数据集：不拦退役，只拦删除（#1247），由删除预检列出来。
   */
  datasetPrecheck(name: string): Promise<{ context: DatasetContext; title: string; rows: number; bytes: number; public_area: boolean; references: { kind: 'view' | 'report'; view?: string; block?: number; dimension?: string; reason?: string }[]; pointed_by: string[] }> {
    return this.serial(async () => {
      const stamp = await this.datasetStamp(name);
      const context: DatasetContext = { ...stamp, viewRevision: await this.revisionOf('view_revision'), bindingRevision: await this.revisionOf('binding_revision') };
      const meta = (await this.conn.all('SELECT title, columns, row_count, data_bytes FROM bs_dataset_catalog WHERE name = ?', [name]))[0];
      if (!meta) throw new BenchError('not_found', '没有这个数据集');
      const references: { kind: 'view' | 'report'; view?: string; block?: number; dimension?: string; reason?: string }[] = [];
      if (stamp.state === 'active') {
        const doc = await this.currentViewDoc();
        for (const v of doc?.views ?? []) v.blocks.forEach((b, i) => { if (blockDatasets(b).includes(name)) references.push({ kind: 'view', view: v.key, block: i }); });
        const rows = await this.conn.all(`SELECT b.dimension_id, b.slots FROM bs_report_bindings b
          WHERE b.version = (SELECT MAX(m.version) FROM bs_report_bindings m WHERE m.dimension_id = b.dimension_id)
          AND NOT EXISTS (SELECT 1 FROM bs_report_binding_stops s WHERE s.dimension_id = b.dimension_id AND s.version = b.version)`);
        for (const row of rows) {
          try {
            const slots = await this.reportSlotsFor(doc, JSON.parse(String(row.slots)));
            if (Object.values(slots).some(s => s.dataset === name)) references.push({ kind: 'report', dimension: String(row.dimension_id) });
          } catch { references.push({ kind: 'report', dimension: String(row.dimension_id), reason: 'unresolvable' }); }
        }
      }
      return { context, title: String(meta.title), rows: Number(meta.row_count), bytes: Number(meta.data_bytes), public_area: hasProvenance({ columns: JSON.parse(String(meta.columns)) }), references, pointed_by: await this.pointedBy(name) };
    });
  }
  /** 每个数据集里指向别的数据集的列（#1247 的 ref），退役的也算：恢复后照样要指得到 */
  private async refColumns(): Promise<{ from: string; col: string; to: string }[]> {
    return (await this.conn.all('SELECT name, columns FROM bs_dataset_catalog ORDER BY name')).flatMap((r) =>
      (JSON.parse(String(r.columns)) as ColumnDef[]).flatMap((c) => (c.ref ? [{ from: String(r.name), col: c.name, to: c.ref.dataset }] : [])));
  }
  /** 有引用列指着它的别的数据集（指着自己的随表一起删，不算） */
  private async pointedBy(name: string): Promise<string[]> {
    return [...new Set((await this.refColumns()).filter((r) => r.to === name && r.from !== name).map((r) => r.from))];
  }
  /** 占了几个位置：退役的也占，只有删除才让它变少 */
  private async slots(): Promise<{ limit: number; used: number; retired: number }> {
    const count = async (sql: string) => Number((await this.conn.all(sql))[0].n);
    return { limit: BENCH_LIMITS.datasets, used: await count('SELECT COUNT(*) AS n FROM bs_dataset_catalog'),
      retired: await count("SELECT COUNT(*) AS n FROM bs_dataset_catalog d JOIN bs_dataset_lifecycle l ON l.name = d.name WHERE l.state = 'retired'") };
  }
  /** 每一版视图用到哪些数据集、各在哪几个视图里（按标题）。存进去的版本不再变，翻过一次就记住 */
  private readonly viewUses = new Map<number, Map<string, string[]>>();
  private async usesOf(version: number): Promise<Map<string, string[]>> {
    const known = this.viewUses.get(version);
    if (known) return known;
    const uses = new Map<string, string[]>();
    for (const v of (await this.viewDoc(version)).doc.views ?? []) for (const b of v.blocks) for (const name of blockDatasets(b)) {
      const titles = uses.get(name) ?? [], title = v.title || v.key;
      if (!titles.includes(title)) uses.set(name, [...titles, title]);
    }
    this.viewUses.set(version, uses);
    return uses;
  }
  /** 谁在用：现行视图（按标题，用着就退役、删除不了）、有引用列指着它的别的数据集（指着就删不了）。不在 by 里的就是都没用到 */
  private async usedBy(): Promise<Record<string, { views: string[]; datasets: string[] }>> {
    const by: Record<string, { views: string[]; datasets: string[] }> = {}, active = await this.activeVersion();
    if (active) for (const [name, views] of await this.usesOf(active)) by[name] = { views: [...views], datasets: [] };
    for (const r of await this.refColumns()) if (r.from !== r.to) {
      const at = Object.hasOwn(by, r.to) ? by[r.to] : (by[r.to] = { views: [], datasets: [] });
      if (!at.datasets.includes(r.from)) at.datasets.push(r.from);
    }
    return by;
  }
  /**
   * 现在没人用的，以前哪一版视图最后用过它：version 是那一版，next 是它后面那一版（从它起不用了）；后来退回了更早的一版，就没有 next。
   * 视图只留最近若干版：from 是留着的最早一版的时间，更早的不知道；一版都没清过是 null。
   */
  private async usedBefore(by: Record<string, unknown>): Promise<UsedBefore> {
    const idle = new Set((await this.conn.all('SELECT name FROM bs_dataset_catalog')).map((r) => String(r.name)).filter((n) => !Object.hasOwn(by, n)));
    const kept = (await this.conn.all('SELECT version, at FROM bs_view_versions ORDER BY version DESC')).map((r) => ({ version: Number(r.version), at: Number(r.at) }));
    for (const v of this.viewUses.keys()) if (!kept.some((k) => k.version === v)) this.viewUses.delete(v);
    const active = await this.activeVersion(), last: UsedBefore['last'] = {}, first = kept.at(-1);
    for (const [i, k] of kept.entries()) {
      if (!idle.size) break;
      for (const [name, views] of await this.usesOf(k.version)) if (idle.delete(name)) last[name] = { ...k, views, next: k.version < active ? kept[i - 1] : null };
    }
    return { from: first && first.version > 1 ? first.at : null, last };
  }
  /** 数据集管理页：还有几个位置、每张表谁在用；没人用的，以前哪一版视图用过 */
  datasetUsage(): Promise<{ limit: number; used: number; retired: number; by: Record<string, { views: string[]; datasets: string[] }>; before: UsedBefore }> {
    return this.serial(async () => { const by = await this.usedBy(); return { ...(await this.slots()), by, before: await this.usedBefore(by) }; });
  }
  datasetStorageTotals(): Promise<{ datasets: number; rows: number; bytes: number }> {
    return this.serial(async () => {
      const row = (await this.conn.all('SELECT COUNT(*) AS datasets, COALESCE(SUM(row_count), 0) AS rows, COALESCE(SUM(data_bytes), 0) AS bytes FROM bs_dataset_catalog'))[0];
      return { datasets: Number(row.datasets), rows: Number(row.rows), bytes: Number(row.bytes) };
    });
  }

  /**
   * 建数据集，或改已有数据集的列定义。
   * 加列、改显示名、改必填随时可以（改成必填或设主键前核对现有行）；删列是破坏性的，先自动留快照；改列的类型不支持（新建一列，由写入方重写数据）。
   * 新定义里漏写的列就是要删的列：里面有数据就得在 opts.dropColumns 里点名，没点名整份不存。
   * 只想加一列、columns 里只写了新列的调用，以前会把旧列连数据一起删掉，应答里虽有 removed，但没人看。
   */
  /**
   * opts.provenance：建的是公共区的数据集（带来源列，只能经公共区的写入口追加）。只在新建时给；
   * 已有的数据集不能改成带来源列，带来源列的也不能改回去——改它的列定义时来源列自动保留，调用方不用给（也给不了）。
   */
  defineDataset(input: DatasetInput, ctx: WriteCtx, opts: { provenance?: boolean; dropColumns?: unknown } = {}) {
    return this.tx(async () => {
      const c = checkCtx(ctx), def = normalizeDataset(input), dropping = namedColumns(opts.dropColumns, 'drop_columns');
      const old = (await this.load()).get(def.name), tbl = physTable(def.name), idx = 'ux_' + tbl;
      if (!old && (await this.conn.all('SELECT name FROM bs_dataset_lifecycle WHERE name = ?', [def.name])).length) {
        throw new BenchError('conflict', '这个数据集已退役，原名称仍保留：要接着用，请有退役权限的人在数据集管理页恢复它；装的是别的东西，就换一个名称');
      }
      if (opts.provenance !== undefined && typeof opts.provenance !== 'boolean') throw new BenchError('invalid', 'provenance 须为布尔值');
      if (old && opts.provenance === true && !hasProvenance(old)) throw new BenchError('unsupported', `数据集 ${def.name} 已经存在且不带来源列，不能改成公共区的`);
      if (old && opts.provenance === false && hasProvenance(old)) throw new BenchError('unsupported', `数据集 ${def.name} 是公共区的，不能去掉来源列`);
      if ((!old && opts.provenance === true) || (old && hasProvenance(old))) def.columns = [...def.columns, ...SYSTEM_COLUMNS];
      if (!old) {
        const near = await this.nearlySame(def);
        await this.createDataset(def, c);
        return { name: def.name, version: 1, created: true, unchanged: false, added: def.columns.map((x) => x.name), removed: [] as string[], snapshot_id: undefined as number | undefined, ...near };
      }
      const oldBy = new Map(old.columns.map((x) => [x.name, x])), newBy = new Map(def.columns.map((x) => [x.name, x]));
      for (const x of def.columns) { const o = oldBy.get(x.name); if (o && o.type !== x.type) throw new BenchError('unsupported', `列 ${x.name} 的类型不能从 ${o.type} 改成 ${x.type}：新建一列，由写入方重写数据`); }
      const added = def.columns.filter((x) => !oldBy.has(x.name)), removed = old.columns.filter((x) => !newBy.has(x.name));
      const both = dropping.filter((n) => newBy.has(n));
      if (both.length) throw new BenchError('invalid', `drop_columns 里的 ${both.join('、')} 还写在 columns 里：要留就从 drop_columns 去掉，要删就从 columns 去掉`);
      const unsaid = old.row_count > 0 ? removed.filter((x) => !dropping.includes(x.name)) : [];
      if (unsaid.length) {
        const n = (await this.conn.all(`SELECT ${unsaid.map((x, i) => `COUNT(${physCol(x.name)}) AS c${i}`).join(', ')} FROM ${tbl}`))[0];
        const held = unsaid.map((x, i) => ({ name: x.name, n: Number(n['c' + i]) })).filter((x) => x.n > 0);
        if (held.length) {
          throw new BenchError('conflict', `没有存：columns 里少写了 ${held.slice(0, 5).map((x) => `${x.name}（${x.n} 行有值）`).join('、')}${held.length > 5 ? ` 等 ${held.length} 列` : ''}，照存会连数据一起删掉。`
            + '要留就写回 columns（columns 要写全部要留的列）；确实要删，把列名写进 drop_columns 再存一次，删前自动留快照');
        }
      }
      const keyChanged = JSON.stringify(old.key) !== JSON.stringify(def.key);
      // 更新时省略说明表示「不动」：沿用旧值，不因此清空、也不因此判成 changed
      const nextDescription = def.description === undefined ? (old.description ?? '') : def.description;
      if (!added.length && !removed.length && !keyChanged && old.title === def.title && (old.description ?? '') === nextDescription && JSON.stringify(old.columns) === JSON.stringify(def.columns)) {
        return { name: def.name, version: old.version, created: false, unchanged: true, added: [], removed: [], snapshot_id: undefined };
      }
      if (old.row_count > 0) {
        for (const x of added) if (x.required) throw new BenchError('invalid', `已有 ${old.row_count} 行数据，不能加必填列 ${x.name}：先加成可空，写完数据再改必填`);
        for (const x of def.columns) {
          const o = oldBy.get(x.name);
          if (o && x.required && !o.required) {
            const n = await this.conn.all(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ${physCol(x.name)} IS NULL`);
            if (Number(n[0].n) > 0) throw new BenchError('invalid', `列 ${x.name} 有 ${Number(n[0].n)} 行是空的，不能改成必填`);
          }
        }
      }
      let snapshotId: number | undefined;
      if (removed.length && old.row_count > 0) snapshotId = (await this.takeSnapshot(old, 'before-drop-column', c)).id;
      if (keyChanged) await this.conn.run(fill(this.kit.dropIndex, { index: idx }));
      for (const x of removed) await this.conn.run(fill(this.kit.dropColumn, { table: tbl, col: physCol(x.name) }));
      for (const x of added) await this.conn.run(fill(this.kit.addColumn, { table: tbl, col: physCol(x.name), type: this.sqlType(x.type) }));
      if (keyChanged && def.key.length) {
        const cols = def.key.map(physCol).join(', ');
        const dup = await this.conn.all(`SELECT COUNT(*) AS n FROM (SELECT 1 AS x FROM ${tbl} GROUP BY ${cols} HAVING COUNT(*) > 1) t`);
        if (Number(dup[0].n) > 0) throw new BenchError('conflict', `现有数据里有 ${Number(dup[0].n)} 组主键重复，不能把主键设成 ${def.key.join('、')}`);
        await this.conn.run(fill(this.kit.keyIndex, { index: idx, table: tbl, cols: def.key.map(physCol).join(', ') }));
      }
      const version = old.version + 1;
      await this.conn.run('UPDATE bs_dataset_catalog SET title = ?, description = ?, version = ?, columns = ?, key_cols = ?, updated_at = ?, updated_by = ? WHERE name = ?',
        [def.title, nextDescription, version, JSON.stringify(def.columns), JSON.stringify(def.key), c.at, c.actor, def.name]);
      await this.conn.run('INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [def.name, version, def.title, JSON.stringify(def.columns), JSON.stringify(def.key), c.actor, c.note, c.at]);
      // 列定义的历史只留最近若干版
      await this.conn.run('DELETE FROM bs_dataset_versions WHERE dataset = ? AND version <= ?', [def.name, version - BENCH_LIMITS.datasetVersions]);
      // 加了列、删了列，数据量跟着变：重量一遍
      if (added.length || removed.length) {
        const bytes = await this.account({ ...old, columns: def.columns });
        await this.conn.run('UPDATE bs_dataset_catalog SET data_bytes = ? WHERE name = ?', [bytes, def.name]);
      }
      await this.change('dataset.define', def.name, old.version, version, c);
      return { name: def.name, version, created: false, unchanged: false, added: added.map((x) => x.name), removed: removed.map((x) => x.name), snapshot_id: snapshotId };
    });
  }
  /**
   * 新建之前台里已经有的、列几乎一样的表（最像的 3 张，退役的也算）：多半是同一种东西又按月份、批次或站点拆了一张。
   * 只提示不拦——列一样、意思不一样的表是有的（两个站点的币种不同），该不该并由写的人看口径定。
   */
  private async nearlySame(def: { name: string; columns: ColumnDef[] }) {
    const rows = await this.conn.all('SELECT d.name, d.title, d.columns, d.key_cols, d.row_count, l.state FROM bs_dataset_catalog d JOIN bs_dataset_lifecycle l ON l.name = d.name WHERE d.name <> ? ORDER BY d.name', [def.name]);
    const similar = rows.flatMap((r) => {
      const m = alike(def.columns, JSON.parse(String(r.columns)));
      return m ? [{ name: String(r.name), title: String(r.title), key: JSON.parse(String(r.key_cols)) as string[], row_count: Number(r.row_count), same_columns: m.same, differ: m.differ, ...(r.state === 'retired' ? { retired: true as const } : {}) }] : [];
    }).sort((a, b) => b.same_columns / (b.same_columns + b.differ.length) - a.same_columns / (a.same_columns + a.differ.length)).slice(0, 3);
    return similar.length ? { similar, similar_note: SIMILAR_NOTE + (similar.some((x) => x.retired) ? '。标着 retired 的已经退役，要接着用先请有退役权限的人在数据集管理页恢复' : '') } : {};
  }
  /** 新建一个数据集：核名额，建物理表，记目录、生命周期、列定义第 1 版和变更。名字空不空由调用方先核（新建、找回各有各的说法） */
  private async createDataset(def: ReturnType<typeof normalizeDataset>, c: { actor: string; at: number; note: string }): Promise<void> {
    const tbl = physTable(def.name), slots = await this.slots();
    if (slots.used >= slots.limit) throw new BenchError('limit', await this.fullText(slots));
    await this.conn.run(fill(this.kit.createTable, { table: tbl, columns: def.columns.map((x) => `, ${physCol(x.name)} ${this.sqlType(x.type)}`).join('') }));
    if (def.key.length) await this.conn.run(fill(this.kit.keyIndex, { index: 'ux_' + tbl, table: tbl, cols: def.key.map(physCol).join(', ') }));
    await this.conn.run('INSERT INTO bs_dataset_catalog (name, title, description, version, columns, key_cols, row_count, data_bytes, created_at, updated_at, updated_by) VALUES (?, ?, ?, 1, ?, ?, 0, 0, ?, ?, ?)',
      [def.name, def.title, def.description ?? '', JSON.stringify(def.columns), JSON.stringify(def.key), c.at, c.at, c.actor]);
    await this.conn.run("INSERT INTO bs_dataset_lifecycle (name, dataset_id, revision, state) VALUES (?, ?, 1, 'active')", [def.name, randomUUID()]);
    await this.conn.run('INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)',
      [def.name, def.title, JSON.stringify(def.columns), JSON.stringify(def.key), c.actor, c.note, c.at]);
    await this.change('dataset.define', def.name, 0, 1, c);
  }
  /**
   * 只改数据集说明（#1287「编辑说明」）：页面不重发列定义，免得两个人先后保存时后到的把别人加的列删掉。
   * 一定要带自己看到的定义版本 base；版本变了就拒，不覆盖。内容没变不记新版本。
   */
  describeDataset(name: string, input: unknown, ctx: WriteCtx) {
    return this.tx(async () => {
      const c = checkCtx(ctx);
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new BenchError('invalid', '数据集名写法不对');
      if (!isObj(input) || Object.keys(input).some((k) => k !== 'description' && k !== 'base')) throw new BenchError('invalid', '只收 description 和 base 两项');
      const { description, base } = input as { description?: unknown; base?: unknown };
      if (typeof description !== 'string') throw new BenchError('invalid', '数据集说明须为文本');
      const next = description.trim();
      checkDescriptionLength(next);
      if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 1) throw new BenchError('invalid', 'base 须为你看到的定义版本号');
      const old = (await this.load()).get(name);
      if (!old) {
        if ((await this.conn.all('SELECT name FROM bs_dataset_lifecycle WHERE name = ?', [name])).length) throw new BenchError('conflict', '这个数据集已退役，不能改说明');
        throw new BenchError('not_found', '没有这个数据集');
      }
      if (old.version !== base) throw new BenchError('conflict', `数据集定义已经变了（现在是第 ${old.version} 版），请刷新后再改`);
      if ((old.description ?? '') === next) return { name, version: old.version, unchanged: true };
      const version = old.version + 1;
      await this.conn.run('UPDATE bs_dataset_catalog SET description = ?, version = ?, updated_at = ?, updated_by = ? WHERE name = ?', [next, version, c.at, c.actor, name]);
      await this.conn.run('INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [name, version, old.title, JSON.stringify(old.columns), JSON.stringify(old.key), c.actor, c.note, c.at]);
      await this.conn.run('DELETE FROM bs_dataset_versions WHERE dataset = ? AND version <= ?', [name, version - BENCH_LIMITS.datasetVersions]);
      await this.change('dataset.define', name, old.version, version, c);
      return { name, version, unchanged: false };
    });
  }
  private async datasetStamp(name: string): Promise<DatasetFence> {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw new BenchError('invalid', '数据集名写法不对');
    const stamp = await this.stampOf(name);
    if (!stamp) throw new BenchError('not_found', '没有这个数据集');
    return stamp;
  }
  private async stampOf(name: string): Promise<DatasetFence | undefined> {
    const row = (await this.conn.all('SELECT dataset_id, revision, state FROM bs_dataset_lifecycle WHERE name = ?', [name]))[0];
    const generation = await this.meta('dataset_generation');
    return row && generation ? { name, id: String(row.dataset_id), revision: Number(row.revision), generation, state: row.state as DatasetFence['state'] } : undefined;
  }
  private async revisionOf(key: 'view_revision' | 'binding_revision'): Promise<number> { return Number(await this.meta(key) ?? 0); }
  private async bumpRevision(key: 'view_revision' | 'binding_revision'): Promise<void> {
    await this.setMeta(key, String(await this.revisionOf(key) + 1));
  }
  datasetFence(name: string): Promise<DatasetContext> {
    return this.serial(async () => ({ ...await this.datasetStamp(name), viewRevision: await this.revisionOf('view_revision'), bindingRevision: await this.revisionOf('binding_revision') }));
  }
  private async assertDatasetFence(expected: DatasetFence): Promise<DatasetFence> {
    const actual = await this.datasetStamp(expected.name);
    if (canonical(actual) !== canonical(expected)) throw new BenchError('conflict', '数据集身份、修订或恢复代次已改变');
    return actual;
  }

  private async reportSlotsFor(doc: ViewDoc | null, slots: unknown): Promise<Record<string, ReportSource>> {
    if (!isObj(slots)) throw new BenchError('conflict', '现行报告绑定不完整，先改绑或停用');
    const result: Record<string, ReportSource> = Object.create(null);
    for (const [slot, locator] of Object.entries(slots)) {
      if (!isObj(locator) || typeof locator.view !== 'string' || typeof locator.block !== 'number' || !Number.isSafeInteger(locator.block) || locator.block < 0) {
        throw new BenchError('conflict', '现行报告槽不可解析，先改绑或停用');
      }
      const block = doc?.views.find(v => v.key === locator.view)?.blocks[locator.block];
      if (!block || !isObj(block.query) || typeof block.query.dataset !== 'string') throw new BenchError('conflict', '现行报告槽不可解析，先改绑或停用');
      if ((await this.datasetStamp(block.query.dataset)).state !== 'active') throw new BenchError('conflict', '现行报告槽的数据集已退役，先改绑或停用');
      result[slot] = { dataset: block.query.dataset, digest: sha256(canonical([block.type, block.query])) };
    }
    return result;
  }
  private async bindingReferences(doc: ViewDoc | null): Promise<Map<string, Record<string, ReportSource>>> {
    const rows = await this.conn.all(`SELECT b.dimension_id, b.slots FROM bs_report_bindings b
      WHERE b.version = (SELECT MAX(m.version) FROM bs_report_bindings m WHERE m.dimension_id = b.dimension_id)
      AND NOT EXISTS (SELECT 1 FROM bs_report_binding_stops s WHERE s.dimension_id = b.dimension_id AND s.version = b.version)`);
    const refs = new Map<string, Record<string, ReportSource>>();
    for (const row of rows) refs.set(String(row.dimension_id), await this.reportSlotsFor(doc, JSON.parse(String(row.slots))));
    return refs;
  }
  private async currentViewDoc(): Promise<ViewDoc | null> {
    const active = await this.activeVersion();
    return active ? (await this.viewDoc(active)).doc : null;
  }
  private bindingViewKey(dimension: string, version: number) { return 'report_binding_view:' + JSON.stringify([dimension, version]); }
  private async bindingWithView(binding: ReportBindingRow): Promise<ReportBindingRow> {
    const saved = await this.meta(this.bindingViewKey(binding.dimension_id, binding.version));
    if (saved === null) return binding; // 历史绑定未记录此字段，不伪造旧来源。
    const ref = JSON.parse(saved) as { view_version: number; view_sha256: string };
    if (!Number.isSafeInteger(ref.view_version) || ref.view_version < 1 || !/^[a-f0-9]{64}$/.test(ref.view_sha256)) throw new BenchError('invalid', '绑定版本的视图来源记录损坏');
    return { ...binding, view_version: ref.view_version, view_sha256: ref.view_sha256 };
  }
  private async stampBindingView(dimension: string, version: number, view: number, sha: string): Promise<void> {
    await this.setMeta(this.bindingViewKey(dimension, version), JSON.stringify({ view_version: view, view_sha256: sha }));
  }
  private async compatibleBindingCarry(next: ViewDoc): Promise<{ binding: ReportBindingRow; slots: unknown }[]> {
    if (!(await this.hasReports())) return [];
    const rows = await this.conn.all(`SELECT b.* FROM bs_report_bindings b WHERE b.version = (SELECT MAX(version) FROM bs_report_bindings WHERE dimension_id = b.dimension_id)
      AND NOT EXISTS (SELECT 1 FROM bs_report_binding_stops s WHERE s.dimension_id = b.dimension_id AND s.version = b.version)`);
    const before = await this.currentViewDoc(), defs = await this.load();
    const carries: { binding: ReportBindingRow; slots: unknown }[] = [], details: string[] = [];
    for (const row of rows) {
      const binding = reportBindingOf(row), checked = compatibleBindingSlots(before, next, binding.slots, defs);
      for (const e of checked.errors) details.push('绑定 ' + binding.dimension_id + ' 的数据槽 ' + e.slot + '：' + e.reason);
      carries.push({ binding, slots: checked.slots });
    }
    if (details.length) throw new BenchError('conflict', '改动影响现有报告绑定；保持视图及绑定原态', details);
    return carries;
  }
  private async carryBindings(carries: { binding: ReportBindingRow; slots: unknown }[], view: number, sha: string, c: WriteCtx): Promise<void> {
    for (const { binding, slots } of carries) {
      const version = binding.version + 1;
      await this.conn.run('INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [binding.dimension_id, version, binding.template_version, JSON.stringify(slots), c.actor, c.at]);
      await this.stampBindingView(binding.dimension_id, version, view, sha);
      await this.change('report.binding', binding.dimension_id, binding.version, version, { ...c, note: '随视图 v' + view + ' 自动沿用' });
    }
    if (carries.length) await this.bumpRevision('binding_revision');
  }
  private async assertReportSourcesUnchanged(next: ViewDoc): Promise<void> {
    const before = await this.bindingReferences(await this.currentViewDoc());
    const after = await this.bindingReferences(next);
    for (const [dimension, slots] of before) {
      if (canonical(slots) !== canonical(after.get(dimension))) throw new BenchError('conflict', '现行报告数据槽改了来源，先改绑或停用生成');
    }
  }
  private async assertNoDatasetReferences(name: string): Promise<void> {
    const doc = await this.currentViewDoc();
    for (const v of doc?.views ?? []) for (const b of v.blocks) {
      if (blockDatasets(b).includes(name)) throw new BenchError('conflict', '现行视图仍引用这个数据集');
    }
    for (const slots of (await this.bindingReferences(doc)).values()) if (Object.values(slots).some(source => source.dataset === name)) {
      throw new BenchError('conflict', '现行报告绑定仍引用这个数据集');
    }
  }

  /** 仅供已判权的站内确认服务调用。无主库锁、过期代次或旧上下文都不能写。 */
  datasetLifecycle(input: DatasetTransition, mainFence: MainStoreFence): Promise<DatasetFence> {
    if (!mainFence) return Promise.reject(new BenchError('unsupported', '退役和恢复要求主库判权围栏'));
    return this.tx(async () => {
      const { expected, operationId, action, actor, at } = input;
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      if (!expected || typeof operationId !== 'string' || !IDEM_RE.test(operationId) || !['retire', 'restore'].includes(action) || !reason || reason.length > 500 ||
        typeof actor !== 'string' || !actor || !Number.isSafeInteger(at)) throw new BenchError('invalid', '退役或恢复需要操作号、执行人和理由');
      const current = await this.datasetStamp(expected.name);
      if (current.generation !== expected.generation || current.id !== expected.id) throw new BenchError('conflict', '数据集身份或恢复代次已改变');
      const digest = sha256(canonical([expected, action, actor, reason]));
      const prior = (await this.conn.all('SELECT context_sha256, receipt FROM bs_dataset_operations WHERE operation_id = ?', [operationId]))[0];
      if (prior) {
        if (prior.context_sha256 !== digest) throw new BenchError('conflict', '操作号已用于不同的确认上下文');
        return JSON.parse(String(prior.receipt)) as DatasetFence;
      }
      const { viewRevision, bindingRevision, ...dataset } = expected;
      await this.assertDatasetFence(dataset);
      if (viewRevision !== await this.revisionOf('view_revision') || bindingRevision !== await this.revisionOf('binding_revision')) {
        throw new BenchError('conflict', '现行视图或报告绑定已改变，重新预检');
      }
      const metadata = (await this.conn.all('SELECT columns FROM bs_dataset_catalog WHERE name = ?', [current.name]))[0];
      if (hasProvenance({ columns: JSON.parse(String(metadata.columns)) })) throw new BenchError('unsupported', '首版不退役公共区数据集');
      const state = action === 'retire' ? 'retired' : 'active';
      if (current.state === state) throw new BenchError('conflict', '数据集已是该状态');
      if (action === 'retire') await this.assertNoDatasetReferences(current.name);
      const live = physTable(current.name), parked = 'retired_' + live;
      await this.conn.run('ALTER TABLE ' + (action === 'retire' ? live + ' RENAME TO ' + parked : parked + ' RENAME TO ' + live));
      const next = { ...current, state, revision: current.revision + 1 } as DatasetFence;
      await this.conn.run('UPDATE bs_dataset_lifecycle SET state = ?, revision = ? WHERE name = ?', [state, next.revision, next.name]);
      await this.conn.run('INSERT INTO bs_dataset_operations (operation_id, generation, dataset_id, actor, action, context_sha256, reason, at, receipt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [operationId, next.generation, next.id, actor, action, digest, reason, at, JSON.stringify(next)]);
      await this.change('dataset.' + action, next.name, current.revision, next.revision, { actor, at, note: reason });
      return next;
    }, mainFence);
  }

  /** 按操作号只读查已提交的生命周期回执（#1015 应答丢失兜底）：不烧票、不改库，返回提交时点与提交态而非当前态。 */
  datasetLifecycleReceipt(operationId: string): Promise<DatasetLifecycleReceipt | null> {
    return this.serial(async () => {
      if (typeof operationId !== 'string' || !IDEM_RE.test(operationId)) throw new BenchError('invalid', '操作号写法不对');
      const row = (await this.conn.all('SELECT operation_id, generation, actor, action, reason, at, receipt FROM bs_dataset_operations WHERE operation_id = ?', [operationId]))[0];
      if (!row) return null;
      const parsed = JSON.parse(String(row.receipt)) as DatasetFence;
      const action = String(row.action);
      if ((action !== 'retire' && action !== 'restore') || typeof parsed?.name !== 'string' || (parsed.state !== 'active' && parsed.state !== 'retired') || !Number.isSafeInteger(parsed.revision)) {
        throw new BenchError('internal', '历史操作回执格式损坏');
      }
      const generation = await this.meta('dataset_generation');
      return {
        operation_id: String(row.operation_id),
        dataset: parsed.name,
        action,
        actor: String(row.actor),
        reason: String(row.reason),
        at: Number(row.at),
        state: parsed.state,
        revision: parsed.revision,
        current_generation: !!generation && String(row.generation) === generation,
      };
    });
  }

  /** 列定义的历史版本（新的在前） */
  datasetVersions(name: string) {
    return this.serial(async () => {
      await this.need(name);
      const rows = await this.conn.all('SELECT version, title, columns, key_cols, author, note, at FROM bs_dataset_versions WHERE dataset = ? ORDER BY version DESC', [name]);
      return rows.map((r) => ({ version: Number(r.version), title: String(r.title), columns: JSON.parse(String(r.columns)) as ColumnDef[], key: JSON.parse(String(r.key_cols)) as string[], author: String(r.author), note: String(r.note), at: Number(r.at) }));
    });
  }

  // —— 写入 ——
  /**
   * 幂等和写入记录：同一个人、同键同内容返回原结果，同键不同内容拒绝；记录只存摘要。
   * 键按写的人隔开：别人用过的键，对这个人等于没用过——不会拿到别人那次写入的结果，也不会从「键已用在另一份内容上」看出别人写过什么。
   * 存进 idem_key 列的是「写的人 + 换行 + 键」（键只收可见 ASCII，不含换行，拼出来不会和别人的撞）。
   */
  private async logged(ds: DatasetDef, op: string, payload: unknown, ctx: WriteCtx, fn: (c: { actor: string; at: number; note: string }) => Promise<WriteResult>): Promise<WriteResult> {
    const c = checkCtx(ctx);
    const rollback = ctx.rollback === true;
    if (rollback && ((op !== 'append' && op !== 'upsert') || hasProvenance(ds))) {
      throw new BenchError('unsupported', '可回滚写入只支持普通数据集的追加和按主键更新');
    }
    const body = sha256(canonical(rollback ? [ds.name, op, payload, true] : [ds.name, op, payload]));
    const scopedKey = ctx.idemKey ? `${ctx.idemActor ?? c.actor}\n${ctx.idemKey}` : null;
    if (scopedKey) {
      const prev = await this.conn.all('SELECT id, dataset, op, body_sha256, result FROM bs_writes WHERE idem_key = ?', [scopedKey]);
      if (prev.length) {
        if (prev[0].body_sha256 !== body) throw new BenchError('conflict', '这个幂等键已经用在另一份内容上');
        // 重放：什么都没再写。插入、更新、删除的行数都是 0（不能一边说 inserted 1 一边说 duplicate）；第一次分配的主键照旧带回
        const { undo_fence: _fence, ...first } = JSON.parse(String(prev[0].result)) as WriteResult & { undo_fence?: DatasetFence };
        first.write_id = Number(prev[0].id);
        return { ...first, ...(first.inserted !== undefined ? { inserted: 0 } : {}), ...(first.updated !== undefined ? { updated: 0 } : {}), ...(first.deleted !== undefined ? { deleted: 0 } : {}), duplicate: true };
      }
    }
    const point = rollback ? await this.takeWriteRollbackSnapshot(ds, c) : undefined;
    // #1456 第一片：追加和按主键更新在同一个事务里记下被改行的旧值（前像），挂到本次 bs_writes.id 上；写失败时随事务一起回滚
    const captured = op === 'append' || op === 'upsert' ? await this.captureRowImages(ds, op, payload) : undefined;
    const res = await fn(c);
    const images = captured ?? (res as WriteResult & { row_images?: RowImage[] }).row_images;
    delete (res as WriteResult & { row_images?: RowImage[] }).row_images;
    const n = await this.conn.all(`SELECT COUNT(*) AS n FROM ${physTable(ds.name)}`);
    res.row_count = Number(n[0].n);
    if (res.row_count > BENCH_LIMITS.rows) throw new BenchError('limit', `数据集 ${ds.name} 写入后有 ${res.row_count} 行，超过上限 ${BENCH_LIMITS.rows}，整批未写入`);
    res.data_bytes = await this.account(ds);
    await this.conn.run('UPDATE bs_dataset_catalog SET row_count = ?, data_bytes = ?, updated_at = ?, updated_by = ? WHERE name = ?', [res.row_count, res.data_bytes, c.at, c.actor, ds.name]);
    if (point) {
      if (res.row_count > WRITE_ROLLBACK_LIMITS.rows || res.data_bytes > WRITE_ROLLBACK_LIMITS.bytes) {
        throw new BenchError('limit', '写入后的数据集超过可回滚写入预算，整批未写入');
      }
      await this.assertDatasetFence(point.fence);
      res.snapshot_id = point.id;
      res.rollback = true;
      res.rollback_note = `写前快照 #${point.id}。数据集再次写入后，本退回点失效`;
    }
    // 写的人给的那一句说明跟着写入记录走，「最近写入」里看得到。以前只核了长度，哪里都没存
    if (c.note) res.note = c.note;
    // RETURNING id：和快照取编号同一写法，两种库都认（conn.run 的返回里没有自增号）
    const undoFence = await this.datasetStamp(ds.name);
    const w = await this.conn.all('INSERT INTO bs_writes (dataset, op, idem_key, body_sha256, row_count, actor, at, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      [ds.name, op, scopedKey, body, res.rows, c.actor, c.at, JSON.stringify({ ...res, undo_fence: undoFence })]);
    res.write_id = Number(w[0].id);
    await this.saveRowImages(images, Number(w[0].id), res);
    const max = await this.conn.all('SELECT MAX(id) AS m FROM bs_writes');
    const floor = Number(max[0].m ?? 0) - BENCH_LIMITS.writeLog;
    await this.conn.run('DELETE FROM bs_writes WHERE id <= ?', [floor]);
    await this.pruneRowImages(floor);
    if (op === 'undo') {
      const changeNote = `撤销批次 #${String(res.undo_of)}：${res.note ?? c.note}`;
      await this.recordChangeRow('data.undo', ds.name, ds.version, ds.version, { ...c, note: changeNote });
      this.pending.push({ kind: 'data.undo', bench: this.slug, target: ds.name, from: ds.version, to: ds.version, actor: c.actor, at: c.at, note: changeNote, undo_of: res.undo_of, write_id: res.write_id });
    } else {
      this.pending.push({ kind: `data.${op}`, bench: this.slug, target: ds.name, from: ds.version, to: ds.version, actor: c.actor, at: c.at });
    }
    return res;
  }
  /**
   * #1456 第一片：写之前读出这批会动到的行的旧值。append 新插入的行前像为 null、记下调用方给的主键；
   * 主键由服务端自增分配的那些行在这里还没有号，写入完成后按应答里的 ids 补记（见 saveRowImages）。
   * upsert 按主键查已有行，查不到的是插入新行。只读不写，和后面的写入在同一个事务里。
   * 未配置保留时返回 undefined：这次写入没有逐行退回点。
   */
  private async captureRowImages(ds: DatasetDef, op: string, payload: unknown): Promise<RowImage[] | undefined> {
    if (this.rowImages.writes === null || !Array.isArray(payload) || !ds.key.length) return undefined;
    const tbl = physTable(ds.name), cols = ds.columns.map((x) => physCol(x.name)).join(', ');
    const out: RowImage[] = [];
    for (const item of payload) {
      if (!isObj(item)) continue;
      const r = item as Record<string, unknown>;
      const key = ds.key.map((k) => {
        const value = coerceValue(ds.columns.find((c) => c.name === k)!.type, r[k]);
        return 'error' in value ? null : value.value;
      });
      if (key.some((v) => v === null)) continue;
      const where = ds.key.map((k) => physCol(k) + ' = ?').join(' AND ');
      const hit = op === 'upsert' ? await this.conn.all(`SELECT ${cols} FROM ${tbl} WHERE ${where}`, key as (string | number)[]) : [];
      out.push({ op, key, row: hit.length ? (Object.values(hit[0]) as unknown[]) : null, seq: out.length });
    }
    return out;
  }

  /**
   * 第一次记前像时才建 bs_row_images，并在同一个事务里装上它的两条守卫（整行不改、拒覆盖）。
   * 附加的表，不升结构版本：开库不建，第 3 版固定表清单不变（vars-store-test 守这条契约）；旧代码不碰多出来的表，回退后照样能开。
   * 调用方已经在 serial / tx 里（一次只做一件事），建表失败则这次写入整体回滚，不留没有守卫的表。
   * 标记在提交前就置真：所以 tx 回滚时必须把它清掉（见 tx 的 catch），否则回滚撤销了表、下一次却跳过建表
   */
  private async ensureRowImages(): Promise<void> {
    if (this.rowImagesReady) return;
    for (const sql of this.kit.rowImagesSchema) await this.conn.run(sql);
    for (const sql of this.kit.rowImagesGuards) await this.conn.run(sql);
    this.rowImagesReady = true;
  }

  /** 把前像挂到本次写入上；一行一条。单批超限就整批不记，不留半截 */
  private async saveRowImages(images: RowImage[] | undefined, writeId: number, res?: WriteResult): Promise<void> {
    if (this.rowImages.writes === null) return;
    // 追加时主键由服务端分配的行：写之前没有号，现在按应答里带回来的号补记（前像是「之前没有这一行」）
    const list = [...(images ?? [])];
    // 应答里的 ids 是服务端分配的号，顺序与这批里没给主键的行一致；主键列序和 images 相同
    for (const id of res?.ids ?? []) list.push({ op: res?.op ?? 'append', key: [id], row: null, seq: list.length });
    if (!list.length) return;
    const bytes = list.reduce((n, x) => n + Buffer.byteLength(JSON.stringify([x.key, x.row])), 0);
    if (bytes > ROW_IMAGE_LIMITS.bytesPerWrite) return;
    // 确定这一批要记了才建表：前像超限整批不记、或配成 off 的台库，始终不多出这张表
    await this.ensureRowImages();
    for (const x of list) {
      await this.conn.run('INSERT INTO bs_row_images (write_id, seq, op, key, row) VALUES (?, ?, ?, ?, ?)', [writeId, x.seq, x.op, JSON.stringify(x.key), JSON.stringify(x.row)]);
    }
  }

  /** 前像跟 bs_writes 同寿命：写入记录被清旧的，前像一起清（按 write_id 成批删，不做逐行判断） */
  private async pruneRowImages(writeFloor: number): Promise<void> {
    if (this.rowImages.writes === null || !this.rowImagesReady) return;
    await this.conn.run('DELETE FROM bs_row_images WHERE write_id <= ?', [writeFloor]);
    await this.conn.run('DELETE FROM bs_row_images WHERE write_id <= (SELECT COALESCE(MAX(id), 0) FROM bs_writes) - ?', [this.rowImages.writes]);
  }

  /** 量这个数据集现在占多少字节（一次扫描；算法和 cellBytes 是同一个，octet_length 两种库都有） */
  private async measure(ds: Pick<DatasetDef, 'name' | 'columns'>): Promise<number> {
    const parts = ds.columns.map((c) => {
      const col = physCol(c.name);
      return c.type === 'text' || c.type === 'date' || c.type === 'datetime' ? `COALESCE(octet_length(${col}), 1)` : `CASE WHEN ${col} IS NULL THEN 1 ELSE 8 END`;
    });
    const r = await this.conn.all(`SELECT COALESCE(SUM(${parts.join(' + ')}), 0) AS n FROM ${physTable(ds.name)}`);
    return Number(r[0].n);
  }
  /**
   * 写完之后量一遍并卡上限：单个数据集、这个台的在用数据合计。超了抛错，由事务整批回滚。
   * 只拦「变大」的写入：已经超了的（上限后来调小了）还能删行、换成更小的一份，不会被卡死。
   */
  private async account(ds: Pick<DatasetDef, 'name' | 'columns' | 'data_bytes'>): Promise<number> {
    const bytes = await this.measure(ds);
    if (bytes <= ds.data_bytes) return bytes;
    if (bytes > this.caps.datasetBytes) throw new BenchError('limit', `数据集 ${ds.name} 写入后有 ${mb(bytes)}，超过单个数据集的上限 ${mb(this.caps.datasetBytes)}，整批未写入`);
    const others = Number((await this.conn.all('SELECT COALESCE(SUM(data_bytes), 0) AS n FROM bs_dataset_catalog WHERE name <> ?', [ds.name]))[0].n);
    if (others + bytes > this.caps.storeBytes) throw new BenchError('limit', `这个台的数据写入后合计 ${mb(others + bytes)}，超过单台的上限 ${mb(this.caps.storeBytes)}，整批未写入`);
    return bytes;
  }
  private async insert(ds: DatasetDef, rows: CheckedRow[]): Promise<void> {
    const tbl = physTable(ds.name);
    let n = 0;
    for (const r of rows) {
      if ((n++ & 63) === 0) this.conn.check(`写第 ${n} 行之前`); // 行与行之间看时限
      await this.conn.run(`INSERT INTO ${tbl} (${r.cols.map(physCol).join(', ')}) VALUES (${r.cols.map(() => '?').join(', ')})`, r.vals);
    }
  }
  /**
   * 给数据集留一份快照。内容和这个数据集最近的一份快照一样就不再存，返回那一份的编号（reused）：
   * 快照个数有上限、旧的先清，不改变数据的操作不该把还用得上的那几份挤掉。
   * 最近一次整份替换留下的那一份（上一代）不参与淘汰：替换之后又删了多少次行，替换前的数据都还退得回去，直到下一次整份替换。
   *
   * 行不读进服务的内存：先逐行扫一遍只算摘要（过一行丢一行），不重复才在库里直接从数据集的表复制到快照的表。
   * 每行存成按列次序排的 JSON 数组；列定义和主键放在快照的头里。
   */
  private async takeWriteRollbackSnapshot(ds: DatasetDef, c: { actor: string; at: number }): Promise<{ id: number; fence: DatasetFence }> {
    if (ds.row_count > WRITE_ROLLBACK_LIMITS.rows || ds.data_bytes > WRITE_ROLLBACK_LIMITS.bytes) {
      throw new BenchError('limit', '数据集超过可回滚写入预算，整批未写入');
    }
    const held = await this.clearVoidWriteSnapshots(ds.name);
    if (held.length >= WRITE_ROLLBACK_LIMITS.perBench) {
      throw new BenchError('limit', `写前快照名额已满，整批未写入：这个台最多同时给 ${WRITE_ROLLBACK_LIMITS.perBench} 个数据集留着写前的样子，现在留着的是 ${held.join('、')}。`
        + '其中一个再写一次或者退回去，就腾出一个；这一批去掉 rollback 也写得进去，只是没有退回点');
    }
    const current = await this.datasetStamp(ds.name);
    // logged updates the catalogue once. Its existing trigger increments this revision.
    const fence = { ...current, revision: current.revision + 1 };
    const { id } = await this.takeSnapshot(ds, WRITE_ROLLBACK_REASON, c, { writeFence: fence });
    return { id, fence };
  }

  /**
   * 清掉已经作废的写前快照，回还退得回去的是哪几个数据集的。数据集在那一批之后又变过（再写、退回、改列、退役、删掉重建），围栏就对不上了：
   * 修订号只加不减，删掉重建的换了编号，对不上的不会再对上，留着只占名额，后面的写入反而没有地方留退回点。
   * writing 是这一批要写的：它先前那一份，写成了就作废，一起清。只动写前快照，别的原因留的一份不碰；都在写入的那个事务里，没写成就全回来。
   */
  private async clearVoidWriteSnapshots(writing: string): Promise<string[]> {
    const held: string[] = [];
    for (const s of await this.conn.all('SELECT id, dataset, content FROM bs_snapshots WHERE reason = ? ORDER BY id', [WRITE_ROLLBACK_REASON])) {
      const name = String(s.dataset), stamp = name === writing ? undefined : await this.stampOf(name);
      if (stamp && this.writeSnapshotMatches(String(s.content), stamp)) held.push(name);
      else await this.deleteSnapshot(Number(s.id));
    }
    return held;
  }
  /** 删一份快照，连同它的行 */
  private async deleteSnapshot(id: number): Promise<void> {
    await this.conn.run('DELETE FROM bs_snapshot_rows WHERE snapshot_id = ?', [id]);
    await this.conn.run('DELETE FROM bs_snapshots WHERE id = ?', [id]);
  }

  /**
   * 留一份快照，内容和上一份一样就沿用上一份。protect：清旧时跳过的那一份；writeFence：写前快照的围栏；
   * dropped：删除前留的，另记名称、说明、谁在什么时候删的，找回时照它建。快照建好就不许改内容，所以得这时候写；带了它就总是新留一份。
   */
  private async takeSnapshot(ds: DatasetDef, reason: string, c: { actor: string; at: number }, { protect, writeFence, dropped }: { protect?: number; writeFence?: DatasetFence; dropped?: boolean } = {}): Promise<{ id: number; reused: boolean }> {
    const tbl = physTable(ds.name), rowExpr = fill(this.kit.snapshotRow, { cols: ds.columns.map((x) => physCol(x.name)).join(', ') });
    const record: DropRecord | undefined = dropped ? { title: ds.title, description: ds.description ?? '', by: c.actor, at: c.at } : undefined;
    const head = JSON.stringify({ columns: ds.columns, key: ds.key, ...(writeFence ? { writeFence } : {}), ...(record ? { dropped: record } : {}) });
    let bytes = Buffer.byteLength(head);
    const h = createHash('sha256').update(head, 'utf8');
    let n = 0;
    await this.conn.scan(`SELECT ${rowExpr} AS r FROM ${tbl} ORDER BY rid`, [], (r) => {
      if ((n++ & 1023) === 0) this.conn.check('留快照的中途');
      const row = String(r.r);
      if (writeFence) {
        bytes += 1 + Buffer.byteLength(row);
        if (n > WRITE_ROLLBACK_LIMITS.rows || bytes > WRITE_ROLLBACK_LIMITS.bytes) {
          throw new BenchError('limit', '写前快照超过可回滚写入预算，整批未写入');
        }
      }
      h.update('\n').update(row, 'utf8');
    });
    const sum = h.digest('hex');
    const last = await this.conn.all('SELECT id, reason, content_sha256 FROM bs_snapshots WHERE dataset = ? ORDER BY id DESC LIMIT 1', [ds.name]);
    if (!writeFence && last.length && last[0].reason !== WRITE_ROLLBACK_REASON && last[0].content_sha256 === sum) {
      // 沿用的这一份现在是「替换前的上一代」了：改记成替换留下的，它才受上面那条保护
      if (reason === 'replace' && last[0].reason !== 'replace') await this.conn.run('UPDATE bs_snapshots SET reason = ? WHERE id = ?', ['replace', Number(last[0].id)]);
      return { id: Number(last[0].id), reused: true };
    }
    const r = await this.conn.all('INSERT INTO bs_snapshots (dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      [ds.name, ds.version, reason, n, head, sum, c.actor, c.at]);
    const id = Number(r[0].id);
    await this.conn.run(`INSERT INTO bs_snapshot_rows (snapshot_id, seq, row) SELECT ?, rid, ${rowExpr} FROM ${tbl}`, [id]);
    if (writeFence) return { id, reused: false };
    const all = await this.conn.all('SELECT id, reason FROM bs_snapshots WHERE dataset = ? AND reason <> ? ORDER BY id DESC', [ds.name, WRITE_ROLLBACK_REASON]);
    const pinned = all.find((x) => x.reason === 'replace');
    const others = all.filter((x) => x !== pinned);
    // #1437：大集少留几份。行数过了 bigRows 的数据集每份快照都大，整份留 snapshots 份会把磁盘占满；只留 bigSnapshots 份
    // （上一代替换占一份时，其余的只剩 bigSnapshots - 1 份）。淘汰顺序不变：旧的先清。
    const keep = n > BENCH_LIMITS.bigRows ? BENCH_LIMITS.bigSnapshots : BENCH_LIMITS.snapshots;
    for (const x of others.slice(keep - (pinned ? 1 : 0))) {
      // protect：这一次正要读的那份（退回快照时的目标）。它这次不清，名额暂时多占一份，下一次留快照时收回
      if (Number(x.id) !== protect) await this.deleteSnapshot(Number(x.id));
    }
    return { id, reused: false };
  }

  /**
   * 整份替换以后整列变空的那几列：现在有值，这一份里一个值都没有。照原来的比例该有好几行有值的，多半是漏带了，不点名就整份不换：
   * 有过一个日更把三千多行的一列映射全写空了，看报表的人事后才发现。原来只有零星几行有值的是平常的事（今天的清单里没有人写备注，或者先写了两行样例），照换，写进应答。
   * 先看这一份：没有空着的列，就不用去数现有的。
   */
  private async emptiedBy(ds: DatasetDef, checked: CheckedRow[], allowed: string[]): Promise<EmptiedColumn[]> {
    const bare = ds.columns.filter((_, i) => !checked.some((r) => r.vals[i] !== null && r.vals[i] !== ''));
    if (!checked.length || !ds.row_count || !bare.length) return [];
    const n = (await this.conn.all(`SELECT ${bare.map((x, i) => `COUNT(${x.type === 'text' ? `NULLIF(${physCol(x.name)}, '')` : physCol(x.name)}) AS c${i}`).join(', ')} FROM ${physTable(ds.name)}`))[0];
    const emptied = bare.map((x, i) => ({ column: x.name, had: Number(n['c' + i]) })).filter((x) => x.had > 0);
    const lost = emptied.filter((x) => !allowed.includes(x.column) && x.had >= EMPTIED_MIN && x.had * checked.length >= EMPTIED_MIN * ds.row_count);
    if (lost.length) {
      throw new BenchError('conflict', `没有换：这一份里 ${lost.slice(0, 5).map((x) => `${x.column}（现在 ${x.had} 行有值）`).join('、')}${lost.length > 5 ? ` 等 ${lost.length} 列` : ''}一个值都没有，照换会把整列清空。`
        + '漏带了就补上再发；这次确实都是空的，把列名写进 empty_columns 再发，换之前自动留快照');
    }
    return emptied;
  }
  /** 整份替换：给全部行，原子切换；原来有数据就先留一份快照（上一代）。行可以给数组，也可以给原始字节（见 decodeInput）。opts.emptyColumns：这次确实整列都空的列（见 emptiedBy） */
  replace(name: string, input: unknown, ctx: WriteCtx, opts: { emptyColumns?: unknown } = {}) {
    return this.tx(async () => {
      const ds = await this.needOpen(name, '整份替换'), allowed = namedColumns(opts.emptyColumns, 'empty_columns');
      const odd = allowed.filter((n) => !ds.columns.some((x) => x.name === n));
      if (odd.length) throw new BenchError('invalid', `empty_columns 里的 ${odd.slice(0, 5).map((n) => n.slice(0, 60)).join('、')} 不是数据集 ${ds.name} 的列`);
      const rows = decodeInput(input, this.caps.replaceBytes), checked = checkRows(ds, rows, 'full', BENCH_LIMITS.rows, Math.min(this.caps.datasetBytes, this.caps.replaceBytes));
      return this.logged(ds, 'replace', rows, ctx, async (c) => {
        await this.checkRefs(ds, checked);
        const emptied = await this.emptiedBy(ds, checked, allowed);
        const snapshot_id = ds.row_count > 0 ? (await this.takeSnapshot(ds, 'replace', c)).id : undefined;
        await this.conn.run(`DELETE FROM ${physTable(ds.name)}`);
        await this.insert(ds, checked);
        await this.verifyLineage(ds);
        return { dataset: ds.name, op: 'replace', rows: checked.length, row_count: 0, snapshot_id, ...(snapshot_id === undefined ? { rollback: false, rollback_note: '本次写入没有退回点：写入前数据集是空的，没有留快照' } : { rollback: true }), ...(emptied.length ? { emptied } : {}) };
      });
    });
  }
  /** 只追加；有主键时和已有的行撞了就整批拒收 */
  append(name: string, input: unknown, ctx: WriteCtx) {
    return this.tx(() => this.appendIn(name, input, ctx));
  }
  /** 追加的本体；要在事务里调（append 和表单提交共用）。op 是写入记录里记的操作名：表单提交记成 form，和直接追加分得开 */
  private async appendIn(name: string, input: unknown, ctx: WriteCtx, op: 'append' | 'form' = 'append'): Promise<WriteResult> {
    const ds = await this.need(name), raw = decodeInput(input, this.caps.writeBytes), prov = ctx?.provenance;
    if (hasProvenance(ds) && (op !== 'append' || !prov)) throw new BenchError('unsupported', `数据集 ${ds.name} 是公共区的，只能经公共区的写入口追加`);
    if (!hasProvenance(ds) && prov) throw new BenchError('invalid', `数据集 ${ds.name} 不带来源列，不收来源`);
    let rows: unknown = raw;
    if (prov) {
      checkCtx(ctx);
      if (!Array.isArray(raw) || raw.length === 0) throw new BenchError('invalid', 'rows 须为非空数组：一个写授权至少写一行');
      const sys = new Set(SYSTEM_COLUMNS.map((c) => c.name).concat('_row'));
      raw.forEach((r, i) => { if (isObj(r)) { const bad = Object.keys(r).filter((k) => sys.has(k)); if (bad.length) throw new BenchError('invalid', `第 ${i + 1} 行：来源列 ${bad.join('、')} 由服务端填，写入方不能给`); } });
      if (prov.supersedes !== undefined && prov.supersedes.length !== raw.length) throw new BenchError('invalid', `supersedes 有 ${prov.supersedes.length} 项，和这批的 ${raw.length} 行对不上`);
      // 同一个写授权只写一次：已经有凭它写的行，原样说「重复」，不再追加（崩溃后重试、并发重放都落在这里）
      const tbl = physTable(ds.name), done = Number((await this.conn.all(`SELECT COUNT(*) AS n FROM ${tbl} WHERE ${physCol('_grant')} = ?`, [prov.grant]))[0].n);
      if (done > 0) return { dataset: ds.name, op, rows: done, row_count: ds.row_count, inserted: 0, duplicate: true };
      // 更正：被更正的行要在这个数据集里、还没被别的行更正过（一条更正链只往前接一个头），同一批里也不能两行更正同一行
      const sup = (prov.supersedes ?? []).filter((x): x is number => x !== null);
      if (new Set(sup).size !== sup.length) throw new BenchError('invalid', '这一批里有两行更正同一行');
      for (const id of sup) {
        if (!(await this.conn.all(`SELECT 1 AS x FROM ${tbl} WHERE rid = ?`, [id])).length) throw new BenchError('not_found', `要更正的第 ${id} 行不在数据集 ${ds.name} 里`);
        if ((await this.conn.all(`SELECT 1 AS x FROM ${tbl} WHERE ${physCol('_supersedes')} = ?`, [id])).length) throw new BenchError('conflict', `第 ${id} 行已经被更正过：更正最新的那一行`);
      }
      const upstream = prov.upstream?.length ? JSON.stringify(prov.upstream) : null;
      rows = raw.map((r, i) => (isObj(r) ? { ...r, _area: prov.area, _task: prov.task, _batch: prov.batch, _grant: prov.grant, _upstream: upstream, _supersedes: prov.supersedes?.[i] ?? null } : r));
    }
    // 主键由服务端分配的数据集：没给主键的行，按现有最大值往上数（写入是一个接一个排队做的，两个席位同时追加也不会撞号）。
    // 幂等核对用的是调用方给的原样（没分配之前的），重放时带回第一次分配的号
    const auto = ds.columns.find((c) => c.auto);
    let filled: unknown = rows, ids: number[] | undefined;
    if (auto && Array.isArray(rows)) {
      const max = Number((await this.conn.all(`SELECT MAX(${physCol(auto.name)}) AS m FROM ${physTable(ds.name)}`))[0].m ?? 0);
      // 同一批里手填了的号跳过，免得分到的号正好撞上这批手填的
      // （表单那条路宽松，号可以写成字符串，也认）
      const given = new Set(rows.map((r) => { const v = isObj(r) ? r[auto.name] : undefined; return typeof v === 'string' && /^-?\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : v; }).filter((v): v is number => Number.isSafeInteger(v)));
      let next = max;
      ids = [];
      filled = rows.map((r) => {
        if (!isObj(r) || (Object.prototype.hasOwnProperty.call(r, auto.name) && r[auto.name] !== null)) return r;
        do next++; while (given.has(next));
        ids!.push(next);
        return { ...r, [auto.name]: next };
      });
    }
    const checked = checkRows(ds, filled, 'full', BENCH_LIMITS.rowsPerWrite, this.caps.writeBytes, { enforceValues: op === 'form' });
    return this.logged(ds, op, rows, ctx, async () => {
      await this.checkRefs(ds, checked);
      await this.insert(ds, checked);
      await this.verifyLineage(ds);
      return { dataset: ds.name, op, rows: checked.length, row_count: 0, inserted: checked.length, rollback: false, rollback_note: '本次写入没有退回点：追加不留快照；要保险就先 dataset_snapshot 手工留一份', ...(ids && ids.length ? { ids } : {}) };
    });
  }
  /**
   * 验收一次性票据（#1582）：提交待验时由市场新建一轮（不靠普通写入建行，提交人不需要普通写入权）。
   * 同一个写事务里：发下一个整数轮次号（按现有最大值往上数，写入经 serial() 排队不会撞号）、
   * 写进 accept_rounds 并绑定单号、行号、版本和指纹、把同一张单更早的 pending 轮次置为 superseded。
   * 恢复成旧内容时指纹又能对上也不要紧：那也一定是新一轮，旧轮次的号不复用、旧结论不恢复。
   */
  openRound(input: { subject: string; row: number; version: number; fingerprint: string }, ctx: WriteCtx): Promise<WriteResult & { round?: number; error?: string }> {
    return this.tx(async () => {
      // 在写事务内复核当前生效视图版本：消除路由层事务外检查与写入之间的 TOCTOU
      if (await this.activeVersion() !== input.version) return { dataset: 'accept_rounds', op: 'append', rows: 0, row_count: 0, inserted: 0, error: 'view_version_stale' };
      const ds = await this.needOpen('accept_rounds', '新建验收轮次');
      const keyCol = ds.key[0];
      const auto = ds.columns.find((c) => c.name === keyCol);
      if (!auto || auto.type !== 'integer') throw new BenchError('invalid', '数据集 accept_rounds 的主键须是整数轮次列 round');
      for (const col of ['subject', 'row', 'version', 'fingerprint', 'status', 'submitted_by']) if (!ds.columns.some((c) => c.name === col)) throw new BenchError('invalid', `数据集 accept_rounds 缺 ${col} 列`);
      // 记下提交人：下结论时核「自己提交的不能自己验收」
      const record = { subject: input.subject, row: input.row, version: input.version, fingerprint: input.fingerprint, status: 'pending', submitted_by: ctx.actor };
      return this.logged(ds, 'append', [record], ctx, async () => {
        const table = physTable(ds.name);
        const max = Number((await this.conn.all(`SELECT MAX(${physCol(keyCol)}) AS m FROM ${table}`))[0].m ?? 0);
        const round = max + 1;
        // 同一张单（单号 + 行号）更早还在待验的轮次：被这一轮取代。已结论的不动（旧结论不恢复也不改写）
        const stale = await this.conn.all(`SELECT ${physCol(keyCol)} AS r FROM ${table} WHERE ${physCol('subject')} = ? AND ${physCol('row')} = ? AND ${physCol('status')} = ?`, [input.subject, input.row, 'pending']);
        await this.insert(ds, checkRows(ds, [{ ...record, [keyCol]: round }], 'full', BENCH_LIMITS.rowsPerWrite, this.caps.writeBytes));
        if (stale.length) await this.conn.run(`UPDATE ${table} SET ${physCol('status')} = ? WHERE ${physCol(keyCol)} IN (${stale.map(() => '?').join(', ')}) AND ${physCol('status')} = ?`, ['superseded', ...stale.map((s) => s.r), 'pending']);
        await this.verifyLineage(ds);
        return { dataset: ds.name, op: 'append', rows: 1, row_count: 0, inserted: 1, round, note: `第 ${round} 轮（待验）${stale.length ? `，取代了 ${stale.length} 个待验轮次` : ''}` };
      });
    });
  }
  /**
   * 验收一次性票据（#1582）：在一个写事务里给某一轮写结论（accept_records）并把轮次状态置为已结论。
   * 要求该轮当前状态为 pending（已提交待验）；已是 decided 或结论表已有该轮，返回 applied: false，不重复写。
   */
  decideRound(record: Record<string, unknown>, ctx: WriteCtx): Promise<{ applied: boolean; error?: string }> {
    return this.tx(async () => {
      const c = checkCtx(ctx);
      const round = Number(record.round);
      // 在写事务内复核当前生效视图版本：并发升版时旧票不得落库
      if (await this.activeVersion() !== Number(record.version)) return { applied: false, error: 'view_version_stale' };
      const rounds = await this.needOpen('accept_rounds', '验收结论');
      const records = await this.needOpen('accept_records', '验收结论');
      for (const col of ['status', 'version', 'fingerprint', 'submitted_by']) if (!rounds.columns.some((c) => c.name === col)) throw new BenchError('invalid', `数据集 accept_rounds 缺 ${col} 列`);
      const keyCol = rounds.key[0];
      // 指纹、版本和提交人都在这个写事务里核（不依赖事务外的读）：
      //   指纹变了 = 内容变了，票已过期于内容；版本变了 = 视图升版，票签给旧视图；同人 = 自己提交的不能自己验收
      const found = await this.conn.all(`SELECT ${physCol('status')} AS st, ${physCol('version')} AS ver, ${physCol('fingerprint')} AS fp, ${physCol('submitted_by')} AS sb FROM ${physTable(rounds.name)} WHERE ${physCol(keyCol)} = ?`, [round]);
      if (!found.length) return { applied: false, error: 'round_not_found' };
      // 状态不是待验：先看结论表——已有结论就是 already_decided（调用方该读结论、不必重提），否则才是没提交过
      const existing = await this.conn.all(`SELECT 1 AS x FROM ${physTable(records.name)} WHERE ${physCol('round')} = ?`, [round]);
      if (existing.length) return { applied: false, error: 'already_decided' };
      // 只有待验（pending）的轮次能下结论：被新一轮取代的（superseded）和别的状态都拒
      if (String(found[0].st ?? '') === 'superseded') return { applied: false, error: 'superseded' };
      if (String(found[0].st ?? '') !== 'pending') return { applied: false, error: 'not_requested' };
      if (Number(found[0].ver) !== Number(record.version)) return { applied: false, error: 'version_mismatch' };
      if (String(found[0].fp ?? '') !== String(record.fingerprint ?? '')) return { applied: false, error: 'fingerprint_mismatch' };
      if (String(found[0].sb ?? '') && String(found[0].sb) === c.actor) return { applied: false, error: 'self_decision_forbidden' };
      const body = JSON.stringify(record);
      const written = await this.logged(records, 'append', [record], c, async (cc) => {
        await this.insert(records, checkRows(records, [record], 'full', BENCH_LIMITS.rowsPerWrite, this.caps.writeBytes));
        return { dataset: records.name, op: 'append', rows: 1, row_count: 0, inserted: 1 };
      });
      const rest = Object.fromEntries(Object.entries(record).filter(([k]) => !['view', 'version', 'kind', 'decision', 'reason'].includes(k)));
      const upd = await this.conn.run(`UPDATE ${physTable(rounds.name)} SET ${physCol('status')} = ? WHERE ${physCol(keyCol)} = ? AND ${physCol('status')} = ?`, ['decided', round, 'pending']);
      if (upd !== 1) throw new BenchError('conflict', '该轮状态已变化，结论未写入');
      await this.logged(rounds, 'upsert', [rest], c, async () => ({ dataset: rounds.name, op: 'upsert', rows: 1, row_count: 0, updated: 1, note: `第 ${round} 轮已结论（写入 #${written.write_id}）` }));
      return { applied: true };
    });
  }
  /** 按主键有则改、无则加；每行给主键列和必填列，其余给了哪些列就改哪些列 */
  upsert(name: string, input: unknown, ctx: WriteCtx) {
    return this.tx(async () => {
      const ds = await this.needOpen(name, '按主键改');
      if (!ds.key.length) throw new BenchError('invalid', `数据集 ${ds.name} 没有主键，不能按主键更新`);
      const rows = decodeInput(input, this.caps.writeBytes), checked = checkRows(ds, rows, 'partial', BENCH_LIMITS.rowsPerWrite, this.caps.writeBytes);
      return this.logged(ds, 'upsert', rows, ctx, async () => {
        await this.checkRefs(ds, checked);
        const tbl = physTable(ds.name), keyCols = ds.key.map(physCol).join(', ');
        const before = Number((await this.conn.all(`SELECT COUNT(*) AS n FROM ${tbl}`))[0].n);
        let n = 0;
        for (const r of checked) {
          if ((n++ & 63) === 0) this.conn.check(`写第 ${n} 行之前`);
          const rest = r.cols.filter((x) => !ds.key.includes(x));
          await this.conn.run(`INSERT INTO ${tbl} (${r.cols.map(physCol).join(', ')}) VALUES (${r.cols.map(() => '?').join(', ')}) ON CONFLICT (${keyCols}) DO `
            + (rest.length ? `UPDATE SET ${rest.map((x) => `${physCol(x)} = excluded.${physCol(x)}`).join(', ')}` : 'NOTHING'), r.vals);
        }
        await this.verifyRefGroups(ds, checked.map((r, i) => ({ key: ds.key.map((k) => r.vals[r.cols.indexOf(k)]), cols: r.cols, row: i })));
        await this.verifyLineage(ds);
        const after = Number((await this.conn.all(`SELECT COUNT(*) AS n FROM ${tbl}`))[0].n);
        return { dataset: ds.name, op: 'upsert', rows: checked.length, row_count: 0, inserted: after - before, updated: checked.length - (after - before), rollback: false, rollback_note: '本次写入没有退回点：按主键更新不留快照；要保险就先 dataset_snapshot 手工留一份' };
      });
    });
  }
  /** 在同一写事务核对历史并恢复原行。历史缺口一律拒绝；撤销他人批次需台管理员权限，撤销理由必填。 */
  undoWrite(name: string, writeId: number, ctx: WriteCtx) {
    return this.tx(async () => {
      if (!Number.isSafeInteger(writeId) || writeId < 1) throw new BenchError('invalid', '批次号须为正整数');
      const c = checkCtx(ctx);
      if (!c.note) throw new BenchError('invalid', '撤销批次须填写理由（note）');
      if (this.conn.dialect !== 'sqlite') throw new BenchError('unsupported', '当前台库不支持批次撤销');
      const ds = await this.needOpen(name, '撤销写入');
      if (!ds.key.length) throw new BenchError('unsupported', '撤销需要数据集有主键');
      const current = await this.datasetStamp(name);
      const history = await this.conn.all('SELECT id, op, actor, row_count, result FROM bs_writes WHERE dataset = ? AND id >= ? ORDER BY id', [name, writeId]);
      if (Number(history[0]?.id) !== writeId) throw new BenchError('not_found', '找不到该数据集的写入批次');
      if (String(history[0].actor) !== c.actor && ctx.benchAdmin !== true) {
        throw new BenchError('forbidden', '只能撤销自己的写入批次；撤销他人批次需要该台管理员权限');
      }
      const records = history.map((r) => JSON.parse(String(r.result)) as WriteResult & { undo_fence?: DatasetFence });
      if (!records.every((r, i) => r.undo_fence?.id === current.id && r.undo_fence.generation === current.generation
        && r.undo_fence.revision === current.revision - (records.length - 1 - i))) {
        throw new BenchError('conflict', '数据集结构或写入历史已变化，无法安全撤销');
      }
      if (records.some((r) => r.undo_of === writeId)) throw new BenchError('conflict', '该批次已经撤销');
      if (!['append', 'upsert', 'cell-update'].includes(String(history[0].op))) throw new BenchError('unsupported', '该批次不支持逐行撤销');
      // 前像表惰性创建。存在性检查不创建表，也不改变保留设置。
      const present = await this.conn.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bs_row_images'");
      if (!present.length) throw new BenchError('conflict', '该批次没有可用前像');
      const load = async (batch: Record<string, unknown>) => {
        const images = (await this.conn.all('SELECT key, row FROM bs_row_images WHERE write_id = ? ORDER BY seq', [batch.id])).map((r) => ({
          key: JSON.parse(String(r.key)) as (string | number)[], row: JSON.parse(String(r.row)) as (string | number | null)[] | null,
        }));
        if (!images.length || images.length !== Number(batch.row_count) || new Set(images.map((r) => canonical(r.key))).size !== images.length) {
          throw new BenchError('conflict', '批次 #' + batch.id + ' 缺少完整的行前像，无法安全撤销');
        }
        return images;
      };
      const original = await load(history[0]);
      const keys = new Set(original.map((r) => canonical(r.key)));
      for (const later of history.slice(1)) {
        const changes = await load(later);
        if (changes.some((r) => keys.has(canonical(r.key)))) throw new BenchError('conflict', '目标行已被后续批次 #' + later.id + ' 改过', ['冲突批次 #' + later.id]);
      }
      return this.logged(ds, 'undo', { write_id: writeId, note: c.note }, ctx, async () => {
        const table = physTable(name), cols = ds.columns.map((c) => c.name);
        const where = ds.key.map((k) => physCol(k) + ' = ?').join(' AND ');
        let deleted = 0, updated = 0;
        const images: RowImage[] = [];
        for (const item of original) {
          const old = (await this.conn.all(`SELECT ${cols.map(physCol).join(', ')} FROM ${table} WHERE ${where}`, item.key))[0];
          if (!old) throw new BenchError('conflict', '待撤销的行已不存在');
          images.push({ op: 'undo', seq: images.length, key: item.key, row: Object.values(old) });
          if (item.row === null) {
            deleted += await this.conn.run(`DELETE FROM ${table} WHERE ${where}`, item.key);
          } else {
            await this.checkRefs(ds, [{ cols, vals: item.row }]);
            updated += await this.conn.run(`UPDATE ${table} SET ${cols.map((c) => physCol(c) + ' = ?').join(', ')} WHERE ${where}`, [...item.row, ...item.key]);
            await this.verifyRefGroups(ds, [{ key: item.key, cols, row: null }]);
          }
        }
        await this.verifyLineage(ds);
        return { dataset: name, op: 'undo', undo_of: writeId, note: c.note, rows: original.length, row_count: 0, deleted, updated, row_images: images };
      });
    });
  }

  /** 按主键删行；破坏性操作，删之前先留快照。给的主键一行也没对上：什么都不删，也不留快照 */
  deleteRows(name: string, input: unknown, ctx: WriteCtx) {
    return this.tx(async () => {
      const ds = await this.needOpen(name, '删行'), keys = decodeInput(input, this.caps.writeBytes);
      if (!ds.key.length) throw new BenchError('invalid', `数据集 ${ds.name} 没有主键，不能按主键删行`);
      if (!Array.isArray(keys) || !keys.length) throw new BenchError('invalid', 'keys 须为非空数组');
      if (keys.length > BENCH_LIMITS.rowsPerWrite) throw new BenchError('limit', `一次最多 ${BENCH_LIMITS.rowsPerWrite} 行`);
      const errs: string[] = [];
      const vals = keys.map((k, i) => {
        if (!isObj(k) || Object.keys(k).length !== ds.key.length) { errs.push(`第 ${i + 1} 项：须为只含主键列（${ds.key.join('、')}）的对象`); return []; }
        return ds.key.map((kc) => {
          const r = coerceValue(ds.columns.find((x) => x.name === kc)!.type, (k as Record<string, unknown>)[kc]);
          if ('error' in r || r.value === null) { errs.push(`第 ${i + 1} 项 列 ${kc}：${'error' in r ? r.error : '必填'}`); return null; }
          return r.value;
        });
      });
      if (errs.length) throw new BenchError('invalid', `有 ${errs.length} 处不合格，未删除`, errs.slice(0, 50));
      return this.logged(ds, 'delete', keys, ctx, async (c) => {
        const tbl = physTable(ds.name), cond = ds.key.map((kc) => `${physCol(kc)} = ?`).join(' AND ');
        let hit = false, n = 0;
        for (const v of vals) {
          if ((n++ & 63) === 0) this.conn.check('核对要删的行');
          if ((await this.conn.all(`SELECT 1 AS x FROM ${tbl} WHERE ${cond} LIMIT 1`, v)).length) { hit = true; break; }
        }
        if (!hit) return { dataset: ds.name, op: 'delete', rows: keys.length, row_count: 0, deleted: 0, rollback: false, rollback_note: '没有删除任何行，数据未变化；本次没有产生退回点' };
        const snapshot_id = (await this.takeSnapshot(ds, 'before-delete', c)).id;
        let deleted = 0;
        for (const v of vals) {
          if ((n++ & 63) === 0) this.conn.check('删行的中途');
          deleted += await this.conn.run(`DELETE FROM ${tbl} WHERE ${cond}`, v);
        }
        // 删完也要核：删掉原件会让指向它的派生/副本悬空，这同样是本片要拦的状态
        await this.verifyLineage(ds);
        return { dataset: ds.name, op: 'delete', rows: keys.length, row_count: 0, deleted, snapshot_id, ...(snapshot_id === undefined ? { rollback: false, rollback_note: '本次写入没有退回点：删行前数据集是空的，没有留快照' } : { rollback: true }) };
      });
    });
  }

  // —— 快照 ——
  snapshot(name: string, ctx: WriteCtx) {
    return this.tx(async () => {
      const c = checkCtx(ctx), ds = await this.need(name);
      const { id, reused } = await this.takeSnapshot(ds, 'manual', c);
      if (!reused) await this.change('dataset.snapshot', ds.name, ds.version, ds.version, { ...c, note: c.note || `快照 #${id}` });
      return { id, dataset: ds.name, row_count: ds.row_count, unchanged: reused };
    });
  }
  /**
   * #1358 删除一个数据集：腾出数据集名额（上限按 bs_dataset_catalog 的条数算，退役的也占名额，所以只有删才会让计数减少）。
   * 同一个事务里：现行视图或报告绑定还引用它就拒（和退役同一道），别的数据集有列 ref 指向它也拒（#1247）；公共区的不删；先留一份快照（reason drop，快照里有列定义和全部行），
   * 再删物理表、生命周期行、目录行和列定义历史，记一条 dataset.drop 变更（谁、何时、哪个集、快照号）。快照与快照行保留：
   * 快照里另记名称、说明、谁删的，找回（undropDataset）照它建回来。退役中的数据集不在这里删（先恢复再删）。
   */
  dropDataset(name: string, ctx: WriteCtx, confirmedRows?: number) {
    return this.tx(async () => {
      const c = checkCtx(ctx), ds = await this.needOpen(name, '删除数据集');
      await this.assertNoDatasetReferences(ds.name);
      // #1247 的写前引用守卫：别的数据集（含退役中的，恢复后照样要指得到）有列 ref 指向它时拒，否则那些列从此写不进去。
      // 只查别的数据集（name <> ?）：本数据集自己的列指向自己，随表一起删，不留悬空
      const referrers = (await this.refColumns()).filter((r) => r.to === ds.name && r.from !== ds.name).map((r) => `${r.from}.${r.col}`);
      if (referrers.length) throw new BenchError('conflict', `别的数据集的列还引用它（${referrers.slice(0, 20).join('、')}），先改掉这些引用再删`);
      // #1439 安全边界：默认只删 0 行的空集。有数据的集要在市场页由属主确认——页面把带行数的一次性票发给确认人，
      // 调用方拿票来删，票绑了签发那一刻的行数与上下文摘要（见 dataset-drop-tickets.ts）。
      // 这里收到的是入口层验过票之后传下来的 confirmedRows；仍与当前真实行数核一次，防「验票到真删」之间数据变了。
      // 顺序有意放在引用/公共区这些「本来就删不了」的检查之后：否则调用方补了确认再来一次，才发现根本删不掉。
      const liveRows = Number((await this.conn.all('SELECT COUNT(*) AS n FROM ' + physTable(ds.name)))[0].n);
      if (liveRows > 0) {
        // 提示里不写行数（评审 7532136559）：定令牌方案后调用方不该知道该填什么。
        if (confirmedRows === undefined) {
          throw new BenchError('conflict', `数据集 ${ds.name} 不是空集，默认只能删空集。删有数据的集要先在市场页由属主确认，拿页面签发的确认票（confirm_token）重试；删前会自动留快照`);
        }
        // 票里绑的行数与此刻不符：验票之后数据又变了（写入了行或删掉了行），要重新确认。
        if (confirmedRows !== liveRows) {
          throw new BenchError('conflict', `确认票签发的行数与当前不符，数据集在确认之后变过了，未删除。请重新在市场页确认`);
        }
      }
      const { id: snapshotId } = await this.takeSnapshot(ds, 'drop', c, { dropped: true });
      // 系统列只出现在公共区（带来源列）的数据集上，那种上面 needOpen 已经拒了；这里的过滤是兜底，原定义只给写入方自己定义的列
      const definition = { name: ds.name, title: ds.title, description: ds.description, columns: ds.columns.filter((x) => !x.system), key: ds.key };
      await this.conn.run('DROP TABLE ' + physTable(ds.name));
      await this.conn.run('DELETE FROM bs_dataset_lifecycle WHERE name = ?', [ds.name]);
      await this.conn.run('DELETE FROM bs_dataset_catalog WHERE name = ?', [ds.name]);
      // 列定义历史以 (dataset, version) 为主键：不清掉，之后同名重建从第 1 版起会撞主键。定义本身留在快照里
      await this.conn.run('DELETE FROM bs_dataset_versions WHERE dataset = ?', [ds.name]);
      // 变更记录带上原行数（评审 7532136559 第 3 项）：bs_changes 会按条数清旧，行数是删掉之后最查不回来的东西。
      await this.change('dataset.drop', ds.name, ds.version, 0, { ...c, note: `删除数据集（删前 ${liveRows} 行），删前快照 #${snapshotId}${c.note ? '：' + c.note : ''}` });
      const left = Number((await this.conn.all('SELECT COUNT(*) AS n FROM bs_dataset_catalog'))[0].n);
      return { dataset: ds.name, dropped: true, row_count: ds.row_count, snapshot_id: snapshotId, definition, datasets_left: left };
    });
  }
  /** 删掉的数据集：名字已经不在目录里、还留着快照的，各取最新一份，后删的在前。早先删的没另记：title 是空的，谁删的、时间拿快照的作者和时间顶上 */
  droppedDatasets(): Promise<{ name: string; title: string; row_count: number; snapshot_id: number; by: string; at: number }[]> {
    return this.serial(async () => (await this.conn.all(
      `SELECT s.id, s.dataset, s.row_count, s.content, s.author, s.at FROM bs_snapshots s
       JOIN (SELECT dataset, MAX(id) AS id FROM bs_snapshots WHERE dataset NOT IN (SELECT name FROM bs_dataset_catalog) GROUP BY dataset) m ON m.id = s.id
       ORDER BY s.id DESC LIMIT ${DROPPED_LISTED}`)).map((r) => {
      const kept = dropRecordOf(String(r.content));
      return { name: String(r.dataset), title: kept?.title ?? '', row_count: Number(r.row_count), snapshot_id: Number(r.id), by: kept?.by ?? String(r.author), at: kept?.at ?? Number(r.at) };
    }).sort((a, b) => b.at - a.at || (a.name < b.name ? -1 : 1)));
  }
  /**
   * 找回删掉的数据集：照删前快照把列定义、名称、说明建回来，再把行放回去。一个事务，放不全就当没发生过。
   * 名字现在被别的数据集用着（含退役的）就拒，不碰那一个；给的不是最新一份也拒（清单看过之后又删过一次）。
   * 占一个名额，字节上限照样核；引用别的数据集的列，被引用的行不在就放不回来——先找回被引用的那个。
   */
  undropDataset(name: string, snapshotId: number, ctx: WriteCtx) {
    return this.tx(async () => {
      const c = checkCtx(ctx);
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new BenchError('invalid', '数据集名写法不对');
      if ((await this.conn.all('SELECT name FROM bs_dataset_catalog WHERE name = ?', [name])).length) throw new BenchError('conflict', '现在已经有同名的数据集，找回会盖住它，没有动');
      const s = (await this.conn.all('SELECT id, row_count, content FROM bs_snapshots WHERE dataset = ? ORDER BY id DESC LIMIT 1', [name]))[0];
      if (!s) throw new BenchError('not_found', `没有 ${name} 的删前快照，找不回来`);
      if (Number(s.id) !== snapshotId) throw new BenchError('conflict', '这一份已经不是最新的了，刷新后再找回');
      const snap = JSON.parse(String(s.content)) as { columns: ColumnDef[]; key?: string[] }, kept = dropRecordOf(String(s.content));
      // 引用列指着的表不在用，行放不回去：先点名是哪张，不等放行时才报「引用不合格」
      const live = await this.load(), missing = [...new Set(snap.columns.flatMap((x) => (x.ref && x.ref.dataset !== name && !live.has(x.ref.dataset) ? [x.ref.dataset] : [])))];
      if (missing.length) throw new BenchError('conflict', `它有列指着 ${missing.join('、')}，现在不在用：先把被指着的找回或恢复，再找回它`);
      const note = `找回删掉的数据集，用删前快照 #${snapshotId}${c.note ? '：' + c.note : ''}`;
      await this.createDataset(normalizeDataset({ name, title: kept?.title || name, description: kept?.description ?? '', columns: snap.columns, key: snap.key ?? [] }), { ...c, note });
      const ds = await this.needOpen(name, '找回');
      const landed = await this.refill(ds, snapshotId, Number(s.row_count), snap.columns.map((x, i) => ({ name: x.name, type: x.type, i })), c);
      await this.change('dataset.restore', name, ds.version, ds.version, { ...c, note });
      return { dataset: name, title: ds.title, restored_from: snapshotId, row_count: landed };
    });
  }
  /**
   * #1015 尾句「物理清理」的工程件（本片只备通道，口径待属主）：把**退役中的**数据集物理删掉。
   * 与 dropDataset 同一个事务模式，三处不同：
   *   ① 只对退役态放行（active 的先退役，或恢复后走 dropDataset）；
   *   ② 受 WM_RETIRE_PURGE_AFTER_MS 约束：缺省 null = 通道永远拒绝（fail-closed）；配了要退役满这个毫秒数，
   *      以 bs_dataset_operations 里该数据集最近一次 retire 回执的 at 为准；
   *   ③ 变更记录是 dataset.purge（note 记快照号、必填的理由 reason 和可选的 note）；持久回执写进 bs_dataset_operations（dataset_id 与退役回执同一个生命周期 id，reason 就是传入的理由），权限档先沿用 dataset-drop 的 { global: "decide" }（judgment-builtins.ts，待属主定口径）。
   * 退役中的数据集不在 load() 里（只取 active）、物理表停在 retired_<表>：定义直接读目录行，快照前先把表名改回来。
   * 回滚通道与 drop 相同：按应答里的 definition 重新 define 同名数据集，再 restore 快照。
   */
  retirePurge(name: string, confirmName: unknown, reasonText: unknown, ctx: WriteCtx) {
    return this.tx(async () => {
      const c = checkCtx(ctx), afterMs = this.retirePurgeAfterMs ?? null; // null 与 undefined 都算「未配置」（fail-closed）
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new BenchError('invalid', '数据集名写法不对');
      const life = (await this.conn.all('SELECT state, dataset_id FROM bs_dataset_lifecycle WHERE name = ?', [name]))[0];
      if (!life || life.state !== 'retired') throw new BenchError('conflict', '只有退役中的数据集能走清理通道（active 的先退役，或走删除入口）');
      // 二次确认（评审 7495261006 必改 2）：不可逆的 DROP，与退役同一待遇——复述名字 + 必填理由；名字对不上拒收
      if (confirmName !== name) throw new BenchError('invalid', '要复述数据集名（confirm_name 与要清理的数据集同名）');
      const reason = typeof reasonText === 'string' ? reasonText.trim() : ''; // 理由是这一步的必填项，写进持久回执和变更记录；note 只是可选的补充说明（与 REST 文档、MCP 契约一致）
      if (!reason || reason.length > 500) throw new BenchError('invalid', '要写一句清理理由（reason，500 字以内）');
      if (afterMs === null) throw new BenchError('conflict', '物理清理未配置保留期（WM_RETIRE_PURGE_AFTER_MS 未设置）：通道停用，待属主定口径');
      const lastRetire = (await this.conn.all("SELECT o.at FROM bs_dataset_operations o JOIN bs_dataset_lifecycle l ON l.dataset_id = o.dataset_id WHERE l.name = ? AND o.action = 'retire' ORDER BY o.at DESC LIMIT 1", [name]))[0];
      if (!lastRetire) throw new BenchError('conflict', '没有退役回执可核（清单与生命周期不一致），拒绝清理');
      const since = c.at - Number(lastRetire.at); // 用本次写入带来的时间（c.at），与退役回执的 at 同一个钟；不读工作线程自己的 Date.now
      const notYet = since < afterMs;
      const row = (await this.conn.all('SELECT * FROM bs_dataset_catalog WHERE name = ?', [name]))[0];
      if (!row) throw new BenchError('not_found', '没有数据集 ' + name);
      const ds = { name, title: String(row.title), description: String(row.description ?? ''), version: Number(row.version), columns: JSON.parse(String(row.columns)) as ColumnDef[], key: JSON.parse(String(row.key_cols ?? '[]')) as string[], row_count: Number(row.row_count), data_bytes: Number(row.data_bytes), created_at: Number(row.created_at), updated_at: Number(row.updated_at), updated_by: String(row.updated_by) } as unknown as DatasetDef;
      if (hasProvenance(ds)) throw new BenchError('unsupported', '公共区（带来源列）的数据集不在这里清理');
      await this.assertNoDatasetReferences(ds.name);
      const referrers = (await this.refColumns()).filter((r) => r.to === ds.name && r.from !== ds.name).map((r) => `${r.from}.${r.col}`);
      if (referrers.length) throw new BenchError('conflict', `别的数据集的列还引用它（${referrers.slice(0, 20).join('、')}），先改掉这些引用再清理`);
      // 保留期检查放在引用检查之后：先解引用、再看时间，报给调用方的总是「先能解决的那个原因」
      if (notYet) throw new BenchError('conflict', `退役未满保留期（${Math.ceil((afterMs - since) / 60000)} 分钟后才可清理）；保留期口径待属主定`);
      const live = physTable(ds.name), parked = 'retired_' + live;
      await this.conn.run('ALTER TABLE ' + parked + ' RENAME TO ' + live);
      const { id: snapshotId } = await this.takeSnapshot(ds, 'purge', c, { dropped: true });
      const definition = { name: ds.name, title: ds.title, description: ds.description, columns: ds.columns.filter((x) => !x.system), key: ds.key };
      await this.conn.run('DROP TABLE ' + live);
      await this.conn.run('DELETE FROM bs_dataset_lifecycle WHERE name = ?', [ds.name]);
      await this.conn.run('DELETE FROM bs_dataset_catalog WHERE name = ?', [ds.name]);
      await this.conn.run('DELETE FROM bs_dataset_versions WHERE dataset = ?', [ds.name]);
      await this.change('dataset.purge', ds.name, ds.version, 0, { ...c, note: `清理已退役数据集，删前快照 #${snapshotId}；理由：${reason}${c.note ? '；说明：' + c.note : ''}` });
      // 耐久留痕（评审 7495261006 非阻断）：bs_changes 会按条数清旧，物理清理在 operations 表补一条持久回执（action 自由文本，'purge'）
      await this.conn.run("INSERT INTO bs_dataset_operations (operation_id, generation, dataset_id, actor, action, context_sha256, reason, at, receipt) VALUES (?, ?, ?, ?, 'purge', ?, ?, ?, ?)",
        ['purge-' + String(c.at) + '-' + ds.name, String(await this.meta('dataset_generation') ?? ''), String(life.dataset_id), c.actor, '0', reason, c.at, JSON.stringify({ dataset: ds.name, dataset_id: String(life.dataset_id), action: 'purge', reason, snapshot_id: snapshotId, row_count: ds.row_count, actor: c.actor, at: c.at })]);
      const left = Number((await this.conn.all('SELECT COUNT(*) AS n FROM bs_dataset_catalog'))[0].n);
      return { dataset: ds.name, purged: true, row_count: ds.row_count, snapshot_id: snapshotId, definition, datasets_left: left };
    });
  }
  snapshots(name: string) {
    return this.serial(async () => {
      await this.need(name);
      const rows = await this.conn.all('SELECT id, dataset_version, reason, row_count, author, at, CASE WHEN reason = ? THEN content ELSE NULL END AS write_content FROM bs_snapshots WHERE dataset = ? ORDER BY id DESC', [WRITE_ROLLBACK_REASON, name]);
      const fence = rows.some((r) => r.reason === WRITE_ROLLBACK_REASON) ? await this.datasetStamp(name) : undefined;
      return rows.map((r) => ({
        id: Number(r.id), dataset_version: Number(r.dataset_version), reason: String(r.reason), row_count: Number(r.row_count), author: String(r.author), at: Number(r.at),
        ...(r.reason === WRITE_ROLLBACK_REASON && fence ? { rollback_ready: this.writeSnapshotMatches(String(r.write_content), fence) } : {}),
      }));
    });
  }
  private writeSnapshotMatches(content: string, fence: DatasetFence): boolean {
    try {
      const stamped = JSON.parse(content)?.writeFence;
      return fence.state === 'active' && stamped != null && canonical(stamped) === canonical(fence);
    } catch { return false; }
  }

  /** 把快照的行放进（已经清空的）表里，更新目录上的行数和字节，回实有几行。一批一批放，不把整份快照读进内存；中途出错由事务整个回滚 */
  private async refill(ds: DatasetDef, snapshotId: number, want: number, usable: { name: string; type: ColumnDef['type']; i: number }[], c: { actor: string; at: number }): Promise<number> {
    let after = -1;
    for (;;) {
      this.conn.check('退回快照的中途');
      const page = await this.conn.all('SELECT seq, row FROM bs_snapshot_rows WHERE snapshot_id = ? AND seq > ? ORDER BY seq LIMIT 500', [snapshotId, after]);
      if (!page.length) break;
      after = Number(page[page.length - 1].seq);
      const rows = page.map((p) => { const arr = JSON.parse(String(p.row)) as unknown[]; return Object.fromEntries(usable.map((u) => [u.name, decodeValue(u.type, arr[u.i])])); });
      const checkedRows = checkRows(ds, rows, 'full', 500, Infinity);
      // #1247 评审必改 1：退回快照也是往表里放行，引用同样要过守卫——否则「先撤回签认、再删行、再退回」就绕过去了
      await this.checkRefs(ds, checkedRows);
      await this.insert(ds, checkedRows);
    }
    // 数目标表里实有几行，不数从快照读出了几行：库可能不报错地跳过某次写入或删除（比如表上有触发器）。
    // 和快照记的对不上就整个回滚，不能报成功
    const landed = Number((await this.conn.all(`SELECT COUNT(*) AS n FROM ${physTable(ds.name)}`))[0].n);
    if (landed !== want) throw new BenchError('conflict', `快照 #${snapshotId} 应放回 ${want} 行，表里实际是 ${landed} 行：没有退回，数据没有改动`);
    // 整轮回填完再核一次：按页核会漏掉「原件在后面页」的情形（评审 R2 的 P12）
    await this.verifyLineage(ds);
    const bytes = await this.account(ds);
    await this.conn.run('UPDATE bs_dataset_catalog SET row_count = ?, data_bytes = ?, updated_at = ?, updated_by = ? WHERE name = ?', [landed, bytes, c.at, c.actor, ds.name]);
    return landed;
  }
  /** 把数据退回某一份快照：现在的数据先留一份快照（所以退错了能再退回来）；快照里已经不存在的列丢掉并在结果里说明 */
  restore(snapshotId: number, ctx: WriteCtx) {
    return this.tx(async () => {
      const c = checkCtx(ctx);
      const s = Number.isSafeInteger(snapshotId) ? await this.conn.all('SELECT id, dataset, reason, content, row_count FROM bs_snapshots WHERE id = ?', [snapshotId]) : [];
      if (!s.length) throw new BenchError('not_found', `没有快照 #${String(snapshotId)}：编号不对，或者已经清掉了（数据集再变一次，写前快照就作废；别的快照满了名额先清旧的）`);
      const ds = await this.needOpen(String(s[0].dataset), '退回快照');
      if (s[0].reason === WRITE_ROLLBACK_REASON) {
        if (!this.writeSnapshotMatches(String(s[0].content), await this.datasetStamp(ds.name))) {
          throw new BenchError('conflict', '数据集在该批写入后已经变化，写前快照不可退回');
        }
        if (!c.note.trim()) throw new BenchError('invalid', '请填写退回理由');
      }
      const snap = JSON.parse(String(s[0].content)) as { columns: ColumnDef[] };
      // 快照里的行是数组，次序是留快照时的列定义；现在还在、类型没变的列才放回去
      const cols = snap.columns.map((x, i) => ({ name: x.name, type: x.type, i, usable: ds.columns.some((y) => y.name === x.name && y.type === x.type) }));
      const usable = cols.filter((x) => x.usable), dropped = cols.filter((x) => !x.usable).map((x) => x.name);
      // 动任何东西之前先确认目标快照的行都在
      const want = Number(s[0].row_count);
      const have = Number((await this.conn.all('SELECT COUNT(*) AS n FROM bs_snapshot_rows WHERE snapshot_id = ?', [snapshotId]))[0].n);
      if (have !== want) throw new BenchError('conflict', `快照 #${snapshotId} 记的是 ${want} 行，实际只有 ${have} 行：没有退回，数据没有改动`);
      // 给现在的数据留快照会按名额清旧的，目标这一份不能清（它可能正是最旧的）
      const backup = ds.row_count > 0 ? (await this.takeSnapshot(ds, 'before-restore', c, { protect: snapshotId })).id : undefined;
      await this.conn.run(`DELETE FROM ${physTable(ds.name)}`);
      const landed = await this.refill(ds, snapshotId, want, usable, c);
      await this.change('dataset.restore', ds.name, ds.version, ds.version, { ...c, note: c.note || `退回快照 #${snapshotId}` });
      return { dataset: ds.name, restored_from: snapshotId, row_count: landed, dropped_columns: dropped, snapshot_id: backup, rollback: true, ...(backup === undefined ? { rollback_note: `退回完成。注意：退回前的数据集是空的，这次没有留 before-restore 快照` } : { rollback_note: `退回前的状态已留快照 #${String(backup)}，退错了可以再退回它` }) };
    });
  }

  // —— 读 ——
  /** 按查询描述读；params 是筛选栏当前的值 */
  query(spec: unknown, params: Record<string, unknown> = {}) {
    return this.serial(async () => {
      const { chars: _chars, ...out } = await this.runQuery(await this.load(), spec, params, BENCH_LIMITS.resultChars, true);
      return { ...out, columns: out.columns.map(publicColumn) };
    });
  }
  /** 查询的本体；要在排着队的那一格里调。room 是还能取回多少个字符，chars 是这次取了多少 */
  private async runQuery(defs: Map<string, DatasetDef>, spec: unknown, params: Record<string, unknown>, room: number, tellNames = false) {
    if (isObj(spec) && typeof spec.dataset === 'string' && !defs.has(spec.dataset)) await this.rejectRetired(spec.dataset);
    const plan = planQuery(spec, defs, { params, contains: (col) => fill(this.kit.contains, { col }), guard: this.guard, tellNames });
    const rows: Record<string, unknown>[] = [];
    let truncated = false, chars = 0;
    // 边取边数：取回的内容太大就停，不先整个装进内存再说
    await this.conn.scan(plan.sql, plan.args, (r) => {
      if (rows.length >= plan.limit) { truncated = true; return; }
      rows.push(Object.fromEntries(plan.columns.map((c) => {
        const v = decodeValue(c.type, r[c.name]);
        chars += typeof v === 'string' ? v.length : 8;
        return [c.name, v];
      })));
      if (chars > room) throw new BenchError('limit', `取回的内容超过 ${BENCH_LIMITS.resultChars} 个字符：少取几列，或者把行数上限调小`);
    });
    return { dataset: plan.dataset, columns: plan.columns as OutColumn[], truncated, rows, chars };
  }

  // —— 视图取数与表单提交 ——
  private async viewDoc(version: number | undefined): Promise<{ version: number; active: number; doc: ViewDoc }> {
    const active = await this.activeVersion(), v = version ?? active;
    if (!v) throw new BenchError('not_found', '这个台还没有视图');
    const r = Number.isSafeInteger(v) ? await this.conn.all('SELECT content FROM bs_view_versions WHERE version = ?', [v]) : [];
    if (!r.length) throw new BenchError('not_found', `没有视图第 ${String(version)} 版`);
    return { version: v, active, doc: JSON.parse(String(r[0].content)) as ViewDoc };
  }
  /**
   * 把一个视图要的数据一次取齐：页面和 view_get 工具都用它。
   * opts.view 是哪个视图（不给取第一个）；opts.params 是筛选栏当前的值，只认这个视图的筛选栏里声明过的字段，没给的用字段的默认值；
   * opts.version 看指定的一版（预览旧版用），不给就是生效的那一版。
   * 一个组件的查询出了错（参数的写法不对、取回的太多、引用的列后来被删了），只这一个组件带 error，别的照常；超时是整个这一次的，照常抛。
   * 整个视图取回的内容合计不超过一次查询的上限。全部在同一格里做完：各组件看到的是同一时刻的数据。
   */
  renderView(opts: { view?: string; params?: Record<string, unknown>; version?: number; reports?: boolean; includeReportOnly?: boolean } = {}) {
    return this.serial(async () => {
      if (!isObj(opts)) throw new BenchError('invalid', '参数须为对象');
      const { version, active, doc } = await this.viewDoc(opts.version);
      const view = opts.view === undefined
        ? (doc.views.find((x) => x.report_only !== true) ?? doc.views[0])
        : doc.views.find((x) => x.key === opts.view);
      if (!view) throw new BenchError('not_found', `没有视图 ${String(opts.view).slice(0, 40)}`);
      const own = await this.load(), given = isObj(opts.params) ? opts.params : {};
      const revision = await this.tableRevision(own);
      const defs = await this.withSystem(own); // 系统数据集只在这里（视图取数）可见
      // 筛选栏的值：只认声明过的字段；值只收文本
      const params: Record<string, string> = {};
      // 这份视图认哪些筛选项（名字、类型、显示名）：驾驶舱把顶上那一排选中的值按名字传进来，认的就生效，不认的忽略
      const filters: { name: string; kind: string; label: string }[] = [];
      for (const b of view.blocks) {
        if (b.type !== 'filter-bar') continue;
        for (const f of b.fields as FilterField[]) {
          filters.push({ name: f.name, kind: f.kind, label: f.label ?? f.name });
          const v = Object.hasOwn(given, f.name) ? given[f.name] : undefined;
          if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > 200)) throw new BenchError('invalid', `筛选字段 ${f.name} 的值须为 200 个字符以内的文本`);
          const val = typeof v === 'string' && v !== '' ? v : (f.default ?? '');
          if (val !== '') params[f.name] = val;
        }
      }
      let room: number = BENCH_LIMITS.resultChars;
      const run = async (spec: unknown) => {
        // 报告清单要读者能读本台的报告：读不了的这一个组件带错，别的照常（不回行、不回条数）
        if (isObj(spec) && spec.dataset === REPORT_LIST_DATASET && opts.reports !== true) return { data: undefined, error: { code: 'forbidden', message: '这个组件是本台的报告清单，要有读本台报告的权限才能看' } };
        try {
          const { chars, dataset: _d, ...data } = await this.runQuery(defs, spec, params, room);
          room -= chars;
          return { data, error: undefined };
        } catch (e) {
          if (!(e instanceof BenchError) || e.code === 'timeout' || e.code === 'internal') throw e;
          return { data: undefined, error: { code: e.code as string, message: e.message } };
        }
      };
      const blocks: Record<string, unknown>[] = [];
      for (const b of view.blocks) {
        // #1237：仅供报告取数的页签或块在不要求展示取数内容时不跑查询、不回数据，同时保留原数组序号（bN 与表单/表格索引不变）
        if ((view.report_only === true || b.report_only === true) && opts.includeReportOnly === false) {
          blocks.push({ type: b.type, report_only: true, ...(typeof b.key === 'string' ? { key: b.key } : {}) });
          continue;
        }
        if (b.type === 'filter-bar') {
          const fields: Record<string, unknown>[] = [];
          for (const f of b.fields as FilterField[]) {
            let options: unknown = f.options, error: unknown;
            if (isObj(f.options)) {
              const r = await run({ dataset: f.options.dataset, group: [f.options.col], sort: [{ col: f.options.col }], limit: 100 });
              if (r.data) options = r.data.rows.map((x) => x[String((f.options as { col: string }).col)]).filter((x) => x !== null).map(String);
              else { options = []; error = r.error; }
            }
            fields.push({ ...f, options, value: params[f.name] ?? '', ...(error ? { error } : {}) });
          }
          blocks.push({ ...b, fields });
        } else if (b.type === 'form') {
          const ds = defs.get(String(b.dataset));
          const cols = ds ? (b.fields as string[]).map((n) => ds.columns.find((c) => c.name === n)).filter((c): c is ColumnDef => !!c) : [];
          blocks.push(ds && cols.length === (b.fields as string[]).length ? { ...b, columns: cols } : { ...b, columns: [], error: { code: 'invalid', message: '表单引用的数据集或列现在已经不在了' } });
        } else {
          // The authorized render adapter resolves explicit scalar refs through the existing vars service.
          if ((b.type === 'stat' || b.type === 'progress') && isVarRef(b.value) && b.query === undefined) {
            blocks.push({ ...b, data: { columns: [], rows: [{}], truncated: false } });
            continue;
          }
          // 任务图不分页：取最多 500 个，第 501 个存在即 truncated；有 filter 就是部分结果（current_only 不算筛选）
          const isDag = b.type === 'dag' || b.type === 'gantt' || b.type === 'flow'; // 任务图、甘特图、流程图：同一种不分页取数
          const r = await run(isDag ? { ...(b.query as Record<string, unknown>), limit: DAG_LIMITS.nodes } : b.query);
          if (!r.data) { blocks.push({ ...b, error: r.error }); continue; }
          // 表格的表头：视图里给的 column_labels，其次是数据集、聚合里起的说明名；都没有就给空，由页面写「第 N 列」——不拿列名（键名）当表头
          const listed = b.type === 'table' || b.type === 'records' || b.type === 'dag' || b.type === 'gantt' || b.type === 'flow';
          const given = listed && isObj(b.column_labels) ? b.column_labels as Record<string, string> : {};
          const columns = r.data.columns.map((c) => (listed ? publicColumn({ ...c, label: Object.hasOwn(given, c.name) ? given[c.name] : c.labeled ? c.label : '' }) : publicColumn(c)));
          // 记录卡的来源链接先在服务端核一遍：每行每个链接给 { href, host }，不认的给 null（页面再核一次）
          // 跳到本台别的页签的链接（{ view, params }）不是网址：这一位给 null，页面按视图键和行值自己拼台内地址
          const links = b.type === 'records' && Array.isArray(b.links) ? b.links as { col?: string }[] : [];
          const q = b.query;
          blocks.push({ ...b, data: { ...r.data, columns }, ...(b.type === 'records' ? { link_targets: r.data.rows.map((row) => links.map((l) => (typeof l.col === 'string' ? safeLink(row[l.col]) : null))) } : {}), ...(isDag ? { graph_meta: dagGraphMeta(q) } : {}) });
        }
      }
      if (revision !== await this.tableRevision(await this.load())) throw new BenchError('conflict', '读取期间数据已改变，请刷新后重试');
      for (const [index, b] of blocks.entries()) if (b.type === 'table' && b.data && !b.error) {
        const q = b.query as Record<string, unknown>;
        b.table_context = { view: view.key, block: index, version, params, revision: tableDigest([revision, version, view.key, index, params, q]) };
        // #1285 行内编辑：可编辑列放在块上（不进 table_context，那份上下文要原样回传，多一个键会被 tableTarget 拒）
        if (Array.isArray(b.editable) && b.editable.length) b.editable = b.editable.slice();
        // #1285 行内编辑：页面要按主键定位这一格，还要在本地先拦必填与取值；这些只在数据集定义上，输出列（OutColumn）不带。
        // 只给声明了 editable 的表格块补上，别的块与别的调用方的应答不变。服务端 updateCell 仍逐项再判，这里不替代它。
        if (Array.isArray(b.editable) && b.editable.length) {
          // b.data 在这个循环里被推成 {}，显式标注一次再取 columns，免得带空值检查的服务端类型核报 TS2339
          const data = b.data as { columns: OutColumn[]; rows: Record<string, unknown>[]; truncated?: boolean };
          const ds = defs.get(String(planQuery(q, defs, { params }).dataset));
          if (ds && data.columns.length) data.columns = data.columns.map((c) => {
            const def = ds.columns.find((x) => x.name === c.name);
            if (!def) return c;
            return { ...c, ...(ds.key.includes(c.name) ? { key: true } : {}), ...(def.auto ? { auto: true } : {}), ...(def.required ? { required: true } : {}), ...(def.values !== undefined ? { values: def.values } : {}) };
          });
        }
      }
      const allViewItems = doc.views.map((x) => ({ key: x.key, title: x.title, ...(x.report_only === true ? { report_only: true } : {}) }));
      const publicViewItems = allViewItems.filter((x) => !x.report_only);
      const outViews = opts.includeReportOnly === false && publicViewItems.length > 0 ? publicViewItems : allViewItems;
      // 变更游标（docs/task-graph-step1.md 第五节之六）：和 changeCursor 同一算法、在同一个排队槽里算，页面拿它和 /changes 的回答比
      return {
        title: doc.title,
        version,
        active_version: active,
        views: outViews,
        view: { key: view.key, title: view.title, ...(view.report_only === true ? { report_only: true } : {}) },
        filters,
        params,
        blocks,
        cursor: cursorOf(revision, active),
      };
    });
  }
  /**
   * 变更游标：台库与视图有任何变化（行写入、数据集定义、快照恢复、视图保存或回滚）就变，没变化就不变。
   * 维度与取数修订相同（bs_writes、bs_changes 的最大编号与数据集定义），再加当前启用的视图版本。工作台变量不在里面（第 1 步不随变量刷新）。
   */
  changeCursor() {
    return this.serial(async () => ({ cursor: cursorOf(await this.tableRevision(await this.load()), await this.activeVersion()) }));
  }
  /** A read identity changes on any data/schema/view mutation, including restore and same-timestamp writes. */
  private async tableRevision(defs: Map<string, DatasetDef>): Promise<string> {
    const writes = await this.conn.all('SELECT MAX(id) AS n FROM bs_writes');
    const changes = await this.conn.all('SELECT MAX(id) AS n FROM bs_changes');
    // 出报告不写 bs_writes / bs_changes：报告清单（_reports）的取数标识、变更游标要跟着报告变（#1197 评审 R2）。
    // 台里还没有报告表时不加这一项，原有台的标识照旧不变
    const reports = await this.hasReports() ? Number((await this.conn.all('SELECT MAX(id) AS n FROM bs_reports'))[0]?.n ?? 0) : null;
    const review = await this.meta('report_review_revision');
    return tableDigest([this.slug, Array.from(defs.values()), Number(writes[0]?.n ?? 0), Number(changes[0]?.n ?? 0), ...(reports === null ? [] : [{ reports }]), ...(review === null ? [] : [{ review }])]);
  }

  /** Resolve only a saved table; the browser may not supply a dataset/query. Run entirely in one queue slot. */
  private async tableRead(raw: TableTarget, reports = false, ownGuard = false) {
    const target = tableTarget(raw);
    const { version, active, doc } = await this.viewDoc(target.version);
    const view = doc.views.find(v => v.key === target.view), block = view?.blocks[target.block];
    if (!view || !block || block.type !== 'table') throw new BenchError('not_found', '这个位置不是表格');
    // 报告清单的表格：导出、行详情（含原行）和取数同一道门，要本台的报告读权限；没有的一行都不读（#1197 评审 R1）
    if (isObj(block.query) && block.query.dataset === REPORT_LIST_DATASET && reports !== true) throw new BenchError('invalid', '这个表格是本台的报告清单，要有读本台报告的权限', [REPORT_READ_REQUIRED]);
    const own = await this.load(), defs = await this.withSystem(own), params: Record<string, string> = {};
    const given = target.params ?? {};
    for (const b of view.blocks) if (b.type === 'filter-bar') for (const field of b.fields as FilterField[]) {
      const v = Object.hasOwn(given, field.name) ? given[field.name] : undefined;
      if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > 200)) throw new BenchError('invalid', '筛选参数写法不对');
      const value = typeof v === 'string' && v !== '' ? v : field.default ?? '';
      if (value !== '') params[field.name] = value;
    }
    const revision = tableDigest([await this.tableRevision(own), version, view.key, target.block, params, block.query]);
    // ownGuard：调用方自己核要动的那一格变没变，这里只要求视图还是生效的那一版
    if (target.revision !== revision && !(ownGuard && version === active)) throw new BenchError('conflict', '数据、筛选或版本已改变，请刷新后重新操作');
    return { target, version, view, block, defs, params, revision };
  }

  /** All matching results, ignoring the table's display limit/offset; bounded by the existing dataset cap. */
  tableExport(target: TableTarget, reports = false) {
    return this.serial(async () => {
      const x = await this.tableRead(target, reports), query = x.block.query as Record<string, unknown>;
      const rows: Record<string, unknown>[] = [];
      let columns: OutColumn[] = [], room: number = BENCH_LIMITS.resultChars;
      for (let offset = 0; offset <= BENCH_LIMITS.rows; offset += BENCH_LIMITS.queryLimit) {
        const page = await this.runQuery(x.defs, { ...query, offset, limit: BENCH_LIMITS.queryLimit }, x.params, room);
        rows.push(...page.rows); room -= page.chars; columns = page.columns;
        if (rows.length > BENCH_LIMITS.rows) throw new BenchError('limit', '完整导出超过行数上限，未生成截断文件');
        if (!page.truncated) break;
      }
      const labels = isObj(x.block.column_labels) ? x.block.column_labels as Record<string, string> : {};
      const names = Array.isArray(x.block.columns) ? x.block.columns as string[] : columns.map(c => c.name);
      const selected = names.map(name => columns.find(c => c.name === name)).filter((c): c is OutColumn => !!c);
      if (selected.length !== names.length) throw new BenchError('conflict', '列定义已改变，请刷新后重新导出');
      await this.tableRead(target, reports); // Detect writes by a different process during a paged export; never publish mixed generations.
      return { version: x.version, view: x.view.key, title: String(x.block.title ?? x.view.title), params: x.params, revision: x.revision,
        columns: selected.map(c => publicColumn({ ...c, label: Object.hasOwn(labels, c.name) ? labels[c.name] : c.labeled ? c.label : '' })), rows, row_count: rows.length, truncated: false,
        value_labels: isObj(x.block.value_labels) ? x.block.value_labels as Record<string, unknown> : undefined,
        reports: isObj(query) && query.dataset === REPORT_LIST_DATASET };
    });
  }

  /** Re-read the exact displayed result row in the same query/context; never silently move to newer data. */
  tableRow(target: TableTarget, rowIndex: number, expected: unknown, includeOriginal = false, reports = false) {
    return this.serial(async () => {
      const x = await this.tableRead(target, reports), query = x.block.query as Record<string, unknown>;
      const original = planQuery(query, x.defs, { params: x.params });
      if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= original.limit || !isObj(expected)) throw new BenchError('invalid', '要选择表格里的一条有效记录');
      const result = await this.runQuery(x.defs, { ...query, offset: Number(query.offset ?? 0) + rowIndex, limit: 1 }, x.params, BENCH_LIMITS.resultChars);
      const row = result.rows[0];
      if (!row || canonical(row) !== canonical(expected)) throw new BenchError('conflict', '所选记录已改变，请刷新后重新打开');
      // Original row fields are selected from this table's own dataset and inherited filters, never another bench.
      const ds = x.defs.get(original.dataset)!;
      const grouped = Array.isArray(query.group) && query.group.length > 0 || Array.isArray(query.measures) && query.measures.length > 0;
      let sourceRows: Record<string, unknown>[] = [], sourceTruncated = false;
      if (includeOriginal) {
        const groups = Array.isArray(query.group) ? query.group as string[] : [];
        const baseFilter = Array.isArray(query.filter) ? query.filter : [];
        const groupFilter = groups.map(col => row[col] === null ? { col, op: 'is_null' } : { col, op: 'in', values: [row[col]] });
        if (baseFilter.length + groupFilter.length <= BENCH_LIMITS.filters) {
          const spec = grouped ? { dataset: ds.name, filter: [...baseFilter, ...groupFilter], limit: 200 }
            : { ...query, select: ds.columns.map(c => c.name), offset: Number(query.offset ?? 0) + rowIndex, limit: 1 };
          const raw = await this.runQuery(x.defs, spec, x.params, BENCH_LIMITS.resultChars);
          sourceRows = raw.rows; sourceTruncated = raw.truncated;
        }
      }
      await this.tableRead(target, reports);
      const filterLabels = Object.fromEntries(x.view.blocks.filter(b => b.type === 'filter-bar').flatMap(b => (b.fields as FilterField[]).map(f => [f.name, f.label ?? '筛选项'])));
      return { version: x.version, view: x.view.key, params: x.params, filter_labels: filterLabels, revision: x.revision, dataset: ds.name, dataset_title: ds.title,
        // #1287：数据集说明（同一份定义里已有的字段，只读）；抽屉在名称旁给图标、悬停看全文
        dataset_description: ds.description ?? '',
        row, columns: result.columns.map(publicColumn), source_row: !grouped ? sourceRows[0] ?? null : null, source_rows: sourceRows, source_truncated: sourceTruncated,
        source_columns: sourceRows.length ? ds.columns.map(c => ({ name: c.name, label: c.label, type: c.type })) : [],
        source_status: sourceRows.length ? grouped ? 'group-rows' : 'original-row' : 'result-only',
        source_message: sourceRows.length ? (grouped ? '同批次、版本、当前筛选及本组范围的原行；最多展示 200 行，超过时明确标记。' : '同一台、同一批次/版本与筛选范围内的原行。') + ' 原证字段按原值显示，不推定原证已存在或可访问。' : '未取得可确认的原行或原证；只有当前结果与来源定位，不代表证据已经存在。' };
    });
  }

  /**
   * 表单提交：往表单绑定的数据集追加一行。只收表单里列出的字段，多给的拒收；校验、幂等键、上限都和 append 一样。
   * version 是页面取数时拿到的视图版本：这期间视图换了版，表单可能已经不是原来那个，拒绝，由页面刷新后再提交。
   */
  submitForm(target: { view: string; block: number; version: number }, values: unknown, ctx: WriteCtx) {
    return this.tx(async () => {
      if (!isObj(target) || typeof target.view !== 'string' || !Number.isInteger(target.block) || !Number.isInteger(target.version)) throw new BenchError('invalid', '要写明是哪个视图（view）的第几个组件（block，从 0 数）和页面拿到的视图版本（version）');
      const { active, doc } = await this.viewDoc(undefined);
      if (target.version !== active) throw new BenchError('conflict', `页面是第 ${target.version} 版的，现在生效的是第 ${active} 版：刷新之后再提交`, [`active_version=${active}`]);
      const block = doc.views.find((x) => x.key === target.view)?.blocks[target.block];
      if (!block || block.type !== 'form') throw new BenchError('not_found', '这个位置不是表单');
      if (!isObj(values)) throw new BenchError('invalid', '表单的内容须为对象');
      const fields = block.fields as string[];
      const extra = Object.keys(values).filter((k) => !fields.includes(k));
      if (extra.length) throw new BenchError('invalid', `表单里没有这些字段：${extra.map((k) => k.slice(0, 48)).join('、')}`);
      // 表单引用的数据集或列后来被删了：取数时说这个表单坏了，提交也一样拒，不收剩下的那部分字段
      const ds = (await this.load()).get(String(block.dataset));
      if (!ds || fields.some((f) => !ds.columns.some((c) => c.name === f))) throw new BenchError('invalid', '表单引用的数据集或列现在已经不在了');
      const res = await this.appendIn(ds.name, [values], ctx, 'form');
      return { ...res, form: { view: target.view, block: target.block } };
    });
  }

  /**
   * #1285 按主键更新单格：表格块的行内编辑写回本台数据集。
   *
   * 只改一格——不批量、不新增行、不改主键列或 auto 列。列类型与 values 一律在服务端判（不依赖前端）；
   * 改动人与时间沿用 logged() 写进 bs_writes 与 bs_dataset_catalog 的 updated_by / updated_at，不另建审计表。
   *
   * target 是表格取数时拿到的那份上下文（和导出、行详情同一个 tableTarget 校验）。
   * key 要给齐数据集的主键列；expect 可选，是这一格原来的值，给了就按「值没变才写」处理，防止覆盖别人刚改的值。
   * 没给 expect 时靠 revision 兜底，对不上就拒。给了就不看 revision：台上随便哪个数据集写一笔它都会变，
   * 只认它的话，连着改第二格、或者别处正有人写数据，都会被说成「已经被别人改过」。
   * 整笔在一个事务里：定位 → 校验 → 更新 → 记审计，任何一步失败整笔回滚，不留半写。
   */
  updateCell(target: unknown, cell: unknown, ctx: WriteCtx) {
    return this.tx(async () => {
      const x = await this.tableRead(target as TableTarget, false, isObj(cell) && Object.hasOwn(cell, 'expect'));
      const query = x.block.query as Record<string, unknown>;
      const ds = x.defs.get(String(planQuery(query, x.defs, { params: x.params }).dataset));
      if (!ds) throw new BenchError('not_found', '这个表格引用的数据集现在不在了');
      if (ds.source !== undefined) throw new BenchError('unsupported', '数据集 ' + ds.name + ' 是系统数据集，只读');
      if (!isObj(cell)) throw new BenchError('invalid', '要写明改哪一格（cell）');
      const c = cell as Record<string, unknown>;
      const extraKeys = Object.keys(c).filter((k) => !['key', 'column', 'value', 'expect'].includes(k));
      if (extraKeys.length) throw new BenchError('invalid', 'cell 里没有这些字段：' + extraKeys.map((k) => k.slice(0, 48)).join('、'));
      const editable = Array.isArray(x.block.editable) ? x.block.editable as string[] : [];
      const column = c.column;
      if (typeof column !== 'string' || !column) throw new BenchError('invalid', '要给列名（column）');
      const col = ds.columns.find((y) => y.name === column);
      if (!col) throw new BenchError('invalid', '数据集 ' + ds.name + ' 没有列 ' + column.slice(0, 48));
      if (!ds.key.length) throw new BenchError('unsupported', '数据集 ' + ds.name + ' 没有主键，不能按主键改');
      if (ds.key.includes(column)) throw new BenchError('invalid', '主键列 ' + column + ' 不能改');
      if (col.auto === true) throw new BenchError('invalid', '自增列 ' + column + ' 不能改');
      if (!editable.includes(column)) throw new BenchError('invalid', '列 ' + column + ' 没有在 editable 里声明，不能在这里改');
      if (hasProvenance(ds)) throw new BenchError('unsupported', '数据集 ' + ds.name + ' 是公共区的，只能追加（改格不收）');
      if (!isObj(c.key)) throw new BenchError('invalid', '要给主键（cell.key）');
      const key = c.key as Record<string, unknown>;
      const keyNames = Object.keys(key);
      if (keyNames.some((k) => !ds.key.includes(k))) throw new BenchError('invalid', '主键里只能有 ' + ds.key.join('、'));
      if (ds.key.some((k) => !keyNames.includes(k))) throw new BenchError('invalid', '主键要给齐：' + ds.key.join('、'));
      if (!Object.hasOwn(c, 'value')) throw new BenchError('invalid', '要给新值（value，清空用 null）');
      const typed = coerceValue(col.type, c.value);
      if ('error' in typed) throw new BenchError('invalid', '列 ' + column + '：' + typed.error);
      if (typed.value === null && col.required) throw new BenchError('invalid', '列 ' + column + '：必填，不能清空');
      if (typed.value !== null && col.values !== undefined && !valueKeyMatches(col.values, col.type, typed.value)) {
        throw new BenchError('invalid', '列 ' + column + '：只能是 ' + Object.keys(col.values).join('、'));
      }
      const keyVals: (string | number | null)[] = [];
      for (const k of ds.key) {
        const kc = ds.columns.find((y) => y.name === k)!;
        const kv = coerceValue(kc.type, key[k]);
        if ('error' in kv) throw new BenchError('invalid', '主键列 ' + k + '：' + kv.error);
        if (kv.value === null) throw new BenchError('invalid', '主键列 ' + k + ' 不能为空');
        keyVals.push(kv.value);
      }
      const expectGiven = Object.hasOwn(c, 'expect');
      let expectVal: string | number | null = null;
      if (expectGiven) {
        const ex = coerceValue(col.type, c.expect);
        if ('error' in ex) throw new BenchError('invalid', 'expect：' + ex.error);
        expectVal = ex.value;
      }
      const tbl = physTable(ds.name);
      const where = ds.key.map((k) => physCol(k) + ' = ?').join(' AND ');
      const current = await this.conn.all('SELECT ' + physCol(column) + ' AS v FROM ' + tbl + ' WHERE ' + where, keyVals);
      if (!current.length) throw new BenchError('not_found', '这一行已经不在了，请刷新');
      if (current.length > 1) throw new BenchError('conflict', '主键对上了不止一行，不能改');
      const before = current[0].v as string | number | null;
      const norm = (v: unknown) => (v === null || v === undefined ? null : String(v));
      // 先看是不是已经是要写的值：上一次存上了、应答丢在路上，再存一次不该说成「被别人改过」
      if (norm(before) === norm(typed.value)) {
        return { dataset: ds.name, column, value: decodeValue(col.type, typed.value), updated: 0, revision: x.revision, unchanged: true };
      }
      if (expectGiven && norm(before) !== norm(expectVal)) throw new BenchError('conflict', '这一行已经被别人改过，已恢复为原值，请刷新后再改');
      await this.checkRefs(ds, [], [{ column, value: typed.value }]);
      // 改单格后整行不一定自洽（改原件的摘要会让它的副本对不上；改 kind 会让副本指向派生件），所以写完整表核一遍
      const res = await this.logged(ds, 'cell-update', { key: keyVals, column, value: typed.value }, ctx, async () => {
        // 前像与 UPDATE 在同一事务里读整行：本连接串行，外面读列值到进事务之间不会插入写
        const beforeRow = this.rowImages.writes === null ? [] : await this.conn.all('SELECT ' + ds.columns.map((y) => physCol(y.name)).join(', ') + ' FROM ' + tbl + ' WHERE ' + where, keyVals);
        const n = await this.conn.run('UPDATE ' + tbl + ' SET ' + physCol(column) + ' = ? WHERE ' + where, [typed.value, ...keyVals]);
        // 主键定位到的行必须在，且只能是一行：0 行说明这一行刚被删，多于 1 行说明主键没有唯一约束——一律整笔回滚
        if (n !== 1) throw new BenchError('conflict', '改的时候这一行变了，请刷新后再改');
        await this.verifyRefGroups(ds, [{ key: keyVals, cols: [column], row: null }]);
        // 改一格之后整表核一遍：改原件的摘要会让指向它的副本对不上，改 kind 会让副本指向派生件——
        // 只核「改完后的这一行」看不出这些（评审 R2 的 P4/P13/P15）
        await this.verifyLineage(ds);
        return {
          dataset: ds.name, op: 'cell-update', rows: 1, row_count: 0, updated: 1,
          ...(beforeRow.length ? { row_images: [{ op: 'cell-update', key: keyVals, row: Object.values(beforeRow[0]) as unknown[], seq: 0 }] } : {}),
        };
      });
      return { ...res, column, value: decodeValue(col.type, typed.value), updated_by: ctx.actor, updated_at: ctx.at };
    });
  }
  // —— 视图描述与版本 ——
  private async activeVersion(): Promise<number> { return Number((await this.meta('active_view')) ?? 0); }
  /** 读当前生效的视图描述，或指定的某一版；还没有任何版本时返回 null */
  getView(version?: number) {
    return this.serial(async () => {
      const active = await this.activeVersion(), v = version ?? active;
      if (!v) return null;
      const r = Number.isSafeInteger(v) ? await this.conn.all('SELECT version, content, sha256, author, note, at FROM bs_view_versions WHERE version = ?', [v]) : [];
      if (!r.length) throw new BenchError('not_found', `没有视图第 ${String(version)} 版`);
      return { version: Number(r[0].version), active_version: active, content: JSON.parse(String(r[0].content)) as unknown, sha256: String(r[0].sha256), author: String(r[0].author), note: String(r[0].note), at: Number(r[0].at) };
    });
  }
  /**
   * 保存一份新的视图描述：成为新版本并生效。base 是「我是基于第几版改的」（还没有版本时给 0）；
   * 这期间生效版本变了就拒绝，由改的人看过最新版再存。内容和生效版本一样就不产生新版本。
   */
  putView(doc: unknown, ctx: WriteCtx & { base: number }, fence?: MainStoreFence) {
    const viewFence = this.primaryPath && this.conn.dialect === 'sqlite' ? fence : undefined;
    return this.tx(async () => {
      const c = checkCtx(ctx, true), active = await this.activeVersion();
      if (ctx.base !== active) throw new BenchError('conflict', `你是基于第 ${String(ctx.base)} 版改的，现在生效的是第 ${active} 版：看过最新版再保存`, [`active_version=${active}`]);
      const text = canonical(doc);
      if (Buffer.byteLength(text, 'utf8') > BENCH_LIMITS.viewBytes) throw new BenchError('limit', `视图描述超过 ${BENCH_LIMITS.viewBytes} 字节`);
      const errs = validateViewDoc(doc, await this.withSystem(await this.load()));
      // view_put 的工具定义里只有 doc 的大致形状（#861），被拒时指向完整契约
      if (errs.length) throw new BenchError('invalid', `视图描述有 ${errs.length} 处不合格，未保存。每种组件的键、必填、上限见技能 wm-data-views 的 references/view-doc-schema.json`, errs.slice(0, 50));
      const sum = sha256(text);
      if (active) {
        const cur = await this.conn.all('SELECT sha256 FROM bs_view_versions WHERE version = ?', [active]);
        if (cur.length && cur[0].sha256 === sum) return { version: active, active_version: active, unchanged: true, sha256: sum };
      }
      const carries = await this.compatibleBindingCarry(doc as ViewDoc);
      if (carries.length && !viewFence) throw new BenchError('unsupported', '自动沿用报告绑定要求主库判权围栏');
      const version = Number((await this.conn.all('SELECT MAX(version) AS m FROM bs_view_versions'))[0].m ?? 0) + 1;
      await this.conn.run('INSERT INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (?, ?, ?, ?, ?, ?)', [version, text, sum, c.actor, c.note, c.at]);
      await this.setMeta('active_view', String(version));
      await this.carryBindings(carries, version, sum, c);
      await this.bumpRevision('view_revision');
      // 只留最近若干版；生效的那一版不清
      await this.conn.run('DELETE FROM bs_view_versions WHERE version <= ? AND version <> ?', [version - BENCH_LIMITS.viewVersions, version]);
      await this.change('view.put', 'views', active, version, c);
      return { version, active_version: version, unchanged: false, sha256: sum };
    }, viewFence);
  }
  /** 让某个旧版本重新生效：只移指针，不产生新版本、不删版本。旧版本引用的数据集或列已经不在了就拒绝 */
  rollbackView(to: number, ctx: WriteCtx & { base: number }, fence?: MainStoreFence) {
    const viewFence = this.primaryPath && this.conn.dialect === 'sqlite' ? fence : undefined;
    return this.tx(async () => {
      const c = checkCtx(ctx, true), active = await this.activeVersion();
      if (ctx.base !== active) throw new BenchError('conflict', `你看到的生效版本是第 ${String(ctx.base)} 版，现在是第 ${active} 版`, [`active_version=${active}`]);
      const r = Number.isSafeInteger(to) ? await this.conn.all('SELECT content, sha256 FROM bs_view_versions WHERE version = ?', [to]) : [];
      if (!r.length) throw new BenchError('not_found', `没有视图第 ${String(to)} 版`);
      if (to === active) return { active_version: active, unchanged: true };
      const errs = validateViewDoc(JSON.parse(String(r[0].content)), await this.withSystem(await this.load()));
      if (errs.length) throw new BenchError('invalid', `第 ${to} 版引用的数据集或列现在已经不在了，不能生效`, errs.slice(0, 50));
      const next = JSON.parse(String(r[0].content)) as ViewDoc;
      await this.assertReportSourcesUnchanged(next); // 回退仍保留原有更保守的取数边界。
      const carries = await this.compatibleBindingCarry(next);
      if (carries.length && !viewFence) throw new BenchError('unsupported', '自动沿用报告绑定要求主库判权围栏');
      await this.setMeta('active_view', String(to));
      await this.carryBindings(carries, to, String(r[0].sha256), c);
      await this.bumpRevision('view_revision');
      await this.change('view.rollback', 'views', active, to, c);
      return { active_version: to, unchanged: false };
    }, viewFence);
  }
  // —— 卡片的常量、变量（第 5 步：从主库 workbench_vars 搬过来）——
  /** 这个库里已经有（并试读过）bs_vars 了 */
  private varsReady = false;
  /** bs_row_images 建好、守卫装上以后为真（本次连接内不再查目录）；见 ensureRowImages */
  private rowImagesReady = false;
  /**
   * 第一次写常量、变量时建 bs_vars（附加的表，不升版本号）。只有 WM_VARS_STORE 是 shadow、bench 才会写；
   * main 档下台库和原来逐字一样。调用方已经在 serial / tx 里（一次只做一件事）
   */
  private async ensureVars(): Promise<void> {
    if (this.varsReady) return;
    for (const sql of this.kit.varsSchema) await this.conn.run(sql);
    for (const probe of this.kit.varsProbes) {
      try { await this.conn.all(probe); } catch (e) { throw new BenchError('unsupported', `台库 ${this.slug} 的 bs_vars 和这份代码不符`, [], e); }
    }
    this.varsReady = true;
  }
  /** 读的方法用：还没有 bs_vars 就当作空，不建表（迁移的 dry-run、比对在 main 档下也不动台库的结构） */
  private async hasVars(): Promise<boolean> {
    if (this.varsReady) return true;
    return (await this.conn.all(this.kit.varsExists)).length > 0;
  }
  // 规矩（乐观锁、常量的作者、审计）在 workbench-vars.ts；这里只做按 revision 条件的读写，写入一律带期望 revision 或「没有才建」
  private varRow(r: Record<string, unknown>): BenchVarRow {
    return { key: String(r.key), kind: String(r.kind) === 'const' ? 'const' : 'var', value: String(r.value), revision: Number(r.revision), updated_by: String(r.updated_by), owner: String(r.owner), created_at: String(r.created_at), updated_at: String(r.updated_at) };
  }
  varsList(prefix: string): Promise<BenchVarRow[]> {
    return this.serial(async () => {
      const rows = prefix
        ? (!(await this.hasVars()) ? [] : await this.conn.all('SELECT * FROM bs_vars WHERE substr(key, 1, ?) = ? ORDER BY key', [prefix.length, prefix]))
        : (!(await this.hasVars()) ? [] : await this.conn.all('SELECT * FROM bs_vars ORDER BY key'));
      return rows.map((r) => this.varRow(r));
    });
  }
  varGet(key: string): Promise<BenchVarRow | null> {
    return this.serial(async () => { if (!(await this.hasVars())) return null; const r = await this.conn.all('SELECT * FROM bs_vars WHERE key = ?', [key]); return r.length ? this.varRow(r[0] as Record<string, unknown>) : null; });
  }
  varCount(): Promise<number> {
    return this.serial(async () => (!(await this.hasVars()) ? 0 : Number((await this.conn.all('SELECT COUNT(*) AS n FROM bs_vars'))[0].n)));
  }
  /** 没有才建（revision 1）；已经有了返回 false（并发创建撞键） */
  varInsert(r: { key: string; kind: string; value: string; by: string; owner: string; at: string }): Promise<boolean> {
    return this.tx(async () => { await this.ensureVars(); await this.setMeta('vars_dirty', '1'); return !!(await this.conn.run('INSERT INTO bs_vars (key, kind, value, revision, updated_by, owner, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING', [r.key, r.kind, r.value, r.by, r.owner, r.at, r.at])); });
  }
  /** 比较并写：当前 revision 是 expected 才写，revision + 1；不是返回 false */
  varUpdate(r: { key: string; expected: number; kind: string; value: string; by: string; owner: string; at: string }): Promise<boolean> {
    return this.tx(async () => { await this.ensureVars(); await this.setMeta('vars_dirty', '1'); return !!(await this.conn.run('UPDATE bs_vars SET kind = ?, value = ?, revision = revision + 1, updated_by = ?, owner = ?, updated_at = ? WHERE key = ? AND revision = ?', [r.kind, r.value, r.by, r.owner, r.at, r.key, r.expected])); });
  }
  varDelete(key: string, expected: number): Promise<boolean> {
    return this.tx(async () => { await this.ensureVars(); await this.setMeta('vars_dirty', '1'); return !!(await this.conn.run('DELETE FROM bs_vars WHERE key = ? AND revision = ?', [key, expected])); });
  }
  /**
   * 照给的行原样落一份（shadow 档跟写、迁移用）：台库里没有，或台库的 revision 比给的小，才写；一样或更新的不动。
   * row 为 null 是「主库里这个键已经删了」：台库里有就删。返回实际写了几行
   */
  varForce(key: string, row: BenchVarRow | null): Promise<number> {
    return this.tx(async () => {
      await this.ensureVars();
      if (!row) return Number(await this.conn.run('DELETE FROM bs_vars WHERE key = ?', [key]));
      return this.putVarRow(row);
    });
  }
  /** 迁移：一批行照 varForce 的规矩落进来，一个事务。返回实际写了几行 */
  varsImport(rows: BenchVarRow[]): Promise<number> {
    return this.tx(async () => { await this.ensureVars(); let n = 0; for (const r of rows) n += await this.putVarRow(r); return n; });
  }
  private async putVarRow(r: BenchVarRow): Promise<number> {
    const cur = await this.conn.all('SELECT revision FROM bs_vars WHERE key = ?', [r.key]);
    if (cur.length && Number(cur[0].revision) >= r.revision) return 0;
    if (cur.length) await this.conn.run('DELETE FROM bs_vars WHERE key = ?', [r.key]);
    await this.conn.run('INSERT INTO bs_vars (key, kind, value, revision, updated_by, owner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [r.key, r.kind, r.value, r.revision, r.updated_by, r.owner, r.created_at, r.updated_at]);
    return 1;
  }
  /**
   * 和主库的同步点（workbench-vars.ts 的 syncCard 用）：
   *   mark  上一次两边确认一致时，主库那份行集合的摘要（从没同步过是 null）；
   *   dirty bench 档在台库里写过、还没确认写回主库（varInsert / varUpdate / varDelete 在同一个事务里记上，varsSynced 清掉）
   *   digest 台库现在的摘要（和上面两样一次读出来，不会读到一半被写入插进来）
   */
  varsSyncGet(): Promise<{ mark: string | null; dirty: boolean; digest: string; hotPending: boolean }> {
    return this.serial(async () => ({
      mark: await this.meta('vars_migrated'),
      dirty: (await this.meta('vars_dirty')) !== null,
      hotPending: (await this.meta('vars_hot_pending')) !== null,
      digest: varsDigestOf((!(await this.hasVars()) ? [] : await this.conn.all('SELECT * FROM bs_vars ORDER BY key')).map((r) => this.varRow(r))),
    }));
  }
  /**
   * 写回主库之后：记下主库那份现在的摘要（mark）；台库在同一个事务里算出的摘要也等于它，才清 dirty。
   * 这样别的写入已经进了台库、还没写回时（交错的两笔），dirty 留着，下次对同步点补写回，不会被当成「以主库为准」丢掉
   */
  varsSynced(mark: string): Promise<{ clean: boolean }> {
    return this.tx(async () => {
      await this.ensureVars();
      await this.setMeta('vars_migrated', mark);
      const clean = varsDigestOf((await this.conn.all('SELECT * FROM bs_vars ORDER BY key')).map((r) => this.varRow(r))) === mark;
      if (clean) await this.conn.run('DELETE FROM bs_meta WHERE k = ?', ['vars_dirty']);
      return { clean };
    });
  }
  /** 高频变量「有待落盘」（Redis 里有这张卡片还没落进台库的写入）：写进 Redis 之前记上，落盘、清掉 Redis 那份之后清 */
  varsHotPending(on: boolean): Promise<void> {
    return this.tx(async () => {
      if (on) await this.setMeta('vars_hot_pending', '1');
      else await this.conn.run('DELETE FROM bs_meta WHERE k = ?', ['vars_hot_pending']);
    });
  }
  /**
   * 高频变量落盘：Redis 里的那份以它为准，原样落进台库（行整行换掉；deleted 的删掉），记 dirty（之后由调用方写回主库、记同步点），一个事务。
   * 落盘期间这些键只在 Redis 里改（同一张卡片的读写排队），所以不用比 revision。返回落了几个键
   */
  varsApplyHot(entries: ({ deleted: true; key: string } | (BenchVarRow & { deleted?: false }))[]): Promise<number> {
    return this.tx(async () => {
      await this.ensureVars();
      await this.setMeta('vars_dirty', '1');
      for (const e of entries) {
        await this.conn.run('DELETE FROM bs_vars WHERE key = ?', [e.key]);
        if (!e.deleted) await this.conn.run('INSERT INTO bs_vars (key, kind, value, revision, updated_by, owner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [e.key, e.kind, e.value, e.revision, e.updated_by, e.owner, e.created_at, e.updated_at]);
      }
      return entries.length;
    });
  }
  /** 以主库为准：整张表换成给的行（原样，revision 也照抄），记同步点、清 dirty，一个事务。返回写了几行 */
  varsReplace(rows: BenchVarRow[], mark: string): Promise<number> {
    return this.tx(async () => {
      await this.ensureVars();
      await this.conn.run('DELETE FROM bs_vars');
      for (const r of rows) await this.conn.run('INSERT INTO bs_vars (key, kind, value, revision, updated_by, owner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [r.key, r.kind, r.value, r.revision, r.updated_by, r.owner, r.created_at, r.updated_at]);
      await this.setMeta('vars_migrated', mark);
      await this.conn.run('DELETE FROM bs_meta WHERE k = ?', ['vars_dirty']);
      return rows.length;
    });
  }
  /** 全部键的摘要：每个键的 kind、revision、owner、值的 sha256 按键排好再整体取 sha256（shadow 档比对、迁移的指纹用；不给值本身） */
  varsDigest(): Promise<{ count: number; sha256: string }> {
    return this.serial(async () => {
      const rows = (!(await this.hasVars()) ? [] : await this.conn.all('SELECT * FROM bs_vars ORDER BY key')).map((r) => this.varRow(r));
      return { count: rows.length, sha256: varsDigestOf(rows) };
    });
  }

  // —— 台的提交记录和附件（第 6 步：主库 app_data / app_files 的副本）——
  // 写一律由调用方先写主库、拿到主库那一行，再原样抄进来（app-data 服务）；这里不发 id、不生成时间。读给 WM_APP_DATA_STORE=bench 用。
  private appReady = false;
  private async ensureApp(): Promise<void> {
    if (this.appReady) return;
    for (const sql of this.kit.appSchema) await this.conn.run(sql);
    for (const probe of this.kit.appProbes) {
      try { await this.conn.all(probe); } catch (e) { throw new BenchError('unsupported', `台库 ${this.slug} 的提交记录表和这份代码不符`, [], e); }
    }
    this.appReady = true;
  }
  private async hasApp(): Promise<boolean> {
    if (this.appReady) return true;
    return (await this.conn.all(this.kit.appExists)).length > 0;
  }
  private async appAll(): Promise<{ data: AppDataRow[]; files: AppFileRow[] }> {
    if (!(await this.hasApp())) return { data: [], files: [] };
    return { data: (await this.conn.all('SELECT * FROM bs_app_data ORDER BY id')).map(appDataRowOf), files: (await this.conn.all('SELECT * FROM bs_app_files ORDER BY id')).map(appFileRowOf) };
  }
  /** 两份的摘要（和主库那份比；不给内容） */
  appDigest(): Promise<{ data: number; files: number; sha256: string }> {
    return this.serial(async () => { const a = await this.appAll(); return { data: a.data.length, files: a.files.length, sha256: appDigestOf(a.data, a.files) }; });
  }
  /** 删卡片前的规模（只给数）：没删的提交几条、多大，附件几个、多大 */
  appCounts(): Promise<{ submissions: number; submission_bytes: number; files: number; file_bytes: number }> {
    return this.serial(async () => {
      if (!(await this.hasApp())) return { submissions: 0, submission_bytes: 0, files: 0, file_bytes: 0 };
      const d = await this.conn.all("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(data)), 0) AS b FROM bs_app_data WHERE deleted_at = ''");
      const f = await this.conn.all("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM bs_app_files WHERE deleted_at = ''");
      return { submissions: Number(d[0].n), submission_bytes: Number(d[0].b), files: Number(f[0].n), file_bytes: Number(f[0].b) };
    });
  }
  appDataPage(beforeId: number, limit: number): Promise<AppDataRow[]> {
    return this.serial(async () => {
      if (!(await this.hasApp())) return [];
      const rows = beforeId > 0
        ? await this.conn.all("SELECT * FROM bs_app_data WHERE deleted_at = '' AND id < ? ORDER BY id DESC LIMIT ?", [beforeId, limit])
        : await this.conn.all("SELECT * FROM bs_app_data WHERE deleted_at = '' ORDER BY id DESC LIMIT ?", [limit]);
      return rows.map(appDataRowOf);
    });
  }
  appDataByIdem(key: string): Promise<AppDataRow | null> {
    return this.serial(async () => {
      if (!(await this.hasApp())) return null;
      const r = await this.conn.all('SELECT * FROM bs_app_data WHERE idempotency_key = ?', [key]);
      return r.length ? appDataRowOf(r[0]) : null;
    });
  }
  /** 没软删的附件（软删的和不存在的一样，给 null） */
  appFileById(id: number): Promise<AppFileRow | null> {
    return this.serial(async () => {
      if (!(await this.hasApp())) return null;
      const r = await this.conn.all("SELECT * FROM bs_app_files WHERE id = ? AND deleted_at = ''", [id]);
      return r.length ? appFileRowOf(r[0]) : null;
    });
  }
  appFileIdsExisting(ids: number[]): Promise<number[]> {
    return this.serial(async () => {
      if (!(await this.hasApp())) return [];
      const out: number[] = [];
      for (const id of new Set(ids)) if ((await this.conn.all("SELECT 1 AS x FROM bs_app_files WHERE id = ? AND deleted_at = ''", [id])).length) out.push(id);
      return out;
    });
  }
  appFilePage(beforeId: number, limit: number): Promise<AppFileRow[]> {
    return this.serial(async () => {
      if (!(await this.hasApp())) return [];
      const rows = beforeId > 0
        ? await this.conn.all("SELECT * FROM bs_app_files WHERE deleted_at = '' AND id < ? ORDER BY id DESC LIMIT ?", [beforeId, limit])
        : await this.conn.all("SELECT * FROM bs_app_files WHERE deleted_at = '' ORDER BY id DESC LIMIT ?", [limit]);
      return rows.map(appFileRowOf);
    });
  }
  /** #1587 第 2 片：按一组 id 取（一次查询；软删的不要）。次序照传入的 id，调用方给的是倒序的一页 */
  appFilesByIds(ids: number[]): Promise<AppFileRow[]> {
    return this.serial(async () => {
      if (!(await this.hasApp()) || ids.length === 0) return [];
      const rows = await this.conn.all(`SELECT * FROM bs_app_files WHERE deleted_at = '' AND id IN (${ids.map(() => '?').join(',')})`, ids);
      const byId = new Map(rows.map((r) => [Number(r.id), appFileRowOf(r)]));
      return ids.map((id) => byId.get(id)).filter((r) => r !== undefined);
    });
  }
  appFileCount(): Promise<number> {
    return this.serial(async () => (!(await this.hasApp()) ? 0 : Number((await this.conn.all("SELECT COUNT(*) AS n FROM bs_app_files WHERE deleted_at = ''"))[0].n)));
  }
  /** 照主库那一行原样落一份（有同 id 的整行换掉） */
  appDataPut(r: AppDataRow): Promise<void> {
    return this.tx(async () => {
      await this.ensureApp();
      await this.conn.run('DELETE FROM bs_app_data WHERE id = ?', [r.id]);
      await this.conn.run('INSERT INTO bs_app_data (id, data, created_by, created_at, deleted_at, idempotency_key, submitter_principal) VALUES (?, ?, ?, ?, ?, ?, ?)', [r.id, r.data, r.created_by, r.created_at, r.deleted_at, r.idempotency_key, r.submitter_principal]);
    });
  }
  appFilePut(r: AppFileRow): Promise<void> {
    return this.tx(async () => {
      await this.ensureApp();
      await this.conn.run('DELETE FROM bs_app_files WHERE id = ?', [r.id]);
      await this.conn.run('INSERT INTO bs_app_files (id, original_name, mime, size, storage_path, created_by, created_at, note, sha256, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [r.id, r.original_name, r.mime, r.size, r.storage_path, r.created_by, r.created_at, r.note, r.sha256, r.deleted_at]);
    });
  }
  /** 主库那一行已经没了（写到一半撤回）：这边也去掉 */
  appDataDrop(id: number): Promise<void> {
    return this.tx(async () => { if (await this.hasApp()) await this.conn.run('DELETE FROM bs_app_data WHERE id = ?', [id]); });
  }
  appFileDrop(id: number): Promise<void> {
    return this.tx(async () => { if (await this.hasApp()) await this.conn.run('DELETE FROM bs_app_files WHERE id = ?', [id]); });
  }
  /** 以主库为准整份换掉（迁移、对不上时重抄），一个事务。返回写了几行 */
  appReplace(data: AppDataRow[], files: AppFileRow[]): Promise<number> {
    return this.tx(async () => {
      await this.ensureApp();
      await this.conn.run('DELETE FROM bs_app_data');
      await this.conn.run('DELETE FROM bs_app_files');
      for (const r of data) await this.conn.run('INSERT INTO bs_app_data (id, data, created_by, created_at, deleted_at, idempotency_key, submitter_principal) VALUES (?, ?, ?, ?, ?, ?, ?)', [r.id, r.data, r.created_by, r.created_at, r.deleted_at, r.idempotency_key, r.submitter_principal]);
      for (const r of files) await this.conn.run('INSERT INTO bs_app_files (id, original_name, mime, size, storage_path, created_by, created_at, note, sha256, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [r.id, r.original_name, r.mime, r.size, r.storage_path, r.created_by, r.created_at, r.note, r.sha256, r.deleted_at]);
      return data.length + files.length;
    });
  }

  viewVersions(): Promise<ViewVersion[]> {
    return this.serial(async () => {
      const active = await this.activeVersion();
      const rows = await this.conn.all('SELECT version, sha256, author, note, at FROM bs_view_versions ORDER BY version DESC');
      return rows.map((r) => ({ version: Number(r.version), sha256: String(r.sha256), author: String(r.author), note: String(r.note), at: Number(r.at), active: Number(r.version) === active }));
    });
  }
  /** 两个版本之间的差异 */
  diffViews(a: number, b: number): Promise<JsonDiff[]> {
    return this.serial(async () => {
      const get = async (v: number) => {
        const r = Number.isSafeInteger(v) ? await this.conn.all('SELECT content FROM bs_view_versions WHERE version = ?', [v]) : [];
        if (!r.length) throw new BenchError('not_found', `没有视图第 ${String(v)} 版`);
        return JSON.parse(String(r[0].content)) as unknown;
      };
      return diffJson(await get(a), await get(b));
    });
  }

  /** 变更记录（新的在前）：视图保存与回退、列定义变更、快照与退回 */
  changes(limit = 100) {
    return this.serial(async () => {
      const rows = await this.conn.all('SELECT id, kind, target, from_version, to_version, actor, note, at FROM bs_changes ORDER BY id DESC LIMIT ?', [Math.max(1, Math.min(500, Math.floor(limit) || 100))]);
      return rows.map((r) => ({ id: Number(r.id), kind: String(r.kind), target: String(r.target), from: Number(r.from_version), to: Number(r.to_version), actor: String(r.actor), note: String(r.note), at: Number(r.at) }));
    });
  }
  /** 写入记录（新的在前）：只有摘要，没有内容 */
  writes(limit = 100) {
    return this.serial(async () => {
      const rows = await this.conn.all('SELECT id, dataset, op, body_sha256, row_count, actor, at FROM bs_writes ORDER BY id DESC LIMIT ?', [Math.max(1, Math.min(500, Math.floor(limit) || 100))]);
      return rows.map((r) => ({ id: Number(r.id), dataset: String(r.dataset), op: String(r.op), body_sha256: String(r.body_sha256), rows: Number(r.row_count), actor: String(r.actor), at: Number(r.at) }));
    });
  }

  /**
   * #1456 第三片：一个数据集最近的写入批次（新的在前），每行带「这个人现在能不能撤」的结论。
   * 口径与 undoWrite 一致：本人提交的、或有该台管理员判权（benchAdmin）；op 在可逐行撤的范围内；没被撤过；
   * 数据集有主键、前像表在、该批前像条数够、结构没变（undo_fence 链连得上）、目标行没被后续批次改过。
   * 只给结论和原因码，不读前像内容、不读请求体。真正的撤销仍在 undoWrite 的事务里再核一遍，这里只是给页面出按钮用。
   */
  datasetWrites(name: string, viewer: { actor: string; benchAdmin: boolean }, limit = 50) {
    return this.serial(async () => {
      const ds = await this.needOpen(name, '读写入记录');
      const n = Math.max(1, Math.min(500, Math.floor(limit) || 50));
      const rows = await this.conn.all('SELECT id, op, row_count, actor, at, result FROM bs_writes WHERE dataset = ? ORDER BY id DESC LIMIT ?', [name, n]);
      if (!rows.length) return [];
      const current = await this.datasetStamp(name);
      // 后续批次会不会挡住撤销要看该集全部批次，所以整份读出来按 id 排（和 undoWrite 同一条查询）
      const all = (await this.conn.all('SELECT id, op, actor, row_count, result FROM bs_writes WHERE dataset = ? ORDER BY id', [name]))
        .map((r) => ({ id: Number(r.id), op: String(r.op), actor: String(r.actor), rowCount: Number(r.row_count), result: JSON.parse(String(r.result)) as WriteResult & { undo_fence?: DatasetFence } }));
      const undone = new Set(all.filter((x) => typeof x.result.undo_of === 'number').map((x) => x.result.undo_of as number));
      const imagesPresent = async (writeId: number, rowCount: number): Promise<boolean> => {
        if (this.conn.dialect !== 'sqlite') return false;
        if (!(await this.conn.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bs_row_images'")).length) return false;
        return Number((await this.conn.all('SELECT COUNT(DISTINCT key) AS n FROM bs_row_images WHERE write_id = ?', [writeId]))[0].n) === rowCount;
      };
      const keysOf = async (writeId: number): Promise<Set<string>> => new Set((await this.conn.all('SELECT key FROM bs_row_images WHERE write_id = ?', [writeId])).map((r) => canonical(JSON.parse(String(r.key)))));
      const out: { id: number; dataset: string; op: string; rows: number; actor: string; at: number; undo_of: number | null; note: string | null; can_undo: boolean; undo_blocked: string | null; emptied?: EmptiedColumn[] }[] = [];
      for (const r of rows) {
        const id = Number(r.id), rec = all.find((x) => x.id === id)!;
        const later = all.filter((x) => x.id > id);
        let why: string | null = null;
        if (undone.has(id)) why = 'undone';
        else if (rec.actor !== viewer.actor && viewer.benchAdmin !== true) why = 'other';
        else if (!['append', 'upsert', 'cell-update'].includes(rec.op)) why = 'op';
        else if (!ds.key.length) why = 'nokey';
        else if (!(await imagesPresent(id, rec.rowCount))) why = 'images';
        else if (this.conn.dialect !== 'sqlite' || !all.every((x, i) => x.result.undo_fence?.id === current.id && x.result.undo_fence.generation === current.generation
          && x.result.undo_fence.revision === current.revision - (all.length - 1 - i))) why = 'stale';
        else {
          const keys = await keysOf(id);
          let touched = false;
          for (const x of later) { if ([...(await keysOf(x.id))].some((k) => keys.has(k))) { touched = true; break; } }
          if (touched) why = 'touched';
        }
        out.push({ id, dataset: name, op: rec.op, rows: rec.rowCount, actor: rec.actor, at: Number(r.at),
          undo_of: typeof rec.result.undo_of === 'number' ? rec.result.undo_of : null, note: typeof rec.result.note === 'string' ? rec.result.note : null,
          can_undo: why === null, undo_blocked: why, ...(rec.result.emptied ? { emptied: rec.result.emptied } : {}) });
      }
      return out;
    });
  }


  // —— 报告审阅流程：附加表与报告同台库，全部在同一事务内，不改变报告正文/论断/回应 ——
  private reviewReady = false;
  private async ensureReview(): Promise<void> {
    if (this.reviewReady) return;
    for (const sql of this.kit.reportReviewSchema) await this.conn.run(sql);
    this.reviewReady = true;
  }
  reportReviewGet(at: number, fence: MainStoreFence) {
    if (!fence) return Promise.reject(new BenchError('unsupported', '审阅看板要求主库判权围栏'));
    return this.tx(async () => {
      await this.ensureReview();
      return readReview(this.conn, this.slug, at, await this.hasReports());
    }, fence);
  }
  reportReviewMove(value: unknown, actor: string, at: number, fence: MainStoreFence) {
    if (!fence) return Promise.reject(new BenchError('unsupported', '审阅移动要求主库判权围栏'));
    return this.tx(async () => {
      const input = reviewMoveInput(value);
      await this.ensureReview();
      const result = await moveReview(this.conn, this.slug, input, actor, at, await this.hasReports());
      if (!('error' in result)) await this.setMeta('report_review_revision', String(Number(await this.meta('report_review_revision') ?? 0) + 1));
      return result;
    }, fence);
  }
  reportReviewColumnsPut(value: unknown, actor: string, at: number, fence: MainStoreFence) {
    if (!fence) return Promise.reject(new BenchError('unsupported', '审阅设置要求主库判权围栏'));
    return this.tx(async () => {
      const input = reviewColumnsInput(value);
      await this.ensureReview();
      const result = await replaceReviewColumns(this.conn, this.slug, input, actor, at, await this.hasReports());
      if (!('error' in result)) await this.setMeta('report_review_revision', String(Number(await this.meta('report_review_revision') ?? 0) + 1));
      return result;
    }, fence);
  }
  reportReviewEvents(value: Record<string, unknown>, fence: MainStoreFence) {
    if (!fence) return Promise.reject(new BenchError('unsupported', '审阅记录要求主库判权围栏'));
    return this.tx(async () => {
      const q = reviewEventQuery(value);
      await this.ensureReview();
      return { events: await reviewEvents(this.conn, this.slug, q) };
    }, fence);
  }

  // —— 报告（docs/report-step1.md 第二节第 2 小节，报告第 1 步 PR B）——
  // 这一层只管存、取、按绑定取数；模板怎么核、怎么冻结在 services/report-compile.ts，谁能做在路由里
  private reportsReady = false;
  /** 第一次绑模板、生成报告时建 bs_report_*（附加的表，不升版本号）。调用方已经在 serial / tx 里 */
  private async ensureReports(): Promise<void> {
    if (this.reportsReady) return;
    for (const sql of [...this.kit.reportSchema, ...this.kit.bindingWriteFence]) await this.conn.run(sql);
    for (const probe of this.kit.reportProbes) {
      try { await this.conn.all(probe); } catch (e) { throw new BenchError('unsupported', `台库 ${this.slug} 的报告表和这份代码不符`, [], e); }
    }
    this.reportsReady = true;
  }
  private async hasReports(): Promise<boolean> {
    if (this.reportsReady) return true;
    return (await this.conn.all(this.kit.reportExists)).length > 0;
  }
  /** 这个台对一个维度最新的绑定；没绑过是 null */
  reportBindingGet(dimension: string): Promise<ReportBindingRow | null> {
    return this.serial(() => this.latestBinding(dimension));
  }
  private async latestBinding(dimension: string): Promise<ReportBindingRow | null> {
    const rows = await this.conn.all('SELECT * FROM bs_report_bindings WHERE dimension_id = ? ORDER BY version DESC LIMIT 1', [dimension]);
    if (!rows.length) return null;
    const binding = reportBindingOf(rows[0]);
    const [stopped] = await this.conn.all('SELECT reason FROM bs_report_binding_stops WHERE dimension_id = ? AND version = ?', [dimension, binding.version]);
    if (stopped) {
      binding.disabled = true;
      binding.disabled_reason = String(stopped.reason);
    }
    return this.bindingWithView(binding);
  }
  reportBindingStop(dimension: string, input: { base: number; reason: string; actor: string; at: number }, fence: MainStoreFence): Promise<ReportBindingRow> {
    if (!fence) return Promise.reject(new BenchError('unsupported', '停用报告生成要求主库判权围栏'));
    return this.tx(async () => {
      const binding = await this.latestBinding(dimension);
      if (!binding || binding.version !== input.base) throw new BenchError('conflict', '报告绑定已改变');
      if (binding.disabled) return binding;
      const version = binding.version + 1;
      await this.conn.run('INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [dimension, version, binding.template_version, JSON.stringify(binding.slots), input.actor, input.at]);
      await this.bumpRevision('binding_revision');
      await this.conn.run('INSERT INTO bs_report_binding_stops (dimension_id, version, reason, actor, at) VALUES (?, ?, ?, ?, ?)',
        [dimension, version, input.reason, input.actor, input.at]);
      if (binding.view_version !== undefined && binding.view_sha256 !== undefined) await this.stampBindingView(dimension, version, binding.view_version, binding.view_sha256);
      await this.change('report.binding-stop', dimension, binding.version, version, { actor: input.actor, at: input.at, note: input.reason });
      return { ...binding, version, created_by: input.actor, created_at: input.at, disabled: true, disabled_reason: input.reason };
    }, fence);
  }
  reportBindingContext(slots: unknown): Promise<BindingContext> {
    return this.serial(() => this.bindingContext(slots));
  }
  private async bindingContext(slots: unknown): Promise<BindingContext> {
      const viewRevision = await this.revisionOf('view_revision');
      const view = await this.activeVersion();
      const generation = (await this.meta('dataset_generation'))!;
      const refs = await this.reportSlotsFor(await this.currentViewDoc(), slots);
      const datasets = await Promise.all([...new Set(Object.values(refs).map(source => source.dataset))].sort().map(name => this.datasetStamp(name)));
      if (viewRevision !== await this.revisionOf('view_revision')) throw new BenchError('conflict', '取绑定上下文期间视图改变');
      return { view, viewRevision, generation, datasets };
  }
  /** 只解析来源及输出列契约，不取业务行。确认时上下文和绑定版本都进写事务复核。 */
  reportBindingSnapshot(dimension: string, slots: Record<string, { view: string; block: number }>) {
    return this.serial(async () => {
      const context = await this.bindingContext(slots);
      const doc = await this.currentViewDoc();
      const defs = await this.load();
      const refs = await this.reportSlotsFor(doc, slots);
      const slotContracts = Object.fromEntries(Object.entries(slots).map(([name, locator]) => {
        const block = doc?.views.find(view => view.key === locator.view)?.blocks[locator.block];
        const plan = planQuery(block?.query, defs);
        return [name, { ...refs[name], columns: plan.columns.map(({ name, type, role }) => ({ name, type, role })), parameters: [...plan.params].sort() }];
      }));
      const view = (await this.conn.all('SELECT sha256 FROM bs_view_versions WHERE version = ?', [context.view]))[0];
      const bind = await this.latestBinding(dimension);
      await this.assertBindingContext(context);
      return { context, viewSha256: view ? String(view.sha256) : '', base: bind?.version ?? 0, slotContracts };
    });
  }
  private async bindingReceipt(dimension: string, operation: ReportBindingOperation): Promise<ReportBindingRow | null> {
    const rows = await this.conn.all('SELECT o.snapshot_sha256, b.* FROM bs_report_binding_operations o JOIN bs_report_bindings b ON b.dimension_id = o.dimension_id AND b.version = o.version WHERE o.operation_id = ?', [operation.id]);
    if (!rows.length) return null;
    const row = rows[0];
    if (row.snapshot_sha256 !== operation.snapshotSha256 || row.dimension_id !== dimension) {
      throw new BenchError('conflict', '该操作号已用于不同报告绑定');
    }
    return this.bindingWithView(reportBindingOf(row));
  }
  /** 确认结果不明时只查回执，不重发写入。 */
  reportBindingReceipt(dimension: string, operation: ReportBindingOperation): Promise<ReportBindingRow | null> {
    return this.serial(() => this.bindingReceipt(dimension, operation));
  }
  /** 绑定加一版（版本号取这个维度现有最大的加一）。base 是调用方看到的最新版本（没绑过写 0），对不上 409，不覆盖别人刚改的 */
  reportBindingPut(dimension: string, input: { base: number; template_version: number; slots: unknown; actor: string; at: number; context: BindingContext; operation?: ReportBindingOperation }, fence: MainStoreFence): Promise<ReportBindingRow> {
    if (!fence) return Promise.reject(new BenchError('unsupported', '报告绑定要求主库判权围栏'));
    return this.tx(async () => {
      await this.ensureReports();
      if (input.operation) {
        if (!/^[0-9a-f-]{36}$/.test(input.operation.id) || !/^[0-9a-f]{64}$/.test(input.operation.snapshotSha256)) {
          throw new BenchError('invalid', '报告绑定操作号或摘要格式不对');
        }
        const prior = await this.bindingReceipt(dimension, input.operation);
        if (prior) return prior;
      }
      return this.bindingInsertIn(dimension, input, input.base);
    }, fence);
  }
  /** 绑定加一版的写入本体（要在写事务里调）：核视图与数据集围栏、拟绑数据集范围，base 对上当前最大版本才写。
   *  reportBindingPut 与报告首次发布里的自动沿用（#1194 评审 R1：和写报告同一个事务）共用 */
  private async bindingInsertIn(dimension: string, input: { template_version: number; slots: unknown; actor: string; at: number; context: BindingContext; operation?: ReportBindingOperation }, base: number): Promise<ReportBindingRow> {
    await this.assertBindingContext(input.context);
    const sources = await this.reportSlotsFor(await this.currentViewDoc(), input.slots);
    const names = [...new Set(Object.values(sources).map(source => source.dataset))].sort();
    if (canonical(names) !== canonical(input.context.datasets.map(x => x.name).sort())) throw new BenchError('conflict', '拟绑定数据集范围已改变');
    const max = Number((await this.conn.all('SELECT MAX(version) AS m FROM bs_report_bindings WHERE dimension_id = ?', [dimension]))[0].m ?? 0);
    if (base !== max) throw new BenchError('conflict', `绑定已经是第 ${max} 版了，先重新读一次再改`);
    await this.conn.run('INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [dimension, max + 1, input.template_version, JSON.stringify(input.slots), input.actor, input.at]);
    if (input.operation) await this.conn.run('INSERT INTO bs_report_binding_operations (operation_id, snapshot_sha256, dimension_id, version) VALUES (?, ?, ?, ?)',
      [input.operation.id, input.operation.snapshotSha256, dimension, max + 1]);
    await this.bumpRevision('binding_revision');
    const [view] = await this.conn.all('SELECT sha256 FROM bs_view_versions WHERE version = ?', [input.context.view]);
    if (!view) throw new BenchError('conflict', '绑定期间视图已改变');
    await this.stampBindingView(dimension, max + 1, input.context.view, String(view.sha256));
    return { dimension_id: dimension, version: max + 1, template_version: input.template_version, slots: JSON.parse(JSON.stringify(input.slots)), created_by: input.actor, created_at: input.at, view_version: input.context.view, view_sha256: String(view.sha256) };
  }
  private async assertBindingContext(context: BindingContext): Promise<void> {
    if (!context || context.view !== await this.activeVersion() || context.viewRevision !== await this.revisionOf('view_revision') ||
      context.generation !== await this.meta('dataset_generation')) throw new BenchError('conflict', '写入前视图或恢复代次已改变');
    for (const expected of context.datasets) if ((await this.assertDatasetFence(expected)).state !== 'active') {
      throw new BenchError('conflict', '数据集已退役');
    }
  }
  /**
   * 按绑定取数：在同一格里（一次只做一件事）把每个数据槽要的块一次取齐，各槽看到的是同一时刻的数据（docs/report-step1.md 附录：同一台内一致）。
   * 每个槽：生效那一版视图描述里的第几份视图、第几个块；表单、筛选栏、引用常量变量的统计卡不能当数据源；
   * 参数只认这份视图的筛选栏里声明过的字段（和 renderView 一样）；按 limit 取，取不完 truncated 为真（由编排拒，不出半份报告）。
   * 视图的版本和这一版视图描述的 sha256 由这里填（不信调用方）。取的中途数据改了 409
   */
  reportSlots(specs: { slot: string; view: string; block: number; params: Record<string, string>; limit: number }[]): Promise<{ data: ReportSlotData[]; context: BindingContext }> {
    return this.serial(async () => {
      const viewRevision = await this.revisionOf('view_revision');
      const generation = (await this.meta('dataset_generation'))!;
      const datasets = new Map<string, DatasetFence>();
      if (!Array.isArray(specs) || specs.length > 24) throw new BenchError('invalid', '数据槽最多 24 个');
      const { version, doc } = await this.viewDoc(undefined);
      const sha = String((await this.conn.all('SELECT sha256 FROM bs_view_versions WHERE version = ?', [version]))[0]?.sha256 ?? '');
      const defs = await this.load();
      const revision = await this.tableRevision(defs);
      let room: number = BENCH_LIMITS.resultChars;
      const out: ReportSlotData[] = [];
      for (const sp of specs) {
        const view = doc.views.find((x) => x.key === sp.view);
        if (!view) throw new BenchError('conflict', `数据槽 ${sp.slot} 绑的视图 ${String(sp.view).slice(0, 40)} 现在没有了`);
        const b = Number.isSafeInteger(sp.block) && sp.block >= 0 ? view.blocks[sp.block] : undefined;
        if (!b) throw new BenchError('conflict', `数据槽 ${sp.slot} 绑的块（第 ${sp.block} 个）现在没有了`);
        if (b.type === 'form' || b.type === 'filter-bar' || b.query === undefined) throw new BenchError('conflict', `数据槽 ${sp.slot} 绑的块不是取数的块（${String(b.type)}）`);
        const declared = new Set(view.blocks.filter((x) => x.type === 'filter-bar').flatMap((x) => (x.fields as FilterField[]).map((f) => f.name)));
        for (const [k, v] of Object.entries(sp.params)) {
          if (!declared.has(k)) throw new BenchError('invalid', `数据槽 ${sp.slot} 的参数 ${k.slice(0, 40)} 不是这份视图的筛选项`);
          if (typeof v !== 'string' || v.length > 200) throw new BenchError('invalid', `数据槽 ${sp.slot} 的参数 ${k.slice(0, 40)} 要是 200 个字符以内的文本`);
        }
        const limit = Math.max(1, Math.min(BENCH_LIMITS.queryLimit, Math.floor(sp.limit)));
        const query = b.query as Record<string, unknown>;
        const name = String(query.dataset);
        if (!datasets.has(name)) datasets.set(name, await this.datasetStamp(name));
        const { chars, dataset: _dataset, ...data } = await this.runQuery(defs, { ...query, limit }, sp.params, room);
        room -= chars;
        out.push({ slot: sp.slot, view: sp.view, block: sp.block, block_type: String(b.type), view_version: version, view_sha256: sha, columns: data.columns.map(publicColumn), rows: data.rows, truncated: data.truncated });
      }
      if (revision !== await this.tableRevision(await this.load())) throw new BenchError('conflict', '读取期间数据已改变，请重试');
      const context = { view: version, viewRevision, generation, datasets: [...datasets.values()] };
      await this.assertBindingContext(context);
      return { data: out, context };
    });
  }
  /**
   * 存一份冻结的报告和它的论断（同一个事务）。supersedes 要是同维度、同事物、还没被更正过的那份（链头），否则 409。
   * carry（#1118 第 3 项「绑定自动跟上」）：模板换了版、绑定原样跟到新版时，追加的那一版绑定和这份报告**在同一个写事务里**写：
   * 后面任何一道核不过（更正链 404 / 409、视图或围栏变了……）整笔回滚，绑定也不留（#1194 评审 R1）。
   * 并发里别人已经把同样的槽续到同一模板版本（未停用）就沿用那一版（#1194 评审 R3），不再追加。返回报告编号和它记的绑定版本
   */
  reportInsert(r: Omit<ReportRow, 'id'>, claims: ReportClaimRow[], fence: PublicationFence, carry?: { base: number; template_version: number; slots: unknown; actor: string }): Promise<{ id: number; binding_version: number }> {
    if (!fence?.main) return Promise.reject(new BenchError('unsupported', '报告首次发布要求主库判权和来源围栏'));
    return this.tx(async () => {
      await this.ensureReports();
      if (carry) {
        const latest = await this.latestBinding(r.dimension_id);
        const same = !!latest && !latest.disabled && latest.template_version === carry.template_version && canonical(latest.slots) === canonical(carry.slots);
        r = { ...r, binding_version: same ? latest!.version : (await this.bindingInsertIn(r.dimension_id, { template_version: carry.template_version, slots: carry.slots, actor: carry.actor, at: r.created_at, context: fence }, carry.base)).version };
      }
      const binding = await this.latestBinding(r.dimension_id);
      if (!binding || binding.disabled || binding.version !== r.binding_version || await this.activeVersion() !== fence.view) {
        throw new BenchError('conflict', '首次发布前报告绑定或视图已改变');
      }
      await this.assertBindingContext(fence);
      if (r.supersedes !== null) await this.checkSupersedes(r.dimension_id, r.subject, r.supersedes);
      // claim_count：这份报告有几条论断，和论断同一个写事务；之后再插论断由触发器拒（冻结）
      const ins = await this.conn.all('INSERT INTO bs_reports (dimension_id, template_version, template_sha256, binding_version, subject, inputs, body, sources, content_sha256, producer, producer_kind, supersedes, created_at, claim_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
        [r.dimension_id, r.template_version, r.template_sha256, r.binding_version, r.subject, r.inputs, r.body, r.sources, r.content_sha256, r.producer, r.producer_kind, r.supersedes, r.created_at, claims.length]);
      const id = Number(ins[0].id);
      for (const c of claims) await this.conn.run('INSERT INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (?, ?, ?, ?, ?)', [id, c.claim_key, c.kind, c.text, c.basis]);
      return { id, binding_version: r.binding_version };
    }, fence.main);
  }
  /** 更正链的核对（正式发布在写事务里调，试算经 reportSupersedeCheck 只读调）：被更正的那份要在、同维度同事物、还是链头 */
  private async checkSupersedes(dimension: string, subject: string, supersedes: number): Promise<void> {
    const t = await this.conn.all('SELECT dimension_id, subject FROM bs_reports WHERE id = ?', [supersedes]);
    if (!t.length) throw new BenchError('not_found', `没有第 ${supersedes} 份报告`);
    if (String(t[0].dimension_id) !== dimension || String(t[0].subject) !== subject) throw new BenchError('conflict', '只能更正同一维度、同一事物的报告');
    if ((await this.conn.all('SELECT 1 AS x FROM bs_reports WHERE supersedes = ?', [supersedes])).length) throw new BenchError('conflict', `第 ${supersedes} 份已经被更正过了，只能更正链头`);
  }
  /** 试算用（#1118 第 4 项）：和正式发布同一套更正链核对，只读；台里还没建报告的表时不建，等同于「没有这一份」 */
  reportSupersedeCheck(dimension: string, subject: string, supersedes: number): Promise<void> {
    return this.serial(async () => {
      if (!(await this.hasReports())) throw new BenchError('not_found', `没有第 ${supersedes} 份报告`);
      await this.checkSupersedes(dimension, subject, supersedes);
    });
  }
  /** 一份报告（带论断）；没有是 null */
  reportGet(id: number): Promise<{ report: ReportRow; claims: ReportClaimRow[] } | null> {
    return this.serial(async () => {
      if (!(await this.hasReports()) || !Number.isSafeInteger(id)) return null;
      const r = await this.conn.all('SELECT * FROM bs_reports WHERE id = ?', [id]);
      if (!r.length) return null;
      // 论断键是「类别-序号」：按类别分组（和原来按键文本排的分组一致），组内按序号排——先比长度再比文本，第 10 条不排到第 2 条前；两种库都认
      const c = await this.conn.all('SELECT claim_key, kind, text, basis FROM bs_report_claims WHERE report_id = ? ORDER BY kind, length(claim_key), claim_key', [id]);
      return { report: reportRowOf(r[0]), claims: c.map((x) => ({ claim_key: String(x.claim_key), kind: String(x.kind), text: String(x.text), basis: String(x.basis) })) };
    });
  }
  /** 报告清单（不带成品正文），新的在前；可按维度、事物筛，支持 beforeId 向前翻页；superseded_by 是被哪一份更正了 */
  reportList(filter: { dimension?: string; subject?: string; limit?: number; beforeId?: number }): Promise<ReportListItem[]> {
    return this.serial(async () => {
      if (!(await this.hasReports())) return [];
      const where: string[] = [], args: unknown[] = [];
      if (filter.dimension) { where.push('r.dimension_id = ?'); args.push(filter.dimension); }
      if (filter.subject) { where.push('r.subject = ?'); args.push(filter.subject); }
      if (filter.beforeId !== undefined && Number.isSafeInteger(filter.beforeId)) { where.push('r.id < ?'); args.push(filter.beforeId); }
      const lim = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50) || 50));
      const rows = await this.conn.all(`SELECT r.id, r.dimension_id, r.template_version, r.binding_version, r.subject, r.inputs, r.content_sha256, r.producer, r.producer_kind, r.supersedes, r.created_at,
        (SELECT n.id FROM bs_reports n WHERE n.supersedes = r.id) AS superseded_by FROM bs_reports r ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.id DESC LIMIT ?`, [...args, lim]);
      return rows.map((x) => {
        const subjectName = reportSubjectName(JSON.parse(String(x.inputs)));
        return {
          id: Number(x.id), dimension_id: String(x.dimension_id), template_version: Number(x.template_version), binding_version: Number(x.binding_version), subject: String(x.subject),
          ...(subjectName ? { subject_name: subjectName } : {}),
          content_sha256: String(x.content_sha256), producer: String(x.producer), producer_kind: String(x.producer_kind) as 'human' | 'ai',
          supersedes: x.supersedes === null ? null : Number(x.supersedes), superseded_by: x.superseded_by === null ? null : Number(x.superseded_by), created_at: Number(x.created_at),
        };
      });
    });
  }
  /**
   * 存一条回应（报告第 1 步 PR C）：报告要在；claim_key 空是对整份报告，否则要是这份报告的论断。
   * 改主意就接自己的链头：supersedes 要是同一个回应者、同一份报告、同一条论断上还没被接过的那条，否则 409（唯一索引另外兜着不分叉）
   */
  responseInsert(r: Omit<ReportResponseRow, 'id'>): Promise<number> {
    return this.tx(async () => {
      await this.ensureReports();
      if (!(await this.conn.all('SELECT 1 AS x FROM bs_reports WHERE id = ?', [r.report_id])).length) throw new BenchError('not_found', '没有这份报告');
      if (r.claim_key !== '' && !(await this.conn.all('SELECT 1 AS x FROM bs_report_claims WHERE report_id = ? AND claim_key = ?', [r.report_id, r.claim_key])).length) throw new BenchError('not_found', `这份报告没有论断 ${r.claim_key.slice(0, 40)}`);
      if (r.supersedes !== null) {
        const t = await this.conn.all('SELECT report_id, claim_key, responder FROM bs_report_responses WHERE id = ?', [r.supersedes]);
        if (!t.length) throw new BenchError('not_found', `没有第 ${r.supersedes} 条回应`);
        if (Number(t[0].report_id) !== r.report_id || String(t[0].claim_key) !== r.claim_key || String(t[0].responder) !== r.responder) throw new BenchError('conflict', '只能接自己对同一条论断的回应');
        if ((await this.conn.all('SELECT 1 AS x FROM bs_report_responses WHERE supersedes = ?', [r.supersedes])).length) throw new BenchError('conflict', `第 ${r.supersedes} 条回应已经被接过了，只能接链头`);
      } else if ((await this.conn.all('SELECT 1 AS x FROM bs_report_responses WHERE report_id = ? AND claim_key = ? AND responder = ?', [r.report_id, r.claim_key, r.responder])).length) {
        // 一个人对一条论断只有一条链：已经回应过的，改主意要带 supersedes 接自己的链头。不然「最新一条」和链头对不上，未处理的反驳会算错（规格第五节第 15 条；#932 独立验收）
        throw new BenchError('conflict', '你对这条论断已经回应过了：改主意要带 supersedes 接你最新的那一条');
      }
      const ins = await this.conn.all('INSERT INTO bs_report_responses (report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
        [r.report_id, r.claim_key, r.stance, r.reason, r.responder, r.responder_kind, r.position, r.supersedes, r.created_at]);
      return Number(ins[0].id);
    });
  }
  /** 一份报告的全部回应，按先后 */
  responsesOf(reportId: number): Promise<ReportResponseRow[]> {
    return this.serial(async () => {
      if (!(await this.hasReports()) || !Number.isSafeInteger(reportId)) return [];
      return (await this.conn.all('SELECT * FROM bs_report_responses WHERE report_id = ? ORDER BY id', [reportId])).map((x) => ({
        id: Number(x.id), report_id: Number(x.report_id), claim_key: String(x.claim_key), stance: String(x.stance) as ReportResponseRow['stance'], reason: String(x.reason),
        responder: String(x.responder), responder_kind: String(x.responder_kind) === 'ai' ? 'ai' : 'human', position: String(x.position),
        supersedes: x.supersedes === null ? null : Number(x.supersedes), created_at: Number(x.created_at),
      }));
    });
  }
  /** 删卡片前的规模（只给数）：几份报告、成品多大 */
  reportCounts(): Promise<{ reports: number; report_bytes: number }> {
    return this.serial(async () => {
      if (!(await this.hasReports())) return { reports: 0, report_bytes: 0 };
      const r = await this.conn.all('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(body)), 0) AS b FROM bs_reports');
      return { reports: Number(r[0].n), report_bytes: Number(r[0].b) };
    });
  }

  /** 给这个台取一份一致的副本（备份用）：目标文件不能已经存在 */
  backupTo(file: string): Promise<void> {
    return this.serial(async () => {
      if (existsSync(file)) throw new BenchError('conflict', '备份的目标文件已经存在');
      // 先写到旁边的临时文件，写完、没超时，再改名：目标文件要么没有，要么是完整的
      const tmp = `${file}.partial`;
      rmSync(tmp, { force: true });
      try { await this.conn.backupTo(tmp); this.conn.check('备份写完之后'); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
    });
  }
  /** 等排着的读写都跑完再关；从调用这一刻起不再接新的读写。关过的再关一次没有效果 */
  close(): Promise<void> {
    if (this.closed) return this.chain.then(() => undefined);
    const r = this.serial(async () => { this.conn.close(); }, false);
    this.closed = true;
    return r;
  }
}

// —— 打开、关闭、删除 ——
/** 一个台的库文件在哪；标识不合规就拒 */
export function benchFile(root: string, slug: string): string {
  if (typeof slug !== 'string' || !BENCH_SLUG_RE.test(slug)) throw new BenchError('invalid', '台的标识写法不对');
  const file = join(root, `${slug}.sqlite`);
  if (!isInsideRoot(root, file)) throw new BenchError('invalid', '台的标识写法不对');
  return file;
}

/**
 * 离线恢复：从已验证的台库备份生成一份带新恢复代次的暂存文件。
 * 只生成新文件，不替换正在服务的文件。部署方在关闭所有台库进程后发布暂存文件。
 */
export function stageBenchRecovery(source: string, destination: string, target: { slug: string; identity: string }, kit: BenchSqlKit): string {
  const { slug, identity } = target;
  if (!BENCH_SLUG_RE.test(slug) || !/^[0-9a-f]{32}$/.test(identity) || !existsSync(source) || existsSync(destination)) throw new BenchError('invalid', '恢复需要已有备份、新暂存路径和明确的台标识');
  const src = new DatabaseSync(source, { readOnly: true, timeout: DB_BUSY_TIMEOUT_MS });
  const partial = destination + '.partial-' + randomUUID();
  try {
    src.prepare('VACUUM INTO ?').run(partial);
    const copy = new DatabaseSync(partial, { timeout: DB_BUSY_TIMEOUT_MS });
    const generation = randomUUID();
    try {
      const meta = copy.prepare('SELECT k, v FROM bs_meta WHERE k IN (?, ?, ?, ?)').all('schema_version', 'bench_slug', 'dataset_generation', 'bench_identity');
      const values = new Map(meta.map(x => [x.k, x.v]));
      if (Number(values.get('schema_version')) !== kit.schemaVersion || values.get('bench_slug') !== slug || !values.get('dataset_generation') || values.get('bench_identity') !== identity) {
        throw new BenchError('unsupported', '备份结构或台身份不匹配');
      }
      const integrity = copy.prepare('PRAGMA quick_check').all();
      if (integrity.length !== 1 || Object.values(integrity[0])[0] !== 'ok') throw new BenchError('invalid', '备份完整性检查未通过');
      copy.function('bench_protocol_v2', { deterministic: true }, () => 1);
      copy.prepare("UPDATE bs_meta SET v = ? WHERE k = 'dataset_generation'").run(generation);
    } finally { copy.close(); }
    // 用硬链接发布，目标已有则失败，杜绝并发暂存覆盖。
    linkSync(partial, destination);
    return generation;
  } finally { src.close(); rmSync(partial, { force: true }); }
}

/** 一个目录下的全部台库：开着的连接、正在删的台、提交了还没取走的变更 */
export class BenchHost {
  readonly root: string;
  private kit: BenchSqlKit;
  private open = new Map<string, Promise<BenchStoreCore>>();
  /** 正在删的台：删完之前不许再取，否则新开的连接会落在马上要被删掉的文件上 */
  private removing = new Map<string, Promise<void>>();
  private fired: BenchChange[] = [];
  private caps: BenchCaps;
  private primaryPath?: string;

  /** caps：三道数据量上限，不给的取默认（BENCH_LIMITS）；测试用小的。retirePurgeAfterMs：#1015 物理清理保留期（null=通道停用），由调用方从配置读来递进来——本文件不直接读环境变量 */
  private retirePurgeAfterMs: number | null;
  private rowImages: RowImageRetention;
  constructor(root: string, kit: BenchSqlKit, caps: Partial<BenchCaps> = {}, primaryPath?: string, retirePurgeAfterMs: number | null = null, rowImages: RowImageRetention = DEFAULT_ROW_IMAGE_RETENTION) {
    this.root = root; this.kit = kit; this.primaryPath = primaryPath; this.retirePurgeAfterMs = retirePurgeAfterMs; this.rowImages = rowImages;
    this.caps = { datasetBytes: caps.datasetBytes ?? BENCH_LIMITS.datasetBytes, storeBytes: caps.storeBytes ?? BENCH_LIMITS.storeBytes, writeBytes: caps.writeBytes ?? BENCH_LIMITS.writeBytes, replaceBytes: caps.replaceBytes ?? BENCH_LIMITS.replaceBytes };
  }

  /** 取走从上次取到现在提交了的变更 */
  takeChanges(): BenchChange[] { const f = this.fired; this.fired = []; return f; }

  /** 取一个台的库；第一次用时建出来。这个台正在删的时候拒绝，等删完再取 */
  async store(slug: string): Promise<BenchStoreCore> {
    const file = benchFile(this.root, slug);
    if (this.removing.has(slug)) throw new BenchError('conflict', `台 ${slug} 正在删除，稍后再试`);
    let p = this.open.get(slug);
    if (!p) {
      const opening = (async () => {
        let conn: Conn | null = null;
        try {
          mkdirSync(this.root, { recursive: true });
          conn = new SqliteConn(file);
          const s = new BenchStoreCore(slug, conn, this.kit, (c) => { this.fired.push(c); }, this.caps, this.primaryPath, this.retirePurgeAfterMs, this.rowImages);
          await s.init();
          return s;
        } catch (e) {
          try { conn?.close(); } catch { /* 没开成或已经关了 */ }
          throw asBenchError(e);
        }
      })();
      // 没开成的不留在表里；但只摘自己这一条，不碰后来的人放进去的
      opening.catch(() => { if (this.open.get(slug) === opening) this.open.delete(slug); });
      this.open.set(slug, opening);
      p = opening;
    }
    return p;
  }

  /**
   * 删掉一个台的库（删台时用）：等排着的读写跑完、关掉连接，再删文件。
   * 从调用这一刻到删完，这个台取不到；之前拿到的句柄关掉之后也不能再用。删完可以重新建，是空的。
   * 同一个台同时删两次，等的是同一次。
   */
  async remove(slug: string): Promise<void> {
    const file = benchFile(this.root, slug);
    let job = this.removing.get(slug);
    if (!job) {
      job = (async () => {
        const p = this.open.get(slug);
        if (p) { try { await (await p).close(); } catch { /* 没开成的不用关 */ } }
        if (this.open.get(slug) === p) this.open.delete(slug);
        for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
      })().finally(() => { this.removing.delete(slug); });
      this.removing.set(slug, job);
    }
    return job;
  }

  /** 关掉所有开着的台库（进程退出、测试收尾） */
  async closeAll(): Promise<void> {
    const all = [...this.open.values()];
    this.open.clear();
    for (const p of all) { try { await (await p).close(); } catch { /* 没开成的不用关 */ } }
  }
}
