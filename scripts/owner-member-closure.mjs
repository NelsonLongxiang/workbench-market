#!/usr/bin/env node
/**
 * #1093 离线工具：属主多余迁移 `member` 授予的可逆收口清单生成、演练、执行与回退。
 *
 * 安全边界：
 *   · 不导入应用默认运行库模块，参数与目标校验完成前绝不打开或创建任何数据库；
 *   · 必须通过 `--db <离线副本路径>` 显式指定数据库文件，按规范化路径与文件身份（dev/ino）排除已知运行库位置，
 *     并拒绝带非空 -wal/-shm/-journal 活跃日志的库文件；
 *   · `--out` 校验规范化文件身份，严禁指向输入库或其 sidecar（含软/硬链接别名），采用同目录临时文件原子落盘；
 *   · 默认只读干跑（`--dry-run`），不写库；
 *   · `--apply` 与 `--rollback` 均须显式指定 `--batch <id>` 与 `--reason <理由>`，只增不删，留痕可追溯。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  OWNER_MEMBER_BATCH_RE,
  closeOwnerRedundantMembers,
  planOwnerRedundantMemberClosure,
  rollbackOwnerRedundantMembers,
} from '../server/src/services/owner-member-closure.ts';

const ROOT = resolve(import.meta.dirname, '..');
const DB_SIDECARS = ['-wal', '-shm', '-journal'];

function usage() {
  console.error(
    '用法：node scripts/owner-member-closure.mjs --db <copy.db> [--dry-run | --apply | --rollback] [--batch <id>] [--reason <理由>] [--actor <主体>] [--out <manifest.json>]',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const args = { db: '', mode: 'dry-run', batch: '', reason: '', actor: 'cli', principal: null, out: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.mode = 'dry-run';
    else if (a === '--apply') args.mode = 'apply';
    else if (a === '--rollback') args.mode = 'rollback';
    else if (a === '--db') args.db = String(argv[++i] ?? '');
    else if (a === '--batch') args.batch = String(argv[++i] ?? '');
    else if (a === '--reason') args.reason = String(argv[++i] ?? '');
    else if (a === '--actor') args.actor = String(argv[++i] ?? 'cli');
    else if (a === '--principal') args.principal = String(argv[++i] ?? '') || null;
    else if (a === '--out') args.out = String(argv[++i] ?? '');
    else if (a === '-h' || a === '--help') usage();
    else { console.error(`未知参数：${a}`); usage(); }
  }
  return args;
}

function tryRealpath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return null;
  }
}

function tryStat(filePath) {
  try {
    return statSync(filePath);
  } catch {
    return null;
  }
}

function sameFileIdentity(statA, statB) {
  return Boolean(statA && statB && statA.dev === statB.dev && statA.ino === statB.ino);
}

/**
 * 列出已知应用运行库候选路径（只读推导，不建目录、不打开库）。
 * 主运行库为 `server/data/workbench-market.db` 或 `DATA_DIR/workbench-market.db`；
 * `market.db` 与 `WM_DB_PATH` 作为防御性兼容别名一并拦截。
 */
function knownRuntimeDbPaths() {
  const paths = new Set([
    join(ROOT, 'server', 'data', 'workbench-market.db'),
    join(ROOT, 'data', 'workbench-market.db'),
  ]);
  const envDataDir = String(process.env.DATA_DIR ?? '').trim();
  if (envDataDir) {
    const resolvedDir = resolve(envDataDir);
    paths.add(join(resolvedDir, 'workbench-market.db'));
    paths.add(join(resolvedDir, 'market.db'));
  }
  const envDbPath = String(process.env.WM_DB_PATH ?? '').trim();
  if (envDbPath) {
    paths.add(resolve(envDbPath));
  }
  return [...paths];
}

function assertOfflineCopy(dbPath) {
  if (!dbPath.trim()) {
    console.error('拒绝执行：必须通过 --db 指定离线副本路径（严禁直接操作默认运行库）。');
    process.exit(2);
  }
  const abs = resolve(dbPath);
  const dbStat = tryStat(abs);
  if (!dbStat || !dbStat.isFile()) {
    console.error(`数据库文件不存在或不是普通文件：${abs}`);
    process.exit(1);
  }
  const dbReal = realpathSync(abs);

  for (const runtimePath of knownRuntimeDbPaths()) {
    const runtimeReal = tryRealpath(runtimePath);
    const runtimeStat = tryStat(runtimePath);
    if (
      abs === runtimePath
      || dbReal === runtimePath
      || (runtimeReal !== null && dbReal === runtimeReal)
      || sameFileIdentity(dbStat, runtimeStat)
    ) {
      console.error(`拒绝执行：--db 指向已知运行库位置或同一文件身份（${runtimePath}），请先复制到独立离线副本再操作。`);
      process.exit(1);
    }
  }

  for (const base of new Set([abs, dbReal])) {
    for (const suffix of DB_SIDECARS) {
      const sidecar = `${base}${suffix}`;
      const sideStat = tryStat(sidecar);
      if (sideStat && sideStat.size > 0) {
        console.error(`拒绝执行：检测到非空 ${suffix} 文件（${sidecar}），请先对运行库做离线 checkpoint 副本再操作。`);
        process.exit(1);
      }
    }
  }

  return { abs, real: dbReal, stat: dbStat };
}

