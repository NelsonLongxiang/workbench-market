/**
 * #1108 对话框试点（对话框做成 Cordis 客户端插件）：对话框槽，纯数据、零 React，Node 单测直接加载。
 *
 * 做法：页面里只留触发入口；弹窗本体是一个客户端插件 `wm.dialog.<名字>`，登记时向槽 `wm.dialog` 放一条贡献，
 * 外壳的 DialogHost 渲染这个槽。所以谁都能挂对话框，页面不用各自引 Modal。
 *
 * 不变式：
 * - 一个对话框 id 在槽里只能有一条贡献（重复登记抛错，和外壳其它槽一致）；
 * - 「开/关」和参数放在宿主的非持久化呈现 store 里（`wm.dialog.<id>.state`）：身份世代切换时宿主调 reset，
 *   对话框随之关闭——换了登录的人之后不会还开着上一个人的对话框；
 * - 本文件不碰 React、DOM、localStorage 和市场 API。
 */
import type { ShellDispose, ShellHost, ShellPresentationStore } from './shell-registry.ts';

export const DIALOG_SLOT_ID = 'wm.dialog';

/** 槽里每条贡献：一个对话框插件。承载它的组件在 dialog-components.tsx 里按 id 绑定（与内置页面插件同一个做法）。 */
export interface DialogPluginPayload {
  readonly dialogId: string;
}

/** 对话框当前的状态：开不开、带的参数。关闭时 params 保留上次那份（关着的弹窗不读它），reset 回到 null。 */
export interface DialogState<P = unknown> {
  readonly open: boolean;
  readonly params: P | null;
}
export const CLOSED: DialogState<never> = Object.freeze({ open: false, params: null });

export const dialogStoreId = (dialogId: string): string => `wm.dialog.${dialogId}.state`;
const DIALOG_ID = /^[a-z][a-z0-9-]{0,47}$/;

export const BUILTIN_DIALOGS: readonly string[] = Object.freeze(['bench-rename', 'bench-link', 'cockpit-views', 'dataset-describe', 'dataset-restore-snapshot', 'dataset-lifecycle', 'dataset-drop', 'type-editor', 'mcp-responsibility']);
/** 一个已登记的对话框：给页面用的 open / close / subscribe / getSnapshot，加上撤销登记的办法。 */
export interface RegisteredDialog<P> {
  readonly dialogId: string;
  readonly open: (params: P) => void;
  readonly close: () => void;
  readonly update: (params: P) => void;
  readonly getSnapshot: () => DialogState<P>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: ShellDispose;
}

/** 对话框的呈现 store：非持久化、同步通知。reset（身份世代切换）回到关闭。 */
export function createDialogStore<P>(initial: DialogState<P> = CLOSED): ShellPresentationStore<DialogState<P>> {
  let state = initial;
  const listeners = new Set<() => void>();
  const emit = () => { for (const l of [...listeners]) l(); };
  return {
    getSnapshot: () => state,
    setState: (next) => {
      const value = typeof next === 'function' ? (next as (prev: DialogState<P>) => DialogState<P>)(state) : next;
      if (value === state) return;
      state = value;
      emit();
    },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    reset: () => { if (state === CLOSED) return; state = CLOSED as DialogState<P>; emit(); },
    listenerCount: () => listeners.size,
  };
}

/** 开对话框（带参数）和关对话框。关闭保留参数：收起动画期间弹窗还在读它。 */
export function dialogActions<P>(store: ShellPresentationStore<DialogState<P>>): { open: (params: P) => void; close: () => void; update: (params: P) => void } {
  return {
    open: (params) => store.setState({ open: true, params }),
    // 开着的时候换参数：交给对话框的是页面上最新的东西；关着的时候不碰（下次 open 会重新给）
    update: (params) => store.setState((prev) => (prev.open && prev.params !== params ? { open: true, params } : prev)),
    close: () => store.setState((prev) => (prev.open ? { open: false, params: prev.params } : prev)),
  };
}

/**
 * 把一个对话框插件登记进宿主：槽里一条贡献 + 一个呈现 store。登记失败时撤掉已登记的那一个再抛，不留半截。
 * 返回的 disposer 幂等，撤掉后对话框关闭、槽里不再有它。
 */
export function registerDialogPlugin<P>(host: Pick<ShellHost, 'registerSlot' | 'registerStore'>, dialogId: string, initial: DialogState<P> = CLOSED): RegisteredDialog<P> {
  if (!DIALOG_ID.test(dialogId)) throw new Error(`对话框标识不对：${dialogId}（小写字母开头，字母、数字、连字符）`);
  const store = createDialogStore(initial);
  const slotDispose = host.registerSlot<DialogPluginPayload>(DIALOG_SLOT_ID, { id: `wm.dialog.${dialogId}`, payload: Object.freeze({ dialogId }) });
  let storeDispose: ShellDispose;
  try {
    storeDispose = host.registerStore<DialogState<P>>(dialogStoreId(dialogId), store);
  } catch (err) {
    slotDispose();
    throw err;
  }
  let disposed = false;
  const actions = dialogActions(store);
  const live = <T,>(fn: () => T): (() => T) => () => { if (!disposed) return fn(); return undefined as T; };
  return {
    dialogId,
    // 撤销登记之后这个句柄就不作数了：开着的一个已经关掉（store 也撤了），再 open/close 都不做事、不通知
    open: (params) => live(() => actions.open(params))(),
    close: () => live(actions.close)(),
    update: (params) => live(() => actions.update(params))(),
    getSnapshot: () => (disposed ? CLOSED : store.getSnapshot()) as DialogState<P>,
    subscribe: (listener) => (disposed ? () => {} : store.subscribe(listener)),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      actions.close();
      storeDispose();
      slotDispose();
    },
  };
}

/** 把清单里的内置对话框登记进宿主，交出每个对话框的句柄。登记失败时撤掉已登记的再抛，不留半截。 */
export function registerBuiltinDialogs(host: Pick<ShellHost, 'registerSlot' | 'registerStore'>): {
  readonly dialogs: ReadonlyMap<string, RegisteredDialog<unknown>>;
  readonly dispose: ShellDispose;
} {
  const dialogs = new Map<string, RegisteredDialog<unknown>>();
  try {
    for (const id of BUILTIN_DIALOGS) dialogs.set(id, registerDialogPlugin<unknown>(host, id));
  } catch (err) {
    for (const dialog of [...dialogs.values()].reverse()) dialog.dispose();
    throw err;
  }
  let disposed = false;
  return {
    dialogs,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const dialog of [...dialogs.values()].reverse()) dialog.dispose();
      dialogs.clear();
    },
  };
}
