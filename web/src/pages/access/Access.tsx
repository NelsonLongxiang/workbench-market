/**
 * 谁能做什么（照产品化原型 3fbfd0b 的 #/access）：两个页签。
 *  · 人和权限：上面是「待你核准的授予」卡片（当场核准，或者不给并写理由），下面是给出去的全部权限，按人排。
 *  · 角色预设：每个角色一张卡（几条生效中的授予在用），选一个看它在七大块上能看、能做、能拍板、能管什么；矩阵由服务端算。
 *  · 账号（P4）：站内账号的管理——待核准的注册、建人、重置密码、解锁、停用恢复（AccountsTab.tsx）。只给管理员；认出了人、明知没有管理权的不去问。
 * 「以某人的身份看」、红线清单、AI 员工遇到动作怎么办、全部留痕，等身份线的接口，现在不出现（不放占位）。
 * 谁能看：照接口实际返回的来。授予、主体、角色、矩阵几个接口只给能管的人；认出了人、明知没有管理权的就不去问（mayReadAccessAdmin）。读不到授予时，「人和权限」改用
 * /api/auth/me 带的本人角色显示「你的权限」，下面一句别人的权限谁能看。
 * 判断逻辑在 web/src/access-view.ts（有单测）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Empty, Input, Modal, Skeleton, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import WmPage from '../../components/WmPage';
import AccountsTab from './AccountsTab';
import { approveAccessGrant, declineAccessGrant, getAccessGrants, getAccessMatrix, getAccessNonHuman, getAccessPrincipals, getAccessRoles, getAuthMe } from '../../api';
import { adminActive, subscribeAdminToken } from '../../admin-token';
import {
  ACCESS_TABS, CELL_LEGEND, actionProblem, cellLabel, declineReasonOk, grantRows, grantsOf, indexPrincipals, kindLabel, matrixOf,
  pendingGrants, principalName, responsibleOf, UNOWNED, roleName, roleUsage, rolesOf, SCOPED_CELL, scopeEffectNote, scopeLabel, scopeNotYetEffective, sourceProblem, statusLabel, tabFromQuery, termLabel, SCOPE_PENDING,
  OTHERS_ONLY_ADMINS, myRolesOf, mayReadAccessAdmin, summaryDo, approvalText, approveState, groupAccessGrants, grantOrigin, grantGiverOrigin, grantCurrentlyActive,
  supersededCloseReason, migrationCloseReason, closurePendingOf, nonHumanAccessOf, accessHeaderCount,
} from '../../access-view';
import type { AccessGroup, AccessTab, Grant, NonHumanAiStaffView, NonHumanNodeView, Principal, RoleInfo, SourceResult, Tone } from '../../access-view';

import { useDialog } from '../../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';

const TAG: Record<Tone, string> = { success: 'success', warning: 'warning', danger: 'error', default: 'default' };
const ok = (r: SourceResult | null) => !!r && r.status >= 200 && r.status < 300;

/** limited：认出了人、明知没有管理权（主体、角色、矩阵、非人清单几个读接口没去问）；授予照常问（L19 起登录的人读得到自己能放行的那些） */
type Sources = { grants: SourceResult | null; principals: SourceResult | null; roles: SourceResult | null; matrix: SourceResult | null; nonHuman: SourceResult | null; me: unknown; limited: boolean };
const NONE: Sources = { grants: null, principals: null, roles: null, matrix: null, nonHuman: null, me: null, limited: false };
/** 没去问的管理读接口：按身份已知问了也是 403，页面照 403 的样子说（不是取到的数据） */
const NOT_ASKED: SourceResult = { status: 403, body: null };

