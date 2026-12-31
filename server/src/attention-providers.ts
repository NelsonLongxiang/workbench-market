/**
 * 「关注」的各个提供方（阶段八 8c）。规格见产品化文档 02 附录 8c。
 *
 * 先都写在「关注」自己的这个文件里：只读地调用各来源现有的服务和查询函数，不改来源的文件
 * （阶段三还在搬这些域）。等阶段三做完，再把提供方挪回各域插件（另排）。
 *
 * 可见性：每个提供方用那个来源旧接口现在用的同一个守卫函数（注入进来，不重写判断）。
 * 旧守卫判不过时会自己回 403，这里给它一个不落地的应答对象，只取「过没过」。
 *
 *   来源              旧接口                                   守卫                          类别
 *   change-requests   GET /api/change-requests?status=pending  adminGuard（取数用 changeRequest 服务，和旧接口同一个函数）  审核
 *   mcp-access        GET /api/mcp/access-requests?status=pending adminGuard                 授权
 *   seat-asks         GET /api/workbench-events（决定是 ask 的）adminGuard                    提问
 *   reply-rejected    没有旧接口：答复、打回任务被节点拒收（reply:rejected）  建立人本人 + 持有管理层授予的人（不认管理门）  提问（只提醒，没有答法）
 *   sop-runs          POST /api/sop/runs/:id/finish（派进来的 run 验收）  完成接口里不靠上传令牌的那两条（管理员、本机命令行）  验收
 *   tasks             GET /api/tasks（统一待办）                tasksReadAccess(adminHeaderOk) 审核
 *   principal-pending GET /api/principals/pending              主体路由的管理门               授权
 *   work-items        没有旧接口：验收 = ready（看得到这件事项的人）；过目 = held（负责人；团队没有负责人时管理层代办）  验收 / 过目
 *   bench-mcp         GET /api/bench-views/<台>/mcp-grants（台上的 MCP 授予申请）  那组路由自己的门（benchMcpDecider：先拒管理口令，再按「拍板」问判定）  授权
 *   a2a-peers         GET /api/a2a/peers（对端名片的公钥变了、等确认的）adminGuard           授权
 *   team-health       GET /api/teams（待认领、不在名册里、没有负责人的团队；名册超过阈值没更新的节点） adminGuard  过目
 *   a2a-decisions     没有旧接口：宿主推来的团队决策卡（总工、观察者提的，T8）  只给属主（持范围 * 的属主授予的人）和本机命令行  提问（宿主上拍板；节点配了决卡委托的，属主可在市场页确认）
 *   report-governance GET /api/report-governance/inbox（登记维度、发模板、换生效版、台绑定的请求）  和确认入口同一处判（mayConfirm），过期的不列  审核（在「等你拍板」页最上面确认、驳回，条目不带答法）
 *   report-review-invitations GET /api/report-governance/review-invites/:id  只给被邀请、此刻仍够格的人  审核（在「等你拍板」页右边看过正文再交）
 *   relation-proposals GET /api/relations/proposals（这个人能确认的关系提议，和确认接口同一处 confirmRefusal） 登录的人   授权
 *   areas-no-lead     没有旧接口：没有负责人的领域（pending-lead），等属主指定负责人（docs/domains-step1.md）  只有属主（本机命令行、持 owner 授予的人）  授权（只提醒，没有答法）
 *                     验收条目给看得到这件事项的人（itemRoles 的 canSee，和事项页同一个函数），mine 只对建立人为真
 */
import type express from 'express';
import { svc } from './context.ts';
import { identity } from './identity.ts';
import { collectTasks } from './tasks.ts';
import { tasksReadAccess } from './tasks-read-access.ts';
import { principalsAdmin, selfSignup } from './routes/principals.ts';
import type { LocalAccountService } from './services/local-account.ts';
import { sopRunAcceptance } from './routes/sop-run-lifecycle.ts';
import { openSeatAsks, rejectedReplies, SEAT_ASK_BATCH, SEAT_ASK_LIMIT } from './services/attention-sources.ts';
import { benchMcpDecider, benchViewsConfig } from './routes/bench-views.ts';
import { pendingBenchRequests } from './services/bench-mcp.ts';
import { requestPerson } from './request-person.ts';
import { governanceWaiting, reviewInvitationsFor } from './services/report-governance.ts';
import { buildGrantView, collectScopedWorkbenchIds } from './mcp-scope.ts';
import { MCP_TOOLS } from './mcp-tools.ts';

/** 提问回执带的选项，接在问题后面给人看（答复仍是自由文本） */
function optionsHint(json: string): string {
  try { const o = JSON.parse(json) as unknown; return Array.isArray(o) && o.length ? `（可选：${o.filter((x) => typeof x === 'string').join(' / ')}）` : ''; } catch { return ''; }
}
import { withAnswers } from './attention-answers.ts';
import { answerVia, VIA_MARK, type AttentionItem, type AttentionProvider, type AttentionService } from './services/attention.ts';
import type { ChangeRequestService } from './services/change-request.ts';
import type { McpService } from './services/mcp.ts';
import type { SopService } from './services/sop.ts';
import type { PrincipalService } from './services/principal.ts';
import type { WorkbenchService } from './services/workbench.ts';
import type { WorkItemService } from './services/work-item.ts';
import type { A2aPeerService } from './services/a2a-peers.ts';
import type { TeamService } from './services/team.ts';
import type { GrantService } from './services/grant.ts';
import type { RelationProposalService } from './services/relation-proposal.ts';
import type { AreaService } from './services/area.ts';
import { browserMarked, rawLoopback } from './surfaces.ts';
import { teamName } from './team-relation.ts';
import { delegatedBenchSelfCheck } from './services/delegated-bench.ts';
import { delegatedOnlySelfCheck } from './delegated-tools.ts';
import { assigneeColumnPresent, confirmableHere, fromOwnAssistant, proposerLabel, routedByRole, waitingCardsForPrincipal, waitingDecisionCards } from './services/a2a-decision-cards.ts';
import { hasEffectiveSeatDelegation } from './services/person-delegations.ts';
import type { NodeDecisionService } from './services/node-decisions.ts';
import { canRelease, canSee, creatorOf, holdsManagementGrant, isManagement, itemDecisionVerdict, requestViewer, stuckGoesTo, TERMINAL_STATES, turnOf, type WorkItemViewer } from './work-item-access.ts';
import { pendingAsksOfEvent } from './services/attention-sources.ts';
import { eventOfItem } from './seat-messages.ts';
import { knowledgeTreeProposalApprover } from './routes/knowledge-tree.ts';
import type { KnowledgeTreeService } from './services/knowledge-tree.ts';

