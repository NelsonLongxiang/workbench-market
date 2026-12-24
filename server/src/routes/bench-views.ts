/**
 * 数据视图的入口（docs/data-views.md 第三、十节，第三步的前一半）：给登录的人用的 REST 接口，都在 /api/bench-views 下面。
 * 台的登记、数据集、四种写入、查询、快照、视图描述和它的版本、取数、表单提交。逻辑都在 services/bench-store.ts，这里只是路由。
 *
 * 整组路由在一个开关后面（WM_BENCH_VIEWS），缺省开，显式 off 关：关着的时候每一条都直接回 404，不认人、不读请求体、不碰台库。
 * （路由照样注册，是为了让对外面的快照和录制回放看得见它们。）
 *
 * 谁能用（这一步只开放给管理层和范围是「全部」的授予；按部门、团队判的那一半等身份线的部门表和团队登记）：
 *   1. 带跨站标记的请求：拒。
 *   2. 管理口令：拒。台里是业务数据，系统管理员缺省看不到。判定里管理口令是照「系统管理员加管理层」两个角色算的
 *      （存量差异 L6），直接问判定会放行，所以在这里先拒；以后要统一，再到判定的收窄清单里加「按角色」这一种。
 *   3. 认不出是谁：401。
 *   4. 其余问判定（judge）：只有范围是 * 的授予算覆盖。allow 才放行，别的 403。
 *      判定在别的路由上现在还只算不生效（阶段六 6d 之前）；这一组路由是新的、没有旧守卫，在自己的域里直接拿它的结论当准。
 *   5. 台没登记：404（放在权限之后，没权限的人探不出有哪些台）。
 * 所以这些路由回的 401、403、404 不全是「判定的结论」，声明了「状态码不代表授权」。
 *
 * 认人照身份线的先后原样抄了一份（actorOf）。#591 合并后换成 judgment-compare.ts 的 actorResolver，不留第二份。
 */
import express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { identity } from '../identity.ts';
import type { PrincipalService } from '../services/principal.ts';
import { browserMarked, originIsThisSurface, rawLoopback } from '../surfaces.ts';
import type { JudgedActor } from '../judgment.ts';
import { everywhere, within, inDept, canBenchAction } from '../services/bench-access.ts';
import { BENCH_LIMITS, BenchError, REPORT_LIST_DATASET, REPORT_READ_REQUIRED } from '../bench-query.ts';
import { tableTarget, tableCsv } from '../bench-table.ts';
import { benchStore, benchStoreExists, type BenchStore } from '../services/bench-store.ts';
import { captureBenchStorageFence, bindBench, linkWorkbench, renameBench, cardTitle, createBench, getBench, listBenches, resolveBenchRef, unopenedCard, cardSlug, type BenchEntry } from '../services/bench-registry.ts';
import { checkBenchRequest, decideBenchRequest, listBenchMcp, setBenchGrants } from '../services/bench-mcp.ts';
import { datasetReads, noteDatasetRead } from '../services/bench-dataset-reads.ts';
import { personalTokenAuditName, personalTokenOf } from './owner-personal-tokens.ts';
import { viaBegin, viaSettle } from '../attention-via.ts';
import { assertBenchBinding, renderBenchView } from '../services/bench-render.ts';
import { bindReport, generateReport, listReports, readReport, respondReport, SUBJECT_RE, actorName, producerName, dimensionName, archiveFilterOf, archivedMap, listSubjectNames, setReportArchive, subjectNameMap, upsertSubjectNames } from '../services/bench-report.ts';
import { fetchImage, ImageError, viewRefersImage } from '../bench-image.ts';
import { imageNodesOf } from '../services/report-compile.ts';
import { createHash } from 'node:crypto';
import { issueRetireTicket, takeRetireTicket } from '../dataset-retire-tickets.ts';
import { issueDropTicket, takeDropTicket, DROP_TICKET_TTL_MS } from '../dataset-drop-tickets.ts';
import { issueAcceptTicket, takeAcceptTicket, ACCEPT_TICKET_TTL_MS, FINGERPRINT_RE, isAcceptDecision, type AcceptKind, type AcceptTicketItem, type AcceptRequestItem, type AcceptDecideItem } from '../accept-tickets.ts';
import type { WorkbenchService } from '../services/workbench.ts';

export const IMAGE_INGEST_HOURLY_DEFAULT = 120;
export type BenchViewsConfig = {
  on: boolean;
  /** 验收一次性票据（#1582）：WM_ACCEPT_TICKETS=on 才开，缺省关。关着时签票、认票两条路由和回跳页都回 404；开不开由属主定 */
  acceptTicketsOn: boolean;
  /** 验收回跳认的外部来源（WM_ACCEPT_RETURN_ORIGINS，逗号分隔，缺省空）：空就只认同源的托管应用路径；写了就额外认 origin 与其中一项完全相同的绝对地址 */
  acceptReturnOrigins: string[];
  imageGalleryBase: string | null;
  imageGalleryUploadBase: string | null;
  imageGalleryUploadToken: string | null;
  imageIngestHourlyMax: number;
  /** #1015 退役态数据集物理清理的保留期（毫秒）：null = 通道永远拒绝（待属主裁定，见 README） */
  retirePurgeAfterMs: number | null;
  /** #1456 行级前像留最近多少次写入；null = 不记（见 README 的 WM_ROW_IMAGE_RETENTION） */
  rowImageRetention: number | null;
};
/** 启动时读一次：WM_BENCH_VIEWS（on / off，缺省 on）；WM_IMAGE_GALLERY_BASE（图库前缀）；WM_IMAGE_GALLERY_UPLOAD_BASE（图库上传前缀，缺省同读前缀）；WM_IMAGE_GALLERY_UPLOAD_TOKEN（图库上传凭据，仅服务端持用）；WM_IMAGE_INGEST_HOURLY_MAX（按台每小时入库上限，缺省 120）。不合法拒绝启动 */
export function benchViewsConfig(env: NodeJS.ProcessEnv = process.env): BenchViewsConfig {
  const raw = String(env.WM_BENCH_VIEWS ?? '').trim();
  if (raw !== '' && raw !== 'on' && raw !== 'off') throw new Error(`WM_BENCH_VIEWS 只接受 on 或 off，现在是 ${JSON.stringify(raw)}`);
  // #1582 验收一次性票据：缺省关，只有显式 on 才开；值不合法拒绝启动（和 WM_BENCH_VIEWS 同一口径）
  const acceptRaw = String(env.WM_ACCEPT_TICKETS ?? '').trim();
  if (acceptRaw !== '' && acceptRaw !== 'on' && acceptRaw !== 'off') throw new Error(`WM_ACCEPT_TICKETS 只接受 on 或 off，现在是 ${JSON.stringify(acceptRaw)}`);
  // #1582 回跳的外部来源白名单：逗号分隔的 origin（scheme://host[:port]），不带路径、查询串、片段；缺省空＝只认同源。只做精确匹配，不认子域
  const acceptReturnOrigins = String(env.WM_ACCEPT_RETURN_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((raw) => {
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error(`WM_ACCEPT_RETURN_ORIGINS 不是合法的来源：${JSON.stringify(raw)}`); }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
      throw new Error(`WM_ACCEPT_RETURN_ORIGINS 要是 http(s) 的来源（不带路径、账号口令、查询串和片段）：${JSON.stringify(raw)}`);
    }
    return u.origin;
  });
  // #1015 物理清理保留期（待属主裁定）：未设置/非正整数 = null = 通道永远拒绝。在这里读一次，随 workerData 递进台库线程
  const purgeRaw = String(env.WM_RETIRE_PURGE_AFTER_MS ?? '').trim();
  const purgeN = Number(purgeRaw);
  const retirePurgeAfterMs = purgeRaw !== '' && /^\d+$/.test(purgeRaw) && Number.isSafeInteger(purgeN) && purgeN > 0 ? purgeN : null;
  // #1456 行级前像保留多少次写入（跟 bs_writes 同一清旧口径）：未设置 = 5000；off = 不记前像；其余须为 1～5000 的整数。读一次，随 workerData 递进台库线程
  const imageRaw = String(env.WM_ROW_IMAGE_RETENTION ?? '').trim();
  const imageN = Number(imageRaw);
  let rowImageRetention: number | null = 5000;
  if (imageRaw === 'off') rowImageRetention = null;
  else if (imageRaw !== '') {
    if (!/^\d+$/.test(imageRaw) || !Number.isSafeInteger(imageN) || imageN < 1 || imageN > 5000) throw new Error(`WM_ROW_IMAGE_RETENTION 要是 off 或 1～5000 的整数，现在是 ${JSON.stringify(imageRaw)}`);
    rowImageRetention = imageN;
  }
  const imageGalleryBase = galleryBaseOf(String(env.WM_IMAGE_GALLERY_BASE ?? '').trim(), 'WM_IMAGE_GALLERY_BASE');
  const uploadRaw = String(env.WM_IMAGE_GALLERY_UPLOAD_BASE ?? '').trim();
  const imageGalleryUploadBase = uploadRaw ? galleryBaseOf(uploadRaw, 'WM_IMAGE_GALLERY_UPLOAD_BASE') : imageGalleryBase;
  const tokenRaw = String(env.WM_IMAGE_GALLERY_UPLOAD_TOKEN ?? '').trim();
  const hourlyRaw = String(env.WM_IMAGE_INGEST_HOURLY_MAX ?? '').trim();
  let imageIngestHourlyMax = IMAGE_INGEST_HOURLY_DEFAULT;
  if (hourlyRaw !== '') {
    const n = Number(hourlyRaw);
    if (!/^\d+$/.test(hourlyRaw) || !Number.isSafeInteger(n) || n < 1 || n > 10000) {
      throw new Error(`WM_IMAGE_INGEST_HOURLY_MAX 要是 1～10000 的整数，现在是 ${JSON.stringify(hourlyRaw)}`);
    }
    imageIngestHourlyMax = n;
  }
  return { on: raw !== 'off', acceptTicketsOn: acceptRaw === 'on', acceptReturnOrigins, imageGalleryBase, imageGalleryUploadBase, imageGalleryUploadToken: tokenRaw || null, imageIngestHourlyMax, retirePurgeAfterMs, rowImageRetention };
}
/** 图库前缀：http(s)，以 / 结尾，不带账号口令、查询串和片段（docs/image-step1.md 第三节）；空就是没配 */
function galleryBaseOf(raw: string, envName: string): string | null {
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`${envName} 不是合法的地址：${JSON.stringify(raw)}`); }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash || !u.pathname.endsWith('/')) {
    throw new Error(`${envName} 要是 http(s) 地址、以 / 结尾、不带账号口令和查询串，现在是 ${JSON.stringify(raw)}`);
  }
  return u.href;
}

/** 带不带尾斜杠都算（路由本身两种都认；不算的话全局解析会先把请求体读掉，路由再报「不是合法的 JSON」，提示误导人）。
 *  行的写入走原始字节的那条路由：请求体不在市场进程里解析，原样递给台库的工作线程（index.ts 的全局 JSON 解析要跳过它） */
export const BENCH_ROWS_PATH = /^\/api\/bench-views\/[^/]+\/datasets\/[^/]+\/rows\/?$/i;

type Handler = (req: express.Request, res: express.Response, next: express.NextFunction) => unknown;
export interface BenchViewRouteDeps {
  /** 开关开着没有；关着时每条路由直接回 404 */
  on: boolean;
  /** 验收一次性票据的开关（WM_ACCEPT_TICKETS）：关着时签票、认票两条路由直接回 404。缺省关 */
  acceptTicketsOn?: boolean;
  /** 验收回跳认的外部来源白名单（WM_ACCEPT_RETURN_ORIGINS）：空就只认同源 */
  acceptReturnOrigins?: readonly string[];
  /** 图库前缀（WM_IMAGE_GALLERY_BASE）；没配是 null，格子里的相对路径就取不了 */
  imageGalleryBase?: string | null;
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => Handler;
  /** 请求带的管理口令有效 */
  adminTokenOk: (req: express.Request) => boolean;
  devOriginOk: (req: express.Request) => boolean;
}

const NOT_VERDICT = '放不放行由数据视图域自己判：先拒管理口令，再看判定的结论；台没登记回 404';
const OPS = new Map<string, 'replace' | 'upsert' | 'append' | 'deleteRows'>([['replace', 'replace'], ['upsert', 'upsert'], ['append', 'append'], ['delete', 'deleteRows']]);

