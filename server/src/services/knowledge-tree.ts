/**
 * 知识树 Cordis 域插件服务（服务名 `knowledgeTree`）。
 *
 * 架构与规则：
 *   · 持久化完全落在工作台市场自有的数据台台库（bench = "knowledge-tree"），不新增主库表：
 *       1) meta_domains       系统维护的元领域与元领域知识池（管理/系统可写，全员只读）
 *       2) domains            全团队共养的分叉领域树（parent_id = 0 表示挂在元领域根节点下，撤回只软标 status=withdrawn）
 *       3) knowledge_entries  全团队共养的知识词条（名词 + 解释，撤回只软标 status=withdrawn）
 *          词条之间的指向（superseded_by 被哪一条取代、see_also 另见）与别名（aliases）也在这张表上，核法见 ../knowledge-tree-links.ts
 *       4) growth_events      破层与撤回年轮总账（自增主键 id，支持记录破层、撤回回退与恢复）
 *       5) bs_vars            热态汇总变量（max_depth、rings_total、sum_value 等），可供驾驶舱直接引用
 *   · 不设生长上限；最大深度永远由当前生效的 domains 表实时算出，启动时与每次写之前自动核账补齐，中断后重启账目一致。
 *   · 所有全表读取均走按主键游标分页，突破 5,000 行查询上限；触及台库上限时明确报错「满了」。
 *   · 文本字段严格校验字数上限，超长直接回 400 并点名字段与上限，绝不悄悄截断。
 */
import { randomUUID } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import { benchStore, type BenchStore, type DatasetInput } from './bench-store.ts';
import { createBench, getBench } from './bench-registry.ts';
import { depthFormula, milestoneOf, realRingsFormula, type DepthFormula, type MilestoneProgress, type RealRingsFormula } from '../knowledge-tree-math.ts';
import { looksLikeSecret } from '../knowledge-tree-guard.ts';
import {
  MAX_ALIASES, MAX_SEE_ALSO, aliasesBeside, clash, linkDiff, linkView, nameTaken, packList, readIds, readLinks, readTexts, successorOf, supersedeLoop,
  type EntryLinks, type LinkView,
} from '../knowledge-tree-links.ts';
import { amountText, nearest, prepare, type AmountChange, type DiffPiece, type Known } from '../knowledge-tree-diff.ts';
import type { KnowledgeTrailService, Touch } from './knowledge-trail.ts';

export const KNOWLEDGE_TREE_BENCH = 'knowledge-tree';
/** 非管理员本人撤回后的自助撤销窗口：5 分钟 */
export const SELF_RESTORE_WINDOW_MS = 5 * 60 * 1000;
/** MCP 单个会话每小时最多写入次数 */
export const MCP_HOURLY_WRITE_LIMIT = 60;
/** 单个会话/成员最多同时挂起的待审分叉数 */
export const MAX_PENDING_PROPOSALS = 5;
/** mcp_write_ops 幂等与频控台账保留期：7 天 */
export const MCP_WRITE_OPS_RETENTION_MS = 7 * 86_400_000;
const META_ID_RE = /^[a-z][a-z0-9-]{0,47}$/;
const PAGE_SIZE = 5000;

export const TEXT_LIMITS = {
  meta_id: 48,
  meta_name: 64,
  meta_category: 48,
  meta_term: 80,
  meta_def: 2000,
  domain_name: 80,
  term: 120,
  definition: 4000,
  request_id: 96,
  why: 200,
  reject_reason: 500,
} as const;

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
  status: 'active' | 'withdrawn';
  withdrawn_by: string;
  withdrawn_at: number;
  request_id: string;
  version: number;
  locked: boolean;
  locked_by: string;
  locked_at: number;
  updated_by: string;
  updated_by_name: string;
  updated_at: number;
  proposed_by: string;
  proposed_by_name: string;
  approved_by: string;
  approved_by_name: string;
}

export interface KnowledgeEntry {
  id: number;
  domain_id: number;
  term: string;
  definition: string;
  created_by: string;
  created_by_name: string;
  updated_by: string;
  updated_by_name: string;
  updated_at: number;
  status: 'active' | 'withdrawn';
  withdrawn_by: string;
  withdrawn_at: number;
  version: number;
  locked: boolean;
  locked_by: string;
  locked_at: number;
  request_id: string;
  /** 写下的「被哪一条取代」（0 = 没有）；现在实际以哪条为准，读的时候用 successorOf 算 */
  superseded_by: number;
  /** 另见哪几条 */
  see_also: number[];
  /** 也叫什么：搜这些说法也找得到这条 */
  aliases: string[];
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
  request_id: string;
  reverted_from_revision_id: number;
  /** 这次把词条从哪根枝挪到哪根枝；没挪是 0 */
  before_domain_id: number;
  after_domain_id: number;
  /** 这次改了指向或别名：只写改到的那几项；没改是 null */
  before_links: EntryLinks | null;
  after_links: EntryLinks | null;
}

/** 给人看的留底：挪枝的那一行带上两头的枝名 */
export interface KnowledgeRevisionView extends KnowledgeRevision {
  before_domain_name: string;
  after_domain_name: string;
}

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

/** 新枝首批词条里的一条。没有 knowledge_id 的是新写的；有的是树上已有的那条，长枝时整条挪过去（编号和改动记录都留着），
 *  内容一直以树上的为准：term 只是提请那一刻的名字，version 是那一刻的版本 */
export interface InitialEntry {
  term: string;
  definition: string;
  knowledge_id?: number;
  version?: number;
}

export interface BranchProposal {
  id: number;
  parent_id: number;
  name: string;
  meta_domain_id: string;
  initial_knowledge: InitialEntry[];
  why: string;
  request_id: string;
  status: ProposalStatus;
  proposed_by: string;
  proposed_by_name: string;
  proposed_at: number;
  decided_by: string;
  decided_by_name: string;
  decided_at: number;
  reject_reason: string;
  created_domain_id: number;
}

/** 树上和新写的这条相近的一条：不是同一个名字，就是解释大半一样 */
export interface NearEntry {
  knowledge_id: number;
  domain_id: number;
  domain_name: string;
  term: string;
  definition: string;
  /** 解释一字不差 */
  same: boolean;
  /** 逐字对的结果；只是名字一样、说的不是一回事时没有 */
  pieces: DiffPiece[] | null;
  /** 数量不一样的几处 */
  amounts: AmountChange[];
}

/** 读出来的首批一条。要迁入的，名字和解释是树上现在的，写明在哪根枝、第几版、为什么迁不进来 */
export interface ShownInitialEntry extends InitialEntry {
  from?: { domain_id: number; domain_name: string; version: number; /** 提请之后又改过 */ changed: boolean };
  problem?: string;
  near?: NearEntry;
}

export interface EnrichedBranchProposal extends Omit<BranchProposal, 'initial_knowledge'> {
  initial_knowledge: ShownInitialEntry[];
  parent_path: string[];
  meta_domain_name: string;
  depth: number;
}

/** MCP 搜索结果里的一条 */
export interface KnowledgeTreeSearchItem extends LinkView {
  kind: 'domain' | 'knowledge';
  id: number;
  domain_id?: number;
  name: string;
  definition: string;
  definition_remaining?: number;
  version: number;
  locked: boolean;
  path: string[];
  meta_domain: string;
  category: string;
  knowledge_count?: number;
  created_by_name: string;
  /** 搜中的是别名：是哪一个 */
  matched_alias?: string;
  /** 这条自己没搜中，是搜中的那条已被它取代才带出来的 */
  matched_via?: { id: number; term: string };
}

interface McpWriteOp {
  id: number;
  session_key: string;
  request_id: string;
  op: string;
  payload_digest: string;
  target_kind: string;
  target_id: number;
  result_json: string;
  created_at: number;
}

export type GrowthEventType = 'breakthrough' | 'withdraw' | 'restore';

export interface GrowthEvent {
  id: number;
  event_type: GrowthEventType;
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
  /** 是哪一家（person、dsh、claude-code……）、它自己报的名字：只记进流水，不参与判断 */
  harness?: string;
  said?: string;
}

export interface KnowledgeTreeRefusal {
  ok: false;
  http: 400 | 403 | 404 | 409 | 429 | 507;
  code: string;
  message: string;
  field?: string;
  max_length?: number;
  current?: Record<string, unknown>;
  existing?: Record<string, unknown>;
}

export interface KnowledgeTreeState {
  bench: string;
  max_depth: number;
  formula: DepthFormula;
  real_rings: RealRingsFormula;
  next_depth_preview: DepthFormula;
  milestone: MilestoneProgress;
  formula_milestone: MilestoneProgress;
  totals: {
    meta_active: number;
    domains: number;
    knowledge: number;
    contributors: number;
    growth_events: number;
    pending_proposals: number;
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
      { name: 'status', type: 'text', label: '状态' },
      { name: 'withdrawn_by', type: 'text', label: '撤回人' },
      { name: 'withdrawn_at', type: 'integer', label: '撤回时间' },
      { name: 'request_id', type: 'text', label: '请求幂等号' },
      { name: 'version', type: 'integer', label: '版本号' },
      { name: 'locked', type: 'boolean', label: '是否锁定' },
      { name: 'locked_by', type: 'text', label: '锁定人' },
      { name: 'locked_at', type: 'integer', label: '锁定时间' },
      { name: 'updated_by', type: 'text', label: '最近更新人标识' },
      { name: 'updated_by_name', type: 'text', label: '最近更新人' },
      { name: 'updated_at', type: 'integer', label: '最近更新时间' },
      { name: 'proposed_by', type: 'text', label: '提议人标识' },
      { name: 'proposed_by_name', type: 'text', label: '提议人' },
      { name: 'approved_by', type: 'text', label: '审批人标识' },
      { name: 'approved_by_name', type: 'text', label: '审批人' },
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
      { name: 'status', type: 'text', label: '状态' },
      { name: 'withdrawn_by', type: 'text', label: '撤回人' },
      { name: 'withdrawn_at', type: 'integer', label: '撤回时间' },
      { name: 'version', type: 'integer', label: '版本号' },
      { name: 'locked', type: 'boolean', label: '是否锁定' },
      { name: 'locked_by', type: 'text', label: '锁定人' },
      { name: 'locked_at', type: 'integer', label: '锁定时间' },
      { name: 'updated_by_name', type: 'text', label: '最近更新人' },
      { name: 'request_id', type: 'text', label: '请求幂等号' },
      { name: 'superseded_by', type: 'integer', label: '被哪一条取代' },
      { name: 'see_also', type: 'text', label: '另见的词条编号 JSON' },
      { name: 'aliases', type: 'text', label: '别名 JSON' },
    ],
  },
  {
    name: 'knowledge_revisions',
    title: '知识树修改留底记录',
    key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '留底编号', auto: true },
      { name: 'target_kind', type: 'text', label: '对象类型', required: true },
      { name: 'target_id', type: 'integer', label: '对象编号', required: true },
      { name: 'domain_id', type: 'integer', label: '所属领域编号', required: true },
      { name: 'from_version', type: 'integer', label: '改前版本', required: true },
      { name: 'to_version', type: 'integer', label: '改后版本', required: true },
      { name: 'before_term', type: 'text', label: '改前名词或领域名', required: true },
      { name: 'before_definition', type: 'text', label: '改前解释' },
      { name: 'after_term', type: 'text', label: '改后名词或领域名', required: true },
      { name: 'after_definition', type: 'text', label: '改后解释' },
      { name: 'why', type: 'text', label: '修改原因', required: true },
      { name: 'actor_by', type: 'text', label: '操作人标识', required: true },
      { name: 'actor_name', type: 'text', label: '操作人', required: true },
      { name: 'created_at', type: 'integer', label: '修改时间', required: true },
      { name: 'request_id', type: 'text', label: '请求幂等号' },
      { name: 'reverted_from_revision_id', type: 'integer', label: '退回来源留底编号' },
      { name: 'before_domain_id', type: 'integer', label: '挪枝前的领域编号' },
      { name: 'after_domain_id', type: 'integer', label: '挪枝后的领域编号' },
      { name: 'before_links', type: 'text', label: '改前的指向与别名 JSON' },
      { name: 'after_links', type: 'text', label: '改后的指向与别名 JSON' },
    ],
  },
  {
    name: 'branch_proposals',
    title: '知识树待审分叉申请',
    key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '申请编号', auto: true },
      { name: 'parent_id', type: 'integer', label: '父领域编号', required: true },
      { name: 'name', type: 'text', label: '拟建领域名', required: true },
      { name: 'meta_domain_id', type: 'text', label: '绑定元领域标识', required: true },
      { name: 'initial_knowledge_json', type: 'text', label: '首批名词解释 JSON', required: true },
      { name: 'why', type: 'text', label: '申请理由', required: true },
      { name: 'request_id', type: 'text', label: '请求幂等号' },
      { name: 'status', type: 'text', label: '审批状态', required: true },
      { name: 'proposed_by', type: 'text', label: '提议人标识', required: true },
      { name: 'proposed_by_name', type: 'text', label: '提议人', required: true },
      { name: 'proposed_at', type: 'integer', label: '提议时间', required: true },
      { name: 'decided_by', type: 'text', label: '审批人标识' },
      { name: 'decided_by_name', type: 'text', label: '审批人' },
      { name: 'decided_at', type: 'integer', label: '审批时间' },
      { name: 'reject_reason', type: 'text', label: '不同意原因' },
      { name: 'created_domain_id', type: 'integer', label: '已长出领域编号' },
      { name: 'real_status', type: 'text', label: '实际状态（旧版认不得的才写）' },
    ],
  },
  {
    name: 'mcp_write_ops',
    title: '知识树写入幂等与频控台账',
    key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '记录编号', auto: true },
      { name: 'session_key', type: 'text', label: '会话标识', required: true },
      { name: 'request_id', type: 'text', label: '请求幂等号', required: true },
      { name: 'op', type: 'text', label: '操作类型', required: true },
      { name: 'payload_digest', type: 'text', label: '载荷摘要', required: true },
      { name: 'target_kind', type: 'text', label: '对象类型', required: true },
      { name: 'target_id', type: 'integer', label: '对象编号', required: true },
      { name: 'result_json', type: 'text', label: '应答快照', required: true },
      { name: 'created_at', type: 'integer', label: '写入时间', required: true },
    ],
  },
  {
    name: 'growth_events',
    title: '最大深度破层与年轮总账',
    key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '记录编号', auto: true },
      { name: 'event_type', type: 'text', label: '事件类型', required: true },
      { name: 'depth', type: 'integer', label: '层级深度', required: true },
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

const refuse = (
  http: KnowledgeTreeRefusal['http'],
  code: string,
  message: string,
  extra?: { field?: string; max_length?: number; current?: Record<string, unknown>; existing?: Record<string, unknown> },
): KnowledgeTreeRefusal => ({ ok: false, http, code, message, ...extra });

/** 拒绝包含疑似口令、令牌、密钥的写入内容：只报字段名，绝不回显内容 */
function checkNoSecret(value: string, fieldKey: string, fieldLabel: string): KnowledgeTreeRefusal | null {
  if (!looksLikeSecret(value)) return null;
  return refuse(400, 'secret_content_rejected', `「${fieldLabel}」疑似包含口令、令牌或密钥，已拒绝写入；知识树只收通用说明，不存凭据`, { field: fieldKey });
}

const idem = (prefix: string) => `${prefix}-${randomUUID()}`;
const charLen = (s: string): number => [...s].length;

/** 严格文本校验：超长直接拒收并报出字段与字数上限，绝不悄悄截断 */
function checkText(
  v: unknown,
  fieldKey: string,
  fieldLabel: string,
  max: number,
  opts: { required?: boolean; fallback?: string } = {},
): { ok: true; value: string } | { ok: false; refusal: KnowledgeTreeRefusal } {
  const raw = typeof v === 'string' ? v.trim() : '';
  const value = raw || (opts.fallback ?? '');
  if (opts.required && !value) {
    return { ok: false, refusal: refuse(400, `${fieldKey}_required`, `「${fieldLabel}」不能为空`, { field: fieldKey, max_length: max }) };
  }
  const len = charLen(value);
  if (len > max) {
    return {
      ok: false,
      refusal: refuse(400, 'text_too_long', `「${fieldLabel}」最多 ${max} 个字（当前 ${len} 个字）`, { field: fieldKey, max_length: max }),
    };
  }
  return { ok: true, value };
}

/** 要挪去的那根枝。元领域（含树根）由管理员维护，词条不往里放 */
function checkMoveTarget(v: unknown): { ok: true; value: number | undefined } | { ok: false; refusal: KnowledgeTreeRefusal } {
  if (v === undefined) return { ok: true, value: undefined };
  if (v === 0 || (typeof v === 'string' && META_ID_RE.test(v))) {
    return { ok: false, refusal: refuse(400, 'meta_domain_readonly', '元领域由管理员维护，词条不能挪进去；domain_id 填一根分叉领域的编号（正整数）', { field: 'domain_id' }) };
  }
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
    return { ok: false, refusal: refuse(400, 'domain_id_invalid', '要挪去的领域编号须为正整数', { field: 'domain_id' }) };
  }
  return { ok: true, value: v };
}

/** 指向与别名的写法对不对（指得到指不到、兜不兜圈，读了树再核，见 checkPointers） */
function checkLinks(input: { superseded_by?: unknown; see_also?: unknown; aliases?: unknown }):
  | { ok: true; value: EntryLinks }
  | { ok: false; refusal: KnowledgeTreeRefusal } {
  const out: EntryLinks = {};
  const bad = (refusal: KnowledgeTreeRefusal) => ({ ok: false as const, refusal });
  if (input.superseded_by !== undefined) {
    if (typeof input.superseded_by !== 'number' || !Number.isSafeInteger(input.superseded_by) || input.superseded_by < 0) {
      return bad(refuse(400, 'superseded_by_invalid', 'superseded_by 填取代它的那条词条的编号（正整数）；填 0 是去掉这个标记', { field: 'superseded_by' }));
    }
    out.superseded_by = input.superseded_by;
  }
  if (input.see_also !== undefined) {
    if (!Array.isArray(input.see_also) || input.see_also.some((x) => typeof x !== 'number' || !Number.isSafeInteger(x) || x <= 0)) {
      return bad(refuse(400, 'see_also_invalid', 'see_also 填词条编号的列表，如 [3, 8]；填 [] 是清空', { field: 'see_also' }));
    }
    const ids = [...new Set(input.see_also as number[])];
    if (ids.length > MAX_SEE_ALSO) return bad(refuse(400, 'see_also_too_many', `「另见」最多 ${MAX_SEE_ALSO} 条（当前 ${ids.length} 条）`, { field: 'see_also' }));
    out.see_also = ids;
  }
  if (input.aliases !== undefined) {
    if (!Array.isArray(input.aliases)) return bad(refuse(400, 'aliases_invalid', 'aliases 填说法的列表，如 ["旧名"]；填 [] 是清空', { field: 'aliases' }));
    const names = new Map<string, string>();
    for (const raw of input.aliases) {
      const c = checkText(raw, 'aliases', '别名', TEXT_LIMITS.term, { required: true });
      if (!c.ok) return bad(c.refusal);
      const sec = checkNoSecret(c.value, 'aliases', '别名');
      if (sec) return bad(sec);
      if (!names.has(c.value.toLowerCase())) names.set(c.value.toLowerCase(), c.value);
    }
    if (names.size > MAX_ALIASES) return bad(refuse(400, 'aliases_too_many', `别名最多 ${MAX_ALIASES} 个（当前 ${names.size} 个）`, { field: 'aliases' }));
    out.aliases = [...names.values()];
  }
  return { ok: true, value: out };
}

