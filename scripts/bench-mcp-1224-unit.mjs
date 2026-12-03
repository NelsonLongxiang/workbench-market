#!/usr/bin/env node
/** #1224 台 MCP 授权页三项改进的纯函数与页面接线单测（web/src/bench-mcp-view.ts + web/src/pages/BenchMcp.tsx）。数据都是合成的。 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  actorDisplay, asMcpPage, effectiveGrantsOf, grantAccessKinds, grantSource,
  requestStatusDisplay, splitRequests, statusOf, timeText,
} from '../web/src/bench-mcp-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);

// 1. 申请行状态：收回后标「已收回（时间）」，与留痕一致
const revAt = Date.UTC(2026, 11, 3, 5, 20, 0);
const stRev = requestStatusDisplay({ status: 'revoked', revoked_at: revAt });
ok('已收回带时间：标「已收回（时间）」，颜色中性', stRev.text === `已收回（${timeText(revAt)}）` && stRev.color === 'default', J(stRev));
const stRevNoTime = requestStatusDisplay({ status: 'revoked', revoked_at: null });
ok('已收回无时间：退化为「已收回」', stRevNoTime.text === '已收回' && stRevNoTime.color === 'default', J(stRevNoTime));
ok('其余状态沿用 statusOf（approved / pending / rejected / expired）',
  requestStatusDisplay({ status: 'approved', revoked_at: null }).text === '已批准'
  && requestStatusDisplay({ status: 'pending', revoked_at: null }).text === '待批'
  && statusOf('revoked').text === '已收回');
const sp = splitRequests([
  { id: 1, bench: 's', tools: [], tool_kinds: [], reason: '', status: 'revoked', note: '', created_at: 1, decided_at: 2, revoked_at: revAt, session_id: 1, session: 's1', decided_by: 'user:alpha' },
  { id: 2, bench: 's', tools: [], tool_kinds: [], reason: '', status: 'pending', note: '', created_at: 3, decided_at: null, session_id: 1, session: 's1', decided_by: '' },
  { id: 3, bench: 's', tools: [], tool_kinds: [], reason: '', status: 'approved', note: '', created_at: 4, decided_at: 5, session_id: 1, session: 's1', decided_by: 'user:alpha' },
]);
ok('已收回申请归入办过的申请，不回到待批', J(sp.pending.map((r) => r.id)) === '[2]' && J(sp.done.map((r) => r.id)) === '[3,1]');

// 2. 页顶「当前生效」汇总：取自服务端现行授权集合，按会话列工具与读/写
const effPage = {
  bench: { slug: 'synth', title: '合成台', workbench_id: 1 },
  grants: [
    { session_id: 1, session: 'sess-live', revoked: false, tools: [{ tool: 'dataset_list', category: 'read', granted_by: 'user:alpha', granted_at: 10, request_id: 1 }] },
    { session_id: 2, session: 'sess-gone', revoked: true, tools: [{ tool: 'dataset_append', category: 'write', granted_by: 'user:alpha', granted_at: 11, request_id: 2 }] },
  ],
  effective: [
    { session_id: 1, session: 'sess-live', tools: [
      { tool: 'dataset_list', category: 'read', granted_by: 'user:alpha', granted_at: 10, request_id: 1 },
      { tool: 'report_binding_get', category: 'read', granted_by: 'user:alpha', granted_at: 12, request_id: 3, inherited: true },
      { tool: 'report_generate', category: 'write', granted_by: 'user:alpha', granted_at: 12, request_id: 3 },
    ] },
  ],
  names: { actors: { 'user:alpha': '合成甲' } },
  requests: [], log: [], can: { decide: true },
};
const parsed = asMcpPage(effPage);
ok('asMcpPage 保留 effective 与 names.actors，且兼容缺少它们的旧应答',
  parsed?.effective?.length === 1 && parsed?.names?.actors?.['user:alpha'] === '合成甲'
  && J(asMcpPage({ ...effPage, effective: undefined, names: undefined })?.names) === '{"actors":{}}');
const eff = effectiveGrantsOf(parsed);
ok('effectiveGrantsOf 优先使用服务端 effective，不含已吊销会话', eff.length === 1 && eff[0].session === 'sess-live' && eff[0].tools.length === 3);
const fallbackEff = effectiveGrantsOf({ grants: effPage.grants });
ok('旧应答缺少 effective 时退化为未吊销且有工具的 grants', fallbackEff.length === 1 && fallbackEff[0].session === 'sess-live');
ok('grantAccessKinds 按读/写准确计数（非 read 一律算写）',
  J(grantAccessKinds(eff[0].tools)) === '{"read":2,"write":1}'
  && J(grantAccessKinds([{ category: 'read' }])) === '{"read":1,"write":0}'
  && J(grantAccessKinds([{ category: 'write' }, { category: 'other' }])) === '{"read":0,"write":2}');
ok('grantSource 区分附带只读、直接授予、批准申请',
  grantSource(3, true) === '随 report_generate 附带' && grantSource(null) === '直接授予' && grantSource(3) === '批准申请 #3');

// 3. 主体显示名字、原始主体放悬停
const actors = { 'user:alpha': '合成甲', 'user:unnamed': null };
ok('已登记主体显示名字、原始主体放 raw（供悬停 title）', J(actorDisplay('user:alpha', actors)) === '{"label":"合成甲","raw":"user:alpha"}');
ok('未登记主体去掉前缀不露 user:，原始主体保留在 raw', J(actorDisplay('user:unnamed', actors)) === '{"label":"unnamed","raw":"user:unnamed"}');
ok('系统与管理员来源说人话，原始值留 raw',
  J(actorDisplay('system', actors)) === '{"label":"系统","raw":"system"}'
  && J(actorDisplay('admin-token', actors)) === '{"label":"管理员","raw":"admin-token"}'
  && J(actorDisplay('', actors)) === '{"label":"—","raw":null}');

// 4. 页面源码结构核对：页顶「当前生效」在「待批的申请」之前；主体经 Actor 渲染并挂 title
const pageSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'web/src/pages/BenchMcp.tsx'), 'utf8');
const idxEffective = pageSrc.indexOf('data-testid="bench-mcp-effective"');
const idxPending = pageSrc.indexOf('data-testid="bench-mcp-pending"');
ok('BenchMcp 页顶「当前生效」表排在「待批的申请」之前', idxEffective > 0 && idxPending > idxEffective, `${idxEffective} vs ${idxPending}`);
ok('BenchMcp 使用 Actor 组件渲染「谁定的」「谁」「授予人」并把原始主体放 title 悬停',
  pageSrc.includes('title={title ?? undefined}') && pageSrc.includes('data-testid="bench-mcp-actor"')
  && pageSrc.includes("title: '谁定的'") && pageSrc.includes("title: '谁', dataIndex: 'actor'") && pageSrc.includes('<Actor raw={v} actors={actors} />'));

console.log(`\nbench-mcp-1224-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
