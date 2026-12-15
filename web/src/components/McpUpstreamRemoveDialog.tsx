import { useRef, useState } from 'react';
import { Modal } from 'antd';
import { adminActive } from '../admin-token';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface McpUpstreamRemoveParams {
  prefix: string;
  onConfirm: () => Promise<void>;
}

export default function McpUpstreamRemoveDialog({ state, dialog }: {
  state: DialogState<McpUpstreamRemoveParams>;
  dialog: RegisteredDialog<McpUpstreamRemoveParams>;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const params = state.params;
  if (!state.open || !params) return null;

  const confirm = async () => {
    if (pending.current || !adminActive() || dialog.getSnapshot() !== state) return;
    pending.current = true;
    setBusy(true);
    try {
      await params.onConfirm();
    } finally {
      pending.current = false;
      setBusy(false);
      if (dialog.getSnapshot() === state) dialog.close();
    }
  };

  return <Modal open title={`移除上游 ${params.prefix}？`} okText="移除" cancelText="取消"
    confirmLoading={busy} okButtonProps={{ danger: true }} cancelButtonProps={{ disabled: busy }}
    closable={!busy} keyboard={!busy} maskClosable={false}
    onOk={() => void confirm()} onCancel={() => { if (!pending.current) dialog.close(); }}
  />;
}
