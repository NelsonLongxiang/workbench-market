/**
 * #994 路线 B 首片：清旧表的窄规则触发器（口径：docs/data-views.md 第十四节）。
 *
 * 只做口径表点名的两处「列不许改」，全部是 BEFORE UPDATE、ABORT、按列点名（SQLite UPDATE OF）：
 * 1. bs_dataset_versions：sha256 建好即不改（版本是历史事实）。清旧 DELETE ... WHERE dataset=? AND version<=?
 *    （bench-store-core.ts:957/992）不带 UPDATE，不受影响。
 * 2. bs_snapshots：只允许改 reason（replace 归因改一次，bench-store-core.ts:1251）；
 *    dataset/dataset_version/at 建好不改（口径表的 ds/version/at 即这三列；why 列在本表 schema 不存在）。
 *
 * 明确不做：不加 no_delete（清旧靠 DELETE）；bs_snapshot_rows 行内容与 bs_changes/bs_writes/bs_view_versions
 * 的列锁列入下一片。bs_report_responses trio 不动。
 */
export interface RetentionGuard { sqlite: string; postgresFn: string; postgresTrigger: string }

export const RETENTION_COLUMN_GUARDS: RetentionGuard[] = [
  {
    sqlite: "CREATE TRIGGER IF NOT EXISTS bs_dataset_versions_sha256_immutable BEFORE UPDATE OF sha256 ON bs_dataset_versions BEGIN SELECT RAISE(ABORT, 'bs_dataset_versions.sha256 建好即不改（#994 路线 B，docs/data-views.md §14）'); END",
    postgresFn: "CREATE OR REPLACE FUNCTION bs_dataset_versions_sha256_immutable_fn() RETURNS trigger AS $fn$ BEGIN RAISE EXCEPTION 'bs_dataset_versions.sha256 建好即不改（#994 路线 B，docs/data-views.md §14）'; END $fn$ LANGUAGE plpgsql",
    postgresTrigger: "CREATE TRIGGER bs_dataset_versions_sha256_immutable BEFORE UPDATE OF sha256 ON bs_dataset_versions FOR EACH ROW EXECUTE FUNCTION bs_dataset_versions_sha256_immutable_fn()",
  },
  {
    sqlite: "CREATE TRIGGER IF NOT EXISTS bs_snapshots_identity_immutable BEFORE UPDATE OF dataset, dataset_version, at ON bs_snapshots BEGIN SELECT RAISE(ABORT, 'bs_snapshots 只有 reason 允许改；dataset/dataset_version/at 建好即不改（#994 路线 B，docs/data-views.md §14）'); END",
    postgresFn: "CREATE OR REPLACE FUNCTION bs_snapshots_identity_immutable_fn() RETURNS trigger AS $fn$ BEGIN RAISE EXCEPTION 'bs_snapshots 只有 reason 允许改；dataset/dataset_version/at 建好即不改（#994 路线 B，docs/data-views.md §14）'; END $fn$ LANGUAGE plpgsql",
    postgresTrigger: "CREATE TRIGGER bs_snapshots_identity_immutable BEFORE UPDATE OF dataset, dataset_version, at ON bs_snapshots FOR EACH ROW EXECUTE FUNCTION bs_snapshots_identity_immutable_fn()",
  },
];


/** SQLite 侧的 CREATE TRIGGER 已内联进 server/src/db.ts 的 benchStoreSchema（表/列/触发器 DDL 归 db.ts）；本文件只保留 PostgreSQL 换库成对语句与口径说明。 */
