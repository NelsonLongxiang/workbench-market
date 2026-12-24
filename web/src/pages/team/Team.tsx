/**
 * 「团队」页（规范 14 第一、二、五、十节；骨架和密度照产品化原型 3fbfd0b 的 #/team：团队与成员卡片）。
 *
 * 数据只来自 GET /api/teams：服务端已经按看的人裁好（领域 → 团队 → 成员；待认领的单列，只给管理员）。页面只渲染，
 * 不自己拼领域、名册、分配，也不自己判谁能做什么。判断逻辑（整形、说法、校验）在 team-view.ts。
 *
 * 操作：
 *   · 管理员（应答里有「待认领的团队」这一栏）：把待认领的团队挂到领域、一并指定负责人；建领域在「领域」页。
 *     部门清退（属主 2026-12-21）：这一页不再读部门列表，不再有「沿用原部门负责人」和「部门负责人待属主放行」。
 *     关系确认制（#638）：不是属主、管理层的人认领、指定负责人，服务端只记成提议（202）——页面说「已提出，等〈谁〉确认」，
 *     那一项标「待确认」，不当成已生效；按钮照服务端的 can（claim / propose_claim、add_lead / propose_lead）出现。确认、撤回不在这一版。
 *   · 成员分配（规范 14 第二节）：团队上 can_assign 为真的人（负责人、管理层；服务端判），在成员卡上
 *     对团队公用的成员「分配给…」，对已分配的「改派」「收回」。分给谁只从服务端给的 assignable 里选；总工不分配。
 *     选人、收回的确认都在弹窗里；收回先照实说后果（分给他期间接手的事他照样看得到）。办成了用几秒自动消失的轻提示。
 *     改派一步办完（POST /api/teams/reassign，一个事务里收回并分给新的人，不会停在团队公用）；分配回 202 时照提议说「已提出，等〈谁〉确认」。办完重读，成员卡和头卡当场更新。
 *   · 名册停推只照服务端的 roster_stale，待认领的卡上也写。
 *     节点已经不报的团队（停推，或者不在名册里）管理员能移除：确认框说清什么跟着结束、怎么回来；移除走 POST /api/teams/release（remove: true），节点还在报的服务端会拒。
 *     系统管理员（can_assign 为假的管理员视图）头卡上写一句分配归谁。
 * 不做：工作方式开关、本周办结和通过率、技能、招 AI 员工（没有数据，不放占位）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, App, Button, Dropdown, Empty, Input, Modal, Select, Skeleton, Tag } from 'antd';
import type { ButtonProps, MenuProps } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import WmPage from '../../components/WmPage';
import { addTeamArea, addTeamLead, approveRelationProposal, assignTeamSeat, attentionChanged, claimTeam, getRelationProposals, getTeamAreas, getTeamPeople, getTeams, reassignTeamSeat, rejectRelationProposal, removeTeam, removeTeamArea, removeTeamLead, setTeamPrimaryArea, setTeamSeatAssistant, unassignTeamSeat } from '../../api';
import RelTime from '../../components/RelTime';
import ReasonPick from '../../components/ReasonPick';
import { REASONS } from '../../reasons';
import SeatSessionDrawer from './SeatSessionDrawer';
import DshConversationDrawer, { dshConversationOn } from './DshConversationDrawer';
import { canOpenSeatSession, getSeatSessionRelations, type SeatTarget } from '../../seat-session';
import { useDialog } from '../../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';
import { subscribeAdminToken } from '../../admin-token';
import { busyText, sessionLoadedText } from '../../ai-staff-view';
import {
  actionProblem, areasOf, assistantDoneText, assistantMarkLabel, assistantOps, assistantProblem, claimedAreaGroups, isAssistantMarkDisabled, isMyAssistant, needsAreasPage, ASSIGN_BY_TEXT, assignDoneText, assigneeOptions, assignOps, claimedTeams, reassignHintText, unassignConfirmText, pendingText, proposedText, claimButtonText, proposalsOf, knownNames, proposalTitle, proposerText, proposalGroups, rejectLabel, outcomeLabel, outcomeReasonText, assignedText, memberlessText, emptyText, isAdminView, leadsOf, personName, memberLabel, nodeLabel, rosterStaleText, sourceProblem,
  removableTeam, REMOVE_TEAM_TEXT, teamCounts, teamStatusLabel, teamTitle, teamsOf,
} from '../../team-view';
import type { AreaOption, KnownNames, Member, Proposal, SourceResult, Team as TeamT, TeamsCan, Tone } from '../../team-view';

const TAG: Record<Tone, string> = { success: 'success', warning: 'warning', danger: 'error', default: 'default' };
const ok = (r: SourceResult | null) => !!r && r.status >= 200 && r.status < 300;
type Person = { id: string; name: string };

function peopleOf(body: unknown): Person[] {
  const list = body && typeof body === 'object' && Array.isArray((body as { principals?: unknown }).principals) ? (body as { principals: unknown[] }).principals : [];
  return list.flatMap((p) => {
    const o = p as { id?: unknown; kind?: unknown; status?: unknown; display_name?: unknown };
    if (typeof o?.id !== 'string' || o.kind !== 'person' || o.status !== 'active') return [];
    return [{ id: o.id, name: personName({ principal: o.id, display_name: typeof o.display_name === 'string' ? o.display_name : '' }) }];
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

type AssignParams = { mode: 'assign' | 'reassign'; team: TeamT; member: Member; onDone?: () => void };

export function TeamSeatAssignDialog({ state, dialog }: { state: DialogState<AssignParams>; dialog: RegisteredDialog<AssignParams> }) {
  if (!state.open || !state.params) return null;
  return <TeamAssignForm {...state.params} key={state.params.member.seat_id || state.params.member.seat} onClose={dialog.close} />;
}

/** 分配/改派表单：#1108 按文件独立注册的对话框，降为只读时由外壳关闭（同页降权不残留已打开的弹窗） */
function TeamAssignForm({ mode, team: t, member: m, onDone, onClose }: AssignParams & { onClose: () => void }) {
  const { message } = App.useApp();
  const [to, setTo] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = memberLabel(m);
  const holder = m.assigned_to ? personName(m.assigned_to) : '';
  const options = assigneeOptions(t, m);
  const toName = options.find((o) => o.value === to)?.label ?? '';
  const close = onClose;
  const finish = (kind: 'success' | 'info', text: string) => { close(); void message.open({ type: kind, content: text, duration: 3 }); onDone?.(); };
  const submit = async () => {
    if (!t || !mode) return;
    setBusy(true); setErr(null);
    if (!to) { setBusy(false); return; }
    const r = mode === 'reassign' ? await reassignTeamSeat(t.host, t.team, m.seat, m.seat_id, to) : await assignTeamSeat(t.host, t.team, m.seat, m.seat_id, to);
    const p = actionProblem(r);
    setBusy(false);
    if (p) setErr(p); else { const d = assignDoneText(mode, name, toName, r); finish(d.kind, d.text); }
  };
  return (
    <Modal
      open title={mode === 'reassign' ? `把「${name}」改派给谁` : `把「${name}」分配给谁`} onCancel={busy ? undefined : onClose} onOk={submit} destroyOnClose
      okText={mode === 'reassign' ? '改派' : '分配'} cancelText="算了" confirmLoading={busy}
      okButtonProps={{ disabled: !to, 'data-testid': 'team-assign-confirm', ...NO_SPACE } as ButtonProps} cancelButtonProps={{ disabled: busy, ...NO_SPACE } as ButtonProps}
    >
      <div className="wm-team-assign-body" data-testid="team-assign-form">
        {mode === 'reassign' && <p className="wm-team-hint" data-testid="team-reassign-hint">{reassignHintText(holder)}</p>}
        {options.length > 0
          ? <Select placeholder={mode === 'reassign' ? '改派给谁' : '分给谁'} value={to} onChange={setTo} options={options} showSearch optionFilterProp="label" data-testid="team-assign-to" className="wm-team-assign-select" />
          : <span className="wm-team-hint" data-testid="team-assign-nobody">{mode === 'reassign' ? '目前没有其他可改派的人。' : '目前没有可分配的人。'}</span>}
        {err && <Alert className="wm-team-err" type="warning" showIcon message={err} data-testid="team-assign-err" />}
      </div>
    </Modal>
  );
}

