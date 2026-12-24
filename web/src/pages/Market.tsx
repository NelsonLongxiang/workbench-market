import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { App, Button, Checkbox, Drawer, Descriptions, Empty, Flex, Input, Select, Space, Switch, Tag, Tooltip, Typography } from 'antd';
import { CopyOutlined, ExportOutlined, PlusOutlined, RightOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { ProTable } from '@ant-design/pro-components';
import Markdown from 'react-markdown';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { api } from '../api';
import { cardHealthKey, isPatrolOff } from '../bench-link-view';
import { healthLabel, workbenchListParams } from '../market-view';
import type { Workbench, WorkbenchType } from '../types';
import { loginLabel } from '../portal-logins';
import StatusBadge, { fmtCheckedAt } from '../components/StatusBadge';
import RelTime from '../components/RelTime';
import RowActions from '../components/RowActions';
import type { WorkbenchFormParams } from '../components/WorkbenchForm';
import { useDialog } from '../cordis-shell/ShellContext';
import type { WorkbenchDeleteParams } from './market/WorkbenchDeleteDialog';
import AppDataDrawer from '../components/AppDataDrawer';
import { PAGING } from '../paging';
import WmPage from '../components/WmPage';

const TYPE_COLORS = ['geekblue', 'green', 'gold', 'cyan', 'purple', 'volcano', 'magenta', 'orange'];
function typeColor(key: string): string {
  let sum = 0;
  for (const ch of key) sum += ch.charCodeAt(0);
  return TYPE_COLORS[sum % TYPE_COLORS.length];
}

export default function Market() {
  const { message } = App.useApp();
  /** 登记、改、停用、删都只认管理员（服务端照判）：别人直接打开这一页时按钮是灰的，不让他填完一整张表才被拒 */
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const actionRef = useRef<ActionType>();
  const [types, setTypes] = useState<WorkbenchType[]>([]);
  const { params: formParams, show: showForm, close: closeForm, update: updateForm } = useDialog<WorkbenchFormParams>('workbench-form');
    const deleteDialog = useDialog<WorkbenchDeleteParams>('workbench-delete');
  const [detail, setDetail] = useState<Workbench | null>(null);
  const [dataSlug, setDataSlug] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [patrolOff, setPatrolOff] = useState(false);
  const [searchParams] = useSearchParams();
  const [filters, setFilters] = useState(() => {
    const sp = searchParams.get('status');
    return {
      // 详情页的「编辑」带 ?q=<台名> 过来：先按名字筛出那一行
      q: (searchParams.get('q') ?? '').slice(0, 100),
      type: 'all',
      category: 'all',
      status: sp === 'up' || sp === 'down' || sp === 'unknown' ? sp : 'all',
      // #1287 终点 3：只看没写用途的台（服务端筛）；地址 ?no_purpose=1 直达
      noPurpose: searchParams.get('no_purpose') === '1',
    };
  });

  useEffect(() => {
    api.listTypes().then(setTypes).catch(() => undefined);
    api.getSettings().then((s) => setPatrolOff(isPatrolOff(s))).catch(() => undefined);
  }, []);

  useEffect(() => () => closeForm(), [closeForm]);
  useEffect(() => {
    if (formParams && formParams.types !== types) updateForm({ ...formParams, types });
  }, [formParams, types, updateForm]);

  const openForm = (target: Pick<WorkbenchFormParams, 'initial' | 'copySource'> = {}) => {
    showForm({
      ...target,
      types,
      onSaved: () => {
        closeForm();
        message.success('已保存');
        actionRef.current?.reload();
      },
    });
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    // 从 actionRef 缓存中收集不可靠，这里从表格请求回调里同步维护
    return set;
  }, []);

  const [allItems, setAllItems] = useState<Workbench[]>([]);
  const categoryOptions = useMemo(
    () => Array.from(new Set(allItems.map((w) => w.category).filter(Boolean))),
    [allItems]
  );

  /** 门户访问范围标记：只给收窄了的外部台打，避免满屏标签 */
  const accessTag = (w: Workbench) => {
    if (w.url.startsWith('/') || !w.access || w.access === 'all') return null;
    return (
      <Tooltip title={w.access === 'admin' ? '经门户只给管理员打开' : `经门户只给管理员和指定的人打开：${(w.access_logins ?? []).map(loginLabel).join('、')}`}>
        <Tag>{w.access === 'admin' ? '仅管理员' : '指定人员'}</Tag>
      </Tooltip>
    );
  };
  const typeTag = (key: string) => {
    const t = types.find((x) => x.key === key);
    return (
      <Tooltip title={t ? `${t.health_method} ${t.health_path} · ${t.expect_status == null ? '任意响应即在线' : `期望 ${t.expect_status}`}` : key}>
        <Tag color={typeColor(key)}>{t?.name ?? key}</Tag>
      </Tooltip>
    );
  };

  const checkOne = async (id: number) => {
    setBusyId(id);
    try {
      const w = await api.checkOne(id);
      const status = cardHealthKey(w.last_status, w.last_error, w.url, window.location.origin);
      if (status === 'pending') message.info(`${w.name} ${healthLabel(status)}`);
      else if (status === 'up') message.success(`${w.name} 在线（${w.last_latency_ms}ms）`);
      else message.error(`${w.name} 离线：${w.last_error || '未知原因'}`);
    } catch (e) {
      message.error(`检测失败：${(e as Error).message}`);
    } finally {
      setBusyId(null);
      actionRef.current?.reload();
    }
  };

  // 列序按 PATTERNS.md §5：状态（固定最左）→ 名称 → 关键属性 → 操作（固定最右，2 个直接操作 + 更多）
  const columns: ProColumns<Workbench>[] = [
    {
      title: '状态',
      dataIndex: 'last_status',
      width: 120,
      fixed: 'left',
      render: (_, w) => (
        <Flex vertical gap={0}>
          <StatusBadge
            status={w.last_status}
            latency={w.last_latency_ms}
            error={w.last_error}
            checkedAt={w.last_checked_at}
            url={w.url}
            patrolOff={patrolOff}
          />
          {w.last_checked_at ? (
            patrolOff
              ? <RelTime value={w.last_checked_at} suffix="检测过" />
              : <RelTime value={w.last_checked_at} />
          ) : null}
        </Flex>
      ),
    },
    {
      title: '名称',
      dataIndex: 'name',
      width: 200,
      render: (_, w) => (
        <Space size={6}>
          {w.icon && <span className="wm-text-subtitle">{w.icon}</span>}
          <a onClick={() => setDetail(w)} className="wm-strong">
            {w.name}
          </a>
        </Space>
      ),
    },
    { title: '类型', dataIndex: 'type', width: 130, render: (_, w) => typeTag(w.type) },
    {
      title: '服务地址',
      dataIndex: 'url',
      width: 260,
      ellipsis: true,
      render: (_, w) => (
        <Space size={4}>
          {accessTag(w)}
          <Typography.Text className="wm-mono wm-caption wm-max-w-300" copyable={{ text: w.url }} ellipsis={{ tooltip: w.url }}>
            {w.url}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: '分类',
      dataIndex: 'category',
      width: 110,
      render: (_, w) => (w.category ? <Tag>{w.category}</Tag> : <Typography.Text type="secondary">-</Typography.Text>),
    },
    {
      title: '标签',
      dataIndex: 'tags',
      width: 160,
      render: (_, w) => {
        if (!w.tags?.length) return <Typography.Text type="secondary">-</Typography.Text>;
        const shown = w.tags.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>);
        const rest = w.tags.slice(2);
        return (
          <Space size={4} wrap>
            {shown}
            {rest.length ? (
              <Tooltip title={rest.join('、')}>
                <Tag>+{rest.length}</Tag>
              </Tooltip>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: '启用',
      dataIndex: 'enabled',
      width: 70,
      fixed: 'right',
      render: (_, w) => (
        <Switch
          size="small"
          aria-label={`启用「${w.name}」`}
          disabled={!admin}
          checked={w.enabled}
          onChange={async (v) => {
            try {
              await api.updateWorkbench(w.id, { enabled: v });
              actionRef.current?.reload();
            } catch (e) {
              message.error(`切换失败：${(e as Error).message}`);
            }
          }}
        />
      ),
    },
    {
      title: '操作',
      valueType: 'option',
      width: 150,
      fixed: 'right',
      render: (_, w) => (
        <RowActions
          primary={[
            <Link key="use" to={`/use/${w.id}`}><Button size="small" type="link" icon={<RightOutlined />}>使用</Button></Link>,
            <Button key="edit" size="small" type="link" disabled={!admin} data-testid="workbench-form-edit" onClick={() => openForm({ initial: w })}>编辑</Button>,
          ]}
          more={[
            { key: 'check', label: '检测', icon: <ThunderboltOutlined />, disabled: !admin, onClick: () => checkOne(w.id) },
            { key: 'open', label: '新窗口打开', icon: <ExportOutlined />, onClick: () => { window.open(w.url, '_blank', 'noopener,noreferrer'); } },
            { key: 'copy', label: '复制工作台', icon: <CopyOutlined />, disabled: !admin, onClick: () => openForm({ copySource: w }) },
            {
                key: 'delete', label: '删除', danger: true, disabled: !admin,
                onClick: () => deleteDialog.show({ workbench: { id: w.id, name: w.name }, onDeleted: () => actionRef.current?.reload() }),
            },
          ]}
        />
      ),
    },
  ];

  return (
    <WmPage
      detail="管理工作台"
      wide
      subTitle={admin ? '登记与发现各端口的 AI 工作台：类型 · 分类 · 在线状态' : '登记、编辑、停用由管理员来；要打开一个台，点那一行的「使用」'}
      extra={(
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={!admin}
          data-testid="workbench-form-create"
          onClick={() => openForm()}
        >
          新增工作台
        </Button>
      )}
    >
      <ProTable<Workbench>
        actionRef={actionRef}
        rowKey="id"
        search={false}
        columns={columns}
        params={filters}
        request={async (params) => {
          const list = await api.listWorkbenches(workbenchListParams(params.noPurpose === true));
          // 分类选项要从完整清单取；只看没写用途时清单被服务端筛窄了，不拿它覆盖
          if (params.noPurpose !== true) setAllItems(list);
          const q = String(params.q ?? '').toLowerCase();
          const { type, category, status } = params;
          const data = list.filter((w) => {
            if (q && !(w.name.toLowerCase().includes(q) || w.url.toLowerCase().includes(q) || (w.description || '').toLowerCase().includes(q))) return false;
            if (type && type !== 'all' && w.type !== type) return false;
            if (category && category !== 'all' && (w.category || '') !== category) return false;
            if (status && status !== 'all' && w.last_status !== status) return false;
            return true;
          });
          return { data, success: true };
        }}
        pagination={PAGING}
        scroll={{ x: 'max-content' }}
        toolBarRender={() => [
          <Input.Search
            key="q"
            allowClear
            placeholder="搜索名称 / 地址 / 描述"
            defaultValue={filters.q}
            className="wm-w-240"
            onSearch={(v) => setFilters((f) => ({ ...f, q: v }))}
          />,
          <Select
            key="type"
            aria-label="按类型筛"
            className="wm-w-150"
            value={filters.type}
            onChange={(v) => setFilters((f) => ({ ...f, type: v }))}
            options={[
              { value: 'all', label: '全部类型' },
              ...types.map((t) => ({ value: t.key, label: t.name })),
            ]}
          />,
          <Select
            key="category"
            aria-label="按分类筛"
            className="wm-w-130"
            value={filters.category}
            onChange={(v) => setFilters((f) => ({ ...f, category: v }))}
            options={[
              { value: 'all', label: '全部分类' },
              ...categoryOptions.map((c) => ({ value: c, label: c })),
            ]}
          />,
          <Select
            key="status"
            aria-label="按状态筛"
            className="wm-w-110"
            value={filters.status}
            onChange={(v) => setFilters((f) => ({ ...f, status: v }))}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'up', label: '在线' },
              { value: 'down', label: '离线' },
              { value: 'unknown', label: '未探测' },
            ]}
          />,
          <Checkbox
            key="no-purpose"
            data-testid="filter-no-purpose"
            checked={filters.noPurpose}
            onChange={(e) => setFilters((f) => ({ ...f, noPurpose: e.target.checked }))}
          >
            只看没写用途的
          </Checkbox>,
          <Button
            key="check"
            icon={<ThunderboltOutlined />}
            disabled={!admin}
            loading={checkingAll}
            onClick={async () => {
              setCheckingAll(true);
              try {
                const r = await api.checkAll();
                message.success(`检测完成：${r.up} 在线 / ${r.down} 离线（共 ${r.checked}）`);
              } catch (e) {
                message.error(`检测失败：${(e as Error).message}`);
              } finally {
                setCheckingAll(false);
                actionRef.current?.reload();
              }
            }}
          >
            全部检测
          </Button>,
        ]}
        locale={{ emptyText: <Empty description="暂无工作台，点右上角「新增工作台」注册第一个" /> }}
        options={{ reload: true, density: true, setting: true }}
      />

      <Drawer
        title={
          <Space>
            <span className="wm-text-subtitle">{detail?.icon}</span>
            <span>{detail?.name}</span>
            {detail ? typeTag(detail.type) : null}
          </Space>
        }
        size="large"
        open={!!detail}
        onClose={() => setDetail(null)}
      >
        {detail ? (
          <Flex vertical gap={16} className="wm-w-full">
            <Descriptions
              column={1}
              size="small"
              bordered
              items={[
                { key: 'url', label: '服务地址', children: <Typography.Text copyable>{detail.url}</Typography.Text> },
                {
                  key: 'auth',
                  label: '凭据',
                  children: detail.auth ? (
                    <Tooltip title={`类型 ${detail.auth.type}；值仅脱敏展示，经 /go/ 门户访问时自动注入 Authorization 头`}>
                      <Tag color="warning">
                        含凭据（{detail.auth.type}：{detail.auth.value.length <= 4 ? '****' : `${detail.auth.value.slice(0, 2)}…${detail.auth.value.slice(-2)}`}）
                      </Tag>
                    </Tooltip>
                  ) : (
                    <Typography.Text type="secondary">无</Typography.Text>
                  ),
                },
                {
                  key: 'access',
                  label: '谁能打开',
                  children: detail.url.startsWith('/') ? (
                    <Typography.Text type="secondary">登录即可（自产台、SOP 台不经门户独占）</Typography.Text>
                  ) : detail.access === 'admin' ? '仅管理员'
                    : detail.access === 'listed' ? `管理员和：${(detail.access_logins ?? []).map(loginLabel).join('、')}`
                    : '登录即可',
                },
                { key: 'status', label: '状态', children: <StatusBadge status={detail.last_status} latency={detail.last_latency_ms} error={detail.last_error} checkedAt={detail.last_checked_at} url={detail.url} patrolOff={patrolOff} /> },
                { key: 'category', label: '分类', children: detail.category || '-' },
                { key: 'tags', label: '标签', children: detail.tags.length ? detail.tags.join('、') : '-' },
                { key: 'path', label: '探测路径', children: detail.health_path || '类型默认' },
                { key: 'created', label: '注册时间', children: fmtCheckedAt(detail.created_at) || detail.created_at },
              ]}
            />
            {detail.type === 'market-app' && /^\/(apps|sop)\/([a-z0-9-]+)\//.test(detail.url) ? (
              <Button icon={<ThunderboltOutlined />} onClick={() => setDataSlug((/^\/(apps|sop)\/([a-z0-9-]+)\//.exec(detail.url) as RegExpExecArray)[2])}>
                查看提交数据
              </Button>
            ) : null}
            <Typography.Title level={5}>描述</Typography.Title>
            {detail.description ? (
              <div className="wm-md">
                <Markdown>{detail.description}</Markdown>
              </div>
            ) : (
              <Typography.Text type="secondary">暂无描述</Typography.Text>
            )}
          </Flex>
        ) : null}
      </Drawer>
      <AppDataDrawer slug={dataSlug ?? ''} open={!!dataSlug} onClose={() => setDataSlug(null)} />
    </WmPage>
  );
}
