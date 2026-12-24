/**
 * 「谁能做什么」页（照产品化原型 3fbfd0b 的 #/access）的判断逻辑：授予的状态、范围、期限怎么说，待核准的卡片，
 * 按人排的权限表，角色矩阵的格子怎么说，读不到时怎么说。纯函数，不碰 React；页面在 pages/access/Access.tsx。
 *
 * 只能 import type：scripts/access-ui-unit.mjs 用 Node 直接加载这个文件。「谁」的通用说法（去前缀、系统来源说人话）
 * 在 people.ts，页面里接上；这里只把授予留痕特有的两种写法（本机命令行 cli、Odoo 下线前的管理员登录 odoo:<登录名>，历史记录照认）先换掉。
 */

export type GrantStatus = 'draft' | 'pending' | 'active' | 'revoked' | 'expired';
/** 范围起不起作用（服务端判定为准）：all 范围是全部；area 在这个领域里；none 统一判定还不认（台、流程、工具、对象、只限自己）。
 *  部门已清退：清退前留下的 dept: 授予服务端也回 none；旧应答里带 dept 的按认不出处理（同样算 none） */
export type ScopeEffect = 'all' | 'area' | 'bench' | 'none';
export interface Grant {
  id: number; principal_id: string; role: string; scope: string; expires_at: number | null; reason: string; status: GrantStatus;
  created_by: string; approved_by: string | null; created_at: number; updated_at: number; source?: 'manual' | 'migration';
  /** 持久操作主体用于来源名；旧 by 字段仅说明操作渠道。旧应答可能缺失。 */
  created_by_principal?: string | null; approved_by_principal?: string | null;
  /** 当前看的人能不能放行这一条（服务端算好的，身份线 #618）；不能时的代码和短说法 */
  can_approve?: boolean; approve_denied?: string | null; approve_denied_text?: string | null;
  /** 范围的显示名（身份线在授予的应答里带上；没带时页面不露部门标识）；领域范围给领域名 */
  scope_name?: string | null;
  /** 范围在判定里起不起作用（服务端 grant-scope-view.ts 给；没带的旧应答按「* 才算」） */
  scope_effect?: ScopeEffect;
}
export type PrincipalKind = 'person' | 'seat' | 'app' | 'system' | 'node';
export interface Principal { id: string; kind: PrincipalKind; display_name: string; owner: string; status: 'active' | 'disabled' | string; identities?: { provider: string; external_id: string }[] }
export interface RoleInfo { id: string; name: string; platform?: boolean; custom?: boolean; approval?: string; approval_text?: string }
export type Cell = 'all' | 'scoped' | 'some' | 'self' | 'none' | 'na';
export interface MatrixRole { id: string; name: string; preset: boolean; custom: boolean; cells: Record<string, Record<string, Cell>>; summary: { see: string; do: string; decide: string; cannot: string } }
export interface Matrix { blocks: { key: string; name: string }[]; kinds: { key: string; name: string }[]; roles: MatrixRole[] }
export interface SourceResult { status: number; body: unknown }
export type Tone = 'success' | 'warning' | 'danger' | 'default';

export const ACCESS_TABS = [{ key: 'people', name: '人和权限' }, { key: 'accounts', name: '账号' }, { key: 'roles', name: '角色预设' }] as const;
export type AccessTab = (typeof ACCESS_TABS)[number]['key'];
export function tabFromQuery(raw: string | null): AccessTab {
  return raw === 'roles' ? 'roles' : raw === 'accounts' ? 'accounts' : 'people';
}

const STATUS: Record<string, { text: string; tone: Tone; order: number }> = {
  pending: { text: '待核准', tone: 'warning', order: 0 },
  active: { text: '生效中', tone: 'success', order: 1 },
  draft: { text: '草稿', tone: 'default', order: 2 },
  expired: { text: '已过期', tone: 'default', order: 3 },
  revoked: { text: '已收回', tone: 'default', order: 4 },
};
export function statusLabel(status: unknown): { text: string; tone: Tone } {
  const s = Object.hasOwn(STATUS, String(status)) ? STATUS[String(status)] : null;
  return s ? { text: s.text, tone: s.tone } : { text: String(status ?? ''), tone: 'default' };
}

/** 各大块的名字：矩阵给了就用矩阵的；读不到矩阵（不是管理员）时用这一份，和 server/src/roles.ts 的 BLOCKS 一致（role-presets-test 核对） */
const BLOCK_NAMES: Record<string, string> = { overview: '全景', work: '事项与对话', session: '各节点的会话', attention: '关注', 'bench-data': '工作台数据', knowledge: '经验库', area: '领域', team: '团队与 AI 员工', access: '权限与角色', system: '系统与节点' };
const SCOPE_KIND: Record<string, string> = { domain: '这一块', bench: '工作台', sop: '流程', tool: '工具', object: '对象' };
/** 范围：* 是全部，self 是只限自己，domain:<块> 用各大块的名字（矩阵给的），其余是「工作台 x」「流程 x」这样。
 *  name：服务端在授予上带的范围显示名（scope_name，身份线加）；有就用它。部门（dept:<标识>）不露标识：没有名字时写「一个部门」；
 *  领域（area:<标识>）写「「名字」这个领域」，没有名字（领域不在了）时写「一个领域」 */
