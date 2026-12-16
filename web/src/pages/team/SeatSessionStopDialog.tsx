import { useRef, useState } from 'react';
import { Modal, theme } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';

export interface SeatSessionStopParams {
  ownerId: string;
  stop: () => Promise<void>;
}

function StopConfirmation({ params, dialog }: {
  params: SeatSessionStopParams;
  dialog: RegisteredDialog<SeatSessionStopParams>;
}) {
  const { token } = theme.useToken();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  function isCurrent() {
    const snapshot = dialog.getSnapshot();
    return snapshot.open && snapshot.params === params;
  }

  async function confirm() {
    if (pending.current || !isCurrent()) return;
    pending.current = true;
    setBusy(true);
    try {
      await params.stop();
    } finally {
      if (isCurrent()) dialog.close();
    }
  }

  return (
    <Modal open title="停止当前轮？" okText="停止" cancelText="取消" closable={false} maskClosable={false}
      keyboard={!busy} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
      okButtonProps={{ danger: true, 'data-testid': 'seat-session-stop-confirm' }}
      zIndex={token.zIndexPopupBase + 10} onCancel={() => { if (!pending.current && isCurrent()) dialog.close(); }}
      onOk={() => void confirm()}
    >
      已排队的内容会保留。
    </Modal>
  );
}

export default function SeatSessionStopDialog({ state, dialog }: {
  state: DialogState<SeatSessionStopParams>;
  dialog: RegisteredDialog<SeatSessionStopParams>;
}) {
  if (!state.open || !state.params) return null;
  return <StopConfirmation key={state.params.ownerId} params={state.params} dialog={dialog} />;
}
