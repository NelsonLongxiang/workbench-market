#!/usr/bin/env node
/**
 * #994 路线 B 的红点用例：口径 docs/data-views.md §14（2026-12-07 按实际列修正）。
 * 首片守 bs_dataset_versions、bs_snapshots；第二片守 bs_view_versions（整行建好即不改，清旧 DELETE 仍通）。
 * 第三片守这三张表的覆盖式插入（SQLite 的 REPLACE 冲突处理先删后插，BEFORE UPDATE 看不到）。
 * 第四片守 bs_snapshot_rows：整行建好即不改、拒覆盖；整批插入与随快照删照常。
 * 末片守 bs_changes、bs_writes 两张日志表：整行建好即不改、拒覆盖（bs_writes 的键还有 idem_key）；按编号清旧照常。
 * #1456 再加一张 bs_row_images（行级前像，键是 write_id + seq）：同一套守卫，按 write_id 清旧照常。
 *
 * 三面都要测到（评审 7491128844 的教训）：
 *  1. 拦：改受守列 -> 必须报**触发器自己**的消息（不是「no such column」这类语句错误），否则算没拦住；
 *  2. 放：改 reason（replace 归因路径 bench-store-core.ts:1251）必须通过；
 *  3. 清旧 DELETE 必须仍然能跑；且六张清旧表没有 no_delete。
 * 另外测两件评审点出的结构性事实：
 *  4. bs_dataset_versions 没有 sha256 列（触发器不能写成 UPDATE OF sha256——那会静默失效）；
 *  5. 存量第 3 版台库打开后也带守卫（init 每次开库执行 retentionGuards）。
 *     bs_row_images 例外：附加的表，开库不建也不装守卫，第一次记前像时才建表、装守卫（3g）。
 *
 * 用法：node scripts/bench-retention-trigger-unit.mjs
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(HERE, '..');
mkdirSync(join(ROOT, 'tmp'), { recursive: true });
const DATA = mkdtempSync(join(ROOT, 'tmp', 'bench-retention-trigger-'));
process.env.DATA_DIR = DATA;

const { benchSqlKit } = await import('../server/src/db.ts');
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
const { RETENTION_GUARDS, benchRowImageGuardSql } = await import('../server/src/bench-retention-triggers.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + ' ' + (typeof x === 'string' ? x : JSON.stringify(x))); } };
/** 期待被触发器拦：只认消息里带指定片段的错误，别的异常（语法、缺列）不算拦住 */
const blockedBy = (fn, needle) => { try { fn(); return { blocked: false, why: 'no error' }; } catch (e) { const m = String(e.message ?? e); return { blocked: m.includes(needle), why: m }; } };

const kit = benchSqlKit('sqlite');
const db = new DatabaseSync(join(DATA, 'unit.sqlite'));
for (const s of kit.schema) db.exec(s);
for (const s of kit.retentionGuards) db.exec(s);
// #1456：前像表是附加的表，开库不建；这里按「第一次记前像」那一步显式建表、装守卫（bench-store-core.ts 的 ensureRowImages 同一组语句）
for (const s of kit.rowImagesSchema) db.exec(s);
for (const s of kit.rowImagesGuards) db.exec(s);

// 4) 结构事实：bs_dataset_versions 没有 sha256 列（带 sha256 的是 bs_view_versions）
const cols = (t) => db.prepare('SELECT name FROM pragma_table_info(?)').all(t).map((r) => String(r.name));
ok('bs_dataset_versions 没有 sha256 列（口径表 2026-12-07 已按实际列修正）', !cols('bs_dataset_versions').includes('sha256'), cols('bs_dataset_versions'));
ok('bs_view_versions 才有 sha256', cols('bs_view_versions').includes('sha256'));

db.prepare("INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d1', 1, 't', '[]', '[]', 'a', 'n', 1)").run();
db.prepare("INSERT INTO bs_snapshots (dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES ('d1', 1, 'create', 0, '[]', 'x', 'a', 1)").run();

// 1) 拦：版本行整行不改（逐个可写列都试，消息必须是触发器的）
const VERSION_SETTABLE = ['title', 'columns', 'key_cols', 'author', 'note', 'at', 'version'];
const VERSION_MSG = '版本行建好即不改';
for (const col of VERSION_SETTABLE) {
  const r = blockedBy(() => db.prepare('UPDATE bs_dataset_versions SET ' + col + " = 'zz' WHERE dataset = 'd1'").run(), VERSION_MSG);
  ok('拦：bs_dataset_versions 改 ' + col + ' 被触发器拒（消息来自触发器）', r.blocked, r.why);
}

