import { useState } from 'react';
import { Modal, Typography, theme } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export type SopBindingRevokeParams = { id: number; name: string; sop: string; revoke: (id: number) => Promise<void> };

export default function SopBindingRevokeDialog({ state, dialog }: {
  state: DialogState<SopBindingRevokeParams>;
  dialog: RegisteredDialog<SopBindingRevokeParams>;
}) {
  if (!state.open || !state.params) return null;
  return <RevokeConfirmation key={state.params.id} {...state.params} close={dialog.close} />;
}

function RevokeConfirmation({ id, name, sop, revoke, close }: SopBindingRevokeParams & { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const { token } = theme.useToken();
  return (
    <Modal open title={`不给${name}用了？`} okText="收回" cancelText="取消" closable={!busy} maskClosable={false}
      keyboard={!busy} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
      zIndex={token.zIndexPopupBase + 10} okButtonProps={{ danger: true, 'data-testid': 'sop-binding-revoke-confirm' }}
      onCancel={() => { if (!busy) close(); }}
      onOk={async () => {
        if (busy) return;
        setBusy(true);
        try { await revoke(id); }
        finally { close(); }
      }}
    >
      <Typography.Paragraph className="wm-mb-0">收回以后它就用不了「{sop}」；要再给，重新加一次。</Typography.Paragraph>
    </Modal>
  );
}
