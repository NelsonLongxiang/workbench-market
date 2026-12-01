#!/usr/bin/env node
/** #452 MCP 授权限定到单个台（工具@台）冒烟（独立实例：全新 DATA_DIR + ADMIN_TOKEN + MCP_GATEWAY=on）。
 *  覆盖：grants 收 workbench_vars_get/set@台、台不存在/不支持按台的工具 400；台内可调、台外 MCP 与 REST 都按未授权拒绝并记审计；
 *  全局授权行为不变；access_info 标出限定的台；access_request 申请 工具@台、批准后生效；台删除后旧的 工具@台 在下次保存时剔除。
 *  app_data_submit@台（#452 P1）：只写授予的那个自产台（按 slug 找它的市场卡片）；别的台 MCP 与 REST 都拒、不落库并记审计；
 *  读的授权不推出写；不带 @ 的全局授权不变；slug 写法不对、卡片没了、授予撤了一律拒绝不回落全局；台正在删除照旧 409，不当成功。 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';

const PORT = Number(process.env.GW_PORT) > 0 ? Number(process.env.GW_PORT) : await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = 'tmp/e2e-mcp-grant-scope-' + Date.now().toString(36);
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

async function waitReady(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { /* 未起 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const gh = await startFakeGithub();
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, ADMIN_TOKEN: 'scope-admin-tok', MCP_GATEWAY: 'on', WM_GITHUB_API: gh.api },
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (!(await waitReady(BASE + '/api/health'))) { console.log('  ✗ 实例未就绪（20s 超时）'); child.kill(); process.exit(1); }

const AT = { 'X-Admin-Token': 'scope-admin-tok' };
async function call(method, path, body, headers = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, body: j };
}
async function rpc(method, params, token) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  return call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, h);
}
/** tools/call → { isError, text, payload(JSON 解析后的正文；失败时解析 text 第二行的具名字段) } */
async function tool(token, name, args = {}) {
  const r = await rpc('tools/call', { name, arguments: args }, token);
  const text = r.body?.result?.content?.[0]?.text ?? '';
  let payload = null;
  try { payload = JSON.parse(r.body?.result?.isError ? text.split('\n').slice(1).join('\n') : text); } catch { /* 无结构 */ }
  return { status: r.status, rpcError: r.body?.error ?? null, isError: !!r.body?.result?.isError, text, payload };
}
async function newSession(name, grants = []) {
  const r = await call('POST', '/api/mcp/sessions', { name }, AT);
  if (grants.length) await call('PUT', `/api/mcp/sessions/${r.body.id}/grants`, { grants }, AT);
  return { id: r.body.id, token: r.body.token };
}
const listNames = async (token) => ((await rpc('tools/list', {}, token)).body?.result?.tools ?? []).map((t) => t.name);
const grantsOf = async (id) => ((await call('GET', '/api/mcp/sessions', null, AT)).body ?? []).find((s) => s.id === id)?.grants ?? null;

const wbCreate = async (name) => { const r = await call('POST', '/api/workbenches', { name, url: `http://127.0.0.1:9/${name}/`, type: 'web' }, AT); if (r.status !== 201 && r.status !== 200) throw new Error(`建台失败 ${r.status} ${JSON.stringify(r.body)}`); return r.body.id; };
const rest = (token, name, args) => call('POST', `/api/mcp-rest/tools/${name}`, args, { Authorization: `Bearer ${token}` });
const scopeDenials = async (channel) => ((await call('GET', '/api/mcp/calls?limit=500', null, AT)).body ?? []).filter((c) => c.tool === 'workbench_vars_set' && c.error === 'not granted: workbench scope' && (c.channel ?? 'mcp') === channel).length;