// 2) 拦：快照除 reason 外逐列都拦
// 期望列清单硬编码（评审 7491471921 非阻断项）：测试核对模块清单，而不是测自己——模块清单少了列时这里仍会红
const EXPECTED_SNAPSHOT_GUARDED = ['id', 'dataset', 'dataset_version', 'row_count', 'content', 'content_sha256', 'author', 'at'];
ok('模块声明的快照守卫列与期望清单一致', JSON.stringify(RETENTION_GUARDS.snapshots.columns) === JSON.stringify(EXPECTED_SNAPSHOT_GUARDED), RETENTION_GUARDS.snapshots.columns);
for (const col of EXPECTED_SNAPSHOT_GUARDED) {
  const val = (col === 'row_count' || col === 'id' || col === 'dataset_version' || col === 'at') ? '99' : "'zz'";
  const r = blockedBy(() => db.prepare('UPDATE bs_snapshots SET ' + col + ' = ' + val + ' WHERE id = 1').run(), '只有 reason 允许改');
  ok('拦：bs_snapshots 改 ' + col + ' 被触发器拒（消息来自触发器）', r.blocked, r.why);
}

// 3) 放：reason（replace 归因）
let reasonOk = false;
try { db.prepare("UPDATE bs_snapshots SET reason = 'replace' WHERE id = 1").run(); reasonOk = true; } catch (e) { reasonOk = false; }
ok('放：bs_snapshots 改 reason 通过（replace 归因路径）', reasonOk);
const reasonVal = db.prepare('SELECT reason FROM bs_snapshots WHERE id = 1').get().reason;
ok('放：reason 的新值写进去了', reasonVal === 'replace', reasonVal);

// 3a) bs_view_versions：整行建好即不改。逐列试，含 upsert 走到的 UPDATE；列清单硬编码，不取自模块
const addView = db.prepare('INSERT INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (?, ?, ?, ?, ?, ?)');
addView.run(1, '{"v":1}', 's1', 'a', 'n', 1);
addView.run(2, '{"v":2}', 's2', 'a', 'n', 2);
const VIEW_MSG = '视图版本行建好即不改';
const viewRow = () => JSON.stringify(db.prepare('SELECT * FROM bs_view_versions WHERE version = 1').get() ?? null);
const viewBefore = viewRow();
for (const col of ['version', 'content', 'sha256', 'author', 'note', 'at']) {
  const val = (col === 'version' || col === 'at') ? '99' : "'zz'";
  const r = blockedBy(() => db.prepare('UPDATE bs_view_versions SET ' + col + ' = ' + val + ' WHERE version = 1').run(), VIEW_MSG);
  ok('拦：bs_view_versions 改 ' + col + ' 被触发器拒（消息来自触发器）', r.blocked, r.why);
}
ok('被拒之后第 1 版一字未变', viewRow() === viewBefore, viewRow());

