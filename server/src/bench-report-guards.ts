/**
 * 台库报告族的只增守护：合同清单与只读核账（#994 首片 P1，方案见单 cddd357b）。
 *
 * 合同清单不另手写：从 db.ts 的 benchStoreReportSchema(d) 生成的那几条语句里取出触发器和唯一索引
 * （bs_report_bindings、bs_reports、bs_report_claims、bs_report_responses 各「不能改 / 不能删 / 不能用同一个键覆盖」，
 * 论断冻结 bs_report_claims_frozen，两条更正链唯一索引），名字、类别、表、期望定义都来自同一份语句。
 * 台库那六张有清旧职责的表（bs_writes、bs_changes、bs_dataset_versions、bs_view_versions、bs_snapshots、bs_snapshot_rows）
 * 不在 benchStoreReportSchema 里，自然不进清单，它们的裁剪和改原因照旧。
 *
 * 核账只读：调用方给一个已经打开的连接（或只读连接），这里只查 sqlite_master，不建表、不补 DDL、不修、不碰业务行；
 * 不能用 BenchStore.init / ensureReports 来查（它们会先把缺的建上）。PostgreSQL 的成对守护到换库时再做，现在一律记 not-checked。
 * 这个文件不引用 db.ts（台库工作线程不能引它），只吃数据。
 */

export type ReportGuardKind = 'no_update' | 'no_delete' | 'no_replace' | 'claims_frozen' | 'unique_chain';
export type ReportGuardSpec = { name: string; type: 'trigger' | 'index'; table: string; kind: ReportGuardKind; sql: string };
export type ReportGuardStatus = 'present' | 'missing' | 'definition-mismatch' | 'not-checked';
export type ReportGuardResult = { name: string; table: string; kind: ReportGuardKind; status: ReportGuardStatus };
export type ReportGuardInventory = {
  engine: string;
  /** checked：库里有报告族的表，逐条核过；no-report-tables：这个台还没建报告的表（不为核账去建）；engine-not-supported：现在只核 SQLite */
  scope: 'checked' | 'no-report-tables' | 'engine-not-supported';
  results: ReportGuardResult[];
  counts: Record<ReportGuardStatus, number>;
};
/** 只读连接的最小形状（node:sqlite 的 DatabaseSync 满足） */
export type ReadConn = { prepare(sql: string): { all(...params: unknown[]): unknown[] } };

export const REPORT_GUARD_TABLES: readonly string[] = ['bs_report_bindings', 'bs_reports', 'bs_report_claims', 'bs_report_responses'];

const TRIGGER_RE = /^CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS\s+(\w+)\s+BEFORE\s+\w+\s+ON\s+(\w+)/i;
const UNIQUE_RE = /^CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+(\w+)\s+ON\s+(\w+)/i;

function kindOf(name: string): ReportGuardKind | null {
  if (name === 'bs_report_claims_frozen') return 'claims_frozen';
  const m = /_(no_update|no_delete|no_replace)$/.exec(name);
  return m ? (m[1] as ReportGuardKind) : null;
}

/** 从报告族建表语句里取出守护合同；认不出的触发器、普通索引、建表语句不进清单 */
export function reportGuardContract(statements: readonly string[]): ReportGuardSpec[] {
  const out: ReportGuardSpec[] = [];
  for (const raw of statements) {
    const sql = raw.trim();
    const t = TRIGGER_RE.exec(sql);
    if (t) { const kind = kindOf(t[1]); if (kind && REPORT_GUARD_TABLES.includes(t[2])) out.push({ name: t[1], type: 'trigger', table: t[2], kind, sql }); continue; }
    const u = UNIQUE_RE.exec(sql);
    if (u && REPORT_GUARD_TABLES.includes(u[2])) out.push({ name: u[1], type: 'index', table: u[2], kind: 'unique_chain', sql });
  }
  return out;
}

/** SQLite 存进 sqlite_master 的定义会去掉 IF NOT EXISTS；比较时两边都去掉它、合并空白 */
export function normalizeDefinition(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/^CREATE (UNIQUE )?(TRIGGER|INDEX) IF NOT EXISTS /i, (_m, u: string | undefined, k: string) => `CREATE ${u ?? ''}${k.toUpperCase()} `).replace(/;$/, '');
}

const emptyCounts = (): Record<ReportGuardStatus, number> => ({ present: 0, missing: 0, 'definition-mismatch': 0, 'not-checked': 0 });

/**
 * 只读核账：期望的每一条在不在、定义对不对得上。只查 sqlite_master，不写任何东西。
 * 名字在、定义一致只说明守护装着，不等于所有冲突写都被拦（那由隔离库上的拒绝测试证明）。
 */
export function inspectReportGuards(conn: ReadConn, engine: string, contract: readonly ReportGuardSpec[]): ReportGuardInventory {
  const counts = emptyCounts();
  const mark = (status: ReportGuardStatus) => contract.map((g) => { counts[status]++; return { name: g.name, table: g.table, kind: g.kind, status }; });
  if (engine !== 'sqlite') return { engine, scope: 'engine-not-supported', results: mark('not-checked'), counts };
  const tables = new Set((conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
  if (!REPORT_GUARD_TABLES.some((t) => tables.has(t))) return { engine, scope: 'no-report-tables', results: mark('not-checked'), counts };
  const found = new Map((conn.prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'index')").all() as { type: string; name: string; sql: string | null }[])
    .map((r) => [`${r.type}\u0000${r.name}`, r.sql ?? '']));
  const results = contract.map((g) => {
    const have = found.get(`${g.type}\u0000${g.name}`);
    const status: ReportGuardStatus = have === undefined ? 'missing' : normalizeDefinition(have) === normalizeDefinition(g.sql) ? 'present' : 'definition-mismatch';
    counts[status]++;
    return { name: g.name, table: g.table, kind: g.kind, status };
  });
  return { engine, scope: 'checked', results, counts };
}
