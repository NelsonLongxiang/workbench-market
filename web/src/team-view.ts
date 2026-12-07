/**
 * 「团队」页（规范 14 第一、二、五、十节；骨架和密度照产品化原型 3fbfd0b 的 #/team）的判断逻辑：
 * 团队状态、负责人、成员分配给谁怎么说，读不到时怎么说，部门标识的校验。纯函数，不碰 React；页面在 pages/team/Team.tsx。
 *
 * scripts/team-ui-unit.mjs 用 Node 直接加载本文件及名册整形函数。
 * 不露代号：节点的标识、团队和席位的句柄都不显示；成员有名字只写名字，查不到名字才用句柄。
 *
 * 接口 GET /api/teams 已经按看的人裁好（部门 → 团队 → 成员；待认领的单列，只给管理员），这里只整形、不拼部门和名册、不判谁能做什么。
 */

import { rosterCount } from './ai-staff-view.ts';

export type Tone = 'success' | 'warning' | 'danger' | 'default';
export type TeamStatus = 'unclaimed' | 'off-roster' | 'node-changed' | 'lead-vacant' | 'active';
export interface Person { principal: string; display_name: string }
/** area：这个人同时是团队所挂领域的生效负责人（#1101 S1，服务端推出来的；source 为 area 时只因为领域才是负责人） */
export interface Lead extends Person { source: 'explicit' | 'department' | 'area' | string; area?: { id: string; name: string } }
/** 部门上写着的负责人。pending：只有字段、没有这个部门的拍板授予（服务端 grant='missing'，待属主放行）——他不算负责人，不带任何权力。
 *  superseded：部门授予没有了，但他已是同标识领域的负责人（grant='superseded'） */
export interface DeptLead extends Person { pending: boolean; superseded: boolean }
export interface Member {
  seat: string; seat_id: string; name: string; role: string; online: boolean; router: boolean;
  assigned_to: Person | null; active_items: number | null; queued: number;
  /** #1107 B：服务端只在有分配权的人看的团队上带，表示当前分配标了个人助理 */
  assistant?: boolean;
}
export interface TeamArea { id: string; name: string; primary: boolean; status?: string }
export interface AreaOption { id: string; name: string; status: string }
export interface Team {
  host: string; team: string; name: string; status: TeamStatus | string; in_roster: boolean;
  /** 节点的名字（服务端给了才有）；节点的标识（host）是内部代号，页面不显示 */
  node_name?: string;
  /** 最近一次收下这个节点名册的时刻（毫秒）；服务端给的是 ISO 时刻或毫秒数的字符串，整形时统一成毫秒，没有就不带 */
  roster_at?: number;
  /** 服务端判好的「名册停推了没有」（和「等你拍板」的名册停推同一个判断）；页面只照它，不自己按阈值算 */
  roster_stale: boolean;
  /** 停推时离最近一次收到名册过了多少分钟（服务端给的）；没停推、没给为 null */
  roster_stale_for: number | null;
  /** 所挂部门上写着负责人、但他还没有这个部门的拍板授予（待属主放行）：不在 leads 里，不算负责人 */
  lead_pending_grant: Person | null;
  department: { id: string; name: string } | null;
  /** 团队挂载的全部领域（主领域在前，其余为协作领域） */
  areas: TeamArea[];
  /** 在协作领域分组下展示时为真；主领域分组下为假 */
  collaborative: boolean;
  leads: Lead[]; router: Member | null; members: Member[];
  /** 待确认的提议（关系确认制，只在管理员的视图里有）：认领到哪个部门、指定谁做负责人，等谁确认 */
  pending_claim?: Pending | null; pending_leads?: Pending[]; pending_areas?: Pending[];
  /** 看的人能不能在这个团队里分配、收回成员（服务端判好：团队的负责人、管理层能；系统管理员、管理口令不代办）。没给按不能 */
  can_assign: boolean;
  /** 不能分配时服务端给的说法（页面不用它出按钮，只在要解释时用） */
  assign_denied_text: string | null;
  /** 可以分给谁（服务端按部门成员、负责人裁好，只在 can_assign 时给） */
  assignable: Person[];
}
/** 一条待确认的提议：服务端给「等谁确认」的说法，页面原样写 */
export interface Pending { id: number; principal: string | null; department: string | null; confirm_by_text: string }
export interface DeptBlock { id: string; name: string; lead: DeptLead | null; teams: Team[]; pending_lead?: Pending | null }
/** 看的人能做什么（服务端判好）：claim / add_lead 直接生效，propose_claim / propose_lead 只能提议 */
export interface TeamsCan { claim: boolean; propose_claim: boolean; add_lead: boolean; propose_lead: boolean; manage_departments: boolean }
export interface Teams { departments: DeptBlock[]; unclaimed: Team[] | null; can: TeamsCan | null }
export interface Department { id: string; name: string; lead: DeptLead | null; member_count: number }
export interface SourceResult { status: number; body: unknown }

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function memberOf(v: unknown): Member | null {
  const m = obj(v);
  if (!m || typeof m.seat !== 'string') return null;
  const a = obj(m.assigned_to);
  return {
    seat: m.seat, seat_id: typeof m.seat_id === 'string' ? m.seat_id : '', name: typeof m.name === 'string' ? m.name : '', role: typeof m.role === 'string' ? m.role : '',
    online: m.online === true, router: m.router === true,
    assigned_to: a && typeof a.principal === 'string' ? { principal: a.principal, display_name: typeof a.display_name === 'string' ? a.display_name : '' } : null,
    active_items: rosterCount(m.active_items), queued: rosterCount(m.queued) ?? 0,
    ...(m.assistant === true ? { assistant: true } : {}),
  };
}
/** 名册收到的时刻：ISO 时刻，或者毫秒数（数字或数字串）；都不是返回 null。
 *  服务端库里存的是 sqlTime 写法「2026-11-12 06:00:00」：UTC、不带时区、中间是空格（/api/a2a/teams 的 received_at 同一个来源）。
 *  浏览器的 Date.parse 会把不带时区的日期时间当本地时间，在东八区就早了 8 小时；所以不带时区标记的一律按 UTC 解析 */