try {
  const A = await wbCreate('scope-a'), B = await wbCreate('scope-b');
  ok('准备：两张台', Number.isInteger(A) && Number.isInteger(B) && A !== B, `${A} ${B}`);

  // ============ 授权格式 ============
  const s = await newSession('agent-scoped');
  let r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`workbench_vars_set@${A}`, `workbench_vars_get@${A}`] }, AT);
  ok('grants 收 工具@台', r.status === 200 && JSON.stringify(r.body?.grants) === JSON.stringify([`workbench_vars_set@${A}`, `workbench_vars_get@${A}`]), JSON.stringify(r.body));
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: ['workbench_vars_set@999999'] }, AT);
  ok('台不存在 400', r.status === 400 && String(r.body?.error).includes('台不存在'), JSON.stringify(r.body));
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`app_files_upload@${A}`] }, AT);
  ok('不支持按台的工具 400', r.status === 400 && String(r.body?.error).includes('暂不支持按台授权'), JSON.stringify(r.body));
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`no_such_tool@${A}`] }, AT);
  ok('未知工具@台 400', r.status === 400 && String(r.body?.error).includes('未知工具名'), JSON.stringify(r.body));
  ok('非法保存不改动原授权', JSON.stringify(await grantsOf(s.id)) === JSON.stringify([`workbench_vars_set@${A}`, `workbench_vars_get@${A}`]));
  const tools = (await call('GET', '/api/mcp/tools', null, AT)).body ?? [];
  ok('/api/mcp/tools 标出可按台授权的工具', tools.filter((t) => t.scopable).map((t) => t.name).sort().join() === 'app_data_list,app_data_submit,app_files_list,workbench_vars_get,workbench_vars_set');

  // ============ 台内可调、台外拒绝（MCP 与 REST） ============
  ok('tools/list 列出限定到台的工具', (await listNames(s.token)).includes('workbench_vars_set'));
  r = await tool(s.token, 'workbench_vars_set', { id: A, key: 'k1', value: 1 });
  ok('MCP 写台 A 成功', !r.rpcError && !r.isError, r.text.slice(0, 160));
  r = await tool(s.token, 'workbench_vars_set', { id: B, key: 'k1', value: 1 });
  ok('MCP 写台 B 按未授权拒绝（-32601，与未知工具同应答）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError));
  r = await tool(s.token, 'workbench_vars_set', { key: 'k1', value: 1 });
  ok('MCP 不带 id 也拒绝', r.rpcError?.code === -32601);
  r = await tool(s.token, `workbench_vars_set@${A}`, { id: B, key: 'k9', value: 9 });
  ok('把授权串 工具@台 当工具名调用：按未授权拒绝（全局判定只认不带 @ 的名字）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  r = await tool(s.token, 'workbench_vars_get', { id: A, key: 'k1' });
  ok('MCP 读台 A 成功', !r.rpcError && !r.isError, r.text.slice(0, 160));
  // 台号写法和工具同一口径（workbenchIdOf：十进制正整数、不带前导零）：数值上等于 A 的别的写法不算台 A，按台外拒绝
  for (const id of [`0x${A.toString(16)}`, `0${A}`, `${A}.0`, ` ${A} `, `${A}e0`]) {
    r = await tool(s.token, 'workbench_vars_get', { id, key: 'k1' });
    ok(`限定到台：台号写成 ${JSON.stringify(id)} 不算台 A，按未授权拒绝（-32601）`, r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  }
  r = await rest(s.token, 'workbench_vars_get', { id: `0x${A.toString(16)}`, key: 'k1' });
  ok('限定到台：REST 台号写成十六进制同样 403', r.status === 403, JSON.stringify(r.body).slice(0, 120));
  r = await rest(s.token, 'workbench_vars_set', { id: A, key: 'k2', value: 2 });
  ok('REST 写台 A 成功', r.status === 200, JSON.stringify(r.body).slice(0, 160));
  r = await rest(s.token, 'workbench_vars_set', { id: B, key: 'k2', value: 2 });
  ok('REST 写台 B 403', r.status === 403, JSON.stringify(r.body).slice(0, 160));
  r = await rest(s.token, 'workbench_vars_set', { id: String(B), key: 'k2', value: 2 });
  ok('REST 写台 B（字符串 id）同样 403', r.status === 403);
  const vb = await call('GET', `/api/workbenches/${B}/vars`, null, AT);
  ok('台 B 没有被写入', vb.status === 200 && !JSON.stringify(vb.body ?? '').includes('"k1"') && !JSON.stringify(vb.body ?? '').includes('"k2"'), JSON.stringify(vb.body).slice(0, 160));
  ok('审计记下台外拒绝（MCP 2 次、REST 2 次）', (await scopeDenials('mcp')) === 2 && (await scopeDenials('rest')) === 2, `${await scopeDenials('mcp')} ${await scopeDenials('rest')}`);

  // ============ access_info / access_request ============
  let info = await tool(s.token, 'access_info');
  const setItem = (info.payload?.catalog ?? []).find((t) => t.name === 'workbench_vars_set');
  ok('access_info 标出限定的台', setItem?.granted === true && JSON.stringify(setItem?.granted_workbenches) === JSON.stringify([A]) && setItem?.scopable === true, JSON.stringify(setItem));
  r = await tool(s.token, 'access_request', { tools: [`app_files_upload@${A}`], reason: '试' });
  ok('申请不支持按台的工具@台拒绝', r.isError && r.text.includes('暂不支持按台申请'), r.text.slice(0, 120));
  r = await tool(s.token, 'access_request', { tools: ['workbench_vars_set@999999'], reason: '试' });
  ok('申请不存在的台拒绝', r.isError && r.text.includes('台不存在'), r.text.slice(0, 120));
  r = await tool(s.token, 'access_request', { tools: [`workbench_vars_set@${A}`], reason: '试' });
  ok('申请已持有的 工具@台 无需申请', r.isError && r.text.includes('无需申请'), r.text.slice(0, 120));
  r = await tool(s.token, 'access_request', { tools: [`workbench_vars_set@${B}`], reason: '要写台 B 的看板变量' });
  ok('申请 工具@台 建 pending', !r.isError && r.payload?.request?.status === 'pending', r.text.slice(0, 160));
  r = await call('POST', `/api/mcp/access-requests/${r.payload.request.id}/approve`, { note: '同意' }, AT);
  ok('批准后并入授权', r.status === 200 && r.body?.grants?.includes(`workbench_vars_set@${B}`) && r.body?.grants?.includes(`workbench_vars_set@${A}`), JSON.stringify(r.body).slice(0, 200));
  r = await tool(s.token, 'workbench_vars_set', { id: B, key: 'k3', value: 3 });
  ok('批准后写台 B 成功', !r.rpcError && !r.isError, r.text.slice(0, 160));
  ok('对照：读变量接口能看到台 B 刚写入的 k3', JSON.stringify((await call('GET', `/api/workbenches/${B}/vars`, null, AT)).body ?? '').includes('"k3"'));

  // ============ 全局授权不变 ============
  const g = await newSession('agent-global', ['workbench_vars_set']);
  r = await tool(g.token, 'workbench_vars_set', { id: B, key: 'g1', value: 1 });
  ok('全局授权：写任意台照旧', !r.rpcError && !r.isError, r.text.slice(0, 160));
  // 全局授权：台号写法不对的由工具自己拒绝（400 的那句），和 REST 路由同一口径
  for (const id of ['0x2', '02', 0, -1, 1.5, '1.5', '']) {
    r = await tool(g.token, 'workbench_vars_set', { id, key: 'g2', value: 1 });
    ok(`全局授权：台号 ${JSON.stringify(id)} 写法不对，工具拒绝`, r.isError && r.text.includes('十进制正整数'), JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  }
  info = await tool(g.token, 'access_info');
  ok('全局授权：access_info 不标限定台', !('granted_workbenches' in ((info.payload?.catalog ?? []).find((t) => t.name === 'workbench_vars_set') ?? {})));
  r = await tool(g.token, 'access_request', { tools: [`workbench_vars_set@${A}`], reason: '试' });
  ok('已有全局授权再申请 工具@台 无需申请', r.isError && r.text.includes('无需申请'), r.text.slice(0, 120));

  // ============ app_data_submit@台（#452 P1）：按 slug 找自产台的市场卡片 ============
  const dbw = () => new DatabaseSync(DATA + '/workbench-market.db', { timeout: 5000 });
  const seedApp = (slug) => { const d = dbw(); try { d.exec('PRAGMA busy_timeout=5000'); d.prepare('INSERT INTO apps (slug, title) VALUES (?, ?)').run(slug, slug); d.prepare("INSERT INTO workbenches (name, url, type) VALUES (?, ?, 'market-app')").run(slug, `/apps/${slug}/`); return d.prepare('SELECT id FROM workbenches WHERE url = ?').get(`/apps/${slug}/`).id; } finally { d.close(); } };
  const rowsOf = (slug) => { const d = dbw(); try { return d.prepare('SELECT COUNT(*) AS n FROM app_data WHERE app_slug = ?').get(slug).n; } finally { d.close(); } };
  const submitDenials = async (channel) => ((await call('GET', '/api/mcp/calls?limit=500', null, AT)).body ?? []).filter((c) => c.tool === 'app_data_submit' && c.error === 'not granted: workbench scope' && (c.channel ?? 'mcp') === channel).length;
  const WA = seedApp('submit-a'), WB = seedApp('submit-b'), WC = seedApp('submit-c');
  const sub = await newSession('agent-submit-a');
  r = await call('PUT', `/api/mcp/sessions/${sub.id}/grants`, { grants: [`app_data_submit@${WA}`] }, AT);
  ok('grants 收 app_data_submit@自产台卡片（此前 400 暂不支持按台授权）', r.status === 200 && JSON.stringify(r.body?.grants) === JSON.stringify([`app_data_submit@${WA}`]), JSON.stringify(r.body));
  ok('tools/list 列出限定到台的 app_data_submit', (await listNames(sub.token)).includes('app_data_submit'));
  r = await tool(sub.token, 'app_data_submit', { slug: 'submit-a', data: { n: 1 } });
  ok('MCP 提交台 A 成功、落库 1 行', !r.rpcError && !r.isError && rowsOf('submit-a') === 1, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await rest(sub.token, 'app_data_submit', { slug: 'submit-a', data: { n: 2 } });
  ok('REST 提交台 A 成功、落库第 2 行', r.status === 200 && rowsOf('submit-a') === 2, JSON.stringify(r.body).slice(0, 160));
  r = await tool(sub.token, 'app_data_submit', { slug: 'submit-b', data: { n: 1 } });
  ok('MCP 提交台 B 按未授权拒绝（-32601）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  r = await rest(sub.token, 'app_data_submit', { slug: 'submit-b', data: { n: 1 } });
  ok('REST 提交台 B 403', r.status === 403, JSON.stringify(r.body).slice(0, 120));
  ok('台 B 没有任何写入', rowsOf('submit-b') === 0);
  ok('审计记下台外提交拒绝（MCP 1 次、REST 1 次）', (await submitDenials('mcp')) === 1 && (await submitDenials('rest')) === 1, `${await submitDenials('mcp')} ${await submitDenials('rest')}`);
  for (const slug of ['SUBMIT-A', ' submit-a', 'submit-a/', 'submit-a/../submit-b', '', undefined]) {
    r = await tool(sub.token, 'app_data_submit', { ...(slug === undefined ? {} : { slug }), data: { n: 9 } });
    ok(`slug 写成 ${JSON.stringify(slug)}：找不到授予的卡片，按未授权拒绝，不回落全局`, r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  }
  ok('写法不对的 slug 一行都没写进 A、B', rowsOf('submit-a') === 2 && rowsOf('submit-b') === 0);
  r = await tool(sub.token, `app_data_submit@${WA}`, { slug: 'submit-b', data: { n: 9 } });
  ok('把授权串 app_data_submit@台 当工具名调用：按未授权拒绝', r.rpcError?.code === -32601 && rowsOf('submit-b') === 0, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  info = await tool(sub.token, 'access_info');
  const subItem = (info.payload?.catalog ?? []).find((t) => t.name === 'app_data_submit');
  ok('access_info 标出 app_data_submit 限定的台', subItem?.granted === true && JSON.stringify(subItem?.granted_workbenches) === JSON.stringify([WA]) && subItem?.scopable === true, JSON.stringify(subItem));

  // 读的授权不推出写；没有授权照旧拒
  const reader = await newSession('agent-read-a', [`app_data_list@${WA}`]);
  r = await tool(reader.token, 'app_data_submit', { slug: 'submit-a', data: { n: 9 } });
  ok('只有 app_data_list@A：不能提交台 A（读不推出写）', r.rpcError?.code === -32601 && rowsOf('submit-a') === 2, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  const bare = await newSession('agent-bare');
  r = await rest(bare.token, 'app_data_submit', { slug: 'submit-a', data: { n: 9 } });
  ok('没有任何授权：REST 提交照旧 403', r.status === 403 && rowsOf('submit-a') === 2, JSON.stringify(r.body).slice(0, 120));

  // 全局授权不变
  const gsub = await newSession('agent-submit-all', ['app_data_submit']);
  r = await tool(gsub.token, 'app_data_submit', { slug: 'submit-b', data: { g: 1 } });
  ok('不带 @ 的全局 app_data_submit：照旧能写任意自产台', !r.rpcError && !r.isError && rowsOf('submit-b') === 1, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // 申请 工具@台、批准后生效
  r = await tool(sub.token, 'access_request', { tools: [`app_data_submit@${WB}`], reason: '要往台 B 交数据' });
  ok('申请 app_data_submit@B 建 pending', !r.isError && r.payload?.request?.status === 'pending', r.text.slice(0, 160));
  r = await call('POST', `/api/mcp/access-requests/${r.payload?.request?.id}/approve`, { note: '同意' }, AT);
  ok('批准后并入授权', r.status === 200 && r.body?.grants?.includes(`app_data_submit@${WB}`) && r.body?.grants?.includes(`app_data_submit@${WA}`), JSON.stringify(r.body).slice(0, 200));
  r = await tool(sub.token, 'app_data_submit', { slug: 'submit-b', data: { n: 2 } });
  ok('批准后提交台 B 成功', !r.rpcError && !r.isError && rowsOf('submit-b') === 2, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // 工具自己的规则照旧：台正在删除时 409，不当成功、不落库
  { const d = dbw(); try { d.prepare("UPDATE apps SET status = 'deleting' WHERE slug = ?").run('submit-b'); } finally { d.close(); } }
  r = await tool(sub.token, 'app_data_submit', { slug: 'submit-b', data: { n: 3 } });
  ok('按台授权通过、但台正在删除：工具照旧拒绝（409），不落库', r.isError && /删除/.test(r.text) && rowsOf('submit-b') === 2, r.text.slice(0, 160));

  // 卡片没了：按台的授权找不到目标，拒绝，不回落全局
  r = await call('PUT', `/api/mcp/sessions/${sub.id}/grants`, { grants: [`app_data_submit@${WA}`, `app_data_submit@${WC}`] }, AT);
  ok('（准备）授权 A、C 两张自产台', r.status === 200, JSON.stringify(r.body));
  { const d = dbw(); try { d.prepare('DELETE FROM workbenches WHERE id = ?').run(WC); } finally { d.close(); } }
  r = await tool(sub.token, 'app_data_submit', { slug: 'submit-c', data: { n: 1 } });
  ok('台 C 的市场卡片没了：按未授权拒绝、不落库（不回落全局）', r.rpcError?.code === -32601 && rowsOf('submit-c') === 0, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));

  // 授予撤了：立即不能再写
  r = await call('PUT', `/api/mcp/sessions/${sub.id}/grants`, { grants: [] }, AT);
  ok('（准备）撤掉全部授权', r.status === 200, JSON.stringify(r.body));
  r = await tool(sub.token, 'app_data_submit', { slug: 'submit-a', data: { n: 9 } });
  ok('撤权后提交台 A：按未授权拒绝、不落库', r.rpcError?.code === -32601 && rowsOf('submit-a') === 2, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));

  // ============ 台删除后 ============
  const C = await wbCreate('scope-c');
  r = await tool(s.token, 'access_request', { tools: [`workbench_vars_set@${C}`], reason: '要写台 C' });
  const reqC = r.payload?.request?.id;
  ok('申请台 C 建 pending', !r.isError && Number.isInteger(reqC), r.text.slice(0, 120));
  ok('删除台 C（申请还没批）', [200, 204].includes((await call('DELETE', `/api/workbenches/${C}`, null, AT)).status));
  const beforeC = await grantsOf(s.id);
  r = await call('POST', `/api/mcp/access-requests/${reqC}/approve`, {}, AT);
  ok('批准前台已删除：整单 409，点名该 工具@台', r.status === 409 && String(r.body?.error).includes(`workbench_vars_set@${C}`) && String(r.body?.error).includes('台已删除'), JSON.stringify(r.body));
  ok('批准失败不改授权、申请仍 pending', JSON.stringify(await grantsOf(s.id)) === JSON.stringify(beforeC) && ((await call('GET', '/api/mcp/access-requests?status=pending', null, AT)).body ?? []).some((q) => q.id === reqC));
  r = await call('DELETE', `/api/workbenches/${A}`, null, AT);
  ok('删除台 A', r.status === 200 || r.status === 204, JSON.stringify(r.body));
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`workbench_vars_set@${A}`, `workbench_vars_set@${B}`] }, AT);
  ok('台已删除：已持有的 工具@台 保存时剔除并列明', r.status === 200 && JSON.stringify(r.body?.grants) === JSON.stringify([`workbench_vars_set@${B}`]) && JSON.stringify(r.body?.dropped) === JSON.stringify([`workbench_vars_set@${A}`]), JSON.stringify(r.body));
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`workbench_vars_set@${B}`, `workbench_vars_set@${A}`] }, AT);
  ok('台已删除：新加它的 工具@台 400', r.status === 400 && String(r.body?.error).includes('台不存在'), JSON.stringify(r.body));
} catch (e) {
  fail++;
  console.log(`  ✗ 异常 ${e?.stack ?? e}`);
} finally {
  child.kill();
  await gh.close();
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`\nmcp-grant-scope-smoke: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
