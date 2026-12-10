#!/usr/bin/env node
/** #1107 D1 设置页「代办委托」：真实后端 → 浏览器（起隔离实例；/api/person/delegations 与 /api/teams/mine 不截）。
 *  准备：alpha 有一个分给他、标了助理的名册席位，且是部门 alpha 的成员；beta 有一个分给他但没标助理的席位；一个绑在部门 alpha 上的台。
 *  浏览器（scripts/personal-delegations-browser.py）签、列、撤、读回；请求不带管理口令；没有助理席位的人签不了。
 *  身份用合成的（identity-fake-provider）。种子经直接写库：部门与授予走 scripts/lib/legacy-dept-seed.mjs（没有对外的建法）；名册席位与分配行直接插（同上，#1467 的路由测试同款，见该脚本头注）。隔离目录 tmp/personal-delegations-browser-*，跑完清掉。需先 pnpm --filter web build。 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { legacySeed } from './lib/legacy-dept-seed.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.');
const TMP = resolve('tmp/personal-delegations-browser-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const { SESSIONS } = await import('./identity-fake-provider.mjs');
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN: 'synthetic-delegations-admin', REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
  IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'pipe', 'pipe'], env });
let serverOut = ''; server.stdout.on('data', (c) => (serverOut += c)); server.stderr.on('data', (c) => (serverOut += c));
const call = async (method, path, { body, session } = {}) => {
  // 带会话的请求同时带浏览器标记（真实浏览器自动带 sec-fetch-site）：没有它、又来自 loopback，有的路由会按本机命令行处理（surfaces.ts browserMarked），认不出人
  const h = {}; if (session) { h.cookie = `session_id=${session}`; h['sec-fetch-site'] = 'same-origin'; } if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
  return { status: res.status, text, json };
};
let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  // 先让身份服务认人、建主体并绑定（先例 personal-tokens-browser.mjs 第一步同款）；带假会话打一次 viewer 即可。
  // 人不能直接插库：不带身份绑定行的主体会被按 unbound 拒认（见 #1467 路由测试头注）
  for (const s of [SESSIONS.alpha, SESSIONS.beta]) await call('GET', '/api/auth/viewer', { session: s });
  const T = Date.now() - 1000; const ISO = new Date(T).toISOString();
  const FP = 'sha256:c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3', ROOT_URL = 'https://node-pd.synthetic.invalid', HOST = 'c3d4e5f6';
  // alpha 是部门 alpha 的成员，台绑在这个部门上 → 本人对台有 bench:read（委托不超过本人：#1467 路由测试同款种子）
  const seed = legacySeed(join(TMP, 'data', 'workbench-market.db'));
  seed.department('alpha', '合成部门甲');
  seed.grant('user:alpha', 'dept-member', 'dept:alpha');
  const db = new DatabaseSync(join(TMP, 'data', 'workbench-market.db')); db.exec('PRAGMA busy_timeout = 5000');
  try {
    db.prepare("INSERT OR IGNORE INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES ('peer-pd', ?, 'zone-pd', '合成节点', 'active', ?, 'browser-test', ?, ?)").run(ROOT_URL, FP, ISO, ISO);
    db.prepare('INSERT OR IGNORE INTO a2a_roster_nodes (host, peer_root, peer_zone, reported_at, received_at, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?)').run(HOST, ROOT_URL, 'zone-pd', ISO, ISO, FP);
    for (const [n, name] of [['0001', 'alpha 的助理席位'], ['0002', 'beta 的普通席位']]) {
      db.prepare('INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)').run(ROOT_URL, FP, HOST, 'team-pd', `zone-pd/${n}`, `seat-pd-${n}`, name, 'member', ISO, ISO);
    }
    db.prepare("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint, assistant) VALUES (?, 'team-pd', 'zone-pd/0001', 'seat-pd-0001', 'user:alpha', 'browser-test', ?, ?, ?, 1)").run(HOST, T, ROOT_URL, FP);
    db.prepare("INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, peer_root, key_fingerprint, assistant) VALUES (?, 'team-pd', 'zone-pd/0002', 'seat-pd-0002', 'user:beta', 'browser-test', ?, ?, ?, 0)").run(HOST, T, ROOT_URL, FP);
    db.prepare("INSERT OR IGNORE INTO bench_views (slug, title, created_by, created_at, department_id, team_host, team, workbench_id) VALUES ('bench-pd', '委托测试台', 'browser-test', ?, 'alpha', '', '', NULL)").run(T);
  } finally { db.close(); }
  const mine = await call('GET', '/api/teams/mine', { session: SESSIONS.alpha });
  const seats = (mine.json?.members ?? []).map((m) => !!m.assistant);
  if (mine.status !== 200 || !seats.includes(true)) throw new Error('alpha 的助理席位没种上：' + mine.status + ' ' + mine.text.slice(0, 200));
  // 服务端面是 #1467 的路由：这个 PR 以 main 为基时它还没合进来（404）。那就不是「通过」，是没得测——
  // 明确 SKIP 并点名，退出码 0 只表示「本脚本没有失败」，通过与否看下面打印出来的 SKIP 行；#1467 合入后同一脚本直接真跑。
  const probeList = await call('GET', '/api/person/delegations', { session: SESSIONS.alpha });
  if (probeList.status === 404) {
    console.log('SKIP personal-delegations-browser：/api/person/delegations 是 404——代办委托的路由（#1467）还没合进这版代码，签·列·撤这一段没得测。');
    console.log('SKIP 不是通过：#1467 合入后在 main 上重跑本脚本才有浏览器证据。');
    process.exitCode = 0; code = 0;
  } else {
  const cfg = join(TMP, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, session_alpha: SESSIONS.alpha, session_beta: SESSIONS.beta }));
  const py = spawn(pythonBin(), ['scripts/personal-delegations-browser.py', cfg], { stdio: 'inherit' });
  const pyCode = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  code = pyCode || 0;
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill(); await new Promise((x) => setTimeout(x, 400));
  if (code && serverOut) console.log(serverOut.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exit(code);
