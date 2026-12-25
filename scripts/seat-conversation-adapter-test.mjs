#!/usr/bin/env node
/**
 * #1107 D2 适配层：市场的席位会话读页 → `sessions` 服务 → 官方的拼装器（`ui-conversation`）和消息列表（`ui-chat`）。
 * 两个都是安装下来的上游产物（`lib/client.js`），不是仿的：哪条算一句话、先后怎么排由它们自己定；这里不画，组件库打了桩。
 * 最后一段核 dsh-theme.css：上游读的颜色、字号、间距都有着落。全部合成数据。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UNTIMED } from '../web/src/cordis-shell/seat-conversation/events.ts';
import { align, createSeatSessions } from '../web/src/cordis-shell/seat-conversation/sessions.ts';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.error(`  ✗ ${name}: ${err?.stack ?? err}`); }
}

const req = createRequire(join(resolve('web'), 'package.json'));
const load = async (spec) => import(pathToFileURL(req.resolve(spec)).href);

/** 照浏览器里的装载协议拿到上游产物的导出 */
async function loadClients(...ids) {
  const node = () => ({ setAttribute() {}, appendChild() {}, remove() {}, style: {}, dataset: {} });
  const factories = new Map();
  globalThis.window = { __ModuleLoader__: { load: (entry) => factories.set(entry.id, entry.factory) } };
  globalThis.document = { createElement: node, querySelector: () => null, head: node() };
  for (const id of ids) await load(`${id}/client`);
  const cjs = async (spec) => { const m = await load(spec); return m.default && typeof m.default === 'object' ? { ...m.default, ...m } : m; };
  const modules = {
    '@deepseek-ai/cordis': await load('@deepseek-ai/cordis'),
    '@deepseek-ai/dsh-client-store': await load('@deepseek-ai/dsh-client-store'),
    '@deepseek-ai/dsh-client-ui-slots': await load('@deepseek-ai/dsh-client-ui-slots'),
    '@deepseek-ai/dsh-client-ui-primitives': new Proxy({}, { get: (_t, k) => (k === '__esModule' ? false : () => null) }),
    '@tanstack/react-virtual': await load('@tanstack/react-virtual'),
    react: await cjs('react'), 'react-dom': await cjs('react-dom'), 'react/jsx-runtime': await cjs('react/jsx-runtime'), zod: await load('zod'),
  };
  const require = Object.assign((spec) => { if (!(spec in modules)) throw new Error('unexpected require: ' + spec); return modules[spec]; }, { asset: () => 'data:,' });
  return ids.map((id) => factories.get(id)(require));
}

const [{ UiConversation }, Chat] = await loadClients('@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-ui-chat');
const { Context, Service } = await load('@deepseek-ai/cordis');

const TOTAL = 6;
const ENTRIES = Array.from({ length: TOTAL }, (_, i) => ({ i, role: i % 2 ? 'assistant' : 'user', text: `合成第 ${i} 条` }));
const page = (from, to) => ({ messages: ENTRIES.slice(from, to), from, to, total: TOTAL, stale: false });
function fakeSource() {
  const calls = [];
  const source = {
    calls,
    problem: null,
    gate: null,
    readPage: async (before) => {
      calls.push(['read', before]);
      if (source.gate) await source.gate;
      if (source.problem) return { messages: [], from: 0, to: 0, total: 0, stale: true, problem: source.problem };
      const to = before ?? TOTAL;
      // 往前翻时多要一条重叠的，所以多给一条
      return page(Math.max(0, to - (before === undefined ? 2 : 3)), to);
    },
    send: async (text, mode) => { calls.push(['send', mode, text]); return { ok: true, data: 'ok' }; },
    stop: async () => { calls.push(['stop']); return { ok: true, data: source.stopText ?? 'ok' }; },
  };
  return source;
}

