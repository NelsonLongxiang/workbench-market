#!/usr/bin/env node
/**
 * #1107 D2 适配层：市场读到的会话事件 → `sessions` 服务 → 官方的拼装器（`ui-conversation`）和消息列表（`ui-chat`）。
 * 两个都是安装下来的上游产物（`lib/client.js`），不是仿的：哪条算一句话、一步、一轮，先后怎么排，由它们自己定；这里不画，组件库打了桩。
 * 它交出来的文件另装一个官方的包（`ui-deliverables`），卡片画哪几张、名字认成哪个文件，也由它定。
 * 第五段核 dsh-theme.css：上游读的颜色、字号、间距都有着落。最后一段是智能体拟好的草稿怎么进输入框。全部合成数据。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createDesk, keptIn } from '../web/src/cordis-shell/seat-conversation/drafts.ts';
import { fromHere, LEFT_ROW, QUIET_ROW, seqOfRow, SEQ_SPAN, UNTIMED, wholeJson } from '../web/src/cordis-shell/seat-conversation/events.ts';
import { createSeatSessions } from '../web/src/cordis-shell/seat-conversation/sessions.ts';
import { goalBook } from '../web/src/goal-book.ts';
import { TRIED_KEY, TRIED_MOST, tryBook } from '../web/src/last-try.ts';
import { clockOf, triedText, UNALLOWED, UNSURE, UNSURE_GOAL } from '../web/src/sessions-view.ts';
import { UNSEEN_KEY, unseenIn } from '../web/src/unseen.ts';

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

const [{ UiConversation }, Chat, Cards] = await loadClients('@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-ui-chat', '@deepseek-ai/dsh-client-ui-deliverables');
const { Context, Service } = await load('@deepseek-ai/cordis');

const TOTAL = 8, T0 = 1_790_000_000_000;
// —— 市场给浏览器的事件（server/src/services/session-page.ts） ——
const words = (text, more) => ({ type: 'text', text, ...more });
const said = (seq, text, { time, from = 'user' } = {}) => ({ type: 'user/message', seq, from, ...(time === undefined ? {} : { time }), content: [words(text)] });
/** calls：[编号, 工具名, 参数, 参数被截短了没有] */
const answer = (seq, text, { time, calls = [], think } = {}) => ({ type: 'assistant/message', seq, ...(time === undefined ? {} : { time }), content: [
  ...(think ? [{ type: 'reasoning', text: think }] : []), ...(text ? [words(text)] : []),
  ...calls.map(([id, name, args, cut]) => ({ type: 'tool-call', id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args), ...(cut ? { cut } : {}) })),
] });
/** 它用「交付」交出来的文件：在调用和结果中间 */
const handed = (seq, ...files) => ({ type: 'deliverables/presented', seq, content: [], files });
const result = (seq, call, text, { time, failed, cut } = {}) => ({ type: 'tool/result', seq, call, ...(time === undefined ? {} : { time }), ...(failed ? { failed } : {}), content: [words(text, cut && { cut })] });

const LOG = Array.from({ length: TOTAL }, (_, i) => (i % 2 ? answer : said)(i, `合成第 ${i} 条`));
/** 只要两边说的话的那一页里有它：宿主插的提示（目标的每一轮、时间）、工具的结果、只调了工具没说话的都不在里面 */
const spoken = ({ type, from, content }) => (type === 'user/message' ? ['user', 'user-question-reply', 'a2a-owner-proxy', 'a2a-relay', 'peer', 'schedule'].includes(from) : type === 'assistant/message') && content.some((b) => b.type === 'text' && b.text);
/** 照节点的规矩切一段文字：长的只给开头，写明一共多长；从第几个字起要的（skip），每一段都写 */
const cutTo = (b, chars, skip) => (b.text === undefined || (skip === undefined && b.text.length <= chars) ? b
  : { ...b, text: b.text.slice(skip ?? 0, (skip ?? 0) + chars), total: b.text.length, ...((skip ?? 0) + chars < b.text.length ? { cut: true } : {}) });
/** 节点那一头：log 是这个会话的全部事件，一页至多给 size 件（真的节点也会比要的少给，一页有字数上限）；
 *  after 为真：认得「只要这一件以后的」（A2A-NET 0.8.32 起），接不上就给一整页，写明记录换过没有。不认的不理这一问，照旧给一整页。
 *  now、queued：它此刻怎样、还排着哪几句，只写在最新一页上。unseen 的几件占着一页的件数，市场不画、服务端不交出来 */
function fakeSource() {
  const calls = [], asks = [];
  const source = {
    calls, asks, log: [...LOG], size: 2, problem: null, gate: null, after: false,
    readPage: async (ask) => {
      const { before, after, limit, chars = 4000, said: talk, skip } = ask;
      calls.push(['read', before]); asks.push(ask);
      if (source.gate) await source.gate;
      if (source.problem) return { events: [], problem: source.problem };
      const seen = source.log.filter((e) => e.seq < (before ?? Infinity) && (!talk || spoken(e))), raw = seen.slice(-Math.min(limit, source.size)), events = raw.filter((e) => !e.unseen).map((e) => ({ ...e, content: e.content.filter((b) => !talk || b.type === 'text').map((b) => cutTo(b, chars, skip)) }));
      const { voice, now, queued } = source, more = { ...(voice === undefined ? {} : { voice }), ...(before === undefined && now ? { now } : {}), ...(before === undefined && queued ? { queued } : {}) };
      const page = { events, ...(seen.length > raw.length ? { next: raw[0].seq } : {}), ...more };
      if (!source.after || after === undefined || (page.next ?? 0) > after) return page;
      return raw.some((e) => e.seq === after) ? { events: events.filter((e) => e.seq > after), ...more } : { ...page, anew: true };
    },
    send: async (text, mode, _signal, hand) => { calls.push(['send', mode, text, ...(hand?.own ? ['本人'] : [])]); return source.refuse?.(hand) ?? { ok: true, data: 'ok' }; },
    stop: async () => { calls.push(['stop']); return { ok: true, data: source.stopText ?? 'ok' }; },
  };
  return source;
}

const still = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });
/** 消息列表装上时还要的服务：这里不画，也不登记界面，给空的 */
const UNUSED = {
  slots: { inject() {}, register: () => () => {}, registerFactory: () => () => {} }, locale: { register: () => () => {}, bind: () => (key) => key }, uiSession: { provide() {} },
  configForms: { get: () => still({ value: { transcriptView: 'standard', collapseTiming: 'next-input', foldedReplies: 'all' } }) }, connection: { state: still(undefined) }, remote: {}, 'remote.session': {}, sidebarRight: {}, fileDrag: {}, uiWorkspace: {},
};

/** 起一份：Cordis 上下文 + 适配层 + 上游的拼装器和消息列表。whole：像「会话」页那样，长话接着读全 */
async function open({ whole, ...extra } = {}) {
  const root = new Context();
  const datasource = Object.assign(fakeSource(), whole && { whole });
  let made = null;
  const fiber = root.plugin({
    name: 'wm.test.seat-conversation',
    apply(ctx) {
      const seat = createSeatSessions({ sessionId: 'seat-1', datasource, scope: ctx, ...extra });
      for (const [name, value] of Object.entries({ sessions: seat.sessions, ...UNUSED })) ctx.provide(name, value);
      const ui = new UiConversation(ctx, seat.sessions);
      for (const row of [QUIET_ROW, LEFT_ROW]) ui.events.register(row);
      const apart = ctx.isolate('sidebarRightTabs').isolate('uiConversation');
      apart.provide('sidebarRightTabs', { register: () => () => {} });
      apart.provide('uiConversation', { events: { register: (rule) => ui.events.register(fromHere(rule)) } });
      made = { seat, ui, list: ctx.plugin({ name: 'wm.test.ui-chat', inject: Chat.inject, apply: Chat.apply }), cards: apart.plugin({ name: 'wm.test.ui-deliverables', inject: Cards.inject, apply: Cards.apply }) };
    },
  });
  await fiber.await();
  assert.ok(made, '插件没装起来');
  await made.list.await();
  await made.cards.await();
  const chat = made.ui.binding('seat-1').target('chat');
  chat.subscribe(() => {});
  const all = () => { const now = chat.getSnapshot(); return (now?.order ?? []).map((key) => now.nodes.get(key)); };
  /** 列表里从上到下的几条；每一轮前后那两条、插话后面那条不画的，不算 */
  const rows = () => all().filter((n) => !/^(turn-|wm-)/.test(n.kind));
  const texts = () => rows().map((n) => `${n.kind}:${n.data.root ? n.data.root.name ?? n.data.root.call.name : (n.data.blocks ?? n.data.content).find((b) => (b.kind ?? b.type) === 'text')?.text ?? ''}`);
  /** 每一轮：完没完、怎么完的、起止时间、第几步 */
  const turns = () => [...chat.getSnapshot().timeline.turns.values()].map((t) => [t.status, t.end?.data.reason.kind, t.start?.time, t.end?.time]);
  /** 画出来的全部：拿两个窗口比是不是一模一样 */
  const drawn = () => JSON.stringify([all().map((n) => [n.key, n.kind, n.anchorSeq, n.location?.turn?.turn, n.location?.step?.step, n.data]), [...chat.getSnapshot().timeline.turns.values()].map((t) => [t.turn, t.status, t.steps.map((x) => [x.step, x.status])]), turns()]);
  /** 最后一轮交出来的文件，官方的卡片画的就是这几张；名字认成哪个文件 */
  const last = () => [...chat.getSnapshot().timeline.turns.values()].at(-1);
  const cards = () => [...new Map((last().data.get('deliverables')?.presented ?? []).map((f) => [f.path, [f.path, f.description, Math.floor(f.seq / SEQ_SPAN)]])).values()];
  const named = (words) => { let to; root.get('chatFileMentions').forClosing({ turn: last(), openFile: (path) => { to = path; } }, 'seat-1')?.resolve(words)?.open(); return to; };
  /** 清单上说它在不在干活；at 是它的记录最后动过的时刻 */
  const stands = (running, at, waiting = false) => made.seat.setStanding({ running, stopped: !running && !waiting, at, asked: Date.now() });
  return { ...made, root, datasource, all, rows, texts, turns, cards, named, drawn, stands, snap: () => made.seat.binding.session.getSnapshot(), close: async () => { made.seat.dispose(); await fiber.dispose(); } };
}
/** 会话里有了的那几句，晚一帧才从清单里撤 */
const frame = () => new Promise((r) => setTimeout(r, 5));
/** 不靠钟的都办完 */
const settled = async () => { for (let i = 0; i < 24; i++) await new Promise((r) => setImmediate(r)); };
const want = (from, to) => LOG.slice(from, to).map((e) => `${e.type === 'user/message' ? 'user' : 'assistant-step'}:${e.content[0].text}`);

console.log('一、读');
await test('读最新页：上游的拼装器拼得出来；还有更早的，它开口之前的那几句先不画，不知道是开头还是插话', async () => {
  const s = await open();
  // 取值照上游的 OpenState（cold / loading / open / error），组件按它决定画哪个阶段
  assert.equal(s.seat.binding.session.getSnapshot().openState, 'loading');
  await s.seat.refresh();
  assert.deepEqual(s.texts(), want(5, 8));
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
  assert.deepEqual(s.texts(), want(3, 8));
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(s.texts(), want(0, 8));
  assert.equal(s.seat.binding.session.getSnapshot().hasMore, false);
  const n = s.datasource.calls.length;
  await s.seat.binding.session.loadOlder();
  assert.equal(s.datasource.calls.length, n);
  await s.close();
});
await test('loadThrough 一直往前读到包含那个序号', async () => {
  const s = await open();
  await s.seat.refresh();
  await s.seat.binding.session.loadThrough(SEQ_SPAN);
  assert.deepEqual(s.texts(), want(0, 8));
  await s.close();
});
await test('最新一页里一件能看的都没有、往前翻了才看得到的，和打开时往前补了几段的：只写在最新一页上的照样认（还排着哪几句、目标写着什么、记录换过没有）', async () => {
  const hidden = (seq) => ({ type: 'host/other', seq, content: [], unseen: true }), queued = [{ said: 'q1', at: T0, text: '先核三号仓', mine: true }], now = { state: 'running', goal: { objective: '算完十二套' } };
  for (const [name, log] of [['一件能看的都没有', [said(0, '算一下'), answer(1, '好'), hidden(2), hidden(3)]], ['往前补了几段', [said(0, '算一下'), ...[1, 2, 3, 4, 5].map((seq) => answer(seq, `第 ${seq} 步`))]]]) {
    const s = await open(); Object.assign(s.datasource, { log, now, queued }); s.seat.setAiming(true); await s.seat.refresh(); await frame();
    assert.deepEqual([s.texts()[0], s.snap().queuedItems.map((x) => x.text), s.snap().aim?.text, s.snap().hasMore], ['user:算一下', ['先核三号仓'], '算完十二套', false], name); await s.close();
  }
  const dropped = [], s = await open({ goals: { best: () => undefined, keep() {}, drop: () => { dropped.push('记着的那句'); } } });
  Object.assign(s.datasource, { log: [said(0, '算一下'), answer(1, '好'), said(2, '再算'), answer(3, '好')], after: true }); await s.seat.refresh(); assert.deepEqual(dropped, []);
  s.datasource.log = [said(0, '从头算'), hidden(1), hidden(2)]; await s.seat.refresh(); assert.deepEqual([s.texts(), dropped], [['user:从头算'], ['记着的那句']], '记录换过了'); await s.close();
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
  assert.deepEqual(s.texts(), want(5, 8));
  assert.deepEqual([s.snap().openState, s.snap().readError?.message], ['open', '暂时连不上市场']);
  s.datasource.problem = null;
  await s.seat.refresh();
  assert.equal(s.snap().readError, null);
  await s.close();
});
await test('谁说的、宿主插的提示：一句话带着名字和来历；提示一条一行，不写成有人在说话', async () => {
  const s = await open();
  s.datasource.log = [
    said(0, '[来源：属主授权的运维 CLI · 运维席 · queue]\n看一下磁盘', { from: 'a2a-owner-proxy' }), said(1, '<system-reminder>几点了</system-reminder>', { from: 'host' }),
    said(2, '[A2A nudge] 有一条回执没确认', { from: 'a2a-relay' }), said(3, '每天早上：汇总昨晚的巡检', { from: 'schedule' }),
  ];
  s.datasource.size = 9;
  await s.seat.refresh();
  assert.deepEqual(s.texts(), ['user:看一下磁盘', 'context:<system-reminder>几点了</system-reminder>', 'context:[A2A nudge] 有一条回执没确认', 'user:每天早上：汇总昨晚的巡检']);
  const [one, two, , four] = s.rows().map((n) => n.data.source);
  assert.deepEqual([one.who, one.origin, two.kind, four.who], ['运维席', '[来源：属主授权的运维 CLI · 运维席 · queue]', '', '定时提醒']);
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
    if (replaced) s.datasource.log = [said(0, '换过记录以后的第一句')];
    await s.seat.refresh();
    release();
    await older;
    assert.deepEqual(s.texts(), replaced ? ['user:换过记录以后的第一句'] : want(3, 8));
    assert.deepEqual([s.snap().loadingOlder, s.snap().historyLoadStatus], [false, 'idle']);
    await s.close();
  }
});

/** 一份会长的会话：一人一句，一页至多 4 件 */
function growing(s, count) {
  const log = Array.from({ length: count }, (_, k) => (k % 2 ? answer : said)(k, `合成长会话 ${k}`, { time: T0 + k }));
  Object.assign(s.datasource, { log, size: 4 });
  return { log, say: (n) => { for (let k = 0; k < n; k++) log.push((log.length % 2 ? answer : said)(log.length, `合成长会话 ${log.length}`, { time: T0 + log.length })); } };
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
/** 一份一分钟一件的会话，一人一句；again：这几件他说的都是「继续」 */
const clock = (k) => T0 + k * 60_000;
async function seeking({ count = 260, size = 100, again = [] } = {}) {
  const s = await open(), log = Array.from({ length: count }, (_, k) => (k % 2 ? answer : said)(k, again.includes(k) ? '继续' : `合成长会话 ${k}`, { time: clock(k) }));
  Object.assign(s.datasource, { log, size, after: true }); await s.seat.refresh();
  const stop = new AbortController();
  return { ...s, stop, to: (k, more = {}) => s.seat.seek({ text: `合成长会话 ${k}`, time: clock(k), ...more }, stop.signal), asked: () => s.datasource.asks.length };
}
await test('从聊天室翻到那一句：手上有的马上画出来，不去问节点；没有的一段一段往前读，找到了才一起画，中间不缺；它说的照第几件认，他说的照字和时刻认', async () => {
  const s = await seeking(), state = () => [heard(s)[0], heard(s).length, s.asked(), s.snap().hasMore, s.snap().loadingOlder, s.snap().historyLoadStatus];
  assert.deepEqual(state(), [240, 20, 1, true, false, 'idle']);
  assert.equal(await s.to(250), 250); assert.deepEqual(state(), [240, 20, 1, true, false, 'idle'], '本来就画着的，什么都不动');
  assert.equal(await s.to(201, { seq: 201 }), 201); assert.deepEqual(state(), [200, 60, 1, true, false, 'idle'], '收着的画到那一轮的开头');
  const first = s.to(31, { seq: 31 }); await settled(); assert.equal(await first, 31);
  assert.deepEqual([state(), heard(s)], [[30, 230, 3, true, false, 'idle'], range(30, 260)]);
  assert.equal(await s.to(0), 0); assert.deepEqual([state(), heard(s)], [[0, 260, 3, false, false, 'idle'], range(0, 260)]);
  await s.close();
});
await test('从聊天室翻到那一句：「继续」说过好几遍，认时刻最近的那一句；还有没读到的，差出一分钟就先不认；差出半小时的只是字一样', async () => {
  const s = await seeking({ again: [40, 120, 250] }), to = (time) => s.seat.seek({ text: '继续', time }, s.stop.signal);
  assert.deepEqual([await to(clock(120) + 4_000), s.asked()], [120, 2], '不拿手上那句顶替');
  assert.deepEqual([await to(clock(250) + 50_000), await to(clock(101)), await to(clock(200)), s.asked()], [250, 120, undefined, 2], '那一段读过了：差十几分钟的还认，差一个多钟头的不认');
  assert.deepEqual([await to(clock(60)), s.asked()], [40, 3]);
  await s.close();
  const t = await seeking({ again: [150, 170] }); assert.deepEqual([await t.seat.seek({ text: '继续', time: clock(150) + 4_000 }, t.stop.signal), t.asked()], [150, 2], '手上那句只差二十分钟，前面还没读到，也不拿它顶替'); await t.close();
});
await test('从聊天室翻到那一句：记录换过、第几件对不上的不认，只是写法不一样的照认；字不在、时刻已经读过去了的，不再往前读', async () => {
  const s = await seeking();
  assert.deepEqual([await s.to(201, { seq: 201, text: '别的话', time: clock(201) + 31 * 60_000 }), await s.to(201, { seq: 201, text: '别的话' }), await s.to(201, { seq: 201, time: 0 })], [undefined, 201, 201]);
  assert.deepEqual([await s.to(0, { text: '没说过的', time: clock(200) }), s.asked()], [undefined, 1]);
  // 目标的每一轮不是他说的；它说的话里引了他那一句，也不是
  s.datasource.log.push({ ...said(260, '把三号仓对完', { time: clock(260) }), from: 'goal' }, answer(261, '「把三号仓对完」：对完了。', { time: clock(261) })); await s.seat.refresh();
  assert.equal(await s.seat.seek({ text: '把三号仓对完', time: clock(260) }, s.stop.signal), undefined);
  await s.close();
});
await test('从聊天室翻到那一句：没读成的照实说没找到，画着的不动，再点一次接着找；读到一半换了人、关了窗口，就不找了', async () => {
  const s = await seeking(), was = heard(s); s.datasource.problem = { text: '暂时连不上市场', unavailable: false };
  assert.deepEqual([await s.to(30), heard(s), s.snap().loadingOlder, s.snap().historyLoadStatus, s.snap().hasMore], [undefined, was, false, 'idle', true]);
  s.datasource.problem = null; assert.equal(await s.to(30), 30); await s.close();
  for (const shut of [false, true]) {
    const t = await seeking(), before = heard(t); let go; t.datasource.gate = new Promise((r) => { go = r; });
    const finding = t.to(30); await settled(); assert.equal(t.snap().loadingOlder, true);
    if (shut) await t.close(); else t.stop.abort();
    t.datasource.gate = null; go(); assert.deepEqual([await finding, t.asked()], [undefined, 2], shut ? '关了' : '换了人');
    if (!shut) { assert.deepEqual([heard(t), t.snap().loadingOlder], [before, false]); await t.close(); }
  }
});
await test('从聊天室翻到那一句：消息列表自己正在往前读的，等它读完接着找；读着读着记录换过了，照新的找', async () => {
  const s = await seeking(); await s.seat.binding.session.loadOlder(); let go; s.datasource.gate = new Promise((r) => { go = r; });
  const older = s.seat.binding.session.loadOlder({ deferConsumption: true }); await settled(); const finding = s.to(30); await settled(); assert.equal(s.asked(), 2, '同一段不问两遍');
  s.datasource.gate = null; go(); await older; assert.deepEqual([await finding, heard(s), s.asked()], [30, range(30, 260), 3]); await s.close();
  const t = await seeking(); let back; t.datasource.gate = new Promise((r) => { back = r; }); const again = t.to(30); await settled(); t.datasource.gate = null;
  t.datasource.log = Array.from({ length: 50 }, (_, k) => (k % 2 ? answer : said)(k, `合成长会话 ${k}`, { time: clock(k) })); await t.seat.refresh(); back();
  assert.deepEqual([await again, heard(t)[0], t.snap().loadingOlder], [30, 30, false]); await t.close();
});
await test('从聊天室翻到那一句：往前读二十段还没见到的，不找了；读到的那些都在，往上翻接着看', async () => {
  const s = await seeking({ count: 900, size: 10 });
  assert.deepEqual([await s.to(0), s.asked(), heard(s).at(-1)], [undefined, 21, 899]);
  const had = heard(s).length; await s.seat.binding.session.loadOlder(); assert.ok(heard(s).length > had); assert.equal(s.asked(), 21, '手上的先画');
  await s.close();
});
await test('刚打开只画最近几轮：最近一次有人说的那句起都画，不够三轮、二十件的往前再带；读到的都在手上，往上翻先画手上的，画完了才去问节点；新来的照样接在后面', async () => {
  const opens = async (log, size = 100) => { const s = await open(); Object.assign(s.datasource, { log, size, after: true }); await s.seat.refresh(); return s; };
  const short = (n, from = 0) => Array.from({ length: n }, (_, k) => (k % 2 ? answer : said)(from + k, `合成短句 ${from + k}`, { time: T0 + (from + k) * 1000 }));
  const s = await opens(short(130)), older = () => s.seat.binding.session.loadOlder(), state = () => [heard(s)[0], heard(s).length, s.snap().hasMore, s.snap().historyWasPartial, s.snap().long, s.datasource.asks.length];
  assert.deepEqual(state(), [110, 20, true, true, false, 1]);
  s.datasource.log.push(...short(2, 130));
  await s.seat.refresh();
  assert.deepEqual([heard(s), s.snap().hasMore], [range(110, 132), true]);
  await older();
  assert.deepEqual([heard(s), s.snap().hasMore, s.datasource.asks.length], [range(31, 132), true, 2], '手上的先画，没去问；头一件是答话，问它的那句还没读到，先不画');
  await older();
  assert.deepEqual([heard(s), s.snap().hasMore, s.datasource.asks.at(-1)], [range(0, 132), false, { before: 30, limit: 100 }]);
  await s.close();
  // 一页就读全了、只是先不都画的：一样写明上面还有，翻完了写「到头了」
  const page = await opens(short(60)); assert.deepEqual([heard(page)[0], page.snap().hasMore, page.snap().historyWasPartial], [40, true, true]);
  await page.seat.binding.session.loadOlder(); assert.deepEqual([heard(page), page.snap().hasMore, page.snap().historyWasPartial, page.datasource.asks.length], [range(0, 60), false, true, 1]);
  await page.close();
  // 一轮里调了几十个工具：光画一轮，窗口空着半截，带上前面两轮
  const round = (n, from, steps, more = {}) => [said(from, `第 ${n} 批`, { time: T0 + from * 1000, ...more }), ...Array.from({ length: steps }, (_, i) => [answer(from + 1 + 2 * i, '', { time: T0 + (from + 1 + 2 * i) * 1000, calls: [[`r${n}-${i}`, 'read', { file_path: '/合成' }]] }), result(from + 2 + 2 * i, `r${n}-${i}`, '对', { time: T0 + (from + 2 + 2 * i) * 1000 })]).flat(), answer(from + 1 + 2 * steps, `第 ${n} 批核完了`, { time: T0 + (from + 1 + 2 * steps) * 1000 })];
  const long = await opens([0, 1, 2, 3, 4].flatMap((n) => round(n, n * 20, 9)));
  assert.deepEqual([long.texts().filter((t) => t.startsWith('user:')), long.turns().length], [['user:第 2 批', 'user:第 3 批', 'user:第 4 批'], 3]);
  await long.close();
  // 数到第三轮正好是宿主塞的提示、过了两分钟也没人理的：不从它画起，再往前带一轮
  const tip = said(40, '合成提示', { time: T0 + 40_000, from: 'host' }), later = [...round(3, 60, 9), ...round(4, 80, 9)].map((e) => ({ ...e, time: e.time + 120_000 }));
  const told = await opens([...round(0, 0, 9), ...round(1, 20, 9), tip, ...later]);
  assert.deepEqual([told.texts()[0], told.snap().hasMore], ['user:第 1 批', true]);
  await told.close();
  // 他说了一句以后，它照着目标自己又转了四轮：从他那句画起，看得到是在做哪件事
  const own = await opens([...round(0, 0, 9), ...round(1, 20, 9), ...[2, 3, 4, 5].flatMap((n) => round(n, n * 20, 9, { from: 'goal' }))], 200);
  assert.deepEqual([own.texts()[0], own.texts().includes('assistant-step:第 1 批核完了'), own.texts().at(-1), own.snap().hasMore], ['user:第 1 批', true, 'assistant-step:第 5 批核完了', true]);
  await own.close();
  // 本来就没几句的、翻了几段也没见到有人说话的，读到多少画多少
  const few = await opens(short(18)), none = await opens(round(0, 0, 90).slice(1));
  assert.deepEqual([heard(few), few.snap().hasMore, few.snap().historyWasPartial, none.rows().length > 80], [range(0, 18), false, false, true]);
  await few.close(); await none.close();
});
await test('中间隔了一整页以上、或者会话换了记录（原地重置）：整窗换成最新一页，不把接不上的拼在一起', async () => {
  const s = await open();
  const chat = growing(s, 10);
  await s.seat.refresh();
  chat.say(9);
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(17, 19));
  s.datasource.log = [said(0, '合成长会话 900', { time: 1 })];
  await s.seat.refresh();
  assert.deepEqual(heard(s), [900]);
  await s.close();
});
/** 开着的窗口里一直在干活：每一轮一句话、各步一个工具，最后答一句（done 为假就还没答）。每多一轮重读一次。calm(true) 是没人碰了，给个判断的只收它点头的。
 *  base 是打开时就有的：刚打开只画最近几轮，先往上翻一次，手上的都画着了再往下 */