// 3c) 覆盖式插入：同一个键（含复合主键表的行号）一律拒，行一字不变。表名清单硬编码，不取自模块
const OVERWRITE = '不能用同一个键覆盖';
const dump = (t) => JSON.stringify(db.prepare('SELECT * FROM ' + t).all());
const rid = Number(db.prepare("SELECT rowid AS r FROM bs_dataset_versions WHERE dataset = 'd1' AND version = 1").get().r);
const OVERWRITES = [
  ['bs_dataset_versions', 'OR REPLACE 同主键', "INSERT OR REPLACE INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d1', 1, 'forged', '[]', '[]', 'a', 'n', 1)"],
  ['bs_dataset_versions', 'REPLACE INTO 同主键', "REPLACE INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d1', 1, 'forged', '[]', '[]', 'a', 'n', 1)"],
  ['bs_dataset_versions', 'OR REPLACE 换主键、撞行号', "INSERT OR REPLACE INTO bs_dataset_versions (rowid, dataset, version, title, columns, key_cols, author, note, at) VALUES (" + rid + ", 'other', 9, 'forged', '[]', '[]', 'a', 'n', 1)"],
  ['bs_dataset_versions', 'upsert 改写', "INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d1', 1, 'forged', '[]', '[]', 'a', 'n', 1) ON CONFLICT (dataset, version) DO UPDATE SET title = excluded.title"],
  ['bs_snapshots', 'OR REPLACE 同 id', "INSERT OR REPLACE INTO bs_snapshots (id, dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES (1, 'd1', 1, 'create', 0, 'forged', 'y', 'a', 1)"],
  ['bs_snapshots', 'upsert 改 reason（改归因只走 UPDATE）', "INSERT INTO bs_snapshots (id, dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES (1, 'd1', 1, 'zz', 0, '[]', 'x', 'a', 1) ON CONFLICT (id) DO UPDATE SET reason = excluded.reason"],
  ['bs_view_versions', 'OR REPLACE 同版本号', "INSERT OR REPLACE INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (1, 'forged', 'y', 'a', 'n', 1)"],
  ['bs_view_versions', 'OR REPLACE 只给行号', "INSERT OR REPLACE INTO bs_view_versions (rowid, content, sha256, author, note, at) VALUES (1, 'forged', 'y', 'a', 'n', 1)"],
  ['bs_view_versions', 'upsert 改写', "INSERT INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (1, 'zz', 'zz', 'a', 'n', 1) ON CONFLICT (version) DO UPDATE SET content = excluded.content"],
];
for (const [table, how, sql] of OVERWRITES) {
  const before = dump(table);
  const r = blockedBy(() => db.prepare(sql).run(), table + ' ' + OVERWRITE);
  ok('拦：' + table + ' ' + how + '（消息来自覆盖守卫，行一字不变）', r.blocked && dump(table) === before, r.blocked ? dump(table) : r.why);
}
// 普通插入撞键：以前是库自己的唯一约束报错、事务层按 /unique|duplicate/ 译成冲突；守卫抢在前面报错，话里要保住这个记号
const plain = blockedBy(() => db.prepare("INSERT INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (1, 'zz', 'zz', 'a', 'n', 1)").run(), 'duplicate key');
ok('普通插入撞键的报错带 duplicate key（事务层照旧译成冲突）', plain.blocked, plain.why);
// 放：删掉之后同一个键可以重新写（删数据集后同名重建走的就是这条）
db.prepare("INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d2', 1, 't', '[]', '[]', 'a', 'n', 1)").run();
db.prepare("DELETE FROM bs_dataset_versions WHERE dataset = 'd2'").run();
ok('放：删掉之后同名数据集的第 1 版可以重新写', db.prepare("INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d2', 1, 't2', '[]', '[]', 'a', 'n', 2)").run().changes === 1);
ok('放：同一数据集往后加版本照常', db.prepare("INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d1', 2, 't', '[]', '[]', 'a', 'n', 2)").run().changes === 1);
ok('放：快照照常用自增 id 追加', db.prepare("INSERT INTO bs_snapshots (dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES ('d1', 2, 'create', 0, '[]', 'x', 'a', 2) RETURNING id").get().id > 1);

// 3d) bs_snapshot_rows：整行建好即不改、拒覆盖；写它的是整批 INSERT … SELECT，删它的是按快照整份删
const addRows = db.prepare('INSERT INTO bs_snapshot_rows (snapshot_id, seq, row) SELECT ?, value, json_object(\'n\', value) FROM json_each(?)');
const rowsOf = () => dump('bs_snapshot_rows');
ok('放：整批写一份快照的行', addRows.run(1, '[1,2,3]').changes === 3 && addRows.run(2, '[1,2]').changes === 2);
const ROWS_MSG = '快照行建好即不改';
const rowsBefore = rowsOf();
for (const col of ['snapshot_id', 'seq', 'row']) {
  const val = col === 'row' ? "'zz'" : '99';
  const r = blockedBy(() => db.prepare('UPDATE bs_snapshot_rows SET ' + col + ' = ' + val + ' WHERE snapshot_id = 1 AND seq = 1').run(), ROWS_MSG);
  ok('拦：bs_snapshot_rows 改 ' + col + ' 被触发器拒（消息来自触发器）', r.blocked, r.why);
}
const rowRid = Number(db.prepare('SELECT rowid AS r FROM bs_snapshot_rows WHERE snapshot_id = 1 AND seq = 1').get().r);
for (const [how, sql] of [
  ['OR REPLACE 同主键', "INSERT OR REPLACE INTO bs_snapshot_rows (snapshot_id, seq, row) VALUES (1, 1, 'forged')"],
  ['OR REPLACE 换主键、撞行号', 'INSERT OR REPLACE INTO bs_snapshot_rows (rowid, snapshot_id, seq, row) VALUES (' + rowRid + ", 9, 9, 'forged')"],
  ['upsert 改写', "INSERT INTO bs_snapshot_rows (snapshot_id, seq, row) VALUES (1, 1, 'forged') ON CONFLICT (snapshot_id, seq) DO UPDATE SET row = excluded.row"],
  ['整批插入里有一行撞键（整句作废）', "INSERT OR REPLACE INTO bs_snapshot_rows (snapshot_id, seq, row) SELECT 1, value, 'forged' FROM json_each('[7,8,2]')"],
]) {
  const r = blockedBy(() => db.prepare(sql).run(), 'bs_snapshot_rows ' + OVERWRITE);
  ok('拦：bs_snapshot_rows ' + how + '（消息来自覆盖守卫，行一字不变）', r.blocked && rowsOf() === rowsBefore, r.blocked ? rowsOf() : r.why);
}
const dupRow = blockedBy(() => addRows.run(1, '[1]'), 'duplicate key');
ok('快照行普通插入撞键的报错带 duplicate key', dupRow.blocked, dupRow.why);
ok('清旧路径仍通：按快照整份删行', db.prepare('DELETE FROM bs_snapshot_rows WHERE snapshot_id = ?').run(1).changes === 3 && db.prepare('SELECT COUNT(*) AS n FROM bs_snapshot_rows').get().n === 2);
ok('放：删掉之后同一个键可以重新写', addRows.run(1, '[1]').changes === 1);

