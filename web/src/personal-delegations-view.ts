/** 设置页「代办委托」（#1107 D1）的纯函数：候选席位怎么挑、清单怎么读、状态怎么说、签发表单怎么核、出错怎么说。
 *  不碰 React、不碰网络。规则对齐后端 server/src/services/person-delegations.ts（#1415）与路由 server/src/routes/person-delegations.ts（#1467）：
 *  作用域只有三档（bench:read / bench:write / view），期限 1～90 天缺省 30，委托绑在「分给本人且标了助理」的席位上。
 *  这一片不发令牌：委托是本人把权限托给自己的助理席位，凭据怎么拿由裁定另定。 */
import type { SourceResult } from './personal-delegations-api';

/** 一行委托：只挑认得的字段（服务端 viewOf 的形状） */
export interface DelegationRow {
  id: string; principal: string; host: string; team: string; seat: string; seat_id: string;
  scopes: string[]; benches: string[]; createdAt: number; expiresAt: number; revokedAt: number | null;
}
/** 能签委托的席位：分给本人、标了助理（GET /api/teams/mine 的 members 里 assistant === true） */
export interface CandidateSeat { key: string; host: string; team: string; teamName: string; seat: string; seat_id: string; name: string }
export interface DelegationDraft { seat: string; scopes: string[]; benches: string[]; days: number }

const DAY = 86400000;
export const DEFAULT_DAYS = 30;
export const MIN_DAYS = 1;
export const MAX_DAYS = 90;
export interface Limits { defaultDays: number; minDays: number; maxDays: number }
export const FALLBACK_LIMITS: Limits = { defaultDays: DEFAULT_DAYS, minDays: MIN_DAYS, maxDays: MAX_DAYS };
/** 签发表单里的期限选项：1、7、30、60、90 天，缺省 30（与服务端 DELEGATION_LIMITS 同值） */
export const DAY_CHOICES: readonly number[] = [1, 7, 30, 60, 90];
/** 兜底的作用域（与后端 DELEGABLE_SCOPES 同 id、同序） */
export const SCOPES: ScopeDef[] = [
  { key: 'bench:read', label: '读台数据', description: '查询数据、读视图与报告' },
  { key: 'bench:write', label: '写台数据', description: '定义数据集、写入行' },
  { key: 'view', label: '改视图', description: '保存、回滚视图' },
  { key: 'ask:answer', label: '替我回答提问', description: '别的团队在我安排的事上提问时；不按台' },
  { key: 'work:read', label: '看我安排的事', description: '查进度和回执，只读；不按台' },
  { key: 'work:create', label: '替我安排事项', description: '助理代建的事项先等过目，你可以撤回' },
];
/** 勾了按台给的事才要选台 */
const BENCHLESS = new Set(['ask:answer', 'work:read', 'work:create']);
export const needsBenches = (scopes: readonly string[]): boolean => scopes.some((s) => !BENCHLESS.has(s));
export interface ScopeDef { key: string; label: string; description: string }
export const EMPTY_NEXT_STEP = '还没有能签委托的席位：让团队负责人在团队页把一个席位分给你并标成「你的助理」，它就会出现在这里。';
export const DEPLOYMENT_OFF_HINT = '如果已经有席位标成了你的助理、这里却没有：可能是这个部署没开「助理席位标记」，请找部署维护方。';
export const SELF_ONLY_NOTE = '委托只认你本人的登录：签、看、撤都只有你自己，管理口令和别人的账号都不行。';

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? [...new Set(v as string[])] : null);
/** 名字自带的「 (0a1b2c3d)」句柄后缀去掉（同 ai-staff-view.ts 的写法） */
const clean = (name: string): string => name.replace(/\s*[（(][0-9a-f]{6,}[)）]\s*$/i, '').trim();

/** 一行委托：形状不对的不要（只挑认得的字段；principal 留着核对是本人） */
export function delegationRowOf(v: unknown): DelegationRow | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const scopes = strs(o.scopes); const benches = strs(o.benches); const created = num(o.created_at); const expires = num(o.expires_at);
  if (typeof o.id !== 'string' || !o.id || typeof o.principal_id !== 'string' || !scopes || !benches || created === null || expires === null) return null;
  return {
    id: o.id, principal: o.principal_id, host: str(o.host), team: str(o.team), seat: str(o.seat), seat_id: str(o.seat_id), scopes, benches,
    createdAt: created, expiresAt: expires, revokedAt: num(o.revoked_at),
  };
}

