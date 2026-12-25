// ci-suite: identity
// 属主的会话页（GET/POST /api/node-sessions…）。隔离实例 + 回环上的两个假节点（名片真签名、配对、会话清单、读、说、停）和一个没人应答的地址，全是合成数据。
// 对抗组：没登录、只有管理口令、本机命令行、普通人、系统管理员、跨站、伪造的节点和会话编号、没配对的节点、
// 等节点期间收回属主或停用节点、对外断开——一律拿不到内容，也不往节点发请求（节点那边一条都没收到）。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = join(root, 'tmp', 'node-sessions-test');
mkdirSync(scratch, { recursive: true });
const work = mkdtempSync(join(scratch, 'run-'));
const ADMIN = 'fixture-market-admin-only';
const OWNER = SESSIONS.admin; // 假来源的 root-admin，带属主授予
const scope = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const session = 'session-11223344-5566-7788-9900-aabbccddeeff';
const asleep = 'session-55667788-5566-7788-9900-aabbccddeeff', named = 'session-77889900-5566-7788-9900-aabbccddeeff';
const said = '合成过程正文-不该进日志', asked = '合成要说的话-不该进日志';
const twoLines = (text) => `${text}\n- 第二行`;
const DEAD = 'http://127.0.0.1:9'; // 没人应答

const rows = () => [
  { id: session, name: '合成席位甲', team: 'fixture/11223344', joined: true, live: true, archived: false, status: 'running', queued: 2, mtimeMs: 1_790_000_000_000 },
  { id: asleep, name: '合成席位乙', team: null, joined: true, live: false, archived: false },
  { id: 'session-99887766-5566-7788-9900-aabbccddeeff', name: '归档了的', live: false, archived: true },
  { name: '没有编号的' }, null,
  // 0.8.28 起自己的会话也写在哪台机器、能办哪几样
  { id: named, name: '合成席位丙', harness: 'dsh', machine: { id: 'node-one', name: '合成节点one' }, state: 'idle', can: ['read', 'say'], live: false, archived: false, said: { text: said, at: 1_790_000_050_000 }, mtimeMs: 1_790_000_060_000 },
  // 别家 harness 报来的，字段由 A2A-NET 定；没见过的值原样出来，不是网页地址的链接去掉
  { id: 'claude-code:abc', name: '合成别家甲', harness: 'claude-code', machine: { id: 'm-1', name: '合成机器', seenAt: '2026-12-24T08:00:00Z' }, state: 'stopped', why: 'limit',
    waiting: [{ what: '合成要拍板的事', by: '2026-12-26', since: '2026-12-24T06:34:00Z' }, { nothing: true }], said: { text: said, at: '2026-12-24T08:00:00Z' }, mtimeMs: 1_790_000_100_000, url: 'https://chat.synthetic.invalid/s/abc' },
  { id: 'future:1', name: '合成别家乙', harness: 'not-seen-before', machine: { name: '合成机器' }, state: 'pondering', url: 'javascript:alert(1)' },
];

/** 节点给得最满的一份清单：自己的、别处报来的各两百行，每行最后说的都是两千字 */
const long = '长'.repeat(2000);
const manyRows = () => Array.from({ length: 200 }, (_, i) => [
  { id: `session-${String(i).padStart(8, '0')}`, name: `合成席位${i}`, harness: 'dsh', state: 'idle', said: { text: long, at: 1_790_000_000_000 } },
  { id: `claude-code:${i}`, name: `合成别家${i}`, harness: 'claude-code', state: 'idle', machine: { id: 'm-1', name: '合成机器', seenAt: 1_790_000_000_000 }, said: { text: long, at: 1_790_000_000_000 } },
]).flat();

