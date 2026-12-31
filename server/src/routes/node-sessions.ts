/**
 * 属主的会话页（只给市场属主）。
 *   GET  /api/node-sessions                       登记着的节点，和接没接通
 *   GET  /api/node-sessions?node=<节点>           这个节点上的会话。一个节点一个请求，哪台没应答不拖住别的
 *   GET  /api/node-sessions/held                  从这个浏览器说的、还没进去的几句，各在哪个会话（只有编号，不去问那台）；市场的页面照它来送（deliver）
 *   GET  /api/node-sessions/machines              各台机器最近采样与近 24 小时 CPU/内存走势（保留 7 天，只给市场属主）
 *   GET  /api/node-sessions/schedules?node=<节点>  这台上设了哪些定时：在用还是停着、上次下次几时、送进哪个会话（services/node-schedules.ts）。只看，没有开关
 *   GET  /api/node-sessions/messages?node&session&before&after&limit&chars&skip&steps   一个会话的最近过程，before 往前翻页，after 只要那一件之后的；steps=none 只要两边说的话；skip 每段文字从第几个字给起，和 before 一起用，长的一段一段读全
 *   POST /api/node-sessions/messages              说一句（steer 插进当前轮 / queue 排到下一轮；own 是本人在页面上亲手发的，别的电脑上开着的窗口只收这种；draft 是照哪份草稿发的）或停当前轮（stop）；撤回排着的一句（recall）；会话空下来了，把排着的一句送进去（deliver，services/session-deliver.ts：只报编号，送的是市场自己记着的原文；own 是他点了「还要」）
 *   GET  /api/node-sessions/drafts                智能体放给他的：拟好、等他发的话，请他办的事（services/session-drafts.ts）
 *   POST /api/node-sessions/drafts                点了请他办的事里的一个回答（pick，answer 是第几个，从 0 数），不用了（drop），或者点错了要回来（back）
 *   GET  /api/node-sessions/says?before           智能体用自己的名字对会话说过的话（services/session-agents.ts），新的在前
 *   GET  /api/node-sessions/open?node=<节点>      经这个节点能在哪开会话：它自己的工作区，别的电脑放行的文件夹、最近关掉的会话（services/session-open.ts）
 *   POST /api/node-sessions/open                  开一个，或者把关掉的一个接着用。只收本人在页面上亲手点的，一个 request_id 只开一个
 *   POST /api/node-sessions/permits               答一个会话停下来问的：动手前问的那一步选一个（option，从网页上开的会话才有），让他选的几题一题一份（answers）。也只收亲手点的
 *   GET  /api/node-sessions/model?node&session    一个会话现在用哪个模型、能换成哪几个（services/session-model.ts）
 *   POST /api/node-sessions/model                 换一个。只收本人在页面上亲手点的
 *   GET  /api/node-sessions/reset?node&session    一个会话现在能不能原地重置、会动到什么，上一次重置到哪一步了（services/session-reset.ts）
 *   POST /api/node-sessions/reset                 重置它：清空记录，留最近几轮的交接。只收本人在页面上亲手点的，一个 request_id 只重置一次；有话排着的要写 queue：keep 放回去，drop 撤掉
 *   POST /api/node-sessions/rename                给会话改名（services/session-rename.ts）。只收本人在页面上亲手点的，一个 request_id 只改一次
 *   POST /api/node-sessions/watch                 开关会话的「帮我盯」（services/session-watches.ts）。只收市场属主本人在页面上亲手点的
 *   GET  /api/node-sessions/watch-rounds          看「帮我盯」替属主加轮数的记录（services/session-watches.ts），新的在前
 *   POST /api/node-sessions/lets                  让指定的那个智能体可以对一个窗口说话的开关（services/session-lets.ts）。只收市场属主本人在页面上亲手点的，关了当场就算
 *   GET  /api/node-sessions/files?node&session&path&at   会话那台电脑上的一个路径是什么：文件夹列名字，文件给大小和时间（services/session-files.ts）
 *   GET  /api/node-sessions/file?node&session&path&at    一个文件的字节，一律按附件给
 *   POST /api/node-sessions/pair                  给一个节点配一份委托（use：voice 是属主本人的话，hands 是他亲手办的几样：说话、换模型、重置，deputy 是帮我盯替属主加轮数，files 是看会话文件夹里的文件，handed 再加上会话亲手交给他的，sessions 是看会话、替人说话那一份），start 出要对的短码和去哪点，节点上点过「允许」以后 poll 领
 * 只认请求里的登录凭据认出的本人：管理口令、本机命令行、个人令牌都不是人。是不是属主在服务里判，等过节点之后再判一次。
 * 写请求照旧先过写请求总门（属主本来就是管理员），不进它的放行单。
 */
