#!/usr/bin/env node
/**
 * 升级冒烟：拿「基线版本」（缺省是线上的发布分支）的库，直接换成本检出的代码启动，看会发生什么。全部是合成数据。
 *
 *   1. 用基线的代码在临时目录起一个实例，经它自己的接口建凭据库，再用它自己的库模块灌一份有代表性的合成数据，停掉。
 *   2. 用本检出的代码指向同一个数据目录启动两次：
 *      · 能起来、启动自检全过；原有数据读得出来（总览、事件、凭据库）；
 *      · 表结构只加不改（不删表、不删列、不改列；基线的索引、触发器、视图都还在，定义逐字相同；有意撤掉的索引写死在 RETIRED_INDEXES）；
 *      · 原有的行内容没被改（每张表按基线的列给原有行算摘要；基线自己每次启动都会动的表先量出来、排除；
 *        唯一写死的例外：回填版本确实升了时，回填进度表 work_item_backfill 的 version、phase、cursor 跟着变，见 upgradeExpected）；
 *      · 幂等：第二次启动后表结构逐字节相同、各表行数相同；
 *      · 回填：可派发且已验证的事件有事项，只通知/未验证事件不新建；已有事项保留，第二次启动不补建。
 *   3. 回滚：再用基线的代码指向升级后的数据目录启动——自检全过，读、写（新建工作台、台数据提交、开录入）、凭据库都正常。
 *   4. 再上线：本检出的代码再启动一次，自检全过；只通知事件不新建事项，回滚期间旧代码已建的事项保留。
 *   0. 旧库升级（不需要基线）：决策卡表缺 assignee_principal 列的旧库要能打开（先建索引后补列会抛 no such column）；
 *      同一类还有任务表缺 agent_dispatch_enabled 列（只写进建表语句、没写补列）、SOP 收口的账缺 actor 列；`--case old-cards` / `--case old-tasks` / `--case old-closures` 各只跑一条。
 *   台库（数据视图）穿插在里面：入口缺省开着，升级本身不建台库、不登记台；开着入口建一个合成台、写数据之后，
 *   回滚到基线（它不认识台库）不动库文件，再上线后台库原样读得出来、再打开一次表结构不变。
 *
 * 只在本机回环地址上起实例；HOME、DSH_HOME、YGL_HOME 都指到临时目录；不访问任何外部系统。
 *
 *   node scripts/upgrade-smoke.mjs                         基线取 origin/release/prod-hotfix-1（本地没有就先 fetch）
 *   node scripts/upgrade-smoke.mjs --base <git 引用>        换一个基线（标签、分支、提交都行）
 *   node scripts/upgrade-smoke.mjs --head <目录>            要验的代码换成另一个目录（缺省本检出；那个目录要装好依赖）
 *   node scripts/upgrade-smoke.mjs --keep                  跑完保留临时目录（排查用）
 *   node scripts/upgrade-smoke.mjs --selftest              自检比对口径和合成仓的缺基线回退（不起实例、不取真实基线）
 *
 * 每条检查都无条件执行：前提不成立就记 ✗，不会悄悄跳过；末尾再核对一遍条数。
 *
 * 退出码：0 全过；1 有检查不过；2 准备阶段出错（取不到基线、装不上依赖）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { freePort } from './lib/free-port.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const BASE_REF = opt('--base') ?? 'origin/release/prod-hotfix-1';
const KEEP = argv.includes('--keep');
const HEAD = resolve(opt('--head') ?? ROOT);
const OUT = join(ROOT, 'tmp', `upgrade-smoke-${process.pid}-${Date.now().toString(36)}`);
const ADMIN = 'upgrade-smoke-synthetic-admin';
const VAULT_PASSWORD = 'Upgrade-Smoke-Synthetic-Master-Passphrase-2026!';

let pass = 0, fail = 0;
const servers = [];
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
// 出错退出时也别留下孤儿实例
process.on('exit', () => { for (const s of servers) if (s?.child && s.child.exitCode === null) s.child.kill('SIGKILL'); });
const die = (msg) => { console.error(`[upgrade-smoke] ${msg}`); cleanup(); process.exit(2); };
const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30 });

// ---------- 「原有行没被改」的比对口径 ----------
/**
 * 升级时预期会变、但基线自己重启量不出来的列。只有这一处，写死：
 * 回填版本（services/work-item.ts 的 BACKFILL_VERSION）升了，新代码会把回填进度表那一行改成新版本、从头再补一遍，
 * version、phase、cursor 跟着变。只认这张表、这三列，而且只在 version 确实变大的时候；版本没变时这三列变了照样算改了。
 */
