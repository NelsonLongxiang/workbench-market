import { useLayoutEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';

export interface AccountRejectParams {
  username: string;
  onConfirm: () => Promise<boolean>;
}

function RejectConfirmation({ username, onConfirm, close }: AccountRejectParams & { close: () => void }) {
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
    await onConfirm();
    if (active.current) close();
  };

  return <Modal open title={`拒绝 ${username} 的注册？`} closable={false} maskClosable={false}
    keyboard={!busy} okText="拒绝" cancelText="算了" confirmLoading={busy}
    okButtonProps={{ danger: true, 'data-testid': 'acct-reject-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()}>
    这个账号会被删掉，对方可以换个用户名重新注册。
  </Modal>;
}

export default function AccountRejectDialog({ state, dialog }: {
  state: DialogState<AccountRejectParams>;
  dialog: RegisteredDialog<AccountRejectParams>;
}) {
  if (!state.open || !state.params) return null;
  return <RejectConfirmation key={state.params.username} {...state.params} close={dialog.close} />;
}
