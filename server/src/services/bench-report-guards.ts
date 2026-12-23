/**
 * 台库报告族的只增守护：合同清单与只读核账（#994 P1/P2）。
 *
 * 合同清单不另手写：从 db.ts 的 benchStoreReportSchema(d) 生成的那几条语句里取出触发器和唯一索引
 * （bs_report_bindings、bs_reports、bs_report_claims、bs_report_responses 各「不能改 / 不能删 / 不能用同一个键覆盖」，
 * 论断冻结 bs_report_claims_frozen，两条更正链唯一索引），名字、类别、表、期望定义（以及 PostgreSQL 触发器对应的函数名与函数体）
 * 都来自同一份语句。SQLite 与 PostgreSQL 各产出 15 条同构合同。
 * 台库那六张有清旧职责的表（bs_writes、bs_changes、bs_dataset_versions、bs_view_versions、bs_snapshots、bs_snapshot_rows）
 * 不在 benchStoreReportSchema 里，自然不进清单，它们的裁剪和改原因照旧。
 *
 * 核账只读：调用方给一个已经打开的连接（或只读连接），这里只读系统目录表，不建表、不补 DDL、不修、不碰业务行；
 * 不能用 BenchStore.init / ensureReports 来查（它们会先把缺的建上）。
 * - SQLite：inspectReportGuards(conn, 'sqlite', contract) 同步核对；非 sqlite 引擎一律记 engine-not-supported / not-checked。
 * - PostgreSQL：inspectPostgresReportGuards(conn, contract) 异步只读 pg_catalog（pg_class / pg_trigger / pg_proc / pg_index），
 *   同时核触发器启用状态（tgenabled）、触发器定义、同 schema 函数体与唯一索引有效性（indisvalid）。
 *   注意：实际 PostgreSQL 拒绝写行为与最小权限角色验收须在真实 PG 14+ 实例上完成，本模块只负责合同提取与目录只读核账。
 * 这个文件不引用 db.ts（台库工作线程不能引它），只吃数据。放在 services/ 下：库里的查询只放这里和 db.ts（#1192 评审 R1）。
 *
 * 为什么直接读系统目录表（#1192 评审 R2）：要核的就是「库里实际装着哪些触发器、定义是什么」，这只在目录表里；
 * 走 BenchStore 的接口只会看到它自己建好的那一份。SQLite 的目录查询保持两处，PostgreSQL 的目录查询集中在 PG_REPORT_GUARD_QUERIES。
 *
 * 覆盖范围（#1192 评审 N3/N4）：清单只有 benchStoreReportSchema 生成的 15 条。ensureReports 另装的 *_protocol_insert 写入围栏
 * 不是只增守护，不在清单；bs_report_binding_stops、bs_report_binding_operations、bs_dataset_operations 目前没有库层只增触发器。
 * 所以「全部 present」只说明这 15 条装着，不说明报告相关各表都有库层保护。比较定义时合并空白（只差空格当作一致）。
 *
 * 文件边界（#1192 评审 N2）：SQLite 只读连接不改库文件字节；已有 -wal 时其字节也不变。但对一个已正常关闭、目录里没有 -wal / -shm 的 WAL 库，
 * SQLite 打开只读连接时会新建空的 -wal、-shm 并留下——用别的系统账户核实际台库时，要留意这两个新文件的归属。
 */

export type ReportGuardKind = 'no_update' | 'no_delete' | 'no_replace' | 'claims_frozen' | 'unique_chain';
export type ReportGuardSpec = {
  name: string;
  type: 'trigger' | 'index';
  table: string;
  kind: ReportGuardKind;
  sql: string;
  /** PostgreSQL 触发器绑定的函数名（来自同一份 reportSchema 的 CREATE OR REPLACE FUNCTION） */
  functionName?: string;
  /** PostgreSQL 触发器绑定的函数体原文（$$...$$ 内部），供 pg_proc.prosrc 核对 */
  functionBody?: string;
};
export type ReportGuardStatus = 'present' | 'missing' | 'definition-mismatch' | 'not-checked';
export type ReportGuardResult = { name: string; table: string; kind: ReportGuardKind; status: ReportGuardStatus };
export type ReportGuardInventory = {
  engine: string;
  /** checked：库里有报告族的表，逐条核过；no-report-tables：这个台还没建报告的表（不为核账去建）；engine-not-supported：同步核账只认 SQLite */
  scope: 'checked' | 'no-report-tables' | 'engine-not-supported';
  results: ReportGuardResult[];
  counts: Record<ReportGuardStatus, number>;
};
/** SQLite 只读连接的最小形状（node:sqlite 的 DatabaseSync 满足） */
export type ReadConn = { prepare(sql: string): { all(...params: unknown[]): unknown[] } };
/** PostgreSQL 异步只读连接的最小形状（与 BenchStore / ReviewConn 的 all 口径一致，仅发只读 SELECT） */
export type AsyncReadConn = { all(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]> };

export const REPORT_GUARD_TABLES: readonly string[] = ['bs_report_bindings', 'bs_reports', 'bs_report_claims', 'bs_report_responses'];