async function working(rounds, steps, { done = true, extra = {}, base = [] } = {}) {
  let calm = null;
  const s = await open({ above: () => calm, ...extra }), log = [...base], put = (make) => log.push(make(log.length, { time: T0 + log.length * 1000 }));
  Object.assign(s.datasource, { log, size: 100, after: true });
  const older = () => s.seat.binding.session.loadOlder();
  if (base.length) { await s.seat.refresh(); const asks = s.datasource.asks.length; await older(); assert.equal(s.datasource.asks.length, asks); }
  for (let n = 0; n < rounds; n++) {
    put((k, at) => said(k, `第 ${n} 轮：合成的一句`, at));
    for (let i = 0; i < steps; i++) {
      put((k, at) => answer(k, '', { ...at, calls: [[`c${n}-${i}`, 'Bash', { command: `echo ${n}-${i}` }]] })); put((k, at) => result(k, `c${n}-${i}`, `合成结果 ${n}-${i}`, at));
      if (i % 40 === 39) await s.seat.refresh();
    }
    if (done || n < rounds - 1) put((k, at) => answer(k, `第 ${n} 轮答完了`, at));
    await s.seat.refresh();
  }
  const keys = () => s.all().map((n) => n.key), start = () => [...s.ui.binding('seat-1').target('chat').getSnapshot().timeline.turns.values()].map((t) => [t.turn, t.status, t.start?.time]);
  return { ...s, log, keys, start, calm: (is) => { calm = is === true ? () => true : is || null; }, older };
}
await test('开了一整天、一直在干活的窗口：看的人停在最新一句上好一会儿了，前面的收起来不画，留末尾几轮；轮和步还是原来的号，手上的一件没丢', async () => {
  const task = '【当前任务】\n下一步：合成第一步\n\n先办第一步。', heard = [];
  const s = await working(9, 39, { extra: { onTask: (t) => heard.push(t?.seq) }, base: [said(0, '先说说要做到哪', { time: T0 - 9000 }), answer(1, task, { time: T0 - 8000 })] });
  assert.deepEqual([s.log.length, s.rows().length > 300, s.snap().hasMore, s.start().length, heard], [722, true, false, 10, [1]]);
  const whole = s.drawn(), keys = s.keys(), start = s.start();
  // 他在往上看、点开着什么的，一件都不收
  await s.seat.refresh();
  assert.equal(s.drawn(), whole);
  s.calm(true);
  const asks = s.datasource.asks.length;
  await s.seat.refresh();
  assert.deepEqual([s.keys(), s.start()], [keys.slice(-s.keys().length), start.slice(-3)]);
  assert.equal(s.texts()[0], 'user:第 6 轮：合成的一句');
  assert.deepEqual([s.snap().hasMore, s.seat.binding.eventSource.getSnapshot().hasMore, s.snap().historyWasPartial, s.snap().openState, heard], [true, true, true, 'open', [1]]);
  // 收过以后只接新来的：还不到那么多，不再收
  const left = s.keys();
  s.log.push(said(722, '接着做', { time: T0 + 722_000 }));
  await s.seat.refresh();
  assert.deepEqual([s.keys().slice(0, left.length), s.texts().at(-1)], [left, 'user:接着做']);
  await s.close();
  // 往上翻：手上的先画出来，不去问节点；都翻出来以后，和从没收过的一模一样
  const t = await working(9, 39);
  const never = t.drawn(), head = () => t.seat.binding.eventSource.getSnapshot().entries[0], was = head();
  t.calm(true); await t.seat.refresh(); t.calm(false);
  assert.notEqual(t.drawn(), never);
  const session = t.seat.binding.session, n = t.datasource.asks.length, tall = [];
  await session.loadOlder({ deferConsumption: true });
  assert.deepEqual([t.snap().historyLoadStatus, t.snap().loadingOlder, t.start().length], ['pendingConsumption', false, 3], '消息列表说接才接');
  assert.equal(session.consumeOlder(), true);
  for (let i = 0; i < 9 && t.snap().hasMore; i++) { tall.push(t.start().length); await t.older(); }
  assert.deepEqual([t.drawn() === never, t.datasource.asks.length - n, t.snap().hasMore, t.snap().historyLoadStatus, tall], [true, 0, false, 'idle', [5, 7]]);
  assert.notEqual(head(), was, '收起来的，画过的不留着，摆回来重新画');
  await t.older();
  assert.equal(t.datasource.asks.length, n, '到头了就不再问');
  // 要摆到第几件为止的：从手上摆，够了就停，不去问节点
  t.calm(true); await t.seat.refresh(); t.calm(false);
  const been = t.datasource.asks.length;
  assert.equal(t.start().length, 3);
  await session.loadThrough(4 * 80 * SEQ_SPAN);
  assert.deepEqual([t.texts()[0], t.start().length, t.datasource.asks.length - been], ['user:第 4 轮：合成的一句', 5, 0]);
  assert.equal(asks < s.datasource.asks.length, true);
  await t.close();
});
await test('一轮自己就很长的（过了一千件还没答完）：从它中间收起，写明开头没摆出来，剩下的照样铺开、写得出从几时开始；翻回来一步不少。工具在收起来那一段、结果后来才到的，先不画', async () => {
  const s = await working(1, 440, { done: false });
  s.stands(true);
  // 两个工具一起调的：头一个先回来，它接着做；第二个的结果过一阵才到
  const at = (k) => ({ time: T0 + k * 1000 }), k = s.log.length;
  s.log.push(answer(k, '', { ...at(k), calls: [['late', 'Bash', { command: 'echo late' }]] }), answer(k + 1, '', { ...at(k + 1), calls: [['soon', 'Bash', { command: 'echo soon' }]] }), result(k + 2, 'soon', '先到的', at(k + 2)));
  for (let i = 0; i < 120; i++) { const q = k + 3 + 2 * i; s.log.push(answer(q, '', { ...at(q), calls: [[`d${i}`, 'Bash', { command: `echo d${i}` }]] }), result(q + 1, `d${i}`, `合成结果 d${i}`, at(q + 1))); if (i % 40 === 39) await s.seat.refresh(); }
  await s.seat.refresh();
  const start = s.start(), before = s.keys();
  assert.deepEqual([start.length, start[0][1], start[0][2], s.snap().long], [1, 'open', T0, false]);
  s.calm(true); await s.seat.refresh(); s.calm(false);
  assert.deepEqual([s.start(), s.snap().hasMore, s.rows().length, s.snap().long], [start, true, 100, false], '还是那一轮，还开着，从原来的时刻算；正做着，不多写一行');
  assert.equal(s.texts().some((x) => x.startsWith('user:')), false, '问的那句在收起来的那一段里');
  assert.equal(before.slice(-90).every((key) => s.keys().includes(key)), true, '留下的还是原来那几行：点开着的不会合上');
  const q = s.log.length;
  s.log.push(result(q, 'late', '迟到的结果', at(q)));
  await s.seat.refresh();
  assert.equal(s.rows().length, 100);
  s.stands(false, T0 + q * 1000); await s.seat.refresh();
  assert.equal(s.snap().long, true, '停下了才写：开头没摆出来，在哪里看');
  for (let i = 0; i < 20 && s.snap().hasMore; i++) await s.older();
  assert.equal(s.snap().long, false, '开头摆出来了');
  const all = s.drawn();
  assert.match(all, /迟到的结果/);
  await s.close();
  const never = await open();
  Object.assign(never.datasource, { log: s.log, size: 9999, after: true });
  await never.seat.refresh(); never.stands(false, T0 + q * 1000); await never.seat.refresh();
  await never.seat.binding.session.loadThrough(SEQ_SPAN);
  assert.equal(never.drawn(), all);
  await never.close();
});
await test('收起来的时候：没那么多不收；更早的一页正在读、放着还没接的先不收；翻完手上的，再往前才去问节点；记录换过就从新的一份画起', async () => {
  const s = await working(7, 39);
  assert.equal(s.log.length, 560);
  s.calm(true); await s.seat.refresh();
  assert.deepEqual([s.start().length, s.snap().hasMore], [7, false], '560 件，不收');
  await s.close();
  // 最后一轮就有七百件：从它的开头收，问的那句还在。整个会话就这一轮的，没有能收的
  for (const rounds of [2, 0]) {
    const w = await working(rounds, 39);
    const n = w.log.length, at = (k) => ({ time: T0 + k * 1000 });
    w.log.push(said(n, '这一批都核一遍', at(n)));
    for (let i = 0; i < 350; i++) { const k = n + 1 + 2 * i; w.log.push(answer(k, '', { ...at(k), calls: [[`w${i}`, 'Bash', { command: `echo w${i}` }]] }), result(k + 1, `w${i}`, '合成结果', at(k + 1))); if (i % 40 === 39) await w.seat.refresh(); }
    w.log.push(answer(n + 701, '都核完了', at(n + 701))); await w.seat.refresh();
    w.calm(true); await w.seat.refresh();
    assert.deepEqual([w.start().length, w.texts()[0], w.texts().at(-1), w.snap().hasMore, w.snap().historyWasPartial, w.snap().long], [1, 'user:这一批都核一遍', 'assistant-step:都核完了', rounds > 0, rounds > 0, false]);
    await w.close();
  }
  // 只收离眼前够远的：最近那几轮还看得见，就从更早的一轮收起；一轮自己太长的，从它中间够远的一步收；哪里都看得见，就先不收
  const v = await working(9, 39), begins = v.log.filter((e) => e.type === 'user/message').map((e) => e.seq);
  v.calm(() => false); await v.seat.refresh();
  assert.deepEqual([v.start().length, v.snap().hasMore, v.snap().historyWasPartial], [9, false, false]);
  v.calm((e) => e.seq <= begins[3]); await v.seat.refresh();
  assert.deepEqual([v.texts()[0], v.start().length, v.snap().hasMore], ['user:第 3 轮：合成的一句', 6, true]);
  // 以后又远了，接着收；不会反过来又摆回来
  v.calm(true); await v.seat.refresh();
  assert.equal(v.texts()[0], 'user:第 3 轮：合成的一句', '剩下的没那么多，不收');
  await v.close();
  const x = await working(1, 560, { done: false });
  x.stands(true); x.calm((e) => e.seq < 300); await x.seat.refresh();
  assert.deepEqual([x.rows().length, x.snap().hasMore], [411, true]);
  x.calm((e) => e.seq < 200); await x.seat.refresh();
  assert.equal(x.rows().length, 411, '收起来的不会自己又摆回来');
  await x.close();
  // 打开时前面还有没读的：先从手上画，再去问
  const t = await working(8, 39, { base: Array.from({ length: 300 }, (_, i) => (i % 2 ? answer : said)(i, `更早的 ${i}`, { time: T0 - 9e5 + i * 1000 })) });
  assert.deepEqual([t.log.length, t.rows().length > 330, t.snap().hasMore], [940, true, true]);
  const first = t.datasource.asks.length;
  await t.seat.binding.session.loadOlder({ deferConsumption: true });
  assert.equal(t.datasource.asks.length, first + 1);
  t.calm(true); const waits = t.start().length; await t.seat.refresh();
  assert.deepEqual([t.start().length, t.snap().historyLoadStatus], [waits, 'pendingConsumption'], '有一页放着，等它接了再说');
  t.seat.binding.session.consumeOlder(); await t.seat.refresh(); t.calm(false);
  const few = t.start().length;
  assert.equal(few < waits, true);
  const asked = t.datasource.asks.length;
  for (let i = 0; i < 20 && t.start().length < waits; i++) { const was = t.start().length; await t.older(); assert.equal(t.start().length > was, true); }
  assert.equal(t.datasource.asks.length, asked, '手上有的不去问');
  await t.seat.binding.session.loadThrough(SEQ_SPAN);
  assert.deepEqual([t.datasource.asks.length > asked, t.snap().hasMore, t.texts()[0]], [true, false, 'user:更早的 0']);
  t.calm(true); await t.seat.refresh();
  assert.equal(t.start().length < waits, true);
  t.datasource.log = [said(0, '换过记录以后的第一句')];
  await t.seat.refresh(); await t.seat.refresh();
  assert.deepEqual([t.texts(), t.snap().hasMore], [['user:换过记录以后的第一句'], false]);
  await t.close();
});
await test('一起调的几个工具不从中间切开；前面还有别的轮的，那一轮的开头摆出来了就不再写「没摆出来」；更早的一页还在路上，先不收', async () => {
  const at = (k) => ({ time: T0 + k * 1000 }), step = (log, id, more = {}) => { const k = log.length; log.push(answer(k, '', { ...at(k), ...more, calls: [[id, 'Bash', { command: `echo ${id}` }]] }), result(k + 1, id, `合成结果 ${id}`, at(k + 1))); };
  // 一次调两个工具，连着两条，结果跟在后面：整轮太长，要从中间收，收在一对的头一个上
  const p = await working(0, 0);
  p.log.push(said(0, '一批一批核', at(0)));
  for (let i = 0; i < 300; i++) {
    const k = p.log.length;
    p.log.push(...['x', 'y'].map((c, n) => answer(k + n, '', { ...at(k + n), calls: [[`${c}${i}`, 'Bash', { command: `echo ${c}${i}` }]] })), ...['x', 'y'].map((c, n) => result(k + 2 + n, `${c}${i}`, `合成结果 ${c}${i}`, at(k + 2 + n))));
    if (i % 20 === 19) await p.seat.refresh();
  }
  p.log.push(answer(1201, '还剩几批', at(1201))); p.stands(true); p.calm(true); await p.seat.refresh();
  assert.deepEqual([p.rows().length, /echo x250\b/.test(p.drawn()), /echo [xy]249\b/.test(p.drawn())], [101, true, false]);
  await p.close();
  const s = await working(3, 39);
  // 三轮短的后面，一轮一千多件的，办完了
  s.log.push(said(s.log.length, '这一批都核一遍', at(s.log.length)));
  for (let i = 0; i < 550; i++) { step(s.log, `z${i}`); if (i % 40 === 39) await s.seat.refresh(); }
  s.log.push(answer(s.log.length, '都核完了', at(s.log.length))); await s.seat.refresh();
  s.calm(true); await s.seat.refresh(); s.calm(false);
  assert.deepEqual([s.start().length, s.snap().long], [1, true]);
  await s.older();
  assert.deepEqual([s.texts()[0], s.snap().long, s.snap().hasMore], ['user:这一批都核一遍', false, true]);
  await s.close();
  // 正在读更早的一页：这时收起来，等它到了接上去，他要看的反而在收起来的那一段前面
  const t = await working(8, 39, { base: Array.from({ length: 300 }, (_, i) => (i % 2 ? answer : said)(i, `更早的 ${i}`, { time: T0 - 9e5 + i * 1000 })) });
  let free; t.datasource.gate = new Promise((ok) => { free = ok; });
  const going = t.older(); t.datasource.gate = null;
  const waits = t.start().length; t.calm(true); await t.seat.refresh(); t.calm(false);
  assert.deepEqual([t.snap().loadingOlder, t.start().length], [true, waits]);
  free(); await going;
  assert.equal(t.start().length > waits, true, '到了就摆在前面');
  await t.close();
});
await test('隔得不远：先只看最后几件，接不上再要一整页，接得上就不整窗换掉', async () => {
  const s = await open();
  const chat = growing(s, 10);
  s.datasource.size = Infinity;
  await s.seat.refresh();
  chat.say(40);
  await s.seat.refresh();
  assert.deepEqual(heard(s), range(0, 50));
  assert.equal(s.seat.binding.eventSource.getSnapshot().change.kind, 'append');
  await s.close();
});
/** 过一阵再看：只拨这个浏览器的钟 */
async function after(ms, run) { const { now } = Date; Date.now = () => now() + ms; try { return await run(); } finally { Date.now = now; } }
/** 重读一遍，这一遍去要了什么 */
const asking = async (s) => { s.datasource.asks.length = 0; await s.seat.refresh(true); return [...s.datasource.asks]; };
const shown = (s) => s.seat.binding.eventSource.getSnapshot();
await test('平常重读只要手上最后一件以后的：多出来的接在后面，没有新的什么都不动；隔一分钟整页对一遍，线路慢的隔五分钟', async () => {
  for (const [slow, quiet] of [[false, 60_000], [true, 300_000]]) {
    const s = await open({ slow }), chat = growing(s, 10);
    Object.assign(s.datasource, { size: Infinity, after: true });
    await s.seat.refresh();
    const { revision } = shown(s);
    assert.deepEqual([await asking(s), shown(s).revision], [[{ after: 9, limit: 20 }], revision]);
    chat.say(2);
    assert.deepEqual([await asking(s), heard(s), shown(s).change.kind], [[{ after: 9, limit: 20 }], range(0, 12), 'append']);
    assert.deepEqual(await after(quiet - 2_000, () => asking(s)), [{ after: 11, limit: 20 }]);
    await after(quiet + 2_000, async () => assert.deepEqual([await asking(s), await asking(s)], [[{ limit: 20 }], [{ after: 11, limit: 20 }]], '对过一遍，又只要新的'));
    await s.close();
  }
});
await test('只要新的，接不上就照整页对，不漏也不拼错：那台不认这一问、隔得远了、记录换过', async () => {
  const s = await open(), chat = growing(s, 10);
  s.datasource.size = Infinity;
  await s.seat.refresh();
  chat.say(2);
  assert.deepEqual([await asking(s), heard(s)], [[{ after: 9, limit: 20 }], range(0, 12)], '不认的给了一整页，那一页就够对');
  s.datasource.after = true;
  chat.say(30);
  assert.deepEqual([await asking(s), heard(s), shown(s).change.kind], [[{ after: 11, limit: 20 }, { limit: 100 }], range(0, 42), 'append'], '隔了三十件');
  s.datasource.log = [said(100, '合成长会话 900', { time: 1 }), answer(101, '合成长会话 901', { time: 2 })];
  assert.deepEqual([await asking(s), heard(s)], [[{ after: 41, limit: 20 }, { limit: 100 }], [900, 901]], '换过记录，后面的编号还更大：不接在旧的后面');
  await s.close();
});
/** 很长的一句：头一页只有开头，问的那句在结尾 */
const longWords = (n, more = '') => `合成长话 ${n}${more} ${'字'.repeat(3000)}完`;
const whole = (s) => s.datasource.log.flatMap(({ seq, content: [b] }) => (s.rows().some((n) => JSON.stringify(n.data).includes(b?.text)) ? [seq] : []));
function longChat(s) {
  const log = Array.from({ length: 60 }, (_, k) => (k % 2 ? answer : said)(k, k > 18 && k < 24 ? longWords(k) : `合成短话 ${k}。`, { time: T0 + k }));
  log.splice(50, 7, said(50, longWords(50), { time: T0 + 50 }), answer(51, longWords(51), { time: T0 + 51, calls: [['c1', 'bash', { command: 'ls' }]] }), result(52, 'c1', longWords(52), { time: T0 + 52 }),
    answer(53, '看过了。', { time: T0 + 53 }), said(54, longWords(54), { time: T0 + 54 }), said(55, '合成短话 55。', { time: T0 + 55 }), answer(56, longWords(56), { time: T0 + 56 }));
  return Object.assign(s.datasource, { log, size: Infinity, after: true }).log;
}
await test('线路慢的：头一页少要一点，先看得到；两边说的话没给全的，随后一句不落都读全，工具的结果照旧只有开头。往前翻出来的也读全。不慢的头一页就要全的', async () => {
  const s = await open({ slow: true, whole: true });
  longChat(s);
  const { readPage } = s.datasource; let release; const gate = new Promise((go) => { release = go; });
  s.datasource.readPage = async (ask) => { const page = await readPage(ask); if (ask.limit === 1) await gate; return page; };
  await s.seat.refresh();
  const long = [19, 20, 21, 22, 23, 50, 51, 52, 54, 56], full = () => whole(s).filter((seq) => long.includes(seq)), pieces = () => s.datasource.asks.filter((x) => x.limit === 1).map((x) => [x.before - 1, x.skip]), { revision } = shown(s);
  assert.deepEqual([s.datasource.asks[0], pieces(), s.rows().length >= 20, full(), s.snap().openState], [{ limit: 40, chars: 2000 }, [[56, 2000], [54, 2000], [51, 2000]], true, [], 'open'], '还没读全就看得到了；从最近的读起，一次三句');
  release(); await settled(); await frame();
  assert.deepEqual([full(), shown(s).revision, pieces().map(([seq]) => seq)], [[50, 51, 54, 56], revision + 1, [56, 54, 51, 50, 23, 22, 21, 20]], '读全了一起换上，只重画一遍；手上还没画的也读');
  s.datasource.asks.length = 0;
  await s.seat.binding.session.loadOlder();
  assert.deepEqual([s.datasource.asks, full()], [[], [21, 22, 23, 50, 51, 54, 56]], '手上还有没画的，先画，已经是全的');
  await s.seat.binding.session.loadOlder(); await settled(); await frame();
  assert.deepEqual([s.datasource.asks, full()], [[{ before: 20, limit: 40 }], long.filter((seq) => seq !== 52)]);
  await s.close();
  const t = await open({ whole: true });
  longChat(t);
  await t.seat.refresh(); await frame(); await t.seat.binding.session.loadOlder();
  assert.deepEqual([t.datasource.asks, whole(t).filter((seq) => long.includes(seq)).length], [[{ limit: 100 }], long.length]);
  await t.close();
});
await test('同一件，两次要的长短不一样，短的正好是长的开头：是同一件，整页对的时候不重来。字真的变了、换了工具的参数，才整窗换掉', async () => {
  const s = await open({ slow: true }), log = longChat(s);
  await s.seat.refresh(); await frame(); await s.seat.binding.session.loadOlder();
  const from = () => s.rows().length, all = from(), { revision } = shown(s);
  await after(400_000, async () => {
    assert.deepEqual([await asking(s), from(), shown(s).revision], [[{ limit: 20 }], all, revision]);
  });
  for (const [seq, changed] of [[50, said(50, longWords(50, ' 改过'), { time: T0 + 50 })], [51, answer(51, longWords(51), { time: T0 + 51, calls: [['c1', 'bash', { command: 'pwd' }]] })]]) {
    const was = log[seq]; log[seq] = changed;
    await after(800_000 + seq * 400_000, async () => assert.deepEqual([(await asking(s)).slice(0, 2), from() < all], [[{ limit: 20 }, { limit: 40, chars: 2000 }], true], `第 ${seq} 件变了`));
    log[seq] = was; await after(1_000_000 + seq * 400_000, () => s.seat.refresh()); await frame(); await s.seat.binding.session.loadOlder(); assert.equal(from(), all);
  }
  await s.close();
});
await test('读全的工夫里会话换了记录、窗口关了：迟到的那几句不要；一句都没读到的，开头照旧留着', async () => {
  const s = await open({ slow: true, whole: true });
  longChat(s);
  const { readPage } = s.datasource; let release, gate = new Promise((go) => { release = go; });
  s.datasource.readPage = async (ask) => { const page = await readPage(ask); if (ask.limit === 1) await gate; return page; };
  await s.seat.refresh();
  s.datasource.log = [said(56, '换过记录以后的第一句')];
  await s.seat.refresh();
  release(); await settled(); await frame();
  assert.deepEqual(s.texts(), ['user:换过记录以后的第一句']);
  await s.close();
  const c = await open({ slow: true, whole: true });
  longChat(c); gate = new Promise((go) => { release = go; });
  const other = c.datasource.readPage; c.datasource.readPage = async (ask) => { const page = await other(ask); if (ask.limit === 1) await gate; return page; };
  await c.seat.refresh();
  const { revision } = shown(c), n = c.datasource.asks.length; c.seat.dispose(); release(); await settled(); await frame();
  assert.deepEqual([shown(c).revision, c.datasource.asks.length, n], [revision, n, 4], '正读着的三段回来了也不接，不再往后问');
  await c.close();
  const t = await open({ slow: true, whole: true });
  longChat(t);
  const read = t.datasource.readPage; t.datasource.readPage = async (ask) => (ask.limit === 1 ? { events: [], problem: { text: '没应答', unavailable: false } } : read(ask));
  await t.seat.refresh(); await settled(); await frame();
  assert.deepEqual([t.snap().openState, t.snap().readError, t.rows().length > 0], ['open', null, true]);
  await t.close();
});
/** 带表格的长话，正好 n 个字；每一行都不一样，接错一处、断在半行都对不上 */
const essay = (n, name) => { let text = `${name}：\n\n| 序号 | 读数 |\n| --- | --- |\n`; for (let i = 1; text.length < n; i++) text += `| ${i} | ${name} ${(i * 7919) % 9973} |\n`; return text.slice(0, n); };
/** 画着的每一段话 */
const drawnWords = (s) => s.rows().flatMap((n) => (n.data.blocks ?? n.data.content ?? []).flatMap((b) => ((b.kind ?? b.type) === 'text' ? [b.text] : [])));
/** 没给全的几段，各差多少、写着没读到没有 */
const lacking = (s) => [...s.seat.cuts.getSnapshot()].map(([text, { left, missed, seqs }]) => [text.length, left, missed, seqs]);
await test('「会话」页里长话都是全文：五千字带表格的、两万字的、他自己发的一大段，先看得到开头，读齐了整条换上，和原文一字不差', async () => {
  const s = await open({ whole: true }), log = [said(0, essay(9_000, '他贴的一大段'), { time: T0 }), answer(1, essay(5_000, '甲泵'), { time: T0 + 1 }), said(2, '再细一点', { time: T0 + 2 }), answer(3, essay(20_000, '乙泵'), { time: T0 + 3, think: '先核一遍' })];
  Object.assign(s.datasource, { log, size: Infinity });
  const { readPage } = s.datasource; let release; const gate = new Promise((go) => { release = go; });
  s.datasource.readPage = async (ask) => { const page = await readPage(ask); if (ask.skip !== undefined) await gate; return page; };
  await s.seat.refresh();
  assert.deepEqual(drawnWords(s), log.map((e) => e.content.at(-1).text.slice(0, 4_000)), '开头照原样画，不在末尾添「…」：差多少另外写着');
  assert.deepEqual(lacking(s), [[4_000, 5_000, false, [0]], [4_000, 1_000, false, [1]], [4_000, 16_000, false, [3]]]);
  release(); await settled(); await frame();
  assert.deepEqual(drawnWords(s), log.map((e) => e.content.at(-1).text));
  assert.deepEqual(lacking(s), []);
  await s.close();
});
await test('一条里两段长话：差多少各写在各的底下。它想的断了照旧写「…」，不为它多读', async () => {
  const s = await open({ whole: true }), [a, b] = [essay(5_000, '甲泵'), essay(7_000, '乙泵')];
  const both = answer(1, a, { time: T0 + 1, think: essay(6_000, '想') }); both.content.push(words(b));
  Object.assign(s.datasource, { log: [said(0, '核一下', { time: T0 }), both, answer(2, '短的', { time: T0 + 2, think: essay(4_500, '又想') })], size: Infinity });
  const { readPage } = s.datasource; let release; const gate = new Promise((go) => { release = go; });
  s.datasource.readPage = async (ask) => { const page = await readPage(ask); if (ask.skip !== undefined) await gate; return page; };
  await s.seat.refresh();
  assert.deepEqual(lacking(s), [[4_000, 1_000, false, [1]], [4_000, 3_000, false, [1]]]);
  release(); await settled(); await frame();
  const thought = s.rows().flatMap((n) => (n.data.blocks ?? []).flatMap((x) => (x.kind === 'reasoning' ? [x.text] : [])));
  assert.deepEqual([drawnWords(s).slice(1), lacking(s), s.datasource.asks.filter((x) => x.skip).map((x) => x.before - 1)], [[a, b, '短的'], [], [1]]);
  assert.deepEqual(thought.map((x) => [x.length, x.endsWith('…')]), [[6_000, false], [4_001, true]], '跟着同一条一起来的接上，别的照旧');
  await s.close();
});
await test('整页重读一遍，给的又是开头：手上读全了的不会退回去，也不再读第二遍；后来新说的长话照样读全', async () => {
  const s = await open({ whole: true }), log = [said(0, '核一下', { time: T0 }), answer(1, essay(9_000, '甲泵'), { time: T0 + 1 })];
  Object.assign(s.datasource, { log, size: Infinity });
  await s.seat.refresh(); await settled(); await frame();
  const { revision } = shown(s); s.datasource.asks.length = 0;
  await after(120_000, () => s.seat.refresh()); await settled(); await frame();
  assert.deepEqual([s.datasource.asks, shown(s).revision, drawnWords(s)[1] === log[1].content[0].text], [[{ limit: 20 }], revision, true]);
  s.datasource.log = [...log, said(2, '还有呢', { time: T0 + 2 }), answer(3, essay(6_000, '丙泵'), { time: T0 + 3 })];
  await s.seat.refresh(); await settled(); await frame();
  assert.deepEqual(drawnWords(s), s.datasource.log.map((e) => e.content[0].text));
  await s.close();
});
await test('先读他眼前露着的，再读底下最近的，收起来没画的最后；眼前的读齐一条换一条，别处的攒着一起换；每次换之前先按住他正看着的那一句', async () => {
  let held = 0; const near = new Set([4]);
  const s = await open({ whole: true, eyes: { near: () => near, steady: () => { held++; } } });
  const log = Array.from({ length: 60 }, (_, k) => (k % 2 ? said(k, `合成短话 ${k}。`, { time: T0 + k }) : answer(k, [4, 40, 50].includes(k) ? essay(5_000, `第${k}处`) : `合成短话 ${k}。`, { time: T0 + k })));
  Object.assign(s.datasource, { log, size: Infinity });
  await s.seat.refresh(); await settled(); await frame();
  assert.deepEqual(s.datasource.asks.filter((x) => x.skip).map((x) => x.before - 1), [4, 50, 40]);
  near.clear(); near.add(50); s.datasource.asks.length = 0; held = 0;
  const { revision } = shown(s);
  s.datasource.log = log.map((e) => ([40, 50, 58].includes(e.seq) ? answer(e.seq, essay(6_000, `改过的第${e.seq}处`), { time: T0 + 1_000 + e.seq }) : e));
  await after(120_000, () => s.seat.refresh()); await settled(); await frame();
  assert.deepEqual([s.datasource.asks.filter((x) => x.skip).map((x) => x.before - 1), held, shown(s).revision - revision], [[50, 58, 40, 4], 2, 3], '整窗换一次、眼前那条一次、别的几条合一次');
  await s.close();
});
await test('只有收起来没画的那条读齐了：手上换好，画面不动。往前翻新读来的一页里有没给全的，也接着读', async () => {
  let held = 0;
  const s = await open({ whole: true, eyes: { near: () => new Set(), steady: () => { held++; } } });
  const log = Array.from({ length: 160 }, (_, k) => (k % 2 ? said(k, `合成短话 ${k}。`, { time: T0 + k }) : answer(k, [20, 70].includes(k) ? essay(5_000, `第${k}处`) : `合成短话 ${k}。`, { time: T0 + k })));
  Object.assign(s.datasource, { log, size: Infinity });
  const pieces = () => s.datasource.asks.filter((x) => x.skip).map((x) => x.before - 1), all = (k) => drawnWords(s).includes(log[k].content[0].text);
  await s.seat.refresh(); const { revision } = shown(s); await settled(); await frame();
  assert.deepEqual([pieces(), held, shown(s).revision, all(70)], [[70], 0, revision, false]);
  await s.seat.binding.session.loadOlder(); assert.deepEqual([pieces(), all(70)], [[70], true], '翻到它的时候已经是全的');
  await s.seat.binding.session.loadOlder(); await settled(); await frame();
  assert.deepEqual([pieces(), all(20)], [[70, 20], true]);
  await s.close();
});
await test('一直没读到的：写明还差多少，点「再试一次」马上接着读，读齐了那一行就收掉；开头一模一样的两条共用一行，都读到了才收', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 + 1_000_000 });
  try {
    const wait = async (ms) => { await settled(); for (; ms > 0; ms -= 1_000) { mock.timers.tick(1_000); await settled(); } };
    const s = await open({ whole: true }), log = [answer(1, essay(9_000, '甲泵'), { time: T0 + 1 }), said(2, '再来一遍', { time: T0 + 2 }), answer(3, essay(9_500, '甲泵'), { time: T0 + 3 })];
    Object.assign(s.datasource, { log, size: Infinity });
    const read = s.datasource.readPage; let down = true, told = 0;
    s.datasource.readPage = async (ask) => (ask.skip !== undefined && down ? { events: [], problem: { text: '没应答', unavailable: false } } : read(ask));
    s.seat.cuts.subscribe(() => { told++; });
    await s.seat.refresh(); await wait(1_000);
    assert.deepEqual(lacking(s).map((x) => x.slice(2)), [[false, [1, 3]]]);
    await wait(9_000);
    assert.deepEqual([lacking(s).map((x) => x.slice(2)), told], [[[true, [1, 3]]], 2]);
    assert.equal(s.snap().readError, null, '别的都读得到，不当成会话打不开');
    s.seat.readOn([1]); assert.equal(lacking(s)[0][2], false, '有一条还在读，就写正在读');
    await settled(); down = false; s.seat.readOn([1, 3]);
    assert.equal(lacking(s)[0][2], false);
    await wait(2_000);
    assert.deepEqual([drawnWords(s), lacking(s)], [log.map((e) => e.content[0].text), []]);
    await s.close();
  } finally { mock.timers.reset(); }
});
await test('他发的一段话带着图、又没给全的：差多少写在画着的那几个字底下；没人在说话的提示不读', async () => {
  const s = await open({ whole: true }), picture = { ...said(0, essay(5_000, '照着图核'), { time: T0 }) }; picture.content.push({ type: 'image' });
  Object.assign(s.datasource, { log: [picture, answer(1, '好的', { time: T0 + 1 }), said(2, essay(6_000, '系统塞的'), { time: T0 + 2, from: 'system-reminder' }), answer(3, '接着做', { time: T0 + 3 })], size: Infinity });
  const { readPage } = s.datasource; let release; const gate = new Promise((go) => { release = go; });
  s.datasource.readPage = async (ask) => { const page = await readPage(ask); if (ask.skip !== undefined) await gate; return page; };
  await s.seat.refresh();
  const [key] = s.seat.cuts.getSnapshot().keys();
  assert.ok(drawnWords(s).includes(key), '键就是画着的那段字');
  release(); await settled(); await frame();
  assert.deepEqual([s.datasource.asks.filter((x) => x.skip).map((x) => x.before - 1), drawnWords(s)[0]], [[0], picture.content[0].text]);
  await s.close();
});
await test('席位会话页照旧只看开头：末尾写「…」，不多问一次', async () => {
  const s = await open();
  Object.assign(s.datasource, { log: [said(0, '核一下', { time: T0 }), answer(1, essay(9_000, '甲泵'), { time: T0 + 1 })], size: Infinity });
  await s.seat.refresh(); await settled(); await frame();
  assert.deepEqual([s.datasource.asks, drawnWords(s)[1], lacking(s)], [[{ limit: 100 }], `${essay(9_000, '甲泵').slice(0, 4_000)}…`, []]);
  await s.close();
});
await test('节点给了空的一段（全是记账的）：接着往前要，最多连要五段；给到头了还是空的，就是没有话', async () => {
  const s = await open(), read = s.datasource.readPage;
  let empty = 3;
  s.datasource.size = 9;
  s.datasource.readPage = async (ask) => { const page = await read(ask); return empty-- > 0 ? { events: [], next: 90 - empty } : { ...page, events: page.events }; };
  await s.seat.refresh();
  assert.deepEqual([s.texts(), s.datasource.calls.length], [want(0, 8), 4]);
  await s.close();
  const t = await open();
  let n = 0;
  t.datasource.readPage = async () => ({ events: [], next: 100 - ++n });
  await t.seat.refresh();
  assert.deepEqual([n, t.snap().openState, t.snap().hasMore, t.snap().blank], [5, 'open', true, false]);
  t.datasource.readPage = async () => ({ events: [] });
  await t.seat.refresh();
  assert.deepEqual([t.snap().hasMore, t.snap().blank], [false, true]);
  await t.close();
});
await test('往前翻：读回来先放着，消息列表说接才接；放着的时候又来了新的，两头都在', async () => {
  const s = await open(), { session } = s.seat.binding;
  const chat = growing(s, 12);
  await s.seat.refresh();
  await session.loadOlder({ deferConsumption: true });
  assert.deepEqual([s.snap().historyLoadStatus, s.snap().hasMore, heard(s)], ['pendingConsumption', true, range(9, 12)]);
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
await test('放着的一页还没接，会话换了记录：那一页不要了', async () => {
  const s = await open(), { session } = s.seat.binding;
  const chat = growing(s, 12);
  await s.seat.refresh();
  await session.loadOlder({ deferConsumption: true });
  s.datasource.log = chat.log.map((e, k) => ({ ...e, content: [words(`合成长会话 ${k + 500}`)] }));
  await s.seat.refresh();
  assert.equal(session.consumeOlder(), false);
  assert.deepEqual([s.snap().historyLoadStatus, heard(s)], ['idle', range(509, 512)]);
  await s.close();
});
await test('往前翻没读到：写成没成，已经显示的不动，再点一次还能读', async () => {
  const s = await open(), { session } = s.seat.binding;
  await s.seat.refresh();
  s.datasource.problem = { text: '节点没应答', unavailable: false };
  await session.loadOlder({ deferConsumption: true });
  assert.deepEqual([s.snap().historyLoadStatus, s.snap().loadingOlder, s.snap().hasMore, s.texts()], ['error', false, true, want(5, 8)]);
  s.datasource.problem = null;
  await session.loadOlder({ deferConsumption: true });
  assert.equal(session.consumeOlder(), true);
  assert.deepEqual(s.texts(), want(3, 8));
  await s.close();
});
await test('消息带着时间；节点没给时间的：人说的没有，它说的带上记号，页面凭它不写成 1970 年', async () => {
  const s = await open();
  growing(s, 2);
  await s.seat.refresh();
  const times = (one) => one.rows().map((n) => [n.data.time, (n.data.finalNode ?? n.data).messageId]);
  assert.deepEqual(times(s), [[T0, 'seat-1:0'], [T0 + 1, 'seat-1:1']]);
  await s.close();
  const t = await open();
  t.datasource.log = LOG.slice(0, 2);
  await t.seat.refresh();
  assert.deepEqual(times(t), [[undefined, `seat-1:0${UNTIMED}`], [0, `seat-1:1${UNTIMED}`]]);
  await t.close();
});

console.log('二、两句话之间做了什么');
/** 一轮：说一句，系统塞一条，它想了想、看文件、跑命令，中途有人插一句，又算了一下，说完；再说一句 */
const at = (n) => ({ time: T0 + n * 1000 });
const WORK = [
  said(1, '对一下账', at(1)), said(2, '<system-reminder>几点了</system-reminder>', { ...at(2), from: 'host' }),
  answer(3, '先看文件', { ...at(3), think: '从哪看起', calls: [['c1', 'read', { file_path: '/合成/账.csv' }], ['c2', 'bash', { command: 'wc -l 账.csv', description: '数行数' }]] }),
  result(4, 'c1', '甲,1', at(4)), result(5, 'c2', '214\n[exit code: 0]', at(5)), said(6, '顺便看下乙', at(6)),
  answer(7, '', { ...at(7), calls: [['c3', 'run_code', { code: 'x', description: '算差额' }]] }), result(8, 'c3', '算不出来', { ...at(8), failed: true }), answer(9, '对完了', at(9)),
  said(10, '好', at(70)), answer(11, '不客气', at(71)),
];
const give = async (s, log) => { Object.assign(s.datasource, { log, size: Infinity }); await s.seat.refresh(); return s; };
const tools = (s) => s.rows().filter((n) => n.kind === 'tool-call').map((n) => n.data.root);

await test('做的每一件都在两句话中间，挂在它调的那个工具上；一轮从那句话起，到它答完止，写得出用时', async () => {
  const s = await give(await open(), WORK);
  s.stands(false, T0 + 71_000);
  assert.deepEqual(s.texts(), ['user:对一下账', 'context:<system-reminder>几点了</system-reminder>', 'assistant-step:先看文件', 'tool-call:read', 'tool-call:bash', 'user:顺便看下乙', 'tool-call:run_code', 'assistant-step:对完了', 'user:好', 'assistant-step:不客气']);
  assert.deepEqual(s.turns(), [['closed', 'completed', T0 + 1000, T0 + 9000], ['closed', 'completed', T0 + 70_000, T0 + 71_000]]);
  assert.deepEqual(tools(s).map((r) => [r.callId, r.content[0].text, r.isError]), [['c1', '甲,1', false], ['c2', '214\n[exit code: 0]', false], ['c3', '算不出来', true]]);
  const [first, second] = s.all().filter((n) => n.kind === 'turn-process').map((n) => n.data);
  assert.deepEqual([first.messageCount, first.toolCallCount, second.toolCallCount], [1, 3, 0]);
  await s.close();
});
await test('从画着的一行认得出是第几条：要会话里写着的文件，得说清写在哪一条里。工具那几行认的是它那一步的编号，说不出', async () => {
  const s = await give(await open(), [...WORK, said(212, '没写几点的'), answer(219, '也没写')]), at = (kind) => s.rows().filter((n) => n.kind === kind).map((n) => seqOfRow(n.key, 'seat-1'));
  assert.deepEqual([at('user'), at('context'), at('assistant-step'), at('tool-call')], [[1, 6, 10, 212], [2], [3, 9, 11, 219], [undefined, undefined, undefined]]);
  for (const n of s.rows()) assert.ok([undefined, Math.floor(n.anchorSeq / SEQ_SPAN)].includes(seqOfRow(n.key, 'seat-1')), n.key);
  assert.deepEqual([seqOfRow('', 'seat-1'), seqOfRow('4:userseat-2:5', 'seat-1'), seqOfRow('4:userseat-1:甲', 'seat-1'), seqOfRow('14:assistant-step7', 'seat-1')], [undefined, undefined, undefined, undefined]);
  await s.close();
});
await test('一件一件接上，和一次读完，画出来的一模一样', async () => {
  const LONG = [...WORK, said(12, '再查一下丙', at(200)),
    answer(13, '查', { ...at(201), calls: [['c4', 'grep', { pattern: '丙' }], ['c5', 'glob', { pattern: '*.csv' }]] }), result(14, 'c5', '一个', at(202)), result(15, 'c5', '又回了一遍', at(203)), result(16, '没见过', '不知道是谁的', at(204)),
    said(17, '[A2A nudge] 有一条回执没确认', { ...at(205), from: 'a2a-relay' }), answer(18, '先到这', at(206)), said(19, '<system-reminder>收尾</system-reminder>', { ...at(207), from: 'host' }), answer(20, '', { ...at(208), calls: [['c6', 'bash', '{"command":"ls","descr', true]] })];
  const whole = await give(await open(), LONG), grown = await open(), paged = await open();
  for (let n = 1; n <= LONG.length; n++) { await give(grown, LONG.slice(0, n)); if (n > 1) assert.equal(grown.seat.binding.eventSource.getSnapshot().change.kind, 'append', `第 ${n} 件`); }
  assert.equal(grown.drawn(), whole.drawn());
  Object.assign(paged.datasource, { log: LONG, size: 3 });
  await paged.seat.refresh();
  for (const source = paged.seat.binding.eventSource; paged.snap().hasMore;) {
    const { revision } = source.getSnapshot();
    await paged.seat.binding.session.loadOlder();
    const now = source.getSnapshot();
    if (now.revision !== revision) assert.equal(now.change.kind, 'prepend', '往前接，已经画着的不重画');
  }
  // 从后往前数的轮号不一样，别的都一样
  const shape = (s) => [s.texts(), s.turns(), tools(s).map((r) => [r.callId, r.content?.[0]?.text])];
  assert.deepEqual(shape(paged), shape(whole));
  assert.deepEqual(tools(whole).slice(3).map((r) => [r.callId, r.content?.[0]?.text]), [['c4', undefined], ['c5', '一个'], ['c6', undefined]], '一个调用只认头一个结果；不知道是谁的结果不画');
  for (const s of [whole, grown, paged]) await s.close();
});
await test('别人说了一句：它不是最后一行，消息列表就不把正往上看的人拉下来；开头的、插进来的都一样', async () => {
  for (const log of [WORK.slice(0, 6), WORK.slice(0, 10)]) {
    const s = await give(await open(), log);
    assert.deepEqual([s.rows().at(-1).kind, s.all().at(-1).kind], ['user', 'wm-quiet']);
    await s.close();
  }
});
await test('报来明确中断时，已经说过进展的一轮也写已停止；旧清单不能替新一轮收尾', async () => {
  const s = await give(await open(), [said(1, '查这批', at(1)), answer(2, '查到一半', at(2))]);
  const abort = (when) => s.seat.setStanding({ running: false, stopped: true, aborted: true, at: when, asked: Date.now() });
  abort(at(1).time);
  assert.equal(s.turns()[0][0], 'open');
  abort(at(3).time);
  assert.equal(s.turns()[0][1], 'aborted');
  await s.seat.refresh();
  assert.equal(s.turns()[0][1], 'aborted');
  await s.close();
});
await test('正在干活：最后一轮开着，没有结果的那个调用还在等；停了才算完，写明是说完了还是没说完', async () => {
  const s = await give(await open(), WORK.slice(0, 7));
  s.stands(true, T0 + 7000);
  assert.deepEqual([s.snap().running, s.turns()], [true, [['open', undefined, T0 + 1000, undefined]]]);
  assert.equal(tools(s).at(-1).content, undefined);
  // 清单说它歇下了，手上最后还是那个调用：可能答话刚写完、还没读到，先不下结论，马上再读一遍
  s.datasource.log = WORK.slice(0, 9);
  s.stands(false, T0 + 9000);
  assert.equal(s.turns()[0][0], 'open');
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([s.texts().at(-1), s.turns()], ['assistant-step:对完了', [['closed', 'completed', T0 + 1000, T0 + 9000]]]);
  await s.close();
  const t = await give(await open(), WORK.slice(0, 7));
  t.stands(true, T0 + 7000); t.stands(false, T0 + 7000);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(t.turns(), [['closed', 'aborted', T0 + 1000, T0 + 7000]], '再读过一遍还是停在那：没说完就停了');
  await t.close();
});
await test('一轮很长，打开时往前读到问它的那句、那一轮的开头：在干活的才铺得开，停了的才写得出用时；最多再读四段，还没见到就写一句，接着翻到了就收掉', async () => {
  const long = (n) => [said(1, '上一件好了吗', at(0)), answer(2, '好了', at(1)), said(3, '核这一批', at(10)),
    ...Array.from({ length: n }, (_, i) => [answer(4 + 2 * i, '', { ...at(11 + i), calls: [[`w${i}`, 'read', { file_path: '/合成' }]] }), result(5 + 2 * i, `w${i}`, '对', at(11 + i))]).flat()];
  const show = async (n, running, broken, waits) => {
    const s = await open(), read = s.datasource.readPage;
    Object.assign(s.datasource, { log: long(n), size: 100, readPage: async (ask) => (broken && ask.before !== undefined ? (s.datasource.calls.push(['read', ask.before]), { events: [], problem: { text: '没读到', unavailable: false } }) : read(ask)) });
    if (running !== undefined) s.stands(running, T0 + 900_000, waits);
    await s.seat.refresh();
    const got = [s.datasource.calls.length, s.turns().at(-1), s.rows().length, s.snap().long];
    await s.close();
    return got;
  };
  assert.deepEqual(await show(110, true), [3, ['open', undefined, T0 + 10_000, undefined], 113, false]);
  assert.deepEqual(await show(40, true), [1, ['open', undefined, T0 + 10_000, undefined], 43, false], '开头就在这一页里的，不多读');
  assert.deepEqual(await show(110, false), [3, ['closed', 'aborted', T0 + 10_000, T0 + 120_000], 113, false], '停着的也一样');
  assert.deepEqual([await show(110, false, false, true), await show(110)], [[3, ['open', undefined, T0 + 10_000, undefined], 113, false], [3, ['open', undefined, T0 + 10_000, undefined], 113, false]], '在等人的、还不知道它在不在干活的，也一样');
  assert.deepEqual(await show(400, true), [5, ['unknown', undefined, undefined, undefined], 249, true]);
  assert.deepEqual(await show(110, true, true), [2, ['unknown', undefined, undefined, undefined], 49, true], '往前读没成的，先画手上这一页');
  // 说完了的一轮，中间系统又塞过提示：那不算有人说话，接着往前读
  const s = await open(), told = Array.from({ length: 130 }, (_, i) => [said(4 + 2 * i, '<system-reminder>第几件</system-reminder>', { ...at(11 + i), from: 'host' }), answer(5 + 2 * i, `第 ${i} 件核过了`, at(11 + i))]).flat();
  Object.assign(s.datasource, { log: [...long(0), ...told], size: 100 });
  s.stands(false, T0 + 900_000);
  await s.seat.refresh();
  assert.deepEqual([s.datasource.calls.length, s.snap().long, s.rows().some((r) => r.data?.content?.[0]?.text === '核这一批')], [3, false, true]);
  await s.close();
  // 做到一半有人插过话：光有插的那句不够，还要读到这一轮的开头
  const p = await open();
  Object.assign(p.datasource, { log: [...long(110), said(224, '第 7 件先放一放', at(121))], size: 100 });
  p.stands(true, T0 + 900_000);
  await p.seat.refresh();
  assert.deepEqual([p.datasource.calls.length, p.turns().at(-1), p.rows().length], [3, ['open', undefined, T0 + 10_000, undefined], 114]);
  await p.close();
  // 别的智能体后来又说过一句：停着的，还要往前找到人问的、没答的那一句，和清单上说的一样
  const r = await open();
  Object.assign(r.datasource, { log: [...long(60), said(124, '顺便看看二号泵', { ...at(200), from: 'a2a-relay' }), answer(125, '', { ...at(201), calls: [['r', 'read', { file_path: '/合成' }]] }), result(126, 'r', '对', at(202))], size: 100 });
  r.stands(false, T0 + 900_000);
  await r.seat.refresh();
  assert.deepEqual([r.datasource.calls.length, r.all().find((n) => n.kind === 'wm-left')?.data.ask], [2, '核这一批']);
  await r.close();
  // 补了几段还没见到的，人接着往前翻，见到了那句就收掉
  const t = await open();
  Object.assign(t.datasource, { log: long(400), size: 100 });
  t.stands(false, T0 + 900_000);
  await t.seat.refresh();
  const seen = [t.snap().long];
  while (t.snap().hasMore) { await t.seat.binding.session.loadOlder(); seen.push(t.snap().long); }
  assert.deepEqual([seen, t.turns().at(-1)], [[true, true, true, true, false], ['closed', 'aborted', T0 + 10_000, T0 + 410_000]]);
  await t.close();
  // 整个会话都没有人说过话、又没到头的，读过几段就算了；一页里什么都没有的，不出错
  const none = await open();
  none.stands(false, T0 + 900_000);
  Object.assign(none.datasource, { readPage: async (ask) => { none.datasource.calls.push(['read', ask.before]); return { events: [], next: (ask.before ?? 1000) - 1 }; } });
  await none.seat.refresh();
  assert.deepEqual([none.datasource.calls.length, none.snap().openState, none.snap().long], [5, 'open', true]);
  await none.close();
});
await test('同时调几个工具、一个工具记一行的（Claude Code）：先回来的先写上，还没回来的照旧等着，不写成「已中断」', async () => {
  const both = [said(1, '查两样', at(1)), answer(2, '', { ...at(2), calls: [['p1', 'Bash', { command: 'sleep 9' }]] }), answer(3, '', { ...at(3), calls: [['p2', 'Read', { file_path: '/甲' }]] }), result(4, 'p2', '甲', at(4))];
  const s = await give(await open(), both), now = () => tools(s).map((r) => [r.callId, r.error?.code, r.content?.[0]?.text]);
  s.stands(true, T0 + 4000);
  assert.deepEqual(now(), [['p1', undefined, undefined], ['p2', undefined, '甲']]);
  await give(s, [...both, result(5, 'p1', '好了', at(5)), answer(6, '两样都有', at(6))]);
  assert.equal(s.seat.binding.eventSource.getSnapshot().change.kind, 'append');
  assert.deepEqual(now(), [['p1', undefined, '好了'], ['p2', undefined, '甲']]);
  await s.close();
  // 一直没回来、这一轮就完了的，才写中断
  const t = await give(await open(), [...both, answer(6, '先说到这', at(6))]);
  t.stands(false, T0 + 6000);
  assert.deepEqual(tools(t).map((r) => [r.callId, r.error?.code]), [['p1', 'interrupted'], ['p2', undefined]]);
  await t.close();
});
await test('清单比窗口旧：不说这一轮完了；说完了在等人的，这一轮完了；说完了以后又接着干，那句「完了」收回', async () => {
  const s = await give(await open(), WORK.slice(0, 9));
  s.stands(false, T0 + 5000);
  assert.equal(s.turns()[0][0], 'open', '清单还没看到最后这一件');
  s.stands(false, T0 + 9000, true);
  assert.deepEqual(s.turns(), [['closed', 'completed', T0 + 1000, T0 + 9000]]);
  await give(s, [...WORK.slice(0, 9), answer(10, '还有一处', at(12))]);
  assert.deepEqual(s.turns(), [['open', undefined, T0 + 1000, undefined]]);
  await s.close();
  // 挂着一个还没回的调用在等人（比如问了一句、等你选）：读多少遍都不写成停了
  const t = await give(await open(), WORK.slice(0, 7));
  t.stands(false, T0 + 7000, true);
  await t.seat.refresh();
  assert.deepEqual([t.turns()[0][0], tools(t).at(-1).error], ['open', undefined]);
  await t.close();
  // 记录里没写时刻的：窗口读到以后才去问的清单说它停了，才算数；同一毫秒里问的也是后问的
  const clock = Date.now; Date.now = () => T0;
  try {
    const u = await give(await open(), [said(1, '做一件'), answer(2, '做完了')]), now = [T0 - 1, T0].map((asked) => { u.seat.setStanding({ running: false, stopped: true, asked }); return u.turns()[0][1]; });
    assert.deepEqual(now, [undefined, 'completed']);
    await u.close();
  } finally { Date.now = clock; }
});
await test('从哪一句起是新的一轮：它答完以后的；停了一分钟以上、人才说的。做到一半插进来的、系统塞的提示不算', async () => {
  const s = await give(await open(), [
    said(1, '甲', at(0)), answer(2, '', { ...at(1), calls: [['a', 'bash', { command: 'sleep' }]] }), said(3, '插一句', at(30)), said(4, '<system-reminder>压缩过了</system-reminder>', { ...at(200), from: 'host' }), result(5, 'a', '好', at(201)),
    said(6, '隔了好久', at(400)), answer(7, '在', at(401)), said(8, '<system-reminder>又一条</system-reminder>', { ...at(402), from: 'host' }),
  ]);
  assert.deepEqual(s.turns().map((t) => t.slice(1)), [['aborted', T0, T0 + 201_000], ['completed', T0 + 400_000, T0 + 401_000]]);
  await s.close();
});
await test('它答完以后系统塞的提示：停在末尾先不画，不写成它在想、也不写成停了；它接着干就是那一轮的开头，没人理的收成一行', async () => {
  const note = (seq, n, text = `第 ${seq} 条`) => said(seq, `<system-reminder>${text}</system-reminder>`, { ...at(n), from: 'host' });
  const log = [said(1, '甲', at(0)), answer(2, '好', at(1)), note(3, 2), note(4, 900)], s = await give(await open(), log);
  s.stands(false, T0 + 900_000);
  assert.deepEqual([s.texts(), s.turns()], [['user:甲', 'assistant-step:好'], [['closed', 'completed', T0, T0 + 1000]]]);
  // 隔了好久人才说下一句：那两条没人理，收成一行，不算进哪一轮
  const step = async (...more) => { await give(s, [...s.datasource.log, ...more]); assert.equal(s.seat.binding.eventSource.getSnapshot().change.kind, 'append'); return s.texts(); };
  assert.deepEqual((await step(said(5, '乙', at(2000)))).slice(2), ['context:<system-reminder>第 3 条</system-reminder>\n\n<system-reminder>第 4 条</system-reminder>', 'user:乙']);
  const [line] = s.rows().filter((n) => n.kind === 'context');
  assert.deepEqual([line.data.source.kind, line.location.kind], ['2 条', 'session']);
  // 提示来了它就接着干：从提示那一刻算起，提示在这一轮里头
  await step(answer(6, '在做', at(2001)), note(7, 3000));
  assert.deepEqual((await step(answer(8, '做完了', at(3060)))).slice(-2), ['context:<system-reminder>第 7 条</system-reminder>', 'assistant-step:做完了']);
  s.stands(false, T0 + 3_060_000);
  assert.deepEqual(s.turns().at(-1), ['closed', 'completed', T0 + 3_000_000, T0 + 3_060_000]);
  await s.close();
  // 谁都还没说过话的：提示照样有一行，不是一个空窗口
  const quiet = await give(await open(), [note(1, 0), note(2, 900)]);
  quiet.stands(false, T0 + 900_000);
  assert.deepEqual([quiet.texts(), quiet.turns()], [['context:<system-reminder>第 1 条</system-reminder>\n\n<system-reminder>第 2 条</system-reminder>'], []]);
  await quiet.close();
});
await test('更早的读不到了：那一句自己占一行，话写在外面，不用点开就看得到；后面隔了很久、马上就有人说话、正做到一半，都不跟着哪一轮折进去。人打的一样的字，还是他说的', async () => {
  const LOST = '更早的内容在备份里，现在读不到', lost = said(1, `${LOST}：那台电脑上的备份不在了。`, { ...at(0), from: 'host' }), tip = said(2, '<system-reminder>几点了</system-reminder>', { ...at(1), from: 'host' });
  const shown = async (...log) => { const s = await give(await open(), log), rows = s.rows().filter((n) => n.kind === 'context').map((n) => n.data.source.kind), all = s.texts(), turns = s.turns().length; await s.close(); return [rows, all.length, all[0].includes('那台电脑上的备份不在了'), turns]; };
  assert.deepEqual(await shown(lost, said(3, '接着排', at(900)), answer(4, '好', at(901))), [[LOST], 3, true, 1]);
  assert.deepEqual(await shown(lost, tip, said(3, '接着排', at(900)), answer(4, '好', at(901))), [[LOST], 3, true, 1]);
  assert.deepEqual(await shown(lost, said(3, '接着排', at(5)), answer(4, '好', at(6))), [[LOST], 3, true, 1]);
  assert.deepEqual(await shown(lost, answer(2, '', { ...at(1), calls: [['a', 'bash', { command: 'ls' }]] }), result(3, 'a', '好', at(2)), answer(4, '好', at(3))), [[LOST], 3, true, 1]);
  assert.deepEqual(await shown(said(1, `${LOST}？`, at(0)), answer(2, '在另一台上。', at(1))), [[], 2, false, 1]);
});
/** 写着「这句还没有回答」的那一行：不挨着问的那句时，写出是哪一句 */
const unsaid = (s) => s.all().filter((n) => n.kind === 'wm-left' && n.anchorSeq === s.snap().left).map((n) => n.data.ask ?? '');
/** 清单说它歇下了；再读过一遍才算停 */
const rests = async (s, n) => { s.stands(false, T0 + n * 1000); await frame(); return unsaid(s); };
await test('他在窗口里打给程序的命令：折成一行，外面就写着打了什么，点开看程序答的；不画成他说的话，没人答也不写「还没有回答」。做到一半打的，还在那一轮里', async () => {
  const typed = (seq, n, text) => said(seq, text, { ...at(n), from: 'command' }), told = (seq, n, text) => said(seq, text, { ...at(n), from: 'host' });
  const s = await give(await open(), [said(1, '甲', at(0)), answer(2, '好', at(1)), typed(3, 100, '/model'), told(4, 101, '换成了 Opus 9.1'), typed(5, 200, '/usage'), told(6, 201, '用了一半'), typed(7, 202, '/usage')]);
  s.stands(false, T0 + 900_000); await frame();
  assert.deepEqual([s.texts(), unsaid(s), s.turns().length], [['user:甲', 'assistant-step:好'], [], 1], '停在末尾的先不画，也不是一句没人答的话');
  await give(s, [...s.datasource.log, said(8, '乙', at(2000)), answer(9, '在', { ...at(2001), calls: [['a', 'bash', { command: 'ls' }]] }), typed(10, 2002, '!ls 甲\n乙'), result(11, 'a', '好', at(2003)), answer(12, '做完了', at(2004))]);
  const rows = s.rows().filter((n) => n.kind === 'context');
  assert.deepEqual(rows.map((n) => n.data.source.kind), ['在窗口里打的 /model、/usage', '在窗口里打的 !ls 甲']);
  assert.deepEqual([s.texts()[2], s.texts().filter((t) => t.startsWith('user:')), s.turns().length], ['context:/model\n\n换成了 Opus 9.1\n\n/usage\n\n用了一半\n\n/usage', ['user:甲', 'user:乙'], 2]);
  await s.close();
  // 整个会话只有命令的（刚清空过），照样有一行；很长的只写开头
  const fresh = await give(await open(), [typed(1, 0, `/goal ${'长'.repeat(300)}`)]);
  assert.deepEqual(fresh.rows().filter((n) => n.kind === 'context').map((n) => n.data.source.kind), [`在窗口里打的 /goal ${'长'.repeat(114)}`]);
  await fresh.close();
});
await test('人问的它没答完就停了：停的地方写一行；又干起来、又说了话就不写了，已经画着的不重画', async () => {
  const s = await give(await open(), WORK.slice(0, 10)), more = async (...log) => { await give(s, [...s.datasource.log, ...log]); assert.equal(s.seat.binding.eventSource.getSnapshot().change.kind, 'append'); return unsaid(s); };
  assert.deepEqual([unsaid(s), s.snap().left], [[], null], '不知道停没停的（席位会话的抽屉），不替它说');
  assert.deepEqual([await rests(s, 70), s.turns().at(-1).slice(0, 2), s.all().filter((n) => !/^turn-/.test(n.kind)).at(-1).kind], [[''], ['closed', 'aborted'], 'wm-left']);
  s.stands(true, T0 + 70_000);
  assert.deepEqual(unsaid(s), []);
  assert.deepEqual([await rests(s, 70), await more(said(11, '在吗', at(90))), await more(answer(12, '在', at(91))), await rests(s, 91)], [[''], [], [], []]);
  await s.close();
});
await test('问的那句不挨着的，写出是哪一句；中间只隔着系统提示的不用写。答完了的、人自己按停的、不是人问的，都没有这一行', async () => {
  const ask = said(1, '对一下账', at(1)), step = [answer(2, '先看看', { ...at(2), calls: [['a', 'bash', { command: 'ls' }]] }), result(3, 'a', '好', at(3))], note = said(4, '<system-reminder>几点了</system-reminder>', { ...at(4), from: 'host' });
  const relay = said(5, '[A2A direct] (task t) 已验证来源 http://a.example:1 from "仓库助理" (routed to 对账队) sent:\n\n到了没', { ...at(5), from: 'a2a-relay' }), left = async (...log) => { const s = await give(await open(), log), got = await rests(s, 900); await s.close(); return got; };
  assert.deepEqual([await left(ask, ...step), await left(ask, note), await left(ask, ...step, note, relay)], [['对一下账'], [''], ['对一下账']]);
  assert.deepEqual([await left(ask, ...step, answer(6, '对完了', at(6))), await left(ask, ...step, said(6, '[Request interrupted by user]', at(6))), await left(relay), await left(note)], [[], [], [], []]);
});
await test('刚说的一句先等一分钟再写没答：叫醒它、排上队都要工夫；在这里按停的不用等', async () => {
  const clock = Date.now, now = clock(), log = [...WORK.slice(0, 9), said(10, '好', { time: now - 5000 })];
  const s = await give(await open(), log), last = (x) => [x.turns().at(-1)[0], unsaid(x)];
  s.stands(false, now); await frame();
  const early = last(s);
  Date.now = () => now + 56_000;
  try { await s.seat.refresh(true); } finally { Date.now = clock; }
  assert.deepEqual([early, last(s)], [['open', []], ['closed', ['']]]);
  await s.close();
  const t = await give(await open(), log);
  t.stands(true, now); await t.seat.binding.session.cancel(); t.stands(false, now); await frame();
  assert.deepEqual(last(t), ['closed', ['']]);
  // 停过以后又说了一句：重新等
  t.datasource.send = async () => { t.datasource.log = [...log, said(11, '接着做', { time: now })]; return { ok: true, data: 'ok' }; };
  await t.seat.binding.session.prompt([{ type: 'text', text: '接着做' }], 'queue'); t.stands(false, now + 1); await frame();
  assert.deepEqual(last(t), ['open', []]);
  await t.close();
});
await test('别家的工具换成对话组件认得的名字和参数；名字恰好和对象自带的一样也不出错', async () => {
  const s = await give(await open(), [said(1, '看看', at(1)), answer(2, '', { ...at(2), calls: [
    ['a', 'Read', { file_path: '/a' }], ['b', 'run_command', { CommandLine: 'ls', toolSummary: '列目录', Cwd: '/' }], ['c', 'edit_file', { Path: '/a', Target: '旧', Replacement: '新' }], ['d', 'mcp__x__y', { q: 1 }], ['e', 'constructor', {}], ['f', 'read_file', '不是 JSON'],
  ] })]);
  assert.deepEqual(tools(s).map((r) => [r.name, r.args.chunks.join('')]), [['read', '{"file_path":"/a"}'], ['bash', '{"command":"ls","description":"列目录","Cwd":"/"}'], ['edit', '{"file_path":"/a","old_string":"旧","new_string":"新"}'], ['mcp__x__y', '{"q":1}'], ['constructor', '{}'], ['read', '不是 JSON']]);
  await s.close();
});
await test('只给了开头的参数补成读得懂的；只给了开头的结果分成两段，卡片就不会当它成了', async () => {
  const full = JSON.stringify({ command: 'echo "一\\n二"', list: [1, { a: '丙\u4e2d' }, null], last: '尾' });
  for (let n = 1; n < full.length; n++) {
    const whole = JSON.parse(wholeJson(full.slice(0, n)));
    if (n > 40) assert.match(whole.command, /^echo/, full.slice(0, n));
  }
  assert.equal(wholeJson('{"command":"ls'), '{"command":"ls…"}');
  assert.equal(wholeJson('{"command":"ls","descr'), '{"command":"ls"}');
  assert.equal(wholeJson('不是 JSON'), '不是 JSON…');
  const s = await give(await open(), [said(1, '跑一下', at(1)), answer(2, '', { ...at(2), calls: [['a', 'bash', '{"command":"ls -l /合成', true]] }), result(3, 'a', '第一行', { ...at(3), cut: true })]);
  assert.deepEqual([tools(s)[0].args.chunks, tools(s)[0].content.map((b) => b.text)], [['{"command":"ls -l /合成…"}'], ['第一行', '（太长，这里只有开头）']]);
  await s.close();
});

const CODE = { code: 'await tools.present({ files })' };
await test('它交出来的文件：官方的卡片拿得到路径和那句说明，照它写的原样，算在那一轮里，不另占一行；交了两回的认后一回', async () => {
  const report = 'D:\\合成\\巡检\\报告.md', plot = 'D:\\合成\\巡检\\图.png';
  const s = await give(await open(), [said(0, '出一份报告'), answer(1, '', { calls: [['c1', 'run_code', CODE]] }), handed(2, { path: report, description: '第一稿' }, { path: plot }), result(3, 'c1', 'ok'),
    answer(4, '', { calls: [['c2', 'run_code', CODE]] }), handed(5, { path: report, description: '改过的' }), result(6, 'c2', 'ok'), answer(7, '做好了：`报告.md`。')]);
  assert.deepEqual(s.cards(), [[report, '改过的', 5], [plot, undefined, 2]]);
  assert.deepEqual(s.texts(), ['user:出一份报告', 'tool-call:run_code', 'tool-call:run_code', 'assistant-step:做好了：`报告.md`。']);
  assert.deepEqual([s.named('报告.md'), s.named('图.png'), s.named('别的.md')], [report, plot, undefined]);
  assert.deepEqual([s.seat.handed('D:/合成/巡检/报告.md'), s.seat.handed(plot), s.seat.handed('D:/合成/巡检/别的.md')], [{ path: report, at: 5 }, { path: plot, at: 2 }, undefined], '点了去问那台：路径照它写的原样，写明在哪一条里');
  s.datasource.log.push(said(8, '谢谢'), answer(9, '好的。'));
  await s.seat.refresh();
  assert.deepEqual([s.cards(), s.named('报告.md')], [[], undefined], '只算它交的那一轮');
  assert.deepEqual(s.seat.handed(report), { path: report, at: 5 });
  await s.close();
});
await test('它这一轮写过、改过的文件：回话里只写了名字的，认成那条路径；同名的有两个就不认', async () => {
  const s = await give(await open(), [said(0, '写两份'), answer(1, '', { calls: [['w1', 'Write', { file_path: '/合成/甲/读数.md', content: '一' }], ['w2', 'Write', { file_path: '/合成/甲/说明.md', content: '二' }], ['e1', 'edit_file', { Path: '/合成/乙/说明.md', Target: '旧', Replacement: '新' }]] }),
    result(2, 'w1', 'ok'), result(3, 'w2', 'ok'), result(4, 'e1', 'ok'), answer(5, '写好了：`读数.md`、`说明.md`。')]);
  assert.deepEqual([s.cards(), s.named('读数.md'), s.named('说明.md')], [[], '/合成/甲/读数.md', undefined]);
  await s.close();
});
await test('很长的一轮，开头还没读到：手上有的几件里交出来的，照样有卡片；往前翻到开头，还是那几张', async () => {
  const s = await open({ slow: true }), file = '/合成/巡检/报告.md';
  s.datasource.size = 6;
  s.datasource.log = [said(0, '出一份报告'), answer(1, '', { calls: [['c1', 'run_code', CODE]] }), result(2, 'c1', 'ok'), answer(3, '', { calls: [['c2', 'run_code', CODE]] }), result(4, 'c2', 'ok'),
    answer(5, '', { calls: [['c3', 'run_code', CODE]] }), handed(6, { path: file }), result(7, 'c3', 'ok'), answer(8, '做好了。')];
  await s.seat.refresh();
  s.stands(false, T0);
  assert.deepEqual([s.turns()[0], s.cards(), s.named('报告.md')], [['closed', 'completed', undefined, undefined], [[file, undefined, 6]], file]);
  s.datasource.log.push(said(9, '再来一份'), answer(10, '', { calls: [['c4', 'run_code', CODE]] }), handed(11, { path: '/合成/巡检/第二份.md' }));
  await s.seat.refresh();
  assert.deepEqual(s.cards(), [['/合成/巡检/第二份.md', undefined, 11]]);
  await s.seat.binding.session.loadOlder();
  assert.deepEqual([[...s.ui.binding('seat-1').target('chat').getSnapshot().timeline.turns.values()][0].data.get('deliverables').presented.map((f) => f.path)], [[file]]);
  await s.close();
});

console.log('三、写');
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

await test('没发成的原因只写在输入框上面，刷新成功后收掉；上游那一格一直空着，不然它另弹一条带英文代号的', async () => {
  const s = await open();
  await s.seat.refresh();
  const state = () => { const { unsent, promptError } = s.seat.binding.session.getSnapshot(); assert.equal(promptError, null); return unsent; };
  s.datasource.send = async () => ({ ok: false, text: '未收到操作结果，请先刷新会话确认。', unavailable: true });
  await s.seat.binding.session.prompt([{ type: 'text', text: '甲' }], 'queue');
  assert.equal(state(), '未收到操作结果，请先刷新会话确认。');
  await s.seat.refresh();
  assert.equal(state(), null);
  await s.seat.binding.session.prompt([{ type: 'image' }], 'queue');
  assert.match(state(), /只能发纯文字/);
});

await test('页面自己定时重读：没发成的那句提示留着，人还没看到', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.send = async () => ({ ok: false, text: '没收到答复', unavailable: false });
  await s.seat.binding.session.prompt([{ type: 'text', text: '甲' }], 'queue');
  await s.seat.refresh(true);
  assert.equal(s.seat.binding.session.getSnapshot().unsent, '没收到答复');
  s.datasource.send = async () => ({ ok: true, data: 'ok' });
  await s.seat.binding.session.prompt([{ type: 'text', text: '乙' }], 'queue');
  assert.equal(s.seat.binding.session.getSnapshot().unsent, null);
  await s.close();
});
await test('在不在跑由页面告诉它', async () => {
  const s = await open();
  const running = () => s.seat.binding.session.getSnapshot().running;
  assert.equal(running(), false);
  s.stands(true);
  assert.equal(running(), true);
  s.stands(false);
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
/** 会话里又多出几句对它说的（节点可能在正文前加一行代输入标记） */
const arrive = (s, ...texts) => { s.datasource.log = [...s.datasource.log, ...texts.map((text, k) => said(s.datasource.log.at(-1).seq + 1 + k, text))]; };

await test('发成功的话先列出来，写明排队还是插话；在会话里出现以后换成会话里的那一条', async () => {
  const s = await open();
  await s.seat.refresh();
  s.stands(true);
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
  s.stands(true);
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

await test('发的工夫里定时重读已经读到它了：不再另写一条，答的那句也不留', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.send = async () => { arrive(s, '甲'); await s.seat.refresh(true); return { ok: true, data: '已叫醒它。' }; };
  await say(s, '甲');
  assert.deepEqual([s.texts().filter((t) => t === 'user:甲').length, sentOf(s), s.snap().receipt], [1, [], null]);
  await s.close();
});
await test('写在输入框上面的一句（点了文件写的路径）：留到下一次发，不跟着会话里新来的话收掉', async () => {
  const s = await open();
  await s.seat.refresh();
  s.seat.note('路径已复制：/合成/甲.md');
  arrive(s, '乙');
  await s.seat.refresh(true); await frame();
  assert.equal(s.snap().receipt, '路径已复制：/合成/甲.md');
  await say(s, '丙');
  assert.equal(s.snap().receipt, 'ok');
  await s.close();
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

await test('没算在干活、页面照样给他挑先后的（停在一个框上），照他挑的送；歇着的、在干活的照输入框说的', async () => {
  const s = await open({ sendMode: () => 'steer' });
  await s.seat.refresh();
  const at = (more) => s.seat.setStanding({ running: false, stopped: false, asked: Date.now(), ...more });
  at({ picks: true }); await say(s, '甲'); at({ stopped: true }); await say(s, '乙'); at({ running: true }); await say(s, '丙');
  assert.deepEqual(s.datasource.calls.filter((c) => c[0] === 'send'), [['send', 'steer', '甲'], ['send', 'queue', '乙'], ['send', 'queue', '丙']]);
  assert.deepEqual(sentOf(s), ['steering:甲', 'transcript:乙', 'queued:丙']);
  await s.close();
});
await test('空着的窗口：直接送，他上次挑过「排在后面」也不照那样；画在对话里，不算排着。它又忙起来，照输入框说的', async () => {
  const s = await open({ sendMode: () => 'queue' });
  await s.seat.refresh();
  const at = (more) => s.seat.setStanding({ running: false, stopped: false, asked: Date.now(), ...more });
  at({ stopped: true, straight: true }); await say(s, '甲'); at({ running: true }); await say(s, '乙');
  assert.deepEqual(s.datasource.calls.filter((c) => c[0] === 'send'), [['send', 'steer', '甲'], ['send', 'queue', '乙']]);
  assert.deepEqual(sentOf(s), ['transcript:甲', 'queued:乙']);
  await s.close();
});
await test('清单里记的是实际发出去的方式：选了「发给当前轮」就记发给当前轮', async () => {
  const s = await open({ sendMode: () => 'steer' });
  await s.seat.refresh();
  await say(s, '插一句');
  assert.deepEqual(sentOf(s), ['steering:插一句']);
});

/** 换上一份空的浏览器存储，办完还回去 */
const inBrowser = async (run) => {
  const mem = new Map(), was = globalThis.localStorage, put = (value) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
  put({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); }, removeItem: (k) => { mem.delete(k); } });
  try { await run(mem); } finally { put(was); }
};
const shelf = (who = '甲') => unseenIn(who, 'seat-1');
/** 同一个会话关掉再打开：刷新、换一页再回来。记录和浏览器里存的还是那一份 */
const reopen = async (s, extra = {}) => {
  await s.close();
  const again = await open({ shelf: shelf(), ...extra }), { log, size, after } = s.datasource;
  Object.assign(again.datasource, { log, size, after });
  await again.seat.refresh(); await frame();
  return again;
};
await test('打进在忙的窗口的一句：列在队里，那台怎么答的也写着；它的记录里有了，一起收掉', async () => {
  const s = await open();
  await s.seat.refresh(); s.stands(true);
  s.datasource.send = async () => ({ ok: true, data: '它在忙，这一步完了就看到。', queued: true });
  await say(s, '先核三号仓', 'steer');
  assert.deepEqual([sentOf(s), s.snap().receipt], [['queued:先核三号仓'], '它在忙，这一步完了就看到。']);
  arrive(s, '先核三号仓');
  await s.seat.refresh(true); await frame();
  assert.deepEqual([sentOf(s), s.snap().receipt], [[], null]);
  await s.close();
});
await test('说出去还没看到的，关掉再打开还列着，排着的写排着；看到了就不再记', async () => inBrowser(async (mem) => {
  let s = await open({ shelf: shelf() });
  await s.seat.refresh();
  await say(s, '先核三号仓'); s.stands(true); await say(s, '再核四号仓');
  const ids = () => s.snap().pendingSubmissions.map((m) => m.requestId), was = ids();
  s = await reopen(s);
  assert.deepEqual([sentOf(s), ids()], [['transcript:先核三号仓', 'queued:再核四号仓'], was]);
  await say(s, '还有五号仓');
  assert.equal(new Set(ids()).size, 3, '新说的不和上次的撞编号');
  arrive(s, '先核三号仓');
  await s.seat.refresh(true); await frame();
  s = await reopen(s);
  assert.deepEqual(sentOf(s), ['queued:再核四号仓', 'transcript:还有五号仓'], '看到了的那句不再回来');
  arrive(s, '再核四号仓', '还有五号仓');
  await s.seat.refresh(true); await frame();
  assert.deepEqual([sentOf(s), mem.size], [[], 0]);
  await s.close();
}));
await test('记录里早有同样一句的，关掉再打开也不当成已经收下', async () => inBrowser(async () => {
  let s = await open({ shelf: shelf() });
  await s.seat.refresh();
  await say(s, '合成第 6 条');
  s = await reopen(s);
  assert.deepEqual(sentOf(s), ['transcript:合成第 6 条']);
  arrive(s, '合成第 6 条');
  await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), []);
  await s.close();
}));
await test('走开的工夫它做了一大段：回头只找说过的话，收下了的不再列，确实没有的接着列；隔得太远的看不出来，不再提', async () => inBrowser(async (mem) => {
  for (const after of [true, false]) for (const [size, took, left] of [[4, true, []], [4, false, ['transcript:先核三号仓']], [2, false, []]]) {
    let s = await open({ slow: true, shelf: shelf() });
    Object.assign(s.datasource, { size, after });
    await s.seat.refresh();
    await say(s, '先核三号仓');
    s.datasource.log = [...LOG, ...Array.from({ length: 12 }, (_, i) => (took && i === 3 ? said(TOTAL + i, '先核三号仓') : answer(TOTAL + i, `做到第 ${i} 步`)))];
    s = await reopen(s, { slow: true });
    const back = s.datasource.asks.filter((ask) => ask.said);
    assert.deepEqual([sentOf(s), mem.size, back[0].after, back.length <= 4], [left, left.length, TOTAL - 1, true], `${size} ${took} ${after}`);
    await s.seat.refresh(true); await frame();
    assert.equal(s.datasource.asks.filter((ask) => ask.said).length, back.length, '找过一遍就不再找');
    await s.close(); mem.clear();
  }
}));
await test('停下以后那台马上接着看排着的话：不写「排着的它还没看」；没接着看的才写', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    for (const [resumed, parked] of [[true, 0], [undefined, 1]]) {
      const s = await open(); await s.seat.refresh(); s.stands(true); await say(s, '先核三号仓'); mock.timers.tick(5);
      const more = resumed ? { resumed } : {}; s.datasource.stop = async () => ({ ok: true, data: '停下了。', ...more });
      const out = await s.seat.binding.session.cancel(); await frame();
      assert.deepEqual([out, s.snap().parked, sentOf(s)], [{ ok: true, value: { accepted: true, text: '停下了。', ...more } }, parked, ['queued:先核三号仓']]);
      await s.close();
    }
  } finally { mock.timers.reset(); }
});
await test('没停成的：不当成停下了，排着的那句照旧写着排着', async () => {
  const s = await open(); await s.seat.refresh(); s.stands(true); await say(s, '先核三号仓'); const reads = s.datasource.calls.length;
  s.datasource.stop = async () => ({ ok: false, text: '按了停，还没看到它停下来。', unavailable: false });
  const out = await s.seat.binding.session.cancel(); await frame();
  assert.deepEqual([out.ok, out.error.message, s.snap().parked, s.snap().running, s.datasource.calls.length], [false, '按了停，还没看到它停下来。', 0, true, reads]);
  await s.close();
});
await test('排在那台队里的，那一行自己写着，不重复；打进别的电脑上窗口的，几时读到照那台说的写', async () => {
  const words = '送到了。它在忙，手上这一轮完了就看到。';
  for (const [more, receipt] of [[{}, null], [{ queued: true }, words]]) {
    const s = await open(); await s.seat.refresh(); s.stands(true);
    s.datasource.send = async () => ({ ok: true, data: words, ...more });
    await say(s, '七号单也查一下。');
    assert.deepEqual([s.snap().receipt, sentOf(s)], [receipt, ['queued:七号单也查一下。']]);
    await s.close();
  }
});
await test('回头找的时候那台没应答：先不列，也不丢，下一次读的时候再找', async () => inBrowser(async (mem) => {
  let s = await open({ slow: true, shelf: shelf() });
  s.datasource.size = 4;
  await s.seat.refresh(); s.stands(true);
  await say(s, '先核三号仓');
  s.datasource.log = [...LOG, ...Array.from({ length: 12 }, (_, i) => answer(TOTAL + i, `做到第 ${i} 步`))];
  await s.close();
  const again = await open({ slow: true, shelf: shelf() }), { readPage } = again.datasource;
  Object.assign(again.datasource, { log: s.datasource.log, size: 4 });
  again.datasource.readPage = async (ask) => (ask.said ? { events: [], problem: { text: '没应答', unavailable: false } } : readPage(ask));
  await again.seat.refresh(); await again.seat.binding.session.cancel(); await frame();
  assert.deepEqual([sentOf(again), again.snap().parked, mem.size], [[], 0, 1], '停下了也不说有几句排着');
  again.datasource.readPage = readPage;
  await again.seat.refresh(true); await frame();
  assert.deepEqual([sentOf(again), again.snap().parked], [['queued:先核三号仓'], 1]);
  await again.close();
}));
await test('它歇下来好一会儿了、记录里还是没有：不再写着排队，写明可能没收下；后来又有了的收掉，再说一句的不再提', async () => inBrowser(async (mem) => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const s = await open({ shelf: shelf() }), now = () => [sentOf(s), s.snap().missed];
    const rests = (on) => s.seat.setStanding({ running: !on, stopped: on, rests: on, asked: Date.now() });
    const later = async (ms) => { mock.timers.tick(ms); await s.seat.refresh(true); await frame(); };
    await s.seat.refresh(); rests(false);
    await say(s, '先核三号仓');
    await later(600_000);
    assert.deepEqual(now(), [['queued:先核三号仓'], null], '它在忙，多久都等着');
    rests(true); await later(40_000); rests(false); await later(1_000);
    rests(true); await later(30_000); rests(true); await later(29_000);
    assert.deepEqual(now(), [['queued:先核三号仓'], null], '刚歇下来，下一轮可能就接着看它；又忙过的重新数');
    await s.seat.binding.session.cancel(); assert.equal(s.snap().parked, 1);
    rests(true); await later(1_000);
    assert.deepEqual([now(), s.snap().parked], [[[], '先核三号仓'], 0]);
    arrive(s, '先核三号仓'); await later(5_000);
    assert.deepEqual([now(), mem.size], [[[], null], 0]);
    // 一直歇着的：说了两分钟才算
    await say(s, '再核四号仓'); await later(119_000);
    assert.deepEqual(now(), [['transcript:再核四号仓'], null]);
    await later(1_000);
    assert.deepEqual(now(), [[], '再核四号仓']);
    s.seat.forget(); await frame();
    assert.deepEqual([now(), mem.size], [[[], null], 0]);
    await say(s, '五号仓'); await later(121_000);
    assert.equal(s.snap().missed, '五号仓');
    await say(s, '六号仓'); await frame();
    assert.deepEqual(now(), [['transcript:六号仓'], null]);
    await s.close();
  } finally { mock.timers.reset(); }
}));
await test('停下以后排着的它先不看，要等人再说一句：在这里按停的马上写，别处停的过十秒还排着才写；又动起来了、在等他批的、已经看到的、又说了一句的都不写', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    let s = await open(), more = {};
    const set = (now) => { more = now; s.seat.setStanding({ running: false, stopped: true, asked: Date.now(), ...more }); return s.snap().parked; };
    const later = async (ms) => { mock.timers.tick(ms); await s.seat.refresh(true); await frame(); return s.snap().parked; };
    const busy = { running: true, stopped: false }, asks = { stopped: false, queued: 1 };
    await s.seat.refresh(); set(busy);
    await say(s, '先核三号仓'); await say(s, '再核四号仓');
    assert.deepEqual([await later(20_000), set({ ...busy, queued: 2 })], [0, 0], '它在忙，排着是应该的');
    /** 线路慢：读还没回来的时候，写着几句 */
    const slowly = async (act) => { let go; s.datasource.gate = new Promise((r) => { go = r; }); const done = act(); await frame(); const n = s.snap().parked; s.datasource.gate = null; go(); await done; return n; };
    mock.timers.tick(5);
    assert.equal(await slowly(() => s.seat.binding.session.cancel()), 2, '停成了马上写，不等清单跟上，也不等再读一遍');
    mock.timers.tick(5);
    assert.deepEqual([set({ queued: 2 }), set({}), set(asks), set(busy), set({})], [2, 2, 0, 0, 2]);
    arrive(s, '先核三号仓');
    assert.equal(await later(5), 1, '看到了的不算');
    assert.equal(await slowly(() => say(s, '核五号仓')), 0, '又说了一句马上收，也不等再读一遍');
    assert.deepEqual([s.snap().parked, set({ queued: 1 }), await later(9_000)], [0, 0, 0], '又说了一句：它接着看，不再写');
    await s.close();
    // 别处停的：照那台说的
    s = await open(); await s.seat.refresh(); set(busy); await say(s, '先核三号仓');
    assert.deepEqual([set({ queued: 1 }), await later(9_000), set({ queued: 1 }), await later(1_000)], [0, 0, 0, 1]);
    assert.deepEqual([set({ ...busy, queued: 1 }), await later(20_000), set({ queued: 1 }), await later(9_000), set({}), await later(9_000)], [0, 0, 0, 0, 0, 0], '又忙过的重新数，忙着时排着的不算进去；那台说没有排着的，不写');
    set(asks); assert.equal(await later(20_000), 0, '在等他批的不是停');
    await s.close();
    // 闲着时说的，它马上就做：那一句晚点才进记录，不算排着
    s = await open(); await s.seat.refresh(); set({}); await say(s, '先核三号仓'); await s.seat.binding.session.cancel();
    assert.deepEqual([s.snap().parked, sentOf(s)], [0, ['transcript:先核三号仓']]);
    await s.close();
  } finally { mock.timers.reset(); }
});
await test('那边把排着的几句并成一件交给它：都算收下了；一句是另一句的开头，各认各的', async () => {
  const s = await open();
  await s.seat.refresh();
  await say(s, '先核三号仓'); await say(s, '再核四号仓');
  arrive(s, '先核三号仓\n再核四号仓');
  await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), []);
  await say(s, '核一下'); await say(s, '核一下五号仓');
  arrive(s, '核一下五号仓');
  await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), ['transcript:核一下']);
  await s.close();
});
await test('宿主替目标补的那一行里写着「停下」：他还排着的「停下」照旧列着，到了才收', async () => {
  const s = await open();
  await s.seat.refresh(); s.stands(true);
  await say(s, '先核三号仓'); await say(s, '停下');
  arrive(s, '先核三号仓');
  s.datasource.log = [...s.datasource.log, said(s.datasource.log.at(-1).seq + 1, '[宿主提示 · 目标还开着]\n上面这句话要是叫你停（停下、先别做了），先停目标。', { from: 'goal-open' })];
  await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), ['queued:停下']);
  arrive(s, '停下'); await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), []);
  await s.close();
});
await test('那边把换行、空格改过的也认得', async () => {
  const s = await open();
  await s.seat.refresh();
  await say(s, '先核三号仓：\r\n  1. 数量\n  2. 批次 ');
  arrive(s, '先核三号仓：\n1. 数量\n2. 批次');
  await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), []);
  await s.close();
});
await test('记录换过的（重置、换了一份）：原来记到哪一件不算数，只看换上来的', async () => inBrowser(async () => {
  let s = await open({ shelf: shelf() });
  await s.seat.refresh();
  await say(s, '先核三号仓');
  s.datasource.log = [said(0, '新的一份'), answer(1, '好'), said(2, '先核三号仓')];
  s = await reopen(s);
  assert.deepEqual(sentOf(s), []);
  await s.close();
}));
await test('开着的时候记录换过、比原来还长：那台说换了，也只看换上来的', async () => {
  const s = await open();
  Object.assign(s.datasource, { size: 20, after: true });
  await s.seat.refresh();
  await say(s, '先核三号仓');
  s.datasource.log = Array.from({ length: 10 }, (_, i) => (i === 2 ? said(4, '先核三号仓') : answer(i * 2, `换上来的第 ${i} 件`)));
  await s.seat.refresh(true); await frame();
  assert.deepEqual(sentOf(s), []);
  await s.close();
});
await test('说的工夫它做了一大段、窗口整页换过，那句落在没读到的那一段里：也回头找', async () => {
  const s = await open({ slow: true });
  s.datasource.size = 4;
  await s.seat.refresh();
  s.datasource.send = async () => {
    s.datasource.log = [...LOG, ...Array.from({ length: 12 }, (_, i) => (i === 3 ? said(TOTAL + i, '先核三号仓') : answer(TOTAL + i, `做到第 ${i} 步`)))];
    await s.seat.refresh(true);
    return { ok: true, data: 'ok' };
  };
  await say(s, '先核三号仓'); await frame(); await frame();
  assert.deepEqual([sentOf(s), s.datasource.asks.some((ask) => ask.said)], [[], true]);
  await s.close();
});
await test('说过的记在浏览器里：换了人看不到，别的标签页记的不动，过了半天的、读不懂的都当没有，存不了也照样用', async () => inBrowser(async (mem) => {
  const one = (id, more) => ({ id, placement: 'queued', time: Date.now(), text: '先核三号仓', after: 7, ...more }), stored = () => JSON.parse(mem.get(UNSEEN_KEY)).said.map((x) => `${x.session}:${x.id}`);
  const mine = unseenIn('甲', 's1'), beside = unseenIn('甲', 's1');
  mine.keep([one('a')]); unseenIn('甲', 's2').keep([one('b')]);
  assert.deepEqual([mine.list(), unseenIn('乙', 's1').list(), unseenIn('', 's1').list()], [[one('a', { time: mine.list()[0].time })], [], []]);
  beside.keep([one('c')]);
  assert.deepEqual(stored(), ['s1:a', 's2:b', 's1:c'], '另一个标签页没见过 a，不替它抹掉');
  mine.keep([]);
  assert.deepEqual(stored(), ['s2:b', 's1:c']);
  unseenIn('', 's1').keep([one('d')]);
  assert.deepEqual(stored(), ['s2:b', 's1:c'], '不知道是谁的，不记');
  unseenIn('乙', 's1').keep([one('e')]);
  assert.deepEqual([stored(), unseenIn('甲', 's2').list()], [['s1:e'], []], '换了人，上一个人的不留');
  mem.set(UNSEEN_KEY, JSON.stringify({ who: '甲', said: [one('old', { session: 's1', time: Date.now() - 13 * 3_600_000 }), one('bad', { session: 's1', after: '7' }), one('odd', { session: 's1', placement: '别的' }), null, one('ok', { session: 's1' })] }));
  assert.deepEqual(unseenIn('甲', 's1').list().map((x) => x.id), ['ok']);
  for (const odd of ['{', '7', '[]', '{"who":"甲"}']) { mem.set(UNSEEN_KEY, odd); assert.deepEqual(unseenIn('甲', 's1').list(), [], odd); }
  Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true });
  unseenIn('甲', 's1').keep([one('a')]);
  assert.deepEqual(unseenIn('甲', 's1').list(), []);
}));