/** 假节点怎么答清单、读、说、停。during：答之前插一段（等节点期间收回属主、停用节点）；busy：正忙；bad：清单不成样子 */
const fakeNode = (name) => Object.assign(fakeDshNode(name, scope, {
  '/__dsh_a2a/user/sessions': async ({ node }) => {
    await node.during?.();
    return [200, { ok: true, count: 0, truncated: false, sessions: node.bad ? '不是清单' : node.many ? manyRows() : rows(), machine: { id: 'node-' + name, name: '合成节点' + name }, secret: node.token }];
  },
  '/__dsh_a2a/user/session': async ({ node, query }) => {
    await node.during?.();
    const as = (text) => (query.lines === 'keep' ? text : text.replace(/\s+/g, ' '));
    return [200, { total: 7, from: 5, to: 7, stale: false, entries: [{ i: 5, role: 'user', text: as(twoLines(asked)), time: 1_790_000_000_000 }, { i: 6, role: 'assistant', text: as(twoLines(said)) }], secret: node.token }];
  },
  '/__dsh_a2a/user/session/prompt': async ({ node, body }) => {
    await node.during?.();
    if (node.wakeMs) await sleep(node.wakeMs);
    if (body.mode === 'trigger') return node.busy ? [409, { ok: false, code: 'busy', error: 'trigger requires an idle session' }] : [200, { delivered: 'steered', woken: true }];
    return [200, { delivered: body.mode === 'steer' ? 'steered' : 'queued' }];
  },
  '/__dsh_a2a/user/session/stop': () => [200, { stopped: true }],
}), { busy: false, wakeMs: 0, during: undefined, bad: false, many: false });
const one = fakeNode('one'), two = fakeNode('two');
const heard = () => one.requests.length + two.requests.length + one.cards + two.cards;

let count = 0;
async function check(name, test) { await test(); count++; console.log('  ✓ ' + name); }
const running = [];

async function start(name, outbound) {
  const dir = join(work, name), port = await freePort(), base = 'http://127.0.0.1:' + port;
  for (const d of ['data', 'home', 'ext']) mkdirSync(join(dir, d), { recursive: true });
  const env = {};
  for (const k of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: join(dir, 'home'), TMPDIR: dir, TEMP: dir, TMP: dir, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: join(dir, 'data'), NODE_ENV: 'test', ADMIN_TOKEN: ADMIN,
    REDIS_URL: '', WM_OUTBOUND: outbound, WM_EXTENSIONS_DIR: join(dir, 'ext'), IDENTITY_SEAM_ROOT: root, DSH_VAULT_PASSWORD: 'IsolatedVault!Node-Sessions-2026' });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'src/index.ts'], { cwd: join(root, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  const srv = { log: '', child, data: join(dir, 'data') };
  running.push(srv);
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { srv.log += String(c); });
  /** viewer：从浏览器来的登录的人；不给就是没带任何凭据的远程请求 */
  srv.call = async (method, path, { viewer, body, headers = {} } = {}) => {
    const h = { 'x-forwarded-for': '192.0.2.83', origin: base, 'sec-fetch-site': 'same-origin', ...(viewer ? { cookie: 'session_id=' + viewer } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers };
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000), redirect: 'manual' });
    const text = await r.text();
    return { status: r.status, text, json: JSON.parse(text), cache: r.headers.get('cache-control') };
  };
  let ready = false;
  for (const end = Date.now() + 35_000; !ready && Date.now() < end && child.exitCode === null;) {
    try { ready = (await fetch(base + '/api/health')).status === 200; } catch { await sleep(100); }
  }
  if (!ready) throw instanceStartError('隔离实例没起来', srv.log);
  srv.db = new DatabaseSync(join(srv.data, 'workbench-market.db'), { timeout: 5_000 });
  const now = new Date().toISOString();
  const add = srv.db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, public_key, registered_by, registered_at, updated_at) VALUES (?, ?, 'fixture', '各节点名片上的名字都一样', ?, ?, ?, 'cli', ?, ?)");
  add.run('peer_01', 'http://127.0.0.1:' + one.server.address().port, 'active', one.fp, one.publicKey, now, now);
  add.run('peer_02', 'http://127.0.0.1:' + two.server.address().port, 'active', two.fp, two.publicKey, now, now);
  add.run('peer_03', DEAD, 'active', one.fp, one.publicKey, now, now);
  add.run('peer_04', 'http://127.0.0.1:10', 'disabled', one.fp, one.publicKey, now, now);
  for (const v of [OWNER, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { viewer: v });
  return srv;
}

