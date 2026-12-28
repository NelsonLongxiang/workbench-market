#!/usr/bin/env node
/** #1087 offline batches on a synthetic real schema; no production or external systems. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { tidy } from './lib/tidy-dirs.mjs';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  APP_DATA_CLOSE_REASON,
  APP_DATA_CLOSE_REASON_UNVERIFIED,
  APP_DATA_CLOSURE_SOURCE,
  APP_DATA_MANIFEST_VERSION,
  computeCandidateSetSha256,
  previewAppDataClosure,
  updateAppDataClosure,
} from '../server/src/services/work-item-app-data-closure.ts';

const task = resolve('tmp/work-item-app-data-closure-test');
mkdirSync(task, { recursive: true });

// Deliberately minimal schema: exercise only the offline CLI contract, without
// starting the app, importing the global db or running close/undo.
function testDryRun() {
  const dir = tidy(mkdtempSync(join(task, 'preview-')));
  const ddl = `CREATE TABLE work_items(id TEXT PRIMARY KEY, source_kind TEXT, state TEXT, event_id INTEGER, source_ref TEXT,
      task_ids TEXT DEFAULT '[]', open_asks TEXT DEFAULT '[]', evidence TEXT DEFAULT '[]', outputs TEXT DEFAULT '{}',
      receipt_outcome TEXT DEFAULT '', receipt_at TEXT DEFAULT '', progress_summary TEXT DEFAULT '', progress_at TEXT DEFAULT '', title TEXT);
    CREATE TABLE work_item_log(item_id TEXT, seq INTEGER, fact TEXT, fact_source TEXT, fact_id TEXT,
      from_state TEXT, to_state TEXT, detail TEXT, rejected TEXT);
    CREATE TABLE workbench_events(id INTEGER, event_id TEXT, source TEXT, dispatch INTEGER, data_sha256 TEXT, routed TEXT, submitter_kind TEXT);
    CREATE TABLE workbench_event_log(id INTEGER, event_id TEXT);
    CREATE TABLE work_item_attachments(event_id TEXT);
    CREATE TABLE work_item_requests(event_id TEXT);
    CREATE TABLE workbench_event_deliveries(event_id TEXT, status TEXT, sent_at TEXT DEFAULT '', decision TEXT DEFAULT '');`;
  function fixture(name, sql) {
    const file = join(dir, name + '.db');
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
    return file;
  }
  function run(file, refusal, scope) {
    const bytes = () => ['', '-wal', '-shm', '-journal'].map(s => existsSync(file + s)
      ? createHash('sha256').update(readFileSync(file + s)).digest('hex') : null);
    const before = bytes();
    const out = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'dry-run', '--db', file, ...(scope ? ['--scope', scope] : [])], { encoding: 'utf8' });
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
  assert.deepEqual(run(empty), { mode: 'dry-run', scope: 'notify-only', reason: APP_DATA_CLOSE_REASON, matched: 0, sample_ids: [], skipped_by_reason: {} });
  console.log('PASS complete empty schema yields an unchanged zero-match snapshot');
  run(fixture('missing table', ddl + 'DROP TABLE workbench_event_deliveries;'), 'workbench_event_deliveries');
  run(fixture('missing field', ddl.replace(', rejected TEXT', '')), 'work_item_log.rejected');
  run(fixture('missing submitter field', ddl.replace(', submitter_kind TEXT', '')), 'workbench_events.submitter_kind');
  run(fixture('missing delivery status', ddl.replace('status TEXT, sent_at TEXT', 'sent_at TEXT')), 'workbench_event_deliveries.status');
  run(fixture('missing delivery sent_at', ddl.replace(', sent_at TEXT DEFAULT \'\', decision TEXT DEFAULT \'\')', ', decision TEXT DEFAULT \'\')')), 'workbench_event_deliveries.sent_at');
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
  assert.deepEqual(run(populated), { mode: 'dry-run', scope: 'notify-only', reason: APP_DATA_CLOSE_REASON, matched: 1, sample_ids: ['ok'],
    skipped_by_reason: { missing_or_other_source: 1, other_history: 1, dispatch_enabled: 1, invalid_dispatch_flag: 1, untrusted_note: 1 } });
  console.log('PASS checkpointed WAL-mode file remains unchanged; exact match and five skip reasons, no row content');
  // notify-unverified is a disjoint class: the untrusted note must be there, and the source submitter must be unverified.
  const unverified = fixture('unverified-notify', 'PRAGMA journal_mode=WAL; ' + ddl + `
    INSERT INTO work_items (id, source_kind, state, event_id, source_ref, title) VALUES
      ('uv_ok','app-data','draft',1,'e1','SYNTHETIC TITLE'),('uv_verified','app-data','draft',2,'e2','SYNTHETIC TITLE'),
      ('uv_unknown','app-data','draft',3,'e3','SYNTHETIC TITLE'),('uv_only_undispatched','app-data','draft',4,'e4','SYNTHETIC TITLE'),
      ('uv_other_note','app-data','draft',5,'e5','SYNTHETIC TITLE'),('uv_dispatch','app-data','draft',6,'e6','SYNTHETIC TITLE'),
      ('uv_live_delivery','app-data','draft',7,'e7','SYNTHETIC TITLE'),('uv_attachment','app-data','draft',8,'e8','SYNTHETIC TITLE'),
      ('uv_receipt_outcome','app-data','draft',9,'e9','SYNTHETIC TITLE'),('uv_progress','app-data','draft',10,'e10','SYNTHETIC TITLE');
    INSERT INTO workbench_events (id,event_id,source,dispatch,submitter_kind) VALUES
      (1,'e1','app-data',0,'unverified'),(2,'e2','app-data',0,'human'),(3,'e3','app-data',0,NULL),
      (4,'e4','app-data',0,'unverified'),(5,'e5','app-data',0,'unverified'),(6,'e6','app-data',1,'unverified'),
      (7,'e7','app-data',0,'unverified'),(8,'e8','app-data',0,'unverified'),(9,'e9','app-data',0,'unverified'),(10,'e10','app-data',0,'unverified');
    INSERT INTO workbench_event_deliveries (event_id,status) VALUES ('e1','dead'),('e7','sent');
    INSERT INTO work_item_attachments (event_id) VALUES ('e8');
    INSERT INTO work_item_log SELECT id,1,'create','workbench-events','create','draft','draft','{}','' FROM work_items;
    INSERT INTO work_item_log SELECT id,2,'note','workbench-events','n1','draft','draft','{"note":"undispatched"}','' FROM work_items;
    INSERT INTO work_item_log SELECT id,3,'note','workbench-events','n2','draft','draft','{"note":"untrusted"}',''
      FROM work_items WHERE id IN ('uv_ok','uv_verified','uv_unknown','uv_dispatch','uv_live_delivery','uv_attachment','uv_receipt_outcome','uv_progress');
    UPDATE work_items SET receipt_at = '2026-01-01 00:00:00' WHERE id = 'uv_ok';
    UPDATE work_items SET receipt_at = '2026-01-01 00:00:00', receipt_outcome = 'accepted' WHERE id = 'uv_receipt_outcome';
    UPDATE work_items SET progress_summary = 'synthetic' WHERE id = 'uv_progress';
    INSERT INTO work_item_log VALUES ('uv_other_note',3,'note','workbench-events','n3','draft','draft','{"note":"manual"}','');`);
  assert.deepEqual(run(unverified), { mode: 'dry-run', scope: 'notify-only', reason: APP_DATA_CLOSE_REASON, matched: 1, sample_ids: ['uv_only_undispatched'],
    skipped_by_reason: { untrusted_note: 8, other_note: 1 } });
  assert.deepEqual(run(unverified, undefined, 'notify-unverified'), { mode: 'dry-run', scope: 'notify-unverified', reason: APP_DATA_CLOSE_REASON_UNVERIFIED,
    matched: 1, sample_ids: ['uv_ok'],
    skipped_by_reason: { verified_submitter: 1, unknown_submitter: 1, no_untrusted_note: 1, other_note: 1, dispatch_enabled: 1, live_delivery: 1, linked_activity: 1, activity_metadata: 2 } });
  {
    const bytes = () => ['', '-wal', '-shm', '-journal'].map(s => existsSync(unverified + s) ? createHash('sha256').update(readFileSync(unverified + s)).digest('hex') : null);
    const before = bytes(), out = spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs', 'dry-run', '--db', unverified, '--scope', 'everything'], { encoding: 'utf8' });
    assert.equal(out.status, 1); assert.equal(out.stdout, ''); assert.match(out.stderr, /用法/); assert.deepEqual(bytes(), before);
  }
  // Under the default scope a dead delivery is still linked activity; under notify-unverified only dead deliveries are carried along.
  const legacyDead = fixture('legacy-dead-delivery', 'PRAGMA journal_mode=WAL; ' + ddl + `
    INSERT INTO work_items (id, source_kind, state, event_id, source_ref, title) VALUES ('ok','app-data','draft',1,'e1','SYNTHETIC TITLE');
    INSERT INTO workbench_events (id,event_id,source,dispatch,submitter_kind) VALUES (1,'e1','app-data',0,'unverified');
    INSERT INTO workbench_event_deliveries (event_id,status) VALUES ('e1','dead');
    INSERT INTO work_item_log VALUES ('ok',1,'create','workbench-events','create','draft','draft','{}',''),('ok',2,'note','workbench-events','n1','draft','draft','{"note":"undispatched"}','');`);
  assert.deepEqual(run(legacyDead).skipped_by_reason, { linked_activity: 1 });
  assert.deepEqual(run(legacyDead, undefined, 'notify-unverified').skipped_by_reason, { no_untrusted_note: 1 });
  console.log('PASS notify-unverified matches only unverified notify drafts with both notes, dead-only deliveries and an empty receipt outcome (a bare receipt_at stamp is carried); the default scope and its skips are unchanged; an unknown scope is refused');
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
const fixture = tidy(mkdtempSync(join(task, 'run-')));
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
  const notes = opts.notes ?? (opts.note === false ? [] : [opts.note ?? 'undispatched']);
  const eventId = Number(conn.prepare("INSERT INTO workbench_events (event_id,source,workbench,item,context_id,submitter_kind,submitter,form_version,data_sha256,dispatch,routed) VALUES (?,'app-data','synthetic-closure',?,?,?,'private-person@example.invalid',1,?,?,'default')")
    .run(event, 'item:' + n, 'context:' + n, opts.submitter ?? 'unverified', 'a'.repeat(64), opts.dispatch ?? 0).lastInsertRowid);
  const recorded = Number(conn.prepare("INSERT INTO workbench_event_log (event_id,actor,action,detail) VALUES (?,'market','recorded','{}')").run(event).lastInsertRowid);
  conn.prepare("INSERT INTO work_items (id,title,created_by,source_kind,source_ref,event_id,context) VALUES (?,'FORBIDDEN TITLE','unverified:private-person@example.invalid',?,?,?,'{}')").run(id, opts.kind ?? 'app-data', event, eventId);
  conn.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail) VALUES (?,'create','workbench-events',?,'draft','draft','market','{}')").run(id, String(recorded));
  for (const note of notes) {
    const queued = Number(conn.prepare("INSERT INTO workbench_event_log (event_id,actor,action,detail) VALUES (?,'market','queued','{}')").run(event).lastInsertRowid);
    conn.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail) VALUES (?,'note','workbench-events',?,'draft','draft','market',?)")
      .run(id, String(queued), JSON.stringify({ note }));
  }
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
const operate = (mode, batch, target = file, extra = []) => spawnSync(process.execPath, ['scripts/work-item-app-data-closure.mjs',mode,'--db',target,...(batch ? ['--batch',batch] : []), ...extra], { encoding: 'utf8' });
const run = (mode, batch, target = file, extra = []) => { const out = operate(mode,batch,target,extra); assert.equal(out.status,0,out.stderr); return JSON.parse(out.stdout); };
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
// notify-unverified on the real schema: only notify drafts with the untrusted note AND an unverified source event,
// with its own reason; the manifest carries the scope so a close cannot mix classes. undo-check is the read-only twin of undo.
const uvBoth = { notes: ['undispatched', 'untrusted'] };
const uv = edit(conn => [seed(conn, uvBoth), seed(conn, uvBoth), seed(conn, { ...uvBoth, submitter: 'human' }), seed(conn, { ...uvBoth, dispatch: 1 }),
  seed(conn, uvBoth), seed(conn, uvBoth)]);
edit(conn => {
  conn.prepare("INSERT INTO workbench_event_deliveries(event_id,target_team,target_url,caller_session,status) VALUES (?,'synthetic','http://127.0.0.1:1','market/synthetic','dead')").run(uv[4].event);
  conn.prepare("INSERT INTO workbench_event_deliveries(event_id,target_team,target_url,caller_session,status) VALUES (?,'synthetic','http://127.0.0.1:1','market/synthetic','sent')").run(uv[5].event);
  conn.prepare("UPDATE work_items SET receipt_at = '2026-01-01 00:00:00' WHERE id = ?").run(uv[1].id);
});
const UV = ['--scope', 'notify-unverified'];
const uvSnap = join(fixture, 'unverified-snapshot.db'), uvManifestPath = join(fixture, 'unverified-manifest.json');
const uvLegacyManifestPath = join(fixture, 'unverified-legacy-manifest.json');
const checkpointCopy = target => edit(conn => { assert.equal(conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0); copyFileSync(file, target); });
checkpointCopy(uvSnap);
check('notify-unverified selects only unverified notify drafts and the default scope is unchanged', () => {
  const legacy = run('dry-run', undefined, uvSnap);
  assert.equal(legacy.scope, 'notify-only'); assert.equal(legacy.reason, APP_DATA_CLOSE_REASON); assert.equal(legacy.matched, 0);
  const extended = run('dry-run', undefined, uvSnap, UV);
  assert.equal(extended.scope, 'notify-unverified'); assert.equal(extended.reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
  assert.equal(extended.matched, 3); assert.deepEqual(extended.sample_ids, [uv[0], uv[1], uv[4]].map(({ id }) => id).sort());
  assert.equal(extended.skipped_by_reason.verified_submitter, 1); assert.equal(extended.skipped_by_reason.dispatch_enabled, 1);
  assert.equal(extended.skipped_by_reason.live_delivery, 1); assert.equal(extended.skipped_by_reason.linked_activity, undefined);
  assert.equal(legacy.skipped_by_reason.untrusted_note, 7); // six seeded above plus the one untrusted-only draft from the bad list
  // Under the default scope a bare receipt_at stamp is still activity: no legacy candidate may carry one.
  assert.equal(legacy.matched, 0);
  assert.equal(run('manifest', undefined, uvSnap, ['--out', uvManifestPath, ...UV]).scope, 'notify-unverified');
  const uvManifest = JSON.parse(readFileSync(uvManifestPath, 'utf8'));
  assert.equal(uvManifest.matched, 3); assert.equal(uvManifest.scope, 'notify-unverified'); assert.equal(uvManifest.reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
  assert.equal(run('verify-manifest', undefined, uvSnap, ['--manifest', uvManifestPath]).scope, 'notify-unverified');
  assert.equal(run('verify-manifest', undefined, uvSnap, ['--manifest', uvManifestPath]).ok, true);
  assert.equal(run('manifest', undefined, uvSnap, ['--out', uvLegacyManifestPath]).matched, 0);
  // A scope named on the command line must agree with the manifest's own scope.
  assert.notEqual(operate('close', 'uv-mismatch', file, ['--manifest', uvManifestPath, '--scope', 'notify-only']).status, 0);
  assert.notEqual(operate('close', 'uv-mismatch', file, ['--manifest', uvLegacyManifestPath, ...UV]).status, 0);
  assert.ok(uv.every(({ id }) => item(id).state === 'draft'));
  assert.equal(rows('work_item_closure_batches').filter(row => row.batch === 'uv-mismatch').length, 0);
});
check('close under notify-unverified appends its own reason and scope; undo-check is read-only', () => {
  const closed = run('close', 'uv-b1', file, ['--manifest', uvManifestPath]);
  assert.equal(closed.changed, 3); assert.equal(closed.scope, 'notify-unverified'); assert.equal(closed.reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
  for (const { id } of uv.slice(0, 2)) {
    assert.equal(item(id).state, 'dropped');
    const last = logs(id).at(-1), detail = JSON.parse(last.detail);
    assert.equal(last.fact, 'batch-close'); assert.equal(detail.scope, 'notify-unverified'); assert.equal(detail.reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
    assert.equal(item(id).receipt_outcome, ''); assert.equal(item(id).receipt_at, id === uv[1].id ? '2026-01-01 00:00:00' : '');
  }
  assert.equal(item(uv[2].id).state, 'draft'); assert.equal(item(uv[3].id).state, 'draft');
  assert.equal(item(uv[4].id).state, 'dropped'); assert.equal(item(uv[5].id).state, 'draft');
  assert.equal(run('show', 'uv-b1').reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
  const before = bytes(), precheck = run('undo-check', 'uv-b1');
  assert.equal(precheck.ok, true); assert.equal(precheck.status, 'closed'); assert.equal(precheck.matched, 3);
  assert.equal(precheck.ledger_ready, true); assert.deepEqual(precheck.conflicts, []); assert.deepEqual(bytes(), before);
  assert.equal(run('close', 'uv-b1', file, ['--manifest', uvManifestPath, ...UV]).repeated, true);
  assert.notEqual(operate('undo', 'uv-b1', file, UV).status, 0);
});
check('undo restores the unverified class; undo-check then reports the batch as undone', () => {
  const undone = run('undo', 'uv-b1');
  assert.equal(undone.changed, 3); assert.equal(undone.reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
  for (const { id } of [uv[0], uv[1], uv[4]]) { assert.equal(item(id).state, 'draft'); assert.equal(logs(id).at(-1).fact, 'batch-undo'); }
  const after = operate('undo-check', 'uv-b1');
  assert.equal(after.status, 1);
  assert.equal(JSON.parse(after.stdout).ok, false); assert.equal(JSON.parse(after.stdout).status, 'undone');
});
check('undo-check names the conflict that makes the whole inverse refuse', () => {
  const pair = edit(conn => [seed(conn, uvBoth), seed(conn, uvBoth)]);
  const unmanifested = run('close', 'uv-conflict', file, UV);
  assert.equal(unmanifested.changed, 2); assert.equal(unmanifested.scope, 'notify-unverified'); assert.equal('manifest_verified' in unmanifested, false);
  assert.equal(run('undo-check', 'uv-conflict').ok, true);
  edit(conn => conn.prepare("INSERT INTO work_item_log(item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail,rejected) VALUES (?,'submit','http:work-items','late','dropped','dropped','user:synthetic','{}','terminal')").run(pair[1].id));
  const precheck = operate('undo-check', 'uv-conflict');
  assert.equal(precheck.status, 1);
  assert.deepEqual(JSON.parse(precheck.stdout).conflicts, [{ id: pair[1].id, reason: 'newer_fact' }]);
  assert.notEqual(operate('undo', 'uv-conflict').status, 0);
  assert.ok(pair.every(({ id }) => item(id).state === 'dropped'));
  assert.notEqual(operate('undo-check', 'never-closed').status, 0);
  assert.notEqual(operate('undo-check', 'bad batch').status, 0);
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
    // Same batch + same manifest -> idempotent repeat with verified digest matching persisted record
    const repeatOut = runCli(['close', '--db', file, '--batch', 'manifest-ok', '--manifest', mPath]);
    assert.equal(repeatOut.status, 0, repeatOut.stderr);
    const repeatRes = JSON.parse(repeatOut.stdout);
    assert.equal(repeatRes.repeated, true);
    assert.equal(repeatRes.manifest_verified, true);
    assert.equal(repeatRes.candidate_set_sha256, closedRes.candidate_set_sha256);
    // Same batch + SAME IDs but DIFFERENT pre_close_hash (valid self-consistent manifest with forged pre-close digest) -> MUST reject
    const origManifest = JSON.parse(readFileSync(mPath, 'utf8'));
    const forgedItems = origManifest.items.map((row, idx) => idx === 0
      ? { id: row.id, pre_close_hash: 'f'.repeat(64) }
      : row);
    const forgedManifest = {
      ...origManifest,
      items: forgedItems,
      candidate_set_sha256: computeCandidateSetSha256(forgedItems),
    };
    assert.notEqual(forgedManifest.candidate_set_sha256, origManifest.candidate_set_sha256);
    const forgedManifestPath = join(fixture, 'same-ids-different-hash-manifest.json');
    writeFileSync(forgedManifestPath, JSON.stringify(forgedManifest, null, 2) + '\n', 'utf8');
    const beforeForgedLogs = rows('work_item_log'), beforeForgedBatches = rows('work_item_closure_batches');
    const forgedRepeat = runCli(['close', '--db', file, '--batch', 'manifest-ok', '--manifest', forgedManifestPath]);
    assert.notEqual(forgedRepeat.status, 0);
    assert.match(forgedRepeat.stderr, /不同清单指纹/);
    assert.deepEqual(rows('work_item_log'), beforeForgedLogs);
    assert.deepEqual(rows('work_item_closure_batches'), beforeForgedBatches);
    // Same batch + different (empty) manifest -> rejected
    const emptySnap = join(fixture, 'after-close-snapshot.db');
    edit(conn => { conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); });
    copyFileSync(file, emptySnap);
    const emptyManifestPath = join(fixture, 'empty-manifest.json');
    assert.equal(runCli(['manifest', '--db', emptySnap, '--out', emptyManifestPath]).status, 0);
    const mismatchRepeat = runCli(['close', '--db', file, '--batch', 'manifest-ok', '--manifest', emptyManifestPath]);
    assert.notEqual(mismatchRepeat.status, 0);
    // show exposes persisted candidate_set_sha256 -> undo -> show
    const shownManifest = run('show', 'manifest-ok');
    assert.equal(shownManifest.status, 'closed');
    assert.equal(shownManifest.candidate_set_sha256, closedRes.candidate_set_sha256);
    assert.equal(run('undo', 'manifest-ok').changed, mItems.length);
    assert.equal(run('show', 'manifest-ok').status, 'undone');
    for (const { id } of mItems) assert.equal(item(id).state, 'draft');
  });

  check('legacy unmanifested close refuses --manifest repeat (never claims verified), while plain repeat stays idempotent', () => {
    const legacyItems = edit(conn => [seed(conn), seed(conn)]);
    const legacySnap = join(fixture, 'legacy-before-close.db');
    const legacyManifestPath = join(fixture, 'legacy-manifest.json');
    edit(conn => { assert.equal(conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0); });
    copyFileSync(file, legacySnap);
    assert.equal(runCli(['manifest', '--db', legacySnap, '--out', legacyManifestPath]).status, 0);
    // First close WITHOUT --manifest (legacy mode)
    const closedLegacy = run('close', 'legacy-no-manifest');
    assert.equal(closedLegacy.changed, legacyItems.length);
    assert.equal('manifest_verified' in closedLegacy, false);
    assert.equal('candidate_set_sha256' in run('show', 'legacy-no-manifest'), false);
    // Repeating WITH --manifest (even with the exact pre-close manifest and same IDs!) MUST fail closed
    const repeatWithManifest = runCli(['close', '--db', file, '--batch', 'legacy-no-manifest', '--manifest', legacyManifestPath]);
    assert.notEqual(repeatWithManifest.status, 0);
    assert.match(repeatWithManifest.stderr, /未绑定清单摘要/);
    // Plain repeat without --manifest remains idempotent and does not claim manifest_verified
    const plainRepeat = run('close', 'legacy-no-manifest');
    assert.equal(plainRepeat.repeated, true);
    assert.equal(plainRepeat.changed, 0);
    assert.equal('manifest_verified' in plainRepeat, false);
    assert.equal(run('undo', 'legacy-no-manifest').changed, legacyItems.length);
  });

  check('empty batch distinguishes manifested vs unmanifested repeat and verifies empty digest', () => {
    // Undo above restored legacyItems as draft with batch-undo history (so they are no longer candidates); candidate set is now empty.
    const emptySnap2 = join(fixture, 'empty-repeat-snap.db');
    const emptyManifest2 = join(fixture, 'empty-repeat-manifest.json');
    edit(conn => { assert.equal(conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0); });
    copyFileSync(file, emptySnap2);
    assert.equal(runCli(['manifest', '--db', emptySnap2, '--out', emptyManifest2]).status, 0);
    const parsedEmpty = JSON.parse(readFileSync(emptyManifest2, 'utf8'));
    assert.equal(parsedEmpty.matched, 0);

    // 1) Manifested empty batch: close -> idempotent repeat with same manifest -> show -> undo
    const cEmpty = runCli(['close', '--db', file, '--batch', 'empty-manifested', '--manifest', emptyManifest2]);
    assert.equal(cEmpty.status, 0, cEmpty.stderr);
    const cEmptyRes = JSON.parse(cEmpty.stdout);
    assert.equal(cEmptyRes.matched, 0);
    assert.equal(cEmptyRes.manifest_verified, true);
    assert.equal(cEmptyRes.candidate_set_sha256, parsedEmpty.candidate_set_sha256);
    const rEmpty = runCli(['close', '--db', file, '--batch', 'empty-manifested', '--manifest', emptyManifest2]);
    assert.equal(rEmpty.status, 0, rEmpty.stderr);
    const rEmptyRes = JSON.parse(rEmpty.stdout);
    assert.equal(rEmptyRes.repeated, true);
    assert.equal(rEmptyRes.manifest_verified, true);
    assert.equal(rEmptyRes.candidate_set_sha256, parsedEmpty.candidate_set_sha256);
    assert.equal(run('show', 'empty-manifested').candidate_set_sha256, parsedEmpty.candidate_set_sha256);
    assert.equal(run('undo', 'empty-manifested').changed, 0);

    // 2) Unmanifested empty batch: plain repeat succeeds, --manifest repeat refuses
    const cLegacyEmpty = run('close', 'empty-legacy');
    assert.equal(cLegacyEmpty.matched, 0);
    const rLegacyWithManifest = runCli(['close', '--db', file, '--batch', 'empty-legacy', '--manifest', emptyManifest2]);
    assert.notEqual(rLegacyWithManifest.status, 0);
    assert.match(rLegacyWithManifest.stderr, /未绑定清单摘要/);
    assert.equal(run('close', 'empty-legacy').repeated, true);
  });

  check('cross-checks log manifest_sha256 for prior array-only entries_json and rejects forged hash or ledger/log mismatch', () => {
    const compatItems = edit(conn => [seed(conn)]);
    const compatSnap = join(fixture, 'compat-snap.db');
    const compatManifestPath = join(fixture, 'compat-manifest.json');
    edit(conn => { assert.equal(conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0); });
    copyFileSync(file, compatSnap);
    assert.equal(runCli(['manifest', '--db', compatSnap, '--out', compatManifestPath]).status, 0);
    const compatManifest = JSON.parse(readFileSync(compatManifestPath, 'utf8'));

    // Simulate a batch written in the prior array-only entries_json format where manifest_sha256 lived only in work_item_log.detail
    const cCompat = runCli(['close', '--db', file, '--batch', 'compat-log-digest', '--manifest', compatManifestPath]);
    assert.equal(cCompat.status, 0, cCompat.stderr);
    // Insert a second synthetic receipt in an isolated copy with plain array entries_json + log detail carrying manifest_sha256
    const isolatedCopy = join(fixture, 'compat-isolated.db');
    edit(conn => { assert.equal(conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0); });
    copyFileSync(file, isolatedCopy);
    const idb = new DatabaseSync(isolatedCopy);
    try {
      const origRow = idb.prepare("SELECT entries_json,item_count,reason,at FROM work_item_closure_batches WHERE batch='compat-log-digest' AND action='close'").get();
      const parsedObj = JSON.parse(origRow.entries_json);
      // Drop triggers only in this isolated copy to simulate prior-format row and mismatched-digest row
      idb.exec('DROP TRIGGER work_item_closure_batches_no_update');
      idb.prepare("UPDATE work_item_closure_batches SET entries_json = ? WHERE batch='compat-log-digest' AND action='close'")
        .run(JSON.stringify(parsedObj.entries));
      idb.exec("CREATE TRIGGER work_item_closure_batches_no_update BEFORE UPDATE ON work_item_closure_batches BEGIN SELECT RAISE(ABORT, 'work_item_closure_batches 只增不改'); END;");
      // Matching manifest succeeds via work_item_log cross-check
      const okRep = updateAppDataClosure(idb, 'close', 'compat-log-digest', Date.now(), { manifest: compatManifest });
      assert.equal(okRep.repeated, true);
      assert.equal(okRep.manifest_verified, true);
      assert.equal(okRep.candidate_set_sha256, compatManifest.candidate_set_sha256);
      // Same ID with forged pre_close_hash fails via work_item_log cross-check
      const badItems = [{ id: compatItems[0].id, pre_close_hash: 'e'.repeat(64) }];
      const badManifest = { ...compatManifest, items: badItems, candidate_set_sha256: computeCandidateSetSha256(badItems) };
      assert.throws(() => updateAppDataClosure(idb, 'close', 'compat-log-digest', Date.now(), { manifest: badManifest }), /不同清单指纹/);
      // Ledger/log disagreement fails closed as unverifiable ledger
      idb.exec('DROP TRIGGER work_item_closure_batches_no_update');
      idb.prepare("UPDATE work_item_closure_batches SET entries_json = ? WHERE batch='compat-log-digest' AND action='close'")
        .run(JSON.stringify({ entries: parsedObj.entries, manifest_sha256: 'a'.repeat(64) }));
      idb.exec("CREATE TRIGGER work_item_closure_batches_no_update BEFORE UPDATE ON work_item_closure_batches BEGIN SELECT RAISE(ABORT, 'work_item_closure_batches 只增不改'); END;");
      assert.throws(() => updateAppDataClosure(idb, 'close', 'compat-log-digest', Date.now(), { manifest: compatManifest }), /批次账本内容不可核验/);
    } finally { idb.close(); }
    assert.equal(run('undo', 'compat-log-digest').changed, compatItems.length);
  });
}
// Follow-up to the #1284 non-author review: pin the four gaps it named plus the two hardening paths.
{
  // (M6) Default scope must stay narrow: a bare receipt_at stamp is still activity under notify-only.
  const stampOnly = edit(conn => seed(conn));
  edit(conn => conn.prepare("UPDATE work_items SET receipt_at = '2026-01-01 00:00:00' WHERE id = ?").run(stampOnly.id));
  check('notify-only still skips a draft whose only extra mark is a receipt_at stamp', () => {
    const out = run('dry-run');
    assert.equal(out.scope, 'notify-only');
    assert.ok(!out.sample_ids.includes(stampOnly.id), 'a stamped draft must not be a notify-only candidate');
    assert.ok((out.skipped_by_reason.activity_metadata ?? 0) >= 1);
    assert.equal(item(stampOnly.id).state, 'draft');
  });

  // (M13) undo-check must fail closed when the batch-ledger guard is missing; run it on an isolated copy so the real ledger keeps its triggers.
  check('undo-check reports ok=false and ledger_ready=false when the ledger guard is missing', () => {
    const closedBatch = 'ledger-gap';
    edit(conn => [seed(conn, uvBoth), seed(conn, uvBoth)]);
    const closedOut = run('close', closedBatch, file, UV);
    assert.equal(closedOut.changed, 2);
    assert.equal(run('undo-check', closedBatch).ok, true);
    const copy = join(fixture, 'ledger-gap.db');
    checkpointCopy(copy);
    const copyDb = new DatabaseSync(copy);
    try { copyDb.exec('DROP TRIGGER work_item_closure_batches_no_delete'); } finally { copyDb.close(); }
    const out = operate('undo-check', closedBatch, copy);
    assert.notEqual(out.status, 0, 'a missing ledger guard must not report ok');
    const body = JSON.parse(out.stdout);
    assert.equal(body.mode, 'undo-check');
    assert.equal(body.ledger_ready, false);
    assert.equal(body.ok, false);
    assert.equal(run('undo-check', closedBatch).ledger_ready, true);
    assert.equal(run('undo', closedBatch).changed, closedOut.changed);
  });

  // (M11) A manifest whose reason does not belong to its scope must be rejected, not trusted.
  check('a manifest whose reason contradicts its scope is refused before any write', () => {
    const pending = edit(conn => [seed(conn), seed(conn)]);
    const snap = join(fixture, 'reason-scope-snapshot.db');
    checkpointCopy(snap);
    const goodPath = join(fixture, 'reason-scope-good.json'), badPath = join(fixture, 'reason-scope-bad.json');
    assert.equal(run('manifest', undefined, snap, ['--out', goodPath, ...UV]).scope, 'notify-unverified');
    const good = JSON.parse(readFileSync(goodPath, 'utf8'));
    assert.equal(good.reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
    writeFileSync(badPath, JSON.stringify({ ...good, reason: APP_DATA_CLOSE_REASON }, null, 2) + '\n', 'utf8');
    const verify = operate('verify-manifest', undefined, snap, ['--manifest', badPath]);
    assert.notEqual(verify.status, 0);
    assert.match(verify.stderr, /口径|不匹配/);
    const close = operate('close', 'reason-mismatch', file, ['--manifest', badPath]);
    assert.notEqual(close.status, 0);
    assert.ok(pending.every(({ id }) => item(id).state === 'draft'));
    assert.equal(rows('work_item_closure_batches').filter(row => row.batch === 'reason-mismatch').length, 0);
  });

  // (review note) A repeat without a manifest must not echo a different --scope as if it were this batch's class.
  check('repeated close with another --scope and no manifest is refused instead of misreported', () => {
    const closedOut = run('close', 'scope-repeat', file, UV);
    assert.equal(closedOut.scope, 'notify-unverified');
    const before = rows('work_item_log').length;
    const repeated = operate('close', 'scope-repeat', file, []);
    assert.notEqual(repeated.status, 0);
    assert.match(repeated.stderr, /另一口径/);
    assert.equal(rows('work_item_log').length, before);
    assert.equal(run('show', 'scope-repeat').reason, APP_DATA_CLOSE_REASON_UNVERIFIED);
    assert.equal(run('undo', 'scope-repeat').changed, closedOut.changed);
  });

  // (hardening) A dead row that nevertheless recorded a send or a decision must count as live.
  check('a delivery marked dead but carrying sent_at still counts as live under notify-unverified', () => {
    const [stale] = edit(conn => [seed(conn, uvBoth)]);
    edit(conn => conn.prepare("INSERT INTO workbench_event_deliveries(event_id,target_team,target_url,caller_session,status,sent_at) VALUES (?,'synthetic','http://127.0.0.1:1','market/synthetic','dead','2026-01-01 00:00:00')").run(stale.event));
    const snap = join(fixture, 'stale-dead-snapshot.db');
    checkpointCopy(snap);
    const out = run('dry-run', undefined, snap, UV);
    assert.ok(!out.sample_ids.includes(stale.id), 'a dead row with sent_at is not a never-delivered event');
    assert.ok((out.skipped_by_reason.live_delivery ?? 0) >= 1);
    assert.equal(item(stale.id).state, 'draft');
  });
}
console.log('work-item-app-data-closure-test: ' + checks + ' PASS');
