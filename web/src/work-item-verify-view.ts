/**
 * #941 第 2a 步（docs/task-goal-verify-design.md §7.2–§7.3）：
 * 事项页「目标验收」只读展示纯函数（零 React 依赖，便于 Node 单测）。
 *
 * 只消费 GET /api/work-items/:id/verify 返回的白名单结构化字段；
 * 不渲染报告正文，不暴露写入口（本片不接真实 verify 执行）。
 */

export type VerifyGoalStatus = 'frozen' | 'pending' | 'failed' | 'not_submitted';
export type VerifySpecStatus = 'checking' | 'unverified' | 'pending_confirm' | 'active' | 'superseded' | 'rejected';
export type VerifyMachineState = 'not_configured' | 'goal_pending' | 'goal_failed' | 'awaiting_spec' | 'checking_spec' | 'unverified' | 'pending_confirm' | 'active' | 'rejected';
export type VerifyRunOverall = 'PASS' | 'FAIL' | 'NEEDS-MATERIAL' | 'ERROR' | 'UNKNOWN';
export type VerifyAdoptionStatus = 'evidence_only' | 'adopted_verify' | 'adopted_return' | 'ignored_stale' | 'ignored_unverified';

export interface WorkItemVerifyConfirmation {
  binding_id: string;
  revision: number;
  confirmed_by: string;
  confirmed_at: string;
  revoked: boolean;
  revoked_reason: string | null;
}

export interface WorkItemVerifyBinding {
  id: string;
  revision: number;
  status: VerifySpecStatus;
  provenance_verified: boolean;
  material_id: string | null;
  spec_id: string;
  spec_version: number;
  spec_digest: string;
  submitted_by: string;
  author_principal: string | null;
  author_team: string | null;
  updated_at: string;
  confirmation: WorkItemVerifyConfirmation | null;
}

export interface WorkItemVerifyRunRef {
  id: string;
  binding_id: string;
  binding_revision: number;
  run_id: string;
  overall: VerifyRunOverall;
  failed_count: number;
  archive_verified: boolean;
  adoption_status: VerifyAdoptionStatus;
  created_at: string;
}

export interface WorkItemVerifySummary {
  item_id: string;
  execution_enabled: boolean;
  machine_state: VerifyMachineState;
  goal: {
    status: VerifyGoalStatus;
    material_id: string | null;
    priority: string;
    attempts: number;
  };
  active_binding: WorkItemVerifyBinding | null;
  latest_binding: WorkItemVerifyBinding | null;
  binding_count: number;
  runs: WorkItemVerifyRunRef[];
}

const GOAL_STATUSES = new Set<string>(['frozen', 'pending', 'failed', 'not_submitted']);
const SPEC_STATUSES = new Set<string>(['checking', 'unverified', 'pending_confirm', 'active', 'superseded', 'rejected']);
const MACHINE_STATES = new Set<string>(['not_configured', 'goal_pending', 'goal_failed', 'awaiting_spec', 'checking_spec', 'unverified', 'pending_confirm', 'active', 'rejected']);
const RUN_OVERALLS = new Set<string>(['PASS', 'FAIL', 'NEEDS-MATERIAL', 'ERROR', 'UNKNOWN']);
const ADOPTION_STATUSES = new Set<string>(['evidence_only', 'adopted_verify', 'adopted_return', 'ignored_stale', 'ignored_unverified']);

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const optStr = (v: unknown): string | null => {
  const s = str(v);
  return s ? s : null;
};

function parseConfirmation(raw: unknown): WorkItemVerifyConfirmation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const binding_id = str(o.binding_id);
  const confirmed_by = str(o.confirmed_by);
  const revision = typeof o.revision === 'number' && Number.isInteger(o.revision) && o.revision >= 1 ? o.revision : 0;
  if (!binding_id || !confirmed_by || !revision) return null;
  return {
    binding_id,
    revision,
    confirmed_by,
    confirmed_at: str(o.confirmed_at),
    revoked: o.revoked === true,
    revoked_reason: optStr(o.revoked_reason),
  };
}

function parseBinding(raw: unknown): WorkItemVerifyBinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = str(o.id);
  const spec_id = str(o.spec_id);
  const status = str(o.status);
  const revision = typeof o.revision === 'number' && Number.isInteger(o.revision) && o.revision >= 1 ? o.revision : 0;
  const spec_version = typeof o.spec_version === 'number' && Number.isInteger(o.spec_version) && o.spec_version >= 1 ? o.spec_version : 0;
  if (!id || !spec_id || !revision || !spec_version || !SPEC_STATUSES.has(status)) return null;
  return {
    id,
    revision,
    status: status as VerifySpecStatus,
    provenance_verified: o.provenance_verified === true,
    material_id: optStr(o.material_id),
    spec_id,
    spec_version,
    spec_digest: str(o.spec_digest),
    submitted_by: str(o.submitted_by),
    author_principal: optStr(o.author_principal),
    author_team: optStr(o.author_team),
    updated_at: str(o.updated_at),
    confirmation: parseConfirmation(o.confirmation),
  };
}

