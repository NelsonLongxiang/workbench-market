#!/usr/bin/env node
/**
 * #1401：台库查询的比较符 is_blank（没填）——NULL，或文本列里去掉空白后是空串。
 * 文本列四种取值（NULL、空串、空白串、有值）、别的列型、度量的 where（参数顺序）、记录卡视图各核一遍；
 * is_null / not_null 的结果和存进去的值都不因此改变。写错时的报错直接说该怎么写，也在这里核。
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
    { name: 'at', type: 'datetime', label: '时间' },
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
  await s.append('replies', [{ id: 'z-filled', price: 0, moq: 0, day: '2026-01-02', at: '2026-01-02T08:00:00+08:00', sample: false, pic: 'a/b.png' }], ctx());
  for (const col of ['price', 'moq', 'day', 'at', 'sample', 'pic']) {
    const a = await ids([{ col, op: 'is_blank' }]), b = await ids([{ col, op: 'is_null' }]);
    ok(`${col}：和 is_null 一样，0 / false / 有值的行不算没填`, a === b && !a.split(',').includes('z-filled') && a.split(',').length === Object.keys(texts).length, { a, b });
  }

  console.log('二之二、拿空串去比（写不进空串的列）：报错直接说该用哪个比较符');
  const said = async (filter) => { try { await ids(filter); return '没报错'; } catch (e) { return String(e.message); } };
  const HINT = '查没填的用 is_blank，查填了的用 not_null，都不写 value';
  for (const [col, was] of [['price', '须为数字'], ['moq', '须为整数'], ['day', '日期须为 YYYY-MM-DD'], ['at', '时间须为带时区的 ISO 写法'], ['sample', '须为 true 或 false']]) {
    const texts = [await said([{ col, op: '=', value: '' }]), await said([{ col, op: '!=', value: ' ' }]), await said([{ col, op: 'in', values: ['  '] }])];
    ok(`${col}：= 空串、!= 空格、in 空白，原来的话照说（${was}），后面加上该怎么写`, texts.every((t) => t.includes(was) && t.endsWith(HINT)), texts);
  }
  const filled = [];
  for (const col of ['price', 'moq', 'day', 'at', 'sample', 'pic']) for (const op of ['!=', 'ne']) {
    const a = await ids([{ col, op, value: '' }]).catch((e) => String(e.message)), b = await ids([{ col, op: 'not_null' }]); if (a !== b || a !== 'z-filled') filled.push([col, op, a, b]);
  }
  ok('不等于空串只有「填了的」一个意思：六种列型都认，和 not_null 一样，0、false 也算填了', filled.length === 0, filled);
  got = await ids([{ col: 'lead_time', op: '!=', value: '' }]);
  ok('文本列照旧按字面比：NULL 和空串都不算，空白串算', got === sorted(Object.keys(texts).filter((k) => k !== 'n' && k !== 'empty')), got);
  got = (await s.query({ dataset: 'replies', filter: [{ col: 'moq', op: '!=', value: '$least' }], limit: 100 }, { least: '' })).rows.length;
  ok('筛选栏给的空串照旧是「没选」，这一条不生效', got === Object.keys(texts).length + 1, got);
  const words = await Promise.all(['null', 'None', 'NaN', 'n/a', '-'].map((value) => said([{ col: 'price', op: '!=', value }])));
  ok('写的是 null、none、n/a、横线这类字：一样', words.every((x) => x.endsWith(HINT)), words);
  const began = performance.now(), long = await said([{ col: 'price', op: '=', value: ' '.repeat(400_000) + 'x' }]);
  ok('很长的一串空白：照样马上答（不在这上面反复试）', long.includes('须为数字') && performance.now() - began < 500, { ms: Math.round(performance.now() - began), long: long.slice(0, 80) });
  let t = await said([{ col: 'moq', op: '=', value: '12' }]);
  ok('写的不是空串（数字写成了文本）：说不加引号，不往查缺上引', t === 'filter 第 1 条（列 moq）：须为整数，不加引号', t);
  t = await said([{ col: 'day', op: '=', value: '-5' }]);
  ok('带数字的横线不当成没填', t.includes('日期须为') && !t.includes('is_blank'), t);
  t = await said([{ col: 'moq', op: '=', value: null }]);
  ok('写 null：照旧提示用 is_null', t.includes('判空用 is_null'), t);
  got = await ids([{ col: 'lead_time', op: '=', value: '' }]);
  ok('文本列照旧能和空串比（空串是一个值）', got === 'empty', got);
  t = await (async () => { try { await s.query({ dataset: 'replies', measures: [{ as: 'n', fn: 'count', where: [{ col: 'id', op: '!=', value: '' }, { col: 'moq', op: '=', value: '' }] }] }); return '没报错'; } catch (e) { return String(e.message); } })();
  ok('度量的 where 里一样，还指明是第几项第几条', t.includes('measures 第 1 项 的 where 第 2 条（列 moq）') && t.endsWith(HINT), t);

  got = await s.query({ dataset: 'replies', measures: [{ as: 'all', fn: 'count' }, ...['price', 'moq', 'day', 'at', 'sample', 'lead_time'].map((col) => ({ as: 'has_' + col, fn: 'count', where: [{ col: 'id', op: 'not_null' }, { col, op: '!=', value: '' }] }))] }).then((r) => r.rows[0], (e) => String(e.message));
  ok('一次问每一列填了多少，不用管列型', JSON.stringify(got) === JSON.stringify({ all: 11, has_price: 1, has_moq: 1, has_day: 1, has_at: 1, has_sample: 1, has_lead_time: 8 }), got);

  console.log('二之三、别的几种写错：直接说该怎么写');
  const each = [];
  for (const [col, value, want] of [['price', ' 12.5 ', '须为数字，不加引号'], ['sample', 'true', '须为 true 或 false，不加引号'], ['moq', '12.5', '须为整数'], ['price', '12a', '须为数字'], ['day', '2026-02-30', '日期须为 YYYY-MM-DD，且是日历上存在的一天']]) {
    const x = await said([{ col, op: '=', value }]); if (x !== `filter 第 1 条（列 ${col}）：${want}`) each.push(x);
  }
  ok('数字、true / false 加了引号的说不加引号；本来就不是这一种的不这么说；报错里不带值', each.length === 0, each);
  const only = [];
  for (const [col, op, want] of [['price', 'contains', 'contains 只用于文本列，price 是 decimal。换成 =、>、< 或 in'], ['moq', 'prefix', 'prefix 只用于文本列、日期列和时间列，moq 是 integer。换成 =、>、< 或 in'], ['day', 'contains', 'contains 只用于文本列，day 是 date。按年月取用 prefix（如 2026-12），按范围取用 >=、<']]) {
    const x = await said([{ col, op, value: '2026-01' }]); if (x !== `filter 第 1 条：${want}`) only.push(x);
  }
  ok('contains、prefix 用在别的列型上：说这一列是什么、换成哪几个', only.length === 0, only);
  got = await ids([{ col: 'day', op: 'prefix', value: '2026-01' }]) + '|' + await ids([{ col: 'price', op: 'in', values: [0] }]) + '|' + await ids([{ col: 'moq', op: '>', value: -1 }]);
  ok('照报错里说的写，真的查得出来', got === 'z-filled|z-filled|z-filled', got);
  t = await (async () => { const out = []; for (const q of [{}, { dataset: 7 }]) try { await s.query(q); out.push('没报错'); } catch (e) { out.push(String(e.message)); } return out.join('|'); })();
  ok('没写 dataset：说缺了什么；写了但不是名字：照旧', t === '查询描述里缺 dataset：写要查的数据集名|dataset 须为数据集名', t);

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
