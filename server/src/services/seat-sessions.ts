import type { createUserClient, OwnerAction, UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { fail, NodeDelegateService, nodeFailure, object, PAGE_TIMEOUT_MS, PROMPT_TIMEOUT_MS, type DelegateSpec, type JsonObject } from './node-delegate.ts';
import { goalByHand, isGoalCommand, type OwnerVoiceService, type OwnWords, type Prompt } from './owner-voice.ts';
import { sessionPage, type PageAsked } from './session-page.ts';
import type { SeatKey, TeamService } from './team.ts';
import { executeConversationDecision, parseConversationDecision } from './conversation-work-decisions.ts';

// Only the actions required by the seat conversation entry point.
const SEAT_SESSION_SCOPE: readonly OwnerAction[] = Object.freeze([
  'session.list', 'session.read', 'session.prompt', 'session.stop',
]);
/** 这份委托在节点上的名字和凭据条目：席位会话配对一次，属主的会话页用的也是它 */
export const SEAT_SESSION_DELEGATE: Pick<DelegateSpec, 'scope' | 'days' | 'pairName' | 'titlePrefix'> = Object.freeze({
  scope: SEAT_SESSION_SCOPE, days: 365, pairName: 'WorkBench Market seat sessions', titlePrefix: 'Market seat sessions',
});
export const SESSION_ID = /^session-[0-9a-f][0-9a-f-]{7,63}$/i;
/**
 * 先叫醒再说（#1107 12-20 现场体验）：节点的 steer 只插进正在跑的那一轮，queue 只排到下一轮；席位闲着时两种都不会让它开新的一轮，
 * 本人说的话就一直挂着。节点的 trigger 在席位空闲时把这句话送进去并叫醒它（同一个 session.prompt 权限）。
 * 所以发话先试 trigger；节点说「正在忙」「确认不了是否空闲」或不认识 trigger（旧节点）时，退回本人选的 steer / queue，和以前一样。
 * 说「这个编号用过，内容不一样」的也退回：上一次就是它正忙、按选的方式送的，只是答复没收到。照那种方式再送一次，它认得出是同一句，不会送两遍。
 */
const TRIGGER_FALLBACK = new Set(['busy', 'no-idle-signal', 'mode', 'request-id-conflict']);
/**
 * 先问再做（#1107，属主 12-21 选 A：助理要动手时在对话里问本人，本人回「同意」再做）。
 * 只加在「本人对自己的助理」说的话前面（席位分给他、标了助理）；负责人、属主对席位说话照旧不加。
 */
export const ASK_FIRST_LINE = '【工作台市场·本人对自己的助理】你是我的助理。要动手改任何东西（写数据、改文件、发消息、提交、派单）之前，先在这里说清要做什么、会改哪些，等我回「同意」再做；只是查看或回答的，不用问。';

/** said：只要两边说的话，中间做了什么不要；steps：每句后面又做了几步也写上，files：它交出来的文件也给，都只给属主；browser：给他看的那一页才写，是从哪个浏览器来看的（还没有编号的写 null）：排着的话是不是从这里说的、市场手上正送着的几句，都照它添上 */
export type SessionOperation = { kind: 'read'; page: PageAsked; said?: boolean; steps?: boolean; files?: boolean; numbers?: boolean; browser?: string | null }
  /** own：属主本人在页面上亲手发的（owner-voice.ts）；没有就是代办；images：已上传到该节点的图号；placed：市场替他送排着的那一句，先后和打不打都已经看好了，照写的送 */
  | { kind: 'steer' | 'queue'; text: string; requestId: string; own?: OwnWords; images?: readonly string[]; placed?: true }
  | { kind: 'stop'; requestId: string };
type SdkClient = ReturnType<typeof createUserClient>;
export type SessionClient = Pick<SdkClient, 'read' | 'stop'> & { prompt: Prompt };
/** SDK 的类型只写了 steer / queue；trigger 走同一条路由、同一个 session.prompt 权限，节点按 mode 分 */
export const sessionClient = ({ read, stop, prompt }: SdkClient): SessionClient => ({ read, stop, prompt: prompt as unknown as Prompt });
/** 这件事该用什么样的客户端：各等多久、读的时候要不要过程 */
export const clientOptions = (op: SessionOperation) => (op.kind === 'read' ? { timeoutMs: PAGE_TIMEOUT_MS, said: op.said, after: op.page.after, skip: op.page.skip } : { timeoutMs: PROMPT_TIMEOUT_MS });

/**
 * 对一个已经认准的会话做一件事：读一页、说一句、停当前轮。席位会话（本人、负责人）和属主的会话页（node-sessions.ts）共用这一处。
 * still 问的是「这个人此刻还许不许、节点还是不是那一个」：等过节点之后、把内容交出去或再发一次之前都要问，不行就回它给的话。
 */
export async function actOnSession(client: SessionClient, id: string, op: SessionOperation, secret: string, still: () => UserFailure | undefined): Promise<UserResult<JsonObject>> {
  if (op.kind === 'read') {
    const result = await client.read(id, op.page);
    if (!result.ok) return nodeFailure(result, secret);
    return still() ?? sessionPage(result as unknown as JsonObject, op.page, { ...op, typed: id.startsWith('claude-code:') });
  }
  if (op.kind === 'stop') {
    const result = await client.stop(id, { requestId: op.requestId });
    if (!result.ok) return nodeFailure(result, secret);
    const { stopped, replayed, why, command, resumed } = result as unknown as JsonObject;
    if (typeof stopped !== 'boolean') return fail(502, 'seat_session_node_response', '节点返回了无效停止结果');
    // 别的电脑上的（0.8.41 起）说得更细：没停是因为它自己停着、在等后台的帮手；停了的，正在跑的命令一起停了还是留着跑，是不是马上接着做前面排着的
    return { ok: true, stopped, replayed: replayed === true, ...(!stopped && why === 'helpers' ? { why } : {}),
      ...(stopped && (command === 'ended' || command === 'goes-on') ? { command } : {}), ...(stopped && resumed === true ? { resumed } : {}) };
  }
  const delivered = op.kind === 'steer' ? 'steered' : 'queued';
  const imgs = op.images?.length ? { images: op.images } : {};
  const woke = await client.prompt(id, { mode: 'trigger', text: op.text, requestId: op.requestId, ...imgs });
  if (woke.ok) {
    // 本人说的「/goal …」：宿主当场办了，不进对话。答复里带着目标的原话，最长 8,000 字，加上前后几行，要收得全
    if (woke.delivered === 'command') {
      const { kind, text } = object(woke.result) ? woke.result : {};
      if (kind !== 'success' && kind !== 'error') return fail(502, 'seat_session_node_response', '节点没说那条命令办成没有');
      return { ok: true, delivered: 'command', done: kind === 'success', result: typeof text === 'string' ? text.slice(0, 9000) : '', replayed: woke.replayed === true };
    }
    if (woke.delivered !== 'steered') return fail(502, 'seat_session_node_response', '节点返回了无效操作结果');
    return { ok: true, delivered, woken: woke.woken === true, replayed: woke.replayed === true };
  }
  if (!TRIGGER_FALLBACK.has(String(woke.code))) return nodeFailure(woke, secret);
  const gone = still();
  if (gone) return gone;
  const result = await client.prompt(id, { mode: op.kind, text: op.text, requestId: op.requestId, ...imgs });
  if (!result.ok) return nodeFailure(result, secret);
  if (result.delivered !== delivered) return fail(502, 'seat_session_node_response', '节点返回了无效操作结果');
  return { ok: true, delivered, woken: false, replayed: result.replayed === true };
}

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
      ...SEAT_SESSION_DELEGATE,
      code: 'seat_session',
      blocked: 'seat-session',
      nodeChangedText: '节点或席位绑定已变化，请重新打开会话',
      notFoundText: '当前看不到这个席位的会话',
    });
  }

  private get teams(): TeamService { return this.ctx.get('teams') as TeamService; }
  private get voice(): OwnerVoiceService { return this.ctx.get('ownerVoice') as OwnerVoiceService; }

  async execute(principal: string, seat: SeatKey, op: SessionOperation): Promise<UserResult<JsonObject>> {
    const target = this.teams.resolveSeatSessionTarget(principal, seat);
    if (!target.ok) return fail(target.http, target.code, target.message);
    const audit = <T extends UserResult<JsonObject>>(result: T): T => {
      console.log(JSON.stringify({ source: 'seat-sessions', by: principal, host: target.seat.host, team: target.seat.team,
        seat: target.seat.seat, seat_id: target.seat.seat_id, action: op.kind, ...('own' in op && op.own ? { own: true } : {}), status: result.ok ? 200 : result.status, at: new Date().toISOString() }));
      return result;
    };
    const decision = op.kind !== 'read' && op.kind !== 'stop' && parseConversationDecision(op.text);
    const assignment = decision ? this.teams.assistantAssignment(principal, target.seat) : null;
    if (decision && assignment === null) return audit(fail(403, 'conversation_decision_own_assistant_required', '只接受本人助理会话的指令'));
    const says = op.kind === 'steer' || op.kind === 'queue', own = says ? op.own : undefined, held = says && goalByHand(op.text, own);
    if (held) return audit(held);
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
    const beforeList = recheck();
    if (!beforeList) return audit(this.nodeChanged());
    const listed = await this.clientFor(node, stored.delegate, beforeList.actor).sessions({ team: beforeList.seat.seat });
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
    const todo = says && !(own && isGoalCommand(op.text)) && this.teams.assistantAssignment(principal, target.seat) !== null ? { ...op, text: ASK_FIRST_LINE + '\n' + op.text } : op;
    const client = await this.voice.through(sessionClient(this.clientFor(node, stored.delegate, beforeAction.actor, clientOptions(op))), own, node, beforeAction.actor);
    if ('ok' in client) return audit(client);
    const voice = op.kind === 'read' ? await this.voice.heard(node, principal) : undefined;
    const still = () => (recheck() ? undefined : this.nodeChanged()), gone = still();
    if (gone) return audit(gone);
    const result = await actOnSession(client, id, todo, stored.secret, still);
    return audit(result.ok && voice !== undefined ? { ...result, voice } : result);
  }
}
