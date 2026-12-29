#!/usr/bin/env node
/**
 * 知识树可写 MCP、锁定、修改留底与分叉审批全量测试（TASK-157）：
 *   覆盖全部 17 条变异防线 + 20 并发会话争改同一词条 + 对抗权限组（网关关/匿名/吊销/停用/无写权/跨站）
 *   + 「关注」提供方 knowledge-tree-proposals（仅管理员可见可批）+ 管理员退回留底 + 锁定领域不锁子领域。
 *
 *   node scripts/knowledge-tree-write-test.mjs
 */
import assert from 'node:assert/strict';
import { rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS as FAKE_SESSIONS } from './identity-fake-provider.mjs';

const ROOT = process.cwd();
const OUT = join(ROOT, 'tmp', 'knowledge-tree-write-test');
const PRELOAD = join(ROOT, 'scripts', 'identity-fake-preload.mjs');
const ADMIN_TOKEN = 'kt-write-test-admin-token-0123456789abcdef';
const REMOTE = { 'x-forwarded-for': '192.0.2.88' };

if (process.argv.includes('--service-recovery')) {
  const { svc } = await import('../server/src/context.ts');
  const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
  const { KNOWLEDGE_TREE_BENCH, MCP_WRITE_OPS_RETENTION_MS } = await import('../server/src/services/knowledge-tree.ts');
  const ktree = svc('knowledgeTree');
  const adminActor = { by: 'admin-token', name: '管理员' };
  const botActor = { by: 'mcp:session:42', name: '小恢复（智能体）' };
  const otherActor = { by: 'mcp:session:99', name: '别人（智能体）' };

  try {
    // 1. approveProposal 三个 failAfter 断点（domain / knowledge / growth）逐一中断再恢复：零重复且最终标 approved
    const rootRes = await ktree.createBranch(
      { parent_id: 0, name: '恢复根域', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: '根词', definition: '根解释' }] },
      adminActor,
    );
    assert.equal(rootRes.ok, true);
    let parentId = rootRes.domain.id;

    for (const point of ['domain', 'knowledge', 'growth']) {
      const propName = `断点恢复枝-${point}`;
      const propRes = await ktree.proposeBranch(
        {
          parent_id: parentId,
          name: propName,
          meta_domain_id: 'meta-evidence',
          initial_knowledge: [
            { term: `恢复词A-${point}`, definition: `断点 ${point} 第一条解释` },
            { term: `恢复词B-${point}`, definition: `断点 ${point} 第二条解释` },
          ],
          why: `测试 approveProposal 在 ${point} 断点后恢复`,
          request_id: `req-recover-${point}`,
        },
        botActor,
      );
      assert.equal(propRes.ok, true, `propose ${point} failed: ${JSON.stringify(propRes)}`);
      const propId = propRes.proposal.id;

      let crashed = false;
      try {
        await ktree.approveProposal(propId, adminActor, true, Date.now(), { failAfter: point });
      } catch (e) {
        crashed = String(e?.message || e).includes(`SIMULATED_CRASH_AFTER_${point.toUpperCase()}`);
      }
      assert.equal(crashed, true, `approveProposal failAfter=${point} 必须抛模拟中断`);

      // 中断后申请仍是 pending
      const midProp = await ktree.getProposal(propId);
      assert.equal(midProp.ok, true);
      assert.equal(midProp.proposal.status, 'pending', `断点 ${point} 中断后 proposal 仍为 pending`);

      // 再次同意：认得出是这条申请自己长的，续写补齐、不长第二根、补标 approved
      const recovered = await ktree.approveProposal(propId, adminActor, true, Date.now());
      assert.equal(recovered.ok, true, `断点 ${point} 恢复同意失败: ${JSON.stringify(recovered)}`);
      assert.equal(recovered.proposal.status, 'approved');
      assert.equal(recovered.proposal.created_domain_id, recovered.domain.id);
      const tree = await ktree.getTree();
      const sameName = tree.domains.filter((d) => d.parent_id === parentId && d.name === propName);
      assert.equal(sameName.length, 1, `断点 ${point} 恢复后绝不能长出第二根`);
      assert.equal(sameName[0].knowledge.length, 2, `断点 ${point} 恢复后 2 条初始词条须完整且无重复`);
      const rings = await ktree.getRings();
      const depthEvents = rings.events.filter((e) => e.event_type === 'breakthrough' && e.depth === recovered.domain.depth);
      assert.equal(depthEvents.length, 1, `断点 ${point} 恢复后破层年轮事件恰 1 条，无重复`);

      // 下一断点挂在这根刚长出的枝下，确保每次都触发破层（验证 growth 断点真实写入年轮后断开再续写）
      parentId = recovered.domain.id;
    }

    // 别人或不同 request_id 已长出同名枝时，pending 申请同意仍必须拒 409 domain_duplicate
    const otherProp = await ktree.proposeBranch(
      {
        parent_id: rootRes.domain.id,
        name: '他人占名枝',
        meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: '占名词', definition: '解释' }],
        why: '测试他人同名冲突',
        request_id: 'req-other-conflict',
      },
      botActor,
    );
    assert.equal(otherProp.ok, true);
    const otherDirect = await ktree.createBranch(
      {
        parent_id: rootRes.domain.id,
        name: '他人占名枝',
        meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: '别人词', definition: '别人先种了' }],
        request_id: 'req-different',
      },
      otherActor,
    );
    assert.equal(otherDirect.ok, true);
    const dupApprove = await ktree.approveProposal(otherProp.proposal.id, adminActor, true, Date.now());
    assert.equal(dupApprove.ok, false);
    assert.equal(dupApprove.http, 409);
    assert.equal(dupApprove.code, 'domain_duplicate');

    // 2. mcp_write_ops：7 天过期清理 + result_json 不存全文 + 重发按编号现读
    const t0 = 1_700_000_000_000;
    const secretDefSentinel = 'UNIQUE_FULL_DEFINITION_SHOULD_NOT_BE_STORED_IN_WRITE_OPS';
    const wOld = await ktree.addKnowledge(
      {
        domain_id: rootRes.domain.id,
        term: '七天前词条',
        definition: secretDefSentinel,
        why: '测试 7 天清理',
        request_id: 'req-old-7d',
      },
      botActor,
      t0,
      { enforceRateLimit: true, requireWhy: true, requireRequestId: true },
    );
    assert.equal(wOld.ok, true);

    const s = await benchStore(KNOWLEDGE_TREE_BENCH);
    const opsBefore = await s.query({ dataset: 'mcp_write_ops', limit: 100 });
    const oldOpRow = opsBefore.rows.find((r) => r.request_id === 'req-old-7d');
    assert.ok(oldOpRow, '刚写入的 mcp_write_ops 记录应存在');
    assert.equal(String(oldOpRow.result_json).includes(secretDefSentinel), false, 'result_json 不应存词条全文');
    assert.equal(String(oldOpRow.result_json).includes('七天前词条'), false, 'result_json 不应存名词全文');

    // 在 7 天内修改该词条后，拿原 request_id 重发 addKnowledge → 按编号现读到最新内容（v2），证明确实现读而非吃旧快照
    const t1 = t0 + 60_000;
    const upd = await ktree.updateKnowledge(
      {
        id: wOld.entry.id,
        version: 1,
        definition: '现读验证第二版解释',
        why: '测试重发按编号现读',
        request_id: 'req-upd-live-read',
      },
      botActor,
      t1,
      { enforceRateLimit: true, requireRequestId: true },
    );
    assert.equal(upd.ok, true);
    const opsAfterUpd = await s.query({ dataset: 'mcp_write_ops', limit: 100 });
    const updOpRow = opsAfterUpd.rows.find((r) => r.request_id === 'req-upd-live-read');
    assert.ok(updOpRow);
    assert.equal(String(updOpRow.result_json).includes('现读验证第二版解释'), false, 'updateKnowledge 的 result_json 不应存全文');

    const replayCreate = await ktree.addKnowledge(
      {
        domain_id: rootRes.domain.id,
        term: '七天前词条',
        definition: secretDefSentinel,
        why: '测试重发按编号现读',
        request_id: 'req-old-7d',
      },
      botActor,
      t1 + 1000,
      { enforceRateLimit: true, requireWhy: true, requireRequestId: true },
    );
    assert.equal(replayCreate.ok, true);
    assert.equal(replayCreate.replayed, true);
    assert.equal(replayCreate.entry.id, wOld.entry.id);
    assert.equal(replayCreate.entry.version, 2, '重发应按编号现读到当前 v2');
    assert.equal(replayCreate.entry.definition, '现读验证第二版解释');

    // 8 天后发生一次写入 → 顺手清掉 > 7 天的 mcp_write_ops 旧记录
    const t8d = t0 + MCP_WRITE_OPS_RETENTION_MS + 86_400_000;
    const wNew = await ktree.addKnowledge(
      {
        domain_id: rootRes.domain.id,
        term: '八天后词条',
        definition: '触发清理超过 7 天的写台账',
        why: '测试顺手清理',
        request_id: 'req-new-8d',
      },
      botActor,
      t8d,
      { enforceRateLimit: true, requireWhy: true, requireRequestId: true },
    );
    assert.equal(wNew.ok, true);
    const opsAfterPrune = await s.query({ dataset: 'mcp_write_ops', limit: 100 });
    assert.equal(opsAfterPrune.rows.some((r) => r.request_id === 'req-old-7d'), false, '超过 7 天的旧写入记录须被清理');
    assert.equal(opsAfterPrune.rows.some((r) => r.request_id === 'req-upd-live-read'), false, '超过 7 天的旧更新记录须被清理');
    assert.equal(opsAfterPrune.rows.some((r) => r.request_id === 'req-new-8d'), true, '7 天内的新记录须保留');

    // 3. 中断遗留的孤儿留底（to_version > 当前版本）：listRevisions 不显示、getTree.revision_count 不计、revertRevision 拒 404
    const orphanEntryRevRes = await s.append('knowledge_revisions', [{
      target_kind: 'knowledge',
      target_id: wOld.entry.id,
      domain_id: rootRes.domain.id,
      from_version: 2,
      to_version: 3, // 当前实际 version=2，模拟写留底后更新行前断开
      before_term: '七天前词条',
      before_definition: '现读验证第二版解释',
      after_term: '孤儿未提交名词',
      after_definition: '孤儿未提交解释',
      why: '模拟中断孤儿留底',
      actor_by: botActor.by,
      actor_name: botActor.name,
      created_at: t8d,
      request_id: 'req-orphan-k',
      reverted_from_revision_id: 0,
    }], { actor: 'test', at: t8d, idemKey: 'test-orphan-k', note: '注入孤儿词条留底' });
    const orphanEntryRevId = orphanEntryRevRes.ids[0];

    const orphanDomRevRes = await s.append('knowledge_revisions', [{
      target_kind: 'domain',
      target_id: rootRes.domain.id,
      domain_id: rootRes.domain.id,
      from_version: 1,
      to_version: 2, // 领域当前实际 version=1
      before_term: '恢复根域',
      before_definition: '',
      after_term: '孤儿未提交域名',
      after_definition: '',
      why: '模拟领域中断孤儿留底',
      actor_by: botActor.by,
      actor_name: botActor.name,
      created_at: t8d,
      request_id: 'req-orphan-d',
      reverted_from_revision_id: 0,
    }], { actor: 'test', at: t8d, idemKey: 'test-orphan-d', note: '注入孤儿领域留底' });
    const orphanDomRevId = orphanDomRevRes.ids[0];

    const entryRevs = await ktree.listRevisions('knowledge', wOld.entry.id);
    assert.equal(entryRevs.length, 1, `词条留底只应显示 1 条（to_version <= 2），实际 ${entryRevs.length}`);
    assert.equal(entryRevs.some((r) => r.id === orphanEntryRevId), false, '孤儿词条留底不应显示');

    const domRevs = await ktree.listRevisions('domain', rootRes.domain.id);
    assert.equal(domRevs.length, 0, `领域留底应过滤孤儿行（0 条），实际 ${domRevs.length}`);

    const treeCheck = await ktree.getTree();
    const rootNode = treeCheck.domains.find((d) => d.id === rootRes.domain.id);
    assert.equal(rootNode.revision_count, 0, 'getTree 领域 revision_count 不计孤儿留底');
    const oldEntryNode = rootNode.knowledge.find((k) => k.id === wOld.entry.id);
    assert.equal(oldEntryNode.revision_count, 1, 'getTree 词条 revision_count 不计孤儿留底');

    const revOrphanK = await ktree.revertRevision(orphanEntryRevId, adminActor, true, '不应退回孤儿留底', t8d);
    assert.equal(revOrphanK.ok, false);
    assert.equal(revOrphanK.http, 404);
    const revOrphanD = await ktree.revertRevision(orphanDomRevId, adminActor, true, '不应退回孤儿领域留底', t8d);
    assert.equal(revOrphanD.ok, false);
    assert.equal(revOrphanD.http, 404);
  } finally {
    await closeBenchStores();
  }
  console.log('SERVICE_RECOVERY_OK');
  process.exit(0);
}