const UPGRADE_EXPECTED = { work_item_backfill: { cols: new Set(['version', 'phase', 'cursor']), when: (a, b) => Number.isFinite(Number(a.version)) && Number(b.version) > Number(a.version) } };
function upgradeExpected(t, a, b) {
  const e = UPGRADE_EXPECTED[t];
  return e && e.when(a, b) ? e.cols : null;
}
/** 一行里被改了的列：不算基线自己每次启动都会动的（volatile），也不算 upgradeExpected 放行的 */
function changedCols(t, a, b, volatile) {
  const expected = upgradeExpected(t, a, b);
  return Object.keys(a).filter((k) => !volatile?.has(k) && !expected?.has(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}
/** 逐表逐行比：返回第一处改动的说明，没改返回 [] */
function rowsChangedOf(digestBase, digestAfter, volatileTables, volatileCols) {
  const out = [];
  for (const t of Object.keys(digestBase)) {
    if (volatileTables.includes(t)) continue;
    const a = digestBase[t], b = digestAfter[t] ?? [];
    const i = a.findIndex((r, k) => !b[k] || changedCols(t, r, b[k], volatileCols[t]).length > 0);
    if (i < 0) continue;
    if (!b[i]) { out.push(`${t} 第 ${i + 1} 行没了`); continue; }
    out.push(`${t} 第 ${i + 1} 行：` + changedCols(t, a[i], b[i], volatileCols[t]).map((k) => `${k} ${JSON.stringify(a[i][k])} → ${JSON.stringify(b[i][k])}`).join('，'));
  }
  return out;
}

/**
 * 基线之后有意换过定义的触发器（#1381：主键不是行号本身的表，防覆盖连隐含行号一起比；#1427：更新守护连行号一起比、提案流转守护连操作号一起比）。只有这一处，写死、与实现独立列出：
 * 只放行换成下面这一版原文，换成别的样子、或者没了，照样算改了。
 */
const ownKeyNoReplace = (table, key, message) => `trigger|${table}|CREATE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS (SELECT 1 FROM ${table} WHERE (${key}) OR rowid = NEW.rowid)
  BEGIN SELECT RAISE(ABORT, '${message}'); END`;
const fixedKeys = (name, table, when, message) => `trigger|${table}|CREATE TRIGGER ${name} BEFORE UPDATE ON ${table} WHEN ${when}
  BEGIN SELECT RAISE(ABORT, '${message}'); END`;
const UPGRADE_REDEFINED = {
  work_items_no_rekey: fixedKeys('work_items_no_rekey', 'work_items', 'NEW.id IS NOT OLD.id OR NEW.rowid IS NOT OLD.rowid', '事项不删除，id 也不能改'),
  areas_no_rekey: fixedKeys('areas_no_rekey', 'areas', 'NEW.id IS NOT OLD.id OR NEW.rowid IS NOT OLD.rowid', '领域标识建好不改'),
  report_dimensions_fixed: fixedKeys('report_dimensions_fixed', 'report_dimensions', 'NEW.id IS NOT OLD.id OR NEW.area_id IS NOT OLD.area_id OR NEW.rowid IS NOT OLD.rowid', '报告维度的标识和所属领域建好不改'),
  person_delegations_frozen: `trigger|person_delegations|CREATE TRIGGER person_delegations_frozen BEFORE UPDATE ON person_delegations
  WHEN NEW.rowid IS NOT OLD.rowid OR NEW.id IS NOT OLD.id OR NEW.principal_id IS NOT OLD.principal_id OR NEW.assignment_id IS NOT OLD.assignment_id OR NEW.host IS NOT OLD.host
    OR NEW.team IS NOT OLD.team OR NEW.seat IS NOT OLD.seat OR NEW.seat_id IS NOT OLD.seat_id OR NEW.scopes IS NOT OLD.scopes OR NEW.benches IS NOT OLD.benches
    OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at OR OLD.revoked_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'person_delegations 只能撤销，签发时的内容不改'); END`,
  report_governance_transition: `trigger|report_governance_proposals|CREATE TRIGGER report_governance_transition BEFORE UPDATE ON report_governance_proposals
  WHEN NEW.id IS NOT OLD.id OR NEW.session_id IS NOT OLD.session_id OR NEW.principal_id IS NOT OLD.principal_id
    OR NEW.op IS NOT OLD.op OR NEW.target_key IS NOT OLD.target_key OR NEW.idempotency_key IS NOT OLD.idempotency_key
    OR NEW.request_sha256 IS NOT OLD.request_sha256 OR NEW.snapshot_sha256 IS NOT OLD.snapshot_sha256
    OR NEW.frozen IS NOT OLD.frozen OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
    OR (OLD.operation_id IS NOT NULL AND (NEW.operation_id IS NOT OLD.operation_id OR
       NEW.confirmed_by IS NOT OLD.confirmed_by OR NEW.confirming_at IS NOT OLD.confirming_at))
    OR NOT ((OLD.status = 'pending' AND NEW.status IN ('confirming', 'rejected', 'withdrawn', 'expired', 'conflict')) OR
            (OLD.status = 'confirming' AND NEW.status IN ('confirmed', 'conflict')))
    OR EXISTS (SELECT 1 FROM report_governance_proposals p WHERE p.operation_id = NEW.operation_id AND p.id <> OLD.id)
  BEGIN SELECT RAISE(ABORT, '报告治理提案不可改写冻结值或越过确认状态'); END`,
  work_items_no_replace: ownKeyNoReplace('work_items', 'id = NEW.id', '事项不删除，也不能用同一个 id 覆盖'),
  work_item_requests_no_replace: ownKeyNoReplace('work_item_requests', 'requester = NEW.requester AND idem_key = NEW.idem_key', 'work_item_requests 只增不改'),
  work_item_closure_batches_no_replace: ownKeyNoReplace('work_item_closure_batches', 'batch = NEW.batch AND action = NEW.action', 'work_item_closure_batches 只增不改'),
  sop_run_closure_batches_no_replace: ownKeyNoReplace('sop_run_closure_batches', 'batch = NEW.batch AND action = NEW.action', 'sop_run_closure_batches 只增不改'),
  areas_no_replace: ownKeyNoReplace('areas', 'id = NEW.id', '领域不删除，也不能用同一个标识覆盖'),
  area_specs_no_replace: ownKeyNoReplace('area_specs', 'area_id = NEW.area_id AND version = NEW.version', '规范版本不能覆盖'),
  report_dimensions_no_replace: ownKeyNoReplace('report_dimensions', 'id = NEW.id', '报告维度不删除，也不能用同一个标识覆盖'),
  report_templates_no_replace: ownKeyNoReplace('report_templates', 'dimension_id = NEW.dimension_id AND version = NEW.version', '模板版本不能覆盖'),
  report_template_reviews_no_replace: ownKeyNoReplace('report_template_reviews', 'dimension_id = NEW.dimension_id AND version = NEW.version', '一版只复核一次'),
  report_template_owner_exemptions_no_replace: ownKeyNoReplace('report_template_owner_exemptions', 'dimension_id = NEW.dimension_id AND version = NEW.version', '属主豁免记录不能覆盖'),
};
/**
 * 整表重建后只换了缩进的触发器：team_events 放宽事件种类时整表迁移（#1249、#1269），同样的触发器按另一种缩进重建。
 * 只认这三条、只忽略每行开头的缩进；别的字符变了、换行没了、触发器没了，照样算改了。
 */
const REINDENTED_BY_REBUILD = new Set(['team_events_no_update', 'team_events_no_delete', 'team_events_no_replace']);
const unindent = (sql) => String(sql).replace(/\r?\n[ \t]*/g, '\n');
const onlyReindented = (n, a, b) => REINDENTED_BY_REBUILD.has(n) && unindent(a) === unindent(b);
/**
 * 有意撤掉的索引：没有一处查询用它，每次写入却要多写一遍。只有这一处，写死名字和当时的定义、与实现独立列出：
 * 升级后必须真的没了；名单外的索引没了，照样算改了。
 */
const RETIRED_INDEXES = { idx_mcp_calls_session: 'index|mcp_calls|CREATE INDEX idx_mcp_calls_session ON mcp_calls (session_name, at)' };
const retiredIndexGone = (n, a, b) => Object.hasOwn(RETIRED_INDEXES, n) && a === RETIRED_INDEXES[n] && b === undefined;
/** 基线里的索引、触发器、视图哪些变了（没了且不是有意撤掉的索引，或者定义变了且不是上面写死的那一版、也不只是重建时换了缩进） */
function objectsChanged(beforeNamed, afterNamed) {
  return Object.keys(beforeNamed).filter((n) => afterNamed[n] !== beforeNamed[n] && !retiredIndexGone(n, beforeNamed[n], afterNamed[n]) && !(Object.hasOwn(UPGRADE_REDEFINED, n) && afterNamed[n] === UPGRADE_REDEFINED[n]) && !onlyReindented(n, beforeNamed[n], afterNamed[n]));
}

/**
 * 清退后删掉的表（部门清退 2c，属主 2026-12-21，docs/domains-step1.md 第六之二节）。只有这一处，写死、与实现独立列出：
 * 表名 → 存档的 subject。名单里的表可以在升级后没了，条件是升级后 retired_archives 里这个 subject 最新一份存档的行，
 * 逐行就是基线库里这张表的行（顺序不论）；表没了，它的索引、触发器随表一起没了，行比对、行数比对也不再算它。名单外的表照旧只加不删。
 */
const RETIRED_TABLES = { departments: 'departments', department_members: 'departments', dept_lead_grants: 'departments' };
/** 名单里基线有、升级后没了的表 → 存档对不对得上。latest：subject → 最新一份存档的 payload（解出来的对象），没有存档给 null */
function retiredDrops(beforeTables, afterTables, digest, latest) {
  const norm = (rows) => JSON.stringify((rows ?? []).map((r) => JSON.stringify(r)).sort());
  const out = {};
  for (const [t, subject] of Object.entries(RETIRED_TABLES)) {
    if (!beforeTables.includes(t) || afterTables.includes(t)) continue;
    const rows = latest?.[subject]?.[t];
    out[t] = Array.isArray(rows) && norm(rows) === norm(digest[t]);
  }
  return out;
}
/** 升级后没了、又不是「名单里且存档对得上」的表 */
const droppedTablesOf = (beforeTables, afterTables, retiredOk) => beforeTables.filter((t) => !afterTables.includes(t) && retiredOk[t] !== true);
function latestArchives(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out = {};
    for (const subject of new Set(Object.values(RETIRED_TABLES))) {
      try { const r = db.prepare('SELECT payload FROM retired_archives WHERE subject = ? ORDER BY id DESC LIMIT 1').get(subject); out[subject] = r ? JSON.parse(r.payload) : null; } catch { out[subject] = null; }
    }
    return out;
  } finally { db.close(); }
}

// 台库匿名守卫按具名契约核对；与实现独立列出，不能用实现自己的清单证明自己没有漏项。
const expectedBenchProbes = [
  'market.bench-views.anonymous-read',
  'market.bench-views.anonymous-write',
  'market.bench-views.var-render-anonymous',
  'market.bench-views.table-export-anonymous',
  'market.bench-views.table-row-anonymous',
  'market.bench-views.report-image-anonymous',
  'market.bench-views.report-generate-anonymous',
  'market.bench-views.anonymous-stop-report',
  'market.bench-views.anonymous-dataset-description',
];
function benchRows(probe) { return (Array.isArray(probe?.rows) ? probe.rows : []).filter((r) => String(r?.id).startsWith('market.bench-views.')); }
function benchProbesPassed(probe) {
  const rows = benchRows(probe);
  return rows.length === expectedBenchProbes.length && expectedBenchProbes.every((id) => {
    const matches = rows.filter((r) => r.id === id);
    return matches.length === 1 && matches[0].verdict === 'pass' && matches[0].status === 401;
  });
}

if (argv.includes('--selftest')) {
  let ok = 0, bad = 0;
  const t = (label, got, want) => { const pass = (got.length > 0) === want; if (pass) ok++; else bad++; console.log(`  ${pass ? '✓' : '✗'} ${label}${pass ? '' : `（${JSON.stringify(got)}）`}`); };
  const bf = (o) => ({ id: 1, version: 6, status: 'done', phase: 'incremental', cursor: 74, batches: 3, events: 74, log_mark: 0, dirty: 0, updated_at: 'x', ...o });
  const vol = { work_item_backfill: new Set(['events', 'updated_at']) };
  const run = (base, after, extra = {}) => rowsChangedOf({ work_item_backfill: [base], ...extra.base }, { work_item_backfill: [after], ...extra.after }, [], vol);
  t('回填版本升了（6 → 8），version、phase、cursor 跟着变：放行', run(bf(), bf({ version: 8, phase: 'full', cursor: 24, events: 0, updated_at: 'y' })), false);
  t('版本没升、cursor 变了：算改了', run(bf(), bf({ cursor: 24 })), true);
  t('版本没升、phase 变了：算改了', run(bf(), bf({ phase: 'full' })), true);
  t('版本降了（8 → 6），三列跟着变：算改了', run(bf({ version: 8 }), bf({ version: 6, phase: 'full', cursor: 0 })), true);
  t('版本升了，但别的列（status）也变了：算改了', run(bf(), bf({ version: 8, phase: 'full', cursor: 24, status: 'running' })), true);
  t('版本升了，batches 变了：算改了（只放三列）', run(bf(), bf({ version: 8, batches: 0 })), true);
  t('别的表的同名列（version、phase、cursor）变了：算改了', run(bf(), bf(), { base: { other_progress: [{ id: 1, version: 1, phase: 'a', cursor: 1 }] }, after: { other_progress: [{ id: 1, version: 2, phase: 'b', cursor: 2 }] } }), true);
  t('原有行没了：算改了', rowsChangedOf({ work_item_backfill: [bf()] }, { work_item_backfill: [] }, [], vol), true);
  t('什么都没变：不算', run(bf(), bf()), false);
  // Frozen observed contract, independent of the implementation's expected-ID list above.
  const goodRows = ['anonymous-read', 'anonymous-write', 'var-render-anonymous', 'table-export-anonymous', 'table-row-anonymous', 'report-image-anonymous', 'report-generate-anonymous', 'anonymous-stop-report', 'anonymous-dataset-description']
    .map((name) => ({ id: 'market.bench-views.' + name, verdict: 'pass', status: 401 }));
  const probes = (label, rows, want) => t(label, benchProbesPassed({ rows }) ? [] : ['probe contract mismatch'], !want);
  probes('九条具名匿名守卫都通过且401：放行', goodRows, true);
  probes('probe顺序变化、夹着其他域：仍放行', [...goodRows].reverse().concat({ id: 'market.other', verdict: 'pass', status: 200 }), true);
  for (let i = 0; i < goodRows.length; i++) {
    const id = goodRows[i].id;
    probes('漏了具名守卫：' + id, goodRows.filter((_, n) => n !== i), false);
    probes('相同条数但id错了：' + id, goodRows.map((r, n) => n === i ? { ...r, id: 'market.bench-views.unexpected' } : r), false);
    probes('具名守卫失败：' + id, goodRows.map((r, n) => n === i ? { ...r, verdict: 'fail' } : r), false);
    probes('具名守卫HTTP200：' + id, goodRows.map((r, n) => n === i ? { ...r, status: 200 } : r), false);
  }
  probes('重复条目不能掩盖缺少的id', [goodRows[0], goodRows[0], ...goodRows.slice(2)], false);
  probes('多一条台库守卫不静默放行', [...goodRows, { id: 'market.bench-views.unexpected', verdict: 'pass', status: 401 }], false);
  probes('空答复拒绝', [], false);
  t('probe列表不是数组拒绝', benchProbesPassed({ rows: 'not-an-array' }) ? [] : ['bad probe rows'], true);
  {
    const name = 'work_items_no_replace', next = UPGRADE_REDEFINED[name], old = 'trigger|work_items|CREATE TRIGGER work_items_no_replace OLD';
    t('写死的那条换成写死的新定义：放行', objectsChanged({ [name]: old }, { [name]: next }), false);
    t('写死的那条换成别的定义：算改了', objectsChanged({ [name]: old }, { [name]: old + ' x' }), true);
    t('写死的那条没了：算改了', objectsChanged({ [name]: old }, {}), true);
    t('别的触发器换成同一段文字：算改了', objectsChanged({ other: old }, { other: next }), true);
    t('没写死的对象定义变了：算改了', objectsChanged({ idx: 'index|t|a' }, { idx: 'index|t|b' }), true);
    const [gone, was] = Object.entries(RETIRED_INDEXES)[0];
    t('有意撤掉的索引没了：放行', objectsChanged({ [gone]: was }, {}), false);
    t('有意撤掉的索引换成别的定义：算改了', objectsChanged({ [gone]: was }, { [gone]: was + ' x' }), true);
    t('同名、原来却不是那一版定义的没了：算改了', objectsChanged({ [gone]: was + ' x' }, {}), true);
    t('名单外的索引没了：算改了', objectsChanged({ idx_other: was }, {}), true);
  }
  for (const name of ['team_events_no_update', 'team_events_no_delete', 'team_events_no_replace']) {
    const a = `trigger|team_events|CREATE TRIGGER ${name} X ON team_events\n  BEGIN SELECT RAISE(ABORT, 'team_events 只增不改'); END`;
    const b = a.replace('\n  ', '\n        ');
    t(`${name} 重建后只换了缩进：放行`, objectsChanged({ [name]: a }, { [name]: b }), false);
    t(`${name} 报错文字里多一个空格：算改了`, objectsChanged({ [name]: a }, { [name]: b.replace('team_events 只增', 'team_events  只增') }), true);
    t(`${name} 动作换掉：算改了`, objectsChanged({ [name]: a }, { [name]: b.replace('RAISE(ABORT', 'RAISE(IGNORE') }), true);
    t(`${name} 换行没了：算改了`, objectsChanged({ [name]: a }, { [name]: a.replace('\n  ', ' ') }), true);
    t(`${name} 没了：算改了`, objectsChanged({ [name]: a }, {}), true);
    t(`别的触发器同样只换缩进（对照 ${name}）：算改了`, objectsChanged({ other: a }, { other: b }), true);
  }
  {
    const dep = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }];
    const drop = (latest, digest = { departments: dep }) => droppedTablesOf(['departments', 'kept'], ['kept'], retiredDrops(['departments', 'kept'], ['kept'], digest, latest));
    t('清退名单里的表没了、最新一份存档逐行对得上（顺序不论）：放行', drop({ departments: { departments: [dep[1], dep[0]] } }), false);
    t('清退名单里的表没了、存档里少一行：算删了表', drop({ departments: { departments: [dep[0]] } }), true);
    t('清退名单里的表没了、存档里一行的值不一样：算删了表', drop({ departments: { departments: [dep[0], { id: 'b', name: '丙' }] } }), true);
    t('清退名单里的表没了、存档里多一行：算删了表', drop({ departments: { departments: [...dep, { id: 'c', name: '丁' }] } }), true);
    t('清退名单里的表没了、没有存档：算删了表', drop({ departments: null }), true);
    t('清退名单里的表没了、存档里没有这张表：算删了表', drop({ departments: { department_members: [] } }), true);
    t('名单外的表没了：算删了表', droppedTablesOf(['other'], [], retiredDrops(['other'], [], { other: [] }, { departments: { other: [] } })), true);
    t('清退名单里的表还在：不用核，也不算删了表', droppedTablesOf(['departments'], ['departments'], retiredDrops(['departments'], ['departments'], { departments: dep }, {})), false);
  }
  for (const { label, passed } of baseResolutionChecks()) t(label, passed ? [] : ['baseline lookup mismatch'], false);
  console.log(`\nupgrade-smoke 自检：${ok} 过，${bad} 没过`);
  process.exit(bad ? 1 : 0);
}

