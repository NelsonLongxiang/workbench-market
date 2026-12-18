/**
 * 自产台的数据与文件：/api/apps/:slug/data（提交、列表、软删）和 /api/apps/:slug/files（上传、列表、改备注、下载、软删）。
 * 原样搬自 index.ts，一个字没改，只多了两格缩进。台的登记与生命周期在 apps.ts。
 *
 * 八条在 index.ts 里分七段，中间只夹着分页参数、数据契约、上传落盘与类型核对这些函数和常量，没有别的路由或中间件，
 * 在原来最后一段（下载）的位置注册，路由的挂载顺序不变。
 * 提交数据和上传文件不经写总门（台的匿名提交面）；删数据、改备注、删文件有管理员守卫。
 * 读（数据列表、文件列表、下载）要本台的台令牌（X-App-Token，属于路径里的台）、管理员（口令或管理员登录，同源）或本机命令行；
 * 下载另认登录门签给本台页面的查看凭证（wm_av，沙箱页的下载链接和图片带不了头）。都不满足 403，先于查台，台在不在应答一样。
 * WM_APP_DATA_READ=warn 时照旧放行，只按路由和调用方类别计数、留痕（上线过渡用）。
 *
 * app 是 HTTP 服务，不是 Express 应用本身：注册的写法和 Express 一样，路由挂在调用那一刻的位置，注册可以撤销。
 * index.ts 里还在用的（数据写入核心和文件入库核心也给 MCP 工具用）经第二个参数传进来；处理函数照旧用原来的名字。
 */
import type express from 'express';
import type multer from 'multer';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { dataDir, type AppRow } from '../db.ts';
import type { AppDataService } from '../services/app-data.ts';
import { HttpError } from '../errors.ts';
import { hasLoginCredential } from '../request-person.ts';
import {
  bindAppDataReadInstance,
  evaluateAppDataReadScope,
  type AppDataReadAction,
  type AppDataReadAdapterDeps,
  type AppDataReadMode,
  type AppDataReadScope,
} from '../app-data-read-scope.ts';

export type { AppDataReadMode, AppDataReadScope } from '../app-data-read-scope.ts';

/** 路径里的数据号、文件号（#955）：只收十进制正整数（不带前导零、符号、空白、小数点、指数和十六进制），别的写法当作没有这一行（调用方回 404） */
export function rowIdParam(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}
/** #1587 第 2 片：列表的 stale 筛选。只认 true/false/1/0（大小写不限）；没给是不过滤。别的写法抛 400，不当成 true */
export function staleOnlyParam(raw: unknown, bad: (m: string) => never): boolean {
  if (raw === undefined || raw === null || raw === '') return false;
  const v = String(raw).toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return bad('stale 只能是 true 或 false');
}

/** 启动时读一次 WM_APP_DATA_READ：没设或空是 enforce，别的值抛错（装配方拒绝启动） */
export function appDataReadMode(raw: string | undefined): AppDataReadMode {
  const v = (raw ?? '').trim();
  if (v === '' || v === 'enforce') return 'enforce';
  if (v === 'warn') return 'warn';
  throw new Error(`WM_APP_DATA_READ 只能是 enforce 或 warn（缺省 enforce），现在是 ${JSON.stringify(v)}`);
}

/** 读守卫要用的判定，由装配方给（台令牌、管理员认定、本机命令行、登录门的查看凭证都在 index.ts / login-gate.ts） */
export type AppDataReadDeps = AppDataReadAdapterDeps;

/** 告警模式的计数：按路由 × 调用方类别。不记正文、不记凭据 */
const warnCounts = new Map<string, number>();
export function appDataReadWarnCounts(): Record<string, number> { return Object.fromEntries(warnCounts); }

const READ_DENIED = { error: 'app_read_denied', message: '读台的数据和附件要本台的台令牌、管理员或本机命令行' };

type AppFileInput = { path: string; size: number; name: string; reportedMime: string; createdBy: string; note: string; sha256?: string };

