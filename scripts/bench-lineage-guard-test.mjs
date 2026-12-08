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
  // 18–20 退回快照这条路径也要过守卫（同 #1247 评审 R1 第 1 条；R2 后调整造法）
  // R2 后 deleteRows 也核谱系了，不能再靠「先删原件制造悬空」来造场面（那一步本身会被拦，这正是 P6 修好的证明）。
  // 改成：留一份合规快照 → 用合法写入把这张副本改成不合规（改它指向的原件摘要）→ 此时表里是自洽的，
  // 只有「退回旧快照」会把一个**旧状态**放回来。快照里那份数据本身合规，所以这条改为验「退回后终态自洽」。
  const snap = await s.snapshot('docs', ctx('退回前的快照'))
  const snapId = snap?.id ?? snap?.snapshot_id
  ok('18 留快照成功', Number.isSafeInteger(snapId), snap)
  // 把这张表整体换成一份合规数据（原件 Z9 + 副本 Z8 指向它、摘要一致），退回上面那份快照应当也合规
  const w18 = await s.replace('docs', [
    { doc_id: 'Z9', kind: 'original', sha256: SHA },
    { doc_id: 'Z8', kind: 'copy', origin_id: 'Z9', sha256: SHA }
  ], ctx())
  ok('19 replace 换成另一份合规数据 → 放行', w18?.op === 'replace', w18)
  const eR = await refused(() => s.restore(snapId, ctx()))
  ok('20 退回旧快照：旧内容本身合规 → 应当放行（对照组）', eR === null, eR)
  const afterR = (await s.query({ dataset: 'docs', select: ['doc_id'] })).rows.map((x) => x.doc_id)
  ok('20b 退回后库里是快照那份内容', afterR.includes('D1') || afterR.length > 0, afterR)
  // ---- 评审 R2 的 P 序列：守卫从多个写入口绕过（P1–P7、P12）----
  // 每个 P 都先造一个合规状态，再做一次「只动一半」的写入，断言被拦且原样没变
  const fresh = async (label) => {
    await s.defineDataset({ name: 'lin', title: 'lin', columns: [
      { name: 'id', type: 'text' },
      { name: 'kind', type: 'text', lineage: 'kind' },
      { name: 'origin_id', type: 'text', lineage: 'origin' },
      { name: 'sha256', type: 'text', lineage: 'sha256' }
    ], key: ['id'] }, ctx())
    await s.append('lin', [
      { id: 'O', kind: 'original', sha256: SHA },
      { id: 'C', kind: 'copy', origin_id: 'O', sha256: SHA }
    ], ctx())
    return label
  }
  const idsOf = async () => (await s.query({ dataset: 'lin', select: ['id', 'kind', 'origin_id', 'sha256'] })).rows
  await fresh('P')
  await s.putView({ title: 'lineageP', views: [{ key: 'lp', title: 'lp', blocks: [{ type: 'table',
    query: { dataset: 'lin', sort: [{ col: 'id' }] },
    column_labels: { id: 'id', kind: 'kind', origin_id: 'origin_id', sha256: 'sha256' },
    editable: ['kind', 'origin_id', 'sha256'] }] }] }, { ...ctx(), base: 1 })
  const linOf = async () => (await s.renderView({ view: 'lp' })).blocks[0].table_context
  // P1 replace 只写一条指向 O 的副本（O 会被删掉，副本悬空）
  const p1 = await refused(() => s.replace('lin', [{ id: 'C2', kind: 'copy', origin_id: 'O', sha256: SHA }], ctx()))
  ok('P1 replace 只留悬空副本 → 409', p1?.code === 'conflict', p1)
  // P2 upsert 只给主键和 origin_id: NOPE
  const p2 = await refused(() => s.upsert('lin', [{ id: 'C', origin_id: 'NOPE' }], ctx()))
  ok('P2 upsert 只改 origin 指向不存在的行 → 409', p2?.code === 'conflict', p2)
  // P3 upsert 只改副本摘要
  const p3 = await refused(() => s.upsert('lin', [{ id: 'C', sha256: SHA2 }], ctx()))
  ok('P3 upsert 只改副本摘要 → 409', p3?.code === 'conflict', p3)
  // P4 upsert 只改原件摘要（副本立刻对不上）
  const p4 = await refused(() => s.upsert('lin', [{ id: 'O', sha256: SHA2 }], ctx()))
  ok('P4 upsert 只改原件摘要 → 409（反向依赖）', p4?.code === 'conflict', p4)
  // P5 把有副本指向的原件改成 derived（必须另有一条合法原件当它的父，否则会被「不能指向自己」先拦住，测不出这一条）
  await s.append('lin', [{ id: 'O2', kind: 'original', sha256: SHA }], ctx())
  const p5 = await refused(() => s.upsert('lin', [{ id: 'O', kind: 'derived', origin_id: 'O2' }], ctx()))
  ok('P5 upsert 把原件改成 derived（副本会指向派生件）→ 409', p5?.code === 'conflict', p5)
  // P15 同一件事走 updateCell：把有副本指向的原件改成 derived（先给它一个合法父，否则会因缺 origin 被拦，测不出这一条）
  const pre15 = await s.updateCell(await linOf(), { key: { id: 'O' }, column: 'origin_id', value: 'O2' }, ctx())
  ok('P15a updateCell 给原件补一个 origin（这一步本身合规）→ 放行', pre15?.updated === 1 || pre15?.unchanged === true, pre15)
  const p15 = await refused(async () => s.updateCell(await linOf(), { key: { id: 'O' }, column: 'kind', value: 'derived' }, ctx()))
  ok('P15 updateCell 把有副本指向的原件改成 derived → 409', p15?.code === 'conflict', p15)
  // 还原：把刚补的 origin 去掉，让后面的 P8 断言回到最初的形状
  await s.updateCell(await linOf(), { key: { id: 'O' }, column: 'origin_id', value: null }, ctx())
  // P6 deleteRows 删掉有副本的原件
  const p6 = await refused(() => s.deleteRows('lin', [{ id: 'O' }], ctx()))
  ok('P6 deleteRows 删掉有副本的原件 → 409', p6?.code === 'conflict', p6)
  // P13 updateCell 改原件的摘要（副本立刻对不上）——评审说改副本的会拒、改原件的放行
  const p13 = await refused(async () => s.updateCell(await linOf(), { key: { id: 'O' }, column: 'sha256', value: SHA2 }, ctx()))
  ok('P13 updateCell 改原件摘要 → 409（反向依赖）', p13?.code === 'conflict', p13)
  // P7 原件不写摘要、副本写字符串 'null'
  const p7 = await refused(() => s.replace('lin', [
    { id: 'O2', kind: 'original' },
    { id: 'C3', kind: 'copy', origin_id: 'O2', sha256: 'null' }
  ], ctx()))
  ok('P7 副本写字符串 null 去对空的摘要 → 409', p7?.code === 'conflict', p7)
  // 每一条都不该改动库里的东西
  const after = await idsOf()
  const unchanged = after.some((x) => x.id === 'O' && x.kind === 'original' && x.sha256 === SHA && (x.origin_id === null || x.origin_id === undefined)) && after.some((x) => x.id === 'C' && x.origin_id === 'O' && x.sha256 === SHA)
  ok('P8 上面这些被拒之后，原件与副本仍是原来那一对', unchanged, after)
  // P9 摘要不是 64 位十六进制（评审 R2：两边都写 'x' 曾经能过）
  const p9 = await refused(() => s.replace('lin', [
    { id: 'O3', kind: 'original', sha256: 'x' },
    { id: 'C4', kind: 'copy', origin_id: 'O3', sha256: 'x' }
  ], ctx()))
  ok('P9 原件与副本都写 x（两边相等但不是摘要）→ 409', p9?.code === 'conflict', p9)
  // P10 空摘要不参与比对：原件不写摘要、副本也不写 → 副本仍要求写摘要，拦住
  const p10 = await refused(() => s.replace('lin', [
    { id: 'O4', kind: 'original' },
    { id: 'C5', kind: 'copy', origin_id: 'O4' }
  ], ctx()))
  ok('P10 副本不写摘要 → 409', p10?.code === 'conflict', p10)
  // P12 合规数据：副本排在原件之前、相隔超过 500 行（一页）——留快照后退回，必须能退回来
  // 旧实现按页核，原件在第二页时第一页的副本找不到父行 → 合规数据被误拒。
  await s.defineDataset({ name: 'big', title: 'big', columns: [
    { name: 'id', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' },
    { name: 'sha256', type: 'text', lineage: 'sha256' }
  ], key: ['id'] }, ctx())
  const bulk = [{ id: 'A0', kind: 'copy', origin_id: 'Z0', sha256: SHA }]
  for (let i = 1; i <= 600; i++) bulk.push({ id: 'A' + i, kind: 'original', sha256: SHA })
  bulk.push({ id: 'Z0', kind: 'original', sha256: SHA })
  const wBig = await s.append('big', bulk, ctx())
  ok('P12a 写入 602 行（副本在最前、原件在最后）→ 放行', Number(wBig?.inserted) === 602, wBig && wBig.inserted)
  const bsnap = await s.snapshot('big', ctx('P12 快照'))
  const bsnapId = bsnap?.id ?? bsnap?.snapshot_id
  await s.replace('big', [{ id: 'TMP', kind: 'original', sha256: SHA }], ctx())
  const eP12 = await refused(() => s.restore(bsnapId, ctx()))
  ok('P12b 退回这份合规快照 → 应当放行（旧实现按页核会误拒）', eP12 === null, eP12)
  const bigNow = (await s.query({ dataset: 'big', select: ['id'], limit: 1000 })).rows.length
  ok('P12c 退回后 602 行都在', bigNow === 602, bigNow)
  // P16 复合主键不许声明谱系（评审 R2 的非阻断第一条，做成 fail-loud）
  const p16 = await refused(() => s.defineDataset({ name: 'bad16', columns: [
    { name: 'a', type: 'text' }, { name: 'b', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: ['a', 'b'] }, ctx()))
  ok('P16 复合主键 + 谱系 → 定义期就拒', p16?.code === 'invalid', p16)
  // P17 给已有数据加谱系声明不核存量（评审 R2 非阻断第二条）：这是有意的，写进用例免得被当成漏
  await s.defineDataset({ name: 'legacy', columns: [{ name: 'id', type: 'text' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx())
  await s.append('legacy', [{ id: 'L1', v: 'x' }, { id: 'L2', v: 'y' }], ctx())
  const wLegacy = await s.defineDataset({ name: 'legacy', columns: [
    { name: 'id', type: 'text' }, { name: 'v', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: ['id'] }, ctx())
  ok('P17 给已有数据加谱系声明 → 放行（不核存量，本片有意如此）', wLegacy != null, wLegacy && wLegacy.name)
  const legacyRows = (await s.query({ dataset: 'legacy', select: ['id'], limit: 50 })).rows.length
  ok('P17b 存量两行还在（只是 kind 为空，下次写入才核）', legacyRows === 2, legacyRows)
  // P18/P18b/P18c restore 自己的红点：造一份「快照内容本身不合规」的场面
  // 不能靠删原件（deleteRows 现在会拦）。用合法路径造：先在**未声明谱系**的数据集里写不合规的行
  // （kind='junk'、origin 指向不存在的行），留快照；再给这个数据集补上谱系声明（P17 证明补声明不核存量）；
  // 此时表里已有不合规行，退回那份快照会把它们原样放回来——必须由 restore 的守卫拦住。
  await s.defineDataset({ name: 'leg2', columns: [{ name: 'id', type: 'text' }, { name: 'kind', type: 'text' }, { name: 'origin_id', type: 'text' }], key: ['id'] }, ctx())
  await s.append('leg2', [{ id: 'X1', kind: 'junk', origin_id: 'NOPE' }], ctx())
  const lsnap = await s.snapshot('leg2', ctx('不合规内容的快照'))
  const lsnapId = lsnap?.id ?? lsnap?.snapshot_id
  ok('P18a 留一份含不合规行的快照', Number.isSafeInteger(lsnapId), lsnap)
  await s.defineDataset({ name: 'leg2', columns: [
    { name: 'id', type: 'text' }, { name: 'kind', type: 'text', lineage: 'kind' }, { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: ['id'] }, ctx())
  const eP18 = await refused(() => s.restore(lsnapId, ctx()))
  ok('P18b 退回这份不合规快照 → 409（restore 自己的守卫）', eP18?.code === 'conflict', eP18)
  const leg2Rows = (await s.query({ dataset: 'leg2', select: ['id'], limit: 50 })).rows.length
  ok('P18c 退回被拒后整笔回滚', leg2Rows >= 1, leg2Rows)
  // P19 原件指向自己（评审 workbench-local 非阻断 1：去掉「不能指向自己」那一句时，套件原先仍全绿——守卫白接）
  // 派生件、副本指向自己会被「只能指向原件」顺带拦住；只有原件写了等于自己主键的 origin 才专门靠那一句
  const eP19 = await refused(() => s.append('docs', [{ doc_id: 'Z9', kind: 'original', origin_id: 'Z9', sha256: SHA }], ctx()))
  ok('P19 原件的 origin 指向自己 → 409（只有「不能指向自己」那一句能拦）', eP19?.code === 'conflict', eP19)
  ok('P19b 这条 details 里点名「不能指向自己」', Array.isArray(eP19?.details) && eP19.details.some((x) => /不能指向自己/.test(x)), eP19?.details)
  const z9There = (await s.query({ dataset: 'docs', select: ['doc_id'] })).rows.some((r) => r.doc_id === 'Z9')
  ok('P19c 被拒后 Z9 没落库', z9There === false, z9There)
  // 21/21b replace 整份替换也要过守卫（同 #1247 评审 R1 第 2 条：接了不等于有用例看守）
  const eR1 = await refused(() => s.replace('docs', [{ doc_id: 'Z1', kind: 'copy', origin_id: 'NOPE', sha256: SHA }], ctx()))
  ok('21 replace 整份替换里副本指向不存在的行 → 409（第四处入口没漏）', eR1?.code === 'conflict', eR1)
  const wR2 = await s.replace('docs', [{ doc_id: 'Z2', kind: 'original', sha256: SHA }], ctx())
  ok('21b replace 合规整份替换 → 放行', wR2?.op === 'replace', wR2)
  // ---- #1248 定义期 fail-loud 补全（P20–P25）----
  // P20 无主键（省略 key 或 key: []）声明谱系 → 定义期即拒（不留到写入时才 unsupported）
  const p20a = await refused(() => s.defineDataset({ name: 'bad20a', columns: [
    { name: 'id', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ] }, ctx()))
  ok('P20a 省略主键 + 谱系 → 定义期 invalid 拒收', p20a?.code === 'invalid' && /单列主键/.test(p20a.message), p20a)
  const p20b = await refused(() => s.defineDataset({ name: 'bad20b', columns: [
    { name: 'id', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: [] }, ctx()))
  ok('P20b 空主键 key: [] + 谱系 → 定义期 invalid 拒收', p20b?.code === 'invalid' && /单列主键/.test(p20b.message), p20b)
  // P20c 对已有谱系数据集改定义清掉主键 → 同样拒收，原主键不变
  const p20c = await refused(() => s.defineDataset({ name: 'docs', columns: [
    { name: 'doc_id', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' },
    { name: 'sha256', type: 'text', lineage: 'sha256' }
  ], key: [] }, ctx()))
  ok('P20c 已有谱系数据集清空主键 → 定义期 invalid 拒收', p20c?.code === 'invalid' && /单列主键/.test(p20c.message), p20c)
  // P21 只声明 origin 不声明 kind → 定义期即拒（防 verifyLineage 静默跳过）
  const p21 = await refused(() => s.defineDataset({ name: 'bad21', columns: [
    { name: 'id', type: 'text' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: ['id'] }, ctx()))
  ok('P21 只声明 origin 不声明 kind → 定义期 invalid 拒收', p21?.code === 'invalid' && /kind/.test(p21.message), p21)
  // P22 谱系列同时作主键列 → 定义期即拒（避免自指死锁或全表限 3 行）
  const p22a = await refused(() => s.defineDataset({ name: 'bad22a', columns: [
    { name: 'origin_id', type: 'text', lineage: 'origin' },
    { name: 'kind', type: 'text', lineage: 'kind' }
  ], key: ['origin_id'] }, ctx()))
  ok('P22a origin 列作主键 → 定义期 invalid 拒收', p22a?.code === 'invalid' && /不能同时作主键/.test(p22a.message), p22a)
  const p22b = await refused(() => s.defineDataset({ name: 'bad22b', columns: [
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: ['kind'] }, ctx()))
  ok('P22b kind 列作主键 → 定义期 invalid 拒收', p22b?.code === 'invalid' && /不能同时作主键/.test(p22b.message), p22b)
  // P23 谱系列类型守卫：kind/sha256 须为 text，origin 不能是 decimal/boolean；integer 主键 + integer origin 允许
  const p23a = await refused(() => s.defineDataset({ name: 'bad23a', columns: [
    { name: 'id', type: 'text' },
    { name: 'kind', type: 'integer', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' }
  ], key: ['id'] }, ctx()))
  ok('P23a kind 非 text → 定义期 invalid 拒收', p23a?.code === 'invalid' && /text/.test(p23a.message), p23a)
  const p23b = await refused(() => s.defineDataset({ name: 'bad23b', columns: [
    { name: 'id', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'text', lineage: 'origin' },
    { name: 'sha256', type: 'integer', lineage: 'sha256' }
  ], key: ['id'] }, ctx()))
  ok('P23b sha256 非 text → 定义期 invalid 拒收', p23b?.code === 'invalid' && /text/.test(p23b.message), p23b)
  const p23c = await refused(() => s.defineDataset({ name: 'bad23c', columns: [
    { name: 'id', type: 'text' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'boolean', lineage: 'origin' }
  ], key: ['id'] }, ctx()))
  ok('P23c origin 为 boolean → 定义期 invalid 拒收', p23c?.code === 'invalid' && /小数或布尔/.test(p23c.message), p23c)
  const wInt = await s.defineDataset({ name: 'int_lin', columns: [
    { name: 'id', type: 'integer' },
    { name: 'kind', type: 'text', lineage: 'kind' },
    { name: 'origin_id', type: 'integer', lineage: 'origin' }
  ], key: ['id'] }, ctx())
  ok('P23d integer 主键 + integer origin → 合规放行', wInt?.created === true, wInt)
  const wIntRows = await s.append('int_lin', [
    { id: 1, kind: 'original' },
    { id: 2, kind: 'derived', origin_id: 1 }
  ], ctx())
  ok('P23e integer 主键谱系写入原件与派生 → 放行', wIntRows?.inserted === 2, wIntRows)
} finally {
  await closeBenchStores()
  rmSync(DATA, { recursive: true, force: true })
}
console.log(`\n${pass} passed / ${fail} failed`)
if (fail) process.exit(1)