/**
 * 团队与分配（规范 14 第 1 步）：团队的登记、负责人、成员分配。团队和席位本身是节点名册里的事实（services/a2a-roster.ts，市场只读），
 * 这里只存公司的安排。Cordis 服务 `teams`。
 *
 * 键（全系统一种写法，以名册为准）：团队 (host, team)；席位以 (host, seat_id) 为主，seat_id 为空的旧节点退回 (host, team, seat)。
 * host 是节点公钥指纹的前 8 位十六进制（小写）；名册存的时候已经规范化（host、席位句柄、team 的区和 canvas 段小写，画布名原样），这里原样比。
 *
 * 状态在读的时候推，不另存一份（只有一个来源，不会和名册、部门表对不上）：
 *   · 待认领（unclaimed）：没认领过，或者退回了；
 *   · 不在名册（off-roster）：认领过，但名册里已经没有这个团队；
 *   · 负责人缺位（lead-vacant）：认领了、在名册里，但没有在职的负责人（另外指定的人都结束或停用了，部门也没有在职的负责人）；
 *   · 节点换了（node-changed）：认领时记下的节点（根地址、完整指纹）和现在名册、对端登记里的对不上（名册被清后别的节点报了同一个号、换了钥、对端停用）；
 *   · 正常（active）。
 *
 * 归属绑节点本身（不只看 8 位号）：认领、指定负责人、分配成员时记下这个 host 现在对应的节点——名册里的根地址（peer_root）和
 * 对端登记里这个根地址的完整指纹（key_fingerprint，只认启用的对端、指纹不空）；用的时候逐条和现在的名册、对端登记核对，
 * 对不上的那一行不算数（不给负责人、不算分配、不归属事项），要管理层重新认领、指定、分配。8 位号相同而节点不同的，接不走原来的归属。
 * 存量在加列那一次按当时的名册回填（db.ts），回填不上的一直不算数，「等你拍板」里列出来（status = node-changed）。
 * 负责人 = 另外指定的（team_leads 里没结束的）+ 团队所挂部门的负责人（读的时候从部门表推）
 *        + 团队所挂领域上生效的领域负责人（#1101 S1：读的时候从授予推，见 GrantService.leadsOf；授予撤销、到期、人停用、领域退役即刻不算）。只算启用的人。
 *   推出来的负责人不写进 team_leads：回退这一步只少一种来源，另外指定的原样都在。
 *
 * 规则：
 *   · 认领要挂一个已有的部门；退回待认领时，另外指定的负责人一起结束，生效的分配也一起收回。
 *   · 最后一个负责人不能直接移除（409）：先另加一个，或者把团队退回待认领。按移除之后还剩下的有效负责人算：
 *     同一个人另外还是所挂领域的负责人，去掉他的「另外指定」不算移除最后一个。部门负责人、领域负责人不算可移除的（跟着部门表、领域授予走）。
 *   · 分配：只分给启用的人；总工（名册里 role 是 router 的席位）不能分配；同一席位同时只有一条生效（已有的先收回，409）；
 *     席位要在名册里、在这个团队下。
 * 时间由调用方给（毫秒），不在 SQL 里取。
 */
import { Service } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import { rosters, LISTED_ROSTERS_SQL, rosterTeamLabels, teamName, type RosterSeat } from './a2a-roster.ts';
import { leadGrantActive, leadSupersededByArea } from './dept-lead-grant.ts';
import { svc } from '../context.ts';
import type { GrantService } from './grant.ts';
import { boundSql } from './team-binding-sql.ts';

export const HOST_RE = /^[0-9a-f]{8}$/;
export const TEAM_RE = /^([a-z0-9-]+\/canvas\/[^/]+)?$/; // 空串也是合法的团队（不在任何画布上的席位）
export const SEAT_RE = /^[a-z0-9-]+\/[0-9a-f]{8}$/;
export const SEAT_ID_RE = /^([A-Za-z0-9._:-]{1,64})?$/;
export const AREA_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;

export type TeamKey = { host: string; team: string };
export type SeatKey = { host: string; team: string; seat: string; seat_id: string };
export type TeamStatus = 'unclaimed' | 'off-roster' | 'node-changed' | 'lead-vacant' | 'active';
export type Actor = { by: string; principal: string | null };
export type TeamRefusal = { ok: false; http: 400 | 403 | 404 | 409 | 422; code: string; message: string };
export type TeamAreaInput = { id: string; primary?: boolean };
export type NormalizedArea = { id: string; primary: boolean };
export type TeamArea = { id: string; name: string; primary: boolean; status?: 'pending-lead' | 'active' | 'retired' };
export type ClaimOpts = { areaOnly?: boolean; leads?: string[] };
type SeatSessionTarget = { ok: true; node: NodeBinding; seat: SeatKey; actor: { principal: string; display_name: string } };
type SeatSessionRefusal = TeamRefusal | { ok: false; http: 401; code: string; message: string };
/** source 是这个人排在前面的那种来源（另外指定 > 部门 > 领域）；area：这个人同时是所挂领域的生效负责人时给出领域（来源是 area 的必有） */
export type Lead = { principal: string; display_name: string; source: 'explicit' | 'department' | 'area'; area?: { id: string; name: string } };
export type Member = {
  seat: string; seat_id: string; name: string; role: string; online: boolean; router: boolean;
  assigned_to: { principal: string; display_name: string } | null; active_items: number | null; queued: number;
};
/** #1107 首片回退开关：WM_ASSISTANT_SEAT_MARK（on / off，缺省 on）；别的值返回 null（启动时拒绝） */
export function assistantMarkEnabledFromEnv(env: NodeJS.ProcessEnv = process.env): boolean | null {
  const raw = String(env.WM_ASSISTANT_SEAT_MARK ?? '').trim();
  if (raw === '' || raw === 'on') return true;
  if (raw === 'off') return false;
  return null;
}

/** 名册多久没更新算停推（分钟）：WM_ROSTER_STALE_MINUTES，缺省 60，1～10080 的整数；别的值返回 null（启动时拒绝） */
export function rosterStaleMinutesFromEnv(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = String(env.WM_ROSTER_STALE_MINUTES ?? '');
  if (raw === '') return 60;
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) return null;
  const n = Number(raw);
  return n <= 10080 ? n : null;
}

/** 库里的时刻（名册收到的时间是 SQLite 的「YYYY-MM-DD HH:MM:SS」，UTC）统一成 ISO 时刻给出去；认不出的原样 */
export function isoTime(t: string): string {
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t) ? `${t.replace(' ', 'T')}Z` : t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : t;
}

export type TeamView = {
  host: string; team: string; name: string; status: TeamStatus; in_roster: boolean;
  department: { id: string; name: string } | null;
  area?: { id: string; name: string; status: 'pending-lead' | 'active' | 'retired' };
  /** 团队挂载的全部领域（主领域在前，其余为协作领域）；待认领或节点换了为空数组 */
  areas: TeamArea[];
  leads: Lead[]; router: Member | null; members: Member[];
  /** 所挂部门上写着的负责人，但他没有这个部门的拍板授予（待属主放行）：不算负责人、不带任何权力，只给页面显示；没有为 null */
  lead_pending_grant: { principal: string; display_name: string } | null;
  /** 这个节点的名册停推了没有（和「等你拍板」的名册停推同一个判断 staleBy）；roster_stale_for_minutes 是离最近一次收到多少分钟，没停推为 null */
  roster_stale: boolean; roster_stale_for_minutes: number | null;
};

const refuse = (http: TeamRefusal['http'], code: string, message: string): TeamRefusal => ({ ok: false, http, code, message });

/** 规范化并校验多领域入参：至少一个、标识合法不重复、多于一个时必须有且只有一个主领域；主领域排第一，协作领域按 id 排序 */
export function normalizeTeamAreas(raw: readonly TeamAreaInput[]): { ok: true; areas: NormalizedArea[] } | TeamRefusal {
  if (!Array.isArray(raw) || raw.length === 0) return refuse(400, 'areas_required', '至少选择一个领域');
  const seen = new Set<string>();
  const items: NormalizedArea[] = [];
  let primaryCount = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !AREA_ID_RE.test(item.id)) {
      return refuse(400, 'area_invalid', '领域标识写法不对');
    }
    if (seen.has(item.id)) return refuse(400, 'areas_duplicate', `领域 ${item.id} 重复了`);
    seen.add(item.id);
    const primary = item.primary === true;
    if (primary) primaryCount++;
    items.push({ id: item.id, primary });
  }
  if (items.length === 1 && primaryCount === 0) { items[0].primary = true; primaryCount = 1; }
  if (primaryCount === 0) return refuse(400, 'primary_area_required', '多领域认领必须指定一个主领域');
  if (primaryCount > 1) return refuse(400, 'multiple_primary_areas', '主领域只能有一个');
  const primary = items.find((a) => a.primary)!;
  const collab = items.filter((a) => !a.primary).sort((a, b) => a.id.localeCompare(b.id));
  return { ok: true, areas: [primary, ...collab] };
}

