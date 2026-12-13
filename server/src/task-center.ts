// 任务中心：内置的任务录入模板（种子）、中心总开关、任务的读视图，以及「安排一件事」（POST /api/work-items）。
// 旧的「录入 run → 管理员发布」路径已退役：发布入口删了，任务只经「安排一件事」建。
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assignableTeams, initWorkbenchEvents, recordTaskCenterEvent } from './workbench-events.ts';
import { svc } from './context.ts';
import { centerSwitchValue, insertTaskCenterSeed, taskCenterSeedApp, type TaskCenterService } from './services/task-center.ts';
import type { SettingService } from './services/setting.ts';
import { COCKPIT_ID_MAX, itemIdForEvent, PRIORITIES, priorityOf, type WorkItemService } from './services/work-item.ts';
import type { CockpitService } from './services/cockpit.ts';
import { directedSeatsDeclared } from './a2a.ts';
import { peerRootOf, type A2aPeerService } from './services/a2a-peers.ts';
import { rosterHostOfRoot, rosterSeatById } from './services/a2a-roster.ts';
import { relationOf } from './team-relation.ts';
import { canDispatchWithoutReview } from './work-item-access.ts';
import { ATTACHMENTS_PER_ITEM, bindAttachments, ownUnbound } from './services/work-item-attachments.ts';
import { AREA_ID_RE, type AreaService } from './services/area.ts';
import type { GrantService } from './services/grant.ts';
import type { WorkItemMaterialService } from './services/work-item-material.ts';

export const taskCenterSteps = [
  { key: 'title', title: '任务标题' }, { key: 'intent', title: '任务意图' },
  { key: 'references', title: '基准材料' }, { key: 'deliverable', title: '提交物要求' },
  { key: 'target', title: '目标 SOP 台' }, { key: 'due', title: '截止日期' },
];
export function initializeTaskCenter(appsRoot: string) {
  initWorkbenchEvents(); // 发布与工作台事件同事务：任务中心在哪里初始化，事件表就在哪里建
  // tasks 的补列与收件索引在 db.ts（和 tasks 表放在一起）
  // task_center_events 的建表和只增触发器在 db.ts
  // task_events 的三道只增触发器（改、删、覆盖）在 db.ts，和表放在一起
  const existing = taskCenterSeedApp();
  if (existing) {
    if (existing.kind !== 'sop') throw new Error('task-center seed slug is occupied by a non-SOP app');
    return; // manual versions/status are authoritative; never overwrite on restart
  }
  const manifest = JSON.stringify({ title: '任务中心', meta: 'task-center', steps: taskCenterSteps.map(s=>({...s,body:'<label>'+s.title+'<textarea data-field="value"></textarea></label>'})) }, null, 2);
  const dir = join(appsRoot,'task-center','v1');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'sop.yaml'),manifest); // no app record: repair an orphan initial seed file
  insertTaskCenterSeed(randomBytes(4).toString('hex'), Buffer.byteLength(manifest));
}
export function taskCenterPolicy() {
  return {agent_dispatch_enabled: centerSwitchValue() === 'on'};
}
/** #309 phase2：公开任务列表/未授权详情只回显式元数据，不带 payload_json/内部路径/未来新增列。 */
export function taskListView(row: any) {
  const agent_dispatch = row.agent_dispatch_enabled === 1;
  return { id: row.id, title: row.title, kind: row.kind, status: row.status, enabled: row.enabled,
    created_at: row.created_at, updated_at: row.updated_at, published_at: row.published_at,
    intake_run_id: row.intake_run_id, template_version: row.template_version,
    agent_dispatch, agent_dispatch_effective: row.status === 'published' && agent_dispatch && taskCenterPolicy().agent_dispatch_enabled };
}
export function taskView(row: any) {
  const agent_dispatch = row.agent_dispatch_enabled === 1;
  return {...row, agent_dispatch, agent_dispatch_effective: row.status === 'published' && agent_dispatch && taskCenterPolicy().agent_dispatch_enabled};
}
// ---------- 「安排一件事」：登录的人直接建一件事项（POST /api/work-items） ----------
/**
 * 建 tasks 行，同一事务里 recordTaskCenterEvent 记事件和投递；事项、held → 放行 → 派出、撤回全是现成的。
 * 建立人是本人（requester 记进 recorded，事项服务照 8f 的规则认）。
 *   · 派给：只能是 assignableTeams()（绑在任务中心上的通知绑定），投递只发给这一个团队
 *   · 先过目：中心总开关开启时，整队派发的派单人有放行权则直接派出。其他人缺省 held，只有 review:false 且员工直派开启才直接派出。
 *   · 幂等：同一个人同一个 idempotency_key 再发回第一次的结果；键相同、请求体不同 409
 *   · 限流：每人每分钟 arrange_rate_per_minute（缺省 5）件、每天 arrange_rate_per_day（缺省 50）件，管理员在设置里调
 *   · 指名（规范 14 第 3 步，可选 seat_id = 名册里的 seatId）：带了才是指名，不带就是交给团队（总工分派），服务端不默认指名。
 *     只能指名派给的那个画布团队（team 是 <区>/canvas/<名>）里 role=member 的席位；团队和名册按（宿主节点键, 团队地址）对，
 *     节点键由这条通知绑定的根地址到名册里查。谁能指名谁用 team-relation 的 relationOf：成员的主人指名分给自己的席位（own-seat，
 *     缺省不过目，review:true 时由本人过目）；团队负责人指名本团队任何成员（lead-directed，不过目）；别人 403。总工不能被指名。
 *     对端宿主名片没声明 directedSeats：退回整队派发（不写指名），交给方式和过目都按没带 seat_id 算（handoff=team、review 缺省 true），
 *     recorded 里记下 directed_fallback 留痕。
 * 调用方（路由）已经认过人：requester 是经身份服务认出来的、启用的人。
 */
