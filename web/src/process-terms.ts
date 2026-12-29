import type { KnowledgeEntry, KnowledgeTreeResponse } from './knowledge-tree-api';

export const flowTerms = ['业务流程', '工作流程'];
export const ontology = 'meta-ontology';
export type Reference = KnowledgeEntry & { source: string };

// 编号随实例变化。流程定义来自约定的根领域，方法名则在全部有效领域中精确匹配。
export function references(tree: KnowledgeTreeResponse, method?: string): Reference[] {
  const meta = new Map(tree.meta_domains.filter(m => m.status === 'active').map(m => [m.id, m.name]));
  const domains = tree.domains.filter(d => meta.has(d.meta_domain_id) && d.status !== 'withdrawn'
    && (method || (d.parent_id === 0 && d.name === '流程' && d.meta_domain_id === ontology)));
  if (!method && domains.length !== 1) return [];
  return (method ? [method] : flowTerms).flatMap(term => {
    const found = domains.flatMap(d => d.knowledge
      .filter(k => k.term === term && k.domain_id === d.id && k.status !== 'withdrawn' && k.definition.trim())
      .map(k => ({ ...k, source: [meta.get(d.meta_domain_id), d.name].filter(Boolean).join(' / ') })));
    return found.length === 1 ? found : [];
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