const SQLITE_TRIGGER_RE = /^CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS\s+(\w+)\s+BEFORE\s+\w+\s+ON\s+(\w+)/i;
const PG_FUNC_RE = /^CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(\w+)\s*\(\s*\)\s+RETURNS\s+TRIGGER\s+LANGUAGE\s+plpgsql\s+AS\s+\$\$([\s\S]*?)\$\$$/i;
const PG_TRIGGER_RE = /^CREATE\s+OR\s+REPLACE\s+TRIGGER\s+(\w+)\s+BEFORE\s+\w+\s+ON\s+(\w+)\s+FOR\s+EACH\s+ROW\s+EXECUTE\s+FUNCTION\s+(\w+)\s*\(\s*\)$/i;
const UNIQUE_RE = /^CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+(\w+)\s+ON\s+(\w+)/i;

/** PostgreSQL 只读核账使用的三条 pg_catalog 查询（只读当前 schema，不建表、不读业务行） */
export const PG_REPORT_GUARD_QUERIES = {
  tables:
    "SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p')",
  triggers:
    'SELECT t.tgname AS name, c.relname AS table_name, t.tgenabled AS enabled, pg_catalog.pg_get_triggerdef(t.oid) AS trigger_def, p.proname AS func_name, p.prosrc AS func_src, (pn.nspname = n.nspname) AS func_same_schema FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid JOIN pg_catalog.pg_namespace pn ON pn.oid = p.pronamespace WHERE n.nspname = current_schema() AND NOT t.tgisinternal',
  indexes:
    'SELECT i.relname AS name, t.relname AS table_name, ix.indisvalid AS is_valid, pg_catalog.pg_get_indexdef(i.oid) AS index_def FROM pg_catalog.pg_index ix JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = current_schema() AND ix.indisunique',
} as const;

function kindOf(name: string): ReportGuardKind | null {
  if (name === 'bs_report_claims_frozen') return 'claims_frozen';
  const m = /_(no_update|no_delete|no_replace)$/.exec(name);
  return m ? (m[1] as ReportGuardKind) : null;
}

/** 从报告族建表语句里取出守护合同；认不出的触发器、缺函数体的 PG 触发器、普通索引、建表语句不进清单 */
export function reportGuardContract(statements: readonly string[]): ReportGuardSpec[] {
  const out: ReportGuardSpec[] = [];
  const pgFuncs = new Map<string, string>();
  for (const raw of statements) {
    const sql = raw.trim();
    const fn = PG_FUNC_RE.exec(sql);
    if (fn) { pgFuncs.set(fn[1], fn[2].trim()); continue; }
    const st = SQLITE_TRIGGER_RE.exec(sql);
    if (st) { const kind = kindOf(st[1]); if (kind && REPORT_GUARD_TABLES.includes(st[2])) out.push({ name: st[1], type: 'trigger', table: st[2], kind, sql }); continue; }
    const pt = PG_TRIGGER_RE.exec(sql);
    if (pt) {
      const kind = kindOf(pt[1]);
      const body = pgFuncs.get(pt[3]);
      if (kind && REPORT_GUARD_TABLES.includes(pt[2]) && body !== undefined) {
        out.push({ name: pt[1], type: 'trigger', table: pt[2], kind, sql, functionName: pt[3], functionBody: body });
      }
      continue;
    }
    const u = UNIQUE_RE.exec(sql);
    if (u && REPORT_GUARD_TABLES.includes(u[2])) out.push({ name: u[1], type: 'index', table: u[2], kind: 'unique_chain', sql });
  }
  return out;
}

/** SQLite 存进系统目录表的定义会去掉 IF NOT EXISTS；比较时两边都去掉它、合并空白 */
export function normalizeDefinition(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/^CREATE (UNIQUE )?(TRIGGER|INDEX) IF NOT EXISTS /i, (_m, u: string | undefined, k: string) => `CREATE ${u ?? ''}${k.toUpperCase()} `).replace(/;$/, '');
}

function unwrapOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      if (depth === 0 && i < s.length - 1) { wrapsAll = false; break; }
    }
    if (!wrapsAll || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * 规范化 PostgreSQL 目录反编译出来的触发器/唯一索引定义，与 reportSchema 里的期望定义比对：
 * - 去掉 CREATE OR REPLACE / IF NOT EXISTS、尾部空白和分号；
 * - 去掉 pg_get_triggerdef / pg_get_indexdef 带上的 schema 前缀（查询已限定 current_schema()）；
 * - 索引允许去掉默认的 USING btree（非 btree 如 USING hash 保留，确保改索引方法被判不符）并剥去 WHERE 外层单对括号。
 * 不剥离触发器的 WHEN 条件，避免被篡改的局部触发器混过。
 */
export function normalizePostgresDefinition(sql: string, type: 'trigger' | 'index'): string {
  let s = sql.replace(/\s+/g, ' ').trim().replace(/;$/, '');
  if (type === 'trigger') {
    s = s.replace(/^CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+/i, 'CREATE TRIGGER ');
    s = s.replace(/\bON\s+(?:(?:"[^"]+"|[a-z_][a-z0-9_]*)\.)?"?([a-z_][a-z0-9_]*)"?/i, 'ON $1');
    s = s.replace(/\bEXECUTE\s+FUNCTION\s+(?:(?:"[^"]+"|[a-z_][a-z0-9_]*)\.)?"?([a-z_][a-z0-9_]*)"?\s*\(\s*\)/i, 'EXECUTE FUNCTION $1()');
    return s;
  }
  s = s.replace(/^CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?/i, 'CREATE UNIQUE INDEX ');
  s = s.replace(/\bON\s+(?:(?:"[^"]+"|[a-z_][a-z0-9_]*)\.)?"?([a-z_][a-z0-9_]*)"?/i, 'ON $1');
  s = s.replace(/(?<!\s)\s+USING\s+btree\s*\(/i, ' (');
  const where = /(?<!\s)\s+WHERE\s+(\S.*)$/i.exec(s);
  if (where) s = `${s.slice(0, where.index)} WHERE ${unwrapOuterParens(where[1])}`;
  return s;
}

/** 规范化 PostgreSQL 触发器函数体（pg_proc.prosrc）：合并空白，保留语句与报错正文 */
export function normalizePostgresFunctionBody(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

const emptyCounts = (): Record<ReportGuardStatus, number> => ({ present: 0, missing: 0, 'definition-mismatch': 0, 'not-checked': 0 });

/**
 * SQLite 只读核账：期望的每一条在不在、定义对不对得上。只读系统目录表，不写任何东西（文件边界见文件头）。
 * 名字在、定义一致只说明守护装着，不等于所有冲突写都被拦（那由隔离库上的拒绝测试证明）。
 * 非 sqlite 引擎走此同步入口一律回 engine-not-supported，不冒充已核。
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

type PgTriggerRow = { name: string; table_name: string; enabled: string; trigger_def: string | null; func_name: string; func_src: string | null; func_same_schema: boolean };
type PgIndexRow = { name: string; table_name: string; is_valid: boolean; index_def: string | null };

/**
 * PostgreSQL 只读核账：仅发三条 pg_catalog SELECT 查询，不建表、不补、不修、不读业务行。
 * 触发器须同时满足：挂在目标表上、处于启用态（tgenabled 为 O 或 A）、触发器定义一致、绑定函数在同 schema 且函数名与函数体一致。
 * 唯一索引须同时满足：挂在目标表上、indisvalid 为 true、索引定义一致。
 */
export async function inspectPostgresReportGuards(conn: AsyncReadConn, contract: readonly ReportGuardSpec[]): Promise<ReportGuardInventory> {
  const counts = emptyCounts();
  const mark = (status: ReportGuardStatus) => contract.map((g) => { counts[status]++; return { name: g.name, table: g.table, kind: g.kind, status }; });
  const tableRows = await conn.all(PG_REPORT_GUARD_QUERIES.tables) as { name: string }[];
  const tables = new Set(tableRows.map((r) => String(r.name)));
  if (!REPORT_GUARD_TABLES.some((t) => tables.has(t))) return { engine: 'postgres', scope: 'no-report-tables', results: mark('not-checked'), counts };

  const triggerRows = await conn.all(PG_REPORT_GUARD_QUERIES.triggers) as PgTriggerRow[];
  const indexRows = await conn.all(PG_REPORT_GUARD_QUERIES.indexes) as PgIndexRow[];
  const triggers = new Map(triggerRows.map((r) => [`${r.table_name}\u0000${r.name}`, r]));
  const indexes = new Map(indexRows.map((r) => [`${r.table_name}\u0000${r.name}`, r]));

  const results = contract.map((g) => {
    let status: ReportGuardStatus;
    if (g.type === 'trigger') {
      const have = triggers.get(`${g.table}\u0000${g.name}`);
      if (!have) {
        status = 'missing';
      } else if (
        !g.functionName || !g.functionBody
        || (have.enabled !== 'O' && have.enabled !== 'A')
        || have.func_same_schema !== true
        || have.func_name !== g.functionName
        || normalizePostgresDefinition(have.trigger_def ?? '', 'trigger') !== normalizePostgresDefinition(g.sql, 'trigger')
        || normalizePostgresFunctionBody(have.func_src ?? '') !== normalizePostgresFunctionBody(g.functionBody)
      ) {
        status = 'definition-mismatch';
      } else {
        status = 'present';
      }
    } else {
      const have = indexes.get(`${g.table}\u0000${g.name}`);
      if (!have) {
        status = 'missing';
      } else if (
        have.is_valid !== true
        || normalizePostgresDefinition(have.index_def ?? '', 'index') !== normalizePostgresDefinition(g.sql, 'index')
      ) {
        status = 'definition-mismatch';
      } else {
        status = 'present';
      }
    }
    counts[status]++;
    return { name: g.name, table: g.table, kind: g.kind, status };
  });
  return { engine: 'postgres', scope: 'checked', results, counts };
}
