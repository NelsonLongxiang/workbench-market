/**
 * #1093：属主多余迁移 `member` 授予的可逆收口逻辑与清单（不删行，只追加撤销/恢复事件）。
 *
 * 范围（保守最小集合）：
 *   · 目标授予：`role = 'member'`、`scope = '*'`、`source = 'migration'`、`status = 'active'` 且尚未过期；
 *   · 覆盖条件：同一启用中的人员主体同时持有生效中的 `role = 'owner'`、`scope = '*'` 授予，且属主授予期限
 *     完全覆盖该 member 授予（属主长期，或属主到期时间 >= member 到期时间）。
 *
 * 纪律：
 *   · 干跑（plan / dryRun: true）严格只读，零写入；
 *   · 收口（apply）仅允许属主身份调用，必须提供批次号与非空理由，每条记录 `grant_events`（不删库行）；
 *   · 回退（rollback）按批次号从 `grant_events` 查回被收口的授予，以只增方式重新签发等价的生效 `member` 授予
 *     并记录 `draft/submit/approve` 事件（幂等，不篡改或删除历史事件）。
 */
import type { DatabaseSync } from 'node:sqlite';
import { db as defaultDb } from '../db.ts';

export const OWNER_MEMBER_BATCH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/;
export const OWNER_MEMBER_REASON_TAG = (batchId: string) => `[#1093 batch:${batchId}]`;
export const OWNER_MEMBER_ROLLBACK_TAG = (batchId: string, originalGrantId: number) =>
  `[#1093 rollback:${batchId} from:#${originalGrantId}]`;

export interface OwnerMemberClosureItem {
  readonly grant_id: number;
  readonly principal_id: string;
  readonly display_name: string;
  readonly covering_owner_grant_id: number;
  readonly owner_expires_at: number | null;
  readonly role: 'member';
  readonly scope: '*';
  readonly source: 'migration';
  readonly reason: string;
  readonly created_by: string;
  readonly created_at: number;
  readonly expires_at: number | null;
}

export interface OwnerMemberClosureManifest {
  readonly kind: 'owner-redundant-member-closure';
  readonly issue: 1093;
  readonly generated_at: number;
  readonly count: number;
  readonly items: readonly OwnerMemberClosureItem[];
  readonly rollback_plan: {
    readonly reversible: true;
    readonly mode: 'append-only-reissue';
    readonly note: string;
    readonly command_template: string;
  };
}

export interface ClosureActor {
  readonly by: string;
  readonly principal: string | null;
  readonly owner: boolean;
}

export type ClosureOutcome =
  | {
    readonly ok: true;
    readonly dry_run: true;
    readonly batch_id: null;
    readonly manifest: OwnerMemberClosureManifest;
  }
  | {
    readonly ok: true;
    readonly dry_run: false;
    readonly batch_id: string;
    readonly closed: readonly OwnerMemberClosureItem[];
    readonly skipped: readonly { readonly grant_id: number; readonly why: string }[];
    readonly manifest: OwnerMemberClosureManifest;
  }
  | { readonly ok: false; readonly code: string; readonly message: string };

export type RollbackOutcome =
  | {
    readonly ok: true;
    readonly batch_id: string;
    readonly restored: readonly { readonly original_grant_id: number; readonly new_grant_id: number; readonly principal_id: string }[];
    readonly skipped: readonly { readonly original_grant_id: number; readonly principal_id: string; readonly why: string }[];
  }
  | { readonly ok: false; readonly code: string; readonly message: string };

type RawCandidate = {
  id: number;
  principal_id: string;
  display_name: string;
  reason: string;
  created_by: string;
  created_at: number;
  expires_at: number | null;
};

type RawOwnerGrant = {
  id: number;
  principal_id: string;
  expires_at: number | null;
};

const clipText = (raw: string, max = 500): string => raw.trim().slice(0, max);