// ---------- 准备：基线代码 ----------
function resolveBase(ref, gitRun) {
  let r = gitRun('rev-parse', '--verify', `${ref}^{commit}`);
  if (r.status !== 0 && ref.startsWith('origin/')) {
    gitRun('fetch', '--no-tags', 'origin', `${ref.slice('origin/'.length)}:refs/remotes/${ref}`);
    r = gitRun('rev-parse', '--verify', `${ref}^{commit}`);
  } else if (r.status !== 0 && /^[0-9a-f]{40}$/.test(ref)) {
    // 缺完整提交号时普通取回对象，保持共享 Git 目录的历史边界。
    gitRun('fetch', '--no-tags', 'origin', ref);
    r = gitRun('rev-parse', '--verify', `${ref}^{commit}`);
  }
  return r.status === 0 ? r.stdout.trim() : null;
}
/** 用本任务的普通本地仓和两棵关联工作树核对真实 Git 对象和浅状态。 */
function baseResolutionChecks() {
  mkdirSync(join(ROOT, 'tmp'), { recursive: true });
  const fixture = mkdtempSync(join(ROOT, 'tmp', 'upgrade-smoke-base-'));
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'file' };
  const run = (cwd, ...args) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  const must = (cwd, ...args) => {
    const r = run(cwd, ...args);
    if (r.status !== 0) throw new Error('合成 Git 操作失败：' + args.join(' ') + '\n' + r.stderr);
    return r.stdout.trim();
  };
  const commit = (cwd, name) => {
    must(cwd, '-c', 'user.name=Upgrade Smoke', '-c', 'user.email=upgrade-smoke@example.invalid', 'commit', '--allow-empty', '-m', name);
    return must(cwd, 'rev-parse', 'HEAD');
  };
  const checks = [];
  const test = (label, passed) => checks.push({ label, passed });
  try {
    const remote = join(fixture, 'upstream'), shared = join(fixture, 'shared'), linked = join(fixture, 'linked');
    must(fixture, 'init', '--initial-branch=main', '--object-format=sha1', remote);
    const common = commit(remote, 'seed');
    must(fixture, 'clone', '--no-local', '--single-branch', '--branch', 'main', remote, shared);
    must(shared, 'worktree', 'add', '--detach', linked, 'HEAD');
    const commonDir = must(linked, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const full = () => commonDir === must(shared, 'rev-parse', '--path-format=absolute', '--git-common-dir')
      && !existsSync(join(commonDir, 'shallow')) && !existsSync(join(commonDir, 'shallow.lock'))
      && [shared, linked].every(cwd => must(cwd, 'rev-parse', '--is-shallow-repository') === 'false');
    must(remote, 'switch', '-c', 'release/example');
    const branchParent = commit(remote, 'release parent');
    const branchTip = commit(remote, 'release baseline');
    must(remote, 'switch', '-c', 'raw-only', common);
    const rawParent = commit(remote, 'raw parent');
    const rawTip = commit(remote, 'raw baseline');
    const calls = [];
    const linkedGit = (...args) => {
      calls.push(args);
      // 即使将来回归，也不让测试实际执行浅取。成功仍要由真实普通 fetch 获得。
      if (args[0] === 'fetch' && args.some(a => /^--(?:depth|deepen|shallow|unshallow)/.test(a))) return { status: 1 };
      return run(linked, ...args);
    };
    test('已有基线直接解析，无需 fetch', resolveBase('HEAD', linkedGit) === common && calls.every(a => a[0] !== 'fetch'));
    test('关联工作树初始无缺引用对应的对象，也未浅取', full()
      && run(linked, 'rev-parse', '--verify', 'origin/release/example').status !== 0
      && run(linked, 'cat-file', '-e', rawTip).status !== 0
      && run(linked, 'cat-file', '-e', branchTip).status !== 0);
    const branch = resolveBase('origin/release/example', linkedGit);
    test('缺远端分支时取回引用和祖先，共享仓仍非浅', branch === branchTip && full()
      && run(shared, 'merge-base', '--is-ancestor', branchParent, branchTip).status === 0
      && must(shared, 'merge-base', 'HEAD', branchTip) === common);
    const sha = resolveBase(rawTip, linkedGit);
    test('缺完整提交号时取回提交和祖先，共享仓仍非浅', sha === rawTip && full()
      && run(shared, 'merge-base', '--is-ancestor', rawParent, rawTip).status === 0
      && must(shared, 'merge-base', 'HEAD', rawTip) === common);
    test('远端缺引用返回缺材料，共享仓仍非浅', resolveBase('origin/missing', linkedGit) === null && full());
    const scripts = join(linked, 'scripts');
    mkdirSync(join(scripts, 'lib'), { recursive: true });
    const script = join(scripts, 'upgrade-smoke.mjs');
    copyFileSync(fileURLToPath(import.meta.url), script);
    copyFileSync(fileURLToPath(import.meta.resolve('./lib/free-port.mjs')), join(scripts, 'lib/free-port.mjs')); // 它引用的共享件一起抄
    const missing = spawnSync(process.execPath, [script, '--base', 'missing-local-ref'], { cwd: linked, env, encoding: 'utf8' });
    test('缺基线的 CLI 保持退出 2，未进入解包或启动', missing.status === 2 && missing.stderr.includes('取不到基线 missing-local-ref') && missing.stdout === '' && full());
    return checks;
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

function extractBase(sha, dir) {
  mkdirSync(dir, { recursive: true });
  const tar = spawnSync('git', ['archive', '--format=tar', sha], { cwd: ROOT, maxBuffer: 1 << 30 });
  if (tar.status !== 0) die(`git archive ${sha} 失败`);
  const x = spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout });
  if (x.status !== 0) die('解包基线失败');
  const same = (f) => existsSync(join(dir, f)) && existsSync(join(ROOT, f)) && readFileSync(join(dir, f), 'utf8') === readFileSync(join(ROOT, f), 'utf8');
  if (['pnpm-lock.yaml', 'package.json', 'server/package.json', 'web/package.json'].every(same)) {
    for (const d of ['node_modules', 'server/node_modules', 'web/node_modules']) if (existsSync(join(ROOT, d))) symlinkSync(join(ROOT, d), join(dir, d));
    return 'shared';
  }
  const inst = spawnSync('pnpm', ['install', '--frozen-lockfile'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: 'true' } });
  if (inst.status !== 0) die(`基线的依赖装不上：${(inst.stderr || inst.stdout).slice(-400)}`);
  return 'installed';
}

