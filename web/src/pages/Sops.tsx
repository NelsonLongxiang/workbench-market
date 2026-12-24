import { useDialog } from '../cordis-shell/ShellContext';
import type { SopPublishParams } from '../components/SopPublishDialog';
import type { SopDeprecateParams } from '../components/SopDeprecateDialog';
import type { CSSProperties } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Empty, Flex, List, Tag, Tooltip, Typography } from 'antd';
import { Link, useNavigate } from 'react-router-dom';
import { PlayCircleOutlined } from '@ant-design/icons';
import { ProTable } from '@ant-design/pro-components';
import type { ProColumns } from '@ant-design/pro-components';
import { api } from '../api';
import type { SopApp } from '../types';
import RelTime from '../components/RelTime';
import RowActions from '../components/RowActions';
import SopBindings from '../components/SopBindings';
import { paging } from '../paging';
import WmPage from '../components/WmPage';

/** SOP 状态语义：draft 未上架（不入册）/ published 在架可执行 / deprecated 已停用
 *  #322：色值取 DESIGN.md 状态色——写字用 *-text、浅底用 *-bg（success-text 在 success-bg 上 5.21:1、danger-text 在 danger-bg 上 5.91:1，均 ≥4.5） */
export const SOP_STATUS: Record<SopApp['status'], { style: CSSProperties; label: string; hint: string }> = {
  draft: { style: {}, label: '草稿', hint: '草稿，还没发布：市场里看不到，执行页也打不开' },
  published: { style: { color: 'var(--wm-color-success-text)', background: 'var(--wm-color-success-bg)', borderColor: 'var(--wm-color-success-bg)' }, label: '已发布', hint: '已发布：市场里看得到，可以执行' },
  deprecated: { style: { color: 'var(--wm-color-danger-text)', background: 'var(--wm-color-danger-bg)', borderColor: 'var(--wm-color-danger-bg)' }, label: '已停用', hint: '已停用：不能再执行，以前的执行记录还能看' },
};

/** SOP 列表：状态机（draft→published→deprecated）、待验收任务、给智能体用（人工绑定，components/SopBindings.tsx）；执行记录、版本在每条流程自己的页（/sops/:slug） */
export default function Sops() {
  const { message } = App.useApp();
  const publishDialog = useDialog<SopPublishParams>('sop-publish');
  const deprecateDialog = useDialog<SopDeprecateParams>('sop-deprecate');
  const closePublish = publishDialog.close;
  const closeDeprecate = deprecateDialog.close;
  useEffect(() => () => closePublish(), [closePublish]);
  useEffect(() => () => closeDeprecate(), [closeDeprecate]);
  const [items, setItems] = useState<SopApp[]>([]);
  const [loading, setLoading] = useState(true);
  const nav = useNavigate();
  const [busySlug, setBusySlug] = useState<string | null>(null);
  // 待验收任务 = 在跑、并且是派下来的（P4，F7）；没有就整块不出
  const [pendingRuns, setPendingRuns] = useState<Array<{ id: number; sop_slug: string; started_by: string; updated_at: string }>>([]);
  const loadPending = useCallback(() => fetch('/api/sop/runs?dispatched=1')
    .then((r) => (r.ok ? r.json() : []))
    .then((rows) => setPendingRuns(Array.isArray(rows) ? rows : []))
    .catch(() => setPendingRuns([])), []);
  // 「给智能体用」开着的是哪一条
  const [bindOf, setBindOf] = useState<SopApp | null>(null);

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
        message.success(`「${s.title}」上架了`);
      } else {
        await api.deprecateSop(s.slug);
        message.success(`「${s.title}」停用了，以前的执行记录还能看`);
      }
      reload();
    } catch (e) {
      message.error(`操作失败：${(e as Error).message}`);
    } finally {
      setBusySlug(null);
    }
  };

  // 列序按 PATTERNS.md §5：状态（最左）→ 标题 → 版本 → 时间 → 操作（2 个直接操作 + 更多）。编号跟在标题后面；标识、最近变更到这条流程自己的页里看
  const columns: ProColumns<SopApp>[] = [
    { title: '状态', dataIndex: 'status', width: 100, render: (_, s) => <Tooltip title={SOP_STATUS[s.status].hint}><Tag style={SOP_STATUS[s.status].style}>{SOP_STATUS[s.status].label}</Tag></Tooltip> },
    {
      title: '标题',
      dataIndex: 'title',
      render: (_, s) => <Flex wrap align="baseline" gap="0 8px">
        <Link to={`/sops/${s.slug}`}><Typography.Text strong>{s.title}</Typography.Text></Link>
        {s.code && <Typography.Text type="secondary" className="wm-mono wm-caption">{s.code}</Typography.Text>}
      </Flex>,
    },
    { title: '版本', dataIndex: 'active_version', width: 90, render: (_, s) => `第 ${s.active_version} 版` },
    { title: '更新时间', dataIndex: 'updated_at', width: 130, render: (_, s) => <RelTime value={s.updated_at} /> },
    {
      title: '操作',
      valueType: 'option',
      width: 220,
      render: (_, s) => (
        <RowActions
          primary={[
            <Tooltip key="run" title={s.status === 'published' ? '新窗口打开执行页' : SOP_STATUS[s.status].hint}>
              <Button size="small" icon={<PlayCircleOutlined />} href={`/sop/${s.slug}/`} target="_blank" disabled={s.status !== 'published'}>执行</Button>
            </Tooltip>,
            <Button key="runs" size="small" onClick={() => nav(`/sops/${s.slug}`)}>记录</Button>,
          ]}
          more={[
            { key: 'net', label: '给智能体用', onClick: () => setBindOf(s) },
            s.status !== 'published'
              ? { key: 'publish', label: '上架', disabled: busySlug === s.slug, onClick: () => publishDialog.show({ title: s.title, slug: s.slug, publish: (note) => transition(s, 'publish', note) }) }
              : { key: 'deprecate', label: '停用', danger: true, disabled: busySlug === s.slug, onClick: () => deprecateDialog.show({ title: s.title, slug: s.slug, deprecate: () => transition(s, 'deprecate') }) },
          ]}
        />
      ),
    },
  ];

  return (
    <WmPage subTitle="每条流程的状态、版本和执行记录">
      {pendingRuns.length > 0 && <Card size="small" title={`待验收任务（${pendingRuns.length}）`} className="wm-mb-3" data-testid="sop-pending">
        <List size="small" rowKey="id" dataSource={pendingRuns} pagination={paging(pendingRuns.length)} renderItem={(r) => (
          <List.Item actions={[<Button key="go" size="small" href={`/sop/${r.sop_slug}/`} target="_blank">去验收</Button>]}>
            <List.Item.Meta title={items.find((x) => x.slug === r.sop_slug)?.title ?? r.sop_slug} description={<>{r.started_by || '智能体'} · <RelTime value={r.updated_at} /></>} />
          </List.Item>)} />
      </Card>}
      <ProTable<SopApp>
        rowKey="slug"
        columns={columns}
        dataSource={items}
        loading={loading}
        search={false}
        options={false}
        cardBordered
        cardProps={{ bodyStyle: { padding: '4px 12px' } }}
        pagination={paging(items.length)}
        locale={{ emptyText: <Empty description="还没有 SOP——把 sop.yaml 合进 GitHub 仓库 main，再由管理员 POST /api/apps/<slug>/sync（带 source_repo、kind=sop）登记第一个" /> }}
      />
      {bindOf && <SopBindings key={bindOf.slug} sop={bindOf} onClose={() => setBindOf(null)} />}
    </WmPage>
  );
}
