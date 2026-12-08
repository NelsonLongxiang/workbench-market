#!/usr/bin/env node
/** #1108 U4：整包回退演练（Python Playwright/Chromium）。设计 docs/cordis-client-shell-step1.md §6。
 *
 *  两棵构建好的树（上一组完整产物、本次产物）用同一个端口和数据目录轮换起服务，模拟原部署流程的整包回退与再前进；
 *  同一个浏览器标签页跨过两次切换。核深链、静态资产、身份和代表性页面。
 *
 *  用法：node scripts/shell-rollback-drill.mjs --old-root <回退到的那棵树> [--new-root <本次的树，默认当前>]
 *  两棵树都要装好依赖并构建过 web。回退目标必须是换外壳前的树（没有 web/src/cordis-shell），否则直接失败：
 *  两边是同一套外壳时这次演练量不出任何东西。全新 DATA_DIR + 随机回环端口；假身份与合成口令；用完即删。 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';

const flag = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const oldRoot = flag('--old-root');
if (!oldRoot) { console.error('要给 --old-root（回退到的那棵树）'); process.exit(2); }
const roots = { old: resolve(oldRoot), new: resolve(flag('--new-root') ?? '.') };
for (const root of Object.values(roots)) {
  if (!existsSync(join(root, 'web/dist/index.html'))) { console.error('缺 ' + join(root, 'web/dist') + '：先在那棵树里构建 web'); process.exit(2); }
}

if (existsSync(join(roots.old, 'web/src/cordis-shell'))) {
  console.error('回退目标带着外壳（有 web/src/cordis-shell）：要给换外壳前的树');
  process.exit(2);
}

const TMP = resolve('tmp/shell-rollback-drill-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const port = await freePort();
const token = 'synthetic-rollback-drill-admin';
const env = { ...process.env, NODE_ENV: 'test', PORT: String(port), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN: token,
  REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0', WM_EXTENSIONS_DIR: join(TMP, 'ext') };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
const servers = Object.fromEntries(Object.entries(roots).map(([name, root]) => [name, {
  cwd: root,
  argv: [process.execPath, '--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'],
  env: { ...env, IDENTITY_SEAM_ROOT: root },
}]));
const cfg = join(TMP, 'drill.json');
writeFileSync(cfg, JSON.stringify({ base: `http://127.0.0.1:${port}`, token, servers, log: join(TMP, 'server.log') }));
let code = 1;
try {
  const py = spawn(pythonBin(), [resolve(import.meta.dirname, 'shell-rollback-drill.py'), cfg], { stdio: 'inherit' });
  code = await new Promise((ok, bad) => { py.on('error', bad); py.on('exit', ok); });
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
