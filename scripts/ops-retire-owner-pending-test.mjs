#!/usr/bin/env node
/** #1094 生产旧卡保全与停用脚本（scripts/ops/retire-owner-pending-card.mjs）的合成库单测与 CLI 回归。 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  applyRetireOwnerPendingCard,
  dryRunOwnerPendingCard,
  findOwnerPendingCards,
  normalizePathTail,
  rollbackOwnerPendingCard,
} from './ops/retire-owner-pending-card.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const TMP = join('tmp', 'test-retire-owner-pending-' + Date.now().toString(36));
mkdirSync(TMP, { recursive: true });

function seedDb(name) {
  const p = join(TMP, name);
  const db = new DatabaseSync(p);
  db.exec(`
    CREATE TABLE workbenches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'web',
      category TEXT DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      health_path TEXT DEFAULT '',
      last_status TEXT DEFAULT 'unknown',
      auth_config TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE workbench_vars (
      workbench_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'var',
      value TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      owner TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (workbench_id, key)
    );
    CREATE TABLE workbench_var_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workbench_id INTEGER NOT NULL,
      key TEXT NOT NULL,
      action TEXT NOT NULL
    );
  `);
  return { path: p, db };
}

function runCli(args) {
  return spawnSync(process.execPath, ['scripts/ops/retire-owner-pending-card.mjs', ...args], { encoding: 'utf8' });
}

try {
  // 1. 路径规范化与匹配精度
  ok('normalizePathTail 仅精确匹配 /owner-pending（兼容尾斜杠、完整 URL、查询串）',
    normalizePathTail('/owner-pending') === '/owner-pending' &&
    normalizePathTail('/owner-pending/') === '/owner-pending' &&
    normalizePathTail('https://market.synthetic.invalid/owner-pending/?x=1#a') === '/owner-pending' &&
    normalizePathTail('/owner-pendingx') === '/owner-pendingx' &&
    normalizePathTail('/nested/owner-pending') === '/nested/owner-pending',
  );

  // 2. 标准场景：--dry-run → --apply --archive → 幂等复跑 → --rollback
  const s1 = seedDb('std.db');
  const otherId = Number(s1.db.prepare("INSERT INTO workbenches (name, url, enabled, health_path) VALUES ('other', 'http://other.synthetic.invalid/', 1, '/health')").run().lastInsertRowid);
  const boardId = Number(s1.db.prepare("INSERT INTO workbenches (name, url, category, enabled, health_path, auth_config) VALUES ('board', 'https://market.synthetic.invalid/owner-pending', 'governance', 1, '/owner-pending', 'SECRET_AUTH_SHOULD_NOT_EXPORT')").run().lastInsertRowid);
  s1.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value, revision, owner, updated_by) VALUES (?, ?, 'const', ?, 1, 'odoo:synthetic', 'odoo:synthetic')").run(boardId, 'config.owner', JSON.stringify({ owner_login: 'synthetic-owner', writers: ['mcp:board'] }));
  s1.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value, revision, owner, updated_by) VALUES (?, ?, 'const', ?, 2, 'mcp:board', 'mcp:board')").run(boardId, 'item.01', JSON.stringify({ question: 'SENSITIVE_SYNTHETIC_QUESTION' }));
  s1.db.prepare("INSERT INTO workbench_var_audit (workbench_id, key, action) VALUES (?, 'item.01', 'set')").run(boardId);
  s1.db.close();

  const rDry = runCli(['--db', s1.path, '--json']);
  const dryJson = JSON.parse(rDry.stdout);
  ok('--dry-run 退出 0、定位唯一卡片且 stdout 绝不泄露任何变量值或 auth_config',
    rDry.status === 0 &&
    dryJson.mode === 'dry-run' && dryJson.card_id === boardId && dryJson.enabled === 1 && dryJson.needs_disable === true && dryJson.vars_count === 2 &&
    !rDry.stdout.includes('SENSITIVE_SYNTHETIC_QUESTION') &&
    !rDry.stdout.includes('SECRET_AUTH_SHOULD_NOT_EXPORT'),
    rDry.stdout,
  );
  {
    const chk = new DatabaseSync(s1.path, { readOnly: true });
    ok('--dry-run 保持数据库零修改（enabled 仍为 1）', chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(boardId).enabled === 1);
    chk.close();
  }

  // 缺 --archive 必须以用法错误 rc=2 拒绝，不碰库
  const rNoArch = runCli(['--db', s1.path, '--apply']);
  ok('--apply 未指定 --archive 拒绝（退出码 2）', rNoArch.status === 2, `status=${rNoArch.status}`);

  const archPath = join(TMP, 'private', 'owner-pending-archive.json');
  const rApply = runCli(['--db', s1.path, '--apply', '--archive', archPath, '--json']);
  const applyJson = JSON.parse(rApply.stdout);
  const archBytes = readFileSync(archPath);
  const archSha = createHash('sha256').update(archBytes).digest('hex');
  const shaFile = readFileSync(`${archPath}.sha256`, 'utf8').trim();
  const archObj = JSON.parse(archBytes.toString('utf8'));
  ok('--apply 导出全部变量 + 伴生 .sha256 且回读一致、权限 0600、不导出 auth_config、stdout 零敏感内容',
    rApply.status === 0 &&
    applyJson.mode === 'apply' && applyJson.card_id === boardId && applyJson.previous_enabled === 1 && applyJson.enabled === 0 &&
    applyJson.vars_count === 2 && applyJson.readback_verified === true && applyJson.archive_sha256 === archSha &&
    shaFile === `${archSha}  owner-pending-archive.json` &&
    (statSync(archPath).mode & 0o777) === 0o600 &&
    archObj.vars_count === 2 && archObj.vars.length === 2 && !('auth_config' in archObj.card) &&
    !rApply.stdout.includes('SENSITIVE_SYNTHETIC_QUESTION') &&
    !rApply.stdout.includes('SECRET_AUTH_SHOULD_NOT_EXPORT'),
    `${rApply.status} ${rApply.stdout}`,
  );
  {
    const chk = new DatabaseSync(s1.path, { readOnly: true });
    const row = chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(boardId);
    const otherRow = chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(otherId);
    const varCount = chk.prepare('SELECT COUNT(*) AS n FROM workbench_vars WHERE workbench_id = ?').get(boardId).n;
    const auditCount = chk.prepare('SELECT COUNT(*) AS n FROM workbench_var_audit WHERE workbench_id = ?').get(boardId).n;
    ok('--apply 仅停用目标卡（enabled=0），不删卡片、不删变量、不删审计、不动其他台',
      row?.enabled === 0 && otherRow?.enabled === 1 && varCount === 2 && auditCount === 1,
      JSON.stringify({ row, otherRow, varCount, auditCount }),
    );
    chk.close();
  }

  // 已存在归档不加 --force 拒绝覆盖
  const rNoForce = runCli(['--db', s1.path, '--apply', '--archive', archPath]);
  ok('归档已存在且未传 --force 时拒绝覆盖（退出码 1）', rNoForce.status === 1 && rNoForce.stderr.includes('拒绝覆盖'), `${rNoForce.status} ${rNoForce.stderr}`);

  // 幂等复跑（--force）
  const rIdem = runCli(['--db', s1.path, '--apply', '--archive', archPath, '--force', '--json']);
  const idemJson = JSON.parse(rIdem.stdout);
  ok('已停用卡片加 --force 可幂等复跑（already_disabled=true）', rIdem.status === 0 && idemJson.already_disabled === true && idemJson.enabled === 0, rIdem.stdout);

  // --rollback 恢复启用且保留变量
  const rBack = runCli(['--db', s1.path, '--rollback', '--json']);
  const backJson = JSON.parse(rBack.stdout);
  {
    const chk = new DatabaseSync(s1.path, { readOnly: true });
    const row = chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(boardId);
    const varCount = chk.prepare('SELECT COUNT(*) AS n FROM workbench_vars WHERE workbench_id = ?').get(boardId).n;
    ok('--rollback 恢复 enabled=1 且变量完好',
      rBack.status === 0 && backJson.previous_enabled === 0 && backJson.enabled === 1 && row?.enabled === 1 && varCount === 2,
      rBack.stdout,
    );
    chk.close();
  }

  // 3. 回读 sha256 不一致时必须中止且不修改数据库（M-readback 保护）
  {
    const db = new DatabaseSync(s1.path);
    const corruptArch = join(TMP, 'corrupt-check.json');
    let threw = false;
    try {
      applyRetireOwnerPendingCard(db, {
        archivePath: corruptArch,
        verifyReadback: () => Buffer.from('CORRUPTED_BYTES', 'utf8'),
      });
    } catch (err) {
      threw = /sha256 不一致/.test(err.message);
    }
    const stillEnabled = db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(boardId).enabled;
    ok('归档回读 sha256 不一致时抛错并中止，数据库 enabled 仍为 1（绝不先停后核）', threw && stillEnabled === 1, `threw=${threw} enabled=${stillEnabled}`);
    db.close();
  }

  // 4. 仅 health_path 指向 /owner-pending 的卡片（对应 12-03 生产反馈）也能精准命中
  const sHp = seedDb('health-path.db');
  const hpId = Number(sHp.db.prepare("INSERT INTO workbenches (name, url, enabled, health_path) VALUES ('legacy-hp', 'https://market.synthetic.invalid', 1, '/owner-pending')").run().lastInsertRowid);
  const dryHp = dryRunOwnerPendingCard(sHp.db);
  ok('url 为根路径但 health_path=/owner-pending 的卡片可被精准定位', dryHp.card_id === hpId && dryHp.enabled === 1, JSON.stringify(dryHp));
  const backHp = rollbackOwnerPendingCard(sHp.db);
  ok('rollbackOwnerPendingCard 对已启用卡幂等', backHp.previous_enabled === 1 && backHp.enabled === 1);
  sHp.db.close();

  // 5. 多张匹配卡（歧义）拒绝执行，除非显式 --card-id；非看板 --card-id 拒绝
  const sAmb = seedDb('ambiguous.db');
  const a1 = Number(sAmb.db.prepare("INSERT INTO workbenches (name, url, enabled) VALUES ('b1', '/owner-pending', 1)").run().lastInsertRowid);
  const a2 = Number(sAmb.db.prepare("INSERT INTO workbenches (name, url, enabled) VALUES ('b2', 'https://m.synthetic.invalid/owner-pending/', 1)").run().lastInsertRowid);
  const nonBoard = Number(sAmb.db.prepare("INSERT INTO workbenches (name, url, enabled) VALUES ('unrelated', 'https://m.synthetic.invalid/other', 1)").run().lastInsertRowid);
  ok('findOwnerPendingCards 仅命中两张看板卡，排除无关卡', findOwnerPendingCards(sAmb.db).map((x) => x.id).join(',') === `${a1},${a2}`);
  sAmb.db.close();
  const rAmb = runCli(['--db', sAmb.path, '--apply', '--archive', join(TMP, 'amb.json')]);
  ok('多张匹配卡未指定 --card-id 时拒绝（rc=1）且不生成归档', rAmb.status === 1 && !existsSync(join(TMP, 'amb.json')), `${rAmb.status} ${rAmb.stderr}`);
  const rWrongId = runCli(['--db', sAmb.path, '--apply', '--card-id', String(nonBoard), '--archive', join(TMP, 'wrong.json')]);
  ok('--card-id 指向非 /owner-pending 卡片时拒绝（rc=1）', rWrongId.status === 1 && !existsSync(join(TMP, 'wrong.json')), `${rWrongId.status} ${rWrongId.stderr}`);

  // 6. 无匹配卡退出码 1
  const sEmpty = seedDb('empty.db');
  sEmpty.db.prepare("INSERT INTO workbenches (name, url, enabled) VALUES ('x', 'https://m.synthetic.invalid/', 1)").run();
  sEmpty.db.close();
  const rMiss = runCli(['--db', sEmpty.path]);
  ok('无 /owner-pending 卡片时退出码 1', rMiss.status === 1 && rMiss.stderr.includes('未找到'), `${rMiss.status} ${rMiss.stderr}`);
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(`\nops-retire-owner-pending-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
