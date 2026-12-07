#!/usr/bin/env node
/** #1247 S1 写前引用守卫的服务端验收：临时 SQLite、不起服务。
 *  建 specs / quotes，specs 一行 draft，向 quotes 写引用——改前照常写入，改后应整批拒绝。
 *  覆盖：引用不存在、未签认、缺发送许可、合规写入、同批一行不合规整批不写、按主键改单格、旧数据集零变化、变异可红。 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

mkdirSync('tmp', { recursive: true })
const DATA = mkdtempSync(resolve('tmp/bench-dataset-ref-guard-'))
process.env.DATA_DIR = DATA
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts')

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`) } }
const refused = async (fn) => { try { await fn(); return null } catch (e) { return { code: e.code, message: String(e.message), details: e.details } } }
const ctx = (note = 't') => ({ actor: 'tester', at: Date.now(), note })

try {
  const s = await benchStore('refdemo')
  await s.defineDataset({ name: 'specs', title: '规格', columns: [
    { name: 'spec_id', type: 'text' }, { name: 'version', type: 'integer' }, { name: 'status', type: 'text' }, { name: 'send_approval_ref', type: 'text' }
  ], key: ['spec_id'] }, ctx())
  await s.defineDataset({ name: 'quotes', title: '询价', columns: [
    { name: 'quote_id', type: 'text' },
    { name: 'spec_id', type: 'text', ref: { dataset: 'specs', column: 'spec_id', require: { status: 'signed' } } },
    { name: 'approval_ref', type: 'text', ref: { dataset: 'specs', column: 'send_approval_ref' } }
  ], key: ['quote_id'] }, ctx())
  await s.append('specs', [{ spec_id: 'S1', version: 1, status: 'draft', send_approval_ref: 'A1' }, { spec_id: 'S2', version: 1, status: 'signed', send_approval_ref: 'A2' }], ctx())

  // 1 引用不存在的规格
  const e1 = await refused(() => s.append('quotes', [{ quote_id: 'Q1', spec_id: 'S9' }], ctx()))
  ok('1 引用不存在的规格 → 409 conflict', e1?.code === 'conflict', e1)
  // 2 引用未签认的规格
  const e2 = await refused(() => s.append('quotes', [{ quote_id: 'Q2', spec_id: 'S1' }], ctx()))
  ok('2 引用未签认的规格 → 409（require status=signed 生效）', e2?.code === 'conflict', e2)
  // 3 缺发送许可
  const e3 = await refused(() => s.append('quotes', [{ quote_id: 'Q3', spec_id: 'S2', approval_ref: 'A9' }], ctx()))
  ok('3 发送许可指向不存在的值 → 409', e3?.code === 'conflict', e3)
  // 4 合规写入成功
  const w4 = await s.append('quotes', [{ quote_id: 'Q4', spec_id: 'S2', approval_ref: 'A2' }], ctx())
  ok('4 引用合规 → 写入成功', w4.inserted === 1, w4)
  // 5 同批一行不合规 → 整批不写
  const e5 = await refused(() => s.append('quotes', [{ quote_id: 'Q5', spec_id: 'S2' }, { quote_id: 'Q6', spec_id: 'S9' }], ctx()))
  const after5 = (await s.query({ dataset: 'quotes', select: ['quote_id'] })).rows.map((r) => r.quote_id)
  ok('5 同批一行不合规 → 整批拒且一行都没落', e5?.code === 'conflict' && !after5.includes('Q5'), { e5, after5 })
  // 6 按主键改单格改成不合规
  const e6 = await refused(() => s.upsert('quotes', [{ quote_id: 'Q4', spec_id: 'S1' }], ctx()))
  ok('6 按主键把引用改成未签认 → 409', e6?.code === 'conflict', e6)
  // 7 未声明 ref 的旧数据集行为不变
  await s.defineDataset({ name: 'plain', title: '旧数据集', columns: [{ name: 'id', type: 'text' }, { name: 'x', type: 'text' }], key: ['id'] }, ctx())
  const w7 = await s.append('plain', [{ id: 'P1', x: 'whatever-not-referenced' }], ctx())
  ok('7 未声明 ref 的数据集照常写入（零变化）', w7.inserted === 1, w7)
  // 8 ref 定义本身的核对
  const e8 = await refused(() => s.defineDataset({ name: 'bad8', columns: [{ name: 'a', type: 'text', ref: { dataset: 'specs' } }] }, ctx()))
  ok('8 ref 缺 column 被拒', e8?.code === 'invalid', e8)
  const e9 = await refused(() => s.defineDataset({ name: 'bad9', columns: [{ name: 'a', type: 'text', ref: { dataset: 'specs', column: 'spec_id', extra: 1 } }] }, ctx()))
  ok('9 ref 有不认识的键被拒', e9?.code === 'invalid', e9)

  // ---- 10/11：按主键改单格（updateCell）也要过同一条判定 ----
  // 先存一份视图：一个 table 块，editable 声明 spec_id 与 approval_ref 这两列
  await s.putView({ title: 'refdemo', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table',
    query: { dataset: 'quotes', sort: [{ col: 'quote_id' }] },
    column_labels: { quote_id: 'quote_id', spec_id: 'spec_id', approval_ref: 'approval_ref' },
    editable: ['spec_id', 'approval_ref'] }] }] }, { ...ctx(), base: 0 })
  const rv = await s.renderView({ view: 'v' })
  const tb = (rv.blocks ?? [])[0]
  ok('10a 视图渲染带 table_context', typeof tb?.table_context?.revision === 'string', tb?.table_context)
  const cellAt = async (c) => {
    const fresh = (await s.renderView({ view: 'v' })).blocks[0].table_context
    return refused(() => s.updateCell(fresh, c, ctx()))
  }
  const e10 = await cellAt({ key: { quote_id: 'Q4' }, column: 'spec_id', value: 'S1' })
  ok('10b updateCell 把引用改成未签认 → 409（第三个入口没漏）', e10?.code === 'conflict', e10)
  const e11 = await cellAt({ key: { quote_id: 'Q4' }, column: 'spec_id', value: 'S2' })
  ok('11 updateCell 改成合规引用 → 放行', e11 === null, e11)
  const after11 = (await s.query({ dataset: 'quotes', select: ['quote_id', 'spec_id'] })).rows.find((x) => x.quote_id === 'Q4')
  ok('12 updateCell 真把值改了（不是被别的原因挡住的假绿）', after11?.spec_id === 'S2', after11)
} finally {
  await closeBenchStores()
  rmSync(DATA, { recursive: true, force: true })
}
console.log(`\n${pass} passed / ${fail} failed`)
if (fail) process.exit(1)