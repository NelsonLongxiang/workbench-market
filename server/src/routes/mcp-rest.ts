/**
 * MCP 内嵌的 REST：OpenAPI 文档（/openapi.json 与 /api/mcp-rest/openapi.json）、工具调用、台文件的上传列表下载、台数据、SOP run 与附件。
 * 原样搬自 index.ts，一个字没改，只多了两格缩进。十一条在 index.ts 里分三段，中间只夹着资源接口用的常量和函数
 * （MCP_REST_BASE、会话与授权、审计、sha 缓存、二进制下载、run 读授权、id 参数），在原来最后一段（SOP run）的位置注册，路由的挂载顺序不变。
 * 认证是 MCP 会话令牌，授权映射到工具 grants；会话认定、工具执行、审计都留在 index.ts（/mcp 也用），经参数传进来。
 *
 * app 是 HTTP 服务，不是 Express 应用本身：注册的写法和 Express 一样，路由挂在调用那一刻的位置，注册可以撤销。
 */
import type express from 'express';
import type multer from 'multer';
import { createHash } from 'node:crypto';
import { createWriteStream, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { isStartupProbeRequest } from '../startup-security-self-probe.ts';
import { dataDir, type AppRow, type SopRunRow } from '../db.ts';
import type { AppDataService } from '../services/app-data.ts';
import type { SopService } from '../services/sop.ts';
import { HttpError } from '../errors.ts';
import { IMAGE_LIMITS } from '../bench-image.ts';
import type { ImageIngestResult } from '../services/bench-image-ingest.ts';
import { expectedSha256, uploadIntegrity } from '../upload-integrity.ts';
import type { UploadTicket } from '../upload-tickets.ts';
import type { DownloadTicket } from '../download-tickets.ts';
import { uploadNameOk, UPLOAD_NAME_INVALID } from '../upload-file-name.ts';

type McpSess = { id: number; name: string; grants: string[] };
type McpChannel = 'mcp' | 'rest';
type AppFileInput = { path: string; size: number; name: string; reportedMime: string; createdBy: string; note: string; sha256?: string };

/** 从 index.ts 传进来的：异步包装、OpenAPI 的处理函数、会话认定与审计、工具名单与执行、入口地址、资源接口的会话授权与执行、
 *  台的查找与文件配额、上传的落盘位置与中间件、文件入库核心、sha256、二进制下载、run 的读授权、id 参数与读能力头。 */
export interface McpRestDeps {
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => express.RequestHandler;
  serveMcpOpenApi: express.RequestHandler;
  mcpGatewaySession: (req: express.Request, res: express.Response) => McpSess | null | undefined;
  mcpAudit: (sess: McpSess | null, channel: McpChannel, method: string, tool: string, ok: boolean, error: string, durationMs: number, args: unknown) => void;
  mcpRegisteredNames: () => Promise<Set<string>>;
  MCP_REST_DENIED_HINT: string;
  mcpInvokeTool: (sess: McpSess | null, toolName: string, args: any, channel: McpChannel, origin: string, t0?: number) => Promise<any>;
  mcpPublicOrigin: (req: express.Request) => string;
  mcpRestSession: (req: express.Request, res: express.Response, tool: string, op: string) => McpSess | null | undefined;
  /** 会话能不能对这个台用这个工具（只授权了 工具@台 的，台外不行） */
  mcpToolAllowsApp: (sess: McpSess | null, toolName: string, slug: string) => boolean;
  /** 会话能不能对这个 SOP run 所属的台用这个工具（只授权了 sop_run_get@台 的，先于 runIdParam 用原始参数核） */
  mcpToolAllowsSopRun: (sess: McpSess | null, toolName: string, rawRunId: unknown) => boolean;
  mcpRestRun: (sess: McpSess | null, tool: string, op: string, auditArgs: unknown, fn: () => Promise<void> | void) => Promise<void>;
  bad: (msg: string) => never;
  /** forWrite：正在删除的台写入回 409 */
  getApp: (slug: string, forWrite?: boolean) => AppRow;
  appFilesQuota: (slug: string) => Promise<object & { files_left: number }>;
  APP_FILES_MAX: number;
  UPLOAD_MAX: number;
  uploadMonthDir: () => string;
  uploadFileName: (originalName: string) => string;
  appFileStoreCore: (slug: string, f: AppFileInput) => Promise<{ id: number; url: string } & Record<string, unknown>>;
  MCP_REST_BASE: string;
  upload: multer.Multer;
  fixFileName: (s: string) => string;
  fileSha256: (abs: string) => Promise<string>;
  sendStoredFile: (req: express.Request, res: express.Response, f: { abs: string; size: number; mime: string; name: string; sha256?: string; onSha?: (sha: string) => void; noStore?: boolean; appFile?: { id: number; slug: string; ticketChain?: string }; contentDisposition?: string; extraHeaders?: Record<string, string> }) => Promise<void>;
  restFileItem: (slug: string, r: any) => any;
  mcpRestRunReadable: (req: express.Request, sess: McpSess | null, runId: number) => Promise<boolean>;
  runIdParam: (v: unknown) => number;
  runReadCapHeader: (req: express.Request) => string | undefined;
  sopRunRow: (id: number) => SopRunRow;
  /** 上传票（先申请、再直传）：用票（拿到即作废）、复核发票的会话和授权、技能文件的暂存 */
  takeUploadTicket: (token: unknown) => UploadTicket | null;
  uploadTicketSession: (t: UploadTicket) => McpSess | null | 'denied';
  /** 下载票（#1055）：用票（扣一次）、作废、用票时再核会话/授权/台/文件 */
  takeDownloadTicket: (token: unknown) => DownloadTicket | null;
  dropDownloadTicket: (token: unknown) => void;
  openDownloadTicket: (t: DownloadTicket) => Promise<{ ok: true; sess: McpSess | null; abs: string; file: { name: string; mime: string; size: number } } | { ok: false; sess: McpSess | null; why: string }>;
  /** 没有这张票的请求：进有界的拒绝聚合（不带票、不带来源） */
  noteDownloadRejected: () => void;
  skillStageIncomingPath: () => string;
  skillStageFromFile: (tmpAbs: string, size: number, sha: string) => Record<string, unknown>;
  /** 大结果给引用（渐进开放第 5 步）：结果大就换成引用；拿引用去取时按会话和原工具再判一次 */
  mcpByRef: (sess: McpSess | null, toolName: string, args: any, out: unknown, origin: string) => unknown;
  mcpResultAccess: (sess: McpSess | null, id: unknown) => { kind: 'ok'; row: { id: string; tool: string; sha256: string; bytes: number; body: string } } | { kind: 'missing' } | { kind: 'denied'; tool: string };
  /** #1114 图片入库：判这个会话对这个台有没有 image_ingest 写权限，以及执行入库核心 */
  benchImageTarget: (sess: McpSess | null, rawBench: unknown) => string | null;
  benchImageIngest: (input: { bench: string; sessionId: number | null; actor: string; buf: Buffer; declaredSha256: string; filename?: string }) => Promise<ImageIngestResult>;
}

/** 这一域只认网关的 MCP 会话令牌和工具授权（不是登录身份）：401、403 是会话的结论，不和统一判定比 */
const MCP_SESSION_DECIDES = 'MCP 会话令牌与工具授权由网关判，不是登录身份的结论';
/** 上传票的直传：票本身就是凭据，用票时再核发票的会话和授权；404、403 是票和会话的结论，不和统一判定比 */
/** 下载票：票本身就是凭据（短时、限次、只绑一份文件），用票时再核发票的会话、授权、台和文件；404 是票的结论，不是登录身份的结论 */
const DOWNLOAD_TICKET_DECIDES = '下载票本身就是凭据（2 分钟、限次、只绑一份文件），用票时再核发票的会话、授权、台和文件，不是登录身份的结论';
const UPLOAD_TICKET_DECIDES = '上传票本身就是凭据（只能用一次、10 分钟过期），用票时再核发票的会话和授权，不是登录身份的结论';

export function registerMcpRestRoutes(app: HttpService, deps: McpRestDeps): void {
  const { wrap, serveMcpOpenApi, mcpGatewaySession, mcpAudit, mcpRegisteredNames, MCP_REST_DENIED_HINT, mcpInvokeTool, mcpPublicOrigin, mcpRestSession, mcpToolAllowsApp, mcpToolAllowsSopRun, mcpRestRun, bad, getApp, appFilesQuota, APP_FILES_MAX, UPLOAD_MAX, uploadMonthDir, uploadFileName, appFileStoreCore, MCP_REST_BASE, upload, fixFileName, fileSha256, sendStoredFile, restFileItem, mcpRestRunReadable, runIdParam, sopRunRow, runReadCapHeader, takeUploadTicket, uploadTicketSession, skillStageIncomingPath, skillStageFromFile, mcpByRef, mcpResultAccess, takeDownloadTicket, dropDownloadTicket, openDownloadTicket, noteDownloadRejected, benchImageTarget, benchImageIngest } = deps;
  app.get('/openapi.json', { action: 'mcp-rest.openapi', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, serveMcpOpenApi);
  app.get('/api/mcp-rest/openapi.json', { action: 'mcp-rest.openapi', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, serveMcpOpenApi);
  // 拿引用去取大结果（渐进开放第 5 步）：只给建它的会话；按原工具再判一次授权。别的会话的、过期的、不存在的同一个 404
  app.get('/api/mcp-rest/results/:id', { action: 'mcp-rest.result-get', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const t0 = Date.now();
    const sess = mcpGatewaySession(req, res);
    if (sess === undefined) return;
    const acc = mcpResultAccess(sess, req.params.id);
    if (acc.kind === 'missing') {
      mcpAudit(sess, 'rest', 'results/get', '', false, 'result not found', Date.now() - t0, null);
      return res.status(404).json({ error: '没有这个结果（编号不对、已过期，或者不是本会话的）：重新调原来的工具' });
    }
    if (acc.kind === 'denied') {
      mcpAudit(sess, 'rest', 'results/get', acc.tool, false, 'not granted', Date.now() - t0, null);
      return res.status(403).json({ error: `本会话已经没有 ${acc.tool} 的授权，取不了它的结果`, hint: MCP_REST_DENIED_HINT });
    }
    mcpAudit(sess, 'rest', 'results/get', acc.row.tool, true, '', Date.now() - t0, null);
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ETag: `"${acc.row.sha256}"`, 'X-Content-Sha256': acc.row.sha256 });
    res.send(acc.row.body);
  }));
  app.post('/api/mcp-rest/tools/:name', { action: 'mcp-rest.tool-call', kind: 'write', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const t0 = Date.now();
    const sess = mcpGatewaySession(req, res);
    if (sess === undefined) return;
    const toolName = req.params.name;
    const args = req.body === undefined ? {} : req.body;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      mcpAudit(sess, 'rest', 'tools/call', toolName, false, '请求体须为 JSON 对象', Date.now() - t0, null);
      throw new HttpError(400, '请求体须为 JSON 对象（即工具参数）');
    }
    if (!(await mcpRegisteredNames()).has(toolName)) {
      mcpAudit(sess, 'rest', 'tools/call', toolName, false, 'unknown tool', Date.now() - t0, args);
      throw new HttpError(404, `未知工具: ${toolName}`, { hint: MCP_REST_DENIED_HINT });
    }
    const r = await mcpInvokeTool(sess, toolName, args, 'rest', mcpPublicOrigin(req), t0);
    if (r.kind === 'not_granted') throw new HttpError(403, `会话未获授权调用 ${toolName}`, { hint: MCP_REST_DENIED_HINT });
    if (r.kind === 'ok') {
      // 上游工具自报 isError：工具级失败，按上游错误回 502，结果原样附上
      if (r.upstream && r.out && typeof r.out === 'object' && (r.out as any).isError === true) return res.status(502).json({ error: `上游工具 ${toolName} 执行失败`, result: r.out });
      return res.json(mcpByRef(sess, toolName, args, r.out, mcpPublicOrigin(req)) ?? null);
    }
    // 本地工具错误走统一错误出口（HttpError 状态码 + 具名字段如 violations；校验类普通 Error → 400）；上游传输失败 → 502
    if (r.upstream && !(r.error instanceof HttpError)) return res.status(502).json({ error: String(r.error?.message ?? r.error).slice(0, 200) });
    throw r.error;
  }));

  // 上传（原始字节）：PUT /api/mcp-rest/apps/<slug>/files/<文件名>，请求体即文件内容，边收边算 sha256 边落盘，不整包进内存
  app.put('/api/mcp-rest/apps/:slug/files/:name', { action: 'mcp-rest.file-upload', kind: 'write', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    res.setHeader('connection', 'close'); // 提前拒绝（401/403/404/413）时不再读剩余请求体
    const sess = mcpRestSession(req, res, 'app_files_upload', 'file_upload');
    if (sess === undefined) return;
    const name = String(req.params.name ?? '').trim();
    // #452：只授权了 app_files_upload@台 的会话，台外一律在查台与读流之前 403（零落盘、不泄露台存在性）
    if (!mcpToolAllowsApp(sess, 'app_files_upload', String(req.params.slug ?? ''))) {
      mcpAudit(sess, 'rest', 'rest/file_upload', 'app_files_upload', false, 'not granted: workbench scope', 0, { slug: req.params.slug, name });
      return res.status(403).json({ error: '会话未获授权：file_upload 需要工具 app_files_upload 对这个台的授权', required_tool: 'app_files_upload', hint: MCP_REST_DENIED_HINT });
    }
    const note = typeof req.query.note === 'string' ? req.query.note.trim().slice(0, 500) : '';
    const createdBy = typeof req.query.created_by === 'string' && req.query.created_by.trim() ? req.query.created_by.trim().slice(0, 128) : (sess ? `mcp:${sess.name}` : '');
    await mcpRestRun(sess, 'app_files_upload', 'file_upload', { slug: req.params.slug, name }, async () => {
      if (!uploadNameOk(name)) bad(UPLOAD_NAME_INVALID);
      // 期望的 sha256（请求头 X-Content-SHA256，可选）：带了就在落库前核对，不符拒收、不保存
      const wantSha = expectedSha256(req.headers['x-content-sha256']);
      if (wantSha === 'bad') bad('X-Content-SHA256 须为 64 位十六进制');
      const a = getApp(req.params.slug, true); // 正在删除的台：上传 409
      { const quota = await appFilesQuota(a.slug); if (quota.files_left <= 0) throw new HttpError(413, `该台文件数已达上限（${APP_FILES_MAX}）`, { quota }); }
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > UPLOAD_MAX) throw new HttpError(413, '文件超 100MB 上限');
      const abs = join(uploadMonthDir(), uploadFileName(name));
      const h = createHash('sha256');
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > UPLOAD_MAX) return cb(new HttpError(413, '文件超 100MB 上限'));
          h.update(chunk);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(req, meter, createWriteStream(abs));
      } catch (e) {
        rmSync(abs, { force: true });
        if (e instanceof HttpError) throw e; // 超限
        throw new HttpError(400, `上传中断：${String((e as Error)?.message ?? e).slice(0, 120)}`);
      }
      if (size === 0) { rmSync(abs, { force: true }); bad('请求体为空'); }
      const reported = String(req.headers['content-type'] ?? '').split(';')[0].trim();
      const sha256 = h.digest('hex');
      if (wantSha !== null && sha256 !== wantSha) { rmSync(abs, { force: true }); bad(`收到内容的 sha256 与 X-Content-SHA256 不符（收到 ${size} 字节）：内容可能在传输中被截断或改动，未保存`); }
      const out = await appFileStoreCore(a.slug, { path: abs, size, name, reportedMime: reported === 'application/octet-stream' ? '' : reported, createdBy, note, sha256 });
      res.status(201).json({ ...out, sha256, url: `${MCP_REST_BASE}/apps/${a.slug}/files/${out.id}`, download_url: out.url, ...uploadIntegrity(wantSha as string | null, null) });
    });
  }));
  // 上传票的直传：PUT /api/mcp-rest/uploads/<票>，请求体即文件的原始字节。票由 skill_file_put / app_files_upload 不带内容时发出：
  // 不认会话令牌（有 shell 的 agent 手上一般没有），票本身就是凭据——只能用一次（一拿到就作废，传失败也作废）、10 分钟过期；
  // 用票时再核一次发票的会话没吊销、这项授权还在。字节数必须正好是申请时的 size（多一个字节就停），sha256 必须对上，否则什么都不留。
  app.put('/api/mcp-rest/uploads/:ticket', { action: 'mcp-rest.ticket-upload', kind: 'write', statusNotVerdict: UPLOAD_TICKET_DECIDES }, wrap(async (req, res) => {
    res.setHeader('connection', 'close'); // 提前拒绝时不再读剩余请求体
    const t0 = Date.now();
    const t = takeUploadTicket(req.params.ticket);
    // 没有、用过、过期、写法不对：一律同一句 404（不说是哪一种，也不进审计——没有票就没有会话可记）
    if (!t) return res.status(404).json({ error: '上传票不存在、已用过或已过期：重新调工具申请一张' });
    const tool = t.kind === 'skill_file' ? 'skill_file_put' : t.kind === 'bench_image' ? 'image_ingest' : 'app_files_upload';
    // 审计只记票上写的东西，不记票本身
    const auditArgs = { kind: t.kind, ...(t.slug ? { slug: t.slug } : {}), name: t.name, size: t.size, sha256: t.sha256 };
    const sess = uploadTicketSession(t);
    if (sess === 'denied') {
      mcpAudit(null, 'rest', 'rest/ticket_upload', tool, false, 'ticket session revoked or grant withdrawn', Date.now() - t0, auditArgs);
      return res.status(403).json({ error: '发这张票的会话已吊销，或已不再有这项授权：票作废，未保存' });
    }
    let abs = '';
    try {
      const declared = req.headers['content-length'];
      if (declared !== undefined && Number(declared) !== t.size) throw new HttpError(400, `Content-Length ${String(declared)} 和申请时的 size ${t.size} 不一样：未保存`);
      if (t.kind === 'bench_image') {
        const chunks: Buffer[] = [];
        let size = 0;
        const h = createHash('sha256');
        try {
          for await (const raw of req) {
            const c = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            size += c.length;
            if (size > t.size) throw new HttpError(413, `收到的字节超过申请时的 size（${t.size}）：未保存`);
            h.update(c);
            chunks.push(c);
          }
        } catch (e) {
          if (e instanceof HttpError) throw e;
          throw new HttpError(400, `上传中断：${String((e as Error)?.message ?? e).slice(0, 120)}`);
        }
        const sha256 = h.digest('hex');
        if (size !== t.size) throw new HttpError(400, `收到 ${size} 字节，申请时是 ${t.size} 字节：内容可能被截断，未保存`);
        if (sha256 !== t.sha256) throw new HttpError(400, `收到内容的 sha256 和申请时的不一样（收到 ${size} 字节）：内容可能被改动，未保存`);
        const out = await benchImageIngest({
          bench: t.slug!,
          sessionId: sess ? sess.id : null,
          actor: sess ? `mcp:${sess.name}` : 'anonymous',
          buf: Buffer.concat(chunks),
          declaredSha256: t.sha256,
          filename: t.name,
        });
        mcpAudit(sess, 'rest', 'rest/ticket_upload', tool, true, '', Date.now() - t0, auditArgs);
        return res.status(out.duplicate ? 200 : 201).json(out);
      }
      let a: AppRow | null = null;
      if (t.kind === 'app_file') {
        a = getApp(t.slug!, true); // 期间台被删（或正在删）：404 / 409
        const quota = await appFilesQuota(a.slug);
        if (quota.files_left <= 0) throw new HttpError(413, `该台文件数已达上限（${APP_FILES_MAX}）`, { quota });
        abs = join(uploadMonthDir(), uploadFileName(t.name));
      } else abs = skillStageIncomingPath();
      const h = createHash('sha256');
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > t.size) return cb(new HttpError(413, `收到的字节超过申请时的 size（${t.size}）：未保存`));
          h.update(chunk);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(req, meter, createWriteStream(abs));
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, `上传中断：${String((e as Error)?.message ?? e).slice(0, 120)}`);
      }
      const sha256 = h.digest('hex');
      if (size !== t.size) throw new HttpError(400, `收到 ${size} 字节，申请时是 ${t.size} 字节：内容可能被截断，未保存`);
      if (sha256 !== t.sha256) throw new HttpError(400, `收到内容的 sha256 和申请时的不一样（收到 ${size} 字节）：内容可能被改动，未保存`);
      let out: Record<string, unknown>;
      if (a) {
        const stored = await appFileStoreCore(a.slug, { path: abs, size, name: t.name, reportedMime: t.mime ?? '', createdBy: t.createdBy ?? '', note: t.note ?? '', sha256 });
        out = { ...stored, sha256, url: `${MCP_REST_BASE}/apps/${a.slug}/files/${stored.id}`, download_url: stored.url, ...uploadIntegrity(sha256, null) };
      } else out = skillStageFromFile(abs, size, sha256);
      abs = ''; // 已经归位，不再清理
      mcpAudit(sess, 'rest', 'rest/ticket_upload', tool, true, '', Date.now() - t0, auditArgs);
      res.status(201).json(out);
    } catch (e) {
      if (abs) rmSync(abs, { force: true });
      mcpAudit(sess, 'rest', 'rest/ticket_upload', tool, false, String((e as Error)?.message ?? e).slice(0, 200), Date.now() - t0, auditArgs);
      throw e;
    }
  }));
  // 附件短时下载票的取件：GET /api/mcp-rest/downloads/<票>。票由 app_files_list {slug, ticket_for_id} 发出：不认会话令牌（取件的工具手上不该有），
  // 票本身就是凭据——2 分钟、限次（每个请求扣一次，条件请求、Range 也算）、只绑发票时的那份文件，只读。先核票再谈条件请求：
  // 票不对的，If-None-Match 也只会得到 404，不会得到 304。用票时再核发票的会话没吊销、对这个台的授权还在、台和文件还是原来的；
  // 没有、用过、过期、写法不对、会话吊销、授权收回、台重建、文件换了或删了，一律同一句 404（不泄露哪一种，也不泄露文件在不在）。
  app.get('/api/mcp-rest/downloads/:ticket', { action: 'mcp-rest.ticket-download', kind: 'read', statusNotVerdict: DOWNLOAD_TICKET_DECIDES }, wrap(async (req, res) => {
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    const t0 = Date.now();
    const gone = () => res.status(404).json({ error: '下载票不存在、已用完、已过期或已失效：重新调 app_files_list 申请一张' });
    const t = takeDownloadTicket(req.params.ticket);
    // 没有这张票（编造的、写法不对、过期、用完、撤销了）就没有会话可记：不记在任何会话名下，进有界的拒绝聚合（每分钟至多一行、只有次数，
    // 没有票的原文、路径和来源）；有票的，下面每一步都记在发票的会话名下，只记编号、不记票。应答照旧同一句 404，不分是哪一种
    // (the startup self-probe's forged-ticket request has its own credential-free audit and must not write business MCP audit)
    if (!t) { if (!isStartupProbeRequest(req)) noteDownloadRejected(); return gone(); }
    const auditArgs = { ticket: t.ref, slug: t.slug, file_id: t.fileId, use: t.uses, of: t.maxUses };
    let opened: Awaited<ReturnType<typeof openDownloadTicket>>;
    try { opened = await openDownloadTicket(t); } catch (e) { opened = { ok: false, sess: null, why: 'check failed: ' + String((e as Error)?.message ?? e).slice(0, 120) }; }
    if (!opened.ok) {
      dropDownloadTicket(req.params.ticket);
      mcpAudit(opened.sess, 'rest', 'rest/ticket_download', 'app_files_list', false, opened.why, Date.now() - t0, auditArgs);
      return gone();
    }
    try {
      await sendStoredFile(req, res, { abs: opened.abs, size: opened.file.size, mime: opened.file.mime, name: opened.file.name, sha256: t.sha256, noStore: true, appFile: { id: t.fileId, slug: t.slug, ticketChain: `ticket:${createHash('sha256').update(req.params.ticket).digest('hex')}` } });
      mcpAudit(opened.sess, 'rest', 'rest/ticket_download', 'app_files_list', true, '', Date.now() - t0, auditArgs);
    } catch (e) {
      mcpAudit(opened.sess, 'rest', 'rest/ticket_download', 'app_files_list', false, String((e as Error)?.message ?? e).slice(0, 200), Date.now() - t0, auditArgs);
      throw e;
    }
  }));
  // #1114 图片入库（multipart）：POST /api/mcp-rest/benches/:bench/images，与 image_ingest 共用同一会话令牌、台写权限判定与入库核心
  app.post('/api/mcp-rest/benches/:bench/images', { action: 'mcp-rest.bench-image-ingest', kind: 'write', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    res.setHeader('connection', 'close');
    const sess = mcpGatewaySession(req, res);
    if (sess === undefined) return;
    const bench = benchImageTarget(sess, req.params.bench);
    if (!bench) {
      mcpAudit(sess, 'rest', 'rest/bench_image_ingest', 'image_ingest', false, 'not granted: bench scope', 0, { bench: req.params.bench });
      return res.status(403).json({ error: '会话未获授权：image_ingest 需要该台的 image_ingest 写权限', required_tool: 'image_ingest', hint: MCP_REST_DENIED_HINT });
    }
    await mcpRestRun(sess, 'image_ingest', 'bench_image_ingest', { bench }, async () => {
      await new Promise<void>((resolve, reject) => upload.single('file')(req, res, (err: any) => {
        if (!err) return resolve();
        reject(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, '图片超过 5 MB 上限') : new HttpError(400, `上传失败：${err.message}`));
      }));
      if (!req.file) bad('缺少 file 字段（multipart/form-data）');
      const file = req.file!;
      try {
        const fromHeader = expectedSha256(req.headers['x-content-sha256']);
        const fromField = expectedSha256(req.body?.sha256);
        if (fromHeader === 'bad' || fromField === 'bad') bad('sha256 须为 64 位十六进制');
        if (fromHeader !== null && fromField !== null && fromHeader !== fromField) bad('X-Content-SHA256 与表单字段 sha256 不一致');
        const wantSha = (fromHeader ?? fromField) as string | null;
        if (!wantSha) throw new HttpError(400, 'sha256 必填（放在表单字段 sha256 或请求头 X-Content-SHA256）');
        if (file.size > IMAGE_LIMITS.bytes) throw new HttpError(413, '图片超过 5 MB 上限');
        const buf = readFileSync(file.path);
        const filename = typeof req.body?.filename === 'string' && req.body.filename.trim()
          ? req.body.filename.trim()
          : fixFileName(file.originalname || '');
        const out = await benchImageIngest({
          bench,
          sessionId: sess!.id,
          actor: `mcp:${sess!.name}`,
          buf,
          declaredSha256: wantSha,
          filename,
        });
        res.status(out.duplicate ? 200 : 201).json(out);
      } finally {
        rmSync(file.path, { force: true });
      }
    });
  }));
  // 上传（multipart）：POST /api/mcp-rest/apps/<slug>/files，字段 file + 可选 note/created_by——与浏览器上传同一个 multer 与入库核心
  app.post('/api/mcp-rest/apps/:slug/files', { action: 'mcp-rest.file-upload', kind: 'write', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    res.setHeader('connection', 'close'); // 同上
    const sess = mcpRestSession(req, res, 'app_files_upload', 'file_upload');
    if (sess === undefined) return;
    // #452：先于查台和 multer 落盘核对单台范围（台外 403、零磁盘暂存、不泄露台存在性）
    if (!mcpToolAllowsApp(sess, 'app_files_upload', String(req.params.slug ?? ''))) {
      mcpAudit(sess, 'rest', 'rest/file_upload', 'app_files_upload', false, 'not granted: workbench scope', 0, { slug: req.params.slug });
      return res.status(403).json({ error: '会话未获授权：file_upload 需要工具 app_files_upload 对这个台的授权', required_tool: 'app_files_upload', hint: MCP_REST_DENIED_HINT });
    }
    await mcpRestRun(sess, 'app_files_upload', 'file_upload', { slug: req.params.slug }, async () => {
      const a = getApp(req.params.slug, true); // 正在删除的台：上传 409
      { const quota = await appFilesQuota(a.slug); if (quota.files_left <= 0) throw new HttpError(413, `该台文件数已达上限（${APP_FILES_MAX}）`, { quota }); }
      await new Promise<void>((resolve, reject) => upload.single('file')(req, res, (err: any) => {
        if (!err) return resolve();
        reject(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, '文件超 100MB 上限') : new HttpError(400, `上传失败：${err.message}`));
      }));
      if (!req.file) bad('缺少 file 字段（multipart/form-data）');
      const file = req.file!;
      const createdBy = typeof req.body?.created_by === 'string' && req.body.created_by.trim() ? req.body.created_by.trim().slice(0, 128) : (sess ? `mcp:${sess.name}` : '');
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
      // 期望的 sha256：请求头 X-Content-SHA256 或表单字段 sha256（都带时须一致），不符拒收、不保存
      const fromHeader = expectedSha256(req.headers['x-content-sha256']), fromField = expectedSha256(req.body?.sha256);
      if (fromHeader === 'bad' || fromField === 'bad' || (fromHeader !== null && fromField !== null && fromHeader !== fromField)) {
        rmSync(file.path, { force: true });
        bad(fromHeader === 'bad' || fromField === 'bad' ? 'sha256 须为 64 位十六进制' : 'X-Content-SHA256 与表单字段 sha256 不一致');
      }
      const wantSha = (fromHeader ?? fromField) as string | null;
      const sha256 = await fileSha256(file.path);
      if (wantSha !== null && sha256 !== wantSha) { rmSync(file.path, { force: true }); bad(`收到内容的 sha256 与声明不符（收到 ${file.size} 字节）：内容可能在传输中被截断或改动，未保存`); }
      const out = await appFileStoreCore(a.slug, { path: file.path, size: file.size, name: fixFileName(file.originalname), reportedMime: file.mimetype || '', createdBy, note, sha256 });
      res.status(201).json({ ...out, sha256, url: `${MCP_REST_BASE}/apps/${a.slug}/files/${out.id}`, download_url: out.url, ...uploadIntegrity(wantSha, null) });
    });
  }));
  // 列文件（倒序游标分页 + quota）：与 app_files_list 工具同一结果，url 指向 REST 下载
  app.get('/api/mcp-rest/apps/:slug/files', { action: 'mcp-rest.files', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const sess = mcpRestSession(req, res, 'app_files_list', 'files_list');
    if (sess === undefined) return;
    // #1587 第 2 片：stale 筛选原样交给工具解析（口径和浏览器列表、MCP 工具同一个函数）
    const r = await mcpInvokeTool(sess, 'app_files_list', { slug: req.params.slug, limit: req.query.limit, before_id: req.query.before_id, ...(req.query.stale !== undefined ? { stale: req.query.stale } : {}) }, 'rest', mcpPublicOrigin(req));
    if (r.kind !== 'ok') throw (r as any).error ?? new HttpError(403, MCP_REST_DENIED_HINT);
    const out = r.out as { slug: string; items: any[] };
    res.json({ ...out, items: out.items.map((it) => ({ ...restFileItem(out.slug, it), download_url: it.url })) });
  }));
  // 下载：二进制 + Range + ETag(sha256)
  app.get('/api/mcp-rest/apps/:slug/files/:id', { action: 'mcp-rest.file-download', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const sess = mcpRestSession(req, res, 'app_files_list', 'file_download');
    if (sess === undefined) return;
    // 只授权了 app_files_list@台 的会话：台外的文件不给（先于查台，台在不在应答一样）
    if (!mcpToolAllowsApp(sess, 'app_files_list', String(req.params.slug ?? ''))) {
      mcpAudit(sess, 'rest', 'rest/file_download', 'app_files_list', false, 'not granted: workbench scope', 0, req.params);
      return res.status(403).json({ error: '会话未获授权：file_download 需要工具 app_files_list 对这个台的授权', required_tool: 'app_files_list', hint: MCP_REST_DENIED_HINT });
    }
    await mcpRestRun(sess, 'app_files_list', 'file_download', { slug: req.params.slug, id: req.params.id }, async () => {
      const a = getApp(req.params.slug);
      const row = /^\d+$/.test(String(req.params.id)) ? await svc<AppDataService>('appData').fileById(Number(req.params.id), a.slug) as any : null;
      if (!row) throw new HttpError(404, `file not found: ${req.params.id}`);
      await sendStoredFile(req, res, { abs: join(dataDir, row.storage_path), size: row.size, mime: row.mime, name: row.original_name, sha256: row.sha256, appFile: { id: row.id, slug: a.slug },
        onSha: (sha) => { void svc<AppDataService>('appData').fileSetSha256(row.id, a.slug, sha).catch(() => { /* 回写失败只影响下次的 ETag 要重算 */ }); } });
    });
  }));
  // 读台数据（倒序游标分页）：与 app_data_list 工具同一结果
  app.get('/api/mcp-rest/apps/:slug/data', { action: 'mcp-rest.data', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const sess = mcpRestSession(req, res, 'app_data_list', 'data_list');
    if (sess === undefined) return;
    const r = await mcpInvokeTool(sess, 'app_data_list', { slug: req.params.slug, limit: req.query.limit, before_id: req.query.before_id }, 'rest', mcpPublicOrigin(req));
    if (r.kind !== 'ok') throw (r as any).error ?? new HttpError(403, MCP_REST_DENIED_HINT);
    res.json(r.out);
  }));

  // SOP run 元数据：与 sop_run_get 工具同一结果（未获 run 读授权时只有元数据）
  app.get('/api/mcp-rest/sop/runs/:id', { action: 'mcp-rest.sop-run', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const sess = mcpRestSession(req, res, 'sop_run_get', 'sop_run_get');
    if (sess === undefined) return;
    // #452 N2：只授权了 sop_run_get@台 的会话，先于 runIdParam 用原始路径参数按共用严格解析核单台范围（防前导零 0<id> 放行或非规范 id 绕过审计）
    if (!mcpToolAllowsSopRun(sess, 'sop_run_get', req.params.id)) {
      mcpAudit(sess, 'rest', 'rest/sop_run_get', 'sop_run_get', false, 'not granted: workbench scope', 0, { run_id: req.params.id });
      return res.status(403).json({ error: '会话未获授权：sop_run_get 需要工具 sop_run_get 对这个台的授权', required_tool: 'sop_run_get', hint: MCP_REST_DENIED_HINT });
    }
    const runId = runIdParam(req.params.id);
    const cap = runReadCapHeader(req);
    const r = await mcpInvokeTool(sess, 'sop_run_get', { run_id: runId, ...(cap ? { read_capability: cap } : {}) }, 'rest', mcpPublicOrigin(req));
    if (r.kind !== 'ok') throw (r as any).error ?? new HttpError(403, MCP_REST_DENIED_HINT);
    res.json(r.out);
  }));
  app.get('/api/mcp-rest/sop/runs/:id/files', { action: 'mcp-rest.sop-run-files', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const sess = mcpRestSession(req, res, 'sop_run_get', 'sop_run_files');
    if (sess === undefined) return;
    // #452：只授权了 sop_run_get@台 的会话：先于 runIdParam、查 run 与读能力用原始参数核单台范围（零前导零绕过、run 在不在应答一样）
    if (!mcpToolAllowsSopRun(sess, 'sop_run_get', req.params.id)) {
      mcpAudit(sess, 'rest', 'rest/sop_run_files', 'sop_run_get', false, 'not granted: workbench scope', 0, { run_id: req.params.id });
      return res.status(403).json({ error: '会话未获授权：sop_run_files 需要工具 sop_run_get 对这个台的授权', required_tool: 'sop_run_get', hint: MCP_REST_DENIED_HINT });
    }
    const runId = runIdParam(req.params.id);
    await mcpRestRun(sess, 'sop_run_get', 'sop_run_files', { run_id: runId }, async () => {
      sopRunRow(runId); // 404 语义与 run 一致
      if (!(await mcpRestRunReadable(req, sess, runId))) throw new HttpError(403, 'run read authorization required', { hint: '会话需有该 run 的读授权（run grant），或带 X-Run-Read-Capability' });
      const items = (svc<SopService>('sop').runFiles(runId) as any[]).map((f) => ({ ...f, url: `${MCP_REST_BASE}/sop/runs/${runId}/files/${f.id}` }));
      res.json({ run_id: runId, items, count: items.length });
    });
  }));
  app.get('/api/mcp-rest/sop/runs/:id/files/:fileId', { action: 'mcp-rest.sop-run-file-download', kind: 'read', statusNotVerdict: MCP_SESSION_DECIDES }, wrap(async (req, res) => {
    const sess = mcpRestSession(req, res, 'sop_run_get', 'sop_run_file_download');
    if (sess === undefined) return;
    // #452：只授权了 sop_run_get@台 的会话：先于 runIdParam、查 run 与读能力用原始参数核单台范围（零前导零绕过、run 在不在应答一样）
    if (!mcpToolAllowsSopRun(sess, 'sop_run_get', req.params.id)) {
      mcpAudit(sess, 'rest', 'rest/sop_run_file_download', 'sop_run_get', false, 'not granted: workbench scope', 0, { run_id: req.params.id, file_id: req.params.fileId });
      return res.status(403).json({ error: '会话未获授权：sop_run_file_download 需要工具 sop_run_get 对这个台的授权', required_tool: 'sop_run_get', hint: MCP_REST_DENIED_HINT });
    }
    const runId = runIdParam(req.params.id);
    await mcpRestRun(sess, 'sop_run_get', 'sop_run_file_download', { run_id: runId, file_id: req.params.fileId }, async () => {
      if (!(await mcpRestRunReadable(req, sess, runId))) throw new HttpError(403, 'run read authorization required', { hint: '会话需有该 run 的读授权（run grant），或带 X-Run-Read-Capability' });
      const row = /^\d+$/.test(String(req.params.fileId)) ? svc<SopService>('sop').runFileById(runId, Number(req.params.fileId)) as any : null;
      if (!row) throw new HttpError(404, `file not found: ${req.params.fileId}`);
      await sendStoredFile(req, res, { abs: join(dataDir, row.storage_path), size: row.size, mime: row.mime, name: row.original_name });
    });
  }));
}
