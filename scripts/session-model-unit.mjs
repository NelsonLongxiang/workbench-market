/**
 * 在会话页里换模型：有哪些能换、换成哪一个、没换成怎么说（web/src/session-model.ts），交给官方组件的目录、换、「现在用的」三样怎么跟上（web/src/cordis-shell/seat-conversation/models.ts），
 * 「开通换模型」要他点哪几样、要到哪了、点了怎么知道（web/src/open-hands.ts）。
 * 接口和钟都是假的，模型的名字是现编的。
 *   node scripts/session-model-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createModels } from '../web/src/cordis-shell/seat-conversation/models.ts';
import { catalogOf, changeModel, heardIn, nextOf, readModels, usesText } from '../web/src/session-model.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
const NOON = Date.parse('2026-12-24T12:00:00+08:00');
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON });
/** 开通那一段要听「这一页又看得见了」，页面是假的 */
const seen = [];
globalThis.document = { visibilityState: 'visible', addEventListener: (name, run) => { assert.equal(name, 'visibilitychange'); seen.push(run); } };
const { askFor, opening, toOpen } = await import('../web/src/open-hands.ts');

const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const later = async (ms) => { await settle(); mock.timers.tick(ms); await settle(); };
const live = () => new AbortController().signal;
/** 市场那一头收到的，和接下来依次怎么答：[状态, 内容]；'断' 是没收到答复。答完了的照最后一样答；reply 是函数的，看它收到什么再答 */
let got = [], replies = [];
globalThis.fetch = async (url, init = {}) => {
  const body = init.method === 'POST' ? JSON.parse(init.body) : undefined;
  got.push({ to: url, ...body });
  const next = typeof replies === 'function' ? await replies(body, url) : replies.length > 1 ? replies.shift() : replies[0];
  if (next === '断') throw new TypeError('fetch failed');
  return Response.json(next[1] ?? null, { status: next[0] });
};
const start = (...how) => { got = []; replies = typeof how[0] === 'function' ? how[0] : how; };
const no = (status, code, error = 'synthetic') => [status, { ok: false, code, error }];

const LOW = { id: 'low', name: 'Low' }, HIGH = { id: 'high', name: 'High' };
const PUMP = { provider: 'workshop', id: 'pump-3', name: 'Pump 3', efforts: [LOW, HIGH], defaultEffort: 'high' }, MINI = { provider: 'workshop', id: 'pump-3-mini', name: 'Pump 3 mini', efforts: [] };
const THERE = { provider: 'annex', id: 'pump-3', name: 'Annex pump', efforts: [] };
const USES = { provider: 'workshop', model: 'pump-3', effort: 'low' };

