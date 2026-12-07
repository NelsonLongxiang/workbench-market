#!/usr/bin/env node
/**
 * #994 报告族只增守护的回归锁（A 方向首片，只锁现有行为，不改实现、不加触发器、不碰生产）。
 *
 * 覆盖四张报告族表的「库这一层不许改」：
 *   report_templates / report_template_reviews / report_dimension_events —— 改、删、同键覆盖式插入都不行；
 *   report_dimensions —— 删、同键覆盖不行；标识与所属领域不许改（report_dimensions_fixed），
 *     但 title / status / active_version 是治理允许改的（这张表本就没有无条件的 no_update），所以这里用
 *     「改 id 被拒 1811」+「改 title 放行」两条一起锁，别把设计当缺口、也别把缺口当设计。
 *
 * 断言只看错误码 1811（SQLITE_CONSTRAINT_TRIGGER），不看文案：文案会改，触发器的性质不该被文案绑住。
 * 每张表同时断言「正常往后加一行照常」，防止有人把表锁死到不能写。
 *
 * 被测的是启动建出来的库（server/src/db.ts），临时目录里建、跑完删；--root 指向另一棵树供变异测试用。
 *
 *   node scripts/report-append-only-guard-test.mjs
 *   node scripts/report-append-only-guard-test.mjs --root DIR
 */
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const HERE = dirname(fileURLToPath(import.meta.url))
const arg = process.argv.indexOf('--root')
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'))
const OUT = join(ROOT, 'tmp', 'report-append-only-' + process.pid)
/** SQLITE_CONSTRAINT_TRIGGER：触发器 RAISE(ABORT) 的错误码 */
const TRIGGER_RAISED = 1811
const SHA_A = "a".repeat(64), SHA_B = "b".repeat(64)

let pass = 0, fail = 0
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + label + (ok || detail === undefined ? '' : '（' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + '）')) }
/** 跑一句写库，被拒交回错误对象，没被拒交回 null */
const attempt = (db, sql, args = []) => { try { db.prepare(sql).run(...args); return null } catch (e) { return e } }
/** 被触发器拒（错误码 1811），而不是被别的约束先拒（1299 非空 / 275 CHECK / 787 外键） */
const byTrigger = (e) => e !== null && e.errcode === TRIGGER_RAISED
const why = (e) => (e === null ? null : { errcode: e.errcode, message: String(e.message).slice(0, 120) })

