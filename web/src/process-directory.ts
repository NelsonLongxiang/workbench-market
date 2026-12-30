/** 构造可双向查阅的目录。每个入口始终指向提供这份定义的规程，不把几版图拼成一张。 */
import type { ProcessNode, SopProcess } from '../../server/src/sop-process';
import type { MarketCard } from './market-view';
import type { SopDefinition } from './types';

export type FlowKind = 'business' | 'work';
type Summary = Pick<ProcessNode, 'key' | 'title'> & Partial<ProcessNode> & { business?: string[] };
export type Match = { source: Source; node?: Summary; field?: string };
export type Matches = Map<string, Match[]>;
export interface Source {
  card: MarketCard;
  nodes: Summary[];
  entry?: string;
  mapped: boolean;
  graph?: SopProcess;
}

export interface Listing {
  id: string;
  kind: FlowKind;
  name: string;
  area?: string;
  goal: string;
  output?: string;
  sources: Source[];
  related: string[];
  unavailable?: boolean;
}

/** 依赖边界由该层声明决定，不能用数组头尾代替。 */
export function deliveryPoints(nodes: ProcessNode[]) {
  const keys = new Set(nodes.map(n => n.key));
  const used = new Set(nodes.flatMap(n => n.after));
  return { start: nodes.filter(n => !n.after.some(k => keys.has(k))), end: nodes.filter(n => !used.has(n.key)) };
}

function terminal(nodes: ProcessNode[]) {
  const outputs = new Set(deliveryPoints(nodes).end.map(n => n.output));
  return outputs.size === 1 ? [...outputs][0] : undefined;
}

export function questions(graph: SopProcess) {
  return (['business', 'work'] as const).flatMap(kind =>
    graph[kind].filter(node => node.pending).map(node => ({ kind, node })));
}

/** 从每版规程取一次，跨目录共享的业务与多个支撑步骤都不会重复计数。 */
export function flowQuestions(entries: Map<string, Listing>) {
  return [...entries.values()].flatMap(item => {
    const source = item.sources[0];
    if (item.kind !== 'work' || !source.graph) return [];
    return questions(source.graph).map(q => ({ ...q, source }));
  });
}

export function currentDefinition(card: MarketCard, d?: SopDefinition) {
  return d && card.sop && d.slug === card.sop.slug && d.version === card.sop.version && d.active_version === d.version
    && d.status === 'published' && Array.isArray(d.steps) ? d : undefined;
}

/** 一个市场页一份。每个规程只留最近一版，重进目录时用新清单核对版本和读图范围。 */
export function createDirectoryCache() {
  const entries = new Map<string, { withMap: boolean; definition: SopDefinition }>();
  return {
    get(card: MarketCard) {
      const entry = entries.get(card.key);
      if (entry && entry.withMap === !!card.processMap) return currentDefinition(card, entry.definition);
    },
    save(card: MarketCard, d: SopDefinition) {
      if (currentDefinition(card, d) && Number.isSafeInteger(d.version) && d.version > 0
        && !d.process_map_error && (!card.processMap || d.process_map)) {
        entries.set(card.key, { withMap: !!card.processMap, definition: d });
      }
    },
    clear: () => entries.clear(),
  };
}

export function flowDirectory(cards: MarketCard[], definitions: Map<string, SopDefinition>) {
  const entries = new Map<string, Listing>();
  for (const card of cards) {
    if (!card.sop) continue;
    const current = currentDefinition(card, definitions.get(card.key));
    const graph = current?.process_map_error ? undefined : current?.process_map;
    const meta = graph?.catalog?.work;
    const owners = new Set(graph?.work.map(n => n.owner));
    const work: Listing = {
      id: card.key, kind: 'work', name: card.name, goal: card.description,
      area: meta?.owner ?? (owners.size === 1 ? [...owners][0] : undefined),
      output: meta?.output ?? (graph && terminal(graph.work)),
      sources: [{ card, nodes: graph?.work ?? current?.steps ?? [], entry: meta?.entry, mapped: !!graph, graph }],
      related: [], unavailable: !current || !!current.process_map_error || (card.processMap && !graph),
    };
    entries.set(work.id, work);
    if (!graph) continue;

    // 旧图没有跨规程标识。即使标题和目标一样也各自独立。
    const rows = graph.catalog?.business ?? [{ key: '', title: card.name, nodes: graph.business.map(n => n.key) }];
    for (const row of rows) {
      const keys = new Set(row.nodes);
      const nodes = graph.business.filter(n => keys.has(n.key));
      const goal = row.goal ?? graph.goal;
      const output = row.output ?? terminal(nodes);
      const identity = row.key
        ? ['shared', row.key, row.title, row.area, goal, output]
        : ['local', card.key];
      const id = JSON.stringify(identity);
      let listing = entries.get(id);
      if (!listing) {
        listing = { id, kind: 'business', name: row.title, area: row.area, goal, output, sources: [], related: [] };
        entries.set(id, listing);
      }
      listing.sources.push({ card, mapped: true, nodes, entry: row.entry ?? nodes[0]?.key, graph });
      listing.related.push(work.id);
      work.related.push(id);
    }
  }
  return entries;
}

