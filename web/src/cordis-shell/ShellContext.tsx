/**
 * #1108 第一步薄 React 桥接上下文：
 * - 单根单 Context，不新增 DOM 节点、不改 CSS/视觉、不引入第二套路由器；
 * - 将市场现有 `sessionGeneration` 同步到 `ShellHost`，身份切换时自动重置非持久化呈现 store；
 * - 使用 React 18 `useSyncExternalStore` 订阅路由/插槽快照，StrictMode 双挂载零泄漏。
 */
import React from 'react';
import { createShellHost, type ShellHost, type ShellRouteContribution, type ShellSlotContribution } from './shell-registry';

const ShellHostContext = React.createContext<ShellHost | null>(null);

export interface ShellHostProviderProps {
  /** 可选外部注入宿主实例（测试或后续真实 Cordis 根桥接用）；缺省按组件生命周期持有单实例 */
  readonly host?: ShellHost;
  /** 市场身份世代（sessionGeneration），变化时自动清空所有已登记的非持久化呈现 store */
  readonly generation: number;
  readonly children: React.ReactNode;
}

export function ShellHostProvider({ host: externalHost, generation, children }: ShellHostProviderProps) {
  const internalRef = React.useRef<ShellHost | null>(null);
  if (!externalHost && !internalRef.current) {
    internalRef.current = createShellHost(generation);
  }
  const activeHost = externalHost ?? internalRef.current!;

  React.useEffect(() => {
    activeHost.setGeneration(generation);
  }, [activeHost, generation]);

  React.useEffect(() => {
    const disposeBuiltIn = activeHost.registerBuiltInRoutes();
    return () => {
      disposeBuiltIn();
    };
  }, [activeHost]);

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

export function useShellSlots<T = unknown>(slotId: string): readonly ShellSlotContribution<T>[] {
  const host = useShellHost();
  const get = React.useCallback(() => host.getSlots<T>(slotId), [host, slotId]);
  return React.useSyncExternalStore(host.subscribe, get, get);
}