const still = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });
/** 消息列表装上时还要的服务：这里不画，也不登记界面，给空的 */
const UNUSED = {
  slots: { inject() {}, register: () => () => {}, registerFactory: () => () => {} }, locale: { register: () => () => {}, bind: () => (key) => key }, uiSession: { provide() {} },
  configForms: { get: () => still({ value: undefined }) }, connection: { state: still(undefined) }, remote: {}, 'remote.session': {}, sidebarRight: {}, fileDrag: {}, uiWorkspace: {},
};

/** 起一份：Cordis 上下文 + 适配层 + 上游的拼装器和消息列表 */
async function open(extra = {}) {
  const root = new Context();
  const datasource = fakeSource();
  let made = null;
  const fiber = root.plugin({
    name: 'wm.test.seat-conversation',
    apply(ctx) {
      const seat = createSeatSessions({ sessionId: 'seat-1', datasource, scope: ctx, ...extra });
      for (const [name, value] of Object.entries({ sessions: seat.sessions, ...UNUSED })) ctx.provide(name, value);
      const ui = new UiConversation(ctx, seat.sessions);
      made = { seat, ui, list: ctx.plugin({ name: 'wm.test.ui-chat', inject: Chat.inject, apply: Chat.apply }) };
    },
  });
  await fiber.await();
  assert.ok(made, '插件没装起来');
  await made.list.await();
  const chat = made.ui.binding('seat-1').target('chat');
  chat.subscribe(() => {});
  /** 列表里从上到下的几条；每一轮前后那两条不写字的不算 */
  const rows = () => { const now = chat.getSnapshot(); return (now?.order ?? []).map((key) => now.nodes.get(key)).filter((n) => !n.kind.startsWith('turn-')); };
  const texts = () => rows().map((n) => `${n.kind}:${(n.data.blocks ?? n.data.content)[0].text}`);
  return { ...made, root, datasource, rows, texts, snap: () => made.seat.binding.session.getSnapshot(), close: async () => { made.seat.dispose(); await fiber.dispose(); } };
}
/** 会话里有了的那几句，晚一帧才从清单里撤 */
const frame = () => new Promise((r) => setTimeout(r, 5));
const want = (from, to) => ENTRIES.slice(from, to).map((e) => `${e.role === 'user' ? 'user' : 'assistant-step'}:${e.text}`);

