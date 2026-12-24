/**
 * #1221 MCP 网关页的纯函数与通俗文案：
 * - 识别有效会话里没有责任人的、从未用过的、满 14 天没用的；清单按这几类分着看，写着各有几个
 * - 页头一句通俗中文，长说明和运维、实现细节收在「说明」按钮里
 * 纯函数，不碰 React、不碰网络，Node 直接加载做单测。
 */

export const IDLE_SESSION_DAYS = 14;
const DAY_MS = 86_400_000;

export interface McpSessionViewRow {
  revoked_at?: string | null;
  last_used_at?: string | null;
  created_at?: string | null;
  responsible_principal?: string | null;
  responsibility_kind?: 'named' | 'legacy' | 'seat' | 'system' | string;
}

export type SessionIdleState = 'none' | 'never' | 'stale';

export const MCP_HEADER_SUBTITLE = '外部助手接进来的会话：新建的默认拒绝，要用什么再给；吊销以后令牌马上失效';

export const MCP_HEADER_PLAIN =
  '这里管理外部助手接入本平台的访问会话：新建会话通过认证后默认仅可使用平台基础自助与技能查阅等免逐会话授权操作，其余业务能力默认拒绝，需明确授权后才能使用；一旦吊销，对应令牌会立即失效，历史调用记录仍会保留备查。';

export const MCP_TECH_NOTES: readonly string[] = [
  '令牌原文只在创建成功时展示一次，系统仅保存 sha256 摘要，遗失后无法找回，需重新创建。',
  '未通过认证（401）的请求只做次数统计，不写入调用审计列表。',
  '启用网关需在服务端同时配置 ADMIN_TOKEN 与 MCP_GATEWAY=on。',
];