export type AttentionDeps = {
  /** index.ts 的管理门（变更申请、MCP 权限申请、工作台事件用的就是它） */
  adminGuard: (req: express.Request, res: express.Response) => boolean;
  /** index.ts 的管理头判断（统一待办把它交给 tasksReadAccess） */
  adminHeaderOk: (req: express.Request) => boolean;
};

/** 不落地的应答：旧守卫判不过时写的 403 写到这里，不进「关注」的应答 */
function silentRes(): express.Response {
  const res: Record<string, unknown> = { statusCode: 200, headersSent: false };
  for (const m of ['status', 'json', 'send', 'set', 'setHeader', 'end', 'vary', 'type']) res[m] = (...a: unknown[]) => { if (m === 'status') res.statusCode = a[0]; return res; };
  return res as unknown as express.Response;
}
const passes = (guard: (req: express.Request, res: express.Response) => boolean, req: express.Request) => guard(req, silentRes());
/** 市场自己的工具是只看还是会改；别处接进来的没写 */
const TOOL_KIND: ReadonlyMap<string, string> = new Map(MCP_TOOLS.map((t) => [t.name, t.category]));
const namesIn = (json: string): string[] => { try { const v = JSON.parse(json) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; } };

/** 「停太久」条目：一次最多给几条、从索引里最多扫几条候选 */
const STUCK_LIMIT = 50, STUCK_SCAN = 1000;
const STATE_TEXT: Record<string, string> = { delivered: '已转交', accepted: '已接单', progress: '在做', waiting: '在等', blocked: '卡住了' };

const item = (x: Omit<AttentionItem, 'object' | 'phase' | 'answers' | 'mine'> & Partial<Pick<AttentionItem, 'object' | 'phase' | 'answers' | 'mine'>>): AttentionItem =>
  ({ answers: [], object: '', phase: '', mine: true, ...x });


/** 统一待办条目是哪一类（只增的 kind 字段，前端据此不把它们放进「等你审核」）：它们不是审核，没有当场的答法 */
export const TASK_KINDS = ['task', 'sop-run', 'ygl', 'a2a', 'other'] as const;
function taskKind(t: { id: string; source: string }): (typeof TASK_KINDS)[number] {
  if (t.id.startsWith('market:task-')) return 'task';
  if (t.id.startsWith('market:run-')) return 'sop-run';
  if (t.source === 'ygl-trees') return 'ygl';
  if (t.source === 'a2a') return 'a2a';
  return 'other';
}

/** 统一待办里，别的提供方已经单独列出的那几类（按「来源:id」前缀剔掉，同一条不出现两次） */
export const TASKS_DEDUPED_PREFIXES = ['change-request:'] as const;

/** #1107 B-2 的安全行为「投给别人的卡不进属主清单」靠两样撑着：卡表上有 assignee_principal 这一列（迁移成功）、
 *  「投给我的决策卡」这个提供方登记在册（收卡人有地方看）。启动自检核这两样，缺一样就拒绝启动——缺了就是「卡投出去了却没人能看到」。#1435 起同一行也核按角色投人、市场页确认的范围。 */
let attentionSources: (() => string[]) | null = null;
export function decisionCardsByPersonSelfCheck(): { ok: boolean; reason: string | null } {
  try {
    if (!assigneeColumnPresent()) return { ok: false, reason: 'a2a_decision_cards.assignee_principal-missing' };
    // #1435：收卡放开了席位类型；按角色投人、在市场页确认这两件没有跟着放开
    if (['router', 'assistant', 'future-role'].some(routedByRole) || ['assistant', 'outbound', 'future-role'].some(confirmableHere)) return { ok: false, reason: 'decision-card-scope-widened' };
    // #1107：委托表须可查询，查无本人助理分配上的有效委托时拒绝。
    if (hasEffectiveSeatDelegation('user:wm-self-probe', 0)) return { ok: false, reason: 'decision-card-delegation-widened' };
    // 别的来源、没投给他、查无此席位，都不能确认。
    const stranger = { proposer_kind: 'assistant', seat_id: 'wm-self-probe', assignee_principal: 'user:wm-self-probe', team: 'wm/canvas/self-probe', peer_root: '', key_fingerprint: '' };
    if (fromOwnAssistant('user:wm-self-probe', stranger) || fromOwnAssistant('user:wm-self-probe', { ...stranger, proposer_kind: 'router' }) || fromOwnAssistant('', { ...stranger, assignee_principal: '' })) return { ok: false, reason: 'decision-card-own-assistant-widened' };
    const sources = attentionSources ? attentionSources() : [];
    if (!sources.includes('a2a-decisions-mine') || !sources.includes('a2a-decisions')) return { ok: false, reason: 'decision-card-providers-missing' };
    // #1107：席位凭代办委托只能读
    const delegated = delegatedBenchSelfCheck();
    if (!delegated.ok) return delegated;
    // #1107：回答提问、看事项进度的工具只给凭委托的席位
    const delegatedOnly = delegatedOnlySelfCheck();
    if (!delegatedOnly.ok) return delegatedOnly;
    return { ok: true, reason: null };
  } catch (e) { return { ok: false, reason: (e as Error)?.message?.slice(0, 120) || 'error' }; }
}

