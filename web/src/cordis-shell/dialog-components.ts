/**
 * #1108 对话框试点：对话框句柄的登记处（宿主 → 它的对话框句柄），纯数据、零 React。
 * DialogHost 按 id 取句柄订阅状态；seed 在登记内置对话框时绑进来。宿主是单例，用 WeakMap 不留引用。
 */
import type { RegisteredDialog } from './dialog-plan.ts';

/** 槽里的一条贡献（只用到它的对话框 id） */
export interface DialogSlotLike { readonly payload: { readonly dialogId: string } }

const HANDLES = new WeakMap<object, readonly RegisteredDialog<unknown>[]>();

export function bindDialogHandles(host: object, dialogs: ReadonlyMap<string, RegisteredDialog<unknown>>): void {
  HANDLES.set(host, [...dialogs.values()]);
}

export function dialogHandlesOf(host: object): readonly RegisteredDialog<unknown>[] {
  return HANDLES.get(host) ?? [];
}
/**
 * 槽里的贡献 → 该画的对话框句柄：DialogHost 渲染时走的就是这一步（以槽为准，槽里没有的不再画；句柄按 id 从上面那张表取）。
 * 放在这个纯数据模块里，单测能直接调它核「两张表连上了没有」，不用加载 TSX。
 * 解析不到就是「有 store 更新、没有 DialogSlot 渲染」（#1502 评审指出的打不开）。
 */
export function resolveDialogs(host: object, contributions: readonly DialogSlotLike[]): readonly RegisteredDialog<unknown>[] {
  const handles = dialogHandlesOf(host);
  return contributions.map((c) => handles.find((h) => h.dialogId === c.payload.dialogId)).filter((h): h is RegisteredDialog<unknown> => !!h);
}