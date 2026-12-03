#!/usr/bin/env node
/**
 * #1093 离线工具：属主多余迁移 `member` 授予的可逆收口清单生成、演练、执行与回退。
 *
 * 安全边界：
 *   · 必须通过 `--db <离线副本路径>` 显式指定数据库文件，拒绝指向运行中的默认生产库（带 -wal/-shm 活跃日志时同样拒绝）；
 *   · 默认只读干跑（`--dry-run`），不写库；
 *   · `--apply` 与 `--rollback` 均须显式指定 `--batch <id>` 与 `--reason <理由>`，只增不删，留痕可追溯。
 */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  closeOwnerRedundantMembers,
  planOwnerRedundantMemberClosure,
  rollbackOwnerRedundantMembers,
} from '../server/src/services/owner-member-closure.ts';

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

function assertOfflineCopy(dbPath) {
  if (!dbPath.trim()) {
    console.error('拒绝执行：必须通过 --db 指定离线副本路径（严禁直接操作默认运行库）。');
    process.exit(2);
  }
  const abs = resolve(dbPath);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    console.error(`数据库文件不存在或不是普通文件：${abs}`);
    process.exit(1);
  }
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${abs}${suffix}`;
    if (existsSync(sidecar) && statSync(sidecar).size > 0) {
      console.error(`拒绝执行：检测到非空 ${suffix} 文件（${sidecar}），请先对运行库做离线 checkpoint 副本再操作。`);
      process.exit(1);
    }
  }
  return abs;
}

const args = parseArgs(process.argv.slice(2));
const absDb = assertOfflineCopy(args.db);
const database = new DatabaseSync(absDb, args.mode === 'dry-run' ? { readOnly: true } : {});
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
  if (args.out) {
    const outAbs = resolve(args.out);
    if (!existsSync(dirname(outAbs))) {
      console.error(`输出目录不存在：${dirname(outAbs)}`);
      process.exit(1);
    }
    writeFileSync(outAbs, json, 'utf8');
  }
  process.stdout.write(json);
  if (!result.ok) process.exit(1);
} finally {
  database.close();
}