export type ArrangeOutcome = { status: number; body: Record<string, unknown> };
const ARRANGE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const DUE = /^\d{4}-\d{2}-\d{2}$/;
const sqlTime = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19);
function settingInt(key: string, fallback: number): number {
  const v = (svc<SettingService>('setting').get(key) as { value?: unknown } | undefined)?.value;
  const n = typeof v === 'string' && /^\d{1,6}$/.test(v) ? Number(v) : NaN;
  return n >= 1 ? n : fallback;
}
export function arrangeLimits(): { perMinute: number; perDay: number; staffDirect: boolean } {
  const direct = (svc<SettingService>('setting').get('staff_direct_dispatch') as { value?: unknown } | undefined)?.value;
  return { perMinute: settingInt('arrange_rate_per_minute', 5), perDay: settingInt('arrange_rate_per_day', 50), staffDirect: direct === 'on' };
}

const SEAT_ID = /^seat-[0-9a-f]{8}$/;
const CANVAS_TEAM = /^([a-z0-9-]+)\/canvas\/([^/]+)$/i;

/**
 * 「安排一件事」带了 seat_id：核这个席位能不能被这个人指名，返回交给方式；不行返回 400 / 403。
 * fallback=true：对端宿主名片没声明 directedSeats，退回整队派发（调用方不写指名、留痕）。
 */
function directedSeat(team: string, notifyUrl: string, seatId: string, requester: string): { handoff: 'own-seat' | 'lead-directed'; fallback: boolean } | ArrangeOutcome {
  const no = (status: number, error: string): ArrangeOutcome => ({ status, body: { error } });
  if (!directedSeatsDeclared()) return no(400, 'directed_seats_off');
  const m = CANVAS_TEAM.exec(team);
  if (!m) return no(400, 'team_not_canvas');
  const teamKey = `${m[1].toLowerCase()}/canvas/${m[2]}`;
  const host = rosterHostOfRoot(peerRootOf(notifyUrl));
  if (!host) return no(400, 'roster_unavailable');
  const seat = rosterSeatById(host, teamKey, seatId);
  if (!seat) return no(400, 'seat_not_in_team');
  if (seat.role === 'router') return no(400, 'seat_is_router');
  if (seat.role !== 'member') return no(400, 'seat_not_member');
  const rel = relationOf({ principal: requester }, { seat: { host, team: teamKey, seat: seat.seat, seat_id: seatId } }).relations;
  const handoff = rel.includes('seat-owner') ? 'own-seat' as const : rel.includes('team-lead') ? 'lead-directed' as const : null;
  if (!handoff) return no(403, 'seat_not_directable');
  return { handoff, fallback: !svc<A2aPeerService>('a2aPeers').declares(notifyUrl, 'directedSeats') };
}

