/**
 * #941 第 2a 步（docs/task-goal-verify-design.md §7.2–§7.3）：
 * 任务目标语义验收绑定的只读领域服务。
 *
 * 本片只读不写、不调用 ygl verify CLI、不产生事项 verify/return 事实；
 * 仅提供目标材料、判据候选/确认修订与有界 run 引用的统一只读视图，
 * 响应不含任意报告正文、密钥或本机路径。
 */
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
        submit_spec: false,
        confirm_spec: false,
        run_verify: false,
      },
    };
  }
}