export function scopeLabel(scope: unknown, blocks?: Map<string, string>, name?: unknown): string {
  const s = String(scope ?? '').trim();
  if (s === '*' || s === '') return '全部';
  if (s === 'self') return '只限自己';
  const k = s.indexOf(':');
  const kind = k > 0 ? s.slice(0, k) : '';
  const given = typeof name === 'string' ? name.trim() : '';
  if (kind === 'dept') return given ? `「${given}」这个部门` : '一个部门';
  if (kind === 'area') return given ? `「${given}」这个领域` : '一个领域';
  if (given) return kind === 'domain' ? `「${given}」这一块` : Object.hasOwn(SCOPE_KIND, kind) ? `${SCOPE_KIND[kind]}「${given}」` : given;
  if (k > 0 && s.slice(0, k) === 'domain') {
    const key = s.slice(k + 1), name = blocks?.get(key) ?? (Object.hasOwn(BLOCK_NAMES, key) ? BLOCK_NAMES[key] : '');
    if (name) return `「${name}」这一块`;
  }
  if (k > 0 && Object.hasOwn(SCOPE_KIND, s.slice(0, k))) return `${SCOPE_KIND[s.slice(0, k)]} ${s.slice(k + 1)}`;
  return s;
}
/** 统一判定还不认的范围（台、流程、工具、对象、只限自己，遗留差异 L13）要带的说明 */
export const SCOPE_PENDING = '尚未生效：按台、流程、工具、对象给的范围，统一判定还不认';
/** 角色矩阵里「范围内」的格子：起不起作用看给权限时选的范围（一条条授予上标），格子上不再一律标「尚未生效」 */
export const SCOPED_CELL = '由给权限时选的范围决定：领域范围在这个领域里起作用，按台、流程、工具、对象给的范围统一判定还不认；部门已清退，部门范围不再起作用';
/** 这个范围起不起作用：照服务端给的 scope_effect；没带的旧应答按「* 才算」（不会因为缺字段放宽） */
export function scopeEffectOf(g: { scope?: unknown; scope_effect?: unknown }): ScopeEffect {
  const e = g.scope_effect;
  if (e === 'all' || e === 'area' || e === 'bench' || e === 'none') return e;
  return String(g.scope ?? '').trim() === '*' ? 'all' : 'none';
}
/** 生效中的授予，范围统一判定还不认：标「尚未生效」。一条授予只显示一个状态——标了「尚未生效」就不再说「生效中」 */
export function scopeNotYetEffective(g: { scope?: unknown; status?: unknown; scope_effect?: unknown }): boolean {
  return g.status === 'active' && scopeEffectOf(g) === 'none';
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** 期限：没有就是长期；过了的写「已到期」 */
export function termLabel(expiresAt: unknown, now: number): string {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return '长期';
  return expiresAt <= now ? `已到期（${ymd(expiresAt)}）` : `到 ${ymd(expiresAt)}`;
}

const KIND: Record<string, string> = { person: '人', seat: 'AI 员工', app: '工作台', system: '系统', node: '外部节点' };
export function kindLabel(kind: unknown): string {
  return Object.hasOwn(KIND, String(kind)) ? KIND[String(kind)] : '';
}

/** 主体的名字：有显示名用显示名，没有就用标识去掉前缀（user:alpha → alpha） */
export function principalName(id: string, byId: Map<string, Principal>): string {
  const p = byId.get(id);
  const name = p?.display_name?.trim();
  return name || String(id ?? '').replace(/^[a-z]+:/, '');
}
export function indexPrincipals(body: unknown): Map<string, Principal> {
  const list = body && typeof body === 'object' && Array.isArray((body as { principals?: unknown }).principals) ? (body as { principals: Principal[] }).principals : [];
  return new Map(list.filter((p) => p && typeof p.id === 'string').map((p) => [p.id, p]));
}

/** 要指到某个人的地方，从名单里点（属主 2026-12-24 的 OA 规范：打字换成选择）：在用的人，按名字排；重名的后面带上标识。名单没读到就是空的 */
export function personOptions(body: unknown): { value: string; label: string }[] {
  const byId = indexPrincipals(body);
  const list = [...byId.values()].filter((p) => p.kind === 'person' && p.status === 'active').map((p) => ({ value: p.id, label: principalName(p.id, byId) }));
  return list.map((o) => (list.filter((x) => x.label === o.label).length > 1 ? { ...o, label: `${o.label}（${o.value.replace(/^[a-z]+:/, '')}）` } : o)).sort((x, y) => x.label.localeCompare(y.label, 'zh'));
}

/** 新建一个人时替他起好标识：来源:账号 里的账号名正好能当标识就用它（小写），不然空着让人写 */
export function newPersonId(account: string): string {
  const name = account.slice(account.indexOf(':') + 1).toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,47}$/.test(name) ? name : '';
}

