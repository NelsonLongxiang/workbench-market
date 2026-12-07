/**
 * #266 D2a（内部纯层，零路由/零外部行为变更）：
 * 自产台业务读面逐台授权账本、`canRead` / `canIssue` 纯判定函数与只增审计账本。
 *
 * 对齐 `docs/archive/app-read-scope-266.md` §10 契约：
 * 1. 唯一授权四元组精确绑定 `(principal_id, app_instance(app_id, app_created_at, slug), action, validity)`；
 *    slug 仅表示请求目标，绝不构成授权依据；台删除或同名重建后旧实例授权对新实例恒返回 false。
 * 2. 严格主体验证：仅接受 `canonicalVerifiedPrincipal` 且 `kind === 'person'`、`status === 'active'` 的规范主体；
 *    拒绝通配符、非人主体、停用/未对接主体及自报字段。
 * 3. 显式红线（§10.2.2）：D1/D1b `attributionOnly: true` 归属记录绝不可作为 `canRead` 或 `canIssue` 授权依据；
 *    `canRead` 与 `canIssue` 决策严格分离，读权绝不自动推导发行权，发行派生凭据也不可超出主体持有的读动作集合。
 * 4. 单向状态机 `draft → pending → active → revoked | expired`（禁止原地删除或篡改四元组），业务放行与系统管理员隔离；
 *    撤回、到期、停用、实例纪元递增（`read_epoch`）均 0 宽限窗立即生效。
 * 5. 只增审计事件记录授权生命周期与运行期允许/拒绝/发行事件，绝不存储凭据原文或业务内容。
 */
import { randomUUID } from 'node:crypto';
import { canonicalVerifiedPrincipal, type AppDataReadAction } from './app-data-read-scope.ts';

export const APP_READ_ACTIONS = Object.freeze([
  'app-data.list',
  'app-data.files',
  'app-data.download',
] as const);

export const APP_ISSUE_ACTIONS = Object.freeze([
  'app-read-ticket.issue',
  'app-dl-ticket.issue',
] as const);

export type AppReadAction = (typeof APP_READ_ACTIONS)[number];
export type AppIssueAction = (typeof APP_ISSUE_ACTIONS)[number];
export type AppGrantAction = AppReadAction | AppIssueAction;

/** §10.1.1(4)：常规业务读授权硬上限 180 天，禁止无期限授权 */
export const APP_READ_GRANT_MAX_DAYS = 180;
const MS_PER_DAY = 86_400_000;

const READ_ACTION_SET: ReadonlySet<string> = new Set<AppDataReadAction>(APP_READ_ACTIONS);
const ISSUE_ACTION_SET: ReadonlySet<string> = new Set<string>(APP_ISSUE_ACTIONS);

export type AppReadGrantStatus = 'draft' | 'pending' | 'active' | 'revoked' | 'expired';
export type GrantApproverRole = 'owner' | 'business_approver' | 'system_admin' | 'member' | 'unknown';

export interface AppInstanceAnchor {
  readonly appId: number;
  readonly appCreatedAt: string;
  readonly slug: string;
  /** 可选实例运行态；若显式传入非活跃态（如 deleting / archived / disabled）则 fail-closed 拒绝 */
  readonly status?: string;
}

export interface VerifiedPrincipalSnapshot {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
}

export interface AppReadGrantRecord {
  readonly id: string;
  readonly principalId: string;
  readonly instance: Readonly<{
    readonly appId: number;
    readonly appCreatedAt: string;
    readonly slug: string;
  }>;
  readonly action: AppGrantAction;
  readonly status: AppReadGrantStatus;
  /** 审批生效时钉住的实例读纪元；未审批生效前为 null */
  readonly readEpoch: number | null;
  readonly reason: string;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly createdByPrincipal: string;
  readonly submittedAt: string | null;
  readonly approvedAt: string | null;
  readonly approvedByPrincipal: string | null;
  readonly revokedAt: string | null;
  readonly revokedByPrincipal: string | null;
  readonly revokeReason: string | null;
}

export type AppReadGrantAuditEventType =
  | 'grant.draft'
  | 'grant.submit'
  | 'grant.approve'
  | 'grant.revoke'
  | 'grant.expire'
  | 'grant.cascade_revoke_app_delete'
  | 'epoch.bump'
  | 'read.allow'
  | 'read.deny'
  | 'ticket.issue'
  | 'ticket.issue_denied';

