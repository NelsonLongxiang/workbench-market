/**
 * #1108 对话框试点：外壳里渲染对话框槽 `wm.dialog` 的宿主。槽里有几条贡献就画几个对话框，
 * 各自订阅自己的状态（开/关、参数）；关闭时组件仍挂着（antd 的收起动画要在），但不占任何位置。
 * 与内置页面同一个做法：槽里只有数据，组件在这里按对话框 id 绑定。
 *
 * 句柄只从 dialog-components.ts 这一张表读（seed 登记内置对话框时写进的就是它），这里不另留表：
 * 两张表各写各读，就会出现「有 store 更新、没有 DialogSlot 渲染」（#1502 评审指出的打不开）。
 */
import React from 'react';
import { useShellHost, useShellSlots } from './ShellContext.tsx';
import { DIALOG_SLOT_ID, type DialogPluginPayload, type DialogState, type RegisteredDialog } from './dialog-plan.ts';
import { resolveDialogs } from './dialog-components.ts';
import BenchRenameDialog from '../pages/BenchRenameDialog.tsx';

import { DatasetDescribeDialog, DatasetRestoreSnapshotDialog, DatasetLifecycleDialog, DatasetDropDialog } from '../pages/BenchDatasets.tsx';
import BenchLinkDialog from '../pages/BenchLinkDialog.tsx';
import CockpitViewsDialog from '../components/cockpit/BenchViewManage.tsx';
import { McpResponsibilityDialog } from '../pages/McpGateways.tsx';

import { TypeDialog } from '../pages/Types.tsx';

export type DialogComponent = React.ComponentType<{ readonly state: DialogState<unknown>; readonly dialog: RegisteredDialog<unknown> }>;

/** 对话框 id → 组件。清单在 dialog-plan.ts 的 BUILTIN_DIALOGS，两边要对得上（单测核）。 */
export const DIALOG_COMPONENTS: Readonly<Record<string, DialogComponent>> = Object.freeze({
  'bench-rename': BenchRenameDialog as DialogComponent,
  'bench-link': BenchLinkDialog as DialogComponent,
  'cockpit-views': CockpitViewsDialog as DialogComponent,
  'dataset-describe': DatasetDescribeDialog as DialogComponent,
  'dataset-drop': DatasetDropDialog as DialogComponent,
  'dataset-restore-snapshot': DatasetRestoreSnapshotDialog as DialogComponent,
  'type-editor': TypeDialog as DialogComponent,
  'dataset-lifecycle': DatasetLifecycleDialog as DialogComponent,
  'mcp-responsibility': McpResponsibilityDialog as DialogComponent,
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
  const contributions = useShellSlots<DialogPluginPayload>(DIALOG_SLOT_ID);
  // 以槽为准：槽里还有的贡献才画（撤销登记后不再渲染）
  const live = resolveDialogs(host, contributions);
  return <>{live.map((dialog) => <DialogSlot key={dialog.dialogId} dialog={dialog} />)}</>;
}