console.log('一、读');
await test('读最新页：上游拼装器拼出一条用户消息、一条回复，顺序对', async () => {
  const s = await open();
  // 取值照上游的 OpenState（cold / loading / open / error），组件按它决定画哪个阶段
  assert.equal(s.seat.binding.session.getSnapshot().openState, 'loading');
  await s.seat.refresh();
  assert.deepEqual(s.texts(), want(4, 6));
  const snap = s.seat.binding.session.getSnapshot();
  assert.equal(snap.openState, 'open');
  assert.equal(snap.hasMore, true);
  assert.equal(snap.running, false);
  await s.close();
});
await test('读更早的页接在前面，读到头以后不再请求', async () => {
  const s = await open();
  await s.seat.refresh();
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(s.texts(), want(2, 6));
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(s.texts(), want(0, 6));
  assert.equal(s.seat.binding.session.getSnapshot().hasMore, false);
  const n = s.datasource.calls.length;
  await s.seat.binding.session.loadOlder();
  assert.equal(s.datasource.calls.length, n);
  await s.close();
});
await test('loadThrough 一直往前读到包含那个序号', async () => {
  const s = await open();
  await s.seat.refresh();
  await s.seat.binding.session.loadThrough(1);
  assert.deepEqual(s.texts(), want(0, 6));
  await s.close();
});
await test('没权限或席位没了：已经显示的内容清掉，状态是 error 并带原因', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.problem = { text: '当前看不到这个席位的会话', unavailable: true };
  await s.seat.refresh();
  assert.deepEqual(s.texts(), []);
  const snap = s.seat.binding.session.getSnapshot();
  assert.equal(snap.openState, 'error');
  assert.match(snap.openError.message, /看不到这个席位/);
  await s.close();
});
await test('一时连不上：已经显示的留着，写明原因，读到了就收起；一句都还没读到过的才算没打开', async () => {
  const s = await open();
  const problem = { text: '暂时连不上市场', unavailable: false };
  s.datasource.problem = problem;
  await s.seat.refresh();
  assert.deepEqual([s.snap().openState, s.snap().openError?.message, s.snap().readError], ['error', '暂时连不上市场', null]);
  s.datasource.problem = null;
  await s.seat.refresh();
  assert.deepEqual([s.snap().openState, s.snap().openError], ['open', null]);
  s.datasource.problem = problem;
  await s.seat.refresh();
  assert.deepEqual(s.texts(), want(4, 6));
  assert.deepEqual([s.snap().openState, s.snap().readError?.message], ['open', '暂时连不上市场']);
  s.datasource.problem = null;
  await s.seat.refresh();
  assert.equal(s.snap().readError, null);
  await s.close();
});
await test('谁说的、宿主插的提示：一句话带着名字和来历，连着的几条提示合成一条', async () => {
  const s = await open();
  const said = ['[来源：属主授权的运维 CLI · 运维席 · queue]\n看一下磁盘', '<system-reminder>几点了</system-reminder>', '[A2A nudge] 有一条回执没确认'];
  s.datasource.readPage = async () => ({ messages: said.map((text, i) => ({ i, role: 'user', text })), from: 0, to: 3, total: 3, stale: false });
  await s.seat.refresh();
  assert.deepEqual(s.texts(), ['user:看一下磁盘', 'context:<system-reminder>几点了</system-reminder>\n\n[A2A nudge] 有一条回执没确认']);
  const [words, notes] = s.rows().map((n) => n.data.source);
  assert.deepEqual([words.who, words.origin, notes.kind], ['运维席', '[来源：属主授权的运维 CLI · 运维席 · queue]', '2 条']);
  await s.close();
});
await test('读更早页还没回来时又重读了一遍：内容没断，那一页照接；整窗换掉了，迟到的那页就不要了', async () => {
  for (const replaced of [false, true]) {
    const s = await open();
    await s.seat.refresh();
    let release;
    s.datasource.gate = new Promise((r) => { release = r; });
    const older = s.seat.binding.session.loadOlder();
    s.datasource.gate = null;
    if (replaced) arrive(s, '换过日志以后的第一句');
    await s.seat.refresh();
    release();
    await older;
    assert.deepEqual(s.texts(), replaced ? ['user:换过日志以后的第一句'] : want(2, 6));
    assert.deepEqual([s.snap().loadingOlder, s.snap().historyLoadStatus], [false, 'idle']);
    await s.close();
  }
});

/** 一份会长的会话：log 是全部消息，节点只看得到第 skip 条起的（日志太大时它只读末尾一段，编号从那一段头上算起） */
function growing(s, count) {
  const log = Array.from({ length: count }, (_, k) => ({ role: k % 2 ? 'assistant' : 'user', text: `合成长会话 ${k}`, time: 1_790_000_000_000 + k }));
  const state = { log, skip: 0, size: 4 };
  s.datasource.readPage = async (before) => {
    s.datasource.calls.push(['read', before]);
    const seen = log.slice(state.skip), to = Math.min(before ?? seen.length, seen.length), from = Math.max(0, to - state.size);
    return { messages: seen.slice(from, to).map((m, k) => ({ ...m, i: from + k })), from, to, total: seen.length, stale: false };
  };
  state.say = (n) => { for (let k = 0; k < n; k++) log.push({ role: 'assistant', text: `合成长会话 ${log.length}`, time: 1_790_000_000_000 + log.length }); };
  return state;
}
const heard = (s) => s.texts().map((t) => Number(t.split(' ').at(-1)));
const range = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);

