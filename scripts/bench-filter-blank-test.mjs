#!/usr/bin/env node
/**
 * #1401：台库查询的比较符 is_blank（没填）——NULL，或文本列里去掉空白后是空串。
 * 文本列四种取值（NULL、空串、空白串、有值）、别的列型、度量的 where（参数顺序）、记录卡视图各核一遍；
 * is_null / not_null 的结果和存进去的值都不因此改变。
 * 用法：node scripts/bench-filter-blank-test.mjs
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

mkdirSync(resolve('tmp'), { recursive: true });
const DATA = mkdtempSync(resolve('tmp/filter-blank-'));
process.env.DATA_DIR = DATA;
const { BenchHost } = await import('../server/src/services/bench-store-core.ts');
const { benchSqlKit, db } = await import('../server/src/db.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
let clock = 1_700_000_000_000;
const ctx = (extra = {}) => ({ actor: 'blank-test', at: ++clock, ...extra });

/** JavaScript 的 trim() 认的全部空白（BMP 内） */
const SPACES = [];
for (let i = 0; i <= 0xffff; i++) if (String.fromCharCode(i).trim() === '') SPACES.push(String.fromCharCode(i));

const host = new BenchHost(join(DATA, 'b'), benchSqlKit('sqlite'));
try {
  const s = await host.store('blank');
  await s.defineDataset({ name: 'replies', title: '回件', key: ['id'], columns: [
    { name: 'id', type: 'text', label: '编号' },
    { name: 'line', type: 'text', label: '询价' },
    { name: 'lead_time', type: 'text', label: '交期' },
    { name: 'price', type: 'decimal', label: '单价' },
    { name: 'moq', type: 'integer', label: '起订量' },
    { name: 'day', type: 'date', label: '日期' },
    { name: 'sample', type: 'boolean', label: '有样' },
    { name: 'pic', type: 'image', label: '图' },
  ] }, ctx());
  const texts = { n: null, empty: '', spaces: '   ', mixed: ' \t\r\n ', wide: '　', nbsp: ' ', value: '3 周', padded: '  3 周  ', zero: '0', zwsp: '​' };
  await s.append('replies', Object.entries(texts).map(([id, v]) => ({ id, line: id === 'n' || id === 'empty' ? 'L1' : 'L2', lead_time: v })), ctx());
  const ids = async (filter, extra = {}) => (await s.query({ dataset: 'replies', filter, sort: [{ col: 'id' }], ...extra })).rows.map((r) => r.id).join();
  const sorted = (list) => [...list].sort().join();

  console.log('一、文本列');
  const blank = ['n', 'empty', 'spaces', 'mixed', 'wide', 'nbsp'];
  let got = await ids([{ col: 'lead_time', op: 'is_blank' }]);
  ok('NULL、空串、空白串（含全角空格、不换行空格）算没填；有值、两头带空格的值、「0」、零宽空格不算', got === sorted(blank), got);
  got = await ids([{ col: 'lead_time', op: 'is_null' }]);
  ok('is_null 照旧只认 NULL', got === 'n', got);
  got = await ids([{ col: 'lead_time', op: 'not_null' }]);
  ok('not_null 照旧（空串、空白串算不空）', got === sorted(Object.keys(texts).filter((k) => k !== 'n')), got);
  const stored = (await s.query({ dataset: 'replies', select: ['id', 'lead_time'], limit: 100 })).rows;
  ok('存进去的值原样不动', stored.every((r) => r.lead_time === texts[r.id]), stored);
  got = await ids([{ col: 'lead_time', op: 'is_blank', value: '3 周' }]);
  ok('带了 value 也不看它（同 is_null）', got === sorted(blank), got);

  await s.defineDataset({ name: 'spaces', title: '空白', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 't', type: 'text', label: '字' }] }, ctx());
  await s.append('spaces', SPACES.map((c, i) => ({ id: i, t: c + c })), ctx());
  const all = (await s.query({ dataset: 'spaces', filter: [{ col: 't', op: 'is_blank' }], limit: 100 })).rows.length;
  ok(`和 JavaScript trim() 同一套空白：${SPACES.length} 个逐个都算`, SPACES.length >= 25 && all === SPACES.length, { all, of: SPACES.length });

  console.log('二、别的列型（写不进空串，等同 is_null）');
  await s.append('replies', [{ id: 'z-filled', price: 0, moq: 0, day: '2026-01-02', sample: false, pic: 'a/b.png' }], ctx());
  for (const col of ['price', 'moq', 'day', 'sample', 'pic']) {
    const a = await ids([{ col, op: 'is_blank' }]), b = await ids([{ col, op: 'is_null' }]);
    ok(`${col}：和 is_null 一样，0 / false / 有值的行不算没填`, a === b && !a.split(',').includes('z-filled') && a.split(',').length === Object.keys(texts).length, { a, b });
  }

  console.log('三、和别的条件、度量一起用（参数对得上位）');
  got = await ids([{ col: 'line', op: '=', value: 'L2' }, { col: 'lead_time', op: 'is_blank' }, { col: 'id', op: 'prefix', value: 's' }]);
  ok('夹在两个带值条件中间', got === 'spaces', got);
  const q = await s.query({ dataset: 'replies', filter: [{ col: 'id', op: '!=', value: 'z-filled' }], group: ['line'], measures: [
    { as: 'missing', fn: 'count', where: [{ col: 'lead_time', op: 'is_blank' }] },
    { as: 'missing_wide', fn: 'count', where: [{ col: 'lead_time', op: 'is_blank' }, { col: 'id', op: '=', value: 'wide' }] },
    { as: 'n', fn: 'count' },
  ], sort: [{ col: 'line' }] });
  ok('度量的 where 里也能用', JSON.stringify(q.rows) === JSON.stringify([{ line: 'L1', missing: 2, missing_wide: 0, n: 2 }, { line: 'L2', missing: 4, missing_wide: 1, n: 8 }]), q.rows);

  console.log('四、视图');
  await s.putView({ title: '查缺', views: [{ key: 'gaps', title: '查缺', blocks: [
    { type: 'records', title: '交期没回', title_col: 'id', fields: ['lead_time'], query: { dataset: 'replies', filter: [{ col: 'lead_time', op: 'is_blank' }, { col: 'line', op: '=', value: 'L1' }], sort: [{ col: 'id' }] } },
  ] }] }, ctx({ base: 0, note: 'blank' }));
  const block = (await s.renderView({ view: 'gaps', params: {} })).blocks[0];
  ok('记录卡视图存得下、取得出', !block.error && block.data.rows.map((r) => r.id).join() === 'empty,n', block.error ?? block.data?.rows);
} finally {
  db.close();
  rmSync(DATA, { recursive: true, force: true });
}

console.log(`bench-filter-blank-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