/** 授予留痕特有的两种写法先换成人话，其余交给 people.ts 的 actorLabel：本机命令行 cli；Odoo 下线前的管理员登录 odoo:<登录名>（历史记录），
 *  能从主体的登录身份对到人就用那个人的名字，对不到就用登录名 */
export function grantActorRaw(raw: unknown, byId?: Map<string, Principal>): string {
  const s = String(raw ?? '').trim();
  if (s === 'cli') return '本机命令行';
  if (s.startsWith('odoo:')) {
    const login = s.slice(5);
    for (const p of byId?.values() ?? []) if (p.identities?.some((i) => i.external_id === login) && p.display_name?.trim()) return p.display_name.trim();
    return login;
  }
  return s;
}

export function grantsOf(body: unknown): Grant[] {
  return body && typeof body === 'object' && Array.isArray((body as { grants?: unknown }).grants)
    ? (body as { grants: Grant[] }).grants.filter((g) => g && Number.isInteger(g.id) && typeof g.principal_id === 'string')
      .map(g => ({ ...g, created_by_principal: originPrincipal(g.created_by_principal), approved_by_principal: originPrincipal(g.approved_by_principal) }))
    : [];
}
export function rolesOf(body: unknown): Map<string, RoleInfo> {
  const list = body && typeof body === 'object' && Array.isArray((body as { roles?: unknown }).roles) ? (body as { roles: RoleInfo[] }).roles : [];
  return new Map(list.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
}
/** 角色的名字：取 /api/roles 的；读不到（没有管理权的人不去问）时内置预设用固定的名字（和 server/src/roles.ts 的 PLATFORM_ROLES 一致），
 *  别的写「自定义角色」，不露角色标识 */
// dept-lead 预设随部门清退删了（属主 2026-12-21）：角色清单里不再有它，留这一个名字只为库里的旧授予显示出来历，不显示成「自定义角色」
export const PRESET_ROLE_NAMES: Record<string, string> = { owner: '属主', admin: '系统管理员', management: '管理层', 'dept-lead': '部门负责人（已清退）', member: '普通员工', guest: '访客', 'ai-staff': 'AI 员工' };
export function roleName(id: string, roles: Map<string, RoleInfo>): string {
  return roles.get(id)?.name || (Object.hasOwn(PRESET_ROLE_NAMES, id) ? PRESET_ROLE_NAMES[id] : '自定义角色');
}
/** 这个角色的授予要谁放行：服务端（GET /api/roles 的 approval_text）给的说法原样用，页面不自己判谁放行得了；
 *  没有这个字段（服务端还没加）就返回 null，页面照旧不显示 */
export function approvalText(id: string, roles: Map<string, RoleInfo>): string | null {
  const t = roles.get(id)?.approval_text;
  return typeof t === 'string' && t.trim() ? t.trim() : null;
}

/** 「核准」按钮：照服务端给的 can_approve 置灰，旁边写不能的说法。页面不自己判谁放行得了。
 *  服务端还没给这个字段（不是布尔）就照旧可点，点了被拒再显示应答里的说法 */
export function approveState(g: Pick<Grant, 'can_approve' | 'approve_denied_text'>): { enabled: boolean; note: string | null } {
  if (g.can_approve !== false) return { enabled: true, note: null };
  const t = typeof g.approve_denied_text === 'string' ? g.approve_denied_text.trim() : '';
  return { enabled: false, note: t || '你现在放行不了这一项' };
}

/** 待你核准的：先提交的在前 */
export function pendingGrants(grants: Grant[]): Grant[] {
  return grants.filter((g) => g.status === 'pending').sort((a, b) => a.updated_at - b.updated_at || a.id - b.id);
}
/** 表里的行：按人排（名字），同一个人的按状态（待核准、生效中、草稿、过期、收回）再按新旧 */
export function grantRows(grants: Grant[], byId: Map<string, Principal>): Grant[] {
  const order = (s: string) => (Object.hasOwn(STATUS, s) ? STATUS[s].order : 9);
  return [...grants].sort((a, b) => principalName(a.principal_id, byId).localeCompare(principalName(b.principal_id, byId), 'zh-CN')
    || order(a.status) - order(b.status) || b.id - a.id);
}
/** 人员概览只压缩显示，不参与判权。仅认当前仍有效的「属主 · 全部」覆盖；不猜其他包含关系，也不隐藏期限更长的授予。
 *  （原来还认「领域负责人接替旧部门负责人」：部门清退时没结束的 dept: 授予都撤了、dept-lead 预设也删了，这一种没有了。） */
export interface AccessGroup {
  principal_id: string; kind: PrincipalKind | 'unknown'; grants: Grant[]; effective: Grant[]; covered: Map<number, number>;
}
export function grantCurrentlyActive(g: Grant, now: number): boolean {
  return g.status === 'active' && (g.expires_at === null || Number.isFinite(g.expires_at) && g.expires_at > now);
}
/** 迁移补的授予（首次见到的人默认成员）：新记录带 source，旧记录只能从操作人 system:migration 认 */
export function isMigrationGrant(g: Pick<Grant, 'source' | 'created_by'>): boolean {
  return g.source === 'migration' || g.created_by === 'system:migration';
}
/** 待收口：还开着、但已不作数的旧授予，只作展示，不自动收回、不改判权：迁移补的、已被「属主 · 全部」覆盖的（migration）。 */
export function closurePendingOf(group: Pick<AccessGroup, 'grants' | 'covered'>): Map<number, 'migration'> {
  const out = new Map<number, 'migration'>();
  for (const g of group.grants) if (group.covered.has(g.id) && isMigrationGrant(g)) out.set(g.id, 'migration');
  return out;
}
/** 迁移补的、已被「属主 · 全部」覆盖的授予：一键收口时预设的理由，带覆盖它的属主授予编号（#1093） */
export function migrationCloseReason(ownerGrantId: number): string {
  return `迁移补的授予已由属主 · 全部（#${ownerGrantId}）覆盖，收口`;
}
export function groupAccessGrants(grants: Grant[], people: Map<string, Principal>, now: number): AccessGroup[] {
  const grouped = new Map<string, Grant[]>();
  for (const g of grantRows(grants, people)) {
    const list = grouped.get(g.principal_id);
    if (list) list.push(g); else grouped.set(g.principal_id, [g]);
  }
  return [...grouped].map(([principal_id, rows]) => {
    const p = people.get(principal_id);
    const active = p?.status === 'disabled' ? [] : rows.filter(g => grantCurrentlyActive(g, now));
    const owners = active.filter(g => g.role === 'owner' && g.scope === '*' && scopeEffectOf(g) === 'all')
      .sort((a, b) => (b.expires_at ?? Infinity) - (a.expires_at ?? Infinity) || a.id - b.id);
    const covered = new Map<number, number>();
    for (const g of active) {
      // dept-lead 预设已清退，库里留着的旧授予照样算被属主 · 全部覆盖（收起，不另占一条）
      if (!['owner', 'member', 'guest', 'admin', 'management', 'dept-lead', 'dept-member', 'area-member', 'area-lead', 'area-spec', 'area-report'].includes(g.role) || scopeEffectOf(g) === 'none') continue;
      const owner = owners.find(o => o.id !== g.id && (o.expires_at === null || g.expires_at !== null && o.expires_at >= g.expires_at)
        && (g.role !== 'owner' || owners.indexOf(o) < owners.indexOf(g)));
      if (owner) covered.set(g.id, owner.id);
    }
    return { principal_id, kind: p?.kind ?? 'unknown', grants: rows,
      effective: active.filter(g => !covered.has(g.id)).sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || a.id - b.id),
      covered };
  });
}

