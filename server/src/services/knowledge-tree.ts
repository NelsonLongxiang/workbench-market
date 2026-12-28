/**
 * 知识树 Cordis 域插件服务（服务名 `knowledgeTree`）。
 *
 * 架构与规则：
 *   · 持久化完全落在工作台市场自有的数据台台库（bench = "knowledge-tree"），不新增主库表：
 *       1) meta_domains       系统维护的元领域与元领域知识池（管理/系统可写，全员只读）
 *       2) domains            全团队共养的分叉领域树（parent_id = 0 表示挂在元领域根节点下）
 *       3) knowledge_entries  全团队共养的知识词条（名词 + 解释）
 *       4) growth_events      按全树最大深度 d_max 破层结算的年轮跃迁总账（主键 depth）
 *       5) bs_vars            热态汇总变量（max_depth、rings_total、sum_value 等），可供驾驶舱直接引用
 *   · 不设生长上限；按全树最大深度 d_max 触发倍增与质数年轮累计。
 *   · 所有写操作在进程内经 serial 串行排队，且台库底层按 slug 固定落单工作线程，保证并发分叉不出现重复破层。
 */
import { randomUUID } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import { benchStore, type BenchStore, type DatasetInput } from './bench-store.ts';
import { createBench, getBench } from './bench-registry.ts';
import { depthFormula, milestoneOf, type DepthFormula, type MilestoneProgress } from '../knowledge-tree-math.ts';

export const KNOWLEDGE_TREE_BENCH = 'knowledge-tree';
const META_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;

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

export interface DomainNode {
  id: number;
  parent_id: number;
  depth: number;
  name: string;
  meta_domain_id: string;
  is_depth_breaker: boolean;
  created_by: string;
  created_by_name: string;
  created_at: number;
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
}

export interface GrowthEvent {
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

export interface KnowledgeTreeActor {
  by: string;
  name: string;
}

export interface KnowledgeTreeRefusal {
  ok: false;
  http: 400 | 404 | 409;
  code: string;
  message: string;
}

export interface KnowledgeTreeState {
  bench: string;
  max_depth: number;
  formula: DepthFormula;
  next_depth_preview: DepthFormula;
  milestone: MilestoneProgress;
  totals: {
    meta_active: number;
    domains: number;
    knowledge: number;
    contributors: number;
    growth_events: number;
  };
  updated_at: number;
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

const DATASETS: readonly DatasetInput[] = [
  {
    name: 'meta_domains',
    title: '系统元领域与元领域知识池',
    key: ['id'],
    columns: [
      { name: 'id', type: 'text', label: '元领域标识' },
      { name: 'name', type: 'text', label: '元领域名称', required: true },
      { name: 'category', type: 'text', label: '分类', required: true },
      { name: 'meta_term', type: 'text', label: '元领域知识名词', required: true },
      { name: 'meta_def', type: 'text', label: '元领域知识解释', required: true },
      { name: 'status', type: 'text', label: '状态', required: true, values: { active: '生效中', archived: '已归档' } },
      { name: 'updated_by', type: 'text', label: '维护人', required: true },
      { name: 'updated_at', type: 'integer', label: '更新时间', required: true },
    ],
  },
  {
    name: 'domains',
    title: '全团队共养分叉领域树',
    key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '领域编号', auto: true },
      { name: 'parent_id', type: 'integer', label: '父领域编号', required: true },
      { name: 'depth', type: 'integer', label: '层级深度', required: true },
      { name: 'name', type: 'text', label: '领域名称', required: true },
      { name: 'meta_domain_id', type: 'text', label: '绑定元领域标识', required: true },
      { name: 'is_depth_breaker', type: 'boolean', label: '是否破层节点', required: true },
      { name: 'created_by', type: 'text', label: '创建人标识', required: true },
      { name: 'created_by_name', type: 'text', label: '创建人', required: true },
      { name: 'created_at', type: 'integer', label: '创建时间', required: true },
    ],
  },
  {
    name: 'knowledge_entries',
    title: '知识名词解释库',
    key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '词条编号', auto: true },
      { name: 'domain_id', type: 'integer', label: '所属领域编号', required: true },
      { name: 'term', type: 'text', label: '名词', required: true },
      { name: 'definition', type: 'text', label: '名词解释', required: true },
      { name: 'created_by', type: 'text', label: '创建人标识', required: true },
      { name: 'created_by_name', type: 'text', label: '创建人', required: true },
      { name: 'updated_by', type: 'text', label: '更新人', required: true },
      { name: 'updated_at', type: 'integer', label: '更新时间', required: true },
    ],
  },
  {
    name: 'growth_events',
    title: '最大深度破层与年轮总账',
    key: ['depth'],
    columns: [
      { name: 'depth', type: 'integer', label: '层级深度' },
      { name: 'domain_count', type: 'text', label: '领域计数', required: true },
      { name: 'knowledge_count', type: 'integer', label: '知识计数', required: true },
      { name: 'meta_count', type: 'text', label: '元领域计数', required: true },
      { name: 'meta_knowledge_count', type: 'integer', label: '元领域下知识计数', required: true },
      { name: 'sum_value', type: 'text', label: '合值', required: true },
      { name: 'rings_total', type: 'text', label: '累计年轮', required: true },
      { name: 'rings_added', type: 'text', label: '新增年轮', required: true },
      { name: 'last_prime', type: 'text', label: '已跨最大质数', required: true },
      { name: 'next_prime', type: 'text', label: '下一质数阈值', required: true },
      { name: 'breaker_domain_id', type: 'integer', label: '破层领域编号', required: true },
      { name: 'breaker_domain_name', type: 'text', label: '破层领域名', required: true },
      { name: 'breaker_by', type: 'text', label: '破层人标识', required: true },
      { name: 'breaker_by_name', type: 'text', label: '破层人', required: true },
      { name: 'created_at', type: 'integer', label: '达成时间', required: true },
    ],
  },
];

