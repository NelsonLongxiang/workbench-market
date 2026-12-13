/** 助理代建只凭当前有效的 work:create 委托。派发仍走事项过目流程。 */
import { HttpError } from './errors.ts';
import { WORK_CREATE_DEF } from './ask-mcp-tools.ts';
import { delegationsOfSession } from './services/delegated-bench.ts';
import { effectiveDelegation, WORK_CREATE_SCOPE } from './services/person-delegations.ts';
import { areaOfBody, arrangeAreaFor, arrangeTask } from './task-center.ts';

const fields = new Set(Object.keys(WORK_CREATE_DEF.inputSchema.properties ?? {}));

function createDelegations(sessionId: number, now = Date.now()) {
  return delegationsOfSession(sessionId, now).flatMap((id) => {
    const live = effectiveDelegation(id, now);
    return live.ok && live.delegation.scopes.includes(WORK_CREATE_SCOPE) ? [live.delegation] : [];
  });
}

export function delegatedCreateTool(sessionId: number) {
  return createDelegations(sessionId).length > 0;
}

export function runDelegatedCreate(sessionId: number, args: unknown) {
  const candidates = createDelegations(sessionId);
  if (!candidates.length) return null;
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some((key) => !fields.has(key))) {
    throw new HttpError(400, '请只填写事项字段和委托编号', { error: 'work_create_invalid' });
  }
  const body = args as Record<string, unknown>;
  if (body.delegation_id !== undefined && typeof body.delegation_id !== 'string') {
    throw new HttpError(400, '委托编号须为字符串', { error: 'work_create_invalid' });
  }
  let delegation = candidates[0];
  if (body.delegation_id !== undefined) {
    const chosen = candidates.find((entry) => entry.id === body.delegation_id);
    if (!chosen) return null;
    delegation = chosen;
  } else if (candidates.length > 1) {
    throw new HttpError(400, '有多份有效委托，请指定委托编号', { error: 'work_create_delegation_required' });
  }
  const area = areaOfBody(body);
  if (area === null) throw new HttpError(400, '领域标识无效', { error: 'area_invalid' });
  const principal = delegation.principal_id;
  const out = arrangeTask(body, principal, new Date(), area === undefined ? undefined : arrangeAreaFor(principal, area), {
    id: delegation.id,
    check: () => createDelegations(sessionId).some((entry) => entry.id === delegation.id && entry.principal_id === principal),
  });
  if (out.status >= 400) throw new HttpError(out.status, String(out.body.message ?? out.body.error), out.body);
  return { ...out.body, created_via: 'assistant' };
}
