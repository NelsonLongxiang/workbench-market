import { createHash } from 'node:crypto';
import { auditTriggerNames } from './db-audit-metadata.ts';
import type { DatabaseSync } from 'node:sqlite';

export const APP_DATA_CLOSE_REASON = '只通知事件，按 #1087 收口';
export const APP_DATA_CLOSURE_SOURCE = 'market:app-data-closure';
const BATCH = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
type Item = Record<string, unknown> & { id: string; state: string; event_id: number | null; source_ref: string };
type Event = { id: number; event_id: string; source: string; dispatch: unknown; data_sha256: string; routed: string };
type Log = { seq: number; fact: string; fact_source: string; fact_id: string; from_state: string; to_state: string; detail: string; rejected: string };
type Entry = { id: string; close_seq: number; closed_hash: string };
type Receipt = { action: 'close' | 'undo'; entries_json: string; item_count: number; reason: string; at: string };

function object(text: unknown): Record<string, unknown> | null {
  try { const v = JSON.parse(String(text)); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; }
  catch { return null; }
}
function eventOf(db: DatabaseSync, item: Item): Event | undefined {
  return (item.event_id === null
    ? db.prepare('SELECT id,event_id,source,dispatch,data_sha256,routed FROM workbench_events WHERE event_id = ?').get(item.source_ref)
    : db.prepare('SELECT id,event_id,source,dispatch,data_sha256,routed FROM workbench_events WHERE id = ?').get(item.event_id)) as Event | undefined;
}
function linked(db: DatabaseSync, event: Event) {
  return {
    attachments: db.prepare('SELECT COUNT(*) AS n FROM work_item_attachments WHERE event_id = ?').get(event.event_id)!.n,
    requests: db.prepare('SELECT COUNT(*) AS n FROM work_item_requests WHERE event_id = ?').get(event.event_id)!.n,
    deliveries: db.prepare('SELECT COUNT(*) AS n FROM workbench_event_deliveries WHERE event_id = ?').get(event.event_id)!.n,
    source_seq: db.prepare('SELECT MAX(id) AS n FROM workbench_event_log WHERE event_id = ?').get(event.event_id)!.n,
  };
}
function history(db: DatabaseSync, id: string): Log[] {
  return db.prepare('SELECT seq,fact,fact_source,fact_id,from_state,to_state,detail,rejected FROM work_item_log WHERE item_id = ? ORDER BY seq').all(id) as Log[];
}
function itemHash(db: DatabaseSync, item: Item): string {
  const event = eventOf(db, item);
  const ordered = Object.keys(item).sort().map(key => [key, item[key]]);
  return createHash('sha256').update(JSON.stringify([ordered, event ?? null, event ? linked(db, event) : null])).digest('hex');
}
function skipReason(db: DatabaseSync, item: Item): string | null {
  if (item.state !== 'draft') return 'not_draft';
  const logs = history(db, item.id);
  if (logs.some(row => row.rejected !== '')) return 'rejected_history';
  if (logs.filter(row => row.fact === 'create').length !== 1) return 'invalid_history';
  let notes = 0;
  for (const row of logs) {
    if (row.fact_source !== 'workbench-events' || row.from_state !== 'draft' || row.to_state !== 'draft') return 'other_history';
    if (row.fact === 'create') continue;
    if (row.fact !== 'note') return 'other_history';
    const detail = object(row.detail);
    if (detail?.note !== 'undispatched') return detail?.note === 'untrusted' ? 'untrusted_note' : 'other_note';
    notes++;
  }
  if (!notes) return 'no_undispatched_note';
  const event = eventOf(db, item);
  if (!event || event.source !== 'app-data') return 'missing_or_other_source';
  if (event.event_id !== item.source_ref) return 'source_reference_mismatch';
  if (event.dispatch !== 0) return event.dispatch === 1 ? 'dispatch_enabled' : 'invalid_dispatch_flag';
  const activity = linked(db, event);
  if (activity.attachments || activity.requests || activity.deliveries) return 'linked_activity';
  for (const [key, empty] of [['task_ids', '[]'], ['open_asks', '[]'], ['evidence', '[]'], ['outputs', '{}']] as const) {
    try { if (JSON.stringify(JSON.parse(String(item[key]))) !== empty) return 'activity_metadata'; }
    catch { return 'activity_metadata'; }
  }
  if (item.receipt_outcome || item.receipt_at || item.progress_summary || item.progress_at) return 'activity_metadata';
  return null;
}
function candidates(db: DatabaseSync) {
  const items: Item[] = [], skipped: Record<string, number> = {};
  const rows = db.prepare("SELECT * FROM work_items WHERE source_kind = 'app-data' ORDER BY id");
  for (const item of rows.iterate() as Iterable<Item>) {
    const why = skipReason(db, item);
    if (why) skipped[why] = (skipped[why] ?? 0) + 1;
    else items.push(item);
  }
  return { items, skipped };
}
function readSnapshot<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
// Only the columns consumed by dry-run. In particular, this is not a migration,
// a ledger check, or a test of any future close/undo preconditions.
const previewColumns = {
  work_items: { id: 'TEXT', source_kind: 'TEXT', state: 'TEXT', event_id: 'INTEGER', source_ref: 'TEXT',
    task_ids: 'TEXT', open_asks: 'TEXT', evidence: 'TEXT', outputs: 'TEXT', receipt_outcome: 'TEXT', receipt_at: 'TEXT',
    progress_summary: 'TEXT', progress_at: 'TEXT' },
  work_item_log: { item_id: 'TEXT', seq: 'INTEGER', fact: 'TEXT', fact_source: 'TEXT', fact_id: 'TEXT',
    from_state: 'TEXT', to_state: 'TEXT', detail: 'TEXT', rejected: 'TEXT' },
  workbench_events: { id: 'INTEGER', event_id: 'TEXT', source: 'TEXT', dispatch: 'INTEGER', data_sha256: 'TEXT', routed: 'TEXT' },
  workbench_event_log: { id: 'INTEGER', event_id: 'TEXT' },
  work_item_attachments: { event_id: 'TEXT' },
  work_item_requests: { event_id: 'TEXT' },
  workbench_event_deliveries: { event_id: 'TEXT' },
};

