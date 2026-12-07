#!/usr/bin/env node
/** #1331：`GET /api/bench-views/<台>/view/versions` 在个人令牌下的真实准入。
 *  断言四条：bench:read 令牌 GET view/versions 与 view/diff → 200；无令牌 → 401/403；读类令牌打写类路由（view/rollback）→ 403。
 *  真服务器（隔离 DATA_DIR + 随机端口 + 合成身份 + 合成属主授权），不连外网。 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSIONS } from './identity-fake-provider.mjs';

const ROOT = resolve(".");
const TMP = resolve('tmp/personal-token-view-versions-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN: 'synthetic-view-versions-admin', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS', 'REDIS_URL']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; server.stdout.on('data', (c) => (out += c)); server.stderr.on('data', (c) => (out += c));

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const call = async (method, path, { body, session, token, headers } = {}) => {
  const h = { ...(headers ?? {}) };
  if (session) h.cookie = `session_id=${session}`;
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text().catch(() => "");
  let json = null; try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, text, json };
};

try {
  const end = Date.now() + 40_000;
  for (;;) {
    try { if ((await fetch(base + "/api/health")).ok) break; } catch { /* 还没起 */ }
    if (Date.now() > end) throw new Error('server not ready');
    await new Promise((x) => setTimeout(x, 200));
  }
  // 合成属主：先给 user:root-admin owner 授权（提交→批准），再让 admin 会话成为属主
  const g = await call("POST", "/api/grants", { body: { principal: "user:root-admin", role: "owner", scope: "*", reason: "合成：#1331 个人令牌准入" } });
  const gid = g.json?.grant?.id;
  if (gid) { await call("POST", `/api/grants/${gid}/submit`); await call("POST", `/api/grants/${gid}/approve`); }
  await call('GET', '/api/auth/viewer', { session: SESSIONS.admin });
  const same = { origin: base, "sec-fetch-site": "same-origin" };
  const own = (method2, path2, extra = {}) => call(method2, path2, { ...extra, session: SESSIONS.admin, headers: same });
  const bench = await own("POST", "/api/bench-views", { body: { slug: "demo", title: "demo" } });
  ok("建台 demo（属主）", bench.status === 201 || bench.status === 200, String(bench.status) + " " + bench.text.slice(0, 140));
  const published = await own("PUT", "/api/bench-views/demo/view", { body: { base: 0, note: "合成：夹具建第 1 版", doc: { title: "合成", views: [{ key: "main", title: "总览", blocks: [] }] } } });
  ok("属主发布视图第 1 版", published.status === 200 || published.status === 201, String(published.status) + " " + published.text.slice(0, 180));
  const issued = await own("POST", "/api/owner/personal-tokens", { body: { name: "read-only", scopes: ["bench:read"], benches: ["demo"] } });
  const token = issued.json?.token ?? issued.json?.personal_token?.token ?? null;
  ok("签发 bench:read 个人令牌", issued.status === 201 && typeof token === "string" && token.length > 0, String(issued.status) + " " + issued.text.slice(0, 180));
  const withToken = await call("GET", "/api/bench-views/demo/view/versions", { token });
  ok("bench:read 令牌 GET view/versions → 200", withToken.status === 200, String(withToken.status) + " " + withToken.text.slice(0, 180));
  // 无令牌：远端匿名应为 401（回环匿名在这条路由上是 403，单独记一笔，不算失败）
  const remote = { "x-forwarded-for": "192.0.2.61" };
  const noToken = await call("GET", "/api/bench-views/demo/view/versions", { headers: remote });
  ok("无令牌（远端匿名）GET view/versions → 401", noToken.status === 401, String(noToken.status));
  const localAnon = await call("GET", "/api/bench-views/demo/view/versions");
  ok("无令牌（本机回环匿名）→ 403（路由默认关闭）", localAnon.status === 403, String(localAnon.status));
  const diff = await call("GET", "/api/bench-views/demo/view/diff?a=1&b=1", { token });
  ok("bench:read 令牌 GET view/diff → 200", diff.status === 200, String(diff.status) + " " + diff.text.slice(0, 180));
  const crossScope = await call("POST", "/api/bench-views/demo/view/rollback", { token, body: { version: 1 } });
  ok("bench:read 令牌 POST view/rollback → 403", crossScope.status === 403, String(crossScope.status) + " " + crossScope.text.slice(0, 140));
} catch (e) {
  ok("测试运行", false, String(e?.stack ?? e));
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 400));
  if (fail && out) console.log(out.slice(-1000));
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`personal-token-view-versions-http-test: ${pass} passed / ${fail} failed`);
process.exitCode = fail ? 1 : 0;