console.log('一、有哪些、换成哪一个');
await test('读有哪些：按节点和会话问；读不到的照代号写，服务端给了中文的照原话，其余的写那台没应答', async () => {
  start([200, { ok: true, current: USES, models: [PUMP] }]);
  assert.deepEqual(await readModels('peer_a', 'dsh:1 2', live()), { ok: true, data: { ok: true, current: USES, models: [PUMP] } });
  assert.deepEqual(got, [{ to: '/api/node-sessions/model?node=peer_a&session=dsh%3A1+2' }]);
  const said = async (how) => { start(how); const r = await readModels('peer_a', '1', live()); assert.equal(r.ok, false); assert.equal(r.unavailable, false); return r.text; };
  assert.deepEqual([await said(no(404, 'unknown-session')), await said(no(500, 'models')), await said(no(501, 'no-model-api')), await said(no(503, 'audit'))],
    ['那台上找不到这个会话了。', '那台没列出有哪些模型，原因记在它的日志里。', '这台 DSH 的版本还不能从这里换模型。', '那台现在记不了账，过一会儿再试。']);
  assert.equal(await said(no(409, 'owner_hands_refused', '这台还没开通换模型，或者收回了。')), '这台还没开通换模型，或者收回了。');
  assert.equal(await said('断'), '连不上市场。');
  assert.equal(await said(no(502, 'whatever')), '那台没应答，稍后再试。');
  assert.equal(await said([200, { ok: true }]), '那台没应答，稍后再试。', '没有清单的不算读到');
  assert.equal(await said(no(401, 'node_session_login_required')), '登录过期了，重新登录后再看。');
});
const HAND = { own: true, time_zone: 'Asia/Shanghai' }, DONE = [200, { ok: true, current: { ...USES, effort: 'high' } }];
const change = async (turns, to = { provider: 'workshop', model: 'pump-3', effort: 'high' }) => { let over; void changeModel('peer_a', 's1', to, HAND, live()).then((r) => { over = r; }); for (let i = 0; i < turns && !over; i++) await later(3_000); await settle(); return over; };
await test('换：哪一台、哪个会话、换成什么、是他亲手点的；没选档的不带档。写回来的以那台答的为准', async () => {
  start(DONE);
  assert.deepEqual(await change(0), { ok: true, data: { ...USES, effort: 'high' } });
  const [{ request_id: first, ...sent }] = got;
  assert.deepEqual(sent, { to: '/api/node-sessions/model', node: 'peer_a', session: 's1', provider: 'workshop', model: 'pump-3', effort: 'high', ...HAND });
  assert.match(first, /^[0-9a-f]{32}$/);
  await change(0, { provider: 'workshop', model: 'pump-3-mini' });
  assert.equal('effort' in got[1], false); assert.notEqual(got[1].request_id, first, '另一下是另一个编号');
});
await test('没收到答复：拿同一个编号再送，那台认得出是同一下；三次都没有的，不说换了也不说没换', async () => {
  start('断', no(504, 'machine-silent'), DONE);
  assert.equal((await change(4)).ok, true); assert.equal(got.length, 3); assert.equal(new Set(got.map((x) => x.request_id)).size, 1);
  start('断');
  assert.deepEqual(await change(6), { ok: false, unavailable: false, text: '没收到结果，不知道换了没有。看看写着的是哪个，没变就再点一次。' }); assert.equal(got.length, 3);
});
await test('明说了没换的，只送一次，写为什么', async () => {
  const said = async (...how) => { start(no(...how)); const r = await change(3); assert.equal(got.length, 1); return r.text; };
  assert.deepEqual([await said(409, 'model-unavailable'), await said(400, 'effort'), await said(409, 'not-live'), await said(409, 'archived'), await said(409, 'not-joined'), await said(500, 'model-failed'), await said(404, 'unknown-session')],
    ['那台现在用不了这个模型。', '这个模型没有这一档。', '没叫醒它，多半是那台内存不够，过一会儿再点。', '它已经归档了，换不了。', '它没接进网络，要到那台的 DSH 里换。', '那台没换成，原因记在它的日志里。', '那台上找不到这个会话了。']);
  assert.equal(await said(403, 'session_model_provider', '这里不能换成这一家的模型。'), '这里不能换成这一家的模型。');
  assert.equal(await said(409, 'something-new'), '那台没有接，稍后再点。');
  start([200, { ok: true }]); assert.equal((await change(0)).ok, false, '答了好，却没说现在是哪个，不算换成了');
});
await test('写出来：名字和哪一档；没写档的照那个模型的默认；不在清单里的照编号写；两家都有同一个编号，照它是哪一家的', () => {
  const all = [THERE, PUMP, MINI];
  assert.deepEqual([usesText(USES, all), usesText({ provider: 'workshop', model: 'pump-3' }, all), usesText({ provider: 'workshop', model: 'pump-3-mini' }, all), usesText({ model: 'rotor-9', effort: 'xhigh' }, all), usesText({ model: 'rotor-9' }), usesText({ provider: 'annex', model: 'pump-3' }, all), usesText({ model: 'pump-3-mini' }, all)],
    ['Pump 3 · Low', 'Pump 3 · High', 'Pump 3 mini', 'rotor-9 · xhigh', 'rotor-9', 'Annex pump', 'Pump 3 mini']);
});
await test('交给官方组件的目录：一家一组，不能选档的不给档；现在用的不在里面，单独添上；没选过的不替它说是哪个', () => {
  const row = { id: 'pump-3', name: 'Pump 3', reasoning: { efforts: [LOW, HIGH], defaultEffort: 'high' } }, mini = { id: 'pump-3-mini', name: 'Pump 3 mini' };
  assert.deepEqual(catalogOf({ current: USES, models: [PUMP, THERE, MINI] }), {
    default: { provider: '', model: '' }, routableProviders: ['workshop', 'annex'], failures: [],
    groups: [{ id: 'workshop', name: 'workshop', models: [row, mini] }, { id: 'annex', name: 'annex', models: [{ id: 'pump-3', name: 'Annex pump' }] }],
  });
  assert.deepEqual(catalogOf({ current: { provider: 'elsewhere', model: 'rotor-9' }, models: [MINI] }).groups, [{ id: 'workshop', name: 'workshop', models: [mini] }, { id: 'elsewhere', name: 'elsewhere', models: [{ id: 'rotor-9', name: 'rotor-9' }] }]);
  assert.deepEqual(catalogOf({ current: { provider: 'workshop', model: 'gone-1' }, models: [MINI] }).groups, [{ id: 'workshop', name: 'workshop', models: [mini, { id: 'gone-1', name: 'gone-1' }] }], '同一家下架了的，添在那一家里');
  assert.deepEqual(catalogOf({ models: [] }), { default: { provider: '', model: '' }, routableProviders: [], groups: [], failures: [] });
  assert.deepEqual([nextOf(USES), nextOf({ provider: 'workshop', model: 'pump-3-mini' }), nextOf()], [{ next: { provider: 'workshop', model: 'pump-3', reasoningEffort: 'low' } }, { next: { provider: 'workshop', model: 'pump-3-mini' } }, {}]);
});
await test('窗口里读到它换过了：清单里认得准是哪一家、有这一档的，直接照着写；两家都有的、没见过的，要重新问', () => {
  const models = [PUMP, MINI];
  assert.deepEqual([heardIn({ models }, { model: 'pump-3', effort: 'high' }), heardIn({ models }, { model: 'pump-3-mini' })], [{ provider: 'workshop', model: 'pump-3', effort: 'high' }, { provider: 'workshop', model: 'pump-3-mini' }]);
  assert.deepEqual([heardIn({ models }, { model: 'rotor-9' }), heardIn({ models }, { model: 'pump-3', effort: 'max' }), heardIn({ models: [PUMP, THERE] }, { model: 'pump-3' })], [null, null, null]);
});