/** 指向指得对不对：不能指自己、不能指不在树上的、不能兜圈。self 是 0 表示这条还没写下 */
function checkPointers(self: number, links: EntryLinks, all: readonly KnowledgeEntry[], active: readonly KnowledgeEntry[]): KnowledgeTreeRefusal | null {
  const alive = new Set(active.map((k) => k.id));
  const to = links.superseded_by ?? 0;
  if (to > 0) {
    if (to === self) return refuse(400, 'superseded_by_self', '一条词条不能标成被它自己取代', { field: 'superseded_by' });
    if (!alive.has(to)) return refuse(404, 'superseded_by_not_found', `词条 #${to} 不存在或已撤回，不能标成被它取代`, { field: 'superseded_by' });
    const loop = supersedeLoop(self, to, new Map(all.map((k) => [k.id, k])));
    if (loop) {
      return refuse(409, 'superseded_by_cycle', `这样会兜圈：${[self, ...loop].map((id) => `#${id}`).join(' → ')}。先把其中一条的「被取代」去掉（superseded_by 填 0）再标`, { field: 'superseded_by' });
    }
  }
  const see = links.see_also ?? [];
  if (see.includes(self)) return refuse(400, 'see_also_self', '「另见」里不用写这条自己', { field: 'see_also' });
  const gone = see.filter((id) => !alive.has(id));
  if (gone.length) return refuse(404, 'see_also_not_found', `「另见」里的 ${gone.map((id) => `#${id}`).join('、')} 不存在或已撤回`, { field: 'see_also' });
  return null;
}

/** 名字被占了：名词撞名词照原来的说法（sameTerm）；沾了别名的，写明是哪一条的、怎么改 */
function refuseTaken(
  taken: { entry: KnowledgeEntry; name: string; as: 'term' | 'alias' },
  domainName: string,
  term: string,
  sameTerm: string,
): KnowledgeTreeRefusal {
  const { entry: e, name, as } = taken;
  const mine = name.toLowerCase() === term.toLowerCase();
  const whose = as === 'alias' ? `的别名里已有「${name}」` : '已经叫这个名字';
  const message = mine && as === 'term'
    ? sameTerm
    : `领域「${domainName}」里 #${e.id}「${e.term}」${whose}（第 ${e.version} 版），同一根枝里一个说法只归一条${mine ? '' : `；别名里先去掉「${name}」`}`;
  return refuse(409, 'term_duplicate', message, {
    field: mine ? 'term' : 'aliases',
    existing: {
      knowledge_id: e.id,
      domain_id: e.domain_id,
      term: e.term,
      definition: e.definition,
      version: e.version,
      locked: e.locked,
      ...(e.aliases.length ? { aliases: e.aliases } : {}),
    },
  });
}

const PROPOSAL_STATUS: Record<ProposalStatus, string> = { pending: '待审', approved: '已长出', rejected: '没同意', withdrawn: '已撤回' };
const TAKEN_BACK = '提请人已经把这份申请撤回了';

/** 首批内容存在一格里，一格最多一万字 */
const INITIAL_JSON_LIMIT = 10_000;

const proposalRequestId = (p: BranchProposal): string => p.request_id || `proposal-${p.id}`;

/** 这根枝是不是这份申请长出来的（同意到一半断开的，也认得出） */
const grownFrom = (p: BranchProposal, d: DomainNode): boolean =>
  d.parent_id === p.parent_id && d.name.toLowerCase() === p.name.toLowerCase() && d.created_by === p.proposed_by && d.request_id === proposalRequestId(p);

/** 点同意的人看到的是哪几版：{"12": 3}。没给是空的，写错了回 null */
function readSeen(v: unknown): Map<number, number> | null {
  if (v === undefined || v === null) return new Map();
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const pairs = Object.entries(v).map(([id, ver]) => [Number(id), ver] as const);
  return pairs.every(([id, ver]) => Number.isSafeInteger(id) && id > 0 && typeof ver === 'number' && Number.isSafeInteger(ver) && ver > 0) ? new Map(pairs as [number, number][]) : null;
}

/** 首批里要迁入的几条此刻动不动得了：还在树上、它和它所在的枝都没锁、还是看过的那一版。
 *  here 是这根枝自己（上次长到一半断开的），已经挪过来的不再核；seen 是点同意的人看到的版本，没给就按提请那一刻的 */
function takeIn(
  items: readonly InitialEntry[], domains: readonly DomainNode[], knowledge: readonly KnowledgeEntry[],
  opts: { here?: number; seen?: ReadonlyMap<number, number> } = {},
): { ok: true; list: KnowledgeEntry[] } | { ok: false; refusal: KnowledgeTreeRefusal } {
  const bad = (refusal: KnowledgeTreeRefusal) => ({ ok: false as const, refusal });
  const list: KnowledgeEntry[] = [];
  for (const it of items) {
    if (!it.knowledge_id) continue;
    const field = { field: 'initial_knowledge' };
    const k = knowledge.find((x) => x.id === it.knowledge_id);
    if (!k) return bad(refuse(404, 'entry_not_found', `要迁入的词条 #${it.knowledge_id}${it.term ? `「${it.term}」` : ''}不存在或已撤回`, field));
    if (opts.here && k.domain_id === opts.here) continue;
    if (k.locked) return bad(refuse(409, 'entry_locked', `要迁入的词条 #${k.id}「${k.term}」已锁定，不能挪`, field));
    const from = domains.find((d) => d.id === k.domain_id);
    if (from?.locked) return bad(refuse(409, 'domain_locked', `要迁入的词条 #${k.id}「${k.term}」在「${from.name}」里，那根枝已锁定，词条不能挪走`, field));
    const seen = opts.seen?.get(k.id) ?? it.version;
    if (seen && seen !== k.version) {
      return bad(refuse(409, 'version_conflict', `要迁入的词条 #${k.id}「${k.term}」又改过了（第 ${seen} 版变成第 ${k.version} 版）。打开这份申请，看过现在的内容再点同意`, {
        field: 'version',
        current: { knowledge_id: k.id, domain_id: k.domain_id, term: k.term, definition: k.definition, version: k.version, locked: k.locked, updated_by_name: k.updated_by_name, updated_at: k.updated_at },
      }));
    }
    list.push(k);
  }
  return { ok: true, list };
}

/** 首批词条放进同一根枝，彼此撞不撞名：迁入的按它现在的名词和别名算 */
function refuseClash(items: readonly InitialEntry[], knowledge: readonly KnowledgeEntry[]): KnowledgeTreeRefusal | null {
  const named = items.map((it) => {
    const k = it.knowledge_id ? knowledge.find((x) => x.id === it.knowledge_id) : undefined;
    return { term: k?.term ?? it.term, aliases: k?.aliases ?? [] };
  });
  const hit = clash(named);
  if (!hit) return null;
  const which = (i: number): string => (items[i].knowledge_id ? `#${items[i].knowledge_id}「${named[i].term}」` : `第 ${i + 1} 条「${named[i].term}」`);
  return refuse(409, 'term_duplicate', `首批里${which(hit.first)}和${which(hit.second)}都叫「${hit.name}」，同一根枝里一个说法只归一条：留一条，或先改名`, { field: 'initial_knowledge' });
}

/** 首批的一条怎么告诉提的那个会话：要迁入的写编号、现在的名字和在哪根枝，迁不进来的写明为什么 */
const toldInitial = (it: ShownInitialEntry): Record<string, unknown> => (it.knowledge_id
  ? {
      knowledge_id: it.knowledge_id, term: it.term,
      ...(it.from ? { domain_id: it.from.domain_id, domain_name: it.from.domain_name, version: it.from.version, ...(it.from.changed ? { version_when_proposed: it.version } : {}) } : {}),
      ...(it.problem ? { note: it.problem } : {}),
    }
  : { term: it.term, definition: it.definition });

/** 长一根枝分几步写库。测试拿它在某一步之后断开，核下次接着长得完 */
type BranchStep = 'domain' | 'knowledge' | 'move' | 'growth';

/** 提请的应答里提醒：新写的有和树上已有的很像，写明是哪条、数量差在哪、怎么改成迁过来 */
function similarNote(items: readonly ShownInitialEntry[]): Record<string, unknown> {
  const hits = items.flatMap((it) => (it.near ? [{ term: it.term, near: it.near, amounts: it.near.amounts.map(amountText) }] : []));
  if (!hits.length) return {};
  const say = (h: (typeof hits)[number]): string =>
    `「${h.term}」像 #${h.near.knowledge_id}「${h.near.term}」${h.near.same ? '（解释一字不差）' : h.amounts.length ? `（数量不一样：${h.amounts.join('、')}）` : ''}`;
  return {
    similar: hits.map((h) => ({ term: h.term, knowledge_id: h.near.knowledge_id, similar_term: h.near.term, domain_id: h.near.domain_id, same: h.near.same, amounts: h.amounts })),
    note: `树上已有相近的：${hits.slice(0, 5).map(say).join('；')}${hits.length > 5 ? ` 等 ${hits.length} 条` : ''}。先核一遍数字。说的是同一条，就撤回这份（只传 proposal_id 和 withdraw: true），把那条改成只写 knowledge_id 再提，长枝时迁过来，不会新旧并存`,
  };
}

type TreeIndex = ReturnType<typeof buildReachableKnowledgeTreeIndex>;

/** 新写的拿来和哪些比：还在树上、没被取代的（被取代的以取代它的那条为准） */
function comparable(idx: TreeIndex): Known<KnowledgeEntry>[] {
  const byId = new Map(idx.reachableKnowledge.map((k) => [k.id, k]));
  return prepare(idx.reachableKnowledge.filter((k) => !successorOf(k, byId, (id) => byId.has(id))));
}

/** 首批读出来给人看的样子。idx 里只有还在树上的；near 是拿来比的词条，没给就不比 */
function showInitial(p: BranchProposal, idx: TreeIndex, near: readonly Known<KnowledgeEntry>[] = []): ShownInitialEntry[] {
  const pending = p.status === 'pending';
  const byId = new Map(p.initial_knowledge.some((it) => it.knowledge_id) ? idx.reachableKnowledge.map((k) => [k.id, k]) : []);
  const homeOf = (k: KnowledgeEntry): DomainNode => idx.reachableById.get(k.domain_id)!.domain;
  const fresh = p.initial_knowledge.filter((it) => !it.knowledge_id);
  const found = pending ? nearest(fresh, near) : [];
  return p.initial_knowledge.map((it) => {
    if (!it.knowledge_id) {
      const hit = found[fresh.indexOf(it)];
      if (!hit) return it;
      const { entry: e, same, pieces, amounts } = hit;
      return { ...it, near: { knowledge_id: e.id, domain_id: e.domain_id, domain_name: homeOf(e).name, term: e.term, definition: e.definition, same, pieces, amounts } };
    }
    const k = byId.get(it.knowledge_id);
    if (!k) return pending ? { ...it, problem: '已经撤回，迁不进来' } : it;
    const home = homeOf(k);
    return {
      ...it, term: k.term, definition: k.definition,
      from: { domain_id: home.id, domain_name: home.name, version: k.version, changed: pending && k.version !== it.version },
      ...(pending && (k.locked || home.locked) ? { problem: k.locked ? '已经锁定，迁不进来' : `「${home.name}」锁着，迁不出来` } : {}),
    };
  });
}

function isBenchLimitError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const code = (e as { code?: unknown }).code;
  const msg = String((e as { message?: unknown }).message ?? '');
  return code === 'limit' || /超过上限|容量|空间已满|行数超过/.test(msg);
}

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
  const ver = Number(r.version);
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
    status: r.status === 'withdrawn' ? 'withdrawn' : 'active',
    withdrawn_by: r.withdrawn_by ? String(r.withdrawn_by) : '',
    withdrawn_at: r.withdrawn_at ? Number(r.withdrawn_at) : 0,
    request_id: r.request_id ? String(r.request_id) : '',
    version: Number.isInteger(ver) && ver >= 1 ? ver : 1,
    locked: Boolean(r.locked),
    locked_by: r.locked_by ? String(r.locked_by) : '',
    locked_at: r.locked_at ? Number(r.locked_at) : 0,
    updated_by: r.updated_by ? String(r.updated_by) : String(r.created_by),
    updated_by_name: r.updated_by_name ? String(r.updated_by_name) : String(r.created_by_name),
    updated_at: r.updated_at ? Number(r.updated_at) : Number(r.created_at),
    proposed_by: r.proposed_by ? String(r.proposed_by) : '',
    proposed_by_name: r.proposed_by_name ? String(r.proposed_by_name) : '',
    approved_by: r.approved_by ? String(r.approved_by) : '',
    approved_by_name: r.approved_by_name ? String(r.approved_by_name) : '',
  };
}

function asKnowledge(r: Record<string, unknown>): KnowledgeEntry {
  const ver = Number(r.version);
  return {
    id: Number(r.id),
    domain_id: Number(r.domain_id),
    term: String(r.term),
    definition: String(r.definition),
    created_by: String(r.created_by),
    created_by_name: String(r.created_by_name),
    updated_by: String(r.updated_by),
    updated_by_name: r.updated_by_name ? String(r.updated_by_name) : String(r.created_by_name),
    updated_at: Number(r.updated_at),
    status: r.status === 'withdrawn' ? 'withdrawn' : 'active',
    withdrawn_by: r.withdrawn_by ? String(r.withdrawn_by) : '',
    withdrawn_at: r.withdrawn_at ? Number(r.withdrawn_at) : 0,
    version: Number.isInteger(ver) && ver >= 1 ? ver : 1,
    locked: Boolean(r.locked),
    locked_by: r.locked_by ? String(r.locked_by) : '',
    locked_at: r.locked_at ? Number(r.locked_at) : 0,
    request_id: r.request_id ? String(r.request_id) : '',
    superseded_by: r.superseded_by ? Number(r.superseded_by) : 0,
    see_also: readIds(r.see_also),
    aliases: readTexts(r.aliases),
  };
}

function asRevision(r: Record<string, unknown>): KnowledgeRevision {
  return {
    id: Number(r.id ?? 0),
    target_kind: r.target_kind === 'domain' ? 'domain' : 'knowledge',
    target_id: Number(r.target_id),
    domain_id: Number(r.domain_id),
    from_version: Number(r.from_version),
    to_version: Number(r.to_version),
    before_term: String(r.before_term ?? ''),
    before_definition: String(r.before_definition ?? ''),
    after_term: String(r.after_term ?? ''),
    after_definition: String(r.after_definition ?? ''),
    why: String(r.why ?? ''),
    actor_by: String(r.actor_by ?? ''),
    actor_name: String(r.actor_name ?? ''),
    created_at: Number(r.created_at ?? 0),
    request_id: r.request_id ? String(r.request_id) : '',
    reverted_from_revision_id: r.reverted_from_revision_id ? Number(r.reverted_from_revision_id) : 0,
    before_domain_id: r.before_domain_id ? Number(r.before_domain_id) : 0,
    after_domain_id: r.after_domain_id ? Number(r.after_domain_id) : 0,
    before_links: readLinks(r.before_links),
    after_links: readLinks(r.after_links),
  };
}

/** 这次改动没挪枝、没动指向和别名 */
const TEXT_ONLY = { before_domain_id: 0, after_domain_id: 0, before_links: null, after_links: null } as const;

const movedBy = (r: Pick<KnowledgeRevision, 'before_domain_id' | 'after_domain_id'>): boolean =>
  r.before_domain_id > 0 && r.after_domain_id > 0 && r.before_domain_id !== r.after_domain_id;

// ── 树上的一件，在流水（knowledge-trail.ts）里是哪一行。当场记的和以后补的都照这几条来，source 对得上就不会有第二行 ──
const wrote = (k: Pick<KnowledgeEntry, 'id' | 'domain_id'>, at: number): Touch => ({ act: 'write', at, leaves: [k.id], branches: [k.domain_id], source: `entry:${k.id}` });
const revised = (r: KnowledgeRevision): Touch => ({
  act: r.target_kind === 'domain' ? 'rename' : movedBy(r) ? 'move' : 'change', at: r.created_at,
  leaves: r.target_kind === 'knowledge' ? [r.target_id] : [], branches: movedBy(r) ? [r.before_domain_id, r.after_domain_id] : [r.domain_id], source: `revision:${r.id}`,
});
const under = (p: BranchProposal): number[] => (p.parent_id ? [p.parent_id] : []);
const proposed = (p: BranchProposal): Touch => ({ act: 'propose', at: p.proposed_at, leaves: p.initial_knowledge.flatMap((k) => k.knowledge_id ?? []), branches: under(p), proposal: p.id, source: `proposal:${p.id}` });
const settled = (p: BranchProposal): Touch => ({ act: p.status === 'withdrawn' ? 'recall' : 'decline', at: p.decided_at, branches: under(p), proposal: p.id, source: `proposal:${p.id}:settled` });
/** leaves 是跟着这根枝一起写上的几片；迁进来的几片各有自己的一行 move */
const grew = (d: DomainNode, leaves: number[], proposal = 0): Touch => ({ act: 'grow', at: d.created_at, leaves, branches: [d.id], proposal, source: `domain:${d.id}` });
const turned = (act: 'withdraw' | 'restore', at: number, leaf: number, branch: number): Touch => ({
  act, at, leaves: leaf ? [leaf] : [], branches: [branch], source: `${leaf ? `entry:${leaf}` : `domain:${branch}`}:${act}:${at}`,
});

function revisionRow(r: Omit<KnowledgeRevision, 'id'>): Record<string, unknown> {
  return {
    ...r,
    before_links: r.before_links ? JSON.stringify(r.before_links) : '',
    after_links: r.after_links ? JSON.stringify(r.after_links) : '',
  };
}