rmSync(OUT, { recursive: true, force: true })
try {
  mkdirSync(join(OUT, 'data'), { recursive: true })
  process.env.DATA_DIR = join(OUT, 'data')
  process.env.NODE_ENV = 'test'
  const { db, benchReportReviewSchema } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'db.ts')).href)

  console.log('一、准备夹具（都走正常插入，先证明这几张表写得进去）')
  const dim = attempt(db, "INSERT INTO report_dimensions (id, title, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?)",
    ['dim-1', '合成报告维度', 1, 'synthetic:author', 1, 'synthetic:author'])
  check(dim === null, '（准备）report_dimensions 正常插入一行', why(dim))
  // 版式类插入要先有「判据一样的版本被复核过」，所以这里用判据类（需要作者主体）
  const tpl = attempt(db, "INSERT INTO report_templates (dimension_id, version, body, sha256, criteria_sha256, kind, created_at, created_by, created_by_principal) VALUES (?,?,?,?,?,?,?,?,?)",
    ['dim-1', 1, '{\n}', SHA_A, SHA_B, 'criteria', 2, 'synthetic:author', 'person:author'])
  check(tpl === null, '（准备）report_templates 正常插入一版（判据类）', why(tpl))
  const rev = attempt(db, "INSERT INTO report_template_reviews (dimension_id, version, reviewed_by, reviewed_by_principal, reviewed_at, note) VALUES (?,?,?,?,?,?)",
    ['dim-1', 1, 'synthetic:reviewer', 'person:reviewer', 3, '合成复核'])
  check(rev === null, '（准备）report_template_reviews 正常插入一条复核', why(rev))
  const ev = attempt(db, "INSERT INTO report_dimension_events (seq, dimension_id, kind, version, actor, at, detail) VALUES (?,?,?,?,?,?,?)",
    [1, 'dim-1', 'create', 1, 'synthetic:author', 4, ''])
  check(ev === null, '（准备）report_dimension_events 正常插入一条事件', why(ev))

  console.log('二、四张表：改、删、同键覆盖都被触发器拒（错误码 1811）')
  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n
  const snapshot = (t, key, val) => JSON.stringify(db.prepare(`SELECT * FROM ${t} WHERE ${key} = ?`).get(val))

  // report_templates：三个方向都要拒
  {
    const before = snapshot('report_templates', 'dimension_id', 'dim-1')
    const upd = attempt(db, "UPDATE report_templates SET note = '改' WHERE dimension_id = ? AND version = ?", ['dim-1', 1])
    const del = attempt(db, 'DELETE FROM report_templates WHERE dimension_id = ? AND version = ?', ['dim-1', 1])
    const rep = attempt(db, "INSERT OR REPLACE INTO report_templates (dimension_id, version, body, sha256, criteria_sha256, kind, created_at, created_by, created_by_principal) VALUES (?,?,?,?,?,?,?,?,?)",
      ['dim-1', 1, '{\n覆盖}', SHA_A, SHA_B, 'criteria', 9, 'synthetic:other', 'person:other'])
    check(byTrigger(upd) && byTrigger(del) && byTrigger(rep) && snapshot('report_templates', 'dimension_id', 'dim-1') === before && count('report_templates') === 1,
      'report_templates：UPDATE / DELETE / 同键 INSERT OR REPLACE 都被拒（1811），原来那版一字未变', { upd: why(upd), del: why(del), rep: why(rep) })
  }
  // report_dimensions：删与覆盖拒；改标识拒（fixed）；改 title 放行（治理允许，本表没有无条件 no_update）
  {
    const before = snapshot('report_dimensions', 'id', 'dim-1')
    const del = attempt(db, 'DELETE FROM report_dimensions WHERE id = ?', ['dim-1'])
    const rep = attempt(db, "INSERT OR REPLACE INTO report_dimensions (id, title, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?)", ['dim-1', '覆盖', 9, 'synthetic:other', 9, 'synthetic:other'])
    const fixId = attempt(db, 'UPDATE report_dimensions SET id = ? WHERE id = ?', ['dim-2', 'dim-1'])
    check(byTrigger(del) && byTrigger(rep) && byTrigger(fixId) && snapshot('report_dimensions', 'id', 'dim-1') === before,
      'report_dimensions：DELETE / 同键 INSERT OR REPLACE / 改 id 都被拒（1811），原来那行一字未变', { del: why(del), rep: why(rep), fixId: why(fixId) })
    const allow = attempt(db, 'UPDATE report_dimensions SET title = ? WHERE id = ?', ['改标题', 'dim-1'])
    check(allow === null && db.prepare('SELECT title FROM report_dimensions WHERE id = ?').get('dim-1').title === '改标题',
      'report_dimensions：改 title 放行（这张表本来就没有无条件 no_update，治理允许改标题/退役/移生效指针）', why(allow))
  }

  // report_template_reviews：三个方向都拒
  {
    const before = snapshot('report_template_reviews', 'dimension_id', 'dim-1')
    const upd = attempt(db, "UPDATE report_template_reviews SET note = '改' WHERE dimension_id = ? AND version = ?", ['dim-1', 1])
    const del = attempt(db, 'DELETE FROM report_template_reviews WHERE dimension_id = ? AND version = ?', ['dim-1', 1])
    const rep = attempt(db, 'INSERT OR REPLACE INTO report_template_reviews (dimension_id, version, reviewed_by, reviewed_by_principal, reviewed_at, note) VALUES (?,?,?,?,?,?)', ['dim-1', 1, 'synthetic:other', 'person:other', 9, '覆盖'])
    check(byTrigger(upd) && byTrigger(del) && byTrigger(rep) && snapshot('report_template_reviews', 'dimension_id', 'dim-1') === before && count('report_template_reviews') === 1,
      'report_template_reviews：UPDATE / DELETE / 同键 INSERT OR REPLACE 都被拒（1811），原来那条一字未变', { upd: why(upd), del: why(del), rep: why(rep) })
  }

  // report_dimension_events：三个方向都拒
  {
    const before = snapshot('report_dimension_events', 'seq', 1)
    const upd = attempt(db, "UPDATE report_dimension_events SET actor = '改' WHERE seq = ?", [1])
    const del = attempt(db, 'DELETE FROM report_dimension_events WHERE seq = ?', [1])
    const rep = attempt(db, 'INSERT OR REPLACE INTO report_dimension_events (seq, dimension_id, kind, version, actor, at, detail) VALUES (?,?,?,?,?,?,?)', [1, 'dim-1', 'retire', 1, 'synthetic:other', 9, '覆盖'])
    check(byTrigger(upd) && byTrigger(del) && byTrigger(rep) && snapshot('report_dimension_events', 'seq', 1) === before && count('report_dimension_events') === 1,
      'report_dimension_events：UPDATE / DELETE / 同键 INSERT OR REPLACE 都被拒（1811），原来那条一字未变', { upd: why(upd), del: why(del), rep: why(rep) })
  }

  console.log('三、正常往后加照常（没被锁死到不能写）')
  // 新版本、新复核、新事件、新维度：都该写得进去
  const tpl2 = attempt(db, "INSERT INTO report_templates (dimension_id, version, body, sha256, criteria_sha256, kind, created_at, created_by, created_by_principal) VALUES (?,?,?,?,?,?,?,?,?)", ['dim-1', 2, '{\n第二版}', SHA_A, SHA_B, 'criteria', 5, 'synthetic:author', 'person:author'])
  check(tpl2 === null && count('report_templates') === 2, 'report_templates：新版本（v2）照常插入', why(tpl2))
  const rev2 = attempt(db, 'INSERT INTO report_template_reviews (dimension_id, version, reviewed_by, reviewed_by_principal, reviewed_at, note) VALUES (?,?,?,?,?,?)', ['dim-1', 2, 'synthetic:reviewer', 'person:reviewer', 6, '复核 v2'])
  check(rev2 === null && count('report_template_reviews') === 2, 'report_template_reviews：新版本的复核照常插入', why(rev2))
  const ev2 = attempt(db, 'INSERT INTO report_dimension_events (seq, dimension_id, kind, version, actor, at, detail) VALUES (?,?,?,?,?,?,?)', [2, 'dim-1', 'template-add', 2, 'synthetic:author', 7, ''])
  check(ev2 === null && count('report_dimension_events') === 2, 'report_dimension_events：新事件照常插入', why(ev2))
  const dim2 = attempt(db, 'INSERT INTO report_dimensions (id, title, created_at, created_by, updated_at, updated_by) VALUES (?,?,?,?,?,?)', ['dim-2', '另一维度', 8, 'synthetic:author', 8, 'synthetic:author'])
  check(dim2 === null && count('report_dimensions') === 2, 'report_dimensions：新维度照常插入', why(dim2))

  console.log('三之二、下一片四张表（#994 评审留的 4 张；先看写入点再决定锁哪一侧）')
  // report_governance_audit：写入点只有 INSERT（report-governance-proposal.ts:99、report-governance.ts:278）；
  // 有 no_update / no_replace，但**没有 no_delete**（保留策略另论）——删这一侧照实锁「可以删」，不假装被拒。
  const aud = attempt(db, 'INSERT INTO report_governance_audit (at, proposal_id, action, channel, session_id, principal_id, actor_id, op, status) VALUES (?,?,?,?,?,?,?,?,?)',
    [11, 1, 'propose', 'mcp', 1, 'person:actor', 'synthetic:actor', 'dimension-create', 'pending'])
  check(aud === null, 'report_governance_audit：新审计行照常插入', why(aud))
  const audId = db.prepare('SELECT MAX(id) AS id FROM report_governance_audit').get().id
  const audUpd = attempt(db, 'UPDATE report_governance_audit SET status = ? WHERE id = ?', ['changed', audId])
  check(byTrigger(audUpd), 'report_governance_audit：改一条审计被拒（1811）', why(audUpd))
  const audRep = attempt(db, 'INSERT OR REPLACE INTO report_governance_audit (id, at, proposal_id, action, channel, session_id, principal_id, actor_id, op, status) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [audId, 12, 1, 'propose', 'mcp', 1, 'person:actor', null, null, 'pending'])
  check(byTrigger(audRep), 'report_governance_audit：同键覆盖式插入被拒（1811）', why(audRep))
  const audDel = attempt(db, 'DELETE FROM report_governance_audit WHERE id = ?', [audId])
  // 这一侧锁的是「当前没有 no_delete」的现状：将来若按保留策略给审计加 no_delete，这条会变红 ——
  // 那是预期，**同一个 PR 里把它翻成「删被拒（1811）」**，别把它当测试坏了。
  check(audDel === null, 'report_governance_audit：这张表现在没有 no_delete，删是放行的（照实锁现状；加 no_delete 的同一 PR 要把它翻成「被拒」）', why(audDel))

  // report_template_owner_exemptions：写入点只有 INSERT（report-dimension.ts:456）；三件套齐全 → 只增。
  // 豁免有个来源闸门：只能记在「属主本人发的那一版」上（判据摘要与作者都对得上），所以先造那一版。
  const ownerTpl = attempt(db, 'INSERT INTO report_templates (dimension_id, version, body, sha256, criteria_sha256, kind, created_at, created_by, created_by_principal) VALUES (?,?,?,?,?,?,?,?,?)',
    ['dim-1', 9, '{\n}', SHA_A, SHA_A, 'criteria', 12, 'synthetic:owner', 'person:owner'])
  check(ownerTpl === null, '（准备）属主本人发的判据版本（豁免要挂在它上面）', why(ownerTpl))
  const ex = attempt(db, 'INSERT INTO report_template_owner_exemptions (dimension_id, version, criteria_sha256, owner_principal, at, ruling) VALUES (?,?,?,?,?,?)',
    ['dim-1', 9, SHA_A, 'person:owner', 13, '属主豁免'])
  check(ex === null, 'report_template_owner_exemptions：新豁免照常插入', why(ex))
  const exUpd = attempt(db, "UPDATE report_template_owner_exemptions SET ruling = 'x' WHERE dimension_id = 'dim-1' AND version = 9")
  check(byTrigger(exUpd), 'report_template_owner_exemptions：改豁免被拒（1811）', why(exUpd))
  const exDel = attempt(db, "DELETE FROM report_template_owner_exemptions WHERE dimension_id = 'dim-1'")
  check(byTrigger(exDel), 'report_template_owner_exemptions：删豁免被拒（1811）', why(exDel))
  const exRep = attempt(db, "INSERT OR REPLACE INTO report_template_owner_exemptions (dimension_id, version, criteria_sha256, owner_principal, at, ruling) VALUES ('dim-1', 9, ?, 'person:owner', 14, '覆盖')", [SHA_A])
  check(byTrigger(exRep), 'report_template_owner_exemptions：同键覆盖式插入被拒（1811）', why(exRep))

  // report_governance_proposals：**会 UPDATE**（pending→confirming→confirmed 与四个终止态），所以锁的是
  // 「冻结值不可改 + 状态只能按图走」，不是无条件 no_update —— 这一条是本片最容易被写错的地方。
  const ses = attempt(db, "INSERT INTO mcp_sessions (id, name, token_sha256, created_at) VALUES (1, 'synthetic-session', ?, datetime('now'))", ['c'.repeat(64)])
  check(ses === null, '（准备）mcp_sessions 一行（提案有外键）', why(ses))
  const prin = attempt(db, "INSERT INTO principals (id, id_key, kind, display_name) VALUES ('user:synthetic-actor', 'synthetic:user:synthetic-actor', 'person', '合成主体')")
  check(prin === null, '（准备）principals 一行（提案的 principal_id 有外键）', why(prin))
  const prop = attempt(db, 'INSERT INTO report_governance_proposals (session_id, principal_id, op, target_key, idempotency_key, request_sha256, snapshot_sha256, frozen, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [1, 'user:synthetic-actor', 'dimension-create', 'dim-x', 'idem-1', SHA_A, SHA_B, '{}', 20, 200])
  check(prop === null, 'report_governance_proposals：新提案照常插入', why(prop))
  const propId = db.prepare('SELECT MAX(id) AS id FROM report_governance_proposals').get().id
  const propFrozen = attempt(db, 'UPDATE report_governance_proposals SET frozen = ? WHERE id = ?', ['{"x":1}', propId])
  check(byTrigger(propFrozen), 'report_governance_proposals：改冻结值被拒（1811）', why(propFrozen))
  const propJump = attempt(db, "UPDATE report_governance_proposals SET status = 'confirmed' WHERE id = ?", [propId])
  check(byTrigger(propJump), 'report_governance_proposals：跳步确认（pending→confirmed）被拒（1811）', why(propJump))
  // 表上还有 CHECK：状态进 confirming/confirmed 时必须同时有 operation_id（status NOT IN ('confirming','confirmed') OR operation_id IS NOT NULL），
  // 所以「合法前进」这一侧要把那几列一起写进去，否则被的是 CHECK（275）而不是触发器 —— 那就不算证明放行了。
  const propOk = attempt(db, "UPDATE report_governance_proposals SET status = 'confirming', operation_id = 'op-1', confirmed_by = 'user:synthetic-actor', confirming_at = 21 WHERE id = ?", [propId])
  check(propOk === null, 'report_governance_proposals：合法前进（pending→confirming，连同必填列）照常放行', why(propOk))
  const propRep = attempt(db, 'INSERT OR REPLACE INTO report_governance_proposals (id, session_id, principal_id, op, target_key, idempotency_key, request_sha256, snapshot_sha256, frozen, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [propId, 1, 'user:synthetic-actor', 'dimension-create', 'dim-x', 'idem-1', SHA_A, SHA_B, '{}', 20, 200])
  check(byTrigger(propRep), 'report_governance_proposals：同键覆盖式插入被拒（1811）', why(propRep))

  // report_review_events 在**台库**（每台一个 sqlite 文件）里，主库没有这张表 —— 直接按建库那套 DDL
  // 建到临时文件上验，免得为了一个断言去起服务。
  const benchDb = new DatabaseSync(join(OUT, 'bench-guard.sqlite'))
  for (const sql of benchReportReviewSchema('sqlite')) benchDb.exec(sql)
  const evOk = attempt(benchDb, 'INSERT INTO report_review_events (bench, dimension_id, subject, from_column, to_column, report_id, actor, at, cause) VALUES (?,?,?,?,?,?,?,?,?)',
    ['b1', 'dim-1', 's1', 'c1', 'c2', 1, 'synthetic:actor', 30, 'move'])
  check(evOk === null, 'report_review_events（台库）：新审阅事件照常插入', why(evOk))
  const evUpd = attempt(benchDb, 'UPDATE report_review_events SET actor = ? WHERE bench = ?', ['x', 'b1'])
  check(byTrigger(evUpd), 'report_review_events（台库）：改事件被拒（1811）', why(evUpd))
  const evDel = attempt(benchDb, "DELETE FROM report_review_events WHERE bench = 'b1'")
  check(byTrigger(evDel), 'report_review_events（台库）：删事件被拒（1811）', why(evDel))
  const evRep = attempt(benchDb, 'INSERT OR REPLACE INTO report_review_events (id, bench, dimension_id, subject, from_column, to_column, report_id, actor, at, cause) VALUES ((SELECT MAX(id) FROM report_review_events), ?,?,?,?,?,?,?,?,?)',
    ['b1', 'dim-1', 's1', 'c1', 'c2', 1, 'x', 31, 'move'])
  check(byTrigger(evRep), 'report_review_events（台库）：同键覆盖式插入被拒（1811）', why(evRep))
  benchDb.close()

  console.log('四、守护是触发器给的，不是「表上碰巧没有路径」')
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'report_%'").all().map((r) => r.name)
  const need = ['report_templates_no_update', 'report_templates_no_delete', 'report_templates_no_replace',
    'report_template_reviews_no_update', 'report_template_reviews_no_delete', 'report_template_reviews_no_replace',
    'report_dimension_events_no_update', 'report_dimension_events_no_delete', 'report_dimension_events_no_replace',
    'report_dimensions_no_delete', 'report_dimensions_no_replace', 'report_dimensions_fixed',
    'report_governance_audit_no_update', 'report_governance_audit_no_replace',
    'report_template_owner_exemptions_no_update', 'report_template_owner_exemptions_no_delete', 'report_template_owner_exemptions_no_replace',
    'report_governance_no_replace', 'report_governance_transition']
  const missing = need.filter((n) => !names.includes(n))
  check(missing.length === 0, '十九个守护触发器都在主库里（首片 12 个 + 本片 7 个；report_dimensions 的 UPDATE 侧是条件触发器 fixed；台库那 3 个不在主库，由上面的行为断言覆盖）', { missing, total: names.length })
} finally {
  rmSync(OUT, { recursive: true, force: true })
}

console.log(`report-append-only-guard-test: ${pass} passed / ${fail} failed`)
if (fail > 0) process.exit(1)
