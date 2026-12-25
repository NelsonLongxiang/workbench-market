/**
 * 属主的会话页（只给市场属主）。
 *   GET  /api/node-sessions                       登记着的节点，和接没接通
 *   GET  /api/node-sessions?node=<节点>           这个节点上的会话。一个节点一个请求，哪台没应答不拖住别的
 *   GET  /api/node-sessions/messages?node&session&before&limit&chars&steps   一个会话的最近过程，往前翻页；steps=none 只要两边说的话
 *   POST /api/node-sessions/messages              说一句（steer 插进当前轮 / queue 排到下一轮；own 是本人在页面上亲手发的）或停当前轮（stop）
 *   POST /api/node-sessions/pair                  给一个节点配一份单独的委托（use：voice 是属主本人的话），start 出配对码，节点上批准以后 poll 领
 * 只认请求里的登录凭据认出的本人：管理口令、本机命令行、个人令牌都不是人。是不是属主在服务里判，等过节点之后再判一次。
 * 写请求照旧先过写请求总门（属主本来就是管理员），不进它的放行单。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { HttpError } from '../errors.ts';
import { requestPerson } from '../request-person.ts';
import type { NodeSessionService } from '../services/node-sessions.ts';
import { ownWords, type OwnerVoiceService } from '../services/owner-voice.ts';
import { SESSION_ID } from '../services/seat-sessions.ts';
import { MAX_PLACE } from '../services/session-page.ts';

/** 别家 harness 报来的会话：前面是哪一家 */
const REPORTED_ID = /^[a-z0-9][a-z0-9-]{0,31}:[A-Za-z0-9._:-]{1,128}$/;

const JUDGED_HERE = '由服务判市场属主，并核节点登记和配对；节点也会拒绝';

export function registerNodeSessionRoutes(app: HttpService, crossOriginDenied: (req: express.Request) => boolean): void {
  const sessions = () => svc<NodeSessionService>('nodeSessions');
  /** 认人：不是同源、没登录的在这里就回掉 */
  const route = (fn: (req: express.Request, person: string) => Promise<{ ok: boolean; status?: number }>): express.RequestHandler =>
    (req, res, next) => { void (async () => {
      res.set('Cache-Control', 'private, no-store');
      if (crossOriginDenied(req)) return res.status(403).json({ error: 'node_session_cross_origin_denied' });
      const { principal } = await requestPerson(req);
      if (!principal) return res.status(401).json({ error: 'node_session_login_required' });
      const result = await fn(req, principal);
      return res.status(result.ok ? 200 : result.status ?? 502).json(result);
    })().catch(next); };
  const str = (v: unknown, name: string, re: RegExp, max: number): string => {
    if (typeof v !== 'string' || v.length > max || !re.test(v)) throw new HttpError(400, `${name} 写法不对`, { code: `${name}_invalid` });
    return v;
  };
  const page = (v: unknown, name: string, min: number, max: number): number | undefined => {
    if (v === undefined) return undefined;
    const n = Number(str(v, name, /^[0-9]+$/, 15));
    if (n < min || n > max) throw new HttpError(400, `${name} 超出范围`, { code: `${name}_invalid` });
    return n;
  };
  const nodeOf = (v: unknown) => str(v, 'node', /^peer_[0-9a-f]+$/, 64);
  // 能不能翻看、说话，由节点说了算；这里只管编号写得对不对
  const sessionOf = (v: unknown) => str(v, 'session', SESSION_ID.test(String(v)) ? SESSION_ID : REPORTED_ID, 161);
  const saidOnly = (v: unknown) => v !== undefined && str(v, 'steps', /^none$/, 4) === 'none';
  const bodyOf = (req: express.Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  app.get('/api/node-sessions', { action: 'node-session.list', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => (
    req.query.node === undefined ? sessions().nodes(person) : sessions().sessions(person, nodeOf(req.query.node)))));

  app.get('/api/node-sessions/messages', { action: 'node-session.read', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => (
    sessions().act(person, nodeOf(req.query.node), sessionOf(req.query.session), { kind: 'read', said: saidOnly(req.query.steps), steps: true, page: {
      before: page(req.query.before, 'before', 0, MAX_PLACE),
      limit: page(req.query.limit, 'limit', 1, 100),
      chars: page(req.query.chars, 'chars', 1, 4000),
    } }))));

  app.post('/api/node-sessions/messages', { action: 'node-session.write', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session);
    const requestId = str(body.request_id, 'request_id', /^[A-Za-z0-9._:-]{1,64}$/, 64);
    if (body.action === 'stop') return sessions().act(person, node, session, { kind: 'stop', requestId });
    if (body.action !== 'steer' && body.action !== 'queue') throw new HttpError(400, '未知会话操作', { code: 'node_session_action_invalid' });
    if (typeof body.text !== 'string' || !body.text.trim() || [...body.text].length > 8000) {
      throw new HttpError(400, '要说的话须为 1 到 8000 字', { code: 'node_session_text_invalid' });
    }
    return sessions().act(person, node, session, { kind: body.action, text: body.text, requestId, own: ownWords(body, req.headers.origin) });
  }));

  // 配的是谁就只认谁，所以只收登录着的本人，管理口令和本机命令行都不行
  app.post('/api/node-sessions/pair', { action: 'node-session.pair', kind: 'admin', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req);
    str(body.use, 'use', /^voice$/, 5);
    const voice = svc<OwnerVoiceService>('ownerVoice');
    if (body.action === 'start') return voice.startPairing(nodeOf(body.node), person);
    if (body.action === 'poll') return voice.pollPairing(str(body.handle, 'handle', /^[0-9a-f-]{36}$/, 36), person);
    throw new HttpError(400, '未知配对操作', { code: 'node_session_pair_action_invalid' });
  }));
}
