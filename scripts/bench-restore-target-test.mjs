#!/usr/bin/env node
/**
 * 退回快照时，正要退回的那一份不能被「退回前快照」挤掉。
 *
 * 缺陷：restore 先给现在的数据留快照（顺带按名额淘汰最旧的），再去读目标快照的行。名额满、目标又是最旧的一份时，
 * 目标在被读之前就删了：数据集清成 0 行，应答照样是成功。
 * 一、小集（名额 5 份）退回最旧的一份。
 * 二、大集（行数过 bigRows，名额 2 份）退回最旧的一份，含「替换前的上一代」固定占着一份的情形。
 * 三、快照缺行时：报错，数据和快照清单都不动。
 * 四、写入或清表被库静默跳过（不报错）时：按目标表实有行数核对，报错回滚。
 * 直调台库服务层，合成数据。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

mkdirSync('tmp', { recursive: true });
const DIR = mkdtempSync(resolve('tmp/bench-restore-target-'));
process.env.DATA_DIR = DIR;
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
const { benchFile } = await import('../server/src/services/bench-store-core.ts');
const { BENCH_LIMITS, physCol, physTable } = await import('../server/src/bench-query.ts');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); } };
let clock = 1_900_000_000_000;
const ctx = () => ({ actor: 'tester', at: ++clock });
const attempt = async (p) => { try { return { value: await p }; } catch (e) { return { error: e }; } };

const COLS = [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }];
async function dataset(bench) {
  const s = await benchStore(bench);
  await s.defineDataset({ name: 't', title: 'T', columns: COLS, key: ['id'] }, ctx());
  return s;
}
const rowCount = async (s) => (await s.datasets()).find((d) => d.name === 't').row_count;
const idsOf = async (s) => (await s.query({ dataset: 't', sort: [{ col: 'id' }] })).rows.map((r) => Number(r.id));

try {
  console.log(`一、小集：名额 ${BENCH_LIMITS.snapshots} 份`);
  {
    const s = await dataset('small');
    await s.append('t', [{ id: 1, v: 'a' }, { id: 2, v: 'b' }, { id: 3, v: 'c' }], ctx());
    for (let i = 0; i < BENCH_LIMITS.snapshots; i++) { await s.snapshot('t', ctx()); await s.append('t', [{ id: 10 + i, v: 'x' }], ctx()); }
    const before = await s.snapshots('t');
    const oldest = before.at(-1);
    const current = await idsOf(s);
    ok('准备：名额占满，最旧那份是 3 行', before.length === BENCH_LIMITS.snapshots && oldest.row_count === 3, before);
    const r = await attempt(s.restore(oldest.id, ctx()));
    ok('退回最旧那份：成功，应答 3 行', r.value?.row_count === 3, r.error?.message ?? r.value);
    ok('数据确实是那 3 行，不是空的', JSON.stringify(await idsOf(s)) === '[1,2,3]', await idsOf(s));
    const after = await s.snapshots('t');
    ok('目标快照还在', after.some((x) => x.id === oldest.id), after);
    ok('退回前的数据留了快照', after.some((x) => x.id === r.value?.snapshot_id && x.row_count === current.length), after);
    const back = await attempt(s.restore(r.value?.snapshot_id, ctx()));
    ok('退错了能退回来：行和退回前一样', JSON.stringify(await idsOf(s)) === JSON.stringify(current), back.error?.message ?? await idsOf(s));
    await s.append('t', [{ id: 99, v: 'z' }], ctx());
    await s.snapshot('t', ctx());
    ok('多占的一份在下一次留快照时收回，不超名额', (await s.snapshots('t')).length <= BENCH_LIMITS.snapshots, await s.snapshots('t'));
  }

  const big = BENCH_LIMITS.bigRows + 1;
  const manyRows = (n, v) => Array.from({ length: n }, (_, i) => ({ id: i + 1, v }));
  console.log(`二、大集（${big} 行起）：名额 ${BENCH_LIMITS.bigSnapshots} 份`);
  {
    const s = await dataset('big');
    await s.replace('t', manyRows(big, 'a'), ctx());
    await s.snapshot('t', ctx());
    await s.append('t', [{ id: big + 1, v: 'b' }], ctx());
    await s.snapshot('t', ctx());
    await s.append('t', [{ id: big + 2, v: 'c' }], ctx());
    const before = await s.snapshots('t');
    const oldest = before.at(-1);
    ok('准备：名额占满，最旧那份是起始那一版', before.length === BENCH_LIMITS.bigSnapshots && oldest.row_count === big, before);
    const r = await attempt(s.restore(oldest.id, ctx()));
    ok('退回最旧那份：成功，行数对', r.value?.row_count === big && (await rowCount(s)) === big, r.error?.message ?? r.value);
    ok('目标快照还在', (await s.snapshots('t')).some((x) => x.id === oldest.id));
  }
  {
    // 「替换前的上一代」固定占一份，剩下那一份就是会被挤掉的
    const s = await dataset('big-pinned');
    await s.replace('t', manyRows(big, 'a'), ctx());
    await s.snapshot('t', ctx());
    await s.replace('t', manyRows(big + 5, 'b'), ctx());
    // 内容相同时替换会沿用手工那份并改记成「替换」，所以再手工留一份不同内容的
    await s.snapshot('t', ctx());
    await s.append('t', [{ id: big + 100, v: 'c' }], ctx());
    const list = await s.snapshots('t');
    const target = list.find((x) => x.reason !== 'replace');
    ok('准备：一份替换前的上一代加一份手工的', list.length === 2 && !!target && list.some((x) => x.reason === 'replace'), list);
    const r = await attempt(s.restore(target.id, ctx()));
    ok('退回非固定的那份：成功，行数对', r.value?.row_count === target.row_count && (await rowCount(s)) === target.row_count, r.error?.message ?? r.value);
    const pinnedId = list.find((x) => x.reason === 'replace').id;
    const left = (await s.snapshots('t')).map((x) => x.id);
    ok('目标和上一代都还在', left.includes(target.id) && left.includes(pinnedId), left);
  }

  console.log('三、快照缺行：报错，什么都不动');
  {
    let s = await dataset('damaged');
    await s.append('t', [{ id: 1, v: 'a' }, { id: 2, v: 'b' }, { id: 3, v: 'c' }], ctx());
    await s.snapshot('t', ctx());
    await s.append('t', [{ id: 4, v: 'd' }], ctx());
    const [snap] = await s.snapshots('t');
    await closeBenchStores();
    const db = new DatabaseSync(benchFile(join(DIR, 'bench-stores'), 'damaged'));
    db.prepare('DELETE FROM bs_snapshot_rows WHERE snapshot_id = ? AND seq = (SELECT MIN(seq) FROM bs_snapshot_rows WHERE snapshot_id = ?)').run(snap.id, snap.id);
    db.close();
    s = await benchStore('damaged');
    const r = await attempt(s.restore(snap.id, ctx()));
    ok('报错（conflict），说明记了几行、实有几行', r.error?.code === 'conflict' && /3 行/.test(r.error.message) && /2 行/.test(r.error.message), r.error?.message ?? r.value);
    ok('数据没动', JSON.stringify(await idsOf(s)) === '[1,2,3,4]', await idsOf(s));
    ok('快照清单没多没少', JSON.stringify((await s.snapshots('t')).map((x) => x.id)) === JSON.stringify([snap.id]), await s.snapshots('t'));
  }

  console.log('四、写入或清表被库静默跳过：报错，什么都不动');
  const idCol = physCol('id');
  for (const [bench, label, trigger] of [
    ['skip-all', '插入全部被跳过', `BEFORE INSERT ON ${physTable('t')}`],
    ['skip-one', '插入少了一行', `BEFORE INSERT ON ${physTable('t')} WHEN NEW.${idCol} = 2`],
    ['skip-delete', '清表时有一行没删掉', `BEFORE DELETE ON ${physTable('t')} WHEN OLD.${idCol} = 4`],
  ]) {
    let s = await dataset(bench);
    await s.append('t', [{ id: 1, v: 'a' }, { id: 2, v: 'b' }, { id: 3, v: 'c' }], ctx());
    await s.snapshot('t', ctx());
    await s.append('t', [{ id: 4, v: 'd' }], ctx());
    const [snap] = await s.snapshots('t');
    await closeBenchStores();
    const db = new DatabaseSync(benchFile(join(DIR, 'bench-stores'), bench));
    db.exec(`CREATE TRIGGER zz_silent ${trigger} BEGIN SELECT RAISE(IGNORE); END`);
    db.close();
    s = await benchStore(bench);
    const r = await attempt(s.restore(snap.id, ctx()));
    ok(`${label}：报错（conflict），不报成功`, r.error?.code === 'conflict' && /3 行/.test(r.error.message), r.error?.message ?? r.value);
    ok(`${label}：数据没动、快照清单没变`, JSON.stringify(await idsOf(s)) === '[1,2,3,4]' && JSON.stringify((await s.snapshots('t')).map((x) => x.id)) === JSON.stringify([snap.id]), { ids: await idsOf(s), snaps: await s.snapshots('t') });
  }
} finally {
  await closeBenchStores();
  rmSync(DIR, { recursive: true, force: true });
}
console.log(`\nbench-restore-target-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
