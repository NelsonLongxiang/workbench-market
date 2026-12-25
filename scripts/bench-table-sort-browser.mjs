#!/usr/bin/env node
/** 数据视图的表格点表头排序、在表里找、换筛选回第一页、一页画几行、搜索筛选点开就能选：真实后端 → 浏览器，见 scripts/bench-table-sort-browser.py。
 *  起一个全新的合成实例，经接口建一个真的台（数据集、视图、行）；页面上排出来的次序和从接口读回的行自己排的比，不截业务接口。
 *  需先 pnpm --filter web build。 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.'), TMP = resolve(`tmp/bench-table-sort-browser-${Date.now().toString(36)}-${process.pid}`), ADMIN_TOKEN = 'synthetic-table-sort-admin';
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
  { name: 'id', type: 'integer', label: '编号' }, { name: 'state', type: 'text', label: '状态' }, { name: 'item', type: 'text', label: '设备' }, { name: 'area', type: 'text', label: '区域' },
  { name: 'day', type: 'date', label: '计划日期' }, { name: 'times', type: 'integer', label: '本月应巡检次数' }, { name: 'cost', type: 'decimal', label: '费用（元）', format: { decimals: 2 } },
  { name: 'rate', type: 'text', label: '完成率' }, { name: 'late', type: 'boolean', label: '是否超期' }, { name: 'photo', type: 'image', label: '照片' }, { name: 'memo', type: 'text', label: '备注' },
  { name: 'at', type: 'datetime', label: '巡检时刻' }, // 只在另一份视图里显示
];
// 颜色的次序故意和代号的字母序、说法的拼音、取值在数据里出现的先后都不一样；hold 没配说法
const labels = { state: { a_done: { text: '按时完成', tone: 'success' }, doing: '巡检中', late: { text: '已超期', tone: 'danger' }, wait: '待安排' } };
const query = { dataset: 'checks', filter: [{ col: 'area', op: '=', value: '$area' }], sort: [{ col: 'id' }] };
const seek = () => ({ dataset: 'checks', filter: [{ col: 'item', op: 'contains', value: '$item' }, { col: 'state', op: '=', value: '$state' }, { col: 'day', op: '=', value: '$day' }], sort: [{ col: 'id' }] });
const table = (over) => ({ type: 'table', span: 12, page_size: 5, query, value_labels: labels, ...over });
const view = { title: '合成巡检台', views: [
  { key: 'month', title: '本月巡检', blocks: [
    { type: 'filter-bar', fields: [{ name: 'area', kind: 'select', label: '区域', options: ['东区', '西区'] }] },
    table({ title: '巡检明细', columns: COLUMNS.map((c) => c.name).filter((n) => n !== 'at'), editable: ['times', 'memo'] }),
    table({ title: '前 12 条', page_size: 20, query: { ...query, limit: 12 }, columns: ['id', 'state', 'item', 'times', 'cost'] }),
    table({ title: '只有一条', query: { dataset: 'checks', filter: [{ col: 'id', op: '=', value: 1 }] }, columns: ['id', 'item'] }),
    { type: 'records', title: '巡检卡片', query, title_col: 'item', page_size: 5 },
  ] },
  { key: 'other', title: '另一份', blocks: [ // 块数一样多（页面的框架不变）、表格在同样的位置上：不清掉的话，排法就会带过来
    { type: 'filter-bar', fields: [{ name: 'area', kind: 'select', label: '区域', options: ['东区', '西区'] }] },
    table({ title: '同样的列', columns: ['id', 'item', 'cost'] }),
    table({ title: '其二', query: { dataset: 'checks', sort: query.sort, limit: 12 }, columns: ['id', 'item'] }),
    table({ title: '其三', span: 6, columns: ['id', 'at'] }), table({ title: '其四：标题很长的一张表，只占半行宽也要看得全，搜索框和导出按钮让到下一行', span: 6, columns: ['id', 'item'] }),
  ] },
  { key: 'long', title: '长表', blocks: [ // 视图里写着一页 200 行、50 张的；三个搜索筛选：包含、等于带说法、只管一张没显示全的表
    { type: 'filter-bar', fields: [{ name: 'item', kind: 'search', label: '设备' }, { name: 'state', kind: 'search', label: '状态' }, { name: 'area', kind: 'search', label: '区域' }, { name: 'day', kind: 'date', label: '计划日期' }] },
    table({ title: '全部设备', page_size: 200, query: seek(), columns: ['id', 'state', 'item', 'area', 'day'] }),
    table({ title: '三十一条', page_size: 200, query: { dataset: 'checks', sort: query.sort, limit: 31 }, columns: ['id', 'item'] }),
    { type: 'records', title: '设备卡片', query: seek(), title_col: 'item', page_size: 50 },
    table({ title: '前 4 条', query: { dataset: 'checks', filter: [{ col: 'area', op: '=', value: '$area' }], sort: query.sort, limit: 4 }, columns: ['id', 'area'] }),
  ] },
] };
const states = ['a_done', 'hold', 'wait', 'doing', 'late'], names = ['水泵', '风机', '空压机', '电梯'];
const rows = Array.from({ length: 36 }, (_, i) => ({
  id: i + 1, state: i === 20 ? null : states[(i * 7) % 5], item: `${names[(i * 5) % 4]} ${(i * 11) % 36 + 1} 号`, area: i % 2 ? '西区' : '东区', day: i === 7 ? null : `2026-12-${String((i * 13) % 28 + 1).padStart(2, '0')}`,
  times: (i * 17) % 37, cost: i === 5 ? null : Math.round(((i * 7919) % 5000) * 100 + (i * 37) % 100) / 100, rate: i % 9 === 4 ? '' : `${(i * 29) % 101}%`, late: i % 5 === 2, photo: null, memo: `第 ${i + 1} 次`, at: new Date(Date.UTC(2026, 10, 1 + i, 20, 30)).toISOString(),
}));

let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  await me('GET', '/api/auth/viewer');
  const g = await admin('POST', '/api/grants', { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：表头排序' });
  for (const step of ['submit', 'approve']) await admin('POST', `/api/grants/${g.grant.id}/${step}`, {});
  const card = await admin('POST', '/api/workbenches', { name: '合成巡检台', url: 'http://127.0.0.1:9/', type: 'web', description: '合成' });
  const B = '/api/bench-views/checks';
  await me('POST', '/api/bench-views', { slug: 'checks', title: '合成巡检台' });
  await me('PUT', `${B}/workbench`, { workbench_id: card.id });
  await me('PUT', `${B}/datasets/checks`, { title: '合成巡检', key: ['id'], columns: COLUMNS });
  await me('POST', `${B}/datasets/checks/rows?op=append`, rows);
  await me('PUT', `${B}/view`, { doc: view, base: 0, note: '首版' });
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, card: card.id, session: SESSIONS.alpha }));
  const py = spawn(pythonBin(), ['scripts/bench-table-sort-browser.py', cfg], { stdio: 'inherit' });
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
