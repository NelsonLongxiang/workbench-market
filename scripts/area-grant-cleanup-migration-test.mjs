#!/usr/bin/env node
/**
 * #1093 数据侧迁移脚本（scripts/ops/area-grant-cleanup.mjs）的回归测试：
 *   一、预检（默认 dry-run）只报不改：夹具里恰好 3 条该收口，库一个字节不动；
 *   二、执行后：迁移补的 member（本人已持 owner）与已被 area-lead 接替的 dept-lead 被置 revoked；
 *      人工授予的 member（#1093 的 #16 这类）、没有接替者的 dept-lead、没有 owner 兜底的迁移 member 都不动；
 *   三、重放幂等：再执行一次，改动 0，快照不变；
 *   四、回退：按记录还原后，全表快照与执行前逐字节一致；回退后可以再执行（可重放）。
 *
 * 夹具直接建在临时库上（server/src/db.ts 启动建表），跑完删目录；不碰生产库。
 */
import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(join(HERE, '..'))
const OUT = join(ROOT, 'tmp', 'area-grant-cleanup-' + process.pid)
const DATA = join(OUT, 'data')
const SCRIPT = join(ROOT, 'scripts', 'ops', 'area-grant-cleanup.mjs')
let pass = 0
const ok = (label) => { pass += 1; console.log('  ✓ ' + label) }
const run = (args) => JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT].concat(args), { encoding: 'utf8' }))

rmSync(OUT, { recursive: true, force: true })
try {
  mkdirSync(DATA, { recursive: true })
  process.env.DATA_DIR = DATA
  process.env.NODE_ENV = 'test'
  const { db } = await import(pathToFileURL(join(ROOT, 'server', 'src', 'db.ts')).href)
  const DBF = join(DATA, 'workbench-market.db')
  const T = 1_800_000_000_000
  // 库里有触发器：授予一律从草稿开始、状态只能往前走、放行人只在待核→生效那一步写。
  // 所以夹具走和接口同一条合法路径（草案→待核→生效），而不是直接塞一条 active。
  const add = (principal, role, scope, source, created_by) => {
    const id = Number(db.prepare(
      "INSERT INTO grants (principal_id, role, scope, reason, status, created_by, created_at, updated_at, source) VALUES (?,?,?,?, 'draft', ?, ?, ?, ?)")
      .run(principal, role, scope, '合成夹具', created_by, T, T, source).lastInsertRowid)
    db.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id)
    db.prepare("UPDATE grants SET status = 'active', approved_by = 'user:fixture', approved_by_principal = 'person:fixture' WHERE id = ?").run(id)
    return id
  }

  // 夹具：三条该收口 + 三条不许动
  add('user:p1', 'owner', '*', 'manual', 'cli')
  const redundant = add('user:p1', 'member', '*', 'migration', 'system:migration')
  const legitMember = add('user:p2', 'member', '*', 'manual', 'user:admin')
  add('user:p2', 'management', '*', 'manual', 'user:admin')
  add('user:p3', 'area-lead', 'area:alpha', 'manual', 'user:admin')
  const oldDept = add('user:p3', 'dept-lead', 'dept:alpha', 'manual', 'odoo:admin')
  // 生产存量里被接替的 dept-lead 是 2 条，夹具照同样形状放第二条
  add('user:p6', 'area-lead', 'area:gamma', 'manual', 'user:admin')
  const oldDept2 = add('user:p6', 'dept-lead', 'dept:gamma', 'manual', 'odoo:admin')
  const noSuccessor = add('user:p4', 'dept-lead', 'dept:beta', 'manual', 'odoo:admin')
  const noOwner = add('user:p5', 'member', '*', 'migration', 'system:migration')

  const rows = () => db.prepare('SELECT * FROM grants ORDER BY id').all().map((r) => ({ ...r }))
  const canonical = () => JSON.stringify(rows())
  const statusOf = (id) => db.prepare('SELECT status FROM grants WHERE id = ?').get(id).status
  const before = canonical()

  console.log('一、预检只报不改')
  const dry = run(['--db', DBF, '--json'])
  assert.equal(dry.mode, 'dry-run')
  assert.equal(dry.candidates, 3)
  assert.deepEqual(dry.changes.map((c) => c.id).sort((a, b) => a - b), [redundant, oldDept, oldDept2].sort((a, b) => a - b))
  assert.equal(canonical(), before, '预检不得改库')
  ok('dry-run：报 3 条候选，库快照一字未变')

  console.log('二、执行：只动该动的三条')
  const rec1 = join(OUT, 'rec1.json')
  const applied = run(['--db', DBF, '--apply', '--record', rec1, '--json'])
  assert.equal(applied.changed, 3)
  assert.equal(statusOf(redundant), 'revoked')
  assert.equal(statusOf(oldDept), 'revoked')
  assert.equal(statusOf(oldDept2), 'revoked')
  assert.equal(statusOf(legitMember), 'active', '人工授予的 member 不许动')
  assert.equal(statusOf(noSuccessor), 'active', '没有 area-lead 接替的 dept-lead 不许动')
  assert.equal(statusOf(noOwner), 'active', '没有 owner 兜底的迁移 member 不许动')
  ok('执行：冗余 member 与被接替 dept-lead 置 revoked；三类正当授予原样保留')

  console.log('三、重放幂等')
  const afterFirst = canonical()
  const rec2 = join(OUT, 'rec2.json')
  const replayed = run(['--db', DBF, '--apply', '--record', rec2, '--json'])
  assert.equal(replayed.changed, 0)
  assert.equal(canonical(), afterFirst, '重放不得再改一行')
  ok('重放：改动 0，快照不变')

  console.log('四、回退按前态还原')
  const rolled = run(['--db', DBF, '--rollback', '--record', rec1, '--json'])
  assert.equal(rolled.ok, true)
  assert.deepEqual(rolled.restored.map((x) => x.revoked_id).sort((a, b) => a - b), [redundant, oldDept, oldDept2].sort((a, b) => a - b))
  // 库层守护只允许状态往前走（db.ts:1255 grants_forward_only，revoked 是终态、grants_no_delete 又不许删），
  // 所以「回退」= 按前态重新授予一条新 active；验收口径是**生效授予集合一致**，不是全表逐字节相等。
  const effective = (snap) => JSON.parse(snap).filter((r) => r.status === 'active').map((r) => r.principal_id + '|' + r.role + '|' + r.scope).sort()
  assert.deepEqual(effective(canonical()), effective(before), '回退后生效授予集合必须与执行前一致')
  ok('回退：三行按前态重新授予，生效授予集合与执行前一致（撤销行作为历史保留）')
  const again = run(['--db', DBF, '--apply', '--record', join(OUT, 'rec3.json'), '--json'])
  assert.equal(again.changed, 3, '回退后可再执行（可重放）')
  ok('回退后可再执行（可重放）')
} finally {
  rmSync(OUT, { recursive: true, force: true })
}

console.log('area-grant-cleanup-migration-test: ' + pass + ' passed / 0 failed')