/**
 * 任务带领域（第 2 步 4a）：路由只核过写法，这里带进来：
 *   area   领域标识，算进幂等的请求体哈希（没给时不进，旧的哈希不变）；
 *   check  能不能在这个领域建事项：先判 area.trigger（AreaService.decide），再过领域的门（AreaService.workGate：没负责人、撤了、不存在）。
 *          只在写事务里判一次（统筹 11-21 定乙）：在查幂等键之后、任何写入之前——同一个键原样重试拿回原来那条（领域后来撤了也一样），
 *          新请求在写事务里读到的才算数，路由读完到进写事务之间领域被别的连接撤掉也拦得住。
 */
export type ArrangeArea = { area: string; check: () => { http: number; code: string; message: string } | null };

/** 请求体里的领域：没给（不带、null、空串）是 undefined；写法不对是 null；否则是领域标识 */
export function areaOfBody(body: unknown): string | null | undefined {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (b.area === undefined || b.area === null || b.area === '') return undefined;
  return typeof b.area === 'string' && AREA_ID_RE.test(b.area) ? b.area : null;
}
export function arrangeAreaFor(requester: string, area: string): ArrangeArea {
  return { area, check: () => {
    const grants = svc<GrantService>('grants');
    const owner = grants.isOwner(requester);
    const areas = svc<AreaService>('areas');
    if (areas.decide({ owner, seesAll: owner || grants.isBusinessSide(requester), principal: requester }, 'area.trigger', area).verdict !== 'allow') {
      return { http: 403, code: 'area_trigger_forbidden', message: `在领域 ${area} 里建事项要有这个领域的授予（领域成员、负责人），或者是属主、管理层` };
    }
    return areas.workGate(area);
  } };
}

