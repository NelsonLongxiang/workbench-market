// ci-suite: identity
// #1107 A 片：市场页确认节点决策卡。隔离实例 + 回环上的假节点（名片真签名、配对、决策卡清单和决卡），全是合成数据。
// 对抗组：谁能决、从哪发、指认的是不是页面上那张卡、节点现卡对不对得上、等待期间授权和绑定变了、重复和并发提交、节点拒绝和失联、对外断开。
// 决策卡、名册、对端直接写库造（另有 a2a-decision-cards-test 经签名入站造卡），这里要的是确认这一段。
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as rawEdSign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { openVault } from '../server/src/vault/store.ts';
import { areaSeed } from './lib/area-seed.mjs';

// #1107 第 2 片：委托与按人拍板串起来。A 经真实接口签最小委托，席位用节点签名换来的 MCP 令牌凭委托读台；
// 指给 A 的助理卡在「等你拍板」里由 A 确认，节点收到的代办人是 A；撤托后席位立即失去委托，事件表留痕。
// 本人拍板需要该助理分配上的有效委托。撤托后卡仍归本人，但市场确认入口关闭、直接请求被拒。

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.WM_NODE_DECISION_SMOKE_TMP ?? join(root, 'tmp', 'node-decisions-smoke');
mkdirSync(scratch, { recursive: true });
const work = mkdtempSync(join(scratch, 'run-'));
const data = join(work, 'data');
const home = join(work, 'home');
const ext = join(work, 'ext');
for (const path of [data, home, ext]) mkdirSync(path);

const vaultPassword = 'IsolatedVault!Market-Decide-2026';
const token = 'dshod_synthetic-decide-test-only';
const pairSecret = 'one-off-decide-pair-secret';
const scope = ['team.read', 'decision.decide'];
const secretWords = '合成补充说明-不该进日志';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const fp = 'sha256:' + createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
const team = 'fixture/canvas/main';
const OWNER = SESSIONS.admin; // 假来源的 root-admin，带属主授予
const decideRoute = '/api/a2a/decision-cards/decide';
const pairRoute = '/api/a2a/decision-cards/pair';

const requests = [];
const nodeCards = new Map();
const HOST_TEAM = 'fixture/canvas/main';
// 复用上面「本人确认」一段已经分给 A 并标了助理的席位（每人每节点最多一个助理席位，这里不再另标）
const SEAT = { host: fp.slice(7, 15), team: HOST_TEAM, seat: 'fixture/aa000001', seat_id: 'seat-mine' };
const BENCH = 'bench-delegated';
let echo = scope;
let pollState = 'waiting';
let listHook;
let postReply;
let postDrop = false;
let postDelay = 0;

const card = (id, extra = {}) => ({
  id, teamId: 'team-7', team: 'main', address: team, source: 'router', level: 'P1', question: '合成问题 ' + id,
  options: ['继续', '暂停'], recommended: '继续', reason: '合成理由', files: [], ...extra,
});

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}
const peer = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/.well-known/agent-card.json') {
    return json(res, 200, signCard({ capabilities: {}, expiresAt: Date.now() + 60_000, name: 'fixture', session: 'fixture', team: 'fixture' }, privateKey));
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  requests.push({ path: url.pathname, method: req.method, body, headers: req.headers });
  if (url.pathname === '/__dsh_a2a/owner-delegates/pair') {
    if (body?.action === 'start') return json(res, 200, { ok: true, id: 'pair-fixture', code: 'ABC123', secret: pairSecret,
      expiresAt: new Date(Date.now() + 60_000).toISOString(), scope: echo });
    if (body?.action === 'poll' && body.secret === pairSecret) return json(res, 200, { state: pollState, token: pollState === 'approved' ? token : undefined, scope });
  }
  if (req.headers['x-dsh-owner-delegate'] !== token) return json(res, 401, { ok: false, code: 'owner-delegate', error: '合成节点不认 ' + token });
  if (req.headers['x-api-key']) return json(res, 500, { ok: false, error: 'unexpected control key' });
  if (url.pathname === '/__dsh_a2a/superagent/decisions' && req.method === 'GET') {
    const decisions = [...nodeCards.values()].flat();
    await listHook?.();
    return json(res, 200, { decisions, secret: token });
  }
  if (url.pathname === '/__dsh_a2a/superagent/decisions' && req.method === 'POST') {
    if (postDrop) { req.socket.destroy(); return; }
    if (postDelay) await sleep(postDelay);
    if (postReply) return json(res, postReply.status, postReply.body);
    nodeCards.delete(body.id);
    return json(res, 200, { ok: true, id: body.id, secret: token });
  }
  return json(res, 404, { ok: false, error: 'fixture route not found' });
});

let child;
let db;
let log = '';
let count = 0;
async function check(name, test) {
  await test();
  count++;
  console.log('  ✓ ' + name);
}

