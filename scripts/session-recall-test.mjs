#!/usr/bin/env node
// ci-suite: identity
/**
 * TASK-171 + FIRST-173 + FIRST-175 服务端与对抗组回归（隔离实例 + 真数据库 + 假节点）：
 * - 行上 can.recall / cannot.recall，老节点两者都没有；
 * - 读页 queued: [{ said, at, lost? }] 按本人发话表补全 text 与 mine，跨电脑/新客户端可见，非本人不露正文；
 * - POST /api/node-sessions/messages { action: 'recall', said, request_id, own: true } 走已有 owner-voice 委托，不多要一次授权；
 * - recalled: true / why: 'read' | 'gone' / 409 no-recall（含老节点 404 归一）/ 503 recall-unconfirmed / 504 machine-silent / 同号幂等；
 * - 对抗组：未登录、管理口令、CLI、普通员工、非属主管理员、跨站、缺 own/Origin、第二位属主撤第一位的话、撤智能体发的话、撤窗内手打的话、跨会话/跨节点冒充——一律 401/403 且节点 0 请求；
 * - 留痕：session_recall_audit 记录谁、哪句、结果，正文绝不进库表与 stdout 日志。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = SESSIONS.admin;
const OWNER_B = SESSIONS.beta; // 稍后授第二位属主，验证「只能撤本人发的话」
const scope = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const VOICE = ['session.owner-voice'];
const dshSession = 'session-11223344-5566-7788-9900-aabbccddeeff';
const dshOther = 'session-22334455-5566-7788-9900-aabbccddeeff';
const codexSession = 'codex:019b67d2-1071-70a6-b254-0123456789ab';
const SECRET_LINE = '合成机密排队正文-绝不进审计日志-7718';

function makeNode(name, old = false) {
  const state = {
    queue: new Map(), // sessionId -> [{ said, at, lost? }]
    readLog: new Set(),
    recalledIds: new Map(),
    scripted: [],
    during: null,
  };
  const node = fakeDshNode(name, [scope, VOICE], {
    '/__dsh_a2a/user/sessions': async () => {
      await state.during?.();
      const sessions = old
        ? [{ id: dshSession, name: '旧版会话', joined: true, live: true, archived: false, status: 'running', mtimeMs: 1_790_000_000_000 }]
        : [
            { id: dshSession, name: 'DSH 排队会话', harness: 'dsh', state: 'working', can: ['read', 'say', 'stop', 'recall'], queued: (state.queue.get(dshSession) ?? []).length, mtimeMs: 1_790_000_000_000 },
            { id: dshOther, name: 'DSH 另一会话', harness: 'dsh', state: 'working', can: ['read', 'say', 'stop'], cannot: { recall: 'no-entry' }, mtimeMs: 1_790_000_000_000 },
            { id: codexSession, name: 'Codex 排队会话', harness: 'codex', machine: { id: 'm-1', name: '合成 Mac', seenAt: '2026-12-29T07:00:00Z' }, state: 'working', can: ['read', 'say', 'steer', 'queue', 'stop', 'recall'], mtimeMs: 1_790_000_000_000 },
          ];
      return [200, { ok: true, count: sessions.length, truncated: false, sessions, machine: { id: 'node-' + name, name: '合成节点' + name } }];
    },
    '/__dsh_a2a/user/session': async ({ query }) => {
      await state.during?.();
      if (old) return [200, { total: 0, from: 0, to: 0, stale: false, entries: [] }];
      if (state.omitQueuedOnce) {
        state.omitQueuedOnce = false;
        return [200, { ok: true, id: query.id, format: 'events', events: [], now: { state: 'working' } }];
      }
      const queued = (state.queue.get(query.id) ?? []).map((item) => (item._raw ? item._raw : { said: item.said, at: item.at, ...(item.lost ? { lost: item.lost } : {}), ...(item.why ? { why: item.why } : {}) }));
      return [200, { ok: true, id: query.id, format: 'events', events: [], now: { state: 'working' }, queued }];
    },
    '/__dsh_a2a/user/session/prompt': async ({ body, by }) => {
      await state.during?.();
      if (body.mode === 'trigger') return [409, { ok: false, code: 'busy', error: 'busy' }];
      if (body.speaker && by !== 1) return [403, { ok: false, code: 'owner-voice-required', error: 'refused' }];
      const delivered = body.mode === 'steer' ? 'steered' : 'queued';
      if (delivered === 'queued') {
        const list = state.queue.get(body.id) ?? [];
        list.push({ said: body.request_id, at: Date.now() });
        state.queue.set(body.id, list);
      }
      return [200, { ok: true, id: body.id, ...(body.speaker ? { speaker: body.speaker } : {}), delivered, ...(delivered === 'queued' ? { until: 'turn' } : {}), request_id: body.request_id }];
    },
    '/__dsh_a2a/user/session/recall': async ({ body, by }) => {
      await state.during?.();
      if (old) return (res) => { res.writeHead(404); res.end(); };
      if (by !== 1 || body.speaker?.kind !== 'owner') return [403, { ok: false, code: 'owner-voice-required', error: 'refused' }];
      if (!body.id.startsWith('session-') && (!/^[\w-]{32,64}$/.test(body.browser?.id ?? '') || !body.browser?.name)) {
        return [400, { ok: false, code: 'browser', error: 'bad browser' }];
      }
      const prev = state.recalledIds.get(body.request_id);
      if (prev) return prev.said === body.said ? [200, { ...prev.told, replayed: true }] : [409, { ok: false, code: 'request-id-conflict', error: 'conflict' }];
      const next = state.scripted.shift();
      if (Array.isArray(next)) return [next[0], next[0] === 200 ? { ok: true, id: body.id, ...next[1] } : { ok: false, error: 'synthetic', ...next[1] }];
      const list = state.queue.get(body.id) ?? [];
      const idx = list.findIndex((x) => x.said === body.said);
      if (idx >= 0) {
        list.splice(idx, 1);
        const told = { ok: true, id: body.id, recalled: true };
        state.recalledIds.set(body.request_id, { said: body.said, told });
        return [200, told];
      }
      const told = { ok: true, id: body.id, recalled: false, why: state.readLog.has(body.said) ? 'read' : 'gone' };
      state.recalledIds.set(body.request_id, { said: body.said, told });
      return [200, told];
    },
  });
  return Object.assign(node, { state });
}

const one = makeNode('one', false);
const two = makeNode('two', true);
/** 0.8.42 真实宿主夹具：无 can.recall / cannot.recall，queued 每行只有 text / at / request_id，没有 said */
const three = (() => {
  const state = { queue: new Map() };
  const node = fakeDshNode('three', [scope, VOICE], {
    '/__dsh_a2a/user/sessions': async () => [200, {
      ok: true, count: 1, truncated: false,
      sessions: [{ id: dshSession, name: '0.8.42 宿主会话', harness: 'claude-code', machine: { id: 'm-0842', name: '合成0842电脑', seenAt: '2026-12-29T07:00:00Z' }, state: 'working', can: ['read', 'say', 'steer', 'queue', 'stop'], queued: (state.queue.get(dshSession) ?? []).length, mtimeMs: 1_790_000_000_000 }],
      machine: { id: 'node-three', name: '合成0842节点' },
    }],
    '/__dsh_a2a/user/session': async ({ query }) => [200, {
      ok: true, id: query.id, format: 'events', events: [], now: { state: 'working' },
      queued: state.queue.get(query.id) ?? [],
    }],
    '/__dsh_a2a/user/session/prompt': async ({ body }) => {
      if (body.mode === 'trigger') return [409, { ok: false, code: 'busy', error: 'busy' }];
      const list = state.queue.get(body.id) ?? [];
      list.push({ text: body.text, at: Date.now(), request_id: body.request_id });
      state.queue.set(body.id, list);
      return [200, { ok: true, id: body.id, ...(body.speaker ? { speaker: body.speaker } : {}), delivered: 'queued', until: 'turn', request_id: body.request_id }];
    },
  });
  node.version = '0.8.42';
  return Object.assign(node, { state });
})();
const local = (n) => 'http://127.0.0.1:' + n.server.address().port;
const { start, close } = nodeMarket('session-recall-test', () => [
  ['peer_01', local(one), 'active', one],
  ['peer_02', local(two), 'active', two],
  ['peer_03', local(three), 'active', three],
]);
const recallCalls = (n) => n.requests.filter((r) => r.path.endsWith('/recall'));