const NO_SPACE = { autoInsertSpace: false } as const;

function SeatSessionEntry({ target, name }: { target: SeatTarget; name: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="small" onClick={() => setOpen(true)} data-testid="team-seat-session-open" {...NO_SPACE}>席位会话</Button>
    {open && (dshConversationOn()
      ? <DshConversationDrawer target={target} name={name} onClose={() => setOpen(false)} />
      : <SeatSessionDrawer target={target} name={name} onClose={() => setOpen(false)} />)}
  </>;
}

/** 成员卡：名字、在不在线、在办几件、归谁用；看的人能分配时，带「分配给…」或「改派」「收回」，选人和确认在弹窗里 */
function MemberCard({ m, chief, t, onDone, mine, assistantDisabled, onAssistantDisabled }: {
  m: Member; chief?: boolean; t: TeamT; onDone?: () => void; mine: unknown; assistantDisabled?: boolean; onAssistantDisabled?: () => void;
}) {
  const { message } = App.useApp();
  const ops = assignOps(t, m, chief);
  const { show: showUnassign } = useDialog<UnassignParams>('team-seat-unassign');
  const canOpen = canOpenSeatSession(mine, t, m);
  const myAssistant = !chief && isMyAssistant(mine, t, m);
  // #1107 B：分给别人的席位，服务端只对有分配权的人带 assistant
  const othersAssistant = !chief && !myAssistant && m.assistant === true && !!m.assigned_to;
  const asstOps = assistantOps(t, m, mine, chief, assistantDisabled);
  const markLabel = assistantMarkLabel(m, mine);
  const forOther = markLabel !== '设为我的助理';
  const { show: showAssign, close: closeAssign } = useDialog<AssignParams>('team-seat-assign');
  // 分配权由服务端 can_assign 判：团队负责人、管理层以登录身份持有，不要求另持管理口令。
  const canAssign = ops.assign || ops.reassign || ops.unassign;
  useEffect(() => { if (!canAssign) closeAssign(); }, [canAssign, closeAssign]);
  const openAssign = (mode: 'assign' | 'reassign') => showAssign({ mode, team: t, member: m, onDone });
  const [asstBusy, setAsstBusy] = useState(false);
  const name = memberLabel(m);
  const holder = m.assigned_to ? personName(m.assigned_to) : '';
  const toggleAssistant = async (next: boolean) => {
    setAsstBusy(true);
    const r = await setTeamSeatAssistant(t.host, t.team, m.seat, m.seat_id, next);
    setAsstBusy(false);
    if (isAssistantMarkDisabled(r)) {
      onAssistantDisabled?.();
      void message.open({ type: 'info', content: assistantProblem(r) ?? '助理席位标记未启用。', duration: 3 });
      return;
    }
    const p = assistantProblem(r);
    if (p) {
      void message.open({ type: 'warning', content: p, duration: 4 });
      return;
    }
    const d = assistantDoneText(next, name, r, forOther && m.assigned_to ? personName(m.assigned_to) : undefined);
    void message.open({ type: d.kind, content: d.text, duration: 3 });
    onDone?.();
  };
  // 一行一个成员（研究 10.2 R3，属主 12-20「按你建议」）：成员、手上、排队、归属、操作。
  // 「席位会话」是打开入口，留在行里；设助理、分配、改派、收回收进行尾的「更多」，收回是危险色。菜单关上就从页面上拿掉
  const why = asstOps.disabled && asstOps.disabledReason ? asstOps.disabledReason : null;
  const items: NonNullable<MenuProps['items']> = [
    ...(asstOps.show && asstOps.action === 'unmark' ? [{ key: 'asst-unmark', label: <span data-testid="team-assistant-unmark">取消助理</span>, onClick: () => { void toggleAssistant(false); } }] : []),
    ...(asstOps.show && asstOps.action === 'mark' ? [{
      key: 'asst-mark', disabled: !!why, onClick: () => { void toggleAssistant(true); },
      label: <><span data-testid="team-assistant-mark">{markLabel}</span>{why && <div className="wm-team-menu-why" data-testid="team-assistant-mark-why">{why}</div>}</>,
    }] : []),
    ...(ops.assign ? [{ key: 'assign', label: <span data-testid="team-assign-open">分配给…</span>, onClick: () => openAssign('assign') }] : []),
    ...(ops.reassign ? [{ key: 'reassign', label: <span data-testid="team-reassign-open">改派</span>, onClick: () => openAssign('reassign') }] : []),
    ...(ops.unassign ? [{ key: 'unassign', danger: true, label: <span data-testid="team-unassign-open">收回</span>, onClick: () => showUnassign({ t, m, name, holder, onDone }) }] : []),
  ];
  return (
    <div className="wm-team-tr" role="row" data-testid={chief ? 'team-router' : 'team-member'}>
      <div className="wm-team-td wm-team-who" role="cell">
        <span className={m.online ? 'wm-team-dot on' : 'wm-team-dot'} title={sessionLoadedText(m.online)} />
        <b className="wm-team-member-name">{name}</b>
        {chief && <span className="wm-team-kind">总工</span>}
        {myAssistant && <Tag color="blue" data-testid="team-assistant-tag">我的助理</Tag>}
        {othersAssistant && <Tag color="blue" data-testid="team-assistant-other-tag">{holder}的助理</Tag>}
      </div>
      <div className="wm-team-td" role="cell">{busyText(m.active_items)}</div>
      <div className="wm-team-td" role="cell">排队 {m.queued} 件</div>
      <div className="wm-team-td" role="cell">
        <span className={m.assigned_to ? 'wm-team-assigned' : 'wm-team-shared'} data-testid="team-assigned">{chief ? '只对负责人' : assignedText(m)}</span>
      </div>
      <div className="wm-team-td wm-team-ops" role="cell">
        {canOpen && <SeatSessionEntry name={name} target={{ host: t.host, team: t.team, seat: m.seat, seat_id: m.seat_id }} />}
        {items.length > 0 && (
          <Dropdown trigger={['click']} menu={{ items }} destroyOnHidden placement="bottomRight">
            <Button size="small" loading={asstBusy} data-testid="team-member-more" aria-label={`${name}：更多操作`} {...NO_SPACE}>更多<DownOutlined /></Button>
          </Dropdown>
        )}
      </div>
    </div>
  );
}

type RemoveParams = { t: TeamT; onDone: () => void };

export function TeamRemoveDialog({ state, dialog }: { state: DialogState<RemoveParams>; dialog: RegisteredDialog<RemoveParams> }) {
  if (!state.open || !state.params) return null;
  return <TeamRemoveForm {...state.params} close={dialog.close} />;
}

function TeamRemoveForm({ t, onDone, close }: RemoveParams & { close: () => void }) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    const problem = actionProblem(await removeTeam(t.host, t.team));
    setBusy(false);
    if (problem) { setErr(problem); return; }
    close();
    void message.success(`已移除「${teamTitle(t)}」。`);
    attentionChanged(); // 停推提醒、这个团队的旧决策卡跟着消失，侧栏角标重读
    onDone();
  };
  return (
    <Modal
      open title={`移除「${teamTitle(t)}」？`} onCancel={busy ? undefined : close} onOk={submit} destroyOnClose
      okText="移除" cancelText="算了" confirmLoading={busy}
      okButtonProps={{ danger: true, 'data-testid': 'team-remove-confirm', ...NO_SPACE } as ButtonProps} cancelButtonProps={{ disabled: busy, ...NO_SPACE } as ButtonProps}
    >
      <div data-testid="team-remove-form">
        <p>{REMOVE_TEAM_TEXT}</p>
        {err && <Alert className="wm-team-err" type="warning" showIcon message={err} data-testid="team-remove-err" />}
      </div>
    </Modal>
  );
}

