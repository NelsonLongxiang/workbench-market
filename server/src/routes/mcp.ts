/**
 * MCP 网关控制面的路由：/api/mcp 的上游（读、整体替换）、会话（建、列、吊销）、会话授权、工具目录、调用记录、
 * 权限申请（列表、批准、驳回）。原样搬自 index.ts，一个字没改，只多了两格缩进。都只给管理员。
 * 它们在 index.ts 里分成十一段，中间夹着网关的常量、开关的启动检查和辅助函数（上游聚合、会话认定、授权校验、
 * 权限申请的工具，/mcp 和 /api/mcp-rest 也用，留在 index.ts），没有别的路由或中间件；按原来的顺序放进注册函数，
 * 在原来最后一段（驳回）的位置调用，11 条路由彼此的先后、和别的路由的先后都不变。
 *
 * app 是 HTTP 服务，不是 Express 应用本身：注册的写法和 Express 一样，路由挂在调用那一刻的位置，注册可以撤销。
 * index.ts 里别的代码也在用、还没挪成模块的东西，经第二个参数传进来；处理函数照旧用原来的名字。
 */
import { randomBytes } from 'node:crypto';
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import type { GrantService } from '../services/grant.ts';
import type { McpService } from '../services/mcp.ts';
import { outcomeOf } from '../services/request-ttl.ts';
import type { SettingService } from '../services/setting.ts';
import type { WorkbenchService } from '../services/workbench.ts';
import { HttpError } from '../errors.ts';
import { closeYglUpstreams, yglHomeProblem, yglProjectProblem } from '../mcp-stdio-upstream.ts';
import type { McpToolDef } from '../mcp-tools.ts';
import { buildGrantView, collectScopedWorkbenchIds, type YglUpstreamTool } from '../mcp-scope.ts';
import { SEAT_SUBJECT_PREFIX } from '../services/seat-tokens.ts';
import { DELEGATED_ONLY_NAMES } from '../delegated-tools.ts';
import { SESSION_AGENT_TOOLS } from '../session-agent-mcp-tools.ts';
import { OWNER_LESSON_TOOLS } from '../owner-lesson-mcp-tools.ts';
import { isSystemAdminOnly } from '../admin-tier.ts';
import { actorPrincipal, requestPerson } from '../request-person.ts';
import { isActivePerson } from '../work-item-access.ts';

/** 上游配置（和 index.ts 里的 McpUpstream 同形） */
type McpUpstream = { prefix: string; url: string; headers?: Record<string, string>; enabled?: boolean; toolCallTimeoutMs?: number; kind?: 'ygl-trees'; ygl_home?: string; ygl_project?: string; allowed_tools?: YglUpstreamTool[] };
/** 权限申请的一行（和 index.ts 里的 AccessRequestRow 同形） */
type AccessRequestRow = { id: number; session_id: number; tools: string; reason: string; status: string; decided_by: string; decided_at: string; note: string; created_at: string };
type UpstreamHealth = { reachable: boolean; tools: number; last_error: string; last_ok_at: string; last_checked_at: string };

/** 从 index.ts 传进来的：管理员守卫、400 的快捷写法、指纹、网关的几条规则和常量、上游的状态与聚合、授权校验、分页、权限申请的辅助（/mcp、/api/mcp-rest 也用）。 */
export interface McpDeps {
  adminGuard: (req: express.Request, res: express.Response) => boolean;
  bad: (msg: string) => never;
  sha256Hex: (s: string) => string;
  MCP_UPSTREAM_PREFIX_RE: RegExp;
  MCP_SESSION_NAME_RE: RegExp;
  MCP_SCOPED_TOOLS: ReadonlySet<string>;
  YGL_UPSTREAM_TOOLS: readonly YglUpstreamTool[];
  YGL_UPSTREAM_TOOL_SET: ReadonlySet<string>;
  isScopableTool: (toolName: string) => boolean;
  ACCESS_STATUSES: string[];
  ACCESS_REASON_MAX: number;
  upstreamHealth: Map<string, UpstreamHealth>;
  upstreamToolCache: Map<string, { at: number; tools: McpToolDef[] }>;
  mcpUpstreams: () => McpUpstream[];
  mcpConfiguredUpstreams: () => McpUpstream[];
  mcpAggregatedTools: () => Promise<McpToolDef[]>;
  mcpRegisteredNames: () => Promise<Set<string>>;
  resolveGrants: (raw: unknown[], held: string[], registered: Set<string>) => { saved: string[]; dropped: string[]; keptUnavailable: string[] };
  pageLimit: (v: unknown, def?: number, max?: number) => number;
  parseToolList: (raw: string) => string[];
  adminActor: (req: express.Request) => string;
  accessRequestId: (req: express.Request) => number;
  crossOriginDenied: (req: express.Request) => boolean;
}

