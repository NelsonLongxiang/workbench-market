/**
 * 测试用：直接写库造领域和授予（部门已清退，属主 2026-12-21，docs/domains-step1.md 第六之二节）。
 * 部门的三张表已删，原来靠「部门 + dept: 授予」搭的前置一律换成「领域 + area: 授予」：
 *   部门 → 同标识的领域；部门负责人（dept-lead）→ 领域负责人（area-lead）；部门成员授予（dept-member）→ 领域成员（area-member）。
 * 领域负责人要属主放行、待负责人领域只许属主起草第一位负责人，测试里要的现成状态用这里直接写库造（起草、提交、放行三步各记一行痕）。
 *
 * 用法：const seed = areaSeed(join(dataDir, 'workbench-market.db'));
 *       seed.area('sales', '合成销售');                 // 领域（没负责人：pending-lead）
 *       seed.areaLead('sales', 'user:x');               // 生效的 area-lead（领域跟着变 active）
 *       seed.grant('user:y', 'area-member', 'area:sales'); // 生效的授予
 * 实例要已经起来（表已经建好）；写库时实例可以开着（WAL，带忙等）。
 */
import { DatabaseSync } from 'node:sqlite';

const BY = 'cli';

/** 在一个已开着的连接上造一条授予，按状态走到 to（draft / pending / active），各步记一行痕，返回编号 */
export function grantIn(db, principal, role, scope, { reason = '合成', to = 'active', expiresAt = null } = {}) {
  const t = Date.now();
  const id = Number(db.prepare('INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(principal, role, scope, expiresAt, reason, BY, t, t).lastInsertRowid);
  const ev = db.prepare('INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)');
  ev.run(id, 'draft', null, 'draft', BY, reason, t);
  if (to === 'pending' || to === 'active') { db.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(t, id); ev.run(id, 'submit', 'draft', 'pending', BY, '', t); }
  if (to === 'active') { db.prepare("UPDATE grants SET status = 'active', approved_by = ?, updated_at = ? WHERE id = ?").run(BY, t, id); ev.run(id, 'approve', 'pending', 'active', BY, '', t); }
  return id;
}

/** 在一个已开着的连接上造领域（已有就只改名字）；有负责人就再带一条生效的 area-lead、领域是 active，返回那条授予的编号（没负责人回 null） */
export function areaIn(db, id, name, lead = '') {
  const t = Date.now();
  db.prepare("INSERT INTO areas (id, name, status, source, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, 'manual', ?, 'cli', ?, 'cli') ON CONFLICT (id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at")
    .run(id, name, lead ? 'active' : 'pending-lead', t, t);
  if (!lead) return null;
  const g = grantIn(db, lead, 'area-lead', `area:${id}`, { reason: '合成：领域负责人' });
  db.prepare("UPDATE areas SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending-lead'").run(t, id);
  return g;
}

export function areaSeed(dbFile, { busyMs = 10000 } = {}) {
  const run = (fn) => { const d = new DatabaseSync(dbFile, { timeout: busyMs }); try { return fn(d); } finally { d.close(); } };
  return {
    /** 领域（已有就只改名字）；lead 给了就连 area-lead 一起造 */
    area: (id, name, { lead = '' } = {}) => run((d) => areaIn(d, id, name, lead)),
    /** 一条授予（默认生效），返回编号 */
    grant: (principal, role, scope, opts = {}) => run((d) => grantIn(d, principal, role, scope, opts)),
    /** 领域负责人：生效的 area-lead（领域跟着变 active），返回授予编号 */
    areaLead: (areaId, principal) => run((d) => {
      const g = grantIn(d, principal, 'area-lead', `area:${areaId}`, { reason: '合成：领域负责人' });
      d.prepare("UPDATE areas SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending-lead'").run(Date.now(), areaId);
      return g;
    }),
    /** 部门清退前收下、还在等确认的部门负责人提议（只给清退本身的测试用：它该失效、确认回 410） */
    deptLeadProposal: (departmentId, principal, { by = 'admin-token' } = {}) =>
      run((d) => Number(d.prepare("INSERT INTO relation_proposals (kind, department_id, principal_id, proposed_by, proposed_at) VALUES ('dept-lead', ?, ?, ?, ?)").run(departmentId, principal, by, Date.now()).lastInsertRowid)),
    run,
  };
}

/**
 * 「属主建领域、指定负责人」那一步的替身：建领域（没负责人是 pending-lead），有负责人就连生效的 area-lead 一起造好。
 * 返回一个像应答的对象（status 201），原来判「搭起来没有」的那行不用改。
 */
export function seedArea(dbFile, id, name, lead = '') {
  areaSeed(dbFile).area(id, name, { lead });
  return { status: 201, body: { area: { id, name } }, json: { area: { id, name } } };
}

/**
 * 前置存在断言用：库里某种范围（默认 area:）的授予，按「主体 角色 范围 状态」排好的字符串列表（db 是已开着的连接或库文件路径）。
 * 测试拿它和预期比，确认写库造的前置确实在、状态对——前置没造出来时，后面「被拒 / 不认」的断言不能白白成立
 */
export function scopeGrantRows(dbOrFile, prefix = 'area:') {
  const read = (d) => d.prepare('SELECT principal_id, role, scope, status FROM grants WHERE scope LIKE ? ORDER BY principal_id, role, scope, status').all(`${prefix}%`)
    .map((r) => `${r.principal_id} ${r.role} ${r.scope} ${r.status}`);
  if (typeof dbOrFile !== 'string') return read(dbOrFile);
  const d = new DatabaseSync(dbOrFile, { timeout: 10000 });
  try { return read(d); } finally { d.close(); }
}