const LIST = '/api/node-sessions', MSG = '/api/node-sessions/messages';
const at = (node, id = session, extra = '') => `${MSG}?node=${node}&session=${encodeURIComponent(id)}${extra}`;
const say = (action = 'queue', over = {}) => ({ node: 'peer_01', session, action, text: asked, request_id: 'fixture-' + action, ...over });
/** 这组请求的四种样子：节点清单、一个节点的会话、读、说 */
const everything = (srv, opts) => Promise.all([
  srv.call('GET', LIST, opts), srv.call('GET', LIST + '?node=peer_01', opts), srv.call('GET', at('peer_01'), opts), srv.call('POST', MSG, { ...opts, body: say() }),
]);

try {
  for (const n of [one, two]) { n.server.listen(0, '127.0.0.1'); await once(n.server, 'listening'); }
  const srv = await startWithEnvironmentRetry((i) => start('on-' + i, 'on'));
  const owner = { viewer: OWNER };
  const cli = (method, path, body) => srv.call(method, path, { body, headers: { 'x-forwarded-for': null, origin: null, 'sec-fetch-site': null } });

  await check('没登录、只有管理口令、本机命令行：401，节点一条请求都没收到', async () => {
    const before = heard();
    const anonymous = await everything(srv, {});
    // 说话那条先撞写请求总门（要管理员），别的由路由认人
    assert.deepEqual(anonymous.map((r) => r.status), [401, 401, 401, 403]);
    for (const r of await everything(srv, { headers: { 'x-admin-token': ADMIN } })) { assert.equal(r.status, 401); assert.equal(r.json.error, 'node_session_login_required'); }
    for (const r of [await cli('GET', LIST), await cli('GET', LIST + '?node=peer_01'), await cli('GET', at('peer_01')), await cli('POST', MSG, say())]) assert.equal(r.status, 401);
    assert.equal(heard(), before);
  });
  await check('登录了但不是属主（普通人、系统管理员、带着管理口令的普通人）：403，节点一条请求都没收到', async () => {
    const draft = await cli('POST', '/api/grants', { principal: 'user:beta', role: 'admin', scope: '*', reason: '合成：系统管理员' });
    await cli('POST', `/api/grants/${draft.json.grant.id}/submit`);
    assert.equal((await cli('POST', `/api/grants/${draft.json.grant.id}/approve`)).status, 200);
    const before = heard();
    for (const opts of [{ viewer: SESSIONS.alpha }, { viewer: SESSIONS.beta }, { viewer: SESSIONS.alpha, headers: { 'x-admin-token': ADMIN } }]) {
      const got = await everything(srv, opts);
      assert.deepEqual(got.map((r) => r.status), [403, 403, 403, 403]);
      for (const r of got.slice(0, 3)) assert.equal(r.json.code, 'node_session_owner_required');
      for (const r of got) assert(!r.text.includes('peer_') && !r.text.includes('127.0.0.1'), '不说有哪些节点');
    }
    assert.equal(heard(), before);
  });
  await check('属主从别的网站发来：403，节点一条请求都没收到', async () => {
    const before = heard();
    for (const headers of [{ origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' }, { origin: 'https://cross-site.invalid', 'sec-fetch-site': null }, { origin: null, 'sec-fetch-site': 'cross-site' }]) {
      assert.deepEqual((await everything(srv, { viewer: OWNER, headers })).map((r) => r.status), [403, 403, 403, 403]);
    }
    assert.equal(heard(), before);
  });

  await check('还没配对的节点：清单上写明，读和说都 503，名片以外的请求一条都没发', async () => {
    const listed = await srv.call('GET', LIST, owner);
    assert.equal(listed.status, 200);
    assert.equal(listed.cache, 'private, no-store');
    assert.deepEqual(listed.json.nodes.map((n) => [n.id, n.paired]).sort(), [['peer_01', false], ['peer_02', false], ['peer_03', false]], '停用的不列');
    assert.deepEqual(listed.json.nodes.find((n) => n.id === 'peer_03'), { id: 'peer_03', address: '127.0.0.1:9', url: 'http://127.0.0.1:9', paired: false });
    const before = one.requests.length;
    for (const r of (await everything(srv, owner)).slice(1)) { assert.equal(r.status, 503); assert.equal(r.json.code, 'node_session_vault_unavailable'); }
    assert.equal(one.requests.length, before);
  });
  await check('和席位会话共用一份配对：在那边配过，这边就接通了', async () => {
    for (const id of ['peer_01', 'peer_02']) {
      const started = await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'start', peer_id: id } });
      assert.equal(started.status, 200, started.text);
      assert.equal((await srv.call('POST', '/api/teams/seat-session/pair', { ...owner, body: { action: 'poll', handle: started.json.handle } })).json.state, 'approved');
    }
    assert.deepEqual((await srv.call('GET', LIST, owner)).json.nodes.map((n) => [n.id, n.paired]).sort(), [['peer_01', true], ['peer_02', true], ['peer_03', false]]);
  });

  await check('清单：在干活、空着、别家的都照实列，节点自己的都能在这里打开；归档的、认不出编号的不列；委托不外带', async () => {
    const got = await srv.call('GET', LIST + '?node=peer_01', owner);
    assert.equal(got.status, 200);
    assert(!got.text.includes(one.token));
    assert.deepEqual(got.json.machine, { id: 'node-one', name: '合成节点one' });
    assert.deepEqual(got.json.sessions, [
      { id: session, name: '合成席位甲', harness: 'dsh', state: 'working', here: true, queued: 2, at: 1_790_000_000_000 },
      { id: asleep, name: '合成席位乙', harness: 'dsh', state: 'idle', here: true },
      { id: named, name: '合成席位丙', harness: 'dsh', state: 'idle', here: true, said: { text: said, at: 1_790_000_050_000 }, at: 1_790_000_060_000 },
      { id: 'claude-code:abc', name: '合成别家甲', harness: 'claude-code', state: 'stopped', here: false, why: 'limit', machine: { id: 'm-1', name: '合成机器', seen_at: Date.parse('2026-12-24T08:00:00Z') },
        waiting: [{ what: '合成要拍板的事', by: '2026-12-26', since: Date.parse('2026-12-24T06:34:00Z') }], said: { text: said, at: Date.parse('2026-12-24T08:00:00Z') }, at: 1_790_000_100_000, url: 'https://chat.synthetic.invalid/s/abc' },
      { id: 'future:1', name: '合成别家乙', harness: 'not-seen-before', state: 'pondering', here: false, machine: { name: '合成机器' } },
    ]);
  });
  await check('读一页：带时间、带翻页参数，换行照原样；代办人写的是属主', async () => {
    const got = await srv.call('GET', at('peer_01', session, '&before=9&limit=2&chars=500'), owner);
    assert.deepEqual(got.json, { ok: true, entries: [{ i: 5, role: 'user', text: twoLines(asked), time: 1_790_000_000_000 }, { i: 6, role: 'assistant', text: twoLines(said) }], total: 7, from: 5, to: 7, stale: false });
    const sent = one.requests.at(-1);
    assert.deepEqual(sent.query, { id: session, before: '9', limit: '2', chars: '500', lines: 'keep' });
    assert.equal(JSON.parse(sent.headers['x-dsh-on-behalf-of']).id, 'user:root-admin');
  });
  await check('说一句、停当前轮：各发一次，原话不改，带请求号；正忙时改用选的方式再发一次', async () => {
    const before = one.requests.length;
    assert.deepEqual((await srv.call('POST', MSG, { ...owner, body: say('steer') })).json, { ok: true, delivered: 'steered', woken: true, replayed: false });
    assert.deepEqual((await srv.call('POST', MSG, { ...owner, body: say('stop') })).json, { ok: true, stopped: true, replayed: false });
    one.busy = true;
    assert.deepEqual((await srv.call('POST', MSG, { ...owner, body: say('queue') })).json, { ok: true, delivered: 'queued', woken: false, replayed: false });
    one.busy = false;
    assert.deepEqual(one.requests.slice(before).map((r) => [r.path.split('/').at(-1), r.body.id, r.body.mode, r.body.text, r.body.request_id]), [
      ['prompt', session, 'trigger', asked, 'fixture-steer'], ['stop', session, undefined, undefined, 'fixture-stop'],
      ['prompt', session, 'trigger', asked, 'fixture-queue'], ['prompt', session, 'queue', asked, 'fixture-queue'],
    ]);
    assert(one.requests.every((r) => r.path.endsWith('/user/session') === ('lines' in r.query)), '只有读会话才请节点留换行');
  });
  await check('睡着的会话要先叫醒，九秒才回也算送到，不当成没应答', async () => {
    one.wakeMs = 9_000;
    const got = await srv.call('POST', MSG, { ...owner, body: say('queue', { session: asleep }) });
    one.wakeMs = 0;
    assert.equal(got.status, 200, got.text);
    assert.equal(got.json.woken, true);
  });

  await check('伪造的节点、停用的节点、写法不对的会话编号和话：不往节点发', async () => {
    const before = heard();
    assert.deepEqual((await Promise.all([srv.call('GET', LIST + '?node=peer_ff', owner), srv.call('GET', LIST + '?node=peer_04', owner), srv.call('GET', at('peer_ff'), owner), srv.call('POST', MSG, { ...owner, body: say('queue', { node: 'peer_ff' }) })])).map((r) => r.status), [404, 404, 404, 404]);
    const bad = [LIST + '?node=', LIST + '?node=../x', LIST + '?node=peer_01&node=peer_02', at('peer_01', 'claude-code:abc'), at('peer_01', '../../x'), at('peer_01', ''), at('peer_01', session, '&limit=101'), at('peer_01', session, '&before=-1')];
    for (const path of bad) assert.equal((await srv.call('GET', path, owner)).status, 400, path);
    for (const over of [{ session: 'claude-code:abc' }, { session: undefined }, { action: 'trigger' }, { action: undefined }, { text: '   ' }, { text: 7 }, { text: '长'.repeat(8001) }, { request_id: '' }, { request_id: '有空格 的' }]) {
      assert.equal((await srv.call('POST', MSG, { ...owner, body: say('queue', over) })).status, 400, JSON.stringify(over).slice(0, 40));
    }
    assert.equal(heard(), before);
  });
  await check('没人应答的节点只影响它自己', async () => {
    const [dead, alive] = await Promise.all([srv.call('GET', LIST + '?node=peer_03', owner), srv.call('GET', LIST + '?node=peer_02', owner)]);
    assert.equal(dead.status, 409);
    assert.equal(dead.json.code, 'node_session_node_changed');
    assert.equal(alive.status, 200);
    assert.equal(alive.json.sessions.length, 5);
  });
  await check('节点给得最满的清单也读得到；打得开的只要最后一句的开头，打不开的留全', async () => {
    one.many = true;
    const got = await srv.call('GET', LIST + '?node=peer_01', owner);
    one.many = false;
    assert.equal(got.status, 200, got.text.slice(0, 200));
    assert.deepEqual(got.json.sessions.map((s) => s.said.text.length), Array.from({ length: 400 }, (_, i) => (i % 2 ? 2000 : 301)));
  });
  await check('节点回的不是清单：502，不当成「没有会话」', async () => {
    one.bad = true;
    const got = await srv.call('GET', LIST + '?node=peer_01', owner);
    one.bad = false;
    assert.equal(got.status, 502);
    assert(!('sessions' in got.json));
  });

  await check('等节点期间收回了属主：内容不交出去，也不再发第二次', async () => {
    // 甲临时当属主：每一轮给一条新的授予，等节点时把它撤掉（授予只能往前走，撤了不能放回去）
    const alpha = { viewer: SESSIONS.alpha };
    const withdrawnDuring = async (method, path, body) => {
      const id = (await cli('POST', '/api/grants', { principal: 'user:alpha', role: 'owner', scope: '*', reason: '合成：临时属主' })).json.grant.id;
      await cli('POST', `/api/grants/${id}/submit`);
      assert.equal((await cli('POST', `/api/grants/${id}/approve`)).status, 200);
      assert.equal((await srv.call('GET', LIST, alpha)).status, 200, '撤之前是属主');
      one.during = async () => { assert.equal((await cli('POST', `/api/grants/${id}/revoke`, { reason: '合成：撤' })).status, 200); one.during = undefined; };
      return srv.call(method, path, { ...alpha, body });
    };
    try {
      const list = await withdrawnDuring('GET', LIST + '?node=peer_01');
      assert.deepEqual([list.status, list.json.code, 'sessions' in list.json], [403, 'node_session_owner_required', false]);
      const read = await withdrawnDuring('GET', at('peer_01'));
      assert.deepEqual([read.status, read.json.code, 'entries' in read.json], [403, 'node_session_owner_required', false]);
      one.busy = true;
      const before = one.requests.length;
      assert.equal((await withdrawnDuring('POST', MSG, say('queue'))).status, 403);
      assert.deepEqual(one.requests.slice(before).map((r) => r.body.mode), ['trigger'], '只有先试的那一次');
    } finally { one.during = undefined; one.busy = false; }
    assert.equal((await srv.call('GET', LIST + '?node=peer_01', owner)).status, 200);
  });
  await check('等节点期间节点被停用：409，内容不交出去', async () => {
    const status = srv.db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_01'");
    one.during = () => status.run('disabled');
    try {
      const read = await srv.call('GET', at('peer_01'), owner);
      assert.deepEqual([read.status, 'entries' in read.json], [409, false]);
    } finally { one.during = undefined; status.run('active'); }
  });
  await check('每次操作留一行：谁、哪个节点、哪个会话、做了什么、结果；不含内容和凭据', async () => {
    const audit = srv.log.split('\n').filter((l) => l.startsWith('{') && l.includes('"source":"node-sessions"')).map((l) => JSON.parse(l));
    for (const action of ['list', 'read', 'steer', 'queue', 'stop']) assert(audit.some((r) => r.action === action && r.by === 'user:root-admin' && r.node === 'peer_01' && r.status === 200), action);
    assert(audit.some((r) => r.status === 403 && r.by === 'user:alpha'), '被拒的也留');
    for (const r of audit) assert.deepEqual(Object.keys(r).sort(), ['action', 'at', 'by', 'node', 'session', 'source', 'status']);
    for (const hidden of [said, asked, one.token, two.token, one.secret]) assert(!srv.log.includes(hidden), hidden.slice(0, 8));
  });

  const off = await startWithEnvironmentRetry((i) => start('off-' + i, 'off'));
  await check('对外断开：四样都 503，一条请求都没发', async () => {
    const before = heard();
    for (const r of await everything(off, owner)) { assert.equal(r.status, 503); assert.equal(r.json.code, 'outbound_off'); }
    assert.equal(heard(), before);
  });
  console.log(`node-sessions-test: ${count} passed / 0 failed`);
} finally {
  for (const s of running) {
    s.db?.close();
    if (s.child.exitCode === null && s.child.signalCode === null) { s.child.kill('SIGTERM'); await once(s.child, 'exit'); }
  }
  for (const n of [one, two]) await new Promise((r) => n.server.close(r));
  rmSync(work, { recursive: true, maxRetries: 5, retryDelay: 100 });
}
