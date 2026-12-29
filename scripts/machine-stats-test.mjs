// ci-suite: identity
/**
 * 机器负载接口与 7 天留存对抗集成测试（TASK-197 / FIRST-203）：
 * - GET /api/node-sessions/machines 属主 200、匿名 401、普通员工 403、跨站 403；
 * - 调 GET /api/node-sessions/nodes/:id/sessions 自动采入 machineStats（0.8.45），
 *   0.8.44 旧节点不带 machineStats 也照常 200；
 * - 按 machine.id 合并（WSL 不覆盖外层整机数，hosts 按 home 并集）；
 * - 24 小时历史按采样时间返回，超过 7 天的老行在下次写入时清掉。
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { nodeMarket } from './lib/node-market.mjs';
import { startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const OWNER = SESSIONS.admin;
const PERSON = SESSIONS.alpha;
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const now = Date.now();

const statFresh = {
  id: 'm-lab-1',
  name: 'LAB-WIN',
  system: 'windows',
  at: now - 30_000,
  cpu: { pct: 46, cores: 16, minutes: 1 },
  memory: { usedMiB: 24576, totalMiB: 32768 },
  hosts: [{ home: 'D:/dsh', rssMiB: 1850, heapUsedMiB: 1536, heapLimitMiB: 2048, wakeLineMiB: 1433.6 }],
};
const statWsl = {
  id: 'm-lab-1',
  name: 'wsl-dev',
  system: 'wsl',
  at: now - 10_000,
  cpu: { pct: 95, cores: 4, minutes: 1 },
  memory: { usedMiB: 6000, totalMiB: 8192 },
  hosts: [{ home: '/home/dev/.dsh', rssMiB: 600, heapUsedMiB: 400, heapLimitMiB: 4096, wakeLineMiB: 3276.8 }],
};
const statOld = {
  id: 'm-lab-old',
  name: 'OLD-BOX',
  system: 'linux',
  at: now - 8 * 24 * 3600_000,
  cpu: { pct: 10, cores: 4, minutes: 1 },
  memory: { usedMiB: 2048, totalMiB: 8192 },
};

let currentStats = [statFresh, statWsl];
const nodeNew = fakeDshNode('mp-new', [SCOPE], {
  '/__dsh_a2a/user/sessions': () => [200, {
    ok: true,
    count: 2,
    truncated: false,
    machine: { id: 'm-lab-1', name: 'LAB-WIN' },
    machineStats: currentStats,
    sessions: [
      { id: 'session-00000000-0000-4000-8000-000000000001', name: '合成运行中', harness: 'dsh', state: 'working', live: true, can: ['read'], memory: { mib: 640, how: 'measured' }, mtimeMs: now - 10_000 },
      { id: 'session-00000000-0000-4000-8000-000000000002', name: '合成睡着', harness: 'dsh', state: 'idle', live: false, can: ['read'], mtimeMs: now - 3600_000 },
    ],
  }],
});
const nodeOld = fakeDshNode('mp-old', [SCOPE], {
  '/__dsh_a2a/user/sessions': () => [200, {
    ok: true,
    count: 1,
    truncated: false,
    machine: { id: 'm-legacy', name: 'LEGACY-BOX' },
    sessions: [
      { id: 'session-00000000-0000-4000-8000-000000000003', name: '旧版会话', harness: 'dsh', state: 'idle', live: true, can: ['read'], mtimeMs: now - 60_000 },
    ],
  }],
});

for (const n of [nodeNew, nodeOld]) {
  n.server.listen(0, '127.0.0.1');
  await once(n.server, 'listening');
}

const market = nodeMarket('machine-stats-test', () => [
  ['peer_01', `http://127.0.0.1:${nodeNew.server.address().port}`, 'active', nodeNew],
  ['peer_02', `http://127.0.0.1:${nodeOld.server.address().port}`, 'active', nodeOld],
]);

try {
  const srv = await startWithEnvironmentRetry((i) => market.start(`s-${i}`, 'on'));

  // 1. 权限对抗：未登录 401、普通员工 403、跨站 403
  assert.equal((await srv.call('GET', '/api/node-sessions/machines')).status, 401);
  assert.equal((await srv.call('GET', '/api/node-sessions/machines', { viewer: PERSON })).status, 403);
  assert.equal((await srv.call('GET', '/api/node-sessions/machines', {
    viewer: OWNER,
    headers: { origin: 'https://evil.synthetic.invalid', 'sec-fetch-site': 'cross-site' },
  })).status, 403);

  // 2. 配对新旧两个假节点
  for (const peerId of ['peer_01', 'peer_02']) {
    const start = await srv.call('POST', '/api/teams/seat-session/pair', { viewer: OWNER, body: { action: 'start', peer_id: peerId } });
    assert.equal(start.status, 200, start.text);
    const poll = await srv.call('POST', '/api/teams/seat-session/pair', { viewer: OWNER, body: { action: 'poll', handle: start.json.handle } });
    assert.equal(poll.status, 200, poll.text);
  }

  // 3. 拉取新版与旧版节点会话：新版带 machine_stats & memory & asleep；旧版无 machine_stats 照常 200
  const sNew = await srv.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
  assert.equal(sNew.status, 200, sNew.text);
  assert.equal(sNew.json.ok, true);
  assert.equal(sNew.json.machine_stats?.length, 1);
  assert.equal(sNew.json.machine_stats[0].system, 'windows');
  assert.equal(sNew.json.machine_stats[0].memory.totalMiB, 32768);
  assert.equal(sNew.json.machine_stats[0].hosts.length, 2);
  assert.deepEqual(sNew.json.sessions.find((s) => s.name === '合成运行中')?.memory, { mib: 640, how: 'measured' });
  assert.equal(sNew.json.sessions.find((s) => s.name === '合成睡着')?.asleep, true);

  const sOld = await srv.call('GET', '/api/node-sessions?node=peer_02', { viewer: OWNER });
  assert.equal(sOld.status, 200, sOld.text);
  assert.equal(sOld.json.ok, true);
  assert.equal(sOld.json.machine_stats, undefined);

  // 4. 读 /api/node-sessions/machines：合并后的最新快照 + 24 小时历史
  const m1 = await srv.call('GET', '/api/node-sessions/machines', { viewer: OWNER });
  assert.equal(m1.status, 200, m1.text);
  assert.equal(m1.json.ok, true);
  assert.equal(m1.json.machines.length, 1);
  assert.equal(m1.json.machines[0].id, 'm-lab-1');
  assert.equal(m1.json.machines[0].hosts.length, 2);
  assert.ok(m1.json.history['m-lab-1']?.length >= 1);

  // 5. 推送一条 8 天前的老采样 + 一条新采样：历史只返回 24 小时内，8 天前的不进库
  currentStats = [statOld, { ...statFresh, at: now - 5_000, cpu: { pct: 61, cores: 16, minutes: 1 } }];
  await srv.call('GET', '/api/node-sessions?node=peer_01', { viewer: OWNER });
  const m2 = await srv.call('GET', '/api/node-sessions/machines', { viewer: OWNER });
  assert.equal(m2.status, 200);
  assert.equal(m2.json.history['m-lab-1'].length, 2);
  assert.equal(m2.json.history['m-lab-old'], undefined);

  console.log('machine-stats-test: PASS');
} finally {
  await market.close();
  for (const n of [nodeNew, nodeOld]) { n.server.close(); n.server.closeAllConnections(); }
}
