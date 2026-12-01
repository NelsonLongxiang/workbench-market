#!/usr/bin/env node
/**
 * #994 P1：台库报告族只增守护的合同清单与只读核账（server/src/services/bench-report-guards.ts）。全是合成库：隔离目录里现建的 SQLite 文件，不碰任何真实台库。
 *
 *   C1 合同清单来自 benchSqlKit('sqlite').reportSchema 同一份语句：四张报告表各三条（不能改 / 不能删 / 不能用同一个键覆盖）、论断冻结一条、两条更正链唯一索引；
 *      六张有清旧职责的表（bs_writes、bs_changes、bs_dataset_versions、bs_view_versions、bs_snapshots、bs_snapshot_rows）一条都不在
 *   C2 按现在的写法建齐的库：全部 present
 *   C3 没建报告表的台：no-report-tables、全部 not-checked；核账前后库文件逐字节不变、没有因为核账建出报告表
 *   C4 删掉一条触发器 → 只有它 missing；删掉更正链唯一索引 → missing
 *   C5 同名触发器定义被换（多了 WHEN 条件、报错文字改了）→ definition-mismatch，不当成 present
 *   C6 核账只读：在只读连接上跑得通；跑完库文件逐字节不变；再跑一次结果完全相同
 *   C7 PostgreSQL：现在不核，engine-not-supported、全部 not-checked（不冒充已守护）
 *   C8 合法路径不受影响：六张表照旧能清旧、改快照原因；报告回应照旧能追加，改、删照旧被拦（守护还在）
 *
 *   node scripts/bench-report-guards-test.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `bench-report-guards-${process.pid}-${Date.now().toString(36)}`);
mkdirSync(join(OUT, 'main'), { recursive: true });
process.env.DATA_DIR = join(OUT, 'main'); // db.ts 一引用就开主库：开在隔离目录里
const { benchSqlKit } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'db.ts')).href);
const { inspectReportGuards, REPORT_GUARD_TABLES } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'services', 'bench-report-guards.ts')).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); } };
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const kit = benchSqlKit('sqlite');
const contract = kit.reportGuards;
const RETENTION = ['bs_writes', 'bs_changes', 'bs_dataset_versions', 'bs_view_versions', 'bs_snapshots', 'bs_snapshot_rows'];

/** 照现在的写法建一个台库文件；withReports 为假时不建报告族（和「开库不建、第一次生成报告才建」一样） */
function makeStore(name, withReports = true) {
  const file = join(OUT, `${name}.sqlite`);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = DELETE'); // 不留 -wal/-shm，库文件字节就是全部状态
  for (const s of kit.schema) db.exec(s);
  if (withReports) for (const s of kit.reportSchema) db.exec(s);
  db.close();
  return file;
}
const inspectFile = (file, engine = 'sqlite') => { const ro = new DatabaseSync(file, { readOnly: true }); try { return inspectReportGuards(ro, engine, contract); } finally { ro.close(); } };
const statusOf = (inv) => Object.fromEntries(inv.results.map((r) => [r.name, r.status]));

