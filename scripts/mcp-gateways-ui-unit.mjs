#!/usr/bin/env node
/** #1221 MCP 网关页纯函数单测（web/src/mcp-gateways-view.ts）：
 *  无责任人判定、长期未用/从未用过判定、页头提醒计数、通俗页头与折叠技术说明。数据都是合成的。 */
import {
  IDLE_SESSION_DAYS,
  MCP_HEADER_PLAIN,
  MCP_HEADER_SUBTITLE,
  MCP_TECH_NOTES,
  parseSessionTimeMs,
  sessionAttentionMessage,
  sessionIdleState,
  sessionNeedsAttention,
  sessionNeedsOwner,
  summarizeMcpSessions,
  upstreamPutEntry,
  upstreamReachabilityState,
} from '../web/src/mcp-gateways-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const NOW = Date.parse('2026-12-03T12:00:00Z');

// 时间解析
ok('时间解析：支持 SQLite UTC 与 ISO，空/非法返回 null',
  parseSessionTimeMs('2026-12-03 10:00:00') === Date.parse('2026-12-03T10:00:00Z')
  && parseSessionTimeMs('2026-12-03T10:00:00Z') === Date.parse('2026-12-03T10:00:00Z')
  && parseSessionTimeMs('') === null
  && parseSessionTimeMs(null) === null
  && parseSessionTimeMs('not-a-time') === null);

// 责任人判定
ok('无责任人判定：有效的 legacy/未填责任人算缺责任人；已有责任人、系统会话、按席位会话、已吊销会话不算',
  sessionNeedsOwner({ responsibility_kind: 'legacy', responsible_principal: null, revoked_at: '' })
  && sessionNeedsOwner({ responsibility_kind: 'named', responsible_principal: '', revoked_at: '' })
  && !sessionNeedsOwner({ responsibility_kind: 'named', responsible_principal: 'user:alice', revoked_at: '' })
  && !sessionNeedsOwner({ responsibility_kind: 'system', responsible_principal: null, revoked_at: '' })
  && !sessionNeedsOwner({ responsibility_kind: 'seat', responsible_principal: null, revoked_at: '' })
  && !sessionNeedsOwner({ responsibility_kind: 'legacy', responsible_principal: null, revoked_at: '2026-11-01 00:00:00' }));

// 闲置判定（14 天阈值）
ok('闲置判定：从未用过 -> never；19 天/30 天前 -> stale；3 天前 -> none；已吊销 -> none',
  sessionIdleState({ last_used_at: '', revoked_at: '' }, NOW) === 'never'
  && sessionIdleState({ last_used_at: '2026-11-14 00:00:00', revoked_at: '' }, NOW) === 'stale'
  && sessionIdleState({ last_used_at: '2026-11-01 00:00:00', revoked_at: '' }, NOW) === 'stale'
  && sessionIdleState({ last_used_at: '2026-11-30 12:00:00', revoked_at: '' }, NOW) === 'none'
  && sessionIdleState({ last_used_at: '', revoked_at: '2026-11-01 00:00:00' }, NOW) === 'none');

// 14 天临界：判定、汇总与用户看到的提醒须一致（旧 FAIL #1235）。
for (const { label, elapsedMs, stale } of [
  { label: '差 1 秒满 14 天', elapsedMs: 14 * 86_400_000 - 1000, stale: false },
  { label: '恰满 14 天', elapsedMs: 14 * 86_400_000, stale: true },
  { label: '超过 14 天 1 秒', elapsedMs: 14 * 86_400_000 + 1000, stale: true },
]) {
  const row = {
    responsibility_kind: 'named', responsible_principal: 'user:boundary', revoked_at: '',
    last_used_at: new Date(NOW - elapsedMs).toISOString(),
  };
  const summary = summarizeMcpSessions([row], NOW);
  const message = sessionAttentionMessage(summary);
  ok(`14 天边界：${label} 判定与提醒一致`,
    sessionIdleState(row, NOW) === (stale ? 'stale' : 'none')
    && summary.idleCount === (stale ? 1 : 0)
    && summary.attentionCount === (stale ? 1 : 0)
    && (stale ? message?.includes('1 个已满 14 天未使用或从未用过') : message === null));
}

// 统计与汇总（复现 #1221 典型场景：9 个有效会话全无责任人，其中 1 个月前 1 个、19 天前 1 个、从未用过 1 个，另加 1 个已吊销）
const sample = [
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '2026-11-02 00:00:00', revoked_at: '' },
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '2026-11-14 00:00:00', revoked_at: '' },
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '', revoked_at: '' },
  ...Array.from({ length: 6 }, () => ({
    responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '2026-12-03 08:00:00', revoked_at: '',
  })),
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '', revoked_at: '2026-10-01 00:00:00' },
];
const sum = summarizeMcpSessions(sample, NOW, IDLE_SESSION_DAYS);
ok('汇总统计：有效 9 个、无责任人 9 个、长期未用/从未用过 3 个（stale=2, never=1），已吊销不计入',
  sum.activeCount === 9
  && sum.noOwnerCount === 9
  && sum.idleCount === 3
  && sum.staleCount === 2
  && sum.neverUsedCount === 1
  && sum.attentionCount === 9,
  JSON.stringify(sum));

