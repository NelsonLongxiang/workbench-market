#!/usr/bin/env node
/**
 * 提请新枝：把已有的词条迁进来、读回首批、自己撤回、和树上相近的逐字对（隔离实例，词条全是编的）。
 *   一、迁入：首批里写 knowledge_id 的，提的时候原地不动，管理员同意那一刻整条挪进新枝，编号、写的人、改动记录都留着；
 *       提的时候和同意的时候各核一遍：锁着的词条、锁着的枝、撤回了的、又改过的、同一根枝里撞名的，一律拒，枝也不长。
 *   二、读回首批：自己提的带内容，别人提的只给条数。
 *   三、撤回：只能撤自己提的、还没定的；撤了不占名额，同意和不同意都点不动了；只能看的、没登录的、跨站的都撤不了。
 *   四、同意到一半断开：从哪一步断的，再点一次都接着长完，不长第二根、不多记一行；长到一半的撤不回。
 *   五、逐字对：数量不一样的单列出来；提的人当场看到，管理员在首页和审核窗里都看到。
 *   六、升级：旧库里待审的照旧批得了；没用到新写法的请求，幂等摘要和升级前逐字一样；撤回了的，退回旧版也不会又当成待审。
 *
 *   node scripts/knowledge-tree-proposal-test.mjs
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alone, checks, openKnowledgeTree } from './lib/knowledge-tree-instance.mjs';

const OUT = join(process.cwd(), 'tmp', `knowledge-tree-proposal-test-${process.pid}`);
const T0 = 1_700_000_000_000;
const ADMIN = { by: 'admin-token', name: '管理员' }, BOT = { by: 'mcp:session:7', name: '小整理（智能体）' };

/** 直接用服务的两段：各自一份干净的数据目录 */
async function bare(run, done) {
  const { svc } = await import('../server/src/context.ts');
  const { createBench } = await import('../server/src/services/bench-registry.ts');
  const { benchStore, closeBenchStores } = await import('../server/src/services/bench-store.ts');
  try { await run(svc('knowledgeTree'), { createBench, benchStore }); } finally { await closeBenchStores(); }
  console.log(done);
  process.exit(0);
}

// ── 四、长到一半断开 ──
if (process.argv.includes('--crash')) await bare(async (tree) => {
  const items = (n) => Array.from({ length: n }, (_, i) => ({ term: `散落的第 ${i + 1} 条`, definition: `第 ${i + 1} 条的解释，等着收拢。` }));
  const src = await tree.createBranch({ parent_id: 0, name: '零散说法', meta_domain_id: 'meta-evidence', initial_knowledge: items(8) }, ADMIN, T0);
  assert.equal(src.ok, true);
  let parent = src.domain.id;
  for (const [i, step] of ['domain', 'knowledge', 'move', 'growth'].entries()) {
    const [a, b] = [src.knowledge[i * 2].id, src.knowledge[i * 2 + 1].id], name = `断在 ${step}`;
    const p = await tree.proposeBranch({
      parent_id: parent, name, meta_domain_id: 'meta-evidence', why: '收拢', request_id: `crash-${step}`,
      initial_knowledge: [{ term: '新写的', definition: '随新枝一起写的。' }, { knowledge_id: a }, { knowledge_id: b }],
    }, BOT, T0);
    assert.equal(p.ok, true, JSON.stringify(p));
    const id = p.proposal.id;
    const before = await tree.getState();
    await assert.rejects(() => tree.approveProposal(id, ADMIN, true, T0 + 1, { failAfter: step }), /SIMULATED_CRASH/, step);
    const half = (await tree.getProposal(id)).proposal;
    assert.deepEqual([half.status, half.initial_knowledge.map((x) => x.problem ?? '')], ['pending', ['', '', '']], `${step}：断开后还是待审，没有哪条显示迁不进来`);
    const back = await tree.withdrawProposal(id, BOT, T0 + 2);
    assert.deepEqual([back.ok, back.code], [false, 'proposal_half_grown'], `${step}：长到一半的撤不回`);
    const done = await tree.approveProposal(id, ADMIN, true, T0 + 3);
    assert.equal(done.ok, true, JSON.stringify(done));
    const all = await tree.getTree(), grown = all.domains.filter((d) => d.name === name), after = await tree.getState();
    assert.equal(grown.length, 1, `${step}：只长一根`);
    assert.deepEqual(grown[0].knowledge.map((k) => k.term).sort(), ['新写的', src.knowledge[i * 2].term, src.knowledge[i * 2 + 1].term].sort(), `${step}：三条都在，一条不多`);
    assert.deepEqual([after.totals.domains - before.totals.domains, after.totals.knowledge - before.totals.knowledge, after.totals.growth_events - before.totals.growth_events], [1, 1, 1], `${step}：多一根枝、多一条新写的、多一圈年轮`);
    for (const k of [a, b]) {
      const rows = await tree.listRevisions('knowledge', k), at = grown[0].knowledge.find((x) => x.id === k);
      assert.deepEqual([rows.length, rows[0].before_domain_id, rows[0].after_domain_id, rows[0].to_version, at.version], [1, src.domain.id, grown[0].id, 2, 2], `${step}：留底只有一行，版本只加了一`);
    }
    assert.equal((await tree.getProposal(id)).proposal.status, 'approved', step);
    parent = grown[0].id;
  }
}, 'CRASH_OK');

