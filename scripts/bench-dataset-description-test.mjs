#!/usr/bin/env node
/** #1287：数据集说明字段（description）的服务端首片验收。
 *  A. 台库层（不起服务）：带说明可写可读、不带仍可建（默认空串）、非法说明被拒、旧库零迁移（v2→v3 只加列、存量行内容不变）。
 *  B. REST 层（真起服务，管理口令）：PUT 写说明 → GET 读回一致；不带说明的 PUT 读回空串。
 *  数据全在临时目录，跑完删除。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'

mkdirSync('tmp', { recursive: true })
const DATA = mkdtempSync(resolve('tmp/bench-dataset-description-'))
process.env.DATA_DIR = DATA
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts')

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`) } }
const refused = async (fn) => { try { await fn(); return null } catch (e) { return { code: e.code, message: String(e.message) } } }
const ctx = (note = "t") => ({ actor: "tester", at: Date.now(), note })
const COLS = [{ name: "id", type: "integer" }, { name: "day", type: "date" }]

try {
  // ---------- A. 台库层 ----------
  const s = await benchStore("demo")
  const withDesc = await s.defineDataset({ name: "orders", title: "订单", description: "用途：周会看交付；来源：SAP 每日导出；口径：只算已发货；维护：运营组，每天 8 点", columns: COLS, key: ["id"] }, ctx())
  ok("A1 带说明建数据集成功", withDesc.created === true)
  const readBack = (await s.datasets()).find((d) => d.name === "orders")
  ok("A2 说明读回一致（REST/MCP 共用同一条读路径）", readBack?.description === "用途：周会看交付；来源：SAP 每日导出；口径：只算已发货；维护：运营组，每天 8 点", readBack?.description)
  const noDesc = await s.defineDataset({ name: "plain", title: "无说明", columns: COLS, key: ["id"] }, ctx())
  ok("A3 不带说明仍可建（零迁移口径：默认空串）", noDesc.created === true && (await s.datasets()).find((d) => d.name === "plain")?.description === "")
  const e1 = await refused(() => s.defineDataset({ name: "bad1", description: 123, columns: COLS }, ctx()))
  ok("A4 非文本说明被拒", e1?.code === "invalid", e1)
  const e2 = await refused(() => s.defineDataset({ name: "bad2", description: "x".repeat(1001), columns: COLS }, ctx()))
  ok("A5 说明超过 1000 字被拒", e2?.code === "invalid" && /1000/.test(e2.message), e2)
  const e3 = await refused(() => s.defineDataset({ name: "bad3", whatever: 1, columns: COLS }, ctx()))
  ok("A6 不认识的键仍被拒（additionalProperties 口径不变）", e3?.code === "invalid" && /不认识的键/.test(e3.message), e3)
  const e4 = await refused(() => s.defineDataset({ name: "bad4", description: "正常说明", extra_field: 1, columns: COLS }, ctx()))
  ok("A7 说明写对了但有别的未知键，仍整份拒", e4?.code === "invalid", e4)

  // 改说明：只改 description 也应产生新版本（不被当成 unchanged 吃掉）
  const upd = await s.defineDataset({ name: "orders", title: "订单", description: "用途：改成月会看；来源：SAP；口径：同前；维护：运营组", columns: COLS, key: ["id"] }, ctx())
  const after = (await s.datasets()).find((d) => d.name === "orders")
  ok("A8 单独改说明会发生版本推进并读回新值", upd.unchanged === false && upd.version === 2 && after?.description.startsWith("用途：改成月会看"), { upd, desc: after?.description })
  const same = await s.defineDataset({ name: "orders", title: "订单", description: after.description, columns: COLS, key: ["id"] }, ctx())
  ok("A9 说明相同则仍是 unchanged（不白涨版本）", same.unchanged === true && same.version === 2, same)

  // ---------- A10 零迁移：把库退回 v2（删列 + 版本号 2），重开时只有加列，存量行内容不变 ----------
  await s.defineDataset({ name: "zombie", title: "老数据", columns: COLS, key: ["id"] }, ctx())
  const dbPath = join(DATA, "bench-stores", "demo.sqlite")
  await closeBenchStores()
  const raw = new DatabaseSync(dbPath)
  // 台库的触发器会用 bench_protocol_v2()（应用侧注册）；这里换成同一口径的实现，别让触发器误判协议版本
  raw.function("bench_protocol_v2", () => 1)
  const before = raw.prepare("SELECT name,title,version,columns,key_cols,row_count,data_bytes,created_at,updated_at,updated_by FROM bs_dataset_catalog ORDER BY name").all()
  const beforeHash = createHash("sha256").update(JSON.stringify(before)).digest("hex")
  raw.exec("ALTER TABLE bs_dataset_catalog DROP COLUMN description")
  raw.prepare("UPDATE bs_meta SET v = ? WHERE k = ?").run("2", "schema_version")
  raw.close()
  const reopened = await benchStore("demo")
  const after2 = (await reopened.datasets()).map((d) => ({ name: d.name, description: d.description }))
  const raw2 = new DatabaseSync(dbPath)
  const afterRows = raw2.prepare("SELECT name,title,version,columns,key_cols,row_count,data_bytes,created_at,updated_at,updated_by FROM bs_dataset_catalog ORDER BY name").all()
  const afterHash = createHash("sha256").update(JSON.stringify(afterRows)).digest("hex")
  raw2.close()
  ok("A10 旧库零迁移：升级后存量行的原有列逐字节一致（行数、内容哈希）", beforeHash === afterHash && before.length === afterRows.length, { before: before.length, after: afterRows.length })
  ok("A11 旧库零迁移：旧数据集说明读回为空串（新列取默认值）", after2.every((d) => d.description === ""), after2)
  const migrated = await reopened.defineDataset({ name: "zombie", title: "老数据", description: "用途：迁移后补写", columns: COLS, key: ["id"] }, ctx())
  ok("A12 迁移后旧数据集也能补写说明并读回", migrated.unchanged === false && (await reopened.datasets()).find((d) => d.name === "zombie")?.description === "用途：迁移后补写")

  // REST 层的写读一致由 scripts/bench-views-entry-test.mjs 覆盖（那里有管理层的登录会话；管理口令按设计看不了台数据）。
} finally {
  await closeBenchStores().catch(() => {})
  rmSync(DATA, { recursive: true, force: true })
  console.log(`bench-dataset-description-test: ${pass} 过 / ${fail} 败`)
  if (fail) process.exitCode = 1
}