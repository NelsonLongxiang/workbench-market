#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 B-3 第三片（最小部分）：按人代办委托的对外面——本人签、列、撤的路由（server/src/routes/person-delegations.ts）。
 * 起真实服务器（隔离数据目录 + 假登录提供方，只在 NODE_ENV=test 下干活），走真 HTTP：
 * 种数据照 person-delegations-unit 的姿势（直接 SQL 种名册席位、分配行、领域与授予；不起第二套服务）：
 *   一 未登录/认不出：列、签、撤都 401。
 *   二 列：200、空清单也是 200，带期限上限（1..90 缺省 30）与可委托作用域；alpha 看不到 beta 的委托。
 *   三 签：alpha 在自己的助理席位上签成功 201、status=active、principal 是本人；不认识的字段 400、坏期限 400、
 *      别人的助理席位 403——错误码沿用服务层的 person_delegation_*。
 *   四 撤：别人撤我的 404（不泄露存在性）、不存在的 id 404、本人撤自己的 200、已撤的再撤 404。
 *   五 撤完读回：status=revoked。
 *
 *   node scripts/person-delegations-route-test.mjs
 */
import { spawn } from './owned-script-fixture.mjs';
import { createServer as netServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed } from './lib/area-seed.mjs';

const PRELOAD = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'identity-fake-preload.mjs')).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const port = async () => { const s = netServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DATA = resolve('tmp/person-delegations-route');
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });

