/**
 * 知识树只读 MCP 工具分发与权限判定（与声明文件 knowledge-tree-mcp-tools.ts 分离，避免只读工具目录时拉起应用）。
 *
 * 规则：
 *   · 复用网页同一套 KnowledgeTreeService 与统一判定 knowledge-tree.read：
 *     无会话按 anonymous 走判定（拒）；绑定责任人的会话按该主体走判定（停用/无权拒）；
 *     管理员签发的未绑人有效会话按已登记本机工具身份过判定，且每次调用核对会话未吊销。
 */
import { svc } from './context.ts';
import { HttpError } from './errors.ts';
import { judge, type JudgedActor } from './judgment.ts';
import { migrateOnSight } from './judgment-compare.ts';
import type { KnowledgeTreeService } from './services/knowledge-tree.ts';
import type { McpService } from './services/mcp.ts';
import type { PrincipalService } from './services/principal.ts';

const ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  knowledge_tree_search: new Set(['query', 'limit', 'cursor']),
  knowledge_tree_get: new Set(['domain_id', 'cursor']),
};

function resolveKnowledgeTreeMcpActor(sess: { id: number; name: string } | null): JudgedActor {
  if (!sess) return { type: 'builtin', name: 'anonymous' };
  const mcp = svc<McpService>('mcp');
  const row = mcp.sessionFull(sess.id);
  if (!row || row.revoked_at) {
    throw new HttpError(401, '会话令牌已失效', { code: 'knowledge_tree_session_revoked' });
  }
  const principalId = mcp.areaAccessPrincipal(sess.id);
  if (principalId) {
    const p = svc<PrincipalService>('principals').get(principalId);
    if (!p) return { type: 'builtin', name: 'anonymous' };
    return { type: 'principal', id: p.id, kind: p.kind, status: p.status, owner: p.owner };
  }
  return { type: 'builtin', name: 'local-cli' };
}

function assertKnowledgeTreeReadable(sess: { id: number; name: string } | null): void {
  const actor = resolveKnowledgeTreeMcpActor(sess);
  let allowed = false;
  try {
    migrateOnSight(actor);
    allowed = judge({ actor, action: 'knowledge-tree.read', kind: 'read', declared: true }).verdict === 'allow';
  } catch {
    throw new HttpError(503, '暂时判不了谁能访问知识树，稍后再试', { code: 'knowledge_tree_judgment_unavailable' });
  }
  if (!allowed) {
    throw new HttpError(403, '当前会话没有查看知识树的权限', { code: 'knowledge_tree_forbidden' });
  }
}

export async function callKnowledgeTreeTool(
  toolName: string,
  rawArgs: unknown,
  sess: { id: number; name: string } | null,
): Promise<unknown> {
  assertKnowledgeTreeReadable(sess);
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

  const ktree = svc<KnowledgeTreeService>('knowledgeTree');
  const out = toolName === 'knowledge_tree_search'
    ? await ktree.mcpSearch({ query: args.query, limit: args.limit, cursor: args.cursor })
    : await ktree.mcpGet({ domain_id: args.domain_id, cursor: args.cursor });

  if (!out.ok) {
    throw new HttpError(out.http, out.message, {
      code: out.code,
      ...(out.field !== undefined ? { field: out.field } : {}),
      ...(out.max_length !== undefined ? { max_length: out.max_length } : {}),
    });
  }
  return out.result;
}