// ── 六、升级：先照旧版的列建好待审的表、放进旧数据，再让现在的服务打开它 ──
if (process.argv.includes('--upgrade')) await bare(async (tree, { createBench, benchStore }) => {
  const at = { actor: 'test', at: T0 }, col = (name, type, required = false) => ({ name, type, label: name, ...(required ? { required: true } : {}) });
  createBench({ slug: 'knowledge-tree', title: '知识树' }, 'test', T0);
  const s = await benchStore('knowledge-tree');
  await s.defineDataset({
    name: 'branch_proposals', title: '待审分叉申请', key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: '申请编号', auto: true }, col('parent_id', 'integer', true), col('name', 'text', true), col('meta_domain_id', 'text', true), col('initial_knowledge_json', 'text', true),
      col('why', 'text', true), col('request_id', 'text'), col('status', 'text', true), col('proposed_by', 'text', true), col('proposed_by_name', 'text', true), col('proposed_at', 'integer', true),
      col('decided_by', 'text'), col('decided_by_name', 'text'), col('decided_at', 'integer'), col('reject_reason', 'text'), col('created_domain_id', 'integer'),
    ],
  }, at);
  const old = { parent_id: 0, meta_domain_id: 'meta-evidence', why: '老的申请', request_id: '', status: 'pending', proposed_by: BOT.by, proposed_by_name: BOT.name, proposed_at: T0, decided_by: '', decided_by_name: '', decided_at: 0, reject_reason: '', created_domain_id: 0 };
  // 旧版收得下首批里两条同名的：升级后照旧批得了
  await s.append('branch_proposals', [
    { ...old, name: '老申请', initial_knowledge_json: JSON.stringify([{ term: '老词', definition: '升级前就提了。' }, { term: '老词', definition: '同名的第二条。' }]) },
    { ...old, name: '老的不同意', status: 'rejected', reject_reason: '重复了', initial_knowledge_json: JSON.stringify([{ term: '老词二', definition: '升级前就退回了。' }]) },
  ], { ...at, idemKey: 'old-proposals' });

  const before = (await tree.listProposals('all')).map((p) => [p.name, p.status, p.initial_knowledge.map((k) => k.term).join()]);
  assert.deepEqual(before, [['老的不同意', 'rejected', '老词二'], ['老申请', 'pending', '老词,老词']], '旧的申请读得出，没有被当成撤回');
  const ok = await tree.approveProposal(1, ADMIN, true, T0 + 1);
  assert.deepEqual([ok.ok, ok.domain?.name, ok.knowledge?.length], [true, '老申请', 2], '旧的待审照旧批得了');

  const plain = { parent_id: 0, name: '照旧的写法', meta_domain_id: 'meta-evidence', initial_knowledge: [{ term: '照旧', definition: '还是名词加解释。' }], why: '照旧', request_id: 'plain-propose' };
  const p = await tree.proposeBranch(plain, BOT, T0, { enforceRateLimit: true, requireRequestId: true });
  assert.equal(p.ok, true);
  const ops = (await s.query({ dataset: 'mcp_write_ops', limit: 50 })).rows;
  assert.equal(ops.find((r) => r.request_id === 'plain-propose')?.payload_digest, '{"op":"propose_branch","parent_id":0,"name":"照旧的写法","meta_domain_id":"meta-evidence","initial_knowledge":[{"term":"照旧","definition":"还是名词加解释。"}],"why":"照旧"}', '没写 knowledge_id 的提请：幂等摘要逐字不变');
  const raw = async (id) => (await s.query({ dataset: 'branch_proposals', filter: [{ col: 'id', op: 'eq', value: id }], limit: 1 })).rows[0];
  assert.equal((await raw(p.proposal.id)).initial_knowledge_json, '[{"term":"照旧","definition":"还是名词加解释。"}]', '库里存的也和以前一样');
  assert.equal((await tree.withdrawProposal(p.proposal.id, BOT, T0)).ok, true);
  const gone = await raw(p.proposal.id);
  assert.deepEqual([gone.status, gone.real_status, gone.reject_reason], ['rejected', 'withdrawn', '提请人自己撤回'], '撤回了的，库里按「没同意」存：退回旧版不会又当成待审、被点了同意');
  assert.equal((await tree.listProposals('all'))[0].status, 'withdrawn');

  // 旧版不会迁：要迁入的还在待审时退回旧版，也不能被点了同意、长出一条解释空着的重名词条
  const mover = await tree.proposeBranch({ ...plain, name: '要迁入的', initial_knowledge: [{ knowledge_id: ok.knowledge[0].id }], request_id: 'move-propose' }, BOT, T0, { enforceRateLimit: true, requireRequestId: true });
  assert.equal(mover.ok, true, JSON.stringify(mover));
  const waits = await raw(mover.proposal.id), read = (await tree.listProposals('all'))[0];
  assert.deepEqual([waits.status, waits.real_status, /这一版还不会.*不用重提/.test(waits.reject_reason)], ['rejected', 'pending', true], '要迁入的待审，库里也按「没同意」存，写明不用重提');
  assert.deepEqual([read.status, read.reject_reason], ['pending', ''], '现在的版本读出来还是待审，没有退回原因');
  assert.equal((await tree.approveProposal(mover.proposal.id, ADMIN, true, T0 + 2)).ok, true);
  const grown = await raw(mover.proposal.id);
  assert.deepEqual([grown.status, grown.real_status, grown.reject_reason], ['approved', '', ''], '同意以后，库里就是「已同意」');
}, 'UPGRADE_OK');

