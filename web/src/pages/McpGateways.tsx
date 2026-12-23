import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { McpUpstreamRemoveParams } from '../components/McpUpstreamRemoveDialog';
import { useDialog } from '../cordis-shell/ShellContext.tsx';
import type { McpSessionRevokeParams } from '../components/McpSessionRevokeDialog.tsx';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan.ts';
import BenchMcpRequests from './BenchMcpRequests';
import type { ResponsibilityConfirmParams } from './mcp/McpResponsibilityConfirmDialog';
import McpCallFailures, { spanText, useCallFailures } from './mcp/McpCallFailures';
import { Link } from 'react-router-dom';
import { Alert, App, Button, Collapse, Empty, Input, Modal, Popconfirm, Popover, Select, Space, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { KeyOutlined, PlusOutlined } from '@ant-design/icons';
import { ProTable } from '@ant-design/pro-components';
import type { ProColumns } from '@ant-design/pro-components';
import WmPage from '../components/WmPage';
import AlsoInAttention from '../components/AlsoInAttention';
import RelTime from '../components/RelTime';
import { adminActive, adminLogin, apiFetch, checkAdminToken, setAdminToken, subscribeAdminToken } from '../admin-token';
import { api, getMarketSkillFile } from '../api';
import { skillHref } from '../market-view';
import {
  callErrorText,
  formatGrantViewLabel,
  formatGrantViewTooltip,
  formatUnavailableGrantLabel,
  type GrantViewItem,
  IDLE_SESSION_DAYS,
  MCP_HEADER_PLAIN,
  MCP_HEADER_SUBTITLE,
  MCP_TECH_NOTES,
  type McpUpstreamViewRow,
  resolveGrantViewItems,
  sessionAttentionMessage,
  sessionIdleState,
  sessionNeedsAttention,
  sessionNeedsOwner,
  summarizeMcpSessions,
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
type ResponsibilityParams = { sessionId: number; onSaved: () => Promise<void> };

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
      message.success('归属提议已提交，等待本人确认');
      void state.params.onSaved();
    } catch (error) {
      if (adminActive() && dialog.getSnapshot() === state) message.error((error as Error).message);
    }
  };
  return (
    <Modal title="提议会话责任人" open={state.open && active} onCancel={dialog.close} onOk={submit}
      okButtonProps={{ disabled: !principal.trim() }}>
      <Input aria-label="站内个人主体" placeholder="例如 user:alex" value={principal} onChange={e => setPrincipal(e.target.value)} />
    </Modal>
  );
}
interface AccessRequest {
  id: number; session_id: number; session_name: string | null; session_revoked: boolean; tools: string[]; tools_view?: GrantViewItem[]; reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired'; decided_by: string; decided_at: string; note: string; created_at: string;
}
type ReqStatus = AccessRequest['status'] | 'all';
const REQ_STATUS: Record<AccessRequest['status'], { color: string; label: string }> = {
  pending: { color: 'warning', label: '待批' }, approved: { color: 'success', label: '已批准' }, rejected: { color: 'default', label: '已驳回' }, expired: { color: 'default', label: '已失效' },
};
const CATEGORY: Record<string, { color: string; label: string }> = {
  read: { color: 'processing', label: '只读' }, write: { color: 'warning', label: '写' }, admin: { color: 'error', label: '管理' },
};
interface McpCall { id: number; at: string; session_name: string; method: string; tool: string; ok: number; error: string; duration_ms: number; args_sha256: string; channel?: string; }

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
  const [calls, setCalls] = useState<McpCall[]>([]);
  const failures = useCallFailures(active);
  const [loading, setLoading] = useState(false);
  const [callsLoading, setCallsLoading] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSystem, setNewSystem] = useState(false);
  const [proposals, setProposals] = useState<ResponsibilityProposal[]>([]);
  const [confirming, setConfirming] = useState<number | null>(null);
  const { show: showResponsibility, close: closeResponsibility } = useDialog<ResponsibilityParams>('mcp-responsibility');
  const { show: showRevoke, close: closeRevoke } = useDialog<McpSessionRevokeParams>('mcp-session-revoke');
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
  const [reqStatus, setReqStatus] = useState<ReqStatus>('pending');
  const reqStatusRef = useRef<ReqStatus>('pending'); // 刷新时沿用当前筛选，不让 reload 随筛选重建
  const [reqLoading, setReqLoading] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [deciding, setDeciding] = useState<{ req: AccessRequest; action: 'approve' | 'reject' } | null>(null);
  const [decideNote, setDecideNote] = useState('');
  // 上游聚合（#20 P2）配置面
  const [upstreams, setUpstreams] = useState<McpUpstreamRow[]>([]);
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
    setCallsLoading(true);
    apiFetch('/api/mcp/calls?limit=100')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setCalls)
      .catch(() => undefined)
      .finally(() => setCallsLoading(false));
  }, [message, loadRequests]);

  // 身份变化（顶栏输入或清除口令、站内管理员认定完成）后重新判定并载入
  useEffect(() => {
    const sync = () => { const a = adminActive(); setActive(a); if (a) reload(); };
    sync();
    return subscribeAdminToken(sync);
  }, [reload]);

  const createSession = async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/api/mcp/sessions', {
        method: 'POST',
        body: JSON.stringify(newSystem || !adminLogin()
          ? { name: newName, responsibility: 'system' }
          : { name: newName, responsible_principal: adminLogin() }),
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
            <Typography.Text type="secondary">新会话授权为空（默认拒绝）——请到 grants 编辑器分配工具。</Typography.Text>
          </div>
        ),
        width: 640,
      });
      setNewName('');
      reload();
    } catch (e) {
      message.error(`创建失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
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
      message.success('已软吊销（令牌即时失效，留审计行）');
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
      message.success('上游已保存（工具面 30s 内刷新）');
      reload();
    } catch (e) {
      message.error(`保存失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  };

  const addUpstream = () => {
    if (!/^[a-z][a-z0-9]{0,15}$/.test(upPrefix)) { message.error('prefix 规范：小写字母开头，小写字母/数字，≤16 字符'); return; }
    if (!/^https?:\/\//.test(upUrl)) { message.error('url 必须 http(s)://'); return; }
    void saveUpstreams([...upstreams.filter((u) => u.prefix !== upPrefix), { prefix: upPrefix, kind: 'http', url: upUrl, enabled: true }]);
    setUpPrefix(''); setUpUrl('');
  };

  const sessionSummary = useMemo(() => summarizeMcpSessions(sessions), [sessions]);
  const sessionAlertText = sessionAttentionMessage(sessionSummary, IDLE_SESSION_DAYS);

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
    { title: '状态', dataIndex: 'revoked_at', width: 90, fixed: 'left', render: (_, s) => (s.revoked_at ? <Tag color="error">已吊销</Tag> : <Tag color="success">有效</Tag>) },
    { title: '会话', dataIndex: 'name', render: (_, s) => <Typography.Text className="wm-mono" strong>{s.name}</Typography.Text> },
    {
      title: '责任人', dataIndex: 'responsible_principal',
      render: (_, s) => {
        if (s.responsible_principal) return s.responsible_principal;
        if (sessionNeedsOwner(s)) return <Tag color="warning">无责任人（待绑定）</Tag>;
        return ({ legacy: '待绑定', seat: '按当前席位分配', system: '系统会话', named: '—' }[s.responsibility_kind]);
      },
    },
    {
      title: '授权工具', dataIndex: 'grants', width: 230,
      render: (_, s) => {
        const items = resolveGrantViewItems(s.grants, s.grants_view, wbNames);
        const summary = summarizeSessionGrants(s.grants, items, wbNames);
        if (summary.total === 0) return <Tag color="error">{summary.label}</Tag>;
        const content = (
          <div className="wm-grants-popover">
            <Space size={[4, 4]} wrap>{items.map(grantViewTag)}</Space>
            {summary.deleted > 0 && (
              <Typography.Paragraph type="danger" className="wm-caption wm-mt-2 wm-mb-0">
                标红项指向的台已删除或未登记，打开 grants 并保存时会自动剔除。
              </Typography.Paragraph>
            )}
          </div>
        );
        return (
          <Popover trigger="click" title={`授权明细：${s.name}`} content={content}>
            <Space size={4} wrap className="wm-clickable">
              <Tag color={summary.deleted > 0 ? 'warning' : 'success'} className="wm-clickable">{summary.label}</Tag>
              {summary.deleted > 0 && <Tag color="error" className="wm-clickable">含失效台 {summary.deleted}</Tag>}
            </Space>
          </Popover>
        );
      },
    },
    {
      title: '最近使用', dataIndex: 'last_used_at', width: 170,
      render: (_, s) => {
        const idle = sessionIdleState(s);
        if (idle === 'never') return <Tag color="warning">从未用过</Tag>;
        if (idle === 'stale') {
          return (
            <Space size={4} wrap>
              <RelTime value={s.last_used_at || null} />
              <Tag color="warning">长期未用</Tag>
            </Space>
          );
        }
        return <RelTime value={s.last_used_at || null} />;
      },
    },
    {
      title: '操作', valueType: 'option', width: 160, fixed: 'right',
      render: (_, s) => s.revoked_at ? <Typography.Text type="secondary" className="wm-caption">留审计</Typography.Text> : (
        <Space>
          <Button size="small" data-testid="mcp-grants-edit" data-name={s.name} disabled={!active} onClick={() => showGrants({ grantsOf: s, regTools, toolCat, exemptTools, delegatedTools, scopableTools, wbNames, upstreams, onChanged: reload })}>grants</Button>
          {s.responsibility_kind === 'legacy' && <Button size="small" disabled={!active} onClick={() => {
            if (adminActive()) showResponsibility({ sessionId: s.id, onSaved: refreshProposals });
          }}>提议归属</Button>}
          <Button size="small" danger data-testid="mcp-session-revoke-open" onClick={() => showRevoke({ session: s, revoke })}>吊销</Button>
        </Space>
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
          <Button size="small" type="primary" disabled={!active || q.session_revoked} title={q.session_revoked ? '会话已吊销，只能驳回' : undefined}
            onClick={() => { setDeciding({ req: q, action: 'approve' }); setDecideNote(''); }}>批准</Button>
          <Button size="small" disabled={!active} onClick={() => { setDeciding({ req: q, action: 'reject' }); setDecideNote(''); }}>驳回</Button>
        </Space>
      ),
    },
  ];
  const callCols: ProColumns<McpCall>[] = [
    { title: '结果', dataIndex: 'ok', width: 70, fixed: 'left', render: (_, c) => (c.ok ? <Tag color="success">成功</Tag> : <Tag color="error">失败</Tag>) },
    { title: '工具', dataIndex: 'tool', width: 160, render: (_, c) => <Typography.Text className="wm-mono wm-caption">{c.tool || '—'}</Typography.Text> },
    { title: '会话', dataIndex: 'session_name', width: 120, render: (_, c) => <Typography.Text className="wm-mono wm-caption">{c.session_name}</Typography.Text> },
    { title: '渠道', dataIndex: 'channel', width: 70, render: (_, c) => <Tag>{c.channel === 'rest' ? 'REST' : c.channel === 'mcp-invoke' ? 'MCP 调用' : 'MCP'}</Tag> },
    { title: '方法', dataIndex: 'method', width: 100, render: (_, c) => <Typography.Text className="wm-mono wm-caption">{c.method}</Typography.Text> },
    { title: '耗时', dataIndex: 'duration_ms', width: 80, align: 'right', render: (_, c) => <Typography.Text className="wm-num">{c.duration_ms}ms</Typography.Text> },
    { title: '错误', dataIndex: 'error', ellipsis: true, render: (_, c) => <Typography.Text type="secondary" className="wm-caption">{callErrorText(c.error) || '—'}</Typography.Text> },
    { title: '时间', dataIndex: 'at', width: 120, render: (_, c) => <RelTime value={c.at} /> },
  ];

  return (
    <WmPage subTitle={MCP_HEADER_SUBTITLE}>
      {responsibilityError && <Typography.Paragraph type="danger">{responsibilityError}</Typography.Paragraph>}
      {proposals.length > 0 && (
        <Space direction="vertical" className="wm-mb-4">
          <Typography.Title level={5}>待我确认的会话归属</Typography.Title>
          {proposals.map(p => (
            <Space key={p.id}>
              <Typography.Text>{p.session} · 由 {p.proposed_by} 提议</Typography.Text>
              <Button loading={confirming === p.id} data-testid="mcp-responsibility-confirm-open"
                onClick={() => showResponsibilityConfirm({ id: p.id, session: p.session, onConfirm: () => confirmResponsibility(p.id) })}>确认归属</Button>
            </Space>
          ))}
        </Space>
      )}
      <AlsoInAttention what="待批的权限申请" />
      <Typography.Paragraph type="secondary" className="wm-caption wm-mb-2" data-testid="mcp-header-plain">
        {MCP_HEADER_PLAIN}
      </Typography.Paragraph>
      <Collapse
        ghost
        size="small"
        className="wm-mb-3"
        data-testid="mcp-tech-notes"
        items={[{
          key: 'tech',
          label: <Typography.Text type="secondary" className="wm-caption">技术说明（运维与接入细节）</Typography.Text>,
          children: (
            <ul className="wm-list-compact wm-caption wm-secondary">
              {MCP_TECH_NOTES.map((line) => <li key={line}>{line}</li>)}
            </ul>
          ),
        }]}
      />
      {active && sessionAlertText && (
        <Alert
          type="warning"
          showIcon
          className="wm-mb-3"
          data-testid="mcp-sessions-attention"
          message={
            <Space size={6} wrap>
              <span>有效会话需关注</span>
              {sessionSummary.noOwnerCount > 0 && <Tag color="warning">无责任人 {sessionSummary.noOwnerCount} 个</Tag>}
              {sessionSummary.idleCount > 0 && <Tag color="warning">长期未用 / 从未用过 {sessionSummary.idleCount} 个</Tag>}
            </Space>
          }
          description={sessionAlertText}
        />
      )}
      {active ? (
        <Space className="wm-mb-3">
          <Typography.Text type="secondary" className="wm-caption">
            {adminLogin() ? `已按站内管理员（${(adminLogin() ?? '').replace(/^user:/, '')}）载入` : '已按管理员口令载入'}
          </Typography.Text>
          <Button onClick={() => { reload(); failures.again(); }} loading={loading} data-testid="mcp-reload">刷新</Button>
        </Space>
      ) : (
        <Space.Compact className="wm-w-full wm-mb-3 wm-max-w-640">
          <Input.Password
            prefix={<KeyOutlined />}
            placeholder="管理员口令（有管理员授予的站内账号登录后免输）"
            value={tokenDraft}
            onChange={(e) => setTokenDraft(e.target.value)}
            onPressEnter={() => { void loadToken(); }}
            className="wm-text-body"
          />
          <Button onClick={() => { void loadToken(); }} disabled={!tokenDraft.trim()} loading={tokenChecking}>载入</Button>
        </Space.Compact>
      )}
      <Space.Compact className="wm-w-full wm-mb-4 wm-max-w-640">
        <Input
          prefix={<PlusOutlined />}
          placeholder="新会话名（小写字母/数字/连字符，如 agent-alpha）"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          className="wm-mono wm-text-body"
        />
        {adminLogin() && <Select value={newSystem ? 'system' : 'self'} onChange={value => setNewSystem(value === 'system')}
          options={[{ value: 'self', label: '本人负责' }, { value: 'system', label: '系统会话' }]} aria-label="新会话归属" />}
        <Button type="primary" onClick={createSession} loading={loading} disabled={!active || !newName}>{newSystem || !adminLogin() ? '创建系统会话' : '创建会话'}</Button>
      </Space.Compact>

      <Tabs
        items={[
          {
            key: 'sessions', label: '会话',
            children: (
              <>
                <ProTable<McpSession> rowKey="id" size="middle" columns={sessCols} dataSource={sessions} loading={loading} search={false} options={false} toolBarRender={false} scroll={{ x: 'max-content' }}
                  rowClassName={(s) => (sessionNeedsAttention(s) ? 'wm-row-attention' : '')}
                  pagination={{ pageSize: 20, hideOnSinglePage: true }}
                  locale={{ emptyText: <Empty description={active ? "无会话——创建首个会话" : "需要管理员：输入口令，或用有管理员授予的站内账号登录"} /> }} />
              </>
            ),
          },
          {
            key: 'calls', label: failures.data?.total ? `调用记录（${spanText(failures.data.hours)} ${failures.data.total.toLocaleString()} 次没办成）` : '调用记录',
            children: (
              <>
                <McpCallFailures failures={failures} />
                <Typography.Title level={5} className="wm-mt-6">最近 100 条</Typography.Title>
                <ProTable<McpCall> rowKey="id" size="middle" columns={callCols} dataSource={calls} loading={callsLoading} search={false} options={false} toolBarRender={false} scroll={{ x: 'max-content' }} pagination={{ pageSize: 20, hideOnSinglePage: true }} />
              </>
            ),
          },
          {
            key: 'requests', label: pendingCount ? `权限申请（${pendingCount} 待批）` : '权限申请',
            children: (
              <>
                <Typography.Paragraph type="secondary" className="wm-caption">
                  会话经 MCP <Typography.Text code>access_request</Typography.Text> 提交；批准把申请的工具并入该会话现有授权（不收走已有工具），立即生效并记审计。已吊销会话只能驳回。到期没人处理的自动失效，会话还要用可以重新申请。
                </Typography.Paragraph>
                <Typography.Paragraph type="secondary" className="wm-caption" data-testid="mcp-bench-hint">
                  这里只有会话自己的工具申请。会话申请在某个台上用工具（台的工具授权）看旁边的「台上的申请」页签，或者在<Link to="/attention">「等你拍板」</Link>里批；
                  台里是业务数据，要用有管理层授予的账号登录才看得到、批得了，只有系统管理员授予或管理口令的看不到。
                </Typography.Paragraph>
                <Space className="wm-mb-3">
                  <Select<ReqStatus> value={reqStatus} onChange={(v) => { setReqStatus(v); reqStatusRef.current = v; loadRequests(v); }} className="wm-w-140"
                    options={[{ value: 'pending', label: '待批' }, { value: 'approved', label: '已批准' }, { value: 'rejected', label: '已驳回' }, { value: 'all', label: '全部' }]} />
                </Space>
                <ProTable<AccessRequest> rowKey="id" size="middle" columns={reqCols} dataSource={requests} loading={reqLoading} search={false} options={false} toolBarRender={false} scroll={{ x: 'max-content' }}
                  pagination={{ pageSize: 20, hideOnSinglePage: true }}
                  locale={{ emptyText: <Empty data-testid="mcp-requests-empty" description={reqStatus === 'pending'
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
                  外部 MCP 服务的工具以 <Typography.Text code>&lt;prefix&gt;__&lt;tool&gt;</Typography.Text> 并入 /mcp（如 taste-mcp → <Typography.Text code>taste__rules</Typography.Text>）。
                  上游不可达时自动降级、不影响本地工具。配置整体替换。
                </Typography.Paragraph>
                <Space.Compact className="wm-w-full wm-mb-3 wm-max-w-720">
                  <Input placeholder="prefix（如 taste）" value={upPrefix} onChange={(e) => setUpPrefix(e.target.value)} className="wm-mono wm-text-body wm-w-180" />
                  <Input placeholder="MCP 端点 URL（如 http://127.0.0.1:9810/mcp）" value={upUrl} onChange={(e) => setUpUrl(e.target.value)} className="wm-text-body" />
                  <Button type="primary" onClick={addUpstream} disabled={!active}>添加/更新</Button>
                </Space.Compact>
                <Input.TextArea rows={2} value={upHeaders} onChange={(e) => setUpHeaders(e.target.value)}
                  className="wm-mono wm-caption wm-mb-3 wm-max-w-720"
                  placeholder='上游请求头 JSON（如 {"X-Market-Client":"mcp/market-gateway"}）' />
                <Table rowKey="prefix" size="small" dataSource={upstreams} loading={loading} pagination={false}
                  columns={[
                    { title: 'prefix', dataIndex: 'prefix', render: (v: string) => <Typography.Text className="wm-mono" strong>{v}</Typography.Text> },
                    {
                      title: '端点', dataIndex: 'url',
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
                  locale={{ emptyText: <Empty description="还没有配置上游 —— 输入 prefix 与端点后点「添加/更新」" /> }} />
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
              {deciding.action === 'approve' ? '以下工具将并入该会话的现有授权：' : '驳回后授权不变：'}
            </Typography.Paragraph>
            <Space size={[4, 4]} wrap className="wm-mb-3">
              {resolveGrantViewItems(deciding.req.tools, deciding.req.tools_view, wbNames).map(grantViewTag)}
            </Space>
            <Typography.Paragraph type="secondary" className="wm-caption">用途：{deciding.req.reason}</Typography.Paragraph>
            <Input.TextArea rows={2} maxLength={500} value={decideNote} onChange={(e) => setDecideNote(e.target.value)}
              placeholder="备注（可选，会话在 access_info 里能看到）" className="wm-text-body" />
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
      message.success(`授权已整体替换（${saved.length} 个工具）`);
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
      okText="整体替换"
      width={520}
    >
      <Typography.Paragraph type="secondary" className="wm-caption">
        勾选该会话可用的工具（整体替换语义；新会话为空=默认拒绝）。工具面共 {regTools.length + exemptTools.length + delegatedTools.length} 个{exemptTools.length ? `，其中 ${exemptTools.join(' / ')} 免授权、不用勾选` : ''}{delegatedTools.length ? `；${delegatedTools.join(' / ')} 只凭本人签的代办委托使用，这里授不了` : ''}。
      </Typography.Paragraph>
      {scopableTools.length > 0 && (
        <Typography.Paragraph type="secondary" className="wm-caption">
          {scopableTools.join(' / ')} 可只授权到某张台：选「工具 @ 台」项（可搜台名或 id）；选了不带 @ 的工具名则对所有台生效。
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
