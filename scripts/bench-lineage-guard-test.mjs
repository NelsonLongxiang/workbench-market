#!/usr/bin/env node
/** #1248 S1 跨行谱系守卫的服务端验收：临时 SQLite、不起服务、不连业务库。
 *  合成台里造合成行：原件 / 派生 / 副本 三态的写入、拒法与零变化。
 *  覆盖：原件放行、派生指向不存在被拒、派生指向派生被拒、副本摘要不一致被拒、副本摘要一致放行、
 *        同批写原件+副本、按主键把行改成副本、未声明谱系的数据集零变化、定义期形状校验。 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

mkdirSync('tmp', { recursive: true })
const DATA = mkdtempSync(resolve('tmp/bench-lineage-guard-'))
process.env.DATA_DIR = DATA
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts')

let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`) } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`) } }
const refused = async (fn) => { try { await fn(); return null } catch (e) { return { code: e.code, message: String(e.message), details: e.details } } }
const ctx = (note = 't') => ({ actor: 'tester', at: Date.now(), note })
const COLS = [
  { name: 'doc_id', type: 'text' },
  { name: 'kind', type: 'text', lineage: 'kind' },
  { name: 'origin_id', type: 'text', lineage: 'origin' },
  { name: 'sha256', type: 'text', lineage: 'sha256' }
]
const SHA = 'a'.repeat(64), SHA2 = 'b'.repeat(64)

try {
  const s = await benchStore('lineagedemo')
  await s.defineDataset({ name: 'docs', title: '证据', columns: COLS, key: ['doc_id'] }, ctx())

  // 1 原件照常写入
  const w1 = await s.append('docs', [{ doc_id: 'D1', kind: 'original', origin_id: null, sha256: SHA }], ctx())
  ok('1 原件（original）照常写入', w1.inserted === 1, w1)
  // 2 派生指向不存在的行
  const e2 = await refused(() => s.append('docs', [{ doc_id: 'D2', kind: 'derived', origin_id: 'NOPE' }], ctx()))
  ok('2 派生指向不存在的行 → 409', e2?.code === 'conflict', e2)
  // 3 派生指向自己这批里的原件（同批写入）
  const w3 = await s.append('docs', [{ doc_id: 'D3', kind: 'original', sha256: SHA }, { doc_id: 'D4', kind: 'derived', origin_id: 'D3' }], ctx())
  ok('3 同批里原件 + 派生一起写 → 放行', w3.inserted === 2, w3)
  // 4 派生指向派生（链式）被拒
  const e4 = await refused(() => s.append('docs', [{ doc_id: 'D5', kind: 'derived', origin_id: 'D4' }], ctx()))
  ok('4 只能指向原件，指向派生 → 409', e4?.code === 'conflict', e4)
  // 5 副本摘要与原件不一致
  const e5 = await refused(() => s.append('docs', [{ doc_id: 'D6', kind: 'copy', origin_id: 'D1', sha256: SHA2 }], ctx()))
  ok('5 副本摘要与原件不一致 → 409', e5?.code === 'conflict', e5)
  // 6 副本摘要一致
  const w6 = await s.append('docs', [{ doc_id: 'D7', kind: 'copy', origin_id: 'D1', sha256: SHA }], ctx())
  ok('6 副本摘要一致 → 放行', w6.inserted === 1, w6)
  // 7 派生/副本不给 origin
  const e7 = await refused(() => s.append('docs', [{ doc_id: 'D8', kind: 'copy', sha256: SHA }], ctx()))
  ok('7 副本不写 origin → 409', e7?.code === 'conflict', e7)
  // 8 kind 不是三个之一
  const e8 = await refused(() => s.append('docs', [{ doc_id: 'D9', kind: 'bogus', origin_id: 'D1' }], ctx()))
  ok('8 kind 不在 original/derived/copy → 拒绝', e8 !== null, e8)
  // 9 同批一行不合规 → 整批不写
  const e9 = await refused(() => s.append('docs', [{ doc_id: 'DA', kind: 'original', sha256: SHA }, { doc_id: 'DB', kind: 'copy', origin_id: 'NOPE', sha256: SHA }], ctx()))
  const after9 = (await s.query({ dataset: 'docs', select: ['doc_id'] })).rows.map((r) => r.doc_id)
  ok('9 同批一行不合规 → 整批拒且一行没落', e9?.code === 'conflict' && !after9.includes('DA'), { e9, after9 })
  // 10 按主键把已存在的行改成副本并给错摘要
  const e10 = await refused(() => s.upsert('docs', [{ doc_id: 'D3', kind: 'copy', origin_id: 'D1', sha256: SHA2 }], ctx()))
  ok('10 upsert 把原件改成摘要不对的副本 → 409', e10?.code === 'conflict', e10)
  // 11 未声明谱系的数据集零变化
  await s.defineDataset({ name: 'plain', title: '旧数据集', columns: [{ name: 'id', type: 'text' }, { name: 'x', type: 'text' }], key: ['id'] }, ctx())
  const w11 = await s.append('plain', [{ id: 'P1', x: 'whatever' }], ctx())
  ok('11 未声明 lineage 的数据集照常写入（零变化）', w11.inserted === 1, w11)
  // 12 定义期：两个 kind 列
  const e12 = await refused(() => s.defineDataset({ name: 'bad12', columns: [{ name: 'a', type: 'text', lineage: 'kind' }, { name: 'b', type: 'text', lineage: 'kind' }, { name: 'c', type: 'text', lineage: 'origin' }] }, ctx()))
  ok('12 两个 kind 列 → 拒绝', e12?.code === 'invalid', e12)
  // 13 定义期：有 kind 没 origin
  const e13 = await refused(() => s.defineDataset({ name: 'bad13', columns: [{ name: 'a', type: 'text', lineage: 'kind' }] }, ctx()))
  ok('13 有 kind 没 origin → 拒绝', e13?.code === 'invalid', e13)
  // 14 定义期：lineage 值不认识
  const e14 = await refused(() => s.defineDataset({ name: 'bad14', columns: [{ name: 'a', type: 'text', lineage: 'boss' }] }, ctx()))
  ok('14 lineage 值不认识 → 拒绝', e14?.code === 'invalid', e14)
  // 15/16 按主键改单格（updateCell）也要过同一条判定
  await s.putView({ title: 'lineagedemo', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table',
    query: { dataset: 'docs', sort: [{ col: 'doc_id' }] },
    column_labels: { doc_id: 'doc_id', kind: 'kind', origin_id: 'origin_id', sha256: 'sha256' },
    editable: ['kind', 'origin_id', 'sha256'] }] }] }, { ...ctx(), base: 0 })
  const ctxOf = async () => (await s.renderView({ view: 'v' })).blocks[0].table_context
  const e15 = await refused(async () => s.updateCell(await ctxOf(), { key: { doc_id: 'D3' }, column: 'origin_id', value: 'NOPE' }, ctx()))
  ok('15 updateCell 把原件指向不存在的行 → 409（第四个入口没漏）', e15?.code === 'conflict', e15)
  const e16 = await refused(async () => s.updateCell(await ctxOf(), { key: { doc_id: 'D3' }, column: 'kind', value: 'copy' }, ctx()))
  ok('16 updateCell 把原件改成副本但摘要与原件不符 → 409', e16?.code === 'conflict', e16)
  const e17 = await refused(async () => s.updateCell(await ctxOf(), { key: { doc_id: 'D3' }, column: 'kind', value: 'bogus' }, ctx()))
  ok('17 updateCell 把 kind 改成不认识的取值 → 拒绝', e17 !== null, e17)
  // 18–20 退回快照这条路径也要过守卫（同 #1247 评审 R1 第 1 条）
  // 造一个「快照里的内容本身就不合规」的局面：删行不过守卫，先删掉原件、留下一张指向它的副本，再留快照。
  // 这样退回快照等于把一张悬空副本放回表里，放回时必须拦住。
  const delOrigin = await s.deleteRows('docs', [{ doc_id: 'D1' }], ctx())
  ok('18 删掉原件 D1（删行不核谱系，这是已知的读侧缺口）', Number(delOrigin?.deleted) === 1, delOrigin)
  const snap = await s.snapshot('docs', ctx('含悬空副本的快照'))
  const snapId = snap?.id ?? snap?.snapshot_id
  ok('19 留快照成功（快照里 D7 指向已删的 D1）', Number.isSafeInteger(snapId), snap)
  // 先把 D7 删掉，让「退回」成为唯一能把悬空副本放回来的路径
  const delCopy = await s.deleteRows('docs', [{ doc_id: 'D7' }], ctx())
  ok('19b 再删掉那张悬空副本', Number(delCopy?.deleted) === 1, delCopy)
  const eR = await refused(() => s.restore(snapId, ctx()))
  ok('20 退回快照要把悬空副本放回来 → 409（第五条写行路径）', eR?.code === 'conflict', eR)
  const afterR = (await s.query({ dataset: 'docs', select: ['doc_id'] })).rows.map((x) => x.doc_id)
  ok('20b 退回被拒后整笔回滚，那张副本没回来', !afterR.includes('D7'), afterR)
  // 21/21b replace 整份替换也要过守卫（同 #1247 评审 R1 第 2 条：接了不等于有用例看守）
  const eR1 = await refused(() => s.replace('docs', [{ doc_id: 'Z1', kind: 'copy', origin_id: 'NOPE', sha256: SHA }], ctx()))
  ok('21 replace 整份替换里副本指向不存在的行 → 409（第四处入口没漏）', eR1?.code === 'conflict', eR1)
  const wR2 = await s.replace('docs', [{ doc_id: 'Z2', kind: 'original', sha256: SHA }], ctx())
  ok('21b replace 合规整份替换 → 放行', wR2?.op === 'replace', wR2)
} finally {
  await closeBenchStores()
  rmSync(DATA, { recursive: true, force: true })
}
console.log(`\n${pass} passed / ${fail} failed`)
if (fail) process.exit(1)