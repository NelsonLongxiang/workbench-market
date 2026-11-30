#!/usr/bin/env node
/** #1087 offline maintenance. close/undo require stopped writers, a cold backup and the original production authorization. */
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertAppDataClosureBatch, previewAppDataClosure, showAppDataClosure, updateAppDataClosure } from '../server/src/services/work-item-app-data-closure.ts';

function main([mode, pathFlag, file, batchFlag, batch, ...rest]) {
  const dry = mode === 'dry-run', show = mode === 'show';
  if (!['dry-run', 'show', 'close', 'undo'].includes(mode) || pathFlag !== '--db' || !file || !isAbsolute(file) || rest.length
    || (dry ? batchFlag !== undefined : batchFlag !== '--batch' || !batch)) {
    throw new Error('用法：work-item-app-data-closure.mjs dry-run --db <绝对数据库路径> | show|close|undo --db <绝对数据库路径> --batch <批次号>');
  }
  if (!dry) assertAppDataClosureBatch(batch);
  if (!statSync(file).isFile()) throw new Error('指定的数据库路径不是普通文件');
  const db = new DatabaseSync(file, { readOnly: dry || show, timeout: 5000 });
  try { console.log(JSON.stringify(dry ? previewAppDataClosure(db) : show ? showAppDataClosure(db, batch) : updateAppDataClosure(db, mode, batch), null, 2)); }
  finally { db.close(); }
}
try { main(process.argv.slice(2)); }
catch (error) { console.error('[work-item-app-data-closure] ' + error.message); process.exitCode = 1; }
