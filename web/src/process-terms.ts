import type { DomainTreeNode, KnowledgeEntry, KnowledgeTreeResponse } from './knowledge-tree-api';

export const flowTerms = ['业务流程', '工作流程'];
export const ontology = 'meta-ontology';
/** asked 是问的哪个名字：那条已被别的词条取代时，给出来的是取代它的那条，两边的名字可以不一样 */
export type Reference = KnowledgeEntry & { source: string; asked: string };

// 编号随实例变化。流程定义来自约定的根领域，方法名则在全部有效领域中精确匹配。标着已被取代的，换成取代它的那条再看是不是唯一。
export function references(tree: KnowledgeTreeResponse, method?: string): Reference[] {
  const meta = new Map(tree.meta_domains.filter(m => m.status === 'active').map(m => [m.id, m.name]));
  const active = tree.domains.filter(d => meta.has(d.meta_domain_id) && d.status !== 'withdrawn');
  const domains = active.filter(d => method || (d.parent_id === 0 && d.name === '流程' && d.meta_domain_id === ontology));
  if (!method && domains.length !== 1) return [];
  const valid = (d: DomainTreeNode) => d.knowledge
    .filter(k => k.domain_id === d.id && k.status !== 'withdrawn' && k.definition.trim())
    .map(k => ({ ...k, source: [meta.get(d.meta_domain_id), d.name].filter(Boolean).join(' / ') }));
  const byId = new Map(active.flatMap(valid).map(k => [k.id, k]));
  return (method ? [method] : flowTerms).flatMap(asked => {
    const found = [...new Set(domains.flatMap(valid).filter(k => k.term === asked).map(k => byId.get(k.replaced_by || k.id)))];
    return found.length === 1 && found[0] ? [{ ...found[0], asked }] : [];
  });
}

export function activeEntry(tree: KnowledgeTreeResponse, id: number) {
  const active = new Set(tree.meta_domains.filter(m => m.status === 'active').map(m => m.id));
  for (const d of tree.domains) {
    if (!active.has(d.meta_domain_id) || d.status === 'withdrawn') continue;
    const k = d.knowledge.find(e => e.id === id && e.domain_id === d.id && e.status !== 'withdrawn' && e.definition.trim());
    if (k) return k;
  }
}

/** 树页面可能只展示某个领域，反查在完整的有效范围内再次核对。 */
export function methodEntry(tree: KnowledgeTreeResponse, id: number) {
  const target = activeEntry(tree, id);
  if (target?.term) return references(tree, target.term).find(k => k.id === id);
}

export const methodHref = (id: number) => '/market?' + new URLSearchParams({ k: '流程', method: String(id) });
export const entryHref = (id: number) => '/knowledge-tree?entry=' + id;
