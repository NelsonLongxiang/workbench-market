#!/usr/bin/env node
/**
 * #1015 数据集退役与恢复页：真实后端 → 浏览器闭环（起隔离实例，业务面不 page.route）。
 *   准备：管理层 alpha（范围「全部」）、没有授予的 beta；一个台，两个数据集：old_orders（两行、没被引用）、used_orders（被现行视图引用）。
 *   浏览器（scripts/dataset-lifecycle-browser.py）：beta 打开只看到没权限的说法；alpha 看到两张表，退役 used_orders 被阻断并写清视图和块；
 *   退役 old_orders 要一字不差复述名字和理由；预检后视图被改（修订推进）时确认 409、要重新预检；恢复回到在用清单。
 *   回到这里：经接口核对数据一行不少、两次成功的生命周期动作。
 * 身份用合成的（identity-fake-provider）。隔离目录 tmp/dataset-lifecycle-ui-*，跑完清掉。需先 pnpm --filter web build。
 */
import { pythonBin } from './python-bin.mjs';
import { areaSeed } from './lib/area-seed.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { freePort } from './lib/free-port.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.');
const TMP = resolve('tmp/dataset-lifecycle-ui-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const { SESSIONS } = await import('./identity-fake-provider.mjs');
// 端口向系统要空闲的，不随机挑（随机挑会撞上别的实例）
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN: '{{SECRET_xs4rz1kr}}', REDIS_URL: '', MCP_GATEWAY: 'on', WM_CONTROL_PORT: '0',
  IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
const call = async (method, path, { headers = {}, body, raw, session } = {}) => {
  const h = { ...headers };
  if (session) h.cookie = `session_id=${session}`;
  if (raw !== undefined || body !== undefined) h['content-type'] = 'application/json';
  try {
    const res = await fetch(base + path, { method, headers: h, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, text, json };
  } catch (e) { return { status: 0, text: String(e?.name ?? e), json: null }; }
};
let ok = 0, fail = 0;
const check = (c, n, x = '') => { if (c) { ok++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x)); } };

