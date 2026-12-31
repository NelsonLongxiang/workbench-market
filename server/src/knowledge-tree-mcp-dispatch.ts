/**
 * 知识树 MCP 工具分发与权限判定（与声明文件 knowledge-tree-mcp-tools.ts 分离，避免只读工具目录时拉起应用）。
 *
 * 规则：
 *   · 复用网页同一套 KnowledgeTreeService 与统一判定：
 *       - 读（knowledge_tree_search / knowledge_tree_get / 查 proposal_id）：knowledge-tree.read
 *       - 写（knowledge_tree_write）：knowledge-tree.knowledge-write
 *       - 提分叉、撤回自己提的（knowledge_tree_propose_branch 提交、带 withdraw）：knowledge-tree.branch-create
 *   · 无会话按 anonymous 走判定（拒）；绑定责任人的会话按该主体走判定（停用/无权拒）；
 *     管理员签发的未绑人有效会话按已登记本机工具身份过判定，且每次调用核对会话未吊销。
 *   · 写的人记会话登记的名字「某某（智能体）」，绝不对外暴露内部会话编号。
 */
import { svc } from './context.ts';
import { HttpError } from './errors.ts';
import { judge, type JudgedActor } from './judgment.ts';
import { migrateOnSight } from './judgment-compare.ts';
import { formatAgentDisplayName } from './knowledge-tree-guard.ts';
import type { KnowledgeTreeActor, KnowledgeTreeService } from './services/knowledge-tree.ts';
import type { McpService } from './services/mcp.ts';
import type { PrincipalService } from './services/principal.ts';

const ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  knowledge_tree_search: new Set(['query', 'limit', 'cursor']),
  knowledge_tree_get: new Set(['domain_id', 'knowledge_id', 'cursor']),
  knowledge_tree_write: new Set(['domain_id', 'knowledge_id', 'version', 'term', 'definition', 'superseded_by', 'see_also', 'aliases', 'name', 'why', 'request_id']),
  knowledge_tree_propose_branch: new Set(['proposal_id', 'withdraw', 'parent_id', 'name', 'meta_domain_id', 'initial_knowledge', 'why', 'request_id']),
};

function resolveKnowledgeTreeMcpActor(sess: { id: number; name: string } | null): { judged: JudgedActor; display: KnowledgeTreeActor | null } {
  if (!sess) return { judged: { type: 'builtin', name: 'anonymous' }, display: null };
  const mcp = svc<McpService>('mcp');
  const row = mcp.sessionFull(sess.id);
  if (!row || row.revoked_at) {
    throw new HttpError(401, '会话令牌已失效', { code: 'knowledge_tree_session_revoked' });
  }
  const display: KnowledgeTreeActor = {
    by: `mcp:session:${sess.id}`,
    name: formatAgentDisplayName(mcp.callerName({ id: sess.id, name: row.name || sess.name })),
  };
  const principalId = mcp.areaAccessPrincipal(sess.id);
  if (principalId) {
    const p = svc<PrincipalService>('principals').get(principalId);
    if (!p) return { judged: { type: 'builtin', name: 'anonymous' }, display: null };
    return { judged: { type: 'principal', id: p.id, kind: p.kind, status: p.status, owner: p.owner }, display };
  }
  return { judged: { type: 'builtin', name: 'local-cli' }, display };
}

function assertKnowledgeTreeAction(
  sess: { id: number; name: string } | null,
  action: 'knowledge-tree.read' | 'knowledge-tree.knowledge-write' | 'knowledge-tree.branch-create',
  kind: 'read' | 'write',
): KnowledgeTreeActor {
  const { judged, display } = resolveKnowledgeTreeMcpActor(sess);
  let allowed = false;
  try {
    migrateOnSight(judged);
    allowed = judge({ actor: judged, action, kind, declared: true }).verdict === 'allow';
  } catch {
    throw new HttpError(503, '暂时判不了谁能访问知识树，稍后再试', { code: 'knowledge_tree_judgment_unavailable' });
  }
  if (!allowed || !display) {
    throw new HttpError(
      403,
      kind === 'write' ? '当前会话没有写入知识树的权限' : '当前会话没有查看知识树的权限',
      { code: 'knowledge_tree_forbidden' },
    );
  }
  return display;
}

export async function callKnowledgeTreeTool(
  toolName: string,
  rawArgs: unknown,
  sess: { id: number; name: string } | null,
): Promise<unknown> {
  const allowedKeys = ALLOWED_KEYS[toolName];
  if (!allowedKeys) throw new HttpError(404, '没有这个知识树工具', { code: 'knowledge_tree_tool_unknown' });
  if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
    throw new HttpError(400, '参数须为 JSON 对象', { code: 'knowledge_tree_args_invalid' });
  }
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  const extra = Object.keys(args).filter((k) => !allowedKeys.has(k));
  if (extra.length) {
    throw new HttpError(400, `${toolName} 不认识这些参数：${extra.map((k) => k.slice(0, 40)).join('、')}`, { code: 'knowledge_tree_args_unknown' });
  }

  const isProposalQuery = toolName === 'knowledge_tree_propose_branch' && args.proposal_id !== undefined && args.name === undefined && args.withdraw === undefined;
  const display = toolName === 'knowledge_tree_write'
    ? assertKnowledgeTreeAction(sess, 'knowledge-tree.knowledge-write', 'write')
    : toolName === 'knowledge_tree_propose_branch' && !isProposalQuery
    ? assertKnowledgeTreeAction(sess, 'knowledge-tree.branch-create', 'write')
    : assertKnowledgeTreeAction(sess, 'knowledge-tree.read', 'read');

  const ktree = svc<KnowledgeTreeService>('knowledgeTree');
  const out = toolName === 'knowledge_tree_search'
    ? await ktree.mcpSearch({ query: args.query, limit: args.limit, cursor: args.cursor })
    : toolName === 'knowledge_tree_get'
    ? await ktree.mcpGet({ domain_id: args.domain_id, knowledge_id: args.knowledge_id, cursor: args.cursor })
    : toolName === 'knowledge_tree_write'
    ? await ktree.mcpWrite(args, display, Date.now())
    : await ktree.mcpProposeBranch(args, display, Date.now());

  if (!out.ok) {
    throw new HttpError(out.http, out.message, {
      code: out.code,
      ...(out.field !== undefined ? { field: out.field } : {}),
      ...(out.max_length !== undefined ? { max_length: out.max_length } : {}),
      ...(out.current !== undefined ? { current: out.current } : {}),
      ...(out.existing !== undefined ? { existing: out.existing } : {}),
    });
  }
  return out.result;
}
