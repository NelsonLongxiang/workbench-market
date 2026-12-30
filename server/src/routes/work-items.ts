/**
 * 事项的读（阶段八 8d 界面要用）：GET /api/work-items/:id 返回一件事项和它的事项日志，事项页的时间线直接渲染日志。
 *
 * app 是 HTTP 服务，不是 Express 应用本身。可见性和「关注」里事项这个来源同一个口径：
 *   管理员（口令或会话登录）看全部；登录的人只看自己建立的（只认事项上的建立人主体，isCreator；建立人主体空着的只有管理员看得到）；
 *   别的一律 404（不说有没有这件事项）；没登录 401。
 * 跨站、别的站的页面来的请求拒。
 *
 * 事项上的 outputs（结果）和 evidence（依据）：字符串字段，内容约定是 JSON 数组。
 *   evidence 每项只有 { kind, id }；outputs 每项是 { kind, id, title, submitted_by, at }：
 *     kind、id   和回执信封里的 artifacts 同一个形状，清洗规则只有一处（非空字符串，各 ≤200 字，最多 16 项）
 *     title      对端给的文件名或一句说明，清洗同进展摘要、≤200 字，只当显示文字；上游 artifacts 现在没有这个键，先一直是 null
 *     submitted_by  这条回执信封里的 by.seat（≤200 字）；对端自报，只显示、不授予任何东西；by.name 是显示名，不当身份用
 *     at         市场采信这条回执、写事件日志那一刻的时间（服务端生成，YYYY-MM-DD hh:mm:ss），不用对端报的时间
 *   按 kind+id 去重，第一次交的那条为准；后来才带上的 title 补上。旧数据、对端没给的，title、submitted_by、at 是 null，不回填。
 *   · 只存标识和显示文字，不存正文、不存 url（evidence 只存标识，见 02 号文档）。页面按 kind 自己拼本站的链接，不跟随数据里的地址。
 *   · 上游没有定死 kind 的取值表；目前约定 sop-run（id 写成 <SOP slug>/<run id>，链到 /sops/<slug>/runs/<run id>）、
 *     table（台数据）、file（文件），别的值原样存。id 是市场里的标识，对端不校验存不存在。
 *     table、file 现在还没有对应的详情页，页面先只显示 kind 和 id，不出链接；不认得的 kind 一样只显示。
 *   · 能不能点开，由目标页面按看的人自己的权限判。这里只给标识，不因为事项里写了编号就把目标内容带出来。
 *   · 老库里 outputs 的缺省值是 '{}'，当空数组读。
 *   · 谁写：采信的回执（进展、只记录、终局都算）带了 artifacts，事项服务应用这条事实时并进 outputs，按 kind+id 去重，
 *     上限 16（阶段七接上，清洗函数在事项服务里只留一处）。接上之前 outputs 是空的，artifacts 只在事项日志那一行的 detail 里。
 *     evidence 目前没有写入方。
 *
 * 8e：POST /api/work-items/:id/decision——建立人本人验收、退回自己的事项。这一个入口不经管理门
 * （index.ts 的写请求总门对它放行，只放这一条路径）；认人、同源、主体是不是启用的人在这里判，
 * 「是不是这件事项的建立人、能不能由建立人答、是不是等验收」由事项服务判。只收 verify、return 两种。
 *
 * 阶段七 R2：事项对话里的席位消息（跟进）。读接口带出 messages 和 unread；两个写入口：
 *   POST /api/work-items/:id/messages/read          看过：未读的标成已读
 *   POST /api/work-items/:id/messages/:mid/reply    回复：同一 context 的新任务发回发消息的团队
 *   POST /api/work-items/:id/asks/:qid/answer       回答这件事项上的一条席位提问（qid = 详情里 asks[].id；{ answer?, text? }；同一 context 的新任务发回）
 * 谁能写和 decision 同一个口径再加管理员：管理员；或者建立人本人（启用的人、事项可由建立人处理）。
 * 和 decision 一样经写请求总门放行这两条子路径，认人在这里做；别的人一律 404（不说有没有这件事项）。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { identity, IDENTITY_UNAVAILABLE, sourceDown } from '../identity.ts';
import { COCKPIT_ID_MAX, dueAtOf, isCreator, overdueOf, PRIORITIES, priorityOf, STATES, type WorkItemRow, type WorkItemService, type WorkItemState } from '../services/work-item.ts';
import type { PrincipalService } from '../services/principal.ts';
import type { TeamService } from '../services/team.ts';
import { answerItemAsk, CREATOR_ANSWERS, decideItemAnswer, requestUsesToken } from '../attention-answers.ts';
import { viaBegin, viaSettle } from '../attention-via.ts';
import { actorResolver } from '../judgment-compare.ts';
import { markSeatMessagesRead, replySeatMessage, seatAsksOf, seatMessagesOf, seatProgressOf, seatSubitemsOf, SEAT_REPLY_MAX } from '../seat-messages.ts';
import { principalsAdmin } from './principals.ts';
import { canOf, canSee, creatorOf, dueWriterOk, holdsManagementGrant, verifyConfirmerCurrent, verifyManifestFreezer, verifySpecConfirmer, verifySpecSubmitter, decidesNow, priorityWriter, itemDecisionVerdict, itemRoles, releaseBy, turnOf, VIEW_ALL_ACTION, VIEW_ALL_KIND, VIEWS, viewScopes, workItemViewer, writerVerdict, type ItemRole, type ViewName } from '../work-item-access.ts';
import { areaOfBody, arrangeAreaFor, arrangeTask } from '../task-center.ts';
import type { WorkItemMaterialService } from '../services/work-item-material.ts';
import type { FreezeManifestReportRef, WorkItemVerifyService } from '../services/work-item-verify.ts';
import type { WorkItemVerifyPolicyService } from '../services/work-item-verify-policy.ts';
import { benchScopedAllows, bindVerifyBench, verifyBenchGrants, verifyBenchOf } from '../services/work-item-verify-bench.ts';
import { scopeView } from '../grant-scope-view.ts';
import { getBench } from '../services/bench-registry.ts';
import { AREA_ID_RE, type AreaService } from '../services/area.ts';
import type { TaskCenterService } from '../services/task-center.ts';
import { HttpError } from '../errors.ts';
import { assignableTeams, cancelTaskCenterDeliveries, kickWorkbenchEvents, logEventFact, releaseCore } from '../workbench-events.ts';
import { eventOfItem } from '../seat-messages.ts';
import { attachmentsOfEvent } from '../services/work-item-attachments.ts';
import { deliveryTarget, eventDispatched, inReplyTx, liveDeliveriesOfEvent, queueReply, setHeldDeliveriesDue } from '../services/a2a-replies.ts';
import { peerCanDeliver, peerRootOf } from '../services/a2a-peers.ts';
import { rosterTeamLabels, teamName } from '../services/a2a-roster.ts';

export type WorkItemRouteDeps = {
  markAdmin: (req: express.Request) => Promise<void>;
  adminGuard: (req: express.Request, res: express.Response) => boolean;
  crossOriginDenied: (req: express.Request) => boolean;
  /** 管理口令对不对（「关注」卡片带 remember 时认人用，和答复入口同一个 actorResolver） */
  adminTokenOk: (req: express.Request) => boolean;
};

const ITEM_ID = /^wi_[A-Za-z0-9_-]{1,96}$/;

/** 不落地的应答：管理门判不过时写的 403 写到这里 */
function silentRes(): express.Response {
  const res: Record<string, unknown> = { statusCode: 200 };
  for (const m of ['status', 'json', 'send', 'set', 'setHeader', 'end', 'vary', 'type']) res[m] = () => res;
  return res as unknown as express.Response;
}