const PM = await port();
const BASE = `http://127.0.0.1:${PM}`;
const H = (session) => ({ cookie: `session_id=${session}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' });
const api = async (method, path, session, body) => {
  const r = await fetch(BASE + path, { method, headers: H(session), body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};
// 跨站的同一个请求：cookie 照带（是本人），但 Origin 是外站、sec-fetch-site 是 cross-site
const apiX = async (method, path, session, body) => {
  const r = await fetch(BASE + path, { method, headers: { ...H(session), origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
  cwd: 'server',
  env: { ...process.env, IDENTITY_SEAM_ROOT: resolve('.'), DATA_DIR: DATA, PORT: String(PM), WM_CONTROL_PORT: '0', NODE_ENV: 'test', MCP_GATEWAY: 'off', ADMIN_TOKEN: 'pd-admin', MARKET_PUBLIC_URL: BASE, WM_A2A_DIRECT_SIG: '', WM_LOGIN_GATE: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });
async function ready() { const end = Date.now() + 30000; while (Date.now() < end) { try { if ((await fetch(BASE + '/api/health')).status === 200) return true; } catch {} await sleep(250); } return false; }
try {
  if (!(await ready())) { console.log('  ✗ 服务器没起来'); console.log(out.slice(-1500)); throw new Error('服务器没起来'); }
  ok('服务器起来了', true);

  const A = SESSIONS.alpha, B = SESSIONS.beta;
  const NOPE = 'not-a-real-session-12345';

  // —— 种数据：人、领域与授予、台、名册席位、分给本人并标助理（照 person-delegations-unit 的姿势） ——
  // 等等库文件：ready 只代表 HTTP 起来了，库在第一次被碰时才开。直接打开种行。
  const d0 = new DatabaseSync(join(DATA, 'workbench-market.db'), { timeout: 5000 });
  d0.exec('PRAGMA busy_timeout = 5000');
  let seeded = '';
  try {
    // 人不在这里种：直接 INSERT principals 行（不带 principal_identities 绑定行）会让身份解析按
    // 「已有主体未绑定到本提供方」拒绝认领（principal.ts:175 的 unbound 分支），登录反而通不过。
    // 第一次带假会话的请求会自动建人并绑定（真实平台对新人就是这么做的），下面第一条 GET 就是。
    // 部门已清退：台绑领域 alpha，本人在这个领域的领域成员授予直接写库造（scripts/lib/area-seed.mjs）
    const seed = areaSeed(join(DATA, 'workbench-market.db'));
    seed.area('alpha', '合成领域甲');
    seed.grant('user:alpha', 'area-member', 'area:alpha');
    seeded = 'ok';
  } catch (e) { seeded = 'ERR ' + String(e.message).slice(0, 120); }
  d0.close();
  ok('种数据完成', seeded === 'ok', seeded);

  // —— 一、未登录/认不出一律 401 ——
  const anonList = await fetch(BASE + '/api/person/delegations');
  ok('未登录列委托 401', anonList.status === 401);
  const anonIssue = await fetch(BASE + '/api/person/delegations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
  ok('未登录签委托 401', anonIssue.status === 401);
  const anonRevoke = await fetch(BASE + '/api/person/delegations/whatever', { method: 'DELETE' });
  ok('未登录撤委托 401', anonRevoke.status === 401);
  const stranger = await api('GET', '/api/person/delegations', NOPE);
  ok('认不出的会话列委托 401', stranger.status === 401);
  // 管理口令不是「人」：带 x-admin-token 也签不了（签委托是人的事，不走管理员面）
  {
    const r = await fetch(BASE + '/api/person/delegations', { method: 'POST', headers: { 'x-admin-token': 'pd-admin', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify({ seat: {}, scopes: [], benches: [] }) });
    ok('管理口令签委托也 401（口令不是人）', r.status === 401, String(r.status));
  }

  // —— 二、列 ——
  const empty = await api('GET', '/api/person/delegations', A);
  ok('列委托 200', empty.status === 200);
  ok('空清单是数组', Array.isArray(empty.body?.delegations) && empty.body.delegations.length === 0);
  ok('带上限（1..90 缺省 30）', empty.body?.limits?.min_expires_in_days === 1 && empty.body?.limits?.max_expires_in_days === 90 && empty.body?.limits?.default_expires_in_days === 30);
  ok('带可委托作用域', Array.isArray(empty.body?.scopes) && empty.body.scopes.includes('bench:read'));

  // —— 造台：直接种 bench_views 行（createBench 在服务进程里才能调；测试进程写同一库，绑到领域 alpha） ——
  const slug = 'bench-pd';
  {
    const d2 = new DatabaseSync(join(DATA, 'workbench-market.db'), { timeout: 5000 });
    d2.exec('PRAGMA busy_timeout = 5000');
    try {
      d2.prepare("INSERT OR IGNORE INTO bench_views (slug, title, created_by, created_at, department_id, team_host, team, workbench_id) VALUES ('bench-pd', '委托路由测试台', 'route-test', ?, 'alpha', '', '', NULL)").run(Date.now());
    } finally { d2.close(); }
  }
  ok('种台完成', true);

  // —— 三、签 ——
  const HOST = 'a1b2c3d4', ROOT1 = 'https://node1.synthetic.invalid', FP1 = 'sha256:' + 'a1'.repeat(32), TEAM = 'team-pd';
  const iso = new Date().toISOString();
  const d1 = new DatabaseSync(join(DATA, 'workbench-market.db'), { timeout: 5000 });
  d1.exec('PRAGMA busy_timeout = 5000');
  try {
    d1.prepare('INSERT OR IGNORE INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('peer-pd', ROOT1, 'zone-pd', '合成节点', 'active', FP1, 'cli', iso, iso);
    d1.prepare('INSERT OR IGNORE INTO a2a_roster_nodes (host, peer_root, peer_zone, reported_at, received_at, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?)').run(HOST, ROOT1, 'zone-pd', iso, iso, FP1);
    d1.prepare('INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)').run(ROOT1, FP1, HOST, TEAM, 'zone-pd/00000001', 'seat-pd-000001', 'alpha 的助理席位', 'member', iso, iso);
    d1.prepare('INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)').run(ROOT1, FP1, HOST, TEAM, 'zone-pd/00000002', 'seat-pd-000002', 'beta 的助理席位', 'member', iso, iso);
    d1.prepare("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint, assistant) VALUES (?, ?, ?, ?, 'user:alpha', 'cli', ?, ?, ?, 1)").run(HOST, TEAM, 'zone-pd/00000001', 'seat-pd-000001', Date.now() - 1000, ROOT1, FP1);
    d1.prepare("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint, assistant) VALUES (?, ?, ?, ?, 'user:beta', 'cli', ?, ?, ?, 1)").run(HOST, TEAM, 'zone-pd/00000002', 'seat-pd-000002', Date.now() - 1000, ROOT1, FP1);
  } finally { d1.close(); }

  const SEAT_A = { host: HOST, team: TEAM, seat: 'zone-pd/00000001', seat_id: 'seat-pd-000001' };
  const SEAT_B = { host: HOST, team: TEAM, seat: 'zone-pd/00000002', seat_id: 'seat-pd-000002' };
  const issue = await api('POST', '/api/person/delegations', A, { seat: SEAT_A, scopes: ['bench:read'], benches: ['bench-pd'], expires_in_days: 7 });
  const issueOk = issue.status === 201;
  ok('签委托 201', issueOk, JSON.stringify(issue.body).slice(0, 220));
  if (issueOk) {
    ok('读回 principal 是本人', issue.body?.principal_id === 'user:alpha');
    ok('读回 status=active', issue.body?.status === 'active');
    ok('期限按 7 天', issue.body?.expires_at - issue.body?.created_at === 7 * 86_400_000);
  }

  const badFields = await api('POST', '/api/person/delegations', A, { seat: SEAT_A, scopes: ['bench:read'], benches: ['bench-pd'], extra_field: 1 });
  ok('不认识的字段 400', badFields.status === 400 && String(badFields.body?.error ?? '').includes('input'), JSON.stringify(badFields.body).slice(0, 160));
  const badDays = await api('POST', '/api/person/delegations', A, { seat: SEAT_A, scopes: ['bench:read'], benches: ['bench-pd'], expires_in_days: 999 });
  ok('坏期限 400', badDays.status === 400, JSON.stringify(badDays.body).slice(0, 160));
  const notAssistant = await api('POST', '/api/person/delegations', A, { seat: SEAT_B, scopes: ['bench:read'], benches: ['bench-pd'] });
  ok('别人的助理席位 403', notAssistant.status === 403 && String(notAssistant.body?.error ?? '').startsWith('person_delegation_'), JSON.stringify(notAssistant.body).slice(0, 160));

  // —— 三b、跨站（预审必改的红绿对）：带本人 cookie 也一律 403，什么都没发生 ——
  const xList = await apiX('GET', '/api/person/delegations', A);
  ok('跨站列 403', xList.status === 403 && String(xList.body?.error).includes('cross_origin'), JSON.stringify(xList.body).slice(0, 160));
  const xIssue = await apiX('POST', '/api/person/delegations', A, { seat: SEAT_A, scopes: ['bench:read'], benches: ['bench-pd'] });
  ok('跨站签 403', xIssue.status === 403, String(xIssue.status));
  const afterX = await api('GET', '/api/person/delegations', A);
  ok('跨站签被拒后什么都没签出来', (afterX.body?.delegations ?? []).length === (issueOk ? 1 : 0));
  if (issueOk) {
    const xRevoke = await apiX('DELETE', '/api/person/delegations/' + (afterX.body?.delegations ?? [])[0].id, A);
    ok('跨站撤 403', xRevoke.status === 403, String(xRevoke.status));
    const still = await api('GET', '/api/person/delegations', A);
    ok('跨站撤被拒后委托还在', (still.body?.delegations ?? [])[0]?.status === 'active');
  }
  // —— 三c、有效委托的数量上限（预审建议）：perSeat 2，过期的/已撤的不算 ——
  const LIMITS = await import('../server/src/services/person-delegations.ts').then((m) => m.ACTIVE_LIMITS);
  const made = [];
  let limitHit = null;
  for (let i = 0; i < LIMITS.perSeat + 1; i++) {
    const r2 = await api('POST', '/api/person/delegations', A, { seat: SEAT_A, scopes: ['bench:read'], benches: ['bench-pd'], expires_in_days: 7 });
    if (r2.status === 201) made.push(r2.body?.id); else { limitHit = r2; break; }
  }
  ok('同一席位签满 ' + LIMITS.perSeat + ' 份后再签被拒', limitHit?.status === 403 && String(limitHit.body?.error).includes('too_many'), JSON.stringify(limitHit?.body).slice(0, 160));
  const activeCount = async () => (await api('GET', '/api/person/delegations', A)).body?.delegations?.filter((d) => d.status === 'active').length;
  ok('拒掉的不留行（active 行数不变）', (await activeCount()) === made.length + (issueOk ? 1 : 0));
  if (made.length) {
    await api('DELETE', '/api/person/delegations/' + made[0], A);
    const again = await api('POST', '/api/person/delegations', A, { seat: SEAT_A, scopes: ['bench:read'], benches: ['bench-pd'], expires_in_days: 7 });
    ok('撤一份后又能签（上限数的是此刻有效的）', again.status === 201, String(again.status));
    if (again.status === 201) made.push(again.body?.id);
  }
  // 清场：把上限用例签出的都撤掉，后面的用例回到「至多一份」的语境
  for (const id of made) await api('DELETE', '/api/person/delegations/' + id, A);
  // —— 四、列与撤 ——
  const listed = await api('GET', '/api/person/delegations', A);
  const mine = (listed.body?.delegations ?? []).filter((d) => d.status === 'active');
  ok('alpha 能列到自己的（active 的恰好一份）', issueOk ? mine.length === 1 : mine.length === 0, 'active=' + mine.length);
  const bList = await api('GET', '/api/person/delegations', B);
  ok('beta 列不到 alpha 的', (bList.body?.delegations ?? []).length === 0);

  if (issueOk) {
    const id = mine[0].id;
    const otherRevoke = await api('DELETE', '/api/person/delegations/' + id, B);
    ok('别人撤我的 → 404（不泄露存在性）', otherRevoke.status === 404);
    const ghost = await api('DELETE', '/api/person/delegations/no-such-id', A);
    ok('撤不存在的 id 404', ghost.status === 404);
    const others = await api('GET', '/api/person/delegations/' + id, A);
    ok('单条读没有开（只有清单，防止按 id 探别人的委托）', others.status === 404 || others.status === 405, String(others.status));
    const mine2 = await api('GET', '/api/person/delegations', A);
    ok('撤之前 status 仍 active', (mine2.body?.delegations ?? []).find((d) => d.id === id)?.status === 'active');
    const rv = await api('DELETE', '/api/person/delegations/' + id, A);
    ok('本人撤自己的 200', rv.status === 200 && rv.body?.ok === true);
    const again = await api('DELETE', '/api/person/delegations/' + id, A);
    ok('已撤的再撤 404', again.status === 404);
    const after = await api('GET', '/api/person/delegations', A);
    ok('撤完读回 status=revoked', (after.body?.delegations ?? []).find((d) => d.id === id)?.status === 'revoked');
  }

  console.log(`person-delegations-route-test: ${pass} passed / ${fail} failed`);
  // 退出码先记下、子进程在 finally 里停干净再退：try 里直接 process.exit 会跳过 finally，起的服务端成了孤儿（本机每跑一次漏一个）
  process.exitCode = fail ? 1 : 0;
} finally {
  child.kill('SIGTERM');
  await sleep(300);
  try { child.kill('SIGKILL'); } catch {}
}
process.exit(process.exitCode ?? 0);
