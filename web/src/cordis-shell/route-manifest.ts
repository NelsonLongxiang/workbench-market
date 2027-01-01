/**
 * #1108 第一步（docs/cordis-client-shell-step1.md §2 / §4 E2）：
 * 纯数据内置路由注册清单，同源供浏览器渲染、路径单测与路由守卫校验。
 *
 * 约束：
 * - 零 React / DOM / 市场 API 依赖，可在 Node 守卫中直接静态导入；
 * - `/apps/` 沙箱台页与 `/api/` 服务端路径永不进入客户端路由贡献；
 * - 组件绑定留在运行侧（web/src/App.tsx），本文件只描述稳定插件 ID、路径、参数与布局归属。
 */

export type ShellRouteLayout = 'shell' | 'frameless-use';

export type BuiltInRoutePluginId =
  | 'wm.page.home'
  | 'wm.page.team'
  | 'wm.page.areas'
  | 'wm.page.access'
  | 'wm.page.knowledge'
  | 'wm.page.knowledge-projects'
  | 'wm.page.knowledge-item'
  | 'wm.page.knowledge-tree'
  | 'wm.page.cockpit'
  | 'wm.page.cockpit-detail'
  | 'wm.page.market'
  | 'wm.page.market-manage'
  | 'wm.page.market-workbench-detail'
  | 'wm.page.market-skill-detail'
  | 'wm.page.sops'
  | 'wm.page.sop-space'
  | 'wm.page.sop-run-detail'
  | 'wm.page.attention'
  | 'wm.page.work-items'
  | 'wm.page.work-item-detail'
  | 'wm.page.sessions'
  | 'wm.page.rooms'
  | 'wm.page.mcp-gateways'
  | 'wm.page.bench-mcp'
  | 'wm.page.bench-datasets'
  | 'wm.page.vault'
  | 'wm.page.types'
  | 'wm.page.settings'
  | 'wm.page.accept-handoff'
  | 'wm.page.use-entry'
  | 'wm.page.bench-reports'
  | 'wm.page.dev-bench-blocks'
  | 'wm.page.fallback';

export interface BuiltInRouteContribution {
  readonly pluginId: BuiltInRoutePluginId;
  readonly path: string;
  readonly layout: ShellRouteLayout;
  readonly devOnly?: true;
  readonly fallback?: true;
}

export interface DynamicRouteSource {
  readonly expr: string;
  readonly source: string;
  readonly note: string;
}

/**
 * 市场内置页面路由贡献清单（按匹配顺序排列）。
 * 与冻结基线 scripts/route-baseline.json 保持 1:1 对应（不含 devOnly 与 fallback `*` 时共 30 条字面量路由）。
 */
