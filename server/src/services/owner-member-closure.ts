/**
 * #1093：属主多余迁移 `member` 授予的可逆收口逻辑与清单（不删行，只追加撤销/恢复事件）。
 *
 * 范围（保守最小集合）：
 *   · 目标授予：`role = 'member'`、`scope = '*'`、`source = 'migration'`、`status = 'active'` 且尚未过期；
 *   · 覆盖条件：同一启用中的人员主体同时持有生效中的 `role = 'owner'`、`scope = '*'` 授予，且属主授予期限
 *     完全覆盖该 member 授予（属主长期，或属主到期时间 >= member 到期时间）。
 *
 * 纪律：
 *   · 本模块不导入应用默认运行库，所有入口均须显式注入 `DatabaseSync` 连接（避免离线 CLI 在参数校验前触碰运行库）；
 *   · 干跑（plan / dryRun: true）严格只读，零写入；
 *   · 收口（apply）仅允许属主身份调用，必须提供批次号与非空理由，并在取得写锁（BEGIN IMMEDIATE）后重新核对全部收口前提，
 *     每条记录 `grant_events`（不删库行）；
 *   · 回退（rollback）按精确字面批次号（大小写敏感、不按 LIKE 通配符解释 `_`）从 `grant_events` 查回被收口的授予，
 *     以只增方式重新签发等价的生效 `member` 授予并记录 `draft/submit/approve` 事件（幂等，不篡改或删除历史事件）。
 */
import type { DatabaseSync } from 'node:sqlite';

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

/** 精确字面标签前缀匹配（区分大小写，且标签后须紧跟结尾或空格，防止任何通配或前缀串批）。 */
export function hasExactReasonTag(reason: string, tag: string): boolean {
  return reason === tag || reason.startsWith(`${tag} `);
}

function requireDatabase(database: DatabaseSync | undefined): DatabaseSync {
  if (!database) {
    throw new Error('owner-member-closure: 必须显式传入 DatabaseSync 连接（禁止隐式打开默认运行库）');
  }
  return database;
}

/** 只读扫描并生成属主多余迁移 `member` 授予收口清单（零写入）。 */
export function planOwnerRedundantMemberClosure(
  database: DatabaseSync,
  now = Date.now(),
): OwnerMemberClosureManifest {
  const db = requireDatabase(database);
  const owners = db.prepare(`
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

  const members = db.prepare(`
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
      note: '收口仅将目标迁移 member 授予标为 revoked 并在 grant_events 追加批次留痕，不删除任何行；回退按同一 batch_id 精确匹配 grant_events 查回受影响主体并只增补回生效 member 授予（幂等）。',
      command_template: 'node scripts/owner-member-closure.mjs --db <copy.db> --rollback --batch <batch_id> --reason "<原因>"',
    },
  };
}

/** 在写事务内逐条复核全部收口前提：主体仍启用、目标迁移 member 仍生效未过期、且仍存在有效期完全覆盖它的生效 owner 授予。 */
function verifyClosurePreconditionsInLock(
  database: DatabaseSync,
  grantId: number,
  now: number,
): boolean {
  const row = database.prepare(`
    SELECT g.id, g.principal_id, g.expires_at
    FROM grants g
    JOIN principals p ON p.id = g.principal_id
    WHERE g.id = ?
      AND g.role = 'member'
      AND g.scope = '*'
      AND g.source = 'migration'
      AND g.status = 'active'
      AND (g.expires_at IS NULL OR g.expires_at > ?)
      AND p.kind = 'person'
      AND p.status = 'active'
    LIMIT 1
  `).get(grantId, now) as { id: number; principal_id: string; expires_at: number | null } | undefined;
  if (!row) return false;
  const memberExp = row.expires_at === null ? null : Number(row.expires_at);
  const covering = database.prepare(`
    SELECT g.id
    FROM grants g
    JOIN principals p ON p.id = g.principal_id
    WHERE g.principal_id = ?
      AND g.role = 'owner'
      AND g.scope = '*'
      AND g.status = 'active'
      AND (g.expires_at IS NULL OR g.expires_at > ?)
      AND (? IS NULL AND g.expires_at IS NULL OR ? IS NOT NULL AND (g.expires_at IS NULL OR g.expires_at >= ?))
      AND p.kind = 'person'
      AND p.status = 'active'
    LIMIT 1
  `).get(String(row.principal_id), now, memberExp, memberExp, memberExp) as { id: number } | undefined;
  return Boolean(covering);
}

