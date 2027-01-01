import type { TableContext } from './bench-table-view';
import type { HealthBuildInfo } from './build-info';
import type { StallReport } from './page-stalls';

export function getReportReviewInvitation(id: string, signal: AbortSignal): Promise<Response> {
  return fetch('/api/report-governance/review-invites/' + encodeURIComponent(id), { signal });
}
export function submitReportTemplateReview(dimension: string, version: number, note: string): Promise<Response> {
  return fetch('/api/report-dimensions/' + encodeURIComponent(dimension) + '/templates/' + version + '/review', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }),
  });
}

/** 报告治理只用站内本人登录，不添加管理口令。 */
export function getReportGovernanceInbox(after: number, signal?: AbortSignal): Promise<Response> {
  return fetch('/api/report-governance/inbox?after=' + after, { signal });
}
export function decideReportGovernance(id: string, action: 'confirm' | 'reject', digest: string): Promise<Response> {
  return fetch('/api/report-governance/inbox/' + encodeURIComponent(id) + '/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action === 'confirm' ? { snapshot_sha256: digest } : {}),
  });
}
import type { WorkItemListPage } from './work-items-view';
import { attentionSourceWarnings, seatAsksMore } from './attention-view';
import type { Cockpit, ExportPayload, PanelConfig, SopApp, SopDefinition, SopRun, SopRunClosureEvent, SopRunDetail, SopRunFile, Summary, Workbench, WorkbenchDraft, WorkbenchType } from './types';
import { getAdminToken, loginRequired, redirectToLogin } from './admin-token';
import type { InitialSessionCheck } from './session-watch';
import { IDENTITY_DOWN_TEXT, isIdentityUnavailable } from './identity-status';
import { RECENT_KEY } from './recent-view';
import { ROWS_KEY } from './bench-blocks/page-rows';
import { GOALS_KEY } from './goal-book';
import { TRIED_KEY } from './last-try';
import { OPEN_KEY } from './open-draft';
import { UNSEEN_KEY } from './unseen';
import type { BindMode, SopBinding } from './sop-binding-view';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getAdminToken();
  const baseHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) baseHeaders['X-Admin-Token'] = token; // 全局口令（direct-92be192a）：一处输入全页面写请求自动携带
  const res = await fetch(url, {
    ...init,
    headers: { ...baseHeaders, ...(init?.headers as Record<string, string> | undefined) },
  });
  if (loginRequired(res)) { redirectToLogin(); throw new Error('需要登录：正在前往登录页'); }
  const body = await res.json().catch(() => ({}));
  if (isIdentityUnavailable(res.status, body)) throw new Error(`${IDENTITY_DOWN_TEXT}，稍后再试`);
  if (!res.ok) {
    const b = body as { error?: string; message?: string; row_index?: number; control_url?: string | null };
    // #258 准入错误带具名码 + 中文 message（导入另带 row_index）：两者都显示，不当成缺口令
    const text = b.message ? `${b.message}（${b.error}${b.row_index !== undefined ? ` · 第 ${b.row_index + 1} 行` : ''}）` : (b.error || `HTTP ${res.status}`);
    const err = new Error(text + (b.control_url ? `：${b.control_url}${window.location.pathname}` : '')) as Error & { needAdminToken?: boolean; status?: number };
    err.status = res.status; // 让页面分得清「不在了」和「这会儿读不到」
    const admission = typeof b.error === 'string' && /^url_/.test(b.error);
    if ((res.status === 401 || res.status === 403) && !admission) err.needAdminToken = true; // 前端可捕获弹口令输入
    throw err;
  }
  return body as T;
}

/** 通用同源 JSON 请求（与 req 共享口令头、登录重定向与错误口径，供各域 API 文件复用而不散落 fetch）。 */
export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  return req<T>(url, { cache: 'no-store', ...init });
}

