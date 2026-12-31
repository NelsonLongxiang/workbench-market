/**
 * 知识树 Cordis 域插件全量自测（零框架 Node 脚本，隔离临时数据目录）：
 *   1. 数学与质数引擎：d=0..24 离线精确表 + d=25..60 近似单调递增（含 24→25 不倒退），冷算 0..60 每层 < 5ms；
 *   2. Cordis 服务与基础规则：懒初始化登记、元领域维护、并发破层串行、无上限生长、检索；
 *   3. 字数超限拒收：name / term / definition / meta 超长回 400 并点名字段与上限，绝不悄悄截断；
 *   4. 写中断恢复：在 domain / knowledge / growth 每一步后模拟掐断 + 重启核账 + 同请求续写完成、零重复；
 *   5. 撤回与恢复：词条撤回/恢复、有子分叉拒撤、同层顶替破层节点、撤唯一最深层退年轮并留「撤回」流水、管理员恢复；
 *   6. 超过 5,000 行分页：灌 5,001 个领域，核对总数、重名检查、挂父领域与贡献榜全对（不悄悄少算）；
 *   7. 真实 HTTP 鉴权、撤回/恢复与收回权限后写/读立即 403。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;

if (process.argv.includes('--direct-meta-guard')) {
  const { createRequire } = await import('node:module');
  const express = createRequire(join(ROOT, 'server', 'package.json'))('express');
  const { createServer } = await import('node:http');
  const { svc: directSvc } = await import('../server/src/context.ts');
  const roles = await import('../server/src/roles.ts');
  const { MCP_TOOLS } = await import('../server/src/mcp-tools.ts');
  const { installBuiltinJudge } = await import('../server/src/judgment.ts');
  const { registerKnowledgeTreeRoutes } = await import('../server/src/routes/knowledge-tree.ts');
  installBuiltinJudge();
  const snap = JSON.parse(readFileSync(join(ROOT, 'surfaces', 'actions.json'), 'utf8'));
  const catalog = new Map(MCP_TOOLS.map((t) => [t.name, t.category]));
  for (const line of snap.apps.flat()) {
    const m = /->\s+([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/.exec(line);
    if (m) catalog.set(m[1], m[2]);
    for (const r of String(line).matchAll(/细分：([a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)\s+(read|write|decide|admin)/g)) catalog.set(r[1], r[2]);
  }
  directSvc('grants').setRoles(roles.buildRoles(roles.INITIAL_ORG_ROLES, catalog));
  const app = express();
  app.use(express.json());
  const httpSvc = {
    get: (p, _m, h) => app.get(p, h),
    post: (p, _m, h) => app.post(p, h),
    put: (p, _m, h) => app.put(p, h),
    patch: (p, _m, h) => app.patch(p, h),
  };
  registerKnowledgeTreeRoutes(httpSvc, {
    wrap: (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next),
    adminTokenOk: (req) => req.headers['x-admin-token'] === 'direct-admin-tok',
    devOriginOk: () => false,
  });
  const srv = createServer(app);
  const port = Number(process.env.PORT);
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  try {
    const rMemberRead = await fetch(`http://127.0.0.1:${port}/api/knowledge-tree/state`, {
      headers: { cookie: `session_id=${SESSIONS.alpha}`, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(rMemberRead.status, 200, `直挂路由普通成员 GET /state 应 200，实际 ${rMemberRead.status}`);

    const rMember = await fetch(`http://127.0.0.1:${port}/api/knowledge-tree/meta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', cookie: `session_id=${SESSIONS.alpha}`, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ id: 'meta-direct-denied', name: '直连越权', category: '测试', meta_term: '越权', meta_def: '普通成员不能改元领域', status: 'active' }),
    });
    const jMember = await rMember.json();
    assert.equal(rMember.status, 403, `直挂路由普通成员 PUT /meta 应 403，实际 ${rMember.status}`);
    assert.equal(jMember.error, 'knowledge_tree_meta_admin_only');

    const rAdmin = await fetch(`http://127.0.0.1:${port}/api/knowledge-tree/meta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-admin-token': 'direct-admin-tok', 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ id: 'meta-direct-ok', name: '直连管理', category: '测试', meta_term: '放行', meta_def: '管理员可维护元领域', status: 'active' }),
    });
    assert.equal(rAdmin.status, 200, `直挂路由管理员 PUT /meta 应 200，实际 ${rAdmin.status}: ${await rAdmin.text()}`);
  } finally {
    srv.close();
  }
  process.exit(0);
}

const dataDir = mkdtempSync(join(tmpdir(), 'wm-ktree-test-'));
process.env.WM_DATA_DIR = dataDir;
process.env.DATA_DIR = dataDir;

const { depthFormula, milestoneOf, realRingsFormula, isPrimeBig, EXACT_DEPTH_TABLE } = await import('../server/src/knowledge-tree-math.ts');
const { svc } = await import('../server/src/context.ts');
const { getBench } = await import('../server/src/services/bench-registry.ts');
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
const { KNOWLEDGE_TREE_BENCH, SELF_RESTORE_WINDOW_MS } = await import('../server/src/services/knowledge-tree.ts');

async function reqJson(base, path, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function runHttpAuthSuite() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const httpData = join(dataDir, 'http-data');
  const httpHome = join(dataDir, 'http-home');
  mkdirSync(httpData, { recursive: true });
  mkdirSync(httpHome, { recursive: true });
  const ADMIN_TOKEN = 'synthetic-ktree-admin-token';
  const REMOTE = { 'x-forwarded-for': '192.0.2.64' };
  const alphaCookie = { ...REMOTE, cookie: `session_id=${SESSIONS.alpha}`, 'sec-fetch-site': 'same-origin' };
  const betaCookie = { ...REMOTE, cookie: `session_id=${SESSIONS.beta}`, 'sec-fetch-site': 'same-origin' };
  const adminHdr = { ...REMOTE, 'x-admin-token': ADMIN_TOKEN };

  const child = spawn(
    process.execPath,
    ['--import', PRELOAD, join(ROOT, 'server', 'src', 'index.ts')],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(port),
        HOST: '127.0.0.1',
        DATA_DIR: httpData,
        WM_DATA_DIR: httpData,
        HOME: httpHome,
        ADMIN_TOKEN,
        WM_LOGIN_GATE: 'off',
        WM_DEV_ORIGIN: '1',
        IDENTITY_SEAM_ROOT: ROOT,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr?.on('data', (d) => { stderr += String(d); });

  try {
    const deadline = Date.now() + 20_000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, `隔离服务启动超时: ${stderr.slice(-400)}`);

    // 未登录：读与共养写 401，管理写经总门 403
    for (const [m, p, b, expectStatus] of [
      ['GET', '/api/knowledge-tree/state', undefined, 401],
      ['GET', '/api/knowledge-tree/tree', undefined, 401],
      ['POST', '/api/knowledge-tree/branches', { parent_id: 0, name: 'x', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }] }, 401],
      ['POST', '/api/knowledge-tree/knowledge', { domain_id: 1, term: 'a', definition: 'b' }, 401],
      ['POST', '/api/knowledge-tree/domains/1/withdraw', {}, 401],
      ['POST', '/api/knowledge-tree/knowledge/1/withdraw', {}, 401],
      ['PUT', '/api/knowledge-tree/meta', { id: 'meta-x', name: 'x', category: 'c', meta_term: 't', meta_def: 'd', status: 'active' }, 403],
      ['POST', '/api/knowledge-tree/domains/1/restore', {}, 401],
      ['POST', '/api/knowledge-tree/knowledge/1/restore', {}, 401],
    ]) {
      const r = await reqJson(base, p, { method: m, headers: REMOTE, body: b });
      assert.equal(r.status, expectStatus, `匿名 ${m} ${p} 应回 ${expectStatus}，实际 ${r.status}`);
    }

    // 三处同源检查：(1) sec-fetch-site=cross-site 拒 403；(2) 非本站 Origin 头拒 403；(3) 开启 WM_DEV_ORIGIN=1 且本机回环时 5173 dev 源放行 200（远程伪造 5173 仍拒 403）
    const cross = await reqJson(base, '/api/knowledge-tree/state', {
      headers: { ...REMOTE, cookie: `session_id=${SESSIONS.alpha}`, 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(cross.status, 403);
    assert.equal(cross.json.error, 'knowledge_tree_cross_origin_denied');

    const crossOrigin = await reqJson(base, '/api/knowledge-tree/state', {
      headers: { ...REMOTE, cookie: `session_id=${SESSIONS.alpha}`, origin: 'https://evil.example' },
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(crossOrigin.json.error, 'knowledge_tree_cross_origin_denied');

    const remoteDevOrigin = await reqJson(base, '/api/knowledge-tree/state', {
      headers: { ...REMOTE, cookie: `session_id=${SESSIONS.alpha}`, origin: 'http://localhost:5173' },
    });
    assert.equal(remoteDevOrigin.status, 403);
    assert.equal(remoteDevOrigin.json.error, 'knowledge_tree_cross_origin_denied');

    const localDevOrigin = await reqJson(base, '/api/knowledge-tree/state', {
      headers: { cookie: `session_id=${SESSIONS.alpha}`, origin: 'http://localhost:5173' },
    });
    assert.equal(localDevOrigin.status, 200);

    // 超长字数回 400（不截断）
    const tooLong = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: adminHdr,
      body: { parent_id: 0, name: '超'.repeat(81), meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }] },
    });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.json.error, 'text_too_long');
    assert.equal(tooLong.json.max_length, 80);

    // 普通成员 alpha 不能直接 POST /branches（403 branch_approval_required），必须提交待审分叉再由管理员同意；
    // 同意后领域记在 alpha 名下：beta 不能撤 alpha 的领域；alpha 能撤自己的；管理员能恢复
    const st1 = await reqJson(base, '/api/knowledge-tree/state', { headers: alphaCookie });
    assert.equal(st1.status, 200);
    assert.equal(st1.json.can.contribute, true);
    assert.equal(st1.json.can.manage_meta, false);
    assert.equal(st1.json.can.direct_branch, false);

    const directDenied = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: 'HTTP 绕过直建', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }] },
    });
    assert.equal(directDenied.status, 403);
    assert.equal(directDenied.json.error, 'branch_approval_required');

    const prop1 = await reqJson(base, '/api/knowledge-tree/proposals', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: 'HTTP 验证分支', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '统一判定', definition: '所有写操作都经 judge 裁定。' }], why: '验证成员提交分叉再由管理员审批' },
    });
    assert.equal(prop1.status, 201);
    const br1 = await reqJson(base, `/api/knowledge-tree/proposals/${prop1.json.proposal.id}/approve`, {
      method: 'POST',
      headers: adminHdr,
      body: {},
    });
    assert.equal(br1.status, 200);
    const domainId = br1.json.domain.id;

    const kn1 = await reqJson(base, '/api/knowledge-tree/knowledge', {
      method: 'POST',
      headers: alphaCookie,
      body: { domain_id: domainId, term: '最小权限', definition: '收回授予后立刻失去写能力。' },
    });
    assert.equal(kn1.status, 201);

    const betaWithdraw = await reqJson(base, `/api/knowledge-tree/domains/${domainId}/withdraw`, { method: 'POST', headers: betaCookie, body: {} });
    assert.equal(betaWithdraw.status, 403, `非本人普通成员撤回他人领域应 403，实际 ${betaWithdraw.status}`);

    const alphaWithdraw = await reqJson(base, `/api/knowledge-tree/domains/${domainId}/withdraw`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(alphaWithdraw.status, 200);
    assert.equal(alphaWithdraw.json.state.max_depth, 0);
    assert.equal(alphaWithdraw.json.rollback_event?.event_type, 'withdraw');

    // 其他普通成员 beta 不能恢复 alpha 撤回的领域（403）
    const betaRestore = await reqJson(base, `/api/knowledge-tree/domains/${domainId}/restore`, { method: 'POST', headers: betaCookie, body: {} });
    assert.equal(betaRestore.status, 403);

    // 本人 alpha 5 分钟内可以自助撤销恢复自己的领域（200）
    const selfRestore = await reqJson(base, `/api/knowledge-tree/domains/${domainId}/restore`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(selfRestore.status, 200);
    assert.equal(selfRestore.json.state.max_depth, 1);

    // 词条撤回后：beta 不能恢复，alpha 5 分钟内可自助撤销恢复
    const entryId = kn1.json.entry.id;
    const alphaWithdrawEntry = await reqJson(base, `/api/knowledge-tree/knowledge/${entryId}/withdraw`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(alphaWithdrawEntry.status, 200);
    const betaRestoreEntry = await reqJson(base, `/api/knowledge-tree/knowledge/${entryId}/restore`, { method: 'POST', headers: betaCookie, body: {} });
    assert.equal(betaRestoreEntry.status, 403);
    const selfRestoreEntry = await reqJson(base, `/api/knowledge-tree/knowledge/${entryId}/restore`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(selfRestoreEntry.status, 200);

    // 再次撤回领域由管理员恢复（验证管理员路径仍正常）
    assert.equal((await reqJson(base, `/api/knowledge-tree/domains/${domainId}/withdraw`, { method: 'POST', headers: alphaCookie, body: {} })).status, 200);
    const adminRestore = await reqJson(base, `/api/knowledge-tree/domains/${domainId}/restore`, { method: 'POST', headers: adminHdr, body: {} });
    assert.equal(adminRestore.status, 200);
    assert.equal(adminRestore.json.state.max_depth, 1);

    const metaByMember = await reqJson(base, '/api/knowledge-tree/meta', {
      method: 'PUT',
      headers: alphaCookie,
      body: { id: 'meta-denied', name: '越权元领域', category: '测试', meta_term: '越权', meta_def: '普通成员不该改元领域', status: 'active' },
    });
    assert.equal(metaByMember.status, 403);

    // 有权时提的一份，留到只剩「看」以后再撤
    const propLeft = await reqJson(base, '/api/knowledge-tree/proposals', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: '收权之前提的', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '留着', definition: '等收权以后再撤。' }], why: '验证收权后撤不了' },
    });
    assert.equal(propLeft.status, 201);

    // 收回 user:alpha 授予后，写与读接口立即 403
    const grantsList = await reqJson(base, '/api/grants?principal=user%3Aalpha', { headers: adminHdr });
    const activeGrants = (grantsList.json.grants ?? grantsList.json.items ?? []).filter((g) => g.status === 'active');
    assert.ok(activeGrants.length >= 1);
    for (const g of activeGrants) {
      const rev = await reqJson(base, `/api/grants/${g.id}/revoke`, {
        method: 'POST',
        headers: adminHdr,
        body: { reason: '自测：收回权限验证知识树接口拒掉' },
      });
      assert.equal(rev.status, 200);
    }

    assert.equal((await reqJson(base, '/api/knowledge-tree/branches', { method: 'POST', headers: alphaCookie, body: { parent_id: 0, name: '收回后分叉', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '被拒', definition: '应 403' }] } })).status, 403);
    assert.equal((await reqJson(base, '/api/knowledge-tree/knowledge', { method: 'POST', headers: alphaCookie, body: { domain_id: domainId, term: '被拒词条', definition: '应 403' } })).status, 403);
    assert.equal((await reqJson(base, '/api/knowledge-tree/state', { headers: alphaCookie })).status, 403);

    // 只授只读角色（仅 knowledge-tree.read）：可读 200，新建分叉 / 写词条 / 撤回领域 / 撤回词条 / 撤回自己提的分叉申请均须 403
    const localAdminHdr = { 'x-admin-token': ADMIN_TOKEN };
    const cpRole = await reqJson(base, '/api/roles/guest/copy', { method: 'POST', headers: localAdminHdr, body: { id: 'ktree-reader', name: '合成·知识树只读' } });
    assert.ok(cpRole.status === 200 || cpRole.status === 201, `复制只读角色失败: ${cpRole.status} ${JSON.stringify(cpRole.json)}`);
    const putRole = await reqJson(base, '/api/roles/ktree-reader', { method: 'PUT', headers: localAdminHdr, body: { permissions: [{ actions: ['knowledge-tree.read'] }] } });
    assert.equal(putRole.status, 200, `配置只读角色失败: ${putRole.status} ${JSON.stringify(putRole.json)}`);
    const appRole = await reqJson(base, '/api/roles/ktree-reader/approve', { method: 'POST', headers: localAdminHdr, body: {} });
    assert.ok(appRole.status === 200 || (appRole.status === 409 && appRole.json?.error === 'nothing_pending'), `批准只读角色失败: ${appRole.status} ${JSON.stringify(appRole.json)}`);
    const grRead = await reqJson(base, '/api/grants', { method: 'POST', headers: localAdminHdr, body: { principal: 'user:alpha', role: 'ktree-reader', scope: '*', reason: '自测：只读不可写' } });
    assert.ok(grRead.status === 200 || grRead.status === 201, `创建只读授予失败: ${grRead.status} ${JSON.stringify(grRead.json)}`);
    const readGrantId = grRead.json.grant?.id ?? grRead.json.id;
    assert.equal((await reqJson(base, `/api/grants/${readGrantId}/submit`, { method: 'POST', headers: localAdminHdr, body: {} })).status, 200);
    assert.equal((await reqJson(base, `/api/grants/${readGrantId}/approve`, { method: 'POST', headers: localAdminHdr, body: {} })).status, 200);

    const roState = await reqJson(base, '/api/knowledge-tree/state', { headers: alphaCookie });
    assert.equal(roState.status, 200);
    assert.equal(roState.json.can.contribute, false);
    assert.equal(roState.json.can.branch_create, false);
    assert.equal(roState.json.can.knowledge_write, false);

    const roBranch = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: '只读试图分叉', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '被拒', definition: '应 403' }] },
    });
    assert.equal(roBranch.status, 403);
    assert.equal(roBranch.json.error, 'knowledge_tree_forbidden');

    const roKnow = await reqJson(base, '/api/knowledge-tree/knowledge', {
      method: 'POST',
      headers: alphaCookie,
      body: { domain_id: domainId, term: '只读试图写词', definition: '应 403' },
    });
    assert.equal(roKnow.status, 403);
    assert.equal(roKnow.json.error, 'knowledge_tree_forbidden');

    const roWithdrawDom = await reqJson(base, `/api/knowledge-tree/domains/${domainId}/withdraw`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(roWithdrawDom.status, 403);
    assert.equal(roWithdrawDom.json.error, 'knowledge_tree_forbidden');

    const roWithdrawKnow = await reqJson(base, `/api/knowledge-tree/knowledge/${entryId}/withdraw`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(roWithdrawKnow.status, 403);
    assert.equal(roWithdrawKnow.json.error, 'knowledge_tree_forbidden');

    const roWithdrawProp = await reqJson(base, `/api/knowledge-tree/proposals/${propLeft.json.proposal.id}/withdraw`, { method: 'POST', headers: alphaCookie, body: {} });
    assert.equal(roWithdrawProp.status, 403, '只剩「看」的，自己提的也撤不了');
    assert.equal(roWithdrawProp.json.error, 'knowledge_tree_forbidden');

    const metaByAdmin = await reqJson(base, '/api/knowledge-tree/meta', {
      method: 'PUT',
      headers: adminHdr,
      body: { id: 'meta-http-check', name: '治理核验', category: '系统元领域', meta_term: '权限即时生效', meta_def: '收回授予立即阻断写入。', status: 'active' },
    });
    assert.equal(metaByAdmin.status, 200);
    console.log('✓ HTTP 鉴权、超长 400、撤回/恢复与收回授予后写/读立即 403 全部通过');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
}

/** 脱离 index.ts 全局管理门，直接挂载 registerKnowledgeTreeRoutes，核验 PUT /meta 路由内 knowledge-tree.meta-manage 管理员判定 */
async function runDirectRouteMetaGuardSuite() {
  const directPort = await freePort();
  const directData = join(dataDir, 'direct-route-data');
  mkdirSync(directData, { recursive: true });
  const child = spawn(
    process.execPath,
    ['--import', PRELOAD, fileURLToPath(import.meta.url), '--direct-meta-guard'],
    {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test', PORT: String(directPort), HOST: '127.0.0.1', DATA_DIR: directData, WM_DATA_DIR: directData, IDENTITY_SEAM_ROOT: ROOT },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let out = '';
  child.stdout?.on('data', (d) => { out += String(d); });
  child.stderr?.on('data', (d) => { out += String(d); });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 0, `直挂路由 PUT /meta 守卫核验失败 (rc=${code}): ${out}`);
  console.log('✓ 直挂路由 PUT /meta 路由内管理员判定核验通过（普通成员 403 knowledge_tree_meta_admin_only，管理员 200）');
}

try {
  // 1. 数学引擎：d=0..60 逐层冷计算取 5 次中位数 < 5ms，0..24 精确，25..60 近似且严格单调递增（含 24→25）
  let prevRings = 0n;
  let maxMs = 0;
  for (let d = 0; d <= 60; d++) {
    const samples = [];
    let f;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      f = depthFormula(d, { noCache: true });
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const ms = samples[2];
    if (ms > maxMs) maxMs = ms;
    assert.ok(ms < 5, `第 ${d} 层冷算 5 次中位数耗时 ${ms.toFixed(2)}ms 超过 5ms 上限（samples=${samples.map((x) => x.toFixed(2)).join(',')}）`);
    const r = BigInt(f.rings_total);
    assert.ok(r > prevRings, `第 ${d} 层年轮未递增：${r} <= ${prevRings}`);
    if (d <= 24) {
      assert.equal(f.exact, true);
      assert.equal(f.sum_value, EXACT_DEPTH_TABLE[d].sum);
      assert.equal(f.rings_total, EXACT_DEPTH_TABLE[d].rings);
    } else {
      assert.equal(f.exact, false);
    }
    if (d <= 12) {
      assert.equal(isPrimeBig(BigInt(f.last_prime)), true);
      assert.equal(isPrimeBig(BigInt(f.next_prime)), true);
    }
    prevRings = r;
  }
  assert.equal(milestoneOf('23').current.rings, 23);
  assert.equal(milestoneOf('3565').current.rings, 2300);
  // 实长年轮四组锚点：0 条 23 圈，100 条 42 圈，300 条 76 圈，1,000 条 180 圈
  assert.equal(realRingsFormula(0, 0).rings_total, '23');
  assert.equal(realRingsFormula(40, 60).rings_total, '42');
  assert.equal(realRingsFormula(100, 200).rings_total, '76');
  assert.equal(realRingsFormula(300, 700).rings_total, '180');
  assert.equal(realRingsFormula(0, 0).sum_value, 84);
  assert.equal(realRingsFormula(0, 0).next_prime, '89');
  console.log('✓ 实长年轮 4 组基准（0→23, 100→42, 300→76, 1000→180）校验通过');
  console.log(`✓ 数学引擎 d=0..60 冷算单调校验通过（单层最慢 5 次中位数 ${maxMs.toFixed(3)}ms < 5ms，0..24 精确，25..60 近似单调）`);

  // 2. 服务初始化与字数超限拒收（绝不悄悄截断）
  const service = svc('knowledgeTree');
  const initState = await service.getState();
  assert.equal(initState.max_depth, 0);
  assert.equal(initState.formula.rings_total, '23');
  assert.ok(getBench(KNOWLEDGE_TREE_BENCH));

  // 2b. 变异守卫：① createBranch 跨过质数时 real_rings_added > 0；② state.milestone 用的是实长年轮，不是按层数算的圈数
  // 当前 0 领域 0 词条（基数 84，下个质数 89，需要 +5 个写入跨过 89）：
  // 建 4 层单链（每层 1 域 + 1 词条，共 4 域 + 4 词条 = 8 写入，合值 92，实长 24 圈；按层数算第 4 层是 179 圈）
  let prevChainParent = 0;
  let sawRealRingsJump = false;
  const createdChainIds = [];
  for (let d = 1; d <= 4; d++) {
    const br = await service.createBranch(
      {
        parent_id: prevChainParent,
        name: `实长里程碑探针第${d}层`,
        meta_domain_id: 'meta-evolution',
        initial_knowledge: [{ term: `探针词${d}`, definition: `第 ${d} 层探针解释` }],
      },
      { by: 'user:alice', name: 'Alice' },
    );
    assert.equal(br.ok, true);
    if (br.real_rings_added > 0) sawRealRingsJump = true;
    prevChainParent = br.domain.id;
    createdChainIds.push(br.domain.id);
  }
  assert.equal(sawRealRingsJump, true, '新增分叉跨过质数 89 时应答 real_rings_added 必须大于 0');
  const probeState = await service.getState();
  assert.equal(probeState.max_depth, 4);
  assert.equal(probeState.real_rings.rings_total, '24');
  assert.equal(probeState.formula.rings_total, '285');
  assert.equal(probeState.milestone.current.name, milestoneOf(probeState.real_rings.rings_total).current.name, 'state.milestone 必须按实长年轮算');
  assert.notEqual(probeState.milestone.current.name, probeState.formula_milestone.current.name, '4 层少词条时实长里程碑与按层数算的里程碑应明显区分，防止退回 formula');
  // 清理探针单链（从最深层往回撤，恢复 0 层基线供后续用例继续跑）
  for (const cid of [...createdChainIds].reverse()) {
    const w = await service.withdrawDomain(cid, { by: 'user:alice', name: 'Alice' }, false);
    assert.equal(w.ok, true);
  }
  console.log('✓ 实长年轮守卫通过：新增分叉跨质数 real_rings_added > 0，且 state.milestone 严格使用实长年轮（非按层数公式）');

  const longDomain = await service.createBranch({ parent_id: 0, name: '名'.repeat(81), meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }] }, { by: 'user:alice', name: 'Alice' });
  assert.equal(longDomain.ok, false);
  assert.equal(longDomain.http, 400);
  assert.equal(longDomain.code, 'text_too_long');
  assert.match(longDomain.message, /80/);

  const longTerm = await service.createBranch({ parent_id: 0, name: '正常领域', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '词'.repeat(121), definition: '正常定义' }] }, { by: 'user:alice', name: 'Alice' });
  assert.equal(longTerm.ok, false);
  assert.equal(longTerm.http, 400);
  assert.match(longTerm.message, /120/);

  const longDef = await service.createBranch({ parent_id: 0, name: '正常领域', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '词', definition: '解'.repeat(4001) }] }, { by: 'user:alice', name: 'Alice' });
  assert.equal(longDef.ok, false);
  assert.equal(longDef.http, 400);
  assert.match(longDef.message, /4000/);

  const longMeta = await service.upsertMeta({ id: 'meta-long', name: '元'.repeat(65), category: '分类', meta_term: '名', meta_def: '解', status: 'active' }, { by: 'user:admin', name: 'Admin' });
  assert.equal(longMeta.ok, false);
  assert.equal(longMeta.http, 400);
  assert.match(longMeta.message, /64/);
  console.log('✓ 字数超限统一回 400 并点名字段与上限（0 静默截断）');

  // 3. 中途掐断恢复测试：在 domain / knowledge / growth 每一步后模拟崩溃 + 重启核账 + 同请求续写
  let crashParent = 0;
  for (const [idx, stage] of ['domain', 'knowledge', 'growth'].entries()) {
    const req = {
      parent_id: crashParent,
      name: `断点恢复层-${stage}`,
      meta_domain_id: 'meta-architecture',
      initial_knowledge: [{ term: `词条-${stage}`, definition: `验证 ${stage} 后掐断可核账续写` }],
      request_id: `req-crash-${stage}`,
    };
    await assert.rejects(
      () => service.createBranch(req, { by: 'user:alice', name: 'Alice' }, Date.now(), { failAfter: stage }),
      /SIMULATED_CRASH_AFTER_/,
    );
    // 模拟重启：清空内存态，启动时自动 reconcile
    service.resetForTest();
    const afterBoot = await service.getState();
    assert.equal(afterBoot.max_depth, idx + 1, `${stage} 后重启核账 max_depth 应为 ${idx + 1}`);
    const raw = await benchStore(KNOWLEDGE_TREE_BENCH);
    assert.equal((await raw.varGet('max_depth'))?.value, String(idx + 1));

    // 同一个请求重发应续写完成，不报重名且词条齐全
    const resumed = await service.createBranch(req, { by: 'user:alice', name: 'Alice' });
    assert.equal(resumed.ok, true, `${stage} 后重发同请求应成功`);
    assert.equal(resumed.knowledge.length, 1);
    const treeNow = await service.getTree();
    const matched = treeNow.domains.filter((d) => d.name === req.name);
    assert.equal(matched.length, 1, `${stage} 续写不应产生重复领域`);
    assert.equal(matched[0].knowledge.length, 1, `${stage} 续写后词条必须落齐`);
    crashParent = resumed.domain.id;
  }
  console.log('✓ 写中断恢复测试通过（domain / knowledge / growth 三步逐一掐断、重启核账、同请求续写零重复）');

  // 4. 撤回与恢复测试：同层顶替、唯一最深层退年轮并留「撤回」流水、有子分叉拒撤、词条撤回与管理员恢复
  const treeBefore = await service.getTree();
  const depth3Node = treeBefore.domains.find((d) => d.depth === 3);
  const depth2Node = treeBefore.domains.find((d) => d.depth === 2);
  assert.ok(depth3Node && depth2Node);

  // 有子分叉的 depth2Node 不能撤回
  const denyHasKids = await service.withdrawDomain(depth2Node.id, { by: 'user:alice', name: 'Alice' }, false);
  assert.equal(denyHasKids.ok, false);
  assert.equal(denyHasKids.code, 'domain_has_children');

  // 在第 3 层加一个兄弟节点，然后撤回原破层节点 -> 兄弟节点应自动顶替破层，max_depth 保持 3
  const d3Sibling = await service.createBranch(
    { parent_id: depth2Node.id, name: '第3层兄弟', meta_domain_id: 'meta-evolution', initial_knowledge: [{ term: '接班', definition: '同层顶替破层' }] },
    { by: 'user:bob', name: 'Bob' },
  );
  assert.equal(d3Sibling.ok, true);
  assert.equal(d3Sibling.domain.is_depth_breaker, false);

  const wPromote = await service.withdrawDomain(depth3Node.id, { by: 'user:alice', name: 'Alice' }, false);
  assert.equal(wPromote.ok, true);
  assert.equal(wPromote.replaced_breaker?.id, d3Sibling.domain.id, '同层剩余最早节点应自动顶替破层');
  assert.equal(wPromote.rollback_event, null);
  assert.equal(wPromote.state.max_depth, 3);

  // 现在撤回仅剩的第 3 层节点 -> 深度退回 2，年轮退回 d=2（68 圈），流水留一行「撤回」
  const withdrawTs = Date.now();
  const wRollback = await service.withdrawDomain(d3Sibling.domain.id, { by: 'user:bob', name: 'Bob' }, false, withdrawTs);
  assert.equal(wRollback.ok, true);
  assert.equal(wRollback.state.max_depth, 2);
  assert.equal(wRollback.state.formula.rings_total, '68');
  assert.equal(wRollback.rollback_event?.event_type, 'withdraw');
  const ringsAfter = await service.getRings();
  assert.ok(ringsAfter.events.some((e) => e.event_type === 'withdraw'), '年轮流水必须保留撤回记录');
  assert.equal(ringsAfter.active_bands.length, 3, '当前生效年代带应退回 d=0,1,2 三层');

  // 非本人普通成员 alice 不能恢复 bob 撤回的领域；bob 超过 5 分钟窗口也不能自助恢复；bob 在 5 分钟内可自助恢复
  const otherRestoreDom = await service.restoreDomain(d3Sibling.domain.id, { by: 'user:alice', name: 'Alice' }, false, withdrawTs + 10_000);
  assert.equal(otherRestoreDom.ok, false);
  assert.equal(otherRestoreDom.http, 403);
  assert.equal(otherRestoreDom.code, 'restore_forbidden');

  const expiredRestoreDom = await service.restoreDomain(d3Sibling.domain.id, { by: 'user:bob', name: 'Bob' }, false, withdrawTs + SELF_RESTORE_WINDOW_MS + 1);
  assert.equal(expiredRestoreDom.ok, false);
  assert.equal(expiredRestoreDom.http, 403);
  assert.equal(expiredRestoreDom.code, 'restore_window_expired');

  const selfRestoreDom = await service.restoreDomain(d3Sibling.domain.id, { by: 'user:bob', name: 'Bob' }, false, withdrawTs + SELF_RESTORE_WINDOW_MS);
  assert.equal(selfRestoreDom.ok, true);
  assert.equal(selfRestoreDom.state.max_depth, 3);
  assert.equal(selfRestoreDom.state.formula.rings_total, '137');

  // 再撤回一次并在超期后由管理员恢复 -> 管理员不限时可恢复
  assert.equal((await service.withdrawDomain(d3Sibling.domain.id, { by: 'user:bob', name: 'Bob' }, false, withdrawTs + 1000)).ok, true);
  const restored = await service.restoreDomain(d3Sibling.domain.id, { by: 'user:admin', name: '管理员' }, true, withdrawTs + SELF_RESTORE_WINDOW_MS + 60_000);
  assert.equal(restored.ok, true);
  assert.equal(restored.state.max_depth, 3);
  assert.equal(restored.state.formula.rings_total, '137');

  // 领域额外两组归属防线：
  // (a) 管理员撤下 Bob 建的领域 -> Bob 5 分钟内不能自己恢复（withdrawn_by !== actor.by）
  const adminWithdrawDomTs = Date.now();
  assert.equal((await service.withdrawDomain(d3Sibling.domain.id, { by: 'user:admin', name: '管理员' }, true, adminWithdrawDomTs)).ok, true);
  const bobRestoreAdminWithdrawnDom = await service.restoreDomain(d3Sibling.domain.id, { by: 'user:bob', name: 'Bob' }, false, adminWithdrawDomTs + 1000);
  assert.equal(bobRestoreAdminWithdrawnDom.ok, false);
  assert.equal(bobRestoreAdminWithdrawnDom.http, 403);
  assert.equal(bobRestoreAdminWithdrawnDom.code, 'restore_forbidden');
  assert.equal((await service.restoreDomain(d3Sibling.domain.id, { by: 'user:admin', name: '管理员' }, true, adminWithdrawDomTs + 2000)).ok, true);

  // (b) Bob 以管理员身份撤下 Alice 建的领域 -> 之后 Bob 以普通人身份 5 分钟内不能恢复（created_by !== actor.by）
  const aliceDom = await service.createBranch(
    { parent_id: depth2Node.id, name: 'Alice第3层', meta_domain_id: 'meta-evolution', initial_knowledge: [{ term: '归属校验', definition: '区分创建人与撤回人' }] },
    { by: 'user:alice', name: 'Alice' },
  );
  assert.equal(aliceDom.ok, true);
  const bobAdminWithdrawAliceDomTs = Date.now();
  assert.equal((await service.withdrawDomain(aliceDom.domain.id, { by: 'user:bob', name: 'Bob' }, true, bobAdminWithdrawAliceDomTs)).ok, true);
  const bobMemberRestoreAliceDom = await service.restoreDomain(aliceDom.domain.id, { by: 'user:bob', name: 'Bob' }, false, bobAdminWithdrawAliceDomTs + 1000);
  assert.equal(bobMemberRestoreAliceDom.ok, false);
  assert.equal(bobMemberRestoreAliceDom.http, 403);
  assert.equal(bobMemberRestoreAliceDom.code, 'restore_forbidden');
  assert.equal((await service.restoreDomain(aliceDom.domain.id, { by: 'user:admin', name: '管理员' }, true, bobAdminWithdrawAliceDomTs + 2000)).ok, true);

  // 词条撤回、5 分钟内本人恢复、超期拒恢复、管理员超期恢复
  const addedEntry = await service.addKnowledge({ domain_id: depth2Node.id, term: '可撤词条', definition: '测试软删与恢复' }, { by: 'user:bob', name: 'Bob' });
  assert.equal(addedEntry.ok, true);
  const wOther = await service.withdrawKnowledge(addedEntry.entry.id, { by: 'user:alice', name: 'Alice' }, false);
  assert.equal(wOther.ok, false);
  assert.equal(wOther.http, 403);
  const wEntryTs = Date.now();
  const wSelf = await service.withdrawKnowledge(addedEntry.entry.id, { by: 'user:bob', name: 'Bob' }, false, wEntryTs);
  assert.equal(wSelf.ok, true);
  const rOtherEntry = await service.restoreKnowledge(addedEntry.entry.id, { by: 'user:alice', name: 'Alice' }, false, wEntryTs + 1000);
  assert.equal(rOtherEntry.ok, false);
  assert.equal(rOtherEntry.code, 'restore_forbidden');
  const rExpiredEntry = await service.restoreKnowledge(addedEntry.entry.id, { by: 'user:bob', name: 'Bob' }, false, wEntryTs + SELF_RESTORE_WINDOW_MS + 1);
  assert.equal(rExpiredEntry.ok, false);
  assert.equal(rExpiredEntry.code, 'restore_window_expired');
  const rSelfEntry = await service.restoreKnowledge(addedEntry.entry.id, { by: 'user:bob', name: 'Bob' }, false, wEntryTs + 60_000);
  assert.equal(rSelfEntry.ok, true);
  assert.equal((await service.withdrawKnowledge(addedEntry.entry.id, { by: 'user:bob', name: 'Bob' }, false, wEntryTs + 70_000)).ok, true);
  const rEntry = await service.restoreKnowledge(addedEntry.entry.id, { by: 'user:admin', name: '管理员' }, true, wEntryTs + SELF_RESTORE_WINDOW_MS + 120_000);
  assert.equal(rEntry.ok, true);

  // 词条额外两组归属防线：
  // (a) 管理员撤下 Bob 写的词条 -> Bob 5 分钟内不能自己恢复（withdrawn_by !== actor.by）
  const adminWithdrawEntryTs = Date.now();
  assert.equal((await service.withdrawKnowledge(addedEntry.entry.id, { by: 'user:admin', name: '管理员' }, true, adminWithdrawEntryTs)).ok, true);
  const bobRestoreAdminWithdrawnEntry = await service.restoreKnowledge(addedEntry.entry.id, { by: 'user:bob', name: 'Bob' }, false, adminWithdrawEntryTs + 1000);
  assert.equal(bobRestoreAdminWithdrawnEntry.ok, false);
  assert.equal(bobRestoreAdminWithdrawnEntry.http, 403);
  assert.equal(bobRestoreAdminWithdrawnEntry.code, 'restore_forbidden');
  assert.equal((await service.restoreKnowledge(addedEntry.entry.id, { by: 'user:admin', name: '管理员' }, true, adminWithdrawEntryTs + 2000)).ok, true);

  // (b) Bob 以管理员身份撤下 Alice 写的词条 -> 之后 Bob 以普通人身份 5 分钟内不能恢复（created_by !== actor.by）
  const aliceEntry = await service.addKnowledge({ domain_id: depth2Node.id, term: 'Alice词条', definition: '区分词条创建人与撤回人' }, { by: 'user:alice', name: 'Alice' });
  assert.equal(aliceEntry.ok, true);
  const bobAdminWithdrawAliceEntryTs = Date.now();
  assert.equal((await service.withdrawKnowledge(aliceEntry.entry.id, { by: 'user:bob', name: 'Bob' }, true, bobAdminWithdrawAliceEntryTs)).ok, true);
  const bobMemberRestoreAliceEntry = await service.restoreKnowledge(aliceEntry.entry.id, { by: 'user:bob', name: 'Bob' }, false, bobAdminWithdrawAliceEntryTs + 1000);
  assert.equal(bobMemberRestoreAliceEntry.ok, false);
  assert.equal(bobMemberRestoreAliceEntry.http, 403);
  assert.equal(bobMemberRestoreAliceEntry.code, 'restore_forbidden');
  assert.equal((await service.restoreKnowledge(aliceEntry.entry.id, { by: 'user:admin', name: '管理员' }, true, bobAdminWithdrawAliceEntryTs + 2000)).ok, true);
  console.log('✓ 撤回与 5 分钟自助撤销/管理员恢复校验通过（含管理员撤下本人记录、管理员身份代撤他人后以普通人恢复两组防线）');

  // 实长年轮撤回即减、恢复即加：先加词条跨过质数（89），再撤回确认实长年轮回落，恢复确认回升
  const stateBeforeReal = await service.getState();
  const baseWritten = stateBeforeReal.real_rings.written_total;
  const needToNextPrime = Number(stateBeforeReal.real_rings.next_prime) - stateBeforeReal.real_rings.sum_value;
  let lastAddedEntryId = 0;
  let prevRealStr = stateBeforeReal.real_rings.rings_total;
  for (let i = 0; i < needToNextPrime; i++) {
    const rAdd = await service.addKnowledge(
      { domain_id: depth2Node.id, term: `实长质数词-${i}`, definition: '验证实长年轮跨质数加圈、撤回减圈、恢复加圈' },
      { by: 'user:bob', name: 'Bob' },
    );
    assert.equal(rAdd.ok, true);
    lastAddedEntryId = rAdd.entry.id;
    if (i < needToNextPrime - 1) {
      assert.equal(rAdd.real_rings_added, 0, '未跨质数时 real_rings_added 应为 0');
    } else {
      assert.equal(rAdd.real_rings_added, 1, '跨过质数时 real_rings_added 应为 1');
      assert.equal(Number(rAdd.real_rings.rings_total), Number(prevRealStr) + 1);
    }
  }
  const afterCross = await service.getState();
  assert.equal(afterCross.real_rings.written_total, baseWritten + needToNextPrime);
  assert.equal(Number(afterCross.real_rings.rings_total), Number(prevRealStr) + 1);
  const wCrossTs = Date.now();
  assert.equal((await service.withdrawKnowledge(lastAddedEntryId, { by: 'user:bob', name: 'Bob' }, false, wCrossTs)).ok, true);
  const afterWithdrawReal = await service.getState();
  assert.equal(afterWithdrawReal.real_rings.rings_total, prevRealStr, '撤回跨质数词条后实长年轮必须减回去');
  assert.equal((await service.restoreKnowledge(lastAddedEntryId, { by: 'user:bob', name: 'Bob' }, false, wCrossTs + 1000)).ok, true);
  const afterRestoreReal = await service.getState();
  assert.equal(afterRestoreReal.real_rings.rings_total, afterCross.real_rings.rings_total, '恢复词条后实长年轮必须加回来');
  console.log('✓ 实长年轮跨质数+1、撤回即减、恢复即加校验通过');

  // 5. 超过 5,000 行分页测试：灌满至 5,001 个生效领域
  const rawStore = await benchStore(KNOWLEDGE_TREE_BENCH);
  const beforeCount = (await service.getState()).totals.domains;
  const needBulk = 5000 - beforeCount;
  const bulkRows = Array.from({ length: needBulk }, (_, i) => ({
    parent_id: 0,
    depth: 1,
    name: `批量领域-${i + 1}`,
    meta_domain_id: 'meta-ontology',
    is_depth_breaker: false,
    created_by: `user:bulk-${i % 10}`,
    created_by_name: `成员${i % 10}`,
    created_at: Date.now() + i,
    status: 'active',
    withdrawn_by: '',
    withdrawn_at: 0,
    request_id: '',
  }));
  await rawStore.append('domains', bulkRows, { actor: 'system:test', at: Date.now(), idemKey: 'ktree-bulk-5000', note: '灌入 5000 领域测试分页' });

  // 再用正式接口写第 5,001 个领域
  const b5001 = await service.createBranch(
    { parent_id: 0, name: '第5001号领域', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '超五千词条', definition: '验证分页读全' }] },
    { by: 'user:bulk-5001', name: '第5001位贡献者' },
  );
  assert.equal(b5001.ok, true);
  const st5001 = await service.getState();
  assert.equal(st5001.totals.domains, 5001, `应读全 5001 个领域，实际 ${st5001.totals.domains}`);
  // 重名检查必须能命中第 5,001 个领域
  const dup5001 = await service.createBranch(
    { parent_id: 0, name: '第5001号领域', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '重名', definition: '应 409' }] },
    { by: 'user:other', name: 'Other' },
  );
  assert.equal(dup5001.ok, false);
  assert.equal(dup5001.code, 'domain_duplicate');
  // 挂在第 5,001 个领域下面分叉必须找得到父节点
  const childOf5001 = await service.createBranch(
    { parent_id: b5001.domain.id, name: '挂在5001下', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '挂父成功', definition: '分页后找到 5001 号父节点' }] },
    { by: 'user:bulk-5001', name: '第5001位贡献者' },
  );
  assert.equal(childOf5001.ok, true);
  const rings5001 = await service.getRings();
  assert.ok(rings5001.contributors.some((c) => c.by === 'user:bulk-5001' && c.branches === 2), '贡献榜必须包含第 5001 之后的贡献者');
  console.log('✓ 超过 5,000 行分页读全校验通过（5,001+ 领域总数、重名、找父节点、贡献榜全对）');

  // 6. 真实 HTTP 鉴权、撤回/恢复与收回权限后写/读立即 403 + 直挂路由 PUT /meta 管理员守卫
  await runHttpAuthSuite();
  await runDirectRouteMetaGuardSuite();
} finally {
  await closeBenchStores();
  rmSync(dataDir, { recursive: true, force: true });
}