await test('停止走接口的 stop；改名、改队列、读附件如实说不支持', async () => {
  const s = await open();
  assert.equal((await s.seat.binding.session.cancel()).ok, true);
  assert.ok(s.datasource.calls.some((c) => c[0] === 'stop'));
  for (const call of ['rename', 'updateQueue', 'readAttachment']) assert.equal((await s.seat.binding.session[call]()).ok, false, call);
  await s.close();
});
await test('他本人的话：那台认的，亲手发的标成本人；那台不认的、看的人不是属主的，都不标', async () => {
  for (const [voice, marked] of [[true, ['本人']], [false, []], [undefined, []]]) {
    const s = await open();
    s.datasource.voice = voice;
    await s.seat.refresh();
    assert.equal(s.snap().voice, voice ?? null);
    await s.seat.binding.session.prompt([{ type: 'text', text: '先停一下' }], 'queue');
    assert.deepEqual(s.datasource.calls.filter(([what]) => what === 'send'), [['send', 'queue', '先停一下', ...marked]]);
    await s.close();
  }
});
await test('那台不认他本人的话了：这句没送成，原因留着；自己再读一遍，知道是代办了，再发就不标本人', async () => {
  const s = await open(), { session } = s.seat.binding;
  s.datasource.voice = true;
  await s.seat.refresh();
  s.datasource.refuse = (hand) => { if (!hand?.own) return undefined; s.datasource.voice = false; return { ok: false, text: '这句没有发出去', unavailable: false }; };
  const reads = s.datasource.calls.filter(([what]) => what === 'read').length;
  assert.equal((await session.prompt([{ type: 'text', text: '先停一下' }], 'queue')).ok, false);
  await frame();
  assert.deepEqual([s.snap().unsent, s.snap().voice, s.snap().pendingSubmissions.length, s.datasource.calls.filter(([what]) => what === 'read').length], ['这句没有发出去', false, 0, reads + 1]);
  assert.equal((await session.prompt([{ type: 'text', text: '先停一下' }], 'queue')).ok, true);
  assert.deepEqual(s.datasource.calls.filter(([what]) => what === 'send'), [['send', 'queue', '先停一下', '本人'], ['send', 'queue', '先停一下']]);
  await s.close();
});
await test('先动目标再说这一句：那台答了才说；写目标怎么样了，留到下一次说；那台说办不了的，这句照样说', async () => {
  for (const [answer, told] of [[{ ok: true, data: '目标按停了。', decision: true }, '停住了'], [{ ok: false, text: '现在办不了', unavailable: false, answered: true }, '没停住']]) {
    const s = await open({ plan: () => ({ command: '/目标命令', done: '停住了', refused: '没停住' }) }), cleared = [], sends = s.datasource.send;
    s.datasource.voice = true;
    await s.seat.refresh();
    s.datasource.send = async (text, ...rest) => { const r = await sends(text, ...rest); if (!text.startsWith('/')) return { ok: true, data: '已叫醒它。' }; await frame(); cleared.push(s.datasource.calls.filter(([what]) => what === 'send').length); return answer; };
    const { requestId } = s.seat.binding.session.beginSubmission({ onAccept: () => cleared.push('清掉') });
    assert.equal((await say(s, '先别动', 'queue', requestId)).ok, true);
    assert.deepEqual(s.datasource.calls.filter(([what]) => what === 'send'), [['send', 'queue', '/目标命令', '本人'], ['send', 'queue', '先别动', '本人']]);
    assert.deepEqual([cleared, s.snap().receipt, s.snap().unsent, sentOf(s)], [[1, '清掉'], told, null, ['transcript:先别动']], '命令有了答复才说第二句，字只清一次');
    arrive(s, '先别动'); await s.seat.refresh(true); await frame();
    assert.deepEqual([s.snap().receipt, sentOf(s)], [told, []], '那句出现了，目标怎么样了还写着');
    await s.close();
  }
});
await test('他说的每一句都原样送到，一个字不换：不用先动目标的只送这一句；他自己打的命令当场办了，写明办成什么，不列成一句', async () => {
  const s = await open({ plan: (text) => (text === '先别动' ? { command: '/目标命令', done: '停住了', refused: '没停住' } : undefined) });
  s.datasource.voice = true;
  await s.seat.refresh();
  const sent = () => s.datasource.calls.splice(0).filter(([what]) => what === 'send').map((c) => c[2]), sends = s.datasource.send;
  for (const words of ['继续', ' 接着做。', '第一行\n第二行 ']) { await say(s, words); assert.deepEqual(sent(), [words]); arrive(s, words); await s.seat.refresh(true); await frame(); }
  s.datasource.send = async (text, ...rest) => { await sends(text, ...rest); return { ok: true, data: '目标恢复了。', decision: true }; };
  await say(s, '/目标 恢复');
  assert.deepEqual([sent(), s.snap().receipt, sentOf(s)], [['/目标 恢复'], '目标恢复了。', []]);
  await s.close();
});
await test('目标那一下没送到（断网、叫不醒、那台不认本人的话了）：到此为止，这句不说，字留着；目标停了、这句没送成的，两样都写', async () => {
  for (const [broken, sent, unsent, receipt] of [['/目标命令', ['/目标命令'], '没送到', null], ['先别动', ['/目标命令', '先别动'], '没送到', '停住了']]) {
    const s = await open({ plan: () => ({ command: '/目标命令', done: '停住了', refused: '没停住' }) }), cleared = [], sends = s.datasource.send;
    s.datasource.voice = true;
    await s.seat.refresh();
    s.datasource.send = async (text, ...rest) => { await sends(text, ...rest); return text === broken ? { ok: false, text: '没送到', unavailable: false } : { ok: true, data: '好了', decision: true }; };
    const { requestId } = s.seat.binding.session.beginSubmission({ onAccept: () => cleared.push('清掉') });
    assert.equal((await say(s, '先别动', 'queue', requestId)).ok, false);
    assert.deepEqual([s.datasource.calls.filter(([what]) => what === 'send').map((c) => c[2]), s.snap().unsent, s.snap().receipt, cleared, sentOf(s)], [sent, unsent, receipt, [], []]);
    await s.close();
  }
});
await test('目标只认他本人的话：代办的不问要不要先动目标，只送这一句', async () => {
  const asked = [], s = await open({ plan: (text) => { asked.push(text); return { command: '/目标命令', done: '停住了', refused: '没停住' }; } }), sent = () => s.datasource.calls.splice(0).filter(([what]) => what === 'send').map((c) => c.slice(2));
  s.datasource.voice = false;
  await s.seat.refresh();
  await say(s, '先别动');
  assert.deepEqual([asked, sent()], [[], [['先别动']]]);
  s.datasource.voice = true;
  await s.seat.refresh(true);
  await say(s, '先别动');
  assert.deepEqual([asked, sent()], [['先别动'], [['/目标命令', '本人'], ['先别动', '本人']]]);
  await s.close();
});
await test('要他去那台电脑上点「允许」：短码写出来，上一次没发成的那句先收掉；「不等了」只停正在等的这一句；有了结果短码就收起', async () => {
  const s = await open(), told = [], stops = [], one = (code) => async (_text, _mode, _signal, _hand, waits) => {
    const was = waits.stop.aborted; waits.confirm(code); told.push([s.snap().confirm, s.snap().unsent]); waits.confirm(code);
    if (!was) await Promise.race([new Promise((go) => waits.stop.addEventListener('abort', go, { once: true })), new Promise((go) => setTimeout(go, 500))]);
    stops.push([was, waits.stop.aborted]); waits.confirm(null); return { ok: false, text: '没有再等，字还在。', unavailable: false };
  };
  await s.seat.refresh();
  s.seat.giveUp();
  for (const code of ['KQXD', 'WNRT']) {
    s.datasource.send = one(code);
    const going = say(s, '接着做'); await frame();
    assert.deepEqual([s.snap().confirm, s.snap().confirmFor], [code, 'say']);
    s.seat.giveUp();
    assert.equal((await going).ok, false);
    assert.deepEqual([s.snap().confirm, s.snap().unsent, sentOf(s)], [null, '没有再等，字还在。', []]);
  }
  assert.deepEqual([told, stops], [[['KQXD', null], ['WNRT', null]], [[false, true], [false, true]]], '第二句从头等');
  s.datasource.send = one('ABCD');
  const going = say(s, '接着做'); await frame(); s.seat.dispose(); s.seat.giveUp(); await going;
  assert.equal(s.snap().confirm, 'ABCD', '窗口关了，不再改它');
  await s.close();
});
await test('撤回、换模型也要他先去点「允许」的：写明等的是哪一样；换模型的不收上一句没发成的原因；两样一起在等，「不等了」都停，已经有了结果的不碰', async () => {
  const s = await open(), now = () => [s.snap().confirm, s.snap().confirmFor, s.snap().unsent]; await s.seat.refresh();
  s.datasource.send = async () => ({ ok: false, text: '节点没应答', unavailable: false }); await say(s, '接着做');
  const done = s.seat.asking('model'), model = s.seat.asking('model'), back = s.seat.asking('recall'); s.seat.giveUp();
  done.confirm('ABCD'); done.confirm(null); model.confirm('KQXD'); assert.deepEqual(now(), ['KQXD', 'model', '节点没应答']);
  back.confirm('KQXD'); model.confirm(null); assert.deepEqual(now(), [null, 'model', '节点没应答']); model.confirm('KQXD'); back.confirm('WNRT'); assert.deepEqual(now(), ['WNRT', 'recall', null]);
  s.seat.giveUp(); assert.deepEqual([done, model, back].map((one) => one.stop.aborted), [false, true, true]);
  await s.close();
});
await test('代办的没送成：不多读一遍', async () => {
  const s = await open();
  await s.seat.refresh();
  s.datasource.refuse = () => ({ ok: false, text: '节点没应答', unavailable: false });
  const reads = s.datasource.calls.filter(([what]) => what === 'read').length;
  await s.seat.binding.session.prompt([{ type: 'text', text: '先停一下' }], 'queue');
  await frame();
  assert.equal(s.datasource.calls.filter(([what]) => what === 'read').length, reads);
  await s.close();
});
await test('停着、目标没做完才给「恢复目标」：在干活、在等人的不给，做完了就收起', async () => {
  const s = await open();
  s.datasource.log = [said(0, '把十二套都算一遍', { time: T0 }), said(1, '<goal_round>\nObjective: "算完"\nRound: 1/9', { from: 'goal', time: T0 + 1 }), answer(2, '算完五套', { time: T0 + 2 })];
  s.datasource.size = 9;
  await s.seat.refresh();
  const goals = [s.snap().goal];
  for (const how of [[true, T0 + 2], [false, T0 + 2, true], [false, T0 + 2]]) { s.stands(...how); goals.push(s.snap().goal); }
  s.datasource.log = [...s.datasource.log, said(3, '<goal_complete>\nObjective: "算完"', { from: 'goal', time: T0 + 3 }), answer(4, '都算完了', { time: T0 + 4 })];
  await s.seat.refresh();
  assert.deepEqual([...goals, s.snap().goal], [null, null, null, { line: '它的目标还没做完，现在停着', act: 'resume' }, null]);
  await s.close();
});
await test('清单上说得出目标走到哪的，照清单，不照记录猜：记录里看不到目标的也给，说没有就不给', async () => {
  const s = await open(), at = (more) => { s.seat.setStanding({ running: false, stopped: true, at: T0 + 2, asked: Date.now(), ...more }); return s.snap().goal; }, TURNS = { line: '目标在转 3/9 轮', act: 'pause', edit: true };
  s.datasource.log = [said(0, '把十二套都算一遍', { time: T0 }), answer(1, '算完五套', { time: T0 + 2 })];
  await s.seat.refresh();
  assert.deepEqual([at({}), at({ goal: TURNS }), at({ goal: null }), at({ goal: TURNS, running: true, stopped: false })], [null, TURNS, null, TURNS]);
  s.datasource.log = [...s.datasource.log, said(2, '<goal_round>\nObjective: "算完"\nRound: 1/9', { from: 'goal', time: T0 + 3 }), answer(3, '又算完两套', { time: T0 + 4 })];
  await s.seat.refresh();
  assert.deepEqual([at({ at: T0 + 4 })?.act, at({ at: T0 + 4, goal: null }), at({ at: T0 + 4, running: true, stopped: false })], ['resume', null, null]);
  await s.close();
});

