/**
 * 会话页「机器」面板纯函数单测（TASK-197 / FIRST-203）：
 * - 按 machine.id 合并（WSL 不覆盖外层整机数，hosts 按 home 并集）；
 * - 机器名优先市场名；
 * - 红/橙分档与按钮角标（为 0 不计）；
 * - 超过 40 分钟未报显示「HH:MM 以后没报」，绝不显示当前数；
 * - FIRST-203 改法 1 & 2：动态读 wakeLineMiB、无「服务堆内存」/heapSizeLimitMiB、「现在叫不醒别的会话」只留在总览行；
 * - shared 同 group 只算一次、estimate 写「约 …」、睡着 DSH 写「睡着，不占」。
 */
import assert from 'node:assert/strict';
import {
  MACHINE_HISTORY_MIN_INTERVAL_MS,
  MACHINE_STALE_MS,
  buildMachineCards,
  buildMachineSessions,
  createMachineHistoryGate,
  formatClock,
  machineBadgeCounts,
  mergeStats,
} from '../web/src/machine-panel-view.ts';

const NOW = Date.parse('2026-12-29T08:00:00Z');
const mkNode = (id, name, machineId, machineName, stats = []) => ({
  node: { id, name, address: `node-${id}.synthetic.invalid`, url: `http://${id}.synthetic.invalid`, paired: true, voice: true },
  machine: { id: machineId, name: machineName },
  sessions: [],
  machine_stats: stats,
});
const mkRow = (overrides) => ({
  key: `${overrides.node ?? 'n1'}:${overrides.id}`,
  node: overrides.node ?? 'n1',
  where: '合成车间甲',
  place: '合成车间甲',
  id: overrides.id,
  name: overrides.name ?? overrides.id,
  harness: overrides.harness ?? 'dsh',
  state: overrides.state ?? 'idle',
  can: ['read'],
  machine: overrides.machine ?? { id: 'm-1', name: 'host-1' },
  at: overrides.at ?? NOW - 60_000,
  ...(overrides.memory ? { memory: overrides.memory } : {}),
  ...(overrides.asleep ? { asleep: overrides.asleep } : {}),
  ...(overrides.mute ? { why: overrides.why, mute: overrides.mute } : {}),
});

// 1. mergeStats: WSL 不覆盖外层 Windows 整机数，hosts 按 home 并集
{
  const win = {
    id: 'm-win', name: 'WIN-BOX', system: 'windows', at: NOW - 60_000,
    cpu: { pct: 42, cores: 16, minutes: 1 },
    memory: { usedMiB: 20480, totalMiB: 32768 },
    hosts: [{ home: 'C:/dsh', rssMiB: 800, heapUsedMiB: 600, heapLimitMiB: 4096, wakeLineMiB: 3276.8 }],
  };
  const wsl = {
    id: 'm-win', name: 'wsl-ubuntu', system: 'wsl', at: NOW - 10_000,
    cpu: { pct: 99, cores: 8, minutes: 1 },
    memory: { usedMiB: 7000, totalMiB: 8192 },
    hosts: [{ home: '/home/u/.dsh', rssMiB: 1200, heapUsedMiB: 900, heapLimitMiB: 4096, wakeLineMiB: 3276.8 }],
  };
  const merged = mergeStats(win, wsl);
  assert.equal(merged.system, 'windows');
  assert.equal(merged.name, 'WIN-BOX');
  assert.equal(merged.cpu?.pct, 42);
  assert.equal(merged.memory?.totalMiB, 32768);
  assert.equal(merged.hosts?.length, 2);
}