function asProposal(r: Record<string, unknown>): BranchProposal {
  let items: InitialEntry[] = [];
  try {
    const parsed = JSON.parse(String(r.initial_knowledge_json ?? '[]'));
    if (Array.isArray(parsed)) {
      items = parsed
        .filter((x): x is InitialEntry => Boolean(x && typeof x === 'object' && typeof (x as { term?: unknown }).term === 'string'))
        .map((x) => ({
          term: String(x.term), definition: String(x.definition ?? ''),
          ...(Number.isSafeInteger(x.knowledge_id) ? { knowledge_id: Number(x.knowledge_id), version: Number(x.version ?? 0) } : {}),
        }));
    }
  } catch { /* 坏 JSON 当空 */ }
  const held = r.real_status === 'withdrawn' || r.real_status === 'pending' ? r.real_status : '';
  const st = held || (r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending');
  return {
    id: Number(r.id ?? 0),
    parent_id: Number(r.parent_id ?? 0),
    name: String(r.name ?? ''),
    meta_domain_id: String(r.meta_domain_id ?? ''),
    initial_knowledge: items,
    why: String(r.why ?? ''),
    request_id: r.request_id ? String(r.request_id) : '',
    status: st,
    proposed_by: String(r.proposed_by ?? ''),
    proposed_by_name: String(r.proposed_by_name ?? ''),
    proposed_at: Number(r.proposed_at ?? 0),
    decided_by: r.decided_by ? String(r.decided_by) : '',
    decided_by_name: r.decided_by_name ? String(r.decided_by_name) : '',
    decided_at: r.decided_at ? Number(r.decided_at) : 0,
    reject_reason: r.reject_reason && st !== 'pending' ? String(r.reject_reason) : '',
    created_domain_id: r.created_domain_id ? Number(r.created_domain_id) : 0,
  };
}

function asWriteOp(r: Record<string, unknown>): McpWriteOp {
  return {
    id: Number(r.id ?? 0),
    session_key: String(r.session_key ?? ''),
    request_id: String(r.request_id ?? ''),
    op: String(r.op ?? ''),
    payload_digest: String(r.payload_digest ?? ''),
    target_kind: String(r.target_kind ?? ''),
    target_id: Number(r.target_id ?? 0),
    result_json: String(r.result_json ?? '{}'),
    created_at: Number(r.created_at ?? 0),
  };
}

function asGrowth(r: Record<string, unknown>): GrowthEvent {
  const et = r.event_type === 'withdraw' || r.event_type === 'restore' ? r.event_type : 'breakthrough';
  return {
    id: Number(r.id ?? 0),
    event_type: et,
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

function domainRow(d: DomainNode): Record<string, unknown> {
  return {
    id: d.id,
    parent_id: d.parent_id,
    depth: d.depth,
    name: d.name,
    meta_domain_id: d.meta_domain_id,
    is_depth_breaker: d.is_depth_breaker,
    created_by: d.created_by,
    created_by_name: d.created_by_name,
    created_at: d.created_at,
    status: d.status,
    withdrawn_by: d.withdrawn_by,
    withdrawn_at: d.withdrawn_at,
    request_id: d.request_id,
    version: d.version,
    locked: d.locked,
    locked_by: d.locked_by,
    locked_at: d.locked_at,
    updated_by: d.updated_by,
    updated_by_name: d.updated_by_name,
    updated_at: d.updated_at,
    proposed_by: d.proposed_by,
    proposed_by_name: d.proposed_by_name,
    approved_by: d.approved_by,
    approved_by_name: d.approved_by_name,
  };
}

function knowledgeRow(k: KnowledgeEntry): Record<string, unknown> {
  return {
    id: k.id,
    domain_id: k.domain_id,
    term: k.term,
    definition: k.definition,
    created_by: k.created_by,
    created_by_name: k.created_by_name,
    updated_by: k.updated_by,
    updated_by_name: k.updated_by_name,
    updated_at: k.updated_at,
    status: k.status,
    withdrawn_by: k.withdrawn_by,
    withdrawn_at: k.withdrawn_at,
    version: k.version,
    locked: k.locked,
    locked_by: k.locked_by,
    locked_at: k.locked_at,
    request_id: k.request_id,
    superseded_by: k.superseded_by,
    see_also: packList(k.see_also),
    aliases: packList(k.aliases),
  };
}

/** 刚写下、台库还没给编号的词条 */
function freshEntry(
  v: { domain_id: number; term: string; definition: string; request_id?: string } & Pick<EntryLinks, 'see_also' | 'aliases'>,
  actor: KnowledgeTreeActor,
  now: number,
): Omit<KnowledgeEntry, 'id'> {
  return {
    domain_id: v.domain_id,
    term: v.term,
    definition: v.definition,
    created_by: actor.by,
    created_by_name: actor.name,
    updated_by: actor.by,
    updated_by_name: actor.name,
    updated_at: now,
    status: 'active',
    withdrawn_by: '',
    withdrawn_at: 0,
    version: 1,
    locked: false,
    locked_by: '',
    locked_at: 0,
    request_id: v.request_id ?? '',
    superseded_by: 0,
    see_also: v.see_also ?? [],
    aliases: v.aliases ?? [],
  };
}

function freshEntryRow(k: Omit<KnowledgeEntry, 'id'>): Record<string, unknown> {
  const { id: _none, ...row } = knowledgeRow({ ...k, id: 0 });
  return row;
}

/** 旧版认不得的两种：提请人自己撤回的、要迁入已有词条还在待审的。旧版见了会当成待审，点同意就长出一条解释空着的重名词条；
 *  所以库里的状态都记成「没同意」（旧版不再动它），真正的状态另记一列 */
function proposalRow(p: BranchProposal): Record<string, unknown> {
  const held = p.status === 'withdrawn' || (p.status === 'pending' && p.initial_knowledge.some((k) => k.knowledge_id)) ? p.status : '';
  return {
    id: p.id,
    parent_id: p.parent_id,
    name: p.name,
    meta_domain_id: p.meta_domain_id,
    initial_knowledge_json: JSON.stringify(p.initial_knowledge),
    why: p.why,
    request_id: p.request_id,
    status: held ? 'rejected' : p.status,
    proposed_by: p.proposed_by,
    proposed_by_name: p.proposed_by_name,
    proposed_at: p.proposed_at,
    decided_by: p.decided_by,
    decided_by_name: p.decided_by_name,
    decided_at: p.decided_at,
    reject_reason: held === 'pending' ? '要迁入已有的词条，这一版还不会；还在等审，不用重提' : p.reject_reason,
    created_domain_id: p.created_domain_id,
    real_status: held,
  };
}

export class KnowledgeTreeService extends Service {
  private initJob: Promise<BenchStore> | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(ctx: Context) {
    super(ctx, 'knowledgeTree');
  }

  /** 串行执行复合写操作，防止并发交错 */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 办成的这一步记进流水；记不上不影响这一步 */
  private told(actor: KnowledgeTreeActor, ...touches: Touch[]): void {
    const trail = this.ctx.get('knowledgeTrail') as KnowledgeTrailService | undefined;
    for (const t of touches) trail?.note(actor, t);
  }

  /** 供单测模拟重启：清空内存初始化态，强制下次访问重新走启动核账 */
  resetForTest(): void {
    this.initJob = null;
  }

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
        if (!getBench(KNOWLEDGE_TREE_BENCH)) throw e;
      }
    }
    const s = await benchStore(KNOWLEDGE_TREE_BENCH);
    const existingList = await s.datasets();
    const existingMap = new Map(existingList.map((d) => [d.name, d]));
    for (const def of DATASETS) {
      const cur = existingMap.get(def.name);
      if (!cur) {
        await s.defineDataset(def, { actor: 'system:knowledge-tree', at: now, note: `初始化知识树数据集 ${def.name}` });
      } else {
        const curCols = new Set(cur.columns.map((c) => c.name));
        const hasMissing = def.columns.some((c) => !curCols.has(c.name));
        if (hasMissing) {
          // 只追加缺失列，不删不改旧列，保证老数据读出来 version=1、locked=false 且回滚旧版仍可读
          const mergedCols = [
            ...cur.columns,
            ...def.columns.filter((c) => !curCols.has(c.name)),
          ];
          await s.defineDataset(
            { ...def, columns: mergedCols },
            { actor: 'system:knowledge-tree', at: now, note: `升级知识树数据集 ${def.name} 新增列` },
          );
        }
      }
    }

    // 初始系统元领域：空表时自动灌入默认元领域与元领域知识
    const metaRes = await s.query({ dataset: 'meta_domains', limit: 1 });
    if (metaRes.rows.length === 0) {
      await s.append(
        'meta_domains',
        SEED_META_DOMAINS.map((m) => ({ ...m, updated_by: 'system:knowledge-tree', updated_at: now })),
        { actor: 'system:knowledge-tree', at: now, idemKey: 'ktree-seed-meta-v1', note: '系统初始化默认元领域' },
      );
    }

    // 启动核账：以 domains 表为准补齐缺失的年轮流水与 bs_vars 汇总
    await this.reconcile(s, 'system:knowledge-tree', now);
    return s;
  }

  /** 按整数或文本主键游标分页读全表，突破单次 5,000 行上限 */
  private async fetchAll<T>(
    s: BenchStore,
    dataset: string,
    keyCol: string,
    mapper: (row: Record<string, unknown>) => T,
  ): Promise<T[]> {
    const out: T[] = [];
    let lastKey: unknown = undefined;
    while (true) {
      const res = await s.query({
        dataset,
        ...(lastKey !== undefined ? { filter: [{ col: keyCol, op: 'gt', value: lastKey }] } : {}),
        sort: [{ col: keyCol, dir: 'asc' }],
        limit: PAGE_SIZE,
      });
      if (res.rows.length === 0) break;
      for (const r of res.rows) out.push(mapper(r));
      const nextKey = res.rows[res.rows.length - 1][keyCol];
      if (!res.truncated && res.rows.length < PAGE_SIZE) break;
      if (nextKey === lastKey) break;
      lastKey = nextKey;
    }
    return out;
  }

  private allMeta(s: BenchStore): Promise<MetaDomain[]> {
    return this.fetchAll(s, 'meta_domains', 'id', asMeta);
  }

  private allDomains(s: BenchStore): Promise<DomainNode[]> {
    return this.fetchAll(s, 'domains', 'id', asDomain);
  }

  private allKnowledge(s: BenchStore): Promise<KnowledgeEntry[]> {
    return this.fetchAll(s, 'knowledge_entries', 'id', asKnowledge);
  }

  private allGrowth(s: BenchStore): Promise<GrowthEvent[]> {
    return this.fetchAll(s, 'growth_events', 'id', asGrowth);
  }

  private allRevisions(s: BenchStore): Promise<KnowledgeRevision[]> {
    return this.fetchAll(s, 'knowledge_revisions', 'id', asRevision);
  }

  private allProposals(s: BenchStore): Promise<BranchProposal[]> {
    return this.fetchAll(s, 'branch_proposals', 'id', asProposal);
  }

  private allWriteOps(s: BenchStore): Promise<McpWriteOp[]> {
    return this.fetchAll(s, 'mcp_write_ops', 'id', asWriteOp);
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

  /**
   * 核账与自动补齐（以生效 domains 表为唯一事实源）：
   *   1. 计算当前真实最大深度 maxDepth（永远来自生效 domains，而不是 growth_events）；
   *   2. 为第 1..maxDepth 层选出每层最早创建的生效领域作为唯一破层节点，修正 is_depth_breaker 漂移；
   *   3. 补齐第 0 层及任何缺失的 1..maxDepth 层破层年轮流水（写入中途断开重启后自动修复）；
   *   4. 将真实 max_depth / rings_total / sum_value / domain_nodes / knowledge_total 同步到 bs_vars。
   */
  private async reconcile(s: BenchStore, actorBy: string, now: number): Promise<{
    domains: DomainNode[];
    activeDomains: DomainNode[];
    knowledge: KnowledgeEntry[];
    activeKnowledge: KnowledgeEntry[];
    events: GrowthEvent[];
    maxDepth: number;
  }> {
    const [domains, knowledge, events] = await Promise.all([
      this.allDomains(s),
      this.allKnowledge(s),
      this.allGrowth(s),
    ]);
    const activeDomains = domains.filter((d) => d.status !== 'withdrawn');
    const activeDomainIds = new Set(activeDomains.map((d) => d.id));
    const activeKnowledge = knowledge.filter((k) => k.status !== 'withdrawn' && activeDomainIds.has(k.domain_id));
    const maxDepth = activeDomains.reduce((m, d) => Math.max(m, d.depth), 0);

    // 选出 1..maxDepth 每层的规范破层节点（同层最早创建的生效领域）
    const canonicalBreaker = new Map<number, DomainNode>();
    for (const d of activeDomains) {
      const cur = canonicalBreaker.get(d.depth);
      if (!cur || d.created_at < cur.created_at || (d.created_at === cur.created_at && d.id < cur.id)) {
        canonicalBreaker.set(d.depth, d);
      }
    }

    // 修正 is_depth_breaker 标记漂移
    const breakerFixes: Record<string, unknown>[] = [];
    for (const d of domains) {
      const shouldBreak = d.status !== 'withdrawn' && canonicalBreaker.get(d.depth)?.id === d.id;
      if (d.is_depth_breaker !== shouldBreak) {
        d.is_depth_breaker = shouldBreak;
        breakerFixes.push(domainRow(d));
      }
    }
    if (breakerFixes.length > 0) {
      await s.upsert('domains', breakerFixes, { actor: actorBy, at: now, idemKey: idem('ktree-reconcile-breakers'), note: '核账修正破层节点标记' });
    }

    // 核对第 0 层初始年轮记录
    const missingEvents: Omit<GrowthEvent, 'id'>[] = [];
    const hasDepth0 = events.some((e) => e.depth === 0 && e.event_type === 'breakthrough');
    if (!hasDepth0) {
      const f0 = depthFormula(0);
      missingEvents.push({
        event_type: 'breakthrough',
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
      });
    }

    // 核对第 1..maxDepth 层破层流水：以最后一次针对该层生效状态为准，缺了就从 domains 补齐
    for (let d = 1; d <= maxDepth; d++) {
      const b = canonicalBreaker.get(d);
      if (!b) continue;
      // 找到该层最近一次突破/恢复事件之后是否已被撤回到更浅层
      let reachedAtDepth = false;
      for (const ev of events) {
        if (ev.event_type === 'withdraw') {
          if (ev.depth < d) reachedAtDepth = false;
        } else if (ev.depth >= d) {
          reachedAtDepth = true;
        }
      }
      if (!reachedAtDepth) {
        const fd = depthFormula(d);
        missingEvents.push({
          event_type: 'breakthrough',
          depth: d,
          domain_count: fd.domain_count,
          knowledge_count: fd.knowledge_count,
          meta_count: fd.meta_count,
          meta_knowledge_count: fd.meta_knowledge_count,
          sum_value: fd.sum_value,
          rings_total: fd.rings_total,
          rings_added: fd.rings_added,
          last_prime: fd.last_prime,
          next_prime: fd.next_prime,
          breaker_domain_id: b.id,
          breaker_domain_name: b.name,
          breaker_by: b.created_by,
          breaker_by_name: b.created_by_name,
          created_at: b.created_at,
        });
      }
    }

    if (missingEvents.length > 0) {
      const appended = await s.append('growth_events', missingEvents, {
        actor: actorBy,
        at: now,
        idemKey: idem('ktree-reconcile-growth'),
        note: `核账补齐 ${missingEvents.length} 条年轮流水`,
      });
      missingEvents.forEach((ev, idx) => {
        events.push({ ...ev, id: appended.ids?.[idx] ?? 0 });
      });
    }

    const formula = depthFormula(maxDepth);
    await this.syncVars(s, maxDepth, formula, activeDomains.length, activeKnowledge.length, actorBy, now);
    return { domains, activeDomains, knowledge, activeKnowledge, events, maxDepth };
  }

  /** 读接口统一从生效 domains 实时计算最大深度，并过滤已撤回记录 */
  private computeActiveState(domains: DomainNode[], knowledge: KnowledgeEntry[]) {
    const activeDomains = domains.filter((d) => d.status !== 'withdrawn');
    const activeIds = new Set(activeDomains.map((d) => d.id));
    const activeKnowledge = knowledge.filter((k) => k.status !== 'withdrawn' && activeIds.has(k.domain_id));
    const maxDepth = activeDomains.reduce((m, d) => Math.max(m, d.depth), 0);
    return { activeDomains, activeKnowledge, maxDepth };
  }

  async getState(): Promise<KnowledgeTreeState> {
    const s = await this.store();
    const [meta, domains, knowledge, events, proposals] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
      this.allGrowth(s),
      this.allProposals(s),
    ]);
    const { activeDomains, activeKnowledge, maxDepth } = this.computeActiveState(domains, knowledge);
    const formula = depthFormula(maxDepth);
    const realRings = realRingsFormula(activeDomains.length, activeKnowledge.length);
    const nextPreview = depthFormula(maxDepth + 1);
    const contributors = new Set<string>();
    for (const d of activeDomains) contributors.add(d.created_by);
    for (const k of activeKnowledge) contributors.add(k.created_by);
    const pendingProposals = proposals.filter((p) => p.status === 'pending').length;
    const lastAt = Math.max(
      ...events.map((e) => e.created_at),
      ...activeDomains.map((d) => d.created_at),
      ...activeKnowledge.map((k) => k.updated_at),
      0,
    );
    return {
      bench: KNOWLEDGE_TREE_BENCH,
      max_depth: maxDepth,
      formula,
      real_rings: realRings,
      next_depth_preview: nextPreview,
      milestone: milestoneOf(realRings.rings_total),
      formula_milestone: milestoneOf(formula.rings_total),
      totals: {
        meta_active: meta.filter((m) => m.status === 'active').length,
        domains: activeDomains.length,
        knowledge: activeKnowledge.length,
        contributors: contributors.size,
        growth_events: events.length,
        pending_proposals: pendingProposals,
      },
      updated_at: lastAt,
    };
  }

  async listMeta(): Promise<MetaDomain[]> {
    const s = await this.store();
    return this.allMeta(s);
  }

  async getRings(): Promise<{
    max_depth: number;
    formula: DepthFormula;
    real_rings: RealRingsFormula;
    milestone: MilestoneProgress;
    events: GrowthEvent[];
    active_bands: GrowthEvent[];
    contributors: { by: string; name: string; branches: number; knowledge: number; breakthroughs: number }[];
  }> {
    const s = await this.store();
    const [domains, knowledge, events] = await Promise.all([
      this.allDomains(s),
      this.allKnowledge(s),
      this.allGrowth(s),
    ]);
    const { activeDomains, activeKnowledge, maxDepth } = this.computeActiveState(domains, knowledge);
    const formula = depthFormula(maxDepth);
    const realRings = realRingsFormula(activeDomains.length, activeKnowledge.length);

    // 构造当前生效的 0..maxDepth 层年代带供年轮剖面图绘制（退层后不再画已撤回的层）
    const breakerByDepth = new Map<number, DomainNode>();
    for (const d of activeDomains) {
      if (d.is_depth_breaker && !breakerByDepth.has(d.depth)) breakerByDepth.set(d.depth, d);
    }
    const activeBands: GrowthEvent[] = [];
    for (let d = 0; d <= maxDepth; d++) {
      const fd = depthFormula(d);
      const b = breakerByDepth.get(d);
      const matchedEv = [...events].reverse().find((e) => e.depth === d && e.event_type !== 'withdraw');
      activeBands.push({
        id: matchedEv?.id ?? d,
        event_type: 'breakthrough',
        depth: d,
        domain_count: fd.domain_count,
        knowledge_count: fd.knowledge_count,
        meta_count: fd.meta_count,
        meta_knowledge_count: fd.meta_knowledge_count,
        sum_value: fd.sum_value,
        rings_total: fd.rings_total,
        rings_added: fd.rings_added,
        last_prime: fd.last_prime,
        next_prime: fd.next_prime,
        breaker_domain_id: b?.id ?? 0,
        breaker_domain_name: b?.name ?? '元领域（系统根）',
        breaker_by: b?.created_by ?? 'system:knowledge-tree',
        breaker_by_name: b?.created_by_name ?? '系统',
        created_at: b?.created_at ?? matchedEv?.created_at ?? 0,
      });
    }

    const board = new Map<string, { by: string; name: string; branches: number; knowledge: number; breakthroughs: number }>();
    const touch = (by: string, name: string) => {
      let cur = board.get(by);
      if (!cur) { cur = { by, name: name || by, branches: 0, knowledge: 0, breakthroughs: 0 }; board.set(by, cur); }
      return cur;
    };
    for (const d of activeDomains) {
      const c = touch(d.created_by, d.created_by_name);
      c.branches++;
      if (d.is_depth_breaker) c.breakthroughs++;
    }
    for (const k of activeKnowledge) touch(k.created_by, k.created_by_name).knowledge++;
    const contributors = [...board.values()].sort((a, b) => (b.breakthroughs * 5 + b.branches * 2 + b.knowledge) - (a.breakthroughs * 5 + a.branches * 2 + a.knowledge));
    return { max_depth: maxDepth, formula, real_rings: realRings, milestone: milestoneOf(realRings.rings_total), events, active_bands: activeBands, contributors };
  }

  async getTree(opts: { q?: string; depth?: number; meta_domain_id?: string; include_withdrawn?: boolean } = {}): Promise<{
    max_depth: number;
    meta_domains: MetaDomain[];
    domains: (DomainNode & { knowledge_count: number; revision_count: number; knowledge: (KnowledgeEntry & { revision_count: number; replaced_by: number })[] })[];
    proposals: EnrichedBranchProposal[];
    matched_ids: number[] | null;
    withdrawn?: { domains: DomainNode[]; knowledge: KnowledgeEntry[] };
  }> {
    const s = await this.store();
    const [meta, domains, knowledge, revisions, proposals] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
      this.allRevisions(s),
      this.allProposals(s),
    ]);
    const { activeDomains, activeKnowledge, maxDepth } = this.computeActiveState(domains, knowledge);
    const domainVer = new Map(domains.map((d) => [d.id, d.version]));
    const entryVer = new Map(knowledge.map((k) => [k.id, k.version]));
    const revCountDomain = new Map<number, number>();
    const revCountEntry = new Map<number, number>();
    for (const rv of revisions) {
      if (rv.target_kind === 'domain') {
        const cur = domainVer.get(rv.target_id);
        if (cur !== undefined && rv.to_version <= cur) {
          revCountDomain.set(rv.target_id, (revCountDomain.get(rv.target_id) ?? 0) + 1);
        }
      } else {
        const cur = entryVer.get(rv.target_id);
        if (cur !== undefined && rv.to_version <= cur) {
          revCountEntry.set(rv.target_id, (revCountEntry.get(rv.target_id) ?? 0) + 1);
        }
      }
    }
    const byId = new Map(knowledge.map((k) => [k.id, k]));
    const aliveIds = new Set(activeKnowledge.map((k) => k.id));
    const kByDomain = new Map<number, (KnowledgeEntry & { revision_count: number; replaced_by: number })[]>();
    for (const k of activeKnowledge) {
      const enriched = { ...k, revision_count: revCountEntry.get(k.id) ?? 0, replaced_by: successorOf(k, byId, (id) => aliveIds.has(id))?.id ?? 0 };
      const arr = kByDomain.get(k.domain_id);
      if (arr) arr.push(enriched); else kByDomain.set(k.domain_id, [enriched]);
    }
    const metaMap = new Map(meta.map((m) => [m.id, m]));
    const full = activeDomains.map((d) => {
      const list = kByDomain.get(d.id) ?? [];
      return { ...d, knowledge_count: list.length, revision_count: revCountDomain.get(d.id) ?? 0, knowledge: list };
    });
    const idx = this.buildReachableIndex(meta, domains, knowledge);
    const pendingProposals = proposals
      .filter((p) => p.status === 'pending')
      .map((p) => this.enrichProposal(p, metaMap, idx));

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
          || d.knowledge.some((k) => k.term.toLowerCase().includes(q) || k.definition.toLowerCase().includes(q) || k.aliases.some((a) => a.toLowerCase().includes(q)));
      }).map((d) => d.id);
    }
    return {
      max_depth: maxDepth,
      meta_domains: meta,
      domains: full,
      proposals: pendingProposals,
      matched_ids: matchedIds,
      ...(opts.include_withdrawn ? {
        withdrawn: {
          domains: domains.filter((d) => d.status === 'withdrawn'),
          knowledge: knowledge.filter((k) => k.status === 'withdrawn'),
        },
      } : {}),
    };
  }

  /** near：待审的，新写的几条各和这些比，带上最相近的那条和逐字对的结果（看详情、点同意之前才用得着，整棵树一起读时不带） */
  private enrichProposal(
    p: BranchProposal,
    metaMap: Map<string, MetaDomain>,
    idx: TreeIndex,
    near?: readonly Known<KnowledgeEntry>[],
  ): EnrichedBranchProposal {
    const parentNode = p.parent_id > 0 ? idx.reachableById.get(p.parent_id) : null;
    const parentPath = p.parent_id > 0 ? idx.pathOf(p.parent_id, 64) : [];
    const meta = metaMap.get(p.meta_domain_id);
    return {
      ...p,
      initial_knowledge: showInitial(p, idx, near),
      parent_path: parentPath,
      meta_domain_name: meta?.name ?? p.meta_domain_id,
      depth: parentNode ? parentNode.depth + 1 : 1,
    };
  }

  async previewBranch(parentId: number): Promise<{ ok: true; preview: BranchPreview } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(parentId) || parentId < 0) return refuse(400, 'parent_invalid', '父领域编号须为非负整数（0 代表元领域根节点）');
    const s = await this.store();
    const domains = await this.allDomains(s);
    const activeDomains = domains.filter((d) => d.status !== 'withdrawn');
    const maxDepth = activeDomains.reduce((m, d) => Math.max(m, d.depth), 0);
    let parentDepth = 0;
    let parentName = '元领域（系统根）';
    if (parentId > 0) {
      const p = activeDomains.find((d) => d.id === parentId);
      if (!p) return refuse(404, 'parent_not_found', `父领域 #${parentId} 不存在或已撤回`);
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
    const idCheck = checkText(input.id, 'id', '元领域标识', TEXT_LIMITS.meta_id, { required: true });
    if (!idCheck.ok) return idCheck.refusal;
    if (!META_ID_RE.test(idCheck.value)) return refuse(400, 'meta_id_invalid', '元领域标识须为小写字母开头的字母、数字或连字符（1～48 个字）', { field: 'id', max_length: TEXT_LIMITS.meta_id });
    const nameCheck = checkText(input.name, 'name', '元领域名称', TEXT_LIMITS.meta_name, { required: true });
    if (!nameCheck.ok) return nameCheck.refusal;
    const catCheck = checkText(input.category, 'category', '分类', TEXT_LIMITS.meta_category, { fallback: '通用元领域' });
    if (!catCheck.ok) return catCheck.refusal;
    const termCheck = checkText(input.meta_term, 'meta_term', '元领域知识名词', TEXT_LIMITS.meta_term, { required: true });
    if (!termCheck.ok) return termCheck.refusal;
    const defCheck = checkText(input.meta_def, 'meta_def', '元领域知识解释', TEXT_LIMITS.meta_def, { required: true });
    if (!defCheck.ok) return defCheck.refusal;
    const status = input.status === 'archived' ? 'archived' : 'active';

    return this.serial(async () => {
      try {
        const s = await this.store();
        const existing = (await this.allMeta(s)).find((m) => m.id === idCheck.value);
        if (existing) {
          await s.snapshot('meta_domains', { actor: actor.by, at: now, note: `更新元领域 ${idCheck.value} 前快照` });
        }
        const row: MetaDomain = {
          id: idCheck.value,
          name: nameCheck.value,
          category: catCheck.value,
          meta_term: termCheck.value,
          meta_def: defCheck.value,
          status,
          updated_by: actor.by,
          updated_at: now,
        };
        await s.upsert('meta_domains', [row], { actor: actor.by, at: now, idemKey: idem('ktree-meta'), note: `${existing ? '更新' : '新建'}元领域 ${idCheck.value}` });
        return { ok: true as const, meta: row, created: !existing };
      } catch (e) {
        if (isBenchLimitError(e)) return refuse(507, 'storage_full', '知识树台库已满了，无法继续写入');
        throw e;
      }
    });
  }

  /**
   * 管理员直接种分叉，或由 approveProposal 在同一串行段内调用创建新分叉领域。
   *   · 每次写之前先 reconcile 核账，确保历史中断留下的缺失年轮/汇总已自动补齐；
   *   · 若上次同一请求在写入领域后、写词条前断开，重试同一个请求（同名同人且尚无词条，或带同一 request_id）会自动续写完成，不报重名。
   */
  async createBranch(
    input: { parent_id?: unknown; name?: unknown; meta_domain_id?: unknown; initial_knowledge?: unknown; request_id?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
    internalOpts?: { failAfter?: BranchStep },
  ): Promise<{ ok: true; domain: DomainNode; knowledge: KnowledgeEntry[]; growth_event: GrowthEvent | null; state: KnowledgeTreeState; real_rings_added: number } | KnowledgeTreeRefusal> {
    const validated = this.validateBranchInput(input);
    if (!validated.ok) return validated.refusal;
    return this.serial(() => this.createBranchInSerial(validated.value, actor, now, internalOpts));
  }

  private validateBranchInput(input: { parent_id?: unknown; name?: unknown; meta_domain_id?: unknown; initial_knowledge?: unknown; request_id?: unknown }):
    | { ok: true; value: { parentId: number; name: string; metaDomainId: string; requestId: string; parsedItems: InitialEntry[] } }
    | { ok: false; refusal: KnowledgeTreeRefusal } {
    const parentId = typeof input.parent_id === 'number' && Number.isInteger(input.parent_id) && input.parent_id >= 0 ? input.parent_id : -1;
    if (parentId < 0) return { ok: false, refusal: refuse(400, 'parent_invalid', '父领域编号须为非负整数（0 表示从元领域根分叉）', { field: 'parent_id' }) };
    const nameCheck = checkText(input.name, 'name', '领域名称', TEXT_LIMITS.domain_name, { required: true });
    if (!nameCheck.ok) return nameCheck;
    const nameSecret = checkNoSecret(nameCheck.value, 'name', '领域名称');
    if (nameSecret) return { ok: false, refusal: nameSecret };
    const metaIdCheck = checkText(input.meta_domain_id, 'meta_domain_id', '系统元领域标识', TEXT_LIMITS.meta_id, { required: true });
    if (!metaIdCheck.ok) return metaIdCheck;
    const reqIdCheck = checkText(input.request_id, 'request_id', '请求号', TEXT_LIMITS.request_id);
    if (!reqIdCheck.ok) return reqIdCheck;

    const rawItems = Array.isArray(input.initial_knowledge) ? input.initial_knowledge : [];
    const parsedItems: InitialEntry[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      if (o.knowledge_id !== undefined) {
        const field = { field: `initial_knowledge[${i}].knowledge_id` }, id = o.knowledge_id;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return { ok: false, refusal: refuse(400, 'entry_id_invalid', `第 ${i + 1} 条的 knowledge_id 须为正整数`, field) };
        if (o.term !== undefined || o.definition !== undefined) {
          return { ok: false, refusal: refuse(400, 'invalid_args', `第 ${i + 1} 条写了 knowledge_id，就是把已有的 #${id} 迁过来，内容以树上的为准，不要再写 term、definition；要改内容，先改那条再提`, field) };
        }
        if (parsedItems.some((x) => x.knowledge_id === id)) return { ok: false, refusal: refuse(400, 'entry_repeated', `词条 #${id} 在首批里写了两次`, field) };
        parsedItems.push({ term: '', definition: '', knowledge_id: id });
        continue;
      }
      const t = checkText(o.term, `initial_knowledge[${i}].term`, `第 ${i + 1} 条知识的名词`, TEXT_LIMITS.term, { required: true });
      if (!t.ok) return t;
      const tSec = checkNoSecret(t.value, `initial_knowledge[${i}].term`, `第 ${i + 1} 条知识的名词`);
      if (tSec) return { ok: false, refusal: tSec };
      const d = checkText(o.definition, `initial_knowledge[${i}].definition`, `第 ${i + 1} 条知识的名词解释`, TEXT_LIMITS.definition, { required: true });
      if (!d.ok) return d;
      const dSec = checkNoSecret(d.value, `initial_knowledge[${i}].definition`, `第 ${i + 1} 条知识的名词解释`);
      if (dSec) return { ok: false, refusal: dSec };
      parsedItems.push({ term: t.value, definition: d.value });
    }
    if (parsedItems.length === 0) return { ok: false, refusal: refuse(400, 'knowledge_required', '创建新分叉时至少需填写 1 条有效知识（名词 + 解释，或已有词条的 knowledge_id）', { field: 'initial_knowledge' }) };
    if (parsedItems.length > 50) return { ok: false, refusal: refuse(400, 'knowledge_too_many', '单次分叉最多同时附带 50 条知识', { field: 'initial_knowledge' }) };
    return {
      ok: true,
      value: {
        parentId,
        name: nameCheck.value,
        metaDomainId: metaIdCheck.value,
        requestId: reqIdCheck.value,
        parsedItems,
      },
    };
  }

  private async createBranchInSerial(
    v: { parentId: number; name: string; metaDomainId: string; requestId: string; parsedItems: InitialEntry[] },
    actor: KnowledgeTreeActor,
    now: number,
    internalOpts?: { failAfter?: BranchStep; approval?: { proposedBy: KnowledgeTreeActor; approvedBy: KnowledgeTreeActor; proposalId: number; seen?: ReadonlyMap<number, number> } },
  ): Promise<{ ok: true; domain: DomainNode; knowledge: KnowledgeEntry[]; growth_event: GrowthEvent | null; state: KnowledgeTreeState; real_rings_added: number } | KnowledgeTreeRefusal> {
    const { parentId, name, metaDomainId, requestId, parsedItems } = v;
    const proposedBy = internalOpts?.approval?.proposedBy;
    const approvedBy = internalOpts?.approval?.approvedBy;
    try {
      const s = await this.store();
      const { activeDomains, activeKnowledge, maxDepth: currentMaxDepth } = await this.reconcile(s, actor.by, now);
      const beforeReal = realRingsFormula(activeDomains.length, activeKnowledge.length);
      const meta = await this.allMeta(s);

      const boundMeta = meta.find((m) => m.id === metaDomainId && m.status === 'active');
      if (!boundMeta) return refuse(400, 'meta_domain_invalid', `系统元领域「${metaDomainId}」不存在或已归档`, { field: 'meta_domain_id' });

      let parentDepth = 0;
      if (parentId > 0) {
        const parent = activeDomains.find((d) => d.id === parentId);
        if (!parent) return refuse(404, 'parent_not_found', `父领域 #${parentId} 不存在或已撤回`, { field: 'parent_id' });
        if (parent.locked) return refuse(409, 'domain_locked', `父领域「${parent.name}」已锁定，不能在其下新建分叉`, { field: 'parent_id' });
        parentDepth = parent.depth;
      }

      // 检查同父节点重名与断点续写
      const dupSibling = activeDomains.find((d) => d.parent_id === parentId && d.name.toLowerCase() === name.toLowerCase());
      let domain: DomainNode | null = null;
      let isBreaker = false;
      let resuming = false;
      const newDepth = parentDepth + 1;

      if (dupSibling) {
        const existingEntries = activeKnowledge.filter((k) => k.domain_id === dupSibling.id);
        const sameActor = dupSibling.created_by === actor.by;
        const sameReq = Boolean(requestId) && dupSibling.request_id === requestId;
        if (sameActor && (existingEntries.length === 0 || sameReq)) {
          domain = dupSibling;
          isBreaker = dupSibling.is_depth_breaker;
          resuming = true;
        } else {
          return refuse(409, 'domain_duplicate', `同父节点下已存在同名分叉领域「${name}」`, { field: 'name' });
        }
      }

      // 要迁入的几条先全部核过再动手：有一条动不了，枝也不长
      const arriving = takeIn(parsedItems, activeDomains, activeKnowledge, { here: domain?.id, seen: internalOpts?.approval?.seen });
      if (!arriving.ok) return arriving.refusal;
      const clashing = arriving.list.length ? refuseClash(parsedItems, activeKnowledge) : null;
      if (clashing) return clashing;

      if (!domain) {
        isBreaker = newDepth > currentMaxDepth;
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
            status: 'active',
            withdrawn_by: '',
            withdrawn_at: 0,
            request_id: requestId,
            version: 1,
            locked: false,
            locked_by: '',
            locked_at: 0,
            updated_by: actor.by,
            updated_by_name: actor.name,
            updated_at: now,
            proposed_by: proposedBy?.by ?? '',
            proposed_by_name: proposedBy?.name ?? '',
            approved_by: approvedBy?.by ?? '',
            approved_by_name: approvedBy?.name ?? '',
          }],
          { actor: actor.by, at: now, idemKey: idem('ktree-branch'), note: `新增分叉领域「${name}」（第 ${newDepth} 层）` },
        );
        const domainId = domainRes.ids?.[0];
        if (!domainId) throw new Error('台库未返回新建分叉领域的编号');
        domain = {
          id: domainId,
          parent_id: parentId,
          depth: newDepth,
          name,
          meta_domain_id: boundMeta.id,
          is_depth_breaker: isBreaker,
          created_by: actor.by,
          created_by_name: actor.name,
          created_at: now,
          status: 'active',
          withdrawn_by: '',
          withdrawn_at: 0,
          request_id: requestId,
          version: 1,
          locked: false,
          locked_by: '',
          locked_at: 0,
          updated_by: actor.by,
          updated_by_name: actor.name,
          updated_at: now,
          proposed_by: proposedBy?.by ?? '',
          proposed_by_name: proposedBy?.name ?? '',
          approved_by: approvedBy?.by ?? '',
          approved_by_name: approvedBy?.name ?? '',
        };
        if (internalOpts?.failAfter === 'domain') throw new Error('SIMULATED_CRASH_AFTER_DOMAIN');
      }

      // 第 2 步：补齐尚不存在的初始词条（续写时跳过已写入的同名词条）
      const already = activeKnowledge.filter((k) => k.domain_id === domain.id);
      const alreadyTerms = new Set(already.map((k) => k.term.toLowerCase()));
      const toInsert = parsedItems.filter((it) => !it.knowledge_id && !alreadyTerms.has(it.term.toLowerCase()));
      let knowledge: KnowledgeEntry[] = [...already];
      if (toInsert.length > 0) {
        const fresh = toInsert.map((it) => freshEntry({ domain_id: domain.id, term: it.term, definition: it.definition }, actor, now));
        const knowRes = await s.append(
          'knowledge_entries',
          fresh.map(freshEntryRow),
          { actor: actor.by, at: now, idemKey: idem('ktree-know'), note: `为领域「${name}」写入 ${toInsert.length} 条知识` },
        );
        fresh.forEach((k, idx) => knowledge.push({ ...k, id: knowRes.ids?.[idx] ?? 0 }));
      }
      const written = knowledge.filter((k) => k.version === 1 && k.updated_at === domain.created_at).map((k) => k.id);
      if (internalOpts?.failAfter === 'knowledge') throw new Error('SIMULATED_CRASH_AFTER_KNOWLEDGE');
      if (arriving.list.length > 0) knowledge.push(...await this.moveInto(s, domain, arriving.list, actor, now, { ...internalOpts, resuming }));

      // 第 3 步：若发生破层（或续写补漏），记录年轮跃迁
      let growthEvent: GrowthEvent | null = null;
      const finalMaxDepth = Math.max(currentMaxDepth, domain.depth);
      const formula = depthFormula(finalMaxDepth);

      if (isBreaker && !resuming) {
        const evBody: Omit<GrowthEvent, 'id'> = {
          event_type: 'breakthrough',
          depth: domain.depth,
          domain_count: formula.domain_count,
          knowledge_count: formula.knowledge_count,
          meta_count: formula.meta_count,
          meta_knowledge_count: formula.meta_knowledge_count,
          sum_value: formula.sum_value,
          rings_total: formula.rings_total,
          rings_added: formula.rings_added,
          last_prime: formula.last_prime,
          next_prime: formula.next_prime,
          breaker_domain_id: domain.id,
          breaker_domain_name: name,
          breaker_by: actor.by,
          breaker_by_name: actor.name,
          created_at: now,
        };
        const evRes = await s.append('growth_events', [evBody], {
          actor: actor.by,
          at: now,
          idemKey: idem(`ktree-depth-${domain.depth}`),
          note: `突破第 ${domain.depth} 层：合值 ${formula.sum_value}，新增 ${formula.rings_added} 圈年轮`,
        });
        growthEvent = { ...evBody, id: evRes.ids?.[0] ?? 0 };
      } else if (resuming) {
        const rec = await this.reconcile(s, actor.by, now);
        growthEvent = rec.events.find((e) => e.breaker_domain_id === domain.id && e.event_type === 'breakthrough') ?? null;
      }
      if (internalOpts?.failAfter === 'growth') throw new Error('SIMULATED_CRASH_AFTER_GROWTH');

      // 第 4 步：同步汇总变量
      await this.syncVars(
        s,
        finalMaxDepth,
        formula,
        activeDomains.length + (resuming ? 0 : 1),
        activeKnowledge.length + toInsert.length,
        actor.by,
        now,
      );
      const state = await this.getState();
      const realRingsAdded = Math.max(0, Number(BigInt(state.real_rings.rings_total) - BigInt(beforeReal.rings_total)));
      this.told(approvedBy ?? actor, grew(domain, written, internalOpts?.approval?.proposalId));
      return { ok: true as const, domain, knowledge, growth_event: growthEvent, state, real_rings_added: realRingsAdded };
    } catch (e) {
      if (isBenchLimitError(e)) return refuse(507, 'storage_full', '知识树台库已满了，无法继续写入');
      throw e;
    }
  }

  /** 把已有的几条整批挪进刚长出来的枝：编号不变，各记一行从哪挪来的。上次写了留底就断开的，接着长时不再记第二行 */
  private async moveInto(
    s: BenchStore, home: DomainNode, list: readonly KnowledgeEntry[], actor: KnowledgeTreeActor, now: number,
    opts: { failAfter?: BranchStep; approval?: { proposalId: number }; resuming: boolean },
  ): Promise<KnowledgeEntry[]> {
    const why = `随新枝「${home.name}」迁入${opts.approval ? `（提请 #${opts.approval.proposalId}）` : ''}`;
    const written = opts.resuming ? (await this.allRevisions(s)).filter((r) => r.target_kind === 'knowledge' && r.before_domain_id > 0 && r.after_domain_id === home.id) : [];
    const rows = list.filter((k) => !written.some((r) => r.target_id === k.id && r.from_version === k.version)).map((k) => revisionRow({
      target_kind: 'knowledge', target_id: k.id, domain_id: home.id, from_version: k.version, to_version: k.version + 1,
      before_term: k.term, before_definition: k.definition, after_term: k.term, after_definition: k.definition,
      why, actor_by: actor.by, actor_name: actor.name, created_at: now, request_id: '', reverted_from_revision_id: 0,
      ...TEXT_ONLY, before_domain_id: k.domain_id, after_domain_id: home.id,
    }));
    if (rows.length) {
      const res = await s.append('knowledge_revisions', rows, { actor: actor.by, at: now, idemKey: idem('ktree-rev-move-in'), note: `${rows.length} 条词条迁入领域 #${home.id}` });
      this.told(actor, ...rows.map((r, i) => revised(asRevision({ ...r, id: res.ids?.[i] }))));
    }
    if (opts.failAfter === 'move') throw new Error('SIMULATED_CRASH_AFTER_MOVE');
    const moved = list.map((k) => ({ ...k, domain_id: home.id, version: k.version + 1, updated_by: actor.by, updated_by_name: actor.name, updated_at: now }));
    await s.upsert('knowledge_entries', moved.map(knowledgeRow), { actor: actor.by, at: now, idemKey: idem('ktree-move-in'), note: `${list.length} 条词条迁入领域「${home.name}」` });
    return moved;
  }

  /** 全团队共养：向已有领域补充知识名词解释（含锁检查、口令拦截、重名返回已有条目、幂等与频控） */
  async addKnowledge(
    input: { domain_id?: unknown; term?: unknown; definition?: unknown; superseded_by?: unknown; see_also?: unknown; aliases?: unknown; why?: unknown; request_id?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
    opts?: { enforceRateLimit?: boolean; requireWhy?: boolean; requireRequestId?: boolean },
  ): Promise<{ ok: true; entry: KnowledgeEntry; real_rings: RealRingsFormula; real_rings_added: number; replayed?: boolean } | KnowledgeTreeRefusal> {
    const domainId = typeof input.domain_id === 'number' && Number.isInteger(input.domain_id) && input.domain_id > 0 ? input.domain_id : 0;
    if (!domainId) return refuse(400, 'domain_id_invalid', '所属领域编号须为正整数', { field: 'domain_id' });
    const termCheck = checkText(input.term, 'term', '名词', TEXT_LIMITS.term, { required: true });
    if (!termCheck.ok) return termCheck.refusal;
    const termSec = checkNoSecret(termCheck.value, 'term', '名词');
    if (termSec) return termSec;
    const defCheck = checkText(input.definition, 'definition', '名词解释', TEXT_LIMITS.definition, { required: true });
    if (!defCheck.ok) return defCheck.refusal;
    const defSec = checkNoSecret(defCheck.value, 'definition', '名词解释');
    if (defSec) return defSec;
    if (input.superseded_by !== undefined) {
      return refuse(400, 'superseded_by_new_entry', '新写的词条不标「被取代」；要标的是旧的那条：带旧词条的 knowledge_id + version，superseded_by 填新这条的编号', { field: 'superseded_by' });
    }
    const linkCheck = checkLinks({ see_also: input.see_also, aliases: input.aliases });
    if (!linkCheck.ok) return linkCheck.refusal;
    const links = linkCheck.value;
    const aliases = aliasesBeside(termCheck.value, links.aliases ?? []);
    const whyCheck = checkText(input.why, 'why', '修改原因', TEXT_LIMITS.why, { required: opts?.requireWhy });
    if (!whyCheck.ok) return whyCheck.refusal;
    const whySec = checkNoSecret(whyCheck.value, 'why', '修改原因');
    if (whySec) return whySec;
    const reqCheck = checkText(input.request_id, 'request_id', '请求号', TEXT_LIMITS.request_id, { required: opts?.requireRequestId });
    if (!reqCheck.ok) return reqCheck.refusal;

    const reqId = reqCheck.value;
    // 后来加的几项只在传了的时候才进摘要：以前发过的请求原样重发，摘要逐字不变
    const digest = JSON.stringify({ op: 'write_create', domain_id: domainId, term: termCheck.value, definition: defCheck.value, ...links });

    return this.serial(async () => {
      try {
        const s = await this.store();
        const replay = await this.checkWriteOpIdempotency(s, actor.by, reqId, 'write_create', digest, now);
        if (replay) return replay as { ok: true; entry: KnowledgeEntry; real_rings: RealRingsFormula; real_rings_added: number; replayed: true } | KnowledgeTreeRefusal;
        if (opts?.enforceRateLimit) {
          const limited = await this.checkHourlyWriteLimit(s, actor.by, now);
          if (limited) return limited;
        }
        const { activeDomains, knowledge, activeKnowledge, maxDepth } = await this.reconcile(s, actor.by, now);
        const target = activeDomains.find((d) => d.id === domainId);
        if (!target) return refuse(404, 'domain_not_found', `领域 #${domainId} 不存在或已撤回`, { field: 'domain_id' });
        if (target.locked) return refuse(409, 'domain_locked', `领域「${target.name}」已锁定，不能向其直接新增词条`, { field: 'domain_id' });
        const taken = nameTaken(activeKnowledge, domainId, 0, [termCheck.value, ...aliases]);
        if (taken) {
          return refuseTaken(taken, target.name, termCheck.value, `领域「${target.name}」下已存在名词「${termCheck.value}」（编号 #${taken.entry.id}，第 ${taken.entry.version} 版），请改为更新该词条`);
        }
        const badLink = checkPointers(0, links, knowledge, activeKnowledge);
        if (badLink) return badLink;

        const fresh = freshEntry({ domain_id: domainId, term: termCheck.value, definition: defCheck.value, request_id: reqId, see_also: links.see_also, aliases }, actor, now);
        const res = await s.append(
          'knowledge_entries',
          [freshEntryRow(fresh)],
          { actor: actor.by, at: now, idemKey: idem('ktree-entry'), note: `领域「${target.name}」补充知识「${termCheck.value}」` },
        );
        const entry: KnowledgeEntry = { ...fresh, id: res.ids?.[0] ?? 0 };
        const beforeReal = realRingsFormula(activeDomains.length, activeKnowledge.length);
        const afterReal = realRingsFormula(activeDomains.length, activeKnowledge.length + 1);
        await this.syncVars(s, maxDepth, depthFormula(maxDepth), activeDomains.length, activeKnowledge.length + 1, actor.by, now);
        const out = {
          ok: true as const,
          entry,
          real_rings: afterReal,
          real_rings_added: Math.max(0, Number(BigInt(afterReal.rings_total) - BigInt(beforeReal.rings_total))),
        };
        this.told(actor, wrote(entry, now));
        if (reqId || opts?.enforceRateLimit) {
          await this.recordWriteOp(s, actor.by, reqId || idem('ktree-op'), 'write_create', digest, 'knowledge', entry.id, { real_rings_added: out.real_rings_added }, now);
        }
        return out;
      } catch (e) {
        if (isBenchLimitError(e)) return refuse(507, 'storage_full', '知识树台库已满了，无法继续写入');
        throw e;
      }
    });
  }

  /**
   * 撤回一个领域（软标 status = withdrawn，不真删）：
   *   · 本人建的且下面没有生效子分叉能撤；管理员都能撤（仍须先撤子分叉以保持树形完整）。
   *   · 最大深度永远照树现在的样子算：撤掉唯一最深的那个，深度和年轮就退回去，流水里留一行「撤回」；
   *     同层还有别的生效领域，最早的那个自动顶上成为破层节点。
   */
  async withdrawDomain(
    domainId: number,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; domain: DomainNode; replaced_breaker: DomainNode | null; rollback_event: GrowthEvent | null; state: KnowledgeTreeState } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(domainId) || domainId <= 0) return refuse(400, 'domain_id_invalid', '领域编号须为正整数');

    return this.serial(async () => {
      const s = await this.store();
      const { activeDomains, activeKnowledge, maxDepth: prevMaxDepth } = await this.reconcile(s, actor.by, now);
      const target = activeDomains.find((d) => d.id === domainId);
      if (!target) return refuse(404, 'domain_not_found', `领域 #${domainId} 不存在或已撤回`);
      if (target.locked) return refuse(409, 'domain_locked', `领域「${target.name}」已锁定，需管理员先解锁再撤回`);
      if (!isAdmin && target.created_by !== actor.by) {
        return refuse(403, 'withdraw_forbidden', '只能撤回自己新建的领域（管理员可撤回任意领域）');
      }
      const hasChild = activeDomains.some((d) => d.parent_id === domainId);
      if (hasChild) {
        return refuse(409, 'domain_has_children', `领域「${target.name}」下面还有子分叉，请先撤回子分叉`);
      }
      const lockedEntries = activeKnowledge.filter((k) => k.domain_id === domainId && k.locked);
      if (lockedEntries.length > 0) {
        const preview = lockedEntries.slice(0, 10).map((k) => `「${k.term}」`).join('、');
        const suffix = lockedEntries.length > 10 ? `等 ${lockedEntries.length} 条` : '';
        return refuse(409, 'domain_has_locked_knowledge', `领域「${target.name}」下有已锁定的词条（${preview}${suffix}），请管理员先解锁再撤回`);
      }

      const withdrawn: DomainNode = {
        ...target,
        is_depth_breaker: false,
        status: 'withdrawn',
        withdrawn_by: actor.by,
        withdrawn_at: now,
      };
      const updates: Record<string, unknown>[] = [domainRow(withdrawn)];

      const remaining = activeDomains.filter((d) => d.id !== domainId);
      const sameDepth = remaining
        .filter((d) => d.depth === target.depth)
        .sort((a, b) => a.created_at - b.created_at || a.id - b.id);

      let replacedBreaker: DomainNode | null = null;
      if (target.is_depth_breaker && sameDepth.length > 0) {
        replacedBreaker = { ...sameDepth[0], is_depth_breaker: true };
        updates.push(domainRow(replacedBreaker));
      }

      await s.upsert('domains', updates, { actor: actor.by, at: now, idemKey: idem('ktree-withdraw-domain'), note: `撤回领域「${target.name}」` });

      const newMaxDepth = remaining.reduce((m, d) => Math.max(m, d.depth), 0);
      const newFormula = depthFormula(newMaxDepth);
      let rollbackEvent: GrowthEvent | null = null;

      if (newMaxDepth < prevMaxDepth) {
        const prevFormula = depthFormula(prevMaxDepth);
        const lostRings = BigInt(prevFormula.rings_total) - BigInt(newFormula.rings_total);
        const evBody: Omit<GrowthEvent, 'id'> = {
          event_type: 'withdraw',
          depth: newMaxDepth,
          domain_count: newFormula.domain_count,
          knowledge_count: newFormula.knowledge_count,
          meta_count: newFormula.meta_count,
          meta_knowledge_count: newFormula.meta_knowledge_count,
          sum_value: newFormula.sum_value,
          rings_total: newFormula.rings_total,
          rings_added: `-${lostRings.toString()}`,
          last_prime: newFormula.last_prime,
          next_prime: newFormula.next_prime,
          breaker_domain_id: target.id,
          breaker_domain_name: target.name,
          breaker_by: actor.by,
          breaker_by_name: actor.name,
          created_at: now,
        };
        const evRes = await s.append('growth_events', [evBody], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-rollback'),
          note: `撤回最深领域「${target.name}」，树退回第 ${newMaxDepth} 层（-${lostRings.toString()} 圈年轮）`,
        });
        rollbackEvent = { ...evBody, id: evRes.ids?.[0] ?? 0 };
      }

      const remainingKnowledgeCount = activeKnowledge.filter((k) => k.domain_id !== domainId).length;
      await this.syncVars(s, newMaxDepth, newFormula, remaining.length, remainingKnowledgeCount, actor.by, now);
      const state = await this.getState();
      this.told(actor, turned('withdraw', now, 0, domainId));
      return { ok: true as const, domain: withdrawn, replaced_breaker: replacedBreaker, rollback_event: rollbackEvent, state };
    });
  }

  /** 恢复已撤回的领域（管理员随时可恢复；普通成员仅可在撤回后 5 分钟内恢复本人撤回的领域） */
  async restoreDomain(
    domainId: number,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; domain: DomainNode; growth_event: GrowthEvent | null; state: KnowledgeTreeState } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(domainId) || domainId <= 0) return refuse(400, 'domain_id_invalid', '领域编号须为正整数');

    return this.serial(async () => {
      const s = await this.store();
      const { domains, activeDomains, maxDepth: prevMaxDepth } = await this.reconcile(s, actor.by, now);
      const target = domains.find((d) => d.id === domainId);
      if (!target) return refuse(404, 'domain_not_found', `领域 #${domainId} 不存在`);
      if (target.status !== 'withdrawn') return refuse(409, 'domain_not_withdrawn', `领域「${target.name}」当前未撤回`);
      if (!isAdmin) {
        if (target.withdrawn_by !== actor.by || target.created_by !== actor.by) {
          return refuse(403, 'restore_forbidden', '只能恢复本人撤回的领域（他人记录请联系管理员恢复）');
        }
        if (target.withdrawn_at <= 0 || now < target.withdrawn_at || (now - target.withdrawn_at) > SELF_RESTORE_WINDOW_MS) {
          return refuse(403, 'restore_window_expired', '已超过 5 分钟撤销时限，请联系管理员恢复');
        }
      }
      if (target.parent_id > 0 && !activeDomains.some((d) => d.id === target.parent_id)) {
        return refuse(409, 'parent_withdrawn', `父领域 #${target.parent_id} 仍处于撤回状态，请先恢复父领域`);
      }
      const dup = activeDomains.find((d) => d.parent_id === target.parent_id && d.name.toLowerCase() === target.name.toLowerCase());
      if (dup) return refuse(409, 'domain_duplicate', `同父节点下已存在同名生效领域「${target.name}」，无法恢复`);

      const restored: DomainNode = {
        ...target,
        status: 'active',
        withdrawn_by: '',
        withdrawn_at: 0,
      };
      await s.upsert('domains', [domainRow(restored)], { actor: actor.by, at: now, idemKey: idem('ktree-restore-domain'), note: `恢复领域「${target.name}」` });

      let growthEvent: GrowthEvent | null = null;
      if (restored.depth > prevMaxDepth) {
        const fd = depthFormula(restored.depth);
        const evBody: Omit<GrowthEvent, 'id'> = {
          event_type: 'restore',
          depth: restored.depth,
          domain_count: fd.domain_count,
          knowledge_count: fd.knowledge_count,
          meta_count: fd.meta_count,
          meta_knowledge_count: fd.meta_knowledge_count,
          sum_value: fd.sum_value,
          rings_total: fd.rings_total,
          rings_added: fd.rings_added,
          last_prime: fd.last_prime,
          next_prime: fd.next_prime,
          breaker_domain_id: restored.id,
          breaker_domain_name: restored.name,
          breaker_by: actor.by,
          breaker_by_name: actor.name,
          created_at: now,
        };
        const evRes = await s.append('growth_events', [evBody], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-restore-growth'),
          note: `恢复领域「${target.name}」，树重回第 ${restored.depth} 层`,
        });
        growthEvent = { ...evBody, id: evRes.ids?.[0] ?? 0 };
      }

      await this.reconcile(s, actor.by, now);
      const state = await this.getState();
      this.told(actor, turned('restore', now, 0, domainId));
      return { ok: true as const, domain: restored, growth_event: growthEvent, state };
    });
  }

  /** 撤回一条知识词条（软标 status = withdrawn，本人或管理员可撤） */
  async withdrawKnowledge(
    entryId: number,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; entry: KnowledgeEntry } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(entryId) || entryId <= 0) return refuse(400, 'entry_id_invalid', '词条编号须为正整数');

    return this.serial(async () => {
      const s = await this.store();
      const { activeDomains, activeKnowledge, maxDepth } = await this.reconcile(s, actor.by, now);
      const target = activeKnowledge.find((k) => k.id === entryId);
      if (!target) return refuse(404, 'entry_not_found', `知识词条 #${entryId} 不存在或已撤回`);
      const parentDomain = activeDomains.find((d) => d.id === target.domain_id);
      if (target.locked) return refuse(409, 'entry_locked', `词条「${target.term}」已锁定，不能撤回`);
      if (parentDomain?.locked) return refuse(409, 'domain_locked', `所属领域「${parentDomain.name}」已锁定，其下词条不能撤回`);
      if (!isAdmin && target.created_by !== actor.by) {
        return refuse(403, 'withdraw_forbidden', '只能撤回自己填写的知识词条（管理员可撤回任意词条）');
      }
      const withdrawn: KnowledgeEntry = {
        ...target,
        status: 'withdrawn',
        withdrawn_by: actor.by,
        withdrawn_at: now,
      };
      await s.upsert('knowledge_entries', [knowledgeRow(withdrawn)], { actor: actor.by, at: now, idemKey: idem('ktree-withdraw-entry'), note: `撤回知识词条「${target.term}」` });
      await this.syncVars(s, maxDepth, depthFormula(maxDepth), activeDomains.length, activeKnowledge.length - 1, actor.by, now);
      this.told(actor, turned('withdraw', now, entryId, target.domain_id));
      return { ok: true as const, entry: withdrawn };
    });
  }

  /** 恢复已撤回的知识词条（管理员随时可恢复；普通成员仅可在撤回后 5 分钟内恢复本人撤回的词条） */
  async restoreKnowledge(
    entryId: number,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; entry: KnowledgeEntry } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(entryId) || entryId <= 0) return refuse(400, 'entry_id_invalid', '词条编号须为正整数');

    return this.serial(async () => {
      const s = await this.store();
      const { activeDomains, knowledge, activeKnowledge, maxDepth } = await this.reconcile(s, actor.by, now);
      const target = knowledge.find((k) => k.id === entryId);
      if (!target) return refuse(404, 'entry_not_found', `知识词条 #${entryId} 不存在`);
      if (target.status !== 'withdrawn') return refuse(409, 'entry_not_withdrawn', `知识词条「${target.term}」当前未撤回`);
      if (!isAdmin) {
        if (target.withdrawn_by !== actor.by || target.created_by !== actor.by) {
          return refuse(403, 'restore_forbidden', '只能恢复本人撤回的词条（他人记录请联系管理员恢复）');
        }
        if (target.withdrawn_at <= 0 || now < target.withdrawn_at || (now - target.withdrawn_at) > SELF_RESTORE_WINDOW_MS) {
          return refuse(403, 'restore_window_expired', '已超过 5 分钟撤销时限，请联系管理员恢复');
        }
      }
      const parentDomain = activeDomains.find((d) => d.id === target.domain_id);
      if (!parentDomain) {
        return refuse(409, 'domain_withdrawn', `所属领域 #${target.domain_id} 已撤回，请先恢复该领域`);
      }
      if (parentDomain.locked) {
        return refuse(409, 'domain_locked', `所属领域「${parentDomain.name}」已锁定，不能恢复其下词条`);
      }
      const taken = nameTaken(activeKnowledge, target.domain_id, target.id, [target.term, ...target.aliases]);
      if (taken?.as === 'term' && taken.name === target.term) return refuse(409, 'term_duplicate', `该领域下已存在同名生效词条「${target.term}」，无法恢复`);
      if (taken) return refuse(409, 'term_duplicate', `该领域下 #${taken.entry.id}「${taken.entry.term}」已经占用「${taken.name}」这个说法，无法恢复`);

      const restored: KnowledgeEntry = {
        ...target,
        status: 'active',
        withdrawn_by: '',
        withdrawn_at: 0,
        updated_by: actor.by,
        updated_by_name: actor.name,
        updated_at: now,
      };
      await s.upsert('knowledge_entries', [knowledgeRow(restored)], { actor: actor.by, at: now, idemKey: idem('ktree-restore-entry'), note: `恢复知识词条「${target.term}」` });
      await this.syncVars(s, maxDepth, depthFormula(maxDepth), activeDomains.length, activeKnowledge.length + 1, actor.by, now);
      this.told(actor, turned('restore', now, entryId, target.domain_id));
      return { ok: true as const, entry: restored };
    });
  }

  // ── 幂等、每小时上限、锁定、修订留底、退回与待审分叉审批（网页与 MCP 共用同一处串行判定） ──

  private async checkWriteOpIdempotency(
    s: BenchStore,
    sessionKey: string,
    requestId: string,
    op: 'write_create' | 'write_update_entry' | 'write_rename_domain' | 'propose_branch',
    payloadDigest: string,
    now: number,
  ): Promise<Record<string, unknown> | KnowledgeTreeRefusal | null> {
    if (!requestId) return null;
    const res = await s.query({
      dataset: 'mcp_write_ops',
      filter: [
        { col: 'session_key', op: 'eq', value: sessionKey },
        { col: 'request_id', op: 'eq', value: requestId },
        { col: 'created_at', op: 'gte', value: now - MCP_WRITE_OPS_RETENTION_MS },
      ],
      sort: [{ col: 'id', dir: 'desc' }],
      limit: 1,
    });
    if (res.rows.length === 0) return null;
    const hit = asWriteOp(res.rows[0]);
    if (hit.op !== op || hit.payload_digest !== payloadDigest) {
      return refuse(409, 'request_id_conflict', '同一个 request_id 不能用于不同的修改内容，请换一个新的 request_id', { field: 'request_id' });
    }
    let meta: { revision_id?: number; real_rings_added?: number; revision?: { id?: number } } = {};
    if (hit.result_json) {
      try {
        const parsed = JSON.parse(hit.result_json);
        if (parsed && typeof parsed === 'object') meta = parsed as typeof meta;
      } catch { /* 兼容空串或旧元数据 */ }
    }
    const revId = typeof meta.revision_id === 'number'
      ? meta.revision_id
      : typeof meta.revision?.id === 'number'
      ? meta.revision.id
      : 0;

    if (op === 'write_create') {
      const [domains, knowledge] = await Promise.all([this.allDomains(s), this.allKnowledge(s)]);
      const entry = knowledge.find((k) => k.id === hit.target_id);
      if (!entry) return refuse(404, 'entry_not_found', `幂等重放对应的词条 #${hit.target_id} 已不存在`);
      const { activeDomains, activeKnowledge } = this.computeActiveState(domains, knowledge);
      const real_rings = realRingsFormula(activeDomains.length, activeKnowledge.length);
      const real_rings_added = typeof meta.real_rings_added === 'number' ? meta.real_rings_added : 0;
      return { ok: true as const, entry, real_rings, real_rings_added, replayed: true as const };
    }
    if (op === 'write_update_entry') {
      const [knowledge, revisions] = await Promise.all([this.allKnowledge(s), this.allRevisions(s)]);
      const entry = knowledge.find((k) => k.id === hit.target_id);
      if (!entry) return refuse(404, 'entry_not_found', `幂等重放对应的词条 #${hit.target_id} 已不存在`);
      const revision = (revId > 0 ? revisions.find((r) => r.id === revId) : undefined)
        ?? revisions.find((r) => r.target_kind === 'knowledge' && r.target_id === entry.id && r.request_id === requestId)
        ?? {
          id: revId,
          target_kind: 'knowledge' as const,
          target_id: entry.id,
          domain_id: entry.domain_id,
          from_version: Math.max(1, entry.version - 1),
          to_version: entry.version,
          before_term: entry.term,
          before_definition: '',
          after_term: entry.term,
          after_definition: entry.definition,
          why: '',
          actor_by: entry.updated_by,
          actor_name: entry.updated_by_name,
          created_at: entry.updated_at,
          request_id: requestId,
          reverted_from_revision_id: 0,
          ...TEXT_ONLY,
        };
      return { ok: true as const, entry, revision, replayed: true as const };
    }
    if (op === 'write_rename_domain') {
      const [domains, revisions] = await Promise.all([this.allDomains(s), this.allRevisions(s)]);
      const domain = domains.find((d) => d.id === hit.target_id);
      if (!domain) return refuse(404, 'domain_not_found', `幂等重放对应的领域 #${hit.target_id} 已不存在`);
      const revision = (revId > 0 ? revisions.find((r) => r.id === revId) : undefined)
        ?? revisions.find((r) => r.target_kind === 'domain' && r.target_id === domain.id && r.request_id === requestId)
        ?? {
          id: revId,
          target_kind: 'domain' as const,
          target_id: domain.id,
          domain_id: domain.id,
          from_version: Math.max(1, domain.version - 1),
          to_version: domain.version,
          before_term: domain.name,
          before_definition: '',
          after_term: domain.name,
          after_definition: '',
          why: '',
          actor_by: domain.updated_by,
          actor_name: domain.updated_by_name,
          created_at: domain.updated_at,
          request_id: requestId,
          reverted_from_revision_id: 0,
          ...TEXT_ONLY,
        };
      return { ok: true as const, domain, revision, replayed: true as const };
    }
    const got = await this.getProposal(hit.target_id);
    if (!got.ok) return got;
    return { ok: true as const, proposal: got.proposal, replayed: true as const };
  }

  private async checkHourlyWriteLimit(s: BenchStore, sessionKey: string, now: number): Promise<KnowledgeTreeRefusal | null> {
    const cutoff = now - 3_600_000;
    const res = await s.query({
      dataset: 'mcp_write_ops',
      select: ['id'],
      filter: [
        { col: 'session_key', op: 'eq', value: sessionKey },
        { col: 'created_at', op: 'gt', value: cutoff },
      ],
      limit: MCP_HOURLY_WRITE_LIMIT,
    });
    if (res.rows.length >= MCP_HOURLY_WRITE_LIMIT) {
      return refuse(429, 'rate_limited', `当前会话最近 1 小时写入已达上限（${MCP_HOURLY_WRITE_LIMIT} 次），请稍后再试`);
    }
    return null;
  }

  private async pruneExpiredWriteOps(s: BenchStore, sessionKey: string, now: number): Promise<void> {
    const expiredCutoff = now - MCP_WRITE_OPS_RETENTION_MS;
    for (let round = 0; round < 20; round++) {
      const old = await s.query({
        dataset: 'mcp_write_ops',
        select: ['id'],
        filter: [{ col: 'created_at', op: 'lt', value: expiredCutoff }],
        sort: [{ col: 'id', dir: 'asc' }],
        limit: 1000,
      });
      if (old.rows.length === 0) break;
      await s.deleteRows(
        'mcp_write_ops',
        old.rows.map((r) => ({ id: Number(r.id) })),
        { actor: sessionKey, at: now, idemKey: idem('ktree-wop-prune'), note: `清理 ${old.rows.length} 条超过 7 天的知识树写入记录` },
      );
      if (old.rows.length < 1000) break;
    }
  }

  private async recordWriteOp(
    s: BenchStore,
    sessionKey: string,
    requestId: string,
    op: string,
    payloadDigest: string,
    targetKind: string,
    targetId: number,
    meta: { revision_id?: number; real_rings_added?: number },
    now: number,
  ): Promise<void> {
    await this.pruneExpiredWriteOps(s, sessionKey, now);
    await s.append('mcp_write_ops', [{
      session_key: sessionKey,
      request_id: requestId,
      op,
      payload_digest: payloadDigest,
      target_kind: targetKind,
      target_id: targetId,
      result_json: JSON.stringify(meta),
      created_at: now,
    }], { actor: sessionKey, at: now, idemKey: idem('ktree-wop'), note: `记录知识树写操作 ${op}` });
  }

  /** 管理员锁定或解锁领域（锁检查与写入在同一串行段内） */
  async setDomainLock(
    domainId: number,
    locked: boolean,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; domain: DomainNode } | KnowledgeTreeRefusal> {
    if (!isAdmin) return refuse(403, 'lock_admin_only', '只有管理员可以锁定或解锁领域');
    if (!Number.isInteger(domainId) || domainId <= 0) return refuse(400, 'domain_id_invalid', '领域编号须为正整数', { field: 'domain_id' });
    return this.serial(async () => {
      const s = await this.store();
      const domains = await this.allDomains(s);
      const target = domains.find((d) => d.id === domainId && d.status !== 'withdrawn');
      if (!target) return refuse(404, 'domain_not_found', `领域 #${domainId} 不存在或已撤回`);
      const next: DomainNode = {
        ...target,
        locked,
        locked_by: locked ? actor.by : '',
        locked_at: locked ? now : 0,
      };
      await s.upsert('domains', [domainRow(next)], { actor: actor.by, at: now, idemKey: idem('ktree-lock-domain'), note: `${locked ? '锁定' : '解锁'}领域「${target.name}」` });
      return { ok: true as const, domain: next };
    });
  }

  /** 管理员锁定或解锁词条（锁检查与写入在同一串行段内） */
  async setKnowledgeLock(
    entryId: number,
    locked: boolean,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; entry: KnowledgeEntry } | KnowledgeTreeRefusal> {
    if (!isAdmin) return refuse(403, 'lock_admin_only', '只有管理员可以锁定或解锁词条');
    if (!Number.isInteger(entryId) || entryId <= 0) return refuse(400, 'entry_id_invalid', '词条编号须为正整数', { field: 'knowledge_id' });
    return this.serial(async () => {
      const s = await this.store();
      const entries = await this.allKnowledge(s);
      const target = entries.find((k) => k.id === entryId && k.status !== 'withdrawn');
      if (!target) return refuse(404, 'entry_not_found', `知识词条 #${entryId} 不存在或已撤回`);
      const next: KnowledgeEntry = {
        ...target,
        locked,
        locked_by: locked ? actor.by : '',
        locked_at: locked ? now : 0,
      };
      await s.upsert('knowledge_entries', [knowledgeRow(next)], { actor: actor.by, at: now, idemKey: idem('ktree-lock-entry'), note: `${locked ? '锁定' : '解锁'}词条「${target.term}」` });
      return { ok: true as const, entry: next };
    });
  }

  /**
   * 修改已有知识词条（乐观锁 version、锁检查、口令拦截、修改留底、幂等与每小时上限）。
   *   · domain_id 填了别的枝就是把这条挪过去：编号、创建人、历史留底都不变，留底里记一行从哪枝到哪枝；可以同一次顺带改内容；
   *   · superseded_by / see_also / aliases 是指向与别名，没填就不动。
   */
  async updateKnowledge(
    input: {
      id?: unknown; version?: unknown; term?: unknown; definition?: unknown; domain_id?: unknown;
      superseded_by?: unknown; see_also?: unknown; aliases?: unknown; why?: unknown; request_id?: unknown;
    },
    actor: KnowledgeTreeActor,
    now = Date.now(),
    opts?: { enforceRateLimit?: boolean; requireRequestId?: boolean },
  ): Promise<{ ok: true; entry: KnowledgeEntry; revision: KnowledgeRevision; replayed?: boolean } | KnowledgeTreeRefusal> {
    const entryId = typeof input.id === 'number' && Number.isInteger(input.id) && input.id > 0 ? input.id : 0;
    if (typeof input.id === 'string' && META_ID_RE.test(input.id)) {
      return refuse(400, 'meta_domain_readonly', '元领域自带的名词由管理员维护，这里不能改也不能挪；knowledge_id 填词条编号（正整数）', { field: 'knowledge_id' });
    }
    if (!entryId) return refuse(400, 'entry_id_invalid', '词条编号须为正整数', { field: 'knowledge_id' });
    const expectedVersion = typeof input.version === 'number' && Number.isInteger(input.version) && input.version >= 1 ? input.version : 0;
    if (!expectedVersion) return refuse(400, 'version_invalid', 'version 须为大于等于 1 的整数（填读到的版本号）', { field: 'version' });

    const hasTerm = input.term !== undefined;
    const hasDef = input.definition !== undefined;
    const moveCheck = checkMoveTarget(input.domain_id);
    if (!moveCheck.ok) return moveCheck.refusal;
    const moveTo = moveCheck.value;
    const linkCheck = checkLinks({ superseded_by: input.superseded_by, see_also: input.see_also, aliases: input.aliases });
    if (!linkCheck.ok) return linkCheck.refusal;
    const links = linkCheck.value;
    if (!hasTerm && !hasDef && moveTo === undefined && Object.keys(links).length === 0) {
      return refuse(400, 'nothing_to_update', '至少填一项要改的：term、definition、domain_id（挪到哪根枝）、superseded_by、see_also、aliases');
    }

    let nextTermVal: string | undefined;
    if (hasTerm) {
      const tc = checkText(input.term, 'term', '名词', TEXT_LIMITS.term, { required: true });
      if (!tc.ok) return tc.refusal;
      const sec = checkNoSecret(tc.value, 'term', '名词');
      if (sec) return sec;
      nextTermVal = tc.value;
    }
    let nextDefVal: string | undefined;
    if (hasDef) {
      const dc = checkText(input.definition, 'definition', '名词解释', TEXT_LIMITS.definition, { required: true });
      if (!dc.ok) return dc.refusal;
      const sec = checkNoSecret(dc.value, 'definition', '名词解释');
      if (sec) return sec;
      nextDefVal = dc.value;
    }
    const whyCheck = checkText(input.why, 'why', '修改原因', TEXT_LIMITS.why, { required: true });
    if (!whyCheck.ok) return whyCheck.refusal;
    const whySec = checkNoSecret(whyCheck.value, 'why', '修改原因');
    if (whySec) return whySec;
    const reqCheck = checkText(input.request_id, 'request_id', '请求号', TEXT_LIMITS.request_id, { required: opts?.requireRequestId });
    if (!reqCheck.ok) return reqCheck.refusal;

    const reqId = reqCheck.value;
    // 后来加的几项只在传了的时候才进摘要：以前发过的请求原样重发，摘要逐字不变
    const digest = JSON.stringify({
      op: 'write_update_entry', id: entryId, version: expectedVersion, term: nextTermVal ?? null, definition: nextDefVal ?? null, why: whyCheck.value,
      ...(moveTo !== undefined ? { domain_id: moveTo } : {}), ...links,
    });

    return this.serial(async () => {
      try {
        const s = await this.store();
        const replay = await this.checkWriteOpIdempotency(s, actor.by, reqId, 'write_update_entry', digest, now);
        if (replay) return replay as { ok: true; entry: KnowledgeEntry; revision: KnowledgeRevision; replayed: true } | KnowledgeTreeRefusal;
        if (opts?.enforceRateLimit) {
          const limited = await this.checkHourlyWriteLimit(s, actor.by, now);
          if (limited) return limited;
        }
        const { activeDomains, knowledge, activeKnowledge } = await this.reconcile(s, actor.by, now);
        const target = activeKnowledge.find((k) => k.id === entryId);
        if (!target) return refuse(404, 'entry_not_found', `知识词条 #${entryId} 不存在或已撤回`, { field: 'knowledge_id' });
        const domain = activeDomains.find((d) => d.id === target.domain_id);
        if (!domain) return refuse(404, 'domain_not_found', `所属领域 #${target.domain_id} 不存在或已撤回`);
        if (target.locked) return refuse(409, 'entry_locked', `词条「${target.term}」已锁定，不能修改`, { field: 'knowledge_id' });
        if (domain.locked) return refuse(409, 'domain_locked', `所属领域「${domain.name}」已锁定，其下词条不能修改`, { field: 'domain_id' });
        if (target.version !== expectedVersion) {
          return refuse(409, 'version_conflict', `词条「${target.term}」版本已变为第 ${target.version} 版（你传入的是第 ${expectedVersion} 版），请先看当前内容再改`, {
            field: 'version',
            current: {
              knowledge_id: target.id,
              domain_id: target.domain_id,
              term: target.term,
              definition: target.definition,
              version: target.version,
              locked: target.locked,
              ...(target.superseded_by ? { superseded_by: target.superseded_by } : {}),
              ...(target.see_also.length ? { see_also: target.see_also } : {}),
              ...(target.aliases.length ? { aliases: target.aliases } : {}),
              updated_by_name: target.updated_by_name,
              updated_at: target.updated_at,
            },
          });
        }

        // 要挪去的枝：就在这根枝上不算挪
        const moving = moveTo !== undefined && moveTo !== target.domain_id;
        const home = moving ? activeDomains.find((d) => d.id === moveTo) : domain;
        if (!home) return refuse(404, 'domain_not_found', `要挪去的领域 #${moveTo} 不存在或已撤回`, { field: 'domain_id' });
        if (moving && home.locked) return refuse(409, 'domain_locked', `要挪去的领域「${home.name}」已锁定，词条不能挪进去`, { field: 'domain_id' });

        const finalTerm = nextTermVal ?? target.term;
        const finalDef = nextDefVal ?? target.definition;
        const finalLinks = {
          superseded_by: links.superseded_by ?? target.superseded_by,
          see_also: links.see_also ?? target.see_also,
          aliases: aliasesBeside(finalTerm, links.aliases ?? target.aliases),
        };
        const changedLinks = linkDiff(target, finalLinks);
        if (finalTerm === target.term && finalDef === target.definition && !moving && !changedLinks) {
          return refuse(400, 'no_changes', '新内容与当前内容完全相同，无需修改');
        }
        const taken = nameTaken(activeKnowledge, home.id, target.id, [finalTerm, ...finalLinks.aliases]);
        if (taken) {
          return refuseTaken(taken, home.name, finalTerm, `领域「${home.name}」下已存在同名名词「${finalTerm}」（编号 #${taken.entry.id}，第 ${taken.entry.version} 版）${moving ? '，挪过去会重名：先改名，或把其中一条标成被另一条取代' : ''}`);
        }
        const badLink = changedLinks && checkPointers(target.id, changedLinks.after, knowledge, activeKnowledge);
        if (badLink) return badLink;

        const nextVersion = target.version + 1;
        const revBody: Omit<KnowledgeRevision, 'id'> = {
          target_kind: 'knowledge',
          target_id: target.id,
          domain_id: home.id,
          from_version: target.version,
          to_version: nextVersion,
          before_term: target.term,
          before_definition: target.definition,
          after_term: finalTerm,
          after_definition: finalDef,
          why: whyCheck.value,
          actor_by: actor.by,
          actor_name: actor.name,
          created_at: now,
          request_id: reqId,
          reverted_from_revision_id: 0,
          before_domain_id: moving ? target.domain_id : 0,
          after_domain_id: moving ? home.id : 0,
          before_links: changedLinks?.before ?? null,
          after_links: changedLinks?.after ?? null,
        };
        const revRes = await s.append('knowledge_revisions', [revisionRow(revBody)], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-rev-entry'),
          note: `词条 #${target.id} 修订 v${target.version}→v${nextVersion}${moving ? `：从领域 #${target.domain_id} 挪到 #${home.id}` : ''}`,
        });
        const revision: KnowledgeRevision = { ...revBody, id: revRes.ids?.[0] ?? 0 };

        const updated: KnowledgeEntry = {
          ...target,
          ...finalLinks,
          domain_id: home.id,
          term: finalTerm,
          definition: finalDef,
          version: nextVersion,
          updated_by: actor.by,
          updated_by_name: actor.name,
          updated_at: now,
        };
        await s.upsert('knowledge_entries', [knowledgeRow(updated)], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-upd-entry'),
          note: `更新词条「${finalTerm}」（v${nextVersion}）`,
        });

        this.told(actor, revised(revision));
        const out = { ok: true as const, entry: updated, revision };
        if (reqId || opts?.enforceRateLimit) {
          await this.recordWriteOp(s, actor.by, reqId || idem('ktree-op'), 'write_update_entry', digest, 'knowledge', updated.id, { revision_id: revision.id }, now);
        }
        return out;
      } catch (e) {
        if (isBenchLimitError(e)) return refuse(507, 'storage_full', '知识树台库已满了，无法继续写入');
        throw e;
      }
    });
  }

  /** 修改已有领域名（乐观锁 version、锁检查、口令拦截、修改留底、幂等与每小时上限） */
  async renameDomain(
    input: { id?: unknown; version?: unknown; name?: unknown; why?: unknown; request_id?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
    opts?: { enforceRateLimit?: boolean; requireRequestId?: boolean },
  ): Promise<{ ok: true; domain: DomainNode; revision: KnowledgeRevision; replayed?: boolean } | KnowledgeTreeRefusal> {
    const domainId = typeof input.id === 'number' && Number.isInteger(input.id) && input.id > 0 ? input.id : 0;
    if (!domainId) return refuse(400, 'domain_id_invalid', '领域编号须为正整数', { field: 'domain_id' });
    const expectedVersion = typeof input.version === 'number' && Number.isInteger(input.version) && input.version >= 1 ? input.version : 0;
    if (!expectedVersion) return refuse(400, 'version_invalid', 'version 须为大于等于 1 的整数（填读到的版本号）', { field: 'version' });
    const nameCheck = checkText(input.name, 'name', '领域名称', TEXT_LIMITS.domain_name, { required: true });
    if (!nameCheck.ok) return nameCheck.refusal;
    const nameSec = checkNoSecret(nameCheck.value, 'name', '领域名称');
    if (nameSec) return nameSec;
    const whyCheck = checkText(input.why, 'why', '修改原因', TEXT_LIMITS.why, { required: true });
    if (!whyCheck.ok) return whyCheck.refusal;
    const whySec = checkNoSecret(whyCheck.value, 'why', '修改原因');
    if (whySec) return whySec;
    const reqCheck = checkText(input.request_id, 'request_id', '请求号', TEXT_LIMITS.request_id, { required: opts?.requireRequestId });
    if (!reqCheck.ok) return reqCheck.refusal;

    const reqId = reqCheck.value;
    const digest = JSON.stringify({ op: 'write_rename_domain', id: domainId, version: expectedVersion, name: nameCheck.value, why: whyCheck.value });

    return this.serial(async () => {
      try {
        const s = await this.store();
        const replay = await this.checkWriteOpIdempotency(s, actor.by, reqId, 'write_rename_domain', digest, now);
        if (replay) return replay as { ok: true; domain: DomainNode; revision: KnowledgeRevision; replayed: true } | KnowledgeTreeRefusal;
        if (opts?.enforceRateLimit) {
          const limited = await this.checkHourlyWriteLimit(s, actor.by, now);
          if (limited) return limited;
        }
        const { activeDomains } = await this.reconcile(s, actor.by, now);
        const target = activeDomains.find((d) => d.id === domainId);
        if (!target) return refuse(404, 'domain_not_found', `领域 #${domainId} 不存在或已撤回`, { field: 'domain_id' });
        if (target.locked) return refuse(409, 'domain_locked', `领域「${target.name}」已锁定，不能修改名称`, { field: 'domain_id' });
        if (target.version !== expectedVersion) {
          return refuse(409, 'version_conflict', `领域「${target.name}」版本已变为第 ${target.version} 版（你传入的是第 ${expectedVersion} 版），请先看当前内容再改`, {
            field: 'version',
            current: {
              domain_id: target.id,
              name: target.name,
              version: target.version,
              locked: target.locked,
              updated_by_name: target.updated_by_name,
              updated_at: target.updated_at,
            },
          });
        }
        if (nameCheck.value === target.name) return refuse(400, 'no_changes', '新领域名与当前名称相同，无需修改');
        const dup = activeDomains.find((d) => d.parent_id === target.parent_id && d.id !== target.id && d.name.toLowerCase() === nameCheck.value.toLowerCase());
        if (dup) return refuse(409, 'domain_duplicate', `同父节点下已存在同名领域「${nameCheck.value}」`, { field: 'name' });

        const nextVersion = target.version + 1;
        const revBody: Omit<KnowledgeRevision, 'id'> = {
          target_kind: 'domain',
          target_id: target.id,
          domain_id: target.id,
          from_version: target.version,
          to_version: nextVersion,
          before_term: target.name,
          before_definition: '',
          after_term: nameCheck.value,
          after_definition: '',
          why: whyCheck.value,
          actor_by: actor.by,
          actor_name: actor.name,
          created_at: now,
          request_id: reqId,
          reverted_from_revision_id: 0,
          ...TEXT_ONLY,
        };
        const revRes = await s.append('knowledge_revisions', [revisionRow(revBody)], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-rev-domain'),
          note: `领域 #${target.id} 改名 v${target.version}→v${nextVersion}`,
        });
        const revision: KnowledgeRevision = { ...revBody, id: revRes.ids?.[0] ?? 0 };

        const updated: DomainNode = {
          ...target,
          name: nameCheck.value,
          version: nextVersion,
          updated_by: actor.by,
          updated_by_name: actor.name,
          updated_at: now,
        };
        await s.upsert('domains', [domainRow(updated)], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-rename-domain'),
          note: `领域改名「${target.name}」→「${nameCheck.value}」（v${nextVersion}）`,
        });

        this.told(actor, revised(revision));
        const out = { ok: true as const, domain: updated, revision };
        if (reqId || opts?.enforceRateLimit) {
          await this.recordWriteOp(s, actor.by, reqId || idem('ktree-op'), 'write_rename_domain', digest, 'domain', updated.id, { revision_id: revision.id }, now);
        }
        return out;
      } catch (e) {
        if (isBenchLimitError(e)) return refuse(507, 'storage_full', '知识树台库已满了，无法继续写入');
        throw e;
      }
    });
  }

  /** 查看某个词条或领域的留底历史（最新在前；过滤中断遗留的 to_version > 当前版本的孤儿留底） */
  async listRevisions(targetKind: 'knowledge' | 'domain', targetId: number): Promise<KnowledgeRevisionView[]> {
    if (!Number.isInteger(targetId) || targetId <= 0) return [];
    const s = await this.store();
    const [all, domains, knowledge] = await Promise.all([
      this.allRevisions(s),
      this.allDomains(s),
      targetKind === 'knowledge' ? this.allKnowledge(s) : [],
    ]);
    const currentVersion = (targetKind === 'knowledge' ? knowledge : domains).find((x) => x.id === targetId)?.version ?? 0;
    if (currentVersion <= 0) return [];
    const nameOf = (id: number): string => domains.find((d) => d.id === id)?.name ?? '';
    return all
      .filter((r) => r.target_kind === targetKind && r.target_id === targetId && r.to_version <= currentVersion)
      .sort((a, b) => b.id - a.id)
      .map((r) => ({ ...r, before_domain_name: nameOf(r.before_domain_id), after_domain_name: nameOf(r.after_domain_id) }));
  }

  /**
   * 管理员退回到某次改动前的那一版：作为一次新的改动写入，不删历史留底。
   * 那次改了什么就退什么：挪过枝的挪回原来那根，动过指向和别名的还原那几项；只改文字的那几次不会连带挪枝。
   */
  async revertRevision(
    revisionId: number,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    rawWhy: unknown,
    now = Date.now(),
  ): Promise<{ ok: true; revision: KnowledgeRevision; entry?: KnowledgeEntry; domain?: DomainNode } | KnowledgeTreeRefusal> {
    if (!isAdmin) return refuse(403, 'revert_admin_only', '只有管理员可以退回历史版本');
    if (!Number.isInteger(revisionId) || revisionId <= 0) return refuse(400, 'revision_id_invalid', '留底编号须为正整数');
    const whyCheck = checkText(rawWhy, 'why', '退回原因', TEXT_LIMITS.why, { fallback: `退回到留底 #${revisionId} 改前版本` });
    if (!whyCheck.ok) return whyCheck.refusal;

    return this.serial(async () => {
      const s = await this.store();
      const revisions = await this.allRevisions(s);
      const rev = revisions.find((r) => r.id === revisionId);
      if (!rev) return refuse(404, 'revision_not_found', `留底记录 #${revisionId} 不存在`);

      const { activeDomains, knowledge, activeKnowledge } = await this.reconcile(s, actor.by, now);
      if (rev.target_kind === 'knowledge') {
        const target = activeKnowledge.find((k) => k.id === rev.target_id);
        if (!target) return refuse(404, 'entry_not_found', `知识词条 #${rev.target_id} 不存在或已撤回`);
        if (rev.to_version > target.version) return refuse(404, 'revision_not_found', `留底记录 #${revisionId} 不存在`);
        const domain = activeDomains.find((d) => d.id === target.domain_id);
        if (!domain) return refuse(404, 'domain_not_found', `所属领域 #${target.domain_id} 不存在或已撤回`);
        if (target.locked) return refuse(409, 'entry_locked', `词条「${target.term}」已锁定，请先解锁再退回`);
        if (domain.locked) return refuse(409, 'domain_locked', `所属领域「${domain.name}」已锁定，请先解锁再退回`);

        const wasMove = movedBy(rev);
        const home = wasMove ? activeDomains.find((d) => d.id === rev.before_domain_id) : domain;
        if (!home) return refuse(409, 'domain_withdrawn', `原来那根枝 #${rev.before_domain_id} 已撤回，挪不回去；先恢复那根枝，或挪到别的枝`);
        if (home.locked) return refuse(409, 'domain_locked', `原来那根枝「${home.name}」已锁定，请先解锁再退回`);
        const moving = home.id !== target.domain_id;
        // 那次只挪了枝或只动了指向的，文字是后来别人改的，不跟着退
        const wroteText = !(wasMove || rev.before_links) || rev.before_term !== rev.after_term || rev.before_definition !== rev.after_definition;
        const backTerm = wroteText ? rev.before_term : target.term;
        const backDef = wroteText ? rev.before_definition : target.definition;
        const backLinks = {
          superseded_by: rev.before_links?.superseded_by ?? target.superseded_by,
          see_also: rev.before_links?.see_also ?? target.see_also,
          aliases: aliasesBeside(backTerm, rev.before_links?.aliases ?? target.aliases),
        };
        const changedLinks = linkDiff(target, backLinks);
        if (!wroteText && !moving && !changedLinks) {
          return refuse(409, 'already_reverted', '这条现在就是那次改动之前的样子，不用退回');
        }
        const taken = nameTaken(activeKnowledge, home.id, target.id, [backTerm, ...backLinks.aliases]);
        if (taken?.as === 'term' && taken.name === backTerm) return refuse(409, 'term_duplicate', `${moving ? `领域「${home.name}」` : '该领域'}下已存在同名名词「${backTerm}」，无法直接退回`);
        if (taken) return refuse(409, 'term_duplicate', `领域「${home.name}」下 #${taken.entry.id}「${taken.entry.term}」已经占用「${taken.name}」这个说法，无法直接退回`);
        const badLink = changedLinks && checkPointers(target.id, changedLinks.after, knowledge, activeKnowledge);
        if (badLink) return badLink;

        const nextVersion = target.version + 1;
        const newRevBody: Omit<KnowledgeRevision, 'id'> = {
          target_kind: 'knowledge',
          target_id: target.id,
          domain_id: home.id,
          from_version: target.version,
          to_version: nextVersion,
          before_term: target.term,
          before_definition: target.definition,
          after_term: backTerm,
          after_definition: backDef,
          why: whyCheck.value,
          actor_by: actor.by,
          actor_name: actor.name,
          created_at: now,
          request_id: '',
          reverted_from_revision_id: rev.id,
          before_domain_id: moving ? target.domain_id : 0,
          after_domain_id: moving ? home.id : 0,
          before_links: changedLinks?.before ?? null,
          after_links: changedLinks?.after ?? null,
        };
        const revRes = await s.append('knowledge_revisions', [revisionRow(newRevBody)], { actor: actor.by, at: now, idemKey: idem('ktree-revert-entry'), note: `退回词条 #${target.id} 至 v${rev.from_version}` });
        const newRev: KnowledgeRevision = { ...newRevBody, id: revRes.ids?.[0] ?? 0 };
        const updated: KnowledgeEntry = {
          ...target,
          ...backLinks,
          domain_id: home.id,
          term: backTerm,
          definition: backDef,
          version: nextVersion,
          updated_by: actor.by,
          updated_by_name: actor.name,
          updated_at: now,
        };
        await s.upsert('knowledge_entries', [knowledgeRow(updated)], { actor: actor.by, at: now, idemKey: idem('ktree-revert-entry-row'), note: `退回词条「${updated.term}」（v${nextVersion}）` });
        this.told(actor, revised(newRev));
        return { ok: true as const, revision: newRev, entry: updated };
      }

      const target = activeDomains.find((d) => d.id === rev.target_id);
      if (!target) return refuse(404, 'domain_not_found', `领域 #${rev.target_id} 不存在或已撤回`);
      if (rev.to_version > target.version) return refuse(404, 'revision_not_found', `留底记录 #${revisionId} 不存在`);
      if (target.locked) return refuse(409, 'domain_locked', `领域「${target.name}」已锁定，请先解锁再退回`);
      const dup = activeDomains.find((d) => d.parent_id === target.parent_id && d.id !== target.id && d.name.toLowerCase() === rev.before_term.toLowerCase());
      if (dup) return refuse(409, 'domain_duplicate', `同父节点下已存在同名领域「${rev.before_term}」，无法直接退回`);

      const nextVersion = target.version + 1;
      const newRevBody: Omit<KnowledgeRevision, 'id'> = {
        target_kind: 'domain',
        target_id: target.id,
        domain_id: target.id,
        from_version: target.version,
        to_version: nextVersion,
        before_term: target.name,
        before_definition: '',
        after_term: rev.before_term,
        after_definition: '',
        why: whyCheck.value,
        actor_by: actor.by,
        actor_name: actor.name,
        created_at: now,
        request_id: '',
        reverted_from_revision_id: rev.id,
        ...TEXT_ONLY,
      };
      const revRes = await s.append('knowledge_revisions', [revisionRow(newRevBody)], { actor: actor.by, at: now, idemKey: idem('ktree-revert-domain'), note: `退回领域 #${target.id} 名称至 v${rev.from_version}` });
      const newRev: KnowledgeRevision = { ...newRevBody, id: revRes.ids?.[0] ?? 0 };
      const updated: DomainNode = {
        ...target,
        name: rev.before_term,
        version: nextVersion,
        updated_by: actor.by,
        updated_by_name: actor.name,
        updated_at: now,
      };
      await s.upsert('domains', [domainRow(updated)], { actor: actor.by, at: now, idemKey: idem('ktree-revert-domain-row'), note: `退回领域名「${updated.name}」（v${nextVersion}）` });
      this.told(actor, revised(newRev));
      return { ok: true as const, revision: newRev, domain: updated };
    });
  }

  /** 提交待审分叉（普通成员网页与 MCP 共用）：只进待审，不长枝、不进年轮、不进搜索 */
  async proposeBranch(
    input: { parent_id?: unknown; name?: unknown; meta_domain_id?: unknown; initial_knowledge?: unknown; why?: unknown; request_id?: unknown },
    actor: KnowledgeTreeActor,
    now = Date.now(),
    opts?: { enforceRateLimit?: boolean; requireRequestId?: boolean },
  ): Promise<{ ok: true; proposal: EnrichedBranchProposal; replayed?: boolean } | KnowledgeTreeRefusal> {
    const validated = this.validateBranchInput(input);
    if (!validated.ok) return validated.refusal;
    const whyCheck = checkText(input.why, 'why', '申请理由', TEXT_LIMITS.why, { required: true });
    if (!whyCheck.ok) return whyCheck.refusal;
    const whySec = checkNoSecret(whyCheck.value, 'why', '申请理由');
    if (whySec) return whySec;
    if (opts?.requireRequestId && !validated.value.requestId) {
      return refuse(400, 'request_id_required', '「请求号」不能为空', { field: 'request_id', max_length: TEXT_LIMITS.request_id });
    }

    const { parentId, name, metaDomainId, requestId, parsedItems } = validated.value;
    const digest = JSON.stringify({ op: 'propose_branch', parent_id: parentId, name, meta_domain_id: metaDomainId, initial_knowledge: parsedItems, why: whyCheck.value });

    return this.serial(async () => {
      try {
        const s = await this.store();
        const replay = await this.checkWriteOpIdempotency(s, actor.by, requestId, 'propose_branch', digest, now);
        if (replay) return replay as { ok: true; proposal: EnrichedBranchProposal; replayed: true } | KnowledgeTreeRefusal;
        if (opts?.enforceRateLimit) {
          const limited = await this.checkHourlyWriteLimit(s, actor.by, now);
          if (limited) return limited;
        }

        const [meta, domains, knowledge, proposals] = await Promise.all([
          this.allMeta(s),
          this.allDomains(s),
          this.allKnowledge(s),
          this.allProposals(s),
        ]);
        const activeDomains = domains.filter((d) => d.status !== 'withdrawn');

        // 每个会话/成员最多 5 个待审
        const myPending = proposals.filter((p) => p.status === 'pending' && p.proposed_by === actor.by).length;
        if (myPending >= MAX_PENDING_PROPOSALS) {
          return refuse(409, 'proposal_limit_reached', `最多只能同时有 ${MAX_PENDING_PROPOSALS} 个待审分叉，请等管理员处理后再提`);
        }

        const boundMeta = meta.find((m) => m.id === metaDomainId && m.status === 'active');
        if (!boundMeta) return refuse(400, 'meta_domain_invalid', `系统元领域「${metaDomainId}」不存在或已归档`, { field: 'meta_domain_id' });

        if (parentId > 0) {
          const parent = activeDomains.find((d) => d.id === parentId);
          if (!parent) return refuse(404, 'parent_not_found', `父领域 #${parentId} 不存在或已撤回`, { field: 'parent_id' });
          if (parent.locked) return refuse(409, 'domain_locked', `父领域「${parent.name}」已锁定，不能在其下申请新分叉`, { field: 'parent_id' });
        }
        const dupActive = activeDomains.find((d) => d.parent_id === parentId && d.name.toLowerCase() === name.toLowerCase());
        if (dupActive) return refuse(409, 'domain_duplicate', `同父节点下已存在同名分叉领域「${name}」`, { field: 'name' });
        const dupPending = proposals.find((p) => p.status === 'pending' && p.parent_id === parentId && p.name.toLowerCase() === name.toLowerCase());
        if (dupPending) return refuse(409, 'proposal_duplicate', `同父节点下已有待审的同名分叉「${name}」（申请 #${dupPending.id}）`, { field: 'name' });

        // 要迁入的：现在就动不了的，提了也长不出来，当场说；动得了的记下名字和版本，长枝那一刻再核一遍
        const { activeKnowledge } = this.computeActiveState(domains, knowledge);
        const arriving = takeIn(parsedItems, activeDomains, activeKnowledge);
        if (!arriving.ok) return arriving.refusal;
        const clashing = refuseClash(parsedItems, activeKnowledge);
        if (clashing) return clashing;
        const coming = new Map(arriving.list.map((k) => [k.id, k]));
        const initial = parsedItems.map((it): InitialEntry => {
          const k = it.knowledge_id ? coming.get(it.knowledge_id) : undefined;
          return k ? { term: k.term, definition: '', knowledge_id: k.id, version: k.version } : it;
        });
        const initialJson = JSON.stringify(initial);
        if (initialJson.length > INITIAL_JSON_LIMIT) {
          return refuse(400, 'initial_too_long', `首批内容一共 ${initialJson.length} 个字，一次最多 ${INITIAL_JSON_LIMIT} 个字：先提最要紧的几条，枝长出来以后再补写`, { field: 'initial_knowledge', max_length: INITIAL_JSON_LIMIT });
        }

        const fresh: BranchProposal = {
          id: 0,
          parent_id: parentId,
          name,
          meta_domain_id: boundMeta.id,
          initial_knowledge: initial,
          why: whyCheck.value,
          request_id: requestId,
          status: 'pending',
          proposed_by: actor.by,
          proposed_by_name: actor.name,
          proposed_at: now,
          decided_by: '',
          decided_by_name: '',
          decided_at: 0,
          reject_reason: '',
          created_domain_id: 0,
        };
        const { id: _none, ...row } = proposalRow(fresh);
        const res = await s.append('branch_proposals', [row], {
          actor: actor.by,
          at: now,
          idemKey: idem('ktree-propose'),
          note: `提交待审分叉「${name}」`,
        });
        const prop: BranchProposal = { ...fresh, id: res.ids?.[0] ?? 0 };
        const metaMap = new Map(meta.map((m) => [m.id, m]));
        const idx = this.buildReachableIndex(meta, domains, knowledge);
        const enriched = this.enrichProposal(prop, metaMap, idx, comparable(idx));
        this.told(actor, proposed(prop));
        const out = { ok: true as const, proposal: enriched };
        if (requestId || opts?.enforceRateLimit) {
          await this.recordWriteOp(s, actor.by, requestId || idem('ktree-op'), 'propose_branch', digest, 'proposal', prop.id, {}, now);
        }
        return out;
      } catch (e) {
        if (isBenchLimitError(e)) return refuse(507, 'storage_full', '知识树台库已满了，无法继续写入');
        throw e;
      }
    });
  }

  async listProposals(status: 'pending' | 'all' = 'pending'): Promise<EnrichedBranchProposal[]> {
    const s = await this.store();
    const [meta, domains, knowledge, proposals] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
      this.allProposals(s),
    ]);
    const metaMap = new Map(meta.map((m) => [m.id, m]));
    const idx = this.buildReachableIndex(meta, domains, knowledge);
    const near = proposals.some((p) => p.status === 'pending') ? comparable(idx) : [];
    return proposals
      .filter((p) => status === 'all' || p.status === 'pending')
      .sort((a, b) => b.id - a.id)
      .map((p) => this.enrichProposal(p, metaMap, idx, near));
  }

  async getProposal(proposalId: number): Promise<{ ok: true; proposal: EnrichedBranchProposal } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(proposalId) || proposalId <= 0) return refuse(400, 'proposal_id_invalid', '分叉申请编号须为正整数', { field: 'proposal_id' });
    const s = await this.store();
    const [meta, domains, knowledge, proposals] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
      this.allProposals(s),
    ]);
    const hit = proposals.find((p) => p.id === proposalId);
    if (!hit) return refuse(404, 'proposal_not_found', `待审分叉 #${proposalId} 不存在`, { field: 'proposal_id' });
    const metaMap = new Map(meta.map((m) => [m.id, m]));
    const idx = this.buildReachableIndex(meta, domains, knowledge);
    return { ok: true as const, proposal: this.enrichProposal(hit, metaMap, idx, comparable(idx)) };
  }

  /** 管理员同意待审分叉：重核父领域存在/没锁/没同名，复用 createBranch 长出来；若中途断开已长出本申请的枝，再点同意自动续完并补标已同意，不长第二根 */
  async approveProposal(
    proposalId: number,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
    opts?: { failAfter?: BranchStep; versions?: unknown },
  ): Promise<{
    ok: true;
    proposal: BranchProposal;
    domain: DomainNode;
    knowledge: KnowledgeEntry[];
    growth_event: GrowthEvent | null;
    state: KnowledgeTreeState;
    real_rings_added: number;
  } | KnowledgeTreeRefusal> {
    if (!isAdmin) return refuse(403, 'approve_admin_only', '只有管理员可以审批分叉申请');
    if (!Number.isInteger(proposalId) || proposalId <= 0) return refuse(400, 'proposal_id_invalid', '分叉申请编号须为正整数', { field: 'proposal_id' });
    const seen = readSeen(opts?.versions);
    if (!seen) return refuse(400, 'versions_invalid', 'versions 填看到的各条版本，如 {"12": 3}（词条编号: 版本号）', { field: 'versions' });

    return this.serial(async () => {
      const s = await this.store();
      const proposals = await this.allProposals(s);
      const prop = proposals.find((p) => p.id === proposalId);
      if (!prop) return refuse(404, 'proposal_not_found', `待审分叉 #${proposalId} 不存在`);
      if (prop.status !== 'pending') {
        return refuse(409, 'proposal_already_decided', prop.status === 'approved' ? `该分叉申请已经同意长出（领域 #${prop.created_domain_id}），不会重复长出` : prop.status === 'withdrawn' ? TAKEN_BACK : '该分叉申请已经处理过了');
      }

      // 重新核一遍：父领域还在、没锁、元领域有效、没同名（若是本申请自己长到一半断开的，允许断点续写并补标已同意）
      const [meta, domains] = await Promise.all([this.allMeta(s), this.allDomains(s)]);
      const activeDomains = domains.filter((d) => d.status !== 'withdrawn');
      if (!meta.some((m) => m.id === prop.meta_domain_id && m.status === 'active')) {
        return refuse(409, 'meta_domain_invalid', `系统元领域「${prop.meta_domain_id}」已不存在或已归档，无法同意`);
      }
      if (prop.parent_id > 0) {
        const parent = activeDomains.find((d) => d.id === prop.parent_id);
        if (!parent) return refuse(409, 'parent_not_found', `父领域 #${prop.parent_id} 已不存在或已撤回，无法同意`);
        if (parent.locked) return refuse(409, 'domain_locked', `父领域「${parent.name}」已锁定，无法在其下长出分叉`);
      }
      const propReqId = proposalRequestId(prop);
      const existingSibling = activeDomains.find((d) => d.parent_id === prop.parent_id && d.name.toLowerCase() === prop.name.toLowerCase());
      if (existingSibling && !grownFrom(prop, existingSibling)) {
        return refuse(409, 'domain_duplicate', `同父节点下已存在同名领域「${prop.name}」，无法重复长出`);
      }

      const proposerActor: KnowledgeTreeActor = { by: prop.proposed_by, name: prop.proposed_by_name };
      const created = await this.createBranchInSerial(
        {
          parentId: prop.parent_id,
          name: prop.name,
          metaDomainId: prop.meta_domain_id,
          requestId: propReqId,
          parsedItems: prop.initial_knowledge,
        },
        proposerActor,
        now,
        { failAfter: opts?.failAfter, approval: { proposedBy: proposerActor, approvedBy: actor, proposalId: prop.id, seen } },
      );
      if (!created.ok) return created;

      const decided: BranchProposal = {
        ...prop,
        status: 'approved',
        decided_by: actor.by,
        decided_by_name: actor.name,
        decided_at: now,
        created_domain_id: created.domain.id,
      };
      await s.upsert('branch_proposals', [proposalRow(decided)], {
        actor: actor.by,
        at: now,
        idemKey: idem('ktree-approve-prop'),
        note: `同意待审分叉 #${prop.id}「${prop.name}」→ 领域 #${created.domain.id}`,
      });
      return { ...created, proposal: decided };
    });
  }

  /** 管理员不同意待审分叉（必须写一句原因） */
  async rejectProposal(
    proposalId: number,
    rawReason: unknown,
    actor: KnowledgeTreeActor,
    isAdmin: boolean,
    now = Date.now(),
  ): Promise<{ ok: true; proposal: BranchProposal } | KnowledgeTreeRefusal> {
    if (!isAdmin) return refuse(403, 'reject_admin_only', '只有管理员可以审批分叉申请');
    if (!Number.isInteger(proposalId) || proposalId <= 0) return refuse(400, 'proposal_id_invalid', '分叉申请编号须为正整数', { field: 'proposal_id' });
    const reasonCheck = checkText(rawReason, 'reason', '不同意的原因', TEXT_LIMITS.reject_reason, { required: true });
    if (!reasonCheck.ok) return reasonCheck.refusal;

    return this.serial(async () => {
      const s = await this.store();
      const proposals = await this.allProposals(s);
      const prop = proposals.find((p) => p.id === proposalId);
      if (!prop) return refuse(404, 'proposal_not_found', `待审分叉 #${proposalId} 不存在`);
      if (prop.status !== 'pending') return refuse(409, 'proposal_already_decided', prop.status === 'withdrawn' ? TAKEN_BACK : '该分叉申请已经处理过了');

      const decided: BranchProposal = {
        ...prop,
        status: 'rejected',
        decided_by: actor.by,
        decided_by_name: actor.name,
        decided_at: now,
        reject_reason: reasonCheck.value,
      };
      await s.upsert('branch_proposals', [proposalRow(decided)], {
        actor: actor.by,
        at: now,
        idemKey: idem('ktree-reject-prop'),
        note: `不同意待审分叉 #${prop.id}「${prop.name}」`,
      });
      this.told(actor, settled(decided));
      return { ok: true as const, proposal: decided };
    });
  }

  /** 提请人撤回自己还没定的那份：不长枝，待审的名额也空出来，不算进每小时的写入次数（提的那一次已经算过）。再来一次照样回「已撤回」 */
  async withdrawProposal(
    proposalId: number,
    actor: KnowledgeTreeActor,
    now = Date.now(),
  ): Promise<{ ok: true; proposal: BranchProposal; replayed?: boolean } | KnowledgeTreeRefusal> {
    if (!Number.isInteger(proposalId) || proposalId <= 0) return refuse(400, 'proposal_id_invalid', '分叉申请编号须为正整数', { field: 'proposal_id' });
    return this.serial(async () => {
      const s = await this.store();
      const prop = (await this.allProposals(s)).find((p) => p.id === proposalId);
      if (!prop) return refuse(404, 'proposal_not_found', `待审分叉 #${proposalId} 不存在`, { field: 'proposal_id' });
      if (prop.proposed_by !== actor.by) return refuse(403, 'proposal_not_yours', '只能撤回自己提的分叉申请；别人提的由管理员处理', { field: 'proposal_id' });
      if (prop.status === 'withdrawn') return { ok: true as const, proposal: prop, replayed: true };
      if (prop.status !== 'pending') {
        return refuse(409, 'proposal_already_decided', prop.status === 'approved' ? `这份申请已经同意长出（领域 #${prop.created_domain_id}），撤不回了` : '这份申请管理员已经没同意，不用再撤', { field: 'proposal_id' });
      }
      // 同意点下去、长到一半断开的，状态还是待审，枝已经在树上了：等管理员再点一次长完
      if ((await this.allDomains(s)).some((d) => d.status !== 'withdrawn' && grownFrom(prop, d))) {
        return refuse(409, 'proposal_half_grown', '管理员已经点了同意，枝长到一半，等再点一次同意长完，撤不回了', { field: 'proposal_id' });
      }
      const gone: BranchProposal = { ...prop, status: 'withdrawn', decided_by: actor.by, decided_by_name: actor.name, decided_at: now, reject_reason: '提请人自己撤回' };
      await s.upsert('branch_proposals', [proposalRow(gone)], { actor: actor.by, at: now, idemKey: idem('ktree-withdraw-prop'), note: `提请人撤回待审分叉 #${prop.id}「${prop.name}」` });
      this.told(actor, settled(gone));
      return { ok: true as const, proposal: gone };
    });
  }

  /** 网页上他点开了哪根枝、哪一片，或者搜到了哪几根枝：照树上有的认，树上没有的编号不算。三样填一样，填错了是 null */
  async opened(ask: Record<string, unknown>): Promise<Omit<Touch, 'at'> | null> {
    const keys = Object.keys(ask), [key] = keys, want = ask[key], id = Number(want);
    if (keys.length !== 1 || !(key === 'found' ? Array.isArray(want) : (key === 'domain_id' || key === 'knowledge_id') && Number.isSafeInteger(want) && id > 0)) return null;
    const s = await this.store();
    const [domains, knowledge] = await Promise.all([this.allDomains(s), this.allKnowledge(s)]);
    const { activeDomains, activeKnowledge } = this.computeActiveState(domains, knowledge);
    if (key === 'found') return { act: 'search', branches: activeDomains.flatMap((d) => (want as unknown[]).includes(d.id) ? d.id : []) };
    if (key === 'knowledge_id') {
      const k = activeKnowledge.find((x) => x.id === id);
      return k ? { act: 'look', leaves: [k.id], branches: [k.domain_id], total: 1 } : { act: 'look' };
    }
    return activeDomains.some((d) => d.id === id) ? { act: 'branch', leaves: activeKnowledge.flatMap((k) => k.domain_id === id ? k.id : []), branches: [id] } : { act: 'branch' };
  }

  /** 每一片是几点写上的。库里只留着最近改动的时刻；写入记录里有每次新添了几片、几点，编号又是一片接一片给的，从最后一片往回数就对得上。
   *  对不上、数不到的，只认没改过的那几片（改动的时刻就是写上的时刻），再核一遍先后；还是不知道的就不在里面，不编 */
  private async writtenAt(s: BenchStore, knowledge: readonly KnowledgeEntry[]): Promise<Map<number, number>> {
    const logged = new Map<number, number>(), last = knowledge.reduce((n, k) => Math.max(n, k.id), 0);
    let id = last;
    for (const w of await s.datasetWrites('knowledge_entries', { actor: '', benchAdmin: false }, 500)) {
      if (w.op === 'append') for (let i = 0; i < w.rows; i++) logged.set(id--, w.at);
    }
    if (knowledge.some((k) => (logged.get(k.id) ?? 0) > k.updated_at)) logged.clear();
    const out = new Map<number, number>();
    let bound = Infinity;
    for (const k of [...knowledge].sort((a, b) => b.id - a.id)) {
      const at = logged.get(k.id) ?? (k.version === 1 ? k.updated_at : 0);
      if (at > 0 && at <= bound) { out.set(k.id, at); bound = at; }
    }
    return out;
  }

  /** 这个时刻以来树上办成的写、改、挪、提请，一件一行，谁和几点都照树上记着的：给流水补以前的用。unknown 是有几片说不出几点写上的 */
  async writtenSince(since: number): Promise<{ rows: [KnowledgeTreeActor, Touch][]; unknown: number }> {
    const s = await this.store();
    const [domains, knowledge, revisions, proposals] = await Promise.all([this.allDomains(s), this.allKnowledge(s), this.allRevisions(s), this.allProposals(s)]);
    const born = await this.writtenAt(s, knowledge);
    const first = new Map<number, number>(); // 后来挪过的那几片，写上的时候在哪根枝
    for (const r of revisions) if (r.target_kind === 'knowledge' && movedBy(r) && !first.has(r.target_id)) first.set(r.target_id, r.before_domain_id);
    const called = new Map<string, string>(); // 撤回那一格只记了是谁、没记名字：照树上别处记着的认
    for (const r of revisions) called.set(r.actor_by, r.actor_name);
    for (const x of [...knowledge, ...domains]) called.set(x.created_by, x.created_by_name).set(x.updated_by, x.updated_by_name);
    const rows: [KnowledgeTreeActor, Touch][] = [];
    const add = (by: string, name: string | undefined, touch: Touch) => { if (touch.at >= since) rows.push([{ by, name: name ?? '', harness: by.startsWith('user:') ? 'person' : '' }, touch]); };
    const along = new Map<string, number[]>(); // 和哪根枝同一刻、同一位写上的
    for (const k of knowledge) {
      const at = born.get(k.id), home = first.get(k.id) ?? k.domain_id, branch = domains.find((d) => d.id === home);
      if (k.status === 'withdrawn') add(k.withdrawn_by, called.get(k.withdrawn_by), turned('withdraw', k.withdrawn_at, k.id, k.domain_id));
      if (at === undefined) continue;
      if (branch?.created_at === at && branch.created_by === k.created_by) along.set(String(home), [...along.get(String(home)) ?? [], k.id]);
      else add(k.created_by, k.created_by_name, wrote({ id: k.id, domain_id: home }, at));
    }
    for (const d of domains) {
      const from = proposals.find((p) => p.created_domain_id === d.id);
      add(d.approved_by || d.created_by, d.approved_by_name || d.created_by_name, grew(d, along.get(String(d.id)) ?? [], from?.id));
      if (d.status === 'withdrawn') add(d.withdrawn_by, called.get(d.withdrawn_by), turned('withdraw', d.withdrawn_at, 0, d.id));
    }
    for (const r of revisions) add(r.actor_by, r.actor_name, revised(r));
    for (const p of proposals) {
      add(p.proposed_by, p.proposed_by_name, proposed(p));
      if (p.status === 'rejected' || p.status === 'withdrawn') add(p.decided_by, p.decided_by_name, settled(p));
    }
    return { rows: rows.sort((a, b) => a[1].at - b[1].at), unknown: knowledge.length - born.size };
  }

  // ── MCP 写入与分叉提议入口（复用上述同一套服务逻辑，不露内部会话编号） ──

  async mcpWrite(
    args: Record<string, unknown>,
    actor: KnowledgeTreeActor,
    now = Date.now(),
  ): Promise<{ ok: true; result: Record<string, unknown> } | KnowledgeTreeRefusal> {
    const hasKnowId = args.knowledge_id !== undefined;
    const hasDomId = args.domain_id !== undefined;
    const hasName = args.name !== undefined;
    const hasTerm = args.term !== undefined;
    const hasDef = args.definition !== undefined;
    const hasVer = args.version !== undefined;
    const hasLinks = args.superseded_by !== undefined || args.see_also !== undefined || args.aliases !== undefined;

    // knowledge_id 和 domain_id 一起传＝把这条挪到那根枝（以前一起传一律拒，没有成功过的老用法会变意思）
    if (hasKnowId) {
      if (hasName) return refuse(400, 'invalid_args', '改词条用 term/definition，不传 name', { field: 'name' });
      const out = await this.updateKnowledge(
        {
          id: args.knowledge_id, version: args.version, term: args.term, definition: args.definition, domain_id: args.domain_id,
          superseded_by: args.superseded_by, see_also: args.see_also, aliases: args.aliases, why: args.why, request_id: args.request_id,
        },
        actor,
        now,
        { enforceRateLimit: true, requireRequestId: true },
      );
      if (!out.ok) return out;
      return {
        ok: true,
        result: {
          action: movedBy(out.revision) ? 'moved_knowledge' : 'updated_knowledge',
          knowledge_id: out.entry.id,
          domain_id: out.entry.domain_id,
          term: out.entry.term,
          definition: out.entry.definition,
          version: out.entry.version,
          locked: out.entry.locked,
          updated_by_name: out.entry.updated_by_name,
          updated_at: out.entry.updated_at,
          revision_id: out.revision.id,
          ...await this.describeWritten(out.entry, out.revision),
          ...(out.replayed ? { replayed: true } : {}),
        },
      };
    }

    if (hasDomId && hasName) {
      if (hasTerm || hasDef || hasLinks) return refuse(400, 'invalid_args', '改领域名只需 domain_id + version + name + why + request_id，不传 term/definition，也不传指向和别名');
      const out = await this.renameDomain(
        { id: args.domain_id, version: args.version, name: args.name, why: args.why, request_id: args.request_id },
        actor,
        now,
        { enforceRateLimit: true, requireRequestId: true },
      );
      if (!out.ok) return out;
      return {
        ok: true,
        result: {
          action: 'renamed_domain',
          domain_id: out.domain.id,
          name: out.domain.name,
          version: out.domain.version,
          locked: out.domain.locked,
          updated_by_name: out.domain.updated_by_name,
          updated_at: out.domain.updated_at,
          revision_id: out.revision.id,
          ...(out.replayed ? { replayed: true } : {}),
        },
      };
    }

    if (hasDomId && (hasTerm || hasDef)) {
      if (hasVer) return refuse(400, 'invalid_args', '新写词条不需要传 version；若要改已有词条请传 knowledge_id + version', { field: 'version' });
      const out = await this.addKnowledge(
        {
          domain_id: args.domain_id, term: args.term, definition: args.definition,
          superseded_by: args.superseded_by, see_also: args.see_also, aliases: args.aliases, why: args.why, request_id: args.request_id,
        },
        actor,
        now,
        { enforceRateLimit: true, requireWhy: true, requireRequestId: true },
      );
      if (!out.ok) return out;
      return {
        ok: true,
        result: {
          action: 'created_knowledge',
          knowledge_id: out.entry.id,
          domain_id: out.entry.domain_id,
          term: out.entry.term,
          definition: out.entry.definition,
          version: out.entry.version,
          locked: out.entry.locked,
          created_by_name: out.entry.created_by_name,
          real_rings: out.real_rings.rings_total,
          real_rings_added: out.real_rings_added,
          ...await this.describeWritten(out.entry),
          ...(out.replayed ? { replayed: true } : {}),
        },
      };
    }

    return refuse(400, 'invalid_args', '请指定一种写操作：新写词条（domain_id+term+definition）、改词条（knowledge_id+version+要改的 term/definition/superseded_by/see_also/aliases）、把词条挪到别的枝（knowledge_id+version+domain_id）或改领域名（domain_id+version+name），均需带 why 与 request_id');
  }

  /** 写完多说的几项：挪了枝写从哪到哪，有指向和别名的写上，改了名又没留旧名的提醒一句。都没有就什么也不加 */
  private async describeWritten(entry: KnowledgeEntry, revision?: KnowledgeRevision): Promise<Record<string, unknown>> {
    const moved = Boolean(revision && movedBy(revision));
    const oldName = revision && ![entry.term, ...entry.aliases].some((n) => n.toLowerCase() === revision.before_term.toLowerCase()) ? revision.before_term : '';
    if (!moved && !oldName && !entry.superseded_by && !entry.see_also.length && !entry.aliases.length) return {};
    const s = await this.store();
    const [domains, knowledge] = await Promise.all([this.allDomains(s), this.allKnowledge(s)]);
    const alive = new Set(this.computeActiveState(domains, knowledge).activeKnowledge.map((k) => k.id));
    const view = linkView(entry, new Map(knowledge.map((k) => [k.id, k])), (id) => alive.has(id));
    const nameOf = (id: number): string => domains.find((d) => d.id === id)?.name ?? '';
    const notes = [view.note, oldName ? `旧名「${oldName}」以后搜不到这条；还想让人搜旧名找到它，就把旧名写进 aliases` : ''].filter(Boolean);
    return {
      ...(moved && revision ? {
        from_domain_id: revision.before_domain_id,
        from_domain_name: nameOf(revision.before_domain_id),
        to_domain_id: revision.after_domain_id,
        to_domain_name: nameOf(revision.after_domain_id),
      } : {}),
      ...view,
      ...(notes.length ? { note: notes.join('；') } : {}),
    };
  }

  async mcpProposeBranch(
    args: Record<string, unknown>,
    actor: KnowledgeTreeActor,
    now = Date.now(),
  ): Promise<{ ok: true; result: Record<string, unknown> } | KnowledgeTreeRefusal> {
    if (args.withdraw !== undefined) {
      const pid = typeof args.proposal_id === 'number' ? args.proposal_id : 0;
      if (args.withdraw !== true || !pid) return refuse(400, 'invalid_args', '撤回自己提的：只填 proposal_id 和 withdraw: true', { field: pid ? 'withdraw' : 'proposal_id' });
      const extra = Object.keys(args).filter((k) => k !== 'proposal_id' && k !== 'withdraw' && args[k] !== undefined);
      if (extra.length) return refuse(400, 'invalid_args', `撤回自己提的：只填 proposal_id 和 withdraw: true，不要带 ${extra.join('、')}；要改内容，撤回以后重新提一份`, { field: extra[0] });
      const out = await this.withdrawProposal(pid, actor, now);
      if (!out.ok) return out;
      return { ok: true, result: { proposal_id: out.proposal.id, status: 'withdrawn', status_text: PROPOSAL_STATUS.withdrawn, name: out.proposal.name, ...(out.replayed ? { replayed: true } : {}) } };
    }
    if (args.proposal_id !== undefined) {
      const pid = typeof args.proposal_id === 'number' && Number.isInteger(args.proposal_id) && args.proposal_id > 0 ? args.proposal_id : 0;
      if (!pid) return refuse(400, 'proposal_id_invalid', 'proposal_id 须为正整数', { field: 'proposal_id' });
      const out = await this.getProposal(pid);
      if (!out.ok) return out;
      const p = out.proposal;
      return {
        ok: true,
        result: {
          proposal_id: p.id,
          status: p.status,
          status_text: PROPOSAL_STATUS[p.status],
          name: p.name,
          parent_id: p.parent_id,
          parent_path: p.parent_path,
          meta_domain_id: p.meta_domain_id,
          meta_domain_name: p.meta_domain_name,
          why: p.why,
          proposed_by_name: p.proposed_by_name,
          proposed_at: p.proposed_at,
          ...(p.created_domain_id ? { domain_id: p.created_domain_id } : {}),
          ...(p.decided_by_name ? { decided_by_name: p.decided_by_name, decided_at: p.decided_at } : {}),
          ...(p.reject_reason && p.status !== 'withdrawn' ? { reject_reason: p.reject_reason } : {}),
          initial_count: p.initial_knowledge.length,
          // 内容只给提的那个会话：一格最多一万字，一次放得下
          ...(p.proposed_by === actor.by ? { initial_knowledge: p.initial_knowledge.map(toldInitial) } : {}),
        },
      };
    }

    const out = await this.proposeBranch(
      {
        parent_id: args.parent_id,
        name: args.name,
        meta_domain_id: args.meta_domain_id,
        initial_knowledge: args.initial_knowledge,
        why: args.why,
        request_id: args.request_id,
      },
      actor,
      now,
      { enforceRateLimit: true, requireRequestId: true },
    );
    if (!out.ok) return out;
    const p = out.proposal;
    return {
      ok: true,
      result: {
        proposal_id: p.id,
        status: p.status,
        status_text: PROPOSAL_STATUS[p.status],
        name: p.name,
        parent_id: p.parent_id,
        parent_path: p.parent_path,
        meta_domain_id: p.meta_domain_id,
        meta_domain_name: p.meta_domain_name,
        proposed_by_name: p.proposed_by_name,
        proposed_at: p.proposed_at,
        ...(out.replayed ? { replayed: true } : {}),
        ...similarNote(p.initial_knowledge),
      },
    };
  }

  // ── 只读 MCP 查询（与网页共用同一台库与同一套数据，不另写取数） ──

  /** 构建安全可达索引（纯迭代，零递归，支持 20,000+ 深层单链不爆栈） */
  private buildReachableIndex(meta: MetaDomain[], domains: DomainNode[], knowledge: KnowledgeEntry[]) {
    return buildReachableKnowledgeTreeIndex(meta, domains, knowledge);
  }

  /**
   * 只读 MCP 搜索：搜领域名、名词、别名、解释；解释超 300 字截断并标明剩余字数；单次应答严控在 64 KB 以内。
   * 已被取代的排在取代它的那条后面，并写明以哪条为准；取代它的那条自己没搜中，也一起带出来。
   */
  async mcpSearch(input: { query?: unknown; limit?: unknown; cursor?: unknown }): Promise<
    | {
        ok: true;
        result: {
          query: string;
          total: number;
          items: KnowledgeTreeSearchItem[];
          next_cursor: string | null;
          note?: string;
        };
      }
    | KnowledgeTreeRefusal
  > {
    const qCheck = checkText(input.query, 'query', '搜索词', 200, { required: true });
    if (!qCheck.ok) return qCheck.refusal;
    const query = qCheck.value;

    let limit = 20;
    if (input.limit !== undefined) {
      if (typeof input.limit !== 'number' || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 50) {
        return refuse(400, 'limit_invalid', 'limit 须为 1 到 50 的整数', { field: 'limit' });
      }
      limit = input.limit;
    }

    let offset = 0;
    if (input.cursor !== undefined && input.cursor !== '') {
      if (typeof input.cursor !== 'string' || !/^(?:0|[1-9]\d{0,8})$/.test(input.cursor)) {
        return refuse(400, 'cursor_invalid', 'cursor 格式不对，请填上次应答里的 next_cursor', { field: 'cursor' });
      }
      offset = Number(input.cursor);
    }

    const s = await this.store();
    const [meta, domains, knowledge] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
    ]);
    const { reachableDomains, reachableById, reachableKnowledge, knowledgeByDomain, pathOf } = this.buildReachableIndex(meta, domains, knowledge);
    const needle = query.toLowerCase();

    const clipDef = (def: string): { text: string; remaining: number } => {
      const chars = [...def];
      if (chars.length <= 300) return { text: def, remaining: 0 };
      const remaining = chars.length - 300;
      return { text: `${chars.slice(0, 300).join('')}…（还有 ${remaining} 字）`, remaining };
    };

    type SearchItem = { rank: number; old: boolean; item: KnowledgeTreeSearchItem };
    const hits: SearchItem[] = [];
    /** 整个就是 0、以它开头 1、里面有 2；没有是 null */
    const closeness = (text: string): number | null => {
      const lower = text.toLowerCase();
      return lower === needle ? 0 : lower.startsWith(needle) ? 1 : lower.includes(needle) ? 2 : null;
    };

    for (const r of reachableDomains) {
      const rank = closeness(r.domain.name);
      if (rank === null) continue;
      hits.push({
        rank,
        old: false,
        item: {
          kind: 'domain',
          id: r.domain.id,
          name: r.domain.name,
          definition: '',
          version: r.domain.version,
          locked: r.domain.locked,
          path: pathOf(r.domain.id, 128),
          meta_domain: r.metaName,
          category: r.category,
          knowledge_count: (knowledgeByDomain.get(r.domain.id) ?? []).length,
          created_by_name: r.domain.created_by_name,
        },
      });
    }

    const byId = new Map(knowledge.map((k) => [k.id, k]));
    const alive = new Set(reachableKnowledge.map((k) => k.id));
    const isAlive = (id: number): boolean => alive.has(id);
    const entryHit = (k: KnowledgeEntry, rank: number, old: boolean, extra: Partial<KnowledgeTreeSearchItem>): SearchItem | null => {
      const r = reachableById.get(k.domain_id);
      if (!r) return null;
      const clipped = clipDef(k.definition);
      return {
        rank,
        old,
        item: {
          kind: 'knowledge',
          id: k.id,
          domain_id: k.domain_id,
          name: k.term,
          definition: clipped.text,
          ...(clipped.remaining > 0 ? { definition_remaining: clipped.remaining } : {}),
          version: k.version,
          locked: k.locked || r.domain.locked,
          path: [...pathOf(r.domain.id, 128), k.term],
          meta_domain: r.metaName,
          category: r.category,
          created_by_name: k.created_by_name,
          ...extra,
          ...linkView(k, byId, isAlive),
        },
      };
    };

    const found = new Map<number, SearchItem>();
    const replaced: { by: KnowledgeEntry; hit: SearchItem }[] = [];
    for (const k of reachableKnowledge) {
      // 名词最准，别名差半档（同样是整个对上，名词在前），只在解释里出现的最后
      const byTerm = closeness(k.term);
      let alias: { text: string; rank: number } | null = null;
      for (const text of k.aliases) {
        const c = closeness(text);
        if (c !== null && (!alias || c + 0.5 < alias.rank)) alias = { text, rank: c + 0.5 };
      }
      const rank = Math.min(byTerm ?? 9, alias?.rank ?? 9, k.definition.toLowerCase().includes(needle) ? 3 : 9);
      if (rank === 9) continue;
      const by = successorOf(k, byId, isAlive);
      const hit = entryHit(k, rank, Boolean(by), alias && alias.rank < (byTerm ?? 9) ? { matched_alias: alias.text } : {});
      if (!hit) continue;
      found.set(k.id, hit);
      if (by) replaced.push({ by, hit });
    }
    // 搜中的已被取代：以它为准的那条至少排到同一档；自己没搜中的带出来，写明是顺着哪条找到的
    for (const { by, hit } of replaced) {
      const top = found.get(by.id);
      const via = { id: hit.item.id, term: hit.item.name };
      if (!top) {
        const added = entryHit(by, hit.rank, false, { matched_via: via });
        if (added) found.set(by.id, added);
      } else if (hit.rank < top.rank) {
        top.rank = hit.rank;
        if (top.item.matched_via) top.item.matched_via = via;
      }
    }
    hits.push(...found.values());

    hits.sort((a, b) => a.rank - b.rank || Number(a.old) - Number(b.old)
      || (a.item.kind === b.item.kind ? a.item.id - b.item.id : a.item.kind === 'knowledge' ? -1 : 1));
    const total = hits.length;
    if (total === 0) {
      return {
        ok: true,
        result: {
          query,
          total: 0,
          items: [],
          next_cursor: null,
          note: '树上还没有，可以用 knowledge_tree_write 写上；没有合适的枝就用 knowledge_tree_propose_branch 提请',
        },
      };
    }

    const MAX_MCP_BYTES = 62 * 1024;
    const page: KnowledgeTreeSearchItem[] = [];
    let idx = offset;
    while (idx < total && page.length < limit) {
      const cand = hits[idx].item;
      page.push(cand);
      const nextCursor = idx + 1 < total ? String(idx + 1) : null;
      const bytes = mcpEnvelopeBytes({ query, total, items: page, next_cursor: nextCursor });
      if (bytes > MAX_MCP_BYTES && page.length > 1) {
        page.pop();
        break;
      }
      idx++;
    }

    return {
      ok: true,
      result: {
        query,
        total,
        items: page,
        next_cursor: idx < total ? String(idx) : null,
      },
    };
  }

  /**
   * 只读 MCP 读取：不带编号回总览；带 domain_id 回该领域路径、归类、下级领域和完整名词解释；带 knowledge_id 只读那一条；
   * 单次应答严控在 64 KB 以内。
   */
  async mcpGet(input: { domain_id?: unknown; knowledge_id?: unknown; cursor?: unknown }): Promise<
    | { ok: true; result: Record<string, unknown> }
    | KnowledgeTreeRefusal
  > {
    const MAX_MCP_BYTES = 62 * 1024;
    const PAGE_CAP = 50;

    let domainId: number | null = null;
    if (input.domain_id !== undefined) {
      if (typeof input.domain_id !== 'number' || !Number.isSafeInteger(input.domain_id) || input.domain_id <= 0) {
        return refuse(400, 'domain_id_invalid', '领域编号须为正整数', { field: 'domain_id' });
      }
      domainId = input.domain_id;
    }
    let entryId: number | null = null;
    if (input.knowledge_id !== undefined) {
      if (typeof input.knowledge_id !== 'number' || !Number.isSafeInteger(input.knowledge_id) || input.knowledge_id <= 0) {
        return refuse(400, 'entry_id_invalid', '词条编号须为正整数', { field: 'knowledge_id' });
      }
      if (domainId !== null) return refuse(400, 'invalid_args', 'domain_id 和 knowledge_id 只填一个：读一根枝填 domain_id，读一条填 knowledge_id', { field: 'knowledge_id' });
      entryId = input.knowledge_id;
    }

    const s = await this.store();
    const [meta, domains, knowledge] = await Promise.all([
      this.allMeta(s),
      this.allDomains(s),
      this.allKnowledge(s),
    ]);
    const { reachableDomains, reachableById, childCount, reachableKnowledge, knowledgeByDomain, maxDepth, pathOf } = this.buildReachableIndex(meta, domains, knowledge);
    const byId = new Map(knowledge.map((k) => [k.id, k]));
    const alive = new Set(reachableKnowledge.map((k) => k.id));
    const isAlive = (id: number): boolean => alive.has(id);

    // 指定词条：已撤回、所在的枝不在树上、不存在，一律回「没有这条词条」
    if (entryId !== null) {
      const k = isAlive(entryId) ? byId.get(entryId) : undefined;
      const at = k && reachableById.get(k.domain_id);
      if (!k || !at) return refuse(404, 'entry_not_found', '没有这条词条', { field: 'knowledge_id' });
      return {
        ok: true,
        result: {
          scope: 'knowledge',
          id: k.id,
          domain_id: k.domain_id,
          term: k.term,
          definition: k.definition,
          version: k.version,
          locked: k.locked || at.domain.locked,
          path: [...pathOf(k.domain_id, 64), k.term],
          meta_domain: at.metaName,
          category: at.category,
          created_by_name: k.created_by_name,
          updated_by_name: k.updated_by_name,
          updated_at: k.updated_at,
          ...linkView(k, byId, isAlive),
        },
      };
    }

    if (domainId === null) {
      let offset = 0;
      if (input.cursor !== undefined && input.cursor !== '') {
        if (typeof input.cursor !== 'string' || !/^(?:0|[1-9]\d{0,8})$/.test(input.cursor)) {
          return refuse(400, 'cursor_invalid', 'cursor 格式不对，请填上次应答里的 next_cursor', { field: 'cursor' });
        }
        offset = Number(input.cursor);
      }

      const formula = depthFormula(maxDepth);
      const realRings = realRingsFormula(reachableDomains.length, reachableKnowledge.length);
      const ringsNote = 'real_rings 为实长年轮（84 + 生效领域数 + 生效词条数以内的质数个数，随写入增、撤回减）；rings_total 为按层数算的圈数（由当前最大深度按公式算得，管架子分叉与拔高）；两者独立，谁大谁小都有可能。';
      const activeMeta = meta
        .filter((m) => m.status === 'active')
        .map((m) => ({
          id: m.id,
          name: m.name,
          category: m.category,
          meta_term: m.meta_term,
          meta_def: m.meta_def,
        }));
      const topAll = reachableDomains
        .filter((r) => r.domain.parent_id === 0)
        .map((r) => ({
          id: r.domain.id,
          name: r.domain.name,
          version: r.domain.version,
          locked: r.domain.locked,
          meta_domain: r.metaName,
          category: r.category,
          child_count: childCount.get(r.domain.id) ?? 0,
          knowledge_count: (knowledgeByDomain.get(r.domain.id) ?? []).length,
          created_by_name: r.domain.created_by_name,
        }));

      const topPage: typeof topAll = [];
      let idx = offset;
      while (idx < topAll.length && topPage.length < PAGE_CAP) {
        topPage.push(topAll[idx]);
        const nextCursor = idx + 1 < topAll.length ? String(idx + 1) : null;
        const payload = {
          scope: 'overview',
          max_depth: maxDepth,
          real_rings: realRings.rings_total,
          rings_total: formula.rings_total,
          rings_note: ringsNote,
          domains_count: reachableDomains.length,
          knowledge_count: reachableKnowledge.length,
          meta_domains: activeMeta,
          top_domains_total: topAll.length,
          top_domains: topPage,
          next_cursor: nextCursor,
        };
        if (mcpEnvelopeBytes(payload) > MAX_MCP_BYTES && topPage.length > 1) {
          topPage.pop();
          break;
        }
        idx++;
      }

      return {
        ok: true,
        result: {
          scope: 'overview',
          max_depth: maxDepth,
          real_rings: realRings.rings_total,
          rings_total: formula.rings_total,
          rings_note: ringsNote,
          domains_count: reachableDomains.length,
          knowledge_count: reachableKnowledge.length,
          meta_domains: activeMeta,
          top_domains_total: topAll.length,
          top_domains: topPage,
          next_cursor: idx < topAll.length ? String(idx) : null,
        },
      };
    }

    // 指定领域详情：已撤回、父链已撤回、成环、不存在一律回「没有这个领域」
    const target = reachableById.get(domainId);
    if (!target) return refuse(404, 'domain_not_found', '没有这个领域', { field: 'domain_id' });

    let phase: 'c' | 'k' = 'c';
    let offset = 0;
    if (input.cursor !== undefined && input.cursor !== '') {
      const m = typeof input.cursor === 'string' ? /^([ck]):(0|[1-9]\d{0,8})$/.exec(input.cursor) : null;
      if (!m) return refuse(400, 'cursor_invalid', 'cursor 格式不对，请填上次应答里的 next_cursor', { field: 'cursor' });
      phase = m[1] as 'c' | 'k';
      offset = Number(m[2]);
    }

    const allChildren = reachableDomains
      .filter((r) => r.domain.parent_id === domainId)
      .map((r) => ({
        id: r.domain.id,
        name: r.domain.name,
        version: r.domain.version,
        locked: r.domain.locked,
        meta_domain: r.metaName,
        category: r.category,
        child_count: childCount.get(r.domain.id) ?? 0,
        knowledge_count: (knowledgeByDomain.get(r.domain.id) ?? []).length,
        created_by_name: r.domain.created_by_name,
      }));
    // 已被取代的排到最后：先读到的是现在算数的
    const here = knowledgeByDomain.get(domainId) ?? [];
    const outdated = new Set(here.filter((k) => successorOf(k, byId, isAlive)).map((k) => k.id));
    const allKnow = [...here.filter((k) => !outdated.has(k.id)), ...here.filter((k) => outdated.has(k.id))].map((k) => ({
      id: k.id,
      term: k.term,
      definition: k.definition,
      version: k.version,
      locked: k.locked || target.domain.locked,
      created_by_name: k.created_by_name,
      updated_by_name: k.updated_by_name,
      updated_at: k.updated_at,
      ...linkView(k, byId, isAlive),
    }));

    const baseEnvelope = {
      scope: 'domain',
      id: target.domain.id,
      name: target.domain.name,
      version: target.domain.version,
      locked: target.domain.locked,
      depth: target.depth,
      path: pathOf(target.domain.id, 256),
      meta_domain: target.metaName,
      category: target.category,
      created_by_name: target.domain.created_by_name,
      children_total: allChildren.length,
      knowledge_total: allKnow.length,
    };

    const childrenPage: typeof allChildren = [];
    const knowPage: typeof allKnow = [];
    let nextCursor: string | null = null;
    let cIdx = phase === 'c' ? offset : allChildren.length;
    let kIdx = phase === 'k' ? offset : 0;

    const fits = (candCursor: string | null) =>
      mcpEnvelopeBytes({ ...baseEnvelope, children: childrenPage, knowledge: knowPage, next_cursor: candCursor }) <= MAX_MCP_BYTES;

    let budgetHit = false;
    while (cIdx < allChildren.length && childrenPage.length < PAGE_CAP) {
      childrenPage.push(allChildren[cIdx]);
      const curNext = cIdx + 1 < allChildren.length ? `c:${cIdx + 1}` : allKnow.length > 0 ? 'k:0' : null;
      if (!fits(curNext) && childrenPage.length > 1) {
        childrenPage.pop();
        nextCursor = `c:${cIdx}`;
        budgetHit = true;
        break;
      }
      cIdx++;
    }
    if (!budgetHit && cIdx < allChildren.length) {
      nextCursor = `c:${cIdx}`;
      budgetHit = true;
    }

    if (!budgetHit) {
      while (kIdx < allKnow.length && knowPage.length < PAGE_CAP) {
        knowPage.push(allKnow[kIdx]);
        const curNext = kIdx + 1 < allKnow.length ? `k:${kIdx + 1}` : null;
        if (!fits(curNext) && (childrenPage.length + knowPage.length) > 1) {
          knowPage.pop();
          nextCursor = `k:${kIdx}`;
          budgetHit = true;
          break;
        }
        kIdx++;
      }
      if (!budgetHit && kIdx < allKnow.length) {
        nextCursor = `k:${kIdx}`;
      }
    }

    return {
      ok: true,
      result: {
        ...baseEnvelope,
        children: childrenPage,
        knowledge: knowPage,
        next_cursor: nextCursor,
      },
    };
  }
}