await test('会话页上还没说过话的：不摆上游的首屏（它要人先挑工作区），只写一句；说了一句、有了内容就收起', async () => {
  const s = await open(); s.stands(false, T0);
  s.datasource.log = []; await s.seat.refresh();
  assert.deepEqual([s.snap().openState, s.snap().blank, s.snap().empty], ['open', false, true]);
  await s.seat.refresh(true);
  assert.equal(s.snap().empty, true, '再读一遍还是没有，照样写着');
  assert.equal((await say(s, '先看看目录。', 'steer', 'first')).ok, true);
  assert.equal(s.snap().empty, false, '说出去了，还没看到它收下');
  await s.seat.refresh(true);
  assert.equal(s.snap().empty, false, '那一句还没进记录，也不再说没说过话');
  s.datasource.log = [said(1, '先看看目录。')]; await s.seat.refresh(true); await frame();
  assert.deepEqual([s.snap().empty, s.rows().length], [false, 1]);
  await s.close();
  const t = await open(); t.stands(false, T0); await t.seat.refresh();
  assert.deepEqual([t.snap().blank, t.snap().empty], [false, false], '说过话的不写'); await t.close();
  // 只看得到后面一段的：前面还有，不是没说过
  const u = await open(); u.stands(false, T0); u.datasource.readPage = async () => ({ events: [], next: 7 }); await u.seat.refresh();
  assert.equal(u.snap().empty, false); await u.close();
  // 说出去了，紧接着那一次没读回来
  const w = await open(); w.stands(false, T0); w.datasource.log = []; await w.seat.refresh(); w.datasource.problem = { text: '没应答', unavailable: false };
  assert.deepEqual([w.snap().empty, (await say(w, '先看看目录。', 'steer', 'first')).ok, !!w.snap().readError, w.snap().empty], [true, true, true, false]); await w.close();
});
await test('开好了、第一句没说成：页面交进来的缘故写在输入框上面；再说一句说成了就收起，窗口收掉以后交来的不理', async () => {
  const s = await open(); s.stands(false, T0);
  s.datasource.log = []; await s.seat.refresh(); s.seat.fail('那台没有收。');
  assert.equal(s.snap().unsent, '那台没有收。');
  await s.seat.refresh(true);
  assert.equal(s.snap().unsent, '那台没有收。', '它自己再读一遍，缘故还在');
  await say(s, '先看看目录。', 'steer', 'again');
  assert.equal(s.snap().unsent, null);
  await s.close(); s.seat.fail('晚到的'); assert.equal(s.snap().unsent, null);
});

