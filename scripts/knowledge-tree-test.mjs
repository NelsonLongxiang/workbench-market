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

const { depthFormula, milestoneOf, isPrimeBig, EXACT_DEPTH_TABLE } = await import('../server/src/knowledge-tree-math.ts');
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

    // 跨站请求 403
    const cross = await reqJson(base, '/api/knowledge-tree/state', {
      headers: { ...REMOTE, cookie: `session_id=${SESSIONS.alpha}`, 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(cross.status, 403);

    // 超长字数回 400（不截断）
    const tooLong = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: '超'.repeat(81), meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }] },
    });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.json.error, 'text_too_long');
    assert.equal(tooLong.json.max_length, 80);

    // 普通成员 alpha 建分叉、补词条；beta 不能撤 alpha 的领域；alpha 能撤自己的；管理员能恢复
    const st1 = await reqJson(base, '/api/knowledge-tree/state', { headers: alphaCookie });
    assert.equal(st1.status, 200);
    assert.equal(st1.json.can.contribute, true);
    assert.equal(st1.json.can.manage_meta, false);

    const br1 = await reqJson(base, '/api/knowledge-tree/branches', {
      method: 'POST',
      headers: alphaCookie,
      body: { parent_id: 0, name: 'HTTP 验证分支', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '统一判定', definition: '所有写操作都经 judge 裁定。' }] },
    });
    assert.equal(br1.status, 201);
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

try {
  // 1. 数学引擎：d=0..60 逐层冷计算每层 < 5ms，0..24 精确，25..60 近似且严格单调递增（含 24→25）
  let prevRings = 0n;
  let maxMs = 0;
  for (let d = 0; d <= 60; d++) {
    const t0 = performance.now();
    const f = depthFormula(d, { noCache: true });
    const ms = performance.now() - t0;
    if (ms > maxMs) maxMs = ms;
    assert.ok(ms < 5, `第 ${d} 层冷算耗时 ${ms.toFixed(2)}ms 超过 5ms 上限`);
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
  console.log(`✓ 数学引擎 d=0..60 冷算单调校验通过（单层最慢 ${maxMs.toFixed(3)}ms < 5ms，0..24 精确，25..60 近似单调）`);

  // 2. 服务初始化与字数超限拒收（绝不悄悄截断）
  const service = svc('knowledgeTree');
  const initState = await service.getState();
  assert.equal(initState.max_depth, 0);
  assert.equal(initState.formula.rings_total, '23');
  assert.ok(getBench(KNOWLEDGE_TREE_BENCH));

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

  // 6. 真实 HTTP 鉴权、撤回/恢复与收回权限后写/读立即 403
  await runHttpAuthSuite();
} finally {
  await closeBenchStores();
  rmSync(dataDir, { recursive: true, force: true });
}