/** 节点已经不报的团队：管理员在写明停推（或者不在名册）的那一句后面能移除 */
function RemoveTeamButton({ t, can, onDone }: { t: TeamT; can: TeamsCan | null; onDone: () => void }) {
  const { show } = useDialog<RemoveParams>('team-remove');
  if (!removableTeam(t, can)) return null;
  return <Button size="small" onClick={() => show({ t, onDone })} data-testid="team-remove-open" {...NO_SPACE}>移除</Button>;
}

type UnassignParams = { t: TeamT; m: Member; name: string; holder: string; onDone?: () => void };

export function TeamSeatUnassignDialog({ state, dialog }: { state: DialogState<UnassignParams>; dialog: RegisteredDialog<UnassignParams> }) {
  if (!state.open || !state.params) return null;
  return <TeamSeatUnassignForm {...state.params} close={dialog.close} />;
}

function TeamSeatUnassignForm({ t, m, name, holder, onDone, close }: UnassignParams & { close: () => void }) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setErr(null);
    const r = await unassignTeamSeat(t.host, t.team, m.seat, m.seat_id);
    const problem = actionProblem(r);
    setBusy(false);
    if (problem) { setErr(problem); return; }
    const done = assignDoneText('unassign', name, '', r);
    close();
    void message.open({ type: done.kind, content: done.text, duration: 3 });
    onDone?.();
  };
  return (
    <Modal
      open title={`收回「${name}」？`} onCancel={busy ? undefined : close} onOk={submit} destroyOnClose
      okText="确认收回" cancelText="算了" confirmLoading={busy}
      okButtonProps={{ danger: true, 'data-testid': 'team-unassign-confirm', ...NO_SPACE } as ButtonProps} cancelButtonProps={{ disabled: busy, ...NO_SPACE } as ButtonProps}
    >
      <div data-testid="team-unassign-form">
        <p>{unassignConfirmText(name, holder)}</p>
        {err && <Alert className="wm-team-err" type="warning" showIcon message={err} data-testid="team-assign-err" />}
      </div>
    </Modal>
  );
}

