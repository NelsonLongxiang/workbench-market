import type { Member, Team } from './team-view';

export type SeatTarget = { host: string; team: string; seat: string; seat_id: string };
export type SeatAction = { action: 'steer' | 'queue'; text: string } | { action: 'stop' };
type SessionEntry = { i: number; role: 'user' | 'assistant'; text: string; time?: number };
export type SessionPage = { entries: SessionEntry[]; from: number; to: number; total: number; stale: boolean };
export type SessionProblem = { ok: false; text: string; unavailable: boolean };
export type SessionResult<T> = { ok: true; data: T; decision?: boolean } | SessionProblem;
const ROUTE = '/api/teams/seat-session';
const PAGE_SIZE = 20;
/** 说一句可能要先把睡着的会话叫醒，服务端最多等节点 45 秒 */
const READ_MS = 30_000, WRITE_MS = 60_000;
const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const matchesTeam = (v: unknown, t: Team) => {
  const r = record(v);
  return r?.host === t.host && r.team === t.team;
};

/** 入口只看登录人的关系清单和当前团队卡。每次实际操作由服务端重新核权。 */
export function canOpenSeatSession(mine: unknown, team: Team, member: Member): boolean {
  const r = record(mine);
  if (!r || typeof r.principal !== 'string' || !r.principal || !team.in_roster || !team.host || !team.team || !member.seat) return false;
  if (Array.isArray(r.teams) && r.teams.some(t => matchesTeam(t, team)) && team.leads.some(lead => lead.principal === r.principal)) return true;
  return member.assigned_to?.principal === r.principal && Array.isArray(r.members) && r.members.some(value => {
    const seat = record(value);
    return seat && matchesTeam(seat, team) && seat.seat === member.seat && (seat.seat_id ?? '') === member.seat_id;
  });
}

/** status 为 0：没收到答复（断网、超时） */
export async function call(url: string, signal: AbortSignal, body?: object) {
  try {
    const response = await fetch(url, {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(body ? WRITE_MS : READ_MS)]),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    });
    return { status: response.status, body: record(await response.json().catch(() => null)) };
  } catch {
    return { status: 0, body: null };
  }
}

export async function getSeatSessionRelations(signal: AbortSignal): Promise<unknown> {
  const r = await call('/api/teams/mine', signal);
  return r.status === 200 ? r.body : null;
}

/** 助理所在节点还没和市场接通时，给本人看的话：说清现状和该由谁做，不把凭据库、配对这些管理员的词抛给本人 */
export const SEAT_NOT_CONNECTED = '助理暂时连不上：市场还没和它所在的节点接通。你不用做什么，管理员接通后就能直接跟它说话。';
function problem(status: number, body: Record<string, unknown> | null, writing = false): SessionProblem {
  const code = body?.code ?? body?.error;
  if (code === 'outbound_off') return { ok: false, text: '对外已断开，暂时无法读取或操作席位会话。', unavailable: true };
  if (status === 401) return { ok: false, text: '请用个人账号重新登录后打开席位会话。', unavailable: true };
  if (code === 'seat_session_no_session') return { ok: false, text: '暂无会话：这个席位在节点上还没有可以打开的会话，等它在节点上开始会话后再来看。', unavailable: true };
  if (typeof code === 'string' && (/^(work_item_|conversation_)/.test(code) || code === 'reason_required')) {
    const message = code === 'conversation_release_no_longer_reversible' ? '这次放行已无法撤回，请刷新事项状态。' :
      code === 'reason_required' ? '请在指令中补上理由。' : '事项指令未执行，请核对事项状态、权限和输入。';
    return { ok: false, text: message, unavailable: false };
  }
  // 市场和席位所在的节点还没接通（凭据库取不到节点委托、还没配对、节点版本对不上）：这是管理员的事，普通人照原话看不懂也做不了什么
  if (typeof code === 'string' && /^seat_session_(vault_unavailable|pairing_[a-z_]+|node_version)$/.test(code)) {
    return { ok: false, text: SEAT_NOT_CONNECTED, unavailable: true };
  }
  if (status === 404 || code === 'seat_session_node_changed') {
    return { ok: false, text: '当前看不到这个席位的会话，请刷新团队页后重新打开。', unavailable: true };
  }
  if (status === 0) return { ok: false, text: writing ? '未收到操作结果，请先刷新会话确认。' : '暂时连不上市场，请重试。', unavailable: writing };
  const detail = typeof body?.message === 'string' ? body.message
    : typeof body?.code === 'string' && typeof body.error === 'string' ? body.error : '';
  return {
    ok: false, unavailable: status === 403 || status >= 500,
    text: detail.trim() ? '节点或市场拒绝了请求：' + detail.trim().slice(0, 512) : '暂时无法访问席位会话，请刷新后重试。',
  };
}