// ---------- 非人主体清单（#1093：AI 员工 MCP 会话 + 外部节点，只读聚合） ----------

export interface NonHumanBenchGrantView { bench: string; bench_title: string; tools: string[] }
export interface NonHumanAiStaffView {
  id: string; session_id: number; name: string; kind: 'seat' | 'system'; responsibility_kind: string; status: 'active' | 'revoked';
  responsible_principal: string | null; responsible_name: string | null; responsible_active: boolean | null; unassigned: boolean;
  market_tools: string[]; bench_grants: NonHumanBenchGrantView[]; pending_requests: number; last_used_at: string;
}
export interface NonHumanNodeView {
  id: string; name: string; peer_zone: string; host: string; seat_count: number; needs_review: boolean; reported_at: string;
  responsible_principal: string | null; responsible_name: string | null; unassigned: boolean;
}
export interface NonHumanAccessView {
  ai_staff: NonHumanAiStaffView[];
  external_nodes: NonHumanNodeView[];
  counts: { ai_staff: number; active_ai_staff: number; external_nodes: number; other_principals: number; unassigned: number };
}

export function nonHumanAccessOf(body: unknown): NonHumanAccessView | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.ai_staff) || !Array.isArray(b.external_nodes)) return null;
  const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);
  const ai_staff: NonHumanAiStaffView[] = [];
  for (const raw of b.ai_staff) {
    if (!raw || typeof raw !== 'object') continue;
    const x = raw as Record<string, unknown>;
    if (typeof x.id !== 'string' || !x.id) continue;
    const bench_grants: NonHumanBenchGrantView[] = Array.isArray(x.bench_grants)
      ? x.bench_grants.filter((bg): bg is Record<string, unknown> => !!bg && typeof bg === 'object' && typeof (bg as { bench?: unknown }).bench === 'string')
        .map(bg => ({ bench: String(bg.bench), bench_title: typeof bg.bench_title === 'string' && bg.bench_title.trim() ? bg.bench_title : String(bg.bench), tools: strArr(bg.tools) }))
      : [];
    ai_staff.push({
      id: x.id, session_id: Number(x.session_id) || 0, name: typeof x.name === 'string' && x.name.trim() ? x.name : x.id,
      kind: x.kind === 'system' ? 'system' : 'seat', responsibility_kind: typeof x.responsibility_kind === 'string' ? x.responsibility_kind : 'legacy',
      status: x.status === 'revoked' ? 'revoked' : 'active',
      responsible_principal: typeof x.responsible_principal === 'string' && x.responsible_principal ? x.responsible_principal : null,
      responsible_name: typeof x.responsible_name === 'string' && x.responsible_name ? x.responsible_name : null,
      responsible_active: typeof x.responsible_active === 'boolean' ? x.responsible_active : null,
      unassigned: x.unassigned === true, market_tools: strArr(x.market_tools), bench_grants,
      pending_requests: Number(x.pending_requests) || 0, last_used_at: typeof x.last_used_at === 'string' ? x.last_used_at : '',
    });
  }
  const external_nodes: NonHumanNodeView[] = [];
  for (const raw of b.external_nodes) {
    if (!raw || typeof raw !== 'object') continue;
    const x = raw as Record<string, unknown>;
    if (typeof x.id !== 'string' || !x.id) continue;
    external_nodes.push({
      id: x.id, name: typeof x.name === 'string' && x.name.trim() ? x.name : x.id,
      peer_zone: typeof x.peer_zone === 'string' ? x.peer_zone : '', host: typeof x.host === 'string' ? x.host : '',
      seat_count: Number(x.seat_count) || 0, needs_review: x.needs_review === true,
      reported_at: typeof x.reported_at === 'string' ? x.reported_at : '',
      responsible_principal: typeof x.responsible_principal === 'string' && x.responsible_principal ? x.responsible_principal : null,
      responsible_name: typeof x.responsible_name === 'string' && x.responsible_name ? x.responsible_name : null,
      unassigned: x.unassigned === true,
    });
  }
  const rawCounts = b.counts && typeof b.counts === 'object' ? b.counts as Record<string, unknown> : {};
  const active_ai_staff = typeof rawCounts.active_ai_staff === 'number' ? rawCounts.active_ai_staff : ai_staff.filter(s => s.status === 'active').length;
  return {
    ai_staff,
    external_nodes,
    counts: {
      ai_staff: typeof rawCounts.ai_staff === 'number' ? rawCounts.ai_staff : ai_staff.length,
      active_ai_staff,
      external_nodes: typeof rawCounts.external_nodes === 'number' ? rawCounts.external_nodes : external_nodes.length,
      other_principals: typeof rawCounts.other_principals === 'number' ? rawCounts.other_principals : 0,
      unassigned: typeof rawCounts.unassigned === 'number' ? rawCounts.unassigned : (ai_staff.filter(s => s.unassigned).length + external_nodes.filter(n => n.unassigned).length),
    },
  };
}

