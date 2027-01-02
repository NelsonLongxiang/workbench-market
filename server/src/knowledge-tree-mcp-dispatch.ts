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
 *   · 每读一次，流水（services/knowledge-trail.ts）里记一行碰到了哪几条；i_am 是它自己报的名字，只进流水，不参与判定。
 *   · 看流水（knowledge_tree_get 带 trail）：登记绑定的那个人要管得了元领域；没绑人的登记不给。
 */
import { svc } from './context.ts';
import { HttpError } from './errors.ts';
import { judge, type JudgedActor } from './judgment.ts';
import { migrateOnSight } from './judgment-compare.ts';
import { formatAgentDisplayName } from './knowledge-tree-guard.ts';
import { agentOf, currentRequest } from './mcp-transport-registry.ts';
import { houseOf, saidName, trailAsk, type KnowledgeTrailService, type Touch } from './services/knowledge-trail.ts';
import type { KnowledgeTreeActor, KnowledgeTreeSearchItem, KnowledgeTreeService } from './services/knowledge-tree.ts';
import type { McpService } from './services/mcp.ts';
import type { PrincipalService } from './services/principal.ts';

const ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  knowledge_tree_search: new Set(['i_am', 'query', 'limit', 'cursor']),
  knowledge_tree_get: new Set(['i_am', 'domain_id', 'knowledge_id', 'cursor', 'trail']),
  knowledge_tree_write: new Set(['i_am', 'domain_id', 'knowledge_id', 'version', 'term', 'definition', 'superseded_by', 'see_also', 'aliases', 'name', 'why', 'request_id']),
  knowledge_tree_propose_branch: new Set(['i_am', 'proposal_id', 'withdraw', 'parent_id', 'name', 'meta_domain_id', 'initial_knowledge', 'why', 'request_id']),
};

const NO_TRAIL = '流水只给绑定了责任人的登记看，那个人还要管得了元领域';
const WHO_ARE_YOU = '这个登记可能有几个会话合用，流水里认不出是哪一个。下次带上 i_am，填你自己的名字';

/** 是哪一家在调：先看请求头；看不出来（好几家都只写 node），从 /mcp 接进来的再看同一个登记、同一种头的客户端自报过什么名字。说法不止一家、认不出，就空着 */
function houseOfCall(sessionId: number, channel: string): string {
  const req = currentRequest();
  if (!req) return '';
  const agent = agentOf(req), own = houseOf(agent);
  if (own || channel !== 'mcp') return own;
  const said = new Set(svc<McpService>('mcp').clientsOf(sessionId, agent).map(houseOf));
  return said.size === 1 ? [...said][0] : '';
}

/** 这一次读碰到了哪几处。参数写错的、没让读的，不算读 */
function readOf(toolName: string, out: { ok: true; result: Record<string, unknown> } | { ok: false; code: string }): Omit<Touch, 'at'> | undefined {
  if (!out.ok) return out.code === 'entry_not_found' ? { act: 'look' } : out.code === 'domain_not_found' ? { act: 'branch' } : undefined;
  const r = out.result;
  if (toolName === 'knowledge_tree_search') {
    const hits = (kind: string) => (r.items as KnowledgeTreeSearchItem[]).flatMap((i) => i.kind === kind ? i.id : []);
    return { act: 'search', leaves: hits('knowledge'), branches: hits('domain'), total: Number(r.total) };
  }
  if (r.scope === 'knowledge') return { act: 'look', leaves: [Number(r.id)], branches: [Number(r.domain_id)], total: 1 };
  if (r.scope === 'domain') return { act: 'branch', leaves: (r.knowledge as { id: number }[]).map((k) => k.id), branches: [Number(r.id)] };
  return { act: 'overview' };
}