/** 服务端在清单里给出的状态：active，或失效原因（revoked / expired / person-inactive / seat-lapsed / over-ceiling） */
export type DelegationState = 'active' | 'revoked' | 'expired' | 'person-inactive' | 'seat-lapsed' | 'over-ceiling';
const STATES: readonly DelegationState[] = ['active', 'revoked', 'expired', 'person-inactive', 'seat-lapsed', 'over-ceiling'];
/** 以服务端现判的 status 为准（读时现判：席位被接管、本人权限变小都会当场变）；应答没给时按时间推一个 */
export function stateOf(row: DelegationRow, status: unknown, now: number): DelegationState {
  if (STATES.includes(status as DelegationState)) return status as DelegationState;
  if (row.revokedAt !== null) return 'revoked';
  return row.expiresAt <= now ? 'expired' : 'active';
}
export function stateTag(s: DelegationState): { text: string; tone: 'success' | 'warning' | 'default' } {
  switch (s) {
    case 'active': return { text: '有效', tone: 'success' };
    case 'expired': return { text: '已过期', tone: 'default' };
    case 'seat-lapsed': return { text: '已失效·席位变了', tone: 'warning' };
    case 'person-inactive': return { text: '已失效·本人停用', tone: 'warning' };
    case 'over-ceiling': return { text: '已失效·超出本人权限', tone: 'warning' };
    default: return { text: '已撤销', tone: 'default' };
  }
}
/** 失效原因的人话（状态标签下面的一行小字） */
export function stateNote(s: DelegationState): string | null {
  switch (s) {
    case 'seat-lapsed': return '这个席位不再分给你、或不再标为你的助理，委托自动失效。';
    case 'over-ceiling': return '你本人的权限变小了，托出去的超过你现在能做的，委托自动失效。';
    case 'person-inactive': return '你的账号被停用过，委托没有恢复。';
    default: return null;
  }
}

/** 清单读 delegations；可用的在前（新签的在上），再过期、其余失效，撤销最后 */
export function delegationsOf(body: unknown, now: number): { row: DelegationRow; status: DelegationState }[] {
  const raw = obj(body)?.delegations;
  const out: { row: DelegationRow; status: DelegationState }[] = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const row = delegationRowOf(v); if (!row) continue;
    out.push({ row, status: stateOf(row, obj(v)?.status, now) });
  }
  const rank = (s: DelegationState): number => (s === 'active' ? 0 : s === 'expired' ? 1 : s === 'revoked' ? 3 : 2);
  return out.sort((a, b) => rank(a.status) - rank(b.status) || b.row.createdAt - a.row.createdAt);
}

/** 作用域清单：服务端给的 scopes（字符串数组）优先；没给或为空用兜底。说法按 id 对 */
export function scopesOf(body: unknown): ScopeDef[] {
  const raw = obj(body)?.scopes;
  if (!Array.isArray(raw) || !raw.length) return SCOPES;
  const known = new Map(SCOPES.map((s) => [s.key, s]));
  return raw.filter((k): k is string => typeof k === 'string').map((k) => known.get(k) ?? { key: k, label: k, description: '' });
}
/** 有效期上下限与缺省：服务端给的 limits 优先，不合理就用兜底 */
export function limitsOf(body: unknown): Limits {
  const o = obj(obj(body)?.limits) ?? {};
  const n = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) && x >= 1 ? x : null);
  const min = n(o.min_expires_in_days), max = n(o.max_expires_in_days), def = n(o.default_expires_in_days);
  if (min === null || max === null || def === null || min > max || def < min || def > max) return FALLBACK_LIMITS;
  return { defaultDays: def, minDays: min, maxDays: max };
}
/** 表单里的期限选项：只在上下限之间的那几个；一个都不在时至少给缺省值 */
export function dayChoices(limits: Limits): number[] {
  const got = DAY_CHOICES.filter((d) => d >= limits.minDays && d <= limits.maxDays);
  return got.length ? got : [limits.defaultDays];
}
export function scopesLabel(keys: string[], defs: ScopeDef[] = SCOPES): string {
  const byKey = new Map(defs.map((d) => [d.key, d.label]));
  const known = keys.filter((k) => byKey.has(k)).map((k) => byKey.get(k) as string);
  const unknown = keys.length - known.length;
  return [...known, ...(unknown ? ['另有 ' + unknown + ' 项'] : [])].join('、') || '—';
}
export function benchesLabel(benches: string[], titles: Map<string, string>): string {
  return benches.map((s) => titles.get(s) ?? s).join('、');
}

