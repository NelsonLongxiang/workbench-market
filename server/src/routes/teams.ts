/**
 * 团队与分配的接口（规范 14 第 1 步）。不改任何现有行为：过目还归管理员，安排还是只交给团队。
 *
 *   GET  /api/teams                  团队页：部门 → 团队（状态、负责人、总工）→ 成员（分配给谁、在办几件）；待认领的单列（只给管理员）。
 *                                    按看的人的可见范围在服务端裁好，页面只渲染。名册部分取自节点名册（services/a2a-roster.ts）。
 *   GET  /api/teams/mine             「我的 AI 员工」：分配给我的成员；我是负责人的，加上我的团队和它的总工。
 *   GET  /api/teams/events?host&team 团队的变更记录（认领、换部门、负责人增减、分配、收回），带显示名；动手的人的内部标识（actor）只给管理员。管理员、管理层、这个团队的负责人能看；
 *                                    别人（和不存在的团队）一律 404 team_not_found，不说有没有这个团队。
 *   GET  /api/teams/assignments?principal&from&to  某人各段分配（哪个席位、从什么时候到什么时候）。本人、管理员、管理层看全部；
 *                                    团队负责人只看自己负责的团队里的那几段；什么都看不到的（和不存在的人）一律 404 principal_not_found。
 *   POST /api/teams/claim            认领团队并挂部门（已认领的就是换部门）。管理员发起；属主、管理层直接生效，
 *                                    别的管理员只记成提议（202，规范 14「关系由谁说了算」），由管理层或接收部门的负责人在 /api/relations 确认。
 *   POST /api/teams/release          退回待认领。管理员。
 *   POST /api/teams/leads            另外指定一个负责人。管理员发起；带拍板，属主直接生效，别的管理员只记成提议（202），属主确认。
 *   POST /api/teams/leads/remove     移除负责人（最后一个不能直接移除，409）。管理员。
 *   POST /api/teams/assign           把成员分配给员工。这个团队的负责人，或者管理层（本机命令行也行）；系统管理员、管理口令不能代办。
 *   POST /api/teams/unassign         收回。同上。
 *   POST /api/teams/reassign         改派：一个事务里收回并分给另一个人（现在没人分着就等同于分配；改给同一个人回 changed=false）。同上。
 *   POST /api/teams/assistant        #1107 首片：在已有生效分配上标记或取消「个人助理」（默认未标记、每人每节点至多一个；受 WM_ASSISTANT_SEAT_MARK 开关保护，off 回 404）。同上。
 *
 * 谁能看到哪些团队（读）：
 *   · 管理员（口令或管理员登录，同源）、本机命令行：全部，包括待认领的；
 *   · 持有管理层（或属主）授予的人：全部认领了的；
 *   · 别的登录的人：自己所在部门（成员或负责人）的团队、自己是负责人的团队、有成员分给自己的团队。
 * 读接口只给团队、人和计数，不带事项内容。
 *
 * 页面只渲染、不自己判：GET /api/teams 顶层带 can（认领、退回、增减负责人、管部门，都是管理面），
 * 每个团队带 can_assign / assign_denied_text（和分配、收回接口用同一处判断 assignRefusal），
 * can_assign 为真的团队带 assignable：可以分给谁（所挂部门的成员和负责人、这个团队的负责人，启用的人）；
 * 成员上另带 assistant: true（#1107 B：当前分配标了个人助理；WM_ASSISTANT_SEAT_MARK 关闭时不带）。
 * 每个团队（含待认领的）带 node_name：节点在对端登记表里的名字，没有为 null；roster_received_at：最近一次收下这个节点名册的时间。
 * 顶层 roster_stale_minutes 是名册停推的阈值；每个团队带 roster_stale（这个节点的名册停推了没有）、roster_stale_for_minutes（停推时离最近一次收到多少分钟），
 * 和「等你拍板」的名册停推同一个判断（TeamService 的 staleBy）。
 * 每个团队带 lead_pending_grant：所挂部门上写着负责人、但他没有这个部门拍板授予的（待属主放行）——他不算负责人，不带任何权力，页面写「负责人（待属主放行权限）」。
 *
 * 分配、收回由「这个人是不是这个团队的负责人」判，是按对象的范围（统一判定还不认，L13），路由声明「状态码不代表授权」；
 * 写请求总门对这两条放行（index.ts 的 REMOTE_ALLOW_PREFIX），认人、同源、负责人在这里判。认领、负责人的增减是管理面，照写请求总门和管理员门。
 * 每一步在 team_events 里留痕，并写一行日志（谁、做了什么、哪个团队）。
 */