export interface AppReadGrantAuditEvent {
  readonly seq: number;
  readonly at: string;
  readonly eventType: AppReadGrantAuditEventType;
  readonly principalId: string | null;
  readonly instance: Readonly<{
    readonly appId: number;
    readonly appCreatedAt: string;
    readonly slug: string;
  }> | null;
  readonly action: string | null;
  readonly grantId: string | null;
  readonly actorPrincipal: string | null;
  readonly outcome: 'ok' | 'allow' | 'deny';
  readonly reason: string;
  readonly requestId: string | null;
}

export type LedgerMutationResult<T> =
  | Readonly<{ readonly ok: true; readonly value: T; readonly auditEvent: AppReadGrantAuditEvent }>
  | Readonly<{ readonly ok: false; readonly code: string; readonly error: string }>;

export interface DraftAppReadGrantInput {
  readonly principal: VerifiedPrincipalSnapshot | null | undefined;
  readonly instance: AppInstanceAnchor | null | undefined;
  readonly action: string;
  readonly expiresAt: string;
  readonly reason: string;
  readonly createdByPrincipal: string;
  /** 仅限属主明确允许的窄例外才可自授，默认 false（禁止自授） */
  readonly allowSelfGrant?: boolean;
  readonly now?: Date;
  readonly requestId?: string | null;
}

export interface ApproveAppReadGrantInput {
  readonly grantId: string;
  readonly approverPrincipal: string;
  readonly approverRole: GrantApproverRole;
  /** 仅限属主显式开启单人审批规则时放开同人放行，默认 false（两人制） */
  readonly ownerSingleApprove?: boolean;
  /** 若目标主体凭据系系统管理员设置/7 天内重置，须业务侧显式确认 confirmCredentials=true */
  readonly credentialsSetBySystemAdmin?: boolean;
  readonly confirmCredentials?: boolean;
  readonly now?: Date;
  readonly requestId?: string | null;
}

export interface EvaluateCanReadInput {
  readonly ledger: AppReadGrantLedger;
  readonly principal: VerifiedPrincipalSnapshot | null | undefined;
  readonly instance: AppInstanceAnchor | null | undefined;
  readonly action: string;
  /** 可选传入的额外证据：若任何调用方误把 D1/D1b `attributionOnly: true` 归属对象当作授权证据传入，恒失败关闭 */
  readonly evidence?: unknown;
  readonly now?: Date;
  readonly requestId?: string | null;
  /** 默认 true：记录 read.allow / read.deny 审计行 */
  readonly recordAudit?: boolean;
}

export interface EvaluateCanIssueInput {
  readonly ledger: AppReadGrantLedger;
  readonly principal: VerifiedPrincipalSnapshot | null | undefined;
  readonly instance: AppInstanceAnchor | null | undefined;
  readonly issueAction: string;
  /** 可选：待签发派生凭据所携带的读动作集合；若传入，主体必须同时对其中每一项持有有效 canRead */
  readonly targetReadActions?: readonly string[];
  /** 可选传入的额外证据：显式拒绝把 D1/D1b `attributionOnly: true` 或普通读结果当作发行授权依据 */
  readonly evidence?: unknown;
  readonly now?: Date;
  readonly requestId?: string | null;
  readonly recordAudit?: boolean;
}

export interface AccessDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly grantId: string | null;
  readonly readEpoch: number | null;
  readonly auditEvent: AppReadGrantAuditEvent | null;
}

const INACTIVE_INSTANCE_STATUSES: ReadonlySet<string> = new Set([
  'deleting',
  'deleted',
  'disabled',
  'archived',
  'suspended',
]);

function instanceKey(instance: { readonly appId: number; readonly appCreatedAt: string; readonly slug: string }): string {
  return `${String(instance.appId)}\0${instance.appCreatedAt}\0${instance.slug}`;
}

function normalizeIso(raw: unknown): { readonly iso: string; readonly ms: number } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