export function rosterAt(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  const naive = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)$/.exec(s);
  const ms = /^\d{10,}$/.test(s) ? Number(s) : naive ? Date.parse(`${naive[1]}T${naive[2]}Z`) : Date.parse(s);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
const wholeMinutes = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
function teamAreaOf(v: unknown): TeamArea | null {
  const a = obj(v);
  if (!a || typeof a.id !== 'string' || !a.id) return null;
  return {
    id: a.id,
    name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : a.id,
    primary: a.primary === true,
    ...(typeof a.status === 'string' ? { status: a.status } : {}),
  };
}
function teamOf(v: unknown): Team | null {
  const t = obj(v);
  if (!t || typeof t.host !== 'string' || typeof t.team !== 'string') return null;
  const d = obj(t.department);
  return {
    host: t.host, team: t.team, name: typeof t.name === 'string' ? t.name : '', ...(typeof t.node_name === 'string' && t.node_name.trim() ? { node_name: t.node_name.trim() } : {}), ...(rosterAt(t.roster_received_at) !== null ? { roster_at: rosterAt(t.roster_received_at)! } : {}), roster_stale: t.roster_stale === true, roster_stale_for: t.roster_stale === true ? wholeMinutes(t.roster_stale_for_minutes) : null, lead_pending_grant: personOf(t.lead_pending_grant), status: typeof t.status === 'string' ? t.status : '', in_roster: t.in_roster !== false,
    department: d && typeof d.id === 'string' ? { id: d.id, name: typeof d.name === 'string' ? d.name : d.id } : null,
    areas: arr<unknown>(t.areas).map(teamAreaOf).filter((a): a is TeamArea => !!a),
    collaborative: t.collaborative === true,
    leads: arr<unknown>(t.leads).map(obj).filter((l): l is Record<string, unknown> => !!l && typeof l.principal === 'string')
      .map((l) => {
        const area = obj(l.area);
        return {
          principal: l.principal as string,
          display_name: typeof l.display_name === 'string' ? l.display_name : '',
          source: typeof l.source === 'string' ? l.source : '',
          ...(area && typeof area.id === 'string' && typeof area.name === 'string' ? { area: { id: area.id, name: area.name } } : {}),
        };
      }),
    router: memberOf(t.router),
    members: arr<unknown>(t.members).map(memberOf).filter((m): m is Member => !!m),
    ...('pending_claim' in t ? { pending_claim: pendingOf(t.pending_claim) } : {}),
    ...(Array.isArray(t.pending_leads) ? { pending_leads: (t.pending_leads as unknown[]).map(pendingOf).filter((p): p is Pending => !!p) } : {}),
    ...(Array.isArray(t.pending_areas) ? { pending_areas: (t.pending_areas as unknown[]).map(pendingOf).filter((p): p is Pending => !!p) } : {}),
    can_assign: t.can_assign === true,
    assign_denied_text: typeof t.assign_denied_text === 'string' && t.assign_denied_text.trim() ? t.assign_denied_text.trim() : null,
    assignable: t.can_assign === true ? arr<unknown>(t.assignable).map(personOf).filter((p): p is Person => !!p) : [],
  };
}
function pendingOf(v: unknown): Pending | null {
  const p = obj(v);
  if (!p || typeof p.id !== 'number') return null;
  return { id: p.id, principal: typeof p.principal === 'string' ? p.principal : null, department: typeof p.department === 'string' ? p.department : null,
    confirm_by_text: typeof p.confirm_by_text === 'string' && p.confirm_by_text.trim() ? p.confirm_by_text.trim() : '业务侧' };
}
function canOf(v: unknown): TeamsCan | null {
  const c = obj(v);
  if (!c) return null;
  const b = (k: string) => c[k] === true;
  return { claim: b('claim'), propose_claim: b('propose_claim'), add_lead: b('add_lead'), propose_lead: b('propose_lead'), manage_departments: b('manage_departments') };
}
/** 「已提出，等〈谁〉确认」：谁照服务端给的（没给就写业务侧） */
export const pendingText = (p: Pick<Pending, 'confirm_by_text'>): string => `已提出，等${p.confirm_by_text || '业务侧'}确认`;
/**
 * 写操作回的是提议（202，或者建部门时带 lead_proposal）：给一句「已提出，等〈谁〉确认」，不当成已生效。不是提议返回 null
 */
