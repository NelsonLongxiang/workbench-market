#!/usr/bin/env node
/** #452 MCP 授权限定到单个台（工具@台）冒烟（独立实例：全新 DATA_DIR + ADMIN_TOKEN + MCP_GATEWAY=on）。
 *  覆盖：grants 收 workbench_vars_get/set@台、台不存在/不支持按台的工具 400；台内可调、台外 MCP 与 REST 都按未授权拒绝并记审计；
 *  全局授权行为不变；access_info 标出限定的台；access_request 申请 工具@台、批准后生效；台删除后旧的 工具@台 在下次保存时剔除。
 *  app_data_submit@台（#452 P1）：只写授予的那个自产台（按 slug 找它的市场卡片）；别的台 MCP 与 REST 都拒、不落库并记审计；
 *  读的授权不推出写；不带 @ 的全局授权不变；slug 写法不对、卡片没了、授予撤了一律拒绝不回落全局；台正在删除照旧 409，不当成功。 */
import { freePort } from './lib/free-port.mjs';
import { createHash } from 'node:crypto';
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

const wbCreate = async (name) => { const r = await call('POST', '/api/workbenches', { name, url: `http://127.0.0.1:9/${name}/`, type: 'web', description: `用途·${name}` }, AT); if (r.status !== 201 && r.status !== 200) throw new Error(`建台失败 ${r.status} ${JSON.stringify(r.body)}`); return r.body.id; };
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
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`workbench_list@${A}`] }, AT);
  ok('不支持按台的工具 400', r.status === 400 && String(r.body?.error).includes('暂不支持按台授权'), JSON.stringify(r.body));
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`no_such_tool@${A}`] }, AT);
  ok('未知工具@台 400', r.status === 400 && String(r.body?.error).includes('未知工具名'), JSON.stringify(r.body));
  ok('非法保存不改动原授权', JSON.stringify(await grantsOf(s.id)) === JSON.stringify([`workbench_vars_set@${A}`, `workbench_vars_get@${A}`]));
  const tools = (await call('GET', '/api/mcp/tools', null, AT)).body ?? [];
  ok('/api/mcp/tools 标出可按台授权的工具', tools.filter((t) => t.scopable).map((t) => t.name).sort().join() === 'app_data_list,app_data_submit,app_files_list,app_files_upload,app_sync,change_request_create,sop_publish,sop_run_finish,sop_run_get,sop_run_list,sop_run_sandbox,sop_run_start,sop_run_step_save,use_url,workbench_check,workbench_unregister,workbench_update,workbench_vars_get,workbench_vars_set');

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
  r = await tool(s.token, 'access_request', { tools: [`workbench_list@${A}`], reason: '试' });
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

  // ============ app_files_upload@台（#452）：MCP base64 / 上传票签发+核销 / REST 原始字节 / REST multipart ============
  const filesOf = (slug) => { const d = dbw(); try { return d.prepare('SELECT COUNT(*) AS n FROM app_files WHERE app_slug = ?').get(slug).n; } finally { d.close(); } };
  const toolDenials = async (toolName, channel) => ((await call('GET', '/api/mcp/calls?limit=500', null, AT)).body ?? []).filter((c) => c.tool === toolName && c.error === 'not granted: workbench scope' && (c.channel ?? 'mcp') === channel).length;
  const UA = seedApp('upload-a'), UB = seedApp('upload-b');
  const up = await newSession('agent-upload-a', [`app_files_upload@${UA}`]);
  ok('grants 收 app_files_upload@自产台卡片', JSON.stringify(await grantsOf(up.id)) === JSON.stringify([`app_files_upload@${UA}`]));

  // 1) MCP inline base64：台 A 过，台 B 拒
  const b1 = Buffer.from('hello-upload-a', 'utf8');
  r = await tool(up.token, 'app_files_upload', { slug: 'upload-a', name: 'a1.txt', content_base64: b1.toString('base64') });
  ok('app_files_upload@A：MCP base64 上传台 A 成功', !r.rpcError && !r.isError && filesOf('upload-a') === 1, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(up.token, 'app_files_upload', { slug: 'upload-b', name: 'b1.txt', content_base64: b1.toString('base64') });
  ok('app_files_upload@A：MCP base64 上传台 B 按未授权拒绝（-32601）', r.rpcError?.code === -32601 && filesOf('upload-b') === 0, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));

  // 2) 上传票：台 A 签发+核销过；台 B 签发拒；签发后撤权再核销 403
  const b2 = Buffer.from('ticket-upload-a', 'utf8');
  const sha2 = createHash('sha256').update(b2).digest('hex');
  r = await tool(up.token, 'app_files_upload', { slug: 'upload-b', name: 'tb.txt', size: b2.length, sha256: sha2 });
  ok('app_files_upload@A：为台 B 申请上传票按未授权拒绝', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  const tk1 = await tool(up.token, 'app_files_upload', { slug: 'upload-a', name: 'ta1.txt', size: b2.length, sha256: sha2 });
  ok('app_files_upload@A：为台 A 申请上传票成功', !tk1.rpcError && !tk1.isError && !!tk1.payload?.upload_path, tk1.text.slice(0, 160));
  const putTk1 = await fetch(BASE + tk1.payload.upload_path, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: b2 });
  ok('app_files_upload@A：台 A 上传票核销 201 入库', putTk1.status === 201 && filesOf('upload-a') === 2, `status=${putTk1.status}`);

  // 3) REST 原始字节 PUT：台 A 201，台 B 与不存在的台均 403 且零入库
  const putRawA = await fetch(`${BASE}/api/mcp-rest/apps/upload-a/files/raw-a.txt`, { method: 'PUT', headers: { Authorization: `Bearer ${up.token}`, 'Content-Type': 'text/plain' }, body: 'raw-a' });
  ok('app_files_upload@A：REST 原始字节上传台 A 201', putRawA.status === 201 && filesOf('upload-a') === 3, `status=${putRawA.status}`);
  const putRawB = await fetch(`${BASE}/api/mcp-rest/apps/upload-b/files/raw-b.txt`, { method: 'PUT', headers: { Authorization: `Bearer ${up.token}`, 'Content-Type': 'text/plain' }, body: 'raw-b' });
  const putRawMissing = await fetch(`${BASE}/api/mcp-rest/apps/no-such-upload-app/files/raw-x.txt`, { method: 'PUT', headers: { Authorization: `Bearer ${up.token}`, 'Content-Type': 'text/plain' }, body: 'raw-x' });
  ok('app_files_upload@A：REST 原始字节上传台 B 与不存在台均 403 且零写入', putRawB.status === 403 && putRawMissing.status === 403 && filesOf('upload-b') === 0, `${putRawB.status} ${putRawMissing.status}`);

  // 4) REST multipart POST：台 A 201，台 B 403 且零入库
  const mkForm = (name, text) => { const fd = new FormData(); fd.append('file', new Blob([text], { type: 'text/plain' }), name); return fd; };
  const postMpA = await fetch(`${BASE}/api/mcp-rest/apps/upload-a/files`, { method: 'POST', headers: { Authorization: `Bearer ${up.token}` }, body: mkForm('mp-a.txt', 'mp-a') });
  ok('app_files_upload@A：REST multipart 上传台 A 201', postMpA.status === 201 && filesOf('upload-a') === 4, `status=${postMpA.status}`);
  const postMpB = await fetch(`${BASE}/api/mcp-rest/apps/upload-b/files`, { method: 'POST', headers: { Authorization: `Bearer ${up.token}` }, body: mkForm('mp-b.txt', 'mp-b') });
  ok('app_files_upload@A：REST multipart 上传台 B 403 且零写入', postMpB.status === 403 && filesOf('upload-b') === 0, `status=${postMpB.status}`);

  // 5) 审计 + 跨工具隔离（上传不推出列/下文件）+ 非规范 slug 拒
  ok('审计记下 app_files_upload 台外拒绝（MCP ≥2、REST ≥3）', (await toolDenials('app_files_upload', 'mcp')) >= 2 && (await toolDenials('app_files_upload', 'rest')) >= 3, `${await toolDenials('app_files_upload', 'mcp')} ${await toolDenials('app_files_upload', 'rest')}`);
  r = await tool(up.token, 'app_files_list', { slug: 'upload-a' });
  ok('只有 app_files_upload@A：不能列/下载台 A 文件（写不推出读）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  for (const badSlug of ['UPLOAD-A', ' upload-a', 'upload-a/', '../upload-a']) {
    r = await tool(up.token, 'app_files_upload', { slug: badSlug, name: 'x.txt', content_base64: b1.toString('base64') });
    ok(`app_files_upload@A：非规范 slug ${JSON.stringify(badSlug)} 按未授权拒绝`, r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  }

  // 6) 上传票签发后改授到台 B：原台 A 的票核销必须 403，不入库
  const tkRev = await tool(up.token, 'app_files_upload', { slug: 'upload-a', name: 'ta-rev.txt', size: b2.length, sha256: sha2 });
  ok('（准备）签发一张待撤权复核的台 A 上传票', !tkRev.rpcError && !tkRev.isError && !!tkRev.payload?.upload_path, tkRev.text.slice(0, 160));
  await call('PUT', `/api/mcp/sessions/${up.id}/grants`, { grants: [`app_files_upload@${UB}`] }, AT);
  const putTkRev = await fetch(BASE + tkRev.payload.upload_path, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: b2 });
  ok('app_files_upload@A 改授为 @B 后：原台 A 上传票核销 403 且零入库', putTkRev.status === 403 && filesOf('upload-a') === 4, `status=${putTkRev.status}`);

  // 7) 全局 app_files_upload 不变
  const gup = await newSession('agent-upload-all', ['app_files_upload']);
  const putGlobalB = await fetch(`${BASE}/api/mcp-rest/apps/upload-b/files/g-b.txt`, { method: 'PUT', headers: { Authorization: `Bearer ${gup.token}`, 'Content-Type': 'text/plain' }, body: 'g-b' });
  ok('全局 app_files_upload：照旧可上传任意台', putGlobalB.status === 201 && filesOf('upload-b') === 1, `status=${putGlobalB.status}`);

  // ============ app_sync@台（#452）：覆盖自产台 /apps/<slug>/ 与 SOP 台 /sop/<slug>/ ============
  const pubAppA = await ghPublish(BASE, gh, { slug: 'sync-app-a', title: 'Sync App A', files: [{ path: 'index.html', content: '<h1>a v1</h1>' }] }, AT);
  const pubAppB = await ghPublish(BASE, gh, { slug: 'sync-app-b', title: 'Sync App B', files: [{ path: 'index.html', content: '<h1>b v1</h1>' }] }, AT);
  const pubSopA = await ghPublish(BASE, gh, { slug: 'sync-sop-a', kind: 'sop', title: 'Sync SOP A', changelog: 'v1', files: [{ path: 'sop.yaml', content: 'title: Sync SOP A\nsteps:\n  - key: s1\n    title: Step 1\n' }] }, AT);
  const pubSopAResp = await call('POST', '/api/sops/sync-sop-a/publish', { changelog: 'publish' }, AT);
  const syncAppAId = (await pubAppA.json())?.workbench_id;
  const syncAppBId = (await pubAppB.json())?.workbench_id;
  const syncSopAId = pubSopAResp.body?.workbench_id ?? (await pubSopA.json())?.workbench_id;
  ok('（准备）发布自产台 sync-app-a/b 与 SOP 台 sync-sop-a', Number.isInteger(syncAppAId) && Number.isInteger(syncAppBId) && Number.isInteger(syncSopAId), `${syncAppAId} ${syncAppBId} ${syncSopAId}`);

  const syncSess = await newSession('agent-sync-a', [`app_sync@${syncAppAId}`, `app_sync@${syncSopAId}`]);
  gh.commit('fixture/sync-app-a', [{ path: 'index.html', content: '<h1>a v2</h1>' }]);
  r = await tool(syncSess.token, 'app_sync', { slug: 'sync-app-a', changelog: 'v2', force: true });
  ok('app_sync@自产台A：MCP 同步台 A 成功', !r.rpcError && !r.isError && r.payload?.version === 2, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  gh.commit('fixture/sync-sop-a', [{ path: 'sop.yaml', content: 'title: Sync SOP A v2\nsteps:\n  - key: s1\n    title: Step 1\n' }]);
  r = await tool(syncSess.token, 'app_sync', { slug: 'sync-sop-a', changelog: 'sop v2', force: true });
  ok('app_sync@SOP台A：MCP 同步 SOP 台 A 成功', !r.rpcError && !r.isError && r.payload?.version === 2, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  gh.commit('fixture/sync-app-b', [{ path: 'index.html', content: '<h1>b v2</h1>' }]);
  r = await tool(syncSess.token, 'app_sync', { slug: 'sync-app-b', changelog: 'deny', force: true });
  ok('app_sync@A：MCP 同步台 B 按未授权拒绝（-32601）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  r = await rest(syncSess.token, 'app_sync', { slug: 'sync-app-b', changelog: 'deny rest', force: true });
  ok('app_sync@A：REST 镜像同步台 B 403', r.status === 403, JSON.stringify(r.body).slice(0, 120));
  ok('审计记下 app_sync 台外拒绝（MCP 1 次、REST 1 次）', (await toolDenials('app_sync', 'mcp')) === 1 && (await toolDenials('app_sync', 'rest')) === 1, `${await toolDenials('app_sync', 'mcp')} ${await toolDenials('app_sync', 'rest')}`);

  for (const badSlug of ['SYNC-APP-A', ' sync-app-a ', 'sync-app-a/']) {
    r = await tool(syncSess.token, 'app_sync', { slug: badSlug, force: true });
    ok(`app_sync@A：非规范 slug ${JSON.stringify(badSlug)} 按未授权拒绝（N2 严格一致）`, r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  }
  r = await tool(syncSess.token, 'app_sync', { slug: 'sync-app-a', source_repo: 'evil/repo', force: true });
  ok('app_sync@A：台内照旧禁止经 MCP 改来源（403）', r.isError && /不能绑定或改来源/.test(r.text), r.text.slice(0, 160));

  // access_request 申请 app_sync@<slug> 与 app_files_upload@<slug>，批准后立即生效
  r = await tool(syncSess.token, 'access_request', { tools: ['app_sync@sync-app-b'], reason: '允许同步台 B' });
  ok('access_request 支持 app_sync@<slug> 并规范化为台号', !r.isError && JSON.stringify(r.payload?.request?.tools) === JSON.stringify([`app_sync@${syncAppBId}`]), r.text.slice(0, 160));
  const appSyncReqId = r.payload?.request?.id;
  r = await call('POST', `/api/mcp/access-requests/${appSyncReqId}/approve`, { note: '同意同步台 B' }, AT);
  ok('批准 app_sync@B 后并入授权', r.status === 200 && r.body?.grants?.includes(`app_sync@${syncAppBId}`), JSON.stringify(r.body).slice(0, 200));
  r = await tool(syncSess.token, 'app_sync', { slug: 'sync-app-b', changelog: 'v2 after approve', force: true });
  ok('批准后同步台 B 成功', !r.rpcError && !r.isError && r.payload?.version === 2, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // 全局 app_sync 不变
  const gsync = await newSession('agent-sync-all', ['app_sync']);
  gh.commit('fixture/sync-app-b', [{ path: 'index.html', content: '<h1>b v3</h1>' }]);
  r = await tool(gsync.token, 'app_sync', { slug: 'sync-app-b', changelog: 'global v3', force: true });
  ok('全局 app_sync：照旧可同步任意台', !r.rpcError && !r.isError && r.payload?.version === 3, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // ============ 其余 9 个写台类 MCP 工具按台授权（#452 续做） ============
  // 1) workbench_check@A：单台放行、越台与 all:true 拒绝
  const chkSess = await newSession('agent-check-a', [`workbench_check@${A}`]);
  r = await tool(chkSess.token, 'workbench_check', { id: A });
  ok('workbench_check@A：探测台 A 过授权门', !r.rpcError && !r.isError && r.payload?.id === A, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  r = await tool(chkSess.token, 'workbench_check', { id: B });
  ok('workbench_check@A：越台探测台 B 拒绝（-32601）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  r = await rest(chkSess.token, 'workbench_check', { id: B });
  ok('workbench_check@A：REST 越台探测台 B 403', r.status === 403, JSON.stringify(r.body).slice(0, 120));
  r = await tool(chkSess.token, 'workbench_check', { all: true });
  const rChkBoth = await tool(chkSess.token, 'workbench_check', { id: A, all: true });
  ok('workbench_check@A：传 all=true（含同时传 id=A）均按越台拒绝（-32601）', r.rpcError?.code === -32601 && rChkBoth.rpcError?.code === -32601, `${r.rpcError?.code} ${rChkBoth.rpcError?.code}`);

  // 2) workbench_update@A：改台 A 成功、改台 B 拒绝（MCP + REST）
  const updSess = await newSession('agent-update-a', [`workbench_update@${A}`]);
  r = await tool(updSess.token, 'workbench_update', { id: A, description: 'scoped-updated-a' });
  ok('workbench_update@A：更新台 A 成功', !r.rpcError && !r.isError && r.payload?.description === 'scoped-updated-a', JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(updSess.token, 'workbench_update', { id: B, description: 'should-not-write-b' });
  const rUpdRestB = await rest(updSess.token, 'workbench_update', { id: B, description: 'should-not-write-b' });
  ok('workbench_update@A：越台更新台 B 被拒（MCP -32601 / REST 403）', r.rpcError?.code === -32601 && rUpdRestB.status === 403, `${r.rpcError?.code} ${rUpdRestB.status}`);

  // 2b) 防越台顶替回归（#1262 review）：workbench_update@mine 禁改 url/type，且重复 internal URL 时 marketAppIdByUrl fail-closed
  const HM = seedApp('hijack-mine'), HV = seedApp('hijack-victim');
  { const d = dbw(); try { d.prepare("INSERT INTO app_data (app_slug, data, created_by) VALUES (?, ?, ?)").run('hijack-victim', JSON.stringify({ secret: 'victim-row' }), 'owner'); } finally { d.close(); } }
  const hijackSess = await newSession('agent-hijack', [`workbench_update@${HM}`, `app_data_list@${HM}`]);
  r = await tool(hijackSess.token, 'app_data_list', { slug: 'hijack-victim' });
  ok('防顶替（改前）：app_data_list@mine 读 victim 被拒（-32601）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 120));
  const rHijackUrlMcp = await tool(hijackSess.token, 'workbench_update', { id: HM, url: '/apps/hijack-victim/' });
  const rHijackUrlRest = await rest(hijackSess.token, 'workbench_update', { id: HM, url: '/apps/hijack-victim/' });
  const rHijackTypeMcp = await tool(hijackSess.token, 'workbench_update', { id: HM, type: 'web' });
  const rHijackTypeRest = await rest(hijackSess.token, 'workbench_update', { id: HM, type: 'web' });
  ok('workbench_update@mine：改 url 到 victim 或改 type 均被拒（MCP -32601 / REST 403）',
    rHijackUrlMcp.rpcError?.code === -32601 && rHijackUrlRest.status === 403 &&
    rHijackTypeMcp.rpcError?.code === -32601 && rHijackTypeRest.status === 403,
    `${rHijackUrlMcp.rpcError?.code}/${rHijackUrlRest.status} ${rHijackTypeMcp.rpcError?.code}/${rHijackTypeRest.status}`,
  );
  r = await tool(hijackSess.token, 'workbench_update', { id: HM, description: 'mine-meta-ok' });
  ok('workbench_update@mine：不改 url/type 的元数据更新仍成功', !r.rpcError && !r.isError && r.payload?.description === 'mine-meta-ok', JSON.stringify(r.rpcError ?? r.text).slice(0, 140));
  r = await tool(hijackSess.token, 'app_data_list', { slug: 'hijack-victim' });
  const hmUrlAfter = (() => { const d = dbw(); try { return d.prepare('SELECT url FROM workbenches WHERE id = ?').get(HM)?.url; } finally { d.close(); } })();
  ok('防顶替（改后）：mine 的 url 未变，app_data_list@mine 读 victim 仍被拒（-32601）', hmUrlAfter === '/apps/hijack-mine/' && r.rpcError?.code === -32601, `${hmUrlAfter} ${r.rpcError?.code}`);
  // 对照：全局 workbench_update 仍可改外链台 url；但即使库中出现多行同 internal URL，marketAppIdByUrl 必须 fail-closed
  const gUpd = await newSession('agent-upd-global', ['workbench_update']);
  r = await tool(gUpd.token, 'workbench_update', { id: B, url: 'http://127.0.0.1:19899/' });
  ok('全局 workbench_update：改外链台 url 仍可用', !r.rpcError && !r.isError && r.payload?.url === 'http://127.0.0.1:19899/', JSON.stringify(r.rpcError ?? r.text).slice(0, 140));
  const victimReader = await newSession('agent-victim-reader', [`app_data_list@${HV}`]);
  r = await tool(victimReader.token, 'app_data_list', { slug: 'hijack-victim' });
  ok('（准备）唯一卡片时 app_data_list@victim 可读 victim 数据', !r.rpcError && !r.isError && r.payload?.count === 1, JSON.stringify(r.rpcError ?? r.text).slice(0, 140));
  let dupCardId;
  { const d = dbw(); try { dupCardId = Number(d.prepare("INSERT INTO workbenches (name, url, type) VALUES ('dup-victim', '/apps/hijack-victim/', 'market-app')").run().lastInsertRowid); } finally { d.close(); } }
  r = await tool(victimReader.token, 'app_data_list', { slug: 'hijack-victim' });
  ok('双行同 internal URL 时 marketAppIdByUrl fail-closed（-32601，不取任意行）', r.rpcError?.code === -32601, JSON.stringify(r.rpcError ?? r.text).slice(0, 140));
  { const d = dbw(); try { d.prepare('DELETE FROM workbenches WHERE id = ?').run(dupCardId); } finally { d.close(); } }

  // 3) workbench_unregister@U1：拒删 U2（MCP + REST），允许删 U1
  const U1 = await wbCreate('unreg-u1'), U2 = await wbCreate('unreg-u2');
  const unregSess = await newSession('agent-unreg-u1', [`workbench_unregister@${U1}`]);
  r = await tool(unregSess.token, 'workbench_unregister', { id: U2 });
  const rUnregRest = await rest(unregSess.token, 'workbench_unregister', { id: U2 });
  ok('workbench_unregister@U1：越台删 U2 被拒（MCP -32601 / REST 403）且 U2 仍在', r.rpcError?.code === -32601 && rUnregRest.status === 403 && (await call('GET', `/api/workbenches/${U2}`, null, AT)).status === 200, `${r.rpcError?.code} ${rUnregRest.status}`);
  r = await tool(unregSess.token, 'workbench_unregister', { id: U1 });
  ok('workbench_unregister@U1：删除台 U1 成功', !r.rpcError && !r.isError, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // 4) change_request_create@syncAppAId / @syncSopAId：本台 app/sop 成功，越台与 kind=skill 拒绝
  const crSess = await newSession('agent-cr-a', [`change_request_create@${syncAppAId}`, `change_request_create@${syncSopAId}`]);
  r = await tool(crSess.token, 'change_request_create', { kind: 'app', op: 'delete', slug: 'sync-app-a', reason: 'scoped app cr' });
  ok('change_request_create@自产台A：提交台 A 变更请求成功', !r.rpcError && !r.isError && Number.isInteger(r.payload?.id), JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(crSess.token, 'change_request_create', { kind: 'app', op: 'delete', slug: 'sync-sop-a', reason: 'scoped sop cr' });
  ok('change_request_create@SOP台A：提交 SOP 台 A 变更请求成功', !r.rpcError && !r.isError && Number.isInteger(r.payload?.id), JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(crSess.token, 'change_request_create', { kind: 'app', op: 'delete', slug: 'sync-app-b', reason: 'deny b' });
  const rCrRestB = await rest(crSess.token, 'change_request_create', { kind: 'app', op: 'delete', slug: 'sync-app-b', reason: 'deny b' });
  const rCrSkill = await tool(crSess.token, 'change_request_create', { kind: 'skill', op: 'delete', slug: 'sync-app-a', reason: 'deny skill' });
  ok('change_request_create@A：越台 B（MCP -32601 / REST 403）与 kind=skill（-32601）均拒绝', r.rpcError?.code === -32601 && rCrRestB.status === 403 && rCrSkill.rpcError?.code === -32601, `${r.rpcError?.code} ${rCrRestB.status} ${rCrSkill.rpcError?.code}`);

  // 5-9) SOP 台写入工具：sop_publish / sop_run_start / sop_run_step_save / sop_run_sandbox / sop_run_finish
  const pubSopB = await ghPublish(BASE, gh, { slug: 'sync-sop-b', kind: 'sop', title: 'Sync SOP B', changelog: 'v1', files: [{ path: 'sop.yaml', content: 'title: Sync SOP B\nsteps:\n  - key: s1\n    title: Step 1\n' }] }, AT);
  const pubSopBResp = await call('POST', '/api/sops/sync-sop-b/publish', { changelog: 'publish' }, AT);
  const syncSopBId = pubSopBResp.body?.workbench_id ?? (await pubSopB.json())?.workbench_id;
  ok('（准备）发布第二个 SOP 台 sync-sop-b', Number.isInteger(syncSopBId), `${syncSopBId}`);

  // 5) sop_publish@syncSopAId：先把两张 SOP 置为 deprecated，验证只允许重新发布 A，拒 B 与非 SOP 自产台
  { const d = dbw(); try { d.prepare("UPDATE apps SET status = 'deprecated' WHERE slug IN ('sync-sop-a', 'sync-sop-b')").run(); } finally { d.close(); } }
  const sopSess = await newSession('agent-sop-a', [
    `sop_publish@${syncSopAId}`,
    `sop_run_start@${syncSopAId}`,
    `sop_run_step_save@${syncSopAId}`,
    `sop_run_sandbox@${syncSopAId}`,
    `sop_run_finish@${syncSopAId}`,
  ]);
  r = await tool(sopSess.token, 'sop_publish', { slug: 'sync-sop-b', note: 'deny b' });
  const rPubRestB = await rest(sopSess.token, 'sop_publish', { slug: 'sync-sop-b', note: 'deny b' });
  const rPubApp = await tool(sopSess.token, 'sop_publish', { slug: 'sync-app-a', note: 'deny app' });
  ok('sop_publish@SOP台A：越台发布 B（MCP -32601 / REST 403）与传自产台 slug（-32601）均拒绝', r.rpcError?.code === -32601 && rPubRestB.status === 403 && rPubApp.rpcError?.code === -32601, `${r.rpcError?.code} ${rPubRestB.status} ${rPubApp.rpcError?.code}`);
  r = await tool(sopSess.token, 'sop_publish', { slug: 'sync-sop-a', note: 'republish a' });
  ok('sop_publish@SOP台A：发布本台 sync-sop-a 成功', !r.rpcError && !r.isError && r.payload?.status === 'published', JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  // 恢复 sync-sop-b 为 published，并用全局会话为 B 开一个对照 runB
  await call('POST', '/api/sops/sync-sop-b/publish', { changelog: 'republish b' }, AT);
  const gSop = await newSession('agent-sop-all', ['sop_run_start']);
  const runBRes = await tool(gSop.token, 'sop_run_start', { slug: 'sync-sop-b', started_by: 'global-b' });
  const runB = runBRes.payload?.id;
  const capB = runBRes.payload?.read_capability;
  ok('（准备）用全局会话为 SOP 台 B 创建对照 runB', Number.isInteger(runB) && typeof capB === 'string' && capB.length > 10, JSON.stringify(runBRes.payload ?? runBRes.text).slice(0, 140));

  // 6) sop_run_start@syncSopAId：本台 A 成功，越台 B 拒
  r = await tool(sopSess.token, 'sop_run_start', { slug: 'sync-sop-a', started_by: 'scoped-a' });
  const runA = r.payload?.id;
  const capA = r.payload?.read_capability;
  ok('sop_run_start@SOP台A：为本台 A 开 run 成功', !r.rpcError && !r.isError && Number.isInteger(runA) && typeof capA === 'string' && capA.length > 10, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(sopSess.token, 'sop_run_start', { slug: 'sync-sop-b', started_by: 'deny-b' });
  const rStartRestB = await rest(sopSess.token, 'sop_run_start', { slug: 'sync-sop-b', started_by: 'deny-b' });
  ok('sop_run_start@SOP台A：越台为 B 开 run 被拒（MCP -32601 / REST 403）', r.rpcError?.code === -32601 && rStartRestB.status === 403, `${r.rpcError?.code} ${rStartRestB.status}`);

  // 7) sop_run_step_save@syncSopAId：写 runA 成功，写 runB / 非规范 run_id 被拒
  r = await tool(sopSess.token, 'sop_run_step_save', { run_id: runA, step_key: 's1', value: { ok: true } });
  ok('sop_run_step_save@SOP台A：写本台 runA 步骤成功', !r.rpcError && !r.isError, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(sopSess.token, 'sop_run_step_save', { run_id: runB, step_key: 's1', value: { evil: true } });
  const rStepRestB = await rest(sopSess.token, 'sop_run_step_save', { run_id: runB, step_key: 's1', value: { evil: true } });
  const rStepBadId = await tool(sopSess.token, 'sop_run_step_save', { run_id: `0${runA}`, step_key: 's1', value: { x: 1 } });
  ok('sop_run_step_save@SOP台A：越台写 runB（MCP -32601 / REST 403）与非规范 run_id 均拒绝', r.rpcError?.code === -32601 && rStepRestB.status === 403 && rStepBadId.rpcError?.code === -32601, `${r.rpcError?.code} ${rStepRestB.status} ${rStepBadId.rpcError?.code}`);

  // ============ 最后 3 个单台读类 MCP 工具按台授权（#452）：use_url / sop_run_list / sop_run_get（含 REST 附件镜像守卫） ============
  // 10) use_url@A：本台 A 成功，越台 B / 非规范 id / 缺 id 拒绝（MCP + REST）+ 审计；全局 use_url 不变
  const useSess = await newSession('agent-use-url-a', [`use_url@${A}`]);
  r = await tool(useSess.token, 'use_url', { id: A });
  ok('use_url@A：MCP 取台 A 入口成功', !r.rpcError && !r.isError && r.payload?.id === A && r.payload?.portal === `/go/${A}/`, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));
  r = await tool(useSess.token, 'use_url', { id: B });
  const rUseRestB = await rest(useSess.token, 'use_url', { id: B });
  const rUseBadId = await tool(useSess.token, 'use_url', { id: `0${A}` });
  const rUseNoId = await tool(useSess.token, 'use_url', {});
  ok('use_url@A：越台 B（MCP -32601 / REST 403）、前导零 id、缺 id 均拒绝',
    r.rpcError?.code === -32601 && rUseRestB.status === 403 && rUseBadId.rpcError?.code === -32601 && rUseNoId.rpcError?.code === -32601,
    `${r.rpcError?.code}/${rUseRestB.status}/${rUseBadId.rpcError?.code}/${rUseNoId.rpcError?.code}`,
  );
  ok('审计记下 use_url 台外拒绝（MCP ≥3、REST 1）', (await toolDenials('use_url', 'mcp')) >= 3 && (await toolDenials('use_url', 'rest')) === 1, `${await toolDenials('use_url', 'mcp')} ${await toolDenials('use_url', 'rest')}`);
  const gUse = await newSession('agent-use-url-all', ['use_url']);
  r = await tool(gUse.token, 'use_url', { id: B });
  ok('全局 use_url：照旧可取任意台入口', !r.rpcError && !r.isError && r.payload?.id === B, JSON.stringify(r.rpcError ?? r.text).slice(0, 140));

  // 11) sop_run_list@syncSopAId：传 slug=sync-sop-a 成功，省 slug / 越台 B / 非规范 slug / 自产台 slug 均拒绝；全局省略 slug 不变
  const sopReadSess = await newSession('agent-sop-read-a', [`sop_run_list@${syncSopAId}`, `sop_run_get@${syncSopAId}`]);
  r = await tool(sopReadSess.token, 'sop_run_list', { slug: 'sync-sop-a' });
  ok('sop_run_list@SOP台A：传本台 slug 成功且仅含本台 run',
    !r.rpcError && !r.isError && Array.isArray(r.payload) && r.payload.some((x) => x.id === runA) && r.payload.every((x) => x.sop_slug === 'sync-sop-a'),
    JSON.stringify(r.rpcError ?? r.text).slice(0, 160),
  );
  const rListNoSlugMcp = await tool(sopReadSess.token, 'sop_run_list', {});
  const rListNoSlugRest = await rest(sopReadSess.token, 'sop_run_list', {});
  const rListBMcp = await tool(sopReadSess.token, 'sop_run_list', { slug: 'sync-sop-b' });
  const rListBRest = await rest(sopReadSess.token, 'sop_run_list', { slug: 'sync-sop-b' });
  const rListBadSlug = await tool(sopReadSess.token, 'sop_run_list', { slug: 'SYNC-SOP-A' });
  const rListAppSlug = await tool(sopReadSess.token, 'sop_run_list', { slug: 'sync-app-a' });
  ok('sop_run_list@SOP台A：省 slug、越台 B（MCP -32601 / REST 403）、非规范 slug、自产台 slug 均拒绝',
    rListNoSlugMcp.rpcError?.code === -32601 && rListNoSlugRest.status === 403 &&
    rListBMcp.rpcError?.code === -32601 && rListBRest.status === 403 &&
    rListBadSlug.rpcError?.code === -32601 && rListAppSlug.rpcError?.code === -32601,
    `${rListNoSlugMcp.rpcError?.code}/${rListNoSlugRest.status}/${rListBMcp.rpcError?.code}/${rListBRest.status}/${rListBadSlug.rpcError?.code}/${rListAppSlug.rpcError?.code}`,
  );
  ok('审计记下 sop_run_list 台外拒绝（MCP ≥4、REST ≥2）', (await toolDenials('sop_run_list', 'mcp')) >= 4 && (await toolDenials('sop_run_list', 'rest')) >= 2, `${await toolDenials('sop_run_list', 'mcp')} ${await toolDenials('sop_run_list', 'rest')}`);
  const gSopRead = await newSession('agent-sop-read-all', ['sop_run_list', 'sop_run_get']);
  r = await tool(gSopRead.token, 'sop_run_list', {});
  ok('全局 sop_run_list：省略 slug 照旧可列所有 SOP 台的 run',
    !r.rpcError && !r.isError && Array.isArray(r.payload) && r.payload.some((x) => x.id === runA) && r.payload.some((x) => x.id === runB),
    JSON.stringify(r.rpcError ?? r.text).slice(0, 160),
  );

  // 12) sop_run_get@syncSopAId：覆盖 MCP + REST /sop/runs/:id + REST /sop/runs/:id/files(/:fileId)，且不放松 #309 run 级读授权
  const uploadRunFile = async (runId, name, text) => {
    const fd = new FormData();
    fd.append('file', new Blob([text], { type: 'text/plain' }), name);
    const resp = await fetch(`${BASE}/api/sop/runs/${runId}/files`, { method: 'POST', headers: AT, body: fd });
    const body = await resp.json();
    if (resp.status !== 201 && resp.status !== 200) throw new Error(`上传 SOP 附件失败 ${resp.status} ${JSON.stringify(body)}`);
    return body;
  };
  const fileA = await uploadRunFile(runA, 'a-delivery.txt', 'run-a-secret-file');
  const fileB = await uploadRunFile(runB, 'b-delivery.txt', 'run-b-secret-file');
  ok('（准备）为 runA 与 runB 各上传一份附件', Number.isInteger(fileA?.id) && Number.isInteger(fileB?.id), `${fileA?.id} ${fileB?.id}`);

  // 12a) 本台 runA：未带 read_capability 时仍受 #309 约束（只回元数据、附件 403）；带 capA 时返回完整数据与附件
  r = await tool(sopReadSess.token, 'sop_run_get', { run_id: runA });
  const rRunARestMeta = await call('GET', `/api/mcp-rest/sop/runs/${runA}`, null, { Authorization: `Bearer ${sopReadSess.token}` });
  const rRunAFilesNoCap = await call('GET', `/api/mcp-rest/sop/runs/${runA}/files`, null, { Authorization: `Bearer ${sopReadSess.token}` });
  const rRunAFileNoCap = await fetch(`${BASE}/api/mcp-rest/sop/runs/${runA}/files/${fileA.id}`, { headers: { Authorization: `Bearer ${sopReadSess.token}` } });
  ok('sop_run_get@SOP台A：本台 runA 无读能力时仍受 #309 约束（仅元数据无 data，附件列/下 403）',
    !r.rpcError && !r.isError && r.payload?.id === runA && r.payload?.data === undefined &&
    rRunARestMeta.status === 200 && rRunARestMeta.body?.data === undefined &&
    rRunAFilesNoCap.status === 403 && rRunAFileNoCap.status === 403,
    `${r.payload?.id}/${typeof r.payload?.data} ${rRunARestMeta.status}/${rRunAFilesNoCap.status}/${rRunAFileNoCap.status}`,
  );
  r = await tool(sopReadSess.token, 'sop_run_get', { run_id: runA, read_capability: capA });
  const rRunARestFull = await call('GET', `/api/mcp-rest/sop/runs/${runA}`, null, { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capA });
  const rRunAFilesCap = await call('GET', `/api/mcp-rest/sop/runs/${runA}/files`, null, { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capA });
  const rRunAFileCap = await fetch(`${BASE}/api/mcp-rest/sop/runs/${runA}/files/${fileA.id}`, { headers: { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capA } });
  const rRunAFileBody = await rRunAFileCap.text();
  ok('sop_run_get@SOP台A：本台 runA 带 read_capability 时 MCP/REST 数据与附件列/下均成功',
    !r.rpcError && !r.isError && r.payload?.data?.s1?.ok === true &&
    rRunARestFull.status === 200 && rRunARestFull.body?.data?.s1?.ok === true &&
    rRunAFilesCap.status === 200 && rRunAFilesCap.body?.items?.some((it) => it.id === fileA.id) &&
    rRunAFileCap.status === 200 && rRunAFileBody === 'run-a-secret-file',
    `${r.payload?.data?.s1?.ok} ${rRunARestFull.status}/${rRunAFilesCap.status}/${rRunAFileCap.status}`,
  );

  // 12b) 越台 runB：即使同时持有 runB 的 read_capability 且给该会话加了 runB 的 run grant，全部入口仍按越台拒绝（含 REST 附件与不存在 run 同 403 零存在性泄露）
  await call('PUT', `/api/sop/runs/${runB}/read-grants`, { subject: 'mcp:agent-sop-read-a' }, AT);
  const rGetBMcp = await tool(sopReadSess.token, 'sop_run_get', { run_id: runB, read_capability: capB });
  const rGetBToolRest = await rest(sopReadSess.token, 'sop_run_get', { run_id: runB, read_capability: capB });
  const rGetBRest = await call('GET', `/api/mcp-rest/sop/runs/${runB}`, null, { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capB });
  const rGetBFiles = await call('GET', `/api/mcp-rest/sop/runs/${runB}/files`, null, { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capB });
  const rGetBFileDl = await fetch(`${BASE}/api/mcp-rest/sop/runs/${runB}/files/${fileB.id}`, { headers: { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capB } });
  const rGetMissingFiles = await call('GET', '/api/mcp-rest/sop/runs/999999/files', null, { Authorization: `Bearer ${sopReadSess.token}` });
  const rGetMissingFileDl = await fetch(`${BASE}/api/mcp-rest/sop/runs/999999/files/1`, { headers: { Authorization: `Bearer ${sopReadSess.token}` } });
  const rGetBadRunId = await tool(sopReadSess.token, 'sop_run_get', { run_id: `0${runA}`, read_capability: capA });
  ok('sop_run_get@SOP台A：越台 runB（即便持 capB 与 run grant）全入口拒（MCP -32601 / REST run+files+download 403）且不存在 run 同 403 无存在性泄露',
    rGetBMcp.rpcError?.code === -32601 && rGetBToolRest.status === 403 && rGetBRest.status === 403 &&
    rGetBFiles.status === 403 && rGetBFileDl.status === 403 &&
    rGetMissingFiles.status === 403 && rGetMissingFileDl.status === 403 &&
    rGetBadRunId.rpcError?.code === -32601,
    `${rGetBMcp.rpcError?.code}/${rGetBToolRest.status}/${rGetBRest.status}/${rGetBFiles.status}/${rGetBFileDl.status}/${rGetMissingFiles.status}/${rGetMissingFileDl.status}/${rGetBadRunId.rpcError?.code}`,
  );
  // 12c) #452 N2 严格口径回归：REST /sop/runs/:id(/files(/:fileId)) 与 MCP 同样拒收前导零 0<runA> 与非数字 abc（403 且记审计），全局仍回 404
  const rLeadZeroMeta = await call('GET', `/api/mcp-rest/sop/runs/0${runA}`, null, { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capA });
  const rLeadZeroFiles = await call('GET', `/api/mcp-rest/sop/runs/0${runA}/files`, null, { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capA });
  const rLeadZeroFileDl = await fetch(`${BASE}/api/mcp-rest/sop/runs/0${runA}/files/${fileA.id}`, { headers: { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capA } });
  const rAlphaMeta = await call('GET', '/api/mcp-rest/sop/runs/abc', null, { Authorization: `Bearer ${sopReadSess.token}` });
  const rAlphaFiles = await call('GET', '/api/mcp-rest/sop/runs/abc/files', null, { Authorization: `Bearer ${sopReadSess.token}` });
  const rAlphaFileDl = await fetch(`${BASE}/api/mcp-rest/sop/runs/abc/files/1`, { headers: { Authorization: `Bearer ${sopReadSess.token}` } });
  const rGlobalAlphaMeta = await call('GET', '/api/mcp-rest/sop/runs/abc', null, { Authorization: `Bearer ${gSopRead.token}` });
  ok('sop_run_get@SOP台A：REST 前导零 0<runA> 与非数字 abc 全入口按越台 403（N2 严格一致），全局 /abc 仍 404',
    rLeadZeroMeta.status === 403 && rLeadZeroFiles.status === 403 && rLeadZeroFileDl.status === 403 &&
    rAlphaMeta.status === 403 && rAlphaFiles.status === 403 && rAlphaFileDl.status === 403 &&
    rGlobalAlphaMeta.status === 404,
    `${rLeadZeroMeta.status}/${rLeadZeroFiles.status}/${rLeadZeroFileDl.status}/${rAlphaMeta.status}/${rAlphaFiles.status}/${rAlphaFileDl.status}/${rGlobalAlphaMeta.status}`,
  );
  ok('审计记下 sop_run_get 台外拒绝（MCP ≥2、REST ≥12）', (await toolDenials('sop_run_get', 'mcp')) >= 2 && (await toolDenials('sop_run_get', 'rest')) >= 12, `${await toolDenials('sop_run_get', 'mcp')} ${await toolDenials('sop_run_get', 'rest')}`);

  // 对照：全局 sop_run_get 仍可下载 runB 附件，且不存在 run 仍回 404
  const rGlobalBFile = await fetch(`${BASE}/api/mcp-rest/sop/runs/${runB}/files/${fileB.id}`, { headers: { Authorization: `Bearer ${gSopRead.token}`, 'X-Run-Read-Capability': capB } });
  const rGlobalMissingFiles = await call('GET', '/api/mcp-rest/sop/runs/999999/files', null, { Authorization: `Bearer ${gSopRead.token}` });
  ok('全局 sop_run_get：照旧可下任意 SOP run 附件且不存在 run 仍 404',
    rGlobalBFile.status === 200 && (await rGlobalBFile.text()) === 'run-b-secret-file' && rGlobalMissingFiles.status === 404,
    `${rGlobalBFile.status}/${rGlobalMissingFiles.status}`,
  );

  // access_request 跨类别 slug 拒绝（自产台 slug 不能申请 SOP 专属工具，SOP slug 不能申请自产台专属工具），通用 id 工具两者皆可
  for (const badReq of ['sop_publish@sync-app-a', 'sop_run_start@sync-app-a', 'sop_run_get@sync-app-a', 'sop_run_list@sync-app-a', 'app_data_list@sync-sop-a', 'app_files_upload@sync-sop-a']) {
    const rBad = await tool(sopReadSess.token, 'access_request', { tools: [badReq], reason: '跨类别应拒' });
    ok(`access_request 拒绝跨类别 slug ${badReq}`, rBad.isError && rBad.text.includes('台不存在'), rBad.text.slice(0, 120));
  }
  const rVarsBySlug = await tool(sopReadSess.token, 'access_request', { tools: ['workbench_vars_get@sync-app-a', 'workbench_vars_get@sync-sop-a'], reason: 'id 类工具支持自产台和 SOP 台 slug' });
  ok('access_request id 类工具按 slug 规范化为对应台号（自产台 + SOP 台）',
    !rVarsBySlug.isError &&
    JSON.stringify(rVarsBySlug.payload?.request?.tools) === JSON.stringify([`workbench_vars_get@${syncAppAId}`, `workbench_vars_get@${syncSopAId}`].sort()),
    rVarsBySlug.text.slice(0, 160),
  );

  // access_request 申请 sop_run_get@sync-sop-b / sop_run_list@sync-sop-b 并批准后立即生效
  r = await tool(sopReadSess.token, 'access_request', { tools: ['sop_run_get@sync-sop-b', 'sop_run_list@sync-sop-b'], reason: '读 SOP 台 B 执行记录' });
  ok('access_request 支持 sop_run_get/list@<slug> 并规范化为台号',
    !r.isError && JSON.stringify(r.payload?.request?.tools) === JSON.stringify([`sop_run_get@${syncSopBId}`, `sop_run_list@${syncSopBId}`]),
    r.text.slice(0, 160),
  );
  const sopReadReqId = r.payload?.request?.id;
  r = await call('POST', `/api/mcp/access-requests/${sopReadReqId}/approve`, { note: '同意读 SOP 台 B' }, AT);
  ok('批准 sop_run_get/list@SOP台B 后并入授权', r.status === 200 && r.body?.grants?.includes(`sop_run_get@${syncSopBId}`) && r.body?.grants?.includes(`sop_run_list@${syncSopBId}`), JSON.stringify(r.body).slice(0, 200));
  const rAfterApproveFileB = await fetch(`${BASE}/api/mcp-rest/sop/runs/${runB}/files/${fileB.id}`, { headers: { Authorization: `Bearer ${sopReadSess.token}`, 'X-Run-Read-Capability': capB } });
  ok('批准后可经 REST 下载 runB 附件', rAfterApproveFileB.status === 200 && (await rAfterApproveFileB.text()) === 'run-b-secret-file', `status=${rAfterApproveFileB.status}`);

  // 8) sop_run_sandbox@syncSopAId：越台 runB 拒，本台 runA 过授权门
  r = await tool(sopSess.token, 'sop_run_sandbox', { run_id: runB, script: 'console.log(1)' });
  const rSbxRestB = await rest(sopSess.token, 'sop_run_sandbox', { run_id: runB, script: 'console.log(1)' });
  ok('sop_run_sandbox@SOP台A：越台派发 runB 被拒（MCP -32601 / REST 403）', r.rpcError?.code === -32601 && rSbxRestB.status === 403, `${r.rpcError?.code} ${rSbxRestB.status}`);
  r = await tool(sopSess.token, 'sop_run_sandbox', { run_id: runA, script: 'console.log(1)' });
  ok('sop_run_sandbox@SOP台A：本台 runA 通过授权门（非 -32601）', !r.rpcError, JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // 9) sop_run_finish@syncSopAId：越台归档 runB 拒且状态不变，归档 runA 成功
  r = await tool(sopSess.token, 'sop_run_finish', { run_id: runB });
  const rFinRestB = await rest(sopSess.token, 'sop_run_finish', { run_id: runB });
  const runBStatus = (() => { const d = dbw(); try { return d.prepare('SELECT status FROM sop_runs WHERE id = ?').get(runB)?.status; } finally { d.close(); } })();
  ok('sop_run_finish@SOP台A：越台归档 runB 被拒（MCP -32601 / REST 403）且 runB 仍为 running', r.rpcError?.code === -32601 && rFinRestB.status === 403 && runBStatus === 'running', `${r.rpcError?.code} ${rFinRestB.status} ${runBStatus}`);
  r = await tool(sopSess.token, 'sop_run_finish', { run_id: runA });
  ok('sop_run_finish@SOP台A：归档本台 runA 成功', !r.rpcError && !r.isError && r.payload?.status === 'finished', JSON.stringify(r.rpcError ?? r.text).slice(0, 160));

  // ============ 台删除后 + #452 grants_view / tools_view 只读派生视图 ============
  const C = await wbCreate('scope-c');
  r = await tool(s.token, 'access_request', { tools: [`workbench_vars_set@${C}`], reason: '要写台 C' });
  const reqC = r.payload?.request?.id;
  ok('申请台 C 建 pending', !r.isError && Number.isInteger(reqC), r.text.slice(0, 120));
  const reqCBefore = ((await call('GET', '/api/mcp/access-requests?status=pending', null, AT)).body ?? []).find((q) => q.id === reqC);
  ok('access-requests tools_view：台存在时附 workbench_name 且 status=ok（tools 原数组不变）',
    JSON.stringify(reqCBefore?.tools) === JSON.stringify([`workbench_vars_set@${C}`])
    && JSON.stringify(reqCBefore?.tools_view) === JSON.stringify([
      { token: `workbench_vars_set@${C}`, tool: 'workbench_vars_set', wid: C, workbench_name: 'scope-c', status: 'ok' },
    ]),
    JSON.stringify(reqCBefore));
  ok('删除台 C（申请还没批）', [200, 204].includes((await call('DELETE', `/api/workbenches/${C}`, null, AT)).status));
  const reqCAfter = ((await call('GET', '/api/mcp/access-requests?status=pending', null, AT)).body ?? []).find((q) => q.id === reqC);
  ok('access-requests tools_view：台删除后 status=deleted、workbench_name=null（tools 原数组不变）',
    JSON.stringify(reqCAfter?.tools) === JSON.stringify([`workbench_vars_set@${C}`])
    && JSON.stringify(reqCAfter?.tools_view) === JSON.stringify([
      { token: `workbench_vars_set@${C}`, tool: 'workbench_vars_set', wid: C, workbench_name: null, status: 'deleted' },
    ]),
    JSON.stringify(reqCAfter));
  const beforeC = await grantsOf(s.id);
  r = await call('POST', `/api/mcp/access-requests/${reqC}/approve`, {}, AT);
  ok('批准前台已删除：整单 409，点名该 工具@台', r.status === 409 && String(r.body?.error).includes(`workbench_vars_set@${C}`) && String(r.body?.error).includes('台已删除'), JSON.stringify(r.body));
  ok('批准失败不改授权、申请仍 pending', JSON.stringify(await grantsOf(s.id)) === JSON.stringify(beforeC) && ((await call('GET', '/api/mcp/access-requests?status=pending', null, AT)).body ?? []).some((q) => q.id === reqC));

  const viewSess = await newSession('scope-view-agent', ['workbench_list', `workbench_vars_set@${A}`, `workbench_vars_get@${B}`]);
  const sessViewBefore = ((await call('GET', '/api/mcp/sessions', null, AT)).body ?? []).find((x) => x.id === viewSess.id);
  ok('sessions grants_view：全局与在册台均 status=ok 且带出真实台名（grants 原数组不变）',
    JSON.stringify(sessViewBefore?.grants) === JSON.stringify(['workbench_list', `workbench_vars_set@${A}`, `workbench_vars_get@${B}`])
    && JSON.stringify(sessViewBefore?.grants_view) === JSON.stringify([
      { token: 'workbench_list', tool: 'workbench_list', wid: null, workbench_name: null, status: 'ok' },
      { token: `workbench_vars_set@${A}`, tool: 'workbench_vars_set', wid: A, workbench_name: 'scope-a', status: 'ok' },
      { token: `workbench_vars_get@${B}`, tool: 'workbench_vars_get', wid: B, workbench_name: 'scope-b', status: 'ok' },
    ]),
    JSON.stringify(sessViewBefore));

  r = await call('DELETE', `/api/workbenches/${A}`, null, AT);
  ok('删除台 A', r.status === 200 || r.status === 204, JSON.stringify(r.body));
  const sessViewAfter = ((await call('GET', '/api/mcp/sessions', null, AT)).body ?? []).find((x) => x.id === viewSess.id);
  // #452 G2：删台当场剔除指向它的 工具@台（不再等下次保存）；全局授权、别的台原样
  ok('sessions grants：台 A 删除后指向 A 的 工具@台 当场剔除，全局与台 B 原样且仍 ok',
    JSON.stringify(sessViewAfter?.grants) === JSON.stringify(['workbench_list', `workbench_vars_get@${B}`])
    && JSON.stringify(sessViewAfter?.grants_view) === JSON.stringify([
      { token: 'workbench_list', tool: 'workbench_list', wid: null, workbench_name: null, status: 'ok' },
      { token: `workbench_vars_get@${B}`, tool: 'workbench_vars_get', wid: B, workbench_name: 'scope-b', status: 'ok' },
    ]),
    JSON.stringify(sessViewAfter));
  ok('会话 s 原持有的 A 也当场剔除，B 保留', JSON.stringify(await grantsOf(s.id)) === JSON.stringify([`workbench_vars_set@${B}`]), JSON.stringify(await grantsOf(s.id)));
  {
    const d = dbw();
    let rows = [];
    try { rows = d.prepare("SELECT session_id, request_id, actor, grants_before, grants_after, note FROM mcp_grant_audit WHERE actor = 'system:workbench-delete' ORDER BY id").all(); } finally { d.close(); }
    const mine = (sid) => rows.filter((x) => x.session_id === sid && JSON.parse(x.grants_before).includes(`workbench_vars_set@${A}`));
    ok('剔除写审计：改到的会话各一行 grants_update，request_id 空，before 含 A、after 不含、其余原样',
      mine(viewSess.id).length === 1 && mine(s.id).length === 1
      && rows.every((x) => x.request_id === null && !JSON.parse(x.grants_after).some((t) => t.endsWith(`@${A}`)))
      && JSON.stringify(JSON.parse(mine(viewSess.id)[0].grants_after)) === JSON.stringify(['workbench_list', `workbench_vars_get@${B}`])
      && mine(viewSess.id)[0].note.includes(String(A)), JSON.stringify(rows));
    const d2 = dbw();
    let actions = [];
    try { actions = d2.prepare("SELECT DISTINCT action FROM mcp_grant_audit WHERE actor = 'system:workbench-delete'").all().map((x) => x.action); } finally { d2.close(); }
    ok('剔除的审计动作是 grants_update', JSON.stringify(actions) === '["grants_update"]', JSON.stringify(actions));
  }
  // 已撤销会话不改；没有指向 A 的会话不写审计
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`workbench_vars_set@${A}`, `workbench_vars_set@${B}`] }, AT);
  ok('台已删除：再加回已删台的 工具@台 400（已不再持有）', r.status === 400 && String(r.body?.error).includes('台不存在'), JSON.stringify(r.body));
  {
    const D = await wbCreate('scope-d');
    const kept = await newSession('scope-revoked-agent', [`workbench_vars_set@${D}`]);
    const other = await newSession('scope-other-agent', ['workbench_list', `workbench_vars_get@${B}`]);
    ok('撤销一个持有台 D 的会话', [200, 204].includes((await call('DELETE', `/api/mcp/sessions/${kept.id}`, null, AT)).status));
    const d = dbw();
    let n0 = 0; try { n0 = d.prepare("SELECT COUNT(*) AS n FROM mcp_grant_audit WHERE actor = 'system:workbench-delete'").get().n; } finally { d.close(); }
    ok('删除台 D', [200, 204].includes((await call('DELETE', `/api/workbenches/${D}`, null, AT)).status));
    const d3 = dbw();
    let revokedGrants = '', n1 = 0;
    try { revokedGrants = d3.prepare('SELECT grants FROM mcp_sessions WHERE id = ?').get(kept.id).grants; n1 = d3.prepare("SELECT COUNT(*) AS n FROM mcp_grant_audit WHERE actor = 'system:workbench-delete'").get().n; } finally { d3.close(); }
    ok('已撤销会话的授权不动、不写审计；没指向 D 的会话不动', JSON.stringify(JSON.parse(revokedGrants)) === JSON.stringify([`workbench_vars_set@${D}`]) && n1 === n0
      && JSON.stringify(await grantsOf(other.id)) === JSON.stringify(['workbench_list', `workbench_vars_get@${B}`]), `${revokedGrants} ${n0}->${n1}`);
  }
  r = await call('PUT', `/api/mcp/sessions/${s.id}/grants`, { grants: [`workbench_vars_set@${B}`, `workbench_vars_set@${A}`] }, AT);
  ok('台已删除：新加它的 工具@台 400', r.status === 400 && String(r.body?.error).includes('台不存在'), JSON.stringify(r.body));
  // ============ #452 G2：整库导入替换也剔除指向被删台的 工具@台 ============
  {
    const E = await wbCreate('imp-e'), F2 = await wbCreate('imp-f');
    const held = await newSession('imp-holder', ['workbench_list', `workbench_vars_set@${E}`, `workbench_vars_get@${F2}`]);
    const gone = await newSession('imp-revoked', [`workbench_vars_set@${E}`]);
    ok('（准备）撤销一个持有台 E 的会话', [200, 204].includes((await call('DELETE', `/api/mcp/sessions/${gone.id}`, null, AT)).status));
    const auditRows = () => { const d = dbw(); try { return d.prepare("SELECT session_id, request_id, action, grants_before, grants_after, note FROM mcp_grant_audit WHERE actor = 'system:import-replace' ORDER BY id").all(); } finally { d.close(); } };
    const revokedGrants = () => { const d = dbw(); try { return JSON.parse(d.prepare('SELECT grants FROM mcp_sessions WHERE id = ?').get(gone.id).grants); } finally { d.close(); } };
    // merge 不删台：授权原样、不写审计
    r = await call('POST', '/api/import?mode=merge', { workbenches: [{ name: 'imp-m', url: 'http://127.0.0.1:9/imp-m/' }] }, AT);
    ok('merge 导入不删台：授权原样、不写导入剔除审计', r.status === 200 && JSON.stringify(await grantsOf(held.id)) === JSON.stringify(['workbench_list', `workbench_vars_set@${E}`, `workbench_vars_get@${F2}`]) && auditRows().length === 0, JSON.stringify(r.body));
    // replace 删掉全部旧台：指向它们的 工具@台 都剔掉，全局授权原样
    r = await call('POST', '/api/import?mode=replace', { workbenches: [{ name: 'imp-new', url: 'http://127.0.0.1:9/imp-new/' }] }, AT);
    const after = await grantsOf(held.id);
    ok('replace 导入：指向被替换掉的台的 工具@台 当场剔除，全局授权原样', r.status === 200 && JSON.stringify(after) === JSON.stringify(['workbench_list']), JSON.stringify({ status: r.status, after }));
    const rows = auditRows();
    const mine = rows.filter((x) => x.session_id === held.id);
    ok('replace 剔除写审计：改到的会话各一行 grants_update，request_id 空，actor system:import-replace，before/after 如实',
      mine.length === 1 && mine[0].action === 'grants_update' && mine[0].request_id === null
      && JSON.parse(mine[0].grants_before).includes(`workbench_vars_set@${E}`) && JSON.stringify(JSON.parse(mine[0].grants_after)) === '["workbench_list"]'
      && mine[0].note.includes('导入'), JSON.stringify(rows));
    ok('replace 导入：已撤销会话的授权不动、不写审计', JSON.stringify(revokedGrants()) === JSON.stringify([`workbench_vars_set@${E}`]) && !rows.some((x) => x.session_id === gone.id), JSON.stringify(revokedGrants()));
    const newId = ((await call('GET', '/api/workbenches', null, AT)).body ?? []).find((w) => w.name === 'imp-new')?.id;
    ok('replace 导入后新卡片的台号不是旧号（AUTOINCREMENT，不会把旧授权接到新台上）', Number.isInteger(newId) && newId !== E && newId !== F2, String(newId));
  }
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
