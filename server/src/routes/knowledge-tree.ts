/**
 * 知识树 Cordis 插件路由（/api/knowledge-tree/*）：
 *
 *   GET   /api/knowledge-tree/state                    总账、最大深度、合值、年轮、里程碑、待审数、当前操作者标识与权限 can
 *   GET   /api/knowledge-tree/tree                     知识树全量结构（含 version/locked/revision_count 与待审分叉列表）
 *   GET   /api/knowledge-tree/rings                    破层/撤回年轮流水、当前生效年代带与团队共养贡献榜
 *   GET   /api/knowledge-tree/meta                     系统维护的元领域与元领域知识池（全员只读）
 *   GET   /api/knowledge-tree/preview                  预览在 parent_id 下分叉是否破层及新增年轮
 *   POST  /api/knowledge-tree/branches                 管理员直接新建分叉（非管理员 403，须走提交待审分叉）
 *   POST  /api/knowledge-tree/proposals                成员/管理员提交待审分叉申请；首批里写 knowledge_id 的是把已有的迁过来
 *   GET   /api/knowledge-tree/proposals                查看待审（或全部）分叉申请
 *   GET   /api/knowledge-tree/proposals/:id            查看单条分叉申请：首批里新写的带上树上相近的那条和逐字对的结果，要迁入的带现在的样子
 *   POST  /api/knowledge-tree/proposals/:id/approve    管理员同意待审分叉（重核父领域、重名和要迁入的几条后再长出；versions 是看到的各条版本）
 *   POST  /api/knowledge-tree/proposals/:id/reject     管理员不同意待审分叉（必填理由）
 *   POST  /api/knowledge-tree/proposals/:id/withdraw   提请人撤回自己提的、还没定的那份
 *   POST  /api/knowledge-tree/knowledge                向已有未锁领域补充知识名词解释
 *   PATCH /api/knowledge-tree/knowledge/:id            修改已有未锁词条（乐观锁 version + 留底）；填 domain_id 是挪到那根枝，superseded_by/see_also/aliases 是被取代、另见和别名
 *   PATCH /api/knowledge-tree/domains/:id              修改已有未锁领域名（乐观锁 version + 留底）
 *   POST  /api/knowledge-tree/domains/:id/lock         管理员锁定/解锁领域
 *   POST  /api/knowledge-tree/knowledge/:id/lock       管理员锁定/解锁词条
 *   GET   /api/knowledge-tree/revisions                查看词条或领域的修改留底记录
 *   POST  /api/knowledge-tree/revisions/:id/revert     管理员退回到某次改动前版本（记为新改动，不删留底）
 *   POST  /api/knowledge-tree/domains/:id/withdraw     撤回自己建且无子分叉且未锁的领域（管理员可撤任意未锁无子领域）
 *   POST  /api/knowledge-tree/knowledge/:id/withdraw   撤回自己写且未锁的词条（管理员可撤任意未锁词条）
 *   POST  /api/knowledge-tree/domains/:id/restore      恢复已撤回领域（本人 5 分钟内可撤销，管理员随时）
 *   POST  /api/knowledge-tree/knowledge/:id/restore    恢复已撤回词条（本人 5 分钟内可撤销，管理员随时；父领域锁定拒）
 *   PUT   /api/knowledge-tree/meta                     系统/管理员维护元领域与元领域知识
 *   GET   /api/knowledge-tree/trail                    流水：读和写在同一条线上，一行一个动作（管得了元领域的人看）；填 since/until 取一段，填 after 只要新的
 *   POST  /api/knowledge-tree/trail                    记一行：他在网页上点开了哪根枝、哪一片，或者搜到了哪几根（搜的字不收）
 *
 * 认人与判权（照 routes/knowledge.ts 口径）：
 *   跨站 403；没登录（anonymous / local-page）401；其余一律走 actorResolver → migrateOnSight → judge()，
 *   判定抛错安全拒 503，页面上的 can 与「关注」提供方可见性亦由同一处判定给出。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { originIsThisSurface } from '../surfaces.ts';
import { actorResolver, migrateOnSight } from '../judgment-compare.ts';
import { judge, type JudgedActor } from '../judgment.ts';
import type { PrincipalService } from '../services/principal.ts';
import { trailAsk, type KnowledgeTrailService } from '../services/knowledge-trail.ts';
import type { KnowledgeTreeActor, KnowledgeTreeRefusal, KnowledgeTreeService } from '../services/knowledge-tree.ts';

export type KnowledgeTreeRouteDeps = {
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => express.RequestHandler;
  adminTokenOk: (req: express.Request) => boolean;
  devOriginOk: (req: express.Request) => boolean;
};

const JUDGMENT_DOWN = { error: 'knowledge_tree_judgment_unavailable', message: '暂时判不了谁能访问知识树，稍后再试' };
const ktree = () => svc<KnowledgeTreeService>('knowledgeTree');
const trail = () => svc<KnowledgeTrailService>('knowledgeTrail');
const principals = () => svc<PrincipalService>('principals');

/** 供「关注」提供方复用的同一处审批可见性判断（与 /proposals/:id/approve 走同一个 knowledge-tree.meta-manage 判定） */
export let knowledgeTreeProposalApprover: ((req: express.Request) => Promise<boolean>) | null = null;

