/**
 * 知识树 Cordis 插件路由（/api/knowledge-tree/*）：
 *
 *   GET  /api/knowledge-tree/state            总账、最大深度、合值、年轮、里程碑与操作权限 can
 *   GET  /api/knowledge-tree/tree             知识树全量结构（支持 q / depth / meta_domain_id 检索过滤）
 *   GET  /api/knowledge-tree/rings            破层年轮流水与团队共养贡献榜
 *   GET  /api/knowledge-tree/meta             系统维护的元领域与元领域知识池（全员只读）
 *   GET  /api/knowledge-tree/preview          预览在 parent_id 下分叉是否破层及新增年轮
 *   POST /api/knowledge-tree/branches         全团队共养：新建分叉领域（必绑系统元领域知识 + 初始知识）
 *   POST /api/knowledge-tree/knowledge        全团队共养：向已有领域补充知识名词解释
 *   PUT  /api/knowledge-tree/meta             系统/管理员维护：新增或更新元领域与元领域知识
 *
 * 认人与判权（照 routes/knowledge.ts 口径）：
 *   跨站 403；没登录（anonymous / local-page）401；其余一律走 actorResolver → migrateOnSight → judge()，
 *   判定抛错安全拒 503，页面上的 can 亦由同一次判定给出。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { originIsThisSurface } from '../surfaces.ts';
import { actorResolver, migrateOnSight } from '../judgment-compare.ts';
import { judge, type JudgedActor } from '../judgment.ts';
import type { PrincipalService } from '../services/principal.ts';
import type { KnowledgeTreeActor, KnowledgeTreeRefusal, KnowledgeTreeService } from '../services/knowledge-tree.ts';

export type KnowledgeTreeRouteDeps = {
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => express.RequestHandler;
  adminTokenOk: (req: express.Request) => boolean;
  devOriginOk: (req: express.Request) => boolean;
};

const JUDGMENT_DOWN = { error: 'knowledge_tree_judgment_unavailable', message: '暂时判不了谁能访问知识树，稍后再试' };
const ktree = () => svc<KnowledgeTreeService>('knowledgeTree');
const principals = () => svc<PrincipalService>('principals');

const bodyOf = (req: express.Request): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

const refused = (res: express.Response, r: KnowledgeTreeRefusal) =>
  res.status(r.http).json({ error: r.code, message: r.message });

function displayOf(actor: JudgedActor): KnowledgeTreeActor {
  if (actor.type === 'principal') {
    const p = principals().get(actor.id);
    return { by: actor.id, name: p?.display_name || actor.id };
  }
  if (actor.name === 'local-cli') return { by: 'cli', name: '本机命令行' };
  if (actor.name === 'admin-token') return { by: 'admin-token', name: '管理员' };
  return { by: actor.name, name: actor.name };
}

export function registerKnowledgeTreeRoutes(app: HttpService, deps: KnowledgeTreeRouteDeps): void {
  const { wrap } = deps;
  const actorOf = actorResolver({ adminTokenOk: deps.adminTokenOk });

  function may(actor: JudgedActor, action: string, kind: 'read' | 'write' | 'admin'): boolean {
    try {
      return judge({ actor, action, kind, declared: true }).verdict === 'allow';
    } catch {
      return false;
    }
  }

  /** 同源门 → 认人（没登录 401）→ 统一判定（抛错 503，拒 403） */
  async function decide(
    req: express.Request,
    res: express.Response,
    action: 'knowledge-tree.read' | 'knowledge-tree.branch-create' | 'knowledge-tree.knowledge-write' | 'knowledge-tree.meta-manage',
    kind: 'read' | 'write' | 'admin',
  ): Promise<{ actor: JudgedActor; display: KnowledgeTreeActor } | null> {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    res.vary('X-Admin-Token');
    if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && !originIsThisSurface(req) && !deps.devOriginOk(req))) {
      res.status(403).json({ error: 'knowledge_tree_cross_origin_denied', message: '拒绝跨站请求' });
      return null;
    }
    const { actor } = await actorOf(req);
    if (actor.type === 'builtin' && (actor.name === 'anonymous' || actor.name === 'local-page')) {
      res.status(401).json({ error: 'login_required', message: '请先登录后再访问知识树' });
      return null;
    }
    let allowed: boolean;
    try {
      migrateOnSight(actor);
      allowed = judge({ actor, action, kind, declared: true }).verdict === 'allow';
    } catch {
      res.status(503).json(JUDGMENT_DOWN);
      return null;
    }
    if (!allowed) {
      if (kind === 'admin') {
        res.status(403).json({ error: 'knowledge_tree_meta_admin_only', message: '元领域由系统/管理员维护，普通成员只读' });
      } else {
        res.status(403).json({ error: 'knowledge_tree_forbidden', message: '当前账号没有执行该操作的权限' });
      }
      return null;
    }
    return { actor, display: displayOf(actor) };
  }

  app.get('/api/knowledge-tree/state', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const state = await ktree().getState();
    const canBranch = may(c.actor, 'knowledge-tree.branch-create', 'write');
    const canKnow = may(c.actor, 'knowledge-tree.knowledge-write', 'write');
    const canManageMeta = may(c.actor, 'knowledge-tree.meta-manage', 'admin');
    res.json({
      ...state,
      can: {
        contribute: canBranch && canKnow,
        branch_create: canBranch,
        knowledge_write: canKnow,
        manage_meta: canManageMeta,
      },
    });
  }));

  app.get('/api/knowledge-tree/tree', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const metaId = typeof req.query.meta_domain_id === 'string' && req.query.meta_domain_id ? req.query.meta_domain_id : undefined;
    let depth: number | undefined;
    if (typeof req.query.depth === 'string' && req.query.depth !== '') {
      const parsed = Number(req.query.depth);
      if (!Number.isInteger(parsed) || parsed < 0) return void res.status(400).json({ error: 'depth_invalid', message: 'depth 须为非负整数' });
      depth = parsed;
    }
    res.json(await ktree().getTree({ q, depth, meta_domain_id: metaId }));
  }));

  app.get('/api/knowledge-tree/rings', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    res.json(await ktree().getRings());
  }));

  app.get('/api/knowledge-tree/meta', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    res.json({ meta_domains: await ktree().listMeta(), can_manage: may(c.actor, 'knowledge-tree.meta-manage', 'admin') });
  }));

  app.get('/api/knowledge-tree/preview', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const parentId = Number(req.query.parent_id ?? 0);
    const out = await ktree().previewBranch(parentId);
    if (!out.ok) return void refused(res, out);
    res.json(out.preview);
  }));

  app.post('/api/knowledge-tree/branches', { action: 'knowledge-tree.branch-create', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.branch-create', 'write');
    if (!c) return;
    const b = bodyOf(req);
    const out = await ktree().createBranch(b, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.status(201).json(out);
  }));

  app.post('/api/knowledge-tree/knowledge', { action: 'knowledge-tree.knowledge-write', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.knowledge-write', 'write');
    if (!c) return;
    const b = bodyOf(req);
    const out = await ktree().addKnowledge(b, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.status(201).json(out);
  }));

  app.put('/api/knowledge-tree/meta', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const b = bodyOf(req);
    const out = await ktree().upsertMeta(b, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));
}
