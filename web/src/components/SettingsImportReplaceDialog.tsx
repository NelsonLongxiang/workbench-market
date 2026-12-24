import { useEffect } from 'react';
import { App } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface SettingsImportReplaceParams {
  count: number;
  confirm: () => Promise<void>;
}

export default function SettingsImportReplaceDialog({ state, dialog }: {
  state: DialogState<SettingsImportReplaceParams>;
  dialog: RegisteredDialog<SettingsImportReplaceParams>;
}) {
  const { modal } = App.useApp();
  const { open, params } = state;
  const { close } = dialog;
  useEffect(() => {
    if (!open || !params) return;
    let active = true;
    const confirmation = modal.confirm({
      title: '替换模式将清空现有工作台与自定义类型',
      closable: true,
      content: `将导入 ${params.count} 个工作台，此操作不可撤销。确认继续？`,
      okButtonProps: { danger: true, 'data-testid': 'settings-import-replace-submit' },
      onOk: params.confirm,
      afterClose: () => { if (active) close(); },
    });
    return () => {
      active = false;
      confirmation.destroy();
    };
  }, [open, params, close, modal]);
  return null;
}
