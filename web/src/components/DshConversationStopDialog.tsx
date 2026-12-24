import { useEffect } from 'react';
import { App } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface ConversationStopParams {
  confirm: () => Promise<void>;
  /** 没点「停止」就关掉了 */
  cancel?: () => void;
}

export default function ConversationStopDialog({ state, dialog }: {
  state: DialogState<ConversationStopParams>;
  dialog: RegisteredDialog<ConversationStopParams>;
}) {
  const { modal } = App.useApp();
  const { open, params } = state;
  const { close } = dialog;
  useEffect(() => {
    if (!open || !params) return;
    let active = true;
    const confirmation = modal.confirm({
      title: '停止当前轮？',
      closable: true,
      content: '已排队的内容会保留。',
      okText: '停止',
      cancelText: '取消',
      okButtonProps: { danger: true, 'data-testid': 'dsh-conversation-stop-submit' },
      onOk: params.confirm,
      onCancel: () => params.cancel?.(),
      afterClose: () => { if (active) close(); },
    });
    return () => {
      active = false;
      confirmation.destroy();
    };
  }, [open, params, close, modal]);
  return null;
}