// 2. 分档排序、市场名优先、按钮计数、动态 wakeLineMiB 与总览/详情去重
{
  const overWakeStat = {
    id: 'm-warn', name: 'raw-host-a', system: 'mac', at: NOW - 30_000,
    cpu: { pct: 35, cores: 10, minutes: 1 },
    memory: { usedMiB: 10240, totalMiB: 16384 },
    // 故意用非默认 2.0 GB 上限 + 1.4 GB 唤醒线，验证动态读取 wakeLineMiB
    hosts: [{ home: '/srv/dsh', rssMiB: 1680, heapUsedMiB: 1536, heapLimitMiB: 2048, wakeLineMiB: 1433.6 }],
  };
  const dangerStat = {
    id: 'm-danger', name: 'raw-host-b', system: 'windows', at: NOW - 20_000,
    cpu: { pct: 80, cores: 16, minutes: 1 },
    memory: { usedMiB: 30000, totalMiB: 32768 }, // 91.6% -> danger
    hosts: [{ home: 'D:/dsh', rssMiB: 900, heapUsedMiB: 700, heapLimitMiB: 4096, wakeLineMiB: 3276.8 }],
  };
  const okStat = {
    id: 'm-ok', name: 'raw-host-c', system: 'linux', at: NOW - 15_000,
    cpu: { pct: 18, cores: 8, minutes: 1 },
    memory: { usedMiB: 4096, totalMiB: 16384 },
  };
  const staleAt = NOW - MACHINE_STALE_MS - 120_000;
  const staleStat = {
    id: 'm-stale', name: 'raw-host-d', system: 'mac', at: staleAt,
    cpu: { pct: 95, cores: 8, minutes: 1 },
    memory: { usedMiB: 15500, totalMiB: 16384 },
  };

  const lists = [
    mkNode('n-warn', '合成车间甲', 'm-warn', 'raw-host-a', [overWakeStat, staleStat]),
    mkNode('n-danger', '合成办公室电脑', 'm-danger', 'raw-host-b', [dangerStat]),
    mkNode('n-ok', '合成测试机', 'm-ok', 'raw-host-c', [okStat]),
  ];
  const cards = buildMachineCards(lists, [], [], {}, NOW);
  assert.deepEqual(cards.map((c) => c.id), ['m-danger', 'm-warn', 'm-ok', 'm-stale']);
  assert.equal(cards[0].displayName, '合成办公室电脑');
  assert.equal(cards[0].tone, 'danger');
  assert.equal(cards[1].displayName, '合成车间甲');
  assert.equal(cards[1].tone, 'warn');
  assert.equal(cards[1].overviewNote, '现在叫不醒别的会话');
  assert.equal(cards[1].primaryDsh?.wakeNote, '过了 1.4 GB 就叫不醒别的会话');
  assert.ok(!cards[1].primaryDsh?.wakeNote.includes('堆内存'));
  assert.ok(!cards[1].primaryDsh?.wakeNote.includes('heapSizeLimit'));
  assert.equal(cards[2].tone, 'ok');
  assert.equal(cards[3].stale, true);
  assert.equal(cards[3].tone, 'stale');
  assert.equal(cards[3].staleText, `${formatClock(staleAt)} 以后没报`);
  assert.equal(cards[3].overviewMeter, null);
  assert.equal(cards[3].cpu, undefined);
  assert.equal(cards[3].memory, undefined);

  const counts = machineBadgeCounts(cards);
  assert.deepEqual(counts, { red: 1, orange: 1 });
  assert.deepEqual(machineBadgeCounts([cards[2], cards[3]]), { red: 0, orange: 0 });
}