/**
 * 「关注」用（attention-providers.ts、attention-answers.ts）：这个请求能不能批台上的 MCP 授予申请。
 * 能，返回做这件事的人；不能，照这组路由的口径往 res 里写拒绝（入口关着 404、跨站 403、管理口令 403、没登录 401、没有拍板权限 403）并返回 null。
 * bench 给台的标识：问这一个台（管理层，或者在这个台所绑的部门上有拍板授予的人）；给 null：只问管理层那一档（不指哪个台）。
 * 判断和下面三条授予路由是同一处（allow），不另写一份。路由还没注册时是 null。
 */
export let benchMcpDecider: ((req: express.Request, res: express.Response, bench: string | null) => Promise<string | null>) | null = null;

type ViewName = { key: string; title: string; report_only?: true };
/** 视图描述里各份视图的键和标题；还没有视图描述的是空的 */
const viewNames = (content: unknown): ViewName[] => {
  const views = (content as { views?: { key: string; title: string; report_only?: boolean }[] } | undefined)?.views;
  return Array.isArray(views) ? views.map((v) => ({ key: v.key, title: v.title, ...(v.report_only === true ? { report_only: true as const } : {}) })) : [];
};
/** 给人看的那几份：仅供报告取数的不算，全是取数的才都给 */
const shownViews = (all: ViewName[]): ViewName[] => { const shown = all.filter((v) => !v.report_only); return shown.length ? shown : all; };