function normalizeInstance(raw: AppInstanceAnchor | null | undefined): {
  readonly ok: true;
  readonly instance: Readonly<{ readonly appId: number; readonly appCreatedAt: string; readonly slug: string }>;
} | { readonly ok: false; readonly code: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'instance_missing' };
  if (typeof raw.appId !== 'number' || !Number.isSafeInteger(raw.appId) || raw.appId <= 0) {
    return { ok: false, code: 'instance_invalid_id' };
  }
  const created = normalizeIso(raw.appCreatedAt);
  if (!created) return { ok: false, code: 'instance_invalid_created_at' };
  if (typeof raw.slug !== 'string') return { ok: false, code: 'instance_invalid_slug' };
  const slug = raw.slug.trim();
  if (!slug || slug.length > 120 || /\s/.test(slug)) return { ok: false, code: 'instance_invalid_slug' };
  if (raw.status !== undefined) {
    const status = String(raw.status).trim().toLowerCase();
    if (!status || INACTIVE_INSTANCE_STATUSES.has(status)) {
      return { ok: false, code: 'instance_unavailable' };
    }
  }
  return {
    ok: true,
    instance: Object.freeze({ appId: raw.appId, appCreatedAt: created.iso, slug }),
  };
}

function validateActivePersonPrincipal(raw: VerifiedPrincipalSnapshot | null | undefined): {
  readonly ok: true;
  readonly principalId: string;
} | { readonly ok: false; readonly code: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'principal_missing' };
  const canonical = canonicalVerifiedPrincipal(raw.id);
  if (!canonical) return { ok: false, code: 'principal_not_canonical' };
  if (raw.kind !== 'person') return { ok: false, code: 'principal_not_person' };
  if (raw.status !== 'active') return { ok: false, code: 'principal_not_active' };
  return { ok: true, principalId: canonical };
}

function isAttributionOnlyEvidence(evidence: unknown): boolean {
  if (!evidence || typeof evidence !== 'object') return false;
  if ((evidence as { attributionOnly?: unknown }).attributionOnly === true) return true;
  if (Array.isArray(evidence)) return evidence.some(item => isAttributionOnlyEvidence(item));
  return false;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function sanitizeRequestId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 64);
}

function freezeGrant(grant: AppReadGrantRecord): AppReadGrantRecord {
  return Object.freeze({
    ...grant,
    instance: Object.freeze({ ...grant.instance }),
  });
}

function isValidGrantAction(action: string): action is AppGrantAction {
  return READ_ACTION_SET.has(action) || ISSUE_ACTION_SET.has(action);
}

export function isAppReadAction(action: string): action is AppReadAction {
  return READ_ACTION_SET.has(action);
}

export function isAppIssueAction(action: string): action is AppIssueAction {
  return ISSUE_ACTION_SET.has(action);
}

/**
 * #266 D2a 内部只增授权与审计账本（零路由、零持久化表变更）。
 * 历史授权行绝不原地删除，也不允许篡改 `(principalId, instance, action, expiresAt)` 四元组。
 */
export class AppReadGrantLedger {
  private readonly grants = new Map<string, AppReadGrantRecord>();
  private readonly epochs = new Map<string, number>();
  private readonly audit: AppReadGrantAuditEvent[] = [];

  /** 读取实例当前读纪元（未递增过的实例默认为 1） */
  currentEpoch(instance: AppInstanceAnchor | null | undefined): number | null {
    const parsed = normalizeInstance(instance);
    if (!parsed.ok) return null;
    return this.epochs.get(instanceKey(parsed.instance)) ?? 1;
  }

  /** 只读获取单条授权（深冻结） */
  get(grantId: string): AppReadGrantRecord | null {
    return this.grants.get(grantId) ?? null;
  }

  /** 只读列出全部授权行（只增快照） */
  listGrants(): readonly AppReadGrantRecord[] {
    return Object.freeze([...this.grants.values()]);
  }

  /** 只读列出只增审计事件 */
  listAuditEvents(): readonly AppReadGrantAuditEvent[] {
    return Object.freeze([...this.audit]);
  }

