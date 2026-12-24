#!/usr/bin/env node
/** #1221 MCP 网关页纯函数单测（web/src/mcp-gateways-view.ts）：
 *  没有责任人、很久没用的判定，清单分几类看，新会话的名字，通俗页头与收在「说明」里的技术说明。数据都是合成的。 */
import { readdirSync, readFileSync } from 'node:fs';
import {
  callErrorText,
  callFrom,
  callLogHref,
  callQuery,
  callsUrl,
  formatGrantViewLabel,
  formatGrantViewTooltip,
  formatUnavailableGrantLabel,
  gatewayTab,
  inSessionPart,
  MCP_HEADER_PLAIN,
  MCP_HEADER_SUBTITLE,
  MCP_TECH_NOTES,
  nextSessionName,
  parseGrantToken,
  parseSessionTimeMs,
  resolveGrantViewItems,
  SESSION_KINDS,
  sessionIdleState,
  sessionNameProblem,
  sessionNeedsOwner,
  sessionParts,
  summarizeSessionGrants,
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

// 14 天临界：判定和清单上「14 天没用」那一类要一致（旧 FAIL #1235）
for (const { label, elapsedMs, stale } of [
  { label: '差 1 秒满 14 天', elapsedMs: 14 * 86_400_000 - 1000, stale: false },
  { label: '恰满 14 天', elapsedMs: 14 * 86_400_000, stale: true },
  { label: '超过 14 天 1 秒', elapsedMs: 14 * 86_400_000 + 1000, stale: true },
]) {
  const row = { responsibility_kind: 'named', responsible_principal: 'user:boundary', revoked_at: '', last_used_at: new Date(NOW - elapsedMs).toISOString() };
  ok(`14 天边界：${label} 判定与分类一致`, sessionIdleState(row, NOW) === (stale ? 'stale' : 'none') && inSessionPart('idle', row, NOW) === stale && sessionParts([row], NOW).some((p) => p.key === 'idle') === stale);
}

// 会话清单分几类看（#1221 的典型场景：9 个有效会话都没有责任人，其中 3 个很久没用或从未用过，另加 1 个已吊销）
const sample = [
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '2026-11-02 00:00:00', revoked_at: '' },
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '2026-11-14 00:00:00', revoked_at: '' },
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '', revoked_at: '' },
  ...Array.from({ length: 6 }, () => ({ responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '2026-12-03 08:00:00', revoked_at: '' })),
  { responsibility_kind: 'legacy', responsible_principal: null, last_used_at: '', revoked_at: '2026-10-01 00:00:00' },
];
const parts = sessionParts(sample, NOW);
ok('分几类看：有效 9、没有责任人 9、14 天没用 3、已吊销 1；吊销了的只在最后那一类里', parts.map((p) => `${p.label} ${p.n}`).join('|') === '有效 9|没有责任人 9|14 天没用 3|已吊销 1'
  && sample.filter((s) => inSessionPart('revoked', s, NOW)).length === 1 && !inSessionPart('idle', sample[9], NOW) && !inSessionPart('no-owner', sample[9], NOW) && !inSessionPart('active', sample[9], NOW), JSON.stringify(parts));
ok('一条都没有的那类不出；「有效」一直在', sessionParts([{ responsibility_kind: 'named', responsible_principal: 'user:bob', last_used_at: '2026-12-03 08:00:00', revoked_at: '' }], NOW).map((p) => p.key).join() === 'active'
  && sessionParts([], NOW).map((p) => `${p.key}${p.n}`).join() === 'active0');

// 新会话的名字
ok('点一下是什么程序，名字按同类里没用过的号填好；吊销了的也占着名字', nextSessionName('codex', []) === 'codex-1' && nextSessionName('codex', ['codex-1', 'codex-2', 'codex-4']) === 'codex-3' && nextSessionName('agent', ['codex-1']) === 'agent-1'
  && SESSION_KINDS.every((k) => sessionNameProblem(nextSessionName(k.key, []), []) === null));
ok('名字的规则和服务端一致：小写字母开头、只有小写字母数字连字符、最多 64 个字、不占 seat-、不重名；大写照服务端先转小写再看',
  sessionNameProblem('agent-alpha', []) === null && sessionNameProblem(' Agent-Alpha ', []) === null && sessionNameProblem('a'.repeat(64), []) === null
  && ['', '1abc', '-a', 'a_b', 'a b', '会话', 'a'.repeat(65)].every((n) => sessionNameProblem(n, [])?.includes('小写字母开头')) && sessionNameProblem('seat-x', [])?.includes('留给席位') && sessionNameProblem('Agent-1', ['agent-1'])?.includes('已经有会话在用了'));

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

