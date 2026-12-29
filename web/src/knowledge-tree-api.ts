/** 知识树 Cordis 插件前端 API（走 api.ts 的统一同源 JSON 请求，附带管理员口令头；读不到按状态码原样返回，不伪装成空或 0）。 */
import { apiJson } from './api';

export interface DepthFormula {
  depth: number;
  domain_count: string;
  knowledge_count: number;
  meta_count: string;
  meta_knowledge_count: number;
  sum_value: string;
  rings_total: string;
  rings_added: string;
  last_prime: string;
  next_prime: string;
  exact: boolean;
}

export interface RealRingsFormula {
  base: number;
  written_total: number;
  sum_value: number;
  rings_total: string;
  last_prime: string;
  next_prime: string;
  exact: boolean;
}

export interface Milestone {
  rings: number;
  name: string;
  subtitle: string;
  era: string;
}

export interface MilestoneProgress {
  current: Milestone;
  next: Milestone;
  rings_to_next: string;
  ratio: number;
}

export interface MetaDomain {
  id: string;
  name: string;
  category: string;
  meta_term: string;
  meta_def: string;
  status: 'active' | 'archived';
  updated_by: string;
  updated_at: number;
}

export interface KnowledgeEntry {
  id: number;
  domain_id: number;
  term: string;
  definition: string;
  created_by: string;
  created_by_name: string;
  updated_by: string;
  updated_at: number;
  status?: 'active' | 'withdrawn';
  withdrawn_by?: string;
  withdrawn_at?: number;
}

export interface DomainTreeNode {
  id: number;
  parent_id: number;
  depth: number;
  name: string;
  meta_domain_id: string;
  is_depth_breaker: boolean;
  created_by: string;
  created_by_name: string;
  created_at: number;
  status?: 'active' | 'withdrawn';
  withdrawn_by?: string;
  withdrawn_at?: number;
  knowledge_count: number;
  knowledge: KnowledgeEntry[];
}

export interface GrowthEvent {
  id: number;
  event_type: 'breakthrough' | 'withdraw' | 'restore';
  depth: number;
  domain_count: string;
  knowledge_count: number;
  meta_count: string;
  meta_knowledge_count: number;
  sum_value: string;
  rings_total: string;
  rings_added: string;
  last_prime: string;
  next_prime: string;
  breaker_domain_id: number;
  breaker_domain_name: string;
  breaker_by: string;
  breaker_by_name: string;
  created_at: number;
}

export interface KnowledgeTreeStateResponse {
  bench: string;
  max_depth: number;
  formula: DepthFormula;
  real_rings: RealRingsFormula;
  next_depth_preview: DepthFormula;
  milestone: MilestoneProgress;
  formula_milestone?: MilestoneProgress;
  totals: {
    meta_active: number;
    domains: number;
    knowledge: number;
    contributors: number;
    growth_events: number;
  };
  updated_at: number;
  actor_by?: string;
  can: { contribute: boolean; manage_meta: boolean };
}

export interface KnowledgeTreeResponse {
  max_depth: number;
  meta_domains: MetaDomain[];
  domains: DomainTreeNode[];
  matched_ids: number[] | null;
  withdrawn?: { domains: Omit<DomainTreeNode, 'knowledge_count' | 'knowledge'>[]; knowledge: KnowledgeEntry[] };
}

export interface KnowledgeRingsResponse {
  max_depth: number;
  formula: DepthFormula;
  real_rings: RealRingsFormula;
  milestone: MilestoneProgress;
  events: GrowthEvent[];
  active_bands: GrowthEvent[];
  contributors: { by: string; name: string; branches: number; knowledge: number; breakthroughs: number }[];
}

export interface BranchPreview {
  parent_id: number;
  parent_name: string;
  parent_depth: number;
  new_depth: number;
  current_max_depth: number;
  will_break_depth: boolean;
  next_formula: DepthFormula | null;
}

function kreq<T>(url: string, init?: RequestInit): Promise<T> {
  return apiJson<T>(url, init);
}

export function fmtBig(v: string | number): string {
  const s = String(v);
  if (s.startsWith('-')) return `-${s.slice(1).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export const knowledgeTreeApi = {
  getState: () => kreq<KnowledgeTreeStateResponse>('/api/knowledge-tree/state'),
  getTree: (params: { q?: string; depth?: number; meta_domain_id?: string; include_withdrawn?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.depth !== undefined) qs.set('depth', String(params.depth));
    if (params.meta_domain_id) qs.set('meta_domain_id', params.meta_domain_id);
    if (params.include_withdrawn) qs.set('include_withdrawn', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return kreq<KnowledgeTreeResponse>(`/api/knowledge-tree/tree${suffix}`);
  },
  getRings: () => kreq<KnowledgeRingsResponse>('/api/knowledge-tree/rings'),
  previewBranch: (parentId: number) => kreq<BranchPreview>(`/api/knowledge-tree/preview?parent_id=${encodeURIComponent(String(parentId))}`),
  createBranch: (payload: {
    parent_id: number;
    name: string;
    meta_domain_id: string;
    initial_knowledge: { term: string; definition: string }[];
    request_id?: string;
  }) => kreq<{ ok: true; domain: DomainTreeNode; knowledge: KnowledgeEntry[]; growth_event: GrowthEvent | null; state: KnowledgeTreeStateResponse; real_rings_added: number }>(
    '/api/knowledge-tree/branches',
    { method: 'POST', body: JSON.stringify(payload) },
  ),
  addKnowledge: (payload: { domain_id: number; term: string; definition: string }) =>
    kreq<{ ok: true; entry: KnowledgeEntry; real_rings: RealRingsFormula; real_rings_added: number }>('/api/knowledge-tree/knowledge', { method: 'POST', body: JSON.stringify(payload) }),
  withdrawDomain: (domainId: number) =>
    kreq<{ ok: true; state: KnowledgeTreeStateResponse; rollback_event: GrowthEvent | null }>(`/api/knowledge-tree/domains/${domainId}/withdraw`, { method: 'POST', body: '{}' }),
  restoreDomain: (domainId: number) =>
    kreq<{ ok: true; state: KnowledgeTreeStateResponse }>(`/api/knowledge-tree/domains/${domainId}/restore`, { method: 'POST', body: '{}' }),
  withdrawKnowledge: (entryId: number) =>
    kreq<{ ok: true; entry: KnowledgeEntry }>(`/api/knowledge-tree/knowledge/${entryId}/withdraw`, { method: 'POST', body: '{}' }),
  restoreKnowledge: (entryId: number) =>
    kreq<{ ok: true; entry: KnowledgeEntry }>(`/api/knowledge-tree/knowledge/${entryId}/restore`, { method: 'POST', body: '{}' }),
  upsertMeta: (payload: { id: string; name: string; category: string; meta_term: string; meta_def: string; status: 'active' | 'archived' }) =>
    kreq<{ ok: true; meta: MetaDomain; created: boolean }>('/api/knowledge-tree/meta', { method: 'PUT', body: JSON.stringify(payload) }),
};
