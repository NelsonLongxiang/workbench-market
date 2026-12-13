/** 视图台「改台名」对话框的本体（#905 的行为原样，#1108 对话框试点搬进 Cordis 客户端插件）。
 *  弹窗 JSX、提交、409 冲突、「重新读一次」、用卡片名，都和搬之前一字不差；只有「现在开不开、带哪张卡」改由外壳的对话框 store 给。
 *  触发入口留在 BenchRename（页面里），它只负责开这个对话框。 */
import { useState } from 'react';
import { Alert, Button, Input, Modal, Space } from 'antd';
import { renameBenchTitle, type BenchEntry } from '../api';
import { reloadOutcome, renameOutcome, showFromCard } from '../bench-page-view';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';
import type { BenchRenameParams } from './BenchRename';

/** 组件接外壳给的状态和句柄（DialogHost 按对话框 id 绑定）。参数是点开那一刻页面交来的，没开过时为 null。 */
export interface BenchRenameDialogProps {
  readonly state: DialogState<BenchRenameParams>;
  readonly dialog: RegisteredDialog<BenchRenameParams>;
}

export default function BenchRenameDialog(props: { readonly state: DialogState<unknown>; readonly dialog: RegisteredDialog<unknown> }) {
  // 参数由 BenchRename 交来（BenchRenameParams）；没开过时没有，弹窗关着、不画内容
  const given = props.state.params;
  if (!given) return null;
  const { state, dialog } = props as unknown as BenchRenameDialogProps;
  const { open } = state;
  const { cardId, entry, refreshEntry } = given as BenchRenameParams;
  const close = dialog.close;
  const [value, setValue] = useState('');
  const [base, setBase] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'info' | 'warning' | 'error'; text: string; reload?: boolean } | null>(null);
  // 每次从关到开：输入框预填点开那一刻看到的台名、记下 base、清掉上次的提示——和搬之前 show() 在同一时机
  // （点下去、弹窗出现之前，不是等展开动画走完，否则会先闪一下空输入框）。关着的时候 entry 被后台换掉也不碰它
  const [wasOpen, setWasOpen] = useState(false);
  if (open && !wasOpen) { setWasOpen(true); setValue(entry.bench.title); setBase(entry.bench.title); setMsg(null); }
  if (!open && wasOpen) setWasOpen(false);
  const send = async (body: { title?: string; from_card?: true }) => {
    setBusy(true);
    const r = await renameBenchTitle(cardId, { ...body, base_title: base });
    const out = renameOutcome(r.status, r.body);
    setBusy(false);
    if (out.kind === 'ok') {
      if (!out.changed) { setMsg({ type: 'info', text: '名字没变' }); return; }
      close(); void refreshEntry();
      return;
    }
    setMsg({ type: out.kind === 'conflict' ? 'warning' : 'error', text: out.text, reload: out.kind === 'conflict' });
  };
  // 「重新读一次」：等这一次取完，取到了才把输入框和 base 换成新名字（这是用户要的覆盖）；没取到只说一句，输入框不动
  const reload = async () => {
    const out = reloadOutcome(await refreshEntry());
    if (out.title !== null) { setValue(out.title); setBase(out.title); }
    setMsg({ type: out.type, text: out.text, reload: out.title === null });
  };
  const trimmed = value.trim();
  return (
    <Modal open={open} title="改台名" onCancel={close} destroyOnClose maskClosable={!busy} data-testid="bench-rename-dialog"
      footer={[
        showFromCard(entry)
          ? <Button key="card" disabled={busy} onClick={() => void send({ from_card: true })} data-testid="bench-rename-from-card">用卡片现在的名字（{entry.bench.card_title}）</Button>
          : null,
        <Button key="cancel" disabled={busy} onClick={close}>取消</Button>,
        <Button key="ok" type="primary" loading={busy} disabled={!trimmed || trimmed.length > 64} onClick={() => void send({ title: trimmed })} data-testid="bench-rename-save">保存</Button>,
      ]}>
      <Space direction="vertical" className="wm-w-full">
        <Input value={value} maxLength={64} showCount onChange={(e) => setValue(e.target.value)} onPressEnter={() => { if (trimmed && !busy) void send({ title: trimmed }); }} data-testid="bench-rename-input" aria-label="台的名字" />
        {msg ? (
          <Alert type={msg.type} showIcon message={msg.text} data-testid="bench-rename-msg"
            action={msg.reload ? <Button size="small" onClick={() => void reload()} data-testid="bench-rename-reload">重新读一次</Button> : undefined} />
        ) : null}
      </Space>
    </Modal>
  );
}