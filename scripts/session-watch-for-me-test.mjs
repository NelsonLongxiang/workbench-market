#!/usr/bin/env node
// ci-suite: identity
/**
 * 会话「帮我盯」服务端、MCP 工具与安全对抗组测试（隔离实例 + 假节点）：
 * - 默认无 watch 字段，兼容老页面；
 * - 属主本人开关「帮我盯」（DSH 与外部只读窗口均可开）、幂等重开、关后再开重置上次看过；
 * - 节点不可达或会话不在实时清单中时，开关保留不自动关；
 * - 智能体（登记名 MCP 令牌）按授权读名单（session_watch_list）、写「看过」记录（session_watch_note，≤120 字、遮秘、记真实登记名）；
 * - 关掉以后「看过」写入 409 拒绝；从未开过的会话写入 409 拒绝；
 * - 对抗组：匿名、本机 CLI、管理口令、智能体令牌调开关接口、普通员工、非属主管理员、跨站、缺 own/Origin、
 *   非属主管理员授 watch 工具、未授权智能体、传 enabled 企图开关、自报 last_checked_by、吊销令牌——一律 401/403/400 且不改开关状态；
 * - 启动自检包含 market.node-sessions.watch-anonymous 与 market.node-sessions.watch-note-anonymous 且全部 pass。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { ADMIN, LOCAL, nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = SESSIONS.admin;
const EMPLOYEE = SESSIONS.alpha;
const NON_OWNER_ADMIN = SESSIONS.beta;
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const DSH_A = 'session-11223344-5566-4788-8900-aabbccddeeff';
const DSH_B = 'session-22334455-5566-4788-8900-aabbccddeeff';
const EXT_WIN = 'claude-code:019b67d2-1071-70a6-b254-0123456789ab';

const nodeState = { failList: false, hideExt: false };
const node1 = fakeDshNode('watch-one', [SCOPE], {
  '/__dsh_a2a/user/sessions': async () => {
    if (nodeState.failList) return [503, { ok: false, error: 'synthetic-offline' }];
    const sessions = [
      { id: DSH_A, name: '夜间巡检任务', harness: 'dsh', state: 'working', can: ['read', 'say', 'stop'], mtimeMs: Date.now() },
      { id: DSH_B, name: '未盯会话', harness: 'dsh', state: 'idle', can: ['read', 'say', 'stop'], mtimeMs: Date.now() - 60_000 },
      ...(nodeState.hideExt ? [] : [{
        id: EXT_WIN, name: '外部只读窗口', harness: 'claude-code',
        machine: { id: 'm-synth-1', name: '合成工作机', seenAt: Date.now() },
        state: 'idle', can: ['read'], mute: 'off', mtimeMs: Date.now() - 30_000,
      }]),
    ];
    return [200, { ok: true, count: sessions.length, truncated: false, sessions, machine: { id: 'node-w1', name: '合成节点一' } }];
  },
});

const localUrl = (n) => 'http://127.0.0.1:' + n.server.address().port;
const { start, close } = nodeMarket('session-watch-for-me-test', () => [
  ['peer_01', localUrl(node1), 'active', node1],
]);

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
  } catch (err) {
    if (err instanceof assert.AssertionError) console.log('  ✗ ' + name);
    throw err;
  }
  passed++;
  console.log('  ✓ ' + name);
}

try {
  await once(node1.server.listen(0, '127.0.0.1'), 'listening');
  const m = await startWithEnvironmentRetry((i) => start('watch-' + i, 'on', { MCP_GATEWAY: 'on' }));

  const toolCall = (token, tool, body = {}) => m.call('POST', `/api/mcp-rest/tools/${tool}`, {
    body,
    headers: { authorization: `Bearer ${token}`, origin: null, 'sec-fetch-site': null },
  });

  // 配对假节点（sessions 委托）
  await check('前置：属主配对假节点，启动自检含 watch 自检行且全部通过', async () => {
    const h = await m.cli('GET', '/api/health');
    assert.equal(h.status, 200);
    const rows = h.json.self_probe?.rows ?? [];
    const wRow = rows.find((r) => r.id === 'market.node-sessions.watch-anonymous');
    const nRow = rows.find((r) => r.id === 'market.node-sessions.watch-note-anonymous');
    assert.equal(wRow?.verdict, 'pass', `missing/failed watch-anonymous self-probe: ${JSON.stringify(wRow)}`);
    assert.equal(nRow?.verdict, 'pass', `missing/failed watch-note-anonymous self-probe: ${JSON.stringify(nRow)}`);

    const p1 = await m.call('POST', '/api/node-sessions/pair', { viewer: OWNER, body: { node: 'peer_01', use: 'sessions', action: 'start' } });
    assert.equal(p1.status, 200, JSON.stringify(p1.json));
    const p2 = await m.call('POST', '/api/node-sessions/pair', { viewer: OWNER, body: { node: 'peer_01', use: 'sessions', action: 'poll', handle: p1.json.handle } });
    assert.equal(p2.status, 200, JSON.stringify(p2.json));
    assert.equal(p2.json.state, 'approved');
  });

  // 准备：一个拥有全套 watch+session 权限的统筹智能体，一个只有 list 权限的只读智能体，一个无 watch 权限的普通智能体
  const makeAgent = async (name, displayName, grants) => {
    const cr = await m.call('POST', '/api/mcp/sessions', {
      viewer: OWNER,
      body: { name, display_name: displayName, responsibility: 'system' },
    });
    assert.equal(cr.status, 201, JSON.stringify(cr.json));
    if (grants.length) {
      const gr = await m.call('PUT', `/api/mcp/sessions/${cr.json.id}/grants`, {
        viewer: OWNER,
        body: { grants },
      });
      assert.equal(gr.status, 200, JSON.stringify(gr.json));
    }
    return { id: cr.json.id, name, token: cr.json.token };
  };

  const coordinator = await makeAgent('synth-coord', '统筹', ['session_list', 'session_read', 'session_say', 'session_watch_list', 'session_watch_note']);
  const readerOnly = await makeAgent('synth-reader', '只读看客', ['session_watch_list']);
  const plainAgent = await makeAgent('synth-plain', '普通智能体', ['access_info']);

  // 给 NON_OWNER_ADMIN 授普通管理员（非属主）
  const adminGrant = (await m.cli('POST', '/api/grants', { principal: 'user:beta', role: 'admin', scope: '*', reason: '合成：非属主管理员' })).json.grant;
  await m.cli('POST', `/api/grants/${adminGrant.id}/submit`);
  assert.equal((await m.cli('POST', `/api/grants/${adminGrant.id}/approve`)).status, 200);

  await check('未开启帮我盯时：清单行与 session_list 均不带 watch 字段（兼容老页面）', async () => {
    const r = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    assert.equal(r.status, 200);
    assert.equal(r.json.sessions.length, 3);
    for (const s of r.json.sessions) assert.equal('watch' in s, false, `unexpected watch on ${s.id}`);

    const ml = await toolCall(coordinator.token, 'session_list', {});
    assert.equal(ml.status, 200, JSON.stringify(ml.json));
    for (const s of ml.json.nodes[0].sessions) assert.equal('watch' in s, false);

    const wl = await toolCall(coordinator.token, 'session_watch_list', {});
    assert.equal(wl.status, 200, JSON.stringify(wl.json));
    assert.deepEqual(wl.json.watches, []);
  });

  await check('对抗组：非属主、匿名、CLI、管理口令、智能体令牌、跨站、缺 own/Origin 均不能开关帮我盯', async () => {
    const payload = { node: 'peer_01', session: DSH_A, enabled: true, own: true };
    // 1. 匿名远程浏览器
    const anon = await m.call('POST', '/api/node-sessions/watch', { body: payload });
    assert.ok(anon.status === 401 || anon.status === 403, `anon got ${anon.status}`);
    // 2. 本机 CLI（无人类 cookie）
    const cli = await m.cli('POST', '/api/node-sessions/watch', payload);
    assert.equal(cli.status, 401, `cli got ${cli.status}`);
    // 3. 管理口令（无人类 cookie）
    const tok = await m.call('POST', '/api/node-sessions/watch', { body: payload, headers: { 'x-admin-token': ADMIN } });
    assert.equal(tok.status, 401, `admin-token got ${tok.status}`);
    // 4. 智能体登记名令牌（即使拥有全部 session_* 权限）调属主开关路由
    const agentHttp = await m.call('POST', '/api/node-sessions/watch', {
      body: payload,
      headers: { authorization: `Bearer ${coordinator.token}` },
    });
    assert.ok(agentHttp.status === 401 || agentHttp.status === 403, `agent http got ${agentHttp.status}`);
    // 5. 普通员工
    const emp = await m.call('POST', '/api/node-sessions/watch', { viewer: EMPLOYEE, body: payload });
    assert.equal(emp.status, 403, `employee got ${emp.status}`);
    // 6. 非属主管理员（普通管理员 & 即使带上管理口令越过写请求总门，仍在路由层被 permit 拦下）
    const nonOwner = await m.call('POST', '/api/node-sessions/watch', { viewer: NON_OWNER_ADMIN, body: payload });
    assert.equal(nonOwner.status, 403, `non-owner admin got ${nonOwner.status}`);
    const nonOwnerWithTok = await m.call('POST', '/api/node-sessions/watch', {
      viewer: NON_OWNER_ADMIN, body: payload, headers: { 'x-admin-token': ADMIN },
    });
    assert.equal(nonOwnerWithTok.status, 403, `non-owner admin+token got ${nonOwnerWithTok.status}`);
    assert.equal(nonOwnerWithTok.json.code, 'node_session_owner_required');
    // 7. 属主跨站
    const xsite = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: payload, headers: { origin: 'https://evil.invalid', 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(xsite.status, 403, `cross-site got ${xsite.status}`);
    // 8. 属主缺 own: true
    const noOwn = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: { node: 'peer_01', session: DSH_A, enabled: true },
    });
    assert.equal(noOwn.status, 403, `no-own got ${noOwn.status}`);
    assert.equal(noOwn.json.code, 'owner_voice_by_hand');
    // 9. 属主缺 Origin
    const noOrigin = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: payload, headers: { origin: null },
    });
    assert.equal(noOrigin.status, 403, `no-origin got ${noOrigin.status}`);
    // 10. 确认库里一条都没打开
    const wl = await toolCall(coordinator.token, 'session_watch_list', {});
    assert.deepEqual(wl.json.watches, []);
  });

  await check('对抗组：非属主管理员不能给智能体授予 session_watch_list / session_watch_note', async () => {
    const g1 = await m.call('PUT', `/api/mcp/sessions/${plainAgent.id}/grants`, {
      viewer: NON_OWNER_ADMIN,
      body: { grants: ['access_info', 'session_watch_list'] },
    });
    assert.equal(g1.status, 403, JSON.stringify(g1.json));
    const g2 = await m.call('PUT', `/api/mcp/sessions/${plainAgent.id}/grants`, {
      viewer: NON_OWNER_ADMIN,
      body: { grants: ['access_info', 'session_watch_note'] },
    });
    assert.equal(g2.status, 403, JSON.stringify(g2.json));
    const g3 = await m.call('PUT', `/api/mcp/sessions/${plainAgent.id}/grants`, {
      headers: { 'x-admin-token': ADMIN },
      body: { grants: ['access_info', 'session_watch_note'] },
    });
    assert.equal(g3.status, 403, JSON.stringify(g3.json));
  });

  await check('对抗组：智能体无权调未开会话的 note（含 said: true）、无权传 enabled 企图开关、无权自报 last_checked_by/last_said_by', async () => {
    // 从未开过：409 拒（含带 said: true）
    const n0 = await toolCall(coordinator.token, 'session_watch_note', { node: 'peer_01', session: DSH_A, action: '偷写一条' });
    assert.equal(n0.status, 409, JSON.stringify(n0.json));
    assert.equal(n0.json.code, 'session_watch_not_enabled');
    const n0s = await toolCall(coordinator.token, 'session_watch_note', { node: 'peer_01', session: DSH_A, action: '偷写说话', said: true });
    assert.equal(n0s.status, 409, JSON.stringify(n0s.json));
    assert.equal(n0s.json.code, 'session_watch_not_enabled');
    // 传 enabled 企图打开：403 拒
    const n1 = await toolCall(coordinator.token, 'session_watch_note', { node: 'peer_01', session: DSH_A, action: '开一下', enabled: true });
    assert.equal(n1.status, 403, JSON.stringify(n1.json));
    assert.equal(n1.json.code, 'session_watch_toggle_forbidden');
    const l1 = await toolCall(coordinator.token, 'session_watch_list', { enabled: true });
    assert.equal(l1.status, 403, JSON.stringify(l1.json));
    // 不存在开关工具
    const fakeTool = await toolCall(coordinator.token, 'session_watch_set', { node: 'peer_01', session: DSH_A, enabled: true });
    assert.equal(fakeTool.status, 404);
    // 无授权智能体
    const pList = await toolCall(plainAgent.token, 'session_watch_list', {});
    assert.equal(pList.status, 403);
    const pNote = await toolCall(plainAgent.token, 'session_watch_note', { node: 'peer_01', session: DSH_A, action: '无权写' });
    assert.equal(pNote.status, 403);
    // 只有 list 授权的智能体不能写 note
    const rNote = await toolCall(readerOnly.token, 'session_watch_note', { node: 'peer_01', session: DSH_A, action: '只读不该写' });
    assert.equal(rNote.status, 403);
    // 仍为空名单
    const wl = await toolCall(coordinator.token, 'session_watch_list', {});
    assert.deepEqual(wl.json.watches, []);
  });

  await check('属主开启 DSH 与外部只读窗口的帮我盯；清单带 watch，未开行不带', async () => {
    const onA = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: { node: 'peer_01', session: DSH_A, enabled: true, own: true },
    });
    assert.equal(onA.status, 200, JSON.stringify(onA.json));
    assert.equal(onA.json.watch.enabled, true);
    assert.ok(onA.json.watch.enabled_by);
    assert.ok(onA.json.watch.enabled_at > 0);

    const onExt = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: { node: 'peer_01', session: EXT_WIN, enabled: true, own: true },
    });
    assert.equal(onExt.status, 200, JSON.stringify(onExt.json));
    assert.equal(onExt.json.watch.enabled, true);

    const list = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    assert.equal(list.status, 200);
    const rowA = list.json.sessions.find((s) => s.id === DSH_A);
    const rowB = list.json.sessions.find((s) => s.id === DSH_B);
    const rowExt = list.json.sessions.find((s) => s.id === EXT_WIN);
    assert.equal(rowA.watch?.enabled, true);
    assert.equal('watch' in rowB, false);
    assert.equal(rowExt.watch?.enabled, true);

    const wl = await toolCall(readerOnly.token, 'session_watch_list', {});
    assert.equal(wl.status, 200);
    assert.equal(wl.json.watches.length, 2);
  });

  await check('智能体写看过与说话记录（said: true）：自动记登记名、限 120 字、名单与行上均可读、拒绝伪造字段', async () => {
    // 伪造 last_checked_by / last_said_by / last_said_at 被拒
    const forged = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '在干活', last_checked_by: '冒充别人',
    });
    assert.equal(forged.status, 400);
    const forgedSaidBy = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '在干活', last_said_by: '冒充别人',
    });
    assert.equal(forgedSaidBy.status, 400);
    const badSaid = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '在干活', said: 'yes',
    });
    assert.equal(badSaid.status, 400);
    // 超 120 字被拒
    const tooLong = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '长'.repeat(121),
    });
    assert.equal(tooLong.status, 400);
    // 正常写入（未带 said，不写 last_said_*）
    const nextIso = new Date(Date.now() + 15 * 60_000).toISOString();
    const okNote = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '断线停了，已接上', next_check_at: nextIso,
    });
    assert.equal(okNote.status, 200, JSON.stringify(okNote.json));
    assert.equal(okNote.json.watch.last_checked_by, '统筹');
    assert.equal(okNote.json.watch.last_action, '断线停了，已接上');
    assert.equal(okNote.json.watch.next_check_at, Date.parse(nextIso));
    assert.ok(okNote.json.watch.last_checked_at > 0);
    assert.equal(okNote.json.watch.last_said_by, undefined);
    assert.equal(okNote.json.watch.last_said_at, undefined);

    // 带 said: true 写入：由服务端记登记名与时间
    const saidNote = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '统筹已发引导继续推进', said: true,
    });
    assert.equal(saidNote.status, 200, JSON.stringify(saidNote.json));
    assert.equal(saidNote.json.watch.last_said_by, '统筹');
    assert.ok(saidNote.json.watch.last_said_at > 0);
    const savedSaidAt = saidNote.json.watch.last_said_at;

    // 之后只写看过（不带 said），保留上次说话记录不被抹掉
    const followNote = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '断线停了，已接上', next_check_at: nextIso,
    });
    assert.equal(followNote.status, 200);
    assert.equal(followNote.json.watch.last_said_by, '统筹');
    assert.equal(followNote.json.watch.last_said_at, savedSaidAt);

    // 清单行、session_list 与 session_watch_list 均读得到 last_said_by / last_said_at
    const list = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    const rowA = list.json.sessions.find((s) => s.id === DSH_A);
    assert.equal(rowA.watch.last_checked_by, '统筹');
    assert.equal(rowA.watch.last_action, '断线停了，已接上');
    assert.equal(rowA.watch.last_said_by, '统筹');
    assert.equal(rowA.watch.last_said_at, savedSaidAt);

    const ml = await toolCall(coordinator.token, 'session_list', {});
    const mRowA = ml.json.nodes[0].sessions.find((s) => s.id === DSH_A);
    assert.equal(mRowA.watch?.last_action, '断线停了，已接上');
    assert.equal(mRowA.watch?.last_said_by, '统筹');
    assert.equal(mRowA.watch?.last_said_at, savedSaidAt);

    const wl = await toolCall(readerOnly.token, 'session_watch_list', {});
    const wA = wl.json.watches.find((w) => w.session === DSH_A);
    assert.equal(wA?.last_said_by, '统筹');
    assert.equal(wA?.last_said_at, savedSaidAt);

    // 幂等重开保留已写过的看过与说话记录
    const idem = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: { node: 'peer_01', session: DSH_A, enabled: true, own: true },
    });
    assert.equal(idem.status, 200);
    assert.equal(idem.json.watch.last_action, '断线停了，已接上');
    assert.equal(idem.json.watch.last_said_by, '统筹');
  });

  await check('节点读不到或会话暂不在清单中：开关原样留着，不自动关', async () => {
    nodeState.hideExt = true;
    const list1 = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    assert.equal(list1.status, 200);
    assert.equal(list1.json.sessions.some((s) => s.id === EXT_WIN), false);

    nodeState.failList = true;
    const list2 = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    assert.notEqual(list2.status, 200);

    // 名单里两条依然都在
    const wl = await toolCall(coordinator.token, 'session_watch_list', {});
    assert.equal(wl.status, 200);
    assert.equal(wl.json.watches.length, 2);
    assert.ok(wl.json.watches.some((w) => w.session === EXT_WIN));

    // 恢复假节点后，EXT_WIN 的 watch 依然亮着
    nodeState.failList = false;
    nodeState.hideExt = false;
    const list3 = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    assert.equal(list3.status, 200);
    assert.equal(list3.json.sessions.find((s) => s.id === EXT_WIN)?.watch?.enabled, true);
  });

  await check('关掉以后「看过」的写入被拒（409），重新打开则清空旧看过记录', async () => {
    // 企图用智能体令牌关掉：被拒
    const agentOff = await m.call('POST', '/api/node-sessions/watch', {
      body: { node: 'peer_01', session: DSH_A, enabled: false, own: true },
      headers: { authorization: `Bearer ${coordinator.token}` },
    });
    assert.ok(agentOff.status === 401 || agentOff.status === 403);
    const agentNoteOff = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '帮我关', enabled: false,
    });
    assert.equal(agentNoteOff.status, 403);

    // 属主本人关掉
    const offA = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: { node: 'peer_01', session: DSH_A, enabled: false, own: true },
    });
    assert.equal(offA.status, 200);
    assert.equal(offA.json.watch, null);

    // 清单不再带 watch
    const list = await m.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
    assert.equal('watch' in list.json.sessions.find((s) => s.id === DSH_A), false);

    // 智能体再写「看过」与「说话（said: true）」均被 409 拒绝
    const lateNote = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '关后补写',
    });
    assert.equal(lateNote.status, 409, JSON.stringify(lateNote.json));
    assert.equal(lateNote.json.code, 'session_watch_not_enabled');
    const lateSaid = await toolCall(coordinator.token, 'session_watch_note', {
      node: 'peer_01', session: DSH_A, action: '关后补写说话', said: true,
    });
    assert.equal(lateSaid.status, 409, JSON.stringify(lateSaid.json));
    assert.equal(lateSaid.json.code, 'session_watch_not_enabled');

    // 重新打开后，旧的 last_action / last_checked_at / last_said_* 清空
    const reopen = await m.call('POST', '/api/node-sessions/watch', {
      viewer: OWNER, body: { node: 'peer_01', session: DSH_A, enabled: true, own: true },
    });
    assert.equal(reopen.status, 200);
    assert.equal(reopen.json.watch.enabled, true);
    assert.equal(reopen.json.watch.last_checked_at, undefined);
    assert.equal(reopen.json.watch.last_action, undefined);
    assert.equal(reopen.json.watch.last_said_by, undefined);
    assert.equal(reopen.json.watch.last_said_at, undefined);
  });

  await check('对抗组：吊销智能体令牌后，不能读名单也不能写看过', async () => {
    const rev = await m.call('DELETE', `/api/mcp/sessions/${coordinator.id}`, { viewer: OWNER });
    assert.equal(rev.status, 200);
    const l = await toolCall(coordinator.token, 'session_watch_list', {});
    assert.equal(l.status, 401);
    const n = await toolCall(coordinator.token, 'session_watch_note', { node: 'peer_01', session: DSH_A, action: '吊销后写' });
    assert.equal(n.status, 401);
  });

  console.log(`\nsession-watch-for-me-test: ${passed} 项全过`);
} finally {
  await close();
  node1.server.close();
}