  /** 内部只增审计写入（绝不接受凭据原文或业务内容） */
  appendAudit(input: Omit<AppReadGrantAuditEvent, 'seq'>): AppReadGrantAuditEvent {
    const event: AppReadGrantAuditEvent = Object.freeze({
      seq: this.audit.length + 1,
      at: input.at,
      eventType: input.eventType,
      principalId: input.principalId,
      instance: input.instance ? Object.freeze({ ...input.instance }) : null,
      action: input.action,
      grantId: input.grantId,
      actorPrincipal: input.actorPrincipal,
      outcome: input.outcome,
      reason: sanitizeText(input.reason, 200),
      requestId: sanitizeRequestId(input.requestId),
    });
    this.audit.push(event);
    return event;
  }

  /** 起草一条四元组读/发行授权（draft 状态不生效） */
  draft(input: DraftAppReadGrantInput): LedgerMutationResult<AppReadGrantRecord> {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    if (!Number.isFinite(nowMs)) return Object.freeze({ ok: false, code: 'invalid_clock', error: 'invalid now timestamp' });
    const nowIso = new Date(nowMs).toISOString();

    const principal = validateActivePersonPrincipal(input.principal);
    if (!principal.ok) return Object.freeze({ ok: false, code: principal.code, error: 'principal must be an active canonical person' });

    const creator = canonicalVerifiedPrincipal(input.createdByPrincipal);
    if (!creator) return Object.freeze({ ok: false, code: 'creator_not_canonical', error: 'createdByPrincipal must be a canonical user principal' });
    if (creator === principal.principalId && input.allowSelfGrant !== true) {
      return Object.freeze({ ok: false, code: 'self_grant_forbidden', error: 'self-granting is forbidden without an explicit owner narrow exception' });
    }

    const inst = normalizeInstance(input.instance);
    if (!inst.ok) return Object.freeze({ ok: false, code: inst.code, error: 'app instance anchor (appId, appCreatedAt, slug) is invalid or unavailable' });

    if (!isValidGrantAction(input.action)) {
      return Object.freeze({ ok: false, code: 'invalid_action', error: 'action must be an explicit read or issue action (wildcards and write actions forbidden)' });
    }

    const expires = normalizeIso(input.expiresAt);
    if (!expires || expires.ms <= nowMs) {
      return Object.freeze({ ok: false, code: 'invalid_expires_at', error: 'expiresAt must be a valid future UTC ISO timestamp' });
    }
    if (expires.ms - nowMs > APP_READ_GRANT_MAX_DAYS * MS_PER_DAY) {
      return Object.freeze({ ok: false, code: 'expires_at_exceeds_max', error: `expiresAt cannot exceed ${String(APP_READ_GRANT_MAX_DAYS)} days` });
    }

    const reason = sanitizeText(input.reason, 300);
    if (!reason) return Object.freeze({ ok: false, code: 'reason_required', error: 'reason is required' });

    const grant = freezeGrant({
      id: `arg-${randomUUID()}`,
      principalId: principal.principalId,
      instance: inst.instance,
      action: input.action,
      status: 'draft',
      readEpoch: null,
      reason,
      expiresAt: expires.iso,
      createdAt: nowIso,
      createdByPrincipal: creator,
      submittedAt: null,
      approvedAt: null,
      approvedByPrincipal: null,
      revokedAt: null,
      revokedByPrincipal: null,
      revokeReason: null,
    });
    this.grants.set(grant.id, grant);
    const auditEvent = this.appendAudit({
      at: nowIso,
      eventType: 'grant.draft',
      principalId: grant.principalId,
      instance: grant.instance,
      action: grant.action,
      grantId: grant.id,
      actorPrincipal: creator,
      outcome: 'ok',
      reason: grant.reason,
      requestId: input.requestId ?? null,
    });
    return Object.freeze({ ok: true, value: grant, auditEvent });
  }

