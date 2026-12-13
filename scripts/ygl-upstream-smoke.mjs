#!/usr/bin/env node
/** #474 ygl-trees 作为 MCP 上游（stdio）冒烟：用假的 ygl-trees 入口（经 PNPM_HOME 解析），起真实市场实例（网关开）。
 *  覆盖：配置校验（绝对路径/不存在/不能用服务端自己的 YGL_HOME/不能写命令）、tools/list 聚合与类别、tools/call 转发、
 *  子进程环境不含市场口令且 YGL_VERIFY_ALLOW_CMD 显式为空、按会话授权（只读会话调不了 write）、超时后杀进程并在下次调用时重启、改配置后换工作区。 */
import { spawn } from './owned-script-fixture.mjs';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
async function reservePort() { const s = createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }

const tmp = resolve('tmp/ygl-upstream-' + Date.now().toString(36));
const data = join(tmp, 'data'), pnpm = join(tmp, 'pnpm'), teamA = join(tmp, 'team-a'), teamB = join(tmp, 'team-b'), teamC = join(tmp, 'team-c'), ownHome = join(tmp, 'own-home');
const spawnLog = join(tmp, 'spawns.log');
for (const d of [data, teamA, teamB, teamC, ownHome, join(pnpm, 'node_modules', 'ygl-trees', 'dist', 'bundle')]) mkdirSync(d, { recursive: true });
const spawnCount = () => (existsSync(spawnLog) ? readFileSync(spawnLog, 'utf8').trim().split('\n').filter(Boolean).length : 0);
// 假 ygl-trees：按行读 JSON-RPC，回 initialize / tools/list / tools/call，并仅记录 mcp 子进程启动次数
writeFileSync(join(pnpm, 'node_modules', 'ygl-trees', 'dist', 'bundle', 'bin.cjs'), `
const fs = require('fs');
if (process.argv.includes('mcp')) fs.appendFileSync(${JSON.stringify(spawnLog)}, process.pid + '\\n');
const rl = require('readline').createInterface({ input: process.stdin });
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === 'initialize') return out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake-ygl', version: '0' } } });
  // trees 的分发元数据照 ygl-trees 的 _meta["ygl-trees/dispatch"] 写；工作区 team-b 故意不带，验证市场不认就不暴露
  const treesMeta = process.env.YGL_HOME === ${JSON.stringify(teamB)} ? undefined : { 'ygl-trees/dispatch': { contract: 'ygl-trees/1', domain_key: 'domain', action_key: 'action', params_key: 'params', unknown: 'deny', help_access: 'read', routes: [
    { domain: 'kb', action: 'list', access: 'read', legacy_tool: 'read' },
    { domain: 'kb', action: 'search', access: 'write', legacy_tool: 'read' },
    { domain: 'kb', action: 'show', access: 'read', legacy_tool: 'read' },
    { domain: 'library', action: 'list', access: 'read', legacy_tool: 'read' },
    { domain: 'skill', action: 'list', access: 'read', legacy_tool: 'read' },
    { domain: 'kb', action: 'add', access: 'write', legacy_tool: 'write' },
    { domain: 'verify', action: 'report', access: 'read', legacy_tool: 'verify' },
    { domain: 'doctor', action: 'check', access: 'read', legacy_tool: 'doctor' },
    { domain: 'doctor', action: 'fix', access: 'write', legacy_tool: 'doctor' },
  ] } };
  // 工作区 team-c 的假入口取目录必失败（调用照常），验证取目录失败时市场丢掉旧分发表
  if (m.method === 'tools/list' && process.env.YGL_HOME === ${JSON.stringify(teamC)}) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'list broken' } });
  if (m.method === 'tools/list') return out({ jsonrpc: '2.0', id: m.id, result: { tools: ['read', 'write', 'verify', 'doctor', 'trees'].map((name) => ({ name, description: name + ' tool', inputSchema: { type: 'object', properties: { domain: { type: 'string' }, action: { type: 'string' }, scope: { type: 'string' } } }, ...(name === 'trees' && treesMeta ? { _meta: treesMeta } : {}) })) } });
  if (m.method === 'tools/call') {
    const a = m.params.arguments || {};
    if (a.sleep) return setTimeout(() => out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'late' }] } }), a.sleep);
    const info = { fake: true, tool: m.params.name, pid: process.pid, home: process.env.YGL_HOME, cwd: process.cwd(), HOME: process.env.HOME,
      domain: a.domain ?? null, action: a.action ?? null, scope: a.scope ?? null,
      paramsScope: a.params && typeof a.params === 'object' ? (a.params.scope ?? null) : null,
      ...(a.big || a.params?.big ? { padding: 'x'.repeat(70_000) } : {}),
      verifyAllowCmdSet: Object.prototype.hasOwnProperty.call(process.env, 'YGL_VERIFY_ALLOW_CMD'), verifyAllowCmd: process.env.YGL_VERIFY_ALLOW_CMD,
      // #474：项目固定方式——上游配了 ygl_project 就必须落到子进程的 YGL_PROJECT；没配就不该有这个变量
      projectSet: Object.prototype.hasOwnProperty.call(process.env, 'YGL_PROJECT'), project: process.env.YGL_PROJECT ?? null,
      leaked: Object.keys(process.env).filter((k) => /ADMIN|TOKEN|KEY|SECRET|PASSWORD|REDIS|ODOO|MCP_|WM_/i.test(k)) };
    return out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(info) }] } });
  }
  out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } });
});
`);

