#!/usr/bin/env node
/**
 * #1093 数据侧：授权存量收口（可回放、可回退）。只做两条可解释规则，不按 id 点名。
 *
 *   R1 redundant-migration-member —— 迁移补出来的 member（source=migration）在本人已持
 *      owner/management 且 scope='*' 时是冗余；人工授予的 member 一律不动（#1093 的 #16 即靠
 *      source 不是 migration 跳过，不看 id）。
 *   R2 superseded-dept-lead —— dept-lead（dept:<X>）在同一人已持 area-lead（area:<X>）时已被接替；
 *      没有接替者的 dept-lead 不动。
 *
 * 收口=把 status 置 revoked（保留整行与审计）；记录文件写每行完整前态，回退按前态还原。
 * 幂等：重放时两条规则都匹配不到，改动数为 0。回退只在当前仍是本次收口后的状态时执行。
 *
 *   node scripts/ops/area-grant-cleanup.mjs --db <库文件> [--json]                        只读预检（默认）
 *   node scripts/ops/area-grant-cleanup.mjs --db <库文件> --apply --record <记录.json> [--json]
 *   node scripts/ops/area-grant-cleanup.mjs --db <库文件> --rollback --record <记录.json> [--json]
 *
 * 只接受显式给的文件路径；本脚本不连网、不知道生产路径，生产执行另走授权。
 */
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const val = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const DB = val('--db')
if (!DB || !existsSync(DB)) { console.error('需要 --db <存在的库文件>'); process.exit(2) }
const APPLY = flag('--apply'), ROLLBACK = flag('--rollback'), JSON_OUT = flag('--json')
const RECORD = val('--record')
if ((APPLY || ROLLBACK) && !RECORD) { console.error('--apply / --rollback 都要 --record <文件>'); process.exit(2) }
if (APPLY && ROLLBACK) { console.error('--apply 与 --rollback 只能选一个'); process.exit(2) }

/** 两条规则：名字 + 判定（都在 SQL 里，口径一眼能读） */
const RULES = {
  'redundant-migration-member': [
    "role = 'member' AND status = 'active' AND source = 'migration'",
    "AND EXISTS (SELECT 1 FROM grants c WHERE c.principal_id = grants.principal_id AND c.status = 'active'",
    "  AND c.role IN ('owner','management') AND c.scope = '*')",
  ].join(' '),
  'superseded-dept-lead': [
    "role = 'dept-lead' AND status = 'active' AND scope LIKE 'dept:%'",
    "AND EXISTS (SELECT 1 FROM grants a WHERE a.principal_id = grants.principal_id",
    "  AND a.status = 'active' AND a.role = 'area-lead' AND a.scope = 'area:' || substr(grants.scope, 6))",
  ].join(' '),
}

const db = new DatabaseSync(DB)
const COLS = ['id','principal_id','role','scope','expires_at','reason','status','created_by','created_by_principal','approved_by','approved_by_principal','created_at','updated_at','source']
const SQL_COLS = COLS.join(', ')
const selectRow = (id) => db.prepare('SELECT ' + SQL_COLS + ' FROM grants WHERE id = ?').get(id)
const candidates = () => {
  const out = []
  for (const rule of Object.keys(RULES)) {
    const rows = db.prepare('SELECT id, principal_id, role, scope, status FROM grants WHERE ' + RULES[rule] + ' ORDER BY id').all()
    for (const r of rows) if (!out.some((x) => x.id === r.id)) out.push(Object.assign({ rule }, r))
  }
  return out.sort((a, b) => a.id - b.id)
}
const emit = (o) => {
  if (JSON_OUT) return console.log(JSON.stringify(o, null, 2))
  for (const k of Object.keys(o)) { if (k !== 'changes') console.log(k + ': ' + JSON.stringify(o[k])) }
  for (const c of o.changes || []) console.log('  - #' + c.id + ' ' + c.rule + ' ' + c.principal_id + ' ' + c.role + ' ' + c.scope)
}

if (ROLLBACK) {
  const rec = JSON.parse(readFileSync(RECORD, 'utf8'))
  if (rec.v !== 1 || !Array.isArray(rec.changes)) { console.error('记录文件不是本脚本写出的 v1'); process.exit(2) }
  // 库层守护（db.ts:1255 grants_forward_only）只允许状态往前走，revoked 是终态：
  // 所以回退**不是**把 revoked 翻回 active，而是按前态重新授予一条新的 active（新 id、reason 注明回退），
  // 被撤销的那行作为历史留着。回退后的验收口径是「生效授予集合与原状一致」，不是「全表逐字节相等」。
  const done = [], skipped = []
  const now = Date.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const c of rec.changes) {
      const cur = selectRow(c.id)
      const same = cur && cur.status === 'revoked' && cur.updated_at === c.after.updated_at
      if (!same) { skipped.push({ id: c.id, why: '当前不是本次收口后的状态' }); continue }
      const b = c.before
      const id = Number(db.prepare(
        "INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_by_principal, approved_by, approved_by_principal, created_at, updated_at, source) VALUES (?,?,?,?,?,'draft',?,?,NULL,NULL,?,?,?)")
        .run(b.principal_id, b.role, b.scope, b.expires_at, '回退：#1093 收口撤销的授予恢复（原 id ' + String(c.id) + '）', b.created_by, b.created_by_principal, now, now, b.source).lastInsertRowid)
      db.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id)
      db.prepare("UPDATE grants SET status = 'active', approved_by = ?, approved_by_principal = ? WHERE id = ?").run(b.approved_by, b.approved_by_principal, id)
      done.push({ restored_as: id, revoked_id: c.id })
    }
    if (skipped.length) { db.exec('ROLLBACK'); emit({ ok: false, mode: 'rollback', restored: [], skipped }); process.exit(1) }
    db.exec('COMMIT')
  } catch (e) { try { db.exec('ROLLBACK') } catch {} throw e }
  emit({ ok: true, mode: 'rollback', restored: done, skipped: [], changes: [] })
  process.exit(0)
}

const found = candidates()
if (!APPLY) { emit({ ok: true, mode: 'dry-run', db: DB, candidates: found.length, changes: found }); process.exit(0) }

const now = Date.now()
const changes = []
db.exec('BEGIN IMMEDIATE')
try {
  for (const c of found) {
    const before = selectRow(c.id)
    // 事务内复核：仍然命中同一条规则才动（防两次之间被改）
    const still = db.prepare('SELECT id FROM grants WHERE id = ? AND ' + RULES[c.rule]).get(c.id)
    if (!still) continue
    db.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?").run(now, c.id)
    const after = { status: 'revoked', updated_at: now }
    changes.push({ id: c.id, rule: c.rule, principal_id: before.principal_id, role: before.role, scope: before.scope, before, after })
  }
  db.exec('COMMIT')
} catch (e) { try { db.exec('ROLLBACK') } catch {} throw e }

if (existsSync(RECORD)) { console.error('记录文件已存在，不覆盖：' + RECORD); process.exit(2) }
const record = { v: 1, at: new Date(now).toISOString(), db: DB, changes }
writeFileSync(RECORD, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
try { chmodSync(RECORD, 0o600) } catch {}
emit({ ok: true, mode: 'apply', db: DB, changed: changes.length, record: RECORD, changes })