export function proposedText(r: SourceResult): string | null {
  const b = obj(r.body);
  const p = r.status === 202 ? obj(b?.proposal) : obj(b?.lead_proposal);
  if (!p) return null;
  return pendingText({ confirm_by_text: typeof p.confirm_by_text === 'string' ? p.confirm_by_text : '' });
}
function personOf(v: unknown): Person | null {
  const p = obj(v);
  return p && typeof p.principal === 'string' ? { principal: p.principal, display_name: typeof p.display_name === 'string' ? p.display_name : '' } : null;
}
/** 部门的负责人：grant 是 'missing' 的标 pending（待属主放行）；没给 grant 的按已放行（旧应答） */
function deptLeadOf(v: unknown): DeptLead | null {
  const p = personOf(v);
  return p ? { ...p, pending: obj(v)?.grant === 'missing', superseded: obj(v)?.grant === 'superseded' } : null;
}
/** 部门负责人怎么写：待属主放行的写明，不当成负责人 */
export function deptLeadText(lead: DeptLead | null): string {
  if (!lead) return '部门还没有负责人';
  if (lead.superseded) return `负责人 ${personName(lead)}（权限按领域负责人）`;
  return lead.pending ? `负责人 ${personName(lead)}（待属主放行权限）` : `负责人 ${personName(lead)}`;
}
/** 团队头卡上，所挂部门的负责人还在等属主放行时补的一句；没有返回 null */
export function leadPendingGrantText(t: Pick<Team, 'lead_pending_grant'>): string | null {
  return t.lead_pending_grant ? `部门负责人 ${personName(t.lead_pending_grant)}（待属主放行权限）` : null;
}

/** GET /api/teams 的应答整形：形状不对的部分按空，不让页面在非数组上崩。unclaimed 只有管理员的应答里有，没有就是 null */
export function teamsOf(body: unknown): Teams {
  const b = obj(body);
  const departments = arr<unknown>(b?.departments).map(obj).filter((d): d is Record<string, unknown> => !!d && typeof d.id === 'string')
    .map((d) => ({ id: d.id as string, name: typeof d.name === 'string' && d.name.trim() ? d.name : (d.id as string), lead: deptLeadOf(d.lead), teams: arr<unknown>(d.teams).map(teamOf).filter((t): t is Team => !!t),
      ...('pending_lead' in d ? { pending_lead: pendingOf(d.pending_lead) } : {}) }));
  return { departments, unclaimed: Array.isArray(b?.unclaimed) ? (b!.unclaimed as unknown[]).map(teamOf).filter((t): t is Team => !!t) : null, can: canOf(b?.can) };
}
/** GET /api/departments：部门列表（认领时选、判断「还没有部门」） */
export function departmentsOf(body: unknown): Department[] {
  return arr<unknown>(obj(body)?.departments).map(obj).filter((d): d is Record<string, unknown> => !!d && typeof d.id === 'string')
    .map((d) => ({ id: d.id as string, name: typeof d.name === 'string' && d.name.trim() ? d.name : (d.id as string), lead: deptLeadOf(d.lead), member_count: typeof d.member_count === 'number' ? d.member_count : 0 }));
}
/** GET /api/areas：可用于团队认领与协作挂接的领域列表（排除已撤领域） */
export function areasOf(body: unknown): AreaOption[] {
  return arr<unknown>(obj(body)?.areas).map(obj)
    .filter((a): a is Record<string, unknown> => !!a && typeof a.id === 'string' && a.status !== 'retired')
    .map((a) => ({ id: a.id as string, name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : (a.id as string), status: typeof a.status === 'string' ? a.status : 'active' }));
}

/**
 * 看的人是不是管理员：接口只给管理员带「待认领的团队」这一栏，有这一栏就是管理员的视图。
 * 认领、建部门这两个管理员的操作只在这时出现（服务端照样判，不是管理员会被拒）。
 */
export function isAdminView(t: Teams): boolean {
  return t.unclaimed !== null;
}

const STATUS: Record<string, { text: string; tone: Tone }> = {
  active: { text: '正常', tone: 'success' },
  'lead-vacant': { text: '负责人缺位', tone: 'warning' },
  'off-roster': { text: '不在名册', tone: 'default' },
  'node-changed': { text: '节点换了，要重新认领', tone: 'warning' },
  unclaimed: { text: '待认领', tone: 'warning' },
};
/**
 * 团队状态的标签。服务端的 status 不看名册新不新（认领了、在名册里、有负责人就是 active）；名册停推是另一个字段 roster_stale。
 * 两样都写时不能一边「正常」一边「名册已 N 天没更新」：名册过期（stale 为真）时 active 改标「名册过期」，提醒色
 */
export function teamStatusLabel(status: unknown, stale = false): { text: string; tone: Tone } {
  if (stale && status === 'active') return { text: '名册过期', tone: 'warning' };
  return Object.hasOwn(STATUS, String(status)) ? STATUS[String(status)] : { text: '状态未知', tone: 'default' };
}

/** 系统管理员（只过了管理门）看团队页：团队上 can_assign 为假，头卡上说一句分配归谁 */
export const ASSIGN_BY_TEXT = '成员分配由团队负责人或管理层做';

/** 人的名字：有显示名用显示名，没有就去掉标识的前缀（user:zhang → zhang） */
export function personName(p: Person | null | undefined): string {
  if (!p) return '';
  return p.display_name?.trim() || String(p.principal ?? '').replace(/^[a-z]+:/, '');
}

/** 团队名：画布团队用画布名。没有名字的不露团队的句柄和节点的标识（都是内部代号） */
export function teamTitle(t: Pick<Team, 'name' | 'team'>): string {
  if (t.name.trim()) return t.name.trim();
  return t.team ? '一个没有名字的团队' : '不在画布里的成员';
}

/** 节点：服务端给了名字就用名字；没有名字返回空串，页面不写这一项。节点的标识不显示 */
export function nodeLabel(t: Pick<Team, 'node_name'>): string {
  return t.node_name?.trim() || '';
}

