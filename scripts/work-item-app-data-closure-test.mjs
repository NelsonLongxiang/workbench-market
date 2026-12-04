#!/usr/bin/env node
/** #1087 offline batches on a synthetic real schema; no production or external systems. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  APP_DATA_CLOSE_REASON,
  APP_DATA_CLOSURE_SOURCE,
  APP_DATA_MANIFEST_VERSION,
  previewAppDataClosure,
  updateAppDataClosure,
} from '../server/src/services/work-item-app-data-closure.ts';

const task = resolve('tmp/work-item-app-data-closure-test');
mkdirSync(task, { recursive: true });

// Deliberately minimal schema: exercise only the offline CLI contract, without
// starting the app, importing the global db or running close/undo.
function testDryRun() {
  const dir = mkdtempSync(join(task, 'preview-'));
  const ddl = `CREATE TABLE work_items(id TEXT PRIMARY KEY, source_kind TEXT, state TEXT, event_id INTEGER, source_ref TEXT,
      task_ids TEXT DEFAULT '[]', open_asks TEXT DEFAULT '[]', evidence TEXT DEFAULT '[]', outputs TEXT DEFAULT '{}',
      receipt_outcome TEXT DEFAULT '', receipt_at TEXT DEFAULT '', progress_summary TEXT DEFAULT '', progress_at TEXT DEFAULT '', title TEXT);
    CREATE TABLE work_item_log(item_id TEXT, seq INTEGER, fact TEXT, fact_source TEXT, fact_id TEXT,
      from_state TEXT, to_state TEXT, detail TEXT, rejected TEXT);
    CREATE TABLE workbench_events(id INTEGER, event_id TEXT, source TEXT, dispatch INTEGER, data_sha256 TEXT, routed TEXT);
    CREATE TABLE workbench_event_log(id INTEGER, event_id TEXT);
    CREATE TABLE work_item_attachments(event_id TEXT);
    CREATE TABLE work_item_requests(event_id TEXT);
    CREATE TABLE workbench_event_deliveries(event_id TEXT);`;
  function fixture(name, sql) {
    const file = join(dir, name + '.db');
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
    return file;
  }
  function run(file, refusal) {
    const bytes = () => ['', '-wal', '-shm', '-journal'].map(s => existsSync(file + s)
      ? createHash('sha256').update(readFileSync(file + s)).digest('hex') : null);
    const before = bytes();
    const out = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'dry-run', '--db', file], { encoding: 'utf8' });
    assert.deepEqual(bytes(), before, 'database and side-file presence/bytes must not change');
    assert.equal(out.error, undefined);
    if (refusal) {
      assert.equal(out.status, 1, out.stderr);
      assert.equal(out.stdout, '');
      assert.match(out.stderr, /NOT_RUN:/);
      assert.ok(out.stderr.includes(refusal), out.stderr);
      assert.ok(!out.stderr.includes(file), 'no local input path in the refusal');
      return;
    }
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  }
  const empty = fixture('validated empty', ddl);
  assert.deepEqual(run(empty), { mode: 'dry-run', reason: APP_DATA_CLOSE_REASON, matched: 0, sample_ids: [], skipped_by_reason: {} });
  console.log('PASS complete empty schema yields an unchanged zero-match snapshot');
  run(fixture('missing table', ddl + 'DROP TABLE workbench_event_deliveries;'), 'workbench_event_deliveries');
  run(fixture('missing field', ddl.replace(', rejected TEXT', '')), 'work_item_log.rejected');
  run(fixture('wrong type', ddl.replace('dispatch INTEGER', 'dispatch TEXT')), 'workbench_events.dispatch');
  run(fixture('wrong relation', ddl.replace('CREATE TABLE work_item_requests(event_id TEXT);',
    'CREATE VIEW work_item_requests AS SELECT CAST(NULL AS TEXT) AS event_id;')), 'work_item_requests');
  console.log('PASS empty snapshots with a missing table/column, wrong type or view produce NOT_RUN');

  const populated = fixture('checkpointed snapshot #1', 'PRAGMA journal_mode=WAL; ' + ddl + `
    INSERT INTO work_items (id, source_kind, state, event_id, source_ref, title) VALUES
      ('ok','app-data','draft',1,'e1','SYNTHETIC TITLE'),('untrusted','app-data','draft',2,'e2','SYNTHETIC TITLE'),
      ('seen','app-data','draft',3,'e3','SYNTHETIC TITLE'),('manual','app-data','draft',4,'e4','SYNTHETIC TITLE'),
      ('unknown','app-data','draft',5,'e5','SYNTHETIC TITLE'),('absent','app-data','draft',6,'e6','SYNTHETIC TITLE');
    INSERT INTO workbench_events (id,event_id,source,dispatch) VALUES
      (1,'e1','app-data',0),(2,'e2','app-data',0),(3,'e3','app-data',1),(4,'e4','app-data',0),(5,'e5','app-data','unknown');
    INSERT INTO work_item_log SELECT id,1,'create','workbench-events','create','draft','draft','{}','' FROM work_items;
    INSERT INTO work_item_log SELECT id,2,'note',CASE id WHEN 'manual' THEN 'human' ELSE 'workbench-events' END,
      'note','draft','draft',CASE id WHEN 'untrusted' THEN '{"note":"untrusted"}' ELSE '{"note":"undispatched"}' END,'' FROM work_items;`);
  assert.deepEqual(run(populated), { mode: 'dry-run', reason: APP_DATA_CLOSE_REASON, matched: 1, sample_ids: ['ok'],
    skipped_by_reason: { missing_or_other_source: 1, other_history: 1, dispatch_enabled: 1, invalid_dispatch_flag: 1, untrusted_note: 1 } });
  console.log('PASS checkpointed WAL-mode file remains unchanged; exact match and five skip reasons, no row content');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const file = fixture('copy' + suffix, ddl);
    writeFileSync(file + suffix, 'synthetic side file');
    run(file, suffix);
  }
  run(join(dir, 'missing.db'), '无法读取或核验离线副本');
  console.log('PASS side files and absent inputs fail closed without creating or changing files');

  // Manifest >20 items, immutable bytes, zero content/path leak, wx no-overwrite, and same-count drift detection.
  const manyRows = Array.from({ length: 25 }, (_, i) => {
    const k = String(i + 1).padStart(2, '0');
    return `INSERT INTO work_items (id, source_kind, state, event_id, source_ref, title) VALUES ('wi_${k}','app-data','draft',${i + 1},'ev_${k}','PRIVATE_TITLE_${k}');
      INSERT INTO workbench_events (id,event_id,source,dispatch,data_sha256,routed) VALUES (${i + 1},'ev_${k}','app-data',0,'${'a'.repeat(64)}','default');
      INSERT INTO work_item_log VALUES ('wi_${k}',1,'create','workbench-events','c_${k}','draft','draft','{}','');
      INSERT INTO work_item_log VALUES ('wi_${k}',2,'note','workbench-events','n_${k}','draft','draft','{"note":"undispatched"}','');`;
  }).join('\n');
  const large = fixture('manifest-25', 'PRAGMA journal_mode=WAL; ' + ddl + '\n' + manyRows);
  const hashLarge = () => ['', '-wal', '-shm', '-journal'].map(s => existsSync(large + s)
    ? createHash('sha256').update(readFileSync(large + s)).digest('hex') : null);
  const largeBefore = hashLarge();
  const dryLarge = run(large);
  assert.equal(dryLarge.matched, 25);
  assert.equal(dryLarge.sample_ids.length, 20, 'dry-run keeps 20-item sample cap');
  const manifestFile = join(dir, 'closure-manifest.json');
  const mOut = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'manifest', '--db', large, '--out', manifestFile], { encoding: 'utf8' });
  assert.equal(mOut.status, 0, mOut.stderr);
  assert.deepEqual(hashLarge(), largeBefore, 'manifest generation must not mutate snapshot or create sidecars');
  const summary = JSON.parse(mOut.stdout);
  assert.equal(summary.out_written, true);
  assert.equal(summary.matched, 25);
  assert.ok(!mOut.stdout.includes(large) && !mOut.stdout.includes(manifestFile), 'stdout summary must not leak local paths');
  const manifestRaw = readFileSync(manifestFile, 'utf8');
  assert.ok(!manifestRaw.includes('PRIVATE_TITLE') && !manifestRaw.includes(large), 'manifest must not leak titles or local paths');
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.version, APP_DATA_MANIFEST_VERSION);
  assert.equal(manifest.items.length, 25, 'manifest captures complete candidate set (>20)');
  assert.equal(manifest.snapshot.sha256, largeBefore[0]);
  assert.equal(manifest.rollback_plan.primary.kind, 'append-only-undo');
  assert.equal(manifest.rollback_plan.fallback.kind, 'cold-backup-restore');
  // Refusing to overwrite an existing frozen manifest file
  const overwriteOut = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'manifest', '--db', large, '--out', manifestFile], { encoding: 'utf8' });
  assert.notEqual(overwriteOut.status, 0, 'manifest --out must refuse overwriting an existing file');
  // verify-manifest exact match
  const vOk = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'verify-manifest', '--db', large, '--manifest', manifestFile], { encoding: 'utf8' });
  assert.equal(vOk.status, 0, vOk.stderr);
  assert.equal(JSON.parse(vOk.stdout).ok, true);
  assert.deepEqual(hashLarge(), largeBefore);
  // Tampered manifest fails closed
  const tamperedFile = join(dir, 'tampered-manifest.json');
  writeFileSync(tamperedFile, JSON.stringify({ ...manifest, items: manifest.items.slice(0, 24), matched: 24 }));
  const vTamper = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'verify-manifest', '--db', large, '--manifest', tamperedFile], { encoding: 'utf8' });
  assert.notEqual(vTamper.status, 0);
  // Same count (25), mutated item state (title changed) -> drift caught via pre_close_hash
  const driftedSameCount = join(dir, 'drifted-same-count.db');
  copyFileSync(large, driftedSameCount);
  {
    const conn = new DatabaseSync(driftedSameCount);
    try {
      conn.prepare("UPDATE work_items SET title = 'MUTATED_TITLE' WHERE id = 'wi_05'").run();
      conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    } finally { conn.close(); }
  }
  const vDrift = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'verify-manifest', '--db', driftedSameCount, '--manifest', manifestFile], { encoding: 'utf8' });
  assert.notEqual(vDrift.status, 0);
  const driftReport = JSON.parse(vDrift.stdout);
  assert.equal(driftReport.ok, false);
  assert.equal(driftReport.expected_matched, 25);
  assert.equal(driftReport.live_matched, 25);
  assert.deepEqual(driftReport.changed_ids, ['wi_05']);
  assert.deepEqual(driftReport.added_ids, []);
  assert.deepEqual(driftReport.removed_ids, []);
  console.log('PASS manifest captures >20 items immutably without leaks, refuses overwrite, and verify-manifest catches same-count drift');
}

testDryRun();
if (process.argv.includes('--dry-run-only')) process.exit(0);
const fixture = mkdtempSync(join(task, 'run-'));
process.env.DATA_DIR = fixture;
process.env.MARKET_PUBLIC_URL = 'http://market.synthetic.invalid';
const file = join(fixture, 'workbench-market.db');
const { db } = await import('../server/src/db.ts');
const { root } = await import('../server/src/root-context.ts');
const { initWorkbenchEvents } = await import('../server/src/workbench-events.ts');
const { WorkItemService, nextState } = await import('../server/src/services/work-item.ts');
initWorkbenchEvents();
let serial = 0, checks = 0;
const check = (name, fn) => { fn(); checks++; console.log('PASS ' + name); };
function seed(conn, opts = {}) {
  const n = ++serial, event = 'wbe-closure-' + n, id = 'wi_' + event;
  const eventId = Number(conn.prepare("INSERT INTO workbench_events (event_id,source,workbench,item,context_id,submitter_kind,submitter,form_version,data_sha256,dispatch,routed) VALUES (?,'app-data','synthetic-closure',?,?, 'unverified','private-person@example.invalid',1,?,?,'default')")
    .run(event, 'item:' + n, 'context:' + n, 'a'.repeat(64), opts.dispatch ?? 0).lastInsertRowid);
  const recorded = Number(conn.prepare("INSERT INTO workbench_event_log (event_id,actor,action,detail) VALUES (?,'market','recorded','{}')").run(event).lastInsertRowid);
  const queued = opts.note === false ? null : Number(conn.prepare("INSERT INTO workbench_event_log (event_id,actor,action,detail) VALUES (?,'market','queued','{}')").run(event).lastInsertRowid);
  conn.prepare("INSERT INTO work_items (id,title,created_by,source_kind,source_ref,event_id,context) VALUES (?,'FORBIDDEN TITLE','unverified:private-person@example.invalid',?,?,?,'{}')").run(id, opts.kind ?? 'app-data', event, eventId);
  conn.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail) VALUES (?,'create','workbench-events',?,'draft','draft','market','{}')").run(id, String(recorded));
  if (queued !== null) conn.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail) VALUES (?,'note','workbench-events',?,'draft','draft','market',?)")
    .run(id, String(queued), JSON.stringify({ note: opts.note ?? 'undispatched' }));
  return { id, event, eventId };
}
const good = [seed(db), seed(db), seed(db)];
const bad = [seed(db, { kind: 'task-center' }), seed(db, { note: 'untrusted' }), seed(db, { note: false }), seed(db, { dispatch: 1 }), seed(db, { dispatch: '' })];
const mismatch = seed(db); bad.push(mismatch);
db.prepare("UPDATE work_items SET source_ref='synthetic-other-source' WHERE id=?").run(mismatch.id);
const extra = seed(db); bad.push(extra);
db.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail) VALUES (?,'note','http:work-items','manual','draft','draft','user:synthetic','{\"text\":\"manual note\"}')").run(extra.id);
const active = seed(db); bad.push(active);
db.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail) VALUES (?,'submit','test','active','draft','held','market','{}')").run(active.id);
db.prepare("UPDATE work_items SET state='held' WHERE id=?").run(active.id);
const attachment = seed(db); bad.push(attachment);
db.prepare('INSERT INTO work_item_attachments(uploaded_by,name,mime,size,sha256,path,event_id,created_at) VALUES (?,?,?,?,?,?,?,?)').run('user:synthetic','private.txt','text/plain',0,'b'.repeat(64),'synthetic-no-file',attachment.event,'2026-01-01T00:00:00Z');
const request = seed(db); bad.push(request);
db.prepare('INSERT INTO work_item_requests VALUES (?,?,?,?,?,?)').run('user:synthetic','synthetic','c'.repeat(64),1,request.event,'2026-01-01T00:00:00Z');
const delivery = seed(db); bad.push(delivery);
db.prepare("INSERT INTO workbench_event_deliveries(event_id,target_team,target_url,caller_session,status) VALUES (?,'synthetic','http://127.0.0.1:1','market/synthetic','sent')").run(delivery.event);
const metadata = seed(db); bad.push(metadata);
db.prepare("UPDATE work_items SET evidence='[\"synthetic-evidence\"]' WHERE id=?").run(metadata.id);
const rejected = seed(db); bad.push(rejected);
db.prepare("INSERT INTO work_item_log(item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail,rejected) VALUES (?,'submit','http:work-items','rejected','draft','draft','user:synthetic','{}','not_allowed')").run(rejected.id);
const workItemsFiber = await root.plugin(WorkItemService);
const items = root.get('workItems');
for (let i = 0; i < 400 && items.backfillStatus().state !== 'done'; i++) await new Promise(resolve => setImmediate(resolve));
check('ordinary Fact path rejects migration commands', () => {
  const before = items.log(good[0].id).length;
  for (const kind of ['batch-close','batch-undo']) assert.deepEqual(items.apply(good[0].id, { kind, source: APP_DATA_CLOSURE_SOURCE, id: 'forged' }), { ok: false, reason: 'bad_fact' });
  assert.equal(items.get(good[0].id).state, 'draft');
  assert.equal(items.log(good[0].id).length, before);
  assert.equal(nextState('dropped', { kind: 'return', source: 'test', id: 'x' }), null);
});
check('raw state update still requires the latest fact', () => assert.throws(() => db.prepare("UPDATE work_items SET state='done' WHERE id=?").run(good[0].id), /只能经/));
check('real schema preview selects only three precise legacy drafts', () => assert.equal(previewAppDataClosure(db).matched, 3));
await workItemsFiber.dispose(); db.close();

const edit = fn => { const conn = new DatabaseSync(file); try { return fn(conn); } finally { conn.close(); } };
const read = fn => { const conn = new DatabaseSync(file, { readOnly: true }); try { return fn(conn); } finally { conn.close(); } };
const rows = table => read(conn => conn.prepare('SELECT * FROM ' + table).all().map(row => ({ ...row })));
const item = id => read(conn => ({ ...conn.prepare('SELECT * FROM work_items WHERE id=?').get(id) }));
const logs = id => read(conn => conn.prepare('SELECT * FROM work_item_log WHERE item_id=? ORDER BY seq').all(id));
const operate = (mode, batch, target = file) => spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs',mode,'--db',target,...(batch ? ['--batch',batch] : [])], { encoding: 'utf8' });
const run = (mode, batch, target = file) => { const out = operate(mode,batch,target); assert.equal(out.status,0,out.stderr); return JSON.parse(out.stdout); };
const bytes = () => ['', '-wal', '-shm'].map(s => existsSync(file+s) ? createHash('sha256').update(readFileSync(file+s)).digest('hex') : null);
const source = JSON.stringify([rows('workbench_events'), rows('workbench_event_log'), rows('workbench_event_deliveries')]);
const originalLogs = rows('work_item_log'), originalBad = bad.map(({ id }) => item(id));
// The offline CLI accepts only a stopped, complete, standalone file. Prove first that
// a running database (a writer connection open with its WAL active) is still refused
// and left untouched, then prepare the dry-run input the way a custodian would:
// checkpoint through a regular connection, close that connection, and hand the CLI an
// independent copy. No side file is deleted and no check is relaxed for the live file.
check('running database with an open writer and WAL is refused as a dry-run input and stays unchanged', () => {
  const writer = new DatabaseSync(file);
  let began = false;
  try {
    writer.exec('BEGIN IMMEDIATE'); began = true;
    writer.prepare('UPDATE work_items SET title = title WHERE id = ?').run(good[0].id);
    assert.ok(existsSync(file + '-wal'), 'the open writer keeps the database in WAL mode');
    // The open writer locks -shm on Windows, so only the main file and WAL are hashed here.
    const unlockedBytes = () => ['', '-wal'].map(s => existsSync(file + s) ? createHash('sha256').update(readFileSync(file + s)).digest('hex') : null);
    const before = unlockedBytes(), out = operate('dry-run');
    assert.equal(out.status, 1, out.stderr); assert.equal(out.stdout, '');
    assert.match(out.stderr, /NOT_RUN: 离线副本存在 SQLite 侧文件/);
    assert.ok(!out.stderr.includes(file), 'no local input path in the refusal');
    assert.deepEqual(unlockedBytes(), before);
  } finally { if (began) writer.exec('ROLLBACK'); writer.close(); }
});
const snapshot = join(fixture, 'dry-run-snapshot.db');
{
  const conn = new DatabaseSync(file);
  try {
    const checkpoint = conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.equal(checkpoint.busy, 0, 'checkpoint must complete before the dry-run copy is taken');
  } finally { conn.close(); }
  copyFileSync(file, snapshot);
}
const snapshotBytes = () => ['', '-wal', '-shm', '-journal'].map(s => existsSync(snapshot + s) ? createHash('sha256').update(readFileSync(snapshot + s)).digest('hex') : null);
check('dry-run does not change DB/WAL/SHM bytes or leak content', () => {
  const before = bytes(), copy = snapshotBytes(), out = run('dry-run', undefined, snapshot);
  assert.equal(out.matched,3); assert.deepEqual(bytes(),before); assert.deepEqual(snapshotBytes(),copy);
  assert.equal(existsSync(snapshot + '-wal') || existsSync(snapshot + '-shm'), false);
  assert.ok(!JSON.stringify(out).includes('private-person')); assert.ok(!JSON.stringify(out).includes('FORBIDDEN'));
});
check('CLI rejects missing, relative or invalid target and batch', () => {
  assert.notEqual(operate('close', '../bad').status,0);
  assert.notEqual(operate('close','bad', 'relative.db').status,0);
  assert.notEqual(operate('close','good', join(fixture,'missing.db')).status,0);
  assert.ok(!existsSync(join(fixture,'missing.db')));
});
check('close appends exact facts and immutable batch receipt', () => {
  const out = run('close','synthetic-b1'); assert.equal(out.changed,3);
  for (const { id } of good) {
    assert.equal(item(id).state,'dropped'); assert.equal(item(id).receipt_outcome,''); assert.equal(item(id).receipt_at,'');
    const last = logs(id).at(-1); assert.equal(last.fact,'batch-close'); assert.equal(last.rejected,'');
    assert.equal(JSON.parse(last.detail).reason,APP_DATA_CLOSE_REASON);
  }
  assert.deepEqual(bad.map(({ id }) => item(id)),originalBad);
  assert.deepEqual(rows('work_item_log').slice(0,originalLogs.length),originalLogs);
  assert.equal(JSON.stringify([rows('workbench_events'),rows('workbench_event_log'),rows('workbench_event_deliveries')]),source);
});
// Restart the real app after offline maintenance, using the shared bounded environment retry contract.
async function startReader() {
  const port = await freePort(), admin = 'synthetic-app-data-closure-admin';
  const child = spawn(process.execPath, ['server/src/index.ts'], { cwd: process.cwd(),
    env: { ...process.env, DATA_DIR: fixture, PORT: String(port), WM_CONTROL_PORT: '0', ADMIN_TOKEN: admin, NODE_ENV: 'test', WM_LOGIN_GATE: 'off', MCP_GATEWAY_ENABLED: 'off' }, stdio: ['ignore','pipe','pipe'] });
  const exited = once(child,'exit');
  let output = ''; const collect = b => { output = (output + b).slice(-64000); };
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  const stop = async () => { if (child.exitCode===null && child.signalCode===null) child.kill('SIGTERM'); await exited; };
  const base = 'http://127.0.0.1:' + port;
  try {
    const deadline = Date.now()+15000;
    while (Date.now()<deadline && child.exitCode===null && child.signalCode===null) {
      try { if ((await fetch(base+'/api/health',{signal:AbortSignal.timeout(500)})).ok) return {base,admin,stop}; } catch {}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw instanceStartError('收口后的合成实例未就绪',output);
  } catch(error) { await stop(); throw error; }
}
const reader = await startWithEnvironmentRetry(startReader,{label:'收口读回实例'});
try {
  for (const { id } of good) {
    const response = await fetch(reader.base+'/api/work-items/'+encodeURIComponent(id), { headers: { 'X-Admin-Token': reader.admin } });
    const body = await response.json(); assert.equal(response.status,200,JSON.stringify(body));
    assert.equal((body.item ?? body).state,'dropped');
  }
  checks++; console.log('PASS real HTTP restart/backfill keeps the offline closed state');
} finally { await reader.stop(); }
check('show is readonly and repeated close is idempotent', () => {
  const count = rows('work_item_log').length, before = bytes(), shown = run('show','synthetic-b1');
  assert.deepEqual(shown.items.map(row => row.id),good.map(row => row.id)); assert.equal(shown.status,'closed');
  assert.deepEqual(bytes(),before); assert.equal(run('close','synthetic-b1').changed,0); assert.equal(rows('work_item_log').length,count);
});
check('empty batch keeps its identity even after a new match appears', () => {
  assert.equal(run('close','empty').changed,0);
  const later = edit(conn => seed(conn));
  assert.equal(run('close','empty').changed,0); assert.equal(item(later.id).state,'draft');
  assert.equal(run('close','later').changed,1); assert.equal(run('undo','later').changed,1);
});
check('undo is append-only and cannot reuse the same batch', () => {
  const before = rows('work_item_log').length;
  assert.equal(run('undo','synthetic-b1').changed,3);
  for (const { id } of good) { assert.equal(item(id).state,'draft'); assert.equal(logs(id).at(-1).fact,'batch-undo'); }
  assert.equal(rows('work_item_log').length,before+3); assert.equal(run('undo','synthetic-b1').changed,0);
  assert.notEqual(operate('close','synthetic-b1').status,0); assert.notEqual(operate('undo','unknown').status,0);
});
const conflicts = edit(conn => [seed(conn),seed(conn)]);
run('close','conflict');
check('a late fact makes undo fail atomically, preserving both closed items', () => {
  edit(conn => conn.prepare("INSERT INTO work_item_log(item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail,rejected) VALUES (?,'submit','http:work-items','late','dropped','dropped','user:synthetic',?,'terminal')").run(conflicts[1].id,JSON.stringify({kind:'submit',source:'http:work-items',id:'late',actor:'user:synthetic',dispatch_open:true})));
  const before = rows('work_item_log');
  assert.notEqual(operate('undo','conflict').status,0);
  assert.ok(conflicts.every(({ id }) => item(id).state==='dropped')); assert.deepEqual(rows('work_item_log'),before);
});
const changed = edit(conn => [seed(conn),seed(conn)]); run('close','changed');
check('metadata drift without a new log also prevents the whole inverse', () => {
  edit(conn => conn.prepare("UPDATE work_items SET title='changed after close' WHERE id=?").run(changed[1].id));
  assert.notEqual(operate('undo','changed').status,0); assert.ok(changed.every(({ id }) => item(id).state==='dropped'));
});
check('batch receipts and item log cannot be rewritten or deleted', () => {
  edit(conn => {
    assert.throws(() => conn.exec("UPDATE work_item_closure_batches SET reason='x'"), /只增/);
    assert.throws(() => conn.exec('DELETE FROM work_item_closure_batches'), /只增/);
    assert.throws(() => conn.exec('INSERT OR REPLACE INTO work_item_closure_batches SELECT * FROM work_item_closure_batches'), /只增/);
    assert.throws(() => conn.exec("UPDATE work_item_log SET detail='{}'"), /只增/);
    assert.throws(() => conn.exec('DELETE FROM work_item_log'), /只增/);
  });
});
const sourceChanged = edit(conn => [seed(conn),seed(conn)]); run('close','source-changed');
check('new source activity before projection blocks the complete inverse', () => {
  edit(conn => conn.prepare("INSERT INTO workbench_event_log(event_id,actor,action,detail) VALUES (?,'market','synthetic-new-fact','{}')").run(sourceChanged[1].event));
  assert.notEqual(operate('undo','source-changed').status,0);
  assert.ok(sourceChanged.every(({ id }) => item(id).state==='dropped'));
});
const rollback = edit(conn => [seed(conn),seed(conn)]);
check('a second-member write failure rolls back the entire close and receipt', () => {
  edit(conn => conn.exec("CREATE TRIGGER synthetic_fail_second_close BEFORE INSERT ON work_item_log WHEN NEW.fact_id='rollback:close' AND (SELECT COUNT(*) FROM work_item_log WHERE fact_source='market:app-data-closure' AND fact_id='rollback:close')=1 BEGIN SELECT RAISE(ABORT,'synthetic rejection'); END"));
  const beforeItems=rows('work_items'), beforeLogs=rows('work_item_log'), beforeBatches=rows('work_item_closure_batches');
  assert.notEqual(operate('close','rollback').status,0);
  assert.deepEqual(rows('work_items'),beforeItems); assert.deepEqual(rows('work_item_log'),beforeLogs); assert.deepEqual(rows('work_item_closure_batches'),beforeBatches);
  edit(conn => conn.exec('DROP TRIGGER synthetic_fail_second_close'));
});

// Full real-schema manifest -> verify-manifest -> close --manifest (drift refusal + match) -> show -> undo round-trip.
{
  const runCli = (args) => spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', ...args], { encoding: 'utf8' });
  const snapForManifest = join(fixture, 'manifest-roundtrip-snapshot.db');
  const mPath = join(fixture, 'real-schema-manifest.json');
  const mItems = rollback;
  edit(conn => {
    const cp = conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.equal(cp.busy, 0);
  });
  copyFileSync(file, snapForManifest);

  check('real-schema manifest + verify-manifest succeeds on checkpointed snapshot', () => {
    const mOut = runCli(['manifest', '--db', snapForManifest, '--out', mPath]);
    assert.equal(mOut.status, 0, mOut.stderr);
    const parsed = JSON.parse(readFileSync(mPath, 'utf8'));
    assert.equal(parsed.matched, mItems.length);
    assert.deepEqual(parsed.items.map(r => r.id), mItems.map(r => r.id).sort());
    const vOut = runCli(['verify-manifest', '--db', snapForManifest, '--manifest', mPath]);
    assert.equal(vOut.status, 0, vOut.stderr);
    assert.equal(JSON.parse(vOut.stdout).ok, true);
  });

  check('close --manifest refuses same-count drifted candidate set with zero writes', () => {
    // Mutate one item title without changing candidate count -> pre_close_hash drifts
    edit(conn => conn.prepare("UPDATE work_items SET title = 'DRIFTED_BEFORE_CLOSE' WHERE id = ?").run(mItems[0].id));
    const beforeItems = rows('work_items'), beforeLogs = rows('work_item_log'), beforeBatches = rows('work_item_closure_batches');
    const cOut = runCli(['close', '--db', file, '--batch', 'manifest-drift', '--manifest', mPath]);
    assert.notEqual(cOut.status, 0);
    assert.match(cOut.stderr, /漂移/);
    assert.deepEqual(rows('work_items'), beforeItems);
    assert.deepEqual(rows('work_item_log'), beforeLogs);
    assert.deepEqual(rows('work_item_closure_batches'), beforeBatches);
    // Restore original title so we can generate a fresh matching manifest and execute the full round-trip
    edit(conn => conn.prepare("UPDATE work_items SET title = 'FORBIDDEN TITLE' WHERE id = ?").run(mItems[0].id));
  });

  check('close --manifest succeeds on exact match, is idempotent with same manifest, rejects mismatched manifest, and undo restores cleanly', () => {
    const cOut = runCli(['close', '--db', file, '--batch', 'manifest-ok', '--manifest', mPath]);
    assert.equal(cOut.status, 0, cOut.stderr);
    const closedRes = JSON.parse(cOut.stdout);
    assert.equal(closedRes.changed, mItems.length);
    assert.equal(closedRes.manifest_verified, true);
    for (const { id } of mItems) assert.equal(item(id).state, 'dropped');
    // Same batch + same manifest -> idempotent repeat
    const repeatOut = runCli(['close', '--db', file, '--batch', 'manifest-ok', '--manifest', mPath]);
    assert.equal(repeatOut.status, 0, repeatOut.stderr);
    assert.equal(JSON.parse(repeatOut.stdout).repeated, true);
    // Same batch + different (empty) manifest -> rejected
    const emptySnap = join(fixture, 'after-close-snapshot.db');
    edit(conn => { conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); });
    copyFileSync(file, emptySnap);
    const emptyManifestPath = join(fixture, 'empty-manifest.json');
    assert.equal(runCli(['manifest', '--db', emptySnap, '--out', emptyManifestPath]).status, 0);
    const mismatchRepeat = runCli(['close', '--db', file, '--batch', 'manifest-ok', '--manifest', emptyManifestPath]);
    assert.notEqual(mismatchRepeat.status, 0);
    // show -> undo -> show
    assert.equal(run('show', 'manifest-ok').status, 'closed');
    assert.equal(run('undo', 'manifest-ok').changed, mItems.length);
    assert.equal(run('show', 'manifest-ok').status, 'undone');
    for (const { id } of mItems) assert.equal(item(id).state, 'draft');
  });
}
console.log('work-item-app-data-closure-test: ' + checks + ' PASS');
