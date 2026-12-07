/**
 * #266 D1b 首片：三条既有令牌/票据发行入口的只读内部归属层（与 D1 `app-data-read-scope.ts` 同形）。
 *
 * 覆盖的三条既有发行路径（只记录、不改权限与外部响应）：
 *   1. 属主个人令牌：`POST /api/owner/personal-tokens`（签发）、`DELETE /api/owner/personal-tokens/:id`（撤销）；
 *   2. 席位换票：`POST /api/a2a/seat-token`（节点签名换短期 MCP 令牌）；
 *   3. MCP 附件短时下载票：`app_files_list` 经 `issueDownloadTicket` / `revokeDownloadTicket` 发票与撤票。
 *
 * 边界与不变式（对齐 #1271 契约 §10.2.2）：
 *   1. 显式分离三件事：主体证据（actor）、请求目标（target）、既有守卫裁决（verdict）。
 *   2. 主体证据只取自服务端已验证的身份结果：人主体仅接受规范 `user:<...>`；席位主体仅在验签通过后记
 *      `kind: 'seat'`；MCP 会话记 `kind: 'mcp-session'`（绝不冒充规范人主体）；未确认/拒绝时一律记 `unknown`。
 *   3. 每条记录恒带 `attributionOnly: true` 并深度冻结，绝不作为 `canRead` / `canIssue` 的授权依据；
 *      不新增表、路由、配置开关或凭据。
 *   4. 脱敏红线：绝不记录令牌原文、下载票原文、签名原文、Cookie、管理口令或磁盘 `storage_path`。
 */
import { canonicalVerifiedPrincipal, type AppReadTargetInstance } from './app-data-read-scope.ts';
import type { AppRow } from './db.ts';

export type IssuanceSurface = 'owner-personal-token' | 'a2a-seat-token' | 'mcp-download-ticket';
export type IssuanceAction =
  | 'personal-token.issue'
  | 'personal-token.revoke'
  | 'seat-token.exchange'
  | 'download-ticket.issue'
  | 'download-ticket.revoke';

export type IssuanceActorKind = 'principal' | 'seat' | 'mcp-session' | 'anonymous-gateway-off' | 'unknown';
export type IssuanceVerdictOutcome = 'allow' | 'deny' | 'error';
export type IssuanceGuardVia = 'owner-session' | 'seat-signature' | 'mcp-grant' | 'gateway-off';

export interface IssuanceSeatIdentity {
  readonly host: string;
  readonly seatId: string;
}

export interface IssuanceActorEvidence {
  readonly kind: IssuanceActorKind;
  /** 仅当服务端已核验到规范人主体 `user:<...>` 时有值；席位/MCP 会话/未知一律为 null */
  readonly principal: string | null;
  readonly sessionName: string | null;
  readonly sessionId: number | null;
  /** 仅当席位验签通过后有值；未验签或被拒请求一律为 null（绝不把自报字段当主体） */
  readonly seat: IssuanceSeatIdentity | null;
  readonly verified: boolean;
}

export interface IssuanceTarget {
  readonly surface: IssuanceSurface;
  readonly action: IssuanceAction;
  readonly route: string;
  readonly requestedScopes: readonly string[];
  readonly requestedBenches: readonly string[];
  /** 个人令牌撤销请求中的 UUID 标识（非令牌原文）；非 UUID 或非撤销请求为 null */
  readonly tokenIdRef: string | null;
  /** 席位换票请求体经解析后的目标席位（仅表示请求目标，非已验证身份） */
  readonly seatTarget: IssuanceSeatIdentity | null;
  /** 下载票请求中的台标识（仅表示请求目标，非授权依据） */
  readonly appSlug: string | null;
  /** 仅在调用方经既有守卫核验后关联稳定台实例；拒绝或未确认时为 null */
  readonly appInstance: AppReadTargetInstance | null;
  readonly fileId: number | null;
  /** 仅记非保密引用号（token_ref / ticket_ref），绝不记令牌或下载票原文 */
  readonly ticketRef: string | null;
}

export interface IssuanceGuardVerdict {
  readonly allowed: boolean;
  readonly outcome: IssuanceVerdictOutcome;
  readonly via: IssuanceGuardVia | null;
  readonly reason: string | null;
  readonly statusCode: number | null;
}

export interface IssuanceScope {
  readonly actor: IssuanceActorEvidence;
  readonly target: IssuanceTarget;
  readonly verdict: IssuanceGuardVerdict;
  /** 显式不变式：D1b 归属记录只做观测对账，绝不授予任何读权或发行权 */
  readonly attributionOnly: true;
}

export type IssuanceScopeObserver = (scope: IssuanceScope) => void;

