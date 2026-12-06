#!/usr/bin/env node
/** #1087 offline maintenance. close/undo require stopped writers, a cold backup and the original production authorization. */
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  assertAppDataClosureBatch,
  buildAppDataClosureManifest,
  checkAppDataClosureUndo,
  isAppDataClosureScope,
  parseAppDataClosureManifest,
  previewAppDataClosure,
  showAppDataClosure,
  updateAppDataClosure,
  verifyAppDataClosureManifest,
} from '../server/src/services/work-item-app-data-closure.ts';

const USAGE = '用法：work-item-app-data-closure.mjs dry-run --db <绝对数据库路径> [--scope notify-only|notify-unverified]'
  + ' | manifest --db <绝对数据库路径> [--out <绝对输出路径>] [--scope notify-only|notify-unverified]'
  + ' | verify-manifest --db <绝对数据库路径> --manifest <绝对清单路径>'
  + ' | show --db <绝对数据库路径> --batch <批次号>'
  + ' | undo-check --db <绝对数据库路径> --batch <批次号>'
  + ' | close --db <绝对数据库路径> --batch <批次号> [--manifest <绝对清单路径>] [--scope notify-only|notify-unverified]'
  + ' | undo --db <绝对数据库路径> --batch <批次号>';
// The default scope is the original criterion; the extended class must be named explicitly.
function scopeOf(flags) {
  const scope = flags.get('--scope');
  if (scope === undefined) return 'notify-only';
  if (!isAppDataClosureScope(scope)) throw new Error(USAGE);
  return scope;
}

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

async function withImmutableSnapshot(file, fn) {
  const snapshot = realpathSync(file);
  const st = statSync(snapshot);
  if (!st.isFile()) throw new Error('NOT_RUN: 指定的副本不是普通文件');
  assertNoSidecars(snapshot);
  const before = await fingerprint(snapshot);
  // SQLite can create WAL/SHM even on some read-only opens. Immutable tells it
  // not to do so; the caller must supply a stopped, complete, standalone copy.
  assertNoSidecars(snapshot);
  const uri = pathToFileURL(snapshot);
  uri.searchParams.set('immutable', '1');
  const db = new DatabaseSync(uri, { readOnly: true, timeout: 5000 });
  let result;
  try { result = fn(db, { sha256: before, bytes: st.size }); }
  finally { db.close(); }
  const after = await fingerprint(snapshot);
  assertNoSidecars(snapshot);
  if (before !== after || realpathSync(file) !== snapshot) throw new Error('NOT_RUN: 演练副本已变化');
  return result;
}

function parseFlags(argv) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined || value.startsWith('--') || flags.has(key)) {
      throw new Error(USAGE);
    }
    flags.set(key, value);
  }
  return flags;
}

function assertOnlyFlags(flags, allowed) {
  for (const key of flags.keys()) {
    if (!allowed.includes(key)) throw new Error(USAGE);
  }
}

function loadManifest(manifestPath) {
  if (!manifestPath || !isAbsolute(manifestPath)) throw new Error('清单路径须为绝对路径');
  if (!statSync(manifestPath).isFile()) throw new Error('指定的清单路径不是普通文件');
  let parsed;
  try { parsed = JSON.parse(readFileSync(manifestPath, 'utf8')); }
  catch { throw new Error('收口清单不是合法 JSON'); }
  return parseAppDataClosureManifest(parsed);
}

