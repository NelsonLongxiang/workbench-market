/**
 * 原地重置一个会话（web/src/session-reset.ts）：现在能不能重置、会动到什么怎么写，开始、看着它办完，没收到答复的怎么认出是不是这一次，没放回去的几样写成什么。
 * 接口和钟都是假的，话都是现编的。
 *   node scripts/session-reset-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { clean, factsOf, lookReset, partOf, runReset, stepText, underWay, watchReset, wentHow, whyNot } from '../web/src/session-reset.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-24T12:00:00+08:00') });
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const live = () => new AbortController().signal;
/** 市场那一头收到的，和依次怎么答：[状态, 内容]；'断' 是没收到答复。答完了的照最后一样答。看和做分开排 */
let got = [], looks = [], begins = [];
globalThis.fetch = async (url, init = {}) => {
  const body = init.method === 'POST' ? JSON.parse(init.body) : undefined, all = body ? begins : looks;
  got.push({ to: url, ...body });
  const next = all.length > 1 ? all.shift() : all[0];
  if (next === '断') throw new TypeError('fetch failed');
  return Response.json(next[1] ?? null, { status: next[0] });
};
const start = ({ look = [], begin = [] }) => { got = []; looks = look.map((x) => (Array.isArray(x) || x === '断' ? x : [200, { ok: true, ...x }])); begins = begin; };
const no = (status, code, error = 'synthetic') => [status, { ok: false, code, error }], begun = (operation = 'op-2') => [200, { ok: true, operation }];
/** 一秒一秒往前走，走到它有结果为止，最多走这么多秒 */
const run = async (going, seconds = 400) => { let over; void going.then((r) => { over = r; }); for (let i = 0; i < seconds && !over; i++) { await settle(); mock.timers.tick(1_000); } await settle(); return over; };
const posts = () => got.filter((x) => x.request_id), HAND = { own: true, time_zone: 'Asia/Shanghai' };

const ABLE = { can: true, turns: 312, messages: 41, keeps: 20, queued: 0, schedules: 0 };
const last = (step, more) => ({ operation: 'op-2', step, missing: [], ...more }), at = (step, more) => ({ can: false, code: 'resetting', last: last(step, more) });
const go = async ({ was = ABLE, queue, look, begin = [begun()] }) => { start({ look, begin }); const steps = [], end = await run(runReset('peer_a', 'dsh:1 2', was, queue, HAND, live(), (s) => steps.push(s))); return { end, steps }; };