// 行高亮
ok('行高亮：无责任人或闲置的有效会话高亮，正常负责且近期活跃或已吊销不高亮',
  sessionNeedsAttention(sample[0], NOW)
  && sessionNeedsAttention(sample[3], NOW)
  && !sessionNeedsAttention({ responsibility_kind: 'named', responsible_principal: 'user:bob', last_used_at: '2026-12-03 08:00:00', revoked_at: '' }, NOW)
  && !sessionNeedsAttention(sample[9], NOW));

// 页头提醒文案
const msg = sessionAttentionMessage(sum);
ok('页头提醒文案：同时包含有效总数、无责任人数、长期未用数，且声明由管理员自行决定是否吊销',
  typeof msg === 'string' && msg.includes('9 个有效会话') && msg.includes('9 个还没有责任人') && msg.includes('3 个已满 14 天未使用或从未用过') && msg.includes('由管理员自行决定'));
ok('全部正常时不显示提醒（返回 null）',
  sessionAttentionMessage({ activeCount: 3, noOwnerCount: 0, idleCount: 0, neverUsedCount: 0, staleCount: 0, attentionCount: 0 }) === null);

// 通俗主文案 vs 折叠技术说明
ok('页头主文案通俗中文，不含 sha256 / 401 / ADMIN_TOKEN / MCP_GATEWAY 等技术细节',
  !/sha256|401|ADMIN_TOKEN|MCP_GATEWAY/i.test(MCP_HEADER_SUBTITLE + MCP_HEADER_PLAIN));
ok('页头主文案区分平台免逐会话授权基础操作与需明确授权的业务能力，不做「不开放任何工具」绝对断言',
  !MCP_HEADER_PLAIN.includes('不开放任何工具')
  && MCP_HEADER_PLAIN.includes('免逐会话授权')
  && MCP_HEADER_PLAIN.includes('业务能力')
  && MCP_HEADER_PLAIN.includes('明确授权')
  && MCP_HEADER_PLAIN.includes('默认拒绝'));
ok('技术细节完整收进折叠说明',
  MCP_TECH_NOTES.some((t) => t.includes('sha256'))
  && MCP_TECH_NOTES.some((t) => t.includes('401'))
  && MCP_TECH_NOTES.some((t) => t.includes('ADMIN_TOKEN') && t.includes('MCP_GATEWAY')));

// #474 上游可达状态与 PUT 载荷构造（ygl-trees 与 http 区分）
ok('上游可达状态：停用优先判定为 disabled，启用按 reachable 三态区分',
  upstreamReachabilityState({ enabled: false, reachable: false }) === 'disabled'
  && upstreamReachabilityState({ enabled: false, reachable: true }) === 'disabled'
  && upstreamReachabilityState({ enabled: false, reachable: null }) === 'disabled'
  && upstreamReachabilityState({ enabled: true, reachable: true }) === 'reachable'
  && upstreamReachabilityState({ enabled: true, reachable: false }) === 'unreachable'
  && upstreamReachabilityState({ enabled: true, reachable: null }) === 'unprobed');

const yglPut = upstreamPutEntry(
  { prefix: 'ygla', kind: 'ygl-trees', url: '', ygl_home: '/var/lib/ygl-team', enabled: false, allowed_tools: ['read'], toolCallTimeoutMs: 30000 },
  { 'X-Market-Client': 'mcp/gateway' },
);
ok('upstreamPutEntry 对 ygl-trees 保留 ygl_home / allowed_tools / enabled，不附带 url / headers',
  yglPut.prefix === 'ygla'
  && yglPut.kind === 'ygl-trees'
  && yglPut.ygl_home === '/var/lib/ygl-team'
  && yglPut.enabled === false
  && JSON.stringify(yglPut.allowed_tools) === JSON.stringify(['read'])
  && yglPut.toolCallTimeoutMs === 30000
  && !Object.hasOwn(yglPut, 'url')
  && !Object.hasOwn(yglPut, 'headers'),
  JSON.stringify(yglPut));

const httpPut = upstreamPutEntry(
  { prefix: 'taste', kind: 'http', url: 'http://127.0.0.1:9810/mcp', enabled: true },
  { 'X-Market-Client': 'mcp/gateway' },
);
ok('upstreamPutEntry 对 http 上游保留 url / headers / enabled',
  httpPut.prefix === 'taste'
  && httpPut.url === 'http://127.0.0.1:9810/mcp'
  && httpPut.enabled === true
  && !Object.hasOwn(httpPut, 'kind')
  && JSON.stringify(httpPut.headers) === JSON.stringify({ 'X-Market-Client': 'mcp/gateway' }),
  JSON.stringify(httpPut));

console.log(`\nmcp-gateways-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