console.log('四、边界');
await test('它写的「当前任务」：读到更新的一份说一声，往上翻到更早的不换；没有新的不重复说；人回了话，它建议改成的那句不再提；换了记录、看不到会话了就是没有', async () => {
  const heard = [], s = await open({ onTask: (task) => heard.push(task && [task.seq, Object.fromEntries(task.parts), task.offer]) }), task = (n, offer) => `【当前任务】\n下一步：合成第 ${n} 步${offer ? `\n建议改成：${offer}` : ''}\n\n办到第 ${n} 步。`, now = () => heard.splice(0);
  s.datasource.size = 4;
  s.datasource.log = [said(0, '从头说'), answer(1, task(1)), said(2, '接着做'), answer(3, '好的。'), said(4, '接着做'), answer(5, '在做。'), said(6, '接着做'), answer(7, '还在做。')];
  await s.seat.refresh();
  assert.deepEqual(now(), [], '最新一页里没有：不说');
  await s.seat.binding.session.loadOlder();
  assert.deepEqual(now(), [[1, { 下一步: '合成第 1 步' }, undefined]], '翻到了更早的一页里才写着');
  s.datasource.log.push(said(8, '接着做'), answer(9, task(2, '先停三号')));
  await s.seat.refresh();
  assert.deepEqual(now(), [[9, { 下一步: '合成第 2 步' }, '先停三号']]);
  await s.seat.refresh();
  s.datasource.log.push(answer(10, '等你一句话。'));
  await s.seat.refresh();
  assert.deepEqual(now(), [], '四行没变');
  s.datasource.log.push(said(11, '就按这个'));
  await s.seat.refresh();
  assert.deepEqual(now(), [[9, { 下一步: '合成第 2 步' }, undefined]]);
  s.datasource.log = [said(0, '重新来过', { time: 1 })];
  await s.seat.refresh();
  assert.deepEqual(now(), [undefined], '换了记录');
  s.datasource.log.push(answer(1, task(3), { time: 2 }));
  await s.seat.refresh();
  s.datasource.problem = { text: '当前看不到这个席位的会话', unavailable: true };
  await s.seat.refresh();
  assert.deepEqual(now(), [[1, { 下一步: '合成第 3 步' }, undefined], undefined]);
  await s.close();
});
await test('它停下来让人选：读到了说一声，有人选了、过了时间再说一声，没变的不重复说；摆不摆由页面定；没人要听的不去认', async () => {
  const heard = [], s = await open({ onChoice: (choice) => heard.push(choice && [choice.seq, choice.questions[0].question, choice.until - choice.at, choice.over]) }), now = () => heard.splice(0);
  const ask = (seq, id, question) => answer(seq, '要你定。', { time: T0 + seq * 1_000, calls: [[id, 'run_code', { code: `await tools.ask_user_question({questions: [{id: 'a', question: '${question}', options: [{label: '停'}]}]})`, timeoutMs: 60_000 }]] });
  s.datasource.size = 4;
  s.datasource.log = [said(0, '停不停？', { time: T0 }), answer(1, '我看看。', { time: T0 + 1_000 })];
  await s.seat.refresh();
  assert.deepEqual([now(), s.snap().choice], [[null], null], '人说过话，那以后没问过');
  s.datasource.log.push(ask(2, 'q1', '三号泵停不停？'));
  await s.seat.refresh();
  await s.seat.refresh();
  assert.deepEqual([now(), s.snap().choice], [[[2, '三号泵停不停？', 60_000, undefined]], null], '认出来了，页面没说摆就不摆');
  const choice = { seq: 2, at: T0, questions: [], what: '' };
  s.seat.setChoice(choice);
  assert.equal(s.snap().choice, choice);
  s.seat.setChoice(null);
  assert.equal(s.snap().choice, null);
  s.datasource.log.push(result(3, 'q1', 'Error: code run failed (timeout): execution timed out', { time: T0 + 62_000, failed: true }));
  await s.seat.refresh();
  assert.deepEqual(now(), [[2, '三号泵停不停？', 60_000, T0 + 62_000]]);
  s.datasource.log.push(ask(4, 'q2', '四号泵停不停？'), result(5, 'q2', '[{"id":"a","selected":["停"]}]', { time: T0 + 70_000 }));
  await s.seat.refresh();
  s.datasource.log.push(said(6, '好', { time: T0 + 80_000 }));
  await s.seat.refresh();
  assert.deepEqual(now(), [null], '有人选了；他又说了一句，不再说第二遍');
  await s.close();
  const quiet = await open();
  quiet.datasource.log = [ask(0, 'q1', '三号泵停不停？')];
  await quiet.seat.refresh();
  assert.equal(quiet.snap().choice, null);
  await quiet.close();
});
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

