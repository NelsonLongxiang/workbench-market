/**
 * #1108 第一步：把宿主里的路由贡献整理成 App.tsx 要渲染的几段。纯数据、零 React，Node 单测直接加载。
 *
 * - 内置页只放行清单里登记过的（插件 ID、路径、布局都对得上）：运行时往宿主里多登记什么，也长不出内置路由；
 * - 顺序沿用原写法：生命周期页及之前的内置页 → 扩展页 → 其余内置页，`*` 兜底由 App.tsx 自己写在最后；
 * - 扩展按「一个扩展就是一个插件」登记：有一条登不进去（和内置页或别的扩展同名、越界路径），这个扩展的路由整批撤掉，别的照常。
 */
import { BUILT_IN_ROUTE_MANIFEST, type ShellRouteLayout } from './route-manifest.ts';
import type { ShellHost, ShellRouteContribution } from './shell-registry.ts';

const LIFECYCLE_PLUGIN_ID = 'wm.page.lifecycle';

function builtInRoutes(routes: readonly ShellRouteContribution[], layout: ShellRouteLayout): readonly ShellRouteContribution[] {
  return Object.freeze(routes.filter((route) => route.source === 'built-in' && !route.fallback && route.layout === layout
    && BUILT_IN_ROUTE_MANIFEST.some((known) => known.pluginId === route.id && known.path === route.path && known.layout === route.layout)));
}

export function framelessUseRoutes(routes: readonly ShellRouteContribution[]): readonly ShellRouteContribution[] {
  return builtInRoutes(routes, 'frameless-use');
}

export function shellRoutesBeforeExtensions(routes: readonly ShellRouteContribution[]): readonly ShellRouteContribution[] {
  const shell = builtInRoutes(routes, 'shell');
  const lifecycle = shell.findIndex((route) => route.id === LIFECYCLE_PLUGIN_ID);
  return lifecycle >= 0 ? Object.freeze(shell.slice(0, lifecycle + 1)) : shell;
}

export function shellRoutesAfterExtensions(routes: readonly ShellRouteContribution[]): readonly ShellRouteContribution[] {
  const shell = builtInRoutes(routes, 'shell');
  const lifecycle = shell.findIndex((route) => route.id === LIFECYCLE_PLUGIN_ID);
  return Object.freeze(lifecycle >= 0 ? shell.slice(lifecycle + 1) : []);
}

export interface ExtensionWithRoutes {
  readonly name: string;
  readonly routes?: readonly { readonly path: string }[];
}

export interface RejectedExtension {
  readonly name: string;
  readonly reason: string;
}

/** 把构建期扩展的路由登记进宿主；返回没登进去的扩展和原因，不抛错（一个扩展写错不能让整个市场白屏）。 */
export function registerExtensions(host: ShellHost, extensions: readonly ExtensionWithRoutes[]): readonly RejectedExtension[] {
  const rejected: RejectedExtension[] = [];
  for (const extension of extensions) {
    try {
      host.registerExtensionRoutes((extension.routes ?? []).map((route) => ({ extensionName: extension.name, path: route.path })));
    } catch (error) {
      rejected.push({ name: extension.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return rejected;
}

/** 渲染侧的扩展路由只留宿主收下的那些（元素仍由 App.tsx 按原对象绑定）。 */
export function acceptedExtensionRoutes<T extends { readonly hostId: string }>(candidates: readonly T[], routes: readonly ShellRouteContribution[]): readonly T[] {
  return candidates.filter((candidate) => routes.some((route) => route.source === 'extension' && route.id === candidate.hostId));
}
