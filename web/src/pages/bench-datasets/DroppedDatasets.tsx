/** 「删掉的数据集」一节（/bench-datasets/<台>）：删之前各留了一份，照那一份找回来。只给能删的人看，由服务端判。 */
import { useState } from 'react';
import { Alert, App, Button, Popconfirm, Table, Typography } from 'antd';
import { datasetUndrop } from '../../api';
import { undropError, type DroppedDataset } from '../../dataset-lifecycle-view';

export function DroppedDatasets({ bench, list, onChanged }: { bench: string; list: DroppedDataset[]; onChanged: () => Promise<void> }) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const back = async (d: DroppedDataset) => {
    if (busy) return;
    setBusy(d.name); setErr('');
    const r = await datasetUndrop(bench, d.name, d.snapshotId);
    setBusy('');
    if (r.status !== 200 && r.status !== 0) { setErr(`「${d.title || d.name}」没找回：${undropError(r.status, r.body)}`); return; }
    if (r.status === 200) void message.success(`「${d.title || d.name}」找回来了，${d.rows.toLocaleString()} 行`);
    else void message.warning('没收到应答，可能已经找回来了。已刷新清单，请先核对', 8);
    await onChanged();
  };
  return (
    <section className="wm-ds-section" data-testid="datasets-dropped">
      <Typography.Title level={5}>删掉的数据集 <span className="wm-ds-n">{list.length}</span></Typography.Title>
      <Typography.Paragraph type="secondary" className="wm-ds-note">删之前各留了一份，找回来和删之前一样，占一个位置。</Typography.Paragraph>
      {err ? <Alert type="error" showIcon closable onClose={() => setErr('')} className="wm-ds-note" message={err} data-testid="dropped-error" /> : null}
      <Table<DroppedDataset> rowKey="name" size="middle" pagination={list.length > 20 ? { pageSize: 20, showSizeChanger: false } : false} dataSource={list} scroll={{ x: 700 }} columns={[
        { title: '数据集', dataIndex: 'name', render: (v: string, d) => <div className="wm-ds-name">{d.title ? <span>{d.title}</span> : null}<Typography.Text code>{v}</Typography.Text></div> },
        { title: '行数', dataIndex: 'rows', width: 100, align: 'right' as const, render: (v: number) => v.toLocaleString() },
        { title: '什么时候删的', dataIndex: 'at', width: 190, render: (v: number, d) => <div className="wm-ds-when"><span>{new Date(v).toLocaleString()}</span><Typography.Text type="secondary" ellipsis={{ tooltip: d.by }}>{d.by}</Typography.Text></div> },
        { title: '', key: 'op', width: 110, align: 'right' as const, fixed: 'right' as const, render: (_: unknown, d) => <Popconfirm title={`找回「${d.title || d.name}」？`} description={`${d.rows.toLocaleString()} 行放回来，占一个位置${d.title ? '' : '。删的时候没记下名称和说明，找回后要自己补上'}`} okText="找回" cancelText="算了" onConfirm={() => void back(d)}>
          <Button size="small" loading={busy === d.name} disabled={!!busy && busy !== d.name} data-testid="dataset-undrop" data-name={d.name}>找回…</Button>
        </Popconfirm> },
      ]} />
    </section>
  );
}
