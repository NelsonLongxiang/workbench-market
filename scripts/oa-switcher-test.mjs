#!/usr/bin/env node
// ci-suite: identity
/**
 * OA 共享切换器接入（属主 2026-12-21 贴来《其他节点 OA 接入共享切换器与应用中心说明》）：6 条同源只读代理，和经入口网关访问的别名地址。
 * 隔离实例（NODE_ENV=test，假的登录提供方），一个本机的假公共端（合成内容，记下收到的每个请求）。
 *
 * 一、没接 OA、没配别名的实例
 *   P1 样式、脚本回 200 的说明注释（off），注册表、应用中心回 404（off）；都 no-store、nosniff；P1b 页面上没有 wm-oa-switcher 标记
 *   A0 别名没配：Origin、Host 都是那个别名的请求照样当跨站（403）
 * 二、配了 OA_APPS_REGISTRY_URL 和 MARKET_ALIAS_URLS 的实例
 *   P1c 业务面的页面注入 <meta name="wm-oa-switcher" content="on">，管理端口的不注入
 *   P0 公共端出错时第一次取：应用中心脚本 502（error），样式回 200 的说明注释（error）
 *   P2 6 条路径各对到公共端的对应路径（/app-center → /oa-app-center.html），内容原样，内容类型按路径定死（公共端给错的也不照搬），
 *      no-store、nosniff、X-OA-Upstream ok
 *   P3 转给公共端的请求不带本人的 Cookie、授权头，也不带查询串
 *   P4 30 秒内再取不再找公共端；P5 失败后 30 秒内直接回失败、不再去取
 *   A1 别名：Origin 和 Host 都正好是配置的别名，业务面算本站（旧代码 403，这里 200）
 *   A2 Host 是别名、Origin 是外站：403        A3 Origin 是别名、Host 不是：403
 *   A4 Origin 是别名的 http 写法：403         A5 管理端口上同样的别名请求：不算本站
 *   A6 启动自检有 market.alias.foreign-origin 一行（通过）
 * 二之二、登录门开着（WM_LOGIN_GATE=enforce）、接了 OA：OA 那边按匿名取这 6 条验收
 *   G1 6 条共享路径远程匿名取得到（200、ok），不发 Cookie（旧代码一律 401 login_required）
 *   G2 只放读：HEAD 200、POST 401      G3 挨着的路径（多一截、子路径）和别的接口匿名照样 401；大小写不同的是同一条路由，给同一份公开内容
 *   G4 挨着的页面路径匿名打开照样 302 去登录      G5 启动自检有 market.oa-switcher.near-miss-gated 一行（通过）
 * 三、配置写错拒绝启动：MARKET_ALIAS_URLS 写成 http、带路径；OA_APPS_REGISTRY_URL 不是 http(s)
 * 四、缓存策略（直接调 services/oa-switcher.ts，假时钟）：过了 30 秒先给旧的、后台重取；从没取到过时样式最多等一会儿
 *
 *   node scripts/oa-switcher-test.mjs
 */
import { createServer as createHttpServer, request } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `oa-switcher-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ALIAS = 'https://market-alias.example.test';
const ALIAS_HOST = 'market-alias.example.test';
const REMOTE = { 'x-forwarded-for': '192.0.2.91' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createNetServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

// ---- 假的集中公共端：合成内容；/oa-switcher.js 故意给错的内容类型，看本站是不是按路径定死 ----
const UPSTREAM = {
  '/oa-apps.json': ['application/json', '{"apps":[{"id":"workbench-market","name":"合成工作台市场"}]}'],
  '/oa-switcher.css': ['text/css', '.oa-switcher-mount{display:inline-block}'],
  '/oa-switcher.js': ['text/plain', 'window.__oaSynthetic=1;'],
  '/oa-app-center.html': ['text/html', '<!doctype html><title>合成应用中心</title>'],
  '/oa-app-center.js': ['text/javascript', 'window.__oaCenter=1;'],
};
const seen = [];
let failing = false;
const upstream = createHttpServer((req, res) => {
  seen.push({ url: req.url, headers: req.headers });
  const hit = UPSTREAM[req.url];
  if (failing || !hit) { res.writeHead(failing ? 500 : 404).end('no'); return; }
  res.writeHead(200, { 'content-type': hit[0] }).end(hit[1]);
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const UP = `http://127.0.0.1:${upstream.address().port}`;
const upCount = (path) => seen.filter((s) => s.url === path).length;