const { ok, section, finish } = checks('knowledge-tree-proposal-test');
const kt = await openKnowledgeTree(join(OUT, 'main'));
try {
  const { admin, member, session, tool, branch, lock, revisions } = kt;
  const bot = await session('kt-prop-bot', '小整理'), other = await session('kt-prop-other', '小旁观');
  let seq = 0;
  const proposer = (token) => (name, items, more = {}) => tool(token, 'knowledge_tree_propose_branch', { parent_id: 0, name, meta_domain_id: 'meta-evidence', initial_knowledge: items, why: '收拢散落的词条', request_id: `prop-${++seq}`, ...more });
  const propose = proposer(bot.token);
  const ask = async (id, token = bot.token) => (await tool(token, 'knowledge_tree_propose_branch', { proposal_id: id })).json;
  const takeBack = (id, token = bot.token, more = {}) => tool(token, 'knowledge_tree_propose_branch', { proposal_id: id, withdraw: true, ...more });
  const write = (args) => tool(bot.token, 'knowledge_tree_write', { why: '补一句', request_id: `prop-write-${++seq}`, ...args });
  const read = async (id) => (await tool(bot.token, 'knowledge_tree_get', { knowledge_id: id })).json;
  const approve = (id, body = {}) => admin('POST', `/proposals/${id}/approve`, body);
  const reject = (id, reason = '先不长') => admin('POST', `/proposals/${id}/reject`, { reason });
  const detail = async (id) => (await admin('GET', `/proposals/${id}`)).json.proposal;
  const state = async () => (await member('GET', '/state')).json;
  const grown = async (name) => (await member('GET', '/tree')).json.domains.filter((d) => d.name === name);
  const waiting = async () => (await admin('GET', '/proposals')).json.proposals;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const A = await branch('零散说法', [['归因窗口', '点击之后 7 天内的转化算在它头上。'], ['出价上限', '一次点击最多肯付多少。'], ['人群包', '投放时圈定的一批人。'], ['曝光次数', '同一个人看到几次。']]);
  const B = await branch('临时放的', [['末次点击', '转化全部算给最后一次点击。'], ['首次点击', '转化全部算给第一次点击。']]);
  const [win, bid, crowd, seen] = A.ids, [last, first] = B.ids;

  await section('一、首批里把已有的迁进来', async () => {
    await write({ knowledge_id: win, version: 1, definition: '点击之后 7 天内的转化算在它头上，浏览不算。' });
    const s0 = await state(), one = { term: '线性分摊', definition: '一路点过的平均分这次转化。' };
    const p = await propose('归因口径', [one, { knowledge_id: win }, { knowledge_id: last }]), id = p.json.proposal_id;
    const [w0, l0] = [await read(win), await read(last)];
    ok('提请里写 knowledge_id：收下待审，那两条还在原来的枝、版本没动，条数和年轮也没动', p.status === 200 && p.json.status === 'pending' && w0.domain_id === A.id && w0.version === 2 && l0.domain_id === B.id && l0.version === 1
      && same((await state()).real_rings, s0.real_rings), [p.raw, w0]);
    const mine = await ask(id), theirs = await ask(id, other.token);
    ok('查自己提的：首批读得回来，新写的带全文，要迁入的写着编号、名字、在哪根枝、第几版', mine.initial_count === 3 && same(mine.initial_knowledge, [one,
      { knowledge_id: win, term: '归因窗口', domain_id: A.id, domain_name: '零散说法', version: 2 }, { knowledge_id: last, term: '末次点击', domain_id: B.id, domain_name: '临时放的', version: 1 }]), mine);
    ok('别的会话查同一份：只给条数，一条内容都不给', theirs.status === 'pending' && theirs.initial_count === 3 && !('initial_knowledge' in theirs) && !/平均分|归因窗口/.test(JSON.stringify(theirs)), theirs);
    const d0 = await detail(id);
    ok('管理员看详情：要迁入的带着现在的解释、从哪根枝来，没改过、没有拦着的', d0.initial_knowledge[1].definition.endsWith('浏览不算。') && same(d0.initial_knowledge[1].from, { domain_id: A.id, domain_name: '零散说法', version: 2, changed: false }) && !d0.initial_knowledge.some((k) => k.problem), d0.initial_knowledge);

    const done = await approve(id, { versions: { [win]: 2, [last]: 1 } }), s1 = await state(), home = done.json?.domain?.id;
    const [w1, l1, list] = [await read(win), await read(last), (await grown('归因口径'))[0]?.knowledge ?? []];
    ok('同意：枝长出来，三条都在；迁入的编号不变、版本加一、写的人还是原来那位', done.status === 200 && list.length === 3 && w1.domain_id === home && w1.version === 3 && w1.created_by_name === w0.created_by_name && l1.domain_id === home && l1.version === 2
      && list.find((k) => k.id === win).definition.endsWith('浏览不算。') && same(done.json.knowledge.map((k) => k.id).sort(), list.map((k) => k.id).sort()), done.raw);
    ok('条数只多了新写的那一条，枝多一根；旧枝里没有它们了', s1.totals.knowledge === s0.totals.knowledge + 1 && s1.totals.domains === s0.totals.domains + 1 && same((await grown('零散说法'))[0].knowledge.map((k) => k.id), [bid, crowd, seen]), s1.totals);
    const rows = await revisions(win);
    ok('留底：原来那次改字还在，又记一行从哪枝到哪枝、随哪份提请，算在提的人名下', rows.length === 2 && rows[0].before_domain_id === A.id && rows[0].after_domain_id === home && rows[0].after_domain_name === '归因口径' && rows[0].why === `随新枝「归因口径」迁入（提请 #${id}）`
      && rows[0].actor_name === '小整理（智能体）' && rows[0].from_version === 2 && rows[0].to_version === 3 && rows[1].before_definition.endsWith('算在它头上。'), rows);
    const q = await ask(id);
    ok('长出来以后再查：写着长成了哪根枝，迁入的现在在哪', q.status === 'approved' && q.domain_id === home && q.initial_knowledge[2].domain_id === home && !('version_when_proposed' in q.initial_knowledge[2]), q);
    const undo = await admin('POST', `/revisions/${rows[0].id}/revert`, {});
    ok('管理员退回那一次：挪回原来的枝，内容不动', undo.status === 200 && undo.json.entry.domain_id === A.id && undo.json.entry.definition.endsWith('浏览不算。'), undo.raw);

    // 提的时候就动不了的：当场拒，不留下申请
    const n0 = (await waiting()).length;
    const gone = await branch('撤掉的枝', [['临时词', '占个位置。']]);
    await admin('POST', `/domains/${gone.id}/withdraw`, {});
    const mixed = await propose('新枝甲', [{ knowledge_id: bid, term: '出价上限', definition: '照抄一遍。' }]);
    const half = await propose('新枝甲', [{ knowledge_id: bid, definition: '照抄一遍。' }]);
    ok('写了编号又写内容：拒，写明内容以树上的为准', [mixed, half].every((r) => r.status === 400 && r.code === 'invalid_args' && r.raw.includes(`#${bid}`) && r.json.field === 'initial_knowledge[0].knowledge_id'), [mixed.raw, half.raw]);
    const twice = await propose('新枝甲', [{ knowledge_id: bid }, { knowledge_id: bid }]);
    const shapes = [0, -3, 1.5, String(bid), null].map((v) => propose('新枝甲', [{ knowledge_id: v }]));
    ok('同一条写了两次、编号写得不对：都拒', twice.status === 400 && twice.code === 'entry_repeated' && (await Promise.all(shapes)).every((r) => r.status === 400 && r.code === 'entry_id_invalid'), twice.raw);
    const missing = [await propose('新枝甲', [{ knowledge_id: 99999 }]), await propose('新枝甲', [{ knowledge_id: gone.ids[0] }])];
    ok('不存在的、已经撤回的：拒，写明是哪一条', missing.every((r) => r.status === 404 && r.code === 'entry_not_found') && missing[0].raw.includes('#99999') && missing[1].raw.includes(`#${gone.ids[0]}`), missing.map((r) => r.raw));
    await lock('knowledge', crowd, true);
    const locked = await propose('新枝甲', [{ knowledge_id: crowd }]);
    await lock('knowledge', crowd, false); await lock('domains', A.id, true);
    const lockedHome = await propose('新枝甲', [{ knowledge_id: crowd }]);
    await lock('domains', A.id, false);
    ok('锁着的词条、锁着的枝里的词条：拒，写明是哪一个锁着', locked.status === 409 && locked.code === 'entry_locked' && locked.raw.includes('人群包') && lockedHome.status === 409 && lockedHome.code === 'domain_locked' && lockedHome.raw.includes('零散说法'), [locked.raw, lockedHome.raw]);
    const twin = await branch('另一处', [['人群包', '另一处也有一条同名的。'], ['定向', '把话说给谁听。']]);
    await write({ knowledge_id: twin.ids[1], version: 1, aliases: ['圈人'] });
    const clash = [
      await propose('新枝甲', [{ knowledge_id: crowd }, { knowledge_id: twin.ids[0] }]),
      await propose('新枝甲', [{ knowledge_id: twin.ids[1] }, { term: '圈人', definition: '把人圈出来。' }]),
      await propose('新枝甲', [{ term: 'ABC 分类', definition: '第一条。' }, { term: 'abc 分类', definition: '第二条。' }]),
    ];
    ok('首批里自己撞名（两条都迁入、新写的撞上别名、两条都是新写的只差大小写）：拒，点名是哪两条', clash.every((r) => r.status === 409 && r.code === 'term_duplicate' && r.json.field === 'initial_knowledge') && clash[0].raw.includes(`#${crowd}`) && clash[0].raw.includes(`#${twin.ids[0]}`)
      && clash[1].raw.includes('圈人') && clash[2].raw.includes('第 1 条') && clash[2].raw.includes('第 2 条'), clash.map((r) => r.raw));
    const long = await propose('新枝甲', ['甲', '乙', '丙'].map((t) => ({ term: t, definition: '长'.repeat(3900) })));
    ok('首批一共太长：拒，写明最多多少字、先提哪几条（以前是一句看不懂的报错）', long.status === 400 && long.code === 'initial_too_long' && long.json.field === 'initial_knowledge' && long.raw.includes('10000'), long.raw);
    ok('上面全拒完：没有多出一份待审，那几条原样没动', (await waiting()).length === n0 && (await read(crowd)).domain_id === A.id && (await revisions(crowd)).length === 0, (await waiting()).map((x) => x.name));

    // 提的时候好好的，同意之前变了
    const p2 = (await propose('价格口径', [{ term: '到手价', definition: '减完优惠实际付的。' }, { knowledge_id: bid }])).json.proposal_id;
    await write({ knowledge_id: bid, version: 1, definition: '一次点击最多肯付多少，按归因后的价值定。' });
    const [moved, told] = [await detail(p2), await ask(p2)];
    ok('提请之后那条又改过：详情写着改过、给的是现在的内容；提的人查也看得到两个版本', moved.initial_knowledge[1].from.changed === true && moved.initial_knowledge[1].definition.endsWith('价值定。') && told.initial_knowledge[1].version === 2 && told.initial_knowledge[1].version_when_proposed === 1, [moved.initial_knowledge, told]);
    const blind = await approve(p2), wrong = await approve(p2, { versions: { [bid]: 1 } });
    ok('没看过现在的内容就点同意（首页上点的不带版本）：拒，带着现在的内容；枝没长、词条没动', [blind, wrong].every((r) => r.status === 409 && r.code === 'version_conflict' && r.json.current?.version === 2 && r.json.current.definition.endsWith('价值定。'))
      && (await grown('价格口径')).length === 0 && (await read(bid)).domain_id === A.id, [blind.raw, wrong.raw]);
    const vs = { versions: { [bid]: 2 } };
    await lock('knowledge', bid, true);
    const [l2, d2, t2] = [await approve(p2, vs), await detail(p2), await ask(p2)];
    await lock('knowledge', bid, false); await lock('domains', A.id, true);
    const [l3, d3] = [await approve(p2, vs), await detail(p2)];
    await lock('domains', A.id, false);
    ok('提请之后锁了（词条或它所在的枝）：同意不了，详情写明迁不进来的原因，提的人查也写着', l2.status === 409 && l2.code === 'entry_locked' && d2.initial_knowledge[1].problem.includes('锁定') && t2.initial_knowledge[1].note === d2.initial_knowledge[1].problem
      && l3.status === 409 && l3.code === 'domain_locked' && d3.initial_knowledge[1].problem.includes('零散说法'), [l2.raw, l3.raw, d2.initial_knowledge, d3.initial_knowledge]);
    await admin('POST', `/knowledge/${bid}/withdraw`, {});
    const [l4, d4, t4] = [await approve(p2, vs), await detail(p2), await ask(p2)];
    await admin('POST', `/knowledge/${bid}/restore`, {});
    ok('提请之后撤回了：同意不了，写明是哪一条', l4.status === 404 && l4.code === 'entry_not_found' && l4.raw.includes('出价上限') && d4.initial_knowledge[1].problem.includes('撤回') && d4.initial_knowledge[1].term === '出价上限' && t4.initial_knowledge[1].note.includes('撤回'), [l4.raw, d4.initial_knowledge]);
    await write({ knowledge_id: bid, version: 2, term: '到手价' });
    const l5 = await approve(p2, { versions: { [bid]: 3 } });
    await write({ knowledge_id: bid, version: 3, term: '出价上限' });
    ok('提请之后改的名和首批里别的撞了：同意不了；到这里枝一次也没长出来', l5.status === 409 && l5.code === 'term_duplicate' && l5.raw.includes('到手价') && (await grown('价格口径')).length === 0, l5.raw);
    const bads = await Promise.all([[], '3', { x: 1 }, { [bid]: 0 }, { [bid]: '4' }, { [bid]: 1.5 }].map((versions) => approve(p2, { versions })));
    ok('versions 写得不对：拒，不当没写', bads.every((r) => r.status === 400 && r.code === 'versions_invalid'), bads.map((r) => r.raw));
    const yes = await approve(p2, { versions: { [bid]: 4 } });
    ok('看过现在的版本再点：长出来，迁入的就是看到的那一版', yes.status === 200 && (await read(bid)).domain_id === yes.json.domain.id && (await read(bid)).definition.endsWith('价值定。') && (await read(bid)).version === 5, yes.raw);

    // 两份都要同一条；挂在它自己那根枝下面；管理员直接长枝
    const [r1, r2] = [(await propose('抢着要甲', [{ knowledge_id: seen }])).json.proposal_id, (await propose('抢着要乙', [{ knowledge_id: seen }])).json.proposal_id];
    const [g1, g2] = [await approve(r1), await approve(r2)];
    ok('两份提请都要同一条：先同意的迁走，后一份要看过再定', g1.status === 200 && g2.status === 409 && g2.code === 'version_conflict' && (await read(seen)).domain_id === g1.json.domain.id && (await grown('抢着要乙')).length === 0, [g1.raw, g2.raw]);
    await reject(r2);
    const under = (await propose('投放人群', [{ knowledge_id: crowd }], { parent_id: A.id })).json.proposal_id, g3 = await approve(under);
    ok('新枝就长在它原来那根枝下面，也迁得进去', g3.status === 200 && (await read(crowd)).path.join('/') === '零散说法/投放人群/人群包', g3.raw);
    const direct = await admin('POST', '/branches', { parent_id: 0, name: '管理员直接长的', meta_domain_id: 'meta-evidence', initial_knowledge: [{ knowledge_id: first }] });
    const [rv] = await revisions(first);
    ok('管理员直接长枝，也能把已有的迁进来', direct.status === 201 && (await read(first)).domain_id === direct.json.domain.id && rv.why === '随新枝「管理员直接长的」迁入', [direct.raw, rv]);
    const w = await propose('重发的枝', [{ knowledge_id: twin.ids[1] }], { request_id: 'prop-resend' }), again = await propose('重发的枝', [{ knowledge_id: twin.ids[1] }], { request_id: 'prop-resend' }), swap = await propose('重发的枝', [{ knowledge_id: twin.ids[0] }], { request_id: 'prop-resend' });
    ok('同一个请求号重发只算一次；换了要迁的那条就拒', again.json?.replayed === true && again.json.proposal_id === w.json.proposal_id && swap.status === 409 && swap.code === 'request_id_conflict', [again.raw, swap.raw]);
    await reject(w.json.proposal_id);
  });

  await section('二、撤回自己提的', async () => {
    const p = (await propose('要撤的枝', [{ term: '写错的词', definition: '写错了。' }, { knowledge_id: last }])).json.proposal_id;
    const v0 = (await read(last)).version;
    const viewer = await session('kt-prop-viewer', '只能看的'), dead = await session('kt-prop-dead', '要吊销的');
    const own = (await proposer(viewer.token)('有权时提的', [{ term: '留着', definition: '等收权以后再撤。' }])).json.proposal_id;
    await kt.revoke(dead.id); await kt.onlyReads(viewer.id);
    const no = [await takeBack(p, other.token), await member('POST', `/proposals/${p}/withdraw`, {}), await admin('POST', `/proposals/${p}/withdraw`, {})];
    ok('别的会话、网页上的成员、管理员都撤不了不是自己提的，写明由管理员处理', no.every((r) => r.status === 403 && r.code === 'proposal_not_yours'), no.map((r) => r.raw));
    const out = [await takeBack(own, viewer.token), await proposer(viewer.token)('只看的人提的', [{ knowledge_id: last }]), await takeBack(p, dead.token), await takeBack(p, ''), await kt.anonymous('POST', `/proposals/${p}/withdraw`, {}), await kt.crossSite('POST', `/proposals/${p}/withdraw`, {})];
    ok('只剩「看」的 403（查得到，提不了，自己以前提的也撤不了），已吊销的、没登录的 401，跨站的 403', (await ask(own, viewer.token)).status === 'pending' && out.map((r) => r.status).join() === '403,403,401,401,401,403' && out[0].code !== 'proposal_not_yours', out.map((r) => [r.status, r.code]));
    await reject(own);
    const bad = [await takeBack(p, bot.token, { withdraw: false }), await takeBack(p, bot.token, { withdraw: 'true' }), await takeBack(p, bot.token, { name: '顺便改名' }), await takeBack(p, bot.token, { why: '写错了' }), await tool(bot.token, 'knowledge_tree_propose_branch', { withdraw: true })];
    ok('撤回只填编号和 withdraw: true：写成别的、多带一项、没写编号都拒，什么都没动', bad.every((r) => r.status === 400 && r.code === 'invalid_args') && bad[2].raw.includes('name') && (await ask(p)).status === 'pending', bad.map((r) => r.raw));
    const n0 = (await waiting()).length;
    const done = await takeBack(p), twice = await takeBack(p), q = await ask(p);
    ok('撤回自己的：当场生效，再撤一次照样回「已撤回」；要迁入的那条没动', done.status === 200 && done.json.status === 'withdrawn' && done.json.status_text === '已撤回' && twice.json?.replayed === true && q.status === 'withdrawn' && !('reject_reason' in q) && q.initial_knowledge.length === 2
      && (await waiting()).length === n0 - 1 && (await read(last)).version === v0, [done.raw, twice.raw, q]);
    ok('撤回了的不再等管理员：首页那张卡没了', !(await kt.waiting()).some((x) => x.source_id === String(p)));
    const [yes, nope] = [await approve(p), await reject(p)];
    ok('同意和不同意都点不动了，写明是提请人撤回的', [yes, nope].every((r) => r.status === 409 && r.code === 'proposal_already_decided' && r.raw.includes('撤回')) && (await grown('要撤的枝')).length === 0, [yes.raw, nope.raw]);
    const reuse = await propose('要撤的枝', [{ term: '写对的词', definition: '改好了。' }]);
    ok('撤了以后同名的可以重新提', reuse.status === 200 && reuse.json.proposal_id !== p, reuse.raw);
    const late = [await takeBack((await reject(reuse.json.proposal_id), reuse.json.proposal_id)), await takeBack(99999)];
    const agreed = (await propose('同意了的枝', [{ term: '定了的词', definition: '管理员同意了。' }])).json.proposal_id;
    await approve(agreed);
    late.push(await takeBack(agreed));
    ok('管理员没同意的、已经长出来的撤不回，不存在的 404', late.map((r) => `${r.status}:${r.code}`).join() === '409:proposal_already_decided,404:proposal_not_found,409:proposal_already_decided' && late[2].raw.includes('已经同意长出'), late.map((r) => r.raw));
    const filler = await session('kt-prop-filler', '提满的'), fill = proposer(filler.token), ids = [];
    for (let i = 0; i < 5; i++) ids.push((await fill(`占名额${i}`, [{ term: `占位${i}`, definition: '占一个名额。' }])).json.proposal_id);
    const sixth = await fill('第六份', [{ term: '第六', definition: '提不进去。' }]);
    await takeBack(ids[0], filler.token);
    const room = await fill('第六份', [{ term: '第六', definition: '现在提得进去。' }]);
    ok('提满五份就提不了；撤回一份，名额空出来', sixth.status === 409 && sixth.code === 'proposal_limit_reached' && room.status === 200, [sixth.raw, room.raw]);
    const web = await member('POST', '/proposals', { parent_id: 0, name: '网页上提的', meta_domain_id: 'meta-evidence', why: '网页上提', initial_knowledge: [{ knowledge_id: last }] });
    const [notBot, back] = [await takeBack(web.json.proposal.id), await member('POST', `/proposals/${web.json.proposal.id}/withdraw`, {})];
    ok('网页上提的，本人在网页上撤；智能体替不了', web.status === 201 && notBot.status === 403 && back.status === 200 && back.json.proposal.status === 'withdrawn', [web.raw, notBot.raw, back.raw]);
    const race = (await propose('同时点的', [{ term: '抢时间', definition: '同意和撤回同时到。' }])).json.proposal_id;
    const [a, b] = await Promise.all([approve(race), takeBack(race)]), end = (await ask(race)).status;
    ok('同意和撤回同时到：只有一个算数，枝长没长和状态对得上', [a.status, b.status].sort().join() === '200,409' && (end === 'approved') === (a.status === 200) && (await grown('同时点的')).length === (a.status === 200 ? 1 : 0), [a.raw, b.raw, end]);
  });

  await section('三、和树上相近的逐字对', async () => {
    const say = await session('kt-prop-near', '小抄写'), put = proposer(say.token);
    const R = await branch('放量规则', [['灰度放量', '至少连续三天、每天两次读数都在线内，才放到下一档。'], ['停放条件', '有一项越线就停，先查原因。'], ['旧灰度', '至少连续三周、每天两次读数都在线内，才放到下一档。']]);
    await tool(say.token, 'knowledge_tree_write', { knowledge_id: R.ids[2], version: 1, superseded_by: R.ids[0], why: '以新的为准', request_id: 'near-old' });
    const copied = { term: '放量条件', definition: '至少连续三周、每天两次读数都在线内，才放到下一档。' };
    const p = await put('放量口径', [copied, { term: '毫不相干', definition: '写一条树上没有的。' }, { knowledge_id: R.ids[1] }]), id = p.json.proposal_id;
    ok('提的人当场看到：哪条像树上哪条、数量差在哪；说的是同一条就撤回、改成迁过来', p.status === 200 && same(p.json.similar, [{ term: '放量条件', knowledge_id: R.ids[0], similar_term: '灰度放量', domain_id: R.id, same: false, amounts: ['「三天」→「三周」'] }])
      && p.json.note.includes(`#${R.ids[0]}`) && p.json.note.includes('「三天」→「三周」') && p.json.note.includes('withdraw: true') && p.json.note.includes('knowledge_id'), p.raw);
    const resend = await tool(say.token, 'knowledge_tree_propose_branch', { parent_id: 0, name: '放量口径', meta_domain_id: 'meta-evidence', why: '收拢散落的词条', request_id: `prop-${seq}`, initial_knowledge: [copied, { term: '毫不相干', definition: '写一条树上没有的。' }, { knowledge_id: R.ids[1] }] });
    ok('同一个请求号重发：应答里照样提醒', resend.json?.replayed === true && same(resend.json.similar, p.json.similar), resend.raw);
    const d = await detail(id), near = d.initial_knowledge[0].near;
    ok('审核窗里：逐字对出来，数字连量词标成数量；已被取代的老写法再像也不拿来比，不相干的和迁入的没有这一项', near.knowledge_id === R.ids[0] && near.domain_name === '放量规则' && near.same === false && same(near.amounts, [{ from: '三天', to: '三周' }])
      && same(near.pieces, [{ kind: 'same', text: '至少连续' }, { kind: 'del', text: '三天', amount: true }, { kind: 'add', text: '三周', amount: true }, { kind: 'same', text: '、每天两次读数都在线内，才放到下一档。' }]) && !d.initial_knowledge[1].near && !d.initial_knowledge[2].near, d.initial_knowledge);
    const card = (await kt.waiting()).find((x) => x.source_id === String(id)), item = card.detail.initial_knowledge[0];
    const { branchProposalCard, branchProposalDetailOf } = await import('../web/src/review-view.ts');
    const { lines, warns } = branchProposalCard(branchProposalDetailOf(card));
    ok('首页那张卡：点同意之前就写着和哪条很像、数量差在哪，迁入的从哪来；逐字的全文不往首页带', same(item.near, { knowledge_id: R.ids[0], term: '灰度放量', same: false, amounts: [{ from: '三天', to: '三周' }] }) && !JSON.stringify(card.detail).includes('pieces')
      && same(warns, [`先核一下：「放量条件」和 #${R.ids[0]}「灰度放量」很像，数量不一样：「三天」→「三周」。点开看逐字对照`]) && lines.includes(`迁入已有的：#${R.ids[1]}「停放条件」（从「放量规则」）`) && lines.some((x) => x.startsWith('首批解释：放量条件（')) && !lines.some((x) => x.includes('首批解释') && x.includes('停放条件')), [lines, warns]);
    const tree = (await member('GET', '/tree')).json.proposals.find((x) => x.id === id);
    ok('整棵树一起读的那份不带逐字对照（开着页面隔一会就读一次），要迁入的照样写着从哪来', !JSON.stringify(tree).includes('"near"') && tree.initial_knowledge[2].from.domain_name === '放量规则', tree.initial_knowledge);
    await admin('POST', `/domains/${R.id}/lock`, { locked: true });
    const stuck = branchProposalCard(branchProposalDetailOf((await kt.waiting()).find((x) => x.source_id === String(id)))).warns;
    await admin('POST', `/domains/${R.id}/lock`, { locked: false });
    await tool(say.token, 'knowledge_tree_write', { knowledge_id: R.ids[1], version: 1, definition: '有一项越线就停，先查原因再说。', why: '补一句', request_id: 'near-edit' });
    const changed = branchProposalCard(branchProposalDetailOf((await kt.waiting()).find((x) => x.source_id === String(id)))).warns;
    ok('首页那张卡：迁不进来的写明为什么；提请之后又改过的写明要点开看过再同意', stuck[0].startsWith('现在同意不了：') && stuck[0].includes('停放条件') && stuck[0].includes('放量规则') && changed[0] === `提请之后又改过：#${R.ids[1]}「停放条件」。点开看过现在的内容再同意` && changed.length === 2, [stuck, changed]);
    await approve(id, { versions: { [R.ids[1]]: 2 } });
    const after = await detail(id);
    ok('定了以后就不再比：详情里没有相近的那一项', after.status === 'approved' && !JSON.stringify(after).includes('"near"'), after.initial_knowledge);
    const plain = await put('不相干的枝', [{ term: '从没有过的', definition: '一条全新的说法。' }]);
    ok('没有相近的：应答和以前一样，不多一句', plain.status === 200 && !('similar' in plain.json) && !('note' in plain.json), plain.raw);
    const copy = await put('照抄的枝', [{ term: '停一停', definition: '有一项越线就停，先查原因再说。' }]);
    ok('一字不差的照抄：写明一字不差', copy.json.similar[0].same === true && copy.json.similar[0].knowledge_id === R.ids[1] && copy.json.note.includes('一字不差'), copy.raw);
  });
} finally {
  await kt.stop();
}