// ---------- 实例 ----------
const sandboxEnv = (extra) => ({
  PATH: process.env.PATH, HOME: join(OUT, 'home'), DSH_HOME: join(OUT, 'home', '.dsh'), YGL_HOME: join(OUT, 'home', '.ygl'), TMPDIR: join(OUT, 'tmp'),
  ADMIN_TOKEN: ADMIN, ...extra,
});
async function startServer(tree, data, label, extraEnv = {}) {
  const port = await freePort();
  let log = '';
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: join(tree, 'server'), env: sandboxEnv({ PORT: String(port), DATA_DIR: data, ...extraEnv }), stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += String(d); }); child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  for (;;) {
    if (child.exitCode !== null) return { ok: false, label, log, base, child, ms: Date.now() - t0 };
    // 自检没过时 /api/health 一直是 503（入口关着）；自检跑完了（at 有值）就算起来了，过没过由后面的检查判
    try { const r = await fetch(`${base}/api/health`); if (r.status === 200) break; if (r.status === 503 && (await r.json().catch(() => null))?.self_probe?.at) break; } catch { /* 还没起来 */ }
    if (Date.now() - t0 > 180_000) { child.kill('SIGKILL'); return { ok: false, label, log, base, child, ms: Date.now() - t0 }; }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { ok: true, label, log: () => log, base, child, ms: Date.now() - t0 };
}
async function stopServer(s) {
  if (!s?.child || s.child.exitCode !== null) return;
  s.child.kill('SIGTERM');
  await new Promise((r) => { const t = setTimeout(() => { s.child.kill('SIGKILL'); r(); }, 8000); s.child.once('exit', () => { clearTimeout(t); r(); }); });
}
const H = { 'x-admin-token': ADMIN, 'sec-fetch-site': 'same-origin' };
async function call(base, method, path, body, headers = H) {
  let r;
  try { r = await fetch(base + path, { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined }); } catch (e) { return { status: 0, body: { error: String(e?.cause?.code ?? e) } }; }
  let json = null; try { json = await r.json(); } catch { /* 不是 JSON */ }
  return { status: r.status, body: json };
}
const selfProbe = async (base) => (await call(base, 'GET', '/api/health')).body?.self_probe ?? null;
/** 事项回填若在后台跑（/api/health 报 work_items_backfill.state），等它停下再看库，最多 30 秒；同步回填的版本不报这个字段，直接返回 */
async function waitBackfill(base) {
  for (let i = 0; i < 150; i++) { const st = (await call(base, 'GET', '/api/health')).body?.work_items_backfill?.state; if (st === undefined || st === null || st === 'done' || st === 'failed') return; await new Promise((r) => setTimeout(r, 200)); }
}

// ---------- 库的读法 ----------
function schemaOf(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const cols = Object.fromEntries(tables.map((t) => [t, db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => ({ name: c.name, decl: `${c.type}|${c.notnull}|${c.dflt_value}|${c.pk}` }))]));
    const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
    const counts = Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
    // 索引、触发器、视图按名字记定义（sqlite_ 开头的自动索引没有定义，随表走）
    const named = Object.fromEntries(objects.filter((o) => o.type !== 'table').map((o) => [o.name, `${o.type}|${o.tbl_name}|${o.sql}`]));
    const itemIds = tables.includes('work_items') ? db.prepare('SELECT id FROM work_items ORDER BY id').all().map((r) => r.id) : [];
    return { tables, cols, objects: JSON.stringify(objects), counts, named, itemIds };
  } finally { db.close(); }
}
/** 原有行的内容：只取 cols 里的列（基线的列）、按 rowid 取前 limits[t] 行（基线时的行数） */
function rowDigests(file, cols, limits) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out = {};
    for (const [t, cs] of Object.entries(cols)) {
      const sel = cs.map((c) => `"${c.name}"`).join(', ');
      let rows;
      try { rows = db.prepare(`SELECT ${sel} FROM "${t}" ORDER BY rowid LIMIT ?`).all(limits[t]); } catch { rows = db.prepare(`SELECT ${sel} FROM "${t}"`).all(); }
      out[t] = rows.map((r) => JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? String(v) : v))));
    }
    return out;
  } finally { db.close(); }
}