let pass = 0;
let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.error(`  ✗ ${name}${detail ? `：${detail}` : ''}`);
  }
}

async function startServer(dataDir, extraEnv = {}) {
  mkdirSync(dataDir, { recursive: true });
  const homeDir = join(dataDir, 'home');
  mkdirSync(homeDir, { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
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
        DATA_DIR: dataDir,
        WM_DATA_DIR: dataDir,
        HOME: homeDir,
        ADMIN_TOKEN,
        WM_LOGIN_GATE: 'off',
        MCP_GATEWAY: 'on',
        IDENTITY_SEAM_ROOT: ROOT,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr?.on('data', (d) => { stderr += String(d); });
  const deadline = Date.now() + 25_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) { ready = true; break; }
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(ready, true, `隔离服务启动超时: ${stderr.slice(-500)}`);
  return {
    base,
    stop: async () => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      await new Promise((r) => child.once('exit', r));
    },
  };
}

function makeClient(base) {
  const api = async (method, path, body, headers = {}) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const raw = await r.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* ignore */ }
    return { status: r.status, raw, json };
  };
  const admin = (method, path, body) => api(method, path, body, { 'x-admin-token': ADMIN_TOKEN });
  const asAlpha = (method, path, body) => api(method, path, body, { ...REMOTE, 'sec-fetch-site': 'same-origin', cookie: `session_id=${FAKE_SESSIONS.alpha}` });
  const asBeta = (method, path, body) => api(method, path, body, { ...REMOTE, 'sec-fetch-site': 'same-origin', cookie: `session_id=${FAKE_SESSIONS.beta}` });
  const rpc = (method, params, token) => api(
    'POST',
    '/mcp',
    { jsonrpc: '2.0', id: 1, method, params },
    { accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  );
  const mcpCall = async (token, name, args) => {
    const res = await rpc('tools/call', { name, arguments: args }, token);
    const result = res.json?.result;
    const text = result?.content?.[0]?.text ?? '';
    let payload = null;
    try { payload = JSON.parse(text); } catch { /* text */ }
    return {
      httpStatus: res.status,
      rpcError: res.json?.error ?? null,
      isError: result?.isError === true,
      text,
      payload,
    };
  };
  const restCall = (token, name, args) => api('POST', `/api/mcp-rest/tools/${name}`, args, token ? { authorization: `Bearer ${token}` } : {});
  return { api, admin, asAlpha, asBeta, rpc, mcpCall, restCall };
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  const srv = await startServer(join(OUT, 'main'));
  const c = makeClient(srv.base);

  try {
    // 准备：管理员建立 1 个根领域 + 1 个子领域，并创建一个未绑定责任人会话和一个绑定 member 的会话
    const rootRes = await c.admin('POST', '/api/knowledge-tree/branches', {
      parent_id: 0,
      name: '风控主域',
      meta_domain_id: 'meta-evidence',
      initial_knowledge: [
        { term: '熔断阈值', definition: '连续异常超过设定比例时自动停机保护。' },
        { term: '灰带复核', definition: '边界不明确时转交人工二次确认。' },
      ],
    });
    assert.equal(rootRes.status, 201, rootRes.raw);
    const rootId = rootRes.json.domain.id;
    const entry1Id = rootRes.json.knowledge.find((k) => k.term === '熔断阈值').id;
    const entry2Id = rootRes.json.knowledge.find((k) => k.term === '灰带复核').id;

    const childRes = await c.admin('POST', '/api/knowledge-tree/branches', {
      parent_id: rootId,
      name: '风控子域',
      meta_domain_id: 'meta-evidence',
      initial_knowledge: [
        { term: '子域规则', definition: '父域锁定后子域仍可正常补充和修改。' },
      ],
    });
    assert.equal(childRes.status, 201, childRes.raw);
    const childId = childRes.json.domain.id;
    const childEntryId = childRes.json.knowledge[0].id;

    const s1 = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-risk-bot', display_name: '小风控' })).json;
    assert.ok(s1?.token, JSON.stringify(s1));

    console.log('一、MCP 写/改基础闭环 + 版本号/锁定态返回 + 同名提示 + 智能体署名脱敏 + 留底与退回（M9/M10/M11）');
    {
      // 1. knowledge_tree_get / search 带 version 与 locked
      const g0 = await c.mcpCall(s1.token, 'knowledge_tree_get', { domain_id: rootId });
      ok('knowledge_tree_get 返回领域与词条的 version 与 locked',
        !g0.isError && g0.payload.version === 1 && g0.payload.locked === false
        && g0.payload.knowledge.every((k) => k.version === 1 && k.locked === false),
        JSON.stringify(g0.payload).slice(0, 260));

      const s0 = await c.mcpCall(s1.token, 'knowledge_tree_search', { query: '熔断阈值' });
      ok('knowledge_tree_search 返回 version 与 locked',
        !s0.isError && s0.payload.items.some((x) => x.kind === 'knowledge' && x.id === entry1Id && x.version === 1 && x.locked === false),
        JSON.stringify(s0.payload).slice(0, 260));

      // 2. 新写词条 + 同名回已有 id+version + 署名「小风控（智能体）」不露内部编号
      const wNew = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId,
        term: '反欺诈名单',
        definition: '用于拦截高风险请求的共享规则集。',
        why: '沉淀团队通用风控术语',
        request_id: 'req-create-1',
      });
      ok('MCP 新写词条成功，署名显示「小风控（智能体）」且无内部编号',
        wNew.status === 200 && wNew.json.action === 'created_knowledge'
        && wNew.json.created_by_name === '小风控（智能体）'
        && wNew.json.version === 1
        && !/"(?:created_by|updated_by|actor_by)"\s*:/.test(wNew.raw),
        wNew.raw.slice(0, 300));
      const newEntryId = wNew.json.knowledge_id;

      // M10: 同 request_id 重发只算一次（幂等）
      const wDupReq = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId,
        term: '反欺诈名单',
        definition: '用于拦截高风险请求的共享规则集。',
        why: '重复重发',
        request_id: 'req-create-1',
      });
      ok('[M10] 同 request_id 重发幂等（replayed=true，不写第二条）',
        wDupReq.status === 200 && wDupReq.json.replayed === true && wDupReq.json.knowledge_id === newEntryId,
        wDupReq.raw.slice(0, 220));

      // 同领域已有同名词条：返回已有 knowledge_id 和 version 让它去改
      const wSameTerm = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId,
        term: '反欺诈名单',
        definition: '另一段重复写入',
        why: '测同名引导去改',
        request_id: 'req-create-same-term',
      });
      ok('领域已有同名词条时回 409 并附已有 knowledge_id 与 version',
        wSameTerm.status === 409 && wSameTerm.json.existing?.knowledge_id === newEntryId && wSameTerm.json.existing?.version === 1,
        wSameTerm.raw.slice(0, 260));

      // M9: 版本不对回 409 并带当前内容
      const wStale = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: newEntryId,
        version: 9,
        definition: '带错版本号强写',
        why: '测版本校验',
        request_id: 'req-edit-stale',
      });
      ok('[M9] MCP 修改词条版本不对回 409 并带当前内容与 version',
        wStale.status === 409 && wStale.json.current?.version === 1 && wStale.json.current?.definition.includes('高风险请求'),
        wStale.raw.slice(0, 260));

      // 正确版本修改词条 + 同 request_id 重发幂等 + 留底记录完整
      const wEdit = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: newEntryId,
        version: 1,
        definition: '用于实时拦截高风险请求的共享规则集（第二版）。',
        why: '补充实时拦截说明',
        request_id: 'req-edit-1',
      });
      ok('MCP 修改词条成功（version 1 → 2）',
        wEdit.status === 200 && wEdit.json.action === 'updated_knowledge' && wEdit.json.version === 2,
        wEdit.raw.slice(0, 260));

      const wEditReplay = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: newEntryId,
        version: 1,
        definition: '用于实时拦截高风险请求的共享规则集（第二版）。',
        why: '补充实时拦截说明',
        request_id: 'req-edit-1',
      });
      ok('[M10] 编辑词条同 request_id 重发幂等（不升到 v3、不多写留底）',
        wEditReplay.status === 200 && wEditReplay.json.replayed === true && wEditReplay.json.version === 2,
        wEditReplay.raw.slice(0, 260));

      // M11: 改了必留底（含改前/改后全文、谁、几点、为什么）+ 管理员退回记为新改动不删历史
      const revList1 = await c.asAlpha('GET', `/api/knowledge-tree/revisions?kind=knowledge&target_id=${newEntryId}`);
      ok('[M11] 修改后自动留底（含改前改后全文、why、actor_name=小风控（智能体））',
        revList1.status === 200 && revList1.json.revisions.length === 1
        && revList1.json.revisions[0].from_version === 1
        && revList1.json.revisions[0].to_version === 2
        && revList1.json.revisions[0].before_definition.includes('高风险请求的共享规则集。')
        && revList1.json.revisions[0].after_definition.includes('第二版')
        && revList1.json.revisions[0].why === '补充实时拦截说明'
        && revList1.json.revisions[0].actor_name === '小风控（智能体）',
        revList1.raw.slice(0, 320));
      const rev1Id = revList1.json.revisions[0].id;

      // 普通成员不能退回
      const memberRevert = await c.asAlpha('POST', `/api/knowledge-tree/revisions/${rev1Id}/revert`, {});
      ok('普通成员不能退回修改留底（403）', memberRevert.status === 403, `${memberRevert.status}`);

      // 管理员退回到第 1 版 → 记为 v3（不删留底，现在有 2 条留底）
      const adminRevert = await c.admin('POST', `/api/knowledge-tree/revisions/${rev1Id}/revert`, {});
      const revList2 = await c.asAlpha('GET', `/api/knowledge-tree/revisions?kind=knowledge&target_id=${newEntryId}`);
      ok('[M11] 管理员退回这一版生效并记为新版本 v3，保留全部 2 条历史留底不删除',
        adminRevert.status === 200 && adminRevert.json.entry.version === 3
        && adminRevert.json.entry.definition.includes('高风险请求的共享规则集。')
        && revList2.json.revisions.length === 2,
        `${adminRevert.status},v=${adminRevert.json?.entry?.version},revs=${revList2.json?.revisions?.length}`);

      // 网页 PATCH 改词条版本冲突同样回 409 带当前内容
      const webStale = await c.asAlpha('PATCH', `/api/knowledge-tree/knowledge/${newEntryId}`, {
        version: 1,
        definition: '网页过时版本',
        why: '测网页版本冲突',
      });
      ok('[M9] 网页修改词条版本不对回 409 并附当前内容',
        webStale.status === 409 && webStale.json.current?.version === 3,
        webStale.raw.slice(0, 200));

      // MCP 改领域名（含版本检查 + 留底）
      const rnStale = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: childId,
        version: 9,
        name: '错版本领域名',
        why: '测改名版本冲突',
        request_id: 'req-rename-stale',
      });
      const rnOk = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: childId,
        version: 1,
        name: '风控子域新版',
        why: '统一子域名称',
        request_id: 'req-rename-1',
      });
      const rnRevs = await c.asAlpha('GET', `/api/knowledge-tree/revisions?kind=domain&target_id=${childId}`);
      ok('[M9/M11] MCP 改领域名校版本、成功升 v2 并留底',
        rnStale.status === 409 && rnOk.status === 200 && rnOk.json.version === 2 && rnRevs.json.revisions.length === 1,
        `${rnStale.status},${rnOk.status},${rnRevs.json?.revisions?.length}`);
    }

    console.log('二、锁定防线：锁词条 / 锁领域 / 非管理员不能锁 / 子领域不受影响（M1/M2/M3）');
    {
      // M3: 非管理员不能锁词条或领域
      const memLockD = await c.asAlpha('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: true });
      const memLockK = await c.asAlpha('POST', `/api/knowledge-tree/knowledge/${entry1Id}/lock`, { locked: true });
      ok('[M3] 普通成员锁领域或词条一律 403', memLockD.status === 403 && memLockK.status === 403, `${memLockD.status},${memLockK.status}`);

      // 管理员锁词条 entry1 → MCP & Web 都不能改、不能撤；未锁词条 entry2 照常可改
      const lockK = await c.admin('POST', `/api/knowledge-tree/knowledge/${entry1Id}/lock`, { locked: true });
      assert.equal(lockK.status, 200);
      const editLockedMcp = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: entry1Id, version: 1, definition: '硬改锁词条', why: '测锁词条', request_id: 'req-locked-k-1',
      });
      const editLockedWeb = await c.asAlpha('PATCH', `/api/knowledge-tree/knowledge/${entry1Id}`, {
        version: 1, definition: '网页硬改锁词条', why: '测锁词条',
      });
      const wdLockedAdmin = await c.admin('POST', `/api/knowledge-tree/knowledge/${entry1Id}/withdraw`, {});
      ok('[M1] 锁定词条不可经 MCP/网页修改，也不可撤回（409）',
        editLockedMcp.status === 409 && editLockedWeb.status === 409 && wdLockedAdmin.status === 409,
        `${editLockedMcp.status},${editLockedWeb.status},${wdLockedAdmin.status}`);

      // 管理员锁主域 rootId → 主域不能改名、不能直接加词条、下面未锁的 entry2 也不能改/撤；但子域 childId 照常可加/可改！
      const lockD = await c.admin('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: true });
      assert.equal(lockD.status, 200);

      const renameLockedD = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId, version: 1, name: '改锁住主域', why: '测锁主域', request_id: 'req-locked-d-rn',
      });
      const addLockedMcp = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '锁后新词', definition: '不应该写进去', why: '测锁主域禁加', request_id: 'req-locked-d-add',
      });
      const addLockedWeb = await c.asAlpha('POST', '/api/knowledge-tree/knowledge', {
        domain_id: rootId, term: '锁后网页新词', definition: '不应该写进去',
      });
      const editChildEntryOfLockedD = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: entry2Id, version: 1, definition: '主域锁了不应能改直接词条', why: '测主域锁挡直接词条', request_id: 'req-locked-d-edit2',
      });
      const addSubDomainOk = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: childId, term: '子域照常写', definition: '父域锁定不影响子领域写入。', why: '验证子领域不受影响', request_id: 'req-sub-ok',
      });
      const editSubEntryOk = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: childEntryId, version: 1, definition: '父域锁定时子领域已有词条仍可更新。', why: '验证子领域修改不受影响', request_id: 'req-sub-edit-ok',
      });
      ok('[M1/M2] 锁定领域阻断改名、直接加词条与直接改词条（409），子领域不受影响（200）',
        renameLockedD.status === 409 && addLockedMcp.status === 409 && addLockedWeb.status === 409 && editChildEntryOfLockedD.status === 409
        && addSubDomainOk.status === 200 && editSubEntryOk.status === 200,
        `${renameLockedD.status},${addLockedMcp.status},${addLockedWeb.status},${editChildEntryOfLockedD.status},${addSubDomainOk.status},${editSubEntryOk.status}`);

      // 解锁主域后立刻恢复可写
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: false })).status, 200);
      assert.equal((await c.admin('POST', `/api/knowledge-tree/knowledge/${entry1Id}/lock`, { locked: false })).status, 200);

      // 补测变异防线 1：锁着的枝不能撤（withdrawDomain 枝锁）+ 枝里有锁着词条时不能连枝撤（点名哪几条，解锁后可撤）
      const leafRes = await c.admin('POST', '/api/knowledge-tree/branches', {
        parent_id: rootId,
        name: '锁撤测试叶枝',
        meta_domain_id: 'meta-evidence',
        initial_knowledge: [
          { term: '受保护词条甲', definition: '被锁后不可随枝一起撤回。' },
          { term: '普通词条乙', definition: '未锁词条。' },
        ],
      });
      assert.equal(leafRes.status, 201, leafRes.raw);
      const leafId = leafRes.json.domain.id;
      const leafEntryId = leafRes.json.knowledge.find((k) => k.term === '受保护词条甲').id;

      // 1a. 锁住枝本身 → 管理员也不可撤（409 domain_locked）
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${leafId}/lock`, { locked: true })).status, 200);
      const wdLockedBranch = await c.admin('POST', `/api/knowledge-tree/domains/${leafId}/withdraw`, {});
      ok('[M-branch-withdraw-lock] 锁着的枝不能撤回（409 domain_locked）',
        wdLockedBranch.status === 409 && wdLockedBranch.json?.error === 'domain_locked',
        `${wdLockedBranch.status}:${wdLockedBranch.raw.slice(0, 160)}`);
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${leafId}/lock`, { locked: false })).status, 200);

      // 1b. 枝没锁，但里面有锁住的词条 → 拒绝撤枝并点名锁住的词条；解锁该词条后可撤
      assert.equal((await c.admin('POST', `/api/knowledge-tree/knowledge/${leafEntryId}/lock`, { locked: true })).status, 200);
      const wdHasLockedEntry = await c.admin('POST', `/api/knowledge-tree/domains/${leafId}/withdraw`, {});
      ok('[Review-1] 枝内有锁住词条时拒绝撤回（409 domain_has_locked_knowledge）并点名锁住的词条',
        wdHasLockedEntry.status === 409 && wdHasLockedEntry.json?.error === 'domain_has_locked_knowledge'
        && String(wdHasLockedEntry.json?.message || '').includes('受保护词条甲'),
        `${wdHasLockedEntry.status}:${wdHasLockedEntry.raw.slice(0, 200)}`);
      assert.equal((await c.admin('POST', `/api/knowledge-tree/knowledge/${leafEntryId}/lock`, { locked: false })).status, 200);
      const wdLeafAfterUnlock = await c.admin('POST', `/api/knowledge-tree/domains/${leafId}/withdraw`, {});
      ok('[Review-1] 解锁枝内词条后撤回该枝成功（200）', wdLeafAfterUnlock.status === 200, `${wdLeafAfterUnlock.status}`);

      // 补测变异防线 2：锁着的词条不能退回旧版（revertRevision 词条锁 + 所属枝锁 + 领域改名退回及锁拦）
      const revTargetEdit = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: entry1Id, version: 1, definition: '为测锁退回修改的第二版。', why: '制造一条可退回留底', request_id: 'req-rev-lock-prep',
      });
      assert.equal(revTargetEdit.status, 200, revTargetEdit.raw);
      const entry1RevId = revTargetEdit.json.revision_id;

      // 2a. 锁词条本身 → 退回拒 409 entry_locked
      assert.equal((await c.admin('POST', `/api/knowledge-tree/knowledge/${entry1Id}/lock`, { locked: true })).status, 200);
      const revLockedEntry = await c.admin('POST', `/api/knowledge-tree/revisions/${entry1RevId}/revert`, {});
      ok('[M-revert-entry-lock] 锁着的词条不能退回旧版（409 entry_locked）',
        revLockedEntry.status === 409 && revLockedEntry.json?.error === 'entry_locked',
        `${revLockedEntry.status}:${revLockedEntry.raw.slice(0, 160)}`);
      assert.equal((await c.admin('POST', `/api/knowledge-tree/knowledge/${entry1Id}/lock`, { locked: false })).status, 200);

      // 2b. 词条未锁但所属领域锁住 → 退回词条拒 409 domain_locked
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: true })).status, 200);
      const revUnderLockedDom = await c.admin('POST', `/api/knowledge-tree/revisions/${entry1RevId}/revert`, {});
      ok('[M-revert-domain-lock] 所属领域锁定时词条不能退回旧版（409 domain_locked）',
        revUnderLockedDom.status === 409 && revUnderLockedDom.json?.error === 'domain_locked',
        `${revUnderLockedDom.status}:${revUnderLockedDom.raw.slice(0, 160)}`);
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: false })).status, 200);

      // 2c. 改领域名留底：领域锁定时退回拒 409 domain_locked；解锁后退回恢复旧名并升版本号、留底不删
      const childDomRevs = (await c.asAlpha('GET', `/api/knowledge-tree/revisions?kind=domain&target_id=${childId}`)).json.revisions;
      assert.ok(childDomRevs.length >= 1, '子域应有改名留底');
      const childDomRevId = childDomRevs[0].id;
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${childId}/lock`, { locked: true })).status, 200);
      const revLockedDomName = await c.admin('POST', `/api/knowledge-tree/revisions/${childDomRevId}/revert`, {});
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${childId}/lock`, { locked: false })).status, 200);
      const revDomNameOk = await c.admin('POST', `/api/knowledge-tree/revisions/${childDomRevId}/revert`, {});
      const childDomRevsAfter = (await c.asAlpha('GET', `/api/knowledge-tree/revisions?kind=domain&target_id=${childId}`)).json.revisions;
      ok('[M-revert-domain-rename] 锁着的领域不能退回改名（409 domain_locked），解锁后退回恢复旧名并保留全部留底',
        revLockedDomName.status === 409 && revLockedDomName.json?.error === 'domain_locked'
        && revDomNameOk.status === 200 && revDomNameOk.json?.domain?.name === '风控子域'
        && revDomNameOk.json?.domain?.version === 3 && childDomRevsAfter.length === childDomRevs.length + 1,
        `locked=${revLockedDomName.status}/${revLockedDomName.json?.error},ok=${revDomNameOk.status}/${revDomNameOk.json?.domain?.name}/v${revDomNameOk.json?.domain?.version}`);
    }

    console.log('三、分叉审批防线：不绕过、不进年轮/搜索、非管理员不能批、双批只长一根、批前重核父域、待审≤5、进「关注」（M4/M5/M6/M7/M8/M17）');
    {
      const beforeState = (await c.asAlpha('GET', '/api/knowledge-tree/state')).json;
      // M4: 网页普通成员直调 POST /branches 拒 403
      const bypassWeb = await c.asAlpha('POST', '/api/knowledge-tree/branches', {
        parent_id: rootId, name: '绕过直建', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: 'x', definition: 'y' }],
      });
      ok('[M4] 普通成员直调 POST /branches 被拒 403 branch_approval_required',
        bypassWeb.status === 403 && bypassWeb.json.error === 'branch_approval_required', `${bypassWeb.status}`);

      // MCP 提新分叉 → 只进待审
      const propRes = await c.restCall(s1.token, 'knowledge_tree_propose_branch', {
        parent_id: rootId,
        name: '审批新枝',
        meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: '待审独有暗号词', definition: '审批通过前绝不应被搜索或计入年轮。' }],
        why: '拆分审批新枝沉淀细分术语',
        request_id: 'req-prop-1',
      });
      assert.equal(propRes.status, 200, propRes.raw);
      const propId = propRes.json.proposal_id;

      // M10: 同 request_id 重发提分叉幂等
      const propDup = await c.restCall(s1.token, 'knowledge_tree_propose_branch', {
        parent_id: rootId,
        name: '审批新枝',
        meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: '待审独有暗号词', definition: '审批通过前绝不应被搜索或计入年轮。' }],
        why: '拆分审批新枝沉淀细分术语',
        request_id: 'req-prop-1',
      });
      ok('[M10] 提分叉同 request_id 幂等返回同一 proposal_id',
        propDup.status === 200 && propDup.json.replayed === true && propDup.json.proposal_id === propId,
        propDup.raw.slice(0, 220));

      // M5: 待审不算年轮、不算领域/词条数、不被搜索、不进 knowledge_tree_get 正式枝
      const midState = (await c.asAlpha('GET', '/api/knowledge-tree/state')).json;
      const midSearch = await c.mcpCall(s1.token, 'knowledge_tree_search', { query: '待审独有暗号词' });
      const midSearchName = await c.mcpCall(s1.token, 'knowledge_tree_search', { query: '审批新枝' });
      const midGet = await c.mcpCall(s1.token, 'knowledge_tree_get', { domain_id: rootId });
      ok('[M5] 待审分叉不计入年轮/领域数/词条数，且不被搜到或出现在正式子领域列表',
        midState.real_rings.sum_value === beforeState.real_rings.sum_value
        && midState.totals.domains === beforeState.totals.domains
        && midState.totals.knowledge === beforeState.totals.knowledge
        && midState.totals.pending_proposals === 1
        && midSearch.payload.items.length === 0
        && midSearchName.payload.items.length === 0
        && !midGet.payload.children.some((x) => x.name === '审批新枝'),
        `sum=${midState.real_rings.sum_value}/${beforeState.real_rings.sum_value},search=${midSearch.payload.items.length}`);

      // 「关注」提供方 knowledge-tree-proposals：管理员可见（带 answer_via），普通成员不可见
      const attAdmin = await c.admin('GET', '/api/attention');
      const attAlpha = await c.asAlpha('GET', '/api/attention');
      const adminPropItem = (attAdmin.json?.items ?? []).find((x) => x.source === 'knowledge-tree-proposals' && x.source_id === String(propId));
      const alphaPropItem = (attAlpha.json?.items ?? []).find((x) => x.source === 'knowledge-tree-proposals');
      ok('首页/关注提供方 knowledge-tree-proposals 仅管理员可见，且带 answer_via 同意/不同意入口',
        Boolean(adminPropItem) && adminPropItem.detail?.name === '审批新枝'
        && adminPropItem.answer_via?.answers?.approve?.path === `/api/knowledge-tree/proposals/${propId}/approve`
        && adminPropItem.answer_via?.answers?.reject?.path === `/api/knowledge-tree/proposals/${propId}/reject`
        && !alphaPropItem,
        `admin=${Boolean(adminPropItem)},alpha=${Boolean(alphaPropItem)}`);

      // M6: 非管理员不能同意或不同意
      const memApprove = await c.asAlpha('POST', `/api/knowledge-tree/proposals/${propId}/approve`, {});
      const memReject = await c.asAlpha('POST', `/api/knowledge-tree/proposals/${propId}/reject`, { reason: '越权' });
      ok('[M6] 普通成员审批待审分叉一律 403', memApprove.status === 403 && memReject.status === 403, `${memApprove.status},${memReject.status}`);

      // M8: 同意时必须重核父领域还在且未锁（先锁住父域再点同意 → 409 拒绝且不长枝）
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: true })).status, 200);
      const approveWhileLocked = await c.admin('POST', `/api/knowledge-tree/proposals/${propId}/approve`, {});
      ok('[M8] 同意时父领域已锁被重核拦下（409 domain_locked），不长出分叉',
        approveWhileLocked.status === 409 && approveWhileLocked.json.error === 'domain_locked', `${approveWhileLocked.status}:${approveWhileLocked.raw.slice(0, 140)}`);
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${rootId}/lock`, { locked: false })).status, 200);

      // M7: 并发同意两次只长一根（1 个 200，1 个 409 proposal_already_decided）
      const [ap1, ap2] = await Promise.all([
        c.admin('POST', `/api/knowledge-tree/proposals/${propId}/approve`, {}),
        c.admin('POST', `/api/knowledge-tree/proposals/${propId}/approve`, {}),
      ]);
      const loser = ap1.status === 409 ? ap1 : ap2;
      const statuses = [ap1.status, ap2.status].sort();
      const afterApproveTree = (await c.asAlpha('GET', '/api/knowledge-tree/tree')).json;
      const grown = afterApproveTree.domains.filter((d) => d.name === '审批新枝');
      ok('[M7] 同一待审分叉并发同意两次只长出一根（200 + 409 proposal_already_decided），署名记提议智能体',
        statuses[0] === 200 && statuses[1] === 409 && loser.json?.error === 'proposal_already_decided'
        && grown.length === 1 && grown[0].created_by_name === '小风控（智能体）',
        `statuses=${statuses},loser=${loser.json?.error},grown=${grown.length},by=${grown[0]?.created_by_name}`);

      // MCP 按 proposal_id 查结果 → approved + domain_id
      const qApproved = await c.restCall(s1.token, 'knowledge_tree_propose_branch', { proposal_id: propId });
      ok('MCP 传 proposal_id 查到已长出及 domain_id',
        qApproved.status === 200 && qApproved.json.status === 'approved' && qApproved.json.domain_id === grown[0].id,
        qApproved.raw.slice(0, 220));

      // M8 之二：父领域撤回后同意被拦下（404）
      const tmpParent = (await c.admin('POST', '/api/knowledge-tree/branches', {
        parent_id: 0, name: '将撤回的父域', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: '临时', definition: '测试父撤回' }],
      })).json.domain.id;
      const propUnderTmp = (await c.restCall(s1.token, 'knowledge_tree_propose_branch', {
        parent_id: tmpParent, name: '挂在已撤父域下', meta_domain_id: 'meta-ontology',
        initial_knowledge: [{ term: '孤儿词', definition: '父域被撤后不能长出' }], why: '测试父撤回重核', request_id: 'req-prop-tmp-parent',
      })).json.proposal_id;
      assert.equal((await c.admin('POST', `/api/knowledge-tree/domains/${tmpParent}/withdraw`, {})).status, 200);
      const approveWithdrawnParent = await c.admin('POST', `/api/knowledge-tree/proposals/${propUnderTmp}/approve`, {});
      ok('[M8] 同意时父领域已撤回被重核拦下（409）', approveWithdrawnParent.status === 409, `${approveWithdrawnParent.status}:${approveWithdrawnParent.raw.slice(0, 120)}`);
      // 退回这条待审（不同意必须写原因）
      const rejEmpty = await c.admin('POST', `/api/knowledge-tree/proposals/${propUnderTmp}/reject`, { reason: '' });
      const rejOk = await c.admin('POST', `/api/knowledge-tree/proposals/${propUnderTmp}/reject`, { reason: '父领域已撤回，改挂其他域' });
      const approveAfterReject = await c.admin('POST', `/api/knowledge-tree/proposals/${propUnderTmp}/approve`, {});
      const qRej = await c.restCall(s1.token, 'knowledge_tree_propose_branch', { proposal_id: propUnderTmp });
      ok('不同意缺原因拒 400；退回后 MCP 查 proposal_id 返回 rejected 与原因，再同意拒 409 proposal_already_decided',
        rejEmpty.status === 400 && rejOk.status === 200
        && approveAfterReject.status === 409 && approveAfterReject.json?.error === 'proposal_already_decided'
        && qRej.json.status === 'rejected' && qRej.json.reject_reason.includes('父领域已撤回'),
        `${rejEmpty.status},${rejOk.status},reApprove=${approveAfterReject.status}/${approveAfterReject.json?.error},${qRej.raw.slice(0, 180)}`);

      // M17: 每会话最多 5 个待审，第 6 个被拒 429
      const sLimit = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-limit-bot', display_name: '待审限额会话' })).json;
      let fiveOk = true;
      for (let i = 1; i <= 5; i++) {
        const r = await c.restCall(sLimit.token, 'knowledge_tree_propose_branch', {
          parent_id: 0, name: `待审上限枝-${i}`, meta_domain_id: 'meta-ontology',
          initial_knowledge: [{ term: `限额词${i}`, definition: `第 ${i} 个待审` }],
          why: `测试第 ${i} 个待审`, request_id: `req-lim-${i}`,
        });
        if (r.status !== 200) fiveOk = false;
      }
      const sixth = await c.restCall(sLimit.token, 'knowledge_tree_propose_branch', {
        parent_id: 0, name: '待审上限枝-6', meta_domain_id: 'meta-ontology',
        initial_knowledge: [{ term: '限额词6', definition: '超 5 个应被拒' }],
        why: '测试第 6 个待审', request_id: 'req-lim-6',
      });
      ok('[M17] 每个会话最多 5 个待审，第 6 个拒 409/429 proposal_limit_reached',
        fiveOk && (sixth.status === 409 || sixth.status === 429) && (sixth.json.code === 'proposal_limit_reached' || sixth.json.error === 'proposal_limit_reached' || /5 个待审/.test(sixth.raw)),
        `fiveOk=${fiveOk},sixth=${sixth.status}:${sixth.raw.slice(0, 120)}`);
    }

    console.log('四、安全红线：MCP 无元领域/撤回入口、口令样式拒收不回显、60 次/小时限流（M12/M13/M15/M16）');
    {
      // M12 & M13: 元领域与撤回无任何 MCP 写入口
      const mMeta1 = await c.mcpCall(s1.token, 'knowledge_tree_meta', { id: 'meta-x', name: 'x' });
      const mMeta2 = await c.restCall(s1.token, 'knowledge_tree_meta_upsert', { id: 'meta-x' });
      const mMeta3 = await c.restCall(s1.token, 'knowledge_tree_write', { domain_id: rootId, meta_domain_id: 'meta-ontology', term: 'x', definition: 'y', why: 'z', request_id: 'req-m-extra' });
      const mWd1 = await c.mcpCall(s1.token, 'knowledge_tree_withdraw', { domain_id: rootId });
      const mWd2 = await c.restCall(s1.token, 'knowledge_tree_delete', { knowledge_id: entry1Id });
      ok('[M12/M13] 元领域写与撤回在 /mcp 与 /api/mcp-rest 均无入口且拒多余字段',
        mMeta1.rpcError?.code === -32601 && mMeta2.status === 404 && mMeta3.status === 400
        && mWd1.rpcError?.code === -32601 && mWd2.status === 404,
        `${mMeta1.rpcError?.code},${mMeta2.status},${mMeta3.status},${mWd1.rpcError?.code},${mWd2.status}`);

      // M16: 口令/令牌样子拒收，点名字段且不回显密钥内容
      const secretVal = ['sk', 'proj', 'TestFakeSecretToken9876543210abcdef'].join('-');
      const secMcp = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId,
        term: '接口配置',
        definition: `生产密钥是 ${secretVal} 请妥善保存`,
        why: '测试口令拦截',
        request_id: 'req-sec-1',
      });
      const secWhy = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId,
        term: '安全词',
        definition: '正常通用解释',
        why: ['password', 'MySuperSecret999'].join('='),
        request_id: 'req-sec-2',
      });
      const fakePem = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ') + '\nMIIEowIBAAKCAQEA';
      const secWeb = await c.asAlpha('POST', '/api/knowledge-tree/knowledge', {
        domain_id: rootId,
        term: '网页密钥词',
        definition: fakePem,
      });
      ok('[M16] 含口令/令牌/私钥内容一律拒 400 secret_content_rejected，点名 field 且绝不回显密钥原文',
        secMcp.status === 400 && (secMcp.json.code === 'secret_content_rejected' || secMcp.json.error === 'secret_content_rejected') && secMcp.json.field === 'definition' && !secMcp.raw.includes(secretVal)
        && secWhy.status === 400 && (secWhy.json.code === 'secret_content_rejected' || secWhy.json.error === 'secret_content_rejected') && secWhy.json.field === 'why' && !secWhy.raw.includes('MySuperSecret999')
        && secWeb.status === 400 && secWeb.json.error === 'secret_content_rejected' && !secWeb.raw.includes('BEGIN RSA PRIVATE KEY'),
        `${secMcp.status}/${secMcp.json?.code || secMcp.json?.error}/${secMcp.json?.field},${secWhy.status}/${secWhy.json?.code || secWhy.json?.error}/${secWhy.json?.field},${secWeb.status}`);

      // 补测变异防线 3：改已有词条（MCP 与网页）以及改领域名时写进口令样内容同样拒 400 且不回显密钥
      const secEditMcp = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: entry2Id,
        version: 1,
        definition: `改词条时混入 ${secretVal} 必须被拒`,
        why: '测改词条口令拦截',
        request_id: 'req-sec-edit-1',
      });
      const secEditTerm = await c.restCall(s1.token, 'knowledge_tree_write', {
        knowledge_id: entry2Id,
        version: 1,
        term: ['token', 'ghp_1234567890abcdefghijklmnopqrstuv'].join('='),
        why: '测改名词口令拦截',
        request_id: 'req-sec-edit-term',
      });
      const secEditWeb = await c.asAlpha('PATCH', `/api/knowledge-tree/knowledge/${entry2Id}`, {
        version: 1,
        definition: `网页改词条混入 ${secretVal}`,
        why: '测网页改词条口令拦截',
      });
      const secRenameDom = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: childId,
        version: 3,
        name: ['api_key', 'sk_live_abcdefgh1234567890'].join('='),
        why: '测改领域名口令拦截',
        request_id: 'req-sec-rename-1',
      });
      ok('[M16-edit] 改已有词条（MCP/网页）与改领域名含口令样内容均拒 400 secret_content_rejected 且不回显密钥',
        secEditMcp.status === 400 && (secEditMcp.json?.code === 'secret_content_rejected' || secEditMcp.json?.error === 'secret_content_rejected') && secEditMcp.json?.field === 'definition' && !secEditMcp.raw.includes(secretVal)
        && secEditTerm.status === 400 && (secEditTerm.json?.code === 'secret_content_rejected' || secEditTerm.json?.error === 'secret_content_rejected') && secEditTerm.json?.field === 'term' && !secEditTerm.raw.includes('ghp_1234567890')
        && secEditWeb.status === 400 && secEditWeb.json?.error === 'secret_content_rejected' && !secEditWeb.raw.includes(secretVal)
        && secRenameDom.status === 400 && (secRenameDom.json?.code === 'secret_content_rejected' || secRenameDom.json?.error === 'secret_content_rejected') && !secRenameDom.raw.includes('sk_live_abcdefgh'),
        `mcpDef=${secEditMcp.status}/${secEditMcp.json?.code || secEditMcp.json?.error},mcpTerm=${secEditTerm.status},web=${secEditWeb.status},rn=${secRenameDom.status}`);

      // M15: 单会话每小时最多 60 次写，第 61 次 429
      const sRate = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-rate-bot', display_name: '限流压测会话' })).json;
      let rate60Ok = true;
      for (let i = 1; i <= 60; i++) {
        const r = await c.restCall(sRate.token, 'knowledge_tree_write', {
          domain_id: childId,
          term: `限流词条-${i}`,
          definition: `每小时第 ${i} 次写入验证`,
          why: '测试每小时 60 次上限',
          request_id: `req-rate-${i}`,
        });
        if (r.status !== 200) { rate60Ok = false; break; }
      }
      const rate61 = await c.restCall(sRate.token, 'knowledge_tree_write', {
        domain_id: childId,
        term: '限流词条-61',
        definition: '第 61 次应被限流拦截',
        why: '测试第 61 次',
        request_id: 'req-rate-61',
      });
      ok('[M15] 单会话每小时 60 次写放行，第 61 次拒 429 rate_limited',
        rate60Ok && rate61.status === 429 && (rate61.json.code === 'rate_limited' || rate61.json.error === 'rate_limited' || /60 次/.test(rate61.raw)),
        `rate60Ok=${rate60Ok},rate61=${rate61.status}:${rate61.raw.slice(0, 120)}`);
    }

    console.log('五、20 个会话同时改同一词条（只成 1 次，其余 19 次 409 带最新内容）');
    {
      const targetRes = await c.restCall(s1.token, 'knowledge_tree_write', {
        domain_id: rootId,
        term: '并发竞争词条',
        definition: '初始版本 v1 内容',
        why: '20 并发压测目标',
        request_id: 'req-race-init',
      });
      assert.equal(targetRes.status, 200, targetRes.raw);
      const raceId = targetRes.json.knowledge_id;

      const racers = [];
      for (let i = 1; i <= 20; i++) {
        const s = (await c.admin('POST', '/api/mcp/sessions', { name: `kt-race-${i}`, display_name: `并发会话${i}` })).json;
        racers.push({ i, token: s.token });
      }
      const results = await Promise.all(racers.map((r) => c.restCall(r.token, 'knowledge_tree_write', {
        knowledge_id: raceId,
        version: 1,
        definition: `由并发会话${r.i}改写的版本`,
        why: `并发竞争测试 #${r.i}`,
        request_id: `req-race-${r.i}`,
      })));
      const wins = results.filter((r) => r.status === 200);
      const conflicts = results.filter((r) => r.status === 409);
      const winnerDef = wins[0]?.json?.definition ?? '';
      const allConflictsSeeWinner = conflicts.every((r) => r.json?.current?.version === 2 && r.json?.current?.definition === winnerDef);
      const revs = (await c.asAlpha('GET', `/api/knowledge-tree/revisions?kind=knowledge&target_id=${raceId}`)).json.revisions;
      ok('20 个会话同时改同一词条：恰 1 个成功（v2）、19 个 409 且全带赢家最新内容、留底恰 1 条',
        wins.length === 1 && conflicts.length === 19 && allConflictsSeeWinner && revs.length === 1,
        `wins=${wins.length},conflicts=${conflicts.length},seeWinner=${allConflictsSeeWinner},revs=${revs.length}`);
    }

    console.log('六、对抗权限组：吊销会话、停用责任人、无写权限主体、网关关闭（M14）');
    {
      // 1. 吊销会话立刻 401
      const sRev = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-rev-bot', display_name: '待吊销写会话' })).json;
      assert.equal((await c.admin('DELETE', `/api/mcp/sessions/${sRev.id}`)).status, 200);
      const revMcp = await c.rpc('tools/call', {
        name: 'knowledge_tree_write',
        arguments: { domain_id: rootId, term: '吊销后写', definition: '不应成功', why: '测吊销', request_id: 'req-rev-1' },
      }, sRev.token);
      const revRest = await c.restCall(sRev.token, 'knowledge_tree_propose_branch', {
        parent_id: 0, name: '吊销提分叉', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }], why: '测吊销', request_id: 'req-rev-2',
      });
      ok('[M14] 吊销令牌后 /mcp 与 /api/mcp-rest 写/提分叉均立刻 401',
        revMcp.status === 401 && revRest.status === 401, `${revMcp.status},${revRest.status}`);

      // 2. 绑定无写权限主体（guest）→ 403；绑定 member → 可写，停用责任人后立刻 401
      const db = new DatabaseSync(join(OUT, 'main', 'workbench-market.db'), { timeout: 5000 });
      const now = Date.now();
      db.prepare(`INSERT INTO principals (id, id_key, kind, display_name, status, owner) VALUES (?, ?, 'person', ?, 'active', '')`).run('user:kt-guest', 'user:kt-guest', '只读访客');
      db.prepare(`INSERT INTO principals (id, id_key, kind, display_name, status, owner) VALUES (?, ?, 'person', ?, 'active', '')`).run('user:kt-member', 'user:kt-member', '可写成员');
      const grantActive = (principalId, role, expiresAt = null, source = 'manual') => {
        const g = db.prepare(`INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?, ?, '*', ?, 'test', 'draft', 'admin', ?, ?, ?) RETURNING id`).get(principalId, role, expiresAt, now, now, source);
        db.prepare(`UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?`).run(now, g.id);
        db.prepare(`UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?`).run(now, g.id);
        return g.id;
      };
      grantActive('user:kt-member', 'member');
      const guestMemId = grantActive('user:kt-guest', 'member', null, 'migration');
      db.prepare(`UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?`).run(now, guestMemId);
      grantActive('user:kt-guest', 'guest', now + 86_400_000);

      const sGuest = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-guest-bot', display_name: '访客会话' })).json;
      const sMem = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-mem-bot', display_name: '成员会话' })).json;
      db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run('user:kt-guest', sGuest.id);
      db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run('user:kt-member', sMem.id);

      const gWrite = await c.restCall(sGuest.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '访客越权写', definition: '不应写入', why: '测无写权', request_id: 'req-guest-1',
      });
      const gProp = await c.restCall(sGuest.token, 'knowledge_tree_propose_branch', {
        parent_id: 0, name: '访客提分叉', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }], why: '测无写权', request_id: 'req-guest-2',
      });
      const mWrite = await c.restCall(sMem.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '成员正常写', definition: '有写权可写', why: '测有写权', request_id: 'req-mem-1',
      });
      db.prepare(`UPDATE principals SET status = 'disabled' WHERE id = 'user:kt-member'`).run();
      db.close();
      const mDisabled = await c.restCall(sMem.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '停用后写', definition: '不应写入', why: '测停用', request_id: 'req-mem-2',
      });
      ok('[M14] 无写权限责任人拒 403；停用责任人后立刻 401',
        gWrite.status === 403 && gProp.status === 403 && mWrite.status === 200 && mDisabled.status === 401,
        `guest=${gWrite.status}/${gProp.status},mem=${mWrite.status},disabled=${mDisabled.status}`);

      // 补测变异防线 4 & 5：能读不能写（仅 knowledge-tree.read）的责任人 → MCP 读通、写 403、提分叉 403；
      // 另配「只写词不提分叉」与「只提分叉不写词」两类细粒度角色，且测 POST /branches 对两种人回不同错误码
      const makeCustomRole = async (id, name, actions) => {
        const cp = await c.admin('POST', '/api/roles/guest/copy', { id, name });
        assert.ok(cp.status === 200 || cp.status === 201, `复制角色 ${id} 失败: ${cp.status} ${cp.raw}`);
        const put = await c.admin('PUT', `/api/roles/${id}`, { permissions: [{ actions }] });
        assert.equal(put.status, 200, `配置角色 ${id} 失败: ${put.status} ${put.raw}`);
        const app = await c.admin('POST', `/api/roles/${id}/approve`, {});
        assert.ok(app.status === 200 || (app.status === 409 && app.json?.error === 'nothing_pending'), `批准角色 ${id} 失败: ${app.status} ${app.raw}`);
      };
      await makeCustomRole('ktree-ro-only', '合成·知识树仅读', ['knowledge-tree.read']);
      await makeCustomRole('ktree-kw-only', '合成·知识树仅写词', ['knowledge-tree.read', 'knowledge-tree.knowledge-write']);
      await makeCustomRole('ktree-br-only', '合成·知识树仅提分叉', ['knowledge-tree.read', 'knowledge-tree.branch-create']);

      const sRo = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-ro-bot', display_name: '仅读智能体' })).json;
      const sKw = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-kw-bot', display_name: '仅写词智能体' })).json;
      const sBr = (await c.admin('POST', '/api/mcp/sessions', { name: 'kt-br-bot', display_name: '仅提分叉智能体' })).json;

      // 先让 beta 登一次触发 migrateOnSight，再收回其默认 member 授予并只授 ktree-ro-only，对比 alpha（能提不能直长）在 POST /branches 的返回码
      assert.equal((await c.asBeta('GET', '/api/knowledge-tree/state')).status, 200);
      const db2 = new DatabaseSync(join(OUT, 'main', 'workbench-market.db'), { timeout: 5000 });
      const now2 = Date.now();
      const setupPrincipalRole = (pid, dname, roleId, sessId) => {
        db2.prepare(`INSERT INTO principals (id, id_key, kind, display_name, status, owner) VALUES (?, ?, 'person', ?, 'active', '')`).run(pid, pid, dname);
        const gMig = db2.prepare(`INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?, 'member', '*', NULL, 'test', 'draft', 'admin', ?, ?, 'migration') RETURNING id`).get(pid, now2, now2);
        db2.prepare(`UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?`).run(now2, gMig.id);
        db2.prepare(`UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?`).run(now2, gMig.id);
        db2.prepare(`UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?`).run(now2, gMig.id);
        const g = db2.prepare(`INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?, ?, '*', NULL, 'test', 'draft', 'admin', ?, ?, 'manual') RETURNING id`).get(pid, roleId, now2, now2);
        db2.prepare(`UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?`).run(now2, g.id);
        db2.prepare(`UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?`).run(now2, g.id);
        if (sessId) db2.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run(pid, sessId);
      };
      setupPrincipalRole('user:kt-ro', '仅读责任人', 'ktree-ro-only', sRo.id);
      setupPrincipalRole('user:kt-kw', '仅写词责任人', 'ktree-kw-only', sKw.id);
      setupPrincipalRole('user:kt-br', '仅提分叉责任人', 'ktree-br-only', sBr.id);
      // 让 beta 成为「连提分叉都不能的仅读用户」，对比 alpha（能提分叉但不能直接长）在 POST /branches 的返回码
      db2.prepare(`UPDATE grants SET status = 'revoked', updated_at = ? WHERE principal_id = 'user:beta'`).run(now2);
      const gBeta = db2.prepare(`INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES ('user:beta', 'ktree-ro-only', '*', NULL, 'test', 'draft', 'admin', ?, ?, 'manual') RETURNING id`).get(now2, now2);
      db2.prepare(`UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?`).run(now2, gBeta.id);
      db2.prepare(`UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?`).run(now2, gBeta.id);
      db2.close();

      // 仅读责任人：读（get/search）照常 200，写 403，提分叉 403
      const roGet = await c.mcpCall(sRo.token, 'knowledge_tree_get', { domain_id: rootId });
      const roSearch = await c.mcpCall(sRo.token, 'knowledge_tree_search', { query: '熔断阈值' });
      const roWrite = await c.restCall(sRo.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '仅读试图写', definition: '应 403', why: '测仅读拒写', request_id: 'req-ro-w1',
      });
      const roProp = await c.restCall(sRo.token, 'knowledge_tree_propose_branch', {
        parent_id: rootId, name: '仅读试图提分叉', meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: 'a', definition: 'b' }], why: '测仅读拒提分叉', request_id: 'req-ro-p1',
      });
      ok('[M-mcp-action-split-ro] 能读不能写的责任人：MCP 读（get/search）200，写与提分叉均 403',
        !roGet.isError && roGet.payload?.id === rootId && !roSearch.isError && roSearch.payload?.total >= 1
        && roWrite.status === 403 && roProp.status === 403,
        `get=${!roGet.isError},search=${!roSearch.isError},write=${roWrite.status},prop=${roProp.status}`);

      // 细粒度拆分：仅写词能写不能提分叉；仅提分叉能提分叉不能写词
      const kwWrite = await c.restCall(sKw.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '仅写词验证词', definition: '只含 knowledge-write 权限可写词。', why: '测细粒度写词', request_id: 'req-kw-w1',
      });
      const kwProp = await c.restCall(sKw.token, 'knowledge_tree_propose_branch', {
        parent_id: rootId, name: '仅写词提分叉', meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: 'a', definition: 'b' }], why: '测细粒度拒提分叉', request_id: 'req-kw-p1',
      });
      const brWrite = await c.restCall(sBr.token, 'knowledge_tree_write', {
        domain_id: rootId, term: '仅提分叉写词', definition: '无 knowledge-write 应 403', why: '测细粒度拒写词', request_id: 'req-br-w1',
      });
      const brProp = await c.restCall(sBr.token, 'knowledge_tree_propose_branch', {
        parent_id: rootId, name: '仅提分叉验证枝', meta_domain_id: 'meta-evidence',
        initial_knowledge: [{ term: 'a', definition: 'b' }], why: '测细粒度提分叉', request_id: 'req-br-p1',
      });
      ok('[M-mcp-action-split-fine] MCP 写严格判 knowledge-write、提分叉严格判 branch-create（互不串权）',
        kwWrite.status === 200 && kwProp.status === 403 && brWrite.status === 403 && brProp.status === 200,
        `kw=${kwWrite.status}/${kwProp.status},br=${brWrite.status}/${brProp.status}`);

      // POST /branches 两种拒绝码实测：能提不能直长（alpha）回 branch_approval_required；连提分叉都不能（beta 仅读）回 knowledge_tree_forbidden
      const alphaDirect = await c.asAlpha('POST', '/api/knowledge-tree/branches', {
        parent_id: rootId, name: '能提不能直长', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: 'x', definition: 'y' }],
      });
      const betaDirect = await c.asBeta('POST', '/api/knowledge-tree/branches', {
        parent_id: rootId, name: '连提都不能', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: 'x', definition: 'y' }],
      });
      ok('[Review-branches-403] POST /branches：能提分叉的成员回 branch_approval_required，不能提分叉的仅读用户回 knowledge_tree_forbidden',
        alphaDirect.status === 403 && alphaDirect.json?.error === 'branch_approval_required'
        && betaDirect.status === 403 && betaDirect.json?.error === 'knowledge_tree_forbidden',
        `alpha=${alphaDirect.status}/${alphaDirect.json?.error},beta=${betaDirect.status}/${betaDirect.json?.error}`);
    }
  } finally {
    await srv.stop();
  }

  // 七、服务级恢复与清理：approveProposal 三断点恢复 + mcp_write_ops 7 天清理与按编号现读 + 孤儿留底过滤
  console.log('七、服务级恢复与清理：approveProposal 三断点续写、mcp_write_ops 7 天清理/不存全文/现读、孤儿留底过滤');
  {
    const recDir = join(OUT, 'service-recovery');
    mkdirSync(recDir, { recursive: true });
    const recPort = await freePort();
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), '--service-recovery'],
      {
        cwd: ROOT,
        env: { ...process.env, NODE_ENV: 'test', PORT: String(recPort), DATA_DIR: recDir, WM_DATA_DIR: recDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { out += String(d); });
    const rc = await new Promise((resolve) => child.once('exit', resolve));
    ok('[Review-2/3/4] approveProposal 三断点恢复 + mcp_write_ops 7 天清理/不存全文/按编号现读 + 孤儿留底过滤全部通过',
      rc === 0 && out.includes('SERVICE_RECOVERY_OK'),
      `rc=${rc} ${out.slice(-500)}`);
  }

  // 网关关闭（MCP_GATEWAY=off）：匿名无会话调用写工具一样 403 拒
  {
    const srvOff = await startServer(join(OUT, 'gw-off'), { MCP_GATEWAY: 'off' });
    const cOff = makeClient(srvOff.base);
    try {
      const r1 = await cOff.restCall('', 'knowledge_tree_write', {
        domain_id: 1, term: '网关关写', definition: '不应写入', why: '测网关关', request_id: 'req-off-1',
      });
      const r2 = await cOff.restCall('', 'knowledge_tree_propose_branch', {
        parent_id: 0, name: '网关关提分叉', meta_domain_id: 'meta-ontology', initial_knowledge: [{ term: 'a', definition: 'b' }], why: '测网关关', request_id: 'req-off-2',
      });
      ok('[M14] MCP_GATEWAY=off 匿名调用写工具与提分叉均被拒 403',
        r1.status === 403 && r2.status === 403, `${r1.status},${r2.status}`);
    } finally {
      await srvOff.stop();
    }
  }

  rmSync(OUT, { recursive: true, force: true });
  console.log(`\n===== knowledge-tree-write-test ${pass + fail} 项：${pass} 通过 / ${fail} 失败 =====`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