/** 从 index.ts 传进来的：台的查找、数据写入核心（MCP app_data_submit 也用）、分页参数、文件容量、上传中间件、文件名修复、文件入库核心（MCP 上传也用）、守卫。 */
export interface AppDataDeps {
  /** forWrite：正在删除的台写入回 409（读按不存在 404） */
  getApp: (slug: string, forWrite?: boolean) => AppRow;
  submitAppData: (a: AppRow, input: { data: unknown; createdBy?: unknown; idempotencyKey?: unknown; submitterTicket?: unknown; subject?: string; channel: { name: 'app-data.rest' | 'app-data.tool'; hasCredential: boolean } }) => Promise<{ status: number; body: Record<string, unknown> }>;
  pageLimit: (v: unknown, def?: number, max?: number) => number;
  pageBeforeId: (v: unknown) => number;
  appFilesQuota: (slug: string) => Promise<{ files_used: number; files_max: number; files_left: number; max_file_bytes: number; mcp_max_base64_chars: number }>;
  APP_FILES_MAX: number;
  upload: multer.Multer;
  fixFileName: (s: string) => string;
  appFileStoreCore: (slug: string, f: AppFileInput) => Promise<object>;
  /**
   * #1587：台文件取内容的唯一出口（ETag / Range / 下载热度都在它里面）。浏览器 GET 经它送文件，
   * 这里只负责把自己的安全头和 inline/attachment 判定带过去。
   */
  sendStoredFile: (req: express.Request, res: express.Response, f: { abs: string; size: number; mime: string; name: string; sha256?: string; noStore?: boolean; appFile?: { id: number; slug: string; ticketChain?: string }; contentDisposition?: string; extraHeaders?: Record<string, string> }) => Promise<void>;
  adminGuard: (req: express.Request, res: express.Response) => boolean;
  bad: (msg: string) => never;
  read: AppDataReadDeps;
  /**
   * #266 §3.2 单文件下载票：签发。给了才开 `POST /api/apps/:slug/files/:id/dl-ticket`。
   * 不提供时这条路由不注册（行为与加这一片之前完全一致）。
   */
  issueDlTicket?: (a: AppRow, fileId: number, maxUses: number | undefined) => { ticket: string; ref: string; expires_at: number };
  /** 用票：票绑台与文件，通过则扣一次（扣与判在同一处，见 app-dl-tickets.ts） */
  dlTicketOk?: (a: AppRow, fileId: number, presented: string) => boolean;
  admittedByAppDlTicket?: (req: express.Request) => boolean;
}