/** 按 /mcp 的 JSON-RPC text 双重转义外壳计算实际 UTF-8 字节数（含引号与换行转义膨胀） */
function mcpEnvelopeBytes(payload: unknown): number {
  const inner = JSON.stringify(payload);
  return Buffer.byteLength(
    JSON.stringify({ jsonrpc: '2.0', id: 999999, result: { content: [{ type: 'text', text: inner }] } }),
    'utf8',
  );
}

export interface ReachableKnowledgeTreeDomain {
  domain: DomainNode;
  depth: number;
  metaName: string;
  category: string;
}

/**
 * 纯迭代构建知识树可达索引（O(N) 时间与空间，无递归调用栈）：
 *   · 过滤已撤回、父节点缺失/已撤回、以及父链成环的领域，支持 20,000+ 层深单链不爆栈；
 *   · pathOf(id, maxSegments) 按需迭代回溯路径，超深链中间折叠为「…（省略 N 层）」，避免单条路径撑爆内存或 64 KB 响应上限。
 */
export function buildReachableKnowledgeTreeIndex(
  meta: readonly MetaDomain[],
  domains: readonly DomainNode[],
  knowledge: readonly KnowledgeEntry[],
) {
  const metaById = new Map(meta.map((m) => [m.id, m]));
  const byId = new Map(domains.map((d) => [d.id, d]));
  const resolved = new Map<number, ReachableKnowledgeTreeDomain | null>();

  for (const start of domains) {
    if (resolved.has(start.id)) continue;
    const chain: DomainNode[] = [];
    const onStack = new Set<number>();
    let curId = start.id;
    let baseDepth = -1; // -1 表示不可达（缺失、已撤回或成环）

    while (true) {
      if (resolved.has(curId)) {
        const hit = resolved.get(curId);
        baseDepth = hit ? hit.depth : -1;
        break;
      }
      if (onStack.has(curId)) {
        baseDepth = -1;
        break;
      }
      const node = byId.get(curId);
      if (!node || node.status === 'withdrawn') {
        baseDepth = -1;
        break;
      }
      onStack.add(curId);
      chain.push(node);
      if (node.parent_id === 0) {
        baseDepth = 0;
        break;
      }
      curId = node.parent_id;
    }

    if (baseDepth < 0) {
      for (const n of chain) resolved.set(n.id, null);
    } else {
      let depth = baseDepth;
      for (let i = chain.length - 1; i >= 0; i--) {
        const n = chain[i];
        depth += 1;
        const m = metaById.get(n.meta_domain_id);
        resolved.set(n.id, {
          domain: n,
          depth,
          metaName: m?.name ?? n.meta_domain_id,
          category: m?.category ?? '',
        });
      }
    }
  }

  const reachableDomains: ReachableKnowledgeTreeDomain[] = [];
  const reachableById = new Map<number, ReachableKnowledgeTreeDomain>();
  const childCount = new Map<number, number>();
  let maxDepth = 0;

  for (const d of domains) {
    const r = resolved.get(d.id);
    if (!r) continue;
    reachableDomains.push(r);
    reachableById.set(d.id, r);
    if (r.depth > maxDepth) maxDepth = r.depth;
    if (d.parent_id > 0) childCount.set(d.parent_id, (childCount.get(d.parent_id) ?? 0) + 1);
  }
  reachableDomains.sort((a, b) => a.domain.id - b.domain.id);

  const reachableKnowledge: KnowledgeEntry[] = [];
  const knowledgeByDomain = new Map<number, KnowledgeEntry[]>();
  for (const k of knowledge) {
    if (k.status === 'withdrawn' || !reachableById.has(k.domain_id)) continue;
    reachableKnowledge.push(k);
    const list = knowledgeByDomain.get(k.domain_id);
    if (list) list.push(k); else knowledgeByDomain.set(k.domain_id, [k]);
  }
  reachableKnowledge.sort((a, b) => a.id - b.id);
  for (const list of knowledgeByDomain.values()) list.sort((a, b) => a.id - b.id);

  const pathOf = (id: number, maxSegments = 0): string[] => {
    const rev: string[] = [];
    const seen = new Set<number>();
    let curId = id;
    while (curId > 0 && !seen.has(curId)) {
      const r = reachableById.get(curId);
      if (!r) break;
      seen.add(curId);
      rev.push(r.domain.name);
      curId = r.domain.parent_id;
    }
    rev.reverse();
    if (maxSegments > 4 && rev.length > maxSegments) {
      const head = Math.floor((maxSegments - 1) / 2);
      const tail = maxSegments - 1 - head;
      const skipped = rev.length - head - tail;
      return [...rev.slice(0, head), `…（中间省略 ${skipped} 层）`, ...rev.slice(rev.length - tail)];
    }
    return rev;
  };

  return { reachableDomains, reachableById, childCount, reachableKnowledge, knowledgeByDomain, maxDepth, pathOf };
}
