import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const CLOSE_REASON = '无步骤且 14 天未动，按 #1087 收口';
const AGE_MS = 14 * 24 * 60 * 60_000;
const BATCH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
type Run = { id: number; sop_slug: string; sop_version: number; status: string; data: string; cache_revision: number;
  hot_pending: number; started_at: string; updated_at: string; finished_at: string };
type Entry = { id: number; fingerprint: string };
const RUN_BY_ID = 'SELECT id, sop_slug, sop_version, status, data, cache_revision, hot_pending, started_at, updated_at, finished_at FROM sop_runs WHERE id = ?';
type Group = { sop_slug: string; entries: Entry[] };

function time(value: string): number {
  // SQLite stores UTC without a zone; only accept that shape or an explicit ISO time zone.
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)) return Date.parse(value.replace(' ', 'T') + 'Z');
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return Date.parse(value);
  return NaN;
}

function emptyData(data: string): boolean {
  try {
    const value = JSON.parse(data);
    return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0;
  } catch { return false; }
}

function fingerprint(run: Run): string {
  return createHash('sha256').update(JSON.stringify([run.sop_slug, run.sop_version, run.data, run.cache_revision,
    run.hot_pending, run.started_at, run.updated_at, run.finished_at])).digest('hex');
}

function candidateGroups(db: DatabaseSync, now: number): Group[] {
  const cutoff = now - AGE_MS;
  const rows = db.prepare("SELECT id, sop_slug, sop_version, status, data, cache_revision, hot_pending, started_at, updated_at, finished_at FROM sop_runs WHERE status = 'running' AND hot_pending = 0 AND finished_at = '' ORDER BY sop_slug, id");
  const groups = new Map<string, Group>();
  for (const row of rows.iterate() as Iterable<Run>) {
    if (!(Math.max(time(row.started_at), time(row.updated_at)) < cutoff && emptyData(row.data))) continue;
    const group = groups.get(row.sop_slug) ?? { sop_slug: row.sop_slug, entries: [] };
    // The existing cache trigger increments the revision once when status changes.
    group.entries.push({ id: row.id, fingerprint: fingerprint({ ...row, cache_revision: row.cache_revision + 1 }) });
    groups.set(row.sop_slug, group);
  }
  return [...groups.values()];
}

function distribution(groups: Group[]) {
  const by_sop = groups.map(({ sop_slug, entries }) => ({ sop_slug, runs: entries.length }));
  return { matched: by_sop.reduce((sum, group) => sum + group.runs, 0), by_sop };
}

export function previewStaleSopRuns(db: DatabaseSync, now = Date.now()) {
  return { mode: 'dry-run', reason: CLOSE_REASON, before: new Date(now - AGE_MS).toISOString(), ...distribution(candidateGroups(db, now)) };
}

