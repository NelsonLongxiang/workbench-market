import { useLayoutEffect, useRef, useState } from 'react';
import { App, Modal } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan.ts';
import { api } from '../../api';

/** #1108 片 D：「删除工作台」确认框的参数。只带要删的那一个工作台。 */
export type WorkbenchDeleteParams = { workbench: { id: number; name: string }; onDeleted: () => void };

/**
 * 管理工作台表格「更多操作 → 删除」的确认框（wm.dialog: workbench-delete）。
 * 迁自 Market.tsx 里经 RowActions 的 modal.confirm。行为保持：
 * 危险按钮；请求中不可关闭、不可重复提交；成功提示并刷新列表；失败就地提示，框留着。
 */
export function WorkbenchDeleteDialog({ state, dialog }: { state: DialogState<WorkbenchDeleteParams>; dialog: RegisteredDialog<WorkbenchDeleteParams> }) {
  return state.open && state.params ? <DeleteConfirmation {...state.params} close={dialog.close} /> : null;
}

function DeleteConfirmation({ workbench, onDeleted, close }: WorkbenchDeleteParams & { close: () => void }) {
  const { message } = App.useApp();
  const pending = useRef(false);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const submit = async () => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setProblem('');
    let ok = false;
    try {
      await api.deleteWorkbench(workbench.id);
      ok = true;
    } catch (e) {
      if (active.current) setProblem(`删除失败：${(e as Error).message}`);
    } finally { pending.current = false; if (active.current) setBusy(false); }
    if (!ok || !active.current) return;
    message.success('已删除');
    onDeleted();
    close();
  };
  return <Modal open title={`删除工作台「${workbench.name}」？`} width={416} closable={false} maskClosable={false} keyboard={!busy}
    okText="删除" cancelText="取消" confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
    okButtonProps={{ danger: true, 'data-testid': 'workbench-delete-submit' }}
    onCancel={() => { if (!pending.current) close(); }} onOk={() => void submit()}>
    <p data-testid="workbench-delete-note">仅移除注册信息，不影响服务本身</p>
    {problem && <p role="alert" data-testid="workbench-delete-problem">{problem}</p>}
  </Modal>;
}