console.log('五、颜色、字号、间距');
await test('上游读的每个样式变量都有着落：它自己定义的，或者 dsh-theme.css 给的；dsh-theme.css 只用市场自己的那套', () => {
  const css = (file) => readFileSync(join('web/src', file), 'utf8'), names = (text) => new Set([...text.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
  const theme = css('cordis-shell/dsh-theme.css'), given = names(theme), read = new Map();
  for (const name of ['ui-chat', 'ui-tool', 'ui-deliverables', 'ui-conversation', 'ui-model-selection', 'ui-sidebar-documentpreview', 'ui-primitives', 'ui-context-menu', 'ui-session', 'ui-renderer', 'locale']) {
    const dir = resolve(`web/node_modules/@deepseek-ai/dsh-client-${name}/lib`);
    for (const file of readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(js|css)$/.test(f) && !f.includes('types'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      // 写了备用值的（var(--x, …)）没给也画得出来，不算；PDF 库自带的批注编辑，上游没有接上
      for (const [, variable] of source.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) if (!(file === 'client.pdf.js' && /^--(comment|editor-toolbar)-/.test(variable))) read.set(variable, name);
      for (const [, variable] of source.matchAll(/(--[\w-]+)\s*["'`]?\s*\]?\s*:|setProperty\(\s*["'`](--[\w-]+)/g)) given.add(variable);
      for (const [, variable] of source.matchAll(/setProperty\(\s*["'`](--[\w-]+)/g)) given.add(variable);
    }
  }
  assert.ok(read.size > 150, `只认出 ${read.size} 个变量：上游换了写法，这一条等于没查`);
  assert.deepEqual([...read].filter(([variable]) => !given.has(variable)), []);
  const tokens = names(css('tokens.css'));
  assert.deepEqual([...theme.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]).filter((v) => !tokens.has(v) && !given.has(v)), []);
});

console.log('六、智能体拟好的草稿进输入框');
/** 一个输入框（text 是里面的字）、一份记着放了哪份的地方、一个应答草稿去向的市场。clock 往后拨 */
function desk({ text = '', kept = null } = {}) {
  const at = { text, typing: false, focused: 0, kept, asked: [], reply: { ok: true, data: null }, undo: null, told: 0, clock: T0, changed: () => {} };
  const real = Date.now;
  /** 每一步都在自己的钟上走 */
  const on = (fn) => (...args) => { Date.now = () => at.clock; try { return fn(...args); } finally { Date.now = real; } };
  const made = on(createDesk)({ kept, keep: (held) => { at.kept = held; }, decide: async (...ask) => { at.asked.push(ask); return at.reply; }, dropped: (d, undo) => { at.undo = undo; }, acted: () => { at.told++; } });
  const box = { read: () => at.text, write: (now) => { at.text = now; at.changed(); }, focus: () => { at.focused++; }, typing: () => at.typing, subscribe: (fn) => { at.changed = fn; return () => { at.changed = () => {}; }; } };
  return Object.assign(at, {
    open: on(() => made.open(box)), close: on(made.close), set: on((list, asked = at.clock) => made.set(list, asked)), type: (now) => box.write(now), take: on(made.take),
    drop: async () => { Date.now = () => at.clock; try { await made.drop(); } finally { Date.now = real; } },
    back: async () => { Date.now = () => at.clock; try { await at.undo(); } finally { Date.now = real; } },
    /** 点「发出」：成了的话输入框自己清空。回的是带没带草稿编号 */
    send: async (said = at.text, r = { ok: true, data: '已加入队列。' }) => {
      let mine;
      Date.now = () => at.clock;
      try { await made.send(said, async (id) => { mine = id; return r; }); } finally { Date.now = real; }
      if (r.ok && said.trim() === at.text.trim()) box.write('');
      return mine;
    },
    /** 输入框上面那一行：放着谁的、摆着谁的、还有几份、说了什么 */
    line: () => { const { held, offer, more, note } = made.view.getSnapshot(); return [held?.by ?? null, offer?.id ?? null, more, note]; }, view: made.view,
  });
}
const draftOf = (id, text = `合成草稿 ${id}`, by = '甲') => ({ id, session: 's', by, text, at: T0 });
const d1 = draftOf('d1'), d2 = draftOf('d2', '合成草稿 d2', '乙');

await test('打开时框里空着：直接放进去，写明是谁拟的，不抢光标；发出去带着是哪一份，发完下一份只摆出来', async () => {
  const at = desk();
  at.set([d1, d2]);
  assert.deepEqual([at.text, at.line()], ['', [null, null, 0, '']], '输入框还没装好，什么都不说');
  at.open();
  assert.deepEqual([at.text, at.line(), at.focused, at.kept.id], [d1.text, ['甲', null, 1, ''], 0, 'd1']);
  assert.equal(await at.send(), 'd1');
  assert.deepEqual([at.text, at.line(), at.kept, at.told], ['', [null, 'd2', 0, ''], null, 1]);
  at.set([d2]);
  assert.equal(at.text, '', '不自己接着放：双击「发出」的第二下会把它也发了');
  at.take();
  assert.deepEqual([at.text, at.line(), at.focused], [d2.text, ['乙', null, 0, ''], 1]);
});
await test('框里有他自己的字：只摆出来，点了才接在后面；刚发过一句、清空过的也不自己放', async () => {
  const at = desk({ text: '我打的  ' });
  at.open(); at.set([d1]);
  assert.deepEqual([at.text, at.line()], ['我打的  ', [null, 'd1', 0, '']]);
  assert.equal(await at.send(), undefined, '他自己的话不算照草稿发的');
  assert.deepEqual([at.text, at.line()], ['', [null, 'd1', 0, '']]);
  at.clock += 1_000; at.set([d1, d2]);
  assert.equal(at.text, '', '刚发完一句，新来的也不自己放');
  at.type('又打的'); at.take();
  assert.deepEqual([at.text, at.line()], ['又打的\n合成草稿 d1', ['甲', null, 1, '']]);
  at.type('');
  assert.deepEqual([at.text, at.line(), at.kept], ['', [null, 'd1', 1, ''], null], '他清空了，就摆回去等他点');
  at.clock += 60_000; at.set([d1, d2]);
  assert.equal(at.text, '');
});
await test('他点进了框里、还没打出字：框里空着也只摆出来；离开以后也不再自己放进去', () => {
  const at = desk();
  at.open(); at.typing = true; at.set([d1]);
  assert.deepEqual([at.text, at.line()], ['', [null, 'd1', 0, '']]);
  at.typing = false; at.clock += 60_000; at.set([d1]);
  assert.equal(at.text, '');
  at.set([d1, d2]);
  assert.deepEqual([at.text, at.line()], [d2.text, ['乙', null, 1, '']], '新来的照放');
});
await test('他改过再发，还是照那份发的；「恢复目标」这种不在框里的话不带', async () => {
  const at = desk();
  at.open(); at.set([d1]);
  at.type(d1.text + '，加一句');
  assert.deepEqual(at.line(), ['甲', null, 0, '']);
  assert.equal(await at.send('/goal resume'), undefined);
  assert.deepEqual([at.text, at.line()[0]], [d1.text + '，加一句', '甲']);
  assert.equal(await at.send(), 'd1');
});
await test('没发成：草稿和字都留着再点；那边说已经没有了：字留着，再发就是他自己的话', async () => {
  const at = desk();
  at.open(); at.set([d1]);
  await at.send(at.text, { ok: false, text: '没送到', unavailable: false });
  assert.deepEqual([at.text, at.line()[0], at.told], [d1.text, '甲', 0]);
  await at.send(at.text, { ok: false, text: '没有了', unavailable: false, gone: true });
  assert.deepEqual([at.text, at.line(), at.told, at.kept], [d1.text, [null, null, 0, ''], 1, null]);
  assert.equal(await at.send(), undefined);
});
await test('智能体收回了、过期了：没动过的一起拿走，他改过的留着，都说一声；新换的一份接着放进去', () => {
  const at = desk();
  at.open(); at.set([d1]); at.set([]);
  assert.deepEqual([at.text, at.line(), at.kept], ['', [null, null, 0, '甲拟的那句收回了，或者已经发过了'], null]);
  at.set([d2]);
  assert.deepEqual([at.text, at.line()], [d2.text, ['乙', null, 0, '']]);
  at.type('改成这样'); at.set([]);
  assert.deepEqual([at.text, at.line()], ['改成这样', [null, null, 0, '乙拟的那句收回了，或者已经发过了；你改过的字还留着']]);
  const mixed = desk({ text: '我打的' });
  mixed.open(); mixed.set([d1]); mixed.take(); mixed.set([]);
  assert.equal(mixed.text, '我打的', '只拿走接在后面的那句');
});
await test('发着、收着的时候问来的，和更早问来的，都不拿来改', async () => {
  const at = desk();
  at.open(); at.set([d1]);
  const asked = at.clock;
  at.clock += 50;
  let settle; at.reply = new Promise((r) => { settle = r; });
  const dropping = at.drop();
  at.set([], at.clock);
  assert.deepEqual([at.text, at.line()[0]], [d1.text, '甲'], '还在办，先不动');
  at.clock += 100; settle({ ok: true, data: null }); await dropping;
  at.set([d1], asked);
  assert.deepEqual([at.text, at.line()], ['', [null, null, 0, '']], '点之前问来的，还列着它，不算数');
  at.type('又打的'); await at.back();
  assert.deepEqual([at.text, at.line()], ['又打的', [null, 'd1', 0, '']], '办的时候问来的里没有它，要回来照样摆得出');
});
await test('「不用」：整句拿走，他改过的也一样；点错了照原样回来，这期间他又打了字就只摆出来；没办成就说，字不动', async () => {
  const at = desk();
  at.open(); at.set([d1, d2]);
  await at.drop();
  assert.deepEqual([at.asked, at.text, at.line(), at.told], [[['d1', 'drop']], '', [null, 'd2', 0, ''], 1]);
  await at.back();
  assert.deepEqual([at.asked[1], at.text, at.line(), at.told], [['d1', 'back'], d1.text, ['甲', null, 1, ''], 2]);
  at.type('改了'); await at.drop();
  assert.deepEqual([at.text, at.line(), at.kept], ['', [null, 'd2', 0, ''], null]);
  await at.back();
  assert.deepEqual([at.text, at.line(), at.kept?.id], ['改了', ['甲', null, 1, ''], 'd1'], '改过的样子回来了，还算那一份');
  await at.drop(); at.type('又打的'); await at.back();
  assert.deepEqual([at.text, at.line()], ['又打的', [null, 'd1', 1, '']]);
  at.take(); at.type('又打的，接着改'); await at.drop();
  assert.equal(at.text, '又打的', '放之前他自己的字还在');
  await at.back();
  assert.deepEqual([at.text, at.line()[0]], ['又打的，接着改', '甲']);
  at.reply = { ok: false, text: '没办成', unavailable: false };
  await at.drop();
  assert.deepEqual([at.text, at.line()], ['又打的，接着改', ['甲', null, 1, '没办成']]);
  at.reply = { ok: false, text: '没有了', unavailable: false, gone: true };
  await at.drop();
  assert.deepEqual([at.text, at.line()], ['又打的，接着改', [null, 'd2', 0, '']], '那边已经没有了，要不回来：字留着');
});
await test('关掉再打开（换个会话看、刷新）：没动过的先拿出来，还在等就重新放；收回了的不留一句冒充他打的；改过的还算那一份', async () => {
  const at = desk();
  at.open(); at.set([d1]); at.close();
  const again = (list, text = at.text) => { const next = desk({ text, kept: at.kept }); next.open(); const early = [next.text, next.line()]; next.set(list); return [early, next.text, next.line(), next.kept?.id]; };
  assert.deepEqual(again([d1]), [['', [null, null, 0, '']], d1.text, ['甲', null, 0, ''], 'd1']);
  assert.deepEqual(again([]), [['', [null, null, 0, '']], '', [null, null, 0, ''], undefined]);
  assert.deepEqual(again([d1], '改过的'), [['改过的', ['甲', null, 0, '']], '改过的', ['甲', null, 0, ''], 'd1']);
  assert.deepEqual(again([], '改过的')[2], [null, null, 0, '甲拟的那句收回了，或者已经发过了；你改过的字还留着']);
  assert.deepEqual(again([d1], ''), [['', [null, null, 0, '']], d1.text, ['甲', null, 0, ''], 'd1']);
});
await test('放着哪一份按会话记在浏览器里：读不懂的、不全的当没有，存不了也照样用；长的写明多少字', () => {
  const mem = new Map(), was = globalThis.localStorage;
  const put = (value) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
  try {
    put({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); }, removeItem: (k) => { mem.delete(k); } });
    const held = { id: 'd1', by: '甲', before: '', text: '合成' };
    keptIn('s1').keep(held);
    assert.deepEqual([keptIn('s1').kept, keptIn('s2').kept, [...mem.keys()]], [held, null, ['wm.draft.s1']]);
    for (const odd of ['{', '7', '[]', '{"id":"d1"}']) { mem.set('wm.draft.s1', odd); assert.equal(keptIn('s1').kept, null, odd); }
    keptIn('s1').keep(null);
    assert.equal(mem.size, 0);
    put(undefined);
    assert.equal(keptIn('s1').kept, null);
    keptIn('s1').keep(held);
  } finally { put(was); }
  const at = desk();
  at.open(); at.set([draftOf('d3', '长'.repeat(401))]);
  assert.deepEqual(at.view.getSnapshot().held, { by: '甲', size: 401 });
  at.type('长'.repeat(500));
  assert.deepEqual(at.view.getSnapshot().held, { by: '甲' }, '动过了，不再报原来的字数');
});

console.log('七、目标：原话从哪读，办成一条目标的命令以后写什么');
/** 它自己另外去取的，都回来了 */
/** 一个有目标的会话。list：清单上写的，晚一毫秒问的，算是以后问的；book：这个浏览器里记着的；states：那台读页时自己写着的目标（0.8.49 起） */
const ROUND = (seq, goal, n = 1) => said(seq, `<goal_round>\nObjective: ${JSON.stringify(goal)}\nRound: ${n}/9\n\nContinue.`, { from: 'goal', time: T0 + seq });
const TURNS = { line: '目标在转 1/9 轮', act: 'pause', edit: true }, STOPS = { line: '目标按停了 1/9 轮', act: 'resume', edit: true };
async function aiming({ slow = false, goal = TURNS, goalId, log, size = 9, states } = {}) {
  const kept = new Map(), real = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } }, configurable: true, writable: true });
  const book = goalBook('甲', 'peer_a seat-1'), s = await open({ slow, goals: book });
  s.datasource.log = log ?? [said(0, '算一下', { time: T0 }), ROUND(1, '算完十二套'), answer(2, '算完五套', { time: T0 + 2 })]; s.datasource.size = size; s.datasource.now = states && { state: 'running', goal: states };
  const list = (now, more = {}) => s.seat.setStanding({ running: now?.act === 'pause', stopped: now?.act !== 'pause', at: T0 + 2, asked: Date.now() + 1, goal: now, ...more });
  list(goal, { asked: Date.now() - 1, goalId }); await s.seat.refresh();
  const say = (text, answer) => { s.datasource.send = async () => answer; return s.seat.binding.session.prompt([{ type: 'text', text }], 'steer'); };
  return { ...s, book, list, say, aim: () => s.snap().aim?.text, told: () => [s.snap().receipt, s.snap().goalReceipt], done: async () => { await s.close(); Object.defineProperty(globalThis, 'localStorage', { value: real, configurable: true, writable: true }); } };
}
const OK = (data) => ({ ok: true, data, decision: true });
await test('目标的原话写在那一行：有目标、改得了的才写，认最近一轮里的；没有目标的不写，点开了写目标的那一块就给', async () => {
  const s = await aiming();
  assert.equal(s.aim(), '算完十二套');
  s.datasource.log = [...s.datasource.log, ROUND(3, '算完十四套', 2), answer(4, '算完六套', { time: T0 + 4 })]; await s.seat.refresh();
  assert.equal(s.aim(), '算完十四套');
  s.list({ line: '它的目标还没做完，现在停着', act: 'resume' }); assert.equal(s.aim(), undefined, '改不了的不写');
  s.list(null); assert.equal(s.aim(), undefined);
  s.seat.setAiming(true); assert.equal(s.aim(), '算完十四套', '做完了的上一次那句，拿给他接着用');
  s.seat.setAiming(false); assert.equal(s.aim(), undefined);
  await s.done();
});
await test('目标的原话不在手上这一段里：往前翻，最多三页；只给了开头的，把那一条取全。读到了、找过了没有的，都不再另外去取', async () => {
  const LONG = '把这个月的点检表都核完。'.repeat(200), talk = (from, to) => Array.from({ length: to - from }, (_, i) => (i % 2 ? answer : said)(from + i, `第 ${from + i} 句`, { time: T0 + from + i })), apart = (s) => s.datasource.asks.filter((x) => x.chars === 1000 || x.limit === 1);
  const old = await aiming({ size: 100, log: [ROUND(0, LONG), ...talk(1, 150)] }); await settled();
  assert.equal(old.aim(), LONG, '一整句，不是开头那一截');
  assert.deepEqual(apart(old), [{ before: 50, limit: 100, chars: 1000 }, { before: 1, limit: 1 }], 'DSH 的翻普通的页：写着目标的那几条是宿主插的，不算两边说的话');
  await old.seat.refresh(); await old.seat.refresh(); await settled(); assert.equal(apart(old).length, 2);
  old.datasource.after = true; old.datasource.log = Array.from({ length: 12 }, (_, i) => (i % 2 ? answer : said)(i, `换过以后第 ${i} 句`, { time: T0 + 900 + i })); await old.seat.refresh(); await settled(); assert.equal(old.aim(), undefined, '记录整个换过，以前取来的不算了'); await old.done();
  const near = await aiming({ slow: true, log: [said(0, '核一下', { time: T0 }), ROUND(1, LONG), ...[2, 3, 4].map((n) => answer(n, LONG, { time: T0 + n }))] }); await settled();
  assert.deepEqual([near.aim(), apart(near).filter((x) => x.before === 2)], [LONG, [{ before: 2, limit: 1 }]], '就在手上，只有开头、后面又说了很多的，也取全'); await near.done();
  const none = await aiming({ size: 100, log: [ROUND(0, '太早了'), ...talk(1, 520)] }); await settled();
  assert.deepEqual([none.aim(), apart(none).map((x) => x.before)], [undefined, [420, 320, 220]]);
  await none.seat.refresh(); await settled(); assert.equal(apart(none).length, 3); none.seat.setAiming(true); await settled(); assert.equal(apart(none).length, 3); await none.done();
  const over = await aiming({ size: 100, goal: null, log: [ROUND(0, '做完了的'), ...talk(1, 150)] }); over.seat.setAiming(true); await settled();
  assert.deepEqual([over.aim(), apart(over)], [undefined, []], '做完了的不翻：写目标的那一块一打开自己会去问'); await over.done();
});
await test('别的电脑上的窗口，目标写在他说的头一句里：只翻两边说的话；点开写目标的那一块也翻', async () => {
  const FIRST = said(0, '对完二十台\n\n这是一个常设目标：你每次停下来，A2A-NET 会替我接着说「接着做」，最多 20 轮。', { time: T0 }), talk = Array.from({ length: 150 }, (_, i) => (i % 2 ? answer : said)(i + 1, `第 ${i} 句`, { time: T0 + i + 1 })), apart = (s) => s.datasource.asks.filter((x) => x.chars === 1000);
  for (const goal of [TURNS, null]) {
    const s = await aiming({ slow: true, size: 100, goal, log: [FIRST, ...talk] }); if (!goal) { await settled(); assert.deepEqual([s.aim(), apart(s)], [undefined, []]); s.seat.setAiming(true); }
    await settled(); assert.deepEqual([s.aim(), apart(s)], ['对完二十台', [111, 11].map((before) => ({ before, limit: 100, chars: 1000, said: true }))]); await s.done();
  }
});
await test('记着的那句比手上这一段还早：往前看看后来换过没有，看到记下的那时候为止；换过的照新的写，没换过的照旧', async () => {
  const talk = (from, to) => Array.from({ length: to - from }, (_, i) => (i % 2 ? answer : said)(from + i, `第 ${from + i} 句`, { time: T0 + from + i })), apart = (s) => s.datasource.asks.filter((x) => x.chars === 1000).map((x) => x.before);
  for (const [later, want] of [[[], '算完十二套'], [[ROUND(150, '算完十四套')], '算完十四套']]) {
    const s = await aiming({ size: 100, goal: null, log: [ROUND(0, '更早的一句'), ...talk(1, 120)] }); s.seat.aimIs('算完十二套');
    s.datasource.log = [...s.datasource.log, ...talk(120, 150), ...later, ...talk(151, 420)]; s.list(TURNS); s.datasource.after = true; await s.seat.refresh(); await settled();
    assert.deepEqual([s.aim(), apart(s)], [want, [320, 220]], '第 119 件的时候问来的，再往前的不用看'); await s.done();
  }
});
await test('目标的原话没读成的：过半分钟再试；记录整个换过的，从头再找', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 + 1_000_000 });
  try {
    const talk = Array.from({ length: 120 }, (_, i) => (i % 2 ? answer : said)(i + 1, `第 ${i} 句`, { time: T0 + i }));
    const s = await aiming({ size: 100, log: [ROUND(0, '算完十二套'), ...talk], goal: null }), extra = () => s.datasource.asks.filter((x) => x.chars === 1000).length;
    const read = s.datasource.readPage; s.datasource.readPage = async (ask) => (ask.chars === 1000 ? (s.datasource.asks.push(ask), { events: [], problem: { text: '一时连不上', unavailable: false } }) : read(ask));
    s.list(TURNS); await s.seat.refresh(); await settled(); assert.deepEqual([extra(), s.aim()], [1, undefined]);
    await s.seat.refresh(); await settled(); assert.equal(extra(), 1, '不一直去问');
    s.datasource.readPage = read; mock.timers.tick(30_000); await s.seat.refresh(); await settled(); assert.deepEqual([extra(), s.aim()], [2, '算完十二套']);
    await s.done();
  } finally { mock.timers.reset(); }
});
await test('还在往前翻，记录整个换过了：翻到的是以前那一份里的，不算', async () => {
  const talk = (n, at) => Array.from({ length: n }, (_, i) => (i % 2 ? answer : said)(i + 1, `第 ${i} 句`, { time: at + i })), s = await aiming({ size: 100, goal: null, log: [ROUND(0, '算完十二套'), ...talk(120, T0)] });
  const read = s.datasource.readPage; let let_go; s.datasource.readPage = async (ask) => { const page = await read(ask); if (ask.chars === 1000) await new Promise((r) => { let_go = r; }); return page; };
  s.list(TURNS); await s.seat.refresh(); await settled(); assert.equal(typeof let_go, 'function', '正在翻');
  s.datasource.after = true; s.datasource.log = talk(12, T0 + 900); await s.seat.refresh(); let_go(); await settled(); assert.equal(s.aim(), undefined); await s.done();
});
await test('在别处换了一个目标，编号对不上：这个浏览器里记着的那句不算，问来的时候那一个做完了的也一样；在这里刚立的，清单还没跟上、写的还是旧的那一个，不拿旧编号去对', async () => {
  const log = [said(0, '算一下', { time: T0 }), answer(1, '算完五套', { time: T0 + 1 })], which = (goalId) => ({ goalId, asked: Date.now() + 1 });
  for (const goal of [TURNS, null]) {
    const s = await aiming({ log, goal, goalId: 'g-1' }); s.seat.setAiming(true); s.seat.aimIs('算完十二套'); assert.equal(s.aim(), '算完十二套'); s.seat.setAiming(false);
    s.list(TURNS, which('g-1')); assert.equal(s.aim(), '算完十二套'); s.list(TURNS, which('g-2')); assert.equal(s.aim(), undefined, '问来的当场就记上是哪一个的'); await s.done();
  }
  const fresh = await aiming({ log, goalId: 'g-1' }); await fresh.say('/goal 算完十四套', OK('目标立上了。')); fresh.list(TURNS, { goalId: 'g-1', asked: Date.now() - 1_000 }); assert.equal(fresh.aim(), '算完十四套');
  fresh.list(TURNS, which('g-2')); assert.equal(fresh.aim(), '算完十四套'); fresh.list(TURNS, which('g-3')); assert.equal(fresh.aim(), undefined); await fresh.done();
  const again = await aiming({ goalId: 'g-1' }); assert.equal(again.aim(), '算完十二套'); await again.say('/goal 算完十四套', OK('目标立上了。')); again.seat.aimIs('算完十四套'); again.list(TURNS, which('g-2'));
  assert.equal(again.aim(), '算完十四套', '清单还没跟上又点开问了一遍：不能记成旧的那一个，再退回旧的那句'); await again.done();
});
await test('办成了一条目标的命令：答复写在目标那一行，按钮先收着；节点自己的会话，清单再问一次就算跟上了，哪怕看着没变', async () => {
  const s = await aiming();
  await s.say('/goal pause', OK('目标按停了。')); assert.deepEqual(s.told(), ['目标按停了。', true]);
  s.list(TURNS, { asked: Date.now() - 1_000 }); assert.deepEqual(s.told(), ['目标按停了。', true], '办成以前问的清单，写的还是旧样子');
  s.list(STOPS); assert.deepEqual([s.told(), s.snap().goal.line], [[null, false], '目标按停了 1/9 轮']);
  await s.say('/goal edit 算完十四套', OK('目标改好了。')); assert.deepEqual([s.told(), s.aim()], [['目标改好了。', true], '算完十四套'], '记录要到下一轮才写，这之前照他改的写');
  s.list(STOPS); assert.deepEqual([s.told(), s.aim()], [[null, false], '算完十四套']);
  s.datasource.log = [...s.datasource.log, ROUND(3, '算完十四套，写成表', 2)]; await s.seat.refresh(); assert.equal(s.aim(), '算完十四套，写成表', '那台后来写的更新');
  await s.say('普通一句话', { ok: true, data: '已加入队列。' }); assert.equal(s.snap().goalReceipt, false);
  await s.done();
});
await test('别的电脑上的窗口要等那台自己报：清单变了才算跟上；一直没变的，一分钟以后照清单写', async () => {
  mock.timers.enable({ apis: ['Date'], now: T0 + 1_000_000 });
  try {
    const s = await aiming({ slow: true });
    await s.say('/goal pause', OK('目标停着，第 1/9 轮。'));
    s.list(TURNS); assert.deepEqual(s.told(), ['目标停着，第 1/9 轮。', true], '那台还没报，不能又写成在转');
    s.list(STOPS); assert.deepEqual(s.told(), [null, false]);
    await s.say('/goal edit 算完十四套', OK('目标在做，第 1/9 轮。')); mock.timers.tick(59_000); s.list(STOPS); assert.equal(s.told()[1], true);
    mock.timers.tick(2_000); s.list(STOPS); assert.deepEqual([s.told(), s.aim()], [[null, false], '算完十四套']);
    await s.done();
  } finally { mock.timers.reset(); }
});
await test('没办成的不当成办成了：写原因，原话不动；光打「/goal」是问一声，答复留着给他看，不收按钮', async () => {
  const s = await aiming({ goal: STOPS });
  await s.say('/goal resume', { ok: false, text: '这条现在办不了', unavailable: false, answered: true }); assert.deepEqual([s.told(), s.snap().unsent, s.aim()], [[null, false], '这条现在办不了', '算完十二套']);
  await s.say('/goal edit 别的', { ok: false, text: '没收到那台的答复', unavailable: false }); assert.equal(s.aim(), '算完十二套');
  await s.say('/goal', OK('目标停着，第 1/9 轮。')); s.list(STOPS); assert.deepEqual(s.told(), ['目标停着，第 1/9 轮。', false]);
  await s.done();
});
await test('在写目标的那一块里办的：原话、答复照样写；撤掉了的不再写旧的；办的工夫里他换去看别的，照样记下来', async () => {
  const s = await aiming();
  await s.seat.aimed('算完十四套\n接一句', '目标改好了。', TURNS); assert.deepEqual([s.told(), s.aim()], [['目标改好了。', true], '算完十四套\n接一句']);
  s.list(TURNS); await s.seat.aimed(null, '目标撤掉了。', TURNS); assert.deepEqual(s.told(), ['目标撤掉了。', true]); s.list(null); assert.deepEqual([s.told(), s.snap().goal, s.aim(), s.book.best(undefined)], [[null, false], null, undefined, undefined]);
  s.seat.dispose(); await s.seat.aimed('再立一个', '目标立上了。', null); assert.equal(s.book.best(undefined).text, '再立一个');
  await s.done();
});
await test('头一次立的，清单还没跟上：答复和他写的那句马上就在，不等清单', async () => {
  const s = await aiming({ goal: null, log: [said(0, '算一下', { time: T0 }), answer(1, '算完五套', { time: T0 + 1 })] });
  assert.deepEqual([s.told(), s.snap().goal, s.aim()], [[null, false], null, undefined]);
  await s.seat.aimed('算完十四套\n接一句', '目标立上了。', null); assert.deepEqual([s.told(), s.snap().goal, s.aim()], [['目标立上了。', true], null, '算完十四套\n接一句']);
  s.list(null, { asked: Date.now() - 1_000 }); assert.deepEqual([s.told(), s.aim()], [['目标立上了。', true], '算完十四套\n接一句'], '立以前问的清单，不算');
  s.list(TURNS); assert.deepEqual([s.told(), s.snap().goal, s.aim()], [[null, false], TURNS, '算完十四套\n接一句']);
  await s.done();
});
await test('老节点说不出目标在哪：恢复以后清单再问一次，答复留在下面那一行，不凭空没了；说得出的照旧收掉', async () => {
  const s = await aiming({ goal: null }); s.list(undefined); assert.deepEqual(s.snap().goal, { line: '它的目标还没做完，现在停着', act: 'resume' });
  await s.say('/goal resume', OK('目标恢复了，它会接着做。')); assert.deepEqual(s.told(), ['目标恢复了，它会接着做。', true]);
  s.list(undefined, { running: true, stopped: false }); assert.deepEqual([s.told(), s.snap().goal], [['目标恢复了，它会接着做。', false], null]);
  await s.say('/goal pause', OK('目标按停了。')); s.list(null); assert.deepEqual(s.told(), [null, false]);
  await s.done();
});
await test('办的工夫里那台照旧的那句又开了一轮：写的还是他刚改的那句，不是旧的', async () => {
  const s = await aiming();
  s.datasource.send = async () => { s.datasource.log = [...s.datasource.log, answer(3, '算完六套', { time: T0 + 3 }), ROUND(4, '算完十二套', 2)]; return OK('目标改好了。'); };
  await s.seat.binding.session.prompt([{ type: 'text', text: '/goal edit 算完十四套' }], 'steer'); assert.equal(s.aim(), '算完十四套');
  s.datasource.log = [...s.datasource.log, answer(5, '算完七套', { time: T0 + 5 }), ROUND(6, '算完十四套', 3)]; await s.seat.refresh(); assert.equal(s.aim(), '算完十四套');
  await s.done();
});
await test('原地重置、记录整个换过：以前记着的那句目标不要了，照新的写', async () => {
  const s = await aiming({ log: Array.from({ length: 40 }, (_, i) => (i % 2 ? answer : said)(i, `第 ${i} 句`, { time: T0 + i })) });
  await s.say('/goal edit 算完十四套', OK('目标改好了。')); assert.equal(s.aim(), '算完十四套');
  s.datasource.log = [said(0, '[会话重置交接]\n接着算', { time: T0 + 90 }), answer(1, '好', { time: T0 + 91 })]; await s.seat.refresh(); assert.equal(s.aim(), undefined);
  assert.equal(s.book.best(undefined), undefined); await s.done();
  // 立得早、后来又说了很多的：新的记录比立的时候还长，照样不要
  const talk = (n, at) => Array.from({ length: n }, (_, i) => (i % 2 ? answer : said)(i, `第 ${i} 句`, { time: at + i })), long = await aiming({ log: talk(6, T0), size: 100 }); long.datasource.after = true;
  await long.say('/goal edit 算完十四套', OK('目标改好了。')); long.datasource.log = talk(40, T0); await long.seat.refresh(); assert.equal(long.aim(), '算完十四套');
  long.datasource.log = talk(12, T0 + 90); await long.seat.refresh(); assert.equal(long.aim(), undefined); await long.done();
});

