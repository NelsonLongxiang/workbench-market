/**
 * 助理凭本人签的代办委托（作用域 ask:answer）替本人回答团队的提问（#1107，属主 2026-12-11 裁定一）。
 *
 * 只经 MCP 的 ask_list、ask_answer 两个工具，只给席位换来的会话；不看会话的授予，网关关着也不放开。每次调用现判：
 *   · 这个席位此刻是本人的助理，本人签给它的委托有效、带 ask:answer（和读台同一处找，services/delegated-bench.ts）；
 *   · 事项是**本人建的**，且按页面同一个判法（itemDecisionVerdict）本人能答。管理层替别人答的那条路不开给助理；
 *   · 提问来自**另一支核实得出的团队**——不让一支团队自己问、自己替人答。投递上的团队名是一个字符串，不能直接信：
 *     它要和那台节点（对端启用、键对得上）名册里的某一队逐字相同，且名册里没有第二个只是写法不同的队；
 *     它不能是助理自己的队（分配上记的那一队，和名册里这个席位现在所在的队，比较时忽略大小写、全半角、多余空白和斜杠）。
 *     任何一样对不上都按不让处理。
 * 答复走页面同一个函数（answerItemAsk），记在本人名下，事项日志带 via: assistant。
 */
import { svc } from './context.ts';
import { HttpError } from './errors.ts';
import { answerItemAsk } from './attention-answers.ts';
import { itemDecisionVerdict } from './work-item-access.ts';
import { deliveryTarget } from './services/a2a-replies.ts';
import { verifiedSeatsOfRoot } from './services/a2a-roster.ts';
import { askLogRow, openSeatAsks, type OpenSeatAsk } from './services/attention-sources.ts';
import { delegationsOfSession } from './services/delegated-bench.ts';
import { ASK_SCOPE, effectiveDelegation, type PersonDelegation } from './services/person-delegations.ts';
import { itemIdForEvent, type WorkItemRow, type WorkItemService } from './services/work-item.ts';

/** 一次最多回多少条、最多翻过多少条提问 */
const LIST_MAX = 50, PAGE = 100, PAGES = 5;

function askDelegations(sessionId: number, now: number): PersonDelegation[] {
  return delegationsOfSession(sessionId, now).flatMap((id) => {
    const live = effectiveDelegation(id, now);
    return live.ok && live.delegation.scopes.includes(ASK_SCOPE) ? [live.delegation] : [];
  });
}
/** 列工具目录用 */
export const delegatedAskTool = (sessionId: number, now = Date.now()): boolean => askDelegations(sessionId, now).length > 0;

/** 只是写法不同的团队名归成一个 */
const canon = (team: string): string => team.normalize('NFKC').toLowerCase().split('/').map((part) => part.trim()).filter(Boolean).join('/');

/** 这次提问是不是来自另一支核实得出的团队（对这份委托的助理席位来说） */
function fromAnotherTeam(deliveryId: number, mine: PersonDelegation): boolean {
  const target = deliveryTarget(deliveryId);
  if (!target) return false;
  let root: string;
  try { root = new URL(target.target_url).origin; } catch { return false; }
  const seats = verifiedSeatsOfRoot(root);
  const asking = canon(target.team);
  const spelled = [...new Set(seats.map((s) => s.team))].filter((t) => canon(t) === asking);
  if (spelled.length !== 1 || spelled[0] !== target.team) return false;
  if (seats[0].host !== mine.host) return true;
  const own = [mine.team, ...seats.filter((s) => s.seat_id === mine.seat_id).map((s) => s.team)];
  return !own.some((t) => canon(t) === asking);
}

type Judged = { ok: true; delegation: PersonDelegation; item: WorkItemRow } | { ok: false; reason: 'not-found' | 'own-team' };
function judge(delegations: readonly PersonDelegation[], eventId: string, deliveryId: number): Judged {
  const item = svc<WorkItemService>('workItems').get(itemIdForEvent(eventId));
  if (!item) return { ok: false, reason: 'not-found' };
  const mine = delegations.find((d) => {
    const v = itemDecisionVerdict(item, { admin: false, principal: d.principal_id, person: true, actor: d.principal_id, management: false }, 'answer');
    return v.ok && v.as === 'creator';
  });
  if (!mine) return { ok: false, reason: 'not-found' };
  if (!fromAnotherTeam(deliveryId, mine)) return { ok: false, reason: 'own-team' };
  return { ok: true, delegation: mine, item };
}