let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  if (server.exitCode !== null) throw new Error('server exited');
  const same = { origin: base, 'sec-fetch-site': 'same-origin' };
  const mgr = { headers: same, session: SESSIONS.alpha };
  for (const s of [SESSIONS.alpha, SESSIONS.beta]) await call('GET', '/api/auth/viewer', { session: s });
  const g = await call('POST', '/api/grants', { body: { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：#1015 页面' } });
  await call('POST', `/api/grants/${g.json?.grant?.id}/submit`); const ga = await call('POST', `/api/grants/${g.json?.grant?.id}/approve`);
  // 部门已清退：台绑领域；beta 持一条范围是这个领域（area:sales）的管理层授予，直接写库造（scripts/lib/area-seed.mjs）
  const seed = areaSeed(join(TMP, 'data', 'workbench-market.db'));
  seed.area('sales', '合成领域');
  seed.grant('user:beta', 'management', 'area:sales');
  const card = await call('POST', '/api/workbenches', { body: { name: '合成·示例台', url: 'http://127.0.0.1:9/', type: 'web', description: '用途·数据集生命周期示例台' } });
  if (card.status !== 201 || !Number.isInteger(card.json?.id)) throw new Error('synthetic card setup failed');
  const cardId = card.json.id;
  const reg = await call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '合成·示例台', department: 'sales', workbench_id: cardId } });
  const def = { title: '订单', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'region', type: 'text', label: '地区' }] };
  const d1 = await call('PUT', '/api/bench-views/demo/datasets/old_orders', { ...mgr, body: { ...def, title: '旧订单' } });
  const d2 = await call('PUT', '/api/bench-views/demo/datasets/used_orders', { ...mgr, body: { ...def, title: '在用订单', description: '用途：合成对账\n维护方：合成组' } });
  const rows = await call('POST', '/api/bench-views/demo/datasets/old_orders/rows?op=append', { ...mgr, raw: JSON.stringify([{ id: 1, region: '东' }, { id: 2, region: '西' }]) });
  const view = await call('PUT', '/api/bench-views/demo/view', { ...mgr, body: { base: 0, note: '合成：引用 used_orders', doc: { title: '台', views: [{ key: 'v', title: '总览', blocks: [{ type: 'table', query: { dataset: 'used_orders', sort: [{ col: 'id' }] } }] }] } } });
  check(ga.status === 200 && reg.status === 201 && d1.status === 200 && d2.status === 200 && rows.status === 200 && view.status === 200,
    '（准备）alpha 管理层、台、两个数据集、两行数据、视图引用 used_orders', { ga: ga.status, reg: reg.status, d1: d1.status, d2: d2.status, rows: rows.status, view: view.status });
  const path = '/api/bench-views/' + cardId + '/entry';
  const ordinary = await call('GET', path, mgr);
  const enabled = await call('GET', path + '?include=dataset_lifecycle', mgr);
  const scoped = await call('GET', path + '?include=dataset_lifecycle', { ...mgr, session: SESSIONS.beta });
  check(ordinary.status === 200 && !Object.hasOwn(ordinary.json.can, 'dataset_lifecycle') && enabled.status === 200 && enabled.json?.can?.dataset_lifecycle === true && scoped.status === 200 && scoped.json?.can?.dataset_lifecycle === false,
    '入口按需返回现有生命周期许可，普通应答不变、领域范围不获许可');
  // #1287：能进这页但没有定义权的人（只有预检、恢复、看清单三个动作）
  await call('GET', '/api/auth/viewer', { session: SESSIONS.truthyAdmin });
  const role = await call('POST', '/api/roles/guest/copy', { body: { id: 'op-no-define', name: '合成·能进数据集页但不能定义' } });
  const perms = await call('PUT', '/api/roles/op-no-define', { body: { permissions: [{ actions: ['bench-store.dataset-lifecycle-precheck', 'bench-store.dataset-restore', 'bench-store.dataset-list'] }] } });
  const g3 = await call('POST', '/api/grants', { body: { principal: 'user:truthy-flag', role: 'op-no-define', scope: '*', reason: '合成：#1287 页面' } });
  await call('POST', `/api/grants/${g3.json?.grant?.id}/submit`); const g3a = await call('POST', `/api/grants/${g3.json?.grant?.id}/approve`);
  check(role.status === 201 && perms.status === 200 && g3a.status === 200, '（准备）没有定义权的角色', [role.status, perms.status, g3a.status, perms.text.slice(0, 160)]);
  // 占满的台：t_1 被视图用着、t_2 被 t_3 的引用列指着、t_3 也被视图用着、t_4 是空的、t_6 只有第一版视图用过；最后一张退役了，仍占位置
  const card2 = await call('POST', '/api/workbenches', { body: { name: '合成·占满的台', url: 'http://127.0.0.1:9/', type: 'web', description: '用途·数据集占满' } });
  const reg2 = await call('POST', '/api/bench-views', { ...mgr, body: { slug: 'full', title: '合成·占满的台', workbench_id: card2.json?.id } });
  const made = [];
  for (let i = 1; i <= 50; i++) {
    const columns = i === 3 ? [...def.columns, { name: 'parent', type: 'integer', label: '上级', ref: { dataset: 't_2', column: 'id' } }] : def.columns;
    made.push((await call('PUT', `/api/bench-views/full/datasets/t_${i}`, { ...mgr, body: { title: '第 ' + i + ' 张', key: ['id'], columns } })).status);
    if (i !== 4 && i !== 50) made.push((await call('POST', `/api/bench-views/full/datasets/t_${i}/rows?op=append`, { ...mgr, body: [{ id: 1, region: '东' }] })).status);
  }
  made.push((await call('PUT', '/api/bench-views/full/view', { ...mgr, body: { base: 0, note: '合成：第一版', doc: { title: '台', views: [{ key: 'w', title: '周会', blocks: [{ type: 'table', query: { dataset: 't_6', sort: [{ col: 'id' }] } }] }] } } })).status);
  const view2 = await call('PUT', '/api/bench-views/full/view', { ...mgr, body: { base: 1, note: '合成', doc: { title: '台', views: [{ key: 'v', title: '总览', blocks: [{ type: 'table', query: { dataset: 't_1', sort: [{ col: 'id' }] } }, { type: 'table', query: { dataset: 't_3', sort: [{ col: 'id' }] } }] }] } } });
  const ticket = (await call('POST', '/api/bench-views/full/datasets/t_50/retire/precheck', mgr)).json?.ticket;
  const off = await call('POST', '/api/bench-views/full/datasets/t_50/retire', { ...mgr, body: { ticket, confirm_name: 't_50', reason: '合成：不用了', operation_id: 'op-synthetic-full' } });
  const more = await call('PUT', '/api/bench-views/full/datasets/one_more', { ...mgr, body: def });
  // 一个会话直接查过 t_5（没有视图用它）：页面要写明还有人在查，不算「没人用的」
  const reader = await call('POST', '/api/mcp/sessions', { headers: { 'x-admin-token': env.ADMIN_TOKEN }, body: { name: 'synthetic-reader' } });
  const may = await call('PUT', '/api/bench-views/full/mcp-grants', { ...mgr, body: { session: 'synthetic-reader', tools: ['dataset_query'] } });
  const read = await call('POST', '/api/mcp-rest/tools/dataset_query', { headers: { authorization: `Bearer ${reader.json?.token}` }, body: { bench: 'full', query: { dataset: 't_5', sort: [{ col: 'id' }] } } });
  check(reader.status === 201 && may.status === 200 && read.status === 200, '（准备）一个会话直接查过一张没有视图用的表', [reader.status, may.status, read.status]);
  check(reg2.status === 201 && made.every((x) => x === 200) && view2.status === 200 && off.status === 200 && more.status === 413, '（准备）占满的台：49 张在用、1 张退役，再建一张被拒', [reg2.status, [...new Set(made)], view2.status, off.status, more.status, more.text.slice(0, 200)]);
  check(/在用 49、已退役 1，退役的也占位置/.test(more.json?.message ?? '') && /空着、也没有视图和别的数据集在用的：t_4$/.test(more.json?.message ?? ''), '占满时的拒绝：说清占了多少、怎么腾，点名现在就能删的空表', more.text);
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, bench: 'demo', full: 'full', card_id: cardId, session_alpha: SESSIONS.alpha, session_beta: SESSIONS.beta, session_no_define: SESSIONS.truthyAdmin, shots: process.env.DATASET_SHOTS ?? '' }));
  const py = spawn(pythonBin(), ['scripts/dataset-lifecycle-browser.py', cfg], { stdio: 'inherit' });
  const pyCode = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });

  console.log('回到接口：页面上办的照样生效');
  const list = await call('GET', '/api/bench-views/demo/datasets', mgr);
  const retired = await call('GET', '/api/bench-views/demo/retired-datasets', mgr);
  const q = await call('POST', '/api/bench-views/demo/query', { ...mgr, body: { query: { dataset: 'old_orders', sort: [{ col: 'id' }] } } });
  check(list.json?.datasets?.some((x) => x.name === 'old_orders') && Array.isArray(retired.json?.datasets) && retired.json.datasets.length === 0,
    'old_orders 经页面退役又恢复：回到在用清单，已退役清单为空', { list: list.text.slice(0, 160), retired: retired.text.slice(0, 160) });
  check(q.status === 200 && q.text.includes('东') && q.text.includes('西'), '恢复后数据一行不少', q.text.slice(0, 200));
  const room = await call('PUT', '/api/bench-views/full/datasets/one_more', { ...mgr, body: def });
  check(room.status === 200, '占满的台删掉一张后，建得了新的', room.text.slice(0, 200));
  const rowsNow = async (name) => { const r = await call('POST', '/api/bench-views/full/query', { ...mgr, body: { query: { dataset: name, sort: [{ col: 'id' }] } } }); return r.status === 200 ? r.json.rows.length : r.status; };
  const left = [await rowsNow('t_5'), await rowsNow('t_8'), await rowsNow('t_10')];
  check(left[0] === 1 && left[1] === 2 && left[2] === 404, '一次删多个之后：找回的那张行还在、刚被改过的那张两行都在、删掉的那张查不到', left);
  const again = await call('POST', '/api/bench-views/demo/datasets/used_orders/retire/precheck', mgr);
  check(again.json?.blockers?.some((b) => b.kind === 'view') && list.json?.datasets?.some((x) => x.name === 'used_orders'), 'used_orders 被阻断后没有动', again.text.slice(0, 160));
  code = pyCode || fail ? 1 : 0;
  console.log(`\ndataset-lifecycle-ui（接口这边）: ${ok} 过 / ${fail} 败`);
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