/** 节点：名册里的根地址 + 对端登记里的完整指纹 */
export type NodeBinding = { peer_root: string; key_fingerprint: string };
/** 这个 host 现在对应的节点：名册里有、根地址在对端登记里是启用的、指纹不空；任何一样不成立为 null（不能认领、指定、分配） */
export function currentNode(host: string): NodeBinding | null {
  // 按号认节点只经名册视图 a2a_rosters_live：一个号最多一行（两个节点报了同一个号就两个都不算，失败关闭）；
  // 对端登记启用、钉住的指纹不空，并且就是名册这一行记的那把
  const r = db.prepare(`SELECT r.peer_root AS peer_root, r.key_fingerprint AS key_fingerprint FROM a2a_rosters_live r JOIN a2a_peers p ON p.root_url = r.peer_root
    WHERE r.host = ? AND r.peer_root <> '' AND p.status = 'active' AND p.key_fingerprint <> '' AND p.key_fingerprint = r.key_fingerprint`).get(host) as NodeBinding | undefined;
  return r ?? null;
}
/** SQL 条件：这一行记下的节点就是现在的节点（见 team-binding-sql.ts）。归属的每一处读都套它 */
export { boundSql };
/** 节点核不过的统一拒法 */
const NODE_UNVERIFIED = (): TeamRefusal => refuse(409, 'node_unverified', '这个节点还没核过（名册里的根地址要在对端登记里、启用、有完整指纹），先登记或确认对端再操作');
/** 停掉记在旧节点上、现在已经不算数的那几行时，记的操作人 */
const NODE_CHANGED_ACTOR = 'system:node-changed';
const tkey = (host: string, team: string) => `${host}\u0000${team}`;

type Reg = { host: string; team: string; department_id: string; claimed: number; claimed_by: string; claimed_at: number | null; bound: number };
type AssignRow = {
  id: number; host: string; team: string; seat: string; seat_id: string; principal_id: string;
  assigned_at: number; ended_at: number | null; peer_root: string; key_fingerprint: string;
  assistant?: number; assistant_marked_by?: string; assistant_marked_at?: number | null;
};
/** 认领算数：认领了、而且记下的节点就是现在的节点 */
const claimedNow = (r: Reg | null | undefined): r is Reg => !!r?.claimed && !!r.bound;

/** 同一个席位：有 seat_id 的按 (host, seat_id)，没有的按 (host, team, seat) */
export const sameSeat = (a: { host: string; team: string; seat: string; seat_id: string }, b: { host: string; team: string; seat: string; seat_id: string }): boolean =>
  a.host === b.host && (a.seat_id && b.seat_id ? a.seat_id === b.seat_id : a.team === b.team && a.seat === b.seat);

export class TeamService extends Service {
  constructor(ctx: any) {
    super(ctx, 'teams');
  }

  // ---------- 名册（只读） ----------

  /** 名册里的团队：(host, team) → 席位。看「在不在名册上」：对端停用、等确认新键的节点的团队也算在（归属另由 boundSql 核，核不过是「节点换了」） */
  rosterTeams(): Map<string, { host: string; team: string; seats: RosterSeat[] }> {
    const out = new Map<string, { host: string; team: string; seats: RosterSeat[] }>();
    for (const h of rosters({ listed: true })) {
      for (const s of h.seats) {
        const k = tkey(h.host, s.team);
        const t = out.get(k) ?? { host: h.host, team: s.team, seats: [] };
        t.seats.push(s);
        out.set(k, t);
      }
    }
    return out;
  }

  /** 名册里的这个席位（按 seat_id 优先），找不到为 null */
  rosterSeat(k: SeatKey): RosterSeat | null {
    const t = this.rosterTeams().get(tkey(k.host, k.team));
    if (!t) return null;
    return t.seats.find((s) => sameSeat({ host: k.host, team: k.team, seat: s.seat, seat_id: s.seat_id }, k)) ?? null;
  }

  /** 转发会话前只认启用人员及其确认关系。异步准备后传入服务端此前解析的节点，复核原绑定。 */
  resolveSeatSessionTarget(principal: string | null, key: SeatKey, expectedNode?: NodeBinding): SeatSessionTarget | SeatSessionRefusal {
    const person = principal ? this.personActive(principal) : null;
    if (!principal || !person) return { ok: false, http: 401, code: 'seat_session_login_required', message: '请用启用的个人账号登录后查看席位会话' };

    const node = currentNode(key.host);
    const hidden = () => refuse(404, 'seat_session_not_found', '当前看不到这个席位的会话');
    if (!node || (expectedNode && (expectedNode.peer_root !== node.peer_root || expectedNode.key_fingerprint !== node.key_fingerprint))) return hidden();

    // 只从当前钉住的名册取席位。固定标识重复时，句柄也不能用来猜要转发到哪个会话。
    const column = key.seat_id ? 's.seat_id' : 's.seat';
    const listed = db.prepare(`SELECT s.seat, s.seat_id FROM a2a_roster_node_seats s
      WHERE s.peer_root = ? AND s.key_fingerprint = ? AND s.host = ? AND s.team = ? AND ${column} = ?
        AND (s.seat_id = '' OR NOT EXISTS (
          SELECT 1 FROM a2a_roster_node_seats other
          WHERE other.peer_root = s.peer_root AND other.key_fingerprint = s.key_fingerprint AND other.seat_id = s.seat_id
            AND (other.team <> s.team OR other.seat <> s.seat)))`)
      .get(node.peer_root, node.key_fingerprint, key.host, key.team, key.seat_id || key.seat) as Pick<SeatKey, 'seat' | 'seat_id'> | undefined;
    if (!listed) return hidden();

    const seat = { host: key.host, team: key.team, seat: listed.seat, seat_id: listed.seat_id };
    const assignment = this.activeAssignment(seat);
    const ownsSeat = assignment?.team === seat.team && assignment.principal_id === principal;
    if (!ownsSeat && !this.leads(seat).some((lead) => lead.principal === principal)) return hidden();
    return { ok: true, node, seat, actor: { principal, display_name: person.display_name } };
  }

  // ---------- 登记 ----------

  /** 团队的登记；bound 表示认领时记下的节点就是现在的节点（不是的，认领不算数） */
  registration(k: TeamKey): Reg | null {
    return (db.prepare(`SELECT host, team, department_id, claimed, claimed_by, claimed_at, ${boundSql('t')} AS bound FROM teams t WHERE host = ? AND team = ?`).get(k.host, k.team) as Reg | undefined) ?? null;
  }

  private personActive(id: string): { display_name: string } | null {
    const p = db.prepare("SELECT display_name FROM principals WHERE id = ? AND kind = 'person' AND status = 'active'").get(id) as { display_name: string } | undefined;
    return p ?? null;
  }
  private displayName(id: string): string {
    return (db.prepare('SELECT display_name FROM principals WHERE id = ?').get(id) as { display_name: string } | undefined)?.display_name ?? '';
  }

  /** 团队当前生效的全部挂载领域（主领域在前，其余按 id 排序）；存量仅写 teams.department_id 的兜底回主领域一行 */
  attachedAreas(k: TeamKey): { area_id: string; is_primary: boolean }[] {
    const reg = this.registration(k);
    if (!claimedNow(reg)) return [];
    const rows = db.prepare(`SELECT area_id, is_primary FROM team_areas a WHERE host = ? AND team = ? AND ended_at IS NULL AND ${boundSql('a')} ORDER BY is_primary DESC, area_id ASC`).all(k.host, k.team) as { area_id: string; is_primary: number }[];
    if (rows.length > 0) return rows.map((r) => ({ area_id: r.area_id, is_primary: Number(r.is_primary) === 1 }));
    return reg.department_id ? [{ area_id: reg.department_id, is_primary: true }] : [];
  }

