#!/usr/bin/env node
/**
 * #1094 退役待属主看板（/owner-pending）外部台卡片的线上收尾脚本：
 *   1. 只读预检（--dry-run，默认）：只读打开库，仅匹配本站（相对路径或与 --origin 同源）且 type='web'、
 *      路径或 health_path 为 /owner-pending 的外部台卡片，报候选 card_id、启用态与变量条数（绝不输出变量内容）。
 *   2. 保全并停用（--apply --card-id <id> --archive <文件> [--origin <本站 origin>]）：
 *      - 必须显式传入预检确认后的 --card-id；绝对 URL 卡片必须传 --origin 核对同源，且 type 必须为 web；
 *      - 严禁覆盖已有归档/摘要/回执文件（首次保全不可覆写）；
 *      - 先写出 0600 归档 JSON 与伴生 .sha256，强制回读归档正文与 .sha256 双方一致；
 *      - 在 BEGIN IMMEDIATE 事务内核对实时卡片与变量快照仍与归档一致后，条件 UPDATE（校验 changes===1），
 *        提交后落盘不可覆盖的操作回执（<archive>.receipt.json，记录前态 previous_enabled 与后态 after_updated_at）。
 *      - 归档/摘要回读失败、快照已变或更新未命中时一律回滚并报错，绝不误报成功。
 *   3. 回滚（--rollback --card-id <id> --receipt <回执.json> [--origin <本站 origin>]）：
 *      - 必须绑定本次成功停用写出的操作回执，且仅当回执记录 previous_enabled===1、updated_rows===1，
 *        且事务内实时卡片/变量仍与停用后状态一致时，按原启用态恢复；
 *      - 原本已停用、无对应成功操作或后续状态已变化时一律拒绝，不盲目启用。
 *
 * 用法：
 *   node scripts/ops/retire-owner-pending-card.mjs --db <库文件> [--origin <https://本站>] [--json]
 *   node scripts/ops/retire-owner-pending-card.mjs --db <库文件> --apply --card-id <id> [--origin <https://本站>] --archive <私有归档.json> [--json]
 *   node scripts/ops/retire-owner-pending-card.mjs --db <库文件> --rollback --card-id <id> [--origin <https://本站>] --receipt <私有归档.json.receipt.json> [--json]
 */
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export class UsageError extends Error {}

export function normalizeOrigin(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { throw new UsageError(`--origin 不是合法的 http(s) origin：${s}`); }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.pathname !== '/' || u.search || u.hash || u.username || u.password) {
    throw new UsageError(`--origin 只能写纯 scheme://host[:port]（不含路径/查询/凭据）：${s}`);
  }
  return u.origin;
}

