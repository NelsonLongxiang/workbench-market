#!/usr/bin/env node
/** 在表格里直接改一格（#1285）：真实后端 → 浏览器闭环，见 scripts/bench-cell-edit-browser.py。
 *  起一个全新的合成实例，经接口建一个真的台（数据集、视图、行），页面里真改、再经接口核库里的值；不截业务接口。
 *  需先 pnpm --filter web build。 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.'), TMP = resolve(`tmp/bench-cell-edit-browser-${Date.now().toString(36)}-${process.pid}`), ADMIN_TOKEN = 'synthetic-cell-edit-admin';
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const PORT = await freePort(), base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
  IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));

const send = async (headers, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), text = await r.text();
  if (!r.ok) throw new Error(`造数据没成：${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const admin = (...a) => send({ 'x-admin-token': ADMIN_TOKEN }, ...a);
const me = (...a) => send({ origin: base, 'sec-fetch-site': 'same-origin', cookie: `session_id=${SESSIONS.alpha}` }, ...a);
const COLUMNS = [
  { name: 'id', type: 'integer', label: '编号' }, { name: 'item', type: 'text', label: '货品' },
  { name: 'state', type: 'text', label: '状态', values: { open: '未完成', done: '已完成' } },
  { name: 'qty', type: 'integer', label: '数量' }, { name: 'price', type: 'decimal', label: '单价', format: { decimals: 2 } },
  { name: 'rate', type: 'decimal', label: '比例', format: { percent: true, decimals: 1 } }, { name: 'stock', type: 'decimal', label: '库存', format: { unit: '万', decimals: 2 } },
  { name: 'due', type: 'date', label: '到期' }, { name: 'seen', type: 'datetime', label: '看过' }, { name: 'urgent', type: 'boolean', label: '加急' },
  { name: 'memo', type: 'text', label: '备注', required: true }, { name: 'story', type: 'text', label: '说明' },
];
// 新的在上面：别人追加一行，正在改的那一行就往下挪一格
const query = { dataset: 'orders', sort: [{ col: 'id', dir: 'desc' }] };
const labels = { state: { open: { text: '未完成', tone: 'warning' }, done: { text: '已完成', tone: 'success' } } };
const table = (over) => ({ type: 'table', span: 12, page_size: 10, query, value_labels: labels, ...over });
const view = { title: '合成改格', views: [{ key: 'all', title: '全部', blocks: [
  { type: 'stat', title: '数量合计', value: 'total', query: { dataset: 'orders', measures: [{ fn: 'sum', col: 'qty', as: 'total' }] } },
  table({ title: '能改的', columns: COLUMNS.map((c) => c.name), editable: COLUMNS.slice(2).map((c) => c.name) }),
  table({ title: '只看的', columns: ['id', 'item', 'qty'] }),
] }] };

let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  await me('GET', '/api/auth/viewer');
  const g = await admin('POST', '/api/grants', { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：改格' });
  for (const step of ['submit', 'approve']) await admin('POST', `/api/grants/${g.grant.id}/${step}`, {});
  const card = await admin('POST', '/api/workbenches', { name: '合成改格台', url: 'http://127.0.0.1:9/', type: 'web', description: '合成' });
  const B = '/api/bench-views/cells';
  await me('POST', '/api/bench-views', { slug: 'cells', title: '合成改格台' });
  await me('PUT', `${B}/workbench`, { workbench_id: card.id });
  await me('PUT', `${B}/datasets/orders`, { title: '合成订单', key: ['id'], columns: COLUMNS });
  await me('PUT', `${B}/datasets/other`, { title: '别的数据', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }] });
  await me('POST', `${B}/datasets/orders/rows?op=append`, Array.from({ length: 24 }, (_, i) => ({ id: i + 1, item: `合成货品 ${i + 1}`, state: 'open', qty: i + 1, price: 10 + i / 4, rate: 0.125, stock: 12000, due: '2026-12-20', seen: '2026-12-20T02:00:00.000Z', urgent: false, memo: `备注 ${i + 1}`, story: i === 20 ? '第一行\n第二行' : '一行说明' })));
  await me('PUT', `${B}/view`, { doc: view, base: 0, note: '首版' });
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, card: card.id, session: SESSIONS.alpha }));
  const py = spawn(pythonBin(), ['scripts/bench-cell-edit-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
