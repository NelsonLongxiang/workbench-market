#!/usr/bin/env node
/**
 * #1107 B-2 定向测试：决策卡按人投递（席位分给谁，卡投谁）。一台假宿主（lab）报两个团队：Ops、Flood。
 *   一 分配→投本人且不进属主列表：Ops 分给 user:beta，推卡 c-ops → 库 assignee_principal=user:beta；
 *      beta 的「投给我的决策卡」（a2a-decisions-mine）有 c-ops；属主 alpha 的「团队的决策卡」（a2a-decisions）没有；本机命令行看得到。
 *   二 未分配→投属主（回归）：Flood 无分配，推 c-flood → assignee=''，属主清单里有，beta 的没有。
 *   三 撤销分配后：收回 Ops，推 c-ops2 → 新卡 assignee=''（投属主）；老卡 c-ops 仍归 user:beta、仍在 beta 清单。
 *   四 改分配只影响新卡：Ops 改分给 user:no-flag，推 c-ops3 → 新卡归 user:no-flag；老卡不动（语义：落库那一次解析，不迁移）。
 *   五 总工的卡留给属主（评审 7493510841 M1）：团队里普通成员席位分给了人，推 proposer_kind=router 的卡 → assignee=''、在属主清单；
 *      且解析只认提卡那个角色的席位（观察者卡不看成员席位的分配）。
 *   六 收卡人在页面上办得了（M2）：「投给我的」条目经前端函数取得到宿主拍板地址（hostDecideAt / hostDecisionOf）。
 *   七 归属人停用后回落属主（M3）：把收卡人停用 → 这张卡回到属主清单，不再对谁都不可见。
 *   八 只认提卡那个角色的席位（评审 7494585308 必改 2）：同队里成员席分给了人、观察者席没分 → 观察者卡不投（归属为空）；
 *      观察者席也分给人 → 观察者卡投他（同角色才投，两个方向都钉）。
 *   九 节点换了不算；归属主本人的卡仍在属主清单。
 *   十 属主清单的条数上限在按归属过滤之后生效。
 *   十一 启动自检那一行接着、且不是恒过。
 *   十二 助理和没见过的席位类型（#1435 / #1107 B-4）：卡带了来源席位号就按「这个席位分给谁」投（助理卡投它的主人、同队两个助理各投各的、
 *        没见过的席位类型同样按席位投）；不带席位号的老格式不按角色认人，仍投属主；席位号认得但没有分配也不按角色猜。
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
import { areaSeed } from './lib/area-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));

// 前端纯函数直接测（评审 7493510841 M2：「投给我的」条目在页面上要办得了）；旧代码没有 HOST_DECISION_SOURCES 时用原函数
const { hostDecideAt, HOST_DECISION_SOURCES = ['a2a-decisions'] } = await import(pathToFileURL(join(ROOT, 'web/src/attention-view.ts')).href).catch(() => ({ hostDecideAt: () => null, HOST_DECISION_SOURCES: [] }));
const { hostDecisionOf } = await import(pathToFileURL(join(ROOT, 'web/src/review-view.ts')).href).catch(() => ({ hostDecisionOf: () => null }));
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
const activeAssign = (seat) => { const d = db(); try { const r = d.prepare("SELECT principal_id FROM seat_assignments WHERE team = 'lab/canvas/Ops' AND seat = ? AND ended_at IS NULL ORDER BY assigned_at DESC, id DESC LIMIT 1").get(seat); return r?.principal_id ?? null; } finally { d.close(); } };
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
      // Ops 再报一个普通成员席位和一个总工席位（五用：总工的卡不能投给成员席位上的人；观察者的卡不看成员席位的分配）
      d.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, role, first_seen_at) VALUES (?, ?, ?, 'lab/canvas/Ops', 'lab/00000003', 'member', ?)").run(lab.url, lab.fp, lab.host, now);
      d.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, role, first_seen_at) VALUES (?, ?, ?, 'lab/canvas/Ops', 'lab/00000004', 'router', ?)").run(lab.url, lab.fp, lab.host, now);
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
  // 认领团队（命令行=管理员），把 Ops 分给 user:beta。部门已清退（属主 2026-12-21）：认领目标是领域 sales，直接写库造
  areaSeed(join(DATA, 'workbench-market.db')).area('sales', '合成销售部');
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
  console.log('五、总工的卡留给属主；解析只认提卡那个角色的席位');
  const am = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000003', seat_id: '', principal: 'user:beta' });
  ok('前置：成员席位分给 user:beta 成功', am.status === 201, am.text);
  ok('给总工席位分配会被拒（router_not_assignable）', (await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000004', seat_id: '', principal: 'user:beta' })).status === 422);
  const c5 = await send(card({ id: 'c-router', proposer_kind: 'router' }));
  ok('总工的卡收下且 assignee 为空（留给属主，不投给成员席位上的人）', c5.json?.status === 'stored' && (cardRow('c-router')?.assignee_principal ?? '') === '', cardRow('c-router'));
  ok('总工的卡在属主清单', (await ownIds(web(SESSIONS.alpha))).some((s) => s.endsWith(':c-router')));
  ok('成员席位上的人（beta）的清单里没有总工的卡', !(await mineOf(SESSIONS.beta)).some((s) => s.endsWith(':c-router')));
  // Flood 的观察者席位没有分配、Ops 的成员席位有分配：观察者的卡不看成员席位 → 仍投属主（用一张新 Flood 卡复核，免受上面撤销/改派的影响）
  const c6 = await send(card({ id: 'c-flood2', team: 'lab/canvas/Flood' }));
  ok('观察者的卡不因别的团队/别的角色的分配而改投（c-flood2 仍投属主）', c6.json?.status === 'stored' && (cardRow('c-flood2')?.assignee_principal ?? '') === '', cardRow('c-flood2'));
  console.log('六、收卡人在页面上办得了（前端识别「投给我的决策卡」）');
  const betaItems = items(await attention(web(SESSIONS.beta)), 'a2a-decisions-mine');
  const mineItem = betaItems.find((x) => String(x.source_id).endsWith(':c-ops3') || String(x.source_id).endsWith(':c-ops'));
  ok('beta 的「投给我的」里有条目可测', Boolean(mineItem), betaItems.map((x) => x.source_id));
  const decideAt = mineItem ? hostDecideAt(mineItem) : null;
  ok('hostDecideAt 取得到宿主拍板地址（不是 null）', typeof decideAt === 'string' && /^https?:\/\//.test(decideAt), decideAt);
  const decision = mineItem ? hostDecisionOf(mineItem) : null;
  ok('hostDecisionOf 认得出这张卡（问句、选项在）', Boolean(decision) && typeof decision.question === 'string' && Array.isArray(decision.options), decision);
  ok('收卡人的条目不带市场页内确认（confirm 为 null，只能去宿主拍板）', Boolean(decision) && decision.confirm === null, decision);
  ok('来源常量含 a2a-decisions-mine', Array.isArray(HOST_DECISION_SOURCES) && HOST_DECISION_SOURCES.includes('a2a-decisions-mine'), HOST_DECISION_SOURCES);
  console.log('七、归属人停用后回落属主');
  const unassignFirst = await call('POST', '/api/teams/unassign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '' });
  ok('前置：先收回观察者席位的分配（让老卡只靠 assignee 归属）', unassignFirst.status === 200 || unassignFirst.status === 404, unassignFirst.text);
  {
    const d = db();
    try { d.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:no-flag'").run(); } finally { d.close();
    }
  }
  ok('老卡 c-ops3 在库里的归属仍是 user:no-flag（停用不改库）', cardRow('c-ops3')?.assignee_principal === 'user:no-flag', cardRow('c-ops3'));
  ok('归属人停用后，这张卡回到属主清单（不再对谁都不可见）', (await ownIds(web(SESSIONS.alpha))).some((s) => s.endsWith(':c-ops3')));
  ok('归属人在用的老卡（c-ops 归 user:beta）不进属主清单', !(await ownIds(web(SESSIONS.alpha))).some((s) => s.endsWith(':c-ops')));
  console.log('八、只认提卡那个角色的席位分配（评审 7494585308 必改 2：同队不同角色钉得住）');
  // 此刻 Ops：观察者席（…01）无分配（七里收回）、成员席（…03）分给 user:beta——同一团队里「别的角色有分配、提卡角色没有」
  ok('前置：成员席位仍分给 user:beta、观察者席位无分配', cardRow('c-ops')?.assignee_principal === 'user:beta' && activeAssign('lab/00000001') === null && activeAssign('lab/00000003') === 'user:beta',
    { obs: activeAssign('lab/00000001'), mem: activeAssign('lab/00000003') });
  const c8a = await send(card({ id: 'c-role-x', team: 'lab/canvas/Ops' }));
  ok('不同角色不投：观察者卡不因同队成员席位的分配改投（归属为空）', c8a.json?.status === 'stored' && (cardRow('c-role-x')?.assignee_principal ?? '') === '', cardRow('c-role-x'));
  ok('这张卡留在属主清单', (await ownIds(web(SESSIONS.alpha))).some((s) => s.endsWith(':c-role-x')));
  ok('成员席位上的人（beta）的清单里没有它', !(await mineOf(SESSIONS.beta)).some((s) => s.endsWith(':c-role-x')));
  // 同角色要投：把观察者席也分给 user:beta，再推观察者卡 → 归 user:beta（防把角色条件写成恒空）
  const a8 = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '', principal: 'user:beta' });
  ok('前置：观察者席位分给 user:beta 成功', a8.status === 201, a8.text);
  const c8b = await send(card({ id: 'c-role-same', team: 'lab/canvas/Ops' }));
  ok('同角色要投：观察者卡投给观察者席位上的人', c8b.json?.status === 'stored' && cardRow('c-role-same')?.assignee_principal === 'user:beta', cardRow('c-role-same'));
  ok('这张卡在 beta 的「投给我的」清单里', (await mineOf(SESSIONS.beta)).some((s) => s.endsWith(':c-role-same')));
  console.log('十二、助理和没见过的席位类型不按角色投给人');
  {
    const now = new Date().toISOString();
    let seated = '';
    { const d = db(); try { d.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, role, first_seen_at) VALUES (?, ?, ?, 'lab/canvas/Ops', 'lab/00000005', 'seat-0a1b2c3d', 'assistant', ?)").run(lab.url, lab.fp, lab.host, now); } catch (e) { seated = String(e?.message ?? e); } finally { d.close(); } }
    ok('名册表收 assistant 角色的席位', seated === '', seated);
    const asg = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000005', seat_id: 'seat-0a1b2c3d', principal: 'user:beta' });
    ok('前置：助理席位分给 user:beta', asg.status === 201, asg.text);
    // #1107 第 2 项（B-4）：卡带了来源席位号，就按「这个席位此刻分给谁」投——助理席位分给 beta，卡投 beta
    {
      const id = 'c-as';
      const r = await send(card({ id, proposer_kind: 'assistant', seat_id: 'seat-0a1b2c3d' }));
      ok('助理的卡收下、按来源席位归属到分给它的人（beta）', r.json?.status === 'stored' && cardRow(id)?.assignee_principal === 'user:beta', [r.text, cardRow(id)]);
      ok('……beta 的「投给我的」有、属主清单没有', (await mineOf(SESSIONS.beta)).some((x) => x.endsWith(':' + id)) && !(await ownIds(web(SESSIONS.alpha))).some((x) => x.endsWith(':' + id)));
    }
    // 没见过的席位类型也按来源席位投：认的是「这个席位分给谁」，不是席位类型
    {
      const id = 'c-future';
      const r = await send(card({ id, proposer_kind: 'future-role', seat_id: 'seat-0a1b2c3d' }));
      ok('没见过的席位类型：卡带了席位号也按席位归属到 beta', r.json?.status === 'stored' && cardRow(id)?.assignee_principal === 'user:beta', [r.text, cardRow(id)]);
    }
    // 同一个队里两个助理席位分给不同的人：各投各的（这正是 #1435 说「按角色认会投错人」的原因）
    {
      const now2 = new Date().toISOString();
      { const d = db(); try {
        d.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, role, first_seen_at) VALUES (?, ?, ?, 'lab/canvas/Ops', 'lab/00000006', 'seat-9f8e7d6c', 'assistant', ?)").run(lab.url, lab.fp, lab.host, now2);
      } finally { d.close(); } }
      { const d = db(); try { d.prepare("UPDATE principals SET status = 'active' WHERE id = 'user:no-flag'").run(); } finally { d.close(); } } // 七里停用过，这里重新启用（合成实例直改库）
      const asg2 = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000006', seat_id: 'seat-9f8e7d6c', principal: 'user:no-flag' });
      const r = await send(card({ id: 'c-as2', proposer_kind: 'assistant', seat_id: 'seat-9f8e7d6c' }));
      ok('同队第二个助理席位分给另一个人：它的卡投另一个人', asg2.status === 201 && r.json?.status === 'stored' && cardRow('c-as2')?.assignee_principal === 'user:no-flag', [asg2.text, r.text, cardRow('c-as2')]);
    }
    // 老格式：卡没带席位号，助理的卡不按角色猜人，仍留给属主
    {
      const id = 'c-as-noseat';
      const r = await send(card({ id, proposer_kind: 'assistant' }));
      ok('老格式（不带席位号）的助理卡：不按角色认人，归属为空（投属主）', r.json?.status === 'stored' && (cardRow(id)?.assignee_principal ?? 'x') === '', [r.text, cardRow(id)]);
      ok('……在属主清单里，beta 的没有', (await ownIds(web(SESSIONS.alpha))).some((x) => x.endsWith(':' + id)) && !(await mineOf(SESSIONS.beta)).some((x) => x.endsWith(':' + id)));
    }
    // 席位号带上了但那个席位没有生效分配：不按角色猜，照旧投属主
    {
      const id = 'c-as-unassigned';
      const r = await send(card({ id, proposer_kind: 'assistant', seat_id: 'seat-unassigned1' }));
      ok('席位号认得、但席位没分配：归属为空（投属主），不按角色猜', r.json?.status === 'stored' && (cardRow(id)?.assignee_principal ?? 'x') === '', [r.text, cardRow(id)]);
    }
  }
  console.log('九、节点换了不算：生效分配记下的节点和现在认得出的不一致，不按它投');
  const rebind = (fp) => { const d = db(); try { return d.prepare("UPDATE seat_assignments SET key_fingerprint = ? WHERE team = 'lab/canvas/Ops' AND seat = 'lab/00000001' AND ended_at IS NULL").run(fp).changes; } finally { d.close(); } };
  ok('前置：观察者席的生效分配改记成另一把节点键', rebind('synthetic-other-key') === 1);
  const c9 = await send(card({ id: 'c-moved' }));
  ok('观察者卡归属为空，留给属主', c9.json?.status === 'stored' && (cardRow('c-moved')?.assignee_principal ?? '') === '', cardRow('c-moved'));
  rebind(lab.fp);
  // 分给属主本人的卡照旧在属主清单里
  const off = await call('POST', '/api/teams/unassign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '' });
  const toOwner = await call('POST', '/api/teams/assign', { host: lab.host, team: 'lab/canvas/Ops', seat: 'lab/00000001', seat_id: '', principal: 'user:alpha' });
  const c9b = await send(card({ id: 'c-for-owner' }));
  ok('前置：观察者席改分给属主本人，新卡归属主', off.status === 200 && toOwner.status === 201 && c9b.json?.status === 'stored' && cardRow('c-for-owner')?.assignee_principal === 'user:alpha', { off: off.text, toOwner: toOwner.text, row: cardRow('c-for-owner') });
  ok('归属主本人的卡在属主清单里', (await ownIds(web(SESSIONS.alpha))).some((s) => s.endsWith(':c-for-owner')));
  console.log('十、属主清单的条数上限在按归属过滤之后生效');
  {
    const d = db();
    try {
      const cols = d.prepare("SELECT name FROM pragma_table_info('a2a_decision_cards')").all().map((r) => r.name);
      const pick = cols.map((c) => c === 'card_id' ? '?' : c === 'created_at' ? "'2000-01-01T00:00:00.000Z'" : c);
      const copy = d.prepare(`INSERT INTO a2a_decision_cards (${cols.join(', ')}) SELECT ${pick.join(', ')} FROM a2a_decision_cards WHERE card_id = 'c-ops'`);
      for (let i = 0; i < 200; i++) copy.run('c-many-' + i);
    } finally { d.close(); }
  }
  const c10 = await send(card({ id: 'c-after-many', team: 'lab/canvas/Flood' }));
  ok('前置：200 张更早的卡归别人，之后来一张没人领的', c10.json?.status === 'stored' && cardRow('c-many-199')?.assignee_principal === 'user:beta' && (cardRow('c-after-many')?.assignee_principal ?? '') === '', cardRow('c-after-many'));
  const own10 = await ownIds(web(SESSIONS.alpha));
  ok('属主清单看得到这张没人领的卡', own10.some((s) => s.endsWith(':c-after-many')), own10.length);
  ok('归别人的卡仍不进属主清单', !own10.some((s) => s.includes(':c-many-')), own10.filter((s) => s.includes(':c-many-')).length);
  console.log('十一、启动自检那一行接着、且不是恒过');
  const health = await (await fetch(BASE + '/api/health')).text();
  ok('健康应答里有 market.decision-cards.by-person 且通过', /"id":"market\.decision-cards\.by-person"[^}]*"verdict":"pass"/.test(health), health.slice(0, 200));
  {
    const { spawnSync } = await import('node:child_process');
    const url = pathToFileURL(join(ROOT, 'server', 'src', 'attention-providers.ts')).href;
    const probe = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); console.log('SELFCHECK ' + JSON.stringify(m.decisionCardsByPersonSelfCheck())); process.exit(0);`],
      { cwd: join(ROOT, 'server'), env: { ...process.env, DATA_DIR: join(DATA, 'probe'), HOME: DATA, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 60000 });
    const line = String(probe.stdout).split('\n').find((l) => l.startsWith('SELFCHECK '));
    const said = line ? JSON.parse(line.slice(10)) : null;
    ok('提供方没登记时自检不通过并给出代号', said?.ok === false && said?.reason === 'decision-card-providers-missing', { said, err: String(probe.stderr).slice(-300) });
  }
} catch (e) {
  fail++; console.log('  FAIL 中途抛错：' + (e?.stack ?? e));
} finally {
  if (child && child.exitCode === null) { const done = new Promise((r) => child.once('exit', r)); child.kill(); await done; }
  lab.server.close();
  rmSync(DATA, { recursive: true, force: true });
}
console.log('a2a-decision-cards-assignee-test: ' + pass + ' passed / ' + fail + ' failed');
process.exit(fail ? 1 : 0);
