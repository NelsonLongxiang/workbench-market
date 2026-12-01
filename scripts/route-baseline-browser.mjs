#!/usr/bin/env node
/** #1108 S1 全路由基线：起一个全新的合成实例，管理员身份逐条打开网页的全部路由，记下每条路由的「指纹」，和录下的基线逐条比。
 *  指纹 = 最终路径、页面标题、主标题、页面上 data-testid 的集合、有没有未捕获的脚本错误。截图只作附件（ROUTE_BASELINE_SHOTS=<目录>），不比像素。
 *  用途：外壳改造（换成 Cordis 客户端等）前后跑同一份，证明页面零差异。
 *  另核 web/src/App.tsx 里登记的路由和基线清单一致：增删路由要同步改 scripts/route-baseline.json（--record 重录）。
 *  用法：node scripts/route-baseline-browser.mjs [--record]；需先 pnpm --filter web build。 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve('.');
const BASELINE = join(ROOT, 'scripts/route-baseline.json');
const RECORD = process.argv.includes('--record');

/** App.tsx 里登记的路由（静态的 <Route path="...">）；通配的 * 和只在开发时有的演示页不算 */
export function appRoutes(src) {
  const out = new Set();
  for (const m of src.matchAll(/<Route\s+path="([^"]+)"/g)) if (m[1] !== '*' && !m[1].startsWith('/dev/')) out.add(m[1]);
  return [...out].sort();
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const declared = appRoutes(readFileSync(join(ROOT, 'web/src/App.tsx'), 'utf8'));
const listed = [...new Set(baseline.routes.map((r) => r.route).filter((r) => r !== '*'))].sort();
const missing = declared.filter((r) => !listed.includes(r)), extra = listed.filter((r) => !declared.includes(r));
if (missing.length || extra.length) {
  console.error('App.tsx 的路由和基线清单对不上（改了路由就同步改 scripts/route-baseline.json）：', JSON.stringify({ 基线里缺: missing, 基线里多: extra }));
  process.exit(1);
}
if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }

const TMP = resolve('tmp/route-baseline-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = 'synthetic-route-baseline-admin';
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
  IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  // 一张合成卡片：/market/wb/:id、/use/:id 有对象可开（地址指向不通的回环端口，不真的去取）
  const r = await fetch(base + '/api/workbenches', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': ADMIN_TOKEN, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ name: '合成·基线卡片', url: 'http://127.0.0.1:9/', type: 'web' }) });
  if (!r.ok) throw new Error(`seed workbench → ${r.status} ${await r.text()}`);
  const card = String((await r.json()).id);
  const out = join(TMP, 'actual.json');
  const cfg = join(TMP, 'config.json');
  writeFileSync(cfg, JSON.stringify({ base, card, admin_token: ADMIN_TOKEN, routes: baseline.routes, out, shots: process.env.ROUTE_BASELINE_SHOTS || '' }));
  const py = spawn(pythonBin(), ['scripts/route-baseline-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  if (code === 0) {
    const actual = JSON.parse(readFileSync(out, 'utf8'));
    if (RECORD) {
      writeFileSync(BASELINE, JSON.stringify({ ...baseline, routes: actual }, null, 2) + '\n');
      console.log(`已重录 ${actual.length} 条路由的基线：scripts/route-baseline.json`);
    } else {
      let bad = 0;
      for (const want of baseline.routes) {
        const got = actual.find((a) => a.url === want.url);
        const keys = ['path', 'title', 'heading', 'testids', 'errors'];
        const diff = keys.filter((k) => JSON.stringify(got?.[k]) !== JSON.stringify(want[k]));
        if (diff.length) { bad++; console.log(`  ✗ ${want.url}：${diff.map((k) => `${k} 录的 ${JSON.stringify(want[k])} 现在 ${JSON.stringify(got?.[k])}`).join('；')}`); }
        else console.log(`  ✓ ${want.url}`);
      }
      console.log(`\nroute-baseline-browser: ${baseline.routes.length - bad} 过 / ${bad} 败`);
      code = bad ? 1 : 0;
    }
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
