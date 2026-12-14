/**
 * #994 路线 B：清旧表的窄规则守卫（口径：docs/data-views.md 第十四节）。
 *
 * 六张表都守，SQLite 与 PostgreSQL 按方言各出一套（SQLite 触发器 / PG 函数 + 触发器）：
 *  - bs_dataset_versions：版本行是历史事实，建好即整行不改（**该表没有 sha256 列**；口径表原先写的 sha256 属
 *    bs_view_versions，2026-12-07 已按实际列修正）。整行守、不用 UPDATE OF 列表，避开「列名写错时触发器静默失效」。
 *  - bs_snapshots：只允许改 reason（replace 归因，bench-store-core.ts:1251）；其余列（id/dataset/dataset_version/
 *    row_count/content/content_sha256/author/at）都不许改。逐列用 NEW.x IS NOT OLD.x 比较，列名写错时建触发器即报错。
 *  - bs_view_versions：整行建好即不改（保存视图只 INSERT 新版本；改生效版改的是 bs_meta，不动版本行）。
 *  - bs_snapshot_rows：整行建好即不改（写入只有建快照时的整批 INSERT … SELECT，删除只有随快照整份删）。
 *  - bs_changes、bs_writes：整行建好即不改（两张是日志，只追加；删除只有按编号清旧）。
 *
 * #1456 的 bs_row_images（行级前像）是附加的表：开库不建，第一次记前像时才建（同 bs_vars，不动第 3 版固定表清单）。
 * 所以它的两条守卫（整行不改、拒覆盖）不在这组的开库语句里，单独由 benchRowImageGuardSql 给出，建表后在同一事务里装上。
 *
 * 明确不做：不加 no_delete（清旧靠 DELETE，加了打死清旧）。
 * bs_report_responses trio 不动。
 *
 * 覆盖式插入：SQLite 的 REPLACE 冲突处理是先删后插，BEFORE UPDATE 看不到它，所以六张表另有 BEFORE INSERT 守卫
 * （`<表名>_no_replace`），键已存在的插入一律拒。bs_dataset_versions、bs_snapshot_rows 是复合主键、另有隐含行号，
 * 撞行号同样是覆盖，SQLite 侧一并比（两个条件各走各的索引，整批插入每行多两次查找）。bs_writes 另有唯一列 idem_key，撞它同样是覆盖，一并比。ON CONFLICT DO UPDATE / DO NOTHING 撞上已有键也在这里被拒：现无代码这样写这六张表，
 * 快照改归因走的是 UPDATE。删掉之后用同一个键重新插入照常。
 *
 * 生效时机：由 benchStoreCore.init() 每次开库无条件执行（CREATE IF NOT EXISTS / CREATE OR REPLACE），
 * 所以存量台库打开后同样带上守卫。
 */
export type BenchDialectName = 'sqlite' | 'postgres';

/** PG 侧语句用 CREATE OR REPLACE TRIGGER，需要 PostgreSQL 14+（与报告族守护 db.ts:3239 同一口径；实际行为仍须经真实 PG 角色验收——本仓未起 PG，NOT_RUN）。 */

/** bs_dataset_versions：整行建好即不改（无 UPDATE 路径；清旧只是 DELETE） */
const DATASET_VERSIONS_SQLITE = [
  `CREATE TRIGGER IF NOT EXISTS bs_dataset_versions_immutable BEFORE UPDATE ON bs_dataset_versions
BEGIN SELECT RAISE(ABORT, 'bs_dataset_versions 版本行建好即不改（#994 路线 B，docs/data-views.md §14）'); END`,
];
const DATASET_VERSIONS_PG = [
  `CREATE OR REPLACE FUNCTION bs_dataset_versions_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'bs_dataset_versions 版本行建好即不改（#994 路线 B，docs/data-views.md §14）';
END;
$$`,
  'CREATE OR REPLACE TRIGGER bs_dataset_versions_immutable BEFORE UPDATE ON bs_dataset_versions FOR EACH ROW EXECUTE FUNCTION bs_dataset_versions_immutable_fn()',
];

