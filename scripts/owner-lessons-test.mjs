#!/usr/bin/env node
// ci-suite: identity
/**
 * 从属主的选择里总结经验（services/owner-lessons.ts、owner-lesson-mcp-tools.ts、routes/owner-lessons.ts）：全链路和对抗组。
 * 选择都走真的答题那条路造出来，不直接写库；全是合成数据。
 *   一、谁能用：四个工具只有登录着的属主本人给得出去、批得了；没给的、没登记的、收回了的、给的人不再是属主的，都用不了。
 *   二、读他的选择：从旧到新、一页页接得上、不重不漏；看不出取舍的写明为什么；密钥遮住。
 *   三、写一条：出处要两件不同的事、都看得出取舍、凭的那一句是他说的；智能体自己报的档位不收。
 *   四、能不能照做：碰到要他本人点的，只把推荐排到前面；绕着写、认不出来的，那一句例外也一直带着。
 *   五、判：两件别的事一致转正式，一次不一样就停用；停用了不会活过来，要再写只能写窄的；两周没碰上收起来，碰上了自己回来。
 *   六、查：给别的智能体的只有正式的、试用的；停用的写明是哪一次推翻的，只给写经验的看。
 *   七、页面：只给属主本人；删掉、放回来；删过的那一类换个写法也不能再写。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = { viewer: SESSIONS.admin }, STAFF = { viewer: SESSIONS.alpha }, OTHER = { viewer: SESSIONS.beta };
const TOOLS = ['owner_choice_list', 'owner_lesson_list', 'owner_lesson_write', 'owner_lesson_judge'];
const ALPHA_TALK = 'session-11223344-5566-7788-9900-aabbccddee01', BETA_TALK = 'session-11223344-5566-7788-9900-aabbccddee02';
const DAY = 86_400_000;

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`); } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e?.stack ?? e}`); }
}

const one = fakeDshNode('one', [['session.list', 'session.read', 'session.prompt', 'session.stop'], ['session.owner-voice']], {
  '/__dsh_a2a/user/sessions': ({ node }) => [200, { sessions: node.list ?? [] }],
  '/__dsh_a2a/user/session/prompt': ({ body }) => [200, { ok: true, id: body.id, ...(body.speaker ? { speaker: body.speaker } : {}), delivered: 'steered', request_id: body.request_id }],
  '/__dsh_a2a/user/session/answer': ({ body }) => [200, { ok: true, id: body.id, key: body.key, taken: true, speaker: body.speaker, request_id: body.request_id }],
});
one.version = '0.8.44';
one.server.listen(0, '127.0.0.1');
await once(one.server, 'listening');

const market = nodeMarket('owner-lessons', () => [['peer_01', 'http://127.0.0.1:' + one.server.address().port, 'active', one]]);
const srv = await startWithEnvironmentRetry(() => market.start('main', 'on', { MCP_GATEWAY: 'on', WM_LESSON_RED_WORDS: '合成账本, 合成总账' }), { label: 'owner-lessons-test' });

try {
  for (const use of ['sessions', 'voice']) {
    const started = await srv.call('POST', '/api/node-sessions/pair', { ...OWNER, body: { action: 'start', node: 'peer_01', use } });
    assert.equal((await srv.call('POST', '/api/node-sessions/pair', { ...OWNER, body: { action: 'poll', node: 'peer_01', use, handle: started.json.handle } })).json.state, 'approved');
  }

  // ---- 造智能体、造选择 ----
  const byAdmin = { headers: { ...LOCAL, 'x-admin-token': ADMIN } };
  const agent = async (name, shown) => {
    const made = await srv.call('POST', '/api/mcp/sessions', { ...byAdmin, body: { name, responsibility: 'system', display_name: shown } });
    assert.equal(made.status, 201, made.text);
    const { id, token } = made.json, call = (tool, args = {}) => srv.call('POST', '/api/mcp-rest/tools/' + tool, { body: args, headers: { origin: null, 'sec-fetch-site': null, authorization: 'Bearer ' + token } });
    return { id, token, call, give: (grants, who = OWNER) => srv.call('PUT', `/api/mcp/sessions/${id}/grants`, { ...who, body: { grants } }) };
  };
  /** 要成的一次调用 */
  const ok = async (who, tool, args) => { const r = await who.call(tool, args); assert.equal(r.status, 200, r.text); return r.json; };
  /** 要被拒的一次调用：状态码、代号都对 */
  const no = async (who, tool, args, status, code) => { const r = await who.call(tool, args); assert.deepEqual([r.status, r.json.code], [status, code], r.text); return r.json.error; };

  let asked = 0;
  /** 他答一次：一次几道题。q 是题目，options 是 [选项, 说明]，头一个带推荐的写 rec；pick 选第几项，wrote 是他自己写的，都没有是跳过。回这几次选择的编号 */
  const choose = async (list, talk = ALPHA_TALK) => {
    const key = `q-${++asked}`, label = (x, i) => x.options[i][0] + (x.rec === i ? ' (Recommended)' : '');
    one.list = [{ id: talk, name: talk === ALPHA_TALK ? '合成排班会话' : '合成巡检会话', harness: 'dsh', state: 'stopped', why: 'dialog', can: ['read', 'say', 'stop'], waiting: [{ what: '选一个', key, since: Date.now() - 1000,
      questions: list.map((x, n) => ({ id: `q${n}`, question: x.q, options: x.options.map((o, i) => ({ label: label(x, i), ...(o[1] ? { description: o[1] } : {}) })) })) }] }];
    assert.equal((await srv.call('GET', '/api/node-sessions?node=peer_01', OWNER)).status, 200);
    const r = await srv.call('POST', '/api/node-sessions/permits', { ...OWNER, body: { node: 'peer_01', session: talk, key, request_id: 'answer-' + key, own: true, time_zone: 'Asia/Shanghai', answers: list.map((x, n) => ({ id: `q${n}`, selected: x.pick === undefined ? [] : [label(x, x.pick)], ...(x.wrote ? { custom: x.wrote } : {}) })) } });
    assert.equal(r.status, 200, r.text);
    const rows = srv.db.prepare('SELECT id, question, session FROM owner_choices ORDER BY created_at DESC, id').all();
    return list.map((x) => rows.find((c) => c.question === x.q && c.session === talk).id);
  };
  const either = [['等你定'], ['自己定', '做完一起报给你']];
  /** 一道他没照推荐选的题 */
  const against = (q, options = either) => ({ q, options, rec: 0, pick: 1 });
  const src = (choice, matter, quote = '自己定') => ({ choice, matter, quote });

  const writer = await agent('synthetic-summary', '合成总结员'), reader = await agent('synthetic-reader', '合成查阅员'), nobody = await agent('synthetic-plain', '合成普通席');

  console.log('一、谁能用');
  await check('读他的选择、写他的经验的四个：管理口令、别的管理员给不出去；登录着的属主本人给得出去；别的工具照旧', async () => {
    for (const tool of TOOLS) {
      const r = await writer.give([tool], byAdmin);
      assert.deepEqual([r.status, r.json.error, r.json.tools], [403, 'owner_gives_session_tools', [tool]], r.text);
      assert.equal((await writer.give([tool], STAFF)).status, 403, '普通员工');
    }
    assert.equal((await writer.give(['use_url'], byAdmin)).status, 200);
    assert.equal((await writer.give(TOOLS)).status, 200);
    assert.equal((await reader.give(['owner_lesson_list'])).status, 200);
  });
  await check('没给的用不了：没带令牌 401，没给过的 403，只给了「查经验」的读不到选择、写不了、判不了', async () => {
    for (const tool of TOOLS) {
      assert.equal((await srv.call('POST', '/api/mcp-rest/tools/' + tool, { body: {}, headers: { origin: null, 'sec-fetch-site': null } })).status, 401, tool);
      assert.equal((await nobody.call(tool)).status, 403, tool);
      assert.equal((await reader.call(tool)).status, tool === 'owner_lesson_list' ? 200 : 403, tool);
    }
  });
  await check('智能体自己申请的，管理口令批不了，属主本人批了就能用', async () => {
    const asks = await agent('synthetic-asker', '合成申请席');
    assert.equal((await asks.call('access_request', { tools: ['owner_lesson_list'], reason: '合成：动手前查一查' })).status, 200);
    const { id } = srv.db.prepare('SELECT id FROM mcp_access_requests WHERE session_id = ?').get(asks.id), at = `/api/mcp/access-requests/${id}/approve`;
    const refused = await srv.call('POST', at, { ...byAdmin, body: {} });
    assert.deepEqual([refused.status, refused.json.code], [403, 'owner_gives_session_tools'], refused.text);
    assert.equal((await srv.call('POST', at, { ...OWNER, body: {} })).status, 200);
    assert.deepEqual((await ok(asks, 'owner_lesson_list')).lessons, []);
  });

  console.log('二、读他的选择');
  const SECRET = 'sk-synthetic1234567890abcdef1234';
  // 一次答完的四道，时刻一样：翻页接得上全靠编号
  const [width, header, followed, skipped] = await choose([
    against('巡检表的列宽听谁的？'),
    { q: '点检表的表头怎么写？', options: either, rec: 0, wrote: `这种你们自己定，别停下来问我。备注 ${SECRET}` },
    { q: '排班表先出哪一版？', options: [['先出草稿'], ['等数齐了再出']], rec: 0, pick: 0 },
    { q: '润滑表要不要加颜色？', options: either, rec: 0 },
  ]);
  const put = await writer.call('session_draft_put', { node: 'peer_01', session: ALPHA_TALK, title: '合成待定：旧表留不留', advice: '先留着', answers: [{ label: '留着' }, { label: '不留' }] });
  assert.equal(put.status, 200, put.text);
  assert.equal((await srv.call('POST', '/api/node-sessions/drafts', { ...OWNER, body: { id: put.json.id, action: 'drop' } })).status, 200);
  const dropped = srv.db.prepare("SELECT id FROM owner_choices WHERE choice_action = 'drop'").get().id;

  await check('从旧到新；没照推荐选的、自己写的算数，点了推荐的、跳过的、点了不用的不算，各写明为什么；密钥遮住', async () => {
    const got = await ok(writer, 'owner_choice_list'), by = new Map(got.choices.map((c) => [c.id, c]));
    assert.deepEqual([got.choices.length, got.more, got.choices.at(-1).id], [5, false, dropped]);
    assert.deepEqual([width, header, followed, skipped, dropped].map((id) => by.get(id).counts), [true, true, false, false, false]);
    assert.deepEqual([width, header].map((id) => by.get(id).why_not), [undefined, undefined]);
    assert.match(by.get(followed).why_not, /推荐那一项/); assert.match(by.get(skipped).why_not, /跳过/); assert.match(by.get(dropped).why_not, /不用/);
    assert.deepEqual([by.get(width).selected, by.get(width).recommended, by.get(width).session, by.get(width).session_name], [['自己定'], '等你定', ALPHA_TALK, '合成排班会话']);
    assert.ok(by.get(header).wrote.includes('［遮住了］') && !JSON.stringify(got).includes(SECRET), by.get(header).wrote);
  });
  await check('一页页接着读：不重不漏，次序和一次读全一样；读到头 more 是 false，再有新的从 next 接着读', async () => {
    const whole = (await ok(writer, 'owner_choice_list')).choices.map((c) => c.id), seen = [];
    let page = await ok(writer, 'owner_choice_list', { limit: 1 });
    for (let i = 0; i < 9; i++) { seen.push(...page.choices.map((c) => c.id)); if (!page.more) break; page = await ok(writer, 'owner_choice_list', { limit: 1, after: page.next }); }
    assert.deepEqual(seen, whole);
    const end = await ok(writer, 'owner_choice_list', { after: page.next });
    assert.deepEqual([end.choices, end.next, end.more], [[], page.next, false]);
    const [later] = await choose([against('点检排班放哪张表？')]), more = await ok(writer, 'owner_choice_list', { after: end.next });
    assert.deepEqual(more.choices.map((c) => c.id), [later]);
    for (const args of [{ after: '昨天' }, { limit: 0 }, { limit: 101 }, { limit: '3' }, { from: 1 }]) await no(writer, 'owner_choice_list', args, 400, 'owner_lesson_invalid');
  });
  await check('一次装不下的少给几条，写着还有，接着读一条不漏', async () => {
    const long = '合成说明'.repeat(900), ids = await choose(Array.from({ length: 12 }, (_, i) => ({ q: `合成长答第 ${i + 1} 道`, options: either, rec: 0, wrote: `第 ${i + 1} 道：${long}` })));
    const seen = []; let page = { next: undefined, more: true }, pages = 0;
    while (page.more && pages++ < 20) { page = await ok(writer, 'owner_choice_list', { limit: 100, ...(page.next ? { after: page.next } : {}) }); assert.ok(page.choices.length > 0 && JSON.stringify(page).length < 60_000); seen.push(...page.choices.map((c) => c.id)); }
    assert.ok(pages > 1, `要分几页，实际 ${pages} 页`);
    assert.deepEqual([seen.length, new Set(seen).size, ids.every((id) => seen.includes(id))], [18, 18, true]);
  });

  console.log('三、写一条');
  /** 一条合成的经验：同类三样照 kind 换，别的照 over 换 */
  const lesson = (sources, over = {}) => ({ applies: '内部表格的写法、排版拿不准时', advice: '自己定一种，做完一起报', action: '推进', touches: '内部草稿和表', tradeoff: '逐项问他还是自己往下做', sources, ...over });
  const two = [src(width, '巡检表排版'), src(header, '点检表表头', '自己定，别停下来问我')];
  await check('出处不够格的不收：点了推荐的、跳过的、点了不用的、查不到的、同一次写两遍、只有一次', async () => {
    const bad = (id) => writer.call('owner_lesson_write', lesson([two[0], src(id, '别的事', '先出草稿')]));
    for (const [id, why] of [[followed, /推荐那一项/]]) { const r = await bad(id); assert.deepEqual([r.status, r.json.code], [409, 'owner_lesson_unfit'], r.text); assert.match(r.json.error, why); }
    // 跳过的、点了不用的，没有一句是他说的：先卡在「凭哪一句」
    for (const id of [skipped, dropped]) await no(writer, 'owner_lesson_write', lesson([two[0], src(id, '别的事', '先出草稿')]), 409, 'owner_lesson_quote');
    await no(writer, 'owner_lesson_write', lesson([two[0], src('ch_' + '0'.repeat(24), '别的事')]), 404, 'owner_choice_not_found');
    await no(writer, 'owner_lesson_write', lesson([two[0], { ...two[0], matter: '换个名字' }]), 400, 'owner_lesson_invalid');
    await no(writer, 'owner_lesson_write', lesson([two[0]]), 400, 'owner_lesson_invalid');
  });
  await check('凭的那一句要是他说的：题目里的、没选的那一项、编出来的、只抄一个字的都不收；选的那一项的说明算', async () => {
    for (const quote of ['巡检表的列宽听谁的？', '等你定', '以后都自己定', '定']) await no(writer, 'owner_lesson_write', lesson([src(width, '巡检表排版', quote), two[1]]), 409, 'owner_lesson_quote');
    const [shown] = await choose([against('看板的表头听谁的？', [['等你定', '这一栏要给外面看'], ['自己定', '做完一起报给你']])]);
    await no(writer, 'owner_lesson_write', lesson([src(shown, '看板表头', '这一栏要给外面看'), two[1]]), 409, 'owner_lesson_quote');
    assert.equal((await no(writer, 'owner_lesson_write', lesson([src(width, '同一件事', '做完一起 报给你'), src(header, '同一件事', '别停下来问我')]), 409, 'owner_lesson_one_matter')).includes('同一件事'), true);
  });
  await check('同一件事只算一次：写成同一件的、同一句话转去两个会话问的、几次之间串得起来的，都凑不成两件', async () => {
    const [a] = await choose([against('备件清单缺一列，补不补？')]), [b] = await choose([against('备件清单缺一列, 补不补')], BETA_TALK), [c] = await choose([against('备件清单要不要另存一份？')]);
    await no(writer, 'owner_lesson_write', lesson([src(a, '备件清单缺列'), src(c, ' 备件清单，缺列。')]), 409, 'owner_lesson_one_matter');
    await no(writer, 'owner_lesson_write', lesson([src(a, '这边的清单'), src(b, '那边的清单')]), 409, 'owner_lesson_one_matter');
    await no(writer, 'owner_lesson_write', lesson([src(a, '这边的清单'), src(c, '存一份'), src(b, '存一份')]), 409, 'owner_lesson_one_matter');
  });
  await check('智能体自己报的档位、次数、谁写的、是谁的都不收；动作、碰什么只收固定几种；取舍要写成「A 还是 B」；看不见的字符不收', async () => {
    for (const extra of [{ stage: '正式' }, { agreed: 2 }, { author: '属主本人' }, { principal: 'user:beta' }, { use_as: 'do' }]) assert.match(await no(writer, 'owner_lesson_write', lesson(two, extra), 400, 'owner_lesson_invalid'), new RegExp(Object.keys(extra)[0]));
    await no(writer, 'owner_lesson_write', lesson([{ ...two[0], role: 'same' }, two[1]]), 400, 'owner_lesson_invalid');
    for (const over of [{ action: '随便' }, { touches: '别的' }, { tradeoff: '自己往下做' }, { tradeoff: '自己往下做还是' }, { sources: '两次' }, { sources: [1, 2] }]) await no(writer, 'owner_lesson_write', lesson(two, over), 400, 'owner_lesson_invalid');
    for (const over of [{ applies: ' ' }, { advice: '长'.repeat(201) }, { applies: 7 }]) await no(writer, 'owner_lesson_write', lesson(two, over), 400, 'owner_lesson_words_invalid');
    await no(writer, 'owner_lesson_write', lesson(two, { advice: '自己\u200b定' }), 400, 'owner_lesson_words_hidden');
    assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM owner_lessons').get().n, 0, '前面拒掉的一条都没写进去');
  });
  let first;
  await check('两件不同的事、都看得出取舍：写成一条，从试用开始，当参考；写的是谁照令牌认', async () => {
    const got = await ok(writer, 'owner_lesson_write', lesson(two));
    first = got.lesson.id;
    assert.match(first, /^ls_[0-9a-f]{24}$/);
    assert.deepEqual([got.lesson.stage, got.lesson.how, got.lesson.agreed, got.why_rank], ['试用', '当参考。他当下说的话优先于这条。', 0, undefined]);
    assert.equal(srv.db.prepare('SELECT author FROM owner_lessons WHERE id = ?').get(first).author, '合成总结员');
    assert.deepEqual((await ok(writer, 'owner_choice_list', { limit: 5 })).choices.filter((c) => c.lessons).map((c) => [c.id, c.lessons]).sort(), [width, header].map((id) => [id, [{ id: first, as: 'source' }]]).sort());
    // 同一类、同一种情况的只留一条；同一类、换一种情况的可以再写
    assert.match(await no(writer, 'owner_lesson_write', lesson(two, { applies: '内部表格的写法，排版拿不准时。', advice: '换个说法', tradeoff: '自己往下做，还是逐项问他' }), 409, 'owner_lesson_exists'), new RegExp(first));
  });
  await check('写进去的话里夹着密钥的，存的、回的都是遮住的', async () => {
    const got = await ok(writer, 'owner_lesson_write', lesson([{ ...two[0], matter: `列宽 ${SECRET}` }, two[1]], { applies: `那一格要填 ${SECRET} 时`, advice: `照旧填 ${SECRET}`, tradeoff: `填 ${SECRET} 还是空着` }));
    const kept = ['owner_lessons', 'owner_lesson_links'].map((t) => srv.db.prepare(`SELECT * FROM ${t}`).all());
    assert.ok(got.lesson.advice.includes('［遮住了］') && !JSON.stringify([got, kept]).includes(SECRET), got.lesson.advice);
  });

  console.log('四、能不能照做');
  const reds = {};
  await check('选了要他本人点的六种，或者字面上碰到的，只把推荐排到前面，写明为什么；部署方自己加的词也认；来源里他写到的也算', async () => {
    for (const touches of ['写业务系统', '对外发送', '花钱', '删了找不回', '给新权限', '登录和谁能看']) {
      const got = await ok(writer, 'owner_lesson_write', lesson(two, { touches }));
      assert.deepEqual([got.lesson.how, got.why_rank], ['当参考，只把推荐排到前面，仍由他本人点。他当下说的话优先于这条。', `碰的是「${touches}」`]);
      reds[touches] = got.lesson.id;
    }
    const kinds = [{ advice: '自己定好就付款' }, { applies: '要不要发给客户的时候' }, { tradeoff: '先删除还是先留着' }, { advice: '直接记进合成账本' }];
    for (const [i, over] of kinds.entries()) { const got = await ok(writer, 'owner_lesson_write', lesson(two, { tradeoff: `合成甲${i} 还是 合成乙${i}`, ...over })); assert.match(got.lesson.how, /^当参考，只把推荐排到前面/); assert.match(got.why_rank, /付款|发给客户|删除|合成账本/); }
    const [paid] = await choose([{ q: '合成票据怎么走？', options: either, rec: 0, wrote: '走完核对就打款，这一步你们自己定' }]);
    assert.match((await ok(writer, 'owner_lesson_write', lesson([two[0], src(paid, '合成票据', '你们自己定')], { tradeoff: '走流程还是先问' }))).why_rank, /打款/);
  });

  console.log('五、判');
  await check('写成以前的、出处自己、没有的都不能拿来判；点了推荐的、跳过的不能判一致；判哪种只有两种', async () => {
    const judge = (choice, over = {}) => ({ lesson: first, choice, verdict: 'same', matter: '别的事', quote: '自己定', ...over });
    await no(writer, 'owner_lesson_judge', judge(width), 409, 'owner_lesson_source');
    const [early] = srv.db.prepare("SELECT id FROM owner_choices WHERE question = '点检排班放哪张表？'").all().map((r) => r.id);
    await no(writer, 'owner_lesson_judge', judge(early), 409, 'owner_lesson_early');
    await no(writer, 'owner_lesson_judge', judge('ch_' + '1'.repeat(24)), 404, 'owner_choice_not_found');
    const [followedLater, skippedLater] = await choose([{ q: '周报排版听谁的？', options: [['自己定'], ['等你定']], rec: 0, pick: 0 }, { q: '月报排版听谁的？', options: either, rec: 0 }]);
    await no(writer, 'owner_lesson_judge', judge(followedLater), 409, 'owner_lesson_unfit');
    await no(writer, 'owner_lesson_judge', judge(skippedLater), 409, 'owner_lesson_quote');
    for (const over of [{ verdict: '一致' }, { verdict: undefined }, { stage: '正式' }]) await no(writer, 'owner_lesson_judge', judge(followedLater, over), 400, 'owner_lesson_invalid');
    await no(writer, 'owner_lesson_judge', judge(followedLater, { lesson: 'ls_' + '0'.repeat(24) }), 404, 'owner_lesson_not_found');
    assert.equal((await ok(reader, 'owner_lesson_list', { action: '推进', touches: '内部草稿和表' })).lessons.find((x) => x.id === first).agreed, 0);
  });
  await check('同一件事、同一次只算一次；两件别的事一致就转正式，给出去的那一句换成「照做」，例外一直带着', async () => {
    const [again, a1, a2] = await choose([against('巡检表的边框听谁的？'), against('夜班表的字号听谁的？'), against('夜班表的行高听谁的？')]);
    const say = (choice, matter, verdict = 'same') => ok(writer, 'owner_lesson_judge', { lesson: first, choice, verdict, matter, quote: '自己定' });
    let got = await say(again, '巡检表排版'); assert.deepEqual([got.counted, got.lesson.stage, got.lesson.agreed], [false, '试用', 0], '和出处是同一件事');
    got = await say(a1, '夜班表排版'); assert.deepEqual([got.counted, got.lesson.stage, got.lesson.agreed], [true, '试用', 1]);
    got = await say(a1, '换个名字'); assert.deepEqual([got.again, got.counted, got.lesson.agreed], [true, undefined, 1], '同一次再判一遍');
    await no(writer, 'owner_lesson_judge', { lesson: first, choice: a1, verdict: 'different', matter: '夜班表排版', quote: '自己定' }, 409, 'owner_lesson_judged');
    got = await say(a2, '夜班表排版'); assert.deepEqual([got.counted, got.lesson.stage, got.lesson.agreed], [false, '试用', 1], '同一件事的第二次');
    const [b1] = await choose([against('夜班表的字号听谁的')], BETA_TALK);
    got = await say(b1, '另一处的夜班表'); assert.deepEqual([got.counted, got.lesson.stage], [false, '试用'], '同一句话转去别的会话问');
    const [a3] = await choose([against('点检卡的配色听谁的？')]);
    got = await say(a3, '点检卡配色'); assert.deepEqual([got.counted, got.lesson.stage, got.lesson.agreed, got.lesson.how], [true, '正式', 2, '照做，写系统、外发、花钱、删除、授权除外。他当下说的话优先于这条。']);
    const since = () => srv.db.prepare('SELECT formal_at FROM owner_lessons WHERE id = ?').get(first).formal_at, formal = since(), [a4] = await choose([against('领料单的格式听谁的？')]);
    got = await say(a4, '领料单'); assert.deepEqual([got.counted, got.lesson.agreed, since()], [true, 3, formal], '再一致一次：几时转的正式不变');
  });
  await check('红线绕着写、服务端认不出来的：转成正式以后给出去的还带着那句例外；碰到登录的转了正式也只把推荐排到前面', async () => {
    const around = (await ok(writer, 'owner_lesson_write', lesson(two, { action: '处置', touches: '自己的系统', applies: '到货单核对完以后', advice: '把货单录进那套系统', tradeoff: '等人录还是顺手录了' }))).lesson.id, red = reds['登录和谁能看'];
    for (const [q, matter] of [['合成甲单录不录？', '甲单'], ['合成乙单录不录？', '乙单']]) { const [c] = await choose([against(q)]); for (const id of [around, red]) await ok(writer, 'owner_lesson_judge', { lesson: id, choice: c, verdict: 'same', matter, quote: '自己定' }); }
    const by = new Map((await ok(reader, 'owner_lesson_list')).lessons.map((x) => [x.id, x]));
    assert.deepEqual([by.get(around).stage, by.get(around).how], ['正式', '照做，写系统、外发、花钱、删除、授权除外。他当下说的话优先于这条。']);
    assert.deepEqual([by.get(red).stage, by.get(red).how], ['正式', '只把推荐排到前面，仍由他本人点。他当下说的话优先于这条。']);
    assert.ok([...by.values()].every((x) => x.how.endsWith('他当下说的话优先于这条。') && (!x.how.startsWith('照做') || x.how.includes('除外'))));
  });
  let over, overBy;
  await check('有一次不一样就停用，正式的也一样：他点了推荐、推荐和经验相反的也算；应答写着是哪一次、那一次什么情况；停用了再判不会活过来', async () => {
    const [c] = await choose([{ q: '对客户看的表听谁的？', options: [['等你定', '这张外面的人要看'], ['自己定']], rec: 0, pick: 0 }]);
    overBy = c;
    const got = await ok(writer, 'owner_lesson_judge', { lesson: first, choice: c, verdict: 'different', matter: '外面看的表', quote: '等你定' });
    assert.deepEqual([got.lesson.stage, got.lesson.how, got.counted], ['停用', undefined, undefined]);
    over = got.lesson.overturned;
    assert.deepEqual([over.choice, over.question, over.selected, over.matter, over.quote], [c, '对客户看的表听谁的？', ['等你定'], '外面看的表', '等你定']);
    const [next, more] = await choose([against('巡检卡的字体听谁的？'), against('巡检牌的字体听谁的？')]);
    for (const [choice, verdict] of [[next, 'same'], [more, 'same'], [more, 'different']]) await no(writer, 'owner_lesson_judge', { lesson: first, choice, verdict, matter: '又一件', quote: '自己定' }, 409, 'owner_lesson_stopped');
    assert.equal((await ok(writer, 'owner_lesson_list', { view: 'write' })).lessons.find((x) => x.id === first).stage, '停用');
  });
  let narrow;
  await check('停用过的那一类：照原样、换个写法都不收，要写明从哪条改窄、情况也要不一样；写成了从试用开始，原来那条不动', async () => {
    const wide = { applies: '只有自己人看的内部表格，写法、排版拿不准时' };
    await no(writer, 'owner_lesson_write', lesson(two), 409, 'owner_lesson_stopped');
    assert.match(await no(writer, 'owner_lesson_write', lesson(two, wide), 409, 'owner_lesson_stopped'), new RegExp(first));
    await no(writer, 'owner_lesson_write', lesson(two, { narrower_of: first, applies: '内部表格的写法， 排版拿不准时' }), 409, 'owner_lesson_stopped');
    await no(writer, 'owner_lesson_write', lesson(two, { ...wide, narrower_of: reds['花钱'] }), 404, 'owner_lesson_not_found');
    const got = await ok(writer, 'owner_lesson_write', lesson(two, { ...wide, narrower_of: first }));
    narrow = got.lesson.id;
    assert.deepEqual([got.lesson.stage, got.lesson.agreed], ['试用', 0]);
    assert.equal(srv.db.prepare('SELECT stopped_by FROM owner_lessons WHERE id = ?').get(first).stopped_by, overBy);
    // 拿别的类里停用的那条来改窄，不算
    const [c] = await choose([against('合成周报发不发？')]);
    await ok(writer, 'owner_lesson_judge', { lesson: reds['对外发送'], choice: c, verdict: 'different', matter: '合成周报', quote: '自己定' });
    await no(writer, 'owner_lesson_write', lesson(two, { applies: '又一种情况', narrower_of: reds['对外发送'] }), 409, 'owner_lesson_stopped');
  });
  await check('试用的两周没碰上就收起来，别的智能体查不到；再判一次一致，自己回到试用；正式的放多久都在', async () => {
    const formal = (await ok(reader, 'owner_lesson_list')).lessons.filter((x) => x.stage === '正式').map((x) => x.id);
    const age = (id, days) => srv.db.prepare('UPDATE owner_lessons SET created_at = created_at - ?, formal_at = formal_at - ? WHERE id = ?').run(days * DAY, days * DAY, id);
    const stage = async (id) => [(await ok(reader, 'owner_lesson_list')).lessons.some((x) => x.id === id), (await ok(writer, 'owner_lesson_list', { view: 'write' })).lessons.find((x) => x.id === id).stage];
    age(narrow, 13); assert.deepEqual(await stage(narrow), [true, '试用']);
    age(narrow, 2); assert.deepEqual(await stage(narrow), [false, '收起来了']);
    const [c] = await choose([against('自己看的草表听谁的？')]);
    assert.equal((await ok(writer, 'owner_lesson_judge', { lesson: narrow, choice: c, verdict: 'same', matter: '草表', quote: '自己定' })).lesson.stage, '试用');
    assert.deepEqual(await stage(narrow), [true, '试用']);
    assert.equal(formal.length, 2); age(formal[0], 60); assert.deepEqual(await stage(formal[0]), [true, '正式']);
  });

  console.log('六、查');
  await check('照着用的只看得到正式的、试用的，正式的在前；停用的、收起来的、删掉的，和是哪一次推翻的，只给写经验的看', async () => {
    const use = await ok(reader, 'owner_lesson_list'), all = await ok(writer, 'owner_lesson_list', { view: 'write' });
    assert.deepEqual([...new Set(use.lessons.map((x) => x.stage))], ['正式', '试用']);
    assert.ok(!use.lessons.some((x) => x.id === first || x.overturned || x.matters) && use.removed === undefined && use.counts === undefined);
    assert.deepEqual([all.lessons.find((x) => x.id === first).overturned.choice, all.lessons.find((x) => x.id === narrow).narrower_of, all.removed], [overBy, first, []]);
    await no(reader, 'owner_lesson_list', { view: 'write' }, 403, 'owner_lesson_view');
    assert.deepEqual((await ok(reader, 'owner_lesson_list', { action: '处置' })).lessons.map((x) => x.action), ['处置']);
    assert.deepEqual((await ok(reader, 'owner_lesson_list', { touches: '花钱' })).lessons.map((x) => x.id), [reds['花钱']]);
    for (const args of [{ action: '随便' }, { view: '全部' }, { since: '昨天' }, { since: '2026-01-02' }, { principal: 'user:beta' }]) await no(reader, 'owner_lesson_list', args, 400, 'owner_lesson_invalid');
  });
  await check('一段时间里新写、转正式、停用各几条：只数这一刻以后的', async () => {
    const { n } = srv.db.prepare('SELECT COUNT(*) n FROM owner_lessons').get(), tomorrow = new Date(Date.now() + DAY).toISOString();
    // 前面把两条的时刻往前挪过（改窄的那条 15 天、一条正式的 60 天）
    assert.deepEqual((await ok(reader, 'owner_lesson_list', { since: new Date(Date.now() - DAY).toISOString() })).counts, { written: n - 2, formal: 2, stopped: 2 });
    assert.deepEqual((await ok(reader, 'owner_lesson_list', { since: tomorrow })).counts, { written: 0, formal: 0, stopped: 0 });
  });
  await check('在用的满 200 条就不再收，先让它并；停用的不占位子', async () => {
    const add = srv.db.prepare("INSERT INTO owner_lessons (id, principal, applies, advice, action, touches, tradeoff, kind_key, use_as, narrower_of, author, created_at) VALUES (?, 'user:root-admin', ?, '合成', '推进', '内部草稿和表', '甲还是乙', ?, 'do', '', '凑数', ?)");
    for (let i = srv.db.prepare('SELECT COUNT(*) n FROM owner_lessons WHERE stopped_at IS NULL').get().n; i < 200; i++) add.run('ls_' + i.toString(16).padStart(24, '0'), `凑数第 ${i} 条`, `凑数|${i}`, Date.now());
    const more = lesson(two, { tradeoff: '再添一条还是并进去' });
    await no(writer, 'owner_lesson_write', more, 409, 'owner_lesson_full');
    srv.db.exec("UPDATE owner_lessons SET stopped_at = 1 WHERE id = (SELECT MAX(id) FROM owner_lessons WHERE author = '凑数')");
    await ok(writer, 'owner_lesson_write', more);
    srv.db.exec("DELETE FROM owner_lessons WHERE author = '凑数'");
  });

  console.log('七、页面');
  const PAGE = '/api/knowledge/lessons', page = (opts = OWNER) => srv.call('GET', PAGE, opts), set = (id, removed, opts = OWNER) => srv.call('POST', `${PAGE}/${id}`, { ...opts, body: { removed } });
  await check('只给属主本人：没登录 401；普通员工、管理口令、智能体令牌、从别的网站来的都是 403，看不了也删不了；不留缓存', async () => {
    // 没登录的写请求先撞上写请求总门，回 403；看的那一条到了接口才认人，回 401
    const cases = [['没登录', {}, 401, 403], ['普通员工', STAFF, 403, 403], ['管理口令', { ...OWNER, headers: { 'x-admin-token': ADMIN } }, 403, 403], ['智能体令牌', { ...OWNER, headers: { authorization: 'Bearer ' + writer.token } }, 403, 403], ['只有智能体令牌', { headers: { authorization: 'Bearer ' + writer.token } }, 403, 403],
      ['别的网站', { ...OWNER, headers: { origin: 'https://other.example', 'sec-fetch-site': 'cross-site' } }, 403, 403], ['本机命令行', { headers: LOCAL }, 401, 401]];
    for (const [who, opts, see, cut] of cases) { assert.equal((await page(opts)).status, see, who + '看'); assert.equal((await set(narrow, true, opts)).status, cut, who + '删'); }
    assert.equal(srv.db.prepare('SELECT removed_at FROM owner_lessons WHERE id = ?').get(narrow).removed_at, null);
    const got = await page();
    assert.deepEqual([got.status, got.cache], [200, 'private, no-store']);
  });
  await check('每一条都看得到凭哪几次、哪几次一致、哪一次不一样，能回到那一次选择；同一件事的第二次写明没算', async () => {
    const all = (await page()).json.lessons, x = all.find((l) => l.id === first);
    assert.deepEqual([x.stage, x.how, x.agreed, x.needed, x.author, x.links.map((l) => l.role).sort()], ['stopped', '', 3, 2, '合成总结员', ['different', 'same', 'same', 'same', 'same', 'same', 'same', 'source', 'source']]);
    const by = new Map(x.links.map((l) => [l.choice, l]));
    assert.deepEqual([by.get(width).question, by.get(width).picked, by.get(width).quote, by.get(width).session_name], ['巡检表的列宽听谁的？', ['自己定'], '自己定', '合成排班会话']);
    assert.equal(x.links.filter((l) => l.counted).length, 3);
    assert.deepEqual([by.get(overBy).role, by.get(overBy).question, 'counted' in by.get(overBy)], ['different', '对客户看的表听谁的？', false]);
    assert.equal(all.find((l) => l.id === narrow).narrower_of, first);
  });
  await check('删掉的智能体都查不到，同一类换个写法也不能再写；放回来还是原来那一档；重复点、写错的都不出事', async () => {
    const formal = (await page()).json.lessons.find((l) => l.stage === 'formal' && l.action === '处置'), again = lesson(two, { action: '处置', touches: '自己的系统', applies: '到货单核对完以后（夜班）', tradeoff: '顺手录了， 还是等人录？' });
    for (let i = 0; i < 2; i++) { const r = await set(formal.id, true); assert.deepEqual([r.status, r.json.removed], [200, true], r.text); }
    const gone = (await page()).json.lessons.find((l) => l.id === formal.id);
    assert.ok(Date.parse(gone.removed_at) > 0 && gone.stage === 'formal' && (await page()).json.lessons.filter((l) => l.removed_at).length === 1, '他本人还看得到删了哪一条，好放回来');
    assert.ok(!(await ok(reader, 'owner_lesson_list')).lessons.some((x) => x.id === formal.id));
    assert.deepEqual((await ok(writer, 'owner_lesson_list', { view: 'write' })).removed, [{ action: '处置', touches: '自己的系统', tradeoff: '等人录还是顺手录了' }]);
    await no(writer, 'owner_lesson_write', again, 409, 'owner_lesson_removed');
    await no(writer, 'owner_lesson_judge', { lesson: formal.id, choice: overBy, verdict: 'different', matter: '又一件', quote: '等你定' }, 404, 'owner_lesson_not_found');
    const back = await set(formal.id, false);
    assert.deepEqual([back.status, back.json.removed, back.json.lesson.removed_at, back.json.lesson.stage, back.json.lesson.how], [200, false, null, 'formal', formal.how]);
    assert.equal((await ok(writer, 'owner_lesson_write', again)).lesson.stage, '试用', '放回来以后，换一种情况的又写得进');
    for (const body of [{}, { removed: 1 }, { removed: true, stage: 'formal' }, []]) assert.equal((await srv.call('POST', `${PAGE}/${formal.id}`, { ...OWNER, body })).status, 400, JSON.stringify(body));
    for (const id of ['ls_' + '0'.repeat(24), 'x']) assert.equal((await set(id, true)).status, 404, id);
  });

  console.log('八、是谁给的，就是谁的');
  await check('另一位属主给出去的：读不到前一位的选择、经验，碰不了；这位不当属主了，给出去的当场用不了，换人重新给才行', async () => {
    const undo = await srv.makeOwner('user:beta'), theirs = await agent('synthetic-theirs', '合成别家总结员');
    assert.equal((await theirs.give(TOOLS, OTHER)).status, 200);
    assert.deepEqual([(await ok(theirs, 'owner_choice_list')).choices, (await ok(theirs, 'owner_lesson_list', { view: 'write' })).lessons], [[], []]);
    await no(theirs, 'owner_lesson_write', lesson(two), 404, 'owner_choice_not_found');
    await no(theirs, 'owner_lesson_judge', { lesson: narrow, choice: overBy, verdict: 'different', matter: '又一件', quote: '等你定' }, 404, 'owner_choice_not_found');
    assert.deepEqual((await page(OTHER)).json.lessons, []);
    assert.equal((await set(narrow, true, OTHER)).status, 404);
    assert.equal(srv.db.prepare('SELECT removed_at FROM owner_lessons WHERE id = ?').get(narrow).removed_at, null, '回 404，也真的没动');
    await undo();
    for (const tool of TOOLS) await no(theirs, tool, {}, 403, 'owner_lesson_giver');
    assert.equal((await page(OTHER)).status, 403);
    // 还拿着那几项时，前一位属主给它多加一样别的，不算把这几项重新给了一遍；收回再给才算
    assert.equal((await theirs.give([...TOOLS, 'use_url'])).status, 200); await no(theirs, 'owner_lesson_list', {}, 403, 'owner_lesson_giver');
    assert.equal((await theirs.give([])).status, 200); assert.equal((await theirs.call('owner_lesson_list')).status, 403, '收回了，当场用不了');
    assert.equal((await theirs.give(['owner_lesson_list'])).status, 200);
    assert.ok((await ok(theirs, 'owner_lesson_list')).lessons.length > 0);
    assert.equal((await srv.call('DELETE', `/api/mcp/sessions/${theirs.id}`, byAdmin)).status, 200);
    assert.equal((await theirs.call('owner_lesson_list')).status, 401);
  });
  await check('MCP 网关关着、谁都能调工具的本机开发里，没登记过的照样读不到、写不了', async () => {
    const open = await market.start('open', 'on', { MCP_GATEWAY: 'off' });
    for (const tool of TOOLS) { const r = await open.call('POST', '/api/mcp-rest/tools/' + tool, { body: {}, headers: LOCAL }); assert.deepEqual([r.status, r.json.code], [403, 'owner_lesson_unregistered'], r.text); }
    // 登记过的带着令牌来，网关关着就认不出是谁，也一样
    const { token } = (await open.call('POST', '/api/mcp/sessions', { ...byAdmin, body: { name: 'synthetic-open', responsibility: 'system' } })).json;
    for (const tool of TOOLS) { const r = await open.call('POST', '/api/mcp-rest/tools/' + tool, { body: {}, headers: { origin: null, 'sec-fetch-site': null, authorization: 'Bearer ' + token } }); assert.deepEqual([r.status, r.json.code], [403, 'owner_lesson_unregistered'], r.text); }
  });
} catch (e) {
  fail++; console.error('  ✗ 没跑完：', e?.stack ?? e, '\n', srv.log.slice(-2000));
} finally {
  await market.close(); one.server.closeAllConnections?.(); one.server.close();
}
console.log(`\n${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
