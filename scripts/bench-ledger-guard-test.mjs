#!/usr/bin/env node
/**
 * #994：台库里只插入、从不改也不清旧的三张记录表在库层守住——不能改、不能删、不能用同一个键覆盖。
 *   bs_dataset_operations（数据集停用/恢复回执）、bs_report_binding_stops（绑定停用）、bs_report_binding_operations（绑定操作号回执）
 *
 * 用真台库（开库由 BenchStore.init 建表、补守护），再用裸连接试每一种改法；另测旧库打开后补上守护、PostgreSQL 语句成对。
 * PostgreSQL 这里只核语句形状，没有起实库。
 *
 * 用法：node scripts/bench-ledger-guard-test.mjs
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
mkdirSync(join(ROOT, 'tmp'), { recursive: true });
const DATA = mkdtempSync(join(ROOT, 'tmp', 'bench-ledger-guard-'));
process.env.DATA_DIR = DATA;

const { benchSqlKit } = await import('../server/src/db.ts');
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + ' ' + (typeof x === 'string' ? x : JSON.stringify(x))); } };
/** 只认守护自己的话：语法错、缺列、唯一约束这些别的报错不算拦住 */
const blockedBy = (fn, needle) => { try { fn(); return { blocked: false, why: '写成了' }; } catch (e) { const m = String(e.message ?? e); return { blocked: m.includes(needle), why: m }; } };

// 期望清单写死在这里：模块里少列一张表时这里要红
const TABLES = [
  { table: 'bs_dataset_operations', keys: ['operation_id'], change: 'reason',
    row: { operation_id: 'op-1', generation: 'g', dataset_id: 'd', actor: 'a', action: 'retire', context_sha256: 'c', reason: 'r', at: 1, receipt: '{}' } },
  { table: 'bs_report_binding_stops', keys: ['dimension_id', 'version'], change: 'reason',
    row: { dimension_id: 'dim', version: 1, reason: 'r', actor: 'a', at: 1 } },
  { table: 'bs_report_binding_operations', keys: ['operation_id'], change: 'snapshot_sha256',
    row: { operation_id: 'op-1', snapshot_sha256: 's', dimension_id: 'dim', version: 1 } },
];
const SUFFIXES = ['no_update', 'no_delete', 'no_replace'];
const NAMES = TABLES.flatMap((t) => SUFFIXES.map((s) => `${t.table}_${s}`));

const open = async (slug) => { const s = await benchStore(slug); await s.datasets(); await closeBenchStores(); return join(DATA, 'bench-stores', `${slug}.sqlite`); };
const raw = (file) => { const db = new DatabaseSync(file); db.function('bench_protocol_v2', { deterministic: true }, () => 1); db.exec('PRAGMA foreign_keys = OFF'); return db; };
const triggers = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => String(r.name));
const rows = (db, t) => JSON.stringify(db.prepare(`SELECT rowid AS rid, * FROM ${t} ORDER BY rowid`).all());
const insertSql = (t, row, verb = 'INSERT') => `${verb} INTO ${t} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`;

function attack(db, label) {
  for (const { table, keys, change, row } of TABLES) {
    const before = rows(db, table);
    const rid = Number(db.prepare(`SELECT rowid AS rid FROM ${table}`).get().rid);
    const other = { ...row, [keys[0]]: 'other-key', [change]: 'zz' };
    const same = { ...row, [change]: 'zz' };
    const tries = {
      '改一列': [() => db.prepare(`UPDATE ${table} SET ${change} = 'zz'`).run(), '不能改'],
      '删掉': [() => db.prepare(`DELETE FROM ${table}`).run(), '不能删'],
      '同键 INSERT OR REPLACE': [() => db.prepare(insertSql(table, same, 'INSERT OR REPLACE')).run(...Object.values(same)), 'duplicate key'],
      '撞行号 INSERT OR REPLACE（键不同）': [() => db.prepare(insertSql(table, { rowid: rid, ...other }, 'INSERT OR REPLACE')).run(rid, ...Object.values(other)), 'duplicate key'],
      '同键 ON CONFLICT DO UPDATE': [() => db.prepare(`${insertSql(table, same)} ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${change} = 'zz'`).run(...Object.values(same)), 'duplicate key'],
    };
    for (const [name, [fn, needle]] of Object.entries(tries)) {
      const r = blockedBy(fn, needle);
      ok(`${label}拦：${table} ${name}`, r.blocked && rows(db, table) === before, r.why);
    }
  }
}

try {
  console.log('一、新台库');
  const file = await open('fresh');
  let db = raw(file);
  const have = triggers(db);
  ok('开库就带九条守护', NAMES.every((n) => have.includes(n)), NAMES.filter((n) => !have.includes(n)));
  // 绑定表第一次写报告时才建；这里直接插记录表，外键关着
  for (const { table, row } of TABLES) db.prepare(insertSql(table, row)).run(...Object.values(row));
  ok('放：三张表照常插入', TABLES.every(({ table }) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n === 1));
  attack(db, '');
  for (const { table, keys, row } of TABLES) {
    // 复合主键只换最后一段（同一个维度停下一版），单列主键换那一列
    const next = { ...row, [keys.at(-1)]: keys.length > 1 ? 2 : 'second-key' };
    let why = '';
    try { db.prepare(insertSql(table, next)).run(...Object.values(next)); } catch (e) { why = String(e.message); }
    ok(`放：${table} 换一个键照常追加`, why === '' && db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n === 2, why);
  }
  db.close();

  console.log('二、旧台库（没有这几条守护）打开后补上');
  const legacy = await open('legacy');
  db = raw(legacy);
  for (const n of NAMES) db.exec(`DROP TRIGGER IF EXISTS ${n}`);
  for (const { table, row } of TABLES) db.prepare(insertSql(table, row)).run(...Object.values(row));
  ok('前置：删掉后确实没有守护', NAMES.every((n) => !triggers(db).includes(n)));
  db.close();
  await open('legacy');
  db = raw(legacy);
  ok('打开后九条都补上', NAMES.every((n) => triggers(db).includes(n)), NAMES.filter((n) => !triggers(db).includes(n)));
  attack(db, '旧库');
  db.close();

  console.log('三、PostgreSQL 语句成对（只核形状，没起实库）');
  const pg = benchSqlKit('postgres').ledgerGuards;
  ok('十八句：九个函数配九个触发器', pg.length === 18, pg.length);
  for (const name of NAMES) {
    const on = name.endsWith('no_update') ? 'UPDATE' : name.endsWith('no_delete') ? 'DELETE' : 'INSERT';
    const table = name.replace(/_(no_update|no_delete|no_replace)$/, '');
    const fn = pg.find((s) => s.startsWith(`CREATE OR REPLACE FUNCTION ${name}_fn()`));
    const trg = pg.indexOf(`CREATE OR REPLACE TRIGGER ${name} BEFORE ${on} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}_fn()`);
    ok(`${name}：函数在前、触发器绑在 ${on} 上`, fn !== undefined && fn.includes('RAISE EXCEPTION') && trg > pg.indexOf(fn), fn);
  }
  for (const { table, keys } of TABLES) {
    const fn = pg.find((s) => s.startsWith(`CREATE OR REPLACE FUNCTION ${table}_no_replace_fn()`)) ?? '';
    ok(`${table} 的覆盖守护按整个主键比、放行新键`, keys.every((k) => fn.includes(`${k} = NEW.${k}`)) && fn.includes('RETURN NEW'), fn);
  }
} finally {
  await closeBenchStores();
  rmSync(DATA, { recursive: true, force: true });
}

console.log(`bench-ledger-guard-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