/** 候选席位：GET /api/teams/mine 的 members 里 assistant === true 的；同一席位只留一条 */
export function candidateSeats(mine: unknown): CandidateSeat[] {
  const out: CandidateSeat[] = []; const seen = new Set<string>();
  for (const m of Array.isArray(obj(mine)?.members) ? (obj(mine)?.members as unknown[]) : []) {
    const o = obj(m); if (!o || o.assistant !== true) continue;
    const seat = str(o.seat); if (!seat) continue;
    const key = str(o.host) + '\u0000' + str(o.team) + '\u0000' + seat + '\u0000' + str(o.seat_id);
    if (seen.has(key)) continue; seen.add(key);
    out.push({ key, host: str(o.host), team: str(o.team), teamName: str(o.team_name) || (/^[^/]+\/canvas\/(.+)$/.exec(str(o.team))?.[1] ?? str(o.team)), seat, seat_id: str(o.seat_id), name: clean(str(o.name)) || seat });
  }
  return out;
}
/** 席位的一句话：名字 · 团队（名册句柄后缀已去掉） */
export function seatLabel(c: CandidateSeat): string { return c.name + ' · ' + c.teamName; }
/** 委托表里那一行的助理：还标在本人名下的说「名字 · 团队」，普通人认得出是谁；已不在名下的（撤了分配或标记）退回席位号 */
export function rowSeatLabel(row: Pick<DelegationRow, 'host' | 'team' | 'seat' | 'seat_id'>, candidates: readonly CandidateSeat[]): string {
  const key = row.host + '\u0000' + row.team + '\u0000' + row.seat + '\u0000' + row.seat_id;
  const c = candidates.find((x) => x.key === key);
  return c ? seatLabel(c) : row.seat + (row.seat_id ? ' · ' + row.seat_id : '');
}

/** 没有能签的席位时怎么说。/api/teams/mine 只在成员「是」助理时才带 assistant 字段（routes/teams.ts:296），
 *  所以「开关关着」和「开着但一个没标」在这个读面上长得一样——前端分不开，就不猜：
 *  两种情况都是「现在没有能签的席位」，给出下一步，再带一句开关的提示（对真没助理的人也无害）。members 读不到时不装作知道。 */
export function noSeatProblem(mine: SourceResult | null): { text: string; hint: string | null } | null {
  if (!mine || mine.status < 200 || mine.status >= 300) return { text: '读不到你的席位，稍后再试。', hint: null };
  const members = obj(mine.body)?.members;
  if (!Array.isArray(members)) return { text: '读不到你的席位，稍后再试。', hint: null };
  if (!members.length) return { text: EMPTY_NEXT_STEP, hint: null };
  return { text: EMPTY_NEXT_STEP, hint: DEPLOYMENT_OFF_HINT };
}