  /** 若团队已认领但 team_areas 尚无生效行（例如测试直接写库造的存量行），在写事务里先补出主领域一行 */
  private ensurePrimaryAreaRowInTx(k: TeamKey, reg: Reg, node: NodeBinding, now: number): void {
    const has = db.prepare(`SELECT 1 FROM team_areas a WHERE host = ? AND team = ? AND ended_at IS NULL AND ${boundSql('a')}`).get(k.host, k.team);
    if (has || !reg.department_id) return;
    db.prepare(`UPDATE team_areas SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL AND NOT ${boundSql('team_areas')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team);
    db.prepare('INSERT INTO team_areas (host, team, area_id, is_primary, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, ?, 1, ?, ?, ?, ?)')
      .run(k.host, k.team, reg.department_id, reg.claimed_by || 'system:migration', reg.claimed_at ?? now, node.peer_root, node.key_fingerprint);
  }

  /**
   * 在职的负责人：另外指定的（没结束、人还启用）+ 所挂全部领域的旧部门负责人与生效领域负责人授予（#1101：主领域与协作领域都算）。
   * 部门上的负责人字段单独不算：字段可能来自存量、导入或将来的同步，不经属主；只有字段的是「待属主放行」（deptLeadPending）。
   */
  leads(k: TeamKey, opts: { withoutExplicit?: string } = {}): Lead[] {
    const out: Lead[] = [];
    for (const r of db.prepare(`SELECT principal_id FROM team_leads l WHERE host = ? AND team = ? AND ended_at IS NULL AND ${boundSql('l')} ORDER BY id`).all(k.host, k.team) as { principal_id: string }[]) {
      if (r.principal_id === opts.withoutExplicit) continue; // removeLead 用：按去掉这一条之后的有效集合判断
      const p = this.personActive(r.principal_id);
      if (p) out.push({ principal: r.principal_id, display_name: p.display_name, source: 'explicit' });
    }
    const attached = this.attachedAreas(k);
    for (const a of attached) {
      const d = db.prepare('SELECT lead_principal FROM departments WHERE id = ?').get(a.area_id) as { lead_principal: string } | undefined;
      const dp = d?.lead_principal ? this.personActive(d.lead_principal) : null;
      if (d?.lead_principal && dp && !out.some((l) => l.principal === d.lead_principal) && leadGrantActive(d.lead_principal, a.area_id)) {
        out.push({ principal: d.lead_principal, display_name: dp.display_name, source: 'department' });
      }
      // #1101：每个在挂领域（主领域 + 协作领域）上生效的领域负责人授予都自动算作团队负责人；退役领域、待放行/撤销/过期授予与停用的人不算
      const area = db.prepare("SELECT id, name FROM areas WHERE id = ? AND status <> 'retired'").get(a.area_id) as { id: string; name: string } | undefined;
      if (area) {
        for (const g of svc<GrantService>('grants').leadsOf(area.id)) {
          if (g.status !== 'active') continue;
          const p = this.personActive(g.principal);
          if (!p) continue;
          const seen = out.find((l) => l.principal === g.principal);
          if (seen) { seen.area ??= { id: area.id, name: area.name }; continue; }
          out.push({ principal: g.principal, display_name: p.display_name, source: 'area', area: { id: area.id, name: area.name } });
        }
      }
    }
    return out;
  }

  /** 所挂部门上写着负责人、但他没有这个部门拍板授予的（启用的人）：待属主放行，不算负责人 */
  deptLeadPending(k: TeamKey): { principal: string; display_name: string } | null {
    const reg = this.registration(k);
    if (!claimedNow(reg) || !reg.department_id) return null;
    const d = db.prepare('SELECT lead_principal FROM departments WHERE id = ?').get(reg.department_id) as { lead_principal: string } | undefined;
    const p = d?.lead_principal ? this.personActive(d.lead_principal) : null;
    if (!d?.lead_principal || !p || leadGrantActive(d.lead_principal, reg.department_id) || leadSupersededByArea(d.lead_principal, reg.department_id)) return null;
    if (this.leads(k).some((l) => l.principal === d.lead_principal)) return null; // 另外被指定为这个团队的负责人
    return { principal: d.lead_principal, display_name: p.display_name };
  }

  status(k: TeamKey, inRoster = this.rosterTeams().has(tkey(k.host, k.team))): TeamStatus {
    const reg = this.registration(k);
    if (!reg?.claimed) return 'unclaimed';
    if (!inRoster) return 'off-roster';
    if (!reg.bound) return 'node-changed';
    return this.leads(k).length ? 'active' : 'lead-vacant';
  }

  private event(k: TeamKey, kind: string, actor: Actor, now: number, extra: { seat?: string; seat_id?: string; principal?: string; detail?: unknown } = {}): void {
    const node = currentNode(k.host);
    db.prepare('INSERT INTO team_events (host, team, kind, seat, seat_id, principal_id, detail, actor, actor_principal, at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(k.host, k.team, kind, extra.seat ?? '', extra.seat_id ?? '', extra.principal ?? '', extra.detail === undefined ? '' : JSON.stringify(extra.detail), actor.by.slice(0, 256), actor.principal, now, node?.peer_root ?? '', node?.key_fingerprint ?? '');
  }

  /**
   * 团队的留痕。currentNodeOnly：只给记在现在这个节点上的那几行（团队负责人看的口径——节点换过以后，新节点上的负责人看不到
   * 旧节点那段时间的认领、分配，里面有当时分到成员的人）；管理员、管理层看全部历史（审计），不传。
   * 加列之前的存量事件没有记节点：只在看全部历史时给
   */
  events(k: TeamKey, currentNodeOnly = false): { seq: number; kind: string; seat: string; seat_id: string; principal_id: string; detail: string; actor: string; actor_principal: string | null; at: number }[] {
    if (currentNodeOnly) return db.prepare(`SELECT seq, kind, seat, seat_id, principal_id, detail, actor, actor_principal, at FROM team_events e WHERE host = ? AND team = ? AND ${boundSql('e')} ORDER BY seq`).all(k.host, k.team) as never;
    return db.prepare('SELECT seq, kind, seat, seat_id, principal_id, detail, actor, actor_principal, at FROM team_events WHERE host = ? AND team = ? ORDER BY seq').all(k.host, k.team) as never;
  }

  /** 一个事务；外面已经开着事务（比如确认关系提议时把核对、改状态、落关系包在一起）就用保存点嵌进去 */
  private tx<T>(fn: () => T): T {
    if (db.isTransaction) {
      db.exec('SAVEPOINT team_tx');
      try { const r = fn(); db.exec('RELEASE team_tx'); return r; } catch (e) { try { db.exec('ROLLBACK TO team_tx'); db.exec('RELEASE team_tx'); } catch { /* 保存点已经不在了 */ } throw e; }
    }
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ } throw e; }
  }

  /** 校验单个领域或旧部门是否可挂接 */
  private targetAreaRefusal(areaId: string, areaOnly: boolean): TeamRefusal | null {
    const area = db.prepare('SELECT status FROM areas WHERE id = ?').get(areaId) as { status: string } | undefined;
    if (area?.status === 'retired') return refuse(409, 'area_retired', '不能认领到已撤的领域');
    if (!area && areaOnly) return refuse(404, 'area_not_found', '没有这个领域');
    if (!area && !db.prepare('SELECT 1 FROM departments WHERE id = ?').get(areaId)) return refuse(422, 'department_unknown', `部门 ${areaId} 不存在`);
    return null;
  }

  private resolveClaimArgs(target: string | readonly TeamAreaInput[], opts?: boolean | ClaimOpts): { ok: true; areas: NormalizedArea[]; areaOnly: boolean; leads: string[]; multiInput: boolean } | TeamRefusal {
    const areaOnly = typeof opts === 'boolean' ? opts : Boolean(opts?.areaOnly);
    const leads = typeof opts === 'object' && opts?.leads ? [...new Set(opts.leads)] : [];
    if (typeof target === 'string') return { ok: true, areas: [{ id: target, primary: true }], areaOnly, leads, multiInput: false };
    const norm = normalizeTeamAreas(target);
    if (!norm.ok) return norm;
    return { ok: true, areas: norm.areas, areaOnly, leads, multiInput: true };
  }

  /**
   * 计算本次认领生效的领域集合：
   *   · 显式传 areas 数组时按传入集合同步；
   *   · 兼容旧式单字符串（department / area）认领：团队在当前节点已认领时，仅切换主领域并保留现有协作领域（主领域未变则判 unchanged），
   *     避免旧客户端或历史待确认提议重放静默清掉协作领域。
   */
  private effectiveClaimAreas(k: TeamKey, parsed: { areas: NormalizedArea[]; multiInput: boolean }, claimed: boolean): NormalizedArea[] {
    if (parsed.multiInput || !claimed) return parsed.areas;
    const primaryId = parsed.areas[0].id;
    const keptCollab = this.attachedAreas(k)
      .filter((c) => !c.is_primary && c.area_id !== primaryId)
      .map((c) => ({ id: c.area_id, primary: false }));
    return [{ id: primaryId, primary: true }, ...keptCollab];
  }

  /** 认领并挂一个或多个领域（一主多协作），可一并指定多位负责人；兼容旧的单个 department/area 入参 */
  claimCheck(k: TeamKey, target: string | readonly TeamAreaInput[], opts: boolean | ClaimOpts = false): TeamRefusal | 'unchanged' | null {
    const parsed = this.resolveClaimArgs(target, opts);
    if (!parsed.ok) return parsed;
    if (!this.rosterTeams().has(tkey(k.host, k.team))) return refuse(404, 'team_not_in_roster', '名册里没有这个团队');
    for (const a of parsed.areas) {
      const bad = this.targetAreaRefusal(a.id, parsed.areaOnly);
      if (bad) return bad;
    }
    for (const principal of parsed.leads) {
      if (!this.personActive(principal)) return refuse(422, 'lead_not_person', `负责人要是启用的人，${principal} 不是`);
    }
    if (!currentNode(k.host)) return NODE_UNVERIFIED();
    const reg = this.registration(k);
    if (!claimedNow(reg)) return null;
    const wantAreas = this.effectiveClaimAreas(k, parsed, true);
    const curAreas = this.attachedAreas(k);
    const sameAreas = curAreas.length === wantAreas.length
      && curAreas.every((c, i) => c.area_id === wantAreas[i].id && c.is_primary === wantAreas[i].primary);
    const allLeadsPresent = parsed.leads.every((principal) =>
      !!db.prepare(`SELECT 1 FROM team_leads l WHERE host = ? AND team = ? AND principal_id = ? AND ended_at IS NULL AND ${boundSql('l')}`).get(k.host, k.team, principal));
    return sameAreas && allLeadsPresent ? 'unchanged' : null;
  }

  /** 指定负责人之前的核对：提议和直接指定用同一处。null 表示能指定；already 表示已经是 */
  leadCheck(k: TeamKey, principal: string): TeamRefusal | 'already' | null {
    if (!claimedNow(this.registration(k))) return refuse(409, 'team_not_claimed', '先认领团队、挂到部门上，再指定负责人');
    if (!currentNode(k.host)) return NODE_UNVERIFIED();
    if (!this.personActive(principal)) return refuse(422, 'lead_not_person', `负责人要是启用的人，${principal} 不是`);
    return db.prepare(`SELECT 1 FROM team_leads l WHERE host = ? AND team = ? AND principal_id = ? AND ended_at IS NULL AND ${boundSql('l')}`).get(k.host, k.team, principal) ? 'already' : null;
  }

  /** 认领并挂领域（一主多协作）与一并指定负责人，同一事务写入 */
  claim(k: TeamKey, target: string | readonly TeamAreaInput[], actor: Actor, now: number, opts: boolean | ClaimOpts = false): { ok: true; changed: boolean; leads_added?: string[] } | TeamRefusal {
    const parsed = this.resolveClaimArgs(target, opts);
    if (!parsed.ok) return parsed;
    const check = this.claimCheck(k, target, opts);
    if (check === 'unchanged') return { ok: true, changed: false, ...(parsed.leads.length ? { leads_added: [] } : {}) };
    if (check) return check;
    const reg = this.registration(k);
    const node = currentNode(k.host)!;
    const fresh = !claimedNow(reg); // 没认领过、退回过、或者认领记在旧节点上：这一次算新的认领
    const wantAreas = this.effectiveClaimAreas(k, parsed, !fresh);
    const primary = wantAreas.find((a) => a.primary)!;
    const by = actor.by.slice(0, 256);
    return this.tx(() => {
      // 记在旧节点上、还挂着的负责人、分配和领域：一起结束（原节点哪天用同样的根地址和公钥回来，也要重新认领、指定、分配）
      if (fresh) {
        db.prepare(`UPDATE team_leads SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL AND NOT ${boundSql('team_leads')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team);
        db.prepare(`UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL AND NOT ${boundSql('seat_assignments')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team);
        db.prepare(`UPDATE team_areas SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL AND NOT ${boundSql('team_areas')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team);
      }
      const prevAreas = fresh ? [] : this.attachedAreas(k);
      const areasChanged = fresh || prevAreas.length !== wantAreas.length
        || prevAreas.some((c, i) => c.area_id !== wantAreas[i].id || c.is_primary !== wantAreas[i].primary);
      db.prepare(`INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at, peer_root, key_fingerprint) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT (host, team) DO UPDATE SET department_id = excluded.department_id, claimed = 1,
          claimed_by = CASE WHEN ? THEN excluded.claimed_by ELSE teams.claimed_by END,
          claimed_at = CASE WHEN ? THEN excluded.claimed_at ELSE teams.claimed_at END, updated_at = excluded.updated_at,
          peer_root = excluded.peer_root, key_fingerprint = excluded.key_fingerprint`)
        .run(k.host, k.team, primary.id, by, now, now, node.peer_root, node.key_fingerprint, fresh ? 1 : 0, fresh ? 1 : 0);
      // 同步 team_areas：结束不再挂接的与旧节点上的行，更新主领域标记，补入新挂接的领域
      const wantIds = new Set(wantAreas.map((a) => a.id));
      const existingRows = db.prepare('SELECT id, area_id, is_primary, peer_root, key_fingerprint FROM team_areas WHERE host = ? AND team = ? AND ended_at IS NULL').all(k.host, k.team) as
        { id: number; area_id: string; is_primary: number; peer_root: string; key_fingerprint: string }[];
      const removedAreas: string[] = [];
      for (const row of existingRows) {
        const sameNode = row.peer_root === node.peer_root && row.key_fingerprint === node.key_fingerprint;
        if (!sameNode || !wantIds.has(row.area_id)) {
          db.prepare('UPDATE team_areas SET ended_at = ?, ended_by = ? WHERE id = ?').run(now, sameNode ? by : NODE_CHANGED_ACTOR, row.id);
          if (sameNode && !fresh) removedAreas.push(row.area_id);
        }
      }
      removedAreas.sort();
      db.prepare('UPDATE team_areas SET is_primary = 0 WHERE host = ? AND team = ? AND ended_at IS NULL AND area_id <> ?').run(k.host, k.team, primary.id);
      for (const a of wantAreas) {
        const cur = db.prepare('SELECT id FROM team_areas WHERE host = ? AND team = ? AND area_id = ? AND ended_at IS NULL').get(k.host, k.team, a.id) as { id: number } | undefined;
        if (cur) {
          db.prepare('UPDATE team_areas SET is_primary = ? WHERE id = ?').run(a.primary ? 1 : 0, cur.id);
        } else {
          db.prepare('INSERT INTO team_areas (host, team, area_id, is_primary, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(k.host, k.team, a.id, a.primary ? 1 : 0, by, now, node.peer_root, node.key_fingerprint);
        }
      }
      const addedLeads: string[] = [];
      for (const principal of parsed.leads) {
        const already = db.prepare(`SELECT 1 FROM team_leads l WHERE host = ? AND team = ? AND principal_id = ? AND ended_at IS NULL AND ${boundSql('l')}`).get(k.host, k.team, principal);
        if (already) continue;
        db.prepare(`UPDATE team_leads SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND principal_id = ? AND ended_at IS NULL AND NOT ${boundSql('team_leads')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team, principal);
        db.prepare('INSERT INTO team_leads (host, team, principal_id, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?)').run(k.host, k.team, principal, by, now, node.peer_root, node.key_fingerprint);
        addedLeads.push(principal);
      }
      if (areasChanged) {
        const detail: Record<string, unknown> = { department: primary.id, before: fresh ? null : reg!.department_id };
        if (wantAreas.length > 1) detail.areas = wantAreas;
        if (removedAreas.length) detail.removed = removedAreas;
        if (addedLeads.length) detail.leads = addedLeads;
        this.event(k, fresh ? 'claim' : 'department', actor, now, { detail });
      }
      for (const removedId of removedAreas) this.event(k, 'area-remove', actor, now, { detail: { area: removedId, via: 'claim' } });
      for (const principal of addedLeads) this.event(k, 'lead-add', actor, now, { principal });
      return { ok: true as const, changed: true, ...(parsed.leads.length ? { leads_added: addedLeads } : {}) };
    });
  }

  /** 添加一个协作领域前的核对（提议和直接添加共用） */
  addAreaCheck(k: TeamKey, areaId: string, areaOnly = false): TeamRefusal | 'already' | null {
    if (!AREA_ID_RE.test(areaId)) return refuse(400, 'area_invalid', '领域标识写法不对');
    if (!claimedNow(this.registration(k))) return refuse(409, 'team_not_claimed', '先认领团队，再添加协作领域');
    if (!currentNode(k.host)) return NODE_UNVERIFIED();
    const bad = this.targetAreaRefusal(areaId, areaOnly);
    if (bad) return bad;
    if (this.attachedAreas(k).some((a) => a.area_id === areaId)) return 'already';
    return null;
  }

  /** 给已认领团队添加一个协作领域（记 area-add 事件） */
  addArea(k: TeamKey, areaId: string, actor: Actor, now: number, areaOnly = false): { ok: true; added: boolean } | TeamRefusal {
    const check = this.addAreaCheck(k, areaId, areaOnly);
    if (check === 'already') return { ok: true, added: false };
    if (check) return check;
    const reg = this.registration(k)!;
    const node = currentNode(k.host)!;
    const by = actor.by.slice(0, 256);
    return this.tx(() => {
      this.ensurePrimaryAreaRowInTx(k, reg, node, now);
      db.prepare(`UPDATE team_areas SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND area_id = ? AND ended_at IS NULL AND NOT ${boundSql('team_areas')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team, areaId);
      db.prepare('INSERT INTO team_areas (host, team, area_id, is_primary, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, ?, 0, ?, ?, ?, ?)').run(k.host, k.team, areaId, by, now, node.peer_root, node.key_fingerprint);
      this.event(k, 'area-add', actor, now, { detail: { area: areaId } });
      return { ok: true as const, added: true };
    });
  }

  /** 移除已认领团队的协作领域：去掉最后一个领域被拒（409 last_area，需走 release）；主领域需先换主再移除 */
  removeArea(k: TeamKey, areaId: string, actor: Actor, now: number): { ok: true; removed: boolean } | TeamRefusal {
    if (!AREA_ID_RE.test(areaId)) return refuse(400, 'area_invalid', '领域标识写法不对');
    const reg = this.registration(k);
    if (!claimedNow(reg)) return refuse(409, 'team_not_claimed', '这个团队没有认领');
    const node = currentNode(k.host);
    if (!node) return NODE_UNVERIFIED();
    const attached = this.attachedAreas(k);
    const hit = attached.find((a) => a.area_id === areaId);
    if (!hit) return { ok: true, removed: false };
    if (attached.length <= 1) return refuse(409, 'last_area', '这是团队最后一个领域，去掉等于退回待认领：请走退回待认领（release）');
    if (hit.is_primary) return refuse(409, 'primary_area_cannot_remove', '主领域不能直接移除：请先将另一个协作领域设为主领域');
    const by = actor.by.slice(0, 256);
    return this.tx(() => {
      this.ensurePrimaryAreaRowInTx(k, reg, node, now);
      db.prepare('UPDATE team_areas SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND area_id = ? AND ended_at IS NULL').run(now, by, k.host, k.team, areaId);
      this.event(k, 'area-remove', actor, now, { detail: { area: areaId } });
      return { ok: true as const, removed: true };
    });
  }

  /** 切换团队的主领域（目标须已在挂；同步 teams.department_id 并记 area-primary 事件） */
  setPrimaryArea(k: TeamKey, areaId: string, actor: Actor, now: number): { ok: true; changed: boolean; before?: string } | TeamRefusal {
    if (!AREA_ID_RE.test(areaId)) return refuse(400, 'area_invalid', '领域标识写法不对');
    const reg = this.registration(k);
    if (!claimedNow(reg)) return refuse(409, 'team_not_claimed', '这个团队没有认领');
    const node = currentNode(k.host);
    if (!node) return NODE_UNVERIFIED();
    const attached = this.attachedAreas(k);
    const hit = attached.find((a) => a.area_id === areaId);
    if (!hit) return refuse(404, 'area_not_attached', `这个团队没有挂在领域 ${areaId} 上，先添加领域再设为主领域`);
    if (hit.is_primary) return { ok: true, changed: false };
    const prev = attached.find((a) => a.is_primary)?.area_id ?? reg.department_id;
    return this.tx(() => {
      this.ensurePrimaryAreaRowInTx(k, reg, node, now);
      db.prepare('UPDATE team_areas SET is_primary = 0 WHERE host = ? AND team = ? AND ended_at IS NULL AND is_primary = 1').run(k.host, k.team);
      db.prepare('UPDATE team_areas SET is_primary = 1 WHERE host = ? AND team = ? AND area_id = ? AND ended_at IS NULL').run(k.host, k.team, areaId);
      db.prepare('UPDATE teams SET department_id = ?, updated_at = ? WHERE host = ? AND team = ?').run(areaId, now, k.host, k.team);
      this.event(k, 'area-primary', actor, now, { detail: { area: areaId, before: prev } });
      return { ok: true as const, changed: true, before: prev };
    });
  }

  /** 退回待认领：另外指定的负责人、在挂领域结束，生效的分配收回 */
  release(k: TeamKey, actor: Actor, now: number): { ok: true; leads_ended: number; assignments_ended: number } | TeamRefusal {
    const reg = this.registration(k);
    if (!reg?.claimed) return refuse(409, 'team_not_claimed', '这个团队没有认领');
    return this.tx(() => {
      const leads = db.prepare('UPDATE team_leads SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL').run(now, actor.by.slice(0, 256), k.host, k.team).changes;
      const asg = db.prepare('UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL').run(now, actor.by.slice(0, 256), k.host, k.team).changes;
      db.prepare('UPDATE team_areas SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND ended_at IS NULL').run(now, actor.by.slice(0, 256), k.host, k.team);
      db.prepare("UPDATE teams SET claimed = 0, department_id = '', updated_at = ? WHERE host = ? AND team = ?").run(now, k.host, k.team);
      this.event(k, 'release', actor, now, { detail: { department: reg.department_id, leads_ended: Number(leads), assignments_ended: Number(asg) } });
      return { ok: true as const, leads_ended: Number(leads), assignments_ended: Number(asg) };
    });
  }

  addLead(k: TeamKey, principal: string, actor: Actor, now: number): { ok: true; added: boolean } | TeamRefusal {
    const check = this.leadCheck(k, principal);
    if (check === 'already') return { ok: true, added: false };
    if (check) return check;
    const node = currentNode(k.host)!;
    return this.tx(() => {
      // 记在旧节点上、已经不算数的同一人的那一行先结束（同一人在一个团队里只能有一行没结束的）
      db.prepare(`UPDATE team_leads SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND principal_id = ? AND ended_at IS NULL AND NOT ${boundSql('team_leads')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team, principal);
      db.prepare('INSERT INTO team_leads (host, team, principal_id, added_by, added_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?)').run(k.host, k.team, principal, actor.by.slice(0, 256), now, node.peer_root, node.key_fingerprint);
      this.event(k, 'lead-add', actor, now, { principal });
      return { ok: true as const, added: true };
    });
  }

  removeLead(k: TeamKey, principal: string, actor: Actor, now: number): { ok: true; removed: boolean } | TeamRefusal {
    const row = db.prepare('SELECT id FROM team_leads WHERE host = ? AND team = ? AND principal_id = ? AND ended_at IS NULL').get(k.host, k.team, principal) as { id: number } | undefined;
    if (!row) {
      const derived = this.leads(k).find((l) => l.principal === principal);
      if (derived?.source === 'department') return refuse(409, 'lead_from_department', '这位是所挂部门的负责人，跟着部门走：换部门负责人，或者把团队挂到别的部门');
      if (derived?.source === 'area') return refuse(409, 'lead_from_area', '这位是所挂领域的负责人，跟着领域的负责人授予走：在领域上收回授予，或者把团队挂到别的领域');
      return { ok: true, removed: false };
    }
    if (this.leads(k, { withoutExplicit: principal }).length === 0) return refuse(409, 'last_lead', '这是团队最后一个负责人，不能直接移除：先另加一个，或者把团队退回待认领');
    return this.tx(() => {
      db.prepare('UPDATE team_leads SET ended_at = ?, ended_by = ? WHERE id = ?').run(now, actor.by.slice(0, 256), row.id);
      this.event(k, 'lead-remove', actor, now, { principal });
      return { ok: true as const, removed: true };
    });
  }

  // ---------- 分配 ----------

  /** 这个席位现在生效的分配（记下的节点就是现在的节点）；没有为 null */
  private activeAssignment(k: SeatKey): AssignRow | null {
    const r = k.seat_id
      ? db.prepare(`SELECT * FROM seat_assignments a WHERE host = ? AND seat_id = ? AND ended_at IS NULL AND ${boundSql('a')}`).get(k.host, k.seat_id)
      : db.prepare(`SELECT * FROM seat_assignments a WHERE host = ? AND team = ? AND seat = ? AND seat_id = '' AND ended_at IS NULL AND ${boundSql('a')}`).get(k.host, k.team, k.seat);
    return (r as AssignRow | undefined) ?? null;
  }

  /** The principal must own the current marked assignment. */
  assistantAssignment(principal: string, seat: SeatKey): number | null {
    const assignment = this.activeAssignment(seat);
    return this.assistantMarkEnabled() && assignment?.assistant === 1 && assignment.principal_id === principal &&
      assignment.team === seat.team && this.personActive(principal) ? assignment.id : null;
  }

  /** 这个席位上记在旧节点上、已经不算数、还没结束的分配：先结束掉（同一席位只能有一行没结束的） */
  private endStaleAssignment(k: SeatKey, now: number): void {
    if (k.seat_id) db.prepare(`UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE host = ? AND seat_id = ? AND ended_at IS NULL AND NOT ${boundSql('seat_assignments')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.seat_id);
    else db.prepare(`UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE host = ? AND team = ? AND seat = ? AND seat_id = '' AND ended_at IS NULL AND NOT ${boundSql('seat_assignments')}`).run(now, NODE_CHANGED_ACTOR, k.host, k.team, k.seat);
  }

  assign(k: SeatKey, principal: string, actor: Actor, now: number): { ok: true; id: number } | TeamRefusal {
    if (!claimedNow(this.registration(k))) return refuse(409, 'team_not_claimed', '团队还没认领，不能分配成员');
    const node = currentNode(k.host);
    if (!node) return NODE_UNVERIFIED();
    const seat = this.rosterSeat(k);
    if (!seat) return refuse(404, 'seat_not_in_roster', '名册里这个团队下没有这个席位');
    if (seat.role === 'router') return refuse(422, 'router_not_assignable', '总工不分配给员工，只对负责人');
    if (!this.personActive(principal)) return refuse(422, 'assignee_not_person', `只分给启用的人，${principal} 不是`);
    const key: SeatKey = { host: k.host, team: k.team, seat: seat.seat, seat_id: seat.seat_id };
    const cur = this.activeAssignment(key);
    if (cur) return refuse(409, 'seat_assigned', `这个成员已经分给 ${cur.principal_id}，先收回再分`);
    return this.tx(() => {
      this.endStaleAssignment(key, now);
      const id = Number(db.prepare('INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(key.host, key.team, key.seat, key.seat_id, principal, actor.by.slice(0, 256), now, node.peer_root, node.key_fingerprint).lastInsertRowid);
      this.event(key, 'assign', actor, now, { seat: key.seat, seat_id: key.seat_id, principal });
      return { ok: true as const, id };
    });
  }

  unassign(k: SeatKey, actor: Actor, now: number): { ok: true; removed: boolean } | TeamRefusal {
    const seat = this.rosterSeat(k);
    const key: SeatKey = seat ? { host: k.host, team: k.team, seat: seat.seat, seat_id: seat.seat_id } : k;
    const cur = this.activeAssignment(key);
    // 生效的分配要属于这个团队：seat_id 按节点认，团队另外核
    if (cur && (cur.host !== k.host || cur.team !== k.team)) return refuse(404, 'seat_not_in_team', '这个团队下没有这个席位的分配');
    // 名册里这个团队下没有这个席位、也没有它的分配：不当成「已经收回了」
    if (!cur && !seat) return refuse(404, 'seat_not_in_team', '这个团队下没有这个席位');
    if (!cur) return { ok: true, removed: false };
    return this.tx(() => {
      db.prepare('UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE id = ?').run(now, actor.by.slice(0, 256), cur.id);
      this.event(key, 'unassign', actor, now, { seat: key.seat, seat_id: key.seat_id, principal: cur.principal_id });
      return { ok: true as const, removed: true };
    });
  }

  /**
   * 改派：一个事务里结束这个成员现在的分配、分给 principal（团队页「改派」一步办完，不会停在团队公用）。
   * 检查和 assign 一样；现在没人分着就等同于分配；改给现在的人回 changed=false、什么都不写。
   * 留痕照旧是一条 unassign 加一条 assign（team_events.kind 不加新值），两条的 detail 都带 { reassign: true, from, to }。
   */
  reassign(k: SeatKey, principal: string, actor: Actor, now: number): { ok: true; changed: boolean; id: number | null; from: string | null } | TeamRefusal {
    if (!claimedNow(this.registration(k))) return refuse(409, 'team_not_claimed', '团队还没认领，不能分配成员');
    const node = currentNode(k.host);
    if (!node) return NODE_UNVERIFIED();
    const seat = this.rosterSeat(k);
    if (!seat) return refuse(404, 'seat_not_in_roster', '名册里这个团队下没有这个席位');
    if (seat.role === 'router') return refuse(422, 'router_not_assignable', '总工不分配给员工，只对负责人');
    if (!this.personActive(principal)) return refuse(422, 'assignee_not_person', `只分给启用的人，${principal} 不是`);
    const key: SeatKey = { host: k.host, team: k.team, seat: seat.seat, seat_id: seat.seat_id };
    const cur = this.activeAssignment(key);
    // 生效的分配要属于这个团队：seat_id 按节点认，团队另外核（和 unassign 一样）
    if (cur && (cur.host !== k.host || cur.team !== k.team)) return refuse(404, 'seat_not_in_team', '这个团队下没有这个席位的分配');
    if (cur && cur.principal_id === principal) return { ok: true, changed: false, id: cur.id, from: principal };
    const from = cur ? cur.principal_id : null;
    const detail = { reassign: true, from, to: principal };
    return this.tx(() => {
      if (cur) {
        db.prepare('UPDATE seat_assignments SET ended_at = ?, ended_by = ? WHERE id = ?').run(now, actor.by.slice(0, 256), cur.id);
        this.event(key, 'unassign', actor, now, { seat: key.seat, seat_id: key.seat_id, principal: cur.principal_id, detail });
      }
      this.endStaleAssignment(key, now);
      const id = Number(db.prepare('INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(key.host, key.team, key.seat, key.seat_id, principal, actor.by.slice(0, 256), now, node.peer_root, node.key_fingerprint).lastInsertRowid);
      this.event(key, 'assign', actor, now, { seat: key.seat, seat_id: key.seat_id, principal, detail });
      return { ok: true as const, changed: true, id, from };
    });
  }

  /**
   * #1107 首片：在已生效的席位分配上设置或取消「个人助理」标记（不新建身份/令牌，不授额外权限）。
   * 规则：
   *   · 团队须在当前已核节点上已认领，席位在名册中且非总工，且存在归属本团队的生效分配（默认未标记，不自动补绑）；
   *   · 同一人在同一节点最多一个生效助理标记（应用层校验 + 数据库部分唯一索引兜底），第二个同节点标记拒 409；
   *   · 一旦收回（unassign）、改派（reassign）、退回（release）或节点变更，旧分配行结束或失效，旧标记即刻失效且不随席位继承。
   */
  setAssistant(k: SeatKey, assistant: boolean, actor: Actor, now: number): { ok: true; changed: boolean; assistant: boolean; assignment_id: number; principal: string } | TeamRefusal {
    if (!claimedNow(this.registration(k))) return refuse(409, 'team_not_claimed', '团队还没认领，不能标记助理');
    const node = currentNode(k.host);
    if (!node) return NODE_UNVERIFIED();
    const seat = this.rosterSeat(k);
    if (!seat) return refuse(404, 'seat_not_in_roster', '名册里这个团队下没有这个席位');
    if (seat.role === 'router') return refuse(422, 'router_not_assignable', '总工不能标为个人助理');
    const key: SeatKey = { host: k.host, team: k.team, seat: seat.seat, seat_id: seat.seat_id };
    const cur = this.activeAssignment(key);
    if (cur && (cur.host !== k.host || cur.team !== k.team)) return refuse(404, 'seat_not_in_team', '这个团队下没有这个席位的分配');
    if (!cur) return refuse(409, 'seat_not_assigned', '这个席位还没有分配给员工，不能标记助理');
    if (assistant && !this.personActive(cur.principal_id)) return refuse(422, 'assignee_not_person', `只有启用的员工才能标记助理，${cur.principal_id} 不是`);
    const currentlyMarked = Number(cur.assistant) === 1;
    if (currentlyMarked === assistant) {
      return { ok: true, changed: false, assistant, assignment_id: cur.id, principal: cur.principal_id };
    }
    const by = actor.by.slice(0, 256);
    try {
      return this.tx(() => {
        if (assistant) {
          // 记在旧节点上、已经不算数的同一人同节点助理分配先结束（与 addLead / endStaleAssignment 一致）
          db.prepare(`UPDATE seat_assignments SET ended_at = ?, ended_by = ?
            WHERE principal_id = ? AND host = ? AND ended_at IS NULL AND assistant = 1 AND NOT ${boundSql('seat_assignments')}`)
            .run(now, NODE_CHANGED_ACTOR, cur.principal_id, key.host);
          const dup = db.prepare(`SELECT id, team, seat, seat_id FROM seat_assignments a
            WHERE principal_id = ? AND host = ? AND ended_at IS NULL AND assistant = 1 AND id <> ? AND ${boundSql('a')}`)
            .get(cur.principal_id, key.host, cur.id) as { id: number; team: string; seat: string; seat_id: string } | undefined;
          if (dup) {
            return refuse(409, 'assistant_already_marked', '这位员工在这个节点上已有标记为助理的席位，每人每节点最多一个；先取消原标记再设');
          }
        }
        const updated = db.prepare('UPDATE seat_assignments SET assistant = ?, assistant_marked_by = ?, assistant_marked_at = ? WHERE id = ? AND ended_at IS NULL')
          .run(assistant ? 1 : 0, by, now, cur.id).changes;
        if (Number(updated) === 0) return refuse(409, 'seat_not_assigned', '这个席位的分配已经结束，不能标记助理');
        this.event(key, assistant ? 'assistant-mark' : 'assistant-unmark', actor, now, {
          seat: key.seat, seat_id: key.seat_id, principal: cur.principal_id,
          detail: { assignment_id: cur.id, assistant },
        });
        return { ok: true as const, changed: true, assistant, assignment_id: cur.id, principal: cur.principal_id };
      });
    } catch (error) {
      if (String(error).includes('UNIQUE constraint failed')) {
        return refuse(409, 'assistant_already_marked', '这位员工在这个节点上已有标记为助理的席位，每人每节点最多一个；先取消原标记再设');
      }
      throw error;
    }
  }

  /**
   * 节点的两样：名字（名册报上来的节点根地址，对到对端登记表里登记的名字；没登记、没名字为 null，页面不显示节点标识），
   * 和最近一次成功收下这个节点名册的时间（a2a_roster_nodes.received_at，和 GET /api/a2a/teams 同一个来源，统一成 ISO 时刻；没收过为 null）
   */
  nodeInfo(host: string): { node_name: string | null; roster_received_at: string | null } {
    const r = db.prepare(`SELECT r.received_at AS received_at, COALESCE(p.name, '') AS name FROM ${LISTED_ROSTERS_SQL} r LEFT JOIN a2a_peers p ON p.root_url = r.peer_root WHERE r.host = ?`).get(host) as { received_at: string; name: string } | undefined;
    return { node_name: r?.name ? r.name : null, roster_received_at: r?.received_at ? isoTime(r.received_at) : null };
  }

  /** 那时这个成员归谁（at 毫秒，含起点、不含终点）；没分配为 null */
  ownerAt(k: SeatKey, at: number): string | null {
    const r = (k.seat_id
      ? db.prepare(`SELECT principal_id FROM seat_assignments a WHERE host = ? AND seat_id = ? AND assigned_at <= ? AND (ended_at IS NULL OR ended_at > ?) AND ${boundSql('a')} ORDER BY assigned_at DESC, id DESC LIMIT 1`).get(k.host, k.seat_id, at, at)
      : db.prepare(`SELECT principal_id FROM seat_assignments a WHERE host = ? AND team = ? AND seat = ? AND seat_id = '' AND assigned_at <= ? AND (ended_at IS NULL OR ended_at > ?) AND ${boundSql('a')} ORDER BY assigned_at DESC, id DESC LIMIT 1`).get(k.host, k.team, k.seat, at, at)) as { principal_id: string } | undefined;
    return r?.principal_id ?? null;
  }

  /**
   * 一批「席位、时间点」各自那时归谁（阶段八「我的 AI 员工手上的」视角用，逐条调 ownerAt 太慢）。
   * 一次把涉及的节点上的分配全取出来，在内存里逐点匹配；口径和 ownerAt 一样：含起点、不含终点，seat_id 优先。
   * 返回和输入一一对应，没分配为 null。
   */
  ownersAt(points: readonly { key: SeatKey; at: number }[]): (string | null)[] {
    if (!points.length) return [];
    const hosts = [...new Set(points.map((p) => p.key.host))];
    const rows: AssignRow[] = [];
    const q = db.prepare(`SELECT * FROM seat_assignments a WHERE host = ? AND ${boundSql('a')} ORDER BY assigned_at DESC, id DESC`);
    for (const h of hosts) rows.push(...(q.all(h) as AssignRow[]));
    return points.map(({ key, at }) => {
      const hit = rows.find((r) => sameSeat(r, key) && r.assigned_at <= at && (r.ended_at === null || r.ended_at > at));
      return hit?.principal_id ?? null;
    });
  }

  /**
   * 这个人各段分配：(席位, 起, 止)；止为 null 表示还在。带 range 时只给和 [from, to) 有交集的段。按起点排序。
   */
  assignmentHistory(principal: string, range: { from?: number; to?: number } = {}): { host: string; team: string; seat: string; seat_id: string; from: number; to: number | null }[] {
    const rows = db.prepare(`SELECT host, team, seat, seat_id, assigned_at, ended_at FROM seat_assignments a WHERE principal_id = ? AND ${boundSql('a')} ORDER BY assigned_at, id`).all(principal) as AssignRow[];
    return rows
      .filter((r) => (range.to === undefined || r.assigned_at < range.to) && (range.from === undefined || r.ended_at === null || r.ended_at > range.from))
      .map((r) => ({ host: r.host, team: r.team, seat: r.seat, seat_id: r.seat_id, from: r.assigned_at, to: r.ended_at }));
  }

  /** 这个人现在被分到的成员 */
  assignedTo(principal: string): AssignRow[] {
    return db.prepare(`SELECT * FROM seat_assignments a WHERE principal_id = ? AND ended_at IS NULL AND ${boundSql('a')} ORDER BY assigned_at, id`).all(principal) as AssignRow[];
  }

  /** #1107 B：这个团队当前生效分配里标了助理的席位（团队页只给有分配权的人带出，见 GET /api/teams） */
  assistantSeats(k: TeamKey): { seat: string; seat_id: string }[] {
    return db.prepare(`SELECT seat, seat_id FROM seat_assignments a WHERE host = ? AND team = ? AND ended_at IS NULL AND assistant = 1 AND ${boundSql('a')}`)
      .all(k.host, k.team) as { seat: string; seat_id: string }[];
  }

  /** 这个人另外被指定为负责人的团队（不含经部门推出来的） */
  explicitLeadOf(principal: string): TeamKey[] {
    return db.prepare(`SELECT DISTINCT host, team FROM team_leads l WHERE principal_id = ? AND ended_at IS NULL AND ${boundSql('l')}`).all(principal) as TeamKey[];
  }

  // ---------- 关系函数（team-relation.ts）用的几个查询 ----------

  /** 部门的标识和名称；没有为 null */
  department(id: string): { id: string; name: string } | null {
    return (db.prepare('SELECT id, name FROM departments WHERE id = ?').get(id) as { id: string; name: string } | undefined) ?? null;
  }
  /** 这个人对这个部门：是不是成员、是不是负责人（字段写着他、并且持有这个部门的拍板授予）、是不是只有字段（待属主放行）。部门不存在都是 false */
  departmentRole(principal: string, departmentId: string): { member: boolean; lead: boolean; leadPending: boolean } {
    const d = db.prepare('SELECT lead_principal FROM departments WHERE id = ?').get(departmentId) as { lead_principal: string } | undefined;
    if (!d) return { member: false, lead: false, leadPending: false };
    const field = d.lead_principal === principal;
    const granted = field && leadGrantActive(principal, departmentId);
    return { member: !!db.prepare('SELECT 1 FROM department_members WHERE department_id = ? AND principal_id = ?').get(departmentId, principal), lead: granted, leadPending: field && !granted && !leadSupersededByArea(principal, departmentId) };
  }
  /** 主体的显示名（没有为空串） */
  nameOf(principal: string): string {
    return this.displayName(principal);
  }

  // ---------- 读：合好的团队视图 ----------

  /** 全部团队（名册里的，加上认领过但已不在名册的），带状态、部门、负责人、总工、成员 */
  allViews(): TeamView[] {
    const roster = this.rosterTeams();
    const regs = db.prepare(`SELECT host, team, department_id, claimed, claimed_by, claimed_at, ${boundSql('t')} AS bound FROM teams t`).all() as Reg[];
    const keys = new Map<string, TeamKey>();
    for (const t of roster.values()) keys.set(tkey(t.host, t.team), { host: t.host, team: t.team });
    for (const r of regs) if (r.claimed) keys.set(tkey(r.host, r.team), { host: r.host, team: r.team });
    const deptName = new Map((db.prepare('SELECT id, name FROM departments').all() as { id: string; name: string }[]).map((d) => [d.id, d.name]));
    const areaById = new Map((db.prepare('SELECT id, name, status FROM areas').all() as NonNullable<TeamView['area']>[]).map((area) => [area.id, area]));
    const labels = new Map(rosterTeamLabels().map((row) => [tkey(row.host, row.team), row.label]));
    const out: TeamView[] = [];
    for (const [k, key] of keys) {
      const reg = regs.find((r) => r.host === key.host && r.team === key.team);
      const rt = roster.get(k);
      const members: Member[] = (rt?.seats ?? []).map((s) => {
        const a = this.activeAssignment({ host: key.host, team: key.team, seat: s.seat, seat_id: s.seat_id });
        return {
          seat: s.seat, seat_id: s.seat_id, name: s.name, role: s.role, online: s.online, router: s.role === 'router',
          assigned_to: a ? { principal: a.principal_id, display_name: this.displayName(a.principal_id) } : null,
          active_items: s.active, queued: s.queued,
        };
      });
      const attached = this.attachedAreas(key);
      const teamAreas: TeamArea[] = attached.map((a) => {
        const info = areaById.get(a.area_id);
        return {
          id: a.area_id,
          name: info?.name ?? deptName.get(a.area_id) ?? '',
          primary: a.is_primary,
          ...(info ? { status: info.status } : {}),
        };
      });
      const primaryArea = teamAreas.find((a) => a.primary) ?? teamAreas[0] ?? null;
      out.push({
        host: key.host, team: key.team, name: labels.get(k) ?? teamName(key.team), status: this.status(key, !!rt), in_roster: !!rt,
        department: primaryArea ? { id: primaryArea.id, name: deptName.get(primaryArea.id) ?? primaryArea.name } : null,
        ...(primaryArea && areaById.has(primaryArea.id) ? { area: areaById.get(primaryArea.id) } : {}),
        areas: teamAreas,
        leads: this.leads(key), router: members.find((m) => m.router) ?? null, members: members.filter((m) => !m.router),
        lead_pending_grant: this.deptLeadPending(key), ...this.rosterStaleness(key.host),
      });
    }
    return out.sort((a, b) => (a.host + a.team).localeCompare(b.host + b.team));
  }

  /**
   * 要人拍板的团队（「等你拍板」的聚合在读时调这个，不另写判断）：待认领、负责人缺位、不在名册。
   * 和团队页同一个推导（allViews → status），正常的不出现。按 host、team 排序。
   */
  /** #1107 首片回退开关（WM_ASSISTANT_SEAT_MARK，缺省开）：停用时拒绝新标记读写、读面不返回 assistant */
  private assistantMarkOn = true;
  setAssistantMarkEnabled(on: boolean): void { this.assistantMarkOn = on; }
  assistantMarkEnabled(): boolean { return this.assistantMarkOn; }

  /** 名册多久没更新算停推（毫秒）：启动时由 index.ts 按 WM_ROSTER_STALE_MINUTES 设一次 */
  private rosterStaleMs = 60 * 60_000;
  setRosterStaleMs(ms: number): void { this.rosterStaleMs = ms; }
  rosterStaleMinutes(): number { return Math.round(this.rosterStaleMs / 60_000); }

  /** 名册停推的判断（只这一处）：最近一次收到的时间超过阈值。团队页的 roster_stale 和「等你拍板」的名册停推都用它 */
  private staleBy(receivedAt: string, now: number): number | null {
    const t = Date.parse(isoTime(receivedAt));
    return Number.isFinite(t) && now - t > this.rosterStaleMs ? Math.floor((now - t) / 60_000) : null;
  }

  /** 一个节点的名册停推了没有、停了多少分钟（从最近一次收到算起）；没收过名册的节点不算停推 */
  rosterStaleness(host: string, now = Date.now()): { roster_stale: boolean; roster_stale_for_minutes: number | null } {
    const r = db.prepare(`SELECT received_at FROM ${LISTED_ROSTERS_SQL} r WHERE host = ?`).get(host) as { received_at: string } | undefined;
    const m = r ? this.staleBy(r.received_at, now) : null;
    return { roster_stale: m !== null, roster_stale_for_minutes: m };
  }

  /** 超过阈值没更新名册的节点：节点标识、名字、最近收到的时间（页面不显示节点标识，用名字） */
  staleRosters(now = Date.now()): { host: string; node_name: string | null; roster_received_at: string }[] {
    return (db.prepare(`SELECT host, received_at FROM ${LISTED_ROSTERS_SQL} r ORDER BY host`).all() as { host: string; received_at: string }[])
      .filter((r) => this.staleBy(r.received_at, now) !== null)
      .map((r) => ({ host: r.host, node_name: this.nodeInfo(r.host).node_name, roster_received_at: isoTime(r.received_at) }));
  }

  /**
   * 记在旧节点上、现在不算数、却还挂着的归属（认领着的团队、没结束的负责人、没结束的分配），按团队归拢：「等你拍板」给管理层列出来，
   * 要人重新认领、指定、分配（重新做的时候旧的那几行自动结束）。存量回填不上的也在这里
   */
  staleBindings(): { host: string; team: string; claim: boolean; leads: number; assignments: number }[] {
    const out = new Map<string, { host: string; team: string; claim: boolean; leads: number; assignments: number }>();
    const at = (host: string, team: string) => { const k = tkey(host, team); let v = out.get(k); if (!v) { v = { host, team, claim: false, leads: 0, assignments: 0 }; out.set(k, v); } return v; };
    for (const r of db.prepare(`SELECT host, team FROM teams t WHERE claimed = 1 AND NOT ${boundSql('t')}`).all() as TeamKey[]) at(r.host, r.team).claim = true;
    for (const r of db.prepare(`SELECT host, team, COUNT(*) AS n FROM team_leads l WHERE ended_at IS NULL AND NOT ${boundSql('l')} GROUP BY host, team`).all() as (TeamKey & { n: number })[]) at(r.host, r.team).leads = Number(r.n);
    for (const r of db.prepare(`SELECT host, team, COUNT(*) AS n FROM seat_assignments a WHERE ended_at IS NULL AND NOT ${boundSql('a')} GROUP BY host, team`).all() as (TeamKey & { n: number })[]) at(r.host, r.team).assignments = Number(r.n);
    return [...out.values()].sort((a, b) => (a.host + a.team).localeCompare(b.host + b.team));
  }

  needingAttention(): { host: string; team: string; status: Exclude<TeamStatus, 'active'>; department: { id: string; name: string } | null; leads: Lead[] }[] {
    return this.allViews().filter((t) => t.status !== 'active')
      .map((t) => ({ host: t.host, team: t.team, status: t.status as Exclude<TeamStatus, 'active'>, department: t.department, leads: t.leads }));
  }
}
