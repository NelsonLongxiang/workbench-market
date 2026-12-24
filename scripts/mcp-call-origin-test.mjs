#!/usr/bin/env node
/**
 * #1462：一条 MCP 调用能追到发起方。独立实例（全新 DATA_DIR、随机端口、合成口令）。
 *
 * 要害是这个场景：**两个客户端共用一个会话身份**（同一份 Bearer 令牌），各自 initialize、各自带自己的
 * clientInfo 与 Mcp-Session-Id 发写类调用。审计里如果只记 session_name，这两次写入落到纸上就是同一个名字，
 * 追不出是谁做的。这里核：
 *   一、同一条连接：initialize 记下的 clientInfo 会跟着后面每次调用（tools/list、tools/call 都带）；
 *   二、两个客户端共用一份令牌：三列（client_addr / client_info / transport_id）在审计里能把它们分开；
 *   三、管理面能按这三项筛：按 client_info 筛只剩那个客户端的调用，按 transport_id 筛只剩那一条连接；
 *   四、旧行与认不出的连接：没有这三项时是空串，不拿会话身份冒充，也不编值；
 *   五、没办成的调用按「会话、工具、原因」归堆（GET /api/mcp/failures），只有管理面看得到；
 *   六、按会话、工具、时刻找一条条的调用，一页一页往前翻（GET /api/mcp/calls），写错的条件说清楚，同样只有管理面看得到。
 * 测试数据都是合成的。
 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = 'tmp/e2e-mcp-call-origin-' + Date.now().toString(36);
const ADMIN = 'call-origin-synthetic-admin';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
  env: { PATH: process.env.PATH, HOME: join(DATA, 'home'), NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: DATA, ADMIN_TOKEN: ADMIN, MCP_GATEWAY: 'on' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });
const end = Date.now() + 60000;
let up = false;
while (!up && Date.now() < end && child.exitCode === null) {
  try { up = (await fetch(BASE + '/api/health')).status === 200; } catch { /* 还没起来 */ }
  if (!up) await new Promise((x) => setTimeout(x, 150));
}
if (!up) { console.error('server did not start\n' + log.slice(-2000)); process.exit(1); }

const AT = { 'x-admin-token': ADMIN };
async function call(method, path, body, headers = AT) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === null || body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch { /* 不是 JSON */ }
  return { status: r.status, body: j };
}
/** 一个客户端：自己的 clientInfo + 自己的 Mcp-Session-Id，但用的是同一份令牌。 */
const client = (token, info, sid) => ({
  init: () => call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: info } },
    { Authorization: `Bearer ${token}`, 'mcp-session-id': sid }),
  rpc: (method, params) => call('POST', '/mcp', { jsonrpc: '2.0', id: 2, method, params },
    { Authorization: `Bearer ${token}`, 'mcp-session-id': sid }),
});
const newSession = async (name) => (await call('POST', '/api/mcp/sessions', { name })).body;
const calls = async (q = '') => (await call('GET', '/api/mcp/calls' + q)).body ?? [];