import { actorPrincipal, requestPerson } from '../request-person.ts';
import type { SeatSessionService } from '../services/seat-sessions.ts';
import { parseConversationDecision } from '../services/conversation-work-decisions.ts';
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { browserMarked, rawLoopback } from '../surfaces.ts';
import { HttpError } from '../errors.ts';
import { identity } from '../identity.ts';
import type { PrincipalService } from '../services/principal.ts';
import type { GrantService } from '../services/grant.ts';
import type { AreaService } from '../services/area.ts';
import type { DepartmentService } from '../services/department.ts';
import { AREA_ID_RE, HOST_RE, SEAT_ID_RE, SEAT_RE, TEAM_RE, normalizeTeamAreas, sameSeat, type Actor, type NormalizedArea, type SeatKey, type TeamAreaInput, type TeamKey, type TeamRefusal, type TeamService, type TeamView } from '../services/team.ts';
import { orgWideManagement, teamName, teamVisibleTo } from '../team-relation.ts';
import { CONFIRM_BY, parseClaimPayload, type RelationProposalService } from '../services/relation-proposal.ts';

export type TeamRouteDeps = {
  markAdmin: (req: express.Request) => Promise<void>;
  adminGuard: (req: express.Request, res: express.Response) => boolean;
  adminHeaderOk: (req: express.Request) => boolean;
  adminActor: (req: express.Request) => string;
  crossOriginDenied: (req: express.Request) => boolean;
};

const teams = () => svc<TeamService>('teams');
const principals = () => svc<PrincipalService>('principals');
const grants = () => svc<GrantService>('grants');
const departments = () => svc<DepartmentService>('departments');
const areasSvc = () => svc<AreaService>('areas');
const proposals = () => svc<RelationProposalService>('relationProposals');
const PRINCIPAL_RE = /^[a-z]+:[\x21-\x7e]{1,150}$/;
const LEAD_DECIDES = '按团队的负责人判：负责人是按对象的范围，统一判定还不认（L13），由团队这个域自己判';
const HISTORY_BY_RELATION = '按关系判：管理员、管理层看全部，团队负责人看自己的团队，本人看自己的分配（按对象的范围，统一判定还不认，L13）；读不到的按不存在回';
const ACTOR_NAME: Record<string, string> = { cli: '本机命令行', 'admin-token': '管理员（口令）' };

type Viewer = { kind: 'admin'; by: string; principal: string | null } | { kind: 'person'; principal: string; management: boolean };

function str(v: unknown, name: string, re: RegExp, max = 200): string {
  if (typeof v !== 'string' || v.length > max || !re.test(v)) throw new HttpError(400, `${name} 写法不对`, { code: `${name}_invalid` });
  return v;
}
function teamKeyOf(b: Record<string, unknown>): TeamKey {
  return { host: str(b.host, 'host', HOST_RE), team: str(b.team ?? '', 'team', TEAM_RE) };
}
function seatKeyOf(b: Record<string, unknown>): SeatKey {
  return { ...teamKeyOf(b), seat: str(b.seat, 'seat', SEAT_RE), seat_id: str(b.seat_id ?? '', 'seat_id', SEAT_ID_RE, 64) };
}
const bodyOf = (req: express.Request): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

