/**
 * #941 第 2a 步（docs/task-goal-verify-design.md §7.2–§7.3）：
 * 任务目标语义验收绑定的只读领域服务。
 *
 * 本片只读不写、不调用 ygl verify CLI、不产生事项 verify/return 事实；
 * 仅提供目标材料、判据候选/确认修订与有界 run 引用的统一只读视图，
 * 响应不含任意报告正文、密钥或本机路径。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import type { WorkItemRow } from './work-item.ts';
import {
  MAX_VERIFY_RUN_REFS,
  deriveGoalStatus,
  deriveVerifyMachineState,
  isConfirmationValidForBinding,
  type VerifyAdoptionStatus,
  type VerifyRunOverall,
  type VerifySpecStatus,
  type WorkItemVerifyBindingView,
  type WorkItemVerifyConfirmationView,
  type WorkItemVerifyGoalView,
  type WorkItemVerifyRunRefView,
  type WorkItemVerifyView,
} from './work-item-verify-model.ts';

export * from './work-item-verify-model.ts';

type SubmissionRow = {
  item_id: string;
  payload_sha256: string;
  material_id: string | null;
  attempts: number;
  next_at: number | null;
};

type SpecBindingRow = {
  id: string;
  item_id: string;
  revision: number;
  status: VerifySpecStatus;
  provenance_verified: number;
  goal_payload_sha256: string;
  goal_text_sha256: string;
  material_id: string;
  namespace_ref: string;
  spec_id: string;
  spec_version: number;
  spec_digest: string;
  trace_digest: string;
  submitted_by: string;
  author_principal: string;
  author_team: string;
  created_at: string;
  updated_at: string;
};

type SpecConfirmationRow = {
  binding_id: string;
  item_id: string;
  revision: number;
  goal_payload_sha256: string;
  spec_digest: string;
  confirmed_by: string;
  author_principal: string;
  auth_basis: string;
  confirmed_at: string;
  revoked_at: string;
  revoked_reason: string;
};

type RunRefRow = {
  id: string;
  binding_id: string;
  binding_revision: number;
  manifest_revision: number;
  manifest_digest: string;
  run_id: string;
  overall: VerifyRunOverall;
  failed_count: number;
  archive_sha256: string;
  archive_verified: number;
  policy_priority: string;
  adoption_status: VerifyAdoptionStatus;
  created_at: string;
};

function toConfirmationView(row: SpecConfirmationRow | undefined): WorkItemVerifyConfirmationView | null {
  if (!row) return null;
  const revoked = row.revoked_at !== '';
  return {
    binding_id: row.binding_id,
    revision: row.revision,
    goal_payload_sha256: row.goal_payload_sha256,
    spec_digest: row.spec_digest,
    confirmed_by: row.confirmed_by,
    author_principal: row.author_principal,
    auth_basis: row.auth_basis,
    confirmed_at: row.confirmed_at,
    revoked,
    revoked_at: revoked ? row.revoked_at : null,
    revoked_reason: revoked && row.revoked_reason !== '' ? row.revoked_reason : null,
  };
}

function toBindingView(row: SpecBindingRow, confirmation: SpecConfirmationRow | undefined): WorkItemVerifyBindingView {
  return {
    id: row.id,
    revision: row.revision,
    status: row.status,
    provenance_verified: row.provenance_verified === 1,
    goal_payload_sha256: row.goal_payload_sha256,
    goal_text_sha256: row.goal_text_sha256,
    material_id: row.material_id !== '' ? row.material_id : null,
    namespace_ref: row.namespace_ref !== '' ? row.namespace_ref : null,
    spec_id: row.spec_id,
    spec_version: row.spec_version,
    spec_digest: row.spec_digest,
    trace_digest: row.trace_digest,
    submitted_by: row.submitted_by,
    author_principal: row.author_principal !== '' ? row.author_principal : null,
    author_team: row.author_team !== '' ? row.author_team : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    confirmation: toConfirmationView(confirmation),
  };
}

function toRunRefView(row: RunRefRow): WorkItemVerifyRunRefView {
  return {
    id: row.id,
    binding_id: row.binding_id,
    binding_revision: row.binding_revision,
    manifest_revision: row.manifest_revision,
    manifest_digest: row.manifest_digest,
    run_id: row.run_id,
    overall: row.overall,
    failed_count: row.failed_count,
    archive_sha256: row.archive_sha256 !== '' ? row.archive_sha256 : null,
    archive_verified: row.archive_verified === 1,
    policy_priority: row.policy_priority !== '' ? row.policy_priority : null,
    adoption_status: row.adoption_status,
    created_at: row.created_at,
  };
}

const nowIso = (): string => new Date().toISOString();

/** 回读一条已落账的确认（§7.2：确认独立落账，按 binding_id + revision 唯一）。 */
function readConfirmation(bindingId: string, revision: number): SpecConfirmationRow | undefined {
  return db.prepare(
    'SELECT * FROM work_item_verify_spec_confirmations WHERE binding_id = ? AND revision = ?'
  ).get(bindingId, revision) as SpecConfirmationRow | undefined;
}

