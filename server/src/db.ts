import { DatabaseSync } from 'node:sqlite';
import { isCredentialed, isInternalTarget } from './portal-access.ts';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB_BUSY_TIMEOUT_MS, openWithWAL, retryStartupWrite } from './db-busy.ts';
import { auditTriggerNames } from './services/db-audit-metadata.ts';
import { reportGuardContract, type ReportGuardSpec } from './services/bench-report-guards.ts';
import { benchRetentionGuardSql, benchRowImageGuardSql } from './bench-retention-triggers.ts';
import { defineConfig, loadConfig } from './config.ts';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * 只给测试用（WM_TEST_SCHEMA_PAUSE_MS，毫秒，0～5000）：装视图时在「核对定义」和「删」之间、「删」和「建」之间各停这么久，
 * 补列（addColumnIfMissing）、只做一次的迁移（migrateOnce）在事务里再核过、动手之前也停这么久，把多进程同时启动的竞态窗口撑大，
 * 让「去掉事务」这类回归在测试里每次都红。只在 NODE_ENV=test 时认，别的环境设了拒绝启动；生产上恒为 0。
 */
/**
 * 集合点的目录：各进程要往里写文件，所以在读配置时就收紧（不拖到启动中途才报错）：
 *   绝对路径、不带 ..；已经存在、是目录；按 realpath（软链展开以后）是 DATA_DIR 下面的子目录（不能是 DATA_DIR 本身），软链逃不出去。
 *   只认 DATA_DIR（不认系统临时目录：TMPDIR 可以被设成 /）；DATA_DIR 自己是 / 或只有一层的根（比如 /data）也不收，那样等于不设限。
 * 不满足的拒绝启动。返回 realpath 之后的目录。这一段放在打开主库之前：DATA_DIR 不对时先报这一条，不先撞上建库失败。
 */
function barrierDir(raw: string, env: Readonly<Record<string, string | undefined>>): string {
  const refuse = (why: string): never => { throw new Error(`[db] 拒绝启动：WM_TEST_SCHEMA_BARRIER 的目录${why}`); };
  if (!isAbsolute(raw)) refuse('要写成绝对路径');
  if (raw.split(/[\\/]+/).includes('..')) refuse('不能带 ..');
  let root = '';
  try { root = realpathSync(env.DATA_DIR ? resolve(env.DATA_DIR) : join(here, '..', 'data')); } catch { refuse('要在 DATA_DIR 之下，可 DATA_DIR 还不存在'); }
  if (root.split(sep).filter(Boolean).length < 2) refuse(`要在 DATA_DIR 之下，可 DATA_DIR 是 / 或只有一层的根（${root}），这样等于不设限`);
  let real = '';
  try { real = realpathSync(raw); } catch { refuse('不存在'); }
  if (!statSync(real).isDirectory()) refuse('不是目录');
  // 要是 DATA_DIR 下面的子目录，不能是 DATA_DIR 本身：DATA_DIR 里有库文件，凑人数时会被算进去，集合点就提前放行了
  if (!real.startsWith(root + sep)) refuse(real === root ? '要是 DATA_DIR 下面的子目录，不能是 DATA_DIR 本身（库文件会算进人数）' : '要在 DATA_DIR 之下（按软链展开以后的真实路径算）');
  return real;
}
export const SchemaTestConfig = defineConfig((env) => {
  const raw = String(env.WM_TEST_SCHEMA_PAUSE_MS ?? '').trim();
  const rawBarrier = String(env.WM_TEST_SCHEMA_BARRIER ?? '').trim();
  let pauseMs = 0;
  let barrier: { label: string; count: number; dir: string } | null = null;
  if (raw !== '') {
    if (env.NODE_ENV !== 'test') throw new Error('[db] 拒绝启动：WM_TEST_SCHEMA_PAUSE_MS 只给测试用（NODE_ENV=test），生产上不要设');
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 5000) throw new Error('[db] 拒绝启动：WM_TEST_SCHEMA_PAUSE_MS 要写成 0～5000 的整数（毫秒）');
    pauseMs = n;
  }
  if (rawBarrier !== '') {
    if (env.NODE_ENV !== 'test') throw new Error('[db] 拒绝启动：WM_TEST_SCHEMA_BARRIER 只给测试用（NODE_ENV=test），生产上不要设');
    const m = /^([a-z][a-z-]{0,39})@([1-9]\d?)@(.+)$/.exec(rawBarrier);
    if (!m) throw new Error('[db] 拒绝启动：WM_TEST_SCHEMA_BARRIER 要写成 <名字>@<进程数>@<绝对路径的目录>（名字是小写字母和连字符，进程数 1～99）');
    barrier = { label: m[1], count: Number(m[2]), dir: barrierDir(m[3], env) };
  }
  return { pauseMs, barrier };
});
const schemaTest = loadConfig(SchemaTestConfig);

export const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(here, '..', 'data');
mkdirSync(dataDir, { recursive: true });

// 别的连接锁着写时最多等 DB_BUSY_TIMEOUT_MS（见 db-busy.ts）：短暂重叠不直接失败，超过上限照样报错
export const db = new DatabaseSync(join(dataDir, 'workbench-market.db'), { timeout: DB_BUSY_TIMEOUT_MS });

// ---------- 表结构探查（数据库规划第 0 步：方言只留这一处）----------
// 迁移里「这张表 / 这一列 / 这个索引在不在」都经这几个函数，不在别处直接写 PRAGMA 或查 sqlite_master。
// 以后换成 PostgreSQL，只改这几个函数的里面（information_schema / pg_indexes）。
// 表名、列名只接受小写字母、数字、下划线的标识符：PRAGMA 不能用参数绑定，名字是拼进去的，所以先校验，校验不过直接抛错，
// 不让它变成能拼 SQL 的口子。hasTable、hasIndex 的名字照样走参数绑定。
const SCHEMA_IDENT = /^[a-z_][a-z0-9_]*$/;
function schemaIdent(name: string): string {
  if (typeof name !== 'string' || !SCHEMA_IDENT.test(name)) throw new Error(`[db] 不是合法的表名或列名：${JSON.stringify(name)}`);
  return name;
}
/** 一张表现有的列（表不存在时为空数组）。每列带 name（和原来查表结构的行同名），迁移代码可以照旧 .some((c) => c.name === …) */
export function tableColumns(table: string): { name: string }[] {
  return (db.prepare(`PRAGMA table_info(${schemaIdent(table)})`).all() as { name: string }[]).map((c) => ({ name: c.name }));
}
/** 这张表有没有这一列（表不存在也算没有） */
export function hasColumn(table: string, column: string): boolean {
  schemaIdent(column);
  return tableColumns(table).some((c) => c.name === column);
}
/** 有没有这张表 */
export function hasTable(table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(schemaIdent(table)));
}
/** 有没有这个索引 */
export function hasIndex(index: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(schemaIdent(index)));
}
/** 视图现在的定义（建它的那句 SQL 原文，去掉首尾空白和结尾的分号）；没有这个视图是 null */
export function viewSql(view: string): string | null {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = ?").get(schemaIdent(view)) as { sql: unknown } | undefined;
  return row ? normSql(String(row.sql ?? '')) : null;
}
const normSql = (sql: string): string => sql.trim().replace(/(?<!;);+\s*$/, '');

/** 测试用的停顿（生产上 pauseMs 恒为 0，不停） */
const testPause = (): void => { if (schemaTest.pauseMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, schemaTest.pauseMs); };
/**
 * 只给测试用（WM_TEST_SCHEMA_BARRIER，写成 <名字>@<进程数>@<目录>）：启动迁移走到标着这个名字的地方时，在目录里留一个以进程号为名的空文件，
 * 等目录里凑够这么多个（各进程都走到这里了）再一起往下，最多等 10 秒。
 * 多个进程同时启动时，前面的迁移快慢不一、还会在写锁上排队，到某一处的时刻前后错开，撞不撞上是概率性的；
 * 在这里集合，「去掉事务里的再核一次」这类回归才每次都撞上（db-startup-race-test 第七节）。生产上不设，什么都不做。
 */
const testBarrier = (label: string): void => {
  const b = schemaTest.barrier;
  if (!b || b.label !== label) return;
  writeFileSync(join(b.dir, String(process.pid)), '');
  // 不睡、一直看：凑齐以后各进程几乎同一刻放行（睡上几毫秒，先放行的那个已经补完一列，后面的就看到「有了」，撞不上）
  const until = Date.now() + 10_000;
  while (readdirSync(b.dir).length < b.count && Date.now() < until) { /* 等 */ }
};

/**
 * 启动时装视图：幂等，多个进程同时打开同一个库也不会互相撞。
 * 在 BEGIN IMMEDIATE 里比现有定义：一样就跳过；不一样（或者还没有）才 DROP + CREATE，所以视图定义改了照样会更新。
 * 原来每次启动都无条件 DROP VIEW IF EXISTS、再 CREATE VIEW，分两次提交：两个进程同时启动、按「删、删、建、建」交错时，
 * 后建的那个报 view already exists，进程起不来（#933 的 CI 上 bench-provenance-test 的两进程用例偶发红）。
 * createSql 要以 `CREATE VIEW <view> AS` 开头。返回这一次做了什么（测试用）。
 */