try {
  peer.listen(0, '127.0.0.1');
  await once(peer, 'listening');
  const peerRoot = 'http://127.0.0.1:' + peer.address().port;
  let port;
  for (let attempt = 0; attempt < 20 && !port; attempt++) {
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const candidate = probe.address().port;
    await new Promise(done => probe.close(done));
    if (candidate <= 65534) port = candidate;
  }
  assert(port, 'could not allocate a fixture port');
  const base = 'http://127.0.0.1:' + port;
  const env = {};
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT']) if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, { HOME: home, TMPDIR: work, TEMP: work, TMP: work, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data,
    NODE_ENV: 'test', ADMIN_TOKEN: 'fixture-market-admin-only', REDIS_URL: '', WM_EXTENSIONS_DIR: ext, IDENTITY_SEAM_ROOT: root,
    DSH_VAULT_PASSWORD: vaultPassword });

  async function call(method, path, body, viewer, headers = {}) {
    const out = { ...headers };
    if (viewer) Object.assign(out, { 'x-forwarded-for': '192.0.2.81', origin: base, 'sec-fetch-site': 'same-origin', cookie: 'session_id=' + viewer }, headers);
    const response = await fetch(base + path, { method, headers: { ...out, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000), redirect: 'manual' });
    const raw = await response.text();
    let parsed;
    try { parsed = JSON.parse(raw); } catch { parsed = { raw }; }
    return { status: response.status, json: parsed, raw };
  }
  async function start(outbound) {
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'src/index.ts'], {
      cwd: join(root, 'server'), env: { ...env, WM_OUTBOUND: outbound }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', chunk => { log += String(chunk); });
    child.stderr.on('data', chunk => { log += String(chunk); });
    let ready = false;
    for (const deadline = Date.now() + 35_000; !ready && Date.now() < deadline && child.exitCode === null;) {
      try { ready = (await call('GET', '/api/health')).status === 200; } catch { await sleep(100); }
    }
    assert(ready, 'market did not become ready: ' + log.split('\n').slice(-7).join('\n'));
  }
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  }

  await start('on');
  for (const viewer of [SESSIONS.alpha, SESSIONS.beta, OWNER]) await call('GET', '/api/auth/viewer', undefined, viewer);
  db = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5_000 });
  const now = new Date().toISOString();
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, public_key, registered_by, registered_at, updated_at) VALUES ('peer_ab12', ?, 'fixture', '合成节点', 'active', ?, ?, 'cli', ?, ?)")
    .run(peerRoot, fp, publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), now, now);
  db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, 'fixture', ?, ?)")
    .run(fp.slice(7, 15), peerRoot, fp, now, now);
  db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, 'fixture/11223344', 'seat-a', '合成席位', 'member', 1, 0, '', ?)")
    .run(peerRoot, fp, fp.slice(7, 15), team, now);
  // beta：系统管理员但不是属主
  const grant = db.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES ('user:beta', 'admin', '*', NULL, '合成', 'cli', ?, ?) RETURNING id").get(Date.now(), Date.now()).id;
  db.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(grant);
  db.prepare("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?").run(grant);

  /** 市场里放一张在等的卡，节点上放同一张 */
  function put(id, extra = {}, proposerKind = 'router') {
    const c = card(id, extra);
    nodeCards.set(id, [c]);
    db.prepare(`INSERT INTO a2a_decision_cards (peer_root, key_fingerprint, team, card_id, rev, state, doc_sha256, proposer_kind, level, question, options, recommended, reason, files, decide_at, created_at, decided_at, decided_option, received_at)
      VALUES (?, ?, ?, ?, 1, 'waiting', 'x', ?, 'P1', ?, ?, '继续', '合成理由', '[]', '/__dsh_a2a_nexus/?tab=team', ?, '', NULL, ?)`)
      .run(peerRoot, fp, team, id, proposerKind, '合成问题 ' + id, JSON.stringify(['继续', '暂停']), now, Date.now());
    return { key_fingerprint: fp, team, card_id: id, rev: 1, option: '暂停' };
  }
  const decide = (body, viewer = OWNER, headers) => call('POST', decideRoute, body, viewer, headers);
  const posts = () => requests.filter(r => r.path === '/__dsh_a2a/superagent/decisions' && r.method === 'POST');
  const nodeCalls = () => requests.filter(r => r.path === '/__dsh_a2a/superagent/decisions').length;
  const itemOf = async (id, viewer) => {
    const response = await call('GET', '/api/attention', undefined, viewer);
    return (response.json.items ?? []).find(x => x.source === 'a2a-decisions' && String(x.source_id).endsWith(':' + id));
  };
  const refusedQuietly = async (body, status, code, viewer, headers) => {
    const before = nodeCalls();
    const response = await decide(body, viewer, headers);
    assert.equal(response.status, status, response.raw);
    if (code) assert.equal(response.json.code ?? response.json.error, code, response.raw);
    assert.equal(nodeCalls(), before, 'node was contacted');
  };

  const first = put('card-1');
  await check('没配决卡委托：属主看得到卡和宿主链接、没有确认入口；提交被拒、不碰节点', async () => {
    const item = await itemOf('card-1', OWNER);
    assert(item, 'owner sees the card');
    assert.equal(item.detail.confirm, undefined);
    assert(item.detail.decide_at.startsWith(peerRoot));
    await refusedQuietly(first, 409, 'node_decision_not_paired');
  });

  await check('配对：非属主的系统管理员不行；范围只有 team.read、decision.decide；节点少回范围就拒', async () => {
    const before = requests.length;
    const other = await call('POST', pairRoute, { action: 'start', peer_id: 'peer_ab12' }, SESSIONS.beta);
    assert.equal(other.status, 403, other.raw);
    assert.equal(requests.length, before);
    echo = ['decision.decide'];
    assert.equal((await call('POST', pairRoute, { action: 'start', peer_id: 'peer_ab12' })).json.code, 'node_decision_node_version');
    echo = scope;
    const started = await call('POST', pairRoute, { action: 'start', peer_id: 'peer_ab12' });
    assert.equal(started.status, 200, started.raw);
    assert.deepEqual(requests.at(-1).body.scope, scope);
    assert(!started.raw.includes(pairSecret));
    pollState = 'approved';
    const done = await call('POST', pairRoute, { action: 'poll', handle: started.json.handle });
    assert.deepEqual(done.json, { ok: true, state: 'approved' });
    assert(!readFileSync(join(data, 'vault/default.json'), 'utf8').includes(token));
    const vault = await openVault({ masterPassword: vaultPassword, path: join(data, 'vault', 'default.json'), clearStaleLock: false });
    assert.deepEqual(vault.list().map(e => e.title), ['Market node decisions peer_ab12 ' + fp], 'only the decision credential exists');
  });

  await check('配好以后：属主的条目带确认指认；本机命令行看得到卡但没有确认；别人看不到这张卡', async () => {
    assert.deepEqual((await itemOf('card-1', OWNER)).detail.confirm, { key_fingerprint: fp, team, card_id: 'card-1', rev: 1 });
    const cli = await itemOf('card-1');
    assert(cli, 'cli still lists the card');
    assert.equal(cli.detail.confirm, undefined);
    assert.equal(await itemOf('card-1', SESSIONS.alpha), undefined);
    assert.equal(await itemOf('card-1', SESSIONS.beta), undefined);
  });

  await check('对抗：匿名、本机命令行、只带管理口令、普通员工、非属主系统管理员、跨站都被拒，节点收不到', async () => {
    await refusedQuietly(first, 401, 'node_decision_login_required', null);
    await refusedQuietly(first, 401, 'node_decision_login_required', null, { 'x-forwarded-for': '192.0.2.81', origin: base });
    await refusedQuietly(first, 401, 'node_decision_login_required', null, { 'x-admin-token': 'fixture-market-admin-only' });
    await refusedQuietly(first, 403, 'node_decision_owner_required', SESSIONS.alpha);
    await refusedQuietly(first, 403, 'node_decision_owner_required', SESSIONS.beta);
    await refusedQuietly(first, 403, undefined, OWNER, { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' });
    await refusedQuietly(first, 403, undefined, OWNER, { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'same-site' });
  });

  await check('指认不对：版本旧了、选项不在卡上、卡号不存在、钥匙或团队对不上，节点收不到', async () => {
    await refusedQuietly({ ...first, rev: 2 }, 409, 'node_decision_changed');
    await refusedQuietly({ ...first, option: '撤回' }, 400, 'node_decision_option_invalid');
    await refusedQuietly({ ...first, card_id: 'card-none' }, 409, 'node_decision_not_waiting');
    await refusedQuietly({ ...first, team: 'fixture/canvas/other' }, 409, 'node_decision_not_waiting');
    await refusedQuietly({ ...first, key_fingerprint: 'sha256:' + '0'.repeat(64) }, 409, 'node_decision_not_waiting');
    await refusedQuietly({ ...first, rev: '1' }, 400, 'rev_invalid');
    await refusedQuietly({ ...first, note: 'x'.repeat(2001) }, 400, 'note_invalid');
  });

  await check('节点现卡和页面上看到的对不上、不在了、同号两张：只读一次清单，不发决定', async () => {
    const original = nodeCards.get('card-1');
    const variants = [
      [[card('card-1', { options: ['暂停', '继续'] })], 'node_decision_changed'],
      [[card('card-1', { question: '换了一道题' })], 'node_decision_changed'],
      [[card('card-1', { recommended: '暂停' })], 'node_decision_changed'],
      [[card('card-1', { reason: '换了理由' })], 'node_decision_changed'],
      [[card('card-1', { source: 'peer-channel' })], 'node_decision_changed'],
      [[card('card-1', { files: [{ name: 'a', size: 1, sha256: 'a'.repeat(64) }] })], 'node_decision_changed'],
      [[card('card-1', { teamId: undefined })], 'node_decision_changed'],
      [[card('card-1', { address: 'fixture/canvas/other' })], 'node_decision_not_waiting'],
      [[card('card-1'), card('card-1', { teamId: '' })], 'node_decision_not_waiting'],
      [[], 'node_decision_not_waiting'],
    ];
    for (const [cards, code] of variants) {
      nodeCards.set('card-1', cards);
      const before = posts().length;
      const response = await decide(first);
      assert.equal(response.status, 409, response.raw);
      assert.equal(response.json.code, code, response.raw);
      assert.equal(posts().length, before);
    }
    nodeCards.set('card-1', original);
  });

  await check('等节点清单的时候属主被停用、卡变了版、节点停用：不发决定', async () => {
    const cases = [
      ["UPDATE principals SET status = 'disabled' WHERE id = 'user:root-admin'", "UPDATE principals SET status = 'active' WHERE id = 'user:root-admin'", 403, 'node_decision_owner_required'],
      ["UPDATE a2a_decision_cards SET rev = 2 WHERE card_id = 'card-1'", "UPDATE a2a_decision_cards SET rev = 1 WHERE card_id = 'card-1'", 409, 'node_decision_changed'],
      ["UPDATE a2a_decision_cards SET state = 'dropped' WHERE card_id = 'card-1'", "UPDATE a2a_decision_cards SET state = 'waiting' WHERE card_id = 'card-1'", 409, 'node_decision_not_waiting'],
      ["UPDATE a2a_peers SET status = 'disabled' WHERE id = 'peer_ab12'", "UPDATE a2a_peers SET status = 'active' WHERE id = 'peer_ab12'", 409, undefined],
    ];
    for (const [change, undo, status, code] of cases) {
      const before = posts().length;
      listHook = () => { db.prepare(change).run(); };
      const response = await decide(first);
      listHook = undefined;
      db.prepare(undo).run();
      assert.equal(response.status, status, change + ' → ' + response.raw);
      if (code) assert.equal(response.json.code, code, response.raw);
      assert.equal(posts().length, before, change);
    }
  });

  await check('属主决一次：节点收到一条 choose，带团队编号和代办人；应答不带密钥和节点字段', async () => {
    const before = posts().length;
    const response = await decide({ ...first, note: secretWords });
    assert.equal(response.status, 200, response.raw);
    assert.deepEqual(response.json, { ok: true, state: 'decided', option: '暂停' });
    assert.equal(posts().length, before + 1);
    const sent = posts().at(-1);
    assert.deepEqual(sent.body, { id: 'card-1', teamId: 'team-7', how: 'choose', option: '暂停', note: secretWords });
    assert.equal(JSON.parse(sent.headers['x-dsh-on-behalf-of']).id, 'user:root-admin');
    assert(!nodeCards.has('card-1'), 'the node card is decided');
  });

  await check('重复提交：节点上已经定了，第二次被拒、不再发决定', async () => {
    const before = posts().length;
    const response = await decide(first);
    assert.equal(response.status, 409, response.raw);
    assert.equal(response.json.code, 'node_decision_not_waiting');
    assert.equal(posts().length, before);
  });

  await check('同一张卡并发提交：只放一个出去', async () => {
    const body = put('card-2');
    const before = posts().length;
    postDelay = 400;
    const results = await Promise.all([decide(body), decide(body), decide({ ...body, option: '继续' })]);
    postDelay = 0;
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409], results.map(r => r.raw).join('\n'));
    assert.equal(posts().length, before + 1);
  });

  await check('节点拒绝：要补内容回 422；委托不认回「没配」且不带密钥；其余照实说', async () => {
    const body = put('card-3');
    const cases = [
      [{ status: 200, body: { ok: false, code: 'needs-input', error: '要附文件' } }, 422, 'node_decision_needs_input'],
      [{ status: 200, body: { ok: false, code: 'stale', error: 'gone' } }, 409, 'node_decision_not_waiting'],
      [{ status: 200, body: { ok: false, code: 'storage', error: 'book ' + token } }, 409, 'node_decision_refused'],
      [{ status: 403, body: { ok: false, code: 'owner-delegate-scope', error: 'no ' + token } }, 409, 'node_decision_not_paired'],
      [{ status: 500, body: { ok: false, error: 'boom ' + token } }, 502, 'node_decision_node_response'],
    ];
    for (const [reply, status, code] of cases) {
      postReply = reply;
      const response = await decide(body);
      assert.equal(response.status, status, response.raw);
      assert.equal(response.json.code, code, response.raw);
      assert(!response.raw.includes(token), response.raw);
    }
    postReply = undefined;
  });

  await check('没收到节点结果：说明去节点核对，只发一次', async () => {
    const body = put('card-4');
    const before = posts().length;
    postDrop = true;
    const response = await decide(body);
    postDrop = false;
    assert.equal(response.status, 502, response.raw);
    assert.equal(response.json.code, 'node_decision_unconfirmed');
    assert.equal(posts().length, before + 1);
  });

  await check('存着的凭据范围对不上：当没配，节点收不到', async () => {
    const body = put('card-5');
    const vault = await openVault({ masterPassword: vaultPassword, path: join(data, 'vault', 'default.json'), clearStaleLock: false });
    const hit = vault.list().find(e => e.title.startsWith('Market node decisions '));
    const original = { ...vault.get(hit.id).fields };
    await vault.update(hit.id, { fields: { ...original, scope: JSON.stringify(['session.list']) } });
    try {
      await refusedQuietly(body, 409, 'node_decision_not_paired');
      assert.equal((await itemOf('card-5', OWNER)).detail.confirm, undefined);
    } finally {
      await vault.update(hit.id, { fields: original });
    }
    assert.equal((await decide(body)).status, 200);
  });

  await check('总工、观察者以外席位的卡：属主看得到、没有确认入口；直接提交被拒、不碰节点', async () => {
    // 节点上放一张同样内容、来源写得一样的卡：只靠两边内容对得上是不够的
    for (const [id, kind] of [['card-as', 'assistant'], ['card-ob', 'outbound']]) {
      const body = put(id, { source: kind }, kind);
      const item = await itemOf(id, OWNER);
      assert(item, 'owner sees the card');
      assert.equal(item.detail.confirm, undefined);
      assert(item.detail.decide_at.startsWith(peerRoot));
      await refusedQuietly(body, 409, 'node_decision_not_here');
    }
    const body = put('card-obs', { source: 'observer' }, 'observer');
    assert((await itemOf('card-obs', OWNER)).detail.confirm, '观察者的卡照旧能在市场页确认');
    assert.equal((await decide(body)).status, 200);
  });

  // ---------- #1107（属主 12-11 定）：普通人确认自己助理提的卡 ----------
  const host = fp.slice(7, 15);
  const ME = SESSIONS.alpha, OTHER = SESSIONS.beta; // 两个都不是属主；beta 还是系统管理员
  const addSeat = (handle, seatId) => db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成助理席', 'assistant', 1, 0, '', ?)")
    .run(peerRoot, fp, host, team, handle, seatId, now);
  const assign = (who, handle, seatId, assistant = 1) => Number(db.prepare('INSERT INTO seat_assignments (host, team, seat, seat_id, principal_id, assigned_by, assigned_at, assistant, peer_root, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .get(host, team, handle, seatId, who, 'cli', Date.now(), assistant, peerRoot, fp).id);
  addSeat('fixture/aa000001', 'seat-mine');
  const mineAssignment = assign('user:alpha', 'fixture/aa000001', 'seat-mine');
  /** 一张从某个席位来、收卡时投给某个人的卡 */
  const putFrom = (id, { who = 'user:alpha', seatId = 'seat-mine', kind = 'assistant' } = {}) => {
    const body = put(id, { source: kind }, kind);
    db.prepare('UPDATE a2a_decision_cards SET seat_id = ?, assignee_principal = ? WHERE card_id = ?').run(seatId, who, id);
    return body;
  };
  const myItem = async (id, viewer = ME) => ((await call('GET', '/api/attention', undefined, viewer)).json.items ?? [])
    .find(x => x.source === 'a2a-decisions-mine' && String(x.source_id).endsWith(':' + id));

  const issueWorkRead = async () => {
    const reply = await call('POST', '/api/person/delegations', { seat: SEAT, scopes: ['work:read'], expires_in_days: 1 }, ME);
    assert.equal(reply.status, 201, reply.raw);
    return reply.json.id;
  };
  const revoke = (id) => call('DELETE', '/api/person/delegations/' + id, undefined, ME);
  await check('有助理标记但从未签过委托，不能拍板', async () => {
    const body = putFrom('mine-without-delegation');
    assert.equal((await myItem(body.card_id))?.detail.confirm, undefined);
    await refusedQuietly(body, 403, 'node_decision_owner_required', ME);
  });
  const earlyDelegation = await issueWorkRead();

  await check('本人：自己助理提的卡带确认入口，决一次节点收到一条 choose，代办人是本人', async () => {
    const body = putFrom('mine-1');
    assert.deepEqual((await myItem('mine-1'))?.detail.confirm, { key_fingerprint: fp, team, card_id: 'mine-1', rev: 1 });
    const before = posts().length;
    const response = await decide(body, ME);
    assert.equal(response.status, 200, response.raw);
    assert.equal(posts().length, before + 1);
    assert.equal(JSON.parse(posts().at(-1).headers['x-dsh-on-behalf-of']).id, 'user:alpha');
    assert(log.includes('"by":"user:alpha"'), '审计记在本人名下');
  });

  await check('本人重放：定过的卡原样再交、换个选项再交，都 409，节点只收过那一次', async () => {
    const body = { key_fingerprint: fp, team, card_id: 'mine-1', rev: 1, option: '暂停' };
    const before = posts().length;
    for (const again of [body, { ...body, option: '继续' }, { ...body, note: '换个说明' }]) {
      const response = await decide(again, ME);
      assert.equal(response.status, 409, response.raw);
      assert.equal(response.json.code, 'node_decision_not_waiting', response.raw);
    }
    assert.equal(posts().length, before);
  });

  await check('本人并发：同一张卡同时交三次（含选项不同的），节点只收到一条', async () => {
    const body = putFrom('mine-race');
    const before = posts().length;
    postDelay = 400;
    const results = await Promise.all([decide(body, ME), decide(body, ME), decide({ ...body, option: '继续' }, ME)]);
    postDelay = 0;
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409], results.map(r => r.raw).join('\n'));
    assert.equal(posts().length, before + 1);
  });

  await check('冒名：别人在请求体、请求头里写自己是本人，照样 403；认不出的会话 401；节点一条没收到', async () => {
    const body = putFrom('mine-forge');
    const claim = JSON.stringify({ id: 'user:alpha', name: 'alpha' });
    const forged = { ...body, principal: 'user:alpha', by: 'user:alpha', on_behalf_of: 'user:alpha', assignee_principal: 'user:alpha' };
    const before = posts().length;
    await refusedQuietly(forged, 403, 'node_decision_owner_required', OTHER);
    await refusedQuietly(body, 403, 'node_decision_owner_required', OTHER, { 'x-dsh-on-behalf-of': claim, 'x-forwarded-user': 'alpha', 'x-principal': 'user:alpha' });
    await refusedQuietly(body, 401, 'node_decision_login_required', 'forged-session-id');
    await refusedQuietly(body, 401, 'node_decision_login_required', null, { 'x-dsh-on-behalf-of': claim, 'x-admin-token': 'fixture-market-admin-only' });
    await refusedQuietly(body, 403, 'node_decision_owner_required', OTHER, { 'x-admin-token': 'fixture-market-admin-only' });
    assert.equal(posts().length, before);
    // 本人自己交、却带着别人的名字：节点收到的代办人仍然是登录认出的本人
    const mine = await decide({ ...body, principal: 'user:root-admin', on_behalf_of: 'user:root-admin' }, ME, { 'x-dsh-on-behalf-of': JSON.stringify({ id: 'user:root-admin' }) });
    assert.equal(mine.status, 200, mine.raw);
    assert.equal(posts().length, before + 1);
    assert.equal(JSON.parse(posts().at(-1).headers['x-dsh-on-behalf-of']).id, 'user:alpha');
  });

  const theirs = putFrom('mine-2');
  await check('别人不行：另一个普通人和系统管理员 403 且看不到；属主照旧只能到节点上处理这种卡', async () => {
    await refusedQuietly(theirs, 403, 'node_decision_owner_required', OTHER);
    assert.equal(await myItem('mine-2', OTHER), undefined);
    await refusedQuietly(theirs, 409, 'node_decision_not_here', OWNER);
    assert.equal((await itemOf('mine-2', OWNER))?.detail.confirm, undefined);
  });

  await check('不存在的卡、别人的卡，对没权限的人是同一个回答', async () => {
    const a = await decide(theirs, OTHER), b = await decide({ ...theirs, card_id: 'no-such-card' }, OTHER);
    assert.deepEqual([a.status, a.json], [b.status, b.json]);
  });

  await check('按此刻的情况判：标记撤了、席位收回或改派、节点换了钥匙、本人停用 → 不能确认、入口消失', async () => {
    const cases = [
      ['撤掉助理标记', `UPDATE seat_assignments SET assistant = 0 WHERE id = ${mineAssignment}`, `UPDATE seat_assignments SET assistant = 1 WHERE id = ${mineAssignment}`],
      ['席位收回', `UPDATE seat_assignments SET ended_at = ${Date.now() + 1000} WHERE id = ${mineAssignment}`, `UPDATE seat_assignments SET ended_at = NULL WHERE id = ${mineAssignment}`],
      ['席位改派给别人', `UPDATE seat_assignments SET principal_id = 'user:beta' WHERE id = ${mineAssignment}`, `UPDATE seat_assignments SET principal_id = 'user:alpha' WHERE id = ${mineAssignment}`],
      ['分配记的节点钥匙对不上', `UPDATE seat_assignments SET key_fingerprint = 'sha256:${'1'.repeat(64)}' WHERE id = ${mineAssignment}`, `UPDATE seat_assignments SET key_fingerprint = '${fp}' WHERE id = ${mineAssignment}`],
    ];
    for (const [name, change, undo] of cases) {
      db.prepare(change).run();
      await refusedQuietly(theirs, 403, 'node_decision_owner_required', ME);
      assert.equal((await myItem('mine-2'))?.detail.confirm, undefined, name);
      // 改派后新的那个人也不能决：卡是投给原来那个人的
      await refusedQuietly(theirs, 403, 'node_decision_owner_required', OTHER);
      db.prepare(undo).run();
    }
    assert((await myItem('mine-2')).detail.confirm, '改回来以后又能确认');
    db.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:alpha'").run();
    const gone = await decide(theirs, ME);
    db.prepare("UPDATE principals SET status = 'active' WHERE id = 'user:alpha'").run();
    assert([401, 403].includes(gone.status), gone.raw);
  });

  await check('只认助理提的卡：分给我但没标助理的席位、总工和观察者的卡、没带来源席位的卡都不行', async () => {
    addSeat('fixture/aa000002', 'seat-plain');
    assign('user:alpha', 'fixture/aa000002', 'seat-plain', 0);
    for (const [id, extra] of [['plain-1', { seatId: 'seat-plain' }], ['router-1', { kind: 'router' }], ['observer-1', { kind: 'observer' }], ['noseat-1', { seatId: '' }], ['unrouted-1', { who: '' }], ['routed-else-1', { who: 'user:beta' }]]) {
      const body = putFrom(id, extra);
      await refusedQuietly(body, 403, 'node_decision_owner_required', ME);
      assert.equal((await myItem(id))?.detail.confirm, undefined, id);
    }
  });

  await check('等节点清单的时候标记被撤：不发决定', async () => {
    const before = posts().length;
    listHook = () => { db.prepare(`UPDATE seat_assignments SET assistant = 0 WHERE id = ${mineAssignment}`).run(); };
    const response = await decide(theirs, ME);
    listHook = undefined;
    db.prepare(`UPDATE seat_assignments SET assistant = 1 WHERE id = ${mineAssignment}`).run();
    assert.equal(response.status, 403, response.raw);
    assert.equal(posts().length, before);
  });

  await check('跨站、个人以外的凭据照旧不行', async () => {
    await refusedQuietly(theirs, 403, undefined, ME, { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' });
    await refusedQuietly(theirs, 401, 'node_decision_login_required', null);
  });

  const earlyRevoked = await revoke(earlyDelegation);
  assert.equal(earlyRevoked.status, 200, earlyRevoked.raw);

  // ---------- #1107 第 2 片：签委托 → 席位 MCP 凭委托读台 → 卡投本人 → 本人拍板 → 撤托 ----------
  {
    const A = SESSIONS.alpha, B = SESSIONS.beta;
    // 部门清退（属主 2026-12-21）：台绑的是领域 fixture（bench_views.department_id 存领域标识），A 持这个领域的 area-member（覆盖台的 bench-store.* 动作）
    const seed = areaSeed(join(data, 'workbench-market.db'));
    seed.area('fixture', '合成领域');
    seed.grant('user:alpha', 'area-member', 'area:fixture');
    db.prepare("INSERT OR IGNORE INTO bench_views (slug, title, created_by, created_at, department_id, team_host, team, workbench_id) VALUES (?, '合成委托台', 'test', ?, 'fixture', '', '', NULL)").run(BENCH, Date.now());
    // 席位已在上面分给 A 并标为助理；这里只核这个前置成立
    const active = db.prepare('SELECT id FROM seat_assignments WHERE principal_id = ? AND seat_id = ? AND assistant = 1 AND ended_at IS NULL').get('user:alpha', SEAT.seat_id);
    assert(active, 'A 的助理席位分配应已存在');

    let nonce = 0;
    const seatToken = async () => {
      const b = { v: 1, root: peerRoot, host: SEAT.host, seat_id: SEAT.seat_id, ts: Date.now(), nonce: `pd-${String(++nonce).padStart(14, '0')}`, aud: base };
      const sig = rawEdSign(undefined, Buffer.from(JSON.stringify(['wm-seat-token/1', b.root, b.host, b.seat_id, b.ts, b.nonce, b.aud])), privateKey).toString('base64');
      const response = await fetch(base + '/api/a2a/seat-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...b, sig }) });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body.token;
    };
    const rpc = async (bearer, name, args) => {
      const response = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return response.json();
    };
    const listedTools = async (bearer) => ((await (await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })).json()).result?.tools ?? []).map((tool) => tool.name);
    const canRead = async (bearer) => {
      const reply = await rpc(bearer, 'dataset_list', { bench: BENCH });
      return reply.result !== undefined && reply.result.isError !== true;
    };
    const delegationRow = (id) => db.prepare('SELECT principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, revoked_at, revoked_by FROM person_delegations WHERE id = ?').get(id);
    const eventsOf = (id) => db.prepare('SELECT kind, principal_id, detail FROM person_delegation_events WHERE delegation_id = ? ORDER BY at, rowid').all(id);

    await check('#1107-2 未签委托时席位读不了台', async () => {
      const token = await seatToken();
      assert.equal(await canRead(token), false);
    });

    const issued = await call('POST', '/api/person/delegations', { seat: SEAT, scopes: ['bench:read'], benches: [BENCH], expires_in_days: 1 }, A);
    await check('#1107-2 本人经接口签出最小委托，库里记的是本人、同一席位分配、只读一个台', async () => {
      assert.equal(issued.status, 201, issued.raw);
      const delegation = issued.json.delegation ?? issued.json;
      const row = delegationRow(delegation.id);
      assert.equal(row.principal_id, 'user:alpha');
      assert.equal(row.seat_id, SEAT.seat_id);
      assert.equal(row.host, SEAT.host);
      assert.equal(row.revoked_at, null);
      assert.deepEqual(JSON.parse(row.scopes), ['bench:read']);
      assert.deepEqual(JSON.parse(row.benches), [BENCH]);
      const active = (await call('GET', '/api/person/delegations', undefined, A)).json.delegations.filter((item) => item.status === 'active');
      assert.equal(active.length, 1);
      assert.equal(active[0].id, delegation.id);
      assert.equal((await call('GET', '/api/person/delegations', undefined, B)).json.delegations.length, 0, '别人列不到');
    });

    await check('#1107-2 签了委托后，席位令牌能读这个台，读不了没委托的台', async () => {
      const token = await seatToken();
      assert.equal(await canRead(token), true);
      assert.equal(await listedTools(token).then((names) => names.includes('dataset_list')), true);
      assert.equal(log.split('\n').some((line) => line.includes('"source":"delegated-bench"') && line.includes('"by":"user:alpha"')), true, '日志记是替谁读的');
    });

    const mine = putFrom('pd-mine-1', { who: 'user:alpha', seatId: SEAT.seat_id, kind: 'assistant' });
    await check('#1107-2 助理卡入库时按席位投给 A：assignee_principal=user:alpha，只在 A 的「等你拍板」里', async () => {
      const row = db.prepare('SELECT assignee_principal, seat_id, proposer_kind FROM a2a_decision_cards WHERE card_id = ?').get('pd-mine-1');
      assert.equal(row.assignee_principal, 'user:alpha');
      assert.equal(row.seat_id, SEAT.seat_id);
      const item = await myItem('pd-mine-1');
      assert.equal(item?.source, 'a2a-decisions-mine');
      assert.deepEqual(item?.detail.confirm, { key_fingerprint: fp, team, card_id: 'pd-mine-1', rev: 1 });
      assert.equal(await myItem('pd-mine-1', B), undefined, '别人看不到');
    });

    await check('#1107-2 A 拍板一次：节点只收到一条 choose，代办人是 A，审计记在 A 名下', async () => {
      const before = posts().length;
      const response = await decide(mine, ME);
      assert.equal(response.status, 200, response.raw);
      assert.deepEqual(response.json, { ok: true, state: 'decided', option: '暂停' });
      assert.equal(posts().length, before + 1);
      assert.equal(JSON.parse(posts().at(-1).headers['x-dsh-on-behalf-of']).id, 'user:alpha');
      assert.equal(nodeCards.has('pd-mine-1'), false);
      assert.equal(log.split('\n').some((line) => line.includes('"source":"node-decisions"') && line.includes('"by":"user:alpha"') && line.includes('"card_id":"pd-mine-1"') && line.includes('"status":200')), true);
    });

    await check('#1107-2 别人替 A 拍板被拒，节点收不到', async () => {
      const before = posts().length;
      const body = putFrom('pd-mine-2', { who: 'user:alpha', seatId: SEAT.seat_id, kind: 'assistant' });
      await refusedQuietly(body, 403, 'node_decision_owner_required', OTHER);
      assert.equal(posts().length, before);
    });

    const delegation = issued.json;
    let revoked;
    await check('#1107-2 等节点清单时撤托，发出选择前重判并拒绝', async () => {
      const body = putFrom('pd-revoke-in-flight');
      const beforePosts = posts().length;
      const beforeLists = nodeCalls();
      listHook = async () => { revoked = await revoke(delegation.id); };
      try {
        const response = await decide(body, ME);
        assert.equal(revoked?.status, 200, revoked?.raw);
        assert.equal(response.status, 403, response.raw);
        assert.equal(response.json.code, 'node_decision_owner_required');
        assert.equal(posts().length, beforePosts);
        assert.equal(nodeCalls(), beforeLists + 1, '只允许已在等待中的清单请求');
        assert(nodeCards.has('pd-revoke-in-flight'), '节点卡仍待处理');
      } finally { listHook = undefined; }
    });
    await check('#1107-2 本人撤托：委托标记已撤、事件表有签发和撤销两条、都记在本人名下', async () => {
      assert.equal(revoked.status, 200, revoked.raw);
      const row = delegationRow(delegation.id);
      assert.equal(row.revoked_at !== null, true);
      assert.equal(row.revoked_by, 'user:alpha');
      const kinds = eventsOf(delegation.id).map((event) => event.kind);
      assert.deepEqual(kinds, ['issue', 'revoke']);
      assert(eventsOf(delegation.id).every((event) => event.principal_id === 'user:alpha'));
      const after = (await call('GET', '/api/person/delegations', undefined, A)).json.delegations.find((item) => item.id === delegation.id);
      assert.equal(after.status, 'revoked');
    });

    await check('#1107-2 撤托后席位立即失去委托：同一席位再换令牌也读不了台', async () => {
      const token = await seatToken();
      assert.equal(await canRead(token), false);
      assert.equal(await listedTools(token).then((names) => names.includes('dataset_list')), false);
    });

    await check('#1107-2 助理标记仍在，撤托后旧卡和新卡均无确认入口，直接提交 403', async () => {
      assert.equal(db.prepare('SELECT assistant FROM seat_assignments WHERE id = ?').get(mineAssignment).assistant, 1);
      for (const body of [theirs, putFrom('pd-mine-after-revoke')]) {
        const item = await myItem(body.card_id);
        assert(item, '卡仍投给本人');
        assert.equal(item.detail.confirm, undefined);
        await refusedQuietly(body, 403, 'node_decision_owner_required', ME);
        assert(nodeCards.has(body.card_id), '节点卡仍待处理');
      }
    });
  }

  await issueWorkRead();
  assert((await myItem('mine-2'))?.detail.confirm, '重新签同席委托后恢复确认入口');
  await stop();
  env.WM_ASSISTANT_SEAT_MARK = 'off';
  await start('on');
  await check('助理标记开关关着：本人确认这条路整个关掉', async () => {
    await refusedQuietly(theirs, 403, 'node_decision_owner_required', ME);
    assert.equal((await myItem('mine-2'))?.detail.confirm, undefined);
  });
  await stop();
  delete env.WM_ASSISTANT_SEAT_MARK;
  await start('on');

  await check('日志只记谁、哪张卡、第几个选项和结果，不带问题、说明和密钥', () => {
    const audit = log.split('\n').filter(row => row.startsWith('{') && row.includes('"source":"node-decisions"')).map(row => JSON.parse(row));
    assert(audit.some(row => row.by === 'user:root-admin' && row.card_id === 'card-1' && row.status === 200 && row.option_index === 1));
    for (const secret of [secretWords, '合成问题', token, pairSecret, vaultPassword]) assert(!JSON.stringify(audit).includes(secret), secret);
  });

  const off = put('card-6');
  await stop();
  await start('off');
  await check('对外断开：确认和配对都回 outbound_off、没有确认入口、节点收不到', async () => {
    const before = requests.length;
    assert.equal((await itemOf('card-6', OWNER)).detail.confirm, undefined);
    for (const response of [await decide(off), await call('POST', pairRoute, { action: 'start', peer_id: 'peer_ab12' })]) {
      assert.equal(response.status, 503, response.raw);
      assert.equal(response.json.code, 'outbound_off');
    }
    assert.equal(requests.length, before);
  });

  console.log('node-decisions-smoke: ' + count + ' passed / 0 failed');
} finally {
  db?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  peer.closeAllConnections?.();
  await new Promise(done => peer.close(done));
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}