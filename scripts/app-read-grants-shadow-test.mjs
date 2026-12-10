#!/usr/bin/env node
// ci-suite: identity
/**
 * #266：canRead / canIssue 接进读守卫和三条发行入口，只对照、不裁决。全部合成数据。
 *   一、开关解析：缺省 off；enforce 和别的值拒绝。
 *   二、读守卫（内存伪 HttpService）：同一组请求在「不接」「接空账本」「接给了授权的账本」「账本抛错」下应答逐项相同。
 *   三、真实例起两次（off / shadow）：读、个人令牌、席位换票、附件下载票应答相同；shadow 下四个入口都问到了账本。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './lib/free-port.mjs';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';
import { AppReadGrantLedger } from '../server/src/app-read-grants.ts';
import { createAppReadGrantsShadow, Config } from '../server/src/app-read-grants-shadow.ts';
import { HttpError } from '../server/src/errors.ts';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.error(`  ✗ ${name}: ${err?.stack ?? err}`); }
}

console.log('一、开关');
await test('缺省、空串、off 是 off；shadow 是 shadow', () => {
  for (const v of [undefined, '', '  ', 'off']) assert.equal(Config.read({ WM_APP_READ_GRANTS_MODE: v }).mode, 'off', JSON.stringify(v));
  assert.equal(Config.read({ WM_APP_READ_GRANTS_MODE: 'shadow' }).mode, 'shadow');
});
await test('enforce（还没实现）和认不得的值抛错，不按关处理', () => {
  for (const v of ['enforce', 'SHADOW', 'on', '1']) assert.throws(() => Config.read({ WM_APP_READ_GRANTS_MODE: v }), /只能是 off 或 shadow/, v);
});

console.log('二、读守卫');
const tmpDir = mkdtempSync(join(tmpdir(), 'wm-266-shadow-'));
process.env.DATA_DIR = tmpDir;
const APP = { id: 42, slug: 'syn-app', kind: 'app', status: 'active', created_at: '2026-01-01 00:00:00' };
const OWNER = { id: 'user:syn-owner', kind: 'person', status: 'active' };

/** 给属主在这个台上开齐三个读动作的账本（走账本自己的起草、提交、批准） */
function grantingLedger() {
  const ledger = new AppReadGrantLedger();
  const instance = { appId: APP.id, appCreatedAt: APP.created_at, slug: APP.slug, status: 'active' };
  for (const action of ['app-data.list', 'app-data.files', 'app-data.download']) {
    const d = ledger.draft({ principal: OWNER, instance, action, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), reason: 'synthetic', createdByPrincipal: 'user:syn-drafter' });
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(ledger.submit(d.value.id, 'user:syn-drafter').ok, true);
    assert.equal(ledger.approve({ grantId: d.value.id, approverPrincipal: 'user:syn-approver', approverRole: 'business_approver' }).ok, true);
  }
  return ledger;
}