function PendingCard({ g, who, kind, role, by, scope, approval, onDone }: { g: Grant; who: string; kind: string; role: string; by: string; scope: string; approval: string | null; onDone: () => void }) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const can = approveState(g);
  const act = async (fn: () => Promise<SourceResult>) => {
    setBusy(true); setErr(null);
    const r = await fn();
    setBusy(false);
    const p = actionProblem(r);
    if (p) setErr(p); else onDone();
  };
  return (
    <div className="wm-acc-ask" data-testid="acc-pending" data-id={g.id}>
      <div className="wm-acc-ask-head">
        <b>{by} 想给 {who} 加一项权限</b>
        {kind && <span className="wm-acc-kind">{kind}</span>}
        <Tag color="warning" className="wm-acc-ask-st">待核准</Tag>
      </div>
      <div className="wm-acc-ask-role">{role}</div>
      <div className="wm-acc-ask-meta">范围：{scope} · 期限：{termLabel(g.expires_at, Date.now())}{g.expires_at !== null ? '，到期自动收回' : ''}{g.reason ? ` · 理由：${g.reason}` : ''}</div>
      {approval && <div className="wm-acc-ask-approval" data-testid="acc-approval">这一项{approval}</div>}
      {declining ? (
        <div className="wm-acc-decline">
          <Input.TextArea data-testid="acc-decline-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoSize={{ minRows: 2, maxRows: 4 }} placeholder="写一句为什么不给（会留痕）" />
          <div className="wm-acc-ask-ops">
            <Button size="small" danger disabled={!declineReasonOk(reason)} loading={busy} data-testid="acc-decline-confirm" onClick={() => act(() => declineAccessGrant(g.id, reason.trim()))}>确认不给</Button>
            <Button size="small" type="text" disabled={busy} onClick={() => { setDeclining(false); setReason(''); }}>算了</Button>
          </div>
        </div>
      ) : (
        <div className="wm-acc-ask-ops">
          <Button size="small" type="primary" loading={busy} disabled={!can.enabled} title={can.note ?? undefined} data-testid="acc-approve" onClick={() => act(() => approveAccessGrant(g.id))}>核准</Button>
          <Button size="small" disabled={busy} data-testid="acc-decline" onClick={() => setDeclining(true)}>不给</Button>
          {can.note && <span className="wm-acc-ask-denied" data-testid="acc-approve-denied">{can.note}</span>}
        </div>
      )}
      {err && <Alert className="wm-acc-ask-err" type="warning" showIcon message={err} />}
    </div>
  );
}

type RevokeTarget = { grant: Grant; defaultReason?: string; titlePrefix?: string };

type RevokeParams = { target: RevokeTarget; people: Map<string, Principal>; roles: Map<string, RoleInfo>; onDone: () => void };

export function AccessRevokeDialog({ state, dialog }: { state: DialogState<RevokeParams>; dialog: RegisteredDialog<RevokeParams> }) {
  if (!state.open || !state.params) return null;
  return <RevokeGrant key={state.params.target.grant.id} {...state.params} onClose={dialog.close} />;
}

