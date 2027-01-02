#!/usr/bin/env node
/**
 * 知识树的流水：读和写在同一条线上，一行一个动作（隔离实例，词条、名字全是编的）。
 *   一、两家各搜一次、看一次：照先后四行，谁、哪一家、哪几片都对；搜的原话库里一个字也没有；搜了没搜到、没有这个编号也各有一行，参数写错的不算读。
 *   二、是哪一家：照请求头和 initialize 里自报的名字认，认不出、说法不止一家就空着；从 REST 来的只看请求头。
 *   三、「我是谁」自己报的，和登记认出来的分开写：顶不了登记的名字，多不出权限，也不改写入的幂等；没报的写「这个登记上的某个 DSH」。
 *   四、一分钟里同一位又看了同一处，合成一行加次数，只要新的也收得到；隔了一分钟、换了人、换了一处，另起一行。
 *   五、写、改、挪、改名、提请、长枝、没同意、撤回、恢复、退回改动各一行；清空以后照树重新补，和当场记的一样，只有哪一家是空的；再来一遍不多一行。
 *       台库里的写入记录也没了，就只补没改过的那几片，说得出有几片不知道几点写上的。
 *   六、谁看得到：没登录、跨站、普通成员、没绑人的登记、绑了普通成员的登记都不行；看的条件写错了说得出哪里错。
 *   七、网页上他点开一处算读，编号照树核，搜的字不收。
 *   八、流水坏了，读和写照常，只在日志里说一声；过了九十天的自己清，最新一行留着接着编号；早就连着的客户端照审计补名字。
 *
 *   node scripts/knowledge-tree-trail-test.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { alone, checks, openKnowledgeTree } from './lib/knowledge-tree-instance.mjs';

const OUT = join(process.cwd(), 'tmp', `knowledge-tree-trail-test-${process.pid}`);
const DAY = 86_400_000;

// ── 认哪一家、自己报的名字、看的条件：三个小函数单独过一遍；补录没成、全过了期、编号太多，直接拿这个服务来试 ──
if (process.argv.includes('--unit')) {
  const { houseOf, saidName, trailAsk, KnowledgeTrailService } = await import('../server/src/services/knowledge-trail.ts');
  for (const [text, house] of [
    ['claude-code/9.9.9 (cli)', 'claude-code'], ['claude-code', 'claude-code'], ['Claude Code', 'claude-code'], ['tool.mjs (claude-code)', 'claude-code'],
    ['antigravity-client/1.2.3', 'antigravity'], ['codex-mcp-client', 'codex'], ['codex_cli_rs/0.1 (Mac OS)', 'codex'],
    ['dsh-mcp-client', 'dsh'], ['deepseek-harness', 'dsh'], ['pi', 'pi-web'], ['pi-web/0.3', 'pi-web'],
    ['node', ''], ['python-requests/2.0', ''], ['api-client', ''], ['epic-harness', ''], ['', ''],
  ]) assert.equal(houseOf(text), house, text);
  assert.equal(saidName('  盘点席\n二号\t\u202e '), '盘点席 二号');
  assert.equal(saidName('字'.repeat(90)), '字'.repeat(64));
  assert.equal(saidName('🙂'.repeat(70)), '🙂'.repeat(64));
  for (const v of [undefined, null, 7, {}, ['盘点席'], true]) assert.equal(saidName(v), '');
  assert.deepEqual(trailAsk({}, 200), {});
  assert.deepEqual(trailAsk({ since: '1700000000000', until: '2026-01-02T12:00:00+08:00', limit: 50 }, 200), { since: 1700000000000, until: Date.UTC(2026, 0, 2, 4), limit: 50 });
  assert.deepEqual(trailAsk({ after: 0 }, 200), { after: 0 });
  assert.deepEqual(trailAsk({ cursor: '1700000000000-12', since: '' }, 200), { cursor: '1700000000000-12' });
  for (const bad of [{ since: '2026-01-02T12:00:00' }, { since: 'yesterday' }, { until: -1 }, { after: '1.5' }, { after: 'x' }, { limit: 0 }, { limit: 201 }, { cursor: '12' }, { cursor: "1-1' OR 1=1" }, { who: 1 }, { since: { $gt: 0 } },
    { after: 3, since: 1 }, { after: 3, until: 1 }, { after: 3, cursor: '1-1' }]) assert.equal(typeof trailAsk(bad, 200), 'string', JSON.stringify(bad));

  const { Context, Service } = await import('@deepseek-ai/cordis');
  const { db } = await import('../server/src/db.ts');
  let broken = true;
  const ctx = new Context(), now = Date.now(), who = { by: 'user:synthetic', name: '合成的人', harness: 'person' };
  ctx.plugin(class Tree extends Service {
    constructor(c) { super(c, 'knowledgeTree'); }
    async writtenSince() { if (broken) throw new Error('树还没起来'); return { rows: [[who, { act: 'write', at: now, leaves: [5], branches: [1], source: 'entry:5' }]], unknown: 0 }; }
  });
  ctx.plugin(KnowledgeTrailService);
  await new Promise((r) => setTimeout(r, 50));
  const book = ctx.get('knowledgeTrail'), all = async () => (await book.lines({ since: 1 })).lines;
  assert.equal((await all()).length, 0, '树还没起来：照常给，只是没有以前的');
  broken = false;
  assert.deepEqual((await all()).map((l) => [l.act, l.leaves]), [['write', [5]]], '下一次来读再补');
  book.note(who, { act: 'branch', at: now, leaves: Array.from({ length: 250 }, (_, i) => i + 1), branches: [1] });
  const long = (await all())[1];
  assert.deepEqual([long.leaves.length, long.leaves[199], long.total], [200, 200, 251], '一行最多写两百个编号，总数照实');
  for (const t of [{ act: 'search', leaves: [1], total: 3 }, { act: 'search', leaves: [1], total: 5 }, { act: 'look', leaves: [1], branches: [1], total: 1 }, { act: 'look', leaves: [1], branches: [2], total: 1 }]) book.note(who, { ...t, at: now });
  assert.equal((await all()).length, 6, '命中的总数变了、挪了枝，都另起一行');
  book.note({ by: 'mcp:session:999', name: '早就删了的（智能体）' }, { act: 'overview', at: now });
  assert.deepEqual((await all()).slice(-1).map((l) => [l.name, l.registered, l.total]), [['早就删了的', '早就删了的', 0]], '登记已经不在了的，照当时记的名字');
  db.exec('DELETE FROM knowledge_trail');
  book.sweptAt = 0;
  book.note(who, { act: 'overview', at: now - 91 * DAY });
  const [old] = await all();
  assert.equal(old?.seq, 1, '全都过了期，最新那一行也留着');
  book.note(who, { act: 'overview', at: now });
  assert.deepEqual((await all()).map((l) => l.seq), [1, 2], '编号接着它往后排');
  console.log('UNIT_OK');
  process.exit(0);
}

const { ok, section, finish } = checks('knowledge-tree-trail-test');
let kt = await openKnowledgeTree(join(OUT, 'main'));
const talk = async (token, agent, method, params) => (await kt.api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, 'user-agent': agent })).json?.result;
const hello = (token, agent, name) => talk(token, agent, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, ...(name ? { clientInfo: { name, version: '0.0.1' } } : {}) });
/** 从 /mcp 调一次：办成了回结果，没办成回那句话 */
const viaMcp = async (token, agent, tool, args) => {
  const r = await talk(token, agent, 'tools/call', { name: tool, arguments: args });
  const text = r?.content?.[0]?.text ?? '';
  return r?.isError ? text : JSON.parse(text);
};
const viaRest = (token, agent, tool, args) => kt.api('POST', `/api/mcp-rest/tools/${tool}`, args, { authorization: `Bearer ${token}`, 'user-agent': agent });
const trail = async (query = '') => (await kt.admin('GET', `/trail${query}`)).json;
/** 这一段里新添的、又看了一遍的 */
const since = async (run) => {
  const { seq } = await trail('?limit=1');
  const back = await run();
  const r = await trail(`?after=${seq}`);
  return { back, lines: r.lines, seq };
};
const brief = (l) => [l.name, l.harness, l.act, l.leaves, l.branches, l.total];