export const BUILT_IN_ROUTE_MANIFEST: readonly BuiltInRouteContribution[] = Object.freeze([
  // 验收一次性票据的回跳页（#1582）：登录后自动签票再回跳托管应用，无侧栏、不弹确认
  Object.freeze({ pluginId: 'wm.page.accept-handoff', path: '/accept-handoff', layout: 'shell' }),

  // 无侧栏嵌入使用入口（/use/*）
  Object.freeze({ pluginId: 'wm.page.use-entry', path: '/use/:id/:viewKey?', layout: 'frameless-use' }),
  Object.freeze({ pluginId: 'wm.page.bench-reports', path: '/use/:id/reports', layout: 'frameless-use' }),

  // 标准市场外壳页面（Shell）
  Object.freeze({ pluginId: 'wm.page.home', path: '/', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.team', path: '/team', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.areas', path: '/areas', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.access', path: '/access', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.knowledge', path: '/knowledge', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.knowledge-projects', path: '/knowledge/projects', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.knowledge-item', path: '/knowledge/:key', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.knowledge-tree', path: '/knowledge-tree', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.cockpit', path: '/cockpit', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.cockpit-detail', path: '/cockpit/:id', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.market', path: '/market', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.market-manage', path: '/market/manage', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.market-workbench-detail', path: '/market/wb/:id', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.market-skill-detail', path: '/market/skill/:slug', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.sops', path: '/sops', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.sop-space', path: '/sops/:slug', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.sop-run-detail', path: '/sops/:slug/runs/:id', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.attention', path: '/attention', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.work-items', path: '/work-items', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.work-item-detail', path: '/work-items/:id', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.sessions', path: '/sessions', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.rooms', path: '/rooms', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.mcp-gateways', path: '/mcp-gateways', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.bench-mcp', path: '/bench-mcp/:bench', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.bench-datasets', path: '/bench-datasets/:bench', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.vault', path: '/vault', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.types', path: '/types', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.settings', path: '/settings', layout: 'shell' }),
  Object.freeze({ pluginId: 'wm.page.dev-bench-blocks', path: '/dev/bench-blocks', layout: 'shell', devOnly: true }),
  Object.freeze({ pluginId: 'wm.page.fallback', path: '*', layout: 'shell', fallback: true }),
]);

/** 显式登记的构建期动态扩展路由来源（不得把内置页面归入动态来源跳过校验）。 */
export const DYNAMIC_ROUTE_SOURCES: readonly DynamicRouteSource[] = Object.freeze([
  Object.freeze({
    expr: 'route.path',
    source: 'WEB_EXTENSIONS',
    note: 'WEB_EXTENSIONS 构建期注入的扩展路由（已清退的页面扩展带着也不挂，见 page-paths 的 retiredExtensionPath）',
  }),
]);

export interface RouteManifestValidationResult {
  readonly ok: boolean;
  readonly duplicatePaths: string[];
  readonly duplicatePluginIds: string[];
  readonly forbiddenPaths: string[];
  readonly invalidLayouts: string[];
  readonly invalidPaths: string[];
}

const VALID_LAYOUTS = new Set<string>(['shell', 'frameless-use']);
const FORBIDDEN_PREFIXES = ['/apps', '/api'];

/** 校验纯数据路由注册清单：重复路径/插件 ID、非法布局、越界路径（/apps、/api）全部失败关闭。 */
export function validateRouteManifest(
  entries: ReadonlyArray<{ pluginId?: unknown; path?: unknown; layout?: unknown; devOnly?: unknown; fallback?: unknown }>,
): RouteManifestValidationResult {
  const seenPaths = new Set<string>();
  const seenPlugins = new Set<string>();
  const duplicatePaths = new Set<string>();
  const duplicatePluginIds = new Set<string>();
  const forbiddenPaths: string[] = [];
  const invalidLayouts: string[] = [];
  const invalidPaths: string[] = [];

  for (const entry of entries) {
    const pluginId = typeof entry?.pluginId === 'string' ? entry.pluginId.trim() : '';
    const path = typeof entry?.path === 'string' ? entry.path : '';
    const layout = typeof entry?.layout === 'string' ? entry.layout : '';

    if (!pluginId || !/^wm\.page\.[a-z0-9-]+$/.test(pluginId)) {
      invalidPaths.push(`非法插件 ID：${String(entry?.pluginId ?? '')}`);
    } else if (seenPlugins.has(pluginId)) {
      duplicatePluginIds.add(pluginId);
    } else {
      seenPlugins.add(pluginId);
    }

    if (!path || (path !== '*' && (!path.startsWith('/') || /[\s\\\u0000-\u001f]/.test(path)))) {
      invalidPaths.push(`非法路由路径：${String(entry?.path ?? '')}`);
      continue;
    }

    if (seenPaths.has(path)) {
      duplicatePaths.add(path);
    } else {
      seenPaths.add(path);
    }

    const firstSeg = path === '*' ? '*' : '/' + path.slice(1).split(/[/?#]/)[0];
    if (FORBIDDEN_PREFIXES.includes(firstSeg)) {
      forbiddenPaths.push(path);
    }

    if (!VALID_LAYOUTS.has(layout)) {
      invalidLayouts.push(`${path} -> ${layout}`);
    } else if (path.startsWith('/use/') && layout !== 'frameless-use') {
      invalidLayouts.push(`${path} 必须使用 frameless-use 布局`);
    } else if (!path.startsWith('/use/') && layout === 'frameless-use') {
      invalidLayouts.push(`${path} 不得使用 frameless-use 布局`);
    }
  }

  const dupPaths = [...duplicatePaths].sort();
  const dupPlugins = [...duplicatePluginIds].sort();
  return {
    ok: dupPaths.length === 0 && dupPlugins.length === 0 && forbiddenPaths.length === 0 && invalidLayouts.length === 0 && invalidPaths.length === 0,
    duplicatePaths: dupPaths,
    duplicatePluginIds: dupPlugins,
    forbiddenPaths,
    invalidLayouts,
    invalidPaths,
  };
}

/** 从纯数据路由清单提取全部一级路径段（不含 `/` 与 `*`），供 page-paths 单测交叉核对。 */
export function manifestPageSegments(entries: readonly BuiltInRouteContribution[] = BUILT_IN_ROUTE_MANIFEST): string[] {
  const segs = new Set<string>();
  for (const entry of entries) {
    if (entry.path === '*' || entry.path === '/') continue;
    const seg = entry.path.slice(1).split('/')[0];
    if (seg) segs.add(seg);
  }
  return [...segs].sort();
}