const SEED_META_DOMAINS: readonly Omit<MetaDomain, 'updated_by' | 'updated_at'>[] = [
  {
    id: 'meta-ontology',
    name: '概念与本体',
    category: '基础元领域',
    meta_term: '范畴边界',
    meta_def: '界定某一知识领域包含哪些核心对象、关系与不变量的结构边界。',
    status: 'active',
  },
  {
    id: 'meta-methodology',
    name: '方法与范式',
    category: '基础元领域',
    meta_term: '可复现路径',
    meta_def: '把隐性经验转化为可传授、可校验、可跨场景迁移的方法论骨架。',
    status: 'active',
  },
  {
    id: 'meta-architecture',
    name: '系统与架构',
    category: '工程元领域',
    meta_term: '上下文边界',
    meta_def: '通过清晰的服务契约与隔离域约束系统复杂度，实现域内聚合、域间解耦。',
    status: 'active',
  },
  {
    id: 'meta-evidence',
    name: '证据与判据',
    category: '治理元领域',
    meta_term: '可证伪断言',
    meta_def: '任何结论必须绑定可核查的原始依据与明确判据，拒绝不可复核的口头经验。',
    status: 'active',
  },
  {
    id: 'meta-collaboration',
    name: '组织与协作',
    category: '组织元领域',
    meta_term: '分工与交接契约',
    meta_def: '明确人机角色之间的权责归属、输入输出格式与异常升级路径。',
    status: 'active',
  },
  {
    id: 'meta-evolution',
    name: '演化与度量',
    category: '演化元领域',
    meta_term: '复利年轮',
    meta_def: '以长期可累积的结构化增量衡量知识体系的深度扩张与真实复用价值。',
    status: 'active',
  },
];

