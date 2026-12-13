/**
 * #1108 对话框试点：对话框句柄的登记处（宿主 → 它的对话框句柄），纯数据、零 React。
 * DialogHost 按 id 取句柄订阅状态；seed 在登记内置对话框时绑进来。宿主是单例，用 WeakMap 不留引用。
 */
import type { RegisteredDialog } from './dialog-plan.ts';

const HANDLES = new WeakMap<object, readonly RegisteredDialog<unknown>[]>();

export function bindDialogHandles(host: object, dialogs: ReadonlyMap<string, RegisteredDialog<unknown>>): void {
  HANDLES.set(host, [...dialogs.values()]);
}

export function dialogHandlesOf(host: object): readonly RegisteredDialog<unknown>[] {
  return HANDLES.get(host) ?? [];
}