/** 解析服务端时间（SQLite UTC 'YYYY-MM-DD HH:mm:ss' 或带时区的 ISO 时间）；空或非法返回 null */
export function parseSessionTimeMs(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const iso = /Z|[+-]\d\d:?\d\d$/.test(trimmed) ? trimmed : `${trimmed.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** 有效会话是否缺少明确责任人（系统会话与按席位分配的会话除外；已吊销会话不计入） */
export function sessionNeedsOwner(session: McpSessionViewRow): boolean {
  if (session.revoked_at && session.revoked_at.trim()) return false;
  if (session.responsible_principal && session.responsible_principal.trim()) return false;
  if (session.responsibility_kind === 'system' || session.responsibility_kind === 'seat') return false;
  return true;
}

/** 有效会话的闲置状态：never（从未用过）/ stale（已满 idleDays 天未用）/ none（正常或已吊销） */
export function sessionIdleState(
  session: McpSessionViewRow,
  nowMs = Date.now(),
  idleDays = IDLE_SESSION_DAYS,
): SessionIdleState {
  if (session.revoked_at && session.revoked_at.trim()) return 'none';
  const lastMs = parseSessionTimeMs(session.last_used_at);
  if (lastMs === null) return 'never';
  return nowMs - lastMs >= idleDays * DAY_MS ? 'stale' : 'none';
}

/** 会话清单一次看一类（属主 2026-12-24 的 OA 规范：数字能点，点了就筛）。还有效的是缺省那类，一直在；别的一条都没有就不出 */
export type SessionPart = 'active' | 'no-owner' | 'idle' | 'revoked';
const isRevoked = (s: McpSessionViewRow): boolean => !!s.revoked_at?.trim();
export function inSessionPart(part: SessionPart, s: McpSessionViewRow, nowMs = Date.now()): boolean {
  if (part === 'revoked') return isRevoked(s);
  if (part === 'no-owner') return sessionNeedsOwner(s);
  if (part === 'idle') return sessionIdleState(s, nowMs) !== 'none';
  return !isRevoked(s);
}
export function sessionParts(sessions: readonly McpSessionViewRow[], nowMs = Date.now()): { key: SessionPart; label: string; n: number }[] {
  const n = (k: SessionPart) => sessions.filter((s) => inSessionPart(k, s, nowMs)).length;
  const all: { key: SessionPart; label: string; n: number }[] = [
    { key: 'active', label: '有效', n: n('active') }, { key: 'no-owner', label: '没有责任人', n: n('no-owner') },
    { key: 'idle', label: `${IDLE_SESSION_DAYS} 天没用`, n: n('idle') }, { key: 'revoked', label: '已吊销', n: n('revoked') },
  ];
  return all.filter((p) => p.key === 'active' || p.n > 0);
}

/** 新会话的名字：点一下是什么程序，名字就按同类里没用过的号填好（吊销了的也占着名字），要改还能改。规则和服务端的 MCP_SESSION_NAME_RE 一样 */
export const SESSION_KINDS: readonly { key: string; label: string }[] = [
  { key: 'agent', label: '智能体' }, { key: 'claude-code', label: 'Claude Code' }, { key: 'codex', label: 'Codex' }, { key: 'script', label: '脚本' },
];
export function nextSessionName(kind: string, taken: readonly string[]): string {
  const used = new Set(taken);
  for (let i = 1; ; i++) if (!used.has(`${kind}-${i}`)) return `${kind}-${i}`;
}
export function sessionNameProblem(name: string, taken: readonly string[]): string | null {
  const s = name.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(s)) return '小写字母开头，只用小写字母、数字、连字符，最多 64 个字';
  if (s.startsWith('seat-')) return 'seat- 开头的留给席位，换一个';
  return taken.includes(s) ? `${s} 已经有会话在用了（吊销了的也占着名字），换一个` : null;
}

export interface McpUpstreamViewRow {
  prefix: string;
  kind?: 'http' | 'ygl-trees';
  url: string;
  ygl_home?: string;
  enabled: boolean;
  allowed_tools?: string[];
  toolCallTimeoutMs?: number;
  reachable?: boolean | null;
  tools?: number;
  last_error?: string;
  last_ok_at?: string;
}

export type UpstreamReachabilityState = 'disabled' | 'unreachable' | 'reachable' | 'unprobed';

/** 上游列表「可达」列的状态判定：停用上游不探测、优先显示已停用 */
export function upstreamReachabilityState(u: Pick<McpUpstreamViewRow, 'enabled' | 'reachable'>): UpstreamReachabilityState {
  if (!u.enabled) return 'disabled';
  if (u.reachable === false) return 'unreachable';
  if (u.reachable === true) return 'reachable';
  return 'unprobed';
}

/** 构造 PUT /api/mcp/upstreams 的单项载荷：ygl-trees 保留 ygl_home / allowed_tools / enabled，绝不附带 url / headers */
export function upstreamPutEntry(
  u: McpUpstreamViewRow,
  httpHeaders?: Record<string, string>,
): Record<string, unknown> {
  if (u.kind === 'ygl-trees') {
    return {
      prefix: u.prefix,
      kind: 'ygl-trees',
      ygl_home: u.ygl_home ?? '',
      enabled: u.enabled === true,
      ...(Array.isArray(u.allowed_tools) && u.allowed_tools.length > 0 ? { allowed_tools: u.allowed_tools } : {}),
      ...(u.toolCallTimeoutMs && u.toolCallTimeoutMs > 0 ? { toolCallTimeoutMs: u.toolCallTimeoutMs } : {}),
    };
  }
  return {
    prefix: u.prefix,
    url: u.url,
    enabled: u.enabled !== false,
    ...(httpHeaders ? { headers: httpHeaders } : {}),
    ...(u.toolCallTimeoutMs && u.toolCallTimeoutMs > 0 ? { toolCallTimeoutMs: u.toolCallTimeoutMs } : {}),
  };
}

/** #452 单台授权（工具@台）的只读展示项（对应服务端 GET /api/mcp/sessions 与 /api/mcp/access-requests 派生字段） */
export interface GrantViewItem {
  token: string;
  tool: string;
  wid: number | null;
  workbench_name: string | null;
  status: 'ok' | 'deleted';
}

export interface SessionGrantSummary {
  total: number;
  scoped: number;
  deleted: number;
  label: string;
}

/** 与服务端 parseGrant 同口径：只把正整数后缀（1..9999999999）识别为按台授权 */
export function parseGrantToken(token: string): { tool: string; wid: number | null } {
  const m = /^(.+)@([1-9]\d{0,9})$/.exec(token);
  return m ? { tool: m[1], wid: Number(m[2]) } : { tool: token, wid: null };
}

/** 优先使用服务端返回的 grants_view / tools_view；缺失时按同口径回退到前端已知台清单 */
export function resolveGrantViewItems(
  tokens: readonly string[],
  serverView?: readonly GrantViewItem[] | null,
  wbNames?: readonly { id: number; name: string }[],
): GrantViewItem[] {
  if (
    Array.isArray(serverView)
    && serverView.length === tokens.length
    && serverView.every((item, i) => item && item.token === tokens[i])
  ) {
    return [...serverView];
  }
  const map = new Map<number, string>();
  for (const w of wbNames ?? []) map.set(w.id, w.name);
  return tokens.map((token) => {
    const { tool, wid } = parseGrantToken(token);
    if (wid === null) return { token, tool, wid: null, workbench_name: null, status: 'ok' };
    if (map.has(wid)) return { token, tool, wid, workbench_name: map.get(wid) ?? '', status: 'ok' };
    return { token, tool, wid, workbench_name: null, status: 'deleted' };
  });
}

/** 将单条授权/申请项格式化为人类可读标签：
 *  - 全局授权：原样工具名
 *  - 有效按台授权：工具 @ 台名（#台号）（台名为空时回退为 工具 @ 台 #台号）
 *  - 已删除或未登记台：工具 @ 台 #台号（已删除或未登记） */
export function formatGrantViewLabel(item: GrantViewItem): string {
  if (item.wid === null) return item.tool;
  if (item.status === 'deleted') return `${item.tool} @ 台 #${item.wid}（已删除或未登记）`;
  const name = (item.workbench_name ?? '').trim();
  return name ? `${item.tool} @ ${name}（#${item.wid}）` : `${item.tool} @ 台 #${item.wid}`;
}