function changeBatch(db: DatabaseSync, action: 'close' | 'undo', batch: string, groups: Group[], now: number, reason = CLOSE_REASON, actor = '') {
  const from = action === 'close' ? 'running' : 'expired';
  const to = action === 'close' ? 'expired' : 'running';
  const update = db.prepare('UPDATE sop_runs SET status = ? WHERE id = ? AND status = ?');
  const append = db.prepare('INSERT INTO sop_run_closure_events (batch, action, sop_slug, entries_json, run_count, reason, at, actor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const at = new Date(now).toISOString();
  db.prepare('INSERT INTO sop_run_closure_batches (batch, action, at) VALUES (?, ?, ?)').run(batch, action, at);
  for (const { sop_slug, entries } of groups) {
    for (const { id } of entries) {
      if (update.run(to, id, from).changes !== 1) throw new Error('运行状态已变化，批次未执行');
    }
    append.run(batch, action, sop_slug, JSON.stringify(entries), entries.length, reason, at, actor);
  }
  const summary = distribution(groups);
  return { mode: action, batch, reason, changed: summary.matched, ...summary };
}

/**
 * 作废一条：一个人当场收掉一次没办成的执行。和批次收口同一种终态、同一本账，多记是谁、为什么；撤销照旧走离线命令（批次号在动态里）。
 * data 是收口前最新的填写（还没落盘的一并写回）。要在写事务里调；这条已经不在进行中就什么都不写，返回 null。
 */
export function closeOneSopRun(db: DatabaseSync, run: { id: number; data: string; actor: string; reason: string }, now = Date.now()): string | null {
  if (db.prepare("UPDATE sop_runs SET data = ? WHERE id = ? AND status = 'running'").run(run.data, run.id).changes !== 1) return null;
  const row = db.prepare(RUN_BY_ID).get(run.id) as Run;
  const batch = `run-${run.id}-${now.toString(36)}`;
  // 改状态时缓存触发器会把修订号加一，撤销时按加过的核
  changeBatch(db, 'close', batch, [{ sop_slug: row.sop_slug, entries: [{ id: row.id, fingerprint: fingerprint({ ...row, cache_revision: row.cache_revision + 1 }) }] }], now, run.reason, run.actor);
  return batch;
}

/** Only the offline operator command calls this. The caller must first quiesce market writers. */
export function updateStaleSopRuns(db: DatabaseSync, action: 'close' | 'undo', batch: string, now = Date.now()) {
  if (!BATCH_RE.test(batch)) throw new Error('批次号须为 1 至 64 位字母、数字、点、下划线或连字符，且以字母或数字开头');
  db.exec('BEGIN IMMEDIATE');
  try {
    const events = db.prepare('SELECT action, sop_slug, entries_json, reason FROM sop_run_closure_events WHERE batch = ? ORDER BY sop_slug').all(batch) as { action: 'close' | 'undo'; sop_slug: string; entries_json: string; reason: string }[];
    const original: Group[] = events.filter(row => row.action === 'close').map(({ sop_slug, entries_json }) => ({ sop_slug, entries: JSON.parse(entries_json) as Entry[] }));
    const receipts = db.prepare('SELECT action FROM sop_run_closure_batches WHERE batch = ?').all(batch);
    // An older nonempty batch may already have per-SOP events without a separate receipt.
    const closed = original.length > 0 || receipts.some(row => row.action === 'close');
    const undone = receipts.some(row => row.action === 'undo') || events.some(row => row.action === 'undo');
    const reason = events[0]?.reason; // 当场作废的那条撤销时，账上写的还是当时的原因
    if (action === 'close' && undone) throw new Error('该批次已撤销，请使用新的批次号');
    if (action === 'undo' && !closed) throw new Error('找不到已执行的收口批次');

    let result;
    if ((action === 'close' && closed) || undone) {
      result = { mode: action, batch, reason: reason ?? CLOSE_REASON, changed: 0, ...distribution(original), repeated: true };
    } else if (action === 'close') {
      result = changeBatch(db, action, batch, candidateGroups(db, now), now);
    } else {
      const lookup = db.prepare(RUN_BY_ID);
      for (const group of original) {
        for (const entry of group.entries) {
          const run = lookup.get(entry.id) as Run | undefined;
          if (!run || run.status !== 'expired' || fingerprint(run) !== entry.fingerprint) {
            throw new Error('批次内有运行已变动，撤销未执行');
          }
        }
      }
      result = changeBatch(db, action, batch, original, now, reason);
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

type EventRow = { batch: string; action: 'close' | 'undo'; run_count: number; reason: string; at: string; actor: string; entries_json: string };
const EVENT_COLUMNS = 'batch, action, run_count, reason, at, actor, entries_json';

/** 一个 SOP 的收口动态；只收了一条的带上是哪一条（run_id） */
export function staleSopRunEvents(db: DatabaseSync, slug: string) {
  const rows = db.prepare(`SELECT ${EVENT_COLUMNS} FROM sop_run_closure_events WHERE sop_slug = ? ORDER BY at DESC, id DESC LIMIT 50`).all(slug) as EventRow[];
  return rows.map(({ entries_json, ...event }) => ({ ...event, run_id: event.run_count === 1 ? (JSON.parse(entries_json) as Entry[])[0].id : null }));
}

/** 一次执行是谁、什么时候、为什么收掉的：取最近一次收口。没收过为 null */
export function sopRunClosure(db: DatabaseSync, id: number): { at: string; actor: string; reason: string } | null {
  const row = db.prepare("SELECT at, actor, reason FROM sop_run_closure_events WHERE action = 'close' AND entries_json LIKE ? ORDER BY at DESC, id DESC LIMIT 1").get(`%"id":${id},%`);
  return row ? { ...(row as { at: string; actor: string; reason: string }) } : null;
}