// #452 按台授权（工具@台）人类可读展示与失效台标记
ok('parseGrantToken 与服务端 parseGrant 同口径：只认正整数台号',
  JSON.stringify(parseGrantToken('app_sync@12')) === JSON.stringify({ tool: 'app_sync', wid: 12 })
  && JSON.stringify(parseGrantToken('workbench_list')) === JSON.stringify({ tool: 'workbench_list', wid: null })
  && ['app_sync@0', 'app_sync@01', 'app_sync@-1', 'app_sync@slug', 'app_sync@10000000000'].every((t) => {
    const p = parseGrantToken(t);
    return p.wid === null && p.tool === t;
  }));

const serverViewSample = [
  { token: 'workbench_list', tool: 'workbench_list', wid: null, workbench_name: null, status: 'ok' },
  { token: 'app_sync@12', tool: 'app_sync', wid: 12, workbench_name: '台甲', status: 'ok' },
  { token: 'workbench_vars_get@99', tool: 'workbench_vars_get', wid: 99, workbench_name: null, status: 'deleted' },
];
const resolvedFromServer = resolveGrantViewItems(
  ['workbench_list', 'app_sync@12', 'workbench_vars_get@99'],
  serverViewSample,
  [{ id: 12, name: '旧前端名' }],
);
ok('resolveGrantViewItems 优先使用服务端 grants_view / tools_view（不被前端缓存名覆盖）',
  resolvedFromServer[1]?.workbench_name === '台甲' && resolvedFromServer[2]?.status === 'deleted',
  JSON.stringify(resolvedFromServer));

const resolvedFallback = resolveGrantViewItems(
  ['workbench_list', 'app_sync@12', 'workbench_vars_get@99'],
  undefined,
  [{ id: 12, name: '前端台甲' }],
);
ok('resolveGrantViewItems 缺失服务端视图时回退到前端台清单并标记失效台',
  JSON.stringify(resolvedFallback) === JSON.stringify([
    { token: 'workbench_list', tool: 'workbench_list', wid: null, workbench_name: null, status: 'ok' },
    { token: 'app_sync@12', tool: 'app_sync', wid: 12, workbench_name: '前端台甲', status: 'ok' },
    { token: 'workbench_vars_get@99', tool: 'workbench_vars_get', wid: 99, workbench_name: null, status: 'deleted' },
  ]),
  JSON.stringify(resolvedFallback));

ok('formatGrantViewLabel：全局保持工具名、按台显示 工具 @ 台名（#id）、空名回退、失效台显式标记',
  formatGrantViewLabel({ token: 'workbench_list', tool: 'workbench_list', wid: null, workbench_name: null, status: 'ok' }) === 'workbench_list'
  && formatGrantViewLabel({ token: 'app_sync@12', tool: 'app_sync', wid: 12, workbench_name: '台甲', status: 'ok' }) === 'app_sync @ 台甲（#12）'
  && formatGrantViewLabel({ token: 'app_sync@12', tool: 'app_sync', wid: 12, workbench_name: '', status: 'ok' }) === 'app_sync @ 台 #12'
  && formatGrantViewLabel({ token: 'workbench_vars_get@99', tool: 'workbench_vars_get', wid: 99, workbench_name: null, status: 'deleted' }) === 'workbench_vars_get @ 台 #99（已删除或未登记）');

ok('formatGrantViewTooltip：全局返回 undefined，按台和失效台携带原授权项与说明',
  formatGrantViewTooltip({ token: 'workbench_list', tool: 'workbench_list', wid: null, workbench_name: null, status: 'ok' }) === undefined
  && String(formatGrantViewTooltip({ token: 'app_sync@12', tool: 'app_sync', wid: 12, workbench_name: '台甲', status: 'ok' })).includes('app_sync@12')
  && String(formatGrantViewTooltip({ token: 'app_sync@12', tool: 'app_sync', wid: 12, workbench_name: '台甲', status: 'ok' })).includes('台甲')
  && String(formatGrantViewTooltip({ token: 'workbench_vars_get@99', tool: 'workbench_vars_get', wid: 99, workbench_name: null, status: 'deleted' })).includes('已删除或未登记'));

const sumEmpty = summarizeSessionGrants([]);
const sumGlobal = summarizeSessionGrants(['workbench_list', 'workbench_summary']);
const sumMixed = summarizeSessionGrants(['workbench_list', 'app_sync@12', 'workbench_vars_get@99'], serverViewSample);
ok('summarizeSessionGrants：空=默认拒绝，全全局=N 个，含按台=N 个（其中按台 M 个）且准确计入失效台数',
  sumEmpty.label === '默认拒绝' && sumEmpty.total === 0 && sumEmpty.scoped === 0 && sumEmpty.deleted === 0
  && sumGlobal.label === '2 个' && sumGlobal.total === 2 && sumGlobal.scoped === 0 && sumGlobal.deleted === 0
  && sumMixed.label === '3 个（其中按台 2 个）' && sumMixed.total === 3 && sumMixed.scoped === 2 && sumMixed.deleted === 1,
  JSON.stringify({ sumEmpty, sumGlobal, sumMixed }));

