/**
 * #1108 对话框试点：外壳里渲染对话框槽 `wm.dialog` 的宿主。槽里有几条贡献就画几个对话框，
 * 各自订阅自己的状态（开/关、参数）；关闭时组件仍挂着（antd 的收起动画要在），但不占任何位置。
 * 与内置页面同一个做法：槽里只有数据，组件在这里按对话框 id 绑定。
 *
 * 句柄只从 dialog-components.ts 这一张表读（seed 登记内置对话框时写进的就是它），这里不另留表：
 * 两张表各写各读，就会出现「有 store 更新、没有 DialogSlot 渲染」（#1502 评审指出的打不开）。
 */
import React from 'react';
import { Modal, Spin } from 'antd';
import { useShellHost, useShellSlots } from './ShellContext.tsx';
import { CLOSED, DIALOG_SLOT_ID, type DialogPluginPayload, type RegisteredDialog } from './dialog-plan.ts';
import { resolveDialogs } from './dialog-components.ts';
import { builtinDialogLoaders, type DialogComponent } from './builtin-dialogs.ts';

const DialogLoadError: DialogComponent = ({ state, dialog }) => (
  <Modal open={state.open} title="对话框加载失败" footer={null} onCancel={dialog.close}>
    请检查网络，或刷新页面获取当前版本。
  </Modal>
);

// 快速命中时不闪动。网络卡住时可直接取消，资源到达后仍保持关闭。
function LoadingDialog({ close }: { close: () => void }) {
  const [show, setShow] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setShow(true), 350);
    return () => window.clearTimeout(timer);
  }, []);
  return show ? <Modal open title="正在加载对话框" onCancel={close} footer={null}><Spin /></Modal> : null;
}

function DialogSlot({ dialog }: { readonly dialog: RegisteredDialog<unknown> }) {
  const state = React.useSyncExternalStore(dialog.subscribe, dialog.getSnapshot, dialog.getSnapshot);
  const load = builtinDialogLoaders.get(dialog.dialogId);
  const Component = React.useMemo(() => load && React.lazy(async () => ({
    default: await load().catch(() => DialogLoadError),
  })), [load]);
  // 初始和身份重置时都用 CLOSED。普通关闭保留参数，让已打开的弹窗完成收起动画。
  if (!Component || state === CLOSED) return null;
  return <React.Suspense fallback={state.open && <LoadingDialog close={dialog.close} />}>
    <Component state={state} dialog={dialog} />
  </React.Suspense>;
}

/** 画已登记的全部对话框。放在外壳布局里，和页面同级。 */
export default function DialogHost() {
  const host = useShellHost();
  const contributions = useShellSlots<DialogPluginPayload>(DIALOG_SLOT_ID);
  // 以槽为准：槽里还有的贡献才画（撤销登记后不再渲染）
  const live = resolveDialogs(host, contributions);
  return <>{live.map((dialog) => <DialogSlot key={dialog.dialogId} dialog={dialog} />)}</>;
}