// ---------- 合成数据（用基线自己的库模块写；只写基线库里存在的列，换基线也能跑） ----------
const SEED = (baseTree) => `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
const at = (p) => ${JSON.stringify(pathToFileURL(baseTree).href)} + '/' + p;
const { db } = await import(at('server/src/db.ts'));
try { (await import(at('server/src/workbench-events.ts'))).initWorkbenchEvents?.(); } catch { /* 基线没有就算了 */ }
const DATA = process.env.DATA_DIR;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const cols = new Map();
const has = (t) => { if (!cols.has(t)) cols.set(t, new Set(db.prepare('PRAGMA table_info("' + t + '")').all().map((c) => c.name))); return cols.get(t).size > 0; };
let written = 0;
const ins = (t, row) => { if (!has(t)) return null; const c = cols.get(t); const ks = Object.keys(row).filter((k) => c.has(k)); const r = db.prepare('INSERT INTO "' + t + '" (' + ks.map((k) => '"' + k + '"').join(', ') + ') VALUES (' + ks.map(() => '?').join(', ') + ')').run(...ks.map((k) => row[k])); written++; return Number(r.lastInsertRowid); };
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const wb = [];
for (let i = 1; i <= 8; i++) wb.push(ins('workbenches', { name: '合成台' + i, url: 'http://127.0.0.1:' + (18000 + i) + '/', type: 'web', category: '合成', tags: '["syn"]', enabled: 1, health_path: '/', sort: i }));
ins('cockpits', { name: '合成驾驶舱', description: 'upgrade-smoke', layout_config: JSON.stringify({ panels: wb.slice(0, 2).map((id, i) => ({ i: String(id), workbenchId: id, x: i * 6, y: 0, w: 6, h: 4 })) }) });
for (const [slug, kind] of [['syn-form', 'app'], ['syn-board', 'app'], ['syn-intake', 'sop']]) {
  const id = ins('apps', { slug, title: '合成 ' + slug, description: 'upgrade-smoke', created_by: 'mcp:synthetic', active_version: 1, status: 'published', kind, source_repo: 'example/synthetic', source_path: slug, a2a_node8: randomBytes(4).toString('hex') });
  ins('app_versions', { app_id: id, version: 1, file_count: 1, total_bytes: 64, created_by: 'mcp:synthetic', changelog: '合成', source_commit: randomBytes(20).toString('hex') });
  const dir = join(DATA, 'apps', slug, 'v1'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head><title>' + slug + '</title></head><body>synthetic</body></html>\\n');
  ins('workbenches', { name: '合成 ' + slug, url: (kind === 'sop' ? '/sop/' : '/apps/') + slug + '/', type: 'market-app', enabled: 1, sort: 50 });
}
for (let i = 0; i < 20; i++) ins('app_data', { app_slug: 'syn-form', data: JSON.stringify({ n: i }), created_by: '填表人' + (i % 4), idempotency_key: i % 5 === 0 ? 'idem-' + i : '' });
ins('bindings', { target_type: 'app', target_slug: 'syn-form', agent_node: 'syn/1a2b3c4d', direction: 'notify', mode: 'read', notify_url: 'http://127.0.0.1:9/notify', created_by: 'mcp:synthetic' });
for (let i = 1; i <= 3; i++) {
  const sid = ins('skills', { slug: 'syn-skill-' + i, name: '合成技能' + i, layer: 1, layer_name: '基础', description: 'upgrade-smoke', author: 'synthetic', source: 'upload', active_version: 1 });
  const snap = join(DATA, 'skills', 'syn-skill-' + i, 'v1'); mkdirSync(snap, { recursive: true }); writeFileSync(join(snap, 'SKILL.md'), '# synthetic\\n');
  ins('skill_versions', { skill_id: sid, version: 1, changelog: '合成', tree_digest: sha('s' + i), file_count: 1, total_bytes: 12, snapshot_path: snap, reviewed_by: 'synthetic' });
}
const runs = [];
for (let i = 0; i < 12; i++) runs.push(ins('sop_runs', { sop_slug: i % 3 ? 'task-center' : 'syn-intake', sop_version: 1, status: i % 4 ? 'finished' : 'running', started_by: '提单人' + (i % 3), data: JSON.stringify({ intake: { title: '合成需求 ' + i } }), upload_token: randomBytes(32).toString('hex') }));
const tasks = [];
for (let i = 0; i < 8; i++) { const t = ins('tasks', { title: '合成任务 ' + i, kind: '录入', payload_json: '{}', status: i % 4 === 3 ? 'withdrawn' : 'published', material_sha256: sha('t' + i), published_at: now(), published_by: '发布人' + (i % 2), enabled: 1, agent_dispatch_enabled: i % 2, created_by: 'human:发布人' + (i % 2), intake_run_id: runs[i], template_version: 1 }); tasks.push(t); ins('task_events', { task_id: t, type: 'published', actor: 'human:发布人' + (i % 2), actor_kind: 'human', payload_json: '{}' }); }
const log = (eid, did, action, detail = {}) => ins('workbench_event_log', { event_id: eid, delivery_id: did, actor: 'market', action, detail: JSON.stringify(detail) });
const states = ['held', 'pending', 'sent', 'accept', 'ask', 'decline', 'dead', 'cancelled'];
let events = 0; const itemEvents = [];
for (let i = 0; i < 24; i++) {
  const eid = 'wbe-' + randomBytes(8).toString('hex'); const app = i % 4 === 3; events++;
  if (!app) itemEvents.push(eid); // 合成规则：task-center 已验证且可派发，app-data 只通知
  ins('workbench_events', { event_id: eid, source: app ? 'app-data' : 'task-center', workbench: app ? 'syn-form' : 'syn-intake', item: app ? 'item:' + i : 'task:' + tasks[i % tasks.length], context_id: 'ctx-' + i, submitter_kind: app ? 'unverified' : 'human', submitter: app ? '填表人' + (i % 4) : 'human:发布人' + (i % 2), form_version: app ? null : 1, data_sha256: sha('e' + i), dispatch: app ? 0 : 1, routed: i === 0 ? 'unrouted' : 'target' });
  log(eid, null, 'recorded', { source: app ? 'app-data' : 'task-center', routed: 'target', submitter_kind: app ? 'unverified' : 'human', targets: 1 });
  if (i === 0) continue;
  const st = states[i % states.length]; const decided = ['accept', 'ask', 'decline'].includes(st);
  const did = ins('workbench_event_deliveries', { event_id: eid, target_team: 'syn/1a2b3c4d', target_url: 'http://127.0.0.1:9/notify', caller_session: 'market/synthetic', status: decided ? 'sent' : st, message: st === 'pending' || st === 'held' ? '{}' : '', attempts: st === 'dead' ? 8 : 1, reply_token_sha256: app ? '' : sha('r' + i), decision: decided ? st : '', decision_reason: st === 'ask' ? '要哪个店铺？' : '', decided_by: decided ? 'syn-receiver' : '', decided_at: decided ? now() : '', sent_at: decided || st === 'sent' ? now() : '' });
  log(eid, did, st === 'held' ? 'held' : 'queued', { target_team: 'syn/1a2b3c4d' });
  if (decided || st === 'sent') log(eid, did, 'sent');
  if (st === 'dead') log(eid, did, 'dead', { error: 'synthetic' });
  if (st === 'cancelled') log(eid, did, 'cancelled', { reason: 'task withdrawn' });
  if (decided) log(eid, did, 'decision:' + st, { reason: st === 'ask' ? '要哪个店铺？' : '', ref: '' });
}
for (const [slug, status] of [['syn-form', 'pending'], ['syn-board', 'approved']]) ins('change_requests', { kind: 'app', slug, op: 'rollback', target_version: 1, reason: '合成', source: 'mcp', requested_by: 'mcp:synthetic', status });
const sess = [1, 2, 3].map((i) => ins('mcp_sessions', { name: 'syn-session-' + i, token_sha256: sha('tok' + i), grants: JSON.stringify(i === 1 ? ['workbench_list'] : []) }));
ins('mcp_access_requests', { session_id: sess[0], tools: '["app_sync"]', reason: '合成', status: 'pending' });
const board = ins('workbenches', { name: '看板', url: '/owner-pending', type: 'web', enabled: 1 });
for (const [key, kind, value, by] of [['config.owner', 'const', { owner_login: 'boss' }, 'odoo:boss'], ['item.1', 'var', { no: 1, question: '合成问题' }, 'mcp:writer'], ['answer.1', 'const', { summary: '答了' }, 'odoo:boss']]) {
  ins('workbench_vars', { workbench_id: board, key, kind, value: JSON.stringify(value), revision: 1, updated_by: by, owner: kind === 'const' ? by : '' });
  ins('workbench_var_audit', { workbench_id: board, key, action: 'create', actor: by, kind, old_revision: 0, new_revision: 1, new_sha256: sha(JSON.stringify(value)) });
}
// 部门（清退前的老样子；基线库里没有这几张表就跳过）：本检出升级时整表存进只读存档再删表（部门清退 2c），下面核对存档逐行就是这几行
ins('departments', { id: 'syn-sales', name: '合成销售', created_at: 1, updated_at: 1 });
ins('departments', { id: 'syn-ops', name: '合成运营', created_at: 1, updated_at: 1 });
ins('department_members', { department_id: 'syn-sales', principal_id: 'user:syn-member', created_by: 'cli', created_at: 1 });
ins('dept_lead_grants', { department_id: 'syn-sales', grant_id: 1, principal_id: 'user:syn-lead', created_at: 1 });
console.log('SEEDED ' + JSON.stringify({ rows: written, events, itemEvents }));
`;

