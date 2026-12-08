/**
 * #941 第 2a 步（docs/task-goal-verify-design.md §7.2–§7.3）：
 * 目标验收绑定的纯类型定义与只读状态归约（无数据库/Cordis 副作用，可直接单测）。
 */

export const VERIFY_SPEC_STATUSES = ['checking', 'unverified', 'pending_confirm', 'active', 'superseded', 'rejected'] as const;
export type VerifySpecStatus = (typeof VERIFY_SPEC_STATUSES)[number];

export const VERIFY_RUN_OVERALLS = ['PASS', 'FAIL', 'NEEDS-MATERIAL', 'ERROR', 'UNKNOWN'] as const;
export type VerifyRunOverall = (typeof VERIFY_RUN_OVERALLS)[number];

export const VERIFY_ADOPTION_STATUSES = ['evidence_only', 'adopted_verify', 'adopted_return', 'ignored_stale', 'ignored_unverified'] as const;
export type VerifyAdoptionStatus = (typeof VERIFY_ADOPTION_STATUSES)[number];

export const VERIFY_GOAL_STATUSES = ['frozen', 'pending', 'failed', 'not_submitted'] as const;
export type VerifyGoalStatus = (typeof VERIFY_GOAL_STATUSES)[number];

export const VERIFY_MACHINE_STATES = ['not_configured', 'goal_pending', 'goal_failed', 'awaiting_spec', 'checking_spec', 'unverified', 'pending_confirm', 'active', 'rejected'] as const;
export type VerifyMachineState = (typeof VERIFY_MACHINE_STATES)[number];

export const MAX_VERIFY_RUN_REFS = 10;

export interface WorkItemVerifyGoalView {
  status: VerifyGoalStatus;
  material_id: string | null;
  payload_sha256: string | null;
  priority: string;
  attempts: number;
}

export interface WorkItemVerifyConfirmationView {
  binding_id: string;
  revision: number;
  goal_payload_sha256: string;
  spec_digest: string;
  confirmed_by: string;
  author_principal: string;
  auth_basis: string;
  confirmed_at: string;
  revoked: boolean;
  revoked_at: string | null;
  revoked_reason: string | null;
}

/** 构造里没进判据的一条：声明豁免的条款，或被剔掉的候选所引的条款 */
export interface WorkItemVerifyUnjudgedClause {
  clause: string;
  kind: 'exempt' | 'rejected';
  /** 被剔在哪一道：P1 对原文、P2 检查方式、P3 盲审；豁免或认不出是空串 */
  stage: 'P1' | 'P2' | 'P3' | '';
  /** 豁免时构造方写的理由 */
  note: string;
  /** 同一条款另有一条判据收进来了 */
  also_judged: boolean;
}

export interface WorkItemVerifyUnjudged {
  /** 总条数；items 只带前一部分时大于 items.length */
  total: number;
  items: WorkItemVerifyUnjudgedClause[];
}

export interface WorkItemVerifyBindingView {
  id: string;
  revision: number;
  status: VerifySpecStatus;
  provenance_verified: boolean;
  goal_payload_sha256: string;
  goal_text_sha256: string;
  material_id: string | null;
  namespace_ref: string | null;
  spec_id: string;
  spec_version: number;
  spec_digest: string;
  trace_digest: string;
  submitted_by: string;
  author_principal: string | null;
  author_team: string | null;
  created_at: string;
  updated_at: string;
  /** 来源核对没通过或还在重试的原因码；通过或还没核是 null */
  check_reason?: string | null;
  /** 构造里没进判据的条款；null = 核对时没记到（早于本字段，或 trace 没给清单），不能当作没有 */
  unjudged: WorkItemVerifyUnjudged | null;
  confirmation: WorkItemVerifyConfirmationView | null;
}