/** 来源字段只用于显示，不参与判权。空值和旧应答均不能据当前登录关联推定历史操作人。 */
function originPrincipal(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}
export function grantOrigin(raw: unknown, people: Map<string, Principal>, canonical?: unknown): { name: string; channel: string } {
  const value = originPrincipal(raw) ?? '';
  const principal = originPrincipal(canonical);
  const channel = value === 'cli' ? '本机命令行' : value === 'admin-token' ? '管理口令' : value === 'system:migration' ? '迁移'
    : value.startsWith('odoo:') ? '历史登录' : /^(user|human|mcp|seat):/.test(value) ? '账号' : '';
  if (principal) return { name: principalName(principal, people), channel };
  if (value === 'cli') return { name: '本机命令行', channel: '' };
  if (value === 'admin-token') return { name: '管理员', channel: '管理口令' };
  if (value === 'system:migration') return { name: '系统', channel: '迁移' };
  return { name: value ? '未记录操作人' : '—', channel };
}
/** 核准来源存在时使用整对核准字段；否则整对退回创建来源，不把创建人配到核准渠道。 */
export function grantGiverOrigin(g: Grant, people: Map<string, Principal>): { name: string; channel: string } {
  return originPrincipal(g.approved_by_principal) || originPrincipal(g.approved_by)
    ? grantOrigin(g.approved_by, people, g.approved_by_principal)
    : grantOrigin(g.created_by, people, g.created_by_principal);
}

/** 没有挂在任何人名下：和「AI 员工」栏的「未挂人」同一个说法，不写成「本人」 */
export const UNOWNED = '未挂人';
/** 负责人：人自己就是「本人」；不是人的主体写它挂在谁名下，没挂人（含名册里查不到的主体）写「未挂人」 */
export function responsibleOf(id: string, byId: Map<string, Principal>): string {
  const p = byId.get(id);
  if (p?.kind === 'person') return '本人';
  if (!p?.owner) return UNOWNED;
  return principalName(p.owner, byId);
}