const refuse = (http: KnowledgeTreeRefusal['http'], code: string, message: string): KnowledgeTreeRefusal => ({ ok: false, http, code, message });
const idem = (prefix: string) => `${prefix}-${randomUUID()}`;
const clipText = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function asMeta(r: Record<string, unknown>): MetaDomain {
  return {
    id: String(r.id),
    name: String(r.name),
    category: String(r.category),
    meta_term: String(r.meta_term),
    meta_def: String(r.meta_def),
    status: r.status === 'archived' ? 'archived' : 'active',
    updated_by: String(r.updated_by),
    updated_at: Number(r.updated_at),
  };
}

function asDomain(r: Record<string, unknown>): DomainNode {
  return {
    id: Number(r.id),
    parent_id: Number(r.parent_id),
    depth: Number(r.depth),
    name: String(r.name),
    meta_domain_id: String(r.meta_domain_id),
    is_depth_breaker: Boolean(r.is_depth_breaker),
    created_by: String(r.created_by),
    created_by_name: String(r.created_by_name),
    created_at: Number(r.created_at),
  };
}

function asKnowledge(r: Record<string, unknown>): KnowledgeEntry {
  return {
    id: Number(r.id),
    domain_id: Number(r.domain_id),
    term: String(r.term),
    definition: String(r.definition),
    created_by: String(r.created_by),
    created_by_name: String(r.created_by_name),
    updated_by: String(r.updated_by),
    updated_at: Number(r.updated_at),
  };
}

function asGrowth(r: Record<string, unknown>): GrowthEvent {
  return {
    depth: Number(r.depth),
    domain_count: String(r.domain_count),
    knowledge_count: Number(r.knowledge_count),
    meta_count: String(r.meta_count),
    meta_knowledge_count: Number(r.meta_knowledge_count),
    sum_value: String(r.sum_value),
    rings_total: String(r.rings_total),
    rings_added: String(r.rings_added),
    last_prime: String(r.last_prime),
    next_prime: String(r.next_prime),
    breaker_domain_id: Number(r.breaker_domain_id),
    breaker_domain_name: String(r.breaker_domain_name),
    breaker_by: String(r.breaker_by),
    breaker_by_name: String(r.breaker_by_name),
    created_at: Number(r.created_at),
  };
}

export class KnowledgeTreeService extends Service {
  private initJob: Promise<BenchStore> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(ctx: Context) {
    super(ctx, 'knowledgeTree');
  }

  /** 串行执行复合写操作（建分叉 + 破层结算 + 更新汇总变量），防止并发交错 */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 懒初始化：登记知识树专属台库（防 benchSweep 误清）、建四张数据集并灌入初始元领域与第 0 层年轮 */
  private async store(): Promise<BenchStore> {
    if (!this.initJob) {
      this.initJob = this.bootstrap().catch((e) => {
        this.initJob = null;
        throw e;
      });
    }
    return this.initJob;
  }

  private async bootstrap(): Promise<BenchStore> {
    const now = Date.now();
    if (!getBench(KNOWLEDGE_TREE_BENCH)) {
      try {
        createBench({ slug: KNOWLEDGE_TREE_BENCH, title: '知识树' }, 'system:knowledge-tree', now);
      } catch (e) {
        // 并发启动时另一个调用刚登记上：再核一次
        if (!getBench(KNOWLEDGE_TREE_BENCH)) throw e;
      }
    }
    const s = await benchStore(KNOWLEDGE_TREE_BENCH);
    const existing = new Set((await s.datasets()).map((d) => d.name));
    for (const def of DATASETS) {
      if (!existing.has(def.name)) {
        await s.defineDataset(def, { actor: 'system:knowledge-tree', at: now, note: `初始化知识树数据集 ${def.name}` });
      }
    }

    // 初始系统元领域：空表时自动灌入 6 条默认元领域与元领域知识
    const metaRes = await s.query({ dataset: 'meta_domains', limit: 1 });
    if (metaRes.rows.length === 0) {
      await s.append(
        'meta_domains',
        SEED_META_DOMAINS.map((m) => ({ ...m, updated_by: 'system:knowledge-tree', updated_at: now })),
        { actor: 'system:knowledge-tree', at: now, idemKey: 'ktree-seed-meta-v1', note: '系统初始化默认元领域' },
      );
    }

    // 初始第 0 层年轮记录（d = 0, S_0 = 84, π(84) = 23）
    const growthRes = await s.query({ dataset: 'growth_events', limit: 1 });
    if (growthRes.rows.length === 0) {
      const f0 = depthFormula(0);
      await s.append(
        'growth_events',
        [{
          depth: 0,
          domain_count: f0.domain_count,
          knowledge_count: f0.knowledge_count,
          meta_count: f0.meta_count,
          meta_knowledge_count: f0.meta_knowledge_count,
          sum_value: f0.sum_value,
          rings_total: f0.rings_total,
          rings_added: f0.rings_added,
          last_prime: f0.last_prime,
          next_prime: f0.next_prime,
          breaker_domain_id: 0,
          breaker_domain_name: '元领域（系统根）',
          breaker_by: 'system:knowledge-tree',
          breaker_by_name: '系统',
          created_at: now,
        }],
        { actor: 'system:knowledge-tree', at: now, idemKey: 'ktree-seed-depth0-v1', note: '建立初始元领域（第 0 层）' },
      );
      await this.syncVars(s, 0, f0, 0, 0, 'system:knowledge-tree', now);
    }
    return s;
  }

