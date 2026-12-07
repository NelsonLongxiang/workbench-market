/**
 * #941（docs/task-goal-verify-design.md §7.2–§7.3）：任务目标语义验收绑定的领域服务。
 *
 * 读目标材料、判据候选/确认修订与有界 run 引用；写候选和确认。候选的来源由 work-item-spec-check 在后台核。
 * 不产生事项 verify/return 事实；响应不含任意报告正文、密钥或本机路径。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import { defineConfig, str } from '../config.ts';
import type { WorkItemRow } from './work-item.ts';
import { type WorkItemVerifyUnjudged,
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

const Config = defineConfig((env) => {
  const confirmers = str(env.WM_WORK_ITEM_VERIFY_CONFIRMERS).split(',').map((s) => s.trim()).filter(Boolean);
  if (confirmers.some((p) => !/^user:[^\s,]{1,128}$/.test(p))) throw new Error('WM_WORK_ITEM_VERIFY_CONFIRMERS 要是逗号分隔的主体标识（user:…）');
  return { confirmers };
});

/** 验收专用工作区在市场侧的名字：只是个标识，不是路径 */
export const VERIFY_NAMESPACE = 'work-item-verify';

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
  check_reason?: string;
  unjudged_json?: string;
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

/** 只认本服务自己写下的形状；读不懂按没记到算 */
function readUnjudged(json: string | undefined): WorkItemVerifyUnjudged | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as WorkItemVerifyUnjudged;
    return Number.isInteger(v?.total) && Array.isArray(v.items) ? v : null;
  } catch {
    return null;
  }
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
    check_reason: row.check_reason ? row.check_reason : null,
    unjudged: readUnjudged(row.unjudged_json),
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

/**
 * 候选上没有确认记录，或有一条（2c-1 时代落下的）：没撤销、对得上这条候选（摘要、非作者）、原确认人现在仍作数，再确认才补得上采用。
 * 读面 confirmable() 和写入口 confirmSpec 共用这一处，两头同一判定。
 */
function adoptableConfirmation(row: SpecBindingRow, c: SpecConfirmationRow | undefined, confirmerCurrent: (principal: string) => boolean): boolean {
  if (!c) return true;
  return isConfirmationValidForBinding(toBindingView(row, c), toConfirmationView(c)) && confirmerCurrent(c.confirmed_by);
}

/** 回读一条已落账的确认（§7.2：确认独立落账，按 binding_id + revision 唯一）。 */
function readConfirmation(bindingId: string, revision: number): SpecConfirmationRow | undefined {
  return db.prepare(
    'SELECT * FROM work_item_verify_spec_confirmations WHERE binding_id = ? AND revision = ?'
  ).get(bindingId, revision) as SpecConfirmationRow | undefined;
}

/** `POST .../verify/spec` 的入参。材料号、命名空间、判据摘要、作者归属都不收：服务端自己取 */
export interface BindSpecInput {
  specId: string;
  specVersion: number;
  goalPayloadSha256: string;
  /** 按会话认出来的挂者 */
  submittedBy: string;
  idempotencyKey?: string;
}

export type BindSpecResult =
  | { ok: true; binding: WorkItemVerifyBindingView }
  | { ok: false; code: 'goal_not_frozen' | 'goal_digest_mismatch' | 'idempotency_conflict' | 'revision_conflict' };

/** `POST .../verify/spec/:bindingId/confirm` 的入参：只确认已回读的同一候选 */
export interface ConfirmSpecInput {
  bindingId: string;
  revision: number;
  goalPayloadSha256: string;
  specDigest: string;
  /** 按会话认出来的确认人 */
  confirmedBy: string;
  authBasis: 'owner' | 'listed';
  /** 这个主体现在还算确认人吗（启用、在名单或持属主授予）：重复确认已采用的候选时，用它核原确认人 */
  confirmerCurrent: (principal: string) => boolean;
}

export type ConfirmSpecResult =
  | { ok: true; binding: WorkItemVerifyBindingView; confirmation?: WorkItemVerifyConfirmationView }
  | {
      ok: false;
      code:
        | 'binding_not_found'
        | 'self_confirm_denied'
        | 'binding_not_verified'
        | 'binding_not_pending'
        | 'binding_superseded'
        | 'goal_digest_mismatch'
        | 'spec_digest_mismatch'
        | 'confirmation_revoked'
        | 'confirmation_not_current';
    };

export class WorkItemVerifyService extends Service {
  static Config = Config;
  private readonly listed: readonly string[];

  constructor(ctx: any, options: ReturnType<typeof Config.read>) {
    super(ctx, 'workItemVerify');
    this.listed = options.confirmers;
  }

  /** 确认人名单；空表示缺省（持全局属主授予的人） */
  confirmers(): readonly string[] { return this.listed; }