const UUID_RE = /^[0-9a-f-]{36}$/;
const SAFE_LIST_ITEM_RE = /^[A-Za-z0-9._:@/-]{1,64}$/;
const MAX_LIST_ITEMS = 64;
const MAX_COUNTER_KEYS = 512;

const globalIssuanceCounts = new Map<string, number>();

/** 内部只读计数快照（进程内、重启清零；键只含表面/动作/结果/原因码，不含任何主体、台名或凭据） */
export function issuanceScopeCounts(counters: ReadonlyMap<string, number> = globalIssuanceCounts): Record<string, number> {
  return Object.fromEntries(counters);
}

function bumpCounter(counters: Map<string, number>, scope: IssuanceScope): void {
  const key = `${scope.target.surface}|${scope.target.action}|${scope.verdict.outcome}|${scope.verdict.reason ?? 'ok'}`;
  const prev = counters.get(key) ?? 0;
  if (prev === 0 && counters.size >= MAX_COUNTER_KEYS) {
    const oldest = counters.keys().next().value;
    if (oldest !== undefined) counters.delete(oldest);
  }
  counters.set(key, prev + 1);
}

function sanitizeStringList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= MAX_LIST_ITEMS) break;
    if (typeof item === 'string' && SAFE_LIST_ITEM_RE.test(item)) out.push(item);
  }
  return Object.freeze(out);
}

function freezeSeat(seat: { host: string; seatId: string } | null | undefined): IssuanceSeatIdentity | null {
  if (!seat) return null;
  return Object.freeze({ host: seat.host, seatId: seat.seatId });
}

function freezeInstance(app: Pick<AppRow, 'id' | 'slug' | 'kind' | 'status'> | null | undefined): AppReadTargetInstance | null {
  if (!app) return null;
  return Object.freeze({
    appId: app.id,
    slug: app.slug,
    kind: app.kind,
    status: app.status,
  });
}

function emitScope(
  actor: IssuanceActorEvidence,
  target: IssuanceTarget,
  verdict: IssuanceGuardVerdict,
  observer?: IssuanceScopeObserver,
  counters: Map<string, number> = globalIssuanceCounts,
): IssuanceScope {
  const scope: IssuanceScope = Object.freeze({
    actor: Object.freeze(actor),
    target: Object.freeze(target),
    verdict: Object.freeze(verdict),
    attributionOnly: true as const,
  });
  bumpCounter(counters, scope);
  observer?.(scope);
  return scope;
}

const UNKNOWN_ACTOR: IssuanceActorEvidence = Object.freeze({
  kind: 'unknown',
  principal: null,
  sessionName: null,
  sessionId: null,
  seat: null,
  verified: false,
});

export interface OwnerPersonalTokenIssuanceInput {
  action: 'personal-token.issue' | 'personal-token.revoke';
  route: string;
  verifiedPrincipal?: string | null;
  requestedScopes?: unknown;
  requestedBenches?: unknown;
  tokenId?: string | null;
  allowed: boolean;
  outcome: IssuanceVerdictOutcome;
  reason?: string | null;
  statusCode: number;
}

/** 记录属主个人令牌签发/撤销路径的只读归属结果（不存令牌原文） */
export function recordOwnerPersonalTokenIssuance(
  input: OwnerPersonalTokenIssuanceInput,
  observer?: IssuanceScopeObserver,
  counters: Map<string, number> = globalIssuanceCounts,
): IssuanceScope {
  const principal = canonicalVerifiedPrincipal(input.verifiedPrincipal);
  const actor: IssuanceActorEvidence = principal
    ? { kind: 'principal', principal, sessionName: null, sessionId: null, seat: null, verified: true }
    : UNKNOWN_ACTOR;
  const tokenIdRef = typeof input.tokenId === 'string' && UUID_RE.test(input.tokenId) ? input.tokenId : null;
  const target: IssuanceTarget = {
    surface: 'owner-personal-token',
    action: input.action,
    route: input.route,
    requestedScopes: input.action === 'personal-token.issue' ? sanitizeStringList(input.requestedScopes) : Object.freeze([]),
    requestedBenches: input.action === 'personal-token.issue' ? sanitizeStringList(input.requestedBenches) : Object.freeze([]),
    tokenIdRef,
    seatTarget: null,
    appSlug: null,
    appInstance: null,
    fileId: null,
    ticketRef: null,
  };
  const verdict: IssuanceGuardVerdict = {
    allowed: input.allowed,
    outcome: input.outcome,
    via: input.allowed ? 'owner-session' : null,
    reason: input.reason ?? null,
    statusCode: input.statusCode,
  };
  return emitScope(actor, target, verdict, observer, counters);
}

