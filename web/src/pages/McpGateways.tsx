import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { McpUpstreamRemoveParams } from '../components/McpUpstreamRemoveDialog';
import { useDialog } from '../cordis-shell/ShellContext.tsx';
import type { McpSessionRevokeParams } from '../components/McpSessionRevokeDialog.tsx';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan.ts';
import BenchMcpRequests from './BenchMcpRequests';
import type { ResponsibilityConfirmParams } from './mcp/McpResponsibilityConfirmDialog';
import McpCallFailures, { spanText, useCallFailures } from './mcp/McpCallFailures';
import McpCallLog from './mcp/McpCallLog';
import type { McpSessionNewParams } from './mcp/McpSessionNewDialog';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Card, Empty, Input, Modal, Popover, Select, Space, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { KeyOutlined, PlusOutlined } from '@ant-design/icons';
import { ProTable } from '@ant-design/pro-components';
import type { ProColumns } from '@ant-design/pro-components';
import { paging } from '../paging';
import WmPage from '../components/WmPage';
import AlsoInAttention from '../components/AlsoInAttention';
import Parts, { usePart } from '../components/Parts';
import RowActions from '../components/RowActions';
import RelTime from '../components/RelTime';
import ReasonPick from '../components/ReasonPick';
import { REASONS } from '../reasons';
import { adminActive, adminLogin, apiFetch, checkAdminToken, setAdminToken, subscribeAdminToken } from '../admin-token';
import { indexPrincipals, personOptions, principalName } from '../access-view';
import { api, getAccessPrincipals, getMarketSkillFile } from '../api';
import { skillHref } from '../market-view';
import {
  callAsked,
  callLogHref,
  callQuery,
  formatGrantViewLabel,
  formatGrantViewTooltip,
  formatUnavailableGrantLabel,
  gatewayTab,
  type GrantViewItem,
  inSessionPart,
  MCP_HEADER_PLAIN,
  MCP_HEADER_SUBTITLE,
  MCP_TECH_NOTES,
  type McpUpstreamViewRow,
  resolveGrantViewItems,
  sessionIdleState,
  sessionNeedsOwner,
  type SessionPart,
  sessionParts,
  summarizeSessionGrants,
  upstreamPutEntry,
  upstreamReachabilityState,
} from '../mcp-gateways-view';

/** 拿到令牌的人接下来要知道怎么调：技能「能力接入」里讲 REST 接口的那一页。库里没有这一页就什么都不写；新开一页，只显示一次的令牌还留在这里 */
const REST_GUIDE = 'references/rest.md';
function RestGuideLink() {
  const [to, setTo] = useState('');
  useEffect(() => {
    let live = true;
    void getMarketSkillFile('wm-capability-access', REST_GUIDE).then((r) => {
      const slug = r.status === 200 ? (r.body as { slug?: unknown } | null)?.slug : null;
      if (live && typeof slug === 'string') setTo(skillHref(slug, REST_GUIDE));
    });
    return () => { live = false; };
  }, []);
  return to ? <Typography.Paragraph data-testid="mcp-rest-guide">拿令牌怎么调接口，把这一页一起发给对方：<a href={to} target="_blank" rel="noopener noreferrer">REST 接口说明</a></Typography.Paragraph> : null;
}

/** #379 / #474：上游带可达状态（reachable=null 表示未探测或已停用） */
type McpUpstreamRow = McpUpstreamViewRow;
interface McpSession {
  id: number; name: string; grants: string[]; grants_view?: GrantViewItem[]; revoked_at: string; last_used_at: string; created_at: string;
  responsible_principal: string | null;
  responsibility_kind: 'named' | 'legacy' | 'seat' | 'system';
}
interface ResponsibilityProposal { id: number; session: string; proposed_by: string }
/** people：在用的人，从名单里点；名单读不到时是空的，退回手写标识 */
type ResponsibilityParams = { sessionId: number; name: string; people: { value: string; label: string }[]; onSaved: () => Promise<void> };

type ResponsibilityDialogProps = {
  state: DialogState<ResponsibilityParams>;
  dialog: RegisteredDialog<ResponsibilityParams>;
};

export function McpResponsibilityDialog(props: ResponsibilityDialogProps) {
  // The host renders every registered dialog on startup, before this one is opened.
  if (!props.state.params) return null;
  return <McpResponsibilityForm {...props} />;
}