/** 读一页的查询参数 */
export function pageQuery(target: Record<string, string>, before: number | undefined): URLSearchParams {
  const query = new URLSearchParams({ ...target, limit: String(PAGE_SIZE), chars: '4000' });
  if (before !== undefined) query.set('before', String(before));
  return query;
}
/** 节点给的一页，形状对得上才要 */
export function pageOf(body: Record<string, unknown>): SessionResult<SessionPage> {
  const { entries, from, to, total, stale } = body;
  if (typeof from !== 'number' || typeof to !== 'number' || typeof total !== 'number' ||
      ![from, to, total].every(Number.isSafeInteger) || from < 0 || to < from || total < to ||
      typeof stale !== 'boolean' || !Array.isArray(entries) || entries.length > PAGE_SIZE || entries.length !== to - from ||
      !entries.every((row, i) => row?.i === from + i && (row.role === 'user' || row.role === 'assistant') && typeof row.text === 'string' && (row.time === undefined || typeof row.time === 'number'))) {
    return { ok: false, text: '节点返回的会话页格式不正确，请刷新后重试。', unavailable: true };
  }
  return { ok: true, data: { entries, from, to, total, stale } };
}

export async function readSeatSession(target: SeatTarget, before: number | undefined, signal: AbortSignal): Promise<SessionResult<SessionPage>> {
  const r = await call(ROUTE + '?' + pageQuery(target, before), signal);
  return r.status !== 200 || r.body?.ok !== true ? problem(r.status, r.body) : pageOf(r.body);
}

export const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');

export async function sendSeatAction(target: SeatTarget, action: SeatAction, signal: AbortSignal): Promise<SessionResult<string>> {
  const r = await call(ROUTE, signal, { ...target, ...action, request_id: requestId() });
  if (r.status !== 200 || r.body?.ok !== true) return problem(r.status, r.body, true);
  if (r.body.conversation_decision === true) {
    const state = r.body.state === 'held' ? '已撤回放行' : r.body.state === 'delivered' ? '已放行，等待派出' :
      r.body.state === 'done' ? '已验收' : '已退回';
    const undo = typeof r.body.undo_command === 'string' && typeof r.body.undo_until === 'string'
      ? '。派出前可输入 ' + r.body.undo_command + ' 撤回。截止时间 ' + new Date(r.body.undo_until).toLocaleTimeString() : '';
    return { ok: true, data: state + undo, decision: true };
  }
  const said = actionText(action, r.body, '助理已被叫醒，正在处理这句话。');
  return said ? { ok: true, data: said } : { ok: false, text: '节点未确认操作结果，请先刷新会话确认。', unavailable: true };
}

/** 说或停成了之后给人看的一句；节点的答复对不上做的事，就是没确认（null） */
export function actionText(action: SeatAction, body: Record<string, unknown>, woken: string): string | null {
  if (action.action === 'stop') {
    return typeof body.stopped !== 'boolean' ? null : body.stopped ? '已停止当前轮，队列保留。' : '当前没有可停止的轮次。';
  }
  if (body.delivered !== (action.action === 'steer' ? 'steered' : 'queued')) return null;
  // #1107：席位闲着时服务端先叫醒它再送话（woken），本人看到的是「它已经在处理」，不是「排上了」
  return body.woken === true ? woken : action.action === 'steer' ? '已发给当前轮。' : '已加入队列。';
}