const manageableTeam = (t: TeamT) => !t.collaborative && t.areas.length > 0 && t.status !== 'unclaimed';

type ManageParams = { t: TeamT; areas: AreaOption[]; people: Person[]; onDone: () => void; onNotice: (text: string) => void };

/** 注册到 wm.dialog 的「团队管理」弹窗；destroyOnClose 让每次打开都从不带选中项的状态开始 */
export function TeamManageDialog({ state, dialog }: { state: DialogState<ManageParams>; dialog: RegisteredDialog<ManageParams> }) {
  if (!state.params) return null;
  return <TeamManageModal {...state.params} open={state.open} onClose={dialog.close} />;
}

/** 已认领团队的领域与负责人管理弹窗：增减协作领域、换主领域、增减负责人 */
function TeamManageModal({ t, areas, people, open, onClose, onDone, onNotice }: ManageParams & { open: boolean; onClose: () => void }) {
  const [newArea, setNewArea] = useState<string | undefined>();
  const [newLead, setNewLead] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const attachedIds = new Set(t.areas.map((a) => a.id));
  const addableAreas = areas.filter((a) => !attachedIds.has(a.id));
  const explicitLeadIds = new Set(t.leads.filter((l) => l.source === 'explicit').map((l) => l.principal));
  const addablePeople = people.filter((p) => !explicitLeadIds.has(p.id));
  const run = async (fn: () => Promise<SourceResult>, label: string, reset?: () => void) => {
    setBusy(true); setErr(null);
    const r = await fn();
    const p = actionProblem(r);
    setBusy(false);
    if (p) { setErr(p); return; }
    const prop = proposedText(r);
    if (prop) onNotice(`${label}：${prop}。`);
    reset?.();
    onDone();
  };
  return (
    <Modal open={open} title={`管理「${teamTitle(t)}」的领域与负责人`} onCancel={busy ? undefined : onClose} footer={<Button disabled={busy} onClick={onClose}>关闭</Button>} destroyOnClose data-testid="team-manage-dialog">
      <div data-testid="team-manage-modal" className="wm-team-manage">
        <div>
          <div className="wm-team-manage-title">挂载领域</div>
          <div className="wm-team-manage-list">
            {t.areas.map((a) => (
              <div key={a.id} data-testid="team-manage-area-row" className="wm-team-manage-row">
                <span>{a.name} {a.primary ? <Tag color="success">主领域</Tag> : <Tag color="processing">协作</Tag>}</span>
                {!a.primary && (
                  <span className="wm-team-manage-ops">
                    <Button size="small" disabled={busy} onClick={() => run(() => setTeamPrimaryArea(t.host, t.team, a.id), `将「${a.name}」设为「${teamTitle(t)}」主领域`)} data-testid={`team-area-primary-${a.id}`} {...NO_SPACE}>设为主领域</Button>
                    <Button size="small" danger disabled={busy} onClick={() => run(() => removeTeamArea(t.host, t.team, a.id), `移除协作领域「${a.name}」`)} data-testid={`team-area-remove-${a.id}`} {...NO_SPACE}>移除</Button>
                  </span>
                )}
              </div>
            ))}
          </div>
          {addableAreas.length > 0 && (
            <div className="wm-team-manage-add">
              <Select size="small" className="wm-team-manage-select" placeholder="添加协作领域" value={newArea} onChange={setNewArea} options={addableAreas.map((a) => ({ value: a.id, label: a.name }))} showSearch optionFilterProp="label" data-testid="team-manage-add-area-select" />
              <Button size="small" type="primary" disabled={!newArea} loading={busy} onClick={() => newArea && run(() => addTeamArea(t.host, t.team, newArea), `添加协作领域`, () => setNewArea(undefined))} data-testid="team-manage-add-area-btn" {...NO_SPACE}>添加</Button>
            </div>
          )}
        </div>
        <div>
          <div className="wm-team-manage-title">负责人</div>
          <div className="wm-team-manage-list">
            {t.leads.map((l) => (
              <div key={l.principal} data-testid="team-manage-lead-row" className="wm-team-manage-row">
                <span>{personName(l)}{l.source === 'area' && l.area ? `（领域「${l.area.name}」的负责人）` : '（指定）'}</span>
                {l.source === 'explicit' && (
                  <Button size="small" danger disabled={busy} onClick={() => run(() => removeTeamLead(t.host, t.team, l.principal), `移除负责人 ${personName(l)}`)} data-testid={`team-lead-remove-${l.principal}`} {...NO_SPACE}>移除</Button>
                )}
              </div>
            ))}
            {t.leads.length === 0 && <span className="wm-team-hint">没有在职的负责人</span>}
          </div>
          {addablePeople.length > 0 && (
            <div className="wm-team-manage-add">
              <Select size="small" className="wm-team-manage-select" placeholder="指定新负责人" value={newLead} onChange={setNewLead} options={addablePeople.map((p) => ({ value: p.id, label: p.name }))} showSearch optionFilterProp="label" data-testid="team-manage-add-lead-select" />
              <Button size="small" type="primary" disabled={!newLead} loading={busy} onClick={() => newLead && run(() => addTeamLead(t.host, t.team, newLead), `指定负责人`, () => setNewLead(undefined))} data-testid="team-manage-add-lead-btn" {...NO_SPACE}>添加</Button>
            </div>
          )}
        </div>
        {err && <Alert type="warning" showIcon message={err} data-testid="team-manage-err" />}
      </div>
    </Modal>
  );
}

