import type { OwnerAction, PageOptions, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { fail, NodeDelegateService, nodeFailure, object, type JsonObject } from './node-delegate.ts';
import type { SeatKey, TeamService } from './team.ts';
import { executeConversationDecision, parseConversationDecision } from './conversation-work-decisions.ts';

// Only the actions required by the seat conversation entry point.
const SEAT_SESSION_SCOPE: readonly OwnerAction[] = Object.freeze([
  'session.list', 'session.read', 'session.prompt', 'session.stop',
]);
const SESSION_ID = /^session-[0-9a-f][0-9a-f-]{7,63}$/i;
/**
 * 先叫醒再说（#1107 12-20 现场体验）：节点的 steer 只插进正在跑的那一轮，queue 只排到下一轮；席位闲着时两种都不会让它开新的一轮，
 * 本人说的话就一直挂着。节点的 trigger 在席位空闲时把这句话送进去并叫醒它（同一个 session.prompt 权限）。
 * 所以发话先试 trigger；节点说「正在忙」「确认不了是否空闲」或不认识 trigger（旧节点）时，退回本人选的 steer / queue，和以前一样。
 */
const TRIGGER_FALLBACK = new Set(['busy', 'no-idle-signal', 'mode']);
/**
 * 先问再做（#1107，属主 12-21 选 A：助理要动手时在对话里问本人，本人回「同意」再做）。
 * 只加在「本人对自己的助理」说的话前面（席位分给他、标了助理）；负责人、属主对席位说话照旧不加。
 */
export const ASK_FIRST_LINE = '【工作台市场·本人对自己的助理】你是我的助理。要动手改任何东西（写数据、改文件、发消息、提交、派单）之前，先在这里说清要做什么、会改哪些，等我回「同意」再做；只是查看或回答的，不用问。';

type SeatOperation = { kind: 'read'; page: PageOptions }
  | { kind: 'steer' | 'queue'; text: string; requestId: string }
  | { kind: 'stop'; requestId: string };

function sameSeat(a: SeatKey, b: SeatKey): boolean {
  return a.host === b.host && a.team === b.team && a.seat === b.seat && a.seat_id === b.seat_id;
}

function uniqueSeatSessionId(response: unknown, handle: string): string | null {
  if (!object(response) || response.ok !== true || response.truncated !== false || response.count !== 1 ||
      !Array.isArray(response.sessions) || response.sessions.length !== 1) return null;
  const row: unknown = response.sessions[0];
  if (!object(row) || row.team !== handle || row.joined !== true || row.archived !== false ||
      typeof row.id !== 'string' || !SESSION_ID.test(row.id) || row.id.slice(8, 16).toLowerCase() !== handle.split('/')[1]) return null;
  return row.id;
}

/** 节点明确回了「这个席位一个会话都没有」。清单不完整、对不上、多于一个都不算 */
function hasNoSession(response: unknown): boolean {
  return object(response) && response.ok === true && response.truncated === false && response.count === 0 &&
    Array.isArray(response.sessions) && response.sessions.length === 0;
}

export class SeatSessionService extends NodeDelegateService {
  constructor(ctx: any) {
    super(ctx, 'seatSessions', {
      scope: SEAT_SESSION_SCOPE,
      pairName: 'WorkBench Market seat sessions',
      titlePrefix: 'Market seat sessions',
      code: 'seat_session',
      blocked: 'seat-session',
      nodeChangedText: '节点或席位绑定已变化，请重新打开会话',
      notFoundText: '当前看不到这个席位的会话',
    });
  }

  private get teams(): TeamService { return this.ctx.get('teams') as TeamService; }

  async execute(principal: string, seat: SeatKey, op: SeatOperation): Promise<UserResult<JsonObject>> {
    const target = this.teams.resolveSeatSessionTarget(principal, seat);
    if (!target.ok) return fail(target.http, target.code, target.message);
    const audit = <T extends UserResult<JsonObject>>(result: T): T => {
      console.log(JSON.stringify({ source: 'seat-sessions', by: principal, host: target.seat.host, team: target.seat.team,
        seat: target.seat.seat, seat_id: target.seat.seat_id, action: op.kind, status: result.ok ? 200 : result.status, at: new Date().toISOString() }));
      return result;
    };
    const decision = op.kind !== 'read' && op.kind !== 'stop' && parseConversationDecision(op.text);
    const assignment = decision ? this.teams.assistantAssignment(principal, target.seat) : null;
    if (decision && assignment === null) return audit(fail(403, 'conversation_decision_own_assistant_required', '只接受本人助理会话的指令'));
    const off = this.off();
    if (off) return audit(off);
    const node = this.pin(target.node);
    if (!node || !await this.checkCard(node)) return audit(this.nodeChanged());
    const stored = await this.storedDelegate(node);
    if (!stored) return audit(this.vaultLocked());

    // The authorization and exact roster handle may change while awaiting node or vault I/O.
    const recheck = () => {
      const current = this.teams.resolveSeatSessionTarget(principal, seat, target.node);
      return current.ok && sameSeat(current.seat, target.seat) && this.current(node) ? current : undefined;
    };
    const clientFor = (actor: typeof target.actor) => this.clientFor(node, stored.delegate, actor);
    const beforeList = recheck();
    if (!beforeList) return audit(this.nodeChanged());
    const listed = await clientFor(beforeList.actor).sessions({ team: beforeList.seat.seat });
    if (!listed.ok) return audit(nodeFailure(listed, stored.secret));
    const id = uniqueSeatSessionId(listed, target.seat.seat);
    if (!id) {
      // 这句话是给「和我的助理对话」用的：助理标记开关关着时照原来回
      if (!hasNoSession(listed) || !this.teams.assistantMarkEnabled()) return audit(this.missing());
      // 能走到这里的人本来就看得到这个席位，说「节点上没有会话」不透露别的；等清单期间权限或节点变了就不说
      return audit(recheck() ? fail(404, 'seat_session_no_session', '节点上现在没有这个席位的会话') : this.nodeChanged());
    }
    const beforeAction = recheck();
    if (!beforeAction) return audit(this.nodeChanged());
    if (decision && assignment !== null) {
      const result = executeConversationDecision({ principal, assignment, session: id, requestId: op.requestId, utterance: op.text }, () => {
        const current = recheck();
        return current ? this.teams.assistantAssignment(principal, current.seat) : null;
      });
      return audit(result.body.ok === true ? { ...result.body, ok: true, conversation_decision: true } :
        fail(result.status, String(result.body.error), '指令未执行，请确认事项状态、权限和输入。'));
    }
    const client = clientFor(beforeAction.actor);
    if (op.kind === 'read') {
      const result = await client.read(id, op.page);
      if (!result.ok) return audit(nodeFailure(result, stored.secret));
      if (!recheck()) return audit(this.nodeChanged());
      const { from, to, total, stale } = result;
      if (![from, to, total].every(Number.isSafeInteger) || from < 0 || to < from || total < to || typeof stale !== 'boolean' ||
          !Array.isArray(result.entries) || result.entries.length > 100 || result.entries.length !== to - from) {
        return audit(fail(502, 'seat_session_node_response', '节点返回了无效会话页'));
      }
      const entries = result.entries.filter((row, offset) => object(row) && row.i === from + offset &&
        (row.role === 'user' || row.role === 'assistant') && typeof row.text === 'string')
        .map(row => ({ i: row.i, role: row.role, text: row.text, ...(Number.isFinite(row.time) ? { time: row.time } : {}) }));
      if (entries.length !== result.entries.length) return audit(fail(502, 'seat_session_node_response', '节点返回了无效会话条目'));
      return audit({ ok: true, entries, total, from, to, stale });
    }
    if (op.kind === 'stop') {
      const result = await client.stop(id, { requestId: op.requestId });
      if (!result.ok) return audit(nodeFailure(result, stored.secret));
      if (typeof result.stopped !== 'boolean') return audit(fail(502, 'seat_session_node_response', '节点返回了无效停止结果'));
      return audit({ ok: true, stopped: result.stopped, replayed: result.replayed === true });
    }
    const delivered = op.kind === 'steer' ? 'steered' : 'queued';
    const text = this.teams.assistantAssignment(principal, target.seat) !== null ? ASK_FIRST_LINE + '\n' + op.text : op.text;
    // SDK 的类型只写了 steer / queue；trigger 走同一条路由、同一个 session.prompt 权限，节点按 mode 分
    const woke = await client.prompt(id, { mode: 'trigger' as unknown as 'steer', text, requestId: op.requestId });
    if (woke.ok) {
      if (woke.delivered !== 'steered') return audit(fail(502, 'seat_session_node_response', '节点返回了无效操作结果'));
      return audit({ ok: true, delivered, woken: (woke as { woken?: unknown }).woken === true, replayed: woke.replayed === true });
    }
    if (!TRIGGER_FALLBACK.has(String(woke.code))) return audit(nodeFailure(woke, stored.secret));
    if (!recheck()) return audit(this.nodeChanged());
    const result = await client.prompt(id, { mode: op.kind, text, requestId: op.requestId });
    if (!result.ok) return audit(nodeFailure(result, stored.secret));
    if (result.delivered !== delivered) return audit(fail(502, 'seat_session_node_response', '节点返回了无效操作结果'));
    return audit({ ok: true, delivered, woken: false, replayed: result.replayed === true });
  }
}
