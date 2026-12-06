import { createHash } from 'node:crypto';
import { auditTriggerNames } from './db-audit-metadata.ts';
import type { DatabaseSync } from 'node:sqlite';

export const APP_DATA_CLOSE_REASON = '只通知事件，按 #1087 收口';
export const APP_DATA_CLOSURE_SOURCE = 'market:app-data-closure';
export const APP_DATA_MANIFEST_VERSION = 'app-data-closure-manifest/1';
/** notify-unverified：只通知且提交方未验证的草稿（undispatched 与 untrusted 备注都在、来源事件 submitter_kind=unverified、投递全是 dead、回执结论为空）。与 notify-only 互斥，走同一只增/撤销机制。 */
export const APP_DATA_CLOSE_REASON_UNVERIFIED = '只通知且提交方未验证的事件，按 #1087 收口';
export type AppDataClosureScope = 'notify-only' | 'notify-unverified';
export const APP_DATA_CLOSURE_SCOPES: readonly AppDataClosureScope[] = ['notify-only', 'notify-unverified'];
export function isAppDataClosureScope(value: unknown): value is AppDataClosureScope {
  return APP_DATA_CLOSURE_SCOPES.includes(value as AppDataClosureScope);
}
export function appDataCloseReason(scope: AppDataClosureScope): string {
  if (!isAppDataClosureScope(scope)) throw new Error('未知的选择器口径');
  return scope === 'notify-unverified' ? APP_DATA_CLOSE_REASON_UNVERIFIED : APP_DATA_CLOSE_REASON;
}
const BATCH = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
type Item = Record<string, unknown> & { id: string; state: string; event_id: number | null; source_ref: string };
type Event = { id: number; event_id: string; source: string; dispatch: unknown; data_sha256: string; routed: string; submitter_kind: unknown };
type Log = { seq: number; fact: string; fact_source: string; fact_id: string; from_state: string; to_state: string; detail: string; rejected: string };
type Entry = { id: string; close_seq: number; closed_hash: string };
type Receipt = { action: 'close' | 'undo'; entries_json: string; item_count: number; reason: string; at: string };

export type AppDataClosureManifestItem = { id: string; pre_close_hash: string };
export type AppDataClosureManifest = {
  version: typeof APP_DATA_MANIFEST_VERSION;
  mode: 'manifest';
  scope: AppDataClosureScope;
  reason: string;
  generated_at: string;
  snapshot: { sha256: string; bytes: number };
  matched: number;
  candidate_set_sha256: string;
  items: AppDataClosureManifestItem[];
  skipped_by_reason: Record<string, number>;
  rollback_plan: {
    primary: {
      kind: 'append-only-undo';
      command_template: string;
      preconditions: string[];
      atomicity: string;
    };
    fallback: {
      kind: 'cold-backup-restore';
      when: string;
      steps: string[];
    };
  };
};