function TeamBlock({ t, can, nameOf, areas, people, onDone, onNotice, admin, mine, assistantDisabled, onAssistantDisabled }: {
  t: TeamT; can: TeamsCan | null; nameOf: (id: string) => string; areas: AreaOption[]; people: Person[]; onDone: () => void; onNotice: (text: string) => void; admin: boolean; mine: unknown; assistantDisabled: boolean; onAssistantDisabled: () => void;
}) {
  const { show: showManage } = useDialog<ManageParams>('team-manage');
  const canManage = admin && manageableTeam(t);
  const leads = leadsOf(t);
  const n = teamCounts(t);
  const stale = rosterStaleText(t, Date.now());
  const s = teamStatusLabel(t.status, stale !== null);
  return (
    <div className="wm-team-team wm-box" data-testid="team-team">
      <div className="wm-team-head">
        <div className="wm-team-head-top">
          <b>{teamTitle(t)}</b>
          <Tag color={TAG[s.tone]} className="wm-team-st">{s.text}</Tag>
          {t.collaborative && <Tag color="processing" className="wm-team-st" data-testid="team-collaborative-tag">协作</Tag>}
          {canManage && (
            <Button size="small" onClick={() => showManage({ t, areas, people, onDone, onNotice })} data-testid="team-manage-open" {...NO_SPACE}>管理领域与负责人</Button>
          )}
        </div>
        <div className="wm-team-head-meta">
          {t.areas.length > 1 && <span data-testid="team-areas-summary">领域：{t.areas.map((a) => a.name + (a.primary ? '（主）' : '（协作）')).join('、')}</span>}
          <span>负责人：{leads.length ? leads.map((l) => l.name + (l.viaArea ? `（领域「${l.viaArea}」的负责人）` : '')).join('、') : '没有在职的负责人'}</span>
          <span>总工：{t.router ? memberLabel(t.router) : '名册里没有总工'}</span>
          <span>{n.members} 个成员 · {n.active === null ? '在办数未上报' : `在办 ${n.active} 件`}</span>
          {admin && !t.can_assign && <span data-testid="team-assign-by">{ASSIGN_BY_TEXT}</span>}
        </div>
        {stale && <div className="wm-team-stale"><span data-testid="team-roster-stale">{stale}</span><RemoveTeamButton t={t} can={can} onDone={onDone} /></div>}
        {(t.pending_leads ?? []).map((p) => (
          <div key={p.id} className="wm-team-pending" data-testid="team-lead-pending">负责人待确认：{p.principal ? nameOf(p.principal) : '（没写是谁）'}，{pendingText(p)}</div>
        ))}
        {(t.pending_areas ?? []).map((p) => (
          <div key={p.id} className="wm-team-pending" data-testid="team-area-pending">协作领域待确认：{areas.find((a) => a.id === p.department)?.name ?? p.department ?? '领域'}，{pendingText(p)}</div>
        ))}
      </div>
      {/* 成员一张清单（研究 10.2 R3）：总工在最前 */}
      <div className="wm-team-table" role="table" aria-label={`${teamTitle(t)}的成员`}>
        <div className="wm-team-tr wm-team-th" role="row">
          <span role="columnheader">成员</span><span role="columnheader">手上</span><span role="columnheader">排队</span><span role="columnheader">归属</span><span role="columnheader" className="wm-team-ops">操作</span>
        </div>
        {t.router && <MemberCard key={JSON.stringify([t.router.seat, t.router.seat_id])} m={t.router} t={t} mine={mine} chief />}
        {t.members.map(m => <MemberCard key={JSON.stringify([m.seat, m.seat_id])} m={m} t={t} mine={mine} onDone={onDone} assistantDisabled={assistantDisabled} onAssistantDisabled={onAssistantDisabled} />)}
        {t.members.length === 0 && <div className="wm-team-none">{memberlessText(t)}{!stale && <RemoveTeamButton t={t} can={can} onDone={onDone} />}</div>}
      </div>
    </div>
  );
}