/** 成员、总工的名字：只写名字，不带席位句柄（和事项列表同一个口径；排障要的句柄以后放成员详情）。
 *  节点报的名字有时自带「 (0a1b2c3d)」这样的句柄后缀，一并去掉——和 #606 names.ts 的 cleanSeatName 同一条，它合进来后换成引用它。
 *  只有席位没有名字时才用句柄（不然几个没名字的成员分不出来） */
export function memberLabel(m: Pick<Member, 'name' | 'seat'>): string {
  return (m.name || '').replace(/\s*[（(][0-9a-f]{6,}[)）]\s*$/i, '').trim() || m.seat;
}

/** 成员归谁用：分配给某人，或者团队公用（由总工分派） */
export function assignedText(m: Pick<Member, 'assigned_to'>): string {
  return m.assigned_to ? `分配给 ${personName(m.assigned_to)}` : '团队公用';
}

/**
 * 成员卡上的分配操作（规范 14 第二节）。能不能做只看服务端的 can_assign，页面不自己判；总工不分配（只对负责人）。
 * 没分配的出「分配给…」；已分配的出「改派」「收回」。
 */
export function assignOps(t: Pick<Team, 'can_assign' | 'status'>, m: Pick<Member, 'router' | 'assigned_to'>, chief = false): { assign: boolean; reassign: boolean; unassign: boolean } {
  const can = t.can_assign === true && t.status !== 'unclaimed' && t.status !== 'node-changed' && !chief && !m.router;
  return { assign: can && !m.assigned_to, reassign: can && !!m.assigned_to, unassign: can && !!m.assigned_to };
}

export type MyAssistantSeat = { team: string; seat: string; seat_id: string; name: string };
export type AssistantOps = {
  show: boolean;
  action: 'mark' | 'unmark' | null;
  disabled: boolean;
  disabledReason: string | null;
};

const txt = (v: unknown): string => (typeof v === 'string' ? v : '');

/** #1107 页面读本人的助理标记：严格只认 GET /api/teams/mine 中属于当前登录人的 assistant=true，且与当前分配人一致，不扩大他人可见范围 */
export function isMyAssistant(
  mine: unknown,
  t: Pick<Team, 'host' | 'team'>,
  m: Pick<Member, 'seat' | 'seat_id' | 'assigned_to'>,
): boolean {
  const r = obj(mine);
  const me = txt(r?.principal);
  if (!me || !t.host || !t.team || !m.seat || m.assigned_to?.principal !== me) return false;
  return arr<unknown>(r?.members).some((v) => {
    const row = obj(v);
    if (!row || row.assistant !== true) return false;
    return txt(row.host) === t.host
      && txt(row.team) === t.team
      && txt(row.seat) === m.seat
      && txt(row.seat_id) === m.seat_id;
  });
}

/** 查询当前登录人在指定节点上已标记为助理的席位（每人每节点最多一个） */
export function myAssistantOnHost(mine: unknown, host: string): MyAssistantSeat | null {
  const r = obj(mine);
  const me = txt(r?.principal);
  if (!me || !host) return null;
  for (const v of arr<unknown>(r?.members)) {
    const row = obj(v);
    if (!row || row.assistant !== true || txt(row.host) !== host) continue;
    const seat = txt(row.seat);
    if (!seat) continue;
    const rawName = txt(row.name).replace(/\s*[（(][0-9a-f]{6,}[)）]\s*$/i, '').trim();
    return { team: txt(row.team), seat, seat_id: txt(row.seat_id), name: rawName || seat };
  }
  return null;
}

/** 团队页助理标记按钮判定：只在当前团队可分配（can_assign）时展示。
 *  本人名下的席位按 GET /api/teams/mine 判；分给别人的席位（#1107 B，负责人、管理层）按服务端在成员上带的 assistant 判，不自己猜 */
export function assistantOps(
  t: Pick<Team, 'host' | 'team' | 'status' | 'can_assign'> & { members?: Pick<Member, 'seat' | 'seat_id' | 'name' | 'assigned_to' | 'assistant'>[] },
  m: Pick<Member, 'seat' | 'seat_id' | 'router' | 'assigned_to' | 'assistant'>,
  mine: unknown,
  chief = false,
  featureDisabled = false,
): AssistantOps {
  const hidden: AssistantOps = { show: false, action: null, disabled: false, disabledReason: null };
  if (featureDisabled || chief || m.router || t.can_assign !== true || t.status === 'unclaimed' || t.status === 'node-changed' || !m.assigned_to) {
    return hidden;
  }
  const me = txt(obj(mine)?.principal);
  if (!me || m.assigned_to.principal !== me) {
    const holder = m.assigned_to;
    if (m.assistant === true) return { show: true, action: 'unmark', disabled: false, disabledReason: null };
    const twin = (t.members ?? []).find((x) => x.assistant === true && x.assigned_to?.principal === holder.principal && (x.seat !== m.seat || x.seat_id !== m.seat_id));
    if (twin) {
      return {
        show: true, action: 'mark', disabled: true,
        disabledReason: `${personName(holder)}在这个节点上已有助理席位（${memberLabel(twin)}），每人每节点最多一个；先取消原标记再设`,
      };
    }
    return { show: true, action: 'mark', disabled: false, disabledReason: null };
  }
  if (isMyAssistant(mine, t, m)) return { show: true, action: 'unmark', disabled: false, disabledReason: null };
  const other = myAssistantOnHost(mine, t.host);
  if (other) {
    return {
      show: true,
      action: 'mark',
      disabled: true,
      disabledReason: `你在这个节点上已有助理席位（${other.name}），每人每节点最多一个；先取消原标记再设`,
    };
  }
  return { show: true, action: 'mark', disabled: false, disabledReason: null };
}

