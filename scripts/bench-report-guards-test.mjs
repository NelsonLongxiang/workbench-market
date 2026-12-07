#!/usr/bin/env node
/**
 * #994 P1/P2：台库报告族只增守护的合同清单与只读核账（server/src/services/bench-report-guards.ts）。
 * SQLite 用隔离目录里现建的合成库；PostgreSQL 用模拟 PG 14+ pg_catalog 的合成异步夹具，不碰任何真实台库，也不连外部数据库。
 *
 *   C1 合同清单来自 benchSqlKit('sqlite').reportSchema 同一份语句：四张报告表各三条（不能改 / 不能删 / 不能用同一个键覆盖）、论断冻结一条、两条更正链唯一索引；
 *      六张有清旧职责的表（bs_writes、bs_changes、bs_dataset_versions、bs_view_versions、bs_snapshots、bs_snapshot_rows）一条都不在
 *   C2 按现在的写法建齐的库：全部 present
 *   C3 没建报告表的台：no-report-tables、全部 not-checked；核账前后库文件逐字节不变、没有因为核账建出报告表
 *   C4 删掉一条触发器 → 只有它 missing；删掉更正链唯一索引 → missing
 *   C5 同名触发器定义被换（多了 WHEN 条件、报错文字改了）→ definition-mismatch，不当成 present
 *   C6 核账只读：在只读连接上跑得通；跑完库文件逐字节不变；再跑一次结果完全相同
 *   C7 同步入口不冒充核 PostgreSQL：inspectReportGuards(sqliteConn, 'postgres', ...) 仍回 engine-not-supported、全部 not-checked
 *   C8 合法路径不受影响：六张表照旧能清旧、改快照原因；报告回应照旧能追加，改、删照旧被拦（守护还在）
 *   C9 PostgreSQL 合同与 SQLite 1:1 对齐：同源 15 条（13 条触发器带同源函数名与函数体 + 2 条唯一索引），所有函数先于触发器定义、无孤儿函数、六张清旧表不在内
 *   C10 PostgreSQL 合成 pg_catalog 齐备库（public 与自定义 schema、USING btree、WHERE 外层括号、tgenabled=O/A）：15 条全部 present，且仅发三条只读 SELECT
 *   C11 PostgreSQL 没建报告表的台：no-report-tables、15 条 not-checked，只查一次表目录，不查触发器/索引、不建表
 *   C12 PostgreSQL 缺一条触发器和一条唯一索引：仅这两条 missing，其余 13 条 present
 *   C13 PostgreSQL 篡改反例（加 WHEN、禁用 tgenabled=D/R、改空或改错函数体、跨 schema 绑定函数、索引 indisvalid=false、换 USING hash / 去 WHERE / 加额外谓词、挂错表）全部抓出，不误判 present
 *   C14 跨方言防呆：拿 SQLite 合同喂给 inspectPostgresReportGuards，13 条触发器绝不当 present
 *   C16 复合主键的两张表：已有的行不能被后来的插入顶掉；正常追加照常
 *   C17 存量台库打开时只把已知的旧定义换成现在的，认不出的不动
 *   C18 PostgreSQL 侧不受这次改动影响
 *   C15 PostgreSQL DDL 卫生：不含 SQLite 专有写法（RAISE(ABORT / AUTOINCREMENT / INSERT OR REPLACE / CREATE TRIGGER IF NOT EXISTS），所有插入前守护均含 RAISE EXCEPTION 与 RETURN NEW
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
const {
  inspectReportGuards,
  inspectPostgresReportGuards,
  PG_REPORT_GUARD_QUERIES,
  REPORT_GUARD_TABLES,
} = await import(pathToFileURL(join(ROOT, 'server', 'src', 'services', 'bench-report-guards.ts')).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); } };
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const kit = benchSqlKit('sqlite');
const contract = kit.reportGuards;
const pgKit = benchSqlKit('postgres');
const pgContract = pgKit.reportGuards;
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

/** 构造贴近 PostgreSQL 14+ pg_catalog 实际返回形态的只读异步夹具（含 schema 前缀、USING btree、WHERE 外层括号） */
function makePgCatalogFixture({ schema = 'public', withReports = true, qualifyFunc = false, enabledMode = 'O', mutate } = {}) {
  const tables = withReports ? [...REPORT_GUARD_TABLES, 'bs_writes', 'bs_changes'] : ['bs_meta', 'bs_writes', 'bs_changes'];
  const triggers = withReports
    ? pgContract.filter((g) => g.type === 'trigger').map((g) => {
        const fnRef = qualifyFunc ? `${schema}.${g.functionName}()` : `${g.functionName}()`;
        const triggerDef = g.sql
          .replace(/^CREATE\s+OR\s+REPLACE\s+TRIGGER\s+/i, 'CREATE TRIGGER ')
          .replace(new RegExp(`\\bON\\s+${g.table}\\b`, 'i'), `ON ${schema}.${g.table}`)
          .replace(new RegExp(`\\bEXECUTE\\s+FUNCTION\\s+${g.functionName}\\(\\)`, 'i'), `EXECUTE FUNCTION ${fnRef}`);
        return {
          name: g.name,
          table_name: g.table,
          enabled: enabledMode,
          trigger_def: triggerDef,
          func_name: g.functionName,
          func_src: `\n${g.functionBody}\n`,
          func_same_schema: true,
        };
      })
    : [];
  const indexes = withReports
    ? pgContract.filter((g) => g.type === 'index').map((g) => {
        const indexDef = g.sql
          .replace(/^CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+/i, 'CREATE UNIQUE INDEX ')
          .replace(new RegExp(`\\bON\\s+${g.table}\\s*\\(`, 'i'), `ON ${schema}.${g.table} USING btree (`)
          .replace(/\bWHERE\s+(.+)$/i, 'WHERE ($1)');
        return { name: g.name, table_name: g.table, is_valid: true, index_def: indexDef };
      })
    : [];
  const state = { tables, triggers, indexes };
  if (mutate) mutate(state);
  const queries = [];
  const conn = {
    async all(sql) {
      queries.push(sql);
      if (!/^\s*SELECT\b/i.test(sql)) throw new Error(`只读夹具拒绝非 SELECT 语句：${sql}`);
      if (sql === PG_REPORT_GUARD_QUERIES.tables) return state.tables.map((name) => ({ name }));
      if (sql === PG_REPORT_GUARD_QUERIES.triggers) return state.triggers;
      if (sql === PG_REPORT_GUARD_QUERIES.indexes) return state.indexes;
      throw new Error(`未登记的 pg_catalog 查询：${sql}`);
    },
  };
  return { conn, queries };
}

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
  const pgSync = inspectFile(full, 'postgres');
  ok('C7 同步入口不冒充核 PostgreSQL：engine-not-supported、全部 not-checked', pgSync.scope === 'engine-not-supported' && pgSync.counts['not-checked'] === 15 && pgSync.counts.present === 0, pgSync.counts);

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

  // C9: PostgreSQL ↔ SQLite 1:1 合同对齐与完整提取（N1 同口径）
  const sig = (list) => list.map((g) => `${g.table}|${g.type}|${g.kind}|${g.name}`).sort();
  const pgDeclaredGuards = pgKit.reportSchema.filter((s) => /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TRIGGER|UNIQUE\s+INDEX)\b/i.test(s));
  const pgDeclaredFuncs = pgKit.reportSchema
    .map((s, idx) => ({ idx, m: /^\s*CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(\w+)\s*\(/i.exec(s) }))
    .filter((x) => x.m)
    .map((x) => ({ idx: x.idx, name: x.m[1] }));
  const pgTriggers = pgContract.filter((g) => g.type === 'trigger');
  const funcIndex = new Map(pgDeclaredFuncs.map((f) => [f.name, f.idx]));
  const allFuncsBeforeTriggers = pgTriggers.every((g) => {
    const tIdx = pgKit.reportSchema.indexOf(g.sql);
    const fIdx = funcIndex.get(g.functionName);
    return fIdx !== undefined && tIdx > fIdx;
  });
  const usedFuncs = new Set(pgTriggers.map((g) => g.functionName));
  ok('C9 PostgreSQL 合同与 SQLite 1:1 对齐（15 条同名同表同类），触发器均带同源函数名与函数体，六张清旧表不在内',
    pgContract.length === 15
      && JSON.stringify(sig(pgContract)) === JSON.stringify(sig(contract))
      && pgTriggers.length === 13
      && pgTriggers.every((g) => Boolean(g.functionName) && Boolean(g.functionBody) && pgKit.reportSchema.includes(g.sql))
      && pgContract.every((g) => !RETENTION.includes(g.table)),
    { sqlite: contract.length, pg: pgContract.length });
  ok('C9 PostgreSQL reportSchema 中每条触发器、唯一索引均进清单，函数均先于触发器声明且无孤儿函数',
    pgDeclaredGuards.length === pgContract.length
      && pgDeclaredGuards.every((s) => pgContract.some((g) => g.sql === s))
      && pgDeclaredFuncs.length === usedFuncs.size
      && pgDeclaredFuncs.every((f) => usedFuncs.has(f.name))
      && allFuncsBeforeTriggers,
    { declaredGuards: pgDeclaredGuards.length, declaredFuncs: pgDeclaredFuncs.length, usedFuncs: usedFuncs.size, allFuncsBeforeTriggers });

  // C10: PostgreSQL 齐备目录（public schema、自定义 schema 与带连字符的引号 schema + 带 schema 前缀函数 + ALWAYS 启用态）
  {
    const f1 = makePgCatalogFixture({ schema: 'public', withReports: true });
    const inv1 = await inspectPostgresReportGuards(f1.conn, pgContract);
    const f2 = makePgCatalogFixture({ schema: 'bench_tenant', withReports: true, qualifyFunc: true, enabledMode: 'A' });
    const inv2 = await inspectPostgresReportGuards(f2.conn, pgContract);
    const f3 = makePgCatalogFixture({ schema: '"bench-tenant-01"', withReports: true, qualifyFunc: true, enabledMode: 'O' });
    const inv3 = await inspectPostgresReportGuards(f3.conn, pgContract);
    ok('C10 PostgreSQL 合成 pg_catalog 齐备库（public、自定义与带连字符引号 schema）：scope checked、15 条全部 present、仅发三条只读 SELECT',
      inv1.engine === 'postgres' && inv1.scope === 'checked' && inv1.counts.present === 15 && f1.queries.length === 3
        && inv2.scope === 'checked' && inv2.counts.present === 15 && f2.queries.length === 3
        && inv3.scope === 'checked' && inv3.counts.present === 15 && f3.queries.length === 3,
      { inv1: inv1.counts, inv2: inv2.counts, inv3: inv3.counts, q1: f1.queries.length });
  }

  // C11: PostgreSQL 没建报告表的台
  {
    const barePg = makePgCatalogFixture({ withReports: false });
    const invBarePg = await inspectPostgresReportGuards(barePg.conn, pgContract);
    ok('C11 PostgreSQL 没建报告表的台：no-report-tables、15 条 not-checked，只查一次表目录、不建表',
      invBarePg.scope === 'no-report-tables' && invBarePg.counts['not-checked'] === 15 && invBarePg.counts.present === 0 && barePg.queries.length === 1,
      { scope: invBarePg.scope, counts: invBarePg.counts, queries: barePg.queries.length });
  }

  // C12: PostgreSQL 缺失触发器与唯一索引
  {
    const dropPg = makePgCatalogFixture({
      mutate(s) {
        s.triggers = s.triggers.filter((t) => t.name !== 'bs_report_responses_no_delete');
        s.indexes = s.indexes.filter((i) => i.name !== 'idx_bs_report_responses_supersedes');
      },
    });
    const st = statusOf(await inspectPostgresReportGuards(dropPg.conn, pgContract));
    ok('C12 PostgreSQL 缺回应表删除触发器与更正链唯一索引：仅这两条 missing，其余 13 条 present',
      st.bs_report_responses_no_delete === 'missing'
        && st.idx_bs_report_responses_supersedes === 'missing'
        && Object.entries(st).filter(([n]) => !['bs_report_responses_no_delete', 'idx_bs_report_responses_supersedes'].includes(n)).every(([, v]) => v === 'present'),
      st);
  }

  // C13: PostgreSQL 各类篡改（6 种反例全部检出）
  {
    const tamperPg = makePgCatalogFixture({
      mutate(s) {
        // 1. 触发器被加了 WHEN 条件
        const tWhen = s.triggers.find((t) => t.name === 'bs_reports_no_update');
        tWhen.trigger_def = tWhen.trigger_def.replace('FOR EACH ROW', "FOR EACH ROW WHEN ((new.subject = 'never'::text))");
        // 2. 触发器被 DISABLE（tgenabled = 'D'）与仅复制态（'R'）
        s.triggers.find((t) => t.name === 'bs_reports_no_delete').enabled = 'D';
        s.triggers.find((t) => t.name === 'bs_report_bindings_no_delete').enabled = 'R';
        // 3. 函数体被换成空操作（RETURN NEW）或改了报错文本
        s.triggers.find((t) => t.name === 'bs_report_claims_no_replace').func_src = 'BEGIN RETURN NEW; END;';
        // 4. 函数被绑到别的 schema
        s.triggers.find((t) => t.name === 'bs_report_claims_frozen').func_same_schema = false;
        // 5. 触发器挂错了表
        s.triggers.find((t) => t.name === 'bs_report_responses_no_update').table_name = 'bs_writes';
        // 6. 唯一索引失效（indisvalid=false）或 WHERE 被篡改
        s.indexes.find((i) => i.name === 'idx_bs_reports_supersedes').is_valid = false;
        s.indexes.find((i) => i.name === 'idx_bs_report_responses_supersedes').index_def =
          'CREATE UNIQUE INDEX idx_bs_report_responses_supersedes ON public.bs_report_responses USING btree (supersedes) WHERE ((supersedes IS NOT NULL) AND (id > 10))';
      },
    });
    const st = statusOf(await inspectPostgresReportGuards(tamperPg.conn, pgContract));
    const mismatched = [
      'bs_reports_no_update',
      'bs_reports_no_delete',
      'bs_report_bindings_no_delete',
      'bs_report_claims_no_replace',
      'bs_report_claims_frozen',
      'idx_bs_reports_supersedes',
      'idx_bs_report_responses_supersedes',
    ];
    ok('C13 PostgreSQL 篡改反例（加 WHEN、禁用 D/R、改空函数体、跨 schema 函数、无效/改谓词索引、挂错表）全部检出',
      mismatched.every((n) => st[n] === 'definition-mismatch')
        && st.bs_report_responses_no_update === 'missing'
        && Object.values(st).filter((v) => v === 'present').length === 7,
      st);

    // 额外索引反例：换成 USING hash 或去掉 WHERE
    const idxTamper = makePgCatalogFixture({
      mutate(s) {
        s.indexes.find((i) => i.name === 'idx_bs_reports_supersedes').index_def =
          'CREATE UNIQUE INDEX idx_bs_reports_supersedes ON public.bs_reports USING hash (supersedes) WHERE (supersedes IS NOT NULL)';
        s.indexes.find((i) => i.name === 'idx_bs_report_responses_supersedes').index_def =
          'CREATE UNIQUE INDEX idx_bs_report_responses_supersedes ON public.bs_report_responses USING btree (supersedes)';
      },
    });
    const idxSt = statusOf(await inspectPostgresReportGuards(idxTamper.conn, pgContract));
    ok('C13 PostgreSQL 索引换 USING hash 或去掉 WHERE 均判 definition-mismatch',
      idxSt.idx_bs_reports_supersedes === 'definition-mismatch' && idxSt.idx_bs_report_responses_supersedes === 'definition-mismatch',
      idxSt);

    // 额外触发器反例：同 schema 下把触发器改绑到不同函数名（即使函数体相同也判不符）
    const fnRename = makePgCatalogFixture({
      mutate(s) {
        const t = s.triggers.find((x) => x.name === 'bs_report_bindings_no_update');
        t.func_name = 'evil_noop_update';
        t.trigger_def = t.trigger_def.replace('bs_report_forbid_update()', 'evil_noop_update()');
      },
    });
    const fnSt = statusOf(await inspectPostgresReportGuards(fnRename.conn, pgContract));
    ok('C13 PostgreSQL 触发器改绑同名体不同名函数判 definition-mismatch',
      fnSt.bs_report_bindings_no_update === 'definition-mismatch' && Object.values(fnSt).filter((v) => v === 'present').length === 14,
      fnSt);
  }

  // C14: 跨方言防呆——SQLite 合同喂给 PG 核账绝不误报触发器 present
  {
    const fullPg = makePgCatalogFixture({ withReports: true });
    const invCross = await inspectPostgresReportGuards(fullPg.conn, contract);
    ok('C14 拿 SQLite 合同喂给 inspectPostgresReportGuards：13 条触发器绝不判 present',
      invCross.results.filter((r) => r.kind !== 'unique_chain').every((r) => r.status === 'definition-mismatch'),
      invCross.counts);
  }

  // C15: PostgreSQL DDL 卫生检查
  {
    const joined = pgKit.reportSchema.join('\n');
    const noSqliteSyntax = !/RAISE\s*\(\s*ABORT|AUTOINCREMENT|INSERT\s+OR\s+REPLACE|CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS|sqlite_master/i.test(joined);
    const pgUpdateDeleteOk = pgTriggers
      .filter((g) => g.kind === 'no_update' || g.kind === 'no_delete')
      .every((g) => /RAISE\s+EXCEPTION/.test(g.functionBody ?? '') && /TG_TABLE_NAME/.test(g.functionBody ?? ''));
    const pgInsertGuardsOk = pgTriggers
      .filter((g) => g.kind === 'no_replace' || g.kind === 'claims_frozen')
      .every((g) => /RAISE\s+EXCEPTION/.test(g.functionBody ?? '') && /\bRETURN\s+NEW\s*;/.test(g.functionBody ?? ''));
    const allPgIdempotent = pgKit.reportSchema.every((s) => /^\s*CREATE\s+(?:OR\s+REPLACE\s+(?:FUNCTION|TRIGGER)|(?:TABLE|INDEX|UNIQUE\s+INDEX)\s+IF\s+NOT\s+EXISTS)\b/i.test(s));
    ok('C15 PostgreSQL DDL 不含 SQLite 专有语法，全部语句幂等（IF NOT EXISTS / OR REPLACE），守护函数均含 RAISE EXCEPTION 且插入前守护正常路径返回 NEW',
      noSqliteSyntax && allPgIdempotent && pgUpdateDeleteOk && pgInsertGuardsOk,
      { noSqliteSyntax, allPgIdempotent, pgUpdateDeleteOk, pgInsertGuardsOk });
  }

  // C16 / C17：不能用同一个键覆盖这一条，复合主键的两张表还要把库自带的行号算进去
  {
    const file = makeStore('overwrite');
    const db = new DatabaseSync(file);
    const run = (sql) => { try { db.exec(sql); return ''; } catch (e) { return String(e.message); } };
    const dump = (t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all());
    db.exec("INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES ('d', 1, 1, 'original', 'a', 1)");
    db.exec("INSERT INTO bs_reports (id, dimension_id, template_version, template_sha256, binding_version, subject, inputs, body, sources, content_sha256, producer, producer_kind, created_at, claim_count) VALUES (1, 'd', 1, 'x', 1, 's', '{}', '{}', '[]', 'x', 'a', 'person', 1, 3)");
    db.exec("INSERT INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (1, 'k1', 'fact', 'original', '[]')");
    const rid = (t) => Number(db.prepare(`SELECT rowid AS r FROM ${t} LIMIT 1`).get().r);
    const cases = [
      ['bs_report_bindings', `INSERT OR REPLACE INTO bs_report_bindings (rowid, dimension_id, version, template_version, slots, created_by, created_at) VALUES (${rid('bs_report_bindings')}, 'other', 9, 1, 'changed', 'a', 1)`],
      ['bs_report_claims', `INSERT OR REPLACE INTO bs_report_claims (rowid, report_id, claim_key, kind, text, basis) VALUES (${rid('bs_report_claims')}, 1, 'k9', 'fact', 'changed', '[]')`],
    ];
    for (const [t, sql] of cases) {
      const before = dump(t);
      const msg = run(sql);
      ok(`C16 ${t}：已有的行不能被后来的插入顶掉（复合主键之外的行号也算键）`, msg.includes(`${t} 不能用同一个键覆盖`) && dump(t) === before, msg || dump(t));
    }
    ok('C16 正常追加照常：新版绑定、同一报告的下一条论断',
      run("INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES ('d', 2, 1, 's', 'a', 2)") === ''
        && run("INSERT INTO bs_report_claims (report_id, claim_key, kind, text, basis) VALUES (1, 'k2', 'fact', 't', '[]')") === '');
    db.close();
  }
  {
    // C17 存量台库：装着旧定义的，打开时换成现在的；认不出的定义（被人改过的）不动，留给核账报出来
    const { benchStore, closeBenchStores } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'services', 'bench-store.ts')).href);
    const legacy = (t, key) => `CREATE TRIGGER ${t}_no_replace BEFORE INSERT ON ${t} WHEN EXISTS (SELECT 1 FROM ${t} WHERE ${key}) BEGIN SELECT RAISE(ABORT, '${t} 不能用同一个键覆盖'); END`;
    const OLD = {
      bs_report_bindings: legacy('bs_report_bindings', 'dimension_id = NEW.dimension_id AND version = NEW.version'),
      bs_report_claims: legacy('bs_report_claims', 'report_id = NEW.report_id AND claim_key = NEW.claim_key'),
    };
    const open = async (slug) => { const s = await benchStore(slug); await s.datasets(); await closeBenchStores(); };
    const prepare = async (slug, defs) => {
      await open(slug);
      const file = join(OUT, 'main', 'bench-stores', `${slug}.sqlite`);
      const db = new DatabaseSync(file);
      for (const s of kit.reportSchema) db.exec(s);
      for (const [t, sql] of Object.entries(defs)) { db.exec(`DROP TRIGGER ${t}_no_replace`); db.exec(sql); }
      db.close();
      return file;
    };
    const old = await prepare('legacy-report', OLD);
    ok('C17 前置：旧定义在核账里是 definition-mismatch', statusOf(inspectFile(old)).bs_report_bindings_no_replace === 'definition-mismatch' && statusOf(inspectFile(old)).bs_report_claims_no_replace === 'definition-mismatch', inspectFile(old).counts);
    await open('legacy-report');
    ok('C17 存量台库打开后两条换成现在的定义，15 条全部 present', inspectFile(old).counts.present === 15, statusOf(inspectFile(old)));
    const tampered = "CREATE TRIGGER bs_report_bindings_no_replace BEFORE INSERT ON bs_report_bindings WHEN NEW.version < 0 BEGIN SELECT RAISE(ABORT, 'changed'); END";
    const odd = await prepare('tampered-report', { bs_report_bindings: tampered });
    await open('tampered-report');
    ok('C17 认不出的定义不替换：仍报 definition-mismatch', statusOf(inspectFile(odd)).bs_report_bindings_no_replace === 'definition-mismatch', statusOf(inspectFile(odd)).bs_report_bindings_no_replace);
    ok('C18 PostgreSQL 没有行号这一层：两张表的守护语句不带它，也没有要换的旧定义',
      !pgKit.reportSchema.some((s) => /rowid/i.test(s)) && Array.isArray(pgKit.reportGuardUpgrades) && pgKit.reportGuardUpgrades.length === 0, pgKit.reportGuardUpgrades);
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`bench-report-guards-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