/** 待认领的团队：认领到领域（可多选，一主多协作），一并指定多位负责人；还没有领域时指去「领域」页 */
function ClaimCard({ t, areas, people, can, onDone, onNotice }: { t: TeamT; areas: AreaOption[]; people: Person[]; can: TeamsCan | null; onDone: () => void; onNotice: (text: string) => void }) {
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const [primaryArea, setPrimaryArea] = useState<string | undefined>();
  const [selectedLeads, setSelectedLeads] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = teamCounts(t);
  const stale = rosterStaleText(t, Date.now());
  const onAreasChange = (ids: string[]) => {
    setSelectedAreas(ids);
    if (ids.length === 0) setPrimaryArea(undefined);
    else if (!primaryArea || !ids.includes(primaryArea)) setPrimaryArea(ids[0]);
  };
  // 认领只挂领域（部门随清退不再能选，属主 2026-12-21；部门都已迁成同名领域）
  const submit = async () => {
    if (selectedAreas.length === 0) return;
    const primary = primaryArea && selectedAreas.includes(primaryArea) ? primaryArea : selectedAreas[0];
    setBusy(true); setErr(null);
    const r = await claimTeam(t.host, t.team, {
      areas: selectedAreas.map((id) => ({ id, primary: id === primary })),
      leads: selectedLeads,
    });
    const p = actionProblem(r);
    const claimProposed = p ? null : proposedText(r);
    if (claimProposed) onNotice(`认领「${teamTitle(t)}」${claimProposed}。`);
    setBusy(false);
    if (p) setErr(p); else onDone();
  };
  const pending = t.pending_claim;
  const claimText = claimButtonText(can);
  const canClaim = claimText !== null;
  const canLead = !can || can.add_lead || can.propose_lead;
  const effectivePrimary = primaryArea && selectedAreas.includes(primaryArea) ? primaryArea : selectedAreas[0];
  return (
    <div className="wm-team-claim" data-testid="team-unclaimed">
      <div className="wm-team-head-top"><b>{teamTitle(t)}</b><Tag color="warning" className="wm-team-st" data-testid="team-claim-state">{pending ? '待确认' : '待认领'}</Tag></div>
      <div className="wm-team-head-meta">
        <span>总工：{t.router ? memberLabel(t.router) : '名册里没有总工'}</span>
        <span>{n.members} 个成员{nodeLabel(t) ? ` · 来自 ${nodeLabel(t)}` : ''}</span>
      </div>
      {stale && <div className="wm-team-stale"><span data-testid="team-roster-stale">{stale}</span><RemoveTeamButton t={t} can={can} onDone={onDone} /></div>}
      {pending ? (
        <div className="wm-team-pending" data-testid="team-claim-pending">挂到{areas.find((a) => a.id === pending.department)?.name ?? pending.department ?? '领域'}：{pendingText(pending)}</div>
      ) : !canClaim ? null : areas.length === 0 ? (
        <div className="wm-team-none" data-testid="team-claim-noarea">还没有领域可以认领：先到<Link to="/areas">「领域」</Link>页建一个，再回来认领。</div>
      ) : (
        <div className="wm-team-claim-form">
          <Select size="small" mode="multiple" placeholder="选择领域（可多选，一主多协作）" value={selectedAreas} onChange={onAreasChange} options={areas.map((a) => ({ value: a.id, label: a.name }))} showSearch optionFilterProp="label" data-testid="team-claim-areas" className="wm-team-select" />
          {selectedAreas.length > 1 && (
            <Select size="small" placeholder="指定主领域" value={effectivePrimary} onChange={setPrimaryArea} options={selectedAreas.map((id) => ({ value: id, label: `主领域：${areas.find((a) => a.id === id)?.name ?? id}` }))} data-testid="team-claim-primary" className="wm-team-select" />
          )}
          {canLead && <Select size="small" mode="multiple" allowClear placeholder="一并指定负责人（可多选、可不选）" value={selectedLeads} onChange={setSelectedLeads} options={people.map((p) => ({ value: p.id, label: p.name }))} showSearch optionFilterProp="label" data-testid="team-claim-leads" className="wm-team-select" />}
          <Button size="small" type="primary" disabled={selectedAreas.length === 0} loading={busy} onClick={submit} data-testid="team-claim" autoInsertSpace={false}>{claimText}</Button>
        </div>
      )}
      {err && <Alert className="wm-team-err" type="warning" showIcon message={err} />}
    </div>
  );
}

/** 一条待确认的关系提议：照服务端给的 can_approve、can_reject 出「确认」「驳回 / 撤回」；不能确认的写服务端的说法 */

