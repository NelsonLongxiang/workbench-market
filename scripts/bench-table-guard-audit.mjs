#!/usr/bin/env node
/**
 * #994 的只读核账：锁「六张清旧表没有 no_delete 触发器、覆盖守卫只在已守的四张上、报告族四条表的三条守护都在」。
 *
 * 口径见 docs/data-views.md 第十四节。这条测试**不加任何触发器、不改任何行为**，只读建出来的库：
 * 六张清旧表（bs_writes、bs_changes、bs_dataset_versions、bs_view_versions、bs_snapshots、bs_snapshot_rows）
 * 任何一条 `_no_delete` 都不许出现（加了等于把清旧打死）；`bs_report_responses` 的
 * `_no_update` / `_no_delete` / `_no_replace` 三条必须都在（db.ts 的报告族守护，来自 #1313 / #1324）。
 *
 * 用法：node scripts/bench-table-guard-audit.mjs
 */
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `bench-table-guard-audit-${process.pid}-${Date.now().toString(36)}`);
mkdirSync(join(OUT, 'main'), { recursive: true });
process.env.DATA_DIR = join(OUT, 'main');
const { benchSqlKit } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'db.ts')).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); } };

const RETENTION = ['bs_writes', 'bs_changes', 'bs_dataset_versions', 'bs_view_versions', 'bs_snapshots', 'bs_snapshot_rows'];
const REPORT_TRIO_TABLE = 'bs_report_responses';

try {
  const kit = benchSqlKit('sqlite');
  const file = join(OUT, 'audit.sqlite');
  const db = new DatabaseSync(file);
  for (const s of kit.schema) db.exec(s);
  for (const s of kit.reportSchema) db.exec(s);

  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
  const triggers = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => ({ name: String(r.name), table: String(r.tbl_name) }));

  ok('六张清旧表都建出来了', RETENTION.every((t) => tables.has(t)), RETENTION.filter((t) => !tables.has(t)));

  // 1) 六张清旧表不许有 no_delete —— 它们靠 DELETE 清旧（文件:行见 docs/data-views.md 第十四节）
  for (const t of RETENTION) {
    const forbidden = triggers.filter((g) => g.table === t && /_no_delete$/.test(g.name));
    ok(`${t}：没有 no_delete 触发器（清旧靠 DELETE，不能锁死）`, forbidden.length === 0, forbidden.map((g) => g.name));
  }

  // 2) 报告族回应表的三条守护必须都在（db.ts:3217-3225，来自 #1313 / #1324）
  const trioNames = [`${REPORT_TRIO_TABLE}_no_update`, `${REPORT_TRIO_TABLE}_no_delete`, `${REPORT_TRIO_TABLE}_no_replace`];
  const have = new Set(triggers.map((g) => g.name));
  ok('bs_report_responses 的三条守护都在（不能改 / 不能删 / 不能用同一个键覆盖）', trioNames.every((n) => have.has(n)), trioNames.filter((n) => !have.has(n)));

  // 3) 六张表也不该被误加整表的 no_update（bs_snapshots 只允许改 reason；改写守卫走 *_immutable 窄规则）
  for (const t of RETENTION) {
    const forbidden = triggers.filter((g) => g.table === t && /_no_update$/.test(g.name));
    ok(`${t}：没有 no_update（只允许窄规则，见第十四节）`, forbidden.length === 0, forbidden.map((g) => g.name));
  }
  // 3a) 覆盖守卫（不能用同一个键覆盖）：已守的四张表要有，另两张还没做。开台库时执行的是 retentionGuards
  for (const s of kit.retentionGuards) db.exec(s);
  const guarded = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => String(r.name)));
  for (const t of RETENTION) {
    const want = ['bs_dataset_versions', 'bs_snapshots', 'bs_view_versions', 'bs_snapshot_rows'].includes(t);
    ok(`${t}：覆盖守卫${want ? '在' : '还没有'}（见第十四节）`, guarded.has(`${t}_no_replace`) === want, [...guarded].filter((n) => n.startsWith(t)));
    ok(`${t}：开库守卫跑完也没有 no_delete`, !guarded.has(`${t}_no_delete`));
  }

  // 4) 现状读数：报告族四表共 13 条触发器（4 表 × 3 + 论断冻结 1），不因本片而增减
  const reportTriggers = triggers.filter((g) => ['bs_report_bindings', 'bs_reports', 'bs_report_claims', 'bs_report_responses'].includes(g.table));
  ok('报告族四表共 13 条触发器（含论断冻结 1 条）', reportTriggers.length === 13, reportTriggers.map((g) => g.name));

  db.close();
} finally {
  rmSync(OUT, { recursive: true, force: true });
  console.log(`bench-table-guard-audit: ${pass} passed / ${fail} failed`);
  process.exit(fail ? 1 : 0);
}