#!/usr/bin/env node
/** #1108 E3 第 11 组：带构建期扩展的生产构建在浏览器里的验收（Python Playwright/Chromium）。
 *  扩展是合成夹具 scripts/fixtures/web-extensions/；构建写进临时目录，浏览器侧按请求拦截喂这份产物，web/dist 不动。
 *  断言：自检通过、扩展页深链可开、和内置页同名时按现在的先后规则、全景页特例照旧嵌在内置页里、内置页照常。
 *  全新 DATA_DIR + 随机回环端口；假身份与合成口令；用完即删。 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';

const TMP = resolve('tmp/shell-extensions-browser-' + Date.now().toString(36));
const dist = join(TMP, 'dist');
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
let code = 1, server = null, serverErr = '';
try {
  const built = spawnSync('pnpm', ['--filter', 'web', 'exec', 'vite', 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn'],
    { env: { ...process.env, WM_EXTENSIONS_DIR: resolve('scripts/fixtures/web-extensions') }, encoding: 'utf8', shell: process.platform === 'win32' });
  if (built.status !== 0 || !existsSync(join(dist, 'index.html'))) throw new Error('带夹具的构建失败：\n' + (built.stdout + built.stderr).slice(-3000));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const token = 'synthetic-shell-extensions-admin';
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(port), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN: token,
    REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0', IDENTITY_SEAM_ROOT: resolve('.') };
  for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS', 'WM_EXTENSIONS_DIR']) delete env[k];
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(resolve('scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'],
    { stdio: ['ignore', 'ignore', 'pipe'], env });
  server.stderr.on('data', (c) => (serverErr += c));
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* 还没起来 */ } if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, token, dist }));
  const py = spawn(pythonBin(), ['scripts/shell-extensions-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((ok, bad) => { py.on('error', bad); py.on('exit', ok); });
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server?.kill();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