console.log('二、官方组件要的三样');
/** 一个窗口：组件第一次来拿目录、说一声目录旧了它再来拿，都照真的那样 */
function mounted({ read = async () => ({ ok: true, data: { current: USES, models: [PUMP, MINI] } }), change: to = async (x) => ({ ok: true, data: x }) } = {}) {
  const said = [], reads = [], changes = [], state = { catalog: undefined };
  const models = createModels({ read: (signal) => { reads.push(signal); return read(signal); }, change: (x, signal) => { changes.push(x); return to(x, signal); } }, (words) => said.push(words));
  const load = async () => { state.catalog = await models.remote.modelCatalog(); };
  const off = models.on('llm/models-updated', () => void load());
  return { models, said, reads, changes, state, load, off, now: () => models.face.getSnapshot()?.next };
}
const shown = ({ next } = {}) => next && [next.model, next.reasoningEffort].filter(Boolean).join(' ');
await test('还没读到的时候，「现在用的」整个空着；读到了才有；没选过的给一个空的', async () => {
  const w = mounted(); assert.equal(w.models.face.getSnapshot(), undefined);
  await w.load(); assert.equal(w.state.catalog.ok, true); assert.deepEqual(w.now(), { provider: 'workshop', model: 'pump-3', reasoningEffort: 'low' });
  const none = mounted({ read: async () => ({ ok: true, data: { models: [PUMP] } }) }); await none.load(); assert.deepEqual(none.models.face.getSnapshot(), {});
});
await test('没读到：写为什么，「现在用的」还空着；一个都没列、又说有几家没应答的，也算没读到；真的一个都没有的，照实给空的', async () => {
  const w = mounted({ read: async () => ({ ok: false, unavailable: false, text: '那台没应答，稍后再试。' }) }); await w.load();
  assert.deepEqual(w.state.catalog, { ok: false, error: { code: '没读到', message: '那台没应答，稍后再试。' } }); assert.equal(w.models.face.getSnapshot(), undefined);
  const silent = mounted({ read: async () => ({ ok: true, data: { models: [], missed: ['workshop', 'annex'] } }) }); await silent.load();
  assert.deepEqual(silent.state.catalog, { ok: false, error: { code: '没读到', message: 'workshop、annex 没应答。' } });
  const some = mounted({ read: async () => ({ ok: true, data: { models: [PUMP], missed: ['annex'] } }) }); await some.load(); assert.equal(some.state.catalog.ok, true, '列出了一部分的照样能换');
  const empty = mounted({ read: async () => ({ ok: true, data: { models: [] } }) }); await empty.load(); assert.deepEqual(empty.state.catalog.value.groups, []);
});
await test('换好了：写着的是那台答的；输入框上面写清楚换成了哪个、几时起算、还改了什么；目录跟上，不再去问一遍', async () => {
  const w = mounted({ change: async () => ({ ok: true, data: { provider: 'workshop', model: 'pump-3', effort: 'high' } }) }); await w.load();
  assert.deepEqual(await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3', reasoningEffort: 'max' }), { ok: true, value: undefined });
  await settle();
  assert.deepEqual(w.changes, [{ provider: 'workshop', model: 'pump-3', effort: 'max' }]); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3 high');
  assert.deepEqual(w.said, ['换好了，现在用 Pump 3 · High。从它下一次请求起生效，这台以后新开的会话也用它。']); assert.equal(w.reads.length, 1);
  await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' }); assert.deepEqual(w.changes[1], { provider: 'workshop', model: 'pump-3-mini' }, '没选档的不带');
  await settle(); await w.load(); assert.equal(w.reads.length, 2, '后来再打开，照样去问');
});
await test('换走了的那个别家的、下架的，目录里就没有了', async () => {
  const w = mounted({ read: async () => ({ ok: true, data: { current: { provider: 'elsewhere', model: 'rotor-9' }, models: [PUMP] } }) }); await w.load();
  assert.deepEqual(w.state.catalog.value.groups.map((g) => g.id), ['workshop', 'elsewhere']);
  await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3' }); await settle();
  assert.deepEqual(w.state.catalog.value.groups.map((g) => g.id), ['workshop']);
});
await test('没换成：原因写在输入框上面，写着的还是原来那个，再问一遍现在是怎样', async () => {
  let current = USES;
  const w = mounted({ read: async () => ({ ok: true, data: { current, models: [PUMP, MINI] } }), change: async () => ({ ok: false, unavailable: false, text: '那台现在用不了这个模型。' }) }); await w.load();
  assert.deepEqual(await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' }), { ok: false, error: { code: '没有换', message: '原因写在输入框上面。' } });
  assert.deepEqual(w.said, ['模型没有换：那台现在用不了这个模型。']); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3 low'); await settle(); assert.equal(w.reads.length, 2);
  current = { provider: 'workshop', model: 'pump-3-mini' }; await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' }); await settle();
  assert.equal(shown(w.models.face.getSnapshot()), 'pump-3-mini', '没收到答复、其实换了的，再问一遍就看得出');
});
await test('换之前去问的目录，换好了才到：不算，写着的还是刚换的', async () => {
  const waiting = [], w = mounted({ read: () => new Promise((r) => waiting.push(r)) });
  const first = w.load(); waiting.shift()({ ok: true, data: { current: USES, models: [PUMP, MINI] } }); await first;
  const slow = w.load(); await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' });
  waiting.shift()({ ok: true, data: { current: USES, models: [PUMP] } }); await slow; await settle();
  assert.equal(shown(w.models.face.getSnapshot()), 'pump-3-mini'); assert.deepEqual(w.state.catalog.value.groups[0].models.map((m) => m.id), ['pump-3', 'pump-3-mini']);
});
await test('在它自己那边换过的：窗口再读一页就跟着改，不用去问；认不出的问一次，不一直问', async () => {
  const w = mounted(); await w.load(); const at = () => Date.now();
  w.models.hear({ model: 'pump-3', effort: 'low' }, at()); w.models.hear({}, at()); w.models.hear({ model: undefined, effort: 'high' }, at()); await settle(); assert.equal(w.reads.length, 1); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3 low');
  w.models.hear({ model: 'pump-3-mini' }, at()); await settle(); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3-mini'); assert.equal(w.reads.length, 1);
  w.models.hear({ model: 'rotor-9' }, at()); w.models.hear({ model: 'rotor-9' }, at()); await settle(); assert.equal(w.reads.length, 2, '没见过的，问一次');
  w.models.hear({ model: 'rotor-9' }, at()); await settle(); assert.equal(w.reads.length, 2);
  w.models.hear({ model: 'rotor-9', effort: 'max' }, at()); await settle(); assert.equal(w.reads.length, 3, '又是另一个了，再问');
  const { model, reasoningEffort: effort } = w.models.face.getSnapshot().next;
  w.models.hear({ model, effort }, at()); w.models.hear({ model: 'rotor-9', effort: 'max' }, at()); await settle(); assert.equal(w.reads.length, 4, '对上过一回，又变成它了，再问');
});
await test('还没读到目录的、正在换的、换之前读的那一页，都不改写着的', async () => {
  let let_go; const w = mounted({ change: (x) => new Promise((r) => { let_go = () => r({ ok: true, data: x }); }) });
  w.models.hear({ model: 'pump-3-mini' }, Date.now()); await settle(); assert.equal(w.reads.length, 0); assert.equal(w.models.face.getSnapshot(), undefined);
  await w.load(); const before = Date.now(), made = w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' });
  w.models.hear({ model: 'rotor-9' }, before + 1); await settle(); assert.equal(w.reads.length, 1, '正在换，不去问');
  mock.timers.tick(1_000); let_go(); await made; await settle(); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3-mini');
  w.models.hear({ model: 'pump-3', effort: 'low' }, before + 1); await settle(); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3-mini', '那一页是换之前去读的');
  w.models.hear({ model: 'pump-3', effort: 'low' }, Date.now() + 1); await settle(); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3 low', '换过以后读的才算');
});
await test('那台刚开通、菜单重新露出来：盖着的时候没读到的，再问一遍就写得出是哪个；手上留着的也不算，照那台现在答的', async () => {
  let opened = false; const w = mounted({ read: async () => (opened ? { ok: true, data: { current: USES, models: [PUMP, MINI] } } : { ok: false, unavailable: false, text: '这台还没开通换模型，或者收回了。' }) });
  await w.load(); assert.equal(w.state.catalog.ok, false); assert.equal(w.models.face.getSnapshot(), undefined);
  opened = true; await settle(); assert.equal(w.reads.length, 1, '没人叫它，不会自己再问'); w.models.renew(); await settle();
  assert.equal(w.reads.length, 2); assert.equal(w.state.catalog.ok, true); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3 low');
  w.off(); await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' }); w.models.on('llm/models-updated', () => void w.load());
  w.models.renew(); await settle(); assert.equal(w.reads.length, 3); assert.equal(shown(w.models.face.getSnapshot()), 'pump-3 low');
});
await test('窗口关了：正在问的停下，不再叫它来拿目录；别的名字的消息不理', async () => {
  const w = mounted(); let other = 0; w.models.on('synthetic/other', () => other++); await w.load();
  await w.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' }); await settle(); assert.equal(other, 0);
  w.models.dispose(); assert.equal(w.reads[0].aborted, true); w.state.catalog = null; w.models.hear({ model: 'pump-3', effort: 'high' }, Date.now() + 9); await settle(); assert.equal(w.state.catalog, null);
  const gone = mounted(); await gone.load(); gone.off(); gone.state.catalog = null; await gone.models.remote.selectModel({ provider: 'workshop', model: 'pump-3-mini' }); await settle(); assert.equal(gone.state.catalog, null);
});

console.log('三、开通：要他点哪几样，点到哪了');
const DAY = 86_400_000, at = (days) => new Date(NOON + days * DAY).toISOString();
await test('要他点哪几样：他来开的那一样最前；换模型那份、看文件那份，没有才跟着要；早就有的那份快到期了、没记几时到期的，一起续上；没告诉他的不要', () => {
  const row = (more, first = 'hands') => toOpen({ id: 'peer_a', address: '', url: '', paired: true, ...more }, first, NOON);
  assert.deepEqual(row({ hands: false, files: false, until: null }), ['hands', 'files', 'sessions']);
  assert.deepEqual(row({ hands: false, files: false, until: null }, 'files'), ['files', 'hands', 'sessions']);
  assert.deepEqual([row({ hands: true, files: false, until: at(300) }, 'files'), row({ hands: false, files: true, until: at(300) }), row({ hands: true, files: true, until: at(300) }), row({})], [['files'], ['hands'], ['hands'], ['hands']], '收回了、市场还不知道的，照样要他来开的那一样');
  assert.deepEqual([row({ until: at(59) }), row({ until: at(61) }), row({ until: at(-1) })], [['hands', 'sessions'], ['hands'], ['hands', 'sessions']]);
  assert.deepEqual([row({ hands: true, files: false, until: at(300) }, 'handed'), row({ hands: false, files: true, until: null }, 'handed')], [['handed'], ['handed', 'hands', 'sessions']], '连亲手交的一起看的那份，比只看文件夹的大，两份不一起要');
  assert.deepEqual(row({ hands: false, files: false, deputy: false, until: null }, 'deputy'), ['deputy'], '开通代办加轮只单独要 deputy，不顺带捆绑别的委托');
});
/** 市场那一头：要一样给一个号；点没点由 answer 定 */
let n = 0, answer = {};
const MARKET = async ({ action, use, node, handle }) => {
  if (action === 'start') { const no_ = answer[`start ${use}`]; if (no_) return no_; n++; return [200, { ok: true, handle: `h${n}-${use}`, code: `CODE-${n}`, expires_at: 'synthetic', url: `http://${node}.example/__dsh_a2a_nexus/?pairing=p${n}` }]; }
  const how = answer[use]; return typeof how === 'function' ? how(handle) : how ?? [200, { state: 'waiting' }];
};
const states = (node) => opening.get(node).map((w) => `${w.use} ${w.state}`), polls = () => got.filter((x) => x.action === 'poll');
const open = async (node, uses = ['hands', 'files', 'sessions']) => { start(MARKET); await askFor(node, uses); };
await test('一样一样要，照那台页面上的先后摆；给他要对的短码和去点的地址；要什么由服务端定，这里只说是哪一样', async () => {
  answer = {}; const steps = [], off = opening.subscribe(() => steps.push(states('peer_1').join('，'))); await open('peer_1', ['sessions', 'hands', 'files']); off();
  assert.equal(steps[0], 'hands asking，files asking，sessions asking'); assert.deepEqual(states('peer_1'), ['hands waiting', 'files waiting', 'sessions waiting']);
  assert.deepEqual(got, ['sessions', 'hands', 'files'].map((use) => ({ to: '/api/node-sessions/pair', action: 'start', use, node: 'peer_1' })));
  const [hands] = opening.get('peer_1'); assert.match(hands.code, /^CODE-/); assert.match(hands.url, /^http:\/\/peer_1\.example\/__dsh_a2a_nexus\/\?pairing=/);
  assert.equal(steps.length, 4, '收了订阅的不再叫');
});
await test('正在等他点的不重复要：再点一次「开通换模型」，还是那几个短码', async () => {
  const before = opening.get('peer_1'); await open('peer_1'); assert.deepEqual(got, []); assert.deepEqual(opening.get('peer_1'), before);
});
await test('每两秒半问一遍点了没有；开通了的多一个数；点了「拒绝」的写明；都有了结果就不问了', async () => {
  const count = opening.count(); start(MARKET); await later(2_400); assert.equal(polls().length, 0); await later(100); assert.deepEqual(polls().map((x) => x.use), ['hands', 'files', 'sessions']); assert.match(polls()[0].handle, /-hands$/);
  answer = { hands: [200, { state: 'approved' }], files: [200, { state: 'denied' }] }; await later(2_500); assert.deepEqual(states('peer_1'), ['hands approved', 'files denied', 'sessions waiting']); assert.equal(opening.count(), count + 1);
  start(MARKET); answer = { sessions: [200, { state: 'approved' }] }; await later(2_500); assert.deepEqual(polls().map((x) => x.use), ['sessions']); assert.equal(opening.count(), count + 2);
  start(MARKET); await later(60_000); assert.deepEqual(got, []);
});
await test('从那台的页面回来的那一下，马上问；正在问着的不再问一遍', async () => {
  answer = {}; await open('peer_2', ['hands']); start(MARKET); for (const run of seen) run(); await settle(); assert.equal(polls().length, 1);
  await later(2_400); assert.equal(polls().length, 1, '下一遍从这一遍问完了算'); await later(100); assert.equal(polls().length, 2);
  document.visibilityState = 'hidden'; for (const run of seen) run(); await settle(); assert.equal(polls().length, 2, '是走开，不是回来'); document.visibilityState = 'visible';
  let let_go; answer = { hands: () => new Promise((r) => { let_go = () => r([200, { state: 'waiting' }]); }) }; for (const run of seen) run(); for (const run of seen) run(); await settle(); assert.equal(polls().length, 3); let_go(); answer = {}; await settle();
});
await test('过了时间的：那台忘了、市场不认这个号、十分钟没点，都写「不算了」，再要一次是新的', async () => {
  for (const [i, how] of [[404, { code: 'owner_hands_not_found', error: '市场重启过' }], [200, { state: 'expired' }], [200, { state: 'not-found' }]].entries()) {
    const node = `peer_3${i}`; answer = {}; await open(node, ['hands']); answer = { hands: how }; await later(2_500); assert.deepEqual(states(node), ['hands gone'], JSON.stringify(how));
  }
  answer = {}; await open('peer_4', ['hands']); const [{ code }] = opening.get('peer_4'); await later(9 * 60_000); assert.deepEqual(states('peer_4'), ['hands waiting']); await later(61_000); await later(2_500); assert.deepEqual(states('peer_4'), ['hands gone']);
  await open('peer_4', ['hands']); assert.deepEqual(states('peer_4'), ['hands waiting']); assert.notEqual(opening.get('peer_4')[0].code, code);
  answer = { hands: [200, { state: 'approved' }] }; await later(2_500);
});
await test('领的时候：没登录、不是他本人、凭据库锁着的，写清楚不再等；一时没应答的接着问', async () => {
  const at = async (node, how) => { answer = {}; await open(node, ['hands']); answer = { hands: how }; await later(2_500); const [w] = opening.get(node); return [w.state, w.text]; };
  assert.deepEqual(await at('peer_5', no(401, 'node_session_login_required')), ['failed', '登录过期了，重新登录后再看。']);
  assert.deepEqual(await at('peer_6', no(403, 'owner_hands_owner_required', '只有属主本人能开通。')), ['failed', '只有属主本人能开通。']);
  assert.deepEqual(await at('peer_7', no(503, 'owner_hands_vault_unavailable', '凭据库没解锁')), ['failed', '市场的凭据库锁着，收不进来。到「凭据库」解锁以后，再要一次。']);
  assert.deepEqual(await at('peer_8', no(502, 'owner_hands_pairing_failed')), ['waiting', undefined]); assert.deepEqual(await at('peer_9', '断'), ['waiting', undefined]);
  answer = { hands: [200, { state: 'approved' }] }; await later(2_500); assert.deepEqual([states('peer_8'), states('peer_9')], [['hands approved'], ['hands approved']]);
});
await test('头一样没要成：写为什么，后面的不要了，免得他白去点一趟；是后面的没要成，别的照样要', async () => {
  answer = { 'start hands': no(409, 'owner_hands_node_version', '那台的 A2A-NET 还没升级，还给不了这一样') }; await open('peer_10');
  assert.deepEqual(got.map((x) => x.use), ['hands']); assert.deepEqual(opening.get('peer_10'), [{ use: 'hands', state: 'failed', text: '那台的 A2A-NET 还没升级，还给不了这一样' }]);
  answer = { 'start files': '断' }; await open('peer_11'); assert.deepEqual(states('peer_11'), ['hands waiting', 'files failed', 'sessions waiting']); assert.equal(opening.get('peer_11')[1].text, '连不上市场，再要一次。');
  answer = { 'start files': no(502, 'session_files_pairing_failed') }; await askFor('peer_11', ['files']); assert.equal(opening.get('peer_11')[1].text, '那台没应答，过一会儿再要一次。');
  answer = {}; start(MARKET); await askFor('peer_11', ['files']); assert.deepEqual(got.filter((x) => x.action === 'start').map((x) => x.use), ['files']); assert.deepEqual(states('peer_11'), ['hands waiting', 'files waiting', 'sessions waiting'], '只再要没成的那一样，还摆在原来的位置');
});
await test('小窗关了：有了结果的收掉，等他点的接着问，点了照样开通；问的工夫里又要了一次的，先问的那一答不算', async () => {
  answer = { files: [200, { state: 'denied' }] }; await later(2_500); opening.close('peer_11'); assert.deepEqual(states('peer_11'), ['hands waiting', 'sessions waiting']);
  const count = opening.count(); answer = { hands: [200, { state: 'approved' }], sessions: [200, { state: 'approved' }] }; await later(2_500); assert.equal(opening.count(), count + 2); opening.close('peer_11'); assert.deepEqual(opening.get('peer_11'), []);
  answer = {}; await open('peer_12', ['hands']); let let_go; answer = { hands: () => new Promise((r) => { let_go = () => r([200, { state: 'denied' }]); }) }; await later(2_500);
  opening.get('peer_12'); start(MARKET); const [w] = opening.get('peer_12'); answer = { ...answer }; const again = { ...w, handle: 'h-new', code: 'CODE-NEW' };
  // 又要了一次：手上换成了新的号
  await askFor('peer_12', ['hands']); assert.deepEqual(got, []); Object.assign(w, again); let_go(); await settle(); assert.deepEqual(states('peer_12'), ['hands waiting']);
  answer = { hands: [200, { state: 'approved' }] }; await later(2_500);
});

console.log(`\nsession-model-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