/** 每个角色有几条生效中的授予在用 */
export function roleUsage(grants: Grant[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const g of grants) if (g.status === 'active') out.set(g.role, (out.get(g.role) ?? 0) + 1);
  return out;
}

const CELL: Record<Cell, { text: string; tone: Tone }> = {
  all: { text: '全部', tone: 'success' },
  scoped: { text: '范围内', tone: 'warning' },
  some: { text: '部分', tone: 'warning' },
  self: { text: '只限自己', tone: 'default' },
  none: { text: '不能', tone: 'default' },
  na: { text: '—', tone: 'default' },
};
export function cellLabel(cell: unknown): { text: string; tone: Tone } {
  return Object.hasOwn(CELL, String(cell)) ? CELL[String(cell) as Cell] : { text: '—', tone: 'default' };
}
export const CELL_LEGEND: Cell[] = ['all', 'scoped', 'some', 'self', 'none', 'na'];
export function matrixOf(body: unknown): Matrix | null {
  const m = body as Matrix | null;
  return m && Array.isArray(m.blocks) && Array.isArray(m.kinds) && Array.isArray(m.roles) ? m : null;
}

/** 别人的权限谁能看：授予、主体、角色、矩阵几个接口今天只认管理员（口令或管理员登录）；管理层的授予要到判定切换之后才生效，到时再改这句 */
export const OTHERS_ONLY_ADMINS = '别人的权限现在只有管理员能看。';

/** 「你的权限」：/api/auth/me 带本人生效中的角色（{ id, name, scope, preset, expires_at, ... }）。
 *  认出了人（有 principal）才返回列表，可以是空的；没登录、只有口令、读不到都返回 null */
export interface MyRole { id: string; name: string; scope: string; expires_at: number | null; /** 范围的显示名（服务端带了才有） */ scope_name?: string; /** 范围起不起作用（服务端带了才有） */ scope_effect?: ScopeEffect }
export function myRolesOf(me: unknown): MyRole[] | null {
  if (!me || typeof me !== 'object') return null;
  const m = me as { authenticated?: unknown; principal?: unknown; roles?: unknown };
  if (m.authenticated !== true || typeof m.principal !== 'string' || !m.principal || !Array.isArray(m.roles)) return null;
  return (m.roles as MyRole[]).filter((r) => r && typeof r.id === 'string')
    .map((r) => ({ id: r.id, name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : r.id, scope: String(r.scope ?? '*'), expires_at: typeof r.expires_at === 'number' ? r.expires_at : null,
      ...(typeof r.scope_name === 'string' && r.scope_name.trim() ? { scope_name: r.scope_name.trim() } : {}),
      ...(r.scope_effect === 'all' || r.scope_effect === 'area' || r.scope_effect === 'bench' || r.scope_effect === 'none' ? { scope_effect: r.scope_effect } : {}) }));
}

/** 主体、角色、矩阵三个读接口只给能管的人（服务端那边是「管理」类动作）。认出了人、又明知他没有管理权的，页面就不去问，
 *  免得每次打开都白挨 403。授予不在这里判：L19（#659）起登录的人读得到自己能放行的那些，页面照常问。能管的：页面以管理员身份工作（持口令或站内管理员），或本人角色里有带「管理」类的内置预设
 *  （属主、系统管理员，见 server/src/roles.ts 的 PLATFORM_ROLES），或有自定义角色（能不能管页面不知道，照旧去问、由服务端判）。
 *  没认出人（没登录、本机命令行、/api/auth/me 读不到）也照旧去问：页面不知道，交给服务端。 */
export const ADMIN_PRESETS: readonly string[] = ['owner', 'admin'];
export function mayReadAccessAdmin(me: unknown, adminMode: boolean): boolean {
  if (adminMode) return true;
  if (!me || typeof me !== 'object') return true;
  const m = me as { authenticated?: unknown; principal?: unknown; roles?: unknown };
  if (m.authenticated !== true || typeof m.principal !== 'string' || !m.principal || !Array.isArray(m.roles)) return true;
  return (m.roles as { id?: unknown; preset?: unknown }[]).some((r) => !!r && (r.preset !== true || ADMIN_PRESETS.includes(String(r.id))));
}

/** 问过才知道的那一种：持自定义角色的人照旧去问，主体清单（只给管理员）回 403、授予里也只有轮到他放行的（没有就是空），就是没有管理权，
 *  和一开始就明知没有的一样只看自己的。不这样分，空列表会被当成「还没有给出去的权限」，这个人反而看不到自己有什么权限。没认出人的不算 */
