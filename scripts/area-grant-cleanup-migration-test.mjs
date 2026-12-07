#!/usr/bin/env node
/**
 * #1093 数据侧迁移脚本（scripts/ops/area-grant-cleanup.mjs）的回归测试：
 *   一、预检（默认 dry-run）只报不改：夹具里恰好 3 条该收口，库一个字节不动；
 *   二、执行后：迁移补的 member（本人已持 owner）与已被 area-lead 接替的 dept-lead 被置 revoked；
 *      人工授予的 member（#1093 的 #16 这类）、没有接替者的 dept-lead、没有 owner 兜底的迁移 member 都不动；
 *   三、重放幂等：再执行一次，改动 0，快照不变；
 *   四、回退：按记录还原后，**生效授予集合**与执行前一致（库层只允许状态往前走、revoked 是终态，
 *      所以回退按前态重新授予，撤销行作为历史保留；不是全表逐字节相等）；回退后可以再执行（可重放）；
 *   五、评审两条必改的回归：记录文件已存在时库一行不改且退出码非 0；同一份记录回退两次，第二次改动 0。
 *   六、按期限判：覆盖授予已到期或先到期、被收口的那条自己已到期时不动；期限盖得住时照收；
 *      执行后原授予过了期限再回退，只略过那一条、其余照常恢复。
 *
 * 夹具直接建在临时库上（server/src/db.ts 启动建表），跑完删目录；不碰生产库。
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

  console.log('五、评审两条必改的回归：记录已存在不落库、回退幂等')
  // B1：记录路径已存在时，库必须一行不改、退出码非 0（先占位再动库）
  {
    const snapBefore = canonical()
    const taken = join(OUT, 'taken.json')
    writeFileSync(taken, '{"v":1,"changes":[]}\n')
    let code = 0, out = ''
    try { execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, '--db', DBF, '--apply', '--record', taken, '--json'], { encoding: 'utf8' }) } catch (e) { code = e.status; out = String(e.stderr ?? '') }
    assert.notEqual(code, 0)
    assert.match(out, /记录文件已存在或不可写/)
    assert.equal(canonical(), snapBefore, '记录文件已存在时不得改库')
    ok('B1：记录路径已存在 → 库一行不改、退出码非 0')
  }
  // B2：同一份记录回退两次，第二次改动 0、生效授予集合不变（不重复授予）
  {
    const effOf = () => JSON.parse(canonical()).filter((r) => r.status === 'active').map((r) => r.principal_id + '|' + r.role + '|' + r.scope).sort()
    const rec3 = again.record ?? join(OUT, 'rec3.json')
    const firstRollback = run(['--db', DBF, '--rollback', '--record', rec3, '--json'])
    assert.equal(firstRollback.restored.length, 3)
    const before2 = effOf()
    const second = run(['--db', DBF, '--rollback', '--record', rec3, '--json'])
    assert.equal(second.restored.length, 0, '第二次回退不得再授予')
    assert.ok(second.skipped.length >= 3)
    assert.deepEqual(effOf(), before2, '第二次回退不得改变生效授予集合')
    ok('B2：同一份记录回退两次 → 第二次改动 0，生效集合不变')
  }
  console.log('六、按期限判覆盖')
  {
    // 库层不许让已过期限的授予生效，所以「已到期」用很短的期限造出来再等它过去（每条按写入时刻算，慢机器也不会写到一半就过期）
    const LATER = Date.now() + 86_400_000, LATEST = LATER + 86_400_000
    const SOON = 'soon'
    let lapseAt = 0
    const put = (principal, role, scope, source, term) => {
      const expires = term === SOON ? (lapseAt = Date.now() + 3000) : term
      const id = Number(db.prepare(
        "INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?,?,?,?,'合成夹具', 'draft', 'cli', ?, ?, ?)")
        .run(principal, role, scope, expires, T, T, source).lastInsertRowid)
      db.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id)
      db.prepare("UPDATE grants SET status = 'active', approved_by = 'user:fixture', approved_by_principal = 'person:fixture' WHERE id = ?").run(id)
      return id
    }
    const keep = {}, close = {}
    // 两条规则各四种不许动的形状
    for (const [tag, upper, upperScope, role, scope, source] of [
      ['m', 'owner', '*', 'member', '*', 'migration'],
      ['d', 'area-lead', 'area:delta', 'dept-lead', 'dept:delta', 'manual'],
    ]) {
      const pair = (name, upperExp, lowerExp, into) => {
        const p = 'user:' + tag + '-' + name
        put(p, upper, upperScope, 'manual', upperExp)
        into[tag + ':' + name] = put(p, role, scope, source, lowerExp)
      }
      pair('cover-lapsed', SOON, null, keep)       // 覆盖授予已到期
      pair('cover-temporary', LATER, null, keep)   // 覆盖授予有期限、被收口的是长期
      pair('cover-shorter', LATER, LATEST, keep)   // 覆盖授予比它先到期
      pair('self-lapsed', null, SOON, keep)        // 被收口的那条自己已到期
      pair('cover-forever', null, LATER, close)    // 覆盖授予长期
      pair('cover-longer', LATEST, LATER, close)   // 覆盖授予到期更晚
      pair('cover-same', LATER, LATER, close)      // 到期时刻相同
    }
    await new Promise((r) => setTimeout(r, Math.max(0, lapseAt - Date.now() + 200)))

    const dry6 = run(['--db', DBF, '--json'])
    const hit = new Set(dry6.changes.map((c) => c.id))
    for (const [k, id] of Object.entries(keep)) assert.equal(hit.has(id), false, '不许收口：' + k)
    for (const [k, id] of Object.entries(close)) assert.equal(hit.has(id), true, '应当收口：' + k)
    ok('覆盖授予已到期 / 先到期、或自己已到期：不动；期限盖得住：照收（两条规则各七种）')

    const rec6 = join(OUT, 'rec6.json')
    run(['--db', DBF, '--apply', '--record', rec6, '--json'])
    for (const [k, id] of Object.entries(keep)) assert.equal(statusOf(id), 'active', '执行后仍在：' + k)
    for (const [k, id] of Object.entries(close)) assert.equal(statusOf(id), 'revoked', '执行后已撤：' + k)
    ok('执行结果与预检一致')

    // 「执行时还没到期、回退时已经过期」：不靠等，把记录里一条前态的期限改成过去
    const record = JSON.parse(readFileSync(rec6, 'utf8'))
    const brief = close['m:cover-longer']
    record.changes.find((c) => c.id === brief).before.expires_at = Date.now() - 1
    const rec6b = join(OUT, 'rec6b.json')
    writeFileSync(rec6b, JSON.stringify(record) + '\n')
    const back = run(['--db', DBF, '--rollback', '--record', rec6b, '--json'])
    assert.equal(back.ok, true)
    assert.equal(back.restored.some((x) => x.revoked_id === brief), false)
    assert.equal(back.skipped.some((x) => x.id === brief), true)
    for (const [k, id] of Object.entries(close)) if (id !== brief) assert.equal(back.restored.some((x) => x.revoked_id === id), true, '应当恢复：' + k)
    ok('回退时原授予已过期限：只略过那一条，其余照常恢复')
  }
} finally {
  rmSync(OUT, { recursive: true, force: true })
}

console.log('area-grant-cleanup-migration-test: ' + pass + ' passed / 0 failed')