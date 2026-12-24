import { useDialog } from '../cordis-shell/ShellContext';
import type { SopPublishParams } from '../components/SopPublishDialog';
import type { SopBindingRevokeParams } from '../components/SopBindingRevokeDialog';
import type { SopDeprecateParams } from '../components/SopDeprecateDialog';
import type { CSSProperties } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Card, Drawer, Empty, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { Link, useNavigate } from 'react-router-dom';
import { ExportOutlined, PlayCircleOutlined, RiseOutlined, StopOutlined } from '@ant-design/icons';
import { ProTable } from '@ant-design/pro-components';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { api } from '../api';
import type { SopApp } from '../types';
import RelTime from '../components/RelTime';
import RowActions from '../components/RowActions';
import { paging } from '../paging';
import WmPage from '../components/WmPage';

/** SOP 状态语义：draft 未上架（不入册）/ published 在架可执行 / deprecated 已废弃（市场停用）
 *  #322：色值取 DESIGN.md 状态色——写字用 *-text、浅底用 *-bg（success-text 在 success-bg 上 5.21:1、danger-text 在 danger-bg 上 5.91:1，均 ≥4.5） */
export const SOP_STATUS: Record<SopApp['status'], { style: CSSProperties; label: string; hint: string }> = {
  draft: { style: {}, label: '草稿', hint: '草稿，还没发布：市场里看不到，执行页也打不开' },
  published: { style: { color: 'var(--wm-color-success-text)', background: 'var(--wm-color-success-bg)', borderColor: 'var(--wm-color-success-bg)' }, label: '已发布', hint: '已发布：市场里看得到，可以执行' },
  deprecated: { style: { color: 'var(--wm-color-danger-text)', background: 'var(--wm-color-danger-bg)', borderColor: 'var(--wm-color-danger-bg)' }, label: '已停用', hint: '已停用：不能再执行，以前的执行记录还能看' },
};



