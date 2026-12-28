/**
 * 知识树 Cordis 域插件自测（零框架 Node 脚本，隔离临时数据目录）：
 *   1. 纯数学与质数引擎：核对 d=0..8 精确 S_d / π(S_d) / ΔR_d、d=11 精确 Meissel-Lehmer、d=25 无上限大数不溢不卡；
 *   2. Cordis 服务 + 真实台库（bench-store）：懒初始化登记（不被 benchSweep 清理）、系统元领域维护、全团队共养分叉、
 *      横向不涨年轮 / 最大深度破层涨年轮、并发破层串行不重算、跨过雪曼 2,300 轮后继续无限生长、名词解释增补与检索；
 *   3. 真实 HTTP 鉴权与权限收回：匿名 401、跨站 403、普通成员可读写分叉/知识但改元领域 403、
 *      在「谁能做什么」收回该成员的授予后写/读接口立即 403、管理口令可维护元领域。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const dataDir = mkdtempSync(join(tmpdir(), 'wm-ktree-test-'));
process.env.WM_DATA_DIR = dataDir;
process.env.DATA_DIR = dataDir;

const { depthFormula, milestoneOf, isPrimeBig } = await import('../server/src/knowledge-tree-math.ts');
const { svc } = await import('../server/src/context.ts');
const { getBench } = await import('../server/src/services/bench-registry.ts');
const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
const { KNOWLEDGE_TREE_BENCH } = await import('../server/src/services/knowledge-tree.ts');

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

    // 3a. 未登录（匿名）：读与共养写 401，管理写经总门 403
    for (const [m, p, b, expectStatus] of [
      ['GET', '/api/knowledge-tree/state', undefined, 401],
      ['GET', '/api/knowledge-tree/tree', undefined, 401],
      ['POST', '/api/knowledge-tree/branches', { parent_id: 0, name: 'x', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }] }, 401],
      ['POST', '/api/knowledge-tree/knowledge', { domain_id: 1, term: 'a', definition: 'b' }, 401],
      ['PUT', '/api/knowledge-tree/meta', { id: 'meta-x', name: 'x', category: 'c', meta_term: 't', meta_def: 'd', status: 'active' }, 403],
    ]) {
      const r = await reqJson(base, p, { method: m, headers: REMOTE, body: b });
      assert.equal(r.status, expectStatus, `匿名 ${m} ${p} 应回 ${expectStatus}，实际 ${r.status}`);
    }

    // 3b. 跨站请求 403
    const cross = await reqJson(base, '/api/knowledge-tree/state', {
      headers: { ...REMOTE, cookie: `session_id=${SESSIONS.alpha}`, 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(cross.status, 403, `跨站 GET /state 应回 403，实际 ${cross.status}`);

    // 3c. 普通成员登录（自动迁移出 member 授予）：可读可写分叉/知识，但不可改元领域
    const st1 = await reqJson(base, '/api/knowledge-tree/state', { headers: alphaCookie });
    assert.equal(st1.status, 200, `普通成员 GET /state 应 200，实际 ${st1.status}`);
    assert.equal(st1.json.can.contribute, true);
    assert.equal(st1.json.can.manage_meta, false);

    const br1 = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: 'HTTP 验证分支', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '统一判定', definition: '所有写操作都经 judge 裁定。' }] },
    });
    assert.equal(br1.status, 201, `普通成员建分叉应 201，实际 ${br1.status} ${JSON.stringify(br1.json)}`);

    const kn1 = await reqJson(base, '/api/knowledge-tree/knowledge', {
      method: 'POST',
      headers: alphaCookie,
      body: { domain_id: br1.json.domain.id, term: '最小权限', definition: '收回授予后立刻失去写能力。' },
    });
    assert.equal(kn1.status, 201, `普通成员补词条应 201，实际 ${kn1.status}`);

    const metaByMember = await reqJson(base, '/api/knowledge-tree/meta', {
      method: 'PUT',
      headers: alphaCookie,
      body: { id: 'meta-denied', name: '越权元领域', category: '测试', meta_term: '越权', meta_def: '普通成员不该改元领域', status: 'active' },
    });
    assert.equal(metaByMember.status, 403, `普通成员改元领域应 403，实际 ${metaByMember.status}`);

    // 3d. 核心用例：在「谁能做什么」收回该成员的授予，接口立即拒掉（403）
    const grantsList = await reqJson(base, '/api/grants?principal=user%3Aalpha', { headers: adminHdr });
    assert.equal(grantsList.status, 200);
    const activeGrants = (grantsList.json.grants ?? grantsList.json.items ?? []).filter((g) => g.status === 'active');
    assert.ok(activeGrants.length >= 1, `user:alpha 应有生效授予可收回: ${JSON.stringify(grantsList.json)}`);
    for (const g of activeGrants) {
      const rev = await reqJson(base, `/api/grants/${g.id}/revoke`, {
        method: 'POST',
        headers: adminHdr,
        body: { reason: '自测：收回权限验证知识树接口拒掉' },
      });
      assert.equal(rev.status, 200, `收回授予 ${g.id} 失败: ${rev.status} ${JSON.stringify(rev.json)}`);
    }

    const brRevoked = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: '收回后分叉', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '被拒', definition: '应返回 403' }] },
    });
    assert.equal(brRevoked.status, 403, `收回权限后 POST /branches 必须 403，实际 ${brRevoked.status}`);

    const knRevoked = await reqJson(base, '/api/knowledge-tree/knowledge', {
      method: 'POST',
      headers: alphaCookie,
      body: { domain_id: br1.json.domain.id, term: '被拒词条', definition: '应返回 403' },
    });
    assert.equal(knRevoked.status, 403, `收回权限后 POST /knowledge 必须 403，实际 ${knRevoked.status}`);

    const stRevoked = await reqJson(base, '/api/knowledge-tree/state', { headers: alphaCookie });
    assert.equal(stRevoked.status, 403, `收回权限后 GET /state 必须 403，实际 ${stRevoked.status}`);

    // 3e. 管理口令可维护系统元领域
    const metaByAdmin = await reqJson(base, '/api/knowledge-tree/meta', {
      method: 'PUT',
      headers: adminHdr,
      body: { id: 'meta-http-check', name: '治理核验', category: '系统元领域', meta_term: '权限即时生效', meta_def: '收回授予立即阻断写入。', status: 'active' },
    });
    assert.equal(metaByAdmin.status, 200, `管理员维护元领域应 200，实际 ${metaByAdmin.status}`);
    console.log('✓ HTTP 鉴权、跨站拦阻、普通成员不可改元领域、收回授予后写/读立即 403 全部通过');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
}

try {
  // 1. 数学与质数精确校验
  const expected = [
    [0, '84', '23', '23'],
    [1, '163', '38', '15'],
    [2, '345', '68', '30'],
    [3, '781', '137', '69'],
    [4, '1869', '285', '148'],
    [5, '4693', '634', '349'],
    [6, '12285', '1469', '835'],
    [7, '33301', '3565', '2096'],
    [8, '92829', '8968', '5403'],
  ];
  for (const [d, s, r, dr] of expected) {
    const f = depthFormula(d);
    assert.equal(f.sum_value, s, `d=${d} 合值错误`);
    assert.equal(f.rings_total, r, `d=${d} 累计年轮错误`);
    assert.equal(f.rings_added, dr, `d=${d} 新增年轮错误`);
    assert.equal(f.exact, true);
    assert.equal(isPrimeBig(BigInt(f.last_prime)), true);
    assert.equal(isPrimeBig(BigInt(f.next_prime)), true);
  }
  // Meissel-Lehmer 精确验证：d=11 => S_11 = 2,238,421 => π(2,238,421) = 165,297
  const f11 = depthFormula(11);
  assert.equal(f11.sum_value, '2238421');
  assert.equal(f11.rings_total, '165297');
  assert.equal(f11.exact, true);
  // 超大深度无上限（不挂起、不溢出）
  const f25 = depthFormula(25);
  assert.equal(BigInt(f25.sum_value) > 10_000_000_000_000n, true);
  assert.equal(BigInt(f25.rings_total) > 100_000_000_000n, true);
  assert.equal(milestoneOf('23').current.rings, 23);
  assert.equal(milestoneOf('3565').current.rings, 2300);
  console.log('✓ 数学与无上限质数引擎校验通过（d=0..8, d=11 精确 Meissel-Lehmer, d=25 大数）');

  // 2. Cordis 服务注册与台库初始化
  const service = svc('knowledgeTree');
  assert.ok(service, 'Cordis 上下文应已装配 knowledgeTree 服务');
  const initState = await service.getState();
  assert.equal(initState.max_depth, 0);
  assert.equal(initState.formula.rings_total, '23');
  assert.equal(initState.totals.meta_active, 6);
  assert.ok(getBench(KNOWLEDGE_TREE_BENCH), '知识树专属台库必须登记在 bench_views 防清扫');

  // 3. 系统元领域维护
  const metaAdded = await service.upsertMeta(
    { id: 'meta-security', name: '安全边界', category: '治理元领域', meta_term: '最小权限', meta_def: '任何主体仅持有完成职责所需的最小能力集合。', status: 'active' },
    { by: 'user:admin', name: '系统管理员' },
  );
  assert.equal(metaAdded.ok, true);
  assert.equal(metaAdded.created, true);

  // 4. 硬规则拦截：缺元领域 / 缺知识必须拒收
  const badNoMeta = await service.createBranch({ parent_id: 0, name: '空分叉', meta_domain_id: 'non-existent', initial_knowledge: [{ term: 'a', definition: 'b' }] }, { by: 'user:alice', name: 'Alice' });
  assert.equal(badNoMeta.ok, false);
  const badNoKnow = await service.createBranch({ parent_id: 0, name: '无词条', meta_domain_id: 'meta-ontology', initial_knowledge: [] }, { by: 'user:alice', name: 'Alice' });
  assert.equal(badNoKnow.ok, false);

  // 5. 第 1 层破层 + 横向扩展不涨年轮
  const b1 = await service.createBranch(
    { parent_id: 0, name: '数据持久化', meta_domain_id: 'meta-architecture', initial_knowledge: [{ term: 'WAL 模式', definition: '预写日志允许读写并发执行。' }] },
    { by: 'user:alice', name: 'Alice' },
  );
  assert.equal(b1.ok, true);
  assert.equal(b1.domain.depth, 1);
  assert.equal(b1.domain.is_depth_breaker, true);
  assert.equal(b1.growth_event?.rings_total, '38');
  assert.equal(b1.growth_event?.rings_added, '15');

  const b1Sibling = await service.createBranch(
    { parent_id: 0, name: '权限模型', meta_domain_id: 'meta-security', initial_knowledge: [{ term: '统一判定', definition: '请求过入口三步统一裁定。' }] },
    { by: 'user:bob', name: 'Bob' },
  );
  assert.equal(b1Sibling.ok, true);
  assert.equal(b1Sibling.domain.depth, 1);
  assert.equal(b1Sibling.domain.is_depth_breaker, false);
  assert.equal(b1Sibling.growth_event, null);
  assert.equal(b1Sibling.state.formula.rings_total, '38');

  // 6. 并发破第 2 层：串行保证只有 1 个破层者、growth_events 仅 1 条 d=2
  const [c1, c2] = await Promise.all([
    service.createBranch({ parent_id: b1.domain.id, name: 'SQLite 台库', meta_domain_id: 'meta-architecture', initial_knowledge: [{ term: '单道串行', definition: '同一台库固定落同一工作线程。' }] }, { by: 'user:alice', name: 'Alice' }),
    service.createBranch({ parent_id: b1.domain.id, name: 'Redis 热层', meta_domain_id: 'meta-evolution', initial_knowledge: [{ term: '定时落盘', definition: '高频变量先写热层后批量落盘。' }] }, { by: 'user:bob', name: 'Bob' }),
  ]);
  assert.equal(c1.ok && c2.ok, true);
  const breakers = [c1, c2].filter((x) => x.ok && x.domain.is_depth_breaker);
  assert.equal(breakers.length, 1, '并发破同一深度只允许恰好 1 个破层者');

  // 7. 连续向下突破至 d=8（跨过雪曼将军树 2,300 轮且无上限继续生长）
  let parentId = c1.domain.id;
  for (let d = 3; d <= 8; d++) {
    const r = await service.createBranch(
      { parent_id: parentId, name: `深潜领域 L${d}`, meta_domain_id: 'meta-evolution', initial_knowledge: [{ term: `词条 L${d}`, definition: `第 ${d} 层验证知识定义` }] },
      { by: 'user:carol', name: 'Carol' },
    );
    assert.equal(r.ok, true);
    assert.equal(r.domain.depth, d);
    assert.equal(r.domain.is_depth_breaker, true);
    parentId = r.domain.id;
  }
  const s8 = await service.getState();
  assert.equal(s8.max_depth, 8);
  assert.equal(s8.formula.rings_total, '8968');
  assert.equal(s8.milestone.current.rings, 4850);

  // 8. 补充名词解释 + 全文检索 + bs_vars 同步核对
  const addedK = await service.addKnowledge({ domain_id: b1.domain.id, term: '幂等键', definition: '防止网络重放造成重复写入的唯一标识。' }, { by: 'user:bob', name: 'Bob' });
  assert.equal(addedK.ok, true);
  const dupK = await service.addKnowledge({ domain_id: b1.domain.id, term: '幂等键', definition: '重复词条应拒绝' }, { by: 'user:bob', name: 'Bob' });
  assert.equal(dupK.ok, false);
  const search = await service.getTree({ q: '幂等键' });
  assert.deepEqual(search.matched_ids, [b1.domain.id]);

  const rawStore = await benchStore(KNOWLEDGE_TREE_BENCH);
  const vDepth = await rawStore.varGet('max_depth');
  const vRings = await rawStore.varGet('rings_total');
  assert.equal(vDepth?.value, '8');
  assert.equal(vRings?.value, '8968');

  console.log('✓ Cordis 服务、台库持久化、系统元领域、并发破层、无上限生长与检索全部通过');

  // 9. 真实 HTTP 鉴权与权限收回校验
  await runHttpAuthSuite();
} finally {
  await closeBenchStores();
  rmSync(dataDir, { recursive: true, force: true });
}