function ProposalCard({ p, names, onDone }: { p: Proposal; names: KnownNames; onDone: () => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [toAreas, setToAreas] = useState(false);
  const rl = rejectLabel(p);
  const pend = p.outcome === 'pending';
  const ol = outcomeLabel(p), why = outcomeReasonText(p);
  const canConfirm = pend && p.can_approve && p.mine !== true;
  const act = async (fn: () => Promise<SourceResult>) => {
    setBusy(true); setErr(null); setToAreas(false);
    const r = await fn();
    const e = actionProblem(r);
    setBusy(false);
    // 部门负责人提议随部门清退不再受理（410 dept_lead_retired）：照服务端的说法，另给去「领域」页的链接
    if (e) { setErr(e); setToAreas(needsAreasPage(r)); return; }
    attentionChanged(); // 「等你拍板」里同一条提议跟着消失，侧栏角标重读
    onDone();
  };
  return (
    <div className="wm-team-prop" data-testid="team-proposal" data-kind={p.kind}>
      <div className="wm-team-head-top"><b>{proposalTitle(p, names)}</b><Tag color={TAG[ol.tone]} className="wm-team-st" data-testid="team-proposal-outcome">{ol.text}</Tag></div>
      <div className="wm-team-head-meta">
        <span>{p.mine === true ? '你提的' : `${proposerText(p, names)} 提的`}{p.proposed_at > 0 && <> · <RelTime value={new Date(p.proposed_at).toISOString()} /></>}</span>
        {pend && <span>等{p.confirm_by_text}确认</span>}
        {why && <span data-testid="team-proposal-reason-text">{why}</span>}
        {pend && !p.can_approve && p.mine !== true && p.approve_denied_text && <span data-testid="team-proposal-denied">{p.approve_denied_text}</span>}
      </div>
      {rejecting ? (
        <div className="wm-team-prop-reject">
          <ReasonPick options={REASONS.team} label={p.mine === true ? '为什么撤回（可不选）' : '为什么不同意（可不选，会留痕）'} disabled={busy} onChange={setReason} testId="team-proposal-reason" />
          <div className="wm-team-prop-ops">
            <Button size="small" type="primary" danger loading={busy} onClick={() => act(() => rejectRelationProposal(p.id, reason.trim()))} data-testid="team-proposal-reject-confirm">确认{rl}</Button>
            <Button size="small" autoInsertSpace={false} type="text" disabled={busy} onClick={() => { setRejecting(false); setReason(''); }}>算了</Button>
          </div>
        </div>
      ) : canConfirm || rl ? (
        <div className="wm-team-prop-ops">
          {canConfirm && <Button size="small" type="primary" loading={busy} onClick={() => act(() => approveRelationProposal(p.id))} data-testid="team-proposal-approve" autoInsertSpace={false}>确认</Button>}
          {rl && <Button size="small" disabled={busy} onClick={() => setRejecting(true)} data-testid="team-proposal-reject" autoInsertSpace={false}>{rl}</Button>}
        </div>
      ) : null}
      {err && <Alert className="wm-team-err" type="warning" showIcon message={err} data-testid="team-proposal-err"
        action={toAreas ? <Link to="/areas" data-testid="team-proposal-to-areas">去「领域」页</Link> : undefined} />}
    </div>
  );
}

/** 待确认的关系：等你确认的、你提的、别的（管理员看得到的）三组；每组没有就不出 */
function ProposalsSection({ list, names, onDone }: { list: Proposal[]; names: KnownNames; onDone: () => void }) {
  const g = proposalGroups(list);
  const group = (key: string, title: string, cap: string, items: Proposal[]) => items.length === 0 ? null : (
    <section className="wm-team-props" data-testid={`team-proposals-${key}`}>
      <div className="wm-team-sec"><h3>{title}</h3><span className="wm-team-n">{items.length}</span><span className="wm-team-cap">{cap}</span></div>
      <div className="wm-team-claims">{items.map((p) => <ProposalCard key={p.id} p={p} names={names} onDone={onDone} />)}</div>
    </section>
  );
  return (
    <>
      {group('for-me', '等你确认', '认领、指定负责人会带来权限，要能确认的人点头才生效；「等你拍板」里的同一条，这里办了那边就没了。', g.forMe)}
      {group('mine', '你提的', '还没确认之前关系不生效，不带来权限；不需要了可以撤回。处理过的留 7 天，看得到结局和原因。', g.mine)}
      {group('others', '还在等别人确认', '你看得到，但不归你确认。', g.others)}
    </>
  );
}

export default function Team() {
  const [src, setSrc] = useState<{ tick: number; teams: SourceResult | null; areas: SourceResult | null; people: SourceResult | null; proposals: SourceResult | null }>({ tick: -1, teams: null, areas: null, people: null, proposals: null });
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [assistantDisabled, setAssistantDisabled] = useState(false);
  const [relations, setRelations] = useState<{ tick: number; body: unknown } | null>(null);
  useEffect(() => {
    const read = new AbortController();
    void getSeatSessionRelations(read.signal).then(body => {
      if (!read.signal.aborted) setRelations({ tick, body });
    });
    return () => read.abort();
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => subscribeAdminToken(reload), [reload]);
  useEffect(() => {
    let live = true;
    if (tick === 0) setLoading(true); // 办完事重读时不闪骨架、不丢滚动位置：卡片原地更新
    void Promise.all([getTeams(), getTeamAreas(), getRelationProposals()]).then(async ([teams, areas, proposals]) => {
      // 人的列表只有管理员读得到，也只在管理员的操作里用：是管理员的视图才去读
      const admin = ok(teams) && isAdminView(teamsOf(teams.body));
      const people = admin ? await getTeamPeople() : null;
      if (!live) return;
      setSrc({ tick, teams, areas, people, proposals });
      setLoading(false);
    });
    return () => { live = false; };
  }, [tick]);

  const t = useMemo(() => teamsOf(ok(src.teams) ? src.teams!.body : null), [src]);
  const areas = useMemo(() => (ok(src.areas) ? areasOf(src.areas!.body) : []), [src]);
  const people = useMemo(() => (ok(src.people) ? peopleOf(src.people!.body) : []), [src]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? '一位同事';
  const proposals = useMemo(() => (ok(src.proposals) ? proposalsOf(src.proposals!.body) : []), [src]);
  const names = useMemo(() => knownNames(t, people), [t, people]);
  const admin = isAdminView(t);
  const { params: manage, close: closeManage, update: updateManage } = useDialog<ManageParams>('team-manage');
  useEffect(() => () => closeManage(), [closeManage]);
  useEffect(() => {
    if (!manage) return;
    const selected = claimedTeams(t).find((team) => team.host === manage.t.host && team.team === manage.t.team);
    if (!admin || !selected || !manageableTeam(selected)) { closeManage(); return; }
    if (selected !== manage.t || areas !== manage.areas || people !== manage.people) {
      updateManage({ ...manage, t: selected, areas, people });
    }
  }, [admin, areas, closeManage, manage, people, t, updateManage]);
  // 「哪些席位归我」和团队是一对，两边都读回来才一起换；重读的时候照上一对，开着的会话窗口不跟着没了
  const [mine, setMine] = useState<unknown>(null);
  useEffect(() => { if (src.tick === tick && relations?.tick === tick) setMine(relations.body); }, [src, relations, tick]);

  const problem = sourceProblem('团队', src.teams);
  const teams = useMemo(() => claimedTeams(t), [t]);
  const { open, params, close } = useDialog<UnassignParams>('team-seat-unassign');
  useEffect(() => {
    if (!open || !params) return;
    const team = teams.find(t => t.host === params.t.host && t.team === params.t.team);
    const member = team?.members.find(m => m.seat === params.m.seat && m.seat_id === params.m.seat_id);
    if (!team || !member || !assignOps(team, member).unassign) close();
  }, [teams, open, params, close]);
  const { params: removing, close: closeRemove } = useDialog<RemoveParams>('team-remove');
  useEffect(() => {
    if (!removing) return;
    const now = [...teams, ...(t.unclaimed ?? [])].find(x => x.host === removing.t.host && x.team === removing.t.team);
    if (!now || !removableTeam(now, t.can)) closeRemove();
  }, [teams, t, removing, closeRemove]);
  const areaGrouping = useMemo(() => claimedAreaGroups(t), [t]);
  const empty = problem || loading ? null : emptyText(t, admin);

  return (
    <WmPage wide loading={loading}>
      <p className="wm-team-intro"><Link className="wm-tap" to="/areas">查看领域与负责人</Link></p>
      {problem && <Alert className="wm-team-alert" type={problem.type} showIcon message={problem.text} />}
      {notice && <Alert className="wm-team-alert wm-team-note" type="info" showIcon closable onClose={() => setNotice(null)} data-testid="team-notice"
        message={notice} />}
      {!loading && proposals.length > 0 && <ProposalsSection list={proposals} names={names} onDone={reload} />}
      {empty && (
        <Empty className="wm-team-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span data-testid="team-empty">{empty}</span>} />
      )}
      {teams.length > 0 && (
        <section aria-labelledby="claimed-teams-title" data-testid="claimed-teams">
          <div className="wm-team-sec"><h3 id="claimed-teams-title">已认领的团队</h3></div>
          {areaGrouping.grouped ? (
            areaGrouping.groups.map((g) => (
              <div key={g.id} data-testid="team-area-group" data-area={g.id} className="wm-team-area-group">
                <div className="wm-team-sec"><h4>{g.name}</h4></div>
                <div className="wm-team-grid">
                  {g.teams.map((x) => <TeamBlock key={JSON.stringify([g.id, x.host, x.team])} t={x} can={t.can} nameOf={nameOf} areas={areas} people={people} onDone={reload} onNotice={setNotice} admin={admin} mine={mine} assistantDisabled={assistantDisabled} onAssistantDisabled={() => setAssistantDisabled(true)} />)}
                </div>
              </div>
            ))
          ) : (
            <div className="wm-team-grid">
              {teams.map((x) => <TeamBlock key={JSON.stringify([x.host, x.team])} t={x} can={t.can} nameOf={nameOf} areas={areas} people={people} onDone={reload} onNotice={setNotice} admin={admin} mine={mine} assistantDisabled={assistantDisabled} onAssistantDisabled={() => setAssistantDisabled(true)} />)}
            </div>
          )}
        </section>
      )}
      {admin && (t.unclaimed?.length ?? 0) > 0 && (
        <section className="wm-team-unclaimed">
          <div className="wm-team-sec"><h3>待认领的团队</h3><span className="wm-team-n">{t.unclaimed!.length}</span><span className="wm-team-cap">{areas.length > 0 ? '认领可多选领域（一主多协作）并一并指定多位负责人。' : '还没有领域：先到「领域」页建一个，再回来认领。'}</span></div>
          <div className="wm-team-claims">{t.unclaimed!.map((x) => <ClaimCard key={`${x.host}-${x.team}`} t={x} areas={areas} people={people} can={t.can} onDone={reload} onNotice={setNotice} />)}</div>
        </section>
      )}
    </WmPage>
  );
}