function RevokeGrant({ target, people, roles, onClose, onDone }: { target: RevokeTarget; people: Map<string, Principal>; roles: Map<string, RoleInfo>; onClose: () => void; onDone: () => void }) {
  const { grant, defaultReason = '', titlePrefix = '收回授予' } = target;
  const { message } = App.useApp();
  const [reason, setReason] = useState(defaultReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const submit = async () => {
    if (lock.current || !reason.trim()) return;
    lock.current = true; setBusy(true); setError('');
    const result = await declineAccessGrant(grant.id, reason.trim());
    lock.current = false; setBusy(false);
    const problem = actionProblem(result);
    if (problem) { setError(problem); return; }
    onClose(); onDone(); void message.success(defaultReason ? '已收口这条旧授予' : '已收回这条授予');
  };
  return <Modal open title={`${titlePrefix} #${grant.id}`} onCancel={busy ? undefined : onClose} maskClosable={false}
    okText="确认收回" cancelText="取消" okButtonProps={{ danger: true, disabled: !reason.trim() }} confirmLoading={busy} onOk={() => void submit()}>
    <p>{principalName(grant.principal_id, people)} · {roleName(grant.role, roles)} · {scopeLabel(grant.scope, undefined, grant.scope_name)}</p>
    <p>只收回这一条授予，其他授予保留；收回会完整留痕在授予记录里，收回后仍可能通过其他授予拥有相同权限。</p>
    <label>收回理由<Input.TextArea aria-label="收回理由" value={reason} maxLength={500} autoSize={{ minRows: 2, maxRows: 4 }} onChange={e => setReason(e.target.value)} /></label>
    {error && <Alert className="wm-acc-err" type="error" showIcon message={error} data-testid="acc-revoke-error" />}
  </Modal>;
}

export default function Access() {
  const [params, setParams] = useSearchParams();
  const tab = tabFromQuery(params.get('tab'));
  const [src, setSrc] = useState<Sources>(NONE);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [roleSel, setRoleSel] = useState<string | null>(null);
  const { show, close } = useDialog<RevokeParams>('access-revoke');
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive, () => false);
  const canRevoke = admin && !src.limited && ok(src.grants);
  useEffect(() => { if (!canRevoke) close(); }, [canRevoke, close]);
  useEffect(() => () => close(), [tab, close]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => subscribeAdminToken(reload), [reload]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    // 先认人。授予照常问：管理员看全部，登录的人（L19）只拿到自己能放行的待核授予，没有就是空列表。
    // 主体、角色、矩阵、非人清单只给有管理权的：明知没有的（普通员工、负责人、管理层）不去问，当作 403
    void getAuthMe().then(async (me) => {
      const limited = !mayReadAccessAdmin(me, adminActive());
      const [grants, principals, roles, matrix, nonHuman] = await Promise.all([
        getAccessGrants(),
        ...(limited ? [NOT_ASKED, NOT_ASKED, NOT_ASKED, NOT_ASKED] : [getAccessPrincipals(), getAccessRoles(), getAccessMatrix(), getAccessNonHuman()]),
      ]);
      if (!live) return;
      setSrc({ grants, principals, roles, matrix, nonHuman, me, limited });
      setLoading(false);
    });
    return () => { live = false; };
  }, [tick]);

  const grants = useMemo(() => (ok(src.grants) ? grantsOf(src.grants!.body) : []), [src]);
  const people = useMemo<Map<string, Principal>>(() => (ok(src.principals) ? indexPrincipals(src.principals!.body) : new Map()), [src]);
  const roles = useMemo<Map<string, RoleInfo>>(() => (ok(src.roles) ? rolesOf(src.roles!.body) : new Map()), [src]);
  const setRevoking = (target: RevokeTarget) => show({ target, people, roles, onDone: reload });
  const matrix = useMemo(() => (ok(src.matrix) ? matrixOf(src.matrix!.body) : null), [src]);
  const nonHuman = useMemo(() => (ok(src.nonHuman) ? nonHumanAccessOf(src.nonHuman!.body) : null), [src]);
  const pending = pendingGrants(grants);
  const rows = grantRows(grants, people);
  const groups = groupAccessGrants(grants, people, now);
  const personGroups = groups.filter(g => g.kind === 'person');
  const otherGroups = groups.filter(g => g.kind !== 'person');
  const usage = roleUsage(grants);
  const selected = matrix?.roles.find((r) => r.id === roleSel) ?? matrix?.roles[0] ?? null;
  const blocks = useMemo(() => new Map((matrix?.blocks ?? []).map((b) => [b.key, b.name])), [matrix]);
  const byLabel = (g: Grant) => { const by = grantOrigin(g.created_by, people, g.created_by_principal); return by.name + (by.channel ? `（${by.channel}）` : ''); };
  const scopeText = (s: string, name?: unknown) => scopeLabel(s, blocks, name);
  const pick = (t: AccessTab) => setParams(t === 'people' ? {} : { tab: t }, { replace: true });

  const grantColumns: ColumnsType<Grant> = [
    { title: '状态', dataIndex: 'status', width: 120, render: (_v, g) => {
      // 一条授予只显示一个状态（以服务端的 scope_effect 为准）：范围统一判定还不认的只标「尚未生效」，不再同时标「生效中」；
      // 部门范围标「生效中」，后面补一句只在哪里起作用（这是说明，不是第二个状态）
      if (g.status === 'active' && !grantCurrentlyActive(g, now)) return <span data-testid="acc-grant-status"><Tag>已过期</Tag></span>;
      if (scopeNotYetEffective(g)) return <span className="wm-acc-st" data-testid="acc-grant-status"><Tag color="warning" title={SCOPE_PENDING}>尚未生效</Tag></span>;
      const s = statusLabel(g.status === 'active' && !grantCurrentlyActive(g, now) ? 'expired' : g.status), note = scopeEffectNote(g);
      return <span className="wm-acc-st" data-testid="acc-grant-status"><Tag color={TAG[s.tone]}>{s.text}</Tag>{note && <span className="wm-acc-note">{note}</span>}</span>;
    } },
    { title: '角色', dataIndex: 'role', render: (_v, g) => roleName(g.role, roles) },
    { title: '范围', dataIndex: 'scope', render: (_v, g) => scopeText(g.scope, g.scope_name) },
    { title: '期限', dataIndex: 'expires_at', render: (_v, g) => termLabel(g.expires_at, Date.now()) },
    { title: '谁给的', dataIndex: 'approved_by', render: (_v, g) => { const origin = grantGiverOrigin(g, people); return <span>{origin.name}{origin.channel && <small className="wm-acc-muted">（{origin.channel}）</small>}</span>; } },
    { title: '理由', dataIndex: 'reason', render: (v: string) => v || '—' },
  ];

  const summary = (group: AccessGroup) => {
    const visible = group.effective.filter(g => !scopeNotYetEffective(g));
    const closing = closurePendingOf(group);
    if (people.get(group.principal_id)?.status === 'disabled') return <span className="wm-acc-muted">账号已停用</span>;
    if (!visible.length) return <span className="wm-acc-muted">暂无生效权限</span>;
    return <div className="wm-acc-summary">{visible.map(g => <span key={g.id} data-testid="acc-summary-grant">
      <b>{roleName(g.role, roles)}</b><span>{scopeText(g.scope, g.scope_name)}</span>
      {scopeEffectNote(g) && <span className="wm-acc-note">{scopeEffectNote(g)}</span>}
    </span>)}{group.covered.size > 0 && <small className="wm-acc-muted" data-testid="acc-covered-count">另有 {group.covered.size} 条授予被「属主 · 全部」覆盖</small>}
      {group.superseded.size > 0 && <small className="wm-acc-muted" data-testid="acc-superseded-count">另有 {group.superseded.size} 条旧「部门负责人」已由领域负责人接替</small>}
      {closing.size > 0 && <Tag color="warning" data-testid="acc-closure-count">{closing.size} 条旧授予待收口</Tag>}</div>;
  };
  const columns: ColumnsType<AccessGroup> = [
    { title: '谁', key: 'who', width: 200, render: (_v, group) => <span className="wm-acc-who"><b>{principalName(group.principal_id, people)}</b>{group.kind !== 'person' && <span className="wm-acc-kind">{kindLabel(group.kind as Principal['kind']) || '主体未识别'}</span>}</span> },
    { title: '当前权限', key: 'summary', render: (_v, group) => summary(group) },
    { title: '授予记录', key: 'total', width: 125, render: (_v, group) => group.grants.length + ' 条' },
  ];
  const details = (group: AccessGroup) => { const closing = closurePendingOf(group); return <div className="wm-acc-grant-detail" data-testid="acc-grant-detail">
    <p className="wm-acc-cap">全部 {group.grants.length} 条授予保留。覆盖与接替提示只作概览，不自动收回任何授予，也不改变服务端判权。标「待收口」的是迁移补的、或已由领域负责人接替的旧授予，由管理员逐条收口。</p>
    <Table<Grant> size="small" rowKey="id" className="wm-acc-detail-table" rowClassName={g => group.covered.has(g.id) || group.superseded.has(g.id) ? 'wm-acc-covered' : ''} dataSource={group.grants} pagination={false} scroll={{ x: 880 }} columns={[
      { title: '编号', dataIndex: 'id', width: 65, render: (id: number) => '#' + id },
      ...grantColumns,
      { title: '概览说明', key: 'covered', render: (_v, g) => <>{group.covered.has(g.id)
        ? <Tag data-testid="acc-covered">已由属主 · 全部覆盖（#{group.covered.get(g.id)}）</Tag>
        : group.superseded.has(g.id)
          ? <Tag color="blue" data-testid="acc-superseded">已由领域负责人接替（#{group.superseded.get(g.id)}）</Tag>
          : null}{closing.has(g.id) && <Tag color="warning" data-testid="acc-closure-pending">{closing.get(g.id) === 'migration' ? '待收口：迁移补的' : '待收口'}</Tag>}</> },
      { title: '操作', key: 'revoke', width: 96, render: (_v, g) => !canRevoke ? null : group.superseded.has(g.id)
        ? <Button size="small" danger onClick={() => setRevoking({ grant: g, defaultReason: supersededCloseReason(group.superseded.get(g.id)!), titlePrefix: '收口旧部门负责人授予' })} data-testid="acc-close-dept-lead">一键收口</Button>
        : closing.get(g.id) === 'migration'
          ? <Button size="small" danger onClick={() => setRevoking({ grant: g, defaultReason: migrationCloseReason(group.covered.get(g.id)!), titlePrefix: '收口迁移补的授予' })} data-testid="acc-close-migration">一键收口</Button>
        : ['active', 'draft', 'pending'].includes(g.status)
          ? <Button size="small" danger onClick={() => setRevoking({ grant: g })} data-testid="acc-revoke">收回</Button>
          : null },
    ]} />
  </div>; };

  const peopleTab = (() => {
    const p = sourceProblem('给出去的权限', src.grants);
    const mine = src.grants && (src.limited || src.grants.status === 401 || src.grants.status === 403) ? myRolesOf(src.me) : null;
    // 没有管理权、但有轮到你放行的授予（管理层、属主放行带业务的那些）：卡片放在「你的权限」上面
    const asks = mine && ok(src.grants) && pending.length > 0 ? (
      <>
        <div className="wm-acc-sec"><h3>待你核准</h3><span className="wm-acc-n">{pending.length}</span></div>
        <div className="wm-acc-asks">{pending.map((g) => (
          <PendingCard key={g.id} g={g} who={principalName(g.principal_id, people)} kind={kindLabel(people.get(g.principal_id)?.kind)} role={roleName(g.role, roles)} by={byLabel(g)} scope={scopeText(g.scope)} approval={approvalText(g.role, roles)} onDone={reload} />
        ))}</div>
      </>
    ) : null;
    if (mine) return (
      <div className="wm-acc-mine" data-testid="acc-mine">
        {asks}
        <div className="wm-acc-sec"><h3>你的权限</h3><span className="wm-acc-n">{mine.length}</span><span className="wm-acc-cap">什么角色 · 在什么范围 · 到什么时候</span></div>
        {mine.length === 0
          ? <p className="wm-acc-mine-empty">你现在还没有生效中的角色。需要权限时找你的负责人或管理员，他们起草、核准之后会出现在这里。</p>
          : <ul className="wm-acc-mine-list">{mine.map((r, i) => (
            <li key={`${r.id}-${r.scope}-${i}`} data-testid="acc-mine-role">
              <b>{r.name}</b>
              <span>{scopeText(r.scope, r.scope_name)}</span>
              <span>{termLabel(r.expires_at, Date.now())}</span>
              {scopeNotYetEffective({ ...r, status: 'active' }) && <span className="wm-acc-note" title={SCOPE_PENDING}>尚未生效</span>}
              {scopeEffectNote({ ...r, status: 'active' }) && <span className="wm-acc-note">{scopeEffectNote({ ...r, status: 'active' })}</span>}
            </li>
          ))}</ul>}
        <p className="wm-acc-mine-cap">{OTHERS_ONLY_ADMINS}</p>
      </div>
    );
    if (p) return <Alert className="wm-acc-alert" type={p.type} showIcon message={p.text} />;
    return (
      <>
        <p className="wm-acc-intro">一个人或一个 AI 员工能做什么，看四样：是谁、给了什么角色、在什么范围里、到什么时候。AI 员工、工作台和外部节点都要挂在一个负责的人名下；那个人被停用，名下的权限也一起不能用。</p>
        {pending.length > 0 && (
          <>
            <div className="wm-acc-sec"><h3>待你核准</h3><span className="wm-acc-n">{pending.length}</span></div>
            <div className="wm-acc-asks">{pending.map((g) => (
              <PendingCard key={g.id} g={g} who={principalName(g.principal_id, people)} kind={kindLabel(people.get(g.principal_id)?.kind)} role={roleName(g.role, roles)} by={byLabel(g)} scope={scopeText(g.scope, g.scope_name)} approval={approvalText(g.role, roles)} onDone={reload} />
            ))}</div>
          </>
        )}
        <div className="wm-acc-sec"><h3>给出去的权限</h3><span className="wm-acc-n" data-testid="acc-header-count">{accessHeaderCount(personGroups.length, nonHuman)}</span><span className="wm-acc-cap">一人一行；展开查看全部授予、范围、期限和来源</span></div>
        {rows.some(scopeNotYetEffective) && <div className="wm-acc-pending-cap" data-testid="acc-pending-cap">标「尚未生效」的是按台、流程、工具、对象给的权限：统一判定还不认这几种范围，现在先按没有算。领域、部门范围的照常起作用。</div>}
        {sourceProblem('人的名字', src.principals) && <Alert className="wm-acc-alert" type="info" showIcon message="读不到人的名字，先用标识显示。" />}
        {rows.length === 0 && !(nonHuman && (nonHuman.ai_staff.length > 0 || nonHuman.external_nodes.length > 0))
          ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有给出去的权限。管理员起草一项授予、提交之后，会出现在这里等核准。" />
          : <>
            {rows.length > 0 && <Table<AccessGroup> className="wm-acc-table" data-testid="acc-people-table" size="middle" rowKey="principal_id" columns={columns} dataSource={personGroups}
              expandable={{ expandedRowRender: details, expandRowByClick: false }}
              locale={{ emptyText: '当前授予中没有人员记录' }} pagination={personGroups.length > 20 ? { pageSize: 20 } : false} />}
            {otherGroups.length > 0 && <>
              <div className="wm-acc-sec"><h3>其他主体的权限</h3><span className="wm-acc-n">{otherGroups.length}</span><span className="wm-acc-cap">这里是授予主体，不代表节点名册或全部工具授权</span></div>
              <Table<AccessGroup> className="wm-acc-table" data-testid="acc-other-table" size="middle" rowKey="principal_id" columns={[
                ...columns,
                { title: '挂在谁名下', key: 'responsible', width: 180, render: (_v, group) => { const who = responsibleOf(group.principal_id, people); return who === UNOWNED ? <Tag color="warning" data-testid="acc-other-unowned">{who}</Tag> : who; } },
              ]} dataSource={otherGroups} expandable={{ expandedRowRender: details }} pagination={otherGroups.length > 20 ? { pageSize: 20 } : false} />
            </>}
            {nonHuman && (nonHuman.ai_staff.length > 0 || nonHuman.external_nodes.length > 0) && (
              <div data-testid="acc-non-human-section">
                {nonHuman.ai_staff.length > 0 && <>
                  <div className="wm-acc-sec">
                    <h3>AI 员工</h3>
                    <span className="wm-acc-n" data-testid="acc-ai-staff-count">{nonHuman.ai_staff.length}</span>
                    <span className="wm-acc-muted">MCP 会话、挂在谁名下、市场工具与各台工具授权{nonHuman.counts.unassigned > 0 ? ` · ${nonHuman.counts.unassigned} 项未挂人` : ''}</span>
                  </div>
                  <Table<NonHumanAiStaffView> className="wm-acc-table" data-testid="acc-ai-staff-table" size="middle" rowKey="id" dataSource={nonHuman.ai_staff}
                    pagination={nonHuman.ai_staff.length > 20 ? { pageSize: 20 } : false}
                    columns={[
                      { title: 'AI 员工', key: 'name', width: 200, render: (_v, r) => <span className="wm-acc-who"><b>{r.name}</b><Tag color={r.status === 'active' ? 'success' : 'default'}>{r.status === 'active' ? '启用' : '已停用'}</Tag></span> },
                      { title: '挂在谁名下', key: 'owner', width: 180, render: (_v, r) => r.unassigned
                        ? <Tag color="warning" data-testid="acc-unassigned">未挂人</Tag>
                        : <span>{r.responsible_name || '—'}{r.responsible_active === false && <Tag color="error">责任人已停用</Tag>}</span> },
                      { title: '市场工具', key: 'market_tools', render: (_v, r) => r.market_tools.length > 0 ? r.market_tools.join('、') : <span className="wm-acc-muted">无</span> },
                      { title: '工作台工具授权', key: 'bench_grants', render: (_v, r) => <>
                        {r.bench_grants.length > 0
                          ? r.bench_grants.map((bg) => <div key={bg.bench}><b>{bg.bench_title}</b>：{bg.tools.join('、')}</div>)
                          : <span className="wm-acc-muted">无</span>}
                        {r.pending_requests > 0 && <small className="wm-acc-muted">（另有 {r.pending_requests} 条待审申请）</small>}
                      </> },
                    ]} />
                </>}
                {nonHuman.external_nodes.length > 0 && <>
                  <div className="wm-acc-sec">
                    <h3>外部节点</h3>
                    <span className="wm-acc-n" data-testid="acc-external-nodes-count">{nonHuman.external_nodes.length}</span>
                    <span className="wm-acc-muted">已上报的外部 A2A 节点与席位概览</span>
                  </div>
                  <Table<NonHumanNodeView> className="wm-acc-table" data-testid="acc-external-nodes-table" size="middle" rowKey="id" dataSource={nonHuman.external_nodes}
                    pagination={nonHuman.external_nodes.length > 20 ? { pageSize: 20 } : false}
                    columns={[
                      { title: '外部节点', key: 'name', width: 220, render: (_v, r) => <span className="wm-acc-who"><b>{r.name}</b>{r.needs_review && <Tag color="warning">待核</Tag>}</span> },
                      { title: '挂在谁名下', key: 'owner', width: 180, render: (_v, r) => r.unassigned ? <Tag color="warning" data-testid="acc-unassigned">未挂人</Tag> : (r.responsible_name || '—') },
                      { title: '席位数', dataIndex: 'seat_count', width: 100 },
                      { title: '最近上报', dataIndex: 'reported_at', render: (v: string) => v || '—' },
                    ]} />
                </>}
              </div>
            )}
          </>}
      </>
    );
  })();

  const rolesTab = (() => {
    const p = sourceProblem('角色', src.matrix);
    if (p) return <Alert className="wm-acc-alert" type={p.type} showIcon message={p.text} />;
    if (!matrix || matrix.roles.length === 0) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有角色。角色随系统带着，读不到说明服务还没就绪，稍后再看。" />;
    return (
      <>
        <p className="wm-acc-intro">预设是随系统带的一组现成的角色，装上就能用。内置的预设改不了，要调整就复制一份再改。一个人可以同时有几个角色，范围各管各的。</p>
        <div className="wm-acc-roles">{matrix.roles.map((r) => (
          <button key={r.id} type="button" className={r.id === selected?.id ? 'wm-acc-role on' : 'wm-acc-role'} data-testid="acc-role" data-id={r.id} onClick={() => setRoleSel(r.id)}>
            <span className="wm-acc-role-head"><b>{r.name}</b><span className="wm-acc-kind">{r.preset ? '内置' : '自定义'}</span></span>
            <span className="wm-acc-role-use">{usage.get(r.id) ?? 0} 条授予在用</span>
            {approvalText(r.id, roles) && <span className="wm-acc-role-approval" data-testid="acc-role-approval">{approvalText(r.id, roles)}</span>}
          </button>
        ))}</div>
        {selected && (
          <>
            <div className="wm-acc-sec"><h3>{selected.name}</h3><span className="wm-acc-cap">{selected.preset ? '内置预设' : '自定义角色'}</span></div>
            <div className="wm-acc-four">
              <div><b>能看</b>{selected.summary.see.replace(/^能看：/, '') || '—'}</div>
              <div><b>能做</b>{summaryDo(selected.summary.do) || '—'}</div>
              <div><b>能拍板</b>{selected.summary.decide.replace(/^能拍板：/, '') || '—'}</div>
              <div><b>不能</b>{selected.summary.cannot.replace(/^不能：/, '') || '—'}</div>
            </div>
            <table className="wm-acc-matrix" data-testid="acc-matrix">
              <thead><tr><th>系统里的哪一块</th>{matrix.kinds.map((k) => <th key={k.key}>{k.name}</th>)}</tr></thead>
              <tbody>{matrix.blocks.map((b) => (
                <tr key={b.key}><td><b>{b.name}</b></td>{matrix.kinds.map((k) => {
                  const cell = selected.cells?.[b.key]?.[k.key], c = cellLabel(cell);
                  return <td key={k.key}><span className={`wm-acc-cell wm-acc-cell-${c.tone}`} title={cell === 'scoped' ? SCOPED_CELL : undefined}>{c.text}</span></td>;
                })}</tr>
              ))}</tbody>
            </table>
            <div className="wm-acc-legend">
              {CELL_LEGEND.map((c) => { const l = cellLabel(c); return <span key={c} className={`wm-acc-cell wm-acc-cell-${l.tone}`}>{l.text}</span>; })}
              <span className="wm-acc-cap">能管什么看「管理」一列。「范围内」由给权限时选的范围决定：领域范围在这个领域里起作用，部门范围只在数据视图和经验库里起作用，按台、流程、工具、对象给的范围统一判定还不认。</span>
            </div>
          </>
        )}
      </>
    );
  })();

  return (
    <WmPage>
      <div className="wm-acc-tabs" role="tablist">
        {ACCESS_TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'wm-acc-tab on' : 'wm-acc-tab'} data-testid={`acc-tab-${t.key}`} onClick={() => pick(t.key)}>{t.name}</button>
        ))}
      </div>
      {loading ? <Skeleton active /> : tab === 'people' ? peopleTab : tab === 'accounts'
        ? (src.limited ? <Alert className="wm-acc-alert" type="warning" showIcon message="账号只有管理员能看、能管。" data-testid="acct-limited" /> : <AccountsTab key={tick} />)
        : rolesTab}
    </WmPage>
  );
}