export function installAttentionProviders(attention: AttentionService, deps: AttentionDeps): Array<() => void> {
  attentionSources = () => attention.sources();
  const sop = () => svc<SopService>('sop');
  // 8d：答法和「看不到时怎么拒」挂在提供方上（attention-answers.ts），这里只多包一层
  const provide = (p: AttentionProvider<express.Request>) => attention.provide(withAnswers(p, deps));
  return [
    provide({
      source: 'change-requests', label: '变更申请',
      list: (req) => passes(deps.adminGuard, req)
        // 和旧接口 GET /api/change-requests?status=pending 同一个服务函数（阶段三已收进 changeRequest 服务）
        ? (svc<ChangeRequestService>('changeRequest').listByStatus('pending') as { id: number; kind: string; slug: string; op: string; target_version: number | null; reason: string; requested_by: string; created_at: string }[]).map((r) => item({
          source: 'change-requests', source_id: String(r.id), category: 'review',
          title: `${r.kind === 'skill' ? '技能' : '台'}${r.op === 'delete' ? '删除' : '回滚'} ${r.slug}${r.reason ? `（${String(r.reason).slice(0, 60)}）` : ''}`,
          waiting_for: r.requested_by, since: r.created_at, answers: ['approve', 'reject'], link: '/market', // 审核页（/reviews）已退役（#664）：变更申请在卡片上答，要看台去市场
          detail: svc<ChangeRequestService>('changeRequest').detailOf(r),
        }))
        : null,
    }),
    provide({
      source: 'mcp-access', label: 'MCP 权限申请',
      list: (req) => {
        if (!passes(deps.adminGuard, req)) return null;
        const mcp = svc<McpService>('mcp');
        const rows = (mcp.accessRequests('pending', 200) as { id: number; session_id: number; tools: string; reason: string; created_at: string; session_name: string | null }[]).map((r) => ({ ...r, asked: namesIn(r.tools) }));
        const benches = svc<WorkbenchService>('workbench').namesByIds(collectScopedWorkbenchIds(rows.map((r) => r.asked)));
        return rows.map((r) => {
          // 登记时起了显示名的，连登记名一起写：给出去的是这一个登记
          const name = r.session_name ?? '', shown = name && mcp.callerName({ id: r.session_id, name }), session = shown && shown !== name ? `${shown}（${name}）` : name;
          // 只对一张台生效的（工具@台号）写明是哪张；别处接进来的不知道会不会改，不写 category，页面按会改提醒
          const tools = buildGrantView(r.asked, benches).map(({ tool, wid, workbench_name }) => ({ tool, category: TOOL_KIND.get(tool), ...(wid === null ? {} : { at: workbench_name?.trim() || `台 #${wid}` }) }));
          return item({
            source: 'mcp-access', source_id: String(r.id), category: 'grant',
            title: `MCP 会话 ${session || '（已删）'} 申请用市场的 ${tools.length} 个工具${tools.some((t) => t.category !== 'read') ? '（含写）' : '（只读）'}`,
            waiting_for: name ? `mcp:${name}` : '', since: r.created_at, answers: ['approve', 'reject'], link: `/mcp-gateways?access_request=${r.id}`,
            detail: { session, tools, reason: r.reason },
          });
        });
      },
    }),
    // 入口（WM_BENCH_VIEWS）关着时不登记这个来源：「关注」的应答里不出现它
    ...(benchViewsConfig().on ? [
    provide({
      // 数据视图：会话申请在某个台上用 MCP 工具。谁看得到、谁能批，和 /api/bench-views/<台>/mcp-requests/<编号> 是同一处判断：
      // 有「拍板」的人（现在是管理层）；系统管理员和管理口令看不到——台里是业务数据
      source: 'bench-mcp', label: '台的 MCP 授予申请',
      list: async (req) => {
        if (!benchMcpDecider) return null;
        // 管理层看得到全部；别的人只看得到自己有拍板授予的部门的台上的申请。一条都轮不到、又不是管理层的，整个来源不可见
        const all = await benchMcpDecider(req, silentRes(), null) !== null;
        const seen = new Map<string, boolean>();
        const rows: ReturnType<typeof pendingBenchRequests> = [];
        for (const r of pendingBenchRequests()) {
          if (!all && !seen.has(r.bench)) seen.set(r.bench, await benchMcpDecider(req, silentRes(), r.bench) !== null);
          if (all || seen.get(r.bench)) rows.push(r);
        }
        if (!all && !rows.length) return null;
        return rows.map((r) => item({
          source: 'bench-mcp', source_id: `${r.bench}:${r.id}`, category: 'grant', kind: 'bench-mcp',
          title: `MCP 会话 ${r.session || '（已删）'} 申请在「${r.bench_title}」上用 ${r.tools.length} 个工具${r.tools.some((t) => t.category === 'write') ? '（含写）' : '（只读）'}`,
          waiting_for: r.session ? `mcp:${r.session}` : '', since: new Date(r.created_at).toISOString(), answers: ['approve', 'reject'], link: '',
          // bench_registered 为 false：会话写的是一张还没开台库的卡片，批准时顺带开台库（workbench_id 是那张卡片）
          detail: { session: r.session, bench: r.bench, bench_title: r.bench_title, bench_registered: r.bench_registered, workbench_id: r.workbench_id, tools: r.tools, reason: r.reason, created_at: r.created_at },
          // 能批的人（管理层）多半不是管理员，过不了答复入口前面的写请求总门：卡片照这个地址答，判断和答复入口转过去的是同一处
          answer_via: answerVia('POST', `/api/bench-views/${r.bench}/mcp-requests/${r.id}`, {
            approve: { body: { approve: true, [VIA_MARK]: true }, input: { note: { to: 'note', max: 500 } } },
            reject: { body: { approve: false, [VIA_MARK]: true }, input: { note: { to: 'note', required: true, max: 500 } } },
          }),
        }));
      },
    }),
    ] : []),
    provide({
      source: 'seat-asks', label: '席位的提问',
      // 看得到这件事项的人看得到它的提问（canSee）；答法只给 itemDecisionVerdict 认的人（建立人本人、持有管理层授予的人代办），
      // 和答复入口、详情的 can.answer 同一处。过了管理门而没有管理层授予的，看得到、答不了
      list: async (req) => {
        const admin = passes(deps.adminGuard, req);
        const viewer = await requestViewer(req, admin);
        if (!admin && !viewer.principal) return null;
        const items = svc<WorkItemService>('workItems');
        // 全库还没答的提问（不按最近多少个事件截断），按提问先后分批往后取，每批按可见性过滤后累加：
        // 凑满这个人看得到的上限后，再往后看还有没有他看得到的，有才标 more。more 只反映他看得到的那些——
        // 一条都看不到的人，应答和全库没有提问时一样
        const list: AttentionItem[] = [];
        let more = false;
        for (let after: { asked_at: string; delivery_id: number } | null = null; ;) {
          const batch = openSeatAsks(after, SEAT_ASK_BATCH);
          for (const a of batch) {
            const w = items.get(`wi_${a.event_id}`);
            if (!w || !canSee(w, viewer)) continue;
            if (list.length >= SEAT_ASK_LIMIT) { more = true; break; }
            list.push(item({
              source: 'seat-asks', source_id: String(a.delivery_id), category: 'ask',
              title: `${a.target_team} 问：${a.question || '（没写问题）'}${optionsHint(a.options)}`,
              waiting_for: a.ask_kind === 'receipt' ? (a.asked_by || a.target_team) : a.asked_by ? `receiver:${a.asked_by}` : a.target_team, since: a.asked_at,
              answers: itemDecisionVerdict(w, viewer, 'answer').ok ? ['answer'] : [],
              link: `/work-items/wi_${a.event_id}`,
              // 提问轮到的是建立人：代办的人（管理层）在这里 mine 为假
              mine: turnOf(w, viewer).answer, creator: creatorOf(w), cockpit_id: w.cockpit_id ?? null,
            }));
          }
          if (more || batch.length < SEAT_ASK_BATCH) break;
          const last = batch[batch.length - 1]!;
          after = { asked_at: last.asked_at, delivery_id: Number(last.delivery_id) };
        }
        return more ? { items: list, total: list.length, more } : list;
      },
    }),
    provide({
      // 节点没收下你的答复（答复、打回任务回了 rejected）：给建立人冒一条，让他重发或改用别的办法。只是提醒，没有当场的答法；
      // 谁看得到（协调方 2026-11-13 定）：建立人本人，加上持有管理层授予的人（holdsManagementGrant）。不认管理门：
      // 管理口令、没有管理层授予的身份来源管理员都看不到——重发、改办法是替建立人做的业务决定，和代办同一个口径。
      // 事项到了终态、同一投递之后又发过子任务的不列
      source: 'reply-rejected', label: '节点没收下的答复',
      list: async (req) => {
        const viewer = await requestViewer(req, passes(deps.adminGuard, req));
        if (!viewer.principal) return null;
        const grant = holdsManagementGrant(viewer.principal);
        const items = svc<WorkItemService>('workItems');
        const out: AttentionItem[] = [];
        for (const r of rejectedReplies()) {
          const w = items.get(`wi_${r.event_id}`);
          if (!w || TERMINAL_STATES.includes(w.state)) continue;
          const mine = items.creatorCheck(w.id, viewer.principal) === 'ok';
          if (!grant && !mine) continue;
          out.push(item({
            source: 'reply-rejected', source_id: String(r.log_id), category: 'ask',
            title: `${r.target_team} 没收下你的答复${r.summary ? `：${r.summary}` : ''}——可以重发，或改用别的办法`,
            waiting_for: mine ? viewer.principal : (w.creator_principal ?? ''), since: r.at, answers: [],
            link: `/work-items/${w.id}`, mine, creator: creatorOf(w),
          }));
        }
        return out;
      },
    }),
    provide({
      // 别的节点经 A2A 派进来、还在跑的 SOP run：验收通过就是完成它（和完成接口同一处判断）。旧的 SOP 交付空间页已弃用，在这里当场办。
      // 谁看得到、谁能办：不靠这个 run 的上传令牌就能写 run 的人（管理员、本机命令行），和完成接口同一处（sopRunAcceptance.allowed）
      source: 'sop-runs', label: '待验收的派单执行',
      list: async (req) => {
        if (!sopRunAcceptance || !(await sopRunAcceptance.allowed(req))) return null;
        const out: AttentionItem[] = [];
        for (const r of sop().runsDispatched() as { id: number; sop_slug: string; updated_at: string }[]) {
          const detail = await sopRunAcceptance.detail(r.id);
          const by = detail.dispatcher as { team: string; caller: string };
          out.push(item({
            source: 'sop-runs', source_id: String(r.id), category: 'accept', kind: 'sop-run',
            title: `${String(detail.sop_title || r.sop_slug)} 第 ${r.id} 次执行待验收`,
            waiting_for: by.caller || by.team || '', since: r.updated_at, answers: ['finish'],
            link: `/sops/${encodeURIComponent(r.sop_slug)}/runs/${r.id}`, object: r.sop_slug, detail,
          }));
        }
        return out;
      },
    }),
    provide({
      source: 'tasks', label: '任务中心收件（统一待办）',
      list: async (req) => {
        const access = await tasksReadAccess(deps.adminHeaderOk(req), String(req.headers.cookie ?? ''));
        if (!access.ok) {
          if (access.http >= 500) throw new Error(access.error);
          return null;
        }
        const payload = await collectTasks(sop() as never, access.scope, 'attention');
        // 同一件事在「等你拍板」里只出现一次，以事项为准：任务中心的任务已经有对应事项的（安排的、旧录入路径发布的都算），
        // 统一待办那一条不再列。只在「关注」聚合这里剔，/api/tasks 本身不变
        const taskIdOf = (id: string) => { const m = /^market:task-([1-9]\d{0,15})$/.exec(id); return m ? Number(m[1]) : null; };
        const withItems = svc<WorkItemService>('workItems').taskIdsWithItems(payload.tasks.map((t) => taskIdOf(t.id)).filter((n): n is number => n !== null));
        // 待验收的派单 run：看得到「sop-runs」这个来源的人（能当场验收的），统一待办里的那一条不再列，以「sop-runs」为准
        const accept = sopRunAcceptance && await sopRunAcceptance.allowed(req)
          ? new Set((sop().runsDispatched() as { id: number }[]).map((r) => `market:run-${r.id}`)) : new Set<string>();
        const runIdOf = (id: string) => { const m = /^market:run-([1-9]\d{0,15})$/.exec(id); return m ? Number(m[1]) : null; };
        const filtered = payload.tasks
          .filter((t) => t.status !== 'done' && !TASKS_DEDUPED_PREFIXES.some((p) => t.id.startsWith(p)))
          .filter((t) => { const n = taskIdOf(t.id); return n === null || !withItems.has(n); })
          .filter((t) => !accept.has(t.id));
        const runIds = filtered.map((t) => runIdOf(t.id)).filter((n): n is number => n !== null);
        // #1087 第四项：为进行中的 SOP run 补齐真实更新时间（since），供首页与关注页折叠超过 7 天的未指派陈旧运行；/api/tasks 本身不变
        const runSince = new Map<string, string>();
        if (runIds.length > 0) {
          for (const r of sop().runsRunning(runIds) as { id: number; updated_at?: string | null }[]) {
            if (typeof r.updated_at === 'string' && r.updated_at.trim()) {
              runSince.set(`market:run-${r.id}`, r.updated_at.trim());
            }
          }
        }
        // 流程执行去它的记录页：继续执行、作废都在那里（统一待办给的执行页地址不是站内页面，卡片上点不了）
        const linkOf = (t: { id: string; link?: string | null; project?: string | null }) => {
          const run = runIdOf(t.id);
          return run === null ? t.link ?? null : `/sops/${encodeURIComponent(t.project ?? '')}/runs/${run}`;
        };
        const rows = filtered.map((t) => item({
          source: 'tasks', source_id: t.id, category: 'review', title: t.title, waiting_for: t.source,
          since: runSince.get(t.id) ?? '', answers: [], link: linkOf(t), object: t.project ?? '', // 非 SOP run 的统一待办信封无开始时间；统一待办页已退役（#664），没给链接的就不给
          kind: taskKind(t),
        }));
        const degraded = [payload.sources.market, payload.sources.a2a]
          .some((meta) => meta && !meta.ok && meta.error !== 'source_not_authorized');
        return degraded ? { items: rows, total: rows.length, degraded: true } : rows;
      },
    }),
    provide({
      source: 'principal-pending', label: '待对接清单',
      list: async (req) => {
        if (!principalsAdmin || !(await principalsAdmin(req, silentRes()))) return null;
        // 绑在非人主体上的：对接（bind）一定是 409，不给这个答法，标题里说清楚要先解绑那条外部身份。
        // 自己注册的站内账号：对接也是 409（只能核准新建一个人），不给这个答法，送去「账号」页核准或拒绝
        const out = svc<PrincipalService>('principals').pending().map((p) => {
          const signup = selfSignup(p.provider, p.external_id);
          return item({
            source: 'principal-pending', source_id: `${p.provider}:${p.external_id}`, category: 'grant',
            title: p.reason === 'bound-to-non-person'
              ? `${p.display_name || p.external_id}（${p.provider}）这个账号绑在非人主体（席位、节点）上，不能拿来登录；要让本人登录，先解绑那条外部身份`
              : signup ? `自己注册的账号 ${p.external_id}${p.display_name && p.display_name !== p.external_id ? `（自填显示名「${p.display_name}」）` : ''}等核准：去「账号」页签的「待核准的注册」核准（新建一个人）或拒绝`
              : `${p.display_name || p.external_id}（${p.provider}）等对接到主体`,
            waiting_for: `${p.provider}:${p.external_id}`,
            since: p.last_seen, answers: p.reason === 'bound-to-non-person' || signup ? [] : ['bind'],
            link: signup ? '/access?tab=accounts' : null, // 别的没有对应的页面：在卡片上当场办（link 只放站内页面路径，不放接口地址）
            phase: signup ? 'self-signup' : '',
          });
        });
        // 等核准的自己注册账号到了上限：注册暂停着，提醒管理员去核准或拒绝
        let full: ReturnType<LocalAccountService['signupFull']> | null = null;
        try { full = svc<LocalAccountService>('localAccounts').signupFull(); } catch { full = null; }
        if (full?.full) out.unshift(item({
          source: 'principal-pending', source_id: 'local:signup-paused', category: 'grant',
          title: `自己注册已暂停：等核准的账号到了上限（${full.pending} / ${full.max} 个），新注册回「暂停」；核准或拒绝一些之后自动恢复`,
          waiting_for: 'local', since: '', answers: [], link: '/access?tab=accounts', phase: 'signup-paused',
        }));
        return out;
      },
    }),
    provide({
      source: 'work-items', label: '事项的验收和过目',
      list: async (req) => {
        const items = svc<WorkItemService>('workItems');
        const admin = passes(deps.adminGuard, req);
        const viewer = await requestViewer(req, admin);
        if (!admin && !viewer.principal) return null;
        const out: AttentionItem[] = [];
        // 验收：看得到这件事项的人（itemRoles：建立人、成员的主人、负责人、管理层）都看得到这一条，mine 只对轮到的人（建立人）为真；
        // 负责人在「别人的事，你可以代办」里看到本团队的。今天的管理员迁移后是管理层，看到的和原来一样（全部）
        for (const w of items.list({ state: 'ready' })) {
          if (!canSee(w, viewer)) continue;
          // 答法只给答得了的人（itemDecisionVerdict，和答复入口、详情的 can 同一处）：建立人本人和持有管理层授予的人两种都有；
          // 负责人只有退回；看得到但答不了的（只过了管理门的）只列不给答法，免得点下去被拒
          const answers = itemDecisionVerdict(w, viewer, 'verify').ok ? ['verify', 'return'] : itemDecisionVerdict(w, viewer, 'return').ok ? ['return'] : [];
          out.push(item({ source: 'work-items', source_id: w.id, category: 'accept', title: w.title, waiting_for: w.target_team || w.seat || w.created_by, since: w.updated_at, answers, link: `/work-items/${w.id}`, object: w.object, phase: w.phase,
            mine: turnOf(w, viewer).verify, creator: creatorOf(w), cockpit_id: w.cockpit_id }));
        }
        // 过目（规范 14 第九节）：只给能放行的人——负责人、团队没有负责人时代办的管理层、勾了先过目的建立人（canRelease，和详情的 can.release 同一处）。
        // 放行带 answer_via 直接调 POST /api/work-items/:id/release：负责人多半不是管理员，过不了「关注」答复入口前面的写请求总门。
        // 撤回还是任务中心的管理员接口，只给过了管理门的人
        // 过了管理门、又放不了的（管理口令、没有管理层授予的管理员）：照旧列出来，只给撤回，不给放行
        for (const w of items.list({ state: 'held' })) {
          const release = canRelease(w, viewer);
          if (!release && !admin) continue;
          const answers = [...(release ? ['release'] : []), ...(admin ? ['withdraw'] : [])];
          out.push(item({ source: 'work-items', source_id: w.id, category: 'glance', title: w.title, waiting_for: w.created_by, since: w.created_at, answers, link: `/work-items/${w.id}`, object: w.object, phase: w.phase,
            mine: turnOf(w, viewer).release, creator: creatorOf(w), cockpit_id: w.cockpit_id, ...(release ? { answer_via: answerVia('POST', `/api/work-items/${w.id}/release`, { release: { body: { [VIA_MARK]: true } } }) } : {}) }));
        }
        return out;
      },
    }),
    provide({
      // 停太久的事项（规范 14 第九节「卡住的冒给负责人，没有负责人冒给管理层」）：没有当场的答法，到事项页去催；不算进角标，汇总里单独数。
      // 一次最多给 STUCK_LIMIT 条（按停得最久的排），total 是这个人一共有几条；候选从 (state, updated_at) 索引里按停得最久取，最多 STUCK_SCAN 条
      // 已知的限度：停太久的候选全库超过 STUCK_SCAN 条时，只在停得最久的这些里数，total（和 stuck_count）会偏少。冒给谁要逐件判（负责人、管理层授予），
      // 一条计数 SQL 表达不了；到那个量级时另做按团队的计数
      source: 'work-items-stuck', label: '停太久的事项', stuck: true,
      list: async (req) => {
        const admin = passes(deps.adminGuard, req);
        const viewer = await requestViewer(req, admin);
        if (!viewer.principal && !viewer.management) return null;
        const items = svc<WorkItemService>('workItems');
        const hours = items.stuckThresholdHours();
        const now = Date.now();
        const mine = items.stuckCandidates(now, STUCK_SCAN).filter((w) => {
          const ev = eventOfItem(w);
          if (ev && pendingAsksOfEvent(ev).length > 0) return false; // 在等答复的提问另有席位提问条目
          return stuckGoesTo(w, viewer);
        });
        const stalled = (t: string) => Math.floor((now - Date.parse(t.replace(' ', 'T') + 'Z')) / 3_600_000);
        return {
          total: mine.length,
          items: mine.slice(0, STUCK_LIMIT).map((w) => item({
            source: 'work-items-stuck', source_id: w.id, category: 'glance',
            title: `${w.title}在「${STATE_TEXT[w.state] ?? w.state}」停了 ${stalled(w.updated_at)} 小时（超过 ${hours} 小时算停太久）`,
            waiting_for: w.seat || w.target_team, since: w.updated_at, link: `/work-items/${w.id}`, object: w.object, phase: w.phase,
            creator: creatorOf(w),
          })),
        };
      },
    }),
    provide({
      source: 'a2a-peers', label: '对端公钥待确认',
      // 对端名片上的公钥变了：不自动接受（钉住的还是旧公钥），等管理员对过指纹再确认。只有管理员看得到。投递、入站的拦截由阶段七接上 canDeliver 后生效，标题里不说已挂起
      list: (req) => passes(deps.adminGuard, req)
        ? svc<A2aPeerService>('a2aPeers').list({ status: 'key_changed' }).map((p) => item({
          source: 'a2a-peers', source_id: p.id, category: 'grant',
          title: `对端 ${p.root_url}（${p.zone || '未知域'}）的名片公钥变了：旧 ${p.key_fingerprint.slice(0, 19)}… → 新 ${p.pending_fingerprint.slice(0, 19)}…，向对端核对新指纹后，在这里填入完整指纹确认，或者停用这个对端`,
          // 市场里没有对端登记表的页面：不给链接，当场办——确认新公钥（要填完整的新指纹，和对端核对过才填得出）、停用（要写理由）。
          // 两个答法直接调对端登记表的接口，那边照旧只认管理员、核指纹
          waiting_for: p.root_url, since: p.updated_at, answers: ['confirm-key', 'disable'], link: null,
          answer_via: { method: 'POST', path: `/api/a2a/peers/${encodeURIComponent(p.id)}/confirm-key`, answers: {
            'confirm-key': { body: { [VIA_MARK]: true }, input: { fingerprint: { to: 'fingerprint', required: true, max: 71 } } },
            disable: { path: `/api/a2a/peers/${encodeURIComponent(p.id)}/disable`, body: { [VIA_MARK]: true }, input: { reason: { to: 'reason', required: true, max: 500 } } },
          } },
        }))
        : null,
    }),
    provide({
      // 没有负责人的领域：负责人只由属主指定（起草、放行都只有属主），所以只给属主看；管理口令对不到人，不算属主
      source: 'areas-no-lead', label: '没有负责人的领域',
      list: async (req) => {
        const cli = !browserMarked(req) && rawLoopback(req);
        const viewer = cli ? null : await requestViewer(req, false);
        if (!cli && !(viewer?.principal && svc<GrantService>('grants').isOwner(viewer.principal))) return null;
        const a = svc<AreaService>('areas');
        return a.withoutLead().map((x) => {
          const why = a.leadMissingReason(x.id);
          return item({
            source: 'areas-no-lead', source_id: x.id, category: 'grant',
            title: `领域「${x.name}」${why ? `没有负责人了（${why}）` : '还没有负责人'}：在这之前不能在这个领域触发、验收。给它起草一条领域负责人的授予并放行`,
            waiting_for: x.id, since: new Date(x.updated_at).toISOString(), answers: [], link: '/access', object: x.id, phase: why ? 'lead-missing' : 'no-lead-yet',
          });
        });
      },
    }),
    provide({
      // 团队和名册的毛病：只有管理员看得到；没有当场的答法（认领、指定负责人在团队页做）。页面不显示节点标识，用节点名
      source: 'team-health', label: '团队与名册',
      list: (req) => {
        if (!passes(deps.adminGuard, req)) return null;
        const t = svc<TeamService>('teams');
        const what = { unclaimed: '待认领', 'off-roster': '不在节点名册里了', 'node-changed': '对应的节点换了，原来的认领不算数了', 'lead-vacant': '没有负责人' } as const;
        const teamsOut = t.needingAttention().map((x) => {
          const node = t.nodeInfo(x.host);
          return item({
            source: 'team-health', source_id: `team:${x.host}:${x.team}`, category: 'glance',
            title: `团队 ${teamName(x.team) || '（没有名字）'}${node.node_name ? `（来自 ${node.node_name}）` : ''}${what[x.status]}`,
            waiting_for: node.node_name ?? '', since: node.roster_received_at ?? '', link: '/team', object: x.team, phase: x.status,
          });
        });
        const stale = t.staleRosters().map((r) => item({
          source: 'team-health', source_id: `roster:${r.host}`, category: 'glance',
          title: `${r.node_name ? `节点 ${r.node_name}` : '一个节点'}的团队名册超过 ${t.rosterStaleMinutes()} 分钟没更新（最近一次收到：${r.roster_received_at}）；团队已经拆了的，到团队页移除`,
          waiting_for: r.node_name ?? '', since: r.roster_received_at, link: '/team', phase: 'roster-stale',
        }));
        return [...stale, ...teamsOut];
      },
    }),
    provide({
      // 团队归属记在旧节点上、现在不算数的（名册被清后别的节点报了同一个号、换了钥、对端停用，或者存量回填不上）：给管理员和管理层列出来，
      // 在团队页重新认领、指定负责人、分配成员（重新做时旧的那几行自动结束）。只给数，不给节点标识
      source: 'team-binding', label: '团队归属要重新确认',
      list: async (req) => {
        const admin = passes(deps.adminGuard, req);
        const viewer = await requestViewer(req, admin);
        if (!admin && !viewer.management) return null;
        const t = svc<TeamService>('teams');
        return t.staleBindings().map((x) => {
          const node = t.nodeInfo(x.host);
          const parts = [x.claim ? '认领' : '', x.leads ? `${x.leads} 个负责人` : '', x.assignments ? `${x.assignments} 个成员分配` : ''].filter(Boolean).join('、');
          return item({
            source: 'team-binding', source_id: `${x.host}:${x.team}`, category: 'glance',
            title: `团队 ${teamName(x.team) || '（没有名字）'}${node.node_name ? `（来自 ${node.node_name}）` : ''}的${parts}记在原来的节点上，节点已经变了，这些不算数了，请重新确认`,
            waiting_for: node.node_name ?? '', since: node.roster_received_at ?? '', link: '/team', object: x.team, phase: 'node-changed',
          });
        });
      },
    }),
    provide({
      // 报告治理的请求：只列这个人此刻能确认的（和 /api/report-governance/inbox 同一处判）。确认、驳回在「等你拍板」页最上面，这里只管有几件、是哪件
      source: 'report-governance', label: '报告治理',
      async list(req) {
        const { principal } = await requestPerson(req);
        if (!principal) return null;
        return governanceWaiting(principal).map(row => item({
          source: 'report-governance', source_id: row.id, category: 'review',
          title: row.title, object: row.object, waiting_for: row.by, since: new Date(row.created_at).toISOString(), link: '/attention',
        }));
      },
    }),
    provide({
      source: 'report-review-invitations', label: '报告模板复核',
      async list(req) {
        const person = await requestPerson(req);
        const principal = person.principal;
        if (!principal) return null;
        return reviewInvitationsFor(principal).map(row => item({
          source: 'report-review-invitations', source_id: row.id, category: 'review',
          title: '复核报告模板第 ' + row.version + ' 版', object: row.dimension, waiting_for: principal,
          since: new Date(row.created_at).toISOString(), link: '/attention?item=' + encodeURIComponent('report-review-invitations:' + row.id),
        }));
      },
    }),
    provide({
      // 关系的提议：只列这个人能确认的（和确认接口同一处 confirmRefusal）；确认在团队页、部门页经 /api/relations/proposals 做
      source: 'relation-proposals', label: '关系的提议',
      list: async (req) => {
        const cli = !browserMarked(req) && rawLoopback(req);
        let principal: string | null = null;
        const cookie = String(req.headers.cookie ?? '');
        if (cookie) { const who = await identity().resolveViewer(cookie); if (who.ok) principal = svc<PrincipalService>('principals').principalOf(identity().providerName() ?? '', who.viewer.login) ?? who.viewer.sub; }
        if (!cli && !principal) return null;
        const actor = { by: cli ? 'cli' : principal!, principal, owner: cli || svc<GrantService>('grants').isOwner(principal) };
        const ps = svc<RelationProposalService>('relationProposals');
        const what = { 'dept-lead': '部门负责人', 'team-lead': '团队负责人', 'team-claim': '团队认领', 'team-area-add': '团队协作领域' } as const;
        return ps.list().filter((p) => p.status === 'pending' && ps.confirmRefusal(p, actor) === null).map((p) => item({
          source: 'relation-proposals', source_id: String(p.id), category: 'grant',
          title: `${what[p.kind]}：${p.kind === 'team-claim' ? `团队 ${teamName(p.team) || '（没有名字）'} → ${p.department_id}` : p.kind === 'team-area-add' ? `团队 ${teamName(p.team) || '（没有名字）'} + 协作领域 ${p.department_id}` : `${p.principal_id}${p.kind === 'dept-lead' ? ` 做部门 ${p.department_id} 的负责人` : ` 做团队 ${teamName(p.team) || '（没有名字）'} 的负责人`}`}（${p.proposed_by} 提议）`,
          waiting_for: p.proposed_by, since: new Date(p.proposed_at).toISOString(), link: '/team', phase: p.kind,
        }));
      },
    }),
    provide({
      // #1107 B-2：投给我的卡——assignee_principal 精确等于当前登录人（席位分给我的）。管理员看全部（下面那个提供方），这里只给「我的」。
      // 命令行与属主：属主在下面那个提供方看全部；本机命令行不重复列（免得同一张卡出现两遍）。
      source: 'a2a-decisions-mine', label: '投给我的决策卡',
        list: async (req) => {
          const cli = !browserMarked(req) && rawLoopback(req);
          let principal: string | null = null;
          const cookie = String(req.headers.cookie ?? '');
          if (cookie) { const who = await identity().resolveViewer(cookie); if (who.ok) principal = svc<PrincipalService>('principals').principalOf(identity().providerName() ?? '', who.viewer.login) ?? who.viewer.sub; }
          if (cli || !principal) return null;                       // 命令行走全量提供方；未登录不给
          if (svc<GrantService>('grants').isOwner(principal)) return null; // 属主由「团队的决策卡」全量提供方看，避免同一张卡出现两遍
          const cards = waitingCardsForPrincipal(principal);
          // #1107：自己助理提的卡、节点配了决卡委托的，本人可以在市场页上确认
          const decisions = svc<NodeDecisionService>('nodeDecisions');
          const confirm = new Set<string>();
          for (const c of cards) {
            if (decisions.ownAssistant(principal, c) && await decisions.paired(c.peer_root, c.key_fingerprint)) confirm.add(`${c.key_fingerprint}\n${c.team}\n${c.card_id}`);
          }
          return cards.map((c) => item({
            source: 'a2a-decisions-mine', source_id: `${c.key_fingerprint.slice(0, 12)}:${c.team}:${c.card_id}`, category: 'ask', kind: 'a2a-decision',
            title: `[${c.level}] ${proposerLabel(c.proposer_kind)}（${teamName(c.team) || c.team}）：${c.question.slice(0, 80)}`,
            waiting_for: `team:${c.team}`, since: c.created_at, link: '',
            detail: {
              host: c.host_name, team: c.team, proposer_kind: c.proposer_kind, level: c.level, question: c.question, options: c.options,
              recommended: c.recommended, reason: c.reason, files: c.files, created_at: c.created_at,
              decide_at: c.decide_at === '' ? '' : `${c.peer_root}${c.decide_at}`,
              assignee_principal: c.assignee_principal,
              ...(confirm.has(`${c.key_fingerprint}\n${c.team}\n${c.card_id}`) ? { confirm: { key_fingerprint: c.key_fingerprint, team: c.team, card_id: c.card_id, rev: c.rev } } : {}),
            },
          }));
        },
      }),
    provide({
      // 团队的决策卡（观察者落地 T8）：宿主在卡建立、定了、丢弃时推来（/a2a/direct 的 decision-card 分流），这里只列还在等的。
      // 只给属主看：卡是「给属主的」。缺省给去宿主拍板的链接；节点配了决卡委托的（#1107 A），属主可以在市场页上确认（detail.confirm）。
      // 认属主和「关系的提议」同一个口径：本机命令行，或持范围 * 的属主授予的登录主体；管理层、系统管理员、管理口令都看不到
      source: 'a2a-decisions', label: '团队的决策卡',
      list: async (req) => {
        const cli = !browserMarked(req) && rawLoopback(req);
        let principal: string | null = null;
        const cookie = String(req.headers.cookie ?? '');
        if (cookie) { const who = await identity().resolveViewer(cookie); if (who.ok) principal = svc<PrincipalService>('principals').principalOf(identity().providerName() ?? '', who.viewer.login) ?? who.viewer.sub; }
        const owner = Boolean(principal && svc<GrantService>('grants').isOwner(principal));
        if (!cli && !owner) return null;
        // #1107 B-2：分配给具体人的卡不再进属主清单（投给谁谁看）；分配给属主本人或未分配的照旧。命令行是管理视角，看全部。
        // 评审 7493510841 M3：归属人已不是在用的人（停用、删掉），这张卡对谁都不可见——读取时回落，仍列给属主
        const cards = waitingDecisionCards(cli ? undefined : { principal });
        // #1107 A：属主本人登录、这个节点配了决卡委托的，条目带上确认要指认的那张卡和版本；命令行和没配的只给宿主链接
        const paired = new Map<string, boolean>();
        if (owner) {
          for (const c of cards) {
            const node = `${c.peer_root}\n${c.key_fingerprint}`;
            if (!paired.has(node)) paired.set(node, await svc<NodeDecisionService>('nodeDecisions').paired(c.peer_root, c.key_fingerprint));
          }
        }
        return cards.map((c) => item({
          source: 'a2a-decisions', source_id: `${c.key_fingerprint.slice(0, 12)}:${c.team}:${c.card_id}`, category: 'ask', kind: 'a2a-decision',
          title: `[${c.level}] ${proposerLabel(c.proposer_kind)}（${teamName(c.team) || c.team}）：${c.question.slice(0, 80)}`,
          waiting_for: `team:${c.team}`, since: c.created_at, link: '',
          detail: {
            host: c.host_name, team: c.team, proposer_kind: c.proposer_kind, level: c.level, question: c.question, options: c.options,
            recommended: c.recommended, reason: c.reason, files: c.files, created_at: c.created_at,
            // 宿主上拍板的页面：宿主给的是路径，这里拼它登记的根地址
            decide_at: c.decide_at === '' ? '' : `${c.peer_root}${c.decide_at}`,
            ...((confirmableHere(c.proposer_kind) || (owner && svc<NodeDecisionService>('nodeDecisions').ownAssistant(principal!, c))) && paired.get(`${c.peer_root}\n${c.key_fingerprint}`) ? { confirm: { key_fingerprint: c.key_fingerprint, team: c.team, card_id: c.card_id, rev: c.rev } } : {}),
          },
        }));
      },
    }),
    provide({
      // 知识树待审分叉：用知识树路由同一处审批判定（knowledge-tree.meta-manage），只有管理员看得到、批得了；
      // 首页「要你动手」与「等你拍板」直接点「同意，长出来」或「不同意」，不另造一套待办系统
      source: 'knowledge-tree-proposals', label: '知识树待审分叉',
      list: async (req) => {
        if (!knowledgeTreeProposalApprover || !(await knowledgeTreeProposalApprover(req))) return null;
        const rows = await svc<KnowledgeTreeService>('knowledgeTree').listProposals('pending');
        return rows.map((p) => item({
          source: 'knowledge-tree-proposals',
          source_id: String(p.id),
          category: 'review',
          kind: 'knowledge-tree-proposal',
          title: `知识树待审分叉「${p.name}」`,
          waiting_for: p.proposed_by_name,
          since: new Date(p.proposed_at).toISOString(),
          answers: ['approve', 'reject'],
          link: `/knowledge-tree?proposal=${p.id}`,
          detail: {
            id: p.id,
            name: p.name,
            parent_id: p.parent_id,
            parent_path: p.parent_path,
            meta_domain_id: p.meta_domain_id,
            meta_domain_name: p.meta_domain_name,
            // 新写的写明和树上哪条相近、数量差在哪，点同意之前就看得到；逐字对的全文在知识树的审核窗里
            initial_knowledge: p.initial_knowledge.map(({ near, ...k }) => ({ ...k, ...(near ? { near: { knowledge_id: near.knowledge_id, term: near.term, same: near.same, amounts: near.amounts, ...(near.pieces ? {} : { pieces: null }) } } : {}) })),
            why: p.why,
            proposed_by_name: p.proposed_by_name,
            proposed_at: p.proposed_at,
          },
          answer_via: {
            method: 'POST',
            path: `/api/knowledge-tree/proposals/${p.id}/approve`,
            answers: {
              approve: { path: `/api/knowledge-tree/proposals/${p.id}/approve`, body: {} },
              reject: { path: `/api/knowledge-tree/proposals/${p.id}/reject`, body: {}, input: { reason: { to: 'reason', required: true, max: 500 } } },
            },
          },
        }));
      },
    }),
  ];
}
