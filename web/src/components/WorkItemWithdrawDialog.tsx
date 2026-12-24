import { useLayoutEffect, useRef, useState } from 'react';
import { App, Modal } from 'antd';
import { postCreatorWithdraw } from '../api';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface WorkItemWithdrawParams {
  id: string;
  onResult: () => Promise<void>;
}

function WithdrawConfirmation({ id, onResult, close }: WorkItemWithdrawParams & { close: () => void }) {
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
      const result = await postCreatorWithdraw(id);
      if (!active.current) return;
      if (result.status !== 200) throw Error(result.body.message || '撤回未成功，请刷新后重试');
      void message.success('事项已撤回');
    } catch (error) {
      if (!active.current) return;
      void message.error(error instanceof Error ? error.message : '撤回未成功');
    }
    await onResult();
    if (active.current) close();
  };

  return <Modal open title="撤回这件事项？" width={416} closable={!busy} maskClosable={false}
    keyboard={!busy} okText="撤回" cancelText="取消" okButtonProps={{ 'data-testid': 'work-item-withdraw-submit' }}
    confirmLoading={busy} cancelButtonProps={{ disabled: busy }} onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()} />;
}

export default function WorkItemWithdrawDialog({ state, dialog }: {
  state: DialogState<WorkItemWithdrawParams>;
  dialog: RegisteredDialog<WorkItemWithdrawParams>;
}) {
  return state.open && state.params ? <WithdrawConfirmation {...state.params} close={dialog.close} /> : null;
}
