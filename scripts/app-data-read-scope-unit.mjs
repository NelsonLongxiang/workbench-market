#!/usr/bin/env node
/**
 * #266 D1 首片单测（纯隔离合成夹具，不触碰真实数据库或外部服务）：
 * 核对自产台既有读面（/data、/files、/files/:id）的只读内部 actor-scope 适配层：
 *   1. 检查顺序与短路语义（app-token -> cli -> view-cap[仅下载] -> admin）与既有实现完全等价；
 *   2. 主体证据只取自服务端已核验的规范主体（user:<...>），不明/伪造/非人一律记未知且归属记录不授权；
 *   3. enforce/warn 下的四类调用方分类、warnCounts、第 1/100 次告警日志与无凭据/台名泄露与既有等价；
 *   4. 同步抛错与异步拒绝原样传播；
 *   5. 稳定台实例仅在原守卫放行且既有 getApp 成功后关联，不增加额外对象查找；拒绝与 404 未确认对象均保持 instance=null。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  bindAppDataReadInstance,
  canonicalVerifiedPrincipal,
  evaluateAppDataReadScope,
} from '../server/src/app-data-read-scope.ts';
import { HttpError } from '../server/src/errors.ts';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err?.stack ?? err}`);
  }
}

function makeReq({ slug = 'syn-app', headers = {}, query = {} } = {}) {
  return {
    params: { slug },
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    query,
  };
}

// 1. 规范主体解析
await test('canonicalVerifiedPrincipal 只接受规范 user:<...> 主体，拒绝伪造或非人标识', () => {
  assert.equal(canonicalVerifiedPrincipal('user:syn-alice'), 'user:syn-alice');
  for (const bad of [null, undefined, '', ' ', 'admin-token', 'cli', 'seat:bot', 'odoo:alice', 'user:', 'user:a b', 123, {}]) {
    assert.equal(canonicalVerifiedPrincipal(bad), null, `应拒收 ${JSON.stringify(bad)}`);
  }
});

// 2. 检查顺序与短路等价（app-token -> cli -> view-cap -> admin）
await test('检查顺序：app-token 命中即短路 cli/view-cap/admin，且不冒充已验证人主体', async () => {
  const order = [];
  const scope = await evaluateAppDataReadScope({
    req: makeReq({ slug: 'syn-a', headers: { 'x-app-token': ' tok-a ' }, query: { wm_av: 'cap-1' } }),
    route: 'GET /api/apps/:slug/files/:id',
    action: 'app-data.download',
    download: true,
    deps: {
      mode: 'enforce',
      appTokenOk: (slug, token) => { order.push(`appToken:${slug}:${token}`); return true; },
      cliOk: () => { order.push('cli'); return true; },
      viewCapOk: () => { order.push('viewCap'); return true; },
      adminOk: async () => { order.push('admin'); return true; },
      verifiedAdminPrincipal: () => 'user:should-not-be-read',
    },
    hasLoginCredential: () => { order.push('hasLogin'); return false; },
    warnCounts: new Map(),
  });
  assert.deepEqual(order, ['appToken:syn-a:tok-a']);
  assert.equal(scope.attributionOnly, true);
  assert.equal(Object.isFrozen(scope), true);
  assert.equal(Object.isFrozen(scope.actor), true);
  assert.equal(Object.isFrozen(scope.target), true);
  assert.equal(Object.isFrozen(scope.guard), true);
  assert.deepEqual(scope.actor, { kind: 'app-token', principal: null, verified: false });
  assert.deepEqual(scope.target, { requestedSlug: 'syn-a', action: 'app-data.download', route: 'GET /api/apps/:slug/files/:id', download: true, instance: null });
  assert.deepEqual(scope.guard, { mode: 'enforce', allowed: true, outcome: 'allow', via: 'app-token', callerClass: null });
});

await test('检查顺序：列表读（download=false）不检查 wm_av，依次走 appToken -> cli -> admin', async () => {
  const order = [];
  const scope = await evaluateAppDataReadScope({
    req: makeReq({ slug: 'syn-a', headers: { 'x-app-token': 'wrong' }, query: { wm_av: 'cap-1' } }),
    route: 'GET /api/apps/:slug/data',
    action: 'app-data.list',
    download: false,
    deps: {
      mode: 'enforce',
      appTokenOk: () => { order.push('appToken'); return false; },
      cliOk: () => { order.push('cli'); return false; },
      viewCapOk: () => { order.push('viewCap'); return true; },
      adminOk: async () => { order.push('admin'); return true; },
      verifiedAdminPrincipal: () => 'user:syn-owner',
    },
    hasLoginCredential: () => false,
    warnCounts: new Map(),
  });
  assert.deepEqual(order, ['appToken', 'cli', 'admin']);
  assert.deepEqual(scope.actor, { kind: 'principal', principal: 'user:syn-owner', verified: true });
  assert.deepEqual(scope.guard, { mode: 'enforce', allowed: true, outcome: 'allow', via: 'admin', callerClass: null });
});

await test('检查顺序：下载读（download=true）在 cli 为假后检查 viewCapOk，命中即短路 adminOk', async () => {
  const order = [];
  const scope = await evaluateAppDataReadScope({
    req: makeReq({ slug: 'syn-b', query: { wm_av: 'cap-b' } }),
    route: 'GET /api/apps/:slug/files/:id',
    action: 'app-data.download',
    download: true,
    deps: {
      mode: 'enforce',
      appTokenOk: () => { order.push('appToken'); return false; },
      cliOk: () => { order.push('cli'); return false; },
      viewCapOk: (slug, cap) => { order.push(`viewCap:${slug}:${cap}`); return true; },
      adminOk: async () => { order.push('admin'); return true; },
    },
    hasLoginCredential: () => false,
    warnCounts: new Map(),
  });
  assert.deepEqual(order, ['cli', 'viewCap:syn-b:cap-b']);
  assert.deepEqual(scope.actor, { kind: 'view-cap', principal: null, verified: false });
  assert.deepEqual(scope.guard, { mode: 'enforce', allowed: true, outcome: 'allow', via: 'view-cap', callerClass: null });
});

await test('管理口令放行（无规范主体）记为 admin-token 且 principal=null', async () => {
  const scope = await evaluateAppDataReadScope({
    req: makeReq({ slug: 'syn-c', headers: { 'x-admin-token': 'synthetic-secret' } }),
    route: 'GET /api/apps/:slug/files',
    action: 'app-data.files',
    download: false,
    deps: {
      mode: 'enforce',
      appTokenOk: () => false,
      cliOk: () => false,
      viewCapOk: () => false,
      adminOk: async () => true,
      verifiedAdminPrincipal: () => null,
    },
    hasLoginCredential: () => false,
    warnCounts: new Map(),
  });
  assert.deepEqual(scope.actor, { kind: 'admin-token', principal: null, verified: false });
  assert.deepEqual(scope.guard, { mode: 'enforce', allowed: true, outcome: 'allow', via: 'admin', callerClass: null });
});

// 3. 拒绝、未知主体、归属记录不授权，以及 warn 计数与日志等价
await test('仅凭下载票通过登录门后，实际验票失败不走 warn 放行', async () => {
  const req = makeReq({ query: { dl: 'synthetic-ticket' } });
  req.params.id = '1';
  const input = {
    req, route: 'GET /api/apps/:slug/files/:id', action: 'app-data.download', download: true,
    deps: { mode: 'warn', appTokenOk: () => false, cliOk: () => false, viewCapOk: () => false, dlTicketOk: () => false, adminOk: async () => false },
    hasLoginCredential: () => false, warnCounts: new Map(), logWarn: () => {},
  };
  assert.equal((await evaluateAppDataReadScope(input)).guard.outcome, 'warn-allow');
  const { guard } = await evaluateAppDataReadScope({ ...input, admittedByAppDlTicket: true });
  assert.equal(guard.allowed, false);
  assert.equal(guard.outcome, 'deny');
});
await test('enforce 拒绝：四类 callerClass 与既有口径一致，已验证系统管理员在业务台被拒时仍不放行也不绑实例', async () => {
  const baseDeps = {
    mode: 'enforce',
    appTokenOk: () => false,
    cliOk: () => false,
    viewCapOk: () => false,
    adminOk: async () => false,
  };
  const cases = [
    ['other-token', makeReq({ headers: { 'x-app-token': 'bad', origin: 'https://forged.invalid' } }), false, null, 'unknown'],
    ['admin-token-rejected', makeReq({ headers: { 'x-admin-token': 'bad' } }), false, null, 'unknown'],
    ['login-not-admin', makeReq({ headers: { cookie: 'wm_session=syn' } }), true, null, 'unknown'],
    ['anonymous', makeReq({ headers: { referer: 'https://forged.invalid/user:fake' } }), false, null, 'unknown'],
    ['login-not-admin', makeReq({ headers: { cookie: 'wm_session=sys' } }), true, 'user:syn-sysadmin', 'principal'],
  ];
  for (const [wantCaller, req, hasCred, verifiedP, wantKind] of cases) {
    const scope = await evaluateAppDataReadScope({
      req,
      route: 'GET /api/apps/:slug/data',
      action: 'app-data.list',
      download: false,
      deps: { ...baseDeps, verifiedAdminPrincipal: () => verifiedP },
      hasLoginCredential: () => hasCred,
      warnCounts: new Map(),
    });
    assert.equal(scope.guard.allowed, false);
    assert.equal(scope.guard.outcome, 'deny');
    assert.equal(scope.guard.callerClass, wantCaller);
    assert.equal(scope.actor.kind, wantKind);
    assert.equal(scope.actor.principal, verifiedP);
    assert.equal(scope.target.instance, null);
    // 防御不变式：对被拒的 scope 调 bindAppDataReadInstance 绝不关联台实例
    const stillUnbound = bindAppDataReadInstance(scope, { id: 9, slug: 'syn-app', kind: 'app', status: 'published' });
    assert.equal(stillUnbound.target.instance, null);
  }
});

await test('warn 模式：计数键、第 1 与第 100 次日志与既有完全一致，不泄露凭据或台名', async () => {
  const counts = new Map();
  const logs = [];
  const fixedNow = () => new Date('2030-01-01T00:00:00.000Z');
  for (let i = 0; i < 100; i++) {
    const scope = await evaluateAppDataReadScope({
      req: makeReq({ slug: 'secret-slug-name', headers: { 'x-app-token': 'secret-token-value' } }),
      route: 'GET /api/apps/:slug/data',
      action: 'app-data.list',
      download: false,
      deps: { mode: 'warn', appTokenOk: () => false, cliOk: () => false, viewCapOk: () => false, adminOk: async () => false },
      hasLoginCredential: () => false,
      warnCounts: counts,
      logWarn: (line) => logs.push(line),
      now: fixedNow,
    });
    assert.equal(scope.guard.allowed, true);
    assert.equal(scope.guard.outcome, 'warn-allow');
    assert.equal(scope.guard.callerClass, 'other-token');
  }
  assert.equal(counts.get('GET /api/apps/:slug/data|other-token'), 100);
  assert.equal(logs.length, 2);
  assert.deepEqual(JSON.parse(logs[0]), {
    source: 'app-data-read',
    event: 'would-deny',
    route: 'GET /api/apps/:slug/data',
    caller: 'other-token',
    count: 1,
    at: '2030-01-01T00:00:00.000Z',
  });
  assert.equal(JSON.parse(logs[1]).count, 100);
  for (const line of logs) {
    assert.equal(line.includes('secret-slug-name'), false);
    assert.equal(line.includes('secret-token-value'), false);
  }
});

// 4. 错误传播等价
await test('错误传播：守卫依赖同步抛错或异步拒绝原样向上抛出，不吞错', async () => {
  const syncErr = new Error('sync-guard-boom');
  await assert.rejects(
    () => evaluateAppDataReadScope({
      req: makeReq({ headers: { 'x-app-token': 't' } }),
      route: 'GET /api/apps/:slug/data',
      action: 'app-data.list',
      download: false,
      deps: { mode: 'enforce', appTokenOk: () => { throw syncErr; }, cliOk: () => false, viewCapOk: () => false, adminOk: async () => false },
      hasLoginCredential: () => false,
      warnCounts: new Map(),
    }),
    (e) => e === syncErr,
  );
  const asyncErr = new Error('async-admin-boom');
  await assert.rejects(
    () => evaluateAppDataReadScope({
      req: makeReq(),
      route: 'GET /api/apps/:slug/data',
      action: 'app-data.list',
      download: false,
      deps: { mode: 'enforce', appTokenOk: () => false, cliOk: () => false, viewCapOk: () => false, adminOk: async () => { throw asyncErr; } },
      hasLoginCredential: () => false,
      warnCounts: new Map(),
    }),
    (e) => e === asyncErr,
  );
});

// 5. 路由层接线等价（隔离 DATA_DIR + 内存伪 HttpService，不依赖外部服务）
const tmpDir = mkdtempSync(join(tmpdir(), 'wm-266-d1-'));
process.env.DATA_DIR = tmpDir;
try {
  const { registerAppDataRoutes } = await import('../server/src/routes/app-data.ts');
  const { svc } = await import('../server/src/context.ts');

  // 构造合成文件供下载分支校验
  const relPath = 'syn-file.txt';
  writeFileSync(join(tmpDir, relPath), 'synthetic-download-body');

  const routes = new Map();
  const fakeHttp = {
    get: (path, _meta, handler) => routes.set(`GET ${path}`, handler),
    post: (path, _meta, handler) => routes.set(`POST ${path}`, handler),
    patch: (path, _meta, handler) => routes.set(`PATCH ${path}`, handler),
    delete: (path, _meta, handler) => routes.set(`DELETE ${path}`, handler),
  };

  let getAppCalls = 0;
  let sentFile = null; // 路由最近一次交给 sendStoredFile 的台文件标识（#1587）
  let nextApp = { id: 42, slug: 'syn-app', kind: 'app', status: 'published' };
  const scopes = [];

  // 通过真实 AppDataService 写入隔离临时库中的合成数据行与附件行
  const appDataSvc = svc('appData');
  await appDataSvc.dataInsert('syn-app', '{"k":"v"}', 'syn', '', null);
  const fileId = await appDataSvc.fileInsert('syn-app', 'syn-file.txt', 'text/plain', 23, relPath, 'syn', '', '');

  registerAppDataRoutes(fakeHttp, {
    getApp: (slug) => {
      getAppCalls++;
      if (!nextApp || nextApp.slug !== slug) throw new HttpError(404, `app not found: ${slug}`);
      return nextApp;
    },
    submitAppData: async () => ({ status: 201, body: {} }),
    pageLimit: () => 50,
    pageBeforeId: () => 0,
    appFilesQuota: async () => ({ files_used: 1, files_max: 100, files_left: 99, max_file_bytes: 1024, mcp_max_base64_chars: 1024 }),
    APP_FILES_MAX: 100,
    upload: { single: () => (_req, _res, cb) => cb() },
    fixFileName: (s) => s,
    appFileStoreCore: async () => ({}),
    // #1587：浏览器下载经 sendStoredFile 送出。这里是它的桩：照真出口的做法把路由带来的头设上再写内容，
    // 并记下路由交来的台文件标识（这条路由接线测试顺带钉住「文件 id 与 slug 交给了统一出口」）。
    sendStoredFile: async (req, res, f) => {
      sentFile = f.appFile ?? null;
      res.setHeader('content-type', f.mime || 'application/octet-stream');
      res.setHeader('content-disposition', f.contentDisposition ?? "attachment; filename*=UTF-8''file");
      res.setHeader('x-content-type-options', 'nosniff');
      if (f.noStore) res.setHeader('cache-control', 'no-store');
      for (const [k, v] of Object.entries(f.extraHeaders ?? {})) res.setHeader(k, v);
      res.write(readFileSync(join(tmpDir, relPath), 'utf8'));
      res.end();
    },
    adminGuard: () => true,
    bad: (m) => { throw new HttpError(400, m); },
    read: {
      mode: 'enforce',
      appTokenOk: (slug, tok) => slug === 'syn-app' && tok === 'good-token',
      cliOk: () => false,
      viewCapOk: (slug, cap) => slug === 'syn-app' && cap === 'good-cap',
      adminOk: async (req) => req.headers['x-test-owner'] === '1',
      verifiedAdminPrincipal: (req) => (req.headers['x-test-owner'] === '1' ? 'user:syn-owner' : null),
      onReadScope: (s) => scopes.push(s),
    },
  });

  function invoke(key, req) {
    return new Promise((resolve) => {
      const handler = routes.get(key);
      const headers = new Map();
      let statusCode = 200;
      let jsonBody = null;
      const chunks = [];
      const res = {
        status(code) { statusCode = code; return this; },
        set(k, v) { headers.set(k.toLowerCase(), v); return this; },
        setHeader(k, v) { headers.set(k.toLowerCase(), v); return this; },
        json(body) { jsonBody = body; resolve({ status: statusCode, headers, json: jsonBody, err: null }); },
        // Minimal writable target for createReadStream().pipe(res)
        on() { return this; },
        once() { return this; },
        emit() { return false; },
        write(chunk) { chunks.push(Buffer.from(chunk)); return true; },
        end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); resolve({ status: statusCode, headers, text: Buffer.concat(chunks).toString('utf8'), err: null }); },
      };
      handler(req, res, (err) => resolve({ status: err?.status ?? 500, headers, json: null, err }));
    });
  }

  await test('路由接线：拒绝先于查台（getApp 调用 0 次，403 no-store，scope.target.instance=null）', async () => {
    getAppCalls = 0; scopes.length = 0;
    const res = await invoke('GET /api/apps/:slug/data', makeReq({ slug: 'syn-app' }));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.json.error, 'app_read_denied');
    assert.equal(getAppCalls, 0);
    assert.equal(scopes.length, 1);
    assert.equal(scopes[0].guard.allowed, false);
    assert.equal(scopes[0].target.instance, null);
  });

  await test('路由接线：放行后对象不存在（404）仅查 1 次 getApp，原样抛 404 且 instance 保持 null', async () => {
    getAppCalls = 0; scopes.length = 0;
    const res = await invoke('GET /api/apps/:slug/data', makeReq({ slug: 'missing-app', headers: { 'x-test-owner': '1' } }));
    assert.equal(getAppCalls, 1);
    assert.ok(res.err instanceof HttpError && res.err.status === 404);
    assert.equal(scopes.length, 1);
    assert.equal(scopes[0].guard.allowed, true);
    assert.deepEqual(scopes[0].actor, { kind: 'principal', principal: 'user:syn-owner', verified: true });
    assert.equal(scopes[0].target.requestedSlug, 'missing-app');
    assert.equal(scopes[0].target.instance, null);
  });

  await test('路由接线：三条读路由（/data、/files、/files/:id）放行且对象存在时各只查 1 次 getApp 并绑定稳定台实例', async () => {
    // 1) /data via verified owner principal
    getAppCalls = 0; scopes.length = 0;
    const rData = await invoke('GET /api/apps/:slug/data', makeReq({ slug: 'syn-app', headers: { 'x-test-owner': '1' } }));
    assert.equal(rData.status, 200);
    assert.equal(rData.headers.get('cache-control'), 'no-store');
    assert.equal(rData.json.slug, 'syn-app');
    assert.equal(getAppCalls, 1);
    assert.deepEqual(scopes[0].target.instance, { appId: 42, slug: 'syn-app', kind: 'app', status: 'published' });
    assert.deepEqual(scopes[0].actor, { kind: 'principal', principal: 'user:syn-owner', verified: true });

    // 2) /files via app-token
    getAppCalls = 0; scopes.length = 0;
    const rFiles = await invoke('GET /api/apps/:slug/files', makeReq({ slug: 'syn-app', headers: { 'x-app-token': 'good-token' } }));
    assert.equal(rFiles.status, 200);
    assert.equal(rFiles.headers.get('cache-control'), 'no-store');
    assert.equal(rFiles.json.count, 1);
    assert.equal(getAppCalls, 1);
    assert.deepEqual(scopes[0].target.instance, { appId: 42, slug: 'syn-app', kind: 'app', status: 'published' });
    assert.deepEqual(scopes[0].actor, { kind: 'app-token', principal: null, verified: false });

    // 3) /files/:id via view-cap
    getAppCalls = 0; scopes.length = 0;
    const rDl = await invoke('GET /api/apps/:slug/files/:id', { ...makeReq({ slug: 'syn-app', query: { wm_av: 'good-cap' } }), params: { slug: 'syn-app', id: String(fileId) } });
    assert.equal(rDl.status, 200);
    assert.equal(rDl.text, 'synthetic-download-body');
    assert.equal(rDl.headers.get('cache-control'), 'no-store');
    assert.deepEqual(sentFile, { id: fileId, slug: 'syn-app' }); // 下载热度按 (文件 id, 台) 记：交给统一出口的正是这一对
    assert.equal(rDl.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(rDl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(getAppCalls, 1);
    assert.deepEqual(scopes[0].target.instance, { appId: 42, slug: 'syn-app', kind: 'app', status: 'published' });
    assert.deepEqual(scopes[0].actor, { kind: 'view-cap', principal: null, verified: false });
  });
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`app-data-read-scope-unit: ${passed} passed / ${failed} failed`);
process.exit(failed ? 1 : 0);
