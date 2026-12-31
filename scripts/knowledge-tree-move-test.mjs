#!/usr/bin/env node
/**
 * 知识树收拢散落的词条：挪枝、标「已被哪条取代」、别名（隔离实例，词条全是编的）。
 *   一、挪枝：knowledge_id + version + domain_id 把这条挪过去，编号、写的人、改动记录都留着，条数和年轮不变；
 *       锁着的词条、锁着的枝（来处或去处）、元领域、去处已有同名、版本对不上，一律拒，词条原样不动；
 *       退回那一次就挪回去，之后别人改的字不跟着退；八个人同时挪同一条只成一次；没登录、已吊销、只能看的都挪不了。
 *   二、被取代：搜的时候新的在前、旧的写明「已被 #N 取代」，新的自己没搜中也带出来；指自己、兜圈、指不在树上的都拒；
 *       取代它的那条撤回了，旧的照旧有效，恢复了又自动算数。
 *   三、别名：搜旧名找得到；同一根枝里一个说法只归一条（新写、改、挪、恢复都核）；口令样的内容拒收不回显。
 *   四、升级：旧库没有这几列也读得出、改得动；没用到新参数的请求，幂等摘要和升级前逐字一样。
 *   五、页面上怎么排、怎么说、存的时候送哪几项；流程里写的方法名，那条被取代了就认取代它的那条（web/src 的纯函数）。
 *
 *   node scripts/knowledge-tree-move-test.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const ROOT = process.cwd();
const OUT = join(ROOT, 'tmp', `knowledge-tree-move-test-${process.pid}`);
const PRELOAD = join(ROOT, 'scripts', 'identity-fake-preload.mjs');
const ADMIN_TOKEN = 'kt-move-test-admin-token-0123456789abcdef';

// ── 四、升级：先照旧版的列把库建好、放进旧数据，再让现在的服务打开它 ──
if (process.argv.includes('--upgrade')) {
  const { svc } = await import('../server/src/context.ts');
  const { createBench } = await import('../server/src/services/bench-registry.ts');
  const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
  const T0 = 1_700_000_000_000;
  const at = { actor: 'test', at: T0 };
  const col = (name, type, required = false) => ({ name, type, label: name, ...(required ? { required: true } : {}) });
  try {
    createBench({ slug: 'knowledge-tree', title: '知识树' }, 'test', T0);
    const s = await benchStore('knowledge-tree');
    await s.defineDataset({
      name: 'knowledge_entries', title: '知识名词解释库', key: ['id'],
      columns: [
        { name: 'id', type: 'integer', label: '词条编号', auto: true }, col('domain_id', 'integer', true), col('term', 'text', true), col('definition', 'text', true),
        col('created_by', 'text', true), col('created_by_name', 'text', true), col('updated_by', 'text', true), col('updated_at', 'integer', true),
        col('status', 'text'), col('withdrawn_by', 'text'), col('withdrawn_at', 'integer'), col('version', 'integer'), col('locked', 'boolean'),
        col('locked_by', 'text'), col('locked_at', 'integer'), col('updated_by_name', 'text'), col('request_id', 'text'),
      ],
    }, at);
    await s.defineDataset({
      name: 'knowledge_revisions', title: '知识树修改留底记录', key: ['id'],
      columns: [
        { name: 'id', type: 'integer', label: '留底编号', auto: true }, col('target_kind', 'text', true), col('target_id', 'integer', true), col('domain_id', 'integer', true),
        col('from_version', 'integer', true), col('to_version', 'integer', true), col('before_term', 'text', true), col('before_definition', 'text'),
        col('after_term', 'text', true), col('after_definition', 'text'), col('why', 'text', true), col('actor_by', 'text', true), col('actor_name', 'text', true),
        col('created_at', 'integer', true), col('request_id', 'text'), col('reverted_from_revision_id', 'integer'),
      ],
    }, at);
    const who = { created_by: 'u1', created_by_name: '甲', updated_by: 'u1', updated_by_name: '甲', updated_at: T0, status: 'active', withdrawn_by: '', withdrawn_at: 0, locked: false, locked_by: '', locked_at: 0, request_id: '' };
    await s.append('knowledge_entries', [{ ...who, domain_id: 1, term: '老词条', definition: '第二版的解释', version: 2 }], { ...at, idemKey: 'old-entry' });
    await s.append('knowledge_revisions', [{
      target_kind: 'knowledge', target_id: 1, domain_id: 1, from_version: 1, to_version: 2, before_term: '老词条', before_definition: '第一版的解释',
      after_term: '老词条', after_definition: '第二版的解释', why: '补一句', actor_by: 'u1', actor_name: '甲', created_at: T0, request_id: '', reverted_from_revision_id: 0,
    }], { ...at, idemKey: 'old-revision' });

    const tree = svc('knowledgeTree');
    const admin = { by: 'admin-token', name: '管理员' }, bot = { by: 'mcp:session:7', name: '小整理（智能体）' };
    const first = await tree.createBranch({ parent_id: 0, name: '第一根枝', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: '新词条', definition: '升级后写的。' }] }, admin);
    const second = await tree.createBranch({ parent_id: 0, name: '第二根枝', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: '另一条', definition: '也是升级后写的。' }] }, admin);
    assert.equal(first.ok && first.domain.id, 1);
    assert.equal(second.ok && second.domain.id, 2);
    const read = async () => (await tree.getTree()).domains.flatMap((d) => d.knowledge).find((k) => k.id === 1);
    const old = await read();
    assert.deepEqual([old.term, old.definition, old.version, old.superseded_by, old.see_also, old.aliases, old.replaced_by], ['老词条', '第二版的解释', 2, 0, [], [], 0], '旧词条读得出，新的几项是空的');
    const [oldRev] = await tree.listRevisions('knowledge', 1);
    assert.deepEqual([oldRev.before_definition, oldRev.before_domain_id, oldRev.before_domain_name, oldRev.before_links], ['第一版的解释', 0, '', null], '旧留底读得出，没有挪枝');

    // 没用到新参数的请求：摘要和升级前逐字一样，升级前发过的原样重发仍认得出
    const plain = await tree.updateKnowledge({ id: 1, version: 2, definition: '第三版的解释', why: '再补一句', request_id: 'plain-edit' }, bot, T0, { enforceRateLimit: true, requireRequestId: true });
    const added = await tree.addKnowledge({ domain_id: 1, term: '再来一条', definition: '照旧的写法。', why: '照旧', request_id: 'plain-add' }, bot, T0, { enforceRateLimit: true, requireWhy: true, requireRequestId: true });
    assert.equal(plain.ok && added.ok, true);
    const ops = (await s.query({ dataset: 'mcp_write_ops', limit: 50 })).rows;
    const digest = (id) => ops.find((r) => r.request_id === id)?.payload_digest;
    assert.equal(digest('plain-edit'), '{"op":"write_update_entry","id":1,"version":2,"term":null,"definition":"第三版的解释","why":"再补一句"}', '改词条的摘要逐字不变');
    assert.equal(digest('plain-add'), '{"op":"write_create","domain_id":1,"term":"再来一条","definition":"照旧的写法。"}', '新写词条的摘要逐字不变');

    // 旧词条挪得动；退回升级前那次改字，不会连带挪回去
    const moved = await tree.updateKnowledge({ id: 1, version: 3, domain_id: 2, why: '归到第二根枝' }, bot, T0);
    assert.equal(moved.ok && moved.entry.domain_id, 2);
    const back = await tree.revertRevision(oldRev.id, admin, true, undefined, T0);
    assert.deepEqual([back.ok, back.entry?.definition, back.entry?.domain_id, back.revision?.before_domain_id], [true, '第一版的解释', 2, 0], '退回旧的那次改字：字回去了，枝不动');
  } finally {
    await closeBenchStores();
  }
  console.log('UPGRADE_OK');
  process.exit(0);
}

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); return; }
  fail++;
  console.error(`  ✗ ${name}${detail === undefined ? '' : `：${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 420)}`}`);
};

/** 一节里中途抛错也记成一条不过，别的节照跑，末尾的计数照样打得出来 */
async function section(title, run) {
  console.log(title);
  try { await run(); } catch (e) { ok(`${title}：这一节没跑完`, false, e?.stack ?? String(e)); }
}

