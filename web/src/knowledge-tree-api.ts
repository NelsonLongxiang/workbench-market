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

/** 指向与别名里改到的那几项 */
export interface EntryLinks {
  superseded_by?: number;
  see_also?: number[];
  aliases?: string[];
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
  version?: number;
  locked?: boolean;
  locked_by?: string;
  locked_by_name?: string;
  locked_at?: number;
  revision_count?: number;
  /** 写下的「被哪一条取代」（0 ＝ 没有）；页面上照 replaced_by 说：取代它的那条撤回了，这条照旧有效 */
  superseded_by?: number;
  /** 现在以哪条为准（0 ＝ 就是这条） */
  replaced_by?: number;
  see_also?: number[];
  aliases?: string[];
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
  version?: number;
  locked?: boolean;
  locked_by?: string;
  locked_by_name?: string;
  locked_at?: number;
  revision_count?: number;
  knowledge_count: number;
  knowledge: KnowledgeEntry[];
}

export interface KnowledgeRevision {
  id: number;
  target_kind: 'knowledge' | 'domain';
  target_id: number;
  domain_id: number;
  from_version: number;
  to_version: number;
  before_term: string;
  before_definition: string;
  after_term: string;
  after_definition: string;
  why: string;
  actor_by: string;
  actor_name: string;
  created_at: number;
  request_id?: string;
  reverted_from_revision_id?: number;
  /** 这次把词条从哪根枝挪到哪根枝；没挪是 0 */
  before_domain_id?: number;
  after_domain_id?: number;
  before_domain_name?: string;
  after_domain_name?: string;
  /** 这次改到的指向与别名；没改是 null */
  before_links?: EntryLinks | null;
  after_links?: EntryLinks | null;
}

/** 逐字对出来的一段：del 只在树上那条里，add 只在新写的这条里；amount 是这一段里有数量 */
export interface DiffPiece { kind: 'same' | 'del' | 'add'; text: string; amount?: true }

/** 树上和新写的这条最相近的一条 */
export interface NearEntry {
  knowledge_id: number;
  domain_id: number;
  domain_name: string;
  term: string;
  definition: string;
  same: boolean;
  /** 只是名字一样、说的不是一回事时没有 */
  pieces: DiffPiece[] | null;
  /** 数量不一样的几处；空的那边是没写 */
  amounts: { from: string; to: string }[];
}

/** 提的时候首批的一条：新写的，或者树上已有那条的编号 */
export type FirstItem = { term: string; definition: string } | { knowledge_id: number };

/** 新枝首批的一条。有 knowledge_id 的是把树上已有的迁过来，名字和解释是它现在的 */
export interface InitialEntry {
  term: string;
  definition: string;
  knowledge_id?: number;
  version?: number;
  from?: { domain_id: number; domain_name: string; version: number; changed: boolean };
  problem?: string;
  /** 看详情时才带 */
  near?: NearEntry;
}

export interface EnrichedBranchProposal {
  id: number;
  parent_id: number;
  parent_path: string[] | string;
  depth: number;
  name: string;
  meta_domain_id: string;
  meta_domain_name: string;
  initial_knowledge: InitialEntry[];
  why: string;
  proposed_by: string;
  proposed_by_name: string;
  proposed_at: number;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  decided_by?: string;
  decided_by_name?: string;
  decided_at?: number;
  reject_reason?: string;
  created_domain_id?: number;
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
    pending_proposals?: number;
  };
  updated_at: number;
  actor_by?: string;
  can: {
    contribute: boolean;
    branch_create?: boolean;
    knowledge_write?: boolean;
    manage_meta: boolean;
    direct_branch?: boolean;
    lock?: boolean;
    approve_proposals?: boolean;
  };
}

