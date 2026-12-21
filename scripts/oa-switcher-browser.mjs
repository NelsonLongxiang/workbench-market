#!/usr/bin/env node
/**
 * OA 共享切换器在浏览器里（scripts/oa-switcher-browser.py 逐条核）：侧栏品牌行的挂载点、挂载点出现后才插进来的公共端脚本、
 * 换布局再回来时重挂、1093×614 下不横向溢出；没接 OA 时挂载点空着、不占地方、控制台没有报错。
 *
 * 公共端是本机的合成替身：脚本和真的一样只在加载时找一次挂载点（找不到就不挂），同源取 /oa-apps.json，往挂载点整块写 innerHTML。
 * 先后起两个隔离实例：一次不设 OA_APPS_REGISTRY_URL，一次设成替身。需先 pnpm --filter web build（服务端托管 web/dist）。
 *
 *   node scripts/oa-switcher-browser.mjs
 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.');
const TMP = resolve('tmp/oa-switcher-browser-' + Date.now().toString(36));
const { SESSIONS } = await import('./identity-fake-provider.mjs');

// ---- 合成的集中公共端（照真实脚本的启动方式：DOMContentLoaded 之后找一次挂载点） ----
const REGISTRY = { apps: [
  { id: 'workbench-market', name: '合成工作台市场', shortName: '市场', baseUrl: 'https://market.synthetic.invalid/', groups: [{ title: '工作', items: [{ id: 'home', name: '全景', path: '/' }] }] },
  { id: 'synthetic-oa', name: '合成办公', shortName: '办公', baseUrl: 'https://oa.synthetic.invalid/', groups: [] },
] };
const SWITCHER_JS = `(function(){
  function boot(){
    var mounts=document.querySelectorAll('[data-oa-switcher]');
    if(!mounts.length) return;
    fetch('/oa-apps.json',{credentials:'same-origin',cache:'no-store'}).then(function(r){return r.json();}).then(function(c){
      mounts.forEach(function(m){
        var cur=m.getAttribute('data-oa-current');
        m.innerHTML='<button type="button" class="oa-switcher-button" data-oa-synthetic="1">切换应用</button><ul class="oa-switcher-list">'+
          c.apps.map(function(a){return '<li data-app="'+a.id+'"'+(a.id===cur?' data-current="1"':'')+'>'+a.name+'</li>';}).join('')+'</ul>';
      });
      window.__oaBoots=(window.__oaBoots||0)+1;
    });
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',boot); else boot();
})();`;
// 照公共端真实样式的形状：挂载点 display:block，按钮 width:100%、内边距 5px 9px、1px 边框、content-box（真实的按钮是 <summary>，默认 content-box；
//   这里用的 <button> 浏览器默认是 border-box，所以明写），
// 由图标、文字、下拉箭头撑起约 130px（12-21 线上量到的宽度）
const SWITCHER_CSS = '.oa-switcher-mount{display:block;min-width:0}.oa-switcher-button{display:flex;align-items:center;gap:6px;box-sizing:content-box;width:100%;min-width:130px;min-height:32px;padding:5px 9px;border:1px solid #e3e8f1;font-size:12px}.oa-switcher-list{display:none}';
const upstream = createServer((req, res) => {
  const path = String(req.url).split('?')[0];
  const body = { '/oa-apps.json': JSON.stringify(REGISTRY), '/oa-switcher.js': SWITCHER_JS, '/oa-switcher.css': SWITCHER_CSS }[path];
  if (body === undefined) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': 'text/plain' }).end(body);
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const UP = `http://127.0.0.1:${upstream.address().port}`;

async function phase(name, extraEnv) {
  const PORT = await freePort();
  const data = join(TMP, name);
  mkdirSync(data, { recursive: true });
  const env = { ...process.env, MCP_GATEWAY: 'off', NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: data, YGL_HOME: join(data, 'home'), REDIS_URL: '', ...extraEnv };
  for (const k of ['OA_APPS_REGISTRY_URL', 'MARKET_ALIAS_URLS', 'WM_EXTENSIONS_DIR']) if (!(k in extraEnv)) delete env[k];
  const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'pipe', 'pipe'], env, cwd: ROOT });
  let log = '';
  server.stdout.on('data', (d) => { log += String(d); }); server.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${PORT}`;
  try {
    let ok = false;
    for (let i = 0; i < 200 && !ok && server.exitCode === null; i++) {
      try { ok = (await fetch(base + '/api/health')).ok; } catch { /* 还没起来 */ }
      if (!ok) await new Promise((r) => setTimeout(r, 200));
    }
    if (!ok) throw new Error(`实例没起来：${log.trim().split('\n').slice(-5).join(' | ')}`);
    const cfg = join(TMP, `${name}.json`);
    writeFileSync(cfg, JSON.stringify({ base, phase: name, session: SESSIONS.alpha }));
    const py = spawn(pythonBin(), ['scripts/oa-switcher-browser.py', cfg], { stdio: 'inherit' });
    return await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    if (server.exitCode === null) server.kill('SIGKILL');
  }
}

let code = 1;
try {
  mkdirSync(TMP, { recursive: true });
  code = (await phase('off', {})) || (await phase('on', { OA_APPS_REGISTRY_URL: `${UP}/oa-apps.json` }));
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  await new Promise((r) => upstream.close(r));
  rmSync(TMP, { recursive: true, force: true });
}
process.exit(code ? 1 : 0);
