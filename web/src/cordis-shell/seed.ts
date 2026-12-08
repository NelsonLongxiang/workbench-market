/**
 * #1108 U3b：首屏用的宿主，内置路由和两个布局插件当场登记好（不能等任何异步，深链会落进兜底路由）。
 * 同时交出「撤销这些登记」的办法：自检通过后由 Cordis 根接手它们的生命周期，宿主本身不换，页面不重渲染。
 */
import { createShellHost, type ShellHost } from './shell-registry.ts';
import { registerBuiltInLayouts } from './layout-plan.ts';
import type { ShellContribution } from './cordis-root.ts';

export interface SeededShellHost {
  readonly host: ShellHost;
  /** 已经登记好的东西，写成 Cordis 根要的形式：交给它就是交出撤销函数，不重复登记 */
  readonly handover: readonly ShellContribution[];
}

export function createSeededShellHost(generation = 0): SeededShellHost {
  const host = createShellHost(generation);
  const disposers = [host.registerBuiltInRoutes(), registerBuiltInLayouts(host)];
  return { host, handover: Object.freeze(disposers.map((dispose) => () => dispose)) };
}