/** 服务端开关 WM_ASSISTANT_SEAT_MARK=off 时回 404 assistant_mark_disabled */
export function isAssistantMarkDisabled(r: SourceResult): boolean {
  const b = obj(r.body);
  return r.status === 404 && (b?.error === 'assistant_mark_disabled' || b?.code === 'assistant_mark_disabled');
}

/** 「设为…的助理」按钮的字：本人名下写「我的助理」，分给别人的写「〈那个人〉的助理」 */
export function assistantMarkLabel(m: Pick<Member, 'assigned_to'>, mine: unknown): string {
  const me = txt(obj(mine)?.principal);
  return !m.assigned_to || (me && m.assigned_to.principal === me) ? '设为我的助理' : `设为${personName(m.assigned_to)}的助理`;
}

/** 标记/取消助理成功提示；holder 是分给别人时那个人的名字，本人名下不传 */
export function assistantDoneText(assistant: boolean, memberName: string, r: SourceResult, holder?: string): { kind: 'success' | 'info'; text: string } {
  const whose = holder ? `${holder}的助理` : '你的助理';
  if (obj(r.body)?.changed === false) {
    return { kind: 'info', text: assistant ? `「${memberName}」已经是${whose}` : `「${memberName}」本来就没有标为助理` };
  }
  return { kind: 'success', text: assistant ? `已将「${memberName}」标为${holder ? whose : '我的助理'}` : `已取消「${memberName}」的助理标记` };
}

/** 标记/取消助理失败提示：404 开关关闭与 409 同节点已有助理给明确中文说明，其余沿用 actionProblem */
export function assistantProblem(r: SourceResult): string | null {
  if (r.status >= 200 && r.status < 300) return null;
  if (isAssistantMarkDisabled(r)) return '助理席位标记未启用，入口已隐藏。';
  const b = obj(r.body);
  if (r.status === 409 && (b?.code === 'assistant_already_marked' || b?.error === 'assistant_already_marked')) {
    const msg = txt(b?.message).trim();
    return msg || '你在这个节点上已有助理席位，每人每节点最多一个；先取消原标记再设。';
  }
  return actionProblem(r);
}