await test('再读一遍：多出来的接在后面，翻出来的旧内容还在；没有新的就什么都不动', async () => {
  const s = await open();
  const chat = growing(s, 10);
  await s.seat.refresh();
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(heard(s), range(3, 10));
  chat.say(2);
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(3, 12));
  assert.equal(s.seat.binding.eventSource.getSnapshot().change.kind, 'append');
  const { revision } = s.seat.binding.eventSource.getSnapshot();
  await s.seat.refresh();
  assert.equal(s.seat.binding.eventSource.getSnapshot().revision, revision);
  await s.close();
});
await test('节点的编号往后挪了（日志太大只读末尾）：照内容对上，不重不漏，往前翻也接得上', async () => {
  const s = await open();
  const chat = growing(s, 30);
  chat.skip = 10;
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(26, 30));
  chat.say(2); chat.skip = 15;
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(26, 32));
  chat.skip = 17; // 两次读之间又挪了
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(heard(s), range(25, 32));
  while (s.seat.binding.session.getSnapshot().hasMore) await s.seat.binding.session.loadOlder();
  assert.deepEqual(heard(s), range(17, 32), '翻到节点还看得到的最早一条为止');
  await s.close();
});
await test('中间隔了一整页以上、或者会话换了日志：整窗换成最新一页，不把接不上的拼在一起', async () => {
  const s = await open();
  const chat = growing(s, 10);
  await s.seat.refresh();
  chat.say(9);
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(15, 19));
  chat.log.splice(0, chat.log.length - 1);
  chat.log[0] = { role: 'user', text: '合成长会话 900', time: 1 };
  await s.seat.refresh();
  assert.deepEqual(heard(s), [900]);
  await s.close();
});
await test('往前翻时编号挪得多，要来的一页全是手上已有的：照新编号再要一次，不让人白点', async () => {
  const s = await open();
  const chat = growing(s, 30);
  await s.seat.refresh();
  chat.skip = 12;
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(heard(s), range(23, 30));
  assert.equal(s.seat.binding.session.getSnapshot().historyLoadStatus, 'idle');
  await s.close();
});
await test('往前翻时会话换了日志：接不上的那页不拼进来，下次重读再整窗换', async () => {
  const s = await open();
  const chat = growing(s, 30);
  await s.seat.refresh();
  chat.log.forEach((m, k) => { m.text = `合成长会话 ${k + 500}`; });
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(heard(s), range(26, 30));
  assert.equal(s.seat.binding.session.getSnapshot().historyLoadStatus, 'error');
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(526, 530));
  await s.close();
});
await test('对位只认每一条都一样：同一句话说了两遍，靠前后几条分得开', async () => {
  const m = (i, text) => ({ i, role: 'user', text });
  const held = [m(5, '继续'), m(6, '甲'), m(7, '继续'), m(8, '乙')];
  assert.equal(align(held, [m(2, '继续'), m(3, '乙'), m(4, '丙')], 0), 5);
  assert.equal(align(held, [m(7, '继续'), m(8, '乙')], 0), 0);
  assert.equal(align(held, [m(7, '继续'), m(8, '丁')], 0), null);
  assert.equal(align([], [m(0, '甲')], 0), null);
  assert.equal(align(held, [], 0), null);
});
await test('往前翻：读回来先放着，消息列表说接才接；放着的时候又来了新的，两头都在', async () => {
  const s = await open(), { session } = s.seat.binding;
  const chat = growing(s, 12);
  await s.seat.refresh();
  await session.loadOlder({ deferConsumption: true });
  assert.deepEqual([s.snap().historyLoadStatus, s.snap().hasMore, heard(s)], ['pendingConsumption', true, range(8, 12)]);
  const reads = s.datasource.calls.length;
  await session.loadOlder({ deferConsumption: true });
  assert.equal(s.datasource.calls.length, reads, '手上还有一页没接，不再去要');
  chat.say(1);
  await s.seat.refresh();
  assert.equal(session.consumeOlder(), true);
  assert.deepEqual([s.snap().historyLoadStatus, heard(s)], ['idle', range(5, 13)]);
  assert.equal(session.consumeOlder(), false);
  await s.close();
});
await test('放着的一页还没接，会话换了日志：那一页不要了', async () => {
  const s = await open(), { session } = s.seat.binding;
  const chat = growing(s, 12);
  await s.seat.refresh();
  await session.loadOlder({ deferConsumption: true });
  chat.log.forEach((m, k) => { m.text = `合成长会话 ${k + 500}`; });
  await s.seat.refresh();
  assert.equal(session.consumeOlder(), false);
  assert.deepEqual([s.snap().historyLoadStatus, heard(s)], ['idle', range(508, 512)]);
  await s.close();
});
await test('往前翻没读到：写成没成，已经显示的不动，再点一次还能读', async () => {
  const s = await open(), { session } = s.seat.binding;
  await s.seat.refresh();
  s.datasource.problem = { text: '节点没应答', unavailable: false };
  await session.loadOlder({ deferConsumption: true });
  assert.deepEqual([s.snap().historyLoadStatus, s.snap().loadingOlder, s.snap().hasMore, s.texts()], ['error', false, true, want(4, 6)]);
  s.datasource.problem = null;
  await session.loadOlder({ deferConsumption: true });
  assert.equal(session.consumeOlder(), true);
  assert.deepEqual(s.texts(), want(2, 6));
  await s.close();
});
await test('消息带着时间；节点没给时间的：人说的没有，它说的带上记号，页面凭它不写成 1970 年', async () => {
  const s = await open();
  growing(s, 2);
  await s.seat.refresh();
  const times = (one) => one.rows().map((n) => [n.data.time, (n.data.finalNode ?? n.data).messageId]);
  assert.deepEqual(times(s), [[1_790_000_000_000, 'seat-1:0'], [1_790_000_000_001, 'seat-1:1']]);
  await s.close();
  const t = await open();
  await t.seat.refresh();
  assert.deepEqual(times(t), [[undefined, `seat-1:4${UNTIMED}`], [0, `seat-1:5${UNTIMED}`]]);
  await t.close();
});