export interface WorkItemVerifyRunRefView {
  id: string;
  binding_id: string;
  binding_revision: number;
  manifest_revision: number;
  manifest_digest: string;
  run_id: string;
  overall: VerifyRunOverall;
  failed_count: number;
  archive_sha256: string | null;
  archive_verified: boolean;
  policy_priority: string | null;
  adoption_status: VerifyAdoptionStatus;
  created_at: string;
}

export interface WorkItemVerifyActionsView {
  submit_spec: boolean;
  confirm_spec: boolean;
  run_verify: boolean;
}

export interface WorkItemVerifyView {
  item_id: string;
  execution_enabled: false;
  machine_state: VerifyMachineState;
  goal: WorkItemVerifyGoalView;
  active_binding: WorkItemVerifyBindingView | null;
  latest_binding: WorkItemVerifyBindingView | null;
  binding_count: number;
  runs: WorkItemVerifyRunRefView[];
  actions: WorkItemVerifyActionsView;
}

/** 目标材料队列行状态归约：只读，不虚构 material_id。 */
export function deriveGoalStatus(sub: { material_id: string | null; next_at: number | null } | undefined): VerifyGoalStatus {
  if (!sub) return 'not_submitted';
  if (typeof sub.material_id === 'string' && sub.material_id !== '') return 'frozen';
  return sub.next_at === null ? 'failed' : 'pending';
}

/**
 * 核对采用确认是否精确绑定到当前判据修订且满足非作者要求（§7.2）：
 * - 来源真核（provenance_verified = true）且确认未撤销；
 * - binding_id、revision、goal_payload_sha256、spec_digest 四项严格匹配且非空；
 * - 确认主体非空，且与判据作者归属不同（禁止自审；作者归属未知时不可当作已满足非作者条件）。
 */
export function isConfirmationValidForBinding(
  binding: Pick<WorkItemVerifyBindingView, 'id' | 'revision' | 'provenance_verified' | 'goal_payload_sha256' | 'spec_digest' | 'author_principal'>,
  confirmation: WorkItemVerifyConfirmationView | null,
): boolean {
  if (!binding.provenance_verified || !confirmation || confirmation.revoked) return false;
  if (confirmation.binding_id !== binding.id || confirmation.revision !== binding.revision) return false;
  if (!binding.goal_payload_sha256 || confirmation.goal_payload_sha256 !== binding.goal_payload_sha256) return false;
  if (!binding.spec_digest || confirmation.spec_digest !== binding.spec_digest) return false;
  if (!confirmation.confirmed_by) return false;
  // §7.3：作者归属只认绑定行上经服务端核过的值；binding.author_principal 未知时不得借用确认行字段宣称满足非作者条件
  const author = binding.author_principal;
  if (!author || confirmation.confirmed_by === author) return false;
  return true;
}

/** 结合目标材料、有效确认判据与最新候选修订，推导出统一只读机器状态。 */
export function deriveVerifyMachineState(input: {
  goalStatus: VerifyGoalStatus;
  activeBinding: WorkItemVerifyBindingView | null;
  latestBinding: WorkItemVerifyBindingView | null;
}): VerifyMachineState {
  const { goalStatus, activeBinding, latestBinding } = input;
  if (activeBinding) {
    return isConfirmationValidForBinding(activeBinding, activeBinding.confirmation) ? 'active' : 'unverified';
  }
  if (latestBinding) {
    if (latestBinding.status === 'checking') return 'checking_spec';
    if (latestBinding.status === 'unverified') return 'unverified';
    if (latestBinding.status === 'pending_confirm') return latestBinding.provenance_verified ? 'pending_confirm' : 'unverified';
    if (latestBinding.status === 'rejected') return 'rejected';
    if (latestBinding.status === 'active') return 'unverified';
  }
  if (goalStatus === 'frozen') return 'awaiting_spec';
  if (goalStatus === 'pending') return 'goal_pending';
  if (goalStatus === 'failed') return 'goal_failed';
  return 'not_configured';
}