console.log('一、看一眼');
await test('看：按节点和会话问，不动它；没看成的照代号写，服务端给了中文的照原话；这台没开通的认得出来', async () => {
  start({ look: [ABLE] });
  assert.deepEqual(await lookReset('peer_a', 'dsh:1 2', live()), { ok: true, look: { ok: true, ...ABLE } });
  assert.deepEqual(got, [{ to: '/api/node-sessions/reset?node=peer_a&session=dsh%3A1+2' }]);
  const seen = async (how) => { start({ look: [how] }); const r = await lookReset('peer_a', '1', live()); assert.equal(r.ok, false); return r; };
  assert.deepEqual([(await seen(no(404, 'unknown-session'))).text, (await seen(no(409, 'archived'))).text, (await seen(no(409, 'not-joined'))).text, (await seen(no(503, 'audit'))).text],
    ['那台上找不到这个会话了。', '它已经归档了，重置不了。', '它没接进网络，要到那台的 DSH 里重置。', '那台现在记不了账，没有动它。过一会儿再试。']);
  assert.deepEqual(await seen(no(409, 'owner_hands_refused', '这台还没开通重置会话，或者收回了。')), { ok: false, text: '这台还没开通重置会话，或者收回了。', open: true });
  assert.deepEqual(await seen(no(409, 'session_reset_node_version', '那台的 A2A-NET 还没升级，还不能从这里重置会话')), { ok: false, text: '那台的 A2A-NET 还没升级，还不能从这里重置会话' });
  assert.deepEqual([(await seen('断')).text, (await seen(no(502, 'node-unavailable'))).text, (await seen([200, { ok: true }])).text], ['连不上市场，稍后再看。', '那台没应答，稍后再看。', '那台没应答，稍后再看。'], '没说能不能的，不算看到');
  assert.equal((await seen(no(401, 'node_session_login_required'))).text, '登录过期了，重新登录后再看。');
});
await test('看要等得久：睡着的会话，那台要把整份记录读一遍，服务端等它 45 秒', async () => {
  const waits = [], real = AbortSignal.timeout; AbortSignal.timeout = (ms) => { waits.push(ms); return real.call(AbortSignal, ms); };
  try { start({ look: [ABLE] }); await lookReset('peer_a', '1', live()); } finally { AbortSignal.timeout = real; }
  assert.equal(waits.length, 1); assert(waits[0] > 45_000, String(waits[0]));
});
await test('现在不能重置的，写为什么、怎么办：在干活的先停下，别的事等它歇下来；叫不醒的不引他去打开；没收尾的去哪收', () => {
  const say = (code, more, working = false) => whyNot({ can: false, code, ...more }, working);
  assert.equal(say('busy', {}, true), '它在干活。先停下这一轮，再重置。');
  assert.equal(say('busy', {}), '它手上还有事：刚又干起活来，或者后台的命令、子任务还没完。等它歇下来再重置。');
  assert.equal(say('not-live', { why: 'memory' }), '它睡着，那台现在内存不够，叫不醒它，也就重置不了。过一会儿再看。');
  assert.equal(say('not-live', { why: 'loading' }), '它正在醒过来，过半分钟再看。');
  assert.equal(say('not-live', {}), '它睡着，那台现在叫不醒它，也就重置不了。过一会儿再看。');
  assert(say('not-live', { why: 'excluded' }).includes('会把整台拖停'));
  for (const why of ['memory', 'loading', undefined]) assert(!/在 DSH 打开|的 DSH 里/.test(say('not-live', { why })), '装不下会把整台拖停，不引他去那里');
  assert.equal(say('unfinished', { said: 'an earlier reset is not over' }), '上一次重置还没收尾。点右上角「在 DSH 打开」，在它的重置插件里收尾，再回来。');
  assert.equal(say('no-reset-plugin', { said: 'x' }), '那台没装重置会话用的插件，或者版本对不上。');
  assert.equal(say('not-resettable', { said: "what the session may do is none of the host's named permissions (synthetic-one): choose one of them for it first" }), '它现在的权限（synthetic-one）不在那台列着的几种里，重置以后放不回去。先到那台的 DSH 里给它选一种，再来重置。');
  assert.equal(say('schedules', { said: '它挂着 2 个定时，合成的原因' }, true), '它挂着 2 个定时，合成的原因。急的话点「在 DSH 打开」，在那边重置。', '在干活的也先说这一样，不叫他停');
  assert.deepEqual([say(undefined, { said: '合成插件正在卸载，请稍后重试' }), say(undefined, { said: '请稍后再试' })], ['那台说现在重置不了：合成插件正在卸载', '那台说现在重置不了。'], '再试有没有用由页面说，那台写的不照搬');
  assert.deepEqual([say('not-resettable', { said: '合成的原因' }), say('not-resettable', {}), say(undefined, {}), say('constructor', {})], ['那台说现在重置不了：合成的原因', '那台说现在重置不了。', '那台说现在重置不了。', '那台说现在重置不了。']);
});
await test('会动到什么写成三行：有几轮、留几轮几句、哪几样照旧；没给的不写，记录太大没数的写明', () => {
  assert.deepEqual(factsOf(ABLE), [['清空', '现在的 312 轮。全文在那台上另存一份'], ['留给它', '最近 20 轮里说过的 41 句话，写成一份交接'], ['照旧', '编号、名字']]);
  assert.deepEqual(factsOf({ ...ABLE, turns: 3, model: { provider: 'yard', model: 'pump-3', effort: 'high' }, permission: 'x', plan: true, goal: { objective: '合成目标' }, schedules: 2 }).slice(1), [['留给它', '最近 3 轮里说过的 41 句话，写成一份交接'], ['照旧', '编号、名字、模型（pump-3 · high）、权限、只做计划、长期目标、2 个定时']], '一共才 3 轮的，不写 20 轮');
  assert.deepEqual(factsOf({ can: true, turns: null, queued: 0, schedules: 0 }).slice(0, 2), [['清空', '现在的全部记录（太大，没数有几轮）。全文在那台上另存一份'], ['留给它', '最近几轮里说过的话，写成一份交接']]);
  assert.equal(factsOf({ can: true, queued: 0, schedules: 0 })[0][1], '现在的全部记录。全文在那台上另存一份');
});

