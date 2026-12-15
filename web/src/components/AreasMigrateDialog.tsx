import { useLayoutEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface AreasMigrateParams {
  onConfirm: () => Promise<void>;
}

function MigrateConfirmation({ onConfirm, close }: AreasMigrateParams & { close: () => void }) {
  const active = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      if (active.current) close();
    }
  };

  return <Modal open title="把部门迁成领域？" closable={false} maskClosable={false}
    keyboard={!busy} confirmLoading={busy} okText="迁移" cancelText="再想想"
    okButtonProps={{ 'data-testid': 'areas-migrate-submit' }} cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }} onOk={confirm}>
    每个部门建一个同标识、同名字的领域；部门有负责人的，替他起草一条领域负责人授予，等你放行。跑几次结果都一样，旧部门原样留着。
  </Modal>;
}

export default function AreasMigrateDialog({ state, dialog }: {
  state: DialogState<AreasMigrateParams>;
  dialog: RegisteredDialog<AreasMigrateParams>;
}) {
  return state.open && state.params ? <MigrateConfirmation {...state.params} close={dialog.close} /> : null;
}
