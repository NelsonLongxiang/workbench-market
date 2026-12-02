import type { ReportRead, ReviewCard, ReviewColumnDraft, ReviewPage } from './api';

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export function reviewPage(x: unknown): ReviewPage | null {
  if (!obj(x) || !Array.isArray(x.columns) || !x.columns.length || x.columns.length > 12 || !Array.isArray(x.cards)
    || !Number.isSafeInteger(x.updated_at) || Number(x.updated_at) < 1 || !obj(x.can)
    || typeof x.can.move !== 'boolean' || typeof x.can.edit_columns !== 'boolean') return null;
  const ids = new Set<string>();
  for (const c of x.columns) {
    if (!obj(c) || typeof c.id !== 'string' || ids.has(c.id) || typeof c.name !== 'string' || !c.name.trim() || !Number.isSafeInteger(c.position)) return null;
    ids.add(c.id);
  }
  const reports = new Set<number>();
  for (const c of x.cards) {
    if (!obj(c) || !Number.isSafeInteger(c.report_id) || Number(c.report_id) < 1 || reports.has(Number(c.report_id))
      || typeof c.dimension_id !== 'string' || typeof c.subject !== 'string' || typeof c.column_id !== 'string' || !ids.has(c.column_id)
      || typeof c.corrected !== 'boolean' || typeof c.producer !== 'string' || typeof c.producer_kind !== 'string' || typeof c.created_at !== 'number') return null;
    reports.add(Number(c.report_id));
  }
  const names = obj(x.names) && obj(x.names.dimensions) && obj(x.names.actors) ? x.names : { dimensions: {}, actors: {} };
  if ([...Object.values(names.dimensions as object), ...Object.values(names.actors as object)].some(v => v !== null && typeof v !== 'string')) return null;
  return { ...x, columns: [...x.columns].sort((a, b) => a.position - b.position), names } as ReviewPage;
}
export function columnProblem(columns: ReviewColumnDraft[]): string {
  if (columns.length < 1 || columns.length > 12) return '状态须为 1～12 个';
  const seen = new Set<string>();
  for (const c of columns) {
    const name = c.name.trim();
    if (!name || [...name].length > 12 || /[\u0000-\u001f\u007f-\u009f]/.test(c.name)) return '状态名须为 1～12 个字，不含控制字符';
    if (seen.has(name)) return '状态名不能重复';
    seen.add(name);
  }
  return '';
}
export type ReviewStats = { replies: number; mine: boolean; disputes: number; replacement: boolean };
export function reviewStats(body: unknown, report: number): ReviewStats | null {
  const r = body as ReportRead | null;
  if (!r || r.report?.id !== report || !Array.isArray(r.claims) || !Array.isArray(r.responses) || !Number.isInteger(r.open_disputes) || r.open_disputes < 0) return null;
  if (r.claims.some(c => !obj(c) || !Array.isArray(c.responses))) return null;
  const all = [...r.responses, ...r.claims.flatMap(c => c.responses)];
  if (all.some(r => !obj(r))) return null;
  return { replies: all.length, mine: all.some(r => obj(r) && r.mine === true), disputes: r.open_disputes, replacement: typeof r.report.supersedes === 'number' };
}
export type ReviewFilter = { subject: string; dimension: string; producer: string; disputed: boolean };
export function filterReview(cards: ReviewCard[], filter: ReviewFilter, stats: Record<number, ReviewStats | null>): ReviewCard[] {
  return cards.filter(c => (!filter.subject || c.subject === filter.subject) && (!filter.dimension || c.dimension_id === filter.dimension)
    && (!filter.producer || c.producer === filter.producer) && (!filter.disputed || (stats[c.report_id]?.disputes ?? 0) > 0));
}
export function reviewError(status: number, body: unknown): string {
  if (status === 401) return '请先登录';
  if (status === 403) return '当前账号没有这项审阅权限';
  if (status === 0) return '连接中断，结果尚未确认，请刷新后核对';
  if ([400, 404, 409].includes(status) && obj(body) && typeof body.message === 'string') return body.message;
  if (status === 409) return '审阅状态已改变，请刷新后核对';
  if (status === 404) return '报告或审阅状态已不存在，请刷新后核对';
  return '审阅信息暂时读不到，请稍后重试';
}
