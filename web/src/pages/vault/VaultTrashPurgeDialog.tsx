import { useRef, useState } from 'react';
import { Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';

export interface VaultTrashPurgeParams {
  readonly title: string;
  readonly purge: () => Promise<void>;
}

function PurgeConfirmation({ params, dialog }: {
  params: VaultTrashPurgeParams;
  dialog: RegisteredDialog<VaultTrashPurgeParams | null>;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  const isCurrent = () => {
    const current = dialog.getSnapshot();
    return current.open && current.params === params;
  };
  const close = () => {
    if (!isCurrent()) return;
    dialog.update(null);
    dialog.close();
  };
  const confirm = async () => {
    if (pending.current || !isCurrent()) return;
    pending.current = true;
    setBusy(true);
    try {
      await params.purge();
    } finally {
      close();
    }
  };

  return <Modal open title={'永久删除「' + params.title + '」？'} okText="永久删除" cancelText="取消"
    closable={!busy} maskClosable={false} keyboard={!busy} confirmLoading={busy}
    okButtonProps={{ danger: true, 'data-testid': 'vault-trash-purge-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={confirm}>
    从库文件中彻底移除，无法恢复
  </Modal>;
}

export default function VaultTrashPurgeDialog({ state, dialog }: {
  state: DialogState<VaultTrashPurgeParams | null>;
  dialog: RegisteredDialog<VaultTrashPurgeParams | null>;
}) {
  if (!state.open || !state.params) return null;
  return <PurgeConfirmation params={state.params} dialog={dialog} />;
}
