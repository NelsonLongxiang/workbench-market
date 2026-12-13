/**
 * 助理凭本人签的代办委托（作用域 work:read）看本人安排的事的进度（#1107 第 5 项第一片，只读）。
 *
 * 经 MCP 的 work_list、work_get。每次调用现判：这个席位此刻是本人的助理、本人签给它的委托有效且带 work:read。
 * 只认**本人建的事**：本人在页面上还看得到的别人的事（当团队负责人、持管理层授予）不开给助理。
 * 能做什么（waiting_on_you）、进展和提问都用页面详情同一批函数算。
 */
import { svc } from './context.ts';
import { HttpError } from './errors.ts';
import { seatAsksOf, seatProgressOf, seatSubitemsOf } from './seat-messages.ts';
import { canOf, itemRoles, type WorkItemViewer } from './work-item-access.ts';
import { delegationsOfSession } from './services/delegated-bench.ts';
import { effectiveDelegation, WORK_READ_SCOPE, type PersonDelegation } from './services/person-delegations.ts';
import { overdueOf, STATES, type WorkItemRow, type WorkItemService, type WorkItemState } from './services/work-item.ts';

const LIST_MAX = 50, TIMELINE_MAX = 30;

function workDelegations(sessionId: number, now: number): PersonDelegation[] {
  return delegationsOfSession(sessionId, now).flatMap((id) => {
    const live = effectiveDelegation(id, now);
    return live.ok && live.delegation.scopes.includes(WORK_READ_SCOPE) ? [live.delegation] : [];
  });
}
/** 列工具目录用 */
export const delegatedWorkTool = (sessionId: number, now = Date.now()): boolean => workDelegations(sessionId, now).length > 0;

const viewerOf = (principal: string): WorkItemViewer => ({ admin: false, principal, person: true, actor: principal, management: false });
const createdBy = (item: WorkItemRow, viewer: WorkItemViewer): boolean => itemRoles(item, viewer).includes('creator');
/** 页面上此刻轮到本人点的动作 */
function waitingOnYou(item: WorkItemRow, viewer: WorkItemViewer): string[] {
  const can = canOf(item, viewer);
  return (['release', 'answer', 'verify', 'reply'] as const).filter((k) => can[k]);
}
const head = (item: WorkItemRow, viewer: WorkItemViewer) => ({
  item_id: item.id, title: item.title, state: item.state, seat: item.seat, updated_at: item.updated_at,
  due: item.due_at ? item.due_at.slice(0, 10) : null, overdue: overdueOf(item), waiting_on_you: waitingOnYou(item, viewer),
});

const refuse = (status: number, code: string, message: string): never => { throw new HttpError(status, `${code}：${message}`, { error: code, message }); };

function list(principal: string, args: Record<string, unknown>) {
  const state = args.state;
  if (state !== undefined && !(STATES as readonly string[]).includes(state as string)) refuse(400, 'work_items_state_invalid', '状态只能是：' + STATES.join('、'));
  const viewer = viewerOf(principal);
  const page = svc<WorkItemService>('workItems').page({ scope: { kind: 'mine', principal }, state: state as WorkItemState | undefined, limit: LIST_MAX });
  return {
    items: page.items.filter((w) => createdBy(w, viewer)).map((w) => ({ ...head(w, viewer), last_progress: w.last_log ? { text: w.last_log.text, at: w.last_log.at } : null })),
    total: page.total, ...(page.next ? { truncated: true } : {}),
  };
}

function get(principal: string, args: Record<string, unknown>) {
  const viewer = viewerOf(principal);
  const items = svc<WorkItemService>('workItems');
  const id = args.item_id;
  const item = typeof id === 'string' && id.length <= 128 ? items.get(id) : undefined;
  // 别人的事和不存在回同一句
  if (!item || !createdBy(item, viewer)) return refuse(404, 'work_item_not_found', '没有这件事，或它不是本人安排的');
  return {
    ...head(item, viewer), priority: item.priority,
    progress: seatProgressOf(item), subitems: seatSubitemsOf(item), asks: seatAsksOf(item),
    timeline: items.log(item.id).filter((l) => !l.rejected).slice(-TIMELINE_MAX).map((l) => ({ at: l.at, what: l.fact, state: l.to_state })),
  };
}

/** 跑一个看进度的工具；这个会话此刻没有这样的委托返回 null（按未授权处理） */
export async function runWorkTool(sessionId: number, toolName: string, args: unknown, now = Date.now()): Promise<unknown> {
  const delegation = workDelegations(sessionId, now)[0];
  if (!delegation) return null;
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const out = toolName === 'work_list' ? list(delegation.principal_id, a) : get(delegation.principal_id, a);
  console.log(JSON.stringify({ source: 'delegated-work', by: delegation.principal_id, via: 'assistant', delegation_id: delegation.id, session_id: sessionId, tool: toolName, at: new Date().toISOString() }));
  return out;
}