/** 席位消息的已读与回复：建立人本人或管理员能做，是事项上的规则（判定这一步还不知道落在哪件事项上），401、403、404 不拿来和统一判定比 */
const SEAT_WRITER_DECIDES = '按事项的建立人判：建立人本人或管理员，是事项上的规则不是角色授权';
/** #941 判据候选、确认：按事项上的团队负责人和确认人名单判，判定这一步还不知道落在哪件事项上 */
const VERIFY_SPEC_DECIDES = '按事项判：挂候选是承接团队的负责人，确认是确认人名单（缺省属主）且不是挂者；只认会话认出的人';
/** #941 分片 3a 冻结交付清单：按事项上的承接团队负责人或业务验收权判，并逐份核报告原读权；只认会话认出的人 */
const VERIFY_RUN_DECIDES = '按事项判：持事项 verify 业务验收权的人在 ready 时触发机器预检；结果只存证据引用，不产生 verify/return 事实、不改事项状态；只认会话认出的人';
const VERIFY_MANIFEST_DECIDES = '按事项判：承接团队负责人或具事项 verify 业务验收权的人在 ready 时冻结；每份报告另按调用方 bench-store.report-read 核原读权；只认会话认出的人';
/** 建立人验收、退回自己的事项：只有这件事项的建立人本人能答，是事项上的规则；判定这一步还不知道落在哪件事项上 */
/** 建事项：认人和规则都在路由里（登录的启用的人；带了领域时按 AreaService.decide 判 area.trigger，对象是那个领域），不交给判定切换开关 */
const AREA_TRIGGER_DECIDES = '按请求判：登录的人建事项；带了领域时按这个领域的授予判（属主、管理层、领域成员），是对象范围的规则';
const areas = () => svc<AreaService>('areas');
const CREATOR_DECIDES = '按事项判：建立人本人验收、退回；负责人可退回本团队的；持有管理层授予的人代办，是事项上的规则不是角色授权';
/** 回复席位消息：替人做决定的动作，和验收同一处判（itemDecisionVerdict） */
const ITEM_REPLY_DECIDES = '按事项判：建立人本人回复；持有管理层授予的人代办（过了管理门不算），是事项上的规则不是角色授权';
/** 放行：团队的负责人（缺位时管理层代办），是事项上的规则；判定这一步还不知道落在哪件事项上 */
const LEAD_RELEASES = '属主可放行任意团队；其余按事项判：自审归建立人，整队归负责人，团队缺负责人时管理层代办';

function rosterLabelsByTarget() {
  const byRoot = new Map<string, Map<string, string>>();
  for (const { peer_root, team, label } of rosterTeamLabels()) {
    const teams = byRoot.get(peer_root) ?? new Map<string, string>();
    teams.set(team, label);
    byRoot.set(peer_root, teams);
  }
  return (team: string, url: string): string | undefined => byRoot.get(peerRootOf(url))?.get(team);
}

/** 现有目标地址保留。只有目标宿主的名册里有显示名时才附显示用字段。 */
function itemView(item: NonNullable<ReturnType<WorkItemService['get']>>, items: WorkItemService): Record<string, unknown> {
  const event = eventOfItem(item);
  const deliveries = event ? items.deliveryTargets(event).filter((d) => d.team) : [];
  const labelOf = deliveries.length ? rosterLabelsByTarget() : () => undefined;
  const named = deliveries.map(({ team, url }) => ({ team, label: labelOf(team, url) }));
  const display = named.some((d) => d.label)
    ? { target_team_name: named.map(({ team, label }) => label ?? (teamName(team) || team)).join('、') } : {};
  const provenance = createdByAssistant(item) ? { created_via: 'assistant' } : {};
  if (item.area_id) return { ...item, ...display, ...provenance };
  const { area_id: _a, area_source: _s, area_reason: _r, ...rest } = item;
  return { ...rest, ...display, ...provenance };
}
function createdByAssistant(item: WorkItemRow): boolean {
  if (item.source_kind !== 'task-center') return false;
  try { return JSON.parse(item.context).created_via === 'assistant'; } catch { return false; }
}

/** 这件是不是这个人建的、助理代建的事项（不看现在在不在等过目：撤回权的归属只看这个） */
function delegatedItemOf(item: WorkItemRow, principal: string | null): boolean {
  return !!principal && isCreator(item, principal) && createdByAssistant(item);
}
/** 现在能不能撤：是本人建的助理代建事项，而且还在等过目 */
function canWithdrawDelegated(item: WorkItemRow, principal: string | null): boolean {
  return delegatedItemOf(item, principal) && item.state === 'held';
}

/** 详情的只增一项：带了领域的事项给领域的标识、名字、怎么来的（chosen / inferred）；没带的不给这一项 */
function areaView(item: NonNullable<ReturnType<WorkItemService['get']>>): { area?: { id: string; name: string | null; source: string | null } } {
  if (!item.area_id) return {};
  return { area: { id: item.area_id, name: areas().get(item.area_id)?.name ?? null, source: item.area_source } };
}

function verifyRunVerdict(item: WorkItemRow, viewer: Awaited<ReturnType<typeof workItemViewer>>, target: ReturnType<typeof verifyBenchOf>) {
  const principal = viewer.principal;
  if (!principal) return { ok: false, status: 403, error: 'work_item_verify_identity_required' } as const;
  const verdict = itemDecisionVerdict(item, { ...viewer, admin: false, management: holdsManagementGrant(principal) }, 'verify');
  if (!verdict.ok) return verdict;
  if (target && !benchScopedAllows(principal, target.bench, 'run')) {
    return { ok: false, status: 403, error: 'work_item_verify_bench_forbidden' } as const;
  }
  if (item.state !== 'ready') return { ok: false, status: 409, error: 'item_not_ready', retryable: false } as const;
  return verdict;
}

