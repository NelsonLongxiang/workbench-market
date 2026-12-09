/**
 * #1108 第一步：把宿主里的路由贡献整理成 App.tsx 要渲染的几段。纯数据、零 React，Node 单测直接加载。
 *
 * - 内置页只放行清单里登记过的（插件 ID、路径、布局都对得上）：运行时往宿主里多登记什么，也长不出内置路由；
 * - 顺序沿用原写法：生命周期页及之前的内置页 → 扩展页 → 其余内置页，`*` 兜底由 App.tsx 自己写在最后；
 * - 扩展页的组件和先后顺序仍由 App.tsx 写；宿主只管它们的登记和释放（extensionRouteShown）。和内置页同名时谁生效
 *   由上面的先后顺序决定，这里只负责把它指出来。
 */
import { BUILT_IN_ROUTE_MANIFEST, type ShellRouteLayout } from './route-manifest.ts';
import { extensionRouteId, type ShellRouteContribution } from './shell-registry.ts';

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

export interface ExtensionRouteOverlap {
  readonly name: string;
  readonly path: string;
  /** 实际生效的一方：react-router 对同名路径取先声明的 */
  readonly winner: 'extension' | 'built-in';
}

/** 参数名不影响匹配，`/work-items/:x` 和 `/work-items/:id` 算同名；相对写法补上开头的斜杠。 */
function matchKey(path: string): string {
  const absolute = path === '*' || path.startsWith('/') ? path : `/${path}`;
  return absolute.replace(/:[A-Za-z0-9_]+/g, ':').replace(/(.)\/+$/, '$1').toLowerCase();
}

/** 找出和内置页同名的扩展路由。只为打警告，不改变渲染；`lifecycle` 是登记在案的特例，不算。 */
export function extensionRouteOverlaps(extensions: readonly { readonly name: string; readonly routes?: readonly { readonly path: string }[] }[]): readonly ExtensionRouteOverlap[] {
  const lifecycle = BUILT_IN_ROUTE_MANIFEST.findIndex((entry) => entry.pluginId === LIFECYCLE_PLUGIN_ID);
  const overlaps: ExtensionRouteOverlap[] = [];
  for (const extension of extensions) {
    for (const route of extension.routes ?? []) {
      const key = matchKey(route.path);
      const index = BUILT_IN_ROUTE_MANIFEST.findIndex((entry) => matchKey(entry.path) === key);
      if (index < 0 || index === lifecycle) continue;
      // 无侧栏分支只渲染内置页；其余内置页里，排在生命周期页之后的（含 `*`）声明在扩展之后，被扩展盖住
      const winner = BUILT_IN_ROUTE_MANIFEST[index].layout === 'shell' && index > lifecycle ? 'extension' : 'built-in';
      overlaps.push({ name: extension.name, path: route.path, winner });
    }
  }
  return overlaps;
}

/**
 * 构建期扩展的某条路由现在该不该渲染：归宿主的（`owned`）跟着宿主走，宿主里撤了就不渲染；不归宿主的（全景页特例、
 * 宿主不收的写法）照旧渲染。
 */
export function extensionRouteShown(hostRoutes: readonly ShellRouteContribution[], owned: ReadonlySet<string>): (extensionName: string, path: string) => boolean {
  const present = new Set(hostRoutes.map((route) => route.id));
  return (extensionName, path) => {
    const id = extensionRouteId(extensionName, path);
    return !owned.has(id) || present.has(id);
  };
}
