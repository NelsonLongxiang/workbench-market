/**
 * #1108 第一步薄 React 桥接上下文：
 * - 单根单 Context，不新增 DOM 节点、不改 CSS/视觉、不引入第二套路由器；
 * - 将市场现有 `sessionGeneration` 同步到 `ShellHost`，身份切换时自动重置非持久化呈现 store；
 * - 使用 React 18 `useSyncExternalStore` 订阅路由/插槽快照，StrictMode 双挂载零泄漏。
 */
import React from 'react';
import { createShellHost, type ShellHost, type ShellRouteContribution, type ShellSlotContribution } from './shell-registry';
import { LAYOUT_SLOT_ID, registerBuiltInLayouts, selectLayoutPlugin, type LayoutPayload, type LayoutSelection } from './layout-plan';
import { extensionRouteShown } from './route-plan';
import { dialogHandlesOf } from './dialog-components.ts';
import { CLOSED, type DialogState, type RegisteredDialog } from './dialog-plan';

const ShellHostContext = React.createContext<ShellHost | null>(null);

export interface ShellHostProviderProps {
  /** 可选外部注入宿主实例（测试或后续真实 Cordis 根桥接用），路由由注入方在传入前登记好；缺省按组件生命周期持有单实例 */
  readonly host?: ShellHost;
  /** 市场身份世代（sessionGeneration），变化时自动清空所有已登记的非持久化呈现 store */
  readonly generation: number;
  readonly children: React.ReactNode;
}

export function ShellHostProvider({ host: externalHost, generation, children }: ShellHostProviderProps) {
  const internalRef = React.useRef<ShellHost | null>(null);
  if (!externalHost && !internalRef.current) {
    const created = createShellHost(generation);
    // 建出来时就登记，不能等 effect：按宿主渲染的 <Routes> 首屏若取到空表，深链会落进 `*` 兜底被带回首页。
    // 宿主归本组件实例所有，只存路由数据、没有外部监听或定时器，随实例一起回收。
    created.registerBuiltInRoutes();
    // 两个布局插件和内置路由一起登记：App.tsx 按路由的 layout 选布局，首屏就要取得到。
    registerBuiltInLayouts(created);
    internalRef.current = created;
  }
  const activeHost = externalHost ?? internalRef.current!;

  React.useEffect(() => {
    activeHost.setGeneration(generation);
  }, [activeHost, generation]);

  return <ShellHostContext.Provider value={activeHost}>{children}</ShellHostContext.Provider>;
}

export function useShellHost(): ShellHost {
  const host = React.useContext(ShellHostContext);
  if (!host) throw new Error('useShellHost must be used within <ShellHostProvider>');
  return host;
}

export function useShellRoutes(): readonly ShellRouteContribution[] {
  const host = useShellHost();
  return React.useSyncExternalStore(host.subscribe, host.getRoutes, host.getRoutes);
}

/** 构建期扩展的某条路由现在该不该渲染（route-plan.ts 的 extensionRouteShown），跟着宿主的路由表变。 */
export function useShellExtensionShown(owned: ReadonlySet<string>): (extensionName: string, path: string) => boolean {
  const routes = useShellRoutes();
  return React.useMemo(() => extensionRouteShown(routes, owned), [routes, owned]);
}

/** 一个已登记的对话框：现在的状态（开/关、参数）和开、关它的动作。没登记的对话框恒为关闭、开不了（不抛）。 */
export function useDialog<P>(dialogId: string): { readonly open: boolean; readonly params: P | null; readonly show: (params: P) => void; readonly close: () => void; readonly update: (params: P) => void } {
  const host = useShellHost();
  const dialog = React.useMemo(() => dialogHandlesOf(host).find((h) => h.dialogId === dialogId) as RegisteredDialog<P> | undefined, [host, dialogId]);
  const state = React.useSyncExternalStore(
    (listener: () => void) => dialog?.subscribe(listener) ?? (() => {}),
    () => dialog?.getSnapshot() ?? CLOSED,
    () => dialog?.getSnapshot() ?? CLOSED,
  ) as DialogState<P>;
  return React.useMemo(() => dialog
    ? { open: state.open, params: state.params, show: dialog.open, close: dialog.close, update: dialog.update }
    : { open: false, params: null, show: () => {}, close: () => {}, update: () => {} }, [dialog, state]);
}

/** 这个路径该用哪个布局插件：按宿主里登记的路由和布局插件选（layout-plan.ts）。App.tsx 只经这个钩子取，不再自己订阅路由。 */
export function useShellLayout(pathname: string): LayoutSelection {
  const routes = useShellRoutes();
  const slots = useShellSlots<LayoutPayload>(LAYOUT_SLOT_ID);
  return selectLayoutPlugin(pathname, routes, slots);
}

export function useShellSlots<T = unknown>(slotId: string): readonly ShellSlotContribution<T>[] {
  const host = useShellHost();
  const get = React.useCallback(() => host.getSlots<T>(slotId), [host, slotId]);
  return React.useSyncExternalStore(host.subscribe, get, get);
}