/** SOP 台管理面：状态机（draft→published→deprecated）+ 版本链 + run 历史 + 网络暴露（人工绑定） */
export default function Sops() {
  const { message } = App.useApp();
  const publishDialog = useDialog<SopPublishParams>('sop-publish');
  const revokeDialog = useDialog<SopBindingRevokeParams>('sop-binding-revoke');
  const deprecateDialog = useDialog<SopDeprecateParams>('sop-deprecate');
  const closePublish = publishDialog.close;
  const closeRevoke = revokeDialog.close;
  const closeDeprecate = deprecateDialog.close;
  useEffect(() => () => closePublish(), [closePublish]);
  useEffect(() => () => closeRevoke(), [closeRevoke]);
  useEffect(() => () => closeDeprecate(), [closeDeprecate]);
  const actionRef = useRef<ActionType>();
  const [items, setItems] = useState<SopApp[]>([]);
  const [loading, setLoading] = useState(true);
  const nav = useNavigate();
  const [busySlug, setBusySlug] = useState<string | null>(null);
  // P4（F7）：待验收任务 = running 且有派单来源
  const loadPending = useCallback(() => {
    return fetch('/api/sop/runs?dispatched=1')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => setPendingRuns(Array.isArray(rows) ? rows : []))
      .catch(() => setPendingRuns([]));
  }, []);
  const [pendingRuns, setPendingRuns] = useState<Array<{ id: number; sop_slug: string; started_by: string; updated_at: string }>>([]);
  // 网络暴露（人工绑定，GH #17 P1）：口令只存会话态，绝不持久化
  const [netOf, setNetOf] = useState<SopApp | null>(null);
  const [netToken, setNetToken] = useState('');
  const [bindings, setBindings] = useState<Array<{ id: number; agent_node: string; direction: string; mode: string; notify_url?: string; remote_api_key: string; revoked_at: string; created_at: string }>>([]);
  const [netLoading, setNetLoading] = useState(false);
  const [netNode, setNetNode] = useState('');
  const [netMode, setNetMode] = useState<'read' | 'run'>('read');
  const [netDirection, setNetDirection] = useState<'admits' | 'notify' | 'both'>('admits');
  const [netKey, setNetKey] = useState('');

  const reloadNet = useCallback(() => {
    if (!netOf || !netToken) return;
    setNetLoading(true);
    fetch(`/api/bindings?type=sop&slug=${netOf.slug}`, { headers: { 'X-Admin-Token': netToken } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setBindings)
      .catch(() => message.error('绑定列表加载失败（口令无效或未设置）'))
      .finally(() => setNetLoading(false));
  }, [netOf, netToken, message]);

  const addBinding = async () => {
    if (!netOf || !netToken) return;
    setNetLoading(true);
    try {
      const r = await fetch('/api/bindings', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': netToken },
        body: JSON.stringify({
          target_type: 'sop', target_slug: netOf.slug, agent_node: netNode, mode: netMode, direction: netDirection,
          ...(netKey ? { remote_api_key: netKey } : {}),
        }),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((b as { error?: string }).error || `HTTP ${r.status}`);
      message.success(`已绑定 ${netNode}（${netDirection}）——admits 方向使台可被发现/直投；notify 方向使提交回执可达`);
      setNetNode(''); setNetKey('');
      reloadNet();
    } catch (e) {
      message.error(`绑定失败：${(e as Error).message}`);
    } finally {
      setNetLoading(false);
    }
  };

  const revokeBinding = async (id: number) => {
    if (!netOf || !netToken) return;
    setNetLoading(true);
    try {
      const r = await fetch(`/api/bindings/${id}`, { method: 'DELETE', headers: { 'X-Admin-Token': netToken } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      message.success('已软撤销（无其他有效绑定时 SOP 下卡）');
      reloadNet();
    } catch (e) {
      message.error(`撤销失败：${(e as Error).message}`);
    } finally {
      setNetLoading(false);
    }
  };

  const reload = useCallback(() => {
    setLoading(true);
    api.listSops()
      .then(setItems)
      .catch((e) => message.error(`加载 SOP 列表失败：${(e as Error).message}`))
      .finally(() => setLoading(false));
  }, [message]);

  useEffect(() => reload(), [reload]);
  useEffect(() => { void loadPending(); }, [loadPending]);

  const transition = async (s: SopApp, act: 'publish' | 'deprecate', note?: string) => {
    setBusySlug(s.slug);
    try {
      if (act === 'publish') {
        await api.publishSop(s.slug, note || undefined);
        message.success(`${s.slug} 已上架`);
      } else {
        await api.deprecateSop(s.slug);
        message.success(`${s.slug} 已废弃（历史 run 仍可回放）`);
      }
      reload();
    } catch (e) {
      message.error(`操作失败：${(e as Error).message}`);
    } finally {
      setBusySlug(null);
    }
  };

  // 列序按 PATTERNS.md §5：状态（固定最左）→ 标题 → 编号/slug/版本 → 时间 → 操作（2 个直接操作 + 更多）
  const columns: ProColumns<SopApp>[] = [
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      fixed: 'left',
      render: (_, s) => {
        const meta = SOP_STATUS[s.status];
        return (
          <Tooltip title={meta.hint}>
            <Tag style={meta.style}>{meta.label}</Tag>
          </Tooltip>
        );
      },
    },
    {
      title: '标题',
      dataIndex: 'title',
      width: 200,
      render: (_, s) => (
        <Space size={6}>
          <span className="wm-text-subtitle">📋</span>
          <Link to={`/sops/${s.slug}`}><Typography.Text strong>{s.title}</Typography.Text></Link>
        </Space>
      ),
    },
    {
      title: '编号',
      dataIndex: 'code',
      width: 120,
      render: (_, s) =>
        s.code ? <Typography.Text className="wm-mono wm-caption">{s.code}</Typography.Text> : <Typography.Text type="secondary">-</Typography.Text>,
    },
    {
      title: 'slug',
      dataIndex: 'slug',
      width: 150,
      render: (_, s) => <Typography.Text className="wm-mono wm-caption" copyable>{s.slug}</Typography.Text>,
    },
    {
      title: '版本',
      dataIndex: 'active_version',
      width: 90,
      render: (_, s) => (
        <Typography.Text className="wm-mono">v{s.active_version} <Typography.Text type="secondary" className="wm-caption">/ {s.versions.length}</Typography.Text></Typography.Text>
      ),
    },
    {
      title: '最近变更',
      dataIndex: 'changelog',
      width: 220,
      ellipsis: true,
      render: (_, s) => {
        const cur = s.versions.find((v) => v.version === s.active_version);
        return cur?.changelog ? (
          <Tooltip title={<span className="wm-prewrap">{cur.changelog}</span>}>
            <Typography.Text className="wm-caption" ellipsis>{cur.changelog.split('\n')[0]}</Typography.Text>
          </Tooltip>
        ) : (
          <Typography.Text type="secondary">-</Typography.Text>
        );
      },
    },
    {
      title: '更新时间',
      dataIndex: 'updated_at',
      width: 150,
      render: (_, s) => <RelTime value={s.updated_at} />,
    },
    {
      title: '操作',
      valueType: 'option',
      width: 190,
      fixed: 'right',
      render: (_, s) => (
        <RowActions
          primary={[
            <Tooltip key="run" title={s.status === 'published' ? '新窗口打开执行页' : SOP_STATUS[s.status].hint}>
              <Button size="small" type={s.status === 'published' ? 'primary' : 'default'} icon={<PlayCircleOutlined />} href={`/sop/${s.slug}/`} target="_blank" disabled={s.status !== 'published'}>
                执行
              </Button>
            </Tooltip>,
            <Tooltip key="runs" title="进入交付空间看执行记录、交付物与定义">
              <Button size="small" icon={<RiseOutlined />} onClick={() => nav(`/sops/${s.slug}`)}>
                记录
              </Button>
            </Tooltip>,
          ]}
          more={[
            { key: 'net', label: '网络暴露', icon: <ExportOutlined />, onClick: () => { setNetOf(s); setBindings([]); } },
            s.status !== 'published'
              ? { key: 'publish', label: '上架', disabled: busySlug === s.slug, onClick: () => publishDialog.show({ title: s.title, slug: s.slug, publish: (note) => transition(s, 'publish', note) }) }
              : { key: 'deprecate', label: '废弃', icon: <StopOutlined />, danger: true, disabled: busySlug === s.slug, onClick: () => deprecateDialog.show({ slug: s.slug, deprecate: () => transition(s, 'deprecate') }) },
          ]}
        />
      ),
    },
  ];


  return (
    <WmPage subTitle="每条流程的状态、版本和执行记录">
      <Card size="small" title={`待验收任务（${pendingRuns.length}）`} className="wm-mb-3"
        extra={<Button size="small" onClick={() => { void loadPending(); }}>刷新</Button>}>
        {pendingRuns.length === 0 ? <Typography.Text type="secondary">没有待验收的派单任务</Typography.Text> : (
          <div className="wm-w-full wm-col-gap-1">
            {pendingRuns.map((r) => (
              <Space key={r.id} wrap>
                <Tag color="blue">run #{r.id}</Tag>
                <Typography.Text className="wm-mono wm-caption">{r.sop_slug}</Typography.Text>
                <Typography.Text type="secondary" className="wm-caption">{r.started_by || 'agent'}</Typography.Text>
                <Typography.Text type="secondary" className="wm-caption">{r.updated_at}</Typography.Text>
                <Button size="small" type="link" href={`/sop/${r.sop_slug}/`} target="_blank">去验收</Button>
              </Space>
            ))}
          </div>
        )}
      </Card>
      <ProTable<SopApp>
        rowKey="slug"
        actionRef={actionRef}
        columns={columns}
        dataSource={items}
        loading={loading}
        search={false}
        pagination={paging(items.length)}
        // 列宽合计比主区宽（桌面约 990px）：表格在自己的容器里横向滚动，状态、操作两列固定（按模板三档视口查出的溢出，#1588）
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: <Empty description="还没有 SOP——把 sop.yaml 合进 GitHub 仓库 main，再由管理员 POST /api/apps/<slug>/sync（带 source_repo、kind=sop）登记第一个" /> }}
        options={{ reload: reload, density: false, setting: false }}
        headerTitle="全部 SOP"
      />


      <Drawer
        title={
          <Space>
            <span>网络暴露</span>
            <Typography.Text type="secondary" className="wm-caption">{netOf?.title}</Typography.Text>
          </Space>
        }
        size="large"
        open={!!netOf}
        onClose={() => { closeRevoke(); setNetOf(null); }}
      >
        <Typography.Paragraph type="secondary" className="wm-caption">
          暴露给哪个 agent 只由人绑定：绑定后该 SOP 以 <span className="wm-mono">market/&lt;id8&gt;</span> 上卡
          （<span className="wm-mono">/.well-known/agent-card.json</span>），DSH 侧还需主人把该节点加进 canvas 队（两半绑定）。
          卡片不发布绑定图；对端 API Key 仅用于回执投递（P3），存储掩码。
        </Typography.Paragraph>
        <Space.Compact className="wm-w-full wm-mb-3">
          <input
            className="wm-mono wm-input wm-flex-1"
            type="password"
            data-testid="sop-binding-admin-token"
            placeholder="管理员口令（X-Admin-Token，服务端环境变量）"
            value={netToken}
            onChange={(e) => setNetToken(e.target.value)}
          />
          <Button onClick={reloadNet} loading={netLoading} disabled={!netToken}>载入绑定</Button>
        </Space.Compact>
        <Space.Compact className="wm-w-full wm-mb-3">
          <input
            className="wm-mono wm-input wm-sop-flex-2"
            placeholder="agent 节点，如 dsh/1a2b3c4d"
            value={netNode}
            onChange={(e) => setNetNode(e.target.value)}
          />
          <select
            className="wm-mono wm-input wm-flex-1"
            value={netMode}
            onChange={(e) => setNetMode(e.target.value as 'read' | 'run')}
          >
            <option value="read">read（只读）</option>
            <option value="run">run（可执行）</option>
          </select>
          <select
            className="wm-mono wm-input wm-flex-1"
            value={netDirection}
            onChange={(e) => setNetDirection(e.target.value as 'admits' | 'notify' | 'both')}
          >
            <option value="admits">admits（入站准入·可直投/上卡）</option>
            <option value="notify">notify（出站推送·提交回执）</option>
            <option value="both">both（显式双授）</option>
          </select>
          <Button type="primary" onClick={addBinding} loading={netLoading} disabled={!netToken || !netNode}>绑定</Button>
        </Space.Compact>
        <Space.Compact className="wm-w-full wm-mb-3">
          <input
            className="wm-mono wm-input wm-flex-1"
            type="password"
            placeholder="对端 API Key（可选，回执投递用，存储脱敏）"
            value={netKey}
            onChange={(e) => setNetKey(e.target.value)}
          />
        </Space.Compact>
        <Table
          rowKey="id"
          size="small"
          loading={netLoading}
          dataSource={bindings}
          pagination={paging(bindings.length)}
          columns={[
            { title: '节点', dataIndex: 'agent_node', render: (v: string) => <Typography.Text className="wm-mono wm-caption">{v}</Typography.Text> },
            { title: '方向', dataIndex: 'direction', width: 80, render: (v: string) => v === 'admits' ? '入站准入' : v === 'notify' ? '出站推送' : '双向' },
          { title: '模式', dataIndex: 'mode', width: 70 },
            { title: 'Key', dataIndex: 'remote_api_key', width: 70, render: (v: string) => (v ? <Tag>已存（掩码）</Tag> : <Typography.Text type="secondary">-</Typography.Text>) },
            { title: '状态', dataIndex: 'revoked_at', width: 80, render: (v: string) => (v ? <Tag color="error">已撤销</Tag> : <Tag color="success">有效</Tag>) },
            {
              title: '操作', width: 80,
              render: (_: unknown, r: { id: number; revoked_at: string }) =>
                r.revoked_at ? <Typography.Text type="secondary" className="wm-caption">留审计</Typography.Text> : (
                  <Button size="small" danger disabled={netLoading || !netToken} data-testid="sop-binding-revoke-open"
                    onClick={() => revokeDialog.show({ id: r.id, revoke: revokeBinding })}>撤销</Button>
                ),
            },
          ]}
        />
      </Drawer>
    </WmPage>
  );
}