function optionsOf(askLogId: number): string[] {
  try {
    const options = (JSON.parse(askLogRow(askLogId)?.detail || '{}') as { question?: { options?: unknown } }).question?.options;
    return Array.isArray(options) ? options.filter((o): o is string => typeof o === 'string') : [];
  } catch { return []; }
}

function list(delegations: readonly PersonDelegation[]) {
  const asks: Record<string, unknown>[] = [];
  let after: { asked_at: string; delivery_id: number } | null = null, more = false;
  for (let page = 0; page < PAGES; page++) {
    const rows: OpenSeatAsk[] = openSeatAsks(after, PAGE);
    for (const row of rows) {
      const j = judge(delegations, row.event_id, row.delivery_id);
      if (!j.ok) continue;
      if (asks.length >= LIST_MAX) { more = true; break; }
      asks.push({ item_id: j.item.id, ask_id: row.ask_log_id, title: j.item.title, question: row.question, options: optionsOf(row.ask_log_id), team: row.target_team, asked_at: row.asked_at });
    }
    if (more || rows.length < PAGE) break;
    after = { asked_at: rows[rows.length - 1].asked_at, delivery_id: rows[rows.length - 1].delivery_id };
    if (page === PAGES - 1) more = true;
  }
  return { asks, ...(more ? { truncated: true } : {}) };
}

const refuse = (status: number, code: string, message: string): never => { throw new HttpError(status, `${code}：${message}`, { error: code, message }); };

async function answer(sessionId: number, delegations: readonly PersonDelegation[], args: Record<string, unknown>) {
  const { item_id: itemId, ask_id: askId } = args;
  if (typeof itemId !== 'string' || !itemId || itemId.length > 128 || typeof askId !== 'number' || !Number.isSafeInteger(askId) || askId <= 0) refuse(400, 'seat_ask_bad_request', '要给 item_id（字符串）和 ask_id（正整数），来自 ask_list');
  const notFound = () => refuse(404, 'seat_ask_not_found', '没有这条提问，或它不归你代答');
  const row = askLogRow(askId as number);
  if (!row || itemIdForEvent(row.event_id) !== itemId) return notFound();
  const j = judge(delegations, row.event_id, row.delivery_id);
  if (!j.ok) return j.reason === 'not-found' ? notFound() : refuse(403, 'seat_ask_from_own_team', '这条提问来自你所在的团队（或认不出来自哪一队），要本人在市场页面上答');
  const principal = j.delegation.principal_id;
  const out = await answerItemAsk(itemId as string, askId as number, principal, { answer: args.answer, text: args.text }, '', 'assistant');
  console.log(JSON.stringify({ source: 'delegated-ask', by: principal, via: 'assistant', delegation_id: j.delegation.id, session_id: sessionId, item_id: itemId, ask_id: askId, status: out.status, at: new Date().toISOString() }));
  const body = (out.body ?? {}) as Record<string, unknown>;
  if (out.status >= 300) refuse(out.status, String(body.error ?? 'seat_ask_answer_failed'), '没有答成');
  return { item_id: itemId, ask_id: askId, duplicate: out.duplicate === true, result: body };
}

/** 跑一个提问工具；这个会话此刻没有能答提问的委托返回 null（按未授权处理） */
export async function runAskTool(sessionId: number, toolName: string, args: unknown, now = Date.now()): Promise<unknown> {
  const delegations = askDelegations(sessionId, now);
  if (!delegations.length) return null;
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
  return toolName === 'ask_list' ? list(delegations) : answer(sessionId, delegations, a);
}

/** 启动自检：不是席位主体的会话拿不到这两个工具 */
export function delegatedAskSelfCheck(): { ok: boolean; reason: string | null } {
  return delegatedAskTool(-1) ? { ok: false, reason: 'delegated-ask-open-to-anyone' } : { ok: true, reason: null };
}
