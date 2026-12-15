import { useLayoutEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';

export interface AccountResetPasswordParams {
  username: string;
  onConfirm: () => Promise<boolean>;
}

function ResetPasswordConfirmation({ username, onConfirm, close }: AccountResetPasswordParams & { close: () => void }) {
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
    } finally {
      if (active.current) close();
    }
  };

  return <Modal open title={`给 ${username} 重置密码？`} closable={false} maskClosable={false}
    keyboard={!busy} okText="重置" cancelText="算了" confirmLoading={busy}
    okButtonProps={{ 'data-testid': 'acct-reset-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()}>
    会发一个新的临时密码，他已有的登录会被注销。
  </Modal>;
}

export default function AccountResetPasswordDialog({ state, dialog }: {
  state: DialogState<AccountResetPasswordParams>;
  dialog: RegisteredDialog<AccountResetPasswordParams>;
}) {
  if (!state.open || !state.params) return null;
  return <ResetPasswordConfirmation key={state.params.username} {...state.params} close={dialog.close} />;
}
