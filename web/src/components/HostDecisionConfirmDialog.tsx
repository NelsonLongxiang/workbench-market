import { useLayoutEffect, useRef, useState } from 'react';
import { Modal, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface HostDecisionConfirmParams {
  ownerId: string;
  confirmKey: string;
  choice: string;
  warning: string;
  onConfirm: () => Promise<void>;
}

function ConfirmModal({
  choice,
  warning,
  onConfirm,
  close,
}: HostDecisionConfirmParams & { close: () => void }) {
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

  return <Modal
    open
    title={`确定选「${choice}」？`}
    closable={false}
    maskClosable={false}
    keyboard={!busy}
    okText="确认"
    cancelText="再想想"
    confirmLoading={busy}
    okButtonProps={{ 'data-testid': 'host-decision-confirm-submit' }}
    cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }}
    onOk={() => void submit()}
  >
    <Typography.Paragraph className="wm-wrap-any">{warning}</Typography.Paragraph>
  </Modal>;
}

export default function HostDecisionConfirmDialog({ state, dialog }: {
  state: DialogState<HostDecisionConfirmParams>;
  dialog: RegisteredDialog<HostDecisionConfirmParams>;
}) {
  if (!state.open || !state.params) return null;
  return <ConfirmModal key={state.params.confirmKey} {...state.params} close={dialog.close} />;
}
