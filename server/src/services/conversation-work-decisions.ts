import { db } from '../db.ts';
import { svc } from '../context.ts';
import { applyItemDecision } from '../attention-answers.ts';
import { itemDecisionVerdict, isManagement } from '../work-item-access.ts';
import { eventOfItem } from '../seat-messages.ts';
import { releaseCore, sqliteUtcIn, undoUnsentRelease } from '../workbench-events.ts';
import { heldDeliveryIds, inWorkbenchEventTx } from './workbench-events-store.ts';
import type { WorkItemService } from './work-item.ts';

const verbs = { '放行': 'release', '验收': 'verify', '退回': 'return' } as const;
type Decision = { action: typeof verbs[keyof typeof verbs]; item: string; reason: string } | { action: 'undo'; original: string };

/** Only the complete, explicitly addressed composer command is executable. */
export function parseConversationDecision(utterance: string): Decision | undefined {
  if (/[\r\n\u2028\u2029]/u.test(utterance)) return;
  const line = utterance.trim();
  const undo = /^\/撤回放行 ([A-Za-z0-9._:-]{1,64})$/u.exec(line);
  if (undo) return { action: 'undo', original: undo[1] };
  const match = /^\/(放行|验收|退回) (wi_[A-Za-z0-9_-]{1,96})(?:[：:] (.{1,500}))?$/u.exec(line);
  if (!match) return;
  const action = verbs[match[1] as keyof typeof verbs];
  const reason = match[3]?.trim() ?? '';
  if ((action === 'return' && !reason) || (action === 'release' && match[3])) return;
  return { action, item: match[2], reason };
}

type Command = { principal: string; assignment: number; session: string; requestId: string; utterance: string };
type Outcome = { status: number; body: Record<string, unknown> };
type Recorded = { assignment_id: number; session_id: string; utterance: string; item_id: string; status: number;
  result: string; release_seq: number | null; delivery_ids: string; action: string };
const fail = (status: number, error: string): Outcome => ({ status, body: { error } });
const read = (principal: string, messageId: string) => db.prepare(
  'SELECT * FROM conversation_work_decisions WHERE principal = ? AND message_id = ?',
).get(principal, messageId) as Recorded | undefined;

/** Called synchronously from the verified seat-session ingress. No actor or authorization comes from the node or body. */
export function executeConversationDecision(command: Command, liveAssignment: () => number | null): Outcome {
  const decision = parseConversationDecision(command.utterance);
  if (!decision) return fail(400, 'conversation_decision_syntax');
  return inWorkbenchEventTx(() => {
    const { principal, assignment, session, requestId, utterance } = command;
    if (liveAssignment() !== assignment) return fail(403, 'conversation_decision_own_assistant_required');
    const prior = read(principal, requestId);
    if (prior) {
      if (prior.assignment_id !== assignment || prior.session_id !== session || prior.utterance !== utterance) {
        return fail(409, 'conversation_decision_replay_conflict');
      }
      return { status: prior.status, body: { ...JSON.parse(prior.result), duplicate: true } };
    }
    const original = decision.action === 'undo' ? read(principal, decision.original) : undefined;
    const itemId = decision.action === 'undo' ? original?.item_id ?? '' : decision.item;
    const items = svc<WorkItemService>('workItems');
    const item = items.get(itemId);
    const viewer = { principal, person: true, admin: false, actor: principal, management: isManagement(principal, false) };
    const verdict = itemDecisionVerdict(item, viewer, decision.action === 'undo' ? 'release' : decision.action);
    let releaseSeq: number | null = null;
    let deliveryIds: number[] = [];
    const now = new Date();
    const at = now.toISOString();
    const result = (() => {
      if (decision.action === 'undo' && (!original || original.action !== 'release' || original.status !== 200 ||
          original.assignment_id !== assignment || original.session_id !== session)) return fail(404, 'conversation_release_not_found');
      if (!verdict.ok) return fail(verdict.status, verdict.error);
      if (!item) return fail(404, 'work_item_not_found');
      if (decision.action === 'undo') {
        const event = eventOfItem(item);
        if (item.state !== 'delivered' || original?.release_seq == null || items.lastEntrySeq(item.id, ['delivered']) !== original.release_seq ||
            !event || !undoUnsentRelease(event, JSON.parse(original.delivery_ids), at.slice(0, 19).replace('T', ' '), principal, requestId)) {
          return fail(409, 'conversation_release_no_longer_reversible');
        }
        if (items.get(item.id)?.state !== 'held') throw new Error('release rollback projection incomplete');
        return { status: 200, body: { ok: true, item_id: item.id, state: 'held' } };
      }
      if (decision.action === 'release') {
        const event = eventOfItem(item);
        if (item.state !== 'held' || !event) return fail(409, 'work_item_not_held');
        deliveryIds = (heldDeliveryIds(event) as { id: number }[]).map(row => row.id);
        const deadline = sqliteUtcIn(30_000);
        const released = releaseCore(event, principal, verdict.acting_for, '助理对话原话 ' + requestId, deadline);
        if (released.status !== 200) return released;
        releaseSeq = items.lastEntrySeq(item.id, ['delivered']);
        if (releaseSeq === null || items.get(item.id)?.state !== 'delivered') throw new Error('release projection incomplete');
        return { status: 200, body: { ok: true, item_id: item.id, state: 'delivered', undo_command: '/撤回放行 ' + requestId,
          undo_until: deadline.replace(' ', 'T') + 'Z' } };
      }
      if (item.state !== 'ready') return fail(409, 'work_item_not_ready');
      return applyItemDecision(decision.action, item.id, { reason: decision.reason }, principal, verdict.acting_for);
    })();
    db.prepare(
      'INSERT INTO conversation_work_decisions (principal, message_id, assignment_id, session_id, utterance, item_id, action, at, status, result, release_seq, delivery_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(principal, requestId, assignment, session, utterance, itemId, decision.action, at, result.status,
      JSON.stringify(result.body), releaseSeq, JSON.stringify(deliveryIds));
    return result;
  });
}
