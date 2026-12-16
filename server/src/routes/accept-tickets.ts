/**
 * 验收一次性票据（#1582）的两条路由 + 回跳页，全部在 WM_ACCEPT_TICKETS 开关后（缺省 off；关着时每条回 404）。
 *
 * 路由登记的动作只进动作清单、不决定放不放行（和本仓库其他路由同一约定）：两条写路由登记 accept-decide，回跳页登记 accept-request；
 * 每次请求实际核哪个动作看 kind（decide → accept-decide，request → accept-request），所以两个动作仍能分给不同的人。
 *
 * - POST /api/bench-views/:bench/accept-tickets  签票：登录的市场页（同源 + 登录，管理口令不认），先核本人有对应动作的权限，
 *   请求体 { view, version, kind: 'decide' | 'request', items: [{ round, fingerprint, decision?, reason? }] }，返回 { ticket, expiresAt }。
 * - POST /api/bench-views/:bench/accept-redeem  认票：托管应用服务端 { ticket }。凭票兑付，票里是签票本人；
 *   逐项再核签票人此刻的权限、轮次状态和指纹，写入人记签票本人。
 * - GET  /accept-handoff  回跳：登录后自动签票再回跳 return?ticket=，不弹确认。return 只认台上登记过的托管应用来源（白名单）。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { identity } from '../identity.ts';
import { browserMarked, originIsThisSurface, rawLoopback } from '../surfaces.ts';
import { everywhere, within } from '../services/bench-access.ts';
import { getBench, type BenchEntry } from '../services/bench-registry.ts';
import { personalTokenOf } from './owner-personal-tokens.ts';
import type { JudgedActor } from '../judgment.ts';
import {
  ACCEPT_TICKET_TTL_MS, AcceptError, acceptErrorHttp, applyAcceptTicket, issueAcceptTicket, parseAcceptItems, parseViewRef, peekAcceptTicket, takeAcceptTicket,
  type AcceptKind, type AcceptTicketItem,
} from '../accept-tickets.ts';

export const ACCEPT_ACTION: Record<AcceptKind, string> = { decide: 'bench-store.accept-decide', request: 'bench-store.accept-request' };

export type AcceptTicketRouteDeps = {
  on: boolean;
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => unknown;
  /** 这个台允许回跳到的托管应用来源（协议 + 主机 + 端口），没登记是空数组 */
  returnOrigins: (bench: string) => string[];
};

