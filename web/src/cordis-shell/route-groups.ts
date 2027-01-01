/**
 * #1108 第一步 E3：旧页面逐组改成 Cordis 插件登记。分片表见 #1108。
 *
 * 一组是内置路由清单里连续的一段。首屏仍按清单原顺序同步登记（`ctx.plugin` 是异步装载，经它登记首屏会取到空表）；
 * 启用前门通过后，每组由自己的一个 Cordis 插件接手，停掉它路由表里恰好少掉这一组。
 * 内置路由现在全部在下面这张表里；以后清单里加页而没分组，它归根上下文（单测会提醒）。
 */
import type { BuiltInRouteContribution, BuiltInRoutePluginId } from './route-manifest.ts';

export interface RouteGroup {
  readonly name: string;
  readonly pluginIds: readonly BuiltInRoutePluginId[];
}

const group = (name: string, ...pluginIds: BuiltInRoutePluginId[]): RouteGroup => Object.freeze({ name, pluginIds: Object.freeze(pluginIds) });

export const ROUTE_GROUPS: readonly RouteGroup[] = Object.freeze([
  group('wm.group.accept-handoff', 'wm.page.accept-handoff'),
  group('wm.group.use-entry', 'wm.page.use-entry', 'wm.page.bench-reports'),
  group('wm.group.overview', 'wm.page.home', 'wm.page.team', 'wm.page.areas', 'wm.page.access'),
  group('wm.group.knowledge', 'wm.page.knowledge', 'wm.page.knowledge-projects', 'wm.page.knowledge-item', 'wm.page.knowledge-tree'),
  group('wm.group.cockpit', 'wm.page.cockpit', 'wm.page.cockpit-detail'),
  group('wm.group.market', 'wm.page.market', 'wm.page.market-manage', 'wm.page.market-workbench-detail', 'wm.page.market-skill-detail'),
  group('wm.group.sops', 'wm.page.sops', 'wm.page.sop-space', 'wm.page.sop-run-detail'),
  group('wm.group.work-items', 'wm.page.attention', 'wm.page.work-items', 'wm.page.work-item-detail'),
  group('wm.group.sessions', 'wm.page.sessions', 'wm.page.rooms'),
  // 生命周期全景（wm.page.lifecycle）属主 12-21 清退；组名照旧，免得动到别处按组名找的地方
  group('wm.group.lifecycle-tools', 'wm.page.mcp-gateways', 'wm.page.bench-mcp', 'wm.page.bench-datasets'),
  group('wm.group.settings', 'wm.page.vault', 'wm.page.types', 'wm.page.settings'),
  group('wm.group.fallbacks', 'wm.page.dev-bench-blocks', 'wm.page.fallback'),
]);

export interface RouteSegment {
  /** 组名；组外的段是 null */
  readonly group: string | null;
  readonly entries: readonly BuiltInRouteContribution[];
}

/** 把清单按分组切成连续的段，顺序不变。组不连续、插件 ID 认不出、一页进两组、组重名都直接报错。 */
export function routeSegments(manifest: readonly BuiltInRouteContribution[], groups: readonly RouteGroup[]): readonly RouteSegment[] {
  const groupOf = new Map<string, string>();
  const names = new Set<string>();
  for (const group of groups) {
    if (names.has(group.name)) throw new Error(`route-groups: duplicate group ${group.name}`);
    names.add(group.name);
    for (const id of group.pluginIds) {
      if (!manifest.some((entry) => entry.pluginId === id)) throw new Error(`route-groups: unknown route ${id}`);
      if (groupOf.has(id)) throw new Error(`route-groups: ${id} is in two groups`);
      groupOf.set(id, group.name);
    }
  }
  const segments: { group: string | null; entries: BuiltInRouteContribution[] }[] = [];
  for (const entry of manifest) {
    const group = groupOf.get(entry.pluginId) ?? null;
    const last = segments[segments.length - 1];
    if (last && last.group === group) last.entries.push(entry);
    else {
      if (group !== null && segments.some((s) => s.group === group)) throw new Error(`route-groups: ${group} is not contiguous`);
      segments.push({ group, entries: [entry] });
    }
  }
  return segments;
}
