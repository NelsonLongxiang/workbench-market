#!/usr/bin/env node
/** #1108 U3b：外壳启动自检的浏览器回归（Python Playwright/Chromium）。
 *  断言：真实构建下自检通过、由 Cordis 根接手首屏宿主，接手时页面一点不动；没有 crypto.subtle 时照样通过；
 *  清单不符或资产被换过时留在原外壳、页面照常用、控制台报一次、设置页看得到本机累计次数。
 *  需先 pnpm --filter web build。全新 DATA_DIR + 随机回环端口；合成口令。 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startFakeGithub } from './github-fixture.mjs';
import { ROUTE_GROUPS } from '../web/src/cordis-shell/route-groups.ts';
import { BUILT_IN_ROUTE_MANIFEST } from '../web/src/cordis-shell/route-manifest.ts';

// 分组接手的页面逐条深链打开：带参数的用不存在的对象
const grouped = ROUTE_GROUPS.flatMap((group) => group.pluginIds.map((id) => BUILT_IN_ROUTE_MANIFEST.find((e) => e.pluginId === id)))
  // 开发页不在生产构建里、兜底是 `*`，都没有可直接打开的地址；兜底另核
  .filter((entry) => !entry.devOnly && !entry.fallback).map((entry) => {
  const path = entry.path.replace(/\/:[A-Za-z]+\?$/, '').replace(/:[A-Za-z]+/g, 'synthetic-missing');
  return [path, entry.layout === 'shell' ? 1 : 0];
});

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const TMP = resolve('tmp/shell-selfcheck-browser-' + Date.now().toString(36));
for (const d of ['data', 'home']) mkdirSync(join(TMP, d), { recursive: true });
const gh = await startFakeGithub();
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = 'synthetic-shell-selfcheck-admin';
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0', WM_GITHUB_API: gh.api };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS', 'WM_EXTENSIONS_DIR']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, token: ADMIN_TOKEN, grouped }));
  const py = spawn(pythonBin(), ['scripts/shell-selfcheck-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill(); await gh.close();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
