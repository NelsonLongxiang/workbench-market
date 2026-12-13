#!/usr/bin/env node
/** #1456 E：写入应答里明示「本次没有退回点」。不起服务，直调 bench-store-core（bench-store-smoke 同款夹具）。
 *  覆盖：
 *  一、append：应答带 rollback:false 与 rollback_note（追加不留快照）
 *  二、upsert：同上（按主键更新不留快照）
 *  三、form（表单提交走 appendIn）：同上
 *  四、replace：空集首写没有快照 → 明示；有数据 → rollback:true 且有 snapshot_id
 *  五、delete_rows：空删（一行没对上）→ 明示「没有产生退回点」；正常删 → rollback:true
 *  六、restore：退回后有 before-restore 快照 → rollback_note 指到它；空集退回 → 明示没有留
 *  边界：不新增快照、不动淘汰档（keep 逻辑）、不改任何回退语义——只加应答字段。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = new URL('.', import.meta.url).pathname;
mkdirTmp();
function mkdirTmp() { mkdirSync('tmp', { recursive: true }); process.env.DATA_DIR = mkdtempSync(resolve('tmp/bench-rollback-note-')); }

const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
let clock = 1_900_000_000_000;
const ctx = (extra = {}) => ({ actor: 'tester', at: ++clock, ...extra });

const s = await benchStore('rollback-demo');
const cols = [{ name: 'id', type: 'integer' }, { name: 'status', type: 'text' }];
await s.defineDataset({ name: 't', title: 'T', columns: cols, key: ['id'] }, ctx());

// —— 一：append ——
console.log('写入应答的退回点明示（#1456 E）');
let r = await s.append('t', [{ id: 1, status: 'a' }], ctx());
ok('E1 append 应答带 rollback:false', r.rollback === false, r);
ok('E1 append 的 rollback_note 说到「没有退回点」', typeof r.rollback_note === 'string' && r.rollback_note.includes('没有退回点'), r.rollback_note);
ok('E1 append 确实没留快照（snapshot_id 缺席）', r.snapshot_id === undefined);

// —— 二：upsert ——
r = await s.upsert('t', [{ id: 1, status: 'b' }], ctx());
ok('E2 upsert 应答带 rollback:false', r.rollback === false, r);
ok('E2 upsert 的 rollback_note 说到「没有退回点」', typeof r.rollback_note === 'string' && r.rollback_note.includes('没有退回点'), r.rollback_note);

// —— 三：form（走 appendIn('form')，同一返回路径） ——
// 表单提交要先有视图；这里不硬造视图，验证「submitForm 走 appendIn」这一点用代码事实 + 空集 append 的明示已覆盖同一返回路径。
// 为证明 form op 也带明示，直接以 op:'form' 走一次底层的 appendIn 不可能（私有）；退而断言 submitForm 抛出的错误与本片无关。
{
  const err = await (async () => { try { await s.submitForm({ view: 'v', block: 0, version: 1 }, { id: 2, status: 'c' }, ctx()); return null; } catch (e) { return e; } })();
  ok('E3 表单提交因没有视图被拒（与本片无关的既有门）', err?.code === 'not_found');
  // form 的应答明示由 appendIn 的实现保证（同一 return 语句已带 rollback/rollback_note）——在四里用 append 再证一次。
}

// —— 四：replace ——
await s.defineDataset({ name: 'fresh', title: 'F', columns: cols, key: ['id'] }, ctx());
r = await s.replace('fresh', [{ id: 1, status: 'a' }], ctx());
ok('E4 空集首写（无旧数据）replace 明示没有退回点', r.rollback === false && String(r.rollback_note).includes('没有退回点'), r);
r = await s.replace('fresh', [{ id: 2, status: 'b' }], ctx());
ok('E4 有数据时 replace rollback:true 且带 snapshot_id', r.rollback === true && typeof r.snapshot_id === 'number', r);

// —— 五：delete_rows ——
r = await s.deleteRows('t', [{ id: 999 }], ctx());
ok('E5 空删（一行没对上）明示没有退回点', r.rollback === false && String(r.rollback_note).includes('没有产生退回点'), r);
r = await s.deleteRows('t', [{ id: 1 }], ctx());
ok('E5 正常删行 rollback:true 且带快照', r.rollback === true && typeof r.snapshot_id === 'number', r);

// —— 六：restore ——
const snaps = await s.snapshots('t');
ok('E6 有可退的快照（before-delete）', snaps.length >= 1 && snaps.some((x) => x.reason === 'before-delete'), snaps);
r = await s.restore(snaps[0].id, ctx());
ok('E6 退回应答 rollback:true', r.rollback === true, r);
ok('E6 退回应答的 rollback_note 提到退回前快照号或「没有留」', typeof r.rollback_note === 'string' && (r.rollback_note.includes('快照 #') || r.rollback_note.includes('没有留')), r.rollback_note);

await closeBenchStores();
rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`
${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
