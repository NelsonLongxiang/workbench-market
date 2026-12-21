#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 裁定一（属主 2026-12-11）：助理用它在节点团队里已有的席位身份办事，市场不另发令牌。
 * 席位用节点签名换来的 MCP 令牌，除了直接批给它的授予，还认「这个席位是某人的助理、那个人签给它的委托」，只认读。
 * 起真实服务器（隔离数据目录 + 假登录提供方），走真的换令牌、真的签委托、真的 MCP 调用。全是合成值。
 *   一 没签委托：读不了，目录里也没有。
 *   二 签了：五个读工具在批的那个台上能用；写类、别的台不行。
 *   三 别人拿不走：同宿主别的席位、别的宿主上同名席位、普通 MCP 会话。
 *   四 每次现判：撤委托、过期、撤助理标记、收回、改派、本人停用、本人权限没了、节点停用——下一次调用就不行。
 *   五 助理标记开关关着：整条路关掉。
 *
 *   node scripts/delegated-bench-test.mjs
 */
import { spawn } from './owned-script-fixture.mjs';
import { createServer as netServer } from 'node:net';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed } from './lib/area-seed.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = pathToFileURL(join(ROOT, 'scripts', 'identity-fake-preload.mjs')).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`.slice(0, 400)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => { const s = netServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const DATA = join(ROOT, 'tmp', 'delegated-bench-' + process.pid);
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;