  /** 提交审批：`draft → pending`（提交本身不生效） */
  submit(grantId: string, actorPrincipal: string, now: Date = new Date(), requestId: string | null = null): LedgerMutationResult<AppReadGrantRecord> {
    const actor = canonicalVerifiedPrincipal(actorPrincipal);
    if (!actor) return Object.freeze({ ok: false, code: 'actor_not_canonical', error: 'actorPrincipal must be canonical' });
    const existing = this.grants.get(grantId);
    if (!existing) return Object.freeze({ ok: false, code: 'grant_not_found', error: 'grant not found' });
    if (existing.status !== 'draft') {
      return Object.freeze({ ok: false, code: 'invalid_transition', error: `cannot submit grant in status ${existing.status}` });
    }
    const nowIso = now.toISOString();
    const updated = freezeGrant({
      ...existing,
      status: 'pending',
      submittedAt: nowIso,
    });
    this.grants.set(updated.id, updated);
    const auditEvent = this.appendAudit({
      at: nowIso,
      eventType: 'grant.submit',
      principalId: updated.principalId,
      instance: updated.instance,
      action: updated.action,
      grantId: updated.id,
      actorPrincipal: actor,
      outcome: 'ok',
      reason: 'submitted for business approval',
      requestId,
    });
    return Object.freeze({ ok: true, value: updated, auditEvent });
  }

  /**
   * 放行生效：`pending → active`（§10.1.2 职责隔离：系统管理员严禁放行、默认两人制、凭据二次确认）。
   */
  approve(input: ApproveAppReadGrantInput): LedgerMutationResult<AppReadGrantRecord> {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const nowIso = new Date(nowMs).toISOString();

    const approver = canonicalVerifiedPrincipal(input.approverPrincipal);
    if (!approver) return Object.freeze({ ok: false, code: 'approver_not_canonical', error: 'approverPrincipal must be canonical' });

    if (input.approverRole === 'system_admin') {
      return Object.freeze({ ok: false, code: 'system_admin_cannot_approve', error: 'system_admin is forbidden from approving business app-data read grants' });
    }
    if (input.approverRole !== 'owner' && input.approverRole !== 'business_approver') {
      return Object.freeze({ ok: false, code: 'approver_role_forbidden', error: 'only owner or business_approver may approve app-data read grants' });
    }

    const existing = this.grants.get(input.grantId);
    if (!existing) return Object.freeze({ ok: false, code: 'grant_not_found', error: 'grant not found' });
    if (existing.status !== 'pending') {
      return Object.freeze({ ok: false, code: 'invalid_transition', error: `cannot approve grant in status ${existing.status}` });
    }
    if (approver === existing.createdByPrincipal && !(input.approverRole === 'owner' && input.ownerSingleApprove === true)) {
      return Object.freeze({ ok: false, code: 'two_person_rule', error: 'creator cannot approve their own grant under two-person rule' });
    }
    if (input.credentialsSetBySystemAdmin === true && input.confirmCredentials !== true) {
      return Object.freeze({ ok: false, code: 'credentials_set_by_system_admin', error: 'explicit confirmCredentials=true is required when target credentials were set/reset by system_admin' });
    }
    if (Date.parse(existing.expiresAt) <= nowMs) {
      const expired = freezeGrant({ ...existing, status: 'expired' });
      this.grants.set(expired.id, expired);
      this.appendAudit({
        at: nowIso,
        eventType: 'grant.expire',
        principalId: expired.principalId,
        instance: expired.instance,
        action: expired.action,
        grantId: expired.id,
        actorPrincipal: approver,
        outcome: 'deny',
        reason: 'grant already expired before approval',
        requestId: input.requestId ?? null,
      });
      return Object.freeze({ ok: false, code: 'grant_expired', error: 'grant is already expired' });
    }

    const key = instanceKey(existing.instance);
    const epoch = this.epochs.get(key) ?? 1;
    this.epochs.set(key, epoch);

    const active = freezeGrant({
      ...existing,
      status: 'active',
      readEpoch: epoch,
      approvedAt: nowIso,
      approvedByPrincipal: approver,
    });
    this.grants.set(active.id, active);
    const auditEvent = this.appendAudit({
      at: nowIso,
      eventType: 'grant.approve',
      principalId: active.principalId,
      instance: active.instance,
      action: active.action,
      grantId: active.id,
      actorPrincipal: approver,
      outcome: 'ok',
      reason: `approved at read_epoch=${String(epoch)}`,
      requestId: input.requestId ?? null,
    });
    return Object.freeze({ ok: true, value: active, auditEvent });
  }