export function ensureView(view: string, createSql: string): 'created' | 'replaced' | 'unchanged' {
  const want = normSql(createSql);
  if (!want.startsWith(`CREATE VIEW ${schemaIdent(view)} AS`)) throw new Error(`[db] 视图 ${view} 的定义要以 CREATE VIEW ${view} AS 开头`);
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try {
    const cur = viewSql(view);
    let did: 'created' | 'replaced' | 'unchanged' = 'unchanged';
    if (cur !== want) {
      testPause();
      db.exec(`DROP VIEW IF EXISTS ${view}`);
      testPause();
      db.exec(want);
      did = cur === null ? 'created' : 'replaced';
    }
    db.exec('COMMIT');
    return did;
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
}


/** 触发器现在的定义（建它的那句 SQL 原文，去掉首尾空白和结尾的分号）；没有这个触发器是 null */
export function triggerSql(trigger: string): string | null {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(schemaIdent(trigger)) as { sql: unknown } | undefined;
  return row ? normSql(String(row.sql ?? '')) : null;
}
/**
 * 启动时改写一个触发器的定义：和 ensureView 一样，在 BEGIN IMMEDIATE 里比现有定义，一样就跳过，不一样（或者还没有）才 DROP + CREATE。
 * 原来无条件 DROP TRIGGER IF EXISTS、再 CREATE TRIGGER，分两步提交：多个进程同时启动一个旧库、按「删、删、建、建」交错时，
 * 后建的那个报 trigger already exists，进程起不来（#1057 合入前 db-startup-race-test 撞到 19/20）。
 * createSql 要以 `CREATE TRIGGER <trigger> ` 开头。返回这一次做了什么（测试用）。
 */
export function ensureTrigger(trigger: string, createSql: string): 'created' | 'replaced' | 'unchanged' {
  const want = normSql(createSql);
  if (!want.startsWith(`CREATE TRIGGER ${schemaIdent(trigger)} `)) throw new Error(`[db] 触发器 ${trigger} 的定义要以 CREATE TRIGGER ${trigger} 开头`);
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try {
    const cur = triggerSql(trigger);
    let did: 'created' | 'replaced' | 'unchanged' = 'unchanged';
    if (cur !== want) {
      testPause();
      db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
      testPause();
      db.exec(want);
      did = cur === null ? 'created' : 'replaced';
    }
    db.exec('COMMIT');
    return did;
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
}

/**
 * 主键不是行号本身的表（复合键、文本键）：库另有隐含行号，防覆盖要连行号一起比（#1381）。建完表经这里装；
 * 走 ensureTrigger，存量库启动时把旧定义换成这一版。不给行号的正常插入对不上任何已有行，照常写入。
 */
function ensureOwnKeyNoReplace(table: string, key: string, message: string): void {
  const name = `${schemaIdent(table)}_no_replace`;
  ensureTrigger(name, `CREATE TRIGGER ${name} BEFORE INSERT ON ${table} WHEN EXISTS (SELECT 1 FROM ${table} WHERE (${key}) OR rowid = NEW.rowid)
  BEGIN SELECT RAISE(ABORT, '${message}'); END`);
}
/**
 * 有条件放行更新的表：键和行号建好不改，和禁删守护对齐。其余列照各自的规矩改。
 *   挂在整条更新上、在条件里比。旧库里是旧定义的，这里换掉
 */
function ensureFixedKeys(name: string, table: string, keys: readonly string[], message: string): void {
  const changed = [...keys, 'rowid'].map((c) => `NEW.${c} IS NOT OLD.${c}`).join(' OR ');
  ensureTrigger(name, `CREATE TRIGGER ${name} BEFORE UPDATE ON ${table} WHEN ${changed}
  BEGIN SELECT RAISE(ABORT, '${message}'); END`);
}

/**
 * 缺这一列才补，多个进程同时启动（升级一个旧库）也只补一次：先看一眼，有了直接返回、不开事务；没有才开 BEGIN IMMEDIATE，
 * 在事务里再核一次再补。原来的「查了没有就补」在事务外核，两个进程都看到缺列时，后补的那个报 duplicate column，进程起不来。
 * ddl 是整段列定义、以列名开头（例如 `peer_root TEXT NOT NULL DEFAULT ''`），原样拼进 ALTER TABLE … ADD COLUMN，列定义不在这里改写。
 * 已经在事务里（比如 migrateOnce 的 run 里）调用时不另开事务，照样核了再补。返回这一次补上了没有。
 */
export function addColumnIfMissing(table: string, ddl: string): boolean {
  const column = schemaIdent(ddl.trim().split(/\s+/)[0] ?? '');
  if (hasColumn(table, column)) return false;
  const add = (): boolean => {
    if (hasColumn(table, column)) return false;
    testPause();
    db.exec(`ALTER TABLE ${schemaIdent(table)} ADD COLUMN ${ddl}`);
    return true;
  };
  if (db.isTransaction) return add();
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try { const added = add(); db.exec('COMMIT'); return added; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
}
/**
 * 只做一次的迁移（补列之后要跟着回填的那种）：needed() 先看一眼，不需要就返回；需要才开 BEGIN IMMEDIATE，事务里再问一次 needed()，
 * 还需要才 run()。多个进程同时启动时只有一个做，别的进了事务看到已经做过就跳过（不会再补一次列报错、也不会再回填一次）。返回这一次做了没有。
 */
export function migrateOnce(needed: () => boolean, run: () => void): boolean {
  if (!needed()) return false;
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try {
    const did = needed();
    if (did) { testPause(); run(); }
    db.exec('COMMIT');
    return did;
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
}


// #1510：打开主库：切 WAL 加建表放进 openWithWAL——多个进程同时第一次启动（全新库）也不报 database is locked
openWithWAL(db, `
CREATE TABLE IF NOT EXISTS workbenches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'web',
  icon TEXT DEFAULT '',
  description TEXT DEFAULT '',
  category TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  health_path TEXT DEFAULT '',
  last_status TEXT DEFAULT 'unknown',
  last_checked_at TEXT DEFAULT '',
  last_latency_ms INTEGER,
  last_http_code INTEGER,
  last_error TEXT DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  auth_config TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  icon TEXT DEFAULT '',
  default_port INTEGER,
  health_method TEXT NOT NULL DEFAULT 'GET',
  health_path TEXT NOT NULL DEFAULT '/',
  expect_status INTEGER,
  description TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cockpits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  layout_config TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS apps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  active_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS app_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  changelog TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  shadow_status TEXT NOT NULL DEFAULT 'pending',
  shadow_error TEXT NOT NULL DEFAULT '',
  UNIQUE(app_id, version)
);
-- #159 M3 B1（决策 #010）：任务中心三面——任务真源 / 事件只增 / 中心级策略（两把锁之一·任务级锁在 tasks.enabled）
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '录入',
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft', -- draft|published|withdrawn
  material_sha256 TEXT, -- 发布冻结（同录入只发一次）
  published_at TEXT, published_by TEXT,
  enabled INTEGER NOT NULL DEFAULT 0, -- 任务级锁（默认关）
  agent_dispatch_enabled INTEGER NOT NULL DEFAULT 0, -- 任务级 agent 派发开关（默认关·监督席对齐②）
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
-- Uniqueness is per intake run; migrated by task-center.ts.
CREATE TABLE IF NOT EXISTS task_events ( -- 只增不改：改、删、用同一个键覆盖（OR REPLACE）都由下面的触发器拒绝
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  type TEXT NOT NULL, -- created|toggled|published|withdrawn
  actor TEXT NOT NULL DEFAULT '', actor_kind TEXT NOT NULL DEFAULT 'human',
  at TEXT NOT NULL DEFAULT (datetime('now')),
  payload_json TEXT NOT NULL DEFAULT '{}'
);
-- 只增表的三道触发器（改、删、覆盖）。用同一个键覆盖式插入（OR REPLACE）删旧行时不触发 DELETE 触发器（除非开了 recursive_triggers），
--   所以键已存在的插入一律拦下。只有主键会撞（这张表没有别的唯一键）；不给主键的正常插入 NEW.id 对不上任何已有行，照常写入
CREATE TRIGGER IF NOT EXISTS task_events_no_update BEFORE UPDATE ON task_events BEGIN SELECT RAISE(ABORT,'task events append only'); END;
CREATE TRIGGER IF NOT EXISTS task_events_no_delete BEFORE DELETE ON task_events BEGIN SELECT RAISE(ABORT,'task events append only'); END;
CREATE TRIGGER IF NOT EXISTS task_events_no_replace BEFORE INSERT ON task_events WHEN EXISTS (SELECT 1 FROM task_events WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT,'task events append only'); END;
-- 工作台事件日志（事项的事件日志也写在这里）：建表和两条原有的触发器原样从 workbench-events.ts 搬来（没有外键，哪里先建都行），补上防覆盖
CREATE TABLE IF NOT EXISTS workbench_event_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  delivery_id INTEGER,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE TRIGGER IF NOT EXISTS wbe_log_no_update BEFORE UPDATE ON workbench_event_log BEGIN SELECT RAISE(ABORT,'workbench event log append only'); END;
CREATE TRIGGER IF NOT EXISTS wbe_log_no_delete BEFORE DELETE ON workbench_event_log BEGIN SELECT RAISE(ABORT,'workbench event log append only'); END;
CREATE TRIGGER IF NOT EXISTS wbe_log_no_replace BEFORE INSERT ON workbench_event_log WHEN EXISTS (SELECT 1 FROM workbench_event_log WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT,'workbench event log append only'); END;
CREATE TABLE IF NOT EXISTS task_center_policy (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO task_center_policy(key, value) VALUES ('center_switch', 'off'); -- 中心级锁默认关
CREATE TABLE IF NOT EXISTS sop_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sop_slug TEXT NOT NULL,
  sop_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  started_by TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT '{}',
  cache_revision INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sop_runs_slug ON sop_runs (sop_slug, status);
-- #1087：成功的批次动作都留回执，空批次也占用原批次号。
CREATE TABLE IF NOT EXISTS sop_run_closure_batches (
  batch TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('close','undo')),
  at TEXT NOT NULL,
  PRIMARY KEY (batch, action)
);
CREATE TRIGGER IF NOT EXISTS sop_run_closure_batches_no_update BEFORE UPDATE ON sop_run_closure_batches BEGIN SELECT RAISE(ABORT, 'sop_run_closure_batches 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_closure_batches_no_delete BEFORE DELETE ON sop_run_closure_batches BEGIN SELECT RAISE(ABORT, 'sop_run_closure_batches 只增不改'); END;
-- 每个批次、动作和 SOP 只记一条动态；entries_json 只存运行编号和撤销校验摘要。
CREATE TABLE IF NOT EXISTS sop_run_closure_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('close','undo')),
  sop_slug TEXT NOT NULL,
  entries_json TEXT NOT NULL,
  run_count INTEGER NOT NULL CHECK (run_count > 0),
  reason TEXT NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  UNIQUE(batch, action, sop_slug)
);
CREATE INDEX IF NOT EXISTS idx_sop_run_closure_slug ON sop_run_closure_events (sop_slug, at, id);
CREATE TRIGGER IF NOT EXISTS sop_run_closure_events_no_update BEFORE UPDATE ON sop_run_closure_events BEGIN SELECT RAISE(ABORT, 'sop_run_closure_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_closure_events_no_delete BEFORE DELETE ON sop_run_closure_events BEGIN SELECT RAISE(ABORT, 'sop_run_closure_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_closure_events_no_replace BEFORE INSERT ON sop_run_closure_events WHEN EXISTS (
  SELECT 1 FROM sop_run_closure_events WHERE id = NEW.id OR (batch = NEW.batch AND action = NEW.action AND sop_slug = NEW.sop_slug)
) BEGIN SELECT RAISE(ABORT, 'sop_run_closure_events 只增不改'); END;
CREATE TABLE IF NOT EXISTS sop_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sop_slug TEXT NOT NULL,
  node TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'read',
  remote_api_key TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_bindings_slug ON sop_bindings (sop_slug, revoked_at);
CREATE TABLE IF NOT EXISTS app_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_slug TEXT NOT NULL,
  node TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_app_bindings_slug ON app_bindings (app_slug, revoked_at);
-- 联合评审①裁定 C（2026-10-26）：统一绑定表——表层统一+语义分离（admits=入站准入/notify=出站推送，
-- both=显式双授永非默认）；跨型 CHECK 锁 app 行的 sop 专属字段（remote_api_key 恒空/mode 恒 read）。
-- #94 v3 S1 统一人审门：破坏性操作（台回滚/删除）经请求-批准两段——agent 经 MCP 只能提请求，人带口令批准才执行
CREATE TABLE IF NOT EXISTS change_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('app','skill')),
  slug TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('rollback','delete')),
  target_version INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'mcp',
  requested_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_change_requests_status ON change_requests (status, created_at);
-- P0 安全（总工 direct-c2b55f91）：SOP run 交付文件写面审计（run/文件/sha/来源/时间）
CREATE TABLE IF NOT EXISTS sop_run_file_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 1,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_srfa_run ON sop_run_file_audit (run_id, created_at);
-- #94 S3：agent 端摘要上报（K14 漂移记——D5 薄分发·agent 本机算摘要回传）
CREATE TABLE IF NOT EXISTS skill_digest_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id INTEGER NOT NULL REFERENCES skills(id),
  version INTEGER NOT NULL,
  digest TEXT NOT NULL,
  expected TEXT NOT NULL,
  match_result INTEGER NOT NULL,
  reported_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sdr_skill ON skill_digest_reports (skill_id, version);
-- 技能包下载票据：MCP skill_download 签发，10 分钟有效；URL 里只有随机票号，不带会话令牌。id 存票号的 sha256，不存明文
CREATE TABLE IF NOT EXISTS skill_download_tickets (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  version INTEGER NOT NULL,
  issued_to TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  downloads INTEGER NOT NULL DEFAULT 0,
  denied INTEGER NOT NULL DEFAULT 0,
  last_download_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 旧两表保留一版作回滚锚与迁移源（下版删除）。
CREATE TABLE IF NOT EXISTS bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK (target_type IN ('sop','app')),
  target_slug TEXT NOT NULL,
  agent_node TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('admits','notify','both')),
  mode TEXT NOT NULL DEFAULT 'read',
  notify_url TEXT NOT NULL DEFAULT '',
  remote_api_key TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT NOT NULL DEFAULT '',
  CHECK ((target_type = 'sop') OR (target_type = 'app' AND remote_api_key = '' AND mode = 'read'))
);
CREATE INDEX IF NOT EXISTS idx_bindings_target ON bindings (target_type, target_slug, revoked_at);
CREATE INDEX IF NOT EXISTS idx_bindings_node ON bindings (agent_node, revoked_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bindings_natural ON bindings (target_type, target_slug, agent_node, direction);
-- S3 豁免面可观测（评审席裁下批）：REMOTE_ALLOW 快照逐次落库·启动 diff 变更面
-- 门户 SSO 回调票据（Odoo 同域登录中继用的，2026-11-17 已下线）：表留着不删、不再读写；只存过台 id/源/来源/到期，不存会话
CREATE TABLE IF NOT EXISTS sso_tickets (
  state TEXT PRIMARY KEY,
  wb_id INTEGER NOT NULL,
  origin TEXT NOT NULL,
  source TEXT NOT NULL,
  exp INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sso_tickets_exp ON sso_tickets(exp);
CREATE INDEX IF NOT EXISTS idx_sso_tickets_source ON sso_tickets(source, exp);
CREATE TABLE IF NOT EXISTS remote_allow_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot TEXT NOT NULL,
  captured_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS a2a_run_ctx (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  context_id TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_a2a_run_ctx ON a2a_run_ctx (context_id);
-- /a2a/direct 入站签名防重放：验过的签名摘要存到有效期结束（落库，重启后重放照样拒）
CREATE TABLE IF NOT EXISTS a2a_sig_seen (
  sig_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_sig_seen_exp ON a2a_sig_seen (expires_at);
-- /a2a/direct 幂等登记：task_id → 指纹 sha256，30 分钟窗口（落库，重启后同一 task_id 仍判 replay / conflict）
CREATE TABLE IF NOT EXISTS a2a_idempotency (
  task_id TEXT PRIMARY KEY,
  fp_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_idempotency_at ON a2a_idempotency (created_at);
-- 阶段七 R3：我们发出的每个 A2A 任务号 → 它属于哪个事件、哪次投递，以及发出那一刻对端是谁（名片 team 与根地址）。
-- 回执按任务号找回事项；只认签名方等于这里记下的对端。kind=delivery 是接单投递，answer 是 R2 的答复发送。
CREATE TABLE IF NOT EXISTS a2a_sent_tasks (
  task_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'delivery' CHECK (kind IN ('delivery','answer')),
  event_id TEXT NOT NULL,
  delivery_id INTEGER NOT NULL,
  peer_root TEXT NOT NULL DEFAULT '',
  peer_zone TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_a2a_sent_tasks_delivery ON a2a_sent_tasks (delivery_id);
CREATE INDEX IF NOT EXISTS idx_a2a_sent_tasks_peer_root ON a2a_sent_tasks (peer_root);
-- 收到并采信的回执：同一任务号的接单回执（acknowledged）一条、终局回执（attention / result）一条，按 idempotencyKey 去重
-- 阶段七 R2：席位发来的跟进（同 context 的普通 A2A 任务，任务号 a2a-…）。签名方是我们投递到的那台宿主、context 是我们发出的，才收下。
-- 落成事项对话里的席位消息（open=未读、acknowledged=看过、replied=已回复），不进「关注」；超过每次投递的上限的照存、不算未读（status=over-cap）；超过对端限频的不存正文（status=rate-limited），两种都照常回执。时间由代码生成后写入。
CREATE TABLE IF NOT EXISTS workbench_event_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  delivery_id INTEGER NOT NULL,
  peer_zone TEXT NOT NULL,
  inbound_task TEXT NOT NULL,
  context_id TEXT NOT NULL,
  sender TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  truncated INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('open','replied','acknowledged','over-cap','rate-limited')),
  handled_by TEXT NOT NULL DEFAULT '',
  handled_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (delivery_id, inbound_task)
);
CREATE INDEX IF NOT EXISTS idx_wbe_followups_status ON workbench_event_followups (status, id);
CREATE INDEX IF NOT EXISTS idx_wbe_followups_zone ON workbench_event_followups (peer_zone, created_at);
-- 阶段七 R2：市场回给团队的消息，只放发送状态。kind：
--   answer          人答复席位回执里的提问 → 同 context 的新任务（每次尝试一个任务号）
--   followup-reply  人回复席位来信 → 同 context 的新任务（每次尝试一个任务号）
--   followup-receipt 收下跟进后结清它的回执：任务号固定为 receipt-<跟进任务号>，只用跟进的任务号；发不出去一直重试（不判 dead）
-- 发送复用事件投递的 a2aSendOutbound（Sig2 + Sig3）、退避与终止码。唯一 outbox 那一步并进 a2a_outbox_items。时间由代码生成后写入。
CREATE TABLE IF NOT EXISTS workbench_event_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('answer','followup-reply','followup-receipt')),
  event_id TEXT NOT NULL,
  delivery_id INTEGER NOT NULL,
  ref INTEGER NOT NULL,
  qid TEXT NOT NULL DEFAULT '',
  fixed_task TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL,
  caller_session TEXT NOT NULL,
  context_id TEXT NOT NULL,
  target_url TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  sent_at TEXT NOT NULL DEFAULT '',
  UNIQUE (kind, delivery_id, ref)
);
CREATE INDEX IF NOT EXISTS idx_wbe_replies_due ON workbench_event_replies (status, next_at);
CREATE TABLE IF NOT EXISTS a2a_inbound_receipts (
  task_id TEXT NOT NULL,
  class TEXT NOT NULL CHECK (class IN ('ack','final')),
  disposition TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (task_id, class)
);
-- 阶段七：团队名册（dsh-open-a2a-net#604 P3，[A2A roster]）。只认我们投递过的宿主、Sig3、席位只认签名这台宿主自己区里的；只当信息，不授予任何东西。
-- a2a_rosters 每台宿主一行（来源、报的时间）；a2a_roster_seats 每个席位一行，键是「节点（宿主指纹）+ 团队 + 席位句柄」（14 号文档：团队登记、
-- 负责人、分配建在它上面）；每次全量快照以新替旧（按宿主报的时间）。a2a_roster_changes 记入库时算出的变化（新团队、新成员、成员消失、
-- 团队消失、换总工），给上层做通知和「等你拍板」。host 是验过签的那把节点公钥的指纹（sha256 前 8 位十六进制，上游 canvasOwnerFingerprint），
-- 正文里报的 host 只拿来核对；同一个 host 只认第一次报它的根地址。seat_id 是宿主给成员位的稳定 id（上游 B1 起，句柄随会话变、它不变；旧节点不带就是空）。
-- 名册已改存 a2a_roster_nodes / a2a_roster_node_seats（以根地址和完整指纹为键，见 a2a_peers 之后）：这两张旧表升级时复制一次之后
-- 不再读写，只为升级守护（结构只增不改、存量行不变）留着，不删、不改名、不删行。时间由代码生成后写入。
-- 已冻结：库这一层也拦住新增、改、删（触发器在本文件「只增表、留痕表的触发器（第二批）」那一段）
CREATE TABLE IF NOT EXISTS a2a_rosters (
  host TEXT PRIMARY KEY,
  peer_root TEXT NOT NULL,
  peer_zone TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS a2a_roster_seats (
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  seat TEXT NOT NULL,
  seat_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '' CHECK (role IN ('', 'router', 'member', 'observer')),
  online INTEGER NOT NULL DEFAULT 0,
  queued INTEGER NOT NULL DEFAULT 0,
  last_active_at TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (host, team, seat)
);
CREATE TABLE IF NOT EXISTS a2a_roster_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('team-added', 'seat-added', 'seat-removed', 'team-removed', 'router-changed')),
  team TEXT NOT NULL,
  seat TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_roster_changes_at ON a2a_roster_changes (id);
-- 阶段七 R2：提问回执（attention-<task>-<qid>，preview.13 起）。不占接单 / 终局的槽：同一任务可以有多个问题，按（任务号、问题 id）去重。
-- 时间由代码生成后写入。
CREATE TABLE IF NOT EXISTS a2a_inbound_questions (
  task_id TEXT NOT NULL,
  qid TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (task_id, qid)
);
CREATE TABLE IF NOT EXISTS mcp_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  token_sha256 TEXT NOT NULL,
  grants TEXT NOT NULL DEFAULT '[]',
  revoked_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS mcp_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  session_name TEXT NOT NULL,
  method TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  args_sha256 TEXT NOT NULL DEFAULT ''
);
-- #309 phase2：run 私有读授权（cap 只存摘要；grant 主体制，缺归属即拒私有值）
CREATE TABLE IF NOT EXISTS sop_run_read_caps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  cap_sha256 TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_run_read_caps_sha ON sop_run_read_caps (cap_sha256);
CREATE TABLE IF NOT EXISTS sop_run_read_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  subject TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'reader',
  granted_by TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_run_read_grants_run ON sop_run_read_grants (run_id, subject);
-- #324: explicit project authority, bound to the configured workspace; no implicit grants.
CREATE TABLE IF NOT EXISTS task_source_read_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source = 'ygl-trees'),
  project TEXT NOT NULL,
  workspace_sha256 TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_task_source_subject ON task_source_read_grants(subject, source, revoked_at);
CREATE TABLE IF NOT EXISTS a2a_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  task_id TEXT NOT NULL DEFAULT '',
  context_id TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_a2a_outbox_due ON a2a_outbox(status, next_at);
CREATE TABLE IF NOT EXISTS sop_run_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  storage_path TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_run_files_run ON sop_run_files(run_id, id);
-- #437③ 进行中的 run 升级到当前 SOP 版本：人确认、留审计（只记版本、操作者、理由和预检计数，不记字段值）
CREATE TABLE IF NOT EXISTS sop_run_upgrade_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  from_version INTEGER NOT NULL,
  to_version INTEGER NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  violations INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_run_upgrade_audit_run ON sop_run_upgrade_audit(run_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_a2a_outbox_run ON a2a_outbox(run_id);
CREATE TABLE IF NOT EXISTS cookie_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  cookies_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS app_data (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_slug TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_app_data_slug ON app_data(app_slug, created_at);
CREATE TABLE IF NOT EXISTS app_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_slug TEXT NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  storage_path TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_app_files_slug ON app_files(app_slug, created_at);
-- 技能市场四表（方案 v1 PR#57 · P0-a-1）
CREATE TABLE IF NOT EXISTS skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  layer INTEGER NOT NULL CHECK (layer BETWEEN 1 AND 5),
  layer_name TEXT NOT NULL,
  family_parent TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  argument_hint TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  legacy INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_skills_layer ON skills(layer);
CREATE INDEX IF NOT EXISTS idx_skills_family ON skills(family_parent);
CREATE TABLE IF NOT EXISTS skill_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id INTEGER NOT NULL REFERENCES skills(id),
  version INTEGER NOT NULL,
  changelog TEXT NOT NULL DEFAULT '',
  breaking INTEGER NOT NULL DEFAULT 0,
  tree_digest TEXT NOT NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  snapshot_path TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  shadow_status TEXT NOT NULL DEFAULT 'pending',
  shadow_error TEXT NOT NULL DEFAULT '',
  UNIQUE(skill_id, version)
);
-- #94 S0⑥（K9）：digest 唯一性按 skill 域（不同技能同内容各自可发布——全局唯一是误拒）
CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_versions_domain_digest ON skill_versions(skill_id, tree_digest);
CREATE TABLE IF NOT EXISTS role_bundles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id TEXT NOT NULL,
  member_name TEXT NOT NULL,
  bundle_version INTEGER NOT NULL,
  roster_digest TEXT NOT NULL,
  prompt_soul TEXT NOT NULL DEFAULT '',
  skill_slugs TEXT NOT NULL DEFAULT '[]',
  snapshot_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(pack_id, member_name, bundle_version)
);
CREATE TABLE IF NOT EXISTS install_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id INTEGER NOT NULL REFERENCES skills(id),
  version_id INTEGER NOT NULL REFERENCES skill_versions(id),
  installed_at TEXT NOT NULL DEFAULT (datetime('now')),
  expected_digest TEXT NOT NULL,
  installed_path TEXT NOT NULL,
  installed_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'installed' CHECK (status IN ('installed','revoked'))
);

`);


ensureOwnKeyNoReplace('sop_run_closure_batches', 'batch = NEW.batch AND action = NEW.action', 'sop_run_closure_batches 只增不改');
// 跟进按发来的根地址认：限频、找投递都按 peer_root，不按区（同一个区下可以有好几台宿主）。存量行是空串，只是不计进新的限频窗口
addColumnIfMissing('workbench_event_followups', "peer_root TEXT NOT NULL DEFAULT ''");
db.exec('CREATE INDEX IF NOT EXISTS idx_wbe_followups_root ON workbench_event_followups (peer_root, created_at)');

// A2A P3 回执（评审席判据 network/a2a-receipt E1-E7）
{
// #94 S2：skill_versions.commit_id（技能入 LayerFS·wm-skills 项目 skill/<slug> 分支）
try { addColumnIfMissing('skill_versions', "commit_id TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('skill_versions', "shadow_status TEXT NOT NULL DEFAULT 'pending'"); addColumnIfMissing('skill_versions', "shadow_error TEXT NOT NULL DEFAULT ''"); db.exec("UPDATE skill_versions SET shadow_status='succeeded', shadow_error='' WHERE commit_id <> '' AND shadow_status='pending'"); } catch { /* 列已在 */ }
// 技能回滚=移「当前版本」指针（skills.active_version，NULL=跟随最新版）：版本链只增、同技能同指纹唯一（K9）都不动，回滚不再复制出同指纹的新版本撞唯一索引
try { addColumnIfMissing('skill_download_tickets', 'denied INTEGER NOT NULL DEFAULT 0'); } catch { /* 列已在 */ } // #462：旧库补拒绝计数（旧明文票按哈希查不到，自然失效）
try { addColumnIfMissing('skills', 'active_version INTEGER'); addColumnIfMissing('skills', "active_by TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('skills', "active_at TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// #94 P1 影子双写：apps.layerfs_project + app_versions.commit_id（幂等 ALTER）
try { addColumnIfMissing('apps', "layerfs_project TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
try { addColumnIfMissing('app_versions', "commit_id TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// 属主 2026-11-02 来源收敛：自产台/SOP 台只接受 GitHub 仓库 main——apps 记来源仓库与子目录，app_versions 记拉取的 commit sha（幂等 ALTER）
try { addColumnIfMissing('apps', "source_repo TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('apps', "source_path TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
try { addColumnIfMissing('app_versions', "source_commit TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
try { addColumnIfMissing('app_versions', "commit_id TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('app_versions', "shadow_status TEXT NOT NULL DEFAULT 'pending'"); addColumnIfMissing('app_versions', "shadow_error TEXT NOT NULL DEFAULT ''"); db.exec("UPDATE app_versions SET shadow_status='succeeded', shadow_error='' WHERE commit_id <> '' AND shadow_status='pending'"); } catch { /* 列已在 */ }
// S1 表形状迁移（PR#103 旧形状 kind=app_rollback… → v3 契约 kind×op·表新落地零产数据直接重建）
try { const crCols = tableColumns('change_requests') as any[]; if (crCols.length > 0 && !crCols.some((c) => c.name === 'op')) { db.exec('DROP TABLE change_requests'); db.exec("CREATE TABLE change_requests (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  kind TEXT NOT NULL CHECK (kind IN ('app','skill')),\n  slug TEXT NOT NULL,\n  op TEXT NOT NULL CHECK (op IN ('rollback','delete')),\n  target_version INTEGER,\n  reason TEXT NOT NULL DEFAULT '',\n  source TEXT NOT NULL DEFAULT 'mcp',\n  requested_by TEXT NOT NULL DEFAULT '',\n  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),\n  reviewed_by TEXT NOT NULL DEFAULT '',\n  reviewed_at TEXT NOT NULL DEFAULT '',\n  created_at TEXT NOT NULL DEFAULT (datetime('now'))\n)"); } } catch { /* 无表 */ }
// 审核进「关注」：不通过的理由（review_note）、经身份认出来的审核人（reviewed_by_principal，reviewed_by 是旧入口自填的名字，只做显示）。幂等补列
for (const [column, ddl] of [
  ['review_note', "review_note TEXT NOT NULL DEFAULT ''"],
  ['reviewed_by_principal', "reviewed_by_principal TEXT NOT NULL DEFAULT ''"],
] as const) {
  void column; // 列名就是 ddl 的第一个词；表不在（老库还没建）时照旧不补
  if (hasTable('change_requests')) addColumnIfMissing('change_requests', ddl);
}
// #94 S0⑥（K9）幂等迁移：拆全局 digest 唯一索引（域级复合索引由 DDL 建）
try { db.exec('DROP INDEX IF EXISTS idx_skill_versions_digest'); } catch { /* 旧库无此索引 */ }

  addColumnIfMissing('a2a_run_ctx', "task_id TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing('a2a_run_ctx', "caller TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing('a2a_run_ctx', "team TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing('a2a_run_ctx', "receipt_status TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing('a2a_run_ctx', "callback_url TEXT NOT NULL DEFAULT ''");
  // 旧表 sop_bindings 早先没有 callback_url：先补列，下面的平移要读它
  addColumnIfMissing('sop_bindings', "callback_url TEXT NOT NULL DEFAULT ''");
  // 联合评审① C：旧两表平移入统一表，只补不改——只插统一表里还没有的自然键（台型、台、节点、方向），
  // 已有的行一律不碰（id、撤销、mode、notify_url 都以统一表为准）；重复启动安全。旧两表只读：代码里不再写它们。
  // 旧表里同一自然键可能有多行（旧接口撤销后再重建）：只取 id 最大的那一行（最新的），不靠插入顺序
  try {
    db.exec(`INSERT INTO bindings (target_type,target_slug,agent_node,direction,mode,notify_url,remote_api_key,created_by,created_at,revoked_at)
      SELECT 'sop', sop_slug, node, 'admits', mode, callback_url, remote_api_key, created_by, created_at, revoked_at FROM sop_bindings s
      WHERE s.id = (SELECT MAX(s2.id) FROM sop_bindings s2 WHERE s2.sop_slug = s.sop_slug AND s2.node = s.node)
      ON CONFLICT (target_type, target_slug, agent_node, direction) DO NOTHING`);
    db.exec(`INSERT INTO bindings (target_type,target_slug,agent_node,direction,mode,notify_url,created_by,created_at,revoked_at)
      SELECT 'app', app_slug, node, 'notify', 'read', base_url, created_by, created_at, revoked_at FROM app_bindings a
      WHERE a.id = (SELECT MAX(a2.id) FROM app_bindings a2 WHERE a2.app_slug = a.app_slug AND a2.node = a.node)
      ON CONFLICT (target_type, target_slug, agent_node, direction) DO NOTHING`);
  } catch (e) {
    console.error(`[db] 旧绑定表平移进统一表没成（不影响启动，下次启动再补）：${(e as Error)?.message ?? e}`);
  }
}

// #601（P0·属主实测装不下）：skill_versions 绝对快照路径归一到相对形
try {
  const _sv = db.prepare("SELECT id, snapshot_path FROM skill_versions").all() as any[];
  let _n = 0;
  for (const _r of _sv) {
    const _p = String(_r.snapshot_path ?? "").replace(/\\/g, "/");
    const _i = _p.indexOf("/skill-snapshots/");
    if (/^[A-Za-z]:\//.test(_p) && _i >= 0) {
      db.prepare("UPDATE skill_versions SET snapshot_path = ? WHERE id = ?").run("skill-snapshots/" + _p.slice(_i + 17), _r.id);
      _n++;
    }
  }
  if (_n) console.log("[migrate] skill_versions 快照路径归一", _n, "行");
} catch { /* 表未建 */ }

// 轻量列迁移：已存库补列（凭据注入 / SOP 台生成器 / A2A 节点短 id / cookie 池挂接）
// #132 P0：app_files.note+deleted_at·app_data.deleted_at（幂等 ALTER·软删原行留审计）
// MCP 工具 REST 开放：调用审计区分渠道（mcp = /mcp JSON-RPC，rest = /api/mcp-rest/tools/*）
// MCP 内嵌 REST：文件 sha256 入库时存下，下载 ETag 不再整份重算（存量行首次下载时回写）
try { addColumnIfMissing('app_files', "sha256 TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
try { addColumnIfMissing('mcp_calls', "channel TEXT NOT NULL DEFAULT 'mcp'"); } catch { /* 列已在 */ }
// 按（会话名、时间）的旧索引撤掉：没有一处按会话名查这张表（唯一的读取按来源筛、按 id 倒序取最近几条），每次调用却都要多写它一遍
db.exec('DROP INDEX IF EXISTS idx_mcp_calls_session');
// 只收没办成的调用（一百次里两三次），按原因归堆时只读这个索引；办成的调用不多写一笔
db.exec('CREATE INDEX IF NOT EXISTS idx_mcp_calls_failed ON mcp_calls(at, session_name, tool, error) WHERE ok = 0');
// 阶段七：席位换来的令牌调用时记下席位（seat = <host>:<seat_id>，从令牌认出来）；claimed_seat 是请求头 X-Team-Seat 自报的，只拿来对账，不认作身份或授权
try { addColumnIfMissing('mcp_calls', "seat TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('mcp_calls', "claimed_seat TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('mcp_calls', "token_ref TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// #1462：一条调用是谁发起的。几个客户端共用一个会话身份时，只看 session_name 追不出写入是哪台机器/哪个客户端做的。
// client_addr = 来源地址（同 login-gate 的 clientIp：对端是不可信直连时只认 TCP 对端，转发头伪造不了）；
// client_info = initialize 时客户端自报的 clientInfo（name/version，JSON 文本；没自报或不是 JSON 时留空）；
// transport_id = 这条连接自己的标识（同一条连接的后续调用都带同一个值，会话身份相同也分得开）。
// 三列都可空、默认空串：旧行不补，历史调用照原样只体现会话身份。
try { addColumnIfMissing('mcp_calls', "client_addr TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('mcp_calls', "client_info TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('mcp_calls', "transport_id TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// 属主个人令牌。原文只在发行应答返回，库中仅存摘要。
db.exec(`
CREATE TABLE IF NOT EXISTS owner_personal_tokens (
  id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE,
  principal TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT NOT NULL,
  benches TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  UNIQUE (principal, name)
);
`);
// #1064：令牌交给谁代办（'' 不代办，'assistant' 团队助理）。只影响留痕署名，作用域与业务授权照旧。
addColumnIfMissing('owner_personal_tokens', "delegate TEXT NOT NULL DEFAULT '' CHECK (delegate IN ('', 'assistant'))");

// 阶段七：席位用签名换短期 MCP 令牌（services/seat-tokens.ts）。
//   a2a_seat_subjects：每个席位（host, seat_id）一个长期的授权主体，挂 mcp_sessions 的一行；grants、按台批的授予都记在它上面，跨令牌轮换保留。
//     按（peer_root, key_fingerprint, seat_id）认：key_fingerprint 是节点公钥的完整指纹，写法同 a2a_peers.key_fingerprint（sha256:<十六进制全长>），
//     peer_root 是根地址（同 a2a_rosters.peer_root）；host 只是指纹前 8 位，只拿来显示。
//   a2a_seat_tokens：换出去的令牌只存 sha256；1 小时到期、不续期。时间由代码给（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS a2a_seat_subjects (
  peer_root TEXT NOT NULL CHECK (peer_root <> ''),
  key_fingerprint TEXT NOT NULL CHECK (key_fingerprint GLOB 'sha256:*' AND length(key_fingerprint) = 71),
  seat_id TEXT NOT NULL,
  host TEXT NOT NULL,
  session_id INTEGER NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (peer_root, key_fingerprint, seat_id)
);
CREATE TABLE IF NOT EXISTS a2a_seat_tokens (
  token_sha256 TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  session_id INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_seat_tokens_expires ON a2a_seat_tokens (expires_at);
-- 每次换令牌一行（成不成都记）：哪个节点、哪个席位、什么时候、结果、拒的原因。verified = 1 表示签名验过了（host、seat_id 是证实的），
-- 0 是请求里自称的。token_ref 是令牌 sha256 的前 16 位，mcp_calls 里同名一列，用来对上「这张令牌拿去调了什么」。保留 180 天。
CREATE TABLE IF NOT EXISTS a2a_seat_token_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  host TEXT NOT NULL DEFAULT '',
  seat_id TEXT NOT NULL DEFAULT '',
  root TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('issued', 'refused', 'rate-limited', 'bad-request')),
  reason TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  session_id INTEGER,
  token_ref TEXT NOT NULL DEFAULT '',
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_a2a_seat_token_log_at ON a2a_seat_token_log (at);
CREATE INDEX IF NOT EXISTS idx_a2a_seat_token_log_seat ON a2a_seat_token_log (host, seat_id, at);
`);

/** 端点命中计数（server/src/endpoint-stats.ts 的存储，原在该模块加载时建；搬进来同名同列同主键） */
db.exec(`CREATE TABLE IF NOT EXISTS endpoint_stats (
  endpoint TEXT NOT NULL,
  day TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (endpoint, day)
)`);
addColumnIfMissing('endpoint_stats', 'errors INTEGER NOT NULL DEFAULT 0');

/** 谁直接读过数据视图的哪张表（services/bench-dataset-reads.ts 的存储）：只有最近一次和次数，不记查了什么；时刻是代码给的毫秒数 */
db.exec(`CREATE TABLE IF NOT EXISTS bench_dataset_reads (
  bench TEXT NOT NULL,
  dataset TEXT NOT NULL,
  reader TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (bench, dataset, reader)
)`);

/** 主库上的写事务：BEGIN IMMEDIATE 起头，fn 成功就提交，抛错就回滚并原样抛出。fn 必须同步，事务里不让出事件循环 */
export function withImmediateTx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 已回滚 */ } throw e; }
}

try { addColumnIfMissing('app_files', "note TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('app_files', "deleted_at TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// #1587 第 1 片：台文件下载热度。last_download_at 空 = 上线后还没人下载过（起算日另算，见 issue「存量回填」）；download_count 只在真的送出内容时 +1。
//   这两列是主库的热数据，不进台库镜像（bs_app_files 不加列）：下载是高频动作，不值得每次都触发一次整行照抄；列表读取时按 id 回主库补。
try { addColumnIfMissing('app_files', "last_download_at TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('app_files', "download_count INTEGER NOT NULL DEFAULT 0"); } catch { /* 列已在 */ }
// #1587 第 2 片：久未使用的标记。stale_since 空 = 不陈旧；有值 = 从哪天起没人下载（每日任务写，见 services/app-file-stale.ts）。
//   只是元数据：不挪、不删文件，不影响下载；之后被下载时由 fileMarkDownloaded 立即清空。同第 1 片，不进台库镜像。
//   起算日：存量文件在上线前没有下载记录，从上线这天开始算满 90 天才可能被标（issue「存量回填」）。只写一次——
//   库里已经有这个键就不动，所以重启、再次升级都不会把起算日往后推；时刻由这里给，不在 SQL 里取。
try {
  addColumnIfMissing('app_files', "stale_since TEXT NOT NULL DEFAULT ''");
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run('app_files_stale_since_epoch', new Date().toISOString());
} catch { /* 列或键已在 */ }
try { addColumnIfMissing('app_data', "deleted_at TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// 渐进开放第 5 步（docs/productization/16-progressive-capability-access.md）：大结果给引用。工具结果超过阈值时，存在这里，应答只回引用。
//   一行一份结果：只给建它的会话取（session_id），取的时候按原工具再判一次授权（bench：数据视图的台；target：限定到台的授权所对的台）。
//   时刻是代码给的毫秒数；过期的在下次存的时候清掉，每个会话只留最新的若干份（services/mcp.ts）。只存一小会儿，不是留档。
db.exec(`
CREATE TABLE IF NOT EXISTS mcp_result_refs (
  id TEXT PRIMARY KEY,
  session_id INTEGER NOT NULL,
  tool TEXT NOT NULL,
  bench TEXT NOT NULL DEFAULT '',
  target INTEGER,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_result_refs_session ON mcp_result_refs (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mcp_result_refs_expires ON mcp_result_refs (expires_at);
`);
// MCP 权限自助申请：会话经 access_request 提、管理员批/驳；批准把 tools 并入会话 grants，与审计行同一事务。
// app_data.idempotency_key：app_data_submit / REST 提交带幂等键时同台同键只落一行（空串不参与唯一）。IF NOT EXISTS / 补列幂等。
db.exec(`
CREATE TABLE IF NOT EXISTS mcp_access_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  tools TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mcp_access_requests_session ON mcp_access_requests (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mcp_access_requests_status ON mcp_access_requests (status, id);
CREATE TABLE IF NOT EXISTS mcp_grant_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  request_id INTEGER,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  grants_before TEXT NOT NULL DEFAULT '[]',
  grants_after TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mcp_grant_audit_session ON mcp_grant_audit (session_id, id);
`);
try { addColumnIfMissing('app_data', "idempotency_key TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_app_data_idem ON app_data (app_slug, idempotency_key) WHERE idempotency_key <> ''");
// cockpits.created_by：建立人的主体（管理层建的才有；口令、Odoo 管理员、本机命令行建的和老行是 null）。只记下来，不带进读应答
addColumnIfMissing('cockpits', 'created_by TEXT');
// #336：按工作台隔离的变量与常量（workbench_id 为隔离键；value 存 JSON 原文；revision 乐观锁，每次写 +1）。
// 审计只记值的 sha256 不记原文；IF NOT EXISTS 幂等，旧库启动即补表。
db.exec(`
CREATE TABLE IF NOT EXISTS workbench_vars (
  workbench_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'var' CHECK (kind IN ('var','const')),
  value TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workbench_id, key)
);
CREATE TABLE IF NOT EXISTS workbench_var_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workbench_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  old_revision INTEGER,
  new_revision INTEGER,
  old_sha256 TEXT NOT NULL DEFAULT '',
  new_sha256 TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_workbench_var_audit_wb ON workbench_var_audit(workbench_id, key, id);
`);
// 常量作者（谁写的谁维护）：只记个人身份 mcp:<会话名> / odoo:<登录名>；旧常量按最后写入者回填，共享身份（口令、本机、台令牌）留空=只有本机命令行能修订
try { addColumnIfMissing('workbench_vars', "owner TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// 回填每次启动都跑（幂等）：补列后中途退出也不会漏。作者为空的常量只可能由共享身份最后写过，所以按个人身份回填不会改掉兜底移交的结果
retryStartupWrite(() => db.exec("UPDATE workbench_vars SET owner = updated_by WHERE kind = 'const' AND owner = '' AND (updated_by LIKE 'mcp:%' OR updated_by LIKE 'odoo:%')"));
// 阶段五：主体与外部身份。主体是「谁」的那一张表，五类（人、席位、台、系统、外部节点）；
//   标识带类别前缀：user: / seat: / app: / system: / node:；不是人的主体必须有责任人（责任人写主体标识）。
//   停用是本地动作：status 一改，所有入口现查现拒（见 services/principal.ts）。最近一次状态变更是谁、什么时候、为什么，记在行上。
// 外部身份（登录账号等）挂在主体上：提供方 + 对方的用户标识唯一，一个主体可以有多个。
//   旧留痕里的 `odoo:<登录名>` 就是这张表里的（provider='odoo', external_id=<登录名>），不改历史记录。
// id_key / external_key 是比较用的规范化值（services/principal.ts 的 comparisonKey：NFKC、大小写折叠、去掉零宽一类的字符），
//   唯一约束按它算：只差大小写、全角半角、夹零宽字符的写法，表这一层就建不出第二份。原值照存，显示和留痕用原值。
// IF NOT EXISTS 幂等，旧库启动即补表。
db.exec(`
CREATE TABLE IF NOT EXISTS principals (
  id TEXT PRIMARY KEY,
  id_key TEXT NOT NULL UNIQUE CHECK (id_key <> ''),
  kind TEXT NOT NULL CHECK (kind IN ('person','seat','app','system','node')),
  display_name TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  status_changed_at TEXT NOT NULL DEFAULT '',
  status_changed_by TEXT NOT NULL DEFAULT '',
  status_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((kind = 'person' AND id GLOB 'user:?*') OR (kind = 'seat' AND id GLOB 'seat:?*') OR (kind = 'app' AND id GLOB 'app:?*')
    OR (kind = 'system' AND id GLOB 'system:?*') OR (kind = 'node' AND id GLOB 'node:?*')),
  CHECK (kind = 'person' OR owner <> '')
);
CREATE INDEX IF NOT EXISTS idx_principals_status ON principals (status, id);
CREATE TABLE IF NOT EXISTS principal_identities (
  provider TEXT NOT NULL CHECK (provider <> ''),
  external_id TEXT NOT NULL CHECK (external_id <> ''),
  external_key TEXT NOT NULL CHECK (external_key <> ''),
  principal_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (provider, external_id),
  UNIQUE (provider, external_key)
);
CREATE INDEX IF NOT EXISTS idx_principal_identities_principal ON principal_identities (principal_id);
`);
// 阶段五 5b：市场自己的会话，和登录过程中的 state。
//   login_states：发起登录时签一个 state（只存哈希），绑着这次登录要回到的站内地址和发起它的浏览器（browser_sha256 是浏览器那一半的哈希）。
//     一次性：回调核对时原子地取出并删除；有期限；按来源限额（见 services/login-session.ts）。
//   principal_pending：等管理员对接的清单。只放认人需要的最少信息（对方的用户标识、显示名、企业邮箱）和最近一次来的时间；
//     保留 30 天，过期清掉（见 services/principal.ts）。
//   login_events_seen：登录方式推来的事件（比如飞书通讯录变更）处理过的事件号，防重放；多个实例共用，保留 7 天。
//   market_sessions：登录之后发给浏览器的会话（cookie 里是随机值，库里只存哈希）。滑动续期加绝对上限（见下面 renewed_at、max_expires_at）；
//     注销即 revoked_at；主体停用由认人时现查主体状态管住。provider/external_id 记着这次是凭哪条外部身份进来的（留痕用）。
db.exec(`
CREATE TABLE IF NOT EXISTS login_states (
  state_sha256 TEXT PRIMARY KEY,
  flow TEXT NOT NULL,
  next TEXT NOT NULL DEFAULT '/',
  browser_sha256 TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_states_expires ON login_states (expires_at);
CREATE TABLE IF NOT EXISTS market_sessions (
  token_sha256 TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_market_sessions_principal ON market_sessions (principal_id, expires_at);
CREATE TABLE IF NOT EXISTS login_events_seen (
  flow TEXT NOT NULL,
  event_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (flow, event_id)
);
CREATE TABLE IF NOT EXISTS principal_pending (
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (provider, external_id)
);
`);
// 由市场维持的登录提供方会话（用 Odoo 这类身份来源登录的人）：upstream_sealed 是发会话时浏览器带来的提供方会话凭据，加密存放
//   （AES-256-GCM，密钥是数据目录里的 .wm-login-session.key，不在库里），市场照旧拿它去问提供方这个人还在不在；
//   不给页面、不进日志；会话注销、到期、主体停用时清空（services/login-session.ts）。普通的市场会话（比如飞书）这一列是空的
addColumnIfMissing('market_sessions', 'upstream_sealed TEXT');
// 来源轮换过几次（市场跟着换了存下的会话号）：诊断用——轮换之后又被来源否掉的，日志里会标出来
addColumnIfMissing('market_sessions', 'upstream_renewals INTEGER NOT NULL DEFAULT 0');
// 一次登录持续保持（session-policy.ts）：renewed_at 上次续期的时刻（毫秒），max_expires_at 登录时定下的绝对上限（毫秒）。
//   都是可空的整数列，旧会话两列为空：按「上次续期 = 创建时刻、上限 = 原来的到期时刻」算，不会被延长。换 PG 时照搬为 BIGINT
addColumnIfMissing('market_sessions', 'renewed_at INTEGER');
addColumnIfMissing('market_sessions', 'max_expires_at INTEGER');
// 站内账号（docs/local-accounts.md）：用户名加密码的登录方式 local 的账号。对应主体经外部身份（provider=local, external_id=用户名）连着，
//   这里不存主体。password_hash 只放 scrypt 的结果和参数（scrypt$N$r$p$盐$哈希，都是 base64url），从不放明文；
//   must_change：管理员发的临时密码，下次登录先改了才能进；failed_count / locked_until：连续输错的计数和锁到什么时候（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS local_accounts (
  username TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  last_login_at INTEGER
);
`);
// MCP 会话是谁建的（管理员的留痕写法，user:<名>、odoo:<登录名>、admin-token……）：批准这个会话的访问申请时，建会话的人不能自己批，属主除外（docs/local-accounts.md 第 5 节）
addColumnIfMissing('mcp_sessions', "created_by TEXT NOT NULL DEFAULT ''");
// 第 16 篇第 3 步：保留旧会话的空归属。创建者是审计，不能拿来回填责任人。
addColumnIfMissing('mcp_sessions', 'responsible_principal TEXT REFERENCES principals (id)');
addColumnIfMissing('mcp_sessions', 'is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1))');
// 给人看的名字：name 只能用小写字母和数字，会话里、草稿上写「谁说的」用这一个。空着就写 name
addColumnIfMissing('mcp_sessions', "display_name TEXT NOT NULL DEFAULT ''");
// 上回它来挂通知流时，它的工具表是哪一张（指纹）、几时换成这一张的（毫秒）：上线换了工具，重新挂上的宿主听得到
addColumnIfMissing('mcp_sessions', "tools_sha256 TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('mcp_sessions', 'tools_since INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS mcp_responsibility_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES mcp_sessions (id),
  principal_id TEXT NOT NULL REFERENCES principals (id),
  proposed_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  confirmed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_mcp_responsibility_session ON mcp_responsibility_proposals (session_id, id);
CREATE INDEX IF NOT EXISTS idx_mcp_responsibility_principal ON mcp_responsibility_proposals (principal_id, id);
`);
// 站内账号的凭据最后是谁设的（docs/local-accounts.md 第 5 节）：系统管理员建账号、重置密码时记下他（主体）和时刻，本人改了密码就清掉。
// 放行给业务数据的授予时据此提示放行人「此人凭据由系统管理员设置」，要放行人确认
for (const [col, ddl] of [['credential_by_system', "TEXT NOT NULL DEFAULT ''"], ['credential_by_system_at', 'INTEGER']] as const) {
  addColumnIfMissing('local_accounts', `${col} ${ddl}`);
}
// 外部身份是谁绑的（同上一节）：系统管理员经对接接口绑定（含连带新建的人）时记下他和时刻；解绑重绑就没了。
// 放行给业务数据的授予时同样提示「此人凭据由系统管理员设置」——绑上去的身份可能就是系统管理员自己控制的别的账号
for (const [col, ddl] of [['bound_by_system', "TEXT NOT NULL DEFAULT ''"], ['bound_by_system_at', 'INTEGER']] as const) {
  addColumnIfMissing('principal_identities', `${col} ${ddl}`);
}
// 阶段六 6b：授予（谁有哪个角色）。角色本身是声明（server/src/roles.ts），这里只放数据。
//   grants：主体、角色、范围、期限、理由、起草人、放行人、状态。状态只有五种，只能往前走：
//     draft 草稿 → pending 待核 → active 生效 → revoked 撤销 或 expired 过期；草稿和待核也可以直接撤销（作废、驳回）。
//     规则写在库里：自授只给有效属主兼任领域负责人；放行人只在待核→生效那一步写；
//     生效时没过期；过期只能在到期之后；主体、角色、范围、期限、理由、起草人建好就不能改；不删除。
//     管理员级的授予只有属主能放行、不是人的主体要有在职的责任人、决定类权限不给不是人的主体：这几条要看角色声明，在服务里判。
//   grant_events：每一步一行（起草、提交、放行、撤销、过期），只增不改。
const grantsTable = `
CREATE TABLE IF NOT EXISTS grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_id TEXT NOT NULL CHECK (principal_id GLOB '?*:?*'),
  role TEXT NOT NULL CHECK (role GLOB '[a-z]*'),
  scope TEXT NOT NULL CHECK (scope <> ''),
  expires_at INTEGER,
  reason TEXT NOT NULL CHECK (reason <> ''),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','active','revoked','expired')),
  created_by TEXT NOT NULL CHECK (created_by <> ''),
  created_by_principal TEXT,
  approved_by TEXT,
  approved_by_principal TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','migration')),
  CHECK (status NOT IN ('active','expired') OR approved_by IS NOT NULL)
);
`;
const ownerSelfAreaLead = `NEW.role = 'area-lead' AND NEW.scope GLOB 'area:?*' AND EXISTS (
    SELECT 1 FROM grants AS held JOIN principals AS person ON person.id = held.principal_id
    WHERE held.principal_id = NEW.principal_id AND person.kind = 'person' AND person.status = 'active'
      AND held.role = 'owner' AND held.scope = '*' AND held.status = 'active'
      AND (held.expires_at IS NULL OR held.expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER))
  )`;
const grantSelfGuards = `
CREATE TRIGGER IF NOT EXISTS grants_self_draft BEFORE INSERT ON grants
  WHEN NEW.created_by_principal = NEW.principal_id AND NOT (${ownerSelfAreaLead})
  BEGIN SELECT RAISE(ABORT, '不能给自己授予'); END;
CREATE TRIGGER IF NOT EXISTS grants_self_approve BEFORE UPDATE OF approved_by_principal ON grants
  WHEN NEW.approved_by_principal = NEW.principal_id AND NEW.approved_by_principal IS NOT OLD.approved_by_principal AND NOT (${ownerSelfAreaLead})
  BEGIN SELECT RAISE(ABORT, '不能放行授给自己的'); END;
`;

// 旧库上的表级 CHECK 不能修改。只重建 grants，保留主键、高水位、附属对象和外部表对 grants 的引用。
const grantsHasLegacySelfChecks = () => {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'grants'").get() as { sql: string } | undefined;
  return row?.sql.includes('created_by_principal <> principal_id') === true;
};
if (grantsHasLegacySelfChecks()) {
  const foreignKeys = (db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys;
  const legacyAlter = (db.prepare('PRAGMA legacy_alter_table').get() as { legacy_alter_table: number }).legacy_alter_table;
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON;');
  try {
    migrateOnce(grantsHasLegacySelfChecks, () => {
      const attached = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'grants' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type, name").all() as { sql: string }[];
      const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'grants'").get() as { seq: number } | undefined;
      const columns = tableColumns('grants').map(c => schemaIdent(c.name)).join(', ');
      db.exec('ALTER TABLE grants RENAME TO grants_before_owner_area_lead');
      db.exec(grantsTable);
      db.exec(`INSERT INTO grants (${columns}) SELECT ${columns} FROM grants_before_owner_area_lead`);
      db.exec('DROP TABLE grants_before_owner_area_lead');
      if (sequence) {
        db.prepare("DELETE FROM sqlite_sequence WHERE name = 'grants'").run();
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('grants', ?)").run(sequence.seq);
      }
      for (const object of attached) db.exec(object.sql);
      db.exec(grantSelfGuards);
    });
  } finally {
    db.exec(`PRAGMA legacy_alter_table = ${legacyAlter}; PRAGMA foreign_keys = ${foreignKeys};`);
  }
}

db.exec(grantsTable);
db.exec(grantSelfGuards);
db.exec(`
CREATE INDEX IF NOT EXISTS idx_grants_principal ON grants (principal_id, status);
CREATE TRIGGER IF NOT EXISTS grants_start_draft BEFORE INSERT ON grants WHEN NEW.status <> 'draft' OR NEW.approved_by IS NOT NULL OR NEW.approved_by_principal IS NOT NULL
  BEGIN SELECT RAISE(ABORT, '授予一律从草稿开始'); END;
CREATE TRIGGER IF NOT EXISTS grants_no_replace BEFORE INSERT ON grants WHEN EXISTS (SELECT 1 FROM grants WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, '授予不删除，也不能用同一个 id 覆盖'); END;
CREATE TRIGGER IF NOT EXISTS grants_no_delete BEFORE DELETE ON grants
  BEGIN SELECT RAISE(ABORT, '授予不删除'); END;
CREATE TRIGGER IF NOT EXISTS grants_fixed BEFORE UPDATE ON grants
  WHEN NEW.id IS NOT OLD.id OR NEW.principal_id IS NOT OLD.principal_id OR NEW.role IS NOT OLD.role OR NEW.scope IS NOT OLD.scope
    OR NEW.expires_at IS NOT OLD.expires_at OR NEW.reason IS NOT OLD.reason OR NEW.created_by IS NOT OLD.created_by
    OR NEW.created_by_principal IS NOT OLD.created_by_principal OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, '授予的主体、角色、范围、期限、理由、起草人建好就不能改'); END;
CREATE TRIGGER IF NOT EXISTS grants_forward_only BEFORE UPDATE OF status ON grants
  WHEN NOT ((OLD.status = 'draft' AND NEW.status IN ('pending','revoked')) OR (OLD.status = 'pending' AND NEW.status IN ('active','revoked'))
    OR (OLD.status = 'active' AND NEW.status IN ('revoked','expired')))
  BEGIN SELECT RAISE(ABORT, '授予的状态只能按 草稿→待核→生效→撤销或过期 往前走'); END;
CREATE TRIGGER IF NOT EXISTS grants_approver_once BEFORE UPDATE ON grants
  WHEN (NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_by_principal IS NOT OLD.approved_by_principal) AND NOT (OLD.status = 'pending' AND NEW.status = 'active')
  BEGIN SELECT RAISE(ABORT, '放行人只在待核→生效那一步写'); END;
CREATE TRIGGER IF NOT EXISTS grants_activate_unexpired BEFORE UPDATE OF status ON grants
  WHEN NEW.status = 'active' AND OLD.expires_at IS NOT NULL AND OLD.expires_at <= CAST(unixepoch('subsec') * 1000 AS INTEGER)
  BEGIN SELECT RAISE(ABORT, '已经过了期限的授予不能生效'); END;
CREATE TRIGGER IF NOT EXISTS grants_expire_when_due BEFORE UPDATE OF status ON grants
  WHEN NEW.status = 'expired' AND (OLD.expires_at IS NULL OR OLD.expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER))
  BEGIN SELECT RAISE(ABORT, '没到期限的授予不能标成过期'); END;
-- 自定义角色（角色预设之后）：从内置预设复制出来、界面上改的角色是数据。校验和声明文件同一套（roles.ts）；
--   status：active 能授予；pending 新建时带管理类或决定类权限、要属主放行，放行前不能授予。
--   proposed：待属主放行的改动（JSON：{name, permissions}），没有为 NULL。时间是毫秒，由代码给
CREATE TABLE IF NOT EXISTS custom_roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  based_on TEXT NOT NULL,
  permissions TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','active')),
  proposed TEXT,
  proposed_by TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- 自定义角色的每次建、改、放行、删都留一行（seq 由代码在事务里取下一个）
CREATE TABLE IF NOT EXISTS custom_role_events (
  seq INTEGER NOT NULL PRIMARY KEY,
  role_id TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('create','propose','update','approve','delete')),
  actor TEXT NOT NULL,
  actor_principal TEXT,
  before TEXT,
  after TEXT,
  at INTEGER NOT NULL
);
-- 留痕只增不改：改、删、用同一个 seq 覆盖都拒绝（同 grant_events 的写法；seq 由代码取下一个，撞上已有的号本来就该失败）
CREATE TRIGGER IF NOT EXISTS custom_role_events_no_update BEFORE UPDATE ON custom_role_events
  BEGIN SELECT RAISE(ABORT, 'custom_role_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS custom_role_events_no_delete BEFORE DELETE ON custom_role_events
  BEGIN SELECT RAISE(ABORT, 'custom_role_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS custom_role_events_no_replace BEFORE INSERT ON custom_role_events WHEN EXISTS (SELECT 1 FROM custom_role_events WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'custom_role_events 只增不改'); END;
CREATE TABLE IF NOT EXISTS grant_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  grant_id INTEGER NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('draft','submit','approve','revoke','expire')),
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor <> ''),
  actor_principal TEXT,
  reason TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grant_events_grant ON grant_events (grant_id, seq);
CREATE TRIGGER IF NOT EXISTS grant_events_no_update BEFORE UPDATE ON grant_events
  BEGIN SELECT RAISE(ABORT, 'grant_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS grant_events_no_delete BEFORE DELETE ON grant_events
  BEGIN SELECT RAISE(ABORT, 'grant_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS grant_events_no_replace BEFORE INSERT ON grant_events WHEN EXISTS (SELECT 1 FROM grant_events WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'grant_events 只增不改'); END;
`);
// 阶段六 6c：授予的来源（manual 人起草的；migration 迁移出来的，能整批列出、整批撤销）。建好不能改
try { addColumnIfMissing('grants', "source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','migration'))"); } catch (e) { console.warn('[db] grants 补 source 列失败：', (e as Error).message); }
db.exec(`
CREATE TRIGGER IF NOT EXISTS grants_source_fixed BEFORE UPDATE OF source ON grants WHEN NEW.source IS NOT OLD.source
  BEGIN SELECT RAISE(ABORT, '授予的来源建好就不能改'); END;
`);
// 阶段六 6c：判定的并行比对（开关 WM_JUDGMENT_COMPARE，缺省关）的记账，放在单独的库文件 judgment-compare.db 里：
//   比对攒批、在应答之后异步写，不和业务库抢锁（测试自己开旁路连接改业务库时也不会撞上）。只在比对打开时才建。
//   只记路由模式、动作、身份类别、两边结论、命中的规则，不记请求体、查询串、凭据，也不记路径里的 id。
//   judgment_tally：每条路由每种结果的计数（一致、不一致、不确定、404 不判、没报动作、状态码不代表授权、被完整性门拦下、出错、溢出）。
//   judgment_mismatches：不一致按「路由模式、身份类别、两边结论、命中规则」合并计数，留一个主体标识和一条授予做样例；最多 1000 种。
//   judgment_enforced：切换开关（WM_JUDGMENT_ENFORCE）打开的域里，新判定在路由处理之前拒掉的请求，按「路由模式、身份类别、结论、规则」计数（旧守卫没跑，不比）。
let compareDb: DatabaseSync | null = null;
export function judgmentCompareDb(): DatabaseSync {
  if (compareDb) return compareDb;
  const handle = new DatabaseSync(join(dataDir, 'judgment-compare.db'), { timeout: DB_BUSY_TIMEOUT_MS });
  openWithWAL(handle, `
CREATE TABLE IF NOT EXISTS judgment_tally (
  route TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('agree','mismatch','uncertain','skip-404','unregistered','not-verdict','integrity-blocked','error','overflow')),
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (route, outcome)
);
CREATE TABLE IF NOT EXISTS judgment_mismatches (
  key TEXT PRIMARY KEY,
  route TEXT NOT NULL,
  domain TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  old TEXT NOT NULL,
  new TEXT NOT NULL,
  rule TEXT NOT NULL,
  status INTEGER NOT NULL,
  principal_sample TEXT NOT NULL DEFAULT '',
  grant_sample INTEGER,
  count INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS judgment_enforced (
  route TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('deny','ask')),
  rule TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (route, actor_kind, verdict, rule)
);
`);
  compareDb = handle;
  return handle;
}
// 这两张表只在本分支的早先版本里有过没有规范化列的形状（从没发布过）。碰上就拒绝启动，说清楚怎么办：
// 带着它跑，新来的人一律认不出（503），不如一开始就停下
for (const [table, column] of [['principals', 'id_key'], ['principal_identities', 'external_key']]) {
  if (!(tableColumns(table) as { name: string }[]).some((c) => c.name === column)) {
    throw new Error(`[db] 拒绝启动：${table} 表缺 ${column} 列（是开发分支早先版本建的，从没发布过）。删掉 principals、principal_identities 两张表再启动`);
  }
}
// 阶段八 8a：事项与事项日志（见 services/work-item.ts）。
//   work_items：一件要办的事的索引。只存 id 和摘要，原件各回各家（投递在 workbench_event_deliveries，run 在 sop_runs）。
//     state 只由事项服务按迁移表推进；object、phase 是观测层给的不透明标识，只存、只按它筛。
//   work_item_log：只增不改。每条事实一行，(item_id, fact_source, fact_id) 唯一——同一条事实送两次只记一次。
//     改写、删除、用 INSERT OR REPLACE 覆盖，在库这一层都被触发器拒绝。
//   work_items 不删除、不覆盖、不改 id；state 只能改成日志里最近一行的 to_state（拦的是「状态和日志对不上」：
//     先插一行日志再改状态是能过的，但那一行会永久留在只增不改的日志里）。
// IF NOT EXISTS 幂等，旧库启动即补表。
db.exec(`
CREATE TABLE IF NOT EXISTS work_items (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  title TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by TEXT NOT NULL CHECK (created_by GLOB '?*:?*'),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('task-center','app-data','agent','cockpit')),
  source_ref TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL DEFAULT '{}',
  event_id INTEGER,
  task_ids TEXT NOT NULL DEFAULT '[]',
  target_team TEXT NOT NULL DEFAULT '',
  seat TEXT NOT NULL DEFAULT '',
  eval TEXT NOT NULL DEFAULT '' CHECK (eval IN ('','accept','stop','ignore','unavailable')),
  eval_reason TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','held','delivered','accepted','progress','waiting','ready','blocked','done','failed','dropped','cancelled')),
  progress_summary TEXT NOT NULL DEFAULT '',
  progress_at TEXT NOT NULL DEFAULT '',
  open_asks TEXT NOT NULL DEFAULT '[]',
  receipt_outcome TEXT NOT NULL DEFAULT '',
  receipt_at TEXT NOT NULL DEFAULT '',
  outputs TEXT NOT NULL DEFAULT '{}',
  evidence TEXT NOT NULL DEFAULT '[]',
  object TEXT NOT NULL DEFAULT '',
  phase TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_work_items_state ON work_items (state, updated_at);
CREATE INDEX IF NOT EXISTS idx_work_items_object ON work_items (object, phase);
CREATE INDEX IF NOT EXISTS idx_work_items_source ON work_items (source_kind, source_ref);
CREATE TABLE IF NOT EXISTS work_item_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES work_items (id),
  fact TEXT NOT NULL CHECK (fact <> ''),
  fact_source TEXT NOT NULL CHECK (fact_source <> ''),
  fact_id TEXT NOT NULL CHECK (fact_id <> ''),
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (item_id, fact_source, fact_id)
);
CREATE INDEX IF NOT EXISTS idx_work_item_log_item ON work_item_log (item_id, seq);
CREATE TRIGGER IF NOT EXISTS work_item_log_no_update BEFORE UPDATE ON work_item_log
  BEGIN SELECT RAISE(ABORT, 'work_item_log 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS work_item_log_no_delete BEFORE DELETE ON work_item_log
  BEGIN SELECT RAISE(ABORT, 'work_item_log 只增不改'); END;
-- INSERT OR REPLACE 删旧行时不触发 DELETE 触发器（除非开了 recursive_triggers），所以键已存在的插入一律拦下
CREATE TRIGGER IF NOT EXISTS work_item_log_no_replace BEFORE INSERT ON work_item_log
  WHEN EXISTS (SELECT 1 FROM work_item_log WHERE seq = NEW.seq)
    OR EXISTS (SELECT 1 FROM work_item_log WHERE item_id = NEW.item_id AND fact_source = NEW.fact_source AND fact_id = NEW.fact_id)
  BEGIN SELECT RAISE(ABORT, 'work_item_log 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS work_items_state_follows_log BEFORE UPDATE OF state ON work_items
  WHEN NEW.state IS NOT OLD.state AND NEW.state IS NOT (SELECT to_state FROM work_item_log WHERE item_id = NEW.id ORDER BY seq DESC LIMIT 1)
  BEGIN SELECT RAISE(ABORT, 'work_items.state 只能经事项服务推进'); END;
CREATE TRIGGER IF NOT EXISTS work_items_no_delete BEFORE DELETE ON work_items
  BEGIN SELECT RAISE(ABORT, '事项不删除'); END;
CREATE TRIGGER IF NOT EXISTS work_items_start_draft BEFORE INSERT ON work_items WHEN NEW.state <> 'draft'
  BEGIN SELECT RAISE(ABORT, '事项一律从 draft 开始'); END;
`);
ensureFixedKeys('work_items_no_rekey', 'work_items', ['id'], '事项不删除，id 也不能改');
ensureOwnKeyNoReplace('work_items', 'id = NEW.id', '事项不删除，也不能用同一个 id 覆盖');
// 阶段八 8c 前：被拒的事实（f8d07a9）原因记在 work_item_log 单独的 rejected 列，不再放调用方能写的 detail 里。
//   旧库补列，并把 8b 写在 detail.rejected 里的原因搬过来（那时只有事项服务自己写日志，detail.rejected 都是真的）。
//   日志只增不改：搬的这一次在同一个事务里先拿掉改写触发器、改完立刻装回；补列之后不会再走这段。
//   要不要搬在 BEGIN IMMEDIATE 里再核一次：两个进程同时启动、都看到还没补列时，后进来的那个在这里看到已经补过了就跳过，不会再补一次列报错
if (!(tableColumns('work_item_log') as { name: string }[]).some((c) => c.name === 'rejected')) {
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try {
    if ((tableColumns('work_item_log') as { name: string }[]).some((c) => c.name === 'rejected')) { db.exec('COMMIT'); } else {
    db.exec(`ALTER TABLE work_item_log ADD COLUMN rejected TEXT NOT NULL DEFAULT '' CHECK (rejected IN ('', 'not_allowed', 'terminal'));
DROP TRIGGER IF EXISTS work_item_log_no_update;
UPDATE work_item_log SET rejected = json_extract(detail, '$.rejected'), detail = json_remove(detail, '$.rejected')
  WHERE json_extract(detail, '$.rejected') IN ('not_allowed', 'terminal');
CREATE TRIGGER work_item_log_no_update BEFORE UPDATE ON work_item_log
  BEGIN SELECT RAISE(ABORT, 'work_item_log 只增不改'); END;`);
    db.exec('COMMIT');
    }
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
}
// 阶段八 8e：建立人的主体标识（可空）。「是不是他的事项」只认这一列；created_by 只用于显示，不参与任何判定。
//   只在建立事项时由事项服务从事件里取：提交请求经身份服务认出了人、且事件的提交方是已验证的，才有值；否则留空。
//   留空的事项没有「建立人」，只有管理员能看、能处理。不猜、不按名字去对主体表。
//   一经记下不再改（空的可以补成有值：回填按事件确定了已验证主体时）。
addColumnIfMissing('work_items', "creator_principal TEXT CHECK (creator_principal IS NULL OR creator_principal GLOB 'user:?*')");
// 规范 14 第 2 步：事项是怎么交出去的（建的时候记下，之后分配变了也不改）。
//   handoff：team = 交给团队（总工分派；存量一律算这个），own-seat = 交给自己的 AI 员工，lead-directed = 负责人指名
//   review_by：等谁过目——lead = 目标团队的负责人，requester = 建立人自己（交给自己的 AI 员工时勾了「先过目再派出去」），空 = 不过目
//   directed_seat_id：指名的席位（seatId，形如 seat-<8hex>；句柄跟会话走会变，不存句柄）。第 3 步才按它派
//   seat_id、seat_at：承接席位的 seatId 和第一次有承接的时间（「我的 AI 员工手上的」按这个时间点查分配）；由记承接的那一路写
for (const [column, ddl] of [
  ['handoff', "handoff TEXT NOT NULL DEFAULT 'team' CHECK (handoff IN ('team', 'own-seat', 'lead-directed'))"],
  ['review_by', "review_by TEXT NOT NULL DEFAULT '' CHECK (review_by IN ('', 'lead', 'requester'))"],
  ['directed_seat_id', "directed_seat_id TEXT NOT NULL DEFAULT ''"],
  ['seat_id', "seat_id TEXT NOT NULL DEFAULT ''"],
  ['seat_at', "seat_at TEXT NOT NULL DEFAULT ''"],
  // 从哪个驾驶舱安排的（驾驶舱的 id）：只在「安排一件事」那一刻记，之后不改；别的路子建的、存量都是 null，不回填。
  //   只是个标签，不给任何权限；驾驶舱删了也照旧留着这个数
  ['cockpit_id', 'cockpit_id INTEGER'],
  // 截止日期（到日，存那天的 UTC 零点 ISO；空 = 没有）：安排时填、建立人可以改；过了期仍未完成的算 overdue（服务端按同一时钟算）
  ['due_at', "due_at TEXT NOT NULL DEFAULT ''"],
  // 优先级（#941 第 1a 步，docs/task-goal-verify-design.md 第 4 条）：P0～P3，缺省 P2；安排时可以填，建立人本人或管理层可以改，每次改在事件日志记 priority-changed。
  //   以后决定机器判定能不能直接当验收结论（P2、P3 能，P0、P1 不能）；这一步只记、不接判定。存量一律是 P2
  ['priority', "priority TEXT NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0', 'P1', 'P2', 'P3'))"],
  // 任务带领域（docs/domains-step1.md 第 2 步）：事项落在哪个领域。area_source：chosen（建立人显式选的，4a）、inferred（按领域规范判断的，4b），
  //   没有领域时都是空（存量一律为空，不回填）；area_reason 是判断的理由（4b 用，4a 为空串）。只是标签和判定依据，不改可见范围（4b）
  ['area_id', "area_id TEXT CHECK (area_id IS NULL OR area_id <> '')"],
  ['area_source', "area_source TEXT CHECK (area_source IS NULL OR area_source IN ('chosen', 'inferred'))"],
  ['area_reason', "area_reason TEXT NOT NULL DEFAULT ''"],
] as const) {
  void column; // 列名就是 ddl 的第一个词
  addColumnIfMissing('work_items', ddl);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_work_items_cockpit ON work_items (cockpit_id, updated_at)');
db.exec('CREATE INDEX IF NOT EXISTS idx_work_items_area ON work_items (area_id, updated_at)');
// #941 第 1b 步：只有开关打开后新建的事项进队。正文沿用安排时冻结的 tasks.payload_json。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_verify_submissions (
  item_id TEXT PRIMARY KEY,
  task_id INTEGER NOT NULL,
  payload_sha256 TEXT NOT NULL,
  material_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_work_item_verify_due ON work_item_verify_submissions (next_at, item_id);
`);
// #941 第 2a 步（docs/task-goal-verify-design.md §7.2）：目标验收绑定的数据结构与只读读面（本片不接真实 verify 执行）。
// 候选判据按 (item_id, revision) 递增存，不能覆盖已确认对象；active 必须来源真核（provenance_verified = 1）且每事项至多一条。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_verify_spec_bindings (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  status TEXT NOT NULL CHECK (status IN ('checking', 'unverified', 'pending_confirm', 'active', 'superseded', 'rejected')),
  provenance_verified INTEGER NOT NULL DEFAULT 0 CHECK (provenance_verified IN (0, 1)),
  goal_payload_sha256 TEXT NOT NULL,
  goal_text_sha256 TEXT NOT NULL DEFAULT '',
  material_id TEXT NOT NULL DEFAULT '',
  namespace_ref TEXT NOT NULL DEFAULT '',
  spec_id TEXT NOT NULL,
  spec_version INTEGER NOT NULL CHECK (spec_version >= 1),
  spec_digest TEXT NOT NULL DEFAULT '',
  trace_digest TEXT NOT NULL DEFAULT '',
  submitted_by TEXT NOT NULL,
  author_principal TEXT NOT NULL DEFAULT '',
  author_team TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (item_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_wi_verify_spec_item ON work_item_verify_spec_bindings (item_id, revision DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wi_verify_spec_active ON work_item_verify_spec_bindings (item_id) WHERE status = 'active';
CREATE TRIGGER IF NOT EXISTS wi_verify_spec_active_requires_provenance_ins BEFORE INSERT ON work_item_verify_spec_bindings
  WHEN NEW.status = 'active' AND NEW.provenance_verified <> 1
  BEGIN SELECT RAISE(ABORT, 'active spec binding requires provenance_verified = 1'); END;
CREATE TRIGGER IF NOT EXISTS wi_verify_spec_active_requires_provenance_upd BEFORE UPDATE OF status, provenance_verified ON work_item_verify_spec_bindings
  WHEN NEW.status = 'active' AND NEW.provenance_verified <> 1
  BEGIN SELECT RAISE(ABORT, 'active spec binding requires provenance_verified = 1'); END;
`);
// 采用确认独立落账（§7.2）：确认的是「采用这份固定判据」，不调用事项 apply(verify)，不使事项进入 done。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_verify_spec_confirmations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  binding_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  goal_payload_sha256 TEXT NOT NULL,
  spec_digest TEXT NOT NULL,
  confirmed_by TEXT NOT NULL,
  author_principal TEXT NOT NULL DEFAULT '',
  auth_basis TEXT NOT NULL DEFAULT '',
  confirmed_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  revoked_reason TEXT NOT NULL DEFAULT '',
  UNIQUE (binding_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_wi_verify_confirm_item ON work_item_verify_spec_confirmations (item_id, revision DESC);
`);
// 受控验收 run 引用（§7.2/§7.3）：只保存绑定身份、摘要与有限结论计数，不保存报告正文或本机文件系统路径。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_verify_run_refs (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  binding_id TEXT NOT NULL,
  binding_revision INTEGER NOT NULL CHECK (binding_revision >= 1),
  manifest_revision INTEGER NOT NULL DEFAULT 0 CHECK (manifest_revision >= 0),
  manifest_digest TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL,
  overall TEXT NOT NULL CHECK (overall IN ('PASS', 'FAIL', 'NEEDS-MATERIAL', 'ERROR', 'UNKNOWN')),
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  archive_sha256 TEXT NOT NULL DEFAULT '',
  archive_verified INTEGER NOT NULL DEFAULT 0 CHECK (archive_verified IN (0, 1)),
  policy_priority TEXT NOT NULL DEFAULT '',
  adoption_status TEXT NOT NULL DEFAULT 'evidence_only' CHECK (adoption_status IN ('evidence_only', 'adopted_verify', 'adopted_return', 'ignored_stale', 'ignored_unverified')),
  run_by TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wi_verify_runs_item ON work_item_verify_run_refs (item_id, created_at DESC);
`);
// #941 收口①：显式绑定的验收台（只增）。没有可核验来源台的普通事项由有权人在这里绑一次；换绑是追加新一行，取最新一行。
//   台标识以 bench_views 为准：台删掉以后这一行留着，但解析不到台，三项操作随之关闭（不回落到别的台）。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_verify_benches (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES work_items (id),
  bench TEXT NOT NULL,
  bound_by TEXT NOT NULL CHECK (bound_by GLOB 'user:?*'),
  bound_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wi_verify_benches_item ON work_item_verify_benches (item_id, seq DESC);
CREATE TRIGGER IF NOT EXISTS wi_verify_benches_no_update BEFORE UPDATE ON work_item_verify_benches
  BEGIN SELECT RAISE(ABORT, 'work_item_verify_benches 验收台绑定只增不改'); END;
CREATE TRIGGER IF NOT EXISTS wi_verify_benches_no_delete BEFORE DELETE ON work_item_verify_benches
  BEGIN SELECT RAISE(ABORT, 'work_item_verify_benches 验收台绑定只增不删'); END;
CREATE TRIGGER IF NOT EXISTS wi_verify_benches_no_replace BEFORE INSERT ON work_item_verify_benches
  WHEN EXISTS (SELECT 1 FROM work_item_verify_benches WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'work_item_verify_benches 验收台绑定只增不改'); END;
`);
// #941 分片 3b（§7.5）：run 引用补触发人与幂等键。旧库补列只补一次（addColumnIfMissing，两进程同时升级也不会撞 duplicate column）；
// 幂等键的部分唯一索引用 IF NOT EXISTS 兜底，新库与升级库同一形状。
addColumnIfMissing('work_item_verify_run_refs', "run_by TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('work_item_verify_run_refs', "bench TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('work_item_verify_run_refs', "idempotency_key TEXT NOT NULL DEFAULT ''");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_wi_verify_runs_idem ON work_item_verify_run_refs (item_id, idempotency_key) WHERE idempotency_key <> ''");

// #941 分片 3a（docs/task-goal-verify-design.md §7.2/§7.4）：冻结交付清单只增表。
// 仅保存附件字节摘要与冻结报告元信息摘要（不含报告正文或本机路径），按 item_id + revision 递增不可变留痕。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_verify_delivery_manifests (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  items_json TEXT NOT NULL,
  attachment_count INTEGER NOT NULL DEFAULT 0 CHECK (attachment_count >= 0),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  frozen_by TEXT NOT NULL CHECK (frozen_by GLOB 'user:?*'),
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (item_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_wi_verify_manifests_item ON work_item_verify_delivery_manifests (item_id, revision DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wi_verify_manifests_idem ON work_item_verify_delivery_manifests (item_id, idempotency_key) WHERE idempotency_key <> '';
CREATE TRIGGER IF NOT EXISTS wi_verify_manifests_no_update BEFORE UPDATE ON work_item_verify_delivery_manifests
  BEGIN SELECT RAISE(ABORT, 'work_item_verify_delivery_manifests 冻结清单不可修改'); END;
CREATE TRIGGER IF NOT EXISTS wi_verify_manifests_no_delete BEFORE DELETE ON work_item_verify_delivery_manifests
  BEGIN SELECT RAISE(ABORT, 'work_item_verify_delivery_manifests 冻结清单不可删除'); END;
`);
// #941 分片 3a / #1381：主键是文本 id（非 INTEGER PRIMARY KEY），防覆盖须连隐含行号一起比，并用 ensureTrigger 保证存量库升级
ensureTrigger('wi_verify_manifests_no_replace', `CREATE TRIGGER wi_verify_manifests_no_replace BEFORE INSERT ON work_item_verify_delivery_manifests
  WHEN EXISTS (SELECT 1 FROM work_item_verify_delivery_manifests WHERE (id = NEW.id OR (item_id = NEW.item_id AND revision = NEW.revision) OR (NEW.idempotency_key <> '' AND item_id = NEW.item_id AND idempotency_key = NEW.idempotency_key)) OR rowid = NEW.rowid)
  BEGIN SELECT RAISE(ABORT, 'work_item_verify_delivery_manifests 不能用同一个键覆盖'); END`);
// #941 分片 2c-1：来源由服务端核。候选行记核对的次数、下次时间和结论原因；check_version 区分本片之后落下的行。
//   材料队列行记它交进了哪个工作区（workspace = 'verify' 是验收专用工作区）。
addColumnIfMissing('work_item_verify_spec_bindings', 'check_attempts INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('work_item_verify_spec_bindings', 'check_next_at INTEGER');
addColumnIfMissing('work_item_verify_spec_bindings', "check_reason TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('work_item_verify_spec_bindings', 'check_version INTEGER NOT NULL DEFAULT 0');
// 来源核对通过时记下构造里没进判据的条款（判据全文里没有它们，确认人另外看这里）；空串 = 没记到，不等于没有
addColumnIfMissing('work_item_verify_spec_bindings', "unjudged_json TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('work_item_verify_submissions', "workspace TEXT NOT NULL DEFAULT ''");
// 本片之前落下的候选和确认没有经过来源核验、认人也松，一律作废（幂等：本片之后的行 check_version = 1，不受影响）
{
  const at = new Date().toISOString();
  db.prepare(`UPDATE work_item_verify_spec_confirmations SET revoked_at = ?, revoked_reason = 'pre_provenance_check'
    WHERE revoked_at = '' AND binding_id IN (SELECT id FROM work_item_verify_spec_bindings WHERE check_version = 0)`).run(at);
  db.prepare(`UPDATE work_item_verify_spec_bindings SET status = 'superseded', provenance_verified = 0, check_reason = 'pre_provenance_check', updated_at = ?
    WHERE check_version = 0 AND status <> 'superseded'`).run(at);
}
// 「安排一件事」的附件：先由登录的人上传（只存引用：落盘路径、名字、类型、大小、sha256），安排时挂到那一次的事件上。
//   uploaded_by 是上传的人（主体）；event_id 空 = 还没挂到哪件事上（只有上传的人自己能挂）；挂上之后不再改。
//   读：看得到这件事项的人经事项读（work-item-access 的 canSee）；接单节点凭那次投递的回执令牌取。时间由代码给。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uploaded_by TEXT NOT NULL CHECK (uploaded_by GLOB 'user:?*'),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  path TEXT NOT NULL,
  event_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  bound_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_wi_attach_event ON work_item_attachments (event_id);
CREATE INDEX IF NOT EXISTS idx_wi_attach_owner ON work_item_attachments (uploaded_by, event_id);
CREATE TRIGGER IF NOT EXISTS work_item_attachments_bind_once BEFORE UPDATE OF event_id ON work_item_attachments
  WHEN OLD.event_id <> '' AND NEW.event_id IS NOT OLD.event_id
  BEGIN SELECT RAISE(ABORT, '附件挂到事件上之后不再改'); END;
`);
db.exec(`
CREATE TRIGGER IF NOT EXISTS work_items_creator_principal_once BEFORE UPDATE OF creator_principal ON work_items
  WHEN OLD.creator_principal IS NOT NULL AND NEW.creator_principal IS NOT OLD.creator_principal
  BEGIN SELECT RAISE(ABORT, '事项的建立人主体一经记下不再改'); END;
`);
// 阶段八 8f：提需求的人。建录入（task-center 的 run）时经身份服务认出的主体记在 run 上，发布时事项的建立人主体取它；
//   认不出就空着，不拿发布的人顶替。一经记下不再改。
addColumnIfMissing('sop_runs', "requester_principal TEXT CHECK (requester_principal IS NULL OR requester_principal GLOB 'user:?*')");
// 阶段八 8f：「人提需求」的提交计数。只有通道、有没有登录凭据、认没认出人三个维度和次数，按天（UTC）累计；不存任何提交内容。
//   用来看各通道的提交里有多少能认出提交人（生产上直接查这张表）。
db.exec(`
CREATE TRIGGER IF NOT EXISTS sop_runs_requester_once BEFORE UPDATE OF requester_principal ON sop_runs
  WHEN OLD.requester_principal IS NOT NULL AND NEW.requester_principal IS NOT OLD.requester_principal
  BEGIN SELECT RAISE(ABORT, '录入的提需求人一经记下不再改'); END;
CREATE TABLE IF NOT EXISTS submission_counts (
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  channel TEXT NOT NULL CHECK (channel IN ('task-center.intake', 'task-center.publish', 'app-data.rest', 'app-data.tool')),
  has_credential INTEGER NOT NULL CHECK (has_credential IN (0, 1)),
  resolved INTEGER NOT NULL CHECK (resolved IN (0, 1)),
  n INTEGER NOT NULL DEFAULT 0 CHECK (n >= 0),
  PRIMARY KEY (day, channel, has_credential, resolved)
);
`);
// 阶段八 8f-2：台的提交带了有效的提交人票据时，记下提交人（主体标识，可空）。读数据的接口都按列名取，不带出这一列。
addColumnIfMissing('app_data', "submitter_principal TEXT CHECK (submitter_principal IS NULL OR submitter_principal GLOB 'user:?*')");
// 阶段八 8f-2：提交人票据验得过、验不过的次数，出台页面回落到原样页面的次数，按天累计。不记票据、不记原因、不记是谁
db.exec(`
CREATE TABLE IF NOT EXISTS submitter_ticket_counts (
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  outcome TEXT NOT NULL CHECK (outcome IN ('valid', 'invalid', 'page_fallback')),
  n INTEGER NOT NULL DEFAULT 0 CHECK (n >= 0),
  PRIMARY KEY (day, outcome)
);
`);
// 事项回填的进度（单行）：回填在后台分批跑，不挡启动。version 是代码里的回填版本号（services/work-item.ts 的 BACKFILL_VERSION），
//   status：running = 跑到一半（phase 是全量还是增量，cursor 是那一阶段的游标，重启接着跑）；done = 跑完；
//   stale = 这一轮期间监听器漏过事实，下次启动从头全量核。log_mark 是上次跑完时事件日志的水位：版本没变时，启动从它往后增量核
//   （不在场的进程写进来的事件和事实靠它补回来）。dirty = 监听器漏过事实，下次启动从头全量核。时间由代码生成后传进来（不用 SQLite 特有的取时间写法，以后要支持 PostgreSQL）。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_backfill (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'stale')),
  phase TEXT NOT NULL DEFAULT 'full' CHECK (phase IN ('full', 'incremental')),
  cursor INTEGER NOT NULL DEFAULT 0 CHECK (cursor >= 0),
  batches INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  log_mark INTEGER NOT NULL DEFAULT 0 CHECK (log_mark >= 0),
  dirty INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
  updated_at TEXT NOT NULL
);
`);
// 开发中间版本建过只有前几列的这张表：缺的列补上（幂等，和别的表的补列一样）
for (const [column, ddl] of [
  ['phase', "phase TEXT NOT NULL DEFAULT 'full' CHECK (phase IN ('full', 'incremental'))"],
  ['log_mark', 'log_mark INTEGER NOT NULL DEFAULT 0 CHECK (log_mark >= 0)'],
  ['dirty', 'dirty INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1))'],
] as const) {
  void column; // 列名就是 ddl 的第一个词
  addColumnIfMissing('work_item_backfill', ddl);
}
// 对端登记表：一个节点（DSH 实例，经 a2a 插件接入）一行。登记时取一次名片、验签，钉住完整公钥；名片上的公钥变了不自动接受，
//   状态改成 key_changed、新公钥记在 pending_*，等管理员确认。status：active = 正常；pending_registration = 升级回填时取不到名片
//   （不挡投递，页面上标出来）；key_changed = 等管理员确认新公钥（投递挂起）；disabled = 停用（投递挂起）。
//   registered_by 是登记人（升级回填建出来的记 system:migration）。时间都由代码生成后传进来；id 由代码生成（不用自增）。
db.exec(`
CREATE TABLE IF NOT EXISTS a2a_peers (
  id TEXT PRIMARY KEY,
  root_url TEXT NOT NULL UNIQUE,
  zone TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  public_key TEXT NOT NULL DEFAULT '',
  key_fingerprint TEXT NOT NULL DEFAULT '',
  card_capabilities TEXT NOT NULL DEFAULT '{}',
  card_version TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active', 'pending_registration', 'key_changed', 'disabled')),
  pending_public_key TEXT NOT NULL DEFAULT '',
  pending_fingerprint TEXT NOT NULL DEFAULT '',
  registered_by TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  disabled_by TEXT NOT NULL DEFAULT '',
  disabled_at TEXT NOT NULL DEFAULT '',
  disabled_reason TEXT NOT NULL DEFAULT '',
  card_fetched_at TEXT NOT NULL DEFAULT '',
  card_error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_a2a_peers_status ON a2a_peers (status);
CREATE INDEX IF NOT EXISTS idx_a2a_peers_registered_by ON a2a_peers (registered_by);
`);
// 阶段七：名册以（peer_root, key_fingerprint）为键，存进两张新表（旧的 a2a_rosters / a2a_roster_seats 不动，见上面）。
//   key_fingerprint 是验过签的节点公钥的完整指纹（写法同 a2a_peers.key_fingerprint，sha256:<十六进制全长>）；host（前 8 位）只拿来显示和匹配，
//   按 host 匹配一律经视图 a2a_rosters_live。needs_review = 1：升级时回填不上完整指纹的存量行（指纹是占位的 legacy:<host>），要人确认，不参与匹配（同一根地址之后报来新名册时清掉）。
//   表约束：没标 needs_review 的行必须带成形的完整指纹。
const rosterNodesExisted = hasTable('a2a_roster_nodes');
db.exec(`
CREATE TABLE IF NOT EXISTS a2a_roster_nodes (
  peer_root TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL,
  peer_zone TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0, 1)),
  PRIMARY KEY (peer_root, key_fingerprint),
  CHECK (needs_review = 1 OR (key_fingerprint GLOB 'sha256:*' AND length(key_fingerprint) = 71))
);
CREATE INDEX IF NOT EXISTS idx_a2a_roster_nodes_host ON a2a_roster_nodes (host);
CREATE TABLE IF NOT EXISTS a2a_roster_node_seats (
  peer_root TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  seat TEXT NOT NULL,
  seat_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '' CHECK (role IN ('', 'router', 'member', 'observer', 'assistant')),
  online INTEGER NOT NULL DEFAULT 0,
  queued INTEGER NOT NULL DEFAULT 0,
  last_active_at TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (peer_root, key_fingerprint, team, seat)
);`);
// 新表第一次建出来时，从旧表复制一次：按 a2a_peers 里钉住的公钥回填完整指纹；对端没登记、没钉住键、指纹前 8 位对不上 host 的，
// 指纹记成占位的 legacy:<host>、needs_review = 1。旧表一行不动
if (!rosterNodesExisted) {
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try {
    const olds = db.prepare('SELECT host, peer_root, peer_zone, reported_at, received_at FROM a2a_rosters').all() as { host: string; peer_root: string; peer_zone: string; reported_at: string; received_at: string }[];
    const pinned = db.prepare('SELECT public_key FROM a2a_peers WHERE root_url = ?');
    const insR = db.prepare('INSERT INTO a2a_roster_nodes (peer_root, key_fingerprint, host, peer_zone, reported_at, received_at, needs_review) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insS = db.prepare(`INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at)
      SELECT ?, ?, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at FROM a2a_roster_seats WHERE host = ?`);
    for (const o of olds) {
      const pk = (pinned.get(o.peer_root) as { public_key: string } | undefined)?.public_key ?? '';
      const hex = pk ? createHash('sha256').update(Buffer.from(pk, 'base64')).digest('hex') : '';
      const ok = hex !== '' && hex.slice(0, 8) === o.host;
      // 回填不上的用占位指纹 legacy:<host>：旧表主键只有 host，同一根地址下可能有好几行，空串会撞新表的主键（启动失败）；
      // 占位指纹只出现在 needs_review = 1 的行上，不参与匹配
      const fp = ok ? `sha256:${hex}` : `legacy:${o.host}`;
      insR.run(o.peer_root, fp, o.host, o.peer_zone, o.reported_at, o.received_at, ok ? 0 : 1);
      insS.run(o.peer_root, fp, o.host);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// #1147：旧名册没有显示名；同一节点推新快照时随席位整批替换。
addColumnIfMissing('a2a_roster_node_seats', "team_label TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('a2a_roster_changes', "peer_root TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('a2a_roster_changes', "key_fingerprint TEXT NOT NULL DEFAULT ''");
// 旧名册没有 reported active；保留 NULL，直到节点下次上报。
addColumnIfMissing('a2a_roster_node_seats', 'active INTEGER');
// 放宽一张表上的取值约束：SQLite 改不了 CHECK，照现有的表定义只换掉那一句重建；挂在表上的索引、触发器在同一个事务里照原样建回。
function widenCheck(table: string, from: string, to: string): void {
  const name = schemaIdent(table), before = schemaIdent(`${table}_before_widen`);
  const sqlOf = (): string => (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql ?? '';
  migrateOnce(() => sqlOf().includes(from), () => {
    const create = sqlOf().replace(from, to);
    const attached = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type, name").all(table) as { sql: string }[];
    const columns = tableColumns(table).map(c => schemaIdent(c.name)).join(', ');
    db.exec(`ALTER TABLE ${name} RENAME TO ${before}`);
    db.exec(create);
    db.exec(`INSERT INTO ${name} (${columns}) SELECT ${columns} FROM ${before}`);
    db.exec(`DROP TABLE ${before}`);
    for (const object of attached) db.exec(object.sql);
  });
}
// #1435：名册认个人助理席位
widenCheck('a2a_roster_node_seats', "role IN ('', 'router', 'member', 'observer')", "role IN ('', 'router', 'member', 'observer', 'assistant')");
// 按 host 匹配只认这个视图里的行：没标 needs_review（表约束保证这样的行都带成形的完整指纹）、对端没停用也不在等确认新键、
// 记着的完整指纹就是此刻钉住的那把（对端还没钉住键、或者没登记的照旧算），而且同一个 host 下这样的行只有一行——
// 两个节点报了同一个 host（指纹前 8 位撞了），两行都不算，等管理员停用其中一个
export const A2A_ROSTERS_LIVE_SQL = `CREATE VIEW a2a_rosters_live AS
WITH cand AS (
  SELECT r.peer_root, r.key_fingerprint, r.host, r.peer_zone, r.reported_at, r.received_at FROM a2a_roster_nodes r LEFT JOIN a2a_peers p ON p.root_url = r.peer_root
  WHERE r.needs_review = 0 AND (p.root_url IS NULL OR (p.status NOT IN ('disabled', 'key_changed') AND (p.key_fingerprint = '' OR p.key_fingerprint = r.key_fingerprint)))
)
SELECT c.* FROM cand c WHERE (SELECT COUNT(*) FROM cand d WHERE d.host = c.host) = 1`;
/** 启动时这个视图做了什么（created / replaced / unchanged）：db-startup-race-test 读它 */
export const a2aRostersLiveSetup = ensureView('a2a_rosters_live', A2A_ROSTERS_LIVE_SQL);

// 团队的决策卡（观察者落地 T8，第 18 篇第七节）：宿主在卡建立、定了、丢弃时推来的元数据，只给属主看（「关注」的 a2a-decisions）。
//   键是（签名宿主的根地址、钥匙完整指纹、团队、宿主上的卡号）：别的宿主报不了这台宿主的卡。
//   rev 是宿主那边的版本号，只收更大的；state 只往前走（waiting → decided / dropped），终态之后再来「建立」不复活。
//   doc_sha256 是这一版信封里卡的内容摘要：rev 相同、内容也相同算重复，rev 相同内容不同算过时（不改）。
//   文件只存名字、大小、摘要，不存内容。时间由代码生成后传入
db.exec(`
CREATE TABLE IF NOT EXISTS a2a_decision_cards (
  peer_root TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  team TEXT NOT NULL,
  card_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'decided', 'dropped')),
  doc_sha256 TEXT NOT NULL,
  proposer_kind TEXT NOT NULL CHECK (length(proposer_kind) BETWEEN 1 AND 32),
  level TEXT NOT NULL CHECK (level IN ('P0', 'P1', 'P2', 'P3')),
  question TEXT NOT NULL,
  options TEXT NOT NULL,
  recommended TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  files TEXT NOT NULL DEFAULT '[]',
  decide_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT '',
  decided_option TEXT,
  received_at INTEGER NOT NULL,
  assignee_principal TEXT NOT NULL DEFAULT '',
  seat_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (peer_root, key_fingerprint, team, card_id)
);
CREATE INDEX IF NOT EXISTS idx_a2a_decision_cards_state ON a2a_decision_cards (state, received_at);
`);
// #1107 B-2：决策卡按人投递——卡在「新落库/版本前进」那一次解析出的席位归属（空串 = 投属主）；旧卡一律按投属主读。
// 放在建表之后：新库先建表再补列；旧库 CREATE TABLE 是空操作、由这里补列。表刚建好时该列必不存在，只有并发双进程这种罕见竞态会「列已在」。
try { addColumnIfMissing('a2a_decision_cards', "assignee_principal TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// 归属列的索引必须在补列之后建：早于 #1107 B-2 的旧库里这张表没有 assignee_principal，建表那句是空操作，列要靠上面补；索引放在建表同一块里会先于补列、旧库打不开（scripts/upgrade-smoke.mjs 的「旧库升级」用例钉住这个顺序）。
db.exec('CREATE INDEX IF NOT EXISTS idx_a2a_decision_cards_assignee ON a2a_decision_cards (assignee_principal, state)');
// #1435：卡收助理和没见过的席位类型，proposer_kind 记原值；seat_id 是提卡席位的固定号（旧卡、总工和观察者的卡是空串）。
widenCheck('a2a_decision_cards', "proposer_kind IN ('router', 'observer')", "length(proposer_kind) BETWEEN 1 AND 32");
addColumnIfMissing('a2a_decision_cards', "seat_id TEXT NOT NULL DEFAULT ''");

// 「安排一件事」（POST /api/work-items）的请求记账：一个人（requester）的一个幂等键一行。同一个人同一个键再发，回第一次的结果；
//   键相同、请求体不同（body_sha256 对不上）拒。限流也按这张表数（每人最近一分钟、一天各几行）。时间、id 都由代码生成后传进来。
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_requests (
  requester TEXT NOT NULL CHECK (requester <> ''),
  idem_key TEXT NOT NULL CHECK (idem_key <> ''),
  body_sha256 TEXT NOT NULL,
  task_id INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (requester, idem_key)
);
CREATE INDEX IF NOT EXISTS idx_work_item_requests_time ON work_item_requests(requester, created_at);
`);
// #1087 offline app-data maintenance: immutable receipts, including successful empty batches.
db.exec(`
CREATE TABLE IF NOT EXISTS work_item_closure_batches (
  batch TEXT NOT NULL CHECK (batch <> ''),
  action TEXT NOT NULL CHECK (action IN ('close','undo')),
  entries_json TEXT NOT NULL,
  item_count INTEGER NOT NULL CHECK (item_count >= 0),
  reason TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (batch, action)
);
CREATE TRIGGER IF NOT EXISTS work_item_closure_batches_no_update BEFORE UPDATE ON work_item_closure_batches BEGIN SELECT RAISE(ABORT, 'work_item_closure_batches 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS work_item_closure_batches_no_delete BEFORE DELETE ON work_item_closure_batches BEGIN SELECT RAISE(ABORT, 'work_item_closure_batches 只增不改'); END;
`);
ensureOwnKeyNoReplace('work_item_closure_batches', 'batch = NEW.batch AND action = NEW.action', 'work_item_closure_batches 只增不改');
// 阶段八 8d：「关注」的答复记账。每个（来源、来源里的 id）一行：第一次答成功就记下应答，同一条再答返回这一份；
//   pending 表示正有人在答（并发的第二个人被告知正在处理）；答失败就删掉这一行，可以再答。原件的状态和留痕在来源自己那里。
db.exec(`
CREATE TABLE IF NOT EXISTS conversation_work_decisions (
  principal TEXT NOT NULL,
  message_id TEXT NOT NULL,
  assignment_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  utterance TEXT NOT NULL,
  item_id TEXT NOT NULL,
  action TEXT NOT NULL,
  at TEXT NOT NULL,
  status INTEGER NOT NULL,
  result TEXT NOT NULL,
  release_seq INTEGER,
  delivery_ids TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (principal, message_id)
);
CREATE TABLE IF NOT EXISTS attention_answers (
  source TEXT NOT NULL CHECK (source <> ''),
  source_id TEXT NOT NULL CHECK (source_id <> ''),
  answer TEXT NOT NULL CHECK (answer <> ''),
  state TEXT NOT NULL CHECK (state IN ('pending', 'done')),
  status INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL DEFAULT '',
  answered_by TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL DEFAULT (datetime('now')),
  title TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (source, source_id)
);
`);
// 部门（departments、department_members、dept_lead_grants）已清退（属主 2026-12-21，docs/domains-step1.md 第六之二节）：不再建表、不再读写；
//   老库里的三张表在下面「部门清退」那两步先整表存进只读存档（retired_archives），再删掉（2c）。
// 领域（docs/domains-step1.md 第二节；规范 15 两层组织）。领域是分派和规范的边界；领域规范按版本存，版本建好不能改、不能删，
// 改规范 = 新加一版，回退 = 把生效指针（areas.spec_version）移回旧版本。领域不删，撤了只读（status = retired）。
//   areas：标识（和部门标识同一套写法）、名字、状态（pending-lead 还没有生效的领域负责人 / active / retired）、生效指针、对应的 a2a-net 团队（第 3 步才写）、来源。
//   area_specs：(领域, 版本) 复合主键，正文上限 64 KB（按字节），摘要由服务算。
//   area_events：每次建、撤、新加版本、移指针、迁移一行，只增不改。
// 时间一律是毫秒、由代码给。「不能改、不能删」靠触发器；生效指针只能指已有的版本也靠触发器（SQLite 这里没开外键检查）。
// PG 那一份成对的触发器到搬库（第 13 篇）时登记。
//   area_events 第 1 步 PR2b 多两种：lead-active（有了生效的负责人，pending-lead → active）、lead-missing（没有了，active → pending-lead）。
//   旧库的 CHECK 改不了：整表搬一次（触发器、索引先拆，建新表后照原样搬行，旧表删掉），幂等。
{
  const oldAreaEvents = () => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'area_events'").get() as { sql: string } | undefined;
  const needs = () => { const old = oldAreaEvents(); return !!old && !old.sql.includes("'lead-missing'"); };
  // 事务里再核一次：两个进程同时启动时，后进来的那个看到已经拆过了就跳过（不然会把对方刚建的新表也改名、或者找不到表报错）
  if (needs()) {
    retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
    try {
      if (needs()) db.exec(`DROP TRIGGER IF EXISTS area_events_no_update; DROP TRIGGER IF EXISTS area_events_no_delete; DROP TRIGGER IF EXISTS area_events_no_replace;
        DROP INDEX IF EXISTS idx_area_events_area; ALTER TABLE area_events RENAME TO area_events_pr1;`);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
  }
}
db.exec(`
CREATE TABLE IF NOT EXISTS areas (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  name TEXT NOT NULL CHECK (name <> ''),
  status TEXT NOT NULL DEFAULT 'pending-lead' CHECK (status IN ('pending-lead', 'active', 'retired')),
  spec_version INTEGER,
  team_host TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'department')),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL CHECK (created_by <> ''),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by <> '')
);
CREATE TABLE IF NOT EXISTS area_specs (
  area_id TEXT NOT NULL REFERENCES areas (id),
  version INTEGER NOT NULL CHECK (version >= 1),
  body TEXT NOT NULL CHECK (body <> '' AND length(CAST(body AS BLOB)) <= 65536),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL CHECK (created_by <> ''),
  created_by_principal TEXT,
  PRIMARY KEY (area_id, version)
);
CREATE TABLE IF NOT EXISTS area_events (
  seq INTEGER PRIMARY KEY,
  area_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'retire', 'spec-add', 'spec-activate', 'migrate', 'lead-active', 'lead-missing')),
  version INTEGER,
  actor TEXT NOT NULL CHECK (actor <> ''),
  actor_principal TEXT,
  at INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_area_events_area ON area_events (area_id, seq);
CREATE TRIGGER IF NOT EXISTS areas_no_delete BEFORE DELETE ON areas
  BEGIN SELECT RAISE(ABORT, '领域不删除，撤了只读'); END;
CREATE TRIGGER IF NOT EXISTS areas_spec_exists BEFORE UPDATE OF spec_version ON areas
  WHEN NEW.spec_version IS NOT NULL AND NOT EXISTS (SELECT 1 FROM area_specs WHERE area_id = NEW.id AND version = NEW.spec_version)
  BEGIN SELECT RAISE(ABORT, '生效指针只能指这个领域已有的规范版本'); END;
CREATE TRIGGER IF NOT EXISTS areas_spec_exists_insert BEFORE INSERT ON areas WHEN NEW.spec_version IS NOT NULL
  BEGIN SELECT RAISE(ABORT, '新建的领域还没有规范版本，生效指针要为空'); END;
CREATE TRIGGER IF NOT EXISTS areas_retired_final BEFORE UPDATE ON areas WHEN OLD.status = 'retired'
  BEGIN SELECT RAISE(ABORT, '撤了的领域只读'); END;
CREATE TRIGGER IF NOT EXISTS area_specs_no_update BEFORE UPDATE ON area_specs
  BEGIN SELECT RAISE(ABORT, '规范版本建好不能改'); END;
CREATE TRIGGER IF NOT EXISTS area_specs_no_delete BEFORE DELETE ON area_specs
  BEGIN SELECT RAISE(ABORT, '规范版本不能删'); END;
CREATE TRIGGER IF NOT EXISTS area_events_no_update BEFORE UPDATE ON area_events
  BEGIN SELECT RAISE(ABORT, 'area_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS area_events_no_delete BEFORE DELETE ON area_events
  BEGIN SELECT RAISE(ABORT, 'area_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS area_events_no_replace BEFORE INSERT ON area_events WHEN EXISTS (SELECT 1 FROM area_events WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'area_events 只增不改'); END;
`);
ensureFixedKeys('areas_no_rekey', 'areas', ['id'], '领域标识建好不改');
ensureOwnKeyNoReplace('areas', 'id = NEW.id', '领域不删除，也不能用同一个标识覆盖');
ensureOwnKeyNoReplace('area_specs', 'area_id = NEW.area_id AND version = NEW.version', '规范版本不能覆盖');
// 上面拆出来的旧留痕表：原样搬回新表（编号不变），再删掉
// 同样在事务里再核一次：别的进程已经搬完、把旧表删了，就跳过
if (hasTable('area_events_pr1')) {
  retryStartupWrite(() => db.exec('BEGIN IMMEDIATE'));
  try {
    if (hasTable('area_events_pr1')) db.exec(`INSERT INTO area_events (seq, area_id, kind, version, actor, actor_principal, at, detail)
      SELECT seq, area_id, kind, version, actor, actor_principal, at, detail FROM area_events_pr1 ORDER BY seq; DROP TABLE area_events_pr1;`);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 事务没开成 */ } throw e; }
}
// 领域接入的审批与原有按工具申请分开。上限版本与审批留痕可按精确授予复核。
db.exec(`
CREATE TABLE IF NOT EXISTS area_access_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grant_id INTEGER NOT NULL REFERENCES grants (id),
  actions TEXT NOT NULL,
  set_by TEXT NOT NULL REFERENCES principals (id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_area_access_limits_grant ON area_access_limits (grant_id, id);
CREATE TABLE IF NOT EXISTS area_access_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES mcp_sessions (id),
  area_id TEXT NOT NULL REFERENCES areas (id),
  applicant TEXT NOT NULL REFERENCES principals (id),
  actions TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at INTEGER NOT NULL,
  decided_by TEXT REFERENCES principals (id),
  decided_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  limit_id INTEGER REFERENCES area_access_limits (id)
);
CREATE INDEX IF NOT EXISTS idx_area_access_requests_area ON area_access_requests (area_id, status, id);
CREATE INDEX IF NOT EXISTS idx_area_access_requests_session ON area_access_requests (session_id, created_at);
`);
addColumnIfMissing('area_access_requests', 'governance_scope TEXT');
// 报告的维度和模板（docs/report-step1.md 第二节第 1 小节；第 19 篇）。维度属于领域（area_id 空是跨领域的维度），一个维度一串模板版本。
//   report_dimensions：标识、所属领域、名字、状态（active / retired）、生效指针（active_version）。不删，撤了只读。
//   report_templates：(维度, 版本) 复合主键；正文是模板 JSON（上限 200 KB，按字节），正文摘要 sha256 和判据部分的摘要 criteria_sha256
//     都由服务算。kind：判据和这个维度某个复核过的版本一样是 layout，否则 criteria（第一版算 criteria）。建好不改、不删、不修剪（报告引用着它）。
//   report_template_reviews：作者以外的人复核过哪一版（属主 2026-11-21：判据必须复核过才能生效）。一版至多一条，建好不改不删。
//     生效看判据摘要：生效的那一版的 criteria_sha256 要等于某个复核过的版本的（#926 独立验收：不按 kind 判，kind 是发版那一刻的说法）。
//     摘要和正文对不对得上，库这一层核不了（SQLite 里没有 sha256），由服务发版时算、移指针时按正文重算再比。
//   report_dimension_events：每次建、撤、发版、复核、移指针一行，只增不改。
// 时间一律是毫秒、由代码给。「不能改、不能删」、生效指针只能指已有的版本、criteria 版本要复核过才能生效，都靠触发器（服务里也判）。
// PG 那一份成对的触发器到搬库（第 13 篇）时登记，和领域的表一样。
retryStartupWrite(() => db.exec(`
CREATE TABLE IF NOT EXISTS report_dimensions (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  area_id TEXT,
  title TEXT NOT NULL CHECK (title <> ''),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  active_version INTEGER,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL CHECK (created_by <> ''),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL CHECK (updated_by <> '')
);
CREATE TABLE IF NOT EXISTS report_templates (
  dimension_id TEXT NOT NULL REFERENCES report_dimensions (id),
  version INTEGER NOT NULL CHECK (version >= 1),
  body TEXT NOT NULL CHECK (body <> '' AND length(CAST(body AS BLOB)) <= 204800),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  criteria_sha256 TEXT NOT NULL CHECK (length(criteria_sha256) = 64),
  kind TEXT NOT NULL CHECK (kind IN ('layout', 'criteria')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL CHECK (created_by <> ''),
  created_by_principal TEXT,
  PRIMARY KEY (dimension_id, version)
);
CREATE TABLE IF NOT EXISTS report_template_reviews (
  dimension_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  reviewed_by TEXT NOT NULL CHECK (reviewed_by <> ''),
  reviewed_by_principal TEXT,
  reviewed_at INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (dimension_id, version)
);
CREATE TABLE IF NOT EXISTS report_dimension_events (
  seq INTEGER PRIMARY KEY,
  dimension_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'retire', 'template-add', 'template-review', 'activate')),
  version INTEGER,
  actor TEXT NOT NULL CHECK (actor <> ''),
  actor_principal TEXT,
  at INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_report_dimension_events_dim ON report_dimension_events (dimension_id, seq);
CREATE TRIGGER IF NOT EXISTS report_dimensions_no_delete BEFORE DELETE ON report_dimensions
  BEGIN SELECT RAISE(ABORT, '报告维度不删除，撤了只读'); END;
CREATE TRIGGER IF NOT EXISTS report_dimensions_active_insert BEFORE INSERT ON report_dimensions WHEN NEW.active_version IS NOT NULL
  BEGIN SELECT RAISE(ABORT, '新建的维度还没有模板，生效指针要为空'); END;
CREATE TRIGGER IF NOT EXISTS report_dimensions_active_exists BEFORE UPDATE OF active_version ON report_dimensions
  WHEN NEW.active_version IS NOT NULL AND NOT EXISTS (SELECT 1 FROM report_templates WHERE dimension_id = NEW.id AND version = NEW.active_version)
  BEGIN SELECT RAISE(ABORT, '生效指针只能指这个维度已有的模板版本'); END;
CREATE TRIGGER IF NOT EXISTS report_dimensions_active_reviewed BEFORE UPDATE OF active_version ON report_dimensions
  WHEN NEW.active_version IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM report_templates a JOIN report_templates t ON t.dimension_id = a.dimension_id AND t.criteria_sha256 = a.criteria_sha256
     JOIN report_template_reviews r ON r.dimension_id = t.dimension_id AND r.version = t.version
     WHERE a.dimension_id = NEW.id AND a.version = NEW.active_version)
  BEGIN SELECT RAISE(ABORT, '生效的模板版本，判据要和某个作者以外的人复核过的版本一样'); END;
CREATE TRIGGER IF NOT EXISTS report_templates_layout_reviewed BEFORE INSERT ON report_templates
  WHEN NEW.kind = 'layout' AND NOT EXISTS (SELECT 1 FROM report_templates t JOIN report_template_reviews r ON r.dimension_id = t.dimension_id AND r.version = t.version
     WHERE t.dimension_id = NEW.dimension_id AND t.criteria_sha256 = NEW.criteria_sha256)
  BEGIN SELECT RAISE(ABORT, '记成版式类的版本，判据要和某个复核过的版本一样'); END;
CREATE TRIGGER IF NOT EXISTS report_dimensions_retired_final BEFORE UPDATE ON report_dimensions WHEN OLD.status = 'retired'
  BEGIN SELECT RAISE(ABORT, '撤了的报告维度只读'); END;
CREATE TRIGGER IF NOT EXISTS report_templates_no_update BEFORE UPDATE ON report_templates
  BEGIN SELECT RAISE(ABORT, '模板版本建好不能改'); END;
CREATE TRIGGER IF NOT EXISTS report_templates_no_delete BEFORE DELETE ON report_templates
  BEGIN SELECT RAISE(ABORT, '模板版本不能删'); END;
CREATE TRIGGER IF NOT EXISTS report_template_reviews_exists BEFORE INSERT ON report_template_reviews
  WHEN NOT EXISTS (SELECT 1 FROM report_templates WHERE dimension_id = NEW.dimension_id AND version = NEW.version)
  BEGIN SELECT RAISE(ABORT, '只能复核已有的模板版本'); END;
CREATE TRIGGER IF NOT EXISTS report_template_reviews_not_author BEFORE INSERT ON report_template_reviews
  WHEN EXISTS (SELECT 1 FROM report_templates v JOIN report_templates t ON t.dimension_id = v.dimension_id AND t.criteria_sha256 = v.criteria_sha256
    WHERE v.dimension_id = NEW.dimension_id AND v.version = NEW.version
    AND (t.created_by = NEW.reviewed_by OR (t.created_by_principal IS NOT NULL AND t.created_by_principal = NEW.reviewed_by_principal)))
  BEGIN SELECT RAISE(ABORT, '模板版本不能由作者本人复核（判据一样的版本的作者都算本人）'); END;
CREATE TRIGGER IF NOT EXISTS report_template_reviews_identified BEFORE INSERT ON report_template_reviews
  WHEN NEW.reviewed_by_principal IS NULL OR NEW.reviewed_by_principal = ''
  BEGIN SELECT RAISE(ABORT, '复核人要认得出是谁（主体不能为空）'); END;
CREATE TRIGGER IF NOT EXISTS report_templates_criteria_author_identified BEFORE INSERT ON report_templates
  WHEN NEW.kind = 'criteria' AND (NEW.created_by_principal IS NULL OR NEW.created_by_principal = '')
  BEGIN SELECT RAISE(ABORT, '判据类版本的作者要认得出是谁（主体不能为空）'); END;
CREATE TRIGGER IF NOT EXISTS report_template_reviews_no_update BEFORE UPDATE ON report_template_reviews
  BEGIN SELECT RAISE(ABORT, '复核记录建好不能改'); END;
CREATE TRIGGER IF NOT EXISTS report_template_reviews_no_delete BEFORE DELETE ON report_template_reviews
  BEGIN SELECT RAISE(ABORT, '复核记录不能删'); END;
CREATE TRIGGER IF NOT EXISTS report_dimension_events_no_update BEFORE UPDATE ON report_dimension_events
  BEGIN SELECT RAISE(ABORT, 'report_dimension_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS report_dimension_events_no_delete BEFORE DELETE ON report_dimension_events
  BEGIN SELECT RAISE(ABORT, 'report_dimension_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS report_dimension_events_no_replace BEFORE INSERT ON report_dimension_events WHEN EXISTS (SELECT 1 FROM report_dimension_events WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'report_dimension_events 只增不改'); END;
`));
ensureFixedKeys('report_dimensions_fixed', 'report_dimensions', ['id', 'area_id'], '报告维度的标识和所属领域建好不改');
ensureOwnKeyNoReplace('report_dimensions', 'id = NEW.id', '报告维度不删除，也不能用同一个标识覆盖');
ensureOwnKeyNoReplace('report_templates', 'dimension_id = NEW.dimension_id AND version = NEW.version', '模板版本不能覆盖');
ensureOwnKeyNoReplace('report_template_reviews', 'dimension_id = NEW.dimension_id AND version = NEW.version', '一版只复核一次');
// 起草责任人的共同作者身份和不可变模板版本一起提交。
addColumnIfMissing('report_templates', 'draft_author_principal TEXT REFERENCES principals (id)');
db.exec(`CREATE TRIGGER IF NOT EXISTS report_template_reviews_not_draft_author BEFORE INSERT ON report_template_reviews
  WHEN EXISTS (SELECT 1 FROM report_templates v JOIN report_templates t ON t.dimension_id = v.dimension_id AND t.criteria_sha256 = v.criteria_sha256
    WHERE v.dimension_id = NEW.dimension_id AND v.version = NEW.version AND t.draft_author_principal = NEW.reviewed_by_principal)
  BEGIN SELECT RAISE(ABORT, '相同判据的起草人不能复核'); END;`);
// 属主本人发的判据免复核（属主 2026-11-25 裁定「不需要审，直接操作即可」）：属主本人发、属主本人激活时，记一行豁免代替作者以外的复核。
//   只增不改；只能记在作者（发版人和起草人）就是这位属主的那一版上，判据摘要也要对得上——是不是属主由服务按授予判（库里判不了有效期），
//   这里守住「只能给自己发的那一版免」。生效指针的触发器改成：判据要么有作者以外的人复核过，要么要生效的正是记了豁免的那一版
//   （按版本对，不按判据摘要：同判据别人发的版本借不到；#1057 非作者评审 B1）。
db.exec(`
CREATE TABLE IF NOT EXISTS report_template_owner_exemptions (
  dimension_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  criteria_sha256 TEXT NOT NULL CHECK (length(criteria_sha256) = 64),
  owner_principal TEXT NOT NULL CHECK (owner_principal <> ''),
  at INTEGER NOT NULL,
  ruling TEXT NOT NULL CHECK (ruling <> ''),
  PRIMARY KEY (dimension_id, version)
);
CREATE TRIGGER IF NOT EXISTS report_template_owner_exemptions_own_version BEFORE INSERT ON report_template_owner_exemptions
  WHEN NOT EXISTS (SELECT 1 FROM report_templates t WHERE t.dimension_id = NEW.dimension_id AND t.version = NEW.version
    AND t.criteria_sha256 = NEW.criteria_sha256 AND t.created_by_principal = NEW.owner_principal
    AND (t.draft_author_principal IS NULL OR t.draft_author_principal = NEW.owner_principal))
  BEGIN SELECT RAISE(ABORT, '属主豁免只能记在属主本人发的那一版上（判据摘要和作者都要对得上）'); END;
CREATE TRIGGER IF NOT EXISTS report_template_owner_exemptions_no_update BEFORE UPDATE ON report_template_owner_exemptions
  BEGIN SELECT RAISE(ABORT, '属主豁免记录建好不能改'); END;
CREATE TRIGGER IF NOT EXISTS report_template_owner_exemptions_no_delete BEFORE DELETE ON report_template_owner_exemptions
  BEGIN SELECT RAISE(ABORT, '属主豁免记录不能删'); END;
-- 台级报告对象显示名映射（#1245）：不重生成、不改冻结报告正文，报告无 inputs.fields.subject_name 时兜底显示中文名
CREATE TABLE IF NOT EXISTS bench_report_subject_names (
  bench TEXT NOT NULL CHECK (bench <> ''),
  subject TEXT NOT NULL CHECK (subject <> ''),
  display_name TEXT NOT NULL CHECK (display_name <> ''),
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bench, subject)
);
-- 报告历史归档标记（#1245）：不改冻结报告正文与摘要；默认清单与审阅看板只列现行报告，另有入口查看历史归档
CREATE TABLE IF NOT EXISTS bench_report_archives (
  bench TEXT NOT NULL CHECK (bench <> ''),
  report_id INTEGER NOT NULL CHECK (report_id >= 1),
  archived_by TEXT NOT NULL,
  archived_at INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (bench, report_id)
);
CREATE INDEX IF NOT EXISTS idx_bench_report_archives_bench ON bench_report_archives (bench, archived_at);
`);
ensureOwnKeyNoReplace('report_template_owner_exemptions', 'dimension_id = NEW.dimension_id AND version = NEW.version', '属主豁免记录不能覆盖');
/** 生效指针的守卫按版本认属主豁免（#1057）。旧库上要把 #1046 建的旧定义换掉：经 ensureTrigger 在事务里比了再换，多个进程同时启动也不撞 */
export const REPORT_DIMENSIONS_ACTIVE_REVIEWED_SQL = `CREATE TRIGGER report_dimensions_active_reviewed BEFORE UPDATE OF active_version ON report_dimensions
  WHEN NEW.active_version IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM report_templates a JOIN report_templates t ON t.dimension_id = a.dimension_id AND t.criteria_sha256 = a.criteria_sha256
     JOIN report_template_reviews r ON r.dimension_id = t.dimension_id AND r.version = t.version
     WHERE a.dimension_id = NEW.id AND a.version = NEW.active_version)
   AND NOT EXISTS (SELECT 1 FROM report_templates a JOIN report_template_owner_exemptions e ON e.dimension_id = a.dimension_id AND e.version = a.version AND e.criteria_sha256 = a.criteria_sha256
     WHERE a.dimension_id = NEW.id AND a.version = NEW.active_version)
  BEGIN SELECT RAISE(ABORT, '生效的模板版本，判据要和某个作者以外的人复核过的版本一样，或者是属主本人发版并激活'); END`;
export const reportDimensionsActiveReviewedSetup = ensureTrigger('report_dimensions_active_reviewed', REPORT_DIMENSIONS_ACTIVE_REVIEWED_SQL);
// 报告治理提案与确认账本（#1016 N1/N4）。输入、归属和对象快照固定，确认中的跨库操作保留原操作号。
db.exec(`
CREATE TABLE IF NOT EXISTS report_governance_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES mcp_sessions (id),
  principal_id TEXT NOT NULL REFERENCES principals (id),
  op TEXT NOT NULL CHECK (op IN ('bench-bind', 'dimension-create', 'template-publish', 'dimension-activate')),
  target_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  frozen TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirming', 'confirmed', 'rejected', 'withdrawn', 'expired', 'conflict')),
  operation_id TEXT UNIQUE,
  confirmed_by TEXT REFERENCES principals (id),
  confirming_at INTEGER,
  decided_at INTEGER,
  reason TEXT,
  result TEXT,
  UNIQUE (session_id, op, target_key, idempotency_key),
  CHECK ((operation_id IS NULL AND confirmed_by IS NULL AND confirming_at IS NULL) OR
         (operation_id IS NOT NULL AND confirmed_by IS NOT NULL AND confirming_at IS NOT NULL)),
  CHECK (status NOT IN ('confirming', 'confirmed') OR operation_id IS NOT NULL),
  CHECK ((status = 'confirmed') = (result IS NOT NULL)),
  CHECK ((status IN ('pending', 'confirming')) = (decided_at IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_report_governance_pending ON report_governance_proposals (status, expires_at, id);
CREATE TRIGGER IF NOT EXISTS report_governance_start_pending BEFORE INSERT ON report_governance_proposals
  WHEN NEW.status <> 'pending' OR NEW.operation_id IS NOT NULL
  BEGIN SELECT RAISE(ABORT, '报告治理提案只能从待确认开始'); END;
CREATE TRIGGER IF NOT EXISTS report_governance_no_replace BEFORE INSERT ON report_governance_proposals
  WHEN EXISTS (SELECT 1 FROM report_governance_proposals p WHERE p.id = NEW.id OR
    (p.session_id = NEW.session_id AND p.op = NEW.op AND p.target_key = NEW.target_key AND p.idempotency_key = NEW.idempotency_key))
  BEGIN SELECT RAISE(ABORT, '报告治理提案不可覆盖'); END;
CREATE TRIGGER IF NOT EXISTS report_governance_no_delete BEFORE DELETE ON report_governance_proposals
  BEGIN SELECT RAISE(ABORT, '报告治理提案不删除'); END;
CREATE TABLE IF NOT EXISTS report_governance_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  proposal_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  channel TEXT NOT NULL,
  session_id INTEGER NOT NULL,
  principal_id TEXT NOT NULL,
  actor_id TEXT,
  op TEXT,
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_report_governance_audit_at ON report_governance_audit (at);
CREATE TABLE IF NOT EXISTS report_governance_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES mcp_sessions (id),
  principal_id TEXT NOT NULL REFERENCES principals (id),
  area_id TEXT NOT NULL,
  dimension_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  body_sha256 TEXT NOT NULL,
  criteria_sha256 TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  void_reason TEXT CHECK (void_reason IN ('expired', 'revoked', 'superseded', 'ineligible')),
  FOREIGN KEY (dimension_id, version) REFERENCES report_templates (dimension_id, version),
  UNIQUE (session_id, dimension_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS report_governance_invitees (
  invite_id INTEGER NOT NULL REFERENCES report_governance_invites (id),
  principal_id TEXT NOT NULL REFERENCES principals (id),
  PRIMARY KEY (invite_id, principal_id)
);
CREATE INDEX IF NOT EXISTS idx_report_governance_invitees_person ON report_governance_invitees (principal_id, invite_id);
CREATE TRIGGER IF NOT EXISTS report_governance_audit_no_update BEFORE UPDATE ON report_governance_audit
  BEGIN SELECT RAISE(ABORT, '治理审计不可改写'); END;
CREATE TRIGGER IF NOT EXISTS report_governance_audit_no_replace BEFORE INSERT ON report_governance_audit
  WHEN EXISTS (SELECT 1 FROM report_governance_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, '治理审计不可覆盖'); END;
`);
// 流转守护：冻结值、状态图之外，操作号也不能用别的提案已经用过的。旧库里是旧定义的，这里换掉
ensureTrigger('report_governance_transition', `CREATE TRIGGER report_governance_transition BEFORE UPDATE ON report_governance_proposals
  WHEN NEW.id IS NOT OLD.id OR NEW.session_id IS NOT OLD.session_id OR NEW.principal_id IS NOT OLD.principal_id
    OR NEW.op IS NOT OLD.op OR NEW.target_key IS NOT OLD.target_key OR NEW.idempotency_key IS NOT OLD.idempotency_key
    OR NEW.request_sha256 IS NOT OLD.request_sha256 OR NEW.snapshot_sha256 IS NOT OLD.snapshot_sha256
    OR NEW.frozen IS NOT OLD.frozen OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
    OR (OLD.operation_id IS NOT NULL AND (NEW.operation_id IS NOT OLD.operation_id OR
       NEW.confirmed_by IS NOT OLD.confirmed_by OR NEW.confirming_at IS NOT OLD.confirming_at))
    OR NOT ((OLD.status = 'pending' AND NEW.status IN ('confirming', 'rejected', 'withdrawn', 'expired', 'conflict')) OR
            (OLD.status = 'confirming' AND NEW.status IN ('confirmed', 'conflict')))
    OR EXISTS (SELECT 1 FROM report_governance_proposals p WHERE p.operation_id = NEW.operation_id AND p.id <> OLD.id)
  BEGIN SELECT RAISE(ABORT, '报告治理提案不可改写冻结值或越过确认状态'); END`);

// 团队与分配（规范 14 第 1 步）。团队、席位是节点名册里的事实（a2a_roster_seats，市场只读）；这三张表是公司的安排，只在市场里。
//   键和名册一致：团队 (host, team)，host 是节点公钥指纹的前 8 位十六进制（小写）；席位以 (host, seat_id) 为主，seat_id 空的旧节点退回 (host, team, seat)。
//   teams：团队的登记——认领了没有、挂在哪个部门。没认领的团队不一定有行（名册里出现了、还没人认领）。
//   team_leads：另外指定的负责人（部门负责人自动是团队负责人，读的时候从部门表推，不存）。移除不删行，记结束时间。
//   seat_assignments：成员分配给谁，起止时间；同一席位同时只有一条生效（两个部分唯一索引）。按时间点能查「那时这个成员归谁」。
//   team_events：每次认领、退回、换部门、加减负责人、分配、收回一行，只增不改。时间都由代码给（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS teams (
  host TEXT NOT NULL CHECK (length(host) = 8), -- 只有 0-9a-f 由代码核（不用 SQLite 特有的写法）
  team TEXT NOT NULL,
  department_id TEXT NOT NULL DEFAULT '',
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
  claimed_by TEXT NOT NULL DEFAULT '',
  claimed_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host, team),
  CHECK (claimed = 0 OR department_id <> '')
);
CREATE TABLE IF NOT EXISTS team_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  principal_id TEXT NOT NULL CHECK (principal_id <> ''),
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  ended_by TEXT,
  ended_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_leads_active ON team_leads (host, team, principal_id) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS seat_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  seat TEXT NOT NULL,
  seat_id TEXT NOT NULL DEFAULT '',
  principal_id TEXT NOT NULL CHECK (principal_id <> ''),
  assigned_by TEXT NOT NULL,
  assigned_at INTEGER NOT NULL,
  ended_by TEXT,
  ended_at INTEGER,
  CHECK (ended_at IS NULL OR ended_at >= assigned_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_seat_assign_active_id ON seat_assignments (host, seat_id) WHERE ended_at IS NULL AND seat_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_seat_assign_active_handle ON seat_assignments (host, team, seat) WHERE ended_at IS NULL AND seat_id = '';
CREATE INDEX IF NOT EXISTS idx_seat_assign_principal ON seat_assignments (principal_id, ended_at);
CREATE TABLE IF NOT EXISTS team_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('claim','release','department','lead-add','lead-remove','assign','unassign','area-add','area-remove','area-primary','assistant-mark','assistant-unmark')),
  seat TEXT NOT NULL DEFAULT '',
  seat_id TEXT NOT NULL DEFAULT '',
  principal_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL,
  actor_principal TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_events_team ON team_events (host, team, seq);
CREATE TRIGGER IF NOT EXISTS team_events_no_update BEFORE UPDATE ON team_events
  BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS team_events_no_delete BEFORE DELETE ON team_events
  BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS team_events_no_replace BEFORE INSERT ON team_events WHEN EXISTS (SELECT 1 FROM team_events WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
`);
// 团队归属绑节点本身：认领、负责人、分配、团队事件各记下当时这个 host 对应的节点——名册里的根地址（peer_root）和
//   对端登记里这个根地址的完整指纹（key_fingerprint）。用的时候和现在的名册、对端登记核对，对不上的不算数（services/team.ts）。
//   存量只在加列的那一次回填（按当时的名册和启用的对端）；回填不上的留空，一直不算数，要管理层重新认领、指定、分配。
//   以后的启动不再回填：不然后来报上同一个号的节点会接走这些旧行
//   要不要做在事务里再核一次（migrateOnce）：多个进程同时启动时只有一个补列、回填，别的进来看到已经补过就跳过
testBarrier('teams');
migrateOnce(() => !hasColumn('teams', 'peer_root'), () => {
    for (const t of ['teams', 'team_leads', 'seat_assignments', 'team_events']) {
      db.exec(`ALTER TABLE ${t} ADD COLUMN peer_root TEXT NOT NULL DEFAULT ''`);
      db.exec(`ALTER TABLE ${t} ADD COLUMN key_fingerprint TEXT NOT NULL DEFAULT ''`);
    }
    for (const t of ['teams', 'team_leads', 'seat_assignments']) {
      db.exec(`UPDATE ${t} SET
        peer_root = COALESCE((SELECT r.peer_root FROM a2a_rosters_live r JOIN a2a_peers p ON p.root_url = r.peer_root
          WHERE r.host = ${t}.host AND r.peer_root <> '' AND p.status = 'active' AND p.key_fingerprint <> '' AND p.key_fingerprint = r.key_fingerprint), ''),
        key_fingerprint = COALESCE((SELECT p.key_fingerprint FROM a2a_rosters_live r JOIN a2a_peers p ON p.root_url = r.peer_root
          WHERE r.host = ${t}.host AND r.peer_root <> '' AND p.status = 'active' AND p.key_fingerprint <> '' AND p.key_fingerprint = r.key_fingerprint), '')`);
    }
});
// #1101 / #1107：团队支持多领域事件（area-add / area-remove / area-primary）与个人助理标记事件（assistant-mark / assistant-unmark）。
//   1) team_areas：每个团队可挂多个领域，其中主领域最多一个（部分唯一索引）；存量已认领的 teams.department_id 幂等回填为一行主领域。
//   2) team_events 旧库 CHECK 不含上述事件种类时整表迁一次，触发器和索引照旧。
//   3) seat_assignments 新增 assistant / assistant_marked_by / assistant_marked_at（默认 0，不自动回填）；
//      按 (principal_id, host) 建部分唯一索引，保证每人每节点至多一个生效个人助理席位。
{
  const teamEventsSql = () => (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'team_events'").get() as { sql: string } | undefined)?.sql ?? '';
  const needsTeamEventsRebuild = () => { const s = teamEventsSql(); return !!s && (!s.includes("'area-primary'") || !s.includes("'assistant-mark'")); };
  migrateOnce(needsTeamEventsRebuild, () => {
    db.exec(`DROP TRIGGER IF EXISTS team_events_no_update;
      DROP TRIGGER IF EXISTS team_events_no_delete;
      DROP TRIGGER IF EXISTS team_events_no_replace;
      DROP INDEX IF EXISTS idx_team_events_team;
      ALTER TABLE team_events RENAME TO team_events_before_1107;
      CREATE TABLE team_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        host TEXT NOT NULL,
        team TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('claim','release','department','lead-add','lead-remove','assign','unassign','area-add','area-remove','area-primary','assistant-mark','assistant-unmark')),
        seat TEXT NOT NULL DEFAULT '',
        seat_id TEXT NOT NULL DEFAULT '',
        principal_id TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL,
        actor_principal TEXT,
        at INTEGER NOT NULL,
        peer_root TEXT NOT NULL DEFAULT '',
        key_fingerprint TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO team_events (seq, host, team, kind, seat, seat_id, principal_id, detail, actor, actor_principal, at, peer_root, key_fingerprint)
        SELECT seq, host, team, kind, seat, seat_id, principal_id, detail, actor, actor_principal, at, peer_root, key_fingerprint FROM team_events_before_1107;
      DROP TABLE team_events_before_1107;
      CREATE INDEX IF NOT EXISTS idx_team_events_team ON team_events (host, team, seq);
      CREATE TRIGGER IF NOT EXISTS team_events_no_update BEFORE UPDATE ON team_events
        BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
      CREATE TRIGGER IF NOT EXISTS team_events_no_delete BEFORE DELETE ON team_events
        BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;
      CREATE TRIGGER IF NOT EXISTS team_events_no_replace BEFORE INSERT ON team_events WHEN EXISTS (SELECT 1 FROM team_events WHERE seq = NEW.seq)
        BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END;`);
  });
}
migrateOnce(() => !hasColumn('seat_assignments', 'assistant'), () => {
  db.exec(`ALTER TABLE seat_assignments ADD COLUMN assistant INTEGER NOT NULL DEFAULT 0 CHECK (assistant IN (0, 1))`);
  db.exec(`ALTER TABLE seat_assignments ADD COLUMN assistant_marked_by TEXT NOT NULL DEFAULT ''`);
  db.exec(`ALTER TABLE seat_assignments ADD COLUMN assistant_marked_at INTEGER`);
});
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_seat_assign_assistant_per_host ON seat_assignments (principal_id, host) WHERE ended_at IS NULL AND assistant = 1;`);
// #1107 B-3 第一片：按人代办委托的台账（内部层，没有路由、没有令牌认证接入）。
// 一行 = 一个人签给「分给他的助理席位」的一份委托：作用域和台都是签发那一刻核过「不超过本人」的。
// assignment_id 是签发时那条席位分配的行号：席位改派、助理标记摘掉、分配结束，旧委托自然对不上（有效与否读时现判，见 services/person-delegations.ts）。
// 撤销只写 revoked_at/revoked_by，别的列不改；留痕在只增的 person_delegation_events（签发、撤销、拒绝都记）。
db.exec(`
CREATE TABLE IF NOT EXISTS person_delegations (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL CHECK (principal_id <> ''),
  assignment_id INTEGER NOT NULL,
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  seat TEXT NOT NULL,
  seat_id TEXT NOT NULL DEFAULT '',
  scopes TEXT NOT NULL,
  benches TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_person_delegations_principal ON person_delegations (principal_id, created_at);
CREATE TRIGGER IF NOT EXISTS person_delegations_no_delete BEFORE DELETE ON person_delegations
  BEGIN SELECT RAISE(ABORT, 'person_delegations 不删'); END;
CREATE TABLE IF NOT EXISTS person_delegation_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'revoke', 'deny')),
  principal_id TEXT NOT NULL,
  delegation_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_person_delegation_events_person ON person_delegation_events (principal_id, kind, at);
CREATE INDEX IF NOT EXISTS idx_person_delegation_events_kind_at ON person_delegation_events (kind, at);
CREATE TRIGGER IF NOT EXISTS person_delegation_events_no_update BEFORE UPDATE ON person_delegation_events
  BEGIN SELECT RAISE(ABORT, 'person_delegation_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS person_delegation_events_no_delete BEFORE DELETE ON person_delegation_events
  BEGIN SELECT RAISE(ABORT, 'person_delegation_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS person_delegation_events_no_replace BEFORE INSERT ON person_delegation_events
  WHEN EXISTS (SELECT 1 FROM person_delegation_events WHERE seq = NEW.seq)
  BEGIN SELECT RAISE(ABORT, 'person_delegation_events 只增不改'); END;
`);
// 行号和签发内容一样建好不改，和禁删守护对齐
ensureTrigger('person_delegations_frozen', `CREATE TRIGGER person_delegations_frozen BEFORE UPDATE ON person_delegations
  WHEN NEW.rowid IS NOT OLD.rowid OR NEW.id IS NOT OLD.id OR NEW.principal_id IS NOT OLD.principal_id OR NEW.assignment_id IS NOT OLD.assignment_id OR NEW.host IS NOT OLD.host
    OR NEW.team IS NOT OLD.team OR NEW.seat IS NOT OLD.seat OR NEW.seat_id IS NOT OLD.seat_id OR NEW.scopes IS NOT OLD.scopes OR NEW.benches IS NOT OLD.benches
    OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at OR OLD.revoked_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'person_delegations 只能撤销，签发时的内容不改'); END`);
ensureOwnKeyNoReplace('person_delegations', 'id = NEW.id', 'person_delegations 不能用同一个键覆盖');
db.exec(`
CREATE TABLE IF NOT EXISTS team_areas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  team TEXT NOT NULL,
  area_id TEXT NOT NULL CHECK (area_id <> ''),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  ended_by TEXT,
  ended_at INTEGER,
  peer_root TEXT NOT NULL DEFAULT '',
  key_fingerprint TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_areas_active ON team_areas (host, team, area_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_areas_primary ON team_areas (host, team) WHERE ended_at IS NULL AND is_primary = 1;
CREATE INDEX IF NOT EXISTS idx_team_areas_area ON team_areas (area_id, ended_at);
`);
migrateOnce(
  () => !!db.prepare("SELECT 1 FROM teams WHERE claimed = 1 AND department_id <> '' AND NOT EXISTS (SELECT 1 FROM team_areas a WHERE a.host = teams.host AND a.team = teams.team AND a.ended_at IS NULL)").get(),
  () => {
    db.exec(`INSERT OR IGNORE INTO team_areas (host, team, area_id, is_primary, added_by, added_at, peer_root, key_fingerprint)
      SELECT host, team, department_id, 1,
        CASE WHEN claimed_by <> '' THEN claimed_by ELSE 'system:migration' END,
        COALESCE(claimed_at, updated_at, 0),
        peer_root, key_fingerprint
      FROM teams
      WHERE claimed = 1 AND department_id <> ''
        AND NOT EXISTS (SELECT 1 FROM team_areas a WHERE a.host = teams.host AND a.team = teams.team AND a.ended_at IS NULL)`);
  },
);

// 智能体替属主拟好、等他在会话页上发的话（services/session-drafts.ts）。mcp_session：带着哪个会话的令牌来放的，author 是当时的名字；
// 过期不改 state，读的时候比 expires_at。text、todo 在结掉、过期三天以后清空，别的列一直留着。changed：他改没改过原话；own：发的时候算不算他本人说的
// todo：请他办的一件事（JSON，代码生成：做什么、建议、为什么、几点前、去哪点、几个回答），没有就是只拟了一句话；picked：他点的是哪个回答；delivered：送没送进那个会话
db.exec(`
CREATE TABLE IF NOT EXISTS session_drafts (
  id TEXT PRIMARY KEY,
  node TEXT NOT NULL,
  session TEXT NOT NULL,
  text TEXT NOT NULL,
  mcp_session INTEGER NOT NULL,
  author TEXT NOT NULL CHECK (author <> ''),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'dropped', 'withdrawn')),
  changed INTEGER CHECK (changed IN (0, 1)),
  own INTEGER CHECK (own IN (0, 1)),
  closed_at INTEGER,
  closed_by TEXT,
  CHECK (expires_at > created_at),
  CHECK ((state = 'waiting') = (closed_at IS NULL)),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  CHECK ((state = 'sent') = (changed IS NOT NULL AND own IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_session_drafts_state ON session_drafts (state, expires_at);
CREATE INDEX IF NOT EXISTS idx_session_drafts_mine ON session_drafts (mcp_session, created_at);
`);
addColumnIfMissing('session_drafts', 'todo TEXT');
addColumnIfMissing('session_drafts', 'picked TEXT');
addColumnIfMissing('session_drafts', 'delivered INTEGER CHECK (delivered IN (0, 1))');

// 智能体用自己的名字对会话说过的每一句（services/session-agents.ts）：先记再发。
//   state：unknown 发了、没等到节点答复；sent 送到了；refused 没送成。result：送到的写怎么送的（steered 插进当前轮、queued 排着、woken 叫醒了），没送成的写代号。
//   text 留三十天，别的一直留着。时间由代码生成（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS session_says (
  id TEXT PRIMARY KEY,
  mcp_session INTEGER NOT NULL,
  author TEXT NOT NULL CHECK (author <> ''),
  node TEXT NOT NULL,
  session TEXT NOT NULL,
  how TEXT NOT NULL CHECK (how IN ('steer', 'queue')),
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'unknown' CHECK (state IN ('unknown', 'sent', 'refused')),
  result TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_session_says_by ON session_says (mcp_session, created_at);
CREATE INDEX IF NOT EXISTS idx_session_says_at ON session_says (created_at);
`);

// 属主本人从市场发往会话的话（按 request_id 留底 7 天，用于跨电脑还原排队正文与撤回归属核对；老宿主超过 1 小时清扫即抹原话）。
db.exec(`
CREATE TABLE IF NOT EXISTS session_owner_says (
  request_id TEXT PRIMARY KEY,
  principal TEXT NOT NULL CHECK (principal <> ''),
  node TEXT NOT NULL CHECK (node <> ''),
  session TEXT NOT NULL CHECK (session <> ''),
  text TEXT NOT NULL,
  recallable INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  recalled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_session_owner_says_scope ON session_owner_says (principal, node, session, created_at);
CREATE INDEX IF NOT EXISTS idx_session_owner_says_at ON session_owner_says (created_at);
`);
if (!hasColumn('session_owner_says', 'recallable')) {
  db.exec('ALTER TABLE session_owner_says ADD COLUMN recallable INTEGER NOT NULL DEFAULT 0');
}
// 排着的话由市场送进去（services/session-deliver.ts）：从哪个浏览器说的（browser，只留摘要）、带几张图、原来是几时说的（放回去重排的才有），
// 他停过那一轮（stopped_at）、撤过它（wanted_at）没有，送到哪一步了（carry，几时、用哪个新编号、上次为什么没成）。
for (const column of ['browser TEXT', 'images INTEGER NOT NULL DEFAULT 0', 'said_at INTEGER', 'stopped_at INTEGER', 'wanted_at INTEGER', 'carry TEXT', 'carry_at INTEGER', 'carry_as TEXT', 'carry_why TEXT']) {
  addColumnIfMissing('session_owner_says', column);
}

// 撤回排队消息留痕（谁、哪句、结果；绝不存正文）。
db.exec(`
CREATE TABLE IF NOT EXISTS session_recall_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  by TEXT NOT NULL CHECK (by <> ''),
  node TEXT NOT NULL CHECK (node <> ''),
  session TEXT NOT NULL CHECK (session <> ''),
  said TEXT NOT NULL CHECK (said <> ''),
  request_id TEXT NOT NULL CHECK (request_id <> ''),
  result TEXT NOT NULL CHECK (result <> ''),
  status INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_recall_audit_said ON session_recall_audit (said, at);
`);

// 各台机器的 CPU / 内存 / DSH 服务内存采样（留 7 天，只给「机器」面板画 24 小时细线与失联提示）。
db.exec(`
CREATE TABLE IF NOT EXISTS machine_stats_samples (
  machine_id TEXT NOT NULL CHECK (machine_id <> ''),
  sampled_at INTEGER NOT NULL,
  machine_name TEXT NOT NULL CHECK (machine_name <> ''),
  system TEXT NOT NULL CHECK (system <> ''),
  cpu_pct REAL,
  cpu_cores INTEGER,
  cpu_minutes INTEGER,
  mem_used_mib REAL,
  mem_total_mib REAL,
  hosts_json TEXT NOT NULL DEFAULT '[]',
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (machine_id, sampled_at)
);
CREATE INDEX IF NOT EXISTS idx_machine_stats_samples_sampled ON machine_stats_samples (sampled_at);
CREATE INDEX IF NOT EXISTS idx_machine_stats_samples_recorded ON machine_stats_samples (recorded_at);
`);

// 会话「帮我盯」（services/session-watches.ts）：按节点＋会话全号一行。
// 属主本人才能开关；登记过的智能体只能读名单、写「看过」记录（关掉以后写入被拒）。
// 会话不在清单里、那台读不到时留着不自动关。时间由代码生成（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS session_watches (
  node TEXT NOT NULL CHECK (node <> ''),
  session TEXT NOT NULL CHECK (session <> ''),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  enabled_by TEXT NOT NULL DEFAULT '',
  enabled_at INTEGER,
  last_checked_by TEXT NOT NULL DEFAULT '',
  last_checked_at INTEGER,
  last_action TEXT NOT NULL DEFAULT '',
  next_check_at INTEGER,
  last_said_by TEXT NOT NULL DEFAULT '',
  last_said_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (node, session)
);
CREATE INDEX IF NOT EXISTS idx_session_watches_enabled ON session_watches (enabled, updated_at);
`);
addColumnIfMissing('session_watches', "last_said_by TEXT NOT NULL DEFAULT ''");
addColumnIfMissing('session_watches', 'last_said_at INTEGER');

// 属主打开了「智能体可以对他说话」的窗口（services/session-lets.ts）：按节点＋会话全号一行，关了的留着（closed_at）。
// agent 是哪一个登记名；grant_use、delegate 是用他的哪一份委托开的、那台记着的这份委托的编号，说话也只用这一份。时间由代码生成（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS session_lets (
  node TEXT NOT NULL CHECK (node <> ''),
  session TEXT NOT NULL CHECK (session <> ''),
  agent TEXT NOT NULL CHECK (agent <> ''),
  opened_by TEXT NOT NULL CHECK (opened_by <> ''),
  opened_at INTEGER NOT NULL,
  grant_use TEXT NOT NULL CHECK (grant_use IN ('voice', 'hands')),
  delegate TEXT NOT NULL CHECK (delegate <> ''),
  closed_at INTEGER,
  closed_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (node, session)
);
`);

// 聊天室（services/rooms.ts）。一间房就是一个节点上的一个队，名单只有 A2A-NET 那一份，不存在这里；这三张按节点＋队名认。
// room_people：房里的人（市场账号）。chief 是负责人，一间房只有一位；没有行的，就是看着它的那位市场属主。
// room_says：房里说过的话。kind：page 他在房里说的，net 网络上他们互相交的一件，back 那一件的回执，word 插进去以后它接着说的头一句，end 一轮的收尾。
//   rev 每改一次就变大，页面只要上次以后变过的；re 回的是哪一句，aside 单独聊的（和哪一位）；session、seq、base 是它在哪个会话的记录里、说的时候记录到哪了；
//   held 还没到它眼前（sending 正在送，step 插进去了，round 排在这一轮后面，click 要有人在那个窗口里点收，lost 那台没连上，no 送不进去、不再自己试），
//   failed 为什么没送进去、没做完，net_seq 网络那本账上的先后，gone_at 撤回来了，
//   moved_at 收尾里问他的，他在房间外面都答过了；moved 他在外面点的现成回答，答的是其中哪几件（那几行引的是这一次收尾自己的话；他自己打的字不留）。
// room_reads：每间房看每个会话看到第几条、手上的一轮是谁起的头（room-rounds.ts 的 Reader）。时间由代码生成（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS room_people (
  node TEXT NOT NULL CHECK (node <> ''),
  team TEXT NOT NULL CHECK (team <> ''),
  person TEXT NOT NULL CHECK (person <> ''),
  role TEXT NOT NULL CHECK (role IN ('chief', 'member')),
  added_by TEXT NOT NULL CHECK (added_by <> ''),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (node, team, person)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_room_people_chief ON room_people (node, team) WHERE role = 'chief';
CREATE TABLE IF NOT EXISTS room_says (
  node TEXT NOT NULL CHECK (node <> ''),
  team TEXT NOT NULL CHECK (team <> ''),
  id TEXT NOT NULL CHECK (id <> ''),
  rev INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'net', 'back', 'word', 'end')),
  by_kind TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'host')),
  by_id TEXT NOT NULL DEFAULT '',
  by_name TEXT NOT NULL DEFAULT '',
  by_harness TEXT NOT NULL DEFAULT '',
  to_id TEXT NOT NULL DEFAULT '',
  to_name TEXT NOT NULL DEFAULT '',
  to_harness TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  cut INTEGER NOT NULL DEFAULT 0,
  re TEXT NOT NULL DEFAULT '',
  aside TEXT NOT NULL DEFAULT '',
  home TEXT NOT NULL DEFAULT '',
  session TEXT NOT NULL DEFAULT '',
  seq INTEGER,
  base INTEGER,
  browser TEXT NOT NULL DEFAULT '',
  tries INTEGER NOT NULL DEFAULT 0,
  held TEXT NOT NULL DEFAULT '' CHECK (held IN ('', 'sending', 'step', 'round', 'click', 'lost', 'no')),
  held_at INTEGER,
  got_at INTEGER,
  done_at INTEGER,
  failed TEXT NOT NULL DEFAULT '',
  net_seq INTEGER,
  moved TEXT NOT NULL DEFAULT '',
  moved_at INTEGER,
  gone_at INTEGER,
  PRIMARY KEY (node, team, id)
);
CREATE INDEX IF NOT EXISTS idx_room_says_rev ON room_says (node, team, rev);
CREATE INDEX IF NOT EXISTS idx_room_says_at ON room_says (node, team, at);
CREATE INDEX IF NOT EXISTS idx_room_says_held ON room_says (held, held_at) WHERE held <> '';
CREATE TABLE IF NOT EXISTS room_reads (
  node TEXT NOT NULL CHECK (node <> ''),
  team TEXT NOT NULL CHECK (team <> ''),
  session TEXT NOT NULL CHECK (session <> ''),
  seq INTEGER NOT NULL,
  round TEXT NOT NULL DEFAULT '',
  still INTEGER,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (node, team, session)
);
`);

// knowledge_trail：知识树的流水（services/knowledge-trail.ts），读和写在同一条线上，一行一个动作，留 90 天。seq 每变一次就变大，页面只要上次以后变过的；
//   by_id、by_name 是登记认出来的，said 是它自己报的名字，harness 是哪一家；leaves、branches 是编号的 JSON，搜的原话不在里面；
//   source 是树上的哪一件（entry:12、revision:30……），一件只有一行，读的没有。时间由代码生成（毫秒）。
// mcp_clients：一个登记都从哪些客户端来过。名字只在 initialize 那一句里有，市场换了容器客户端也不再说第二遍，所以落库。agent 是请求头里的 User-Agent。
db.exec(`
CREATE TABLE IF NOT EXISTS knowledge_trail (
  id INTEGER PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  times INTEGER NOT NULL DEFAULT 1,
  by_id TEXT NOT NULL,
  by_name TEXT NOT NULL,
  said TEXT NOT NULL,
  harness TEXT NOT NULL,
  act TEXT NOT NULL,
  leaves TEXT NOT NULL,
  branches TEXT NOT NULL,
  total INTEGER NOT NULL,
  proposal INTEGER NOT NULL DEFAULT 0,
  source TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_knowledge_trail_at ON knowledge_trail (at, id);
CREATE TABLE IF NOT EXISTS mcp_clients (
  session_id INTEGER NOT NULL,
  agent TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, agent, name)
);
`);

// 会话「帮我盯」代办加轮记录（services/session-watches.ts）：先占名额（pending）再发往节点，
// 结果不明（unknown）按占用算、不重送；明确拒绝（refused）释放名额但保留留痕。
// 两个部分唯一索引在库层兜底：同一会话同时至多一条 pending；同一北京时间自然日每个序号（1..3）至多占一次。
db.exec(`
CREATE TABLE IF NOT EXISTS session_watch_round_adds (
  id TEXT PRIMARY KEY,
  mcp_session INTEGER NOT NULL,
  author TEXT NOT NULL CHECK (author <> ''),
  node TEXT NOT NULL CHECK (node <> ''),
  session TEXT NOT NULL CHECK (session <> ''),
  day_key TEXT NOT NULL CHECK (day_key <> ''),
  day_seq INTEGER NOT NULL CHECK (day_seq >= 1 AND day_seq <= 3),
  rounds INTEGER NOT NULL DEFAULT 20 CHECK (rounds > 0),
  achievement TEXT NOT NULL CHECK (achievement <> ''),
  achievement_seq INTEGER NOT NULL CHECK (achievement_seq >= 0),
  baseline_seq INTEGER NOT NULL CHECK (baseline_seq >= 0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'unknown', 'refused')),
  result TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_session_watch_round_adds_day ON session_watch_round_adds (node, session, day_key, created_at);
CREATE INDEX IF NOT EXISTS idx_session_watch_round_adds_session ON session_watch_round_adds (node, session, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_session_watch_round_adds_inflight ON session_watch_round_adds (node, session) WHERE state = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS idx_session_watch_round_adds_slot ON session_watch_round_adds (node, session, day_key, day_seq) WHERE state IN ('pending', 'sent', 'unknown');
`);

// 只读存档（清退旧对象时用）：一次清退一行，subject 写清退的是什么，payload 是清退前那几张表的全部行（JSON，代码生成），
//   payload_sha256 是 payload 的摘要，row_counts 是各表行数。只增不改（下面三条触发器；启动自检核对它们在，见 APPEND_ONLY_TRIGGERS），
//   删不掉，编号也就不会被重用（所以不用 AUTOINCREMENT）。
db.exec(`
CREATE TABLE IF NOT EXISTS retired_archives (
  id INTEGER PRIMARY KEY,
  subject TEXT NOT NULL CHECK (subject <> ''),
  archived_at INTEGER NOT NULL,
  archived_by TEXT NOT NULL CHECK (archived_by <> ''),
  row_counts TEXT NOT NULL,
  payload TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS retired_archives_no_update BEFORE UPDATE ON retired_archives
  BEGIN SELECT RAISE(ABORT, 'retired_archives 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS retired_archives_no_delete BEFORE DELETE ON retired_archives
  BEGIN SELECT RAISE(ABORT, 'retired_archives 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS retired_archives_no_replace BEFORE INSERT ON retired_archives WHEN EXISTS (SELECT 1 FROM retired_archives WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'retired_archives 只增不改'); END;
`);
/** 部门清退时撤授予的留痕理由（grant_events.reason），测试和文档按这一句认 */
export const DEPT_RETIRE_REASON = '领域迁移收尾';
/** 部门清退存档、删掉的三张表；升级冒烟只放行这几张表消失，还要核对存档里有它们的行（scripts/upgrade-smoke.mjs） */
export const DEPT_RETIRED_TABLES = ['departments', 'department_members', 'dept_lead_grants'] as const;
/** 三张部门表眼下的全部行，排成存档的 payload。存档（2b）和删表前的核对（2c）用同一份写法，摘要才比得上 */
function deptArchivePayload(): { payload: string; counts: string; empty: boolean } {
  const rows: Record<string, unknown[]> = {};
  for (const t of DEPT_RETIRED_TABLES) rows[t] = tableColumns(t).length > 0 ? db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all() : [];
  return { payload: JSON.stringify(rows), counts: JSON.stringify(Object.fromEntries(DEPT_RETIRED_TABLES.map((t) => [t, rows[t].length]))), empty: DEPT_RETIRED_TABLES.every((t) => rows[t].length === 0) };
}
const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');
function deptArchive(now: number): void {
  const { payload, counts } = deptArchivePayload();
  db.prepare('INSERT INTO retired_archives (subject, archived_at, archived_by, row_counts, payload, payload_sha256) VALUES (?, ?, ?, ?, ?, ?)')
    .run('departments', now, 'system:migration', counts, payload, sha256Hex(payload));
}
/**
 * 部门清退（属主 2026-12-21「把部门迁成领域 分支确认退役，尽快清退」，docs/domains-step1.md 第六之二节）。部门都已迁成同名领域。
 * 老库里还有部门表、存档里还没有这一份就做一次，同一个写事务（migrateOnce，多个进程同时启动只有一个做）：
 *   1) departments、department_members、dept_lead_grants 三张表的全部行存进只读存档（subject = departments）；
 *   2) 没结束（草稿、待核、生效）的 dept: 范围授予一律撤销（不论角色），每条记一行留痕（理由「领域迁移收尾」，actor system:migration）。
 *      判定早已不认 dept: 授予（judgment.ts 的 scopesFor），这一步只是把库里的状态和规则对齐。
 * 三张表这一步原地留着（2b 上线时要能退回上一版的代码），紧接着下面 2c 那一步核对存档后删掉。
 * 部门负责人的提议（relation_proposals 的 dept-lead）不在这里动：提议服务按「部门已清退」把待确认的标成失效，照常留痕。
 */
migrateOnce(
  () => tableColumns('departments').length > 0 && !db.prepare("SELECT 1 FROM retired_archives WHERE subject = 'departments'").get(),
  () => {
    const now = Date.now();
    deptArchive(now);
    const open = db.prepare("SELECT id, status FROM grants WHERE status IN ('draft', 'pending', 'active') AND scope LIKE 'dept:%' ORDER BY id").all() as { id: number; status: string }[];
    const ev = db.prepare("INSERT INTO grant_events (grant_id, event, from_status, to_status, actor, actor_principal, reason, at) VALUES (?, 'revoke', ?, 'revoked', 'system:migration', NULL, ?, ?)");
    for (const g of open) {
      if (db.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ? AND status = ?").run(now, g.id, g.status).changes !== 1) throw new Error(`部门清退：授予 ${g.id} 的状态变了`);
      ev.run(g.id, g.status, DEPT_RETIRE_REASON, now);
    }
  },
);

/**
 * 部门清退 2c（docs/domains-step1.md 第六之二节）：三张部门表删掉。还有哪张在就做一次（同一个写事务，多个进程同时启动只有一个做）。
 * 删之前按存档的写法把三张表眼下的内容再排一遍、算摘要，和最新那份 subject = departments 的存档比：
 *   一样就直接删；不一样（没存过档，或者退回过上一版的代码又往表里写过）就先补存一份，再删。哪种情况都不丢行。
 *   已经存过档、三张表又都是空的（退回上一版的代码时它照自己的建表语句建回来的空表），没有东西可丢，直接删、不补存。
 * 升级冒烟只放行 DEPT_RETIRED_TABLES 这几张表消失，并核对最新一份存档里的行和基线库的一致。
 */
migrateOnce(
  () => DEPT_RETIRED_TABLES.some((t) => tableColumns(t).length > 0),
  () => {
    const last = db.prepare("SELECT payload_sha256 FROM retired_archives WHERE subject = 'departments' ORDER BY id DESC LIMIT 1").get() as { payload_sha256: string } | undefined;
    const now = deptArchivePayload();
    if (!last || (last.payload_sha256 !== sha256Hex(now.payload) && !now.empty)) deptArchive(Date.now());
    for (const t of [...DEPT_RETIRED_TABLES].reverse()) db.exec(`DROP TABLE IF EXISTS ${t}`);
  },
);

// 首次安装向导（角色预设 ②）：一次运行按形态生成一批草稿授予。授予本身照常在 grants 里（来源列只认 manual、migration，老库改不了），
//   「这条是向导建的」记在这两张表里，读的时候推出来源 wizard。属主一次放行这一批。时间由代码给（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS setup_wizard_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shape TEXT NOT NULL CHECK (shape IN ('small', 'standard')),
  created_by TEXT NOT NULL,
  created_by_principal TEXT,
  created_at INTEGER NOT NULL,
  approved_by TEXT,
  approved_at INTEGER
);
CREATE TABLE IF NOT EXISTS setup_wizard_grants (
  run_id INTEGER NOT NULL,
  grant_id INTEGER NOT NULL,
  PRIMARY KEY (run_id, grant_id)
);
CREATE INDEX IF NOT EXISTS idx_setup_wizard_grants_grant ON setup_wizard_grants (grant_id);
`);

// 关系的提议（规范 14「关系由谁说了算」）：会带来业务权限的关系——团队负责人、团队认领到领域——不是属主（或业务侧）做的，
//   只记成提议，确认之后才写进 team_leads / teams。提议期间关系不存在，不带来任何权限。
//   kind：team-lead（host、team、principal_id）、team-claim（host、team、department_id 存领域标识）、team-area-add；
//   dept-lead（部门负责人）随部门清退不再受理，旧记录留着可读（种类不从约束里删，老库不用重建表）。
//   状态只往前走：pending → approved / rejected。时间由代码给（毫秒）。
db.exec(`
CREATE TABLE IF NOT EXISTS relation_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('dept-lead', 'team-lead', 'team-claim', 'team-area-add')),
  department_id TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  team TEXT NOT NULL DEFAULT '',
  principal_id TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  proposed_by TEXT NOT NULL,
  proposed_by_principal TEXT,
  proposed_at INTEGER NOT NULL,
  decided_by TEXT,
  decided_by_principal TEXT,
  decided_at INTEGER,
  reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_relation_proposals_status ON relation_proposals (status, id);`);
{
  const propSql = () => (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'relation_proposals'").get() as { sql: string } | undefined)?.sql ?? '';
  const needsPropRebuild = () => { const s = propSql(); return !!s && (!s.includes("'team-area-add'") || !hasColumn('relation_proposals', 'payload')); };
  migrateOnce(needsPropRebuild, () => {
    const hasPayload = hasColumn('relation_proposals', 'payload');
    db.exec(`DROP INDEX IF EXISTS idx_relation_proposals_status;
      ALTER TABLE relation_proposals RENAME TO relation_proposals_before_1101;
      CREATE TABLE relation_proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('dept-lead', 'team-lead', 'team-claim', 'team-area-add')),
        department_id TEXT NOT NULL DEFAULT '',
        host TEXT NOT NULL DEFAULT '',
        team TEXT NOT NULL DEFAULT '',
        principal_id TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        proposed_by TEXT NOT NULL,
        proposed_by_principal TEXT,
        proposed_at INTEGER NOT NULL,
        decided_by TEXT,
        decided_by_principal TEXT,
        decided_at INTEGER,
        reason TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO relation_proposals (id, kind, department_id, host, team, principal_id, payload, status, proposed_by, proposed_by_principal, proposed_at, decided_by, decided_by_principal, decided_at, reason)
        SELECT id, kind, department_id, host, team, principal_id, ${hasPayload ? 'payload' : "''"}, status, proposed_by, proposed_by_principal, proposed_at, decided_by, decided_by_principal, decided_at, reason FROM relation_proposals_before_1101;
      DROP TABLE relation_proposals_before_1101;
      CREATE INDEX IF NOT EXISTS idx_relation_proposals_status ON relation_proposals (status, id);`);
  });
}
db.exec(`
-- 经验库（/knowledge）：从 ygl-trees 的 library 出口（同机 CLI）同步来的目录，只存列表要的几样，不存正文（正文按需取）。
--   kind：claim 依据、note 经验、skill 方法、check 检查。key 是给页面的不透明键（不露 ygl-trees 的 id）。
--   scope 照 ygl-trees 给的原样存（dept:<部门>、bench:<台>、*、restricted；没给是空串）；谁能看由路由按授予判，不在这里判。
CREATE TABLE IF NOT EXISTS knowledge_items (
  kind TEXT NOT NULL CHECK (kind IN ('claim', 'note', 'skill', 'check')),
  ygl_id TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  project TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created TEXT NOT NULL DEFAULT '',
  updated TEXT NOT NULL DEFAULT '',
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (kind, ygl_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_items_updated ON knowledge_items (updated, kind);
-- 每一类同步到哪了：增量的起点（拉到的最大 updated）、上次成功、上次全量对账、上次失败的原因（给管理员看，不给页面）
CREATE TABLE IF NOT EXISTS knowledge_sync (
  kind TEXT PRIMARY KEY,
  since TEXT NOT NULL DEFAULT '',
  last_ok_at INTEGER,
  last_full_at INTEGER,
  last_error TEXT NOT NULL DEFAULT ''
);
-- 经验库自己的几样设置：给页面的不透明键用的密钥（第一次用时随机生成，存下来，键才稳定）
CREATE TABLE IF NOT EXISTS knowledge_meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
-- 经验库第 2 步：拍板时「记成经验」，回写 ygl-trees 的 kb（kb add），市场只留指针和留痕，内容以 ygl-trees 为准。
--   answer_key：哪一次答复（来源、那一轮的键、谁答的；一次答复只记一条，幂等）；principal_id：拍板的人（给 decided_by_name 用）；
--   scope：dept:<部门> | restricted | *；title、body：要写的内容，写成以后清空 body；status：pending 待写（含重试）、written 写成、failed 放弃（参数被拒或重试到头）；
--   ygl_id：写成以后 ygl-trees 给的条目 id（内部用，不给页面）。时间都是毫秒，由代码给
CREATE TABLE IF NOT EXISTS knowledge_writes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  answer_key TEXT NOT NULL UNIQUE,
  principal_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'written', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  ygl_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  written_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_knowledge_writes_due ON knowledge_writes (status, next_at);
CREATE INDEX IF NOT EXISTS idx_knowledge_writes_ygl ON knowledge_writes (ygl_id);
-- 经验库的「项目 → 部门」对照：ygl-trees 给了项目、没给范围的条目（比如依据），按这里对到的部门当部门级；对不上的只给管理层。
--   改它等于改谁能看：只有管理层、属主改（拍板类，系统管理员不行），每次改记一行到 knowledge_project_dept_log。
CREATE TABLE IF NOT EXISTS knowledge_project_depts (
  project TEXT PRIMARY KEY,
  department_id TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_project_dept_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  old_department TEXT,
  new_department TEXT,
  actor TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- 每次改对照的留痕：只增不改，改、删、覆盖都拒绝
CREATE TRIGGER IF NOT EXISTS knowledge_project_dept_log_no_update BEFORE UPDATE ON knowledge_project_dept_log
  BEGIN SELECT RAISE(ABORT, 'knowledge_project_dept_log 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS knowledge_project_dept_log_no_delete BEFORE DELETE ON knowledge_project_dept_log
  BEGIN SELECT RAISE(ABORT, 'knowledge_project_dept_log 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS knowledge_project_dept_log_no_replace BEFORE INSERT ON knowledge_project_dept_log WHEN EXISTS (SELECT 1 FROM knowledge_project_dept_log WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'knowledge_project_dept_log 只增不改'); END;
-- 属主/本人在市场里的每一次选择留底（经验库「我的选择」，services/owner-choices.ts）：
--   收三处：会话页选择题（session-question）、智能体请定的带 todo 卡片（draft-todo）、关注答复卡（attention）。
--   id 为稳定编号（供下一片经验总结引用）；(principal, dedupe_key) 唯一，双击/重放/重复补录只留一条；留存期限暂不设上限。
--   时间一律由代码生成毫秒数；写入前统一过遮密钥。仅支持 SQLite 与 PostgreSQL 共认语法。
CREATE TABLE IF NOT EXISTS owner_choices (
  id TEXT PRIMARY KEY,
  principal TEXT NOT NULL CHECK (principal <> ''),
  dedupe_key TEXT NOT NULL CHECK (dedupe_key <> ''),
  source TEXT NOT NULL CHECK (source IN ('session-question', 'draft-todo', 'attention')),
  category TEXT NOT NULL CHECK (category <> ''),
  asker TEXT NOT NULL DEFAULT '',
  node TEXT NOT NULL DEFAULT '',
  session TEXT NOT NULL DEFAULT '',
  session_name TEXT NOT NULL DEFAULT '',
  harness TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL CHECK (question <> ''),
  detail TEXT NOT NULL DEFAULT '',
  options_json TEXT NOT NULL DEFAULT '[]',
  recommended TEXT NOT NULL DEFAULT '',
  advice TEXT NOT NULL DEFAULT '',
  selected_json TEXT NOT NULL DEFAULT '[]',
  custom_text TEXT NOT NULL DEFAULT '',
  choice_action TEXT NOT NULL CHECK (choice_action IN ('pick', 'custom', 'skip', 'drop', 'answer')),
  followed_rec INTEGER CHECK (followed_rec IS NULL OR followed_rec IN (0, 1)),
  delivered_status TEXT NOT NULL DEFAULT 'done',
  source_ref TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (principal, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_owner_choices_owner_at ON owner_choices (principal, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_owner_choices_owner_session ON owner_choices (principal, session, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_owner_choices_owner_asker_cat ON owner_choices (principal, asker, category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_owner_choices_dedupe ON owner_choices (dedupe_key);
-- 从属主的选择里总结出来的经验（services/owner-lessons.ts）：什么情况、怎么办、出自哪几次选择。
--   principal 是谁的选择；kind_key 是「动作＋碰什么＋取舍」去掉标点空格；use_as：do 照做，rank 只把推荐排到前面、仍由他本人点。
--   档位不另存，由服务端从几个时刻看：stopped_at 有值是停用（stopped_by 是推翻它的那次选择），formal_at 有值是正式，都没有是试用；removed_at 是他删掉的时刻。
CREATE TABLE IF NOT EXISTS owner_lessons (
  id TEXT PRIMARY KEY,
  principal TEXT NOT NULL CHECK (principal <> ''),
  applies TEXT NOT NULL CHECK (applies <> ''),
  advice TEXT NOT NULL CHECK (advice <> ''),
  action TEXT NOT NULL CHECK (action <> ''),
  touches TEXT NOT NULL CHECK (touches <> ''),
  tradeoff TEXT NOT NULL CHECK (tradeoff <> ''),
  kind_key TEXT NOT NULL CHECK (kind_key <> ''),
  use_as TEXT NOT NULL CHECK (use_as IN ('do', 'rank')),
  narrower_of TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL CHECK (author <> ''),
  created_at INTEGER NOT NULL,
  formal_at INTEGER,
  stopped_at INTEGER,
  stopped_by TEXT NOT NULL DEFAULT '',
  removed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_owner_lessons_owner_at ON owner_lessons (principal, created_at DESC, id DESC);
-- 一条经验和一次选择的关系：source 出处、same 后来判一致、different 判不一样。同一次选择对同一条只有一行，出处自然不会再算进一致。
--   matter 是哪件事（同一件事转了几个会话只算一次），quote 是凭哪一句：一定出自他选的那一项或者他写的字
CREATE TABLE IF NOT EXISTS owner_lesson_links (
  lesson_id TEXT NOT NULL REFERENCES owner_lessons (id),
  choice_id TEXT NOT NULL CHECK (choice_id <> ''),
  role TEXT NOT NULL CHECK (role IN ('source', 'same', 'different')),
  matter TEXT NOT NULL CHECK (matter <> ''),
  matter_key TEXT NOT NULL CHECK (matter_key <> ''),
  question_key TEXT NOT NULL CHECK (question_key <> ''),
  quote TEXT NOT NULL CHECK (quote <> ''),
  author TEXT NOT NULL CHECK (author <> ''),
  at INTEGER NOT NULL,
  PRIMARY KEY (lesson_id, choice_id)
);
CREATE INDEX IF NOT EXISTS idx_owner_lesson_links_choice ON owner_lesson_links (choice_id);
`);
// 阶段八 8d：待对接清单的「出现序号」。同一条外部身份绑定后又出现在清单里，是新的一轮待决；「关注」的记账按它分轮，
//   不靠时间（只到秒，同一秒里又出现就分不开）。每次新插入一行（主体服务是 upsert，只在真的新进清单时插入）取一个全局只增的号：
//   号来自一张 AUTOINCREMENT 表，删掉旧号不会回退。只加这一列和取号，清单本身的写法不变。
addColumnIfMissing('principal_pending', 'appearance INTEGER NOT NULL DEFAULT 0');
// 待对接清单的原因：unbound（认出来了，等价写法撞上已有的、对不到主体）；bound-to-non-person（这条外部身份绑在席位、节点这类非人主体上，
// 不能拿来登录，要先解绑那条外部身份）。加列用两边都认的 ALTER，已经有这一列时数据库报重复，照常往下走
try { db.exec("ALTER TABLE principal_pending ADD COLUMN reason TEXT NOT NULL DEFAULT 'unbound'"); } catch (e) {
  if (!/duplicate column|already exists/i.test(String((e as Error)?.message ?? e))) throw e;
}

db.exec(`
CREATE TABLE IF NOT EXISTS principal_pending_seq (id INTEGER PRIMARY KEY AUTOINCREMENT);
CREATE TRIGGER IF NOT EXISTS principal_pending_appearance AFTER INSERT ON principal_pending
  BEGIN
    INSERT INTO principal_pending_seq (id) VALUES (NULL);
    UPDATE principal_pending SET appearance = last_insert_rowid() WHERE provider = NEW.provider AND external_id = NEW.external_id;
    DELETE FROM principal_pending_seq WHERE id < last_insert_rowid();
  END;
`);
// #337: a durable monotonic generation invalidates stale Redis snapshots, including same-value writes.
{
  addColumnIfMissing('sop_runs', 'cache_revision INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('sop_run_closure_events', "actor TEXT NOT NULL DEFAULT ''"); // 谁作废的（页面上当场作废一条）；离线批次收口为空
  db.exec(`CREATE TRIGGER IF NOT EXISTS sop_runs_cache_revision AFTER UPDATE OF data, status ON sop_runs
    BEGIN UPDATE sop_runs SET cache_revision = OLD.cache_revision + 1 WHERE id = NEW.id; END;`);
  // #448: hot_pending=1 while Redis may hold an acknowledged write newer than SQLite. Any durable data write
  // (checkpoint, finish, upgrade, note) is built from the latest state, so it clears the flag.
  // Exception (#466): sop-run-access.ts save/finish write SQLite-only data; they are not routed yet and must join
  // runCheckpoints.serial + runLiveData before they are, or this trigger would clear the flag on stale data.
  addColumnIfMissing('sop_runs', 'hot_pending INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TRIGGER IF NOT EXISTS sop_runs_hot_pending_clear AFTER UPDATE OF data ON sop_runs WHEN NEW.hot_pending <> 0
    BEGIN UPDATE sop_runs SET hot_pending = 0 WHERE id = NEW.id; END;`);
}
// P0：sop_runs.upload_token（run-scoped 上传令牌·启动签发——总工 direct-c2b55f91）
try { addColumnIfMissing('sop_runs', "upload_token TEXT NOT NULL DEFAULT ''"); } catch { /* 列已在 */ }
// #437② run 文件记 sha256（上传时算）；引用已有文件的行记 ref_of=源文件 id（同一份存储，不另占上传配额）
try { addColumnIfMissing('sop_run_files', "sha256 TEXT NOT NULL DEFAULT ''"); addColumnIfMissing('sop_run_files', 'ref_of INTEGER NOT NULL DEFAULT 0'); } catch { /* 列已在 */ }
db.exec("CREATE INDEX IF NOT EXISTS idx_sop_run_files_sha ON sop_run_files(sha256) WHERE sha256 <> ''");
{
  addColumnIfMissing('workbenches', "auth_config TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing('workbenches', "cookie_set_id INTEGER NOT NULL DEFAULT 0");
  // One atomic, idempotent migration; do not publish a default-all credentialed row after a partial startup.
  // migrateOnce: re-checked inside BEGIN IMMEDIATE, so concurrent startups add the column and raise rows exactly once.
  const raised: number[] = [];
  migrateOnce(() => !hasColumn('workbenches', 'access'), () => {
    addColumnIfMissing('workbenches', "access TEXT NOT NULL DEFAULT 'all'");
    addColumnIfMissing('workbenches', "access_logins TEXT NOT NULL DEFAULT '[]'");
    const rows = db.prepare('SELECT id, url, auth_config, cookie_set_id FROM workbenches').all() as any[];
    const update = db.prepare("UPDATE workbenches SET access = 'admin' WHERE id = ?");
    for (const row of rows) if (!isInternalTarget(row.url) && isCredentialed(row)) { update.run(row.id); raised.push(row.id); }
  });
  if (raised.length) console.warn('[portal-access] credentialed external workbenches migrated to admin: '+raised.join(', '));
  addColumnIfMissing('workbenches', "access_logins TEXT NOT NULL DEFAULT '[]'");
}
{
  addColumnIfMissing('apps', "kind TEXT NOT NULL DEFAULT 'app'");
  addColumnIfMissing('apps', "code TEXT NOT NULL DEFAULT ''");
  // A2A 节点短 id（GH #17：随机生成持久化，禁 slug 推导——修订 3 防抢注）
  addColumnIfMissing('apps', "a2a_node8 TEXT NOT NULL DEFAULT ''");
}
{
  addColumnIfMissing('app_versions', "changelog TEXT NOT NULL DEFAULT ''");
}
// 答的那一刻条目写着什么（「我处理过的」显示它；以前答的空着，显示来源名）
addColumnIfMissing('attention_answers', "title TEXT NOT NULL DEFAULT ''");

/** 内置工作台类型种子：health 探测语义——expect_status 为 NULL 表示任意 HTTP 响应即在线 */
const seedTypes = [
  { key: 'web', name: '通用 Web 工作台', icon: '🌐', port: null, method: 'GET', path: '/', expect: null, desc: '任意 HTTP 响应即视为在线' },
  { key: 'openai-api', name: 'OpenAI 兼容 API', icon: '🤖', port: 8000, method: 'GET', path: '/v1/models', expect: null, desc: '兼容 OpenAI 接口的服务（401 也算存活）' },
  { key: 'ollama', name: 'Ollama 服务', icon: '🦙', port: 11434, method: 'GET', path: '/api/tags', expect: 200, desc: '本地模型服务' },
  { key: 'gradio', name: 'Gradio 应用', icon: '🎨', port: 7860, method: 'GET', path: '/config', expect: null, desc: 'Gradio WebUI 应用' },
  { key: 'streamlit', name: 'Streamlit 应用', icon: '📊', port: 8501, method: 'GET', path: '/_stcore/health', expect: 200, desc: 'Streamlit 数据应用' },
  { key: 'jupyter', name: 'Jupyter 服务', icon: '📓', port: 8888, method: 'GET', path: '/api', expect: null, desc: 'Jupyter Notebook / Lab' },
  { key: 'mcp-sse', name: 'MCP SSE 端点', icon: '🔌', port: 3000, method: 'GET', path: '/sse', expect: null, desc: 'MCP Server-Sent Events 端点' },
  { key: 'docs', name: '文档站', icon: '📚', port: null, method: 'GET', path: '/', expect: null, desc: '静态文档 / 知识库站点' },
  { key: 'market-app', name: '市场自产台', icon: '🧩', port: null, method: 'GET', path: '/', expect: null, desc: '市场内置静态托管（POST /api/apps 发布），服务存活即在线' },
];

const insType = db.prepare(
  `INSERT OR IGNORE INTO types (key, name, icon, default_port, health_method, health_path, expect_status, description)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
);
for (const t of seedTypes) {
  retryStartupWrite(() => insType.run(t.key, t.name, t.icon, t.port, t.method, t.path, t.expect, t.desc));
}

const defaultSettings: Record<string, string> = {
  health_interval_seconds: '0',
  health_timeout_ms: '5000',
  health_concurrency: '8',
};
const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(defaultSettings)) insSetting.run(k, v);

export function getSettings(): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export interface WorkbenchRow {
  id: number; name: string; url: string; type: string; icon: string; description: string;
  category: string; tags: string; enabled: number; health_path: string;
  last_status: string; last_checked_at: string; last_latency_ms: number | null;
  last_http_code: number | null; last_error: string; sort: number; auth_config: string;
  cookie_set_id?: number; access: string; access_logins: string;
  created_at: string; updated_at: string;
}

/** 凭据注入配置：bearer → Authorization: Bearer <value>；basic → value 为 user:pass，注入时编码 */
export interface AuthConfig {
  type: 'bearer' | 'basic';
  value: string;
}

export interface TypeRow {
  id: number; key: string; name: string; icon: string; default_port: number | null;
  health_method: string; health_path: string; expect_status: number | null;
  description: string; created_at: string;
}

/** 自产台（台生成器）：slug 唯一标识，active_version 指向当前生效快照；kind=app|sop，code=SOP 编号 */
export interface AppRow {
  id: number; slug: string; title: string; description: string; created_by: string;
  active_version: number; status: string; kind: string; code: string;
  source_repo: string; source_path: string;
  created_at: string; updated_at: string;
}

/** 自产台版本快照：文件树落在 DATA_DIR/apps/<slug>/v<version>/；changelog=SOP 每版必填变更记录 */
export interface AppVersionRow {
  id: number; app_id: number; version: number; file_count: number; total_bytes: number;
  created_by: string; changelog: string; source_commit: string; created_at: string;
}

/** SOP 执行实例（分层治理·持久层真源）：data=stepKey→value JSON；热态在 Redis（redis.ts） */
export interface SopRunRow {
  id: number; sop_slug: string; sop_version: number; status: string; started_by: string;
  data: string; cache_revision: number; hot_pending?: number; started_at: string; updated_at: string; finished_at: string;
}

export interface CockpitRow {
  id: number; name: string; description: string; layout_config: string;
  created_at: string; updated_at: string;
  /** 建立人的主体（可能是 null）；不进读应答 */
  created_by?: string | null;
}

/** 驾驶舱面板配置：workbenchId 指向 workbenches.id，x/y/w/h 为网格布局 */
export interface PanelConfig {
  i: string;
  workbenchId: number;
  /** 面板种类：默认工作台面板；'tasks' = 统一待办卡（omni-inbox，workbenchId=0 占位）；'bench-view' = 视图面板 */
  kind?: 'tasks' | 'bench-view';
  /** 视图面板（kind='bench-view'，workbenchId=0 占位）：引用哪个视图台的哪份视图、放在哪一页、排第几 */
  bench?: string; view?: string; tab?: 'board' | 'detail'; order?: number;
  x: number; y: number; w: number; h: number;
}

export function rowToCockpit(r: CockpitRow) {
  let panels: PanelConfig[] = [];
  try { panels = JSON.parse(r.layout_config || '[]'); } catch { panels = []; }
  return { ...r, panels };
}

export function rowToWorkbench(r: WorkbenchRow) {
  let tags: string[] = [];
  try { tags = JSON.parse(r.tags || '[]'); } catch { tags = []; }
  let auth: AuthConfig | null = null;
  try { const a = JSON.parse(r.auth_config || 'null'); if (a && (a.type === 'bearer' || a.type === 'basic') && typeof a.value === 'string') auth = a; } catch { auth = null; }
  const { auth_config: _ac, ...rest } = r;
  let access_logins: string[] = [];
  try { const value = JSON.parse(r.access_logins || '[]'); if (Array.isArray(value)) access_logins = value.filter(v => typeof v === 'string'); } catch { /* invalid stored list denies everyone except administrators */ }
  return { ...rest, enabled: !!r.enabled, tags, auth, access_logins };
}
// ---------- 视图台的登记（数据视图，docs/data-views.md 第二节）----------
// 主库里只有登记：有这个台、叫什么、谁在什么时候建的。台里的数据都在台自己的库里（见下面「台库」）。
// 登记过的台才有库：没登记的标识一律 404，不会因为有人问一句就建出一个库文件。
db.exec(`CREATE TABLE IF NOT EXISTS bench_views (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`);
// 台绑到哪个部门（必要时细到这个部门下的一个团队）。空串是没绑：只有管理层进得来。
// 谁能读写一个绑了部门的台，看的是「已放行的、范围是这个部门的授予」（judgment.ts 的 scopedVerdict），不看部门成员表。
try {
  for (const c of ['department_id', 'team_host', 'team']) addColumnIfMissing('bench_views', `${c} TEXT NOT NULL DEFAULT ''`);
} catch (e) { console.error(`[db] bench_views 加绑定列失败：${(e as Error).message}`); throw e; }
// 台对应市场登记的哪个台（workbenches.id）：一个登记的台最多对应一个视图台，反过来也一样。对应关系只记在这里（真来源只有这一份）；
// 登记的台删了，读的时候按没有对应处理（不跟着删这一列）
try {
  addColumnIfMissing('bench_views', 'workbench_id INTEGER');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_bench_views_workbench ON bench_views (workbench_id) WHERE workbench_id IS NOT NULL');
} catch (e) { console.error(`[db] bench_views 加对应台号列失败：${(e as Error).message}`); throw e; }
db.exec(`CREATE TABLE IF NOT EXISTS bench_bind_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,
  action TEXT NOT NULL,
  before TEXT NOT NULL DEFAULT '',
  after TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bench_bind_audit_slug ON bench_bind_audit (slug, id);`);
// 数据视图的 MCP 工具授予（docs/data-views.md 第十节 3b）：按「会话 × 台 × 工具」记，不放进会话的 grants——
// 那一份由系统管理员改写，而台里是业务数据。申请由会话提、台的管理层批；留痕记谁批的、哪个台。
db.exec(`CREATE TABLE IF NOT EXISTS bench_mcp_grants (
  session_id INTEGER NOT NULL,
  bench TEXT NOT NULL,
  tool TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  request_id INTEGER,
  PRIMARY KEY (session_id, bench, tool)
);
CREATE INDEX IF NOT EXISTS idx_bench_mcp_grants_bench ON bench_mcp_grants (bench, session_id);
CREATE TABLE IF NOT EXISTS bench_mcp_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL,
  bench TEXT NOT NULL,
  tools TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bench_mcp_requests_bench ON bench_mcp_requests (bench, id);
CREATE INDEX IF NOT EXISTS idx_bench_mcp_requests_session ON bench_mcp_requests (session_id, created_at);
CREATE TABLE IF NOT EXISTS bench_mcp_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bench TEXT NOT NULL,
  session_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  tools TEXT NOT NULL DEFAULT '[]',
  actor TEXT NOT NULL,
  request_id INTEGER,
  note TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bench_mcp_audit_bench ON bench_mcp_audit (bench, id);
CREATE TABLE IF NOT EXISTS bench_image_ingests (
  sha256 TEXT PRIMARY KEY,
  relative_path TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bench TEXT NOT NULL,
  actor TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('pending', 'confirmed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bench_image_ingest_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bench TEXT NOT NULL,
  session_id INTEGER,
  actor TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  relative_path TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL,
  duplicate INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bench_image_ingest_log_bench_at ON bench_image_ingest_log (bench, at);`);

// 主库鉴权状态变动和围栏推进在同一个事务。跨库提交只写台库。
db.exec(`CREATE TABLE IF NOT EXISTS bench_storage_fence (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
  INSERT INTO bench_storage_fence (id, revision) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
  CREATE TABLE IF NOT EXISTS bench_storage_identities (slug TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE);
  INSERT INTO bench_storage_identities (slug, identity) SELECT slug, lower(hex(randomblob(16))) FROM bench_views WHERE 1 = 1 ON CONFLICT (slug) DO NOTHING;
  CREATE TRIGGER IF NOT EXISTS bench_storage_identity_insert AFTER INSERT ON bench_views
  BEGIN INSERT INTO bench_storage_identities (slug, identity) VALUES (NEW.slug, lower(hex(randomblob(16)))); END;
  CREATE TRIGGER IF NOT EXISTS bench_storage_identity_delete AFTER DELETE ON bench_views
  BEGIN DELETE FROM bench_storage_identities WHERE slug = OLD.slug; END;
  CREATE TRIGGER IF NOT EXISTS bench_report_meta_delete AFTER DELETE ON bench_views
  BEGIN DELETE FROM bench_report_archives WHERE bench = OLD.slug; DELETE FROM bench_report_subject_names WHERE bench = OLD.slug; END`);
for (const table of ['bench_views', 'workbenches', 'principals', 'principal_identities', 'grants', 'custom_roles', 'areas', 'report_dimensions',
  'report_templates', 'bench_mcp_grants', 'area_access_requests', 'teams', 'team_areas', 'seat_assignments', 'team_leads', 'mcp_sessions', 'market_sessions',
  'a2a_peers', 'a2a_roster_nodes', 'a2a_roster_node_seats']) {
  for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
    const event = table === 'mcp_sessions' && operation === 'UPDATE' ? 'UPDATE OF revoked_at, responsible_principal, grants' : operation;
    db.exec(`CREATE TRIGGER IF NOT EXISTS fence_${table}_${operation.toLowerCase()} AFTER ${event} ON ${table}
      BEGIN UPDATE bench_storage_fence SET revision = revision + 1 WHERE id = 1; END`);
  }
}


// ---------- 只增表的触发器：启动自检（market.db.append-only-guarded）----------
// 只增表（留痕）在库这一层防改、防删、防覆盖的触发器名单（第一批 #975，加上原来就有的授予、事项、领域、报告几张；第二批 #976；以后加的表接着往这里写）。启动自检逐条核对它们都在，
//   再在一个回滚掉的保存点里真试一次「同一个 id 覆盖式插入」事件日志，必须被拒。不过就拒绝启动（startup-security-self-probe.ts）
export const APPEND_ONLY_TRIGGERS: readonly string[] = [
  'task_events_no_update', 'task_events_no_delete', 'task_events_no_replace',
  'wbe_log_no_update', 'wbe_log_no_delete', 'wbe_log_no_replace',
  'custom_role_events_no_update', 'custom_role_events_no_delete', 'custom_role_events_no_replace',
  'team_events_no_update', 'team_events_no_delete', 'team_events_no_replace',
  'knowledge_project_dept_log_no_update', 'knowledge_project_dept_log_no_delete', 'knowledge_project_dept_log_no_replace',
  'retired_archives_no_update', 'retired_archives_no_delete', 'retired_archives_no_replace',
  'grant_events_no_update', 'grant_events_no_delete', 'grant_events_no_replace',
  'work_item_log_no_update', 'work_item_log_no_delete', 'work_item_log_no_replace',
  'area_events_no_update', 'area_events_no_delete', 'area_events_no_replace',
  'area_specs_no_update', 'area_specs_no_delete', 'area_specs_no_replace',
  'report_templates_no_update', 'report_templates_no_delete', 'report_templates_no_replace',
  'report_template_reviews_no_update', 'report_template_reviews_no_delete', 'report_template_reviews_no_replace',
  'report_dimension_events_no_update', 'report_dimension_events_no_delete', 'report_dimension_events_no_replace',
  'report_template_owner_exemptions_no_update', 'report_template_owner_exemptions_no_delete', 'report_template_owner_exemptions_no_replace',
  // 第二批（#976 裁定）
  'bench_bind_audit_no_update', 'bench_bind_audit_no_delete', 'bench_bind_audit_no_replace',
  'bench_mcp_audit_no_update', 'bench_mcp_audit_no_delete', 'bench_mcp_audit_no_replace',
  'mcp_grant_audit_no_update', 'mcp_grant_audit_no_delete', 'mcp_grant_audit_no_replace',
  'sop_run_file_audit_no_update', 'sop_run_file_audit_no_delete', 'sop_run_file_audit_no_replace',
  'sop_run_upgrade_audit_no_update', 'sop_run_upgrade_audit_no_delete', 'sop_run_upgrade_audit_no_replace',
  'sop_run_closure_batches_no_update', 'sop_run_closure_batches_no_delete', 'sop_run_closure_batches_no_replace',
  'sop_run_closure_events_no_update', 'sop_run_closure_events_no_delete', 'sop_run_closure_events_no_replace',
  'workbench_var_audit_no_update', 'workbench_var_audit_no_delete', 'workbench_var_audit_no_replace',
  'a2a_roster_changes_no_update', 'a2a_roster_changes_no_delete', 'a2a_roster_changes_no_replace',
  'task_center_events_no_update', 'task_center_events_no_delete', 'task_center_events_no_replace',
  'mcp_calls_no_update', 'mcp_calls_no_replace', 'a2a_seat_token_log_no_update', 'a2a_seat_token_log_no_replace',
  'wbe_events_no_delete', 'wbe_events_no_update', 'wbe_events_no_replace', 'login_events_seen_no_update',
  'attention_answers_done_fixed', 'attention_answers_done_kept',
  'a2a_inbound_receipts_no_update', 'a2a_inbound_receipts_no_delete',
  'a2a_rosters_frozen_insert', 'a2a_rosters_frozen_update', 'a2a_rosters_frozen_delete',
  'a2a_roster_seats_frozen_insert', 'a2a_roster_seats_frozen_update', 'a2a_roster_seats_frozen_delete',
  'work_item_requests_no_update', 'work_item_requests_no_delete', 'work_item_requests_no_replace',
  'work_item_closure_batches_no_update', 'work_item_closure_batches_no_delete', 'work_item_closure_batches_no_replace',
  // 可以改的主表上的守护：授予不删、不能用同一个 id 覆盖（统筹定，#979 验收提出）
  'grants_no_delete', 'grants_no_replace',
  // 同一类、第一批之前就有的：事项、领域、报告维度不删、不能用同一个 id 覆盖（#980 验收核对时发现漏在名单外）
  'work_items_no_delete', 'work_items_no_replace',
  'areas_no_delete', 'areas_no_replace',
  'report_dimensions_no_delete', 'report_dimensions_no_replace',
  'report_governance_no_replace',
  'report_governance_audit_no_update',
  'report_governance_audit_no_replace',
  'wi_verify_manifests_no_update', 'wi_verify_manifests_no_delete', 'wi_verify_manifests_no_replace',
  'wi_verify_benches_no_update', 'wi_verify_benches_no_delete', 'wi_verify_benches_no_replace',
  'report_governance_no_delete', 'report_governance_transition',
  'person_delegations_no_delete', 'person_delegations_no_replace',
  'person_delegation_events_no_update', 'person_delegation_events_no_delete', 'person_delegation_events_no_replace',
  // 有条件放行更新的守护：键和行号建好不改
  'work_items_no_rekey', 'areas_no_rekey', 'report_dimensions_fixed', 'attention_answers_no_rekey', 'person_delegations_frozen',
];
/** 这几条更新守护的条件里要比行号：名字在、定义还是旧的，等于没守住 */
const ROWID_FIXED_TRIGGERS: readonly string[] = ['work_items_no_rekey', 'areas_no_rekey', 'report_dimensions_fixed', 'attention_answers_no_rekey', 'person_delegations_frozen'];
/** 这几条的定义里要有行号比较（#1381）：名字在、定义还是旧的，等于没守住 */
const ROWID_GUARDED_TRIGGERS: readonly string[] = [
  'work_items_no_replace', 'work_item_requests_no_replace', 'work_item_closure_batches_no_replace', 'sop_run_closure_batches_no_replace',
  'areas_no_replace', 'area_specs_no_replace',
  'report_dimensions_no_replace', 'report_templates_no_replace', 'report_template_reviews_no_replace', 'report_template_owner_exemptions_no_replace',
  'wi_verify_manifests_no_replace',
  'person_delegations_no_replace',
];
/**
 * 启动自检用（market.db.append-only-guarded）。理由只给代号，不带库里的内容。判断都按 SQLite 的错误码（errcode），不看报错的文字。
 *   名单里的触发器都在：缺一条就不通过（拒绝启动）。db.ts 每次启动都会补建，正常上线不会缺；缺了说明库被手工动过、或者建触发器那一步没走完。
 *   再真试一次：在一个保存点里往事件日志写一行合成的，用同一个 id 覆盖式插入，必须被触发器拒（errcode 1811，SQLITE_CONSTRAINT_TRIGGER；
 *     同名但不拦的触发器靠这一步抓）。覆盖真的成功了才算不通过。
 *     保存点最后整个回滚：那一行、自增号都不留，事件日志的「写了一行」通知也不发（这里直接写库，不经 workbench-events 的 log()）。
 *     回滚到保存点、释放保存点分两句；哪一句失败都整个回滚（ROLLBACK），不让事务一直开着。
 *     同一个进程里这一段是同步的、中间没有 await，别的代码插不进来；别的进程正写着时最多等 DB_BUSY_TIMEOUT_MS。
 *   这一步没法做、不说明防线有问题的，记 warn、照常启动，理由写明是哪种：开保存点或写那一行失败——库忙（5、6）、只读（8）、盘满（13），
 *     连接已经在一个事务里（整个回滚会连带别人的写）；覆盖被触发器以外的原因拒了
 *   conn：缺省是主库；测试传别的连接（只读的、限了页数的）来造只读、盘满
 */
type SelfCheckDb = Pick<DatabaseSync, 'prepare' | 'exec' | 'isTransaction'>;
export function appendOnlySelfCheck(conn: SelfCheckDb = db): { ok: boolean; reason: string | null; warn?: boolean } {
  const kind = (e: unknown): string => {
    const c = Number((e as { errcode?: unknown } | null)?.errcode) & 0xff;
    return c === 5 || c === 6 ? 'busy' : c === 8 ? 'readonly' : c === 13 ? 'full' : 'error';
  };
  let have: Set<string>;
  try { have = auditTriggerNames(conn); }
  catch { return { ok: false, reason: 'error' }; }
  const missing = APPEND_ONLY_TRIGGERS.filter((n) => !have.has(n));
  if (missing.length) return { ok: false, reason: `missing:${missing.join(',')}` };
  let stale: string[];
  try {
    const sqlOf = (n: string) => String(conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(n)?.sql ?? '');
    stale = [
      ...ROWID_GUARDED_TRIGGERS.filter((n) => !/\browid = NEW\.rowid\b/.test(sqlOf(n))),
      ...ROWID_FIXED_TRIGGERS.filter((n) => !/\bNEW\.rowid IS NOT OLD\.rowid\b/.test(sqlOf(n))),
      ...['report_governance_transition'].filter((n) => !/\bp\.operation_id = NEW\.operation_id\b/.test(sqlOf(n))),
    ];
  } catch { return { ok: false, reason: 'error' }; }
  if (stale.length) return { ok: false, reason: `stale:${stale.join(',')}` };
  if (conn.isTransaction) return { ok: true, warn: true, reason: 'write-test-skipped:in-transaction' };
  const SP = 'wm_append_only_self_check';
  try { conn.exec(`SAVEPOINT ${SP}`); } catch (e) { return { ok: true, warn: true, reason: `write-test-skipped:${kind(e)}` }; }
  try {
    const at = new Date().toISOString();
    let id: number;
    try {
      id = Number(conn.prepare('INSERT INTO workbench_event_log (event_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?) RETURNING id')
        .get('wbe-selfprobe00000000', 'self-probe', 'self-probe', '{}', at)?.id);
    } catch (e) { return { ok: true, warn: true, reason: `write-test-skipped:${kind(e)}` }; }
    try { conn.prepare('INSERT OR REPLACE INTO workbench_event_log (id, event_id, actor, action, detail, at) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'wbe-selfprobe00000000', 'self-probe-b', 'self-probe', '{}', at); }
    catch (e) { return Number((e as { errcode?: unknown } | null)?.errcode) === 1811 ? { ok: true, reason: null } : { ok: true, warn: true, reason: `write-test-inconclusive:${kind(e)}` }; }
    return { ok: false, reason: 'replace-accepted' };
  } finally {
    let undone = false;
    try { conn.exec(`ROLLBACK TO ${SP}`); undone = true; } catch { /* 下面整个回滚 */ }
    if (undone) { try { conn.exec(`RELEASE ${SP}`); } catch { undone = false; } }
    if (!undone || conn.isTransaction) { try { conn.exec('ROLLBACK'); } catch { /* 没有开着的事务了 */ } }
  }
}

// ---------- 只增表、留痕表的触发器（第二批，#976 裁定）----------
// 改、删、用同一个键覆盖式插入（OR REPLACE）在库这一层拦下；第一批（事件日志、task_events 等五张）跟各自的表放在一起。
// 覆盖式插入删旧行时不触发 DELETE 触发器（除非开了 recursive_triggers），所以「键已存在的插入一律拦下」要单独一条，
//   键是表上全部的唯一键（主键；workbench_events 还有 event_id）。不给主键的正常插入 NEW.id 对不上任何已有行，照常写入。
//   审计、变更记录：bench_bind_audit、bench_mcp_audit、mcp_grant_audit、sop_run_file_audit、sop_run_upgrade_audit、
//     workbench_var_audit、a2a_roster_changes、task_center_events——改、删、覆盖都拦
//   mcp_calls：调用审计，拦改和覆盖；删照旧，留给以后按时间清理
//   workbench_events：事件发出去就不变（投递状态在 workbench_event_deliveries），不删（原有）、不改、不覆盖（按 id 和 event_id）
//   a2a_seat_token_log：保留期内只增（按时间清旧在 seat-tokens.ts），拦改和覆盖，删照旧
//   login_events_seen：登录事件去重表，拦改；不拦覆盖——它靠「已存在就跳过」的插入（OR IGNORE）去重，按键拦下的触发器会把去重变成报错
//   a2a_inbound_receipts：入站回执的去重表，拦改和删；不拦覆盖——它靠「已存在就跳过」的插入去重
//   a2a_rosters、a2a_roster_seats：冻结的旧名册（升级时复制进新表一次以后不再读写），新增、改、删都拦
//   work_item_requests：安排一件事的幂等记账（先查再写的普通插入，同一事务里），改、删、覆盖都拦（按主键 requester、idem_key）
//   attention_answers：答复账加占位锁。待办行（pending）照常改成办完、出错时删掉；办完的那一行（done）不许改、不许删；键和行号建好不改。
//     同样不拦覆盖（抢占靠「已存在就跳过」的插入）
// task_center_events、workbench_events 的建表原样从 task-center.ts、workbench-events.ts 搬来（和这里的触发器放在一起，多进程启动的测试也覆盖得到）
db.exec(`
CREATE TABLE IF NOT EXISTS task_center_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (datetime('now')), actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workbench_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('task-center','app-data')),
  workbench TEXT NOT NULL,
  item TEXT NOT NULL,
  context_id TEXT NOT NULL,
  submitter_kind TEXT NOT NULL CHECK (submitter_kind IN ('human','agent','unverified')),
  submitter TEXT NOT NULL DEFAULT '',
  form_version INTEGER,
  data_sha256 TEXT NOT NULL,
  dispatch INTEGER NOT NULL,
  routed TEXT NOT NULL CHECK (routed IN ('target','default','unrouted')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TRIGGER IF NOT EXISTS wbe_events_no_delete BEFORE DELETE ON workbench_events BEGIN SELECT RAISE(ABORT,'workbench events are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS bench_bind_audit_no_update BEFORE UPDATE ON bench_bind_audit BEGIN SELECT RAISE(ABORT, 'bench_bind_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS bench_bind_audit_no_delete BEFORE DELETE ON bench_bind_audit BEGIN SELECT RAISE(ABORT, 'bench_bind_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS bench_bind_audit_no_replace BEFORE INSERT ON bench_bind_audit WHEN EXISTS (SELECT 1 FROM bench_bind_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'bench_bind_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS bench_mcp_audit_no_update BEFORE UPDATE ON bench_mcp_audit BEGIN SELECT RAISE(ABORT, 'bench_mcp_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS bench_mcp_audit_no_delete BEFORE DELETE ON bench_mcp_audit BEGIN SELECT RAISE(ABORT, 'bench_mcp_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS bench_mcp_audit_no_replace BEFORE INSERT ON bench_mcp_audit WHEN EXISTS (SELECT 1 FROM bench_mcp_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'bench_mcp_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS mcp_grant_audit_no_update BEFORE UPDATE ON mcp_grant_audit BEGIN SELECT RAISE(ABORT, 'mcp_grant_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS mcp_grant_audit_no_delete BEFORE DELETE ON mcp_grant_audit BEGIN SELECT RAISE(ABORT, 'mcp_grant_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS mcp_grant_audit_no_replace BEFORE INSERT ON mcp_grant_audit WHEN EXISTS (SELECT 1 FROM mcp_grant_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mcp_grant_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_file_audit_no_update BEFORE UPDATE ON sop_run_file_audit BEGIN SELECT RAISE(ABORT, 'sop_run_file_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_file_audit_no_delete BEFORE DELETE ON sop_run_file_audit BEGIN SELECT RAISE(ABORT, 'sop_run_file_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_file_audit_no_replace BEFORE INSERT ON sop_run_file_audit WHEN EXISTS (SELECT 1 FROM sop_run_file_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'sop_run_file_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_upgrade_audit_no_update BEFORE UPDATE ON sop_run_upgrade_audit BEGIN SELECT RAISE(ABORT, 'sop_run_upgrade_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_upgrade_audit_no_delete BEFORE DELETE ON sop_run_upgrade_audit BEGIN SELECT RAISE(ABORT, 'sop_run_upgrade_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS sop_run_upgrade_audit_no_replace BEFORE INSERT ON sop_run_upgrade_audit WHEN EXISTS (SELECT 1 FROM sop_run_upgrade_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'sop_run_upgrade_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS workbench_var_audit_no_update BEFORE UPDATE ON workbench_var_audit BEGIN SELECT RAISE(ABORT, 'workbench_var_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS workbench_var_audit_no_delete BEFORE DELETE ON workbench_var_audit BEGIN SELECT RAISE(ABORT, 'workbench_var_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS workbench_var_audit_no_replace BEFORE INSERT ON workbench_var_audit WHEN EXISTS (SELECT 1 FROM workbench_var_audit WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'workbench_var_audit 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_roster_changes_no_update BEFORE UPDATE ON a2a_roster_changes BEGIN SELECT RAISE(ABORT, 'a2a_roster_changes 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_roster_changes_no_delete BEFORE DELETE ON a2a_roster_changes BEGIN SELECT RAISE(ABORT, 'a2a_roster_changes 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_roster_changes_no_replace BEFORE INSERT ON a2a_roster_changes WHEN EXISTS (SELECT 1 FROM a2a_roster_changes WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'a2a_roster_changes 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS task_center_events_no_update BEFORE UPDATE ON task_center_events BEGIN SELECT RAISE(ABORT, 'task_center_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS task_center_events_no_delete BEFORE DELETE ON task_center_events BEGIN SELECT RAISE(ABORT, 'task_center_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS task_center_events_no_replace BEFORE INSERT ON task_center_events WHEN EXISTS (SELECT 1 FROM task_center_events WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'task_center_events 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS mcp_calls_no_update BEFORE UPDATE ON mcp_calls BEGIN SELECT RAISE(ABORT, 'mcp_calls 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS mcp_calls_no_replace BEFORE INSERT ON mcp_calls WHEN EXISTS (SELECT 1 FROM mcp_calls WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'mcp_calls 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_seat_token_log_no_update BEFORE UPDATE ON a2a_seat_token_log BEGIN SELECT RAISE(ABORT, 'a2a_seat_token_log 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_seat_token_log_no_replace BEFORE INSERT ON a2a_seat_token_log WHEN EXISTS (SELECT 1 FROM a2a_seat_token_log WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'a2a_seat_token_log 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS wbe_events_no_update BEFORE UPDATE ON workbench_events BEGIN SELECT RAISE(ABORT,'workbench events are never changed'); END;
CREATE TRIGGER IF NOT EXISTS wbe_events_no_replace BEFORE INSERT ON workbench_events
  WHEN EXISTS (SELECT 1 FROM workbench_events WHERE id = NEW.id) OR EXISTS (SELECT 1 FROM workbench_events WHERE event_id = NEW.event_id)
  BEGIN SELECT RAISE(ABORT,'workbench events are never changed'); END;
CREATE TRIGGER IF NOT EXISTS a2a_inbound_receipts_no_update BEFORE UPDATE ON a2a_inbound_receipts BEGIN SELECT RAISE(ABORT, 'a2a_inbound_receipts 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_inbound_receipts_no_delete BEFORE DELETE ON a2a_inbound_receipts BEGIN SELECT RAISE(ABORT, 'a2a_inbound_receipts 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS a2a_rosters_frozen_insert BEFORE INSERT ON a2a_rosters BEGIN SELECT RAISE(ABORT, 'a2a_rosters 已冻结'); END;
CREATE TRIGGER IF NOT EXISTS a2a_rosters_frozen_update BEFORE UPDATE ON a2a_rosters BEGIN SELECT RAISE(ABORT, 'a2a_rosters 已冻结'); END;
CREATE TRIGGER IF NOT EXISTS a2a_rosters_frozen_delete BEFORE DELETE ON a2a_rosters BEGIN SELECT RAISE(ABORT, 'a2a_rosters 已冻结'); END;
CREATE TRIGGER IF NOT EXISTS a2a_roster_seats_frozen_insert BEFORE INSERT ON a2a_roster_seats BEGIN SELECT RAISE(ABORT, 'a2a_roster_seats 已冻结'); END;
CREATE TRIGGER IF NOT EXISTS a2a_roster_seats_frozen_update BEFORE UPDATE ON a2a_roster_seats BEGIN SELECT RAISE(ABORT, 'a2a_roster_seats 已冻结'); END;
CREATE TRIGGER IF NOT EXISTS a2a_roster_seats_frozen_delete BEFORE DELETE ON a2a_roster_seats BEGIN SELECT RAISE(ABORT, 'a2a_roster_seats 已冻结'); END;
CREATE TRIGGER IF NOT EXISTS work_item_requests_no_update BEFORE UPDATE ON work_item_requests BEGIN SELECT RAISE(ABORT, 'work_item_requests 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS work_item_requests_no_delete BEFORE DELETE ON work_item_requests BEGIN SELECT RAISE(ABORT, 'work_item_requests 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS login_events_seen_no_update BEFORE UPDATE ON login_events_seen BEGIN SELECT RAISE(ABORT, 'login_events_seen 只增不改'); END;
CREATE TRIGGER IF NOT EXISTS attention_answers_done_fixed BEFORE UPDATE ON attention_answers WHEN OLD.state = 'done'
  BEGIN SELECT RAISE(ABORT, 'attention_answers 办完的那一行不改'); END;
CREATE TRIGGER IF NOT EXISTS attention_answers_done_kept BEFORE DELETE ON attention_answers WHEN OLD.state = 'done'
  BEGIN SELECT RAISE(ABORT, 'attention_answers 办完的那一行不删'); END;
`);
ensureFixedKeys('attention_answers_no_rekey', 'attention_answers', ['source', 'source_id'], 'attention_answers 的键建好不改');
ensureOwnKeyNoReplace('work_item_requests', 'requester = NEW.requester AND idem_key = NEW.idem_key', 'work_item_requests 只增不改');

// ---------- 台库（数据视图，docs/data-views.md）----------
// 每个视图台一份自己的库，和上面的主库分开。表结构照约定登记在这里；语句由 services/bench-store.ts 在台自己的库上执行，不在主库上跑。
// 只用两种库都认的写法；随库不同的只有类型名和自增主键，收在下面两个小函数里。时间一律由调用方给（毫秒整数），不在语句里取。
/**
 * 台库固定表的结构版本（比这份代码新的台库不打开）。
 * bs_vars（工作台的常量、变量，docs/data-views.md 第十三节第 5 条第 5 步）是附加的表，不升版本：开库不建它；
 * 第一次写常量、变量（只有 WM_VARS_STORE 是 shadow、bench 时才会写）才建。旧代码只认识第 1 版的表、不碰多出来的表，
 * 所以 main 档下台库和原来逐字一样，切过 shadow、bench 以后回退到旧代码也照样能开
 */
/** 第 3 版（#1287）：bs_dataset_catalog 加 description（数据集说明）。旧行默认空串，不改存量。 */
export const BENCH_STORE_SCHEMA_VERSION = 3;
export type BenchDialect = 'sqlite' | 'postgres';
export type BenchColumnType = 'text' | 'integer' | 'decimal' | 'date' | 'datetime' | 'boolean' | 'image';

const benchAutoId = (d: BenchDialect) => (d === 'sqlite' ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY');
/** 数据集的列在库里用什么类型存：日期和时间存成规范化的文本（可排序、两种库一样），布尔存 0/1 */
function benchSqlType(d: BenchDialect, t: BenchColumnType): string {
  if (t === 'integer') return d === 'sqlite' ? 'INTEGER' : 'BIGINT';
  if (t === 'decimal') return d === 'sqlite' ? 'REAL' : 'DOUBLE PRECISION';
  if (t === 'boolean') return d === 'sqlite' ? 'INTEGER' : 'SMALLINT';
  return 'TEXT';
}

/**
 * 台库里固定的几张表（第 1 版）。数据集自己的表按列定义另建，模板见 benchSqlKit。
 *
 * #994 路线 A：其中六张表**按条数/版本数清旧**（bs_writes、bs_changes、bs_dataset_versions、bs_view_versions、
 * bs_snapshots、bs_snapshot_rows），所以它们**不能加 no_delete 触发器**——加了等于把清旧打死。每张表的
 * 「谁何时删 / 允许的删 / 哪些列不许改 / 审计 / 换库后落点」见 docs/data-views.md 第十四节；只读核账在
 * scripts/bench-table-guard-audit.mjs（锁「六表无 no_delete、报告族四表三条守护都在」，路线 B 以该节口径为准）。
 */
function benchStoreSchema(d: BenchDialect): string[] {
  const big = d === 'sqlite' ? 'INTEGER' : 'BIGINT';
  return [
    `CREATE TABLE IF NOT EXISTS bs_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bs_datasets (
      name TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL, columns TEXT NOT NULL, key_cols TEXT NOT NULL,
      row_count INTEGER NOT NULL, data_bytes ${big} NOT NULL, created_at ${big} NOT NULL, updated_at ${big} NOT NULL, updated_by TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bs_dataset_versions (
      dataset TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, columns TEXT NOT NULL, key_cols TEXT NOT NULL,
      author TEXT NOT NULL, note TEXT NOT NULL, at ${big} NOT NULL, PRIMARY KEY (dataset, version))`,
    `CREATE TABLE IF NOT EXISTS bs_view_versions (
      version INTEGER PRIMARY KEY, content TEXT NOT NULL, sha256 TEXT NOT NULL, author TEXT NOT NULL, note TEXT NOT NULL, at ${big} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bs_snapshots (
      id ${benchAutoId(d)}, dataset TEXT NOT NULL, dataset_version INTEGER NOT NULL, reason TEXT NOT NULL,
      row_count INTEGER NOT NULL, content TEXT NOT NULL, content_sha256 TEXT NOT NULL, author TEXT NOT NULL, at ${big} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bs_writes (
      id ${benchAutoId(d)}, dataset TEXT NOT NULL, op TEXT NOT NULL, idem_key TEXT UNIQUE, body_sha256 TEXT NOT NULL,
      row_count INTEGER NOT NULL, actor TEXT NOT NULL, at ${big} NOT NULL, result TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS bs_changes (
      id ${benchAutoId(d)}, kind TEXT NOT NULL, target TEXT NOT NULL, from_version INTEGER NOT NULL, to_version INTEGER NOT NULL,
      actor TEXT NOT NULL, note TEXT NOT NULL, at ${big} NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS idx_bs_snapshots_dataset ON bs_snapshots (dataset, id)`,
    // 快照的行：一行数据一条，row 是按留快照时的列次序排的 JSON 数组。bs_snapshots.content 只放列定义和主键
    `CREATE TABLE IF NOT EXISTS bs_snapshot_rows (snapshot_id ${big} NOT NULL, seq ${big} NOT NULL, row TEXT NOT NULL, PRIMARY KEY (snapshot_id, seq))`,

  ];
}
/** 第 2 版：封住旧目录名。旧连接不认识 bench_protocol_v2；已有写事务先于结构迁移提交。 */
/**
 * #1456 行级前像：追加和按主键更新时，被改行的旧值一行一条，挂在 bs_writes.id 上（write_id）。
 * key 是主键值数组（按数据集定义的主键列序），row 是整行旧值数组（按列定义序），新插入的行 row 为 NULL。
 * 附加的日志表，不升结构版本：**开库不建**（第 3 版固定表清单不变，同 bs_vars），第一次记前像时才建，旧代码不碰它。
 * 清旧跟 bs_writes 同寿命（按 write_id 删）。守卫也那时才装（benchRowImageGuardSql），不进开库那一组。
 */
export function benchRowImagesSchema(d: BenchDialect): string[] {
  const big = d === 'sqlite' ? 'INTEGER' : 'BIGINT';
  return [
    `CREATE TABLE IF NOT EXISTS bs_row_images (write_id ${big} NOT NULL, seq ${big} NOT NULL, op TEXT NOT NULL, key TEXT NOT NULL, row TEXT, PRIMARY KEY (write_id, seq))`,
    'CREATE INDEX IF NOT EXISTS idx_bs_row_images_write ON bs_row_images (write_id)',
  ];
}
function benchDatasetLifecycleSchema(d: BenchDialect): string[] {
  const big = d === 'sqlite' ? 'INTEGER' : 'BIGINT';
  return [
    'ALTER TABLE bs_datasets RENAME TO bs_dataset_catalog',
    `CREATE TABLE bs_dataset_lifecycle (
      name TEXT PRIMARY KEY REFERENCES bs_dataset_catalog(name), dataset_id TEXT NOT NULL UNIQUE,
      revision ${big} NOT NULL CHECK (revision >= 1), state TEXT NOT NULL CHECK (state IN ('active', 'retired')))`,
    `CREATE TABLE bs_dataset_operations (
      operation_id TEXT PRIMARY KEY, generation TEXT NOT NULL, dataset_id TEXT NOT NULL,
      actor TEXT NOT NULL, action TEXT NOT NULL, context_sha256 TEXT NOT NULL,
      reason TEXT NOT NULL, at ${big} NOT NULL, receipt TEXT NOT NULL)`,
    `CREATE TABLE bs_report_binding_stops (
      dimension_id TEXT NOT NULL, version INTEGER NOT NULL, reason TEXT NOT NULL,
      actor TEXT NOT NULL, at ${big} NOT NULL, PRIMARY KEY (dimension_id, version))`,
    ...(d === 'sqlite' ? [
      'CREATE VIEW bs_datasets AS SELECT * FROM bs_dataset_catalog WHERE bench_protocol_v2() = 0',
      `CREATE TRIGGER bs_dataset_bump_revision AFTER UPDATE ON bs_dataset_catalog
        BEGIN UPDATE bs_dataset_lifecycle SET revision = revision + 1 WHERE name = NEW.name; END`,
      `CREATE TRIGGER bs_active_view_protocol_insert BEFORE INSERT ON bs_meta
        WHEN NEW.k = 'active_view' BEGIN SELECT bench_protocol_v2(); END`,
      `CREATE TRIGGER bs_active_view_protocol_update BEFORE UPDATE ON bs_meta
        WHEN NEW.k = 'active_view' BEGIN SELECT bench_protocol_v2(); END`,
    ] : []),
  ];
}

/**
 * #994：台库里只插入、从不改也不清旧的三张记录表——数据集停用/恢复的回执、报告绑定的停用记录、绑定操作号回执。
 * 改掉或删掉一行会让回执变样、停用的绑定重新生效，所以库层守三样：不能改、不能删、不能用同一个键覆盖。
 * 覆盖要单独守（SQLite 的 REPLACE 是先删后插，BEFORE UPDATE / DELETE 看不到）；这三张的主键都不是行号，SQLite 里撞行号同样是覆盖。
 * 覆盖那句话里带 duplicate key：守卫抢在唯一约束前面报错，台库事务层靠这个记号译成「冲突」。
 */
const BENCH_LEDGER_TABLES = [
  { table: 'bs_dataset_operations', key: 'operation_id = NEW.operation_id' },
  { table: 'bs_report_binding_stops', key: 'dimension_id = NEW.dimension_id AND version = NEW.version' },
  { table: 'bs_report_binding_operations', key: 'operation_id = NEW.operation_id' },
] as const;
function benchLedgerGuards(d: BenchDialect): string[] {
  return BENCH_LEDGER_TABLES.flatMap(({ table, key }) => {
    const guards = [
      { name: `${table}_no_update`, on: 'UPDATE', when: '', msg: `${table} 的记录写下后不能改（#994）` },
      { name: `${table}_no_delete`, on: 'DELETE', when: '', msg: `${table} 的记录不能删（#994）` },
      { name: `${table}_no_replace`, on: 'INSERT', when: d === 'sqlite' ? `(${key}) OR rowid = NEW.rowid` : key, msg: `${table} 不能用同一个键覆盖（duplicate key；#994）` },
    ];
    return guards.flatMap(({ name, on, when, msg }) => d === 'sqlite'
      ? [`CREATE TRIGGER IF NOT EXISTS ${name} BEFORE ${on} ON ${table}
${when ? `WHEN EXISTS (SELECT 1 FROM ${table} WHERE ${when})\n` : ''}BEGIN SELECT RAISE(ABORT, '${msg}'); END`]
      : [
        `CREATE OR REPLACE FUNCTION ${name}_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
${when ? `  IF EXISTS (SELECT 1 FROM ${table} WHERE ${when}) THEN\n    RAISE EXCEPTION '${msg}';\n  END IF;\n  RETURN NEW;` : `  RAISE EXCEPTION '${msg}';`}
END;
$$`,
        `CREATE OR REPLACE TRIGGER ${name} BEFORE ${on} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}_fn()`,
      ]);
  });
}

function benchReportWriteFence(d: BenchDialect): string[] {
  return d === 'sqlite' ? ['bs_report_bindings', 'bs_reports'].map(table =>
    `CREATE TRIGGER IF NOT EXISTS ${table}_protocol_insert BEFORE INSERT ON ${table}
      BEGIN SELECT bench_protocol_v2(); END`) : [];
}

/** 附加的表（开库不建，第一次写常量、变量时才建）：这张卡片的常量、变量（列和主库的 workbench_vars 一一对应，只是不带 workbench_id；时间是 'YYYY-MM-DD HH:MM:SS' 的文本，由代码生成后当参数传） */
function benchStoreVarsSchema(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS bs_vars (
      key TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL,
      updated_by TEXT NOT NULL, owner TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  ];
}
/**
 * 附加的表（开库不建，第一次写台的提交、附件时才建；不升版本号，旧代码不认识也不碰它们）：这张卡片对应的台的提交记录和附件的元数据
 * （数据层第 6 步，docs/data-views.md 第十三节第 6 条）。列和主库的 app_data / app_files 一一对应，只是不带 app_slug；
 * id 照抄主库的（过渡期 id 一律由主库发），所以不自增。附件字节不进台库，storage_path 原样记
 */
function benchStoreAppSchema(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS bs_app_data (
      id INTEGER PRIMARY KEY, data TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT NOT NULL,
      idempotency_key TEXT NOT NULL, submitter_principal TEXT)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_bs_app_data_idem ON bs_app_data (idempotency_key) WHERE idempotency_key <> ''`,
    `CREATE TABLE IF NOT EXISTS bs_app_files (
      id INTEGER PRIMARY KEY, original_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, storage_path TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, note TEXT NOT NULL, sha256 TEXT NOT NULL, deleted_at TEXT NOT NULL)`,
  ];
}

/** 报告族四张表的键（「不能用同一个键覆盖」按它比） */
const REPORT_GUARD_KEYS: [string, string][] = [['bs_report_bindings', 'dimension_id = NEW.dimension_id AND version = NEW.version'], ['bs_reports', 'id = NEW.id'], ['bs_report_claims', 'report_id = NEW.report_id AND claim_key = NEW.claim_key'], ['bs_report_responses', 'id = NEW.id']];
/** 主键是复合键的两张表：SQLite 里另有一个隐含行号，它也是键（另两张的 id 就是行号本身）。PostgreSQL 没有这一层 */
const REPORT_ROW_ID_APART = ['bs_report_bindings', 'bs_report_claims'];
const sqliteReportNoReplace = (t: string, taken: string): string => `CREATE TRIGGER IF NOT EXISTS ${t}_no_replace BEFORE INSERT ON ${t} WHEN EXISTS (SELECT 1 FROM ${t} WHERE ${taken}) BEGIN SELECT RAISE(ABORT, '${t} 不能用同一个键覆盖'); END`;
const sqliteReportTaken = (t: string, key: string): string => (REPORT_ROW_ID_APART.includes(t) ? `(${key}) OR rowid = NEW.rowid` : key);

/** 存量台库上装着的上一版定义 → 现在的定义。开库时只换认得出的这几条；触发器是「不存在才建」，光改上面的语句存量库不会跟上 */
function benchReportGuardUpgrades(d: BenchDialect): { name: string; from: string; to: string }[] {
  if (d !== 'sqlite') return [];
  return REPORT_GUARD_KEYS.filter(([t]) => REPORT_ROW_ID_APART.includes(t))
    .map(([t, key]) => ({ name: `${t}_no_replace`, from: sqliteReportNoReplace(t, key), to: sqliteReportNoReplace(t, sqliteReportTaken(t, key)) }));
}

/**
 * 附加的表（开库不建，第一次绑模板、生成报告时才建；不升版本号）：报告（docs/report-step1.md 第二节第 2 小节，报告第 1 步 PR B）。
 *   bs_report_bindings：这个台对一个维度的绑定（每个数据槽对应本台哪份视图的哪个块、参数和列怎么对应），改了就加一版，旧版留着（报告引用）；
 *   bs_reports：生成时冻结的报告（模板版本、绑定版本、事物、输入、成品、来源由服务端填）；supersedes 是更正的哪一份，更正链不分叉（唯一索引）；
 *   bs_report_claims：随报告一起写、一起冻结的论断；
 *   bs_report_responses：对论断（claim_key 空是对整份报告）的认可、反驳、补充，必须写理由；只追加，改主意就接自己的链头（supersedes，唯一索引防分叉，报告第 1 步 PR C）。
 * 四张表都不能改、不能删、不能用同一个键覆盖（SQLite 各三个触发器；PostgreSQL 14+ 成对生成触发器函数与 CREATE OR REPLACE TRIGGER，实际行为须经真实 PG 角色验收）。时间是毫秒整数，由代码给
 */
function benchStoreReportSchema(d: BenchDialect): string[] {
  const big = d === 'postgres' ? 'BIGINT' : 'INTEGER';
  const out = [
    `CREATE TABLE IF NOT EXISTS bs_report_bindings (
      dimension_id TEXT NOT NULL, version INTEGER NOT NULL, template_version INTEGER NOT NULL, slots TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at ${big} NOT NULL, PRIMARY KEY (dimension_id, version))`,
    `CREATE TABLE IF NOT EXISTS bs_reports (
      id ${benchAutoId(d)}, dimension_id TEXT NOT NULL, template_version INTEGER NOT NULL, template_sha256 TEXT NOT NULL, binding_version INTEGER NOT NULL,
      subject TEXT NOT NULL, inputs TEXT NOT NULL, body TEXT NOT NULL, sources TEXT NOT NULL, content_sha256 TEXT NOT NULL,
      producer TEXT NOT NULL, producer_kind TEXT NOT NULL, supersedes ${big}, created_at ${big} NOT NULL, claim_count INTEGER NOT NULL)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_bs_reports_supersedes ON bs_reports (supersedes) WHERE supersedes IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_bs_reports_subject ON bs_reports (subject, dimension_id, id)`,
    `CREATE TABLE IF NOT EXISTS bs_report_claims (
      report_id ${big} NOT NULL, claim_key TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, basis TEXT NOT NULL, PRIMARY KEY (report_id, claim_key))`,
    `CREATE TABLE IF NOT EXISTS bs_report_responses (
      id ${benchAutoId(d)}, report_id ${big} NOT NULL, claim_key TEXT NOT NULL, stance TEXT NOT NULL, reason TEXT NOT NULL,
      responder TEXT NOT NULL, responder_kind TEXT NOT NULL, position TEXT NOT NULL, supersedes ${big}, created_at ${big} NOT NULL)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_bs_report_responses_supersedes ON bs_report_responses (supersedes) WHERE supersedes IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_bs_report_responses_report ON bs_report_responses (report_id, claim_key, id)`,
  ];
  // 主键：INSERT OR REPLACE 删旧行时不触发 DELETE 触发器（除非开了 recursive_triggers），所以键已存在的插入一律拦下（#930 独立验收；同 work_item_log_no_replace）
  const keys = REPORT_GUARD_KEYS;
  if (d === 'sqlite') {
    for (const [t, key] of keys) {
      out.push(`CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} 建好不能改'); END`);
      out.push(`CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} 不能删'); END`);
      out.push(sqliteReportNoReplace(t, sqliteReportTaken(t, key)));
    }
    // 论断随报告一起冻结（#930 独立验收）：报告写下时记着有几条论断（claim_count，建好不改）；
    // 挂到不存在的报告上、或者报告的论断已经写满了还要再加，一律拒——冻结以后不能补论断
    out.push(`CREATE TRIGGER IF NOT EXISTS bs_report_claims_frozen BEFORE INSERT ON bs_report_claims
    WHEN NOT EXISTS (SELECT 1 FROM bs_reports WHERE id = NEW.report_id)
      OR (SELECT COUNT(*) FROM bs_report_claims WHERE report_id = NEW.report_id) >= (SELECT claim_count FROM bs_reports WHERE id = NEW.report_id)
    BEGIN SELECT RAISE(ABORT, '论断随报告一起冻结：不能挂到不存在的报告上，也不能事后补'); END`);
  } else {
    // PostgreSQL 14+ 成对只增守护（#994 P2）：函数体只做只读 SELECT + RAISE EXCEPTION，不要求对表有 UPDATE/DELETE 权限（兼容最小权限角色）。
    out.push(
      `CREATE OR REPLACE FUNCTION bs_report_forbid_update() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% 建好不能改', TG_TABLE_NAME;
      END;
      $$`,
      `CREATE OR REPLACE FUNCTION bs_report_forbid_delete() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% 不能删', TG_TABLE_NAME;
      END;
      $$`,
    );
    for (const [t, key] of keys) {
      out.push(
        `CREATE OR REPLACE FUNCTION ${t}_no_replace_fn() RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM ${t} WHERE ${key}) THEN
            RAISE EXCEPTION '${t} 不能用同一个键覆盖';
          END IF;
          RETURN NEW;
        END;
        $$`,
        `CREATE OR REPLACE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} FOR EACH ROW EXECUTE FUNCTION bs_report_forbid_update()`,
        `CREATE OR REPLACE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION bs_report_forbid_delete()`,
        `CREATE OR REPLACE TRIGGER ${t}_no_replace BEFORE INSERT ON ${t} FOR EACH ROW EXECUTE FUNCTION ${t}_no_replace_fn()`,
      );
    }
    out.push(
      `CREATE OR REPLACE FUNCTION bs_report_claims_frozen_fn() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM bs_reports WHERE id = NEW.report_id)
          OR (SELECT COUNT(*) FROM bs_report_claims WHERE report_id = NEW.report_id) >= (SELECT claim_count FROM bs_reports WHERE id = NEW.report_id) THEN
          RAISE EXCEPTION '论断随报告一起冻结：不能挂到不存在的报告上，也不能事后补';
        END IF;
        RETURN NEW;
      END;
      $$`,
      `CREATE OR REPLACE TRIGGER bs_report_claims_frozen BEFORE INSERT ON bs_report_claims FOR EACH ROW EXECUTE FUNCTION bs_report_claims_frozen_fn()`,
    );
  }
  return out;
}

/**
 * 台库用到的、属于表结构或随库不同的写法，打成一份纯数据。
 *
 * 台库的读写在工作线程里跑（services/bench-store-worker.ts）。线程不能引用这个文件：一引用就会在线程里再开一次主库。
 * 所以这些写法由市场进程从这里取出来，在起线程的时候递给它；表结构因此仍然只登记在这一处。
 * 模板里的 {名字} 由台库的数据访问服务填；填进去的表名、列名都先过白名单并加了固定前缀，值一律走参数。
 */
/** 审阅看板附加表：留在台库，与报告当前版核对/移动同事务；不改报告族四表。时间均由调用方传入。 */
/** 台库审阅面（report_review_columns/states/events）的建表与守护；导出只为让 #994 的只增守护回归能直接建到临时库里验。 */
export function benchReportReviewSchema(d: BenchDialect): string[] {
  const big = d === 'postgres' ? 'BIGINT' : 'INTEGER';
  const out = [
    `CREATE TABLE IF NOT EXISTS report_review_columns (
      bench TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL,
      created_at ${big} NOT NULL, created_by TEXT NOT NULL, updated_at ${big} NOT NULL, updated_by TEXT NOT NULL,
      PRIMARY KEY (bench, id), UNIQUE (bench, name), UNIQUE (bench, position))`,
    `CREATE TABLE IF NOT EXISTS report_review_states (
      bench TEXT NOT NULL, dimension_id TEXT NOT NULL, subject TEXT NOT NULL, column_id TEXT NOT NULL,
      report_id ${big} NOT NULL, moved_at ${big} NOT NULL, moved_by TEXT NOT NULL,
      PRIMARY KEY (bench, dimension_id, subject))`,
    `CREATE TABLE IF NOT EXISTS report_review_events (
      id ${benchAutoId(d)}, bench TEXT NOT NULL, dimension_id TEXT NOT NULL, subject TEXT NOT NULL,
      from_column TEXT NOT NULL, to_column TEXT NOT NULL, report_id ${big} NOT NULL,
      actor TEXT NOT NULL, at ${big} NOT NULL, cause TEXT NOT NULL CHECK (cause IN ('move', 'column-deleted')))`,
    'CREATE INDEX IF NOT EXISTS idx_report_review_events_card ON report_review_events (bench, dimension_id, subject, id)',
  ];
  // 和既有台库审计的 SQLite 守护相同；PG 的成对触发器随真实搬库登记，语句本体不使用 SQLite 特有查询。
  if (d === 'sqlite') out.push(
    "CREATE TRIGGER IF NOT EXISTS report_review_events_no_update BEFORE UPDATE ON report_review_events BEGIN SELECT RAISE(ABORT, '审阅事件只增不改'); END",
    "CREATE TRIGGER IF NOT EXISTS report_review_events_no_delete BEFORE DELETE ON report_review_events BEGIN SELECT RAISE(ABORT, '审阅事件不能删'); END",
    "CREATE TRIGGER IF NOT EXISTS report_review_events_no_replace BEFORE INSERT ON report_review_events WHEN EXISTS (SELECT 1 FROM report_review_events WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, '审阅事件不能覆盖'); END",
  );
  return out;
}
export type BenchSqlKit = {
  dialect: BenchDialect;
  /** 报告审阅看板（独立附加表；第一次读看板才建） */
  reportReviewSchema: string[];
  datasetLifecycleSchema: string[];
  /** 第 3 版（#1287）：给 bs_dataset_catalog 加 description 的语句；只在从第 2 版升上来时跑一次 */
  datasetDescriptionSchema: string[];
  /** 有了 description 之后，开库试读要能读到它 */
  datasetDescriptionProbe: string;
  /** description 在不在 bs_dataset_catalog 上（查目录，不试读：PostgreSQL 里一条语句出错整个事务就作废） */
  datasetDescriptionExists: string;
  bindingWriteFence: string[];
  bindingOperationSchema: string;
  /** #994：三张只插入的记录表的守护（开库时在 bindingOperationSchema 之后执行） */
  ledgerGuards: string[];
  /** #1456 行级前像表和它的两条守卫：附加的表，开库不建（第 3 版固定表清单不变）；第一次记前像时在同一事务里建表、装守卫（bench-store-core.ts 的 ensureRowImages） */
  rowImagesSchema: string[];
  rowImagesGuards: string[];
  schemaVersion: number;
  /** 附加的表 bs_vars 和它的试读（开库不建、不试；第一次写常量、变量时才建，见 BENCH_STORE_SCHEMA_VERSION） */
  varsSchema: string[];
  varsProbes: string[];
  /** bs_vars 在不在（查目录，不试读：PostgreSQL 的事务里一条语句出错整个事务就作废了） */
  varsExists: string;
  /** 附加的表 bs_app_data、bs_app_files（同 bs_vars：开库不建，第一次写才建）、试读、在不在 */
  appSchema: string[];
  appProbes: string[];
  appExists: string;
  /** 附加的表 bs_report_bindings、bs_reports、bs_report_claims、bs_report_responses（同 bs_vars：开库不建，第一次绑模板、生成报告时才建）、试读、在不在 */
  reportSchema: string[];
  reportProbes: string[];
  reportExists: string;
  /** 报告族只增守护的合同清单（#994 P1/P2）：从 reportSchema 同一份语句取出，SQLite 与 PostgreSQL 各 15 条，供只读核账使用（services/bench-report-guards.ts） */
  reportGuards: ReportGuardSpec[];
  /** 开库时要替换的旧版守护定义（只有 SQLite 有）与「现在装着的定义」怎么查 */
  reportGuardUpgrades: { name: string; from: string; to: string }[];
  reportGuardInstalled: string;
  /** #994 路线 B：清旧表的窄规则守卫（SQLite 触发器 / PG 函数+触发器），每次开库无条件执行一遍，存量台库也补上 */
  retentionGuards: string[];
  /** 固定的几张表 */
  schema: string[];
  /** 打开库时逐条试一遍：哪条跑不通，就是库文件的结构和这份代码对不上（比如还没定稿时旧代码建的文件），明确拒绝，不静默照用 */
  probes: string[];
  /** 数据集的列类型在库里的写法 */
  types: [BenchColumnType, string][];
  /** 数据集的表：一个自增行号加各列。{columns} 是若干个「, 列名 类型」 */
  createTable: string;
  addColumn: string;
  dropColumn: string;
  keyIndex: string;
  dropIndex: string;
  /** 「这一列的文本里包含某段文本」（区分大小写）：两种库的函数名不同 */
  contains: string;
  /** 把一行的各列拼成一个 JSON 数组的文本（留快照时在库里直接从数据集的表复制到快照的表，不经过服务的内存） */
  snapshotRow: string;
  /**
   * 扫描守卫：把一条查询的筛选条件 {cond} 包起来，让库每扫过约 256 行回到服务里看一眼时限（bench_tick 由连接登记）。
   * 直接写「条件 AND bench_tick()」不行：条件先不成立时后一半不会算，一条全表扫但没有命中的查询就一次也回不来。
   * 没有这一项（null）的库靠自己的语句时限。
   */
  scanGuard: string | null;
};
export function benchSqlKit(d: BenchDialect): BenchSqlKit {
  const types: BenchColumnType[] = ['text', 'integer', 'decimal', 'date', 'datetime', 'boolean', 'image'];
  return {
    dialect: d,
    schemaVersion: BENCH_STORE_SCHEMA_VERSION,
    datasetLifecycleSchema: benchDatasetLifecycleSchema(d),
    datasetDescriptionSchema: [`ALTER TABLE bs_dataset_catalog ADD COLUMN description TEXT NOT NULL DEFAULT ''`],
    datasetDescriptionProbe: 'SELECT description FROM bs_dataset_catalog WHERE 1 = 0',
    datasetDescriptionExists: d === 'postgres'
      ? "SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'bs_dataset_catalog' AND column_name = 'description'"
      : "SELECT 1 AS x FROM pragma_table_info('bs_dataset_catalog') WHERE name = 'description'",
    bindingWriteFence: benchReportWriteFence(d),
    bindingOperationSchema: 'CREATE TABLE IF NOT EXISTS bs_report_binding_operations (operation_id TEXT PRIMARY KEY, snapshot_sha256 TEXT NOT NULL, dimension_id TEXT NOT NULL, version INTEGER NOT NULL, FOREIGN KEY (dimension_id, version) REFERENCES bs_report_bindings (dimension_id, version))',
    ledgerGuards: benchLedgerGuards(d),
    varsSchema: benchStoreVarsSchema(),
    varsProbes: ['SELECT key, kind, value, revision, updated_by, owner, created_at, updated_at FROM bs_vars WHERE 1 = 0'],
    varsExists: d === 'postgres'
      ? "SELECT 1 AS x FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'bs_vars'"
      : "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'bs_vars'",
    appSchema: benchStoreAppSchema(),
    appProbes: [
      'SELECT id, data, created_by, created_at, deleted_at, idempotency_key, submitter_principal FROM bs_app_data WHERE 1 = 0',
      'SELECT id, original_name, mime, size, storage_path, created_by, created_at, note, sha256, deleted_at FROM bs_app_files WHERE 1 = 0',
    ],
    appExists: d === 'postgres'
      ? "SELECT 1 AS x FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'bs_app_files'"
      : "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'bs_app_files'",
    reportReviewSchema: benchReportReviewSchema(d),
    reportSchema: benchStoreReportSchema(d),
    reportGuards: reportGuardContract(benchStoreReportSchema(d)),
    reportGuardUpgrades: benchReportGuardUpgrades(d),
    reportGuardInstalled: d === 'postgres' ? '' : "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
    retentionGuards: benchRetentionGuardSql(d),
    rowImagesSchema: benchRowImagesSchema(d),
    rowImagesGuards: benchRowImageGuardSql(d),
    reportProbes: [
      'SELECT dimension_id, version, template_version, slots, created_by, created_at FROM bs_report_bindings WHERE 1 = 0',
      'SELECT id, dimension_id, template_version, template_sha256, binding_version, subject, inputs, body, sources, content_sha256, producer, producer_kind, supersedes, created_at, claim_count FROM bs_reports WHERE 1 = 0',
      'SELECT report_id, claim_key, kind, text, basis FROM bs_report_claims WHERE 1 = 0',
      'SELECT id, report_id, claim_key, stance, reason, responder, responder_kind, position, supersedes, created_at FROM bs_report_responses WHERE 1 = 0',
    ],
    reportExists: d === 'postgres'
      ? "SELECT 1 AS x FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'bs_report_responses'"
      : "SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'bs_report_responses'",
    schema: benchStoreSchema(d),
    probes: [
      'SELECT name, title, description, version, columns, key_cols, row_count, data_bytes, created_at, updated_at, updated_by FROM bs_dataset_catalog WHERE 1 = 0',
      'SELECT name, dataset_id, revision, state FROM bs_dataset_lifecycle WHERE 1 = 0',
      'SELECT dataset, version, title, columns, key_cols, author, note, at FROM bs_dataset_versions WHERE 1 = 0',
      'SELECT version, content, sha256, author, note, at FROM bs_view_versions WHERE 1 = 0',
      'SELECT id, dataset, dataset_version, reason, row_count, content, content_sha256, author, at FROM bs_snapshots WHERE 1 = 0',
      'SELECT id, dataset, op, idem_key, body_sha256, row_count, actor, at, result FROM bs_writes WHERE 1 = 0',
      'SELECT id, kind, target, from_version, to_version, actor, note, at FROM bs_changes WHERE 1 = 0',
      'SELECT snapshot_id, seq, row FROM bs_snapshot_rows WHERE 1 = 0',
    ],
    types: types.map((t) => [t, benchSqlType(d, t)]),
    createTable: `CREATE TABLE {table} (rid ${benchAutoId(d)}{columns})`,
    addColumn: 'ALTER TABLE {table} ADD COLUMN {col} {type}',
    dropColumn: 'ALTER TABLE {table} DROP COLUMN {col}',
    keyIndex: 'CREATE UNIQUE INDEX {index} ON {table} ({cols})',
    dropIndex: 'DROP INDEX IF EXISTS {index}',
    contains: d === 'sqlite' ? 'instr({col}, ?) > 0' : 'strpos({col}, ?) > 0',
    snapshotRow: d === 'sqlite' ? 'json_array({cols})' : 'json_build_array({cols})::text',
    scanGuard: d === 'sqlite' ? 'CASE WHEN (rid & 255) <> 0 OR bench_tick() THEN ({cond}) ELSE 0 END' : null,
  };
}

/** 任务中心补列在写事务内复查，允许多个进程同时启动。 */
{
  addColumnIfMissing('tasks', 'intake_run_id INTEGER REFERENCES sop_runs(id)');
  addColumnIfMissing('tasks', 'template_version INTEGER');
  // 任务级 agent 派发开关：B3（6edc2ff69）只把它写进了建表语句、没写补列；B1（17f5ddf3d）到 B3 之间建的库里 tasks 没有这一列，升级后读它会抛 no such column。这里补上（有就跳过；旧行取默认 0 = 关）。
  addColumnIfMissing('tasks', 'agent_dispatch_enabled INTEGER NOT NULL DEFAULT 0');
  db.exec('DROP INDEX IF EXISTS idx_tasks_material; CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_intake_run ON tasks(intake_run_id) WHERE intake_run_id IS NOT NULL');
}

/** 工作台事件的投递表与到期索引：原在 workbench-events.ts 的 initWorkbenchEvents 里建，搬来和 workbench_events、workbench_event_log 放在一起（两者都已在上面建好）。语句逐字照搬 */
db.exec(`
CREATE TABLE IF NOT EXISTS workbench_event_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL REFERENCES workbench_events(event_id),
  target_team TEXT NOT NULL,
  target_url TEXT NOT NULL,
  caller_session TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('held','pending','sent','dead','cancelled')),
  message TEXT NOT NULL DEFAULT '', -- 待投递的完整信封（含 reply token 明文）；sent/dead 后清空，明文只在待投期间存在
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_error TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL DEFAULT '',
  reply_token_sha256 TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '' CHECK (decision IN ('','accept','decline','ask')),
  decision_reason TEXT NOT NULL DEFAULT '',
  decision_ref TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, target_team)
);
CREATE INDEX IF NOT EXISTS idx_wbe_deliveries_due ON workbench_event_deliveries(status, next_at);
`);

/**
 * #941 分片 3b（12-08 复核后口径）：最小快照——只把指定的表（连同表结构）导出成一个新库。
 * `tables` 为空就建一个空的、结构合法的 SQLite 文件（判据不需要库的情形）。
 * 建表语句只出现在这里（路线体检的 schema-only-in-db 要求）：调用方只说「要哪些表」，不说怎么建。
 */
export function exportTablesToSnapshot(snapshotPath: string, tables: readonly string[]): void {
  const target = snapshotPath.replace(/'/g, "''");
  if (tables.length === 0) {
    const empty = new DatabaseSync(snapshotPath);
    empty.exec('PRAGMA user_version = 0');
    empty.close();
    return;
  }
  const inList = tables.map((t) => "'" + t.replace(/'/g, "''") + "'").join(', ');
  db.exec(`ATTACH DATABASE '${target}' AS snap`);
  try {
    const rows = db.prepare(
      `SELECT name, sql FROM main.sqlite_master WHERE type = 'table' AND name IN (${inList})`
    ).all() as { name: string; sql: string }[];
    for (const row of rows) {
      if (!row?.sql || row.name.startsWith('sqlite_')) continue;
      const quoted = '"' + row.name.replace(/"/g, '""') + '"';
      const ddl = row.sql.replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?/i, 'CREATE TABLE snap.');
      db.exec(ddl);
      db.exec(`INSERT INTO snap.${quoted} SELECT * FROM main.${quoted}`);
    }
  } finally {
    db.exec('DETACH DATABASE snap');
  }
}