/** `POST .../verify/spec` 的最小入参：只收身份与摘要，不收报告正文、不代跑 prepare。 */
export interface BindSpecInput {
  specId: string;
  specVersion: number;
  goalPayloadSha256: string;
  goalTextSha256?: string;
  materialId?: string;
  namespaceRef?: string;
  specDigest?: string;
  submittedBy: string;
  authorPrincipal?: string;
  authorTeam?: string;
  idempotencyKey?: string;
}

export type BindSpecResult =
  | { ok: true; binding: WorkItemVerifyBindingView }
  | { ok: false; code: 'idempotency_conflict' | 'revision_conflict' };

/** `POST .../verify/spec/:bindingId/confirm` 的最小入参：只确认已回读的同一候选。 */
export interface ConfirmSpecInput {
  bindingId: string;
  revision: number;
  goalPayloadSha256: string;
  specDigest?: string;
  confirmedBy: string;
  authBasis?: string;
}

export type ConfirmSpecResult =
  | { ok: true; binding: WorkItemVerifyBindingView; confirmation?: WorkItemVerifyConfirmationView }
  | {
      ok: false;
      code:
        | 'binding_not_found'
        | 'goal_digest_mismatch'
        | 'spec_digest_mismatch'
        | 'binding_not_pending'
        | 'self_confirm_denied'
        | 'confirmation_revoked';
    };

export class WorkItemVerifyService extends Service {
  constructor(ctx: any) {
    super(ctx, 'workItemVerify');
  }