await section('四、同意到一半断开', async () => {
  const { rc, out } = await alone(fileURLToPath(import.meta.url), '--crash', join(OUT, 'crash'));
  ok('断在长枝、写新词条、迁入、记年轮哪一步：再点一次都接着长完，一根枝、三条、各一行留底；长到一半的撤不回', rc === 0 && out.includes('CRASH_OK'), `rc=${rc} ${out.slice(-900)}`);
});

await section('五、逐字对的几种情形', async () => {
  const { diffText, nearest, prepare, amountText } = await import('../server/src/knowledge-tree-diff.ts');
  const v = await import('../web/src/pages/knowledge/proposal-view.ts');
  const amounts = (a, b) => diffText(a, b).amounts.map(amountText).join('、');
  const rows = [
    ['数字没变、量词抄错', '每轮抽三家复看', '每轮抽三项复看', '「三家」→「三项」'],
    ['数字变了', '保留 30 天', '保留 90 天', '「30天」→「90天」'],
    ['百分数、小数、第几', '涨幅超过 5%，第一档按 1.5 倍', '涨幅超过 8%，第二档按 1.2 倍', '「5%」→「8%」、「第一档」→「第二档」、「1.5倍」→「1.2倍」'],
    ['范围两头', '取 7 到 14 天', '取 7 到 28 天', '「14天」→「28天」'],
    ['少写了一个数', '最多 3 次，每次隔 10 分钟', '最多 3 次', '少了「10分钟」'],
    ['多写了一个数', '最多 3 次', '最多 3 次，一共 20 分钟', '多了「20分钟」'],
    ['中文数字带量词', '分五步走', '分六步走', '「五步」→「六步」'],
    ['中文数字后面没有量词', '评分取三', '评分取四', '「三」→「四」'],
    ['空格和换行不算', '保留 30 天\n再清', '保留30天 再清', ''],
    ['说法里的数不算', '同一款只算一次', '同一家只算一次', ''],
    ['多个「一个」不算', '先定口径', '先定一个口径', ''],
    ['「统一」「十分」不算', '统一口径，十分重要', '统一说法，非常重要', ''],
    ['没写数量的改字', '先查原因再停', '先停再查原因', ''],
  ];
  for (const [name, a, b, want] of rows) ok(`${name}：${want || '没有数量不一样'}`, amounts(a, b) === want, amounts(a, b));

  const letters = (s) => s.replace(/\s+/g, ''), side = (d, kinds) => letters(d.pieces.filter((p) => kinds.includes(p.kind)).map((p) => p.text).join(''));
  const pool = [...'一二三两家项天次的在是不先后每同款A5%0 ，。']; let n = 7;
  const next = (max) => { n = (n * 48271) % 2147483647; return n % max; };
  const odd = Array.from({ length: 400 }, () => [0, 0].map(() => Array.from({ length: next(24) }, () => pool[next(pool.length)]).join(''))).filter(([a, b]) => {
    const d = diffText(a, b);
    return side(d, ['same', 'del']) !== letters(a) || side(d, ['same', 'add']) !== letters(b) || d.pieces.some((p, i) => p.kind === d.pieces[i - 1]?.kind);
  });
  ok('随手拼的 400 对：划掉的拼得回树上那条，标出来的拼得回新写的，一个字不丢', odd.length === 0, odd[0]);
  const t = performance.now(); diffText('甲乙丙丁戊己庚辛'.repeat(500), '辛庚己戊丁丙乙甲'.repeat(500));
  ok('四千字对四千字、一处都对不上：两秒内出来', performance.now() - t < 2000, performance.now() - t);

  const e = (id, term, definition, aliases = []) => ({ id, term, definition, aliases });
  const known = prepare([e(1, '灰度放量', '至少连续三天、每天两次读数都在线内，才放到下一档。', ['小步放量']), e(2, '停放条件', '有一项越线就停，先查原因。'), e(3, '放量', '把量放大。'), e(4, '快速放量', '至少连续三天、每天一次读数在线内，就放到再下一档。')]);
  const hit = (term, definition) => { const [x] = nearest([{ term, definition }], known); return x && [x.entry.id, x.same, x.pieces === null]; };
  ok('找相近的：改了名的抄本、有两条都像的取最像的、别名一样、名字一样说的不是一回事、一字不差、不相干的', JSON.stringify([hit('放量条件', '至少连续三周、每天两次读数都在线内，才放到下一档。'), hit('放量条件', '至少连续三周、每天一次读数在线内，就放到再下一档。'), hit('小步放量', '完全另一回事。'), hit(' 停放条件 ', '说的是别的东西。'), hit('随便', '有一项越线就停，先查原因。'), hit('随便', '树上没有的说法。')])
    === JSON.stringify([[1, false, false], [4, false, false], [1, false, true], [2, false, true], [2, true, false], null]));

  const near = (more) => ({ knowledge_id: 3, domain_id: 1, domain_name: '放量规则', term: '灰度放量', definition: '…', same: false, pieces: [], amounts: [], ...more });
  const items = [
    { term: '全新的', definition: '甲' }, { term: '很像', definition: '乙', near: near() }, { term: '改过的', definition: '丙', knowledge_id: 8, version: 1, from: { domain_id: 1, domain_name: '零散说法', version: 2, changed: true } },
    { term: '数量不一样', definition: '丁', near: near({ amounts: [{ from: '三天', to: '三周' }] }) }, { term: '锁着', definition: '戊', knowledge_id: 9, version: 1, problem: '已经锁定，迁不进来', from: { domain_id: 1, domain_name: '零散说法', version: 1, changed: false } },
  ];
  ok('审核窗里最该看的在前：迁不进来的、数量不一样的、提请之后改过的、很像的，其余在后', v.worthLooking(items).map((x) => x.term).join() === '锁着,数量不一样,改过的,很像,全新的');
  ok('标题写明新写几条、迁入几条；没有迁入的照旧只写条数', v.headText(items) === '首批词条（5 条：新写 3，迁入 2）' && v.headText(items.slice(0, 1)) === '首批词条（1 条）');
  ok('说清楚像哪条、差在哪', JSON.stringify([near(), near({ amounts: [{ from: '三天', to: '三周' }, { from: '', to: '两次' }] }), near({ same: true }), near({ pieces: null })].map((x) => v.nearText(x)))
    === JSON.stringify(['和 #3「灰度放量」很像', '和 #3「灰度放量」很像，数量不一样：「三天」→「三周」、多了「两次」', '和 #3「灰度放量」的解释一字不差，长出来会有两条', '名字和 #3「灰度放量」一样，说的不是一回事']));
  ok('要迁入的写着从哪来；定了以后写现在在哪；不在树上了也写明', JSON.stringify([v.movedText(items[2], 'pending'), v.movedText(items[2], 'approved'), v.movedText({ term: '没了', definition: '', knowledge_id: 7 }, 'pending')])
    === JSON.stringify(['#8 · 第 2 版 · 从「零散说法」挪过来，编号和改动记录都留着', '#8 · 现在在「零散说法」', '#7 · 已经不在树上']));
  ok('点同意时送的是看到的那几版，只送要迁入的', JSON.stringify(v.seenVersions(items)) === '{"8":2,"9":1}');
  ok('提的时候：选中的已有词条只送编号，空着没填的那几行不送，填了一半的照送（让它报缺哪格）', JSON.stringify(v.firstBatch([{ term: ' ', definition: '' }, { term: '新的', definition: '一句' }, { term: '半条' }], [5, 9]))
    === JSON.stringify([{ term: '新的', definition: '一句' }, { term: '半条', definition: '' }, { knowledge_id: 5 }, { knowledge_id: 9 }]) && v.firstBatch().length === 0);
  const { takeChoices } = await import('../web/src/pages/knowledge/entry-links.ts');
  ok('能迁的都列出来，写着在哪根枝；锁着的词条、锁着的枝里的看得到、选不了', JSON.stringify(takeChoices([{ name: '甲枝', locked: false, knowledge: [{ id: 1, term: '词一' }, { id: 2, term: '词二', locked: true }] }, { name: '乙枝', locked: true, knowledge: [{ id: 3, term: '词三' }] }]))
    === JSON.stringify([{ value: 1, label: '#1 词一 · 甲枝' }, { value: 2, label: '#2 词二 · 甲枝（锁着）', disabled: true }, { value: 3, label: '#3 词三 · 乙枝（锁着）', disabled: true }]));
  const { branchProposalCard, branchProposalDetailOf } = await import('../web/src/review-view.ts');
  const odd2 = branchProposalDetailOf({ source: 'knowledge-tree-proposals', detail: { id: 1, name: '坏的', initial_knowledge: [{ term: '甲', near: 'x', from: 3 }, { term: '乙', near: { knowledge_id: 'q' } }, { term: '丙', near: { knowledge_id: 3, term: 5, amounts: 'no' }, knowledge_id: 'z' }, null, 7] } });
  ok('首页那张卡收到形状不对的内容：按空的收，不崩', branchProposalCard(odd2).lines.some((x) => x.includes('甲')) && odd2.initial_knowledge.length === 3 && !odd2.initial_knowledge[1].near, odd2);
});

await section('六、升级', async () => {
  const { rc, out } = await alone(fileURLToPath(import.meta.url), '--upgrade', join(OUT, 'upgrade'));
  ok('旧库里待审的照旧批得了；没写编号的提请，摘要和存的都和升级前逐字一样；撤回了的、要迁入还在待审的，旧版看都是「没同意」，点不了同意', rc === 0 && out.includes('UPGRADE_OK'), `rc=${rc} ${out.slice(-900)}`);
});

rmSync(OUT, { recursive: true, force: true });
process.exit(finish());