/** 单条按台授权的悬停提示（全局授权返回 undefined） */
export function formatGrantViewTooltip(item: GrantViewItem): string | undefined {
  if (item.wid === null) return undefined;
  if (item.status === 'deleted') {
    return `原授权项 ${item.token} 指向的台 #${item.wid} 已删除或未登记；保存该会话授权时会自动剔除`;
  }
  const name = (item.workbench_name ?? '').trim();
  return name
    ? `仅限台「${name}」（#${item.wid}），原授权项 ${item.token}`
    : `仅限台 #${item.wid}，原授权项 ${item.token}`;
}

/** 汇总会话「授权工具」列文案：默认拒绝 / N 个 / N 个（其中按台 M 个），并统计失效台条数 */
export function summarizeSessionGrants(
  grants: readonly string[],
  grantsView?: readonly GrantViewItem[] | null,
  wbNames?: readonly { id: number; name: string }[],
): SessionGrantSummary {
  const items = resolveGrantViewItems(grants, grantsView, wbNames);
  const total = items.length;
  const scoped = items.filter((g) => g.wid !== null).length;
  const deleted = items.filter((g) => g.wid !== null && g.status === 'deleted').length;
  const label = total === 0
    ? '默认拒绝'
    : scoped > 0
      ? `${total} 个（其中按台 ${scoped} 个）`
      : `${total} 个`;
  return { total, scoped, deleted, label };
}

/** 授权编辑器里不在当前下拉项中的遗留授权文案 */
export function formatUnavailableGrantLabel(
  token: string,
  grantsView?: readonly GrantViewItem[] | null,
): string {
  const matched = grantsView?.find((v) => v.token === token);
  if (matched && matched.wid !== null && matched.status === 'deleted') {
    return `${formatGrantViewLabel(matched)}，保存时将剔除`;
  }
  const parsed = parseGrantToken(token);
  if (parsed.wid !== null && (!matched || matched.status === 'deleted')) {
    return `${parsed.tool} @ 台 #${parsed.wid}（已删除或未登记），保存时将剔除`;
  }
  return `${token}（当前不可用）`;
}