export function newDraft(limits: Limits = FALLBACK_LIMITS): DelegationDraft { return { seat: '', scopes: [], benches: [], days: limits.defaultDays }; }
/** 签之前核一遍（与服务端同规则）：哪一项没填好说哪一项；都好返回 null */
export function draftProblem(d: DelegationDraft, candidates: readonly CandidateSeat[], limits: Limits = FALLBACK_LIMITS): string | null {
  if (!d.seat) return '先选一个你的助理席位';
  if (!candidates.some((c) => c.key === d.seat)) return '选的席位不在你的助理席位里，刷新看看';
  if (!d.scopes.length) return '至少选一项能做的事';
  if (needsBenches(d.scopes) && !d.benches.length) return '至少选一个台（委托是按台给的）';
  if (!Number.isInteger(d.days) || d.days < limits.minDays || d.days > limits.maxDays) return '期限在 ' + limits.minDays + ' 到 ' + limits.maxDays + ' 天之间';
  return null;
}
/** 发给服务端的正文：seat 展开、作用域按定义的顺序、台排序去重（字段名与服务端一致，不带多余字段） */
export function issueBody(d: DelegationDraft, candidates: readonly CandidateSeat[], defs: ScopeDef[] = SCOPES): Record<string, unknown> | null {
  const c = candidates.find((x) => x.key === d.seat); if (!c) return null;
  const order = defs.map((s) => s.key);
  return {
    seat: { host: c.host, team: c.team, seat: c.seat, seat_id: c.seat_id },
    scopes: [...new Set(d.scopes)].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    benches: needsBenches(d.scopes) ? [...new Set(d.benches)].sort() : [],
    expires_in_days: d.days,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
export function ymdhm(ms: number): string { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
export function expiryLabel(row: DelegationRow, status: DelegationState, now: number): string {
  if (status === 'revoked') return ymdhm(row.revokedAt ?? row.expiresAt) + ' 撤销';
  if (status === 'expired') return ymdhm(row.expiresAt) + ' 已过期';
  return ymdhm(row.expiresAt) + ' 到期（还剩 ' + Math.ceil((row.expiresAt - now) / DAY) + ' 天）';
}

/** 服务端写成中文句子的 message（或 error），没有就 null */
function serverSentence(r: SourceResult): string | null {
  const o = obj(r.body) ?? {};
  for (const x of [o.message, o.error]) if (typeof x === 'string' && x.trim() && /[^\x00-\x7f]/.test(x)) return x.trim();
  return null;
}
const codeOf = (r: SourceResult): string => str(obj(r.body)?.error);
/** 服务端只给代号的拒绝，各自说清楚（代号本身不露）；over-ceiling 最需要人话 */
function refusalText(r: SourceResult): string | null {
  const c = codeOf(r);
  if (c === 'person_delegation_login_required') return '登录过期了，请重新登录后再试。';
  if (c === 'person_delegation_seat_not_assistant') return '这个席位现在不是分给你的助理席位：可能刚被改了，刷新看看。';
  if (c === 'person_delegation_over_ceiling') return '你能托出去的不能超过你自己现在能做的：先让自己在这个台上有这项权限，再签委托。';
  if (c === 'person_delegation_bench_unknown') return '有台没有登记（可能刚被删）：刷新后重新选台。';
  if (c === 'person_delegation_scope_not_delegable') return '这项不能托出去：委托只支持读台数据、写台数据、改视图。';
  if (c === 'person_delegation_person_inactive') return '你的账号现在不能签委托。';
  if (c === 'person_delegation_input_invalid') return '填的内容不合规则，对照提示改一下。';
  if (c === 'person_delegation_not_found') return '找不到这条委托了，它可能刚被撤销：刷新清单看看。';
  if (c === 'person_delegation_too_many') return '你的有效委托到上限了：先撤掉几份再签。';
  if (c === 'person_delegations_cross_origin_denied') return '这个请求不是从市场页面发出的，被拒了：请在市场的页面里操作代办委托。';
  return null;
}
export function listProblem(r: SourceResult | null): { type: 'warning' | 'info'; text: string } | null {
  if (!r || (r.status >= 200 && r.status < 300)) return null;
  if (r.status === 401) return { type: 'warning', text: '请先登录，登录后才能管理代办委托。' };
  if (r.status === 404) return { type: 'info', text: '代办委托的服务还没上线。' };
  return { type: 'warning', text: '读不到代办委托，稍后再试。' };
}
/** 签、撤没办成：服务端写成中文句子的 message 照说；代号翻成人话，不露代号 */
export function actionProblem(r: SourceResult): string | null {
  if (r.status >= 200 && r.status < 300) return null;
  const said = serverSentence(r); if (said) return said;
  const refused = refusalText(r); if (refused) return refused;
  if (r.status === 0) return '连不上服务器，检查网络后再试。';
  if (r.status === 401) return '登录过期了，请重新登录后再试。';
  if (r.status === 403) return '你的账号现在不能做这一步。';
  if (r.status === 404) return '找不到这条委托了，刷新清单看看。';
  return '没办成，稍后再试。';
}