// 3e) 两张日志表：整行建好即不改、拒覆盖；按编号清旧照常
const addChange = db.prepare("INSERT INTO bs_changes (kind, target, from_version, to_version, actor, note, at) VALUES (?, 'd1', 0, 1, 'a', 'n', 1)");
const addWrite = db.prepare("INSERT INTO bs_writes (dataset, op, idem_key, body_sha256, row_count, actor, at, result) VALUES ('d1', 'upsert', ?, 'h', 1, 'a', 1, '{}')");
ok('放：两张日志表照常用自增 id 追加', addChange.run('create').changes === 1 && addChange.run('alter').changes === 1 && addWrite.run('a\nk1').changes === 1 && addWrite.run(null).changes === 1 && addWrite.run(null).changes === 1);
const LOG_COLS = {
  bs_changes: ['id', 'kind', 'target', 'from_version', 'to_version', 'actor', 'note', 'at'],
  bs_writes: ['id', 'dataset', 'op', 'idem_key', 'body_sha256', 'row_count', 'actor', 'at', 'result'],
};
const LOG_MSG = { bs_changes: '变更记录建好即不改', bs_writes: '写入记录建好即不改' };
for (const [table, list] of Object.entries(LOG_COLS)) {
  const before = dump(table);
  ok('期望列清单就是 ' + table + ' 的全部列', JSON.stringify(cols(table)) === JSON.stringify(list), cols(table));
  for (const col of list) {
    const val = ['id', 'from_version', 'to_version', 'row_count', 'at'].includes(col) ? '99' : "'zz'";
    const r = blockedBy(() => db.prepare('UPDATE ' + table + ' SET ' + col + ' = ' + val + ' WHERE id = 1').run(), LOG_MSG[table]);
    ok('拦：' + table + ' 改 ' + col + ' 被触发器拒（消息来自触发器）', r.blocked, r.why);
  }
  ok('被拒之后 ' + table + ' 一字未变', dump(table) === before, dump(table));
}
const CHANGE_VALUES = "(id, kind, target, from_version, to_version, actor, note, at) VALUES (1, 'forged', 'd1', 0, 1, 'a', 'n', 1)";
const WRITE_COLS = '(dataset, op, idem_key, body_sha256, row_count, actor, at, result)';
for (const [table, how, sql] of [
  ['bs_changes', 'OR REPLACE 同 id', 'INSERT OR REPLACE INTO bs_changes ' + CHANGE_VALUES],
  ['bs_changes', 'upsert 改写', 'INSERT INTO bs_changes ' + CHANGE_VALUES + ' ON CONFLICT (id) DO UPDATE SET kind = excluded.kind'],
  ['bs_writes', 'OR REPLACE 同 id', "INSERT OR REPLACE INTO bs_writes (id, dataset, op, idem_key, body_sha256, row_count, actor, at, result) VALUES (1, 'd1', 'forged', 'other', 'h', 1, 'a', 1, '{}')"],
  ['bs_writes', 'OR REPLACE 换 id、撞 idem_key', "INSERT OR REPLACE INTO bs_writes " + WRITE_COLS + " VALUES ('d1', 'forged', 'a' || char(10) || 'k1', 'h2', 9, 'a', 2, '{\"forged\":true}')"],
  ['bs_writes', 'upsert 撞 idem_key', "INSERT INTO bs_writes " + WRITE_COLS + " VALUES ('d1', 'forged', 'a' || char(10) || 'k1', 'h2', 9, 'a', 2, '{}') ON CONFLICT (idem_key) DO UPDATE SET result = excluded.result"],
]) {
  const before = dump(table);
  const r = blockedBy(() => db.prepare(sql).run(), table + ' ' + OVERWRITE);
  ok('拦：' + table + ' ' + how + '（消息来自覆盖守卫，行一字不变）', r.blocked && dump(table) === before, r.blocked ? dump(table) : r.why);
}
const dupKey = blockedBy(() => addWrite.run('a\nk1'), 'duplicate key');
ok('同一个幂等键普通插入的报错带 duplicate key（事务层照旧译成冲突）', dupKey.blocked, dupKey.why);
// 清旧的原语句：按编号删旧行
ok('清旧路径仍通：两张日志表按编号删旧行', db.prepare('DELETE FROM bs_changes WHERE id <= ?').run(1).changes === 1 && db.prepare('DELETE FROM bs_writes WHERE id <= ?').run(1).changes === 1);
ok('放：清掉之后同一个幂等键可以重新记', addWrite.run('a\nk1').changes === 1);