function object(text: unknown): Record<string, unknown> | null {
  try { const v = JSON.parse(String(text)); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; }
  catch { return null; }
}
function eventOf(db: DatabaseSync, item: Item): Event | undefined {
  return (item.event_id === null
    ? db.prepare('SELECT id,event_id,source,dispatch,data_sha256,routed,submitter_kind FROM workbench_events WHERE event_id = ?').get(item.source_ref)
    : db.prepare('SELECT id,event_id,source,dispatch,data_sha256,routed,submitter_kind FROM workbench_events WHERE id = ?').get(item.event_id)) as Event | undefined;
}
function linked(db: DatabaseSync, event: Event) {
  return {
    attachments: db.prepare('SELECT COUNT(*) AS n FROM work_item_attachments WHERE event_id = ?').get(event.event_id)!.n,
    requests: db.prepare('SELECT COUNT(*) AS n FROM work_item_requests WHERE event_id = ?').get(event.event_id)!.n,
    deliveries: db.prepare('SELECT COUNT(*) AS n FROM workbench_event_deliveries WHERE event_id = ?').get(event.event_id)!.n,
    source_seq: db.prepare('SELECT MAX(id) AS n FROM workbench_event_log WHERE event_id = ?').get(event.event_id)!.n,
  };
}
// Deliveries that reached a target or are still trying: an answer, a receipt or a pending send is real activity.
// Belt and braces on top of the status machine: a row that carries `sent_at` or a `decision` counts as live even if its
// status still says dead, so a stale status can never pull an answered delivery into the batch.
function liveDeliveries(db: DatabaseSync, event: Event) {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM workbench_event_deliveries WHERE event_id = ? AND NOT (status = 'dead' AND sent_at = '' AND decision = '')").get(event.event_id)!.n) > 0;
}
function history(db: DatabaseSync, id: string): Log[] {
  return db.prepare('SELECT seq,fact,fact_source,fact_id,from_state,to_state,detail,rejected FROM work_item_log WHERE item_id = ? ORDER BY seq').all(id) as Log[];
}
function itemHash(db: DatabaseSync, item: Item): string {
  const event = eventOf(db, item);
  const ordered = Object.keys(item).sort().map(key => [key, item[key]]);
  return createHash('sha256').update(JSON.stringify([ordered, event ?? null, event ? linked(db, event) : null])).digest('hex');
}
function skipReason(db: DatabaseSync, item: Item, scope: AppDataClosureScope): string | null {
  if (item.state !== 'draft') return 'not_draft';
  const logs = history(db, item.id);
  if (logs.some(row => row.rejected !== '')) return 'rejected_history';
  if (logs.filter(row => row.fact === 'create').length !== 1) return 'invalid_history';
  let undispatched = 0, untrusted = 0;
  for (const row of logs) {
    if (row.fact_source !== 'workbench-events' || row.from_state !== 'draft' || row.to_state !== 'draft') return 'other_history';
    if (row.fact === 'create') continue;
    if (row.fact !== 'note') return 'other_history';
    const note = object(row.detail)?.note;
    if (note === 'undispatched') undispatched++;
    else if (note === 'untrusted' && scope === 'notify-unverified') untrusted++;
    else return note === 'untrusted' ? 'untrusted_note' : 'other_note';
  }
  if (!undispatched) return 'no_undispatched_note';
  // The extended class stays disjoint from notify-only: it must carry the untrusted note too.
  if (scope === 'notify-unverified' && !untrusted) return 'no_untrusted_note';
  const event = eventOf(db, item);
  if (!event || event.source !== 'app-data') return 'missing_or_other_source';
  if (scope === 'notify-unverified' && event.submitter_kind !== 'unverified') {
    return event.submitter_kind === 'human' || event.submitter_kind === 'agent' ? 'verified_submitter' : 'unknown_submitter';
  }
  if (event.event_id !== item.source_ref) return 'source_reference_mismatch';
  if (event.dispatch !== 0) return event.dispatch === 1 ? 'dispatch_enabled' : 'invalid_dispatch_flag';
  const activity = linked(db, event);
  if (activity.attachments || activity.requests) return 'linked_activity';
  // notify-unverified carries the dead delivery of a never-trusted event; anything alive or answered stays out.
  if (activity.deliveries && (scope === 'notify-only' || liveDeliveries(db, event))) return scope === 'notify-only' ? 'linked_activity' : 'live_delivery';
  for (const [key, empty] of [['task_ids', '[]'], ['open_asks', '[]'], ['evidence', '[]'], ['outputs', '{}']] as const) {
    try { if (JSON.stringify(JSON.parse(String(item[key]))) !== empty) return 'activity_metadata'; }
    catch { return 'activity_metadata'; }
  }
  // A recorded note also stamps receipt_at while the outcome stays empty, and the log shape above already rules out any receipt fact;
  // so under notify-unverified an empty outcome is what counts, not the stamp.
  if (item.receipt_outcome || item.progress_summary || item.progress_at || (scope === 'notify-only' && item.receipt_at)) return 'activity_metadata';
  return null;
}
function candidates(db: DatabaseSync, scope: AppDataClosureScope) {
  const items: Item[] = [], skipped: Record<string, number> = {};
  const rows = db.prepare("SELECT * FROM work_items WHERE source_kind = 'app-data' ORDER BY id");
  for (const item of rows.iterate() as Iterable<Item>) {
    const why = skipReason(db, item, scope);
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
  workbench_events: { id: 'INTEGER', event_id: 'TEXT', source: 'TEXT', dispatch: 'INTEGER', data_sha256: 'TEXT', routed: 'TEXT', submitter_kind: 'TEXT' },
  workbench_event_log: { id: 'INTEGER', event_id: 'TEXT' },
  work_item_attachments: { event_id: 'TEXT' },
  work_item_requests: { event_id: 'TEXT' },
  // The live-delivery belt-and-braces check reads these two columns, so an offline copy without them is refused rather than half-checked.
  workbench_event_deliveries: { event_id: 'TEXT', status: 'TEXT', sent_at: 'TEXT', decision: 'TEXT' },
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
export function previewAppDataClosure(db: DatabaseSync, scope: AppDataClosureScope = 'notify-only') {
  const reason = appDataCloseReason(scope);
  return readSnapshot(db, () => {
    assertPreviewSchema(db);
    const { items, skipped } = candidates(db, scope);
    return { mode: 'dry-run', scope, reason, matched: items.length, sample_ids: items.slice(0, 20).map(item => item.id), skipped_by_reason: skipped };
  });
}

export function computeCandidateSetSha256(items: AppDataClosureManifestItem[]): string {
  return createHash('sha256').update(JSON.stringify(items.map(item => [item.id, item.pre_close_hash]))).digest('hex');
}

function buildRollbackPlan(): AppDataClosureManifest['rollback_plan'] {
  return {
    primary: {
      kind: 'append-only-undo',
      command_template: 'node scripts/work-item-app-data-closure.mjs undo --db <停写目标库绝对路径> --batch <同批次号>',
      preconditions: [
        '停止全部写者并确认目标库无活跃写连接与未合入侧文件',
        '先执行 show 核对批次状态为 closed 且件数与本清单一致',
        '批次内每件事项仍为 dropped、最新日志为本次 batch-close、事项与来源事件指纹未漂移',
      ],
      atomicity: '整批原子校验：任一件在收口后有新事实、元数据改动或来源事件变化，整批拒绝且零写入，不会部分恢复',
    },
    fallback: {
      kind: 'cold-backup-restore',
      when: '当首选 undo 因事后活动/漂移整批拒绝，或维护窗内发生宿主/文件异常无法继续时启用',
      steps: [
        '保持全部写者停止，禁止在未核验前拉起服务',
        '核对维护窗前冷备主文件 SHA256 与清单 snapshot.sha256 及备份回执一致',
        '移走当前目标库及残留 -wal/-shm/-journal 侧文件，将冷备文件原位恢复为目标库',
        '对恢复后的副本执行 verify-manifest 或 dry-run 核对恢复到收口前选集',
        '留存事件回执并经原生产授权确认后再恢复写者',
      ],
    },
  };
}

/** Read-only full closure manifest; contains only system IDs, pre-close hashes, counts and rollback runbook (never titles, submitters or business bodies). */
export function buildAppDataClosureManifest(
  db: DatabaseSync,
  snapshotMeta: { sha256: string; bytes: number },
  now = Date.now(),
  scope: AppDataClosureScope = 'notify-only',
): AppDataClosureManifest {
  if (!snapshotMeta || !SHA256_HEX.test(snapshotMeta.sha256) || !Number.isSafeInteger(snapshotMeta.bytes) || snapshotMeta.bytes < 0) {
    throw new Error('NOT_RUN: 快照元数据不完整或格式无效');
  }
  const reason = appDataCloseReason(scope);
  return readSnapshot(db, () => {
    assertPreviewSchema(db);
    const { items, skipped } = candidates(db, scope);
    const manifestItems: AppDataClosureManifestItem[] = items.map(item => ({ id: item.id, pre_close_hash: itemHash(db, item) }));
    return {
      version: APP_DATA_MANIFEST_VERSION,
      mode: 'manifest',
      scope,
      reason,
      generated_at: new Date(now).toISOString(),
      snapshot: { sha256: snapshotMeta.sha256, bytes: snapshotMeta.bytes },
      matched: manifestItems.length,
      candidate_set_sha256: computeCandidateSetSha256(manifestItems),
      items: manifestItems,
      skipped_by_reason: skipped,
      rollback_plan: buildRollbackPlan(),
    };
  });
}

export function parseAppDataClosureManifest(raw: unknown): AppDataClosureManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('收口清单格式无效');
  const m = raw as Record<string, unknown>;
  // Manifests written before scopes existed are notify-only.
  const scope = m.scope === undefined ? 'notify-only' : m.scope;
  if (!isAppDataClosureScope(scope) || m.version !== APP_DATA_MANIFEST_VERSION || m.mode !== 'manifest' || m.reason !== appDataCloseReason(scope)) {
    throw new Error('收口清单版本或口径不匹配');
  }
  const snap = m.snapshot as Record<string, unknown> | undefined;
  if (!snap || typeof snap !== 'object' || !SHA256_HEX.test(String(snap.sha256 ?? ''))
    || !Number.isSafeInteger(snap.bytes) || (snap.bytes as number) < 0) {
    throw new Error('收口清单缺少合法的快照指纹');
  }
  if (!Array.isArray(m.items) || !Number.isSafeInteger(m.matched) || m.items.length !== m.matched) {
    throw new Error('收口清单条目数与 matched 不一致');
  }
  const items: AppDataClosureManifestItem[] = [];
  let prev = '';
  for (const row of m.items) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('收口清单条目格式无效');
    const id = (row as Record<string, unknown>).id;
    const hash = (row as Record<string, unknown>).pre_close_hash;
    if (typeof id !== 'string' || !id || !SHA256_HEX.test(String(hash ?? ''))) {
      throw new Error('收口清单条目缺少合法的 id 或 pre_close_hash');
    }
    if (prev && id <= prev) throw new Error('收口清单条目未按 id 严格递增排序或存在重复');
    prev = id;
    items.push({ id, pre_close_hash: String(hash) });
  }
  const expectedHash = computeCandidateSetSha256(items);
  if (m.candidate_set_sha256 !== expectedHash) {
    throw new Error('收口清单 candidate_set_sha256 校验不通过，清单可能已篡改或截断');
  }
  return { ...m, scope } as unknown as AppDataClosureManifest;
}

