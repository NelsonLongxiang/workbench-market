#!/usr/bin/env node
/**
 * 找回删掉的数据集。删除时留的快照里有列和行，这里核「照它建回来」这一步。
 *
 *   一、直接调台库：找回来和删之前一样（列、主键、名称、说明、行）；清单上有它、找回后没了；变更有两条、写明用的哪份快照
 *   二、异常：同名的已经在、给的不是最新一份、没有快照、位置满了、被它引用的表还没找回、快照缺行——都拒，而且什么都不留下
 *   三、早先删的（快照里没记名称和谁删的）、删前刚手工留过快照的、空表：都找得回
 *   四、接口：谁能删谁能找回；没登录、管理口令、跨站、只管一个领域的、没授予的、MCP 会话都拒；请求体只收快照号
 *
 * 用法：node scripts/dataset-undrop-test.mjs
 */
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed } from './lib/area-seed.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'tmp', `dataset-undrop-${process.pid}-${Date.now().toString(36)}`);
const ADMIN_TOKEN = 'synthetic-undrop-admin';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else fail++; console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : ' ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 700)}`); };
const J = JSON.stringify;
/** 期待被拒：返回错误的码和说法，没被拒返回 null */
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return { code: e.code, message: String(e.message) }; } };

// —— 一～三：直接调台库 ——
process.env.DATA_DIR = join(OUT, 'core'); mkdirSync(process.env.DATA_DIR, { recursive: true });
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
const { BENCH_LIMITS } = await import('../server/src/bench-query.ts');
const { db } = await import('../server/src/db.ts');
let clock = 1_800_000_000_000;
const ctx = (extra = {}) => ({ actor: 'tester', at: ++clock, ...extra });
const file = (bench) => join(process.env.DATA_DIR, 'bench-stores', bench + '.sqlite');
/** 直接改台库的一处，造「早先删的」「快照缺行」这两种现状。快照有守卫不许改，造的时候先摘下来、改完原样装回去 */
const poke = (bench, sql, ...args) => {
  const d = new DatabaseSync(file(bench), { timeout: 5000 });
  try {
    const guards = d.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('bs_snapshots', 'bs_snapshot_rows')").all();
    for (const g of guards) d.exec(`DROP TRIGGER ${g.name}`);
    const r = d.prepare(sql).run(...args); for (const g of guards) d.exec(g.sql); return r;
  } finally { d.close(); }
};
const peek = (bench, sql, ...args) => { const d = new DatabaseSync(file(bench), { timeout: 5000 }); try { return d.prepare(sql).all(...args); } finally { d.close(); } };