try {
  // C1
  const names = contract.map((g) => g.name);
  const triggers = contract.filter((g) => g.type === 'trigger');
  ok('C1 合同清单：四张报告表各三条守护、论断冻结一条、两条更正链唯一索引，共 15 条，都来自 reportSchema 原句',
    contract.length === 15 && REPORT_GUARD_TABLES.every((t) => ['no_update', 'no_delete', 'no_replace'].every((k) => contract.some((g) => g.table === t && g.kind === k)))
      && names.includes('bs_report_claims_frozen') && contract.filter((g) => g.kind === 'unique_chain').length === 2 && contract.every((g) => kit.reportSchema.includes(g.sql)) && triggers.length === 13, names);
  // #1192 评审 N1：reportSchema 里每一条触发器、唯一索引都要进清单（名字后缀不认识、AFTER 触发器都不能静默漏掉）
  const declared = kit.reportSchema.filter((s) => /^\s*CREATE\s+(?:TRIGGER|UNIQUE\s+INDEX)\b/i.test(s));
  ok('C1 reportSchema 里的每一条触发器和唯一索引都在清单里，一条不漏', declared.length > 0 && declared.length === contract.length && declared.every((s) => contract.some((g) => g.sql === s)), { declared: declared.length, contract: contract.length });
  ok('C1 六张有清旧职责的表不在只增清单里', contract.every((g) => !RETENTION.includes(g.table)) && RETENTION.every((t) => !names.some((n) => n.startsWith(t + '_'))), names);

  // C2
  const full = makeStore('full');
  const inv = inspectFile(full);
  ok('C2 按现在的写法建齐的库：scope checked、15 条全部 present', inv.scope === 'checked' && inv.counts.present === 15 && inv.results.length === 15, inv.counts);

  // C3
  const bare = makeStore('bare', false);
  const bareBefore = sha(bare);
  const invBare = inspectFile(bare);
  const tablesAfter = (() => { const d = new DatabaseSync(bare, { readOnly: true }); try { return d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name); } finally { d.close(); } })();
  ok('C3 没建报告表的台：no-report-tables、15 条 not-checked；核账没有建出报告表，库文件逐字节不变',
    invBare.scope === 'no-report-tables' && invBare.counts['not-checked'] === 15 && !tablesAfter.some((t) => REPORT_GUARD_TABLES.includes(t)) && sha(bare) === bareBefore, { scope: invBare.scope, counts: invBare.counts });

  // C4
  const dropped = makeStore('dropped');
  { const d = new DatabaseSync(dropped); d.exec('DROP TRIGGER bs_report_responses_no_delete; DROP INDEX idx_bs_report_responses_supersedes'); d.close(); }
  const invDrop = statusOf(inspectFile(dropped));
  ok('C4 删掉回应表的不能删触发器和更正链唯一索引：只有这两条 missing，其余 present',
    invDrop.bs_report_responses_no_delete === 'missing' && invDrop.idx_bs_report_responses_supersedes === 'missing'
      && Object.entries(invDrop).filter(([n]) => !['bs_report_responses_no_delete', 'idx_bs_report_responses_supersedes'].includes(n)).every(([, s]) => s === 'present'), invDrop);

  // C5
  const changed = makeStore('changed');
  { const d = new DatabaseSync(changed);
    d.exec("DROP TRIGGER bs_reports_no_update; CREATE TRIGGER bs_reports_no_update BEFORE UPDATE ON bs_reports WHEN NEW.subject = 'never' BEGIN SELECT RAISE(ABORT, 'bs_reports 建好不能改'); END");
    d.exec("DROP TRIGGER bs_report_claims_no_delete; CREATE TRIGGER bs_report_claims_no_delete BEFORE DELETE ON bs_report_claims BEGIN SELECT RAISE(ABORT, '别的说法'); END");
    d.close(); }
  const invChanged = statusOf(inspectFile(changed));
  ok('C5 同名但定义被换（加了 WHEN 只拦一部分、报错文字改了）：definition-mismatch，不当成 present',
    invChanged.bs_reports_no_update === 'definition-mismatch' && invChanged.bs_report_claims_no_delete === 'definition-mismatch' && Object.values(invChanged).filter((s) => s === 'present').length === 13, invChanged);

  // C6
  const before = sha(full);
  const again = inspectFile(full);
  ok('C6 核账只读：只读连接上跑得通，跑完库文件逐字节不变，再跑一次结果完全相同', sha(full) === before && JSON.stringify(again) === JSON.stringify(inv));

  // C7
  const pg = inspectFile(full, 'postgres');
  ok('C7 PostgreSQL 现在不核：engine-not-supported、全部 not-checked', pg.scope === 'engine-not-supported' && pg.counts['not-checked'] === 15 && pg.counts.present === 0, pg.counts);
  ok('C7 PostgreSQL 分支的合同里没有触发器（成对守护随换库另做），不冒充已守护', benchSqlKit('postgres').reportGuards.every((g) => g.type === 'index'));

  // C8
  { const d = new DatabaseSync(full);
    const cols = (t) => d.prepare(`PRAGMA table_info(${t})`).all();
    const insertDefaults = (t) => { const cs = cols(t).filter((c) => !(c.pk && c.type === 'INTEGER')); d.prepare(`INSERT INTO ${t} (${cs.map((c) => c.name).join(', ')}) VALUES (${cs.map(() => '?').join(', ')})`).run(...cs.map((c) => (/INT/i.test(c.type) ? 1 : 'x'))); };
    const legal = [];
    for (const t of ['bs_writes', 'bs_changes', 'bs_snapshots']) { insertDefaults(t); }
    legal.push(d.prepare('DELETE FROM bs_writes').run().changes, d.prepare('DELETE FROM bs_changes').run().changes, d.prepare("UPDATE bs_snapshots SET reason = 'changed'").run().changes);
    ok('C8 六张表的合法路径照旧：清旧日志、改快照原因都成功', legal.every((n) => n === 1), legal);
    d.prepare("INSERT INTO bs_reports (dimension_id, template_version, template_sha256, binding_version, subject, inputs, body, sources, content_sha256, producer, producer_kind, supersedes, created_at, claim_count) VALUES ('d', 1, 'x', 1, 's', '{}', '{}', '[]', 'x', 'p', 'human', NULL, 1, 0)").run();
    const rid = d.prepare('SELECT id FROM bs_reports').get().id;
    d.prepare("INSERT INTO bs_report_responses (report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) VALUES (?, '', 'agree', 'r', 'u', 'human', '', NULL, 1)").run(rid);
    const first = d.prepare('SELECT id FROM bs_report_responses').get().id;
    d.prepare("INSERT INTO bs_report_responses (report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) VALUES (?, '', 'disagree', 'r2', 'u', 'human', '', ?, 2)").run(rid, first);
    const rejected = (sql) => { try { d.prepare(sql).run(); return false; } catch (e) { return /不能/.test(String(e.message)); } };
    const fork = (() => { try { d.prepare("INSERT INTO bs_report_responses (report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) VALUES (?, '', 'agree', 'r3', 'u', 'human', '', ?, 3)").run(rid, first); return false; } catch (e) { return /UNIQUE/i.test(String(e.message)); } })();
    ok('C8 报告回应照旧能追加、接链头；改、删、同键覆盖照旧被守护拦下，分叉被唯一索引拦下',
      d.prepare('SELECT COUNT(*) AS n FROM bs_report_responses').get().n === 2 && rejected("UPDATE bs_report_responses SET reason = 'x'") && rejected('DELETE FROM bs_report_responses')
        && rejected(`INSERT OR REPLACE INTO bs_report_responses (id, report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at) VALUES (${first}, ${rid}, '', 'agree', 'r', 'u', 'human', '', NULL, 1)`) && fork);
    d.close(); }
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`bench-report-guards-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