function parseRunRef(raw: unknown): WorkItemVerifyRunRef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = str(o.id);
  const binding_id = str(o.binding_id);
  const run_id = str(o.run_id);
  const overall = str(o.overall);
  const adoption_status = str(o.adoption_status) || 'evidence_only';
  const binding_revision = typeof o.binding_revision === 'number' && Number.isInteger(o.binding_revision) && o.binding_revision >= 1 ? o.binding_revision : 0;
  const failed_count = typeof o.failed_count === 'number' && Number.isInteger(o.failed_count) && o.failed_count >= 0 ? o.failed_count : 0;
  if (!id || !binding_id || !run_id || !binding_revision || !RUN_OVERALLS.has(overall)) return null;
  return {
    id,
    binding_id,
    binding_revision,
    run_id,
    overall: overall as VerifyRunOverall,
    failed_count,
    archive_verified: o.archive_verified === true,
    adoption_status: (ADOPTION_STATUSES.has(adoption_status) ? adoption_status : 'evidence_only') as VerifyAdoptionStatus,
    created_at: str(o.created_at),
  };
}

/** 严格解析 GET /api/work-items/:id/verify 响应；旧服务端或异常结构返回 null。 */
export function parseWorkItemVerifySummary(raw: unknown): WorkItemVerifySummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const item_id = str(o.item_id);
  const machine_state = str(o.machine_state);
  const goalRaw = o.goal && typeof o.goal === 'object' && !Array.isArray(o.goal) ? o.goal as Record<string, unknown> : null;
  const goalStatus = goalRaw ? str(goalRaw.status) : '';
  if (!item_id || !MACHINE_STATES.has(machine_state) || !goalRaw || !GOAL_STATUSES.has(goalStatus)) return null;
  const runsRaw = Array.isArray(o.runs) ? o.runs : [];
  const runs: WorkItemVerifyRunRef[] = [];
  for (const r of runsRaw) {
    const parsed = parseRunRef(r);
    if (parsed) runs.push(parsed);
  }
  const binding_count = typeof o.binding_count === 'number' && Number.isInteger(o.binding_count) && o.binding_count >= 0 ? o.binding_count : 0;
  const attempts = typeof goalRaw.attempts === 'number' && Number.isInteger(goalRaw.attempts) && goalRaw.attempts >= 0 ? goalRaw.attempts : 0;
  return {
    item_id,
    execution_enabled: o.execution_enabled === true,
    machine_state: machine_state as VerifyMachineState,
    goal: {
      status: goalStatus as VerifyGoalStatus,
      material_id: optStr(goalRaw.material_id),
      priority: str(goalRaw.priority) || 'P2',
      attempts,
    },
    active_binding: parseBinding(o.active_binding),
    latest_binding: parseBinding(o.latest_binding),
    binding_count,
    runs,
  };
}

/** 只有已有冻结/待交目标材料、判据绑定或验收引用时才在事项页画出卡片，避免存量空白事项多出噪音。 */
export function hasVerifySummaryContent(summary: WorkItemVerifySummary | null | undefined): boolean {
  if (!summary) return false;
  return summary.goal.status !== 'not_submitted' || summary.active_binding !== null || summary.latest_binding !== null || summary.runs.length > 0;
}

export function verifyMachineStateTag(state: VerifyMachineState): { label: string; color?: string } {
  switch (state) {
    case 'active': return { label: '判据已确认', color: 'success' };
    case 'pending_confirm': return { label: '待非作者确认', color: 'processing' };
    case 'checking_spec': return { label: '核验来源中', color: 'processing' };
    case 'unverified': return { label: '来源未核', color: 'warning' };
    case 'rejected': return { label: '判据已拒', color: 'error' };
    case 'awaiting_spec': return { label: '待挂判据' };
    case 'goal_pending': return { label: '目标冻结中', color: 'processing' };
    case 'goal_failed': return { label: '目标冻结未成', color: 'warning' };
    default: return { label: '未接入' };
  }
}

export function verifyGoalLabel(status: VerifyGoalStatus): string {
  switch (status) {
    case 'frozen': return '已冻结';
    case 'pending': return '后台冻结中';
    case 'failed': return '未完成（转人工）';
    default: return '未提交';
  }
}

export function verifyRunOverallTag(overall: VerifyRunOverall): { label: string; color?: string } {
  switch (overall) {
    case 'PASS': return { label: 'PASS', color: 'success' };
    case 'FAIL': return { label: 'FAIL', color: 'error' };
    case 'NEEDS-MATERIAL': return { label: '缺材料', color: 'warning' };
    case 'ERROR': return { label: '执行异常', color: 'warning' };
    default: return { label: '未明' };
  }
}

/** 短摘要展示：只保留前 12 位 hex，避免页面堆砌长哈希。 */
export function shortDigest(digest: string | null | undefined): string {
  const s = str(digest);
  return s.length > 12 ? `${s.slice(0, 12)}…` : s;
}
