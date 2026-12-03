#!/usr/bin/env node
/** #1087 offline maintenance. close/undo require stopped writers, a cold backup and the original production authorization. */
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertAppDataClosureBatch, previewAppDataClosure, showAppDataClosure, updateAppDataClosure } from '../server/src/services/work-item-app-data-closure.ts';

function assertNoSidecars(file) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) {
      throw new Error('NOT_RUN: 离线副本存在 SQLite 侧文件 ' + suffix + '；请由保管方提供完整单文件快照');
    }
  }
}

async function fingerprint(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function dryRun(file) {
  const snapshot = realpathSync(file);
  if (!statSync(snapshot).isFile()) throw new Error('NOT_RUN: 指定的副本不是普通文件');
  assertNoSidecars(snapshot);
  const before = await fingerprint(snapshot);
  // SQLite can create WAL/SHM even on some read-only opens. Immutable tells it
  // not to do so; the caller must supply a stopped, complete, standalone copy.
  assertNoSidecars(snapshot);
  const uri = pathToFileURL(snapshot);
  uri.searchParams.set('immutable', '1');
  const db = new DatabaseSync(uri, { readOnly: true, timeout: 5000 });
  let result;
  try { result = previewAppDataClosure(db); }
  finally { db.close(); }
  const after = await fingerprint(snapshot);
  assertNoSidecars(snapshot);
  if (before !== after || realpathSync(file) !== snapshot) throw new Error('NOT_RUN: 演练副本已变化');
  return result;
}

async function main([mode, pathFlag, file, batchFlag, batch, ...rest]) {
  const dry = mode === 'dry-run', show = mode === 'show';
  if (!['dry-run', 'show', 'close', 'undo'].includes(mode) || pathFlag !== '--db' || !file || !isAbsolute(file) || rest.length
    || (dry ? batchFlag !== undefined : batchFlag !== '--batch' || !batch)) {
    throw new Error('用法：work-item-app-data-closure.mjs dry-run --db <绝对数据库路径> | show|close|undo --db <绝对数据库路径> --batch <批次号>');
  }
  if (!dry) assertAppDataClosureBatch(batch);
  if (dry) {
    try { console.log(JSON.stringify(await dryRun(file), null, 2)); }
    catch (error) {
      // Known schema/input diagnostics name only fixed table/column/suffix literals.
      throw new Error(error instanceof Error && error.message.startsWith('NOT_RUN:') ? error.message : 'NOT_RUN: 无法读取或核验离线副本');
    }
    return;
  }
  if (!statSync(file).isFile()) throw new Error('指定的数据库路径不是普通文件');
  const db = new DatabaseSync(file, { readOnly: show, timeout: 5000 });
  try { console.log(JSON.stringify(show ? showAppDataClosure(db, batch) : updateAppDataClosure(db, mode, batch), null, 2)); }
  finally { db.close(); }
}
try { await main(process.argv.slice(2)); }
catch (error) { console.error('[work-item-app-data-closure] ' + error.message); process.exitCode = 1; }
