import { useLayoutEffect, useRef, useState } from 'react';
import { App, Modal } from 'antd';
import { api } from '../../api';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';

export interface CockpitDeleteParams {
  id: number;
  name: string;
  onDeleted: () => void;
}

function DeleteConfirmation({ id, name, onDeleted, close }: CockpitDeleteParams & { close: () => void }) {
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
      await api.deleteCockpit(id);
    } catch (error) {
      if (!active.current) return;
      pending.current = false;
      setBusy(false);
      void message.error(`删除失败：${(error as Error).message}`);
      return;
    }
    if (!active.current) return;
    void message.success('已删除');
    onDeleted();
    close();
  };

  return <Modal open title={`删除「${name}」？`} closable={!busy} maskClosable={false}
    keyboard={!busy} okText="删除" cancelText="取消" confirmLoading={busy}
    okButtonProps={{ danger: true, 'data-testid': 'cockpit-delete-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()} />;
}

export default function CockpitDeleteDialog({ state, dialog }: {
  state: DialogState<CockpitDeleteParams>;
  dialog: RegisteredDialog<CockpitDeleteParams>;
}) {
  return state.open && state.params ? <DeleteConfirmation {...state.params} close={dialog.close} /> : null;
}
