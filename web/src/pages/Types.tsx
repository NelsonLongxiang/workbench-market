import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { App, AutoComplete, Button, Form, Space, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { ActionType, ProColumns } from '@ant-design/pro-components';
import { ModalForm, ProFormDigit, ProFormRadio, ProFormSelect, ProFormText, ProFormTextArea } from '@ant-design/pro-components';
import { ProTable } from '@ant-design/pro-components';
import { api } from '../api';
import type { WorkbenchType } from '../types';
import { PAGING } from '../paging';
import WmPage from '../components/WmPage';

import { adminActive, subscribeAdminToken } from '../admin-token';
import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';
import type { TypeDeleteParams } from '../components/TypeDeleteDialog';

type TypeParams = { editing: WorkbenchType | null; onChanged: () => void };

/** 常见的几种应答，点一下就行；库里已有的别的值也列出来，编辑时不会被改掉 */
const ANY = 'any';
const expectText = (code: number | null): string => (code == null ? '有回应就算' : `要回 ${code}`);
const expectOptions = (now: number | null) => [ANY, ...[...new Set([200, 204, 301, 302, 401, 403, 404, ...(now == null ? [] : [now])])].sort((a, b) => a - b)]
  .map((v) => ({ value: v, label: v === ANY ? '有回应就算在线（401、404 也算）' : `要回 ${v}` }));
const PROBE_PATHS = ['/', '/healthz', '/health', '/api/health'].map((value) => ({ value }));
/** 名称里有英文和数字就拿来当标识（「ComfyUI 工作流」→ comfyui），没有就空着自己填 */
const keyFrom = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export function TypeDialog({ state, dialog }: { state: DialogState<TypeParams>; dialog: RegisteredDialog<TypeParams> }) {
  if (!state.open || !state.params) return null;
  return <TypeDialogForm {...state.params} onClose={dialog.close} />;
}

function TypeDialogForm({ editing, onChanged, onClose }: TypeParams & { onClose: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  return (
      <ModalForm
        form={form}
        key={editing ? `edit-${editing.id}` : 'create'}
        title={editing ? `编辑类型：${editing.name}` : '新增类型'}
        width={520}
        open
        onOpenChange={(v) => { if (!v) onClose(); }}
        modalProps={{ destroyOnClose: true, maskClosable: false }}
        initialValues={
          editing ? { ...editing, expect_status: editing.expect_status ?? ANY } : {
            key: '',
            name: '',
            icon: '',
            default_port: null,
            health_method: 'GET',
            health_path: '/',
            expect_status: ANY,
            description: '',
          }
        }
        // 标识没自己动过，就跟着名称走
        onValuesChange={(changed: { name?: string }) => {
          if (!editing && changed.name !== undefined && !form.isFieldTouched('key')) form.setFieldValue('key', keyFrom(changed.name));
        }}
        onFinish={async (raw) => {
          const values = { ...raw, expect_status: raw.expect_status === ANY ? null : raw.expect_status };
          try {
            if (editing) await api.updateType(editing.id, values);
            else await api.createType(values);
            message.success('已保存');
            onChanged();
            return true;
          } catch (e) {
            message.error(`保存失败：${(e as Error).message}`);
            return false;
          }
        }}
      >
        <ProFormText name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]} placeholder="例如：ComfyUI 工作流" />
        <ProFormText
          name="key"
          label="类型标识"
          disabled={!!editing}
          rules={[
            { required: true, message: '名称里没有英文和数字，自己写一个标识' },
            { pattern: /^[a-z0-9][a-z0-9-]*$/, message: '仅小写字母/数字/连字符' },
          ]}
          placeholder="例如：comfyui"
          extra={editing ? undefined : '跟着名称填好，要改也行；建好以后不能改'}
        />
        <Form.Item name="health_path" label="探测路径" rules={[{ required: true, message: '选一个探测路径' }]}>
          <AutoComplete options={PROBE_PATHS} filterOption={false} />
        </Form.Item>
        <ProFormRadio.Group name="health_method" label="探测方法" options={[{ value: 'GET', label: 'GET' }, { value: 'HEAD', label: 'HEAD' }]} />
        <ProFormSelect name="expect_status" label="怎么算在线" allowClear={false} options={expectOptions(editing?.expect_status ?? null)} />
        <ProFormDigit name="default_port" label="默认端口" width="xs" min={1} max={65535} placeholder="可空" extra="登记这一类的台时，地址里先填上它" />
        <ProFormText name="icon" label="图标" width="xs" placeholder="🎨（可空）" />
        <ProFormTextArea name="description" label="给什么用" placeholder="这一类适合什么服务（可空）" />
      </ModalForm>
  );
}

