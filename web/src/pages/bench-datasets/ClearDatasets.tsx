/** 一次删多个数据集的对话框（/bench-datasets/<台> 勾选后打开）。先列出要删哪些、谁最近还查过，照着输入个数才删；
 *  每个照旧是预检、带票删两步（clear-datasets.ts）。全删了就关；有没删成的留着，写明每个的原因。 */
import { useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Input, Modal, Table, Typography } from 'antd';
import { datasetDrop, datasetDropPrecheck } from '../../api';
import { CLEAR_STATE_TEXT, clearDatasets, clearSummary, countProblem, type ClearStep } from '../../clear-datasets';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';
import type { ActiveDataset } from '../../dataset-lifecycle-view';

/** readers：最近谁直接查过，没有就是空数组 */
type Item = ActiveDataset & { readonly readers: readonly string[] };
export type ClearParams = { readonly bench: string; readonly items: readonly Item[]; readonly onChanged: () => Promise<void> };

export function DatasetClearDialog({ state, dialog }: { state: DialogState<ClearParams>; dialog: RegisteredDialog<ClearParams> }) {
  if (!state.open || !state.params) return null;
  return <ClearDialog key={state.params.items.map((x) => x.name).join()} {...state.params} onClose={dialog.close} />;
}

function ClearDialog({ bench, items, onClose, onChanged }: ClearParams & { onClose: () => void }) {
  const { message } = App.useApp(), n = items.length;
  const [typed, setTyped] = useState('');
  const [phase, setPhase] = useState<'ask' | 'run' | 'end'>('ask');
  const [steps, setSteps] = useState<ClearStep[]>([]);
  const [halting, setHalting] = useState(false);
  const halt = useRef(false);
  useEffect(() => { halt.current = false; return () => { halt.current = true; }; }, []);
  const asked = items.filter((x) => x.readers.length), problem = countProblem(n, typed);
  const run = async () => {
    if (problem || phase !== 'ask') return;
    setPhase('run');
    const out = await clearDatasets(items, { precheck: (name) => datasetDropPrecheck(bench, name), drop: (name, ticket) => datasetDrop(bench, name, ticket) }, setSteps, () => halt.current);
    const sum = clearSummary(out);
    if (!sum.all) { setSteps(out); setPhase('end'); return; }
    onClose();
    void message.success(sum.text);
    await onChanged();
  };
  const leave = async () => { onClose(); if (phase === 'end') await onChanged(); };
  const stop = () => { halt.current = true; setHalting(true); };
  const at = new Map(steps.map((x) => [x.name, x])), order = { unknown: 0, kept: 1, wait: 2, busy: 3, done: 4 };
  const rows = phase === 'end' ? [...items].sort((a, b) => order[at.get(a.name)?.state ?? 'wait'] - order[at.get(b.name)?.state ?? 'wait']) : items;
  const nth = steps.findIndex((x) => x.state === 'busy') + 1;
  return (
    <Modal open title={`删除 ${n} 个数据集`} onCancel={phase === 'run' ? undefined : () => void leave()} closable={phase !== 'run'} maskClosable={false} width={760} destroyOnHidden data-testid="clear-dialog"
      footer={phase === 'run' ? [<Button key="stop" disabled={halting} onClick={stop} data-testid="clear-stop">{halting ? '删完这一个就停' : '停下'}</Button>]
        : phase === 'end' ? [<Button key="ok" type="primary" onClick={() => void leave()} data-testid="clear-leave">知道了</Button>]
          : [<Button key="cancel" onClick={() => void leave()}>取消</Button>, <Button key="ok" type="primary" danger disabled={!!problem} onClick={() => void run()} data-testid="clear-confirm">删除这 {n} 个</Button>]}>
      {phase === 'end' ? <Alert type="warning" showIcon className="wm-ds-note" message={clearSummary(steps).text} data-testid="clear-result" />
        : phase === 'run' ? <Typography.Paragraph className="wm-ds-note" aria-live="polite" data-testid="clear-progress">正在删第 {nth || 1} 个，共 {n} 个</Typography.Paragraph>
          : <Typography.Paragraph type="secondary" className="wm-ds-note">删掉就腾出 {n} 个位置，页面和读写入口都不再有它们。删之前各留一份，删错了在这一页下面「删掉的数据集」里找回。</Typography.Paragraph>}
      {phase === 'ask' && asked.length ? <Alert type="warning" showIcon className="wm-ds-note" data-testid="clear-readers" message={`其中 ${asked.length} 个最近还有人直接查，删除以后就查不到了，先问一声`}
        description={<ul className="wm-ds-blockers">{asked.slice(0, 5).map((x) => <li key={x.name}>{x.title || x.name}：{x.readers[0]}</li>)}{asked.length > 5 ? <li>还有 {asked.length - 5} 个</li> : null}</ul>} /> : null}
      <Table<Item> rowKey="name" size="small" pagination={false} dataSource={rows} scroll={{ x: 320, y: 320 }} columns={[
        { title: '数据集', dataIndex: 'name', render: (v: string, d) => <div className="wm-ds-name">{d.title ? <span>{d.title}</span> : null}<Typography.Text code>{v}</Typography.Text></div> },
        ...(phase === 'ask' ? [
          { title: '行数', dataIndex: 'rows', width: 76, align: 'right' as const, render: (v: number | null) => (v === null ? '—' : v.toLocaleString()) },
          { title: '最近改动', dataIndex: 'updatedAt', width: 112, render: (v: number | null, d: Item) => (v ? <div className="wm-ds-when"><span>{new Date(v).toLocaleDateString()}</span><Typography.Text type="secondary" ellipsis={{ tooltip: d.updatedBy }}>{d.updatedBy}</Typography.Text></div> : '—') },
        ] : [{ title: '结果', key: 'state', width: '58%', render: (_: unknown, d: Item) => { const s = at.get(d.name) ?? { state: 'wait' as const, text: '' }; return <span data-testid="clear-step" data-name={d.name} data-state={s.state}>{CLEAR_STATE_TEXT[s.state]}{s.text ? `：${s.text}` : ''}</span>; } }]),
      ]} />
      {phase === 'ask' ? <div className="wm-ds-confirm">
        <label className="wm-ds-field"><span>请输入个数 <Typography.Text code>{n}</Typography.Text> 确认</span>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} onPressEnter={() => void run()} inputMode="numeric" autoComplete="off" data-testid="clear-count" /></label>
        {typed && problem ? <Typography.Text type="secondary" data-testid="clear-problem">{problem}</Typography.Text> : null}
      </div> : null}
    </Modal>
  );
}
