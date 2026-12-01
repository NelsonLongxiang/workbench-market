#!/usr/bin/env node
/** #1108 S1 全路由「结构基线」：起一个全新的合成实例，管理员身份逐条打开网页的全部路由，记下每条路由的结构指纹，和录下的基线逐条比。
 *  口径（只比结构）：最终路径、页面标题、主标题、页面上 data-testid 的集合、未捕获的脚本错误数。
 *  不在其内：页面正文文字、样式、像素；带参数的路由用的是不存在的对象或一张合成卡片，记的是空态／错误态，不是带数据的真页面；
 *  /use/{card} 只开默认视图；退役路径的跳转只测了一条未知路径。所以它能证明「路由、标题、结构骨架没变」，不能证明「页面零差异」。
 *  截图只作附件（ROUTE_BASELINE_SHOTS=<目录>），不比像素。
 *  路由守卫（起实例前）：逐个找 web/src/App.tsx 里的 <Route，字面量 path（双引号、单引号、{"…"}、不带插值的模板字符串）要和基线清单一致；
 *  path 是表达式的，必须在基线的 dynamic 里显式登记（如扩展注入的 route.path）；认不出 path 的写法（index 路由等）、对象路由（useRoutes、createBrowserRouter）一律失败。
 *  页面在限定时间内没画完（转圈、骨架屏还在）的路由会点名并判失败；--record 遇到这种情况不写基线。
 *  例外只认基线里逐条写了原因的 known_unsettled（页面本身的已知问题），指纹照比。
 *  用法：node scripts/route-baseline-browser.mjs [--record | --check-routes]；除 --check-routes 外需先 pnpm --filter web build。 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve('.');
const BASELINE = join(ROOT, 'scripts/route-baseline.json');
const RECORD = process.argv.includes('--record');

/** App.tsx 里每个 <Route 的 path：literal 字面量、dynamic 表达式、unknown 认不出的写法 */
export function scanRoutes(src) {
  const out = { literal: [], dynamic: [], unknown: [] };
  if (/\buseRoutes\s*\(|\bcreate\w*Router\s*\(/.test(src)) out.unknown.push('对象路由（useRoutes / createBrowserRouter）');
  const starts = [...src.matchAll(/<Route\b/g)].map((m) => m.index);
  starts.forEach((s, i) => {
    const seg = src.slice(s, starts[i + 1] ?? s + 600);
    const p = seg.match(/\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)\s*\}|\{([^}]*)\})/);
    if (!p) { out.unknown.push(seg.slice(0, 60).replace(/\s+/g, ' ')); return; }
    const lit = p[1] ?? p[2] ?? p[3] ?? p[4] ?? p[5];
    if (lit !== undefined) out.literal.push(lit); else out.dynamic.push(p[6].trim());
  });
  return out;
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const scan = scanRoutes(readFileSync(join(ROOT, 'web/src/App.tsx'), 'utf8'));
const declared = [...new Set(scan.literal.filter((r) => r !== '*' && !r.startsWith('/dev/')))].sort();
const listed = [...new Set(baseline.routes.map((r) => r.route).filter((r) => r !== '*'))].sort();
const known = (baseline.dynamic ?? []).map((d) => d.expr);
const problems = {
  基线里缺: declared.filter((r) => !listed.includes(r)),
  基线里多: listed.filter((r) => !declared.includes(r)),
  认不出的路由写法: scan.unknown,
  没登记的动态路由: scan.dynamic.filter((d) => !known.includes(d)),
  已登记但找不到的动态路由: known.filter((d) => !scan.dynamic.includes(d)),
};
if (Object.values(problems).some((v) => v.length)) {
  console.error('App.tsx 的路由和基线清单对不上（改了路由就同步改 scripts/route-baseline.json；动态 path 登记进 dynamic）：', JSON.stringify(Object.fromEntries(Object.entries(problems).filter(([, v]) => v.length))));
  process.exit(1);
}
if (process.argv.includes('--check-routes')) { console.log(`路由守卫通过：字面量 ${declared.length} 条，已登记动态 ${scan.dynamic.length} 条`); process.exit(0); }
if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }

// 进程号 + 随机串：同一毫秒并发起两个实例也不会共用数据目录
const TMP = resolve(`tmp/route-baseline-${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`);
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
  // 一张合成卡片：/market/wb/:id、/use/:id 有对象可开（地址指向不通的回环端口，页面对它的请求一律中止）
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
    // 基线里写了 known_unsettled（带原因）的路由：已知页面本身一直在转，照常比指纹，不判「没画完」；修好那个页面时一并删掉这一项
    const knownSlow = new Map(baseline.routes.filter((x) => x.known_unsettled).map((x) => [x.url, x.known_unsettled]));
    for (const a of actual) if (!a.settled && knownSlow.has(a.url)) console.log(`  （已知）${a.url} 一直在转：${knownSlow.get(a.url)}`);
    const unsettled = actual.filter((a) => !a.settled && !knownSlow.has(a.url)).map((a) => a.url);
    if (unsettled.length) {
      console.log(`  ✗ 页面在限定时间内没画完（转圈或骨架屏还在），指纹不可信：${unsettled.join('、')}`);
      if (RECORD) console.log('  基线没有写入：先查清这些页面为什么慢，再重录');
      code = 1;
    } else if (RECORD) {
      writeFileSync(BASELINE, JSON.stringify({ ...baseline, routes: actual.map(({ settled: _s, ...rest }) => { const k = baseline.routes.find((x) => x.url === rest.url)?.known_unsettled; return k ? { ...rest, known_unsettled: k } : rest; }) }, null, 2) + '\n');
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
