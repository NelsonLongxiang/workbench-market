/**
 * #266：把逐台授权账本的 `canRead` / `canIssue` 接进读守卫和三条发行入口，**只对照、不裁决**。
 *
 * 放不放行仍然只看现行判定（台令牌、管理员、本机命令行、查看凭证、属主会话、席位签名、MCP 授权）。这里挂在它们的
 * 观测钩子上，拿同一次请求再问一遍账本，按「入口 × 现行结果 × 账本结果 × 原因」计数，第 1 次和每满 100 次打一行日志。
 * 日志和计数不带台名、主体、凭据。
 *
 * 开关 `WM_APP_READ_GRANTS_MODE=off|shadow`，缺省 `off`（不挂钩子）。`enforce` 还没实现，写了拒绝启动。
 * 账本现在没有持久化来源，开了 shadow 看到的是「按账本会被拒」的分布。
 */
import { AppReadGrantLedger, evaluateCanIssue, evaluateCanRead, type AccessDecision, type AppInstanceAnchor, type VerifiedPrincipalSnapshot } from './app-read-grants.ts';
import type { AppDataReadScope } from './app-data-read-scope.ts';
import type { IssuanceScope } from './issuance-read-scope.ts';
import { defineConfig } from './config.ts';
import type { AppRow } from './db.ts';

export type AppReadGrantsMode = 'off' | 'shadow';

export const Config = defineConfig((env): { mode: AppReadGrantsMode } => {
  const v = (env.WM_APP_READ_GRANTS_MODE ?? '').trim();
  if (v === '' || v === 'off') return { mode: 'off' };
  if (v === 'shadow') return { mode: 'shadow' };
  throw new Error(`WM_APP_READ_GRANTS_MODE 只能是 off 或 shadow（缺省 off；enforce 还没实现），现在是 ${JSON.stringify(v)}`);
});

type AnchorSource = Pick<AppRow, 'id' | 'slug' | 'status' | 'created_at'>;

export interface AppReadGrantsShadow {
  /** 读守卫的观测钩子。app 是原守卫放行后查到的台；被拒的请求没有 */
  read(scope: AppDataReadScope, app?: AnchorSource): void;
  /** 发行入口的观测钩子。只看「发」，不看「撤」。app 只有绑台的发行（附件下载票）才有 */
  issuance(scope: IssuanceScope, app?: AnchorSource): void;
  counts(): Record<string, number>;
}

/** 账本只认已核验的人主体；别的调用方（台令牌、席位、MCP 会话、匿名）一律当没有主体 */
function personOf(actor: { kind: string; principal: string | null; verified: boolean }): VerifiedPrincipalSnapshot | null {
  return actor.kind === 'principal' && actor.verified && actor.principal ? { id: actor.principal, kind: 'person', status: 'active' } : null;
}

function anchorOf(app: AnchorSource | undefined): AppInstanceAnchor | null {
  return app ? { appId: app.id, appCreatedAt: app.created_at, slug: app.slug, status: app.status } : null;
}

export function createAppReadGrantsShadow(opts: { ledger: AppReadGrantLedger; log?: (line: string) => void }): AppReadGrantsShadow {
  const { ledger } = opts;
  const log = opts.log ?? ((line: string) => console.warn(line));
  const counts = new Map<string, number>();

  function note(entry: string, current: 'allow' | 'deny', grants: 'allow' | 'deny' | 'error', reason: string): void {
    const key = `${entry}|${current}|${grants}|${reason}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (n === 1 || n % 100 === 0) {
      log(JSON.stringify({ source: 'app-read-grants', event: 'shadow', entry, current, grants, reason, count: n, at: new Date().toISOString() }));
    }
  }

  /** 对照出任何错都不能碰到原请求：钩子就在放行路径上，抛出去会变成 500 */
  function compare(entry: string, allowed: boolean, ask: () => AccessDecision): void {
    const current = allowed ? 'allow' : 'deny';
    try {
      const d = ask();
      note(entry, current, d.allowed ? 'allow' : 'deny', d.reason);
    } catch {
      try { note(entry, current, 'error', 'shadow_failed'); } catch { /* 连日志都写不出也照常放过 */ }
    }
  }

  return {
    read(scope, app) {
      // 放行了但台没查到（404）：没有可问的实例，不计
      if (scope.guard.allowed && !app) return;
      compare(scope.target.action, scope.guard.allowed, () => evaluateCanRead({
        ledger,
        principal: personOf(scope.actor),
        instance: anchorOf(app),
        action: scope.target.action,
        recordAudit: false, // 账本的审计在内存里只增不减，对照不写
      }));
    },
    issuance(scope, app) {
      const action = scope.target.action;
      if (action !== 'personal-token.issue' && action !== 'seat-token.exchange' && action !== 'download-ticket.issue') return;
      const download = action === 'download-ticket.issue';
      compare(action, scope.verdict.allowed, () => evaluateCanIssue({
        ledger,
        principal: personOf(scope.actor),
        // 个人令牌和席位令牌不绑某一个台：没有实例可给，账本按缺实例拒
        instance: download ? anchorOf(app) : null,
        issueAction: download ? 'app-dl-ticket.issue' : action,
        targetReadActions: download ? ['app-data.download'] : [],
        recordAudit: false,
      }));
    },
    counts: () => Object.fromEntries(counts),
  };
}