try {
  let n = 0, capped;
  const why = () => ({ why: '整理词条', request_id: `trail-${++n}` });
  const A = await kt.branch('投放方法', [['归因窗口', '点击之后多少天内的转化算在它头上。'], ['出价上限', '一次点击最多肯付多少。'], ['人群包', '投放时圈定的一批人。']]);
  const B = await kt.branch('仓储口径', [['周转天数', '库存够卖几天。']]);
  const [win, bid, crowd] = A.ids;
  // 两个登记都没起名字，一个给 DSH 用、一个给 Claude Code 用；第三个起了名字
  const dsh = await kt.session('synthetic-shelf'), cc = await kt.session('synthetic-desk'), named = await kt.session('synthetic-planner', '合成策划');

  await section('一、两家各搜一次、看一次', async () => {
    await hello(dsh.token, 'node', 'dsh-mcp-client');
    await hello(cc.token, 'claude-code/9.9.9 (cli)', 'claude-code');
    const t0 = Date.now();
    const { lines } = await since(async () => {
      await viaMcp(dsh.token, 'node', 'knowledge_tree_search', { query: '归因窗口' });
      await viaMcp(cc.token, 'claude-code/9.9.9 (cli)', 'knowledge_tree_search', { query: '仓储' });
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { knowledge_id: win });
      await viaMcp(cc.token, 'claude-code/9.9.9 (cli)', 'knowledge_tree_get', { domain_id: B.id });
    });
    ok('照先后四行：谁、哪一家、做了什么、哪几片叶子、哪根枝', JSON.stringify(lines.map(brief)) === JSON.stringify([
      ['synthetic-shelf 上的某个 DSH', 'dsh', 'search', [win], [], 1],
      ['synthetic-desk 上的某个 Claude Code', 'claude-code', 'search', [], [B.id], 1],
      ['synthetic-shelf 上的某个 DSH', 'dsh', 'look', [win], [A.id], 1],
      ['synthetic-desk 上的某个 Claude Code', 'claude-code', 'branch', B.ids, [B.id], 2],
    ]), lines.map(brief));
    ok('几点记的是当场；同一位两行一个代号，两家不同', lines.every((l) => l.at >= t0 && l.at <= Date.now() && l.last_at === l.at && l.times === 1)
      && lines[0].who === lines[2].who && lines[1].who === lines[3].who && lines[0].who !== lines[1].who && /^[0-9a-f]{12}$/.test(lines[0].who), lines);
    ok('给出去的东西里没有内部会话编号', !/mcp:session/.test(JSON.stringify(lines)), lines);

    const paged = await since(async () => {
      const p1 = await viaMcp(dsh.token, 'node', 'knowledge_tree_search', { query: '点击', limit: 1 });
      const p2 = await viaMcp(dsh.token, 'node', 'knowledge_tree_search', { query: '点击', limit: 1, cursor: p1.next_cursor });
      return [p1, p2].map((p) => p.items.map((i) => i.id));
    });
    ok('一页装不下：这一页给了哪几条就写哪几条，一共几条照实；翻一页记一行', paged.back.flat().sort().join() === [win, bid].sort().join()
      && JSON.stringify(paged.lines.map((l) => [l.act, l.leaves, l.total])) === JSON.stringify(paged.back.map((leaves) => ['search', leaves, 2])), paged);

    const word = '谁也没写过的暗语五号';
    const none = await since(async () => {
      await viaMcp(dsh.token, 'node', 'knowledge_tree_search', { query: word });
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { knowledge_id: 99_999 });
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { domain_id: 99_999 });
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', {});
    });
    ok('搜了没搜到、没有这一片、没有这根枝，各有一行，命中是 0；看总览也有一行', JSON.stringify(none.lines.map((l) => [l.act, l.leaves, l.branches, l.total])) === JSON.stringify([
      ['search', [], [], 0], ['look', [], [], 0], ['branch', [], [], 0], ['overview', [], [], 0]]), none.lines);
    kt.inDb((db) => db.exec('PRAGMA wal_checkpoint(FULL)'));
    const files = readdirSync(join(OUT, 'main'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
    ok('搜的原话，整个数据目录里一个字也没有', files.length > 2 && files.every((f) => !readFileSync(f).includes(Buffer.from(word))), files.filter((f) => readFileSync(f).includes(Buffer.from(word))));
    const bad = await since(async () => [
      await viaMcp(dsh.token, 'node', 'knowledge_tree_search', { query: '' }),
      await viaMcp(dsh.token, 'node', 'knowledge_tree_search', { query: '归因', who_am_i: 'x' }),
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { knowledge_id: -1 }),
    ]);
    ok('参数写错的不算读', bad.back.every((r) => typeof r === 'string') && bad.lines.length === 0, bad);
  });

  await section('二、是哪一家', async () => {
    const mixed = await kt.session('synthetic-gate'), silent = await kt.session('synthetic-porch');
    await hello(mixed.token, 'node', 'dsh-mcp-client');
    await hello(mixed.token, 'node', 'dsh-mcp-connector');
    await hello(silent.token, 'node');
    const house = async (run) => (await since(run)).lines.map((l) => l.harness).join();
    const look = (s, agent) => () => viaMcp(s.token, agent, 'knowledge_tree_get', { knowledge_id: win });
    ok('同一家的两种客户端名字，算一家', await house(look(mixed, 'node')) === 'dsh');
    ok('请求头里写明了的，照请求头', await house(look(mixed, 'antigravity-client/1.0')) === 'antigravity');
    await hello(mixed.token, 'node', 'codex-mcp-client');
    ok('又来了一家，分不清是谁，空着', await house(look(mixed, 'node')) === '');
    ok('没报过名字的，空着', await house(look(silent, 'node')) === '');
    ok('报过的名字里有认不出的，也空着', (await hello(dsh.token, 'undici', 'dsh-mcp-client'), await hello(dsh.token, 'undici', '合成小工具'), await house(look(dsh, 'undici'))) === '');
    ok('从 REST 来的只看请求头：别的客户端在 /mcp 报过的名字不算在它头上', await house(() => viaRest(dsh.token, 'node', 'knowledge_tree_get', { knowledge_id: bid })) === ''
      && await house(() => viaRest(dsh.token, 'tool.mjs (claude-code)', 'knowledge_tree_get', { knowledge_id: bid })) === 'claude-code');
    const many = kt.inDb((db) => { const put = db.prepare("INSERT INTO mcp_clients (session_id, agent, name, version, seen_at) VALUES (?, 'node', ?, '', ?)"); for (let i = 0; i < 70; i++) put.run(silent.id, `小工具 ${i}`, i); return db.prepare('SELECT COUNT(*) AS n FROM mcp_clients WHERE session_id = ?').get(silent.id).n; });
    await hello(silent.token, 'node', 'dsh-mcp-client');
    const left = kt.inDb((db) => db.prepare('SELECT name FROM mcp_clients WHERE session_id = ?').all(silent.id).map((r) => r.name));
    ok('一个登记只留最近五十种客户端，刚来的在里面', many === 71 && left.length === 50 && left.includes('dsh-mcp-client') && !left.includes('小工具 3'), [many, left.length]);
  });

  await section('三、自己报的名字', async () => {
    const q = { knowledge_id: crowd };
    const r = await since(async () => [
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { ...q, i_am: '盘点席' }),
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { ...q, i_am: '排班席' }),
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { ...q, i_am: '合成策划' }),
      await viaMcp(dsh.token, 'node', 'knowledge_tree_get', q),
      await viaMcp(named.token, 'node', 'knowledge_tree_get', { ...q, i_am: '盘点席' }),
      await viaMcp(named.token, 'node', 'knowledge_tree_get', q),
    ]);
    const [stock, shift, posing, mute, planner, planner2] = r.lines;
    ok('报了的写明是自己报的，登记认出来的那一格照旧是登记', JSON.stringify([stock, shift].map((l) => [l.name, l.said, l.registered])) === JSON.stringify([
      ['盘点席（自己报的）', '盘点席', 'synthetic-shelf'], ['排班席（自己报的）', '排班席', 'synthetic-shelf']]), r.lines);
    ok('报成别人登记的名字，也只是「自己报的」，代号和那一位不一样', posing.name === '合成策划（自己报的）' && posing.registered === 'synthetic-shelf' && posing.who !== planner.who, [posing, planner]);
    ok('没报的写「这个登记上的某个 DSH」，不猜是哪一席', mute.name === 'synthetic-shelf 上的某个 DSH' && mute.said === '', mute);
    ok('同一个登记里报的名字不同，代号不同', new Set([stock, shift, posing, mute].map((l) => l.who)).size === 4, r.lines);
    ok('登记起了名字的照登记写，报什么都是同一位', planner.name === '合成策划' && planner.registered === '合成策划' && planner.said === '盘点席' && planner.who === planner2.who, [planner, planner2]);
    const berth = await kt.session('synthetic-berth');
    kt.inDb((db) => db.prepare("INSERT INTO a2a_seat_subjects (peer_root, key_fingerprint, seat_id, host, session_id, created_at) VALUES ('https://shelf.example', ?, 'berth', 'shelf', ?, 1)").run(`sha256:${'a'.repeat(64)}`, berth.id));
    const seat = await since(() => viaMcp(berth.token, 'node', 'knowledge_tree_get', q));
    ok('席位的登记只有那一席在用：照登记写，也不提醒报名字', seat.lines[0].name === 'synthetic-berth' && seat.back.id === crowd && !('i_am_hint' in seat.back), [seat.lines, seat.back]);
    ok('合用的登记没报名字，应答里提醒一句；报了的、起了名字的不提', JSON.stringify(r.back.map((x) => 'i_am_hint' in x)) === '[false,false,false,true,false,false]' && /i_am/.test(r.back[3].i_am_hint), r.back.map((x) => x.i_am_hint));

    const reader = await kt.session('synthetic-reader');
    await kt.onlyReads(reader.id);
    const posed = [
      await kt.tool(reader.token, 'knowledge_tree_write', { domain_id: A.id, term: '冒名', definition: '不该写进去。', ...why(), i_am: '管理员' }),
      await kt.tool(reader.token, 'knowledge_tree_get', { trail: {}, i_am: '管理员' }),
    ];
    ok('报成管理员，照样写不了、看不了流水', posed.map((x) => x.status).join() === '403,403', posed.map((x) => x.raw));
    const args = { domain_id: A.id, term: '频次上限', definition: '同一个人最多看几次。', ...why() };
    const w1 = await kt.tool(dsh.token, 'knowledge_tree_write', { ...args, i_am: '盘点席' }), w2 = await kt.tool(dsh.token, 'knowledge_tree_write', { ...args, i_am: '排班席' });
    ok('同一个请求号换了个名字重发，还是同一件', w1.status === 200 && w2.json?.replayed === true && w1.json.knowledge_id === w2.json.knowledge_id, [w1.raw, w2.raw]);
    capped = w1.json.knowledge_id;
    const wrote = (await trail('?limit=1000')).lines.filter((l) => l.act === 'write' && l.leaves[0] === capped);
    ok('写的也记着自己报的名字，重发的没有第二行', wrote.length === 1 && wrote[0].said === '盘点席' && wrote[0].registered === 'synthetic-shelf', wrote);
  });

  await section('四、一分钟里反复看同一处', async () => {
    const see = (s, id) => viaMcp(s.token, 'node', 'knowledge_tree_get', { knowledge_id: id });
    const first = await since(async () => { await see(named, bid); });
    const again = await since(async () => { await see(named, bid); await see(named, bid); });
    ok('又看了两遍：还是那一行，次数 3，只要新的也收得到', first.lines.length === 1 && again.lines.length === 1 && again.lines[0].id === first.lines[0].id && again.lines[0].times === 3
      && again.lines[0].at === first.lines[0].at && again.lines[0].last_at >= again.lines[0].at && again.lines[0].seq > first.lines[0].seq, [first.lines, again.lines]);
    const others = await since(async () => { await see(named, win); await see(dsh, bid); });
    ok('换了一片、换了一位，各起一行', others.lines.length === 2 && others.lines.every((l) => l.times === 1), others.lines);
    kt.inDb((db) => db.prepare('UPDATE knowledge_trail SET at = at - 61000 WHERE id = ?').run(first.lines[0].id));
    const later = await since(() => see(named, bid));
    ok('从第一次看起过了一分钟，另起一行', later.lines.length === 1 && later.lines[0].id !== first.lines[0].id && later.lines[0].times === 1, later.lines);
  });

  let live, gone;
  await section('五、写的各有一行，清空以后照树补得回来', async () => {
    const write = async (args) => { const r = await kt.tool(named.token, 'knowledge_tree_write', { ...why(), ...args }); assert.equal(r.status, 200, r.raw); return r.json; };
    const got = await since(async () => {
      const early = (await write({ domain_id: B.id, term: '压货天数', definition: '货压了几天。' })).knowledge_id;
      await write({ knowledge_id: early, version: 1, definition: '一批货在仓里压了几天。' });
      const fresh = (await write({ domain_id: A.id, term: '试投', definition: '先花一点钱看看。' })).knowledge_id;
      await write({ knowledge_id: fresh, version: 1, definition: '先花一小笔钱看效果。' });
      await write({ knowledge_id: fresh, version: 2, domain_id: B.id });
      await write({ domain_id: B.id, version: 1, name: '仓储说法' });
      const ask = (name, more) => kt.tool(named.token, 'knowledge_tree_propose_branch', { parent_id: A.id, name, meta_domain_id: 'meta-evidence', ...why(), ...more });
      const grown = (await ask('渠道方法', { initial_knowledge: [{ term: '站外引流', definition: '从别处带人进来。' }, { knowledge_id: crowd }] })).json.proposal_id;
      const no = (await ask('重复的枝', { initial_knowledge: [{ term: '占位', definition: '先占个位置。' }] })).json.proposal_id;
      const back = (await ask('提错的枝', { initial_knowledge: [{ term: '提错了', definition: '提的人自己撤回。' }] })).json.proposal_id;
      const yes = await kt.admin('POST', `/proposals/${grown}/approve`, { versions: { [crowd]: 1 } });
      assert.equal(yes.status, 200, yes.raw);
      assert.equal((await kt.admin('POST', `/proposals/${no}/reject`, { reason: '和已有的重了' })).status, 200);
      assert.equal((await kt.tool(named.token, 'knowledge_tree_propose_branch', { proposal_id: back, withdraw: true })).status, 200);
      assert.equal((await kt.admin('POST', `/knowledge/${fresh}/withdraw`, {})).status, 200);
      assert.equal((await kt.admin('POST', `/knowledge/${fresh}/restore`, {})).status, 200);
      assert.equal((await kt.admin('POST', `/knowledge/${fresh}/withdraw`, {})).status, 200);
      // 网页上：他补写一片、改两次，管理员退回一次；枝名退回；长一根枝，撤回、恢复、又撤回
      const done = (r) => { assert.ok(r.status === 200 || r.status === 201, r.raw); return r.json; };
      const page = done(await kt.member('POST', '/knowledge', { domain_id: B.id, term: '安全库存', definition: '最少留多少。' })).entry.id;
      done(await kt.member('PATCH', `/knowledge/${page}`, { version: 1, definition: '低于它就该补货。', why: '说得更准' }));
      const edit = done(await kt.member('PATCH', `/knowledge/${page}`, { version: 2, definition: '低于这个数就该补货。', why: '再顺一遍' })).revision.id;
      done(await kt.admin('POST', `/revisions/${edit}/revert`, {}));
      const [called] = done(await kt.member('GET', `/revisions?kind=domain&target_id=${B.id}`)).revisions;
      done(await kt.admin('POST', `/revisions/${called.id}/revert`, {}));
      const bare = await kt.branch('试试的枝', [['占一片', '先放一片。']]);
      for (const act of ['withdraw', 'restore', 'withdraw']) done(await kt.admin('POST', `/domains/${bare.id}/${act}`, {}));
      // 挪过去又退回来；一片没改过的撤回又恢复；刚写的一片，别人撤回
      await write({ knowledge_id: page, version: 4, domain_id: A.id });
      const [went] = done(await kt.member('GET', `/revisions?kind=knowledge&target_id=${page}`)).revisions;
      done(await kt.admin('POST', `/revisions/${went.id}/revert`, {}));
      for (const act of ['withdraw', 'restore']) done(await kt.admin('POST', `/knowledge/${capped}/${act}`, {}));
      const slip = (await write({ domain_id: B.id, term: '写岔的', definition: '写错了地方。' })).knowledge_id;
      done(await kt.admin('POST', `/knowledge/${slip}/withdraw`, {}));
      return { early, fresh, grown, no, back, yes: yes.json, page, bare, slip };
    });
    const { early, fresh, grown, no, back, yes, page, bare, slip } = got.back, C = yes.domain.id, born = yes.knowledge.find((k) => k.term === '站外引流').id;
    ok('写、改、挪、改名、提请三份、长枝（跟着写上的一片、迁来的一片）、没同意、自己撤回、撤回、恢复、又撤回；网页上写的、改的、退回的，撤回和恢复一根枝：一件一行', JSON.stringify(got.lines.map((l) => [l.act, l.leaves, l.branches, l.proposal ?? 0])) === JSON.stringify([
      ['write', [early], [B.id], 0], ['change', [early], [B.id], 0],
      ['write', [fresh], [A.id], 0], ['change', [fresh], [A.id], 0], ['move', [fresh], [A.id, B.id], 0], ['rename', [], [B.id], 0],
      ['propose', [crowd], [A.id], grown], ['propose', [], [A.id], no], ['propose', [], [A.id], back],
      ['move', [crowd], [A.id, C], 0], ['grow', [born], [C], grown], ['decline', [], [A.id], no], ['recall', [], [A.id], back],
      ['withdraw', [fresh], [B.id], 0], ['restore', [fresh], [B.id], 0], ['withdraw', [fresh], [B.id], 0],
      ['write', [page], [B.id], 0], ['change', [page], [B.id], 0], ['change', [page], [B.id], 0], ['change', [page], [B.id], 0], ['rename', [], [B.id], 0],
      ['grow', bare.ids, [bare.id], 0], ['withdraw', [], [bare.id], 0], ['restore', [], [bare.id], 0], ['withdraw', [], [bare.id], 0],
      ['move', [page], [B.id, A.id], 0], ['move', [page], [A.id, B.id], 0], ['withdraw', [capped], [A.id], 0], ['restore', [capped], [A.id], 0], ['write', [slip], [B.id], 0], ['withdraw', [slip], [B.id], 0],
    ]), got.lines.map((l) => [l.act, l.leaves, l.branches, l.proposal ?? 0]));
    ok('谁办的就写谁：长枝和没同意算管理员的，跟着提请迁来的那一片照树上的改动记录，算提请的那一位', JSON.stringify(got.lines.map((l) => l.name)) === JSON.stringify([...Array(10).fill('合成策划'), '管理员', '管理员', '合成策划', '管理员', '管理员', '管理员', ...Array(3).fill('Synthetic alpha'), ...Array(6).fill('管理员'),
      '合成策划', '管理员', '管理员', '管理员', '合成策划', '管理员']), got.lines.map((l) => l.name));

    const WROTE = "SELECT source, act, at, leaves, branches, total, proposal, by_id, by_name FROM knowledge_trail WHERE source IS NOT NULL ORDER BY source";
    live = kt.inDb((db) => db.prepare(WROTE).all());
    await kt.stop();
    kt = await openKnowledgeTree(join(OUT, 'main'));
    const before = kt.inDb((db) => db.prepare('SELECT COUNT(*) AS n FROM knowledge_trail').get().n);
    await trail();
    ok('各家客户端的名字还在，重启以后不再翻一遍审计', !/"event":"recalled"/.test(kt.log()));
    ok('重启以后照树对一遍：一行也不多', kt.inDb((db) => db.prepare('SELECT COUNT(*) AS n FROM knowledge_trail').get().n) === before && !/"event":"failed"/.test(kt.log()), before);
    await kt.stop();
    kt = await openKnowledgeTree(join(OUT, 'main'));
    kt.inDb((db) => db.exec('DELETE FROM knowledge_trail'));
    await trail();
    const filled = kt.inDb((db) => db.prepare(WROTE).all());
    // 恢复过又撤回的，树上只留着最后一次：前一次撤回和那次恢复补不出来
    const unkept = live.filter((a) => !filled.some((b) => b.source === a.source));
    ok('清空以后照树补：时间、哪几片、哪几根、谁，都和当场记的一样', filled.length === live.length - 6 && filled.every((b) => JSON.stringify(b) === JSON.stringify(live.find((a) => a.source === b.source))), [live.length, filled.length, filled.filter((b) => JSON.stringify(b) !== JSON.stringify(live.find((a) => a.source === b.source)))]);
    ok('补不出来的只有树上没留的那几次撤回和恢复', unkept.map((g) => g.act).sort().join() === 'restore,restore,restore,withdraw,withdraw,withdraw', unkept);
    gone = fresh;
    const all = (await trail('?since=1&limit=1000')).lines;
    ok('补的不知道是哪一家，空着，人写的照样写是人；照时间先后', all.length === filled.length && all.every((l, i) => l.harness === (l.name === 'Synthetic alpha' ? 'person' : '') && l.at >= (all[i - 1]?.at ?? 0)) && all.filter((l) => l.harness === 'person').length === 3, all);
    const { seq } = await trail('?limit=1'), two = [await trail('?since=1&limit=2')];
    while (two[two.length - 1].next) two.push(await trail(`?cursor=${two[two.length - 1].next}&limit=2`));
    ok('一页两行接着翻，翻完正好是全部，先后不乱', JSON.stringify(two.flatMap((p) => p.lines)) === JSON.stringify(all) && two.every((p, i) => p.more === (i < two.length - 1)), two.length);
    const fast = [await trail('?after=0&limit=3')];
    while (fast[fast.length - 1].more) fast.push(await trail(`?after=${fast[fast.length - 1].seq}&limit=3`));
    ok('照 seq 一段一段追，也正好是全部，追完停在最新', fast.flatMap((p) => p.lines).length === all.length && fast[fast.length - 1].seq === seq && (await trail(`?after=${seq}`)).lines.length === 0, [fast.length, seq]);
    const cut = all[4].at, part = (await trail(`?since=${cut}&until=${cut + 1}&limit=1000`)).lines;
    ok('按时间取一段：含头不含尾', part.length > 0 && part.every((l) => l.at === cut) && (await trail(`?since=1&until=${cut}&limit=1000`)).lines.every((l) => l.at < cut), part);
    ok('没写从几点起，就是最近一天', (kt.inDb((db) => db.prepare('UPDATE knowledge_trail SET at = at - ? WHERE id = ?').run(2 * DAY, all[0].id)), (await trail('?limit=1000')).lines.length) === all.length - 1);

    await kt.stop();
    const tree = new DatabaseSync(join(OUT, 'main', 'bench-stores', 'knowledge-tree.sqlite'));
    // 多出一笔对不上的新添，编号往回数就全错了一位；有一份是一百天前提的
    tree.prepare("INSERT INTO bs_writes (dataset, op, idem_key, body_sha256, row_count, actor, at, result) SELECT dataset, op, 'synthetic-odd', body_sha256, 1, actor, ?, result FROM bs_writes WHERE dataset = 'knowledge_entries' AND op = 'append' ORDER BY id DESC LIMIT 1").run(Date.now());
    tree.prepare('UPDATE ds_branch_proposals SET c_proposed_at = c_proposed_at - ? WHERE c_id = ?').run(100 * DAY, no);
    tree.close();
    kt = await openKnowledgeTree(join(OUT, 'main'));
    kt.inDb((db) => db.exec('DELETE FROM knowledge_trail'));
    // 新版刚换上就有人搜过，后来才有人来取：以前的这时候才补
    await kt.tool(named.token, 'knowledge_tree_search', { query: '安全库存' });
    const mixed = (await trail('?since=1&limit=1000')).lines;
    ok('先有人读过、后来才补上以前的：照时间排，不照记下的先后', mixed.length > 20 && mixed.every((l, i) => l.at >= (mixed[i - 1]?.at ?? 0)) && mixed[mixed.length - 1].act === 'search' && mixed.slice(0, -1).every((l) => l.id > mixed[mixed.length - 1].id && l.act !== 'search'), mixed.map((l) => [l.id, l.act, l.at]));
    const less = kt.inDb((db) => db.prepare(WROTE).all()), lost = filled.filter((a) => !less.some((b) => b.source === a.source)).map((a) => a.source);
    const [from, later] = [filled, less].map((rows) => JSON.parse(rows.find((r) => r.source === `domain:${A.id}`).leaves));
    ok('台库的写入记录对不上：改过的、恢复过的五片说不出几点写上的，不编；没改过的照样补得上时间。九十天以前提的那一份不补', JSON.stringify(lost.sort()) === JSON.stringify([`entry:${capped}`, `entry:${early}`, `entry:${fresh}`, `entry:${page}`, `proposal:${no}`].sort()) && from.includes(crowd) && JSON.stringify(later) === JSON.stringify(from.filter((id) => id !== crowd))
      && less.every((b) => b.source === `domain:${A.id}` || JSON.stringify(b) === JSON.stringify(filled.find((a) => a.source === b.source))) && /"event":"filled","added":\d+,"unknown":5\}/.test(kt.log()), [lost, from, later, kt.log().split('\n').filter((l) => l.includes('filled'))]);
  });

  await section('六、谁看得到', async () => {
    const boss = await kt.session('synthetic-curator'), staff = await kt.session('synthetic-clerk');
    kt.bind(boss.id, 'user:synthetic-curator', '合成馆长', 'admin');
    kt.bind(staff.id, 'user:synthetic-clerk', '合成文员', 'member');
    const see = async (who) => (await who('GET', '/trail')).status;
    ok('没登录 401、跨站 403、普通成员 403、管理员 200', [await see(kt.anonymous), await see(kt.crossSite), await see(kt.member), await see(kt.admin)].join() === '401,403,403,200');
    const ask = (s, more = {}) => kt.tool(s?.token, 'knowledge_tree_get', { trail: {}, ...more });
    const r = [await ask(dsh), await ask(staff), await ask(boss), await ask(undefined)];
    ok('没绑人的登记、绑了普通成员的登记看不了，绑了管理员的看得了，没令牌 401', r.map((x) => x.status).join() === '403,403,200,401' && r[2].json.scope === 'trail' && r[2].json.lines.length > 0, r.map((x) => x.raw.slice(0, 160)));
    ok('工具给的和网页口子给的是同一份', JSON.stringify(r[2].json.lines) === JSON.stringify((await trail()).lines));
    ok('报了名字的，照样看得了', (await ask(boss, { i_am: '馆长的助手' })).status === 200);
    const wrong = [await ask(boss, { domain_id: A.id }), await ask(boss, { trail: 'all' }), await ask(boss, { trail: { since: '2026-01-02T12:00:00' } }), await ask(boss, { trail: { limit: 201 } }), await ask(boss, { trail: { who: '盘点席' } })];
    ok('条件写错了 400，说得出哪里错', wrong.every((x) => x.status === 400 && x.code === 'knowledge_tree_trail_invalid') && /时区/.test(wrong[2].raw) && /1 到 200/.test(wrong[3].raw) && /不认识 who/.test(wrong[4].raw), wrong.map((x) => x.raw));
    ok('网页口子的条件写错了也是 400', [await kt.admin('GET', '/trail?since=yesterday'), await kt.admin('GET', '/trail?limit=1001'), await kt.admin('GET', '/trail?cursor=1')].every((x) => x.status === 400));
    const quiet = await since(async () => { await ask(boss); await ask(boss); });
    ok('看流水不算读树', quiet.lines.length === 0, quiet.lines);
    await kt.revoke(boss.id);
    ok('令牌收回以后 401', (await ask(boss)).status === 401);
  });

  await section('七、网页上点开一处', async () => {
    const r = await since(async () => [
      await kt.member('POST', '/trail', { domain_id: A.id }), await kt.member('POST', '/trail', { knowledge_id: win }), await kt.member('POST', '/trail', { found: [A.id, 99_999, 'x'] }),
      await kt.member('POST', '/trail', { found: [] }), await kt.member('POST', '/trail', { knowledge_id: 99_999 }), await kt.member('POST', '/trail', { knowledge_id: gone }),
    ]);
    const mine = A.ids.filter((id) => id !== crowd);
    ok('点开一根枝、一片叶子、搜到哪几根各一行：写他的名字，是人；树上没有的、撤回了的编号不算', r.back.every((x) => x.status === 200) && JSON.stringify(r.lines.map((l) => [l.harness, l.act, l.leaves.filter((id) => A.ids.includes(id)), l.branches, l.said])) === JSON.stringify([
      ['person', 'branch', mine, [A.id], ''], ['person', 'look', [win], [A.id], ''], ['person', 'search', [], [A.id], ''], ['person', 'search', [], [], ''], ['person', 'look', [], [], ''],
    ]) && r.lines.every((l) => l.name === 'Synthetic alpha') && r.lines[4].times === 2, r.lines);
    const no = await since(async () => [
      await kt.anonymous('POST', '/trail', { domain_id: A.id }), await kt.crossSite('POST', '/trail', { domain_id: A.id }),
      await kt.member('POST', '/trail', { q: '搜的字' }), await kt.member('POST', '/trail', {}), await kt.member('POST', '/trail', { domain_id: A.id, knowledge_id: win }), await kt.member('POST', '/trail', { domain_id: '1' }),
    ]);
    ok('没登录 401、跨站 403、带着搜的字来的和填错的 400，都不记', no.back.map((x) => x.status).join() === '401,403,400,400,400,400' && no.lines.length === 0, [no.back.map((x) => x.status), no.lines]);
  });

  await section('八、坏了不挡路，旧的自己清', async () => {
    const top = kt.inDb((db) => {
      const { n } = db.prepare('SELECT MAX(seq) AS n FROM knowledge_trail').get();
      db.prepare('DELETE FROM knowledge_trail WHERE source IS NULL').run();
      db.prepare('UPDATE knowledge_trail SET at = ?, last_at = ? WHERE source LIKE ?').run(Date.now() - 91 * DAY, Date.now() - 91 * DAY, 'proposal:%');
      // 早就连着的客户端：表是空的，审计里有它报名字的那一句
      db.exec('DELETE FROM mcp_clients');
      const call = db.prepare("INSERT INTO mcp_calls (at, session_name, method, tool, ok, error, duration_ms, args_sha256, client_info, transport_id) VALUES (?, 'synthetic-shelf', 'initialize', '', 1, '', 0, '', ?, ?)");
      const at = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 19).replace('T', ' ');
      call.run(at(DAY), '{"name":"dsh-mcp-client","version":"0.0.1"}', 'ua:node|2025-06-18');
      call.run(at(9 * DAY), '{"name":"codex-mcp-client","version":"1"}', 'ua:node|2025-06-18');
      return n;
    });
    await kt.stop();
    kt = await openKnowledgeTree(join(OUT, 'main'));
    for (let i = 0; i < 40 && !/"event":"recalled"/.test(kt.log()); i++) await new Promise((r) => setTimeout(r, 50));
    const r = await since(() => viaMcp(dsh.token, 'node', 'knowledge_tree_get', { knowledge_id: win }));
    ok('早就连着的客户端照最近七天的审计认得出是哪一家，更早的不算', r.lines.length === 1 && r.lines[0].harness === 'dsh', [r.lines, kt.log().split('\n').filter((l) => l.includes('mcp-clients'))]);
    const kept = kt.inDb((db) => db.prepare('SELECT COUNT(*) AS n, MAX(seq) AS top FROM knowledge_trail WHERE last_at < ?').get(Date.now() - 90 * DAY));
    ok('过了九十天的清掉了，编号接着往后排', kept.n === 0 && r.lines[0].seq > 0, [kept, top]);

    kt.inDb((db) => db.exec('DROP TABLE knowledge_trail; DROP TABLE mcp_clients'));
    ok('客户端的名字记不上，照样接得进来、看得了', Boolean((await hello(dsh.token, 'node', 'dsh-mcp-client'))?.serverInfo) && (await viaMcp(dsh.token, 'node', 'knowledge_tree_get', { knowledge_id: win })).id === win);
    const back = [await kt.tool(named.token, 'knowledge_tree_search', { query: '归因' }), await kt.tool(named.token, 'knowledge_tree_get', { knowledge_id: win }),
      await kt.tool(named.token, 'knowledge_tree_write', { domain_id: A.id, term: '照常写上', definition: '流水坏了也写得进。', ...why() }), await kt.member('POST', '/trail', { domain_id: A.id })];
    ok('流水的表没了：搜、看、写、网页上点开，照常', back.map((x) => x.status).join() === '200,200,200,200' && back[2].json.knowledge_id > 0, back.map((x) => x.raw.slice(0, 200)));
    ok('日志里说了一声，一小时里只说一次，不带词条', (kt.log().match(/"source":"knowledge-trail","event":"failed"/g) ?? []).length === 1 && !kt.log().includes('照常写上'), kt.log().split('\n').filter((l) => l.includes('knowledge-trail')));
  });

  const unit = await alone(fileURLToPath(import.meta.url), '--unit', join(OUT, 'unit'));
  ok('认哪一家、自己报的名字、看的条件；补录没成下次再补，全过了期也留一行，编号太多只写两百个', unit.rc === 0 && unit.out.includes('UNIT_OK'), unit.out.slice(-700));
} finally {
  await kt.stop();
  rmSync(OUT, { recursive: true, force: true });
}
process.exit(finish());