import type express from 'express';
import { pipeline } from 'node:stream/promises';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { HttpError } from '../errors.ts';
import { requestPerson } from '../request-person.ts';
import { isSessionId, type NodeSessionService } from '../services/node-sessions.ts';
import { SESSION_ID } from '../services/seat-sessions.ts';
import type { SessionAgentService } from '../services/session-agents.ts';
import type { SessionDraftService } from '../services/session-drafts.ts';
import { answersOf, openWhat, type SessionOpenService } from '../services/session-open.ts';
import { modelChoice, type SessionModelService } from '../services/session-model.ts';
import type { NodeSchedulesService } from '../services/node-schedules.ts';
import { waitingWords, type SessionResetService } from '../services/session-reset.ts';
import { cleanRename, type SessionRenameService } from '../services/session-rename.ts';
import type { SessionDeliverService } from '../services/session-deliver.ts';
import type { SessionLetsService } from '../services/session-lets.ts';
import type { SessionWatchService } from '../services/session-watches.ts';
import type { OwnerHandsService } from '../services/owner-hands.ts';
import type { OwnerDeputyService } from '../services/owner-deputy.ts';
import type { FileFlow, SessionFilesService, SessionHandedService } from '../services/session-files.ts';
import type { NodeDelegateService } from '../services/node-delegate.ts';
import { ownWords, type Browser, type OwnerVoiceService, type OwnWords } from '../services/owner-voice.ts';
import { knownBrowser, ownerBrowser } from '../owner-browser.ts';
import { isFilePath, MAX_PLACE } from '../services/session-page.ts';
import { IMAGE_MAX_BYTES, readRawImageBody, validateImageIds } from '../services/session-images.ts';

const JUDGED_HERE = '由服务判市场属主，并核节点登记和配对；节点也会拒绝';

/** 文件的字节边收边给。给到一半出了岔子就断开：长度早就写在头里了，浏览器知道没给全 */
async function give(req: express.Request, res: express.Response, { headers, flow, cancel }: FileFlow): Promise<void> {
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { cancel(); res.end(); return; }
  await pipeline(flow, res).catch(() => undefined);
}