  /** 撤回授权：`draft | pending | active → revoked`（只增留痕，不删行，0 宽限窗立即失效） */
  revoke(
    grantId: string,
    actorPrincipal: string,
    revokeReason: string,
    now: Date = new Date(),
    requestId: string | null = null,
  ): LedgerMutationResult<AppReadGrantRecord> {
    const actor = canonicalVerifiedPrincipal(actorPrincipal);
    if (!actor) return Object.freeze({ ok: false, code: 'actor_not_canonical', error: 'actorPrincipal must be canonical' });
    const reason = sanitizeText(revokeReason, 300);
    if (!reason) return Object.freeze({ ok: false, code: 'revoke_reason_required', error: 'revokeReason is required' });
    const existing = this.grants.get(grantId);
    if (!existing) return Object.freeze({ ok: false, code: 'grant_not_found', error: 'grant not found' });
    if (existing.status === 'revoked' || existing.status === 'expired') {
      return Object.freeze({ ok: false, code: 'invalid_transition', error: `grant is already terminal (${existing.status})` });
    }
    const nowIso = now.toISOString();
    const revoked = freezeGrant({
      ...existing,
      status: 'revoked',
      revokedAt: nowIso,
      revokedByPrincipal: actor,
      revokeReason: reason,
    });
    this.grants.set(revoked.id, revoked);
    const auditEvent = this.appendAudit({
      at: nowIso,
      eventType: 'grant.revoke',
      principalId: revoked.principalId,
      instance: revoked.instance,
      action: revoked.action,
      grantId: revoked.id,
      actorPrincipal: actor,
      outcome: 'ok',
      reason,
      requestId,
    });
    return Object.freeze({ ok: true, value: revoked, auditEvent });
  }

  /** 递增实例 `read_epoch`：立刻作废该实例在旧纪元下审批或签发的全部权限与派生凭据 */
  bumpEpoch(
    instance: AppInstanceAnchor,
    actorPrincipal: string,
    reason: string,
    now: Date = new Date(),
    requestId: string | null = null,
  ): LedgerMutationResult<number> {
    const actor = canonicalVerifiedPrincipal(actorPrincipal);
    if (!actor) return Object.freeze({ ok: false, code: 'actor_not_canonical', error: 'actorPrincipal must be canonical' });
    const inst = normalizeInstance({ ...instance, status: undefined });
    if (!inst.ok) return Object.freeze({ ok: false, code: inst.code, error: 'invalid app instance' });
    const why = sanitizeText(reason, 200);
    if (!why) return Object.freeze({ ok: false, code: 'reason_required', error: 'reason is required' });
    const key = instanceKey(inst.instance);
    const next = (this.epochs.get(key) ?? 1) + 1;
    this.epochs.set(key, next);
    const auditEvent = this.appendAudit({
      at: now.toISOString(),
      eventType: 'epoch.bump',
      principalId: null,
      instance: inst.instance,
      action: null,
      grantId: null,
      actorPrincipal: actor,
      outcome: 'ok',
      reason: `read_epoch=${String(next)}: ${why}`,
      requestId,
    });
    return Object.freeze({ ok: true, value: next, auditEvent });
  }

  /** §10.1.4：台删除级联撤回旧实例全部未终结授权并递增其读纪元（同名新台不继承任何旧授权） */
  cascadeRevokeAppDelete(
    instance: AppInstanceAnchor,
    actorPrincipal: string,
    now: Date = new Date(),
    requestId: string | null = null,
  ): LedgerMutationResult<{ readonly revokedGrantIds: readonly string[]; readonly nextEpoch: number }> {
    const actor = canonicalVerifiedPrincipal(actorPrincipal);
    if (!actor) return Object.freeze({ ok: false, code: 'actor_not_canonical', error: 'actorPrincipal must be canonical' });
    const inst = normalizeInstance({ ...instance, status: undefined });
    if (!inst.ok) return Object.freeze({ ok: false, code: inst.code, error: 'invalid app instance' });
    const targetKey = instanceKey(inst.instance);
    const nowIso = now.toISOString();
    const revokedGrantIds: string[] = [];
    for (const [id, grant] of this.grants) {
      if (instanceKey(grant.instance) !== targetKey) continue;
      if (grant.status === 'revoked' || grant.status === 'expired') continue;
      const revoked = freezeGrant({
        ...grant,
        status: 'revoked',
        revokedAt: nowIso,
        revokedByPrincipal: actor,
        revokeReason: 'app_deleted',
      });
      this.grants.set(id, revoked);
      revokedGrantIds.push(id);
    }
    const nextEpoch = (this.epochs.get(targetKey) ?? 1) + 1;
    this.epochs.set(targetKey, nextEpoch);
    const auditEvent = this.appendAudit({
      at: nowIso,
      eventType: 'grant.cascade_revoke_app_delete',
      principalId: null,
      instance: inst.instance,
      action: null,
      grantId: null,
      actorPrincipal: actor,
      outcome: 'ok',
      reason: `cascade revoked ${String(revokedGrantIds.length)} grant(s), read_epoch=${String(nextEpoch)}`,
      requestId,
    });
    return Object.freeze({
      ok: true,
      value: Object.freeze({ revokedGrantIds: Object.freeze(revokedGrantIds), nextEpoch }),
      auditEvent,
    });
  }