  private async upsertVar(s: BenchStore, key: string, value: string, by: string, atIso: string): Promise<void> {
    const cur = await s.varGet(key);
    if (!cur) {
      await s.varInsert({ key, kind: 'var', value, by, owner: 'system:knowledge-tree', at: atIso });
      return;
    }
    if (cur.value === value) return;
    const ok = await s.varUpdate({ key, expected: cur.revision, kind: 'var', value, by, owner: 'system:knowledge-tree', at: atIso });
    if (!ok) {
      const fresh = await s.varGet(key);
      if (fresh) await s.varUpdate({ key, expected: fresh.revision, kind: 'var', value, by, owner: 'system:knowledge-tree', at: atIso });
    }
  }

  /** 将热态摘要同步到本台 bs_vars，供驾驶舱指标卡直接引用 */
  private async syncVars(s: BenchStore, maxDepth: number, formula: DepthFormula, domains: number, knowledge: number, by: string, now: number): Promise<void> {
    const atIso = new Date(now).toISOString();
    await this.upsertVar(s, 'max_depth', String(maxDepth), by, atIso);
    await this.upsertVar(s, 'rings_total', formula.rings_total, by, atIso);
    await this.upsertVar(s, 'sum_value', formula.sum_value, by, atIso);
    await this.upsertVar(s, 'domain_nodes', String(domains), by, atIso);
    await this.upsertVar(s, 'knowledge_total', String(knowledge), by, atIso);
  }

  private async allMeta(s: BenchStore): Promise<MetaDomain[]> {
    const res = await s.query({ dataset: 'meta_domains', sort: [{ col: 'id', dir: 'asc' }], limit: 5000 });
    return res.rows.map(asMeta);
  }

  private async allDomains(s: BenchStore): Promise<DomainNode[]> {
    const res = await s.query({ dataset: 'domains', sort: [{ col: 'id', dir: 'asc' }], limit: 5000 });
    return res.rows.map(asDomain);
  }

  private async allKnowledge(s: BenchStore): Promise<KnowledgeEntry[]> {
    const res = await s.query({ dataset: 'knowledge_entries', sort: [{ col: 'id', dir: 'asc' }], limit: 5000 });
    return res.rows.map(asKnowledge);
  }

  private async allGrowth(s: BenchStore): Promise<GrowthEvent[]> {
    const res = await s.query({ dataset: 'growth_events', sort: [{ col: 'depth', dir: 'asc' }], limit: 5000 });
    return res.rows.map(asGrowth);
  }