export const api = {
  listWorkbenches: (params: Record<string, string> = {}) =>
    req<Workbench[]>(`/api/workbenches?${new URLSearchParams(params)}`),
  getWorkbench: (id: number) => req<Workbench>(`/api/workbenches/${id}`),
  createWorkbench: (data: Partial<WorkbenchDraft>) =>
    req<Workbench>('/api/workbenches', { method: 'POST', body: JSON.stringify(data) }),
  updateWorkbench: (id: number, data: Partial<Workbench>) =>
    req<Workbench>(`/api/workbenches/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteWorkbench: (id: number) => req<{ ok: boolean }>(`/api/workbenches/${id}`, { method: 'DELETE' }),
  checkOne: (id: number) => req<Workbench>(`/api/workbenches/${id}/check`, { method: 'POST' }),
  checkAll: () => req<{ checked: number; up: number; down: number }>('/api/check-all', { method: 'POST' }),
  summary: () => req<Summary>('/api/summary'),
  listTypes: () => req<WorkbenchType[]>('/api/types'),
  createType: (data: Partial<WorkbenchType>) =>
    req<WorkbenchType>('/api/types', { method: 'POST', body: JSON.stringify(data) }),
  updateType: (id: number, data: Partial<WorkbenchType>) =>
    req<WorkbenchType>(`/api/types/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteType: (id: number) => req<{ ok: boolean }>(`/api/types/${id}`, { method: 'DELETE' }),
  getSettings: () => req<Record<string, string>>('/api/settings'),
  putSettings: (data: Record<string, string>) =>
    req<Record<string, string>>('/api/settings', { method: 'PUT', body: JSON.stringify(data) }),
  exportAll: () => req<ExportPayload>('/api/export'),
  listCockpits: () => req<Cockpit[]>('/api/cockpits'),
  getCockpit: (id: number) => req<Cockpit>(`/api/cockpits/${id}`),
  createCockpit: (data: { name: string; description?: string; panels?: PanelConfig[] }) =>
    req<Cockpit>('/api/cockpits', { method: 'POST', body: JSON.stringify(data) }),
  updateCockpit: (id: number, data: Partial<{ name: string; description: string; panels: PanelConfig[] }>) =>
    req<Cockpit>(`/api/cockpits/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCockpit: (id: number) => req<{ ok: boolean }>(`/api/cockpits/${id}`, { method: 'DELETE' }),
  getHealth: () => req<HealthBuildInfo & { uptime_s: number; workbenches: number; outbound?: { mode: 'off' } }>('/api/health'),
  importAll: (payload: ExportPayload, mode: 'merge' | 'replace') =>
    req<{ ok: boolean; imported: number; skipped: number }>('/api/import', {
      method: 'POST',
      body: JSON.stringify({ ...payload, mode }),
    }),
  // SOP 台管理面
  listSops: () => req<SopApp[]>('/api/sops'),
  publishSop: (slug: string, note?: string) =>
    req<SopApp>(`/api/sops/${slug}/publish`, { method: 'POST', body: JSON.stringify(note ? { note } : {}) }),
  deprecateSop: (slug: string) => req<SopApp>(`/api/sops/${slug}/deprecate`, { method: 'POST', body: '{}' }),
  // 给智能体用（A2A 人工绑定）：页面上只加「它能把这条流程叫起来」这一种
  listSopBindings: (slug: string) => req<SopBinding[]>(`/api/bindings?${new URLSearchParams({ type: 'sop', slug })}`),
  addSopBinding: (slug: string, node: string, mode: BindMode) =>
    req<{ ok: boolean }>('/api/bindings', { method: 'POST', body: JSON.stringify({ target_type: 'sop', target_slug: slug, agent_node: node, mode, direction: 'admits' }) }),
  revokeSopBinding: (id: number) => req<{ ok: boolean }>(`/api/bindings/${id}`, { method: 'DELETE' }),
  listSopRuns: (params: Record<string, string> = {}) =>
    req<SopRun[]>(`/api/sop/runs?${new URLSearchParams(params)}`),
  getSopRun: (id: number) => req<SopRunDetail>(`/api/sop/runs/${id}`),
  voidSopRun: (id: number, reason: string) => req<{ ok: boolean }>(`/api/sop/runs/${id}/void`, { method: 'POST', body: JSON.stringify({ reason }) }),
  getSopDefinition: (slug: string, version?: number, processMap = false, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (version) query.set('version', String(version));
    if (processMap) query.set('process', '1');
    return req<SopDefinition>(`/api/sops/${encodeURIComponent(slug)}/definition${query.size ? '?' + query : ''}`, { signal });
  },
  /** 单 run 附件：服务端判读授权，未授权 403（needAdminToken 标记不代表要口令，调用方按「需读授权」处理） */
  listSopRunFiles: (id: number) => req<{ run_id: number; items: SopRunFile[]; count: number }>(`/api/sop/runs/${id}/files`),
  getSopClosureEvents: (slug: string) => req<{ closure_events?: SopRunClosureEvent[] }>(`/api/sops/${encodeURIComponent(slug)}/timeline`),
  listActiveSopRuns: () => req<SopRun[]>('/api/sop/runs/active'),
  /** 事项列表：管理员看全部，登录的人只看自己建立的；cursor 翻页，counts 是整个可见范围按状态的计数 */
  listWorkItems: (params: Record<string, string> = {}) =>
    req<WorkItemListPage>(`/api/work-items?${new URLSearchParams(params)}`),
};

export function typeLabel(types: WorkbenchType[], key: string): WorkbenchType | undefined {
  return types.find((t) => t.key === key);
}

/** 下载需要鉴权的文件：fetch 带上口令头（控制面）与同源 cookie（业务面的读授权会话），再交给浏览器保存。
 *  普通 <a href> 不带 X-Admin-Token，控制面上会 403。 */
/** 退出：注销市场会话（站内账号、飞书登录的都是市场会话）。Odoo 已下线（2026-11-17），不再顺带撤 Odoo 会话。 */
export async function logoutCurrentSession(): Promise<{ ok: boolean; message?: string }> {
  try { for (const key of [RECENT_KEY, ROWS_KEY, UNSEEN_KEY, TRIED_KEY, OPEN_KEY, GOALS_KEY]) localStorage.removeItem(key); } catch { /* 浏览器不让存：本来就没记 */ } // 「最近打开」、表格选过的每页几行、对会话说了还没看到的几句、没送到的那句和为什么、开新会话写到一半的、给会话立的目标，不留给下一个用这台电脑的人
  try {
    const r = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const body = await r.json().catch(() => null);
    if (!r.ok || !body?.ok) return { ok: false, message: typeof body?.error === 'string' ? body.error : '无法确认退出，请勿在共享设备上离开当前浏览器。' };
    return { ok: true };
  } catch { return { ok: false, message: '无法连接服务器，无法确认退出，请勿在共享设备上离开当前浏览器。' }; }
}

export async function downloadAuthed(url: string, filename: string): Promise<void> {
  const token = getAdminToken();
  const res = await fetch(url, { headers: token ? { 'X-Admin-Token': token } : {} });
  if (!res.ok) throw new Error(res.status === 403 ? '没有读授权' : `HTTP ${res.status}`);
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** 事项和它的日志（阶段八 8d 事项页）。不走 apiFetch：没登录（401）、看不到（404）由页面自己说，不弹管理员口令。
 *  带上口令头：管理员用口令时也能看全部。 */
export async function getWorkItem(id: string): Promise<{ status: number; body: unknown }> {
  const token = getAdminToken();
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}`, { headers: token ? { 'X-Admin-Token': token } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** #941 第 2a 步：读取事项的目标验收绑定只读视图（不触发 verify 执行）。 */
export async function getWorkItemVerify(id: string): Promise<{ status: number; body: unknown }> {
  const token = getAdminToken();
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}/verify`, { headers: token ? { 'X-Admin-Token': token } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** 事项对话里的席位消息（阶段七 R2）：看过、回复。管理员带口令；建立人本人凭登录 */
export async function postSeatMessagesRead(id: string): Promise<{ status: number; body: { marked?: number; error?: string } }> {
  const token = getAdminToken();
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}/messages/read`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Admin-Token': token } : {}) }, body: '{}' });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
export async function postSeatMessageReply(id: string, messageId: number, text: string): Promise<{ status: number; body: { sent?: boolean; reason?: string; error?: string } }> {
  const token = getAdminToken();
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}/messages/${messageId}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Admin-Token': token } : {}) }, body: JSON.stringify({ text }) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** 建立人本人验收、退回自己的事项（阶段八 8e）。不走 apiFetch：没登录、被拒由页面自己说，不弹管理员口令 */
export async function postCreatorDecision(id: string, answer: string, reason: string): Promise<{ status: number; body: { duplicate?: boolean; result?: { error?: string; message?: string }; error?: string; message?: string } }> {
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer, reason }) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

// #1107 问二：建立人撤回助理代建、还在等过目的事项。不走 apiFetch：没登录、被拒由页面自己说，不弹管理员口令
export async function postCreatorWithdraw(id: string): Promise<{ status: number; body: { error?: string; message?: string; state?: string } }> {
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}/withdraw`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** 市场页确认节点决策卡（#1107 A）。只认属主本人的登录，不带管理口令；401、403 原样回给调用方按服务端的说法写。status 0 = 没拿到应答 */
export async function postHostDecision(path: string, payload: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).catch(() => null);
  if (!res) return { status: 0, body: null };
  if (loginRequired(res)) redirectToLogin();
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** 同一份只读请求在短时间内只发一次：外壳和页面同时要（「关注」、当前身份、驾驶舱列表），首屏不重复打。
 *  键带上管理员口令（口令不同结果不同）；读失败不留缓存。办完一件事用 attentionChanged() 清掉「关注」再广播 */
const SHARED_TTL = 2000;
const sharedMemo = new Map<string, { at: number; p: Promise<unknown> }>();
/** 从一页带到下一页的：到了先摆上，再在后面接着读。只在内存里，刷新就没有 */
const carried = new Map<string, unknown>();
export const carry = { get: <T>(key: string) => carried.get(key) as T | undefined, set: (key: string, value: unknown): void => { carried.set(key, value); } };
/** 选了一半、还没交的答案带在哪一格（components/QuestionCard.tsx） */
export const HALF_CHOSEN = 'picks';
/** 身份变了：共用的取数缓存、带着的全部丢掉（上一个人读到的不能给下一个人用） */
export function clearShared(): void { sharedMemo.clear(); carried.clear(); attentionOkAt = null; }
export function shared<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const k = `${key}|${getAdminToken()}`;
  const hit = sharedMemo.get(k);
  if (hit && Date.now() - hit.at < SHARED_TTL) return hit.p as Promise<T>;
  const p = fn();
  sharedMemo.set(k, { at: Date.now(), p });
  p.catch(() => sharedMemo.delete(k));
  return p;
}
function forgetShared(key: string) { for (const k of [...sharedMemo.keys()]) if (k.startsWith(`${key}|`)) sharedMemo.delete(k); }

/** 「关注」：给这个身份的全部条目和总数。status 0 = 连不上 */
/** identityDown：身份服务连不上（502 identity_unavailable）——这时不是「没有待办」，页面要说「暂时取不到」 */
/** stuckCount：停太久的一共几件（counts.stuck_count，含超出上限没列出来的）；旧的应答没有就是 null */
/** seatAsksMore：AI 员工的提问没列全（#720 的 sources['seat-asks'].more） */
/** readable：正文是完整 JSON，items 数组及条目标识有效；false 不能当作有效空清单。 */
export type AttentionRead = { status: number; readable: boolean; items: AttentionItemLite[]; total: number | null; identityDown: boolean; stuckCount: number | null; seatAsksMore: boolean; sourceWarnings: string[] };
type AttentionItemLite = { source: string; source_id: string; category: string; [k: string]: unknown };
/** 本页这次打开以来，最后一次读到完整「关注」清单的时刻（毫秒）；读不到时页面用它说「上次读到是多久以前」，没读到过是 null */
let attentionOkAt: number | null = null;
export const lastAttentionOkAt = (): number | null => attentionOkAt;
export function getAttention(): Promise<AttentionRead> {
  return shared('attention', async () => {
    try {
      const token = getAdminToken();
      const r = await fetch('/api/attention', { headers: token ? { 'X-Admin-Token': token } : {} });
      const raw: unknown = await r.json().catch(() => null);
      const j = (r.ok && raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as { items?: AttentionItemLite[]; counts?: { total?: number; stuck_count?: number }; sources?: unknown };
      const readable = r.ok && Array.isArray(j.items) && j.items.every((item) => item && typeof item === 'object' && typeof item.source === 'string' && typeof item.source_id === 'string');
      if (readable) attentionOkAt = Date.now();
      return { status: r.status, readable, items: readable ? j.items! : [], total: readable && typeof j.counts?.total === 'number' ? j.counts.total : null, identityDown: isIdentityUnavailable(r.status, raw), stuckCount: readable && typeof j.counts?.stuck_count === 'number' ? j.counts.stuck_count : null, seatAsksMore: readable && seatAsksMore(j.sources), sourceWarnings: readable ? attentionSourceWarnings(j.sources) : [] };
    } catch { return { status: 0, readable: false, items: [], total: null, identityDown: false, stuckCount: null, seatAsksMore: false, sourceWarnings: [] }; }
  });
}
/** 办完一件：清掉「关注」的缓存，再广播（侧栏角标、全景都跟着刷新） */
export const ATTENTION_CHANGED = 'wm-attention-changed';
export function attentionChanged() { forgetShared('attention'); window.dispatchEvent(new Event(ATTENTION_CHANGED)); }

/** 等你拍板的条数（侧栏「全景」的角标）：取「关注」的总数；没登录、读不到返回 null，不弹口令 */
export async function getAttentionCount(): Promise<number | null> {
  const a = await getAttention();
  return a.status >= 200 && a.status < 300 ? a.total : null;
}

/** 驾驶舱列表（侧栏「我的驾驶舱」）：和驾驶舱页共用一次读 */
export const listCockpitsShared = (): Promise<Cockpit[]> => shared('cockpits', () => api.listCockpits());

/** 当前登录身份（登录门的 /api/auth/me）：外壳的用户卡、全景的问候语用。拿不到就是 null，不弹口令。
 *  叫 getAuthMe 不叫 getMe：事项详情那条线（#565）在这里也加了一个 getMe，两边先后合进 main 时不撞名；都合了以后收成一份。 */
/** 页面脚本读不到才问一次，登录跳转或其他格式的答复不用于判断换版。 */
export async function readShellHtml(signal: AbortSignal) {
  const r = await fetch('/', { cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers: { Accept: 'text/html' }, signal });
  return r.ok && r.headers.get('content-type')?.startsWith('text/html') ? r.text() : null;
}

/** 报这一页卡了多久（page-stalls.ts）。build 是这个网页自己的入口文件，市场拿它认是不是现在这一版。报不上就算了：不提示、不重试，也不当成登录失效 */
export function postPageStall(build: string, report: StallReport): void {
  void fetch('/api/health/page-stalls', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ build, ...report }) }).catch(() => {});
}

/** can：服务端按这个人算好的能做什么（create_cockpit 建驾驶舱，remember_knowledge 把拍板记成经验，#745） */
export type AuthMe = { authenticated?: boolean; login?: string | null; via?: string | null; principal?: string | null; display_name?: string | null; roles?: { id: string }[]; can?: { create_cockpit?: boolean; remember_knowledge?: boolean } };
export function getAuthMe(initial?: InitialSessionCheck): Promise<AuthMe | null> {
  return shared('auth-me', async () => {
    if (initial) {
      const probe = await initial.result.catch(() => null);
      if (!initial.current()) return null;
      // 会话检查和用户卡都是同站登录身份，没有管理员口令头。检查失败时仍走用户卡原有读取。
      const me = probe?.body as AuthMe | null;
      if (probe?.status === 200 && typeof me?.authenticated === 'boolean') return me;
    }
    try { const r = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' }); return r.ok ? await r.json() as AuthMe : null; } catch { return null; }
  });
}
/** 登录的是谁：按人记在本机浏览器里的东西用。没登录、拿不到是空串，就不记 */
export const loginNow = (): Promise<string> => getAuthMe().then((m) => (m?.authenticated && m.login) || '');
/** 能不能把拍板记成经验（/api/auth/me 的 can.remember_knowledge，和记的时候同一处判断）：拿不到当不能 */
export const canRememberKnowledge = (): Promise<boolean> => getAuthMe().then((m) => m?.can?.remember_knowledge === true);
/** 「记成经验」的三个口子（#745）：缺省档、「我处理过的」、补记。带登录的 cookie；返回状态码和应答体，让页面给说法；断网当 0 */
async function rememberCall(path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(path, { credentials: 'same-origin', ...init, headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const getRememberDefaults = (source: string, sourceId: string) => rememberCall(`/api/knowledge/remember/defaults?${new URLSearchParams({ source, source_id: sourceId })}`);
export const getRecentAnswers = () => rememberCall('/api/knowledge/remember/recent');
export const postRememberLater = (req: { source: string; source_id: string; lesson: string; cue?: string; visibility?: string }) => rememberCall('/api/knowledge/remember', { method: 'POST', body: JSON.stringify(req) });

/** 答席位提问（阶段七：建立人能答自己事项上的提问）：带选项的给 answer（必须是选项之一），否则给 text。
 *  管理员带口令；建立人本人凭登录。不走 apiFetch：没登录、看不到由页面自己说，不弹管理员口令。 */
export async function postAskAnswer(id: string, qid: string, input: { answer?: string; text?: string }): Promise<{ status: number; body: { duplicate?: boolean; result?: { ok?: boolean; sent?: boolean; reason?: string; message?: string; error?: string }; error?: string; options?: string[] } }> {
  const token = getAdminToken();
  const res = await fetch(`/api/work-items/${encodeURIComponent(id)}/asks/${encodeURIComponent(qid)}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Admin-Token': token } : {}) }, body: JSON.stringify(input) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** 当前登录身份（登录门的 /api/auth/me）：拿不到就是 null，不弹口令 */
export async function getMe(): Promise<{ authenticated?: boolean; login?: string | null; via?: string | null } | null> {
  try { const r = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' }); return r.ok ? await r.json() : null; } catch { return null; }
}

/** 工作台市场（照原型重做的 /market）：工作台、流程、技能、在办的流程四个来源各读各的，返回状态码让页面给说法；
 *  不走 apiFetch（读不到不弹管理员口令）。带上口令头：管理员用口令时和别处看到的一样。断网当状态码 0 */
async function marketGet(url: string, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
  try {
    const token = getAdminToken();
    const r = await fetch(url, { headers: token ? { 'X-Admin-Token': token } : {}, signal });
    if (loginRequired(r)) { redirectToLogin(); return { status: 401, body: null }; }
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const getMarketWorkbenches = (signal?: AbortSignal) => marketGet('/api/workbenches', signal);
/** 市场的公开巡检设置（不弹口令，用于判断是否关闭定期健康巡检，#1220） */
export const getMarketSettings = (signal?: AbortSignal) => marketGet('/api/settings', signal);
/** 市场的连接器（MCP 上游）：只给管理员，页面只在管理员身份下才调 */
export const getMarketConnectors = (signal?: AbortSignal) => marketGet('/api/mcp/upstreams', signal);
/** 单个台的详情页（/market/wb/:id）：带状态码，让页面分「不在了」「没权限」「读不到」 */
export const getMarketWorkbench = (id: number) => marketGet(`/api/workbenches/${id}`);
export const getMarketSops = (signal?: AbortSignal) => marketGet('/api/sops', signal);
export const getMarketSkills = (signal?: AbortSignal) => marketGet('/api/skills', signal);
export const getMarketSkillVersions = (slug: string) => marketGet(`/api/skills/${encodeURIComponent(slug)}/versions`);
/** 技能当前版本里的一个文件，连同文件清单 */
export const getMarketSkillFile = (slug: string, path: string) => marketGet(`/api/skills/${encodeURIComponent(slug)}/file?path=${encodeURIComponent(path)}`);
export const getMarketRunningSops = (signal?: AbortSignal) => marketGet('/api/sop/runs/active', signal);

/** 「谁能做什么」（照原型重做的 /access）：授予、主体、角色、角色矩阵各读各的，返回状态码让页面给说法；核准、不给（撤销待核的授予）也一样。
 *  不走 apiFetch（被拒时不弹管理员口令，页面自己说）。带上口令头：管理员用口令时能看全部。断网当状态码 0 */
async function accessCall(url: string, init?: { method: string; body: unknown }): Promise<{ status: number; body: unknown }> {
  try {
    const token = getAdminToken();
    const headers: Record<string, string> = { ...(token ? { 'X-Admin-Token': token } : {}), ...(init ? { 'Content-Type': 'application/json' } : {}) };
    const r = await fetch(url, init ? { method: init.method, headers, body: JSON.stringify(init.body ?? {}) } : { headers });
    if (loginRequired(r)) { redirectToLogin(); return { status: 401, body: null }; }
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const getAccessGrants = () => accessCall('/api/grants');
/** 领域（/areas，领域第 1 步）：读、建（「把部门迁成领域」随部门清退撤掉，属主 2026-12-21）；负责人走授予（起草 → 提交 → 放行）。和「谁能做什么」同一个调法：被拒时页面自己说，不弹口令 */
export const getAreas = () => accessCall('/api/areas');
export const getArea = (id: string) => accessCall(`/api/areas/${encodeURIComponent(id)}`);
export const createArea = (id: string, name: string) => accessCall('/api/areas', { method: 'POST', body: { id, name } });
export const draftAreaLead = (principal: string, area: string) => accessCall('/api/grants', { method: 'POST', body: { principal, role: 'area-lead', scope: `area:${area}`, reason: '在领域页指定负责人' } });
export const submitAccessGrant = (id: number) => accessCall(`/api/grants/${id}/submit`, { method: 'POST', body: {} });
export const getAccessPrincipals = () => accessCall('/api/principals');
export const getAccessRoles = () => accessCall('/api/roles');
export const getAccessMatrix = () => accessCall('/api/roles/matrix');
export const getAccessNonHuman = () => accessCall('/api/access/non-human');
export const approveAccessGrant = (id: number) => accessCall(`/api/grants/${id}/approve`, { method: 'POST', body: {} });
export const declineAccessGrant = (id: number, reason: string) => accessCall(`/api/grants/${id}/revoke`, { method: 'POST', body: { reason } });
/** 站内账号（docs/local-accounts.md P4，「谁能做什么」的「账号」页签）：只有管理员能用 */
const acct = (u: string) => `/api/local-accounts/${encodeURIComponent(u)}`;
export const getLocalAccounts = () => accessCall('/api/local-accounts');
export const createLocalAccount = (username: string, displayName: string) => accessCall('/api/local-accounts', { method: 'POST', body: { username, display_name: displayName } });
export const resetLocalAccount = (u: string) => accessCall(`${acct(u)}/reset-password`, { method: 'POST', body: {} });
export const unlockLocalAccount = (u: string) => accessCall(`${acct(u)}/unlock`, { method: 'POST', body: {} });
export const approveLocalAccount = (u: string) => accessCall(`${acct(u)}/approve`, { method: 'POST', body: {} });
export const rejectLocalAccount = (u: string) => accessCall(`${acct(u)}/reject`, { method: 'POST', body: {} });
/** 本人改密码：只认登录着的本人（市场会话），要原密码；成功后这个账号的会话全部注销，要重新登录 */
export const changeOwnPassword = (current: string, next: string) => accessCall('/api/local-accounts/_self/password', { method: 'POST', body: { current, next } });
export const setPrincipalStatus = (id: string, on: boolean, reason: string) => accessCall(`/api/principals/${on ? 'restore' : 'disable'}`, { method: 'POST', body: { id, reason } });

/** 改一件事项的期限（只有建立人）：POST /api/work-items/<id>/due { due: 'YYYY-MM-DD' | null }；null 是清掉 */
export async function setWorkItemDue(id: string, due: string | null): Promise<{ status: number; body: Record<string, unknown> | null }> {
  try {
    const r = await fetch(`/api/work-items/${encodeURIComponent(id)}/due`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ due }) });
    return { status: r.status, body: await r.json().catch(() => null) as Record<string, unknown> | null };
  } catch { return { status: 0, body: null }; }
}

/** 改一件事项的优先级（建立人本人或管理层，#941 第 1a 步）：POST /api/work-items/<id>/priority { priority: 'P0'…'P3' } */
export async function setWorkItemPriority(id: string, priority: string): Promise<{ status: number; body: Record<string, unknown> | null }> {
  try {
    const r = await fetch(`/api/work-items/${encodeURIComponent(id)}/priority`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ priority }) });
    return { status: r.status, body: await r.json().catch(() => null) as Record<string, unknown> | null };
  } catch { return { status: 0, body: null }; }
}

/** 「团队」页（规范 14）：团队、部门、人各读各的，返回状态码让页面给说法；认领、指定负责人、建部门也一样。
 *  不走 apiFetch（被拒时不弹管理员口令，页面自己说）。带上口令头：管理员用口令时能看到待认领的团队。断网当状态码 0 */
async function teamCall(url: string, init?: { method: string; body: unknown }): Promise<{ status: number; body: unknown }> {
  try {
    const token = getAdminToken();
    const headers: Record<string, string> = { Accept: 'application/json', ...(token ? { 'X-Admin-Token': token } : {}), ...(init ? { 'Content-Type': 'application/json' } : {}) };
    const r = await fetch(url, init ? { method: init.method, credentials: 'same-origin', headers, body: JSON.stringify(init.body ?? {}) } : { credentials: 'same-origin', headers });
    if (loginRequired(r)) { redirectToLogin(); return { status: 401, body: null }; }
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const getTeams = () => teamCall('/api/teams');
/** 分给我的成员、我负责的团队（驾驶舱「AI 员工」用） */
export const getMyTeams = () => teamCall('/api/teams/mine');
export const getTeamAreas = () => teamCall('/api/areas');
export const getTeamPeople = () => teamCall('/api/principals');
/** 认领只挂领域（部门随清退不再能选，属主 2026-12-21）；负责人随认领一起提 */
export const claimTeam = (
  host: string,
  team: string,
  target: { areas: { id: string; primary?: boolean }[]; leads?: string[] },
) => teamCall('/api/teams/claim', {
  method: 'POST',
  body: { host, team, areas: target.areas, ...(target.leads?.length ? { leads: target.leads } : {}) },
});
export const addTeamArea = (host: string, team: string, area: string) => teamCall('/api/teams/areas/add', { method: 'POST', body: { host, team, area } });
export const removeTeamArea = (host: string, team: string, area: string) => teamCall('/api/teams/areas/remove', { method: 'POST', body: { host, team, area } });
export const setTeamPrimaryArea = (host: string, team: string, area: string) => teamCall('/api/teams/areas/primary', { method: 'POST', body: { host, team, area } });
export const addTeamLead = (host: string, team: string, principal: string) => teamCall('/api/teams/leads', { method: 'POST', body: { host, team, principal } });
export const removeTeamLead = (host: string, team: string, principal: string) => teamCall('/api/teams/leads/remove', { method: 'POST', body: { host, team, principal } });
/** 移除一个节点已经不报的团队：归属结束，市场记着的名册一起收起。节点还在报的服务端会拒（409 team_still_reported） */
export const removeTeam = (host: string, team: string) => teamCall('/api/teams/release', { method: 'POST', body: { host, team, remove: true } });
/** 把一个成员分配给某位员工、收回（规范 14 第二节）：席位按 seat 加 seat_id 认；能不能做服务端判（负责人、管理层） */
export const assignTeamSeat = (host: string, team: string, seat: string, seat_id: string, principal: string) => teamCall('/api/teams/assign', { method: 'POST', body: { host, team, seat, seat_id, principal } });
/** 一步改派（#682）：一个事务里收回并分给另一个人；200 { ok, changed, id, from }，拒绝的状态码和错误码同分配 */
export const reassignTeamSeat = (host: string, team: string, seat: string, seat_id: string, principal: string) => teamCall('/api/teams/reassign', { method: 'POST', body: { host, team, seat, seat_id, principal } });
export const unassignTeamSeat = (host: string, team: string, seat: string, seat_id: string) => teamCall('/api/teams/unassign', { method: 'POST', body: { host, team, seat, seat_id } });
/** #1107 标记或取消个人助理席位（POST /api/teams/assistant；每人每节点至多一个，WM_ASSISTANT_SEAT_MARK=off 回 404） */
export const setTeamSeatAssistant = (host: string, team: string, seat: string, seat_id: string, assistant: boolean) => teamCall('/api/teams/assistant', { method: 'POST', body: { host, team, seat, seat_id, assistant } });

/** 席位名册（阶段七 #581）：登录的人能读，只当显示用（句柄换名字）。读不到给空，页面照旧显示句柄 */
export async function getRosterTeams(): Promise<unknown[]> {
  try {
    // 名册只用来把句柄换成名字：最多等 8 秒，读不到就显示句柄，不让它拖住页面
    const r = await fetch('/api/a2a/teams', { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    const j = await r.json() as { teams?: unknown } | null; // 没登录的 401 也读完：正文没人读，浏览器就一直当这次请求没完
    return r.ok && Array.isArray(j?.teams) ? j.teams : [];
  } catch { return []; }
}


/** 关系的提议（规范 14「关系由谁说了算」）：服务端按看的人裁好；确认、驳回或撤回。返回状态码让页面给说法 */
export const getRelationProposals = () => teamCall('/api/relations/proposals');
export const approveRelationProposal = (id: number) => teamCall(`/api/relations/proposals/${id}/approve`, { method: 'POST', body: {} });
export const rejectRelationProposal = (id: number, reason: string) => teamCall(`/api/relations/proposals/${id}/reject`, { method: 'POST', body: { reason } });

/** 算超时了最多一共取几次。隔一阵没人看的大视图，数据不在内存里，要从盘上读：每取一次多读进来一截，实测头两次都超时、第三次才出来 */
const RENDER_TRIES = 4;
/** 数据视图的取数入口（驾驶舱按引用取一份视图）：带登录的 cookie，不带管理口令（入口不认口令）。
 *  返回状态码和 error 代号，让块自己给说法；断网当状态码 0。
 *  again：算超时、准备接着取之前问一句，页面在这时写「还在读」；人已经换了别的，回 false 就不再取（一次取数要占住台库几秒） */
export async function getBenchView(ref: { bench: string; view: string }, params: Record<string, string> = {}, again: () => boolean = () => true): Promise<{ status: number; body: unknown; error?: string }> {
  try {
    const q = new URLSearchParams({ view: ref.view });
    for (const [k, v] of Object.entries(params)) if (typeof v === 'string' && v !== '') q.set(`p.${k}`, v);
    const get = () => fetch(`/api/bench-views/${encodeURIComponent(ref.bench)}/render?${q}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    let r = await get();
    for (let n = 1; r.status === 504 && n < RENDER_TRIES && again(); n++) { await r.text().catch(() => ''); r = await get(); }
    const body = await r.json().catch(() => null) as { error?: string } | null;
    return { status: r.status, body: r.ok ? body : null, error: typeof body?.error === 'string' ? body.error : undefined };
  } catch { return { status: 0, body: null }; }
}

/** 数据视图的变更游标（实时刷新轮询用）：状态码 + 游标；断网当状态码 0 */
export async function getBenchChanges(bench: string): Promise<{ status: number; cursor: string | null; error?: string }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(bench)}/changes`, { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' });
    const body = await r.json().catch(() => null) as { cursor?: unknown; error?: string } | null;
    return { status: r.status, cursor: r.ok && typeof body?.cursor === 'string' ? body.cursor : null, error: typeof body?.error === 'string' ? body.error : undefined };
  } catch { return { status: 0, cursor: null }; }
}

/** 数据视图的两个只读入口（往驾驶舱里挂视图时选台、选视图用）：带登录的 cookie，不带管理口令。
 *  返回状态码和应答体（出错时应答体里有 error 代号），让页面给说法；断网当状态码 0 */
async function benchViewsGet(path: string, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export type BenchTableDetail = { version: number; view: string; params: Record<string, string>; filter_labels: Record<string, string>; revision: string; dataset_title: string; dataset_description?: string; row: Record<string, unknown>; columns: {name: string; label?: string; type?: string}[]; source_row: Record<string, unknown> | null; source_rows: Record<string, unknown>[]; source_truncated: boolean; source_columns: {name: string; label?: string; type?: string}[]; source_status: string; source_message: string };
export async function readBenchTableRow(bench: string, target: TableContext, index: number, row: Record<string, unknown>): Promise<{ status: number; body: BenchTableDetail | null }> {
  try {
    const response = await fetch('/api/bench-views/' + encodeURIComponent(bench) + '/table/row', { method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json', Accept: 'application/json'}, body: JSON.stringify({target,index,row}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch { return {status: 0, body: null}; }
}
export async function exportBenchTable(bench: string, target: TableContext): Promise<{status: number; blob?: Blob; count?: number; error?: unknown}> {
  try {
    const response = await fetch('/api/bench-views/' + encodeURIComponent(bench) + '/table/export', { method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json', Accept: 'text/csv'}, body: JSON.stringify(target) });
    if (!response.ok) return {status: response.status, error: await response.json().catch(() => null)};
    const count = response.headers.get('X-Row-Count');
    if (!/^text\/csv(?:;|$)/i.test(response.headers.get('Content-Type') ?? '') || !count || !/^\d+$/.test(count) || response.headers.get('X-View-Version') !== String(target.version) || response.headers.get('X-Table-Revision') !== target.revision) return {status: 502};
    return {status: response.status, blob: await response.blob(), count: Number(count)};
  } catch { return {status: 0}; }
}
/** #1285 行内编辑：按主键改表格的一格（服务端 bench-store.updateCell）。table 原样回传取数时的 TableContext（严格白名单，不加键）；
 *  cell.key 要给齐数据集的全部主键列，value 为 null 表示清空，expect 给了就「值没变才写」。成功时应答里的 value 是服务端规范化后的值，以它为准 */
export type BenchCellUpdate = { dataset: string; column: string; value: unknown; updated: number; revision: string; updated_by?: string; updated_at?: number; unchanged?: boolean };
export async function updateBenchTableCell(bench: string, target: TableContext, cell: { key: Record<string, unknown>; column: string; value: unknown; expect?: unknown }): Promise<{ status: number; body: (BenchCellUpdate & { error?: string; message?: string; details?: unknown }) | null }> {
  try {
    const response = await fetch('/api/bench-views/' + encodeURIComponent(bench) + '/table/cell', { method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json', Accept: 'application/json'}, body: JSON.stringify({ table: target, cell }) });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch { return {status: 0, body: null}; }
}
export const listBenchViews = () => benchViewsGet('/api/bench-views');
/** 同一份台清单，各台多带视图的键和标题（市场里按名字找视图） */
export const listBenchViewNames = () => benchViewsGet('/api/bench-views?include=views');
export const getBenchViewDoc = (bench: string) => benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/view`);
/** 视图台页面的入口：ref 写卡片 id 或台标识。200 时 body 是 BenchEntry；读不到的、不存在的、没开台库的、还没有视图描述的都是同一个 404（页面照原来的方式打开卡片）；没登录 401 */
export type BenchEntry = { bench: { slug: string; title: string; workbench_id: number | null; /** 卡片现在的名字：只给能改名的人；没有对应卡片是 null */ card_title?: string | null }; version: number; title: string; default_view: string; views: { key: string; title: string; report_only?: boolean }[]; has_report_only?: boolean; can: { rename: boolean; /** 能进这个台的 MCP 管理页（#904） */ mcp: boolean; /** 能批台上的 MCP 申请 */ mcp_decide: boolean; /** 能看这个台的报告（报告第 1 步 PR D） */ reports: boolean; /** 能对报告回应 */ respond: boolean; /** 能管理这个台的视图，可切换「显示全部（含取数块）」（#1237） */ manage_views?: boolean; /** 能进入数据集退役与恢复页 */ dataset_lifecycle?: boolean } };
/** #1086 改台对应的卡片：PUT /api/bench-views/<台标识>/workbench { workbench_id }，null 是去掉对应；只有管理层（和改台名同一个判法）。返回状态码和应答体；断网当状态码 0 */
export async function linkBenchCard(slug: string, workbenchId: number | null): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(slug)}/workbench`, { method: 'PUT', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ workbench_id: workbenchId }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 改台名（#905）：PUT /api/bench-views/<卡片 id>/title，{ title } 或 { from_card: true }，带 base_title（页面看到的名字）防覆盖。返回状态码和应答体；断网当状态码 0 */
export async function renameBenchTitle(ref: string | number, body: { title?: string; from_card?: true; base_title: string }): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(String(ref))}/title`, { method: 'PUT', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 台上的报告（报告第 1 步 PR D）：清单、一份、回应。返回状态码和应答体，页面据此给说法；断网当状态码 0 */
export type ReportStance = 'agree' | 'dispute' | 'supplement';
export type ReportListItem = { id: number; dimension_id: string; template_version: number; binding_version: number; subject: string; subject_name?: string; content_sha256: string; producer: string; producer_kind: 'human' | 'ai'; supersedes: number | null; superseded_by: number | null; created_at: number; archived?: boolean; archived_at?: number; archived_by?: string; archive_reason?: string };
export type ReportResponse = { id: number; report_id: number; claim_key: string; stance: ReportStance; reason: string; responder: string; responder_kind: 'human' | 'ai'; position: string; supersedes: number | null; created_at: number; mine?: boolean };
export type ReportClaim = { claim_key: string; kind: string; text: string; basis: { slot: string; key: (string | number | boolean)[] }[]; responses: ReportResponse[]; open_dispute: boolean };
export type ReportNode = { id: string; type: string; display_text?: string; /** 图片节点：冻结的链接、替代文字、图的 sha256 */ src?: string; alt?: string; sha256?: string; title?: string; content?: string; children?: ReportNode[]; columns?: number[]; component?: string; props?: Record<string, unknown>; data?: { columns: { name: string; type: string; label?: string }[]; rows: Record<string, unknown>[] } };
export type ReportSource = { slot: string; view: string; block: number; view_version: number; view_sha256: string; rows: number; completeness: string };
export type ReportRead = {
  report: ReportListItem & { template_sha256: string; inputs: { parameters: Record<string, string>; fields: Record<string, string> }; body: { schema_version: 2; title: string; body: ReportNode[] }; sources: ReportSource[] };
  claims: ReportClaim[]; responses: ReportResponse[]; gate: Record<string, unknown> | null; open_disputes: number;
  template: { stances: string[]; claims: { kind: string; label: string }[] };
  names?: ReportNames;
};
/** 报告给人看的名字（#937）：服务端取不到给 null，页面写「未命名」，不显示内部标识 */
export type ReportPositionPart = { role: string | null; scope: string | null };
export type ReportNames = {
  dimension: string | null; producer_label?: string | null; actors: Record<string, string | null>;
  positions: Record<string, ReportPositionPart[] | 'mcp' | 'builtin'>;
  sources: { slot: string; view: string | null; block: string | null }[];
};
export type ReportListNames = { dimensions: Record<string, string | null>; actors: Record<string, string | null> };
export type ReportArchiveMode = 'active' | 'archived' | 'all';
export type ReportSubjectNameEntry = { subject: string; display_name: string; updated_by: string; updated_at: number };
const reportsBase = (ref: string | number) => `/api/bench-views/${encodeURIComponent(String(ref))}/reports`;
export const listBenchReports = (ref: string | number, subject?: string, archived?: ReportArchiveMode) => {
  const q = new URLSearchParams();
  if (subject) q.set('subject', subject);
  if (archived && archived !== 'active') q.set('archived', archived);
  const qs = q.toString();
  return benchViewsGet(reportsBase(ref) + (qs ? `?${qs}` : ''));
};
export const getBenchReport = (ref: string | number, id: number, signal?: AbortSignal) => benchViewsGet(`${reportsBase(ref)}/${id}`, signal);
export async function respondBenchReport(ref: string | number, id: number, body: { claim_key?: string; stance: string; reason: string; supersedes?: number }): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`${reportsBase(ref)}/${id}/responses`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export async function archiveBenchReport(ref: string | number, id: number, archived: boolean, reason?: string): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`${reportsBase(ref)}/${id}/archive`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ archived, ...(reason ? { reason } : {}) }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const getReportSubjectNames = (ref: string | number) => benchViewsGet(`/api/bench-views/${encodeURIComponent(String(ref))}/report-subject-names`);
export async function putReportSubjectNames(ref: string | number, names: Record<string, string | null>): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(String(ref))}/report-subject-names`, { method: 'PUT', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ names }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 报告审阅：台共享列与流程状态；能力与并发判定由服务端提供。 */
export type ReviewColumn = { id: string; name: string; position: number };
export type ReviewCard = { dimension_id: string; subject: string; report_id: number; column_id: string; corrected: boolean; moved_at: number | null; moved_by: string | null; subject_name?: string; producer: string; producer_kind: string; created_at: number; archived?: boolean; archived_at?: number; archived_by?: string; archive_reason?: string };
export type ReviewPage = { columns: ReviewColumn[]; cards: ReviewCard[]; updated_at: number; archived_count?: number; names: ReportListNames; can: { move: boolean; edit_columns: boolean } };
export type ReviewEvent = { id: number; dimension_id: string; subject: string; from_column: string; to_column: string; report_id: number; actor: string; at: number; cause: string };
export type ReviewEvents = { events: ReviewEvent[]; names: ReportListNames };
export type ReviewMove = { dimension: string; subject: string; report_id: number; to_column: string; from_column: string };
export type ReviewColumnDraft = { id?: string; name: string };
const reviewBase = (ref: string | number) => '/api/bench-views/' + encodeURIComponent(String(ref)) + '/report-review';
export const getReportReview = (ref: string | number, archived?: ReportArchiveMode) =>
  benchViewsGet(reviewBase(ref) + (archived && archived !== 'active' ? `?archived=${encodeURIComponent(archived)}` : ''));
export const getReportReviewEvents = (ref: string | number) => benchViewsGet(reviewBase(ref) + '/events');
async function reviewWrite(ref: string | number, path: string, method: string, body: unknown): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(reviewBase(ref) + path, { method, credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const moveReportReview = (ref: string | number, body: ReviewMove) => reviewWrite(ref, '/moves', 'POST', body);
export const saveReportReviewColumns = (ref: string | number, body: { expected_updated_at: number; columns: ReviewColumnDraft[] }) => reviewWrite(ref, '/columns', 'PUT', body);

/** 台的 MCP 管理页（#904）：会话在这个台上的授予、申请、写法对不上的申请、留痕；can.decide 是能不能批（和批准接口同一个判法） */
export type BenchMcpTool = { tool: string; category: string };
export type BenchMcpGrantTool = BenchMcpTool & { granted_by: string; granted_at: number; request_id: number | null; inherited?: boolean };
export type BenchMcpEffectiveGrant = { session_id: number; session: string; tools: BenchMcpGrantTool[] };
export type BenchMcpRequest = { id: number; bench: string; tools: string[]; tool_kinds: BenchMcpTool[]; reason: string; status: 'pending' | 'approved' | 'rejected' | 'expired' | 'revoked'; note: string; created_at: number; decided_at: number | null; revoked_at?: number | null; revoked_by?: string; session_id: number; session: string; decided_by: string };
export type BenchMcpPage = {
  bench: { slug: string; title: string; workbench_id: number | null };
  grants: { session_id: number; session: string; revoked: boolean; tools: BenchMcpGrantTool[] }[];
  effective?: BenchMcpEffectiveGrant[];
  names?: { actors: Record<string, string | null> };
  requests: BenchMcpRequest[]; unmatched: (BenchMcpRequest & { why: string })[];
  log: { id: number; session_id: number; action: string; tools: string[]; actor: string; request_id: number | null; note: string; at: number }[];
  can: { decide: boolean };
};
export const getBenchMcp = (bench: string) => benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/mcp-grants`);
/** 批准或驳回台上的一条申请（驳回要写理由，服务端核）。成功后失效关注读取并通知列表/角标重读，不在客户端推定授予；断网当状态码 0。 */
export async function decideBenchMcp(bench: string, id: number, approve: boolean, note: string): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(bench)}/mcp-requests/${id}`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ approve, ...(note.trim() ? { note: note.trim() } : {}) }) });
    const body: unknown = await r.json().catch(() => null);
    if (r.status === 200) attentionChanged();
    return { status: r.status, body };
  } catch { return { status: 0, body: null }; }
}
/** #1015 数据集退役与恢复页：在用清单、已退役清单、按操作号查历史回执、预检、确认。预检和确认都是 POST，返回状态码和应答体；断网当状态码 0 */
export const getBenchDatasets = (bench: string) => benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/datasets`);
export const getRetiredDatasets = (bench: string) => benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/retired-datasets`);
export const getDatasetOperationReceipt = (bench: string, operationId: string, signal?: AbortSignal) =>
  benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/dataset-operations/${encodeURIComponent(operationId)}`, signal);
/** #1439 §2 删除预检：有数据的集要由属主在市场页确认。应答带一张绑行数的一次性确认票（5 分钟内有效）。 */
export async function datasetDropPrecheck(bench: string, name: string): Promise<{ status: number; body: unknown }> {
  const path = `/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/drop/precheck`;
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 找回删掉的数据集：带上清单上那份删前快照的号 */
export async function datasetUndrop(bench: string, name: string, snapshotId: number): Promise<{ status: number; body: unknown }> {
  const path = `/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/undrop`;
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshot_id: snapshotId }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** #1439 §2 删除数据集：空集不带票直接删；非空集带预检签发的票（只能用一次）。删前服务端自动留快照。 */
export async function datasetDrop(bench: string, name: string, ticket?: string): Promise<{ status: number; body: unknown }> {
  const q = ticket ? `?confirm_token=${encodeURIComponent(ticket)}` : '';
  const path = `/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}${q}`;
  try {
    const r = await fetch(path, { method: 'DELETE', credentials: 'same-origin', headers: { Accept: 'application/json' } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export async function datasetLifecyclePost(bench: string, name: string, action: 'retire' | 'restore', step: 'precheck' | 'confirm', body?: { ticket: string; confirm_name: string; reason: string; operation_id: string }): Promise<{ status: number; body: unknown }> {
  const path = `/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/${action}${step === 'precheck' ? '/precheck' : ''}`;
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** #1456 B：数据集快照清单与「退回到快照」入口。清单是读；退回复用现有 snapshot-restore 授权（write），服务端退回前自动留 before-restore 快照。 */
export const getDatasetSnapshots = (bench: string, name: string) =>
  benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/snapshots`);
export async function datasetRestoreSnapshot(bench: string, snapshotId: number, reason: string): Promise<{ status: number; body: unknown }> {
  const path = `/api/bench-views/${encodeURIComponent(bench)}/restore`;
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshot_id: snapshotId, note: reason }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** #1456 第三片：一个数据集最近的写入批次（新的在前），每行带服务端判好的「这个人现在能不能撤」（can_undo / undo_blocked）。读是 dataset-list 的门 */
export const getDatasetWrites = (bench: string, name: string) =>
  benchViewsGet(`/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/writes`);
/** #1456 第二片的撤销接口：POST …/writes/:writeId/undo，理由必填（记入台账）。只能撤自己的批次，撤他人的要台管理员判权；返回状态码和应答体，断网当状态码 0 */
export async function undoDatasetWrite(bench: string, name: string, writeId: number, note: string): Promise<{ status: number; body: unknown }> {
  const path = `/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/writes/${writeId}/undo`;
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ note }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** #1287 只改数据集说明；base 是页面看到的定义版本，对不上服务端回 409。断网当状态码 0 */
export async function putDatasetDescription(bench: string, name: string, body: { description: string; base: number }): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(bench)}/datasets/${encodeURIComponent(name)}/description`, { method: 'PUT', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
export const getBenchEntry = (ref: string | number, includeDatasetLifecycle = false) => benchViewsGet(`/api/bench-views/${encodeURIComponent(String(ref))}/entry${includeDatasetLifecycle ? '?include=dataset_lifecycle' : ''}`) as Promise<{ status: number; body: BenchEntry | { error?: string } | null }>;
/** 视图台页面上交表单：路径写卡片 id。返回状态码和应答体（出错时带 error、message），让表单说原因；断网当状态码 0 */
export async function submitBenchForm(ref: string | number, req: { view: string; block: number; version: number; values: Record<string, unknown> }): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/bench-views/${encodeURIComponent(String(ref))}/form`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(req) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 经验库（#717）：列表 GET /api/knowledge（只含这个人看得到的）、一条的详情 GET /api/knowledge/:key。带登录的 cookie，不带管理口令（口令读不了业务内容）。
 *  返回状态码和应答体，让页面给说法；断网当状态码 0 */
export function getKnowledge(options: { kind?: string; cursor?: string; limit?: number } = {}) {
  const q = new URLSearchParams();
  if (options.kind) q.set('kind', options.kind);
  if (options.cursor) q.set('cursor', options.cursor);
  if (options.limit) q.set('limit', String(options.limit));
  return benchViewsGet('/api/knowledge' + (q.size ? '?' + q : ''));
}
export const getKnowledgeItem = (key: string) => benchViewsGet(`/api/knowledge/${encodeURIComponent(key)}`);
/** 经验库「我的选择」：列出本人自己的选择留底（按名字找、按会话筛、按来源/提问方/类别查），只带同源 cookie */
export function getOwnerChoices(options: { q?: string; session?: string; source?: string; asker?: string; category?: string; cursor?: string; limit?: number } = {}) {
  const q = new URLSearchParams();
  if (options.q) q.set('q', options.q);
  if (options.session) q.set('session', options.session);
  if (options.source) q.set('source', options.source);
  if (options.asker) q.set('asker', options.asker);
  if (options.category) q.set('category', options.category);
  if (options.cursor) q.set('cursor', options.cursor);
  if (options.limit) q.set('limit', String(options.limit));
  return benchViewsGet('/api/knowledge/choices' + (q.size ? '?' + q : ''));
}
export const getOwnerChoice = (id: string) => benchViewsGet(`/api/knowledge/choices/${encodeURIComponent(id)}`);
/** 经验库「我的经验」：从他的选择里总结出来的，只给市场属主本人。看全部；删掉一条，或者放回来 */
export const getOwnerLessons = () => benchViewsGet('/api/knowledge/lessons');
export async function setLessonRemoved(id: string, removed: boolean): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`/api/knowledge/lessons/${encodeURIComponent(id)}`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ removed }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 「项目 → 部门」对照（#729）：读、改一行（department 给 null 是清掉）。返回状态码和应答体，让页面给说法；断网当状态码 0 */
export const getProjectDepts = () => benchViewsGet('/api/knowledge/project-depts');
export async function putProjectDept(project: string, department: string | null): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch('/api/knowledge/project-depts', { method: 'PUT', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ project, department }) });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}
/** 这个人能不能新建驾驶舱（/api/auth/me 的 can.create_cockpit，服务端和建驾驶舱的路由同一处判断）。
 *  输了管理口令就带着口令另问一次（口令持有人也能建）；没输就用外壳刚问过的那一次，不多发请求。拿不到当不能 */
export async function canCreateCockpit(): Promise<boolean> {
  const token = getAdminToken();
  if (!token) return (await getAuthMe())?.can?.create_cockpit === true;
  try {
    const r = await fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin', headers: { 'X-Admin-Token': token } });
    const b = r.ok ? await r.json() as { can?: { create_cockpit?: unknown } } : null;
    return b?.can?.create_cockpit === true;
  } catch { return false; }
}