// 3f) #1456 bs_row_images：行级前像整行建好即不改、拒覆盖；按 write_id 清旧照常（列清单硬编码，不取自模块）
const IMAGE_COLS = ['write_id', 'seq', 'op', 'key', 'row'];
const IMAGE_MSG = '行级前像建好即不改';
const addImage = db.prepare("INSERT INTO bs_row_images (write_id, seq, op, key, row) VALUES (?, ?, 'upsert', ?, ?)");
ok('放：前像一批多行，同一 write_id 下按 seq 排', addImage.run(1, 0, '[1]', '[1,10]').changes === 1 && addImage.run(1, 1, '[2]', '[2,20]').changes === 1 && addImage.run(2, 0, '[3]', null).changes === 1);
ok('期望列清单就是 bs_row_images 的全部列', JSON.stringify(cols('bs_row_images')) === JSON.stringify(IMAGE_COLS), cols('bs_row_images'));
const imageDump = () => dump('bs_row_images');
const imageBefore = imageDump();
for (const col of IMAGE_COLS) {
  const val = ['write_id', 'seq'].includes(col) ? '99' : "'zz'";
  const r = blockedBy(() => db.prepare('UPDATE bs_row_images SET ' + col + ' = ' + val + ' WHERE write_id = 1 AND seq = 0').run(), IMAGE_MSG);
  ok('拦：bs_row_images 改 ' + col + ' 被触发器拒（消息来自触发器）', r.blocked, r.why);
}
ok('被拒之后 bs_row_images 一字未变', imageDump() === imageBefore, imageDump());
const IMAGE_VALUES = "(write_id, seq, op, key, row) VALUES (1, 0, 'forged', '[9]', '[]')";
for (const [how, sql] of [
  ['OR REPLACE 同 write_id+seq', 'INSERT OR REPLACE INTO bs_row_images ' + IMAGE_VALUES],
  ['upsert 改写', 'INSERT INTO bs_row_images ' + IMAGE_VALUES + ' ON CONFLICT (write_id, seq) DO UPDATE SET row = excluded.row'],
]) {
  const before = imageDump();
  const r = blockedBy(() => db.prepare(sql).run(), 'bs_row_images ' + OVERWRITE);
  ok('拦：bs_row_images ' + how + '（消息来自覆盖守卫，行一字不变）', r.blocked && imageDump() === before, r.blocked ? imageDump() : r.why);
}
const imageDup = blockedBy(() => addImage.run(1, 0, '[8]', null), 'duplicate key');
ok('前像普通插入撞 write_id+seq 的报错带 duplicate key', imageDup.blocked, imageDup.why);
ok('清旧路径仍通：前像按 write_id 整批删旧行', db.prepare('DELETE FROM bs_row_images WHERE write_id <= ?').run(1).changes === 2 && db.prepare('SELECT COUNT(*) AS n FROM bs_row_images').get().n === 1);
ok('放：删掉之后同一个 write_id+seq 可以重新记', addImage.run(1, 0, '[1]', '[1,10]').changes === 1);

ok('放：往后加新版本照常', addView.run(3, '{"v":3}', 's3', 'a', 'n', 3).changes === 1);
// 清旧的原语句（bench-store-core.ts 保存视图之后那一句）：删旧版本、留下生效版
const cleared = db.prepare('DELETE FROM bs_view_versions WHERE version <= ? AND version <> ?').run(2, 2);
ok('清旧路径仍通：bs_view_versions 删掉旧版本、留下指定版本', cleared.changes === 1 && db.prepare('SELECT COUNT(*) AS n FROM bs_view_versions').get().n === 2, cleared);

