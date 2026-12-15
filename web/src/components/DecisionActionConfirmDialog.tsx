import { useLayoutEffect, useRef, useState } from 'react';
import { Modal, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface DecisionActionConfirmParams {
  ownerId: string;
  confirmKey: string;
  title: string;
  description: string;
  okText: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

function ConfirmModal({
  title,
  description,
  okText,
  danger,
  onConfirm,
  close,
}: DecisionActionConfirmParams & { close: () => void }) {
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
    title={title}
    closable={false}
    maskClosable={false}
    keyboard={!busy}
    okText={okText}
    cancelText="再想想"
    confirmLoading={busy}
    okButtonProps={{ ...(danger ? { danger: true } : {}), 'data-testid': 'decision-action-confirm-submit' }}
    cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }}
    onOk={() => void submit()}
  >
    <Typography.Paragraph className="wm-wrap-any">{description}</Typography.Paragraph>
  </Modal>;
}

export default function DecisionActionConfirmDialog({ state, dialog }: {
  state: DialogState<DecisionActionConfirmParams>;
  dialog: RegisteredDialog<DecisionActionConfirmParams>;
}) {
  if (!state.open || !state.params) return null;
  return <ConfirmModal key={state.params.confirmKey} {...state.params} close={dialog.close} />;
}
