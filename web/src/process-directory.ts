/** 构造可双向查阅的目录。每个入口始终指向提供这份定义的规程，不把几版图拼成一张。 */
import type { ProcessNode } from '../../server/src/sop-process';
import type { MarketCard } from './market-view';
import type { SopDefinition } from './types';

export type FlowKind = 'business' | 'work';
type Summary = { key: string; title: string; output?: string; business?: string[] };
type Match = { source: Source; node?: Summary };
interface Source {
  card: MarketCard;
  nodes: Summary[];
  entry?: string;
  mapped: boolean;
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

function terminal(nodes: ProcessNode[]) {
  const used = new Set(nodes.flatMap(n => n.after));
  const outputs = new Set(nodes.filter(n => !used.has(n.key)).map(n => n.output));
  return outputs.size === 1 ? [...outputs][0] : undefined;
}

export function flowDirectory(cards: MarketCard[], definitions: Map<string, SopDefinition>) {
  const entries = new Map<string, Listing>();
  for (const card of cards) {
    if (!card.sop) continue;
    const d = definitions.get(card.key);
    const current = d && d.slug === card.sop.slug && d.version === card.sop.version && d.active_version === d.version
      && d.status === 'published' && Array.isArray(d.steps) ? d : undefined;
    const graph = current?.process_map_error ? undefined : current?.process_map;
    const meta = graph?.catalog?.work;
    const owners = new Set(graph?.work.map(n => n.owner));
    const work: Listing = {
      id: card.key, kind: 'work', name: card.name, goal: card.description,
      area: meta?.owner ?? (owners.size === 1 ? [...owners][0] : undefined),
      output: meta?.output ?? (graph && terminal(graph.work)),
      sources: [{ card, nodes: graph?.work ?? current?.steps ?? [], entry: meta?.entry, mapped: !!graph }],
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
      listing.sources.push({ card, mapped: true, nodes, entry: row.entry ?? nodes[0]?.key });
      listing.related.push(work.id);
      work.related.push(id);
    }
  }
  return entries;
}

/** 节点命中只传给同一份图里明确声明的对应环节，避免把另一份规程里的同名步骤套进来。 */
function counterpart(item: Listing, match?: Match): Match | undefined {
  if (!match) return;
  const source = item.sources.find(s => s.card.key === match.source.card.key);
  if (!source) return;
  const origin = match.node;
  if (!origin) return { source };
  const node = source.nodes.find(n => item.kind === 'business'
    ? origin.business?.includes(n.key) : n.business?.includes(origin.key));
  if (node) return { source, node };
}

export function findFlows(entries: Map<string, Listing>, query: string) {
  const q = query.trim().toLowerCase();
  const has = (s?: string) => !!s && s.toLowerCase().includes(q);
  const matches = new Map<string, Match>();
  for (const item of entries.values()) {
    if (q) {
      for (const source of item.sources) {
        const node = source.nodes.find(n => has(n.title) || has(n.output));
        if (node) { matches.set(item.id, { source, node }); break; }
      }
    }
    if (!matches.has(item.id) && (!q || [item.name, item.goal, item.output, item.area].some(has))) {
      matches.set(item.id, { source: item.sources[0] });
    }
  }
  const visible = [...entries.values()].filter(e => matches.has(e.id) || e.related.some(id => {
    const match = matches.get(id);
    return match && (!match.node || counterpart(e, match));
  }));
  const byKind = (kind: FlowKind) => visible.filter(e => e.kind === kind).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return { business: byKind('business'), work: byKind('work'), matches };
}

export function flowLink(item: Listing, matches: Map<string, Match>, from?: Listing) {
  // 从工作行点业务时，始终留在该行的规程。直接点业务时，优先进入搜索命中的规程。
  const hit = matches.get(item.id);
  const local = from?.kind === 'work' ? item.sources.find(s => s.card.key === from.id) : undefined;
  const peer = (from ? [from.id] : item.related).map(id => counterpart(item, matches.get(id))).find(Boolean);
  const source = local ?? hit?.source ?? peer?.source ?? item.sources[0];
  const node = (hit?.source === source ? hit.node : undefined) ?? (peer?.source === source ? peer.node : undefined);
  const { card, mapped } = source;
  const params = new URLSearchParams({ tab: mapped ? 'process' : 'definition' });
  const key = node?.key ?? source.entry ?? source.nodes[0]?.key;
  if (mapped && key) params.set('node', item.kind + '.' + key);
  else if (node) params.set('step', node.key);
  if (card.sop?.version && (mapped || node)) params.set('v', String(card.sop.version));
  return card.href + '?' + params;
}
