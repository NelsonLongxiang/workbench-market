import { useLayoutEffect, useRef, useState } from 'react';
import { App, Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan.ts';
import { vaultApi } from '../../vault-api.ts';

/** #1108 片 D：「移入回收站」确认框的参数。只带要移走的那一条。 */
export type VaultEntryTrashParams = { entry: { id: string; title: string }; onTrashed: () => void; onError: (e: unknown) => void };

/**
 * 凭据库主列表「更多操作 → 移入回收站」的确认框（wm.dialog: vault-entry-trash）。
 * 迁自 Vault.tsx 里经 RowActions 的 modal.confirm。行为保持：
 * 危险按钮；请求中不可关闭、不可重复提交；成功提示并刷新列表；失败经页面原有的 onError 统一提示。
 */
export function VaultEntryTrashDialog({ state, dialog }: { state: DialogState<VaultEntryTrashParams>; dialog: RegisteredDialog<VaultEntryTrashParams> }) {
  return state.open && state.params ? <TrashConfirmation {...state.params} close={dialog.close} /> : null;
}

function TrashConfirmation({ entry, onTrashed, onError, close }: VaultEntryTrashParams & { close: () => void }) {
  const { message } = App.useApp();
  const pending = useRef(false);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const submit = async () => {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    let ok = false;
    try {
      await vaultApi.remove(entry.id);
      ok = true;
    } catch (e) {
      if (active.current) onError(e);
    } finally { pending.current = false; if (active.current) setBusy(false); }
    if (!ok || !active.current) return;
    message.success('已移入回收站');
    onTrashed();
    close();
  };
  return <Modal open title={`把「${entry.title}」移入回收站？`} width={416} closable={false} maskClosable={false} keyboard={!busy}
    okText="移入回收站" cancelText="取消" confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
    okButtonProps={{ danger: true, 'data-testid': 'vault-entry-trash-submit' }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()}>
    <p data-testid="vault-entry-trash-note">可在回收站恢复</p>
  </Modal>;
}