const bodyOf = (req: express.Request): Record<string, unknown> =>
  req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

const refused = (res: express.Response, r: KnowledgeTreeRefusal) =>
  res.status(r.http).json({
    error: r.code,
    message: r.message,
    ...(r.field !== undefined ? { field: r.field } : {}),
    ...(r.max_length !== undefined ? { max_length: r.max_length } : {}),
    ...(r.current !== undefined ? { current: r.current } : {}),
    ...(r.existing !== undefined ? { existing: r.existing } : {}),
  });

function parsePosInt(raw: string | undefined): number {
  if (!raw || !/^[1-9]\d{0,15}$/.test(raw)) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function displayOf(actor: JudgedActor): KnowledgeTreeActor {
  if (actor.type === 'principal') {
    const p = principals().get(actor.id);
    return { by: actor.id, name: p?.display_name || actor.id, harness: actor.kind === 'person' ? 'person' : '' };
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

  knowledgeTreeProposalApprover = async (req: express.Request): Promise<boolean> => {
    try {
      const { actor } = await actorOf(req);
      if (actor.type === 'builtin' && (actor.name === 'anonymous' || actor.name === 'local-page')) return false;
      migrateOnSight(actor);
      return judge({ actor, action: 'knowledge-tree.meta-manage', kind: 'admin', declared: true }).verdict === 'allow';
    } catch {
      return false;
    }
  };

  /** 同源门 → 认人（没登录 401）→ 统一判定（抛错 503，拒 403） */
  async function decide(
    req: express.Request,
    res: express.Response,
    action: 'knowledge-tree.read' | 'knowledge-tree.branch-create' | 'knowledge-tree.knowledge-write' | 'knowledge-tree.meta-manage',
    kind: 'read' | 'write' | 'admin',
    denied?: { error: string; message: string } | ((actor: JudgedActor) => { error: string; message: string }),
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
      if (denied) {
        res.status(403).json(typeof denied === 'function' ? denied(actor) : denied);
      } else if (kind === 'admin') {
        res.status(403).json({ error: 'knowledge_tree_meta_admin_only', message: '该操作仅限管理员执行' });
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
      actor_by: c.display.by,
      can: {
        contribute: canBranch && canKnow,
        branch_create: canBranch,
        knowledge_write: canKnow,
        manage_meta: canManageMeta,
        direct_branch: canManageMeta,
        lock: canManageMeta,
        approve_proposals: canManageMeta,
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
      if (!Number.isInteger(parsed) || parsed < 0) return void res.status(400).json({ error: 'depth_invalid', message: '层级须为非负整数' });
      depth = parsed;
    }
    const wantWithdrawn = req.query.include_withdrawn === '1' && may(c.actor, 'knowledge-tree.meta-manage', 'admin');
    res.json(await ktree().getTree({ q, depth, meta_domain_id: metaId, include_withdrawn: wantWithdrawn }));
  }));

  app.get('/api/knowledge-tree/rings', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    res.json(await ktree().getRings());
  }));

  app.get('/api/knowledge-tree/trail', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const ask = trailAsk(req.query, 1000);
    if (typeof ask === 'string') return void res.status(400).json({ error: 'knowledge_tree_trail_invalid', message: ask });
    res.json(await trail().lines(ask));
  }));

  app.post('/api/knowledge-tree/trail', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const touch = await ktree().opened(bodyOf(req));
    if (!touch) return void res.status(400).json({ error: 'knowledge_tree_trail_invalid', message: 'domain_id、knowledge_id、found 填一样' });
    trail().note(c.display, { ...touch, at: Date.now() });
    res.json({ ok: true });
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

  // 规则：新增分叉除管理员外都要审批；连「提分叉」都没有的人回 knowledge_tree_forbidden，能提但不能直接长的人回 branch_approval_required
  app.post('/api/knowledge-tree/branches', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin', (actor) =>
      may(actor, 'knowledge-tree.branch-create', 'write')
        ? { error: 'branch_approval_required', message: '新增分叉需要管理员审批确认，请使用「提交分叉」提交待审' }
        : { error: 'knowledge_tree_forbidden', message: '当前账号没有执行该操作的权限' },
    );
    if (!c) return;
    const b = bodyOf(req);
    const out = await ktree().createBranch(b, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.status(201).json(out);
  }));

  app.post('/api/knowledge-tree/proposals', { action: 'knowledge-tree.branch-create', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.branch-create', 'write');
    if (!c) return;
    const b = bodyOf(req);
    const out = await ktree().proposeBranch(b, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.status(201).json(out);
  }));

  app.get('/api/knowledge-tree/proposals', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const status = req.query.status === 'all' ? 'all' : 'pending';
    res.json({ proposals: await ktree().listProposals(status) });
  }));

  app.get('/api/knowledge-tree/proposals/:id', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const id = parsePosInt(req.params.id);
    if (!id) return void res.status(400).json({ error: 'proposal_id_invalid', message: '分叉申请编号须为正整数' });
    const out = await ktree().getProposal(id);
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/proposals/:id/approve', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const id = parsePosInt(req.params.id);
    if (!id) return void res.status(400).json({ error: 'proposal_id_invalid', message: '分叉申请编号须为正整数' });
    const out = await ktree().approveProposal(id, c.display, true, Date.now(), { versions: bodyOf(req).versions });
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/proposals/:id/reject', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const id = parsePosInt(req.params.id);
    if (!id) return void res.status(400).json({ error: 'proposal_id_invalid', message: '分叉申请编号须为正整数' });
    const b = bodyOf(req);
    const out = await ktree().rejectProposal(id, b.reason, c.display, true, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/proposals/:id/withdraw', { action: 'knowledge-tree.branch-create', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.branch-create', 'write');
    if (!c) return;
    const id = parsePosInt(req.params.id);
    if (!id) return void res.status(400).json({ error: 'proposal_id_invalid', message: '分叉申请编号须为正整数' });
    const out = await ktree().withdrawProposal(id, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/knowledge', { action: 'knowledge-tree.knowledge-write', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.knowledge-write', 'write');
    if (!c) return;
    const b = bodyOf(req);
    const out = await ktree().addKnowledge(b, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.status(201).json(out);
  }));

  app.patch('/api/knowledge-tree/knowledge/:id', { action: 'knowledge-tree.knowledge-write', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.knowledge-write', 'write');
    if (!c) return;
    const entryId = parsePosInt(req.params.id);
    if (!entryId) return void res.status(400).json({ error: 'entry_id_invalid', message: '词条编号须为正整数' });
    const b = bodyOf(req);
    const out = await ktree().updateKnowledge({ ...b, id: entryId }, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.patch('/api/knowledge-tree/domains/:id', { action: 'knowledge-tree.knowledge-write', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.knowledge-write', 'write');
    if (!c) return;
    const domainId = parsePosInt(req.params.id);
    if (!domainId) return void res.status(400).json({ error: 'domain_id_invalid', message: '领域编号须为正整数' });
    const b = bodyOf(req);
    const out = await ktree().renameDomain({ ...b, id: domainId }, c.display, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/domains/:id/lock', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const domainId = parsePosInt(req.params.id);
    if (!domainId) return void res.status(400).json({ error: 'domain_id_invalid', message: '领域编号须为正整数' });
    const b = bodyOf(req);
    if (typeof b.locked !== 'boolean') return void res.status(400).json({ error: 'locked_invalid', message: 'locked 须为布尔值' });
    const out = await ktree().setDomainLock(domainId, b.locked, c.display, true, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/knowledge/:id/lock', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const entryId = parsePosInt(req.params.id);
    if (!entryId) return void res.status(400).json({ error: 'entry_id_invalid', message: '词条编号须为正整数' });
    const b = bodyOf(req);
    if (typeof b.locked !== 'boolean') return void res.status(400).json({ error: 'locked_invalid', message: 'locked 须为布尔值' });
    const out = await ktree().setKnowledgeLock(entryId, b.locked, c.display, true, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.get('/api/knowledge-tree/revisions', { action: 'knowledge-tree.read', kind: 'read', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.read', 'read');
    if (!c) return;
    const kind = req.query.kind === 'domain' ? 'domain' : req.query.kind === 'knowledge' ? 'knowledge' : null;
    if (!kind) return void res.status(400).json({ error: 'kind_invalid', message: 'kind 须为 knowledge 或 domain' });
    const targetId = parsePosInt(typeof req.query.target_id === 'string' ? req.query.target_id : undefined);
    if (!targetId) return void res.status(400).json({ error: 'target_id_invalid', message: 'target_id 须为正整数' });
    res.json({ revisions: await ktree().listRevisions(kind, targetId) });
  }));

  app.post('/api/knowledge-tree/revisions/:id/revert', { action: 'knowledge-tree.meta-manage', kind: 'admin', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.meta-manage', 'admin');
    if (!c) return;
    const revId = parsePosInt(req.params.id);
    if (!revId) return void res.status(400).json({ error: 'revision_id_invalid', message: '留底编号须为正整数' });
    const b = bodyOf(req);
    const out = await ktree().revertRevision(revId, c.display, true, b.why, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/domains/:id/withdraw', { action: 'knowledge-tree.branch-create', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.branch-create', 'write');
    if (!c) return;
    const domainId = parsePosInt(req.params.id);
    if (!domainId) return void res.status(400).json({ error: 'domain_id_invalid', message: '领域编号须为正整数' });
    const isAdmin = may(c.actor, 'knowledge-tree.meta-manage', 'admin');
    const out = await ktree().withdrawDomain(domainId, c.display, isAdmin, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/knowledge/:id/withdraw', { action: 'knowledge-tree.knowledge-write', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.knowledge-write', 'write');
    if (!c) return;
    const entryId = parsePosInt(req.params.id);
    if (!entryId) return void res.status(400).json({ error: 'entry_id_invalid', message: '词条编号须为正整数' });
    const isAdmin = may(c.actor, 'knowledge-tree.meta-manage', 'admin');
    const out = await ktree().withdrawKnowledge(entryId, c.display, isAdmin, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/domains/:id/restore', { action: 'knowledge-tree.branch-create', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.branch-create', 'write');
    if (!c) return;
    const domainId = parsePosInt(req.params.id);
    if (!domainId) return void res.status(400).json({ error: 'domain_id_invalid', message: '领域编号须为正整数' });
    const isAdmin = may(c.actor, 'knowledge-tree.meta-manage', 'admin');
    const out = await ktree().restoreDomain(domainId, c.display, isAdmin, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
  }));

  app.post('/api/knowledge-tree/knowledge/:id/restore', { action: 'knowledge-tree.knowledge-write', kind: 'write', unauthenticated: 401 }, wrap(async (req, res) => {
    const c = await decide(req, res, 'knowledge-tree.knowledge-write', 'write');
    if (!c) return;
    const entryId = parsePosInt(req.params.id);
    if (!entryId) return void res.status(400).json({ error: 'entry_id_invalid', message: '词条编号须为正整数' });
    const isAdmin = may(c.actor, 'knowledge-tree.meta-manage', 'admin');
    const out = await ktree().restoreKnowledge(entryId, c.display, isAdmin, Date.now());
    if (!out.ok) return void refused(res, out);
    res.json(out);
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