console.log('二、写');
await test('插话和排队原样交给接口，发完重读', async () => {
  const s = await open();
  for (const mode of ['steer', 'queue']) {
    const r = await s.seat.binding.session.prompt([{ type: 'text', text: '合成输入' }], mode);
    assert.equal(r.ok, true);
  }
  assert.deepEqual(s.datasource.calls.filter((c) => c[0] === 'send'), [['send', 'steer', '合成输入'], ['send', 'queue', '合成输入']]);
  assert.equal(s.datasource.calls.at(-1)[0], 'read');
  await s.close();
});
await test('带图片或附件的发送被拒，一个请求都不发', async () => {
  const s = await open();
  const r = await s.seat.binding.session.prompt([{ type: 'text', text: 'a' }, { type: 'image' }], 'queue');
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'seat/unsupported');
  assert.equal(s.datasource.calls.length, 0);
  await s.close();
});
await test('停止的结果原话带回来（停了、还是本来就没在跑）', async () => {
  const s = await open();
  s.datasource.stopText = '当前没有可停止的轮次。';
  const out = await s.seat.binding.session.cancel();
  assert.deepEqual(out, { ok: true, value: { accepted: true, text: '当前没有可停止的轮次。' } });
});

await test('发送失败时给对话组件的是它要的形状 { error }，刷新成功后收掉', async () => {
  const s = await open();
  await s.seat.refresh();
  const state = () => s.seat.binding.session.getSnapshot().promptError;
  s.datasource.send = async () => ({ ok: false, text: '未收到操作结果，请先刷新会话确认。', unavailable: true });
  await s.seat.binding.session.prompt([{ type: 'text', text: '甲' }], 'queue');
  // 上游：const { error } = promptError; error.code …
  assert.deepEqual(state(), { error: { code: 'seat/action-failed', message: '未收到操作结果，请先刷新会话确认。' } });
  await s.seat.refresh();
  assert.equal(state(), null);
  await s.seat.binding.session.prompt([{ type: 'image' }], 'queue');
  assert.equal(typeof state()?.error?.code, 'string');
});