// ---------- 台库（数据视图）：用本检出自己的服务模块读写，实例停着的时候跑 ----------
// 入口要登录的人才进得来，冒烟里没有登录提供方；这里看的是库文件经得起回滚和再上线，不是入口的权限（那个由入口的对抗组看）
const BENCH = (headTree, mode) => `
const at = (p) => ${JSON.stringify(pathToFileURL(headTree).href)} + '/' + p;
const { benchStore, closeBenchStores } = await import(at('server/src/services/bench-store.ts'));
const { createBench, listBenches } = await import(at('server/src/services/bench-registry.ts'));
const ctx = (note) => ({ actor: 'user:upgrade-smoke', at: 1767225600000, note });
if (${JSON.stringify(mode)} === 'seed') {
  createBench({ slug: 'syn-bench', title: '合成台' }, 'user:upgrade-smoke', 1767225600000);
  const s = await benchStore('syn-bench');
  await s.defineDataset({ name: 'orders', title: '订单', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'region', type: 'text', label: '地区' }, { name: 'amount', type: 'decimal', label: '金额' }] }, ctx());
  await s.replace('orders', [{ id: 1, region: '东区', amount: 12.5 }, { id: 2, region: '南区', amount: 8 }, { id: 3, region: '东区', amount: 1 }], ctx());
  await s.snapshot('orders', ctx('升级冒烟留的'));
  await s.putView({ title: '合成台', views: [{ key: 'main', title: '总览', blocks: [{ type: 'table', query: { dataset: 'orders', sort: [{ col: 'id' }] } }] }] }, { ...ctx('首版'), base: 0 });
}
const s = await benchStore('syn-bench');
const out = {
  benches: listBenches().map((b) => b.slug),
  datasets: (await s.datasets()).map((d) => [d.name, d.version, d.row_count]),
  rows: (await s.query({ dataset: 'orders', sort: [{ col: 'id' }] })).rows,
  snapshots: (await s.snapshots('orders')).map((x) => [x.id, x.reason, x.row_count]),
  view: (({ version, active_version, content }) => ({ version, active_version, content }))(await s.getView()),
  render: (await s.renderView({})).blocks.map((b) => b.data?.rows?.length ?? null),
};
await closeBenchStores();
console.log('BENCH ' + JSON.stringify(out));
process.exit(0);
`;
function benchRun(mode) {
  const file = join(OUT, `bench-${mode}.mjs`); writeFileSync(file, BENCH(HEAD, mode));
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file], { cwd: HEAD, env: sandboxEnv({ DATA_DIR: DATA }), encoding: 'utf8', timeout: 120_000 });
  const m = /BENCH (.*)/.exec(r.stdout || '');
  return m ? { ok: true, json: m[1] } : { ok: false, json: '', err: (r.stderr || r.stdout || '').slice(-600) };
}
/** 台库文件的表结构（逐字）：再打开一次不该有任何变化 */
function benchSchema() {
  const file = join(DATA, 'bench-stores', 'syn-bench.sqlite');
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return JSON.stringify(db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()); } finally { db.close(); }
}

function cleanup() { if (!KEEP) rmSync(OUT, { recursive: true, force: true }); }

// ---------- 旧库升级：表早于某列，库模块要能打开并补上 ----------
// 不需要基线代码：先让本检出的库模块建一份完整的库，按需写一行种子数据，再把某一列（和它的索引）拆掉，还原成「列加进来之前」的旧表，然后再打开一次。
// 先建索引后补列、或者列只写进建表语句没写补列，在干净库上都看不出（建表自带列），只有旧表缺这一列时才露出来：前者抛 no such column，后者悄悄缺列。
function oldShapeCase({ dir: sub, setup = '', drop, absentSql, probe, expect }) {
  const dir = join(OUT, sub);
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'workbench-market.db');
  const open = () => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
    'const { db } = await import(' + JSON.stringify(pathToFileURL(join(HEAD, 'server', 'src', 'db.ts')).href) + ');' + probe],
    { cwd: join(HEAD, 'server'), env: sandboxEnv({ DATA_DIR: dir }), encoding: 'utf8', timeout: 120_000 });
  const first = open();
  if (first.status !== 0) return { ok: false, detail: '干净库都打不开：' + String(first.stderr).slice(-300) };
  const d = new DatabaseSync(file);
  try { if (setup) d.exec(setup); d.exec(drop); }
  catch (e) { d.close(); return { ok: false, detail: '拆列失败（夹具没立起来）：' + String(e?.message ?? e).slice(0, 200) }; }
  const stillThere = d.prepare(absentSql).get();
  d.close();
  if (stillThere) return { ok: false, detail: '夹具没立起来：列还在' };
  const second = open();
  const out = String(second.stdout).trim();
  return { ok: second.status === 0 && out === expect, detail: second.status === 0 ? out : String(second.stderr).split('\n').find((l) => /no such column|Error/.test(l))?.slice(0, 200) ?? String(second.stderr).slice(-300) };
}
// 决策卡表（#1107 B-2 加 assignee_principal）：列补上，索引在，而且索引列顺序是（assignee_principal, state）
const oldDecisionCardsCase = () => oldShapeCase({
  dir: 'old-cards',
  drop: 'DROP INDEX IF EXISTS idx_a2a_decision_cards_assignee; ALTER TABLE a2a_decision_cards DROP COLUMN assignee_principal;',
  absentSql: "SELECT 1 FROM pragma_table_info('a2a_decision_cards') WHERE name = 'assignee_principal'",
  probe: "const col = db.prepare(\"SELECT 1 FROM pragma_table_info('a2a_decision_cards') WHERE name = 'assignee_principal'\").get() ? 1 : 0;" +
    "const idx = db.prepare(\"SELECT group_concat(name) AS c FROM (SELECT name FROM pragma_index_info('idx_a2a_decision_cards_assignee') ORDER BY seqno)\").get().c;" +
    "console.log('OPEN_OK col=' + col + ' idx=' + idx);",
  expect: 'OPEN_OK col=1 idx=assignee_principal,state',
});
// 任务表（B1 17f5ddf3d 建表时没有 agent_dispatch_enabled，B3 6edc2ff69 只写进建表语句）：列补上，旧行取默认 0
const oldTasksCase = () => oldShapeCase({
  dir: 'old-tasks',
  setup: "INSERT INTO tasks (title) VALUES ('syn-old-task');",
  drop: 'ALTER TABLE tasks DROP COLUMN agent_dispatch_enabled;',
  absentSql: "SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'agent_dispatch_enabled'",
  probe: "const col = db.prepare(\"SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'agent_dispatch_enabled'\").get() ? 1 : 0;" +
    "const row = col ? db.prepare(\"SELECT agent_dispatch_enabled AS v FROM tasks WHERE title = 'syn-old-task'\").get() : null;" +
    "console.log('OPEN_OK col=' + col + ' value=' + (row ? row.v : 'none'));",
  expect: 'OPEN_OK col=1 value=0',
});
// SOP 收口的账（作废一条时加的 actor）：列补上，以前批次收口的行没有人名，取空
const oldClosuresCase = () => oldShapeCase({
  dir: 'old-closures',
  setup: "INSERT INTO sop_run_closure_events (batch, action, sop_slug, entries_json, run_count, reason, at) VALUES ('syn-old-batch', 'close', 'syn', '[]', 1, 'syn', '2026-01-01T00:00:00.000Z');",
  drop: 'ALTER TABLE sop_run_closure_events DROP COLUMN actor;',
  absentSql: "SELECT 1 FROM pragma_table_info('sop_run_closure_events') WHERE name = 'actor'",
  probe: "const col = db.prepare(\"SELECT 1 FROM pragma_table_info('sop_run_closure_events') WHERE name = 'actor'\").get() ? 1 : 0;" +
    "const row = col ? db.prepare(\"SELECT actor AS v FROM sop_run_closure_events WHERE batch = 'syn-old-batch'\").get() : null;" +
    "console.log('OPEN_OK col=' + col + ' value=' + JSON.stringify(row ? row.v : null));",
  expect: 'OPEN_OK col=1 value=""',
});

