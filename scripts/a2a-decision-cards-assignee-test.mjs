#!/usr/bin/env node
/**
 * #1107 B-2 定向测试：决策卡按人投递（席位分给谁，卡投谁）。一台假宿主（lab）报两个团队：Ops、Flood。
 *   一 分配→投本人且不进属主列表：Ops 分给 user:beta，推卡 c-ops → 库 assignee_principal=user:beta；
 *      beta 的「投给我的决策卡」（a2a-decisions-mine）有 c-ops；属主 alpha 的「团队的决策卡」（a2a-decisions）没有；本机命令行看得到。
 *   二 未分配→投属主（回归）：Flood 无分配，推 c-flood → assignee=''，属主清单里有，beta 的没有。
 *   三 撤销分配后：收回 Ops，推 c-ops2 → 新卡 assignee=''（投属主）；老卡 c-ops 仍归 user:beta、仍在 beta 清单。
 *   四 改分配只影响新卡：Ops 改分给 user:no-flag，推 c-ops3 → 新卡归 user:no-flag；老卡不动（语义：落库那一次解析，不迁移）。
 *   node scripts/a2a-decision-cards-assignee-test.mjs              测本仓库
 *   node scripts/a2a-decision-cards-assignee-test.mjs --root DIR   测另一棵目录树（旧代码应变红）
 */
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { createHash, createPublicKey, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';
import { legacySeed } from './lib/legacy-dept-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  OK ' + name); } else { fail++; console.log('  FAIL ' + name + ' ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))); } };
const port = async () => { const s = netServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; };
const DATA = join(HERE, '..', 'tmp', 'a2a-decision-cards-assignee-' + process.pid);
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const ADMIN_TOKEN = 'synthetic-decision-cards-assignee-admin';
async function peer(zone) {
  const key = generateKeyPairSync('ed25519').privateKey;
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
  const fp = 'sha256:' + createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex');
  const p = await port();
  const url = 'http://127.0.0.1:' + p;
  const self = { zone, key, publicKey, fp, host: fp.slice(7, 15), url };
  self.server = createServer((req, res) => {
    if (req.url === '/.well-known/agent-card.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(signCard({ capabilities: {}, expiresAt: Date.now() + 3600000, name: zone, session: zone, team: zone }, self.key))); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => self.server.listen(p, '127.0.0.1', r));
  return self;
}
const lab = await peer('lab');
const PM = await port();
const BASE = 'http://127.0.0.1:' + PM;
const sign = (key, text) => edSign(undefined, Buffer.from(text, 'utf8'), key).toString('base64');
const digestOf = (raw) => createHash('sha256').update(raw).digest('base64url');
function signed(signer, raw) {
  const ts = Date.now(), aud = BASE;
  const h = { 'X-A2A-Caller': signer.zone, 'X-A2A-Caller-Url': signer.url, 'X-A2A-Caller-Ts': String(ts), 'X-A2A-Caller-Aud': aud };
  h['X-A2A-Caller-Sig2'] = sign(signer.key, JSON.stringify(['a2a-origin-claim/2', signer.zone, signer.url, ts, aud, 'POST', '/a2a/direct']));
  const digest = digestOf(raw);
  h['X-A2A-Body-Sha256'] = digest;
  h['X-A2A-Caller-Sig3'] = sign(signer.key, JSON.stringify(['a2a-origin-claim/3', signer.zone, signer.url, ts, aud, 'POST', '/a2a/direct', digest]));
  return h;
}
const HEAD = '[A2A decision-card] v1';
const card = (over = {}) => ({ id: 'card-1', team: 'lab/canvas/Ops', proposer_kind: 'observer', level: 'P1', question: '合成：要不要把巡检改到夜里跑？', options: ['改到夜里', '保持白天'], recommended: '改到夜里', reason: '白天跑会和高峰撞', files: [], created_at: '2026-12-07T08:00:00.000Z', ...over });
const env = (c) => ({ event: 'created', rev: 1, card: card(c), decide_at: '/__dsh_a2a_nexus/?decisions=' + c.id });
const bodyOf = (text) => JSON.stringify({ team: 'market/12345678', message: text, caller_session: 'superagent-team/a1b2c3d4e5f60718', context_id: 'decision-card', wait: false });
async function send(c) {
  const raw = bodyOf(HEAD + '\n' + JSON.stringify(env(c)));
  const h = signed(lab, raw);
  const r = await fetch(BASE + '/a2a/direct', { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: raw });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
let child = null, out = '';
child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
  cwd: join(ROOT, 'server'),
  env: { ...process.env, DATA_DIR: DATA, HOME: DATA, PORT: String(PM), WM_CONTROL_PORT: '0', NODE_ENV: 'test', MCP_GATEWAY: 'off', ADMIN_TOKEN, MARKET_PUBLIC_URL: BASE,
    WM_A2A_DIRECT_SIG: '', WM_LOGIN_GATE: '', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
const db = () => new DatabaseSync(join(DATA, 'workbench-market.db'), { timeout: 5000 });
const cardRow = (id) => {
  const d = db();
  try {
    // 旧代码没有这一列：返回 undefined 让各条断言自己变红，不让整个脚本崩掉
    const hasCol = d.prepare("SELECT 1 FROM pragma_table_info('a2a_decision_cards') WHERE name = 'assignee_principal'").get();
    if (!hasCol) return undefined;
    return d.prepare('SELECT team, card_id, rev, state, assignee_principal FROM a2a_decision_cards WHERE card_id = ?').get(id);
  } finally { d.close(); }
};
const attention = async (headers = {}) => (await fetch(BASE + '/api/attention', { headers })).json();
const items = (v, src) => (v?.items ?? []).filter((x) => x.source === src);
const mineOf = async (sess) => items(await attention(web(sess)), 'a2a-decisions-mine').map((x) => x.source_id);
const ownIds = async (headers) => items(await attention(headers), 'a2a-decisions').map((x) => x.source_id);
const web = (session) => ({ cookie: 'session_id=' + session, origin: BASE, 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '192.0.2.61' });
const call = async (method, path, body, headers = {}) => { const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { } return { status: r.status, json, text }; };
try {
  let ready = false;
  for (const end = Date.now() + 40000; Date.now() < end && !ready;) { try { ready = (await fetch(BASE + '/api/health')).status === 200; } catch { } if (!ready) await new Promise((r) => setTimeout(r, 250)); }
  if (!ready) throw new Error('market not ready: ' + out.slice(-800));
  // 名片与名册：lab 报两个团队（Ops、Flood），各一个席位
  {
    const d = db(); const now = new Date().toISOString();
    try {
      d.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, public_key, key_fingerprint, status, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 'test', ?, ?)").run('peer_lab', lab.url, lab.zone, '合成宿主 lab', lab.publicKey, lab.fp, now, now);
      d.prepare('INSERT INTO a2a_roster_nodes (peer_root, key_fingerprint, host, peer_zone, reported_at, received_at) VALUES (?, ?, ?, ?, ?, ?)').run(lab.url, lab.fp, lab.host, lab.zone, now, now);
      for (const [team, seat] of [['lab/canvas/Ops', 'lab/00000001'], ['lab/canvas/Flood', 'lab/00000002']]) {
        d.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, role, first_seen_at) VALUES (?, ?, ?, ?, ?, 'observer', ?)").run(lab.url, lab.fp, lab.host, team, seat, now);
      }
    } finally { d.close(); }
  }
  // 种两个启用的「人」（assign 要求 personActive）：beta（要收卡的）、no-flag（改派对象）。identity-fake 只种 root-admin
  {
    const d = db();
    try {
      for (const [p, login] of [['user:beta', 'beta'], ['user:no-flag', 'no-flag']]) {
        if (!d.prepare("SELECT 1 FROM principals WHERE id = ?").get(p)) d.prepare("INSERT INTO principals (id, id_key, kind, display_name, status) VALUES (?, ?, 'person', ?, 'active')").run(p, p, 'Synthetic ' + login);
        // 只建 principals 不绑身份会让 admitOnce 走「同 id_key 已存在 → unbound」；绑上 fake 提供方的外部身份（同 identity-fake-provider 的做法）
        if (!d.prepare("SELECT 1 FROM principal_identities WHERE provider = 'fake' AND external_id = ?").get(login)) d.prepare("INSERT INTO principal_identities (provider, external_id, external_key, principal_id) VALUES ('fake', ?, ?, ?)").run(login, login, p);
      }
    } finally { d.close(); }
  }
  // 登录会话与属主授予（照 a2a-decision-cards-test 的做法）
  for (const sess of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) await fetch(BASE + '/api/auth/viewer', { headers: { cookie: 'session_id=' + sess } });
  const grant = async (principal, role) => { const g = (await call('POST', '/api/grants', { principal, role, scope: '*', reason: '合成：B-2 投递' })).json; await call('POST', '/api/grants/' + g.grant?.id + '/submit'); return (await call('POST', '/api/grants/' + g.grant?.id + '/approve')).status; };
  const gOwner = await grant('user:alpha', 'owner');
  // 认领团队（命令行=管理员），把 Ops 分给 user:beta
  legacySeed(join(DATA, 'workbench-market.db')).department('sales', '合成销售部');
  const claim = await call('POST', '/api/teams/claim', { host: lab.host, team: 'lab/canvas/Ops', department: 'sales' });
  const assign = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '', principal: 'user:beta' });
  ok('前置：认领与分配成功（' + claim.status + '/' + assign.status + '）', claim.status === 200 && assign.status === 201, { claim: claim.text, assign: assign.text });
  console.log('一、分配→投本人且不进属主列表');
  const c1 = await send(card({ id: 'c-ops' }));
  ok('c-ops 收下', c1.json?.status === 'stored', c1.text);
  ok('库里 assignee_principal=user:beta', cardRow('c-ops')?.assignee_principal === 'user:beta', cardRow('c-ops'));
  const betaMine = await mineOf(SESSIONS.beta);
  ok('beta 的「投给我的」有 c-ops', betaMine.some((s) => s.endsWith(':lab/canvas/Ops:c-ops')), betaMine);
  const alphaOwn = await ownIds(web(SESSIONS.alpha));
  ok('属主清单没有 c-ops（投给谁谁看）', !alphaOwn.some((s) => s.endsWith(':c-ops')), alphaOwn);
  const cliOwn = await ownIds({});
  ok('本机命令行（管理视角）看得到 c-ops', cliOwn.some((s) => s.endsWith(':c-ops')), cliOwn);
  console.log('二、未分配→投属主（回归）');
  const c2 = await send(card({ id: 'c-flood', team: 'lab/canvas/Flood' }));
  ok('c-flood 收下', c2.json?.status === 'stored', c2.text);
  ok('库里 assignee_principal 为空（= 属主）', (cardRow('c-flood')?.assignee_principal ?? '') === '', cardRow('c-flood'));
  const alphaOwn2 = await ownIds(web(SESSIONS.alpha));
  const betaMine2 = await mineOf(SESSIONS.beta);
  ok('属主清单有 c-flood', alphaOwn2.some((s) => s.endsWith(':lab/canvas/Flood:c-flood')), alphaOwn2);
  ok('beta 的没有 c-flood', !betaMine2.some((s) => s.endsWith(':c-flood')), betaMine2);
  console.log('三、撤销分配后：新卡回落属主，老卡归属不变');
  const un = await call('POST', '/api/teams/unassign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '' });
  ok('收回成功', un.status === 200, un.text);
  const c3 = await send(card({ id: 'c-ops2' }));
  ok('c-ops2 收下且 assignee 为空', c3.json?.status === 'stored' && (cardRow('c-ops2')?.assignee_principal ?? '') === '', cardRow('c-ops2'));
  ok('老卡 c-ops 仍归 user:beta（不迁移）', cardRow('c-ops')?.assignee_principal === 'user:beta', cardRow('c-ops'));
  const betaMine3 = await mineOf(SESSIONS.beta);
  const alphaOwn3 = await ownIds(web(SESSIONS.alpha));
  ok('beta 清单仍有老卡 c-ops、没有新卡 c-ops2', betaMine3.some((s) => s.endsWith(':c-ops')) && !betaMine3.some((s) => s.endsWith(':c-ops2')), betaMine3);
  ok('属主清单有新卡 c-ops2', alphaOwn3.some((s) => s.endsWith(':c-ops2')), alphaOwn3);
  console.log('四、改分配只影响新卡');
  const re = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '', principal: 'user:no-flag' });
  ok('改派给 user:no-flag 成功', re.status === 201, re.text);
  const c4 = await send(card({ id: 'c-ops3' }));
  ok('c-ops3 收下且 assignee=user:no-flag', c4.json?.status === 'stored' && cardRow('c-ops3')?.assignee_principal === 'user:no-flag', cardRow('c-ops3'));
  ok('老卡不动（c-ops 仍 user:beta）', cardRow('c-ops')?.assignee_principal === 'user:beta', cardRow('c-ops'));
  const nfMine = await mineOf(SESSIONS.noAdminFlag);
  const betaMine4 = await mineOf(SESSIONS.beta);
  ok('no-flag 的清单有 c-ops3', nfMine.some((s) => s.endsWith(':c-ops3')), nfMine);
  ok('beta 的清单没有 c-ops3（改派不迁移老持有人清单）', !betaMine4.some((s) => s.endsWith(':c-ops3')), betaMine4);
} catch (e) {
  fail++; console.log('  FAIL 中途抛错：' + (e?.stack ?? e));
} finally {
  if (child && child.exitCode === null) { const done = new Promise((r) => child.once('exit', r)); child.kill(); await done; }
  lab.server.close();
  rmSync(DATA, { recursive: true, force: true });
}
console.log('a2a-decision-cards-assignee-test: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
