#!/usr/bin/env node
/**
 * #994 路线 B 的红点用例：口径 docs/data-views.md §14（2026-12-07 按实际列修正）。
 * 首片守 bs_dataset_versions、bs_snapshots；第二片守 bs_view_versions（整行建好即不改，清旧 DELETE 仍通）。
 *
 * 三面都要测到（评审 7491128844 的教训）：
 *  1. 拦：改受守列 -> 必须报**触发器自己**的消息（不是「no such column」这类语句错误），否则算没拦住；
 *  2. 放：改 reason（replace 归因路径 bench-store-core.ts:1251）必须通过；
 *  3. 清旧 DELETE 必须仍然能跑；且六张清旧表没有 no_delete。
 * 另外测两件评审点出的结构性事实：
 *  4. bs_dataset_versions 没有 sha256 列（触发器不能写成 UPDATE OF sha256——那会静默失效）；
 *  5. 存量第 3 版台库打开后也带守卫（init 每次开库执行 retentionGuards）。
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
const { RETENTION_GUARDS } = await import('../server/src/bench-retention-triggers.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + ' ' + (typeof x === 'string' ? x : JSON.stringify(x))); } };
/** 期待被触发器拦：只认消息里带指定片段的错误，别的异常（语法、缺列）不算拦住 */
const blockedBy = (fn, needle) => { try { fn(); return { blocked: false, why: 'no error' }; } catch (e) { const m = String(e.message ?? e); return { blocked: m.includes(needle), why: m }; } };

const kit = benchSqlKit('sqlite');
const db = new DatabaseSync(join(DATA, 'unit.sqlite'));
for (const s of kit.schema) db.exec(s);
for (const s of kit.retentionGuards) db.exec(s);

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
const upsert = blockedBy(() => db.prepare("INSERT INTO bs_view_versions (version, content, sha256, author, note, at) VALUES (1, 'zz', 'zz', 'a', 'n', 1) ON CONFLICT (version) DO UPDATE SET content = excluded.content").run(), VIEW_MSG);
ok('拦：bs_view_versions 同版本号 upsert 改写也被拒', upsert.blocked, upsert.why);
ok('被拒之后第 1 版一字未变', viewRow() === viewBefore, viewRow());
ok('放：往后加新版本照常', addView.run(3, '{"v":3}', 's3', 'a', 'n', 3).changes === 1);
// 清旧的原语句（bench-store-core.ts 保存视图之后那一句）：删旧版本、留下生效版
const cleared = db.prepare('DELETE FROM bs_view_versions WHERE version <= ? AND version <> ?').run(2, 2);
ok('清旧路径仍通：bs_view_versions 删掉旧版本、留下指定版本', cleared.changes === 1 && db.prepare('SELECT COUNT(*) AS n FROM bs_view_versions').get().n === 2, cleared);

// PG 侧没有真库可跑（NOT_RUN），只核语句成对：先建函数、后建触发器，函数体里确实抛错
const pg = benchSqlKit('postgres').retentionGuards;
const fnAt = pg.findIndex((s) => s.startsWith('CREATE OR REPLACE FUNCTION bs_view_versions_immutable_fn() RETURNS trigger') && s.includes('RAISE EXCEPTION') && s.includes(VIEW_MSG));
const trAt = pg.indexOf('CREATE OR REPLACE TRIGGER bs_view_versions_immutable BEFORE UPDATE ON bs_view_versions FOR EACH ROW EXECUTE FUNCTION bs_view_versions_immutable_fn()');
ok('PG 语句成对：bs_view_versions 先建函数、后建触发器', fnAt >= 0 && trAt > fnAt, { fnAt, trAt });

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
// 6) 存量库补上的守卫真的生效（不是只有名字）
after.prepare("INSERT INTO bs_snapshots (dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES ('d9', 1, 'create', 0, '[]', 'x', 'a', 1)").run();
const sid = after.prepare("SELECT id FROM bs_snapshots WHERE dataset = 'd9'").get().id;
const r2 = blockedBy(() => after.prepare("UPDATE bs_snapshots SET author = 'zz' WHERE id = ?").run(sid), '只有 reason 允许改');
ok('存量库补上的守卫真的拦住改 author', r2.blocked, r2.why);
after.close();
await closeBenchStores?.();

rmSync(DATA, { recursive: true, force: true });
console.log('bench-retention-trigger-unit: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
