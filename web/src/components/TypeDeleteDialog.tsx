import { useLayoutEffect, useRef, useState } from 'react';
import { App, Modal } from 'antd';
import { api } from '../api';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface TypeDeleteParams {
  id: number;
  name: string;
  onDeleted: () => void;
}

function DeleteConfirmation({ id, name, onDeleted, close }: TypeDeleteParams & { close: () => void }) {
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
      await api.deleteType(id);
      message.success('已删除');
      onDeleted();
    } catch (e) {
      message.error(`删除失败：${(e as Error).message}`);
    } finally {
      if (active.current) close();
    }
  };

  return <Modal open title={`删除类型「${name}」？`} closable={false} maskClosable={false}
    keyboard={!busy} okText="删除" cancelText="取消" confirmLoading={busy}
    okButtonProps={{ danger: true, 'data-testid': 'type-delete-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()} />;
}

export default function TypeDeleteDialog({ state, dialog }: {
  state: DialogState<TypeDeleteParams>;
  dialog: RegisteredDialog<TypeDeleteParams>;
}) {
  if (!state.open || !state.params) return null;
  return <DeleteConfirmation key={state.params.id} {...state.params} close={dialog.close} />;
}