export function registerAcceptTicketRoutes(app: HttpService, deps: AcceptTicketRouteDeps): void {
  const principals = () => svc<{ get(id: string): { id: string; kind: string; status: string; owner: unknown } | null }>('principals');
  const resolve = identity().cachedResolver({ ttlMs: 60_000, max: 1000 });

  /** 只认登录主体（管理口令、本机命令行、本机页面都不认：票据要以本人身份走） */
  async function actorOf(req: express.Request): Promise<JudgedActor | null> {
    const token = personalTokenOf(req);
    const p = token ? principals().get(token.principal) : null;
    if (p) return { type: 'principal', id: p.id, kind: p.kind, status: p.status, owner: p.owner } as JudgedActor;
    const cookie = String(req.headers.cookie ?? '');
    if (!cookie) return null;
    let who: { ok: boolean; viewer?: { sub?: unknown } };
    try { who = await resolve(cookie) as typeof who; } catch { who = { ok: false }; }
    const id = who.ok && typeof who.viewer?.sub === 'string' ? who.viewer.sub : '';
    const byCookie = id ? principals().get(id) : null;
    return byCookie ? { type: 'principal', id: byCookie.id, kind: byCookie.kind, status: byCookie.status, owner: byCookie.owner } as JudgedActor : null;
  }
  const may = (actor: JudgedActor, action: string, bench: BenchEntry | null): boolean =>
    actor.type === 'principal' && everywhere(actor, action) || (actor.type === 'principal' && within(actor, action, bench));
  const sameSite = (req: express.Request): boolean => {
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origin) return true; // 同源表单/导航可以不带 Origin；跨站由 sec-fetch-site 和下面兜住
    try { return new URL(origin).host === String(req.headers.host ?? ''); } catch { return false; }
  };

  const reject = (res: express.Response, e: unknown): void => {
    if (e instanceof AcceptError) { res.status(acceptErrorHttp(e.code)).json({ error: `accept_${e.code}`, message: e.message }); return; }
    throw e;
  };

  // —— 签票 ——
  app.post('/api/bench-views/:bench/accept-tickets', { action: 'bench-store.accept-decide', kind: 'decide', statusNotVerdict: '放不放行由票据路由自己判：同源 + 登录主体 + 对应动作的权限；开关关着 404' }, deps.wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'accept_tickets_off' });
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && !originIsThisSurface(req, true) && !sameSite(req))) return res.status(403).json({ error: 'accept_cross_origin_denied' });
    const actor = await actorOf(req);
    if (!actor) return res.status(401).json({ error: 'login_required' });
    const body = req.body;
    const kind = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).kind : undefined;
    if (kind !== 'decide' && kind !== 'request') return res.status(400).json({ error: 'accept_invalid', message: 'kind 须为 decide 或 request' });
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    // 签票前先核本人有没有对应动作的权限（decide → accept-decide，request → accept-request）
    if (!may(actor, ACCEPT_ACTION[kind], bench)) return res.status(403).json({ error: 'accept_forbidden' });
    try {
      const items = parseAcceptItems(body, kind);
      const { view, version } = parseViewRef((body as Record<string, unknown>).view, (body as Record<string, unknown>).version);
      const issued = issueAcceptTicket({ issuedBy: actor.id, bench: bench.slug, benchCreatedAt: bench.created_at, view, version, kind, items });
      if (!issued) return res.status(429).json({ error: 'accept_ticket_limit', message: '未用的验收票太多，稍后再试' });
      return res.json({ ticket: issued.ticket, ticket_ref: issued.ref, expiresAt: issued.expires_at, ttl_ms: ACCEPT_TICKET_TTL_MS });
    } catch (e) { reject(res, e); }
  }));

  // —— 认票 ——
  app.post('/api/bench-views/:bench/accept-redeem', { action: 'bench-store.accept-decide', kind: 'decide', statusNotVerdict: '凭票兑付：票里是签票本人；逐项再核签票人此刻的权限、轮次与指纹；开关关着 404' }, deps.wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'accept_tickets_off' });
    res.set('Cache-Control', 'private, no-store');
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    // 先按票面查票（不烧），拿到签票人、kind 和各项，再核绑定
    const t = peekAcceptTicket(body.ticket);
    if (!t || t.bench !== bench.slug || t.benchCreatedAt !== bench.created_at) return res.status(401).json({ error: 'accept_ticket_invalid' });
      const taken = takeAcceptTicket(body.ticket, { bench: bench.slug, benchCreatedAt: bench.created_at, view: t.view, version: t.version, kind: t.kind, items: t.items });
    if (!taken) return res.status(401).json({ error: 'accept_ticket_invalid' });
    const actor = principals().get(taken.issuedBy);
    const judgee: JudgedActor | null = actor ? { type: 'principal', id: actor.id, kind: actor.kind, status: actor.status, owner: actor.owner } as JudgedActor : null;
    const allowed = (p: string): boolean => p === taken.issuedBy && !!judgee && may(judgee, ACCEPT_ACTION[taken.kind], bench);
    const out = applyAcceptTicket({ issuedBy: taken.issuedBy, bench: taken.bench, view: taken.view, kind: taken.kind, items: taken.items }, Date.now(), allowed);
    return res.json({ ticket_ref: taken.ref, kind: taken.kind, results: out });
  }));

  // —— 回跳 ——
  app.get('/accept-handoff', { action: 'bench-store.accept-request', kind: 'write', statusNotVerdict: '回跳页：登录后自动签票再回跳 return?ticket=；return 只认台上登记过的托管应用来源；开关关着 404' }, deps.wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'accept_tickets_off' });
    const q = req.query as Record<string, unknown>;
    const bench = typeof q.bench === 'string' ? getBench(q.bench) : null;
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    const ret = typeof q.return === 'string' ? q.return : '';
    let origin = '';
    try { origin = new URL(ret).origin; } catch { return res.status(400).json({ error: 'accept_return_invalid' }); }
    if (!deps.returnOrigins(bench.slug).includes(origin)) return res.status(403).json({ error: 'accept_return_origin_denied' });
    const actor = await actorOf(req);
    if (!actor) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl ?? req.url)}`);
    let items: AcceptTicketItem[];
    try { items = JSON.parse(String(q.items ?? 'null')) as AcceptTicketItem[]; } catch { return res.status(400).json({ error: 'accept_items_invalid' }); }
    const kind: AcceptKind | undefined = q.kind === 'decide' || q.kind === 'request' ? q.kind : undefined;
    if (!kind || !may(actor, ACCEPT_ACTION[kind], bench)) return res.status(403).json({ error: 'accept_forbidden' });
    try {
      const parsed = parseAcceptItems({ kind, items }, kind);
      const { view, version } = parseViewRef(q.view, Number(q.version));
      const issued = issueAcceptTicket({ issuedBy: actor.id, bench: bench.slug, benchCreatedAt: bench.created_at, view, version, kind, items: parsed });
      if (!issued) return res.status(429).json({ error: 'accept_ticket_limit', message: '未用的验收票太多，稍后再试' });
      const back = new URL(ret);
      back.searchParams.set('ticket', issued.ticket);
      return res.redirect(302, back.toString());
    } catch (e) { return reject(res, e); }
  }));
}