let child = null, port = 0, controlPort = 0;
async function start(extraEnv = {}) {
  port = await freePort();
  controlPort = extraEnv.WM_CONTROL_PORT ? Number(extraEnv.WM_CONTROL_PORT) : 0;
  const data = join(OUT, `data-${port}`), home = join(OUT, `home-${port}`);
  for (const d of [data, home]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT }, extraEnv);
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); }); child.stderr.on('data', (d) => { log += String(d); });
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    ready = (await call('GET', '/api/health').catch(() => ({ status: 0 }))).status === 200;
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`实例没起来：${log.trim().split('\n').slice(-5).join(' | ')}`);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 50 && child.exitCode === null; i++) await sleep(100);
  if (child.exitCode === null) child.kill('SIGKILL');
}
/** 用 node:http 发（Host 能自己定）；session 是假登录提供方的会话，像浏览器里登录的人 */
function call(method, path, { session, host, origin, headers = {}, toPort } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (host) h.host = host;
    if (origin) h.origin = origin;
    if (session) h.cookie = `session_id=${session}`;
    const req = request({ hostname: '127.0.0.1', port: toPort ?? port, method, path, headers: h, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.once('error', reject);
    req.end();
  });
}
/** 起一个配置写错的实例：应当很快退出、不留下来 */
async function refusesToStart(extraEnv) {
  const p = await freePort();
  const data = join(OUT, `bad-${p}`);
  mkdirSync(data, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: data, PORT: String(p), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', REDIS_URL: '', ...extraEnv };
  const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  c.stdout.on('data', (d) => { log += String(d); }); c.stderr.on('data', (d) => { log += String(d); });
  for (let i = 0; i < 300 && c.exitCode === null; i++) await sleep(100);
  const exited = c.exitCode !== null;
  if (!exited) c.kill('SIGKILL');
  return { exited, code: c.exitCode, log };
}
const asWorkItems = (opts) => call('GET', '/api/work-items', { ...opts, headers: { ...REMOTE, ...(opts.headers ?? {}) } });
const hdr = (r) => ({ cc: r.headers['cache-control'], nosniff: r.headers['x-content-type-options'], up: r.headers['x-oa-upstream'], type: r.headers['content-type'] });

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
// 页面壳：P1b、P1c 读业务面和管理端口的 index.html（服务端往里注入标记）。身份套件的 CI 作业不构建前端（没有 web/dist），
//   没有就放一个最小的页面壳、测完删掉；已经构建过的一个字节都不碰（dist/ 在 .gitignore 里）。
const DIST = join(ROOT, 'web', 'dist'), DIST_INDEX = join(DIST, 'index.html');
const stubDist = !existsSync(DIST) ? 'dir' : !existsSync(DIST_INDEX) ? 'file' : null;
if (stubDist) {
  mkdirSync(DIST, { recursive: true });
  writeFileSync(DIST_INDEX, '<!doctype html><html><head><meta charset="utf-8"><title>合成页面壳</title></head><body><div id="root"></div></body></html>\n');
}
try {
  // ================= 一、没接 OA、没配别名 =================
  await start();
  await call('GET', '/api/auth/viewer', { session: SESSIONS.alpha });
  {
    const js = await call('GET', '/oa-switcher.js', { session: SESSIONS.alpha }), css = await call('GET', '/oa-switcher.css', { session: SESSIONS.alpha });
    const json = await call('GET', '/oa-apps.json', { session: SESSIONS.alpha }), center = await call('GET', '/app-center', { session: SESSIONS.alpha });
    const offAsset = (r, type) => r.status === 200 && r.text.startsWith('/*') && hdr(r).up === 'off' && hdr(r).cc === 'no-store' && hdr(r).nosniff === 'nosniff' && String(hdr(r).type).startsWith(type);
    check(offAsset(js, 'text/javascript') && offAsset(css, 'text/css') && json.status === 404 && hdr(json).up === 'off' && center.status === 404 && hdr(center).cc === 'no-store',
      'P1 没接 OA：样式、脚本回 200 的说明注释（off），注册表、应用中心回 404（off）；都 no-store、nosniff',
      { js: [js.status, hdr(js)], css: [css.status, hdr(css)], json: json.status, center: center.status });
    const r = await asWorkItems({ session: SESSIONS.alpha, host: ALIAS_HOST, origin: ALIAS });
    check(r.status === 403, 'A0 别名没配：Origin、Host 都是那个别名的请求照样当跨站（403）', { status: r.status, error: r.json?.error });
    const page = await call('GET', '/', { session: SESSIONS.alpha });
    check(page.status === 200 && page.text.includes('name="wm-surface"') && !page.text.includes('wm-oa-switcher'), 'P1b 没接 OA：页面上没有 wm-oa-switcher 标记（侧栏不插切换器）', { status: page.status });
  }
  await stop();

  // ================= 二、配了 OA 和别名 =================
  const cp = await freePort();
  await start({ OA_APPS_REGISTRY_URL: `${UP}/oa-apps.json`, MARKET_ALIAS_URLS: ALIAS, WM_CONTROL_PORT: String(cp) });
  await call('GET', '/api/auth/viewer', { session: SESSIONS.alpha });
  {
    const page = await call('GET', '/', { session: SESSIONS.alpha });
    const control = await call('GET', '/', { session: SESSIONS.alpha, toPort: cp });
    check(page.text.includes('<meta name="wm-oa-switcher" content="on">') && !control.text.includes('wm-oa-switcher'),
      'P1c 接了 OA：业务面的页面注入 wm-oa-switcher 标记，管理端口的页面不注入', { market: page.status, control: control.status });
  }
  {
    failing = true;
    const centerJs = await call('GET', '/oa-app-center.js', { session: SESSIONS.alpha });
    const css = await call('GET', '/oa-switcher.css', { session: SESSIONS.alpha });
    failing = false;
    check(centerJs.status === 502 && hdr(centerJs).up === 'error' && css.status === 200 && css.text.startsWith('/*') && hdr(css).up === 'error' && String(hdr(css).type).startsWith('text/css'),
      'P0 公共端出错时第一次取：应用中心脚本 502（error），样式回 200 的说明注释（error）', { centerJs: [centerJs.status, hdr(centerJs)], css: [css.status, hdr(css)] });
  }
  {
    const want = [['/oa-apps.json', '/oa-apps.json', 'application/json'], ['/oa-switcher.js?again=2', '/oa-switcher.js', 'text/javascript'],
      ['/oa-app-center.html', '/oa-app-center.html', 'text/html'], ['/app-center', '/oa-app-center.html', 'text/html']];
    const got = [];
    for (const [path, up, type] of want) {
      const r = await call('GET', path, { session: SESSIONS.alpha, headers: { authorization: 'Bearer synthetic-should-not-forward', 'x-admin-token': 'synthetic-should-not-forward' } });
      got.push({ path, ok: r.status === 200 && r.text === UPSTREAM[up][1] && String(hdr(r).type).startsWith(type) && hdr(r).cc === 'no-store' && hdr(r).nosniff === 'nosniff' && hdr(r).up === 'ok', status: r.status, h: hdr(r) });
    }
    check(got.every((g) => g.ok), 'P2 6 条路径各对到公共端的对应路径（/app-center → /oa-app-center.html），内容原样，内容类型按路径定死（公共端把脚本说成 text/plain 也不照搬），no-store、nosniff、ok', got.filter((g) => !g.ok));
    const leaked = seen.filter((s) => s.headers.cookie || s.headers.authorization || s.headers['x-admin-token'] || String(s.url).includes('?'));
    check(leaked.length === 0 && upCount('/oa-switcher.js') === 1, 'P3 转给公共端的请求不带本人的 Cookie、授权头、管理口令，也不带查询串（/oa-switcher.js?again=2 → /oa-switcher.js）', leaked.map((s) => s.url));
    const before = upCount('/oa-apps.json');
    const again = await call('GET', '/oa-apps.json', { session: SESSIONS.alpha });
    await sleep(300); // 等可能的后台重取落地，再数公共端收到几次
    check(again.status === 200 && hdr(again).up === 'ok' && upCount('/oa-apps.json') === before && before === 1, 'P4 30 秒内再取直接给缓存（ok，不是过期副本），也不在后台找公共端', { before, after: upCount('/oa-apps.json'), up: hdr(again).up });
    const retry = await call('GET', '/oa-app-center.js', { session: SESSIONS.alpha });
    check(retry.status === 502 && upCount('/oa-app-center.js') === 1, 'P5 失败后 30 秒内直接回失败、不再去取（公共端已经好了也一样）', { status: retry.status, hits: upCount('/oa-app-center.js') });
  }
  {
    const a1 = await asWorkItems({ session: SESSIONS.alpha, host: ALIAS_HOST, origin: ALIAS });
    const a2 = await asWorkItems({ session: SESSIONS.alpha, host: ALIAS_HOST, origin: 'https://elsewhere.example.test' });
    const a3 = await asWorkItems({ session: SESSIONS.alpha, host: `127.0.0.1:${port}`, origin: ALIAS });
    const a4 = await asWorkItems({ session: SESSIONS.alpha, host: ALIAS_HOST, origin: `http://${ALIAS_HOST}` });
    const a5 = await asWorkItems({ session: SESSIONS.alpha, host: ALIAS_HOST, origin: ALIAS, toPort: cp });
    check(a1.status === 200, 'A1 别名：Origin 和 Host 都正好是配置的别名，业务面算本站（旧代码当跨站 403）', { status: a1.status, error: a1.json?.error });
    check(a2.status === 403, 'A2 Host 是别名、Origin 是外站：照样当跨站 403', { status: a2.status });
    check(a3.status === 403, 'A3 Origin 是别名、Host 不是：403（两样都要对上）', { status: a3.status });
    check(a4.status === 403, 'A4 Origin 是别名的 http 写法：403（只认配置的 https 站点）', { status: a4.status });
    check(a5.status !== 200, 'A5 管理端口上同样的别名请求：不算本站（别名只给业务面）', { status: a5.status });
    const row = ((await call('GET', '/api/health')).json?.self_probe?.rows ?? []).find((x) => x.id === 'market.alias.foreign-origin');
    check(row?.verdict === 'pass', 'A6 启动自检有 market.alias.foreign-origin 一行：Host 是别名、Origin 是外站的被拒（通过）', row);
  }
  await stop();

  // ================= 二之二、登录门开着、接了 OA：6 条共享路径匿名取得到，挨着它们的照样要登录 =================
  failing = false;
  await start({ OA_APPS_REGISTRY_URL: `${UP}/oa-apps.json`, WM_LOGIN_GATE: 'enforce', ADMIN_TOKEN: 'oa-switcher-synthetic-admin' });
  {
    const anon = {};
    for (const p of ['/oa-apps.json', '/oa-switcher.css', '/oa-switcher.js', '/oa-app-center.html', '/oa-app-center.js', '/app-center']) {
      const r = await call('GET', p, { headers: REMOTE });
      anon[p] = `${r.status}/${hdr(r).up}/${r.headers['set-cookie'] ? 'cookie' : '-'}`;
    }
    check(Object.values(anon).every((v) => v === '200/ok/-'), 'G1 登录门开着：6 条共享路径远程匿名取得到（200、ok），不发 Cookie（旧代码一律 401 login_required）', anon);
    const head = await call('HEAD', '/oa-switcher.js', { headers: REMOTE });
    const post = await call('POST', '/oa-apps.json', { headers: { ...REMOTE, 'content-type': 'application/json' } });
    check(head.status === 200 && post.status === 401, 'G2 只放读：HEAD 200；POST 照样 401', { head: head.status, post: post.status });
    const near = {};
    for (const p of ['/oa-apps.json.map', '/oa-apps.jsonx', '/oa-apps.json/', '/app-center/x', '/oa-switcher.js/x', '/oa-x', '/api/work-items']) near[p] = (await call('GET', p, { headers: REMOTE })).status;
    // 登录门和路由都不分大小写（login-gate.ts 先转小写）：大写的是同一条路由、同一份公开内容，不是越界
    const upper = await call('GET', '/OA-APPS.JSON', { headers: REMOTE }), lower = await call('GET', '/oa-apps.json', { headers: REMOTE });
    check(Object.values(near).every((x) => x === 401) && upper.status === 200 && upper.text === lower.text,
      'G3 放行没越界：挨着的路径（多一截、子路径）和别的接口匿名照样 401；大小写不同的是同一条路由，给同一份公开内容', { near, upper: upper.status });
    const page = await call('GET', '/oa-app-center.htm', { headers: { ...REMOTE, accept: 'text/html' } });
    check(page.status === 302, 'G4 挨着的页面路径匿名打开：照样 302 去登录', page.status);
    const row = ((await call('GET', '/api/health')).json?.self_probe?.rows ?? []).find((x) => x.id === 'market.oa-switcher.near-miss-gated');
    check(row?.verdict === 'pass' && row?.status === 401, 'G5 启动自检有 market.oa-switcher.near-miss-gated 一行：挨着的路径匿名 401（通过）', row ?? null);
  }
  await stop();

  // ================= 三、配置写错拒绝启动 =================
  {
    const httpAlias = await refusesToStart({ MARKET_ALIAS_URLS: `http://${ALIAS_HOST}` });
    const pathAlias = await refusesToStart({ MARKET_ALIAS_URLS: `${ALIAS}/sub` });
    const badRegistry = await refusesToStart({ OA_APPS_REGISTRY_URL: 'ftp://registry.example.test/oa-apps.json' });
    check(httpAlias.exited && httpAlias.code !== 0 && /MARKET_ALIAS_URLS/.test(httpAlias.log) && pathAlias.exited && pathAlias.code !== 0 && /MARKET_ALIAS_URLS/.test(pathAlias.log)
      && badRegistry.exited && badRegistry.code !== 0 && /OA_APPS_REGISTRY_URL/.test(badRegistry.log),
    '三 配置写错拒绝启动：MARKET_ALIAS_URLS 写成 http、带路径，OA_APPS_REGISTRY_URL 不是 http(s)', { httpAlias: [httpAlias.exited, httpAlias.code], pathAlias: [pathAlias.exited, pathAlias.code], badRegistry: [badRegistry.exited, badRegistry.code] });
  }

  // ================= 四、缓存策略（假时钟） =================
  {
    const { createOaProxy } = await import(pathToFileURL(join(ROOT, 'server/src/services/oa-switcher.ts')).href);
    let t = 1_000_000, hits = 0, body = 'v1', slow = 0;
    const fetchImpl = async () => {
      hits += 1;
      if (slow) await sleep(slow);
      return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const get = createOaProxy({ registry: 'https://registry.example.test/oa-apps.json', fetchImpl, now: () => t, blockingWaitMs: 50 });
    const first = await get('/oa-apps.json');
    body = 'v2'; t += 31_000;
    const stale = await get('/oa-apps.json');
    await sleep(20);
    const fresh = await get('/oa-apps.json');
    check(String(first.body) === 'v1' && first.headers['X-OA-Upstream'] === 'ok' && String(stale.body) === 'v1' && stale.headers['X-OA-Upstream'] === 'stale'
      && String(fresh.body) === 'v2' && fresh.headers['X-OA-Upstream'] === 'ok' && hits === 2,
    '四a 过了 30 秒先给旧的（stale），后台重取，取到以后给新的', { first: String(first.body), stale: [String(stale.body), stale.headers['X-OA-Upstream']], fresh: String(fresh.body), hits });
    const get2 = createOaProxy({ registry: 'https://registry.example.test/oa-apps.json', fetchImpl, now: () => t, blockingWaitMs: 50 });
    slow = 200; body = 'css';
    const waited = await get2('/oa-switcher.css');
    await sleep(250); slow = 0;
    const later = await get2('/oa-switcher.css');
    check(waited.status === 200 && String(waited.body).startsWith('/*') && String(later.body) === 'css' && later.headers['X-OA-Upstream'] === 'ok',
      '四b 从没取到过时样式最多等一会儿，到点先回说明注释；取数在后台接着走，下次就有了', { waited: String(waited.body).slice(0, 30), later: String(later.body) });
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}`);
} finally {
  await stop();
  await new Promise((r) => upstream.close(r));
  rmSync(OUT, { recursive: true, force: true });
  if (stubDist === 'dir') rmSync(DIST, { recursive: true, force: true });
  else if (stubDist === 'file') rmSync(DIST_INDEX, { force: true });
}
console.log(`\n${fail ? '✗' : '✓'} OA 切换器接入：${pass} 过、${fail} 不过`);
process.exit(fail ? 1 : 0);