  /** 只读查询单件事项的目标验收绑定视图；不触发 CLI，不写任何表。 */
  read(item: Pick<WorkItemRow, 'id' | 'priority'>): WorkItemVerifyView {
    const sub = db.prepare(
      'SELECT item_id, payload_sha256, material_id, attempts, next_at FROM work_item_verify_submissions WHERE item_id = ?'
    ).get(item.id) as SubmissionRow | undefined;

    const goalStatus = deriveGoalStatus(sub);
    const goal: WorkItemVerifyGoalView = {
      status: goalStatus,
      material_id: sub?.material_id ?? null,
      payload_sha256: sub?.payload_sha256 ?? null,
      priority: item.priority,
      attempts: sub?.attempts ?? 0,
    };

    const countRow = db.prepare(
      'SELECT COUNT(*) AS n FROM work_item_verify_spec_bindings WHERE item_id = ?'
    ).get(item.id) as { n: number };

    const latestRow = db.prepare(`
      SELECT id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256,
             material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest,
             submitted_by, author_principal, author_team, created_at, updated_at
      FROM work_item_verify_spec_bindings
      WHERE item_id = ?
      ORDER BY revision DESC
      LIMIT 1
    `).get(item.id) as SpecBindingRow | undefined;

    const activeRow = db.prepare(`
      SELECT id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256,
             material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest,
             submitted_by, author_principal, author_team, created_at, updated_at
      FROM work_item_verify_spec_bindings
      WHERE item_id = ? AND status = 'active'
      ORDER BY revision DESC
      LIMIT 1
    `).get(item.id) as SpecBindingRow | undefined;

    const readConfirm = (row: SpecBindingRow | undefined): SpecConfirmationRow | undefined => {
      if (!row) return undefined;
      return db.prepare(`
        SELECT binding_id, item_id, revision, goal_payload_sha256, spec_digest,
               confirmed_by, author_principal, auth_basis, confirmed_at, revoked_at, revoked_reason
        FROM work_item_verify_spec_confirmations
        WHERE binding_id = ? AND revision = ?
        LIMIT 1
      `).get(row.id, row.revision) as SpecConfirmationRow | undefined;
    };

    const latestBinding = latestRow ? toBindingView(latestRow, readConfirm(latestRow)) : null;
    const rawActiveBinding = activeRow
      ? (latestRow && activeRow.id === latestRow.id ? latestBinding : toBindingView(activeRow, readConfirm(activeRow)))
      : null;
    const activeBinding = rawActiveBinding && isConfirmationValidForBinding(rawActiveBinding, rawActiveBinding.confirmation)
      ? rawActiveBinding
      : null;

    const runRows = db.prepare(`
      SELECT id, binding_id, binding_revision, manifest_revision, manifest_digest, run_id,
             overall, failed_count, archive_sha256, archive_verified, policy_priority, adoption_status, created_at
      FROM work_item_verify_run_refs
      WHERE item_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(item.id, MAX_VERIFY_RUN_REFS) as RunRefRow[];

    const machineState = deriveVerifyMachineState({
      goalStatus,
      activeBinding: rawActiveBinding,
      latestBinding,
    });

    return {
      item_id: item.id,
      execution_enabled: false,
      machine_state: machineState,
      goal,
      active_binding: activeBinding,
      latest_binding: latestBinding,
      binding_count: countRow.n,
      runs: runRows.map(toRunRefView),
      actions: {
        // #941 分片 2b（设计 §七.6「候选/确认/读权」）：spec 绑定与确认两个写入口在本片接通。
        // run 仍不开放——那是分片 3 的边界，这里只把能力如实报出去，不提前兑现。
        submit_spec: true,
        confirm_spec: true,
        run_verify: false,
      },
    };
  }

  /**
   * 挂一份判据候选（设计 §七.3 `POST .../verify/spec`）。
   *
   * 只收 spec_id / spec_version / 预期目标摘要 / 幂等键，不代跑 prepare、不读报告正文。新修订一律停在
   * `pending_confirm`：`active` 另有 provenance 触发器把关，本片不提供把候选直接置 active 的路径。
   * 同幂等键同内容返回原记录；同键异内容冲突。
   */
  bindSpec(item: Pick<WorkItemRow, 'id'>, input: BindSpecInput): BindSpecResult {
    const idempotencyKey = input.idempotencyKey ?? '';
    const goalPayloadSha256 = input.goalPayloadSha256;

    if (idempotencyKey !== '') {
      const seen = db.prepare(
        'SELECT * FROM work_item_verify_spec_bindings WHERE item_id = ? AND idempotency_key = ?'
      ).get(item.id, idempotencyKey) as SpecBindingRow | undefined;
      if (seen) {
        const same = seen.goal_payload_sha256 === goalPayloadSha256
          && seen.spec_id === input.specId
          && seen.spec_version === input.specVersion;
        if (!same) return { ok: false, code: 'idempotency_conflict' };
        return { ok: true, binding: toBindingView(seen, readConfirmation(seen.id, seen.revision)) };
      }
    }

    const nextRow = db.prepare(
      'SELECT COALESCE(MAX(revision), 0) + 1 AS next FROM work_item_verify_spec_bindings WHERE item_id = ?'
    ).get(item.id) as { next: number };

    const id = 'wivb_' + randomBytes(9).toString('hex');
    const at = nowIso();
    try {
      db.prepare(`
        INSERT INTO work_item_verify_spec_bindings (
          id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256,
          material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest,
          submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at
        ) VALUES (?, ?, ?, 'pending_confirm', 0, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)
      `).run(
        id, item.id, nextRow.next, goalPayloadSha256, input.goalTextSha256 ?? '',
        input.materialId ?? '', input.namespaceRef ?? '',
        input.specId, input.specVersion, input.specDigest ?? '',
        input.submittedBy, input.authorPrincipal ?? '', input.authorTeam ?? '',
        idempotencyKey, at, at,
      );
    } catch (error) {
      // 并发下同事项的修订号由 UNIQUE(item_id, revision) 兜底：撞号即让调用方重试，不静默改写。
      if (String(error).includes('UNIQUE')) return { ok: false, code: 'revision_conflict' };
      throw error;
    }

    const row = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?').get(id) as SpecBindingRow;
    return { ok: true, binding: toBindingView(row, undefined) };
  }

  /**
   * 确认一份已回读的候选（设计 §七.3 `POST .../verify/spec/:bindingId/confirm`）。
   *
   * 确认的对象必须**已经落账且读得回**：这里按 binding_id + revision 回读一次再写，避免"确认了一个没存下来的候选"。
   * 摘要不符、候选不存在、状态不允许、自审（确认人 == 挂者）一律拒绝；重复确认同键同内容返回原记录。
   */
  confirmSpec(item: Pick<WorkItemRow, 'id'>, input: ConfirmSpecInput): ConfirmSpecResult {
    const row = db.prepare(
      'SELECT * FROM work_item_verify_spec_bindings WHERE id = ? AND item_id = ? AND revision = ?'
    ).get(input.bindingId, item.id, input.revision) as SpecBindingRow | undefined;
    if (!row) return { ok: false, code: 'binding_not_found' };
    if (input.goalPayloadSha256 !== row.goal_payload_sha256) return { ok: false, code: 'goal_digest_mismatch' };
    const expected = input.specDigest ?? '';
    if (expected !== '' && expected !== row.spec_digest) return { ok: false, code: 'spec_digest_mismatch' };
    if (row.status !== 'pending_confirm') return { ok: false, code: 'binding_not_pending' };
    // 自审拒绝：设计 §七.3 要求"非作者确认"，这一条在写入前判，不留待事后审计。
    if (input.confirmedBy !== '' && input.confirmedBy === row.submitted_by) return { ok: false, code: 'self_confirm_denied' };

    const existing = db.prepare(
      'SELECT * FROM work_item_verify_spec_confirmations WHERE binding_id = ? AND revision = ?'
    ).get(row.id, row.revision) as SpecConfirmationRow | undefined;

    if (existing) {
      // 读面视图用 null 表示「没有确认」；ConfirmSpecResult 的可选字段是「有这个键才有值」，
      // 所以没有确认时整个键都不写，而不是写 undefined。
      if (existing.revoked_at === '') {
        // 重复确认：应答形状与首次确认保持一致，同样带 binding（判词非阻断项②）。
        const view = toConfirmationView(existing);
        const binding = toBindingView(row, existing);
        return view ? { ok: true, binding, confirmation: view } : { ok: true, binding };
      }
      return { ok: false, code: 'confirmation_revoked' };
    }

    const at = nowIso();
    // 确认落账与候选状态更新放进同一事务：UPDATE 若被触发器挡下，不会留下一条「确认了、候选却没动」的记录。
    db.exec('BEGIN');
    try {
      db.prepare(`
        INSERT INTO work_item_verify_spec_confirmations (
          binding_id, item_id, revision, goal_payload_sha256, spec_digest,
          confirmed_by, author_principal, auth_basis, confirmed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.id, item.id, row.revision, row.goal_payload_sha256, row.spec_digest,
        input.confirmedBy, row.author_principal, input.authBasis ?? '', at,
      );

      // #941 分片 2b 不做来源核验，所以这一位**不由调用方声明**：确认落账后候选一律停在
      // pending_confirm。库里 active 必须 provenance_verified=1，而这一位要等真正能核来源的那一片
      // 由服务端自己算出——本片不存在任何把它置 1 的路径。
      db.prepare(
        'UPDATE work_item_verify_spec_bindings SET status = ?, provenance_verified = ?, updated_at = ? WHERE id = ?'
      ).run('pending_confirm', 0, at, row.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    const fresh = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?').get(row.id) as SpecBindingRow;
    const confirmation = readConfirmation(row.id, row.revision);
    const view = toConfirmationView(confirmation);
    return view
      ? { ok: true, binding: toBindingView(fresh, confirmation), confirmation: view }
      : { ok: true, binding: toBindingView(fresh, confirmation) };
  }
}