async function startServer(dataDir) {
  mkdirSync(join(dataDir, 'home'), { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, join(ROOT, 'server', 'src', 'index.ts')], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1', WM_CONTROL_PORT: '0', DATA_DIR: dataDir, HOME: join(dataDir, 'home'),
      ADMIN_TOKEN, WM_LOGIN_GATE: 'off', MCP_GATEWAY: 'on', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (d) => { log += String(d); });
  child.stderr?.on('data', (d) => { log += String(d); });
  let up = false;
  for (const end = Date.now() + 40_000; !up && Date.now() < end && child.exitCode === null;) {
    try { up = (await fetch(`${base}/api/health`)).ok; } catch { /* 还没起来 */ }
    if (!up) await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(up, true, `隔离实例没起来：${log.slice(-600)}`);
  return { base, stop: async () => { child.kill('SIGTERM'); await new Promise((r) => { if (child.exitCode !== null) r(); else child.once('exit', r); }); } };
}

const srv = await startServer(join(OUT, 'main'));
try {
  const api = async (method, path, body, headers = {}) => {
    const r = await fetch(`${srv.base}${path}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await r.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* 不是 JSON */ }
    return { status: r.status, raw, json, code: json?.code ?? json?.error };
  };
  const K = '/api/knowledge-tree';
  const admin = (method, path, body) => api(method, K + path, body, { 'x-admin-token': ADMIN_TOKEN });
  const member = (method, path, body) => api(method, K + path, body, { 'x-forwarded-for': '192.0.2.88', 'sec-fetch-site': 'same-origin', cookie: `session_id=${SESSIONS.alpha}` });
  const session = async (name, display) => (await api('POST', '/api/mcp/sessions', { name, display_name: display }, { 'x-admin-token': ADMIN_TOKEN })).json;
  const tool = (token, name, args) => api('POST', `/api/mcp-rest/tools/${name}`, args, token ? { authorization: `Bearer ${token}` } : {});
  let seq = 0;
  const writer = (token) => (args) => tool(token, 'knowledge_tree_write', { why: '整理词条', request_id: `move-${++seq}`, ...args });
  const bot = await session('kt-move-bot', '小整理');
  const write = writer(bot.token);
  const readEntry = async (id) => (await tool(bot.token, 'knowledge_tree_get', { knowledge_id: id })).json;
  const readBranch = async (id) => (await tool(bot.token, 'knowledge_tree_get', { domain_id: id })).json;
  const search = async (query) => (await tool(bot.token, 'knowledge_tree_search', { query })).json;
  const revisions = async (id) => (await member('GET', `/revisions?kind=knowledge&target_id=${id}`)).json.revisions;
  const branch = async (name, items) => {
    const r = await admin('POST', '/branches', { parent_id: 0, name, meta_domain_id: 'meta-evidence', initial_knowledge: items.map(([term, definition]) => ({ term, definition })) });
    assert.equal(r.status, 201, r.raw);
    return { id: r.json.domain.id, ids: r.json.knowledge.map((k) => k.id) };
  };
  const lock = (kind, id, locked) => admin('POST', `/${kind}/${id}/lock`, { locked });

  await section('一、挪枝', async () => {
    const A = await branch('投放方法', [['归因窗口', '点击之后多少天内的转化算在它头上。'], ['出价上限', '一次点击最多肯付多少。'], ['人群包', '投放时圈定的一批人。']]);
    const B = await branch('归因口径', [['末次点击', '转化算给最后一次点击。'], ['人群包', '归因时按人群拆开看的那一批。']]);
    const L = await branch('定稿口径', [['定稿词', '管理员定稿的解释。']]);
    const [win, bid, crowd] = A.ids;

    const s0 = (await member('GET', '/state')).json;
    const mv = await write({ knowledge_id: win, version: 1, domain_id: B.id, why: '归因的说法都放在这根枝上' });
    ok('挪过去：应答写明是挪、从哪根枝到哪根枝，版本加一', mv.status === 200 && mv.json.action === 'moved_knowledge' && mv.json.knowledge_id === win && mv.json.domain_id === B.id && mv.json.version === 2
      && mv.json.from_domain_id === A.id && mv.json.from_domain_name === '投放方法' && mv.json.to_domain_id === B.id && mv.json.to_domain_name === '归因口径', mv.raw);
    const s1 = (await member('GET', '/state')).json;
    const [inA, inB, one] = [await readBranch(A.id), await readBranch(B.id), await readEntry(win)];
    ok('编号和写的人不变，旧枝里没有了、新枝里有，条数和年轮都没动', !inA.knowledge.some((k) => k.id === win) && inB.knowledge.some((k) => k.id === win)
      && one.created_by_name === inA.knowledge[0].created_by_name && one.path.join('/') === '归因口径/归因窗口'
      && s1.totals.knowledge === s0.totals.knowledge && s1.totals.domains === s0.totals.domains && s1.real_rings.sum_value === s0.real_rings.sum_value, one);
    const r1 = await revisions(win);
    ok('留底记一行「从哪枝挪到哪枝」，名词和解释没变', r1.length === 1 && r1[0].before_domain_id === A.id && r1[0].before_domain_name === '投放方法' && r1[0].after_domain_id === B.id && r1[0].after_domain_name === '归因口径'
      && r1[0].before_term === r1[0].after_term && r1[0].before_definition === r1[0].after_definition && r1[0].why === '归因的说法都放在这根枝上' && r1[0].actor_name === '小整理（智能体）', r1);

    const both = await write({ knowledge_id: bid, version: 1, domain_id: B.id, definition: '一次点击最多肯付多少，按归因后的价值定。' });
    const r2 = await revisions(bid);
    ok('同一次里又挪又改字：都生效，合成一行留底', both.json?.action === 'moved_knowledge' && both.json.definition.endsWith('归因后的价值定。') && r2.length === 1 && r2[0].before_domain_id === A.id && r2[0].before_definition === '一次点击最多肯付多少。', both.raw);

    const same = await write({ knowledge_id: win, version: 2, domain_id: B.id });
    const sameEdit = await write({ knowledge_id: win, version: 2, domain_id: B.id, definition: '点击之后几天内的转化算在它头上，一般取 7 天。' });
    ok('填的就是它现在这根枝：不算挪，只当改字；什么都没改照旧说「无需修改」', same.status === 400 && same.code === 'no_changes' && sameEdit.json?.action === 'updated_knowledge' && sameEdit.json.version === 3 && !('from_domain_id' in sameEdit.json), sameEdit.raw);

    // 重发
    const rid = 'move-resend';
    const back1 = await write({ knowledge_id: win, version: 3, domain_id: A.id, request_id: rid });
    const back2 = await write({ knowledge_id: win, version: 3, domain_id: A.id, request_id: rid });
    const back3 = await write({ knowledge_id: win, version: 3, domain_id: L.id, request_id: rid });
    ok('同一个请求号重发只算一次，应答照样写从哪到哪；拿它挪去别处拒', back1.json?.version === 4 && back2.json?.replayed === true && back2.json.version === 4 && back2.json.action === 'moved_knowledge' && back2.json.from_domain_name === '归因口径'
      && back3.status === 409 && back3.code === 'request_id_conflict' && (await revisions(win)).length === 3, [back2.raw, back3.raw]);

    // 该拒的
    await lock('knowledge', crowd, true);
    const lockedEntry = await write({ knowledge_id: crowd, version: 1, domain_id: L.id });
    await lock('knowledge', crowd, false);
    await lock('domains', A.id, true);
    const lockedFrom = await write({ knowledge_id: crowd, version: 1, domain_id: L.id });
    await lock('domains', A.id, false);
    await lock('domains', L.id, true);
    const lockedTo = await write({ knowledge_id: crowd, version: 1, domain_id: L.id });
    const lockedToWeb = await member('PATCH', `/knowledge/${crowd}`, { version: 1, domain_id: L.id, why: '挪一下' });
    await lock('domains', L.id, false);
    ok('锁着的词条、来处锁着、去处锁着：都拒，写明是哪一个锁着', lockedEntry.status === 409 && lockedEntry.code === 'entry_locked' && lockedFrom.status === 409 && lockedFrom.code === 'domain_locked' && lockedFrom.raw.includes('投放方法')
      && lockedTo.status === 409 && lockedTo.code === 'domain_locked' && lockedTo.json.field === 'domain_id' && lockedTo.raw.includes('定稿口径') && lockedToWeb.status === 409 && lockedToWeb.code === 'domain_locked', [lockedEntry.raw, lockedFrom.raw, lockedTo.raw]);
    const metas = [await write({ knowledge_id: crowd, version: 1, domain_id: 0 }), await write({ knowledge_id: crowd, version: 1, domain_id: 'meta-evidence' }), await member('PATCH', `/knowledge/${crowd}`, { version: 1, domain_id: 'meta-ontology', why: '挪' }),
      await write({ knowledge_id: 'meta-ontology', version: 1, domain_id: A.id })];
    ok('元领域：挪进去、把它自带的名词挪出来，都拒，写明由管理员维护', metas.every((r) => r.status === 400 && r.code === 'meta_domain_readonly' && r.raw.includes('管理员维护')), metas.map((r) => r.raw));
    const dup = await write({ knowledge_id: crowd, version: 1, domain_id: B.id });
    ok('去处已有同名：拒，给出那一条的编号', dup.status === 409 && dup.code === 'term_duplicate' && dup.json.existing?.knowledge_id === B.ids[1] && dup.json.existing.domain_id === B.id && dup.raw.includes(`#${B.ids[1]}`), dup.raw);
    const stale = await write({ knowledge_id: crowd, version: 7, domain_id: L.id });
    const noVersion = await write({ knowledge_id: crowd, domain_id: L.id });
    ok('版本对不上照旧拒并带现在的内容，没写版本也拒', stale.status === 409 && stale.code === 'version_conflict' && stale.json.current?.version === 1 && stale.json.current.domain_id === A.id && noVersion.status === 400 && noVersion.code === 'version_invalid', [stale.raw, noVersion.raw]);
    const gone = await branch('撤掉的枝', [['临时词', '占个位置。']]);
    await admin('POST', `/domains/${gone.id}/withdraw`, {});
    const bads = [await write({ knowledge_id: crowd, version: 1, domain_id: gone.id }), await write({ knowledge_id: crowd, version: 1, domain_id: 99999 }), await write({ knowledge_id: gone.ids[0], version: 1, domain_id: A.id })];
    const shapes = [await write({ knowledge_id: crowd, version: 1, domain_id: 1.5 }), await write({ knowledge_id: crowd, version: 1, domain_id: String(L.id) }), await write({ knowledge_id: crowd, version: 1, domain_id: null }), await write({ knowledge_id: crowd, version: 1, domain_id: -3 })];
    ok('去处撤回了、不存在，词条自己已随枝撤回：都拒；编号写得不对也拒', bads.every((r) => r.status === 404) && bads[0].code === 'domain_not_found' && bads[2].code === 'entry_not_found' && shapes.every((r) => r.status === 400 && r.code === 'domain_id_invalid'), [...bads, ...shapes].map((r) => r.raw));
    const viewer = await session('kt-move-viewer', '只能看的');
    const dead = await session('kt-move-dead', '要吊销的');
    await api('DELETE', `/api/mcp/sessions/${dead.id}`, undefined, { 'x-admin-token': ADMIN_TOKEN });
    {
      // 绑一个停用不了写、只有「看」的人：直接在库里建人和授予（没有对外接口能一步做到）
      await api('POST', '/api/roles/guest/copy', { id: 'kt-move-ro', name: '合成·只看知识树' }, { 'x-admin-token': ADMIN_TOKEN });
      await api('PUT', '/api/roles/kt-move-ro', { permissions: [{ actions: ['knowledge-tree.read'] }] }, { 'x-admin-token': ADMIN_TOKEN });
      await api('POST', '/api/roles/kt-move-ro/approve', {}, { 'x-admin-token': ADMIN_TOKEN });
      const db = new DatabaseSync(join(OUT, 'main', 'workbench-market.db'), { timeout: 5000 });
      const now = Date.now(), pid = 'user:kt-move-ro';
      db.prepare("INSERT INTO principals (id, id_key, kind, display_name, status, owner) VALUES (?, ?, 'person', '只看的人', 'active', '')").run(pid, pid);
      const grant = (role, source, end) => {
        const g = db.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?, ?, '*', NULL, 'test', 'draft', 'admin', ?, ?, ?) RETURNING id").get(pid, role, now, now, source);
        db.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(now, g.id);
        db.prepare("UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?").run(now, g.id);
        if (end) db.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?").run(now, g.id);
      };
      grant('member', 'migration', true);
      grant('kt-move-ro', 'manual', false);
      db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run(pid, viewer.id);
      db.close();
    }
    const canRead = await tool(viewer.token, 'knowledge_tree_get', { knowledge_id: crowd });
    const denied = [await writer(viewer.token)({ knowledge_id: crowd, version: 1, domain_id: L.id }), await writer(viewer.token)({ knowledge_id: crowd, version: 1, superseded_by: win })];
    const noone = [await writer('')({ knowledge_id: crowd, version: 1, domain_id: L.id }), await writer(dead.token)({ knowledge_id: crowd, version: 1, domain_id: L.id }), await api('PATCH', `${K}/knowledge/${crowd}`, { version: 1, domain_id: L.id, why: '挪' }, { 'x-forwarded-for': '192.0.2.88' })];
    const cross = await api('PATCH', `${K}/knowledge/${crowd}`, { version: 1, domain_id: L.id, why: '挪' }, { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site', cookie: `session_id=${SESSIONS.alpha}` });
    ok('只能看的 403（读得到那条、挪不了也标不了），没登录和已吊销的 401，跨站的 403', canRead.status === 200 && canRead.json.id === crowd && denied.every((r) => r.status === 403) && noone.every((r) => r.status === 401) && cross.status === 403,
      [canRead.status, denied.map((r) => r.status), noone.map((r) => r.status), cross.status]);
    const still = await readEntry(crowd);
    ok('上面全拒完，那条原样没动：还在原来的枝、第 1 版、没有留底', still.domain_id === A.id && still.version === 1 && (await revisions(crowd)).length === 0, still);

    // 网页也走同一处
    const web = await member('PATCH', `/knowledge/${crowd}`, { version: 1, domain_id: L.id, why: '放错了枝' });
    ok('网页上挪走的是同一条路：应答带这次留底的两头', web.status === 200 && web.json.entry.domain_id === L.id && web.json.revision.before_domain_id === A.id && web.json.revision.after_domain_id === L.id, web.raw);

    // 退回
    await write({ knowledge_id: crowd, version: 2, definition: '投放时圈定的一批人，挪过来之后又补了一句。' });
    const [textRev, moveRev] = await revisions(crowd);
    const undoText = await admin('POST', `/revisions/${textRev.id}/revert`, {});
    ok('退回改字的那次：只退字，不会连带把它挪回去', undoText.status === 200 && undoText.json.entry.domain_id === L.id && undoText.json.entry.definition === '投放时圈定的一批人。' && undoText.json.revision.before_domain_id === 0, undoText.raw);
    await write({ knowledge_id: crowd, version: 4, definition: '投放时圈定的一批人，第五版。' });
    await lock('domains', A.id, true);
    const undoLocked = await admin('POST', `/revisions/${moveRev.id}/revert`, {});
    await lock('domains', A.id, false);
    const undoMove = await admin('POST', `/revisions/${moveRev.id}/revert`, {});
    ok('退回挪枝的那次：挪回原来那根，之后别人改的字留着，又记一行从哪到哪', undoMove.status === 200 && undoMove.json.entry.domain_id === A.id && undoMove.json.entry.definition === '投放时圈定的一批人，第五版。' && undoMove.json.entry.version === 6
      && undoMove.json.revision.before_domain_id === L.id && undoMove.json.revision.after_domain_id === A.id && undoMove.json.revision.reverted_from_revision_id === moveRev.id, undoMove.raw);
    const undoTwice = await admin('POST', `/revisions/${moveRev.id}/revert`, {});
    ok('原来那根枝锁着，退不回去；已经在原来那根枝上了，说不用退', undoLocked.status === 409 && undoLocked.code === 'domain_locked' && undoLocked.raw.includes('投放方法') && undoTwice.status === 409 && undoTwice.code === 'already_reverted', [undoLocked.raw, undoTwice.raw]);
    const T = await branch('临时放一下', [['占位', '占个位置。'], ['周转词', '会被挪走。']]);
    await write({ knowledge_id: T.ids[1], version: 1, domain_id: A.id });
    const [out] = await revisions(T.ids[1]);
    const twin = await write({ domain_id: T.id, term: '周转词', definition: '后来又写了一条同名的。' });
    const undoDup = await admin('POST', `/revisions/${out.id}/revert`, {});
    await admin('POST', `/domains/${T.id}/withdraw`, {});
    const undoGone = await admin('POST', `/revisions/${out.id}/revert`, {});
    ok('原来那根枝里又有了同名的、或者整根撤回了：退不回去，写明为什么', twin.status === 200 && undoDup.status === 409 && undoDup.code === 'term_duplicate' && undoDup.raw.includes('临时放一下') && undoGone.status === 409 && undoGone.code === 'domain_withdrawn', [undoDup.raw, undoGone.raw]);

    // 八个人同时挪同一条
    const race = (await write({ domain_id: A.id, term: '争着挪的词', definition: '看谁先到。' })).json.knowledge_id;
    const runners = await Promise.all(Array.from({ length: 8 }, (_, i) => session(`kt-move-race-${i}`, `同时挪的${i}`)));
    const raced = await Promise.all(runners.map((r, i) => writer(r.token)({ knowledge_id: race, version: 1, domain_id: i % 2 ? B.id : L.id })));
    const winner = raced.find((r) => r.status === 200);
    ok('八个人同时挪同一条：只成一次，其余七个都看到它现在在哪', raced.filter((r) => r.status === 200).length === 1 && raced.filter((r) => r.status === 409 && r.json.current?.version === 2 && r.json.current.domain_id === winner.json.domain_id).length === 7
      && (await revisions(race)).length === 1, raced.map((r) => r.status));
  });

  await section('二、已被哪条取代', async () => {
    const old = await branch('零散说法', [['留存率', '老的解释：第二天还回来的人占多少。'], ['次留', '次日留存的简称。'], ['沉默用户', '三十天没有打开过的人。']]);
    const now = await branch('留存口径', [['留存率', '第 N 天仍然活跃的人数占比，先说清 N 是几；第二天的那个以前叫次留。'], ['活跃标准', '当天至少完成一次关键动作。'], ['沉默标准', '多少天没有关键动作算沉默。']]);
    const [oldKeep, nick, quiet] = old.ids, [keep, active, quietRule] = now.ids;
    const s0 = await search('留存率');
    const mark = await write({ knowledge_id: oldKeep, version: 1, superseded_by: keep, why: '两条说的是一回事，以留存口径那条为准' });
    ok('没标之前两条并排、旧的编号小排在前；标上之后应答写明以哪条为准', s0.items[0].id === oldKeep && s0.items[1].id === keep && !('superseded_by' in s0.items[0]) && mark.status === 200 && mark.json.action === 'updated_knowledge' && mark.json.version === 2
      && mark.json.superseded_by === keep && mark.json.superseded_by_domain_id === now.id && mark.json.note === `已被 #${keep}「留存率」取代，以那条为准`, mark.raw);
    const s1 = await search('留存率');
    ok('搜出来：新的在前，旧的在后并写明「已被 #N 取代」，机器读的编号和在哪根枝都有', s1.total === s0.total && s1.items[0].id === keep && !('superseded_by' in s1.items[0]) && !('matched_via' in s1.items[0]) && s1.items[1].id === oldKeep && s1.items[1].superseded_by === keep
      && s1.items[1].superseded_by_term === '留存率' && s1.items[1].superseded_by_domain_id === now.id && s1.items[1].note.includes(`已被 #${keep}`), s1.items);
    await write({ knowledge_id: quiet, version: 1, superseded_by: quietRule });
    const s2 = await search('三十天没有打开');
    ok('搜到的只有旧的那条：把新的带出来排在前面，写明是顺着哪条找到的', s2.total === 2 && s2.items[0].id === quietRule && s2.items[0].matched_via?.id === quiet && s2.items[0].matched_via.term === '沉默用户' && s2.items[1].id === quiet && s2.items[1].superseded_by === quietRule, s2.items);
    const one = await readEntry(oldKeep), list = await readBranch(old.id);
    ok('读一条、读一根枝也都写着；一根枝里旧的排到最后', one.scope === 'knowledge' && one.superseded_by === keep && one.note.includes(`#${keep}`) && list.knowledge.map((k) => k.id).join() === [nick, oldKeep, quiet].join() && list.knowledge[1].superseded_by === keep && !('note' in list.knowledge[0]), list.knowledge);
    const tree = (await member('GET', '/tree')).json.domains.flatMap((d) => d.knowledge);
    const [rv] = await revisions(oldKeep);
    ok('网页读的那份：写着哪条现在以哪条为准；留底记下只改了这一项', tree.find((k) => k.id === oldKeep).replaced_by === keep && tree.find((k) => k.id === keep).replaced_by === 0 && JSON.stringify(rv.before_links) === '{"superseded_by":0}' && JSON.stringify(rv.after_links) === `{"superseded_by":${keep}}`, rv);

    const self = await write({ knowledge_id: nick, version: 1, superseded_by: nick });
    const two = await write({ knowledge_id: keep, version: 1, superseded_by: oldKeep });
    const c1 = await write({ knowledge_id: nick, version: 1, superseded_by: active });
    const c2 = await write({ knowledge_id: active, version: 1, superseded_by: oldKeep });
    const three = await write({ knowledge_id: keep, version: 1, superseded_by: nick });
    ok('指自己、两条互指、绕三道回到自己：都拒，写出是怎么兜回来的', self.status === 400 && self.code === 'superseded_by_self' && two.status === 409 && two.code === 'superseded_by_cycle' && c1.status === 200 && c2.status === 200
      && three.status === 409 && three.code === 'superseded_by_cycle' && three.raw.includes(`#${keep} → #${nick} → #${active} → #${oldKeep} → #${keep}`), [self.raw, two.raw, three.raw]);
    ok('一条接一条地被取代：读哪一条都指到最后那条', (await readEntry(nick)).superseded_by === keep && (await readEntry(active)).superseded_by === keep, await readEntry(nick));
    const s5 = await search('次留');
    ok('旧的那条整个对上、新的只在解释里提到：新的照样排在旧的前面', s5.items[0].id === keep && s5.items[1].id === nick && s5.items[1].superseded_by === keep, s5.items);

    // 中间那条撤回：跨过去；最后那条撤回：照旧有效
    await admin('POST', `/knowledge/${active}/withdraw`, {});
    const over = await readEntry(nick);
    const [gone, both] = [await tool(bot.token, 'knowledge_tree_get', { knowledge_id: active }), await tool(bot.token, 'knowledge_tree_get', { knowledge_id: nick, domain_id: old.id })];
    ok('撤回了的按编号读不到；两个编号一起填的拒，写明只填一个', gone.status === 404 && gone.code === 'entry_not_found' && !gone.raw.includes('关键动作') && both.status === 400 && both.raw.includes('只填一个'), [gone.raw, both.raw]);
    const loopHidden = await write({ knowledge_id: keep, version: 1, superseded_by: nick });
    ok('中间那条撤回了，仍指到后面那条；兜圈也照样算上撤回的（恢复了就会兜回来）', over.superseded_by === keep && loopHidden.status === 409 && loopHidden.code === 'superseded_by_cycle', [over, loopHidden.raw]);
    const toGone = await write({ knowledge_id: quietRule, version: 1, superseded_by: active });
    const toNone = await write({ knowledge_id: quietRule, version: 1, superseded_by: 99999 });
    const shapes = [await write({ knowledge_id: quietRule, version: 1, superseded_by: -1 }), await write({ knowledge_id: quietRule, version: 1, superseded_by: '3' }), await write({ knowledge_id: quietRule, version: 1, superseded_by: null })];
    ok('指已撤回的、指不存在的、写得不对的：都拒', toGone.status === 404 && toGone.code === 'superseded_by_not_found' && toNone.status === 404 && shapes.every((r) => r.status === 400 && r.code === 'superseded_by_invalid'), [toGone.raw, ...shapes.map((r) => r.raw)]);
    await admin('POST', `/knowledge/${keep}/withdraw`, {});
    const alone = await readEntry(oldKeep), s3 = await search('留存率');
    ok('取代它的那条撤回了：旧的照旧有效，不再写「已被取代」，提一句那条撤回了', !('superseded_by' in alone) && alone.note === `标过被 #${keep} 取代，那条已经撤回，这条照旧有效` && s3.items[0].id === oldKeep && !('superseded_by' in s3.items[0]), alone);
    await admin('POST', `/knowledge/${keep}/restore`, {});
    ok('那条恢复了：标记自动又算数，不用再改', (await readEntry(oldKeep)).superseded_by === keep && (await readEntry(oldKeep)).version === 2, await readEntry(oldKeep));

    await lock('knowledge', keep, true);
    const toLocked = await write({ knowledge_id: quiet, version: 2, superseded_by: keep });
    const lockedSelf = await write({ knowledge_id: keep, version: 1, superseded_by: quietRule });
    await lock('knowledge', keep, false);
    ok('能指到锁着的那条（它一个字没变）；锁着的那条自己标不了', toLocked.status === 200 && toLocked.json.superseded_by === keep && lockedSelf.status === 409 && lockedSelf.code === 'entry_locked', [toLocked.raw, lockedSelf.raw]);
    const undo = await write({ knowledge_id: oldKeep, version: 2, superseded_by: 0 });
    const s4 = await search('留存率');
    ok('填 0 去掉标记：又按原来的排', undo.status === 200 && !('superseded_by' in undo.json) && !('note' in undo.json) && s4.items[0].id === oldKeep, undo.raw);
    const [last] = await revisions(oldKeep);
    const again = await admin('POST', `/revisions/${last.id}/revert`, {});
    ok('退回「去掉标记」那次：标记回来了，名词和解释没动', again.status === 200 && again.json.entry.superseded_by === keep && again.json.entry.definition.startsWith('老的解释'), again.raw);
    const fresh = await write({ domain_id: now.id, term: '新写的', definition: '一写就想标被取代。', superseded_by: keep });
    const rename = await write({ domain_id: now.id, version: 1, name: '改个枝名', superseded_by: keep });
    ok('新写的词条、改枝名的时候不收这一项，写明该标在哪条上', fresh.status === 400 && fresh.code === 'superseded_by_new_entry' && fresh.raw.includes('旧') && rename.status === 400, [fresh.raw, rename.raw]);

    const see = await write({ knowledge_id: quietRule, version: 1, see_also: [keep, nick, keep] });
    const seeRead = await readEntry(quietRule);
    ok('另见：写编号，读出来带名词和在哪根枝，重复的只留一个', see.status === 200 && JSON.stringify(seeRead.see_also) === JSON.stringify([{ id: keep, term: '留存率', domain_id: now.id }, { id: nick, term: '次留', domain_id: old.id }]), seeRead);
    const badSee = [await write({ knowledge_id: quietRule, version: 2, see_also: [quietRule] }), await write({ knowledge_id: quietRule, version: 2, see_also: [active, 99999] }), await write({ knowledge_id: quietRule, version: 2, see_also: [1, 'x'] }), await write({ knowledge_id: quietRule, version: 2, see_also: Array.from({ length: 11 }, (_, i) => i + 1) })];
    ok('另见写自己、写不在树上的（点名是哪几条）、写得不对、写太多：都拒', badSee.map((r) => r.code).join() === 'see_also_self,see_also_not_found,see_also_invalid,see_also_too_many' && badSee[1].raw.includes(`#${active}、#99999`), badSee.map((r) => r.raw));
    await admin('POST', `/knowledge/${nick}/withdraw`, {});
    const seeLess = await readEntry(quietRule);
    const seeNone = await write({ knowledge_id: quietRule, version: 2, see_also: [] });
    ok('另见里的那条撤回了就不再列出来；填 [] 清空', JSON.stringify(seeLess.see_also.map((x) => x.id)) === `[${keep}]` && seeNone.status === 200 && !('see_also' in seeNone.json), seeLess);
    const raws = [JSON.stringify(await search('留存率')), JSON.stringify(await readEntry(oldKeep)), mark.raw, (await write({ knowledge_id: quietRule, version: 3, domain_id: old.id })).raw];
    ok('读到的、写完回的，都不带内部会话编号', raws.every((t) => !/mcp:session|created_by"|updated_by"|actor_by/.test(t)), raws);
  });

  await section('三、别名', async () => {
    const b2 = await session('kt-move-bot-2', '小整理二号');
    const w = writer(b2.token);
    const P = await branch('价格依据', [['价差依据', '报价和参照价差多少时要写清依据。'], ['参照价', '拿来对比的那个价。'], ['含税价', '已经把税算进去的价。']]);
    const Q = await branch('别处', [['依据说明', '写清为什么这么定。']]);
    const [basis, ref, tax] = P.ids;
    const renamed = await w({ knowledge_id: basis, version: 1, term: '价差依据判定' });
    const lost = await search('价差依据判定'), miss = await search('旧代号甲');
    ok('改了名又没留旧名：应答提醒一句旧名搜不到了、怎么补', renamed.status === 200 && renamed.json.note.includes('旧名「价差依据」') && renamed.json.note.includes('aliases') && lost.items[0].id === basis && miss.total === 0, renamed.raw);
    const alias = await w({ knowledge_id: basis, version: 2, aliases: ['旧代号甲', '价差依据', ' 旧代号甲 ', '价差依据判定'] });
    const [byAlias, byPart] = [await search('旧代号甲'), await search('代号')];
    ok('加上别名：去掉重复的和跟名词一样的；搜旧名找到这条，写明搜中的是哪个别名', alias.status === 200 && JSON.stringify(alias.json.aliases) === '["旧代号甲","价差依据"]' && !('note' in alias.json) && byAlias.items[0]?.id === basis && byAlias.items[0].matched_alias === '旧代号甲' && byPart.items[0]?.id === basis, [alias.raw, byAlias.items]);
    const [direct] = (await search('价差依据判定')).items;
    ok('搜中名词本身的不写别名那句；读一条带全部别名', direct.id === basis && !('matched_alias' in direct) && JSON.stringify((await readEntry(basis)).aliases) === '["旧代号甲","价差依据"]', direct);
    const page = (await member('GET', `/tree?q=${encodeURIComponent('旧代号甲')}`)).json;
    ok('网页按别名搜也找得到它在哪根枝', JSON.stringify(page.matched_ids) === `[${P.id}]`, page.matched_ids);

    const clash = [
      await w({ knowledge_id: ref, version: 1, aliases: ['含税价'] }),            // 我的别名是别人的名词
      await w({ knowledge_id: ref, version: 1, aliases: ['旧代号甲'] }),          // 我的别名是别人的别名
      await w({ knowledge_id: ref, version: 1, term: '旧代号甲' }),               // 我改的名是别人的别名
      await w({ domain_id: P.id, term: '旧代号甲', definition: '再写一条。' }),    // 新写的名词是别人的别名
      await w({ domain_id: P.id, term: '全新的', definition: '再写一条。', aliases: ['含税价'] }),
      await member('POST', '/knowledge', { domain_id: P.id, term: '旧代号甲', definition: '网页上再写一条。' }),
    ];
    ok('同一根枝里一个说法只归一条：六种撞法都拒，给出占着它的那条编号，点名是名词还是别名撞了', clash.every((r) => r.status === 409 && r.code === 'term_duplicate') && clash.map((r) => r.json.existing.knowledge_id).join() === [tax, basis, basis, basis, tax, basis].join()
      && clash.map((r) => r.json.field).join() === 'aliases,aliases,term,term,aliases,term' && clash[0].raw.includes('含税价'), clash.map((r) => r.raw));
    const elsewhere = await w({ knowledge_id: Q.ids[0], version: 1, aliases: ['旧代号甲'] });
    const moveClash = await w({ knowledge_id: Q.ids[0], version: 2, domain_id: P.id });
    const moveFixed = await w({ knowledge_id: Q.ids[0], version: 2, domain_id: P.id, aliases: ['另一个叫法'] });
    ok('别的枝里可以重；挪过去会撞就拒，同一次改掉别名就能挪', elsewhere.status === 200 && moveClash.status === 409 && moveClash.json.field === 'aliases' && moveClash.json.existing.knowledge_id === basis && moveFixed.status === 200 && moveFixed.json.action === 'moved_knowledge' && moveFixed.json.aliases.join() === '另一个叫法', [elsewhere.raw, moveClash.raw, moveFixed.raw]);
    await admin('POST', `/knowledge/${tax}/withdraw`, {});
    const taken = await w({ knowledge_id: ref, version: 1, aliases: ['含税价'] });
    const restore = await admin('POST', `/knowledge/${tax}/restore`, {});
    ok('撤回的不占名字；名字被别人的别名占了，就恢复不了，写明是哪一条', taken.status === 200 && restore.status === 409 && restore.raw.includes(`#${ref}`), [taken.raw, restore.raw]);

    const secret = ['sk', 'proj', 'SyntheticMoveTestValue0123456789ab'].join('-');
    const bad = [await w({ knowledge_id: ref, version: 2, aliases: [secret] }), await w({ knowledge_id: ref, version: 2, aliases: ['长'.repeat(121)] }), await w({ knowledge_id: ref, version: 2, aliases: ['a', '  '] }), await w({ knowledge_id: ref, version: 2, aliases: '旧名' }), await w({ knowledge_id: ref, version: 2, aliases: Array.from({ length: 11 }, (_, i) => `叫法${i}`) })];
    ok('口令样的别名拒收、不回显；太长、空的、不是列表、太多的都拒', bad.map((r) => r.code).join() === 'secret_content_rejected,text_too_long,aliases_required,aliases_invalid,aliases_too_many' && bad.every((r) => r.status === 400 && r.json.field === 'aliases' && !r.raw.includes(secret)), bad.map((r) => r.raw));
    const born = await w({ domain_id: Q.id, term: '到手价', definition: '减完优惠实际付的。', aliases: ['实付价'], see_also: [ref] });
    const nothing = await w({ knowledge_id: ref, version: 2, aliases: ['含税价'] });
    ok('新写的时候就能带别名和另见；别名和现在一样，照旧说「无需修改」', born.status === 200 && born.json.aliases.join() === '实付价' && born.json.see_also[0].id === ref && nothing.status === 400 && nothing.code === 'no_changes', [born.raw, nothing.raw]);
    const oldBorn = born.json.knowledge_id;
    await w({ knowledge_id: oldBorn, version: 1, superseded_by: ref });
    const viaAlias = await search('实付价');
    ok('旧词条的别名也算数：搜它先看到取代它的那条', viaAlias.items[0].id === ref && viaAlias.items[0].matched_via?.id === oldBorn && viaAlias.items[1].id === oldBorn && viaAlias.items[1].matched_alias === '实付价', viaAlias.items);
    const nameBack = await w({ knowledge_id: basis, version: 3, term: '价差依据' });
    const [nb] = await revisions(basis);
    ok('改回旧名：名词和别名不会同时留着同一个说法，留底写着别名少了一个', nameBack.status === 200 && nameBack.json.aliases.join() === '旧代号甲' && nb.before_links.aliases.length === 2 && nb.after_links.aliases.length === 1, [nameBack.raw, nb]);
  });
} finally {
  await srv.stop();
}

await section('四、升级', async () => {
  const dir = join(OUT, 'upgrade');
  mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url), '--upgrade'], {
    cwd: ROOT, env: { ...process.env, NODE_ENV: 'test', PORT: String(await freePort()), DATA_DIR: dir, HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout?.on('data', (d) => { out += String(d); });
  child.stderr?.on('data', (d) => { out += String(d); });
  const rc = await new Promise((r) => child.once('exit', r));
  ok('旧库没有这几列：读得出、改得动、挪得动；没用到新参数的请求，摘要和升级前逐字一样', rc === 0 && out.includes('UPGRADE_OK'), `rc=${rc} ${out.slice(-700)}`);
});

await section('五、页面上怎么排、怎么说', async () => {
  const v = await import('../web/src/pages/knowledge/entry-links.ts');
  const { methodEntry, references } = await import('../web/src/process-terms.ts');
  const k = (id, domain_id, term, more = {}) => ({ id, domain_id, term, definition: `${term}的解释`, version: 1, status: 'active', superseded_by: 0, replaced_by: 0, see_also: [], aliases: [], ...more });
  const d = (id, name, knowledge, more = {}) => ({ id, name, depth: 1, parent_id: 0, meta_domain_id: 'm', status: 'active', locked: false, knowledge, ...more });
  const oldOne = k(1, 1, '留存率', { superseded_by: 5, replaced_by: 5 }), nick = k(2, 1, '次留', { aliases: ['次日留存'] }), lone = k(3, 1, '沉默', { superseded_by: 9 });
  const keep = k(5, 2, '留存率'), wide = k(6, 2, '留存率口径'), far = k(7, 2, '出价上限');
  const domains = [d(2, '留存口径', [keep, wide, far]), d(1, '零散说法', [oldOne, nick, lone]), d(3, '定稿', [], { locked: true }), d(4, '下一层', [], { depth: 2 })];
  const byId = v.entriesById(domains);

  ok('一根枝里：已被取代的排到最后，其余照原来的先后', v.currentFirst([oldOne, nick, lone]).map((x) => x.id).join() === '2,3,1');
  ok('写明以哪条为准、点得过去；取代它的撤回了只写一句；没标过的不写', JSON.stringify([oldOne, lone, nick].map((x) => v.standing(x, byId))) === JSON.stringify([{ to: 5, text: '已被 #5「留存率」取代，以那条为准' }, { to: 0, text: '标过被 #9 取代，那条已经撤回，这条照旧有效' }, null]));
  ok('能放的枝：浅的在前，锁着的看得到、选不了', JSON.stringify(v.homeChoices(domains).map((x) => [x.value, x.label, Boolean(x.disabled)])) === JSON.stringify([[1, '第 1 层 · 零散说法', false], [2, '第 1 层 · 留存口径', false], [3, '第 1 层 · 定稿（锁着）', true], [4, '第 2 层 · 下一层', false]]));
  ok('像不像：一样、一个包着另一个、有相同的字、完全不沾边', v.alike('留存率', ' 留存率 ') === 1 && v.alike('留存率', '留存率口径') === 0.9 && v.alike('次日留存', '留存口径') > 0 && v.alike('次日留存', '留存口径') < 0.9 && v.alike('留存率', '出价上限') === 0 && v.alike('', '留存') === 0);
  const by = v.entryChoices(oldOne, domains, [5], true), seeChoices = v.entryChoices(keep, domains, [9]);
  ok('「被哪一条取代」：名字最像的在前，别名也算，自己和已经被取代的不列', by.map((x) => x.value).join() === '5,6,2,3,7' && by[0].label === '#5 留存率 · 留存口径' && v.entryChoices(keep, domains, [], true).every((x) => x.value !== 1 && x.value !== 5)
    && v.entryChoices(k(50, 1, '次日留存'), domains, [])[0].value === 2, by);
  ok('「另见」：被取代的也能选；原来选着、现在撤回了的留着并写明', seeChoices.some((x) => x.value === 1) && seeChoices.at(-1).label === '#9（已撤回）', seeChoices);

  const form = (x, more = {}) => ({ term: x.term, definition: x.definition, domain_id: x.domain_id, superseded_by: x.superseded_by || null, see_also: x.see_also, aliases: x.aliases, why: '写错了', ...more });
  ok('存的时候只送改到的：没动的几项不带', JSON.stringify(v.entryPatch(nick, form(nick))) === JSON.stringify({ term: '次留', definition: '次留的解释', why: '写错了' }) && v.entryPatch(oldOne, form(oldOne, { superseded_by: null })).superseded_by === 0
    && JSON.stringify(v.entryPatch(nick, form(nick, { domain_id: 2, superseded_by: 5, see_also: [6], aliases: [] }))) === JSON.stringify({ term: '次留', definition: '次留的解释', why: '写错了', domain_id: 2, superseded_by: 5, see_also: [6], aliases: [] }));
  ok('存好说一句：挪到哪、以哪条为准；只改了字照旧', v.savedText(nick, { ...nick, domain_id: 2 }, domains) === '「次留」已挪到「留存口径」，编号和改动记录都还在' && v.savedText(nick, { ...nick, superseded_by: 5 }, domains) === '「次留」已标成被 #5「留存率」取代，搜的时候先给那条' && v.savedText(oldOne, { ...oldOne, definition: '新' }, domains) === '词条已更新并留底');

  const r = (more) => ({ id: 1, from_version: 1, to_version: 2, before_term: '甲', after_term: '甲', before_definition: '一', after_definition: '一', ...more });
  const move = r({ before_domain_id: 1, after_domain_id: 2, before_domain_name: '零散说法', after_domain_name: '留存口径' }), both = { ...move, after_definition: '二' }, text = r({ after_definition: '二' });
  const link = r({ before_links: { superseded_by: 0, aliases: [] }, after_links: { superseded_by: 5, aliases: ['旧名', '简称'] } }), clear = r({ before_links: { superseded_by: 5, see_also: [6] }, after_links: { superseded_by: 0, see_also: [] } });
  ok('留底：从哪枝挪到哪枝、标了哪条、别名和另见改前改后', JSON.stringify([move, link, clear, text].map((x) => v.revisionNotes(x, byId))) === JSON.stringify([['从「零散说法」挪到「留存口径」'], ['标成已被 #5「留存率」取代', '别名：无 → 旧名、简称'], ['去掉「已被 #5「留存率」取代」', '另见：#6「留存率口径」 → 无'], []]));
  ok('留底：没改字的不摆改前改后两栏；退回的按钮写明退什么', JSON.stringify([move, both, link, text].map((x) => [v.wroteText(x), v.undoText(x)])) === JSON.stringify([[false, '挪回原来的枝'], [true, '退回这一次'], [false, '退回这一次'], [true, '退回这一版']]));
  ok('退回之后说清退了什么', JSON.stringify([v.undoneText(move, { after_domain_id: 1 }, domains), v.undoneText(text, { after_domain_id: 0 }, domains), v.undoneText(link, { after_domain_id: 0 }, domains)]) === JSON.stringify(['已挪回「零散说法」（已记为新一次改动）', '已退回到第 1 版（已记为新一次改动）', '已退回这一次的改动（已记为新一次改动）']));
  const chain = [d(1, '零散说法', [k(1, 1, '甲', { superseded_by: 2, replaced_by: 3 }), k(2, 1, '乙', { superseded_by: 3, replaced_by: 3 }), k(3, 1, '丙'), k(4, 1, '丁', { superseded_by: 9, replaced_by: 3 })])];
  ok('撤回前说清会让哪几条重新算数；一撤就改以别的为准的不算', v.leaning(5, domains) === '#1「留存率」标着被它取代，撤回后那条重新算数。' && v.leaning(6, domains) === ''
    && v.leaning(2, chain) === '' && v.leaning(3, chain) === '#2「乙」、#4「丁」标着被它取代，撤回后那几条重新算数。', [v.leaning(2, chain), v.leaning(3, chain)]);

  const tree = (list) => ({ meta_domains: [{ id: 'm', name: '证据', status: 'active' }], domains: [d(1, '零散说法', list.filter((x) => x.domain_id === 1)), d(2, '留存口径', list.filter((x) => x.domain_id === 2))] });
  const ids = (list, name) => references(tree(list), name).map((x) => [x.id, x.asked, x.source]);
  ok('流程里写的方法名：两条同名、旧的已被取代，认新的那条；都算数时照旧不认', JSON.stringify(ids([oldOne, keep], '留存率')) === JSON.stringify([[5, '留存率', '证据 / 留存口径']]) && ids([{ ...oldOne, replaced_by: 0 }, keep], '留存率').length === 0);
  ok('流程里写的还是旧名：顺着找到取代它的那条，并带着问的那个名字；取代它的撤回了，旧的照认', JSON.stringify(ids([{ ...nick, replaced_by: 5 }, keep], '次留')) === JSON.stringify([[5, '次留', '证据 / 留存口径']]) && ids([nick, keep], '次留')[0][0] === 2);
  ok('从词条反查流程：新的那条查得到，已被取代的那条查不到', methodEntry(tree([oldOne, keep]), 5)?.id === 5 && !methodEntry(tree([oldOne, keep]), 1));
});

rmSync(OUT, { recursive: true, force: true });
console.log(`\nknowledge-tree-move-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