await test('页面自己定时重读：没发成的那句提示留着，人还没看到', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.send = async () => ({ ok: false, text: '没收到答复', unavailable: false });
  await s.seat.binding.session.prompt([{ type: 'text', text: '甲' }], 'queue');
  await s.seat.refresh(true);
  assert.equal(s.seat.binding.session.getSnapshot().promptError.error.message, '没收到答复');
  s.datasource.send = async () => ({ ok: true, data: 'ok' });
  await s.seat.binding.session.prompt([{ type: 'text', text: '乙' }], 'queue');
  assert.equal(s.seat.binding.session.getSnapshot().promptError, null);
  await s.close();
});
await test('在不在跑由页面告诉它', async () => {
  const s = await open();
  const running = () => s.seat.binding.session.getSnapshot().running;
  assert.equal(running(), false);
  s.seat.setRunning(true);
  assert.equal(running(), true);
  s.seat.setRunning(false);
  assert.equal(running(), false);
  await s.close();
});
await test('上游经服务找回来的上下文认得出是这个会话（它的停止按钮就走这条），别处来的不认', async () => {
  const s = await open();
  class Probe extends Service {
    constructor(ctx) { super(ctx, 'probe'); }
    who() { return [s.seat.sessions.scopeOf(this.ctx), s.seat.sessions.sessionOf(this.ctx) === s.seat.binding.session]; }
  }
  await s.root.plugin(Probe).await();
  assert.deepEqual(s.seat.sessions.scope('seat-1').get('probe').who(), ['seat-1', true]);
  assert.deepEqual(s.root.get('probe').who(), [undefined, false]);
  assert.equal(s.seat.sessions.scopeOf(null), undefined);
  await s.close();
});
await test('停之前先问：没点头就不发停止，点了头才发', async () => {
  let yes = false;
  const s = await open({ confirmStop: async () => yes });
  await s.seat.binding.session.cancel();
  assert.equal(s.datasource.calls.filter((c) => c[0] === 'stop').length, 0);
  yes = true;
  await s.seat.binding.session.cancel();
  assert.equal(s.datasource.calls.filter((c) => c[0] === 'stop').length, 1);
  await s.close();
});

await test('选了发送方式就按选的发（输入框自己总说排队）；没选就照它说的', async () => {
  let chosen;
  const s = await open({ sendMode: () => chosen });
  const say = (text) => s.seat.binding.session.prompt([{ type: 'text', text }], 'queue');
  await say('甲'); chosen = 'steer'; await say('乙'); chosen = 'queue'; await say('丙');
  assert.deepEqual(s.datasource.calls.filter((c) => c[0] === 'send'), [['send', 'queue', '甲'], ['send', 'steer', '乙'], ['send', 'queue', '丙']]);
});

/** 发出去的话还没在会话里出现时列出来的那份清单 */
const sentOf = (s) => s.snap().pendingSubmissions.map((m) => `${m.placement}:${m.text}`);
const say = (s, text, mode = 'queue', id = undefined) => s.seat.binding.session.prompt([{ type: 'text', text }], mode, undefined, id);
/** 让接口的下一次读多出几条用户消息（节点可能在正文前加一行代输入标记） */
function arrive(s, ...texts) {
  const base = s.datasource.readPage;
  const added = texts.map((text, k) => ({ i: TOTAL + k, role: 'user', text }));
  s.datasource.readPage = async (before) => (before === undefined ? { messages: added, from: TOTAL, to: TOTAL + added.length, total: TOTAL + added.length, stale: false } : base(before));
}