/** 调用记录里的「错误」：没授权的几种，服务端记的是固定的英文短语，这里写成人话；其余的就是会话当时收到的那句话，照原样 */
const CALL_ERRORS: Record<string, string> = {
  'not granted': '没有这个工具的授权',
  'not granted: workbench scope': '没有这张卡片的授权',
  'not granted: bench scope': '没有这个台的授权',
  'not granted: report dimension scope': '没有这个报告维度的授权',
  'not granted: delegation': '没有本人签的代办委托',
  'not granted: upstream tool unavailable': '上游没有这个工具，或者没连上',
  'not granted: trees action is not read-only': '上游的这个动作会改东西，只放行只读的',
};
export const callErrorText = (error: string) => (Object.hasOwn(CALL_ERRORS, error) ? CALL_ERRORS[error] : error);

/** 页签写在网址里。「等你拍板」的链接带着申请编号（?access_request=3），直接到「权限申请」 */
export const GATEWAY_TABS = ['sessions', 'calls', 'requests', 'bench-requests', 'upstreams'] as const;
export type GatewayTab = (typeof GATEWAY_TABS)[number];
export const gatewayTab = (q: URLSearchParams): GatewayTab => GATEWAY_TABS.find((t) => t === q.get('tab')) ?? (q.get('access_request') ? 'requests' : 'sessions');

/** 「调用记录」里找一条条调用的条件，也写在网址里；until 是带时区的时刻，写坏了当没写 */
export interface CallQuery { session: string; tool: string; error: string; failed: boolean; until: string }
export const CALLS_PAGE = 50;
export function callQuery(q: URLSearchParams): CallQuery {
  const until = Date.parse(q.get('until') ?? '');
  return { session: q.get('session')?.trim() ?? '', tool: q.get('tool')?.trim() ?? '', error: q.get('error') ?? '', failed: q.get('failed') === '1', until: Number.isNaN(until) ? '' : new Date(until).toISOString() };
}
export const callAsked = (q: CallQuery): boolean => !!(q.session || q.tool || q.error || q.failed || q.until);
const callParams = (q: Partial<CallQuery>): Record<string, string> => ({ ...(q.session && { session: q.session }), ...(q.tool && { tool: q.tool }), ...(q.failed && { failed: '1' }), ...(q.error && { error: q.error }), ...(q.until && { until: q.until }) });
export const callsUrl = (q: CallQuery): string => `/api/mcp/calls?${new URLSearchParams({ limit: String(CALLS_PAGE), ...callParams(q) })}`;
export const callLogHref = (q: Partial<CallQuery>): string => `/mcp-gateways?${new URLSearchParams({ tab: 'calls', ...callParams(q) })}`;

export interface CallOrigin { channel?: string; client_info?: string; client_addr?: string; transport_id?: string }
/** 一次调用从哪来：走哪条路、哪个程序（接入时自报的名字和版本，没报就看 User-Agent 的头一段）、哪个地址。没记下来的不写 */
export function callFrom(c: CallOrigin): string {
  let who = '';
  try { const i = JSON.parse(c.client_info || '{}') as { name?: unknown; version?: unknown }; who = [i?.name, i?.version].filter((x) => typeof x === 'string' && x).join(' '); } catch { /* 不是 JSON，当没报 */ }
  const agent = c.transport_id?.startsWith('ua:') ? c.transport_id.slice(3).split(/[|\s]/)[0] : '';
  if (!who) who = agent.startsWith('Mozilla/') ? '浏览器' : agent;
  return [c.channel === 'rest' ? 'REST' : c.channel === 'mcp-invoke' ? 'MCP 调用' : 'MCP', who, c.client_addr].filter(Boolean).join(' · ');
}
