/**
 * #1108 U3b：首屏用的宿主，内置路由和两个布局插件当场登记好（不能等任何异步，深链会落进兜底路由）。
 * 同时交出「撤销这些登记」的办法：自检通过后由 Cordis 根接手它们的生命周期，宿主本身不换，页面不重渲染。
 */
import { createShellHost, type ShellDispose, type ShellHost } from './shell-registry.ts';
import { registerBuiltInLayouts } from './layout-plan.ts';
import { BUILT_IN_ROUTE_MANIFEST } from './route-manifest.ts';
import { ROUTE_GROUPS, routeSegments } from './route-groups.ts';
import type { ShellContribution, ShellGroup } from './cordis-root.ts';

export interface SeededShellHost {
  readonly host: ShellHost;
  /** 组外已经登记好的东西，写成 Cordis 根要的形式：交给它就是交出撤销函数，不重复登记 */
  readonly handover: readonly ShellContribution[];
  /** 各组已经登记好的路由，同样只交出撤销函数；每组由自己的插件接手 */
  readonly groups: readonly ShellGroup[];
}

export function createSeededShellHost(generation = 0): SeededShellHost {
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
  return { host, handover: Object.freeze(handover), groups: Object.freeze(groups) };
}