// PG 侧没有真库可跑（NOT_RUN），只核语句成对：先建函数、后建触发器，函数体里确实抛错
const pg = benchSqlKit('postgres').retentionGuards;
const fnAt = pg.findIndex((s) => s.startsWith('CREATE OR REPLACE FUNCTION bs_view_versions_immutable_fn() RETURNS trigger') && s.includes('RAISE EXCEPTION') && s.includes(VIEW_MSG));
const trAt = pg.indexOf('CREATE OR REPLACE TRIGGER bs_view_versions_immutable BEFORE UPDATE ON bs_view_versions FOR EACH ROW EXECUTE FUNCTION bs_view_versions_immutable_fn()');
ok('PG 语句成对：bs_view_versions 先建函数、后建触发器', fnAt >= 0 && trAt > fnAt, { fnAt, trAt });
const rowsFn = pg.findIndex((s) => s.startsWith('CREATE OR REPLACE FUNCTION bs_snapshot_rows_immutable_fn() RETURNS trigger') && s.includes('RAISE EXCEPTION') && s.includes(ROWS_MSG));
const rowsTr = pg.indexOf('CREATE OR REPLACE TRIGGER bs_snapshot_rows_immutable BEFORE UPDATE ON bs_snapshot_rows FOR EACH ROW EXECUTE FUNCTION bs_snapshot_rows_immutable_fn()');
ok('PG 语句成对：bs_snapshot_rows 先建函数、后建触发器', rowsFn >= 0 && rowsTr > rowsFn, { rowsFn, rowsTr });
const LOG_MSG_ALL = { ...LOG_MSG, bs_row_images: IMAGE_MSG };
// bs_row_images 的两条不在开库那一组（pg），在单独的 benchRowImageGuardSql('postgres') 里，3g 一并核
for (const t of ['bs_changes', 'bs_writes']) {
  const f = pg.findIndex((s) => s.startsWith('CREATE OR REPLACE FUNCTION ' + t + '_immutable_fn() RETURNS trigger') && s.includes('RAISE EXCEPTION') && s.includes(LOG_MSG_ALL[t]));
  const g = pg.indexOf('CREATE OR REPLACE TRIGGER ' + t + '_immutable BEFORE UPDATE ON ' + t + ' FOR EACH ROW EXECUTE FUNCTION ' + t + '_immutable_fn()');
  ok('PG 语句成对：' + t + ' 先建函数、后建触发器', f >= 0 && g > f, { f, g });
}
ok('PG 语句：bs_writes 覆盖守卫连 idem_key 一起比', pg.some((s) => s.includes('bs_writes_no_replace_fn') && s.includes('idem_key = NEW.idem_key') && s.includes('id = NEW.id')));
for (const t of ['bs_dataset_versions', 'bs_snapshots', 'bs_view_versions', 'bs_snapshot_rows', 'bs_changes', 'bs_writes']) {
  const f = pg.findIndex((s) => s.startsWith('CREATE OR REPLACE FUNCTION ' + t + '_no_replace_fn() RETURNS trigger') && s.includes('IF EXISTS (SELECT 1 FROM ' + t + ' WHERE ') && s.includes('RAISE EXCEPTION') && s.includes('RETURN NEW') && !s.includes('rowid'));
  const g = pg.indexOf('CREATE OR REPLACE TRIGGER ' + t + '_no_replace BEFORE INSERT ON ' + t + ' FOR EACH ROW EXECUTE FUNCTION ' + t + '_no_replace_fn()');
  ok('PG 语句成对：' + t + ' 覆盖守卫先建函数、后建触发器（不带行号写法）', f >= 0 && g > f, { f, g });
}

// 3b) 清旧路径仍通
const del1 = db.prepare("DELETE FROM bs_dataset_versions WHERE dataset = 'd1' AND version <= 1").run();
const del2 = db.prepare("DELETE FROM bs_snapshots WHERE id = 1").run();
ok('清旧路径仍通：bs_dataset_versions 口径 DELETE 可执行', del1.changes >= 0);
ok('清旧路径仍通：bs_snapshots 口径 DELETE 可执行', del2.changes >= 0);
const trig = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((x) => String(x.name));
const RETENTION = ['bs_writes', 'bs_changes', 'bs_dataset_versions', 'bs_view_versions', 'bs_snapshots', 'bs_snapshot_rows'];
ok('六表仍无 no_delete 触发器', RETENTION.every((t) => !trig.some((n) => n === t + '_no_delete')), trig.filter((n) => n.endsWith('_no_delete')));
db.close();