  /** 内部只读匹配（不改变状态；调用方按 fail-closed 解读） */
  findMatchingActiveGrant(
    principalId: string,
    instance: Readonly<{ readonly appId: number; readonly appCreatedAt: string; readonly slug: string }>,
    action: AppGrantAction,
    nowMs: number,
  ): { readonly grant: AppReadGrantRecord | null; readonly reason: string; readonly currentEpoch: number } {
    const key = instanceKey(instance);
    const epoch = this.epochs.get(key) ?? 1;
    let sawRevoked = false;
    let sawExpired = false;
    let sawEpochMismatch = false;
    let sawNotActive = false;

    for (const grant of this.grants.values()) {
      if (grant.principalId !== principalId) continue;
      if (grant.action !== action) continue;
      if (instanceKey(grant.instance) !== key) continue;
      if (grant.status === 'revoked') { sawRevoked = true; continue; }
      if (grant.status === 'expired') { sawExpired = true; continue; }
      if (grant.status !== 'active') { sawNotActive = true; continue; }
      if (Date.parse(grant.expiresAt) <= nowMs) { sawExpired = true; continue; }
      if (grant.readEpoch !== epoch) { sawEpochMismatch = true; continue; }
      return { grant, reason: 'active_grant_matched', currentEpoch: epoch };
    }
    if (sawEpochMismatch) return { grant: null, reason: 'epoch_mismatch', currentEpoch: epoch };
    if (sawExpired) return { grant: null, reason: 'grant_expired', currentEpoch: epoch };
    if (sawRevoked) return { grant: null, reason: 'grant_revoked', currentEpoch: epoch };
    if (sawNotActive) return { grant: null, reason: 'grant_not_active', currentEpoch: epoch };
    return { grant: null, reason: 'no_matching_grant', currentEpoch: epoch };
  }
}

/**
 * #266 D2a 纯函数 `canRead`（fail-closed）：
 * 仅当规范活跃人主体对精确物理台实例 `(appId, appCreatedAt, slug)` 与精确读动作持有有效 `active` 授权、
 * 未过期（0 宽限窗）且匹配当前 `read_epoch` 时返回 `allowed: true`。
 * 显式拒绝把任何 D1/D1b `attributionOnly: true` 归属记录作为授权依据。
 */
export function evaluateCanRead(input: EvaluateCanReadInput): AccessDecision {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : new Date().toISOString();
  const shouldAudit = input.recordAudit !== false;
  const parsedInst = normalizeInstance(input.instance);
  const safeInst = parsedInst.ok ? parsedInst.instance : null;
  const safePrincipal = canonicalVerifiedPrincipal(input.principal?.id);

  const finish = (allowed: boolean, reason: string, grantId: string | null, readEpoch: number | null): AccessDecision => {
    const auditEvent = shouldAudit
      ? input.ledger.appendAudit({
        at: nowIso,
        eventType: allowed ? 'read.allow' : 'read.deny',
        principalId: safePrincipal,
        instance: safeInst,
        action: typeof input.action === 'string' ? input.action.slice(0, 80) : null,
        grantId,
        actorPrincipal: safePrincipal,
        outcome: allowed ? 'allow' : 'deny',
        reason,
        requestId: input.requestId ?? null,
      })
      : null;
    return Object.freeze({ allowed, reason, grantId, readEpoch, auditEvent });
  };

  if (isAttributionOnlyEvidence(input.evidence)) {
    return finish(false, 'attribution_only_not_grant', null, null);
  }
  if (!Number.isFinite(nowMs)) {
    return finish(false, 'invalid_clock', null, null);
  }
  const principal = validateActivePersonPrincipal(input.principal);
  if (!principal.ok) {
    return finish(false, principal.code, null, null);
  }
  if (!parsedInst.ok) {
    return finish(false, parsedInst.code, null, null);
  }
  if (!isAppReadAction(input.action)) {
    return finish(false, 'invalid_read_action', null, null);
  }

  const matched = input.ledger.findMatchingActiveGrant(principal.principalId, parsedInst.instance, input.action, nowMs);
  if (!matched.grant) {
    return finish(false, matched.reason, null, matched.currentEpoch);
  }
  return finish(true, matched.reason, matched.grant.id, matched.currentEpoch);
}