/** 只读扫描并生成属主多余迁移 `member` 授予收口清单（零写入）。 */
export function planOwnerRedundantMemberClosure(
  database: DatabaseSync = defaultDb,
  now = Date.now(),
): OwnerMemberClosureManifest {
  const owners = database.prepare(`
    SELECT g.id, g.principal_id, g.expires_at
    FROM grants g
    JOIN principals p ON p.id = g.principal_id
    WHERE g.role = 'owner'
      AND g.scope = '*'
      AND g.status = 'active'
      AND (g.expires_at IS NULL OR g.expires_at > ?)
      AND p.kind = 'person'
      AND p.status = 'active'
    ORDER BY (g.expires_at IS NULL) DESC, g.expires_at DESC, g.id ASC
  `).all(now) as RawOwnerGrant[];

  const ownersByPrincipal = new Map<string, RawOwnerGrant[]>();
  for (const row of owners) {
    const list = ownersByPrincipal.get(row.principal_id) ?? [];
    list.push({ id: Number(row.id), principal_id: String(row.principal_id), expires_at: row.expires_at === null ? null : Number(row.expires_at) });
    ownersByPrincipal.set(row.principal_id, list);
  }

  const members = database.prepare(`
    SELECT g.id, g.principal_id, COALESCE(p.display_name, '') AS display_name, g.reason, g.created_by, g.created_at, g.expires_at
    FROM grants g
    JOIN principals p ON p.id = g.principal_id
    WHERE g.role = 'member'
      AND g.scope = '*'
      AND g.source = 'migration'
      AND g.status = 'active'
      AND (g.expires_at IS NULL OR g.expires_at > ?)
      AND p.kind = 'person'
      AND p.status = 'active'
    ORDER BY g.principal_id ASC, g.id ASC
  `).all(now) as RawCandidate[];

  const items: OwnerMemberClosureItem[] = [];
  for (const m of members) {
    const exp = m.expires_at === null ? null : Number(m.expires_at);
    const ownerList = ownersByPrincipal.get(String(m.principal_id));
    if (!ownerList?.length) continue;
    const covering = ownerList.find((o) => o.expires_at === null || (exp !== null && o.expires_at >= exp));
    if (!covering) continue;
    items.push({
      grant_id: Number(m.id),
      principal_id: String(m.principal_id),
      display_name: String(m.display_name || m.principal_id),
      covering_owner_grant_id: covering.id,
      owner_expires_at: covering.expires_at,
      role: 'member',
      scope: '*',
      source: 'migration',
      reason: String(m.reason ?? ''),
      created_by: String(m.created_by ?? ''),
      created_at: Number(m.created_at),
      expires_at: exp,
    });
  }

  return {
    kind: 'owner-redundant-member-closure',
    issue: 1093,
    generated_at: now,
    count: items.length,
    items,
    rollback_plan: {
      reversible: true,
      mode: 'append-only-reissue',
      note: '收口仅将目标迁移 member 授予标为 revoked 并在 grant_events 追加批次留痕，不删除任何行；回退按同一 batch_id 从 grant_events 查回受影响主体并只增补回生效 member 授予（幂等）。',
      command_template: 'node scripts/owner-member-closure.mjs --db <copy.db> --rollback --batch <batch_id> --reason "<原因>"',
    },
  };
}

/** 执行属主多余迁移 `member` 授予收口（默认干跑；非干跑仅认属主、按批次只增撤销）。 */
export function closeOwnerRedundantMembers(options: {
  readonly database?: DatabaseSync;
  readonly dryRun?: boolean;
  readonly batchId?: string;
  readonly reason?: string;
  readonly actor: ClosureActor;
  readonly now?: number;
}): ClosureOutcome {
  const database = options.database ?? defaultDb;
  const now = options.now ?? Date.now();
  const manifest = planOwnerRedundantMemberClosure(database, now);
  if (options.dryRun !== false) {
    return { ok: true, dry_run: true, batch_id: null, manifest };
  }
  if (!options.actor.owner) {
    return { ok: false, code: 'owner_required', message: '属主多余 member 授予收口只允许属主执行' };
  }
  const batchId = String(options.batchId ?? '').trim();
  if (!OWNER_MEMBER_BATCH_RE.test(batchId)) {
    return { ok: false, code: 'batch_invalid', message: 'batch_id 须为 2～64 位字母、数字、点、横线或下划线' };
  }
  const reasonText = String(options.reason ?? '').trim();
  if (!reasonText) {
    return { ok: false, code: 'reason_required', message: '执行收口必须填写非空理由' };
  }
  const taggedReason = clipText(`${OWNER_MEMBER_REASON_TAG(batchId)} ${reasonText}`);
  const closed: OwnerMemberClosureItem[] = [];
  const skipped: { grant_id: number; why: string }[] = [];

  database.exec('BEGIN IMMEDIATE');
  try {
    const readStatus = database.prepare('SELECT status FROM grants WHERE id = ?');
    const revokeStmt = database.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ? AND status = 'active'");
    const eventStmt = database.prepare(
      "INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'revoke', 'active', 'revoked', ?, ?, ?, ?)",
    );
    for (const item of manifest.items) {
      const cur = readStatus.get(item.grant_id) as { status: string } | undefined;
      if (!cur || cur.status !== 'active') {
        skipped.push({ grant_id: item.grant_id, why: `当前状态为 ${cur?.status ?? '不存在'}` });
        continue;
      }
      if (revokeStmt.run(now, item.grant_id).changes !== 1) {
        skipped.push({ grant_id: item.grant_id, why: '并发状态下授予已变更' });
        continue;
      }
      eventStmt.run(item.grant_id, options.actor.by, options.actor.principal, taggedReason, now);
      closed.push(item);
    }
    database.exec('COMMIT');
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }

  return { ok: true, dry_run: false, batch_id: batchId, closed, skipped, manifest };
}

