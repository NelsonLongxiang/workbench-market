import { useState } from 'react';
import { Alert, Modal, theme, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

type Session = { id: number; name: string };
export type McpSessionRevokeParams = { session: Session; revoke: (id: number) => Promise<void> };

/** The gateway's revoke confirmation: the caller owns the soft revoke and its audit row. */
export default function McpSessionRevokeDialog({ state, dialog }: {
  state: DialogState<McpSessionRevokeParams>;
  dialog: RegisteredDialog<McpSessionRevokeParams>;
}) {
  if (!state.open || !state.params) return null;
  return <RevokeConfirmation key={state.params.session.id} {...state.params} close={dialog.close} />;
}

function RevokeConfirmation({ session, revoke, close }: McpSessionRevokeParams & { close: () => void }) {
  const [busy, setBusy] = useState(false);
  const { token } = theme.useToken();
  return (
    <Modal open title={`吊销 ${session.name}？`} okText="吊销" cancelText="取消" closable={false} maskClosable={false}
      keyboard={!busy} confirmLoading={busy} cancelButtonProps={{ disabled: busy }} okButtonProps={{ danger: true, 'data-testid': 'mcp-session-revoke-confirm' }}
      zIndex={token.zIndexPopupBase + 10}
      onCancel={() => { if (!busy) close(); }}
      onOk={async () => {
        if (busy) return;
        setBusy(true);
        try { await revoke(session.id); }
        finally { close(); }
      }}
    >
      <div className="wm-space-y-2">
        <Typography.Text>令牌即时失效。</Typography.Text>
        <Alert type="warning" showIcon message="软吊销：保留审计行，列表会显示「留审计」。" data-testid="mcp-session-revoke-warning" />
      </div>
    </Modal>
  );
}
