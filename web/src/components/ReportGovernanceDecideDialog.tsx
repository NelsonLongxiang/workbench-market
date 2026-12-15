import { useLayoutEffect, useRef, useState } from 'react';
import { Modal, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface ReportGovernanceDecideParams {
  proposalKey: string;
  title: string;
  okText: string;
  danger?: boolean;
  summary: string;
  onConfirm: () => Promise<void>;
}

function DecideConfirmation({
  title,
  okText,
  danger,
  summary,
  onConfirm,
  close,
}: ReportGovernanceDecideParams & { close: () => void }) {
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
    cancelText="取消"
    confirmLoading={busy}
    okButtonProps={{ ...(danger ? { danger: true } : {}), 'data-testid': 'report-gov-decide-submit' }}
    cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }}
    onOk={() => void submit()}
  >
    <Typography.Paragraph className="wm-wrap-any">{summary}</Typography.Paragraph>
  </Modal>;
}

export default function ReportGovernanceDecideDialog({ state, dialog }: {
  state: DialogState<ReportGovernanceDecideParams>;
  dialog: RegisteredDialog<ReportGovernanceDecideParams>;
}) {
  if (!state.open || !state.params) return null;
  return <DecideConfirmation key={state.params.proposalKey} {...state.params} close={dialog.close} />;
}