/**
 * #266 D2a 纯函数 `canIssue`（fail-closed，与 `canRead` 严格分离）：
 * - 绝不从 `canRead` 成功或 D1/D1b `attributionOnly: true` 归属记录自动推导发行权；
 * - 必须存在对应 `app-read-ticket.issue` / `app-dl-ticket.issue` 的独立有效 `active` 授权；
 * - 若指定了派生凭据目标读动作集合 `targetReadActions`，主体还必须同时对其中每一项持有有效 `canRead`（§10.2.3 最小范围）。
 */
export function evaluateCanIssue(input: EvaluateCanIssueInput): AccessDecision {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : new Date().toISOString();
  const shouldAudit = input.recordAudit !== false;
  const parsedInst = normalizeInstance(input.instance);
  const safeInst = parsedInst.ok ? parsedInst.instance : null;
  const safePrincipal = canonicalVerifiedPrincipal(input.principal?.id);

  const finish = (allowed: boolean, reason: string, grantId: string | null, readEpoch: number | null): AccessDecision => {
    const auditEvent = shouldAudit
      ? input.ledger.appendAudit({
        at: nowIso,
        eventType: allowed ? 'ticket.issue' : 'ticket.issue_denied',
        principalId: safePrincipal,
        instance: safeInst,
        action: typeof input.issueAction === 'string' ? input.issueAction.slice(0, 80) : null,
        grantId,
        actorPrincipal: safePrincipal,
        outcome: allowed ? 'allow' : 'deny',
        reason,
        requestId: input.requestId ?? null,
      })
      : null;
    return Object.freeze({ allowed, reason, grantId, readEpoch, auditEvent });
  };

  if (isAttributionOnlyEvidence(input.evidence)) {
    return finish(false, 'attribution_only_not_grant', null, null);
  }
  if (!Number.isFinite(nowMs)) {
    return finish(false, 'invalid_clock', null, null);
  }
  const principal = validateActivePersonPrincipal(input.principal);
  if (!principal.ok) {
    return finish(false, principal.code, null, null);
  }
  if (!parsedInst.ok) {
    return finish(false, parsedInst.code, null, null);
  }
  if (!isAppIssueAction(input.issueAction)) {
    return finish(false, 'invalid_issue_action', null, null);
  }

  const matched = input.ledger.findMatchingActiveGrant(principal.principalId, parsedInst.instance, input.issueAction, nowMs);
  if (!matched.grant) {
    return finish(false, matched.reason, null, matched.currentEpoch);
  }

  if (input.targetReadActions !== undefined) {
    if (!Array.isArray(input.targetReadActions) || input.targetReadActions.length === 0) {
      return finish(false, 'target_read_actions_empty', null, matched.currentEpoch);
    }
    for (const readAction of input.targetReadActions) {
      if (!isAppReadAction(readAction)) {
        return finish(false, 'target_read_action_invalid', null, matched.currentEpoch);
      }
      const readCheck = input.ledger.findMatchingActiveGrant(principal.principalId, parsedInst.instance, readAction, nowMs);
      if (!readCheck.grant) {
        return finish(false, `missing_target_read_grant:${readAction}`, null, matched.currentEpoch);
      }
    }
  }

  return finish(true, matched.reason, matched.grant.id, matched.currentEpoch);
}
