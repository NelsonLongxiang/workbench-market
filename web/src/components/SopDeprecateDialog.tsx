import { useRef, useState } from 'react';
import { Modal, Typography, theme } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

/** 「停用「标题」？」：市场行停用，历史 run 保留可回放。迁自 Sops.tsx 里经 RowActions 的 modal.confirm（#1108）。 */
export type SopDeprecateParams = { title: string; slug: string; deprecate: () => Promise<void> };

export default function SopDeprecateDialog({ state, dialog }: {
  state: DialogState<SopDeprecateParams>;
  dialog: RegisteredDialog<SopDeprecateParams>;
}) {
  if (!state.open || !state.params) return null;
  const params = state.params;
  const close = () => {
    const current = dialog.getSnapshot();
    if (current.open && current.params === params) dialog.close();
  };
  return <DeprecateConfirmation key={params.slug} {...params} close={close} />;
}

function DeprecateConfirmation({ title, deprecate, close }: SopDeprecateParams & { close: () => void }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const { token } = theme.useToken();
  return (
    <Modal open title={`停用「${title}」？`} okText="停用" cancelText="取消"
      closable={!busy} maskClosable={false} keyboard={!busy} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
      zIndex={token.zIndexPopupBase + 10} okButtonProps={{ danger: true, 'data-testid': 'sop-deprecate-submit' }}
      onCancel={() => { if (!pending.current) close(); }}
      onOk={() => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        // transition() 自己提示成败；这里只负责关窗，成败都不留着卡住的确认框。
        void deprecate().then(close, close);
      }}
    >
      <Typography.Paragraph className="wm-mb-0">停用以后不能再执行；以前的执行记录还能看。</Typography.Paragraph>
    </Modal>
  );
}