/** 执行属主多余迁移 `member` 授予收口（默认干跑；非干跑仅认属主、在写锁内重核全部前提并按批次只增撤销）。 */
export function closeOwnerRedundantMembers(options: {
  readonly database: DatabaseSync;
  readonly dryRun?: boolean;
  readonly batchId?: string;
  readonly reason?: string;
  readonly actor: ClosureActor;
  readonly now?: number;
  /** 可选：来自先前预览的候选授予 ID 集合；写锁内逐条重核，前提失效者记入 skipped 且绝不撤销。 */
  readonly candidateGrantIds?: readonly number[];
}): ClosureOutcome {
  const database = requireDatabase(options.database);
  const now = options.now ?? Date.now();
  if (options.dryRun !== false) {
    const manifest = planOwnerRedundantMemberClosure(database, now);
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
  let manifest: OwnerMemberClosureManifest;

  database.exec('BEGIN IMMEDIATE');
  try {
    // 取得写锁后再生成收口清单，确保覆盖 owner、主体状态与目标 member 授予均反映锁内最新事实
    manifest = planOwnerRedundantMemberClosure(database, now);
    const liveById = new Map<number, OwnerMemberClosureItem>(
      manifest.items.map((item) => [item.grant_id, item]),
    );
    const targetItems: OwnerMemberClosureItem[] = [];
    if (options.candidateGrantIds !== undefined) {
      const seen = new Set<number>();
      for (const rawId of options.candidateGrantIds) {
        const gid = Number(rawId);
        if (!Number.isInteger(gid) || seen.has(gid)) continue;
        seen.add(gid);
        const liveItem = liveById.get(gid);
        if (!liveItem) {
          skipped.push({ grant_id: gid, why: '写锁内重核不再满足收口前提（缺少有效覆盖属主或主体/授予状态已变更）' });
          continue;
        }
        targetItems.push(liveItem);
      }
    } else {
      targetItems.push(...manifest.items);
    }

    const revokeStmt = database.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ? AND status = 'active'");
    const eventStmt = database.prepare(
      "INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'revoke', 'active', 'revoked', ?, ?, ?, ?)",
    );
    for (const item of targetItems) {
      if (!verifyClosurePreconditionsInLock(database, item.grant_id, now)) {
        skipped.push({ grant_id: item.grant_id, why: '写锁内重核不再满足收口前提（缺少有效覆盖属主或主体/授予状态已变更）' });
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

/** 按精确批次号回退属主多余迁移 `member` 授予收口（只增补回等价生效授予，不删除/篡改历史事件，幂等）。 */
export function rollbackOwnerRedundantMembers(options: {
  readonly database: DatabaseSync;
  readonly batchId: string;
  readonly reason: string;
  readonly actor: ClosureActor;
  readonly now?: number;
}): RollbackOutcome {
  const database = requireDatabase(options.database);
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
  const exactBatchTag = OWNER_MEMBER_REASON_TAG(batchId);
  const tagLen = exactBatchTag.length;

  const restored: { original_grant_id: number; new_grant_id: number; principal_id: string }[] = [];
  const skipped: { original_grant_id: number; principal_id: string; why: string }[] = [];

  database.exec('BEGIN IMMEDIATE');
  try {
    // 精确字面批次匹配：用 SUBSTR + 等号（双库标准语法、区分大小写、不把 '_' 或 '%' 当通配符）
    const rawRevokedRows = database.prepare(`
      SELECT DISTINCT g.id AS grant_id, g.principal_id, g.expires_at, g.source, e.reason AS event_reason
      FROM grant_events e
      JOIN grants g ON g.id = e.grant_id
      WHERE e.event = 'revoke'
        AND e.to_status = 'revoked'
        AND SUBSTR(e.reason, 1, ?) = ?
        AND (LENGTH(e.reason) = ? OR SUBSTR(e.reason, ?, 1) = ' ')
        AND g.role = 'member'
        AND g.scope = '*'
      ORDER BY g.id ASC
    `).all(tagLen, exactBatchTag, tagLen, tagLen + 1) as {
      grant_id: number;
      principal_id: string;
      expires_at: number | null;
      source: string;
      event_reason: string;
    }[];

    const seenGrantIds = new Set<number>();
    const revokedRows = rawRevokedRows.filter((row) => {
      if (!hasExactReasonTag(String(row.event_reason ?? ''), exactBatchTag)) return false;
      const gid = Number(row.grant_id);
      if (seenGrantIds.has(gid)) return false;
      seenGrantIds.add(gid);
      return true;
    });

    if (revokedRows.length === 0) {
      database.exec('ROLLBACK');
      return { ok: false, code: 'batch_not_found', message: `未找到批次 ${batchId} 的收口撤销记录` };
    }

    const hasRollback = database.prepare(`
      SELECT id, reason
      FROM grants
      WHERE SUBSTR(reason, 1, ?) = ?
        AND (LENGTH(reason) = ? OR SUBSTR(reason, ?, 1) = ' ')
      LIMIT 1
    `);
    const hasActiveMember = database.prepare(
      "SELECT id FROM grants WHERE principal_id = ? AND role = 'member' AND scope = '*' AND status = 'active' AND (expires_at IS NULL OR expires_at > ?) LIMIT 1",
    );
    const insertGrant = database.prepare(
      "INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_by_principal, created_at, updated_at, source) VALUES (?, 'member', '*', ?, ?, 'draft', ?, ?, ?, ?, 'manual') RETURNING id",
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
      const rbTag = OWNER_MEMBER_ROLLBACK_TAG(batchId, origId);
      const rbLen = rbTag.length;
      const existingRb = hasRollback.get(rbLen, rbTag, rbLen, rbLen + 1) as { id: number; reason: string } | undefined;
      if (existingRb && hasExactReasonTag(String(existingRb.reason ?? ''), rbTag)) {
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
      const fullReason = clipText(`${rbTag} ${reasonText}`);
      const inserted = insertGrant.get(
        principalId, exp, fullReason,
        options.actor.by, options.actor.principal,
        now, now,
      ) as { id: number } | undefined;
      if (!inserted || !Number.isInteger(Number(inserted.id))) {
        throw new Error(`回退签发 member 授予失败（original_grant_id=${origId}）`);
      }
      const newId = Number(inserted.id);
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
