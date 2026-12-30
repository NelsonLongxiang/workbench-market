/** 双向查阅共用同一组事实。登记台属于规程，节点使用的台与方法只在该节点相遇。 */
import type { KnowledgeTreeResponse } from './knowledge-tree-api';
import { combineEntrances, directoryCards, sopCards, workbenchCards, type MarketCard } from './market-view.ts';
import { currentDefinition, nodeLink, type FlowKind, type Source } from './process-directory.ts';
import { entryHref, methodEntry, references } from './process-terms.ts';
import type { SopDefinition } from './types';

export type AssetFocus =
  | { kind: 'flow'; lane: FlowKind; sources: { slug: string; version: number; keys?: string[] }[]; demo?: boolean }
  | { kind: 'bench'; id: number }
  | { kind: 'term'; id: number; term: string };

interface Target { name: string; href: string }
export interface AssetRow extends Target {
  lane: FlowKind;
  business: string[];
  benches: Target[];
  method?: string;
  knowledge?: Target;
}
export interface AssetGroup extends Target {
  version: number;
  registered?: Target;
  rows: AssetRow[];
}
export interface AssetResult { groups: AssetGroup[]; warnings: string[] }

/** 先筛目录再读图。默认隐藏演示，明确选择演示流程或演示台时才一并查阅。 */
export function assetCatalog(focus: AssetFocus, list: unknown, workbenches: unknown, origin: string) {
  const cards = sopCards(list, null).filter(c => c.sop && Number.isSafeInteger(c.sop.version) && c.sop.version > 0);
  const enabled = Array.isArray(workbenches) ? workbenches.filter(w => w?.enabled === true
    && Number.isSafeInteger(w.id) && w.id > 0 && typeof w.name === 'string' && w.name.trim()) : [];
  const benches = workbenchCards(enabled, origin);
  const demo = focus.kind === 'flow'
    ? !!focus.demo || cards.some(c => c.testDemo && focus.sources.some(s => s.slug === c.sop?.slug && s.version === c.sop.version))
    : focus.kind === 'bench' && benches.some(c => c.testDemo && c.key === 'wb-' + focus.id);
  return { flows: directoryCards(cards, demo, false), benches: directoryCards(benches, demo, false) };
}

/** 目录可能把同一业务的多份规程归为一项。反查时逐份对版本、逐节点核对范围。 */
export function assetLinks(focus: AssetFocus, flows: MarketCard[], workbenches: MarketCard[],
  definitions: Map<string, SopDefinition>, tree?: KnowledgeTreeResponse): AssetResult {
  const warnings = new Set<string>();
  const groups: AssetGroup[] = [];
  const benches = new Map(workbenches.map(w => [w.key, w]));
  const target = (w: MarketCard): Target => ({ name: w.name, href: '/market/wb/' + w.key.slice(3) });
  if (focus.kind === 'bench' && !benches.has('wb-' + focus.id)) {
    return { groups, warnings: ['当前工作台已停用或不可见，请返回市场核对。'] };
  }
  if (focus.kind === 'term' && (!tree || methodEntry(tree, focus.id)?.term !== focus.term)) {
    return { groups, warnings: [tree ? '词条已变化或名称不唯一，请返回知识树核对。' : '知识树暂时无法读取。'] };
  }
  const methods = new Map<string, Target | undefined>();
  function resolve(method: string) {
    if (!methods.has(method)) {
      const ref = tree && references(tree, method)[0];
      methods.set(method, ref && { name: ref.term, href: entryHref(ref.id) });
    }
    return methods.get(method);
  }
  const catalog = combineEntrances([...flows, ...workbenches]).filter(c => c.sop);
  if (focus.kind === 'flow' && focus.sources.some(s => !catalog.some(c =>
    c.sop?.slug === s.slug && c.sop.version === s.version))) {
    warnings.add('部分流程已换版或下架，请返回目录核对。');
  }
  for (const card of catalog) {
    const { slug, version } = card.sop!;
    const local = focus.kind === 'flow' && focus.sources.find(s => s.slug === slug && s.version === version);
    if (focus.kind === 'flow' && !local) continue;
    const registered = card.workbench;
    const owns = focus.kind === 'bench' && registered?.key === 'wb-' + focus.id;
    const raw = definitions.get(card.key);
    const definition = currentDefinition(card, raw);
    const graph = card.processMap && !definition?.process_map_error ? definition?.process_map : undefined;
    if (card.processMap && !graph) {
      warnings.add('部分流程图暂时无法核实，已保留其余结果。');
      // 登记关系由两份目录独立确认。确知已经换版时连旧定义入口也不展示。
      if (raw && !definition) continue;
    }
    const rows: AssetRow[] = [];
    if (graph) for (const lane of ['business', 'work'] as const) {
      if (focus.kind === 'flow' && focus.lane !== lane) continue;
      const source: Source = { card, graph, mapped: true, nodes: graph[lane] };
      for (const node of source.nodes) {
        if (local && local.keys && !local.keys.includes(node.key)) continue;
        if (focus.kind === 'bench' && !owns && !node.workbench_ids?.includes(focus.id)) continue;
        if (focus.kind === 'term' && node.method !== focus.term) continue;
        const used = (node.workbench_ids ?? []).flatMap(id => {
          const w = benches.get('wb-' + id);
          if (!w) warnings.add('部分指定的工作台未找到或不可见。');
          return w ? [target(w)] : [];
        });
        const keys = lane === 'business' ? [node.key] : node.business ?? [];
        const business = graph.catalog?.business.filter(b => b.nodes.some(k => keys.includes(k))).map(b => b.title) ?? [];
        rows.push({ lane, business, name: node.title, href: nodeLink(lane, { source, node }), benches: used,
          method: node.method, knowledge: node.method ? resolve(node.method) : undefined });
      }
    }
    if (local && local.keys && rows.length !== local.keys.length && (graph || !card.processMap)) {
      warnings.add('原节点已变化，请返回流程核对。');
    }
    if (!rows.length && !(owns || (local && registered))) continue;
    groups.push({ name: card.name, version, registered: registered && target(registered), rows,
      href: card.href + '?tab=definition&v=' + version });
  }
  return { groups, warnings: [...warnings] };
}