let child, out = '';
async function start(extra = {}) {
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
    cwd: join(ROOT, 'server'),
    env: { ...process.env, IDENTITY_SEAM_ROOT: ROOT, DATA_DIR: DATA, PORT: String(PORT), WM_CONTROL_PORT: '0', NODE_ENV: 'test', MCP_GATEWAY: 'on', WM_BENCH_VIEWS: 'on', ADMIN_TOKEN: 'delegated-admin', MARKET_PUBLIC_URL: BASE, WM_OUTBOUND: 'off', REDIS_URL: '', WM_LOGIN_GATE: '', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const end = Date.now() + 40_000;
  while (Date.now() < end && child.exitCode === null) { try { if ((await fetch(BASE + '/api/health')).status === 200) return; } catch {} await sleep(200); }
  throw new Error('服务器没起来：' + out.slice(-1500));
}
async function stop() { if (child && child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); } }
const sql = (text, ...args) => { const d = new DatabaseSync(join(DATA, 'workbench-market.db'), { timeout: 5000 }); try { d.exec('PRAGMA busy_timeout = 5000'); return /^\s*select|returning/i.test(text) ? d.prepare(text).all(...args) : d.prepare(text).run(...args); } finally { d.close(); } };
const api = async (method, path, session, body) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: `session_id=${session}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, body: json };
};

/** 一台合成宿主 */
function host(name) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pk = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const full = 'sha256:' + createHash('sha256').update(Buffer.from(pk, 'base64')).digest('hex');
  return { name, key: privateKey, pk, full, id: full.slice(7, 15), root: `https://${name}.example.test`, team: `${name}/canvas/main` };
}
const now = () => new Date().toISOString();
function seedHost(h, seats) {
  sql("INSERT INTO a2a_peers (id, root_url, zone, public_key, key_fingerprint, status, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'test', ?, ?)", `peer_${h.id}`, h.root, h.name, h.pk, h.full, now(), now());
  sql('INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, ?, ?, ?)', h.id, h.root, h.full, h.name, now(), now());
  for (const [seat, seatId] of seats) sql("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成席', 'assistant', ?)", h.root, h.full, h.id, h.team, seat, seatId, now());
}
let nonce = 0;
async function seatToken(h, seatId) {
  const b = { v: 1, root: h.root, host: h.id, seat_id: seatId, ts: Date.now(), nonce: `n${String(++nonce).padStart(15, '0')}`, aud: BASE };
  const sig = edSign(undefined, Buffer.from(JSON.stringify(['wm-seat-token/1', b.root, b.host, b.seat_id, b.ts, b.nonce, b.aud])), h.key).toString('base64');
  const r = await fetch(BASE + '/api/a2a/seat-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...b, sig }) });
  const j = await r.json();
  if (!j.token) throw new Error('换不到席位令牌：' + JSON.stringify(j));
  return j.token;
}
const rpc = async (token, method, params) => (await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
async function tool(token, name, args) {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  const text = r.result?.content?.[0]?.text ?? '';
  let json = null; try { json = JSON.parse(text); } catch {}
  // answered 才算放行：整张令牌被拒时应答是另一种形状，既没有 result 也没有 JSON-RPC 的错误码
  return { answered: r.result !== undefined, rpcError: r.error?.code ?? null, isError: r.result?.isError === true, json, text };
}
const listed = async (token) => ((await rpc(token, 'tools/list', {})).result?.tools ?? []).map((t) => t.name);
const READS = ['dataset_list', 'dataset_query', 'view_get', 'view_versions', 'view_diff'];
const WRITES = ['dataset_define', 'dataset_replace', 'dataset_upsert', 'dataset_append', 'dataset_delete_rows', 'view_put', 'view_rollback'];
const can = async (token, bench = 'bench-pd') => { const r = await tool(token, 'dataset_list', { bench }); return r.answered && !r.isError; };

const H1 = host('node-one'), H2 = host('node-two');
const MINE = { host: H1.id, team: H1.team, seat: 'node-one/00000001', seat_id: 'seat-mine' };

try {
  await start();
  const A = SESSIONS.alpha;
  await api('GET', '/api/person/delegations', A);
  await api('GET', '/api/person/delegations', SESSIONS.beta);
  // 部门已清退：台绑领域 alpha，本人的读写权是这个领域的领域成员授予，直接写库造（scripts/lib/area-seed.mjs）
  const seed = areaSeed(join(DATA, 'workbench-market.db'));
  seed.area('alpha', '合成领域甲');
  seed.grant('user:alpha', 'area-member', 'area:alpha');
  for (const slug of ['bench-pd', 'bench-other']) sql("INSERT INTO bench_views (slug, title, created_by, created_at, department_id, team_host, team, workbench_id) VALUES (?, '合成台', 'test', ?, 'alpha', '', '', NULL)", slug, Date.now());
  seedHost(H1, [['node-one/00000001', 'seat-mine'], ['node-one/00000002', 'seat-else']]);
  seedHost(H2, [['node-two/00000001', 'seat-mine']]);
  const assignment = Number(sql("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, assistant, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, 'user:alpha', 'cli', ?, 1, ?, ?) RETURNING id", MINE.host, MINE.team, MINE.seat, MINE.seat_id, Date.now(), H1.root, H1.full)[0].id);
  const mine = await seatToken(H1, 'seat-mine');
  const sibling = await seatToken(H1, 'seat-else');
  const twin = await seatToken(H2, 'seat-mine');

  console.log('一、没签委托');
  ok('读不了', !(await can(mine)));
  ok('目录里没有这些读工具', !(await listed(mine)).some((n) => READS.includes(n)));

  console.log('二、签了以后');
  const sign = async () => api('POST', '/api/person/delegations', A, { seat: MINE, scopes: ['bench:read'], benches: ['bench-pd'], expires_in_days: 7 });
  const issued = await sign();
  ok('本人签委托成功', issued.status === 201, issued);
  const delegationId = issued.body?.delegation?.id ?? issued.body?.id;
  const names = await listed(mine);
  ok('目录里多了五个读工具，没有写工具', READS.every((n) => names.includes(n)) && !WRITES.some((n) => names.includes(n)), names.filter((n) => READS.includes(n) || WRITES.includes(n)));
  const list = await tool(mine, 'dataset_list', { bench: 'bench-pd' });
  ok('dataset_list 读得到', list.answered && !list.isError && Array.isArray(list.json?.datasets), list);
  const view = await tool(mine, 'view_get', { bench: 'bench-pd' });
  const versions = await tool(mine, 'view_versions', { bench: 'bench-pd' });
  ok('view_get、view_versions 过得了授权', view.answered && !view.isError && versions.answered, [view, versions]);
  const q = await tool(mine, 'dataset_query', { bench: 'bench-pd', query: { dataset: 'none' } });
  ok('dataset_query 过得了授权（数据集不存在是另一回事）', q.answered, q);
  ok('服务端日志记下是替谁、凭哪份委托', out.split('\n').some((l) => l.includes('"source":"delegated-bench"') && l.includes('"by":"user:alpha"') && l.includes(delegationId)), out.slice(-300));
  const writes = [];
  for (const name of WRITES) writes.push([name, (await tool(mine, name, { bench: 'bench-pd' })).rpcError]);
  ok('写类工具一个都调不了', writes.every(([, e]) => e === -32601), writes);
  ok('没写进委托的台读不了', !(await can(mine, 'bench-other')));
  // 本人有写权时签得出带写作用域的委托；这一片照样不认写
  seed.grant('user:alpha', 'area-lead', 'area:alpha');
  const wide = await api('POST', '/api/person/delegations', A, { seat: MINE, scopes: ['bench:read', 'bench:write', 'view'], benches: ['bench-pd'], expires_in_days: 7 });
  ok('前提：带写作用域的委托签得出来', wide.status === 201, wide);
  const w2 = await tool(mine, 'dataset_define', { bench: 'bench-pd', definition: { name: 'x', columns: [{ name: 'a', type: 'text' }] } });
  ok('委托里带了写的作用域、本人也有写权：照样不认写', w2.rpcError === -32601, w2);
  await api('DELETE', `/api/person/delegations/${wide.body?.delegation?.id ?? wide.body?.id}`, A);
  sql("UPDATE grants SET status = 'revoked' WHERE principal_id = 'user:alpha' AND role = 'area-lead'");

  console.log('三、别人拿不走');
  ok('同一宿主的别的席位不行', !(await can(sibling)));
  ok('别的宿主上同一个席位号不行', !(await can(twin)));
  ok('这两个的目录里也没有', !(await listed(sibling)).includes('dataset_list') && !(await listed(twin)).includes('dataset_list'));
  const plain = await (await fetch(BASE + '/api/mcp/sessions', { method: 'POST', headers: { 'x-admin-token': 'delegated-admin', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'plain-session', grants: [] }) })).json();
  ok('普通 MCP 会话不行', typeof plain.token === 'string' && !(await can(plain.token)), plain);

  console.log('四、每次现判');
  ok('前提：现在读得到', await can(mine));
  const cases = [
    ['撤掉助理标记', 'UPDATE seat_assignments SET assistant = 0 WHERE id = ?', 'UPDATE seat_assignments SET assistant = 1 WHERE id = ?', [assignment]],
    ['席位收回', `UPDATE seat_assignments SET ended_at = ${Date.now() + 1000} WHERE id = ?`, 'UPDATE seat_assignments SET ended_at = NULL WHERE id = ?', [assignment]],
    ['席位改派给别人', "UPDATE seat_assignments SET principal_id = 'user:beta' WHERE id = ?", "UPDATE seat_assignments SET principal_id = 'user:alpha' WHERE id = ?", [assignment]],
    ['分配记的节点钥匙对不上', `UPDATE seat_assignments SET key_fingerprint = 'sha256:${'1'.repeat(64)}' WHERE id = ?`, `UPDATE seat_assignments SET key_fingerprint = '${H1.full}' WHERE id = ?`, [assignment]],
    ['本人停用', "UPDATE principals SET status = 'disabled' WHERE id = ?", "UPDATE principals SET status = 'active' WHERE id = ?", ['user:alpha']],
  ];
  for (const [name, change, undo, args] of cases) {
    sql(change, ...args);
    const during = await can(mine);
    sql(undo, ...args);
    ok(`${name} → 下一次就读不了；改回来又行`, !during && await can(mine));
  }
  sql("UPDATE grants SET status = 'revoked' WHERE principal_id = 'user:alpha' AND role = 'area-member'");
  const noRight = await can(mine);
  seed.grant('user:alpha', 'area-member', 'area:alpha');
  ok('本人自己的权限撤了 → 助理也读不了；重新给了又行', !noRight && await can(mine));
  sql("UPDATE a2a_peers SET status = 'disabled' WHERE root_url = ?", H1.root);
  const dead = (await rpc(mine, 'tools/call', { name: 'dataset_list', arguments: { bench: 'bench-pd' } }));
  sql("UPDATE a2a_peers SET status = 'active' WHERE root_url = ?", H1.root);
  ok('节点停用 → 令牌本身就不认', !dead.result, dead);
  const revoked = await api('DELETE', `/api/person/delegations/${delegationId}`, A);
  ok('本人撤销 → 立即读不了，目录里也没了', revoked.status === 200 && !(await can(mine)) && !(await listed(mine)).includes('dataset_list'), revoked);
  sql(`INSERT INTO person_delegations (id, principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, created_at, expires_at)
    SELECT 'expired-synthetic', principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, 0, 1 FROM person_delegations WHERE id = ?`, delegationId);
  ok('过期的委托不算数', !(await can(mine)));

  console.log('五、助理标记开关关着');
  await sign();
  ok('前提：重新签了又读得到', await can(mine));
  await stop();
  await start({ WM_ASSISTANT_SEAT_MARK: 'off' });
  const again = await seatToken(H1, 'seat-mine');
  ok('开关关着：读不了、目录里没有', !(await can(again)) && !(await listed(again)).includes('dataset_list'));
} catch (e) {
  fail++;
  console.log('  ✗ 跑不下去：' + String(e?.stack ?? e).slice(0, 800));
} finally {
  await stop();
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`delegated-bench-test: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