try {
  const { registerAppDataRoutes } = await import('../server/src/routes/app-data.ts');
  const { svc } = await import('../server/src/context.ts');
  writeFileSync(join(tmpDir, 'syn-file.txt'), 'synthetic-download-body');
  const appData = svc('appData');
  await appData.dataInsert('syn-app', '{"k":"v"}', 'syn', '', null);
  const fileId = await appData.fileInsert('syn-app', 'syn-file.txt', 'text/plain', 23, 'syn-file.txt', 'syn', '', '');

  function routesWith(mode, onReadScope) {
    const routes = new Map();
    const reg = (m) => (path, _meta, handler) => routes.set(`${m} ${path}`, handler);
    registerAppDataRoutes({ get: reg('GET'), post: reg('POST'), patch: reg('PATCH'), delete: reg('DELETE') }, {
      getApp: (slug) => { if (slug !== APP.slug) throw new HttpError(404, `app not found: ${slug}`); return APP; },
      submitAppData: async () => ({ status: 201, body: {} }),
      pageLimit: () => 50,
      pageBeforeId: () => 0,
      appFilesQuota: async () => ({ files_used: 1, files_max: 100, files_left: 99, max_file_bytes: 1024, mcp_max_base64_chars: 1024 }),
      APP_FILES_MAX: 100,
      upload: { single: () => (_req, _res, cb) => cb() },
      fixFileName: (s) => s,
      appFileStoreCore: async () => ({}),
      adminGuard: () => true,
      bad: (m) => { throw new HttpError(400, m); },
      read: {
        mode,
        appTokenOk: (slug, tok) => slug === APP.slug && tok === 'good-token',
        cliOk: (req) => req.headers['x-test-cli'] === '1',
        viewCapOk: (slug, cap) => slug === APP.slug && cap === 'good-cap',
        adminOk: async (req) => req.headers['x-test-owner'] === '1',
        verifiedAdminPrincipal: (req) => (req.headers['x-test-owner'] === '1' ? OWNER.id : req.headers['x-test-member'] === '1' ? 'user:syn-member' : null),
        onReadScope,
      },
    });
    return routes;
  }

  function invoke(routes, key, req) {
    return new Promise((resolve) => {
      const headers = {};
      let status = 200;
      const chunks = [];
      const res = {
        status(code) { status = code; return this; },
        set(k, v) { headers[k.toLowerCase()] = v; return this; },
        setHeader(k, v) { headers[k.toLowerCase()] = v; return this; },
        json(body) { resolve({ status, headers, body }); },
        on() { return this; }, once() { return this; }, emit() { return false; },
        write(chunk) { chunks.push(Buffer.from(chunk)); return true; },
        end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); resolve({ status, headers, body: Buffer.concat(chunks).toString('utf8') }); },
      };
      routes.get(key)(req, res, (err) => resolve({ status: err?.status ?? 500, headers, body: `error: ${err?.message}` }));
    });
  }

  const CALLERS = {
    anonymous: {},
    'app-token': { headers: { 'x-app-token': 'good-token' } },
    'wrong-token': { headers: { 'x-app-token': 'nope' } },
    owner: { headers: { 'x-test-owner': '1' } },
    member: { headers: { 'x-test-member': '1' } },
    cli: { headers: { 'x-test-cli': '1' } },
    'view-cap': { query: { wm_av: 'good-cap' } },
  };
  async function runMatrix(onReadScope) {
    const out = {};
    for (const mode of ['enforce', 'warn']) {
      const routes = routesWith(mode, onReadScope);
      for (const [who, c] of Object.entries(CALLERS)) {
        for (const slug of [APP.slug, 'missing-app']) {
          for (const [key, id] of [['GET /api/apps/:slug/data', null], ['GET /api/apps/:slug/files', null], ['GET /api/apps/:slug/files/:id', String(fileId)], ['GET /api/apps/:slug/files/:id', '999999']]) {
            const req = { params: { slug, ...(id ? { id } : {}) }, headers: { ...(c.headers ?? {}) }, query: { ...(c.query ?? {}) }, get(n) { return this.headers[n.toLowerCase()]; } };
            out[`${mode} ${who} ${slug} ${key} ${id ?? ''}`] = await invoke(routes, key, req);
          }
        }
      }
    }
    return out;
  }

  const origWarn = console.warn;
  console.warn = () => {}; // warn 档的 would-deny 日志不进测试输出
  let baseline, empty, granted, throwing;
  const lines = [];
  const emptyShadow = createAppReadGrantsShadow({ ledger: new AppReadGrantLedger(), log: (l) => lines.push(l) });
  const grantLedger = grantingLedger();
  const auditBefore = grantLedger.listAuditEvents().length;
  const grantedShadow = createAppReadGrantsShadow({ ledger: grantLedger, log: () => {} });
  const brokenLedger = new AppReadGrantLedger();
  brokenLedger.findMatchingActiveGrant = () => { throw new Error('synthetic ledger failure'); };
  const brokenShadow = createAppReadGrantsShadow({ ledger: brokenLedger, log: () => { throw new Error('synthetic log failure'); } });
  try {
    baseline = await runMatrix(undefined);
    empty = await runMatrix(emptyShadow.read);
    granted = await runMatrix(grantedShadow.read);
    throwing = await runMatrix(brokenShadow.read);
  } finally {
    console.warn = origWarn;
  }

  await test('基线里放行和拒绝都有（矩阵没有一边倒）', () => {
    const statuses = new Set(Object.values(baseline).map((r) => r.status));
    for (const s of [200, 403, 404]) assert.ok(statuses.has(s), `缺 ${s}`);
  });
  await test(`接空账本：${Object.keys(baseline).length} 个请求的状态、响应头、正文和不接时逐项相同`, () => assert.deepStrictEqual(empty, baseline));
  await test('接给了授权的账本：同样逐项相同（账本说放行不会多放一个）', () => assert.deepStrictEqual(granted, baseline));
  await test('账本和日志都抛错：同样逐项相同，不变成 500', () => assert.deepStrictEqual(throwing, baseline));
  await test('确实问到了账本：属主的读，空账本说 deny、给了授权的说 allow', () => {
    for (const action of ['app-data.list', 'app-data.files', 'app-data.download']) {
      assert.ok(emptyShadow.counts()[`${action}|allow|deny|no_matching_grant`] > 0, action);
      assert.ok(grantedShadow.counts()[`${action}|allow|allow|active_grant_matched`] > 0, action);
    }
  });
  await test('台令牌放行的读，账本不认（没有人主体）；被拒的读也记一笔', () => {
    const keys = Object.keys(emptyShadow.counts());
    assert.ok(keys.some((k) => /^app-data\.list\|allow\|deny\|(?!no_matching_grant)/.test(k)), keys.join('\n'));
    assert.ok(keys.some((k) => k.startsWith('app-data.list|deny|deny|')), keys.join('\n'));
  });
  await test('账本抛错记成 error（日志也抛时静默放过）', () => assert.ok(Object.keys(brokenShadow.counts()).some((k) => k.includes('|error|shadow_failed'))));
  await test('对照不往账本的内存审计里写', () => assert.equal(grantLedger.listAuditEvents().length, auditBefore));
  await test('对照日志不带台名、主体、凭据', () => {
    assert.ok(lines.length > 0);
    assert.doesNotMatch(lines.join('\n'), /syn-app|syn-owner|syn-member|good-token|good-cap/);
  });
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log('三、真实例：off 和 shadow 各起一次');
const ADMIN = 'shadow-synthetic-admin';
const AT = { 'X-Admin-Token': ADMIN };

