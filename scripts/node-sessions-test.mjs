// ci-suite: identity
// 属主的会话页（GET/POST /api/node-sessions…）。隔离实例 + 回环上的两个假节点（名片真签名、配对、会话清单、读、说、停；第二个还是旧版本）和一个没人应答的地址，全是合成数据。
// 对抗组：没登录、只有管理口令、本机命令行、普通人、系统管理员、跨站、伪造的节点和会话编号、没配对的节点、
// 等节点期间收回属主或停用节点、对外断开——一律拿不到内容，也不往节点发请求（节点那边一条都没收到）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket, VAULT } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { openVault } from '../server/src/vault/store.ts';

const OWNER = SESSIONS.admin; // 假来源的 root-admin，带属主授予
const scope = ['session.list', 'session.read', 'session.prompt', 'session.stop'], VOICE = ['session.owner-voice'], HANDS = [...VOICE, 'session.model', 'session.reset'], FILES = ['session.files'];
/** 属主本人的两份委托：只有本人的话的，和他亲手办的几样都在里面的 */
const his = (by) => by === 1 || by === 2;
const session = 'session-11223344-5566-7788-9900-aabbccddeeff';
const asleep = 'session-55667788-5566-7788-9900-aabbccddeeff', named = 'session-77889900-5566-7788-9900-aabbccddeeff';
const other = 'claude-code:abc';
const said = '合成过程正文-不该进日志', asked = '合成要说的话-不该进日志';
const twoLines = (text) => `${text}\n- 第二行`;
const DEAD = 'http://127.0.0.1:9'; // 没人应答
const words = (text, more) => ({ type: 'text', text, ...more });
/** 节点按事件给的一页（A2A-NET 0.8.28 的写法）。市场不认识的字段、没见过的种类和内容都夹了一样 */
const PAGE = { next: 700, events: [
  { type: 'user/message', seq: 700, time: 1_790_000_000_000, data: { id: 'm-1', role: 'user', source: { kind: 'user', client: '合成' }, content: [words(twoLines(asked)), { type: 'image', attachment: { path: '/合成/图.png' } }] } },
  { type: 'assistant/message', seq: 1500, time: 1_790_000_001_000, data: { turn: 3, step: 2, message: { role: 'assistant', content: [{ type: 'reasoning', text: '合成想法' }, words(said), { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' }] } } },
  { type: 'step/end', seq: 1501, data: { turn: 3 } },
  { type: 'tool/result', seq: 4_000_000_000, data: { message: { role: 'tool', toolCallId: 'call-1', isError: true, content: [words('长'.repeat(30), { cut: true, total: 9000 })] } } },
] };
/** 市场交出来的同一页；voice：他在这里亲手发的话，这个节点算不算他本人说的 */
const SHOWN = { ok: true, voice: false, next: 700, events: [
  { type: 'user/message', seq: 700, time: 1_790_000_000_000, from: 'user', content: [words(twoLines(asked)), { type: 'image' }] },
  { type: 'assistant/message', seq: 1500, time: 1_790_000_001_000, content: [{ type: 'reasoning', text: '合成想法' }, words(said), { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' }] },
  { type: 'tool/result', seq: 4_000_000_000, call: 'call-1', failed: true, content: [words('长'.repeat(30), { cut: true, total: 9000 })] },
] };

/** 真的节点怎么从一段话中间给起（A2A-NET 0.8.34 的 cutBlock）：从第 skip 个字起给 chars 个，写明一共多长，后面还有的写 cut */
const piecesOf = (events, { before = Infinity, limit, chars, skip, steps }) => ({ events: events.filter((e) => e.seq < Number(before) && (steps !== 'none' || e.type !== 'tool/result')).slice(-Number(limit)).map((e) => {
  const said = e.type === 'user/message' ? e.data : e.data.message, start = Number(skip ?? 0), end = start + Number(chars);
  const content = said.content.map((b) => {
    const key = ['text', 'arguments'].find((k) => typeof b[k] === 'string');
    return !key || (skip === undefined && b[key].length <= end) ? b : { ...b, [key]: b[key].slice(start, end), ...(skip === undefined ? {} : { skip: start }), total: b[key].length, ...(end < b[key].length ? { cut: true } : {}) };
  });
  return { ...e, data: e.type === 'user/message' ? { ...e.data, content } : { ...e.data, message: { ...said, content } } };
}) });

/** 写在最前面的「当前任务」：清单上的那一句不重复它 */
const TASK = '【当前任务】  \n做成什么样：合成的样子  \n下一步：合成的下一步\n\n---\n\n';
const rows = () => [
  { id: session, name: '合成席位甲', team: 'fixture/11223344', joined: true, live: true, archived: false, status: 'running', queued: 2, mtimeMs: 1_790_000_000_000 },
  { id: asleep, name: '合成席位乙', team: null, joined: true, live: false, archived: false },
  { id: 'session-99887766-5566-7788-9900-aabbccddeeff', name: '归档了的', live: false, archived: true },
  { name: '没有编号的' }, null,
  // 0.8.28 起自己的会话也写在哪台机器、能办哪几样；这一个不许停，多报的不认识
  { id: named, name: '合成席位丙', harness: 'dsh', machine: { id: 'node-one', name: '合成节点one' }, state: 'idle', can: ['read', 'say', 'reset'], live: false, archived: false, said: { text: TASK + said, at: 1_790_000_050_000 }, mtimeMs: 1_790_000_060_000 },
  // 别家 harness 报来的，字段由 A2A-NET 定；没见过的值原样出来，不是网页地址的链接去掉
  { id: other, name: '合成别家甲', harness: 'claude-code', machine: { id: 'm-1', name: '合成机器', seenAt: '2026-12-24T08:00:00Z' }, state: 'stopped', why: 'limit', can: ['read'],
    waiting: [{ what: '合成要拍板的事', by: '2026-12-26', since: '2026-12-24T06:34:00Z' }, { nothing: true }], said: { text: TASK + said, at: '2026-12-24T08:00:00Z' }, mtimeMs: 1_790_000_100_000, url: 'https://chat.synthetic.invalid/s/abc' },
  { id: 'future:1', name: '合成别家乙', harness: 'not-seen-before', machine: { name: '合成机器' }, state: 'pondering', said: { text: TASK + said }, url: 'javascript:alert(1)' },
];

/** 要动别的电脑上的窗口：得是属主本人那一份委托送来的，写明是他、是哪个浏览器。少一样的不收 */
const unowned = (body, by) => {
  if (!body.speaker || !his(by)) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
  if (!/^[\w-]{32,64}$/.test(body.browser?.id ?? '') || typeof body.browser.name !== 'string' || !body.browser.name || body.browser.name.length > 80) return [400, { ok: false, code: 'browser', error: 'synthetic refusal' }];
};
/** 别的电脑上开着的窗口（A2A-NET 0.8.32 起）。答什么由 node.window 定，不给就是打进去了 */
const typed = (node, body, by) => unowned(body, by) ?? node.window ?? [200, { ok: true, id: body.id, delivered: 'steered', request_id: body.request_id }];

/** 节点给得最满的一份清单：自己的、别处报来的各两百行，每行最后说的都是两千字 */
const long = '长'.repeat(2000);
const manyRows = () => Array.from({ length: 200 }, (_, i) => [
  { id: `session-${String(i).padStart(8, '0')}`, name: `合成席位${i}`, harness: 'dsh', state: 'idle', can: ['read', 'say', 'stop'], said: { text: long, at: 1_790_000_000_000 } },
  { id: `claude-code:${i}`, name: `合成别家${i}`, harness: 'claude-code', state: 'idle', machine: { id: 'm-1', name: '合成机器', ...(i % 3 ? { seenAt: 1_790_000_000_000 } : {}) }, ...(i % 3 < 2 ? { can: ['read'] } : {}), said: { text: long, at: 1_790_000_000_000 } },
]).flat();

/** 收到一句话，照它的写法答 */
const prompted = async ({ node, body, by }) => {
  await node.during?.();
  if (node.wakeMs) await sleep(node.wakeMs);
  if (node.asleep) return [409, { ok: false, ...node.asleep }];
  if (!body.id.startsWith('session-')) return typed(node, body, by);
  if (body.speaker) {
    if (node.revoked === true || node.revoked === by) return [403, { ok: false, code: 'owner-delegate', error: 'revoked ' + node.tokens[by] }];
    if (!his(by)) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    if (body.time_zone === 'Mars/Base') return [400, { ok: false, code: 'time-zone', error: 'time_zone must be UTC or an IANA name' }];
    if (node.breaks) return [500, { ok: false, code: 'deliver-failed', error: '合成没送到 ' + node.tokens[1] }];
    const told = { ok: true, speaker: body.speaker, ...node.mumbles };
    if (body.text.startsWith('/goal')) return [200, { ...told, delivered: 'command', result: node.goal }];
    if (body.mode === 'trigger') return node.busy ? [409, { ok: false, code: 'busy', error: 'trigger requires an idle session' }] : [200, { ...told, delivered: 'steered', woken: true }];
    return [200, { ...told, delivered: body.mode === 'steer' ? 'steered' : 'queued' }];
  }
  if (his(by)) return [403, { ok: false, code: 'owner-delegate-scope', error: 'synthetic refusal' }];
  if (body.mode === 'trigger') return node.busy ? [409, { ok: false, code: 'busy', error: 'trigger requires an idle session' }] : [200, { delivered: 'steered', woken: true }];
  return [200, { delivered: body.mode === 'steer' ? 'steered' : 'queued' }];
};
/** 从网页上开会话（A2A-NET 0.8.34、0.8.35）。能开在哪由 node.opening 给，不给就像旧版那样没有这个地址（给个数字，就照那个状态答）。规矩照真的节点：只收属主本人那一份委托，一个编号开一个，工作区、文件夹、关掉的会话都要在给出的里面 */
const opens = async ({ node, body, by }) => {
  await node.during?.();
  const no = (status, code, more) => [status, { ok: false, code, error: 'synthetic refusal ' + node.tokens[1], ...more }];
  if (typeof node.opening !== 'object') return (res) => { res.writeHead(node.opening ?? 404); res.end(); };
  if (node.refuses) return no(...node.refuses);
  if (by !== 1) return no(403, 'owner-voice-required');
  if (!body) return [200, { ok: true, ...node.opening, secret: node.tokens[1] }];
  const { harness, workspace, preset, machine, home, folder, session: closed, asks_first, speaker, request_id, browser } = body;
  if (speaker?.kind !== 'owner') return no(403, 'owner-voice-required');
  const key = JSON.stringify([harness, workspace, preset, machine, home, folder, closed, asks_first]), was = node.opened.get(request_id);
  if (was) return was.key === key ? [200, { ...was.told, replayed: true }] : no(409, 'request-id-conflict');
  const there = node.opening.machines?.find((m) => m.machine.id === machine && m.home === home), n = node.opened.size;
  if (harness === 'dsh' ? !node.opening.here?.workspaces.some((w) => w.id === workspace) : !there) return harness === 'dsh' ? no(400, 'workspace') : no(404, 'unknown-machine');
  if (harness !== 'dsh' && !/^[\w-]{32,64}$/.test(browser?.id ?? '')) return no(400, 'browser');
  if (closed ? !there.closed?.some((c) => c.id === closed) : harness !== 'dsh' && !there.folders.includes(folder)) return closed ? no(404, 'unknown-session') : no(400, 'folder');
  const told = { ok: true, request_id, ...(harness === 'dsh' ? { id: `session-0000000${n}-0000-4000-8000-000000000000`, workspace } : { id: closed ?? `${harness}:synthetic-${n}`, machine: there.machine, folder, asksFirst: asks_first, speaker }), ...node.made };
  node.opened.set(request_id, { key, told });
  if (node.loses) node.server.closeAllConnections();
  return [200, told];
};
/** 别的电脑上的窗口用哪个模型（A2A-NET 0.8.49 起）：认他本人的话那一份。答什么由 node.picks 定，不给就像 0.8.48 那样：他本人的话那一份，这个地址不在范围里；亲手办的那一份进得来，那台却认不得这个会话 */
const picked = ({ node, body, by }) => {
  const no = (status, code) => [status, { ok: false, code, error: 'synthetic refusal ' + node.tokens[by] }];
  if (node.revoked === true || node.revoked === by) return no(403, 'owner-delegate');
  if (!node.picks) return by === 2 ? no(404, 'unknown-session') : no(403, 'owner-delegate-scope');
  if (!his(by)) return no(403, 'owner-delegate-scope');
  const refused = body && unowned(body, by); if (refused) return refused;
  if (Array.isArray(node.picks)) return node.picks;
  const { made, ...seen } = node.picks;
  return [200, { ok: true, secret: node.tokens[by], ...(body ? { id: body.id, request_id: body.request_id, was: seen.current, current: { provider: body.provider, model: body.model, name: 'Fable 9.0', ...(body.effort ? { effort: body.effort } : {}) }, ...made } : seen) }];
};
/** 一个会话用哪个模型（A2A-NET 0.8.30）：它自己的 DSH 会话，看和换都要 session.model。答什么由 node.models 定；给个数字，就像旧版那样没有这个地址 */
const chosen = async ({ node, body, by, query }) => {
  await node.during?.();
  if (!(body?.id ?? query.id).startsWith('session-')) return picked({ node, body, by });
  if (typeof node.models === 'number') return (res) => { res.writeHead(node.models); res.end(); };
  if (node.revoked === by || by !== 2) return [403, { ok: false, code: node.revoked === by ? 'owner-delegate' : 'owner-delegate-scope', error: 'synthetic refusal ' + node.tokens[2] }];
  if (Array.isArray(node.models)) return node.models;
  return [200, { ok: true, secret: node.tokens[2], ...(body ? { id: body.id, was: { provider: 'yard', model: 'small' }, current: { provider: body.provider, model: body.model, ...(body.effort ? { effort: body.effort } : {}) } } : node.models) }];
};
/** 原地重置（A2A-NET 0.8.30）：看和做都要 session.reset。答什么由 node.resets 定；给个数字，就像旧版那样没有这个地址 */
const reset = async ({ node, body, by }) => {
  await node.during?.();
  if (typeof node.resets === 'number') return (res) => { res.writeHead(node.resets); res.end(); };
  if (node.revoked === by || by !== 2) return [403, { ok: false, code: node.revoked === by ? 'owner-delegate' : 'owner-delegate-scope', error: 'synthetic refusal ' + node.tokens[2] }];
  if (Array.isArray(node.resets)) return node.resets;
  return body ? [202, { ok: true, id: body.id, operation: 'op-synthetic-1', secret: node.tokens[2] }] : [200, { ok: true, secret: node.tokens[2], ...node.resets }];
};
/** 那台设了哪些定时（A2A-NET 0.8.37）：带着属主本人的话的委托才给看。答什么由 node.timers 定：几条，或者写成 [状态码, 答复]；不给就像旧版那样不认得这个地址：带着委托来问的，答不在这份委托的范围里 */
const timed = ({ node, by }) => {
  if (!node.timers) return [403, { ok: false, status: 403, code: 'owner-delegate-scope', error: 'not in the scope of this delegate' }];
  if (!his(by)) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
  return typeof node.timers[0] === 'number' ? node.timers : [200, { ok: true, now: new Date().toISOString(), total: node.timers.length, schedules: node.timers, secret: node.tokens[by] }];
};
/** 批它动手前问的那一步，或者答它问的几题。答什么由 node.took 定，不给就是收下了。它自己的 DSH 会话不用报是哪个浏览器 */
const answered = ({ node, body, by }) => {
  if (by !== 1 || body.speaker?.kind !== 'owner') return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
  if (!body.id.startsWith('session-') && !/^[\w-]{32,64}$/.test(body.browser?.id ?? '')) return [400, { ok: false, code: 'browser', error: 'synthetic refusal' }];
  return node.took ?? [200, { ok: true, id: body.id, key: body.key, option: body.option, taken: true, speaker: body.speaker, request_id: body.request_id }];
};
/** 会话改名：只认属主本人委托（voice 或 hands）；别的电脑上的要带浏览器，同 request_id 幂等 */
const renamed = async ({ node, body, by }) => {
  await node.during?.();
  if (typeof node.renaming === 'number') return (res) => { res.writeHead(node.renaming); res.end(); };
  if (node.revoked === true || node.revoked === by) return [403, { ok: false, code: 'owner-delegate', error: 'revoked ' + node.tokens[by] }];
  if (!his(by) || body.speaker?.kind !== 'owner') return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
  if (!body.id.startsWith('session-') && (!/^[\w-]{32,64}$/.test(body.browser?.id ?? '') || typeof body.browser?.name !== 'string' || !body.browser.name)) {
    return [400, { ok: false, code: 'browser', error: 'synthetic refusal' }];
  }
  const key = JSON.stringify([by, body.id, body.name]);
  const was = node.renamedIds?.get(body.request_id);
  if (was) return was.key === key ? [200, { ...was.told, replayed: true }] : [409, { ok: false, code: 'request-id-conflict', error: 'synthetic refusal' }];
  if (Array.isArray(node.renaming)) return node.renaming;
  const stored = node.renameTruncate ? body.name.slice(0, node.renameTruncate) : body.name;
  const shows = body.id.startsWith('codex:') ? 'reopen' : 'now';
  const told = { ok: true, id: body.id, name: stored, shows, request_id: body.request_id };
  node.renamedCount = (node.renamedCount ?? 0) + 1;
  node.renamedIds?.set(body.request_id, { key, told });
  return [200, told];
};
/** 假节点怎么答清单、读、说、停。新的那种（A2A-NET 0.8.29）另给一份「属主本人的话」的委托，带着 speaker 的只收那一份送来的，照它的写法拒绝和执行 /goal。during：答之前插一段（等节点期间收回属主、停用节点）；busy：正忙；bad：清单不成样子；list、outside、clicks：清单上就这几行、没入网的这几个、等他点「允许」的这几个；page：读到的一页；deep：记录里就这几件，照真的节点那样一段段给；ids：记得住编号，loses：收下了、答复丢在半路；halts：停一轮怎么答，不给就是停下了；old：0.8.28 以前的，不认 format */
const fakeNode = (name, old = false) => Object.assign(fakeDshNode(name, old ? scope : [scope, VOICE, HANDS, FILES], {
  '/__dsh_a2a/user/sessions': async ({ node }) => {
    await node.during?.();
    return [200, { ok: true, count: 0, truncated: node.truncated === true, sessions: node.bad ? '不是清单' : node.many ? manyRows() : node.list ?? rows(), ...(node.outside === undefined ? {} : { outside: node.outside }), ...(node.clicks === undefined ? {} : { clicks: node.clicks }), machine: { id: 'node-' + name, name: '合成节点' + name }, secret: node.token }];
  },
  '/__dsh_a2a/user/session': async ({ node, query }) => {
    await node.during?.();
    if (node.wakeMs) await sleep(node.wakeMs);
    if (node.refusal) return [node.refusal[0], { ok: false, code: node.refusal[1], error: 'synthetic refusal' }];
    if (!old) return [200, { ok: true, id: query.id, format: query.format, ...(node.deep ? piecesOf(node.deep, query) : node.page), secret: node.token }];
    const as = (text) => (query.lines === 'keep' ? text : text.replace(/\s+/g, ' '));
    const entries = node.entries ?? [{ i: 5, role: 'user', text: as(twoLines(asked)), time: 1_790_000_000_000 }, { i: 6, role: 'assistant', text: as(twoLines(said)), time: 1_790_000_000_000 }], from = entries[0].i ?? 5;
    return [200, { total: from + 2, from, to: from + 2, stale: false, entries, secret: node.token }];
  },
  '/__dsh_a2a/user/session/prompt': async (asks) => {
    // 真的节点十分钟里记得住编号：同一个编号、同样的话和送法，答复照旧、写明是重来的；换了哪一样都不收
    const { node, body, by } = asks, key = JSON.stringify([by, body.id, body.mode, body.text]), was = node.ids?.get(body.request_id);
    if (was) return was.key === key ? [200, { ...was.told, replayed: true }] : [409, { ok: false, code: 'request-id-conflict', error: 'synthetic refusal' }];
    const [status, told] = await prompted(asks);
    if (status === 200) node.ids?.set(body.request_id, { key, told });
    if (status === 200 && node.loses) node.server.closeAllConnections();
    return [status, told];
  },
  '/__dsh_a2a/user/session/stop': async ({ node }) => {
    if (node.wakeMs) await sleep(node.wakeMs);
    return node.halts ?? [200, { stopped: true }];
  },
  '/__dsh_a2a/user/session/open': opens,
  '/__dsh_a2a/user/session/answer': answered,
  '/__dsh_a2a/user/session/model': chosen,
  '/__dsh_a2a/user/session/reset': reset,
  '/__dsh_a2a/user/schedules': timed,
  '/__dsh_a2a/user/session/rename': renamed,
}), { models: undefined, picks: undefined, resets: undefined, timers: undefined, renaming: undefined, renameTruncate: 0, renamedCount: 0, renamedIds: new Map(), opening: undefined, opened: new Map(), made: undefined, refuses: undefined, took: undefined, busy: false, wakeMs: 0, window: undefined, halts: undefined, during: undefined, bad: false, many: false, list: undefined, outside: undefined, clicks: undefined, page: PAGE, refusal: undefined, entries: undefined, asleep: undefined, revoked: false, breaks: false, mumbles: undefined, goal: { kind: 'success', text: 'Goal resumed\nStatus: active' } });
const one = fakeNode('one'), two = fakeNode('two', true);
const heard = () => one.requests.length + two.requests.length + one.cards + two.cards;

let count = 0;
async function check(name, test) {
  try { await test(); }
  catch (err) {
    // 变异测试只把明确的断言失败算作抓到变体。实例没起来或请求超时仍按没跑成处理。
    if (err instanceof assert.AssertionError) console.log('  ✗ ' + name);
    throw err;
  }
  count++;
  console.log('  ✓ ' + name);
}
const local = (n) => 'http://127.0.0.1:' + n.server.address().port;
const { start, close } = nodeMarket('node-sessions-test', () => [['peer_01', local(one), 'active', one], ['peer_02', local(two), 'active', two], ['peer_03', DEAD, 'active', one], ['peer_04', 'http://127.0.0.1:10', 'disabled', one]]);

const LIST = '/api/node-sessions', MSG = '/api/node-sessions/messages';
const at = (node, id = session, extra = '') => `${MSG}?node=${node}&session=${encodeURIComponent(id)}${extra}`;
const say = (action = 'queue', over = {}) => ({ node: 'peer_01', session, action, text: asked, request_id: 'fixture-' + action, ...over });
/** 这组请求的四种样子：节点清单、一个节点的会话、读、说 */
const everything = (srv, opts) => Promise.all([
  srv.call('GET', LIST, opts), srv.call('GET', LIST + '?node=peer_01', opts), srv.call('GET', at('peer_01'), opts), srv.call('POST', MSG, { ...opts, body: say() }),
]);

try {
  for (const n of [one, two]) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry((i) => start('on-' + i, 'on', { WM_SESSION_MODEL_PROVIDERS: 'yard, field' }));
  const owner = { viewer: OWNER };
  const { cli } = srv;

  await check('没登录、只有管理口令、本机命令行：401，节点一条请求都没收到', async () => {
    const before = heard();
    const anonymous = await everything(srv, {});
    // 说话那条先撞写请求总门（要管理员），别的由路由认人
    assert.deepEqual(anonymous.map((r) => r.status), [401, 401, 401, 403]);
    for (const r of await everything(srv, { headers: { 'x-admin-token': ADMIN } })) { assert.equal(r.status, 401); assert.equal(r.json.error, 'node_session_login_required'); }
    for (const r of [await cli('GET', LIST), await cli('GET', LIST + '?node=peer_01'), await cli('GET', at('peer_01')), await cli('POST', MSG, say())]) assert.equal(r.status, 401);
    assert.equal(heard(), before);
  });
  await check('登录了但不是属主（普通人、系统管理员、带着管理口令的普通人）：403，节点一条请求都没收到', async () => {
    const draft = await cli('POST', '/api/grants', { principal: 'user:beta', role: 'admin', scope: '*', reason: '合成：系统管理员' });
    await cli('POST', `/api/grants/${draft.json.grant.id}/submit`);
    assert.equal((await cli('POST', `/api/grants/${draft.json.grant.id}/approve`)).status, 200);
    const before = heard();
    for (const opts of [{ viewer: SESSIONS.alpha }, { viewer: SESSIONS.beta }, { viewer: SESSIONS.alpha, headers: { 'x-admin-token': ADMIN } }]) {
      const got = await everything(srv, opts);
      assert.deepEqual(got.map((r) => r.status), [403, 403, 403, 403]);
      for (const r of got.slice(0, 3)) assert.equal(r.json.code, 'node_session_owner_required');
      for (const r of got) assert(!r.text.includes('peer_') && !r.text.includes('127.0.0.1'), '不说有哪些节点');
    }
    assert.equal(heard(), before);
  });
  await check('属主从别的网站发来：403，节点一条请求都没收到', async () => {
    const before = heard();
    for (const headers of [{ origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' }, { origin: 'https://cross-site.invalid', 'sec-fetch-site': null }, { origin: null, 'sec-fetch-site': 'cross-site' }]) {
      assert.deepEqual((await everything(srv, { viewer: OWNER, headers })).map((r) => r.status), [403, 403, 403, 403]);
    }
    assert.equal(heard(), before);
  });

  await check('还没配对的节点：清单上写明，读和说都 503，名片以外的请求一条都没发', async () => {
    const listed = await srv.call('GET', LIST, owner);
    assert.equal(listed.status, 200);
    assert.equal(listed.cache, 'private, no-store');
    assert.deepEqual(listed.json.nodes.map((n) => [n.id, n.paired]).sort(), [['peer_01', false], ['peer_02', false], ['peer_03', false]], '停用的不列');
    assert.deepEqual(listed.json.nodes.find((n) => n.id === 'peer_03'), { id: 'peer_03', address: '127.0.0.1:9', url: 'http://127.0.0.1:9', voice: false, hands: false, files: false, deputy: false, paired: false });
    const before = one.requests.length;
    for (const r of (await everything(srv, owner)).slice(1)) { assert.equal(r.status, 503); assert.equal(r.json.code, 'node_session_vault_unavailable'); }
    assert.equal(one.requests.length, before);
  });
  await check('和席位会话共用一份配对：在那边配过，这边就接通了', async () => {
    for (const id of ['peer_01', 'peer_02']) {
      const started = await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'start', peer_id: id } });
      assert.equal(started.status, 200, started.text);
      assert.equal((await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'poll', handle: started.json.handle } })).json.state, 'approved');
    }
    assert.deepEqual((await srv.call('GET', LIST, owner)).json.nodes.map((n) => [n.id, n.paired]).sort(), [['peer_01', true], ['peer_02', true], ['peer_03', false]]);
  });

  await check('清单：在干活、空着、别家的都照实列，能翻看、能说、能停照节点写的，没写的只有它自己的能；归档的、认不出编号的不列；委托不外带；打得开的，它写在最前面的「当前任务」不算最后那一句，打不开的留全', async () => {
    const got = await srv.call('GET', LIST + '?node=peer_01', owner);
    assert.equal(got.status, 200);
    assert(!got.text.includes(one.token));
    assert.deepEqual(got.json.machine, { id: 'node-one', name: '合成节点one' });
    assert.deepEqual(got.json.sessions, [
      { id: session, name: '合成席位甲', harness: 'dsh', state: 'working', here: true, can: ['read', 'say', 'stop'], queued: 2, at: 1_790_000_000_000 },
      { id: asleep, name: '合成席位乙', harness: 'dsh', state: 'idle', here: true, can: ['read', 'say', 'stop'] },
      { id: named, name: '合成席位丙', harness: 'dsh', state: 'idle', here: true, can: ['read', 'say'], said: { text: said, at: 1_790_000_050_000 }, at: 1_790_000_060_000 },
      { id: other, name: '合成别家甲', harness: 'claude-code', state: 'stopped', here: false, can: ['read'], why: 'limit', machine: { id: 'm-1', name: '合成机器', seen_at: Date.parse('2026-12-24T08:00:00Z') },
        waiting: [{ what: '合成要拍板的事', by: '2026-12-26', since: Date.parse('2026-12-24T06:34:00Z') }], said: { text: said, at: Date.parse('2026-12-24T08:00:00Z') }, at: 1_790_000_100_000, url: 'https://chat.synthetic.invalid/s/abc' },
      { id: 'future:1', name: '合成别家乙', harness: 'not-seen-before', state: 'pondering', here: false, can: [], machine: { name: '合成机器' }, said: { text: TASK + said } },
    ]);
  });
  await check('清单写明那台的网页能不能直接打开某个会话：名片上的版本到了 0.8.30 才写，更早的、试用版、没写版本、写得不成样子的都不写，写成别的东西也不会读不出清单', async () => {
    const direct = async (version) => { one.version = version; const got = await srv.call('GET', LIST + '?node=peer_01', owner); assert.equal(got.status, 200, got.text); return got.json.direct; };
    const told = {};
    for (const v of ['0.8.30', '0.8.31', '0.9.0', '1.0.0', '0.8.29', '0.7.99', '0.8.30-rc.1', '0.8.30-rc', '0.8', '30', 'x.y.z', '0.8.30.1', '', 31, ['0.8.31'], { major: 1 }]) told[JSON.stringify(v)] = await direct(v);
    assert.deepEqual(Object.keys(told).filter((v) => told[v] === true), ['"0.8.30"', '"0.8.31"', '"0.9.0"', '"1.0.0"']);
    assert(Object.values(told).every((v) => v === true || v === undefined) && Object.keys(told).length === 16, JSON.stringify(told)); one.version = undefined;
  });
  const GOAL = { id: 'goal-合成', objective: '合成目标原文-不该交出去', state: 'stopped', why: 'blocked', rounds: 3, maxRounds: 9 }, TOLD = { id: 'goal-合成', state: 'stopped', why: 'blocked', rounds: 3, maxRounds: 9 };
  const row = (n, more) => ({ id: `session-${String(n).padStart(8, '0')}`, name: '合成席位' + n, harness: 'dsh', state: 'idle', can: ['read', 'say'], ...more });
  const list = async (more) => {
    Object.assign(one, more);
    try { const got = await srv.call('GET', LIST + '?node=peer_01', owner); assert.equal(got.status, 200, got.text); assert(!got.text.includes('不该交出去'), got.text); return got.json; }
    finally { one.version = one.list = one.outside = undefined; }
  };
  await check('清单写明目标走到哪：在转还是停着、为什么停、转了几轮，是哪一个（编号）；立的是什么不交出去；到了 0.8.31 的那台没写就是没有目标，更早的没写是说不出来；写得不成样子的不要，别家的不写', async () => {
    const odd = ['在转', null, 7, {}, { ...GOAL, state: '没见过' }, { ...GOAL, rounds: '3' }, { ...GOAL, maxRounds: undefined }, { ...GOAL, rounds: -1 }, { ...GOAL, rounds: 1.5 }];
    const told = async (version) => (await list({ version, list: [row(1, { goal: GOAL }), row(2, { goal: { state: 'active', rounds: 0, maxRounds: 1 } }), row(3, { goal: { ...GOAL, why: undefined } }), row(4), ...odd.map((goal, i) => row(10 + i, { goal })),
      { id: other, name: '合成别家甲', harness: 'claude-code', state: 'idle', goal: GOAL }] })).sessions.map((s) => ('goal' in s ? s.goal : '没写'));
    const three = [TOLD, { state: 'active', rounds: 0, maxRounds: 1 }, { id: 'goal-合成', state: 'stopped', rounds: 3, maxRounds: 9 }], rest = (none) => [...three, none, ...odd.map(() => none), '没写'];
    for (const version of ['0.8.31', '0.9.0']) assert.deepEqual(await told(version), rest(null), version);
    for (const version of ['0.8.30', '0.8.31-rc.1', undefined]) assert.deepEqual(await told(version), rest('没写'), String(version));
    const { sessions } = await list({ version: '0.8.31', list: ['长'.repeat(200), 7, ' ', { a: 1 }].map((id, i) => row(1 + i, { goal: { ...GOAL, id } })) });
    assert.deepEqual(sessions.map((s) => s.goal.id), ['长'.repeat(100) + '…', undefined, undefined, undefined], '编号太长的截短，不是字的不要');
  });
  await check('清单写明上一轮是怎么断的：只给代号，宿主的原话不交出去；写得不成样子的不要，别家的不写', async () => {
    const failed = (code) => ({ state: 'stopped', why: 'error', failed: { code, at: 1_790_000_000_000, after: 7, message: '宿主的原话-不该交出去' } });
    const { sessions } = await list({ list: [row(1, failed('QUOTA')), row(2, failed('长'.repeat(200))), row(3, failed(7)), row(4, failed(' ')), row(5, { failed: 'QUOTA' }), row(6, { failed: null }), row(7), { id: other, name: '合成别家甲', harness: 'claude-code', ...failed('QUOTA') }] });
    assert.deepEqual(sessions.map((s) => s.failed), ['QUOTA', '长'.repeat(64) + '…', ...Array(6).fill(undefined)]);
  });
  await check('清单写明额度几时恢复：停在额度上的才带，别的原因、写得不成样子的不要；哪一家的都一样', async () => {
    const T = 1_790_000_000_000, limit = (until) => ({ state: 'stopped', why: 'limit', until }), away = (id, harness, more) => ({ id, name: '合成别家甲', harness, can: ['read'], machine: { id: 'm-1', name: '合成机器', seenAt: '2026-12-24T08:00:00Z' }, ...more });
    const { sessions } = await list({ list: [away('claude-code:1', 'claude-code', limit(T)), away('antigravity:2', 'antigravity', limit(new Date(T).toISOString())), row(3, limit(T)), away('claude-code:4', 'claude-code', { ...limit(T), why: 'error' }), row(5, { until: T }),
      ...[undefined, null, 0, -1, '晚点', [T], { at: T }, 9e15].map((until, i) => row(10 + i, limit(until)))] });
    assert.deepEqual(sessions.map((s) => s.until), [T, T, T, ...Array(10).fill(undefined)]); assert.equal(sessions.length, 13);
  });
  await check('清单写明窗口里的框几时弹出来的：别的电脑报来的才带，它停着、还在干活的都一样；写得不成样子的、节点自己的会话写的不要', async () => {
    const T = 1_790_000_000_000, away = (n, more) => ({ id: 'claude-code:' + n, name: '合成别家' + n, harness: 'claude-code', can: ['read', 'say'], machine: { id: 'm-1', name: '合成机器', seenAt: '2026-12-24T08:00:00Z' }, state: 'working', ...more });
    const { sessions } = await list({ list: [away(1, { dialogSince: T }), away(2, { dialogSince: new Date(T).toISOString(), state: 'stopped', why: 'dialog' }), row(3, { dialogSince: T }), away(4),
      ...[null, 0, -1, '刚才', [T], { at: T }, true, 9e15].map((dialogSince, i) => away(10 + i, { dialogSince }))] });
    assert.deepEqual(sessions.map((s) => s.dialog_since), [T, T, ...Array(10).fill(undefined)]); assert.equal(sessions.length, 12);
  });
  await check('清单写明窗口几时关的：没开着（mute 是 exited）的才带，那台后来没消息了也带；还能撤回的照写；开着的、停了代打的、写得不成样子的不要', async () => {
    const T = 1_790_000_000_000, shut = (n, more) => ({ id: 'claude-code:' + n, name: '合成别家' + n, harness: 'claude-code', can: ['read'], machine: { id: 'm-1', name: '合成机器', seenAt: '2026-12-24T08:00:00Z' }, state: 'stopped', why: 'exited', mute: 'exited', closedAt: T, ...more });
    const { sessions } = await list({ list: [shut(1), shut(2, { closedAt: new Date(T).toISOString(), can: ['read', 'files', 'recall'] }), shut(3, { state: 'lost', why: undefined }), shut(4, { closedAt: undefined }), shut(5, { state: 'idle', why: undefined, mute: undefined, can: ['read', 'say'] }), shut(6, { mute: 'off' }), shut(7, { mute: undefined }), row(8, { closedAt: T }),
      ...[null, 0, -1, '刚才', [T], { at: T }, true, 9e15].map((closedAt, i) => shut(10 + i, { closedAt }))] });
    assert.deepEqual(sessions.map((s) => s.closed_at), [T, T, T, ...Array(13).fill(undefined)]); assert.deepEqual([sessions.length, sessions[1].can, sessions[3].mute], [16, ['read', 'files', 'recall'], 'exited']);
  });
  await check('清单写明他的话卡在哪、从几时起该进去而没进去：别的电脑报来的五样才带；只是在忙的、认不出的、写得不成样子的、节点自己的会话写的不要，多带的字不交出去', async () => {
    const T = 1_790_000_000_000, held = (n, stuck) => ({ id: 'claude-code:' + n, name: '合成别家' + n, harness: 'claude-code', can: ['read', 'say', 'recall'], machine: { id: 'm-1', name: '合成机器', seenAt: '2026-12-24T08:00:00Z' }, state: 'idle', queued: 1, stuck });
    const five = ['draft', 'dialog', 'closed', 'off', 'access'], bad = [undefined, null, 'draft', [], { since: T }, { why: 'draft' }, { since: T, why: 'busy' }, { since: T, why: 'moon' }, { since: T, why: ['draft'] }, { since: 0, why: 'draft' }, { since: '刚才', why: 'draft' }, { since: { at: T }, why: 'draft' }];
    const { sessions } = await list({ list: [...five.map((why, i) => held(1 + i, { since: T, why })), held(6, { since: new Date(T).toISOString(), why: 'draft', text: '他说的那句-不该交出去' }), row(7, { stuck: { since: T, why: 'draft' } }), ...bad.map((stuck, i) => held(10 + i, stuck))] });
    assert.deepEqual(sessions.map((s) => s.stuck), [...five.map((why) => ({ since: T, why })), { since: T, why: 'draft' }, ...Array(1 + bad.length).fill(undefined)]); assert.equal(sessions.length, 7 + bad.length);
  });
  await check('没入网、目标没做完的：只给编号、名字、目标走到哪；认不出编号的、没说目标的不列，一个都没有就不写，最多五百个', async () => {
    const out = (n, more) => ({ id: `session-${String(n).padStart(8, '0')}`, name: '没入网' + n, state: 'idle', goal: GOAL, said: { text: '它说的话-不该交出去' }, ...more });
    const got = await list({ outside: { total: 9, goals: [out(1), out(2, { name: ' ' }), out(3, { goal: undefined }), out(4, { goal: { ...GOAL, rounds: 'x' } }), out(5, { id: 'claude-code:1' }), out(6, { id: 'session-1/../../x' }), null, '没入网'] } });
    assert.deepEqual(got.outside, [{ id: 'session-00000001', name: '没入网1', goal: TOLD }, { id: 'session-00000002', name: 'session-00000002', goal: TOLD }]);
    assert.equal(got.sessions.length, 5, '不混进会话里');
    for (const outside of [undefined, null, [], 'x', { total: 3 }, { total: 1, goals: 'x' }, { total: 1, goals: [out(3, { goal: undefined })] }]) assert(!('outside' in await list({ outside })), JSON.stringify(outside));
    assert.equal((await list({ outside: { total: 600, goals: Array.from({ length: 600 }, (_, i) => out(i)) } })).outside.length, 500);
  });
  await check('读一页：说的话、想的、调的工具、结果一件一条，只留认得的；代办人写的是属主', async () => {
    const got = await srv.call('GET', at('peer_01', session, '&before=8000000000000&limit=30&chars=500'), owner);
    assert.deepEqual(got.json, SHOWN);
    assert.equal(got.cache, 'private, no-store');
    const sent = one.requests.at(-1);
    assert.deepEqual(sent.query, { id: session, before: '8000000000000', limit: '30', chars: '500', format: 'events', lines: 'keep' });
    assert.equal(JSON.parse(sent.headers['x-dsh-on-behalf-of']).id, 'user:root-admin');
  });
  await check('它用「交付」交出来的文件：属主的会话页拿得到路径和那句说明，路径照它写的原样；写得不成样子的去掉，一个不剩的就没有这一件，那一页照给；只要两边说的话的不给', async () => {
    const gives = (seq, files, more) => ({ type: 'deliverables/presented', seq, time: 1_790_000_002_000, data: { files, note: '不认识的字段' }, ...more }), [ask, answer, , result] = PAGE.events;
    const read = async (extra = '') => (await srv.call('GET', at('peer_01', session, extra), owner)).json, wide = (n) => '/合成/' + '长'.repeat(n - 4);
    one.page = { events: [ask, answer,
      gives(1600, [{ path: '/合成/巡检/报告.md', description: ' 合成的一份报告 ', bytes: 7 }, { path: 'D:\\合成\\巡检\\图 (1).png' }, { path: ' ~/说明.txt', description: 7 }, { path: wide(4096), description: '　' }]),
      gives(1700, [{ path: ' ' }, { path: 7 }, { path: '/合成/\n.md' }, { path: '/合成/\u0000.md' }, { path: wide(4097) }, null, '报告.md', { description: '没写路径' }, { path: '/合成/最后.md' }]),
      ...[[], [{ path: '' }], '报告.md', { path: '报告.md' }, undefined].map((files, i) => gives(1800 + i, files)), { type: 'deliverables/presented', seq: 1810 }, { type: 'deliverables/presented', seq: 1811, data: '报告.md' },
      gives(1900, Array.from({ length: 130 }, (_, i) => ({ path: `/合成/${i}.md`, description: '长'.repeat(900) })), { time: 'x' }), result] };
    const got = await read(), handed = got.events.filter((e) => e.type === 'deliverables/presented');
    assert.deepEqual(got.events.map((e) => e.seq), [700, 1500, 1600, 1700, 1900, 4_000_000_000]);
    assert.deepEqual(handed.slice(0, 2), [
      { type: 'deliverables/presented', seq: 1600, time: 1_790_000_002_000, content: [], files: [{ path: '/合成/巡检/报告.md', description: '合成的一份报告' }, { path: 'D:\\合成\\巡检\\图 (1).png' }, { path: ' ~/说明.txt' }, { path: wide(4096) }] },
      { type: 'deliverables/presented', seq: 1700, time: 1_790_000_002_000, content: [], files: [{ path: '/合成/最后.md' }] }]);
    assert.deepEqual([handed[2].files.length, handed[2].files[99], 'time' in handed[2]], [100, { path: '/合成/99.md', description: '长'.repeat(500) }, false]);
    assert.deepEqual((await read('&steps=none')).events.map((e) => e.type), ['user/message', 'assistant/message']);
    one.page = { events: [answer, gives(1500, [{ path: '/合成/报告.md' }])] };
    assert.equal((await read()).code, 'seat_session_node_response', '位置不往后走的，和别的一样整页不要');
    one.page = PAGE;
  });
  await check('要多少字就最多给多少字；只要两边说的话：steps=none 原样转给节点，节点多给了也不交出去', async () => {
    const lengths = (got) => got.json.events.flatMap((e) => e.content.map((b) => [(b.text ?? b.arguments)?.length, b.cut]));
    assert.deepEqual(lengths(await srv.call('GET', at('peer_01', session, '&chars=10'), owner)), [[10, true], [undefined, undefined], [4, undefined], [10, true], [10, true], [10, true]]);
    const got = await srv.call('GET', at('peer_01', session, '&steps=none&chars=10'), owner);
    assert.deepEqual(one.requests.at(-1).query, { id: session, chars: '10', format: 'events', lines: 'keep', steps: 'none' });
    assert.deepEqual([got.json.events.map((e) => [e.type, e.content.map((b) => b.type)]), lengths(got), got.json.next], [[['user/message', ['text', 'image']], ['assistant/message', ['text']]], [[10, true], [undefined, undefined], [10, true]], 700]);
  });
  await check('只要两边说的话时，节点写着每句后面又做了几步：交给属主；写得不成样子的不要，那一页照给', async () => {
    const steps = async (...given) => {
      one.page = { ...PAGE, events: PAGE.events.slice(0, 2).map((e, i) => ({ ...e, steps: given[i] })) };
      const got = await srv.call('GET', at('peer_01', session, '&steps=none'), owner);
      return [got.status, ...got.json.events.map((e) => ('steps' in e ? e.steps : null))];
    };
    assert.deepEqual([await steps(undefined, 3), await steps(1, 0), await steps('3', -1), await steps(1.5, null)], [[200, null, 3], [200, 1, null], [200, null, null], [200, null, null]]);
    one.page = PAGE;
  });
  await check('还是旧版本的节点：两边说的话照样看得到，换行还在，还有更早的能接着翻；它的编号整段挪了，同一句话的位置不变', async () => {
    const [first, second] = [{ role: 'user', text: twoLines(asked), time: 1_790_000_000_000 }, { role: 'assistant', text: twoLines(said), time: 1_790_000_000_000 }];
    const shown = [{ type: 'user/message', seq: 1_790_000_000_000, time: first.time, content: [words(first.text)] }, { type: 'assistant/message', seq: 1_790_000_000_001, time: first.time, content: [words(second.text)] }];
    const read = async (more = '') => (await srv.call('GET', at('peer_02', session, more), owner)).json;
    assert.deepEqual(await read(), { ok: true, voice: false, next: 5, events: shown });
    two.entries = [{ i: 2, ...first }, { i: 3, ...second }];
    assert.deepEqual(await read('&before=4'), { ok: true, voice: false, next: 2, events: shown }, '翻更早的按它自己的编号要');
    assert.equal(two.requests.at(-1).query.before, '4');
    assert.equal((await read('&before=3')).code, 'seat_session_node_response', '给了比要的更新的');
    two.entries = [{ i: 0, ...first }, { i: 1, role: 'assistant', text: said }];
    assert.deepEqual(await read(), { ok: true, voice: false, events: [{ ...shown[0], seq: 0 }, { type: 'assistant/message', seq: 1, content: [words(said)] }] }, '有一句没写时刻：都用第几条；到头了就没有更早的');
    two.entries = undefined;
  });
  await check('别家 harness 的会话照样读得到；能不能对它说话由节点判', async () => {
    assert.deepEqual((await srv.call('GET', at('peer_01', other), owner)).json, SHOWN);
    assert.equal(one.requests.at(-1).query.id, other);
    assert.equal((await srv.call('POST', MSG, { ...owner, body: say('stop', { session: other }) })).status, 200);
    assert.equal(one.requests.at(-1).body.id, other);
  });
  await check('Codex 和 Pi Web 默认只读，缺少机器或越权的清单不会开通发送', async () => {
    for (const harness of ['codex', 'pi-web']) {
      const id = harness + ':019b67d2-1071-70a6-b254-0123456789ab';
      const chat = { id, harness, name: '合成对话', state: 'working', said: { text: '正在对照清单', at: 1_790_000_000_000 } };
      const { sessions: [shown] } = await list({ list: [{ ...chat, can: ['say', 'stop', 'read'] }] });
      assert.deepEqual([shown.id, shown.harness, shown.state, shown.said, shown.can], [id, harness, chat.state, chat.said, ['read']]);
      assert.deepEqual((await list({ list: [chat] })).sessions[0].can, [], '没有详情能力时不补上');
      assert.deepEqual((await srv.call('GET', at('peer_01', id), owner)).json, SHOWN);
      assert.equal(one.requests.at(-1).query.id, id);
      const before = heard();
      for (const action of ['queue', 'steer']) {
        const got = await srv.call('POST', MSG, { ...owner, body: say(action, { session: id }) });
        assert.deepEqual([got.status, got.json.code], [403, 'node_session_read_only']);
      }
      assert.equal(heard(), before, '说的话不应到达节点');
    }
  });
  await check('能看它写的文件：哪一家的都照那一行写着的放行；没写的、没写 can 的旧节点都不算能；两台电脑报了同一个编号的不放', async () => {
    const far = (harness, can, more) => ({ id: harness + ':019b67d2-1071-70a6-b254-0123456789ab', name: '合成会话', harness, state: 'idle', machine: { id: 'm-1', name: '合成机器', seenAt: 1_790_000_000_000 }, can, ...more });
    const { sessions } = await list({ list: [row(1, { can: ['files', 'read', 'say'] }), row(2), row(3, { can: undefined }), row(4, { can: 'files' }),
      ...['claude-code', 'antigravity', 'codex', 'pi-web', 'not-seen-before'].map((harness) => far(harness, ['read', 'files'])),
      far('claude-code', undefined, { id: 'claude-code:1' }), far('claude-code', ['read', 'files'], { id: 'claude-code:2', ambiguous: true })] });
    const all = ['read', 'say', 'stop'];
    assert.deepEqual(sessions.map((s) => s.can), [['read', 'say', 'files'], ['read', 'say'], all, all, ...Array(5).fill(['read', 'files']), [], []]);
  });
  await check('一个节点收到同号外部会话，保留各自摘要，无法指定机器时不取正文', async () => {
    const chat = (machine) => ({ id: 'codex:same', name: machine, can: ['read', 'say'], machine: { id: machine, seenAt: 1e99 },
      said: { text: machine.repeat(400), at: 1e99 } });
    const { sessions } = await list({ list: [chat('甲'), chat('乙'), { ...chat('丙'), id: 'pi-web:same' }] });
    assert.deepEqual(sessions.map((s) => [s.harness, s.can, s.ambiguous, s.said.text, s.machine.seen_at, s.said.at]), [
      ['codex', [], true, '甲'.repeat(400), undefined, undefined], ['codex', [], true, '乙'.repeat(400), undefined, undefined],
      ['pi-web', ['read'], undefined, '丙'.repeat(400), undefined, undefined],
    ]);
  });
  await check('一页有一处对不上就整页不要：502，一个字都不交出去', async () => {
    const [ask, answer, , result] = PAGE.events, message = (more) => ({ ...answer, data: { message: { ...answer.data.message, ...more } } });
    const bad = {
      '不是清单': { events: '不是清单' }, '一样都没有': { events: undefined }, '有一条不成样子': { events: [ask, null] },
      '位置倒着走': { events: [answer, ask] }, '两件事一个位置': { events: [ask, { ...answer, seq: 700 }] }, '位置不是整数': { events: [{ ...ask, seq: 1.5 }] }, '位置是负的': { events: [{ ...ask, seq: -1 }] }, '位置大得算不准': { events: [{ ...ask, seq: 2 ** 43 }] },
      '超过一百件': { events: Array.from({ length: 101 }, (_, seq) => ({ ...ask, seq })) },
      '正文不是清单': { events: [message({ content: said })] }, '正文里夹着空的': { events: [message({ content: [null] })] }, '一段话不是字': { events: [message({ content: [words(7)] })] },
      '一件事里五百多块': { events: [message({ content: Array.from({ length: 501 }, () => words('多')) })] },
      '调用没写是哪一个': { events: [message({ content: [{ type: 'tool-call', name: 'bash', arguments: '{}' }] })] }, '调用没写叫什么': { events: [message({ content: [{ type: 'tool-call', id: 'x', arguments: '{}' }] })] },
      '结果没写是哪个调用的': { events: [{ ...result, data: { message: { role: 'tool', content: [] } } }] },
      '往前翻反而更新': { next: 701 }, '往前翻的位置不成样子': { next: 'x' }, '空的一页还要翻同一处': { events: [], next: 900 },
    };
    for (const [name, page] of Object.entries(bad)) {
      one.page = { ...PAGE, ...page };
      const got = await srv.call('GET', at('peer_01', session, '&before=900'.repeat(name.startsWith('空的') ? 1 : 0)), owner);
      assert.deepEqual([got.status, got.json.code, 'events' in got.json], [502, 'seat_session_node_response', false], name);
    }
    one.page = PAGE;
    assert.equal((await srv.call('GET', at('peer_01', session, '&before=4000000000'), owner)).status, 502, '给了比要的更新的');
    one.page = { events: [], next: 899 };
    assert.deepEqual((await srv.call('GET', at('peer_01', session, '&before=900'), owner)).json, { ok: true, voice: false, events: [], next: 899 }, '这一段没有能看的，还能接着往前');
    one.page = PAGE;
    for (const entries of [[{ i: 5, role: 'user', text: said }], [{ i: 5, role: 'system', text: said }, { i: 6, role: 'user', text: said }], [{ i: 5, role: 'user' }, { i: 6, role: 'user', text: said }], [{ i: 5, role: 'user', text: said }, { i: 7, role: 'user', text: said }], '不是清单']) {
      two.entries = entries;
      assert.equal((await srv.call('GET', at('peer_02'), owner)).status, 502, '旧版本的一页');
    }
    two.entries = undefined;
  });
  await check('节点说读不了：照它给的代号回，不带它的委托', async () => {
    for (const [status, code] of [[404, 'no-log'], [404, 'not-readable'], [413, 'too-large'], [504, 'machine-silent']]) {
      one.refusal = [status, code];
      const got = await srv.call('GET', at('peer_01', other), owner);
      assert.deepEqual([got.status, got.json.code], [status, code]);
    }
    one.refusal = undefined;
  });
  await check('说一句、停当前轮：各发一次，原话不改，带请求号；正忙时改用选的方式再发一次', async () => {
    const before = one.requests.length;
    assert.deepEqual((await srv.call('POST', MSG, { ...owner, body: say('steer') })).json, { ok: true, delivered: 'steered', woken: true, replayed: false });
    assert.deepEqual((await srv.call('POST', MSG, { ...owner, body: say('stop') })).json, { ok: true, stopped: true, replayed: false });
    one.busy = true;
    assert.deepEqual((await srv.call('POST', MSG, { ...owner, body: say('queue') })).json, { ok: true, delivered: 'queued', woken: false, replayed: false });
    one.busy = false;
    assert.deepEqual(one.requests.slice(before).map((r) => [r.path.split('/').at(-1), r.body.id, r.body.mode, r.body.text, r.body.request_id]), [
      ['prompt', session, 'trigger', asked, 'fixture-steer'], ['stop', session, undefined, undefined, 'fixture-stop'],
      ['prompt', session, 'trigger', asked, 'fixture-queue'], ['prompt', session, 'queue', asked, 'fixture-queue'],
    ]);
    assert(one.requests.every((r) => r.path.endsWith('/user/session') === ('format' in r.query)), '只有读会话才请节点按事件给');
  });
  await check('睡着的会话要先叫醒、别的机器上的要转头去问、停一轮要等它真停了，九秒才回也算数，不当成没应答', async () => {
    one.wakeMs = 9_000;
    const [sent, read, halted] = await Promise.all([srv.call('POST', MSG, { ...owner, body: say('queue', { session: asleep }) }), srv.call('GET', at('peer_01', other), owner), srv.call('POST', MSG, { ...owner, body: say('stop', { session: other }) })]);
    one.wakeMs = 0;
    assert.deepEqual([halted.status, halted.json.stopped], [200, true], '那边看到真停了才回，要等：' + halted.text);
    assert.deepEqual([sent.status, sent.json.woken], [200, true], sent.text);
    assert.deepEqual([read.status, read.json.events?.length], [200, 3], read.text);
  });

  await check('伪造的节点、停用的节点、写法不对的会话编号和话：不往节点发', async () => {
    const before = heard();
    assert.deepEqual((await Promise.all([srv.call('GET', LIST + '?node=peer_ff', owner), srv.call('GET', LIST + '?node=peer_04', owner), srv.call('GET', at('peer_ff'), owner), srv.call('POST', MSG, { ...owner, body: say('queue', { node: 'peer_ff' }) })])).map((r) => r.status), [404, 404, 404, 404]);
    const bad = [LIST + '?node=', LIST + '?node=../x', LIST + '?node=peer_01&node=peer_02', at('peer_01', 'claude-code:'), at('peer_01', 'claude-code:a/b'), at('peer_01', '../../x'), at('peer_01', ''), at('peer_01', session, '&limit=101'), at('peer_01', session, '&before=-1'), at('peer_01', session, '&before=8796093022208'), at('peer_01', session, '&steps=all'), at('peer_01', session, '&steps=')];
    for (const path of bad) assert.equal((await srv.call('GET', path, owner)).status, 400, path);
    for (const over of [{ session: 'claude-code:a b' }, { session: undefined }, { action: 'trigger' }, { action: undefined }, { text: '   ' }, { text: 7 }, { text: '长'.repeat(8001) }, { request_id: '' }, { request_id: '有空格 的' }]) {
      assert.equal((await srv.call('POST', MSG, { ...owner, body: say('queue', over) })).status, 400, JSON.stringify(over).slice(0, 40));
    }
    assert.equal(heard(), before);
  });
  await check('没人应答的节点只影响它自己', async () => {
    const [dead, alive] = await Promise.all([srv.call('GET', LIST + '?node=peer_03', owner), srv.call('GET', LIST + '?node=peer_02', owner)]);
    assert.equal(dead.status, 409);
    assert.equal(dead.json.code, 'node_session_node_changed');
    assert.equal(alive.status, 200);
    assert.equal(alive.json.sessions.length, 5);
  });
  await check('节点给得最满的清单也读得到；就在节点那台、打得开的只要最后一句的开头，打不开的、别的机器报上来的留全', async () => {
    one.many = true;
    const got = await srv.call('GET', LIST + '?node=peer_01', owner);
    one.many = false;
    assert.equal(got.status, 200, got.text.slice(0, 200));
    assert.deepEqual(got.json.sessions.map((s) => s.said.text.length), Array.from({ length: 400 }, (_, i) => (i % 2 && (i - 1) / 2 % 3 ? 2000 : 301)), '打不开的（没写能翻看）、写着几时报过的留全');
  });
  await check('节点回的不是清单：502，不当成「没有会话」', async () => {
    one.bad = true;
    const got = await srv.call('GET', LIST + '?node=peer_01', owner);
    one.bad = false;
    assert.equal(got.status, 502);
    assert(!('sessions' in got.json));
  });

  const PAIR = '/api/node-sessions/pair';
  const pair = (body, opts = owner) => srv.call('POST', PAIR, { ...opts, body: { use: 'voice', ...body } });
  /** 标着「亲手发的」的一句 */
  const mine = (over = {}, action = 'queue') => say(action, { own: true, time_zone: 'Asia/Shanghai', ...over });
  const post = async (body, opts = owner) => { const r = await srv.call('POST', MSG, { ...opts, body }); return [r.status, r.json.code ?? r.json]; };
  const voiceOn = async (node = 'peer_01', opts = owner) => (await srv.call('GET', at(node), opts)).json.voice;
  /** 从第几个请求起，节点收到的话：第几份委托送来的、写着谁说的、哪个时区、怎么送、代办人是谁 */
  const heardSince = (before) => one.requests.slice(before).filter((r) => r.path.endsWith('/prompt')).map((r) => [r.by, r.body.mode, r.body.speaker?.id ?? null, r.body.time_zone ?? null, r.headers['x-dsh-on-behalf-of'] ? JSON.parse(r.headers['x-dsh-on-behalf-of']).id : null]);
  const ME = 'user:root-admin', ZONE = 'Asia/Shanghai';
  /** 属主给一个节点配「本人的话」 */
  const pairVoice = async (opts = owner) => {
    const started = await pair({ action: 'start', node: 'peer_01' }, opts);
    assert.equal(started.status, 200, started.text);
    assert.deepEqual((await pair({ action: 'poll', handle: started.json.handle }, opts)).json, { ok: true, state: 'approved' });
    return started.json;
  };
  /** 甲临时当属主，回的是撤掉它的办法（授予只能往前走，撤了不能放回去） */
  const makeOwner = () => srv.makeOwner('user:alpha');
  const alpha = { viewer: SESSIONS.alpha };
  await check('没配「本人的话」的节点：读的时候就说明；标着亲手发的一句不送，也不悄悄改成代办，没标的照旧', async () => {
    assert.deepEqual([await voiceOn(), await voiceOn('peer_02')], [false, false]);
    const before = one.requests.length;
    assert.deepEqual(await post(mine()), [409, 'owner_voice_refused']);
    assert.equal(one.requests.length, before);
    assert.equal((await post(say()))[0], 200);
    assert.deepEqual(heardSince(before), [[0, 'trigger', null, null, ME]]);
  });
  await check('「亲手发的」只收市场页面上来的、写成 true 的；没登录、管理口令、命令行、智能体的令牌、别的登录人、别的网站带着它照样进不来', async () => {
    const minted = await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-agent', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } });
    assert(minted.json.token, minted.text);
    const before = heard();
    for (const own of [false, 'true', 1, null, {}]) assert.deepEqual(await post(mine({ own })), [400, 'own_invalid'], String(own));
    for (const time_zone of ['', 8, 'Asia/Shang hai', 'Asia/上海', 'A'.repeat(65)]) assert.deepEqual(await post(mine({ time_zone })), [400, 'time_zone_invalid'], String(time_zone));
    assert.deepEqual(await post(mine(), { ...owner, headers: { origin: null, 'sec-fetch-site': null } }), [403, 'owner_voice_page_required'], '拿着登录凭据、不是从页面来的');
    const agent = { authorization: 'Bearer ' + minted.json.token };
    for (const [opts, status] of [[{}, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401], [{ headers: agent }, 403], [{ headers: { ...agent, ...LOCAL } }, 401],
      [alpha, 403], [{ viewer: SESSIONS.beta }, 403], [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403]]) {
      assert.equal((await post(mine({ principal: ME, speaker: { kind: 'owner', id: ME, name: '自称的' } }), opts))[0], status, JSON.stringify(opts));
    }
    assert.equal((await cli('POST', MSG, mine())).status, 401);
    assert.equal(heard(), before);
  });
  await check('配「本人的话」：没登录、管理口令、命令行、普通人、系统管理员、别的网站都不行；写法不对的不往节点发', async () => {
    const before = heard(), start = { action: 'start', node: 'peer_01' };
    for (const [opts, status] of [[{}, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401], [alpha, 403], [{ viewer: SESSIONS.beta }, 403], [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403]]) {
      for (const body of [start, { action: 'poll', handle: '00000000-0000-0000-0000-000000000000' }]) assert.equal((await pair(body, opts)).status, status, JSON.stringify(opts));
    }
    assert.equal((await cli('POST', PAIR, { use: 'voice', ...start })).status, 401);
    for (const bad of [{ use: undefined }, { use: 'all' }, { use: 'constructor' }, { use: ['voice'] }, { action: undefined }, { action: 'approve' }, { node: undefined }, { node: 'peer_zz' }, { action: 'poll' }, { action: 'poll', handle: '../x' }]) {
      assert.equal((await pair({ ...start, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual([(await pair({ ...start, node: 'peer_ff' })).status, (await pair({ action: 'poll', handle: '00000000-0000-0000-0000-000000000000' })).status], [409, 404]);
    assert.equal(heard(), before);
  });
  await check('属主配上：单独一份、只要「本人的话」这一样，看会话还是走原来那份；旧版本的节点配不出', async () => {
    const more = [...VOICE, 'session.prompt'], begin = { action: 'start', node: 'peer_01' };
    one.pairs = (answer) => ({ ...answer, scope: more });
    assert.deepEqual([(await pair(begin)).json.code, await voiceOn()], ['owner_voice_node_version', false], '答应的范围多一样，也不配');
    for (const odd of [{ scope: more }, { state: 'pending' }, { state: undefined }, { token: undefined }]) {
      one.pairs = (answer) => ('state' in answer ? { ...answer, ...odd } : answer);
      assert.deepEqual([(await pair({ action: 'poll', handle: (await pair(begin)).json.handle })).json.code, await voiceOn()], ['owner_voice_node_version', false], JSON.stringify(odd));
    }
    one.pairs = (answer) => answer;
    const before = one.requests.length, started = await pairVoice();
    assert.deepEqual(Object.keys(started).sort(), ['code', 'expires_at', 'handle', 'ok', 'url']);
    assert.deepEqual(one.requests[before].body, { action: 'start', name: 'WorkBench Market owner voice', scope: VOICE });
    assert.deepEqual((await srv.call('GET', at('peer_01'), owner)).json, { ...SHOWN, voice: true });
    assert.equal(one.requests.at(-1).by, 0);
    assert.deepEqual((await srv.call('GET', LIST, owner)).json.nodes.map((n) => [n.id, n.voice]).sort(), [['peer_01', true], ['peer_02', false], ['peer_03', false]], '节点清单上也写着哪台认');
    const old = await pair({ action: 'start', node: 'peer_02' });
    assert.deepEqual([old.status, old.json.code, await voiceOn('peer_02')], [409, 'owner_voice_node_version', false]);
    assert(!readFileSync(join(srv.data, 'vault', 'default.json'), 'utf8').includes(one.tokens[1]));
  });
  await check('本人亲手发的：走他那一份，写明是谁、按哪个时区；正忙改用选的方式再发，请求号不变；没标的照旧是代办', async () => {
    const before = one.requests.length;
    assert.deepEqual(await post(mine()), [200, { ok: true, delivered: 'queued', woken: true, replayed: false }]);
    one.busy = true;
    assert.deepEqual(await post(mine({}, 'steer')), [200, { ok: true, delivered: 'steered', woken: false, replayed: false }]);
    one.busy = false;
    assert.equal((await post(say()))[0], 200);
    assert.deepEqual(heardSince(before), [[1, 'trigger', ME, ZONE, null], [1, 'trigger', ME, ZONE, null], [1, 'steer', ME, ZONE, null], [0, 'trigger', null, null, ME]]);
    const [first, , again] = one.requests.slice(before).map((r) => r.body);
    assert.deepEqual(first, { id: session, mode: 'trigger', text: asked, request_id: 'fixture-queue', speaker: { kind: 'owner', id: ME, name: first.speaker.name }, time_zone: ZONE });
    assert(first.speaker.name && first.speaker.name !== '市场用户');
    assert.equal(again.request_id, 'fixture-steer');
  });
  await check('那台宿主不认识的时区名：去掉它再发一次，请求号不变；没给时区就不带', async () => {
    const before = one.requests.length;
    assert.equal((await post(mine({ time_zone: 'Mars/Base' })))[0], 200);
    assert.equal((await post(mine({ time_zone: undefined })))[0], 200);
    assert.deepEqual(heardSince(before), [[1, 'trigger', ME, 'Mars/Base', null], [1, 'trigger', ME, null, null], [1, 'trigger', ME, null, null]]);
    assert.equal(new Set(one.requests.slice(before).map((r) => r.body.request_id)).size, 1);
  });
  await check('正忙的会话，收下了、答复丢在半路：照原样再送一次，节点认得出是同一句，不收两遍；同一个编号换了话的照旧不收', async () => {
    one.busy = true;
    for (const [action, delivered] of [['queue', 'queued'], ['steer', 'steered']]) for (const own of [{}, { own: undefined, time_zone: undefined }]) {
      const body = mine({ request_id: `lost-${action}`, text: `${asked}（${action}）`, ...own }, action);
      one.ids = new Map(); one.loses = true;
      assert.deepEqual([(await post(body))[0], one.ids.size], [502, 1], '收下了，市场没等到答复');
      one.loses = false;
      assert.deepEqual([await post(body), one.ids.size], [[200, { ok: true, delivered, woken: false, replayed: true }], 1]);
      assert.deepEqual([await post({ ...body, text: '换了一句' }), one.ids.size], [[409, 'request-id-conflict'], 1]);
    }
    one.busy = false; one.ids = undefined;
  });
  await check('恢复目标：本人说的「/goal …」由宿主当场办，办成没办成照实回；不是他亲手点的不发出去，写明目标没动', async () => {
    const goal = async (result) => { one.goal = result; return post(mine({ text: '/goal resume' })); };
    assert.deepEqual(await goal({ kind: 'success', text: 'Goal resumed' }), [200, { ok: true, delivered: 'command', done: true, result: 'Goal resumed', replayed: false }]);
    const asked = `Goal\nStatus: active\nObjective: ${'长'.repeat(8000)}\nRounds: 3/9\nActivation: armed`;
    assert.deepEqual((await goal({ kind: 'success', text: asked }))[1].result, asked, '答复里带着目标的原话，最长的也收得全');
    assert.deepEqual(await goal({ kind: 'error', text: '长'.repeat(10_000) }), [200, { ok: true, delivered: 'command', done: false, result: '长'.repeat(9000), replayed: false }]);
    for (const odd of [undefined, { kind: 'future' }, '好了']) assert.deepEqual(await goal(odd), [502, 'seat_session_node_response']);
    const before = one.requests.length;
    for (const text of ['/goal resume', '  /goal\npause ', '/目标 恢复']) for (const mode of ['queue', 'steer']) assert.deepEqual(await post(say(mode, { text })), [409, 'owner_voice_by_hand'], text);
    assert.equal(one.requests.length, before, '一条都没送');
    assert.equal((await post(say('queue', { text: '/goals 是什么' })))[0], 200, '只是长得像的，照发');
  });
  await check('是谁配的就只认谁：别的属主借不到他的名义，也领不走他起头的配对；不当属主了就什么都不能', async () => {
    const revoke = await makeOwner(), started = await pair({ action: 'start', node: 'peer_01' });
    assert.equal((await pair({ action: 'poll', handle: started.json.handle }, alpha)).status, 404);
    assert.equal(await voiceOn('peer_01', alpha), false);
    const before = one.requests.length;
    assert.deepEqual(await post(mine(), alpha), [409, 'owner_voice_refused']);
    assert.equal(one.requests.length, before);
    assert.equal((await post(say(), alpha))[0], 200);
    assert.deepEqual(heardSince(before), [[0, 'trigger', null, null, 'user:alpha']]);
    const own = await pair({ action: 'start', node: 'peer_01' }, alpha);
    await revoke();
    assert.deepEqual([(await pair({ action: 'poll', handle: own.json.handle }, alpha)).status, (await post(mine(), alpha))[0]], [403, 403]);
    assert.equal((await pair({ action: 'poll', handle: started.json.handle })).json.state, 'approved');
    assert.equal(await voiceOn(), true);
  });
  await check('节点不认这一份了：这句不送、也不改成代办，之后读的时候就说明、不再去试；重新配好就恢复', async () => {
    one.revoked = true;
    const before = one.requests.length, got = await srv.call('POST', MSG, { ...owner, body: mine() });
    assert.deepEqual([got.status, got.json.code, got.text.includes(one.tokens[1])], [409, 'owner_voice_refused', false]);
    assert.equal(await voiceOn(), false);
    assert.deepEqual(await post(mine()), [409, 'owner_voice_refused']);
    assert.equal((await post(say()))[0], 200);
    assert.deepEqual(heardSince(before), [[1, 'trigger', ME, ZONE, null], [0, 'trigger', null, null, ME]]);
    one.revoked = false;
    assert.equal(await voiceOn(), false, '节点又认了也不去猜，要重新配');
    await pairVoice();
    assert.deepEqual([await voiceOn(), (await post(mine()))[0]], [true, 200]);
  });
  await check('节点收下了、却没说是他本人说的，或者没说收没收：502，照实说；没送到就写原因，原因里带着的令牌去掉', async () => {
    for (const [told, code] of [[{ speaker: undefined }, 'owner_voice_unconfirmed'], [{ speaker: { kind: 'agent' } }, 'owner_voice_unconfirmed'], [{ ok: undefined }, 'node-refused'], [{ ok: 'yes' }, 'node-refused']]) {
      one.mumbles = told;
      assert.deepEqual(await post(mine()), [502, code], JSON.stringify(told));
    }
    Object.assign(one, { mumbles: undefined, breaks: true });
    const got = await srv.call('POST', MSG, { ...owner, body: mine() });
    assert.deepEqual([got.status, got.json.code, got.json.error], [500, 'deliver-failed', '合成没送到 [redacted]']);
    one.breaks = false;
  });
  await check('没叫醒的会话：本人说的、代办的，都把那台说的为什么递给页面；没说的、不认得的、写得不成样子的不递，别的失败也不带', async () => {
    for (const words of [mine(), say()]) {
      const told = async (answer) => { one.asleep = answer; const { status, json } = await srv.call('POST', MSG, { ...owner, body: words }); return [status, json.code, json.why, json.error, Object.keys(json).length]; };
      for (const why of ['memory', 'excluded', 'loading', 'reset', 'failed']) assert.deepEqual(await told({ code: 'not-live', why, error: 'synthetic' }), [409, 'not-live', why, 'synthetic', 5]);
      for (const why of [undefined, '', 'else', 7, ['memory'], { memory: true }]) assert.deepEqual(await told({ code: 'not-live', why, error: 'synthetic' }), [409, 'not-live', undefined, 'synthetic', 4], JSON.stringify(why));
      assert.deepEqual(await told({ code: 'archived', why: 'memory', error: 'synthetic' }), [409, 'archived', undefined, 'synthetic', 4]);
    }
    one.asleep = undefined;
    assert.equal((await post(mine()))[0], 200);
  });
  await check('节点写明了是谁说的：照给是哪一种和名字，编号不给；没见过的种类、没名字的当没写', async () => {
    const speakers = [{ kind: 'owner', id: 'user:x', name: '合成属主' }, { kind: 'colleague', name: '合成同事' }, { kind: 'agent', name: '名'.repeat(80) }, { kind: 'host', name: '合成' }, { kind: 'owner' }, '合成属主'];
    one.page = { events: speakers.map((speaker, seq) => ({ type: 'user/message', seq, data: { source: { kind: 'user', speaker }, content: [words('合成')] } })) };
    const { events } = (await srv.call('GET', at('peer_01'), owner)).json;
    assert.deepEqual(events.map((e) => e.speaker), [{ kind: 'owner', name: '合成属主' }, { kind: 'colleague', name: '合成同事' }, { kind: 'agent', name: '名'.repeat(64) }, undefined, undefined, undefined]);
    // 智能体替他说的：写着是谁，宿主加在前面的那一段单独放，正文只剩原话；名字读不出来的也不写成他本人说的
    const lead = words('下一段由 合成代办 替属主发出。写合成系统，要属主本人另外点头。\n\n'), him = { kind: 'owner', id: 'user:x', name: '合成属主' };
    one.page = { events: [[{ id: 'mcp:x', name: '合成代办' }, [lead, words(asked)]], [{}, [lead, words(asked)]], ['合成代办', [words(asked)]], [null, [lead, words(asked)]]].map(([via, content], seq) => ({ type: 'user/message', seq, data: { source: { kind: 'user', speaker: { ...him, via } }, content } })) };
    const by = (await srv.call('GET', at('peer_01'), owner)).json.events, note = lead.text.trim();
    assert.deepEqual(by.map((e) => [e.speaker, e.content.map((b) => b.text)]), [[{ kind: 'owner', name: '合成属主', via: '合成代办', note }, [asked]], [{ kind: 'owner', name: '合成属主', via: '', note }, [asked]], [{ kind: 'owner', name: '合成属主', via: '' }, [asked]], [{ kind: 'owner', name: '合成属主' }, [lead.text, asked]]]);
    one.page = PAGE;
  });
  await check('打给 Claude Code 程序的命令另算一种，不当成他对会话说的话；以路径、中文开头的是话；别家的窗口、节点自己的会话、不是人打的，一样都不改', async () => {
    const put = (...rows) => { one.page = { events: rows.map(([content, source], seq) => ({ type: 'user/message', seq, data: { source: { kind: 'user', ...source }, content: [content].flat().map((c) => (typeof c === 'string' ? words(c) : c)) } })) }; };
    const from = async (id = other) => (await srv.call('GET', at('peer_01', id), owner)).json.events.map((e) => e.from);
    const commands = ['/model', '/compact 只留结论', '/pack:a-b.c 甲\n乙', '/goal\n把三层货架对一遍', '!ls 甲 乙', '! ./run.sh', '!~/x'], talk = ['/合成目录/甲.md 看一下', '/home/甲.md 看一下', '/home/', '/', '/ 开头的', '/清点 甲', '!重要：先停', '！ls', '看 /model', '1/2 做完了', ''];
    put(...[...commands, ...talk].map((text) => [text]));
    assert.deepEqual(await from(), [...commands.map(() => 'command'), ...talk.map(() => 'user')]);
    for (const id of [session, 'codex:abc', 'antigravity:abc']) assert.deepEqual(new Set(await from(id)), new Set(['user']), id);
    put(['/model', { kind: 'host' }], ['/model', { kind: 'peer' }], ['/model', { kind: undefined }], [['/model', { type: 'image' }]], [['/model', '第二段']]);
    assert.deepEqual(await from(), ['host', 'peer', undefined, 'user', 'user']);
    // 写着记号的照记号，哪一家的窗口都算，照开头认不出的也算；记号只认 true，别的来历带着也不算
    put(['/清点 甲', { command: true }], ['/合成目录/甲.md', { command: true }], [['!ls', '第二段'], { command: true }], ['/model', { command: 'true' }], ['/model', { command: 1 }], ['/model', { kind: 'host', command: true }], ['/model', { kind: 'peer', command: true }]);
    assert.deepEqual(await from('codex:abc'), ['command', 'command', 'command', 'user', 'user', 'host', 'peer']);
    // 从网页设目标，也是打一条命令进去：写着是谁发的，照给
    put(['/goal 把三层货架对一遍', { speaker: { kind: 'owner', name: '合成属主' } }]);
    assert.deepEqual((await srv.call('GET', at('peer_01', other), owner)).json.events.map((e) => [e.from, e.speaker, e.content[0].text]), [['command', { kind: 'owner', name: '合成属主' }, '/goal 把三层货架对一遍']]);
    one.page = PAGE;
  });

  // —— 别的电脑上开着的窗口：他亲手说的，打进那个窗口 ——
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36', into = (over = {}, action = 'queue') => mine({ session: other, ...over }, action);
  /** 从第几个请求起，窗口收到的话 */
  const typedSince = (before) => one.requests.slice(before).filter((r) => r.path.endsWith('/prompt'));
  const keyOf = (got) => got.cookies.filter((c) => c.startsWith('wm_browser=')).map((c) => /^wm_browser=([^;]*)/.exec(c)[1])[0];
  const send = (body, { headers = {}, ...opts } = owner) => srv.call('POST', MSG, { ...opts, body, headers: { 'user-agent': CHROME, ...headers } });
  await check('Codex 和 Pi Web 使用原有的本人发话配对，发送前复核机器、权限、重号和等待确认状态', async () => {
    for (const harness of ['codex', 'pi-web']) {
      const id = harness + ':019b67d2-1071-70a6-b254-0123456789ab';
      const chat = { id, harness, name: '合成会话', machine: { id: 'm1', seenAt: Date.now() }, state: 'idle', can: ['read', 'say'] };
      const more = ['image', 'stop', 'steer', 'queue', 'rename', 'goal', 'not-seen-before'];
      for (const row of [chat, { ...chat, delivery: 'native' }, { ...chat, can: [...more, 'say', 'read'] }]) {
        assert.deepEqual((await list({ list: [row] })).sessions[0].can, row.can.includes('stop') ? ['read', 'say', 'stop', 'rename', 'steer', 'queue', 'image', 'goal'] : ['read', 'say'], '认得的几样照给，别的词不交给页面');
      }
      assert.deepEqual((await list({ list: [{ ...chat, can: ['files', ...more, 'say', 'read'] }] })).sessions[0].can, ['read', 'say', 'stop', 'files', 'rename', 'steer', 'queue', 'image', 'goal'], '看文件和改名的也交');
      assert.deepEqual((await list({ list: [{ ...chat, can: ['read', ...more] }] })).sessions[0].can, ['read', 'rename'], '没写 say 的，写了再多也说不了话（只有改名照给）');
      const message = into({ session: id, request_id: 'fixture-native-' + harness });
      try {
        for (const can of [chat.can, ['read', 'say', 'files']]) {
          one.list = [{ ...chat, can }];
          const start = one.requests.length, got = await send(message);
          assert.equal(got.status, 200, got.text);
          const [sent, ...others] = typedSince(start);
          assert.deepEqual([got.json.window, sent.by, sent.body.speaker.kind, sent.body.id, sent.body.request_id, others.length],
            [true, 1, 'owner', id, message.request_id, 0]);
        }
        const before = one.requests.length;
        for (const change of [{ can: ['read'] }, { can: ['say'] }, { can: ['read', 'files', 'stop'] }, { ambiguous: true }, { archived: true },
          { why: 'dialog' }, { state: 'lost' }, { harness: 'dsh' }, { machine: undefined }, { delivery: 'shell' }]) {
          one.list = [{ ...chat, ...change }];
          assert.equal((await send(message)).status, 403);
        }
        one.list = [chat, { ...chat, machine: { id: 'm2', seenAt: Date.now() } }];
        assert.equal((await send(message)).status, 403);
        one.list = [null, {}];
        assert.equal((await send(message)).status, 403);
        one.truncated = true;
        assert.deepEqual((await list({ list: [{ ...chat, can: ['read', 'say', 'files'] }] })).sessions[0].can, ['read'], '清单没列全，说不准有没有重号的');
        one.list = [chat];
        assert.equal((await send(message)).status, 403);
        assert.equal(typedSince(before).length, 0);
      } finally { one.list = one.truncated = undefined; }
    }
  });
  await check('清单照节点写的给：别的电脑上的窗口能不能说话，不能的写着为什么；没见过的原因不给，那台自己的会话不带这一项', async () => {
    const far = (n, more) => ({ id: 'claude-code:' + n, name: '合成窗口' + n, harness: 'claude-code', state: 'idle', machine: { id: 'm-1', name: '合成机器', seenAt: 1_790_000_000_000 }, can: ['read'], ...more });
    const { sessions } = await list({ list: [far(1, { can: ['read', 'say'] }), ...['off', 'window', 'exited', 'access', 'dialog', 'else', 7, null].map((mute, i) => far(2 + i, { mute })), far(10), row(1, { mute: 'off' })] });
    assert.deepEqual(sessions.map((s) => [s.can.includes('say'), s.mute]), [[true, undefined], [false, 'off'], [false, 'window'], [false, 'exited'], [false, 'access'], [false, 'dialog'], ...Array(4).fill([false, undefined]), [true, undefined]]);
  });
  /** 别的电脑上的一行：n 是第几个，more 改哪几样 */
  const uuid = (n) => `019b67d2-1071-70a6-b254-${String(n).padStart(12, '0')}`;
  const apart = (n, more, harness = 'claude-code') => ({ id: `${harness}:${uuid(n)}`, name: '合成窗口' + n, harness, state: 'working', machine: { id: 'm-1', name: '合成机器', seenAt: 1_790_000_000_000 }, can: ['read', 'say'], ...more });
  await check('别的电脑上的会话，清单写明能插话、能排着、能停下哪几样；做不到的写着为什么，没见过的原因、能做到却写着原因的不给；说不了话的不写几时读到；重号的、没列全的、那台自己的会话都不写', async () => {
    const both = (why) => ({ steer: why, stop: why }), all = ['read', 'say', 'steer', 'queue', 'stop'];
    const told = async (...rows) => (await list({ list: rows })).sessions.map((s) => [s.can.join(), s.cannot]);
    assert.deepEqual(await told(
      apart(1, { can: ['read', 'say', 'steer', 'stop'] }), apart(2, { can: all }, 'antigravity'), apart(3, { can: all }, 'pi-web'), apart(4, { can: ['read', 'say', 'queue'], cannot: both('no-server') }, 'codex'),
      apart(5, { can: ['read', 'say', 'steer'], cannot: { stop: 'no-entry' }, delivery: 'native' }), apart(6, { can: ['read', 'say', 'queue', 'stop'], cannot: { steer: 'no-entry' }, asksFirst: true }),
      apart(7, { cannot: both('older') }), apart(8, { can: ['read'], mute: 'access', cannot: both('access') }), apart(9, { can: ['read', 'steer', 'queue', 'stop'] }),
      apart(10, { can: ['read', 'say', 'model'] }), apart(11, { cannot: { model: 'older' } }), apart(12, { can: ['read', 'say', 'model'], cannot: { model: 'dialog' } }), apart(13, { cannot: { model: 'new-one' } })), [
      ['read,say,stop,steer', undefined], ['read,say,stop,steer,queue', undefined], ['read,say,stop,steer,queue', undefined], ['read,say,queue', both('no-server')],
      ['read,say,steer', { stop: 'no-entry' }], ['read,say,stop,queue', { steer: 'no-entry' }],
      ['read,say', both('older')], ['read', both('access')], ['read,stop', undefined],
      ['read,say,model', undefined], ['read,say', { model: 'older' }], ['read,say,model', undefined], ['read,say', undefined]]);
    assert.deepEqual(await told(
      apart(1, { can: all, cannot: both('no-entry') }), apart(2, { cannot: { steer: 'new-one', stop: 'off', read: 'off' } }), ...['no-entry', 7, null, ['no-entry'], both(['off']), both(null), {}].map((cannot, i) => apart(3 + i, { cannot })),
      apart(20, { can: [...all, 'model'], ambiguous: true, cannot: both('off') }), apart(21, { ambiguous: true, cannot: { ...both('off'), model: 'off' } }), row(1, { can: ['read', 'say'], cannot: both('off') }), row(2, { can: ['read', 'say', 'model'] }), row(3, { can: ['read', 'say'], cannot: { model: 'older' } })), [
      ['read,say,stop,steer,queue', undefined], ['read,say', { stop: 'off' }], ...Array(7).fill(['read,say', undefined]), ['', undefined], ['', undefined], ...Array(3).fill(['read,say', undefined])], '那台自己的会话能不能换，看开没开通');
    for (const why of ['no-entry', 'no-server', 'older', 'off', 'window', 'access', 'exited', 'dialog', 'ambiguous', 'lost']) assert.deepEqual(await told(apart(1, { cannot: { stop: why } })), [['read,say', { stop: why }]]);
    one.truncated = true;
    assert.deepEqual(await told(apart(1, { cannot: both('no-server') }, 'codex'), apart(2, { cannot: { stop: 'no-entry' } })), [['read', undefined], ['read,say', { stop: 'no-entry' }]], '没列全的，Codex、Pi Web 只给看');
    one.truncated = undefined;
  });
  await check('停别的电脑上的一轮：只送一次，走看会话那一份，不报是哪个浏览器、不写是谁；停成了什么样照给，多带的不给；没停成的写明为什么，没见过的原因不给', async () => {
    const halt = async (answer, id = other) => {
      const before = one.requests.length; one.halts = answer;
      const got = await srv.call('POST', MSG, { ...owner, body: { ...mine({ session: id }, 'stop'), browser: { id: 'x' } } }), sent = one.requests.slice(before);
      one.halts = undefined;
      assert.deepEqual([sent.map((r) => [r.path, r.by, r.body]), keyOf(got)], [[['/__dsh_a2a/user/session/stop', 0, { id, request_id: 'fixture-stop' }]], undefined]);
      return got.status === 200 ? got.json : [got.status, got.json.code, got.json.why];
    };
    const done = (more) => [200, { ok: true, id: other, request_id: 'fixture-stop', ...more }], plain = { ok: true, stopped: true, replayed: false };
    for (const id of [other, ...['codex', 'pi-web', 'antigravity'].map((h) => `${h}:${uuid(1)}`)]) assert.deepEqual(await halt(done({ stopped: true }), id), plain, id);
    assert.deepEqual(await halt(done({ stopped: true, command: 'goes-on', resumed: true, note: '合成报错-不该交出去' })), { ...plain, command: 'goes-on', resumed: true });
    assert.deepEqual(await halt(done({ stopped: true, command: 'ended', replayed: true })), { ...plain, command: 'ended', replayed: true });
    assert.deepEqual(await halt(done({ stopped: true, command: 'new-one', resumed: 'yes', why: 'helpers' })), plain, '没见过的不给；停了的不写为什么没停');
    assert.deepEqual(await halt(done({ stopped: false, why: 'helpers' })), { ...plain, stopped: false, why: 'helpers' });
    assert.deepEqual(await halt(done({ stopped: false, why: 'new-one', command: 'ended', resumed: true })), { ...plain, stopped: false }, '没停的，不写命令停没停、接没接着做');
    assert.deepEqual(await halt([200, { ok: true }]), [502, 'seat_session_node_response', undefined], '没说停没停的，不当停了');
    const no = (status, code, why) => halt([status, { ok: false, code, why, error: 'synthetic' }]);
    for (const why of ['draft', 'dialog', 'view', 'closed', 'access', 'off', 'window', 'exited']) assert.deepEqual(await no(409, 'window', why), [409, 'window', why]);
    for (const why of ['no-entry', 'no-server', 'older', 'ambiguous', 'lost', 'access']) assert.deepEqual(await no(409, 'no-stop', why), [409, 'no-stop', why]);
    assert.deepEqual([await no(409, 'no-stop', 'new-one'), await no(409, 'no-stop'), await no(503, 'stop-unconfirmed'), await no(504, 'machine-silent'), await no(409, 'ambiguous-session'), await no(404, 'unknown-session')],
      [[409, 'no-stop', undefined], [409, 'no-stop', undefined], [503, 'stop-unconfirmed', undefined], [504, 'machine-silent', undefined], [409, 'ambiguous-session', undefined], [404, 'unknown-session', undefined]]);
  });
  await check('停一轮也只有属主能做：没登录、管理口令、命令行、智能体的令牌、普通人、系统管理员、别的网站，节点一条都没收到', async () => {
    const before = one.requests.length, body = say('stop', { session: other }), token = (await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-halt', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } })).json.token;
    for (const [opts, status] of [[{}, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401], [{ headers: { authorization: 'Bearer ' + token } }, 403], [alpha, 403], [{ viewer: SESSIONS.beta }, 403], [{ viewer: SESSIONS.alpha, headers: { 'x-admin-token': ADMIN } }, 403],
      [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403]]) assert.equal((await srv.call('POST', MSG, { ...opts, body })).status, status, JSON.stringify(opts));
    assert.equal((await cli('POST', MSG, body)).status, 401);
    assert.equal(one.requests.length, before);
  });
  await check('话从会话之间的管道送进去的 Claude Code 窗口，清单写明它会当成别的会话说的；能替他打字的窗口、说不了话的、重号的、Codex 和 Pi Web、那台自己的会话都不写', async () => {
    const far = (n, more, harness) => apart(n, { state: 'idle', delivery: 'native', ...more }, harness);
    const { sessions } = await list({ list: [far(1), far(2, { delivery: undefined }), far(3, { delivery: 'shell' }), far(4, { delivery: ['native'] }), far(5, { can: ['read'] }), far(6, { can: ['read'], mute: 'window' }), far(7, { ambiguous: true }), far(8, {}, 'codex'), far(9, {}, 'pi-web'), far(10, {}, 'antigravity'), row(1, { delivery: 'native' })] });
    assert.deepEqual(sessions.map((s) => s.as_peer), [true, ...Array(10).fill(undefined)]);
    assert.deepEqual([sessions[0].can, 'delivery' in sessions[0], sessions[7].can, sessions[8].can], [['read', 'say'], false, ['read', 'say'], ['read', 'say']]);
  });
  await check('清单写明停下的目标那台会不会自己接、还在转的歇到几时：接过几次、最近和下一次几时、还接不接、为什么停、为什么歇；写得不成样子的不要，目标照给', async () => {
    const full = { times: 2, at: 1_790_000_000_000, next: 1_790_000_600_000, why: 'restart' };
    const told = async (...pickups) => (await list({ version: '0.8.33', list: pickups.map((pickup, i) => row(i, { goal: { ...GOAL, pickup } })) })).sessions.map((s) => (assert.deepEqual({ ...s.goal, pickup: undefined }, { ...TOLD, pickup: undefined }), s.goal.pickup));
    assert.deepEqual(await told({ ...full, note: '合成目标原文-不该交出去' }, { times: 3, over: true }, { times: 1, at: '2026-12-24T08:00:00Z', over: 'x', next: 'x', why: 7 }, undefined, null, 'x', { next: 5 }, { times: -1 }, { times: 1.5 }, { ...full, times: 0, why: 'rest', error: '合成报错-不该交出去' }), [
      full, { times: 3, over: true }, { times: 1, at: Date.parse('2026-12-24T08:00:00Z') }, ...Array(6).fill(undefined), { ...full, times: 0, why: 'rest' }]);
  });
  await check('他亲手往窗口里送一句：只送一次，走他本人那一份，报上是哪个浏览器；编号只在服务端读得到的 cookie 里，应答、日志里没有，交给节点的是另算的；不带时区', async () => {
    const before = one.requests.length, got = await send(into({ browser: { id: 'x'.repeat(43), name: '页面自报的' } }));
    assert.deepEqual([got.status, got.json], [200, { ok: true, delivered: 'steered', window: true, replayed: false }]);
    const [sent, ...more] = typedSince(before), key = keyOf(got), { browser, speaker, ...rest } = sent.body;
    assert.deepEqual([more.length, sent.by, speaker.kind, speaker.id, rest], [0, 1, 'owner', ME, { id: other, mode: 'queue', text: asked, request_id: 'fixture-queue' }]);
    assert.match(key, /^[A-Za-z0-9_-]{43}$/); assert.match(browser.id, /^[A-Za-z0-9_-]{43}$/); assert.notEqual(browser.id, key);
    assert.match(browser.name, /^Chrome · Windows · [\d.]+$/);
    const [cookie] = got.cookies.filter((c) => c.startsWith('wm_browser='));
    for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/api/node-sessions']) assert(cookie.split('; ').includes(part), cookie);
    assert(!/; Secure/.test(cookie) && Number(/Max-Age=(\d+)/.exec(cookie)[1]) > 300 * 86_400, cookie);
    for (const secret of [key, browser.id]) assert(!got.text.includes(secret) && !srv.log.includes(secret), '编号露出来了');
    const again = await send(into({}, 'steer'), { ...owner, headers: { cookie: `session_id=${OWNER}; wm_browser=${key}`, 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' } });
    const second = typedSince(before)[1].body;
    assert.equal(second.mode, 'steer', '他选的是现在插话');
    assert.deepEqual([keyOf(again), second.browser.id, /^Safari · Mac · /.test(second.browser.name)], [key, browser.id, true], '同一个浏览器，编号不变');
    const other_ = await send(into()), odd = await send(into(), { ...owner, headers: { cookie: `session_id=${OWNER}; wm_browser=../x`, 'user-agent': 'synthetic <b>' } }), told = typedSince(before).map((r) => r.body.browser);
    assert.equal(new Set([key, keyOf(other_), keyOf(odd)]).size, 3, '没带来的、写得不成样子的，另给一个'); assert.match(keyOf(odd), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(new Set(told.map((b) => b.id)).size, 3); assert.match(told[3].name, /^浏览器 · [\d.]+$/);
  });
  await check('从 https 进来的，编号只跟着 https 走；换一个属主登录，同一个浏览器在那台算另一个', async () => {
    const before = one.requests.length, got = await send(into(), { ...owner, headers: { 'x-forwarded-proto': 'https' } }), key = keyOf(got);
    assert(got.cookies.some((c) => c.startsWith('wm_browser=') && /; Secure/.test(c)), got.cookies.join());
    const revoke = await makeOwner(), started = await pair({ action: 'start', node: 'peer_01' }, alpha); await pair({ action: 'poll', handle: started.json.handle }, alpha);
    assert.equal((await send(into(), { ...alpha, headers: { cookie: `session_id=${SESSIONS.alpha}; wm_browser=${key}` } })).status, 200);
    const [mineTo, hers] = typedSince(before).map((r) => [r.body.speaker.id, r.body.browser.id]);
    await revoke(); await pairVoice();
    assert.deepEqual([mineTo[0], hers[0]], [ME, 'user:alpha']); assert.notEqual(mineTo[1], hers[1]);
  });
  await check('不是他亲手点的，一句都不进窗口，也拿不到浏览器编号：代办的、没登录、管理口令、命令行、智能体的令牌、普通人、系统管理员、别的网站', async () => {
    const before = heard(), agentToken = (await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-window', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } })).json.token;
    const by = await send(say('queue', { session: other }));
    assert.deepEqual([by.status, by.json.code, keyOf(by)], [403, 'owner_voice_by_hand', undefined]);
    for (const [opts, status] of [[{}, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401], [{ headers: { authorization: 'Bearer ' + agentToken } }, 403], [alpha, 403], [{ viewer: SESSIONS.beta }, 403],
      [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403], [{ ...owner, headers: { origin: null, 'sec-fetch-site': null } }, 403]]) {
      const got = await send(into(), opts);
      assert.deepEqual([got.status, keyOf(got)], [status, undefined], JSON.stringify(opts));
    }
    assert.equal((await cli('POST', MSG, into())).status, 401);
    assert.equal(heard() - before, 1, '代办那句到清名片为止，别的连名片都没去取'); assert.equal(typedSince(0).filter((r) => r.by === 0 && r.body.id === other).length, 0);
  });
  await check('那台要他点「允许」：四个字递给页面，写得不成样子的不递；那台不让这个浏览器说话，不等于不认他这一份，换一句照送', async () => {
    const told = async (answer) => { one.window = answer; const got = await send(into()); return [got.status, got.json.code, got.json.confirm, got.json.why]; };
    assert.deepEqual(await told([409, { ok: false, code: 'browser-asks', confirm: 'KQXD', why: 'draft', error: 'synthetic' }]), [409, 'browser-asks', 'KQXD', undefined]);
    for (const confirm of ['kqxd', 'KQXDZ', 'KQ', 7, null, '<b>K']) assert.deepEqual(await told([409, { ok: false, code: 'browser-asks', confirm, error: 'synthetic' }]), [409, 'browser-asks', undefined, undefined], String(confirm));
    assert.deepEqual(await told([403, { ok: false, code: 'browser-refused', confirm: 'KQXD', error: 'synthetic' }]), [403, 'browser-refused', undefined, undefined]);
    one.window = undefined;
    assert.deepEqual([await voiceOn(), (await send(into())).status], [true, 200]);
    for (const code of ['owner-delegate', 'owner-delegate-scope']) { assert.deepEqual(await told([403, { ok: false, code, error: 'synthetic' }]), [409, 'owner_voice_refused', undefined, undefined], code + '：真的不认他这一份了，照旧'); one.window = undefined; await pairVoice(); }
  });
  await check('没打进去的写明为什么；那台一直没应答、命令打不进去、话太长，都照节点说的；没见过的原因不递，应答不成样子的 502', async () => {
    const told = async (answer) => { one.window = answer; const got = await send(into()); return [got.status, got.json.code, got.json.why]; };
    for (const why of ['off', 'window', 'exited', 'dialog', 'draft', 'view', 'closed', 'access', 'unsent']) assert.deepEqual(await told([409, { ok: false, code: 'window', why, error: 'synthetic' }]), [409, 'window', why]);
    for (const why of ['memory', 'else', 7, undefined]) assert.deepEqual(await told([409, { ok: false, code: 'window', why, error: 'synthetic' }]), [409, 'window', undefined], String(why));
    for (const [status, code] of [[504, 'machine-silent'], [422, 'command'], [400, 'text'], [409, 'request-id-conflict'], [503, 'audit'], [404, 'unknown-session']]) assert.deepEqual(await told([status, { ok: false, code, why: 'off', error: 'synthetic' }]), [status, code, undefined]);
    for (const delivered of ['command', 'woken', undefined, 7]) assert.deepEqual(await told([200, { ok: true, delivered }]), [502, 'node_session_node_response', undefined], String(delivered));
    one.window = [200, { ok: true, delivered: 'queued', replayed: true }];
    assert.deepEqual((await send(into())).json, { ok: true, delivered: 'queued', window: true, replayed: true });
    // 排着的几时看得到，那台说了就照样递；认不得的、开始做了的不带
    for (const [delivered, until, shown] of [['queued', 'step', { until: 'step' }], ['queued', 'turn', { until: 'turn' }], ['queued', 'click', { until: 'click' }], ['queued', 'soon', {}], ['queued', ['turn'], {}], ['queued', null, {}], ['steered', 'turn', {}]]) {
      one.window = [200, { ok: true, delivered, until }];
      assert.deepEqual((await send(into())).json, { ok: true, delivered, ...shown, window: true, replayed: false }, `${delivered} ${until}`);
    }
    one.window = undefined;
  });
  await check('只要手上那一件之后的：位置原样递给节点，和往前翻的不能一起要；记录重新开始的照实写；此刻在做什么只给在干活还是停着、为什么、用的哪个模型和哪一档', async () => {
    const read = async (more) => srv.call('GET', at('peer_01', session, more), owner), last = PAGE.events.slice(3), shown = SHOWN.events.slice(2);
    one.page = { events: last, now: { state: 'working', since: 5, activeAt: 6, context: { used: 7 }, todos: '不该交出去', model: '合成模型', effort: 'high', why: 'x'.repeat(50) } };
    assert.deepEqual((await read('&after=1500&limit=40&chars=2000')).json, { ok: true, voice: true, events: shown, now: { state: 'working', why: 'x'.repeat(40), model: '合成模型', effort: 'high' } });
    assert.deepEqual(one.requests.at(-1).query, { id: session, limit: '40', chars: '2000', format: 'events', lines: 'keep', after: '1500' });
    for (const [page, more] of [[{ events: [] }, {}], [{ events: [], anew: true }, { anew: true }], [{ events: [], anew: 'yes', now: { state: 7 } }, {}], [{ events: [], now: 'x' }, {}], [{ events: [], now: { state: 'idle', effort: 'high' } }, { now: { state: 'idle' } }], [{ events: [], now: { model: 'x' } }, {}]]) { one.page = page; assert.deepEqual((await read('&after=0')).json, { ok: true, voice: true, events: [], ...more }, JSON.stringify(page)); }
    const before = heard();
    for (const bad of ['&after=x', '&after=-1', '&after=', '&after=1.5', '&after=' + 2 ** 43, '&after=5&before=9']) assert.equal((await read(bad)).status, 400, bad);
    assert.equal(heard(), before); one.page = PAGE;
    assert.equal((await srv.call('GET', at('peer_02', session, '&after=5'), owner)).json.events.length, 2, '旧版本的不认，照旧给整页');
  });

  await check('长话一段一段读全：从第几个字起照原样递给节点，给回那一段、一共多长、后面还有没有，拼起来一个字不差；单给它、写错的一个都不问那台；不是属主的一段都拿不到', async () => {
    const text = '长'.repeat(3_999) + '🙂' + Array.from({ length: 1_200 }, (_, i) => `| ${i} | 合成读数 |`).join('\n'), it = (seq, ...content) => ({ type: 'assistant/message', seq, time: 1_790_000_001_000, data: { message: { role: 'assistant', content } } });
    const read = (more, opts = owner) => srv.call('GET', at('peer_01', session, more), opts), seen = one.requests.length;
    one.deep = [it(10, words('更早的')), it(20, { type: 'reasoning', text: '合成想法' }, words(text)), it(30, words('没写全', { cut: true, total: '很多' }), words('也没写全', { cut: true, total: -1 }))];
    const [, { content: head }, { content: odd }] = (await read('&chars=4000')).json.events;
    assert.deepEqual(head, [{ type: 'reasoning', text: '合成想法' }, words(text.slice(0, 4_000), { cut: true, total: text.length })], '头一页就写明一共多长');
    assert.deepEqual(odd, [words('没写全', { cut: true }), words('也没写全', { cut: true })], '写得不像样的不照抄');
    let whole = '';
    for (let more = true; more;) {
      const { status, json } = await read(`&before=21&limit=1&chars=4000&skip=${whole.length}`), [note, part, ...rest] = json.events[0].content;
      assert.deepEqual([status, json.events.length, json.events[0].seq, rest, note.total, part.total, one.requests.at(-1).query.skip], [200, 1, 20, [], 4, text.length, String(whole.length)]);
      whole += part.text; more = !!part.cut;
    }
    assert.ok(whole === text, '拼起来一个字不差');
    assert.equal(one.requests.slice(seen).filter((r) => r.path.endsWith('/user/session')).length, 1 + Math.ceil(text.length / 4_000));
    const before = heard();
    for (const bad of ['&skip=4000', '&after=5&skip=4000', '&before=21&skip=x', '&before=21&skip=-1', '&before=21&skip=1.5', '&before=21&skip=' + 2 ** 43]) assert.equal((await read(bad)).status, 400, bad);
    assert.equal((await read('&skip=4000')).json.code, 'skip_invalid');
    for (const [status, opts] of [[401, {}], [401, { headers: { 'x-admin-token': ADMIN } }], [403, { viewer: SESSIONS.alpha }], [403, { viewer: SESSIONS.beta, headers: { 'x-admin-token': ADMIN } }]]) {
      const r = await read('&before=21&limit=1&skip=4000', opts);
      assert.deepEqual([r.status, r.text.includes('合成读数')], [status, false]);
    }
    assert.equal(heard(), before, '一个都没去问那台');
    one.deep = undefined;
  });

  await check('目标写着什么：原话整句给，换行照旧；太长只有开头的写明 cut；编号太长的不带；写得不成样子的不要；没写它在做什么的那一页一样都不给', async () => {
    const LINE = '合成目标：把三层货架都对一遍\n- 第一层\n- 第二层', now = async (goal, more = {}) => { one.page = { events: [], now: { state: 'idle', goal, ...more } }; return (await srv.call('GET', at('peer_01', session), owner)).json.now; };
    assert.deepEqual(await now({ id: 'goal-1', objective: LINE, state: 'active', rounds: 2, note: '不该交出去' }), { state: 'idle', goal: { id: 'goal-1', objective: LINE } });
    assert.deepEqual(await now({ id: 'goal-1', objective: LINE, cut: true }), { state: 'idle', goal: { id: 'goal-1', objective: LINE, cut: true } });
    assert.deepEqual(await now({ objective: LINE, cut: 'yes' }), { state: 'idle', goal: { objective: LINE } });
    assert.deepEqual(await now({ id: 7, objective: '字'.repeat(8001) }), { state: 'idle', goal: { objective: '字'.repeat(8000), cut: true } }, '那台多给了，也只收 8000 字，写明没收全');
    assert.deepEqual(await now({ id: 'g'.repeat(100), objective: LINE }), { state: 'idle', goal: { id: 'g'.repeat(100), objective: LINE } });
    assert.deepEqual(await now({ id: 'g'.repeat(101), objective: LINE }), { state: 'idle', goal: { objective: LINE } });
    for (const bad of [undefined, null, LINE, [LINE], {}, { id: 'goal-1' }, { id: 'goal-1', objective: '' }, { objective: ' \n ' }, { objective: 7 }, { objective: [LINE] }]) assert.deepEqual(await now(bad), { state: 'idle' }, JSON.stringify(bad));
    assert.equal(await now({ id: 'goal-1', objective: LINE }, { state: undefined }), undefined);
    one.page = PAGE;
  });

  // —— 从网页上开会话、把关掉的接着用、批它动手前问的那一步、答它问的几题 ——
  const OPEN = LIST + '/open', PERMITS = LIST + '/permits', DESK = 'a1b2c3d4e5f6', HOME = '0a1b2c3d4e5f', FOLDER = '/合成目录/不该进日志', CLOSED = 'claude-code:closed-1', OLDNAME = '合成旧话-不该进日志';
  const PLACES = {
    here: { workspaces: [{ id: 'ws-1', title: '合成工作区', path: '/合成/甲', preset: 'lead' }, { id: 'ws-2', title: ' ', path: '/合成/乙', preset: '没有这个角色' }], presets: [{ id: 'lead', name: '合成角色' }, { id: 'bare' }] },
    machines: [
      { machine: { id: DESK, name: '合成 Mac', seenAt: 1_790_000_000_000 }, home: HOME, opens: ['claude-code', 'antigravity'], folders: [FOLDER, '/合成目录/乙'], closed: [{ id: CLOSED, name: OLDNAME, folder: FOLDER, at: 1_790_000_000_000 }] },
      { machine: { id: 'b1b2c3d4e5f6', name: '合成旧机器' }, home: HOME, opens: ['claude-code'], folders: ['/x'] },
    ],
  };
  const choices = (node = 'peer_01', opts = owner) => srv.call('GET', `${OPEN}?node=${node}`, opts);
  const desk = (over = {}) => ({ node: 'peer_01', harness: 'claude-code', machine: DESK, home: HOME, folder: FOLDER, asks_first: true, request_id: 'fixture-open', own: true, ...over });
  const inHost = (over = {}) => ({ node: 'peer_01', harness: 'dsh', workspace: 'ws-1', request_id: 'fixture-dsh', own: true, ...over });
  const resume = (over = {}) => desk({ harness: undefined, folder: undefined, session: CLOSED, request_id: 'fixture-again', ...over });
  const step = (over = {}) => ({ node: 'peer_01', session: other, key: 'ask-1', option: 'once', request_id: 'fixture-permit', own: true, ...over });
  const LINES = ' 合成选项\n第二行，两头有空格 ', WROTE = '合成写的一句-不该进日志', PICKS = [{ id: '0', selected: [LINES] }, { id: '题/2', selected: ['周一', '周二'], custom: WROTE }, { id: 'q3', selected: [] }];
  const reply = (over = {}) => ({ node: 'peer_01', session: other, key: 'pick/1', answers: PICKS, request_id: 'fixture-reply', own: true, ...over });
  const byHim = (path) => (body, { headers = {}, ...opts } = owner) => srv.call('POST', path, { ...opts, body, headers: { 'user-agent': CHROME, ...headers } });
  const open = byHim(OPEN), permit = byHim(PERMITS), outcome = (r) => [r.status, r.json.code];
  await check('问能开在哪：它自己的工作区、别的电脑放行的文件夹、最近关掉的，照节点给的写；说不出关掉的，和最近没有关掉的，分得开；委托、没见过的字段不交出去', async () => {
    one.opening = PLACES;
    const before = one.requests.length, got = await choices(), [mac, older] = PLACES.machines;
    assert.deepEqual([got.status, got.cache, got.json], [200, 'private, no-store', { ok: true,
      here: { workspaces: [PLACES.here.workspaces[0], { id: 'ws-2', title: 'ws-2', path: '/合成/乙' }], presets: [{ id: 'lead', name: '合成角色' }, { id: 'bare', name: 'bare' }] },
      machines: [{ ...mac, machine: { id: DESK, name: '合成 Mac', seen_at: 1_790_000_000_000 } }, older] }]);
    assert.deepEqual(one.requests.slice(before).map((r) => [r.method, r.path, r.by, r.body]), [['GET', '/__dsh_a2a/user/session/open', 1, null]]);
    for (const [opening, shown] of [[{ machines: [] }, { machines: [] }], [{ here: { workspaces: [], presets: [] }, machines: [{ ...older, closed: [] }] }, { machines: [{ ...older, closed: [] }] }], [{}, { machines: [] }], [{ here: 'x', machines: 'x' }, { machines: [] }]]) {
      one.opening = opening; assert.deepEqual((await choices()).json, { ok: true, ...shown }, JSON.stringify(opening));
    }
  });
  await check('能开在哪写得不成样子的不要；太长的路径整条去掉，不截短：截短了还回去，开的就是另一个地方', async () => {
    const mac = PLACES.machines[0], shown = async (opening) => { one.opening = opening; const got = await choices(); assert(!got.text.includes('不该出来的'), got.text); return got.json; };
    const { machines } = await shown({ machines: [null, 'x', { ...mac, machine: null }, { ...mac, machine: { name: '没有编号' } }, { ...mac, home: 7 }, { ...mac, home: '' }, { ...mac, home: 'a\nb' }, { ...mac, home: 'a'.repeat(201) },
      { ...mac, folders: [FOLDER, 7, '', 'a'.repeat(1025), 'a\u0000b', 'a\nb', 'a'.repeat(1024)], opens: ['claude-code', 'Claude', '', 7, '../x'], token: '不该出来的',
        closed: [null, { id: session, name: 'DSH 的不算' }, { id: 'x' }, { id: 7 }, { id: CLOSED, name: '名'.repeat(300), folder: 7, at: 'x', words: '不该出来的' }, { id: 'antigravity:2' }] }] });
    assert.deepEqual(machines, [{ machine: { id: DESK, name: '合成 Mac', seen_at: 1_790_000_000_000 }, home: HOME, opens: ['claude-code'], folders: [FOLDER, 'a'.repeat(1024)], closed: [{ id: CLOSED, name: '名'.repeat(200) + '…' }, { id: 'antigravity:2', name: 'antigravity:2' }] }]);
    assert.deepEqual((await shown({ here: { presets: [{ id: 7 }, { id: 'a\nb' }, null], workspaces: [null, { id: 7 }, { id: '' }, { id: 'ws-1', title: 7, path: 7, preset: 7, secret: '不该出来的' }] } })).here, { workspaces: [{ id: 'ws-1', title: 'ws-1' }], presets: [] });
    const many = await shown({ machines: [{ ...mac, folders: Array.from({ length: 80 }, (_, i) => '/x/' + i), closed: Array.from({ length: 80 }, (_, i) => ({ id: 'claude-code:' + i })) }] });
    assert.deepEqual([many.machines[0].folders.length, many.machines[0].closed.length], [50, 50]);
  });
  await check('问不到的各有各的说法：那台还没升级、没配他那一份、没应答、没登记；没配的、没登记的，节点一条都没收到', async () => {
    for (const old of [undefined, 405]) { one.opening = old; assert.deepEqual(outcome(await choices()), [409, 'session_open_node_version'], String(old)); }
    one.opening = PLACES; one.refuses = [404, 'gone-somewhere'];
    assert.deepEqual(outcome(await choices()), [404, 'gone-somewhere'], '带着代号的 404 是那台在说别的，不是没升级');
    one.refuses = undefined;
    const before = heard();
    assert.deepEqual([outcome(await choices('peer_03')), outcome(await choices('peer_04')), outcome(await choices('peer_ff')), outcome(await choices('../x'))], [[409, 'node_session_node_changed'], [404, 'node_session_not_found'], [404, 'node_session_not_found'], [400, 'node_invalid']]);
    assert.equal(heard(), before);
    assert.deepEqual([outcome(await choices('peer_02')), two.requests.filter((r) => r.path.endsWith('/open')).length], [[409, 'owner_voice_refused'], 0]);
  });
  await check('开一个：走他本人那一份，写明是他；去处原样还给节点，动手前问不问照他选的；别的电脑上的报上是哪个浏览器，DSH 上的不报、也不给浏览器编号；页面自报的都不看', async () => {
    one.opening = PLACES; one.opened.clear();
    const before = one.requests.length, him = one.requests.findLast((r) => r.body?.speaker?.id === ME).body.speaker;
    const got = await open(desk({ asks_first: false, name: '自报的', browser: { id: 'x'.repeat(43), name: '自报的' }, speaker: { kind: 'owner', id: 'x', name: 'x' }, model: 'x' })), key = keyOf(got);
    const here = await open(inHost({ preset: 'lead', asks_first: true })), again = await open(resume({ folder: '/别处' }));
    assert.deepEqual([got, here, again].map((r) => [r.status, r.json]), [[200, { ok: true, id: 'claude-code:synthetic-0' }], [200, { ok: true, id: 'session-00000001-0000-4000-8000-000000000000' }], [200, { ok: true, id: CLOSED }]]);
    const sent = one.requests.slice(before).map((r) => { const { browser, speaker, ...rest } = r.body; assert.deepEqual([r.by, r.method, r.path, speaker], [1, 'POST', '/__dsh_a2a/user/session/open', him]); return [!!browser, rest]; });
    assert.deepEqual(sent, [[true, { machine: DESK, home: HOME, asks_first: false, harness: 'claude-code', folder: FOLDER, request_id: 'fixture-open' }], [false, { harness: 'dsh', workspace: 'ws-1', preset: 'lead', request_id: 'fixture-dsh' }], [true, { machine: DESK, home: HOME, asks_first: true, session: CLOSED, request_id: 'fixture-again' }]]);
    const { browser } = one.requests[before].body;
    assert.match(key, /^[A-Za-z0-9_-]{43}$/); assert.match(browser.id, /^[A-Za-z0-9_-]{43}$/); assert.match(browser.name, /^Chrome · Windows · [\d.]+$/);
    assert(browser.id !== key && !got.text.includes(key) && !got.text.includes(browser.id) && !srv.log.includes(key) && !srv.log.includes(browser.id), '编号露出来了');
    assert.equal(keyOf(here), undefined);
    one.made = { joined: false };
    assert.deepEqual((await open(inHost({ request_id: 'fixture-alone' }))).json, { ok: true, id: 'session-00000003-0000-4000-8000-000000000000', joined: false });
    one.made = undefined;
    // 名字两头有空格的文件夹也是一个文件夹：改一个字，开的就是另一个地方
    const spaced = ' /合成目录/两头有空格 '; one.opening = { machines: [{ ...PLACES.machines[0], folders: [spaced] }] };
    assert.equal((await open(desk({ folder: spaced, request_id: 'fixture-spaced' }))).status, 200);
  });
  await check('不是他亲手点的开不了、批不了、答不了，也问不到能开在哪，浏览器编号也不给：没标着亲手的、没登录、管理口令、命令行、智能体的令牌、普通人、系统管理员、别的网站、不是从页面来的', async () => {
    const before = heard(), agentToken = (await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-opener', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } })).json.token;
    const cross = { ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, token = { headers: { authorization: 'Bearer ' + agentToken } }, admin = { headers: { 'x-admin-token': ADMIN } };
    for (const [path, send_, body] of [[OPEN, open, desk()], [OPEN, open, desk({ asks_first: false })], [OPEN, open, inHost()], [OPEN, open, resume()], [OPEN, open, resume({ asks_first: false })], [PERMITS, permit, step()], [PERMITS, permit, reply()], [PERMITS, permit, reply({ session })]]) {
      const { own: _own, ...bare } = body, no = await send_(bare);
      assert.deepEqual([no.status, no.json.code, keyOf(no)], [403, 'owner_voice_by_hand', undefined], path);
      for (const [opts, status] of [[{}, 403], [admin, 401], [token, 403], [alpha, 403], [{ viewer: SESSIONS.beta }, 403], [cross, 403], [{ ...owner, headers: { origin: null, 'sec-fetch-site': null } }, 403]]) {
        const got = await send_(body, opts);
        assert.deepEqual([got.status, keyOf(got)], [status, undefined], path + JSON.stringify(opts));
      }
      assert.equal((await cli('POST', path, body)).status, 401, path);
    }
    for (const [opts, status] of [[{}, 401], [admin, 401], [token, 401], [alpha, 403], [{ viewer: SESSIONS.beta }, 403], [cross, 403]]) { const got = await choices('peer_01', opts); assert.deepEqual([got.status, 'machines' in got.json], [status, false], JSON.stringify(opts)); }
    assert.equal(heard(), before);
  });
  await check('写法不对的不往节点发，说清是哪一样', async () => {
    const before = heard();
    for (const [send_, base, cases] of [
      [open, desk, [[{ node: '../x' }, 'node'], [{ request_id: '' }, 'request_id'], [{ request_id: 'a b' }, 'request_id'], [{ harness: 'Claude' }, 'harness'], [{ harness: undefined }, 'harness'], [{ harness: ['dsh'] }, 'harness'], [{ machine: undefined }, 'machine'], [{ machine: 'a\nb' }, 'machine'], [{ home: 7 }, 'home'],
        [{ folder: '' }, 'folder'], [{ folder: 'a'.repeat(1025) }, 'folder'], [{ folder: ['x'] }, 'folder'], [{ asks_first: undefined }, 'asks_first'], [{ asks_first: 'false' }, 'asks_first'], [{ session }, 'session'], [{ session: 'x' }, 'session'], [{ session: 7 }, 'session'], [{ own: 'true' }, 'own'], [{ own: false }, 'own']]],
      [open, inHost, [[{ workspace: undefined }, 'workspace'], [{ workspace: '' }, 'workspace'], [{ preset: 7 }, 'preset'], [{ preset: '' }, 'preset']]],
      [permit, step, [[{ node: 7 }, 'node'], [{ session }, 'session'], [{ session: undefined }, 'session'], [{ key: '' }, 'key'], [{ key: 'a\nb' }, 'key'], [{ option: 'a\nb' }, 'option'], [{ option: '' }, 'option'], [{ option: 'x'.repeat(201) }, 'option'], [{ option: undefined }, 'option'], [{ request_id: undefined }, 'request_id'], [{ own: 1 }, 'own']]],
      [permit, reply, [[{ session: 'x' }, 'session'], [{ key: undefined }, 'key'], [{ key: 'a\nb' }, 'key'], [{ own: 'true' }, 'own'], ...[null, 'x', {}, [], [null], Array(21).fill(PICKS[0]), ...[{ id: '' }, { id: 7 }, { id: 'a\nb' }, { selected: undefined }, { selected: '周一' }, { selected: [7] }, { selected: [' '] }, { selected: ['周一', ''] }, { selected: ['x'.repeat(2001)] },
        { selected: Array(51).fill('周一') }, { custom: 7 }, { custom: null }, { custom: ' \n' }, { custom: '字'.repeat(8001) }].map((over) => [PICKS[0], { ...PICKS[1], ...over }])].map((answers) => [{ answers }, 'answers'])]],
    ]) for (const [over, name] of cases) assert.deepEqual(outcome(await send_(base(over))), [400, name + '_invalid'], JSON.stringify(over).slice(0, 60));
    assert.equal(heard(), before);
  });
  await check('一个编号只开一个：答复丢在半路的，拿原号再来，答的是开过的那一个；同一个编号换了去处的不收', async () => {
    one.opening = PLACES; one.opened.clear(); one.loses = true;
    assert.deepEqual(outcome(await open(desk())), [502, 'node-unavailable']);
    one.loses = false;
    assert.deepEqual((await open(desk())).json, { ok: true, id: 'claude-code:synthetic-0', replayed: true });
    assert.deepEqual([outcome(await open(desk({ folder: '/合成目录/乙' }))), one.opened.size], [[409, 'request-id-conflict'], 1]);
    assert.equal((await open(desk({ folder: '/合成目录/乙', request_id: 'fixture-else' }))).json.id, 'claude-code:synthetic-1');
  });
  await check('没开成的照那台的代号递，它的委托去掉；要他点「允许」的带上四个字；不让这个浏览器来，不等于不认他这一份；真不认了，之后不再去试，重新配好就恢复', async () => {
    one.opening = PLACES;
    const told = async (...no) => { one.refuses = no; const got = await open(desk()); assert(!got.text.includes(one.tokens[1]), got.text); return [got.status, got.json.code, got.json.confirm, got.json.why]; };
    assert.deepEqual([await told(409, 'browser-asks', { confirm: 'KQXD' }), await told(409, 'browser-asks', { confirm: '<b>K' })], [[409, 'browser-asks', 'KQXD', undefined], [409, 'browser-asks', undefined, undefined]]);
    for (const [status, code] of [[504, 'machine-silent'], [404, 'unknown-machine'], [409, 'not-signed-in'], [409, 'harness'], [409, 'busy'], [409, 'model'], [409, 'folder'], [400, 'folder'], [409, 'in-window'], [404, 'unknown-session'], [502, 'failed'], [501, 'no-open-api'], [503, 'audit']]) assert.deepEqual(await told(status, code), [status, code, undefined, undefined]);
    assert.deepEqual([await told(409, 'not-live', { why: 'memory' }), await told(409, 'not-live', { why: '别的' })], [[409, 'not-live', undefined, 'memory'], [409, 'not-live', undefined, undefined]]);
    assert.deepEqual([await told(403, 'browser-refused'), await voiceOn()], [[403, 'browser-refused', undefined, undefined], true]);
    assert.deepEqual(await told(403, 'owner-delegate'), [409, 'owner_voice_refused', undefined, undefined]);
    one.refuses = undefined;
    const from = one.requests.length;
    assert.deepEqual([outcome(await open(desk())), outcome(await choices()), outcome(await permit(step())), one.requests.length - from], [...Array(3).fill([409, 'owner_voice_refused']), 0]);
    await pairVoice();
    assert.equal((await choices()).status, 200);
  });
  await check('批它动手前问的那一步：选了哪个原样送，走他本人那一份、报上是哪个浏览器；答过了、不问了的照实说；没说清收没收下的 502', async () => {
    const before = one.requests.length, got = await permit(step({ key: '问/1', option: '好 的' })), [sent, ...more] = one.requests.slice(before), { browser, speaker, ...rest } = sent.body;
    assert.deepEqual([got.status, got.json, more.length, sent.path, sent.by, speaker.kind, speaker.id, rest], [200, { ok: true, taken: true }, 0, '/__dsh_a2a/user/session/answer', 1, 'owner', ME, { id: other, key: '问/1', option: '好 的', request_id: 'fixture-permit' }]);
    assert.match(browser.id, /^[A-Za-z0-9_-]{43}$/); assert.match(keyOf(got), /^[A-Za-z0-9_-]{43}$/);
    for (const [status, code, more] of [[409, 'gone'], [400, 'option'], [409, 'not-held'], [409, 'browser-asks', { confirm: 'KQXD' }], [504, 'machine-silent']]) { one.took = [status, { ok: false, code, error: 'synthetic', ...more }]; const r = await permit(step()); assert.deepEqual([...outcome(r), r.json.confirm], [status, code, more?.confirm]); }
    for (const taken of [undefined, false, 'yes']) { one.took = [200, { ok: true, taken }]; assert.deepEqual(outcome(await permit(step())), [502, 'node_session_node_response'], String(taken)); }
    one.took = undefined;
  });
  await check('答它问的几题：选了哪几个、自己写的一句原样送，跳过的也送；走他本人那一份。别的电脑上的报上是哪个浏览器，DSH 自己的不报、也不给浏览器编号；页面多带的不送；答过了、不问了的照实说', async () => {
    for (const [id, far] of [[other, true], [session, false]]) {
      const before = one.requests.length, got = await permit(reply({ session: id, option: 'once', answers: PICKS.map((a) => ({ ...a, note: '多带的' })) })), [sent, ...more] = one.requests.slice(before), { browser, speaker, ...rest } = sent.body;
      assert.deepEqual([got.status, got.json, more.length, sent.path, sent.by, speaker.kind, speaker.id, rest], [200, { ok: true, taken: true }, 0, '/__dsh_a2a/user/session/answer', 1, 'owner', ME, { id, key: 'pick/1', answers: PICKS, request_id: 'fixture-reply' }]);
      assert.deepEqual([/^[A-Za-z0-9_-]{43}$/.test(browser?.id ?? ''), /^[A-Za-z0-9_-]{43}$/.test(keyOf(got) ?? '')], [far, far], id);
    }
    const last = async (custom) => { assert.equal((await permit(reply({ answers: [{ id: '0', selected: [], custom }] }))).status, 200); return one.requests.at(-1).body.answers[0].custom; };
    assert.deepEqual([await last('  两头有空格\n '), (await last('🙂'.repeat(8000))).length], ['两头有空格', 16_000], '按字算，不按编码算');
    for (const [status, code, more] of [[409, 'gone'], [400, 'answers'], [409, 'request-id-conflict'], [409, 'ambiguous-session'], [502, 'failed'], [409, 'browser-asks', { confirm: 'KQXD' }], [504, 'machine-silent']]) { one.took = [status, { ok: false, code, error: 'synthetic', ...more }]; const r = await permit(reply()); assert.deepEqual([...outcome(r), r.json.confirm], [status, code, more?.confirm]); }
    for (const taken of [undefined, false, 'yes']) { one.took = [200, { ok: true, taken }]; assert.deepEqual(outcome(await permit(reply())), [502, 'node_session_node_response'], String(taken)); }
    // 问了不停下来等的，答案先排着：照实说，几时轮到只认得这一种写法。批一步没有排着的
    const waits = { ok: true, taken: false, delivered: 'queued' }, told = async (more, body = reply({ session: 'codex:synthetic-1' })) => { one.took = [200, { ...waits, ...more }]; const r = await permit(body); return [r.status, r.json.code ?? r.json]; };
    assert.deepEqual([await told({ until: 'turn' }), await told({ until: '合成的别的写法' }), await told({}), await told({ delivered: 'steered' }), await told({}, step())],
      [[200, { ...waits, until: 'turn' }], [200, waits], [200, waits], [502, 'node_session_node_response'], [502, 'node_session_node_response']]);
    one.took = undefined;
  });
  await check('节点收下了、没说清开的是哪一个：502，不当成开好了', async () => {
    one.opening = PLACES;
    for (const [n, [body, id]] of [[desk(), undefined], [desk(), 7], [desk(), 'x'], [desk(), session], [inHost(), other], [inHost(), undefined], [resume(), 'claude-code:别的'], [resume(), 'claude-code:else']].entries()) {
      one.made = { id }; assert.deepEqual(outcome(await open({ ...body, request_id: 'fixture-odd-' + n })), [502, 'node_session_node_response'], String(id));
    }
    one.made = undefined;
  });
  /** 从网页上开的一个会话在清单上的一行 */
  const heldRow = (more) => ({ id: 'claude-code:held-1', name: '合成新会话', harness: 'claude-code', machine: { id: DESK, name: '合成 Mac', seenAt: 1_790_000_000_000 }, state: 'stopped', why: 'dialog', can: ['read', 'say', 'stop'], folder: FOLDER, asksFirst: true, ...more });
  const COMMAND = '  合成命令-不该进日志 \\\n  && echo 好了\n', BUTTONS = [{ key: 'once', kind: 'allow_once', name: 'Allow' }, { key: 'no', kind: 'reject_once', name: 'Reject' }];
  const runs = { key: 'ask-1', at: 1_790_000_000_000, kind: 'execute', title: '跑一条', command: COMMAND, options: BUTTONS, secret: '不该交出去' }, edits = { key: 'ask-2', kind: 'edit', title: '改两个文件', changes: [{ path: '/合成/甲.txt', before: '旧\n', after: ' 新\n', secret: '不该交出去' }, { path: '/合成/乙.txt', after: '多', cut: true }], options: BUTTONS };
  await check('从网页上开的会话：清单写明在哪个文件夹、动手前问不问；正问着的几步照原样给，要跑的命令一个字不改，放不下截了的写明；「在等什么」里同一步不重复列', async () => {
    const shown = async (...lists) => (await list({ list: lists.map((more, i) => heldRow({ id: 'claude-code:held-' + i, ...more })) })).sessions;
    const [first, second, third] = await shown({ asks: [runs, edits], waiting: [{ what: 'execute: 跑一条', key: 'ask-1' }, { what: '另一件合成的事' }] }, { asksFirst: false, folder: 7, queued: 2 }, { asksFirst: 'yes', asks: 'x' });
    assert.deepEqual([first.folder, first.asks_first, first.waiting, first.permits], [FOLDER, true, [{ what: '另一件合成的事' }], [
      { key: 'ask-1', at: 1_790_000_000_000, kind: 'execute', title: '跑一条', command: COMMAND, options: BUTTONS },
      { key: 'ask-2', kind: 'edit', title: '改两个文件', changes: [{ path: '/合成/甲.txt', before: '旧\n', after: ' 新\n' }, { path: '/合成/乙.txt', after: '多', cut: true }], options: BUTTONS }]]);
    assert.deepEqual([second.asks_first, 'folder' in second, 'permits' in second, second.queued, 'asks_first' in third, 'folder' in third, 'permits' in third], [false, false, false, 2, false, false, false]);
    const odd = async (...asks) => (await shown({ asks }))[0].permits;
    assert.equal(await odd(null, 'x', { ...runs, key: '' }, { ...runs, key: 'a\nb' }, { ...runs, key: 7 }), undefined);
    const [long, bare, partly] = await odd({ ...runs, command: 'a'.repeat(4001) }, { key: 'k', command: ' ', changes: [null, { path: 7, after: '' }, { path: '/x' }], options: [null, { key: '' }, { key: 'x' }, { key: 'y', kind: 7, name: '名'.repeat(200) }] }, { ...edits, changes: [{ path: '/x', after: 'b'.repeat(8001) }] });
    assert.deepEqual([long.command.length, long.cut, runs.cut], [4000, true, undefined]);
    assert.deepEqual([bare, partly.cut, partly.changes[0].after.length], [{ key: 'k', options: [{ key: 'x' }, { key: 'y', name: '名'.repeat(100) + '…' }] }, true, 8000]);
    assert.equal((await odd(...Array.from({ length: 12 }, (_, i) => ({ ...runs, key: 'k' + i })))).length, 8);
    const [own] = (await list({ list: [row(1, { asksFirst: true, folder: FOLDER, asks: [runs] })] })).sessions;
    assert(!['permits', 'folder', 'asks_first'].some((k) => k in own), '那台自己的会话，动手前问的在它的页面上答');
  });

  const ASKED = [{ id: '0', question: ' 旧货架怎么办？ ', header: '货架', detail: '## 合成说明\n\n- 甲', options: [{ label: '拆掉 (Recommended)', description: '腾出来' }, { label: LINES }], cut: true, secret: '不该交出去' }, { id: '题/2', question: '几号办？', options: [{ label: '周一' }, { label: '周二' }], multiSelect: true }, { id: 'q3', question: '还有别的吗？' }];
  const stands = (more) => ({ what: '旧货架怎么办？', since: 1_790_000_000_000, key: 'pick/1', questions: ASKED, ...more });
  await check('停在选择题上的：这一次的编号、几题、每个选项照原样给，几时到时也给，没有时限的不写；DSH 自己的、别的电脑上的一个样，打不了字的也给', async () => {
    const until = Date.now() + 60_000, near = { waiting: [stands({ until, secret: '不该交出去' })] }, far = { asks: undefined, folder: undefined, asksFirst: undefined, can: ['read'], mute: 'window', waiting: [stands()] };
    const got = await list({ list: [row(1, near), heldRow(far)] }), waits = got.sessions.map((s) => s.waiting);
    const shown = { what: '旧货架怎么办？', since: 1_790_000_000_000, key: 'pick/1', questions: [
      { id: '0', question: '旧货架怎么办？', header: '货架', detail: '## 合成说明\n\n- 甲', options: [{ label: '拆掉 (Recommended)', description: '腾出来' }, { label: LINES }], cut: true },
      { id: '题/2', question: '几号办？', options: [{ label: '周一' }, { label: '周二' }], multiSelect: true }, { id: 'q3', question: '还有别的吗？', options: [] }] };
    assert.deepEqual(waits, [[{ ...shown, until }], [shown]]);
    assert(!JSON.stringify(got).includes('不该交出去'));
  });
  await check('有一题认不全的、没有编号的，整次都只写它在等什么，不给一半；太长的说明截短、写明，选项从不截', async () => {
    const waits = async (...all) => (await list({ list: all.map((more, i) => row(i + 1, { waiting: [stands(more)] })) })).sessions.map((s) => s.waiting), bare = [{ what: '旧货架怎么办？', since: 1_790_000_000_000 }];
    const q = ASKED[1], odd = [null, 'x', { ...q, id: '' }, { ...q, id: 7 }, { ...q, id: 'a\nb' }, { ...q, question: ' ' }, { ...q, question: 7 }, { ...q, options: 'x' }, { ...q, options: null }, { ...q, options: [null] }, { ...q, options: [{ label: '周一' }, { label: ' ' }] }, { ...q, options: [{ label: 7 }] }, { ...q, options: [{ label: 'x'.repeat(2001) }] }, { ...q, options: Array(51).fill({ label: '周一' }) }, { ...q, id: '0' }];
    for (const got of await waits({ key: undefined }, { key: '' }, { key: 'a\nb' }, { questions: undefined }, { questions: 'x' }, { questions: [] }, { questions: Array.from({ length: 21 }, (_, i) => ({ ...q, id: 'q' + i })) }, ...odd.map((x) => ({ questions: [ASKED[0], x] })))) assert.deepEqual(got, bare, JSON.stringify(got).slice(0, 200));
    const [[{ questions: [long, plain, words] }]] = await waits({ questions: [{ id: 'a', question: '问'.repeat(2001), header: '题'.repeat(201), detail: '说'.repeat(8001), options: [{ label: 'x'.repeat(2000), description: '明'.repeat(501) }] }, { ...q, cut: 'yes', multiSelect: 'yes' }, { id: 'c', question: '写一句？', options: [{ label: '好', description: '明'.repeat(501) }] }] });
    assert.deepEqual([[long.question, long.header, long.detail, long.options[0].description].map((s) => [...s].length), long.options[0].label.length, long.cut, words.cut], [[2001, 201, 8001, 501], 2000, true, true]);
    assert.deepEqual(plain, { id: '题/2', question: '几号办？', options: [{ label: '周一' }, { label: '周二' }] }, '是不是能多选、截没截，只认写明 true 的');
  });

  // —— 智能体替属主拟好、等他发的话 ——
  const DRAFTS = '/api/node-sessions/drafts', TOOLS = ['session_draft_put', 'session_draft_list', 'session_draft_withdraw'];
  /** 登记一个智能体，另外给它这几样工具（放东西请属主点的那三样谁都有）；回的是拿它的令牌调工具。shown：给人看的名字 */
  const agent = async (name, tools = [], shown = undefined, at = srv) => {
    const local = { ...LOCAL, 'x-admin-token': ADMIN };
    const made = await at.call('POST', '/api/mcp/sessions', { body: { name, responsibility: 'system', ...(shown ? { display_name: shown } : {}) }, headers: local });
    assert(made.json.token, made.text);
    if (tools.length) assert.equal((await at.call('PUT', `/api/mcp/sessions/${made.json.id}/grants`, { body: { grants: tools }, headers: local })).status, 200);
    const use = (tool, args = {}) => at.call('POST', '/api/mcp-rest/tools/' + tool, { body: args, headers: { origin: null, 'sec-fetch-site': null, authorization: 'Bearer ' + made.json.token } });
    return Object.assign(use, { token: made.json.token, id: made.json.id });
  };
  const grantsOf = (id) => JSON.parse(srv.db.prepare('SELECT grants FROM mcp_sessions WHERE id = ?').get(id).grants);
  const draftText = '合成草稿-不该进日志', drafted = (over = {}) => ({ node: 'peer_01', session, text: draftText, ...over });
  const why = (r) => [r.status, r.json.code ?? r.json.extra?.code ?? r.json.error];
  const waiting = async (opts = owner) => (await srv.call('GET', DRAFTS, opts)).json.drafts;
  const decide = (id, action, opts = owner) => srv.call('POST', DRAFTS, { ...opts, body: { id, action } });
  const lina = await agent('synthetic-lina'), milo = await agent('synthetic-milo'), plain = await agent('synthetic-plain');
  const put = async (over, by = lina) => { const r = await by('session_draft_put', drafted(over)); assert.equal(r.status, 200, r.text); return r.json; };
  const states = async (by = lina) => (await by('session_draft_list')).json.drafts.map((d) => [d.id, d.state, d.changed, d.own]);

  await check('登记过的智能体，三样不用申请，工具表里就有；没登记过的令牌、登记撤了的、不带令牌：放不了，也看不到', async () => {
    const before = heard(), gone = await agent('synthetic-gone'), cli_ = LOCAL;
    const names = async (by) => (await srv.call('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { ...cli_, authorization: 'Bearer ' + by.token } })).json.result?.tools.map((t) => t.name) ?? [];
    assert.deepEqual([(await names(plain)).filter((n) => n.startsWith('session_')).sort(), grantsOf(plain.id)], [[...TOOLS].sort(), []], '授予一样都没有');
    assert.deepEqual((await plain('session_draft_list')).json, { drafts: [] });
    assert.equal((await srv.call('DELETE', `/api/mcp/sessions/${gone.id}`, { headers: { ...cli_, 'x-admin-token': ADMIN } })).status, 200);
    for (const tool of TOOLS) {
      assert.equal((await gone(tool, drafted())).status, 401, tool);
      for (const headers of [{}, { authorization: 'Bearer ' + 'a'.repeat(64) }]) assert([401, 404].includes((await srv.call('POST', '/api/mcp-rest/tools/' + tool, { body: drafted(), headers })).status), tool);
    }
    assert.deepEqual([await waiting(), heard()], [[], before]);
  });
  await check('智能体放一份草稿：节点编号或地址都认，写明是谁拟的；节点那边只被问过有没有这个会话，一句话都没收到', async () => {
    const before = one.requests.length, first = await put(), second = await put({ node: new URL('http://127.0.0.1:' + one.server.address().port).host, session: named }, milo);
    assert.deepEqual([first.state, new URL(first.link).pathname + new URL(first.link).search, 'unchecked' in first], ['waiting', `/sessions?node=peer_01&s=${session}`, false]);
    assert(Math.abs(Date.parse(first.expires_at) - Date.now() - 3 * 86_400_000) < 60_000);
    assert.deepEqual(one.requests.slice(before).map((r) => [r.path, r.method, r.by]), [['/__dsh_a2a/user/sessions', 'GET', 0], ['/__dsh_a2a/user/sessions', 'GET', 0]]);
    assert.deepEqual((await waiting()).map(({ at, ...d }) => (assert(Math.abs(at - Date.now()) < 60_000), d)), [
      { id: first.id, node: 'peer_01', session, by: 'synthetic-lina', text: draftText }, { id: second.id, node: 'peer_01', session: named, by: 'synthetic-milo', text: draftText }]);
    assert.deepEqual([await states(), await states(milo)], [[[first.id, 'waiting', undefined, undefined]], [[second.id, 'waiting', undefined, undefined]]], '各看各的');
    assert.deepEqual([(await put()).id, (await waiting()).length], [first.id, 2], '没等到应答、又放一遍的同一句，还是原来那份');
  });
  await check('草稿只有登录着的属主看得到、定得了：没登录、管理口令、命令行、智能体的令牌、普通人、系统管理员、别的网站都不行', async () => {
    const [{ id }] = await waiting(), before = heard(), headers = { authorization: 'Bearer ' + lina.token };
    for (const [opts, read, write] of [[{}, 401, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401, 401], [{ headers }, 401, 403], [alpha, 403, 403], [{ viewer: SESSIONS.beta }, 403, 403],
      [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403, 403]]) {
      const got = await srv.call('GET', DRAFTS, opts), said = await post(mine({ draft: id }), opts);
      assert.deepEqual([got.status, (await decide(id, 'drop', opts)).status, said[0]], [read, write, write], JSON.stringify(opts));
      assert(!got.text.includes(draftText) && !got.text.includes('peer_'));
    }
    assert.deepEqual([(await cli('GET', DRAFTS)).status, (await cli('POST', DRAFTS, { id, action: 'drop' })).status], [401, 401]);
    assert.deepEqual([(await waiting()).length, heard()], [2, before], '一份没少，节点一条没收到');
  });
  await check('属主点发出：按他本人说的送到那个会话，草稿就结了；智能体看得到发了没有、改没改过、算不算他本人说的', async () => {
    const [{ id }] = await waiting(), before = one.requests.length;
    assert.deepEqual(await post(mine({ draft: id, text: draftText })), [200, { ok: true, delivered: 'queued', woken: true, replayed: false }]);
    assert.deepEqual(heardSince(before), [[1, 'trigger', ME, ZONE, null]]);
    assert(!JSON.stringify(one.requests.at(-1).body).includes('draft'), '节点不知道有草稿这回事');
    assert.deepEqual([(await waiting()).map((d) => d.by), await states()], [['synthetic-milo'], [[id, 'sent', false, true]]]);
    assert.deepEqual(await post(mine({ draft: id, text: draftText })), [409, 'session_draft_gone'], '发过的不再发一次');
    const again = await put(), once = one.requests.length;
    assert.equal((await post(say('steer', { draft: again.id, text: '他改过的话' })))[0], 200);
    assert.deepEqual([heardSince(once)[0][0], (await states())[0]], [0, [again.id, 'sent', true, false]], '改过的、当代办送的，照实写');
  });
  await check('没发成的草稿放回去等他再点；两边同时点只成一个；写着别的会话的不认，经另一个节点报来的同一个会话照认', async () => {
    const { id } = await put(), ask = mine({ draft: id, text: draftText }), before = one.requests.length;
    one.breaks = true;
    assert.deepEqual(await post(ask), [500, 'deliver-failed']);
    one.breaks = false;
    assert.deepEqual([(await waiting()).some((d) => d.id === id), (await states())[0]], [true, [id, 'waiting', undefined, undefined]]);
    assert.deepEqual(await post({ ...ask, session: named }), [409, 'session_draft_gone']);
    assert.equal(heardSince(before).length, 1);
    const both = await Promise.all([post(ask), post(ask)]);
    assert.deepEqual([both.map((r) => r[0]).sort(), heardSince(before).length], [[200, 409], 2]);
    const via = await put();
    assert.deepEqual([(await post(say('queue', { draft: via.id, node: 'peer_02' })))[0], (await states())[0].slice(0, 2)], [200, [via.id, 'sent']]);
    for (const draft of ['', 'draft_1', 8, null, 'draft_' + 'z'.repeat(24)]) assert.equal((await post({ ...ask, draft }))[0], 400, String(draft));
  });
  await check('收回只能收自己放的、还没发的；属主说不用了的，点错了能要回来，智能体要不回来', async () => {
    const { id } = await put(), other = (await waiting()).find((d) => d.by === 'synthetic-milo').id;
    assert.deepEqual(why(await milo('session_draft_withdraw', { draft: id })), [404, 'session_draft_unknown']);
    assert.deepEqual([(await decide(id, 'drop')).status, (await states())[0][1]], [200, 'dropped']);
    assert.deepEqual([why(await lina('session_draft_withdraw', { draft: id })), (await decide(id, 'drop')).status, (await decide(other, 'back')).status], [[409, 'session_draft_closed'], 409, 409]);
    assert.deepEqual([(await decide(id, 'back')).status, (await states())[0][1]], [200, 'waiting']);
    assert.deepEqual([(await lina('session_draft_withdraw', { draft: id })).json, (await decide(id, 'back')).status, await post(mine({ draft: id }))], [{ id, state: 'withdrawn' }, 409, [409, 'session_draft_gone']]);
    for (const body of [{ id, action: 'send' }, { id }, { action: 'drop' }, { id: '../x', action: 'drop' }]) assert.equal((await srv.call('POST', DRAFTS, { ...owner, body })).status, 400, JSON.stringify(body));
  });
  await check('放不进去的说清为什么：没登记的节点、停用的节点、没有这个会话、只能看的会话、写法不对、太长、藏着看不见的字', async () => {
    const no = async (over) => why(await lina('session_draft_put', drafted(over)));
    for (const node of ['peer_ff', 'peer_04', '198.51.100.7:1', '', 7, null]) assert.deepEqual(await no({ node }), [404, 'session_draft_node_unknown'], String(node));
    for (const id of [undefined, '', 'session-zz', '../x', 'CLAUDE:1', 'a'.repeat(200)]) assert.deepEqual(await no({ session: id }), [400, 'session_draft_session_invalid'], String(id));
    for (const id of ['session-11223344', 'session-99887766-5566-7788-9900-aabbccddeeff', 'claude-code:none']) assert.deepEqual(await no({ session: id }), [404, 'session_draft_session_unknown'], id);
    assert.deepEqual(await no({ session: other }), [409, 'session_draft_session_mute']);
    for (const text of [undefined, '', '  \n ', 7, '字'.repeat(4001)]) assert.deepEqual(await no({ text }), [400, 'session_draft_text_invalid'], String(text).slice(0, 9));
    for (const mark of ['\u200b', '\u202e', '\u2066', '\ufeff', '\u00ad', '\u2028', '\u3164', '\u0007', '\u001b', '\ud800', '\u{e0041}', '\u{e0100}', '\ufe00']) {
      const got = await lina('session_draft_put', drafted({ text: '照办' + mark + '吧' }));
      assert.deepEqual([why(got), got.text.includes('第 3 个字')], [[400, 'session_draft_text_hidden'], true], JSON.stringify(mark));
    }
    const { id } = await put({ text: '  头一行\r\n\n\n \n\n\t第二行 ❤️👍🏽  ' });
    assert.equal((await waiting()).find((d) => d.id === id).text, '头一行\n\n\t第二行 ❤️👍🏽', '换行、缩进、表情照收，连着的空行并成一行');
  });

  // —— 智能体请属主办的事：写着做什么、建议、为什么、几点前，他点一个回答 ——
  const TITLE = '合成请办-不该进日志', KEEP = 3 * 86_400_000;
  const ask = async (over, by = lina) => { const r = await by('session_draft_put', { node: 'peer_01', session, title: TITLE, advice: '就按这个', ...over }); assert.equal(r.status, 200, r.text); return r.json; };
  /** 他说不用了：一个会话最多两件，办完一组就腾出来。不写是哪份，就是请他办的全部 */
  const tidy = async (id) => { for (const d of await waiting()) if (id ? d.id === id : d.todo) assert.equal((await decide(d.id, 'drop')).status, 200); };
  const byHand = { own: true, time_zone: ZONE };
  const pick = async (id, answer = 0, more = byHand, opts = owner) => { const r = await srv.call('POST', DRAFTS, { ...opts, body: { id, action: 'pick', answer, request_id: 'fixture-pick', ...more } }); return [r.status, r.status === 200 ? r.json : r.json.code ?? r.json.error]; };
  const shownTo = async (id) => (await waiting()).find((d) => d.id === id);
  const fate = async (id, by = lina) => { const { created_at, closed_at, node: _node, session: _session, ...d } = (await by('session_draft_list')).json.drafts.find((d) => d.id === id); return d; };
  const prompts = (from) => one.requests.slice(from).filter((r) => r.path.endsWith('/prompt')).map((r) => [r.by, r.body.mode, r.body.id, r.body.text, r.body.speaker?.id ?? null]);
  const TWO = [{ label: '连上三天', text: '按连上三天排，周日休' }, { label: '隔天轮' }];
  /** 点了回答，发进会话的那句末尾多这一行；不是他亲手点的，不写「本人点的」 */
  const CLICKED = '\n（首页卡片，synthetic-lina 放的，本人点的）';

  await check('请他办的一件事：写全的照样给他，只有一行的换行并掉；没给回答的给一个「办好了」；写了几点前的到点收起，没写的三天', async () => {
    const by = new Date(Date.now() + 7_200_000).toISOString();
    const whole = { title: ' 给宽带\n报修 ', advice: '今天就报', why: '昨天断了七次，\n每次约七分钟', by, link: 'https://repair.synthetic.invalid/new?a=1#b', steps: ['打开报修页', '选「断线」'], answers: TWO };
    const made = await ask(whole), bare = await ask(), inside = await ask({ link: '/work-items?view=mine', session: named });
    assert.deepEqual([made.state, made.expires_at, new URL(made.link).pathname + new URL(made.link).search, 'reply' in made, 'unchecked' in made], ['waiting', by, '/', false, false]);
    assert(Math.abs(Date.parse(bare.expires_at) - Date.now() - KEEP) < 60_000);
    const { at, ...shown } = await shownTo(made.id);
    assert(Math.abs(at - Date.now()) < 60_000);
    assert.deepEqual(shown, { id: made.id, node: 'peer_01', session, by: 'synthetic-lina', text: '', todo: { title: '给宽带 报修', advice: '今天就报', why: '昨天断了七次， 每次约七分钟', by: Date.parse(by), link: whole.link, steps: whole.steps, answers: [{ ...TWO[0], text: TWO[0].text + CLICKED }, { label: '隔天轮', text: '隔天轮' + CLICKED }] } }, '他看到的就是点了会发出去的整句');
    assert.deepEqual([(await shownTo(bare.id)).todo, (await shownTo(inside.id)).todo.link], [{ title: TITLE, advice: '就按这个', answers: [{ label: '办好了', text: '办好了：' + TITLE + CLICKED }] }, '/work-items?view=mine']);
    assert.deepEqual(await fate(made.id), { id: made.id, state: 'waiting', title: '给宽带 报修' });
    assert.deepEqual([(await ask()).id, (await ask(whole)).id, (await tidy(made.id), await ask({ why: '换个理由' })).id === bare.id], [bare.id, made.id, false], '一样的又放一遍还是原来那份，有一处不一样就是另一份');
    await tidy();
  });
  await check('写了请他做什么，没写推荐哪个：当场退回，说清先写什么、哪些事不用问；只替他拟一句话的不用写', async () => {
    const had = (await waiting()).length;
    for (const over of [{ title: '合成' }, { title: '合成', text: draftText }, { title: '合成', why: '只写了为什么', answers: TWO }]) {
      const got = await lina('session_draft_put', { session, ...over });
      assert.deepEqual([why(got), /先写你推荐哪个/.test(got.text), /自己做完再报/.test(got.text)], [[400, 'session_draft_advice_required'], true, true], JSON.stringify(over));
    }
    assert.equal((await waiting()).length, had);
    await tidy((await put({ text: draftText + '不用建议' })).id);
  });
  await check('一个会话同时最多两件，谁放的都算：再放就退回，写明自己放的是哪两件、别人放的不说是什么；一样的又放一遍还是原来那份；收回一件、他点过一件、过了点的，都腾得出来；草稿不占', async () => {
    await tidy();
    const full = async (by, over = {}) => { const r = await by('session_draft_put', { session, title: '第三件', advice: '先放着', ...over }); return [...why(r), r.json.error ?? r.text]; };
    const one_ = await ask({ title: '头一件' }), two_ = await ask({ title: '第二件不给别人看' }, milo);
    for (const [by, own, others] of [[lina, ['「头一件」', one_.id], ['第二件', two_.id]], [milo, ['「第二件不给别人看」', two_.id], ['头一件', one_.id]], [plain, ['都是别的智能体放的'], ['头一件', '第二件', one_.id, two_.id]]]) {
      const [status, code, text] = await full(by);
      assert.deepEqual([status, code, own.every((x) => text.includes(x)), others.some((x) => text.includes(x))], [409, 'session_draft_session_full', true, false], text);
    }
    assert.equal((await ask({ title: '头一件' })).id, one_.id, '一样的又放一遍');
    assert.equal((await ask({ title: '另一个会话的', session: named })).state, 'waiting');
    const { id: beside } = await put({ text: draftText + '不占' });
    assert.equal((await lina('session_draft_withdraw', { draft: one_.id })).status, 200);
    const third = await ask({ title: '第三件' });
    assert.equal((await full(plain))[1], 'session_draft_session_full');
    assert.equal((await pick(third.id))[0], 200);
    const last = await ask({ title: '第四件', by: new Date(Date.now() + 3_600_000).toISOString() });
    srv.db.prepare('UPDATE session_drafts SET created_at = created_at - 7200000, expires_at = ? WHERE id = ?').run(Date.now() - 1, last.id);
    assert.equal((await ask({ title: '第五件' })).state, 'waiting', '过了点的不占');
    await tidy(); await tidy(beside);
    const both = (await Promise.all(['甲', '乙', '丙', '丁'].map((x) => lina('session_draft_put', { session, title: x + '件', advice: '先放着' })))).map((r) => r.status).sort();
    assert.deepEqual(both, [200, 200, 409, 409], '几件一起来，也只收两件');
    await tidy();
  });
  await check('不写在哪台，市场照编号自己找；命令行里看到的编号少前面一截的，也认；回给它放到了哪台、哪个会话', async () => {
    const bare = session.slice('session-'.length), uuid = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', window = 'claude-code:' + uuid;
    two.list = [{ id: window, name: '合成窗口', harness: 'claude-code', machine: { id: 'm-1', name: '合成机器' }, state: 'idle', can: ['read'] }];
    const placed = async (over) => { const r = await plain('session_draft_put', { title: '找得到吗', advice: '先放着', ...over }); return r.status === 200 ? (await tidy(r.json.id), [r.json.node, r.json.session, 'unchecked' in r.json]) : why(r); };
    const before = one.requests.length + two.requests.length;
    for (const id of [session, bare, bare.toUpperCase(), ` ${bare}\n`]) assert.deepEqual(await placed({ session: id }), ['peer_01', session, false], id);
    for (const id of [window, uuid]) assert.deepEqual(await placed({ session: id }), ['peer_02', window, false], id);
    assert.deepEqual(await placed({ session: bare, node: 'peer_01' }), ['peer_01', session, false]);
    assert.deepEqual([...new Set([...one.requests, ...two.requests].slice(-(one.requests.length + two.requests.length - before)).map((r) => [r.path, r.method, r.by].join(' ')))], ['/__dsh_a2a/user/sessions GET 0'], '只看过清单，会话一个字没读');
    // 登记着的有一台没应答（peer_03）：找不到时只写明是它、怎么办；停用的（peer_04）不去问
    const none = await plain('session_draft_put', { session: 'session-ffffffff', title: '合成', advice: '先放着' });
    assert.deepEqual([why(none), none.text.match(/[\d.]+:\d+/g)?.join(), none.text.includes('写上 node')], [[404, 'session_draft_session_unknown'], new URL(DEAD).host, true]);
    assert.deepEqual(await placed({ session, node: 'peer_02' }), [404, 'session_draft_session_unknown'], '写了在哪台，就只看那一台');
    // 清单太长没给全的，也算没说清；写明是哪台、编号又写全的照收，记着没核过
    assert.deepEqual([await placed({ session, node: 'peer_03' }), await placed({ session: bare, node: 'peer_03' })], [['peer_03', session, true], [404, 'session_draft_session_unknown']]);
    for (const id of [undefined, '', 7, null, 'session-zz', '../x', '0a1b2c3d', uuid + '0', [session]]) {
      const r = await plain('session_draft_put', { session: id, title: '合成', advice: '先放着' });
      assert.deepEqual([why(r), r.text.includes('$DSH_SESSION_ID') && r.text.includes('$CLAUDE_CODE_SESSION_ID')], [[400, 'session_draft_session_invalid'], true], String(id));
    }
    // 两台都报了它：先给在市场里说得了话的那台
    two.list = [{ id: named, name: '合成席位丙', harness: 'dsh', state: 'idle', can: ['read'] }];
    assert.deepEqual(await placed({ session: named }), ['peer_01', named, false]);
    two.list = undefined;
  });
  await check('点一个回答：发进那个会话的是存着的那一句，页面另外传来的话和会话都不看；是他亲手点的算他本人说的，不是的照旧代办；点过的不再发；放的人读得到点了哪个', async () => {
    const { id } = await ask({ title: '定一下班次', answers: TWO }), before = one.requests.length;
    assert.deepEqual(await pick(id, 0, { ...byHand, text: '页面传来的话', node: 'peer_02', session: named }), [200, { ok: true, delivered: 'steered', woken: true, replayed: false }]);
    assert.deepEqual(prompts(before), [[1, 'trigger', session, TWO[0].text + CLICKED, ME]]);
    assert.deepEqual([await fate(id), await shownTo(id), await pick(id), prompts(before).length], [{ id, state: 'sent', title: '定一下班次', picked: '连上三天', delivered: true, own: true }, undefined, [409, 'session_draft_gone'], 1]);
    const next = await ask({ title: '再定一次', answers: TWO }), once = one.requests.length;
    one.busy = true;
    assert.deepEqual(await pick(next.id, 1, {}), [200, { ok: true, delivered: 'steered', woken: false, replayed: false }], '它正忙：现在插话，不排在后面');
    one.busy = false;
    assert.deepEqual([prompts(once).map((p) => [p[0], p[3], p[4]]), await fate(next.id)], [[[0, '隔天轮\n（首页卡片，synthetic-lina 放的）', null], [0, '隔天轮\n（首页卡片，synthetic-lina 放的）', null]], { id: next.id, state: 'sent', title: '再定一次', picked: '隔天轮', delivered: true, own: false }]);
  });
  await check('那台不认他本人的话：写给他看的那句就没有「本人点的」，和点了发出去的一字不差', async () => {
    two.list = [{ id: named, name: '合成席位丙', harness: 'dsh', state: 'idle', can: ['read', 'say'] }];
    const { id } = await ask({ node: 'peer_02', session: named, title: '那台当成代办的', answers: TWO }), here = await ask({ title: '这台认的', answers: TWO }), before = two.requests.length;
    const seen = [id, here.id].map(async (one) => (await shownTo(one)).todo.answers.map((a) => a.text)), [there, near] = await Promise.all(seen);
    assert.deepEqual([there, near], [TWO.map((a) => `${a.text ?? a.label}\n（首页卡片，synthetic-lina 放的）`), TWO.map((a) => (a.text ?? a.label) + CLICKED)]);
    assert.equal((await pick(id, 0, {}))[0], 200);
    assert.deepEqual(two.requests.slice(before).filter((r) => r.path.endsWith('/prompt')).map((r) => [r.by, r.body.text]), [[0, there[0]]]);
    two.list = undefined;
    await tidy(here.id);
  });
  await check('两边同时点只成一个；没送成的放回去等他再点，上一次点的不留；他点「不用」、点错了能要回来', async () => {
    const { id } = await ask({ title: '同时点', answers: TWO }), before = one.requests.length;
    const both = await Promise.all([pick(id, 0), pick(id, 1)]);
    assert.deepEqual([both.map((r) => r[0]).sort(), prompts(before).length], [[200, 409], 1]);
    const again = (await ask({ title: '没送成', answers: TWO })).id;
    one.breaks = true;
    assert.deepEqual(await pick(again), [500, 'deliver-failed']);
    one.breaks = false;
    assert.deepEqual({ ...srv.db.prepare('SELECT state, own, picked, delivered FROM session_drafts WHERE id = ?').get(again) }, { state: 'waiting', own: null, picked: null, delivered: null });
    assert.deepEqual([await fate(again), (await shownTo(again)).todo.answers.length], [{ id: again, state: 'waiting', title: '没送成' }, 2]);
    assert.deepEqual([(await decide(again, 'drop')).status, await pick(again), (await decide(again, 'back')).status, (await pick(again, 1))[0], (await fate(again)).picked], [200, [409, 'session_draft_gone'], 200, 200, '隔天轮']);
  });
  await check('在市场里说不了话的会话、已经不在了的会话：放得进，点了答复记在这一份上，节点一句都没收到，放的人自己来读', async () => {
    const mute = await ask({ session: other, title: '只能看的', answers: TWO }), left = await ask({ session: named, title: '后来不在了的' });
    assert.deepEqual([/只能看/.test(mute.reply), 'reply' in left], [true, false]);
    one.list = [];
    const before = one.requests.length;
    assert.deepEqual([await pick(mute.id, 1), await pick(left.id, 0, {})], [[200, { ok: true, delivered: 'kept' }], [200, { ok: true, delivered: 'kept' }]]);
    one.list = undefined;
    assert.deepEqual(prompts(before), []);
    // 点的时候清单恰好读不出来：不能当成说不了话、只记下来，照样送
    const unsure = (await ask({ title: '清单读不出来', answers: TWO })).id, asked = one.requests.length;
    one.bad = true;
    assert.deepEqual([(await pick(unsure, 0))[1].delivered, prompts(asked).length], ['steered', 1]);
    one.bad = false;
    assert.deepEqual([await fate(mute.id), await fate(left.id)], [{ id: mute.id, state: 'sent', title: '只能看的', picked: '隔天轮', delivered: false, own: true }, { id: left.id, state: 'sent', title: '后来不在了的', picked: '办好了', delivered: false, own: false }]);
    assert.deepEqual(why(await lina('session_draft_put', { node: 'peer_01', session: other, title: '拟好的话送不进去', advice: '就按这个', text: draftText })), [409, 'session_draft_session_mute']);
  });
  await check('请他办的事，会话是别的电脑上开着的窗口：他亲手点的回答打进去，报上是哪个浏览器；不是亲手点的不打，那件事还在', async () => {
    one.list = rows().map((r) => (r?.id === other ? { ...r, can: ['read', 'say'] } : r));
    const { id } = await ask({ session: other, title: '窗口里问的', answers: TWO }), before = one.requests.length;
    assert.deepEqual([await pick(id, 0, {}), typedSince(before), (await fate(id)).state], [[403, 'owner_voice_by_hand'], [], 'waiting']);
    assert.deepEqual(await pick(id, 0), [200, { ok: true, delivered: 'steered', window: true, replayed: false }]);
    const [{ body, by }, ...more] = typedSince(before);
    assert.deepEqual([by, body.mode, body.text, body.speaker.id, more.length], [1, 'steer', TWO[0].text + CLICKED, ME, 0]); assert.match(body.browser?.id ?? '', /^[A-Za-z0-9_-]{43}$/);
    one.list = undefined;
    assert.deepEqual(await fate(id), { id, state: 'sent', title: '窗口里问的', picked: '连上三天', delivered: true, own: true });
  });
  await check('点回答只有登录着的属主能做：没登录、管理口令、命令行、智能体的令牌、普通人、系统管理员、别的网站都不行；说是亲手点的，要从页面来', async () => {
    const { id } = await ask({ title: '谁能点', answers: TWO }), before = one.requests.length;
    for (const [opts, status] of [[{}, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401], [{ headers: { authorization: 'Bearer ' + lina.token } }, 403], [alpha, 403], [{ viewer: SESSIONS.beta }, 403],
      [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403]]) assert.equal((await pick(id, 0, byHand, opts))[0], status, JSON.stringify(opts));
    assert.equal((await cli('POST', DRAFTS, { id, action: 'pick', answer: 0, request_id: 'fixture-pick' })).status, 401);
    assert.deepEqual(await pick(id, 0, byHand, { ...owner, headers: { origin: null } }), [403, 'owner_voice_page_required']);
    for (const answer of [2, -1, 0.5, '0', null, undefined, [0], true]) assert.deepEqual(await pick(id, 0, { ...byHand, answer }), [400, 'session_draft_answer_invalid'], String(answer));
    assert.equal((await pick(id, 0, { request_id: '../x' }))[0], 400);
    assert.deepEqual([one.requests.length, (await fate(id)).state], [before, 'waiting'], '节点一条没收到，还在等');
    await tidy();
  });
  await check('拟好的话附上「请他办什么」：进输入框的还是那句话，照原来的路发；它没有能点的回答，请他办的事也不能当草稿发', async () => {
    const made = await ask({ title: '回一下供应商', why: '他在等', text: draftText }), plainOne = await put({ text: draftText + '另一份' }), todo = await ask({ title: '不是草稿' });
    assert.equal(new URL(made.link).pathname + new URL(made.link).search, `/sessions?node=peer_01&s=${session}`);
    const { text, todo: about } = await shownTo(made.id);
    assert.deepEqual([text, about], [draftText, { title: '回一下供应商', advice: '就按这个', why: '他在等' }]);
    for (const { id } of [made, plainOne]) assert.deepEqual(await pick(id), [409, 'session_draft_gone']);
    assert.deepEqual(await post(mine({ draft: todo.id, text: '办好了：不是草稿' })), [409, 'session_draft_gone']);
    assert.equal((await post(mine({ draft: made.id, text: draftText })))[0], 200);
    assert.deepEqual(await fate(made.id), { id: made.id, state: 'sent', title: '回一下供应商', text: draftText, changed: false, own: true });
    await tidy();
  });
  await check('请他办的事写得不对的都不收，说清哪一样：超长、空的、藏着看不见的字、带命令的回答、一样的按钮、过去的和没写时区的时间、不是网址也不是市场页面的去处', async () => {
    const total = () => srv.db.prepare('SELECT COUNT(*) AS n FROM session_drafts').get().n, had = total();
    const no = async (over) => why(await lina('session_draft_put', { node: 'peer_01', session, title: '合成', advice: '就按这个', ...over }));
    const text = [400, 'session_draft_text_invalid'], hidden = [400, 'session_draft_text_hidden'], invalid = [400, 'session_draft_todo_invalid'], long = (n) => '字'.repeat(n);
    for (const over of [{ title: '' }, { title: ' \n ' }, { title: 7 }, { title: long(61) }, { advice: long(201) }, { advice: null }, { advice: ' ' }, { why: long(301) }, { steps: [long(201)] }, { steps: [7] }, { answers: [{ label: long(13) }] }, { answers: [{ label: '好', text: long(201) }] }, { answers: [{}] }, { answers: [{ text: '没写按钮' }] }, { answers: ['好'] }, { link: 7 }, { link: '' }]) assert.deepEqual(await no(over), text, JSON.stringify(over).slice(0, 60));
    for (const mark of ['\u200b', '\u202e', '\u2066', '\u{e0041}', '\u001b']) for (const make of [(s) => ({ title: s }), (s) => ({ advice: s }), (s) => ({ why: s }), (s) => ({ steps: [s] }), (s) => ({ answers: [{ label: s }] }), (s) => ({ answers: [{ label: '好', text: s }] }), (s) => ({ link: 'https://a.invalid/' + s })]) {
      const over = make('照办' + mark + '吧');
      assert.deepEqual(await no(over), hidden, JSON.stringify(over));
    }
    for (const over of [{ steps: [] }, { steps: Array(6).fill('一步') }, { steps: '一步' }, { answers: [] }, { answers: Array.from({ length: 4 }, (_, i) => ({ label: '第' + i })) }, { answers: { label: '好' } }, { answers: [{ label: '好' }, { label: ' 好 ', text: '另一句' }] },
      { answers: [{ label: '/goal clear' }] }, { answers: [{ label: '停', text: '/goal pause' }] }, { answers: [{ label: '停', text: ' \n/目标 停' }] }, { text: draftText, answers: TWO }]) assert.deepEqual(await no(over), invalid, JSON.stringify(over).slice(0, 80));
    const soon = (ms) => new Date(Date.now() + ms).toISOString();
    for (const by of ['明天', '2099-01-05', soon(3_600_000).slice(0, 19), soon(-1000), soon(31 * 86_400_000), Date.now() + 3_600_000, null, '']) assert.deepEqual(await no({ by }), invalid, String(by));
    one.during = () => sleep(400);
    assert.deepEqual(await no({ by: soon(300) }), invalid, '等节点答话的时候过了点');
    one.during = undefined;
    for (const link of ['javascript:alert(1)', 'ftp://a.invalid/', '//evil.invalid/x', '//evil.invalid/market', '/\\evil.invalid/x', '/no-such-page', '/api/grants', '/login?next=/', 'sessions', 'http://someone:secret@a.invalid/', 'https://']) assert.deepEqual(await no({ link }), invalid, link);
    for (const over of [{ advice: '没写做什么' }, { answers: TWO }, { by: soon(3_600_000) }]) assert.deepEqual(why(await lina('session_draft_put', { node: 'peer_01', session, ...over })), invalid, JSON.stringify(over).slice(0, 60));
    assert.equal(total(), had, '一份都没存');
  });
  await check('席位拿自己换来的令牌放的：写它在名册上的名字；名册上撤了它就放不了', async () => {
    const now = new Date().toISOString(), root = 'http://127.0.0.1:' + one.server.address().port, host = one.fp.slice(7, 15), token = 'c'.repeat(64), seat = await agent('synthetic-seat-subject');
    const add = (sql, ...args) => srv.db.prepare(sql).run(...args);
    add('INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, ?, ?, ?)', host, root, one.fp, 'fixture', now, now);
    add("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, first_seen_at) VALUES (?, ?, ?, '合成队', 'fixture/11223344', 'seat-x', '合成席位名', 'member', ?)", root, one.fp, host, now);
    add('INSERT INTO a2a_seat_subjects (session_id, host, seat_id, key_fingerprint, peer_root, created_at) VALUES (?, ?, ?, ?, ?, ?)', seat.id, host, 'seat-x', one.fp, root, Date.now());
    add('INSERT INTO a2a_seat_tokens (token_sha256, host, seat_id, session_id, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', createHash('sha256').update(token).digest('hex'), host, 'seat-x', seat.id, Date.now(), Date.now() + 600_000);
    const use = (tool, body) => srv.call('POST', '/api/mcp-rest/tools/' + tool, { body, headers: { origin: null, 'sec-fetch-site': null, authorization: 'Bearer ' + token } });
    const made = await use('session_draft_put', drafted());
    assert.equal(made.status, 200, made.text);
    assert.equal((await waiting()).find((d) => d.id === made.json.id).by, '合成席位名');
    assert.equal((await use('session_draft_withdraw', { draft: made.json.id })).status, 200);
    add('DELETE FROM a2a_roster_node_seats WHERE host = ?', host);
    assert([401, 404].includes((await use('session_draft_put', drafted())).status));
  });
  await check('没接通的、没应答的、说不清有没有的节点：照收，写明没核过；旧版本的节点照样核', async () => {
    assert('unchecked' in await put({ node: 'peer_03' }));
    one.bad = true;
    assert('unchecked' in await put({ session: 'session-11223344' }));
    one.bad = false;
    assert(!('unchecked' in await put({ node: 'peer_02' })));
  });
  await check('一个智能体最多二十份在等，别的智能体不受影响；三天没发的过期：属主看不到、发不了，正文过后清掉', async () => {
    const passed = (await ask({ title: '过了点的', by: new Date(Date.now() + 3_600_000).toISOString() })).id;
    srv.db.prepare('UPDATE session_drafts SET created_at = created_at - 7200000, expires_at = ? WHERE id = ?').run(Date.now() - 1, passed);
    assert.deepEqual([await shownTo(passed), await pick(passed), (await fate(passed)).state], [undefined, [409, 'session_draft_gone'], 'expired'], '写了几点前的，过了点就点不了');
    const mineNow = (await waiting()).filter((d) => d.by === 'synthetic-lina').length;
    for (let n = mineNow; n < 20; n++) await put({ text: draftText + n });
    assert.deepEqual(why(await lina('session_draft_put', drafted())), [409, 'session_draft_too_many']);
    const kept = await put({}, milo), day = 86_400_000;
    const age = (days) => srv.db.prepare('UPDATE session_drafts SET created_at = created_at - ?, expires_at = expires_at - ? WHERE id <> ?').run(days * day, days * day, kept.id);
    age(3);
    assert.deepEqual((await waiting()).map((d) => d.id), [kept.id]);
    const [[old, state]] = await states();
    assert.deepEqual([state, await post(mine({ draft: old })), why(await lina('session_draft_withdraw', { draft: old })), (await decide(old, 'drop')).status], ['expired', [409, 'session_draft_gone'], [409, 'session_draft_closed'], 409]);
    const texts = () => srv.db.prepare("SELECT COUNT(*) AS n FROM session_drafts WHERE text <> '' OR todo IS NOT NULL").get().n;
    assert(texts() > 20);
    age(3.1);
    srv.db.prepare('UPDATE session_drafts SET closed_at = closed_at - ? WHERE closed_at IS NOT NULL').run(4 * day);
    const fresh = await put();
    assert.deepEqual([texts(), (await waiting()).map((d) => d.id).sort()], [2, [kept.id, fresh.id].sort()]);
    assert(srv.db.prepare('SELECT COUNT(*) AS n FROM session_drafts').get().n > 25, '谁拟的、发没发一直留着');
  });
  await check('草稿的每一步留一行：谁、哪份、哪个会话、做了什么；不含正文', async () => {
    const lines = srv.log.split('\n').filter((l) => l.includes('"source":"session-drafts"')).map((l) => JSON.parse(l));
    for (const [action, by] of [['put', 'mcp:synthetic-lina'], ['withdrawn', 'mcp:synthetic-lina'], ['sent', ME], ['unsent', ME], ['dropped', ME], ['back', ME]]) assert(lines.some((l) => l.action === action && l.by === by), action);
    for (const l of lines) assert.deepEqual(Object.keys(l).sort(), ['action', 'at', 'by', 'id', 'node', 'session', 'source']);
    assert(!srv.log.includes(draftText) && !srv.log.includes(TITLE));
  });
  // —— 智能体用自己的名字进会话：看清单、读、说一句 ——
  const ENTER = ['session_list', 'session_read', 'session_say'], SAYS = '/api/node-sessions/says', PASSWORD = { headers: { 'x-admin-token': ADMIN } };
  const give = (id, grants, opts = owner) => srv.call('PUT', `/api/mcp/sessions/${id}/grants`, { ...opts, body: { grants } });
  /** 登记一个，三个工具由属主给 */
  const enter = async (name, shown) => { const use = await agent(name, [], shown); assert.equal((await give(use.id, ENTER)).status, 200); return use; };
  const behalf = (r) => JSON.parse(r.headers['x-dsh-on-behalf-of']);
  /** 市场照地址排，合成节点的端口每次都不一样：比之前按编号排好 */
  const nodesOf = (got) => { assert.ok(Array.isArray(got.json?.nodes), '清单没给出来：' + JSON.stringify(got.json)); return [...got.json.nodes].sort((a, b) => a.node.localeCompare(b.node, 'en')); };
  const ago = (minutes) => Date.now() - minutes * 60_000;
  const sayTo = (by, over = {}) => by('session_say', { node: 'peer_01', session, text: asked, ...over });
  const says = async (opts = owner, more = '') => (await srv.call('GET', SAYS + more, opts)).json.says;

  await check('登记时起一个给人看的名字：草稿上写它，没起的写登记名；太长、换行、带方括号、藏着看不见的字、不是字的都不收', async () => {
    const make = (display_name) => srv.call('POST', '/api/mcp/sessions', { ...owner, body: { name: 'synthetic-title', responsibility: 'system', display_name } });
    for (const bad of ['字'.repeat(25), '甲\n乙', '甲[乙]', '甲\u200b乙', '甲\u202e乙', '甲\u{e0041}', '甲\u3164乙', 7, null, ['甲']]) assert.equal((await make(bad)).status, 400, JSON.stringify(bad));
    const made = await make(' ' + '字'.repeat(24) + ' ');
    assert.deepEqual([made.status, made.json.display_name], [201, '字'.repeat(24)]);
    assert.equal((await srv.call('GET', '/api/mcp/sessions', owner)).json.find((s) => s.name === 'synthetic-title').display_name, '字'.repeat(24));
    const ada = await agent('synthetic-ada', TOOLS, '排班助理'), { id } = await put({ text: draftText + '起了名字的' }, ada);
    assert.equal((await shownTo(id)).by, '排班助理');
    assert.equal((await ada('session_draft_withdraw', { draft: id })).status, 200);
  });

  await check('进会话的三个工具，只有登录着的属主给得出去：管理口令、本机命令行、系统管理员、普通人、没登录的都不行，批它的申请、在「关注」里点批准也不行；收回谁都照旧能收', async () => {
    const use = await agent('synthetic-nora'), others = { 管理口令: PASSWORD, 本机命令行: { headers: { ...LOCAL, 'x-admin-token': ADMIN } }, 系统管理员: { viewer: SESSIONS.beta }, 普通人: alpha, 没登录: {} };
    for (const [who, opts] of Object.entries(others)) for (const tool of ENTER) {
      const got = await give(use.id, [...TOOLS, tool], opts);
      assert.equal(got.status, 403, who);
      if (['管理口令', '本机命令行'].includes(who)) assert.deepEqual([got.json.error, got.json.tools], ['owner_gives_session_tools', [tool]], who);
    }
    const { json: { request } } = await use('access_request', { tools: ['session_list', 'workbench_summary'], reason: '合成：看看别的会话走到哪' }), id = String(request.id);
    const approve = (opts) => srv.call('POST', `/api/mcp/access-requests/${id}/approve`, { ...opts, body: {} }), answer = (opts) => srv.call('POST', '/api/attention/answer', { ...opts, body: { source: 'mcp-access', source_id: id, answer: 'approve' } });
    for (const [who, opts] of Object.entries(others)) for (const how of [approve, answer]) { const got = await how(opts); assert.equal(got.status, 403, who + got.text); }
    assert.deepEqual([grantsOf(use.id), srv.db.prepare('SELECT status FROM mcp_access_requests WHERE id = ?').get(request.id).status], [[], 'pending'], '一样都没给出去，申请还在等属主');
    assert.equal((await answer(owner)).status, 200);
    assert.deepEqual(grantsOf(use.id), ['session_list', 'workbench_summary']);
    // 已经给了的，别人改别的工具时照样留着；收回以后，还是只有属主给得回去
    assert.deepEqual([(await give(use.id, ['session_list', 'design_standard'], PASSWORD)).status, grantsOf(use.id)], [200, ['session_list', 'design_standard']]);
    assert.deepEqual([(await give(use.id, [], PASSWORD)).status, (await give(use.id, ['session_list'], PASSWORD)).status, grantsOf(use.id)], [200, 403, []]);
    // 是不是属主按这一刻算
    const revoke = await makeOwner();
    assert.equal((await give(use.id, ENTER, alpha)).status, 200);
    await revoke();
    assert.deepEqual([(await give(use.id, [], PASSWORD)).status, (await give(use.id, ENTER, alpha)).status, grantsOf(use.id)], [200, 403, []]);
  });
  const nora = await enter('synthetic-nora-2', '巡检助理'), omar = await enter('synthetic-omar');

  await check('没给这三个工具的、没登记过的令牌、不带令牌：看不到、读不了、说不了，节点一条都没收到', async () => {
    const before = heard(), bodies = { session_list: {}, session_read: { node: 'peer_01', session }, session_say: { node: 'peer_01', session, text: asked } };
    for (const tool of ENTER) {
      for (const by of [plain, lina]) assert.equal((await by(tool, bodies[tool])).status, 403, tool);
      for (const headers of [{}, { authorization: 'Bearer ' + 'a'.repeat(64) }]) assert([401, 404].includes((await srv.call('POST', '/api/mcp-rest/tools/' + tool, { body: bodies[tool], headers })).status), tool);
    }
    assert.deepEqual([heard(), await says()], [before, []]);
  });
  await check('看清单：每一台都列，没应答的写明原因，停用的不列；新的在前，三天没动过的只写有几个、按名字找得到；别的机器报来的写着说不了话；像令牌的遮住', async () => {
    const secret = 'dshod_' + 'a1b2'.repeat(8), day = 1440, from = one.requests.length;
    Object.assign(one, { version: '0.8.31', clicks: [{ id: 'p1', kind: 'terminal', name: '合成终端-不该交出去', code: '4821', link: '/x' }], list: [row(1, { mtimeMs: ago(60), said: { text: '长'.repeat(300), at: ago(61) } }), row(2, { mtimeMs: ago(5), state: 'working', queued: 2, goal: { ...GOAL, state: 'active', why: undefined } }),
      row(3, { mtimeMs: ago(5 * day) }), row(4, { mtimeMs: ago(9 * day), waiting: [{ what: '选甲还是乙，令牌是 ' + secret, by: '明天' }] }), row(6, { mtimeMs: ago(4 * day), state: 'working', said: { text: '钥匙是 ' + secret } }), row(5, { name: '合成改名 ' + secret, mtimeMs: ago(7), can: ['say'] }),
      { id: other, name: '合成别家甲', harness: 'claude-code', machine: { id: 'm-1', name: '合成机器', seenAt: ago(1) }, state: 'idle', can: ['read', 'say', 'model'], cannot: { stop: 'dialog' }, mtimeMs: ago(2), dialogSince: 1_790_000_000_000, stuck: { since: 1_790_000_000_000, why: 'draft' } }] });
    const got = await nora('session_list'), [first, second, third, ...rest] = nodesOf(got), at = (s) => { const { at: _at, said_at: _said, reported_at: _seen, ...more } = s; return more; };
    assert.deepEqual([got.status, first.node, second.node, third.node, rest], [200, 'peer_01', 'peer_02', 'peer_03', []]);
    assert.equal(first.address, new URL('http://127.0.0.1:' + one.server.address().port).host);
    assert.deepEqual([Object.keys(third).sort(), typeof third.error], [['address', 'error', 'node'], 'string']);
    assert.deepEqual([first.error, first.older, first.sessions?.map(at)], [undefined, 1, [
      { id: other, name: '合成别家甲', harness: 'claude-code', machine: '合成机器', state: 'idle', waiting: ['它的窗口里弹着一个框，等属主到那台上去点，2026-09-21T14:13:20.000Z 弹出来的'], say: false },
      { id: 'session-00000002', name: '合成席位2', state: 'working', goal: { state: 'active', rounds: 3, maxRounds: 9 }, queued: 2 },
      { id: 'session-00000005', name: '合成改名 ［遮住了］', state: 'idle', read: false },
      { id: 'session-00000001', name: '合成席位1', state: 'idle', said: '长'.repeat(120) },
      { id: 'session-00000006', name: '合成席位6', state: 'working', said: '钥匙是 ［遮住了］' },
      { id: 'session-00000004', name: '合成席位4', state: 'idle', waiting: ['选甲还是乙，令牌是 ［遮住了］'] },
    ]]);
    assert(first.sessions.every((s) => /^\d{4}-.*Z$/.test(s.at)) && first.sessions[0].reported_at && first.sessions[3].said_at);
    assert(!got.text.includes('不该交出去') && !got.text.includes(secret) && !got.text.includes(one.token));
    assert.deepEqual(one.requests.slice(from).map((r) => [r.path, r.by, behalf(r)]), [['/__dsh_a2a/user/sessions', 0, { id: 'mcp:synthetic-nora-2', name: '巡检助理（智能体）' }]]);
    const found = async (args, by = nora) => nodesOf(await by('session_list', args)).map((n) => [n.node, n.sessions?.map((s) => s.id.slice(-1)), n.older]);
    assert.deepEqual([await found({ node: 'peer_01', find: '席位3' }), await found({ node: first.address, find: 'SESSION-00000003' }), await found({ node: 'peer_01', find: '合成机器' }), await found({ node: 'peer_01', find: '没有这个' })],
      [[['peer_01', ['3'], undefined]], [['peer_01', ['3'], undefined]], [['peer_01', ['c'], undefined]], [['peer_01', [], undefined]]]);
    assert.deepEqual(behalf(one.requests.at(-1)).name, '巡检助理（智能体）');
    await omar('session_list', { node: 'peer_01' });
    assert.deepEqual(behalf(one.requests.at(-1)), { id: 'mcp:synthetic-omar', name: 'synthetic-omar（智能体）' }, '没起名字的写登记名');
    const long = 'synthetic-' + 'x'.repeat(40);
    await (await enter(long))('session_list', { node: 'peer_01' });
    assert.deepEqual(behalf(one.requests.at(-1)), { id: 'mcp:' + long, name: long.slice(0, 27) + '（智能体）' }, '节点收的名字最多三十二个字：太长的截短，后面那几个字一定在');
    one.version = one.clicks = one.list = undefined;
    for (const node of ['peer_ff', 'peer_04', '198.51.100.7:1', '', 7]) assert.deepEqual(why(await nora('session_list', { node })), [404, 'session_agent_node_unknown'], String(node));
    for (const find of ['', ' ', 7, '字'.repeat(61)]) assert.deepEqual(why(await nora('session_list', { find })), [400, 'session_agent_find_invalid'], String(find).slice(0, 9));
    assert.notEqual((await nora('session_list', { node: 'peer_03' })).status, 200, '点名要的那台没应答：这一次就是没成');
  });
  await check('四个来源共用已授权的 MCP 清单与按页阅读，智能体不能代属主向外部窗口发话', async () => {
    const prior = one.list, harnesses = ['claude-code', 'antigravity', 'codex', 'pi-web'];
    one.list = harnesses.map((harness) => ({
      id: harness + ':same', harness, name: harness, state: 'idle', mtimeMs: ago(2), machine: { id: 'mac', name: '合成工作站' },
      can: ['read', 'say', 'stop', 'files', 'steer'], cannot: { steer: 'older', stop: 'no-server' }, said: { text: '收到 ' + harness, at: ago(3) },
    }));
    try {
      const got = await nora('session_list', { node: 'peer_01' }), [node] = nodesOf(got);
      for (const word of ['cannot', 'steer', 'older', 'no-server']) assert(!got.text.includes(word), word);
      assert.deepEqual(node.sessions.map((r) => r.harness).sort(), [...harnesses].sort());
      for (const r of node.sessions) {
        assert.deepEqual([r.id, r.say, r.said, r.can, r.files], [r.harness + ':same', false, '收到 ' + r.harness, undefined, undefined], '看文件是属主本人的，智能体的清单上不提');
        const page = await nora('session_read', { node: 'peer_01', session: r.id, limit: 2 });
        assert.deepEqual([page.status, page.json.messages.map((m) => m.text), one.requests.at(-1).query.id], [200, [twoLines(asked), said], r.id]);
        const before = one.requests.length;
        assert.deepEqual(why(await sayTo(nora, { session: r.id })), [409, 'session_say_mute']);
        assert.equal(one.requests.length, before);
      }
    } finally { one.list = prior; }
  });
  await check('从网页上开的会话停下来等属主批：智能体看得到它在等几步，看不到要跑什么命令、改哪几个文件、在哪个文件夹', async () => {
    one.list = [heldRow({ asks: [runs, edits], waiting: [{ what: 'execute: 跑一条', key: 'ask-1' }, { what: '另一件合成的事' }] })];
    const got = await nora('session_list', { node: 'peer_01' }), [line] = nodesOf(got)[0].sessions;
    assert.deepEqual([line.waiting, line.say], [['另一件合成的事', '等属主批它要做的 2 步'], false]);
    for (const hidden of [COMMAND.trim().slice(0, 6), '跑一条', '甲.txt', '改两个文件', FOLDER, 'ask-1']) assert(!got.text.includes(hidden), hidden);
    one.list = undefined;
  });
  await check('会话停下来让属主选的：智能体看得到它在等什么，拿不到编号和几样选项，也没有口子替他答', async () => {
    one.list = [row(1, { waiting: [stands()] })];
    const got = await nora('session_list', { node: 'peer_01' });
    assert.deepEqual(nodesOf(got)[0].sessions[0].waiting, ['旧货架怎么办？']);
    for (const hidden of ['pick/1', 'questions', '拆掉', '合成说明', '周一']) assert(!got.text.includes(hidden), hidden);
    one.list = undefined;
  });
  await check('会话交出来的文件、目标写着什么、别的窗口把话当成谁说的，只给属主的页面：智能体读得到那一页，看不到文件的路径和说明、目标的原话；清单上也没有这一项', async () => {
    one.page = { now: { state: 'idle', goal: { id: 'goal-1', objective: '合成目标：三层货架' } }, events: [PAGE.events[0], { type: 'deliverables/presented', seq: 1000, time: 1_790_000_000_500, data: { files: [{ path: '/合成/巡检/报告.md', description: '合成的一份报告' }] } }, PAGE.events[1]] };
    one.list = [{ id: 'claude-code:019b67d2-1071-70a6-b254-0123456789ab', name: '合成窗口', harness: 'claude-code', state: 'idle', machine: { id: 'm-1', name: '合成机器', seenAt: 1_790_000_000_000 }, can: ['read', 'say'], delivery: 'native', mtimeMs: ago(1) }];
    for (const steps of [false, true]) {
      const got = await nora('session_read', { node: 'peer_01', session, steps });
      assert.deepEqual([got.status, got.json.messages.map((m) => m.seq), ...['报告', 'deliverables', '合成目标', 'goal-1'].map((w) => got.text.includes(w))], [200, [700, 1500], false, false, false, false], String(steps));
    }
    const listed = await nora('session_list', { node: 'peer_01' });
    assert.deepEqual([nodesOf(listed)[0].sessions.map((s) => [s.name, s.say]), listed.text.includes('as_peer'), listed.text.includes('native')], [[['合成窗口', false]], false, false]);
    one.page = PAGE; one.list = undefined;
  });
  await check('读一个会话：说的话一条一条，它想的不给；要过程的才有调了什么、回了什么；照应答里的位置往前翻；像令牌、私钥、密码的遮住，别的一个字不改', async () => {
    const read = (args = {}, by = nora) => by('session_read', { node: 'peer_01', session, ...args }), time = '2026-09-21T14:13:20.000Z';
    const got = await read();
    assert.deepEqual([got.status, got.json], [200, { messages: [{ seq: 700, at: time, by: 'user', text: twoLines(asked) }, { seq: 1500, at: '2026-09-21T14:13:21.000Z', by: 'session', text: said }], next: 700 }]);
    assert.deepEqual([one.requests.at(-1).query, one.requests.at(-1).by, behalf(one.requests.at(-1)).id], [{ id: session, limit: '20', chars: '4000', format: 'events', lines: 'keep', steps: 'none' }, 0, 'mcp:synthetic-nora-2']);
    const whole = await read({ steps: true, before: 8_000_000_000_000, limit: 50 });
    assert.deepEqual(one.requests.at(-1).query, { id: session, before: '8000000000000', limit: '50', chars: '1500', format: 'events', lines: 'keep' });
    assert.deepEqual(whole.json.messages.slice(1), [{ seq: 1500, at: '2026-09-21T14:13:21.000Z', by: 'session', text: said, calls: [{ tool: 'bash', input: '{"command":"ls"}' }] }, { seq: 4_000_000_000, by: 'tool', text: '长'.repeat(30), failed: true, cut: true }]);
    for (const [got2, name] of [[got, '说的话'], [whole, '过程']]) assert(!got2.text.includes('合成想法') && !got2.text.includes(one.token), name);
    assert.equal((await read({ session: other })).status, 200, '别的机器报来的，看得了就读得了');
    one.page = { events: [{ type: 'user/message', seq: 7, data: { source: { kind: 'user' }, content: [words('/model')] } }] };
    assert.deepEqual((await read({ session: other })).json.messages, [{ seq: 7, by: 'command', text: '/model' }], '人打给程序的命令，不写成人在对它说话'); one.page = PAGE;
    const key = 'Zx9'.repeat(8), plainWords = '密码已经换好，令牌在保险库里；token 用完了三千个，接口 https://a.invalid/x?page=2，口令：见纸条', hide = [`dshod_${key}`, `ghp_${key}`, `github_pat_${key}`, `sk-${key}`, `Bearer ${key}`, ['eyJhbGciOi' + 'JIUzI1NiJ9', 'eyJzdWIi' + 'OiIxMjM0NSJ9', key].join('.'), `-----BEGIN ${'PRIVATE'} KEY-----\n${key}\n-----END ${'PRIVATE'} KEY-----`];
    one.page = { events: [...hide.map((s, seq) => ({ type: 'assistant/message', seq, data: { message: { role: 'assistant', content: [words(`前面 ${s} 后面`)] } } })), ...[`密码：${key}`, `"password": "${key}"`, `API_KEY=${key}`].map((s, i) => ({ type: 'user/message', seq: 20 + i, data: { source: { kind: 'a2a-owner-proxy' }, content: [words(s)] } })), { type: 'user/message', seq: 30, data: { source: { kind: 'user', speaker: { kind: 'owner', id: 'x', name: '合成属主' } }, content: [words(plainWords)] } }, { type: 'assistant/message', seq: 31, data: { message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c', name: 'bash', arguments: `{"command":"curl -H 'authorization: Bearer ${key}'"}` }] } } }] };
    const masked = await read({ limit: 50 }), texts = masked.json.messages.map((m) => m.text), call = (await read({ limit: 50, steps: true })).json.messages.at(-1);
    assert(!masked.text.includes(key), masked.text);
    assert.deepEqual([texts.slice(0, 7), texts.slice(7), 'next' in masked.json], [Array(7).fill('前面 ［遮住了］ 后面'), ['密码：［遮住了］', '"password": "［遮住了］"', 'API_KEY=［遮住了］', plainWords], false]);
    assert.deepEqual(call.calls, [{ tool: 'bash', input: `{"command":"curl -H 'authorization: ［遮住了］'"}` }]);
    assert.deepEqual(masked.json.messages.slice(-2).map((m) => [m.by, m.speaker]), [['a2a-owner-proxy', undefined], ['user', { kind: 'owner', name: '合成属主' }]]);
    one.page = PAGE;
    for (const over of [{ limit: 0 }, { limit: 51 }, { limit: '20' }, { limit: 1.5 }, { before: -1 }, { before: 'x' }, { steps: 'yes' }, { steps: 1 }]) assert.deepEqual(why(await read(over)), [400, 'session_agent_page_invalid'], JSON.stringify(over));
    for (const id of [undefined, '', 'session-zz', '../x', 'CLAUDE:1']) assert.deepEqual(why(await read({ session: id })), [400, 'session_agent_session_invalid'], String(id));
    assert.deepEqual(why(await read({ node: 'peer_04' })), [404, 'session_agent_node_unknown']);
    one.refusal = [404, 'no-log'];
    assert.deepEqual(why(await read()), [404, 'no-log'], '节点说读不了，照它的代号回');
    one.refusal = undefined;
  });
  await check('一条读到底：节点一次给四千字，接上了再遮，令牌断在两段中间也认得出；一次装不下的接着读，拼起来一个字不差；等节点的时候收回授予，一段都不交', async () => {
    const key = 'Zx9'.repeat(8), token = `dshod_${key}`, seen = one.requests.length, asked2 = () => one.requests.slice(seen).filter((r) => r.path.endsWith('/user/session')).map(({ query }) => query);
    const it = (seq, ...content) => ({ type: 'assistant/message', seq, time: 1_790_000_001_000, data: { message: { role: 'assistant', content } } });
    const full = (args, by = nora) => by('session_read', { node: 'peer_01', session, ...args }), bytes = (r) => Buffer.byteLength(r.text), stored = () => srv.db.prepare('SELECT COUNT(*) AS n FROM mcp_result_refs').get().n, before = stored();
    // 令牌一头在第一段、一头在第二段
    const nine = '长'.repeat(3990) + token + '话'.repeat(5000), many = Array.from({ length: 6000 }, (_, i) => `第${i}句🙂`).join('，'), args = JSON.stringify({ command: '查'.repeat(4500) }), log = '行'.repeat(70_000);
    one.deep = [it(10, words('更早的')), it(20, { type: 'reasoning', text: '合成想法'.repeat(2000) }, words(nine), words('第二块'), { type: 'tool-call', id: 'call-1', name: 'bash', arguments: args }),
      { type: 'tool/result', seq: 30, data: { message: { role: 'tool', toolCallId: 'call-1', isError: true, content: [words(log)] } } }, it(40, words(many))];
    const page = await full({}), cut = page.json.messages.filter((m) => m.cut).map((m) => m.seq);
    assert.deepEqual(cut, [20, 40], '一页里太长的写明只有开头');
    const got = await full({ seq: 20 });
    assert.deepEqual([got.status, got.json], [200, { messages: [{ seq: 20, at: '2026-09-21T14:13:21.000Z', by: 'session', text: `${nine.replace(token, '［遮住了］')}\n第二块` }] }]);
    assert.deepEqual(asked2().slice(-3), ['0', '4000', '8000'].map((skip) => ({ id: session, before: '21', limit: '1', chars: '4000', format: 'events', lines: 'keep', steps: 'none', skip })));
    const did = await full({ seq: 20, steps: true });
    assert.deepEqual([did.json.messages[0].text, 'calls' in did.json.messages[0], did.text.includes('合成想法')], [`${nine.replace(token, '［遮住了］')}\n第二块\nbash ${args}`, false, false], '要过程的，调用的参数也给全；它想的不给');
    // 一次装不下的：一段段接着读，每段都装得下。切口挪一格、再挪一格，都不落在一个字的中间
    for (const text of [many, ...['', '甲', '甲乙', '甲乙丙'].map((x) => x + '🙂'.repeat(15_000))]) {
      const parts = [];
      one.deep[3] = it(40, words(text));
      for (let from; ;) {
        const r = await full({ seq: 40, ...(from === undefined ? {} : { from }) }), m = r.json.messages?.[0] ?? {};
        assert.deepEqual([r.status, m.seq, m.cut, m.text?.isWellFormed(), bytes(r) < 64 * 1024], [200, 40, undefined, true, true]);
        parts.push(m.text); from = r.json.next;
        if (from === undefined) break;
      }
      assert.deepEqual([parts.length > 1, parts.join('') === text], [true, true]);
    }
    // 工具回来的太长：六万字为止，写明没给全
    const was = one.requests.length, results = [await full({ seq: 30, steps: true })];
    assert.equal(one.requests.slice(was).filter((r) => r.path.endsWith('/user/session')).length, 15);
    while (results.at(-1).json.next !== undefined) results.push(await full({ seq: 30, steps: true, from: results.at(-1).json.next }));
    assert.deepEqual([results.map((r) => r.json.messages[0].text).join(''), results.map((r) => r.json.messages[0].cut ?? false), results[0].json.messages[0].failed], [log.slice(0, 60_000), results.map((_, i) => i === results.length - 1), true]);
    for (const [over, status, code] of [
      [{ seq: 30 }, 404, 'session_agent_message_unknown'], [{ seq: 21 }, 404, 'session_agent_message_unknown'], [{ seq: 5 }, 404, 'session_agent_message_unknown'],
      ...[{ seq: -1 }, { seq: '20' }, { seq: 1.5 }, { seq: null }, { from: 10 }, { seq: 20, from: -1 }, { seq: 20, from: '1' }, { seq: 20, from: 10_000 }, { seq: 20, before: 30 }, { seq: 20, limit: 1 }, { seq: 20, steps: 'yes' }].map((o) => [o, 400, 'session_agent_page_invalid']),
    ]) assert.deepEqual(why(await full(over)), [status, code], JSON.stringify(over));
    // 读到第二段的时候授予收回了
    let n = 0;
    one.during = async () => { if (++n === 2) await give(nora.id, ['session_list'], owner); };
    const late = await full({ seq: 20 });
    one.during = undefined;
    await give(nora.id, ENTER, owner);
    assert.deepEqual([why(late), late.text.includes('长长')], [[403, 'session_agent_revoked'], false]);
    // 那台上的程序不认从中间给起（0.8.28）：每次都是开头。只要一次，写明没给全
    const [old] = one.deep.splice(0, 4, it(50, words('开头', { cut: true }))), once = one.requests.length;
    one.page = { events: one.deep }; one.deep = undefined;
    const only = await full({ seq: 50 });
    assert.deepEqual([old.seq, only.json.messages, one.requests.slice(once).filter((r) => r.path.endsWith('/user/session')).length], [10, [{ seq: 50, at: '2026-09-21T14:13:21.000Z', by: 'session', text: '开头', cut: true }], 1]);
    one.page = PAGE;
    assert.equal(stored(), before, '一段都没有另存');
  });
  await check('应答装满为止，不另存一份：清单装不下的算在「没列」里，一页读不完的从装下的最早一条接着翻，最新的一定在', async () => {
    const stored = () => srv.db.prepare('SELECT COUNT(*) AS n FROM mcp_result_refs').get().n, size = (got) => Buffer.byteLength(got.text), full = 64 * 1024;
    one.many = true;
    const listed = await nora('session_list', { find: '合成', node: 'peer_01' }), [{ sessions, older }] = nodesOf(listed);
    one.many = false;
    assert.deepEqual([sessions.length + older, sessions.length > 50, size(listed) < full], [400, true, true]);
    one.page = { next: 3, events: Array.from({ length: 50 }, (_, i) => ({ type: 'assistant/message', seq: 10 + i, data: { message: { role: 'assistant', content: [words(`第${i}句` + '长'.repeat(3900))] } } })) };
    const read = await nora('session_read', { node: 'peer_01', session, limit: 50 }), { messages, next } = read.json;
    assert.deepEqual([messages.at(-1).seq, messages.length, next, size(read) < full], [59, 4, 56, true]);
    one.page = { next: 3, events: [{ type: 'assistant/message', seq: 10, data: { message: { role: 'assistant', content: Array.from({ length: 20 }, () => words('长'.repeat(1000))) } } }] };
    assert.deepEqual([(await nora('session_read', { node: 'peer_01', session })).json.messages.length, stored()], [1, 0], '一条就超过的也给这一条');
    one.page = PAGE;
  });
  await check('说一句：在节点上记成代办，写它的名字，从不带「属主本人说的」；自称是谁、是亲手点的都不看；空着的叫醒，忙着的插进去，写明排着的排在后面', async () => {
    const before = one.requests.length, claims = { own: true, speaker: { kind: 'owner', id: ME, name: '合成属主' }, time_zone: ZONE, on_behalf_of: ME, name: '合成属主', draft: 'draft_1' };
    const woken = await sayTo(nora, claims);
    one.busy = true;
    const queued = await sayTo(nora, { text: asked + '二', how: 'queue' }), steered = await sayTo(nora, { text: asked + '三' });
    one.busy = false;
    for (const r of [woken, queued, steered]) assert.match(r.json.id, /^say_[0-9a-f]{24}$/);
    assert.deepEqual([woken, queued, steered].map(({ json: { id: _id, ...r } }) => r), [{ delivered: 'woken' }, { delivered: 'queued' }, { delivered: 'steered' }]);
    const sent = one.requests.slice(before);
    assert.deepEqual(sent.map((r) => r.body), [{ id: session, mode: 'trigger', text: asked, request_id: woken.json.id }, ...['trigger', 'queue'].map((mode) => ({ id: session, mode, text: asked + '二', request_id: queued.json.id })), ...['trigger', 'steer'].map((mode) => ({ id: session, mode, text: asked + '三', request_id: steered.json.id }))]);
    for (const r of sent) assert.deepEqual([r.by, behalf(r)], [0, { id: 'mcp:synthetic-nora-2', name: '巡检助理（智能体）' }]);
    assert.deepEqual((await says()).map(({ at, ...s }) => (assert(Math.abs(at - Date.now()) < 60_000), s)), [
      { id: steered.json.id, node: 'peer_01', session, how: 'steer', text: asked + '三', state: 'sent', result: 'steered', by: '巡检助理' }, { id: queued.json.id, node: 'peer_01', session, how: 'queue', text: asked + '二', state: 'sent', result: 'queued', by: '巡检助理' },
      { id: woken.json.id, node: 'peer_01', session, how: 'steer', text: asked, state: 'sent', result: 'woken', by: '巡检助理' }]);
    assert.notEqual((await sayTo(nora)).json.id, woken.json.id, '送到了的，再说一遍就是另一句');
  });
  await check('不发的都说清为什么：改目标的命令、别的机器报来的会话、藏着看不见的字、太长、写错怎么送；叫不醒的写明别去那台打开', async () => {
    const before = one.requests.length, had = (await says()).length, no = async (over) => why(await sayTo(nora, over));
    for (const text of ['/goal pause', ' \n/goal clear', '/目标 停']) assert.deepEqual(await no({ text }), [409, 'owner_voice_by_hand'], text);
    assert.deepEqual([await no({ session: other }), await no({ node: 'peer_ff' }), await no({ session: 'session-zz' })], [[409, 'session_say_mute'], [404, 'session_agent_node_unknown'], [400, 'session_agent_session_invalid']]);
    for (const text of [undefined, '', ' \n ', 7, '字'.repeat(4001)]) assert.deepEqual(await no({ text }), [400, 'session_say_text_invalid'], String(text).slice(0, 9));
    for (const mark of ['\u200b', '\u202e', '\u{e0041}', '\u001b']) assert.deepEqual(await no({ text: '照办' + mark + '吧' }), [400, 'session_say_text_hidden'], JSON.stringify(mark));
    for (const how of ['trigger', 'stop', '', null, 7]) assert.deepEqual(await no({ how }), [400, 'session_say_how_invalid'], String(how));
    assert.deepEqual([one.requests.length, (await says()).slice(0, -had).map((s) => [s.state, s.result])], [before, Array(3).fill(['refused', 'owner_voice_by_hand'])], '节点一条没收到；试过改目标的，记着');
    one.asleep = { code: 'not-live', why: 'memory', error: '合成 ' + one.token };
    const heavy = await sayTo(nora, { text: asked + '太大' });
    one.asleep = undefined;
    assert.deepEqual([why(heavy), /别去那台的网页里点开它/.test(heavy.text), heavy.text.includes(one.token), (await says())[0].state], [[409, 'not-live'], true, false, 'refused']);
  });
  await check('没等到节点答复的：说不知道送到没有；照原样再说一遍，用的还是那一个编号，节点认得出是同一句；过了时限、换了说法、换了怎么送的，是另一句', async () => {
    const before = one.requests.length, lost = () => one.server.closeAllConnections(), text = asked + '没答复', ids = () => one.requests.slice(before).map((r) => r.body.request_id);
    one.during = lost;
    assert.deepEqual([why(await sayTo(nora, { text })), (await says())[0].state], [[502, 'session_say_unknown'], 'unknown']);
    assert.deepEqual(why(await sayTo(nora, { text, how: 'queue' })), [502, 'session_say_unknown']);
    assert.equal((await sayTo(omar, { text })).status, 502);
    one.during = undefined;
    const again = await sayTo(nora, { text }), [first, other, his] = ids();
    assert.deepEqual([again.status, again.json.id === first, new Set([first, other, his]).size], [200, true, 3]);
    assert.deepEqual((await says()).filter((s) => s.text === text).map((s) => [s.how, s.by, s.state]), [['steer', 'synthetic-omar', 'unknown'], ['queue', '巡检助理', 'unknown'], ['steer', '巡检助理', 'sent']]);
    srv.db.prepare("UPDATE session_says SET created_at = created_at - 541000 WHERE how = 'queue' AND state = 'unknown'").run();
    assert.notEqual((await sayTo(nora, { text, how: 'queue' })).json.id, other, '过了时限，节点可能已经不记得那个编号了');
  });
  await check('等节点的时候被收回授予、被吊销登记：清单和内容不交出去，话不再发第二次，写着没送', async () => {
    const take = { 收回授予: (use) => give(use.id, [], PASSWORD), 吊销登记: (use) => srv.call('DELETE', '/api/mcp/sessions/' + use.id, PASSWORD) };
    for (const [how, off] of Object.entries(take)) for (const tool of ENTER) {
      const use = await enter(`synthetic-gone-${how === '收回授予' ? 'a' : 'b'}-${ENTER.indexOf(tool)}`), before = one.requests.length;
      one.during = async () => { one.during = undefined; assert.equal((await off(use)).status, 200); };
      one.busy = true;
      const got = await use(tool, tool === 'session_list' ? { node: 'peer_01' } : { node: 'peer_01', session, text: asked + how });
      one.busy = false;
      assert.deepEqual([why(got), /peer_|合成席位|合成过程/.test(got.text), one.requests.length - before], [[403, 'session_agent_revoked'], false, 1], how + tool);
      if (tool === 'session_say') assert.deepEqual([(await says())[0].state, (await says())[0].result], ['refused', 'session_agent_revoked']);
      assert.notEqual((await use(tool, { node: 'peer_01', session, text: asked })).status, 200);
      assert.equal(one.requests.length - before, 1);
    }
    // 每一台都要清单时，也不当成「那台没应答」
    const use = await enter('synthetic-gone-c');
    one.during = async () => { one.during = undefined; await give(use.id, [], PASSWORD); };
    assert.deepEqual(why(await use('session_list')), [403, 'session_agent_revoked']);
  });
  await check('十分钟里最多说三十句，写明过几分钟再说；别的登记不受影响', async () => {
    const pace = await enter('synthetic-pace');
    for (let n = 0; n < 30; n++) assert.equal((await sayTo(pace, { text: asked + n })).status, 200, String(n));
    const before = one.requests.length, got = await sayTo(pace);
    assert.deepEqual([why(got), /过 (9|10) 分钟再说/.test(got.text), one.requests.length, (await sayTo(omar)).status], [[429, 'session_say_too_many'], true, before, 200]);
    srv.db.prepare('UPDATE session_says SET created_at = created_at - 600000 WHERE author = ?').run('synthetic-pace');
    assert.equal((await sayTo(pace)).status, 200);
  });
  await check('说过的每一句只给登录着的属主看：没登录、管理口令、命令行、智能体的令牌、普通人、系统管理员、别的网站都不行；新的在前，一次一百句，往前翻得到；原话留三十天', async () => {
    for (const [opts, status] of [[{}, 401], [PASSWORD, 401], [{ headers: { authorization: 'Bearer ' + nora.token } }, 401], [alpha, 403], [{ viewer: SESSIONS.beta }, 403], [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403]]) {
      const got = await srv.call('GET', SAYS, opts);
      assert.deepEqual([got.status, got.text.includes(asked)], [status, false], JSON.stringify(opts));
    }
    assert.equal((await cli('GET', SAYS)).status, 401);
    for (const before of ['x', '0', '-1', '1.5']) assert.equal((await srv.call('GET', SAYS + '?before=' + before, owner)).status, 400, before);
    const add = srv.db.prepare("INSERT INTO session_says (id, mcp_session, author, node, session, how, text, created_at, state, result) VALUES (?, ?, '合成旧的', 'peer_01', ?, 'queue', ?, ?, 'sent', 'queued')"), day = 86_400_000, start = Date.now() - 29 * day;
    for (let n = 0; n < 250; n++) add.run('say_old_' + n, omar.id, session, '合成旧话', start + n);
    add.run('say_older', omar.id, session, '合成更旧的话', start - 2 * day);
    const page = await says(), older = await says(owner, '?before=' + page.at(-1).at);
    assert.deepEqual([page.length, page.every((s, i) => !i || s.at <= page[i - 1].at), older.length, older.some((s) => page.some((p) => p.id === s.id))], [100, true, 100, false]);
    assert.deepEqual([(await sayTo(omar, { text: asked + '清一下' })).status, srv.db.prepare("SELECT text FROM session_says WHERE id = 'say_older'").get().text, srv.db.prepare("SELECT text FROM session_says WHERE id = 'say_old_0'").get().text], [200, '', '合成旧话']);
    srv.db.prepare("DELETE FROM session_says WHERE author = '合成旧的'").run();
    add.run('say_same', omar.id, session, '合成同一刻', Date.now() + 60_000);
    assert.equal((await sayTo(omar, { text: asked + '同一刻' })).status, 200);
    const [last, same] = await says();
    assert.deepEqual([last.text, last.at - same.at], [asked + '同一刻', 1], '一句一个时刻，翻页不漏');
    srv.db.prepare("DELETE FROM session_says WHERE author = '合成旧的' OR created_at > ?").run(Date.now());
  });
  await check('智能体每次进会话也留一行：谁、哪个节点、哪个会话、做了什么、结果；不含内容', async () => {
    const lines = srv.log.split('\n').filter((l) => l.startsWith('{') && l.includes('"source":"node-sessions"')).map((l) => JSON.parse(l)).filter((l) => l.by === 'mcp:synthetic-nora-2');
    for (const action of ['list', 'read', 'queue', 'steer']) assert(lines.some((l) => l.action === action && l.node === 'peer_01' && l.status === 200), action);
    assert(lines.every((l) => !('own' in l)) && lines.some((l) => l.status === 409));
  });

  await check('等他去那台页面上点「允许」的配对：照给，名字只当文字，去处只收那台上的路径；认不出是哪一种的也列；那台说不出来的不写成「没有」', async () => {
    const listed = async () => (await srv.call('GET', LIST + '?node=peer_01', owner)).json;
    assert(!('clicks' in await listed()));
    const since = 1_790_000_000_000, until = since + 600_000, link = '/__dsh_a2a_nexus/?pairing=p1', whole = { id: 'p1', kind: 'terminal', name: '合成终端', code: '4821', scope: ['session.list', '*', 'desk.ask:' + 'k'.repeat(32)], days: 30, since, until, link };
    one.clicks = [whole, { id: 'p2', kind: 'host', name: '名'.repeat(100), since, until, link, token: '不该出来的' }, { id: 'p3', kind: 'not-seen-before', name: '合成', link, scope: [], days: 0 },
      null, '不是一行', { ...whole, id: '' }, { ...whole, id: 7 }, { ...whole, id: '有 空格' }, ...[undefined, 7, '', 'x', 'javascript:alert(1)', 'https://evil.invalid/', '//evil.invalid', '/\\evil.invalid', '/a b', '/' + 'a'.repeat(501)].map((bad) => ({ ...whole, link: bad }))];
    const got = await listed();
    assert.deepEqual(got.clicks, [{ ...whole }, { id: 'p2', kind: 'host', name: '名'.repeat(80) + '…', link, since, until }, { id: 'p3', kind: 'not-seen-before', name: '合成', link }]);
    assert(!JSON.stringify(got).includes('不该出来的'));
    one.clicks = [{ ...whole, scope: ['长'.repeat(65), 7, '', ...Array.from({ length: 30 }, (_, i) => 's' + i)] }];
    assert.deepEqual((await listed()).clicks[0].scope, ['长'.repeat(64) + '…', ...Array.from({ length: 17 }, (_, i) => 's' + i)], '太长的截了写明，太多的不收');
    one.clicks = Array.from({ length: 60 }, (_, i) => ({ ...whole, id: 'p' + i }));
    assert.equal((await listed()).clicks.length, 50);
    one.clicks = [];
    assert.deepEqual((await listed()).clicks, [], '一个都没有，和说不出来是两回事');
    one.clicks = '不是清单';
    assert(!('clicks' in await listed()));
    one.clicks = undefined;
  });

  await check('等节点期间收回了属主：内容不交出去，也不再发第二次', async () => {
    // 每一轮给甲一条新的授予，等节点时把它撤掉
    const withdrawnDuring = async (method, path, body, first) => {
      const revoke = await makeOwner();
      assert.equal((await srv.call('GET', LIST, alpha)).status, 200, '撤之前是属主');
      await first?.();
      one.during = async () => { one.during = undefined; await revoke(); };
      return srv.call(method, path, { ...alpha, body });
    };
    try {
      const list = await withdrawnDuring('GET', LIST + '?node=peer_01');
      assert.deepEqual([list.status, list.json.code, 'sessions' in list.json], [403, 'node_session_owner_required', false]);
      const read = await withdrawnDuring('GET', at('peer_01'));
      assert.deepEqual([read.status, read.json.code, 'events' in read.json], [403, 'node_session_owner_required', false]);
      one.busy = true;
      const before = one.requests.length;
      assert.equal((await withdrawnDuring('POST', MSG, say('queue'))).status, 403);
      assert.deepEqual(one.requests.slice(before).map((r) => r.body.mode), ['trigger'], '只有先试的那一次');
      one.busy = false;
      const own = one.requests.length + 2;
      assert.equal((await withdrawnDuring('POST', MSG, mine({ time_zone: 'Mars/Base' }), () => pairVoice(alpha))).status, 403);
      assert.deepEqual(heardSince(own), [[1, 'trigger', 'user:alpha', 'Mars/Base', null]], '亲手发的也一样：时区不认，也不再发第二次');
      // 点回答：先问那个会话说不说得了话，问的时候人不是属主了，说得了的不发，说不了的也不记成他答过
      for (const target of [session, other]) {
        const { id } = await ask({ session: target, title: '等的时候收回了' + target }, milo), from = one.requests.length;
        assert.equal((await withdrawnDuring('POST', DRAFTS, { id, action: 'pick', answer: 0, request_id: 'fixture-pick' })).status, 403);
        assert.deepEqual([prompts(from), (await fate(id, milo)).state], [[], 'waiting'], target);
      }
      one.opening = PLACES;
      const places = await withdrawnDuring('GET', OPEN + '?node=peer_01', undefined, () => pairVoice(alpha));
      assert.deepEqual([places.status, places.json.code, 'machines' in places.json], [403, 'node_session_owner_required', false]);
    } finally { one.during = undefined; one.busy = false; }
    assert.equal((await srv.call('GET', LIST + '?node=peer_01', owner)).status, 200);
  });
  await check('等节点期间节点被停用：409，内容不交出去，亲手发的也不再发第二次', async () => {
    const status = srv.db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_01'");
    await pairVoice();
    one.during = () => { one.during = undefined; status.run('disabled'); };
    try {
      const read = await srv.call('GET', at('peer_01'), owner);
      assert.deepEqual([read.status, 'events' in read.json], [409, false]);
      status.run('active');
      one.during = () => { one.during = undefined; status.run('disabled'); };
      const before = one.requests.length;
      assert.equal((await post(mine({ time_zone: 'Mars/Base' })))[0], 409);
      assert.equal(heardSince(before).length, 1);
    } finally { one.during = undefined; status.run('active'); }
  });
  await check('每次操作留一行：谁、哪个节点、哪个会话、做了什么、结果；不含内容和凭据', async () => {
    const audit = srv.log.split('\n').filter((l) => l.startsWith('{') && l.includes('"source":"node-sessions"')).map((l) => JSON.parse(l));
    for (const action of ['list', 'read', 'steer', 'queue', 'stop']) assert(audit.some((r) => r.action === action && r.by === 'user:root-admin' && r.node === 'peer_01' && r.status === 200), action);
    assert(audit.some((r) => r.status === 403 && r.by === 'user:alpha'), '被拒的也留');
    for (const r of audit) assert.deepEqual(Object.keys(r).sort(), ['action', 'at', 'by', ...(r.status === 200 ? [] : ['code']), 'node', ...('own' in r ? ['own'] : []), 'session', 'source', 'status', ...('why' in r ? ['why'] : [])]);
    assert(audit.filter((r) => r.status !== 200).every((r) => /^[\w-]{1,64}$/.test(r.code) && /^[\w-]{1,64}$/.test(r.why ?? 'x')) && audit.every((r) => r.status !== 200 || !('why' in r)), '没办成的写是哪一种，只有代号');
    const own = audit.filter((r) => r.own);
    assert(own.length > 9 && own.every((r) => r.own === true && ['steer', 'queue', 'open', 'permit', 'answer'].includes(r.action)) && own.some((r) => r.status === 409), '标着亲手发的，留的那行写明；不送的也留');
    for (const [action, target] of [['open', 'claude-code:synthetic-0'], ['open', CLOSED], ['permit', other], ['answer', other], ['answer', session]]) assert(own.some((r) => r.action === action && r.session === target && r.status === 200), action);
    assert(audit.some((r) => r.action === 'open-list' && r.session === null && !r.own) && own.some((r) => r.action === 'open' && r.status === 504 && r.session === null), '问能开在哪、没开成的也留');
    for (const hidden of [said, asked, ...one.tokens, two.token, one.secret, FOLDER, OLDNAME, COMMAND.trim().slice(0, 12), WROTE, '合成选项']) assert(!srv.log.includes(hidden), hidden.slice(0, 8));
  });

  // —— 他亲手办的几样：一份委托一次点齐；会话用哪个模型 ——
  const MODEL = '/api/node-sessions/model', NEAR = `?node=peer_01&session=${session}`;
  const lookAt = (query = NEAR, opts = owner) => srv.call('GET', MODEL + query, opts), swap = (over = {}, opts = owner) => srv.call('POST', MODEL, { ...opts, body: { node: 'peer_01', session, provider: 'yard', model: 'big', effort: 'high', request_id: 'fixture-model', own: true, ...over } });
  const opened = async () => (await srv.call('GET', LIST, owner)).json.nodes.find((n) => n.id === 'peer_01').hands, told = (r) => [r.status, r.json.code ?? r.json.error];
  /** 别的电脑上开着的那个窗口：看它用哪个、给它换一个 */
  const AWAY = `?node=peer_01&session=${encodeURIComponent(other)}`, swapAway = (over = {}, opts = { ...owner, headers: { 'user-agent': CHROME } }) => swap({ session: other, provider: 'claude-code', model: 'fable', ...over }, opts);
  const USED = { provider: 'claude-code', model: 'opus', name: 'Opus 9.1', effort: 'low' }, KIND = { provider: 'claude-code', name: 'Opus', efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }], defaultEffort: 'low' };
  const KINDS = { current: { ...USED, more: '不该交出去' }, models: [{ ...KIND, id: 'opus', note: '最会想', secret: '不该交出去' }, { ...KIND, id: 'fable', name: 'Fable' }], touches: [], more: '不该交出去' };
  const EFFORTS = [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], CATALOG = { current: { provider: 'yard', model: 'small', effort: 'low' }, unlisted: ['合成没应答的'], models: [
    { provider: 'yard', id: 'small', name: '小号', note: '快', efforts: EFFORTS, defaultEffort: 'low', secret: '不该交出去' }, { provider: 'field', id: 'big', name: '大号', efforts: [] }, { provider: 'elsewhere', id: 'x', name: '别家的', efforts: [] }] };
  /** 带着管理口令的普通人：写请求总门放他过去，挡他的是服务里那一道 */
  const lent = { ...alpha, headers: { 'x-admin-token': ADMIN } };
  await check('看模型、换模型：没登录、管理口令、命令行、智能体、普通人、带着管理口令的普通人、系统管理员、别的网站都不行；没标成他亲手点的、写法不对的、别家的会话，都不往节点发', async () => {
    const before = heard(), token = (await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-chooser', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } })).json.token;
    for (const [opts, seen, made] of [[{}, 401, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401, 401], [alpha, 403, 403], [lent, 403, 403], [{ viewer: SESSIONS.beta }, 403, 403], [{ headers: { authorization: 'Bearer ' + token } }, 401, 403], [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403, 403]]) {
      for (const [query, act] of [[NEAR, swap], [AWAY, swapAway]]) assert.deepEqual([(await lookAt(query, opts)).status, (await act({}, opts)).status], [seen, made], query + JSON.stringify(opts).slice(0, 80));
    }
    for (const [id, query] of [[session, NEAR], [other, AWAY]]) assert.deepEqual([(await cli('GET', MODEL + query)).status, (await cli('POST', MODEL, { node: 'peer_01', session: id, provider: 'yard', model: 'big', request_id: 'x', own: true })).status], [401, 401]);
    for (const act of [swap, swapAway]) { assert.deepEqual(told(await act({ own: undefined })), [403, 'owner_voice_by_hand']); assert.deepEqual(told(await act({}, { ...owner, headers: { origin: null } })), [403, 'owner_voice_page_required']); }
    for (const [bad, code] of [[{ provider: '' }, 'provider_invalid'], [{ provider: 7 }, 'provider_invalid'], [{ model: 'a\nb' }, 'model_invalid'], [{ model: undefined }, 'model_invalid'], [{ effort: '' }, 'effort_invalid'], [{ session: 'x' }, 'session_invalid'], [{ request_id: undefined }, 'request_id_invalid'], [{ node: 'peer_zz' }, 'node_invalid']]) assert.deepEqual(told(await swap(bad)), [400, code], JSON.stringify(bad));
    for (const query of ['?node=peer_01', '?node=peer_01&session=x', `?session=${session}`]) assert.equal((await lookAt(query)).status, 400, query);
    assert.equal(heard(), before);
  });
  await check('哪一份委托都只有属主要得来、领得走：普通人不行，带着管理口令的普通人也不行，那台一次都没收到', async () => {
    const before = heard();
    for (const [use, code] of [['voice', 'owner_voice_required'], ['hands', 'owner_hands_required'], ['files', 'session_files_owner_required'], ['sessions', 'node_session_owner_required']]) for (const body of [{ action: 'start', node: 'peer_01' }, { action: 'poll', handle: '00000000-0000-0000-0000-000000000000' }]) {
      assert.equal((await pair({ use, ...body }, alpha)).status, 403, use); assert.deepEqual(told(await pair({ use, ...body }, lent)), [403, code], use);
    }
    assert.equal(heard(), before);
  });
  await check('还没开通的那台：清单上写明，看和换都回没开通，不拿别的委托去试；配了本人的话也不算开通', async () => {
    const before = one.requests.length;
    assert.deepEqual([await opened(), await voiceOn(), told(await lookAt()), told(await swap())], [false, true, [409, 'owner_hands_refused'], [409, 'owner_hands_refused']]);
    assert.deepEqual(one.requests.slice(before).filter((r) => r.path.endsWith('/model')), []);
  });
  const askedModel = (before) => one.requests.slice(before).filter((r) => r.path.endsWith('/model'));
  await check('别的电脑上的窗口，看有哪些：走他本人说话的那一份，不用开通换模型；在用的是哪一版、换了还动到什么照那台说的给；放行的几家只管节点自己的会话；节点多写的不交出去', async () => {
    one.picks = KINDS; const before = one.requests.length, got = await lookAt(AWAY), [sent, ...more] = askedModel(before);
    assert.deepEqual([sent?.method, sent?.query, sent?.by, more.length, await opened()], ['GET', { id: other }, 1, 0, false]);
    assert.deepEqual(got.json, { ok: true, current: USED, models: [{ ...KIND, id: 'opus', note: '最会想' }, { ...KIND, id: 'fable', name: 'Fable' }], touches: [] });
    const now = async (more) => { one.picks = { ...KINDS, ...more }; return (await lookAt(AWAY)).json; };
    for (const [touches, seen] of [[['open', '不该交出去', 'new', 7], ['new', 'open']], [undefined, undefined], ['new', undefined], [{}, undefined]]) assert.deepEqual((await now({ touches })).touches, seen, '没说动不动到别的，不替它说只换这一个');
    assert.equal((await now({ current: { ...USED, name: '长'.repeat(200) } })).current.name, '长'.repeat(100) + '…');
    assert.deepEqual([(await now({ current: { ...USED, name: 7 } })).current, (await now({ current: { name: '只有名字' } })).current], [{ provider: 'claude-code', model: 'opus', effort: 'low' }, undefined]);
  });
  await check('给窗口换一个：他亲手点的才送，送一次，写明是他、是哪个浏览器；浏览器的编号只在服务端读得到的 cookie 里；换成了哪个、它在忙的几时起用，照那台说的给', async () => {
    one.picks = { ...KINDS, made: { from: { model: 'next', effort: 'turn', more: '不该交出去' } } }; const before = one.requests.length, got = await swapAway(), [sent, ...more] = askedModel(before), { speaker, browser, ...rest } = sent.body, key = keyOf(got);
    assert.deepEqual([got.status, got.json], [200, { ok: true, current: { provider: 'claude-code', model: 'fable', name: 'Fable 9.0', effort: 'high' }, was: USED, from: { model: 'next', effort: 'turn' } }]);
    assert.deepEqual([more.length, sent.by, speaker.kind, speaker.id, rest], [0, 1, 'owner', ME, { id: other, provider: 'claude-code', model: 'fable', effort: 'high', request_id: 'fixture-model' }]);
    assert.match(key, /^[A-Za-z0-9_-]{43}$/); assert.match(browser.id, /^[A-Za-z0-9_-]{43}$/); assert.notEqual(browser.id, key); assert.match(browser.name, /^Chrome · Windows · [\d.]+$/);
    for (const secret of [key, browser.id]) assert(!got.text.includes(secret) && !srv.log.includes(secret), '编号露出来了');
    const said = one.requests.length; await send(into(), { ...owner, headers: { cookie: `session_id=${OWNER}; wm_browser=${key}` } }); assert.equal(typedSince(said)[0].body.browser.id, browser.id, '和说话是同一个浏览器：点过一次「允许」，两样都算');
    for (const [from, seen] of [[{ model: 'later', effort: 7 }, {}], [{ effort: 'turn' }, { effort: 'turn' }], ['next', undefined], [null, undefined]]) { one.picks = { ...KINDS, made: { from } }; assert.deepEqual((await swapAway()).json.from, seen); }
    one.picks = { ...KINDS, made: { current: undefined } }; assert.deepEqual(told(await swapAway()), [502, 'node_session_node_response'], '没说现在是哪个，不当成换成了');
  });
  await check('窗口没换成的照实说：为什么、要对的短码原样给，多带的不给；不让这个浏览器来的、要他先去点的，都不当成那一份委托没了', async () => {
    for (const [status, code, more] of [[409, 'window', { why: 'dialog' }], [409, 'window', { why: 'draft' }], [409, 'browser-asks', { confirm: 'KQXD' }], [409, 'browser-refused', {}], [409, 'model-unavailable', {}], [400, 'effort', {}], [503, 'model-unconfirmed', {}], [504, 'machine-silent', {}], [409, 'ambiguous-session', {}], [409, 'no-model', { why: 'no-entry' }], [409, 'no-model', { why: 'older' }]]) {
      one.picks = [status, { ok: false, code, error: '合成报错', ...more, secret: '不该交出去' }]; const before = one.requests.length, { json } = await swapAway();
      assert.deepEqual([json.code, json.why, json.confirm, 'secret' in json, askedModel(before).length, await voiceOn()], [code, more.why, more.confirm, false, 1, true], code);
    }
    one.picks = [409, { ok: false, code: 'no-model', error: '合成报错', why: 'no-entry' }]; assert.deepEqual([told(await lookAt(AWAY)), (await lookAt(AWAY)).json.why], [[409, 'no-model'], 'no-entry'], '看有哪些的时候也一样');
    for (const why of ['else', 7, ['older'], undefined]) { one.picks = [409, { ok: false, code: 'no-model', error: '合成报错', why }]; assert.equal((await swapAway()).json.why, undefined, '没见过的原因不往外递'); }
    one.picks = KINDS;
  });
  await check('0.8.48 以前的那台不许拿本人的话那一份来换窗口的模型：看和换都写明那台还没升级；那一份还好好的，他接着说话照样送到', async () => {
    one.picks = undefined; const before = one.requests.length;
    assert.deepEqual([told(await lookAt(AWAY)), told(await swapAway())], [[409, 'session_model_node_version'], [409, 'session_model_node_version']]);
    const [status] = await post(mine()); assert.deepEqual([askedModel(before).map((r) => r.by), await voiceOn(), status, heardSince(before).map(([by]) => by)], [[1, 1], true, 200, [1]]);
  });
  await check('他本人的话那一份真收回了的：写明这台现在不认、没有换，清单上跟着写没了，不再拿它去问；再配一份就又好了', async () => {
    one.picks = KINDS; one.revoked = 1; const lost = await swapAway(); assert.deepEqual([told(lost), lost.json.error, await voiceOn()], [[409, 'owner_voice_refused'], '这台现在不认你本人的话。没有换。', false]);
    const before = one.requests.length; assert.deepEqual([told(await lookAt(AWAY)), askedModel(before)], [[409, 'owner_voice_refused'], []]);
    one.revoked = false; await pairVoice(); assert.equal((await lookAt(AWAY)).status, 200);
  });
  await check('另一个属主没配过自己的那一份：窗口的模型看不了也换不了，不借别人的，一次都没问到那台', async () => {
    const revoke = await makeOwner(), before = one.requests.length;
    try { assert.deepEqual([told(await lookAt(AWAY, alpha)), told(await swapAway({}, alpha)), askedModel(before)], [[409, 'owner_voice_refused'], [409, 'owner_voice_refused'], []]); } finally { await revoke(); one.picks = undefined; }
  });
  await check('开通：三样一次点齐、管一年，写明到那台的哪一行去点；点过以后清单上写着开通了，令牌不落在明处', async () => {
    one.revoked = 1; assert.deepEqual([await post(mine()), await voiceOn()], [[409, 'owner_voice_refused'], false], '以前「本人的话」那一份先收回，看新的这一份顶不顶得上');
    const before = one.requests.length, use = 'hands', started = await pair({ use, action: 'start', node: 'peer_01' }), [begun] = one.requests.slice(before);
    assert.deepEqual(begun.body, { action: 'start', name: '工作台市场：你本人说话、换模型、重置会话', scope: HANDS, days: 365 });
    const url = new URL(started.json.url); assert.deepEqual([url.host, url.pathname, [...url.searchParams.keys()], !!url.searchParams.get('pairing')], [new URL((await srv.call('GET', LIST, owner)).json.nodes.find((n) => n.id === 'peer_01').url).host, '/__dsh_a2a_nexus/', ['pairing'], true]);
    assert.deepEqual([await opened(), (await pair({ action: 'poll', handle: started.json.handle })).status], [false, 404], '拿别的用途来领，领不到');
    assert.equal((await pair({ use, action: 'poll', handle: started.json.handle }, alpha)).status, 403);
    assert.deepEqual([(await pair({ use, action: 'poll', handle: started.json.handle })).json, await opened(), await voiceOn()], [{ ok: true, state: 'approved' }, true, true]);
    assert(!readFileSync(join(srv.data, 'vault', 'default.json'), 'utf8').includes(one.tokens[2])); one.revoked = false;
  });
  await check('看有哪些：现在用的哪个、每个有哪几档照节点说的给；部署没放行的那几家不列，认不全的不列，节点多写的不交出去', async () => {
    one.models = CATALOG; const before = one.requests.length, got = await lookAt(), [sent, ...more] = one.requests.slice(before);
    assert.deepEqual([sent.path, sent.query, sent.by, sent.method, more.length], ['/__dsh_a2a/user/session/model', { id: session }, 2, 'GET', 0]);
    assert.deepEqual(got.json, { ok: true, current: CATALOG.current, models: [{ provider: 'yard', id: 'small', name: '小号', note: '快', efforts: EFFORTS, defaultEffort: 'low' }, { provider: 'field', id: 'big', name: '大号', efforts: [] }] });
    const rows = async (...models) => { one.models = { models }; const { json } = await lookAt(); return [json.current, json.models]; }, a = { provider: 'yard', id: 'a' };
    assert.deepEqual(await rows(null, 'x', { ...a, id: '' }, { ...a, provider: 7 }, { id: 'a' }, { ...a, efforts: 'x', defaultEffort: 'low' }, { ...a, id: 'b', name: ' ', efforts: [null, { id: '' }, { id: 'low' }], defaultEffort: 'max' }), [undefined, [{ provider: 'yard', id: 'a', name: 'a', efforts: [] }, { provider: 'yard', id: 'b', name: 'b', efforts: [{ id: 'low', name: 'low' }] }]]);
    assert.equal((await rows(...Array.from({ length: 230 }, (_, i) => ({ ...a, id: 'm' + i }))))[1].length, 200);
    assert.equal((await rows({ ...a, efforts: Array.from({ length: 30 }, (_, i) => ({ id: 'e' + i })) }))[1][0].efforts.length, 20);
    one.models = { current: { provider: 'elsewhere', model: 'x' }, models: [] }; assert.deepEqual((await lookAt()).json, { ok: true, current: { provider: 'elsewhere', model: 'x' }, models: [] }, '正用着没放行的，照实写');
    for (const [unlisted, missed] of [[['合成没应答的', 7, '', '长'.repeat(101)], ['合成没应答的', '长'.repeat(100) + '…']], [Array(30).fill('x'), Array(20).fill('x')], ['x', undefined], [[''], undefined]]) { one.models = { models: CATALOG.models.slice(2), unlisted }; assert.deepEqual((await lookAt()).json.missed, missed, '放行的一个都没列出来，写明谁没应答'); }
    for (const [odd, status, code] of [[{ models: 'x' }, 502, 'node_session_node_response'], [404, 409, 'session_model_node_version'], [[501, { ok: false, code: 'no-model-api', error: 'x' }], 501, 'no-model-api'], [[404, { ok: false, code: 'unknown-session', error: 'x' }], 404, 'unknown-session']]) { one.models = odd; assert.deepEqual(told(await lookAt()), [status, code]); }
  });
  await check('换一个：哪个模型、哪一档原样送，写明是他本人；换成了哪个照节点说的写；没放行的那一家不发；换不成的照实说', async () => {
    one.models = CATALOG; const before = one.requests.length, got = await swap(), [sent, ...more] = one.requests.slice(before), { speaker, ...rest } = sent.body;
    assert.deepEqual([got.status, got.json, sent.path, sent.by, speaker.kind, speaker.id, rest, more.length], [200, { ok: true, current: { provider: 'yard', model: 'big', effort: 'high' }, was: { provider: 'yard', model: 'small' } }, '/__dsh_a2a/user/session/model', 2, 'owner', ME, { id: session, provider: 'yard', model: 'big', effort: 'high', request_id: 'fixture-model' }, 0]);
    assert.equal('effort' in (await swap({ effort: undefined }), one.requests.at(-1).body), false);
    const sofar = one.requests.length; assert.deepEqual([told(await swap({ provider: 'elsewhere' })), one.requests.length], [[403, 'session_model_provider'], sofar]);
    for (const [status, code] of [[409, 'model-unavailable'], [409, 'not-live'], [500, 'model-failed'], [409, 'request-id-conflict']]) { one.models = [status, { ok: false, code, error: 'x', why: code === 'not-live' ? 'memory' : undefined }]; const r = await swap(); assert.deepEqual([...told(r), r.json.why], [status, code, code === 'not-live' ? 'memory' : undefined]); }
    one.models = [200, { ok: true, id: session }]; assert.deepEqual(told(await swap()), [502, 'node_session_node_response'], '没说现在是哪个，不当成换成了');
    one.models = 404; assert.deepEqual(told(await swap()), [409, 'session_model_node_version']); one.models = CATALOG;
  });
  await check('点过这一份以后，给别的电脑上的窗口换模型也走它', async () => {
    one.picks = KINDS; const before = one.requests.length; assert.deepEqual([(await lookAt(AWAY)).status, (await swapAway()).status, askedModel(before).map((r) => r.by)], [200, 200, [2, 2]]); one.picks = undefined;
    assert.deepEqual([told(await lookAt(AWAY)), await opened()], [[404, 'unknown-session'], true], '旧版那台认不得窗口的编号');
  });
  await check('点过这一份以后，本人的话也走它；那台收回了：看和换马上当没开通，本人的话退回原来那一份，不当成代办发出去', async () => {
    const say1 = async () => { const before = one.requests.length, [status] = await post(mine()); return [status, heardSince(before).map(([by, , who]) => [by, who])]; };
    assert.deepEqual(await say1(), [200, [[2, ME]]]); await pairVoice(); one.revoked = 2;
    const from = one.requests.length; assert.deepEqual([await post(mine()), heardSince(from).map(([by]) => by)], [[409, 'owner_voice_refused'], [2]], '说的时候才发现收回了：写明这句没发，不悄悄换一份再发');
    assert.deepEqual([told(await lookAt()), await opened(), await voiceOn()], [[409, 'owner_hands_refused'], false, true]);
    assert.deepEqual(await say1(), [200, [[1, ME]]]); one.revoked = false; one.models = undefined;
    const { log } = srv; for (const word of ['不该交出去', one.tokens[2]]) assert(!log.includes(word));
    assert(log.includes('"action":"model"') && log.includes('"action":"model-look"'), '谁几时看过、换过，留一行');
  });

  await check('等那台答复的时候，他不是属主了、那台停用了：能换哪些、换成了哪个都不交出去', async () => {
    const status = srv.db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_01'"), pairHands = async (opts) => { const { handle } = (await pair({ use: 'hands', action: 'start', node: 'peer_01' }, opts)).json; assert.equal((await pair({ use: 'hands', action: 'poll', handle }, opts)).json.state, 'approved'); };
    const during = (run) => { one.during = async () => { one.during = undefined; await run(); }; }, bare = (r) => [r.status, 'models' in r.json, 'current' in r.json];
    one.models = CATALOG; one.picks = KINDS;
    try {
      for (const act of [(opts) => lookAt(NEAR, opts), (opts) => swap({}, opts), (opts) => lookAt(AWAY, opts), (opts) => swapAway({}, opts)]) {
        const revoke = await makeOwner(); await pairHands(alpha); during(revoke); assert.deepEqual(bare(await act(alpha)), [403, false, false], '他不是属主了');
        await pairHands(owner); during(() => status.run('disabled')); assert.deepEqual(bare(await act(owner)), [409, false, false], '那台停用了'); status.run('active');
        assert.equal((await act(owner)).status, 200);
      }
    } finally { one.during = one.models = one.picks = undefined; status.run('active'); }
  });

  // —— 原地重置 ——
  const RESET = '/api/node-sessions/reset', AIM = '合成目标：把三号泵的底稿补齐';
  const lookReset = (query = NEAR, opts = owner) => srv.call('GET', RESET + query, opts), goReset = (over = {}, opts = owner) => srv.call('POST', RESET, { ...opts, body: { node: 'peer_01', session, request_id: 'fixture-reset', own: true, ...over } });
  const CAN = { can: true, turns: 312, messages: 41, keeps: 20, queued: 2, schedules: ['每天 09:00 合成定时', '合成二'], goal: { objective: AIM, phase: 'active', more: '不该交出去' }, model: { provider: 'yard', model: 'small', reasoningEffort: 'low', more: '不该交出去' }, permission: 'default', plan: true, stopped: true };
  const LAST = { operation: 'op-1', at: 1_790_000_000_000, endedAt: 1_790_000_004_000, step: 'done', backup: 'session-backup-1', backupCut: true, missing: [{ what: 'model', was: 'yard small low', why: 'Error: gone' }, { what: 'words', was: '合成：排着的那句', key: 'k1', cut: true }] };
  /** 挂着定时的会话也重置得了的那一版，和差一点的 */
  const NOW = '0.8.49', BEFORE = [undefined, '0.8.30', '0.8.48', '0.8.49-rc.1'];
  const pairHands = async (opts) => { const { handle } = (await pair({ use: 'hands', action: 'start', node: 'peer_01' }, opts)).json; assert.equal((await pair({ use: 'hands', action: 'poll', handle }, opts)).json.state, 'approved'); };
  await check('重置：没登录、管理口令、命令行、智能体、普通人、带着管理口令的普通人、系统管理员、别的网站，看和做都不行；没标成他亲手点的、写法不对的、别家的会话，都不往节点发', async () => {
    const before = heard(), token = (await srv.call('POST', '/api/mcp/sessions', { body: { name: 'synthetic-resetter', responsibility: 'system' }, headers: { ...LOCAL, 'x-admin-token': ADMIN } })).json.token;
    for (const [opts, seen, made] of [[{}, 401, 403], [{ headers: { 'x-admin-token': ADMIN } }, 401, 401], [alpha, 403, 403], [lent, 403, 403], [{ viewer: SESSIONS.beta }, 403, 403], [{ headers: { authorization: 'Bearer ' + token } }, 401, 403], [{ ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' } }, 403, 403]]) {
      assert.deepEqual([(await lookReset(NEAR, opts)).status, (await goReset({}, opts)).status], [seen, made], JSON.stringify(opts).slice(0, 80));
    }
    assert.deepEqual([(await cli('GET', RESET + NEAR)).status, (await cli('POST', RESET, { node: 'peer_01', session, request_id: 'x', own: true })).status], [401, 401]);
    assert.deepEqual(told(await goReset({ own: undefined })), [403, 'owner_voice_by_hand']); assert.deepEqual(told(await goReset({}, { ...owner, headers: { origin: null } })), [403, 'owner_voice_page_required']);
    for (const [bad, code] of [[{ queue: '' }, 'queue_invalid'], [{ queue: 'both' }, 'queue_invalid'], [{ queue: null }, 'queue_invalid'], [{ queue: ['keep'] }, 'queue_invalid'], [{ session: other }, 'session_invalid'], [{ session: 'x' }, 'session_invalid'], [{ session: undefined }, 'session_invalid'], [{ request_id: undefined }, 'request_id_invalid'], [{ node: 'peer_zz' }, 'node_invalid']]) assert.deepEqual(told(await goReset(bad)), [400, code]);
    for (const query of [`?node=peer_01&session=${encodeURIComponent(other)}`, '?node=peer_01', `?session=${session}`]) assert.equal((await lookReset(query)).status, 400, query);
    assert.equal(heard(), before);
  });
  await check('重置：那台没开通、收回了的，看和做都回没开通，不拿别的委托去试；开通了的才往下走', async () => {
    const off = async () => [told(await lookReset()), told(await goReset())], NO = [[409, 'owner_hands_refused'], [409, 'owner_hands_refused']];
    await pairHands(owner); one.revoked = 2; one.resets = CAN; one.version = NOW;
    const before = one.requests.length; assert.deepEqual(await off(), NO); assert.deepEqual(one.requests.slice(before).filter((r) => r.path.endsWith('/reset')).map((r) => [r.method, r.by]), [['GET', 2]], '那台说不认了以后不再试，也不换一份');
    one.revoked = false; assert.deepEqual(await off(), NO, '重新开通之前都当没开通'); await pairHands(owner); assert.equal((await lookReset()).status, 200);
  });
  await check('看：能重置的写会动到什么，照节点说的给；记录太大没数的是 null；上一次到哪一步、没放回去哪几样；节点多写的不交出去', async () => {
    one.resets = { ...CAN, last: LAST, id: session, more: '不该交出去' }; const before = one.requests.length, got = await lookReset(), [sent, ...more] = one.requests.slice(before);
    assert.deepEqual([sent.path, sent.query, sent.by, sent.method, more.length, got.cache], ['/__dsh_a2a/user/session/reset', { id: session }, 2, 'GET', 0, 'private, no-store']);
    assert.deepEqual(got.json, { ok: true, can: true, turns: 312, messages: 41, keeps: 20, queued: 2, schedules: 2, goal: { objective: AIM, phase: 'active' }, model: { provider: 'yard', model: 'small', effort: 'low' }, permission: 'default', plan: true, stopped: true,
      last: { operation: 'op-1', step: 'done', at: 1_790_000_000_000, ended_at: 1_790_000_004_000, backup: 'session-backup-1', backup_cut: true, missing: [{ what: 'model', was: 'yard small low' }, { what: 'words', was: '合成：排着的那句', cut: true }] } });
    const seen = async (resets) => { one.resets = resets; const { ok, ...rest } = (await lookReset()).json; return rest; };
    assert.deepEqual(await seen({ can: true, turns: null }), { can: true, turns: null, queued: 0, schedules: 0 }, '没写的不补');
    assert.deepEqual(await seen({ can: true, turns: -1, messages: 1.5, keeps: '20', queued: 'x', schedules: 'x', goal: 'x', model: { provider: 'yard' }, permission: 7, plan: 'on', stopped: 1, last: { operation: 'op', step: 'elsewhere' } }), { can: true, queued: 0, schedules: 0 }, '认不出的不照抄');
    const row = async (last) => (await seen({ can: true, turns: 1, last })).last;
    // 0.8.49 起：核对过以后，把另存的那个会话删掉了
    const gone = (backupDeleted) => row({ ...LAST, backupCut: undefined, backupDeleted }), { backup_cut: _cut, ...kept } = got.json.last;
    assert.deepEqual([await gone(true), await gone(false), await gone('true'), await gone(1)], [{ ...kept, backup_deleted: true }, kept, kept, kept]);
    assert.deepEqual(await row({ operation: 'op', step: 'log', shut: true, missing: [null, 'x', { what: 'secret', was: '不该交出去' }, { what: 'words', was: '长'.repeat(20_001) }, { what: 'words', was: ' 合成：一句 ' }] }), { operation: 'op', step: 'log', missing: [{ what: 'words', was: '长'.repeat(20_000) + '…', cut: true }, { what: 'words', was: '合成：一句' }], shut: true }, '我们自己截短的，也说没给全');
    assert.equal((await row({ operation: 'op', step: 'done', missing: Array(80).fill({ what: 'plan', was: 'on' }) })).missing.length, 50);
    for (const bad of [{ step: 'done' }, { operation: '', step: 'done' }, { operation: 'a\nb', step: 'done' }, 'x']) assert.equal(await row(bad), undefined);
  });
  await check('看：现在不能重置的，写是哪一种、为什么；那台旧、说不清、找不到这个会话的照实说', async () => {
    const seen = async (resets) => { one.resets = resets; return lookReset(); };
    assert.deepEqual((await seen({ can: false, code: 'busy', error: 'at work', next: '不该交出去', last: { ...LAST, step: 'failed', error: 'broken ' + '长'.repeat(400), missing: [] } })).json, { ok: true, can: false, code: 'busy', said: 'at work', last: { operation: 'op-1', step: 'failed', at: 1_790_000_000_000, ended_at: 1_790_000_004_000, backup: 'session-backup-1', backup_cut: true, missing: [], said: 'broken ' + '长'.repeat(293) + '…' } });
    assert.equal((await seen({ can: true, turns: 1, last: { ...LAST, error: '上一次的话' } })).json.last.said, undefined, '没有不成的，不带');
    assert.deepEqual((await seen({ can: false, code: 'not-live', why: 'memory', error: '长'.repeat(400) })).json, { ok: true, can: false, code: 'not-live', why: 'memory', said: '长'.repeat(300) + '…' });
    for (const [odd, status, code] of [[{}, 502, 'node_session_node_response'], [{ can: 'yes' }, 502, 'node_session_node_response'], [404, 409, 'session_reset_node_version'], [405, 409, 'session_reset_node_version'], [[404, { ok: false, code: 'unknown-session', error: 'x' }], 404, 'unknown-session'], [[409, { ok: false, code: 'archived', error: 'x' }], 409, 'archived'], [[503, { ok: false, code: 'audit', error: 'x' }], 503, 'audit']]) assert.deepEqual(told(await seen(odd)), [status, code]);
  });
  await check('做：编号和「放回去／撤掉」原样送，写明是他本人；没写的不替他选；当场只答一个编号；不接的照实说，要他选、在忙、没叫醒的认得出', async () => {
    one.resets = CAN; const sent = async (over) => { const before = one.requests.length, got = await goReset(over), rows = one.requests.slice(before); assert.equal(rows.length, 1); const { speaker, ...rest } = rows[0].body; assert.deepEqual([rows[0].path, rows[0].by, speaker.kind, speaker.id], ['/__dsh_a2a/user/session/reset', 2, 'owner', ME]); return [got.status, got.json, rest]; };
    assert.deepEqual(await sent({}), [200, { ok: true, operation: 'op-synthetic-1' }, { id: session, request_id: 'fixture-reset' }]);
    for (const queue of ['keep', 'drop']) assert.deepEqual((await sent({ queue }))[2], { id: session, queue, request_id: 'fixture-reset' });
    for (const [status, code, why] of [[409, 'queued'], [409, 'busy'], [409, 'resetting'], [409, 'not-live', 'memory'], [409, 'not-live', 'excluded'], [409, 'request-id-conflict'], [501, 'no-reset-plugin'], [503, 'audit'], [404, 'unknown-session']]) { one.resets = [status, { ok: false, code, error: 'x', why }]; const r = await goReset(); assert.deepEqual([...told(r), r.json.why], [status, code, why]); }
    one.resets = [202, { ok: true, id: session }]; assert.deepEqual(told(await goReset()), [502, 'node_session_node_response'], '没给编号的，不当成开始了');
    one.resets = 404; assert.deepEqual(told(await goReset()), [409, 'session_reset_node_version']);
  });
  await check('重置：等那台答复的时候，他不是属主了、那台停用了：会动到什么、开始了没有都不交出去；留痕只写谁几时看过、做过，不写目标和没放回去的话', async () => {
    const status = srv.db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_01'"), during = (run) => { one.during = async () => { one.during = undefined; await run(); }; }, bare = (r) => [r.status, 'can' in r.json, 'operation' in r.json];
    one.resets = { ...CAN, last: LAST };
    try {
      for (const act of [(opts) => lookReset(NEAR, opts), (opts) => goReset({}, opts)]) {
        const revoke = await makeOwner(); await pairHands(alpha); during(revoke); assert.deepEqual(bare(await act(alpha)), [403, false, false], '他不是属主了');
        await pairHands(owner); during(() => status.run('disabled')); assert.deepEqual(bare(await act(owner)), [409, false, false], '那台停用了'); status.run('active');
        assert.equal((await act(owner)).status, 200);
      }
    } finally { one.during = one.resets = undefined; status.run('active'); }
    const lines = srv.log.split('\n').filter((l) => l.startsWith('{') && l.includes('"source":"node-sessions"')).map((l) => JSON.parse(l)).filter((l) => l.action.startsWith('reset'));
    assert(lines.some((l) => l.action === 'reset' && l.own === true && l.status === 200 && l.session === session && l.by === 'user:root-admin') && lines.some((l) => l.action === 'reset-look' && !('own' in l)) && lines.some((l) => l.action === 'reset' && l.status === 409));
    for (const word of [AIM, '合成：排着的那句', '不该交出去', 'op-synthetic-1', one.tokens[2]]) assert(!srv.log.includes(word), word.slice(0, 6));
  });
  // 旧一点的那台，重置插件拿两边的定时一对就停下，再点几次都一样；它在干活的时候又不说有定时，人先停下了这一轮，还是重置不了
  const HELD = (n) => `它挂着 ${n} 个定时，那台现在的版本还重置不了这样的会话，要等那台升级`, timer = (more) => ({ id: 'schedule-1', title: '合成定时的标题', status: 'active', kind: 'daily', time: '09:00', target: 'session', session, ...more });
  const since = async (act) => { const before = one.requests.length, got = await act(); return [got, one.requests.slice(before).map((r) => [r.method, r.path.replace('/__dsh_a2a/user/', ''), r.by])]; };
  const LOOK = ['GET', 'session/reset', 2], TIMERS = ['GET', 'schedules', 2], RESETS = ['POST', 'session/reset', 2];
  await check('重置：挂着定时、那台又旧的，看的时候就说重置不了、为什么，点了也不往那台送；到了能重置的那一版自己放开，不去问定时', async () => {
    try {
      for (const version of BEFORE) {
        one.version = version; one.resets = { ...CAN, last: LAST }; one.timers = [timer(), timer({ id: 'schedule-2', target: 'new_once' })];
        const [seen, asked] = await since(lookReset); assert.deepEqual([seen.status, seen.json.can, seen.json.code, seen.json.said, seen.json.last?.operation, Object.keys(seen.json).sort()], [200, false, 'schedules', HELD(2), 'op-1', ['can', 'code', 'last', 'ok', 'said']], String(version));
        assert.deepEqual(asked, [LOOK], '那台自己说了有几个，不再去问');
        const [made, sent] = await since(goReset); assert.deepEqual([...told(made), made.json.error], [409, 'session_reset_schedules', HELD(2)]); assert.deepEqual(sent, [TIMERS], '没往那台送');
      }
      for (const version of [NOW, '0.9.0']) {
        one.version = version; const [seen, asked] = await since(lookReset); assert.deepEqual([seen.json.can, seen.json.schedules, asked], [true, 2, [LOOK]], version);
        const [made, sent] = await since(goReset); assert.deepEqual([made.status, made.json.operation, sent], [200, 'op-synthetic-1', [RESETS]], version);
      }
    } finally { one.version = NOW; one.timers = undefined; }
  });
  await check('重置：它在干活的时候那台不说有没有定时，先去问一声：有在用的就直说，不叫人先停下这一轮；停着的、跑完的、别的会话的不算。别的挡着的照旧说那一样，不去问', async () => {
    const seen = async (resets, timers) => { one.resets = resets; one.timers = timers; const [got, asked] = await since(lookReset); assert.equal(got.status, 200); return [got.json.code, got.json.said, asked.length]; };
    const BUSY = { can: false, code: 'busy', error: 'at work' }, NONE = [timer({ status: 'paused' }), timer({ status: 'ended' }), timer({ session: named }), timer({ session: undefined, target: 'new' }), null, 'x', { status: 'active' }];
    try {
      one.version = '0.8.48';
      assert.deepEqual(await seen(BUSY, [timer(), ...NONE]), ['schedules', HELD(1), 2]);
      for (const timers of [NONE, [], undefined, [404, {}], [401, {}], [501, { ok: false, code: 'no-schedules', why: 'absent', error: 'x' }], [502, { ok: false, code: 'schedules-failed', error: 'x' }], [200, { ok: true, schedules: 'x' }], [200, { ok: true }]]) assert.deepEqual(await seen(BUSY, timers), ['busy', 'at work', 2], String(JSON.stringify(timers)));
      for (const code of ['not-live', 'resetting', 'unfinished', 'no-reset-plugin', 'not-resettable', 'elsewhere']) assert.deepEqual(await seen({ can: false, code, error: 'x' }, [timer()]), [code, 'x', 1], code);
      assert.deepEqual(await seen({ can: false }, [timer()]), [undefined, undefined, 1], '没说为什么的，照旧');
      // 一个定时都没有的，照旧能重置；没问出来的不拦，由那台自己答
      one.resets = { ...CAN, schedules: [] }; one.timers = NONE; assert.equal((await lookReset()).json.can, true);
      for (const timers of [NONE, undefined, [404, {}], [401, {}], [502, { ok: false, code: 'schedules-failed', error: 'x' }]]) { one.timers = timers; const [made, sent] = await since(goReset); assert.deepEqual([made.status, sent], [200, [TIMERS, RESETS]], String(JSON.stringify(timers))); }
      one.version = NOW; assert.deepEqual(await seen(BUSY, [timer()]), ['busy', 'at work', 1], '那一版重置得了，不去问');
      assert(!srv.log.includes('合成定时的标题'));
    } finally { one.version = one.resets = one.timers = undefined; }
  });

  await check('会话改名（POST /api/node-sessions/rename）：只认属主本人、同源、亲手点；匿名 401/403、只读/非属主 403、跨站 403、空名/超长 400、同 request_id 只改一次、返回实存名与 shows: reopen、审计不记名原文', async () => {
    const RENAME = '/api/node-sessions/rename';
    const rnBody = (over = {}) => ({ node: 'peer_01', session, name: '  合成改名测试  ', request_id: 'rn-' + Math.random().toString(36).slice(2), own: true, ...over });
    const before = heard();
    // 匿名（含带 Origin 与不带 Origin）、管理口令、本机 CLI、普通员工（只读/非属主）、系统管理员：一律拒，0 请求发给节点
    assert.ok([401, 403].includes((await srv.call('POST', RENAME, { body: rnBody() })).status), '匿名拒');
    assert.equal((await srv.call('POST', RENAME, { headers: { 'x-admin-token': ADMIN }, body: rnBody() })).status, 401, '管理口令 401');
    assert.equal((await cli('POST', RENAME, rnBody())).status, 401, '本机命令行 401');
    for (const opts of [{ viewer: SESSIONS.alpha }, { viewer: SESSIONS.beta }]) {
      const r = await srv.call('POST', RENAME, { ...opts, body: rnBody() });
      assert.equal(r.status, 403, '非属主/只读用户 403');
    }
    // 跨站 Origin 与 sec-fetch-site: cross-site（即便是属主本人）：403
    const crossOrigin = await srv.call('POST', RENAME, { ...owner, headers: { origin: 'https://evil.example' }, body: rnBody() });
    assert.equal(crossOrigin.status, 403, '跨站 Origin 403');
    const crossFetch = await srv.call('POST', RENAME, { ...owner, headers: { 'sec-fetch-site': 'cross-site' }, body: rnBody() });
    assert.equal(crossFetch.status, 403, '跨站 sec-fetch-site 403');
    // 属主未标 own: true（非页面亲手点）：403
    const notByHand = await srv.call('POST', RENAME, { ...owner, body: rnBody({ own: undefined }) });
    assert.deepEqual([notByHand.status, notByHand.json.code], [403, 'owner_voice_by_hand']);
    // 空名、纯控制字、101 字：400 name_invalid，不发给节点
    for (const badName of ['', '   ', '\n\r\u200b', '字'.repeat(101)]) {
      const r = await srv.call('POST', RENAME, { ...owner, body: rnBody({ name: badName }) });
      assert.deepEqual([r.status, r.json.code], [400, 'name_invalid']);
    }
    assert.equal(heard(), before, '上述全部拦截均未向节点发出请求');

    // 清单里只有节点显式报了 rename 的行才透出 rename；旧节点 two 无 rename
    one.list = [
      { id: session, name: '原名甲', harness: 'dsh', state: 'idle', can: ['read', 'say', 'stop', 'rename'] },
      { id: asleep, name: '原名乙', harness: 'dsh', state: 'idle', can: ['read', 'say'] },
    ];
    const listed1 = (await srv.call('GET', LIST + '?node=peer_01', owner)).json.sessions;
    assert.equal(listed1.find((r) => r.id === session).can.includes('rename'), true);
    assert.equal(listed1.find((r) => r.id === asleep).can.includes('rename'), false);
    const listedOld = (await srv.call('GET', LIST + '?node=peer_02', owner)).json.sessions;
    assert.equal(listedOld.every((r) => !r.can.includes('rename')), true);
    one.list = undefined;

    // 正常改名（DSH 会话，节点截断回传，回来以节点给的 name 为准）+ 同 request_id 重放只改一次 + 不同名冲突 409
    one.renamedCount = 0; one.renamedIds.clear(); one.renameTruncate = 6;
    const SECRET_NAME = '绝密改名原文字样不进日志';
    const rid = 'rn-idem-001';
    const ok1 = await srv.call('POST', RENAME, { ...owner, body: rnBody({ name: `  ${SECRET_NAME}\n `, request_id: rid }) });
    assert.deepEqual([ok1.status, ok1.json], [200, { ok: true, id: session, name: SECRET_NAME.slice(0, 6), shows: 'now' }]);
    assert.equal(one.renamedCount, 1);
    const okReplay = await srv.call('POST', RENAME, { ...owner, body: rnBody({ name: SECRET_NAME, request_id: rid }) });
    assert.deepEqual([okReplay.status, okReplay.json], [200, { ok: true, id: session, name: SECRET_NAME.slice(0, 6), shows: 'now', replayed: true }]);
    assert.equal(one.renamedCount, 1, '重复 request_id 只改一次');
    const conflict = await srv.call('POST', RENAME, { ...owner, body: rnBody({ name: '换成另一个名', request_id: rid }) });
    assert.deepEqual([conflict.status, conflict.json.code], [409, 'request-id-conflict']);
    one.renameTruncate = 0;

    // 别家会话（codex）改名：自动附 browser，透出 shows: 'reopen'
    const okCodex = await srv.call('POST', RENAME, { ...owner, body: rnBody({ session: 'codex:t-9', name: '接口补全' }) });
    assert.deepEqual([okCodex.status, okCodex.json], [200, { ok: true, id: 'codex:t-9', name: '接口补全', shows: 'reopen' }]);

    // 节点失败透传（window/draft、older、rename-unconfirmed、旧版裸 404 → 409 session_rename_node_version）
    one.renaming = [409, { ok: false, code: 'window', why: 'draft', error: 'draft present' }];
    const draftErr = await srv.call('POST', RENAME, { ...owner, body: rnBody({ session: other }) });
    assert.deepEqual([draftErr.status, draftErr.json.code, draftErr.json.why], [409, 'window', 'draft']);
    one.renaming = [409, { ok: false, code: 'older', error: 'older reporter' }];
    assert.deepEqual(told(await srv.call('POST', RENAME, { ...owner, body: rnBody({ session: other }) })), [409, 'older']);
    one.renaming = [503, { ok: false, code: 'rename-unconfirmed', error: 'unconfirmed' }];
    assert.deepEqual(told(await srv.call('POST', RENAME, { ...owner, body: rnBody({ session: other }) })), [503, 'rename-unconfirmed']);
    one.renaming = 404;
    assert.deepEqual(told(await srv.call('POST', RENAME, { ...owner, body: rnBody() })), [409, 'session_rename_node_version']);
    one.renaming = undefined;

    // 审计日志记 action:"rename" 但绝不含新名字原文
    assert(srv.log.includes('"action":"rename"'), '审计留一行');
    assert(!srv.log.includes(SECRET_NAME) && !srv.log.includes(SECRET_NAME.slice(0, 6)), '审计不记改名原文');

    // 等节点期间收回属主：403 且不泄露改名结果
    const revoke = await makeOwner();
    const pairH = await pair({ use: 'hands', action: 'start', node: 'peer_01' }, alpha);
    assert.equal((await pair({ use: 'hands', action: 'poll', handle: pairH.json.handle }, alpha)).json.state, 'approved');
    one.during = async () => { one.during = undefined; await revoke(); };
    const midRevoke = await srv.call('POST', RENAME, { ...alpha, body: rnBody() });
    assert.deepEqual([midRevoke.status, 'name' in midRevoke.json], [403, false]);
    one.during = undefined;
  });

  /** 清单上 peer_01 那一行 */
  const rowOne = async () => (await srv.call('GET', LIST, owner)).json.nodes.find((n) => n.id === 'peer_01');
  /** 他点得慢：短码管十分钟，这一阵一直等着 */
  const slowly = (more) => { one.pairs = (answer) => ('code' in answer ? { ...answer, expiresAt: new Date(Date.now() + 600_000).toISOString() } : { state: 'waiting', ...more }); };
  await check('看会话的文件：单独一份，管一年；没点过的写明没开通，点过才写开通，别人看不见他的', async () => {
    const before = one.requests.length, use = 'files', started = await pair({ use, action: 'start', node: 'peer_01' }), [begun] = one.requests.slice(before);
    assert.deepEqual([begun.body, (await rowOne()).files], [{ action: 'start', name: '工作台市场：看会话文件夹里的文件，只能看', scope: FILES, days: 365 }, false]);
    assert.deepEqual([(await pair({ use, action: 'poll', handle: started.json.handle })).json, (await rowOne()).files], [{ ok: true, state: 'approved' }, true]);
    const revoke = await makeOwner(); assert.equal((await srv.call('GET', LIST, alpha)).json.nodes.find((n) => n.id === 'peer_01').files, false); await revoke();
    assert.deepEqual([(await pair({ use, action: 'start', node: 'peer_01' }, alpha)).status, (await pair({ use: 'sessions', action: 'start', node: 'peer_01' }, alpha)).status, (await pair({ use: 'sessions', action: 'poll', handle: started.json.handle }, alpha)).status], [403, 403, 403]);
  });
  await check('看会话那一份管到几时写在清单上：配的时候记着，以前配的没记是 null；从这里也能续，还是同一份、同一个名字', async () => {
    const days = (until) => (Date.parse(until) - Date.now()) / 86_400_000, first = (await rowOne()).until;
    assert(days(first) > 364.9 && days(first) <= 365, first);
    const vault = await openVault({ masterPassword: VAULT, path: join(srv.data, 'vault', 'default.json'), clearStaleLock: false }), kept = vault.list().find((e) => e.title.startsWith('Market seat sessions peer_01 ')), { until: _, ...rest } = vault.get(kept.id).fields;
    await vault.update(kept.id, { fields: rest });
    assert.deepEqual([(await rowOne()).paired, (await rowOne()).until], [true, null]);
    const before = one.requests.length, started = await pair({ use: 'sessions', action: 'start', node: 'peer_01' });
    assert.deepEqual(one.requests[before].body, { action: 'start', name: 'WorkBench Market seat sessions', scope, days: 365 });
    assert.deepEqual((await pair({ use: 'sessions', action: 'poll', handle: started.json.handle })).json, { ok: true, state: 'approved' });
    const row = await rowOne(); assert(row.paired && days(row.until) > 364.9); assert.equal((await srv.call('GET', at('peer_01'), owner)).status, 200);
    assert.deepEqual((await srv.call('GET', LIST, owner)).json.nodes.filter((n) => 'until' in n).map((n) => n.id).sort(), ['peer_01', 'peer_02'], '没接通的不写');
  });
  await check('还等着他点的，再要一次还是同一个短码，那台上不会多出一行；换一样、换个人、换一台的另要；快过期的重新要', async () => {
    slowly(); const before = one.requests.length, ask = (use, opts) => pair({ use, action: 'start', node: 'peer_01' }, opts), first = await ask('hands');
    assert.deepEqual([(await ask('hands')).json, one.requests.length], [first.json, before + 1]);
    assert.deepEqual((await pair({ use: 'hands', action: 'poll', handle: first.json.handle })).json, { ok: true, state: 'waiting' });
    assert.notEqual((await ask('files')).json.handle, first.json.handle);
    const revoke = await makeOwner(); assert.notEqual((await ask('hands', alpha)).json.handle, first.json.handle); await revoke();
    const other = two.requests.length, here = await ask('sessions'), there = await pair({ use: 'sessions', action: 'start', node: 'peer_02' });
    assert.deepEqual([there.status, there.json.handle === here.json.handle, two.requests.length], [200, false, other + 1], '另一台的另要，不拿这一台的短码充数');
    slowly({ state: 'retry', error: 'x' }); assert.deepEqual((await pair({ use: 'hands', action: 'poll', handle: first.json.handle })).json, { ok: true, state: 'waiting' }, '点过了，那台一时没发出来：接着等');
    assert.deepEqual((await ask('hands')).json, first.json);
    slowly({ state: 'denied' }); assert.deepEqual((await pair({ use: 'hands', action: 'poll', handle: first.json.handle })).json, { ok: true, state: 'denied' });
    one.pairs = (answer) => answer; const soon = await ask('hands'); assert.notEqual(soon.json.handle, first.json.handle); assert.notEqual((await ask('hands')).json.handle, soon.json.handle, '剩下不到一分钟的不再给他');
  });
  await check('要不来的说清是哪一种：等着点的满了、要得太勤、那台太旧、答得不成样子', async () => {
    const start = () => pair({ use: 'hands', action: 'start', node: 'peer_01' }).then((r) => [r.status, r.json.code, r.json.error]);
    for (const [answer, status, code, word] of [[[429, { ok: false, code: 'busy' }], 429, 'owner_hands_pairing_failed', '已经满了'], [[429, { ok: false, code: 'rate' }], 429, 'owner_hands_pairing_failed', '太勤了'], [[400, { ok: false, code: 'input' }], 409, 'owner_hands_node_version', '还没升级'], [[500, {}], 502, 'owner_hands_pairing_failed', '未能完成'], [[200, 'x'], 502, 'owner_hands_pairing_failed', '未能完成']]) {
      one.pairs = () => answer; const got = await start(); assert.deepEqual([got[0], got[1], got[2].includes(word)], [status, code, true], got[2]);
    }
    one.pairs = (answer) => answer;
  });

  const loose = await startWithEnvironmentRetry((i) => start('loose-' + i, 'on', { MCP_GATEWAY: 'off', DSH_VAULT_PASSWORD: '' }));
  await check('凭据库锁着：开通先说，不到那台去要，免得他白点一下', async () => {
    const before = one.requests.length;
    for (const [use, code] of [['voice', 'owner_voice'], ['hands', 'owner_hands'], ['files', 'session_files'], ['sessions', 'node_session']]) {
      const got = await loose.call('POST', PAIR, { ...owner, body: { use, action: 'start', node: 'peer_01' } }); assert.deepEqual([got.status, got.json.code], [503, code + '_vault_unavailable']);
    }
    assert.equal(one.requests.length, before);
  });
  const wide = await startWithEnvironmentRetry((i) => start('wide-' + i, 'on'));
  await check('部署没写放行哪几家的：那台有什么列什么，都能换', async () => {
    const by = (body) => ({ ...owner, body: { node: 'peer_01', ...body } }), { handle } = (await wide.call('POST', PAIR, by({ use: 'hands', action: 'start' }))).json;
    assert.equal((await wide.call('POST', PAIR, by({ use: 'hands', action: 'poll', handle }))).json.state, 'approved'); one.models = CATALOG;
    assert.deepEqual((await wide.call('GET', MODEL + NEAR, owner)).json.models.map((m) => m.provider), ['yard', 'field', 'elsewhere']);
    assert.deepEqual((await wide.call('POST', MODEL, by({ session, provider: 'elsewhere', model: 'x', request_id: 'fixture-wide', own: true }))).json.current, { provider: 'elsewhere', model: 'x' }); one.models = undefined;
  });
  wide.db.close(); wide.db = undefined; wide.child.kill('SIGTERM'); await once(wide.child, 'exit');
  await check('网关关着、谁都不用带令牌的开发实例：草稿照样放不了，因为写不出是谁拟的', async () => {
    const before = heard();
    for (const tool of TOOLS) {
      const got = await loose.call('POST', '/api/mcp-rest/tools/' + tool, { body: drafted({ id: 'draft_1' }), headers: LOCAL });
      assert.deepEqual(why(got), [403, 'session_draft_unregistered'], tool);
    }
    assert.deepEqual([loose.db.prepare('SELECT COUNT(*) AS n FROM session_drafts').get().n, heard()], [0, before]);
  });
  await check('同一个开发实例：进会话的三个工具也不行，因为说不出是谁', async () => {
    const before = heard();
    for (const tool of ENTER) {
      const got = await loose.call('POST', '/api/mcp-rest/tools/' + tool, { body: { node: 'peer_01', session, text: asked }, headers: LOCAL });
      assert.deepEqual(why(got), [403, 'session_agent_unregistered'], tool);
    }
    assert.deepEqual([loose.db.prepare('SELECT COUNT(*) AS n FROM session_says').get().n, heard()], [0, before]);
  });

  const off = await startWithEnvironmentRetry((i) => start('off-' + i, 'off'));
  await check('对外断开：看、说、配对、开会话、批一步都 503，一条请求都没发', async () => {
    const before = heard();
    for (const r of [...await everything(off, owner), await off.call('GET', OPEN + '?node=peer_01', owner), await off.call('POST', OPEN, { ...owner, body: desk() }), await off.call('POST', PERMITS, { ...owner, body: step() }), await off.call('POST', MSG, { ...owner, body: mine() }), await off.call('POST', PAIR, { ...owner, body: { use: 'voice', action: 'start', node: 'peer_01' } })]) { assert.equal(r.status, 503); assert.equal(r.json.code, 'outbound_off'); }
    assert.equal(heard(), before);
  });
  await check('对外断开时智能体也一样：清单上写明没去问，读和说 503，一条请求都没发', async () => {
    const use = await agent('synthetic-offline', [], undefined, off), before = heard();
    assert.equal((await off.call('PUT', `/api/mcp/sessions/${use.id}/grants`, { ...owner, body: { grants: ENTER } })).status, 200);
    const listed = await use('session_list');
    assert.deepEqual([listed.status, nodesOf(listed).map((n) => [n.node, typeof n.error, 'sessions' in n])], [200, ['peer_01', 'peer_02', 'peer_03'].map((n) => [n, 'string', false])]);
    for (const tool of ['session_read', 'session_say']) assert.deepEqual(why(await use(tool, { node: 'peer_01', session, text: asked })), [503, 'outbound_off'], tool);
    assert.deepEqual([heard(), { ...off.db.prepare('SELECT state, result FROM session_says').get() }], [before, { state: 'refused', result: 'outbound_off' }]);
  });
  console.log(`node-sessions-test: ${count} passed / 0 failed`);
} finally {
  await close();
  for (const n of [one, two]) await new Promise((r) => n.server.close(r));
}