/** 校验 --out 路径，确保不会覆盖输入数据库或其 sidecar（含软链接/硬链接别名），返回规范化落盘路径。 */
function assertSafeOutPath(outPath, dbInfo) {
  if (!outPath) return null;
  const outAbs = resolve(outPath);
  const outParent = dirname(outAbs);
  const parentStat = tryStat(outParent);
  if (!parentStat || !parentStat.isDirectory()) {
    console.error(`输出目录不存在：${outParent}`);
    process.exit(1);
  }
  const parentReal = realpathSync(outParent);
  const canonicalOut = join(parentReal, basename(outAbs));

  // 禁止 --out 是已有目录或符号链接；真正防线由 assertSafeOutPath（路径/inode/sidecar 排除）+ writeManifestAtomic（同目录 wx 临时文件 rename）共同组成
  let existingLstat = null;
  try { existingLstat = lstatSync(outAbs); } catch { /* 不存在时忽略 */ }
  if (existingLstat?.isSymbolicLink()) {
    console.error(`拒绝执行：--out 不能指向符号链接（${outAbs}），避免覆盖输入数据库或其他目标。`);
    process.exit(1);
  }
  if (existingLstat?.isDirectory()) {
    console.error(`拒绝执行：--out 指向目录而非文件（${outAbs}）。`);
    process.exit(1);
  }

  const protectedPaths = new Set([dbInfo.abs, dbInfo.real]);
  const protectedStats = [dbInfo.stat];
  for (const base of [dbInfo.abs, dbInfo.real]) {
    for (const suffix of DB_SIDECARS) {
      const sidecar = `${base}${suffix}`;
      protectedPaths.add(sidecar);
      const sideReal = tryRealpath(sidecar);
      if (sideReal) protectedPaths.add(sideReal);
      const sideStat = tryStat(sidecar);
      if (sideStat) protectedStats.push(sideStat);
    }
  }

  const outReal = tryRealpath(outAbs);
  const outStat = tryStat(outAbs);
  if (
    protectedPaths.has(outAbs)
    || protectedPaths.has(canonicalOut)
    || (outReal !== null && protectedPaths.has(outReal))
    || protectedStats.some((s) => sameFileIdentity(outStat, s))
  ) {
    console.error(`拒绝执行：--out 与输入数据库或其 sidecar 指向同一文件或别名（${outAbs}）。`);
    process.exit(1);
  }

  return canonicalOut;
}

function writeManifestAtomic(canonicalOut, content) {
  const dir = dirname(canonicalOut);
  const tmpPath = join(dir, `.${basename(canonicalOut)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    renameSync(tmpPath, canonicalOut);
  } catch (error) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

const args = parseArgs(process.argv.slice(2));
const dbInfo = assertOfflineCopy(args.db);
const safeOutPath = assertSafeOutPath(args.out, dbInfo);

if (args.mode === 'apply' || args.mode === 'rollback') {
  if (!OWNER_MEMBER_BATCH_RE.test(args.batch.trim())) {
    console.error('拒绝执行：--batch 须为 2～64 位字母、数字、点、横线或下划线。');
    process.exit(2);
  }
  if (!args.reason.trim()) {
    console.error('拒绝执行：--apply 与 --rollback 均须提供非空 --reason。');
    process.exit(2);
  }
}

const database = new DatabaseSync(dbInfo.real, args.mode === 'dry-run' ? { readOnly: true } : {});
try {
  let result;
  if (args.mode === 'dry-run') {
    const manifest = planOwnerRedundantMemberClosure(database);
    result = { ok: true, dry_run: true, batch_id: null, manifest };
  } else if (args.mode === 'apply') {
    result = closeOwnerRedundantMembers({
      database,
      dryRun: false,
      batchId: args.batch,
      reason: args.reason,
      actor: { by: args.actor, principal: args.principal, owner: true },
    });
  } else {
    result = rollbackOwnerRedundantMembers({
      database,
      batchId: args.batch,
      reason: args.reason,
      actor: { by: args.actor, principal: args.principal, owner: true },
    });
  }
  const json = `${JSON.stringify(result, null, 2)}\n`;
  if (safeOutPath) {
    writeManifestAtomic(safeOutPath, json);
  }
  process.stdout.write(json);
  if (!result.ok) process.exit(1);
} finally {
  database.close();
}