await test('发成功的话先列出来，写明排队还是插话；在会话里出现以后换成会话里的那一条', async () => {
  const s = await open();
  await s.seat.refresh();
  s.seat.setRunning(true);
  await say(s, '请对一下账'); await say(s, '先停一下', 'steer');
  assert.deepEqual(sentOf(s), ['queued:请对一下账', 'steering:先停一下']);
  const { requestId } = s.snap().pendingSubmissions[1];
  arrive(s, '[代输入]\n先停一下');
  await s.seat.refresh();
  assert.equal(s.rows().at(-1).data.source.rpcId, requestId, '消息列表凭这个编号认出是同一句，中间不会画成两句');
  await frame();
  assert.deepEqual(sentOf(s), ['queued:请对一下账']);
});
await test('它闲着的时候说的不算排队，接在最后一句后面', async () => {
  const s = await open();
  await s.seat.refresh();
  await say(s, '请对一下账');
  assert.deepEqual(sentOf(s), ['transcript:请对一下账']);
});
await test('节点怎么答的，留到那句话出现为止；排上队的由那一行自己写；当场照办了的不列，答的那句留到下一次说', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.send = async () => ({ ok: true, data: '已叫醒它。' });
  await say(s, '甲');
  assert.equal(s.snap().receipt, '已叫醒它。');
  arrive(s, '甲');
  await s.seat.refresh(true); await frame();
  assert.deepEqual([s.snap().receipt, sentOf(s)], [null, []]);
  s.datasource.send = async () => ({ ok: true, data: '已放行。', decision: true });
  await say(s, '/放行');
  await s.seat.refresh(true); await frame();
  assert.deepEqual([s.snap().receipt, sentOf(s)], ['已放行。', []]);
  s.seat.setRunning(true);
  s.datasource.send = async () => ({ ok: true, data: '已加入队列。' });
  await say(s, '乙');
  assert.deepEqual([s.snap().receipt, sentOf(s)], [null, ['queued:乙']]);
});
await test('发成了才让输入框清掉草稿；没发成的留着字，好再发一次', async () => {
  const s = await open(), { session } = s.seat.binding;
  await s.seat.refresh();
  const cleared = [];
  const begin = (text) => session.beginSubmission({ onAccept: () => cleared.push(text) });
  const works = s.datasource.send;
  s.datasource.send = async () => ({ ok: false, text: '节点没应答', unavailable: false });
  await say(s, '甲', 'queue', begin('甲').requestId);
  assert.deepEqual(cleared, []);
  s.datasource.send = works;
  const { requestId } = begin('乙');
  await say(s, '乙', 'queue', requestId);
  assert.deepEqual([cleared, s.snap().pendingSubmissions.map((m) => m.requestId)], [['乙'], [requestId]]);
  const left = begin('丙'); left.abandon();
  await say(s, '丙', 'queue', left.requestId);
  assert.deepEqual(cleared, ['乙'], '放弃了的不再去动输入框');
});

await test('同一句发两遍，会话里出现一次只撤一条；再读一遍同样的内容不会把另一条也撤掉', async () => {
  const s = await open();
  await s.seat.refresh();
  await say(s, '继续'); await say(s, '继续');
  arrive(s, '继续');
  await s.seat.refresh(); await s.seat.refresh(); await frame();
  assert.deepEqual(sentOf(s), ['transcript:继续']);
});

await test('发之前就在会话里的同样的话不算数', async () => {
  const s = await open();
  await s.seat.refresh();
  await say(s, '合成第 4 条');
  await s.seat.refresh(); await frame();
  assert.deepEqual(sentOf(s), ['transcript:合成第 4 条']);
});

