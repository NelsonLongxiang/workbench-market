#!/usr/bin/env node
/**
 * #266 D1b 发行面只读内部归属层单测（纯隔离合成夹具，不触碰真实数据库、现役实例或外部服务）：
 * 核对三条既有令牌/票据发行入口的只读归属层（server/src/issuance-read-scope.ts）：
 *   1. 属主个人令牌（POST /api/owner/personal-tokens、DELETE /api/owner/personal-tokens/:id）：
 *      分离主体证据/目标/既有裁决；只认规范 user:<...>；过滤非 UUID 与异常列表输入；真实路由守卫行为等价；
 *   2. 席位换票（POST /api/a2a/seat-token）：
 *      仅验签放行后才记 verified seat actor；400/401/429 一律 actor=unknown 且不泄漏 token_ref/签名；真实路由等价；
 *   3. MCP 附件短时下载票（app_files_list 发票与撤票）：
 *      区分 mcp-session / anonymous-gateway-off / unknown；owner 未过门时不关联 appInstance；绝不泄漏票据原文或 storage_path；
 *   4. 跨表面不变式：全部记录恒带 attributionOnly=true 且深度冻结、零凭据/路径泄露、计数可见且键空间有界。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  issuanceScopeCounts,
  recordMcpDownloadTicketIssuance,
  recordOwnerPersonalTokenIssuance,
  recordSeatTokenIssuance,
} from '../server/src/issuance-read-scope.ts';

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

function assertFrozenScope(scope) {
  assert.equal(scope.attributionOnly, true);
  assert.equal(Object.isFrozen(scope), true);
  assert.equal(Object.isFrozen(scope.actor), true);
  assert.equal(Object.isFrozen(scope.target), true);
  assert.equal(Object.isFrozen(scope.verdict), true);
  assert.equal(Object.isFrozen(scope.target.requestedScopes), true);
  assert.equal(Object.isFrozen(scope.target.requestedBenches), true);
  if (scope.actor.seat !== null) assert.equal(Object.isFrozen(scope.actor.seat), true);
  if (scope.target.seatTarget !== null) assert.equal(Object.isFrozen(scope.target.seatTarget), true);
  if (scope.target.appInstance !== null) assert.equal(Object.isFrozen(scope.target.appInstance), true);
}

const VALID_UUID = '11111111-2222-4333-8444-555555555555';
const FAKE_SECRET_PERSONAL_TOKEN = 'wmu_SYNTHETIC_SECRET_TOKEN_VALUE_1234567890abcd';
const FAKE_SECRET_DOWNLOAD_TICKET = 'dlsec_SYNTHETIC_SECRET_DOWNLOAD_TICKET_987654321';
const FAKE_STORAGE_PATH = 'uploads/syn-app/2026/secret-file.bin';
const SYN_APP = { id: 42, slug: 'syn-app-a', kind: 'app', status: 'active' };

const allObserved = [];

// ---------- 1. 属主个人令牌 ----------
await test('属主个人令牌签发允许：记录规范主体、目标 scopes/benches 与非保密 UUID，恒 attributionOnly 且深度冻结', () => {
  const counters = new Map();
  const seen = [];
  const scope = recordOwnerPersonalTokenIssuance({
    action: 'personal-token.issue',
    route: 'POST /api/owner/personal-tokens',
    verifiedPrincipal: 'user:syn-owner',
    requestedScopes: ['bench:read', 'grants'],
    requestedBenches: ['syn-bench-1'],
    tokenId: VALID_UUID,
    allowed: true,
    outcome: 'allow',
    reason: null,
    statusCode: 201,
  }, (s) => { seen.push(s); allObserved.push(s); }, counters);

  assertFrozenScope(scope);
  assert.equal(seen.length, 1);
  assert.deepEqual(scope.actor, {
    kind: 'principal',
    principal: 'user:syn-owner',
    sessionName: null,
    sessionId: null,
    seat: null,
    verified: true,
  });
  assert.deepEqual(scope.target, {
    surface: 'owner-personal-token',
    action: 'personal-token.issue',
    route: 'POST /api/owner/personal-tokens',
    requestedScopes: ['bench:read', 'grants'],
    requestedBenches: ['syn-bench-1'],
    tokenIdRef: VALID_UUID,
    seatTarget: null,
    appSlug: null,
    appInstance: null,
    fileId: null,
    ticketRef: null,
  });
  assert.deepEqual(scope.verdict, {
    allowed: true,
    outcome: 'allow',
    via: 'owner-session',
    reason: null,
    statusCode: 201,
  });
  assert.deepEqual(issuanceScopeCounts(counters), {
    'owner-personal-token|personal-token.issue|allow|ok': 1,
  });
});

await test('属主个人令牌拒绝与清洗：非规范主体记 unknown，非 UUID 令牌参数与畸形/含秘钥列表项一律清洗', () => {
  const counters = new Map();
  const scope = recordOwnerPersonalTokenIssuance({
    action: 'personal-token.issue',
    route: 'POST /api/owner/personal-tokens',
    verifiedPrincipal: 'admin-token',
    requestedScopes: ['bench:read', 'bad scope with space', FAKE_SECRET_PERSONAL_TOKEN + ' extra', 123, null],
    requestedBenches: ['syn-bench-1', 'x'.repeat(100), 'a\nb'],
    tokenId: FAKE_SECRET_PERSONAL_TOKEN,
    allowed: false,
    outcome: 'deny',
    reason: 'owner-required',
    statusCode: 403,
  }, (s) => allObserved.push(s), counters);

  assertFrozenScope(scope);
  assert.deepEqual(scope.actor, {
    kind: 'unknown',
    principal: null,
    sessionName: null,
    sessionId: null,
    seat: null,
    verified: false,
  });
  assert.deepEqual(scope.target.requestedScopes, ['bench:read']);
  assert.deepEqual(scope.target.requestedBenches, ['syn-bench-1']);
  assert.equal(scope.target.tokenIdRef, null);
  assert.deepEqual(scope.verdict, {
    allowed: false,
    outcome: 'deny',
    via: null,
    reason: 'owner-required',
    statusCode: 403,
  });
  assert.equal(JSON.stringify(scope).includes(FAKE_SECRET_PERSONAL_TOKEN), false);
});

await test('属主个人令牌撤销：合法 UUID 保留、非 UUID 置 null，不记录 scopes/benches', () => {
  const counters = new Map();
  const okRevoke = recordOwnerPersonalTokenIssuance({
    action: 'personal-token.revoke',
    route: 'DELETE /api/owner/personal-tokens/:id',
    verifiedPrincipal: 'user:syn-owner',
    requestedScopes: ['bench:read'],
    requestedBenches: ['syn-bench-1'],
    tokenId: VALID_UUID,
    allowed: true,
    outcome: 'allow',
    statusCode: 204,
  }, (s) => allObserved.push(s), counters);
  const missRevoke = recordOwnerPersonalTokenIssuance({
    action: 'personal-token.revoke',
    route: 'DELETE /api/owner/personal-tokens/:id',
    verifiedPrincipal: 'user:syn-owner',
    tokenId: '../not-a-uuid',
    allowed: false,
    outcome: 'deny',
    reason: 'token-missing',
    statusCode: 404,
  }, (s) => allObserved.push(s), counters);

  assertFrozenScope(okRevoke);
  assertFrozenScope(missRevoke);
  assert.deepEqual(okRevoke.target.requestedScopes, []);
  assert.deepEqual(okRevoke.target.requestedBenches, []);
  assert.equal(okRevoke.target.tokenIdRef, VALID_UUID);
  assert.equal(missRevoke.target.tokenIdRef, null);
  assert.equal(missRevoke.verdict.reason, 'token-missing');
  assert.deepEqual(issuanceScopeCounts(counters), {
    'owner-personal-token|personal-token.revoke|allow|ok': 1,
    'owner-personal-token|personal-token.revoke|deny|token-missing': 1,
  });
});

// ---------- 2. 席位换票 ----------
await test('席位换票放行：验签通过后记 verified seat actor 与非保密 token_ref，不冒充人主体', () => {
  const counters = new Map();
  const scope = recordSeatTokenIssuance({
    seatTarget: { host: 'a1b2c3d4', seatId: 'syn-dev' },
    sessionId: 19,
    tokenRef: 'st_ref_0001',
    allowed: true,
    outcome: 'allow',
    statusCode: 200,
  }, (s) => allObserved.push(s), counters);

  assertFrozenScope(scope);
  assert.deepEqual(scope.actor, {
    kind: 'seat',
    principal: null,
    sessionName: null,
    sessionId: 19,
    seat: { host: 'a1b2c3d4', seatId: 'syn-dev' },
    verified: true,
  });
  assert.deepEqual(scope.target.seatTarget, { host: 'a1b2c3d4', seatId: 'syn-dev' });
  assert.equal(scope.target.ticketRef, 'st_ref_0001');
  assert.deepEqual(scope.verdict, {
    allowed: true,
    outcome: 'allow',
    via: 'seat-signature',
    reason: null,
    statusCode: 200,
  });
});

await test('席位换票拒绝/限频/坏请求：未验签或被拒一律 actor=unknown（绝不把自报 host/seat 当 verified actor），且不记 ticketRef', () => {
  const counters = new Map();
  const refused = recordSeatTokenIssuance({
    seatTarget: { host: 'deadbeef', seatId: 'forged-seat' },
    sessionId: 99,
    tokenRef: 'should-not-record',
    allowed: false,
    outcome: 'deny',
    reason: 'bad-sig',
    statusCode: 401,
  }, (s) => allObserved.push(s), counters);
  const badReq = recordSeatTokenIssuance({
    allowed: false,
    outcome: 'deny',
    reason: 'bad-request',
    statusCode: 400,
  }, (s) => allObserved.push(s), counters);
  const rateLimited = recordSeatTokenIssuance({
    seatTarget: { host: 'a1b2c3d4', seatId: 'syn-dev' },
    allowed: false,
    outcome: 'deny',
    reason: 'rate-limited',
    statusCode: 429,
  }, (s) => allObserved.push(s), counters);

  for (const s of [refused, badReq, rateLimited]) {
    assertFrozenScope(s);
    assert.equal(s.actor.kind, 'unknown');
    assert.equal(s.actor.verified, false);
    assert.equal(s.actor.seat, null);
    assert.equal(s.actor.sessionId, null);
    assert.equal(s.target.ticketRef, null);
    assert.equal(s.verdict.via, null);
  }
  assert.deepEqual(refused.target.seatTarget, { host: 'deadbeef', seatId: 'forged-seat' });
  assert.equal(badReq.target.seatTarget, null);
  assert.deepEqual(issuanceScopeCounts(counters), {
    'a2a-seat-token|seat-token.exchange|deny|bad-sig': 1,
    'a2a-seat-token|seat-token.exchange|deny|bad-request': 1,
    'a2a-seat-token|seat-token.exchange|deny|rate-limited': 1,
  });
});

// ---------- 3. MCP 附件短时下载票 ----------
await test('MCP 下载票发票允许（网关开）：记 mcp-session、稳定台实例、fileId 与非保密 ticket_ref', () => {
  const counters = new Map();
  const scope = recordMcpDownloadTicketIssuance({
    action: 'download-ticket.issue',
    owner: { sessionId: 7, session: 'syn-reader-agent' },
    appSlug: SYN_APP.slug,
    app: SYN_APP,
    fileId: 101,
    ticketRef: 'dl_ref_abc123',
    allowed: true,
    outcome: 'allow',
    statusCode: 200,
  }, (s) => allObserved.push(s), counters);

  assertFrozenScope(scope);
  assert.deepEqual(scope.actor, {
    kind: 'mcp-session',
    principal: null,
    sessionName: 'syn-reader-agent',
    sessionId: 7,
    seat: null,
    verified: true,
  });
  assert.equal(scope.target.appSlug, 'syn-app-a');
  assert.deepEqual(scope.target.appInstance, { appId: 42, slug: 'syn-app-a', kind: 'app', status: 'active' });
  assert.equal(scope.target.fileId, 101);
  assert.equal(scope.target.ticketRef, 'dl_ref_abc123');
  assert.deepEqual(scope.verdict, {
    allowed: true,
    outcome: 'allow',
    via: 'mcp-grant',
    reason: null,
    statusCode: 200,
  });
});

await test('MCP 下载票发票（网关关）：记 anonymous-gateway-off（verified=false）且 via=gateway-off', () => {
  const scope = recordMcpDownloadTicketIssuance({
    action: 'download-ticket.issue',
    owner: { sessionId: null, session: null },
    appSlug: SYN_APP.slug,
    app: SYN_APP,
    fileId: 102,
    ticketRef: 'dl_ref_local',
    allowed: true,
    outcome: 'allow',
    statusCode: 200,
  }, (s) => allObserved.push(s), new Map());

  assertFrozenScope(scope);
  assert.equal(scope.actor.kind, 'anonymous-gateway-off');
  assert.equal(scope.actor.verified, false);
  assert.equal(scope.verdict.via, 'gateway-off');
});

await test('MCP 下载票拒绝路径：owner 未过门不关联 appInstance；跨台/不存在文件 404 与撤票未命中均准确记录', () => {
  const counters = new Map();
  const badOwner = recordMcpDownloadTicketIssuance({
    action: 'download-ticket.issue',
    owner: null,
    appSlug: SYN_APP.slug,
    app: SYN_APP,
    fileId: 101,
    allowed: false,
    outcome: 'deny',
    reason: 'invalid-owner',
    statusCode: 403,
  }, (s) => allObserved.push(s), counters);
  const notFound = recordMcpDownloadTicketIssuance({
    action: 'download-ticket.issue',
    owner: { sessionId: 7, session: 'syn-reader-agent' },
    appSlug: SYN_APP.slug,
    app: SYN_APP,
    fileId: 999,
    allowed: false,
    outcome: 'deny',
    reason: 'file-not-found',
    statusCode: 404,
  }, (s) => allObserved.push(s), counters);
  const revokeMiss = recordMcpDownloadTicketIssuance({
    action: 'download-ticket.revoke',
    owner: { sessionId: 7, session: 'syn-reader-agent' },
    appSlug: SYN_APP.slug,
    app: SYN_APP,
    ticketRef: 'dl_other_ref',
    allowed: false,
    outcome: 'deny',
    reason: 'ticket-not-revoked',
    statusCode: 200,
  }, (s) => allObserved.push(s), counters);

  assertFrozenScope(badOwner);
  assertFrozenScope(notFound);
  assertFrozenScope(revokeMiss);
  assert.equal(badOwner.actor.kind, 'unknown');
  assert.equal(badOwner.target.appInstance, null);
  assert.equal(badOwner.verdict.statusCode, 403);
  assert.equal(notFound.actor.kind, 'mcp-session');
  assert.deepEqual(notFound.target.appInstance, { appId: 42, slug: 'syn-app-a', kind: 'app', status: 'active' });
  assert.equal(notFound.verdict.reason, 'file-not-found');
  assert.equal(revokeMiss.target.action, 'download-ticket.revoke');
  assert.equal(revokeMiss.verdict.reason, 'ticket-not-revoked');
  assert.deepEqual(issuanceScopeCounts(counters), {
    'mcp-download-ticket|download-ticket.issue|deny|invalid-owner': 1,
    'mcp-download-ticket|download-ticket.issue|deny|file-not-found': 1,
    'mcp-download-ticket|download-ticket.revoke|deny|ticket-not-revoked': 1,
  });
});

// ---------- 4. 真实路由接线行为等价检验（隔离临时 DATA_DIR + 合成 HttpService，零真实库/网络依赖） ----------
mkdirSync(join(process.cwd(), 'tmp'), { recursive: true });
const isolatedDataDir = mkdtempSync(join(process.cwd(), 'tmp', 'issuance-scope-unit-'));
process.env.DATA_DIR = isolatedDataDir;
try {
  const { registerPersonalTokenRoutes } = await import('../server/src/routes/owner-personal-tokens.ts');
  const { registerSeatTokenRoutes, SEAT_TOKEN_PER_SOURCE_10MIN } = await import('../server/src/routes/seat-token.ts');

  function makeFakeHttpApp() {
    const routes = new Map();
    const register = (method) => (path, _meta, ...handlers) => {
      routes.set(`${method} ${path}`, handlers);
    };
    return {
      routes,
      get: register('GET'),
      post: register('POST'),
      delete: register('DELETE'),
    };
  }

  async function invokeRoute(app, key, reqInit) {
    const handlers = app.routes.get(key);
    assert.ok(handlers && handlers.length > 0, `route registered: ${key}`);
    const headers = Object.fromEntries(Object.entries(reqInit.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const resHeaders = {};
    let statusCode = 200;
    let body;
    let ended = false;
    const req = {
      method: key.split(' ')[0],
      path: reqInit.path ?? key.split(' ')[1],
      params: reqInit.params ?? {},
      query: reqInit.query ?? {},
      body: reqInit.body ?? {},
      headers,
      socket: { remoteAddress: reqInit.remoteAddress ?? '127.0.0.1' },
      secure: !!reqInit.secure,
      get(name) { return headers[String(name).toLowerCase()]; },
    };
    const res = {
      set(k, v) { resHeaders[String(k).toLowerCase()] = String(v); return this; },
      vary(v) { resHeaders.vary = v; return this; },
      status(c) { statusCode = c; return this; },
      json(b) { body = b; ended = true; return this; },
      end() { ended = true; return this; },
    };
    let nextErr = null;
    for (const h of handlers) {
      await new Promise((resolve) => {
        const done = (err) => { if (err) nextErr = err; resolve(); };
        const ret = h(req, res, done);
        if (ret && typeof ret.then === 'function') ret.then(() => resolve(), done);
        else setImmediate(resolve);
      });
      if (ended || nextErr) break;
    }
    return { statusCode, resHeaders, body, nextErr };
  }

  await test('路由接线等价：registerPersonalTokenRoutes 跨站/带 Authorization/带 X-Admin-Token 保持原 403 且产出 attributionOnly 归属记录', async () => {
    const app = makeFakeHttpApp();
    const observed = [];
    registerPersonalTokenRoutes(app, () => false, { onIssuanceScope: (s) => observed.push(s) });

    const r1 = await invokeRoute(app, 'POST /api/owner/personal-tokens', {
      headers: { host: '127.0.0.1:3456', 'sec-fetch-site': 'cross-site', origin: 'https://evil.invalid' },
      body: { scopes: ['bench:read'], benches: ['syn-1'] },
    });
    assert.equal(r1.statusCode, 403);
    assert.equal(r1.body?.error, 'personal_token_owner_session_required');
    assert.equal(r1.resHeaders['cache-control'], 'private, no-store');
    assert.equal(r1.resHeaders.vary, 'Cookie');

    const r2 = await invokeRoute(app, 'DELETE /api/owner/personal-tokens/:id', {
      params: { id: VALID_UUID },
      headers: { host: '127.0.0.1:3456', 'sec-fetch-site': 'same-origin', authorization: `Bearer ${FAKE_SECRET_PERSONAL_TOKEN}` },
    });
    assert.equal(r2.statusCode, 403);
    assert.equal(r2.body?.error, 'personal_token_owner_session_required');

    assert.equal(observed.length, 2);
    assertFrozenScope(observed[0]);
    assertFrozenScope(observed[1]);
    assert.equal(observed[0].target.action, 'personal-token.issue');
    assert.equal(observed[0].verdict.reason, 'owner-session-required');
    assert.equal(observed[1].target.action, 'personal-token.revoke');
    assert.equal(observed[1].target.tokenIdRef, VALID_UUID);
    assert.equal(JSON.stringify(observed).includes(FAKE_SECRET_PERSONAL_TOKEN), false);
  });

  await test('路由接线等价：registerSeatTokenRoutes 畸形请求 400 与来源限频 429 保持原响应并产出 attributionOnly 归属记录', async () => {
    const app = makeFakeHttpApp();
    const observed = [];
    let fakeNow = 1_700_000_000_000;
    registerSeatTokenRoutes(app, {
      audiences: () => ['https://market.example.invalid'],
      adminGuard: () => true,
      now: () => fakeNow,
      onIssuanceScope: (s) => observed.push(s),
    });

    // 连续发送 SEAT_TOKEN_PER_SOURCE_10MIN 次畸形请求（均 400），第 +1 次触发来源限频 429
    for (let i = 0; i < SEAT_TOKEN_PER_SOURCE_10MIN; i++) {
      const r = await invokeRoute(app, 'POST /api/a2a/seat-token', {
        remoteAddress: '198.51.100.77',
        body: { v: 1, bad: true },
      });
      assert.equal(r.statusCode, 400);
      assert.equal(r.body?.error, 'seat_token_bad_request');
      assert.equal(r.resHeaders['cache-control'], 'no-store');
    }
    const limited = await invokeRoute(app, 'POST /api/a2a/seat-token', {
      remoteAddress: '198.51.100.77',
      body: { v: 1, bad: true },
    });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.body?.error, 'seat_token_rate_limited');
    assert.ok(Number(limited.resHeaders['retry-after']) >= 1);

    assert.equal(observed.length, SEAT_TOKEN_PER_SOURCE_10MIN + 1);
    assertFrozenScope(observed[0]);
    assertFrozenScope(observed.at(-1));
    assert.equal(observed[0].verdict.reason, 'bad-request');
    assert.equal(observed[0].verdict.statusCode, 400);
    assert.equal(observed.at(-1).verdict.reason, 'per-source');
    assert.equal(observed.at(-1).verdict.statusCode, 429);
    assert.equal(observed.at(-1).actor.kind, 'unknown');
  });
} finally {
  rmSync(isolatedDataDir, { recursive: true, force: true });
}

// ---------- 5. 脱敏与计数有界不变式 ----------
await test('全局脱敏与计数有界：所有已观测记录零凭据/路径泄露，计数表上限 512 不无限增长', () => {
  const dump = JSON.stringify(allObserved);
  assert.equal(dump.includes(FAKE_SECRET_PERSONAL_TOKEN), false);
  assert.equal(dump.includes(FAKE_SECRET_DOWNLOAD_TICKET), false);
  assert.equal(dump.includes(FAKE_STORAGE_PATH), false);

  const bounded = new Map();
  for (let i = 0; i < 600; i++) {
    recordSeatTokenIssuance({
      allowed: false,
      outcome: 'deny',
      reason: `syn-reason-${i}`,
      statusCode: 401,
    }, undefined, bounded);
  }
  const snapshot = issuanceScopeCounts(bounded);
  assert.equal(Object.keys(snapshot).length, 512);
  assert.equal(Object.keys(snapshot).some((k) => k.includes('user:') || k.includes('wmu_')), false);
});

console.log(`\nissuance-read-scope-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