async function runInstance(mode) {
  const PORT = await freePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  const DATA = `tmp/app-read-grants-shadow-${mode}-${Date.now().toString(36)}`;
  mkdirSync(DATA, { recursive: true });
  const gh = await startFakeGithub();
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
    env: { PATH: process.env.PATH, HOME: join(DATA, 'home'), NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: DATA, ADMIN_TOKEN: ADMIN, MCP_GATEWAY: 'on', REDIS_URL: '', WM_GITHUB_API: gh.api, WM_APP_READ_GRANTS_MODE: mode },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    const end = Date.now() + 60_000;
    let up = false;
    while (!up && Date.now() < end && child.exitCode === null) {
      try { up = (await fetch(BASE + '/api/health')).status === 200; } catch { /* 还没起来 */ }
      if (!up) await new Promise((r) => setTimeout(r, 250));
    }
    if (!up) throw new Error('实例没起来\n' + log.slice(-1500));

    const call = async (method, path, body, headers = {}) => {
      const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      return { status: r.status, body: json ?? text };
    };
    const pub = await ghPublish(BASE, gh, { slug: 'dl-app', title: '合成下载台', files: [{ path: 'index.html', content: '<h1>合成</h1>' }] }, AT);
    assert.equal(pub.status, 201);
    const session = (await call('POST', '/api/mcp/sessions', { name: 'shadow-reader' }, AT)).body;
    await call('PUT', `/api/mcp/sessions/${session.id}/grants`, { grants: ['app_files_list', 'app_files_upload'] }, AT);
    const tool = async (name, args) => {
      const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Authorization: `Bearer ${session.token}` });
      const text = r.body?.result?.content?.[0]?.text ?? '';
      let payload = null; try { payload = JSON.parse(text); } catch { /* 错误是一句话 */ }
      return { status: r.status, isError: !!r.body?.result?.isError, payload, text };
    };
    const bytes = Buffer.from('合成,数据\n1,2\n');
    const fid = (await tool('app_files_upload', { slug: 'dl-app', name: '合成.csv', content_base64: bytes.toString('base64'), size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })).payload?.id;
    assert.ok(Number.isInteger(fid), '上传失败');

    const ticket = await tool('app_files_list', { slug: 'dl-app', ticket_for_id: fid });
    const answers = {
      // 本机回环上不带浏览器标记的请求按本机命令行放行，匿名要带上浏览器标记
      '读数据·匿名': await call('GET', '/api/apps/dl-app/data', null, { 'sec-fetch-site': 'cross-site' }),
      '读数据·管理员': await call('GET', '/api/apps/dl-app/data', null, AT),
      '读附件清单·管理员': await call('GET', '/api/apps/dl-app/files', null, AT),
      '下附件·管理员': await call('GET', `/api/apps/dl-app/files/${fid}`, null, AT),
      '没有的台·管理员': await call('GET', '/api/apps/no-such/data', null, AT),
      '个人令牌·跨站': await call('POST', '/api/owner/personal-tokens', {}, { 'sec-fetch-site': 'cross-site' }),
      '席位换票·空请求': await call('POST', '/api/a2a/seat-token', {}),
      '下载票·发出': { status: ticket.status, body: { isError: ticket.isError, fields: Object.keys(ticket.payload ?? {}).sort(), file: ticket.payload?.file } },
      '下载票·没有的文件': await tool('app_files_list', { slug: 'dl-app', ticket_for_id: 999999 }),
      '用下载票取文件': await call('GET', new URL(ticket.payload.download_url).pathname),
    };
    await new Promise((x) => setTimeout(x, 200)); // 等日志从管道里出来
    const volatile = (v) => JSON.parse(JSON.stringify(v).replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?/g, '<time>'));
    return { answers: volatile(answers), log, secrets: [session.token, ADMIN, ticket.payload.ticket] };
  } finally {
    child.kill();
    await new Promise((x) => (child.exitCode !== null ? x() : child.once('exit', x)));
    await gh.close?.();
    rmSync(DATA, { recursive: true, force: true });
  }
}