const PORT = await reservePort(), BASE = `http://127.0.0.1:${PORT}`, AT = { 'X-Admin-Token': 'ygl-admin-tok' };
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], {
  cwd: 'server', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: data, ADMIN_TOKEN: 'ygl-admin-tok', MCP_GATEWAY: 'on', PNPM_HOME: pnpm, YGL_HOME: ownHome, AI_GATEWAY_API_KEY: 'should-not-leak' },
});
async function waitReady(ms = 30000) { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(BASE + '/api/health'); if (r.status < 500) return true; } catch { /* 未起 */ } await new Promise((r) => setTimeout(r, 250)); } return false; }
async function call(method, path, body, headers = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, body: j };
}
async function rpc(token, method, params) {
  const r = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return r.json();
}
const text = (j) => { try { return JSON.parse(j?.result?.content?.[0]?.text ?? 'null'); } catch { return j?.result?.content?.[0]?.text ?? null; } };

try {
  ok('市场实例就绪', await waitReady());
  const put = (upstreams) => call('PUT', '/api/mcp/upstreams', { upstreams }, AT);
  let r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: 'relative/dir' }]);
  ok('Y1 ygl_home 必须是绝对路径', r.status === 400, JSON.stringify(r.body));
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: join(tmp, 'missing') }]);
  ok('Y1 ygl_home 不存在被拒', r.status === 400);
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: ownHome }]);
  ok('Y1 不能用服务端自己的 YGL_HOME', r.status === 400 && String(r.body?.error ?? '').includes('YGL_HOME'), JSON.stringify(r.body));
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, command: '/bin/sh' }]);
  ok('Y1 ygl-trees 上游不能写命令', r.status === 400);
  r = await put([{ prefix: 'ygla', kind: 'shell', ygl_home: teamA }]);
  ok('Y1 未知 kind 被拒', r.status === 400);
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA }, { prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamB }]);
  ok('Y1 前缀重复被拒', r.status === 400);
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, allowed_tools: [] }]);
  ok('Y1 allowed_tools 空数组被拒', r.status === 400, JSON.stringify(r.body));
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, allowed_tools: ['read', 'exec'] }]);
  ok('Y1 allowed_tools 非法工具名被拒', r.status === 400, JSON.stringify(r.body));
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: 'yes' }]);
  ok('Y1 enabled 非布尔被拒', r.status === 400, JSON.stringify(r.body));

  // Y8：#474 默认关闭 + 默认只读（不写 enabled / allowed_tools → enabled=false, allowed_tools=['read']，不启子进程）
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, toolCallTimeoutMs: 1500 }]);
  ok('Y8 省略 enabled 与 allowed_tools 时默认关闭且只读',
    r.status === 200
    && r.body?.upstreams?.[0]?.kind === 'ygl-trees'
    && r.body?.upstreams?.[0]?.enabled === false
    && JSON.stringify(r.body?.upstreams?.[0]?.allowed_tools) === JSON.stringify(['read']),
    JSON.stringify(r.body));
  r = await call('GET', '/api/mcp/upstreams', null, AT);
  ok('Y8 停用上游在管理端列表可见且不探测（reachable=null, tools=0）',
    r.status === 200 && r.body?.length === 1 && r.body[0].enabled === false && r.body[0].reachable === null && r.body[0].tools === 0
    && JSON.stringify(r.body[0].allowed_tools) === JSON.stringify(['read']),
    JSON.stringify(r.body));
  r = await call('GET', '/api/mcp/tools', null, AT);
  ok('Y8 停用上游不暴露工具且零子进程启动',
    r.status === 200 && !(r.body ?? []).some((t) => String(t.name).startsWith('ygla__')) && spawnCount() === 0,
    `spawns=${spawnCount()}`);

  // Y9：显式 enabled=true 但省略 allowed_tools → 仅聚合只读工具 ygla__read（scopable=true）
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, toolCallTimeoutMs: 1500 }]);
  ok('Y9 显式开启但省略 allowed_tools 时只暴露 read',
    r.status === 200 && r.body?.upstreams?.[0]?.enabled === true && JSON.stringify(r.body?.upstreams?.[0]?.allowed_tools) === JSON.stringify(['read']),
    JSON.stringify(r.body));
  r = await call('GET', '/api/mcp/tools', null, AT);
  const yglToolsDefault = (r.body ?? []).filter((t) => String(t.name).startsWith('ygla__'));
  ok('Y9 工具目录仅有 ygla__read 且标记 scopable=true / category=read',
    yglToolsDefault.length === 1 && yglToolsDefault[0].name === 'ygla__read' && yglToolsDefault[0].category === 'read' && yglToolsDefault[0].scopable === true,
    JSON.stringify(yglToolsDefault));

  const mkSess = async (name, grants) => {
    const s = await call('POST', '/api/mcp/sessions', { name }, AT);
    const g = await call('PUT', `/api/mcp/sessions/${s.body.id}/grants`, { grants }, AT);
    return { id: s.body.id, token: s.body.token, grantRes: g };
  };
  const tryWriteGrant = await mkSess('try-write', ['ygla__write']);
  ok('Y9 默认只读下授 ygla__write 被拒 400', tryWriteGrant.grantRes.status === 400, JSON.stringify(tryWriteGrant.grantRes.body));

  // Y10：#474 按台授权 ygla__read@<wid>（只允许 scope='bench:<wid>'，拒绝跨台/缺 scope/非规范 scope）
  const wb1Res = await call('POST', '/api/workbenches', { name: 'ygl-bench-a', url: 'http://127.0.0.1:19801', type: 'web', description: '用途·ygl 上游台 A' }, AT);
  const wb2Res = await call('POST', '/api/workbenches', { name: 'ygl-bench-b', url: 'http://127.0.0.1:19802', type: 'web', description: '用途·ygl 上游台 B' }, AT);
  const wb1 = wb1Res.body?.id, wb2 = wb2Res.body?.id;
  ok('Y10 建两张测试工作台', Number.isInteger(wb1) && Number.isInteger(wb2), JSON.stringify([wb1Res.body, wb2Res.body]));
  const scopedReader = await mkSess('bench-reader', [`ygla__read@${wb1}`]);
  ok('Y10 授 ygla__read@<wb1> 成功 200', scopedReader.grantRes.status === 200 && scopedReader.grantRes.body?.grants?.includes(`ygla__read@${wb1}`), JSON.stringify(scopedReader.grantRes.body));
  let j = await rpc(scopedReader.token, 'tools/call', { name: 'access_info', arguments: {} });
  const yglEntry = (text(j)?.catalog ?? []).find((t) => t.name === 'ygla__read');
  ok('Y10 access_info 展示 ygla__read 的 scopable 与 granted_workbenches',
    yglEntry?.scopable === true && yglEntry?.granted === true && JSON.stringify(yglEntry?.granted_workbenches) === JSON.stringify([wb1]),
    JSON.stringify(yglEntry));
  for (const [domain, action] of [['kb', 'search'], ['kb', 'list'], ['skill', 'list'], ['library', 'list']]) {
    j = await rpc(scopedReader.token, 'tools/call', { name: 'ygla__read', arguments: { domain, action, scope: `bench:${wb1}` } });
    ok(`Y10 本台 scope=bench:<wb1> 放行 ${domain}/${action}`, text(j)?.tool === 'read' && text(j)?.domain === domain && text(j)?.action === action && text(j)?.scope === `bench:${wb1}`, JSON.stringify(j).slice(0, 200));
  }
  for (const [label, badArgs] of [
    ['跨台', { domain: 'kb', action: 'search', scope: `bench:${wb2}` }],
    ['缺 scope', { domain: 'kb', action: 'search' }],
    ['非 bench 前缀', { domain: 'kb', action: 'search', scope: `dept:${wb1}` }],
    ['前导空格', { domain: 'kb', action: 'search', scope: ` bench:${wb1}` }],
    ['前导零', { domain: 'kb', action: 'search', scope: `bench:0${wb1}` }],
    ['未按 scope 过滤：kb/show', { domain: 'kb', action: 'show', id: 'other-note', scope: `bench:${wb1}` }],
    ['未按 scope 过滤：library/show', { domain: 'library', action: 'show', kind: 'note', id: 'other-note', scope: `bench:${wb1}` }],
    ['未按 scope 过滤：db/timeline', { domain: 'db', action: 'timeline', scope: `bench:${wb1}` }],
    ['未按 scope 过滤：research/claim-list', { domain: 'research', action: 'claim-list', scope: `bench:${wb1}` }],
    ['未按 scope 过滤：skill/show', { domain: 'skill', action: 'show', name: 's1', scope: `bench:${wb1}` }],
    ['未按 scope 过滤：tree/list', { domain: 'tree', action: 'list', scope: `bench:${wb1}` }],
    ['缺 domain/action', { scope: `bench:${wb1}` }],
  ]) {
    j = await rpc(scopedReader.token, 'tools/call', { name: 'ygla__read', arguments: badArgs });
    ok(`Y10 ${label} 被拒（-32601）`, j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  }
  // M7 覆盖：用全局授权 ygla__read（停用上游后 mcpToolScope 仍为 'all'）和按台授权 ygla__read@<wb1> 各产出 >64KB 大结果引用，验证启用时可读、Y11 停用后均被拒
  const globalBigReader = await mkSess('global-big-reader', ['ygla__read']);
  j = await rpc(globalBigReader.token, 'tools/call', { name: 'ygla__read', arguments: { domain: 'kb', action: 'search', big: true } });
  const globalBigRef = text(j)?.result_ref;
  ok('Y10 全局 ygla__read 大结果落为 result_ref', typeof globalBigRef?.id === 'string' && globalBigRef.id.length > 0, JSON.stringify(j).slice(0, 220));
  j = await rpc(globalBigReader.token, 'tools/call', { name: 'result_read', arguments: { id: globalBigRef?.id, offset: 0, length: 128 } });
  ok('Y10 启用期间全局 ygla__read result_read 可读取引用', typeof text(j)?.text === 'string' && text(j).text.length > 0, JSON.stringify(j).slice(0, 200));
  j = await rpc(scopedReader.token, 'tools/call', { name: 'ygla__read', arguments: { domain: 'kb', action: 'search', scope: `bench:${wb1}`, big: true } });
  const bigRef = text(j)?.result_ref;
  ok('Y10 按台 ygla__read@<wb1> 大结果落为 result_ref', typeof bigRef?.id === 'string' && bigRef.id.length > 0, JSON.stringify(j).slice(0, 220));
  j = await rpc(scopedReader.token, 'tools/call', { name: 'result_read', arguments: { id: bigRef?.id, offset: 0, length: 128 } });
  ok('Y10 启用期间 result_read 可读取 ygla__read@<wb1> 引用', typeof text(j)?.text === 'string' && text(j).text.length > 0, JSON.stringify(j).slice(0, 200));
  j = await rpc(scopedReader.token, 'tools/call', { name: 'access_request', arguments: { tools: [`ygla__read@${wb2}`], reason: '申请第二张台只读知识库' } });
  ok('Y10 access_request 申请 ygla__read@<wb2> 成功', text(j)?.ok === true && text(j)?.request?.tools?.includes(`ygla__read@${wb2}`), JSON.stringify(text(j)));

  // Y11：停用 ygl-trees 上游后，已持有的 ygla__read@<wb1> 保留在 kept_unavailable，调用与既有结果取回均被拒且不再启子进程
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: false, allowed_tools: ['read'], toolCallTimeoutMs: 1500 }]);
  ok('Y11 停用上游 200', r.status === 200 && r.body?.upstreams?.[0]?.enabled === false, JSON.stringify(r.body));
  const spawnsBeforeDisabled = spawnCount();
  r = await call('PUT', `/api/mcp/sessions/${scopedReader.id}/grants`, { grants: [`ygla__read@${wb1}`, 'workbench_list'] }, AT);
  ok('Y11 停用期间重存 grants 保留 ygla__read@<wb1> 于 kept_unavailable',
    r.status === 200 && r.body?.kept_unavailable?.includes(`ygla__read@${wb1}`) && (r.body?.dropped ?? []).length === 0,
    JSON.stringify(r.body));
  j = await rpc(scopedReader.token, 'tools/call', { name: 'ygla__read', arguments: { domain: 'kb', action: 'search', scope: `bench:${wb1}` } });
  ok('Y11 停用期间调用 ygla__read 被拒（-32601）且不启子进程',
    j.error?.code === -32601 && spawnCount() === spawnsBeforeDisabled,
    `code=${j.error?.code} spawns=${spawnCount()}/${spawnsBeforeDisabled}`);
  // 击杀 M7：上游停用后，即便会话仍持有全局 ygla__read 或按台 ygla__read@<wb1> 授权，mcpResultAccess 也必须拒绝取回既有大结果
  j = await rpc(globalBigReader.token, 'tools/call', { name: 'result_read', arguments: { id: globalBigRef?.id, offset: 0, length: 128 } });
  ok('Y11 停用上游后全局 ygla__read MCP result_read 取回被拒（击杀 M7）',
    j.result?.isError === true || !!j.error,
    JSON.stringify(j).slice(0, 200));
  const globalRestDenied = await fetch(`${BASE}/api/mcp-rest/results/${globalBigRef?.id}`, { headers: { Authorization: `Bearer ${globalBigReader.token}` } });
  ok('Y11 停用上游后全局 ygla__read REST 取回被拒 403（击杀 M7）', globalRestDenied.status === 403, `status=${globalRestDenied.status}`);
  j = await rpc(scopedReader.token, 'tools/call', { name: 'result_read', arguments: { id: bigRef?.id, offset: 0, length: 128 } });
  ok('Y11 停用上游后按台 ygla__read@<wb1> MCP result_read 取回被拒',
    j.result?.isError === true || !!j.error,
    JSON.stringify(j).slice(0, 200));
  const restDenied = await fetch(`${BASE}/api/mcp-rest/results/${bigRef?.id}`, { headers: { Authorization: `Bearer ${scopedReader.token}` } });
  ok('Y11 停用上游后按台 ygla__read@<wb1> REST 取回被拒 403', restDenied.status === 403, `status=${restDenied.status}`);

  // 显式开启全部 4 工具，覆盖原有 Y2-Y7 + 白名单收窄后旧授权 fail-closed + write 不支持 @台
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['read', 'write', 'verify', 'doctor'], toolCallTimeoutMs: 1500 }]);
  ok('Y1 显式开启全工具配置 200', r.status === 200 && r.body?.upstreams?.[0]?.kind === 'ygl-trees' && r.body?.upstreams?.[0]?.enabled === true, JSON.stringify(r.body));

  const reader = (await mkSess('team-reader', ['ygla__read'])).token;
  const memberSess = await mkSess('team-member', ['ygla__read', 'ygla__write', 'ygla__verify', 'ygla__doctor']);
  const member = memberSess.token;
  const writeScopedAttempt = await call('PUT', `/api/mcp/sessions/${scopedReader.id}/grants`, { grants: [`ygla__write@${wb1}`] }, AT);
  ok('Y10 ygla__write 不支持按台授权（400）', writeScopedAttempt.status === 400, JSON.stringify(writeScopedAttempt.body));

  j = await rpc(member, 'tools/list');
  const names = (j.result?.tools ?? []).map((t) => t.name);
  ok('Y2 聚合出 4 个 ygl 工具', ['read', 'write', 'verify', 'doctor'].every((n) => names.includes('ygla__' + n)), JSON.stringify(names));
  j = await rpc(member, 'tools/call', { name: 'access_info', arguments: {} });
  const cat = Object.fromEntries((text(j)?.catalog ?? []).map((t) => [t.name, t.category]));
  ok('Y2 read 归为 read，其余按 write', cat.ygla__read === 'read' && cat.ygla__write === 'write' && cat.ygla__verify === 'write', JSON.stringify(cat));

  j = await rpc(member, 'tools/call', { name: 'ygla__read', arguments: { domain: 'agent', action: 'brief' } });
  const info = text(j);
  ok('Y3 调用转发到假 ygl-trees', info?.fake === true && info.tool === 'read', JSON.stringify(j).slice(0, 200));
  ok('Y3 工作区与 cwd 是配置的目录', info?.home === teamA && resolve(info.cwd) === resolve(teamA), JSON.stringify(info));
  ok('Y3 HOME 指向工作区，不读宿主用户目录', info?.HOME === teamA);
  ok('Y4 YGL_VERIFY_ALLOW_CMD 显式为空（command 型检查一律 ERROR）', info?.verifyAllowCmdSet === true && info.verifyAllowCmd === '', JSON.stringify(info));
  ok('Y4 子进程环境里没有市场的口令、令牌、网关密钥', Array.isArray(info?.leaked) && info.leaked.length === 0, JSON.stringify(info?.leaked));

  // #474 遗留口径：同一前缀的子进程共用一个 YGL_SESSION，项目必须由上游配置钉住，不能靠进程内的「当前项目」
  let badProject = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, ygl_project: '   ' }]);
  ok('Y10 ygl_project 不能是空白', badProject.status === 400 && String(badProject.body?.error ?? '').includes('ygl_project'), JSON.stringify(badProject.body));
  badProject = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, ygl_project: 'x'.repeat(101) }]);
  ok('Y10 ygl_project 最多 100 字', badProject.status === 400 && String(badProject.body?.error ?? '').includes('100'), JSON.stringify(badProject.body));
  badProject = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, ygl_project: 'a\u0001b' }]);
  ok('Y10 ygl_project 不能含控制字符', badProject.status === 400 && String(badProject.body?.error ?? '').includes('控制字符'), JSON.stringify(badProject.body));
  ok('Y10 只配工作区时子进程没有 YGL_PROJECT（保持原样：按工作区当前项目）', info?.projectSet === false, JSON.stringify({ projectSet: info?.projectSet, project: info?.project }));
  let pinned = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['read', 'write', 'verify', 'doctor'], toolCallTimeoutMs: 1500, ygl_project: 'team-SuperAgent--生产服务组' }]);
  ok('Y10 配了 ygl_project 能保存', pinned.status === 200, JSON.stringify(pinned.body).slice(0, 200));
  const listed = await call('GET', '/api/mcp/upstreams', undefined, AT);
  const yglaRow = (listed.body?.upstreams ?? listed.body ?? []).find?.((u) => u?.prefix === 'ygla');
  ok('Y10 列表回显 ygl_project', yglaRow?.ygl_project === 'team-SuperAgent--生产服务组', JSON.stringify(yglaRow ?? listed.body).slice(0, 240));
  j = await rpc(member, 'tools/call', { name: 'ygla__read', arguments: { domain: 'agent', action: 'brief' } });
  const pinnedInfo = text(j);
  ok('Y10 配了 ygl_project 后子进程拿到 YGL_PROJECT（改配置换进程）', pinnedInfo?.projectSet === true && pinnedInfo.project === 'team-SuperAgent--生产服务组', JSON.stringify({ projectSet: pinnedInfo?.projectSet, project: pinnedInfo?.project, pid: pinnedInfo?.pid }));
  j = await rpc(reader, 'tools/call', { name: 'ygla__write', arguments: {} });
  ok('Y5 只读会话调 write 被拒（同不存在）', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  j = await rpc(reader, 'tools/call', { name: 'ygla__read', arguments: { domain: 'kb', action: 'show', id: 'n1' } });
  ok('Y5 全局只读会话仍可调 kb/show 与 db/timeline', text(j)?.tool === 'read' && text(j)?.domain === 'kb' && text(j)?.action === 'show');
  j = await rpc(reader, 'tools/call', { name: 'ygla__read', arguments: { domain: 'db', action: 'timeline' } });
  ok('Y5 全局只读会话可调 db/timeline', text(j)?.tool === 'read' && text(j)?.domain === 'db' && text(j)?.action === 'timeline');

  const pid1 = info.pid;
  j = await rpc(member, 'tools/call', { name: 'ygla__read', arguments: { sleep: 4000 } });
  ok('Y6 超时报错', !!j.error || j.result?.isError === true, JSON.stringify(j).slice(0, 200));
  j = await rpc(member, 'tools/call', { name: 'ygla__read', arguments: {} });
  ok('Y6 超时后下次调用重启子进程并恢复', text(j)?.tool === 'read' && text(j).pid !== pid1, JSON.stringify(text(j)));

  // Y9b：把 allowed_tools 收窄回 ['read'] 后，持有旧 ygla__write 授权的会话也无法调 write（-32601）
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamB, enabled: true }]);
  j = await rpc(member, 'tools/call', { name: 'ygla__read', arguments: {} });
  ok('Y7 改配置后换到新工作区', text(j)?.home === teamB, JSON.stringify(text(j)));
  j = await rpc(member, 'tools/call', { name: 'ygla__write', arguments: {} });
  ok('Y9b 收窄回默认只读后旧授权调 write 被拒（-32601）', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  r = await call('GET', '/api/mcp/upstreams', null, AT);
  ok('Y7 管理端列表带 kind 与可达状态', r.body?.[0]?.kind === 'ygl-trees' && r.body[0].reachable === true && JSON.stringify(r.body[0].allowed_tools) === JSON.stringify(['read']), JSON.stringify(r.body));

  // Y13（#474 trees）：trees 要显式放进 allowed_tools；读写混在一个工具里，市场按 ygl-trees 的分发表只放行 help 和路由到旧 read 的动作，并支持按台授权
  const treesBeforeEnable = await call('PUT', `/api/mcp/sessions/${scopedReader.id}/grants`, { grants: [`ygla__trees@${wb1}`] }, AT);
  ok('Y13 未开启 trees 时不能授 ygla__trees@<wb1>（400）', treesBeforeEnable.status === 400, JSON.stringify(treesBeforeEnable.body));
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['read', 'trees'], toolCallTimeoutMs: 1500 }]);
  ok('Y13 allowed_tools 可写 trees', r.status === 200 && JSON.stringify(r.body?.upstreams?.[0]?.allowed_tools) === JSON.stringify(['read', 'trees']), JSON.stringify(r.body));
  r = await call('GET', '/api/mcp/tools', null, AT);
  const treesTool = (r.body ?? []).find((t) => t.name === 'ygla__trees');
  ok('Y13 trees 进目录、归为 read、支持按台授权', treesTool?.category === 'read' && treesTool?.scopable === true
    && !(r.body ?? []).some((t) => ['ygla__write', 'ygla__verify', 'ygla__doctor'].includes(t.name)), JSON.stringify(treesTool));
  const treesSess = await mkSess('trees-reader', ['ygla__trees']);
  ok('Y13 可授 ygla__trees', treesSess.grantRes.status === 200, JSON.stringify(treesSess.grantRes.body));
  for (const [label, args] of [['help 目录', { action: 'help' }], ['领域 help', { domain: 'kb', action: 'help', params: { action: 'add' } }], ['kb/list', { domain: 'kb', action: 'list', params: {} }], ['kb/search（旧 read 里的计数读）', { domain: 'kb', action: 'search', params: { query: 'x' } }]]) {
    j = await rpc(treesSess.token, 'tools/call', { name: 'ygla__trees', arguments: args });
    ok(`Y13 放行 ${label}，原样转给 trees`, text(j)?.tool === 'trees' && text(j)?.action === args.action, JSON.stringify(j).slice(0, 180));
  }
  for (const [label, args] of [['写动作 kb/add', { domain: 'kb', action: 'add', params: { name: 'n', body: 'b' } }], ['verify/report（旧 verify）', { domain: 'verify', action: 'report', params: { a: 'r1' } }],
    ['doctor/check（旧 doctor）', { domain: 'doctor', action: 'check' }], ['doctor/fix', { domain: 'doctor', action: 'fix' }], ['未知动作', { domain: 'kb', action: 'drop' }],
    ['缺 domain', { action: 'list' }], ['非字符串 action', { domain: 'kb', action: ['list'] }], ['help 的 domain 不是字符串', { domain: 1, action: 'help' }]]) {
    j = await rpc(treesSess.token, 'tools/call', { name: 'ygla__trees', arguments: args });
    ok(`Y13 拒绝 ${label}（-32601）`, j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  }
  j = await rpc(reader, 'tools/call', { name: 'ygla__trees', arguments: { action: 'help' } });
  ok('Y13 只持 ygla__read 的会话调 trees 被拒', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  // 子进程没给认得的分发元数据（team-b 的假入口不带 _meta）：trees 不进目录，持旧授权也调不了
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamB, enabled: true, allowed_tools: ['read', 'trees'], toolCallTimeoutMs: 1500 }]);
  r = await call('GET', '/api/mcp/tools', null, AT);
  ok('Y13 没有分发元数据时不暴露 trees', !(r.body ?? []).some((t) => t.name === 'ygla__trees') && (r.body ?? []).some((t) => t.name === 'ygla__read'), JSON.stringify((r.body ?? []).filter((t) => String(t.name).startsWith('ygla__')).map((t) => t.name)));
  j = await rpc(treesSess.token, 'tools/call', { name: 'ygla__trees', arguments: { action: 'help' } });
  ok('Y13 没有分发元数据时旧 trees 授权调用被拒', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  // Y13b（评审 7471837326）：改配置后不先调工具目录，直接调 trees——不能沿用改配置之前那张分发表
  const treesOn = (home) => put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: home, enabled: true, allowed_tools: ['read', 'trees'], toolCallTimeoutMs: 1500 }]);
  await treesOn(teamA);
  r = await call('GET', '/api/mcp/tools', null, AT);
  ok('Y13b 前置：team-a 上 trees 在目录里', (r.body ?? []).some((t) => t.name === 'ygla__trees'));
  j = await rpc(treesSess.token, 'tools/call', { name: 'ygla__trees', arguments: { action: 'help' } });
  ok('Y13b 前置：team-a 上 trees help 放行', text(j)?.tool === 'trees', JSON.stringify(j).slice(0, 160));
  await treesOn(teamB);
  j = await rpc(treesSess.token, 'tools/call', { name: 'ygla__trees', arguments: { action: 'help' } });
  ok('Y13b 改到没有分发元数据的工作区后直接调 trees：被拒（不沿用旧表）', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  await treesOn(teamA);
  r = await call('GET', '/api/mcp/tools', null, AT);
  await treesOn(teamC);
  j = await rpc(treesSess.token, 'tools/call', { name: 'ygla__trees', arguments: { action: 'help' } });
  ok('Y13b 改配置后重取目录失败时直接调 trees：被拒（丢掉旧表）', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  r = await call('GET', '/api/mcp/upstreams', null, AT);
  ok('Y13b 取目录失败记为不可达', r.body?.[0]?.reachable === false, JSON.stringify(r.body).slice(0, 200));

  // Y13c（#474 trees 按台授权 <prefix>__trees@<wid>）：即使仅配 allowed_tools=['trees']（不含旧 read），也支持按台只读隔离
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['trees'], toolCallTimeoutMs: 1500 }]);
  ok('Y13c 仅配 allowed_tools=[trees] 保存 200', r.status === 200 && JSON.stringify(r.body?.upstreams?.[0]?.allowed_tools) === JSON.stringify(['trees']), JSON.stringify(r.body));
  r = await call('GET', '/api/mcp/tools', null, AT);
  const treesOnlyTools = (r.body ?? []).filter((t) => String(t.name).startsWith('ygla__'));
  ok('Y13c 仅暴露 ygla__trees 且标 scopable=true / category=read',
    treesOnlyTools.length === 1 && treesOnlyTools[0].name === 'ygla__trees' && treesOnlyTools[0].category === 'read' && treesOnlyTools[0].scopable === true,
    JSON.stringify(treesOnlyTools));
  const treesScopedSess = await mkSess('trees-scoped', [`ygla__trees@${wb1}`]);
  ok('Y13c 授 ygla__trees@<wb1> 成功 200', treesScopedSess.grantRes.status === 200, JSON.stringify(treesScopedSess.grantRes.body));
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'access_info', arguments: {} });
  const treesInfoEntry = (text(j)?.catalog ?? []).find((t) => t.name === 'ygla__trees');
  ok('Y13c access_info 展示 ygla__trees 的 scopable 与 granted_workbenches',
    treesInfoEntry?.scopable === true && JSON.stringify(treesInfoEntry?.granted_workbenches) === JSON.stringify([wb1]),
    JSON.stringify(treesInfoEntry));
  // 改配置清缓存后不先调 tools/list 直接调 ygla__trees@<wb1>：自动重取分发表并放行本台
  await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['trees'], toolCallTimeoutMs: 1500 }]);
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'ygla__trees', arguments: { domain: 'kb', action: 'list', params: { scope: `bench:${wb1}` } } });
  ok('Y13c 改配置后不先取目录直接按台调 kb/list 放行', text(j)?.tool === 'trees' && text(j)?.paramsScope === `bench:${wb1}`, JSON.stringify(j).slice(0, 180));
  for (const [domain, action] of [['kb', 'search'], ['kb', 'list'], ['skill', 'list'], ['library', 'list']]) {
    j = await rpc(treesScopedSess.token, 'tools/call', { name: 'ygla__trees', arguments: { domain, action, params: { scope: `bench:${wb1}`, ...(action === 'search' ? { query: 'q' } : {}) } } });
    ok(`Y13c 本台 params.scope=bench:<wb1> 放行 ${domain}/${action}`, text(j)?.tool === 'trees' && text(j)?.domain === domain && text(j)?.action === action && text(j)?.paramsScope === `bench:${wb1}`, JSON.stringify(j).slice(0, 180));
  }
  for (const [label, args] of [
    ['help 目录', { action: 'help' }],
    ['领域 help 带本台 params.scope', { domain: 'kb', action: 'help', params: { scope: `bench:${wb1}` } }],
    ['未按 scope 过滤：kb/show', { domain: 'kb', action: 'show', params: { id: 'n1', scope: `bench:${wb1}` } }],
    ['写动作 kb/add 带本台 params.scope', { domain: 'kb', action: 'add', params: { name: 'n', body: 'b', scope: `bench:${wb1}` } }],
    ['跨台 params.scope', { domain: 'kb', action: 'list', params: { scope: `bench:${wb2}` } }],
    ['顶层 scope 而缺 params.scope', { domain: 'kb', action: 'list', scope: `bench:${wb1}` }],
    ['缺 params', { domain: 'kb', action: 'list' }],
    ['数组 params', { domain: 'kb', action: 'list', params: [`bench:${wb1}`] }],
    ['非 bench 前缀 dept', { domain: 'kb', action: 'list', params: { scope: `dept:${wb1}` } }],
    ['前导零 scope', { domain: 'kb', action: 'list', params: { scope: `bench:0${wb1}` } }],
  ]) {
    j = await rpc(treesScopedSess.token, 'tools/call', { name: 'ygla__trees', arguments: args });
    ok(`Y13c 按台 ygla__trees@<wb1> 拒绝 ${label}（-32601）`, j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  }
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'ygla__trees', arguments: { domain: 'kb', action: 'search', params: { scope: `bench:${wb1}`, big: true } } });
  const treesBigRef = text(j)?.result_ref;
  ok('Y13c 按台 ygla__trees@<wb1> 大结果落为 result_ref', typeof treesBigRef?.id === 'string' && treesBigRef.id.length > 0, JSON.stringify(j).slice(0, 220));
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'result_read', arguments: { id: treesBigRef?.id, offset: 0, length: 128 } });
  ok('Y13c 启用期间 result_read 可读取 ygla__trees@<wb1> 引用', typeof text(j)?.text === 'string' && text(j).text.length > 0, JSON.stringify(j).slice(0, 200));
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'access_request', arguments: { tools: [`ygla__trees@${wb2}`], reason: '申请第二张台 trees 只读' } });
  ok('Y13c access_request 申请 ygla__trees@<wb2> 成功', text(j)?.ok === true && text(j)?.request?.tools?.includes(`ygla__trees@${wb2}`), JSON.stringify(text(j)));
  // 停用上游后：重存 grants 保留 ygla__trees@<wb1> 于 kept_unavailable，调用与既有大结果取回均拒
  r = await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: false, allowed_tools: ['trees'], toolCallTimeoutMs: 1500 }]);
  r = await call('PUT', `/api/mcp/sessions/${treesScopedSess.id}/grants`, { grants: [`ygla__trees@${wb1}`, 'workbench_list'] }, AT);
  ok('Y13c 停用期间重存 grants 保留 ygla__trees@<wb1> 于 kept_unavailable',
    r.status === 200 && r.body?.kept_unavailable?.includes(`ygla__trees@${wb1}`) && (r.body?.dropped ?? []).length === 0,
    JSON.stringify(r.body));
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'ygla__trees', arguments: { domain: 'kb', action: 'list', params: { scope: `bench:${wb1}` } } });
  ok('Y13c 停用期间按台调用 ygla__trees 被拒（-32601）', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'result_read', arguments: { id: treesBigRef?.id, offset: 0, length: 128 } });
  ok('Y13c 停用后按台 ygla__trees@<wb1> MCP result_read 被拒', j.result?.isError === true || !!j.error, JSON.stringify(j).slice(0, 200));
  const treesRestDenied = await fetch(`${BASE}/api/mcp-rest/results/${treesBigRef?.id}`, { headers: { Authorization: `Bearer ${treesScopedSess.token}` } });
  ok('Y13c 停用后按台 ygla__trees@<wb1> REST 取回被拒 403', treesRestDenied.status === 403, `status=${treesRestDenied.status}`);
  // 上游可达但无分发元数据（teamB）：按台调用被拒，且重存 grants 剔除 ygla__trees@<wb1>
  await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamB, enabled: true, allowed_tools: ['trees'], toolCallTimeoutMs: 1500 }]);
  j = await rpc(treesScopedSess.token, 'tools/call', { name: 'ygla__trees', arguments: { domain: 'kb', action: 'list', params: { scope: `bench:${wb1}` } } });
  ok('Y13c 无分发元数据的工作区上按台 ygla__trees@<wb1> 被拒（-32601）', j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
  r = await call('PUT', `/api/mcp/sessions/${treesScopedSess.id}/grants`, { grants: [`ygla__trees@${wb1}`, 'workbench_list'] }, AT);
  ok('Y13c 无分发元数据且上游可达时重存 grants 剔除 ygla__trees@<wb1>',
    r.status === 200 && r.body?.dropped?.includes(`ygla__trees@${wb1}`) && !(r.body?.kept_unavailable ?? []).includes(`ygla__trees@${wb1}`),
    JSON.stringify(r.body));
  // 从 allowed_tools 移出 trees 时也必须剔除已持有的 ygla__trees@<wb1>
  await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['read', 'trees'], toolCallTimeoutMs: 1500 }]);
  await call('PUT', `/api/mcp/sessions/${treesScopedSess.id}/grants`, { grants: [`ygla__trees@${wb1}`, 'workbench_list'] }, AT);
  await put([{ prefix: 'ygla', kind: 'ygl-trees', ygl_home: teamA, enabled: true, allowed_tools: ['read'], toolCallTimeoutMs: 1500 }]);
  r = await call('PUT', `/api/mcp/sessions/${treesScopedSess.id}/grants`, { grants: [`ygla__trees@${wb1}`, 'workbench_list'] }, AT);
  ok('Y13c 移出 allowed_tools 后重存 grants 剔除 ygla__trees@<wb1>',
    r.status === 200 && r.body?.dropped?.includes(`ygla__trees@${wb1}`) && !(r.body?.kept_unavailable ?? []).includes(`ygla__trees@${wb1}`),
    JSON.stringify(r.body));

  // Y12（非阻断收紧）：库里历史未带 allowed_tools 的旧 ygl-trees 行，读侧默认按 ['read'] 兜底（write/verify/doctor/trees 均不暴露且拒调）
  {
    const db = new DatabaseSync(join(data, 'workbench-market.db'));
    try {
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES('mcp_upstreams', ?)").run(
        JSON.stringify([{ prefix: 'yglold', kind: 'ygl-trees', ygl_home: teamA, url: '' }]),
      );
    } finally {
      db.close();
    }
    r = await call('GET', '/api/mcp/upstreams', null, AT);
    ok('Y12 历史缺 allowed_tools 旧行读侧默认只读 [read]',
      r.status === 200 && r.body?.length === 1 && r.body[0].prefix === 'yglold' && JSON.stringify(r.body[0].allowed_tools) === JSON.stringify(['read']),
      JSON.stringify(r.body));
    r = await call('GET', '/api/mcp/tools', null, AT);
    const oldTools = (r.body ?? []).filter((t) => String(t.name).startsWith('yglold__')).map((t) => t.name);
    ok('Y12 历史旧行仅聚合 yglold__read（不暴露 write/verify/doctor/trees）',
      JSON.stringify(oldTools) === JSON.stringify(['yglold__read']),
      JSON.stringify(oldTools));
    const oldSess = await mkSess('old-reader', ['yglold__read']);
    j = await rpc(oldSess.token, 'tools/call', { name: 'yglold__read', arguments: { domain: 'kb', action: 'list' } });
    ok('Y12 历史旧行 yglold__read 可正常调用', text(j)?.tool === 'read', JSON.stringify(j).slice(0, 180));
    for (const blocked of ['yglold__write', 'yglold__trees']) {
      j = await rpc(oldSess.token, 'tools/call', { name: blocked, arguments: {} });
      ok(`Y12 历史旧行 ${blocked} fail-closed 被拒（-32601）`, j.error?.code === -32601, JSON.stringify(j).slice(0, 160));
    }
  }
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 400));
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n===== ygl-trees 上游冒烟 ${pass + fail} 项：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
