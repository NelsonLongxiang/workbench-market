#!/usr/bin/env node
// ci-suite: identity
/** #1094 生产旧卡保全、事务快照校验停用与回执绑定回滚脚本（scripts/ops/retire-owner-pending-card.mjs）的合成库回归。 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  applyRetireOwnerPendingCard,
  dryRunOwnerPendingCard,
  evaluateOwnerPendingCard,
  findOwnerPendingCards,
  normalizeOrigin,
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
const SITE_ORIGIN = 'https://market.synthetic.invalid';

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
  // 1. 来源、类型与路径边界校验
  ok('normalizePathTail 与 normalizeOrigin 边界',
    normalizePathTail('/owner-pending') === '/owner-pending' &&
    normalizePathTail('/owner-pending/') === '/owner-pending' &&
    normalizePathTail(`${SITE_ORIGIN}/owner-pending/?x=1#a`) === '/owner-pending' &&
    normalizePathTail('/owner-pendingx') === '/owner-pendingx' &&
    normalizeOrigin(`${SITE_ORIGIN}/`) === SITE_ORIGIN,
  );
  ok('evaluateOwnerPendingCard 拒绝异源、非 web 类型、缺 origin 的绝对 URL；放行同源与相对路径 web 外部台',
    evaluateOwnerPendingCard({ type: 'web', url: '/owner-pending', health_path: '' }, null).ok === true &&
    evaluateOwnerPendingCard({ type: 'web', url: `${SITE_ORIGIN}/owner-pending`, health_path: '' }, SITE_ORIGIN).ok === true &&
    evaluateOwnerPendingCard({ type: 'web', url: SITE_ORIGIN, health_path: '/owner-pending' }, SITE_ORIGIN).ok === true &&
    evaluateOwnerPendingCard({ type: 'web', url: `${SITE_ORIGIN}/owner-pending`, health_path: '' }, null).reason === 'origin_required' &&
    evaluateOwnerPendingCard({ type: 'web', url: 'https://evil.synthetic.invalid/owner-pending', health_path: '' }, SITE_ORIGIN).reason.startsWith('origin_mismatch:') &&
    evaluateOwnerPendingCard({ type: 'market-app', url: '/owner-pending', health_path: '' }, SITE_ORIGIN).reason === 'type_not_web:market-app' &&
    evaluateOwnerPendingCard({ type: 'sop', url: `${SITE_ORIGIN}/owner-pending`, health_path: '/owner-pending' }, SITE_ORIGIN).reason === 'type_not_web:sop',
  );

  // 2. 异源与非 web 类型同路径卡片在 CLI 预检/停用均被拒且不改库
  const sScope = seedDb('scope.db');
  const foreignId = Number(sScope.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('foreign', 'https://other.synthetic.invalid/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  const appTypeId = Number(sScope.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('app-card', '/owner-pending', 'market-app', 1, '/owner-pending')").run().lastInsertRowid);
  const validId = Number(sScope.db.prepare("INSERT INTO workbenches (name, url, type, category, enabled, health_path, auth_config) VALUES ('board', ?, 'web', 'governance', 1, '/owner-pending', 'SECRET_AUTH_SHOULD_NOT_EXPORT')").run(`${SITE_ORIGIN}/owner-pending`).lastInsertRowid);
  sScope.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value, revision, owner, updated_by) VALUES (?, ?, 'const', ?, 1, 'odoo:synthetic', 'odoo:synthetic')").run(validId, 'config.owner', JSON.stringify({ owner_login: 'synthetic-owner', writers: ['mcp:board'] }));
  sScope.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value, revision, owner, updated_by) VALUES (?, ?, 'const', ?, 2, 'mcp:board', 'mcp:board')").run(validId, 'item.01', JSON.stringify({ question: 'SENSITIVE_SYNTHETIC_QUESTION' }));
  sScope.db.prepare("INSERT INTO workbench_var_audit (workbench_id, key, action) VALUES (?, 'item.01', 'set')").run(validId);
  sScope.db.close();

  const rNoOriginDry = runCli(['--db', sScope.path]);
  ok('存在绝对 URL 卡片但未传 --origin 时预检拒绝（rc=1）', rNoOriginDry.status === 1 && rNoOriginDry.stderr.includes('--origin'), `${rNoOriginDry.status} ${rNoOriginDry.stderr}`);

  const rForeignApply = runCli(['--db', sScope.path, '--apply', '--card-id', String(foreignId), '--origin', SITE_ORIGIN, '--archive', join(TMP, 'foreign.json')]);
  const rAppTypeApply = runCli(['--db', sScope.path, '--apply', '--card-id', String(appTypeId), '--origin', SITE_ORIGIN, '--archive', join(TMP, 'apptype.json')]);
  ok('异源卡片与非 web 类型卡片均被 --apply 拒绝（rc=1）且零落盘零改库',
    rForeignApply.status === 1 && rForeignApply.stderr.includes('origin_mismatch') && !existsSync(join(TMP, 'foreign.json')) &&
    rAppTypeApply.status === 1 && rAppTypeApply.stderr.includes('type_not_web') && !existsSync(join(TMP, 'apptype.json')),
    `${rForeignApply.status}/${rAppTypeApply.status}`,
  );
  {
    const chk = new DatabaseSync(sScope.path, { readOnly: true });
    ok('被拒后的异源与非 web 卡片均保持 enabled=1',
      chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(foreignId).enabled === 1 &&
      chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(appTypeId).enabled === 1,
    );
    chk.close();
  }

  // 3. 标准全链路：--dry-run → --apply --card-id --origin --archive → 拒绝覆写原始保全 → --rollback --card-id --origin --receipt
  const rDry = runCli(['--db', sScope.path, '--origin', SITE_ORIGIN, '--json']);
  const dryJson = JSON.parse(rDry.stdout);
  ok('--dry-run 仅命中同源 web 卡片、退出 0、stdout 零敏感内容且不改库',
    rDry.status === 0 && dryJson.card_id === validId && dryJson.type === 'web' && dryJson.enabled === 1 && dryJson.vars_count === 2 &&
    !rDry.stdout.includes('SENSITIVE_SYNTHETIC_QUESTION') && !rDry.stdout.includes('SECRET_AUTH_SHOULD_NOT_EXPORT'),
    rDry.stdout,
  );
  ok('--apply 缺少 --card-id 或 --archive 均报用法错误（rc=2）',
    runCli(['--db', sScope.path, '--apply', '--origin', SITE_ORIGIN, '--archive', join(TMP, 'x.json')]).status === 2 &&
    runCli(['--db', sScope.path, '--apply', '--card-id', String(validId), '--origin', SITE_ORIGIN]).status === 2,
  );

  const archPath = join(TMP, 'private', 'owner-pending-archive.json');
  const rApply = runCli(['--db', sScope.path, '--apply', '--card-id', String(validId), '--origin', SITE_ORIGIN, '--archive', archPath, '--json']);
  const applyJson = JSON.parse(rApply.stdout);
  const archBytes = readFileSync(archPath);
  const archSha = createHash('sha256').update(archBytes).digest('hex');
  const shaFile = readFileSync(`${archPath}.sha256`, 'utf8').trim();
  const receiptPath = `${archPath}.receipt.json`;
  const receiptObj = JSON.parse(readFileSync(receiptPath, 'utf8'));
  const archObj = JSON.parse(archBytes.toString('utf8'));
  ok('--apply 导出全部变量 + .sha256 + 不可覆盖操作回执（0600），不含 auth_config，stdout 零敏感信息',
    rApply.status === 0 &&
    applyJson.mode === 'apply' && applyJson.card_id === validId && applyJson.previous_enabled === 1 && applyJson.enabled === 0 &&
    applyJson.updated_rows === 1 && applyJson.sha256_verified === true && applyJson.readback_verified === true &&
    applyJson.archive_sha256 === archSha && shaFile === `${archSha}  owner-pending-archive.json` &&
    (statSync(archPath).mode & 0o777) === 0o600 && (statSync(receiptPath).mode & 0o777) === 0o600 &&
    receiptObj.operation_id === applyJson.operation_id && receiptObj.previous_enabled === 1 && receiptObj.updated_rows === 1 &&
    archObj.vars_count === 2 && !('auth_config' in archObj.card) &&
    !rApply.stdout.includes('SENSITIVE_SYNTHETIC_QUESTION') && !rApply.stdout.includes('SECRET_AUTH_SHOULD_NOT_EXPORT'),
    `${rApply.status} ${rApply.stdout} ${rApply.stderr}`,
  );
  {
    const chk = new DatabaseSync(sScope.path, { readOnly: true });
    ok('--apply 仅停用目标卡（enabled=0），不删卡片、不删变量、不删审计、不动其他卡',
      chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(validId).enabled === 0 &&
      chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(foreignId).enabled === 1 &&
      chk.prepare('SELECT COUNT(*) AS n FROM workbench_vars WHERE workbench_id = ?').get(validId).n === 2 &&
      chk.prepare('SELECT COUNT(*) AS n FROM workbench_var_audit WHERE workbench_id = ?').get(validId).n === 1,
    );
    chk.close();
  }

  // 严禁覆盖原始保全（即使传不存在的参数 --force 也报用法错误，绝不覆写）
  const rOverwrite = runCli(['--db', sScope.path, '--apply', '--card-id', String(validId), '--origin', SITE_ORIGIN, '--archive', archPath]);
  const rForceRejected = runCli(['--db', sScope.path, '--apply', '--card-id', String(validId), '--origin', SITE_ORIGIN, '--archive', archPath, '--force']);
  ok('原始保全与回执不可被覆盖（rc=1），且不提供 --force 覆盖旁路（rc=2）',
    rOverwrite.status === 1 && rOverwrite.stderr.includes('严禁覆盖') && rForceRejected.status === 2,
    `${rOverwrite.status}/${rForceRejected.status}`,
  );

  // 4. 归档回读失败（正文或伴生 .sha256）、归档后数据变化、条件更新 changes=0 均不得报停用成功且保持库不变
  const sGuard = seedDb('guard.db');
  const gId = Number(sGuard.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('g', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  sGuard.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value) VALUES (?, 'item.01', 'const', '{\"q\":1}')").run(gId);

  let errArchiveRb = '';
  try {
    applyRetireOwnerPendingCard(sGuard.db, {
      cardId: gId,
      archivePath: join(TMP, 'bad-archive-rb.json'),
      verifyArchiveReadback: () => Buffer.from('CORRUPT_ARCHIVE', 'utf8'),
    });
  } catch (e) { errArchiveRb = e.message; }
  ok('归档正文回读 sha256 不一致时抛错中止，enabled 仍为 1 且不写回执',
    errArchiveRb.includes('归档正文回读 sha256 不一致') &&
    sGuard.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(gId).enabled === 1 &&
    !existsSync(join(TMP, 'bad-archive-rb.json.receipt.json')),
    errArchiveRb,
  );

  let errShaRb = '';
  try {
    applyRetireOwnerPendingCard(sGuard.db, {
      cardId: gId,
      archivePath: join(TMP, 'bad-sha-rb.json'),
      verifyShaReadback: () => '0'.repeat(64) + '  bad-sha-rb.json\n',
    });
  } catch (e) { errShaRb = e.message; }
  ok('伴生 .sha256 摘要回读不一致时抛错中止，enabled 仍为 1 且不写回执',
    errShaRb.includes('伴生摘要文件回读不一致') &&
    sGuard.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(gId).enabled === 1 &&
    !existsSync(join(TMP, 'bad-sha-rb.json.receipt.json')),
    errShaRb,
  );

  let errDrifted = '';
  try {
    applyRetireOwnerPendingCard(sGuard.db, {
      cardId: gId,
      archivePath: join(TMP, 'drifted.json'),
      beforeTxCommit: () => {
        sGuard.db.prepare("UPDATE workbench_vars SET value = '{\"q\":2}' WHERE workbench_id = ? AND key = 'item.01'").run(gId);
      },
    });
  } catch (e) { errDrifted = e.message; }
  ok('归档后事务内变量发生变化时拒绝停用并回滚，enabled 仍为 1 且不写回执',
    errDrifted.includes('快照不再一致') &&
    sGuard.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(gId).enabled === 1 &&
    !existsSync(join(TMP, 'drifted.json.receipt.json')),
    errDrifted,
  );

  let errZeroRows = '';
  try {
    applyRetireOwnerPendingCard(sGuard.db, {
      cardId: gId,
      archivePath: join(TMP, 'zero-rows.json'),
      runUpdate: () => ({ changes: 0 }),
    });
  } catch (e) { errZeroRows = e.message; }
  ok('条件更新未命中行（changes=0）时抛错回滚且绝不报停用成功、不写回执',
    errZeroRows.includes('未命中目标行') &&
    sGuard.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(gId).enabled === 1 &&
    !existsSync(join(TMP, 'zero-rows.json.receipt.json')),
    errZeroRows,
  );
  sGuard.db.close();

  // 5. 回滚必须绑定成功操作回执，按原启用态恢复；原本已停用/无回执/后续状态变化均拒绝启用
  ok('--rollback 缺 --receipt 报用法错误（rc=2）', runCli(['--db', sScope.path, '--rollback', '--card-id', String(validId), '--origin', SITE_ORIGIN]).status === 2);

  // 5a) 原本已停用的卡片：apply 记 previous_enabled=0 / updated_rows=0，随后 rollback 必须拒绝自动启用
  const sPreOff = seedDb('pre-disabled.db');
  const offId = Number(sPreOff.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('pre-off', '/owner-pending', 'web', 0, '/owner-pending')").run().lastInsertRowid);
  const preOffArch = join(TMP, 'pre-off-archive.json');
  const resPreOff = applyRetireOwnerPendingCard(sPreOff.db, { cardId: offId, archivePath: preOffArch });
  let errPreOffBack = '';
  try { rollbackOwnerPendingCard(sPreOff.db, { cardId: offId, receiptPath: resPreOff.receipt_path }); }
  catch (e) { errPreOffBack = e.message; }
  ok('原本已停用的卡片：apply 记 updated_rows=0，rollback 拒绝自动启用且 enabled 仍为 0',
    resPreOff.already_disabled === true && resPreOff.updated_rows === 0 &&
    errPreOffBack.includes('拒绝自动启用') &&
    sPreOff.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(offId).enabled === 0,
    `${JSON.stringify(resPreOff)} ${errPreOffBack}`,
  );
  sPreOff.db.close();

  // 5b) 停用后若卡片被改动，rollback 必须拒绝自动启用
  const sPostMut = seedDb('post-mut.db');
  const pmId = Number(sPostMut.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('pm', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  const pmArch = join(TMP, 'pm-archive.json');
  const resPm = applyRetireOwnerPendingCard(sPostMut.db, { cardId: pmId, archivePath: pmArch });
  sPostMut.db.prepare("UPDATE workbenches SET updated_at = '2099-01-01 00:00:00' WHERE id = ?").run(pmId);
  let errPostMut = '';
  try { rollbackOwnerPendingCard(sPostMut.db, { cardId: pmId, receiptPath: resPm.receipt_path }); }
  catch (e) { errPostMut = e.message; }
  ok('停用后卡片状态再被修改时，rollback 拒绝自动启用且 enabled 仍为 0',
    errPostMut.includes('updated_at 已变') &&
    sPostMut.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(pmId).enabled === 0,
    errPostMut,
  );
  sPostMut.db.close();

  // 5c) 正常凭有效回执回滚：恢复 enabled=1，变量完好
  const rBack = runCli(['--db', sScope.path, '--rollback', '--card-id', String(validId), '--origin', SITE_ORIGIN, '--receipt', receiptPath, '--json']);
  const backJson = JSON.parse(rBack.stdout);
  {
    const chk = new DatabaseSync(sScope.path, { readOnly: true });
    ok('凭有效操作回执回滚成功恢复 previous_enabled=1 且变量完好',
      rBack.status === 0 && backJson.operation_id === applyJson.operation_id && backJson.restored_enabled === 1 && backJson.updated_rows === 1 &&
      chk.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(validId).enabled === 1 &&
      chk.prepare('SELECT COUNT(*) AS n FROM workbench_vars WHERE workbench_id = ?').get(validId).n === 2,
      `${rBack.status} ${rBack.stdout} ${rBack.stderr}`,
    );
    chk.close();
  }

  // 5d) 同回执重复回滚（当前已非停用态）拒绝
  const rBackAgain = runCli(['--db', sScope.path, '--rollback', '--card-id', String(validId), '--origin', SITE_ORIGIN, '--receipt', receiptPath]);
  ok('已恢复启用后再次用同回执回滚被拒绝（rc=1）', rBackAgain.status === 1 && rBackAgain.stderr.includes('已非停用态'), `${rBackAgain.status} ${rBackAgain.stderr}`);

  // 6. 仅 health_path=/owner-pending 的同源 web 卡仍被兼容定位
  const sHp = seedDb('health-path.db');
  const hpId = Number(sHp.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('legacy-hp', ?, 'web', 1, '/owner-pending')").run(SITE_ORIGIN).lastInsertRowid);
  const dryHp = dryRunOwnerPendingCard(sHp.db, { origin: SITE_ORIGIN });
  ok('兼容场景：url 为本站根路径但 health_path=/owner-pending 的 web 卡仍精准命中', dryHp.card_id === hpId && findOwnerPendingCards(sHp.db, { origin: SITE_ORIGIN }).length === 1);
  sHp.db.close();

  // 7. 摘要被篡改时拒绝回滚
  const sTamp = seedDb('tamper.db');
  const tId = Number(sTamp.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('t', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  const tArch = join(TMP, 't-archive.json');
  const resT = applyRetireOwnerPendingCard(sTamp.db, { cardId: tId, archivePath: tArch });
  writeFileSync(`${tArch}.sha256`, 'f'.repeat(64) + '  t-archive.json\n');
  let errTamp = '';
  try { rollbackOwnerPendingCard(sTamp.db, { cardId: tId, receiptPath: resT.receipt_path }); }
  catch (e) { errTamp = e.message; }
  ok('原始归档伴生 .sha256 遭篡改时拒绝回滚且 enabled 仍为 0',
    errTamp.includes('摘要校验不通过') &&
    sTamp.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(tId).enabled === 0,
    errTamp,
  );
  sTamp.db.close();

  // 8. 必改1：COMMIT 后最终回执升级失败（如 EISDIR / 进程中断）仍保留 pending-commit 回执，报错给可执行回滚命令且凭其可成功回滚
  const sPostFail = seedDb('post-commit-receipt-fail.db');
  const pfId = Number(sPostFail.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('pf', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  sPostFail.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value) VALUES (?, 'item.pf', 'const', '{\"ok\":true}')").run(pfId);
  const pfArch = resolve(join(TMP, 'pf-archive.json'));
  const pfReceipt = `${pfArch}.receipt.json`;
  let errPf = '';
  try {
    applyRetireOwnerPendingCard(sPostFail.db, {
      cardId: pfId,
      archivePath: pfArch,
      finalizeReceipt: () => {
        const e = new Error('EISDIR: simulated post-commit receipt finalize failure');
        e.code = 'EISDIR';
        throw e;
      },
    });
  } catch (e) { errPf = e.message; }
  const pendingObj = JSON.parse(readFileSync(pfReceipt, 'utf8'));
  const journalBeforeRb = sPostFail.db.prepare('SELECT operation_id, card_id, after_enabled, rolled_back_at FROM ops_retire_journal WHERE operation_id = ?').get(pendingObj.operation_id);
  const rbPending = rollbackOwnerPendingCard(sPostFail.db, { cardId: pfId, receiptPath: pfReceipt });
  const journalAfterRb = sPostFail.db.prepare('SELECT rolled_back_at FROM ops_retire_journal WHERE operation_id = ?').get(pendingObj.operation_id);
  ok('COMMIT 后最终回执升级失败：保留 pending-commit 回执并同事务落盘提交证据，凭该回执成功恢复 enabled=1 并记回滚时间',
    errPf.includes('最终回执升级失败') && errPf.includes(`--rollback --card-id ${pfId} --receipt ${pfReceipt}`) &&
    pendingObj.status === 'pending-commit' && pendingObj.previous_enabled === 1 &&
    journalBeforeRb?.operation_id === pendingObj.operation_id && Number(journalBeforeRb?.card_id) === pfId && journalBeforeRb?.rolled_back_at === null &&
    rbPending.receipt_status === 'pending-commit' && rbPending.restored_enabled === 1 && rbPending.updated_rows === 1 &&
    Boolean(journalAfterRb?.rolled_back_at) &&
    sPostFail.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(pfId).enabled === 1,
    `${errPf} / ${JSON.stringify(rbPending)}`,
  );
  sPostFail.db.close();

  // 8b. 必改（提交归属证据反例，node-a 复现路径）：写事务提交前进程崩溃留下 pending-commit 回执，之后他人正当停用该卡；
  // 凭崩溃残留的 pending-commit 回执调用回滚必须报「待对账」并拒绝启用，保持他人的停用态与 updated_at 原样不动！
  const sCrash = seedDb('crash-uncommitted-then-other-disable.db');
  const crashId = Number(
    sCrash.db.prepare(
      "INSERT INTO workbenches (name, url, type, enabled, health_path, updated_at) VALUES ('crash-card', '/owner-pending', 'web', 1, '/owner-pending', '2026-01-01 00:00:00')",
    ).run().lastInsertRowid,
  );
  sCrash.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value) VALUES (?, 'item.c', 'const', '{\"v\":1}')").run(crashId);
  sCrash.db.close();

  const crashArch = resolve(join(TMP, 'crash-archive.json'));
  const crashReceipt = `${crashArch}.receipt.json`;
  const crashRunner = [
    `import { DatabaseSync } from 'node:sqlite';`,
    `import { applyRetireOwnerPendingCard } from ${JSON.stringify(resolve('scripts/ops/retire-owner-pending-card.mjs'))};`,
    `const db = new DatabaseSync(${JSON.stringify(sCrash.path)});`,
    `applyRetireOwnerPendingCard(db, { cardId: ${crashId}, archivePath: ${JSON.stringify(crashArch)}, beforeTxCommit: () => process.exit(9) });`,
  ].join('\n');
  const crashChild = spawnSync(process.execPath, ['--input-type=module', '-e', crashRunner], { encoding: 'utf8' });
  const crashDb = new DatabaseSync(sCrash.path);
  const afterCrashRow = crashDb.prepare('SELECT enabled, updated_at FROM workbenches WHERE id = ?').get(crashId);
  // 他人随后正当停用该卡
  crashDb.prepare("UPDATE workbenches SET enabled = 0, updated_at = '2026-06-01 00:00:00' WHERE id = ?").run(crashId);
  let errCrashRb = '';
  try { rollbackOwnerPendingCard(crashDb, { cardId: crashId, receiptPath: crashReceipt }); }
  catch (e) { errCrashRb = e.message; }
  const afterRefusedRb = crashDb.prepare('SELECT enabled, updated_at FROM workbenches WHERE id = ?').get(crashId);
  ok('未提交崩溃遗留 pending-commit 回执 + 后续他人正当停用：回滚报「待对账」拒绝启用，保留他人停用态与 updated_at',
    crashChild.status === 9 &&
    existsSync(crashReceipt) &&
    Number(afterCrashRow.enabled) === 1 &&
    errCrashRb.includes('待对账') &&
    Number(afterRefusedRb.enabled) === 0 &&
    String(afterRefusedRb.updated_at) === '2026-06-01 00:00:00',
    `exit=${crashChild.status} err=${errCrashRb} after=${JSON.stringify(afterRefusedRb)}`,
  );
  crashDb.close();

  // 8c. 已提交但回执未升级后，若卡片在停用后又被他人修改 updated_at，凭 pending-commit 回执回滚必须拒绝启用
  const sPostMutPending = seedDb('post-commit-pending-mutated.db');
  const pmpId = Number(sPostMutPending.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('pmp', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  const pmpArch = resolve(join(TMP, 'pmp-archive.json'));
  const pmpReceipt = `${pmpArch}.receipt.json`;
  try {
    applyRetireOwnerPendingCard(sPostMutPending.db, {
      cardId: pmpId,
      archivePath: pmpArch,
      finalizeReceipt: () => { throw new Error('simulated finalize fail'); },
    });
  } catch { /* expected */ }
  sPostMutPending.db.prepare("UPDATE workbenches SET updated_at = '2099-01-01 00:00:00' WHERE id = ?").run(pmpId);
  let errPmpRb = '';
  try { rollbackOwnerPendingCard(sPostMutPending.db, { cardId: pmpId, receiptPath: pmpReceipt }); }
  catch (e) { errPmpRb = e.message; }
  ok('已提交但回执未升级后卡片 updated_at 被再改时，pending-commit 回滚拒绝自动启用且 enabled 仍为 0',
    errPmpRb.includes('updated_at 已变') &&
    sPostMutPending.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(pmpId).enabled === 0,
    errPmpRb,
  );
  sPostMutPending.db.close();

  // 9. 必改2：并发竞争写同一保全路径时，linkSync 原子不可覆盖拒绝二次写入并原样保留首份原件
  const sRace = seedDb('race-no-overwrite.db');
  const rId = Number(sRace.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('race', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  const raceArch = join(TMP, 'race-archive.json');
  const FIRST_ORIGINAL = '{"schema":"first-winner-original"}\n';
  let errRace = '';
  try {
    applyRetireOwnerPendingCard(sRace.db, {
      cardId: rId,
      archivePath: raceArch,
      beforeArchivePublish: ({ absArchive }) => {
        // 模拟通过入口 existsSync 预检后，另一并发进程抢先落盘首份原件
        writeFileSync(absArchive, FIRST_ORIGINAL, { mode: 0o600 });
      },
    });
  } catch (e) { errRace = e.message; }
  ok('同路径并发竞争时 linkSync 拒覆写（EEXIST），保留首份原件字节且数据库保持 enabled=1',
    errRace.includes('严禁覆盖') &&
    readFileSync(raceArch, 'utf8') === FIRST_ORIGINAL &&
    !existsSync(`${raceArch}.receipt.json`) &&
    sRace.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(rId).enabled === 1,
    errRace,
  );
  sRace.db.close();

  // 10. 变异补缺 N14（停用后变量被改，回滚拒）与 N15（拿 A 卡回执配 B 卡 --card-id，回滚拒）
  const sN1415 = seedDb('n14-n15.db');
  const cardA = Number(sN1415.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('cardA', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
  const cardB = Number(sN1415.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('cardB', '/owner-pending', 'web', 0, '/owner-pending')").run().lastInsertRowid);
  sN1415.db.prepare("INSERT INTO workbench_vars (workbench_id, key, kind, value) VALUES (?, 'k1', 'const', 'v1')").run(cardA);
  const resA = applyRetireOwnerPendingCard(sN1415.db, { cardId: cardA, archivePath: join(TMP, 'cardA-archive.json') });

  let errCrossCard = '';
  try { rollbackOwnerPendingCard(sN1415.db, { cardId: cardB, receiptPath: resA.receipt_path }); }
  catch (e) { errCrossCard = e.message; }
  ok('N15：拿 A 卡回执配 B 卡 --card-id 回滚被拒，B 卡保持 enabled=0',
    errCrossCard.includes('与 --card-id 不匹配') &&
    sN1415.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(cardB).enabled === 0,
    errCrossCard,
  );

  sN1415.db.prepare("UPDATE workbench_vars SET value = 'v2-mutated' WHERE workbench_id = ? AND key = 'k1'").run(cardA);
  let errVarMut = '';
  try { rollbackOwnerPendingCard(sN1415.db, { cardId: cardA, receiptPath: resA.receipt_path }); }
  catch (e) { errVarMut = e.message; }
  ok('N14：停用后变量内容被修改时回滚被拒，A 卡保持 enabled=0',
    errVarMut.includes('变量在停用后发生变化') &&
    sN1415.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(cardA).enabled === 0,
    errVarMut,
  );
  sN1415.db.close();

  // 11. 补齐 node-a 建议的 4 组变异防线反例（N19 / N22 / N23 / N24 / N25）
  // N19：已回滚过的 operation_id 即使卡片随后再次被停用（enabled=0），rolled_back_at 防重放仍拒重复回滚
  {
    const sN19 = seedDb('n19.db');
    const cId = Number(sN19.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('cardN19', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
    const res = applyRetireOwnerPendingCard(sN19.db, { cardId: cId, archivePath: join(TMP, 'n19-archive.json') });
    const recObj = JSON.parse(readFileSync(res.receipt_path, 'utf8'));
    rollbackOwnerPendingCard(sN19.db, { cardId: cId, receiptPath: res.receipt_path });
    // 模拟卡片随后又被停用为 enabled=0 且 updated_at 仍碰巧一致：rolled_back_at 必须直接拦下重放
    sN19.db.prepare('UPDATE workbenches SET enabled = 0, updated_at = ? WHERE id = ?').run(recObj.after_updated_at, cId);
    let errReplay = '';
    try { rollbackOwnerPendingCard(sN19.db, { cardId: cId, receiptPath: res.receipt_path }); }
    catch (e) { errReplay = e.message; }
    ok('N19：rolled_back_at 非空时拒绝同一回执重复回滚，卡片保持 enabled=0',
      errReplay.includes('已执行过回滚') &&
      sN19.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(cId).enabled === 0,
      errReplay,
    );
    sN19.db.close();
  }

  // N22：committed 路径下，库内 ops_retire_journal 的 after_updated_at 与回执不一致时报「待对账」拒回滚
  {
    const sN22 = seedDb('n22.db');
    const cId = Number(sN22.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('cardN22', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
    const res = applyRetireOwnerPendingCard(sN22.db, { cardId: cId, archivePath: join(TMP, 'n22-archive.json') });
    sN22.db.prepare("UPDATE ops_retire_journal SET after_updated_at = '2026-01-01 00:00:00' WHERE operation_id = ?").run(res.operation_id);
    let errMismatch = '';
    try { rollbackOwnerPendingCard(sN22.db, { cardId: cId, receiptPath: res.receipt_path }); }
    catch (e) { errMismatch = e.message; }
    ok('N22：committed 路径库内日志 after_updated_at 与回执不一致时报待对账拒回滚',
      errMismatch.includes('待对账') &&
      sN22.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(cId).enabled === 0,
      errMismatch,
    );
    sN22.db.close();
  }

  // N23 / N24 / N25：pending-commit 路径下，卡片身份字段改动、journal.before_updated_at 不符、journal.archive_sha256 不符均拒回滚
  {
    const sPend = seedDb('n23-n25.db');
    const cId = Number(sPend.db.prepare("INSERT INTO workbenches (name, url, type, enabled, health_path) VALUES ('cardPend', '/owner-pending', 'web', 1, '/owner-pending')").run().lastInsertRowid);
    const archPath = join(TMP, 'pend-n23-25-archive.json');
    const recPath = `${archPath}.receipt.json`;
    let caughtFinalize = false;
    try {
      applyRetireOwnerPendingCard(sPend.db, {
        cardId: cId,
        archivePath: archPath,
        finalizeReceipt: () => { throw new Error('simulate finalize interrupt'); },
      });
    } catch { caughtFinalize = true; }
    const origJournal = sPend.db.prepare('SELECT * FROM ops_retire_journal WHERE card_id = ?').get(cId);

    // N24: journal.before_updated_at 与回执不一致 -> 待对账
    sPend.db.prepare("UPDATE ops_retire_journal SET before_updated_at = '2020-01-01 00:00:00' WHERE operation_id = ?").run(origJournal.operation_id);
    let errN24 = '';
    try { rollbackOwnerPendingCard(sPend.db, { cardId: cId, receiptPath: recPath }); } catch (e) { errN24 = e.message; }
    sPend.db.prepare('UPDATE ops_retire_journal SET before_updated_at = ? WHERE operation_id = ?').run(origJournal.before_updated_at, origJournal.operation_id);

    // N25: journal.archive_sha256 与回执不一致 -> 待对账
    sPend.db.prepare("UPDATE ops_retire_journal SET archive_sha256 = ? WHERE operation_id = ?").run('0'.repeat(64), origJournal.operation_id);
    let errN25 = '';
    try { rollbackOwnerPendingCard(sPend.db, { cardId: cId, receiptPath: recPath }); } catch (e) { errN25 = e.message; }
    sPend.db.prepare('UPDATE ops_retire_journal SET archive_sha256 = ? WHERE operation_id = ?').run(origJournal.archive_sha256, origJournal.operation_id);

    // N23: 卡片身份字段（name）在停用后被改动（即使 updated_at 未变）-> 拒回滚
    sPend.db.prepare("UPDATE workbenches SET name = 'cardPendRenamed' WHERE id = ?").run(cId);
    let errN23 = '';
    try { rollbackOwnerPendingCard(sPend.db, { cardId: cId, receiptPath: recPath }); } catch (e) { errN23 = e.message; }

    ok('N23/N24/N25：pending-commit 路径下身份字段被改、before_updated_at 或 archive_sha256 不符均拒回滚',
      caughtFinalize &&
      errN24.includes('待对账') &&
      errN25.includes('待对账') &&
      errN23.includes('非预期字段修改') &&
      sPend.db.prepare('SELECT enabled FROM workbenches WHERE id = ?').get(cId).enabled === 0,
      JSON.stringify({ errN24, errN25, errN23 }),
    );
    sPend.db.close();
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log(`\nops-retire-owner-pending-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