export function registerWorkItemRoutes(app: HttpService, deps: WorkItemRouteDeps): void {
  const rememberActor = actorResolver({ adminTokenOk: deps.adminTokenOk });
  // 列表：GET /api/work-items?state=&object=&phase=&limit=&cursor=。可见范围和详情同一个判断（管理员看全部，别人只看自己是建立人的），
  // 看不到的不出现也不计数。按 updated_at、id 倒序，游标翻页（limit 缺省 100、上限 200）；另带可见范围里按状态的计数
  app.get('/api/work-items', { action: 'work-items.list', kind: 'read', unauthenticated: 401, refine: [{ action: VIEW_ALL_ACTION, kind: VIEW_ALL_KIND, why: '「全部」视角只给管理层（按动作认，不按角色名；类别见 VIEW_ALL_KIND）', when: (req) => req.query.view === 'all' }] }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie'); res.vary('X-Admin-Token');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const q = req.query as Record<string, unknown>;
    const str = (k: string) => (typeof q[k] === 'string' ? q[k] as string : undefined);
    const state = str('state');
    if (state !== undefined && !(STATES as readonly string[]).includes(state)) return void res.status(400).json({ error: 'work_items_state_invalid' });
    for (const k of ['object', 'phase']) if (str(k) !== undefined && str(k)!.length > 200) return void res.status(400).json({ error: `work_items_${k}_invalid` });
    const limitRaw = str('limit');
    const limit = limitRaw === undefined ? 100 : /^\d{1,3}$/.test(limitRaw) ? Number(limitRaw) : NaN;
    if (!(limit >= 1 && limit <= 200)) return void res.status(400).json({ error: 'work_items_limit_invalid' });
    let after: { updated_at: string; id: string } | undefined;
    const cursor = str('cursor');
    if (cursor !== undefined) {
      try {
        const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { u?: unknown; i?: unknown };
        if (typeof c.u !== 'string' || typeof c.i !== 'string' || !ITEM_ID.test(c.i) || c.u.length > 40) throw new Error('bad');
        after = { updated_at: c.u, id: c.i };
      } catch { return void res.status(400).json({ error: 'work_items_cursor_invalid' }); }
    }
    const viewRaw = str('view');
    if (viewRaw !== undefined && !(VIEWS as readonly string[]).includes(viewRaw)) return void res.status(400).json({ error: 'work_items_view_invalid' });
    const seat = str('seat');
    if (seat !== undefined && (seat === '' || seat.length > 200)) return void res.status(400).json({ error: 'work_items_seat_invalid' });
    // 按驾驶舱筛（驾驶舱的 id）：只有形状不对才 400；不存在的驾驶舱回空列表
    const cockpitRaw = str('cockpit');
    if (cockpitRaw !== undefined && (!/^[1-9]\d{0,9}$/.test(cockpitRaw) || Number(cockpitRaw) > COCKPIT_ID_MAX)) return void res.status(400).json({ error: 'work_items_cockpit_invalid' });
    const cockpit = cockpitRaw === undefined ? undefined : Number(cockpitRaw);
    // 按领域筛（任务带领域 4a）：只有写法不对才 400；只在视角里收窄，不放宽谁看得到什么
    const areaFilter = str('area');
    if (areaFilter !== undefined && !AREA_ID_RE.test(areaFilter)) return void res.status(400).json({ error: 'area_invalid', message: '领域标识要是小写字母开头的字母、数字、连字符，最多 48 个字符' });
    (async () => {
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) return void (viewer.sourceDown ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      // 视角（规范 14 第九节第 4 条）：服务端按身份给出哪些视角可用、各几件；不带 view 时落在第一个有内容的（都没有就第一个可用的）
      const scopes = viewScopes(viewer);
      const items = svc<WorkItemService>('workItems');
      // decide：这个视角里轮到看的人、能当场办的件数（decidesNow，和「关注」里事项来源的 mine、答法同一处判，侧栏角标数的就是这些）。
      // 先只取可能轮到他的候选（他建的、他负责的团队里等过目的），逐件判一次；各视角只和自己的范围求交，
      // 再按 itemRoles 过一遍这个视角对应的那种人（和下面的列表同一个口径）。不可用的视角不给 decide
      const roleOf: Record<ViewName, ItemRole> = { mine: 'creator', seats: 'owner', team: 'lead', all: 'management' };
      const now = viewer.principal ? items.turnCandidates(viewer.principal, scopes.team).filter((w) => decidesNow(w, viewer)) : [];
      const decideIn = (v: ViewName) => {
        if (!now.length) return 0;
        const inScope = items.idsIn(scopes[v]!, now.map((w) => w.id));
        return now.filter((w) => inScope.has(w.id) && itemRoles(w, viewer).includes(roleOf[v])).length;
      };
      const views = Object.fromEntries(VIEWS.map((v) => [v, scopes[v] ? { available: true, count: items.countIn(scopes[v]!), decide: decideIn(v) } : { available: false, count: 0 }])) as Record<ViewName, { available: boolean; count: number; decide?: number }>;
      if (viewRaw !== undefined && !scopes[viewRaw as ViewName]) return void res.status(403).json({ error: 'work_items_view_unavailable', views });
      const view = (viewRaw as ViewName | undefined) ?? VIEWS.find((v) => views[v].available && views[v].count > 0) ?? VIEWS.find((v) => views[v].available);
      if (!view) return void res.json({ view: null, views, items: [], counts: Object.fromEntries(STATES.map((st) => [st, 0])), total: 0, next_cursor: null });
      const page = items.page({ scope: scopes[view]!, state: state as WorkItemState | undefined, object: str('object'), phase: str('phase'), seat, cockpit, area: areaFilter, limit, after });
      // 视角的 SQL 只是加速：筛出来的每一条再按 itemRoles 过一遍，这个视角对应的那种人不成立的不给（列表里有、详情 404 的情况不允许出现）。
      // SQL 和 itemRoles 同一个口径时这里一条都不会少；计数照 SQL，测试守「列表里每一条详情都是 200」和件数一致
      const shown = page.items.filter((w) => itemRoles(w, viewer).includes(roleOf[view]));
      // 等谁放行：这一页有 held 的才取一次全部团队视图（负责人名字按看的人裁）
      const teamViews = shown.some((w) => w.state === 'held') ? svc<TeamService>('teams').allViews() : [];
      const nowMs = Date.now();
      res.json({
        view, views,
        items: shown.map((w) => ({
          id: w.id, title: w.title, state: w.state, object: w.object, phase: w.phase, seat: w.seat, cockpit_id: w.cockpit_id,
          last_progress: w.last_log, updated_at: w.updated_at, due: w.due_at ? w.due_at.slice(0, 10) : null, overdue: overdueOf(w, nowMs), priority: w.priority, release_by: releaseBy(w, viewer, teamViews),
          // 只增：带了领域的事项才有这一项（没带的应答和原来一样）
          ...(w.area_id ? { area: w.area_id } : {}),
        })),
        counts: page.counts, total: page.total,
        next_cursor: page.next ? Buffer.from(JSON.stringify({ u: page.next.updated_at, i: page.next.id }), 'utf8').toString('base64url') : null,
      });
    })().catch(next);
  });

  /**
   * 认登录的人（「安排一件事」的两个入口用）：只经身份服务认 cookie，主体须是启用的人。请求体里自报的谁都不看。
   * 判不过就写好应答返回 null：没登录、认不出 401，主体不是启用的人 403。
   */
  async function person(req: express.Request, res: express.Response): Promise<string | null> {
    const cookie = String(req.headers.cookie ?? '');
    if (!cookie) { res.status(401).json({ error: 'work_items_auth_required' }); return null; }
    const who = await identity().resolveViewer(cookie);
    if (!who.ok) { if (sourceDown(who)) res.status(502).json({ error: IDENTITY_UNAVAILABLE }); else res.status(401).json({ error: 'work_items_auth_required' }); return null; }
    const principal = svc<PrincipalService>('principals').get(who.viewer.sub) as { kind?: string; status?: string } | undefined;
    if (!principal || principal.kind !== 'person' || principal.status !== 'active') { res.status(403).json({ error: 'work_items_principal_not_active' }); return null; }
    return who.viewer.sub;
  }

  // 「安排一件事」能派给的团队：绑在任务中心上的通知绑定（和建事项时的校验同一个函数）。管理员和登录的人能读。name 优先用通知绑定所在宿主的名册，缺项回退团队标识
  app.get('/api/work-items/verify-audit', { action: 'work-items.verify-audit', kind: 'decide', unauthenticated: 401 }, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) {
        return void (viewer.sourceDown ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      }
      if (!viewer.admin && !(viewer.principal && holdsManagementGrant(viewer.principal))) {
        return void res.status(403).json({ error: 'work_items_verify_audit_management_required' });
      }
      const policy = svc<WorkItemVerifyPolicyService>('workItemVerifyPolicy');
      const audit = policy.auditM7();
      res.json({ auto_policy: policy.autoPolicyEnabled(), max_auto_returns: 3, checked: audit.checked, problems: audit.problems });
    } catch (error) { next(error); }
  });

  app.get('/api/work-items/teams', { action: 'work-items.teams', kind: 'read' }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie'); res.vary('X-Admin-Token');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    (async () => {
      await deps.markAdmin(req);
      if (!deps.adminGuard(req, silentRes()) && !(await person(req, res))) return;
      const labelOf = rosterLabelsByTarget();
      res.json({ teams: assignableTeams().map((t) => ({ team: t.agent_node, name: labelOf(t.agent_node, t.notify_url) ?? t.agent_node })) });
    })().catch(next);
  });

  // 「安排一件事」：登录的人直接建一件事项，建立人是本人。只认 cookie 认出的启用的人（口令、命令行、MCP 都不是人，不能用）。
  // 写请求总门对这一条路径放行（index.ts），认人在这里；规则（派给、先过目、幂等、限流）在 task-center.ts 的 arrangeTask
  app.post('/api/work-items', {
    action: 'work-items.create', kind: 'write', unauthenticated: 401, statusNotVerdict: AREA_TRIGGER_DECIDES,
    // 领域的触发（docs/domains-step1.md 第三节第 1 小节、第七节第 1 条）：请求带了领域时问 area.trigger（第 2 步 4a）
    refine: [{ action: 'area.trigger', kind: 'write', why: '在领域里触发任务：请求带了领域时，按领域的授予判', when: (req) => areaOfBody(req.body) !== undefined }],
  }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    (async () => {
      const requester = await person(req, res);
      if (!requester) return;
      // 任务带领域（4a）：路由上只核写法。能不能在这个领域触发（只问 AreaService.decide）、领域的门，在建事项的写事务里判一次：
      // 查过幂等键之后、任何写入之前（统筹 11-21 定乙：同一个键原样重试拿回原来那条，安全由写事务里的判定负责）。
      // 看不到全部领域的人，领域不存在、撤了一律答 403（和没授予一样），不透露在不在
      const area = areaOfBody(req.body);
      if (area === null) return void res.status(400).json({ error: 'area_invalid', message: '领域标识要是小写字母开头的字母、数字、连字符，最多 48 个字符' });
      const out = arrangeTask(req.body, requester, new Date(), area === undefined ? undefined : arrangeAreaFor(requester, area));
      res.status(out.status).json(out.body);
      if (out.status === 201 && out.body.held === false) kickWorkbenchEvents();
    })().catch(next);
  });

  app.get('/api/work-items/:id', { action: 'work-item.read', kind: 'read', unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie'); res.vary('X-Admin-Token');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    (async () => {
      const items = svc<WorkItemService>('workItems');
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) return void (viewer.sourceDown ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      // 看得到的：建立人、成员的主人、负责人、管理层（itemRoles，规范 14 第九节第 1 条）。别的一律 404，不说有没有这件
      const item = items.get(id);
      if (!item || !canSee(item, viewer)) return void res.status(404).json({ error: 'work_item_not_found' });
      // 只增：这个人能做什么（can）、是不是轮到他（turn）、建立人是谁（creator）。判断都在 work-item-access.ts，和各动作接口同一处
      const materialId = svc<WorkItemMaterialService>('workItemMaterial').materialId(id);
      res.json({ item: { ...itemView(item, items), ...(materialId ? { material_id: materialId } : {}) }, ...areaView(item), ...(viewer.person && canWithdrawDelegated(item, viewer.principal) ? { can_withdraw_delegated: true } : {}), due: item.due_at ? item.due_at.slice(0, 10) : null, overdue: overdueOf(item), priority: item.priority, attachments: attachmentsOfEvent(item.source_ref).map((a) => ({ name: a.name, size: a.size, url: `/api/work-items/${id}/attachments/${a.id}`, id: a.id, mime: a.mime, sha256: a.sha256 })), log: items.log(id), ...seatMessagesOf(item), progress: seatProgressOf(item), subitems: seatSubitemsOf(item), asks: seatAsksOf(item), can: canOf(item, viewer), turn: turnOf(item, viewer), creator: creatorOf(item), release_by: releaseBy(item, viewer) });
    })().catch(next);
  });

  // #941 第 2a 步（docs/task-goal-verify-design.md §7.3）：目标验收绑定只读视图。
  // 沿用与详情完全一致的 canSee 与 404 隐藏存在性口径；private/no-store；不含报告正文、路径或执行入口。
  app.get('/api/work-items/:id/verify', { action: 'work-item.verify-read', kind: 'read', unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie'); res.vary('X-Admin-Token');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    (async () => {
      const items = svc<WorkItemService>('workItems');
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) return void (viewer.sourceDown ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      const item = items.get(id);
      if (!item || !canSee(item, viewer)) return void res.status(404).json({ error: 'work_item_not_found' });
      const verify = svc<WorkItemVerifyService>('workItemVerify');
      const who = viewer.principal;
      const target = verifyBenchOf(item);
      const scopeName = target ? scopeView(`bench:${target.slug}`) : null;
      const view = verify.read(item, {
        submit_spec: verifySpecSubmitter(item, viewer) && verify.frozenGoal(id) !== null && !!target && benchScopedAllows(who, target.bench, 'spec'),
        confirm_spec: !!who && verifySpecConfirmer(item, viewer, verify.confirmers()) !== null && verify.confirmable(id, who, confirmerCurrent(verify)),
        freeze_manifest: item.state === 'ready' && verifyManifestFreezer(item, viewer),
      }, confirmerCurrent(verify), who, target && benchScopedAllows(who, target.bench, 'report') ? target.slug : null);
      // run_verify：ready + 持事项验收权 + 台上复跑的按台授权（和 POST .../verify/runs 同一判法）
      const runAllowed = verifyRunVerdict(item, viewer, target).ok;
      const canReadReport = !!target && benchScopedAllows(who, target.bench, 'report');
      const manifest = view.latest_manifest;
      res.json({
        ...view,
        runs: canReadReport ? view.runs : [],
        latest_manifest: manifest ? {
          ...manifest,
          items: manifest.items.filter((entry) => entry.kind !== 'report' || (canReadReport && entry.bench === target?.slug)),
        } : null,
        actions: { ...view.actions, run_verify: runAllowed },
        // #941 收口①：验收台与三项操作的按台授权（沿用 #1293 的展示：scope_effect 按范围前缀给）
        bench: target ? { slug: target.slug, title: target.bench?.title ?? target.slug, status: target.bench ? 'ok' : 'deleted', bound: target.bound, scope: `bench:${target.slug}`, scope_name: scopeName?.scope_name ?? null, scope_effect: scopeName?.scope_effect ?? 'none' } : null,
        bench_grants: verifyBenchGrants(who, target),
      });
    })().catch(next);
  });

  /**
   * #941 收口①：给没有可核验来源台的事项显式绑定验收台（只增，换绑追加新行）。
   * 谁能绑：看得到事项、且在这张台上有挂判据的按台授权的人（他得先对台有权限，才谈得上把事项挂上去）。
   * 只认会话认出的启用的人；已有来源台的事项不能再绑（来源台是服务端核过的，不覆盖）。
   */
  app.post('/api/work-items/:id/verify/bench', { action: 'work-item.verify-bench-bind', kind: 'write', statusNotVerdict: '按事项判：看得到事项、且在目标台上有挂判据的按台授权；只认会话认出的人', unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const slug = typeof body.bench === 'string' ? body.bench : '';
    (async () => {
      const who = await verifyWriter(req, res, id);
      if (!who) return;
      const bench = getBench(slug);
      if (!bench) return void res.status(404).json({ error: 'work_item_verify_bench_not_found' });
      // 来源台是服务端核过的，不覆盖
      const cur = verifyBenchOf(who.item);
      if (cur?.bound === 'source') return void res.status(409).json({ error: 'work_item_verify_bench_from_source' });
      if (cur && cur.slug !== slug) return void res.status(409).json({ error: 'work_item_verify_bench_already_bound' });
      if (!benchScopedAllows(who.principal, bench, 'spec')) return void res.status(403).json({ error: 'work_item_verify_bench_forbidden' });
      bindVerifyBench(who.item.id, bench.slug, who.principal);
      res.status(201).json({ bench: { slug: bench.slug, title: bench.title, bound: 'explicit' } });
    })().catch(next);
  });

  /** 已有确认的确认人现在还算确认人吗（和确认入口同一处判法）：读面用它判要不要采用，确认入口用它核重复确认 */
  const confirmerCurrent = (verify: WorkItemVerifyService) => (principal: string): boolean => verifyConfirmerCurrent(principal, verify.confirmers()) !== null;

  /**
   * #941 判据写入口认人（设计 §七.3）：只认按会话认出来的人。管理口令、本机命令行认不出是谁，不能挂也不能确认。
   * 判不过就已经写好应答并返回 null。
   */
  async function verifyWriter(req: express.Request, res: express.Response, id: string) {
    const viewer = await workItemViewer(req, deps);
    if (!viewer.principal) {
      if (viewer.sourceDown) res.status(502).json({ error: IDENTITY_UNAVAILABLE });
      else if (viewer.admin) res.status(403).json({ error: 'work_item_verify_identity_required' });
      else res.status(401).json({ error: 'work_items_auth_required' });
      return null;
    }
    const item = svc<WorkItemService>('workItems').get(id);
    if (!item || !canSee(item, { ...viewer, admin: false, management: holdsManagementGrant(viewer.principal) })) { res.status(404).json({ error: 'work_item_not_found' }); return null; }
    return { viewer, principal: viewer.principal, item };
  }

  /**
   * #941（设计 §七.3）：挂一份判据候选。请求体只读 spec_id、spec_version、goal_payload_sha256、idempotency_key；
   * 挂者是事项交给的团队的负责人本人。新修订停在 checking，来源由后台核。不产生事项 verify/return 事实。
   */
  // kind 用 write 而不是 decide：这两个入口不改事项状态；能不能做由下面按事项上的团队负责人、确认人名单判
  app.post('/api/work-items/:id/verify/spec', { action: 'work-item.verify-spec-submit', kind: 'write', statusNotVerdict: VERIFY_SPEC_DECIDES, unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const specId = typeof body.spec_id === 'string' ? body.spec_id : '';
    const specVersion = Number(body.spec_version);
    const goalSha = typeof body.goal_payload_sha256 === 'string' ? body.goal_payload_sha256 : '';
    const key = typeof body.idempotency_key === 'string' ? body.idempotency_key : '';
    if (specId === '') return void res.status(400).json({ error: 'spec_id_required' });
    // spec_id 会进命令行参数：只收 ygl 的编号写法，挡掉以 - 开头的
    if (!/^spec_[0-9a-f]{12}$/.test(specId)) return void res.status(400).json({ error: 'spec_id_invalid' });
    if (!Number.isInteger(specVersion) || specVersion < 1) return void res.status(400).json({ error: 'spec_version_invalid' });
    if (!/^[0-9a-f]{64}$/.test(goalSha)) return void res.status(400).json({ error: 'goal_payload_sha256_invalid' });
    if (key.length > 128) return void res.status(400).json({ error: 'idempotency_key_invalid' });
    (async () => {
      const who = await verifyWriter(req, res, id);
      if (!who) return;
      if (!verifySpecSubmitter(who.item, who.viewer)) return void res.status(403).json({ error: 'work_item_verify_not_submitter' });
      const benchOk = verifyBenchOf(who.item);
      if (!benchOk || !benchScopedAllows(who.principal, benchOk.bench, 'spec')) return void res.status(403).json({ error: 'work_item_verify_bench_forbidden' });
      const result = svc<WorkItemVerifyService>('workItemVerify').bindSpec(who.item, {
        specId, specVersion, goalPayloadSha256: goalSha, submittedBy: who.principal, idempotencyKey: key,
      });
      if (!result.ok) return void res.status(409).json({ error: result.code });
      res.status(202).json({ binding: result.binding, revision: result.binding.revision });
    })().catch(next);
  });

  /**
   * #941：确认一份**来源已核的同一候选**，确认即采用（2c-2）：候选转 active，原来的 active 转 superseded。确认人按会话认，
   * 要在确认人名单里（缺省持属主授予的人）且不是挂者。不调用 run/archive，不改事项状态，不写事项事实。
   */
  app.post('/api/work-items/:id/verify/spec/:bindingId/confirm', { action: 'work-item.verify-spec-confirm', kind: 'write', statusNotVerdict: VERIFY_SPEC_DECIDES, unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const bindingId = String(req.params.bindingId ?? '');
    if (!/^wivb_[0-9a-f]{18}$/.test(bindingId)) return void res.status(400).json({ error: 'binding_id_invalid' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const revision = Number(body.revision);
    const goalSha = typeof body.goal_payload_sha256 === 'string' ? body.goal_payload_sha256 : '';
    const specDigest = typeof body.spec_digest === 'string' ? body.spec_digest : '';
    if (!Number.isInteger(revision) || revision < 1) return void res.status(400).json({ error: 'revision_invalid' });
    if (!/^[0-9a-f]{64}$/.test(goalSha)) return void res.status(400).json({ error: 'goal_payload_sha256_invalid' });
    if (!/^[0-9a-f]{64}$/.test(specDigest)) return void res.status(400).json({ error: 'spec_digest_required' });
    (async () => {
      const who = await verifyWriter(req, res, id);
      if (!who) return;
      const verify = svc<WorkItemVerifyService>('workItemVerify');
      const basis = verifySpecConfirmer(who.item, who.viewer, verify.confirmers());
      if (!basis) return void res.status(403).json({ error: 'work_item_verify_not_confirmer' });
      const result = verify.confirmSpec(who.item, { bindingId, revision, goalPayloadSha256: goalSha, specDigest, confirmedBy: who.principal, authBasis: basis, confirmerCurrent: confirmerCurrent(verify) });
      if (!result.ok) {
        const status = result.code === 'binding_not_found' ? 404
          : ['binding_not_verified', 'binding_not_pending', 'binding_superseded', 'confirmation_revoked', 'confirmation_not_current'].includes(result.code) ? 409
          : 400;
        return void res.status(status).json({ error: result.code });
      }
      res.status(202).json({ binding: result.binding, confirmation: result.confirmation ?? null });
    })().catch(next);
  });

  /**
   * #941 分片 3a（设计 §七.2/§七.4）：在事项处于 ready 时冻结交付清单（事项附件 sha256 + 冻结报告元信息摘要）。
   * 只认会话认出的启用的人（承接团队负责人或具事项 verify 业务验收权）；每份附件核属本事项且落盘字节一致，每份报告按调用方原读权核；
   * 越权或缺失统一拒收、零泄露、不落半条。不调 ygl，不写事项 verify/return 事实，不改事项状态。
   */
  app.post('/api/work-items/:id/verify/manifests', { action: 'work-item.verify-manifest-freeze', kind: 'write', statusNotVerdict: VERIFY_MANIFEST_DECIDES, unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const rawBody = req.body;
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return void res.status(400).json({ error: 'manifest_body_invalid' });
    }
    const body = rawBody as Record<string, unknown>;
    const allowedTopKeys = new Set(['attachments', 'reports', 'idempotency_key']);
    for (const k of Object.keys(body)) {
      if (!allowedTopKeys.has(k)) return void res.status(400).json({ error: 'manifest_body_unexpected_key' });
    }
    const rawAttachments = body.attachments === undefined ? [] : body.attachments;
    const rawReports = body.reports === undefined ? [] : body.reports;
    if (!Array.isArray(rawAttachments)) return void res.status(400).json({ error: 'manifest_attachments_invalid' });
    if (!Array.isArray(rawReports)) return void res.status(400).json({ error: 'manifest_reports_invalid' });
    const attachmentIds: number[] = [];
    for (const a of rawAttachments) {
      if (typeof a !== 'number' || !Number.isSafeInteger(a) || a < 1) {
        return void res.status(400).json({ error: 'manifest_attachment_id_invalid' });
      }
      attachmentIds.push(a);
    }
    const reports: FreezeManifestReportRef[] = [];
    for (const r of rawReports) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        return void res.status(400).json({ error: 'manifest_report_ref_invalid' });
      }
      const ro = r as Record<string, unknown>;
      const rKeys = Object.keys(ro);
      if (rKeys.some((k) => k !== 'bench' && k !== 'report_id')) {
        return void res.status(400).json({ error: 'manifest_report_ref_unexpected_key' });
      }
      const bench = typeof ro.bench === 'string' ? ro.bench : '';
      const reportId = ro.report_id;
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(bench) || typeof reportId !== 'number' || !Number.isSafeInteger(reportId) || reportId < 1) {
        return void res.status(400).json({ error: 'manifest_report_ref_invalid' });
      }
      reports.push({ bench, reportId });
    }
    const hdrKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '';
    const bodyKey = body.idempotency_key === undefined ? '' : typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : null;
    if (bodyKey === null) return void res.status(400).json({ error: 'idempotency_key_invalid' });
    if (hdrKey && bodyKey && hdrKey !== bodyKey) return void res.status(400).json({ error: 'idempotency_key_mismatch' });
    const key = hdrKey || bodyKey;
    if (key.length > 128) return void res.status(400).json({ error: 'idempotency_key_invalid' });
    (async () => {
      const who = await verifyWriter(req, res, id);
      if (!who) return;
      if (!verifyManifestFreezer(who.item, who.viewer)) {
        return void res.status(403).json({ error: 'work_item_verify_not_manifest_freezer' });
      }
      const result = await svc<WorkItemVerifyService>('workItemVerify').freezeManifest(who.item, {
        attachmentIds,
        reports,
        frozenBy: who.principal,
        idempotencyKey: key,
      });
      if (!result.ok) {
        const status = ['manifest_empty', 'manifest_limit_exceeded', 'duplicate_attachment_ref', 'duplicate_report_ref'].includes(result.code) ? 400
          : ['attachment_not_found', 'report_unavailable'].includes(result.code) ? 404
          : 409;
        return void res.status(status).json({ error: result.code });
      }
      res.status(result.reused ? 200 : 201).json({
        manifest: result.manifest,
        revision: result.manifest.revision,
        reused: result.reused,
      });
    })().catch(next);
  });

  /**
   * #941 分片 3b（设计 §七.5）：手动触发的机器预检。具事项 verify 业务验收权的人在 ready 时对当前采用的绑定 +
   * 最新冻结清单跑一次 verify run，结果只存证据引用（evidence_only），不写 verify/return 事实、不改事项状态。
   * 只收幂等键；不接受客户端给的路径、home、CLI 参数、回调 URL 或代替触发人的字符串。
   */
  app.post('/api/work-items/:id/verify/runs', { action: 'work-item.verify-run', kind: 'write', statusNotVerdict: VERIFY_RUN_DECIDES, unauthenticated: 401 }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body !== 'object' || Array.isArray(body)) return void res.status(400).json({ error: 'body_invalid' });
    const allowed = new Set(['idempotency_key']);
    if (Object.keys(body).some((k) => !allowed.has(k))) return void res.status(400).json({ error: 'run_unexpected_key' });
    const hdrKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '';
    const bodyKey = body.idempotency_key === undefined ? '' : typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : null;
    if (bodyKey === null) return void res.status(400).json({ error: 'idempotency_key_invalid' });
    if (hdrKey && bodyKey && hdrKey !== bodyKey) return void res.status(400).json({ error: 'idempotency_key_mismatch' });
    const key = hdrKey || bodyKey;
    if (key.length > 128) return void res.status(400).json({ error: 'idempotency_key_invalid' });
    (async () => {
      const who = await verifyWriter(req, res, id);
      if (!who) return;
      const target = verifyBenchOf(who.item);
      const verdict = verifyRunVerdict(who.item, who.viewer, target);
      if (!verdict.ok) return void res.status(verdict.status).json({ error: verdict.error, ...('retryable' in verdict ? { retryable: verdict.retryable } : {}) });
      const result = await svc<WorkItemVerifyService>('workItemVerify').triggerEvidenceRun(
        who.item,
        { runBy: who.principal, idempotencyKey: key, bench: target?.slug ?? '' },
        confirmerCurrent(svc<WorkItemVerifyService>('workItemVerify')),
      );
      if (!result.ok) {
        // 503 = 过程问题（CLI 缺失/超时/无可解析报告/工作区没配好），可重试；
        // 409 = 前置问题（事项不 ready、无绑定、无清单）；
        // 422 = 这份提交本身有问题（附件/提交物），重试同样输入不会变好。
        const status = ((): number => {
          switch (result.code) {
            case 'run_failed':
            case 'no_workspace':
            case 'no_workspace_spec':
              return 503;
            case 'item_not_ready':
            case 'no_active_binding':
            case 'no_frozen_manifest':
            case 'idempotency_conflict':
              return 409;
            case 'submission_failed':
            case 'attachment_not_found':
            case 'attachment_digest_mismatch':
              return 422;
          }
        })();
        return void res.status(status).json({ error: result.code, retryable: status === 503 });
      }
      // 分片 3c：结果落库后按已定政策处理（开关关 / P0P1 / 非当前绑定 / 未核归档一律只留证据；
      // adoptRun 只做库读 + items.apply，不调 ygl CLI，不在请求里等慢调用）
      const policy = svc<WorkItemVerifyPolicyService>('workItemVerifyPolicy').adoptRun(id, result.run.id);
      res.status(result.reused ? 200 : 201).json({
        run: result.run,
        reused: result.reused,
        policy: policy.ok ? { action: policy.action, reason: policy.reason ?? null, adoption_status: policy.adoption_status } : { action: 'skipped', reason: policy.reason },
      });
    })().catch(next);
  });

  /**
   * #941 分片 3c（设计 §M7）：元验证只读审计。核「自动 done 有当前绑定且核过的 PASS run」「自动打回只认 FAIL 且同事项 ≤3」
   * 「P0/P1 无自动执行事实」「人点的 done 有 PASS run 或带理由」三类不变量，返回问题清单，不修不写。
   * 只给管理层看：审计的是全库事实，不是某件事项。
   */
  /**
   * 写席位消息的人：管理员（记管理员的名字），或者这件事项的建立人本人（启用的人、事项可由建立人处理）。
   * 判不过就已经写好应答并返回 null：没登录 401，看不到 404，主体没启用 403。
   */
  async function seatWriter(req: express.Request, res: express.Response, id: string): Promise<{ actor: string; item: NonNullable<ReturnType<WorkItemService['get']>> } | null> {
    const viewer = await workItemViewer(req, deps);
    const verdict = writerVerdict(viewer, id);
    const items = svc<WorkItemService>('workItems');
    if (verdict === 'unauthenticated') { if (viewer.sourceDown) res.status(502).json({ error: IDENTITY_UNAVAILABLE }); else res.status(401).json({ error: 'work_items_auth_required' }); return null; }
    if (verdict === 'not_found') { res.status(404).json({ error: 'work_item_not_found' }); return null; }
    if (verdict === 'inactive') { res.status(403).json({ error: 'work_items_principal_not_active' }); return null; }
    if (verdict === 'not_eligible') { res.status(403).json({ error: 'work_item_creator_not_eligible' }); return null; }
    const item = items.get(id);
    if (!item) { res.status(404).json({ error: 'work_item_not_found' }); return null; }
    if (verdict === 'admin') return { actor: (principalsAdmin ? await principalsAdmin(req, silentRes()) : null) || 'admin', item };
    return { actor: viewer.principal!, item };
  }

  // 阶段七：回答事项上的一条席位提问（建立人本人，或持有管理层授予的人代办；只过了管理门的不能答——itemDecisionVerdict，和详情的 can.answer 同一处）。
  // 请求体只读 answer、text，别的字段（自报的主体、建立人、答法）一概不看
  app.post('/api/work-items/:id/asks/:qid/answer', { action: 'work-items.asks-answer', kind: 'decide', statusNotVerdict: SEAT_WRITER_DECIDES }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const qid = String(req.params.qid ?? '');
    if (!/^[1-9]\d{0,15}$/.test(qid)) return void res.status(400).json({ error: 'seat_ask_id_invalid' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    (async () => {
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) return void (viewer.sourceDown ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      const item = svc<WorkItemService>('workItems').get(id);
      // 读不到这件事项的：一律 404，和不存在一样（和详情同一处 canSee）。读得到但不能答的才是 403——
      // 管理口令、身份来源管理员过了读的门（isManagement 认管理门），对他们是 403，不是 404
      if (!item || !canSee(item, viewer)) return void res.status(404).json({ error: 'work_item_not_found' });
      // 谁能答只看 itemDecisionVerdict（建立人本人，或持有管理层授予的人代办，acting_for 记 creator；和详情的 can.answer、「关注」同一处）。
      // 拒绝的错误码照 #567 的：停用的、事项不能由建立人处理的说清原因，其余 seat_ask_answer_forbidden
      const v = itemDecisionVerdict(item, viewer, 'answer');
      if (!v.ok) {
        const w = writerVerdict(viewer, id, false);
        if (w === 'inactive') return void res.status(403).json({ error: 'work_items_principal_not_active' });
        if (w === 'not_eligible') return void res.status(403).json({ error: 'work_item_creator_not_eligible' });
        return void res.status(403).json({ error: 'seat_ask_answer_forbidden', message: '答席位的提问是替建立人做决定：建立人本人，或持有管理层授予的人；只过了管理门的不行' });
      }
      // 认得的只有登录的人（管理口令没有人，上面已拒），答的人记这个主体
      const answerer = viewer.principal;
      if (!answerer) return void res.status(403).json({ error: 'seat_ask_answer_forbidden' });
      const out = await answerItemAsk(id, Number(qid), answerer, { answer: b.answer, text: b.text }, v.acting_for, undefined, requestUsesToken(req) ? { delegated: 'token' } : undefined);
      res.status(out.status).json({ item_id: id, duplicate: out.duplicate === true, result: out.body });
    })().catch(next);
  });

  app.post('/api/work-items/:id/messages/read', { action: 'work-items.messages-read', kind: 'write', statusNotVerdict: SEAT_WRITER_DECIDES }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    (async () => {
      const w = await seatWriter(req, res, id);
      if (!w) return;
      res.json({ ok: true, item_id: id, marked: markSeatMessagesRead(w.item, w.actor) });
    })().catch(next);
  });

  app.post('/api/work-items/:id/messages/:mid/reply', { action: 'work-items.messages-reply', kind: 'write', statusNotVerdict: ITEM_REPLY_DECIDES }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const mid = String(req.params.mid ?? '');
    if (!/^[1-9]\d{0,15}$/.test(mid)) return void res.status(400).json({ error: 'seat_message_id_invalid' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text) return void res.status(400).json({ error: 'text_required' });
    if (text.length > SEAT_REPLY_MAX) return void res.status(400).json({ error: 'text_too_long', max: SEAT_REPLY_MAX });
    (async () => {
      // 回复是替人做决定的动作：谁能回只看 itemDecisionVerdict（建立人本人、持有管理层授予的人代办；过了管理门不算）
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) return void (viewer.sourceDown ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      const item = svc<WorkItemService>('workItems').get(id);
      const v = itemDecisionVerdict(item, viewer, 'reply');
      if (!v.ok) return void res.status(v.status).json({ error: v.error });
      const out = replySeatMessage(item!, Number(mid), text, viewer.principal!, v.acting_for);
      res.status(out.status).json(out.body);
    })().catch(next);
  });

  /**
   * 放行（规范 14 第九节）：POST /api/work-items/:id/release，请求体不看。谁能放由 releaseRole 判（和详情的 can.release 同一处）：
   * 属主可跨队放行。其余按团队负责人、空缺时管理层代办或勾了自审的建立人判。
   * 写请求总门对这一条子路径放行，认人在这里。「关注」里过目条目的 answer_via 指向这里，所以自己做幂等：
   * 已经放行过的再来一次回 200、duplicate=true，不再放、不再记。放行的事只在 workbench-events 的 releaseCore 一处。
   *   401 没登录；404 看不到（不说有没有这件）；403 看得到但不归他放；409 不在等过目（没放行过）或事件、任务不让放
   */
  app.post('/api/work-items/:id/release', { action: 'work-items.release', kind: 'decide', statusNotVerdict: LEAD_RELEASES }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    (async () => {
      const items = svc<WorkItemService>('workItems');
      const viewer = await workItemViewer(req, deps);
      if (!viewer.admin && !viewer.principal) return void res.status(401).json({ error: 'work_items_auth_required' });
      const item = items.get(id);
      if (!item || !canSee(item, viewer)) return void res.status(404).json({ error: 'work_item_not_found' });
      const role = itemDecisionVerdict(item, viewer, 'release');
      if (!role.ok) return void res.status(403).json({ error: 'work_item_release_not_yours' });
      // 「关注」过目卡片照 answer_via 调这里：带来的（from_attention）放成了记进「关注」的答复账，可以顺带记成经验（attention-via.ts）
      const via = await viaBegin(req, 'work-items', id, 'release');
      if (!via.ok) return void res.status(via.status).json(via.body);
      if (item.state !== 'held') {
        if (items.log(id).some((l) => l.fact === 'release' && !l.rejected)) return void res.json({ ok: true, item_id: id, duplicate: true, released: 0 });
        return void res.status(409).json({ error: 'work_item_not_held', state: item.state });
      }
      const ev = eventOfItem(item);
      if (!ev) return void res.status(409).json({ error: 'work_item_not_from_event' });
      const actor = viewer.principal ?? ((principalsAdmin ? await principalsAdmin(req, silentRes()) : null) || 'admin');
      const out = releaseCore(ev, actor, role.acting_for, role.as === 'owner' ? '属主放行' : '');
      const body = { item_id: id, duplicate: false, ...out.body };
      const remembered = await viaSettle(req, via.plan, out.status, body, rememberActor);
      res.status(out.status).json({ ...body, ...(remembered ? { remember: remembered } : {}) });
    })().catch(next);
  });

  // 动作类别是「决定」：建立人替自己的事项拍板
  // 改截止日期（安排时填的，建立人可以改）：只有建立人本人（writerVerdict 为 ok），管理员也不行——截止是建立人对这件事的要求。
  // 请求体只读 due：'YYYY-MM-DD' 或 null（清掉）；事项结束了不能改（409）。事件日志记一行 due-changed（从几号改成几号、谁改的）
  // 同步到节点：
  //   还在等放行（held）的投递：没发出去，直接把正文里的 task.due 换成新的，放行派出时带的就是最新的期限，不另排变更；
  //   已放行、排队待发的和已发出的：正文不改（发出去了什么要留证据，在途的可能已经带着旧的发出去了），给它排一条「[截止变更]」，
  //   作为同一 context 的新任务发给接这件事的团队，等那次投递发出去了才发；投递撤回、判死了就不发；出站关着整轮不发。
  // 应答多带 notified：只算已送达、对端此刻还能发（没停用、不在等确认新键）的在办投递——前端据此说「已告诉在办的席位」；
  //   pending_release：还有没发出去的投递（等放行或排队），新期限会随派工或派出之后的变更带上
  app.post('/api/work-items/:id/due', { action: 'work-items.due-set', kind: 'write', statusNotVerdict: CREATOR_DECIDES }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    if (!('due' in b)) return void res.status(400).json({ error: 'due_required' });
    const dueAt = b.due === null ? '' : dueAtOf(b.due);
    if (b.due !== null && dueAt === '') return void res.status(400).json({ error: 'due_invalid' });
    (async () => {
      const viewer = await workItemViewer(req, deps);
      if (!viewer.principal) return void res.status(401).json({ error: 'work_items_auth_required' });
      const verdict = writerVerdict(viewer, id, false); // 只认建立人本人：管理员不代改
      if (verdict === 'not_found') return void res.status(404).json({ error: 'work_item_not_found' });
      if (verdict === 'inactive') return void res.status(403).json({ error: 'work_items_principal_not_active' });
      if (!dueWriterOk(verdict)) return void res.status(404).json({ error: 'work_item_not_found' });
      const items = svc<WorkItemService>('workItems');
      const item = items.get(id);
      if (!item) return void res.status(404).json({ error: 'work_item_not_found' });
      const at = new Date().toISOString();
      const actor = viewer.principal;
      // 改截止、留痕、给节点排变更在同一个保存点里：改了就一定留痕、一定排上
      const out = inReplyTx(() => {
        if (!items.setDue(id, dueAt, at.replace('T', ' ').slice(0, 19))) return null;
        const ev = /^wbe-[0-9a-f]{16}$/.test(item.source_ref) ? item.source_ref : '';
        if (!ev) return { notified: 0, pending: false, queued: 0 };
        const factId = logEventFact(ev, actor, 'due-changed', { from: item.due_at, to: dueAt });
        if (!eventDispatched(ev)) return { notified: 0, pending: false, queued: 0 };
        setHeldDeliveriesDue(ev, dueAt ? dueAt.slice(0, 10) : '');
        const text = `[截止变更] 原事项《${item.title.replace(/\s+/g, ' ').slice(0, 200)}》的截止日期${dueAt ? `改为 ${dueAt.slice(0, 10)}` : '取消了'}（原来是 ${item.due_at ? item.due_at.slice(0, 10) : '没有截止'}）`;
        let notified = 0, queued = 0, pending = false;
        for (const d of liveDeliveriesOfEvent(ev)) {
          if (d.status !== 'sent') pending = true;
          if (d.status === 'held') continue; // 正文已换成新期限
          const target = deliveryTarget(d.id);
          if (!target) continue;
          if (queueReply({ kind: 'answer', eventId: ev, deliveryId: d.id, ref: factId, team: target.team, callerSession: target.caller_session, contextId: target.context_id, targetUrl: target.target_url,
            message: JSON.stringify({ text, by: actor, notice: 'due-changed' }) }) === null) continue;
          queued++;
          if (d.status !== 'sent') continue;
          const can = peerCanDeliver(target.target_url);
          if (can.ok || can.reason === 'peer_unknown') notified++;
        }
        return { notified, pending, queued };
      });
      if (!out) return void res.status(409).json({ error: 'work_item_ended', state: item.state });
      if (out.queued > 0) kickWorkbenchEvents();
      const after = items.get(id)!;
      res.json({ item_id: id, due: after.due_at ? after.due_at.slice(0, 10) : null, overdue: overdueOf(after), notified: out.notified, pending_release: out.pending });
    })().catch(next);
  });

  // 改优先级（#941 第 1a 步，docs/task-goal-verify-design.md 第 4、7 条）：建立人本人或持有管理层授予的人（priorityWriter，和详情的 can.priority 同一处）。
  // 请求体只读 priority：P0～P3。看不到这件事项 404（不说有没有）；看得到、不归他改 403；事项结束了 409；没有事件（只有测试里直接建的）409，改了没处留痕就不改。
  // 改和留痕在同一个保存点里：事件日志记一行 priority-changed（从几改成几、谁改的、以什么身份）。和原来一样也照记，应答 changed:false。
  // 这一步只记、不接判定；不通知接单的团队（优先级是市场这边决定验收怎么走用的，不在派工正文里）
  app.post('/api/work-items/:id/priority', { action: 'work-items.priority-set', kind: 'write', statusNotVerdict: '按事项判：建立人本人或持有管理层授予的人，是事项上的规则不是角色授权' }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const priority = priorityOf(b.priority);
    if (!priority) return void res.status(400).json({ error: 'priority_invalid', allowed: PRIORITIES });
    (async () => {
      const viewer = await workItemViewer(req, deps);
      if (!viewer.principal) return void res.status(401).json({ error: 'work_items_auth_required' });
      const items = svc<WorkItemService>('workItems');
      const item = items.get(id);
      if (!item || !canSee(item, viewer)) return void res.status(404).json({ error: 'work_item_not_found' });
      const as = priorityWriter(item, viewer);
      if (!as) return void res.status(403).json({ error: 'work_item_priority_not_yours' });
      const ev = /^wbe-[0-9a-f]{16}$/.test(item.source_ref) ? item.source_ref : '';
      if (!ev) return void res.status(409).json({ error: 'work_item_no_event_log' });
      const at = new Date().toISOString();
      const ok = inReplyTx(() => {
        if (!items.setPriority(id, priority, at.replace('T', ' ').slice(0, 19))) return false;
        logEventFact(ev, viewer.principal!, 'priority-changed', { from: item.priority, to: priority, as });
        return true;
      });
      if (!ok) return void res.status(409).json({ error: 'work_item_ended', state: item.state });
      res.json({ item_id: id, priority, from: item.priority, changed: item.priority !== priority, as });
    })().catch(next);
  });

  app.post('/api/work-items/:id/decision', {
    action: 'work-items.accept', kind: 'decide', statusNotVerdict: CREATOR_DECIDES,
    // 领域的验收：仍只登记、恒为假；代验连同「领域成员按领域看事项」排在 4b（docs/domains-step1.md 第七节第 11 条）
    refine: [{ action: 'area.accept', kind: 'decide', why: '在领域里验收任务，只登记（恒为假），4b 按事项带了领域判', when: () => false }],
  }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const answer = typeof b.answer === 'string' ? b.answer : '';
    (async () => {
      // 认人只经身份服务；请求体里写的任何「我是谁」都不看
      const cookie = String(req.headers.cookie ?? '');
      if (!cookie) return void res.status(401).json({ error: 'work_items_auth_required' });
      const who = await identity().resolveViewer(cookie);
      if (!who.ok) return void (sourceDown(who) ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      const principal = svc<PrincipalService>('principals').get(who.viewer.sub) as { kind?: string; status?: string } | undefined;
      if (!principal || principal.kind !== 'person' || principal.status !== 'active') return void res.status(403).json({ error: 'work_items_principal_not_active' });
      if (!(CREATOR_ANSWERS as readonly string[]).includes(answer)) return void res.status(400).json({ item_id: id, answer, duplicate: false, result: { error: 'creator_answer_not_allowed', allowed: CREATOR_ANSWERS } });
      // 谁能验收、退回只看 itemDecisionVerdict：建立人本人；退回还认负责人；持有管理层授予的人代办（acting_for 记 creator）
      const viewer = await workItemViewer(req, deps);
      const v = itemDecisionVerdict(svc<WorkItemService>('workItems').get(id), viewer, answer as 'verify' | 'return');
      if (!v.ok) return void res.status(v.status).json({ item_id: id, answer, duplicate: false, result: { error: v.error } });
      const out = await decideItemAnswer(id, who.viewer.sub, answer, { reason: b.reason }, v.acting_for, requestUsesToken(req) ? { delegated: 'token' } : undefined);
      res.status(out.status).json({ item_id: id, answer, duplicate: out.duplicate === true, result: out.body });
    })().catch(next);
  });

  /**
   * #1107 问二：建立人撤回助理代建的事项（撤回权只归建立人本人，只限助理代建、还在等过目的）。
   * 不经管理门（写请求总门只放这一条路径）；认人、同源、主体启用在这里判。撤回和取消还没发出的投递在同一个事务里。
   *   401 没登录；404 看不到、不是本人建的、不是助理代建（都不说有没有这件）；403 不是启用的人；409 已经放行或撤回过
   */
  app.post('/api/work-items/:id/withdraw', { action: 'work-items.withdraw', kind: 'decide', statusNotVerdict: '按事项判：只有建立人本人能撤回助理代建、还在等过目的事项' }, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (deps.crossOriginDenied(req)) return void res.status(403).json({ error: 'work_items_cross_origin_denied' });
    const id = String(req.params.id ?? '');
    if (!ITEM_ID.test(id)) return void res.status(400).json({ error: 'work_item_id_invalid' });
    (async () => {
      // 认人只经身份服务；请求体里写的任何「我是谁」都不看
      const cookie = String(req.headers.cookie ?? '');
      if (!cookie) return void res.status(401).json({ error: 'work_items_auth_required' });
      const who = await identity().resolveViewer(cookie);
      if (!who.ok) return void (sourceDown(who) ? res.status(502).json({ error: IDENTITY_UNAVAILABLE }) : res.status(401).json({ error: 'work_items_auth_required' }));
      const principal = svc<PrincipalService>('principals').get(who.viewer.sub) as { kind?: string; status?: string } | undefined;
      if (!principal || principal.kind !== 'person' || principal.status !== 'active') return void res.status(403).json({ error: 'work_items_principal_not_active' });
      const items = svc<WorkItemService>('workItems');
      const item = items.get(id);
      // 不是本人建的、不是助理代建的，和不存在同一句（不说有没有这件事项）
      if (!item || !delegatedItemOf(item, who.viewer.sub)) return void res.status(404).json({ error: 'work_item_not_found' });
      // 是本人建的助理代建事项、但已经放行或撤回过：说清楚现在不能撤（409），不和「不存在」混成一句
      if (!canWithdrawDelegated(item, who.viewer.sub)) return void res.status(409).json({ error: 'work_item_not_held', state: item.state });
      const taskId = /^task:([1-9]\d*)$/.exec(JSON.parse(item.context).item)?.[1];
      if (!taskId || !Number.isSafeInteger(Number(taskId))) return void res.status(404).json({ error: 'work_item_not_found' });
      const actor = who.viewer.sub;
      try {
        svc<TaskCenterService>('taskCenter').applyTransition(Number(taskId), 'withdrawn', actor, { status: 'withdrawn' }, () => {
          // 事务里再判一次：读到事项之后、进事务之前被放行或撤回的，这里拦得住
          const current = items.get(id);
          if (!current || !canWithdrawDelegated(current, actor)) throw new HttpError(409, '事项已经过目或撤回', { error: 'work_item_not_held' });
          const delivery = cancelTaskCenterDeliveries(Number(taskId), actor);
          if (delivery.cancelled !== 1 || delivery.in_flight !== 0) throw new HttpError(409, '事项已经过目或撤回', { error: 'work_item_not_held' });
        });
      } catch (e) {
        if (e instanceof HttpError && e.status === 409) return void res.status(409).json({ error: 'work_item_not_held', state: items.get(id)?.state ?? null });
        throw e;
      }
      res.json({ item_id: id, state: 'cancelled', withdrawn: true });
    })().catch(next);
  });
}
