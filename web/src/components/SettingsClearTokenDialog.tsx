import { useEffect } from 'react';
import { App } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface SettingsClearTokenParams {
  confirm: () => Promise<void>;
}

export default function SettingsClearTokenDialog({ state, dialog }: {
  state: DialogState<SettingsClearTokenParams>;
  dialog: RegisteredDialog<SettingsClearTokenParams>;
}) {
  const { modal } = App.useApp();
  const { open, params } = state;
  const { close } = dialog;
  useEffect(() => {
    if (!open || !params) return;
    let active = true;
    const confirmation = modal.confirm({
      title: '清除口令？',
      closable: true,
      content: '控制面将回到休眠（需重新设置才能用绑定/MCP 会话）',
      okButtonProps: { danger: true, 'data-testid': 'settings-clear-token-submit' },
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
