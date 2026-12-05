#!/usr/bin/env node
// ci-suite: identity
/**
 * #1093 回归测试：
 *   1. planOwnerRedundantMemberClosure / closeOwnerRedundantMembers / rollbackOwnerRedundantMembers：
 *      干跑零写、只认属主、期限覆盖校验、只增可逆回退（RETURNING id 无 SQLite 专有 lastInsertRowid）与幂等；
 *   2. 批次精确匹配（禁止 LIKE 通配 `_` 串批与大小写混淆）；
 *   3. 写锁内重核全部收口前提（覆盖 owner 失效或主体停用后不撤销仍需要的 member，含双连接真实写锁竞争）；
 *   4. scripts/owner-member-closure.mjs 离线边界：参数校验前不触碰/不创建默认运行库、按文件身份排除运行库（含软/硬链接）、
 *      拒绝 --out 覆盖输入库或其 sidecar（含软/硬链接别名）并保持输入库逐字节不变。
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'wm-1093-'));
process.env.DATA_DIR = dir;
process.env.WM_DB_PATH = join(dir, 'workbench-market.db');

let pass = 0;
let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

function createMinimalOfflineDb(dbPath) {
  const d = new DatabaseSync(dbPath);
  d.exec(`
    CREATE TABLE principals (id TEXT PRIMARY KEY, kind TEXT, display_name TEXT, owner TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE grants (id INTEGER PRIMARY KEY AUTOINCREMENT, principal_id TEXT, role TEXT, scope TEXT, expires_at INTEGER, reason TEXT, status TEXT, created_by TEXT, created_by_principal TEXT, approved_by TEXT, approved_by_principal TEXT, created_at INTEGER, updated_at INTEGER, source TEXT);
    CREATE TABLE grant_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, grant_id INTEGER, event TEXT, from_status TEXT, to_status TEXT, actor TEXT, actor_principal TEXT, reason TEXT, at INTEGER);
  `);
  d.prepare("INSERT INTO principals VALUES ('user:o1','person','属主一','','active',1,1)").run();
  d.prepare("INSERT INTO grants (principal_id,role,scope,expires_at,reason,status,created_by,created_at,updated_at,source) VALUES ('user:o1','owner','*',NULL,'owner','active','cli',1,1,'manual')").run();
  d.prepare("INSERT INTO grants (principal_id,role,scope,expires_at,reason,status,created_by,created_at,updated_at,source) VALUES ('user:o1','member','*',NULL,'迁移：首次见到的人，默认成员','active','system:migration',1,1,'migration')").run();
  d.close();
}

try {
  // ── 0. 源码契约：服务不导入默认运行库，且不新增 SQLite 专有 lastInsertRowid ──
  const serviceSrc = readFileSync(join(ROOT, 'server/src/services/owner-member-closure.ts'), 'utf8');
  ok('服务模块与默认运行库解耦（未导入 ../db）且不含 lastInsertRowid',
    !/from\s+['"]\.\.\/db/.test(serviceSrc) && !/\blastInsertRowid\b/.test(serviceSrc) && /\bRETURNING\s+id\b/.test(serviceSrc));

  const { db } = await import('../server/src/db.ts');
  const { svc } = await import('../server/src/context.ts');
  const { buildRoles } = await import('../server/src/roles.ts');
  const {
    closeOwnerRedundantMembers,
    planOwnerRedundantMemberClosure,
    rollbackOwnerRedundantMembers,
  } = await import('../server/src/services/owner-member-closure.ts');

  const { MCP_TOOLS } = await import('../server/src/mcp-tools.ts');
  const grantSvc = svc('grants');
  const snap = JSON.parse(readFileSync(join(ROOT, 'surfaces/actions.json'), 'utf8'));
  const catalog = new Map(MCP_TOOLS.map((t) => [t.name, t.category]));
  for (const line of snap.apps.flat()) {
    const m = /->\s+([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/.exec(line);
    if (m) catalog.set(m[1], m[2]);
    for (const r of String(line).matchAll(/细分：([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/g)) catalog.set(r[1], r[2]);
  }
  grantSvc.setRoles(buildRoles([], catalog));
  const now = Date.now();

  // 种子主体：属主甲、短期限属主乙、非属主管理员丁
  const addPrincipal = (id, kind, name, owner = '', status = 'active') => {
    db.prepare('INSERT INTO principals (id, id_key, kind, display_name, owner, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, id.toLowerCase(), kind, name, owner, status, now);
  };
  addPrincipal('user:owner-a', 'person', '属主甲');
  addPrincipal('user:owner-short', 'person', '临时属主乙');
  addPrincipal('user:sys-d', 'person', '系统管理员丁');

  const addGrant = (principal, role, scope, source, expiresAt = null, reason = '测试') => {
    const row = db.prepare(
      "INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_by_principal, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, 'draft', 'cli', NULL, ?, ?, ?) RETURNING id",
    ).get(principal, role, scope, expiresAt, reason, now, now, source);
    const id = Number(row.id);
    db.prepare("INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'draft', NULL, 'draft', 'cli', NULL, ?, ?)")
      .run(id, reason, now);
    db.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(now, id);
    db.prepare("INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'submit', 'draft', 'pending', 'cli', NULL, '', ?)")
      .run(id, now);
    db.prepare("UPDATE grants SET status = 'active', approved_by = 'cli', updated_at = ? WHERE id = ?").run(now, id);
    db.prepare("INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'approve', 'pending', 'active', 'cli', NULL, '', ?)")
      .run(id, now);
    return id;
  };

  const ownerGrantA = addGrant('user:owner-a', 'owner', '*', 'manual', null, '初始属主');
  addGrant('user:owner-short', 'owner', '*', 'manual', now + 10_000, '短期属主');
  addGrant('user:sys-d', 'admin', '*', 'manual', null, '系统管理员');

  // ── 1. 属主多余迁移 member 收口清单 + 可逆收口 + 回退 ──
  const redundantId = addGrant('user:owner-a', 'member', '*', 'migration', null, '迁移：首次见到的人，默认成员');
  // 短期 owner 不能覆盖长期 member（不纳入收口清单）
  addGrant('user:owner-short', 'member', '*', 'migration', null, '迁移：首次见到的人，默认成员');
  // 手工授予给属主的 member 不纳入迁移收口清单
  addGrant('user:owner-a', 'member', '*', 'manual', null, '手工保留');

  const manifest = planOwnerRedundantMemberClosure(db, now);
  ok('清单仅命中被属主长期权限完全覆盖的迁移 member（共 1 条）',
    manifest.count === 1 && manifest.items[0].grant_id === redundantId && manifest.items[0].covering_owner_grant_id === ownerGrantA,
    JSON.stringify(manifest.items));

  const dry = closeOwnerRedundantMembers({ database: db, dryRun: true, actor: { by: 'cli', principal: null, owner: true }, now });
  ok('dry-run 零写入，原授予保持 active',
    dry.ok && dry.dry_run && db.prepare('SELECT status FROM grants WHERE id = ?').get(redundantId).status === 'active');

  const deniedNonOwner = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'b-1', reason: '非属主尝试', actor: { by: 'user:sys-d', principal: 'user:sys-d', owner: false }, now,
  });
  ok('非属主调用收口被拒（owner_required）', !deniedNonOwner.ok && deniedNonOwner.code === 'owner_required');

  const badCloseBatch = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'x', reason: '非法批次', actor: { by: 'cli', principal: null, owner: true }, now,
  });
  const emptyCloseReason = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'b-ok', reason: '   ', actor: { by: 'cli', principal: null, owner: true }, now,
  });
  ok('服务层直调收口拒绝非法 batch_id 与空 reason',
    !badCloseBatch.ok && badCloseBatch.code === 'batch_invalid'
    && !emptyCloseReason.ok && emptyCloseReason.code === 'reason_required');

  const applied = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'omc-20261204-a', reason: '收口属主多余迁移 member', actor: { by: 'cli', principal: null, owner: true }, now: now + 1000,
  });
  ok('属主收口成功且只撤目标条，手工 member 与 owner 不受影响',
    applied.ok && !applied.dry_run && applied.closed.length === 1 && applied.closed[0].grant_id === redundantId
    && db.prepare('SELECT status FROM grants WHERE id = ?').get(redundantId).status === 'revoked'
    && db.prepare('SELECT status FROM grants WHERE id = ?').get(ownerGrantA).status === 'active');

  const revokeEv = db.prepare("SELECT reason FROM grant_events WHERE grant_id = ? AND event = 'revoke'").get(redundantId);
  ok('收口在 grant_events 留下带批次号的只增痕迹', String(revokeEv?.reason ?? '').includes('[#1093 batch:omc-20261204-a]'));

  const appliedAgain = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'omc-20261204-a', reason: '重复执行', actor: { by: 'cli', principal: null, owner: true }, now: now + 2000,
  });
  ok('重复收口幂等（0 新增关闭）', appliedAgain.ok && !appliedAgain.dry_run && appliedAgain.closed.length === 0);

  // 为验证可逆回退（且不误判手工 member 占位），把上面测隔离用的手工 member 撤掉，测试纯回退路径
  db.prepare("UPDATE grants SET status = 'revoked' WHERE principal_id = 'user:owner-a' AND role = 'member' AND source = 'manual'").run();

  // 非属主调用回退必须被拒，且不得新增任何 grant 或 grant_event（钉住 S17）
  const grantsBeforeDeniedRb = Number(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n);
  const eventsBeforeDeniedRb = Number(db.prepare('SELECT COUNT(*) AS n FROM grant_events').get().n);
  const deniedRollback = rollbackOwnerRedundantMembers({
    database: db, batchId: 'omc-20261204-a', reason: '非属主尝试回退', actor: { by: 'user:sys-d', principal: 'user:sys-d', owner: false }, now: now + 2500,
  });
  const grantsAfterDeniedRb = Number(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n);
  const eventsAfterDeniedRb = Number(db.prepare('SELECT COUNT(*) AS n FROM grant_events').get().n);
  ok('非属主调用回退被拒（owner_required）且零新增 grant/event',
    !deniedRollback.ok && deniedRollback.code === 'owner_required'
    && grantsAfterDeniedRb === grantsBeforeDeniedRb && eventsAfterDeniedRb === eventsBeforeDeniedRb,
    JSON.stringify({ deniedRollback, grantsBeforeDeniedRb, grantsAfterDeniedRb, eventsBeforeDeniedRb, eventsAfterDeniedRb }));

  const badRbBatch = rollbackOwnerRedundantMembers({
    database: db, batchId: 'x', reason: '非法批次', actor: { by: 'cli', principal: null, owner: true }, now: now + 2600,
  });
  const emptyRbReason = rollbackOwnerRedundantMembers({
    database: db, batchId: 'omc-20261204-a', reason: '   ', actor: { by: 'cli', principal: null, owner: true }, now: now + 2600,
  });
  ok('服务层直调回退拒绝非法 batch_id 与空 reason',
    !badRbBatch.ok && badRbBatch.code === 'batch_invalid'
    && !emptyRbReason.ok && emptyRbReason.code === 'reason_required');

  const rolled = rollbackOwnerRedundantMembers({
    database: db, batchId: 'omc-20261204-a', reason: '演练回退验证', actor: { by: 'cli', principal: null, owner: true }, now: now + 3000,
  });
  ok('按批次号回退成功补回生效 member 授予且原撤销记录保留',
    rolled.ok && rolled.restored.length === 1 && rolled.restored[0].original_grant_id === redundantId
    && db.prepare('SELECT status FROM grants WHERE id = ?').get(rolled.restored[0].new_grant_id).status === 'active'
    && db.prepare('SELECT status FROM grants WHERE id = ?').get(redundantId).status === 'revoked');

  const rolledAgain = rollbackOwnerRedundantMembers({
    database: db, batchId: 'omc-20261204-a', reason: '重复回退', actor: { by: 'cli', principal: null, owner: true }, now: now + 4000,
  });
  ok('重复回退幂等（0 重复签发）', rolledAgain.ok && rolledAgain.restored.length === 0 && rolledAgain.skipped.length === 1);

  // 独立钉住回退幂等防线 ①（hasRollback / S13）：把回退新签发的 member 撤销使主体不再有任何生效 member，再回退同一批次仍须跳过
  db.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?").run(now + 4100, rolled.restored[0].new_grant_id);
  const rolledAfterRevoke = rollbackOwnerRedundantMembers({
    database: db, batchId: 'omc-20261204-a', reason: '撤销回退授予后再次回退', actor: { by: 'cli', principal: null, owner: true }, now: now + 4200,
  });
  ok('已回退批次即使新签发 member 后被撤销，再次回退仍按 hasRollback 跳过且不重复签发',
    rolledAfterRevoke.ok && rolledAfterRevoke.restored.length === 0
    && rolledAfterRevoke.skipped.length === 1 && rolledAfterRevoke.skipped[0].why.includes('已回退')
    && Number(db.prepare("SELECT COUNT(*) AS n FROM grants WHERE principal_id = 'user:owner-a' AND role = 'member' AND status = 'active'").get().n) === 0,
    JSON.stringify(rolledAfterRevoke));

  // 独立钉住回退幂等防线 ②（hasActiveMember / S15）：从未回退过的批次，若主体已有其他生效 member，回退必须跳过且不再签发
  addPrincipal('user:owner-active-guard', 'person', '已有生效成员防线');
  addGrant('user:owner-active-guard', 'owner', '*', 'manual', null, 'owner');
  const guardMigMember = addGrant('user:owner-active-guard', 'member', '*', 'migration', null, '迁移');
  const guardClose = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'rb-active-guard', reason: '收口后测试已有生效 member', actor: { by: 'cli', principal: null, owner: true }, now: now + 4300, candidateGrantIds: [guardMigMember],
  });
  addGrant('user:owner-active-guard', 'member', '*', 'manual', null, '手工新签发 member');
  const rbActiveGuard = rollbackOwnerRedundantMembers({
    database: db, batchId: 'rb-active-guard', reason: '主体已有生效 member 时回退', actor: { by: 'cli', principal: null, owner: true }, now: now + 4400,
  });
  ok('未回退批次若主体已有生效 member，回退按 hasActiveMember 跳过且不重复签发',
    guardClose.ok && guardClose.closed.length === 1
    && rbActiveGuard.ok && rbActiveGuard.restored.length === 0
    && rbActiveGuard.skipped.length === 1 && rbActiveGuard.skipped[0].why.includes('已有生效')
    && Number(db.prepare("SELECT COUNT(*) AS n FROM grants WHERE principal_id = 'user:owner-active-guard' AND role = 'member' AND status = 'active'").get().n) === 1,
    JSON.stringify(rbActiveGuard));

  // 独立钉住原授予已过期时不补发（S14）
  addPrincipal('user:owner-exp-rb', 'person', '过期原授予防线');
  addGrant('user:owner-exp-rb', 'owner', '*', 'manual', null, 'owner');
  const expMigMember = addGrant('user:owner-exp-rb', 'member', '*', 'migration', now + 4700, '短期迁移');
  const expClose = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'rb-expired-orig', reason: '收口短期迁移', actor: { by: 'cli', principal: null, owner: true }, now: now + 4500, candidateGrantIds: [expMigMember],
  });
  const rbExpired = rollbackOwnerRedundantMembers({
    database: db, batchId: 'rb-expired-orig', reason: '过期后回退', actor: { by: 'cli', principal: null, owner: true }, now: now + 4800,
  });
  ok('原迁移 member 超过有效期后回退跳过且不签发脏行',
    expClose.ok && expClose.closed.length === 1
    && rbExpired.ok && rbExpired.restored.length === 0
    && rbExpired.skipped.length === 1 && rbExpired.skipped[0].why.includes('有效期')
    && Number(db.prepare("SELECT COUNT(*) AS n FROM grants WHERE principal_id = 'user:owner-exp-rb' AND role = 'member' AND status = 'active'").get().n) === 0,
    JSON.stringify(rbExpired));

  // ── 2. 精确批次隔离回归（`_` 不得作通配符，大小写不得混淆） ──
  addPrincipal('user:owner-b1', 'person', '批次隔离甲');
  addPrincipal('user:owner-b2', 'person', '批次隔离乙');
  addPrincipal('user:owner-b3', 'person', '批次隔离丙');
  addGrant('user:owner-b1', 'owner', '*', 'manual', null, 'owner');
  addGrant('user:owner-b2', 'owner', '*', 'manual', null, 'owner');
  addGrant('user:owner-b3', 'owner', '*', 'manual', null, 'owner');
  const m1 = addGrant('user:owner-b1', 'member', '*', 'migration', null, '迁移');
  const m2 = addGrant('user:owner-b2', 'member', '*', 'migration', null, '迁移');
  const m3 = addGrant('user:owner-b3', 'member', '*', 'migration', null, '迁移');

  // 分别按相近批次名收口：batch_1 / batcha1 / Batch_1
  const c1 = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'batch_1', reason: '下划线批次', actor: { by: 'cli', principal: null, owner: true }, now: now + 5000, candidateGrantIds: [m1],
  });
  const c2 = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'batcha1', reason: '字母a相近批次', actor: { by: 'cli', principal: null, owner: true }, now: now + 5100, candidateGrantIds: [m2],
  });
  const c3 = closeOwnerRedundantMembers({
    database: db, dryRun: false, batchId: 'Batch_1', reason: '大写相近批次', actor: { by: 'cli', principal: null, owner: true }, now: now + 5200, candidateGrantIds: [m3],
  });
  ok('相近批次名（batch_1 / batcha1 / Batch_1）各自精准收口 1 条',
    c1.ok && c1.closed.length === 1 && c2.ok && c2.closed.length === 1 && c3.ok && c3.closed.length === 1);

  const rbUnder = rollbackOwnerRedundantMembers({
    database: db, batchId: 'batch_1', reason: '仅回退下划线批次', actor: { by: 'cli', principal: null, owner: true }, now: now + 5300,
  });
  const activeCountOf = (principal) => Number(
    db.prepare("SELECT COUNT(*) AS n FROM grants WHERE principal_id = ? AND role = 'member' AND status = 'active'").get(principal).n,
  );
  ok('回退 batch_1 绝不串入 batcha1 或 Batch_1（`_` 与大小写均精确匹配）',
    rbUnder.ok
    && rbUnder.restored.length === 1
    && rbUnder.restored[0].original_grant_id === m1
    && activeCountOf('user:owner-b1') === 1
    && activeCountOf('user:owner-b2') === 0
    && activeCountOf('user:owner-b3') === 0,
    JSON.stringify(rbUnder));

  const rbAlpha = rollbackOwnerRedundantMembers({
    database: db, batchId: 'batcha1', reason: '回退 batcha1', actor: { by: 'cli', principal: null, owner: true }, now: now + 5400,
  });
  const rbUpper = rollbackOwnerRedundantMembers({
    database: db, batchId: 'Batch_1', reason: '回退 Batch_1', actor: { by: 'cli', principal: null, owner: true }, now: now + 5500,
  });
  ok('回退 batcha1 与 Batch_1 互不误判为已回退且各自只恢复本批次',
    rbAlpha.ok && rbAlpha.restored.length === 1 && rbAlpha.restored[0].original_grant_id === m2
    && rbUpper.ok && rbUpper.restored.length === 1 && rbUpper.restored[0].original_grant_id === m3
    && activeCountOf('user:owner-b2') === 1 && activeCountOf('user:owner-b3') === 1,
    JSON.stringify({ rbAlpha, rbUpper }));

  // ── 3. 写锁内重核收口前提回归（覆盖 owner 失效 / 主体停用 / 双连接写锁竞争） ──
  addPrincipal('user:owner-race', 'person', '并发边界甲');
  const raceOwner = addGrant('user:owner-race', 'owner', '*', 'manual', null, 'owner');
  const raceMember = addGrant('user:owner-race', 'member', '*', 'migration', null, '迁移');
  const previewBeforeChange = planOwnerRedundantMemberClosure(db, now + 6000);
  ok('覆盖 owner 撤销前，预览清单命中 raceMember',
    previewBeforeChange.items.some((i) => i.grant_id === raceMember));

  // 在写锁前把覆盖 owner 撤销：此时该 member 仍是 active，但不再多余，绝不能撤销
  db.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?").run(now + 6100, raceOwner);
  const afterOwnerLost = closeOwnerRedundantMembers({
    database: db,
    dryRun: false,
    batchId: 'race-owner-lost',
    reason: '覆盖 owner 失效后尝试按旧清单收口',
    actor: { by: 'cli', principal: null, owner: true },
    now: now + 6200,
    candidateGrantIds: [raceMember],
  });
  ok('覆盖 owner 失效后，写锁内重核拒绝撤销仍需要的 member 且记入 skipped',
    afterOwnerLost.ok && !afterOwnerLost.dry_run
    && afterOwnerLost.closed.length === 0
    && afterOwnerLost.skipped.length === 1 && afterOwnerLost.skipped[0].grant_id === raceMember
    && db.prepare('SELECT status FROM grants WHERE id = ?').get(raceMember).status === 'active',
    JSON.stringify(afterOwnerLost));

  // 真实跨进程写锁竞争测试（钉住 S22b）：
  // 子进程先持有 BEGIN IMMEDIATE 写锁（此时 owner 仍是 active，若收口在 BEGIN IMMEDIATE 前做 plan 会读到过期的 active 状态），
  // 主进程启动 closeOwnerRedundantMembers 在 BEGIN IMMEDIATE 上等待写锁；子进程在锁内撤销 owner 并 COMMIT；
  // 主进程取得写锁后在锁内重核必须看到 owner 已撤销，从而保持 member active 并记入 skipped。
  const raceDbPath = join(dir, 'lock-race.db');
  createMinimalOfflineDb(raceDbPath);
  const conn1 = new DatabaseSync(raceDbPath, { timeout: 5000 });
  try {
    const pre = planOwnerRedundantMemberClosure(conn1, 100);
    const targetMemberId = pre.items[0]?.grant_id;
    const holderScript = `
      const { DatabaseSync } = require('node:sqlite');
      const d = new DatabaseSync(process.argv[1], { timeout: 5000 });
      d.exec('BEGIN IMMEDIATE');
      process.stdout.write('LOCKED\\n');
      setTimeout(() => {
        d.prepare("UPDATE grants SET status = 'revoked', updated_at = 200 WHERE principal_id = 'user:o1' AND role = 'owner'").run();
        d.exec('COMMIT');
        d.close();
      }, 250);
    `;
    const child = spawn(process.execPath, ['-e', holderScript, raceDbPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolveReady, rejectReady) => {
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.includes('LOCKED')) resolveReady();
      });
      child.on('error', rejectReady);
      child.on('exit', (code) => { if (!buf.includes('LOCKED')) rejectReady(new Error(`holder exited early: ${code}`)); });
    });
    const childExit = new Promise((resolveExit) => child.on('exit', (code) => resolveExit(code)));
    // 此时子进程仍持写锁且 owner 仍 active；若把 plan 挪到 BEGIN IMMEDIATE 前，会先读到 active 再等锁并误撤 member
    const lockOutcome = closeOwnerRedundantMembers({
      database: conn1,
      dryRun: false,
      batchId: 'lock-race-b1',
      reason: '真实跨进程写锁竞争后锁内重核',
      actor: { by: 'cli', principal: null, owner: true },
      now: 300,
      candidateGrantIds: [targetMemberId],
    });
    const holderCode = await childExit;
    ok('真实写锁竞争：规划与拿锁之间 owner 被撤，锁内重核保持 member active 并记入 skipped',
      holderCode === 0
      && lockOutcome.ok && !lockOutcome.dry_run
      && lockOutcome.closed.length === 0
      && lockOutcome.skipped.length === 1 && lockOutcome.skipped[0].grant_id === targetMemberId
      && conn1.prepare('SELECT status FROM grants WHERE id = ?').get(targetMemberId).status === 'active',
      JSON.stringify({ holderCode, lockOutcome, status: conn1.prepare('SELECT status FROM grants WHERE id = ?').get(targetMemberId).status }));
  } finally {
    conn1.close();
  }

  // ── 4. 离线 CLI 安全边界回归 ──
  const offlineDbPath = join(dir, 'offline-copy.db');
  createMinimalOfflineDb(offlineDbPath);
  const untouchedDataDir = join(dir, 'must-never-be-created-data-dir');
  const isolatedEnv = {
    ...process.env,
    DATA_DIR: untouchedDataDir,
    WM_DB_PATH: join(untouchedDataDir, 'workbench-market.db'),
  };

  const helpRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--help'], { encoding: 'utf8', env: isolatedEnv });
  const noDbRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--dry-run'], { encoding: 'utf8', env: isolatedEnv });
  ok('CLI --help 与缺 --db 均被拒且绝不创建/打开默认 DATA_DIR 运行库',
    helpRun.status === 2 && noDbRun.status === 2 && !existsSync(untouchedDataDir));

  // 运行库文件身份排除（即便没有 -wal/-shm，只要指向 DATA_DIR/workbench-market.db 或其软/硬链接即拒绝）
  const liveDir = mkdtempSync(join(dir, 'live-runtime-'));
  const liveRuntimeDb = join(liveDir, 'workbench-market.db');
  createMinimalOfflineDb(liveRuntimeDb);
  const liveSymlink = join(dir, 'alias-to-runtime.db');
  const liveHardlink = join(dir, 'hardlink-to-runtime.db');
  symlinkSync(liveRuntimeDb, liveSymlink);
  linkSync(liveRuntimeDb, liveHardlink);
  const liveEnv = { ...process.env, DATA_DIR: liveDir, WM_DB_PATH: '' };

  const directLiveRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', liveRuntimeDb, '--dry-run'], { encoding: 'utf8', env: liveEnv });
  const symLiveRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', liveSymlink, '--dry-run'], { encoding: 'utf8', env: liveEnv });
  const hardLiveRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', liveHardlink, '--dry-run'], { encoding: 'utf8', env: liveEnv });
  ok('CLI 按文件身份排除已知运行库（直指 / 软链接 / 硬链接，即使无 WAL 也全拒）',
    directLiveRun.status === 1 && symLiveRun.status === 1 && hardLiveRun.status === 1,
    JSON.stringify({ direct: directLiveRun.status, sym: symLiveRun.status, hard: hardLiveRun.status }));

  // --out 冲突保护（直指输入库 / 软链接别名 / 硬链接别名 / sidecar -wal），且输入库逐字节不变
  const beforeHash = sha256File(offlineDbPath);
  const outSymlink = join(dir, 'out-symlink-to-db.json');
  const outHardlink = join(dir, 'out-hardlink-to-db.json');
  symlinkSync(offlineDbPath, outSymlink);
  linkSync(offlineDbPath, outHardlink);

  const outSameRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run', '--out', offlineDbPath], { encoding: 'utf8', env: isolatedEnv });
  const outSymRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run', '--out', outSymlink], { encoding: 'utf8', env: isolatedEnv });
  const outHardRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run', '--out', outHardlink], { encoding: 'utf8', env: isolatedEnv });
  const outWalRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run', '--out', `${offlineDbPath}-wal`], { encoding: 'utf8', env: isolatedEnv });
  const afterHash = sha256File(offlineDbPath);
  ok('CLI 拒绝 --out 覆盖输入库或其 sidecar（含软/硬链接别名），输入库逐字节保持不变',
    outSameRun.status === 1 && outSymRun.status === 1 && outHardRun.status === 1 && outWalRun.status === 1
    && beforeHash === afterHash && !existsSync(`${offlineDbPath}-wal`),
    JSON.stringify({ same: outSameRun.status, sym: outSymRun.status, hard: outHardRun.status, wal: outWalRun.status, unchanged: beforeHash === afterHash }));

  writeFileSync(`${offlineDbPath}-wal`, 'non-empty-wal');
  const walRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run'], { encoding: 'utf8', env: isolatedEnv });
  ok('CLI 拒绝带非空 -wal 的活动数据库', walRun.status === 1);
  rmSync(`${offlineDbPath}-wal`, { force: true });

  const manifestFile = join(dir, 'manifest.json');
  const dryBeforeHash = sha256File(offlineDbPath);
  // 将副本暂设为只读（0444）验证 --dry-run 真正以 readOnly 打开且不修改副本任何字节（钉住 C7）
  chmodSync(offlineDbPath, 0o444);
  let cliDry;
  try {
    cliDry = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run', '--out', manifestFile], { encoding: 'utf8', env: isolatedEnv });
  } finally {
    chmodSync(offlineDbPath, 0o644);
  }
  const dryJson = JSON.parse(cliDry.stdout);
  ok('CLI 离线干跑以只读打开、副本逐字节不变、原子写出清单且未创建默认 DATA_DIR',
    cliDry.status === 0 && dryJson.dry_run === true && dryJson.manifest.count === 1
    && dryJson.manifest.rollback_plan.reversible === true
    && sha256File(offlineDbPath) === dryBeforeHash
    && JSON.parse(readFileSync(manifestFile, 'utf8')).manifest.count === 1
    && !existsSync(untouchedDataDir));

  const cliApply = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--apply', '--batch', 'cli_b1', '--reason', '离线收口演练'], { encoding: 'utf8', env: isolatedEnv });
  const applyJson = JSON.parse(cliApply.stdout);
  ok('CLI 离线 apply 成功关闭 1 条', cliApply.status === 0 && applyJson.closed.length === 1);

  const cliRollback = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--rollback', '--batch', 'cli_b1', '--reason', '离线回退演练'], { encoding: 'utf8', env: isolatedEnv });
  const rbJson = JSON.parse(cliRollback.stdout);
  ok('CLI 离线 rollback 成功恢复 1 条', cliRollback.status === 0 && rbJson.restored.length === 1);

} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\nowner-member-closure-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