export function registerMcpRoutes(app: HttpService, deps: McpDeps): void {
  const { adminGuard, bad, sha256Hex, MCP_UPSTREAM_PREFIX_RE, MCP_SESSION_NAME_RE, YGL_UPSTREAM_TOOLS, YGL_UPSTREAM_TOOL_SET, isScopableTool, ACCESS_STATUSES, ACCESS_REASON_MAX, upstreamHealth, upstreamToolCache, mcpConfiguredUpstreams, mcpAggregatedTools, mcpRegisteredNames, resolveGrants, pageLimit, parseToolList, adminActor, accessRequestId } = deps;
  app.get('/api/mcp/upstreams', { action: 'mcp.upstreams', kind: 'admin' }, (req, res, next) => {
    if (!adminGuard(req, res)) return;
    // 先走一遍聚合（有缓存时不打上游；停用项不探测、不启子进程），让启用中的上游都带上可达状态
    void mcpAggregatedTools().then(() => {
      res.json(mcpConfiguredUpstreams().map((u) => {
        const enabled = u.enabled !== false;
        const h = enabled ? upstreamHealth.get(u.prefix) : undefined;
        return {
          prefix: u.prefix,
          kind: u.kind ?? 'http',
          url: u.url ?? '',
          ygl_home: u.ygl_home,
          ...(u.kind === 'ygl-trees' && u.ygl_project !== undefined ? { ygl_project: u.ygl_project } : {}),
          ...(u.kind === 'ygl-trees' && u.allowed_tools !== undefined ? { allowed_tools: u.allowed_tools } : {}),
          enabled,
          headers: Object.keys(u.headers ?? {}),
          toolCallTimeoutMs: u.toolCallTimeoutMs ?? 15000,
          reachable: enabled && h ? h.reachable : null,
          tools: enabled ? (h?.tools ?? 0) : 0,
          last_error: enabled ? (h?.last_error ?? '') : '',
          last_ok_at: enabled ? (h?.last_ok_at ?? '') : '',
          last_checked_at: enabled ? (h?.last_checked_at ?? '') : '',
        };
      }));
    }).catch(next);
  });

  app.put('/api/mcp/upstreams', { action: 'mcp.upstreams-update', kind: 'admin' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const arr = req.body?.upstreams;
    if (!Array.isArray(arr)) bad('upstreams 必须是数组（整体替换语义）');
    const clean: McpUpstream[] = [];
    for (const u of arr) {
      if (!u || typeof u.prefix !== 'string' || !MCP_UPSTREAM_PREFIX_RE.test(u.prefix)) bad(`prefix 规范：[a-z][a-z0-9]{0,15}——${JSON.stringify(u?.prefix)}`);
      if (clean.some((x) => x.prefix === u.prefix)) bad(`上游前缀重复：${u.prefix}`);
      if (u.kind !== undefined && u.kind !== 'ygl-trees') bad(`上游 ${u.prefix} 的 kind 只能是 ygl-trees 或不写`);
      if (u.kind === 'ygl-trees') {
        // 只认服务端自己解析的 ygl-trees 入口，配置里不能写命令、参数或环境变量；#474 默认关闭（enabled=false）且默认只暴露 read
        if (u.url !== undefined || u.headers !== undefined || u.command !== undefined || u.args !== undefined || u.env !== undefined) bad(`上游 ${u.prefix}（ygl-trees）只接受 prefix、ygl_home、ygl_project、enabled、allowed_tools、toolCallTimeoutMs`);
        if (u.enabled !== undefined && typeof u.enabled !== 'boolean') bad(`上游 ${u.prefix} 的 enabled 必须是布尔值`);
        let allowedTools: YglUpstreamTool[] = ['read'];
        if (u.allowed_tools !== undefined) {
          if (!Array.isArray(u.allowed_tools) || u.allowed_tools.length === 0 || u.allowed_tools.some((t: unknown) => typeof t !== 'string' || !YGL_UPSTREAM_TOOL_SET.has(t))) {
            bad(`上游 ${u.prefix} 的 allowed_tools 必须是非空数组，元素限于 ${YGL_UPSTREAM_TOOLS.join(' / ')}`);
          }
          allowedTools = [...new Set(u.allowed_tools as YglUpstreamTool[])];
        }
        const why = yglHomeProblem(u.ygl_home);
        if (why) bad(`上游 ${u.prefix}：${why}`);
        if (u.ygl_project !== undefined) {
          const whyProject = yglProjectProblem(u.ygl_project);
          if (whyProject) bad(`上游 ${u.prefix}：${whyProject}`);
        }
        clean.push({ prefix: u.prefix, kind: 'ygl-trees', ygl_home: u.ygl_home, ...(u.ygl_project !== undefined ? { ygl_project: String(u.ygl_project).trim() } : {}), url: '', enabled: u.enabled === true, allowed_tools: allowedTools, toolCallTimeoutMs: Number(u.toolCallTimeoutMs) || 30000 });
        continue;
      }
      if (typeof u.url !== 'string' || !/^https?:\/\//.test(u.url)) bad(`上游 ${u.prefix} 的 url 必须是 http(s)://`);
      if (u.headers !== undefined && (typeof u.headers !== 'object' || u.headers === null || Object.values(u.headers).some((v) => typeof v !== 'string'))) bad(`上游 ${u.prefix} 的 headers 必须是字符串映射`);
      clean.push({ prefix: u.prefix, url: u.url, headers: u.headers ?? {}, enabled: u.enabled !== false, toolCallTimeoutMs: Number(u.toolCallTimeoutMs) || 15000 });
    }
    svc<SettingService>('setting').upsertStmt().run('mcp_upstreams', JSON.stringify(clean));
    upstreamToolCache.clear();
    const activePrefixes = new Set(clean.filter((u) => u.enabled !== false).map((u) => u.prefix));
    for (const p of [...upstreamHealth.keys()]) if (!activePrefixes.has(p)) upstreamHealth.delete(p);
    closeYglUpstreams();
    res.json({ ok: true, upstreams: clean.map((u) => ({ prefix: u.prefix, kind: u.kind ?? 'http', url: u.url, ygl_home: u.ygl_home, enabled: u.enabled !== false, ...(u.kind === 'ygl-trees' ? { allowed_tools: u.allowed_tools } : {}) })) });
  });

  /** 看得到各节点会话、能对会话说话的，和读他的选择、写他的经验的：要登录着的属主本人才给得出去。系统管理员、管理口令都不行，他们自己也看不了，不能先给出去再借它的令牌看 */
  const OWNER_GIVEN: ReadonlySet<string> = new Set([...SESSION_AGENT_TOOLS, ...OWNER_LESSON_TOOLS]);
  const ownerMustGive = (added: string[], actor: string): string[] => {
    const by = actorPrincipal(actor);
    return by && isActivePerson(by) && svc<GrantService>('grants').isOwner(by) ? [] : added.filter((t) => OWNER_GIVEN.has(t));
  };
  const OWNER_GIVES = '进会话的工具，读属主的选择、写他的经验的工具，只有市场属主本人登录了才能给出去';
  /** 同一条规矩登记给统一判定：这一次要新给出去的里有那几个的，按只认属主的动作判。会话原来就有的不算 */
  const givesHis = (sessionId: number, wanted: unknown): boolean => {
    const held = parseToolList((svc<McpService>('mcp').sessionById(sessionId) as { grants: string } | undefined)?.grants ?? '[]');
    return Array.isArray(wanted) && wanted.some((t) => OWNER_GIVEN.has(t) && !held.includes(t));
  };
  /** 编号从地址里取：拒绝经错误处理返回时，req.params 已经不是这条路由的了 */
  const numberIn = (req: express.Request): number => Number(/\/(\d+)\//.exec(req.originalUrl)?.[1]);

  // 控制面（全部 X-Admin-Token 常量时间 + Origin 空或同源；MCP 零会话/令牌/授权写工具——人工锁）
  app.post('/api/mcp/sessions', { action: 'mcp.session-create', kind: 'admin' }, (req, res, next) => {
    void createSession().catch(next);
    async function createSession() {
      if (!adminGuard(req, res)) return;
      const name = typeof req.body?.name === 'string' ? req.body.name.trim().toLowerCase() : '';
      if (!MCP_SESSION_NAME_RE.test(name)) bad('name 规范：小写字母开头，小写字母/数字/连字符，≤64 字符');
      // seat- 开头的名字留给席位的授权主体（席位换令牌时自动建，services/seat-tokens.ts），管理员不能建：建了会占住某个席位的主体名
      if (name.startsWith(SEAT_SUBJECT_PREFIX)) bad(`会话名不能以 ${SEAT_SUBJECT_PREFIX} 开头（留给席位的授权主体）`);
      // 给人看的名字：会话里、草稿上写是谁说的。可以不起
      const shown = req.body?.display_name, title = typeof shown === 'string' ? shown.trim() : '';
      if (shown !== undefined && (typeof shown !== 'string' || [...title].length > 24 || /[\[\]\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]/u.test(title))) bad('display_name 最多 24 个字，一行写完，不带方括号和看不见的字符');
      const by = adminActor(req);
      const principal = req.body?.responsible_principal;
      const mode = req.body?.responsibility;
      if (mode !== undefined && mode !== 'system') bad('responsibility 只接受 system');
      if (mode === 'system' && principal !== undefined) bad('系统会话不挂个人责任人');
      if (principal !== undefined) {
        const who = await requestPerson(req);
        if (typeof principal !== 'string' || !who.principal || who.principal !== principal || by !== principal) {
          throw new HttpError(403, '命名会话必须由已登录的管理员为本人建立', { code: 'mcp_responsibility_self_required' });
        }
      } else if (mode !== 'system' && by !== 'admin-token') {
        bad('命名会话须指定本人 responsible_principal。系统会话须明确声明 responsibility: system');
      }
      // 保留管理口令的旧自动化调用：无归属参数时是系统会话，无权申请领域接入。
      const token = randomBytes(32).toString('hex');
      const id = svc<McpService>('mcp').createSession(name, sha256Hex(token), typeof principal === 'string' ? principal : null, by, title);
      res.status(201).json({ ok: true, id, name, ...(title ? { display_name: title } : {}), token, grants: [], note: 'token 仅此一次出现——库存 sha256 无取回接口，请立即分发保管' });
    }
  });

  app.get('/api/mcp/sessions', { action: 'mcp.sessions', kind: 'admin' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const rows = svc<McpService>('mcp').sessions() as Array<Record<string, any>>;
    const parsed = rows.map((r) => ({ row: r, grants: JSON.parse(r.grants || '[]') as string[] }));
    const wids = collectScopedWorkbenchIds(parsed.map((x) => x.grants));
    const wbNames = wids.length ? svc<WorkbenchService>('workbench').namesByIds(wids) : new Map<number, string>();
    res.json(parsed.map(({ row, grants }) => ({ ...row, grants, grants_view: buildGrantView(grants, wbNames) })));
  });

  app.post('/api/mcp/sessions/:id/responsibility-proposals', { action: 'mcp.responsibility-propose', kind: 'admin' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const id = accessRequestId(req);
    if (typeof req.body?.principal !== 'string') bad('请指定提议的个人主体 principal');
    const proposal = svc<McpService>('mcp').proposeResponsibility(id, req.body.principal, adminActor(req));
    res.status(201).json({ id: proposal });
  });

  const responsibilityScope = '登录本人确认其归属提议，不能代他人操作';
  const asPerson = (run: (req: express.Request, principal: string) => unknown): express.RequestHandler => (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) { res.status(403).json({ error: 'mcp_responsibility_cross_origin' }); return; }
    void requestPerson(req).then((who) => {
      if (!who.principal) { res.status(401).json({ error: 'mcp_responsibility_person_required' }); return; }
      res.json(run(req, who.principal));
    }).catch(next);
  };
  app.get('/api/mcp/responsibilities/mine', { action: 'mcp.responsibility-list', kind: 'read', statusNotVerdict: responsibilityScope },
    asPerson((_req, principal) => ({ proposals: svc<McpService>('mcp').pendingResponsibilities(principal) })));
  app.post('/api/mcp/responsibilities/:id/confirm', { action: 'mcp.responsibility-confirm', kind: 'decide', statusNotVerdict: responsibilityScope },
    asPerson((req, principal) => svc<McpService>('mcp').confirmResponsibility(accessRequestId(req), principal)));

  app.delete('/api/mcp/sessions/:id', { action: 'mcp.session-revoke', kind: 'admin' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const id = Number(req.params.id);
    const hit = svc<McpService>('mcp').sessionById(id);
    if (!hit) throw new HttpError(404, `session not found: ${id}`);
    svc<McpService>('mcp').sessionRevoke(id); // 软吊销立即生效留审计
    res.json({ ok: true, revoked: id });
  });

  app.put('/api/mcp/sessions/:id/grants', { action: 'mcp.grants-update', kind: 'admin',
    refine: [{ action: 'mcp.grants-update-sessions', kind: 'admin', why: '新给出去的里有进会话的，或者读他的选择、写他的经验的工具：只有登录着的属主本人给得出去', when: (req) => givesHis(numberIn(req), req.body?.grants) }] }, (req, res, next) => {
    if (!adminGuard(req, res)) return;
    const id = Number(req.params.id);
    const sess = svc<McpService>('mcp').sessionById(id);
    if (!sess) throw new HttpError(404, `session not found: ${id}`);
    const raw = req.body?.grants;
    if (!Array.isArray(raw)) bad('grants 必须是工具名数组（整体替换语义）');
    // 注册表 = 本地工具 + 上游聚合工具（P2：taste__rules 等也可授权）
    // #379：会话已持有、但当前注册表里没有的名字不再让整次保存 400——
    //   所属上游已配置但暂不可达 → 保留（上游恢复后照常生效，不被无声挤掉）；其余（工具已下线/改名）→ 剔除并在 dropped 里列明。
    //   新加的未知名字仍然 400（防拼写错误）。
    const actor = adminActor(req);
    void mcpRegisteredNames().then((registered) => {
      const mcp = svc<McpService>('mcp');
      // 和批准申请同一口径：现读授权、改授权、写审计在同一事务里；审计写不进去，授权也不改
      mcp.accessTxBegin();
      try {
        const held = parseToolList((mcp.sessionById(id) as { grants: string }).grants);
        const { saved, dropped, keptUnavailable } = resolveGrants(raw, held, registered);
        // 系统管理员只能收窄、不能加：MCP 工具都在业务域（mcp-tool），给会话授工具要完整的管理员（admin-tier.ts）
        const added = saved.filter((t: string) => !held.includes(t));
        if (added.length && isSystemAdminOnly(req)) {
          mcp.accessTxRollback();
          return void res.status(403).json({ error: 'system_admin_business_tools', message: 'MCP 工具都碰业务：系统管理员不能给会话加工具（能收回），要属主或完整的管理员', tools: added });
        }
        const his = ownerMustGive(added, actor);
        if (his.length) {
          mcp.accessTxRollback();
          return void res.status(403).json({ error: 'owner_gives_session_tools', message: OWNER_GIVES, tools: his });
        }
        mcp.sessionGrants(id, JSON.stringify(saved));
        // #452：直接授出、收回都留审计（谁在什么时候把哪一项加进来或拿掉）；授权集合没变不记
        if (added.length || held.some((t) => !saved.includes(t))) mcp.grantAuditInsert(id, null, 'grants_update', actor, JSON.stringify(held), JSON.stringify(saved), '');
        mcp.accessTxCommit();
        res.json({ ok: true, id, grants: saved, dropped, kept_unavailable: keptUnavailable });
      } catch (e) {
        mcp.accessTxRollback();
        next(e);
      }
    }).catch(next);
  });

  app.get('/api/mcp/tools', { action: 'mcp.tools', kind: 'admin' }, (req, res, next) => {
    if (!adminGuard(req, res)) return;
    // 本地 + 上游聚合面（上游不可达时只列本地，不报错）
    void mcpAggregatedTools()
      .then((tools) => res.json(tools.map((t) => ({ name: t.name, description: t.description, category: t.category, ...(isScopableTool(t.name) ? { scopable: true } : {}), ...(t.exempt ? { always_allowed: true } : {}), ...(DELEGATED_ONLY_NAMES.has(t.name) ? { delegated_only: true } : {}), ...(t.benchScoped ? { bench_scoped: true } : {}) }))))
      .catch(next);
  });

  // 调用记录，新的在前。按会话、工具筛，只看没办成的或者某一种原因，从某个时刻往前；#1462：几个客户端共用一个会话身份时，按来源地址、
  // 客户端标识（initialize 时的 clientInfo）、连接 id 分开看。都可选，一起给就是都要对上。
  // 没到头就在 X-WM-Next-Before-Id 里写下接着往前找该带的 before_id
  app.get('/api/mcp/calls', { action: 'mcp.calls', kind: 'admin' }, (req, res, next) => {
    if (!adminGuard(req, res)) return;
    const q = req.query, text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
    const n = Number(q.limit), limit = Number.isInteger(n) && n > 0 ? Math.min(n, 1000) : 200; // 负数在 SQLite 里是不限，会把整张表一次读出来
    const beforeId = q.before_id === undefined ? 0 : Number(q.before_id);
    if (!Number.isInteger(beforeId) || beforeId < 0) return void res.status(400).json({ error: 'before_id 须是整数，照上一次应答头里的 X-WM-Next-Before-Id 写' });
    const until = q.until === undefined ? 0 : /(Z|[+-]\d\d:?\d\d)$/.test(text(q.until)) ? Date.parse(text(q.until)) : NaN;
    if (Number.isNaN(until)) return void res.status(400).json({ error: 'until 须是带时区的时刻，比如 2026-12-24T02:00:00Z' });
    svc<McpService>('mcp').calls(limit, {
      session: text(q.session), tool: text(q.tool), failed: q.failed === '1', beforeId, until,
      error: typeof q.error === 'string' ? q.error.slice(0, 200) : '', // 记的时候截到 200 字，末尾可能正好是空格：照原样比，不去空格
      clientAddr: text(q.client_addr), clientInfo: text(q.client_info), transportId: text(q.transport_id),
    }).then(({ rows, next: more }) => {
      if (more) res.setHeader('X-WM-Next-Before-Id', String(more));
      res.json(rows);
    }).catch(next);
  });

  // 哪个会话老是在哪一步没办成。一天十几万次调用，翻最近几条看不出来
  app.get('/api/mcp/failures', { action: 'mcp.failures', kind: 'admin' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const hours = req.query.hours === undefined ? 24 : Number(req.query.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) return void res.status(400).json({ error: 'hours 须为 1～168 的整数，不写是 24' });
    const since = new Date(Date.now() - hours * 3_600_000).toISOString().slice(0, 19).replace('T', ' '); // 和表里的 at 同一种写法（UTC）
    res.json({ hours, since, ...svc<McpService>('mcp').failures(since, 200) });
  });

  const decidedAlready = (r: AccessRequestRow, verb: string) => (outcomeOf(r) === 'expired' ? `申请已经失效（没有人处理，过了期限），不能再${verb}；还要用就让会话重新申请` : `申请已处理（${r.status}），不能再${verb}`);
  app.get('/api/mcp/access-requests', { action: 'mcp.access-requests', kind: 'admin' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    if (status && !ACCESS_STATUSES.includes(status)) bad('status 只能是 pending / approved / rejected');
    const limit = pageLimit(req.query.limit, 200, 1000);
    const rows = svc<McpService>('mcp').accessRequests(status, limit) as (AccessRequestRow & { session_name: string | null; session_revoked_at: string | null })[];
    const parsed = rows.map((r) => ({ row: r, tools: parseToolList(r.tools) }));
    const wids = collectScopedWorkbenchIds(parsed.map((x) => x.tools));
    const wbNames = wids.length ? svc<WorkbenchService>('workbench').namesByIds(wids) : new Map<number, string>();
    res.json(parsed.map(({ row, tools }) => ({
      ...row,
      status: outcomeOf(row),
      tools,
      tools_view: buildGrantView(tools, wbNames),
      session_revoked: !!row.session_revoked_at || row.session_name === null,
    })));
  });

  // 批准 = 申请的工具并入会话 grants（并集）+ 改申请状态 + 审计行，同一事务；已吊销会话不能批
  app.post('/api/mcp/access-requests/:id/approve', { action: 'mcp.access-approve', kind: 'decide',
    refine: [{ action: 'mcp.access-approve-sessions', kind: 'decide', why: '申请的里有进会话的，或者读他的选择、写他的经验的工具：只有登录着的属主本人批得了', when: (req) => { const r = svc<McpService>('mcp').accessRequestById(numberIn(req)) as AccessRequestRow | undefined; return !!r && givesHis(r.session_id, parseToolList(r.tools)); } }] }, (req, res, next) => {
    if (!adminGuard(req, res)) return;
    // MCP 工具都在业务域：批准访问申请只给完整的管理员，系统管理员不行（不能先建会话、再替它申请、自己批）
    if (isSystemAdminOnly(req)) return void res.status(403).json({ error: 'system_admin_business_tools', message: 'MCP 工具都碰业务：系统管理员不能批准访问申请，要属主或完整的管理员' });
    const id = accessRequestId(req);
    const note = String(req.body?.note ?? '').trim().slice(0, ACCESS_REASON_MAX);
    const actor = adminActor(req);
    void mcpRegisteredNames().then((registered) => {
      const mcp = svc<McpService>('mcp');
      mcp.accessTxBegin();
      try {
        const r = mcp.accessRequestById(id) as AccessRequestRow | undefined;
        if (!r) throw new HttpError(404, `access request not found: ${id}`);
        if (r.status !== 'pending') throw new HttpError(409, decidedAlready(r, '批准'));
        const sess = mcp.sessionFull(r.session_id) as { id: number; name: string; grants: string; revoked_at: string; created_by: string } | undefined;
        if (!sess || sess.revoked_at) throw new HttpError(409, '会话已吊销，不能批准（可驳回）');
        // 申请人和批准人不能是同一个人：建这个会话的主体不能批它的申请（口令、本机命令行不是主体，不在此限）。
        // 属主也不在此限，和业务授予的两人制同一口径（docs/local-accounts.md 第 5 节）：属主本来就能用 PUT grants 直接给自己的会话加工具，而且可能没有第二位属主来批。
        // 是不是属主按这一刻算：进了门还要等上游报工具清单，这期间授予被收回、人被停用的，照旧不能批自己的
        const creator = sess.created_by ? actorPrincipal(sess.created_by) : null;
        const approver = actorPrincipal(actor);
        const ownerNow = isActivePerson(approver) && svc<GrantService>('grants').isOwner(approver);
        if (creator && creator === approver && !ownerNow) throw new HttpError(403, '这个会话是你建的：它的访问申请要另一位管理员批准');
        const tools = parseToolList(r.tools);
        const before = parseToolList(sess.grants);
        // 与 PUT grants 同一口径（resolveGrants）：申请的工具当作「已持有」参与判定——上游暂不可达的保留，已下线的剔除；
        // 申请的工具若被剔除就整单 409（不做部分批准），原有授权里已下线的名字顺带按同口径清掉
        const { saved: after, dropped, keptUnavailable } = resolveGrants([...before, ...tools], [...before, ...tools], registered);
        const gone = tools.filter((t) => dropped.includes(t));
        if (gone.length) throw new HttpError(409, `已不可用（工具已下线，或 工具@台 的台已删除）：${gone.join(', ')}（请驳回后让会话重新申请）`);
        const added = tools.filter((t) => !before.includes(t));
        if (ownerMustGive(added, actor).length) throw new HttpError(403, OWNER_GIVES, { code: 'owner_gives_session_tools' });
        mcp.sessionGrants(sess.id, JSON.stringify(after));
        mcp.accessRequestDecide(id, 'approved', actor, note);
        mcp.grantAuditInsert(sess.id, id, 'access_request_approve', actor, JSON.stringify(before), JSON.stringify(after), note);
        mcp.accessTxCommit();
        res.json({ ok: true, id, status: 'approved', session: sess.name, added, grants: after, dropped, kept_unavailable: keptUnavailable });
      } catch (e) {
        mcp.accessTxRollback();
        next(e);
      }
    }).catch(next);
  });

  app.post('/api/mcp/access-requests/:id/reject', { action: 'mcp.access-reject', kind: 'decide' }, (req, res) => {
    if (!adminGuard(req, res)) return;
    const id = accessRequestId(req);
    const note = String(req.body?.note ?? '').trim().slice(0, ACCESS_REASON_MAX);
    const actor = adminActor(req);
    const mcp = svc<McpService>('mcp');
    mcp.accessTxBegin();
    try {
      const r = mcp.accessRequestById(id) as AccessRequestRow | undefined;
      if (!r) throw new HttpError(404, `access request not found: ${id}`);
      if (r.status !== 'pending') throw new HttpError(409, decidedAlready(r, '驳回'));
      const sess = mcp.sessionFull(r.session_id) as { grants: string } | undefined;
      const grants = sess?.grants || '[]';
      mcp.accessRequestDecide(id, 'rejected', actor, note);
      mcp.grantAuditInsert(r.session_id, id, 'access_request_reject', actor, grants, grants, note); // 驳回不动 grants
      mcp.accessTxCommit();
    } catch (e) {
      mcp.accessTxRollback();
      throw e;
    }
    res.json({ ok: true, id, status: 'rejected' });
  });
}