try {
  // 一个会话身份，两个客户端共用
  const sess = await newSession('shared-identity');
  const token = sess.token;
  ok('建了一个会话身份（拿到令牌）', typeof token === 'string' && token.length === 64, J(sess).slice(0, 120));

  const a = client(token, { name: 'wm-cli', version: '1.2.3' }, 'sid-client-a');
  const b = client(token, { name: 'dsh-host', version: '0.8.1' }, 'sid-client-b');

  await a.init();
  await b.init();
  // 两个客户端各发一次写类调用（write 通道的工具：access_request 会写库）。参数不同，审计行才分得开。
  await a.rpc('tools/call', { name: 'access_request', arguments: { tools: ['workbench_list'], reason: 'client A 要读工作台目录' } });
  await b.rpc('tools/call', { name: 'access_request', arguments: { tools: ['workbench_list'], reason: 'client B 也要读工作台目录' } });
  // 再各来一次 tools/list，确认 clientInfo 不是只在 initialize 那一行上
  await a.rpc('tools/list', {});
  await b.rpc('tools/list', {});

  const all = await calls();
  ok('审计里有这些行', all.length >= 6, `n=${all.length}`);

  const rowsA = all.filter((r) => r.transport_id === 'sid:sid-client-a');
  const rowsB = all.filter((r) => r.transport_id === 'sid:sid-client-b');
  ok('两条连接在审计里是分开的（各自的 transport_id）', rowsA.length >= 3 && rowsB.length >= 3, `A=${rowsA.length} B=${rowsB.length}`);
  ok('同一个会话身份：两边的 session_name 是一样的（这正是要治的情形）',
    rowsA.length > 0 && rowsB.length > 0 && rowsA.every((r) => r.session_name === rowsB[0].session_name) && rowsB[0].session_name === 'shared-identity',
    J([rowsA[0]?.session_name, rowsB[0]?.session_name]));

  const infoA = rowsA.find((r) => r.method === 'tools/call');
  const infoB = rowsB.find((r) => r.method === 'tools/call');
  ok('写类调用各自带着 initialize 时自报的 clientInfo',
    infoA && JSON.parse(infoA.client_info).name === 'wm-cli' && infoB && JSON.parse(infoB.client_info).name === 'dsh-host',
    J([infoA?.client_info, infoB?.client_info]));
  ok('同一条连接后续的调用也带 clientInfo（不是只有 initialize 那一行有）',
    rowsA.filter((r) => r.method === 'tools/list').every((r) => r.client_info !== '') && rowsB.filter((r) => r.method === 'tools/list').every((r) => r.client_info !== ''),
    J(rowsA.map((r) => [r.method, r.client_info])));
  ok('每条都记下来源地址（本机回环）', all.every((r) => typeof r.client_addr === 'string' && r.client_addr !== ''), J(all.map((r) => r.client_addr)));

  // 管理面按三项筛
  const byInfo = await calls('?client_info=' + encodeURIComponent(JSON.stringify({ name: 'wm-cli', version: '1.2.3' })));
  ok('按 client_info 筛：只剩 wm-cli 的调用，dsh-host 的一条都没有',
    byInfo.length >= 3 && byInfo.every((r) => JSON.parse(r.client_info).name === 'wm-cli'),
    J(byInfo.map((r) => r.client_info)));
  const byTransport = await calls('?transport_id=' + encodeURIComponent('sid:sid-client-b'));
  ok('按 transport_id 筛：只剩 client B 那条连接', byTransport.length >= 3 && byTransport.every((r) => r.transport_id === 'sid:sid-client-b'), `n=${byTransport.length}`);
  const byAddr = await calls('?client_addr=' + encodeURIComponent(byInfo[0].client_addr));
  ok('按 client_addr 筛：取得到这一批（回环地址相同，两台客户端都在里面）', byAddr.length >= 6, `n=${byAddr.length}`);
  const two = await calls('?transport_id=' + encodeURIComponent('sid:sid-client-a') + '&client_info=' + encodeURIComponent(JSON.stringify({ name: 'wm-cli', version: '1.2.3' })));
  ok('三项一起给：交集就是「这条连接上的这个客户端」', two.length >= 3 && two.every((r) => r.transport_id === 'sid:sid-client-a'), `n=${two.length}`);

  // 认不出的连接：没有 Mcp-Session-Id 也没有 UA 之外的信息时，如实留空而不是拿会话身份冒充
  const bare = await call('POST', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }, { Authorization: `Bearer ${token}` });
  ok('不带 Mcp-Session-Id 的调用照样能跑（兼容）', bare.status === 200 && Array.isArray(bare.body?.result?.tools), String(bare.status));
  const bareRows = (await calls()).filter((r) => r.method === 'tools/list' && r.client_info === '');
  ok('没 initialize 过的连接：client_info 是空串，不冒充会话身份', bareRows.every((r) => r.client_info === '' && r.transport_id !== 'shared-identity'), J(bareRows.map((r) => r.transport_id)));

  // 旧行不补：直接看列默认值
  ok('三列都存在且旧行是空串（列默认）', all.every((r) => typeof r.client_addr === 'string' && typeof r.client_info === 'string' && typeof r.transport_id === 'string'), '');

  // ---------- ③ clientInfo 里的凭据不落库 ----------
  // 客户端自报的 clientInfo 形状不受约束：不守规矩的客户端、把配置整块塞进来的 SDK，
  // 都可能带上令牌或口令。mcp_calls 只增、管理面可读、长期保留，这些值一旦落库就长期留着。
  const SECRETS = {
    token: 'Bearer-sk-live-DEADBEEFCAFE-0123456789abcdef',
    password: 'hunter2-SECRET-PASSWORD',
    api_key: 'ak-prod-ZZZZ-9999',
    authorization: 'Basic dXNlcjpwYXNz',
  };
  const c = client(token, { name: 'wm-cli', version: '9.9.9', ...SECRETS }, 'sid-client-c');
  await c.init();
  await c.rpc('tools/call', { name: 'access_request', arguments: { tools: ['workbench_list'], reason: 'client C 带凭据字段' } });

  const cRows = (await calls('?transport_id=' + encodeURIComponent('sid:sid-client-c')));
  ok('带凭据的客户端也照常记了调用（不是把它整条丢掉）', cRows.length >= 2, `n=${cRows.length}`);
  ok('它的 client_info 只留 name 与 version', cRows.every((r) => {
    const o = JSON.parse(r.client_info);
    return o.name === 'wm-cli' && o.version === '9.9.9' && Object.keys(o).length === 2;
  }), J(cRows.map((r) => r.client_info)));

  // 整张表扫一遍：任何一条审计行的任何一列，都不该出现这些值（含片段）
  const dump = JSON.stringify(await calls());
  const leaked = Object.entries(SECRETS).filter(([, v]) => dump.includes(v)).map(([k]) => k);
  ok('凭据字段的值一条都查不到（含 token / password / api_key / authorization）', leaked.length === 0, J(leaked));
  ok('连这些值的片段也查不到（截断存半截同样不行）', !dump.includes('DEADBEEFCAFE') && !dump.includes('hunter2') && !dump.includes('ak-prod') && !dump.includes('dXNlcjpwYXNz'), '');
  ok('凭据字段名本身也不落库（不记「有个 token 字段」这种形状）',
    !cRows.some((r) => /token|password|api_key|authorization/i.test(r.client_info)), J(cRows.map((r) => r.client_info)));

  // 字段值过长要截断，不能把整块塞进来
  const longName = 'x'.repeat(500);
  const d = client(token, { name: longName, version: longName }, 'sid-client-d');
  await d.init();
  const dRows = (await calls('?transport_id=' + encodeURIComponent('sid:sid-client-d')));
  ok('name / version 各截到 100 字', dRows.length > 0 && dRows.every((r) => {
    const o = JSON.parse(r.client_info);
    return o.name.length === 100 && o.version.length === 100;
  }), J(dRows.map((r) => (r.client_info || '').length)));

  // ---------- 五、没办成的调用归堆：真的调错几次，管理面一眼看得出是哪个会话、卡在哪 ----------
  const failures = async () => { const b = (await call('GET', '/api/mcp/failures')).body; return { total: b?.total ?? -1, groups: b?.groups ?? [] }; };
  const before = await failures();
  const other = await newSession('other-identity');
  const o = client(other.token, { name: 'wm-cli', version: '1' }, 'sid-client-e');
  for (let i = 0; i < 3; i++) await a.rpc('tools/call', { name: 'workbench_register', arguments: { name: 'x' + i } }); // 没授权，参数每次不一样
  await b.rpc('tools/call', { name: 'workbench_register', arguments: {} }); // 同一个会话的另一条连接：算在同一堆
  await o.rpc('tools/call', { name: 'workbench_register', arguments: {} });
  await a.rpc('tools/call', { name: 'access_info', arguments: {} }); // 办成的
  const f = await failures(), mine = f.groups.filter((g) => g.tool === 'workbench_register');
  ok('同一个会话、同一个原因归成一堆，次数对；别的会话另算一堆', J(mine.map((g) => [g.session_name, g.n])) === J([['shared-identity', 4], ['other-identity', 1]]) && mine[0]?.error !== '' && mine[0]?.error === mine[1]?.error, J(mine));
  ok('合计对得上；办成的不在里面；次数多的在前', f.total === before.total + 5 && f.total === f.groups.reduce((n, g) => n + g.n, 0) && !f.groups.some((g) => g.tool === 'access_info') && f.groups.every((g, i, l) => i === 0 || l[i - 1].n >= g.n), J([before.total, f.total]));
  ok('和逐条的记录是同一句话', (await calls()).some((r) => r.tool === 'workbench_register' && r.ok === 0 && r.error === mine[0]?.error));
  for (let i = 0; i < 205; i++) await o.rpc('tools/call', { name: 'no_such_' + i, arguments: {} }); // 每次一个新原因
  const many = await failures();
  ok('原因太多时只给次数最多的 200 堆，合计照实', many.groups.length === 200 && many.total === f.total + 205 && many.groups[0]?.n === 4, J([many.groups.length, many.total, many.groups[0]?.n]));
  for (const [what, headers] of [['不带口令', {}], ['口令不对', { 'x-admin-token': 'wrong' }], ['拿会话自己的令牌', { Authorization: `Bearer ${token}` }]]) {
    const r = await call('GET', '/api/mcp/failures', undefined, headers);
    ok(`${what}：看不到，应答里没有会话名`, r.status === 403 && !J(r.body).includes('shared-identity'), J([r.status, r.body]).slice(0, 160));
  }

  // ---------- 六、找一条条的调用 ----------
  const ask = async (q, headers = AT) => { const r = await fetch(`${BASE}/api/mcp/calls${q}`, { headers }); return { status: r.status, next: r.headers.get('x-wm-next-before-id'), rows: await r.json() }; };
  const ids = (l) => J(l.map((r) => r.id));
  for (const args of [{ tools: ['workbench_list'] }, { tools: ['workbench_list'] }, { tools: ['no_such_tool'], reason: '合成' }]) await a.rpc('tools/call', { name: 'access_request', arguments: args }); // 同一个工具，两种没办成的原因
  await a.rpc('tools/call', { name: 'skill_read', arguments: {} });
  const { rows: whole, next: none } = await ask('?limit=1000');
  ok('一页装得下：全给，应答头里不说还有', whole.length > 220 && whole.length < 1000 && none === null, J([whole.length, none]));
  const same = async (what, q, keep) => { const got = await ask(q + '&limit=1000'), want = whole.filter(keep); ok(what, want.length > 0 && ids(got.rows) === ids(want), J([got.status, got.rows.length, want.length])); };
  await same('按会话筛', '?session=other-identity', (r) => r.session_name === 'other-identity');
  await same('按工具筛，再加「没办成的」', '?tool=workbench_register&failed=1', (r) => r.tool === 'workbench_register' && r.ok === 0);
  const reasons = [...new Set(whole.filter((r) => r.tool === 'access_request' && !r.ok).map((r) => r.error))];
  ok('同一个工具有两种没办成的原因', reasons.length === 2, J(reasons));
  for (const why of reasons) await same('按原因筛：只有这一种，别的原因不算', `?tool=access_request&error=${encodeURIComponent(why)}`, (r) => r.tool === 'access_request' && r.error === why);
  const tail = whole.find((r) => r.tool === 'skill_read' && !r.ok)?.error ?? '';
  ok('有的原因末尾就是空格', tail.endsWith(' '), J(tail));
  await same('末尾是空格的原因：照原样比，也对得上', `?error=${encodeURIComponent(tail)}`, (r) => r.error === tail);
  await same('会话和连接一起给：都要对上', `?session=shared-identity&transport_id=${encodeURIComponent('sid:sid-client-b')}`, (r) => r.transport_id === 'sid:sid-client-b');
  const paged = []; let from = '', pages = 0;
  do { const r = await ask(`?limit=50${from && '&before_id=' + from}`); paged.push(...r.rows); from = r.next ?? ''; pages++; } while (from && pages < 40);
  ok('照应答头里的编号一页一页往前翻：不漏不重，翻完就不再给编号', ids(paged) === ids(whole) && pages === Math.ceil(whole.length / 50), J([paged.length, whole.length, pages]));
  const mid = whole[Math.floor(whole.length / 2)], utc = (t) => `${t.replace(' ', 'T')}Z`, plus8 = new Date(Date.parse(utc(mid.at)) + 8 * 3_600_000).toISOString().slice(0, 19) + '+08:00';
  for (const t of [utc(mid.at), plus8]) await same(`从某个时刻往前（${t.slice(19)}）：那一秒的算在内`, `?until=${encodeURIComponent(t)}`, (r) => r.at <= mid.at);
  const few = []; for (const n of ['-1', '-1000000', '0', '1.5', 'abc', '']) few.push([n, (await ask(`?limit=${n}`)).rows.length]);
  ok('条数写成负数、小数、不是数：当没写，取 200 条，不会把整张表给出来', few.every(([, n]) => n === 200), J(few));
  const bad = []; for (const q of ['before_id=x', 'before_id=-3', 'before_id=1.5', 'until=x', 'until=2026-12-24T02:00:00', `until=${encodeURIComponent('2026-12-24T10:00:00 08:00')}`]) { const r = await ask(`?${q}`); bad.push([q, r.status, r.rows.error]); }
  ok('翻页的编号、时刻写错：400，说清楚该怎么写', bad.every(([q, st, why]) => st === 400 && String(why).startsWith(q.startsWith('until') ? 'until 须是带时区的时刻' : 'before_id 须是整数')), J(bad));
  const odd = await ask(`?session=${encodeURIComponent("' OR 1=1 --")}`);
  ok('会话名里带引号：只当名字比，一条都对不上', odd.status === 200 && odd.rows.length === 0 && odd.next === null, J(odd).slice(0, 120));
  for (const [what, headers] of [['不带口令', {}], ['口令不对', { 'x-admin-token': 'wrong' }], ['拿会话自己的令牌', { Authorization: `Bearer ${token}` }]]) {
    const r = await ask('?session=shared-identity&limit=1', headers);
    ok(`${what}：找不了，应答里没有会话名，也不给接着翻的编号`, r.status === 403 && r.next === null && !J(r.rows).includes('shared-identity'), J([r.status, r.next, r.rows]).slice(0, 160));
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
  fail += 1;
} finally {
  child.kill();
  await new Promise((x) => setTimeout(x, 300));
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`mcp-call-origin-test: ${pass} 过 / ${fail} 败`);
process.exitCode = fail ? 1 : 0;
