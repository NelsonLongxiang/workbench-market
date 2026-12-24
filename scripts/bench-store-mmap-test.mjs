#!/usr/bin/env node
/** 台库文件走内存映射（server/src/services/bench-store-core.ts 的 MMAP_BYTES）：真的映射上了；文件被别的进程撑大、压小以后，
 *  读出来的还是对的，进程不倒（读到映射之外、文件已经没有的那一截，系统会直接杀掉进程）。
 *  要让别的进程动这个文件，所以这里直接开库。 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

mkdirSync('tmp', { recursive: true });
const DATA = realpathSync(mkdtempSync(resolve('tmp/bench-store-mmap-')));
process.env.DATA_DIR = DATA;
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const file = join(DATA, 'bench-stores', 'demo.sqlite'), mb = () => Math.round(statSync(file).size / 1048576);
/** 在另一个进程里对这个库做一件事 */
const elsewhere = (sql) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(process.argv[1], { timeout: 10000 }); db.exec(process.argv[2]); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();`, file, sql], { stdio: ['ignore', 'ignore', 'inherit'] });
/** 库文件自己映射着没有（线程也算在内；旁边的 -shm 一直是映射的，不算）：Linux 看 /proc，macOS 用 vmmap */
const mapped = () => process.platform === 'linux' ? readFileSync('/proc/self/maps', 'utf8') : execFileSync('/usr/bin/vmmap', ['-w', String(process.pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
const isMapped = () => mapped().split('\n').some((l) => l.trimEnd().endsWith(file));
const at = (() => { let n = 1_800_000_000_000; return () => ({ actor: 'tester', at: ++n }); })();

try {
  const s = await benchStore('demo'), rows = (from, n) => Array.from({ length: n }, (_, i) => ({ id: from + i, note: `合成${from + i}-`.padEnd(400, '长') }));
  await s.defineDataset({ name: 'big', columns: [{ name: 'id', type: 'integer' }, { name: 'note', type: 'text' }], key: ['id'] }, at());
  for (let i = 0; i < 4; i++) await s.append('big', rows(i * 5000, 5000), at());
  elsewhere('SELECT 1'); // 把刚写的都并进库文件：映射的是库文件，不是写前日志
  const all = async () => { const r = await s.query({ dataset: 'big', measures: [{ fn: 'count', as: 'n' }, { fn: 'max', col: 'note', as: 'm' }, { fn: 'sum', col: 'id', as: 's' }] }); return r.rows[0]; };
  const want = (n) => ({ n, s: (n * (n - 1)) / 2 }), same = (r, n) => Number(r.n) === want(n).n && Number(r.s) === want(n).s;
  ok(`整表扫一遍是对的（库文件 ${mb()} MB）`, same(await all(), 20000), await all());
  ok('库文件映射进了内存', isMapped(), mapped().split('\n').filter((l) => l.includes('sqlite')).slice(0, 3));

  const grown = mb(); elsewhere("CREATE TABLE elsewhere_filler(x TEXT); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 20000) INSERT INTO elsewhere_filler SELECT hex(randomblob(400)) FROM c");
  ok(`别的进程把文件撑大（${grown} → ${mb()} MB）以后，读出来还是对的`, mb() > grown && same(await all(), 20000), await all());
  const before = mb(); elsewhere('DROP TABLE elsewhere_filler; VACUUM');
  ok(`别的进程把文件压小（${before} → ${mb()} MB）以后，读出来还是对的，进程没倒`, mb() < before && same(await all(), 20000), await all());
  await s.append('big', rows(20000, 100), at());
  ok('接着写、接着读都照常', same(await all(), 20100), await all());
} catch (e) { fail++; console.log('  ✗ 没跑完', e); } finally { await closeBenchStores(); rmSync(DATA, { recursive: true, force: true }); }
console.log(`\nbench-store-mmap-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