export interface KnowledgeTreeResponse {
  max_depth: number;
  meta_domains: MetaDomain[];
  domains: DomainTreeNode[];
  proposals?: EnrichedBranchProposal[];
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
  getTree: (params: { q?: string; depth?: number; meta_domain_id?: string; include_withdrawn?: boolean } = {}, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.depth !== undefined) qs.set('depth', String(params.depth));
    if (params.meta_domain_id) qs.set('meta_domain_id', params.meta_domain_id);
    if (params.include_withdrawn) qs.set('include_withdrawn', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return kreq<KnowledgeTreeResponse>(`/api/knowledge-tree/tree${suffix}`, { signal });
  },
  getRings: () => kreq<KnowledgeRingsResponse>('/api/knowledge-tree/rings'),
  previewBranch: (parentId: number) => kreq<BranchPreview>(`/api/knowledge-tree/preview?parent_id=${encodeURIComponent(String(parentId))}`),
  createBranch: (payload: {
    parent_id: number;
    name: string;
    meta_domain_id: string;
    initial_knowledge: FirstItem[];
    request_id?: string;
  }) => kreq<{ ok: true; domain: DomainTreeNode; knowledge: KnowledgeEntry[]; growth_event: GrowthEvent | null; state: KnowledgeTreeStateResponse; real_rings_added: number }>(
    '/api/knowledge-tree/branches',
    { method: 'POST', body: JSON.stringify(payload) },
  ),
  /** 他点开了哪根枝、哪一片，或者搜到了哪几根枝：记进知识树的流水。记不上不打扰他 */
  looked: (at: { domain_id: number } | { knowledge_id: number } | { found: number[] }): void =>
    void kreq('/api/knowledge-tree/trail', { method: 'POST', body: JSON.stringify(at) }).catch(() => undefined),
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
  proposeBranch: (payload: {
    parent_id: number;
    name: string;
    meta_domain_id: string;
    initial_knowledge: FirstItem[];
    why: string;
    request_id?: string;
  }) => kreq<{ ok: true; proposal: EnrichedBranchProposal; deduped?: boolean }>('/api/knowledge-tree/proposals', { method: 'POST', body: JSON.stringify(payload) }),
  listProposals: (status: 'pending' | 'all' = 'pending') =>
    kreq<{ proposals: EnrichedBranchProposal[] }>(`/api/knowledge-tree/proposals?status=${encodeURIComponent(status)}`),
  getProposal: (id: number) =>
    kreq<{ ok: true; proposal: EnrichedBranchProposal }>(`/api/knowledge-tree/proposals/${id}`),
  /** versions 是看到的各条要迁入的版本：看过之后又改了的，不会照旧迁进来 */
  approveProposal: (id: number, versions: Record<number, number> = {}) =>
    kreq<{ ok: true; proposal: EnrichedBranchProposal; domain: DomainTreeNode; knowledge: KnowledgeEntry[]; growth_event: GrowthEvent | null; state: KnowledgeTreeStateResponse; real_rings_added: number }>(
      `/api/knowledge-tree/proposals/${id}/approve`,
      { method: 'POST', body: JSON.stringify({ versions }) },
    ),
  withdrawProposal: (id: number) =>
    kreq<{ ok: true; proposal: EnrichedBranchProposal }>(`/api/knowledge-tree/proposals/${id}/withdraw`, { method: 'POST', body: '{}' }),
  rejectProposal: (id: number, reason: string) =>
    kreq<{ ok: true; proposal: EnrichedBranchProposal }>(
      `/api/knowledge-tree/proposals/${id}/reject`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    ),
  updateKnowledge: (id: number, payload: { version: number; term?: string; definition?: string; domain_id?: number; why: string } & EntryLinks) =>
    kreq<{ ok: true; entry: KnowledgeEntry; revision: KnowledgeRevision }>(
      `/api/knowledge-tree/knowledge/${id}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  renameDomain: (id: number, payload: { version: number; name: string; why: string }) =>
    kreq<{ ok: true; domain: DomainTreeNode; revision: KnowledgeRevision }>(
      `/api/knowledge-tree/domains/${id}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  setDomainLock: (id: number, locked: boolean) =>
    kreq<{ ok: true; domain: DomainTreeNode }>(
      `/api/knowledge-tree/domains/${id}/lock`,
      { method: 'POST', body: JSON.stringify({ locked }) },
    ),
  setKnowledgeLock: (id: number, locked: boolean) =>
    kreq<{ ok: true; entry: KnowledgeEntry }>(
      `/api/knowledge-tree/knowledge/${id}/lock`,
      { method: 'POST', body: JSON.stringify({ locked }) },
    ),
  listRevisions: (kind: 'knowledge' | 'domain', targetId: number) =>
    kreq<{ revisions: KnowledgeRevision[] }>(`/api/knowledge-tree/revisions?kind=${encodeURIComponent(kind)}&target_id=${encodeURIComponent(String(targetId))}`),
  revertRevision: (revisionId: number, why?: string) =>
    kreq<{ ok: true; kind: 'knowledge' | 'domain'; entry?: KnowledgeEntry; domain?: DomainTreeNode; revision: KnowledgeRevision }>(
      `/api/knowledge-tree/revisions/${revisionId}/revert`,
      { method: 'POST', body: JSON.stringify(why ? { why } : {}) },
    ),
};