type ArrangeDelegation = { id: string; check: () => boolean };
export function arrangeTask(raw: unknown, requester: string, now: Date = new Date(), area?: ArrangeArea, delegation?: ArrangeDelegation): ArrangeOutcome {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const str = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : b[k] === undefined || b[k] === null ? '' : null);
  const bad = (error: string, extra: Record<string, unknown> = {}): ArrangeOutcome => ({ status: 400, body: { error, ...extra } });
  const need: [string, number][] = [['title', 200], ['intent', 4000], ['deliverable', 2000]];
  const v: Record<string, string> = {};
  for (const [k, max] of need) {
    const x = str(k);
    if (x === null || x === '') return bad(`${k}_required`);
    if (x.length > max) return bad(`${k}_too_long`, { max });
    v[k] = x;
  }
  for (const k of ['object', 'phase']) {
    const x = str(k);
    if (x === null || x.length > 200) return bad(`${k}_invalid`, { max: 200 });
    v[k] = x;
  }
  const due = str('due');
  if (due === null || (due !== '' && !DUE.test(due))) return bad('due_invalid');
  // 优先级（#941 第 1a 步）：P0～P3，不给（undefined、null、空串）就是缺省 P2。给了才算进幂等的请求体哈希，旧的哈希不变
  const priorityRaw = b.priority === undefined || b.priority === null || b.priority === '' ? null : b.priority;
  const priority = priorityRaw === null ? null : priorityOf(priorityRaw);
  if (priorityRaw !== null && priority === null) return bad('priority_invalid', { allowed: PRIORITIES });
  if (b.review !== undefined && typeof b.review !== 'boolean') return bad('review_invalid');
  const review = b.review !== false;
  const key = typeof b.idempotency_key === 'string' ? b.idempotency_key : '';
  if (!ARRANGE_KEY.test(key)) return bad('idempotency_key_invalid');
  const team = str('team');
  if (team === null || team === '') return bad('team_required');
  // 从哪个驾驶舱安排的（可选，驾驶舱的 id）：形状不对、驾驶舱不存在都 400。算进幂等的请求体哈希（没给时不进，旧的哈希不变）
  let cockpitId: number | undefined;
  if (b.cockpit_id !== undefined && b.cockpit_id !== null) {
    if (typeof b.cockpit_id !== 'number' || !Number.isInteger(b.cockpit_id) || b.cockpit_id < 1 || b.cockpit_id > COCKPIT_ID_MAX) return bad('cockpit_id_invalid');
    if (!svc<CockpitService>('cockpit').byId(b.cockpit_id)) return bad('cockpit_not_found');
    cockpitId = b.cockpit_id;
  }
  const seatId = str('seat_id');
  if (seatId === null || (seatId !== '' && !SEAT_ID.test(seatId))) return bad('seat_id_invalid');
  // 附件：本人先上传（PUT /api/work-items/attachments/:name）拿到的 id；每件最多 ATTACHMENTS_PER_ITEM 个，不能重复
  const rawAtt = b.attachments === undefined || b.attachments === null ? [] : b.attachments;
  if (!Array.isArray(rawAtt) || rawAtt.length > ATTACHMENTS_PER_ITEM || !rawAtt.every((x) => Number.isSafeInteger(x) && (x as number) > 0) || new Set(rawAtt).size !== rawAtt.length) return bad('attachments_invalid', { max: ATTACHMENTS_PER_ITEM });
  const attIds = (rawAtt as number[]).slice().sort((x, y) => x - y);
  const payload = JSON.stringify({ title: v.title, intent: v.intent, deliverable: v.deliverable, team, object: v.object, phase: v.phase, due, review, ...(cockpitId ? { cockpit_id: cockpitId } : {}), ...(priority ? { priority } : {}), ...(seatId ? { seat_id: seatId } : {}), ...(attIds.length ? { attachments: attIds } : {}), ...(area ? { area: area.area } : {}), ...(delegation ? { delegation_id: delegation.id } : {}) });
  const sha = createHash('sha256').update(payload, 'utf8').digest('hex');
  const tasks = svc<TaskCenterService>('taskCenter');
  const items = svc<WorkItemService>('workItems');
  const view = (taskId: number, eventId: string, duplicate: boolean, extra: Record<string, unknown> = {}) => {
    const item = items.get(itemIdForEvent(eventId));
    return { item_id: itemIdForEvent(eventId), task_id: taskId, event_id: eventId, state: item?.state ?? null, held: item?.state === 'held', duplicate, ...extra };
  };
  tasks.arrangeBegin();
  try {
    // A revoked or reassigned delegation cannot even replay a previous creation result.
    if (delegation && !delegation.check()) {
      tasks.arrangeRollback();
      return { status: 403, body: { error: 'work_create_delegation_required' } };
    }
    if (delegation && area) {
      const no = area.check();
      if (no) { tasks.arrangeRollback(); return { status: no.http, body: { error: no.code, message: no.message } }; }
    }
    const prev = tasks.arrangeRequest(requester, key);
    if (prev) {
      tasks.arrangeRollback();
      if (prev.body_sha256 !== sha) return { status: 409, body: { error: 'idempotency_conflict' } };
      return { status: 200, body: view(prev.task_id, prev.event_id, true) };
    }
    // 领域：鉴权和门只在这里判一次（查过幂等键、还没有任何写入）
    if (area && !delegation) {
      const no = area.check();
      if (no) { tasks.arrangeRollback(); return { status: no.http, body: { error: no.code, message: no.message } }; }
    }
    const limits = arrangeLimits();
    if (tasks.arrangeCountSince(requester, sqlTime(new Date(now.getTime() - 60_000))) >= limits.perMinute) { tasks.arrangeRollback(); return { status: 429, body: { error: 'rate_limited', window: 'minute', limit: limits.perMinute } }; }
    if (tasks.arrangeCountSince(requester, sqlTime(new Date(now.getTime() - 86_400_000))) >= limits.perDay) { tasks.arrangeRollback(); return { status: 429, body: { error: 'rate_limited', window: 'day', limit: limits.perDay } }; }
    const target = assignableTeams().find((t) => t.agent_node === team);
    if (!target) { tasks.arrangeRollback(); return bad('team_not_assignable'); }
    // 附件只能是本人上传、还没挂到别的事上的；别人的、不存在的、挂过的一律同答（不说是哪一种）
    const attRows = attIds.length ? ownUnbound(attIds, requester) : [];
    if (attRows === null) { tasks.arrangeRollback(); return bad('attachments_invalid', { max: ATTACHMENTS_PER_ITEM }); }
    const directed = seatId ? directedSeat(team, target.notify_url, seatId, requester) : null;
    if (directed && 'status' in directed) { tasks.arrangeRollback(); return directed; }
    // 真指名（对端声明了 directedSeats）：指名自己的席位缺省不过目（review:true 才由本人过目）；负责人指名不过目。
    // 退回整队派发（对端没声明）就是交给团队、总工分派：交给方式、过目、等谁过目一律按没带 seat_id 算（缺省先过目），
    // 只在 recorded 里留 directed_fallback、应答带 directed:'fallback_team'
    const pinned = directed && !directed.fallback ? directed : null;
    const reviewNow = pinned ? (pinned.handoff === 'own-seat' ? b.review === true : false) : review;
    const centerOn = taskCenterPolicy().agent_dispatch_enabled;
    const releaseWithoutReview = centerOn && !pinned && canDispatchWithoutReview(requester, team, target.notify_url);
    const direct = !delegation && (releaseWithoutReview || (!reviewNow && centerOn && limits.staffDirect));
    const at = sqlTime(now);
    const taskId = tasks.insertArranged({ title: v.title, payload, sha256: sha, requester, dispatch: direct, at });
    const fields: Record<string, unknown> = { title: v.title, intent: v.intent, references: '', deliverable: v.deliverable, target: team, due };
    const eventId = recordTaskCenterEvent({
      id: taskId, data: fields, stepValue: (k) => fields[k], publishedBy: requester, requesterPrincipal: requester, publisherPrincipal: requester,
      templateVersion: null, materialSha256: sha, agentDispatch: direct, centerOn,
      arranged: { team, submitter: requester, ...(v.object ? { object: v.object } : {}), ...(v.phase ? { phase: v.phase } : {}), ...(cockpitId ? { cockpitId } : {}), ...(priority ? { priority } : {}),
        ...(attRows.length ? { attachments: attRows.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, sha256: a.sha256 })) } : {}),
        ...(pinned ? { handoff: pinned.handoff, reviewBy: pinned.handoff === 'own-seat' && reviewNow ? 'requester' as const : '' as const, directedSeatId: seatId } : {}),
        ...(directed?.fallback ? { directedFallback: { seat_id: seatId, reason: 'peer_not_declared' } } : {}),
        ...(delegation ? { assistantDelegationId: delegation.id, submitReason: '助理代建，等待过目' } : releaseWithoutReview ? { submitReason: '派单人有放行权，免过目' } : {}) },
    });
    if (attIds.length && bindAttachments(attIds, requester, eventId, now.toISOString()) !== attIds.length) throw new Error('附件挂到事件上没有全部成功');
    if (area && !items.setArea(itemIdForEvent(eventId), area.area, 'chosen', '')) throw new Error('事项没有落到领域上');
    tasks.insertArrangeRequest({ requester, key, sha256: sha, taskId, eventId, at });
    svc<WorkItemMaterialService>('workItemMaterial').enqueue(itemIdForEvent(eventId), taskId, sha);
    tasks.arrangeCommit();
    return { status: 201, body: view(taskId, eventId, false, { ...(!reviewNow && !direct ? { reason: 'review_required_by_policy' } : {}), ...(directed ? { handoff: pinned ? pinned.handoff : 'team', directed: pinned ? 'seat' : 'fallback_team' } : {}) }) };
  } catch (e) {
    try { tasks.arrangeRollback(); } catch { /* 已经回滚 */ }
    throw e;
  }
}
