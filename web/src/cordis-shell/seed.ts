/**
 * #1108 U3b：首屏用的宿主，内置路由和两个布局插件当场登记好（不能等任何异步，深链会落进兜底路由）。
 * 同时交出「撤销这些登记」的办法：自检通过后由 Cordis 根接手它们的生命周期，宿主本身不换，页面不重渲染。
 */
import { createShellHost, extensionRouteId, type ShellDispose, type ShellExtensionRouteLike, type ShellHost } from './shell-registry.ts';
import { registerBuiltInLayouts } from './layout-plan.ts';
import { registerBuiltinDialogs, type RegisteredDialog } from './dialog-plan.ts';
import { bindDialogHandles } from './dialog-components.ts';
import { BUILT_IN_ROUTE_MANIFEST } from './route-manifest.ts';
import { ROUTE_GROUPS, routeSegments } from './route-groups.ts';
import type { ShellContribution, ShellGroup } from './cordis-root.ts';

/** 构建期扩展路由合成的那一组 */
export const EXTENSION_GROUP = 'wm.group.extensions';

export interface RejectedExtensionRoute extends ShellExtensionRouteLike {
  readonly reason: string;
}

export interface SeededShellHost {
  readonly host: ShellHost;
  /** 已登记的内置对话框（按 id）：页面用它的 open 开对话框 */
  readonly dialogs: ReadonlyMap<string, RegisteredDialog<unknown>>;
  /** 组外已经登记好的东西，写成 Cordis 根要的形式：交给它就是交出撤销函数，不重复登记 */
  readonly handover: readonly ShellContribution[];
  /** 各组已经登记好的路由，同样只交出撤销函数；每组由自己的插件接手 */
  readonly groups: readonly ShellGroup[];
  /** 归宿主的扩展路由 ID */
  readonly extensionRouteIds: ReadonlySet<string>;
  /** 宿主不收的扩展路由（不归宿主，渲染照旧） */
  readonly rejectedExtensionRoutes: readonly RejectedExtensionRoute[];
  /** 首屏渲染和自检接手之前，把构建期扩展的路由登记进来，自成一组（同步） */
  readonly addExtensionRoutes: (extensions: readonly ShellExtensionRouteLike[]) => void;
}

export function createSeededShellHost(generation = 0, dialogIds: Iterable<string> = []): SeededShellHost {
  const host = createShellHost(generation);
  const handover: ShellContribution[] = [];
  const groups: ShellGroup[] = [];
  const handOver = (dispose: ShellDispose): ShellContribution => () => dispose;
  // 按清单原顺序一段一段登记，路由表和不分组时逐条相同
  for (const segment of routeSegments(BUILT_IN_ROUTE_MANIFEST, ROUTE_GROUPS)) {
    const contribution = handOver(host.registerBuiltInRoutes(segment.entries));
    if (segment.group) groups.push(Object.freeze({ name: segment.group, contribution }));
    else handover.push(contribution);
  }
  handover.push(handOver(registerBuiltInLayouts(host)));
  // #1108 对话框试点：内置对话框插件和布局插件一样当场登记好，页面首屏就要能开；句柄交给页面开、关
  const dialogs = registerBuiltinDialogs(host, dialogIds);
  bindDialogHandles(host, dialogs.dialogs);
  handover.push(handOver(dialogs.dispose));
  const extensionRouteIds = new Set<string>();
  const rejected: RejectedExtensionRoute[] = [];
  const releases: ShellDispose[] = [];
  const addExtensionRoutes = (extensions: readonly ShellExtensionRouteLike[]): void => {
    const had = releases.length;
    // 一条一条登记：某一条宿主不收，别的照常进；首屏不能因为扩展写错一条就起不来
    for (const { extensionName, path } of extensions) {
      const id = extensionRouteId(extensionName, path);
      try {
        const release = host.registerExtensionRoutes([{ extensionName, path }]);
        // 全景页特例宿主不登记（由内置页承载），不算归它
        if (!host.getRoutes().some((route) => route.id === id)) continue;
        extensionRouteIds.add(id);
        releases.push(release);
      } catch (error) {
        // 同一扩展把一条路径写两遍：第一条已经归宿主了，不算不收
        if (!extensionRouteIds.has(id)) rejected.push({ extensionName, path, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    if (had === 0 && releases.length > 0) {
      groups.push(Object.freeze({ name: EXTENSION_GROUP, contribution: handOver(() => { for (const release of [...releases].reverse()) release(); }) }));
    }
  };
  return { host, dialogs: dialogs.dialogs, handover, groups, extensionRouteIds, rejectedExtensionRoutes: rejected, addExtensionRoutes };
}