export function registerNodeSessionRoutes(app: HttpService, crossOriginDenied: (req: express.Request) => boolean): void {
  const sessions = () => svc<NodeSessionService>('nodeSessions'), drafts = () => svc<SessionDraftService>('sessionDrafts'), opening = () => svc<SessionOpenService>('sessionOpen'), models = () => svc<SessionModelService>('sessionModel'), resets = () => svc<SessionResetService>('sessionReset'), renames = () => svc<SessionRenameService>('sessionRename'), files = () => svc<SessionFilesService>('sessionFiles');
  /** 认人：不是同源、没登录的在这里就回掉 */
  const route = (fn: (req: express.Request, person: string, res: express.Response) => Promise<{ ok: boolean; status?: number } | FileFlow>): express.RequestHandler =>
    (req, res, next) => { void (async () => {
      res.set('Cache-Control', 'private, no-store');
      if (crossOriginDenied(req)) return res.status(403).json({ error: 'node_session_cross_origin_denied' });
      const { principal } = await requestPerson(req);
      if (!principal) return res.status(401).json({ error: 'node_session_login_required' });
      const result = await fn(req, principal, res);
      if ('flow' in result) return give(req, res, result);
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
  const sessionOf = (v: unknown): string => { if (!isSessionId(v)) throw new HttpError(400, 'session 写法不对', { code: 'session_invalid' }); return v; };
  const requestOf = (v: unknown) => str(v, 'request_id', /^[A-Za-z0-9._:-]{1,64}$/, 64);
  const draftOf = (v: unknown, name: string) => str(v, name, /^draft_[0-9a-f]{24}$/, 30);
  const saidOnly = (v: unknown) => v !== undefined && str(v, 'steps', /^none$/, 4) === 'none';
  /** 在别的电脑上办事要报上是哪个浏览器。编号只给核过的属主本人 */
  const browserOf = (req: express.Request, person: string): Browser | undefined => ('ok' in sessions().permit(person) ? undefined : ownerBrowser(req, req.res!, person));
  /** 送进别的电脑上的窗口的话才带，用不上的时候不给 */
  const inWindow = (req: express.Request, person: string, session: string, own?: OwnWords): OwnWords | undefined => {
    const browser = own && !SESSION_ID.test(session) ? browserOf(req, person) : undefined;
    return browser ? { ...own, browser } : own;
  };
  /** 开会话、批它要做的一步、答它问的题：没标着亲手点的不往下走 */
  const byHand = (req: express.Request, body: Record<string, unknown>, what: string): void => {
    if (!ownWords(body, req.headers.origin)) throw new HttpError(403, `${what}只认市场属主本人在页面上亲手点`, { code: 'owner_voice_by_hand' });
  };
  const bodyOf = (req: express.Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  app.get('/api/node-sessions', { action: 'node-session.list', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => (
    req.query.node === undefined ? sessions().nodes(person) : sessions().sessions(person, nodeOf(req.query.node)))));

  app.get('/api/node-sessions/held', { action: 'node-session.held', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => svc<SessionDeliverService>('sessionDeliver').waiting(person, knownBrowser(req, person))));

  app.get('/api/node-sessions/machines', { action: 'node-session.machines', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((_req, person) => sessions().machines(person)));

  app.get('/api/node-sessions/schedules', { action: 'node-session.schedules', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => svc<NodeSchedulesService>('nodeSchedules').list(person, nodeOf(req.query.node))));

  app.get('/api/node-sessions/messages', { action: 'node-session.read', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const before = page(req.query.before, 'before', 0, MAX_PLACE), after = page(req.query.after, 'after', 0, MAX_PLACE), skip = page(req.query.skip, 'skip', 0, MAX_PLACE);
    if (before !== undefined && after !== undefined) throw new HttpError(400, 'before 和 after 只能给一个', { code: 'after_invalid' });
    if (skip !== undefined && before === undefined) throw new HttpError(400, 'skip 要和 before 一起给', { code: 'skip_invalid' });
    return sessions().act(person, nodeOf(req.query.node), sessionOf(req.query.session), { kind: 'read', said: saidOnly(req.query.steps), steps: true, files: true, browser: knownBrowser(req, person) ?? null, page: {
      before, after, limit: page(req.query.limit, 'limit', 1, 100), chars: page(req.query.chars, 'chars', 1, 4000), skip,
    } });
  }));

  app.post('/api/node-sessions/messages', { action: 'node-session.write', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session);
    const requestId = requestOf(body.request_id);
    if (body.action === 'stop') return sessions().act(person, node, session, { kind: 'stop', requestId });
    if (body.action === 'recall') {
      const said = str(body.said, 'said', /^[A-Za-z0-9._:-]{1,64}$/, 64);
      byHand(req, body, '撤回消息');
      return sessions().recall(person, node, session, said, requestId, SESSION_ID.test(session) ? undefined : browserOf(req, person));
    }
    if (body.action === 'deliver') {
      const said = str(body.said, 'said', /^[A-Za-z0-9._:-]{1,64}$/, 64);
      // 送的是他亲手发过的话：只认从市场页面上来的
      if (!req.headers.origin) throw new HttpError(403, '排着的话只能由市场页面来送', { code: 'owner_voice_page_required' });
      return svc<SessionDeliverService>('sessionDeliver').deliver(person, node, session, said, browserOf(req, person), !!ownWords(body, req.headers.origin));
    }
    if (body.action !== 'steer' && body.action !== 'queue') throw new HttpError(400, '未知会话操作', { code: 'node_session_action_invalid' });
    const images = validateImageIds(body.images);
    if (images) byHand(req, body, '发图');
    if (typeof body.text !== 'string' || (!images && !body.text.trim()) || [...body.text].length > 8000) {
      throw new HttpError(400, images ? '附言最多 8000 字' : '要说的话须为 1 到 8000 字', { code: 'node_session_text_invalid' });
    }
    const { action, text } = body, own = ownWords(body, req.headers.origin), draft = body.draft === undefined ? undefined : draftOf(body.draft, 'draft');
    if (images && draft) throw new HttpError(400, '草稿不能附带图片发送', { code: 'node_session_images_invalid' });
    const say = () => sessions().act(person, node, session, { kind: action, text, ...(images ? { images } : {}), requestId, own: inWindow(req, person, session, own) });
    return draft ? drafts().send({ id: draft, node, session, text, own: !!own }, person, say) : say();
  }));

  app.post('/api/node-sessions/images', { action: 'node-session.image-upload', kind: 'write', statusNotVerdict: JUDGED_HERE }, route(async (req, person) => {
    if (!req.headers.origin) throw new HttpError(403, '发图只能从市场页面上点', { code: 'owner_voice_page_required' });
    const denied = sessions().permit(person);
    if ('ok' in denied) { req.resume(); return denied; }
    const node = nodeOf(req.query.node), session = sessionOf(req.query.session), requestId = requestOf(req.query.request_id);
    const raw = await readRawImageBody(req, IMAGE_MAX_BYTES);
    if (!raw.ok) return raw;
    return sessions().uploadImage(person, node, session, requestId, raw.data);
  }));

  app.get('/api/node-sessions/drafts', { action: 'node-session.draft-list', kind: 'read', statusNotVerdict: JUDGED_HERE }, route(async (_req, person) => {
    const no = sessions().permit(person);
    return 'ok' in no ? no : await drafts().waiting(person) as { ok: boolean };
  }));
  app.post('/api/node-sessions/drafts', { action: 'node-session.draft-decide', kind: 'write', statusNotVerdict: JUDGED_HERE }, route(async (req, person) => {
    const body = bodyOf(req), id = draftOf(body.id, 'id'), no = sessions().permit(person);
    if (body.action === 'pick') {
      const { answer } = body, requestId = requestOf(body.request_id), own = ownWords(body, req.headers.origin);
      if (typeof answer !== 'number') throw new HttpError(400, 'answer 是第几个回答，从 0 数', { code: 'session_draft_answer_invalid' });
      return 'ok' in no ? no : drafts().pick({ id, answer, own: !!own }, person, ({ node, session, text }) => sessions().act(person, node, session, { kind: 'steer', text, requestId, own: inWindow(req, person, session, own) }));
    }
    if (body.action !== 'drop' && body.action !== 'back') throw new HttpError(400, '未知草稿操作', { code: 'node_session_draft_action_invalid' });
    return 'ok' in no ? no : drafts().decide(id, body.action, person);
  }));

  app.get('/api/node-sessions/says', { action: 'node-session.says', kind: 'read', statusNotVerdict: JUDGED_HERE }, route(async (req, person) => {
    const no = sessions().permit(person);
    return 'ok' in no ? no : svc<SessionAgentService>('sessionAgents').said(page(req.query.before, 'before', 1, Number.MAX_SAFE_INTEGER)) as { ok: boolean };
  }));

  app.get('/api/node-sessions/open', { action: 'node-session.open-list', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => opening().choices(person, nodeOf(req.query.node))));
  app.post('/api/node-sessions/open', { action: 'node-session.open', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), requestId = requestOf(body.request_id), what = openWhat(body);
    byHand(req, body, '开会话');
    return opening().open(person, node, what, requestId, what.harness === 'dsh' ? undefined : browserOf(req, person));
  }));
  app.post('/api/node-sessions/permits', { action: 'node-session.permit', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session), requestId = requestOf(body.request_id), dsh = SESSION_ID.test(session);
    const key = str(body.key, 'key', /^\P{Cc}+$/u, 200), answers = body.answers === undefined ? undefined : answersOf(body.answers);
    // DSH 自己的会话，动手前问的在那台的页面上答
    if (dsh && !answers) throw new HttpError(400, 'session 写法不对', { code: 'session_invalid' });
    const what = answers ? { key, answers } : { key, option: str(body.option, 'option', /^\P{Cc}+$/u, 200) };
    byHand(req, body, answers ? '答它问的题' : '批它要做的一步');
    return opening().answer(person, node, session, what, requestId, dsh ? undefined : browserOf(req, person));
  }));

  /** 重置只有节点自己的 DSH 会话能办 */
  const dshOf = (v: unknown): string => { const id = sessionOf(v); if (!SESSION_ID.test(id)) throw new HttpError(400, 'session 写法不对', { code: 'session_invalid' }); return id; };
  app.get('/api/node-sessions/model', { action: 'node-session.model-look', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => models().look(person, nodeOf(req.query.node), sessionOf(req.query.session))));
  app.post('/api/node-sessions/model', { action: 'node-session.model', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session), requestId = requestOf(body.request_id), choice = modelChoice(body);
    byHand(req, body, '换模型');
    return models().change(person, node, session, choice, requestId, SESSION_ID.test(session) ? undefined : browserOf(req, person));
  }));

  app.get('/api/node-sessions/reset', { action: 'node-session.reset-look', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => resets().look(person, nodeOf(req.query.node), dshOf(req.query.session))));
  app.post('/api/node-sessions/reset', { action: 'node-session.reset', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = dshOf(body.session), requestId = requestOf(body.request_id), queue = waitingWords(body.queue);
    byHand(req, body, '重置会话');
    return resets().begin(person, node, session, queue, requestId);
  }));

  app.post('/api/node-sessions/rename', { action: 'node-session.rename', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session), requestId = requestOf(body.request_id);
    const name = cleanRename(body.name);
    byHand(req, body, '改名');
    return renames().rename(person, node, session, name, requestId, SESSION_ID.test(session) ? undefined : browserOf(req, person));
  }));

  app.post('/api/node-sessions/watch', { action: 'node-session.watch', kind: 'write', statusNotVerdict: JUDGED_HERE }, route(async (req, person) => {
    const no = sessions().permit(person);
    if ('ok' in no) return no;
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session);
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled 只能是 true 或 false', { code: 'enabled_invalid' });
    byHand(req, body, '开关「帮我盯」');
    return svc<SessionWatchService>('sessionWatches').set(person, node, session, body.enabled);
  }));

  app.post('/api/node-sessions/lets', { action: 'node-session.lets', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), node = nodeOf(body.node), session = sessionOf(body.session), requestId = requestOf(body.request_id);
    if (typeof body.on !== 'boolean') throw new HttpError(400, 'on 只能是 true 或 false', { code: 'on_invalid' });
    byHand(req, body, '让智能体对它说话的开关');
    return svc<SessionLetsService>('sessionLets').set(person, node, session, body.on, requestId, browserOf(req, person));
  }));

  app.get('/api/node-sessions/watch-rounds', { action: 'node-session.watch-rounds', kind: 'read', statusNotVerdict: JUDGED_HERE }, route(async (req, person) => {
    const no = sessions().permit(person);
    if ('ok' in no) return no;
    const node = req.query.node === undefined ? undefined : nodeOf(req.query.node);
    const session = req.query.session === undefined ? undefined : sessionOf(req.query.session);
    if (session && !node) throw new HttpError(400, '按 session 查加轮记录时必须同时指定 node', { code: 'node_invalid' });
    const limit = page(req.query.limit, 'limit', 1, 200);
    return svc<SessionWatchService>('sessionWatches').listRoundAdds({ node, session, limit }) as { ok: boolean };
  }));

  /** 哪台、哪个会话、哪个路径。路径照会话写的原样递过去，落在哪、给不给看由节点定；空的是会话的文件夹 */
  const fileOf = ({ node, session, path = '', at }: express.Request['query']) => {
    if (!isFilePath(path)) throw new HttpError(400, 'path 写法不对', { code: 'path_invalid' });
    return { node: nodeOf(node), session: sessionOf(session), path, at: page(at, 'at', 0, MAX_PLACE) };
  };
  app.get('/api/node-sessions/files', { action: 'node-session.file-list', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => files().look(person, fileOf(req.query))));
  app.get('/api/node-sessions/file', { action: 'node-session.file-read', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person, res) => {
    const file = fileOf(req.query), gone = new AbortController();
    if (res.destroyed) gone.abort(); else res.once('close', () => gone.abort());
    return files().read(person, file, gone.signal);
  }));

  const uses = new Map<string, () => NodeDelegateService>([
    ['voice', () => svc<OwnerVoiceService>('ownerVoice')], ['hands', () => svc<OwnerHandsService>('ownerHands')], ['deputy', () => svc<OwnerDeputyService>('ownerDeputy')], ['files', files], ['handed', () => svc<SessionHandedService>('sessionHanded')], ['sessions', sessions],
  ]);
  // 配的是谁就只认谁，所以只收登录着的本人，管理口令和本机命令行都不行
  app.post('/api/node-sessions/pair', { action: 'node-session.pair', kind: 'admin', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), delegate = typeof body.use === 'string' && uses.get(body.use)?.();
    if (!delegate) throw new HttpError(400, 'use 写法不对', { code: 'use_invalid' });
    if (body.action === 'start') return delegate.startPairing(nodeOf(body.node), person);
    if (body.action === 'poll') return delegate.pollPairing(str(body.handle, 'handle', /^[0-9a-f-]{36}$/, 36), person);
    throw new HttpError(400, '未知配对操作', { code: 'node_session_pair_action_invalid' });
  }));
}