export default function Types() {
  const actionRef = useRef<ActionType>();
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const { show, close } = useDialog<TypeParams>('type-editor');
  const { show: showDelete, close: closeDelete } = useDialog<TypeDeleteParams>('type-delete');
  useEffect(() => { if (!admin) close(); }, [admin, close]);
  useEffect(() => () => { close(); closeDelete(); }, [close, closeDelete]);
  const [usedCounts, setUsedCounts] = useState<Record<string, number>>({});

  const loadCounts = useCallback(() => {
    api
      .listWorkbenches()
      .then((list) => {
        const counts: Record<string, number> = {};
        for (const w of list) counts[w.type] = (counts[w.type] ?? 0) + 1;
        setUsedCounts(counts);
      })
      .catch(() => undefined);
  }, []);
  useEffect(loadCounts, [loadCounts]);
  const onChanged = useCallback(() => {
    actionRef.current?.reload();
    loadCounts();
  }, [loadCounts]);

  const columns: ProColumns<WorkbenchType>[] = [
    {
      title: '名称',
      dataIndex: 'name',
      width: 264,
      render: (_, t) => (
        <Space size={6} wrap>
          {t.icon && <span>{t.icon}</span>}
          <span className="wm-strong">{t.name}</span>
          <Typography.Text type="secondary" className="wm-mono wm-caption">{t.key}</Typography.Text>
          {t.key === 'web' ? <Tag>内置</Tag> : null}
        </Space>
      ),
    },
    { title: '给什么用', dataIndex: 'description', render: (_, t) => t.description || <Typography.Text type="secondary">-</Typography.Text> },
    { title: '怎么算在线', key: 'health', width: 212, render: (_, t) => <span className="wm-num">{t.health_method} {t.health_path}，{expectText(t.expect_status)}</span> },
    {
      title: '默认端口',
      dataIndex: 'default_port',
      width: 88,
      align: 'right',
      render: (_, t) => (t.default_port ? <span className="wm-num wm-mono">{t.default_port}</span> : <Typography.Text type="secondary">-</Typography.Text>),
    },
    {
      title: '使用中',
      key: 'used',
      width: 72,
      align: 'right',
      render: (_, t) => {
        const n = usedCounts[t.key] ?? 0;
        return n ? <span className="wm-num">{n} 个</span> : <Typography.Text type="secondary">0</Typography.Text>;
      },
    },
    {
      // 内置的、还有台在用的删不了：不摆一个按不动的「删除」，左边两列已经说明了为什么
      title: '操作',
      valueType: 'option',
      width: 120,
      fixed: 'right',
      render: (_, t) => (
        <Space size={0}>
          <Button size="small" type="link" disabled={!admin} onClick={() => show({ editing: t, onChanged })}>编辑</Button>
          {t.key === 'web' || (usedCounts[t.key] ?? 0) > 0 ? null : (
            <Button size="small" type="link" danger disabled={!admin} data-testid="type-delete-open"
              onClick={() => showDelete({ id: t.id, name: t.name, onDeleted: onChanged })}>删除</Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <WmPage
      subTitle="登记一个台时选它是哪一类：怎么算在线、默认端口跟着类型走"
      extra={(
        <Button
          type="primary"
          icon={<PlusOutlined />}
          disabled={!admin}
          onClick={() => show({ editing: null, onChanged })}
        >
          新增类型
        </Button>
      )}
    >
      <ProTable<WorkbenchType>
        actionRef={actionRef}
        rowKey="id"
        search={false}
        columns={columns}
        // 1366 宽放得下全部列；再窄就在表格自己的容器里横向滚动，不把整页撑宽（#1588）
        scroll={{ x: 960 }}
        request={async () => {
          const data = await api.listTypes();
          return { data, success: true };
        }}
        pagination={{ ...PAGING, hideOnSinglePage: true }}
        options={false}
      />
    </WmPage>
  );
}