  async getState(): Promise<KnowledgeTreeState> {
    const s = await this.store();
    const [meta, domains, knowledge, events] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
      this.allGrowth(s),
    ]);
    const maxDepth = events.reduce((m, e) => Math.max(m, e.depth), 0);
    const formula = depthFormula(maxDepth);
    const nextPreview = depthFormula(maxDepth + 1);
    const contributors = new Set<string>();
    for (const d of domains) contributors.add(d.created_by);
    for (const k of knowledge) contributors.add(k.created_by);
    const lastAt = Math.max(
      ...events.map((e) => e.created_at),
      ...domains.map((d) => d.created_at),
      ...knowledge.map((k) => k.updated_at),
      0,
    );
    return {
      bench: KNOWLEDGE_TREE_BENCH,
      max_depth: maxDepth,
      formula,
      next_depth_preview: nextPreview,
      milestone: milestoneOf(formula.rings_total),
      totals: {
        meta_active: meta.filter((m) => m.status === 'active').length,
        domains: domains.length,
        knowledge: knowledge.length,
        contributors: contributors.size,
        growth_events: events.length,
      },
      updated_at: lastAt,
    };
  }

  async listMeta(): Promise<MetaDomain[]> {
    const s = await this.store();
    return this.allMeta(s);
  }

  async getRings(): Promise<{ max_depth: number; formula: DepthFormula; milestone: MilestoneProgress; events: GrowthEvent[]; contributors: { by: string; name: string; branches: number; knowledge: number; breakthroughs: number }[] }> {
    const s = await this.store();
    const [domains, knowledge, events] = await Promise.all([
      this.allDomains(s),
      this.allKnowledge(s),
      this.allGrowth(s),
    ]);
    const maxDepth = events.reduce((m, e) => Math.max(m, e.depth), 0);
    const formula = depthFormula(maxDepth);
    const board = new Map<string, { by: string; name: string; branches: number; knowledge: number; breakthroughs: number }>();
    const touch = (by: string, name: string) => {
      let cur = board.get(by);
      if (!cur) { cur = { by, name: name || by, branches: 0, knowledge: 0, breakthroughs: 0 }; board.set(by, cur); }
      return cur;
    };
    for (const d of domains) {
      const c = touch(d.created_by, d.created_by_name);
      c.branches++;
      if (d.is_depth_breaker) c.breakthroughs++;
    }
    for (const k of knowledge) touch(k.created_by, k.created_by_name).knowledge++;
    const contributors = [...board.values()].sort((a, b) => (b.breakthroughs * 5 + b.branches * 2 + b.knowledge) - (a.breakthroughs * 5 + a.branches * 2 + a.knowledge));
    return { max_depth: maxDepth, formula, milestone: milestoneOf(formula.rings_total), events, contributors };
  }

  async getTree(opts: { q?: string; depth?: number; meta_domain_id?: string } = {}): Promise<{
    max_depth: number;
    meta_domains: MetaDomain[];
    domains: (DomainNode & { knowledge_count: number; knowledge: KnowledgeEntry[] })[];
    matched_ids: number[] | null;
  }> {
    const s = await this.store();
    const [meta, domains, knowledge, events] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
      this.allGrowth(s),
    ]);
    const maxDepth = events.reduce((m, e) => Math.max(m, e.depth), 0);
    const kByDomain = new Map<number, KnowledgeEntry[]>();
    for (const k of knowledge) {
      const arr = kByDomain.get(k.domain_id);
      if (arr) arr.push(k); else kByDomain.set(k.domain_id, [k]);
    }
    const metaMap = new Map(meta.map((m) => [m.id, m]));
    const full = domains.map((d) => {
      const list = kByDomain.get(d.id) ?? [];
      return { ...d, knowledge_count: list.length, knowledge: list };
    });

    const q = (opts.q ?? '').trim().toLowerCase();
    const hasFilter = Boolean(q) || opts.depth !== undefined || Boolean(opts.meta_domain_id);
    let matchedIds: number[] | null = null;
    if (hasFilter) {
      matchedIds = full.filter((d) => {
        if (opts.depth !== undefined && d.depth !== opts.depth) return false;
        if (opts.meta_domain_id && d.meta_domain_id !== opts.meta_domain_id) return false;
        if (!q) return true;
        const m = metaMap.get(d.meta_domain_id);
        return d.name.toLowerCase().includes(q)
          || d.created_by_name.toLowerCase().includes(q)
          || Boolean(m && (m.name.toLowerCase().includes(q) || m.meta_term.toLowerCase().includes(q) || m.meta_def.toLowerCase().includes(q)))
          || d.knowledge.some((k) => k.term.toLowerCase().includes(q) || k.definition.toLowerCase().includes(q));
      }).map((d) => d.id);
    }
    return { max_depth: maxDepth, meta_domains: meta, domains: full, matched_ids: matchedIds };
  }

  async previewBranch(parentId: number): Promise<{ ok: true; preview: BranchPreview } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(parentId) || parentId < 0) return refuse(400, 'parent_invalid', '父领域编号须为非负整数（0 代表元领域根节点）');
    const s = await this.store();
    const [domains, events] = await Promise.all([this.allDomains(s), this.allGrowth(s)]);
    const maxDepth = events.reduce((m, e) => Math.max(m, e.depth), 0);
    let parentDepth = 0;
    let parentName = '元领域（系统根）';
    if (parentId > 0) {
      const p = domains.find((d) => d.id === parentId);
      if (!p) return refuse(404, 'parent_not_found', `父领域 #${parentId} 不存在`);
      parentDepth = p.depth;
      parentName = p.name;
    }
    const newDepth = parentDepth + 1;
    const willBreak = newDepth > maxDepth;
    return {
      ok: true,
      preview: {
        parent_id: parentId,
        parent_name: parentName,
        parent_depth: parentDepth,
        new_depth: newDepth,
        current_max_depth: maxDepth,
        will_break_depth: willBreak,
        next_formula: willBreak ? depthFormula(newDepth) : null,
      },
    };
  }

  /** 系统/管理员维护元领域与元领域知识池 */
  async upsertMeta(
    input: { id?: unknown; name?: unknown; category?: unknown; meta_term?: unknown; meta_def?: unknown; status?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
  ): Promise<{ ok: true; meta: MetaDomain; created: boolean } | KnowledgeTreeRefusal> {
    const id = clipText(input.id, 48);
    if (!META_ID_RE.test(id)) return refuse(400, 'meta_id_invalid', '元领域标识须为小写字母开头的字母、数字或连字符（1～48 字符）');
    const name = clipText(input.name, 64);
    const category = clipText(input.category, 48) || '通用元领域';
    const metaTerm = clipText(input.meta_term, 80);
    const metaDef = clipText(input.meta_def, 2000);
    const status = input.status === 'archived' ? 'archived' : 'active';
    if (!name) return refuse(400, 'meta_name_required', '元领域名称不能为空');
    if (!metaTerm || !metaDef) return refuse(400, 'meta_knowledge_required', '元领域知识的名词与解释均不能为空');

    return this.serial(async () => {
      const s = await this.store();
      const existing = (await this.allMeta(s)).find((m) => m.id === id);
      if (existing) {
        await s.snapshot('meta_domains', { actor: actor.by, at: now, note: `更新元领域 ${id} 前快照` });
      }
      const row: MetaDomain = {
        id,
        name,
        category,
        meta_term: metaTerm,
        meta_def: metaDef,
        status,
        updated_by: actor.by,
        updated_at: now,
      };
      await s.upsert('meta_domains', [row], { actor: actor.by, at: now, idemKey: idem('ktree-meta'), note: `${existing ? '更新' : '新建'}元领域 ${id}` });
      return { ok: true as const, meta: row, created: !existing };
    });
  }

  /** 全团队共养：创建新分叉领域（必绑系统元领域知识 + 至少 1 条知识名词解释；按全树最大深度触发破层与年轮增长） */
  async createBranch(
    input: { parent_id?: unknown; name?: unknown; meta_domain_id?: unknown; initial_knowledge?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
  ): Promise<{ ok: true; domain: DomainNode; knowledge: KnowledgeEntry[]; growth_event: GrowthEvent | null; state: KnowledgeTreeState } | KnowledgeTreeRefusal> {
    const parentId = typeof input.parent_id === 'number' && Number.isInteger(input.parent_id) && input.parent_id >= 0 ? input.parent_id : -1;
    if (parentId < 0) return refuse(400, 'parent_invalid', '父领域编号须为非负整数（0 表示从元领域根分叉）');
    const name = clipText(input.name, 80);
    if (!name) return refuse(400, 'domain_name_required', '新分叉领域名称不能为空');
    const metaDomainId = clipText(input.meta_domain_id, 48);
    if (!metaDomainId) return refuse(400, 'meta_domain_required', '每个分叉必须绑定一条系统维护的元领域知识');

    const rawItems = Array.isArray(input.initial_knowledge) ? input.initial_knowledge : [];
    const parsedItems: { term: string; definition: string }[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const term = clipText(o.term, 120);
      const definition = clipText(o.definition, 4000);
      if (term && definition) parsedItems.push({ term, definition });
    }
    if (parsedItems.length === 0) return refuse(400, 'knowledge_required', '创建新分叉时至少需填写 1 条有效知识（名词 + 解释）');
    if (parsedItems.length > 50) return refuse(400, 'knowledge_too_many', '单次分叉最多同时附带 50 条知识');

    return this.serial(async () => {
      const s = await this.store();
      const [meta, domains, knowledgeAll, events] = await Promise.all([
        this.allMeta(s),
        this.allDomains(s),
        this.allKnowledge(s),
        this.allGrowth(s),
      ]);

      const boundMeta = meta.find((m) => m.id === metaDomainId && m.status === 'active');
      if (!boundMeta) return refuse(400, 'meta_domain_invalid', `系统元领域「${metaDomainId}」不存在或已归档`);

      let parentDepth = 0;
      if (parentId > 0) {
        const parent = domains.find((d) => d.id === parentId);
        if (!parent) return refuse(404, 'parent_not_found', `父领域 #${parentId} 不存在`);
        parentDepth = parent.depth;
      }

      const dupSibling = domains.find((d) => d.parent_id === parentId && d.name.toLowerCase() === name.toLowerCase());
      if (dupSibling) return refuse(409, 'domain_duplicate', `同父节点下已存在同名分叉领域「${name}」`);

      const currentMaxDepth = events.reduce((m, e) => Math.max(m, e.depth), 0);
      const newDepth = parentDepth + 1;
      const isBreaker = newDepth > currentMaxDepth;

      const domainRes = await s.append(
        'domains',
        [{
          parent_id: parentId,
          depth: newDepth,
          name,
          meta_domain_id: boundMeta.id,
          is_depth_breaker: isBreaker,
          created_by: actor.by,
          created_by_name: actor.name,
          created_at: now,
        }],
        { actor: actor.by, at: now, idemKey: idem('ktree-branch'), note: `新增分叉领域「${name}」（第 ${newDepth} 层）` },
      );
      const domainId = domainRes.ids?.[0];
      if (!domainId) throw new Error('台库未返回新建分叉领域的编号');

      const domain: DomainNode = {
        id: domainId,
        parent_id: parentId,
        depth: newDepth,
        name,
        meta_domain_id: boundMeta.id,
        is_depth_breaker: isBreaker,
        created_by: actor.by,
        created_by_name: actor.name,
        created_at: now,
      };

      const knowRes = await s.append(
        'knowledge_entries',
        parsedItems.map((it) => ({
          domain_id: domainId,
          term: it.term,
          definition: it.definition,
          created_by: actor.by,
          created_by_name: actor.name,
          updated_by: actor.by,
          updated_at: now,
        })),
        { actor: actor.by, at: now, idemKey: idem('ktree-know'), note: `为领域「${name}」写入 ${parsedItems.length} 条知识` },
      );
      const knowledge: KnowledgeEntry[] = parsedItems.map((it, idx) => ({
        id: knowRes.ids?.[idx] ?? 0,
        domain_id: domainId,
        term: it.term,
        definition: it.definition,
        created_by: actor.by,
        created_by_name: actor.name,
        updated_by: actor.by,
        updated_at: now,
      }));

      let growthEvent: GrowthEvent | null = null;
      const finalMaxDepth = isBreaker ? newDepth : currentMaxDepth;
      const formula = depthFormula(finalMaxDepth);

      if (isBreaker) {
        growthEvent = {
          depth: newDepth,
          domain_count: formula.domain_count,
          knowledge_count: formula.knowledge_count,
          meta_count: formula.meta_count,
          meta_knowledge_count: formula.meta_knowledge_count,
          sum_value: formula.sum_value,
          rings_total: formula.rings_total,
          rings_added: formula.rings_added,
          last_prime: formula.last_prime,
          next_prime: formula.next_prime,
          breaker_domain_id: domainId,
          breaker_domain_name: name,
          breaker_by: actor.by,
          breaker_by_name: actor.name,
          created_at: now,
        };
        await s.append('growth_events', [growthEvent], {
          actor: actor.by,
          at: now,
          idemKey: `ktree-depth-${newDepth}`,
          note: `突破第 ${newDepth} 层：合值 ${formula.sum_value}，新增 ${formula.rings_added} 圈年轮`,
        });
      }

      await this.syncVars(s, finalMaxDepth, formula, domains.length + 1, knowledgeAll.length + knowledge.length, actor.by, now);
      const state = await this.getState();
      return { ok: true as const, domain, knowledge, growth_event: growthEvent, state };
    });
  }

  /** 全团队共养：向已有领域补充知识名词解释 */
  async addKnowledge(
    input: { domain_id?: unknown; term?: unknown; definition?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
  ): Promise<{ ok: true; entry: KnowledgeEntry } | KnowledgeTreeRefusal> {
    const domainId = typeof input.domain_id === 'number' && Number.isInteger(input.domain_id) && input.domain_id > 0 ? input.domain_id : 0;
    if (!domainId) return refuse(400, 'domain_id_invalid', '所属领域编号须为正整数');
    const term = clipText(input.term, 120);
    const definition = clipText(input.definition, 4000);
    if (!term || !definition) return refuse(400, 'knowledge_required', '知识的名词与解释均不能为空');

    return this.serial(async () => {
      const s = await this.store();
      const [domains, knowledgeAll, events] = await Promise.all([
        this.allDomains(s),
        this.allKnowledge(s),
        this.allGrowth(s),
      ]);
      const target = domains.find((d) => d.id === domainId);
      if (!target) return refuse(404, 'domain_not_found', `领域 #${domainId} 不存在`);
      const dup = knowledgeAll.find((k) => k.domain_id === domainId && k.term.toLowerCase() === term.toLowerCase());
      if (dup) return refuse(409, 'term_duplicate', `领域「${target.name}」下已存在名词「${term}」`);

      const res = await s.append(
        'knowledge_entries',
        [{
          domain_id: domainId,
          term,
          definition,
          created_by: actor.by,
          created_by_name: actor.name,
          updated_by: actor.by,
          updated_at: now,
        }],
        { actor: actor.by, at: now, idemKey: idem('ktree-entry'), note: `领域「${target.name}」补充知识「${term}」` },
      );
      const entry: KnowledgeEntry = {
        id: res.ids?.[0] ?? 0,
        domain_id: domainId,
        term,
        definition,
        created_by: actor.by,
        created_by_name: actor.name,
        updated_by: actor.by,
        updated_at: now,
      };
      const maxDepth = events.reduce((m, e) => Math.max(m, e.depth), 0);
      await this.syncVars(s, maxDepth, depthFormula(maxDepth), domains.length, knowledgeAll.length + 1, actor.by, now);
      return { ok: true as const, entry };
    });
  }
}