await test('没发成的不列；看不到会话了连清单一起清掉', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.send = async () => ({ ok: false, text: '节点没有批准', unavailable: false });
  await say(s, '甲');
  assert.deepEqual(sentOf(s), []);
  s.datasource.send = async () => ({ ok: true, data: 'ok' });
  await say(s, '乙');
  assert.deepEqual(sentOf(s), ['transcript:乙']);
  s.datasource.problem = { text: '看不到了', unavailable: true };
  await s.seat.refresh();
  assert.deepEqual(sentOf(s), []);
});

await test('清单里记的是实际发出去的方式：选了「发给当前轮」就记发给当前轮', async () => {
  const s = await open({ sendMode: () => 'steer' });
  await s.seat.refresh();
  await say(s, '插一句');
  assert.deepEqual(sentOf(s), ['steering:插一句']);
});

await test('停止走接口的 stop；改名、改队列、读附件如实说不支持', async () => {
  const s = await open();
  assert.equal((await s.seat.binding.session.cancel()).ok, true);
  assert.ok(s.datasource.calls.some((c) => c[0] === 'stop'));
  for (const call of ['rename', 'updateQueue', 'readAttachment']) assert.equal((await s.seat.binding.session[call]()).ok, false, call);
  await s.close();
});

console.log('三、边界');
await test('一份服务只认自己那个席位', async () => {
  const s = await open();
  assert.equal(s.seat.sessions.list.getSnapshot().byId['seat-1'].id, 'seat-1');
  assert.equal(s.seat.sessions.binding('other'), undefined);
  assert.equal(s.seat.sessions.scope('other'), undefined);
  assert.equal(s.seat.sessions.retainInfo('other').getSnapshot().referenceCount, 0);
  await s.close();
});
await test('关掉以后：拿不到 binding，迟到的读结果不再写进来，不再发请求', async () => {
  const s = await open();
  let release;
  s.datasource.gate = new Promise((r) => { release = r; });
  const pending = s.seat.refresh();
  const source = s.seat.binding.eventSource;
  await s.close();
  release();
  await pending;
  assert.equal(source.getSnapshot().entries.length, 0);
  assert.equal(s.seat.sessions.binding('seat-1'), undefined);
  const n = s.datasource.calls.length;
  await s.seat.refresh();
  assert.equal((await s.seat.binding.session.cancel()).ok, false);
  assert.equal(s.datasource.calls.length, n);
});

console.log('四、颜色、字号、间距');
await test('上游读的每个样式变量都有着落：它自己定义的，或者 dsh-theme.css 给的；dsh-theme.css 只用市场自己的那套', () => {
  const css = (file) => readFileSync(join('web/src', file), 'utf8'), names = (text) => new Set([...text.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
  const theme = css('cordis-shell/dsh-theme.css'), given = names(theme), read = new Map();
  for (const name of ['ui-chat', 'ui-conversation', 'ui-primitives', 'ui-context-menu', 'ui-session', 'ui-renderer', 'locale']) {
    const dir = resolve(`web/node_modules/@deepseek-ai/dsh-client-${name}/lib`);
    for (const file of readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(js|css)$/.test(f) && !f.includes('types'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      // 写了备用值的（var(--x, …)）没给也画得出来，不算
      for (const [, variable] of source.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) read.set(variable, name);
      for (const [, variable] of source.matchAll(/(--[\w-]+)\s*["'`]?\s*\]?\s*:|setProperty\(\s*["'`](--[\w-]+)/g)) given.add(variable);
      for (const [, variable] of source.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)) given.add(variable);
    }
  }
  assert.ok(read.size > 150, `只认出 ${read.size} 个变量：上游换了写法，这一条等于没查`);
  assert.deepEqual([...read].filter(([variable]) => !given.has(variable)), []);
  const tokens = names(css('tokens.css'));
  assert.deepEqual([...theme.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]).filter((v) => !tokens.has(v) && !given.has(v)), []);
});

console.log(`\nseat-conversation-adapter-test: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