export function registerBenchViewRoutes(app: HttpService, deps: BenchViewRouteDeps): void {
  const { wrap: wrapInner, adminTokenOk, devOriginOk } = deps;
  // 开关关着：在一切之前回 404
  // 路径里的台可以写卡片 id（纯数字）或台标识：一进来就换成台标识，下面一律按台标识认（docs/data-views.md 第十三节）
  const wrap: BenchViewRouteDeps['wrap'] = (fn) => wrapInner(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    if (typeof req.params?.bench === 'string') req.params.bench = personalTokenOf(req)?.authorizedBench ?? resolveBenchRef(req.params.bench);
    return fn(req, res);
  });
  const principals = () => svc<PrincipalService>('principals');
  const resolve = identity().cachedResolver({ ttlMs: 60_000, max: 1000 });

  /** Origin 是本站（和判定比对里认「本机页面」的口径一样） */
  const sameSiteOrigin = (req: express.Request): boolean => {
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origin) return false;
    try { return new URL(origin).host === String(req.headers.host ?? ''); } catch { return false; }
  };
  /** 这个请求是谁发的。#591 合并后换成 judgment-compare.ts 的 actorResolver（先后和它一样，一处不差） */
  async function actorOf(req: express.Request): Promise<JudgedActor> {
    const token = personalTokenOf(req);
    if (token) {
      const p = principals().get(token.principal);
      return p ? { type: 'principal', id: p.id, kind: p.kind, status: p.status, owner: p.owner } : { type: 'builtin', name: 'anonymous' };
    }
    if (adminTokenOk(req)) return { type: 'builtin', name: 'admin-token' };
    const cookie = String(req.headers.cookie ?? '');
    if (cookie) {
      let who: { ok: boolean; viewer?: { sub?: unknown } };
      try { who = await resolve(cookie) as typeof who; } catch { who = { ok: false }; }
      const id = who.ok && typeof who.viewer?.sub === 'string' ? who.viewer.sub : '';
      const p = id ? principals().get(id) : null;
      if (p) return { type: 'principal', id: p.id, kind: p.kind, status: p.status, owner: p.owner };
    }
    if (rawLoopback(req)) {
      if (!browserMarked(req)) return { type: 'builtin', name: 'local-cli' };
      if (sameSiteOrigin(req)) return { type: 'builtin', name: 'local-page' };
    }
    return { type: 'builtin', name: 'anonymous' };
  }

  /**
   * 放不放行，两档：
   *   一、管理层这一档：问统一判定（它现在只认范围是「全部」的授予）。读和写是同一道门，都按「能不能写」问——
   *       普通员工的预设带着全部业务域的「看」，每个登录过的员工又都会迁出一条范围「全部」的普通员工授予，按「看」放行等于全公司可读。
   *   二、领域这一档：台绑了一个领域（字段名沿用 department），这个人在这个领域上有一条已放行的授予盖住这个动作（scopedVerdict：
   *       领域在、没撤时认 area:<标识>；领域撤了或不在都不认；dept: 授予随部门清退一律不认）。
   *       只认授予：团队认领这类关系是系统管理员一个人写得出来的，不带来权限。
   *       细到团队的台，写再收窄到这个团队的负责人、成员的主人，或者在这个领域上有拍板授予的人——关系在这里只会让人更少。
   * 没绑部门的台只有第一档。路由登记的类别（read / write）照实写，只用于动作清单；放不放行不看它。
   */
  // 问判定用的类别不看路由登记的类别（读也按「写」问），都照 judgment-builtins.ts 的 ASKED 取：矩阵照同一张表推，不会各说各的
  /** 认人。跨站、管理口令、没登录在这里拒（已经回了应答，返回 null） */
  async function who(req: express.Request, res: express.Response): Promise<JudgedActor | null> {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie'); res.vary('X-Admin-Token');
    if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && !originIsThisSurface(req, true) && !devOriginOk(req))) { res.status(403).json({ error: 'bench_views_cross_origin_denied' }); return null; }
    const actor = await actorOf(req);
    if (actor.type === 'builtin' && actor.name === 'admin-token') { res.status(403).json({ error: 'bench_views_admin_token_denied', message: '台里是业务数据，管理口令看不了、也改不了；用有管理层授予的账号登录' }); return null; }
    if (actor.type === 'builtin' && actor.name === 'anonymous') { res.status(401).json({ error: 'login_required' }); return null; }
    return actor;
  }
  const idOf = (actor: JudgedActor): string => (actor.type === 'principal' ? actor.id : `builtin:${actor.name}`);
  const forbid = (res: express.Response): null => { res.status(403).json({ error: 'bench_views_forbidden' }); return null; };
  /** 放行返回做这件事的人的标识；不放行已经回了应答，返回 null。bench 是这次要碰的台（没登记是 null：只剩第一档，所以没权限的人看不出台存不存在） */
  async function allow(req: express.Request, res: express.Response, action: string, bench: BenchEntry | null = null): Promise<string | null> {
    const actor = await allowActor(req, res, action, bench);
    return actor ? idOf(actor) : null;
  }
  /** 同 allow，返回的是判过的人本身（还要再问别的动作时用，比如取数时顺带问能不能交表单） */
  async function allowActor(req: express.Request, res: express.Response, action: string, bench: BenchEntry | null = null): Promise<JudgedActor | null> {
    const actor = await who(req, res);
    if (!actor) return null;
    return everywhere(actor, action) || within(actor, action, bench) ? actor : forbid(res);
  }
  /** 这个人能不能在这个台上做这件事（不回应答，只给真假） */
  const may = canBenchAction;
  /** 能不能改台名（#905）：PUT /title 拒不拒、入口给不给 can.rename，都只问这一处——页面的按钮和接口不会一个说能一个说不能 */
  const mayRename = (actor: JudgedActor): boolean => everywhere(actor, 'bench-store.bench-link');
  const mayUseLifecycle = (actor: JudgedActor, action: string): boolean =>
    actor.type === 'principal' && actor.kind === 'person' && actor.status === 'active' && everywhere(actor, action);

  benchMcpDecider = async (req, res, bench) => {
    if (!deps.on) { res.status(404).json({ error: 'bench_views_off' }); return null; }
    return allow(req, res, 'bench-store.mcp-decide', bench === null ? null : getBench(bench));
  };

  const fail = (res: express.Response, e: unknown): void => {
    if (e instanceof BenchError) {
      // 内部错误：原始的错（库的报错原文）只进日志，不对外
      if (e.code === 'internal') console.error(`[bench-views] 内部错误：${String((e.cause as Error | undefined)?.message ?? e.cause ?? '')}`);
      res.status(e.http).json({ error: e.code, message: e.message, ...(e.details.length ? { details: e.details } : {}) });
      return;
    }
    throw e;
  };
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  /** 请求体里的编号：只收整数（数字类型），写成文字的不收 */
  const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
  /** 查询串里的编号：没写是 undefined；写了就得是整数，写错了直接拒——不能当成没写（那样会悄悄给出另一版） */
  const qint = (v: unknown, name: string): number | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === 'string' && /^\d{1,9}$/.test(v)) return Number(v);
    throw new BenchError('invalid', `${name} 要写成整数`);
  };
  const auditActor = (req: express.Request, actor: string) => {
    const token = personalTokenOf(req);
    return token ? personalTokenAuditName(token) : actor;
  };
  const ctxOf = (req: express.Request, actor: string, note?: unknown) => ({ actor: auditActor(req, actor), idemActor: actor, at: Date.now(), idemKey: str(req.headers['idempotency-key']), note: str(note) });

  // 行写入的收包上限按 op 取（#1438 裁定）：整份替换封 replaceBytes（32 MB），追加/更新/删行封 writeBytes（16 MB），
  // 各加 1 MB 余量；不再跟着 datasetBytes（320 MB）走——库存上限不等于一次请求能带的上限。
  const rawRows = express.raw({ type: () => true, limit: BENCH_LIMITS.replaceBytes + 1_000_000 });
  // #1438 裁定（属主 2026-12-08）：同一进程同时只收一个「大」rows 请求体。32 MB 封顶后单个请求内存有界，
  // 但几个大包并发进来仍会把市场进程内存叠高（预审实测 317 MB 体常驻多约 1.5 GB）；加闸成本小，所以加。
  // 「大」按请求头 content-length 判：超过 writeBytes 的一半（8 MB，与「一次写入 16 MB」同量级）算大；
  // 头缺失或不可解析的按大处理（宁可多挡）。小请求（绝大多数追加/删行）不受闸影响。
  // 闸在 op 合法性之后、收包之前：抢不到的请求立刻 429（Retry-After 2 秒），不排队不占内存；
  // 到手闸的请求在收包+写入结束（或中途失败）后释放（finally）。
  let bigBodyInFlight: { size: number } | null = null;
  const isBigBody = (req: express.Request): boolean => {
    const len = Number(req.headers['content-length']);
    return !Number.isSafeInteger(len) || len > BENCH_LIMITS.writeBytes / 2;
  };
  const bigBodyGate = (req: express.Request, res: express.Response): boolean => {
    if (!isBigBody(req)) return true;
    if (bigBodyInFlight === null) { bigBodyInFlight = { size: Number(req.headers['content-length'] ?? 0) }; return true; }
    res.setHeader('Retry-After', '2'); // 先设头再发应答：应答一发出去头就定死了
    res.status(429).json({ error: 'big_write_busy', message: '已有一个大请求体（>8 MB）的行写入在进行，同一进程同时只收一个；稍后重试' });
    return false;
  };
  const bigBodyRelease = (): void => { bigBodyInFlight = null; };
  /** 一条「在某个台上做一件事」的路由：先判权限，再核台登记过，然后把台库交给 fn */
  const on = (action: string, fn: (req: express.Request, res: express.Response, s: BenchStore, actor: string, fence: ReturnType<typeof captureBenchStorageFence> | undefined) => Promise<unknown>) => wrap(async (req, res) => {
    const fence = ['bench-store.report-bind', 'bench-store.report-generate', 'bench-store.view-put', 'bench-store.view-rollback'].includes(action) ? captureBenchStorageFence() : undefined;
    const bench = getBench(req.params.bench);
    const actor = await allow(req, res, action, bench);
    if (!actor) return;
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try { res.json(await fn(req, res, await benchStore(req.params.bench), actor, fence)); } catch (e) { fail(res, e); }
  });

  // —— 台的登记 ——
  app.get('/api/bench-views', { action: 'bench-store.bench-list', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    // 清单只列这个人进得去的台：管理层全部；别的人是自己有授予的部门的台，一个都没有就是 403
    const actor = await who(req, res);
    if (!actor) return;
    const all = everywhere(actor, 'bench-store.bench-list');
    const benches = all ? listBenches() : listBenches().filter((b) => within(actor, 'bench-store.bench-list', b));
    if (!all && !benches.length) return void forbid(res);
    if (req.query.include !== 'views') return void res.json({ benches });
    // include=views：各台带上视图的键和标题，市场里按名字找视图用。给不给和打开那个台（/entry）同一个判法。
    // 打不开的、还没有库或视图的给空的；库读不到的那个台给 null，不连累别的台。一次最多问 8 个台：各台的读写共用一个有上限的队，不把它占满
    const named = async (b: BenchEntry) => {
      if (!may(actor, 'bench-store.view-get', b) || !benchStoreExists(b.slug)) return { ...b, views: [] };
      try { return { ...b, views: shownViews(viewNames((await (await benchStore(b.slug)).getView())?.content)).map(({ key, title }) => ({ key, title })) }; } catch { return { ...b, views: null }; }
    };
    const out: Awaited<ReturnType<typeof named>>[] = [];
    for (let i = 0; i < benches.length; i += 8) out.push(...await Promise.all(benches.slice(i, i + 8).map(named)));
    res.json({ benches: out });
  }));
  app.post('/api/bench-views', { action: 'bench-store.bench-create', kind: 'write', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    // 管理层可以登记到任何部门（或者先不绑）；别的人只能登记到自己有拍板授予的部门，而且必须绑。
    // 给一张卡片开台库：只给 workbench_id，标识定成 wb-<卡片 id>、名字用卡片的（只有管理层，见下）
    const actor = await who(req, res);
    if (!actor) return;
    const body = req.body as { department?: unknown; workbench_id?: unknown } | undefined;
    const dep = body?.department;
    const all = everywhere(actor, 'bench-store.bench-create');
    const ok = all || (typeof dep === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(dep) && inDept(actor, 'bench-store.bench-create', dep));
    // 对应市场登记的台号只有管理层设（和改绑一样不交给部门自己）
    if (!ok || (body?.workbench_id !== undefined && !all)) return void forbid(res);
    try { res.status(201).json({ bench: createBench(req.body, idOf(actor), Date.now()) }); } catch (e) { fail(res, e); }
  }));
  // 改绑、解绑：只有管理层。绑到哪个部门决定了谁进得来，不交给部门自己
  app.put('/api/bench-views/:bench/binding', { action: 'bench-store.bench-bind', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const actor = await who(req, res);
    if (!actor) return;
    if (!everywhere(actor, 'bench-store.bench-bind')) return void forbid(res);
    if (!getBench(req.params.bench)) return void res.status(404).json({ error: 'bench_not_found' });
    try { res.json(bindBench(req.params.bench, req.body, idOf(actor), Date.now())); } catch (e) { fail(res, e); }
  }));

  // 对应市场登记的哪个台：只有管理层。清单里每个台带 workbench_id，市场的台详情页靠它找这个台的视图（清单本来就按看的人裁剪）
  app.put('/api/bench-views/:bench/workbench', { action: 'bench-store.bench-link', kind: 'write', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const actor = await who(req, res);
    if (!actor) return;
    if (!everywhere(actor, 'bench-store.bench-link')) return void forbid(res);
    if (!getBench(req.params.bench)) return void res.status(404).json({ error: 'bench_not_found' });
    try { res.json(linkWorkbench(req.params.bench, req.body, idOf(actor), Date.now())); } catch (e) { fail(res, e); }
  }));
  // 只改台的名字（#905）：和改对应关系一样只有管理层，沿用同一个动作（都是改台的登记、不动谁进得来）。
  // { title } 直接给名字，或 { from_card: true } 照对应卡片现在的名字抄；base_title 写了就核「我看到的是这个名字」
  app.put('/api/bench-views/:bench/title', { action: 'bench-store.bench-link', kind: 'write', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const actor = await who(req, res);
    if (!actor) return;
    if (!mayRename(actor)) return void forbid(res);
    if (!getBench(req.params.bench)) return void res.status(404).json({ error: 'bench_not_found' });
    try { res.json(renameBench(req.params.bench, req.body, idOf(actor), Date.now())); } catch (e) { fail(res, e); }
  }));

  // —— 数据集 ——
  app.get('/api/bench-views/:bench/datasets', { action: 'bench-store.dataset-list', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.dataset-list', async (_req, _res, s) => ({ datasets: await s.datasets() })));
  app.put('/api/bench-views/:bench/datasets/:name', { action: 'bench-store.dataset-define', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.dataset-define',
    (req, _res, s, actor) => {
      // drop_columns：点名要删的列，不是定义的一部分
      const { drop_columns: dropColumns, ...def } = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      return s.defineDataset({ ...def, name: req.params.name }, ctxOf(req, actor, req.query.note), { dropColumns });
    }));
  // 只改说明（#1287）：同一个定义权限；请求体 { description, base }，base 对不上 409
  app.put('/api/bench-views/:bench/datasets/:name/description', { action: 'bench-store.dataset-define', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.dataset-define',
    (req, _res, s, actor) => s.describeDataset(req.params.name, req.body, ctxOf(req, actor, req.query.note))));
  // #1439 §2 删除确认：有数据的集要由属主在市场页确认。预检发一张绑行数的短时票，删除时用票——
  // 光「复述行数」不算确认（行数 dataset_list 查得到，持 dataset_drop 授予的会话能自答）。
  app.post('/api/bench-views/:bench/datasets/:name/drop/precheck', { action: 'bench-store.dataset-drop', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const who1 = await lifecycleActor(req, res, 'bench-store.dataset-drop');
    if (!who1) return;
    const actor = who1.judged;
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const name = String(req.params.name);
      if (!LIFECYCLE_NAME_RE.test(name) || (req.body && Object.keys(req.body).length)) throw new BenchError('invalid', '预检不带请求体，数据集名写法要对');
      const store = await benchStore(bench.slug);
      const pre = await store.datasetPrecheck(name);
      const blockers = [
        ...(pre.context.state !== 'active' ? [{ kind: 'state', reason: 'not_active' }] : []),
        ...(pre.public_area ? [{ kind: 'public_area', reason: 'public_area_not_droppable' }] : []),
        ...pre.references, ...pre.pointed_by.map((dataset) => ({ kind: 'dataset', dataset })),
      ];
      const issued = blockers.length ? null : issueDropTicket({
        issuedBy: who1.id, bench: bench.slug, benchCreatedAt: bench.created_at, dataset: name,
        rows: pre.rows, contextSha256: lifecycleDigest(pre.context),
      });
      if (!blockers.length && !issued) return res.status(429).json({ error: 'drop_ticket_limit', message: '未用的删除确认票太多，稍后再试' });
      return res.json({ bench: bench.slug, dataset: name, title: pre.title, rows: pre.rows, bytes: pre.bytes, state: pre.context.state, blockers, ttl_ms: DROP_TICKET_TTL_MS, ...(issued ? { ticket: issued.ticket, ticket_ref: issued.ref, expires_at: issued.expires_at } : {}) });
    } catch (err) { fail(res, err); }
  }));
  // 删除数据集（#1358）：台管理员；删前自动快照，应答带快照号和原定义（按它重新定义同名数据集后可用 restore 恢复）。
  // 空集直接删；非空集要带 drop/precheck 签发的 confirm_token（#1439 §2）。
  app.delete('/api/bench-views/:bench/datasets/:name', { action: 'bench-store.dataset-drop', kind: 'decide', statusNotVerdict: NOT_VERDICT }, on('bench-store.dataset-drop',
    // 与原实现同一个鉴权口径（on：allow 判 bench-store.dataset-drop、给字符串 actor、台没登记回 404）；票在这里验
    async (req, _res, store, actor) => {
      const bench = getBench(req.params.bench)!;
      const name = String(req.params.name);
      if (!LIFECYCLE_NAME_RE.test(name)) throw new BenchError('invalid', '数据集名写法要对');
      const token = req.query.confirm_token;
      let confirmedRows: number | undefined;
      if (token !== undefined) {
        // 有票就走票：票绑了签发那一刻的行数与上下文摘要，任何一项变了都对不上（数据集在确认之后被动过 → 重新确认）。
        const context = await store.datasetFence(name);
        const meta = (await store.datasets()).find((d) => d.name === name);
        const rowsNow = Number(meta?.row_count ?? -1);
        // 页面上兑付：必须就是签发这张票的那个登录主体（MCP 那条路不走这里，见 dropWithToken）。
        // 标识同形已核：precheck 经 lifecycleActor 只给 principal 发票，issuedBy = actor.id；on() 给 principal 的 actor 是 idOf = actor.id
        const taken = takeDropTicket(token, { bench: bench.slug, benchCreatedAt: bench.created_at, dataset: name, rows: rowsNow, contextSha256: lifecycleDigest(context) }, actor);
        if (!taken) throw new BenchError('conflict', '确认票无效、已过期、已用过或数据集已变化，请重新在市场页确认');
        confirmedRows = rowsNow;
      }
      const out = await store.dropDataset(name, ctxOf(req, actor, req.query.note), confirmedRows);
      return { ...out, ...(token !== undefined ? { confirmed: true } : {}) };
    }));
  // 找回删掉的数据集：照删前快照建回来。和删除同一档——谁能删，谁能找回；请求体只收清单上看到的那份快照号
  app.post('/api/bench-views/:bench/datasets/:name/undrop', { action: 'bench-store.dataset-drop', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const who1 = await lifecycleActor(req, res, 'bench-store.dataset-drop');
    if (!who1) return;
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const body = req.body, snapshotId = int(body?.snapshot_id);
      if (!snapshotId || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1) throw new BenchError('invalid', '找回要带、也只带 snapshot_id：清单上那份删前快照的号');
      return res.json(await (await benchStore(bench.slug)).undropDataset(String(req.params.name), snapshotId, ctxOf(req, who1.id, undefined)));
    } catch (err) { fail(res, err); }
  }));
  // 物理清理退役数据集（#1015 工程件）：只对退役态放行；保留期 WM_RETIRE_PURGE_AFTER_MS 未配置时通道 fail-closed（口径待属主）
  app.delete('/api/bench-views/:bench/datasets/:name/retired', { action: 'bench-store.dataset-retire-purge', kind: 'decide', statusNotVerdict: NOT_VERDICT }, on('bench-store.dataset-retire-purge',
    (req, _res, s, actor) => s.retirePurge(req.params.name, req.body?.confirm_name, req.body?.reason, ctxOf(req, actor, req.query.note))));
  // 行的写入：请求体是行的数组（JSON 文本），原样递给工作线程解析。op=replace / upsert / append / delete（delete 时给的是主键的数组）
  app.post('/api/bench-views/:bench/datasets/:name/rows', { action: 'bench-store.rows-write', kind: 'write', statusNotVerdict: NOT_VERDICT },
    // 请求体最后才收：开关、认人、判定、台的登记、op 都过了才读。没过的请求一个字节都不进内存
    on('bench-store.rows-write', async (req, res, s, actor) => {
      const op = OPS.get(String(req.query.op ?? ''));
      if (!op) throw new BenchError('invalid', 'op 须为 replace、upsert、append、delete 之一');
      const rollback = req.query.rollback;
      if (rollback !== undefined && rollback !== 'true' && rollback !== 'false') throw new BenchError('invalid', 'rollback 须为 true 或 false');
      if (rollback === 'true' && op !== 'append' && op !== 'upsert') throw new BenchError('invalid', '只有追加和按主键更新支持 rollback=true');
      // 请求体整个是行的数组，确实整列都空的列名写在地址里：empty_columns=a,b
      const named = req.query.empty_columns;
      if (named !== undefined && op !== 'replace') throw new BenchError('invalid', 'empty_columns 只用在整份替换（op=replace）');
      if (!bigBodyGate(req, res)) return;
      try {
        await new Promise<void>((ok, no) => rawRows(req, res, (e?: unknown) => (e ? no(e) : ok())));
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const c = { ...ctxOf(req, actor, req.query.note), rollback: rollback === 'true' };
        return await (op === 'replace' ? s.replace(req.params.name, body, c, { emptyColumns: named === undefined ? undefined : String(named).split(',').map((x) => x.trim()).filter(Boolean) }) : s[op](req.params.name, body, c));
      } finally { bigBodyRelease(); }
    }));
  app.post('/api/bench-views/:bench/datasets/:name/writes/:writeId/undo', { action: 'bench-store.rows-write', kind: 'write', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const judged = await allowActor(req, res, 'bench-store.rows-write', bench);
    if (!judged) return;
    if (!bench) return void res.status(404).json({ error: 'bench_not_found' });
    try {
      const rawId = req.params.writeId;
      const id = typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId) ? int(Number(rawId)) : undefined;
      if (id === undefined) throw new BenchError('invalid', '批次号须为正整数');
      if (req.body !== undefined && (typeof req.body !== 'object' || Array.isArray(req.body))) throw new BenchError('invalid', '请求体须为对象');
      const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
      if (!note) throw new BenchError('invalid', '撤销批次须填写理由（note）');
      const actor = idOf(judged);
      const benchAdmin = may(judged, 'bench-store.mcp-decide', bench);
      const s = await benchStore(req.params.bench);
      res.json(await s.undoWrite(req.params.name, id, { ...ctxOf(req, actor, note), benchAdmin }));
    } catch (e) { fail(res, e); }
  }));
  app.post('/api/bench-views/:bench/query', { action: 'bench-store.query', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.query', async (req, _res, s, actor) => {
    const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as { query?: unknown; params?: unknown };
    const out = await s.query(b.query, b.params && typeof b.params === 'object' && !Array.isArray(b.params) ? b.params as Record<string, unknown> : {});
    noteDatasetRead(s.slug, out.dataset, actor, Date.now());
    return out;
  }));

  // —— 快照 ——
  app.get('/api/bench-views/:bench/datasets/:name/snapshots', { action: 'bench-store.snapshot-list', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.snapshot-list', async (req, _res, s) => ({ snapshots: await s.snapshots(req.params.name) })));
  app.post('/api/bench-views/:bench/datasets/:name/snapshots', { action: 'bench-store.snapshot-take', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.snapshot-take', (req, _res, s, actor) => s.snapshot(req.params.name, ctxOf(req, actor, req.body?.note))));
  app.post('/api/bench-views/:bench/restore', { action: 'bench-store.snapshot-restore', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.snapshot-restore', (req, _res, s, actor) => {
    const id = int(req.body?.snapshot_id);
    if (id === undefined) throw new BenchError('invalid', '要给 snapshot_id（快照编号）');
    return s.restore(id, ctxOf(req, actor, req.body?.note));
  }));

  // —— 视图台页面的入口（第十三节第 5 条第 4 步）——
  // 从市场目录打开一张卡片时先问这一条（路径写卡片 id 或台标识）：给页面菜单要的最少信息——台名、生效的版本、默认视图（第一份）、各视图的键和标题。
  // 取数照旧走 /render（不给 view 就是第一份），表单照旧走 /form。
  // 读不到的、不存在的、卡片没开台库的、台还没有视图描述的，一律同一个 404（通则一：读不到按不存在回；页面据此照原来的方式打开卡片）。
  // 管理口令、跨站、没登录照这组路由的口径先拒（403 / 403 / 401）
  app.get('/api/bench-views/:bench/entry', { action: 'bench-store.view-get', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const actor = await who(req, res);
    if (!actor) return;
    const bench = getBench(req.params.bench);
    const none = () => void res.status(404).json({ error: 'bench_not_found' });
    if (!bench || !may(actor, 'bench-store.view-get', bench)) return none();
    let view: Awaited<ReturnType<BenchStore['getView']>>;
    try { view = await (await benchStore(bench.slug)).getView(); } catch (e) { return fail(res, e); }
    const doc = view?.content as { title?: unknown; views?: { key: string; title: string; report_only?: boolean; blocks?: { report_only?: unknown }[] }[] } | undefined;
    if (!view || !Array.isArray(doc?.views) || !doc.views.length) return none();
    const rename = mayRename(actor);
    const manageViews = may(actor, 'bench-store.view-put', bench);
    const allViews = viewNames(doc), visibleViews = shownViews(allViews);
    const hasReportOnly = doc.views.some((v) => v.report_only === true || (Array.isArray(v.blocks) && v.blocks.some((b) => !!b && typeof b === 'object' && b.report_only === true)));
    res.json({
      // card_title（卡片现在的名字）只给能改名的人：页面据此决定出不出「跟卡片同名」；不能改的人用不上，也不多给
      bench: { slug: bench.slug, title: bench.title, workbench_id: bench.workbench_id, ...(rename ? { card_title: cardTitle(bench.workbench_id) } : {}) },
      version: view.version,
      title: typeof doc.title === 'string' ? doc.title : bench.title,
      default_view: visibleViews[0].key,
      views: manageViews ? allViews : visibleViews,
      ...(hasReportOnly ? { has_report_only: true } : {}),
      // 页面据此决定出不出「改名」按钮、「MCP 授权」入口和上面的批准驳回（#904）、「报告」按钮和报告上的回应框（报告第 1 步 PR D）、「显示全部（含取数块）」切换（#1237）；
      // 和对应接口是同一个判法（PUT /title、mayRename / may）
      can: {
        rename,
        mcp: may(actor, 'bench-store.mcp-list', bench),
        mcp_decide: may(actor, 'bench-store.mcp-decide', bench),
        reports: may(actor, 'bench-store.report-read', bench),
        respond: may(actor, 'bench-store.report-respond', bench),
        manage_views: manageViews,
        ...(req.query.include === 'dataset_lifecycle' ? { dataset_lifecycle: mayUseLifecycle(actor, 'bench-store.dataset-lifecycle-precheck') } : {}),
      },
    });
  }));

  // 审阅流程不改变报告/回应。读门同报告清单，移动同 can.respond，改列同台视图管理（view-put）。
  // 判权前捕获主库围栏，台库事务内复核；读出结果发布前再核能力，防异步取数期间收回授予。
  const reviewOn = (action: string, fn: (req: express.Request, s: BenchStore, actor: JudgedActor, bench: BenchEntry, fence: ReturnType<typeof captureBenchStorageFence>) => Promise<unknown>) => wrap(async (req, res) => {
    const fence = captureBenchStorageFence();
    const bench = getBench(req.params.bench);
    const actor = await allowActor(req, res, action, bench);
    if (!actor) return;
    if (!bench) return void res.status(404).json({ error: 'bench_not_found' });
    if (!may(actor, 'bench-store.report-read', bench)) return void forbid(res);
    try {
      const out = await fn(req, await benchStore(bench.slug), actor, bench, fence);
      if (!may(actor, action, getBench(bench.slug)) || !may(actor, 'bench-store.report-read', getBench(bench.slug))) return void forbid(res);
      const status = out && typeof out === 'object' && 'error' in out ? 409 : 200;
      res.status(status).json(out);
    } catch (e) { fail(res, e); }
  });
  app.get('/api/bench-views/:bench/report-review', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, reviewOn('bench-store.report-read', async (req, s, actor, bench, fence) => {
    const extraKeys = Object.keys(req.query).filter((k) => k !== 'archived');
    if (extraKeys.length) throw new BenchError('invalid', '审阅看板读取不收查询参数');
    const archMode = archiveFilterOf((req.query as Record<string, unknown>).archived);
    const out = await s.reportReviewGet(Date.now(), fence);
    const subjMap = subjectNameMap(bench.slug);
    const archMap = archivedMap(bench.slug);
    const archivedCount = out.cards.filter((c) => archMap.has(c.report_id)).length;
    const cards = out.cards
      .filter((c) => (archMode === 'all' ? true : archMode === 'archived' ? archMap.has(c.report_id) : !archMap.has(c.report_id)))
      .map((c) => {
        const subjectName = c.subject_name ?? subjMap.get(c.subject);
        const arch = archMap.get(c.report_id);
        return {
          ...c,
          ...(subjectName ? { subject_name: subjectName } : {}),
          ...(arch ? { archived: true as const, archived_at: arch.archived_at, archived_by: arch.archived_by, ...(arch.reason ? { archive_reason: arch.reason } : {}) } : {}),
        };
      });
    return {
      ...out,
      cards,
      ...(archivedCount > 0 ? { archived_count: archivedCount } : {}),
      names: {
        dimensions: Object.fromEntries([...new Set(cards.map(c => c.dimension_id))].map(d => [d, dimensionName(d)])),
        actors: Object.fromEntries([...new Set(cards.flatMap(c => [c.producer, ...(c.moved_by ? [c.moved_by] : [])]))].map(a => [a, producerName(a, bench)])),
      },
      can: { move: may(actor, 'bench-store.report-respond', bench), edit_columns: may(actor, 'bench-store.view-put', bench) },
    };
  }));
  app.post('/api/bench-views/:bench/report-review/moves', { action: 'bench-store.report-respond', kind: 'write', statusNotVerdict: NOT_VERDICT }, reviewOn('bench-store.report-respond', (req, s, actor, _bench, fence) =>
    s.reportReviewMove(req.body, auditActor(req, idOf(actor)), Date.now(), fence)));
  app.put('/api/bench-views/:bench/report-review/columns', { action: 'bench-store.view-put', kind: 'write', statusNotVerdict: NOT_VERDICT }, reviewOn('bench-store.view-put', (req, s, actor, _bench, fence) =>
    s.reportReviewColumnsPut(req.body, auditActor(req, idOf(actor)), Date.now(), fence)));
  app.get('/api/bench-views/:bench/report-review/events', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, reviewOn('bench-store.report-read', async (req, s, _actor, _bench, fence) => {
    const out = await s.reportReviewEvents(req.query as Record<string, unknown>, fence);
    return { ...out, names: {
      actors: Object.fromEntries([...new Set(out.events.map(e => e.actor))].map(a => [a, actorName(a)])),
      dimensions: Object.fromEntries([...new Set(out.events.map(e => e.dimension_id))].map(d => [d, dimensionName(d)])),
    } };
  }));

  // —— 报告（docs/report-step1.md 第四节；报告第 1 步 PR B、C）——
  // 规矩都在 services/bench-report.ts（和 MCP 的 report_* 工具共用）；这里只按动作判谁能做。四个动作和视图描述、取数同一档
  // （ASKED 里 global、scoped 都按「写」问）：管理层，和台所绑的领域上有授予的人
  const benchOf = (req: express.Request): BenchEntry => getBench(req.params.bench) as BenchEntry;
  app.get('/api/bench-views/:bench/reports/:dimension/binding', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-read', async (req, _res, s) => {
    const b = await s.reportBindingGet(String(req.params.dimension));
    if (!b) throw new BenchError('not_found', '这个台还没有绑这个维度');
    return { binding: b };
  }));
  app.put('/api/bench-views/:bench/reports/:dimension/binding', { action: 'bench-store.report-bind', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-bind',
    (req, _res, s, actor, fence) => bindReport(benchOf(req), s, req.params.dimension, req.body, auditActor(req, actor), Date.now(), fence!)));
  app.post('/api/bench-views/:bench/reports/:dimension/binding/stop', { action: 'bench-store.report-bind-stop', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const fence = captureBenchStorageFence();
    const actor = await who(req, res);
    if (!actor) return;
    if (actor.type !== 'principal' || actor.kind !== 'person' || actor.status !== 'active' || !everywhere(actor, 'bench-store.report-bind-stop')) return forbid(res);
    if (!getBench(req.params.bench)) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const dimension = String(req.params.dimension);
      const base = int(req.body?.base);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(dimension) || !base || !reason || reason.length > 500 || Object.keys(req.body).some(k => !['base', 'reason'].includes(k))) {
        throw new BenchError('invalid', '停用报告生成需要绑定版本和理由（1～500 字）');
      }
      const store = await benchStore(req.params.bench);
      return res.json({ binding: await store.reportBindingStop(dimension, { base, reason, actor: actor.id, at: Date.now() }, fence) });
    } catch (err) { fail(res, err); }
  }));

  // —— 数据集退役与恢复（#1015 首版）：预检发短期确认票，确认和恢复各自再判权、再核台库围栏 ——
  // 只认站内同源、当前启用且覆盖对应全局动作的自然人；管理口令、本机内置身份、MCP 会话都不行。无权限时不打开台库、不泄露台和数据集是否存在。
  const LIFECYCLE_NAME_RE = /^[a-z][a-z0-9_]{0,47}$/;
  const LIFECYCLE_OP_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  const lifecycleDigest = (c: unknown): string => createHash('sha256').update(JSON.stringify(c)).digest('hex');
  const lifecycleActor = async (req: express.Request, res: express.Response, action: string): Promise<{ id: string; judged: JudgedActor } | null> => {
    const actor = await who(req, res);
    if (!actor) return null;
    if (actor.type !== 'principal' || !mayUseLifecycle(actor, action)) return forbid(res);
    return { id: actor.id, judged: actor };
  };
  const lifecyclePrecheck = (lifecycle: 'retire' | 'restore') => wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const who1 = await lifecycleActor(req, res, 'bench-store.dataset-lifecycle-precheck');
    if (!who1) return;
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const name = String(req.params.name);
      if (!LIFECYCLE_NAME_RE.test(name) || (req.body && Object.keys(req.body).length)) throw new BenchError('invalid', '预检不带请求体，数据集名写法要对');
      const pre = await (await benchStore(bench.slug)).datasetPrecheck(name);
      const want = lifecycle === 'retire' ? 'active' : 'retired';
      const blockers = [
        ...(pre.context.state !== want ? [{ kind: 'state', reason: lifecycle === 'retire' ? 'already_retired' : 'not_retired' }] : []),
        ...(lifecycle === 'retire' && pre.public_area ? [{ kind: 'public_area', reason: 'public_area_not_retirable' }] : []),
        ...pre.references,
      ];
      const issued = blockers.length ? null : issueRetireTicket({ action: lifecycle, actor: who1.id, bench: bench.slug, benchCreatedAt: bench.created_at, dataset: name, contextSha256: lifecycleDigest(pre.context) });
      if (!blockers.length && !issued) return res.status(429).json({ error: 'retire_ticket_limit', message: '未用的确认票太多，稍后再试' });
      return res.json({ bench: bench.slug, dataset: name, title: pre.title, rows: pre.rows, bytes: pre.bytes, state: pre.context.state, blockers, ...(issued ? { ticket: issued.ticket, ticket_ref: issued.ref, expires_at: issued.expires_at } : {}) });
    } catch (err) { fail(res, err); }
  });
  const lifecycleConfirm = (lifecycle: 'retire' | 'restore') => wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const fence = captureBenchStorageFence();
    const who1 = await lifecycleActor(req, res, lifecycle === 'retire' ? 'bench-store.dataset-retire' : 'bench-store.dataset-restore');
    if (!who1) return;
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const name = String(req.params.name), body = req.body ?? {};
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!LIFECYCLE_NAME_RE.test(name) || typeof body !== 'object' || Object.keys(body).some(k => !['ticket', 'confirm_name', 'reason', 'operation_id'].includes(k)) ||
        body.confirm_name !== name || !reason || reason.length > 500 || typeof body.operation_id !== 'string' || !LIFECYCLE_OP_ID_RE.test(body.operation_id)) {
        throw new BenchError('invalid', '确认需要复述数据集名、理由（1～500 字）、操作号和预检凭据');
      }
      const store = await benchStore(bench.slug);
      const context = await store.datasetFence(name);
      const ref = takeRetireTicket(body.ticket, { action: lifecycle, actor: who1.id, bench: bench.slug, benchCreatedAt: bench.created_at, dataset: name, contextSha256: lifecycleDigest(context) });
      if (!ref) throw new BenchError('conflict', '预检凭据无效、已过期、已用过或数据集已变化，请重新预检');
      const fenceResult = await store.datasetLifecycle({ expected: context, operationId: body.operation_id, action: lifecycle, reason, actor: who1.id, at: Date.now() }, fence);
      return res.json({ bench: bench.slug, dataset: name, action: lifecycle, state: fenceResult.state, revision: fenceResult.revision, ticket_ref: ref });
    } catch (err) { fail(res, err); }
  });
  app.get('/api/bench-views/:bench/retired-datasets', { action: 'bench-store.dataset-lifecycle-precheck', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const who1 = await lifecycleActor(req, res, 'bench-store.dataset-lifecycle-precheck');
    if (!who1) return;
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    // can.describe：页面出不出「编辑说明」，和 PUT …/description 是同一个判法；can.drop：出不出「删除」，和 DELETE …/datasets/:name 同一个判法（#1439 §2）
    // usage：占了几个位置、每张表谁在用（#1015 的页面用；和删除、退役拦不拦是同一套判断）；reads：谁直接读过，只用来提醒，不拦
    // dropped：删掉的、还能找回的，只给能删的人看
    try {
      const store = await benchStore(bench.slug), drop = may(who1.judged, 'bench-store.dataset-drop', bench);
      return res.json({
        bench: bench.slug, can: { describe: may(who1.judged, 'bench-store.dataset-define', bench), drop, snapshotRestore: may(who1.judged, 'bench-store.snapshot-restore', bench) },
        datasets: await store.retiredDatasets(), dropped: drop ? await store.droppedDatasets() : [], usage: await store.datasetUsage(), reads: datasetReads(bench.slug, Date.now()),
      });
    } catch (err) { fail(res, err); }
  }));
  // #1015 应答丢失兜底：按操作号只读查 bs_dataset_operations 历史回执；与 retire/restore 同级鉴权，不烧确认票、不改 POST 一票一次 409 契约
  app.get('/api/bench-views/:bench/dataset-operations/:operationId', { action: 'bench-store.dataset-lifecycle-precheck', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on) return res.status(404).json({ error: 'bench_views_off' });
    const actor = await who(req, res);
    if (!actor) return;
    if (!mayUseLifecycle(actor, 'bench-store.dataset-lifecycle-precheck') ||
      (!mayUseLifecycle(actor, 'bench-store.dataset-retire') && !mayUseLifecycle(actor, 'bench-store.dataset-restore'))) {
      return forbid(res);
    }
    const bench = getBench(req.params.bench);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const operationId = String(req.params.operationId ?? '');
      if (!LIFECYCLE_OP_ID_RE.test(operationId) || Object.keys(req.query).length) {
        throw new BenchError('invalid', '操作号写法不对，且不收查询参数');
      }
      const receipt = await (await benchStore(bench.slug)).datasetLifecycleReceipt(operationId);
      if (!receipt) throw new BenchError('not_found', '没有这条操作回执');
      if (!mayUseLifecycle(actor, receipt.action === 'retire' ? 'bench-store.dataset-retire' : 'bench-store.dataset-restore')) {
        return forbid(res);
      }
      return res.json({ bench: bench.slug, ...receipt });
    } catch (err) { fail(res, err); }
  }));
  app.post('/api/bench-views/:bench/datasets/:name/retire/precheck', { action: 'bench-store.dataset-lifecycle-precheck', kind: 'decide', statusNotVerdict: NOT_VERDICT }, lifecyclePrecheck('retire'));
  app.post('/api/bench-views/:bench/datasets/:name/retire', { action: 'bench-store.dataset-retire', kind: 'decide', statusNotVerdict: NOT_VERDICT }, lifecycleConfirm('retire'));
  app.post('/api/bench-views/:bench/datasets/:name/restore/precheck', { action: 'bench-store.dataset-lifecycle-precheck', kind: 'decide', statusNotVerdict: NOT_VERDICT }, lifecyclePrecheck('restore'));
  app.post('/api/bench-views/:bench/datasets/:name/restore', { action: 'bench-store.dataset-restore', kind: 'decide', statusNotVerdict: NOT_VERDICT }, lifecycleConfirm('restore'));
  app.post('/api/bench-views/:bench/reports', { action: 'bench-store.report-generate', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-generate', async (req, res, s, actor, fence) => {
    const out = await generateReport(benchOf(req), s, req.body, actor, Date.now(), fence!, { galleryBase: deps.imageGalleryBase ?? null });
    res.status('dry_run' in out ? 200 : 201); // 试算没有建出东西：200
    return out;
  }));
  app.get('/api/bench-views/:bench/reports', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-read', (req, _res, s) => {
    const q = req.query as Record<string, unknown>;
    return listReports(s, { dimension: q.dimension, subject: q.subject, limit: qint(q.limit, 'limit'), archived: q.archived });
  }));
  app.get('/api/bench-views/:bench/report-subject-names', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-read', async (req, _res, s) => {
    if (Object.keys(req.query).length) throw new BenchError('invalid', '对象显示名读取不收查询参数');
    return { bench: s.slug, names: listSubjectNames(s.slug) };
  }));
  app.put('/api/bench-views/:bench/report-subject-names', { action: 'bench-store.view-put', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.view-put', async (req, _res, s, actor) => {
    const out = upsertSubjectNames(s.slug, req.body, auditActor(req, actor), Date.now());
    return { ok: true, ...out };
  }));
  app.post('/api/bench-views/:bench/reports/:id/archive', { action: 'bench-store.report-respond', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-respond', (req, _res, s, actor) => {
    return setReportArchive(s, qint(req.params.id, '报告编号'), req.body, auditActor(req, actor), Date.now());
  }));
  app.get('/api/bench-views/:bench/reports/:id', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.report-read', (req, _res, s, actor) => {
    const id = qint(req.params.id, '报告编号');
    return readReport(s, id, actor);
  }));
  // 跨台的同一事物（报告第 1 步 F，规格用例 16）：同一件事物在各台上的报告，按读者能读的台裁剪。
  // 每个台照单台清单同一个判法（bench-store.report-read，may）：读不了的台连台库都不打开，所以它上面的报告、份数、台名都进不了应答。
  // 一个台都读不了也回 200、空清单（不拿 403 暗示「别处有」）；没开过台库的台没有报告，跳过，不为了读顺手建库。
  app.get('/api/report-subjects/:subject', { action: 'bench-store.report-read', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const actor = await who(req, res);
    if (!actor) return;
    try {
      const subject = req.params.subject;
      if (typeof subject !== 'string' || !SUBJECT_RE.test(subject)) throw new BenchError('invalid', 'subject 要写成「种类:标识」，比如 item:123');
      const q = req.query as Record<string, unknown>;
      const limit = qint(q.limit, 'limit');
      const archived = archiveFilterOf(q.archived);
      const benches: Array<{ bench: { slug: string; title: string } } & Awaited<ReturnType<typeof listReports>>> = [];
      for (const b of listBenches()) {
        if (!may(actor, 'bench-store.report-read', b) || !benchStoreExists(b.slug)) continue;
        let got: Awaited<ReturnType<typeof listReports>>;
        try { got = await listReports(await benchStore(b.slug), { subject, limit, archived }); }
        catch (e) { if (e instanceof BenchError && e.code === 'conflict') continue; throw e; } // 这个台正在删：当它不在
        if (got.reports.length) benches.push({ bench: { slug: b.slug, title: b.title }, ...got });
      }
      res.json({ subject, total: benches.reduce((n, x) => n + x.reports.length, 0), benches });
    } catch (e) { fail(res, e); }
  }));
  // 回应（PR C）：能读这份报告的人表态（规格第六节评审定的推荐：随含取数的预设一起给，这里和读同一档）。
  // 能回应、却读不了这个台上的报告的人：和报告不存在一样回 404（规格第五节第 14 条：不泄露报告在不在；#932 独立验收）
  app.post('/api/bench-views/:bench/reports/:id/responses', { action: 'bench-store.report-respond', kind: 'write', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const actor = await allowActor(req, res, 'bench-store.report-respond', bench);
    if (!actor) return;
    if (!bench) return void res.status(404).json({ error: 'bench_not_found' });
    if (!may(actor, 'bench-store.report-read', bench)) return void fail(res, new BenchError('not_found', '没有这份报告'));
    try {
      const out = await respondReport(await benchStore(req.params.bench), qint(req.params.id, '报告编号'), req.body, idOf(actor), Date.now());
      res.status(201).json(out);
    } catch (e) { fail(res, e); }
  }));

  // —— 视图描述 ——
  app.get('/api/bench-views/:bench/view', { action: 'bench-store.view-get', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.view-get', async (req, _res, s) => ({ view: await s.getView(qint(req.query.version, 'version')) })));
  app.put('/api/bench-views/:bench/view', { action: 'bench-store.view-put', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.view-put', (req, _res, s, actor, fence) => {
    const base = int(req.body?.base);
    if (base === undefined) throw new BenchError('invalid', '要给 base（你是基于第几版改的；还没有版本时给 0）');
    return s.putView(req.body?.doc, { ...ctxOf(req, actor, req.body?.note), base }, fence);
  }));
  app.get('/api/bench-views/:bench/view/versions', { action: 'bench-store.view-versions', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.view-versions', async (_req, _res, s) => ({ versions: await s.viewVersions() })));
  app.get('/api/bench-views/:bench/view/diff', { action: 'bench-store.view-diff', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.view-diff', async (req, _res, s) => {
    const a = qint(req.query.a, 'a'), b = qint(req.query.b, 'b');
    if (a === undefined || b === undefined) throw new BenchError('invalid', '要给 a 和 b 两个版本号');
    return { diff: await s.diffViews(a, b) };
  }));
  app.post('/api/bench-views/:bench/view/rollback', { action: 'bench-store.view-rollback', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.view-rollback', (req, _res, s, actor, fence) => {
    const to = int(req.body?.to), base = int(req.body?.base);
    if (to === undefined || base === undefined) throw new BenchError('invalid', '要给 to（让第几版重新生效）和 base（你看到的生效版本）');
    return s.rollbackView(to, { ...ctxOf(req, actor, req.body?.note), base }, fence);
  }));

  // —— 取数和表单 ——
  // 筛选栏的值经查询串给：p.<字段名>=值（只收文本；没声明的字段在服务里会被忽略）
  // 表单块各带 can_submit：这个人能不能在这个台上交表单（和 /form 那条路由同一处判断），页面据此先把按钮置灰、说清原因，不用交了才知道
  app.get('/api/bench-views/:bench/render', { action: 'bench-store.render', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const actor = await allowActor(req, res, 'bench-store.render', bench);
    if (!actor) return;
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.query)) if (k.startsWith('p.') && typeof v === 'string') params[k.slice(2)] = v;
    try {
      // No request-supplied variable selectors: only saved view slots may cause reads.
      const invalidSelectors = Object.keys(req.query).some(k => k !== 'view' && k !== 'version' && !k.startsWith('p.'));
      // 报告清单（系统数据集 _reports）只给能读本台报告的人（#1118 第 2 项）；仅供报告取数的块仅对有台视图管理权的人返回数据（#1237）
      const out = await renderBenchView(bench, await benchStore(bench.slug), { view: str(req.query.view), params, version: qint(req.query.version, 'version'), reports: may(actor, 'bench-store.report-read', bench), includeReportOnly: may(actor, 'bench-store.view-put', bench) }, invalidSelectors);
      const canSubmit = may(actor, 'bench-store.form-submit', bench);
      assertBenchBinding(bench); // Last synchronous gate: nothing may await between this and res.json.
      // #1285 行内编辑：表格块声明了 editable 就一并给 can_submit，和表单块同一个判据（bench-store.form-submit）
      res.json({ ...out, blocks: (out.blocks ?? []).map((b) => (b?.type === 'form' || (b?.type === 'table' && Array.isArray(b?.editable)) ? { ...b, can_submit: canSubmit } : b)) });
    } catch (e) { fail(res, e); }
  }));
  // 变更游标（docs/task-graph-step1.md 第五节之六）：页面可见时轮询它，变了才重新取数。几十字节，不带任何数据。
  // 顺序照取数：先判 render 权（任何台库读取之前），台没登记判过权才 404，最后同步核绑定再回应。不收任何查询参数。
  app.get('/api/bench-views/:bench/changes', { action: 'bench-store.render', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const actor = await allowActor(req, res, 'bench-store.render', bench);
    if (!actor) return;
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    if (Object.keys(req.query).length) return res.status(400).json({ error: 'invalid', message: '变更游标不收查询参数' });
    try {
      const out = await (await benchStore(bench.slug)).changeCursor();
      assertBenchBinding(bench); // Last synchronous gate: nothing may await between this and res.json.
      res.json(out); // Cache-Control: private, no-store 由 who() 统一设
    } catch (e) { fail(res, e); }
  }));
  // 图片代取（docs/image-step1.md 第四节）：浏览器不访问图库，由市场取了再给。
  // 属主 2026-11-23 定 Q9 按引用判：来源是这个台的一份视图（view、version、p.* 照渲染时的写法），读者能读它（render），
  // 照这组参数渲染出来确实有这条链接（image 列）——三条都满足才放行；任何一条不满足同一个 403，不发外部请求，缓存命中也照判。
  // 台没登记的，判过第一档权才回 404（没权限的人看不出台存不存在）。
  // 报告作来源（图片第 1 步 PR C，用例 8）：带 report=<编号> 时，判法同样三条——读者能读这个台的报告（report-read，不要 render）、
  // 这份报告属于这个台、报告冻结的正文里有一个图片节点就是这条链接；都满足才取。取回的图按冻结的哈希核：不一样回 409 image_changed（页面显示「图片已变」），不给新图。
  app.get('/api/bench-views/:bench/image', { action: 'bench-store.render', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const actor = await who(req, res);
    if (!actor) return;
    const fromReport = req.query.report !== undefined;
    if (!may(actor, fromReport ? 'bench-store.report-read' : 'bench-store.render', bench)) return forbid(res);
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    const ref = typeof req.query.u === 'string' ? req.query.u : '';
    if (fromReport) {
      const id = typeof req.query.report === 'string' && /^[1-9][0-9]{0,14}$/.test(req.query.report) ? Number(req.query.report) : 0;
      let frozenSha: string | null = null;
      try {
        const r = id ? await (await benchStore(bench.slug)).reportGet(id) : null;
        if (r) frozenSha = imageNodesOf((JSON.parse(r.report.body) as { body?: unknown }).body).find((n) => n.src === ref)?.sha256 || null;
      } catch { frozenSha = null; } // 报告不存在、正文读不出：都当没引用
      if (!frozenSha) return forbid(res);
      try {
        const got = await fetchImage(ref, deps.imageGalleryBase ?? null);
        if (createHash('sha256').update(got.body).digest('hex') !== frozenSha) return void res.status(409).json({ error: 'image_changed', message: '图片已变' });
        res.set({ 'Content-Type': got.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=300', 'Referrer-Policy': 'no-referrer' });
        return void res.send(got.body);
      } catch (e) {
        if (e instanceof ImageError) return void res.status(e.http).json({ error: e.code, message: e.message });
        throw e;
      }
    }
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.query)) if (k.startsWith('p.') && typeof v === 'string') params[k.slice(2)] = v;
    let referenced = false;
    try {
      const out = await renderBenchView(bench, await benchStore(bench.slug), { view: str(req.query.view), params, version: qint(req.query.version, 'version') });
      referenced = viewRefersImage(out, ref);
    } catch { referenced = false; } // 视图不存在、版本不对、参数不合：都当没引用
    if (!referenced) return forbid(res);
    try {
      const got = await fetchImage(ref, deps.imageGalleryBase ?? null);
      res.set({ 'Content-Type': got.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=300', 'Referrer-Policy': 'no-referrer' });
      res.send(got.body);
    } catch (e) {
      if (e instanceof ImageError) return void res.status(e.http).json({ error: e.code, message: e.message });
      throw e;
    }
  }));
  // Table operations reuse the existing render/query authorization; no new grant or binding is introduced.
  app.post('/api/bench-views/:bench/table/export', { action: 'bench-store.render', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.vary('Cookie');
    const bench = getBench(req.params.bench);
    const actor = await allowActor(req, res, 'bench-store.render', bench);
    if (!actor) return;
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const target = tableTarget(req.body);
      // 报告清单（_reports）的表格另要本台的报告读权限（#1197 评审 R1）；发布前对现在的身份再核一次
      const out = await (await benchStore(bench.slug)).tableExport(target, may(actor, 'bench-store.report-read', bench));
      const csv = tableCsv(out.columns, out.rows, out.value_labels);
      // Long reads must not publish after access was revoked or a binding changed.
      const current = await allowActor(req, res, 'bench-store.render', getBench(bench.slug));
      if (!current) return;
      if (out.reports && !may(current, 'bench-store.report-read', getBench(bench.slug))) return forbid(res);
      assertBenchBinding(bench);
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent('table-' + out.view + '-v' + out.version + '.csv'));
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('X-Row-Count', String(out.row_count));
      res.set('X-View-Version', String(out.version));
      res.set('X-Table-Revision', out.revision);
      res.send(csv);
    } catch (e) { if (e instanceof BenchError && e.details[0] === REPORT_READ_REQUIRED) return void forbid(res); fail(res, e); }
  }));
  // #1285 按主键更新单格：表格块的行内编辑。权限只沿用 form 块的 can_submit（bench-store.form-submit），不新增权限面；
  // 列类型与 values 在服务层判（updateCell），这里只做请求体形状校验。
  app.post('/api/bench-views/:bench/table/cell', { action: 'bench-store.form-submit', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.form-submit', (req, _res, s, actor) => {
    const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const extra = Object.keys(b).filter((k) => k !== 'table' && k !== 'cell');
    if (extra.length) throw new BenchError('invalid', '改格要给表格上下文（table）和这一格（cell）');
    return s.updateCell(tableTarget(b.table), b.cell, ctxOf(req, actor));
  }));

  app.post('/api/bench-views/:bench/table/row', { action: 'bench-store.render', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.vary('Cookie');
    const bench = getBench(req.params.bench);
    const actor = await allowActor(req, res, 'bench-store.render', bench);
    if (!actor) return;
    if (!bench) return res.status(404).json({ error: 'bench_not_found' });
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['target', 'index', 'row'].includes(k))) throw new BenchError('invalid', '记录详情需要表格上下文、行号和所选记录');
      const target = tableTarget(body.target), mayOriginal = may(actor, 'bench-store.query', bench);
      const out = await (await benchStore(bench.slug)).tableRow(target, body.index, body.row, mayOriginal, may(actor, 'bench-store.report-read', bench));
      const current = await allowActor(req, res, 'bench-store.render', getBench(bench.slug));
      if (!current) return;
      if (out.dataset === REPORT_LIST_DATASET && !may(current, 'bench-store.report-read', getBench(bench.slug))) return forbid(res);
      const canReadOriginal = mayOriginal && may(current, 'bench-store.query', getBench(bench.slug));
      assertBenchBinding(bench);
      res.json(canReadOriginal ? out : { ...out, source_row: null, source_rows: [], source_truncated: false, source_columns: [], source_status: 'forbidden', source_message: '你无权查看原行或原证详情；未扩大读取权限。' });
    } catch (e) { if (e instanceof BenchError && e.details[0] === REPORT_READ_REQUIRED) return void forbid(res); fail(res, e); }
  }));
  app.post('/api/bench-views/:bench/form', { action: 'bench-store.form-submit', kind: 'write', statusNotVerdict: NOT_VERDICT }, on('bench-store.form-submit', (req, _res, s, actor) => {
    const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const view = str(b.view), block = int(b.block), version = int(b.version);
    if (view === undefined || block === undefined || version === undefined) throw new BenchError('invalid', '要给 view（哪份视图）、block（第几块，从 0 数）、version（页面是第几版的）');
    return s.submitForm({ view, block, version }, b.values, ctxOf(req, actor));
  }));

  // 把台的数据交给一个 AI 会话是「拍板」（和批授予、批角色同类），不是普通的写：以后有能改数据、但不该替会话开权限的角色时分得开
  // —— MCP 工具的授予（3b）：按「会话 × 台 × 工具」记，由能改这个台的人批；管理口令在上面已经拒了 ——
  // 台的 MCP 管理页（#904）照应答里的 can.decide 出批准、驳回：和 POST .../mcp-requests/:id 同一个判法（may），页面不自己猜
  // —— 验收一次性票据（#1582）：外部托管应用里一次点击，以签票本人身份写单张或多张验收结论 ——
  // 整组在 WM_ACCEPT_TICKETS 后面（缺省关）；关着时签票、认票两条路由都回 404，不认人、不读请求体、不碰台库。
  const ACCEPT_ACTION: Record<AcceptKind, string> = { decide: 'bench-store.accept-decide', request: 'bench-store.accept-request' };
  const acceptOff = (res: express.Response) => res.status(404).json({ error: 'accept_tickets_off' });
  /** 单票最多带多少项：回跳页把 items 放在查询串里走 GET，每项约 150 字节，50 项约 7.5 KB，在 Node 缺省 16 KB 的请求头上限之内。超了回明确的错误码（items_limit） */
  const ACCEPT_TICKET_MAX_ITEMS = 50;
  /** 超过单项上限：回专门的错误码 items_limit（400），调用方和回跳页照码提示分几次提交，不用通用的 invalid */
  class AcceptItemsLimitError extends Error {
    readonly code = 'items_limit';
    constructor(message: string) { super(message); }
  }
  /** 回跳的来源不在白名单里：回专门的错误码 return_origin_denied（400）。回跳页照这个码停在错误页，不带着错误码跳到没核过的外站 */
  class AcceptReturnDeniedError extends Error {
    readonly code = 'return_origin_denied';
    constructor(message: string) { super(message); }
  }
  const ACCEPT_RETURN_MAX = 2000;
  /** 签票的请求体：{ view, version, kind, items, return }。全在服务端校验，只在前端拦不算数。
   *  两种票的项形状不同（提交和结论真正分开）：
   *   request（提交待验）：{ subject 单号, row 行号, version 版本, fingerprint 指纹 }——轮次号由市场发，调用方不传；
   *   decide（下结论）：{ round 市场发过的轮次号, fingerprint, decision?, reason? }。 */
  const STATE_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const acceptItems = (body: unknown): { view: string; version: number; kind: AcceptKind; items: AcceptTicketItem[]; state?: string } => {
    if (!isObj(body)) throw new BenchError('invalid', '请求体须为对象');
    const extra = Object.keys(body).filter((k) => !['view', 'version', 'kind', 'items', 'return', 'state'].includes(k));
    if (extra.length) throw new BenchError('invalid', '请求体多了不认的字段：' + extra.join('、'));
    if (typeof body.return !== 'string' || !body.return) throw new BenchError('invalid', 'return 须为字符串（回跳地址）');
    // state 可选：托管应用生成的随机串，写进票里、随应答和回跳原样带回，应用自己核对（防伪造链接骗签）
    if (body.state !== undefined && (typeof body.state !== 'string' || !STATE_RE.test(body.state))) throw new BenchError('invalid', 'state 须为 1～128 位字母、数字、下划线或连字符（不能是空串或非字符串）');
    const state = body.state as string | undefined;
    const view = str(body.view), kind = body.kind, items = body.items;
    if (!view || !/^[a-z][a-z0-9_-]{0,63}$/.test(view)) throw new BenchError('invalid', 'view 写法不对');
    const version = int(body.version);
    if (version === undefined || version < 1) throw new BenchError('invalid', 'version 须为正整数');
    if (kind !== 'decide' && kind !== 'request') throw new BenchError('invalid', "kind 须为 'decide' 或 'request'");
    if (!Array.isArray(items) || !items.length) throw new BenchError('invalid', 'items 须为非空数组');
    if (items.length > ACCEPT_TICKET_MAX_ITEMS) throw new AcceptItemsLimitError(`一次最多 ${ACCEPT_TICKET_MAX_ITEMS} 项（items 走 GET 查询串，超了装不下）：这次 ${items.length} 项，请分几次提交`);
    const isReq = kind === 'request';
    const allowed = isReq ? ['subject', 'row', 'version', 'fingerprint'] : ['round', 'fingerprint', 'decision', 'reason'];
    const seen = new Set<string>();
    const out: AcceptTicketItem[] = items.map((raw, i) => {
      const at = `第 ${i + 1} 项`;
      if (!isObj(raw)) throw new BenchError('invalid', at + '须为对象');
      const bad = Object.keys(raw).filter((k) => !allowed.includes(k));
      if (bad.length) throw new BenchError('invalid', `${at}多了不认的字段：${bad.join('、')}（${isReq ? '提交待验不带轮次号，轮次号由市场发' : '下结论带市场发过的轮次号'}）`);
      const fingerprint = str(raw.fingerprint);
      if (!fingerprint || !FINGERPRINT_RE.test(fingerprint)) throw new BenchError('invalid', `${at}的 fingerprint 须为 64 位小写十六进制`);
      if (isReq) {
        const subject = str(raw.subject), row = int(raw.row), ver = int(raw.version);
        if (!subject || subject.length > 128) throw new BenchError('invalid', `${at}的 subject（单号）须为 1～128 字`);
        if (row === undefined || row < 1) throw new BenchError('invalid', `${at}的 row（行号）须为正整数`);
        if (ver === undefined || ver < 1) throw new BenchError('invalid', `${at}的 version 须为正整数`);
        // 提交的轮次版本必须等于票面视图版本：否则可在 v2 预伪造 v3 的轮次，等视图升到 v3 后被跨版本验收落库
        if (ver !== version) throw new BenchError('invalid', `${at}的 version（${ver}）须与票面视图版本（${version}）一致`);
        const key = JSON.stringify([subject, row]);
        if (seen.has(key)) throw new BenchError('invalid', `${at}和前面的同一张单同一行重复：${subject}#${row}`);
        seen.add(key);
        return { subject, row, version: ver, fingerprint };
      }
      const round = int(raw.round);
      if (round === undefined || round < 1) throw new BenchError('invalid', `${at}的 round 须为市场发过的正整数轮次号`);
      if (seen.has(String(round))) throw new BenchError('invalid', `${at}的 round 和前面的重复：${round}`);
      seen.add(String(round));
      const decision = raw.decision === undefined ? undefined : str(raw.decision);
      const reason = raw.reason === undefined ? undefined : (typeof raw.reason === 'string' ? raw.reason.trim() : undefined);
      if (reason !== undefined && reason.length > 500) throw new BenchError('invalid', `${at}的 reason 最长 500 字`);
      if (!decision || !isAcceptDecision(decision)) throw new BenchError('invalid', `${at}的 decision 只能是 verify（通过）或 return（退回）`);
      // 退回必须填原因（服务端校验，不只在前端拦）
      if (decision === 'return' && !reason) throw new BenchError('invalid', `${at}：退回必须填原因（reason）`);
      if (decision !== 'return' && reason !== undefined) throw new BenchError('invalid', `${at}：只有退回才带原因`);
      return { round, fingerprint, decision, ...(reason !== undefined ? { reason } : {}) };
    });
    return { view, version, kind, items: out, ...(state !== undefined ? { state } : {}) };
  };
  /** 这个台对应的托管应用路径（卡片登记的 url，如 /apps/<slug>/ 或 /sop/<slug>/）：规范成以单个 / 结尾的前缀，核路径边界用 */
  const acceptReturnPrefix = (bench: BenchEntry): string | null => {
    if (bench.workbench_id === null) return null;
    const row = svc<WorkbenchService>('workbench').byId(bench.workbench_id) as { url?: unknown } | undefined;
    const url = typeof row?.url === 'string' ? row.url : '';
    // 只认同源的相对路径（以单个 / 开头、不以 // 开头、不带反斜杠、控制字符和空白），外域、协议相对地址一律不认
    if (!/^\/(?!\/)[^\\\s\x00-\x1f\x7f]*$/.test(url)) return null;
    return url.endsWith('/') ? url : url + '/';
  };
  /** 回跳路径的硬边界：不带控制字符、反斜杠、编码点段/斜杠/反斜杠，路径内不许有 . / .. 段或连续 //。
   *  看原始路径段而不只看 new URL 规范化后的结果——规范化会把 .. 吃掉，浏览器跳转时却可能落到别的应用或市场接口。 */
  const acceptReturnPathOk = (pathname: string): boolean => {
    if (!pathname.startsWith('/') || pathname.startsWith('//') || pathname.includes('//')) return false;
    if (/[\\\x00-\x1f\x7f\s]/.test(pathname)) return false;
    if (/%2e|%2f|%5c/i.test(pathname)) return false;
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); } catch { return false; }
    if (/[\\\x00-\x1f\x7f\s]/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded)) return false;
    const segs = decoded.split('/');
    if (segs.at(-1) === '') segs.pop();
    return segs.slice(1).every((seg) => seg !== '' && seg !== '.' && seg !== '..');
  };
  /** 回跳的 return。两种写法（#1584 安全修复：先规范化再核边界，并返回规范化后的地址）：
   *   同源相对地址（以单个 / 开头）：规范化后的 pathname 须落在这个台登记的托管应用前缀下（前缀以 / 结尾）；
   *   绝对地址（http/https）：origin 须与 WM_ACCEPT_RETURN_ORIGINS 白名单里的某一项完全相同，路径同样过 acceptReturnPathOk；
   *   白名单缺省空，就只认同源。两种都不带 ticket、不超限，回跳一律用这里返回的规范化地址补上 ?ticket=。 */
  const acceptReturnUrl = (raw: unknown, bench: BenchEntry): string => {
    if (typeof raw !== 'string' || !raw || raw.length > ACCEPT_RETURN_MAX) throw new BenchError('invalid', `return 须为 1～${ACCEPT_RETURN_MAX} 字的字符串`);
    if (/[\\\x00-\x1f\x7f\s]/.test(raw) || raw.startsWith('//')) throw new BenchError('invalid', 'return 写法不对');
    const rawPath = raw.split(/[?#]/, 1)[0] ?? '';
    if (!acceptReturnPathOk(rawPath.startsWith('/') ? rawPath : '/')) throw new BenchError('invalid', 'return 路径写法不对');
    if (/^https?:\/\//i.test(raw)) {
      // 先核原始路径：new URL 会把 /a/../../evil 规范成 /evil，事后再看 u.pathname 就漏掉了点段
      const afterScheme = raw.slice(raw.indexOf('//') + 2);
      const slash = afterScheme.indexOf('/');
      const rawAbsPath = slash === -1 ? '/' : (afterScheme.slice(slash).split(/[?#]/, 1)[0] || '/');
      if (!acceptReturnPathOk(rawAbsPath)) throw new BenchError('invalid', 'return 路径写法不对');
      let u: URL;
      try { u = new URL(raw); } catch { throw new BenchError('invalid', 'return 不是合法的地址'); }
      if (u.username || u.password || u.searchParams.has('ticket')) throw new BenchError('invalid', 'return 写法不对');
      if (!(deps.acceptReturnOrigins ?? []).includes(u.origin)) throw new AcceptReturnDeniedError('这个来源不在回跳白名单里（WM_ACCEPT_RETURN_ORIGINS）');
      if (!acceptReturnPathOk(u.pathname)) throw new BenchError('invalid', 'return 路径写法不对');
      return u.href;
    }
    if (!raw.startsWith('/')) throw new BenchError('invalid', 'return 须为同源相对地址，或在白名单里的绝对地址');
    const prefix = acceptReturnPrefix(bench);
    if (!prefix) throw new BenchError('invalid', '这个台没有登记托管应用，不能回跳');
    const u = new URL(raw, 'https://accept.invalid');
    if (u.origin !== 'https://accept.invalid' || u.searchParams.has('ticket')) throw new BenchError('invalid', 'return 写法不对');
    if (!acceptReturnPathOk(u.pathname)) throw new BenchError('invalid', 'return 路径写法不对');
    if (u.pathname !== prefix.slice(0, -1) && !u.pathname.startsWith(prefix)) throw new BenchError('invalid', 'return 不在这个台的托管应用路径下');
    return u.pathname + u.search + u.hash;
  };
  /** 签票人此刻还能不能做这个动作：自然人、启用、覆盖对应动作（全局或 bench:<台> 范围授予都算） */
  const acceptActorNow = (issuedBy: string, kind: AcceptKind, bench: BenchEntry): JudgedActor | null => {
    const p = principals().get(issuedBy) as { kind?: string; status?: string; owner?: unknown } | null;
    if (!p || p.kind !== 'person' || p.status !== 'active') return null;
    const actor: JudgedActor = { type: 'principal', id: issuedBy, kind: p.kind, status: p.status, owner: typeof p.owner === 'string' ? p.owner : '' };
    return canBenchAction(actor, ACCEPT_ACTION[kind], bench) ? actor : null;
  };

  app.post('/api/bench-views/:bench/accept-tickets', { action: 'bench-store.accept-request', kind: 'write', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on || !deps.acceptTicketsOn) return acceptOff(res);
    // 先认人（同源 + 登录的自然人），再按 kind 判对应动作：decide 按 accept-decide 判，request 按 accept-request 判
    const who1 = await who(req, res);
    if (!who1) return;
    if (who1.type !== 'principal' || who1.kind !== 'person' || who1.status !== 'active') return forbid(res);
    const bench = getBench(req.params.bench);
    try {
      const spec = acceptItems(req.body);
      // 无权限时不泄露台存不存在：先判权限（台没登记时只剩全局那一档）
      if (!may(who1, ACCEPT_ACTION[spec.kind], bench)) return forbid(res);
      if (!bench) return res.status(404).json({ error: 'bench_not_found' });
      // 回跳地址由签票接口核（回跳页从查询串取来转交）：只认这个台登记的托管应用路径，防开放重定向。放在权限和台登记之后，不泄露台有没有登记应用
      const returnTo = acceptReturnUrl((req.body as Record<string, unknown>).return, bench);
      // 视图版本必须是这个台当前生效的一版：升版之后旧版不能再签票，也不能拿旧票来验
      const store = await benchStore(bench.slug);
      const activeVersion = (await store.getView())?.active_version ?? 0;
      if (spec.version !== activeVersion) throw new BenchError('conflict', `签票只能按当前生效的视图第 ${activeVersion} 版（收到第 ${spec.version} 版），请刷新后重试`);
      // view 必须是那一版视图文档里的一个视图：别给一个不存在的视图签票
      {
        const doc = (await store.getView(spec.version))?.content as { views?: { key?: unknown }[] } | null;
        if (!Array.isArray(doc?.views) || !doc.views.some((v) => v?.key === spec.view)) throw new BenchError('not_found', `这一版视图里没有 ${spec.view} 这个视图`);
      }
      const issued = issueAcceptTicket({ issuedBy: who1.id, bench: bench.slug, benchCreatedAt: bench.created_at, view: spec.view, version: spec.version, kind: spec.kind, items: spec.items, ...(spec.state !== undefined ? { state: spec.state } : {}) });
      if (!issued) return res.status(429).json({ error: 'accept_ticket_limit', message: '未用的验收票太多，稍后再试' });
      return res.json({ bench: bench.slug, ...spec, return: returnTo, ...(spec.state !== undefined ? { state: spec.state } : {}), ticket: issued.ticket, ticket_ref: issued.ref, expiresAt: issued.expiresAt, ttl_ms: ACCEPT_TICKET_TTL_MS });
    } catch (err) {
      if (err instanceof AcceptItemsLimitError || err instanceof AcceptReturnDeniedError) return void res.status(400).json({ error: err.code, message: err.message });
      fail(res, err);
    }
  }));

  app.post('/api/bench-views/:bench/accept-redeem', { action: 'bench-store.accept-decide', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    if (!deps.on || !deps.acceptTicketsOn) return acceptOff(res);
    // 托管应用服务端凭票来兑：这里不要求登录（应用会话没有站内身份），权限按签票人逐项现查
    const bench = getBench(req.params.bench);
    try {
      if (!isObj(req.body) || Object.keys(req.body).some((k) => k !== 'ticket') || typeof req.body.ticket !== 'string') throw new BenchError('invalid', '请求体须为 { ticket }');
      if (!bench) return res.status(404).json({ error: 'bench_not_found' });
      const taken = takeAcceptTicket(req.body.ticket, { bench: bench.slug, benchCreatedAt: bench.created_at });
      if (!taken) throw new BenchError('conflict', '验收票无效、已过期或已用过，请重新在市场页签票');
      const store = await benchStore(bench.slug);
      // 逐项结果，顺序和票上的 items 一致：成功的 { round, ok: true, at }；失败的 { index?, round?, ok: false, error }。
      //   index 是这一项在票里的序号（从 0 数）；round 是市场发过的轮次号——提交待验被拒时市场还没发号，这时没有 round，调用方按 index 对位
      const results: ({ index: number; round: number; ok: true; at: number } | { index: number; round?: number; ok: false; error: string })[] = [];
      for (const [index, item] of taken.items.entries()) {
        // 逐项再核：签票人此刻仍有该动作的权限。提交待验（request）和下结论（decide）分开走：
        //   request：由市场发下一个整数轮次号、写进 accept_rounds 并绑定单号/行号/版本/指纹，同一张单更早的待验轮次置为 superseded；
        //   decide：只认 pending 的轮次（superseded 的拒），指纹对得上，同一事务写 accept_records 并置 decided。
        const actor = acceptActorNow(taken.issuedBy, taken.kind, bench);
        // 没权限：整张票的每一项都会拒（签票人此刻的权限对每一项都一样），逐项记，调用方能对位
        if (!actor) { results.push({ index, ...('round' in item ? { round: item.round } : {}), ok: false, error: 'forbidden' }); continue; }
        // 签票之后视图升了版：旧票不再能验（提交、下结论都一样），调用方须按当前视图重新发起
        const currentView = await store.getView();
        if (!currentView || currentView.active_version !== taken.version) {
          results.push({ index, ...('round' in item ? { round: item.round } : {}), ok: false, error: 'view_version_stale' });
          continue;
        }
        try {
          if (taken.kind === 'request') {
            // 以票里的版本为准（签票时已强制 item.version === taken.version），并在 openRound 写事务内复核当前生效视图版本
            const opened = await store.openRound({ ...(item as AcceptRequestItem), version: taken.version }, { actor: taken.issuedBy, at: Date.now(), note: `验收票 ${taken.ref}：提交待验` });
            if (opened.error) { results.push({ index, ok: false, error: opened.error }); continue; }
            results.push({ index, round: Number(opened.round), ok: true, at: Date.now() });
            continue;
          }
          const dec = item as AcceptDecideItem;
          // 轮次存在性、状态（superseded / decided / not_requested）、指纹、视图版本、提交人全在 decideRound 的同一个写事务里核，不在事务外另读
          const decided = await store.decideRound({ round: dec.round, fingerprint: dec.fingerprint, view: taken.view, version: taken.version, kind: taken.kind, decision: dec.decision, ...(dec.reason !== undefined ? { reason: dec.reason } : {}) }, { actor: taken.issuedBy, at: Date.now(), note: '验收票 ' + taken.ref });
          if (!decided.applied) results.push({ index, round: dec.round, ok: false, error: decided.error ?? 'already_decided' });
          else results.push({ index, round: dec.round, ok: true, at: Date.now() });
        } catch (e) {
          // 轮次号是 accept_records 的主键：并发对同一轮下结论，后到的撞主键 → 只成功一次
          if (e instanceof BenchError && e.code === 'conflict') results.push({ index, ...('round' in item ? { round: item.round } : {}), ok: false, error: 'already_decided' });
          else throw e;
        }
      }
      return res.json({ bench: bench.slug, ticket_ref: taken.ref, kind: taken.kind, results });
    } catch (err) { fail(res, err); }
  }));

  app.get('/api/bench-views/:bench/mcp-grants', { action: 'bench-store.mcp-list', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const judged = await allowActor(req, res, 'bench-store.mcp-list', bench);
    if (!judged) return;
    if (!bench) return void res.status(404).json({ error: 'bench_not_found' });
    const data = listBenchMcp(req.params.bench);
    const actorIds = new Set<string>();
    for (const g of data.grants) for (const t of g.tools) if (t.granted_by) actorIds.add(t.granted_by);
    for (const g of data.effective) for (const t of g.tools) if (t.granted_by) actorIds.add(t.granted_by);
    for (const r of data.requests) { if (r.decided_by) actorIds.add(r.decided_by); if (r.revoked_by) actorIds.add(r.revoked_by); }
    for (const u of data.unmatched) if (u.decided_by) actorIds.add(u.decided_by);
    for (const l of data.log) if (l.actor) actorIds.add(l.actor);
    const actors = Object.fromEntries([...actorIds].map((a) => [a, actorName(a)]));
    res.json({ ...data, names: { actors }, bench: { slug: bench.slug, title: bench.title, workbench_id: bench.workbench_id }, can: { decide: may(judged, 'bench-store.mcp-decide', bench) } });
  }));
  app.put('/api/bench-views/:bench/mcp-grants', { action: 'bench-store.mcp-grant', kind: 'decide', statusNotVerdict: NOT_VERDICT }, on('bench-store.mcp-grant', async (req, _res, _s, actor) => setBenchGrants(req.params.bench, req.body, actor, Date.now())));
  // 「关注」里「台的 MCP 授予申请」卡片照 answer_via 调这里：带来的（from_attention）批成了记进「关注」的答复账，可以顺带记成经验（attention-via.ts）；
  // remember 写得不对在批之前就拒（400，申请不动）。别处直接调的照旧
  // 先后和 on() 一样（判权限、核台登记过），只是 remember 写得不对要回和答复入口同一个 400 remember_invalid
  // 会话申请时写的可能是一张还没开台库的卡片（卡片 id 或 wb-<卡片 id>）：这种申请也批得了——
  //   台没绑部门，只有管理层那一档判得过；批准还要能登记台（和 POST /api/bench-views 带 workbench_id 同一道门），
  //   先核这条申请批得了，再给卡片开台库（标识 wb-<卡片 id>、名字用卡片的），再写授予，一步办成。驳回不开台库。
  app.post('/api/bench-views/:bench/mcp-requests/:id', { action: 'bench-store.mcp-decide', kind: 'decide', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    let bench = getBench(req.params.bench);
    const card = bench ? null : unopenedCard(req.params.bench);
    const judged = await allowActor(req, res, 'bench-store.mcp-decide', bench);
    if (!judged) return;
    const actor = auditActor(req, idOf(judged));
    if (!bench && !card) return res.status(404).json({ error: 'bench_not_found' });
    const slug = bench ? bench.slug : cardSlug(card!.workbench_id);
    try {
      const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : NaN;
      if (!Number.isInteger(id) || id < 1) throw new BenchError('not_found', '没有这条申请');
      const opening = !!card && req.body?.approve === true;
      // 开台库之前先把拒的情形都排除掉（还没碰「关注」的答复账）：不能登记台的 403；这条申请批不了的照常 404 / 409
      if (opening && !everywhere(judged, 'bench-store.bench-create')) return void forbid(res);
      if (opening) checkBenchRequest(slug, id, true);
      const answer = req.body?.approve === true ? 'approve' : req.body?.approve === false ? 'reject' : '';
      const via = answer ? await viaBegin(req, 'bench-mcp', `${req.params.bench}:${id}`, answer) : { ok: true as const, plan: null };
      if (!via.ok) return void res.status(via.status).json(via.body);
      let opened: { slug: string; title: string } | null = null;
      if (opening) {
        const b = createBench({ workbench_id: card!.workbench_id }, actor, Date.now());
        bench = b; opened = { slug: b.slug, title: b.title };
      }
      if (bench) await benchStore(slug);
      const out = await decideBenchRequest(slug, id, req.body?.approve, actor, req.body?.note, Date.now());
      const body = opened ? { ...(out as object), opened_bench: opened } : out;
      const remembered = await viaSettle(req, via.plan, 200, body, async (r) => ({ actor: await actorOf(r) }));
      res.json(remembered ? { ...(body as object), remember: remembered } : body);
    } catch (e) { fail(res, e); }
  }));

  // #1456 第三片：一个数据集最近的写入批次，每行带「这个人现在能不能撤」。读是 dataset-list 的门；
  // 「能不能撤」按 undoWrite 同一口径由服务端判：本人提交的，或有该台管理员判权（mcp-decide，和撤销路由同一个判法）。
  // 页面只照应答出按钮；真正的撤销在 POST …/writes/:writeId/undo 的事务里再核一遍。
  app.get('/api/bench-views/:bench/datasets/:name/writes', { action: 'bench-store.dataset-list', kind: 'read', statusNotVerdict: NOT_VERDICT }, wrap(async (req, res) => {
    const bench = getBench(req.params.bench);
    const judged = await allowActor(req, res, 'bench-store.dataset-list', bench);
    if (!judged) return;
    if (!bench) return void res.status(404).json({ error: 'bench_not_found' });
    try {
      const rawLim = req.query.limit;
      const lim = rawLim === undefined ? 50 : typeof rawLim === 'string' && /^[1-9]\d{0,2}$/.test(rawLim) ? Number(rawLim) : NaN;
      if (!Number.isSafeInteger(lim)) throw new BenchError('invalid', 'limit 须为 1～500 的整数');
      const s = await benchStore(req.params.bench);
      res.json({ writes: await s.datasetWrites(req.params.name, { actor: idOf(judged), benchAdmin: may(judged, 'bench-store.mcp-decide', bench) }, lim) });
    } catch (e) { fail(res, e); }
  }));

  // —— 留痕 ——
  app.get('/api/bench-views/:bench/log', { action: 'bench-store.log-list', kind: 'read', statusNotVerdict: NOT_VERDICT }, on('bench-store.log-list', async (_req, _res, s) => ({ changes: await s.changes(100), writes: await s.writes(100) })));
}