// 3. 会话内存汇总：shared 同 group 只算一次、estimate 写「约」、睡着 DSH 写「睡着，不占」、窗口关掉了的写「没开着，不占」
{
  const rows = [
    mkRow({ id: 's-big', name: '大模型会话', harness: 'claude-code', state: 'working', memory: { mib: 1536, how: 'measured' } }),
    mkRow({ id: 's-sh1', name: '共享甲', harness: 'antigravity', state: 'working', memory: { mib: 900, how: 'shared', group: 'grp-1' }, at: NOW - 10_000 }),
    mkRow({ id: 's-sh2', name: '共享乙', harness: 'antigravity', state: 'working', memory: { mib: 900, how: 'shared', group: 'grp-1' }, at: NOW - 30_000 }),
    mkRow({ id: 's-est', name: '估算会话', harness: 'codex', state: 'working', memory: { mib: 420, how: 'estimate' } }),
    mkRow({ id: 's-sleep', name: '睡着的 DSH', harness: 'dsh', state: 'idle', asleep: true, at: NOW - 10_000 }),
    mkRow({ id: 's-shut', name: '关掉的窗口', harness: 'claude-code', state: 'stopped', why: 'exited', mute: 'exited', at: NOW - 60_000 }),
    mkRow({ id: 's-none', name: '没报数的窗口', harness: 'claude-code', state: 'idle', at: NOW }),
  ];
  const { items, activeCount, totalMiB } = buildMachineSessions(rows);
  // shared 只算一次：1536 + 900 + 420 = 2856
  assert.equal(totalMiB, 2856);
  assert.equal(activeCount, 4);
  assert.deepEqual(items.map((x) => [x.kind, x.name, x.memText]), [
    ['measured', '大模型会话', '1.5 GB'],
    ['shared', '2 个会话共用', '900 MB'],
    ['estimate', '估算会话', '约 420 MB'],
    ['asleep', '睡着的 DSH', '睡着，不占'],
    ['asleep', '关掉的窗口', '没开着，不占'],
    ['unknown', '没报数的窗口', '未测'],
  ]);
  assert.equal(items[1].groupRows?.length, 2);
}

// 4. 机器历史读取节流：面板关闭时不读（角标用清单自带数）；打开后最多 1 分钟 1 次；页面在后台时不读
{
  let requested = 0;
  let resolveInFlight;
  const gate = createMachineHistoryGate(() => {
    requested += 1;
    return new Promise((resolve) => { resolveInFlight = resolve; });
  }, MACHINE_HISTORY_MIN_INTERVAL_MS);

  // 面板关闭时清单连回 5 次也不发历史请求
  for (let i = 0; i < 5; i += 1) {
    assert.equal(gate.request({ open: false, hidden: false, now: NOW + i * 1_000 }), false);
  }
  assert.equal(requested, 0);
  assert.equal(gate.calls, 0);

  // 打开面板触发首次读取；在途期间重复触发不并发
  assert.equal(gate.request({ open: true, hidden: false, now: NOW + 10_000 }), true);
  assert.equal(gate.request({ open: true, hidden: false, now: NOW + 10_500 }), false);
  assert.equal(requested, 1);
  resolveInFlight();
  await Promise.resolve();

  // 1 分钟内无论清单变动或开关面板都不再读
  assert.equal(gate.request({ open: true, hidden: false, now: NOW + 30_000 }), false);
  assert.equal(gate.request({ open: true, hidden: false, now: NOW + 69_999 }), false);
  assert.equal(requested, 1);

  // 页面在后台时即使超过 1 分钟也不读
  assert.equal(gate.request({ open: true, hidden: true, now: NOW + 120_000 }), false);
  assert.equal(requested, 1);

  // 切回前台且满 1 分钟才再读一次
  assert.equal(gate.request({ open: true, hidden: false, now: NOW + 120_000 }), true);
  assert.equal(requested, 2);
  resolveInFlight();
  await Promise.resolve();

  // 手动点刷新可立即强制读一次（前台且开着面板），但不可用或后台仍拒绝
  assert.equal(gate.request({ open: true, hidden: true, force: true, now: NOW + 121_000 }), false);
  assert.equal(gate.request({ open: true, hidden: false, unavailable: true, force: true, now: NOW + 121_000 }), false);
  assert.equal(gate.request({ open: true, hidden: false, force: true, now: NOW + 121_000 }), true);
  assert.equal(requested, 3);
  resolveInFlight();
  await Promise.resolve();
}

console.log('machine-panel-unit: PASS');