/** 流水里的一段。没绑人的登记在判定里按本机工具放行，这里不认 */
async function trailOf(sess: { id: number; name: string } | null, args: Record<string, unknown>): Promise<unknown> {
  if (!sess || !svc<McpService>('mcp').areaAccessPrincipal(sess.id)) throw new HttpError(403, NO_TRAIL, { code: 'knowledge_tree_forbidden' });
  assertKnowledgeTreeAction(sess, 'knowledge-tree.meta-manage', 'admin');
  const { trail, ...others } = args;
  const ask = Object.keys(others).length || !trail || typeof trail !== 'object' || Array.isArray(trail)
    ? 'trail 要单独填，是一个对象；填 {} 看最近一天' : trailAsk(trail as Record<string, unknown>, 200);
  if (typeof ask === 'string') throw new HttpError(400, ask, { code: 'knowledge_tree_trail_invalid', field: 'trail' });
  return { scope: 'trail', ...await svc<KnowledgeTrailService>('knowledgeTrail').lines(ask) };
}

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
  action: 'knowledge-tree.read' | 'knowledge-tree.knowledge-write' | 'knowledge-tree.branch-create' | 'knowledge-tree.meta-manage',
  kind: 'read' | 'write' | 'admin',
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
      kind === 'write' ? '当前会话没有写入知识树的权限' : kind === 'admin' ? NO_TRAIL : '当前会话没有查看知识树的权限',
      { code: 'knowledge_tree_forbidden' },
    );
  }
  return display;
}

export async function callKnowledgeTreeTool(
  toolName: string,
  rawArgs: unknown,
  sess: { id: number; name: string } | null,
  channel: string,
): Promise<unknown> {
  const allowedKeys = ALLOWED_KEYS[toolName];
  if (!allowedKeys) throw new HttpError(404, '没有这个知识树工具', { code: 'knowledge_tree_tool_unknown' });
  if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
    throw new HttpError(400, '参数须为 JSON 对象', { code: 'knowledge_tree_args_invalid' });
  }
  const { i_am: iAm, ...args } = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  const extra = Object.keys(args).filter((k) => !allowedKeys.has(k));
  if (extra.length) {
    throw new HttpError(400, `${toolName} 不认识这些参数：${extra.map((k) => k.slice(0, 40)).join('、')}`, { code: 'knowledge_tree_args_unknown' });
  }

  if (args.trail !== undefined) return trailOf(sess, args);

  const isProposalQuery = toolName === 'knowledge_tree_propose_branch' && args.proposal_id !== undefined && args.name === undefined && args.withdraw === undefined;
  const actor = toolName === 'knowledge_tree_write'
    ? assertKnowledgeTreeAction(sess, 'knowledge-tree.knowledge-write', 'write')
    : toolName === 'knowledge_tree_propose_branch' && !isProposalQuery
    ? assertKnowledgeTreeAction(sess, 'knowledge-tree.branch-create', 'write')
    : assertKnowledgeTreeAction(sess, 'knowledge-tree.read', 'read');
  const display: KnowledgeTreeActor = { ...actor, harness: houseOfCall(sess!.id, channel), said: saidName(iAm) };

  const ktree = svc<KnowledgeTreeService>('knowledgeTree');
  const out = toolName === 'knowledge_tree_search'
    ? await ktree.mcpSearch({ query: args.query, limit: args.limit, cursor: args.cursor })
    : toolName === 'knowledge_tree_get'
    ? await ktree.mcpGet({ domain_id: args.domain_id, knowledge_id: args.knowledge_id, cursor: args.cursor })
    : toolName === 'knowledge_tree_write'
    ? await ktree.mcpWrite(args, display, Date.now())
    : await ktree.mcpProposeBranch(args, display, Date.now());

  const read = toolName === 'knowledge_tree_search' || toolName === 'knowledge_tree_get' ? readOf(toolName, out) : undefined;
  if (read) svc<KnowledgeTrailService>('knowledgeTrail').note(display, { ...read, at: Date.now() });
  if (!out.ok) {
    throw new HttpError(out.http, out.message, {
      code: out.code,
      ...(out.field !== undefined ? { field: out.field } : {}),
      ...(out.max_length !== undefined ? { max_length: out.max_length } : {}),
      ...(out.current !== undefined ? { current: out.current } : {}),
      ...(out.existing !== undefined ? { existing: out.existing } : {}),
    });
  }
  return !display.said && svc<McpService>('mcp').callerIs(sess!.id)?.shared ? { ...out.result, i_am_hint: WHO_ARE_YOU } : out.result;
}
