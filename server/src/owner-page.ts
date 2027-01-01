/**
 * 只给市场属主的几页（会话、聊天室）的接口共用的：认人、核参数、认「亲手点的」、报上是哪个浏览器。
 * 只认请求里的登录凭据认出的本人：管理口令、本机命令行、个人令牌都不是人。是不是属主在服务里判，等过节点之后再判一次。
 * 写请求照旧先过写请求总门（属主本来就是管理员），不进它的放行单。
 * 地址都在 /api/node-sessions 底下：浏览器的编号（owner-browser.ts）只跟着这个路径回来。
 */
import type express from 'express';
import { pipeline } from 'node:stream/promises';
import { svc } from './context.ts';
import { HttpError } from './errors.ts';
import { ownerBrowser } from './owner-browser.ts';
import { requestPerson } from './request-person.ts';
import { isSessionId, type NodeSessionService } from './services/node-sessions.ts';
import { ownWords, type Browser } from './services/owner-voice.ts';
import type { FileFlow } from './services/session-files.ts';

export const JUDGED_HERE = '由服务判市场属主，并核节点登记和配对；节点也会拒绝';

/** 文件的字节边收边给。给到一半出了岔子就断开：长度早就写在头里了，浏览器知道没给全 */
async function give(req: express.Request, res: express.Response, { headers, flow, cancel }: FileFlow): Promise<void> {
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { cancel(); res.end(); return; }
  await pipeline(flow, res).catch(() => undefined);
}

export type OwnerRoute = (fn: (req: express.Request, person: string, res: express.Response) => Promise<{ ok: boolean; status?: number } | FileFlow>) => express.RequestHandler;
/** 认人：不是同源、没登录的在这里就回掉 */
export const ownerRoute = (crossOriginDenied: (req: express.Request) => boolean): OwnerRoute => (fn) =>
  (req, res, next) => { void (async () => {
    res.set('Cache-Control', 'private, no-store');
    if (crossOriginDenied(req)) return res.status(403).json({ error: 'node_session_cross_origin_denied' });
    const { principal } = await requestPerson(req);
    if (!principal) return res.status(401).json({ error: 'node_session_login_required' });
    const result = await fn(req, principal, res);
    if ('flow' in result) return give(req, res, result);
    return res.status(result.ok ? 200 : result.status ?? 502).json(result);
  })().catch(next); };

export const str = (v: unknown, name: string, re: RegExp, max: number): string => {
  if (typeof v !== 'string' || v.length > max || !re.test(v)) throw new HttpError(400, `${name} 写法不对`, { code: `${name}_invalid` });
  return v;
};
export const page = (v: unknown, name: string, min: number, max: number): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(str(v, name, /^[0-9]+$/, 15));
  if (n < min || n > max) throw new HttpError(400, `${name} 超出范围`, { code: `${name}_invalid` });
  return n;
};
export const nodeOf = (v: unknown) => str(v, 'node', /^peer_[0-9a-f]+$/, 64);
export const sessionOf = (v: unknown): string => { if (!isSessionId(v)) throw new HttpError(400, 'session 写法不对', { code: 'session_invalid' }); return v; };
export const requestOf = (v: unknown) => str(v, 'request_id', /^[A-Za-z0-9._:-]{1,64}$/, 64);
export const saidOf = (v: unknown) => str(v, 'said', /^[A-Za-z0-9._:-]{1,64}$/, 64);
export const bodyOf = (req: express.Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

/** 在别的电脑上办事要报上是哪个浏览器。编号只给核过的属主本人 */
export const browserOf = (req: express.Request, person: string): Browser | undefined => ('ok' in svc<NodeSessionService>('nodeSessions').permit(person) ? undefined : ownerBrowser(req, req.res!, person));
/** 说话、开会话、批它要做的一步、答它问的题：没标着亲手点的不往下走 */
export const byHand = (req: express.Request, body: Record<string, unknown>, what: string): void => {
  if (!ownWords(body, req.headers.origin)) throw new HttpError(403, `${what}只认市场属主本人在页面上亲手点`, { code: 'owner_voice_by_hand' });
};
