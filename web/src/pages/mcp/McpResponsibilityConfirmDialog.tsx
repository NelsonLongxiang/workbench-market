import { useLayoutEffect, useRef, useState } from 'react';
import { App, Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan.ts';

export interface ResponsibilityConfirmParams {
  id: number;
  session: string;
  onConfirm: () => Promise<void>;
}

function ConfirmResponsibility({ session, onConfirm, close }: ResponsibilityConfirmParams & { close: () => void }) {
  const { message } = App.useApp();
  const active = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await onConfirm();
    } catch (error) {
      if (active.current) void message.error((error as Error).message || '无法确认归属');
    }
    if (active.current) close();
  };

  return <Modal open title="确认担任这个会话的责任人？" closable={!busy} maskClosable={false}
    okText="确认" cancelText="取消" confirmLoading={busy}
    okButtonProps={{ 'data-testid': 'mcp-responsibility-confirm-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()}>
    确认后「{session}」的归属记到你名下。
  </Modal>;
}

export default function McpResponsibilityConfirmDialog({ state, dialog }: {
  state: DialogState<ResponsibilityConfirmParams>;
  dialog: RegisteredDialog<ResponsibilityConfirmParams>;
}) {
  if (!state.open || !state.params) return null;
  return <ConfirmResponsibility key={state.params.id} {...state.params} close={dialog.close} />;
}
