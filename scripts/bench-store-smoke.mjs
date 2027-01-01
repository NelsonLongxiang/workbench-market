#!/usr/bin/env node
/** 台库冒烟（数据视图，docs/data-views.md）：不起服务，直接调 server/src/services/bench-store.ts，数据目录是临时的。
 *  覆盖：数据集定义与改列（加列、删列先留快照、改类型拒绝、改必填和设主键前核对现有行）；写入四种（整份替换、追加、按主键更新、按主键删行）
 *  的逐行校验、幂等键、上限；快照与退回；查询描述（筛选、分组、聚合、排序、参数、截断）和注入形态的名字与取值；
 *  视图描述的核对、版本、并发保存不覆盖、回退只移指针、差异；一个台的读写排队；台与台隔离；标识不能逃出目录；关掉重开数据还在；
 *  库比代码新时拒绝打开；备份副本。 */
import { mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Exercise a genuinely blocked transaction, not a race between a 1ms soft check and watchdog.
// The helper is inherited by test-owned workers; no product hook or timeout/oracle is changed.
const transactionFixture = new URL('./fixtures/bench-watchdog-transaction.mjs', import.meta.url).href;
if (!process.execArgv.includes(transactionFixture)) {
  const result = spawnSync(process.execPath, [...process.execArgv, '--import', transactionFixture, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

mkdirSync('tmp', { recursive: true });
const DATA = mkdtempSync(resolve('tmp/bench-store-smoke-'));
process.env.DATA_DIR = DATA;
const { benchStore, benchStoreExists, closeBenchStores, removeBenchStore, onBenchChange, configureBenchRuntime, benchRuntimeStats, stopBenchWorkerAbruptly } = await import('../server/src/services/bench-store.ts');
const { BENCH_LIMITS, planQuery } = await import('../server/src/bench-query.ts');
const { BenchHost, stageBenchRecovery } = await import('../server/src/services/bench-store-core.ts');
const { captureBenchStorageFence } = await import('../server/src/services/bench-registry.ts');
const { benchSqlKit, db } = await import('../server/src/db.ts');
const { validateViewDoc, diffJson } = await import('../server/src/bench-views.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
/** 期待被拒：返回错误（code、message、details），没被拒返回 null */
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return { code: e.code, message: String(e.message), details: e.details ?? [], ...(e.cause ? { cause: String(e.cause.message ?? e.cause) } : {}) }; } };
let clock = 1_800_000_000_000;
const ctx = (extra = {}) => ({ actor: 'tester', at: ++clock, ...extra });

try {
  const s = await benchStore('demo');
  const events = [];
  onBenchChange((c) => events.push(c));

  // —— 数据集 ——
  console.log('数据集');
  const cols = [
    { name: 'id', type: 'integer' }, { name: 'status', type: 'text', label: '状态' }, { name: 'done', type: 'integer' },
    { name: 'amount', type: 'decimal' }, { name: 'day', type: 'date' }, { name: 'at', type: 'datetime' }, { name: 'ok', type: 'boolean' },
  ];
  let r = await s.defineDataset({ name: 'runs', title: '运行', columns: cols, key: ['id'] }, ctx());
  ok('D1 新建数据集是第 1 版', r.created && r.version === 1);
  r = await s.defineDataset({ name: 'runs', title: '运行', columns: cols, key: ['id'] }, ctx());
  ok('D1 定义没变不产生新版本', r.unchanged && r.version === 1);
  let e = await refused(() => s.defineDataset({ name: 'Runs; DROP TABLE bs_meta', columns: cols }, ctx()));
  ok('D2 数据集名只认白名单写法', e?.code === 'invalid');
  e = await refused(() => s.defineDataset({ name: 'x', columns: [{ name: 'a"); DROP TABLE ds_runs; --', type: 'text' }] }, ctx()));
  ok('D2 列名只认白名单写法', e?.code === 'invalid');
  e = await refused(() => s.defineDataset({ name: 'x', columns: [{ name: 'a', type: 'blob' }] }, ctx()));
  ok('D2 不认识的类型被拒', e?.code === 'invalid');
  e = await refused(() => s.defineDataset({ name: 'x', columns: [{ name: 'a', type: 'text' }], key: ['b'] }, ctx()));
  ok('D2 主键列须在列定义里', e?.code === 'invalid');
  e = await refused(() => s.defineDataset({ name: 'x', columns: [{ name: 'a', type: 'text', html: '<b>' }] }, ctx()));
  ok('D2 列定义里多出来的键被拒', e?.code === 'invalid');
  e = await refused(() => s.defineDataset({ name: 'x', columns: Array.from({ length: BENCH_LIMITS.columns + 1 }, (_, i) => ({ name: `c${i}`, type: 'text' })) }, ctx()));
  ok('D3 列数超上限被拒', e?.code === 'limit');
  ok('D2 被拒的都没建出来', (await s.datasets()).map((d) => d.name).join() === 'runs');

  // —— 写入 ——
  console.log('写入');
  const row = (id, status, done, extra = {}) => ({ id, status, done, amount: done * 1.5, day: '2026-02-0' + ((id % 9) + 1), at: '2026-02-01T08:00:00+08:00', ok: id % 2 === 0, ...extra });
  r = await s.replace('runs', [row(1, 'a', 5), row(2, 'b', 7), row(3, 'a', 1)], ctx());
  ok('W1 整份替换写入 3 行', r.rows === 3 && r.row_count === 3 && r.snapshot_id === undefined);
  let q = await s.query({ dataset: 'runs', sort: [{ col: 'id' }] });
  ok('W1 读回的值和类型对（布尔、时间规范成 UTC）', q.rows[0].ok === false && q.rows[1].ok === true && q.rows[0].at === '2026-02-01T00:00:00.000Z' && q.rows[0].amount === 7.5, q.rows[0]);
  const bad = [
    [{ ...row(4, 'a', 1), done: '1' }, '整数列给了文本'],
    [{ ...row(4, 'a', 1), day: '2026-02-30' }, '不存在的日期'],
    [{ ...row(4, 'a', 1), at: '2026-02-01 08:00:00' }, '时间没带时区'],
    [{ ...row(4, 'a', 1), ok: 'yes' }, '布尔列给了文本'],
    [{ ...row(4, 'a', 1), amount: Infinity }, '小数不是有限数'],
    [{ ...row(4, 'a', 1), nope: 1 }, '多出来的列'],
    [{ status: 'a' }, '缺主键'],
    ['not-an-object', '行不是对象'],
    [{ ...row(4, 'a', 1), status: 'x'.repeat(BENCH_LIMITS.textChars + 1) }, '文本超长'],
  ];
  for (const [b, why] of bad) {
    e = await refused(() => s.append('runs', [row(9, 'z', 9), b], ctx()));
    ok(`W2 坏行整批拒收：${why}`, e?.code === 'invalid' && e.details.some((d) => d.startsWith('第 2 行')), e);
  }
  ok('W2 被拒的批次一行都没写进去', (await s.query({ dataset: 'runs' })).rows.length === 3);
  e = await refused(() => s.append('runs', [row(1, 'dup', 0)], ctx()));
  ok('W3 追加撞主键被拒', e?.code === 'conflict', e);
  e = await refused(() => s.append('runs', [row(7, 'a', 1), row(7, 'b', 2)], ctx()));
  ok('W3 同一批里主键重复被拒', e?.code === 'invalid' && e.details.some((d) => d.includes('重复')));
  const before3 = (await s.query({ dataset: 'runs' })).rows.length;
  const nested = [await refused(() => s.append('runs', [row(30, 'ok', 1), { ...row(31, 'ok', 1), status: { x: 1 } }], ctx())), await refused(() => s.upsert('runs', [{ id: 1, done: [1, 2] }], ctx()))];
  ok('W3b 行里有对象或数组的格：在递给线程之前就拒，说明第几行哪一列，整批没写', nested.every((x) => x?.code === 'invalid') && /第 2 行的 status 列不是单个值/.test(nested[0].message) && /第 1 行的 done 列/.test(nested[1].message) && (await s.query({ dataset: 'runs' })).rows.length === before3, nested);
  r = await s.append('runs', [row(4, 'c', 2)], ctx({ idemKey: 'idem-key-0001' }));
  const again = await s.append('runs', [row(4, 'c', 2)], ctx({ idemKey: 'idem-key-0001' }));
  ok('W4 同幂等键同内容：返回原结果，不重复写', r.row_count === 4 && again.duplicate === true && again.row_count === 4 && (await s.query({ dataset: 'runs' })).rows.length === 4);
  e = await refused(() => s.append('runs', [row(5, 'c', 2)], ctx({ idemKey: 'idem-key-0001' })));
  ok('W4 同幂等键不同内容被拒', e?.code === 'conflict');
  ok('W4b 重放的应答：duplicate 为 true 时 inserted 是 0（不会一边说插了一行一边说重复）', again.inserted === 0 && r.inserted === 1, { first: r.inserted, again: again.inserted });

  // 键按写的人隔开：另一个人用同一个键，等于没人用过——既不拿到前一个人的结果，也不报「键已用在另一份内容上」
  const byOther = await s.upsert('runs', [row(4, 'c', 2)], ctx({ actor: 'someone-else', idemKey: 'idem-key-0001' }));
  const byOtherAgain = await s.upsert('runs', [row(4, 'c', 2)], ctx({ actor: 'someone-else', idemKey: 'idem-key-0001' }));
  const byMeAgain = await s.append('runs', [row(4, 'c', 2)], ctx({ idemKey: 'idem-key-0001' }));
  ok('W4 另一个人用同一个键：照常写入，不算重复、不报冲突；各人重试各自认得', byOther.duplicate === undefined && byOther.op === 'upsert' && byOther.updated === 1 && byOtherAgain.duplicate === true && byOtherAgain.op === 'upsert' && byMeAgain.duplicate === true && byMeAgain.op === 'append', { byOther, byOtherAgain: byOtherAgain.duplicate, byMeAgain: byMeAgain.op });
  r = await s.upsert('runs', [{ id: 1, done: 50 }, { id: 6, status: 'new', done: 0 }], ctx());
  q = await s.query({ dataset: 'runs', filter: [{ col: 'id', op: 'in', values: [1, 6] }], sort: [{ col: 'id' }] });
  ok('W5 按主键更新：有则改（只改给了的列）、无则加', r.inserted === 1 && r.updated === 1 && q.rows[0].done === 50 && q.rows[0].status === 'a' && q.rows[1].status === 'new' && q.rows[1].amount === null, q.rows);
  r = await s.deleteRows('runs', [{ id: 6 }, { id: 999 }], ctx());
  ok('W6 按主键删行，删之前自动留快照', r.deleted === 1 && r.row_count === 4 && Number.isInteger(r.snapshot_id));
  {
    // 重放的应答：更新、删除也一样，duplicate 为 true 时 inserted、updated、deleted 全是 0
    const up1 = await s.upsert('runs', [{ id: 1, done: 51 }, { id: 6, status: 'new', done: 0 }], ctx({ idemKey: 'idem-upsert-01' }));
    const up2 = await s.upsert('runs', [{ id: 1, done: 51 }, { id: 6, status: 'new', done: 0 }], ctx({ idemKey: 'idem-upsert-01' }));
    ok('W6b 更新带幂等键重放：duplicate 为 true，inserted、updated 都是 0', up1.inserted === 1 && up1.updated === 1 && up2.duplicate === true && up2.inserted === 0 && up2.updated === 0, { up1, up2 });
    const del1 = await s.deleteRows('runs', [{ id: 6 }], ctx({ idemKey: 'idem-delete-01' }));
    const del2 = await s.deleteRows('runs', [{ id: 6 }], ctx({ idemKey: 'idem-delete-01' }));
    ok('W6b 删除带幂等键重放：duplicate 为 true，deleted、updated 都是 0', del1.deleted === 1 && del2.duplicate === true && del2.deleted === 0 && (del2.updated ?? 0) === 0 && del2.row_count === 4, { del1, del2 });
    await s.upsert('runs', [{ id: 1, done: 50 }], ctx()); // 还原，后面的检查照旧
  }
  e = await refused(() => s.deleteRows('runs', [{ id: 1, status: 'a' }], ctx()));
  ok('W6 删行的键只能是主键列', e?.code === 'invalid');
  e = await refused(() => s.append('runs', Array.from({ length: BENCH_LIMITS.rowsPerWrite + 1 }, (_, i) => row(1000 + i, 'x', 0)), ctx()));
  ok('W7 一次写入超行数上限被拒', e?.code === 'limit');
  e = await refused(() => s.replace('runs', [row(1, 'a', 1)], { actor: '', at: 1 }));
  ok('W8 没有操作者被拒', e?.code === 'invalid');
  e = await refused(() => s.replace('nope', [], ctx()));
  ok('W8 没有这个数据集', e?.code === 'not_found');
  const wl = await s.writes();
  ok('W9 写入记录只有摘要，没有内容', wl.length === 8 && wl.map((w) => w.op).join() === 'upsert,delete,upsert,delete,upsert,upsert,append,replace' && wl.map((w) => w.actor).join() === 'tester,tester,tester,tester,tester,someone-else,tester,tester' && wl.every((w) => /^[0-9a-f]{64}$/.test(w.body_sha256) && !('rows_json' in w) && !('result' in w)));
  // —— 冷读的改进：取值说明、服务端分配主键、查询描述的报错列出能用的键 ——
  console.log('冷读的改进');
  r = await s.defineDataset({ name: 'checks', title: '巡检', key: ['id'], columns: [{ name: 'id', type: 'integer', auto: true }, { name: 'result', type: 'text', values: { ok: '正常', bad: '异常' } }, { name: 'area', type: 'text' }] }, ctx());
  const chk = (await s.datasets()).find((d) => d.name === 'checks');
  ok('C1 列可以带取值说明 values；数据集清单原样给出；没写的列不多出这个键', r.created && JSON.stringify(chk.columns[1].values) === JSON.stringify({ ok: '正常', bad: '异常' }) && !('values' in chk.columns[2]) && chk.columns[0].auto === true, chk.columns);
  const badDefs = {
    valuesNotObject: await refused(() => s.defineDataset({ name: 'v1', columns: [{ name: 'a', type: 'text', values: ['ok'] }] }, ctx())),
    valuesEmptyMeaning: await refused(() => s.defineDataset({ name: 'v2', columns: [{ name: 'a', type: 'text', values: { ok: '' } }] }, ctx())),
    autoNotKey: await refused(() => s.defineDataset({ name: 'v3', columns: [{ name: 'a', type: 'integer', auto: true }] }, ctx())),
    autoText: await refused(() => s.defineDataset({ name: 'v4', key: ['a'], columns: [{ name: 'a', type: 'text', auto: true }] }, ctx())),
    autoTwoKeys: await refused(() => s.defineDataset({ name: 'v5', key: ['a', 'b'], columns: [{ name: 'a', type: 'integer', auto: true }, { name: 'b', type: 'integer' }] }, ctx())),
  };
  ok('C1 取值说明写成数组、意思是空的被拒；auto 只用于唯一的整数主键列', Object.values(badDefs).every((x) => x?.code === 'invalid'), Object.fromEntries(Object.entries(badDefs).map(([k, v]) => [k, v?.code ?? 'not-refused'])));
  r = await s.append('checks', [{ result: 'ok', area: '东' }, { result: 'bad', area: '东' }], ctx());
  const r2 = await s.append('checks', [{ result: 'bad', area: '西' }, { id: 10, result: 'ok', area: '西' }, { result: 'ok', area: '南' }], ctx());
  ok('C2 主键由服务端分配：没给主键的行按现有最大值往上数，应答的 ids 是分配到的号；给了的照用', JSON.stringify(r.ids) === '[1,2]' && JSON.stringify(r2.ids) === '[3,4]' && (await s.query({ dataset: 'checks', select: ['id'], sort: [{ col: 'id' }] })).rows.map((x) => x.id).join() === '1,2,3,4,10', { r: r.ids, r2: r2.ids });
  const r3 = await s.append('checks', [{ result: 'ok', area: '北' }, { id: 11, result: 'ok', area: '北' }], ctx()).catch((x) => ({ refused: x?.code ?? String(x) }));
  ok('C2 同一批里手填的主键正好是「现有最大 + 1」：自动分配的跳过这个号，不撞号、整批写进', JSON.stringify(r3.ids) === '[12]' && r3.inserted === 2, r3);
  await s.deleteRows('checks', [{ id: 11 }, { id: 12 }], ctx()); // 还原，后面的检查照旧
  const [p1, p2] = await Promise.all([s.append('checks', [{ result: 'ok', area: '北' }], ctx({ actor: 'seat-1' })), s.append('checks', [{ result: 'ok', area: '北' }], ctx({ actor: 'seat-2' }))]);
  ok('C2 两个席位同时追加：各拿各的号，不撞', p1.ids.length === 1 && p2.ids.length === 1 && p1.ids[0] !== p2.ids[0] && Math.min(p1.ids[0], p2.ids[0]) === 11, { p1: p1.ids, p2: p2.ids });
  const k1 = await s.append('checks', [{ result: 'bad', area: '南' }], ctx({ idemKey: 'auto-key-0001' }));
  const k2 = await s.append('checks', [{ result: 'bad', area: '南' }], ctx({ idemKey: 'auto-key-0001' }));
  ok('C2 带幂等键重放：不再分配新号，带回第一次分配的号，inserted 为 0', k2.duplicate === true && k2.inserted === 0 && JSON.stringify(k2.ids) === JSON.stringify(k1.ids) && (await s.query({ dataset: 'checks', filter: [{ col: 'area', op: '=', value: '南' }] })).rows.length === 2, { k1, k2 });
  e = await refused(() => s.query({ dataset: 'checks', group_by: ['area'] }));
  const e2 = await refused(() => s.query({ dataset: 'checks', filter: [{ column: 'area', op: '=', value: '东' }] }));
  ok('C3 查询描述里不认识的键：报错同时列出能用的键', e?.code === 'invalid' && /group_by/.test(e.message) && /能用的键：dataset、select、filter、group、measures、sort、limit、offset/.test(e.message) && /能用的键：col、op、value、values/.test(e2?.message ?? ''), { e: e?.message, e2: e2?.message });
  await s.append('checks', [{ result: 'ok', area: '东' }, { result: 'ok', area: '东' }, { result: 'ok', area: '西' }], ctx()); // 让各区的次数各不相同：东 4、西 3、北 2、南 2
  const asc = await s.query({ dataset: 'checks', group: ['area'], measures: [{ fn: 'count', as: 'n' }], sort: [{ col: 'n', dir: 'asc' }, { col: 'area' }] });
  const desc = await s.query({ dataset: 'checks', group: ['area'], measures: [{ fn: 'count', as: 'n' }], sort: [{ col: 'n', dir: 'desc' }, { col: 'area' }] });
  ok('C4 sort 的 dir 生效：按次数升序、降序排出来的次数正好相反', asc.rows.map((x) => x.n).join() === '2,2,3,4' && desc.rows.map((x) => x.n).join() === '4,3,2,2' && desc.rows[0].area === '东', { asc: asc.rows, desc: desc.rows });
  const cnt = await s.query({ dataset: 'checks', measures: [{ fn: 'count', as: 'n' }] });
  const cntCol = await s.query({ dataset: 'checks', measures: [{ fn: 'count', col: 'result', as: 'n' }] });
  ok('C4 count 不写 col 就是数行数（和行数一致）', cnt.rows[0].n === (await s.datasets()).find((d) => d.name === 'checks').row_count && cntCol.rows[0].n === cnt.rows[0].n, { cnt: cnt.rows, rows: (await s.datasets()).find((d) => d.name === 'checks').row_count });

  // —— 快照与退回 ——
  console.log('快照与退回');
  const before = (await s.query({ dataset: 'runs', sort: [{ col: 'id' }] })).rows;
  r = await s.replace('runs', [row(100, 'only', 1)], ctx());
  ok('S1 整份替换前自动留上一代', Number.isInteger(r.snapshot_id) && r.row_count === 1);
  const snaps = await s.snapshots('runs');
  ok('S1 快照清单有原因和行数，不带内容', snaps[0].reason === 'replace' && snaps[0].row_count === 4 && !('content' in snaps[0]));
  const back = await s.restore(snaps[0].id, ctx());
  const after = (await s.query({ dataset: 'runs', sort: [{ col: 'id' }] })).rows;
  ok('S2 退回上一代：数据逐行相同', JSON.stringify(after) === JSON.stringify(before) && back.row_count === 4);
  ok('S2 退回之前把当时的数据也留了快照（退错了能再退回来）', Number.isInteger(back.snapshot_id));
  e = await refused(() => s.restore(987654, ctx()));
  ok('S3 没有这份快照', e?.code === 'not_found');
  for (let i = 0; i < BENCH_LIMITS.snapshots + 3; i++) { await s.upsert('runs', [{ id: 1, done: 1000 + i }], ctx()); await s.snapshot('runs', ctx()); }
  ok('S4 快照个数有上限，旧的先清', (await s.snapshots('runs')).length === BENCH_LIMITS.snapshots);
  const sameA = await s.snapshot('runs', ctx()), sameB = await s.snapshot('runs', ctx());
  ok('S5 内容和最近一份相同：不再存一份，返回原来那份', sameA.id === sameB.id && (await s.snapshots('runs')).length === BENCH_LIMITS.snapshots);
  // 验收第一轮复现的挤出：整份替换留下的上一代，不该被「一行也没删到」的删除挤掉
  await s.defineDataset({ name: 'keep', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
  await s.replace('keep', [{ id: 1, v: 'good' }, { id: 2, v: 'good' }], ctx());
  const goodSnap = (await s.replace('keep', [{ id: 9, v: 'bad' }], ctx())).snapshot_id;
  let noop;
  for (let i = 0; i < BENCH_LIMITS.snapshots + 2; i++) noop = await s.deleteRows('keep', [{ id: 777 + i }], ctx());
  ok('S6 一行也没删到：不留快照', noop.deleted === 0 && noop.snapshot_id === undefined && noop.row_count === 1, noop);
  ok('S6 不改变数据的删除不占快照名额：替换前那份还在', (await s.snapshots('keep')).some((x) => x.id === goodSnap), await s.snapshots('keep'));
  await s.restore(goodSnap, ctx());
  ok('S6 替换前的数据找得回来', (await s.query({ dataset: 'keep', sort: [{ col: 'id' }] })).rows.map((x) => `${x.id}${x.v}`).join() === '1good,2good');
  e = await refused(() => s.deleteRows('keep', [{ v: 'good' }], ctx()));
  ok('S7 删行的键个数对、名字不对也被拒', e?.code === 'invalid', e);
  // 快照的行在库里一行一条，头里只有列定义和主键：不把整个数据集拼成一段文本
  const inproc = new BenchHost(join(DATA, 'inproc'), benchSqlKit('sqlite'));
  const core = await inproc.store('keep');
  await core.defineDataset({ name: 'keep', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }, { name: 'ok', type: 'boolean' }, { name: 'n', type: 'decimal' }], key: ['id'] }, ctx());
  const tricky = [{ id: 1, v: '带"引号"和\\反斜杠\n换行，和逗号', ok: true, n: 1.5 }, { id: 2, v: null, ok: false, n: null }, { id: 3, v: '[1,2]', ok: null, n: -0.25 }];
  await core.replace('keep', tricky, ctx());
  const snapId = (await core.replace('keep', [{ id: 9, v: 'x', ok: true, n: 0 }], ctx())).snapshot_id;
  await inproc.closeAll();
  const sdb = new DatabaseSync(join(DATA, 'inproc', 'keep.sqlite'));
  const headRow = sdb.prepare('SELECT content, row_count FROM bs_snapshots WHERE id = ?').get(snapId);
  const nRows = sdb.prepare('SELECT COUNT(*) AS n FROM bs_snapshot_rows WHERE snapshot_id = ?').get(snapId).n;
  sdb.close();
  ok('S8 快照：头里只有列定义和主键，行在快照的行表里一行一条', Object.keys(JSON.parse(headRow.content)).sort().join() === 'columns,key' && nRows === 3 && headRow.row_count === 3, { head: headRow.content.slice(0, 80), nRows });
  const core2 = await new BenchHost(join(DATA, 'inproc'), benchSqlKit('sqlite')).store('keep');
  await core2.restore(snapId, ctx());
  const backRows = (await core2.query({ dataset: 'keep', sort: [{ col: 'id' }] })).rows;
  ok('S8 退回之后和原来逐格相同：引号、反斜杠、换行、空、布尔、小数、长得像数组的文本', JSON.stringify(backRows) === JSON.stringify(tricky), backRows);
  // 超过一批（500 行）的也一行不差
  const many600 = Array.from({ length: 1234 }, (_, i) => ({ id: i, v: `行${i}`, ok: i % 2 === 0, n: i / 4 }));
  await core2.replace('keep', many600, ctx());
  const bigSnap = (await core2.replace('keep', [{ id: 1, v: 'x', ok: null, n: null }], ctx())).snapshot_id;
  await core2.restore(bigSnap, ctx());
  const backMany = (await core2.query({ dataset: 'keep', sort: [{ col: 'id' }], limit: 5000 })).rows;
  ok('S8 一千多行（跨三批）退回之后一行不差', backMany.length === 1234 && JSON.stringify(backMany) === JSON.stringify(many600));
  ok('S8 清掉的快照，它的行也跟着清', await (async () => { for (let i = 0; i < 8; i++) await core2.replace('keep', [{ id: i, v: String(i), ok: null, n: null }], ctx()); const ids = (await core2.snapshots('keep')).map((x) => x.id); await core2.close(); const d = new DatabaseSync(join(DATA, 'inproc', 'keep.sqlite')); const orphan = d.prepare(`SELECT COUNT(*) AS n FROM bs_snapshot_rows WHERE snapshot_id NOT IN (${ids.join(',')})`).get().n; d.close(); return orphan === 0 && ids.length === BENCH_LIMITS.snapshots; })());

  // #1437：行数过了 bigRows 的大集只留 bigSnapshots 份快照（5 万行以下照旧 5 份）
  console.log('大集快照（#1437）');
  const coreBig = await new BenchHost(join(DATA, 'inproc'), benchSqlKit('sqlite')).store('wide');
  await coreBig.defineDataset({ name: 'wide', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'integer' }], key: ['id'] }, ctx());
  const bigRowsN = BENCH_LIMITS.bigRows + 1000; // 留出余量：删几行之后仍在门槛之上
  await coreBig.replace('wide', Array.from({ length: bigRowsN }, (_, i) => ({ id: i, v: 0 })), ctx());
  ok('S9 行数过了 bigRows 的数据集认得出是大集', (await coreBig.datasets()).find((x) => x.name === 'wide')?.row_count === bigRowsN && bigRowsN > BENCH_LIMITS.bigRows);
  // 每次删一行都留一份快照（删行前的那份）；删 7 次看留下几份
  for (let i = 0; i < BENCH_LIMITS.snapshots + 2; i++) await coreBig.deleteRows('wide', [{ id: i }], ctx());
  const bigSnaps = await coreBig.snapshots('wide');
  ok('S9 大集只留 bigSnapshots 份，旧的先清', bigSnaps.length === BENCH_LIMITS.bigSnapshots && bigSnaps.every((x, i, a) => i === 0 || Number(a[i - 1].id) > Number(x.id)), bigSnaps.map((x) => x.id));
  await coreBig.close();
  const snapDb = new DatabaseSync(join(DATA, 'inproc', 'wide.sqlite'));
  const orphanBig = snapDb.prepare('SELECT COUNT(*) AS n FROM bs_snapshot_rows WHERE snapshot_id NOT IN (SELECT id FROM bs_snapshots)').get().n;
  snapDb.close();
  ok('S9 大集清掉的快照，它的行也跟着清', orphanBig === 0, orphanBig);

  // 写前快照（rollback: true）的名额：作废的先清掉再数，清的只是写前快照；它和别的快照各算各的
  console.log('写前快照的名额');
  {
    db.prepare("INSERT INTO bench_views (slug, title, created_by, created_at) VALUES ('slots', '名额', 'tester', 1)").run(); // 停用、恢复要核台的登记
    const slots = await benchStore('slots');
    const cell = (name) => slots.defineDataset({ name, columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'integer' }], key: ['id'] }, ctx());
    const plain = (name, v) => slots.upsert(name, [{ id: 1, v }], ctx()), withPoint = (name, v) => slots.upsert(name, [{ id: 1, v }], ctx({ rollback: true }));
    const valueOf = async (name) => (await slots.query({ dataset: name, sort: [{ col: 'id' }] })).rows.map((x) => x.v).join();
    const kinds = async (name) => (await slots.snapshots(name)).map((x) => (x.reason === 'before-write' ? (x.rollback_ready ? '能退' : '作废') : x.reason)).join();
    const peek = (sql) => { const d = new DatabaseSync(join(DATA, 'bench-stores', 'slots.sqlite'), { readOnly: true }); try { return d.prepare(sql).all(); } finally { d.close(); } };
    const points = () => peek("SELECT id, dataset FROM bs_snapshots WHERE reason = 'before-write' ORDER BY id");
    await cell('t1'); await plain('t1', 0);
    const byHand = await slots.snapshot('t1', ctx());
    const made = [];
    for (let v = 1; v <= 6; v++) made.push((await withPoint('t1', v)).snapshot_id);
    ok('S10 同一个数据集带 rollback 连写六次都写得进：写前快照留着最近一份、退得回去，手工留的那一份还在', await kinds('t1') === '能退,manual' && (await slots.snapshots('t1'))[1].id === byHand.id && await valueOf('t1') === '6', await slots.snapshots('t1'));
    const gone = await refused(() => slots.restore(made[0], ctx({ note: '退回第一次' })));
    await slots.restore(made[5], ctx({ note: '退回最近一次' }));
    ok('S10 退回的是最近一次写之前的样子；更早那几次的号，说得出为什么没有了', await valueOf('t1') === '5' && gone?.code === 'not_found' && /写前快照就作废/.test(gone.message), { v: await valueOf('t1'), gone });
    for (let i = 0; i < BENCH_LIMITS.snapshots + 1; i++) { await plain('t1', 100 + i); await slots.snapshot('t1', ctx()); }
    const five = (await slots.snapshots('t1')).filter((x) => x.reason === 'manual').map((x) => x.id);
    const beyond = await withPoint('t1', 200), kept5 = (await slots.snapshots('t1')).filter((x) => x.reason === 'manual').map((x) => x.id);
    ok('S11 别的快照留满了 5 份：照样能带 rollback 写，那 5 份一份不少', five.length === BENCH_LIMITS.snapshots && Number.isInteger(beyond.snapshot_id) && JSON.stringify(kept5) === JSON.stringify(five) && await kinds('t1') === '能退' + ',manual'.repeat(5), await slots.snapshots('t1'));
    await slots.snapshot('t1', ctx());
    ok('S11 再手工留一份：清掉的是最旧的那份手工快照，还退得回去的写前快照不被挤掉', await kinds('t1') === 'manual,能退' + ',manual'.repeat(4) && !(await slots.snapshots('t1')).some((x) => x.id === five.at(-1)), await slots.snapshots('t1'));
    await plain('t1', 300);
    for (let i = 2; i <= 9; i++) { await cell(`t${i}`); await plain(`t${i}`, 0); await withPoint(`t${i}`, 1); }
    await cell('t10'); await plain('t10', 0);
    const eight = JSON.stringify(points());
    const ninth = await refused(() => withPoint('t10', 1));
    ok('S12 每台 8 个数据集都还退得回去：第九个不收，写明是哪 8 个、怎么腾；整批没写，一份没清', points().length === 8 && ninth?.code === 'limit' && /现在留着的是 t2、t3、t4、t5、t6、t7、t8、t9。/.test(ninth.message) && /去掉 rollback/.test(ninth.message) && await valueOf('t10') === '0' && JSON.stringify(points()) === eight, { ninth, points: points() });
    const again = await withPoint('t5', 2);
    ok('S12 满着的时候，已经占着一格的那个照样能再写：换成新的一份，还是 8 份', Number.isInteger(again.snapshot_id) && points().length === 8 && await kinds('t5') === '能退' && await valueOf('t5') === '2', points());
    await plain('t3', 2);
    const freed = await withPoint('t10', 1);
    ok('S12 其中一个再写一次（不带 rollback 也行），就腾出一格', Number.isInteger(freed.snapshot_id) && !points().some((x) => x.dataset === 't3') && await kinds('t10') === '能退', points());
    for (const i of [2, 4, 5, 6]) await plain(`t${i}`, 9);
    const half = JSON.stringify(points()), clash = await refused(() => slots.append('t7', [{ id: 2, v: 1 }, { id: 1, v: 1 }], ctx({ rollback: true })));
    ok('S13 这一批没写成：清掉的、换掉的全回来，原来退得回去的还退得回去', clash?.code === 'conflict' && JSON.stringify(points()) === half && await kinds('t7') === '能退' && await valueOf('t7') === '1', { clash, points: points() });
    const fenceOf = (name) => slots.datasetFence(name), move = async (name, action) => slots.datasetLifecycle({ expected: await fenceOf(name), operationId: `slots-${name}-${action}`, action, reason: '合成退役', ...ctx() }, captureBenchStorageFence());
    await move('t8', 'retire'); await move('t8', 'restore');
    ok('S14 退役再恢复的：写前快照已经作废，恢复了也退不回去', await kinds('t8') === '作废' && (await refused(async () => slots.restore((await slots.snapshots('t8'))[0].id, ctx({ note: '退回' }))))?.code === 'conflict', await slots.snapshots('t8'));
    await slots.dropDataset('t9', ctx(), 1);
    await cell('t9'); await plain('t9', 0);
    await withPoint('t1', 400);
    ok('S14 再写一批，把作废的都清掉：退役恢复过的、删掉重建的也清；还退得回去的留着', points().map((x) => x.dataset).join() === 't7,t10,t1' && await kinds('t8') === '', points());
    await slots.dropDataset('t9', ctx(), 1);
    await slots.dropDataset('t10', ctx(), 1); await withPoint('t1', 500);
    const bin = (await slots.droppedDatasets()).find((x) => x.name === 't10'); await slots.undropDataset('t10', bin.snapshot_id, ctx());
    ok('S14 删掉的数据集：写前快照清了，删前那份还在，照样找得回来', !points().some((x) => x.dataset === 't10') && await valueOf('t10') === '1', { points: points(), bin });
    ok('S14 清掉的写前快照，它的行也跟着清', peek('SELECT COUNT(*) AS n FROM bs_snapshot_rows WHERE snapshot_id NOT IN (SELECT id FROM bs_snapshots)')[0].n === 0);
  }
  // —— 改列定义 ——
  console.log('改列定义');
  e = await refused(() => s.defineDataset({ name: 'runs', columns: cols.map((c) => (c.name === 'done' ? { ...c, type: 'text' } : c)), key: ['id'] }, ctx()));
  ok('C1 改列的类型被拒', e?.code === 'unsupported');
  e = await refused(() => s.defineDataset({ name: 'runs', columns: [...cols, { name: 'must', type: 'text', required: true }], key: ['id'] }, ctx()));
  ok('C2 已有数据时不能加必填列', e?.code === 'invalid');
  r = await s.defineDataset({ name: 'runs', title: '运行', columns: [...cols, { name: 'note', type: 'text' }], key: ['id'] }, ctx({ note: '加备注列' }));
  ok('C3 加可空列：新版本，原数据还在', r.version === 2 && r.added.join() === 'note' && (await s.query({ dataset: 'runs' })).rows.every((x) => x.note === null));
  e = await refused(() => s.defineDataset({ name: 'runs', columns: [...cols, { name: 'note', type: 'text', required: true }], key: ['id'] }, ctx()));
  ok('C4 列里有空值时不能改成必填', e?.code === 'invalid');
  e = await refused(() => s.defineDataset({ name: 'runs', columns: [...cols, { name: 'note', type: 'text' }], key: ['status'] }, ctx()));
  ok('C5 现有数据在新主键上有重复时不能改主键', e?.code === 'conflict', e);
  // 漏写的列里有数据：不点名就不存。以前只写新列会把旧列连数据一起删掉，应答里的 removed 没人看
  const runsNow = async () => JSON.stringify([(await s.datasets()).find((d) => d.name === 'runs'), (await s.query({ dataset: 'runs' })).rows, await s.snapshots('runs'), (await s.datasetVersions('runs')).length]);
  const asIs = await runsNow(), noAmount = cols.filter((c) => c.name !== 'amount'), define = (columns, dropColumns, key = ['id']) => s.defineDataset({ name: 'runs', title: '运行', columns, key }, ctx({ note: '删金额列' }), { dropColumns });
  e = await refused(() => define([{ name: 'extra', type: 'text' }], undefined, []));
  ok('C6a 只写新列：不存，点名哪几列、各有几行值，说清两种写法', e?.code === 'conflict' && cols.every((c) => !['id', 'status', 'amount'].includes(c.name) || e.message.includes(c.name + '（')) && e.message.includes('id（4 行有值）') && !e.message.includes('note') && /写回 columns/.test(e.message) && /drop_columns/.test(e.message), e?.message);
  e = await refused(() => define(noAmount));
  ok('C6b 少写两列：只点名有数据的那一列，全空的那一列不提', e?.code === 'conflict' && /amount（\d 行有值）/.test(e.message) && !e.message.includes('note'), e?.message);
  e = await refused(() => define(noAmount.filter((c) => c.name !== 'status'), ['amount']));
  ok('C6c 少写两列只点名一列：没点名的那一列照样拦', e?.code === 'conflict' && e.message.includes('status（') && !e.message.includes('amount（'), e?.message);
  e = await refused(() => define([...cols, { name: 'note', type: 'text' }], ['amount']));
  ok('C6d 点名要删、columns 里又写着：说清去掉哪一边', e?.code === 'invalid' && /amount 还写在 columns 里/.test(e.message), e?.message);
  const odd = []; for (const x of ['amount', [1], { amount: 1 }]) odd.push((await refused(() => define(noAmount, x)))?.code);
  ok('C6e drop_columns 不是一组列名：拒', odd.join() === 'invalid,invalid,invalid', odd);
  ok('C6f 被拦的几次什么都没动：定义、行、快照、版本数都和刚才一样', (await runsNow()) === asIs);
  r = await define(noAmount, ['amount']);
  ok('C6 点了名才删，全空的列不用点名；删列先自动留快照', r.version === 3 && r.removed.join() === 'amount,note' && Number.isInteger(r.snapshot_id));
  r = await define(noAmount, ['amount']);
  ok('C6g 同一句再来一次：那一列已经没了，当没有改动，不报错', r.unchanged === true && r.version === 3, r);
  // 同一种东西别按月份再拆一张：新建时把列几乎一样的点出来，只提示不拦
  {
    const fee = ['bill:text', 'sku:text', 'qty:integer', 'fee:decimal', 'day:date'], as = (list) => list.map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] }));
    const n = await benchStore('nearly-same'), make = async (name, list, more = {}) => n.defineDataset({ name, title: name + '的标题', columns: as(list), key: ['bill'], ...more }, ctx());
    const first = await make('fees_01', fee);
    ok('C7a 台里还没有像的：应答不带 similar', first.created && !('similar' in first) && !('similar_note' in first), first);
    await n.append('fees_01', [{ bill: 'B1', sku: 'S', qty: 1, fee: 2, day: '2026-01-02' }], ctx());
    const second = await make('fees_02', [...fee, 'note:text']);
    ok('C7b 又建一张列几乎一样的：照建，应答点名是哪一张、主键、几行、差哪一列，说清什么时候并、什么时候分开', second.created && second.version === 1
      && JSON.stringify(second.similar) === JSON.stringify([{ name: 'fees_01', title: 'fees_01的标题', key: ['bill'], row_count: 1, same_columns: 5, differ: ['note'] }])
      && /写进那一张/.test(second.similar_note) && /口径/.test(second.similar_note) && /就留着这一张/.test(second.similar_note), second);
    const again = await make('fees_02', [...fee, 'note:text', 'memo:text']);
    ok('C7c 改已有的表：不提', again.created === false && !('similar' in again), again);
    const typed = await make('fees_text', fee.map((x) => x.split(':')[0] + ':text').map((x, i) => (i < 2 ? x : x.replace(/^/, 't_'))));
    ok('C7d 名字不一样的列多了，不算像', !('similar' in typed), typed);
    const other = await make('fees_kind', ['bill:text', 'sku:text', 'qty:text', 'fee:text', 'day:date']);
    ok('C7e 列名一样、类型不一样的不算对得上', !('similar' in other), other.similar);
    const small = await make('pair_a', ['bill:text', 'sku:text', 'qty:integer']), small2 = await make('pair_b', ['bill:text', 'sku:text', 'qty:integer']);
    ok('C7f 不到四列的小表不比：碰巧一样的多', !('similar' in small) && !('similar' in small2), small2);
    for (const k of ['03', '04', '05']) await make('fees_' + k, fee);
    const many = await make('fees_06', fee);
    ok('C7g 像的有好几张：给最像的 3 张，列全一样的在前', many.similar.map((x) => x.name).join() === 'fees_01,fees_03,fees_04' && many.similar.every((x) => x.same_columns === 5 && !x.differ.length), many.similar);
    // 公共区的来源列（六列）是系统加的，不拿来比：四列里只对得上三列的两张，算上来源列就过八成了
    await n.defineDataset({ name: 'pub_a', columns: as(['x1:text', 'x2:text', 'x3:text', 'x4:text']), key: ['x1'] }, ctx(), { provenance: true });
    const pub = await n.defineDataset({ name: 'pub_b', columns: as(['x1:text', 'x2:text', 'x3:text', 'y4:text']), key: ['x1'] }, ctx(), { provenance: true });
    ok('C7h 系统加的来源列不参加比较', pub.created && !('similar' in pub), pub.similar);
    // 占满时：几乎一样的归成组点出来，接着怎么腾一眼看得到
    const left = BENCH_LIMITS.datasets - (await n.datasets()).length;
    for (let i = 0; i < left; i++) await make('pad_' + i, ['bill:text', `p${i}:text`]);
    const full = await refused(() => make('one_more', fee));
    const groups = full?.message.split('可以并成一张的：')[1];
    ok('C7i 占满时把列几乎一样的归成组点名：太多只列前三个，差得多的（fees_02 多了两列）、不到四列的、只有来源列一样的都不在里面', full?.code === 'limit' && groups === 'fees_01、fees_03、fees_04 等 5 个', full?.message);
  }
  await s.defineDataset({ name: 'blank_cols', columns: [{ name: 'a', type: 'text' }, { name: 'b', type: 'text' }] }, ctx());
  r = await s.defineDataset({ name: 'blank_cols', columns: [{ name: 'a', type: 'text' }] }, ctx());
  ok('C6h 空表少写一列：没有数据可丢，照旧直接存', r.version === 2 && r.removed.join() === 'b', r);
  await s.dropDataset('blank_cols', ctx());
  const seven = Array.from({ length: 7 }, (_, i) => ({ name: `c${i}`, type: 'text' }));
  await s.defineDataset({ name: 'blank_cols', columns: seven }, ctx());
  await s.append('blank_cols', [Object.fromEntries(seven.map((c) => [c.name, 'x']))], ctx());
  e = await refused(() => s.defineDataset({ name: 'blank_cols', columns: [{ name: 'a', type: 'text' }] }, ctx()));
  ok('C6i 漏写的列很多：列前 5 个，写明一共几列', e?.code === 'conflict' && e.message.includes('c4（1 行有值） 等 7 列') && !e.message.includes('c5（'), e?.message);
  await s.append('blank_cols', [{ c0: 'x' }, { c0: 'x', c1: 'x' }], ctx());
  e = await refused(() => s.defineDataset({ name: 'blank_cols', columns: seven.slice(2) }, ctx()));
  ok('C6j 只有一部分行有值：报的是有值的行数，不是总行数', e?.code === 'conflict' && e.message.includes('c0（3 行有值）、c1（2 行有值）'), e?.message);
  await s.dropDataset('blank_cols', ctx(), 3);
  {
    // 整份替换：原来有值的列、这一份里一个值都没有，多半是漏带了。以前照换，那一列就悄悄全空了，看报表的人事后才发现
    await s.defineDataset({ name: 'daily', columns: [{ name: 'id', type: 'integer' }, { name: 'sku', type: 'text' }, { name: 'qty', type: 'integer' }, { name: 'ok', type: 'boolean' }, { name: 'memo', type: 'text' }, { name: 'unused', type: 'text' }], key: ['id'] }, ctx());
    const day = (n, fill = (i) => ({ sku: `S${i}`, qty: 0, ok: false })) => Array.from({ length: n }, (_, i) => ({ id: i, ...fill(i) }));
    const now = async () => JSON.stringify([(await s.query({ dataset: 'daily', limit: 5000 })).rows, await s.snapshots('daily'), (await s.datasetWrites('daily', { actor: 'x', benchAdmin: true })).length]);
    const swap = (rows, emptyColumns, more = {}) => s.replace('daily', rows, ctx(more), { emptyColumns });
    r = await swap(day(40, (i) => ({ sku: i < 30 ? `S${i}` : '', qty: 0, ok: false, ...(i < 3 ? { memo: '记一笔' } : {}) }))); // sku 40 行里 30 行有值，另外 10 行是空串
    ok('E1 第一次写：本来就没有数据，不说哪一列空了', r.rows === 40 && r.emptied === undefined, r);
    const was = await now();
    const none = day(38, () => ({ qty: 1, ok: true })), saw = [];
    for (const rows of [none, none.map((x) => ({ ...x, sku: null })), none.map((x) => ({ ...x, sku: '' }))]) saw.push(await refused(() => swap(rows)));
    ok('E2 有值的列一行都没带、全写成 null、全写成空串：都不换，点名哪一列、现在有几行值，说清两种写法', saw.every((x) => x?.code === 'conflict' && x.message.includes('sku（现在 30 行有值）') && /补上再发/.test(x.message) && /empty_columns/.test(x.message)), saw.map((x) => x?.message));
    ok('E3 只点名多半是漏带的：原来零星几行有值的（备注 3 行）、从来没填过的，都不提', saw.every((x) => !/memo|unused/.test(x.message)), saw[0]?.message);
    ok('E4 被拦的几次什么都没动：行、快照、写入记录都和刚才一样', (await now()) === was);
    const odd = []; for (const x of ['sku', [1], ['nope']]) odd.push(await refused(() => swap(none, x)));
    ok('E5 empty_columns 不是一组列名、写了没有的列：拒，说清是哪一个', odd.map((x) => x?.code).join() === 'invalid,invalid,invalid' && odd[2].message.includes('nope'), odd.map((x) => x?.message));
    ok('E6 点名的是另一列：没点名的那一列照样拦', (await refused(() => swap(none, ['memo'])))?.message.includes('sku（现在 30 行有值）') && (await now()) === was);
    r = await swap(none, ['sku', 'qty'], { idemKey: 'emptied-once-1' });
    ok('E7 点了名就换，应答写明哪几列空了、原来几行有值；点名的列里有值的照样存', r.rows === 38 && JSON.stringify(r.emptied) === JSON.stringify([{ column: 'sku', had: 30 }, { column: 'memo', had: 3 }]) && Number.isInteger(r.snapshot_id) && (await s.query({ dataset: 'daily', limit: 1 })).rows[0].qty === 1, r);
    ok('E8 写入记录里也写着，页面照它显示', JSON.stringify((await s.datasetWrites('daily', { actor: 'x', benchAdmin: true })).map((w) => w.emptied ?? null)) === JSON.stringify([r.emptied, null]));
    const again = await swap(none, undefined, { idemKey: 'emptied-once-1' });
    ok('E9 同一个幂等键重发、没再点名：还是第一次的结果，不当成又漏带了', again.duplicate === true && JSON.stringify(again.emptied) === JSON.stringify(r.emptied), again);
    await s.restore(r.snapshot_id, ctx());
    ok('E10 退回替换前的那一份：那一列的值都回来了', Number((await s.query({ dataset: 'daily', filter: [{ col: 'sku', op: 'prefix', value: 'S' }], measures: [{ fn: 'count', as: 'n' }] })).rows[0].n) === 30);
    r = await swap(day(40, () => ({ sku: 'x', qty: 0, ok: false })));
    ok('E11 零星几行有值的列这次全空：照换，应答里写明', r.rows === 40 && JSON.stringify(r.emptied) === JSON.stringify([{ column: 'memo', had: 3 }]), r);
    r = await swap(day(40, () => ({ sku: 'x', qty: 0, ok: false, memo: '' })));
    const blank = await swap(day(40, () => ({ sku: 'x', qty: 0, ok: false })));
    ok('E12 一列全是 0、全是「否」也是有值；本来就空的、全是空串的列不再提', r.rows === 40 && r.emptied === undefined && blank.rows === 40 && blank.emptied === undefined, { r, blank });
    // 边上的几种：原来的行数、这一份的行数、有值的行数，折算下来够不够 5 行
    const edge = async (had, of, next) => { await swap(day(of, (i) => (i < had ? { sku: 'x' } : {})), ['sku', 'qty', 'ok']); return (await refused(() => swap(day(next, () => ({})))))?.code ?? 'ok'; };
    const cases = [[5, 10, 10], [4, 10, 100], [5, 100, 99], [5, 100, 100], [25, 25, 4], [25, 25, 5]], got = []; for (const c of cases) got.push(await edge(...c));
    ok('E13 原来 5 行以上有值、照比例这一份也该有 5 行以上，才拦', got.join() === 'conflict,ok,ok,conflict,ok,conflict', got);
    r = await swap([]);
    ok('E14 给空数组是清空整份：照旧，不当成漏带', r.rows === 0 && r.row_count === 0 && r.emptied === undefined, r);
    const seven = Array.from({ length: 7 }, (_, i) => ({ name: `c${i}`, type: 'text' }));
    await s.defineDataset({ name: 'daily7', columns: [{ name: 'id', type: 'integer' }, ...seven] }, ctx());
    await s.replace('daily7', day(6, () => Object.fromEntries(seven.map((c) => [c.name, 'x']))), ctx());
    e = await refused(() => s.replace('daily7', day(6, () => ({})), ctx()));
    ok('E15 漏带的列很多：列前 5 个，写明一共几列', e?.code === 'conflict' && e.message.includes('c4（现在 6 行有值） 等 7 列') && !e.message.includes('c5（'), e?.message);
    await s.dropDataset('daily', ctx()); await s.dropDataset('daily7', ctx(), 6);
  }
  {
    // 写的人给的一句说明：以前只核了长度，哪里都没存，「最近写入」的说明列永远是空的
    await s.defineDataset({ name: 'told', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
    const said = async () => (await s.datasetWrites('told', { actor: 'tester', benchAdmin: true })).map((w) => w.note), w1 = { id: 1, v: 'a' };
    const r1 = await s.replace('told', [w1], ctx({ note: '  第一天整份  ', idemKey: 'told-key-1' })), r2 = await s.upsert('told', [{ id: 2, v: 'b' }], ctx({ note: '补一行' })), r3 = await s.append('told', [{ id: 3, v: 'c' }], ctx({ note: '追加' })), r4 = await s.deleteRows('told', [{ id: 3 }], ctx({ note: '删掉重复的' }));
    const r5 = await s.append('told', [{ id: 4, v: 'd' }], ctx());
    ok('N1 整份替换、按主键更新、追加、删行时给的说明都留在写入记录里，应答也带着；没给的不编', JSON.stringify(await said()) === JSON.stringify([null, '删掉重复的', '追加', '补一行', '第一天整份']) && [r1, r2, r3, r4].map((x) => x.note).join('|') === '第一天整份|补一行|追加|删掉重复的' && !('note' in r5), { said: await said(), r5 });
    const again = await s.replace('told', [w1], ctx({ idemKey: 'told-key-1' }));
    ok('N2 同一个幂等键重发，说明写得不一样也是同一次：回第一次的说明，不多记一条', again.duplicate === true && again.note === '第一天整份' && (await said()).length === 5, again);
    e = await refused(() => s.append('told', [{ id: 9, v: 'x' }], ctx({ note: '长'.repeat(201) })));
    ok('N3 说明太长：整批不写', e?.code === 'invalid' && /200/.test(e.message) && (await said()).length === 5, e?.message);
    await s.dropDataset('told', ctx(), (await s.query({ dataset: 'told' })).rows.length);
  }
  const sn = (await s.snapshots('runs'))[0];
  const back2 = await s.restore(sn.id, ctx());
  ok('C6 从删列前的快照退回：已经不存在的列丢掉并说明', back2.dropped_columns.sort().join() === 'amount,note' && back2.row_count === 4);
  const dv = await s.datasetVersions('runs');
  ok('C7 列定义的历史版本都在，带说明', dv.map((v) => v.version).join() === '3,2,1' && dv[0].note === '删金额列');
  r = await s.defineDataset({ name: 'runs', title: '运行', columns: [...cols.filter((c) => c.name !== 'amount')], key: ['id', 'status'] }, ctx());
  e = await refused(() => s.append('runs', [{ id: 1, status: 'a', done: 0 }], ctx()));
  ok('C8 改主键后按新主键拦重复', r.version === 4 && e?.code === 'conflict');
  r = await s.defineDataset({ name: 'runs', title: '运行', columns: cols.filter((c) => c.name !== 'amount'), key: ['id'] }, ctx());
  ok('C8 主键改回去：原来因为进了主键才必填的列恢复可空', r.version === 5 && (await s.datasets()).find((d) => d.name === 'runs').columns.find((c) => c.name === 'status').required === false);

  // —— 查询 ——
  console.log('查询');
  await s.replace('runs', [row(1, 'a', 5), row(2, 'b', 7), row(3, 'a', 1), row(4, null, 2, { status: undefined })].map(({ amount, ...x }) => x), ctx());
  q = await s.query({ dataset: 'runs', group: ['status'], measures: [{ as: 'n', fn: 'count' }, { as: 'total', fn: 'sum', col: 'done' }, { as: 'avg_done', fn: 'avg', col: 'done' }], sort: [{ col: 'total', dir: 'desc' }] });
  ok('Q1 分组聚合与排序（空值排最后）', JSON.stringify(q.rows) === JSON.stringify([{ status: 'b', n: 1, total: 7, avg_done: 7 }, { status: 'a', n: 2, total: 6, avg_done: 3 }, { status: null, n: 1, total: 2, avg_done: 2 }]), q.rows);
  ok('Q1 输出列带类型和角色', q.columns.map((c) => `${c.name}:${c.type}:${c.role}`).join() === 'status:text:dimension,n:integer:measure,total:integer:measure,avg_done:decimal:measure');
  q = await s.query({ dataset: 'runs', filter: [{ col: 'day', op: 'prefix', value: '$month' }, { col: 'done', op: '>=', value: '$min' }], sort: [{ col: 'id' }] }, { month: '2026-02', min: '5' });
  ok('Q2 筛选栏参数（文本形态的数字照列类型转）', q.rows.map((x) => x.id).join() === '1,2');
  q = await s.query({ dataset: 'runs', filter: [{ col: 'day', op: 'prefix', value: '$month' }] }, { month: '' });
  ok('Q2 参数没给：这条筛选不生效', q.rows.length === 4);
  q = await s.query({ dataset: 'runs', filter: [{ col: 'status', op: 'is_null' }] });
  ok('Q3 判空', q.rows.length === 1 && q.rows[0].id === 4);
  q = await s.query({ dataset: 'runs', filter: [{ col: 'status', op: 'contains', value: 'A' }] });
  ok('Q3 「包含」区分大小写', q.rows.length === 0);
  q = await s.query({ dataset: 'runs', limit: 2, sort: [{ col: 'id', dir: 'desc' }] });
  ok('Q4 行数上限与截断标记', q.rows.length === 2 && q.truncated === true && q.rows[0].id === 4);
  // 注入形态：名字只认白名单，值只走参数
  const hostile = "a' OR '1'='1";
  q = await s.query({ dataset: 'runs', filter: [{ col: 'status', op: '=', value: hostile }] });
  ok('Q5 注入形态的取值只当文本比较', q.rows.length === 0);
  q = await s.query({ dataset: 'runs', filter: [{ col: 'status', op: '=', value: '$v' }] }, { v: "x'; DROP TABLE ds_runs; --" });
  ok('Q5 注入形态的参数只当文本比较，表还在', q.rows.length === 0 && (await s.query({ dataset: 'runs' })).rows.length === 4);
  for (const [spec, why] of [
    [{ dataset: 'runs; DROP TABLE bs_meta' }, '数据集名'],
    [{ dataset: 'bs_meta' }, '读固定表'],
    [{ dataset: 'runs', select: ['rid'] }, '读内部行号'],
    [{ dataset: 'runs', select: ['id, (SELECT v FROM bs_meta)'] }, '列名里塞子查询'],
    [{ dataset: 'runs', filter: [{ col: 'id', op: '= 1 OR 1', value: 1 }] }, '比较符里塞表达式'],
    [{ dataset: 'runs', measures: [{ as: 'n"; DROP TABLE ds_runs; --', fn: 'count' }] }, '别名里塞引号'],
    [{ dataset: 'runs', measures: [{ as: 'n', fn: 'count); DELETE FROM ds_runs; --' }] }, '函数名'],
    [{ dataset: 'runs', sort: [{ col: 'id', dir: 'asc; DROP TABLE ds_runs' }] }, '排序方向'],
    [{ dataset: 'runs', limit: 999999 }, '行数上限'],
    [{ dataset: 'runs', sql: 'SELECT 1' }, '多出来的键'],
    [{ dataset: 'runs', measures: [{ as: 't', fn: 'sum', col: 'status' }] }, '对文本列求和'],
    [{ dataset: 'runs', group: ['status'], select: ['id'] }, '分组时又写 select'],
    [{ dataset: 'runs', filter: [{ col: 'id', op: '=', value: 'abc' }] }, '整数列和文本比'],
  ]) {
    e = await refused(() => s.query(spec));
    ok(`Q6 不合格的查询被拒：${why}`, e?.code === 'invalid' || e?.code === 'not_found', e);
  }
  for (const op of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    e = await refused(() => s.query({ dataset: 'runs', filter: [{ col: 'id', op, value: 1 }] }));
    ok(`Q6 对象原型上的名字不是比较符：${op}`, e?.code === 'invalid', e);
  }
  e = await refused(async () => { q = await s.query({ dataset: 'runs', filter: [{ col: 'status', op: '=', value: '$constructor' }] }, {}); });
  ok('Q6 参数名撞上对象原型上的名字：当作没给', e === null && q.rows.length === 4, e ?? q.rows.length);
  ok('Q6 被拒之后数据还在', (await s.query({ dataset: 'runs' })).rows.length === 4);
  const plan = planQuery({ dataset: 'runs', filter: [{ col: 'status', op: '=', value: 'x' }, { col: 'id', op: 'in', values: [1, 2] }], group: ['status'], measures: [{ as: 'n', fn: 'count' }] }, new Map((await s.datasets()).map((d) => [d.name, d])), { params: {} });
  ok('Q7 语句里只有核对过的名字，值全在参数里', !plan.sql.includes("'") && plan.args.slice(0, 3).join() === 'x,1,2' && /^SELECT c_status AS "status", COUNT\(\*\) AS "n" FROM ds_runs WHERE /.test(plan.sql), plan.sql);

  // —— #1118 第 1 项：度量条件（where）与分段（bucket），写入方不再先做宽表 ——
  console.log('度量条件与分段');
  await s.defineDataset({ name: 'scores', title: '得分', columns: [{ name: 'id', type: 'integer' }, { name: 'kind', type: 'text' }, { name: 'score', type: 'decimal' }, { name: 'note', type: 'text' }], key: ['id'] }, ctx());
  const SCORES = [{ id: 1, kind: 'a', score: 5 }, { id: 2, kind: 'a', score: 15 }, { id: 3, kind: 'b', score: 25 }, { id: 4, kind: 'b', score: 35 }, { id: 5, kind: 'a', score: null }, { id: 6, kind: 'b', score: 10 }];
  await s.replace('scores', SCORES, ctx());
  const bkPick = (rows, ...ks) => rows.map((x) => ks.map((k) => x[k]));
  const bkBig = [{ col: 'score', op: '>=', value: 20 }];
  q = await s.query({ dataset: 'scores', group: ['kind'], measures: [{ as: 'n', fn: 'count' }, { as: 'big', fn: 'count', where: bkBig }, { as: 'big_sum', fn: 'sum', col: 'score', where: bkBig }, { as: 'kinds', fn: 'count_distinct', col: 'id', where: bkBig }] });
  ok('W1 条件计数、条件求和、条件去重计数：只算满足 where 的行，没有满足的求和是空', JSON.stringify(bkPick(q.rows, 'kind', 'n', 'big', 'big_sum', 'kinds')) === '[["a",3,0,null,0],["b",3,2,60,2]]', q.rows);
  const bkJoint = await s.query({ dataset: 'scores', group: [{ col: 'score', as: 'band', bucket: [20], labels: ['低', '高'] }], measures: [
    { as: 'n', fn: 'count', where: bkBig, format: { decimals: 0 } },
    { as: 'total', fn: 'sum', col: 'score', where: bkBig, format: { decimals: 2 } },
  ] });
  ok('W3 分段与条件计数、求和和 format 同时生效：不满足条件的分组保持零计数与空求和', JSON.stringify(bkPick(bkJoint.rows, 'band', 'n', 'total')) === '[["低",0,null],["高",2,60],[null,0,null]]', bkJoint.rows);
  ok('W3 条件计数（不带col）和条件求和均保留度量自己的显示格式', JSON.stringify(bkJoint.columns.filter(c => c.role === 'measure').map(c => [c.name, c.format])) === '[["n",{"decimals":0}],["total",{"decimals":2}]]', bkJoint.columns);
  const bkPq = (params) => s.query({ dataset: 'scores', measures: [{ as: 'hi', fn: 'count', where: [{ col: 'score', op: '>=', value: '$min' }] }] }, params);
  const bkWithMin = (await bkPq({ min: 30 })).rows[0].hi, bkNoMin = (await bkPq({})).rows[0].hi;
  ok('W2 where 里引用筛选栏参数：给了按参数算（1 行），没给这一条不生效（6 行都算）', bkWithMin === 1 && bkNoMin === 6, { withMin: bkWithMin, noMin: bkNoMin });
  q = await s.query({ dataset: 'scores', group: [{ col: 'score', as: 'band', bucket: [10, 20, 30] }], measures: [{ as: 'n', fn: 'count' }] });
  ok('B1 分段：按边界切成 <10、10–20、20–30、≥30，自动带序号 band_order 并按它排；空值单独一组排最后',
    JSON.stringify(bkPick(q.rows, 'band', 'band_order', 'n')) === '[["<10",0,1],["10–20",1,2],["20–30",2,1],["≥30",3,1],[null,null,1]]'
      && q.columns.some((c) => c.name === 'band' && c.role === 'dimension') && q.columns.some((c) => c.name === 'band_order' && c.type === 'integer'), q.rows);
  q = await s.query({ dataset: 'scores', group: ['kind', { col: 'score', as: 'band', bucket: [20], labels: ['低', '高'], label: '档位' }], measures: [{ as: 'n', fn: 'count' }], sort: [{ col: 'band', dir: 'desc' }, { col: 'kind' }] });
  ok('B2 自定说法、和普通列一起分组；按说法排序实际按序号排（高在前），空值仍在最后',
    JSON.stringify(bkPick(q.rows, 'kind', 'band', 'n')) === '[["b","高",2],["a","低",2],["b","低",1],["a",null,1]]' && q.columns.find((c) => c.name === 'band')?.label === '档位', q.rows);
  const bkBad = [
    [{ dataset: 'scores', group: [{ col: 'kind', as: 'k', bucket: [1] }] }, '分段用在文本列'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'b', bucket: [20, 10] }] }, '边界不递增'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'b', bucket: [] }] }, '没有边界'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'b', bucket: [1, 'x'] }] }, '边界不是数'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'b', bucket: [10], labels: ['只一个'] }] }, 'labels 个数不对'],
    [{ dataset: 'scores', group: ['kind', { col: 'score', as: 'kind', bucket: [10] }] }, '分段别名和分组列重名'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'b"; DROP TABLE ds_scores; --', bucket: [10] }] }, '分段别名里塞引号'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'b', bucket: [10], extra: 1 }] }, '分段多了不认识的键'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'c_score', bucket: [20] }], measures: [{ as: 'n', fn: 'count' }] }, '分段别名撞物理列 c_score（#1195 R1）'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'c_kind', bucket: [20] }], measures: [{ as: 'n', fn: 'count' }] }, '分段别名撞物理列 c_kind'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'c_id', bucket: [20] }], measures: [{ as: 'n', fn: 'count' }] }, '分段别名撞物理列 c_id'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'rid', bucket: [20] }], measures: [{ as: 'n', fn: 'count' }] }, '分段别名撞行号 rid'],
    [{ dataset: 'scores', group: [{ col: 'score', as: 'c', bucket: [20] }], measures: [{ as: 'n', fn: 'count' }] }, '分段别名 c 派生的序号列 c_order 撞数据列 order 的物理列（#1195 增量复评 R1）'],
    [{ dataset: 'scores', measures: [{ as: 'n', fn: 'count', where: [{ col: 'score', op: 'like', value: 1 }] }] }, 'where 不认识的比较符'],
    [{ dataset: 'scores', measures: [{ as: 'n', fn: 'count', where: [{ col: 'x"); DELETE FROM ds_scores; --', op: '=', value: 1 }] }] }, 'where 列名注入'],
    [{ dataset: 'scores', measures: [{ as: 'n', fn: 'count', where: { col: 'score', op: '=', value: 1 } }] }, 'where 不是数组'],
  ];
  const bkBadRes = [];
  for (const [spec, why] of bkBad) { const bkE = await refused(() => s.query(spec)); bkBadRes.push([why, bkE?.code]); }
  ok('B3 分段与 where 写法不对、分段别名撞台库内部列名（c_<列>、rid）一律 400（invalid），不执行', bkBadRes.every(([, c]) => c === 'invalid'), bkBadRes);
  // 有哪些列只告诉直接查数据集的人；看视图、看某一行来源的人不一定读得到整个数据集，他们那条路不列
  const missing = await refused(() => s.query({ dataset: 'scores', select: ['nope'] }));
  let quiet = null; try { planQuery({ dataset: 'scores', select: ['nope'] }, new Map([['scores', { name: 'scores', key: ['id'], columns: [{ name: 'id', type: 'integer' }] }]])); } catch (e) { quiet = e; }
  ok('B4 列名写错：直接查的人看到有哪些列，别的取数路径只说没有这一列', missing?.details?.length === 1 && missing.details[0].startsWith('scores 的列（列名:类型）：') && quiet?.message === missing.message && quiet?.details?.length === 0, { missing: missing?.details, quiet: quiet?.details });
  let shared = null; try { planQuery({ dataset: 'pool', select: ['nope'] }, new Map([['pool', { name: 'pool', key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: '_area', type: 'text', system: true }] }]]), { tellNames: true }); } catch (e) { shared = e; }
  ok('B5 带来源列的数据集：来源列和行号也读得到，一起列出来', shared?.details?.[0] === 'pool 的列（列名:类型）：id:integer、_area:text、_row:integer', shared?.details);
  const nameless = (defs, opts) => { try { planQuery({ dataset: 'scroes' }, new Map(defs.map((d) => [d.name, { key: ['id'], columns: [{ name: 'id', type: 'integer' }], ...d }])), opts); } catch (e) { return e; } return null; };
  const two = [{ name: 'scores' }, { name: 'teams' }, { name: '_sys_runs', source: 'SELECT 1' }], told = nameless(two, { tellNames: true }), untold = nameless(two), blank = nameless([], { tellNames: true });
  ok('B6 数据集名写错：直接查的人看到这个台有哪些（系统算出来的不列），别的取数路径只说没有', told?.code === 'not_found' && told.details?.[0] === '这个台有：scores、teams' && untold?.message === told.message && untold.details?.length === 0 && blank?.details?.[0] === '这个台还没有数据集', { told: told?.details, untold: untold?.details, blank: blank?.details });
  // 相邻的合法名字照常能用（核对只拦会撞内部列的，不误伤）：cscore、c1、rid2 及其派生 *_order 都不以 c_ 开头、不是 rid
  const bkNear = [];
  for (const as of ['cscore', 'c1', 'rid2', 'band']) { const r = await refused(() => s.query({ dataset: 'scores', group: [{ col: 'score', as, bucket: [20] }], measures: [{ as: 'n', fn: 'count' }] })); bkNear.push([as, r?.code ?? 'ok']); }
  ok('B3 和内部列名相邻、但不会撞的分段别名（cscore、c1、rid2、band）照常收', bkNear.every(([, c]) => c === 'ok'), bkNear);
  const bkAfter = (await s.query({ dataset: 'scores' })).rows.map((x) => [x.id, x.score]);
  ok('B3 原始数据保持原值（没有为汇总改写）', JSON.stringify(bkAfter) === JSON.stringify(SCORES.map((x) => [x.id, x.score])), bkAfter);
  const bkPlan = planQuery({ dataset: 'scores', filter: [{ col: 'kind', op: '=', value: 'a' }], group: [{ col: 'score', as: 'band', bucket: [10] }], measures: [{ as: 'n', fn: 'count', where: [{ col: 'score', op: '>', value: 1 }] }] }, new Map((await s.datasets()).map((d) => [d.name, d])), { params: {} });
  ok('B4 语句里只有核对过的名字；分段边界、说法和条件值都在参数里，排在 WHERE 的参数前面',
    !bkPlan.sql.includes("'") && JSON.stringify(bkPlan.args.slice(0, 8)) === '[10,"<10","≥10",10,0,1,1,"a"]', { sql: bkPlan.sql, args: bkPlan.args });

  // #1118 第 2 项：系统数据集 _reports 只在视图取数里（且要读报告的权限）可见；直接查、写都不认
  const sysQ = await refused(() => s.query({ dataset: '_reports' }));
  const sysW = await refused(() => s.append('_reports', [{ id: 1 }], ctx()));
  const sysList = (await s.datasets()).some((d) => d.name === '_reports');
  ok('S1 系统数据集 _reports：dataset_query 一类的直接查询不认（invalid）、写入口不收、数据集清单里没有', sysQ?.code === 'invalid' && !!sysW && !sysList, { sysQ, sysW, sysList });

  // —— 视图描述与版本 ——
  console.log('视图描述与版本');
  await s.defineDataset({ name: 'reports', columns: [{ name: 'title', type: 'text', required: true }, { name: 'kind', type: 'text' }] }, ctx());
  const doc = (title = '示例台') => ({ title, views: [
    { key: 'overview', title: '总览', blocks: [
      { type: 'filter-bar', fields: [{ name: 'month', kind: 'month' }, { name: 'st', kind: 'select', options: { dataset: 'runs', col: 'status' } }] },
      { type: 'stat', title: '完成', query: { dataset: 'runs', measures: [{ as: 'v', fn: 'sum', col: 'done' }] }, value: 'v' },
      { type: 'bar', title: '按状态', query: { dataset: 'runs', filter: [{ col: 'day', op: 'prefix', value: '$month' }], group: ['status'], measures: [{ as: 'n', fn: 'count' }] }, x: 'status', y: 'n' },
      { type: 'table', query: { dataset: 'runs', limit: 50 }, columns: ['id', 'status', 'done'], column_labels: { id: '编号', done: '完成数' } },
    ] },
    { key: 'report', title: '提报', blocks: [{ type: 'form', dataset: 'reports', fields: ['title', 'kind'] }] },
  ] });
  ok('V1 还没有版本时读到空', (await s.getView()) === null);
  const ds = new Map((await s.datasets()).map((d) => [d.name, d]));
  ok('V2 合格的视图描述没有问题', validateViewDoc(doc(), ds).length === 0, validateViewDoc(doc(), ds));
  const mut = (fn) => { const d = doc(); fn(d); return validateViewDoc(d, ds); };
  for (const [fn, why] of [
    [(d) => { d.views[0].blocks[1].type = 'iframe'; }, '不认识的组件类型'],
    [(d) => { d.views[0].blocks[1].html = '<script>alert(1)</script>'; }, '组件上多出来的键'],
    [(d) => { d.views[0].blocks[1].query.dataset = 'nope'; }, '数据集不存在'],
    [(d) => { d.views[0].blocks[1].value = 'done'; }, 'value 不是查询的输出列'],
    [(d) => { d.views[0].blocks[2].y = 'status'; }, 'y 不是数值'],
    [(d) => { d.views[0].blocks[2].query.filter[0].value = '$other'; }, '引用了筛选栏里没有的参数'],
    [(d) => { d.views[0].blocks[3].columns = ['amount']; }, '表格列不在输出里'],
    [(d) => { d.views[1].blocks[0].fields = ['kind']; }, '必填列不在表单里'],
    [(d) => { d.views[1].key = 'overview'; }, '视图 key 重复'],
    [(d) => { d.views[0].blocks[0].fields[1].options = { dataset: 'runs', col: 'nope' }; }, '选项的列不存在'],
    [(d) => { d.extra = 1; }, '顶层多出来的键'],
    [(d) => { d.views[0].blocks[1].span = 13; }, '栏数超出 12'],
  ]) ok(`V3 不合格的视图描述被指出：${why}`, mut(fn).length > 0);
  e = await refused(() => s.putView(mut ? (() => { const d = doc(); d.views[0].blocks[1].type = 'iframe'; return d; })() : null, ctx({ base: 0, note: '坏的' })));
  ok('V3 不合格的不产生新版本', e?.code === 'invalid' && (await s.viewVersions()).length === 0);
  e = await refused(() => s.putView(doc(), ctx({ base: 0 })));
  ok('V4 保存要写说明', e?.code === 'invalid');
  r = await s.putView(doc(), ctx({ base: 0, note: '第一版', actor: 'alice' }));
  ok('V5 第一次保存是第 1 版并生效', r.version === 1 && r.active_version === 1);
  r = await s.putView(doc(), ctx({ base: 1, note: '没改' }));
  ok('V5 内容没变不产生新版本', r.unchanged === true && r.version === 1);
  r = await s.putView(doc('示例台 改'), ctx({ base: 1, note: '改标题', actor: 'bob' }));
  ok('V6 基于最新版保存：第 2 版', r.version === 2);
  e = await refused(() => s.putView(doc('别人的改动'), ctx({ base: 1, note: '基于旧版', actor: 'carol' })));
  ok('V7 基于旧版保存被拒，并告知现在生效的是哪一版', e?.code === 'conflict' && e.details.join().includes('active_version=2'));
  const both = await Promise.allSettled([s.putView(doc('并发甲'), ctx({ base: 2, note: '甲' })), s.putView(doc('并发乙'), ctx({ base: 2, note: '乙' }))]);
  ok('V7 两个人同时基于同一版保存：只成一个，另一个被拒，不互相覆盖', both.filter((x) => x.status === 'fulfilled').length === 1 && both.filter((x) => x.status === 'rejected' && x.reason.code === 'conflict').length === 1);
  let vs = await s.viewVersions();
  ok('V8 版本清单：谁、说明、哪一版生效', vs.length === 3 && vs[0].active && vs[2].author === 'alice' && vs[1].note === '改标题');
  r = await s.rollbackView(1, ctx({ base: 3, note: '退回第一版' }));
  vs = await s.viewVersions();
  ok('V9 回退只移指针：版本一个不少，生效的是第 1 版', r.active_version === 1 && vs.length === 3 && vs.find((v) => v.active).version === 1 && (await s.getView()).content.title === '示例台');
  e = await refused(() => s.rollbackView(2, ctx({ base: 3, note: '看错了版本' })));
  ok('V9 回退也要基于当前生效的版本', e?.code === 'conflict');
  r = await s.putView(doc('回退之后再改'), ctx({ base: 1, note: '从第一版接着改' }));
  ok('V9 回退之后接着改：版本号接着往后排', r.version === 4);
  const diff = await s.diffViews(1, 4);
  ok('V10 两版差异给出路径', diff.length === 1 && diff[0].path === '/title' && diff[0].change === 'changed', diff);
  ok('V10 视图换了先后不算改动，多一个组件算', diffJson(doc(), { ...doc(), views: [...doc().views].reverse() }).length === 0 && diffJson({ a: [1] }, { a: [1, 2] })[0].change === 'added');
  ok('V11 指定版本可读（预览用）', (await s.getView(2)).content.title === '示例台 改' && (await s.getView(2)).active_version === 4);
  await s.defineDataset({ name: 'reports', columns: [{ name: 'title', type: 'text', required: true }] }, ctx());
  e = await refused(() => s.rollbackView(1, ctx({ base: 4, note: '退回' })));
  ok('V12 旧版本引用的列已经不在了：不能生效', e?.code === 'invalid' && e.details.some((d) => d.includes('kind')), e);
  const ch = await s.changes();
  ok('V13 变更记录：保存、回退、列定义、快照、退回都在', ['view.put', 'view.rollback', 'dataset.define', 'dataset.snapshot', 'dataset.restore'].every((k) => ch.some((c) => c.kind === k)));
  ok('V13 每次变更提交之后通知一次', events.some((c) => c.kind === 'view.put' && c.bench === 'demo' && c.to === 2) && events.some((c) => c.kind === 'data.replace'));

  // —— 没人用的数据集，以前哪一版视图用过（数据集管理页） ——
  console.log('没人用的数据集，以前哪一版视图用过');
  {
    const u = await benchStore('used-before'), names = ['a', 'b', 'c', 'd', 'never'];
    for (const n of names) await u.defineDataset({ name: n, columns: [{ name: 'id', type: 'integer', label: '编号' }], key: ['id'] }, ctx());
    const table = (n) => ({ type: 'table', query: { dataset: n } }), view = (key, title, ...uses) => ({ key, title, blocks: uses.map(table) });
    let at = 0;
    const put = async (base, title, ...views) => { const c = ctx({ base, note: '合成' }); at = c.at; return u.putView({ title, views }, c); };
    let un = (await u.datasetUsage()).before;
    ok('U1 还没有视图：一个都没用过，也不说从什么时候起', un.from === null && JSON.stringify(un.last) === '{}', un);
    await put(0, '一', view('w', '周会', 'a', 'b', 'a'), view('p', '付款', 'a')); const t1 = at;
    await put(1, '二', view('w', '周会', 'b', 'd')); const t2 = at;
    await put(2, '三', view('w', '周会', 'c')); const t3 = at;
    un = (await u.datasetUsage()).before;
    ok('U2 写明最后用它的是哪一版、在哪几个视图里（一个视图里用几次都只写一次）、从哪一版起不用了；在用的和没用过的不列', un.from === null && JSON.stringify(un.last) === JSON.stringify({
      b: { version: 2, at: t2, views: ['周会'], next: { version: 3, at: t3 } }, d: { version: 2, at: t2, views: ['周会'], next: { version: 3, at: t3 } }, a: { version: 1, at: t1, views: ['周会', '付款'], next: { version: 2, at: t2 } } }), un);
    await u.rollbackView(1, ctx({ base: 3, note: '退回第一版' }));
    un = await u.datasetUsage();
    ok('U3 退回旧版：旧版用着的算在用；只在后来那几版里的，说不出从哪一版起不用', Object.keys(un.by).sort().join() === 'a,b' && JSON.stringify(un.before.last) === JSON.stringify({ c: { version: 3, at: t3, views: ['周会'], next: null }, d: { version: 2, at: t2, views: ['周会'], next: null } }), un);
    await u.dropDataset('c', ctx());
    const gone = (await u.datasetUsage()).before.last;
    await u.defineDataset({ name: 'c', columns: [{ name: 'id', type: 'integer', label: '编号' }], key: ['id'] }, ctx());
    ok('U4 删掉的不列；同名重建的，照样认得以前的视图', Object.keys(gone).join() === 'd' && (await u.datasetUsage()).before.last.c?.version === 3, gone);
    let first = 0;
    for (let v = 4; v <= BENCH_LIMITS.viewVersions + 3; v++) { await put(v === 4 ? 1 : v - 1, `第 ${v} 版`, view('w', '周会', 'b')); if (v === 4) first = at; }
    un = (await u.datasetUsage()).before;
    ok('U5 早的版本清掉了：不冒充「没用过」，说从什么时候起有记录', (await u.viewVersions()).at(-1).version === 4 && un.from === first && JSON.stringify(un.last) === '{}', un);
  }

  // —— 排队、隔离、落盘 ——
  console.log('排队、隔离、落盘');
  await s.defineDataset({ name: 'seq', columns: [{ name: 'n', type: 'integer' }], key: ['n'] }, ctx());
  const burst = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => (i % 2 ? s.append('seq', [{ n: i }], ctx()) : s.query({ dataset: 'seq', measures: [{ as: 'c', fn: 'count' }] }))));
  const counts = burst.filter((_, i) => i % 2 === 0).map((x) => x.value.rows[0].c);
  ok('I1 同一个台并发读写排成一队：都成功，读到的行数只增不减', burst.every((x) => x.status === 'fulfilled') && counts.every((c, i) => i === 0 || c >= counts[i - 1]) && (await s.query({ dataset: 'seq' })).rows.length === 20, counts);
  const other = await benchStore('other');
  ok('I2 台与台隔离：另一个台看不到这个台的数据集', (await other.datasets()).length === 0 && (await refused(() => other.query({ dataset: 'runs' })))?.code === 'not_found');
  for (const slug of ['../demo', 'a/b', '', 'UPPER', '.', 'demo.sqlite', 'x'.repeat(65)]) {
    e = await refused(() => benchStore(slug));
    ok(`I3 台的标识不合规被拒：${JSON.stringify(slug).slice(0, 20)}`, e?.code === 'invalid');
  }
  ok('I3 数据目录外和上一层没有多出文件', readdirSync(join(DATA, 'bench-stores')).filter((f) => f.endsWith('.sqlite')).sort().join() === 'demo.sqlite,nearly-same.sqlite,other.sqlite,slots.sqlite,used-before.sqlite' && !existsSync(join(DATA, 'demo.sqlite')));
  ok('I4 问一句有没有，不会把库建出来', benchStoreExists('never') === false && !existsSync(join(DATA, 'bench-stores', 'never.sqlite')));
  const copy = join(DATA, 'demo-backup.sqlite');
  await s.backupTo(copy);
  const bdb = new DatabaseSync(copy, { readOnly: true });
  ok('I5 备份副本可单独打开，数据一致', bdb.prepare('SELECT COUNT(*) AS n FROM ds_runs').get().n === 4);
  bdb.close();
  ok('I5 备份目标已存在时拒绝覆盖', (await refused(() => s.backupTo(copy)))?.code === 'conflict');
  await closeBenchStores();
  e = await refused(() => s.query({ dataset: 'runs' }));
  ok('I6 关库之前拿到的句柄：明确拒绝，不是库的原始报错', e?.code === 'conflict', e);
  const s2 = await benchStore('demo');
  ok('I6 关掉重开：数据、生效版本、历史都还在', (await s2.query({ dataset: 'runs' })).rows.length === 4 && (await s2.getView()).version === 4 && (await s2.viewVersions()).length === 4);
  await closeBenchStores();
  const raw = new DatabaseSync(join(DATA, 'bench-stores', 'demo.sqlite'));
  raw.function('bench_protocol_v2', { deterministic: true }, () => 1);
  raw.prepare("UPDATE bs_meta SET v = '999' WHERE k = 'schema_version'").run();
  raw.close();
  e = await refused(() => benchStore('demo'));
  ok('I7 库的结构比这份代码新：拒绝打开，不动它', e?.code === 'unsupported');
  await removeBenchStore('other');
  ok('I8 删台：库文件没了', !existsSync(join(DATA, 'bench-stores', 'other.sqlite')));
  // 验收第一轮复现的交错：删台的过程中又取这个台
  const race = await benchStore('race');
  await race.defineDataset({ name: 't', columns: [{ name: 'n', type: 'integer' }] }, ctx());
  const rm = removeBenchStore('race');
  e = await refused(() => benchStore('race'));
  ok('I9 删台期间取同一个台被拒', e?.code === 'conflict', e);
  await rm;
  ok('I9 删完文件没了', !existsSync(join(DATA, 'bench-stores', 'race.sqlite')));
  e = await refused(() => race.append('t', [{ n: 1 }], ctx()));
  ok('I9 删台之前拿到的句柄不能再写', e?.code === 'conflict' && !existsSync(join(DATA, 'bench-stores', 'race.sqlite')), e);
  const fresh = await benchStore('race');
  ok('I9 删完之后可以重新建，是空的', (await fresh.datasets()).length === 0);
  // 库报了意料之外的错（这里是背着服务把表删了）：对外只说内部错误，不带库的原文
  await fresh.defineDataset({ name: 'gone', columns: [{ name: 'n', type: 'integer' }] }, ctx());
  await closeBenchStores();
  const raw2 = new DatabaseSync(join(DATA, 'bench-stores', 'race.sqlite'));
  raw2.exec('DROP TABLE ds_gone');
  raw2.close();
  e = await refused(async () => (await benchStore('race')).query({ dataset: 'gone' }));
  ok('I10 库出了意料之外的错：回内部错误，不带库的报错原文', e?.code === 'internal' && !/ds_gone|no such table|SQLITE/i.test(e.message), e);
  writeFileSync(join(DATA, 'bench-stores', 'broken.sqlite'), 'this is plain text, not a database file. '.repeat(200));
  e = await refused(() => benchStore('broken'));
  ok('I11 库文件坏了：回内部错误，不带库的报错原文', e?.code === 'internal' && !/not a database|SQLITE/i.test(e.message), e);
  await removeBenchStore('broken');
  ok('I11 开不成的台可以删掉重建', (await (await benchStore('broken')).datasets()).length === 0);
  const twice = await benchStore('twice');
  await twice.defineDataset({ name: 't', columns: [{ name: 'n', type: 'integer' }] }, ctx());
  await Promise.all([removeBenchStore('twice'), removeBenchStore('twice')]);
  ok('I12 同一个台同时删两次：都完成，文件没了', !existsSync(join(DATA, 'bench-stores', 'twice.sqlite')));
  ok('I12 之后能重新建，是空的', (await (await benchStore('twice')).datasets()).length === 0);

  // —— T：读写在工作线程里跑，带时限（设计稿第十一节第 1 条）——
  console.log('T 工作线程与时限');
  const big = await benchStore('big');
  await big.defineDataset({ name: 'wide', columns: [{ name: 'id', type: 'integer' }, { name: 'body', type: 'text' }, { name: 'grp', type: 'integer' }], key: ['id'] }, ctx());
  const mk = (n, off = 0) => Array.from({ length: n }, (_, i) => ({ id: off + i, body: 'x'.repeat(1990) + String(off + i).padStart(10, '0'), grp: (off + i) % 7 }));
  const N = 15000; // 每行约 2000 字节，合计约 30 MB：在单个数据集的上限（32 MB）以内
  for (let o = 0; o < N; o += 5000) await big.append('wide', mk(5000, o), ctx());
  const slow = { dataset: 'wide', measures: [{ as: 'n', fn: 'count_distinct', col: 'body' }] };
  const count = async () => (await big.query({ dataset: 'wide', measures: [{ as: 'n', fn: 'count' }] })).rows[0].n;
  // 这段时间里本进程的事件循环还转不转：每毫秒打一次点，数打了几次（turns），记相邻两次的最大间隔（gap，只打印）。
  // 断言只用 turns，不比用时：机器忙的时候用时会飘，但「一次都没轮到」和「轮到过很多次」分得清
  const watch = async (fn) => {
    let gap = 0, turns = 0, last = performance.now();
    const iv = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last); last = n; turns++; }, 1);
    const t0 = performance.now();
    try { return { value: await fn(), took: performance.now() - t0, gap, turns }; } finally { clearInterval(iv); }
  };
  const base = configureBenchRuntime({});
  ok('T0 缺省的时限：读 3 秒、写 15 秒、宽限 2 秒（别的用例用的都是临时改小的，这一条钉住缺省值）', base.queryMs === 3000 && base.writeMs === 15000 && base.graceMs === 2000 && BENCH_LIMITS.queryMs === 3000 && BENCH_LIMITS.writeMs === 15000 && BENCH_LIMITS.killGraceMs === 2000, base);
  let m = await watch(() => big.query(slow));
  console.log(`    慢查询 ${m.took.toFixed(0)} 毫秒，期间本进程最长停顿 ${m.gap.toFixed(0)} 毫秒`);
  ok(`T1 慢查询期间市场进程照常转：事件循环轮到了 ${m.turns} 次（要是在本进程里跑，一次也轮不到）`, m.value.rows[0].n === N && m.turns >= 3, { took: m.took, gap: m.gap, turns: m.turns });

  configureBenchRuntime({ queryMs: 20 });
  let st = benchRuntimeStats();
  m = await watch(() => refused(() => big.query(slow)));
  configureBenchRuntime(base);
  ok('T2 查询超时：报 timeout，写明没有生效', m.value?.code === 'timeout' && /没有生效/.test(m.value.message), m.value);
  ok('T2 停在扫描的中途，不是跑完才报；没有动用强行终止', /扫描/.test(m.value?.details?.[0] ?? '') && benchRuntimeStats().kills === st.kills, m.value);
  e = await refused(async () => { q = await big.query(slow); });
  ok('T2 超时之后这个台照常可用，被打断的那条查询再发一次也正常', await count() === N && e === null && q.rows[0].n === N, e);

  const w0 = (await big.writes(500)).length, s0 = (await big.snapshots('wide')).length;
  configureBenchRuntime({ writeMs: 30 });
  e = await refused(() => big.replace('wide', mk(N), ctx({ idemKey: 'timeout-then-retry-1' })));
  configureBenchRuntime(base);
  ok('T3 写入超时：报 timeout', e?.code === 'timeout' && /没有生效/.test(e.message), e);
  ok('T3 整批回滚：行数、快照、写入记录都没变', await count() === N && (await big.snapshots('wide')).length === s0 && (await big.writes(500)).length === w0);
  m = await watch(() => big.replace('wide', mk(N), ctx({ idemKey: 'timeout-then-retry-1' })));
  const replaceMs = m.took;
  console.log(`    整份替换 ${N} 行 ${m.took.toFixed(0)} 毫秒，期间本进程最长停顿 ${m.gap.toFixed(0)} 毫秒`);
  ok('T3 带同一个幂等键重试：这次真的写了，不算重复', m.value.duplicate !== true && m.value.row_count === N && Number.isInteger(m.value.snapshot_id), m.value);

  // 时限从轮到它开始算，排队的时间不算：前面排两次整份替换，后面跟一条全表计数（本身很快，但中途会看时限）。
  // 读的时限定在一次替换用时的一半：排队等的时间是它的四倍上下——要是从发起算，这条查询一开始就超时了
  const readBudget = Math.max(100, Math.ceil(replaceMs / 2));
  configureBenchRuntime({ queryMs: readBudget });
  const tq = performance.now();
  const ahead = [1, 2].map(() => big.replace('wide', mk(N), ctx()).then(() => null, (x) => x?.code ?? String(x)));
  const quick = refused(() => count());
  configureBenchRuntime(base);
  e = await quick;
  const waited = performance.now() - tq;
  ok(`T4 排队的时间不算进时限：排了 ${waited.toFixed(0)} 毫秒才轮到（时限 ${readBudget} 毫秒），照常做完`, e === null && waited > readBudget && (await Promise.all(ahead)).every((x) => x === null), { e, waited, readBudget });

  // 停不下来的操作（整库备份是一条语句，中途回不到服务里）：时限加宽限过了，强行终止线程
  const bk = join(DATA, 'big-backup.sqlite');
  configureBenchRuntime({ writeMs: 1, graceMs: 1 });
  st = benchRuntimeStats();
  const killed = refused(() => big.backupTo(bk));
  const behind = big.datasets().then((d) => d.length, (x) => x?.code ?? String(x));
  e = await killed;
  configureBenchRuntime(base);
  ok('T5 停不下来的操作被强行终止：报 timeout，写明写入是否生效不确定', e?.code === 'timeout' && /不确定/.test(e.message) && benchRuntimeStats().kills === st.kills + 1, e);
  ok('T5 排在后面的读写在新起的线程上照常完成', (await behind) === 1 && benchRuntimeStats().spawns === st.spawns + 1, { behind: await behind, ...benchRuntimeStats() });
  ok('T5 备份的目标文件没有留下半截的', !existsSync(bk));
  ok('T5 之后这个台照常读写', await count() === N && (await big.upsert('wide', [{ id: 0, body: 'changed', grp: 1 }], ctx())).updated === 1);
  e = await refused(() => big.backupTo(bk));
  ok('T5 再备份一次成功，临时文件不留', e === null && existsSync(bk) && !existsSync(`${bk}.partial`), e);
  // 被强行终止的线程手里握着写锁（留快照要先读完全表，中途停不下来）：等它真的退出才起新线程，排在后面的写入不会撞上锁
  configureBenchRuntime({ writeMs: 1, graceMs: 1 });
  st = benchRuntimeStats();
  const killedInTx = refused(() => big.snapshot('wide', ctx({ note: 'synthetic-watchdog-locked-transaction' }))); // 这一刻已经发给线程，时限按上面的算
  configureBenchRuntime(base); // 排在后面的那次写入用正常的时限
  const writeBehind = refused(() => big.upsert('wide', [{ id: 1, body: 'after-kill', grp: 2 }], ctx()));
  e = await killedInTx;
  const wb = await writeBehind;
  ok('T5 事务做到一半被强行终止：排在后面的写入在新线程上成功，没有撞上旧线程的锁', e?.code === 'timeout' && benchRuntimeStats().kills === st.kills + 1 && wb === null, { e, wb });
  ok('T5 被终止的那次留快照没有生效', (await big.snapshots('wide')).length === s0 + 1 && await count() === N);

  e = await refused(() => big.query({ dataset: 'wide', select: ['body'], limit: 5000 }));
  ok('T6 一次取回的内容太大：报超限', e?.code === 'limit' && /字符/.test(e.message), e);
  q = await big.query({ dataset: 'wide', select: ['id', 'grp'], limit: 5000 });
  ok('T6 少取几列就可以', q.rows.length === 5000 && q.truncated === true);
  e = await refused(() => big.query({ dataset: 'wide', select: ['body'], limit: 100 }));
  ok('T6 因为太大被打断的那条查询，行数调小再发正常', e === null, e);

  e = await refused(() => big.append('wide', [{ id: N + 1, body: () => 1, grp: 1 }], ctx()));
  ok('T7 参数里有过不了线程的值：当场拒绝，后面的照常', e?.code === 'invalid' && await count() === N, e);

  // 线程自己意外退出（这里用测试口子让它退）：手上那件事马上失败，不用等到时限；下一件事另起线程
  st = benchRuntimeStats();
  const inflight = watch(() => refused(() => big.query(slow)));
  await new Promise((r) => setTimeout(r, 10));
  stopBenchWorkerAbruptly();
  m = await inflight;
  ok('T9 线程意外退出：手上那件事报内部错误，写明写入是否生效不确定', m.value?.code === 'internal' && /意外退出/.test(m.value.message) && benchRuntimeStats().crashes === st.crashes + 1, m.value);
  ok(`T9 线程一退出就知道（${m.took.toFixed(0)} 毫秒），不是等到时限加宽限（5 秒）`, m.took < 4000, { took: m.took });
  ok('T9 下一次读写另起线程，照常', await count() === N && benchRuntimeStats().spawns === st.spawns + 1);

  // 提交之前看时限：时限短到任何写入都来不及，而这次写入中途没有别的检查点——只有提交前这一道拦得住
  const bigDoc = { title: '大台', views: [{ key: 'main', title: '总览', blocks: [{ type: 'table', query: { dataset: 'wide', select: ['id', 'grp'], limit: 50 }, columns: ['id', 'grp'], column_labels: { id: '编号', grp: '分组' } }] }] };
  configureBenchRuntime({ writeMs: 0.01 });
  e = await refused(() => big.putView(bigDoc, ctx({ base: 0, note: '应当超时' })));
  configureBenchRuntime(base);
  ok('T10 提交之前看时限：过了就不提交，报 timeout', e?.code === 'timeout' && /提交之前/.test(e.details[0] ?? '') && (await big.viewVersions()).length === 0 && (await big.getView()) === null, e);
  e = await refused(async () => { r = await big.putView(bigDoc, ctx({ base: 0, note: '正常时限' })); });
  ok('T10 同一份内容，时限正常时保存成功', e === null && r.version === 1 && r.active_version === 1, e ?? r);

  // 写入在行与行之间看时限：超时的大写入一行都还没写就停下，不是把全部行都插完、到提交之前才发现
  await big.defineDataset({ name: 'fresh', columns: [{ name: 'id', type: 'integer' }, { name: 'body', type: 'text' }, { name: 'grp', type: 'integer' }], key: ['id'] }, ctx());
  configureBenchRuntime({ writeMs: 0.01 });
  e = await refused(() => big.replace('fresh', mk(N), ctx()));
  configureBenchRuntime(base);
  ok('T11 超时的大写入：报 timeout，一行没写', e?.code === 'timeout' && (await big.query({ dataset: 'fresh', measures: [{ as: 'n', fn: 'count' }] })).rows[0].n === 0, e);
  ok('T11 停在写第 1 行之前，不是全写完才发现', /写第 1 行之前/.test(e?.details?.[0] ?? ''), e);

  // 线程只认登记过的操作名和消息格式（直接起一个线程发消息，不经市场进程这一侧）
  const tw = new Worker(new URL('../server/src/services/bench-store-worker.ts', import.meta.url), { workerData: { root: join(DATA, 'direct'), kit: benchSqlKit('sqlite') } });
  const ask = (msg) => new Promise((res) => { const t = setTimeout(() => res('没有回话'), 1500); tw.once('message', (r) => { clearTimeout(t); res(r); }); tw.postMessage(msg); });
  let died = false; tw.on('error', () => { died = true; }); tw.on('exit', () => { died = true; });
  const badOps = [];
  for (const method of ['constructor', '__proto__', 'init', 'close', 'withBudget', 'toString', '@nope']) badOps.push(await ask({ id: 1, slug: 'direct', method, args: [], budgetMs: 0 }));
  ok('T12 线程只做登记过的操作：别的名字一律拒', badOps.every((r) => r.ok === false && r.error.code === 'invalid'), badOps);
  tw.postMessage(null); tw.postMessage('x'); tw.postMessage({ method: 'datasets' });
  const malformed = await ask({ id: 2, slug: 'direct', method: 'datasets', args: 'not-an-array', budgetMs: 0 });
  const fine = await ask({ id: 3, slug: 'direct', method: 'datasets', args: [], budgetMs: 0 });
  ok('T12 格式不对的消息不理或拒绝，线程不垮，后面的照常', malformed.ok === false && malformed.error.code === 'invalid' && fine.ok === true && Array.isArray(fine.value) && !died, { malformed, fine, died });
  await ask({ id: 4, slug: '', method: '@closeAll', args: [], budgetMs: 0 });
  await tw.terminate();

  // —— R：视图取数与表单提交（页面和 view_get 共用的底）——
  console.log('R 视图取数与表单提交');
  const pg = await benchStore('page');
  await pg.defineDataset({ name: 'runs', columns: [{ name: 'id', type: 'integer' }, { name: 'day', type: 'date' }, { name: 'status', type: 'text', label: '状态' }, { name: 'done', type: 'integer' }], key: ['id'] }, ctx());
  await pg.defineDataset({ name: 'reports', columns: [{ name: 'title', type: 'text', required: true }, { name: 'kind', type: 'text' }, { name: 'secret', type: 'text' }] }, ctx());
  await pg.replace('runs', [{ id: 1, day: '2026-01-05', status: 'ok', done: 3 }, { id: 2, day: '2026-01-20', status: 'late', done: 1 }, { id: 3, day: '2026-02-02', status: 'ok', done: 5 }, { id: 4, day: '2026-02-09', status: null, done: 2 }], ctx());
  const pageDoc = { title: '取数台', views: [
    { key: 'overview', title: '总览', blocks: [
      { type: 'filter-bar', fields: [{ name: 'month', kind: 'month', default: '2026-01' }, { name: 'st', kind: 'select', options: { dataset: 'runs', col: 'status' } }, { name: 'fixed', kind: 'select', options: ['甲', '乙'] }] },
      { type: 'stat', title: '完成', query: { dataset: 'runs', filter: [{ col: 'day', op: 'prefix', value: '$month' }], measures: [{ as: 'v', fn: 'sum', col: 'done' }] }, value: 'v' },
      { type: 'bar', title: '按状态', query: { dataset: 'runs', filter: [{ col: 'status', op: '=', value: '$st' }], group: ['status'], measures: [{ as: 'n', fn: 'count' }] }, x: 'status', y: 'n' },
      { type: 'table', query: { dataset: 'runs', filter: [{ col: 'day', op: '>=', value: '$month' }], limit: 50 }, columns: ['id', 'status'], column_labels: { id: '编号' } },
    ] },
    { key: 'report', title: '提报', blocks: [{ type: 'form', dataset: 'reports', fields: ['title', 'kind'], submit_label: '提交' }] },
  ] };
  const pv = (await pg.putView(pageDoc, ctx({ base: 0, note: '首版' }))).version;
  let pgr = await pg.renderView();
  ok('R1 不给视图取第一个；带标题、版本、视图清单', pgr.title === '取数台' && pgr.version === pv && pgr.active_version === pv && pgr.view.key === 'overview' && pgr.views.map((x) => x.key).join() === 'overview,report', pgr);
  ok('R1 筛选栏：没给的字段用默认值；选项取自数据集的那一列（去重、不含空）', pgr.params.month === '2026-01' && !('st' in pgr.params) && pgr.blocks[0].fields[1].options.join() === 'late,ok' && pgr.blocks[0].fields[2].options.join() === '甲,乙' && pgr.blocks[0].fields[0].value === '2026-01', pgr.blocks[0]);
  ok('R1 各组件带着自己的数据：默认月份生效，没给的筛选不生效', pgr.blocks[1].data.rows[0].v === 4 && pgr.blocks[2].data.rows.length === 3 && pgr.blocks[1].value === 'v' && pgr.blocks[2].data.columns.length === 2, pgr.blocks.slice(1, 3));
  pgr = await pg.renderView({ view: 'overview', params: { month: '2026-02', st: 'ok', nope: 'x', constructor: 'y' } });
  ok('R2 给了筛选的值：各组件按它取数；没声明的参数不认', pgr.blocks[1].data.rows[0].v === 7 && pgr.blocks[2].data.rows.length === 1 && pgr.blocks[2].data.rows[0].n === 2 && Object.keys(pgr.params).join() === 'month,st', pgr.params);
  ok('R2 一个组件的查询出错只影响它自己：月份拿去比日期不合格，表格带 error，别的照常', pgr.blocks[3].error?.code === 'invalid' && pgr.blocks[3].data === undefined && pgr.blocks[1].data.rows.length === 1, pgr.blocks[3]);
  e = await refused(() => pg.renderView({ params: { month: 5 } }));
  ok('R2 取数的结果里单列出这份视图认哪些筛选项（驾驶舱按名字传值用）', pgr.filters.map((f) => `${f.name}:${f.kind}`).join() === 'month:month,st:select,fixed:select' && pgr.filters[0].label === 'month', pgr.filters);
  ok('R2 筛选的值不是文本：拒', e?.code === 'invalid', e);
  e = await refused(() => pg.renderView({ view: 'nope' }));
  ok('R2 没有这个视图', e?.code === 'not_found', e);
  e = await refused(() => pg.renderView({ view: '__proto__' }));
  ok('R2 视图名撞上对象原型上的名字：没有这个视图', e?.code === 'not_found', e);
  pgr = await pg.renderView({ view: 'report' });
  ok('R3 表单：带上各字段的列定义（类型、必填、显示名）', pgr.blocks[0].columns.map((c) => `${c.name}:${c.type}:${c.required}`).join() === 'title:text:true,kind:text:false', pgr.blocks[0]);

  r = await pg.submitForm({ view: 'report', block: 0, version: pv }, { title: '第一条', kind: 'a' }, ctx({ idemKey: 'form-submit-0001' }));
  ok('R4 表单提交：追加一行', r.inserted === 1 && r.form.view === 'report' && (await pg.query({ dataset: 'reports' })).rows[0].title === '第一条', r);
  ok('R4 写入记录里记成 form，和直接追加分得开', r.op === 'form' && (await pg.writes(1))[0].op === 'form', (await pg.writes(1))[0]);
  r = await pg.submitForm({ view: 'report', block: 0, version: pv }, { title: '第一条', kind: 'a' }, ctx({ idemKey: 'form-submit-0001' }));
  ok('R4 同一个幂等键再提交：不重复写', r.duplicate === true && (await pg.query({ dataset: 'reports' })).rows.length === 1, r);
  e = await refused(() => pg.submitForm({ view: 'report', block: 0, version: pv }, { title: 'x', secret: '偷写' }, ctx()));
  ok('R5 表单里没列出的字段：拒，哪怕数据集有这一列', e?.code === 'invalid' && /secret/.test(e.message) && (await pg.query({ dataset: 'reports' })).rows.length === 1, e);
  e = await refused(() => pg.submitForm({ view: 'report', block: 0, version: pv }, { kind: 'a' }, ctx()));
  ok('R5 必填没填：拒', e?.code === 'invalid', e);
  e = await refused(() => pg.submitForm({ view: 'overview', block: 1, version: pv }, { title: 'x' }, ctx()));
  ok('R5 这个位置不是表单：拒', e?.code === 'not_found', e);
  e = await refused(() => pg.submitForm({ view: 'report', block: 9, version: pv }, { title: 'x' }, ctx()));
  ok('R5 没有这个组件：拒', e?.code === 'not_found', e);
  e = await refused(() => pg.submitForm({ view: 'report', block: 0, version: pv }, [{ title: 'x' }], ctx()));
  ok('R5 内容不是对象：拒', e?.code === 'invalid', e);
  const pv2 = (await pg.putView({ ...pageDoc, title: '取数台二版' }, ctx({ base: pv, note: '改标题' }))).version;
  e = await refused(() => pg.submitForm({ view: 'report', block: 0, version: pv }, { title: '旧页面' }, ctx()));
  ok('R6 页面拿的是旧版视图：拒绝提交，让它刷新', e?.code === 'conflict' && e.details[0] === `active_version=${pv2}`, e);
  pgr = await pg.renderView({ version: pv });
  ok('R6 可以指定看旧的一版（预览）', pgr.title === '取数台' && pgr.version === pv && pgr.active_version === pv2, pgr.title);
  // 视图引用的列后来被删了：那个组件带 error，别的照常
  await pg.defineDataset({ name: 'runs', columns: [{ name: 'id', type: 'integer' }, { name: 'day', type: 'date' }, { name: 'done', type: 'integer' }], key: ['id'] }, ctx(), { dropColumns: ['status'] });
  pgr = await pg.renderView({ params: { month: '2026-01' } });
  ok('R7 引用的列被删了：只那几个组件带 error，取数不整个失败', pgr.blocks[1].data.rows[0].v === 4 && pgr.blocks[2].error?.code === 'invalid' && pgr.blocks[0].fields[1].error?.code === 'invalid' && pgr.blocks[0].fields[1].options.length === 0, pgr.blocks[2]);
  // 表单引用的列被删了：取数说表单坏了，提交也拒，不收剩下的字段
  await pg.defineDataset({ name: 'reports', columns: [{ name: 'title', type: 'text', required: true }, { name: 'secret', type: 'text' }] }, ctx(), { dropColumns: ['kind'] });
  pgr = await pg.renderView({ view: 'report' });
  e = await refused(() => pg.submitForm({ view: 'report', block: 0, version: pv2 }, { title: '只填还在的那一列' }, ctx()));
  ok('R7 表单引用的列被删了：取数带 error，提交同样被拒', pgr.blocks[0].error?.code === 'invalid' && e?.code === 'invalid' && /不在了/.test(e.message) && (await pg.query({ dataset: 'reports' })).rows.length === 1, { e, block: pgr.blocks[0] });
  e = await refused(() => (benchStore('page-empty').then((x) => x.renderView())));
  ok('R8 还没有视图的台：说清楚', e?.code === 'not_found' && /还没有视图/.test(e.message), e);
  // 整个视图取回的内容合计有上限：三张各 3 MB 的表，前两张给，第三张带 error
  await big.putView({ title: '大', views: [{ key: 'm', title: '大', blocks: [1, 2, 3].map(() => ({ type: 'table', query: { dataset: 'wide', select: ['body'], limit: 1600 }, column_labels: { body: '正文' } })) }] }, ctx({ base: (await big.getView()).version, note: '三张大表' }));
  pgr = await big.renderView();
  ok('R9 整个视图取回的内容合计有上限：超出的那个组件带 error', pgr.blocks[0].data.rows.length === 1600 && pgr.blocks[1].data.rows.length === 1600 && pgr.blocks[2].error?.code === 'limit', pgr.blocks.map((b) => b.error ?? b.data.rows.length));
  configureBenchRuntime({ queryMs: 0.01 });
  e = await refused(() => big.renderView());
  configureBenchRuntime(base);
  ok('R9 取数超时：整个这一次报 timeout，不当成某个组件的错', e?.code === 'timeout', e);

  // 表格的「取值 → 说法」对照：保存视图描述时核对
  const vlDoc = (value_labels) => ({ title: '对照', views: [{ key: 'm', title: '主', blocks: [{ type: 'table', query: { dataset: 'runs', select: ['id', 'day'] }, value_labels, column_labels: { id: '编号', day: '日期' } }] }] });
  const vlErrs = (value_labels) => validateViewDoc(vlDoc(value_labels), new Map([['runs', { name: 'runs', columns: [{ name: 'id', type: 'integer', label: '', required: true }, { name: 'day', type: 'date', label: '', required: false }], key: ['id'] }]]));
  ok('R10 对照合格：说法可以是一段文字，也可以带颜色', vlErrs({ day: { '2026-01-05': '开工', '2026-02-02': { text: '收工', tone: 'success' } } }).length === 0, vlErrs({ day: { '2026-01-05': '开工' } }));
  const badLabels = [['x', '不是对象'], [{ nope: { a: 'b' } }, '列不在查询的输出里'], [{ day: {} }, '一个取值都没有'], [{ day: { a: '' } }, '说法是空的'], [{ day: { a: 'x'.repeat(33) } }, '说法太长'], [{ day: { a: { text: 'ok', tone: 'purple' } } }, '颜色不认识'], [{ day: { a: { text: 'ok', html: '<b>' } } }, '说法里多出来的键'], [{ day: { a: 5 } }, '说法是数字'], [{ day: { ['k'.repeat(65)]: 'x' } }, '取值太长'], [{ constructor: { a: 'b' } }, '列名撞原型']];
  for (const [vl, why] of badLabels) ok(`R10 对照不合格被指出：${why}`, vlErrs(vl).length > 0, vlErrs(vl));

  // 按值着色：保存视图描述时核对
  const trDefs = new Map([['runs', { name: 'runs', columns: [{ name: 'id', type: 'integer', label: '', required: true }, { name: 'status', type: 'text', label: '', required: false }, { name: 'done', type: 'integer', label: '', required: false }], key: ['id'] }]]);
  const trErrs = (block) => validateViewDoc({ title: '着色', views: [{ key: 'm', title: '主', blocks: [block] }] }, trDefs);
  const barQ = { dataset: 'runs', group: ['status'], measures: [{ as: 'n', fn: 'sum', col: 'done' }] };
  const bar1 = (extra) => ({ type: 'bar', query: barQ, x: 'status', y: 'n', ...extra });
  ok('R11 着色规则合格：柱状图和统计卡都可以带', trErrs(bar1({ tone_rules: [{ col: 'n', op: '<', value: 20, tone: 'danger' }, { col: 'n', op: '>=', value: 80, tone: 'success' }] })).length === 0 && trErrs({ type: 'stat', query: { dataset: 'runs', measures: [{ as: 'v', fn: 'count' }] }, value: 'v', tone_rules: [{ col: 'v', op: '>', value: 0, tone: 'warning' }] }).length === 0, trErrs(bar1({ tone_rules: [{ col: 'n', op: '<', value: 20, tone: 'danger' }] })));
  const rule = (o) => [{ col: 'n', op: '<', value: 20, tone: 'danger', ...o }];
  const badRules = [['x', '不是数组'], [[], '一条也没有'], [[...rule({}), ...rule({}), ...rule({})], '超过两条'], [rule({ tone: '#ff0000' }), '给了任意色值'], [rule({ tone: 'primary' }), '不是三种语义色'], [rule({ op: 'like' }), '比较符不认识'], [rule({ op: 'constructor' }), '比较符撞原型'], [rule({ value: '20' }), '值不是数字'], [rule({ value: Infinity }), '值不是有限的数'], [rule({ col: 'status' }), '列不是数值'], [rule({ col: 'nope' }), '列不在输出里'], [rule({ css: 'x' }), '多出来的键']];
  for (const [tr, why] of badRules) ok(`R11 着色规则不合格被指出：${why}`, trErrs(bar1({ tone_rules: tr })).length > 0, trErrs(bar1({ tone_rules: tr })));
  ok('R11 多个系列的柱状图、线图不能带着色规则', trErrs(bar1({ y: ['n', 'n'], tone_rules: rule({}) })).length > 0 && trErrs({ type: 'line', query: barQ, x: 'status', y: 'n', tone_rules: rule({}) }).length > 0);

  // #1118 第 1 项 1b：柱状图、下拉的 value_labels（写法同表格），度量自己的显示格式
  const fbar = (fields, value_labels) => ({ type: 'filter-bar', fields, ...(value_labels === undefined ? {} : { value_labels }) });
  const stField = [{ name: 'st', kind: 'select', options: ['p0', 'p1'] }];
  ok('L1b 柱状图横轴、下拉都可以配说法（列名或字段名 → 取值 → 说法）', trErrs(bar1({ value_labels: { status: { done: '已完成', late: { text: '超期', tone: 'danger' } } } })).length === 0 && trErrs(fbar(stField, { st: { p0: '首单', p1: '复购' } })).length === 0,
    [trErrs(bar1({ value_labels: { status: { done: '已完成' } } })), trErrs(fbar(stField, { st: { p0: '首单' } }))]);
  const badAxis = [[bar1({ value_labels: { nope: { a: 'b' } } }), '柱状图：列不在查询输出里'], [bar1({ value_labels: { status: { a: 'x'.repeat(33) } } }), '柱状图：说法太长'], [bar1({ value_labels: 'x' }), '柱状图：不是对象'],
    [fbar(stField, { other: { p0: 'x' } }), '下拉：字段名不在筛选栏里'], [fbar(stField, { st: {} }), '下拉：一个取值都没有'], [fbar(stField, { st: { p0: { text: 'ok', html: '<b>' } } }), '下拉：说法里多出来的键'],
    [{ type: 'line', query: barQ, x: 'status', y: 'n', value_labels: { status: { a: 'b' } } }, '线图不收 value_labels']];
  for (const [b, why] of badAxis) ok(`L1b 不合格被指出：${why}`, trErrs(b).length > 0, trErrs(b));
  const fmtDefs = trDefs; // 这里的台库已经关了，用上面同形的静态定义
  const fmtPlan = (measures) => planQuery({ dataset: 'runs', group: ['status'], measures }, fmtDefs, { params: {} });
  const avgCol = fmtPlan([{ as: 'a', fn: 'avg', col: 'done', format: { decimals: 1 } }, { as: 'c', fn: 'count', format: { decimals: 0, thousands: true } }]).columns;
  ok('L1b 度量可以自己给显示格式（小数位），计数也可以', JSON.stringify(avgCol.find((c) => c.name === 'a')?.format) === '{"decimals":1}' && JSON.stringify(avgCol.find((c) => c.name === 'c')?.format) === '{"decimals":0,"thousands":true}', avgCol);
  const fmtBad = [[{ decimals: 9 }, '小数位超出 0～6'], [{ decimals: 1, color: 'red' }, '不认识的键'], ['2', '不是对象'], [{ percent: true, unit: '万' }, '百分比和单位同时给']];
  const fmtRes = fmtBad.map(([fm, why]) => { try { fmtPlan([{ as: 'a', fn: 'avg', col: 'done', format: fm }]); return [why, 'accepted']; } catch (e) { return [why, e.code]; } });
  ok('L1b 度量的显示格式写法不对一律 invalid', fmtRes.every(([, c]) => c === 'invalid'), fmtRes);

  // 表格的表头不露键名：保存时每一列都要有说明名；渲染时没配的给空（页面写「第 N 列」）
  console.log('表格的列说明名');
  const lblDefs = new Map([['runs', { name: 'runs', columns: [{ name: 'id', type: 'integer', label: '', required: true }, { name: 'status', type: 'text', label: '状态', required: false }, { name: 'done', type: 'integer', label: '', required: false }], key: ['id'] }]]);
  const lblErrs = (block) => validateViewDoc({ title: '表头', views: [{ key: 'm', title: '主', blocks: [{ type: 'table', ...block }] }] }, lblDefs);
  const e12 = lblErrs({ query: { dataset: 'runs', select: ['id', 'status', 'done'] } });
  ok('R12 没配说明名的列被拒，错误点名缺的是哪几列（配了的不点）', e12.length === 1 && e12[0].includes('id、done') && !e12[0].includes('status'), e12);
  ok('R12 数据集列定义的说明名、column_labels 都算；只核页面上显示的列', lblErrs({ query: { dataset: 'runs', select: ['id', 'status', 'done'] }, column_labels: { id: '编号', done: '完成' } }).length === 0 && lblErrs({ query: { dataset: 'runs', select: ['id', 'status'] }, columns: ['status'] }).length === 0, lblErrs({ query: { dataset: 'runs', select: ['id', 'status'] }, columns: ['status'] }));
  ok('R12 聚合的列：给了 label 的算，没给的拒', lblErrs({ query: { dataset: 'runs', group: ['status'], measures: [{ as: 'n', fn: 'count', label: '条数' }] } }).length === 0 && lblErrs({ query: { dataset: 'runs', group: ['status'], measures: [{ as: 'n', fn: 'count' }] } }).some((x) => x.includes('列 n ')), lblErrs({ query: { dataset: 'runs', group: ['status'], measures: [{ as: 'n', fn: 'count' }] } }));
  for (const [cl, why] of [['x', '不是对象'], [{}, '一列也没有'], [{ nope: '甲' }, '列不在输出里'], [{ id: '' }, '说明名是空的'], [{ id: 'x'.repeat(33) }, '说明名太长'], [{ id: 5 }, '说明名是数字'], [{ constructor: '甲', id: '编号', done: '完成' }, '列名撞原型']]) {
    ok(`R12 column_labels 不合格被指出：${why}`, lblErrs({ query: { dataset: 'runs', select: ['id', 'done'] }, column_labels: cl }).length > 0, lblErrs({ query: { dataset: 'runs', select: ['id', 'done'] }, column_labels: cl }));
  }
  // 渲染：存下的版本里 column_labels、数据集的说明名照用；数据集后来去掉了说明名（相当于没配说明名的旧版本）就给空，不给键名
  const lb = await benchStore('labels');
  const lbCols = (statusLabel) => [{ name: 'id', type: 'integer' }, { name: 'status', type: 'text', ...(statusLabel ? { label: statusLabel } : {}) }, { name: 'done', type: 'integer' }];
  await lb.defineDataset({ name: 'runs', columns: lbCols('状态'), key: ['id'] }, ctx());
  await lb.append('runs', [{ id: 1, status: 'ok', done: 2 }], ctx());
  const lbDoc = { title: '表头', views: [{ key: 'm', title: '主', blocks: [
    { type: 'table', query: { dataset: 'runs', select: ['id', 'status', 'done'] }, column_labels: { id: '编号', done: '完成' } },
    { type: 'bar', query: { dataset: 'runs', group: ['status'], measures: [{ as: 'n', fn: 'sum', col: 'done' }] }, x: 'status', y: 'n' },
  ] }] };
  await lb.putView(lbDoc, ctx({ base: 0, note: '表头' }));
  const heads = async () => (await lb.renderView()).blocks.map((b) => b.data.columns.map((c) => `${c.name}=${c.label}${'labeled' in c ? '!' : ''}`).join(','));
  const h1 = await heads();
  ok('R13 渲染：表格的表头用 column_labels、数据集的说明名；别的块的列照旧（没配的退回列名），应答里不带内部标记', h1[0] === 'id=编号,status=状态,done=完成' && h1[1] === 'status=状态,n=n', h1);
  await lb.defineDataset({ name: 'runs', columns: lbCols(null), key: ['id'] }, ctx({ note: '去掉状态列的说明名' }));
  const h2 = await heads();
  ok('R13 渲染：没配说明名的列（旧版本）表头给空，不给键名；查询接口照旧（退回列名，不带内部标记）', h2[0] === 'id=编号,status=,done=完成' && (await lb.query({ dataset: 'runs', select: ['status'] })).columns.map((c) => `${c.name}=${c.label}${'labeled' in c ? '!' : ''}`).join() === 'status=status', { h2, q: (await lb.query({ dataset: 'runs', select: ['status'] })).columns });

  // —— L：数据量上限（设计稿第十一节第 2 条）。用小的上限、不经工作线程，直接验逻辑本体 ——
  console.log('L 数据量上限');
  const capHost = new BenchHost(join(DATA, 'caps'), benchSqlKit('sqlite'), { datasetBytes: 10_000, storeBytes: 16_000, writeBytes: 4_000 });
  const cs = await capHost.store('c');
  const capCols = [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }, { name: 'n', type: 'decimal' }];
  await cs.defineDataset({ name: 'a', columns: capCols, key: ['id'] }, ctx());
  await cs.defineDataset({ name: 'b', columns: capCols, key: ['id'] }, ctx());
  const rowsOfSize = (count, chars, off = 0) => Array.from({ length: count }, (_, i) => ({ id: off + i, v: 'x'.repeat(chars), n: 1.5 }));
  const bytesOf = async (name) => (await cs.datasets()).find((d) => d.name === name).data_bytes;
  r = await cs.append('a', [{ id: 1, v: '中文', n: null }], ctx());
  ok('L1 字节按 UTF-8 算：整数 8、中文两个字 6、空 1', r.data_bytes === 15 && await bytesOf('a') === 15, r);
  r = await cs.upsert('a', [{ id: 1, v: 'ab' }], ctx());
  ok('L1 按主键更新之后是重新量的，不是往上累加', r.data_bytes === 11, r);
  await cs.append('a', [{ id: 2, v: 'abcd', n: 2 }], ctx());
  r = await cs.deleteRows('a', [{ id: 2 }], ctx());
  ok('L1 删行之后变小', r.data_bytes === 11 && await bytesOf('a') === 11, r);
  e = await refused(() => cs.append('a', rowsOfSize(5, 1000, 100), ctx()));
  ok('L2 一次写入超过单次上限：整批拒收', e?.code === 'limit' && /一次写入的上限/.test(e.message) && await bytesOf('a') === 11, e);
  e = await refused(() => cs.append('a', [{ id: 50, v: '中'.repeat(1500), n: 1 }], ctx()));
  ok('L2 单次上限按字节算：1500 个中文字是 4500 字节，超了', e?.code === 'limit' && /一次写入的上限/.test(e.message), e);
  await cs.append('a', rowsOfSize(3, 1000, 100), ctx());
  await cs.append('a', rowsOfSize(3, 1000, 200), ctx());
  await cs.append('a', rowsOfSize(3, 1000, 300), ctx());
  e = await refused(() => cs.append('a', rowsOfSize(1, 1000, 400), ctx()));
  ok('L3 数据集超过上限：整批拒收，说清是哪一项', e?.code === 'limit' && /单个数据集的上限/.test(e.message) && (await cs.query({ dataset: 'a', measures: [{ as: 'n', fn: 'count' }] })).rows[0].n === 10, e);
  await cs.replace('b', rowsOfSize(6, 1000), ctx());
  e = await refused(() => cs.replace('b', rowsOfSize(8, 1000), ctx()));
  ok('L4 这个台合计超过上限：整批拒收，原来的数据还在', e?.code === 'limit' && /单台的上限/.test(e.message) && (await cs.query({ dataset: 'b', measures: [{ as: 'n', fn: 'count' }] })).rows[0].n === 6, e);
  e = await refused(() => cs.replace('b', rowsOfSize(11, 1000), ctx()));
  ok('L4 整份替换可以到数据集的上限，超了照样拒', e?.code === 'limit', e);
  // 已经超了的（上限后来调小）：还能删、能换成更小的，不会卡死
  await cs.replace('b', rowsOfSize(2, 1000), ctx());
  await capHost.closeAll();
  const tight = new BenchHost(join(DATA, 'caps'), benchSqlKit('sqlite'), { datasetBytes: 3_000, storeBytes: 5_000, writeBytes: 4_000 });
  const ts = await tight.store('c');
  e = await refused(() => ts.deleteRows('a', [{ id: 100 }], ctx()));
  ok('L5 上限调小之后已经超了的数据集：删行不被拦', e === null, e);
  e = await refused(() => ts.append('a', [{ id: 999, v: 'y', n: 1 }], ctx()));
  ok('L5 但再往大里写被拦', e?.code === 'limit', e);
  e = await refused(() => ts.replace('a', rowsOfSize(2, 1000), ctx()));
  ok('L5 换成更小的一份不被拦', e === null, e);
  await tight.closeAll();
  // 结构对不上的库文件（定稿之前旧代码建的）：明确拒绝，不静默照用
  mkdirSync(join(DATA, 'oldshape'), { recursive: true });
  const oldDb = new DatabaseSync(join(DATA, 'oldshape', 'o.sqlite'));
  oldDb.exec("CREATE TABLE bs_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL); INSERT INTO bs_meta VALUES ('schema_version', '1'); CREATE TABLE bs_datasets (name TEXT PRIMARY KEY, title TEXT NOT NULL, version INTEGER NOT NULL, columns TEXT NOT NULL, key_cols TEXT NOT NULL, row_count INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL)");
  oldDb.close();
  const oldHost = new BenchHost(join(DATA, 'oldshape'), benchSqlKit('sqlite'));
  e = await refused(() => oldHost.store('o'));
  ok('L5 结构对不上的旧库文件：写明结构不符、不打开，不是「内部错误」', e?.code === 'unsupported' && /结构.*不符/.test(e.message), e);
  await oldHost.closeAll();

  {
    console.log('数据集退役与报告提交围栏');
    const kit = benchSqlKit('sqlite');
    const lifecycleRoot = join(DATA, 'lifecycle-tests');
    mkdirSync(lifecycleRoot);
    const authorityFile = join(DATA, 'workbench-market.db');
    const lifecycleHost = new BenchHost(lifecycleRoot, kit, {}, authorityFile);
    const ledger = join(lifecycleRoot, 'lifecycle.sqlite');
    db.prepare("INSERT INTO bench_views (slug, title, created_by, created_at) VALUES ('lifecycle', '临时', 'tester', 1)").run();
    // v1 连接保持打开，数据库在同一文件上升级。
    const legacy = new DatabaseSync(ledger);
    // #1290 评审：v1 夹具不能直接跑当前 kit.schema（那样建出来的表已经带 description，测不到真实的旧库）。
    // 真第 1 版的 bs_datasets 没有 description 列，这里按旧 DDL 建（只去掉这一列，别的与当时一致），
    // 升级路径必须自己把列补上，否则这条用例会红。
    for (const sql of kit.schema) legacy.exec(sql.replace(", description TEXT NOT NULL DEFAULT ''", ''));
    legacy.exec("INSERT INTO bs_meta VALUES ('schema_version','1'); CREATE TABLE ds_alpha (rid INTEGER PRIMARY KEY AUTOINCREMENT, c_n INTEGER); INSERT INTO ds_alpha(c_n) VALUES (1)");
    legacy.prepare('INSERT INTO bs_datasets VALUES (?, ?, 1, ?, ?, 1, 8, 1, 1, ?)')
      .run('alpha', 'Alpha', JSON.stringify([{ name: 'n', type: 'integer', label: 'n', required: false }]), '[]', 'tester');
    const oldSelect = legacy.prepare('SELECT name FROM bs_datasets');
    ok('F1 v1 句柄确实能读原目录', oldSelect.get()?.name === 'alpha');
    const life = await lifecycleHost.store('lifecycle');
    const start = await life.datasetFence('alpha');
    let oldDenied = false, oldPublishDenied = false;
    try { oldSelect.all(); } catch (err) { oldDenied = /no such function: bench_protocol_v2/.test(err.message); }
    try { legacy.exec("INSERT INTO bs_report_bindings VALUES ('legacy',1,1,'{}','old',1)"); }
    catch (err) { oldPublishDenied = /no such function: bench_protocol_v2/.test(err.message); }
    ok('F1 升级保留 v1 原数据，并在存储层挡已有旧句柄读目录及发布绑定', start.state === 'active' &&
      start.revision === 1 && (await life.query({ dataset: 'alpha' })).rows[0]?.n === 1 && oldDenied && oldPublishDenied);
    const context = (expected, operationId, action = 'retire') => ({ expected, operationId, action, reason: '合成退役操作', ...ctx() });
    const doTransition = (input, fence = captureBenchStorageFence()) => life.datasetLifecycle(input, fence);
    const keptSnapshot = await life.snapshot('alpha', ctx());
    await life.append('alpha', [{ n: 2 }], ctx());
    const changed = await life.datasetFence('alpha');
    const staleData = await refused(() => doTransition(context(start, 'stale-data-1')));
    ok('F2 数据写入同事务推进修订，旧确认拒绝', changed.id === start.id && changed.revision > start.revision && staleData?.code === 'conflict', staleData);
    const oldMain = captureBenchStorageFence();
    db.prepare("UPDATE bench_views SET title = '新名称' WHERE slug = 'lifecycle'").run();
    const staleMain = await refused(() => doTransition(context(changed, 'stale-main-1'), oldMain));
    ok('F3 主库变更在写事务内复核，旧权限快照拒绝', staleMain?.code === 'conflict' && /主库授权已改变/.test(staleMain.message), staleMain);
    const totalsBefore = await life.datasetStorageTotals();
    const first = context(changed, 'retire-alpha-1');
    const other = new Worker(new URL('../server/src/services/bench-store-worker.ts', import.meta.url), { workerData: { root: lifecycleRoot, kit, primaryPath: authorityFile } });
    let raceRetire;
    try {
      const contender = new Promise((resolve, reject) => {
        other.once('error', reject);
        other.once('message', reply => reply.ok ? resolve(reply.value) : reject(Error(JSON.stringify(reply.error))));
        other.postMessage({ id: 1, slug: 'lifecycle', method: 'datasetLifecycle', args: [first, captureBenchStorageFence()], budgetMs: 30000 });
      });
      raceRetire = await Promise.all([doTransition(first), contender]);
    } finally { await other.terminate(); }
    const reuse = await refused(() => doTransition({ ...first, reason: '异上下文' }));
    const parked = legacy.prepare("SELECT COUNT(*) AS n FROM retired_ds_alpha").get().n;
    const listed = (await life.datasets()).some(x => x.name === 'alpha');
    const badDefine = await refused(() => life.defineDataset({ name: 'alpha', columns: [{ name: 'n', type: 'integer' }] }, ctx()));
    const badRead = await refused(() => life.query({ dataset: 'alpha' }));
    ok('F4 同号并发只提交一次，异上下文冲突，退役不删行也不放出原名称', JSON.stringify(raceRetire[0]) === JSON.stringify(raceRetire[1]) &&
      legacy.prepare('SELECT COUNT(*) AS n FROM bs_dataset_operations').get().n === 1 && reuse?.code === 'conflict' && parked === 2 && !listed &&
      badDefine?.code === 'conflict' && badRead !== null, { reuse, badDefine, badRead });
    // #1015 验收：退役后所有写入口都拒，快照也不能当旁路把它写回来
    const retiredWrites = {
      append: () => life.append('alpha', [{ n: 3 }], ctx()),
      replace: () => life.replace('alpha', [{ n: 3 }], ctx()),
      upsert: () => life.upsert('alpha', [{ n: 3 }], ctx()),
      deleteRows: () => life.deleteRows('alpha', [{ n: 1 }], ctx()),
      snapshot: () => life.snapshot('alpha', ctx()),
      snapshots: () => life.snapshots('alpha'),
      restore: () => life.restore(keptSnapshot.id, ctx()),
    };
    const notRefused = [];
    for (const [entry, call] of Object.entries(retiredWrites)) {
      const refusal = await refused(call);
      if (refusal?.code !== 'conflict' || !/已退役/.test(refusal.message)) notRefused.push([entry, refusal]);
    }
    const listing = await life.retiredDatasets();
    ok('F4d 已退役清单写明什么时候、谁、为什么退的，和那次退役的回执一致', listing.length === 1 && listing[0].name === 'alpha' && listing[0].retired_at === first.at &&
      listing[0].retired_by === first.actor && listing[0].reason === '合成退役操作', listing);
    ok('F4b 退役后追加、替换、按主键改、删行、留快照、列快照、退回快照都回「已退役」，原行不动', notRefused.length === 0 &&
      legacy.prepare('SELECT COUNT(*) AS n FROM retired_ds_alpha').get().n === 2, notRefused);
    const totalsRetired = await life.datasetStorageTotals();
    ok('F4c 退役不释放容量：数据集数、行数、占用和退役前一样', JSON.stringify(totalsRetired) === JSON.stringify(totalsBefore) &&
      totalsBefore.rows === 2, { totalsBefore, totalsRetired });
    const secondary = await life.defineDataset({ name: 'beta', columns: [{ name: 'n', type: 'integer' }] }, ctx());
    await life.append('beta', [{ n: 5 }], ctx());
    const betaView = dataset => ({ title: '视图', views: [{ key: 'source', title: '源', blocks: [{ type: 'table', query: { dataset }, column_labels: { n: '数字' } }] }] });
    await life.putView(betaView('beta'), ctx({ base: 0, note: '初版' }));
    const slots = { slot: { view: 'source', block: 0 } };
    const bindingCtx = await life.reportBindingContext(slots);
    await life.putView({ ...betaView('beta'), title: '编辑' }, ctx({ base: 1, note: '编辑' }));
    await life.rollbackView(1, ctx({ base: 2, note: '回退' }));
    const oldBinding = await refused(() => life.reportBindingPut('test-report', { base: 0, template_version: 1, slots, actor: 'tester', at: clock, context: bindingCtx }, captureBenchStorageFence()));
    ok('F7a 视图版本回到同一编号，旧绑定上下文仍拒绝', oldBinding?.code === 'conflict', oldBinding);
    if (!oldBinding) throw Error('F7a 旧上下文错误产生了绑定');
    const bindingOperation = { id: '11111111-2222-4333-8444-555555555555', snapshotSha256: 'a'.repeat(64) };
    const bindingInput = { base: 0, template_version: 1, slots, actor: 'tester', at: clock, context: await life.reportBindingContext(slots), operation: bindingOperation };
    const liveBinding = await life.reportBindingPut('test-report', bindingInput, captureBenchStorageFence());
    const repeated = await life.reportBindingPut('test-report', bindingInput, captureBenchStorageFence())
      .catch(error => ({ code: error.code, message: error.message }));
    const bindingReceipt = await life.reportBindingReceipt('test-report', bindingOperation);
    const mismatched = await refused(() => life.reportBindingReceipt('test-report', { ...bindingOperation, snapshotSha256: 'b'.repeat(64) }));
    ok('F8 报告绑定操作号和新版本一并提交，重放不追加版本，异摘要对账拒绝', liveBinding.version === 1 && repeated.version === 1 &&
      bindingReceipt?.version === 1 && mismatched?.code === 'conflict' && (await life.reportBindingGet('test-report')).version === 1, { repeated, bindingReceipt, mismatched });
    const beta = await life.datasetFence('beta');
    const referenced = await refused(() => doTransition(context(beta, 'retire-beta-1')));
    ok('F7b 现行视图引用会阻断退役，状态保持 active', referenced?.code === 'conflict' && (await life.datasetFence('beta')).state === 'active', referenced);
    if (!referenced) throw Error('F7b 活引用错误进入退役');
    const changedFilter = betaView('beta');
    changedFilter.views[0].blocks[0].query.filter = [{ col: 'n', op: '>=', value: 0 }];
    const switchSource = await refused(() => life.putView(changedFilter, ctx({ base: 1, note: '合成换查询' })));
    ok('F7c 同数据集的槽查询变化也须先停用或改绑', switchSource?.code === 'conflict', switchSource);
    const selected = await life.reportSlots([{ slot: 'slot', view: 'source', block: 0, params: {}, limit: 10 }]);
    const publication = { dimension_id: 'test-report', template_version: 1, template_sha256: 'synthetic', binding_version: liveBinding.version,
      subject: 'item:1', inputs: '{}', body: '{}', sources: '[]', content_sha256: 'synthetic', producer: 'tester', producer_kind: 'human', supersedes: null, created_at: clock };
    await life.reportInsert(publication, [], { ...selected.context, main: captureBenchStorageFence() });
    const stopped = await life.reportBindingStop('test-report', { base: 1, reason: '合成停用', actor: 'tester', at: clock }, captureBenchStorageFence());
    const late = await refused(() => life.reportInsert(publication, [], { ...selected.context, main: captureBenchStorageFence() }));
    ok('F7d 停用挡住在途首次发布，冻结报告仍可读', secondary.created && stopped.version === 2 && stopped.disabled && late?.code === 'conflict' && (await life.reportList({})).length === 1,
      { stopped, late });

    const backup = join(DATA, 'lifecycle-backed-up.sqlite');
    await life.backupTo(backup);
    const retired = await life.datasetFence('alpha');
    const revived = await doTransition(context(retired, 'restore-alpha-1', 'restore'));
    const oldReceipt = await doTransition(first);
    const liveOpReceipt = await life.datasetLifecycleReceipt('retire-alpha-1');
    const fresh = await life.datasetFence('alpha');
    const badAba = await refused(() => doTransition(context(changed, 'old-context-aba')));
    ok('F5 恢复保留同一数据集身份，旧回执不冒充当前状态，旧上下文不能 ABA 重放', revived.id === start.id && revived.state === 'active' &&
      oldReceipt.state === 'retired' && liveOpReceipt?.state === 'retired' && liveOpReceipt?.current_generation === true && fresh.state === 'active' && fresh.revision > retired.revision && badAba?.code === 'conflict' &&
      (await life.query({ dataset: 'alpha' })).rows.length === 2, { fresh, badAba, liveOpReceipt });
    const historyBack = await life.snapshots('alpha');
    ok('F5b 恢复后退役前的快照历史还在', historyBack.some(x => x.id === keptSnapshot.id && x.row_count === 1), historyBack);
    const emptied = await life.retiredDatasets();
    const later = { ...context(fresh, 'retire-alpha-2'), reason: '合成第二次退役', actor: 'tester-2', at: first.at + 60_000 };
    await doTransition(later);
    await life.defineDataset({ name: 'gamma', columns: [{ name: 'n', type: 'integer' }] }, ctx());
    await doTransition({ ...context(await life.datasetFence('gamma'), 'retire-gamma-1'), reason: '合成另一张表', at: first.at + 120_000 });
    const twice = await life.retiredDatasets();
    // 回执表不许删（#994），这里拆掉守卫再清空，造出「退役着、没有回执」的库
    legacy.exec('DROP TRIGGER bs_dataset_operations_no_delete; DELETE FROM bs_dataset_operations');
    const orphan = await life.retiredDatasets();
    ok('F5c 恢复后不在已退役清单里；再退役一次，写的是最近那一次；两张表各写各的', emptied.length === 0 && twice.map((x) => x.name).join() === 'alpha,gamma' &&
      twice[0].retired_at === later.at && twice[0].retired_by === 'tester-2' && twice[0].reason === '合成第二次退役' &&
      twice[1].retired_at === first.at + 120_000 && twice[1].retired_by === first.actor && twice[1].reason === '合成另一张表', { emptied, twice });
    ok('F5d 没有回执的照样列出来（它占着位置），什么时候、谁、为什么是空', orphan.map((x) => x.name).join() === 'alpha,gamma' && orphan[0].row_count === 2 &&
      orphan.every((x) => x.retired_at === null && x.retired_by === null && x.reason === null), orphan);
    const staged = join(DATA, 'lifecycle-staged.sqlite'), stagedAgain = join(DATA, 'lifecycle-staged-again.sqlite');
    const target = { slug: 'lifecycle', identity: db.prepare("SELECT identity FROM bench_storage_identities WHERE slug = 'lifecycle'").get().identity };
    const wrongIdentity = await refused(() => stageBenchRecovery(backup, staged, { ...target, identity: '0'.repeat(32) }, kit));
    const generation = stageBenchRecovery(backup, staged, target, kit);
    const generationAgain = stageBenchRecovery(backup, stagedAgain, target, kit);
    ok('F6 相同备份每次暂存都生成不同恢复代次，不改备份', wrongIdentity?.code === 'unsupported' && generation !== generationAgain && generation !== retired.generation);
    legacy.close();
    await lifecycleHost.closeAll();
    const beforeImport = ledger + '.before-test-import';
    renameSync(ledger, beforeImport);
    renameSync(staged, ledger);
    const imported = await lifecycleHost.store('lifecycle');
    const importedContext = await imported.datasetFence('alpha');
    const oldGeneration = await refused(() => imported.datasetLifecycle(first, captureBenchStorageFence()));
    const importedReceipt = await imported.datasetLifecycleReceipt('retire-alpha-1');
    ok('F6 恢复备份保留退役数据与审计但旧代次的操作号无效（历史回执标明非当前代次）', importedContext.id === start.id && importedContext.state === 'retired' &&
      importedContext.generation === generation && oldGeneration?.code === 'conflict' && importedReceipt?.state === 'retired' && importedReceipt?.current_generation === false, { oldGeneration, importedReceipt });
    await lifecycleHost.closeAll();

  }

  // 原始字节：和给数组是同一回事
  const rawHost = new BenchHost(join(DATA, 'raw'), benchSqlKit('sqlite'), { writeBytes: 2_000 });
  const rs = await rawHost.store('r');
  await rs.defineDataset({ name: 'a', columns: capCols, key: ['id'] }, ctx());
  const rawRows = [{ id: 1, v: '字节', n: 2.5 }, { id: 2, v: 'b', n: null }];
  r = await rs.append('a', Buffer.from(JSON.stringify(rawRows)), ctx({ idemKey: 'raw-and-parsed-1' }));
  ok('L6 写入给原始字节：照常写进去', r.inserted === 2 && (await rs.query({ dataset: 'a', sort: [{ col: 'id' }] })).rows[0].v === '字节', r);
  r = await rs.append('a', rawRows, ctx({ idemKey: 'raw-and-parsed-1' }));
  ok('L6 同一份内容给数组、带同一个幂等键：认得是同一次', r.duplicate === true, r);
  e = await refused(() => rs.append('a', Buffer.from('[{"id": 3, "v": "x"'), ctx()));
  ok('L6 不是合法的 JSON：拒', e?.code === 'invalid' && /JSON/.test(e.message), e);
  e = await refused(() => rs.append('a', Buffer.from([0x5b, 0x22, 0xff, 0xfe, 0x22, 0x5d]), ctx()));
  ok('L6 不是合法的 UTF-8：拒', e?.code === 'invalid' && /UTF-8/.test(e.message), e);
  e = await refused(() => rs.append('a', Buffer.from(' '.repeat(2_001) + '[]'), ctx()));
  ok('L6 字节数超过单次上限：没解析就拒', e?.code === 'limit', e);
  e = await refused(() => rs.deleteRows('a', Buffer.from(JSON.stringify([{ id: 2 }])), ctx()));
  ok('L6 删行的主键也可以给原始字节', e === null && (await rs.query({ dataset: 'a' })).rows.length === 1, e);

  // 整份替换留下的上一代不被后面的删行挤掉
  await rs.defineDataset({ name: 'gen', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
  await rs.replace('gen', [{ id: 1, v: 'good' }, { id: 2, v: 'good' }], ctx());
  const prevGen = (await rs.replace('gen', Array.from({ length: 12 }, (_, i) => ({ id: i, v: 'bad' })), ctx())).snapshot_id;
  for (let i = 0; i < BENCH_LIMITS.snapshots + 3; i++) await rs.deleteRows('gen', [{ id: i }], ctx());
  const gens = await rs.snapshots('gen');
  ok('L7 替换之后真删了很多次：替换前那一份还在，总数没超', gens.some((x) => x.id === prevGen) && gens.length === BENCH_LIMITS.snapshots, gens.map((x) => `${x.id}:${x.reason}`));
  await rs.restore(prevGen, ctx());
  ok('L7 退得回替换前的数据', (await rs.query({ dataset: 'gen', sort: [{ col: 'id' }] })).rows.map((x) => `${x.id}${x.v}`).join() === '1good,2good');
  await rs.replace('gen', [{ id: 7, v: 'third' }], ctx());
  ok('L7 再整份替换一次：受保护的换成新的上一代，原来那份回到普通的淘汰里', (await rs.snapshots('gen')).filter((x) => x.reason === 'replace').length >= 1 && (await rs.snapshots('gen')).length <= BENCH_LIMITS.snapshots);
  // 沿用的快照改记成替换留下的
  await rs.defineDataset({ name: 'gen2', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
  await rs.replace('gen2', [{ id: 1, v: 'good' }], ctx());
  const manual = (await rs.snapshot('gen2', ctx())).id;
  r = await rs.replace('gen2', Array.from({ length: 12 }, (_, i) => ({ id: i, v: 'bad' })), ctx());
  for (let i = 0; i < BENCH_LIMITS.snapshots + 3; i++) await rs.deleteRows('gen2', [{ id: i }], ctx());
  ok('L7 替换时沿用了手工留的那份快照：它同样受保护', r.snapshot_id === manual && (await rs.snapshots('gen2')).some((x) => x.id === manual && x.reason === 'replace'), await rs.snapshots('gen2'));

  // 列定义的历史版本有上限
  for (let i = 0; i < BENCH_LIMITS.datasetVersions + 5; i++) await rs.defineDataset({ name: 'gen2', title: `第 ${i} 次`, columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
  const defVers = await rs.datasetVersions('gen2');
  ok('L8 列定义的历史只留最近若干版', defVers.length === BENCH_LIMITS.datasetVersions && defVers[0].title === `第 ${BENCH_LIMITS.datasetVersions + 4} 次`, defVers.length);
  // 加列、删列之后字节数跟着变
  await rs.replace('gen', [{ id: 1, v: 'abc' }], ctx());
  r = await rs.defineDataset({ name: 'gen', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }, { name: 'extra', type: 'text' }], key: ['id'] }, ctx());
  const withExtra = (await rs.datasets()).find((d) => d.name === 'gen').data_bytes;
  await rs.defineDataset({ name: 'gen', columns: [{ name: 'id', type: 'integer' }, { name: 'extra', type: 'text' }], key: ['id'] }, ctx(), { dropColumns: ['v'] });
  ok('L9 加列、删列之后数据量重量过', withExtra === 12 && (await rs.datasets()).find((d) => d.name === 'gen').data_bytes === 9, withExtra);
  await rawHost.closeAll();

  // 经工作线程、用默认的上限：原始字节过线程、单次写入的上限
  e = await refused(() => big.append('fresh', Buffer.from(JSON.stringify([{ id: 1, body: '过线程的字节', grp: 1 }])), ctx()));
  ok('L10 原始字节经工作线程写入', e === null && (await big.query({ dataset: 'fresh', filter: [{ col: 'id', op: '=', value: 1 }] })).rows[0]?.body === '过线程的字节', e);
  e = await refused(() => big.append('fresh', mk(5000, 100).map((x) => ({ ...x, body: x.body + x.body })), ctx()));
  ok('L10 默认上限：一次追加 20 MB 被拒（单次 16 MB）', e?.code === 'limit' && /一次写入的上限/.test(e.message), e);
  // #1437：单个数据集的默认上限按比例放到 320 MB，33 MB 不再被拒；「过了上限会拒」改用小 caps 的直连库验（见下 L10b），不在默认上限下真写 320 MB
  e = await refused(() => big.append('wide', mk(1500, N), ctx()));
  ok('L10 默认上限：数据集写到 33 MB 照收（#1437 起单个数据集 320 MB）', e === null && await count() === N + 1500, e);
  {
    const capped = new BenchHost(join(DATA, 'capped'), benchSqlKit('sqlite'), { datasetBytes: 4096, storeBytes: 320_000_000, writeBytes: 16_000_000 });
    const cs = await capped.store('tiny');
    await cs.defineDataset({ name: 'tiny', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
    const ce = await refused(() => cs.replace('tiny', Array.from({ length: 300 }, (_, i) => ({ id: i, v: 'x'.repeat(20) })), ctx()));
    ok('L10b 过了单个数据集的上限照拒、整批未写入', ce?.code === 'limit' && /上限/.test(ce.message) && (await cs.datasets())[0].row_count === 0, ce);
    // #1438 裁定：整份替换的请求体另封 replaceBytes（默认 32 MB），不跟 datasetBytes 走。小 caps 直连库验证：
    // replaceBytes 4000、datasetBytes 320 MB → 5000 字节的 replace 拒（按 replaceBytes），追加 2000 字节照收（按 writeBytes，4 MB）
    const capped2 = new BenchHost(join(DATA, 'caps'), benchSqlKit('sqlite'), { datasetBytes: 320_000_000, storeBytes: 2_560_000_000, writeBytes: 4_000, replaceBytes: 4_000 });
    const cs2 = await capped2.store('rep');
    await cs2.defineDataset({ name: 'rep', columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] }, ctx());
    const bigReplace = await refused(() => cs2.replace('rep', [{ id: 1, v: 'x'.repeat(6000) }], ctx()));
    ok('#1438 replaceBytes：整份替换按替换上限拒（32 MB 默认 / 这里 4000），不跟 datasetBytes 走', bigReplace?.code === 'limit' && /一次写入的上限/.test(bigReplace.message), bigReplace);
    const smallReplace = await cs2.replace('rep', [{ id: 1, v: 'ok' }], ctx());
    ok('#1438 replaceBytes：32 MB 内（这里 4000 内）的整份替换照常执行', smallReplace.rows === 1 && (await cs2.datasets())[0].row_count === 1, smallReplace);
    const stillAppend = await cs2.append('rep', [{ id: 2, v: 'y' }], ctx());
    ok('#1438 replaceBytes：追加仍按 writeBytes 走，不受影响', stillAppend.inserted === 1, stillAppend);
    await capped2.closeAll();
    await capped.closeAll();
  }

  const flood = await Promise.all(Array.from({ length: BENCH_LIMITS.queue + 50 }, () => refused(() => big.viewVersions())));
  const busy = flood.filter((x) => x?.code === 'busy').length;
  ok('T8 排队的读写有上限：超出的报 busy，排上的都做完', busy === 49 && flood.filter((x) => x === null).length === BENCH_LIMITS.queue + 1, { busy });
  ok('T8 之后照常可用', await count() === N + 1500 && benchRuntimeStats().queued === 0);

  // 记录卡（records，#858）：取数和表格一样跑查询、带列的说明名；来源链接在服务端核过一遍（只认 http(s)）
  {
    const rc = await benchStore('records-demo');
    await rc.defineDataset({ name: 'items', columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 't', type: 'text', label: '事项' }, { name: 'st', type: 'text', label: '状态' }, { name: 'note', type: 'text' }, { name: 'day', type: 'date', label: '约定日期' }, { name: 'url', type: 'text', label: '来源' }], key: ['id'] }, ctx());
    await rc.replace('items', [
      { id: 1, t: '合成事项一', st: 'open', note: '<script>alert(1)</script>', day: '2026-11-21', url: 'https://ok.example/doc' },
      { id: 2, t: '合成事项二', st: 'done', note: null, day: null, url: 'javascript:alert(1)' },
      { id: 3, t: '合成事项三', st: 'open', note: '短', day: null, url: '//evil.example/x' },
    ], ctx());
    const rdoc = { title: '记录卡台', views: [{ key: 'list', title: '事项', blocks: [{ type: 'filter-bar', fields: [{ name: 'st', kind: 'select', options: ['open', 'done'] }] },
      { type: 'records', query: { dataset: 'items', filter: [{ col: 'st', op: '=', value: '$st' }], sort: [{ col: 'id' }] }, title_col: 't', badges: ['st'], details: ['note'], date_col: 'day', links: [{ col: 'url', label: '查看依据' }], column_labels: { note: '说明' }, page_size: 10 }] }] };
    const put = await refused(() => rc.putView(rdoc, ctx({ base: 0, note: '记录卡' })));
    ok('RC1 记录卡的视图描述过核对', put === null, put);
    const all = await rc.renderView({ view: 'list' });
    const blk = all.blocks.find((b) => b.type === 'records');
    ok('RC2 取数：每行一份数据，列带说明名（数据集的 label 或 column_labels）', blk?.data?.rows?.length === 3 && blk.data.columns.find((c) => c.name === 'note')?.label === '说明' && blk.data.columns.find((c) => c.name === 't')?.label === '事项', blk?.data?.columns);
    ok('RC3 来源链接服务端核过：http(s) 给 href 和主机名，javascript: 和 // 开头的给 null', JSON.stringify(blk?.link_targets) === JSON.stringify([[{ href: 'https://ok.example/doc', host: 'ok.example' }], [null], [null]]), blk?.link_targets);
    ok('RC4 字段原样回来，不做任何转换（页面当纯文本显示）', blk?.data?.rows?.[0]?.note === '<script>alert(1)</script>');
    const open = await rc.renderView({ view: 'list', params: { st: 'open' } });
    const ob = open.blocks.find((b) => b.type === 'records');
    ok('RC5 筛选之后：卡片的行和链接一一对应', ob?.data?.rows?.length === 2 && ob?.link_targets?.length === 2 && ob.data.rows.every((r) => r.st === 'open'), ob?.link_targets);
    // #1118 5b 行内下钻：{ view, params } 链接不是网址，服务端那一位给 null；指向不存在的视图、目标视图没有的筛选字段都拒
    const rl = await benchStore('records-link-demo');
    await rl.defineDataset({ name: 'items', columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 't', type: 'text', label: '事项' }, { name: 'st', type: 'text', label: '状态' }, { name: 'url', type: 'text', label: '来源' }], key: ['id'] }, ctx());
    await rl.replace('items', [{ id: 1, t: '合成事项一', st: 'open', url: 'https://ok.example/doc' }, { id: 2, t: '合成事项二', st: 'done', url: null }], ctx());
    const linkDoc = (link) => ({ title: '下钻台', views: [{ key: 'list', title: '事项', blocks: [{ type: 'records', query: { dataset: 'items', sort: [{ col: 'id' }] }, title_col: 't', links: [{ col: 'url', label: '查看依据' }, link] }] },
      { key: 'by-state', title: '按状态', blocks: [{ type: 'filter-bar', fields: [{ name: 'st', kind: 'select', options: ['open', 'done'] }] }, { type: 'records', query: { dataset: 'items', filter: [{ col: 'st', op: '=', value: '$st' }] }, title_col: 't' }] }] });
    const bad1 = await refused(() => rl.putView(linkDoc({ view: 'nope', params: { st: 'st' }, label: '同状态' }), ctx({ base: 0, note: '下钻' })));
    const bad2 = await refused(() => rl.putView(linkDoc({ view: 'by-state', params: { owner: 'st' }, label: '同状态' }), ctx({ base: 0, note: '下钻' })));
    ok('RC6 下钻链接指向不存在的视图、或带目标视图没有的筛选字段：保存被拒', bad1 !== null && bad2 !== null, [bad1, bad2]);
    const okPut = await refused(() => rl.putView(linkDoc({ view: 'by-state', params: { st: 'st' }, label: '同状态' }), ctx({ base: 0, note: '下钻' })));
    const lb = okPut === null ? (await rl.renderView({ view: 'list' })).blocks.find((b) => b.type === 'records') : null;
    ok('RC7 下钻链接过核对；取数时网址那一位照旧核，下钻那一位给 null、行一一对应', okPut === null && JSON.stringify(lb?.link_targets) === JSON.stringify([[{ href: 'https://ok.example/doc', host: 'ok.example' }, null], [null, null]]), [okPut, lb?.link_targets]);
    const drilled = await rl.renderView({ view: 'by-state', params: { st: 'done' } });
    ok('RC8 按下钻带过去的筛选取目标视图：只剩这一状态的行', drilled.blocks.find((b) => b.type === 'records')?.data?.rows?.map((r) => r.t).join() === '合成事项二', drilled.blocks.map((b) => b.data?.rows));
  }
  // ============ #1358 删除数据集：删前自动快照、写变更记录、计数减少、能恢复、被引用时拒 ============
  {
    const dd = await benchStore('dropdemo');
    const DEF = { name: 'docs', title: '合成文档', description: '删除用例', columns: [{ name: 'id', type: 'integer' }, { name: 't', type: 'text' }], key: ['id'] };
    await dd.defineDataset(DEF, ctx());
    await dd.replace('docs', [{ id: 1, t: '合成一' }, { id: 2, t: '合成二' }], ctx());
    await dd.defineDataset({ name: 'keep', title: '留着的', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx());
    const before = (await dd.datasets()).length;
    // #1439 §2：有数据的集要带入口层验过票之后传下来的 confirmedRows（= 当前行数）才删。
    // 票本身在入口层验（bench-mcp-test 的 #1439 段）；这里只核 worker 收到之后的行为
    const noConfirm = await refused(() => dd.dropDataset('docs', ctx({ actor: 'drop-admin' })));
    const wrongConfirm = await refused(() => dd.dropDataset('docs', ctx(), 1));
    // 行数原样要在删除之前读：删掉之后这个数据集就不在清单里了
    const afterRejects = (await dd.datasets()).find((d) => d.name === 'docs');
    ok('DR0 有数据的集默认拒（conflict，提示走市场页确认且不回显行数），确认行数与当前不符也拒（conflict），数据集和行原样',
      noConfirm?.code === 'conflict' && /空集|确认票/.test(noConfirm.message) && !/有 \d+ 行/.test(noConfirm.message)
        && wrongConfirm?.code === 'conflict' && /行数/.test(wrongConfirm.message)
        && afterRejects !== undefined && afterRejects.row_count === 2, { noConfirm: noConfirm?.code, wrongConfirm: wrongConfirm?.code, afterRejects });
    const dr = await dd.dropDataset('docs', ctx({ actor: 'drop-admin', note: '腾名额' }), 2);
    const names = (await dd.datasets()).map((d) => d.name);
    ok('DR1 删除成功：应答带快照号、原行数和剩余计数，清单里没了、别的数据集还在、计数减一',
      dr.dropped === true && Number.isSafeInteger(dr.snapshot_id) && dr.row_count === 2 && dr.datasets_left === before - 1 && !names.includes('docs') && names.includes('keep') && names.length === before - 1, { dr, names });
    const gone = await refused(() => dd.query({ dataset: 'docs' }));
    const gone2 = await refused(() => dd.append('docs', [{ id: 3, t: 'x' }], ctx()));
    ok('DR2 删后查、写都是「没有数据集」', gone?.code === 'not_found' && gone2?.code === 'not_found', { gone, gone2 });
    const ch = (await dd.changes(5)).find((c) => c.kind === 'dataset.drop');
    ok('DR3 写变更记录：谁、何时、哪个集、删前快照号、原行数、附言', ch && ch.target === 'docs' && ch.actor === 'drop-admin' && Number.isSafeInteger(ch.at) && ch.note.includes('#' + dr.snapshot_id) && ch.note.includes('删前 2 行') && ch.note.includes('腾名额'), ch);
    ok('DR4 应答里的原定义就是原来的列和主键（不含系统列）', JSON.stringify(dr.definition.columns.map((x) => [x.name, x.type])) === JSON.stringify([['id', 'integer'], ['t', 'text']]) && JSON.stringify(dr.definition.key) === '["id"]', dr.definition);
    await dd.defineDataset({ name: dr.definition.name, title: dr.definition.title, columns: dr.definition.columns, key: dr.definition.key }, ctx());
    const back = await dd.restore(dr.snapshot_id, ctx());
    const rows = (await dd.query({ dataset: 'docs', sort: [{ col: 'id' }] })).rows.map((r) => r.t).join();
    ok('DR5 按原定义重建同名数据集后，用现有 restore 退回删前快照：两行都回来', back.row_count === 2 && rows === '合成一,合成二', { back, rows });
    // 被现行视图引用时拒，数据原样
    await dd.putView({ title: '引用', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table', query: { dataset: 'docs', limit: 50 }, columns: ['id', 't'], column_labels: { id: '编号', t: '标题' } }] }] }, ctx({ base: (await dd.getView())?.version ?? 0, note: '引用 docs' }));
    const refd = await refused(() => dd.dropDataset('docs', ctx()));
    ok('DR6 现行视图还引用它：拒（conflict），数据集和行原样', refd?.code === 'conflict' && (await dd.datasets()).some((d) => d.name === 'docs' && d.row_count === 2), refd);
    const nf = await refused(() => dd.dropDataset('nope', ctx()));
    const bad = await refused(() => dd.dropDataset('../x', ctx()));
    ok('DR7 不存在的数据集 not_found，名字写法不对 invalid', nf?.code === 'not_found' && bad?.code === 'invalid', { nf, bad });
    // #1247 写前引用：别的数据集有列 ref 指向它时拒；先删引用方再删被引用的，放行
    await dd.defineDataset({ name: 'specs', title: '规格', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx());
    await dd.defineDataset({ name: 'quotes', title: '询价', columns: [{ name: 'id', type: 'integer' }, { name: 'spec_id', type: 'integer', ref: { dataset: 'specs', column: 'id' } }], key: ['id'] }, ctx());
    const refBlocked = await refused(() => dd.dropDataset('specs', ctx()));
    const stillThere = (await dd.datasets()).some((d) => d.name === 'specs');
    await dd.dropDataset('quotes', ctx());
    const refFreed = await refused(() => dd.dropDataset('specs', ctx()));
    ok('DR9 别的数据集有列 ref 指向它：拒（conflict）并点名引用方，数据集还在；先删引用方再删它，放行',
      refBlocked?.code === 'conflict' && /quotes\.spec_id/.test(refBlocked.message) && stillThere && refFreed === null, { refBlocked, stillThere, refFreed });
    // 公共区（带来源列）的数据集不删：按写授权对账（grantRows）靠它，删了对账就断
    await dd.defineDataset({ name: 'pubds', title: '公共区', columns: [{ name: 'sku', type: 'text', required: true }] }, ctx(), { provenance: true });
    const pubDrop = await refused(() => dd.dropDataset('pubds', ctx()));
    ok('DR10 公共区（带来源列）的数据集删除被拒（unsupported），数据集还在', pubDrop?.code === 'unsupported' && (await dd.datasets()).some((d) => d.name === 'pubds'), pubDrop);
    // 自引用：列 ref 指向本数据集自己，随表一起删，不算「别的数据集引用它」
    const selfDef = await refused(() => dd.defineDataset({ name: 'tree', title: '树', columns: [{ name: 'id', type: 'integer' }, { name: 'parent', type: 'integer', ref: { dataset: 'tree', column: 'id' } }], key: ['id'] }, ctx()));
    if (selfDef === null) {
      const selfDrop = await refused(() => dd.dropDataset('tree', ctx()));
      ok('DR11 列 ref 指向自己的数据集：能删（不把自己算成引用方）', selfDrop === null && !(await dd.datasets()).some((d) => d.name === 'tree'), selfDrop);
    } else ok('DR11 列 ref 指向自己的数据集：#1247 定义期就不收（不会走到删除）', selfDef.code === 'invalid', selfDef);
    // 到上限的台：删一个就能再建一个
    const lim = await benchStore('droplimit');
    for (let i = 0; i < BENCH_LIMITS.datasets; i++) await lim.defineDataset({ name: 'd' + i, title: 'd' + i, columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx());
    const full = await refused(() => lim.defineDataset({ name: 'extra', title: 'extra', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx()));
    await lim.dropDataset('d0', ctx());
    const again = await refused(() => lim.defineDataset({ name: 'extra', title: 'extra', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx()));
    ok('DR8 到上限时新建被拒；删掉一个后上限按新计数算，能再建一个', full?.code === 'limit' && again === null && (await lim.datasets()).length === BENCH_LIMITS.datasets, { full, again });
  }
} finally {
  onBenchChange(null);
  await closeBenchStores();
  db.close();
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`\nbench-store-smoke: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