export function normalizePathTail(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  let path = s;
  if (/^https?:\/\//i.test(s)) {
    try { path = new URL(s).pathname; } catch { return ''; }
  }
  return path.split(/[?#]/)[0].replace(/\/+$/, '');
}

/** 仅认可外部台类型 type === 'web'，且路径或 health_path 为 /owner-pending，且来源归属本站（相对路径或与 origin 严格同源）。 */
export function evaluateOwnerPendingCard(row, expectedOrigin = null) {
  if (!row || typeof row !== 'object') return { ok: false, reason: 'missing_row' };
  if (String(row.type ?? '') !== 'web') return { ok: false, reason: `type_not_web:${String(row.type ?? '')}` };
  const rawUrl = String(row.url ?? '').trim();
  const isRelative = rawUrl.startsWith('/') && !rawUrl.startsWith('//');
  let urlOrigin = null;
  if (!isRelative) {
    if (!/^https?:\/\//i.test(rawUrl)) return { ok: false, reason: 'unsupported_url_scheme' };
    try { urlOrigin = new URL(rawUrl).origin; } catch { return { ok: false, reason: 'malformed_url' }; }
    if (!expectedOrigin) return { ok: false, reason: 'origin_required' };
    if (urlOrigin !== expectedOrigin) return { ok: false, reason: `origin_mismatch:${urlOrigin}` };
  }
  const pathMatch = normalizePathTail(rawUrl) === '/owner-pending' || normalizePathTail(row.health_path) === '/owner-pending';
  if (!pathMatch) return { ok: false, reason: 'path_not_owner_pending' };
  return { ok: true, isRelative, urlOrigin };
}

export function parseArgs(argv) {
  const out = { db: '', mode: 'dry-run', archive: '', receipt: '', origin: null, json: false, cardId: null };
  let modeCount = 0;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--dry-run') { out.mode = 'dry-run'; modeCount++; }
    else if (a === '--apply') { out.mode = 'apply'; modeCount++; }
    else if (a === '--rollback') { out.mode = 'rollback'; modeCount++; }
    else if (a === '--db') {
      if (i + 1 >= argv.length) throw new UsageError('--db 后面要跟库文件路径');
      out.db = argv[++i];
    } else if (a.startsWith('--db=')) out.db = a.slice(5);
    else if (a === '--origin') {
      if (i + 1 >= argv.length) throw new UsageError('--origin 后面要跟本站 http(s) origin');
      out.origin = normalizeOrigin(argv[++i]);
    } else if (a.startsWith('--origin=')) out.origin = normalizeOrigin(a.slice(9));
    else if (a === '--archive') {
      if (i + 1 >= argv.length) throw new UsageError('--archive 后面要跟归档文件路径');
      out.archive = argv[++i];
    } else if (a.startsWith('--archive=')) out.archive = a.slice(10);
    else if (a === '--receipt') {
      if (i + 1 >= argv.length) throw new UsageError('--receipt 后面要跟停用回执文件路径');
      out.receipt = argv[++i];
    } else if (a.startsWith('--receipt=')) out.receipt = a.slice(10);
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
  if (out.mode === 'apply') {
    if (out.cardId === null) throw new UsageError('--apply 必须显式指定预检确认后的 --card-id <id>');
    if (!out.archive.trim()) throw new UsageError('--apply 必须同时指定 --archive <私有归档.json>（先保全再停用）');
    if (out.receipt.trim()) throw new UsageError('--receipt 只与 --rollback 同用');
  } else if (out.mode === 'rollback') {
    if (out.cardId === null) throw new UsageError('--rollback 必须显式指定 --card-id <id>');
    if (!out.receipt.trim()) throw new UsageError('--rollback 必须指定对应停用操作生成的 --receipt <回执.json>');
    if (out.archive.trim()) throw new UsageError('--archive 只与 --apply 同用');
  } else {
    if (out.archive.trim()) throw new UsageError('--archive 只与 --apply 同用');
    if (out.receipt.trim()) throw new UsageError('--receipt 只与 --rollback 同用');
  }
  return out;
}

function hasTable(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

const CARD_COLS = 'id, name, url, type, category, enabled, health_path, last_status, created_at, updated_at';

function readCardById(db, cardId) {
  if (!hasTable(db, 'workbenches')) return null;
  return db.prepare(`SELECT ${CARD_COLS} FROM workbenches WHERE id = ?`).get(cardId) ?? null;
}

export function findOwnerPendingCards(db, { cardId = null, origin = null } = {}) {
  if (!hasTable(db, 'workbenches')) return [];
  const rows = cardId !== null
    ? db.prepare(`SELECT ${CARD_COLS} FROM workbenches WHERE id = ?`).all(cardId)
    : db.prepare(`SELECT ${CARD_COLS} FROM workbenches ORDER BY id ASC`).all();
  return rows.filter((row) => evaluateOwnerPendingCard(row, origin).ok);
}

function assertConfirmedCard(db, cardId, origin) {
  if (!Number.isInteger(cardId) || cardId <= 0) throw new UsageError('必须提供正整数 cardId');
  const row = readCardById(db, cardId);
  if (!row) throw new Error(`卡片 #${cardId} 不存在，已中止`);
  const check = evaluateOwnerPendingCard(row, origin);
  if (!check.ok) {
    throw new Error(`卡片 #${cardId} 未通过本站 /owner-pending 外部台校验（${check.reason}），已中止`);
  }
  return row;
}

function readVars(db, cardId) {
  if (!hasTable(db, 'workbench_vars')) return [];
  return db.prepare('SELECT * FROM workbench_vars WHERE workbench_id = ? ORDER BY key ASC').all(cardId);
}

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function cardSnapshotObj(card) {
  return {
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
  };
}

function varsHash(vars) {
  return sha256Buf(Buffer.from(JSON.stringify(vars), 'utf8'));
}

function snapshotHash(card, vars) {
  return sha256Buf(Buffer.from(JSON.stringify({ card: cardSnapshotObj(card), vars }), 'utf8'));
}

function writeTemp0600(absPath, content) {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmp = `${absPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
    fsyncSync(fd);
  } catch (err) {
    try { closeSync(fd); } catch { /* ignore */ }
    rmSync(tmp, { force: true });
    throw err;
  }
  closeSync(fd);
  chmodSync(tmp, 0o600);
  return tmp;
}

/** 原子不可覆盖发布：使用 linkSync(tmp, absPath)，目标已存在必抛 EEXIST，并发竞争下绝不覆盖首份原件。 */
function writeExclusive0600(absPath, content) {
  const tmp = writeTemp0600(absPath, content);
  try {
    linkSync(tmp, absPath);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      throw new Error(`保全文件或操作回执已存在，严禁覆盖原始保全（并发竞争已拦截）：${absPath}`);
    }
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** 仅用于将本操作已独占预落的 pending-commit 回执原子升级为 committed，失败时保留原 pending-commit 回执。 */
function atomicReplace0600(absPath, content) {
  const tmp = writeTemp0600(absPath, content);
  try {
    renameSync(tmp, absPath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function dryRunOwnerPendingCard(db, { cardId = null, origin = null } = {}) {
  if (cardId !== null) {
    const card = assertConfirmedCard(db, cardId, origin);
    const vars = readVars(db, card.id);
    return {
      mode: 'dry-run',
      card_id: Number(card.id),
      type: String(card.type),
      origin_checked: origin ?? 'relative',
      enabled: Number(card.enabled) ? 1 : 0,
      needs_disable: Number(card.enabled) !== 0,
      vars_count: vars.length,
    };
  }
  const matches = findOwnerPendingCards(db, { origin });
  if (matches.length === 0) {
    // 若库里存在绝对 URL 的 /owner-pending 卡片但未给 --origin，点名提示
    const allRows = hasTable(db, 'workbenches') ? db.prepare(`SELECT ${CARD_COLS} FROM workbenches ORDER BY id ASC`).all() : [];
    const needsOrigin = allRows.some((r) => evaluateOwnerPendingCard(r, null).reason === 'origin_required');
    throw new Error(needsOrigin
      ? '发现绝对 URL 的 /owner-pending 候选卡片，请显式传入 --origin <本站 http(s) origin> 核对来源后再预检'
      : '未找到符合本站 type=web 的 /owner-pending 外部台卡片，已中止');
  }
  if (matches.length > 1) {
    throw new Error(`匹配到 ${matches.length} 张本站 /owner-pending 卡片（id: ${matches.map((m) => m.id).join(', ')}），请核对并用 --card-id 显式指定`);
  }
  const card = matches[0];
  const vars = readVars(db, card.id);
  return {
    mode: 'dry-run',
    card_id: Number(card.id),
    type: String(card.type),
    origin_checked: origin ?? 'relative',
    enabled: Number(card.enabled) ? 1 : 0,
    needs_disable: Number(card.enabled) !== 0,
    vars_count: vars.length,
  };
}

const OPS_RETIRE_JOURNAL_DDL = `
CREATE TABLE IF NOT EXISTS ops_retire_journal (
  operation_id TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL,
  previous_enabled INTEGER NOT NULL,
  after_enabled INTEGER NOT NULL,
  updated_rows INTEGER NOT NULL,
  before_updated_at TEXT NOT NULL,
  after_updated_at TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  vars_sha256 TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  rolled_back_at TEXT
)`;

function hasRetireJournalTable(db) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ops_retire_journal'").get();
  return Boolean(row);
}

function readRetireJournalRow(db, operationId) {
  if (!hasRetireJournalTable(db)) return null;
  return db.prepare(
    'SELECT operation_id, card_id, previous_enabled, after_enabled, updated_rows, before_updated_at, after_updated_at, snapshot_sha256, vars_sha256, archive_sha256, committed_at, rolled_back_at FROM ops_retire_journal WHERE operation_id = ?',
  ).get(operationId) ?? null;
}

export function applyRetireOwnerPendingCard(
  db,
  {
    archivePath,
    cardId,
    origin = null,
    beforeArchivePublish,
    verifyArchiveReadback,
    verifyShaReadback,
    beforeTxCommit,
    runUpdate,
    finalizeReceipt,
  } = {},
) {
  if (cardId === null || cardId === undefined) throw new UsageError('--apply 必须显式指定 --card-id');
  if (!archivePath) throw new UsageError('缺少 archivePath');
  const absArchive = resolve(archivePath);
  const absSha = `${absArchive}.sha256`;
  const absReceipt = `${absArchive}.receipt.json`;
  if (existsSync(absArchive) || existsSync(absSha) || existsSync(absReceipt)) {
    throw new Error(`保全文件或操作回执已存在，严禁覆盖原始保全（请换新路径或核对既有回执）：${absArchive}`);
  }

  const card = assertConfirmedCard(db, cardId, origin);
  const vars = readVars(db, card.id);
  const beforeSnap = snapshotHash(card, vars);
  const beforeVarsSha = varsHash(vars);
  const operationId = `retire-op-${randomUUID()}`;
  const archivedAt = new Date().toISOString();

  const payload = {
    schema: 'owner-pending-archive/v1',
    operation_id: operationId,
    archived_at: archivedAt,
    origin_checked: origin ?? 'relative',
    snapshot_sha256: beforeSnap,
    vars_sha256: beforeVarsSha,
    card: cardSnapshotObj(card),
    vars_count: vars.length,
    vars,
  };
  const raw = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const expectedArchiveSha = sha256Buf(raw);
  const expectedShaLine = `${expectedArchiveSha}  ${basename(absArchive)}`;

  if (typeof beforeArchivePublish === 'function') beforeArchivePublish({ absArchive, absSha, absReceipt });
  writeExclusive0600(absArchive, raw);
  writeExclusive0600(absSha, `${expectedShaLine}\n`);

  // 强制回读归档正文与伴生 .sha256 双方，任一不一致即中止，绝不进入写事务
  const readBackBuf = typeof verifyArchiveReadback === 'function' ? verifyArchiveReadback(absArchive) : readFileSync(absArchive);
  const readBackSha = sha256Buf(readBackBuf);
  if (readBackSha !== expectedArchiveSha) {
    throw new Error(`归档正文回读 sha256 不一致（预期 ${expectedArchiveSha}，实读 ${readBackSha}），未修改数据库`);
  }
  const parsedBack = JSON.parse(readBackBuf.toString('utf8'));
  if (!Array.isArray(parsedBack?.vars) || parsedBack.vars.length !== vars.length || parsedBack.snapshot_sha256 !== beforeSnap) {
    throw new Error('归档正文回读结构或快照哈希不一致，未修改数据库');
  }
  const readBackShaText = String(typeof verifyShaReadback === 'function' ? verifyShaReadback(absSha) : readFileSync(absSha, 'utf8')).trim();
  if (readBackShaText !== expectedShaLine) {
    throw new Error(`伴生摘要文件回读不一致（预期 "${expectedShaLine}"，实读 "${readBackShaText}"），未修改数据库`);
  }

  // 先以原子不可覆盖方式落盘 pending-commit 回执并回读确认，再进入写事务；
  // 即使事务 COMMIT 后进程被杀或最终回执升级失败，pending-commit 回执仍完整在盘，可凭其安全回滚。
  const pendingReceipt = {
    schema: 'owner-pending-retire-receipt/v1',
    status: 'pending-commit',
    operation_id: operationId,
    prepared_at: archivedAt,
    card_id: Number(card.id),
    type: 'web',
    origin_checked: origin ?? 'relative',
    previous_enabled: Number(card.enabled) ? 1 : 0,
    before_updated_at: String(card.updated_at ?? ''),
    snapshot_sha256: beforeSnap,
    vars_sha256: beforeVarsSha,
    vars_count: vars.length,
    archive_file: basename(absArchive),
    archive_sha256: readBackSha,
    sha256_file: basename(absSha),
    sha256_verified: true,
    readback_verified: true,
  };
  writeExclusive0600(absReceipt, JSON.stringify(pendingReceipt, null, 2) + '\n');
  const pendingBack = JSON.parse(readFileSync(absReceipt, 'utf8'));
  if (pendingBack?.operation_id !== operationId || pendingBack?.status !== 'pending-commit') {
    throw new Error('预提交回执回读校验失败，未修改数据库');
  }

  // 在受控写事务内复核同一快照后再条件停用，并校验写入行数；同事务写入 ops_retire_journal 作为提交归属证据
  let previousEnabled;
  let updatedRows = 0;
  let beforeUpdatedAt = String(card.updated_at ?? '');
  let afterUpdatedAt = beforeUpdatedAt;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (typeof beforeTxCommit === 'function') beforeTxCommit();
    db.exec(OPS_RETIRE_JOURNAL_DDL);
    const liveCard = assertConfirmedCard(db, cardId, origin);
    const liveVars = readVars(db, cardId);
    const liveSnap = snapshotHash(liveCard, liveVars);
    if (liveSnap !== beforeSnap) {
      throw new Error('归档后卡片或变量已发生变化，快照不再一致，拒绝停用并已回滚');
    }
    previousEnabled = Number(liveCard.enabled) ? 1 : 0;
    beforeUpdatedAt = String(liveCard.updated_at ?? '');
    if (previousEnabled === 1) {
      const res = typeof runUpdate === 'function'
        ? runUpdate(db, liveCard)
        : db.prepare("UPDATE workbenches SET enabled = 0, updated_at = datetime('now') WHERE id = ? AND enabled = 1 AND updated_at = ?").run(liveCard.id, beforeUpdatedAt);
      updatedRows = Number(res?.changes ?? 0);
      if (updatedRows !== 1) {
        throw new Error(`停用条件更新未命中目标行（changes=${updatedRows}），已回滚`);
      }
      const afterCard = readCardById(db, liveCard.id);
      if (!afterCard || Number(afterCard.enabled) !== 0) {
        throw new Error('停用后复读状态异常，已回滚');
      }
      afterUpdatedAt = String(afterCard.updated_at ?? '');
    }
    db.prepare(
      `INSERT INTO ops_retire_journal
        (operation_id, card_id, previous_enabled, after_enabled, updated_rows, before_updated_at, after_updated_at, snapshot_sha256, vars_sha256, archive_sha256, committed_at)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).run(operationId, Number(liveCard.id), previousEnabled, updatedRows, beforeUpdatedAt, afterUpdatedAt, beforeSnap, beforeVarsSha, readBackSha);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    // 事务未提交：仅清理本次预落的 pending-commit 回执，不动归档与库
    try {
      const cur = JSON.parse(readFileSync(absReceipt, 'utf8'));
      if (cur?.operation_id === operationId && cur?.status === 'pending-commit') {
        rmSync(absReceipt, { force: true });
      }
    } catch { /* keep untouched if unexpected */ }
    throw err;
  }

  const receipt = {
    ...pendingReceipt,
    status: 'committed',
    executed_at: new Date().toISOString(),
    previous_enabled: previousEnabled,
    after_enabled: 0,
    updated_rows: updatedRows,
    before_updated_at: beforeUpdatedAt,
    after_updated_at: afterUpdatedAt,
  };
  const finalRaw = JSON.stringify(receipt, null, 2) + '\n';
  try {
    if (typeof finalizeReceipt === 'function') finalizeReceipt(absReceipt, finalRaw);
    else atomicReplace0600(absReceipt, finalRaw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `数据库停用已提交（card_id=${card.id}, enabled=0），但最终回执升级失败（${msg}）；` +
      `预提交回执仍完好保留于 ${absReceipt}，如需回滚请执行：--rollback --card-id ${card.id} --receipt ${absReceipt}`,
    );
  }

  return {
    mode: 'apply',
    operation_id: operationId,
    card_id: Number(card.id),
    previous_enabled: previousEnabled,
    enabled: 0,
    updated_rows: updatedRows,
    already_disabled: previousEnabled === 0,
    vars_count: vars.length,
    snapshot_sha256: beforeSnap,
    archive_sha256: readBackSha,
    sha256_verified: true,
    readback_verified: true,
    receipt_path: absReceipt,
  };
}

export function rollbackOwnerPendingCard(db, { cardId, receiptPath, origin = null, runUpdate } = {}) {
  if (cardId === null || cardId === undefined) throw new UsageError('--rollback 必须显式指定 --card-id');
  if (!receiptPath) throw new UsageError('--rollback 必须指定 --receipt');
  const absReceipt = resolve(receiptPath);
  if (!existsSync(absReceipt)) throw new Error(`停用操作回执不存在：${absReceipt}`);
  let receipt;
  try { receipt = JSON.parse(readFileSync(absReceipt, 'utf8')); }
  catch { throw new Error(`停用操作回执 JSON 解析失败：${absReceipt}`); }

  const status = receipt?.status ?? 'committed';
  const isCommitted = status === 'committed';
  const isPendingCommit = status === 'pending-commit';
  if (receipt?.schema !== 'owner-pending-retire-receipt/v1' ||
    (!isCommitted && !isPendingCommit) ||
    typeof receipt.operation_id !== 'string' || !receipt.operation_id ||
    receipt.card_id !== cardId ||
    receipt.readback_verified !== true || receipt.sha256_verified !== true ||
    (receipt.previous_enabled !== 0 && receipt.previous_enabled !== 1) ||
    typeof receipt.vars_sha256 !== 'string' ||
    (isCommitted && (receipt.after_enabled !== 0 || typeof receipt.after_updated_at !== 'string')) ||
    (isPendingCommit && typeof receipt.before_updated_at !== 'string')) {
    throw new Error('停用操作回执不完整或与 --card-id 不匹配，拒绝回滚');
  }
  if (receipt.previous_enabled !== 1 || (isCommitted && receipt.updated_rows !== 1)) {
    throw new Error(`回执记录本次操作前卡片已停用（previous_enabled=${receipt.previous_enabled}, updated_rows=${receipt.updated_rows ?? 'pending'}），拒绝自动启用`);
  }

  // 核对原始归档与伴生 .sha256 摘要未遭篡改
  const receiptDir = dirname(absReceipt);
  const refArchive = join(receiptDir, String(receipt.archive_file || ''));
  const refSha = join(receiptDir, String(receipt.sha256_file || ''));
  if (!existsSync(refArchive) || !existsSync(refSha)) {
    throw new Error('回执指向的原始保全归档或 .sha256 文件缺失，拒绝回滚');
  }
  const archiveBuf = readFileSync(refArchive);
  const actualArchiveSha = sha256Buf(archiveBuf);
  const actualShaLine = readFileSync(refSha, 'utf8').trim();
  if (actualArchiveSha !== receipt.archive_sha256 || actualShaLine !== `${receipt.archive_sha256}  ${receipt.archive_file}`) {
    throw new Error('原始保全归档或 .sha256 摘要校验不通过，拒绝回滚');
  }
  const archiveObj = JSON.parse(archiveBuf.toString('utf8'));
  if (archiveObj?.operation_id !== receipt.operation_id || Number(archiveObj?.card?.id) !== cardId) {
    throw new Error('原始保全归档与回执 operation_id 或 card_id 不一致，拒绝回滚');
  }

  let updatedRows = 0;
  let varsCount = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const liveCard = assertConfirmedCard(db, cardId, origin);
    const liveVars = readVars(db, cardId);
    varsCount = liveVars.length;
    if (Number(liveCard.enabled) !== 0) {
      throw new Error(`当前卡片状态已非停用态（enabled=${liveCard.enabled}），拒绝回滚`);
    }
    const liveUpdatedAt = String(liveCard.updated_at ?? '');
    const journalRow = readRetireJournalRow(db, receipt.operation_id);
    if (journalRow !== null) {
      if (journalRow.rolled_back_at !== null && journalRow.rolled_back_at !== undefined) {
        throw new Error(`本次停用操作已执行过回滚（rolled_back_at=${journalRow.rolled_back_at}），拒绝重复回滚`);
      }
    }
    let expectedUpdatedAt;
    if (isCommitted) {
      if (journalRow !== null && (Number(journalRow.card_id) !== Number(cardId) || String(journalRow.after_updated_at) !== receipt.after_updated_at)) {
        throw new Error('待对账：库内提交记录与回执不一致，拒绝自动回滚');
      }
      if (liveUpdatedAt !== receipt.after_updated_at) {
        throw new Error('卡片在停用后被再次修改（updated_at 已变），拒绝自动回滚');
      }
      expectedUpdatedAt = receipt.after_updated_at;
    } else {
      // pending-commit 恢复路径：必须核到与停用同事务持久化的 ops_retire_journal 提交归属证据，缺证只报待对账、绝不自动启用
      const journalValid = journalRow !== null &&
        Number(journalRow.card_id) === Number(cardId) &&
        Number(journalRow.previous_enabled) === 1 &&
        Number(journalRow.after_enabled) === 0 &&
        Number(journalRow.updated_rows) === 1 &&
        String(journalRow.before_updated_at) === receipt.before_updated_at &&
        String(journalRow.snapshot_sha256) === receipt.snapshot_sha256 &&
        String(journalRow.vars_sha256) === receipt.vars_sha256 &&
        String(journalRow.archive_sha256) === receipt.archive_sha256;
      if (!journalValid) {
        throw new Error(
          `待对账：库内缺少本次预提交操作（operation_id=${receipt.operation_id}）的事务提交证据，` +
          '当前停用态不能确认为本次操作提交（可能事务未落盘且由其他操作停用）；拒绝自动启用，请人工核对后处置',
        );
      }
      const archivedCard = archiveObj.card;
      const liveObj = cardSnapshotObj(liveCard);
      const sameIdentity = ['id', 'name', 'url', 'type', 'category', 'health_path', 'last_status', 'created_at']
        .every((k) => liveObj[k] === archivedCard[k]);
      if (!sameIdentity) {
        throw new Error('卡片在预提交停用后发生非预期字段修改，拒绝自动回滚');
      }
      if (liveUpdatedAt !== String(journalRow.after_updated_at)) {
        throw new Error('卡片在停用后被再次修改（updated_at 已变），拒绝自动回滚');
      }
      expectedUpdatedAt = String(journalRow.after_updated_at);
    }
    if (varsHash(liveVars) !== receipt.vars_sha256) {
      throw new Error('卡片变量在停用后发生变化，拒绝自动回滚');
    }
    const res = typeof runUpdate === 'function'
      ? runUpdate(db, liveCard, receipt)
      : db.prepare("UPDATE workbenches SET enabled = ?, updated_at = datetime('now') WHERE id = ? AND enabled = 0 AND updated_at = ?").run(receipt.previous_enabled, liveCard.id, expectedUpdatedAt);
    updatedRows = Number(res?.changes ?? 0);
    if (updatedRows !== 1) {
      throw new Error(`回滚条件更新未命中目标行（changes=${updatedRows}），已回滚`);
    }
    if (journalRow !== null) {
      db.prepare("UPDATE ops_retire_journal SET rolled_back_at = datetime('now') WHERE operation_id = ? AND rolled_back_at IS NULL").run(receipt.operation_id);
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }

  return {
    mode: 'rollback',
    operation_id: receipt.operation_id,
    receipt_status: status,
    card_id: Number(cardId),
    previous_enabled: 0,
    restored_enabled: receipt.previous_enabled,
    updated_rows: updatedRows,
    vars_count: varsCount,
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
      ? dryRunOwnerPendingCard(db, { cardId: opts.cardId, origin: opts.origin })
      : opts.mode === 'apply'
      ? applyRetireOwnerPendingCard(db, { archivePath: opts.archive, cardId: opts.cardId, origin: opts.origin })
      : rollbackOwnerPendingCard(db, { cardId: opts.cardId, receiptPath: opts.receipt, origin: opts.origin });
    if (opts.json) {
      console.log(JSON.stringify(res));
    } else if (res.mode === 'dry-run') {
      console.log(`dry-run: card #${res.card_id} type=${res.type} enabled=${res.enabled} vars=${res.vars_count} needs_disable=${res.needs_disable}`);
    } else if (res.mode === 'apply') {
      console.log(`apply: op=${res.operation_id} card #${res.card_id} enabled ${res.previous_enabled}->0 (rows=${res.updated_rows}), vars=${res.vars_count}, sha256=${res.archive_sha256}, receipt=${res.receipt_path}`);
    } else {
      console.log(`rollback: op=${res.operation_id} card #${res.card_id} restored enabled=${res.restored_enabled} (rows=${res.updated_rows}), vars=${res.vars_count}`);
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
