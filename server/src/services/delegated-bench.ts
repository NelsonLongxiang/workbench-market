/**
 * 席位凭代办委托读台（#1107，属主 2026-12-11 定：助理用它在节点团队里已有的席位身份办事，市场不另发令牌）。
 *
 * 席位用节点签名换来的 MCP 会话（services/seat-tokens.ts）调台工具时，除了直接批给它的授予，还认一条：
 * 这个席位此刻是某人的助理，那个人签给它的委托此刻有效。每次调用现判，不缓存、不落授予行：
 *   · 会话是席位的授权主体，它记的节点（根地址、公钥完整指纹）和席位号，与那条分配逐项一致；
 *   · 分配还在、还标着助理，助理标记开关没关；
 *   · judgeDelegatedAction 放行：委托没撤没过期、签的人在用、本人**当下**的权限盖得住、台和作用域都在委托里。
 * 这一片只认读（下表）。写类作用域签得出来，但这里不认。
 */
import { db } from '../db.ts';
import { svc } from '../context.ts';
import { DELEGABLE_SCOPES, effectiveDelegation, judgeDelegatedAction } from './person-delegations.ts';
import type { TeamService } from './team.ts';

/** 凭委托能调的台工具 → 判定用的动作 */
export const DELEGATED_TOOLS: ReadonlyMap<string, string> = new Map([
  ['dataset_list', 'bench-store.dataset-list'],
  ['dataset_query', 'bench-store.query'],
  ['view_get', 'bench-store.view-get'],
  ['view_versions', 'bench-store.view-versions'],
  ['view_diff', 'bench-store.view-diff'],
]);

/** 这个会话此刻是哪些委托的受托人（不是席位主体的会话一份都没有） */
export function delegationsOfSession(sessionId: number, now: number): string[] {
  if (!svc<TeamService>('teams').assistantMarkEnabled()) return [];
  return (db.prepare(`SELECT d.id AS id FROM a2a_seat_subjects s
    JOIN seat_assignments a ON a.host = s.host AND a.seat_id = s.seat_id AND a.peer_root = s.peer_root AND a.key_fingerprint = s.key_fingerprint AND a.ended_at IS NULL AND a.assistant = 1
    JOIN person_delegations d ON d.assignment_id = a.id AND d.principal_id = a.principal_id AND d.revoked_at IS NULL AND d.expires_at > ?
    WHERE s.session_id = ? AND s.seat_id <> '' ORDER BY d.created_at DESC, d.id LIMIT 16`).all(now, sessionId) as { id: string }[]).map((r) => r.id);
}

export type Delegated = { delegation_id: string; principal: string };

/** 凭委托能不能在这个台上调这个工具。能就说是替谁、凭哪一份 */
export function delegatedAccess(sessionId: number, toolName: string, bench: string, now = Date.now()): Delegated | null {
  const action = DELEGATED_TOOLS.get(toolName);
  if (!action) return null;
  for (const id of delegationsOfSession(sessionId, now)) {
    const verdict = judgeDelegatedAction(id, action, bench, now);
    if (verdict.ok) return { delegation_id: id, principal: verdict.delegation.principal_id };
  }
  return null;
}

/** 列工具目录用：这个会话此刻凭委托能不能调这个工具（哪个台在调用时再判） */
export function delegatedTool(sessionId: number, toolName: string, now = Date.now()): boolean {
  if (!DELEGATED_TOOLS.has(toolName)) return false;
  return delegationsOfSession(sessionId, now).some((id) => {
    const live = effectiveDelegation(id, now);
    return live.ok && live.delegation.scopes.includes('bench:read');
  });
}

/** 启动自检：凭委托能调的只能是读作用域里的动作；不是席位主体的会话什么都拿不到 */
export function delegatedBenchSelfCheck(): { ok: boolean; reason: string | null } {
  const reads: readonly string[] = DELEGABLE_SCOPES['bench:read'];
  if ([...DELEGATED_TOOLS.values()].some((action) => !reads.includes(action))) return { ok: false, reason: 'delegated-bench-beyond-read' };
  if (delegatedAccess(-1, 'view_get', 'wm-self-probe') !== null) return { ok: false, reason: 'delegated-bench-open-to-anyone' };
  return { ok: true, reason: null };
}