console.log('二、重置');
await test('开始：哪一台、哪个会话、是他亲手点的；没有排着的话不带那一样，有的照他点的带。到哪一步了一步一步写，办完了说一句', async () => {
  const { end, steps } = await go({ look: [at('words'), at('log'), at('back'), { ...ABLE, last: last('done') }] });
  assert.deepEqual([end.state, end.text, clean(end), steps], ['done', '重置好了。', true, ['words', 'log', 'back']]);
  const [first, ...rest] = got, { request_id: id, ...sent } = first;
  assert.deepEqual(sent, { to: '/api/node-sessions/reset', node: 'peer_a', session: 'dsh:1 2', ...HAND }); assert(/^[0-9a-f]{32}$/.test(id)); assert(rest.every((x) => x.to.startsWith('/api/node-sessions/reset?')) && rest.length === 4);
  for (const queue of ['keep', 'drop']) { await go({ queue, look: [{ ...ABLE, last: last('done') }] }); assert.equal(posts()[0].queue, queue); }
  assert.deepEqual([...['words', 'log', 'back'].map(stepText), stepText()], ['正在收起排着的话', '正在清空记录、写交接', '正在放回模型、权限、目标和排着的话', '正在开始']);
});
await test('办完了要他知道的：原来停着的先歇着；记录太大、另存的那份只有开头，或者另存的核对过就删了，全文在哪；没放回去几样', async () => {
  const over = async (was, more) => (await go({ was: { ...ABLE, ...was }, look: [{ can: false, code: 'busy', last: last('done', more) }] })).end;
  assert.equal((await over({ stopped: true })).text, '重置好了。它先歇着，等你说下一句。');
  assert.equal((await over({}, { backup_cut: true })).text, '重置好了。记录太大，全文在那台重置插件自己的文件夹里。');
  for (const more of [{}, { backup_cut: true }]) assert.equal((await over({}, { backup_deleted: true, ...more })).text, '重置好了。全文在那台重置插件自己的文件夹里。');
  const some = await over({}, { missing: [{ what: 'plan', was: 'on' }, { what: 'words', was: '合成：一句' }] });
  assert.deepEqual([some.state, some.text, clean(some), some.last.missing.length], ['done', '重置好了。有 2 样没放回去：', false, 2]);
});
await test('没办成的，写明记录现在是什么样：另存的那份没换的是原来的样子，换了的是清空了；没收尾的写去哪收', async () => {
  const was = { ...ABLE, last: { operation: 'op-1', step: 'done', backup: 'b-1', missing: [] } }, over = async (more, from = was) => (await go({ was: from, look: [{ ...ABLE, last: last('failed', more) }] })).end;
  assert.deepEqual([(await over({ backup: 'b-1', said: '合成的原因' })).text, (await over({ backup: 'b-1' })).state], ['没重置成，记录还是原来的样子。那台说：合成的原因。', 'failed']);
  assert.equal((await over({ backup: 'b-2', said: 'no room.' })).text, '记录清空了，可是那台没能重新载入它。那台说：no room.');
  assert.equal((await over({}, ABLE)).text, '没重置成，记录还是原来的样子。', '头一次重置的，两边都没有另存的');
  assert.equal((await over({ backup: 'b-1', said: 'it did not go through, and the log was put back as it was (operation 7 of the reset plugin)', missing: [{ what: 'words', was: '合成' }] })).text, '没重置成，记录还是原来的样子。有 1 样没放回去：', '说过的不再说一遍');
  assert.equal((await over({ shut: true, said: 'the host stopped before it was over: missing is what hung on the session then' })).text, '重置没收尾，现在说什么它都收不到。点右上角「在 DSH 打开」，在它的重置插件里收尾。那台中途停过，没办完。');
  assert.equal(clean(await (async () => (await go({ look: [{ ...ABLE, last: last('done', { shut: true }) }] })).end)()), false, '没收尾的不能只说一声');
});
await test('那台说的「请重试」不照搬；和上一次卡在同一处的，写明再点多半还是这样，给他另一条路；换了一处的、上一次办成了的、记录动过的、没收尾的都不这样写', async () => {
  const from = (step, said) => ({ ...ABLE, last: { operation: 'op-1', step, backup: 'b-1', missing: [], ...(said ? { said } : {}) } }), SAID = '合成的定时变过了，请重试重置';
  const over = async (was, more) => { const { text, twice } = (await go({ was, look: [{ ...ABLE, last: last('failed', { backup: 'b-1', said: SAID, ...more }) }] })).end; return [text, twice]; };
  const ONCE = '没重置成，记录还是原来的样子。那台说：合成的定时变过了。';
  assert.deepEqual(await over(from('done')), [ONCE, undefined]); assert.deepEqual(await over(from('failed', '合成的另一处')), [ONCE, undefined]);
  assert.deepEqual(await over(from('failed', SAID)), [`${ONCE}和上一次卡在同一处。急的话点「在 DSH 打开」，在那边重置。`, true]);
  assert.deepEqual(await over(from('failed', SAID), { missing: [{ what: 'plan', was: 'on' }] }), [`${ONCE}和上一次卡在同一处。急的话点「在 DSH 打开」，在那边重置。有 1 样没放回去：`, true]);
  assert.deepEqual(await over(from('failed', SAID), { backup: 'b-2' }), ['记录清空了，可是那台没能重新载入它。那台说：合成的定时变过了。', undefined]);
  assert.equal((await over(from('failed', SAID), { shut: true }))[1], undefined); assert.equal((await over(from('failed'), { said: undefined }))[1], undefined, '都没说为什么的，不知道是不是同一处');
  assert.equal((await over(from('done'), { said: '合成甲，请稍后再试一次；合成乙。' }))[0], '没重置成，记录还是原来的样子。那台说：合成甲；合成乙。'); assert.equal((await over(from('done'), { said: '请重试' }))[0], '没重置成，记录还是原来的样子。');
  assert.deepEqual([last('done'), last('done', { said: SAID }), last('failed'), last('failed', { said: SAID })].map(wentHow), ['办完了。', '办完了。', '没办成。', '没办成。那台说：合成的定时变过了。'], '再点之前也看得到上一次卡在哪');
  start({ look: [{ ...ABLE, last: last('failed', { said: SAID }) }] }); assert.equal((await run(watchReset('peer_a', '1', 'op-2', undefined, live(), () => {}))).twice, undefined, '没看到点之前什么样的，说不准');
});
await test('没开始的写为什么：刚又忙起来、又有话排进来、叫不醒、已经在重置、没开通', async () => {
  const text = async (how) => { const { end } = await go({ look: [ABLE], begin: [how] }); assert.equal(end.state, 'refused'); assert.equal(got.length, 1, '不用再去看'); return end.text; };
  assert.deepEqual([await text(no(409, 'queued')), await text(no(409, 'busy')), await text(no(409, 'resetting')), await text(no(409, 'not-live')), await text(no(501, 'no-reset-plugin')), await text(no(503, 'audit')), await text(no(409, 'owner_hands_refused', '这台还没开通重置会话，或者收回了。没有重置。')), await text(no(409, 'request-id-conflict'))],
    ['刚才又有话排进来了，没有重置。', '它刚才又忙起来了，没有重置。', '它已经在重置了。', '那台没叫醒它，没有重置。', '那台没装重置会话用的插件，或者版本对不上。', '那台现在记不了账，没有动它。过一会儿再试。', '这台还没开通重置会话，或者收回了。没有重置。', '那台没有接，稍后再点。']);
});
await test('没收到答复的：同一个编号再送，不会重置两遍；还是没有的，看那台记着的换了没有——换了就是这一次，接着看；没换的是没有开始', async () => {
  const was = { ...ABLE, last: { operation: 'op-1', step: 'done', missing: [] } };
  const lost = await go({ was, look: [at('log'), { ...ABLE, last: last('done') }], begin: ['断', no(502, 'machine-silent'), begun()] });
  assert.deepEqual([lost.end.state, posts().length, new Set(posts().map((x) => x.request_id)).size], ['done', 3, 1]);
  const mine = await go({ was, look: ['断', at('back'), { ...ABLE, last: last('done') }], begin: ['断'] });
  assert.deepEqual([mine.end.state, mine.steps, posts().length], ['done', ['back'], 3]);
  const none = await go({ was, look: [{ ...ABLE, last: was.last }], begin: ['断'] });
  assert.deepEqual([none.end.state, none.end.text], ['refused', '没收到那台的答复；看过了，它没有开始重置。再点一次。']);
  assert.equal((await go({ look: [ABLE], begin: ['断'] })).end.state, 'refused', '从来没重置过的，也认得出没有开始');
  const vague = await go({ was, look: [at('log'), { ...ABLE, last: last('done') }], begin: [no(502, 'node_session_node_response', '那台没说清开始了没有')] });
  assert.deepEqual([vague.end.state, posts().length], ['done', 1], '那台答了、没给编号的，也去看');
});
await test('一直没有结果的不干等：写明那台会接着办；连开始了没有都不知道的，照实说。换了一次别人的，不当成这一次', async () => {
  const slow = await go({ look: [at('log')] });
  assert.deepEqual([slow.end.state, slow.end.text], ['lost', '还没看到它办完，那台会接着办。过一会儿再点「重置」，那里写着这一次怎么样了。']);
  assert(got.length > 100 && got.length < 200, `三分钟里看了 ${got.length} 次`);
  const dark = await go({ look: ['断'], begin: ['断'] });
  assert.deepEqual([dark.end.state, dark.end.text], ['lost', '没收到那台的答复，不知道重置了没有。过一会儿再点「重置」，那里写着这一次怎么样了。']);
  const other = await go({ look: [{ ...ABLE, last: { operation: 'op-9', step: 'done', missing: [] } }] });
  assert.equal(other.end.state, 'lost');
});
await test('页面关了就不再看', async () => {
  start({ look: [at('log')] }); const ac = new AbortController(), plain = globalThis.fetch; let over;
  globalThis.fetch = async (...sent) => { await new Promise((r) => setImmediate(r)); return plain(...sent); }; // 不让出一步的话，关了还在看的会一直空转，等不到下面这几句
  try {
    void watchReset('peer_a', '1', 'op-2', undefined, ac.signal, () => {}).then((r) => { over = r; });
    for (let i = 0; i < 3; i++) { await settle(); await settle(); mock.timers.tick(1_000); }
    await settle(); await settle(); const n = got.length; ac.abort(); for (let i = 0; i < 5; i++) await settle();
    assert(over && n >= 2, `看了 ${n} 次`); assert.equal(got.length, n);
  } finally { mock.timers.tick(200_000); await settle(); globalThis.fetch = plain; }
});
await test('打开的时候正在重置着：认得出，接着看这一次；没看到点之前什么样的，不说记录动没动', async () => {
  assert.equal(underWay(at('back')).operation, 'op-2'); for (const look of [ABLE, { ...ABLE, last: last('done') }, { can: false, code: 'busy', last: last('failed') }]) assert.equal(underWay(look), undefined);
  start({ look: [at('back'), { ...ABLE, last: last('failed', { said: '合成的原因' }) }] }); const steps = [], end = await run(watchReset('peer_a', '1', 'op-2', undefined, live(), (s) => steps.push(s)));
  assert.deepEqual([end.text, steps], ['没重置成。那台说：合成的原因。', ['back']]);
});
await test('没放回去的几样：说得出名字、原来是什么；一句话、一个目标能放进输入框，别的写去哪补；没给全的不当成整句', () => {
  assert.deepEqual(partOf({ what: 'words', was: '合成：先把三号泵停下' }), { name: '排着的一句', text: '合成：先把三号泵停下', put: '合成：先把三号泵停下' });
  assert.deepEqual(partOf({ what: 'goal', was: '合成目标：补齐底稿 (一期) (paused)' }), { name: '长期目标', text: '合成目标：补齐底稿 (一期)', put: '/goal 合成目标：补齐底稿 (一期)' });
  assert.deepEqual([partOf({ what: 'model', was: 'yard pump-3 high' }), partOf({ what: 'permission', was: 'x' }), partOf({ what: 'plan', was: 'on' })], [{ name: '模型', text: 'yard pump-3 high', how: '在「发出」旁边再选一次' }, { name: '权限', text: 'x', how: '到那台的 DSH 里再设一次' }, { name: '只做计划', text: '原来开着', how: '到那台的 DSH 里再开一次' }]);
  for (const what of ['words', 'goal']) { const part = partOf({ what, was: '合成的长话…', cut: true }); assert.equal(part.put, undefined); assert.equal(part.text, '合成的长话…（后面还有，这里没给全）'); assert(part.how); }
});

mock.timers.reset();
console.log(`\nsession-reset-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
