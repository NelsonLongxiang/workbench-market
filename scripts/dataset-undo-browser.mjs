#!/usr/bin/env node
/**
 * #1456 第三片：数据集页「最近写入」与「撤销本批」：真实后端 → 浏览器闭环（起隔离实例，业务面不 page.route）。
 *   准备：管理层 alpha（范围「全部」）、管理层 beta（范围「全部」，另一人）；一个台，数据集 undo_ds（主键 id）；
 *         beta 先追加一行（别人的批次），alpha 再追加三行（自己的批次）。
 *   浏览器（scripts/dataset-undo-browser.py）：清单只列这个集、新的在前；别人的批次没按钮；没理由不能确认；点「算了」零次 POST；
 *         填理由确认只发一次 POST …/undo；清单刷新、撤过的标已撤销、撤销批次自己不可撤。
 *   回到这里：经接口核对数据回退、读接口的 can_undo、台账理由。
 * 身份用合成的（identity-fake-provider）。隔离目录 tmp/dataset-undo-ui-*，跑完清掉。需先 pnpm --filter web build。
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
const TMP = resolve('tmp/dataset-undo-ui-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const { SESSIONS } = await import('./identity-fake-provider.mjs');
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN: '{{SECRET_6bw7dqzk}}', REDIS_URL: '', MCP_GATEWAY: 'on', WM_CONTROL_PORT: '0',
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
  const mgr = { headers: same, session: SESSIONS.alpha }, asBeta = { headers: same, session: SESSIONS.beta };
  for (const s of [SESSIONS.alpha, SESSIONS.beta]) await call('GET', '/api/auth/viewer', { session: s });
  const grants = [];
  for (const principal of ['user:alpha']) {
    const g = await call('POST', '/api/grants', { body: { principal, role: 'management', scope: '*', reason: '合成：#1456 第三片页面' } });
    await call('POST', `/api/grants/${g.json?.grant?.id}/submit`); grants.push((await call('POST', `/api/grants/${g.json?.grant?.id}/approve`)).status);
  }
  // 部门已清退：台绑领域。beta 要的是「领域里能读写、不是台管理员」的普通写入者：area-member 覆盖台的拍板动作（含 mcp-decide，就成了台管理员），
  // 所以用组织角色 dept-member（只读、写）带领域范围 area:sales，直接写库造（scripts/lib/area-seed.mjs）
  const seed = areaSeed(join(TMP, 'data', 'workbench-market.db'));
  seed.area('sales', '合成销售');
  seed.grant('user:beta', 'dept-member', 'area:sales', { reason: '合成：撤销权限回归' });
  const card = await call('POST', '/api/workbenches', { body: { name: '合成·示例台', url: 'http://127.0.0.1:9/', type: 'web', description: '用途·按批次撤销示例台' } });
  if (card.status !== 201 || !Number.isInteger(card.json?.id)) throw new Error('synthetic card setup failed');
  const reg = await call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '合成·示例台', department: 'sales', workbench_id: card.json.id } });
  const def = await call('PUT', '/api/bench-views/demo/datasets/undo_ds', { ...mgr, body: { title: '可撤写入', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'v', type: 'text', label: '值' }] } });
  // 另一个数据集：整份替换时点名清空了一列（名字排在后面，不改默认选中的那一个；先写，不占下面几批的号）
  const day = (sku) => JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ id: i, ...(sku ? { sku: `S${i}` } : {}) })));
  await call('PUT', '/api/bench-views/demo/datasets/zz_daily', { ...mgr, body: { title: '每日整份', key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'sku', type: 'text' }] } });
  const swaps = []; for (const [body, more] of [[day(true), '&note=' + encodeURIComponent('第一天，从合成来源取的')], [day(false), ''], [day(false), '&empty_columns=sku&note=' + encodeURIComponent('第二天')]]) swaps.push(await call('POST', `/api/bench-views/demo/datasets/zz_daily/rows?op=replace${more}`, { ...asBeta, raw: body }));
  check(swaps.map((x) => x.status).join() === '200,409,200' && swaps[1].json?.message?.includes('sku（现在 6 行有值）'), '（准备）整份替换漏带了一列：不换、说清是哪一列；点了名才换', swaps.map((x) => x.text.slice(0, 200)));
  // beta 先写一行（对 alpha 是别人的批次），alpha 再写三行（自己的批次，页面撤这一批）
  const byOther = await call('POST', '/api/bench-views/demo/datasets/undo_ds/rows?op=append', { ...mgr, raw: JSON.stringify([{ id: 9, v: '别人的' }]) });
  const byMine = await call('POST', '/api/bench-views/demo/datasets/undo_ds/rows?op=append', { ...asBeta, raw: JSON.stringify([{ id: 1, v: '甲' }, { id: 2, v: '乙' }, { id: 3, v: '丙' }]) });
  check(grants.every((s) => s === 200) && reg.status === 201 && def.status === 200 && byOther.status === 200 && byMine.status === 200 && byOther.json?.write_id && byMine.json?.write_id,
    '（准备）管理层与领域里的普通写入者、台、数据集 undo_ds、别人的一行一批、自己的三行一批', { grants, reg: reg.status, def: def.status, byOther: byOther.status, byMine: byMine.status });
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, bench: 'demo', session_alpha: SESSIONS.alpha, session_member: SESSIONS.beta, actor_member: 'user:beta', write_seed: byMine.json.write_id, write_mine: byMine.json.write_id, write_other: byOther.json.write_id, row_other: 9, shots: process.env.DATASET_SHOTS ?? '' }));
  const py = spawn(pythonBin(), ['scripts/dataset-undo-browser.py', cfg], { stdio: 'inherit' });
  const pyCode = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  // .py 崩了（非 0 退出）也算失败，不能只看它自己的计数
  code = pyCode === 0 && fail === 0 ? 0 : 1;
} catch (e) {
  console.error('中途抛错：', e?.stack ?? e); if (serverErr) console.error(serverErr.slice(-600));
} finally {
  server.kill();
  await new Promise((x) => server.on('exit', x));
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`dataset-undo-browser.mjs: ${ok} passed / ${fail} failed`);
process.exit(code);
