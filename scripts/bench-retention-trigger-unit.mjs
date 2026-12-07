#!/usr/bin/env node
/**
 * #994 路线 B 首片的红点用例：口径 docs/data-views.md §14。
 *  - bs_dataset_versions：改 sha256 必须被触发器拦（旧代码上红点）；改 author/note 照常通过。
 *  - bs_snapshots：改 reason 照常通过（replace 归因路径，bench-store-core.ts:1251）；改 dataset/dataset_version/at 必须被拦。
 *  - 清旧路径仍通：六表的清旧 DELETE 不受影响（audit 脚本锁 no_delete 不存在；这里直接跑清旧语义的 DELETE）。
 * 用法：node scripts/bench-retention-trigger-unit.mjs
 */
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', 'bench-retention-trigger-unit');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'main'), { recursive: true });
process.env.DATA_DIR = join(OUT, 'main');
const { benchSqlKit } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'db.ts')).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + ' ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))); } };

const kit = benchSqlKit('sqlite');
const db = new DatabaseSync(join(OUT, 't.sqlite'));
for (const s of kit.schema) db.exec(s);

const ins = db.prepare("INSERT INTO bs_dataset_versions (dataset, version, title, columns, key_cols, author, note, at) VALUES ('d1', 1, 't', '[]', '[]', 'a', 'n', 1)");
ins.run();
const insSnap = db.prepare("INSERT INTO bs_snapshots (dataset, dataset_version, reason, row_count, content, content_sha256, author, at) VALUES ('d1', 1, 'create', 0, '[]', 'x', 'a', 1)");
insSnap.run();

// 红点 1：改 sha256 被拦
let blocked = false;
try { db.prepare("UPDATE bs_dataset_versions SET sha256 = 'deadbeef' WHERE dataset = 'd1' AND version = 1").run(); } catch { blocked = true; }
ok('红点：bs_dataset_versions 改 sha256 被触发器拦', blocked);

// 放行：改 note 不碰 sha256
let noteOk = false;
try { db.prepare("UPDATE bs_dataset_versions SET note = 'n2' WHERE dataset = 'd1' AND version = 1").run(); noteOk = true; } catch {}
ok('放行：bs_dataset_versions 改 note 不受影响', noteOk);

// 红点 2：改 snapshot 身份列被拦（dataset/dataset_version/at）
for (const [col, val] of [['dataset', "'d2'"], ['dataset_version', '9'], ['at', '99']]) {
  let b = false;
  try { db.prepare('UPDATE bs_snapshots SET ' + col + ' = ' + val + ' WHERE id = 1').run(); } catch { b = true; }
  ok('红点：bs_snapshots 改 ' + col + ' 被触发器拦', b);
}

// 放行：改 reason（replace 归因路径）
let reasonOk = false;
try { db.prepare("UPDATE bs_snapshots SET reason = 'replace' WHERE id = 1").run(); reasonOk = true; } catch {}
ok('放行：bs_snapshots 改 reason 不受影响（replace 归因路径）', reasonOk);

// 清旧路径仍通：按口径的 DELETE 语义照常执行
const del1 = db.prepare("DELETE FROM bs_dataset_versions WHERE dataset = 'd1' AND version <= 1").run();
const del2 = db.prepare("DELETE FROM bs_snapshots WHERE id = 1").run();
ok('清旧路径仍通：bs_dataset_versions 口径 DELETE 可执行', del1.changes >= 0);
ok('清旧路径仍通：bs_snapshots 口径 DELETE 可执行', del2.changes >= 0);

// 六表无 no_delete（与 bench-table-guard-audit 同口径，双保险）
const trig = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((x) => String(x.name));
const RETENTION = ['bs_writes', 'bs_changes', 'bs_dataset_versions', 'bs_view_versions', 'bs_snapshots', 'bs_snapshot_rows'];
ok('六表仍无 no_delete 触发器', RETENTION.every((t) => !trig.some((n) => n === t + '_no_delete')));

db.close();
rmSync(OUT, { recursive: true, force: true });
console.log('bench-retention-trigger-unit: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