export function registerAppDataRoutes(app: HttpService, deps: AppDataDeps): void {
  const { getApp, submitAppData, pageLimit, pageBeforeId, appFilesQuota, APP_FILES_MAX, upload, fixFileName, appFileStoreCore, adminGuard, bad, read } = deps;

  /** 读守卫（#266 D1 只读内部适配）：先于查台。放行返回只读 scope；拒绝时已回 403 */
  async function readAllowed(req: express.Request, res: express.Response, route: string, action: AppDataReadAction, download: boolean): Promise<AppDataReadScope | null> {
    // #266 §3.2：单文件下载票只有在单文件下载路由上认；票绑台与文件，这里把「本请求的台与文件」交给验票钩子
    const dlTicket = deps.dlTicketOk && download && action === 'app-data.download' && route.endsWith('/files/:id')
      ? (slug: string, fileId: number, presented: string): boolean => {
          let app: AppRow;
          try { app = getApp(slug); } catch { return false; }
          return deps.dlTicketOk!(app, fileId, presented);
        }
      : undefined;
    const scope = await evaluateAppDataReadScope({ req, route, action, download, deps: dlTicket ? { ...read, dlTicketOk: dlTicket } : read, hasLoginCredential, warnCounts,
      admittedByAppDlTicket: deps.admittedByAppDlTicket?.(req) });
    if (!scope.guard.allowed) {
      read.onReadScope?.(scope);
      res.status(403).set('Cache-Control', 'no-store').json(READ_DENIED);
      return null;
    }
    return scope;
  }
  /** 仅在原守卫放行后复用既有 getApp 查找：成功时关联稳定台实例，失败（如 404）保留 instance=null 并原样抛错 */
  const resolveTargetApp = (slug: string, scope: AppDataReadScope): AppRow => {
    try {
      const a = getApp(slug);
      read.onReadScope?.(bindAppDataReadInstance(scope, a), a);
      return a;
    } catch (e) {
      read.onReadScope?.(scope);
      throw e;
    }
  };
  /** 读路由：先过守卫再执行；处理函数里抛的错交给统一出口 */
  /** 台数据与附件的读：放不放行看台令牌（不是登录身份），401、403、200 都不拿来和统一判定比 */
  const APP_READ_DECIDES = '台数据与附件的读按台令牌或管理员判：带台令牌的匿名也能读，403 不是登录身份的结论';
  // 处理函数可以是异步的（台数据的接口都是异步的）：同步抛的、异步拒的都交给 next，和原来同步抛错走同一个错误处理
  type Handler = (req: express.Request, res: express.Response, next: express.NextFunction) => unknown;
  type GuardedReadHandler = (req: express.Request, res: express.Response, scope: AppDataReadScope) => unknown;
  const run = (fn: Handler, req: express.Request, res: express.Response, next: express.NextFunction): void => {
    try { Promise.resolve(fn(req, res, next)).catch(next); } catch (e) { next(e); }
  };
  const aw = (fn: Handler): express.RequestHandler => (req, res, next) => run(fn, req, res, next);
  const guardedRead = (route: string, action: AppDataReadAction, download: boolean, fn: GuardedReadHandler): express.RequestHandler => (req, res, next) => {
    readAllowed(req, res, route, action, download).then((scope) => { if (scope) run((r, s) => fn(r, s, scope), req, res, next); }, next);
  };
  app.post('/api/apps/:slug/data', { action: 'app-data.submit', kind: 'write' }, aw(async (req, res) => {
    const a = getApp(req.params.slug, true);
    const b = req.body ?? {};
    // 兼容 {data: {...}} 或直接 {...} 两种形态；幂等键只认信封字段或 Idempotency-Key 头（直接形态的字段都算数据）
    const envelope = b.data !== undefined && b.data !== null;
    const out = await submitAppData(a, {
      data: envelope ? b.data : b,
      createdBy: b.created_by,
      idempotencyKey: req.get('idempotency-key') ?? (envelope ? b.idempotency_key : undefined),
      // 8f-2：提交人票据只认信封字段（直接形态的字段都算数据）
      submitterTicket: envelope ? b.submitter_ticket : undefined,
      channel: { name: 'app-data.rest', hasCredential: hasLoginCredential(req) },
    });
    res.status(out.status).json(out.body);
  }));

  app.get('/api/apps/:slug/data', { action: 'app-data.list', kind: 'read', statusNotVerdict: APP_READ_DECIDES }, guardedRead('GET /api/apps/:slug/data', 'app-data.list', false, async (req, res, scope) => {
    const a = resolveTargetApp(req.params.slug, scope);
    const limit = pageLimit(req.query.limit);
    const beforeId = pageBeforeId(req.query.before_id);
    const rows = beforeId > 0
      ? await svc<AppDataService>('appData').dataPage(a.slug, beforeId, limit)
      : await svc<AppDataService>('appData').dataPage(a.slug, 0, limit);
    const items = (rows as { id: number; data: string; created_by: string; created_at: string }[]).map((r) => ({
      id: r.id, data: JSON.parse(r.data || '{}'), created_by: r.created_by, created_at: r.created_at,
    }));
    const has_more = rows.length === limit;
    res.set('Cache-Control', 'no-store'); // #266 A16：台的业务数据，和下载、被拒一样不进任何缓存
    res.json({ slug: a.slug, items, count: items.length, has_more, next_before_id: has_more ? items[items.length - 1].id : null });
  }));

  app.post('/api/apps/:slug/files', { action: 'app-data.upload', kind: 'write' }, aw(async (req, res, next) => {
    getApp(req.params.slug, true);
    // 先查文件数再收文件，满了不落盘
    const quota = await appFilesQuota(req.params.slug);
    if (quota.files_left <= 0) return res.status(413).json({ error: `该台文件数已达上限（${APP_FILES_MAX}）`, quota });
    upload.single('file')(req, res, (err: any) => run(async () => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '文件超 100MB 上限' });
        return res.status(400).json({ error: `上传失败：${err.message}` });
      }
      const a = getApp(req.params.slug, true);
      if (!req.file) bad('缺少 file 字段（multipart/form-data）');
      const created_by = typeof req.body?.created_by === 'string' ? req.body.created_by.trim().slice(0, 128) : '';
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
      res.status(201).json(await appFileStoreCore(a.slug, { path: req.file!.path, size: req.file!.size, name: fixFileName(req.file!.originalname), reportedMime: req.file!.mimetype || '', createdBy: created_by, note }));
    }, req, res, next));
  }));

  app.get('/api/apps/:slug/files', { action: 'app-data.files', kind: 'read', statusNotVerdict: APP_READ_DECIDES }, guardedRead('GET /api/apps/:slug/files', 'app-data.files', false, async (req, res, scope) => {
    const a = resolveTargetApp(req.params.slug, scope);
    const limit = pageLimit(req.query.limit);
    const beforeId = pageBeforeId(req.query.before_id);
    const staleOnly = staleOnlyParam(req.query.stale, bad);
    const more = { value: false };
    const rows = await svc<AppDataService>('appData').filePage(a.slug, beforeId, limit, staleOnly, more);
    const items = (rows as any[]).map((r) => ({ ...r, url: `/api/apps/${a.slug}/files/${r.id}` }));
    res.set('Cache-Control', 'no-store'); // #266 A16：附件列表里的地址可带查看凭证，同样不进任何缓存
    res.json({ slug: a.slug, items, count: items.length, has_more: more.value, next_before_id: more.value ? items[items.length - 1].id : null, quota: await appFilesQuota(a.slug) });
  }));

  // #132 P0①：note 更新面（PATCH）
  app.patch('/api/apps/:slug/files/:id', { action: 'app-data.file-note', kind: 'admin' }, aw(async (req, res) => {
    if (!adminGuard(req, res)) return; // #193 F3：写面人审（读开放·写删人审）
    if (!adminGuard(req, res)) return; // #193 F3：写面人审（读开放·写删人审）
    const a = getApp(req.params.slug, true);
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : undefined;
    if (note === undefined) bad('note 必填（字符串）');
    const id = rowIdParam(req.params.id);
    if (id === null) throw new HttpError(404, `file not found: ${req.params.id}`);
    await svc<AppDataService>('appData').serialWrites(a.slug, async () => { // 查在不在 → 改，排在这个台的写入队里
      const hit = await svc<AppDataService>('appData').fileById(id, a.slug);
      if (!hit) throw new HttpError(404, `file not found: ${req.params.id}`);
      await svc<AppDataService>('appData').fileUpdateNote(id, a.slug, note!);
    });
    res.json({ ok: true, id, note });
  }));

  // #132 P0③：软删面（deleted_at 置位·原行保审计·列表过滤）
  app.delete('/api/apps/:slug/files/:id', { action: 'app-data.file-delete', kind: 'admin' }, aw(async (req, res) => {
    if (!adminGuard(req, res)) return; // #193 F3
    if (!adminGuard(req, res)) return; // #193 F3
    const a = getApp(req.params.slug, true);
    // 软删附件排在这个台的写入队里：契约「查附件在不在 → 插入提交」中间不会被它插进来（不会写进引用了已删附件的提交）
    const id = rowIdParam(req.params.id);
    if (id === null) throw new HttpError(404, `file not found: ${req.params.id}`);
    await svc<AppDataService>('appData').serialWrites(a.slug, async () => {
      const hit = await svc<AppDataService>('appData').fileById(id, a.slug);
      if (!hit) throw new HttpError(404, `file not found: ${req.params.id}`);
      if (!(await svc<AppDataService>('appData').fileSoftDelete(id, a.slug))) throw new HttpError(404, `file not found: ${req.params.id}`); // #193 F5：幂等假绿修（不存在→404）
    });
    res.json({ ok: true, id, deleted: 'soft' });
  }));

  app.delete('/api/apps/:slug/data/:id', { action: 'app-data.delete', kind: 'admin' }, aw(async (req, res) => {
    if (!adminGuard(req, res)) return; // #193 F3
    if (!adminGuard(req, res)) return; // #193 F3
    const a = getApp(req.params.slug, true);
    const id = rowIdParam(req.params.id);
    if (id === null || !(await svc<AppDataService>('appData').serialWrites(a.slug, () => svc<AppDataService>('appData').dataSoftDelete(id, a.slug)))) throw new HttpError(404, `data not found: ${req.params.id}`); // #193 F5；#955 别的数字写法同不存在
    res.json({ ok: true, id, deleted: 'soft' });
  }));

  // #266 §3.2：给单文件签一张下载票。读权限与下载同一套判（guardedRead + download=true），
  // 签出来的票只对这一个文件有效、10 分钟、有限次数（见 app-dl-tickets.ts）。
  const issueDlTicket = deps.issueDlTicket;
  if (issueDlTicket) {
    app.post('/api/apps/:slug/files/:id/dl-ticket', { action: 'app-data.download', kind: 'read', statusNotVerdict: APP_READ_DECIDES }, guardedRead('POST /api/apps/:slug/files/:id/dl-ticket', 'app-data.download', true, async (req, res, scope) => {
      const a = resolveTargetApp(req.params.slug, scope);
      const id = rowIdParam(req.params.id);
      const row = id === null ? null : await svc<AppDataService>('appData').fileById(id, a.slug) as any;
      if (!row) throw new HttpError(404, `file not found: ${req.params.id}`);
      const b = req.body ?? {};
      if (b.max_uses !== undefined && typeof b.max_uses !== 'number') bad('max_uses 要是整数');
      const out = issueDlTicket(a, row.id, b.max_uses === undefined ? undefined : Number(b.max_uses));
      res.set('Cache-Control', 'no-store');
      res.json({ ticket: out.ticket, ref: out.ref, expires_at: out.expires_at, url: `/api/apps/${a.slug}/files/${row.id}?dl=${out.ticket}` });
    }));
  }

  app.get('/api/apps/:slug/files/:id', { action: 'app-data.download', kind: 'read', statusNotVerdict: APP_READ_DECIDES }, guardedRead('GET /api/apps/:slug/files/:id', 'app-data.download', true, async (req, res, scope) => {
    const a = resolveTargetApp(req.params.slug, scope);
    const id = rowIdParam(req.params.id); // #955：别的数字写法和不存在的号一样 404
    const row = id === null ? null : await svc<AppDataService>('appData').fileById(id, a.slug) as any;
    if (!row) throw new HttpError(404, `file not found: ${req.params.id}`);
    // 附件下载语义（原始文件名）——inline 由 mime 决定，避免 XSS：非白名单 mime 强制 attachment
    const inlineOk = /^(image\/(png|jpeg|webp|gif)|application\/pdf|text\/(plain|csv|markdown))$/.test(row.mime); // hotfix：effMime 未定义（#134 stash 舞连带残留）
    // #215 族修（属主实测「点下载变新标签页访问二进制」）：存储 mime 存错（xlsx 存 text/plain）时 inline 白名单误放——按扩展名强制 attachment
    // 仅二进制容器/归档扩展名强制 attachment（xlsx 存伪 mime 的 #215 防 XSS 线）；png/jpeg/webp/gif/pdf/csv 是 README 契约白名单 inline 面，不在此列
    const BIN_EXT = /\.(xlsx|xls|docx|doc|zip|rar|7z|gz|tar|7z|bz2|xz)$/i.test(row.original_name || '');
    const disp = (inlineOk && !BIN_EXT) ? 'inline' : 'attachment';
    // #266（A16/A21）：附件是这个台的业务数据——不进任何缓存，不随 Referer 外带下载地址（下载链接里可能带着查看凭证 wm_av）；
    // 就算 inline 打开也执行不了脚本、碰不到同源。图片要能直接在标签页里看（Firefox 的图片文档受 img-src 约束），所以留 img-src 'self'；
    // PDF 不加 sandbox：Chrome 的 PDF 阅读器在 sandbox 下打不开（整页被拦），PDF 本来也跑不了页面脚本
    // #1587：经 sendStoredFile 送出（强 ETag、单段 Range、下载热度都记在那唯一一处）。上面的安全头一条不少地带过去。
    await deps.sendStoredFile(req, res, {
      abs: join(dataDir, row.storage_path), size: row.size, mime: row.mime || 'application/octet-stream', name: row.original_name,
      appFile: { id: row.id, slug: a.slug, ...(scope.guard.via === 'dl-ticket' && typeof req.query.dl === 'string' ? { ticketChain: `ticket:${createHash('sha256').update(req.query.dl).digest('hex')}` } : {}) }, noStore: true,
      contentDisposition: `${disp}; filename*=UTF-8''${encodeURIComponent(row.original_name || 'file')}`,
      extraHeaders: {
        'referrer-policy': 'no-referrer',
        'content-security-policy': `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'${row.mime === 'application/pdf' && disp === 'inline' ? '' : '; sandbox'}`,
      },
    });
  }));
}