/** bs_snapshots：只有 reason 允许改；逐列比较，别的列一动就拒 */
const SNAPSHOTS_GUARDED = ['id', 'dataset', 'dataset_version', 'row_count', 'content', 'content_sha256', 'author', 'at'] as const;
const SNAPSHOTS_MSG = 'bs_snapshots 只有 reason 允许改；id/dataset/dataset_version/row_count/content/content_sha256/author/at 建好即不改（#994 路线 B，docs/data-views.md §14）';
const SNAPSHOTS_SQLITE = [
  `CREATE TRIGGER IF NOT EXISTS bs_snapshots_identity_immutable BEFORE UPDATE ON bs_snapshots
WHEN ${SNAPSHOTS_GUARDED.map((c) => `NEW.${c} IS NOT OLD.${c}`).join('\n  OR ')}
BEGIN SELECT RAISE(ABORT, '${SNAPSHOTS_MSG}'); END`,
];
const SNAPSHOTS_PG = [
  `CREATE OR REPLACE FUNCTION bs_snapshots_identity_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ${SNAPSHOTS_GUARDED.map((c) => `NEW.${c} IS DISTINCT FROM OLD.${c}`).join('\n     OR ')} THEN
    RAISE EXCEPTION '${SNAPSHOTS_MSG}';
  END IF;
  RETURN NEW;
END;
$$`,
  'CREATE OR REPLACE TRIGGER bs_snapshots_identity_immutable BEFORE UPDATE ON bs_snapshots FOR EACH ROW EXECUTE FUNCTION bs_snapshots_identity_immutable_fn()',
];

/** bs_view_versions：整行建好即不改（无 UPDATE 路径；清旧只是 DELETE，且留着生效版） */
const VIEW_VERSIONS_MSG = 'bs_view_versions 视图版本行建好即不改（#994 路线 B，docs/data-views.md §14）';
const VIEW_VERSIONS_SQLITE = [
  `CREATE TRIGGER IF NOT EXISTS bs_view_versions_immutable BEFORE UPDATE ON bs_view_versions
BEGIN SELECT RAISE(ABORT, '${VIEW_VERSIONS_MSG}'); END`,
];
const VIEW_VERSIONS_PG = [
  `CREATE OR REPLACE FUNCTION bs_view_versions_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '${VIEW_VERSIONS_MSG}';
END;
$$`,
  'CREATE OR REPLACE TRIGGER bs_view_versions_immutable BEFORE UPDATE ON bs_view_versions FOR EACH ROW EXECUTE FUNCTION bs_view_versions_immutable_fn()',
];

/** bs_snapshot_rows：整行建好即不改（无 UPDATE 路径；删只随快照整份删） */
const SNAPSHOT_ROWS_MSG = 'bs_snapshot_rows 快照行建好即不改（#994 路线 B，docs/data-views.md §14）';
const SNAPSHOT_ROWS_SQLITE = [
  `CREATE TRIGGER IF NOT EXISTS bs_snapshot_rows_immutable BEFORE UPDATE ON bs_snapshot_rows
BEGIN SELECT RAISE(ABORT, '${SNAPSHOT_ROWS_MSG}'); END`,
];
const SNAPSHOT_ROWS_PG = [
  `CREATE OR REPLACE FUNCTION bs_snapshot_rows_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '${SNAPSHOT_ROWS_MSG}';
END;
$$`,
  'CREATE OR REPLACE TRIGGER bs_snapshot_rows_immutable BEFORE UPDATE ON bs_snapshot_rows FOR EACH ROW EXECUTE FUNCTION bs_snapshot_rows_immutable_fn()',
];

/** 两张日志表：整行建好即不改（无 UPDATE 路径；删只按编号清旧） */
const LOG_GUARDS = [
  { table: 'bs_changes', msg: 'bs_changes 变更记录建好即不改（#994 路线 B，docs/data-views.md §14）' },
  { table: 'bs_writes', msg: 'bs_writes 写入记录建好即不改（#994 路线 B，docs/data-views.md §14）' },
];
/** #1456 行级前像：整行建好即不改、拒覆盖；删只按 write_id 清旧。表是附加的（第一次记前像才建），守卫随表一起装 */
const ROW_IMAGES_LOG = { table: 'bs_row_images', msg: 'bs_row_images 行级前像建好即不改（#1456，docs/data-views.md §14）' };
const ROW_IMAGES_OVERWRITE = { table: 'bs_row_images', key: 'write_id = NEW.write_id AND seq = NEW.seq', rowIdApart: true };
const LOG_SQLITE = LOG_GUARDS.map(({ table, msg }) => `CREATE TRIGGER IF NOT EXISTS ${table}_immutable BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT, '${msg}'); END`);
const LOG_PG = LOG_GUARDS.flatMap(({ table, msg }) => [
  `CREATE OR REPLACE FUNCTION ${table}_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '${msg}';
END;
$$`,
  `CREATE OR REPLACE TRIGGER ${table}_immutable BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${table}_immutable_fn()`,
]);