export function refusedAccessAdmin(me: unknown, principals: SourceResult, grants: SourceResult): boolean {
  if (principals.status !== 403 || myRolesOf(me) === null) return false;
  return grants.status >= 200 && grants.status < 300 && grantsOf(grants.body).every((g) => g.can_approve === true);
}

/** 设置页给这个人看哪几张卡。明知不是管理员的，只留和他有关的（代办委托、关于）：健康巡检、备份和口令他改不了，个人令牌只有属主能签发。
 *  没认出人（没登录、本机命令行、/api/auth/me 读不到）照旧全给，由服务端判：第一次启动要在这里设口令 */
export function settingsCards(me: unknown, adminMode: boolean): { tokens: boolean; admin: boolean } {
  if (myRolesOf(me) === null) return { tokens: true, admin: true };
  const held = (me as { roles: { id?: unknown; preset?: unknown }[] }).roles.filter((r) => r?.preset === true).map((r) => String(r.id));
  return { tokens: held.includes('owner'), admin: adminMode || held.some((id) => ADMIN_PRESETS.includes(id)) };
}

/** 角色的「能做」一格：服务端的 summary.do 是「能做：…；能管：…」，能管交给矩阵的「管理」一列去说，这一格只留能做 */
export function summaryDo(s: unknown): string {
  return String(s ?? '').replace(/^能做：/, '').replace(/；能管：.*$/, '').trim();
}

/** 读不到时怎么说（what 是这一块叫什么）；读到了返回 null */
export function sourceProblem(what: string, r: SourceResult | null): { type: 'warning' | 'info'; text: string } | null {
  if (!r) return null;
  if (r.status === 401) return { type: 'warning', text: `请先登录，登录后才能看到${what}。` };
  if (r.status === 403) return { type: 'warning', text: `你的账号现在不能查看${what}：${OTHERS_ONLY_ADMINS}` };
  if (r.status === 404) return { type: 'info', text: `${what}的服务还没上线。` };
  if (r.status === 0 || r.status >= 400) return { type: 'warning', text: `读不到${what}，稍后再试。` };
  return null;
}
/** 核准、不给被拒时怎么说：服务端给了说法就用它 */
export function actionProblem(r: SourceResult): string | null {
  if (r.status >= 200 && r.status < 300) return null;
  const msg = r.body && typeof r.body === 'object' ? (r.body as { message?: unknown }).message : undefined;
  if (typeof msg === 'string' && msg.trim()) return msg.trim();
  if (r.status === 401) return '请先登录。';
  if (r.status === 403) return '你的账号现在不能做这一步。';
  return '没办成，稍后再试。';
}
/** 不给要写理由：去掉首尾空白，1～500 字 */
export function declineReasonOk(reason: string): boolean {
  const s = reason.trim();
  return s.length >= 1 && s.length <= 500;
}

// ---------- 「账号」页签：站内账号（docs/local-accounts.md P4；接口 /api/local-accounts） ----------

/** 一个站内账号（列表接口的一行）。pending：自己注册、还没核准（没有对应主体） */
export type LocalAccount = {
  username: string; display_name: string; must_change: boolean; locked: boolean; created_by: string;
  created_at: number | null; last_login_at: number | null; principal: string | null; principal_status: string | null; pending: boolean;
};
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** 列表应答里取账号：形状不对的跳过；待核准的在前，其余按用户名 */
export function accountsOf(body: unknown): LocalAccount[] {
  const list = body && typeof body === 'object' ? (body as { accounts?: unknown }).accounts : null;
  if (!Array.isArray(list)) return [];
  const out: LocalAccount[] = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const a = x as Record<string, unknown>;
    if (typeof a.username !== 'string' || !a.username) continue;
    out.push({
      username: a.username, display_name: typeof a.display_name === 'string' ? a.display_name : '', must_change: a.must_change === true, locked: a.locked === true,
      created_by: typeof a.created_by === 'string' ? a.created_by : '', created_at: num(a.created_at), last_login_at: num(a.last_login_at),
      principal: typeof a.principal === 'string' && a.principal ? a.principal : null, principal_status: typeof a.principal_status === 'string' ? a.principal_status : null,
      pending: a.pending === true || !(typeof a.principal === 'string' && a.principal),
    });
  }
  return out.sort((p, q) => (p.pending === q.pending ? p.username.localeCompare(q.username) : p.pending ? -1 : 1));
}
/** 账号的状态标签（可能有几个）：待核准；已停用；已锁定；要改密码；都没有就是正常 */
export function accountTags(a: LocalAccount): { text: string; tone: Tone }[] {
  if (a.pending) return [{ text: '待核准', tone: 'warning' }];
  const out: { text: string; tone: Tone }[] = [];
  if (a.principal_status === 'disabled') out.push({ text: '已停用', tone: 'danger' });
  if (a.locked) out.push({ text: '已锁定', tone: 'warning' });
  if (a.must_change) out.push({ text: '要改密码', tone: 'default' });
  return out.length ? out : [{ text: '正常', tone: 'success' }];
}
/** 谁建的：和授予表「谁给的」同一种写法——名字在前，渠道作小字（管理口令、历史登录、账号）。
 *  不按用户名字符串对人（同 grantOrigin：不据当前登录关联推定历史操作人）：
 *  · 站内账号（user:<主体>）只在清单里有主体正好是它的账号时写那个账号的显示名，否则写登录名；
 *  · Odoo 下线前的登录（odoo:<登录名>）和站内账号不是同一个命名空间，一律原样写登录名。 */