try {
  const off = await runInstance('off');
  const shadow = await runInstance('shadow');
  const shadowLines = shadow.log.split('\n').filter((l) => l.startsWith('{"source":"app-read-grants"'));
  const entries = shadowLines.map((l) => JSON.parse(l));

  await test('请求都走到了该走的地方（下载票发出、取回成功；匿名读被拒）', () => {
    assert.equal(off.answers['下载票·发出'].body.isError, false);
    assert.equal(off.answers['用下载票取文件'].status, 200);
    assert.equal(off.answers['读数据·匿名'].status, 403);
    assert.equal(off.answers['读数据·管理员'].status, 200);
  });
  await test('off 和 shadow 的应答逐项相同', () => assert.deepStrictEqual(shadow.answers, off.answers));
  await test('off 档一行对照日志都没有', () => assert.doesNotMatch(off.log, /"source":"app-read-grants"/));
  await test('shadow 档：读守卫和三条发行入口都问到了账本', () => {
    const seen = new Set(entries.map((e) => e.entry));
    for (const e of ['app-data.list', 'app-data.files', 'app-data.download', 'personal-token.issue', 'seat-token.exchange', 'download-ticket.issue']) assert.ok(seen.has(e), `${e} 没问到：${[...seen]}`);
  });
  await test('现行结果记得对：发出的下载票记 current=allow，账本说 deny', () => {
    assert.ok(entries.some((e) => e.entry === 'download-ticket.issue' && e.current === 'allow' && e.grants === 'deny'), shadowLines.join('\n'));
  });
  await test('对照日志不带台名和任何凭据', () => {
    const joined = shadowLines.join('\n');
    assert.ok(!joined.includes('dl-app'));
    for (const s of shadow.secrets) assert.ok(!joined.includes(s));
  });
} catch (err) {
  failed++;
  console.error(`  ✗ 真实例部分没跑完: ${err?.stack ?? err}`);
}

console.log(`\napp-read-grants-shadow-test: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
