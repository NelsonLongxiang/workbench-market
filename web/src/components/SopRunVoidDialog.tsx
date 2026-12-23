import { useRef, useState } from 'react';
import { Alert, Input, Modal, Typography, theme } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

/** 「作废执行记录 #N？」：没办成的执行由管理员收掉。原因必填；没成功就留在窗里，写好的原因不丢 */
export type SopRunVoidParams = { id: number; submit: (reason: string) => Promise<void> };

export default function SopRunVoidDialog({ state, dialog }: {
  state: DialogState<SopRunVoidParams>;
  dialog: RegisteredDialog<SopRunVoidParams>;
}) {
  if (!state.open || !state.params) return null;
  const params = state.params;
  const close = () => {
    const current = dialog.getSnapshot();
    if (current.open && current.params === params) dialog.close();
  };
  return <VoidForm key={params.id} {...params} close={close} />;
}

function VoidForm({ id, submit, close }: SopRunVoidParams & { close: () => void }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const { token } = theme.useToken();
  const send = () => {
    if (pending.current || !reason.trim()) return;
    pending.current = true;
    setBusy(true); setError('');
    void submit(reason.trim()).then(close, (e: Error) => { pending.current = false; setBusy(false); setError(e.message); });
  };
  return (
    <Modal open title={`作废执行记录 #${id}？`} okText="作废" cancelText="取消"
      closable={false} maskClosable={false} keyboard={!busy} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
      zIndex={token.zIndexPopupBase + 10} okButtonProps={{ danger: true, disabled: !reason.trim(), 'data-testid': 'sop-run-void-submit' }}
      onCancel={() => { if (!pending.current) close(); }} onOk={send}
    >
      <Typography.Paragraph>作废后只能看：已填的内容和附件都留着，不能再填写，也不能完成。别处派来的，对方会收到「已作废」和你写的原因。</Typography.Paragraph>
      <Input.TextArea value={reason} readOnly={busy} onChange={(e) => setReason(e.target.value)} maxLength={200} autoSize={{ minRows: 2, maxRows: 5 }}
        placeholder="为什么作废（必填，会显示在这个 SOP 的动态里）" aria-label="作废的原因" data-testid="sop-run-void-reason" />
      {error ? <Alert className="wm-mt-2" type="error" showIcon message={error} data-testid="sop-run-void-error" /> : null}
    </Modal>
  );
}