export interface SeatTokenIssuanceInput {
  route?: string;
  seatTarget?: { host: string; seatId: string } | null;
  sessionId?: number | null;
  tokenRef?: string | null;
  allowed: boolean;
  outcome: IssuanceVerdictOutcome;
  reason?: string | null;
  statusCode: number;
}

/** 记录席位换票（POST /api/a2a/seat-token）的只读归属结果（仅验签通过后才认作 verified seat actor，不存签名与令牌原文） */
export function recordSeatTokenIssuance(
  input: SeatTokenIssuanceInput,
  observer?: IssuanceScopeObserver,
  counters: Map<string, number> = globalIssuanceCounts,
): IssuanceScope {
  const seatTarget = freezeSeat(input.seatTarget);
  const actor: IssuanceActorEvidence = input.allowed && seatTarget
    ? {
      kind: 'seat',
      principal: null,
      sessionName: null,
      sessionId: typeof input.sessionId === 'number' && Number.isSafeInteger(input.sessionId) ? input.sessionId : null,
      seat: seatTarget,
      verified: true,
    }
    : UNKNOWN_ACTOR;
  const target: IssuanceTarget = {
    surface: 'a2a-seat-token',
    action: 'seat-token.exchange',
    route: input.route ?? 'POST /api/a2a/seat-token',
    requestedScopes: Object.freeze([]),
    requestedBenches: Object.freeze([]),
    tokenIdRef: null,
    seatTarget,
    appSlug: null,
    appInstance: null,
    fileId: null,
    ticketRef: input.allowed && typeof input.tokenRef === 'string' && input.tokenRef.length > 0 ? input.tokenRef : null,
  };
  const verdict: IssuanceGuardVerdict = {
    allowed: input.allowed,
    outcome: input.outcome,
    via: input.allowed ? 'seat-signature' : null,
    reason: input.reason ?? null,
    statusCode: input.statusCode,
  };
  return emitScope(actor, target, verdict, observer, counters);
}

export interface McpDownloadTicketIssuanceInput {
  action: 'download-ticket.issue' | 'download-ticket.revoke';
  route?: string;
  owner?: { sessionId: number | null; session: string | null } | null;
  appSlug: string;
  app?: Pick<AppRow, 'id' | 'slug' | 'kind' | 'status'> | null;
  fileId?: number | null;
  ticketRef?: string | null;
  allowed: boolean;
  outcome: IssuanceVerdictOutcome;
  reason?: string | null;
  statusCode: number | null;
}

/** 记录 MCP 附件短时下载票（app_files_list 发票与撤票）的只读归属结果（绝不存票据原文或磁盘路径） */
export function recordMcpDownloadTicketIssuance(
  input: McpDownloadTicketIssuanceInput,
  observer?: IssuanceScopeObserver,
  counters: Map<string, number> = globalIssuanceCounts,
): IssuanceScope {
  let actor: IssuanceActorEvidence = UNKNOWN_ACTOR;
  let via: IssuanceGuardVia | null = null;
  if (input.owner) {
    if (input.owner.session !== null) {
      actor = {
        kind: 'mcp-session',
        principal: null,
        sessionName: input.owner.session,
        sessionId: input.owner.sessionId,
        seat: null,
        verified: true,
      };
      if (input.allowed) via = 'mcp-grant';
    } else {
      actor = {
        kind: 'anonymous-gateway-off',
        principal: null,
        sessionName: null,
        sessionId: null,
        seat: null,
        verified: false,
      };
      if (input.allowed) via = 'gateway-off';
    }
  }
  const safeFileId = typeof input.fileId === 'number' && Number.isSafeInteger(input.fileId) && input.fileId > 0 ? input.fileId : null;
  const safeTicketRef = typeof input.ticketRef === 'string' && input.ticketRef.trim() ? input.ticketRef.trim().slice(0, 32) : null;
  const target: IssuanceTarget = {
    surface: 'mcp-download-ticket',
    action: input.action,
    route: input.route ?? 'MCP app_files_list',
    requestedScopes: Object.freeze([]),
    requestedBenches: Object.freeze([]),
    tokenIdRef: null,
    seatTarget: null,
    appSlug: input.appSlug,
    // 仅在调用方身份经既有 owner 门核验后关联稳定台实例（对齐 D1 不变式）
    appInstance: input.owner ? freezeInstance(input.app) : null,
    fileId: safeFileId,
    ticketRef: safeTicketRef,
  };
  const verdict: IssuanceGuardVerdict = {
    allowed: input.allowed,
    outcome: input.outcome,
    via,
    reason: input.reason ?? null,
    statusCode: input.statusCode,
  };
  return emitScope(actor, target, verdict, observer, counters);
}