try {
  const s = await benchStore('undrop');
  const DEF = { name: 'goods', title: '货品', description: '用途：合成\n维护方：合成组', key: ['id'], columns: [
    { name: 'id', type: 'integer', label: '编号' }, { name: 'name', type: 'text', label: '名称', required: true }, { name: 'price', type: 'decimal' },
    { name: 'day', type: 'date' }, { name: 'on_sale', type: 'boolean' }, { name: 'grade', type: 'text', values: { a: '甲', b: '乙' } }] };
  const ROWS = [{ id: 1, name: '合成一', price: 1.5, day: '2026-12-01', on_sale: true, grade: 'a' }, { id: 2, name: '合成二', price: null, day: null, on_sale: false, grade: 'b' }];
  const rowsOf = async (name) => (await s.query({ dataset: name, sort: [{ col: 'id' }] })).rows;
  const shape = async (name) => { const d = (await s.datasets()).find((x) => x.name === name); return d && { title: d.title, description: d.description, columns: d.columns, key: d.key, rows: d.row_count, bytes: d.data_bytes }; };

  console.log('一、找回来和删之前一样');
  await s.defineDataset(DEF, ctx()); await s.replace('goods', ROWS, ctx());
  await s.defineDataset({ name: 'keep', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx());
  const was = await shape('goods'), wasRows = await rowsOf('goods');
  ok('删之前清单是空的', J(await s.droppedDatasets()) === '[]');
  const d1 = await s.dropDataset('goods', ctx({ actor: 'person-a' }), 2), at1 = clock;
  const l1 = await s.droppedDatasets();
  ok('清单上写明名称、几行、谁删的、什么时候', J(l1) === J([{ name: 'goods', title: '货品', row_count: 2, snapshot_id: d1.snapshot_id, by: 'person-a', at: at1 }]), l1);
  const u1 = await s.undropDataset('goods', d1.snapshot_id, ctx({ actor: 'person-b' }));
  ok('应答写明找回了哪个、用的哪份快照、几行', J(u1) === J({ dataset: 'goods', title: '货品', restored_from: d1.snapshot_id, row_count: 2 }), u1);
  ok('名称、说明、每一列的写法、主键、行数、字节数都和删之前一样', J(await shape('goods')) === J(was), [was, await shape('goods')]);
  ok('每一行都和删之前一样', J(await rowsOf('goods')) === J(wasRows), await rowsOf('goods'));
  ok('找回后不在清单上了，别的表没动', J(await s.droppedDatasets()) === '[]' && J((await s.datasets()).map((d) => d.name).sort()) === '["goods","keep"]');
  const ch = (await s.changes(10)).filter((c) => c.target === 'goods').slice(0, 2);
  ok('变更留两条（建、放回），写明谁、用的哪份快照', J(ch.map((c) => c.kind).sort()) === '["dataset.define","dataset.restore"]' && ch.every((c) => c.actor === 'person-b' && c.note.includes(`#${d1.snapshot_id}`) && c.note.startsWith('找回')), ch);
  ok('主键照旧管用：同主键再追加被拒，接着能写', (await refused(() => s.append('goods', [{ id: 1, name: '重复' }], ctx())))?.code === 'conflict' && (await s.append('goods', [{ id: 3, name: '合成三' }], ctx())).row_count === 3);

  console.log('二、异常：拒了，而且什么都不留下');
  const names = async () => J((await s.datasets()).map((d) => d.name).sort());
  const still = await names();
  let e = await refused(() => s.undropDataset('goods', d1.snapshot_id, ctx()));
  ok('同名的已经在：拒，那一个原样', e?.code === 'conflict' && /同名/.test(e.message) && (await shape('goods')).rows === 3, e);
  const d2 = await s.dropDataset('goods', ctx(), 3);
  e = await refused(() => s.undropDataset('goods', d1.snapshot_id, ctx()));
  ok('给的不是最新一份（又删过一次）：拒，提示刷新', e?.code === 'conflict' && /刷新/.test(e.message) && !(await names()).includes('goods'), e);
  ok('清单上是最新那份', (await s.droppedDatasets())[0]?.snapshot_id === d2.snapshot_id && d2.snapshot_id !== d1.snapshot_id);
  ok('最新那份找得回，三行都在', (await s.undropDataset('goods', d2.snapshot_id, ctx())).row_count === 3 && await names() === still);
  e = await refused(() => s.undropDataset('never', 1, ctx()));
  ok('没有这个名字的快照：没找到', e?.code === 'not_found', e);
  ok('名字写法不对：不收', (await refused(() => s.undropDataset('../x', 1, ctx())))?.code === 'invalid');
  await s.defineDataset({ name: 'gone', title: '缺行', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx()); await s.replace('gone', [{ id: 1 }, { id: 2 }, { id: 3 }], ctx());
  const d3 = await s.dropDataset('gone', ctx(), 3);
  poke('undrop', 'DELETE FROM bs_snapshot_rows WHERE snapshot_id = ? AND seq = (SELECT MAX(seq) FROM bs_snapshot_rows WHERE snapshot_id = ?)', d3.snapshot_id, d3.snapshot_id);
  e = await refused(() => s.undropDataset('gone', d3.snapshot_id, ctx()));
  ok('快照少了一行：拒，写明应有几行、实有几行，没有留下半张表', e?.code === 'conflict' && /3 行/.test(e.message) && /2 行/.test(e.message) && await names() === still && !peek('undrop', "SELECT name FROM sqlite_master WHERE name = 'ds_gone'").length, e);
  await s.defineDataset({ name: 'specs', title: '规格', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx()); await s.replace('specs', [{ id: 7 }], ctx());
  await s.defineDataset({ name: 'quotes', title: '报价', columns: [{ name: 'id', type: 'integer' }, { name: 'spec_id', type: 'integer', ref: { dataset: 'specs', column: 'id' } }], key: ['id'] }, ctx()); await s.replace('quotes', [{ id: 1, spec_id: 7 }], ctx());
  const dq = await s.dropDataset('quotes', ctx(), 1), dp = await s.dropDataset('specs', ctx(), 1);
  e = await refused(() => s.undropDataset('quotes', dq.snapshot_id, ctx()));
  ok('它指着的表还没找回：拒，点名是哪张，没有留下半张表', e !== null && /specs/.test(e.message) && await names() === still, e);
  await s.undropDataset('specs', dp.snapshot_id, ctx());
  ok('先找回被指着的，再找回它：成', (await s.undropDataset('quotes', dq.snapshot_id, ctx())).row_count === 1);
  const lim = await benchStore('undroplimit'), one = (name) => ({ name, columns: [{ name: 'id', type: 'integer' }], key: ['id'] });
  for (let i = 0; i < BENCH_LIMITS.datasets; i++) await lim.defineDataset(one('d' + i), ctx());
  const dl = await lim.dropDataset('d0', ctx()); await lim.defineDataset(one('extra'), ctx());
  e = await refused(() => lim.undropDataset('d0', dl.snapshot_id, ctx()));
  ok('位置满了：拒，说清怎么腾，清单上还在', e?.code === 'limit' && /上限/.test(e.message) && (await lim.droppedDatasets()).length === 1 && (await lim.datasets()).length === BENCH_LIMITS.datasets, e);
  await lim.dropDataset('extra', ctx());
  ok('腾出一个位置就找得回', (await lim.undropDataset('d0', dl.snapshot_id, ctx()).catch(() => null))?.row_count === 0);

  console.log('三、早先删的、删前刚手工留过快照的、空表');
  const old = await s.dropDataset('goods', ctx({ actor: 'person-a' }), 3);
  poke('undrop', "UPDATE bs_snapshots SET content = json_remove(content, '$.dropped') WHERE id = ?", old.snapshot_id);
  const lo = (await s.droppedDatasets()).find((d) => d.name === 'goods');
  ok('早先删的没记名称：标题给空的，不冒充；谁删的、时间照快照', lo?.name === 'goods' && lo.title === '' && lo.by === 'person-a' && lo.at === clock && lo.row_count === 3, lo);
  await s.undropDataset('goods', old.snapshot_id, ctx());
  ok('早先删的也找得回：列和行都在，名称是数据集名、没有说明', J((await shape('goods')).columns) === J(was.columns) && (await shape('goods')).rows === 3 && (await shape('goods')).title === 'goods' && (await shape('goods')).description === '');
  await s.defineDataset(DEF, ctx());
  const hand = await s.snapshot('goods', ctx({ note: '手工' })), d4 = await s.dropDataset('goods', ctx({ actor: 'person-c' }), 3);
  const lh = (await s.droppedDatasets()).find((d) => d.name === 'goods');
  ok('删前刚手工留过快照：另留一份，清单上是删前那份，名称和谁删的记的是这一次', d4.snapshot_id > (hand.id ?? hand.snapshot_id) && lh?.snapshot_id === d4.snapshot_id && lh.title === '货品' && lh.by === 'person-c', [hand, d4.snapshot_id, lh]);
  await s.undropDataset('goods', d4.snapshot_id, ctx());
  ok('这一份找得回，说明还在', (await shape('goods')).description === DEF.description && (await shape('goods')).rows === 3);
  await s.defineDataset({ name: 'blank', title: '空表', columns: [{ name: 'id', type: 'integer' }], key: ['id'] }, ctx());
  const de = await s.dropDataset('blank', ctx());
  ok('空表也列得出、找得回', (await s.droppedDatasets()).some((d) => d.name === 'blank' && d.row_count === 0) && (await s.undropDataset('blank', de.snapshot_id, ctx())).row_count === 0);
} finally { await closeBenchStores?.(); try { db.close(); } catch { /* 已经关了 */ } }

// —— 四：接口 ——
console.log('四、谁能删谁能找回');
const port = await freePort(), base = `http://127.0.0.1:${port}`, data = join(OUT, 'data');
for (const d of ['data', 'home', 'ext']) mkdirSync(join(OUT, d), { recursive: true });
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href, 'src/index.ts'], {
  cwd: join(ROOT, 'server'), stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: process.env.PATH, HOME: join(OUT, 'home'), PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on', WM_EXTENSIONS_DIR: join(OUT, 'ext') },
});
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
const call = async (method, path, { headers = {}, body, session } = {}) => {
  const h = { ...headers }; if (session) h.cookie = `session_id=${session}`; if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
  return { status: r.status, text, json };
};
try {
  let up = false;
  for (const end = Date.now() + 40000; !up && Date.now() < end && child.exitCode === null;) { try { up = (await fetch(base + '/api/health')).status === 200; } catch { /* 还没起来 */ } if (!up) await new Promise((x) => setTimeout(x, 150)); }
  if (!up) throw new Error('隔离实例没起来：' + log.trim().split('\n').slice(-4).join(' | '));
  const far = { 'x-forwarded-for': '192.0.2.71' }, same = { ...far, origin: base, 'sec-fetch-site': 'same-origin' }, cross = { ...far, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' };
  const as = (session) => ({ headers: same, session });
  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.truthyAdmin]) await call('GET', '/api/auth/viewer', { session: s });
  const g = await call('POST', '/api/grants', { body: { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：找回' } });
  await call('POST', `/api/grants/${g.json?.grant?.id}/submit`); const ga = await call('POST', `/api/grants/${g.json?.grant?.id}/approve`);
  const seed = areaSeed(join(data, 'workbench-market.db')); seed.area('sales', '合成领域'); seed.grant('user:beta', 'management', 'area:sales');
  const mgr = as(SESSIONS.alpha), B = '/api/bench-views/demo';
  const made = await call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '合成·示例台', department: 'sales' } });
  await call('PUT', `${B}/datasets/goods`, { ...mgr, body: { title: '货品', key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'name', type: 'text' }] } });
  await call('POST', `${B}/datasets/goods/rows?op=append`, { ...mgr, body: [{ id: 1, name: '合成一' }, { id: 2, name: '合成二' }] });
  const pre = await call('POST', `${B}/datasets/goods/drop/precheck`, mgr), drop = await call('DELETE', `${B}/datasets/goods?confirm_token=${encodeURIComponent(pre.json?.ticket ?? '')}`, mgr);
  const mcp = await call('POST', '/api/mcp/sessions', { headers: { 'x-admin-token': ADMIN_TOKEN }, body: { name: 'synthetic-undrop' } });
  ok('（准备）管理层、台、删掉一张两行的表、一个 MCP 会话', ga.status === 200 && made.status === 201 && drop.status === 200 && drop.json?.dropped === true && mcp.status === 201, [ga.status, made.status, drop.text.slice(0, 200), mcp.status]);
  const listed = await call('GET', `${B}/retired-datasets`, mgr), it = listed.json?.dropped?.[0];
  ok('管理清单带上删掉的，写明谁删的', listed.status === 200 && listed.json.dropped.length === 1 && it?.name === 'goods' && it.title === '货品' && it.row_count === 2 && it.snapshot_id === drop.json?.snapshot_id && /alpha/.test(it.by) && Math.abs(Date.now() - it.at) < 60000, listed.json?.dropped);
  const back = (who, body = { snapshot_id: it?.snapshot_id }) => call('POST', `${B}/datasets/goods/undrop`, { ...who, body });
  const denied = {
    没登录: await back({ headers: same }), 管理口令: await back({ headers: { ...same, 'x-admin-token': ADMIN_TOKEN } }), 跨站: await back({ headers: cross, session: SESSIONS.alpha }),
    只管一个领域: await back(as(SESSIONS.beta)), 没授予: await back(as(SESSIONS.truthyAdmin)), MCP会话: await back({ headers: { ...same, authorization: `Bearer ${mcp.json?.token}` } }),
  };
  ok('没登录 401，管理口令、跨站、只管一个领域的、没授予的、MCP 会话都进不来', denied.没登录.status === 401 && ['管理口令', '跨站', '只管一个领域', '没授予'].every((k) => denied[k].status === 403) && [401, 403].includes(denied.MCP会话.status), Object.fromEntries(Object.entries(denied).map(([k, v]) => [k, v.status])));
  ok('台不存在对没授予的人也是 403，不透露', (await call('POST', '/api/bench-views/nope/datasets/goods/undrop', { ...as(SESSIONS.truthyAdmin), body: { snapshot_id: 1 } })).status === 403);
  const role = await call('POST', '/api/roles/guest/copy', { body: { id: 'op-no-drop', name: '合成·能退役恢复、不能删' } });
  await call('PUT', '/api/roles/op-no-drop', { body: { permissions: [{ actions: ['bench-store.dataset-lifecycle-precheck', 'bench-store.dataset-list', 'bench-store.dataset-retire', 'bench-store.dataset-restore'] }] } });
  const g2 = await call('POST', '/api/grants', { body: { principal: 'user:truthy-flag', role: 'op-no-drop', scope: '*', reason: '合成：找回' } });
  await call('POST', `/api/grants/${g2.json?.grant?.id}/submit`); await call('POST', `/api/grants/${g2.json?.grant?.id}/approve`);
  const seen = await call('GET', `${B}/retired-datasets`, as(SESSIONS.truthyAdmin)), tried = await back(as(SESSIONS.truthyAdmin)), may = await call('POST', `${B}/datasets/goods/restore/precheck`, as(SESSIONS.truthyAdmin));
  ok('能退役、能恢复、但不能删的人：看不到删掉的，也找不回', role.status === 201 && may.status === 404 && seen.status === 200 && seen.json.can.drop === false && J(seen.json.dropped) === '[]' && tried.status === 403, [role.status, may.status, seen.text.slice(0, 200), tried.status]);
  const bad = [];
  for (const body of [undefined, {}, [], { snapshot_id: '1' }, { snapshot_id: 0 }, { snapshot_id: 1.5 }, { snapshot_id: it?.snapshot_id, force: true }]) bad.push((await call('POST', `${B}/datasets/goods/undrop`, { ...mgr, body })).status);
  ok('请求体只收快照号：空的、数组、文字、零、小数、多带一样都是 400', bad.every((x) => x === 400), bad);
  ok('上面这些都没把它找回来', (await call('GET', `${B}/retired-datasets`, mgr)).json?.dropped?.length === 1);
  const done = await back(mgr), rows = await call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'goods', sort: [{ col: 'id' }] } } });
  ok('有删除权限的人找回：两行都在，清单空了', done.status === 200 && done.json?.row_count === 2 && rows.json?.rows?.length === 2 && (await call('GET', `${B}/retired-datasets`, mgr)).json?.dropped?.length === 0, [done.text.slice(0, 200), rows.text.slice(0, 200)]);
  ok('再点一次：409，说已经有同名的', (await back(mgr)).status === 409);
} catch (e) { fail++; console.log('  ✗ 中途出错', String(e?.stack ?? e).slice(0, 900)); }
finally { child.kill(); await new Promise((x) => setTimeout(x, 300)); rmSync(OUT, { recursive: true, force: true }); }
console.log(`dataset-undrop-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
