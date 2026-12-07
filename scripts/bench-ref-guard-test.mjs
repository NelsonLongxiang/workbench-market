#!/usr/bin/env node
/** #1247 写前引用守卫（S1）：列定义加 ref 后，写这一列必须指到同一台另一数据集的一行，且满足 ref.require 的等值条件。
 *  覆盖：引用不存在的规格 / 未签认的规格（require 不满足）/ 合规写入 / 同批一行不合规整批不写 /
 *  按主键更新把引用改成不合规的值 / 未声明 ref 的旧数据集照旧 / ref 形状写错被拒。不起服务，数据目录临时，跑完删。 */
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'

mkdirSync('tmp', { recursive: true })
const DATA = mkdtempSync(resolve('tmp/bench-ref-guard-'))
process.env.DATA_DIR = DATA
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts')

let pass = 0, fail = 0
const ok = (name, cond, detail) => { if (cond) { pass++; console.log('  ✓ ' + name) } else { fail++; console.log('  ✗ ' + name + ' ' + JSON.stringify(detail)) } }
const refused = async (fn) => { try { await fn(); return null } catch (e) { return e } }
const ctx = () => ({ actor: 'user:fixture', at: Date.now() })

try {
  const s = await benchStore('refbench')
  await s.defineDataset({ name: 'specs', columns: [
    { name: 'spec_id', type: 'text', required: true },
    { name: 'version', type: 'integer' },
    { name: 'status', type: 'text' },
  ], key: ['spec_id'] }, ctx())
  await s.append('specs', [{ spec_id: 'S-1', version: 1, status: 'signed' }, { spec_id: 'S-2', version: 1, status: 'draft' }], ctx())

  const built = await refused(() => s.defineDataset({ name: 'quotes', columns: [
    { name: 'quote_id', type: 'text', required: true },
    { name: 'spec_id', type: 'text', ref: { dataset: 'specs', column: 'spec_id', require: { status: 'signed' } } },
  ], key: ['quote_id'] }, ctx()))
  ok('ref 形状合法：建得出数据集', built === null, built && built.message)

  let e = await refused(() => s.append('quotes', [{ quote_id: 'Q-1', spec_id: 'S-404' }], ctx()))
  ok('引用不存在的规格：409 且点名第 1 行与列', e && e.code === 'conflict' && /第 1 行 spec_id/.test(String(e.message)), e && e.message)

  e = await refused(() => s.append('quotes', [{ quote_id: 'Q-2', spec_id: 'S-2' }], ctx()))
  ok('引用未签认的规格：409（require status=signed 不满足）', e && e.code === 'conflict' && String(e.message).includes('status=signed'), e && e.message)

  const good = await refused(() => s.append('quotes', [{ quote_id: 'Q-3', spec_id: 'S-1' }], ctx()))
  ok('引用已签认的规格：写成功', good === null, good && good.message)

  const before = (await s.query({ dataset: 'quotes' })).rows.length
  e = await refused(() => s.append('quotes', [{ quote_id: 'Q-4', spec_id: 'S-1' }, { quote_id: 'Q-5', spec_id: 'S-404' }], ctx()))
  const after = (await s.query({ dataset: 'quotes' })).rows.length
  ok('同批一行不合规：整批不写（行数不变）', e && e.code === 'conflict' && after === before, { code: e && e.code, before, after })

  e = await refused(() => s.upsert('quotes', [{ quote_id: 'Q-3', spec_id: 'S-2' }], ctx()))
  ok('按主键更新改成未签认的规格：409', e && e.code === 'conflict', e && e.message)
  const still = (await s.query({ dataset: 'quotes' })).rows.find((r) => r.quote_id === 'Q-3')
  ok('被拒之后原来那一格没被改', still && still.spec_id === 'S-1', still)

  await s.defineDataset({ name: 'legacy', columns: [{ name: 'id', type: 'integer' }, { name: 'ref_like', type: 'text' }], key: ['id'] }, ctx())
  const legacy = await refused(() => s.append('legacy', [{ id: 1, ref_like: 'anything' }], ctx()))
  ok('没声明 ref 的数据集：照常写，不做引用检查', legacy === null, legacy && legacy.message)

  e = await refused(() => s.defineDataset({ name: 'broken', columns: [{ name: 'id', type: 'text', ref: { dataset: 'specs' } }] }, ctx()))
  ok('ref 缺 column：invalid', e && e.code === 'invalid', e && e.message)

  const empty = await refused(() => s.append('quotes', [{ quote_id: 'Q-9', spec_id: null }], ctx()))
  ok('引用列留空：不查目标，照常写', empty === null, empty && empty.message)
} finally {
  await closeBenchStores().catch(() => {})
  console.log('bench-ref-guard-test: ' + pass + ' passed / ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
}
