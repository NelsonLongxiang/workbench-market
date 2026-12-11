/**
 * 市场页确认节点决策卡（#1107 A 片）。
 *   POST /api/a2a/decision-cards/decide  同源登录的人选一个选项：属主确认总工、观察者的卡，本人确认自己助理的卡。写请求总门对这一条放行，认人、判能不能在这里和服务里。
 *   POST /api/a2a/decision-cards/pair    给一个对端配对决卡委托（管理面 + 属主）；节点属主在节点上确认短码。
 * 管理口令、系统管理员、个人令牌、本机命令行都不能代人决卡：决卡只认请求里的登录凭据认出的人。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { HttpError } from '../errors.ts';
import { actorPrincipal, requestPerson } from '../request-person.ts';
import { browserMarked, rawLoopback } from '../surfaces.ts';
import { teamKey } from '../services/a2a-decision-cards.ts';
import type { GrantService } from '../services/grant.ts';
import { DECISION_NOTE_MAX, type NodeDecisionService } from '../services/node-decisions.ts';

export type NodeDecisionRouteDeps = {
  markAdmin: (req: express.Request) => Promise<void>;
  adminGuard: (req: express.Request, res: express.Response) => boolean;
  adminActor: (req: express.Request) => string;
  crossOriginDenied: (req: express.Request) => boolean;
};

function str(v: unknown, name: string, re: RegExp, max: number): string {
  if (typeof v !== 'string' || v.length > max || !re.test(v)) throw new HttpError(400, `${name} 写法不对`, { code: `${name}_invalid` });
  return v;
}
const bodyOf = (req: express.Request): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

export function registerNodeDecisionRoutes(app: HttpService, deps: NodeDecisionRouteDeps): void {
  const route = (fn: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler =>
    (req, res, next) => { fn(req, res).catch(next); };
  const decisions = () => svc<NodeDecisionService>('nodeDecisions');
  const reply = (res: express.Response, result: { ok: boolean; status?: number }) =>
    res.status(result.ok ? 200 : result.status ?? 502).json(result);
  function surface(req: express.Request, res: express.Response): boolean {
    res.set('Cache-Control', 'private, no-store');
    if (!deps.crossOriginDenied(req)) return true;
    res.status(403).json({ error: 'node_decision_cross_origin_denied' });
    return false;
  }

  app.post('/api/a2a/decision-cards/decide', { action: 'a2a.decision-card-decide', kind: 'decide', statusNotVerdict: '只认同源登录的本人：属主，或卡出自自己的助理；节点也会拒绝' }, route(async (req, res) => {
    if (!surface(req, res)) return;
    const { principal } = await requestPerson(req);
    if (!principal) return res.status(401).json({ error: 'node_decision_login_required' });
    const body = bodyOf(req);
    const team = teamKey(str(body.team, 'team', /^\S.*$/, 200));
    if (!team) throw new HttpError(400, 'team 写法不对', { code: 'team_invalid' });
    if (typeof body.rev !== 'number' || !Number.isSafeInteger(body.rev) || body.rev < 1) throw new HttpError(400, 'rev 写法不对', { code: 'rev_invalid' });
    const ref = {
      key_fingerprint: str(body.key_fingerprint, 'key_fingerprint', /^sha256:[0-9a-f]{64}$/, 71),
      team, card_id: str(body.card_id, 'card_id', /^[A-Za-z0-9._:-]{1,64}$/, 64), rev: body.rev,
    };
    const option = str(body.option, 'option', /^[\s\S]+$/, 300);
    const note = body.note === undefined ? '' : str(body.note, 'note', /^[\s\S]*$/, DECISION_NOTE_MAX).trim();
    return reply(res, await decisions().decide(principal, ref, option, note));
  }));

  app.post('/api/a2a/decision-cards/pair', { action: 'a2a.decision-card-pair', kind: 'admin', statusNotVerdict: '由路由判市场属主，并核当前对端登记与配对状态' }, route(async (req, res) => {
    if (!surface(req, res)) return;
    // 和席位会话配对同一个口径：本机命令行，或过了管理员门且认得出是属主的人
    let by = 'cli';
    if (browserMarked(req) || !rawLoopback(req)) {
      await deps.markAdmin(req);
      if (!deps.adminGuard(req, res)) return;
      by = deps.adminActor(req);
      if (!svc<GrantService>('grants').isOwner(actorPrincipal(by))) return res.status(403).json({ error: 'node_decision_owner_required' });
    }
    const body = bodyOf(req);
    if (body.action === 'start') return reply(res, await decisions().startPairing(str(body.peer_id, 'peer_id', /^peer_[0-9a-f]+$/, 64), by));
    if (body.action === 'poll') return reply(res, await decisions().pollPairing(str(body.handle, 'handle', /^[0-9a-f-]{36}$/, 36), by));
    throw new HttpError(400, '未知配对操作', { code: 'node_decision_pair_action_invalid' });
  }));
}