async function main([mode, ...rest]) {
  if (!['dry-run', 'manifest', 'verify-manifest', 'show', 'undo-check', 'close', 'undo'].includes(mode)) {
    throw new Error(USAGE);
  }
  const flags = parseFlags(rest);
  const file = flags.get('--db');
  if (!file || !isAbsolute(file)) throw new Error(USAGE);

  if (mode === 'dry-run') {
    assertOnlyFlags(flags, ['--db', '--scope']);
    const scope = scopeOf(flags);
    try { console.log(JSON.stringify(await withImmutableSnapshot(file, db => previewAppDataClosure(db, scope)), null, 2)); }
    catch (error) {
      // Known schema/input diagnostics name only fixed table/column/suffix literals.
      throw new Error(error instanceof Error && error.message.startsWith('NOT_RUN:') ? error.message : 'NOT_RUN: 无法读取或核验离线副本');
    }
    return;
  }

  if (mode === 'manifest') {
    assertOnlyFlags(flags, ['--db', '--out', '--scope']);
    const scope = scopeOf(flags);
    const outPath = flags.get('--out');
    if (outPath !== undefined && !isAbsolute(outPath)) throw new Error('清单输出路径须为绝对路径');
    let manifest;
    try {
      manifest = await withImmutableSnapshot(file, (db, meta) => buildAppDataClosureManifest(db, meta, Date.now(), scope));
    } catch (error) {
      throw new Error(error instanceof Error && error.message.startsWith('NOT_RUN:') ? error.message : 'NOT_RUN: 无法读取或核验离线副本');
    }
    if (outPath !== undefined) {
      // Fail closed: never overwrite an already-frozen manifest file.
      writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      console.log(JSON.stringify({
        mode: 'manifest',
        version: manifest.version,
        scope: manifest.scope,
        out_written: true,
        matched: manifest.matched,
        candidate_set_sha256: manifest.candidate_set_sha256,
        snapshot: manifest.snapshot,
      }, null, 2));
      return;
    }
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  if (mode === 'verify-manifest') {
    assertOnlyFlags(flags, ['--db', '--manifest']);
    const manifestPath = flags.get('--manifest');
    if (!manifestPath) throw new Error(USAGE);
    const manifest = loadManifest(manifestPath);
    let result;
    try {
      result = await withImmutableSnapshot(file, db => verifyAppDataClosureManifest(db, manifest));
    } catch (error) {
      throw new Error(error instanceof Error && error.message.startsWith('NOT_RUN:') ? error.message : 'NOT_RUN: 无法读取或核验离线副本');
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  const batch = flags.get('--batch');
  if (!batch) throw new Error(USAGE);
  assertAppDataClosureBatch(batch);

  if (mode === 'show') {
    assertOnlyFlags(flags, ['--db', '--batch']);
    if (!statSync(file).isFile()) throw new Error('指定的数据库路径不是普通文件');
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try { console.log(JSON.stringify(showAppDataClosure(db, batch), null, 2)); }
    finally { db.close(); }
    return;
  }

  if (mode === 'undo-check') {
    assertOnlyFlags(flags, ['--db', '--batch']);
    if (!statSync(file).isFile()) throw new Error('指定的数据库路径不是普通文件');
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try {
      const result = checkAppDataClosureUndo(db, batch);
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    } finally { db.close(); }
    return;
  }

  if (mode === 'close') {
    assertOnlyFlags(flags, ['--db', '--batch', '--manifest', '--scope']);
    const manifestPath = flags.get('--manifest');
    const manifest = manifestPath !== undefined ? loadManifest(manifestPath) : undefined;
    const scope = scopeOf(flags);
    if (!statSync(file).isFile()) throw new Error('指定的数据库路径不是普通文件');
    const db = new DatabaseSync(file, { readOnly: false, timeout: 5000 });
    // With a manifest its own scope governs unless the caller names one too (then they must agree).
    try { console.log(JSON.stringify(updateAppDataClosure(db, 'close', batch, Date.now(), manifest ? { manifest, ...(flags.has('--scope') ? { scope } : {}) } : { scope }), null, 2)); }
    finally { db.close(); }
    return;
  }

  assertOnlyFlags(flags, ['--db', '--batch']);
  if (!statSync(file).isFile()) throw new Error('指定的数据库路径不是普通文件');
  const db = new DatabaseSync(file, { readOnly: false, timeout: 5000 });
  try { console.log(JSON.stringify(updateAppDataClosure(db, 'undo', batch), null, 2)); }
  finally { db.close(); }
}
try { await main(process.argv.slice(2)); }
catch (error) { console.error('[work-item-app-data-closure] ' + error.message); process.exitCode = 1; }