/** 那台自己写着的：编号、原话 */
const states = (id, objective, more) => ({ id, objective, ...more }), told = (s, ...now) => { s.datasource.now = { state: 'running', goal: states(...now) }; };
await test('那台自己写着目标原话的：一读到就照它写，记录里的、这个浏览器里记着的都不算，也不往前翻；做完了的也备着，写目标的那一块一打开就有', async () => {
  const talk = Array.from({ length: 150 }, (_, i) => (i % 2 ? answer : said)(i + 2, `第 ${i} 句`, { time: T0 + i + 2 }));
  for (const slow of [false, true]) {
    const s = await aiming({ slow, size: 100, log: [ROUND(0, '太早的一句'), ...talk], states: slow ? { objective: '算完十五套\n写成表' } : states('g-1', '算完十五套\n写成表') }); s.seat.aimIs('这里记着的一句'); await settled();
    assert.deepEqual([s.snap().aim, s.datasource.asks.length], [{ text: '算完十五套\n写成表', seq: -1, told: true, ...(slow ? { id: undefined } : { id: 'g-1' }) }, 1]);
    s.datasource.log = [...s.datasource.log, ROUND(200, '记录里新写的一句', 2)]; told(s, 'g-1', '算完十六套'); await s.seat.refresh(); assert.deepEqual([s.aim(), s.book.best(undefined)], ['算完十六套', undefined], '在别处改了，下一次读就跟上');
    s.list(null); assert.deepEqual([s.snap().goal, s.aim()], [null, '算完十六套']); await s.done();
  }
  const s = await aiming({ states: states('g-1', '算完十二') }); assert.equal(s.aim(), '算完十二', '在别处改短了：记录里开头一样、更长的那句是旧的');
  s.datasource.problem = { text: '一时连不上', unavailable: false }; await s.say('/goal pause', OK('目标按停了。')); assert.equal(s.aim(), '算完十二', '停一下，原话照旧写着，接下来那一页没读成也一样'); await s.done();
});
await test('点开写目标的那一块，照手上的先写，马上再读一遍：停着的会话隔很久才读，别处可能改过。收起来不读', async () => {
  const s = await aiming({ goal: STOPS, states: states('g-1', '算完十二套') }); told(s, 'g-1', '算完十五套'); const reads = s.datasource.asks.length;
  s.seat.setAiming(true); assert.equal(s.aim(), '算完十二套'); await settled(); assert.deepEqual([s.aim(), s.datasource.asks.length - reads], ['算完十五套', 1]);
  s.seat.setAiming(false); await settled(); assert.equal(s.datasource.asks.length - reads, 1); await s.done();
});
await test('在别处换了一个目标：清单先说的，手上旧的那句不写，马上再读；那一页先说的，照它写，不等清单', async () => {
  const s = await aiming({ goalId: 'g-1', states: states('g-1', '算完十二套') }), read = s.datasource.asks.length, off = { text: '一时连不上', unavailable: false }; assert.equal(s.aim(), '算完十二套');
  s.list(TURNS, { goalId: 'g-1' }); s.list(TURNS); await settled(); assert.deepEqual([s.aim(), s.datasource.asks.length - read], ['算完十二套', 0], '同一个、没写编号的，不多读');
  s.datasource.problem = off; s.list(TURNS, { goalId: 'g-2' }); assert.equal(s.aim(), undefined); await settled(); assert.deepEqual([s.aim(), s.datasource.asks.length - read], [undefined, 1], '没读成，也不写旧的');
  s.datasource.problem = null; told(s, 'g-2', '算完十四套'); s.list(TURNS, { goalId: 'g-2' }); await settled(); assert.equal(s.aim(), '算完十四套');
  told(s, 'g-3', '算完十六套'); s.list(TURNS, { goalId: 'g-2', asked: Date.now() - 5 }); await s.seat.refresh(); assert.equal(s.aim(), '算完十六套'); await s.done();
});
await test('在这里改、撤掉了的：手上那一页写的是改以前的，不再写；接下来那一页没读成，也照他改的写。清单还没跟上，编号对不上不算', async () => {
  const s = await aiming({ goalId: 'g-1', states: states('g-1', '算完十二套') }), off = { text: '一时连不上', unavailable: false };
  s.datasource.problem = off; await s.say('/goal edit 算完十四套', OK('目标改好了。')); assert.deepEqual([s.told(), s.aim()], [['目标改好了。', true], '算完十四套']);
  s.datasource.problem = null; told(s, 'g-1', '算完十四套\n接一句'); await s.seat.refresh(); assert.deepEqual([s.aim(), s.book.best(undefined)], ['算完十四套\n接一句', undefined], '那台说得出来，这里就不另外记着');
  told(s, 'g-2', '再立一个'); await s.seat.aimed('再立一个', '目标立上了。', TURNS); s.list(TURNS, { goalId: 'g-1', asked: Date.now() - 1_000 }); assert.equal(s.aim(), '再立一个');
  delete s.datasource.now.goal; await s.seat.aimed(null, '目标撤掉了。', TURNS); s.list(null); s.seat.setAiming(true); assert.notEqual(s.aim(), '再立一个'); await s.done();
});
await test('太长、那台只给了开头的：先写开头；问来的全文对得上就用全文，后来又改了的不拿它盖', async () => {
  const LONG = '把这个月的点检表都核完。'.repeat(900), HEAD = LONG.slice(0, 8_000), s = await aiming({ goalId: 'g-1', states: states('g-1', HEAD, { cut: true }) }), now = () => [s.aim(), s.snap().aim.cut];
  assert.deepEqual(now(), [HEAD, true]); s.seat.aimIs(LONG); assert.deepEqual(now(), [LONG, undefined]); await s.seat.refresh(); assert.deepEqual(now(), [LONG, undefined]);
  told(s, 'g-1', `改过：${HEAD.slice(3)}`, { cut: true }); await s.seat.refresh(); assert.deepEqual(now(), [`改过：${HEAD.slice(3)}`, true]); await s.done();
});
await test('不让看了：那台写着的目标原话一并收掉', async () => {
  const s = await aiming({ states: states('g-1', '算完十二套') }); s.datasource.problem = { text: '当前看不到这个会话', unavailable: true }; await s.seat.refresh(); assert.equal(s.aim(), undefined); await s.done();
});

