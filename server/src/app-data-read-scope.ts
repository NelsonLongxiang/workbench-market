/**
 * #266 D1 首片：自产台既有列表与附件读取（GET /api/apps/:slug/data、/files、/files/:id）的只读内部 actor-scope 适配层。
 *
 * 边界（严格不改变现行权限与外部响应）：
 * 1. 显式分离三件事：主体证据（actor）、所请求的台（target）、既有守卫的裁决（guard）。
 * 2. 主体证据只取自服务端已验证的身份结果（canonical `user:<...>`）；无法确定时记 `unknown` / `principal: null`，
 *    绝不从请求体、查询串、Origin/Referer/Host 或自报字段猜测。
 * 3. 请求中的 `slug` 只是目标，不是授权；稳定台实例（`target.instance`）仅在原守卫已允许且既有 `getApp` 查找成功后关联，
 *    不增加额外对象读取，也不吞掉或改变既有错误传播。
 * 4. 归属与适配记录本身（`attributionOnly: true`）不授予任何读取、发行或写权限；不新增存储、路由、配置或凭据。
 */
import type express from 'express';
import type { AppRow } from './db.ts';

export type AppDataReadMode = 'enforce' | 'warn';
export type AppDataReadAction = 'app-data.list' | 'app-data.files' | 'app-data.download';
export type AppDataReadGuardVia = 'app-token' | 'cli' | 'view-cap' | 'admin' | 'dl-ticket';
export type AppDataReadCallerClass = 'other-token' | 'admin-token-rejected' | 'login-not-admin' | 'anonymous';
export type AppDataReadActorKind = 'principal' | 'admin-token' | 'cli' | 'app-token' | 'view-cap' | 'unknown';

export interface AppReadActorEvidence {
  readonly kind: AppDataReadActorKind;
  /** 仅当服务端已验证到规范主体（`user:<...>`）时有值；其余情形一律为 null */
  readonly principal: string | null;
  readonly verified: boolean;
}

export interface AppReadTargetInstance {
  readonly appId: number;
  readonly slug: string;
  readonly kind: string;
  readonly status: string;
}

export interface AppReadTarget {
  /** 请求路径中的 slug：仅表示请求目标，绝非授权依据 */
  readonly requestedSlug: string;
  readonly action: AppDataReadAction;
  readonly route: string;
  readonly download: boolean;
  /** 仅在原守卫允许且既有 getApp 成功后关联稳定台实例；拒绝或对象未确认时为 null */
  readonly instance: AppReadTargetInstance | null;
}

export interface AppReadGuardVerdict {
  readonly mode: AppDataReadMode;
  readonly allowed: boolean;
  readonly outcome: 'allow' | 'warn-allow' | 'deny';
  readonly via: AppDataReadGuardVia | null;
  readonly callerClass: AppDataReadCallerClass | null;
}

export interface AppDataReadScope {
  readonly actor: AppReadActorEvidence;
  readonly target: AppReadTarget;
  readonly guard: AppReadGuardVerdict;
  /** 显式不变式：D1 适配记录只做观测归属，不产生任何读取或发行权限 */
  readonly attributionOnly: true;
}

export interface AppDataReadAdapterDeps {
  mode: AppDataReadMode;
  appTokenOk: (slug: string, presented: string) => boolean;
  adminOk: (req: express.Request) => Promise<boolean>;
  cliOk: (req: express.Request) => boolean;
  viewCapOk: (slug: string, cap: string) => boolean;
  /** 可选：读取本次请求已经服务端核验的规范管理员主体（不触发额外查库或身份请求） */
  verifiedAdminPrincipal?: (req: express.Request) => string | null;
  /**
   * 可选：#266 §3.2 单文件下载票（`?dl=<票>`）。只有单文件下载路由会调它；
   * 票绑台与文件，调用方用本次请求的 slug/文件编号核对并在通过时扣一次使用次数。
   * 不提供时 `?dl=` 一律不认（行为与加这一片之前完全一致）。
   */
  dlTicketOk?: (slug: string, fileId: number, presented: string) => boolean;
  /** 可选内部观测钩子（仅测试或后续只读观测使用；不改变外部响应或权限） */
  onReadScope?: (scope: AppDataReadScope, app?: AppRow) => void;
}

export interface EvaluateAppDataReadInput {
  req: express.Request;
  route: string;
  action: AppDataReadAction;
  download: boolean;
  deps: AppDataReadAdapterDeps;
  hasLoginCredential: (req: express.Request) => boolean;
  warnCounts: Map<string, number>;
  /** 仅凭下载票通过登录门的请求必须通过读守卫的实际验票。 */
  admittedByAppDlTicket?: boolean;
  logWarn?: (line: string) => void;
  now?: () => Date;
}

const CANONICAL_USER_PRINCIPAL = /^user:[^\s]{1,160}$/;

/** 只接受规范的 `user:<...>` 主体标识；其余值（含空串、带空白或非人/伪造写法）一律视作未知 null */
export function canonicalVerifiedPrincipal(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return CANONICAL_USER_PRINCIPAL.test(raw) ? raw : null;
}

function makeScope(
  actor: AppReadActorEvidence,
  target: AppReadTarget,
  guard: AppReadGuardVerdict,
): AppDataReadScope {
  return Object.freeze({
    actor: Object.freeze(actor),
    target: Object.freeze(target),
    guard: Object.freeze(guard),
    attributionOnly: true as const,
  });
}