let count = 0;
async function check(name, fn) {
  try { await fn(); }
  catch (err) {
    if (err instanceof assert.AssertionError) console.log('  ✗ ' + name);
    throw err;
  }
  count++;
  console.log('  ✓ ' + name);
}

try {
  for (const n of [one, two, three]) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry((i) => start('recall-' + i, 'on', {}));
  const { cli } = srv;
  const owner = { viewer: OWNER };
  const pair = async (peer, use) => {
    const startRes = use === 'sessions'
      ? await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'start', peer_id: peer } })
      : await srv.call('POST', '/api/node-sessions/pair', { ...owner, body: { use, action: 'start', node: peer } });
    assert.equal(startRes.status, 200, JSON.stringify(startRes.json));
    const pollRes = use === 'sessions'
      ? await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'poll', handle: startRes.json.handle } })
      : await srv.call('POST', '/api/node-sessions/pair', { ...owner, body: { use, action: 'poll', handle: startRes.json.handle } });
    assert.equal(pollRes.status, 200);
    assert.equal(pollRes.json.state, 'approved');
  };
  await pair('peer_01', 'sessions');
  await pair('peer_01', 'voice');
  await pair('peer_02', 'sessions');
  await pair('peer_02', 'voice');
  await pair('peer_03', 'sessions');
  await pair('peer_03', 'voice');

  await check('清单暴露 can.recall 与 cannot.recall，老节点两者都没有', async () => {
    const r1 = await srv.call('GET', '/api/node-sessions?node=peer_01', owner);
    assert.equal(r1.status, 200);
    const s1 = r1.json.sessions.find((s) => s.id === dshSession);
    const s2 = r1.json.sessions.find((s) => s.id === dshOther);
    const s3 = r1.json.sessions.find((s) => s.id === codexSession);
    assert.ok(s1.can.includes('recall'));
    assert.equal(s2.can.includes('recall'), false);
    assert.deepEqual(s2.cannot, { recall: 'no-entry' });
    assert.ok(s3.can.includes('recall'));

    const r2 = await srv.call('GET', '/api/node-sessions?node=peer_02', owner);
    assert.equal(r2.status, 200);
    const oldRow = r2.json.sessions[0];
    assert.equal(oldRow.can.includes('recall'), false);
    assert.equal(oldRow.cannot, undefined);
  });

  await check('发两句排队后跨客户端读页还原正文与顺序，单撤第一句不乱第二句，且同号幂等', async () => {
    const m1 = 'req-own-1', m2 = 'req-own-2';
    const p1 = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'queue', text: SECRET_LINE, request_id: m1, own: true } });
    const p2 = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'queue', text: '第二句保留', request_id: m2, own: true } });
    assert.equal(p1.status, 200); assert.equal(p2.status, 200);

    // 模拟窗内手打的一句混在队列里：读页不给 mine、不露别人正文
    one.state.queue.get(dshSession).push({ said: 'native-win-99', at: Date.now() });

    const page1 = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(page1.status, 200);
    assert.equal(page1.json.queued.length, 3);
    assert.equal(page1.json.queued[0].said, m1);
    assert.equal(page1.json.queued[0].text, SECRET_LINE);
    assert.equal(page1.json.queued[0].mine, true);
    assert.equal(page1.json.queued[1].said, m2);
    assert.equal(page1.json.queued[1].text, '第二句保留');
    assert.equal(page1.json.queued[1].mine, true);
    assert.equal(page1.json.queued[2].said, 'native-win-99');
    assert.equal(page1.json.queued[2].mine, undefined);
    assert.equal(page1.json.queued[2].text, undefined);

    // 撤回 m1（只用已有 owner-voice，无须新授权）
    const rc1 = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m1, request_id: 'rc-1', own: true } });
    assert.equal(rc1.status, 200);
    assert.deepEqual(rc1.json, { ok: true, id: dshSession, said: m1, recalled: true });

    // 同 request_id 重放：幂等返回 replayed: true
    const rc1Again = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m1, request_id: 'rc-1', own: true } });
    assert.equal(rc1Again.status, 200);
    assert.equal(rc1Again.json.recalled, true);
    assert.equal(rc1Again.json.replayed, true);

    // m2 仍在队列原位
    const page2 = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(page2.json.queued[0].said, m2);
    assert.equal(page2.json.queued[0].text, '第二句保留');
  });

  await check('外部 Codex 会话撤回带 browser 标识，支持 lost 项「不要了」走同一 recall 接口', async () => {
    const mC = 'req-codex-1';
    const sendC = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: codexSession, action: 'queue', text: '外部排队一句', request_id: mC, own: true } });
    assert.equal(sendC.status, 200);
    one.state.queue.get(codexSession)[0].lost = 'unsure';
    const pageC = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(codexSession)}`, owner);
    assert.equal(pageC.json.queued[0].lost, 'unsure');
    assert.equal(pageC.json.queued[0].text, '外部排队一句');
    const rcC = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: codexSession, action: 'recall', said: mC, request_id: 'rc-codex-1', own: true } });
    assert.equal(rcC.status, 200);
    assert.equal(rcC.json.recalled, true);
    const lastReq = recallCalls(one).at(-1);
    assert.ok(lastReq.body.browser?.id && lastReq.body.browser?.name, '外部会话撤回需带 browser');
  });

  await check('还排着的一句为什么没进去（0.8.49 起）：六样照那台说的给；认不出的、已经说了没送到的、没有编号的不给', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => 'req-why-' + i), six = ['busy', 'draft', 'dialog', 'closed', 'off', 'access'], why = [...six, 'moon', { a: 1 }, undefined, 'draft'];
    await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: codexSession, action: 'queue', text: '卡着的一句', request_id: ids[1], own: true } });
    one.state.queue.set(codexSession, [...ids.map((said, i) => ({ said, at: 1_790_000_000_000 + i, why: why[i], ...(i === 9 ? { lost: 'unsure' } : {}) })), { _raw: { text: '窗口里直接打的', at: 1_790_000_000_100, by: 'window', why: 'draft' } }]);
    const { queued } = (await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(codexSession)}`, owner)).json;
    assert.deepEqual(queued.map((q) => q.why), [...six, ...Array(5).fill(undefined)]);
    assert.deepEqual([queued[1].text, queued[1].mine, queued[9].lost, queued[10].text], ['卡着的一句', true, 'unsure', '窗口里直接打的']);
    one.state.queue.set(codexSession, []);
  });

  await check('read / gone / 409 no-recall / 503 unconfirmed / 504 silent 全部透传且不误删本人发话记录', async () => {
    const m3 = 'req-own-3';
    await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'queue', text: '测试各分支', request_id: m3, own: true } });

    one.state.scripted.push([503, { code: 'recall-unconfirmed' }]);
    const r503 = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m3, request_id: 'rc-503', own: true } });
    assert.equal(r503.status, 503);
    assert.equal(r503.json.code, 'recall-unconfirmed');

    one.state.scripted.push([504, { code: 'machine-silent' }]);
    const r504 = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m3, request_id: 'rc-504', own: true } });
    assert.equal(r504.status, 504);
    assert.equal(r504.json.code, 'machine-silent');

    // 503/504 后不应标记 recalled_at：再读页仍看得到 text 与 mine
    const afterUncertain = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.ok(afterUncertain.json.queued.some((q) => q.said === m3 && q.mine === true && q.text === '测试各分支'));

    one.state.scripted.push([409, { code: 'no-recall', why: 'no-server' }]);
    const r409 = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m3, request_id: 'rc-409', own: true } });
    assert.equal(r409.status, 409);
    assert.equal(r409.json.code, 'no-recall');
    assert.equal(r409.json.why, 'no-server');

    // 模拟已被会话读到 -> why: 'read'
    one.state.queue.set(dshSession, one.state.queue.get(dshSession).filter((x) => x.said !== m3));
    one.state.readLog.add(m3);
    const rRead = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m3, request_id: 'rc-read', own: true } });
    assert.equal(rRead.status, 200);
    assert.deepEqual(rRead.json, { ok: true, id: dshSession, said: m3, recalled: false, why: 'read' });

    // 再换一条已消失未读的 -> why: 'gone'
    const m4 = 'req-own-4';
    await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'queue', text: '已消失', request_id: m4, own: true } });
    one.state.queue.set(dshSession, one.state.queue.get(dshSession).filter((x) => x.said !== m4));
    const rGone = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: m4, request_id: 'rc-gone', own: true } });
    assert.equal(rGone.status, 200);
    assert.deepEqual(rGone.json, { ok: true, id: dshSession, said: m4, recalled: false, why: 'gone' });
  });

  await check('对抗组：未登录/管理口令/CLI/普通员工/跨站/缺 own/缺 Origin/第二位属主/智能体话/窗内话/跨会话冒充一律 401/403 且节点 0 请求', async () => {
    const mOwn = 'req-own-guard';
    await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'queue', text: '护栏验证一句', request_id: mOwn, own: true } });

    // 登记智能体并发一句（进 session_says，绝不进 session_owner_says）
    const mcpReg = await srv.call('POST', '/api/mcp/sessions', { headers: { ...LOCAL, 'x-admin-token': ADMIN }, body: { name: 'synthetic-agent-recall', responsibility: 'system' } });
    assert.ok(mcpReg.json.token, JSON.stringify(mcpReg.json));
    const grantRes = await srv.call('PUT', `/api/mcp/sessions/${mcpReg.json.id}/grants`, { ...owner, body: { grants: ['session_say', 'session_read', 'session_list'] } });
    assert.equal(grantRes.status, 200, JSON.stringify(grantRes.json));
    const agentSay = await srv.call('POST', '/api/mcp-rest/tools/session_say', {
      headers: { authorization: 'Bearer ' + mcpReg.json.token },
      body: { node: 'peer_01', session: dshSession, text: '智能体说的一句', how: 'queue' },
    });
    assert.equal(agentSay.status, 200, JSON.stringify(agentSay.json));
    const agentSaidId = agentSay.json.id;
    assert.ok(typeof agentSaidId === 'string' && agentSaidId.startsWith('say_'));

    // 给 beta 授第二位 owner，测试「别人发的不能撤、且读页不露别人正文」
    const g = await cli('POST', '/api/grants', { principal: 'user:beta', role: 'owner', scope: '*', reason: '合成：第二位属主对抗' });
    await cli('POST', `/api/grants/${g.json.grant.id}/submit`);
    assert.equal((await cli('POST', `/api/grants/${g.json.grant.id}/approve`)).status, 200);

    const before = recallCalls(one).length + recallCalls(two).length;
    const body = { node: 'peer_01', session: dshSession, action: 'recall', said: mOwn, request_id: 'rc-adv-1', own: true };

    // 1. 匿名 / 管理口令 / CLI
    assert.equal((await srv.call('POST', '/api/node-sessions/messages', { body })).status, 403);
    assert.equal((await srv.call('POST', '/api/node-sessions/messages', { headers: { 'x-admin-token': ADMIN }, body })).status, 401);
    assert.equal((await cli('POST', '/api/node-sessions/messages', body)).status, 401);
    // 2. 普通员工
    assert.equal((await srv.call('POST', '/api/node-sessions/messages', { viewer: SESSIONS.alpha, body })).status, 403);
    // 3. 跨站
    assert.equal((await srv.call('POST', '/api/node-sessions/messages', { ...owner, headers: { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' }, body })).status, 403);
    // 4. 缺 own: true 或缺 Origin
    assert.equal((await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { node: 'peer_01', session: dshSession, action: 'recall', said: mOwn, request_id: 'rc-no-own' } })).status, 403);
    assert.equal((await srv.call('POST', '/api/node-sessions/messages', { ...owner, headers: { origin: null }, body: { ...body, request_id: 'rc-no-origin' } })).status, 403);
    // 5. 第二位属主撤第一位属主的话 -> 403，且读页不露第一位正文
    const rOwnerB = await srv.call('POST', '/api/node-sessions/messages', { viewer: OWNER_B, body: { ...body, request_id: 'rc-other-owner' } });
    assert.equal(rOwnerB.status, 403);
    assert.equal(rOwnerB.json.code, 'node_session_recall_not_yours');
    const pageB = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, { viewer: OWNER_B });
    assert.equal(pageB.status, 200);
    const leaked = pageB.json.queued.find((q) => q.said === mOwn);
    assert.equal(leaked?.text, undefined, '不能把另一位属主的正文露给别人');
    assert.equal(leaked?.mine, undefined);
    // 6. 属主尝试撤智能体发的话 -> 403
    const rAgent = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { ...body, said: agentSaidId, request_id: 'rc-agent-msg' } });
    assert.equal(rAgent.status, 403);
    assert.equal(rAgent.json.code, 'node_session_recall_not_yours');
    // 7. 属主尝试撤窗内手打的话 -> 403
    const rNative = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { ...body, said: 'native-win-99', request_id: 'rc-native-msg' } });
    assert.equal(rNative.status, 403);
    assert.equal(rNative.json.code, 'node_session_recall_not_yours');
    // 8. 跨会话、跨节点冒充 -> 403
    const rCrossSession = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { ...body, session: dshOther, request_id: 'rc-cross-s' } });
    assert.equal(rCrossSession.status, 403);
    const rCrossNode = await srv.call('POST', '/api/node-sessions/messages', { ...owner, body: { ...body, node: 'peer_02', request_id: 'rc-cross-n' } });
    assert.equal(rCrossNode.status, 403);

    assert.equal(recallCalls(one).length + recallCalls(two).length, before, '全部对抗请求不得抵达节点');
  });

  await check('留痕：session_recall_audit 记录谁、哪句、结果，且正文不进留痕表与日志', async () => {
    const rows = srv.db.prepare('SELECT by, node, session, said, request_id, result, status, at FROM session_recall_audit ORDER BY id').all();
    assert.ok(rows.length >= 9, `应至少记 9 条撤回留痕，实际 ${rows.length}`);
    const results = new Set(rows.map((r) => r.result));
    for (const want of ['recalled', 'read', 'gone', 'no-recall', 'unconfirmed', 'silent', 'denied']) {
      assert.ok(results.has(want), `留痕缺少结果 ${want}，实际 ${[...results].join(',')}`);
    }
    for (const r of rows) {
      assert.ok(r.by && r.said && r.request_id && r.node && r.session && r.at > 0);
      assert.equal(JSON.stringify(r).includes(SECRET_LINE), false, '正文绝不能进留痕');
    }
    assert.equal(String(srv.log ?? '').includes(SECRET_LINE), false, '正文绝不能进服务日志');
  });

  await check('FIRST-179 正文最小留存：steered/撤回成功立即删正文，读页超过 5 分钟不在 queued 也删正文，仍排着/带 lost 的留原文且归属记录不丢', async () => {
    // 1. 撤回成功的消息原文已清空，归属行仍在
    const recRow = srv.db.prepare('SELECT request_id, principal, text, recalled_at FROM session_owner_says WHERE request_id = ?').get('req-own-1');
    assert.ok(recRow && recRow.recalled_at !== null, '撤回后的归属行应保留');
    assert.equal(recRow.text, '', '撤回成功后应立即清空正文');
    const ownerPrincipal = recRow.principal;

    // 2. 插进当前轮（steered）的消息发送完成即清空正文，保留归属编号与主体
    const steerSecret = 'STEER_TEMP_AUTH_CODE_9981';
    const steerRes = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_01', session: dshSession, action: 'steer', text: steerSecret, request_id: 'say-steer-clean', own: true },
    });
    assert.equal(steerRes.status, 200);
    assert.equal(steerRes.json.delivered, 'steered');
    const steerRow = srv.db.prepare('SELECT request_id, principal, text FROM session_owner_says WHERE request_id = ?').get('say-steer-clean');
    assert.ok(steerRow && steerRow.principal === ownerPrincipal, 'steered 归属行应保留');
    assert.equal(steerRow.text, '', 'steered 送达后应立即清空正文');

    // 3. 读会话页时：不在 queued 且发出超 5 分钟的清空正文；仍在 queued（含 lost）的保留正文
    const oldNonQueued = 'say-old-gone-6m';
    const stillLost = 'say-still-lost-6m';
    const sixMinAgo = Date.now() - 6 * 60 * 1000;
    srv.db.prepare('INSERT INTO session_owner_says (request_id, principal, node, session, text, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (request_id) DO NOTHING')
      .run(oldNonQueued, ownerPrincipal, 'peer_01', dshSession, 'OLD_SECRET_MUST_CLEAR', sixMinAgo);
    srv.db.prepare('INSERT INTO session_owner_says (request_id, principal, node, session, text, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (request_id) DO NOTHING')
      .run(stillLost, ownerPrincipal, 'peer_01', dshSession, 'LOST_SECRET_MUST_STAY', sixMinAgo);
    one.state.queue.set(dshSession, [{ said: stillLost, at: sixMinAgo, lost: 'busy' }]);

    const rd = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(rd.status, 200);
    assert.equal(rd.json.queued.find((q) => q.said === stillLost)?.text, 'LOST_SECRET_MUST_STAY');
    const cleared = srv.db.prepare('SELECT text, principal FROM session_owner_says WHERE request_id = ?').get(oldNonQueued);
    assert.equal(cleared.text, '', '超过 5 分钟且已不在 queued 的正文必须清除');
    assert.equal(cleared.principal, ownerPrincipal, '归属主体仍保留');
    const kept = srv.db.prepare('SELECT text FROM session_owner_says WHERE request_id = ?').get(stillLost);
    assert.equal(kept.text, 'LOST_SECRET_MUST_STAY', '带 lost 的条目在 7 天内保留原文');
  });

  await check('FIRST-180（一）：往不给 queued 的老节点排一句，5 分钟后读一页原话变空；手上已知无 recall 的发话即不存原话且不多问节点', async () => {
    const dshOldUnlisted = 'session-33445566-5566-7788-9900-aabbccddeeff';
    const rOldSend = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_02', session: dshOldUnlisted, action: 'queue', text: 'OLD_HOST_SECRET_5M', request_id: 'say-old-no-queued-5m', own: true },
    });
    assert.equal(rOldSend.status, 200, JSON.stringify(rOldSend.json));

    // 模拟已过 6 分钟后读一页（老节点应答不含 queued）
    srv.db.prepare('UPDATE session_owner_says SET created_at = ? WHERE request_id = ?')
      .run(Date.now() - 6 * 60 * 1000, 'say-old-no-queued-5m');
    const rdOld = await srv.call('GET', `/api/node-sessions/messages?node=peer_02&session=${encodeURIComponent(dshOldUnlisted)}`, owner);
    assert.equal(rdOld.status, 200);
    assert.equal(rdOld.json.queued, undefined);
    const oldAfterRead = srv.db.prepare('SELECT principal, text FROM session_owner_says WHERE request_id = ?').get('say-old-no-queued-5m');
    assert.ok(oldAfterRead && oldAfterRead.principal, '归属记录应保留');
    assert.equal(oldAfterRead.text, '', '老节点读页无 queued 且超过 5 分钟必须抹掉原话');

    // 手上已经知道那一行没有 recall（清单里看过的 peer_02/dshSession 与 peer_01/dshOther）：发话即不存原话，且不多问一次清单
    const listBefore = one.requests.filter((r) => r.path === '/__dsh_a2a/user/sessions').length
      + two.requests.filter((r) => r.path === '/__dsh_a2a/user/sessions').length;
    const rKnownOld = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_02', session: dshSession, action: 'queue', text: 'KNOWN_OLD_NO_STORE', request_id: 'say-known-old-norecall', own: true },
    });
    assert.equal(rKnownOld.status, 200);
    const rKnownOther = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_01', session: dshOther, action: 'queue', text: 'KNOWN_OTHER_NO_STORE', request_id: 'say-known-other-norecall', own: true },
    });
    assert.equal(rKnownOther.status, 200);
    const listAfter = one.requests.filter((r) => r.path === '/__dsh_a2a/user/sessions').length
      + two.requests.filter((r) => r.path === '/__dsh_a2a/user/sessions').length;
    assert.equal(listAfter, listBefore, '发话不得为此多问一次节点清单');
    const rowOld = srv.db.prepare('SELECT principal, text FROM session_owner_says WHERE request_id = ?').get('say-known-old-norecall');
    assert.ok(rowOld && rowOld.principal && rowOld.text === '', '已知无 recall 的老节点行发话即不存原话');
    const rowOther = srv.db.prepare('SELECT principal, text FROM session_owner_says WHERE request_id = ?').get('say-known-other-norecall');
    assert.ok(rowOther && rowOther.principal && rowOther.text === '', '已知无 recall 的会话行发话即不存原话');
  });

  await check('FIRST-180（二）：从不读页，老宿主 1 小时后清扫原话为空，能撤宿主照旧保留至多 7 天', async () => {
    const dshOldNeverRead = 'session-44556677-5566-7788-9900-aabbccddeeff';
    const sOld = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_02', session: dshOldNeverRead, action: 'queue', text: 'NEVER_READ_OLD_1H', request_id: 'say-old-never-read-1h', own: true },
    });
    assert.equal(sOld.status, 200);
    const sNew = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_01', session: dshSession, action: 'queue', text: '能撤宿主1小时仍保留', request_id: 'say-new-never-read-1h', own: true },
    });
    assert.equal(sNew.status, 200);

    // 两条都调回 61 分钟前，绝不读页，只触发一次常规清扫（GET /api/node-sessions）
    const overHourAgo = Date.now() - 61 * 60 * 1000;
    srv.db.prepare('UPDATE session_owner_says SET created_at = ? WHERE request_id IN (?, ?)')
      .run(overHourAgo, 'say-old-never-read-1h', 'say-new-never-read-1h');
    const sweepTrigger = await srv.call('GET', '/api/node-sessions', owner);
    assert.equal(sweepTrigger.status, 200);

    const oldRow = srv.db.prepare('SELECT principal, text FROM session_owner_says WHERE request_id = ?').get('say-old-never-read-1h');
    assert.ok(oldRow && oldRow.principal, '归属记录仍保留');
    assert.equal(oldRow.text, '', '老宿主从不读页，1 小时后清扫原话必须为空');
    const newRow = srv.db.prepare('SELECT text FROM session_owner_says WHERE request_id = ?').get('say-new-never-read-1h');
    assert.equal(newRow.text, '能撤宿主1小时仍保留', '能撤宿主 1 小时后照旧保留原话（最长 7 天）');
  });

  await check('FIRST-182：能撤宿主先回一页不带 queued，再排一句，换个浏览器打开仍看得到原话且撤得掉', async () => {
    // 1. 能撤宿主（peer_01 / dshSession，清单里 can.recall=true）先回一页不含 queued
    one.state.omitQueuedOnce = true;
    const preRead = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(preRead.status, 200);
    assert.equal(preRead.json.queued, undefined);

    // 2. 随后排一句：不应被上一页误降成老宿主而丢掉原话
    const msgId = 'say-182-after-no-queued';
    const qRes = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_01', session: dshSession, action: 'queue', text: '换电脑仍要看到这句', request_id: msgId, own: true },
    });
    assert.equal(qRes.status, 200);

    // 3. 换浏览器读页：能看到原话且 mine: true，并且撤回成功
    const otherPcRead = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(otherPcRead.status, 200);
    const hit = (otherPcRead.json.queued ?? []).find((x) => x.said === msgId);
    assert.ok(hit && hit.mine === true, '换电脑打开必须看得到该条排队记录');
    assert.equal(hit.text, '换电脑仍要看到这句', '不能因为此前有一页无 queued 就把能撤宿主的原话存空');
    const rc = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_01', session: dshSession, action: 'recall', said: msgId, request_id: 'rc-182-other-pc', own: true },
    });
    assert.equal(rc.status, 200);
    assert.equal(rc.json.recalled, true);
  });

  await check('FIRST-192/195：0.8.42 宿主（queued 只有 text/at/request_id 无 said，无 can.recall）连读三次仍在、原文不丢、混排无 said 行不报错、非本人不露原话', async () => {
    const list0842 = await srv.call('GET', '/api/node-sessions?node=peer_03', owner);
    assert.equal(list0842.status, 200);
    const row0842 = list0842.json.sessions[0];
    assert.equal(row0842.can.includes('recall'), false, '0.8.42 行没有 can.recall');
    assert.equal(row0842.cannot, undefined, '0.8.42 行没有 cannot.recall');

    // 先混进一条窗内手打（无 said 无 request_id）、一条窗内无字行、一条别人带 request_id 的行
    three.state.queue.set(dshSession, [
      { text: '窗内直接手打一句', at: 1_790_000_001_000 },
      { at: 1_790_000_002_000 },
      { text: '别人口密文-绝不可泄', at: 1_790_000_003_000, request_id: 'other-req-0842' },
    ]);

    // 属主再发一句排在后面（0.8.42 宿主只记 { text, at, request_id }，不写 said）
    const own0842Id = 'say-0842-own-1';
    const send0842 = await srv.call('POST', '/api/node-sessions/messages', {
      ...owner,
      body: { node: 'peer_03', session: dshSession, action: 'queue', text: '0.8.42排着的一句', request_id: own0842Id, own: true },
    });
    assert.equal(send0842.status, 200, JSON.stringify(send0842.json));

    // 连读三次页：都在、顺序不乱、原文不丢、非本人不露原话、无 said 不误匹配
    for (let i = 0; i < 3; i++) {
      const rd = await srv.call('GET', `/api/node-sessions/messages?node=peer_03&session=${encodeURIComponent(dshSession)}`, owner);
      assert.equal(rd.status, 200);
      assert.equal(rd.json.queued?.length, 4, `第 ${i + 1} 次读页应返回全部 4 行，实得 ${JSON.stringify(rd.json.queued)}`);
      assert.deepEqual(rd.json.queued[0], { at: 1_790_000_001_000, text: '窗内直接手打一句' });
      assert.deepEqual(rd.json.queued[1], { at: 1_790_000_002_000 });
      assert.equal(rd.json.queued[2].said, 'other-req-0842');
      assert.equal(rd.json.queued[2].mine, undefined);
      assert.equal(rd.json.queued[2].text, undefined, '非本人的 request_id 行绝不能露原话');
      assert.equal(rd.json.queued[3].said, own0842Id);
      assert.equal(rd.json.queued[3].mine, true);
      assert.equal(rd.json.queued[3].text, '0.8.42排着的一句', '老宿主还排着的那句原文不得被清掉');
    }

    // 换另一位属主读：本人那句对别人也不露原话
    const rdB = await srv.call('GET', `/api/node-sessions/messages?node=peer_03&session=${encodeURIComponent(dshSession)}`, { viewer: OWNER_B });
    assert.equal(rdB.status, 200);
    const seenByB = rdB.json.queued.find((q) => q.said === own0842Id);
    assert.ok(seenByB, '另一位属主也应看到占位行');
    assert.equal(seenByB.mine, undefined);
    assert.equal(seenByB.text, undefined, '绝不能把另一位属主的 0.8.42 原话露给别人');

    // 老宿主若本地库里留过原文（例如未先读清单时发话），只要还在 queued 里，超过 5 分钟读页也不得把原文清掉
    const unlistedId = 'say-0842-kept-6m';
    const ownerPrincipal = srv.db.prepare('SELECT principal FROM session_owner_says WHERE request_id = ?').get(own0842Id).principal;
    const sixMinAgo = Date.now() - 6 * 60 * 1000;
    srv.db.prepare('INSERT INTO session_owner_says (request_id, principal, node, session, text, recallable, created_at) VALUES (?, ?, ?, ?, ?, 0, ?) ON CONFLICT (request_id) DO NOTHING')
      .run(unlistedId, ownerPrincipal, 'peer_03', dshSession, '仍排着的原文不能清', sixMinAgo);
    three.state.queue.get(dshSession).push({ at: sixMinAgo, request_id: unlistedId });
    const rdKept = await srv.call('GET', `/api/node-sessions/messages?node=peer_03&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(rdKept.status, 200);
    assert.equal(rdKept.json.queued.find((q) => q.said === unlistedId)?.text, '仍排着的原文不能清');
    assert.equal(srv.db.prepare('SELECT text FROM session_owner_says WHERE request_id = ?').get(unlistedId).text, '仍排着的原文不能清');
  });

  await check('0.8.44 无编号排队行白名单：只放 text/at/cut/lost/by 与 from.kind/name（名字截到 80 字），多带的字段出不来', async () => {
    const longName = '对账席'.repeat(35); // 105 字
    const ts = 1_790_000_020_000;
    one.state.queue.set(dshSession, [
      {
        _raw: {
          text: '请复核这批单号',
          at: ts,
          cut: true,
          from: { kind: 'a2a', name: longName, extra_from: 'secret-from', senderSessionId: 'session-hidden' },
          extra: 'should-not-appear',
          mine: true,
          token: 'secret-token-leak',
          delegateId: 'deg-hidden',
        },
      },
      {
        _raw: {
          text: '每小时核对一次库存',
          at: ts + 1000,
          from: { kind: 'schedule', scheduleId: 'sch-1' },
          internal: 'hidden-meta',
        },
      },
      {
        _raw: {
          text: '继续推进下一轮',
          at: ts + 2000,
          from: { kind: 'goal', round: 4 },
          goalId: 'goal-secret',
        },
      },
      {
        _raw: {
          text: '窗口里直接打的',
          at: ts + 3000,
          lost: 'busy',
          by: 'window',
          rawHeader: 'drop-me',
        },
      },
      {
        _raw: {
          text: '坏来源不放行',
          at: ts + 4000,
          from: { kind: 'bad kind!', name: '非法' },
          extra2: 123,
        },
      },
    ]);

    const rd = await srv.call('GET', `/api/node-sessions/messages?node=peer_01&session=${encodeURIComponent(dshSession)}`, owner);
    assert.equal(rd.status, 200);
    assert.equal(rd.json.queued?.length, 5, JSON.stringify(rd.json.queued));

    const [a2aRow, schedRow, goalRow, winRow, badFromRow] = rd.json.queued;
    assert.deepEqual(Object.keys(a2aRow).sort(), ['at', 'cut', 'from', 'text']);
    assert.equal(a2aRow.text, '请复核这批单号');
    assert.equal(a2aRow.at, ts);
    assert.equal(a2aRow.cut, true);
    assert.equal('extra' in a2aRow, false);
    assert.equal('mine' in a2aRow, false);
    assert.equal('token' in a2aRow, false);
    assert.equal('delegateId' in a2aRow, false);
    assert.deepEqual(Object.keys(a2aRow.from).sort(), ['kind', 'name']);
    assert.equal(a2aRow.from.kind, 'a2a');
    assert.equal([...a2aRow.from.name].length, 80);
    assert.equal(a2aRow.from.name, [...longName].slice(0, 80).join(''));
    assert.equal('extra_from' in a2aRow.from, false);
    assert.equal('senderSessionId' in a2aRow.from, false);

    assert.deepEqual(schedRow, { at: ts + 1000, text: '每小时核对一次库存', from: { kind: 'schedule' } });
    assert.deepEqual(goalRow, { at: ts + 2000, text: '继续推进下一轮', from: { kind: 'goal' } });
    assert.deepEqual(winRow, { at: ts + 3000, lost: 'busy', text: '窗口里直接打的', by: 'window' });
    assert.deepEqual(badFromRow, { at: ts + 4000, text: '坏来源不放行' });
    one.state.queue.set(dshSession, []);
  });

  console.log(`\nsession-recall-test: ${count} passed / 0 failed`);
} finally {
  await close();
  for (const n of [one, two, three]) { n.server.close(); n.server.closeAllConnections(); }
}
