/**
 * #1108 第一步片 C：布局插件。纯数据、零 React，Node 单测直接加载。
 *
 * 「页面外面包哪一层」原来写死在 App.tsx 里：路径以 `/use/` 开头就不带侧栏，其余带侧栏。现在改成宿主里的两个布局插件，
 * 由宿主按路由登记的 `layout` 字段选：
 *   - `wm.layout.shell`：带侧栏的外壳；
 *   - `wm.layout.frameless-use`：无侧栏（嵌入使用页占满整屏）。
 * 宿主里只登记数据（槽 `wm.layout` 里的两条贡献），组件绑定在 App.tsx 里，和内置页面插件同一个做法。
 *
 * 零差异：取不到路由命中的路径，沿用原规则（`/use/` 开头是无侧栏，其余是带侧栏）；路径匹配大小写敏感，和原来的
 * `startsWith('/use/')` 一致。单测对大量路径核过：换成宿主选布局之后，每个路径选到的布局和原规则一样。
 */
import type { ShellRouteLayout } from './route-manifest.ts';
import type { ShellDispose, ShellHost, ShellRouteContribution, ShellSlotContribution } from './shell-registry.ts';

export const LAYOUT_SLOT_ID = 'wm.layout';
export type LayoutPluginId = 'wm.layout.shell' | 'wm.layout.frameless-use';
export const LAYOUT_PLUGIN_IDS: Readonly<Record<ShellRouteLayout, LayoutPluginId>> = Object.freeze({
  shell: 'wm.layout.shell',
  'frameless-use': 'wm.layout.frameless-use',
});

/** 槽里每条贡献带的数据：它承载哪一种布局。 */
export interface LayoutPayload { readonly layout: ShellRouteLayout }

/** 把两个内置布局登记进宿主。登记失败（比如已登记过）时撤掉已登记的那一个再抛，不留半截。 */
export function registerBuiltInLayouts(host: Pick<ShellHost, 'registerSlot'>): ShellDispose {
  const disposers: ShellDispose[] = [];
  try {
    for (const layout of Object.keys(LAYOUT_PLUGIN_IDS) as ShellRouteLayout[]) {
      disposers.push(host.registerSlot<LayoutPayload>(LAYOUT_SLOT_ID, { id: LAYOUT_PLUGIN_IDS[layout], payload: Object.freeze({ layout }) }));
    }
  } catch (err) {
    for (const dispose of disposers.splice(0).reverse()) dispose();
    throw err;
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    for (const dispose of disposers.splice(0).reverse()) dispose();
  };
}

/** 路径切成段。必须以 / 开头；结尾一个斜杠忽略；中间或开头出现空段（`//`）算不合格，返回 null——和 react-router 一样不匹配，交给原规则。 */
function segmentsOf(path: string): string[] | null {
  if (!path.startsWith('/')) return null;
  const parts = path.split('/').slice(1);
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts.some((part) => part === '') ? null : parts;
}

/**
 * 路径是否匹配一条路由写法。只认内置清单里出现的写法：静态段、`:参数`、结尾的可选 `:参数?`、结尾的 `*`。
 * 大小写敏感；结尾的一个斜杠忽略，别的多余斜杠（`//`）不匹配。可选参数只在结尾时这样贪心取一段才是准的，单测核了清单里没有别的写法。
 */
export function pathMatchesPattern(pattern: string, pathname: string): boolean {
  if (pattern === '*') return true;
  const want = segmentsOf(pattern.startsWith('/') || pattern === '*' ? pattern : '/' + pattern);
  const have = segmentsOf(pathname);
  if (!want || !have) return false;
  let at = 0;
  for (let k = 0; k < want.length; k += 1) {
    const segment = want[k];
    if (segment === '*') return k === want.length - 1;
    if (segment.startsWith(':')) {
      if (segment.endsWith('?')) { if (at < have.length) at += 1; continue; }
      if (at >= have.length) return false;
      at += 1;
      continue;
    }
    if (have[at] !== segment) return false;
    at += 1;
  }
  return at === have.length;
}

/** 这个路径该用哪种布局：宿主里登记的第一条匹配的内置路由（兜底路由不算）说了算；都不匹配，沿用原规则。
 *  扩展路由不参与：扩展页只在带侧栏的分支里渲染，选布局和它们没进宿主时一样。 */
export function layoutOfPath(pathname: string, routes: readonly ShellRouteContribution[]): ShellRouteLayout {
  for (const route of routes) {
    if (route.fallback || route.source === 'extension') continue;
    if (pathMatchesPattern(route.path, pathname)) return route.layout;
  }
  return pathname.startsWith('/use/') ? 'frameless-use' : 'shell';
}

export interface LayoutSelection {
  readonly layout: ShellRouteLayout;
  readonly pluginId: LayoutPluginId;
  /** 宿主里有没有登记这个布局插件。没有时 App.tsx 照样用内置的那个，但会报一条错，不静默。 */
  readonly registered: boolean;
}

export function selectLayoutPlugin(pathname: string, routes: readonly ShellRouteContribution[], slots: readonly ShellSlotContribution<LayoutPayload>[]): LayoutSelection {
  const layout = layoutOfPath(pathname, routes);
  const pluginId = LAYOUT_PLUGIN_IDS[layout];
  return { layout, pluginId, registered: slots.some((slot) => slot.id === pluginId && slot.payload?.layout === layout) };
}
