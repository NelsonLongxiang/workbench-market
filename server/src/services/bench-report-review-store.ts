/**
 * 报告审阅看板的台库访问。只在 BenchStore 的写事务里调用（含首次读时建默认列）：
 * 报告当前版、状态 CAS、事件在同一台库同一锁内；不改报告、论断、回应。
 * 查询/写入兼容 SQLite、PostgreSQL；DDL 统一在 db.ts 的 BenchSqlKit。
 */
import { randomUUID } from 'node:crypto';
import { BenchError } from '../bench-query.ts';
import { reportSubjectName } from './bench-report-subject.ts';

type Row = Record<string, unknown>;
export type ReviewConn = {
  all(sql: string, params?: unknown[]): Promise<Row[]>;
  run(sql: string, params?: unknown[]): Promise<number>;
};
export type ReviewColumn = { id: string; name: string; position: number };
export type ReviewCard = {
  dimension_id: string; subject: string; report_id: number; column_id: string; corrected: boolean;
  moved_at: number | null; moved_by: string | null;
  subject_name?: string; producer: string; producer_kind: string; created_at: number;
};
export type MoveReview = { dimension: string; subject: string; report_id: number; to_column: string; from_column: string };
export type ReviewColumnsInput = { columns: { id?: string; name: string }[]; expected_updated_at: number };
export const DEFAULT_REVIEW_COLUMNS = [
  { id: 'pending', name: '待看' }, { id: 'reviewing', name: '审阅中' },
  { id: 'disputed', name: '有异议' }, { id: 'accepted', name: '已认可' },
] as const;
const obj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const invalid = (s: string): never => { throw new BenchError('invalid', s); };
const dimOk = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(v);
const subjectOk = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,15}:[^\s]{1,200}$/.test(v);
const idOk = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v);
function keys(o: Row, allowed: string[]): void {
  const extra = Object.keys(o).filter(k => !allowed.includes(k));
  if (extra.length) invalid('不认识的字段：' + extra.join('、'));
}
export function reviewMoveInput(v: unknown): MoveReview {
  if (!obj(v)) return invalid('移动须为对象');
  keys(v, ['dimension', 'subject', 'report_id', 'to_column', 'from_column']);
  if (!dimOk(v.dimension) || !subjectOk(v.subject)) return invalid('dimension 或 subject 写法不对');
  if (typeof v.report_id !== 'number' || !Number.isSafeInteger(v.report_id) || v.report_id < 1) return invalid('report_id 须为正整数');
  if (!idOk(v.to_column) || !idOk(v.from_column)) return invalid('to_column / from_column 须为列标识');
  return v as MoveReview;
}
export function reviewColumnsInput(v: unknown): ReviewColumnsInput {
  if (!obj(v)) return invalid('列设置须为对象');
  keys(v, ['columns', 'expected_updated_at']);
  if (typeof v.expected_updated_at !== 'number' || !Number.isSafeInteger(v.expected_updated_at) || v.expected_updated_at < 1) return invalid('请带上读到的 expected_updated_at');
  if (!Array.isArray(v.columns) || v.columns.length < 1 || v.columns.length > 12) return invalid('审阅列须为 1～12 列');
  const names = new Set<string>(), ids = new Set<string>();
  const columns = v.columns.map((c, i) => {
    if (!obj(c)) return invalid('第 ' + (i + 1) + ' 列须为对象');
    keys(c, ['id', 'name']);
    if (typeof c.name !== 'string') return invalid('列名须为文字');
    const name = c.name.trim();
    if (!name || [...name].length > 12 || /[\u0000-\u001f\u007f-\u009f]/.test(c.name)) return invalid('列名须为 1～12 个 Unicode 字符，不含控制字符');
    if (names.has(name)) return invalid('同一台的列名不能重名');
    names.add(name);
    if (c.id !== undefined) {
      if (!idOk(c.id) || ids.has(c.id)) return invalid('列标识不对或重复');
      ids.add(c.id);
    }
    return { ...(c.id === undefined ? {} : { id: c.id as string }), name };
  });
  return { columns, expected_updated_at: v.expected_updated_at };
}
export function reviewEventQuery(v: Record<string, unknown>) {
  keys(v, ['dimension', 'subject', 'limit']);
  if (v.dimension !== undefined && !dimOk(v.dimension)) invalid('dimension 写法不对');
  if (v.subject !== undefined && !subjectOk(v.subject)) invalid('subject 写法不对');
  if (v.limit !== undefined && (typeof v.limit !== 'string' || !/^[1-9][0-9]{0,2}$/.test(v.limit) || Number(v.limit) > 200)) invalid('limit 须为 1～200');
  return { dimension: v.dimension as string | undefined, subject: v.subject as string | undefined, limit: v.limit === undefined ? 50 : Number(v.limit) };
}
export async function reviewColumns(db: ReviewConn, bench: string, at: number) {
  let rows = await db.all('SELECT * FROM report_review_columns WHERE bench = ? ORDER BY position', [bench]);
  if (!rows.length) {
    for (const [i, c] of DEFAULT_REVIEW_COLUMNS.entries()) await db.run('INSERT INTO report_review_columns (bench, id, name, position, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [bench, c.id, c.name, i, at, 'system', at, 'system']);
    rows = await db.all('SELECT * FROM report_review_columns WHERE bench = ? ORDER BY position', [bench]);
  }
  return { columns: rows.map(r => ({ id: String(r.id), name: String(r.name), position: Number(r.position) })), updated_at: Math.max(...rows.map(r => Number(r.updated_at))), rows };
}
async function currentReport(db: ReviewConn, dimension: string, subject: string) {
  return (await db.all('SELECT id, dimension_id, subject, inputs, producer, producer_kind, created_at FROM bs_reports WHERE dimension_id = ? AND subject = ? ORDER BY id DESC LIMIT 1', [dimension, subject]))[0];
}
async function cardOf(db: ReviewConn, bench: string, report: Row, columns: ReviewColumn[]): Promise<ReviewCard> {
  const state = (await db.all('SELECT * FROM report_review_states WHERE bench = ? AND dimension_id = ? AND subject = ?', [bench, report.dimension_id, report.subject]))[0];
  const corrected = !!state && Number(state.report_id) !== Number(report.id);
  const column = !state || corrected || !columns.some(c => c.id === state.column_id) ? columns[0].id : String(state.column_id);
  const subjectName = reportSubjectName(JSON.parse(String(report.inputs)));
  return { dimension_id: String(report.dimension_id), subject: String(report.subject), report_id: Number(report.id), column_id: column, corrected,
    moved_at: state ? Number(state.moved_at) : null, moved_by: state ? String(state.moved_by) : null,
    ...(subjectName ? { subject_name: subjectName } : {}), producer: String(report.producer), producer_kind: String(report.producer_kind), created_at: Number(report.created_at) };
}
async function currentReports(db: ReviewConn) {
  return db.all('SELECT r.id, r.dimension_id, r.subject, r.inputs, r.producer, r.producer_kind, r.created_at FROM bs_reports r WHERE r.id = (SELECT MAX(n.id) FROM bs_reports n WHERE n.dimension_id = r.dimension_id AND n.subject = r.subject) ORDER BY r.id DESC');
}
export async function readReview(db: ReviewConn, bench: string, at: number, hasReports: boolean) {
  const { columns, updated_at } = await reviewColumns(db, bench, at);
  const reports = hasReports ? await currentReports(db) : [];
  const cards: ReviewCard[] = [];
  for (const r of reports) cards.push(await cardOf(db, bench, r, columns));
  return { columns, cards, updated_at };
}
export async function moveReview(db: ReviewConn, bench: string, input: MoveReview, actor: string, at: number, hasReports: boolean) {
  const { columns } = await reviewColumns(db, bench, at);
  const report = hasReports ? await currentReport(db, input.dimension, input.subject) : undefined;
  if (!report) throw new BenchError('not_found', '没有这张报告卡片');
  const current = await cardOf(db, bench, report, columns);
  if (current.report_id !== input.report_id) return { error: 'stale_report' as const, message: '报告已有新版，先重新读一次', current };
  if (!columns.some(c => c.id === input.to_column)) throw new BenchError('not_found', '目标审阅列不存在');
  if (current.column_id !== input.from_column) return { error: 'moved_by_other' as const, message: '卡片已移动，先重新读一次', current };
  // 同列拖放不留重复事件，但更正后的第一次确认即使同列也须更新 report_id，清掉 corrected。
  if (current.column_id === input.to_column && !current.corrected) return { card: current };
  await db.run('INSERT INTO report_review_states (bench, dimension_id, subject, column_id, report_id, moved_at, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (bench, dimension_id, subject) DO UPDATE SET column_id = excluded.column_id, report_id = excluded.report_id, moved_at = excluded.moved_at, moved_by = excluded.moved_by', [bench, input.dimension, input.subject, input.to_column, input.report_id, at, actor]);
  await db.run('INSERT INTO report_review_events (bench, dimension_id, subject, from_column, to_column, report_id, actor, at, cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [bench, input.dimension, input.subject, current.column_id, input.to_column, input.report_id, actor, at, 'move']);
  return { card: await cardOf(db, bench, report, columns) };
}
export async function replaceReviewColumns(db: ReviewConn, bench: string, input: ReviewColumnsInput, actor: string, at: number, hasReports: boolean) {
  const old = await reviewColumns(db, bench, at);
  if (input.expected_updated_at !== old.updated_at) return { error: 'conflict' as const, message: '列设置已改变，先重新读一次', expected_updated_at: old.updated_at };
  const columns = input.columns.map((c, position) => {
    if (c.id && !old.columns.some(x => x.id === c.id)) throw new BenchError('not_found', '要保留的审阅列不存在');
    return { id: c.id ?? 'col-' + randomUUID(), name: c.name, position };
  });
  const updated = Math.max(at, old.updated_at + 1); // 同一毫秒内连续编辑仍有不同版本。
  // 首列还包含从未移动（没有状态行）的卡，以及更正后显示在首列的卡；删首列也要逐张留事件。
  for (const report of hasReports ? await currentReports(db) : []) {
    const r = (await db.all('SELECT * FROM report_review_states WHERE bench = ? AND dimension_id = ? AND subject = ?', [bench, report.dimension_id, report.subject]))[0];
    const displayed = !r || Number(r.report_id) !== Number(report.id) ? old.columns[0].id : String(r.column_id);
    const removedDisplay = !columns.some(c => c.id === displayed);
    if (!removedDisplay && (!r || columns.some(c => c.id === r.column_id))) continue;
    const from = removedDisplay ? displayed : String(r!.column_id);
    const seenReport = r?.report_id ?? report.id; // 删列不代表看过更正，保留旧 report_id。
    await db.run('INSERT INTO report_review_states (bench, dimension_id, subject, column_id, report_id, moved_at, moved_by) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (bench, dimension_id, subject) DO UPDATE SET column_id = excluded.column_id, report_id = excluded.report_id, moved_at = excluded.moved_at, moved_by = excluded.moved_by', [bench, report.dimension_id, report.subject, columns[0].id, seenReport, at, actor]);
    await db.run('INSERT INTO report_review_events (bench, dimension_id, subject, from_column, to_column, report_id, actor, at, cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [bench, report.dimension_id, report.subject, from, columns[0].id, seenReport, actor, at, 'column-deleted']);
  }
  await db.run('DELETE FROM report_review_columns WHERE bench = ?', [bench]);
  for (const c of columns) {
    const prior = old.rows.find(r => r.id === c.id);
    await db.run('INSERT INTO report_review_columns (bench, id, name, position, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [bench, c.id, c.name, c.position, prior?.created_at ?? at, prior?.created_by ?? actor, updated, actor]);
  }
  return { columns, updated_at: updated };
}
export async function reviewEvents(db: ReviewConn, bench: string, q: ReturnType<typeof reviewEventQuery>) {
  const where = ['bench = ?'], args: unknown[] = [bench];
  if (q.dimension !== undefined) { where.push('dimension_id = ?'); args.push(q.dimension); }
  if (q.subject !== undefined) { where.push('subject = ?'); args.push(q.subject); }
  const rows = await db.all('SELECT * FROM report_review_events WHERE ' + where.join(' AND ') + ' ORDER BY id DESC LIMIT ?', [...args, q.limit]);
  return rows.map(r => ({ id: Number(r.id), bench: String(r.bench), dimension_id: String(r.dimension_id), subject: String(r.subject),
    from_column: String(r.from_column), to_column: String(r.to_column), report_id: Number(r.report_id), actor: String(r.actor), at: Number(r.at), cause: String(r.cause) }));
}