// ---------- 主流程 ----------
rmSync(OUT, { recursive: true, force: true });
const ONLY = { 'old-cards': oldDecisionCardsCase, 'old-tasks': oldTasksCase, 'old-closures': oldClosuresCase }[opt('--case') ?? ''];
if (ONLY) { // 只跑一条旧库升级（排查、变异用）：--case old-cards | old-tasks | old-closures
  mkdirSync(OUT, { recursive: true });
  const r = ONLY(); console.log(`  ${r.ok ? '✓' : '✗'} 旧库升级：${r.detail}`); cleanup(); process.exit(r.ok ? 0 : 1);
}
for (const d of ['home', 'tmp', 'data']) mkdirSync(join(OUT, d), { recursive: true });
const baseSha = resolveBase(BASE_REF, git);
if (!baseSha) die(`取不到基线 ${BASE_REF}`);
const baseTree = join(OUT, 'base');
const deps = extractBase(baseSha, baseTree);
console.log(`[upgrade-smoke] 基线 ${BASE_REF} = ${baseSha.slice(0, 10)}（依赖：${deps === 'shared' ? '与本检出相同，共用' : '另装'}）→ ${HEAD === ROOT ? `本检出 ${(git('rev-parse', '--short', 'HEAD').stdout || '').trim()}` : HEAD}`);
const DATA = join(OUT, 'data');
const DB = join(DATA, 'workbench-market.db');
const report = {};
try {
  // 0. 旧库升级：a2a_decision_cards 缺 assignee_principal 列的旧表，库模块要能打开、补上列、建好索引
  { const r = oldDecisionCardsCase(); check(r.ok, '旧库升级：决策卡表缺 assignee_principal 列的旧库能打开，补列后索引在、列顺序是（assignee_principal, state）（先建索引后补列会抛 no such column）', r.detail); }
  { const r = oldTasksCase(); check(r.ok, '旧库升级：任务表缺 agent_dispatch_enabled 列的旧库能打开，补列后旧行取默认 0（只写进建表语句、不补列会悄悄缺列）', r.detail); }
  { const r = oldClosuresCase(); check(r.ok, '旧库升级：SOP 收口的账缺 actor 列的旧库能打开，补列后以前的行没有人名、取空', r.detail); }
  // 1. 基线：建库、建凭据库、灌数据、再起一次确认
  let s = await startServer(baseTree, DATA, 'base-1'); servers.push(s);
  if (!s.ok) die(`基线在空目录上起不来：${String(typeof s.log === 'function' ? s.log() : s.log).slice(-600)}`);
  const unlock = await call(s.base, 'POST', '/api/vault/unlock', { password: VAULT_PASSWORD });
  let vaultEntries = 0;
  if (unlock.status === 200) for (let i = 1; i <= 2; i++) if ((await call(s.base, 'POST', '/api/vault/entries', { title: `合成条目${i}`, username: `syn-${i}`, password: `syn-pass-${i}-not-real`, url: `https://example.invalid/${i}` })).status < 300) vaultEntries++;
  check(vaultEntries === 2, `基线上建好凭据库、写进 2 条（${unlock.status}，${vaultEntries} 条）`);
  await stopServer(s);
  const seedFile = join(OUT, 'seed.mjs'); writeFileSync(seedFile, SEED(baseTree));
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', seedFile], { cwd: baseTree, env: sandboxEnv({ DATA_DIR: DATA }), encoding: 'utf8' });
  const m = /SEEDED (.*)/.exec(seeded.stdout || '');
  if (!m) die(`灌合成数据失败：${(seeded.stderr || '').slice(-800)}`);
  report.seed = JSON.parse(m[1]);
  s = await startServer(baseTree, DATA, 'base-2'); servers.push(s);
  check(s.ok && (await selfProbe(s.base))?.passed === true, '基线在灌好数据的库上照常启动，自检全过');
  const baseEvents = (await call(s.base, 'GET', '/api/workbench-events?limit=200')).body;
  // 基线的回填也在后台分片跑：不等它跑完就停，下次启动会从游标接着补建，
  // 这些事项就落在下面「原有事项」的快照之外，回填断言会把它们当成多建的。
  // 先等基线自己把存量补完，快照才是它完整的事项集合。
  await waitBackfill(s.base);
  await stopServer(s);
  const before = schemaOf(DB);
  const digestBase = rowDigests(DB, before.cols, before.counts);
  // 基线自己隔一秒再起一次：它每次启动都会改的列（比如启动时重写的时间戳）、每次都会重排的表，不拿来判迁移
  await new Promise((r) => setTimeout(r, 1100));
  s = await startServer(baseTree, DATA, 'base-3'); servers.push(s); await stopServer(s);
  const digestBase2 = rowDigests(DB, before.cols, before.counts);
  const volatileTables = [], volatileCols = {};
  for (const t of Object.keys(digestBase)) {
    const a = digestBase[t], b = digestBase2[t];
    if (a.length !== b.length) { volatileTables.push(t); continue; }
    const ks = new Set();
    a.forEach((r, i) => Object.keys(r).forEach((k) => { if (JSON.stringify(r[k]) !== JSON.stringify(b[i][k])) ks.add(k); }));
    if (ks.size) volatileCols[t] = ks;
  }
  const volatileNote = [...volatileTables.map((t) => `${t}（整表）`), ...Object.entries(volatileCols).map(([t, ks]) => `${t}.${[...ks].join('/')}`)].join('、') || '无';

  // 2. 本检出：启动两次
  s = await startServer(HEAD, DATA, 'head-1'); servers.push(s);
  check(s.ok, `本检出的代码在基线的库上能启动（${s.ms} ms）`, s.ok ? '' : String(s.log).slice(-600));
  if (!s.ok) throw new Error('本检出起不来，后面的检查没法做');
  const probe1 = await selfProbe(s.base);
  check(probe1?.passed === true, `启动自检全过（${probe1?.rows?.length ?? 0} 行）`, JSON.stringify(probe1?.failed ?? null));
  const summary = await call(s.base, 'GET', '/api/summary');
  check(summary.status === 200 && summary.body?.total === before.counts.workbenches, `原有工作台都读得出来（${summary.body?.total}）`, JSON.stringify(summary.body).slice(0, 120));
  const evs = await call(s.base, 'GET', '/api/workbench-events?limit=200');
  await waitBackfill(s.base);
  check(evs.status === 200 && Array.isArray(evs.body) && evs.body.length === report.seed.events && Array.isArray(baseEvents) && evs.body.length === baseEvents.length, `原有工作台事件都读得出来（${Array.isArray(evs.body) ? evs.body.length : evs.status}）`);
  {
    const v = await call(s.base, 'POST', '/api/vault/unlock', { password: VAULT_PASSWORD });
    check(v.status === 200 && vaultEntries > 0 && v.body?.count === vaultEntries, `凭据库照原主密码解得开，条目数不变（${v.body?.count} / ${vaultEntries}）`, JSON.stringify(v.body).slice(0, 120));
  }
  await stopServer(s);
  const after1 = schemaOf(DB);
  // 清退名单里的表：存档逐行对得上才算放行（升级前最后一次是基线第三次启动，存档拿到的是那之后的行，所以对 digestBase2）
  const retiredOk = retiredDrops(before.tables, after1.tables, digestBase2, latestArchives(DB));
  const retiredGone = Object.keys(retiredOk).filter((t) => retiredOk[t]);
  const keptTables = before.tables.filter((t) => !retiredGone.includes(t));
  const droppedTables = droppedTablesOf(before.tables, after1.tables, retiredOk);
  const changedCols = [];
  for (const t of keptTables) for (const c of before.cols[t]) { const now = after1.cols[t]?.find((x) => x.name === c.name); if (!now) changedCols.push(`${t}.${c.name} 被删`); else if (now.decl !== c.decl) changedCols.push(`${t}.${c.name}：${c.decl} → ${now.decl}`); }
  check(droppedTables.length === 0 && changedCols.length === 0, `表结构只加不改（新增 ${after1.tables.filter((t) => !before.tables.includes(t)).length} 张表${retiredGone.length ? `；清退存档后删掉的 ${retiredGone.join('、')} 不算` : ''}）`,
    [...droppedTables.map((t) => `删了表 ${t}${t in retiredOk ? '（在清退名单里，但最新一份存档和基线的行对不上）' : ''}`), ...changedCols].join('；'));
  check(Object.values(retiredOk).every(Boolean), `清退名单里的表（写死）：升级后没了的，最新一份存档逐行就是基线的行（${Object.keys(retiredOk).map((t) => `${t} ${digestBase2[t]?.length ?? 0} 行`).join('、') || '这次没有'}）`, JSON.stringify(retiredOk));
  const retiredObject = (n) => retiredGone.includes(String(before.named[n]).split('|')[1]) && !(n in after1.named);
  const objChanged = objectsChanged(before.named, after1.named).filter((n) => !retiredObject(n));
  check(objChanged.length === 0, `基线的索引、触发器、视图都还在、定义逐字相同（${Object.keys(before.named).length} 个；写死要换的几条换成了写死的那一版，写死要撤的索引不算）`, objChanged.map((n) => `${n}：${after1.named[n] ? '定义变了' : '没了'}`).join('；'));
  const stillThere = Object.keys(RETIRED_INDEXES).filter((n) => n in after1.named);
  check(stillThere.length === 0, `有意撤掉的索引升级后真的没了（${Object.keys(RETIRED_INDEXES).length} 条）`, stillThere.join('、'));
  const notRedefined = Object.keys(UPGRADE_REDEFINED).filter((n) => after1.named[n] !== UPGRADE_REDEFINED[n]);
  check(notRedefined.length === 0, `主库防覆盖那几条升级后是带行号比较的定义（${Object.keys(UPGRADE_REDEFINED).length} 条，#1381）`, notRedefined.join('、'));
  const keptOnly = (o) => Object.fromEntries(Object.entries(o).filter(([t]) => !retiredGone.includes(t)));
  const digestAfter = rowDigests(DB, keptOnly(before.cols), before.counts);
  const rowsChanged = rowsChangedOf(keptOnly(digestBase), digestAfter, volatileTables, volatileCols);
  const bfBase = digestBase.work_item_backfill?.[0], bfAfter = digestAfter.work_item_backfill?.[0];
  const bumped = bfBase && bfAfter && upgradeExpected('work_item_backfill', bfBase, bfAfter) ? `；回填版本 ${bfBase.version} → ${bfAfter.version}，回填进度表的 version/phase/cursor 跟着变` : '';
  check(rowsChanged.length === 0, `原有行的内容没被改（${Object.keys(keptOnly(digestBase)).length - volatileTables.length} 张表逐行逐列；基线自己每次启动都会动的不算：${volatileNote}${bumped}）`, rowsChanged.join('；').slice(0, 1200));
  const lostRows = keptTables.filter((t) => (after1.counts[t] ?? 0) < before.counts[t]);
  check(lostRows.length === 0, '原有各表的行数没有变少', lostRows.map((t) => `${t} ${before.counts[t]} → ${after1.counts[t]}`).join('；'));
  // 判据是表里的数，不看日志的写法
  const expectedItemIds = [...new Set([...before.itemIds, ...report.seed.itemEvents.map((id) => 'wi_' + id)])].sort();
  check(JSON.stringify(after1.itemIds) === JSON.stringify(expectedItemIds) && expectedItemIds.length > 0,
    `回填：可派发已验证事件建事项、已有事项保留（${after1.counts.work_items ?? '没有事项表'} / ${expectedItemIds.length}）`);
  s = await startServer(HEAD, DATA, 'head-2'); servers.push(s);
  const probe2 = await selfProbe(s.base);
  await waitBackfill(s.base);
  await stopServer(s);
  const after2 = schemaOf(DB);
  check(s.ok && probe2?.passed === true, '第二次启动：照常起来，自检全过');
  check(after2.objects === after1.objects, '幂等：第二次启动后表结构逐字节相同');
  const countDiff = Object.keys(after2.counts).filter((t) => after2.counts[t] !== after1.counts[t]);
  check(countDiff.length === 0, '幂等：第二次启动后各表行数相同', countDiff.map((t) => `${t} ${after1.counts[t]} → ${after2.counts[t]}`).join('；'));
  check(after2.counts.work_items === after1.counts.work_items && after2.counts.work_item_log === after1.counts.work_item_log && after1.counts.work_items !== undefined, `幂等：第二次启动没有再补建事项（${after2.counts.work_items}）`);
  // 台库：入口缺省开着（九条具名匿名守卫），但升级不该凭空建出台库、登记出台；开着入口之后建的台，要经得起回滚和再上线
  check(!existsSync(join(DATA, 'bench-stores')) && after2.tables.includes('bench_views') && after2.counts.bench_views === 0 && benchProbesPassed(probe2),
    '台库：入口缺省开着——升级后数据目录里没有台库，台的登记表是空的，自检里九条具名匿名守卫均只出现一次、pass 且 HTTP 401');
  const benchSeed = benchRun('seed');
  check(benchSeed.ok && JSON.parse(benchSeed.json || '{}').rows?.length === 3, '台库：用本检出的服务登记一个合成台，建数据集、写 3 行、留快照、存视图', benchSeed.err ?? '');
  const benchSchema1 = benchSchema();
  s = await startServer(HEAD, DATA, 'head-bench', { WM_BENCH_VIEWS: 'on' }); servers.push(s);
  const probeBench = await selfProbe(s.base);
  await stopServer(s);
  check(s.ok && probeBench?.passed === true && benchProbesPassed(probeBench),
    '台库：开着入口启动，自检全过，读、写、变量渲染、完整导出、来源详情、报告取图、生成报告、停用生成、改数据集说明九条匿名守卫均只出现一次、pass 且 HTTP 401', JSON.stringify(benchRows(probeBench)));
  report.head = { new_tables: after1.tables.filter((t) => !before.tables.includes(t)), self_probe_rows: probe1?.rows?.length ?? 0, boot_ms: servers.filter((x) => x.label.startsWith('head')).map((x) => x.ms) };

  // 3. 回滚到基线
  s = await startServer(baseTree, DATA, 'rollback'); servers.push(s);
  check(s.ok && (await selfProbe(s.base))?.passed === true, '回滚：基线的代码在升级后的库上照常启动，自检全过', s.ok ? '' : String(s.log).slice(-600));
  {
    const rs = await call(s.base, 'GET', '/api/summary');
    check(rs.status === 200 && rs.body?.total === before.counts.workbenches, '回滚：原有数据读得出来');
    const w = await call(s.base, 'POST', '/api/workbenches', { name: '回滚后新建', description: '验证旧版仍可新建工作台', url: 'http://127.0.0.1:18555/', type: 'web' });
    const d = await call(s.base, 'POST', '/api/apps/syn-form/data', { data: { after: 'rollback' } }, { 'sec-fetch-site': 'same-origin' });
    const r = await call(s.base, 'POST', '/api/sop/runs', { slug: 'task-center', started_by: 'upgrade-smoke' }, { 'sec-fetch-site': 'same-origin' });
    check(w.status === 201 && d.status === 201 && r.status === 201, `回滚：照常能写（新建工作台 ${w.status}、台数据 ${d.status}、开录入 ${r.status}）`, [w.status, w.body, d.status, d.body].slice(0, 4));
    const v = await call(s.base, 'POST', '/api/vault/unlock', { password: VAULT_PASSWORD }); check(v.status === 200 && vaultEntries > 0 && v.body?.count === vaultEntries, '回滚：凭据库照常解得开');
  }
  await stopServer(s);
  check(benchSchema() === benchSchema1 && benchSchema1 !== null, '回滚：基线不认识台库，库文件的表结构原样没动');

  const rollbackProjection = schemaOf(DB);
  // 4. 再上线
  s = await startServer(HEAD, DATA, 'reforward', { WM_BENCH_VIEWS: 'on' }); servers.push(s);
  check(s.ok && (await selfProbe(s.base))?.passed === true, '再上线：本检出的代码再启动（入口开着），自检全过');
  // 回滚期间写进来的只通知事件仍保留来源，旧代码若建过事项则保留；新代码不再制造草稿。等回填完成再核精确事项集合。
  await waitBackfill(s.base);
  await stopServer(s);
  const after3 = schemaOf(DB);
  const expectedReforwardIds = [...new Set([...rollbackProjection.itemIds, ...expectedItemIds])].sort();
  check(after3.counts.workbench_events > before.counts.workbench_events && JSON.stringify(after3.itemIds) === JSON.stringify(expectedReforwardIds),
    `再上线：只通知事件不新建事项、回滚旧事项保留（事件 ${before.counts.workbench_events} → ${after3.counts.workbench_events}，事项 ${after3.counts.work_items}）`);
  const benchBack = benchRun('read');
  check(benchBack.ok && benchBack.json === benchSeed.json && benchSeed.ok, '再上线：台库原样读得出来（登记、数据集、行、快照、视图、取数，和回滚之前逐字相同）', benchBack.err ?? `${benchBack.json.slice(0, 300)} ≠ ${benchSeed.json.slice(0, 300)}`);
  check(benchSchema() === benchSchema1 && readdirSync(join(DATA, 'bench-stores')).filter((f) => f.endsWith('.sqlite')).join() === 'syn-bench.sqlite', '再上线：台库再打开一次，表结构逐字相同，数据目录里只有这一个台的库');
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}`);
} finally {
  for (const s of servers) await stopServer(s);
}
// 每条检查都无条件执行；条数对不上，说明有一段没跑到（上面已经记过 ✗ 的「跑不下去」除外）
const EXPECTED = 34;
const ran = pass + fail;
if (ran !== EXPECTED) { fail++; console.log(`  ✗ 检查条数对不上：记了 ${ran} 条，应为 ${EXPECTED} 条`); }
const line = `${pass} 通过 / ${fail} 失败`;
console.log(`\n[upgrade-smoke] ${JSON.stringify(report)}\n${line}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 升级冒烟\n\n基线 \`${BASE_REF}\`（${baseSha.slice(0, 10)}）→ 本检出：${line}\n`);
cleanup();
process.exit(fail ? 1 : 0);
