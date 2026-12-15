import { useState } from 'react';
import { Modal, theme } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export type SopBindingRevokeParams = { id: number; revoke: (id: number) => Promise<void> };

export default function SopBindingRevokeDialog({ state, dialog }: {
  state: DialogState<SopBindingRevokeParams>;
  dialog: RegisteredDialog<SopBindingRevokeParams>;
}) {
  if (!state.open || !state.params) return null;
  return <RevokeConfirmation key={state.params.id} {...state.params} close={dialog.close} />;
}

function RevokeConfirmation({ id, revoke, close }: SopBindingRevokeParams & { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const { token } = theme.useToken();
  return (
    <Modal open title={`撤销绑定 ${id}？`} okText="撤销" cancelText="取消" closable={false} maskClosable={false}
      keyboard={!busy} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
      zIndex={token.zIndexPopupBase + 10} okButtonProps={{ danger: true, 'data-testid': 'sop-binding-revoke-confirm' }}
      onCancel={() => { if (!busy) close(); }}
      onOk={async () => {
        if (busy) return;
        setBusy(true);
        try { await revoke(id); }
        finally { close(); }
      }}
    />
  );
}