  /** 已经冻结进验收专用工作区的目标；没有返回 null */
  frozenGoal(itemId: string): { payload_sha256: string; material_id: string } | null {
    const row = db.prepare(
      "SELECT payload_sha256, material_id FROM work_item_verify_submissions WHERE item_id = ? AND workspace = 'verify' AND material_id IS NOT NULL"
    ).get(itemId) as { payload_sha256: string; material_id: string } | undefined;
    return row ?? null;
  }

  /** 这个人现在能不能确认最新候选（不含「他在不在确认人里」，那一条由调用方判） */
  confirmable(itemId: string, principal: string, confirmerCurrent: (principal: string) => boolean = () => false): boolean {
    const row = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE item_id = ? ORDER BY revision DESC LIMIT 1')
      .get(itemId) as SpecBindingRow | undefined;
    return !!row && row.status === 'pending_confirm' && row.provenance_verified === 1 && row.submitted_by !== principal && adoptableConfirmation(row, readConfirmation(row.id, row.revision), confirmerCurrent);
  }

  /** 只读查询单件事项的目标验收绑定视图；不触发 CLI，不写任何表。actions 由调用方按看的人给。 */
  read(
    item: Pick<WorkItemRow, 'id' | 'priority'>,
    can: { submit_spec: boolean; confirm_spec: boolean } = { submit_spec: false, confirm_spec: false },
    // 记下的确认人现在还算确认人吗；缺省不算（认不出就不采用）。名单撤销、人停用后，已有确认保留在库里，但不再被采用
    confirmerCurrent: (principal: string) => boolean = () => false,
  ): WorkItemVerifyView {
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
             submitted_by, author_principal, author_team, created_at, updated_at, check_reason, unjudged_json
      FROM work_item_verify_spec_bindings
      WHERE item_id = ?
      ORDER BY revision DESC
      LIMIT 1
    `).get(item.id) as SpecBindingRow | undefined;

    const activeRow = db.prepare(`
      SELECT id, item_id, revision, status, provenance_verified, goal_payload_sha256, goal_text_sha256,
             material_id, namespace_ref, spec_id, spec_version, spec_digest, trace_digest,
             submitted_by, author_principal, author_team, created_at, updated_at, check_reason, unjudged_json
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
      && !!rawActiveBinding.confirmation && confirmerCurrent(rawActiveBinding.confirmation.confirmed_by)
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

    // 有 active 行但确认人已不作数：停止采用（unverified），要重新挂、重新确认；确认记录和历史保留
    // 确认人不作数之后重挂了新修订：新修订在核对或待确认时，如实显示它的状态（checking_spec / pending_confirm），不再停在 unverified
    const retrying = !activeBinding && (latestBinding?.status === 'checking' || latestBinding?.status === 'pending_confirm');
    const machineState = rawActiveBinding && !activeBinding && !retrying
      ? 'unverified'
      : deriveVerifyMachineState({ goalStatus, activeBinding: retrying ? null : rawActiveBinding, latestBinding });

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
        // 和写入口同一个判法（work-item-access 的 verifySpecSubmitter / verifySpecConfirmer）。run 仍不开放（分片 3）
        submit_spec: can.submit_spec,
        confirm_spec: can.confirm_spec,
        run_verify: false,
      },
    };
  }

  /**
   * 挂一份判据候选（设计 §七.3 `POST .../verify/spec`）。谁能挂由路由按会话判。
   *
   * 目标摘要要等于本事项冻结进验收工作区的那一份。新修订停在 `checking`，等后台核来源；
   * 材料号、命名空间、作者归属由服务端填，判据摘要由核对结果填。同幂等键同内容返回原记录；同键异内容冲突。
   */
  bindSpec(item: Pick<WorkItemRow, 'id' | 'target_team'>, input: BindSpecInput): BindSpecResult {
    const goal = this.frozenGoal(item.id);
    if (!goal) return { ok: false, code: 'goal_not_frozen' };
    if (input.goalPayloadSha256 !== goal.payload_sha256) return { ok: false, code: 'goal_digest_mismatch' };

    const idempotencyKey = input.idempotencyKey ?? '';
    if (idempotencyKey !== '') {
      const seen = db.prepare(
        'SELECT * FROM work_item_verify_spec_bindings WHERE item_id = ? AND idempotency_key = ? AND check_version = 1'
      ).get(item.id, idempotencyKey) as SpecBindingRow | undefined;
      if (seen) {
        const same = seen.goal_payload_sha256 === input.goalPayloadSha256
          && seen.spec_id === input.specId
          && seen.spec_version === input.specVersion
          && seen.submitted_by === input.submittedBy;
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
          id, item_id, revision, status, provenance_verified, goal_payload_sha256, material_id, namespace_ref,
          spec_id, spec_version, submitted_by, author_principal, author_team, idempotency_key, created_at, updated_at,
          check_version, check_next_at
        ) VALUES (?, ?, ?, 'checking', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        id, item.id, nextRow.next, input.goalPayloadSha256, goal.material_id, VERIFY_NAMESPACE,
        input.specId, input.specVersion, input.submittedBy, input.submittedBy, item.target_team, idempotencyKey, at, at, Date.now(),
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
   * 确认一份来源已核的候选（设计 §七.3 `POST .../verify/spec/:bindingId/confirm`），确认即采用（2c-2，统筹按 10:56 帖放行）。
   * 谁能确认由路由按会话判（认得出、启用、在确认人名单、看得到事项）。
   *
   * 拒：挂的人确认自己的、来源没核过、已经有更新的修订、目标或判据摘要对不上。通过后在同一个事务里：落确认记录、
   * 这件事项原有的 active 置 superseded、这份候选 pending_confirm → active（表上「每事项至多一条 active」「active 必须来源已核」兜底）。
   * 已采用的候选再确认：返回原记录，不二次改状态；原确认人现在已不作数则拒（confirmation_not_current），要重新挂、重新确认。
   * 不调用 run/archive，不产生事项 verify/return 事实，不改事项状态。
   */
  confirmSpec(item: Pick<WorkItemRow, 'id'>, input: ConfirmSpecInput): ConfirmSpecResult {
    const row = db.prepare(
      'SELECT * FROM work_item_verify_spec_bindings WHERE id = ? AND item_id = ? AND revision = ?'
    ).get(input.bindingId, item.id, input.revision) as SpecBindingRow | undefined;
    if (!row) return { ok: false, code: 'binding_not_found' };
    if (input.confirmedBy === row.submitted_by) return { ok: false, code: 'self_confirm_denied' };
    if (row.provenance_verified !== 1) return { ok: false, code: 'binding_not_verified' };
    const existing = readConfirmation(row.id, row.revision);
    const digestProblem = (): 'goal_digest_mismatch' | 'spec_digest_mismatch' | null => {
      if (input.goalPayloadSha256 !== row.goal_payload_sha256 || this.frozenGoal(item.id)?.payload_sha256 !== row.goal_payload_sha256) return 'goal_digest_mismatch';
      if (input.specDigest !== row.spec_digest) return 'spec_digest_mismatch';
      return null;
    };
    const done = (r: SpecBindingRow, c: SpecConfirmationRow | undefined): ConfirmSpecResult => {
      const view = toConfirmationView(c);
      const binding = toBindingView(r, c);
      return view ? { ok: true, binding, confirmation: view } : { ok: true, binding };
    };

    if (row.status === 'active' && existing) {
      const bad = digestProblem();
      if (bad) return { ok: false, code: bad };
      if (existing.revoked_at !== '') return { ok: false, code: 'confirmation_revoked' };
      if (!input.confirmerCurrent(existing.confirmed_by)) return { ok: false, code: 'confirmation_not_current' };
      return done(row, existing);
    }
    if (row.status !== 'pending_confirm') return { ok: false, code: 'binding_not_pending' };
    const newer = db.prepare('SELECT 1 AS x FROM work_item_verify_spec_bindings WHERE item_id = ? AND revision > ? LIMIT 1').get(item.id, row.revision);
    if (newer) return { ok: false, code: 'binding_superseded' };
    const bad = digestProblem();
    if (bad) return { ok: false, code: bad };
    if (existing && existing.revoked_at !== '') return { ok: false, code: 'confirmation_revoked' };
    // 2c-1 时代的旧确认补采用：旧确认要对得上这条候选（摘要、非作者），原确认人现在要仍作数（统筹 17:35Z 裁定第 4 条：名单撤销后，已有确认不再可采用）
    if (!adoptableConfirmation(row, existing, input.confirmerCurrent)) return { ok: false, code: 'confirmation_not_current' };

    const at = nowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      // 2c-1 时代落下的「已确认、仍待确认」记录：沿用原确认记录，只补上采用这一步
      if (!existing) {
        db.prepare(`
          INSERT INTO work_item_verify_spec_confirmations (
            binding_id, item_id, revision, goal_payload_sha256, spec_digest,
            confirmed_by, author_principal, auth_basis, confirmed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          row.id, item.id, row.revision, row.goal_payload_sha256, row.spec_digest,
          input.confirmedBy, row.author_principal, input.authBasis, at,
        );
      }
      db.prepare("UPDATE work_item_verify_spec_bindings SET status = 'superseded', updated_at = ? WHERE item_id = ? AND status = 'active' AND id <> ?")
        .run(at, item.id, row.id);
      const adopted = db.prepare("UPDATE work_item_verify_spec_bindings SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending_confirm' AND provenance_verified = 1")
        .run(at, row.id);
      if (adopted.changes !== 1) throw new Error('adopt_conflict');
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ }
      if (String(error).includes('adopt_conflict') || String(error).includes('UNIQUE')) return { ok: false, code: 'binding_not_pending' };
      throw error;
    }

    const now = db.prepare('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?').get(row.id) as SpecBindingRow;
    return done(now, readConfirmation(row.id, row.revision));
  }
}
