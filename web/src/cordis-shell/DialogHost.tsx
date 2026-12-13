/**
 * #1108 对话框试点：外壳里渲染对话框槽 `wm.dialog` 的宿主。槽里有几条贡献就画几个对话框，
 * 各自订阅自己的状态（开/关、参数）；关闭时组件仍挂着（antd 的收起动画要在），但不占任何位置。
 * 与内置页面同一个做法：槽里只有数据，组件在这里按对话框 id 绑定。状态从对话框句柄读（dialog-plan 的
 * RegisteredDialog），不另开宿主的读口：宿主只管登记和世代重置。
 */
import React from 'react';
import { useShellHost, useShellSlots } from './ShellContext.tsx';
import { DIALOG_SLOT_ID, type DialogPluginPayload, type DialogState, type RegisteredDialog } from './dialog-plan.ts';
import BenchRenameDialog from '../pages/BenchRenameDialog.tsx';

export type DialogComponent = React.ComponentType<{ readonly state: DialogState<unknown>; readonly dialog: RegisteredDialog<unknown> }>;

/** 对话框 id → 组件。清单在 dialog-plan.ts 的 BUILTIN_DIALOGS，两边要对得上（单测核）。 */
export const DIALOG_COMPONENTS: Readonly<Record<string, DialogComponent>> = Object.freeze({
  'bench-rename': BenchRenameDialog as DialogComponent,
});

function DialogSlot({ dialog }: { readonly dialog: RegisteredDialog<unknown> }) {
  const state = React.useSyncExternalStore(dialog.subscribe, dialog.getSnapshot, dialog.getSnapshot);
  const Component = DIALOG_COMPONENTS[dialog.dialogId];
  if (!Component) return null;
  return <Component state={state} dialog={dialog} />;
}

/** 画已登记的全部对话框。放在外壳布局里，和页面同级。 */
export default function DialogHost() {
  const host = useShellHost();
  const handles = React.useMemo(() => DIALOG_HANDLES.get(host) ?? [], [host]);
  const ids = useShellSlots<DialogPluginPayload>(DIALOG_SLOT_ID);
  // 以槽为准：槽里还有的贡献才画（撤销登记后不再渲染）；句柄按 id 取
  const live = ids.map((c) => handles.find((h) => h.dialogId === c.payload.dialogId)).filter((h): h is RegisteredDialog<unknown> => !!h);
  return <>{live.map((dialog) => <DialogSlot key={dialog.dialogId} dialog={dialog} />)}</>;
}

/** 宿主 → 它的对话框句柄。seed 登记时登记进来（宿主是单例，映射很小；宿主销毁时随之不再被引用）。 */
const DIALOG_HANDLES = new WeakMap<object, readonly RegisteredDialog<unknown>[]>();
export function bindDialogHandles(host: object, dialogs: ReadonlyMap<string, RegisteredDialog<unknown>>): void {
  DIALOG_HANDLES.set(host, [...dialogs.values()]);
}