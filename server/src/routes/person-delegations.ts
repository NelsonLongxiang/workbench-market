/**
 * 按人代办委托的对外面（#1107 B-3 第三片的最小一部分）：本人签、列、撤自己的委托，都在 /api/person/delegations 下面。
 *
 * 只认「本人」：认人走 requestPerson（登录会话 cookie 认出来的启用的人），认不出 401。
 * 不认口令、不认本机命令行、不认席位会话令牌——那些都不是「人」，签委托是人的事。
 * 跨站的请求一律 403（crossOriginDenied，与 work-items、grant 等邻居同一个判定；预审必改项）。
 *
 * 这一片不含令牌语义：助理拿什么凭据来调市场（令牌形态、有效期、一次性）是属主裁决项，属 #1107 的下一片。
 * 这里签出来的委托只落库；判定层（judgeDelegatedAction）早已就位，等令牌那一片接上才有执行方。
 *
 *   GET    /api/person/delegations       列自己的（含已撤/已过期的，带 status 供页面区分）
 *   POST   /api/person/delegations       签一份（字段 seat / scopes / benches / expires_in_days，校验在服务层）
 *   DELETE /api/person/delegations/:id   撤自己的；别人的一律 404，不泄露存在与否
 *
 * 逻辑都在 services/person-delegations.ts，这里只是路由。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { requestPerson } from '../request-person.ts';
import { issuePersonDelegation, listPersonDelegations, revokePersonDelegation, effectiveDelegation, DELEGATION_LIMITS, DELEGABLE_SCOPES, type PersonDelegation } from '../services/person-delegations.ts';
import { HttpError } from '../errors.ts';

/** 从 index.ts 传进来的：异步处理函数的包装；跨站判定（与邻居路由同一个函数）。 */
export interface PersonDelegationRouteDeps {
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => express.RequestHandler;
  crossOriginDenied: (req: express.Request) => boolean;
}

/** 页面要看的：这份委托此刻算不算有效，以及无效的原因（和判定层同一个口径，不另写一份） */
function viewOf(d: PersonDelegation, now: number): Record<string, unknown> {
  const live = effectiveDelegation(d.id, now);
  return { ...d, status: live.ok ? 'active' : live.reason };
}

export function registerPersonDelegationRoutes(app: HttpService, deps: PersonDelegationRouteDeps): void {
  const { wrap } = deps;

  /** 跨站判定：带本人 cookie、Origin 是外站、sec-fetch-site: cross-site 的请求一律 403（预审必改）。
   *  列也要问——和 work-items 一致；在认人之前问，不认人也不泄露任何东西 */
  const crossSite = (req: express.Request, res: express.Response): boolean => {
    if (deps.crossOriginDenied(req)) {
      res.status(403).json({ error: 'person_delegations_cross_origin_denied', message: '跨站请求被拒：请在市场的页面里操作代办委托。' });
      return true;
    }
    return false;
  };

  /** 认人：认不出就往 401 写并返回 null。组里每条都先过这一关 */
  const personOf = async (req: express.Request, res: express.Response): Promise<string | null> => {
    const { principal } = await requestPerson(req);
    if (!principal) {
      res.status(401).json({ error: 'person_delegation_login_required', message: '请先登录后再管理你的代办委托。' });
      return null;
    }
    return principal;
  };

  app.get('/api/person/delegations', { action: 'person-delegations.list', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    if (crossSite(req, res)) return;
    const principal = await personOf(req, res);
    if (!principal) return;
    const now = Date.now();
    res.json({
      delegations: listPersonDelegations(principal).map((d) => viewOf(d, now)),
      limits: DELEGATION_LIMITS,
      scopes: Object.keys(DELEGABLE_SCOPES),
    });
  }));

  app.post('/api/person/delegations', { action: 'person-delegations.issue', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    if (crossSite(req, res)) return;
    const principal = await personOf(req, res);
    if (!principal) return;
    // 校验、上限、留痕都在服务层（issuePersonDelegation 会抛带状态码的 HttpError）
    const d = issuePersonDelegation(principal, req.body ?? {}, Date.now());
    res.status(201).json(viewOf(d, Date.now()));
  }));

  app.delete('/api/person/delegations/:id', { action: 'person-delegations.revoke', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    if (crossSite(req, res)) return;
    const principal = await personOf(req, res);
    if (!principal) return;
    const id = String(req.params.id ?? '');
    // 别人的委托按撤不到处理（服务层按 principal_id 过滤），对外一律 404：不让人探出这个 id 存不存在
    if (!revokePersonDelegation(principal, id, Date.now())) {
      throw new HttpError(404, '没有这条委托，或它已经被撤销', { error: 'person_delegation_not_found' });
    }
    res.json({ ok: true, id });
  }));
}