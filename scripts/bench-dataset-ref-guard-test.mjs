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
    { name: 'spec_id', type: 'text', ref: { dataset: 'specs', column: 'spec_id', require: { status: 'signed' }, group: 'send' } },
    { name: 'approval_ref', type: 'text', ref: { dataset: 'specs', column: 'send_approval_ref', group: 'send' } }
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
  // ---- 13/14：评审必改 2 的两条「守卫没有用例看守」 ----
  // 13 整份替换（replace）也要过守卫
  const e13 = await refused(() => s.replace('quotes', [{ quote_id: 'R1', spec_id: 'S9' }], ctx()))
  ok('13 replace 整份替换里引用不存在的规格 → 409（第二处入口没漏）', e13?.code === 'conflict', e13)
  const w13 = await s.replace('quotes', [{ quote_id: 'R2', spec_id: 'S2', approval_ref: 'A2' }], ctx())
  ok('13b replace 合规整份替换 → 放行', w13?.op === 'replace', w13)
  // 14 退回快照（第五条写行路径）也要过守卫
  await s.append('quotes', [{ quote_id: 'K1', spec_id: 'S2', approval_ref: 'A2' }], ctx())
  await s.putView({ title: 'refdemo', views: [{ key: 'v2', title: 'v2', blocks: [{ type: 'table',
    query: { dataset: 'quotes', sort: [{ col: 'quote_id' }] },
    column_labels: { quote_id: 'quote_id', spec_id: 'spec_id', approval_ref: 'approval_ref' },
    editable: ['spec_id', 'approval_ref'] }] }] }, { ...ctx(), base: 1 })
  const rv2 = await s.renderView({ view: 'v2' })
  const tb2 = (rv2.blocks ?? [])[0]
  ok('14a 视图 v2 渲染出 table_context', typeof tb2?.table_context?.revision === 'string', tb2?.table_context && 'ok')
  // 14c–14e 退回快照这条路径：先留快照，再把规格撤回 draft、删掉那一行（直接重写会被 409 拦住），
  //        然后退回快照——放回的行必须同样过守卫，整笔回滚并说明是哪几处
  const snap = await s.snapshot('quotes', ctx('评审必改 1 的快照'))
  ok('14c 留快照成功', Number.isSafeInteger(snap?.id) || Number.isSafeInteger(snap?.snapshot_id), snap)
  const snapId = snap?.id ?? snap?.snapshot_id
  await s.upsert('specs', [{ spec_id: 'S2', version: 1, status: 'draft', send_approval_ref: 'A2' }], ctx())
  const del = await s.deleteRows('quotes', [{ quote_id: 'K1' }], ctx())
  ok('14d 撤回签认后删掉那一行', Number(del?.deleted) === 1, del)
  const rewrite = await refused(() => s.append('quotes', [{ quote_id: 'K1', spec_id: 'S2', approval_ref: 'A2' }], ctx()))
  ok('14e 直接重写被 409 拦住（对照）', rewrite?.code === 'conflict', rewrite)
  const eRestore = await refused(() => s.restore(snapId, ctx()))
  ok('14f 退回快照也要过守卫 → 409（第五条写行路径）', eRestore?.code === 'conflict', eRestore)
  const afterRestore = (await s.query({ dataset: 'quotes', select: ['quote_id'] })).rows.filter((x) => x.quote_id === 'K1')
  ok('14g 退回被拒后整笔回滚，那一行没回来', afterRestore.length === 0, afterRestore)
  // ---- 15/16：评审 R1 的两条「和 issue 验收对不上」的堵法 ----
  // 15 别的规格的发送许可不能过（同组引用必须落到同一条记录）
  const e15 = await refused(() => s.append('quotes', [{ quote_id: 'X1', spec_id: 'S2', approval_ref: 'A1' }], ctx()))
  ok('15 用别的规格的发送许可 → 409（同组引用必须同一行）', e15?.code === 'conflict', e15)
  ok('15b details 里带行号', Array.isArray(e15?.details) && e15.details.some((x) => /^第 \d+ 行/.test(x)), e15?.details)
  // 15c 逐列都合规、只有「同组必须同一行」能拦住的那种（评审 37f9f49d 指出 set>1 这行原本没被 pin）
  // 造法：S3 已签认（send_approval_ref=A3），S2 此时是 draft（上面用例 14 系列把它改回去了）。
  // 于是 spec_id=S3 单看合规（S3 已签认）、approval_ref=A2 单看也合规（A2 确是某行规格的许可），
  // 但两者指向的是不同行——只有同组比对能拦。逐列核先拦不住它。
  await s.append('specs', [{ spec_id: 'S3', version: 1, status: 'signed', send_approval_ref: 'A3' }], ctx())
  const e15c = await refused(() => s.append('quotes', [{ quote_id: 'X2', spec_id: 'S3', approval_ref: 'A2' }], ctx()))
  ok('15c 两列各自合规但指向不同行 → 409（只有同组比对能拦）', e15c?.code === 'conflict', e15c)
  ok('15d 这条 details 里点名「引用组」', Array.isArray(e15c?.details) && e15c.details.some((x) => /引用组/.test(x)), e15c?.details)
  // 16 目标数据集不存在、但这批根本没给引用值 → 照常写入
  await s.defineDataset({ name: 'orphan', title: '引用已退役目标', columns: [
    { name: 'id', type: 'text' },
    { name: 'gone_id', type: 'text', ref: { dataset: 'no_such_dataset', column: 'x' } }
  ], key: ['id'] }, ctx())
  const w16 = await refused(() => s.append('orphan', [{ id: 'O1' }], ctx()))
  ok('16 不给引用值 → 照常写入（目标数据集不存在也不拦）', w16 === null, w16)
  const e16 = await refused(() => s.append('orphan', [{ id: 'O2', gone_id: 'G1' }], ctx()))
  ok('16b 给了引用值但目标数据集不存在 → 409', e16?.code === 'conflict', e16)
  // ---- 17：改已有行的两个入口只带一部分列，要按写后的整行核「同组落同一行」 ----
  await s.defineDataset({ name: 'tickets', title: '带同组引用的单子', columns: [
    { name: 'id', type: 'text' },
    { name: 'spec_id', type: 'text', ref: { dataset: 'specs', column: 'spec_id', require: { status: 'signed' }, group: 'send' } },
    { name: 'approval_ref', type: 'text', ref: { dataset: 'specs', column: 'send_approval_ref', group: 'send' } },
    { name: 'memo', type: 'text' }
  ], key: ['id'] }, ctx())
  await s.upsert('specs', [{ spec_id: 'S2', version: 1, status: 'signed', send_approval_ref: 'A2' }, { spec_id: 'S3', version: 1, status: 'signed', send_approval_ref: 'A3' }], ctx())
  await s.append('tickets', [{ id: 'T1', spec_id: 'S2', approval_ref: 'A2' }, { id: 'T2', spec_id: 'S2', approval_ref: 'A2' }], ctx())
  const rowOf = async (id) => (await s.query({ dataset: 'tickets', filter: [{ col: 'id', op: '=', value: id }], select: ['spec_id', 'approval_ref', 'memo'] })).rows[0]
  const untouched = async (id) => { const r = await rowOf(id); return r?.spec_id === 'S2' && r?.approval_ref === 'A2' }
  const groupRefused = (e) => e?.code === 'conflict' && Array.isArray(e.details) && e.details.some((x) => /引用组 send/.test(x))
  const p1 = await refused(() => s.upsert('tickets', [{ id: 'T1', spec_id: 'S3' }], ctx()))
  ok('17a 按主键只改组里一列、改完整行指到两处 → 409 点名引用组', groupRefused(p1), p1)
  ok('17b 被拒后那一行没变', await untouched('T1'), await rowOf('T1'))
  const p2 = await refused(() => s.upsert('tickets', [{ id: 'T1', approval_ref: 'A3' }], ctx()))
  ok('17c 只改组里另一列同样拒', groupRefused(p2) && await untouched('T1'), p2)
  const p3 = await refused(() => s.upsert('tickets', [{ id: 'T2', memo: '合规的一行' }, { id: 'T1', spec_id: 'S3' }], ctx()))
  ok('17d 同批里一行不合格 → 整批不落，details 带行号', groupRefused(p3) && p3.details.some((x) => /^第 2 行/.test(x)) && (await rowOf('T2'))?.memo == null, { p3, t2: await rowOf('T2') })
  await s.putView({ title: 'refdemo', views: [{ key: 't', title: 't', blocks: [{ type: 'table',
    query: { dataset: 'tickets', sort: [{ col: 'id' }] },
    column_labels: { id: 'id', spec_id: 'spec_id', approval_ref: 'approval_ref', memo: 'memo' },
    editable: ['spec_id', 'approval_ref', 'memo'] }] }] }, { ...ctx(), base: 2 })
  const editCell = async (id, column, value) => {
    const fresh = (await s.renderView({ view: 't' })).blocks[0].table_context
    return refused(() => s.updateCell(fresh, { key: { id }, column, value }, ctx()))
  }
  const c1 = await editCell('T1', 'spec_id', 'S3')
  ok('17e 改单格改组里一列、改完整行指到两处 → 409', groupRefused(c1), c1)
  const c2 = await editCell('T1', 'approval_ref', 'A3')
  ok('17f 改单格改另一列同样拒，行没变', groupRefused(c2) && await untouched('T1'), c2)
  const both = await refused(() => s.upsert('tickets', [{ id: 'T1', spec_id: 'S3', approval_ref: 'A3' }], ctx()))
  ok('17g 两列一起换到同一行 → 放行', both === null && (await rowOf('T1'))?.spec_id === 'S3', both)
  // 清掉一列：组里只剩一个值，不比对（和新增行的空值口径一致），之后再填回同一行的值放行
  const clr = await editCell('T1', 'approval_ref', null)
  ok('17h 改单格清掉一列 → 放行', clr === null, clr)
  const wrong = await editCell('T1', 'approval_ref', 'A2')
  ok('17i 清掉后再填别处的值 → 409', groupRefused(wrong), wrong)
  const back = await editCell('T1', 'approval_ref', 'A3')
  ok('17j 填回同一行的值 → 放行', back === null, back)
  // 不回头：它指的行后来撤回签认，不挡与组无关的修改；动到组时按当时的状态核
  await s.upsert('specs', [{ spec_id: 'S3', version: 1, status: 'draft', send_approval_ref: 'A3' }], ctx())
  const m1 = await editCell('T1', 'memo', '改备注')
  const m2 = await refused(() => s.upsert('tickets', [{ id: 'T1', memo: '再改' }], ctx()))
  ok('17k 规格撤回签认后，与组无关的修改照常', m1 === null && m2 === null, { m1, m2 })
  const touch = await refused(() => s.upsert('tickets', [{ id: 'T1', approval_ref: 'A3' }], ctx()))
  ok('17l 撤回签认后动组里的列 → 按当时状态核，409', groupRefused(touch), touch)
  const drop = await editCell('T1', 'approval_ref', null)
  ok('17m 撤回签认后清掉许可 → 放行', drop === null, drop)
  // 目标列的值不唯一时（同一规格号两个版本），只改一列的结果要和整行写入一个口径
  await s.defineDataset({ name: 'spec_versions', title: '规格版本', columns: [
    { name: 'spec_id', type: 'text' }, { name: 'version', type: 'integer' }, { name: 'status', type: 'text' }, { name: 'send_approval_ref', type: 'text' }
  ], key: ['spec_id', 'version'] }, ctx())
  await s.defineDataset({ name: 'orders_v', title: '按版本引用', columns: [
    { name: 'id', type: 'text' },
    { name: 'spec_id', type: 'text', ref: { dataset: 'spec_versions', column: 'spec_id', require: { status: 'signed' }, group: 'send' } },
    { name: 'approval_ref', type: 'text', ref: { dataset: 'spec_versions', column: 'send_approval_ref', group: 'send' } }
  ], key: ['id'] }, ctx())
  await s.append('spec_versions', [{ spec_id: 'V', version: 1, status: 'draft', send_approval_ref: 'B1' }, { spec_id: 'V', version: 2, status: 'signed', send_approval_ref: 'B2' }], ctx())
  await s.append('orders_v', [{ id: 'O1', spec_id: 'V', approval_ref: 'B2' }], ctx())
  const full = await refused(() => s.append('orders_v', [{ id: 'O2', spec_id: 'V', approval_ref: 'B1' }], ctx()))
  const part = await refused(() => s.upsert('orders_v', [{ id: 'O1', approval_ref: 'B1' }], ctx()))
  ok('17n 许可换到未签认版本上：整行写入拒（对照），只改一列同样拒', groupRefused(full) && groupRefused(part), { full, part })

  // ---- 18：#1247 checkRefs 同组校验对齐（目标列不唯一时的整行写入 / 替换 / 快照回退 + 缺列防崩） ----
  // 同一规格号有两个已签认版本（V/v2/B2 与 V/v3/B3）：指向第二条已签认行的整行写入、替换与快照回退都必须放行
  await s.append('spec_versions', [{ spec_id: 'V', version: 3, status: 'signed', send_approval_ref: 'B3' }], ctx())
  const mvAppend = await refused(() => s.append('orders_v', [{ id: 'O3', spec_id: 'V', approval_ref: 'B3' }], ctx()))
  ok('18a 同规格号多个已签认版本：append 指向非首行（V/B3）放行', mvAppend === null, mvAppend)
  const mvReplace = await refused(() => s.replace('orders_v', [
    { id: 'O1', spec_id: 'V', approval_ref: 'B2' },
    { id: 'O3', spec_id: 'V', approval_ref: 'B3' }
  ], ctx()))
  ok('18b 同规格号多个已签认版本：replace 放行（并留下快照）', mvReplace === null, mvReplace)
  // 18c 用部分列 upsert 造出含 O3 的有效快照，再验证 restore 退回快照不会误拒
  await s.upsert('orders_v', [{ id: 'O1', approval_ref: 'B3' }], ctx())
  const snapV = await s.snapshot('orders_v', ctx('多版本快照'))
  await s.upsert('orders_v', [{ id: 'O1', approval_ref: 'B2' }], ctx())
  const mvRestore = await refused(() => s.restore(snapV.id, ctx()))
  const restoredApproval = (await s.query({ dataset: 'orders_v', select: ['id', 'approval_ref'] })).rows.find((r) => r.id === 'O1')?.approval_ref
  ok('18c 同规格号多个已签认版本：restore 恢复含非首行引用的快照放行', mvRestore === null && restoredApproval === 'B3', { mvRestore, restoredApproval })
  // 跨行错配仍必须拦截：新增一条未签认 v4/B4，用 V+B4 或跨规格共享批次许可的错配版本都必须 409 点名引用组
  await s.append('spec_versions', [
    { spec_id: 'V', version: 4, status: 'draft', send_approval_ref: 'B4' },
    { spec_id: 'W', version: 2, status: 'signed', send_approval_ref: 'BATCH' },
    { spec_id: 'X', version: 2, status: 'signed', send_approval_ref: 'BATCH' },
    { spec_id: 'W', version: 5, status: 'signed', send_approval_ref: 'BW5' }
  ], ctx())
  await s.defineDataset({ name: 'orders_v3', title: '三列同组引用', columns: [
    { name: 'id', type: 'text' },
    { name: 'spec_id', type: 'text', ref: { dataset: 'spec_versions', column: 'spec_id', require: { status: 'signed' }, group: 'g' } },
    { name: 'spec_ver', type: 'integer', ref: { dataset: 'spec_versions', column: 'version', group: 'g' } },
    { name: 'approval_ref', type: 'text', ref: { dataset: 'spec_versions', column: 'send_approval_ref', group: 'g' } }
  ], key: ['id'] }, ctx())
  const sharedOk = await refused(() => s.append('orders_v3', [{ id: 'M1', spec_id: 'X', spec_ver: 2, approval_ref: 'BATCH' }], ctx()))
  ok('18d 共享版本号与批次许可（X/v2/BATCH 非首行）：三列同组 append 放行', sharedOk === null, sharedOk)
  const crossBad = await refused(() => s.append('orders_v3', [
    { id: 'M2', spec_id: 'X', spec_ver: 2, approval_ref: 'BATCH' },
    { id: 'M3', spec_id: 'X', spec_ver: 5, approval_ref: 'BATCH' }
  ], ctx()))
  ok('18e 跨行错配（X 无 v5，v5 属 W）：409 点名第 2 行与引用组 g 且整批不落',
    crossBad?.code === 'conflict' && crossBad.details?.some((x) => /^第 2 行.*引用组 g/.test(x)) &&
    !(await s.query({ dataset: 'orders_v3', select: ['id'] })).rows.some((r) => r.id === 'M2'), crossBad)
  const partialMiss = await refused(() => s.append('orders_v3', [{ id: 'M4', spec_id: 'X', spec_ver: 99, approval_ref: 'BW5' }], ctx()))
  ok('18f 三列组一列不存在（ver=99）且另两列跨行（X vs BW5）：409 同时报缺值与引用组',
    partialMiss?.code === 'conflict' &&
    partialMiss.details?.some((x) => /spec_ver/.test(x) && /99/.test(x)) &&
    partialMiss.details?.some((x) => /引用组 g/.test(x)), partialMiss)
  // 目标列或 require 列被删后（且另一列已有可命中行），带引用组的写入应返回 409 conflict 而非原始 SQLite no such column 错
  await s.defineDataset({ name: 'drop_tgt', title: '会删列的目标', columns: [
    { name: 'k', type: 'text' }, { name: 'tag', type: 'text' }, { name: 'status', type: 'text' }
  ], key: ['k'] }, ctx())
  await s.append('drop_tgt', [{ k: 'K1', tag: 'T1', status: 'ok' }], ctx())
  await s.defineDataset({ name: 'drop_src', title: '带引用组', columns: [
    { name: 'id', type: 'text' },
    { name: 'k', type: 'text', ref: { dataset: 'drop_tgt', column: 'k', require: { status: 'ok' }, group: 'pair' } },
    { name: 'tag', type: 'text', ref: { dataset: 'drop_tgt', column: 'tag', group: 'pair' } }
  ], key: ['id'] }, ctx())
  await s.defineDataset({ name: 'drop_tgt', title: '删掉 tag 列', columns: [
    { name: 'k', type: 'text' }, { name: 'status', type: 'text' }
  ], key: ['k'] }, ctx(), { dropColumns: ['tag'] })
  const missCol = await refused(() => s.append('drop_src', [{ id: 'D1', k: 'K1', tag: 'T1' }], ctx()))
  ok('18g 目标引用列被删后写入：返回 409 conflict 而非 SQLite 缺列崩溃',
    missCol?.code === 'conflict' && missCol.details?.some((x) => /没有列 tag/.test(x)), missCol)
  await s.defineDataset({ name: 'drop_tgt', title: '恢复 tag 但删掉 require 的 status 列', columns: [
    { name: 'k', type: 'text' }, { name: 'tag', type: 'text' }
  ], key: ['k'] }, ctx(), { dropColumns: ['status'] })
  await s.upsert('drop_tgt', [{ k: 'K1', tag: 'T1' }], ctx())
  const missReq = await refused(() => s.append('drop_src', [{ id: 'D2', k: 'K1', tag: 'T1' }], ctx()))
  ok('18h 目标 require 列被删后写入：返回 409 conflict 而非 SQLite 缺列崩溃',
    missReq?.code === 'conflict' && missReq.details?.some((x) => /要求列 status/.test(x)), missReq)
  const singleMissNoGroupSpam = await refused(() => s.append('orders_v', [{ id: 'O9', spec_id: 'V', approval_ref: 'NO_SUCH' }], ctx()))
  ok('18i 两列组中一列单列已未命中：只报单列缺值，不叠加误导性「引用组」报错',
    singleMissNoGroupSpam?.code === 'conflict' &&
    singleMissNoGroupSpam.details?.some((x) => /NO_SUCH/.test(x)) &&
    !singleMissNoGroupSpam.details?.some((x) => /引用组/.test(x)), singleMissNoGroupSpam)
} finally {
  await closeBenchStores()
  rmSync(DATA, { recursive: true, force: true })
}
console.log(`\n${pass} passed / ${fail} failed`)
if (fail) process.exit(1)