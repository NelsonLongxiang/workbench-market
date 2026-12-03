#!/usr/bin/env node
/**
 * #1093 回归测试：
 *   1. planOwnerRedundantMemberClosure / closeOwnerRedundantMembers / rollbackOwnerRedundantMembers 干跑零写、只认属主、期限覆盖校验、只增可逆回退与幂等；
 *   2. scripts/owner-member-closure.mjs 离线副本 CLI（拒绝缺 --db 与带非空 -wal 文件，端到端 dry-run / apply / rollback）；
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(import.meta.dirname, '..');
const dir = mkdtempSync(join(tmpdir(), 'wm-1093-'));
process.env.DATA_DIR = dir;
process.env.WM_DB_PATH = join(dir, 'market.db');

let pass = 0;
let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}

try {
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
    const id = Number(
      db.prepare(
        "INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_by_principal, created_at, updated_at, source) VALUES (?, ?, ?, ?, ?, 'draft', 'cli', NULL, ?, ?, ?)",
      ).run(principal, role, scope, expiresAt, reason, now, now, source).lastInsertRowid,
    );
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

  // ── 2. 离线 CLI 脚本验证 ──
  const offlineDbPath = join(dir, 'offline-copy.db');
  const offDb = new DatabaseSync(offlineDbPath);
  offDb.exec(`
    CREATE TABLE principals (id TEXT PRIMARY KEY, kind TEXT, display_name TEXT, owner TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE grants (id INTEGER PRIMARY KEY AUTOINCREMENT, principal_id TEXT, role TEXT, scope TEXT, expires_at INTEGER, reason TEXT, status TEXT, created_by TEXT, created_by_principal TEXT, approved_by TEXT, approved_by_principal TEXT, created_at INTEGER, updated_at INTEGER, source TEXT);
    CREATE TABLE grant_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, grant_id INTEGER, event TEXT, from_status TEXT, to_status TEXT, actor TEXT, actor_principal TEXT, reason TEXT, at INTEGER);
  `);
  offDb.prepare("INSERT INTO principals VALUES ('user:o1','person','属主一','','active',1,1)").run();
  offDb.prepare("INSERT INTO grants (principal_id,role,scope,expires_at,reason,status,created_by,created_at,updated_at,source) VALUES ('user:o1','owner','*',NULL,'owner','active','cli',1,1,'manual')").run();
  offDb.prepare("INSERT INTO grants (principal_id,role,scope,expires_at,reason,status,created_by,created_at,updated_at,source) VALUES ('user:o1','member','*',NULL,'迁移：首次见到的人，默认成员','active','system:migration',1,1,'migration')").run();
  offDb.close();

  const noDbRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--dry-run'], { encoding: 'utf8' });
  ok('CLI 拒绝不带 --db 的调用（保护生产库）', noDbRun.status === 2);

  writeFileSync(`${offlineDbPath}-wal`, 'non-empty-wal');
  const walRun = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run'], { encoding: 'utf8' });
  ok('CLI 拒绝带非空 -wal 的活动数据库', walRun.status === 1);
  rmSync(`${offlineDbPath}-wal`, { force: true });

  const manifestFile = join(dir, 'manifest.json');
  const cliDry = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--dry-run', '--out', manifestFile], { encoding: 'utf8' });
  const dryJson = JSON.parse(cliDry.stdout);
  ok('CLI 离线干跑输出清单与回退方案', cliDry.status === 0 && dryJson.dry_run === true && dryJson.manifest.count === 1 && dryJson.manifest.rollback_plan.reversible === true);

  const cliApply = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--apply', '--batch', 'cli-b1', '--reason', '离线收口演练'], { encoding: 'utf8' });
  const applyJson = JSON.parse(cliApply.stdout);
  ok('CLI 离线 apply 成功关闭 1 条', cliApply.status === 0 && applyJson.closed.length === 1);

  const cliRollback = spawnSync(process.execPath, [join(ROOT, 'scripts/owner-member-closure.mjs'), '--db', offlineDbPath, '--rollback', '--batch', 'cli-b1', '--reason', '离线回退演练'], { encoding: 'utf8' });
  const rbJson = JSON.parse(cliRollback.stdout);
  ok('CLI 离线 rollback 成功恢复 1 条', cliRollback.status === 0 && rbJson.restored.length === 1);

} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\nowner-member-closure-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
