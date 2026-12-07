/**
 * #994 路线 B：清旧表的窄规则守卫（口径：docs/data-views.md 第十四节）。
 *
 * 三处「建好即不改」，SQLite 与 PostgreSQL 按方言各出一套（SQLite 触发器 / PG 函数 + 触发器）：
 *  - bs_dataset_versions：版本行是历史事实，建好即整行不改（**该表没有 sha256 列**；口径表原先写的 sha256 属
 *    bs_view_versions，2026-12-07 已按实际列修正）。整行守、不用 UPDATE OF 列表，避开「列名写错时触发器静默失效」。
 *  - bs_snapshots：只允许改 reason（replace 归因，bench-store-core.ts:1251）；其余列（id/dataset/dataset_version/
 *    row_count/content/content_sha256/author/at）都不许改。逐列用 NEW.x IS NOT OLD.x 比较，列名写错时建触发器即报错。
 *  - bs_view_versions：整行建好即不改（保存视图只 INSERT 新版本；改生效版改的是 bs_meta，不动版本行）。
 *
 * 明确不做：不加 no_delete（清旧靠 DELETE，加了打死清旧）；bs_changes/bs_writes/bs_snapshot_rows 列入下一片。
 * bs_report_responses trio 不动。同键覆盖式插入（SQLite 的 REPLACE 冲突处理）是先删后插，BEFORE UPDATE 看不到它（现无代码这样写这三张表）。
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

/** 受守的列清单（测试与文档共用；改这里就是改口径） */
export const RETENTION_GUARDS = {
  datasetVersions: { table: 'bs_dataset_versions', wholeRow: true, columns: [] as string[] },
  snapshots: { table: 'bs_snapshots', wholeRow: false, columns: [...SNAPSHOTS_GUARDED] as string[], editable: ['reason'] },
  viewVersions: { table: 'bs_view_versions', wholeRow: true, columns: [] as string[] },
};

/** 开库时无条件执行的守卫语句（SQLite 建触发器 / PG 先建函数再建触发器）。 */
export function benchRetentionGuardSql(d: BenchDialectName): string[] {
  return d === 'postgres'
    ? [...DATASET_VERSIONS_PG, ...SNAPSHOTS_PG, ...VIEW_VERSIONS_PG]
    : [...DATASET_VERSIONS_SQLITE, ...SNAPSHOTS_SQLITE, ...VIEW_VERSIONS_SQLITE];
}
