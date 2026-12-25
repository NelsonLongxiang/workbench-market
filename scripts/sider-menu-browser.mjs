#!/usr/bin/env node
/** 新外壳（#571：侧栏主入口、角标、我的驾驶舱、设置 / 管理、用户卡）+ 页面骨架（顶栏）+ #319 列表规则 + #320 驾驶舱旧布局浏览器回归（Python Playwright/Chromium，CI browser-shell job）。
 *  #320（dashboard-browser.py）：驾驶舱旧布局读时吸附不丢卡不回写（原来的总览那一半随 /overview 删了）。
 *  #319（list-rules-browser.py）：统一待办 ProTable 全部可读且 ID 不重复、状态最左/操作最右、直接操作 ≤2、相对时间、数字右对齐。
 *  #317（page-skeleton-browser.py）：10 个页面都有 PageContainer、标题 = 菜单名、面包屑 = 分组 / 页面、右上至多 1 个 primary；驾驶舱详情带详情名。
 *  #316（sider-menu-browser.py）：
 *  旧路由照开 · 业务面四组按序且无管理组 · 日常组默认展开 · 侧栏文字对比度 ≥4.5 · 每页专属图标 ·
 *  控制面无口令无管理组、输口令后管理组出现且默认折叠、点开可跳转。
 *  需先 pnpm --filter web build（服务端托管 web/dist）。全新 DATA_DIR + 随机回环端口；合成口令。
 *  后面跟词就只跑名字里带这几个词的：node scripts/sider-menu-browser.mjs market access */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const TMP = resolve(`tmp/sider-menu-browser-${Date.now().toString(36)}-${process.pid}`); // 带进程号：几组同时起也不撞
mkdirSync(join(TMP, 'data'), { recursive: true });
const gh = await startFakeGithub(); // 来源收敛（属主 2026-11-02）：SOP 台只从 GitHub main 同步，测试用本机替身
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, MCP_GATEWAY: 'off', NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN: 'synthetic-menu-admin', WM_GITHUB_API: gh.api };
for (const k of ['WM_ODOO_URL', 'WM_EXTENSIONS_DIR', 'WM_ODOO_ORIGINS', 'WM_CONTROL_PORT']) delete env[k]; // 控制面用缺省 PORT+1
env.WM_CONTROL_PORT = String(PORT + 1); // 控制面缺省已不开；本测试显式开一个，覆盖业务面与控制面两种页面
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  const r = await fetch(base + '/api/cockpits', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': env.ADMIN_TOKEN }, body: JSON.stringify({ name: '合成驾驶舱', panels: [] }) });
  if (!r.ok) throw new Error(`seed cockpit → ${r.status}`);
  const cockpit = (await r.json()).id;
  // #319：25 条进行中 run → 统一待办 25 条 market 任务（超过一页 20 条）；再登记一个工作台
  const adm = (method, path, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-admin-token': env.ADMIN_TOKEN }, body: JSON.stringify(body) }).then(async (x) => { if (!x.ok) throw new Error(`${method} ${path} → ${x.status} ${await x.text()}`); return x.json(); });
  const pub = await ghPublish(base, gh, { slug: 'list-sop', kind: 'sop', title: '列表合成 SOP', changelog: 'x', files: [{ path: 'sop.yaml', content: 'title: 列表合成 SOP\nsteps:\n  - key: a\n    title: A\n' }] }, { 'x-admin-token': env.ADMIN_TOKEN });
  if (!pub.ok) throw new Error(`sync list-sop → ${pub.status} ${await pub.text()}`);
  await adm('POST', '/api/sops/list-sop/publish', {});
  for (let i = 0; i < 25; i++) await adm('POST', '/api/sop/runs', { slug: 'list-sop', started_by: `合成-${i}` });
  const wbA = await adm('POST', '/api/workbenches', { name: '列表合成台', url: base + '/api/health', type: 'web', category: '合成', description: '用途·侧栏菜单合成台' });
  const wbB = await adm('POST', '/api/workbenches', { name: '列表合成台二', url: base + '/api/health?b=1', type: 'web', category: '合成', description: '用途·侧栏菜单合成台二' });
  await adm('POST', '/api/check-all', {});
  // #320：存一个旧宽度（5 / 7）的驾驶舱，验证读时吸附到 3/4/6/12、不丢卡、不回写
  const legacy = await adm('POST', '/api/cockpits', { name: '旧布局舱', panels: [{ i: 'wb-a', workbenchId: wbA.id, x: 0, y: 0, w: 5, h: 8 }, { i: 'wb-b', workbenchId: wbB.id, x: 5, y: 0, w: 7, h: 8 }, { i: 'tasks', workbenchId: 0, kind: 'tasks', x: 0, y: 8, w: 4, h: 10 }] });
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, control: `http://127.0.0.1:${PORT + 1}`, token: env.ADMIN_TOKEN, db: join(env.DATA_DIR, 'workbench-market.db'), node: process.execPath, cockpit, cockpit_name: '合成驾驶舱', min_tasks: 25, legacy_cockpit: legacy.id }));
  code = 0;
  // 一行一个脚本：各个 PR 各加各的行，git 能自动合（原来写在一行里，谁后合谁冲突）
  const only = process.argv.slice(2), scripts = [
    'scripts/sider-menu-browser.py',
    'scripts/page-skeleton-browser.py',
    'scripts/list-rules-browser.py',
    'scripts/dashboard-browser.py',
    'scripts/market-browser.py',
    'scripts/recent-browser.py',
    'scripts/knowledge-browser.py',
    'scripts/remember-browser.py',
    'scripts/access-browser.py',
    'scripts/team-browser.py',
    'scripts/areas-browser.py',
    'scripts/cockpit-attention-browser.py',
    'scripts/attention-one-browser.py',
    'scripts/cockpit-embed-browser.py',
    'scripts/seat-name-browser.py',
    'scripts/work-items-views-browser.py',
    'scripts/market-detail-browser.py',
    'scripts/work-item-extras-browser.py',
    'scripts/shell-interaction-browser.py',
    'scripts/page-crash-browser.py',
    'scripts/admin-pages-browser.py',
    'scripts/theme-browser.py',
  ].filter((s) => !only.length || only.some((w) => s.includes(w)));
  if (!scripts.length) throw new Error(`没有名字里带「${only.join('、')}」的脚本`);
  for (const script of scripts) {
    const py = spawn(pythonBin(), [script, cfg], { stdio: 'inherit' });
    code |= await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill(); await gh.close();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