ok('formatUnavailableGrantLabel：失效按台项标明已删除及保存时剔除，普通不可用工具保持原措辞',
  formatUnavailableGrantLabel('workbench_vars_get@99', serverViewSample) === 'workbench_vars_get @ 台 #99（已删除或未登记），保存时将剔除'
  && formatUnavailableGrantLabel('up__x', serverViewSample) === 'up__x（当前不可用）');

// 服务端记「没授权」用的英文短语有哪些，从源码里现数：新加一种而页面没有对应的话，这里就红
const server = new URL('../server/src/', import.meta.url);
const phrases = [...new Set(readdirSync(server, { recursive: true }).filter((f) => f.endsWith('.ts')).flatMap((f) => readFileSync(new URL(f, server), 'utf8').match(/'not granted(?:: [^']*)?'/g) ?? []))].map((x) => x.slice(1, -1));
ok(`调用记录的错误：服务端的 ${phrases.length} 种「没授权」都写成人话，其余的照原样`,
  phrases.length >= 7 && phrases.every((x) => !/[a-z]/i.test(callErrorText(x))) && new Set(phrases.map(callErrorText)).size === phrases.length
  && callErrorText('没有数据集 x') === '没有数据集 x' && callErrorText('') === '' && callErrorText('constructor') === 'constructor',
  JSON.stringify(phrases.map((x) => [x, callErrorText(x)])));

// 页签和找调用的条件都写在网址里
const Q = (s) => new URLSearchParams(s);
ok('网址里写着哪个页签就开哪个；认不出的开「会话」；从「等你拍板」带着申请编号来的直接到「权限申请」',
  JSON.stringify(['', 'tab=calls', 'tab=upstreams', 'tab=bench-requests', 'tab=toString', 'access_request=3', 'tab=calls&access_request=3'].map((s) => gatewayTab(Q(s)))) === JSON.stringify(['sessions', 'calls', 'upstreams', 'bench-requests', 'sessions', 'requests', 'calls']));
const ALL = { session: 'a b&c', tool: 'x@1', error: 'not granted: x ', failed: true, until: '2026-12-24T02:00:00.000Z' };
ok('找调用的条件：写进网址再读回来一个不差；发给接口的也是这几个', JSON.stringify(callQuery(Q(callLogHref(ALL).split('?')[1]))) === JSON.stringify(ALL)
  && JSON.stringify([...Q(callsUrl(ALL).split('?')[1])]) === JSON.stringify([['limit', '50'], ['session', 'a b&c'], ['tool', 'x@1'], ['failed', '1'], ['error', 'not granted: x '], ['until', '2026-12-24T02:00:00.000Z']]), callsUrl(ALL));
ok('没给的条件不写；时刻写坏了当没写；带时区的换成同一种写法', callLogHref({}) === '/mcp-gateways?tab=calls' && callsUrl(callQuery(Q('until=garbage&failed=yes&session=%20'))) === '/api/mcp/calls?limit=50'
  && callQuery(Q('until=2026-12-24T10%3A00%3A00%2B08%3A00')).until === '2026-12-24T02:00:00.000Z');
ok('从哪来：走哪条路、哪个程序、哪个地址；自报的名字优先，没报才看 User-Agent 的头一段，浏览器就写「浏览器」，都没有就不写', JSON.stringify([
  callFrom({ channel: 'rest', client_info: '', client_addr: '198.51.100.7', transport_id: 'ua:node|http/1.1' }), callFrom({ channel: 'mcp', client_info: '{"name":"wm-cli","version":"1.2"}', transport_id: 'ua:node|http/1.1' }),
  callFrom({ channel: 'mcp-invoke', client_info: '不是 JSON', transport_id: 'sid:abc' }), callFrom({}), callFrom({ client_info: 'null' }), callFrom({ client_info: '{"name":7}' }),
  callFrom({ channel: 'rest', transport_id: 'ua:Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36|http/1.1' }), callFrom({ channel: 'rest', transport_id: 'ua:Python-urllib/3.9 (合成)|x' }),
]) === JSON.stringify(['REST · node · 198.51.100.7', 'MCP · wm-cli 1.2', 'MCP 调用', 'MCP', 'MCP', 'MCP', 'REST · 浏览器', 'REST · Python-urllib/3.9']));

console.log(`\nmcp-gateways-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