console.log('八、点了发送没送到的那一句：为什么，跟着框里的字留着');
/** 在输入框里打好一句、点发送（不像 say，那是页面上现成的一句）；answer 是那台怎么答的，可以是一个函数 */
const typeIn = async (s, text, answer, more = []) => {
  const sent = [], cleared = [], { requestId } = s.seat.binding.session.beginSubmission({ onAccept: () => cleared.push(text) });
  s.datasource.send = async (t, how, signal, hand, waits, id) => { sent.push({ text: t, how, id, own: !!hand.own }); return typeof answer === 'function' ? answer(waits, signal) : answer; };
  const r = await s.seat.binding.session.prompt([...(text === undefined ? [] : [{ type: 'text', text }]), ...more], 'steer', undefined, requestId);
  return { ok: r.ok, code: r.error?.code, sent, cleared: cleared.length > 0, id: requestId };
};
const NO = (text, more) => ({ ok: false, text, unavailable: false, ...more }), LOST = NO(UNSURE, { unsure: true }), GONE_IN = { ok: true, data: '送到了。' };
/** 开一个他本人在看的窗口，没送到的记在 book 里 */
const mineOf = async (book, log, more = {}) => { const s = await open({ tried: book, ...more }); s.datasource.voice = true; s.datasource.size = 50; if (log) s.datasource.log = log; await s.seat.refresh(); return s; };
const lastAt = (time) => `上次（${clockOf(time)}）`;
/** 框里添着一张图 */
const png = { type: 'file', receiptId: 'r1' }, staged = { resolveDraftImage: () => ({ file: new File(['x'], 'a.png', { type: 'image/png' }), mediaType: 'image/png', name: 'a.png' }), dropDraftImage() {} };
await test('一个会话记最近一句，只认框里正是那几个字；换了人、读不懂的都当没有；只留最近的；存不了的在这一次打开里照样算数', async () => inBrowser(async (mem) => {
  const one = (text, more) => ({ text, why: '它没开着。', at: Date.now(), after: 7, ...more }), stored = () => JSON.parse(mem.get(TRIED_KEY)).at;
  const mine = tryBook('甲', 'a s1'), beside = tryBook('甲', 'a s1');
  mine.keep(one('先核三号仓'));
  assert.deepEqual([mine.of(' 先核三号仓\n')?.why, mine.of('先核三号'), mine.of(''), mine.of('  '), tryBook('甲', 'a s2').of('先核三号仓'), tryBook('乙', 'a s1').of('先核三号仓')], ['它没开着。', undefined, undefined, undefined, undefined, undefined]);
  assert.equal(beside.of('先核三号仓')?.after, 7, '别的标签页打开同一个会话，也看得到');
  beside.keep(one('先核五号仓')); assert.deepEqual([mine.of('先核三号仓')?.text, mine.of('先核五号仓')?.text], ['先核三号仓', '先核五号仓'], '那一页又记了别的一句，这一页框里的还在');
  beside.drop(); assert.deepEqual([stored(), mine.of('先核三号仓')?.text, mine.of('先核五号仓')], [{}, '先核三号仓', undefined]);
  beside.keep(one('先核三号仓', { at: Date.now() + 1_000, why: '那个窗口里弹着一道题。' })); assert.equal(mine.of('先核三号仓')?.why, '那个窗口里弹着一道题。', '同一句两边都点过，写后一次的'); beside.drop();
  mine.drop(); assert.equal(mine.of('先核三号仓'), undefined);
  for (let i = 0; i < TRIED_MOST + 5; i++) tryBook('甲', `a n${i}`).keep(one(`第 ${i} 句`));
  assert.deepEqual([Object.keys(stored()).length, Object.keys(stored())[0], tryBook('甲', 'a n4').of('第 4 句'), !!tryBook('甲', `a n${TRIED_MOST + 4}`).of(`第 ${TRIED_MOST + 4} 句`)], [TRIED_MOST, 'a n5', undefined, true]);
  tryBook('甲', 'a n5').keep(one('又一句')); assert.equal(Object.keys(stored()).at(-1), 'a n5', '刚记的排在最后，不先被挤掉');
  tryBook('', 'a s9').keep(one('不知道是谁')); assert.equal(stored()['a s9'], undefined, '不知道是谁的，不写进浏览器');
  tryBook('乙', 'a s1').keep(one('换了人')); assert.deepEqual(Object.keys(stored()), ['a s1'], '换了人，上一个人的不留');
  for (const odd of ['{', '7', '[]', '{"who":"甲"}', '{"who":"甲","at":7}', '{"who":"甲","at":{"a s1":null}}', '{"who":"甲","at":{"a s1":{"text":"先核三号仓","why":7,"at":1,"after":1}}}', '{"who":"甲","at":{"a s1":{"text":"先核三号仓","why":"x","after":1}}}']) { mem.set(TRIED_KEY, odd); assert.equal(tryBook('甲', 'a s1').of('先核三号仓'), undefined, odd); }
  Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true });
  const bare = tryBook('甲', 'a s1'); bare.keep(one('先核三号仓')); assert.equal(bare.of('先核三号仓')?.why, '它没开着。'); bare.drop(); assert.equal(bare.of('先核三号仓'), undefined);
}));
await test('重新打开以后写哪一句：明说没送到的写原因；没准信的不说没送到，那以后的记录都看过了才说还没看到；那台答了办不了的照实写；图没留下的写明要重新添', () => {
  const now = T0 + 3_600_000, one = (more) => ({ text: '先核三号仓', why: '它没开着，这句没有送过去。', at: T0, after: 1, ...more }), when = clockOf(T0, now);
  assert.equal(triedText(one(), false, 0, now), `上次（${when}）没送到：它没开着，这句没有送过去。`);
  assert.equal(triedText(one({ why: UNSURE, end: 'unsure' }), true, 0, now), `上次（${when}）点了发送，没收到结果，不知道送到没有。会话里还没看到这句，要发就再点一次。`);
  assert.equal(triedText(one({ why: UNSURE, end: 'unsure' }), false, 0, now), `上次（${when}）点了发送，没收到结果，不知道送到没有。先看看会话里有没有这句，没有就再点一次。`);
  assert.equal(triedText(one({ why: UNSURE_GOAL, end: 'unsure' }), true, 0, now), `上次（${when}）点了发送，${UNSURE_GOAL}`);
  assert.equal(triedText(one({ why: '它没有目标。', end: 'answered' }), true, 0, now), `上次（${when}）点了发送，那台答的是：它没有目标。`);
  assert.match(triedText(one({ images: 2 }), false, 0, now), /当时带着的 2 张图没留下，要重新添。$/); assert.doesNotMatch(triedText(one({ images: 2 }), false, 1, now), /图没留下/, '又添上了的不催');
  assert.ok(triedText(one(), false, 0, T0 + 2 * 86_400_000).startsWith(`上次（${clockOf(T0, T0 + 2 * 86_400_000)}）`), '隔了天的带着哪天');
});
await test('每一种没送到都记下为什么，刷新、换个标签打开照样写着；送到了就不记；页面上现成的一句不算框里的字，送没送到都不动它', async () => inBrowser(async (mem) => {
  const book = () => tryBook('甲', 'a s1');
  const noted = () => JSON.parse(mem.get(TRIED_KEY) ?? '{"at":{}}').at['a s1'];
  for (const [answer, want, code] of [[NO('那个窗口里弹着一道题或者一个框，要先去那边点。这句没有送过去。'), '没送到：那个窗口里弹着一道题', 'seat/action-failed'], [NO('没有再等，这句没有送过去，字还在。'), '没送到：没有再等', 'seat/action-failed'],
    [NO('登录过期了，重新登录后再看。', { unavailable: true }), '没送到：登录过期了', 'seat/action-failed'], [LOST, '点了发送，没收到结果，不知道送到没有。', 'seat/unsure'], [NO('它没有目标，恢复不了。', { answered: true }), '点了发送，那台答的是：它没有目标', 'seat/command-refused']]) {
    const s = await mineOf(book()), r = await typeIn(s, '先核三号仓', answer); assert.deepEqual([r.ok, r.code, r.cleared, s.snap().unsent], [false, code, false, answer.text]);
    await s.close(); const next = await mineOf(book()), { text } = next.seat.past('先核三号仓');
    assert.ok(text.startsWith(lastAt(noted().at) + want), text); assert.deepEqual([next.seat.past('先核三号仓，再看五号'), next.seat.past(''), next.snap().unsent], [null, null, null], '字改过了的、清空了的不写');
    assert.equal((await typeIn(next, '先核三号仓', GONE_IN)).cleared, true); assert.deepEqual([noted(), next.seat.past('先核三号仓')], [undefined, null], '送到了'); await next.close();
  }
  for (const [more, parts, before, want] of [[{}, [png], undefined, '席位会话接口不支持图片或附件'], [{ canImages: true, resolveDraftImage: () => undefined }, [png], undefined, '席位会话接口不支持这种附件'], [{ canImages: true, ...staged }, [{ type: 'odd' }], undefined, '席位会话接口不支持这种附件'],
    [{ canImages: true, ...staged }, [png], undefined, '这台不支持发图|发不了图|收不了图|不能发图'], [{ canImages: true, ...staged }, [png], (s) => { s.datasource.uploadImage = async () => NO('图没传上去，再点一次。'); }, '图没传上去'],
    [{ canImages: true, ...staged, plan: () => ({ command: '/goal pause', done: '', refused: '' }) }, [png], (s) => { s.datasource.uploadImage = async () => NO('x'); }, '命令不能和图片一起发']]) {
    const s = await mineOf(book(), undefined, more); before?.(s); const r = await typeIn(s, '先核三号仓', GONE_IN, parts);
    assert.deepEqual([r.ok, r.sent, noted()?.images], [false, [], 1], want); assert.match(s.seat.past('先核三号仓').text, new RegExp(`没送到：.*(${want}).*当时带着的 1 张图没留下`), want); await s.close();
  }
  const other = await mineOf(book(), undefined, { canImages: true, ...staged }); other.datasource.uploadImage = async () => NO('x'); other.datasource.voice = false; await other.seat.refresh();
  await typeIn(other, '先核三号仓', GONE_IN, [png]); assert.match(other.seat.past('先核三号仓', 1).text, /没送到：只有属主本人.*留在输入框。$/, '图还添着的不催');
  // 框里没送到的还在，点了页面上现成的一句：没送成的不盖掉它，送成了也不替它收掉
  for (const answer of [NO('现成的一句没送成。'), GONE_IN]) { other.datasource.send = async () => answer; await say(other, '/goal resume'); assert.match(other.seat.past('先核三号仓', 1).text, /只有属主本人/); }
  await other.close();
}));
await test('路上这一页关了的：没等到「允许」的写去点哪里，正送着的写没收到准信；图还在传的写没传完；关了以后迟来的那一声不改它，迟来的答复说送到了就写送到了', async () => inBrowser(async () => {
  const book = tryBook('甲', 'a s1'), again = async (log) => { const s = await mineOf(tryBook('甲', 'a s1'), log), now = s.seat.past('先核三号仓'); await s.close(); return now; }, leave = (how) => async (waits, signal) => { await how(waits); await new Promise((go) => signal.addEventListener('abort', go, { once: true })); waits.confirm(null); return LOST; };
  for (const [how, want] of [[(waits) => waits.confirm('KQXD'), `没送到：${UNALLOWED}`], [() => {}, '点了发送，没收到结果，不知道送到没有。会话里还没看到这句，要发就再点一次。'], [(waits) => { waits.confirm('KQXD'); waits.confirm(null); }, '点了发送，没收到结果']]) {
    const s = await mineOf(book), going = typeIn(s, '先核三号仓', leave(how)); await frame(); await s.close(); await going;
    const now = await again(); assert.ok(now.text.includes(`）${want}`), now.text);
  }
  const s = await mineOf(book), late = typeIn(s, '先核三号仓', async (_w, signal) => { await new Promise((go) => signal.addEventListener('abort', go, { once: true })); return GONE_IN; }); await frame(); await s.close();
  assert.equal((await late).cleared, false); assert.deepEqual(await again(), { there: true });
  const pic = await mineOf(book, undefined, { canImages: true, ...staged }); pic.datasource.uploadImage = (_f, signal) => new Promise((go) => signal.addEventListener('abort', () => go(NO('断了')), { once: true }));
  const up = typeIn(pic, '先核三号仓', GONE_IN, [png]); await frame(); await pic.close(); await up; assert.match((await again()).text, /没送到：图还没传完，这一页就关了。当时带着的 1 张图没留下/);
}));
await test('后来在会话里见到它了：写「已经送到了」，框里换了字就不再记。早说过的、隔了很久又说的短话、智能体说的、认作了别的一句的，都不算它', async () => inBrowser(async () => {
  const long = '把三号仓这一周的出入库都核一遍，差异逐条写明原因', many = `${long}。`.repeat(12), T = T0;
  const see = async (text, log, more = {}, set = () => {}) => { const book = tryBook('甲', 'a s1'); book.keep({ text, why: UNSURE, end: 'unsure', at: T, after: 7, as: { id: 'seat-x', how: 'steer', at: T }, ...more }); const s = await mineOf(book, undefined); s.datasource.log = [...LOG, ...log]; set(s); await s.seat.refresh(); const now = s.seat.past(text); return [now?.there === true, s, book]; };
  for (const [what, text, log, more, yes] of [
    ['一字不差', long, [said(8, long)], {}, true], ['空格、换行改过', long, [said(8, `${long} \n`)], {}, true], ['几行并成了一行', `${long}\n差异写清楚`, [said(8, `${long} 差异写清楚`)], {}, true], ['明说没送到的，他后来自己在窗口里说了', long, [said(8, long)], { why: '它没开着。', end: undefined, as: undefined }, true],
    ['很长的，那边在前面加了一行、后面截短了', many, [said(8, `前面加的一行\n${many.slice(0, 260)}`)], {}, true], ['和别的几句并成了一件', `${long}\n差异写清楚`, [said(8, `先看这个\n${long}\n差异写清楚\n还有一句`)], {}, true],
    ['只是别的话里的一段', long, [said(8, `昨天说的“${long}”先不做`)], {}, false], ['几行没连着', `${long}\n差异写清楚`, [said(8, `${long}\n别的\n差异写清楚`)], {}, false], ['智能体说的', long, [said(8, long, { from: 'peer' })], {}, false], ['它自己说的', long, [answer(8, long)], {}, false],
    ['代办的，那台在前面写着来历', long, [said(8, `[来源：属主授权的运维 CLI · WorkBench Market seat sessions · 合成属主 · queue]\n${long}`, { from: 'a2a-owner-proxy' })], { as: undefined }, true], ['别人替他说的', long, [said(8, long, { from: 'a2a-owner-proxy' })], {}, false],
    ['早就在记录里的', `合成第 ${6} 条`, [], { at: T }, false], ['短的，当时说的', '继续', [said(8, '继续', { time: T + 60_000 })], {}, true], ['短的，点以前刚说过一样的', '继续', [said(8, '继续', { time: T - 60_000 })], { after: 8 }, false], ['短的，隔了很久', '继续', [said(8, '继续', { time: T + 31 * 60_000 })], {}, false], ['短的，那台没写几时', '继续', [said(8, '继续')], {}, false],
    ['点的时候记录还没读到，那以后才有的', long, [said(8, long, { time: T + 60_000 })], { after: -1 }, true], ['记录还没读到，一样的话早就说过', long, [said(8, long, { time: T - 31 * 60_000 })], { after: -1 }, false], ['记录还没读到，那台没写几时', long, [said(8, long)], { after: -1 }, false]]) {
    const [there, s, book] = await see(text, log, more); assert.equal(there, yes, what);
    if (yes) { assert.equal(book.of(text).there, true, `${what}：记成送到了`); assert.equal(s.seat.past(`${text}，还有`), null); assert.equal(book.of(text), undefined, `${what}：框里换了字，再打一样的就是另一句`); }
    await s.close();
  }
  // 还排在那台队里的也算送到了；说丢了的、别的编号的不算
  for (const [queued, yes] of [[[{ said: 'seat-x', text: long }], true], [[{ said: 'seat-x', text: long, lost: 'gone' }], false], [[{ said: 'seat-y', text: long }], false], [[{ text: long }], false]]) { const [there, s] = await see(long, [], {}, (x) => { x.datasource.queued = queued; }); assert.equal(there, yes, JSON.stringify(queued)); await s.close(); }
  const bare = await see(long, [], { as: undefined }, (x) => { x.datasource.queued = [{ text: long }]; }); assert.equal(bare[0], false, '没有编号的两边都没有，不算对上'); await bare[1].close();
  // 同样两个字，先送到了一句、又点了一句没送到：会话里的那一件是先头那句
  const book = tryBook('甲', 'b s1'), s = await mineOf(book); s.datasource.log = LOG.map((e) => e);
  assert.equal((await typeIn(s, '继续', GONE_IN)).ok, true); await typeIn(s, '继续', LOST); s.datasource.log = [...s.datasource.log, said(8, '继续', { time: Date.now() })]; await s.seat.refresh(true); await frame();
  assert.match(s.seat.past('继续').text, /点了发送，没收到结果/); s.datasource.log = [...s.datasource.log, said(9, '继续', { time: Date.now() })]; await s.seat.refresh(true); await frame(); assert.deepEqual(s.seat.past('继续'), { there: true }); await s.close();
}));
await test('隔着一段没读到的：回头找过才说还没看到；找着了的写已经送到了；没找全的、有话只给了开头的不说没有；那台没应答，下一次再找；记录换过的从头看', async () => inBrowser(async () => {
  const text = '把三号仓这一周的出入库都核一遍，差异逐条写明原因', grown = (...extra) => [...LOG, ...extra, ...Array.from({ length: 200 }, (_, i) => answer(20 + i, `合成：后来的第 ${i} 步`))];
  const begin = async (log, set = () => {}, after = 7) => { const book = tryBook('甲', 'a s1'); book.keep({ text, why: UNSURE, end: 'unsure', at: T0, after, as: { id: 'seat-x', how: 'steer', at: T0 } }); const s = await open({ tried: book, slow: true }); Object.assign(s.datasource, { voice: true, size: 100, after: true, log }); set(s); await s.seat.refresh(); return s; };
  const looks = async (s) => { const first = s.seat.past(text); await settled(); return [first?.text?.split('不知道送到没有。')[1], s.seat.past(text)?.there ?? s.seat.past(text).text.split('不知道送到没有。')[1]]; };
  const LOOK = '先看看会话里有没有这句，没有就再点一次。', NONE = '会话里还没看到这句，要发就再点一次。';
  for (const [what, log, set, want] of [['没有它', grown(), undefined, NONE], ['有它', grown(said(8, text)), undefined, true], ['他说的一句只给了开头', grown(said(8, `${'先说别的。'.repeat(80)}\n${text}`)), undefined, LOOK], ['都在手上，他说的一句只给了开头', [...LOG, said(8, `${'先说别的。'.repeat(900)}\n${text}`)], undefined, LOOK], ['隔得太远', [...LOG, ...Array.from({ length: 900 }, (_, i) => answer(20 + i, `合成：后来的第 ${i} 步`))], undefined, LOOK]]) {
    const s = await begin(log, set); assert.deepEqual(await looks(s), [LOOK, want], what); const reads = s.datasource.asks.filter((a) => a.said).length; s.seat.past(text); await settled(); assert.equal(s.datasource.asks.filter((a) => a.said).length, reads, `${what}：找过一遍就不再找`); await s.close();
  }
  const s = await begin(grown()); s.datasource.problem = { text: '没应答', unavailable: false }; assert.deepEqual(await looks(s), [LOOK, LOOK]); s.datasource.problem = null; await settled(); assert.deepEqual(await looks(s), [LOOK, NONE], '下一次再找'); await s.close();
  const anew = await begin([said(1, text, { time: T0 + 1_000 }), answer(2, '好')], undefined, 500); assert.deepEqual(anew.seat.past(text), { there: true }, '记录换过、比那时还短'); await anew.close();
  const shut = await begin([], (x) => { x.datasource.problem = { text: '那台没应答', unavailable: false }; }); assert.ok(shut.seat.past(text).text.endsWith(LOOK), '读不出来的照记着的写，不说还没看到'); await shut.close();
  const early = await open({ tried: tryBook('甲', 'a s1') }); assert.equal(early.seat.past(text), null, '还没读到记录，先不写'); await early.close();
}));
await test('没准信的同一句，重新打开再点：还是原来的编号、原来的送法，那台认得出，不会送两遍。明说没送到的、隔久了的、带图的、代办的、已经送到了的、目标的命令，都是新的一句', async () => inBrowser(async () => {
  const now = Date.now(), base = { text: '先核三号仓', why: UNSURE, end: 'unsure', at: now - 60_000, after: 7, as: { id: 'seat-x', how: 'queue', at: now - 60_000 } };
  for (const [what, more, set, same, parts] of [['没准信', {}, undefined, true], ['这回添了图', {}, undefined, false, [png]], ['等「允许」时关了', { why: UNALLOWED, end: undefined }, undefined, true], ['明说没送到', { why: '它没开着。', end: undefined, as: undefined }, undefined, false], ['九分钟以前', { as: { ...base.as, at: now - 9 * 60_000 - 1 } }, undefined, false], ['当时带着图', { images: 1 }, undefined, false], ['送到了', { there: true }, undefined, false], ['代办的', {}, (s) => { s.datasource.voice = false; }, false]]) {
    const book = tryBook('甲', 'a s1'); book.keep({ ...base, ...more }); const s = await mineOf(book, undefined, { canImages: true, ...staged }); s.datasource.uploadImage = async () => ({ ok: true, data: { image: 'i1' } }); set?.(s); await s.seat.refresh();
    const r = await typeIn(s, '先核三号仓', LOST, parts), [{ id, how }] = r.sent; assert.deepEqual([id === 'seat-x', how], same ? [true, 'queue'] : [false, 'steer'], what);
    const kept = book.of('先核三号仓'); assert.deepEqual(kept.as, what === '代办的' ? undefined : { id, how, at: same ? base.as.at : kept.at }, `${what}：头一次是几时照旧`);
    if (same) { const back = await typeIn(s, '先核三号仓', GONE_IN); assert.deepEqual([back.sent[0].id, back.cleared], ['seat-x', true]); assert.notEqual((await typeIn(s, '先核三号仓', GONE_IN)).sent[0].id, 'seat-x', '送到以后再说一样的，是新的一句'); }
    await s.close();
  }
  const book = tryBook('甲', 'a s1'), s = await mineOf(book); await typeIn(s, '/goal resume', NO(UNSURE_GOAL, { unsure: true })); assert.deepEqual([book.of('/goal resume').as, book.of('/goal resume').end], [undefined, 'unsure'], '目标的命令拿旧编号再送，那台只照当时的答复回'); await s.close();
}));
await test('没准信的又点了一次：去认它从头一次点的时候算起，中间没看全的不说「还没看到」，送成了也找得着那一条。明说没送到的、已经送到了的，从这一次算起', async () => inBrowser(async () => {
  const text = '把三号仓这一周的出入库都核一遍，差异逐条写明原因', now = Date.now(), grown = (...extra) => [...LOG, ...extra, ...Array.from({ length: 200 }, (_, i) => answer(20 + i, `合成：后来的第 ${i} 步`))];
  const begin = async (log, more = {}) => { const book = tryBook('甲', 'a s1'), as = { id: 'seat-x', how: 'steer', at: now - 60_000 }; book.keep({ text, why: UNSURE, end: 'unsure', at: now - 60_000, after: 7, as, ...more }); const s = await open({ tried: book, slow: true }); Object.assign(s.datasource, { voice: true, size: 100, after: true, log }); await s.seat.refresh(); return [s, book]; };
  const cut = grown(said(8, `${'先说别的。'.repeat(80)}\n${text}`, { time: now - 59_000 }));
  for (const [what, more, from] of [['九分钟以内，还是原来的编号', {}, 7], ['隔久了，换了编号', { as: { id: 'seat-x', how: 'steer', at: now - 10 * 60_000 } }, 7], ['代办的，没有编号', { as: undefined }, 7], ['等「允许」时关了的', { why: UNALLOWED, end: undefined }, 7], ['记录换过、比那时还短', { after: 900 }, 219], ['明说没送到的', { why: '它没开着。', end: undefined, as: undefined }, 219], ['已经送到了的，又要送一遍', { there: true }, 219]]) {
    const [s, book] = await begin(cut, more); await typeIn(s, text, LOST); assert.equal(book.of(text).after, from, what);
    if (from === 7) { s.seat.past(text); await settled(); assert.match(s.seat.past(text).text, /先看看会话里有没有这句/, what); } else assert.match(s.seat.past(text).text, /会话里还没看到这句/, what);
    await s.close();
  }
  // 头一次其实收下了，在没读到的那一段里：同一个编号再送，那台说收下了，页面上不另挂一条等着的
  const [s, book] = await begin(grown(said(8, text, { time: now - 59_000 }))), r = await typeIn(s, text, GONE_IN); assert.deepEqual([r.sent[0].id, r.cleared, book.of(text)], ['seat-x', true, undefined]);
  await s.seat.refresh(true); await settled(); await frame(); assert.deepEqual(s.snap().pendingSubmissions, []); await s.close();
  // 换了编号的是新的一句：先头那一件不当成它，照样挂着等
  const [next] = await begin(grown(said(8, text, { time: now - 59_000 })), { as: { id: 'seat-x', how: 'steer', at: now - 10 * 60_000 } }); await typeIn(next, text, GONE_IN);
  await next.seat.refresh(true); await settled(); await frame(); assert.deepEqual(next.snap().pendingSubmissions.map((m) => m.text), [text]); await next.close();
}));
await test('没说成的第一句也记下，没准信的不说没送到；撤回来的字放回框里，不写「已经送到了」', async () => inBrowser(async () => {
  const s = await mineOf(tryBook('甲', 'a s1')); s.seat.fail('它没开着。', ' 先核三号仓 '); assert.match(s.seat.past('先核三号仓').text, /）没送到：它没开着。$/); s.seat.fail(UNSURE, '先核三号仓', true); assert.match(s.seat.past('先核三号仓').text, /点了发送，没收到结果/);
  s.seat.fail('没有字的', ''); assert.match(s.seat.past('先核三号仓').text, /点了发送/, '没有字的不记'); await s.close();
  const book = tryBook('甲', 'a s1'); book.keep({ text: '先核三号仓', why: UNSURE, end: 'unsure', at: Date.now(), after: 7, as: { id: 'seat-x', how: 'queue', at: Date.now() } });
  const q = await mineOf(book, undefined, { canRecall: true }); q.datasource.queued = [{ said: 'seat-x', text: '先核三号仓', mine: true }]; q.datasource.recall = async () => { q.datasource.queued = []; return { ok: true, recalled: true }; }; await q.seat.refresh(); await frame();
  assert.deepEqual(q.seat.past('先核三号仓'), { there: true }); let box = ''; await q.seat.recall('seat-x', () => box, (words) => { box = words; }); assert.deepEqual([box, q.seat.past(box)], ['先核三号仓', null]); await q.close();
}));

console.log(`\nseat-conversation-adapter-test: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