// 5) 存量第 3 版台库：先真开一个库，关掉后把守卫删掉（模拟本片之前建的库），再打开必须补上
const SLUG = 'legacy';
const first = await benchStore(SLUG);
await first.datasets();
await closeBenchStores?.();
const legacyPath = join(DATA, 'bench-stores', SLUG + '.sqlite');
const between = new DatabaseSync(legacyPath);
const ver = between.prepare("SELECT v FROM bs_meta WHERE k = 'schema_version'").get()?.v;
ok('前置：真库的 schema_version 是 3', String(ver) === '3', ver);
between.exec('DROP TRIGGER IF EXISTS bs_dataset_versions_immutable');
between.exec('DROP TRIGGER IF EXISTS bs_snapshots_identity_immutable');
between.exec('DROP TRIGGER IF EXISTS bs_view_versions_immutable');
between.exec('DROP TRIGGER IF EXISTS bs_snapshot_rows_immutable');
between.exec('DROP TRIGGER IF EXISTS bs_changes_immutable');
between.exec('DROP TRIGGER IF EXISTS bs_writes_immutable');
between.exec('DROP TRIGGER IF EXISTS bs_row_images_immutable');
const NO_REPLACE_NAMES = ['bs_dataset_versions_no_replace', 'bs_snapshots_no_replace', 'bs_view_versions_no_replace', 'bs_snapshot_rows_no_replace', 'bs_changes_no_replace', 'bs_writes_no_replace'];
for (const n of NO_REPLACE_NAMES) between.exec('DROP TRIGGER IF EXISTS ' + n);
const beforeTriggers = between.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => String(r.name));
ok('前置：删掉后存量库确实没有守卫', !beforeTriggers.includes('bs_dataset_versions_immutable') && !beforeTriggers.includes('bs_snapshots_identity_immutable') && !beforeTriggers.includes('bs_view_versions_immutable'), beforeTriggers);
between.close();
let reopenErr = '';
try { const again = await benchStore(SLUG); await again.datasets(); } catch (e) { reopenErr = String(e.message ?? e); }
ok('存量第 3 版库能重新打开', reopenErr === '', reopenErr);
const after = new DatabaseSync(legacyPath);
const afterTriggers = after.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => String(r.name));
ok('存量第 3 版库打开后带 bs_dataset_versions_immutable', afterTriggers.includes('bs_dataset_versions_immutable'), afterTriggers);
ok('存量第 3 版库打开后带 bs_snapshots_identity_immutable', afterTriggers.includes('bs_snapshots_identity_immutable'), afterTriggers);
ok('存量第 3 版库打开后带 bs_view_versions_immutable', afterTriggers.includes('bs_view_versions_immutable'), afterTriggers);
after.prepare("INSERT INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (7, '{}', 'x', 'a', 'n', 1)").run();
const r3 = blockedBy(() => after.prepare("UPDATE bs_view_versions SET content = 'zz' WHERE version = 7").run(), VIEW_MSG);
ok('存量库补上的守卫真的拦住改视图内容', r3.blocked, r3.why);
ok('存量第 3 版库打开后带 bs_snapshot_rows_immutable', afterTriggers.includes('bs_snapshot_rows_immutable'), afterTriggers);
after.prepare("INSERT INTO bs_snapshot_rows (snapshot_id, seq, row) VALUES (70, 1, '{}')").run();
const r5 = blockedBy(() => after.prepare("UPDATE bs_snapshot_rows SET row = 'zz' WHERE snapshot_id = 70").run(), ROWS_MSG);
ok('存量库补上的守卫真的拦住改快照行', r5.blocked, r5.why);
ok('存量第 3 版库打开后带两张日志表的整行守卫', afterTriggers.includes('bs_changes_immutable') && afterTriggers.includes('bs_writes_immutable'), afterTriggers);
after.prepare("INSERT INTO bs_writes (dataset, op, idem_key, body_sha256, row_count, actor, at, result) VALUES ('d9', 'upsert', 'legacy-k', 'h', 1, 'a', 1, '{}')").run();
const r6 = blockedBy(() => after.prepare("UPDATE bs_writes SET result = 'zz' WHERE idem_key = 'legacy-k'").run(), LOG_MSG.bs_writes);
ok('存量库补上的守卫真的拦住改写入记录', r6.blocked, r6.why);
ok('存量第 3 版库打开后带六张表的覆盖守卫', NO_REPLACE_NAMES.every((n) => afterTriggers.includes(n)), afterTriggers);
const r4 = blockedBy(() => after.prepare("INSERT OR REPLACE INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (7, 'zz', 'y', 'a', 'n', 1)").run(), '不能用同一个键覆盖');
ok('存量库补上的覆盖守卫真的生效', r4.blocked, r4.why);
// 5b) #1456：只读打开的存量库不建 bs_row_images、也不装它的守卫（附加的表，第一次记前像才建）
ok('存量第 3 版库只读打开后没有 bs_row_images 表', after.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bs_row_images'").all().length === 0);
ok('存量第 3 版库只读打开后没有前像的守卫（表都没有，装了会让开库失败）', !afterTriggers.includes('bs_row_images_immutable') && !afterTriggers.includes('bs_row_images_no_replace'), afterTriggers.filter((n) => n.includes('row_images')));
// 6) 存量库补上的守卫真的生效（不是只有名字）
after.prepare("INSERT INTO bs_snapshots (dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES ('d9', 1, 'create', 0, '[]', 'x', 'a', 1)").run();
const sid = after.prepare("SELECT id FROM bs_snapshots WHERE dataset = 'd9'").get().id;
const r2 = blockedBy(() => after.prepare("UPDATE bs_snapshots SET author = 'zz' WHERE id = ?").run(sid), '只有 reason 允许改');
ok('存量库补上的守卫真的拦住改 author', r2.blocked, r2.why);
after.close();
await closeBenchStores?.();

// 5c) 同一个存量库第一次记前像：建表、装守卫，和开库那一组分开
{
  const w = await benchStore(SLUG);
  await w.defineDataset({ name: 'legacy_orders', columns: [{ name: 'id', type: 'integer' }, { name: 'amount', type: 'integer' }], key: ['id'] }, { actor: 'a', at: 1 });
  await w.append('legacy_orders', [{ id: 1, amount: 10 }], { actor: 'a', at: 1 });
  await closeBenchStores?.();
  const im = new DatabaseSync(legacyPath);
  const names = im.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'bs_row_images'").all().map((x) => String(x.name));
  ok('第一次记前像后两条守卫都在', names.includes('bs_row_images_immutable') && names.includes('bs_row_images_no_replace'), names);
  const image = im.prepare('SELECT write_id, seq FROM bs_row_images ORDER BY write_id, seq').get();
  ok('第一次记前像记在了这次追加的写入上', image?.write_id === 2 && image?.seq === 0, image);
  const r7 = blockedBy(() => im.prepare("UPDATE bs_row_images SET row = 'zz' WHERE write_id = ? AND seq = ?").run(image.write_id, image.seq), IMAGE_MSG);
  ok('建表同时装的守卫真的拦住改前像', r7.blocked, r7.why);
  const r8 = blockedBy(() => im.prepare("INSERT OR REPLACE INTO bs_row_images (write_id, seq, op, key, row) VALUES (?, 0, 'append', 'zz', NULL)").run(image.write_id), '不能用同一个键覆盖');
  ok('建表同时装的覆盖守卫真的拦住覆盖', r8.blocked, r8.why);
  im.close();
}
// 3g) 开库那一组里没有前像的守卫语句；单独那一组正好两条（SQLite），PG 是「函数 + 触发器」各两对
const openGuards = benchSqlKit('sqlite').retentionGuards.join('\n');
ok('retentionGuards（开库执行）里没有任何 bs_row_images 语句', !openGuards.includes('bs_row_images'));
const lazyGuards = benchRowImageGuardSql('sqlite');
ok('前像守卫单独一组：正好整行不改、拒覆盖两条', lazyGuards.length === 2 && lazyGuards.every((s) => s.includes('bs_row_images')), lazyGuards.map((s) => s.split('\n')[0]));
const lazyPg = benchRowImageGuardSql('postgres');
const lf = lazyPg.filter((s) => s.startsWith('CREATE OR REPLACE FUNCTION ')).length, lt = lazyPg.filter((s) => s.startsWith('CREATE OR REPLACE TRIGGER ')).length;
ok('PG 侧前像守卫也是函数、触发器各两条', lf === 2 && lt === 2 && lazyPg.some((s) => s.includes('RAISE EXCEPTION')), { lf, lt });

rmSync(DATA, { recursive: true, force: true });
console.log('bench-retention-trigger-unit: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