export function registerTeamRoutes(app: HttpService, deps: TeamRouteDeps): void {
  const route = (fn: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler =>
    (req, res, next) => { fn(req, res).catch(next); };
  const refused = (res: express.Response, r: TeamRefusal) => res.status(r.http).json({ error: r.code, message: r.message });
  const logged = (event: string, k: TeamKey, fields: Record<string, unknown>, by: string) =>
    console.log(JSON.stringify({ source: 'teams', event, host: k.host, team: k.team, ...fields, by, at: new Date().toISOString() }));

  /** 认人：管理员（同源）或本机命令行 → admin；登录的人（主体启用）→ person。不过就已经写好应答，返回 null */
  async function viewer(req: express.Request, res: express.Response): Promise<Viewer | null> {
    res.set('Cache-Control', 'private, no-store');
    if (!browserMarked(req) && rawLoopback(req)) return { kind: 'admin', by: 'cli', principal: null };
    if (deps.crossOriginDenied(req)) { res.status(403).json({ error: 'teams_cross_origin_denied' }); return null; }
    await deps.markAdmin(req);
    const admin = deps.adminHeaderOk(req);
    const cookie = String(req.headers.cookie ?? '');
    const who = cookie ? await identity().resolveViewer(cookie) : null;
    const bound = who && who.ok ? (principals().principalOf(identity().providerName() ?? '', who.viewer.login) ?? who.viewer.sub) : null;
    if (admin) return { kind: 'admin', by: deps.adminActor(req), principal: bound };
    if (!bound) { res.status(401).json({ error: 'teams_auth_required' }); return null; }
    const p = principals().get(bound);
    if (!p || p.status !== 'active' || p.kind !== 'person') { res.status(403).json({ error: 'teams_principal_not_active' }); return null; }
    const management = orgWideManagement(bound);
    return { kind: 'person', principal: bound, management };
  }

  /** 这个人能不能分配、收回这个团队的成员：分配接口和团队页的 can_assign 共用这一处。能就返回 null，不能返回说法 */
  function assignRefusal(v: Viewer, t: TeamView | TeamKey): { code: string; message: string } | null {
    if ('status' in t && (t.status === 'unclaimed' || t.status === 'node-changed')) return { code: 'team_not_claimed', message: '团队还没认领（或者对应的节点换了，要重新认领），不能分配成员' };
    if (v.kind === 'admin' && v.by === 'cli') return null; // 本机命令行：授予面上算属主（L1）
    if (v.principal && teams().leads(t).some((l) => l.principal === v.principal)) return null;
    if (grants().isBusinessSide(v.principal)) return null; // 管理层（属主也是）
    // 系统管理员、管理口令不代办：分配会带来成员的主人这层关系（规范 14「关系由谁说了算」）
    return { code: 'not_team_lead', message: '只有这个团队的负责人或管理层能分配、收回成员' };
  }

  /** 可以分给谁：所挂全部领域（主领域 + 协作领域）的成员和负责人、这个团队的负责人，只要启用的人 */
  function assignableOf(t: TeamView): { principal: string; display_name: string }[] {
    const out = new Map<string, string>();
    const areaIds = new Set<string>(t.areas.map((a) => a.id));
    if (t.department) areaIds.add(t.department.id);
    for (const id of areaIds) {
      for (const m of departments().members(id)) if (m.kind === 'person' && m.status === 'active') out.set(m.principal, m.display_name);
      for (const m of grants().membersOfArea(id)) out.set(m.principal, m.display_name);
    }
    for (const l of t.leads) out.set(l.principal, l.display_name);
    return [...out.entries()].map(([principal, display_name]) => ({ principal, display_name })).sort((a, b) => (a.principal < b.principal ? -1 : 1));
  }

  /** 这个人看得到这个团队吗（读） */
  function visible(v: Viewer, t: TeamView): boolean {
    return teamVisibleTo({ admin: v.kind === 'admin', principal: v.principal, management: v.kind === 'person' && v.management }, t);
  }

  /** 管理员（同源）或本机命令行；不是就回 403，返回 null */
  async function admin(req: express.Request, res: express.Response): Promise<(Actor & { owner: boolean }) | null> {
    if (!browserMarked(req) && rawLoopback(req)) return { by: 'cli', principal: null, owner: true };
    await deps.markAdmin(req);
    if (!deps.adminGuard(req, res)) return null;
    const by = deps.adminActor(req);
    const principal = actorPrincipal(by);
    return { by, principal, owner: grants().isOwner(principal) };
  }

  const seatSessions = () => svc<SeatSessionService>('seatSessions');
  const seatSessionJudgment = '由路由按发起人、当前席位及团队关系判定；节点状态也会拒绝';
  const pairJudgment = '由路由判市场属主，并核当前对端登记与配对状态';
  const reply = (res: express.Response, result: { ok: boolean; status?: number }) =>
    res.status(result.ok ? 200 : result.status ?? 502).json(result);
  function sessionSurface(req: express.Request, res: express.Response): boolean {
    res.set('Cache-Control', 'private, no-store');
    if (!deps.crossOriginDenied(req)) return true;
    res.status(403).json({ error: 'teams_cross_origin_denied' });
    return false;
  }
  async function seatSessionPerson(req: express.Request, res: express.Response): Promise<string | null> {
    if (!sessionSurface(req, res)) return null;
    const { principal } = await requestPerson(req);
    if (!principal) res.status(401).json({ error: 'seat_session_login_required' });
    return principal;
  }
  function pageNumber(raw: unknown, key: string, min: number, max: number): number | undefined {
    if (raw === undefined) return undefined;
    const value = Number(str(raw, key, /^[0-9]+$/, 9));
    if (value < min || value > max) throw new HttpError(400, key + ' 超出范围', { code: key + '_invalid' });
    return value;
  }
  app.get('/api/teams/seat-session', { action: 'team.seat-session-read', kind: 'read', statusNotVerdict: seatSessionJudgment }, route(async (req, res) => {
    const person = await seatSessionPerson(req, res);
    if (!person) return;
    const seat = seatKeyOf(req.query as Record<string, unknown>);
    return reply(res, await seatSessions().execute(person, seat, { kind: 'read', page: {
      before: pageNumber(req.query.before, 'before', 0, 999999999),
      limit: pageNumber(req.query.limit, 'limit', 1, 100),
      chars: pageNumber(req.query.chars, 'chars', 1, 4000),
    } }));
  }));
  app.post('/api/teams/seat-session', { action: 'team.seat-session-write', kind: 'write', statusNotVerdict: seatSessionJudgment }, route(async (req, res) => {
    const person = await seatSessionPerson(req, res);
    if (!person) return;
    const body = bodyOf(req);
    const seat = seatKeyOf(body);
    const requestId = str(body.request_id, 'request_id', /^[A-Za-z0-9._:-]{1,64}$/, 64);
    if (body.action === 'stop') return reply(res, await seatSessions().execute(person, seat, { kind: 'stop', requestId }));
    if (body.action !== 'steer' && body.action !== 'queue') throw new HttpError(400, '未知会话操作', { code: 'seat_session_action_invalid' });
    if (typeof body.text !== 'string' || !body.text.trim() || [...body.text].length > 8000) {
      throw new HttpError(400, '会话输入须为 1 到 8000 字', { code: 'seat_session_text_invalid' });
    }
    if (parseConversationDecision(body.text) && !req.headers.origin) {
      return res.status(403).json({ error: 'conversation_decision_origin_required' });
    }
    return reply(res, await seatSessions().execute(person, seat, { kind: body.action, text: body.text, requestId }));
  }));
  app.post('/api/teams/seat-session/pair', { action: 'team.seat-session-pair', kind: 'admin', statusNotVerdict: pairJudgment }, route(async (req, res) => {
    if (!sessionSurface(req, res)) return;
    const actor = await admin(req, res);
    if (!actor) return;
    if (!actor.owner) return res.status(403).json({ error: 'seat_session_owner_required' });
    const body = bodyOf(req);
    if (body.action === 'start') {
      return reply(res, await seatSessions().startPairing(str(body.peer_id, 'peer_id', /^peer_[0-9a-f]+$/, 64), actor.by));
    }
    if (body.action === 'poll') {
      return reply(res, await seatSessions().pollPairing(str(body.handle, 'handle', /^[0-9a-f-]{36}$/, 36), actor.by));
    }
    throw new HttpError(400, '未知配对操作', { code: 'seat_session_pair_action_invalid' });
  }));

  app.get('/api/teams', { action: 'team.list', kind: 'read' }, route(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const all = teams().allViews();
    const seen = all.filter((t) => visible(v, t));
    const depts = new Map<string, { id: string; name: string; lead: { principal: string; display_name: string } | null; teams: { view: TeamView; collaborative: boolean }[] }>();
    const deptRows = departments().list();
    const areaRows = areasSvc().list();
    for (const t of seen) {
      if (t.status === 'unclaimed' || (!t.department && t.areas.length === 0)) continue;
      const entries = t.areas.length > 0 ? t.areas.map((a) => ({ id: a.id, name: a.name, collaborative: !a.primary })) : [{ id: t.department!.id, name: t.department!.name, collaborative: false }];
      for (const item of entries) {
        const d = deptRows.find((x) => x.id === item.id);
        const ar = areaRows.find((x) => x.id === item.id);
        const e = depts.get(item.id) ?? { id: item.id, name: ar?.name ?? d?.name ?? item.name, lead: d?.lead ?? null, teams: [] };
        e.teams.push({ view: t, collaborative: item.collaborative });
        depts.set(item.id, e);
      }
    }
    const nodes = new Map<string, ReturnType<TeamService['nodeInfo']>>();
    const nodeOf = (host: string) => { if (!nodes.has(host)) nodes.set(host, teams().nodeInfo(host)); return nodes.get(host)!; };
    const isAdmin = v.kind === 'admin';
    // 待确认的提议（只给管理员的视图）：页面在那一项上写「待确认，等〈谁〉确认」，不当成已生效
    const pending = isAdmin ? proposals().list().filter((p) => p.status === 'pending') : [];
    const pendingOf = (p: (typeof pending)[number]) => {
      const parsed = parseClaimPayload(p.payload);
      return {
        id: p.id, principal: p.principal_id || null, department: p.department_id || null, confirm_by_text: proposals().confirmByTextFor(p),
        ...(parsed?.areas?.length ? { areas: parsed.areas } : {}),
        ...(parsed?.leads?.length ? { leads: parsed.leads } : {}),
      };
    };
    const shape = (t: TeamView, collaborative = false) => {
      const no = assignRefusal(v, t);
      const claim = pending.find((p) => p.kind === 'team-claim' && p.host === t.host && p.team === t.team);
      const leads = pending.filter((p) => p.kind === 'team-lead' && p.host === t.host && p.team === t.team);
      const pendingAreas = pending.filter((p) => p.kind === 'team-area-add' && p.host === t.host && p.team === t.team);
      const { name, ...view } = t;
      // #1107 B：有分配权的人（该团队负责人、管理层）在成员上读到助理标记；没有分配权、开关关闭时不带这个字段
      const marks = !no && teams().assistantMarkEnabled() ? teams().assistantSeats(t) : [];
      const members = marks.length
        ? view.members.map((m) => (marks.some((x) => x.seat === m.seat && x.seat_id === m.seat_id) ? { ...m, assistant: true as const } : m))
        : view.members;
      return {
        ...view, members, name, ...nodeOf(t.host), ...(collaborative ? { collaborative: true } : {}),
        can_assign: !no, assign_denied_text: no?.message ?? null, ...(no ? {} : { assignable: assignableOf(t) }),
        ...(isAdmin ? { pending_claim: claim ? pendingOf(claim) : null, pending_leads: leads.map(pendingOf), ...(pendingAreas.length ? { pending_areas: pendingAreas.map(pendingOf) } : {}) } : {}),
      };
    };
    const deptPending = (id: string) => { const p = pending.find((x) => x.kind === 'dept-lead' && x.department_id === id); return p ? pendingOf(p) : null; };
    const owner = isAdmin && (v.by === 'cli' || grants().isOwner(v.principal));
    const business = owner || grants().isBusinessSide(v.principal);
    res.json({
      // 名册停推的阈值（分钟，服务端实际生效的 WM_ROSTER_STALE_MINUTES）；每个团队的 roster_stale 和「等你拍板」的名册停推出自同一个判断
      roster_stale_minutes: teams().rosterStaleMinutes(),
      // claim / add_lead：直接生效；propose_claim / propose_lead：只能提议（确认在 /api/relations/proposals）；release、manage_leads（移除）是收紧，管理员一步完成
      can: {
        claim: isAdmin && business, propose_claim: isAdmin && !business, release: isAdmin,
        add_lead: owner, propose_lead: isAdmin && !owner, manage_leads: isAdmin, manage_departments: isAdmin,
      },
      departments: [...depts.values()].sort((a, b) => a.id.localeCompare(b.id)).map((d) => ({ ...d, ...(isAdmin ? { pending_lead: deptPending(d.id) } : {}), teams: d.teams.map((x) => shape(x.view, x.collaborative)) })),
      // 节点换了的团队原来的认领不算数：和待认领的一起列，在这里重新认领
      ...(v.kind === 'admin' ? { unclaimed: seen.filter((t) => t.status === 'unclaimed' || t.status === 'node-changed').map((t) => shape(t, false)) } : {}),
    });
  }));

  app.get('/api/teams/mine', { action: 'team.mine', kind: 'read' }, route(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const me = v.principal;
    if (!me) return void res.json({ principal: null, members: [], teams: [] });
    const all = teams().allViews();
    // #1107 首片：仅在「我的 AI 员工」读面把本人当前有效助理标记返回给本人；普通分配仍按现状显示；停用开关时不读不回
    const assistantMarks = teams().assistantMarkEnabled()
      ? teams().assignedTo(me).filter((a) => Number(a.assistant) === 1)
      : [];
    const isAssistant = (host: string, team: string, seat: string, seat_id: string): boolean =>
      assistantMarks.some((a) => a.team === team && sameSeat(a, { host, team, seat, seat_id }));
    const members = all.flatMap((t) => t.members
      .filter((m) => m.assigned_to?.principal === me)
      .map((m) => ({
        host: t.host, team: t.team, team_name: t.name, status: t.status, ...m,
        ...(isAssistant(t.host, t.team, m.seat, m.seat_id) ? { assistant: true as const } : {}),
      })));
    const led = all.filter((t) => t.leads.some((l) => l.principal === me)).map((t) => ({ host: t.host, team: t.team, name: t.name, status: t.status, router: t.router }));
    res.json({ principal: me, members, teams: led });
  }));

  /** 读历史的人能看全部吗：管理员、管理层 */
  const seesAll = (v: Viewer): boolean => v.kind === 'admin' || v.management;
  const nameOrNull = (principal: string | null | undefined): string | null => (principal ? teams().nameOf(principal) || null : null);

  app.get('/api/teams/events', { action: 'team.events', kind: 'read', statusNotVerdict: HISTORY_BY_RELATION }, route(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const k = teamKeyOf({ host: req.query.host, team: req.query.team ?? '' });
    const t = teams().allViews().find((x) => x.host === k.host && x.team === k.team);
    // 管理层看认领了的；负责人看自己的；管理员全看。别的（含不存在的）一样回 404
    const can = !!t && (v.kind === 'admin' || (t.status !== 'unclaimed' && (v.management || t.leads.some((l) => l.principal === v.principal))));
    if (!can) return void res.status(404).json({ error: 'team_not_found', message: '没有这个团队' });
    const parse = (d: string): unknown => { if (!d) return null; try { return JSON.parse(d); } catch { return d; } };
    res.json({
      host: k.host, team: k.team, name: t.name,
      // 负责人只看记在现在这个节点上的留痕；管理员、管理层看全部历史
      events: teams().events(k, !seesAll(v)).map((e) => ({
        seq: e.seq, kind: e.kind, seat: e.seat, seat_id: e.seat_id, principal: e.principal_id || null, principal_name: nameOrNull(e.principal_id),
        // 动手的人：给人看的是 actor_name；内部标识（actor：登录名、cli、system:…）只给管理员，页面不出现内部标识
        detail: parse(e.detail), ...(v.kind === 'admin' ? { actor: e.actor } : {}), actor_name: nameOrNull(e.actor_principal) ?? ACTOR_NAME[e.actor] ?? (e.actor.startsWith('system:') ? '系统' : '管理员'), at: e.at,
      })),
    });
  }));

  app.get('/api/teams/assignments', { action: 'team.assignment-history', kind: 'read', statusNotVerdict: HISTORY_BY_RELATION }, route(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const who = str(req.query.principal, 'principal', PRINCIPAL_RE, 160);
    const ms = (raw: unknown, name: string): number | undefined => {
      if (raw === undefined) return undefined;
      if (typeof raw !== 'string' || !/^\d{1,16}$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new HttpError(400, `${name} 要是毫秒时刻`, { code: `${name}_invalid` });
      return Number(raw);
    };
    const from = ms(req.query.from, 'from'), to = ms(req.query.to, 'to');
    if (from !== undefined && to !== undefined && from >= to) throw new HttpError(400, 'from 要早于 to', { code: 'range_invalid' });
    const exists = !!principals().get(who);
    const all = exists ? teams().assignmentHistory(who, { from, to }) : [];
    let rows = all;
    if (!(seesAll(v) || v.principal === who)) {
      // 团队负责人：只看自己负责的团队里的那几段
      const led = new Set(teams().allViews().filter((t) => t.leads.some((l) => l.principal === v.principal)).map((t) => `${t.host}\u0000${t.team}`));
      const ledAny = exists && teams().assignmentHistory(who).some((r) => led.has(`${r.host}\u0000${r.team}`));
      if (!ledAny) return void res.status(404).json({ error: 'principal_not_found', message: '没有这个人' });
      rows = all.filter((r) => led.has(`${r.host}\u0000${r.team}`));
    } else if (!exists) return void res.status(404).json({ error: 'principal_not_found', message: '没有这个人' });
    res.json({
      principal: who, principal_name: nameOrNull(who),
      assignments: rows.map((r) => ({ host: r.host, team: r.team, team_name: teamName(r.team), seat: r.seat, seat_id: r.seat_id, from: r.from, to: r.to })),
    });
  }));

  app.post('/api/teams/claim', { action: 'team.claim', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const b = bodyOf(req);
    const k = teamKeyOf(b);
    const hasAreasList = b.areas !== undefined;
    let targetAreas: NormalizedArea[];
    let areaOnly = false;
    if (hasAreasList) {
      if (!Array.isArray(b.areas)) throw new HttpError(400, 'areas 写法不对', { code: 'areas_invalid' });
      const norm = normalizeTeamAreas(b.areas as TeamAreaInput[]);
      if (!norm.ok) return void refused(res, norm);
      targetAreas = norm.areas;
    } else {
      areaOnly = b.area !== undefined;
      const field = areaOnly ? 'area' : 'department';
      const dept = str(b[field], field, AREA_ID_RE, 48);
      targetAreas = [{ id: dept, primary: true }];
    }
    let leadList: string[] = [];
    if (b.leads !== undefined) {
      if (!Array.isArray(b.leads)) throw new HttpError(400, 'leads 写法不对', { code: 'leads_invalid' });
      leadList = [...new Set(b.leads.map((x) => str(x, 'leads', PRINCIPAL_RE, 160)))];
    }
    const primaryId = targetAreas[0].id;
    const claimTarget: string | NormalizedArea[] = hasAreasList ? targetAreas : primaryId;
    const now = Date.now();
    if (!proposals().direct('team-claim', actor, primaryId, now, { areas: targetAreas, leads: leadList })) {
      const check = teams().claimCheck(k, claimTarget, { areaOnly, leads: leadList });
      if (check === 'unchanged') return void res.json({ ok: true, changed: false });
      if (check) return void refused(res, check);
      const bundled = hasAreasList || leadList.length > 0 || areaOnly;
      const payload = bundled ? JSON.stringify({ ...(hasAreasList ? { areas: targetAreas } : {}), ...(leadList.length ? { leads: leadList } : {}), ...(areaOnly ? { areaOnly: true } : {}) }) : '';
      const pr = proposals().propose({ kind: 'team-claim', host: k.host, team: k.team, department_id: primaryId, payload }, actor, now);
      const confirmBy = proposals().confirmByTextFor({ kind: 'team-claim', payload });
      logged('claim-propose', k, { department: primaryId, ...(hasAreasList && targetAreas.length > 1 ? { areas: targetAreas } : {}), ...(leadList.length ? { leads: leadList } : {}), proposal: pr.id }, actor.by);
      return void res.status(202).json({ ok: true, proposed: true, proposal: { id: pr.id, status: 'pending', confirm_by_text: confirmBy } });
    }
    const r = teams().claim(k, claimTarget, actor, now, { areaOnly, leads: leadList });
    if (!r.ok) return void refused(res, r);
    if (r.changed) logged('claim', k, { department: primaryId, ...(hasAreasList && targetAreas.length > 1 ? { areas: targetAreas } : {}), ...(leadList.length ? { leads: r.leads_added ?? [] } : {}) }, actor.by);
    res.json({ ok: true, changed: r.changed, ...(leadList.length ? { leads_added: r.leads_added ?? [] } : {}) });
  }));

  app.post('/api/teams/areas/add', { action: 'team.area-add', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const b = bodyOf(req);
    const k = teamKeyOf(b);
    const areaOnly = b.area !== undefined;
    const field = areaOnly ? 'area' : 'department';
    const areaId = str(b[field], field, AREA_ID_RE, 48);
    const now = Date.now();
    if (!proposals().direct('team-area-add', actor, areaId, now)) {
      const check = teams().addAreaCheck(k, areaId, areaOnly);
      if (check === 'already') return void res.json({ ok: true, added: false });
      if (check) return void refused(res, check);
      const pr = proposals().propose({ kind: 'team-area-add', host: k.host, team: k.team, department_id: areaId }, actor, now);
      logged('area-add-propose', k, { area: areaId, proposal: pr.id }, actor.by);
      return void res.status(202).json({ ok: true, proposed: true, proposal: { id: pr.id, status: 'pending', confirm_by_text: CONFIRM_BY['team-area-add'] } });
    }
    const r = teams().addArea(k, areaId, actor, now, areaOnly);
    if (!r.ok) return void refused(res, r);
    if (r.added) logged('area-add', k, { area: areaId }, actor.by);
    res.status(r.added ? 201 : 200).json(r);
  }));

  app.post('/api/teams/areas/remove', { action: 'team.area-remove', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const b = bodyOf(req);
    const k = teamKeyOf(b);
    const field = b.area !== undefined ? 'area' : 'department';
    const areaId = str(b[field], field, AREA_ID_RE, 48);
    const r = teams().removeArea(k, areaId, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    if (r.removed) logged('area-remove', k, { area: areaId }, actor.by);
    res.json(r);
  }));

  app.post('/api/teams/areas/primary', { action: 'team.area-primary', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const b = bodyOf(req);
    const k = teamKeyOf(b);
    const field = b.area !== undefined ? 'area' : 'department';
    const areaId = str(b[field], field, AREA_ID_RE, 48);
    const now = Date.now();
    const curPrimary = teams().attachedAreas(k).find((a) => a.is_primary)?.area_id ?? '';
    const canSwitchPrimary = proposals().direct('team-area-add', actor, areaId, now)
      && (!curPrimary || curPrimary === areaId || proposals().direct('team-area-add', actor, curPrimary, now));
    if (!canSwitchPrimary) {
      return void res.status(403).json({ error: 'business_confirm_required', message: '切换主领域要属主、管理层，或同时负责原主领域与目标领域' });
    }
    const r = teams().setPrimaryArea(k, areaId, actor, now);
    if (!r.ok) return void refused(res, r);
    if (r.changed) logged('area-primary', k, { area: areaId, before: r.before }, actor.by);
    res.json(r);
  }));

  app.post('/api/teams/release', { action: 'team.release', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const k = teamKeyOf(bodyOf(req));
    const r = teams().release(k, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    logged('release', k, { leads_ended: r.leads_ended, assignments_ended: r.assignments_ended }, actor.by);
    res.json(r);
  }));

  app.post('/api/teams/leads', { action: 'team.lead-add', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const b = bodyOf(req);
    const k = teamKeyOf(b);
    const principal = str(b.principal, 'principal', PRINCIPAL_RE, 160);
    const now = Date.now();
    if (!actor.owner) {
      const check = teams().leadCheck(k, principal);
      if (check === 'already') return void res.json({ ok: true, added: false });
      if (check) return void refused(res, check);
      const pr = proposals().propose({ kind: 'team-lead', host: k.host, team: k.team, principal_id: principal }, actor, now);
      logged('lead-propose', k, { principal, proposal: pr.id }, actor.by);
      return void res.status(202).json({ ok: true, proposed: true, proposal: { id: pr.id, status: 'pending', confirm_by_text: CONFIRM_BY['team-lead'] } });
    }
    const r = teams().addLead(k, principal, actor, now);
    if (!r.ok) return void refused(res, r);
    if (r.added) logged('lead-add', k, { principal }, actor.by);
    res.status(r.added ? 201 : 200).json(r);
  }));

  app.post('/api/teams/leads/remove', { action: 'team.lead-remove', kind: 'admin' }, route(async (req, res) => {
    const actor = await admin(req, res);
    if (!actor) return;
    const b = bodyOf(req);
    const k = teamKeyOf(b);
    const principal = str(b.principal, 'principal', PRINCIPAL_RE, 160);
    const r = teams().removeLead(k, principal, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    if (r.removed) logged('lead-remove', k, { principal }, actor.by);
    res.json(r);
  }));

  /** 分配、收回：这个团队的负责人，或者管理员（过渡期代办）。不是就写好应答，返回 null */
  async function leadOrAdmin(req: express.Request, res: express.Response, k: TeamKey): Promise<Actor | null> {
    const v = await viewer(req, res);
    if (!v) return null;
    const no = assignRefusal(v, k);
    if (no) { res.status(403).json({ error: no.code, message: no.message }); return null; }
    return v.kind === 'admin' ? { by: v.by, principal: v.principal } : { by: v.principal, principal: v.principal };
  }

  app.post('/api/teams/assign', { action: 'team.assign', kind: 'write', statusNotVerdict: LEAD_DECIDES }, route(async (req, res) => {
    const b = bodyOf(req);
    const k = seatKeyOf(b);
    const principal = str(b.principal, 'principal', PRINCIPAL_RE, 160);
    const actor = await leadOrAdmin(req, res, k);
    if (!actor) return;
    const r = teams().assign(k, principal, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    logged('assign', k, { seat: k.seat, seat_id: k.seat_id, principal }, actor.by);
    res.status(201).json({ ok: true, id: r.id });
  }));

  app.post('/api/teams/unassign', { action: 'team.unassign', kind: 'write', statusNotVerdict: LEAD_DECIDES }, route(async (req, res) => {
    const k = seatKeyOf(bodyOf(req));
    const actor = await leadOrAdmin(req, res, k);
    if (!actor) return;
    const r = teams().unassign(k, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    if (r.removed) logged('unassign', k, { seat: k.seat, seat_id: k.seat_id }, actor.by);
    res.json(r);
  }));

  app.post('/api/teams/reassign', { action: 'team.reassign', kind: 'write', statusNotVerdict: LEAD_DECIDES }, route(async (req, res) => {
    const b = bodyOf(req);
    const k = seatKeyOf(b);
    const principal = str(b.principal, 'principal', PRINCIPAL_RE, 160);
    const actor = await leadOrAdmin(req, res, k);
    if (!actor) return;
    const r = teams().reassign(k, principal, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    if (r.changed) logged('reassign', k, { seat: k.seat, seat_id: k.seat_id, from: r.from, to: principal }, actor.by);
    res.json({ ok: true, changed: r.changed, id: r.id, from: r.from });
  }));

  app.post('/api/teams/assistant', { action: 'team.assistant-mark', kind: 'write', statusNotVerdict: LEAD_DECIDES }, route(async (req, res) => {
    if (!teams().assistantMarkEnabled()) {
      res.setHeader('Cache-Control', 'private, no-store');
      return void res.status(404).json({ error: 'assistant_mark_disabled', message: '助理席位标记已停用（WM_ASSISTANT_SEAT_MARK=off）' });
    }
    const b = bodyOf(req);
    const k = seatKeyOf(b);
    if (typeof b.assistant !== 'boolean') throw new HttpError(400, 'assistant 要是布尔值（true 或 false）', { code: 'assistant_invalid' });
    const actor = await leadOrAdmin(req, res, k);
    if (!actor) return;
    const r = teams().setAssistant(k, b.assistant, actor, Date.now());
    if (!r.ok) return void refused(res, r);
    if (r.changed) logged(b.assistant ? 'assistant-mark' : 'assistant-unmark', k, { seat: k.seat, seat_id: k.seat_id, principal: r.principal, assignment_id: r.assignment_id, assistant: r.assistant }, actor.by);
    res.json({ ok: true, changed: r.changed, assistant: r.assistant, assignment_id: r.assignment_id, principal: r.principal });
  }));
}