function McpResponsibilityForm({ state, dialog }: ResponsibilityDialogProps) {
  const { message } = App.useApp();
  const active = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [principal, setPrincipal] = useState('');
  useLayoutEffect(() => { setPrincipal(''); }, [state.params]);
  const submit = async () => {
    const value = principal.trim();
    if (!value || !state.open || !state.params || !adminActive() || dialog.getSnapshot() !== state) return;
    try {
      const r = await apiFetch('/api/mcp/sessions/' + state.params.sessionId + '/responsibility-proposals', {
        method: 'POST', body: JSON.stringify({ principal: value }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || '无法提出归属');
      if (!adminActive() || dialog.getSnapshot() !== state) return;
      dialog.close();
      message.success('提交了，等本人登录确认');
      void state.params.onSaved();
    } catch (error) {
      if (adminActive() && dialog.getSnapshot() === state) message.error((error as Error).message);
    }
  };
  const { name, people } = state.params!;
  return (
    <Modal title={`「${name}」谁负责`} open={state.open && active} onCancel={dialog.close} onOk={submit} okText="提交"
      okButtonProps={{ disabled: !principal.trim() }}>
      {people.length > 0
        ? <Select aria-label="站内个人主体" className="wm-w-full" showSearch optionFilterProp="label" placeholder="点一个人" value={principal || undefined} onChange={setPrincipal} options={people} data-testid="mcp-responsibility-person" />
        : <Input aria-label="站内个人主体" placeholder="例如 user:alex" value={principal} onChange={e => setPrincipal(e.target.value)} />}
      <Typography.Paragraph type="secondary" className="wm-caption wm-mt-2 wm-mb-0">提交以后，等本人登录、在这一页点「确认归属」才算数。</Typography.Paragraph>
    </Modal>
  );
}
interface AccessRequest {
  id: number; session_id: number; session_name: string | null; session_revoked: boolean; tools: string[]; tools_view?: GrantViewItem[]; reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired'; decided_by: string; decided_at: string; note: string; created_at: string;
}
type ReqStatus = AccessRequest['status'] | 'all';
const REQ_PARTS: { key: ReqStatus; label: string }[] = [{ key: 'pending', label: '待批' }, { key: 'approved', label: '已批准' }, { key: 'rejected', label: '已驳回' }, { key: 'all', label: '全部' }];
const REQ_STATUS: Record<AccessRequest['status'], { color: string; label: string }> = {
  pending: { color: 'warning', label: '待批' }, approved: { color: 'success', label: '已批准' }, rejected: { color: 'default', label: '已驳回' }, expired: { color: 'default', label: '已失效' },
};
const CATEGORY: Record<string, { color: string; label: string }> = {
  read: { color: 'processing', label: '只读' }, write: { color: 'warning', label: '写' }, admin: { color: 'error', label: '管理' },
};

const TOOLS = [
  'workbench_list', 'workbench_summary', 'workbench_check', 'use_url',
  'app_sync', 'app_activate', 'sop_publish',
  'sop_run_start', 'sop_run_step_save', 'sop_run_get', 'sop_run_list', 'sop_run_finish',
  'workbench_register', 'workbench_update', 'workbench_unregister',
  'app_data_list', 'app_files_list',
];

/** MCP 网关管理页（GH #20 P1）：会话/令牌/授权/审计——全部走既有五端点（无新后端）。
 *  #375：接入全局管理身份——持全局管理员口令或有管理员授予的站内账号即可载入；口令框只在两者都没有时出现，写入全局口令。 */
export default function McpGateways() {
  const { message, modal } = App.useApp();
  const [active, setActive] = useState(adminActive()); // 持口令或站内管理员
  const [tokenDraft, setTokenDraft] = useState('');
  const [tokenChecking, setTokenChecking] = useState(false);
  const loadToken = async () => {
    const t = tokenDraft.trim();
    if (!t) return;
    setTokenChecking(true);
    const why = await checkAdminToken(t);
    setTokenChecking(false);
    if (why) { message.error(why); return; } // 口令不对就不存，免得下面各面板报「需要管理员」
    setAdminToken(t);
  };
  const [sessions, setSessions] = useState<McpSession[]>([]);
  const [params, setParams] = useSearchParams();
  const only = Number(params.get('access_request')) || 0; // 从「等你拍板」的某条申请点过来的：只列这一条
  const failures = useCallFailures(active);
  const [loading, setLoading] = useState(false);
  const [turn, setTurn] = useState(0);
  const [principals, setPrincipals] = useState<unknown>(null); // 名单：把责任人写成名字，指定责任人时从里面点
  const [proposals, setProposals] = useState<ResponsibilityProposal[]>([]);
  const [confirming, setConfirming] = useState<number | null>(null);
  const { show: showResponsibility, close: closeResponsibility } = useDialog<ResponsibilityParams>('mcp-responsibility');
  const { show: showRevoke, close: closeRevoke } = useDialog<McpSessionRevokeParams>('mcp-session-revoke');
  const { show: showNew, close: closeNew } = useDialog<McpSessionNewParams>('mcp-session-new');
  useLayoutEffect(() => { if (!active) closeNew(); }, [active, closeNew]);
  useLayoutEffect(() => closeNew, [closeNew]);
  const [responsibilityError, setResponsibilityError] = useState('');
  const refreshProposals = useCallback(async () => {
    try {
      const r = await apiFetch('/api/mcp/responsibilities/mine', {}, 'return');
      if (r.status === 401) { setProposals([]); setResponsibilityError(''); return; }
      if (!r.ok) throw new Error('归属提议加载失败');
      setProposals((await r.json()).proposals);
      setResponsibilityError('');
    } catch (error) {
      setProposals([]);
      setResponsibilityError((error as Error).message);
    }
  }, []);
  useEffect(() => { void refreshProposals(); }, [refreshProposals]);
  const { show: showUpstreamRemove, close: closeUpstreamRemove } = useDialog<McpUpstreamRemoveParams>('mcp-upstream-remove');
  useLayoutEffect(() => { if (!active) closeUpstreamRemove(); }, [active, closeUpstreamRemove]);
  useLayoutEffect(() => closeUpstreamRemove, [closeUpstreamRemove]);
  const { show: showGrants, close: closeGrants } = useDialog<GrantEditorParams>('mcp-grants-editor');
  useEffect(() => { if (!active) closeGrants(); }, [active, closeGrants]);
  useEffect(() => () => closeGrants(), [closeGrants]);
  const [regTools, setRegTools] = useState<string[]>([]); // #grant-ux：活注册表（修硬编码 15 时代旧清单→未知名 400 根因）
  const [toolCat, setToolCat] = useState<Record<string, string>>({}); // 工具名 → read / write / admin
  const [exemptTools, setExemptTools] = useState<string[]>([]); // 免授权工具（任何会话都能调）
  const [delegatedTools, setDelegatedTools] = useState<string[]>([]);
  const [scopableTools, setScopableTools] = useState<string[]>([]); // #452 可按台授权（工具@台）的工具
  const [wbNames, setWbNames] = useState<{ id: number; name: string }[]>([]);
  // 权限申请（会话经 MCP access_request 提交；这里批准/驳回）
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [reqStatus, setReqStatus] = useState<ReqStatus>(only ? 'all' : 'pending');
  const reqStatusRef = useRef<ReqStatus>(reqStatus); // 刷新时沿用当前筛选，不让 reload 随筛选重建
  const [reqLoading, setReqLoading] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [deciding, setDeciding] = useState<{ req: AccessRequest; action: 'approve' | 'reject' } | null>(null);
  const [decideNote, setDecideNote] = useState('');
  // 上游聚合（#20 P2）配置面
  const [upstreams, setUpstreams] = useState<McpUpstreamRow[]>([]);
  const [upAdding, setUpAdding] = useState(false);
  const [upPrefix, setUpPrefix] = useState('');
  const [upUrl, setUpUrl] = useState('');
  const [upHeaders, setUpHeaders] = useState('{"X-Market-Client":"mcp/market-gateway"}');

  const loadRequests = useCallback((st: ReqStatus) => {
    if (!adminActive()) return;
    setReqLoading(true);
    apiFetch(`/api/mcp/access-requests${st === 'all' ? '' : `?status=${st}`}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((rows: AccessRequest[]) => { setRequests(rows); if (st === 'pending') setPendingCount(rows.length); })
      .catch((e) => message.error(`权限申请加载失败：${(e as Error).message}`))
      .finally(() => setReqLoading(false));
    if (st !== 'pending') {
      apiFetch('/api/mcp/access-requests?status=pending')
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: AccessRequest[]) => setPendingCount(rows.length))
        .catch(() => undefined);
    }
  }, [message]);

  const reload = useCallback(() => {
    if (!adminActive()) return;
    // #371：/api/mcp/tools 返回裸数组 [{name,description}]（也兼容 {tools:[…]} 信封）；失败要可见，不能静默成空列表
    apiFetch('/api/mcp/tools')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => {
        const list: unknown[] = Array.isArray(j) ? j : Array.isArray(j?.tools) ? j.tools : [];
        const items = list.map((x) => (typeof x === 'string' ? { name: x } : (x as { name?: string; category?: string; always_allowed?: boolean; scopable?: boolean; delegated_only?: boolean })));
        // 免授权工具（access_info / access_request）任何会话都能调，不进授权编辑器
        // 只凭本人代办委托用的工具授不了会话，不列成可勾的，只在说明里提一句
        setDelegatedTools(items.filter((x) => x.delegated_only).map((x) => String(x.name ?? '')));
        setRegTools(items.filter((x) => !x.always_allowed && !x.delegated_only).map((x) => String(x.name ?? '')).filter(Boolean));
        setExemptTools(items.filter((x) => x.always_allowed).map((x) => String(x.name ?? '')));
        setScopableTools(items.filter((x) => x.scopable).map((x) => String(x.name ?? '')));
        setToolCat(Object.fromEntries(items.filter((x) => x.name && x.category).map((x) => [String(x.name), String(x.category)])));
      })
      .catch(() => { setRegTools([]); message.error('工具清单加载失败：授权编辑器暂时无法选择工具'); });
    api.listWorkbenches().then((ws) => setWbNames(ws.map((w) => ({ id: w.id, name: w.name })))).catch(() => setWbNames([])); // 工具@台 选项用
    void getAccessPrincipals().then((r) => setPrincipals(r.status === 200 ? r.body : null));
    setLoading(true);
    apiFetch('/api/mcp/sessions')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setSessions)
      .catch((e) => message.error(`会话列表加载失败：${(e as Error).message}`))
      .finally(() => setLoading(false));
    apiFetch('/api/mcp/upstreams')
      .then((r) => (r.ok ? r.json() : []))
      .then(setUpstreams)
      .catch(() => setUpstreams([]));
    loadRequests(reqStatusRef.current);
  }, [message, loadRequests]);

  // 身份变化（顶栏输入或清除口令、站内管理员认定完成）后重新判定并载入
  useEffect(() => {
    const sync = () => { const a = adminActive(); setActive(a); if (a) reload(); };
    sync();
    return subscribeAdminToken(sync);
  }, [reload]);

  const createSession = async (name: string, system: boolean): Promise<boolean> => {
    try {
      const r = await apiFetch('/api/mcp/sessions', {
        method: 'POST',
        body: JSON.stringify(system || !adminLogin()
          ? { name, responsibility: 'system' }
          : { name, responsible_principal: adminLogin() }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((b as { error?: string }).error || `HTTP ${r.status}`);
      modal.success({
        title: `会话 ${b.name} 已创建`,
        content: (
          <div>
            <Typography.Paragraph type="warning" className="wm-strong">
              令牌仅此一次显示——请立即复制分发（库存只有 sha256，无法取回）：
            </Typography.Paragraph>
            <Typography.Paragraph copyable className="wm-mono wm-break wm-caption">
              {b.token}
            </Typography.Paragraph>
            <RestGuideLink />
            <Typography.Text type="secondary">它现在什么都不能用（默认拒绝）：在清单里点它那一行的「改授权」，把要用的工具给它。</Typography.Text>
          </div>
        ),
        width: 640,
      });
      reload();
      return true;
    } catch (e) {
      message.error(`创建失败：${(e as Error).message}`);
      return false;
    }
  };

  const confirmResponsibility = async (id: number) => {
    setConfirming(id);
    try {
      const r = await apiFetch('/api/mcp/responsibilities/' + id + '/confirm', { method: 'POST', body: '{}' });
      if (!r.ok) throw new Error((await r.json()).error || '无法确认归属');
      await refreshProposals();
      if (adminActive()) reload();
      message.success('会话归属已确认');
    } catch (error) {
      message.error((error as Error).message);
      await refreshProposals();
    } finally { setConfirming(null); }
  };
  useLayoutEffect(() => {
    if (!active) closeResponsibility();
  }, [active, closeResponsibility]);
  const { show: showResponsibilityConfirm, close: closeResponsibilityConfirm } = useDialog<ResponsibilityConfirmParams>('mcp-responsibility-confirm');
  useLayoutEffect(() => closeResponsibilityConfirm, [closeResponsibilityConfirm]);
  useLayoutEffect(() => { if (!active) closeRevoke(); }, [active, closeRevoke]);
  useLayoutEffect(() => closeRevoke, [closeRevoke]);

  const revoke = async (id: number) => {
    setLoading(true);
    try {
      const r = await apiFetch(`/api/mcp/sessions/${id}`, { method: 'DELETE' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      message.success('吊销了，令牌马上失效；以前的调用记录还在');
      reload();
    } catch (e) {
      message.error(`吊销失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  };



  const decide = async () => {
    if (!deciding) return;
    const { req, action } = deciding;
    setReqLoading(true);
    try {
      const r = await apiFetch(`/api/mcp/access-requests/${req.id}/${action}`, { method: 'POST', body: JSON.stringify({ note: decideNote }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((b as { error?: string }).error || `HTTP ${r.status}`);
      message.success(action === 'approve'
        ? `已批准：${req.session_name} 新增 ${((b as { added?: string[] }).added ?? []).length} 个工具，立即生效`
        : '已驳回（授权不变）');
      setDeciding(null);
      reload();
    } catch (e) {
      message.error(`${action === 'approve' ? '批准' : '驳回'}失败：${(e as Error).message}`);
    } finally {
      setReqLoading(false);
    }
  };

  const saveUpstreams = async (next: McpUpstreamRow[]) => {
    setLoading(true);
    try {
      const httpHeaders = JSON.parse(upHeaders || '{}') as Record<string, string>;
      const r = await apiFetch('/api/mcp/upstreams', {
        method: 'PUT',
        body: JSON.stringify({ upstreams: next.map((u) => upstreamPutEntry(u, httpHeaders)) }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error((j as { error?: string })?.error ?? `HTTP ${r.status}`);
      }
      message.success('存好了，半分钟内生效');
      reload();
    } catch (e) {
      message.error(`保存失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  };

  const addUpstream = () => {
    if (!/^[a-z][a-z0-9]{0,15}$/.test(upPrefix)) { message.error('前缀要小写字母开头，只用小写字母和数字，最多 16 个字'); return; }
    if (!/^https?:\/\//.test(upUrl)) { message.error('地址要以 http:// 或 https:// 开头'); return; }
    void saveUpstreams([...upstreams.filter((u) => u.prefix !== upPrefix), { prefix: upPrefix, kind: 'http', url: upUrl, enabled: true }]);
    setUpPrefix(''); setUpUrl(''); setUpAdding(false);
  };

  // 会话清单一次看一类：还有效的（缺省）、没有责任人的、很久没用的、已吊销的
  const parts = useMemo(() => sessionParts(sessions), [sessions]);
  const [part, setPart] = usePart(parts, 'active', 's');
  const shown = useMemo(() => sessions.filter((s) => inSessionPart(part as SessionPart, s)), [sessions, part]);
  const byId = useMemo(() => indexPrincipals(principals), [principals]);
  const people = useMemo(() => personOptions(principals), [principals]);

  const grantViewTag = (item: GrantViewItem) => {
    const label = formatGrantViewLabel(item);
    const tip = formatGrantViewTooltip(item);
    if (item.wid !== null && item.status === 'deleted') {
      return (
        <Tooltip key={item.token} title={tip}>
          <Tag color="error" className="wm-mono">{label}</Tag>
        </Tooltip>
      );
    }
    const c = CATEGORY[toolCat[item.tool] ?? ''];
    const tag = <Tag key={item.token} color={c?.color} className="wm-mono">{label}{c ? ` · ${c.label}` : ''}</Tag>;
    return tip ? <Tooltip key={item.token} title={tip}>{tag}</Tooltip> : tag;
  };

  // 列序按 PATTERNS.md §5：状态（最左）→ 名称 → 关键属性 → 时间 → 操作
  const sessCols: ProColumns<McpSession>[] = [
    {
      // 有要留意的写要留意的，没有才写「正常」
      title: '状态', dataIndex: 'revoked_at', width: 120, fixed: 'left',
      render: (_, s) => (s.revoked_at ? <Tag>已吊销</Tag> : sessionNeedsOwner(s) ? <Tag color="warning">没有责任人</Tag> : sessionIdleState(s) !== 'none' ? <Tag color="warning">很久没用</Tag> : <Tag color="success">正常</Tag>),
    },
    { title: '会话', dataIndex: 'name', render: (_, s) => <Typography.Text className="wm-mono" strong>{s.name}</Typography.Text> },
    {
      title: '责任人', dataIndex: 'responsible_principal', width: 140,
      render: (_, s) => (s.responsible_principal ? principalName(s.responsible_principal, byId) : ({ seat: '跟着席位走', system: '系统会话' } as Record<string, string>)[s.responsibility_kind] ?? '—'),
    },
    {
      title: '能用什么', dataIndex: 'grants', width: 200,
      render: (_, s) => {
        const items = resolveGrantViewItems(s.grants, s.grants_view, wbNames);
        const summary = summarizeSessionGrants(s.grants, items, wbNames);
        if (summary.total === 0) return <Typography.Text type="secondary">{summary.label}</Typography.Text>;
        const content = (
          <div className="wm-grants-popover">
            <Space size={[4, 4]} wrap>{items.map(grantViewTag)}</Space>
            {summary.deleted > 0 && (
              <Typography.Paragraph type="danger" className="wm-caption wm-mt-2 wm-mb-0">
                标红的几项，指的台已经删了或没登记；点「改授权」保存一次就去掉了。
              </Typography.Paragraph>
            )}
          </div>
        );
        return (
          <Popover trigger="click" title={`授权明细：${s.name}`} content={content}>
            <Button type="link" size="small" className="wm-cell-btn">{summary.label}{summary.deleted > 0 && <Tag color="error">有 {summary.deleted} 项失效</Tag>}</Button>
          </Popover>
        );
      },
    },
    {
      title: '最近使用', dataIndex: 'last_used_at', width: 160,
      render: (_, s) => (s.last_used_at ? (
        <Space size={4}>
          <RelTime value={s.last_used_at} />
          <Link className="wm-caption" to={callLogHref({ session: s.name })} data-testid="mcp-see-calls" data-name={s.name}>看调用</Link>
        </Space>
      ) : <Typography.Text type="secondary">从未用过</Typography.Text>),
    },
    {
      title: '操作', valueType: 'option', width: 220, fixed: 'right',
      render: (_, s) => s.revoked_at ? null : (
        <RowActions
          primary={[
            <Button key="grants" size="small" data-testid="mcp-grants-edit" data-name={s.name} disabled={!active} onClick={() => showGrants({ grantsOf: s, regTools, toolCat, exemptTools, delegatedTools, scopableTools, wbNames, upstreams, onChanged: reload })}>改授权</Button>,
            ...(s.responsibility_kind === 'legacy' ? [<Button key="owner" size="small" disabled={!active} data-testid="mcp-owner-open" data-name={s.name} onClick={() => {
              if (adminActive()) showResponsibility({ sessionId: s.id, name: s.name, people, onSaved: refreshProposals });
            }}>指定责任人</Button>] : []),
          ]}
          more={[{ key: 'revoke', label: '吊销', danger: true, disabled: !active, onClick: () => showRevoke({ session: s, revoke }) }]}
        />
      ),
    },
  ];
  const reqCols: ProColumns<AccessRequest>[] = [
    { title: '状态', dataIndex: 'status', width: 90, fixed: 'left', render: (_, q) => <Tag color={REQ_STATUS[q.status].color}>{REQ_STATUS[q.status].label}</Tag> },
    {
      title: '会话', dataIndex: 'session_name', width: 140,
      render: (_, q) => (
        <Space size={4}>
          <Typography.Text className="wm-mono" strong>{q.session_name ?? `#${q.session_id}`}</Typography.Text>
          {q.session_revoked ? <Tag color="error">已吊销</Tag> : null}
        </Space>
      ),
    },
    {
      title: '申请工具', dataIndex: 'tools', width: 320,
      render: (_, q) => <Space size={[4, 4]} wrap>{resolveGrantViewItems(q.tools, q.tools_view, wbNames).map(grantViewTag)}</Space>,
    },
    { title: '用途', dataIndex: 'reason', ellipsis: true, render: (_, q) => <Typography.Text title={q.reason}>{q.reason}</Typography.Text> },
    {
      title: '处理', dataIndex: 'decided_at', width: 150,
      render: (_, q) => q.status === 'pending' ? <Typography.Text type="secondary" className="wm-caption">—</Typography.Text> : (
        <Space direction="vertical" size={0}>
          <Typography.Text className="wm-caption">{q.decided_by} · <RelTime value={q.decided_at || null} /></Typography.Text>
          {q.note ? <Typography.Text type="secondary" className="wm-caption">{q.note}</Typography.Text> : null}
        </Space>
      ),
    },
    { title: '提交', dataIndex: 'created_at', width: 100, render: (_, q) => <RelTime value={q.created_at} /> },
    {
      title: '操作', valueType: 'option', width: 140, fixed: 'right',
      render: (_, q) => q.status !== 'pending' ? <Typography.Text type="secondary" className="wm-caption">已处理</Typography.Text> : (
        <Space>
          <Button size="small" disabled={!active || q.session_revoked} title={q.session_revoked ? '会话已吊销，只能驳回' : undefined}
            onClick={() => { setDeciding({ req: q, action: 'approve' }); setDecideNote(''); }}>批准</Button>
          <Button size="small" disabled={!active} onClick={() => { setDeciding({ req: q, action: 'reject' }); setDecideNote(''); }}>驳回</Button>
        </Space>
      ),
    },
  ];
  const about = (
    <Popover trigger="click" placement="bottomRight" title="会话和令牌怎么回事" content={(
      <div className="wm-grants-popover" data-testid="mcp-about-text">
        <Typography.Paragraph>{MCP_HEADER_PLAIN}</Typography.Paragraph>
        <ul className="wm-list-compact wm-caption wm-secondary">
          {MCP_TECH_NOTES.map((line) => <li key={line}>{line}</li>)}
          {active && <li>{adminLogin() ? `现在是按站内管理员（${principalName(adminLogin() ?? '', byId)}）看的` : '现在是按管理员口令看的'}</li>}
        </ul>
      </div>
    )}>
      <Button data-testid="mcp-about">说明</Button>
    </Popover>
  );
  return (
    <WmPage subTitle={MCP_HEADER_SUBTITLE} extra={(
      <Space>
        {about}
        {active && <Button onClick={() => { reload(); failures.again(); setTurn((n) => n + 1); }} loading={loading} data-testid="mcp-reload">刷新</Button>}
        {active && <Button type="primary" icon={<PlusOutlined />} data-testid="mcp-session-new"
          onClick={() => showNew({ taken: sessions.map((s) => s.name), self: adminLogin() ? principalName(adminLogin() ?? '', byId) : null, create: createSession })}>新建会话</Button>}
      </Space>
    )}>
      {responsibilityError && <Typography.Paragraph type="danger">{responsibilityError}</Typography.Paragraph>}
      {proposals.length > 0 && (
        <Space direction="vertical" className="wm-mb-4">
          <Typography.Title level={5}>待我确认的会话归属</Typography.Title>
          {proposals.map(p => (
            <Space key={p.id}>
              <Typography.Text>{p.session} · 由 {principalName(p.proposed_by, byId)} 提出</Typography.Text>
              <Button loading={confirming === p.id} data-testid="mcp-responsibility-confirm-open"
                onClick={() => showResponsibilityConfirm({ id: p.id, session: p.session, onConfirm: () => confirmResponsibility(p.id) })}>确认归属</Button>
            </Space>
          ))}
        </Space>
      )}
      {!active && (
        <Space.Compact className="wm-w-full wm-mb-3 wm-max-w-640">
          <Input.Password
            prefix={<KeyOutlined />}
            placeholder="管理员口令（有管理员授予的站内账号登录后免输）"
            value={tokenDraft}
            onChange={(e) => setTokenDraft(e.target.value)}
            onPressEnter={() => { void loadToken(); }}
            className="wm-text-body"
          />
          <Button type="primary" onClick={() => { void loadToken(); }} disabled={!tokenDraft.trim()} loading={tokenChecking}>载入</Button>
        </Space.Compact>
      )}

      <Tabs activeKey={gatewayTab(params)} onChange={(k) => setParams(k === 'sessions' ? {} : { tab: k }, { replace: true })}
        items={[
          {
            key: 'sessions', label: '会话',
            children: (
              <>
                {parts.length > 1 && <Parts parts={parts} value={part} onChange={setPart} label="看哪些会话" testId="mcp-session-parts" />}
                <ProTable<McpSession> rowKey="id" size="middle" columns={sessCols} dataSource={shown} loading={loading} search={false} options={false} toolBarRender={false} scroll={{ x: 'max-content' }}
                  cardBordered cardProps={{ bodyStyle: { padding: '4px 12px' } }}
                  pagination={paging(shown.length)}
                  locale={{ emptyText: <Empty description={active ? '还没有会话，点右上角「新建会话」建第一个' : '需要管理员：输入口令，或用有管理员授予的站内账号登录'} /> }} />
              </>
            ),
          },
          {
            key: 'calls', label: failures.data?.total ? `调用记录（${spanText(failures.data.hours)} ${failures.data.total.toLocaleString()} 次没办成）` : '调用记录',
            destroyOnHidden: true, // 换到别的页签就收掉：条件写在网址里，留着会照没有条件的样子再取一遍
            children: (
              <>
                {/* 带着条件来的是冲着某个会话、某个工具，只给他要的那一段 */}
                {callAsked(callQuery(params)) ? null : <McpCallFailures failures={failures} />}
                <McpCallLog active={active} sessions={sessions} tools={[...regTools, ...exemptTools, ...delegatedTools]} turn={turn} />
              </>
            ),
          },
          {
            key: 'requests', label: pendingCount ? `权限申请（${pendingCount} 待批）` : '权限申请',
            children: (
              <>
                <AlsoInAttention what="待批的权限申请" />
                {only ? <Alert type="info" showIcon className="wm-mb-3" data-testid="mcp-only-request" message="只列出你点过来的这一条"
                  action={<Button size="small" onClick={() => { setParams({ tab: 'requests' }, { replace: true }); setReqStatus('pending'); reqStatusRef.current = 'pending'; loadRequests('pending'); }}>看全部待批的</Button>} /> : null}
                {only ? null : <Parts parts={REQ_PARTS} value={reqStatus} onChange={(k) => { const v = k as ReqStatus; setReqStatus(v); reqStatusRef.current = v; loadRequests(v); }} label="看哪些申请" testId="mcp-req-parts" />}
                <ProTable<AccessRequest> rowKey="id" size="middle" columns={reqCols} dataSource={only ? requests.filter((r) => r.id === only) : requests} loading={reqLoading} search={false} options={false} toolBarRender={false} scroll={{ x: 'max-content' }}
                  pagination={paging(only ? 1 : requests.length)}
                  locale={{ emptyText: <Empty data-testid="mcp-requests-empty" description={only ? '最近 200 条里没有这一条' : reqStatus === 'pending'
                    ? <>这里没有待批的会话工具申请。台的工具授权在<Link to="/attention">「等你拍板」</Link>里批，要用有管理层授予的账号。</>
                    : '没有记录'} /> }} />
              </>
            ),
          },
          {
            // #904：台上的申请（会话申请在某个台上用工具）原来只在「等你拍板」里，这里也列出来、链到各台的授权页
            key: 'bench-requests', label: '台上的申请',
            children: <BenchMcpRequests />,
          },
          {
            key: 'upstreams', label: `上游聚合（${upstreams.length}）`,
            children: (
              <>
                <Typography.Paragraph type="secondary" className="wm-caption">
                  把别处的 MCP 服务接进来，会话就能一起用：前缀填 taste，那边的 rules 在这里叫 <Typography.Text code>taste__rules</Typography.Text>。那边连不上的时候，本地的工具照常用。
                </Typography.Paragraph>
                {upAdding ? (
                  <Card size="small" className="wm-mb-3 wm-max-w-720" data-testid="mcp-upstream-form">
                    <Space direction="vertical" className="wm-w-full">
                      <Space.Compact className="wm-w-full">
                        <Input aria-label="前缀" placeholder="前缀，比如 taste" value={upPrefix} onChange={(e) => setUpPrefix(e.target.value)} className="wm-mono wm-text-body wm-w-180" />
                        <Input aria-label="地址" placeholder="地址，比如 http://127.0.0.1:9810/mcp" value={upUrl} onChange={(e) => setUpUrl(e.target.value)} className="wm-text-body" />
                      </Space.Compact>
                      <Input.TextArea aria-label="请求头" rows={2} value={upHeaders} onChange={(e) => setUpHeaders(e.target.value)} className="wm-mono wm-caption"
                        placeholder='请求头，写成 JSON，比如 {"X-Market-Client":"mcp/market-gateway"}' />
                      <Space>
                        <Button type="primary" onClick={addUpstream} disabled={!active || !upPrefix || !upUrl}>保存</Button>
                        <Button onClick={() => setUpAdding(false)}>取消</Button>
                      </Space>
                    </Space>
                  </Card>
                ) : <Button className="wm-mb-3" icon={<PlusOutlined />} disabled={!active} onClick={() => setUpAdding(true)} data-testid="mcp-upstream-add">加一个上游</Button>}
                <Table rowKey="prefix" size="small" dataSource={upstreams} loading={loading} pagination={paging(upstreams.length)}
                  columns={[
                    { title: '前缀', dataIndex: 'prefix', render: (v: string) => <Typography.Text className="wm-mono" strong>{v}</Typography.Text> },
                    {
                      title: '地址', dataIndex: 'url',
                      render: (v: string, u: McpUpstreamRow) => u.kind === 'ygl-trees' ? (
                        <Space size={4} wrap>
                          <Typography.Text className="wm-mono wm-caption">ygl-trees · {u.ygl_home ?? ''}</Typography.Text>
                          {Array.isArray(u.allowed_tools) && u.allowed_tools.length > 0 && (
                            <Tag>{u.allowed_tools.join(' / ')}</Tag>
                          )}
                        </Space>
                      ) : <Typography.Text className="wm-mono wm-caption">{v}</Typography.Text>,
                    },
                    { title: '状态', dataIndex: 'enabled', width: 80, render: (v: boolean) => (v ? <Tag color="success">启用</Tag> : <Tag>停用</Tag>) },
                    {
                      title: '可达', dataIndex: 'reachable', width: 200,
                      render: (_: unknown, u: McpUpstreamRow) => {
                        const state = upstreamReachabilityState(u);
                        if (state === 'disabled') return <Tag>已停用</Tag>;
                        if (state === 'unreachable') {
                          return <span title={u.last_error}><Tag color="error">不可达</Tag><Typography.Text type="secondary" className="wm-caption">{u.last_ok_at ? `上次可达 ${u.last_ok_at.slice(0, 16).replace('T', ' ')}` : '从未连通'}</Typography.Text></span>;
                        }
                        if (state === 'reachable') return <Tag color="success">可达 · {u.tools ?? 0} 个工具</Tag>;
                        return <Tag>未探测</Tag>;
                      },
                    },
                    {
                      title: '操作', width: 150,
                      render: (_: unknown, u: McpUpstreamRow) => (
                        <Space size={4}>
                          <Button size="small" onClick={() => void saveUpstreams(upstreams.map((x) => x.prefix === u.prefix ? { ...x, enabled: !x.enabled } : x))}>
                            {u.enabled ? '停用' : '启用'}
                          </Button>
                          <Button size="small" danger onClick={() => showUpstreamRemove({
                            prefix: u.prefix,
                            onConfirm: () => saveUpstreams(upstreams.filter((x) => x.prefix !== u.prefix)),
                          })}>移除</Button>
                        </Space>
                      ),
                    },
                  ]}
                  locale={{ emptyText: <Empty description="还没有接上游，点上面的「加一个上游」" /> }} />
              </>
            ),
          },
        ]}
      />



      <Modal
        title={deciding ? `${deciding.action === 'approve' ? '批准' : '驳回'}申请 #${deciding.req.id}：${deciding.req.session_name ?? ''}` : ''}
        open={!!deciding}
        onOk={decide}
        onCancel={() => setDeciding(null)}
        okText={deciding?.action === 'approve' ? '批准并授权' : '驳回'}
        okButtonProps={{ danger: deciding?.action === 'reject', loading: reqLoading }}
        width={560}
      >
        {deciding ? (
          <>
            <Typography.Paragraph className="wm-caption">
              {deciding.action === 'approve' ? '这几个工具加给它，马上生效，原来能用的不动：' : '驳回以后它能用的不变。它要的是：'}
            </Typography.Paragraph>
            <Space size={[4, 4]} wrap className="wm-mb-3">
              {resolveGrantViewItems(deciding.req.tools, deciding.req.tools_view, wbNames).map(grantViewTag)}
            </Space>
            <Typography.Paragraph type="secondary" className="wm-caption">用途：{deciding.req.reason}</Typography.Paragraph>
            {deciding.action === 'approve'
              ? <Input.TextArea rows={2} maxLength={500} value={decideNote} onChange={(e) => setDecideNote(e.target.value)} placeholder="可以留一句（可不填，会话看得到）" className="wm-text-body" />
              : <ReasonPick key={deciding.req.id} options={REASONS.deny} label="驳回的理由（可不选，会话看得到）" disabled={reqLoading} onChange={setDecideNote} testId="mcp-decide-note" />}
          </>
        ) : null}
      </Modal>
    </WmPage>
  );
}


type GrantEditorParams = {
  grantsOf: McpSession;
  regTools: string[];
  toolCat: Record<string, string>;
  exemptTools: string[];
  delegatedTools: string[];
  scopableTools: string[];
  wbNames: { id: number; name: string }[];
  upstreams: McpUpstreamRow[];
  onChanged: () => void;
};

export function McpGrantsEditorDialog({ state, dialog }: {
  state: DialogState<GrantEditorParams>;
  dialog: RegisteredDialog<GrantEditorParams>;
}) {
  if (!state.open || !state.params) return null;
  return <GrantEditorForm key={state.params.grantsOf.id} {...state.params} onClose={dialog.close} />;
}

function GrantEditorForm({ grantsOf, regTools, toolCat, exemptTools, delegatedTools, scopableTools, wbNames, upstreams, onChanged, onClose }: GrantEditorParams & { onClose: () => void }) {
  const { message } = App.useApp();
  const [grantSel, setGrantSel] = useState(grantsOf.grants);
  const [saving, setSaving] = useState(false);
  const saveGrants = async () => {
    if (!adminActive() || saving) return;
    setSaving(true);
    try {
      const r = await apiFetch(`/api/mcp/sessions/${grantsOf.id}/grants`, {
        method: 'PUT',
        body: JSON.stringify({ grants: grantSel }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      const saved: string[] = Array.isArray(j.grants) ? j.grants : grantSel;
      message.success(`存好了，它现在能用 ${saved.length} 个工具`);
      // #379：已下线的旧授权被剔除、所属上游暂不可达的旧授权被保留——都要让管理员看见
      if (Array.isArray(j.dropped) && j.dropped.length) message.warning(`已剔除 ${j.dropped.length} 个已下线的工具：${j.dropped.join('、')}`, 8);
      if (Array.isArray(j.kept_unavailable) && j.kept_unavailable.length) message.info(`保留 ${j.kept_unavailable.length} 个暂不可达上游的授权，上游恢复后生效：${j.kept_unavailable.join('、')}`, 8);
      onClose();
      onChanged();
    } catch (e) {
      message.error(`保存失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      data-testid="mcp-grants-editor"
      title={`授权编辑：${grantsOf?.name ?? ''}`}
      open
      onOk={saveGrants}
      onCancel={onClose}
      confirmLoading={saving}
      okText="保存"
      width={520}
    >
      <Typography.Paragraph type="secondary" className="wm-caption">
        勾上它能用的，保存以后马上照这一份算；一个都不勾就是默认拒绝。工具面共 {regTools.length + exemptTools.length + delegatedTools.length} 个{exemptTools.length ? `，其中 ${exemptTools.join(' / ')} 不用勾，谁都能用` : ''}{delegatedTools.length ? `；${delegatedTools.join(' / ')} 只凭本人签的代办委托用，这里给不了` : ''}。
      </Typography.Paragraph>
      {scopableTools.length > 0 && (
        <Typography.Paragraph type="secondary" className="wm-caption">
          {scopableTools.join(' / ')} 可以只给到某张台：点「工具 @ 台名」那一项；点不带 @ 的，所有台都能用。
        </Typography.Paragraph>
      )}
      {upstreams.some((u) => u.reachable === false) && (
        <Typography.Paragraph type="warning" className="wm-caption">
          上游 {upstreams.filter((u) => u.reachable === false).map((u) => u.prefix).join('、')} 暂不可达，其工具不在下拉里；会话已持有的这些授权保存时会保留，上游恢复后生效。
        </Typography.Paragraph>
      )}
      <Select
        mode="multiple"
        className="wm-w-full"
        placeholder="选择授权工具"
        data-testid="mcp-grants-editor-tools"
        value={grantSel}
        onChange={setGrantSel}
        optionFilterProp="label"
        options={(() => {
          const scoped = scopableTools.flatMap((t) => wbNames.map((w) => ({ value: `${t}@${w.id}`, label: `${t} @ ${w.name}（台 ${w.id}）` })));
          const known = new Set([...regTools, ...scoped.map((o) => o.value)]);
          return [
            ...regTools.map((t) => ({ value: t, label: CATEGORY[toolCat[t] ?? ''] ? `${t} · ${CATEGORY[toolCat[t]].label}` : t })),
            ...scoped,
            ...grantSel.filter((g) => !known.has(g)).map((g) => ({ value: g, label: formatUnavailableGrantLabel(g, grantsOf?.grants_view) })),
          ];
        })()}
      />
    </Modal>
  );
}