/** 覆盖守卫：键已存在的插入一律拒。rowIdApart：主键不是行号本身的表，SQLite 里撞行号也会覆盖 */
const OVERWRITE_GUARDS = [
  { table: 'bs_dataset_versions', key: 'dataset = NEW.dataset AND version = NEW.version', rowIdApart: true },
  { table: 'bs_snapshots', key: 'id = NEW.id', rowIdApart: false },
  { table: 'bs_view_versions', key: 'version = NEW.version', rowIdApart: false },
  { table: 'bs_snapshot_rows', key: 'snapshot_id = NEW.snapshot_id AND seq = NEW.seq', rowIdApart: true },
  { table: 'bs_changes', key: 'id = NEW.id', rowIdApart: false },
  // 没带幂等键的行 idem_key 是 NULL，等号比不出 NULL，互不相撞
  { table: 'bs_writes', key: 'id = NEW.id OR idem_key = NEW.idem_key', rowIdApart: false },
];
/** 话里带 duplicate key：守卫抢在唯一约束前面报错，台库事务层靠这个记号把撞键译成「冲突」（bench-store-core.ts 的事务包装） */
const overwriteMsg = (t: string): string => `${t} 不能用同一个键覆盖（duplicate key；#994 路线 B，docs/data-views.md §14）`;
const OVERWRITE_SQLITE = OVERWRITE_GUARDS.map(({ table, key, rowIdApart }) => `CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table}
WHEN EXISTS (SELECT 1 FROM ${table} WHERE ${rowIdApart ? `(${key}) OR rowid = NEW.rowid` : key})
BEGIN SELECT RAISE(ABORT, '${overwriteMsg(table)}'); END`);
const OVERWRITE_PG = OVERWRITE_GUARDS.flatMap(({ table, key }) => [
  `CREATE OR REPLACE FUNCTION ${table}_no_replace_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ${table} WHERE ${key}) THEN
    RAISE EXCEPTION '${overwriteMsg(table)}';
  END IF;
  RETURN NEW;
END;
$$`,
  `CREATE OR REPLACE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${table}_no_replace_fn()`,
]);

/** 受守的列清单（测试与文档共用；改这里就是改口径） */
export const RETENTION_GUARDS = {
  datasetVersions: { table: 'bs_dataset_versions', wholeRow: true, columns: [] as string[] },
  snapshots: { table: 'bs_snapshots', wholeRow: false, columns: [...SNAPSHOTS_GUARDED] as string[], editable: ['reason'] },
  viewVersions: { table: 'bs_view_versions', wholeRow: true, columns: [] as string[] },
  snapshotRows: { table: 'bs_snapshot_rows', wholeRow: true, columns: [] as string[] },
  changes: { table: 'bs_changes', wholeRow: true, columns: [] as string[] },
  writes: { table: 'bs_writes', wholeRow: true, columns: [] as string[] },
};

/** 开库时无条件执行的守卫语句（SQLite 建触发器 / PG 先建函数再建触发器）。 */
export function benchRetentionGuardSql(d: BenchDialectName): string[] {
  return d === 'postgres'
    ? [...DATASET_VERSIONS_PG, ...SNAPSHOTS_PG, ...VIEW_VERSIONS_PG, ...SNAPSHOT_ROWS_PG, ...LOG_PG, ...OVERWRITE_PG]
    : [...DATASET_VERSIONS_SQLITE, ...SNAPSHOTS_SQLITE, ...VIEW_VERSIONS_SQLITE, ...SNAPSHOT_ROWS_SQLITE, ...LOG_SQLITE, ...OVERWRITE_SQLITE];
}

/** #1456：bs_row_images 的两条守卫（整行不改、拒覆盖）。表第一次记前像时才建，所以守卫也那时才装，不进开库那一组 */
export function benchRowImageGuardSql(d: BenchDialectName): string[] {
  const { table, msg } = ROW_IMAGES_LOG;
  const { key, rowIdApart } = ROW_IMAGES_OVERWRITE;
  return d === 'postgres'
    ? [
      `CREATE OR REPLACE FUNCTION ${table}_immutable_fn() RETURNS trigger LANGUAGE plpgsql AS $
BEGIN
  RAISE EXCEPTION '${msg}';
END;
$`,
      `CREATE OR REPLACE TRIGGER ${table}_immutable BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${table}_immutable_fn()`,
      `CREATE OR REPLACE FUNCTION ${table}_no_replace_fn() RETURNS trigger LANGUAGE plpgsql AS $
BEGIN
  IF EXISTS (SELECT 1 FROM ${table} WHERE ${key}) THEN
    RAISE EXCEPTION '${overwriteMsg(table)}';
  END IF;
  RETURN NEW;
END;
$`,
      `CREATE OR REPLACE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${table}_no_replace_fn()`,
    ]
    : [
      `CREATE TRIGGER IF NOT EXISTS ${table}_immutable BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT, '${msg}'); END`,
      `CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table}
WHEN EXISTS (SELECT 1 FROM ${table} WHERE (${key}) OR rowid = NEW.rowid)
BEGIN SELECT RAISE(ABORT, '${overwriteMsg(table)}'); END`,
    ];
}