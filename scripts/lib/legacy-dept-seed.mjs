/**
 * 测试用：直接写库造「旧部门」数据。部门已停写（docs/domains-step1.md 第六节）：部门的增删改、成员增删回 410，
 * 新起草 dept: 范围的授予 422，测试里要的部门、成员、部门负责人、dept: 授予只能这样造。
 * 停写前就有的数据在生产里照样存在（过渡期已生效的 dept: 授予照旧算），这里造出来的就是那种数据。
 *
 * 用法：const seed = legacySeed(join(dataDir, 'workbench-market.db'));
 *       seed.department('sales', '合成销售', { lead: 'user:x', functionCode: 'sales' });
 *       seed.member('sales', 'user:y');
 *       seed.grant('user:y', 'dept-member', 'dept:sales');   // 生效的授予（起草、提交、放行三步都走，各记一行痕）
 *       seed.deptLead('sales', 'user:x');                   // 部门负责人：字段 + 生效的 dept-lead 授予 + dept_lead_grants
 * 实例要已经起来（表已经建好）；写库时实例可以开着（WAL，带忙等）。
 */
import { DatabaseSync } from 'node:sqlite';

const BY = 'cli';

export function legacySeed(dbFile, { busyMs = 10000 } = {}) {
  const run = (fn) => { const d = new DatabaseSync(dbFile, { timeout: busyMs }); try { return fn(d); } finally { d.close(); } };
  const now = () => Date.now();

  /** 部门（已有就改名、改负责人字段、改职能代号；lead 只写字段，不带权力——要权力用 deptLead） */
  function department(id, name, { lead = '', functionCode = '' } = {}) {
    run((d) => d.prepare('INSERT INTO departments (id, name, function_code, lead_principal, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, function_code = excluded.function_code, lead_principal = excluded.lead_principal, updated_at = excluded.updated_at')
      .run(id, name, functionCode ?? '', lead ?? '', now(), now()));
  }

  /** 部门成员（已在里面不重复加） */
  function member(departmentId, principal) {
    run((d) => d.prepare('INSERT OR IGNORE INTO department_members (department_id, principal_id, created_by, created_at) VALUES (?, ?, ?, ?)').run(departmentId, principal, BY, now()));
  }

  /** 一条授予，按状态走到 to（draft / pending / active），各步记一行痕，返回编号 */
  function grant(principal, role, scope, { reason = '合成：停写前就有的', to = 'active', expiresAt = null } = {}) {
    return run((d) => {
      const t = now();
      const id = Number(d.prepare('INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(principal, role, scope, expiresAt, reason, BY, t, t).lastInsertRowid);
      const ev = d.prepare('INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)');
      ev.run(id, 'draft', null, 'draft', BY, reason, t);
      if (to === 'pending' || to === 'active') { d.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(t, id); ev.run(id, 'submit', 'draft', 'pending', BY, '', t); }
      if (to === 'active') { d.prepare("UPDATE grants SET status = 'active', approved_by = ?, updated_at = ? WHERE id = ?").run(BY, t, id); ev.run(id, 'approve', 'pending', 'active', BY, '', t); }
      return id;
    });
  }

  /** 部门负责人（停写前属主确认过的样子）：字段 + 生效的 dept-lead / dept:<部门> 授予 + dept_lead_grants，返回授予编号 */
  function deptLead(departmentId, principal) {
    const id = grant(principal, 'dept-lead', `dept:${departmentId}`, { reason: '随部门负责人确认' });
    run((d) => {
      d.prepare('UPDATE departments SET lead_principal = ?, updated_at = ? WHERE id = ?').run(principal, now(), departmentId);
      d.prepare('INSERT INTO dept_lead_grants (department_id, grant_id, principal_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (department_id) DO UPDATE SET grant_id = excluded.grant_id, principal_id = excluded.principal_id, created_at = excluded.created_at')
        .run(departmentId, id, principal, now());
    });
    return id;
  }

  /** 部门负责人提议（停写前收下、还在等属主确认的） */
  function deptLeadProposal(departmentId, principal, { by = 'admin-token' } = {}) {
    return run((d) => Number(d.prepare("INSERT INTO relation_proposals (kind, department_id, principal_id, proposed_by, proposed_at) VALUES ('dept-lead', ?, ?, ?, ?)").run(departmentId, principal, by, now()).lastInsertRowid));
  }

  /**
   * 清掉部门负责人（停写前「属主把负责人改成空」的样子）：字段清空，随负责人发的那条（dept_lead_grants 记着的）收回，记录删掉。
   * 这个人另外持有的授予不碰
   */
  function clearLead(departmentId) {
    run((d) => {
      const t = now();
      const link = d.prepare('SELECT grant_id FROM dept_lead_grants WHERE department_id = ?').get(departmentId);
      if (link) {
        const g = d.prepare('SELECT status FROM grants WHERE id = ?').get(link.grant_id);
        if (g && ['draft', 'pending', 'active'].includes(g.status)) {
          d.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?").run(t, link.grant_id);
          d.prepare("INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'revoke', ?, 'revoked', ?, NULL, '随部门负责人变更收回', ?)").run(link.grant_id, g.status, BY, t);
        }
        d.prepare('DELETE FROM dept_lead_grants WHERE department_id = ?').run(departmentId);
      }
      d.prepare("UPDATE departments SET lead_principal = '', updated_at = ? WHERE id = ?").run(t, departmentId);
    });
  }

  return { department, member, grant, deptLead, deptLeadProposal, clearLead, run };
}

/**
 * 停写前「属主（本机命令行）建部门、指定负责人」那一步的替身：建部门，有负责人就连授予一起造好。
 * 返回一个像应答的对象（status 201），原来判「搭起来没有」的那行不用改。
 */
export function seedDepartmentAsOwnerDid(dbFile, id, name, lead = '') {
  const s = legacySeed(dbFile);
  s.department(id, name);
  if (lead) s.deptLead(id, lead);
  return { status: 201, body: { department: { id, name } }, json: { department: { id, name } } };
}

/**
 * 迁移以后的部门（部门清退，属主 2026-12-21）：生产上部门都已迁成同名领域、负责人迁成领域负责人授予。
 * 替身照这个样子造：停写前的部门（seedDepartmentAsOwnerDid 同一套，有负责人就带停写前的 dept-lead），再加同名领域（来源 department），
 * 有负责人就再带一条生效的 area-lead。团队负责人、放行、过目这些从此跟领域负责人授予走——要测这些的用它；
 * 要测「部门还没迁成领域」的（领域迁移本身的测试）照旧用 seedDepartmentAsOwnerDid。返回值和 seedDepartmentAsOwnerDid 一样
 */
export function seedMigratedDepartment(dbFile, id, name, lead = '') {
  const s = legacySeed(dbFile);
  const r = seedDepartmentAsOwnerDid(dbFile, id, name, lead);
  const t = Date.now();
  s.run((d) => d.prepare("INSERT INTO areas (id, name, status, source, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, 'department', ?, 'cli', ?, 'cli') ON CONFLICT (id) DO NOTHING")
    .run(id, name, lead ? 'active' : 'pending-lead', t, t));
  if (lead) s.grant(lead, 'area-lead', `area:${id}`, { reason: '合成：由部门负责人迁移' });
  return r;
}

/**
 * 同 legacySeed().grant，但用调用方已经开着的库连接（进程内跑服务的测试：server/src/db.ts 的 db）。
 * 停写以后 GrantService.draft 拒新起草的 dept: 授予，测试要的「停写前就生效的部门授予」用它造。返回编号
 */
export function legacyGrantIn(db, principal, role, scope, { reason = '合成：停写前就有的', to = 'active', expiresAt = null } = {}) {
  const t = Date.now();
  const id = Number(db.prepare('INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(principal, role, scope, expiresAt, reason, BY, t, t).lastInsertRowid);
  const ev = db.prepare('INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)');
  ev.run(id, 'draft', null, 'draft', BY, reason, t);
  if (to === 'pending' || to === 'active') { db.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(t, id); ev.run(id, 'submit', 'draft', 'pending', BY, '', t); }
  if (to === 'active') { db.prepare("UPDATE grants SET status = 'active', approved_by = ?, updated_at = ? WHERE id = ?").run(BY, t, id); ev.run(id, 'approve', 'pending', 'active', BY, '', t); }
  return id;
}

/** 同 seedDepartmentAsOwnerDid，但用调用方已经开着的库连接：建部门，有负责人就连 dept-lead 授予、dept_lead_grants 一起造好 */
export function legacyDepartmentIn(db, id, name, lead = '') {
  const t = Date.now();
  db.prepare('INSERT INTO departments (id, name, lead_principal, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, lead_principal = excluded.lead_principal, updated_at = excluded.updated_at').run(id, name, lead, t, t);
  if (!lead) return null;
  const g = legacyGrantIn(db, lead, 'dept-lead', `dept:${id}`, { reason: '随部门负责人确认' });
  db.prepare('INSERT INTO dept_lead_grants (department_id, grant_id, principal_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (department_id) DO UPDATE SET grant_id = excluded.grant_id, principal_id = excluded.principal_id, created_at = excluded.created_at').run(id, g, lead, t);
  return g;
}

/**
 * 前置存在断言用：库里 dept: 范围的授予，按「主体 角色 范围 状态」排好的字符串列表（db 是已开着的连接或库文件路径）。
 * 测试拿它和预期比，确认写库造的前置确实在、状态对——前置没造出来时，后面「被拒 / 不认」的断言不能白白成立
 */
export function deptGrantRows(dbOrFile) {
  const read = (d) => d.prepare("SELECT principal_id, role, scope, status FROM grants WHERE scope LIKE 'dept:%' ORDER BY principal_id, role, scope, status").all()
    .map((r) => `${r.principal_id} ${r.role} ${r.scope} ${r.status}`);
  if (typeof dbOrFile !== 'string') return read(dbOrFile);
  const d = new DatabaseSync(dbOrFile, { timeout: 10000 });
  try { return read(d); } finally { d.close(); }
}
