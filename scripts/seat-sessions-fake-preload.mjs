/** Test-only upstream for the team session and node session replays. All other fetches pass through. */
import { createPrivateKey } from 'node:crypto';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';

if (process.env.NODE_ENV !== 'test') throw new Error('seat session fixture requires NODE_ENV=test');
process.env.DSH_VAULT_PASSWORD = 'Replay-only vault password! 2026#Seat';
const origin = 'https://seat-session.synthetic.invalid';
const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 47)]), format: 'der', type: 'pkcs8' });
const delegate = 'dshod_synthetic-replay-delegate', voice = 'dshod_synthetic-replay-owner-voice', hands = 'dshod_synthetic-replay-owner-hands', files = 'dshod_synthetic-replay-files';
let scope;
const renamedIds = new Map();
const session = 'session-11223344-0000-0000-0000-aabbccddeeff', typed = 'claude-code:synthetic-1', goalWindow = 'codex:019b67d2-1071-70a6-b254-012345678901';
/** 从网页上开会话（0.8.34、0.8.35）：能开在哪；停下来等属主批的一步 */
const desk = { id: 'm-synthetic', name: '合成电脑' }, closed = { id: 'claude-code:synthetic-closed', name: '合成旧会话', folder: '/synthetic/project', at: 1_789_990_000_000 };
const places = {
  here: { workspaces: [{ id: 'ws-synthetic', title: '合成工作区', path: '/synthetic/workspace', preset: 'lead' }], presets: [{ id: 'lead', name: '合成角色' }] },
  machines: [{ machine: { ...desk, seenAt: 1_893_455_970_000 }, home: 'h-synthetic', opens: ['claude-code', 'antigravity'], folders: ['/synthetic/project'], closed: [closed] }],
};
const step = { key: 'ask-synthetic', at: 1_790_000_060_000, kind: 'execute', title: 'synthetic command', command: 'echo synthetic', options: [{ key: 'once', kind: 'allow_once', name: 'Allow' }, { key: 'no', kind: 'reject_once', name: 'Reject' }] };
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin !== origin) return fetchOriginal(input, init);
  const method = init?.method ?? 'GET';
  const headers = new Headers(init?.headers);
  const json = (data, status = 200) => Response.json(data, { status });
  if (url.pathname === '/.well-known/agent-card.json' && method === 'GET') {
    return json(signCard({ session: 'replay-node', team: 'fixture', name: 'Replay fixture', expiresAt: Date.now() + 60_000, capabilities: {} }, key));
  }
  const given = headers.get('x-dsh-owner-delegate'), his = [voice, hands].includes(given);
  if (url.pathname === '/__dsh_a2a/user/session/image' && method === 'POST' && his && url.searchParams.get('id') === session) {
    const raw = init?.body instanceof Uint8Array ? init.body : Buffer.from(String(init?.body ?? ''));
    return json({ ok: true, image: 'a'.repeat(32), bytes: raw.byteLength });
  }
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname === '/__dsh_a2a/owner-delegates/pair' && method === 'POST') {
    if (body.action === 'start') {
      scope = body.scope;
      return json({ ok: true, id: 'replay-pair', code: 'REPLAY', secret: 'synthetic-one-time-secret', expiresAt: new Date(Date.now() + 60_000).toISOString(), scope });
    }
    if (body.action === 'poll' && body.id === 'replay-pair' && body.secret === 'synthetic-one-time-secret' && scope) {
      return json({ state: 'approved', token: String(scope) === 'session.owner-voice' ? voice : scope.includes('session.model') ? hands : scope.includes('session.files') ? files : delegate, scope });
    }
  }
  // 队的名单（0.8.49 起），聊天室用；队里互相说的那本账还没有，照不认得的地址答
  if (url.pathname === '/__dsh_a2a/user/teams' && given === delegate) return json({ ok: true, teams: [{ name: 'synthetic-team', label: '合成队', members: [{ handle: 'dsh/11223344', name: '合成成员', session, harness: 'dsh', joined: true, live: true }, { handle: 'synthetic-window/0123456789abcdef', name: '合成窗口', harness: 'claude-code', joined: true, live: false }] }] });
  // 看用着哪个模型、换一个（0.8.30 起）：只认他亲手办的那一份
  if (url.pathname === '/__dsh_a2a/user/session/model' && given === hands && (body.id ?? url.searchParams.get('id')) === session) {
    const efforts = [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }];
    if (method === 'GET') return json({ ok: true, id: session, current: { provider: 'workshop', model: 'pump-3', effort: 'low' }, models: [{ provider: 'workshop', id: 'pump-3', name: 'Pump 3', efforts, defaultEffort: 'high' }, { provider: 'elsewhere', id: 'rotor-9', name: 'Rotor 9', efforts: [] }] });
    if (body.speaker?.kind === 'owner') return json({ ok: true, id: session, was: { provider: 'workshop', model: 'pump-3', effort: 'low' }, current: { provider: body.provider, model: body.model, effort: body.effort } });
  }
  // 别的电脑上开着的 Claude Code 窗口（0.8.49 起）：认他本人说话的、亲手办事的那两份，换的时候要写明是哪个浏览器。别的窗口照还没升级的那样答：说话的那一份管不着，亲手办事的那一份找不到它
  if (url.pathname === '/__dsh_a2a/user/session/model' && his) {
    const id = body.id ?? url.searchParams.get('id'), was = { provider: 'claude-code', model: 'opus', name: 'Opus 9.1', effort: 'medium' }, efforts = ['medium', 'high'].map((level) => ({ id: level, name: level }));
    if (id !== typed) return given === voice ? json({ ok: false, code: 'owner-delegate-scope', error: 'outside this delegate' }, 403) : json({ ok: false, code: 'unknown-session', error: 'no such session here' }, 404);
    if (method === 'GET') return json({ ok: true, id, current: was, models: ['opus', 'fable'].map((kind) => ({ provider: 'claude-code', id: kind, name: kind === 'opus' ? 'Opus' : 'Fable', efforts, defaultEffort: 'medium' })), touches: [] });
    if (body.speaker?.kind === 'owner' && /^[\w-]{32,64}$/.test(body.browser?.id ?? '') && body.browser.name) return json({ ok: true, id, was, current: { ...was, model: body.model, name: 'Fable 9.1' }, from: { model: 'next', effort: 'turn' }, request_id: body.request_id });
  }
  // 原地重置（0.8.30 起）：看会动到什么、开始；有话排着的，要说清放回去还是撤掉才做。名片上不写版本，当旧的：挂着定时的它重置不了，所以一个定时都没有
  if (url.pathname === '/__dsh_a2a/user/session/reset' && given === hands && (body.id ?? url.searchParams.get('id')) === session) {
    const last = { operation: 'reset-synthetic-0', at: 1_790_000_000_000, step: 'done', endedAt: 1_790_000_020_000, backup: 'synthetic-0.jsonl', missing: [{ what: 'words', was: 'replay synthetic sentence', key: 'k-synthetic' }] };
    if (method === 'GET') return json({ ok: true, id: session, can: true, turns: 12, messages: 340, keeps: 8, queued: 2, schedules: [], goal: { objective: 'replay synthetic goal', phase: 'active' }, model: { provider: 'workshop', model: 'pump-3', reasoningEffort: 'high' }, permission: 'synthetic', last });
    if (body.speaker?.kind === 'owner') return body.queue ? json({ ok: true, id: session, operation: 'reset-synthetic-1', request_id: body.request_id }, 202) : json({ ok: false, code: 'queued', error: '2 synthetic sentences are waiting' }, 409);
  }
  if (['/__dsh_a2a/user/session/files', '/__dsh_a2a/user/session/file'].includes(url.pathname) && given === files) {
    // 和 0.8.39 起的一样：一条说是什么，一条给字节；文件夹外面的，要再点一样才给
    const path = url.searchParams.get('path'), folder = '/synthetic/work', at = { ok: true, id: session, folder, path }, mtimeMs = 1_790_000_000_000;
    if (path.startsWith('/')) return json({ ok: false, code: 'outside', needs: 'session.handed', error: 'outside the working folder' }, 403);
    if (url.pathname.endsWith('/files')) return json(path ? { ...at, kind: 'file', bytes: 20, mtimeMs, type: 'text/html; charset=utf-8', absolutePath: folder + '/' + path, version: 'v-synthetic' } : { ...at, kind: 'folder', entries: [{ name: 'report.html', kind: 'file', bytes: 20, mtimeMs }, { name: '.env', kind: 'file', bytes: 9, mtimeMs, sealed: true }] });
    return new Response('<p>synthetic</p>\n   ', { headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '20' } });
  }
  if (url.pathname === '/__dsh_a2a/user/session/prompt' && method === 'POST' && body.id === session && (his || given === delegate)) {
    // 和 A2A-NET 0.8.29 起的节点一样：属主本人的话只认单独那份委托，那份也只送本人的话
    if ((body.speaker?.kind === 'owner') !== his) return json({ ok: false, code: 'owner-voice-required', error: 'nothing was delivered' }, 403);
    return json({ ok: true, delivered: body.mode === 'queue' ? 'queued' : 'steered', ...(body.speaker ? { speaker: body.speaker } : {}) });
  }
  // 和 0.8.32 起的一样：别的电脑上开着的窗口只收属主本人的，还要写明是哪个浏览器；头一次要他在那台上点「允许」
  if (url.pathname === '/__dsh_a2a/user/session/prompt' && method === 'POST' && body.id === typed && his && body.speaker?.kind === 'owner' && /^[\w-]{32,64}$/.test(body.browser?.id ?? '') && body.browser.name) {
    return body.text === '接着做' ? json({ ok: true, id: typed, delivered: 'steered', request_id: body.request_id }) : json({ ok: false, code: 'browser-asks', confirm: 'HKMQ', error: 'waiting for the owner' }, 409);
  }
  // 0.8.44 起报了 can: goal 的窗口会话：/goal 命令回 delivered: 'command'
  if (url.pathname === '/__dsh_a2a/user/session/prompt' && method === 'POST' && body.id === goalWindow && his && body.speaker?.kind === 'owner' && /^[\w-]{32,64}$/.test(body.browser?.id ?? '') && body.browser.name) {
    if (body.text === '/goal pause') return json({ ok: true, id: goalWindow, delivered: 'command', result: { kind: 'success', text: '目标停着，第 1/20 轮' }, request_id: body.request_id });
    if (body.text === '/goal resume') return json({ ok: true, id: goalWindow, delivered: 'command', result: { kind: 'success', text: '目标在做，第 1/20 轮' }, request_id: body.request_id });
    if (String(body.text ?? '').startsWith('/goal ')) return json({ ok: true, id: goalWindow, delivered: 'command', result: { kind: 'success', text: '目标在做，第 1/20 轮' }, request_id: body.request_id });
    return json({ ok: true, id: goalWindow, delivered: 'steered', request_id: body.request_id });
  }
  // 开会话、批一步也只收属主本人那一份委托；别的电脑上的要写明是哪个浏览器
  const byHim = his && body.speaker?.kind === 'owner', browser = /^[\w-]{32,64}$/.test(body.browser?.id ?? '') && !!body.browser.name;
  if (url.pathname === '/__dsh_a2a/user/session/open' && his) {
    if (method === 'GET') return json({ ok: true, ...places });
    if (byHim && body.harness === 'dsh' && body.workspace === 'ws-synthetic') return json({ ok: true, id: 'session-55667788-0000-4000-8000-aabbccddeeff', workspace: body.workspace, request_id: body.request_id });
    if (byHim && browser && body.machine === desk.id && (body.folder === '/synthetic/project' || body.session === closed.id)) {
      return body.asks_first === false ? json({ ok: false, code: 'browser-asks', confirm: 'HKMQ', error: 'waiting for the owner' }, 409)
        : json({ ok: true, id: body.session ?? 'claude-code:synthetic-new', harness: 'claude-code', machine: desk, folder: '/synthetic/project', asksFirst: true, speaker: body.speaker, request_id: body.request_id });
    }
  }
  // 改名：只认属主本人委托（voice 或 hands）；别的电脑上的会话带 browser，同 request_id 幂等重放
  if (url.pathname === '/__dsh_a2a/user/session/rename' && method === 'POST' && byHim) {
    const isDsh = body.id === session;
    if (!isDsh && !browser) return json({ ok: false, code: 'browser', error: 'missing browser' }, 400);
    const key = JSON.stringify([body.id, body.name]);
    const prev = renamedIds.get(body.request_id);
    if (prev) return prev.key === key ? json({ ...prev.told, replayed: true }) : json({ ok: false, code: 'request-id-conflict', error: 'different rename for same request_id' }, 409);
    const shows = body.id === 'codex:synthetic-1' ? 'reopen' : 'now';
    const told = { ok: true, id: body.id, name: body.name, shows, request_id: body.request_id };
    renamedIds.set(body.request_id, { key, told });
    return json(told);
  }
  // 停下来让他选的几题：那台自己的会话，不用写浏览器
  if (url.pathname === '/__dsh_a2a/user/session/answer' && byHim && body.id === session && Array.isArray(body.answers)) return json({ ok: true, id: session, key: body.key, taken: true, speaker: body.speaker, request_id: body.request_id });
  if (url.pathname === '/__dsh_a2a/user/session/answer' && byHim && browser) {
    return body.key === step.key ? json({ ok: true, id: body.id, key: body.key, option: body.option, taken: true, speaker: body.speaker, request_id: body.request_id }) : json({ ok: false, code: 'gone', error: 'this ask is no longer open' }, 409);
  }
  // 那台上设了哪些定时（0.8.37 起）：只认他本人的那两份。都挂在另一个会话上：挂在这一个上，它就重置不了
  if (url.pathname === '/__dsh_a2a/user/schedules' && method === 'GET' && his) {
    const to = { target: 'session', session: 'session-99887766-0000-4000-8000-aabbccddeeff', sessionName: 'replay synthetic session', updatedAt: '2029-12-31T01:00:03.000Z' };
    return json({ ok: true, now: '2030-01-01T00:00:00.000Z', total: 2, schedules: [
      { id: 'schedule-synthetic-1', title: 'replay synthetic daily', status: 'active', kind: 'daily', time: '09:00:00', timeZone: 'Asia/Shanghai', nextAt: '2030-01-01T01:00:00.000Z', lastAt: '2029-12-31T01:00:03.000Z', lastDue: '2029-12-31T01:00:00.000Z', ...to },
      { id: 'schedule-synthetic-2', title: 'replay synthetic paused', status: 'paused', kind: 'every', everySeconds: 3600, ...to },
    ] });
  }
  if (given !== delegate) return json({ code: 'scope', error: 'missing synthetic delegate' }, 403);
  if (url.pathname === '/__dsh_a2a/user/sessions' && method === 'GET' && ['fixture/11223344', null].includes(url.searchParams.get('team'))) {
    const own = { id: session, team: 'fixture/11223344', joined: true, live: true, archived: false }, machine = { id: 'm-synthetic', name: '合成电脑', seenAt: '2029-12-31T23:59:30Z' };
    const window = { id: typed, name: '合成窗口', harness: 'claude-code', machine, state: 'idle', can: ['read'], mute: 'off', said: { text: 'replay synthetic last words', at: 1_790_000_060_000 }, mtimeMs: 1_790_000_060_000 };
    const held = { id: 'claude-code:synthetic-new', name: '合成新会话', harness: 'claude-code', machine, state: 'stopped', why: 'dialog', can: ['read', 'say', 'stop'], folder: '/synthetic/project', asksFirst: true, asks: [step], waiting: [{ what: 'execute: synthetic command', key: step.key }], mtimeMs: 1_790_000_060_000 };
    const codexGoal = { id: goalWindow, name: '合成 Codex 目标窗', harness: 'codex', delivery: 'native', machine, state: 'idle', can: ['read', 'say', 'steer', 'queue', 'stop', 'goal'], goal: { state: 'active', rounds: 1, maxRounds: 20 }, said: { text: 'replay synthetic codex last words', at: 1_790_000_060_000 }, mtimeMs: 1_790_000_060_000 };
    return json({ sessions: url.searchParams.get('team') ? [own] : [own, window, held, codexGoal], count: 1, truncated: false });
  }
  if (url.pathname === '/__dsh_a2a/user/session' && method === 'GET' && url.searchParams.get('id') === session) {
    // 和 A2A-NET 0.8.28 起的节点一样，一件事一条；steps=none 只给说的话
    const text = (words) => ({ type: 'text', text: words }), all = url.searchParams.get('steps') !== 'none';
    const events = [
      { type: 'user/message', seq: 10, time: 1_790_000_000_000, data: { source: { kind: 'user' }, content: [text('replay synthetic transcript')] } },
      { type: 'assistant/message', seq: 20, time: 1_790_000_060_000, data: { message: { role: 'assistant', content: [text('replay synthetic answer'), ...(all ? [{ type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' }] : [])] } } },
      { type: 'tool/result', seq: 30, time: 1_790_000_061_000, data: { message: { role: 'tool', toolCallId: 'call-1', content: [text('replay synthetic output')] } } },
    ];
    // 只要手上那一件以后的（0.8.32 起）
    const after = url.searchParams.get('after');
    if (after) return json({ ok: true, id: session, format: 'events', events: events.filter((e) => e.seq > Number(after)), now: { state: 'working', since: 1_790_000_060_000 } });
    // 接着读一段长的（0.8.29 起）：每段话从第几个字起，连同全长一起给
    const skip = Number(url.searchParams.get('skip'));
    if (skip) return json({ ok: true, id: session, format: 'events', events: [{ ...events[1], data: { message: { role: 'assistant', content: [{ ...text('replay synthetic answer'.slice(skip)), skip, total: 23 }] } } }] });
    return json({ ok: true, id: session, format: 'events', events: all ? events : events.slice(0, 2), next: 10 });
  }
  if (url.pathname === '/__dsh_a2a/user/session/stop' && method === 'POST' && body.id === session) {
    return json({ stopped: true });
  }
  return json({ ok: false, code: 'fixture_route', error: 'unknown synthetic node route' }, 404);
};