/**
 * 在既有守卫顺序下产出只读的 actor-scope 判定记录：
 *   1. X-App-Token（按台令牌，非规范人主体）
 *   2. 本机 CLI（回环直连无浏览器/反代标记）
 *   3. 下载查看凭证 wm_av（仅 download）
 *   4. 管理员判定 adminOk（若已核验到规范主体则记录为 verified principal，否则记 admin-token）
 *   5. 均不满足：按既有口径分类 callerClass，warn 模式计数/告警放行，enforce 模式返回 deny。
 *
 * 严格不调用 getApp，不吞掉依赖抛出的异常，不写 HTTP 响应。
 */
export async function evaluateAppDataReadScope(input: EvaluateAppDataReadInput): Promise<AppDataReadScope> {
  const { req, route, action, download, deps, hasLoginCredential, warnCounts } = input;
  const logWarn = input.logWarn ?? ((line: string) => console.warn(line));
  const now = input.now ?? (() => new Date());

  const slug = String(req.params.slug ?? '');
  const baseTarget: AppReadTarget = { requestedSlug: slug, action, route, download, instance: null };

  const presented = req.headers['x-app-token'];
  const token = typeof presented === 'string' ? presented.trim() : '';

  if (token && deps.appTokenOk(slug, token)) {
    return makeScope(
      { kind: 'app-token', principal: null, verified: false },
      baseTarget,
      { mode: deps.mode, allowed: true, outcome: 'allow', via: 'app-token', callerClass: null },
    );
  }
  if (deps.cliOk(req)) {
    return makeScope(
      { kind: 'cli', principal: null, verified: false },
      baseTarget,
      { mode: deps.mode, allowed: true, outcome: 'allow', via: 'cli', callerClass: null },
    );
  }
  if (download && typeof req.query.wm_av === 'string' && deps.viewCapOk(slug, req.query.wm_av)) {
    return makeScope(
      { kind: 'view-cap', principal: null, verified: false },
      baseTarget,
      { mode: deps.mode, allowed: true, outcome: 'allow', via: 'view-cap', callerClass: null },
    );
  }
  // #266 §3.2：单文件下载票（只在单文件下载路由认，且必须绑到这次请求的文件上）
  if (download && deps.dlTicketOk && typeof req.query.dl === 'string') {
    const fileId = Number(req.params.id);
    if (Number.isSafeInteger(fileId) && fileId > 0 && deps.dlTicketOk(slug, fileId, req.query.dl)) {
      return makeScope(
        { kind: 'unknown', principal: null, verified: false },
        baseTarget,
        { mode: deps.mode, allowed: true, outcome: 'allow', via: 'dl-ticket', callerClass: null },
      );
    }
  }
  if (await deps.adminOk(req)) {
    const principal = canonicalVerifiedPrincipal(deps.verifiedAdminPrincipal?.(req));
    return makeScope(
      principal
        ? { kind: 'principal', principal, verified: true }
        : { kind: 'admin-token', principal: null, verified: false },
      baseTarget,
      { mode: deps.mode, allowed: true, outcome: 'allow', via: 'admin', callerClass: null },
    );
  }

  // 拒绝或告警：调用方类别与既有口径完全一致，绝不记凭据本身
  const callerClass: AppDataReadCallerClass = token
    ? 'other-token'
    : req.headers['x-admin-token'] !== undefined
      ? 'admin-token-rejected'
      : hasLoginCredential(req)
        ? 'login-not-admin'
        : 'anonymous';
  const deniedPrincipal = canonicalVerifiedPrincipal(deps.verifiedAdminPrincipal?.(req));
  const actor: AppReadActorEvidence = deniedPrincipal
    ? { kind: 'principal', principal: deniedPrincipal, verified: true }
    : { kind: 'unknown', principal: null, verified: false };

  if (deps.mode === 'warn' && !input.admittedByAppDlTicket) {
    const key = `${route}|${callerClass}`;
    const n = (warnCounts.get(key) ?? 0) + 1;
    warnCounts.set(key, n);
    if (n === 1 || n % 100 === 0) {
      logWarn(JSON.stringify({ source: 'app-data-read', event: 'would-deny', route, caller: callerClass, count: n, at: now().toISOString() }));
    }
    return makeScope(
      actor,
      baseTarget,
      { mode: deps.mode, allowed: true, outcome: 'warn-allow', via: null, callerClass },
    );
  }

  return makeScope(
    actor,
    baseTarget,
    { mode: deps.mode, allowed: false, outcome: 'deny', via: null, callerClass },
  );
}

/**
 * 仅在原守卫已允许且既有对象查找（`getApp`）成功后，把稳定台实例关联到只读 scope。
 * 若原守卫未放行，始终保持 `target.instance === null`，不关联任何台实例。
 */
export function bindAppDataReadInstance(
  scope: AppDataReadScope,
  app: Pick<AppRow, 'id' | 'slug' | 'kind' | 'status'>,
): AppDataReadScope {
  if (!scope.guard.allowed) return scope;
  const instance: AppReadTargetInstance = Object.freeze({
    appId: app.id,
    slug: app.slug,
    kind: app.kind,
    status: app.status,
  });
  return makeScope(
    scope.actor,
    { ...scope.target, instance },
    scope.guard,
  );
}