export function verifyAppDataClosureManifest(db: DatabaseSync, rawManifest: unknown) {
  const manifest = parseAppDataClosureManifest(rawManifest);
  return readSnapshot(db, () => {
    assertPreviewSchema(db);
    const { items, skipped } = candidates(db, manifest.scope);
    const liveItems: AppDataClosureManifestItem[] = items.map(item => ({ id: item.id, pre_close_hash: itemHash(db, item) }));
    const liveHash = computeCandidateSetSha256(liveItems);
    const expectedMap = new Map(manifest.items.map(item => [item.id, item.pre_close_hash]));
    const liveMap = new Map(liveItems.map(item => [item.id, item.pre_close_hash]));
    const added_ids = liveItems.filter(item => !expectedMap.has(item.id)).map(item => item.id);
    const removed_ids = manifest.items.filter(item => !liveMap.has(item.id)).map(item => item.id);
    const changed_ids = liveItems
      .filter(item => expectedMap.has(item.id) && expectedMap.get(item.id) !== item.pre_close_hash)
      .map(item => item.id);
    const ok = added_ids.length === 0 && removed_ids.length === 0 && changed_ids.length === 0
      && liveHash === manifest.candidate_set_sha256;
    return {
      mode: 'verify-manifest' as const,
      scope: manifest.scope,
      ok,
      expected_matched: manifest.matched,
      live_matched: liveItems.length,
      expected_candidate_set_sha256: manifest.candidate_set_sha256,
      live_candidate_set_sha256: liveHash,
      added_ids,
      removed_ids,
      changed_ids,
      skipped_by_reason: skipped,
    };
  });
}
export function assertAppDataClosureBatch(batch: string) {
  if (!BATCH.test(batch)) throw new Error('批次号须为1至64位字母、数字、点、下划线或连字符，且以字母或数字开头');
}
type ParsedReceipt = { entries: Entry[]; manifestSha256: string | null };
function parseEntries(raw: unknown, expectedCount: number): Entry[] {
  if (!Array.isArray(raw) || raw.length !== expectedCount || new Set(raw.map(entry => (entry as Entry)?.id)).size !== raw.length
    || raw.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof (entry as Entry).id !== 'string' || !(entry as Entry).id
      || !Number.isSafeInteger((entry as Entry).close_seq) || (entry as Entry).close_seq < 1
      || !SHA256_HEX.test(String((entry as Entry).closed_hash ?? '')))) {
    throw new Error('批次账本内容不可核验，未执行任何修改');
  }
  return raw as Entry[];
}
function parseReceipt(receipt: Receipt): ParsedReceipt {
  let raw: unknown;
  try { raw = JSON.parse(receipt.entries_json); }
  catch { throw new Error('批次账本内容不可核验，未执行任何修改'); }
  if (Array.isArray(raw)) {
    return { entries: parseEntries(raw, receipt.item_count), manifestSha256: null };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const hash = obj.manifest_sha256;
    if (typeof hash !== 'string' || !SHA256_HEX.test(hash)) {
      throw new Error('批次账本内容不可核验，未执行任何修改');
    }
    return { entries: parseEntries(obj.entries, receipt.item_count), manifestSha256: hash };
  }
  throw new Error('批次账本内容不可核验，未执行任何修改');
}
function recordedManifestSha256(db: DatabaseSync, batch: string, parsed: ParsedReceipt): string | null {
  if (parsed.entries.length === 0) {
    if (parsed.manifestSha256 !== null && parsed.manifestSha256 !== computeCandidateSetSha256([])) {
      throw new Error('批次账本内容不可核验，未执行任何修改');
    }
    return parsed.manifestSha256;
  }
  const lookup = db.prepare('SELECT fact,fact_source,fact_id,detail FROM work_item_log WHERE item_id = ? AND seq = ?');
  let logHash: string | null | undefined;
  for (const entry of parsed.entries) {
    const row = lookup.get(entry.id, entry.close_seq) as { fact: string; fact_source: string; fact_id: string; detail: string } | undefined;
    if (!row || row.fact !== 'batch-close' || row.fact_source !== APP_DATA_CLOSURE_SOURCE || row.fact_id !== batch + ':close') {
      throw new Error('批次账本内容不可核验，未执行任何修改');
    }
    const detail = object(row.detail);
    if (!detail) throw new Error('批次账本内容不可核验，未执行任何修改');
    const rawHash = detail.manifest_sha256;
    let entryHash: string | null;
    if (rawHash === undefined) entryHash = null;
    else if (typeof rawHash === 'string' && SHA256_HEX.test(rawHash)) entryHash = rawHash;
    else throw new Error('批次账本内容不可核验，未执行任何修改');
    if (logHash === undefined) logHash = entryHash;
    else if (logHash !== entryHash) throw new Error('批次账本内容不可核验，未执行任何修改');
  }
  const resolvedLogHash = logHash ?? null;
  if (parsed.manifestSha256 !== null && parsed.manifestSha256 !== resolvedLogHash) {
    throw new Error('批次账本内容不可核验，未执行任何修改');
  }
  return parsed.manifestSha256 ?? resolvedLogHash;
}
function receipts(db: DatabaseSync, batch: string): Receipt[] {
  return db.prepare('SELECT action,entries_json,item_count,reason,at FROM work_item_closure_batches WHERE batch = ? ORDER BY action').all(batch) as Receipt[];
}
export function showAppDataClosure(db: DatabaseSync, batch: string) {
  assertAppDataClosureBatch(batch);
  return readSnapshot(db, () => {
    const rows = receipts(db, batch), closed = rows.find(row => row.action === 'close');
    if (!closed) throw new Error('找不到已执行的收口批次');
    const parsed = parseReceipt(closed);
    const recorded = recordedManifestSha256(db, batch, parsed);
    return { mode: 'show', batch, status: rows.some(row => row.action === 'undo') ? 'undone' : 'closed', matched: closed.item_count,
      reason: closed.reason, at: closed.at,
      ...(recorded ? { candidate_set_sha256: recorded } : {}),
      items: parsed.entries.map(entry => ({ id: entry.id, close_seq: entry.close_seq })) };
  });
}
function assertLedger(db: DatabaseSync) {
  const names = auditTriggerNames(db);
  for (const suffix of ['no_update', 'no_delete', 'no_replace']) {
    if (!names.has('work_item_closure_batches_' + suffix)) throw new Error('批次账本保护未就绪，请先安装并核验对应版本');
  }
}
/** Everything undo will check, without writing: every member must still be dropped, its latest log this batch's batch-close, and its fingerprint unchanged. */
function undoState(db: DatabaseSync, batch: string) {
  const rows = receipts(db, batch), closed = rows.find(row => row.action === 'close');
  if (!closed) throw new Error('找不到已执行的收口批次');
  const entries = parseReceipt(closed).entries;
  const undone = rows.some(row => row.action === 'undo');
  const lookup = db.prepare('SELECT * FROM work_items WHERE id = ?');
  const conflicts: { id: string; reason: string }[] = [];
  if (!undone) {
    for (const entry of entries) {
      const item = lookup.get(entry.id) as Item | undefined, last = history(db, entry.id).at(-1);
      const why = !item || item.state !== 'dropped' ? 'not_dropped'
        : last?.seq !== entry.close_seq || last.fact !== 'batch-close' || last.fact_source !== APP_DATA_CLOSURE_SOURCE || last.fact_id !== batch + ':close' ? 'newer_fact'
        : itemHash(db, item) !== entry.closed_hash ? 'fingerprint_drift' : null;
      if (why) conflicts.push({ id: entry.id, reason: why });
    }
  }
  return { closed, entries, undone, conflicts };
}
/** Read-only: would `undo --batch` succeed right now? Same checks as undo, plus the ledger guard undo depends on. */
export function checkAppDataClosureUndo(db: DatabaseSync, batch: string) {
  assertAppDataClosureBatch(batch);
  return readSnapshot(db, () => {
    const state = undoState(db, batch);
    let ledgerReady = true;
    try { assertLedger(db); } catch { ledgerReady = false; }
    return {
      mode: 'undo-check',
      batch,
      status: state.undone ? 'undone' : 'closed',
      matched: state.entries.length,
      ledger_ready: ledgerReady,
      conflicts: state.conflicts,
      ok: !state.undone && state.conflicts.length === 0 && ledgerReady,
    };
  });
}
/** Privileged OFFLINE maintenance only; never exposed as an HTTP/A2A Fact. Quiesce all writers and cold-back up first. */
export function updateAppDataClosure(
  db: DatabaseSync,
  action: 'close' | 'undo',
  batch: string,
  now = Date.now(),
  options?: { manifest?: unknown; scope?: AppDataClosureScope },
) {
  assertAppDataClosureBatch(batch);
  if (action !== 'close' && action !== 'undo') throw new Error('不支持的批次动作');
  if (action === 'undo' && (options?.manifest !== undefined || options?.scope !== undefined)) throw new Error('undo 不接受 --manifest 或 --scope 参数');
  const expectedManifest = options?.manifest !== undefined ? parseAppDataClosureManifest(options.manifest) : null;
  // Without a manifest the caller names the scope; a manifest carries its own and the two must agree.
  const scope = expectedManifest ? expectedManifest.scope : (options?.scope ?? 'notify-only');
  if (expectedManifest && options?.scope !== undefined && options.scope !== expectedManifest.scope) throw new Error('--scope 与收口清单的口径不一致');
  const reason = appDataCloseReason(scope);
  const at = new Date(now).toISOString();
  assertLedger(db);
  db.exec('BEGIN');
  try {
    const rows = receipts(db, batch), closed = rows.find(row => row.action === 'close'), undone = rows.some(row => row.action === 'undo');
    if (action === 'close' && undone) throw new Error('该批次已撤销，请使用新的批次号');
    if (action === 'undo' && !closed) throw new Error('找不到已执行的收口批次');
    const parsedClosed = closed ? parseReceipt(closed) : null;
    // undo keeps the class of the batch it reverses; close speaks for its own scope.
    const batchReason = action === 'undo' && closed ? closed.reason : reason;
    const original = parsedClosed ? parsedClosed.entries : [];
    if ((action === 'close' && closed) || undone) {
      let verifiedSha256: string | null = null;
      if (action === 'close' && expectedManifest) {
        const expectedIds = expectedManifest.items.map(item => item.id);
        const closedIds = original.map(entry => entry.id);
        if (JSON.stringify(expectedIds) !== JSON.stringify(closedIds)) {
          throw new Error('该批次已按不同清单收口，拒绝以不匹配的清单重复执行');
        }
        const recorded = recordedManifestSha256(db, batch, parsedClosed!);
        if (!recorded) {
          throw new Error('该批次首次收口未绑定清单摘要，无法核同本次清单');
        }
        if (recorded !== expectedManifest.candidate_set_sha256) {
          throw new Error('该批次已按不同清单指纹收口，拒绝以不匹配的清单重复执行');
        }
        verifiedSha256 = recorded;
      }
      // Without a manifest the class comes from the command line. A repeat that names another class must not echo its
      // own scope/reason as if it were this batch's: refuse instead of reporting a misleading read-back.
      if (action === 'close' && !expectedManifest && closed && closed.reason !== reason) {
        throw new Error(`该批次已按另一口径收口（${closed.reason}），不接受以 ${reason} 重复执行`);
      }
      db.exec('COMMIT');
      return {
        mode: action,
        batch,
        scope: action === 'close' ? scope : undefined,
        reason: batchReason,
        changed: 0,
        matched: original.length,
        repeated: true,
        ...(verifiedSha256 ? { manifest_verified: true, candidate_set_sha256: verifiedSha256 } : {}),
      };
    }
    const append = db.prepare("INSERT INTO work_item_log (item_id,fact,fact_source,fact_id,from_state,to_state,actor,detail,at) VALUES (?,?,?,?,?,?,'market',?,?) RETURNING seq");
    const update = db.prepare('UPDATE work_items SET state = ?, updated_at = ? WHERE id = ? AND state = ?');
    const lookup = db.prepare('SELECT * FROM work_items WHERE id = ?');
    const entries: Entry[] = [];
    if (action === 'close') {
      const matchedItems = candidates(db, scope).items;
      if (expectedManifest) {
        const check = verifyAppDataClosureManifest(db, expectedManifest);
        if (!check.ok) {
          throw new Error(
            `候选集合相对清单发生漂移（新增 ${check.added_ids.length}、消失 ${check.removed_ids.length}、状态变化 ${check.changed_ids.length}），整批收口未执行`,
          );
        }
      }
      for (const item of matchedItems) {
        const detail = JSON.stringify({
          batch,
          scope,
          reason,
          ...(expectedManifest ? { manifest_sha256: expectedManifest.candidate_set_sha256 } : {}),
        });
        const seq = Number(append.get(item.id, 'batch-close', APP_DATA_CLOSURE_SOURCE, batch + ':close', 'draft', 'dropped', detail, at)!.seq);
        if (update.run('dropped', at, item.id, 'draft').changes !== 1) throw new Error('事项已变动，收口未执行');
        const after = lookup.get(item.id) as Item;
        entries.push({ id: item.id, close_seq: seq, closed_hash: itemHash(db, after) });
      }
    } else {
      // Check EVERY member before any inverse fact; a conflict rolls back the complete batch.
      for (const { id } of undoState(db, batch).conflicts) {
        throw new Error('批次内事项或来源已变动（' + id + '），整批撤销未执行');
      }
      for (const entry of original) {
        append.get(entry.id, 'batch-undo', APP_DATA_CLOSURE_SOURCE, batch + ':undo', 'dropped', 'draft',
          JSON.stringify({ batch, reason: '撤销 #1087 批次收口' }), at);
        if (update.run('draft', at, entry.id, 'dropped').changes !== 1) throw new Error('事项已变动，撤销未执行');
      }
      entries.push(...original);
    }
    const entriesPayload = action === 'close' && expectedManifest
      ? JSON.stringify({ entries, manifest_sha256: expectedManifest.candidate_set_sha256 })
      : JSON.stringify(entries);
    db.prepare('INSERT INTO work_item_closure_batches (batch,action,entries_json,item_count,reason,at) VALUES (?,?,?,?,?,?)')
      .run(batch, action, entriesPayload, entries.length, batchReason, at);
    db.exec('COMMIT');
    return {
      mode: action,
      batch,
      scope: action === 'close' ? scope : undefined,
      reason: batchReason,
      changed: entries.length,
      matched: entries.length,
      repeated: false,
      ...(expectedManifest ? { manifest_verified: true, candidate_set_sha256: expectedManifest.candidate_set_sha256 } : {}),
    };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