/** 节点命中只传给同一份图里明确声明的对应环节，避免把另一份规程里的同名步骤套进来。 */
export function counterpart(item: Listing, match: Match): Match | undefined {
  const source = item.sources.find(s => s.card.key === match.source.card.key);
  if (!source) return;
  const origin = match.node;
  if (!origin) return { source };
  const node = source.nodes.find(n => item.kind === 'business'
    ? origin.business?.includes(n.key) : n.business?.includes(origin.key));
  if (node) return { source, node };
}

function matchField(n: Summary, has: (text?: string) => boolean) {
  const fields: [string, string | undefined][] = [
    ['名称', n.title], ['方法', n.method], ['待确认', n.pending && '待确认 ' + n.pending],
    ['责任人', n.owner], ['输入', n.input], ['规则', n.rule], ['结果', n.output], ['未通过时', n.on_failure],
  ];
  return fields.find(([, value]) => has(value))?.[0];
}

export function findFlows(entries: Map<string, Listing>, query: string, method?: string) {
  const q = query.trim().toLowerCase();
  const has = (s?: string) => !!s && s.toLowerCase().includes(q);
  const matches: Matches = new Map();
  for (const item of entries.values()) {
    const hits: Match[] = [];
    if (q || method) {
      for (const source of item.sources) {
        for (const node of source.nodes) {
          if (method && node.method !== method) continue;
          const field = q ? matchField(node, has) : '方法';
          if (field) hits.push({ source, node, field });
        }
      }
    }
    if (!hits.length && !method && (!q || [item.name, item.goal, item.output, item.area].some(has))) {
      hits.push({ source: item.sources[0] });
    }
    if (hits.length) matches.set(item.id, hits);
  }
  const visible = [...entries.values()].filter(e => matches.has(e.id) ||
    e.related.some(id => matches.get(id)?.some(m => !m.node || counterpart(e, m))));
  const byKind = (kind: FlowKind) => visible.filter(e => e.kind === kind).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return { business: byKind('business'), work: byKind('work'), matches };
}

export function flowHit(item: Listing, matches: Matches, from?: Listing) {
  return matches.get(item.id)?.find(m => from?.kind !== 'work' || m.source.card.key === from.id);
}

export function flowLink(item: Listing, matches: Matches, from?: Listing) {
  // 从工作行点业务时，始终留在该行的规程。直接点业务时，优先进入搜索命中的规程。
  const hit = flowHit(item, matches, from);
  const local = from?.kind === 'work' ? item.sources.find(s => s.card.key === from.id) : undefined;
  const peer = (from ? [from.id] : item.related).flatMap(id => matches.get(id) ?? []).map(m => counterpart(item, m)).find(Boolean);
  const source = local ?? hit?.source ?? peer?.source ?? item.sources[0];
  const node = (hit?.source === source ? hit.node : undefined) ?? (peer?.source === source ? peer.node : undefined);
  return nodeLink(item.kind, { source, node });
}

export function nodeLink(kind: FlowKind, { source, node }: Match) {
  const { card, mapped } = source;
  const params = new URLSearchParams({ tab: mapped ? 'process' : 'definition' });
  const key = node?.key ?? source.entry ?? source.nodes[0]?.key;
  if (mapped && key) params.set('node', kind + '.' + key);
  else if (node) params.set('step', node.key);
  if (card.sop?.version && (mapped || node)) params.set('v', String(card.sop.version));
  return card.href + '?' + params;
}
