#!/usr/bin/env node
/**
 * #1094 退役待属主看板（/owner-pending）外部台卡片的线上收尾脚本：
 *   1. 默认只读预检（--dry-run）：只读打开库，定位唯一一张 /owner-pending 卡片，报卡片 id、启用态与变量条数（不输出变量内容）。
 *   2. 执行收尾（--apply --archive <文件>）：先把卡片元数据（不含 auth_config）与 workbench_vars 全部原样导出成 JSON（0600），
 *      写伴生 .sha256 文件，回读磁盘文件复算 sha256 校验一致后，再将卡片停用（enabled=0，不删卡片、不删变量、不删审计）。
 *      归档或回读校验失败时不碰库。
 *   3. 回滚（--rollback）：将该卡片重新启用（enabled=1），变量原样保留。
 *
 * 用法：
 *   node scripts/ops/retire-owner-pending-card.mjs --db <库文件> [--json]
 *   node scripts/ops/retire-owner-pending-card.mjs --db <库文件> --apply --archive <私有归档.json> [--force] [--json]
 *   node scripts/ops/retire-owner-pending-card.mjs --db <库文件> --rollback [--json]
 *   不带 --db 时读 DATA_DIR/workbench-market.db
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export class UsageError extends Error {}

export function normalizePathTail(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  let path = s;
  if (/^https?:\/\//i.test(s)) {
    try { path = new URL(s).pathname; } catch { return ''; }
  }
  return path.split(/[?#]/)[0].replace(/\/+$/, '');
}

export function isOwnerPendingCard(row) {
  return normalizePathTail(row?.url) === '/owner-pending' || normalizePathTail(row?.health_path) === '/owner-pending';
}

export function parseArgs(argv) {
  const out = { db: '', mode: 'dry-run', archive: '', force: false, json: false, cardId: null };
  let modeCount = 0;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--force') out.force = true;
    else if (a === '--dry-run') { out.mode = 'dry-run'; modeCount++; }
    else if (a === '--apply') { out.mode = 'apply'; modeCount++; }
    else if (a === '--rollback') { out.mode = 'rollback'; modeCount++; }
    else if (a === '--db') {
      if (i + 1 >= argv.length) throw new UsageError('--db 后面要跟库文件路径');
      out.db = argv[++i];
    } else if (a.startsWith('--db=')) out.db = a.slice(5);
    else if (a === '--archive') {
      if (i + 1 >= argv.length) throw new UsageError('--archive 后面要跟归档文件路径');
      out.archive = argv[++i];
    } else if (a.startsWith('--archive=')) out.archive = a.slice(10);
    else if (a === '--card-id') {
      if (i + 1 >= argv.length) throw new UsageError('--card-id 后面要跟正整数卡片 id');
      const v = argv[++i];
      if (!/^[1-9]\d{0,9}$/.test(v)) throw new UsageError('--card-id 必须是正整数');
      out.cardId = Number(v);
    } else if (a.startsWith('--card-id=')) {
      const v = a.slice(10);
      if (!/^[1-9]\d{0,9}$/.test(v)) throw new UsageError('--card-id 必须是正整数');
      out.cardId = Number(v);
    } else {
      throw new UsageError(`不认识的参数：${a}`);
    }
  }
  if (modeCount > 1) throw new UsageError('--dry-run / --apply / --rollback 一次只能指定一个');
  if (out.mode === 'apply' && !out.archive.trim()) throw new UsageError('--apply 必须同时指定 --archive <私有归档.json>（先保全再停用）');
  if (out.mode !== 'apply' && out.archive.trim()) throw new UsageError('--archive 只与 --apply 同用');
  return out;
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export function findOwnerPendingCards(db, cardId = null) {
  if (!hasTable(db, 'workbenches')) return [];
  const cols = 'id, name, url, type, category, enabled, health_path, last_status, created_at, updated_at';
  const rows = cardId !== null
    ? db.prepare(`SELECT ${cols} FROM workbenches WHERE id = ?`).all(cardId)
    : db.prepare(`SELECT ${cols} FROM workbenches ORDER BY id ASC`).all();
  return rows.filter(isOwnerPendingCard);
}

function resolveUniqueCard(db, cardId = null) {
  const matches = findOwnerPendingCards(db, cardId);
  if (matches.length === 0) {
    throw new Error(cardId !== null
      ? `卡片 #${cardId} 不存在或不是 /owner-pending 看板卡片，已中止`
      : '未找到指向 /owner-pending 的外部台卡片，已中止');
  }
  if (matches.length > 1) {
    throw new Error(`匹配到 ${matches.length} 张 /owner-pending 卡片（id: ${matches.map((m) => m.id).join(', ')}），请核对并用 --card-id 显式指定`);
  }
  return matches[0];
}

function readVars(db, cardId) {
  if (!hasTable(db, 'workbench_vars')) return [];
  return db.prepare('SELECT * FROM workbench_vars WHERE workbench_id = ? ORDER BY key ASC').all(cardId);
}

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function dryRunOwnerPendingCard(db, { cardId = null } = {}) {
  const card = resolveUniqueCard(db, cardId);
  const vars = readVars(db, card.id);
  return {
    mode: 'dry-run',
    card_id: Number(card.id),
    enabled: Number(card.enabled) ? 1 : 0,
    needs_disable: Number(card.enabled) !== 0,
    vars_count: vars.length,
  };
}

export function applyRetireOwnerPendingCard(db, { archivePath, force = false, cardId = null, verifyReadback } = {}) {
  if (!archivePath) throw new UsageError('缺少 archivePath');
  const absArchive = resolve(archivePath);
  const absSha = `${absArchive}.sha256`;
  if (!force && (existsSync(absArchive) || existsSync(absSha))) {
    throw new Error(`归档目标已存在（拒绝覆盖，需显式 --force）：${absArchive}`);
  }
  const card = resolveUniqueCard(db, cardId);
  const vars = readVars(db, card.id);
  const payload = {
    schema: 'owner-pending-archive/v1',
    archived_at: new Date().toISOString(),
    card: {
      id: Number(card.id),
      name: String(card.name ?? ''),
      url: String(card.url ?? ''),
      type: String(card.type ?? ''),
      category: String(card.category ?? ''),
      enabled: Number(card.enabled) ? 1 : 0,
      health_path: String(card.health_path ?? ''),
      last_status: String(card.last_status ?? ''),
      created_at: String(card.created_at ?? ''),
      updated_at: String(card.updated_at ?? ''),
    },
    vars_count: vars.length,
    vars,
  };
  const raw = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const expectedSha = sha256Buf(raw);

  mkdirSync(dirname(absArchive), { recursive: true });
  const tmpArchive = `${absArchive}.tmp.${process.pid}.${Date.now()}`;
  const tmpSha = `${absSha}.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmpArchive, raw, { mode: 0o600 });
    chmodSync(tmpArchive, 0o600);
    renameSync(tmpArchive, absArchive);
    writeFileSync(tmpSha, `${expectedSha}  ${basename(absArchive)}\n`, { mode: 0o600 });
    chmodSync(tmpSha, 0o600);
    renameSync(tmpSha, absSha);
  } catch (err) {
    rmSync(tmpArchive, { force: true });
    rmSync(tmpSha, { force: true });
    throw err;
  }

  // 强制回读磁盘归档并复算 sha256，不一致时中止、不修改数据库
  const readBackBuf = typeof verifyReadback === 'function' ? verifyReadback(absArchive) : readFileSync(absArchive);
  const readBackSha = sha256Buf(readBackBuf);
  if (readBackSha !== expectedSha) {
    throw new Error(`归档回读 sha256 不一致（预期 ${expectedSha}，实读 ${readBackSha}），未修改数据库`);
  }
  const parsedBack = JSON.parse(readBackBuf.toString('utf8'));
  if (!Array.isArray(parsedBack?.vars) || parsedBack.vars.length !== vars.length) {
    throw new Error('归档回读变量条数不一致，未修改数据库');
  }

  const previousEnabled = Number(card.enabled) ? 1 : 0;
  if (previousEnabled !== 0) {
    db.prepare("UPDATE workbenches SET enabled = 0, updated_at = datetime('now') WHERE id = ?").run(card.id);
  }
  return {
    mode: 'apply',
    card_id: Number(card.id),
    previous_enabled: previousEnabled,
    enabled: 0,
    already_disabled: previousEnabled === 0,
    vars_count: vars.length,
    archive_sha256: readBackSha,
    readback_verified: true,
  };
}

export function rollbackOwnerPendingCard(db, { cardId = null } = {}) {
  const card = resolveUniqueCard(db, cardId);
  const previousEnabled = Number(card.enabled) ? 1 : 0;
  if (previousEnabled !== 1) {
    db.prepare("UPDATE workbenches SET enabled = 1, updated_at = datetime('now') WHERE id = ?").run(card.id);
  }
  const vars = readVars(db, card.id);
  return {
    mode: 'rollback',
    card_id: Number(card.id),
    previous_enabled: previousEnabled,
    enabled: 1,
    vars_count: vars.length,
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`参数错误：${err.message}`);
    process.exit(2);
  }
  const dbPath = resolve(opts.db || join(process.env.DATA_DIR || 'data', 'workbench-market.db'));
  if (!existsSync(dbPath)) {
    console.error(`数据库不存在：${dbPath}`);
    process.exit(1);
  }
  const db = new DatabaseSync(dbPath, { readOnly: opts.mode === 'dry-run' });
  try {
    const res = opts.mode === 'dry-run'
      ? dryRunOwnerPendingCard(db, { cardId: opts.cardId })
      : opts.mode === 'apply'
      ? applyRetireOwnerPendingCard(db, { archivePath: opts.archive, force: opts.force, cardId: opts.cardId })
      : rollbackOwnerPendingCard(db, { cardId: opts.cardId });
    if (opts.json) {
      console.log(JSON.stringify(res));
    } else if (res.mode === 'dry-run') {
      console.log(`dry-run: card #${res.card_id} enabled=${res.enabled} vars=${res.vars_count} needs_disable=${res.needs_disable}`);
    } else if (res.mode === 'apply') {
      console.log(`apply: card #${res.card_id} enabled ${res.previous_enabled} -> 0, archived vars=${res.vars_count}, sha256=${res.archive_sha256} (readback verified)`);
    } else {
      console.log(`rollback: card #${res.card_id} enabled ${res.previous_enabled} -> 1, vars=${res.vars_count} preserved`);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(err instanceof UsageError ? 2 : 1);
  } finally {
    db.close();
  }
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main();
}