/** 按批次号回退属主多余迁移 `member` 授予收口（只增补回等价生效授予，不删除/篡改历史事件，幂等）。 */
export function rollbackOwnerRedundantMembers(options: {
  readonly database?: DatabaseSync;
  readonly batchId: string;
  readonly reason: string;
  readonly actor: ClosureActor;
  readonly now?: number;
}): RollbackOutcome {
  const database = options.database ?? defaultDb;
  const now = options.now ?? Date.now();
  if (!options.actor.owner) {
    return { ok: false, code: 'owner_required', message: '批次收口回退只允许属主执行' };
  }
  const batchId = String(options.batchId ?? '').trim();
  if (!OWNER_MEMBER_BATCH_RE.test(batchId)) {
    return { ok: false, code: 'batch_invalid', message: 'batch_id 须为 2～64 位字母、数字、点、横线或下划线' };
  }
  const reasonText = String(options.reason ?? '').trim();
  if (!reasonText) {
    return { ok: false, code: 'reason_required', message: '回退必须填写非空理由' };
  }
  const prefix = `${OWNER_MEMBER_REASON_TAG(batchId)}%`;
  const revokedRows = database.prepare(`
    SELECT DISTINCT g.id AS grant_id, g.principal_id, g.expires_at, g.source
    FROM grant_events e
    JOIN grants g ON g.id = e.grant_id
    WHERE e.event = 'revoke'
      AND e.to_status = 'revoked'
      AND e.reason LIKE ?
      AND g.role = 'member'
      AND g.scope = '*'
    ORDER BY g.id ASC
  `).all(prefix) as { grant_id: number; principal_id: string; expires_at: number | null; source: string }[];

  if (revokedRows.length === 0) {
    return { ok: false, code: 'batch_not_found', message: `未找到批次 ${batchId} 的收口撤销记录` };
  }

  const restored: { original_grant_id: number; new_grant_id: number; principal_id: string }[] = [];
  const skipped: { original_grant_id: number; principal_id: string; why: string }[] = [];

  database.exec('BEGIN IMMEDIATE');
  try {
    const hasRollback = database.prepare('SELECT id FROM grants WHERE reason LIKE ? LIMIT 1');
    const hasActiveMember = database.prepare(
      "SELECT id FROM grants WHERE principal_id = ? AND role = 'member' AND scope = '*' AND status = 'active' AND (expires_at IS NULL OR expires_at > ?) LIMIT 1",
    );
    const insertGrant = database.prepare(
      "INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_by_principal, created_at, updated_at, source) VALUES (?, 'member', '*', ?, ?, 'draft', ?, ?, ?, ?, 'manual')",
    );
    const submitGrant = database.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ? AND status = 'draft'");
    const approveGrant = database.prepare("UPDATE grants SET status = 'active', approved_by = ?, approved_by_principal = ?, updated_at = ? WHERE id = ? AND status = 'pending'");
    const insertEvent = database.prepare(
      'INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );

    for (const row of revokedRows) {
      const origId = Number(row.grant_id);
      const principalId = String(row.principal_id);
      const exp = row.expires_at === null ? null : Number(row.expires_at);
      const tag = OWNER_MEMBER_ROLLBACK_TAG(batchId, origId);
      if (hasRollback.get(`${tag}%`)) {
        skipped.push({ original_grant_id: origId, principal_id: principalId, why: '该批次已回退过' });
        continue;
      }
      if (exp !== null && exp <= now) {
        skipped.push({ original_grant_id: origId, principal_id: principalId, why: '原授予已超过有效期' });
        continue;
      }
      if (hasActiveMember.get(principalId, now)) {
        skipped.push({ original_grant_id: origId, principal_id: principalId, why: '该主体当前已有生效中的 member 授予' });
        continue;
      }
      const fullReason = clipText(`${tag} ${reasonText}`);
      const newId = Number(insertGrant.run(
        principalId, exp, fullReason,
        options.actor.by, options.actor.principal,
        now, now,
      ).lastInsertRowid);
      insertEvent.run(newId, 'draft', null, 'draft', options.actor.by, options.actor.principal, fullReason, now);
      submitGrant.run(now, newId);
      insertEvent.run(newId, 'submit', 'draft', 'pending', options.actor.by, options.actor.principal, '', now);
      approveGrant.run(options.actor.by, options.actor.principal, now, newId);
      insertEvent.run(newId, 'approve', 'pending', 'active', options.actor.by, options.actor.principal, '', now);
      restored.push({ original_grant_id: origId, new_grant_id: newId, principal_id: principalId });
    }
    database.exec('COMMIT');
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }

  return { ok: true, batch_id: batchId, restored, skipped };
}