/** 分给谁的选项：服务端给的 assignable（去重），改派时去掉现在归的那个人；按名字排 */
export function assigneeOptions(t: Pick<Team, 'assignable'>, m: Pick<Member, 'assigned_to'>): { value: string; label: string }[] {
  const seen = new Set<string>();
  const out: { value: string; label: string }[] = [];
  for (const p of t.assignable) {
    if (seen.has(p.principal) || p.principal === m.assigned_to?.principal) continue;
    seen.add(p.principal);
    out.push({ value: p.principal, label: personName(p) });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

/**
 * 分配、改派、收回办成之后的一句话和轻重：生效了是 success（页面用几秒自动消失的轻提示）；
 * 服务端回的是提议（202）时照「已提出，等〈谁〉确认」说，是 info，不当成已生效；收回时本来就没分配、改派时本来就分给这个人，也是 info。
 * 改派是一步（POST /api/teams/reassign，一个事务里收回并分给新的人）：changed=false 是本来就分给他；from=null 是原来没人分着，等同于分配
 */
export function assignDoneText(op: 'assign' | 'reassign' | 'unassign', member: string, to: string, r: SourceResult): { kind: 'success' | 'info'; text: string } {
  const proposed = proposedText(r);
  const b = obj(r.body);
  if (op === 'unassign') {
    if (proposed) return { kind: 'info', text: `收回「${member}」${proposed}。` };
    return b?.removed === false ? { kind: 'info', text: `「${member}」本来就是团队公用。` } : { kind: 'success', text: `「${member}」已收回，现在是团队公用，由总工分派。` };
  }
  if (op === 'reassign' && !proposed && b?.changed === false) return { kind: 'info', text: `「${member}」本来就分给 ${to}。` };
  const verb = op === 'reassign' && b?.from !== null ? '改派给' : '分配给';
  return proposed ? { kind: 'info', text: `「${member}」${verb} ${to}：${proposed}。` } : { kind: 'success', text: `「${member}」已${verb} ${to}。` };
}

/**
 * 收回之前的确认：照实说后果。事项上的「成员的主人」按承接那一刻的分配算（服务端 work-item-access 的 owner）：
 * 分给这个人期间接手的事，这个人照样看得到；收回之后接的事不再算他的
 */
export function unassignConfirmText(member: string, assignee: string): string {
  return `收回后「${member}」变成团队公用，由总工分派。它分给 ${assignee} 期间接手的事，${assignee} 照样看得到；收回之后再接的事，不再算 ${assignee} 的。`;
}

/** 改派前的说明：一步办完，不会停在团队公用；事项的归属和收回同一个口径（按承接那一刻的分配算） */
export function reassignHintText(holder: string): string {
  return `现在分给 ${holder}。改派一步办完：分给 ${holder} 期间接手的事，${holder} 照样看得到；改派之后再接的事，算新的人的。`;
}

/** 负责人：去重，按出现先后；挂部门带来的标「部门负责人」；也是所挂领域负责人的带上领域名（viaArea，形状不对的不带） */
export function leadsOf(t: Pick<Team, 'leads'>): { name: string; viaDepartment: boolean; viaArea?: string }[] {
  const seen = new Set<string>();
  const out: { name: string; viaDepartment: boolean; viaArea?: string }[] = [];
  for (const l of t.leads) {
    if (seen.has(l.principal)) continue;
    seen.add(l.principal);
    const area = l.area && typeof l.area.name === 'string' && l.area.name ? l.area.name : '';
    out.push({ name: personName(l), viaDepartment: l.source === 'department', ...(area ? { viaArea: area } : {}) });
  }
  return out;
}

/** 团队合计包括总工和成员。只要有席位未上报，就没有完整的合计。 */
export function teamCounts(t: Pick<Team, 'members' | 'router'>): { members: number; active: number | null } {
  const counts = (t.router ? [t.router, ...t.members] : t.members).map(m => rosterCount(m.active_items));
  const active = counts.reduce<number | null>((total, count) => total === null || count === null ? null : total + count, 0);
  return { members: t.members.length, active };
}

/** 团队下面没有成员时怎么说：不在名册的说已经不在名册了，别的说名册里还没有成员 */
export function memberlessText(t: Pick<Team, 'status' | 'in_roster'>): string {
  return t.status === 'off-roster' || !t.in_roster ? '这个团队已经不在节点的名册里，看不到它的成员了。' : '名册里这个团队还没有成员。';
}

/**
 * 名册停推时的一句提醒；没停推返回 null。停不停推只照服务端的 roster_stale（和「等你拍板」的名册停推同一个判断），页面不按阈值自己算。
 * 停了多久用服务端给的 roster_stale_for_minutes；没给时按收到名册的时刻算；两样都没有就只说停推了。
 * 时间按分钟写，两小时以上按小时、两天以上按天
 */
export function rosterStaleText(t: Pick<Team, 'roster_at' | 'roster_stale' | 'roster_stale_for'>, now: number): string | null {
  if (t.roster_stale !== true) return null;
  const min = t.roster_stale_for ?? (typeof t.roster_at === 'number' ? Math.max(0, Math.floor((now - t.roster_at) / 60_000)) : null);
  if (min === null) return '节点的名册停推了';
  const span = min >= 2 * 24 * 60 ? `${Math.floor(min / (24 * 60))} 天` : min >= 120 ? `${Math.floor(min / 60)} 小时` : `${min} 分钟`;
  return `名册已 ${span}没更新`;
}

/** 团队页只展示服务端已按当前用户裁剪的团队，旧部门分组仅作传输格式。 */
export function claimedTeams(t: Teams): Team[] {
  return t.departments.flatMap(group => group.teams);
}

/** 是否按领域分组展示：任一团队带有多领域或协作标记时按领域分组，主领域无「协作」标，协作领域带「协作」标；旧部门单挂仍平铺展示 */
export function claimedAreaGroups(t: Teams): { grouped: boolean; groups: DeptBlock[] } {
  const all = claimedTeams(t);
  const multi = all.some((x) => x.collaborative || x.areas.length > 1);
  return { grouped: multi, groups: t.departments.filter((g) => g.teams.length > 0) };
}

/** 页面没有可显示的团队时的提示。 */
export function emptyText(t: Teams, admin: boolean): string | null {
  if (claimedTeams(t).length || t.unclaimed?.length) return null;
  return admin ? '还没有团队。节点报上名册之后，团队会先出现在「待认领的团队」里。' : '还没有你能看到的团队。';
}

/** 读不到时怎么说（what 是这一块叫什么）；读到了返回 null */
export function sourceProblem(what: string, r: SourceResult | null): { type: 'warning' | 'info'; text: string } | null {
  if (!r) return null;
  if (r.status === 401) return { type: 'warning', text: `请先登录，登录后才能看到${what}。` };
  if (r.status === 403) return { type: 'warning', text: `你的账号现在不能查看${what}。` };
  if (r.status === 404) return { type: 'info', text: `${what}的服务还没上线。` };
  if (r.status === 0 || r.status >= 400) return { type: 'warning', text: `读不到${what}，稍后再试。` };
  return null;
}
/** 写操作被拒时怎么说：服务端给了说法就用它 */
/** 确认一条提议之后怎么说（#920 的契约）：部门负责人（dept-lead）的提议确认后不再生效成部门授予，改成起草一条领域负责人（area-lead）授予，
 *  停在待核、要属主放行——应答带 drafted_grant_id。三种情形各一句，都给去「谁能做什么」放行的链接：
 *  起草成功；已有一条没结束的同人同领域负责人授予（skipped: already_open，不另起草、指回那条）；迁移起草的那条被否决过、这次照样起草（refused_before_overridden）。
 *  应答里没有 drafted_grant_id（别的提议，比如团队认领）：返回 null，照旧不另提示 */
export const DEPT_LEAD_DRAFTED = '已起草领域负责人授予，待你放行';
export function approvedNotice(body: unknown): { text: string; link: string; linkText: string } | null {
  const b = obj(body);
  if (!b || typeof b.drafted_grant_id !== 'number') return null;
  const go = { link: '/access', linkText: '去「谁能做什么」放行 →' };
  if (b.skipped === 'already_open') return { ...go, text: '这个人在这个领域已经有一条没结束的领域负责人授予，没有另起草：去「谁能做什么」看那一条（待你放行的就放行）', linkText: '去「谁能做什么」看那一条 →' };
  if (b.refused_before_overridden === true) return { ...go, text: `${DEPT_LEAD_DRAFTED}。之前迁移时起草的那条被否决过，这次照你的确认重新起草了` };
  return { ...go, text: DEPT_LEAD_DRAFTED };
}
/** 确认被拒：部门还没迁成领域（409 area_not_migrated）时，除了照服务端的说法，再给去「领域」页的链接 */
export const needsMigration = (r: SourceResult): boolean => r.status === 409 && obj(r.body)?.error === 'area_not_migrated';

export function actionProblem(r: SourceResult): string | null {
  if (r.status >= 200 && r.status < 300) return null;
  const msg = obj(r.body)?.message ?? obj(r.body)?.error;
  if (typeof msg === 'string' && msg.trim() && !/^[a-z_]+$/.test(msg.trim())) return msg.trim();
  if (r.status === 401) return '请先登录。';
  if (r.status === 403) return '你的账号现在不能做这一步。';
  if (r.status === 404) return '找不到这个部门或团队，刷新一下再试。';
  if (r.status === 409) return '状态变了，刷新一下再试。';
  return '没办成，稍后再试。';
}

/** 部门标识：小写字母开头，小写字母、数字、连字符，最多 48 个字（和服务端同一条）；名称 1～64 个字 */
export const DEPT_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;
export function newDeptProblem(id: string, name: string, existing: Department[]): string | null {
  const i = id.trim(), n = name.trim();
  if (!n) return '写一个部门名称';
  if (n.length > 64) return '部门名称最多 64 个字';
  if (!DEPT_ID_RE.test(i)) return '标识用小写字母开头，只用小写字母、数字和连字符，比如 ops 或 finance-2';
  if (existing.some((d) => d.id === i)) return '这个标识已经有部门在用';
  return null;
}

// ---------- 关系的提议（规范 14「关系由谁说了算」，GET /api/relations/proposals） ----------
// 服务端已经按看的人裁好（不是管理员只拿到自己能确认的、自己提的），每条带 can_approve / approve_denied_text / can_reject。
// 页面只照这些字段出按钮、写说法，不自己判谁能确认。显示名优先用服务端给的，缺了才用页面已有的，再缺就写人话，不露标识。

export type ProposalKind = 'team-claim' | 'team-lead' | 'dept-lead' | 'team-area-add';
export interface Proposal {
  id: number; kind: ProposalKind; status: string; department_id: string; host: string; team: string; principal_id: string;
  proposed_by: string; proposed_at: number; confirm_by_text: string;
  can_approve: boolean; approve_denied_text: string | null; can_reject: boolean;
  /** 是不是当前看的人提的（服务端给了才有；没有就当不是） */
  mine: boolean | null;
  team_name: string | null; node_name: string | null; department_name: string | null; principal_name: string | null; proposed_by_name: string | null;
  /** 整包认领提议的多领域与多负责人（可选） */
  areas?: TeamArea[];
  leads?: Person[];
  /** 结局（服务端给的，#645）：pending、approved、rejected、withdrawn、expired；后三种带原因。没给时按 status 推，只认 pending */
  outcome: ProposalOutcome; outcome_reason: string | null;
}
export type ProposalOutcome = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'expired';
const OUTCOMES: readonly ProposalOutcome[] = ['pending', 'approved', 'rejected', 'withdrawn', 'expired'];
const KINDS: readonly ProposalKind[] = ['team-claim', 'team-lead', 'dept-lead', 'team-area-add'];
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** 结局：服务端给了 outcome 就用它；没给时只认 status 为 pending 的（处理过的不知道是驳回、撤回还是失效，就不列） */
function outcomeOf(p: Record<string, unknown>): ProposalOutcome | null {
  if (typeof p.outcome === 'string') return (OUTCOMES as readonly string[]).includes(p.outcome) ? p.outcome as ProposalOutcome : null;
  return p.status === 'pending' ? 'pending' : null;
}
/** 应答整形：待确认的都留；处理过的只留自己提的、服务端给了结局的（「你提的」里看得到结局，失效的服务端留 7 天）；形状不对的丢掉 */
export function proposalsOf(body: unknown): Proposal[] {
  return arr<unknown>(obj(body)?.proposals).map(obj).filter((p): p is Record<string, unknown> => !!p && typeof p.id === 'number' && KINDS.includes(p.kind as ProposalKind)
      && (outcomeOf(p) === 'pending' || (outcomeOf(p) !== null && p.mine === true)))
    .map((p) => {
      const areas = arr<unknown>(p.areas).map(teamAreaOf).filter((a): a is TeamArea => !!a);
      const leads = arr<unknown>(p.leads).map(personOf).filter((x): x is Person => !!x);
      return {
        id: p.id as number, kind: p.kind as ProposalKind, status: outcomeOf(p) === 'pending' ? 'pending' : 'decided', outcome: outcomeOf(p)!, outcome_reason: strOrNull(p.outcome_reason), department_id: String(p.department_id ?? ''), host: String(p.host ?? ''), team: String(p.team ?? ''),
        principal_id: String(p.principal_id ?? ''), proposed_by: String(p.proposed_by ?? ''), proposed_at: typeof p.proposed_at === 'number' ? p.proposed_at : 0,
        confirm_by_text: strOrNull(p.confirm_by_text) ?? '业务侧',
        can_approve: p.can_approve === true, approve_denied_text: strOrNull(p.approve_denied_text), can_reject: p.can_reject === true,
        mine: typeof p.mine === 'boolean' ? p.mine : null,
        team_name: strOrNull(p.team_name), node_name: strOrNull(p.node_name), department_name: strOrNull(p.department_name),
        principal_name: strOrNull(p.principal_name), proposed_by_name: strOrNull(p.proposed_by_name),
        ...(areas.length ? { areas } : {}),
        ...(leads.length ? { leads } : {}),
      };
    });
}

/** 页面已经知道的名字（服务端没给时用）：团队名按「节点 + 团队」，部门名，人名 */
export interface KnownNames { teams: Map<string, string>; departments: Map<string, string>; people: Map<string, string> }
export const teamKey = (host: string, team: string): string => `${host}\u0000${team}`;
export function knownNames(t: Teams, depts: Department[] | null, people: { id: string; name: string }[]): KnownNames {
  const teams = new Map<string, string>();
  for (const x of [...t.departments.flatMap((d) => d.teams), ...(t.unclaimed ?? [])]) if (x.name.trim()) teams.set(teamKey(x.host, x.team), x.name.trim());
  const departments = new Map<string, string>([...t.departments.map((d) => [d.id, d.name] as [string, string]), ...(depts ?? []).map((d) => [d.id, d.name] as [string, string])]);
  return { teams, departments, people: new Map(people.map((p) => [p.id, p.name])) };
}

/** 一条提议怎么说：「把『团队』挂到『部门』」「让某某做『团队』的负责人」「让某某做『部门』的负责人」 */
export function proposalTitle(p: Proposal, k: KnownNames): string {
  const team = p.team_name ?? k.teams.get(teamKey(p.host, p.team)) ?? '一个团队';
  const dept = p.department_name ?? k.departments.get(p.department_id) ?? '一个部门';
  const person = p.principal_name ?? k.people.get(p.principal_id) ?? '一位同事';
  if (p.kind === 'team-area-add') return `把「${team}」协作挂到「${dept}」`;
  if (p.kind === 'team-claim') {
    const areaText = p.areas && p.areas.length > 1
      ? p.areas.map((a) => `${a.name}${a.primary ? '（主）' : '（协作）'}`).join('、')
      : dept;
    const leadText = p.leads && p.leads.length > 0
      ? `并指定负责人 ${p.leads.map((l) => personName(l) || k.people.get(l.principal) || '一位同事').join('、')}`
      : '';
    return `把「${team}」挂到「${areaText}」${leadText}`;
  }
  if (p.kind === 'team-lead') return `让 ${person} 做「${team}」的负责人`;
  return `让 ${person} 做「${dept}」的负责人`;
}
/** 谁提的：服务端给的名字；没有就按留痕的写法说人话（管理口令、本机命令行），对得到人就用人名，都没有写「一位同事」 */
export function proposerText(p: Proposal, k: KnownNames): string {
  if (p.proposed_by_name) return p.proposed_by_name;
  if (p.proposed_by === 'admin-token') return '管理员';
  if (p.proposed_by === 'cli') return '本机命令行';
  return k.people.get(p.proposed_by) ?? '一位同事';
}

/** 分三组：等你确认的（能确认、不是自己提的）、你提的、别的（管理员看得到、但不归自己确认的） */
export function proposalGroups(list: Proposal[]): { forMe: Proposal[]; mine: Proposal[]; others: Proposal[] } {
  const byTime = (a: Proposal, b: Proposal) => a.proposed_at - b.proposed_at || a.id - b.id;
  // 你提的：待确认的在前，处理过的（有结局的）在后；别的两组只有待确认的
  const mine = list.filter((p) => p.mine === true).sort((a, b) => Number(a.outcome !== 'pending') - Number(b.outcome !== 'pending') || byTime(a, b));
  const pending = list.filter((p) => p.outcome === 'pending' && p.mine !== true);
  const forMe = pending.filter((p) => p.can_approve).sort(byTime);
  const others = pending.filter((p) => !p.can_approve).sort(byTime);
  return { forMe, mine, others };
}
/** 结局怎么说：待确认、已确认、被驳回、已撤回、失效（失效没有人否决，不叫驳回）。按 outcome 判，不看处理人 */
const OUTCOME_LABEL: Record<ProposalOutcome, { text: string; tone: Tone }> = {
  pending: { text: '待确认', tone: 'warning' }, approved: { text: '已确认', tone: 'success' }, rejected: { text: '被驳回', tone: 'danger' },
  withdrawn: { text: '已撤回', tone: 'default' }, expired: { text: '失效', tone: 'default' },
};
export function outcomeLabel(p: Pick<Proposal, 'outcome'>): { text: string; tone: Tone } {
  return OUTCOME_LABEL[p.outcome] ?? OUTCOME_LABEL.pending;
}
/** 结局的原因一行：驳回、撤回、失效才有；服务端没给原因时，驳回和撤回不写，失效写「没有人否决，已经不能确认了」 */
export function outcomeReasonText(p: Pick<Proposal, 'outcome' | 'outcome_reason'>): string | null {
  if (p.outcome === 'rejected' || p.outcome === 'withdrawn') return p.outcome_reason ? `原因：${p.outcome_reason}` : null;
  if (p.outcome === 'expired') return `原因：${p.outcome_reason ?? '没有人否决，已经不能确认了'}`;
  return null;
}
/** 驳回那个按钮：自己提的叫「撤回」，别人提的叫「驳回」；服务端说不能就不出 */
export function rejectLabel(p: Proposal): string | null {
  if (!p.can_reject || p.outcome !== 'pending') return null;
  return p.mine === true ? '撤回' : '驳回';
}
/** 认领按钮：能直接认领写「认领」，只能提议写「提议认领」（系统管理员看到的是提议）；都不能返回 null */
export function claimButtonText(can: TeamsCan | null): string | null {
  if (!can) return '认领';
  if (can.claim) return '认领';
  if (can.propose_claim) return '提议认领';
  return null;
}
/** 认领只是提议、又选了负责人：负责人这一步没做，补一句 */
export const LEAD_SKIPPED_TEXT = '选的负责人这次没有指定：负责人等认领确认后再指定。';