export function accountOrigin(createdBy: string, accounts: readonly LocalAccount[] = []): { name: string; channel: string } {
  if (createdBy === 'signup') return { name: '自己注册', channel: '' };
  if (createdBy === 'cli') return { name: '本机命令行', channel: '' };
  if (createdBy === 'admin-token') return { name: '管理员', channel: '管理口令' };
  if (createdBy.startsWith('odoo:')) return { name: createdBy.slice(5), channel: '历史登录' };
  if (createdBy.startsWith('user:')) {
    const by = accounts.find((a) => a.principal === createdBy);
    return { name: by?.display_name?.trim() || createdBy.slice(5), channel: '账号' };
  }
  return { name: createdBy || '—', channel: '' };
}
/** 最近登录：没登录过写「还没登录过」，否则写日期 */
export function lastLoginLabel(ms: number | null): string {
  return ms === null ? '还没登录过' : ymd(ms);
}
/** 用户名的写法（和服务端一致）：小写字母、数字和 . _ -，2～32 位，以字母或数字开头 */
export const USERNAME_HINT = '小写字母、数字和 . _ -，2～32 位，以字母或数字开头';
export function usernameOk(v: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{1,31}$/.test(v);
}
/** 临时密码只在这一次的应答里有：页面说清楚只显示一次 */
export const TEMP_PASSWORD_NOTE = '临时密码只显示这一次，请当面或用可靠的方式交给对方；对方第一次登录要先改成自己的密码。';
/** 账号读不到时怎么说 */
export function accountsProblem(r: SourceResult | null): { type: 'warning' | 'info'; text: string } | null {
  if (!r) return null;
  if (r.status === 401) return { type: 'warning', text: '请先登录，登录后才能看到账号。' };
  if (r.status === 403) return { type: 'warning', text: '账号只有管理员能看、能管。' };
  if (r.status === 404) return { type: 'info', text: '站内账号的服务还没上线。' };
  if (r.status === 0 || r.status >= 400) return { type: 'warning', text: '读不到账号，稍后再试。' };
  return null;
}
/** 账号操作没办成时怎么说：服务端给了一句话（message，或者写成句子的 error）就用它，代号不露 */
export function accountActionProblem(r: SourceResult): string | null {
  if (r.status >= 200 && r.status < 300) return null;
  const b = r.body && typeof r.body === 'object' ? (r.body as { message?: unknown; error?: unknown }) : {};
  for (const v of [b.message, b.error]) if (typeof v === 'string' && v.trim() && /[^\x00-\x7f]/.test(v)) return v.trim();
  if (r.status === 401) return '请先登录。';
  if (r.status === 403) return '你的账号现在不能做这一步。';
  return '没办成，稍后再试。';
}

// ---------- 本人改密码（用户卡里的「改密码」，POST /api/local-accounts/_self/password） ----------

/** 新密码的规则和服务端一致：至少 10 位、最多 128 位，不能和用户名一样；两次要一致、不能和原密码一样 */
export const PASSWORD_MIN = 10;
export function passwordFormProblem(current: string, next: string, confirm: string, username: string | null): string | null {
  if (!current) return '请输入原密码。';
  const len = [...next].length; // 和服务端一样按字符数（不按 UTF-16 单元）
  if (len < PASSWORD_MIN) return `新密码至少 ${PASSWORD_MIN} 位。`;
  if (len > 128) return '新密码最多 128 位。';
  if (/[\x00-\x1f\x7f]/.test(next)) return '新密码里不能有控制字符。';
  if (username && next.toLowerCase() === username.toLowerCase()) return '新密码不能和用户名一样。';
  if (next === current) return '新密码不能和原密码一样。';
  if (next !== confirm) return '两次输的新密码不一样。';
  return null;
}
/** 本人站内账号的用户名（/api/auth/me 的 local_username）；没有或不是字符串就是 null。不拿 login 代替：别的方式登录时 login 不是站内用户名 */
export function localUsernameOf(me: unknown): string | null {
  const v = me && typeof me === 'object' ? (me as { local_username?: unknown }).local_username : undefined;
  return typeof v === 'string' && v !== '' ? v : null;
}
/** /api/auth/me 说这个人有没有站内账号（有才给「改密码」入口） */
export function hasLocalAccount(me: unknown): boolean {
  return !!me && typeof me === 'object' && (me as { local_account?: unknown }).local_account === true;
}