function assertPreviewSchema(db: DatabaseSync) {
  const table = db.prepare("SELECT 1 FROM pragma_table_list WHERE schema = 'main' AND name = ? AND type = 'table'");
  const info = db.prepare("SELECT name, type FROM pragma_table_info(?, 'main')");
  for (const [name, required] of Object.entries(previewColumns)) {
    if (!table.get(name)) throw new Error('NOT_RUN: 缺少普通表 ' + name);
    const actual = new Map(info.all(name).map(row => [row.name, String(row.type).trim().toUpperCase()]));
    for (const [column, type] of Object.entries(required)) {
      if (actual.get(column) !== type) throw new Error('NOT_RUN: 缺列或列类型不符 ' + name + '.' + column + '（需 ' + type + '）');
    }
  }
}

/** Read-only discovery; no schema migration, body, title or submitter in the result. */
export function previewAppDataClosure(db: DatabaseSync) {
  return readSnapshot(db, () => {
    assertPreviewSchema(db);
    const { items, skipped } = candidates(db);
    return { mode: 'dry-run', reason: APP_DATA_CLOSE_REASON, matched: items.length, sample_ids: items.slice(0, 20).map(item => item.id), skipped_by_reason: skipped };
  });
}
export function assertAppDataClosureBatch(batch: string) {
  if (!BATCH.test(batch)) throw new Error('批次号须为1至64位字母、数字、点、下划线或连字符，且以字母或数字开头');
}
function entriesOf(receipt: Receipt): Entry[] {
  const entries = JSON.parse(receipt.entries_json) as Entry[];
  if (!Array.isArray(entries) || entries.length !== receipt.item_count || new Set(entries.map(entry => entry?.id)).size !== entries.length
    || entries.some(entry => !entry || typeof entry.id !== 'string' || !entry.id || !Number.isSafeInteger(entry.close_seq) || entry.close_seq < 1 || !/^[a-f0-9]{64}$/.test(entry.closed_hash))) {
    throw new Error('批次账本内容不可核验，未执行任何修改');
  }
  return entries;
}
function receipts(db: DatabaseSync, batch: string): Receipt[] {
  return db.prepare('SELECT action,entries_json,item_count,reason,at FROM work_item_closure_batches WHERE batch = ? ORDER BY action').all(batch) as Receipt[];
}
export function showAppDataClosure(db: DatabaseSync, batch: string) {
  assertAppDataClosureBatch(batch);
  return readSnapshot(db, () => {
    const rows = receipts(db, batch), closed = rows.find(row => row.action === 'close');
    if (!closed) throw new Error('找不到已执行的收口批次');
    const entries = entriesOf(closed);
    return { mode: 'show', batch, status: rows.some(row => row.action === 'undo') ? 'undone' : 'closed', matched: closed.item_count,
      reason: closed.reason, at: closed.at, items: entries.map(entry => ({ id: entry.id, close_seq: entry.close_seq })) };
  });
}
function assertLedger(db: DatabaseSync) {
  const names = auditTriggerNames(db);
  for (const suffix of ['no_update', 'no_delete', 'no_replace']) {
    if (!names.has('work_item_closure_batches_' + suffix)) throw new Error('批次账本保护未就绪，请先安装并核验对应版本');
  }
}
/** Privileged OFFLINE maintenance only; never exposed as an HTTP/A2A Fact. Quiesce all writers and cold-back up first. */
export function updateAppDataClosure(db: DatabaseSync, action: 'close' | 'undo', batch: string, now = Date.now()) {
  assertAppDataClosureBatch(batch);
  if (action !== 'close' && action !== 'undo') throw new Error('不支持的批次动作');
  const at = new Date(now).toISOString();
  assertLedger(db);
  db.exec('BEGIN');
  try {
    const rows = receipts(db, batch), closed = rows.find(row => row.action === 'close'), undone = rows.some(row => row.action === 'undo');
    if (action === 'close' && undone) throw new Error('该批次已撤销，请使用新的批次号');
    if (action === 'undo' && !closed) throw new Error('找不到已执行的收口批次');
    const original = closed ? entriesOf(closed) : [];
    if ((action === 'close' && closed) || undone) {
      db.exec('COMMIT');
      return { mode: action, batch, reason: APP_DATA_CLOSE_REASON, changed: 0, matched: original.length, repeated: true };
    }
    const append = db.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail,at) VALUES (?,?,?,?,?,?,'market',?,?) RETURNING seq");
    const update = db.prepare('UPDATE work_items SET state = ?, updated_at = ? WHERE id = ? AND state = ?');
    const lookup = db.prepare('SELECT * FROM work_items WHERE id = ?');
    const entries: Entry[] = [];
    if (action === 'close') {
      for (const item of candidates(db).items) {
        const detail = JSON.stringify({ batch, reason: APP_DATA_CLOSE_REASON });
        const seq = Number(append.get(item.id, 'batch-close', APP_DATA_CLOSURE_SOURCE, batch + ':close', 'draft', 'dropped', detail, at)!.seq);
        if (update.run('dropped', at, item.id, 'draft').changes !== 1) throw new Error('事项已变动，收口未执行');
        const after = lookup.get(item.id) as Item;
        entries.push({ id: item.id, close_seq: seq, closed_hash: itemHash(db, after) });
      }
    } else {
      // Check EVERY member before any inverse fact; a conflict rolls back the complete batch.
      for (const entry of original) {
        const item = lookup.get(entry.id) as Item | undefined, last = history(db, entry.id).at(-1);
        if (!item || item.state !== 'dropped' || last?.seq !== entry.close_seq || last.fact !== 'batch-close'
          || last.fact_source !== APP_DATA_CLOSURE_SOURCE || last.fact_id !== batch + ':close' || itemHash(db, item) !== entry.closed_hash) {
          throw new Error('批次内事项或来源已变动（' + entry.id + '），整批撤销未执行');
        }
      }
      for (const entry of original) {
        append.get(entry.id, 'batch-undo', APP_DATA_CLOSURE_SOURCE, batch + ':undo', 'dropped', 'draft',
          JSON.stringify({ batch, reason: '撤销 #1087 批次收口' }), at);
        if (update.run('draft', at, entry.id, 'dropped').changes !== 1) throw new Error('事项已变动，撤销未执行');
      }
      entries.push(...original);
    }
    db.prepare('INSERT INTO work_item_closure_batches (batch,action,entries_json,item_count,reason,at) VALUES (?,?,?,?,?,?)')
      .run(batch, action, JSON.stringify(entries), entries.length, APP_DATA_CLOSE_REASON, at);
    db.exec('COMMIT');
    return { mode: action, batch, reason: APP_DATA_CLOSE_REASON, changed: entries.length, matched: entries.length, repeated: false };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
