import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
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
import { areaSeed } from './lib/area-seed.mjs';
import { openVault } from '../server/src/vault/store.ts';
import { freePort } from './lib/free-port.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.WM_SEAT_SESSION_SMOKE_TMP ?? join(root, 'tmp', 'seat-sessions-smoke');
mkdirSync(scratch, { recursive: true });
const work = mkdtempSync(join(scratch, 'run-'));
const data = join(work, 'data');
const home = join(work, 'home');
const ext = join(work, 'ext');
for (const path of [data, home, ext]) mkdirSync(path);
const fakeVaultPassword = 'IsolatedVault!Market-Session-2026';
const token = 'dshod_synthetic-seats-test-only';
const pairSecret = 'one-off-pair-secret-test-only';
const line = '合成会话正文';
const input = '合成插话测试';
const assignmentRequest = 'fixture-assignment-e2e';
const assignmentMessage = '合成分配验收消息';
// #1107 先问再做（属主 12-21 选 A）：本人对自己的助理说话时，市场在前面加这一行约定
const askFirstLine = '【工作台市场·本人对自己的助理】你是我的助理。要动手改任何东西（写数据、改文件、发消息、提交、派单）之前，先在这里说清要做什么、会改哪些，等我回「同意」再做；只是查看或回答的，不用问。';
const assignmentReply = '已收到合成分配验收消息';
const scope = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
// 属主本人的话：节点另给的一份委托，只收带着「谁说的」的
const voiceScope = ['session.owner-voice'], voiceToken = 'dshod_synthetic-owner-voice-test-only';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const fp = 'sha256:' + createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
const key = { host: fp.slice(7, 15), team: 'fixture/canvas/main', seat: 'fixture/11223344', seat_id: 'seat-workflow' };
const session = 'session-11223344-5566-7788-9900-aabbccddeeff';
const sessionRow = { id: session, team: key.seat, joined: true, live: true, archived: false };
const requests = [];
let assignmentExchange = [];
let echo = scope;
let pollState = 'waiting';
let duplicate = false;
let noSession = false;
let refuse = false;
// #1107 先叫醒再说：席位正忙（trigger 回 409 busy）、旧节点不认 trigger（400 mode）
let seatBusy = false;
let oldNode = false;
// 节点不理会「只要两边说的话」，把它想的、调的工具、读到的东西也给了
let tellsAll = false;
let drop = false;
let wrongCard = false;
let cardRequests = 0;
let afterSessionList;
// 节点答完「读一页」或回了「正忙」、市场还没往下走的那一刻
let whileAnswering;
let child;
let db;
let count = 0;
let log = '';
const route = '/api/teams/seat-session';
const outbound = process.argv.includes('--outbound-off') ? 'off' : 'on';
// #1107：助理标记开关关着时，这个接口要和没有「暂无会话」之前一个样
const assistantMark = process.argv.includes('--assistant-mark-off') ? 'off' : 'on';

/** 节点按事件给的一句话；市场交出来的同一句 */
const spoke = (seq, role, text) => ({ type: role + '/message', seq, data: role === 'user' ? { content: [{ type: 'text', text }] } : { message: { role, content: [{ type: 'text', text }] } } });
const shown = (seq, role, text) => ({ type: role + '/message', seq, content: [{ type: 'text', text }] });
const inner = '合成-只有属主能看的过程';
const everything = [
  spoke(0, 'user', line),
  { type: 'assistant/message', seq: 1, data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: inner }, { type: 'text', text: '我去读一下', cut: true, total: 9000 }, { type: 'tool-call', id: 'call-1', name: 'read', arguments: JSON.stringify({ path: inner }) }] } } },
  { type: 'tool/result', seq: 2, data: { message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'text', text: inner }] } } },
  { type: 'assistant/message', seq: 3, data: { message: { role: 'assistant', content: [{ type: 'tool-call', id: 'call-2', name: 'bash', arguments: JSON.stringify({ command: inner }) }] } } },
  { type: 'tool/result', seq: 4, data: { message: { role: 'tool', toolCallId: 'call-2', isError: true, content: [{ type: 'text', text: inner }] } } },
  { type: 'deliverables/presented', seq: 5, data: { files: [{ path: `/合成/${inner}.md`, description: inner }] } },
  spoke(6, 'assistant', '读完了'),
];

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}
const peer = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/.well-known/agent-card.json') {
    cardRequests++;
    const signed = signCard({ capabilities: {}, expiresAt: Date.now() + 60_000, name: 'fixture', session: 'fixture', team: 'fixture' },
      wrongCard ? generateKeyPairSync('ed25519').privateKey : privateKey);
    return json(res, 200, signed);
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
  requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: req.method, body, headers: req.headers });
  if (url.pathname === '/__dsh_a2a/owner-delegates/pair') {
    if (body?.id === 'pair-voice') return json(res, 200, { state: 'approved', token: voiceToken, scope: voiceScope });
    if (body?.action === 'start' && body.scope.join() === voiceScope.join()) return json(res, 200, { ok: true, id: 'pair-voice', code: 'ABC124', secret: pairSecret, expiresAt: new Date(Date.now() + 60_000).toISOString(), scope: voiceScope });
    if (body?.action === 'start') return json(res, 200, { ok: true, id: 'pair-fixture', code: 'ABC123', secret: pairSecret,
      expiresAt: new Date(Date.now() + 60_000).toISOString(), scope: echo });
    if (body?.action === 'poll' && body.secret === pairSecret) return json(res, 200, { state: pollState, token: pollState === 'approved' ? token : undefined, scope });
  }
  const spoken = url.pathname === '/__dsh_a2a/user/session/prompt' && body?.speaker !== undefined;
  if (req.headers['x-dsh-owner-delegate'] !== (spoken ? voiceToken : token) || refuse) {
    return json(res, 403, { ok: false, code: 'owner-delegate-scope', error: '合成节点拒绝 ' + token });
  }
  if (req.headers['x-api-key']) return json(res, 500, { ok: false, error: 'unexpected control key' });
  if (url.pathname === '/__dsh_a2a/user/sessions' && url.searchParams.get('team') === key.seat) {
    const sessions = noSession ? [] : duplicate ? [sessionRow, { ...sessionRow, id: 'session-11223344-0000-0000-0000-aabbccddeeff' }] : [sessionRow];
    afterSessionList?.();
    return json(res, 200, { sessions, count: sessions.length, truncated: false });
  }
  if (url.pathname === '/__dsh_a2a/user/session' && url.searchParams.get('id') === session) {
    whileAnswering?.();
    const events = tellsAll ? everything.map((e) => ({ ...e, steps: 2 })) : [spoke(0, 'user', line), ...(url.searchParams.has('before') ? [] : assignmentExchange)];
    return json(res, 200, { ok: true, id: session, format: url.searchParams.get('format'), events, now: { state: 'working', since: 1, goal: { id: 'goal-1', objective: '合成目标：三层货架' } }, secret: token });
  }
  if (url.pathname === '/__dsh_a2a/user/session/prompt' && body?.id === session) {
    if (drop) { req.socket.destroy(); return; }
    if (spoken) return json(res, 200, { ok: true, speaker: body.speaker, ...(body.text.startsWith('/goal') ? { delivered: 'command', result: { kind: 'success', text: 'Goal resumed' } } : { delivered: 'steered', woken: true }) });
    if (body.request_id === assignmentRequest && String(body.text).endsWith('\n' + assignmentMessage)) {
      assignmentExchange = [spoke(1, 'user', assignmentMessage), spoke(2, 'assistant', assignmentReply)];
    }
    if (body.mode === 'trigger') {
      if (seatBusy) whileAnswering?.();
      if (seatBusy) return json(res, 409, { ok: false, code: 'busy', error: 'trigger requires an idle session' });
      if (oldNode) return json(res, 400, { ok: false, code: 'mode', error: "mode must be 'steer' or 'queue'" });
      return json(res, 200, { mode: 'trigger', delivered: 'steered', woken: true, secret: token });
    }
    return json(res, 200, { mode: body.mode, delivered: body.mode === 'steer' ? 'steered' : 'queued', secret: token });
  }
  if (url.pathname === '/__dsh_a2a/user/session/stop' && body?.id === session) return json(res, 200, { stopped: true, secret: token });
  return json(res, 404, { ok: false, error: 'fixture route not found' });
});

async function check(name, test) {
  await test();
  count++;
  console.log('  ✓ ' + name);
}

try {
  peer.listen(0, '127.0.0.1');
  await once(peer, 'listening');
  const peerRoot = 'http://127.0.0.1:' + peer.address().port;
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const env = {};
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT']) if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, { HOME: home, TMPDIR: work, TEMP: work, TMP: work, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data,
    NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN: 'fixture-market-admin-only', REDIS_URL: '', WM_OUTBOUND: outbound, WM_ASSISTANT_SEAT_MARK: assistantMark,
    WM_EXTENSIONS_DIR: ext, IDENTITY_SEAM_ROOT: root, IDENTITY_FAKE_ADMIN_GRANT: 'admin', DSH_VAULT_PASSWORD: fakeVaultPassword });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'src/index.ts'], {
    cwd: join(root, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', chunk => { log += String(chunk); });
  child.stderr.on('data', chunk => { log += String(chunk); });
  async function call(method, path, body, viewer, headers = {}) {
    const headersOut = { ...headers };
    if (viewer) Object.assign(headersOut, { 'x-forwarded-for': '192.0.2.81', origin: base, 'sec-fetch-site': 'same-origin', cookie: 'session_id=' + viewer }, headers);
    const response = await fetch(base + path, { method, headers: { ...headersOut, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000), redirect: 'manual' });
    const raw = await response.text();
    return { status: response.status, cache: response.headers.get('cache-control'), json: JSON.parse(raw) };
  }
  let ready = false;
  for (const deadline = Date.now() + 35_000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await call('GET', '/api/health')).status === 200; } catch { await sleep(100); }
  }
  assert(ready, 'market did not become ready: ' + log.split('\n').slice(-7).join('\n'));
  for (const viewer of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) await call('GET', '/api/auth/viewer', undefined, viewer);
  const file = join(data, 'workbench-market.db');
  db = new DatabaseSync(file, { timeout: 5_000 });
  // 部门已清退（属主 2026-12-21）：团队认领的目标是领域 fixture，直接写库造
  areaSeed(file).area('fixture', '合成团队领域');
  const now = new Date().toISOString();
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, public_key, registered_by, registered_at, updated_at) VALUES ('peer_ab12', ?, 'fixture', '合成节点', 'active', ?, ?, 'cli', ?, ?)")
    .run(peerRoot, fp, publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), now, now);
  db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES (?, ?, ?, 'fixture', ?, ?)")
    .run(key.host, peerRoot, fp, now, now);
  db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, '合成席位', 'member', 1, 0, '', ?)")
    .run(peerRoot, fp, key.host, key.team, key.seat, key.seat_id, now);
  assert.equal((await call('POST', '/api/teams/claim', { host: key.host, team: key.team, department: 'fixture' })).status, 200);
  assert.ok([200, 201].includes((await call('POST', '/api/teams/leads', { host: key.host, team: key.team, principal: 'user:beta' })).status));
  const mine = viewer => call('GET', '/api/teams/mine', undefined, viewer);
  const matchesSeat = member => member.host === key.host && member.team === key.team && member.seat_id === key.seat_id;
  const read = (viewer, query = { before: '1', limit: '1' }) => call('GET', route + '?' + new URLSearchParams({ ...key, ...query }), undefined, viewer);
  const deniedRead = async viewer => {
    const response = await read(viewer, {});
    assert.equal(response.status, 404);
    assert.equal(response.json.code, 'seat_session_not_found');
    assert(!('events' in response.json));
  };
  await deniedRead(SESSIONS.alpha);
  assert(!(await mine(SESSIONS.alpha)).json.members.some(matchesSeat));
  const assigned = await call('POST', '/api/teams/assign', { ...key, principal: 'user:alpha' }, SESSIONS.beta);
  assert.equal(assigned.status, 201, JSON.stringify(assigned));
  assert.equal(requests.length, 0);
  const start = () => call('POST', route + '/pair', { action: 'start', peer_id: 'peer_ab12' });
  const poll = handle => call('POST', route + '/pair', { action: 'poll', handle });
  const write = (action, viewer = SESSIONS.alpha, headers) => call('POST', route, { ...key, action, text: input, request_id: 'fixture-' + action }, viewer, headers);

  if (outbound === 'off') {
    await check('outbound off denies read, queue, stop and pairing without reaching the node', async () => {
      for (const response of [await read(SESSIONS.alpha), await write('queue'), await write('stop'), await start()]) {
        assert.equal(response.status, 503);
        assert.equal(response.json.code, 'outbound_off');
      }
      assert.deepEqual(requests, []);
      assert.equal(cardRequests, 0);
    });
  } else {
    await check('anonymous, unrelated, cross-site and fake seat do not contact node', async () => {
      assert.equal((await read()).status, 401);
      assert.equal((await read(SESSIONS.noAdminFlag)).status, 404);
      const unrelatedSteer = await write('steer', SESSIONS.noAdminFlag);
      assert.equal(unrelatedSteer.status, 404);
      assert.equal(unrelatedSteer.json.code, 'seat_session_not_found');
      assert.equal((await write('steer', SESSIONS.alpha, { origin: 'https://cross-site.invalid', 'sec-fetch-site': 'cross-site' })).status, 403);
      assert.equal((await call('POST', route, { ...key, seat_id: 'forged', action: 'stop', request_id: 'fixture-forged' }, SESSIONS.alpha)).status, 404);
      assert.equal(requests.length, 0);
    });
    await check('pairing checks pin and missing scope before polling', async () => {
      wrongCard = true;
      assert.equal((await start()).status, 409);
      assert.equal(requests.length, 0);
      wrongCard = false;
      echo = undefined;
      const response = await start();
      assert.equal(response.json.code, 'seat_session_node_version');
      assert(!JSON.stringify(response.json).includes(pairSecret));
      echo = scope;
    });
    await check('owner starts and collects one scope-bound credential', async () => {
      const started = await start();
      assert.equal(started.status, 200);
      assert.deepEqual(Object.keys(started.json).sort(), ['code', 'expires_at', 'handle', 'ok', 'url']);
      assert.deepEqual(requests.at(-1).body.scope, scope);
      assert.equal((await poll(started.json.handle)).json.state, 'waiting');
      pollState = 'approved';
      const finished = await poll(started.json.handle);
      assert.deepEqual(finished.json, { ok: true, state: 'approved' });
      assert.equal((await poll(started.json.handle)).status, 404);
      assert(!readFileSync(join(data, 'vault/default.json'), 'utf8').includes(token));
    });
    if (assistantMark === 'on') {
      const mark = value => db.prepare("UPDATE seat_assignments SET assistant = ? WHERE principal_id = 'user:alpha' AND ended_at IS NULL").run(value);
      const advance = (id, fact, from, to) => {
        db.prepare("INSERT INTO work_item_log (item_id, fact, fact_source, fact_id, from_state, to_state, actor) VALUES (?, ?, 'fixture', ?, ?, ?, 'user:alpha')").run(id, fact, from + '-' + to + '-' + db.prepare('SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ?').get(id).n, from, to);
        db.prepare('UPDATE work_items SET state = ? WHERE id = ?').run(to, id);
      };
      const seed = (id, by = 'user:alpha') => {
        db.prepare("INSERT INTO work_items (id, title, created_by, creator_principal, source_kind) VALUES (?, 'fixture', ?, ?, 'agent')").run(id, by, by);
        advance(id, 'submit', 'draft', 'delivered');
        advance(id, 'eval', 'delivered', 'accepted');
        advance(id, 'report', 'accepted', 'progress');
        advance(id, 'report', 'progress', 'ready');
      };
      const state = id => db.prepare('SELECT state FROM work_items WHERE id = ?').get(id).state;
      const command = (text, request_id, viewer = SESSIONS.alpha, headers = {}, extra = {}) => call('POST', route, { ...key, action: 'queue', text, request_id, ...extra }, viewer, headers);
      await check('conversation decisions require the active assistant owner and browser origin', async () => {
        seed('wi_conversation_verify');
        const text = '/验收 wi_conversation_verify';
        assert.equal((await command(text, 'no-login', '', {}, { principal: 'user:alpha', actor: 'user:alpha' })).status, 401);
        assert.equal((await command(text, 'unmarked')).status, 403);
        mark(1);
        const lead = await command(text, 'lead-impersonation', SESSIONS.beta, {}, { principal: 'user:alpha', actor: 'user:alpha' });
        assert.equal(lead.status, 403);
        assert.equal(lead.json.code, 'conversation_decision_own_assistant_required');
        assert.equal((await command(text, 'no-origin', SESSIONS.alpha, { origin: '' })).status, 403);
        assert.equal((await command(text, 'cross-site', SESSIONS.alpha, { origin: 'https://different.invalid', 'sec-fetch-site': 'cross-site' })).status, 403);
        assert.equal(state('wi_conversation_verify'), 'ready');
      });
      await check('quoted words stay chat and revoked authority is checked at execution', async () => {
        const text = '/验收 wi_conversation_verify';
        for (const quote of ['他说：' + text, '「' + text + '」', '> ' + text, '下面是转述：\n' + text]) {
          const result = await command(quote, 'quote-' + requests.length);
          assert.equal(result.status, 200);
          assert.equal(result.json.conversation_decision, undefined);
          assert.equal(state('wi_conversation_verify'), 'ready');
        }
        afterSessionList = () => { mark(0); };
        try {
          const revoked = await command(text, 'revoked');
          assert.equal(revoked.status, 403);
          assert.equal(state('wi_conversation_verify'), 'ready');
        } finally { afterSessionList = undefined; mark(1); }
        seed('wi_conversation_foreign', 'user:beta');
        const foreign = await command('/验收 wi_conversation_foreign', 'wrong-item');
        assert.equal(foreign.json.code, 'work_item_not_found', JSON.stringify(foreign));
        assert.equal(foreign.status, 404);
        assert.equal(state('wi_conversation_foreign'), 'ready');
      });
      await check('verbatim audit, replay across rounds and changed payload on the same message ID', async () => {
        const text = '  /验收 wi_conversation_verify  ';
        const promptCount = requests.filter(row => row.path === '/__dsh_a2a/user/session/prompt').length;
        const first = await command(text, 'decision-verify');
        assert.equal(first.status, 200, JSON.stringify(first));
        assert.equal(first.json.conversation_decision, true);
        assert.equal(state('wi_conversation_verify'), 'done');
        assert.equal(requests.filter(row => row.path === '/__dsh_a2a/user/session/prompt').length, promptCount);
        const audit = db.prepare("SELECT * FROM conversation_work_decisions WHERE message_id = 'decision-verify'").get();
        assert.equal(audit.utterance, text);
        assert.equal(audit.principal, 'user:alpha');
        assert.equal(audit.session_id, session);
        assert.equal(audit.item_id, 'wi_conversation_verify');
        assert.equal(audit.action, 'verify');
        seed('wi_conversation_return');
        const sentBack = '/退回 wi_conversation_return： 补测试';
        assert.equal((await command(sentBack, 'decision-return')).status, 200);
        assert.equal(state('wi_conversation_return'), 'progress');
        // Simulate a later verified delivery returning to the ready state.
        advance('wi_conversation_return', 'report', 'progress', 'ready');
        const again = await command(sentBack, 'decision-return');
        assert.equal(again.json.duplicate, true);
        assert.equal(state('wi_conversation_return'), 'ready');
        assert.equal((await command('/验收 wi_conversation_return', 'decision-return')).status, 409);
        assert.equal(state('wi_conversation_return'), 'ready');
      });
      await check('release can be undone by its author before dispatch only', async () => {
        const event = 'wbe-0123456789abcdef';
        const item = 'wi_' + event;
        db.prepare("INSERT INTO workbench_events (event_id, source, workbench, item, context_id, submitter_kind, submitter, data_sha256, dispatch, routed) VALUES (?, 'app-data', 'fixture', '1', 'fixture', 'human', 'user:alpha', '', 1, 'target')").run(event);
        db.prepare("INSERT INTO workbench_event_deliveries (event_id, target_team, target_url, caller_session, status, message, reply_token_sha256) VALUES (?, ?, ?, '', 'held', 'fixture', '')").run(event, key.team, peerRoot);
        db.prepare("INSERT INTO work_items (id, title, created_by, creator_principal, source_kind, source_ref, review_by) VALUES (?, 'fixture', 'user:alpha', 'user:alpha', 'app-data', ?, 'requester')").run(item, event);
        db.prepare("INSERT INTO workbench_event_log (event_id, actor, action, detail) VALUES (?, 'user:alpha', 'recorded', '{}')").run(event);
        advance(item, 'submit', 'draft', 'held');
        const released = await command('/放行 ' + item, 'release-1');
        assert.equal(released.status, 200, JSON.stringify(released));
        assert.equal(released.json.undo_command, '/撤回放行 release-1');
        assert.equal(state(item), 'delivered');
        assert.equal((await command(released.json.undo_command, 'undo-lead', SESSIONS.beta)).status, 403);
        const restored = await command(released.json.undo_command, 'undo-1');
        assert.equal(restored.status, 200, JSON.stringify(restored));
        assert.equal(state(item), 'held');
        assert.equal(db.prepare('SELECT status FROM workbench_event_deliveries WHERE event_id = ?').get(event).status, 'held');
        assert.equal((await command('/放行 ' + item, 'release-2')).status, 200);
        assert.equal((await command('/撤回放行 release-1', 'undo-old')).status, 409);
        db.prepare("UPDATE workbench_event_deliveries SET attempts = 1 WHERE event_id = ?").run(event);
        assert.equal((await command('/撤回放行 release-2', 'undo-sent')).status, 409);
        assert.equal(state(item), 'delivered');
        mark(0);
      });

      // #1107 第 3 片：回执归因、放行/验收/退回各自的留痕，以及撤托在现行契约下的实际边界。
      // 现行实现：会话里的事项动作只认「本人此刻标为助理的席位」，不读委托；委托作用域里也没有「在会话里办事项」这一项。
      const decisionRow = id => db.prepare('SELECT * FROM conversation_work_decisions WHERE principal = ? AND message_id = ?').get('user:alpha', id);
      const doneLogs = id => db.prepare("SELECT to_state, actor FROM work_item_log WHERE item_id = ? AND to_state = 'done'").all(id);
      const progressLogs = id => db.prepare("SELECT from_state, to_state, actor FROM work_item_log WHERE item_id = ? AND to_state = 'progress'").all(id);
      mark(1); // 上面的放行用例结束时把标记撤了；这一片要先恢复，下面再单独验证撤标记
      const ownAssignment = db.prepare('SELECT id FROM seat_assignments WHERE principal_id = ? AND assistant = 1 AND ended_at IS NULL').get('user:alpha');
      assert(ownAssignment, 'A has one marked assistant assignment');
      await check('#1107-3 回执对得上本人、席位分配、会话、原话、事项和结果', async () => {
        const verify = decisionRow('decision-verify');
        const sent = decisionRow('decision-return');
        const release = decisionRow('release-1');
        for (const row of [verify, sent, release]) {
          assert.equal(row.principal, 'user:alpha');
          assert.equal(row.assignment_id, ownAssignment.id);
          assert.equal(row.session_id, session);
          assert.equal(row.status, 200);
          assert.equal(JSON.parse(row.result).ok, true);
        }
        assert.equal(verify.utterance, '  /验收 wi_conversation_verify  ');
        assert.equal(verify.item_id, 'wi_conversation_verify');
        assert.equal(verify.action, 'verify');
        assert.equal(sent.utterance, '/退回 wi_conversation_return： 补测试');
        assert.equal(sent.action, 'return');
        // 回执里不带退回原因；原因在事项留痕里（这里夹具直接改状态，留痕由 applyItemDecision 追加）
        assert(progressLogs(sent.item_id).some(row => row.from_state === 'ready' && row.actor === 'user:alpha'));
        assert.equal(release.utterance, '/放行 wi_wbe-0123456789abcdef');
        assert.equal(release.action, 'release');
        assert.equal(JSON.parse(release.result).state, 'delivered');
        assert(release.release_seq !== null, '放行记下投递序号');
        {
          const done = doneLogs('wi_conversation_verify');
          assert.equal(done.length, 1);
          assert.equal(done[0].to_state, 'done');
          assert.equal(done[0].actor, 'user:alpha');
        }
        assert(progressLogs('wi_conversation_return').some(row => row.from_state === 'ready' && row.actor === 'user:alpha'));
        const audit = log.split('\n').filter(row => row.startsWith('{') && row.includes('"source":"seat-sessions"')).map(row => JSON.parse(row));
        assert(audit.some(row => row.by === 'user:alpha' && row.seat_id === key.seat_id && row.action === 'queue' && row.status === 200));
      });
      await check('#1107-3 每个动作只执行一次：同编号重放返回原结果，换话同编号 409，新编号重做被状态拒绝', async () => {
        seed('wi_slice3_verify');
        const first = await command('/验收 wi_slice3_verify', 'slice3-verify');
        assert.equal(first.status, 200, first.raw);
        const again = await command('/验收 wi_slice3_verify', 'slice3-verify');
        assert.equal(again.json.duplicate, true);
        assert.deepEqual(again.json, { ...first.json, duplicate: true });
        assert.equal(doneLogs('wi_slice3_verify').length, 1);
        assert.equal((await command('/验收 wi_slice3_verify', 'slice3-verify-2')).status, 409);
        const changed = await command('/退回 wi_slice3_verify： 换了话', 'slice3-verify');
        assert.equal(changed.status, 409);
        assert.equal(changed.json.code, 'conversation_decision_replay_conflict');
      });
      await check('#1107-3 签委托再撤托：委托和事件留痕；会话动作不读委托，撤托后仍按助理标记执行，撤标记后才被拒', async () => {
        const issued = await call('POST', '/api/person/delegations', { seat: key, scopes: ['work:read'], expires_in_days: 1 }, SESSIONS.alpha);
        assert.equal(issued.status, 201, issued.raw);
        const delegation = issued.json.delegation ?? issued.json;
        const revoked = await call('DELETE', '/api/person/delegations/' + delegation.id, undefined, SESSIONS.alpha);
        assert.equal(revoked.status, 200, revoked.raw);
        const kinds = db.prepare('SELECT kind FROM person_delegation_events WHERE delegation_id = ? ORDER BY at, rowid').all(delegation.id).map(row => row.kind);
        assert.deepEqual(kinds, ['issue', 'revoke']);
        seed('wi_slice3_after_revoke');
        const afterRevoke = await command('/验收 wi_slice3_after_revoke', 'slice3-after-revoke');
        assert.equal(afterRevoke.status, 200, JSON.stringify(afterRevoke));
        assert.equal(state('wi_slice3_after_revoke'), 'done');
        seed('wi_slice3_unmarked');
        mark(0);
        try {
          const unmarked = await command('/验收 wi_slice3_unmarked', 'slice3-unmarked');
          assert.equal(unmarked.status, 403);
          assert.equal(unmarked.json.code, 'conversation_decision_own_assistant_required');
          assert.equal(state('wi_slice3_unmarked'), 'ready');
          assert.equal(decisionRow('slice3-unmarked'), undefined, '被拒的动作不写回执');
        } finally { mark(1); }
      });
      mark(0); // 还原这一段开始前的状态
    }
    await check('assigned person and team lead read via SDK using only the matched ID', async () => {
      const before = requests.length;
      const own = await read(SESSIONS.alpha);
      const led = await read(SESSIONS.beta);
      for (const res of [own, led]) {
        assert.equal(res.status, 200);
        assert.match(res.cache, /no-store/);
        assert.deepEqual(res.json, { ok: true, events: [shown(0, 'user', line)] });
      }
      assert.deepEqual(requests.slice(before).map(row => row.path), ['/__dsh_a2a/user/sessions','/__dsh_a2a/user/session','/__dsh_a2a/user/sessions','/__dsh_a2a/user/session']);
      assert.equal(requests[before].query.team, key.seat);
      assert.equal(requests[before+1].query.id, session);
      assert.equal(requests[before+1].query.before, '1');
      // 看席位会话的不止属主：只给两边说的话，中间做了什么不问节点要
      assert.equal(requests[before+1].query.steps, 'none');
      assert.equal(JSON.parse(requests[before+1].headers['x-dsh-on-behalf-of']).id, 'user:alpha');
    });
    await check('节点不理会「只要两边说的话」、把过程也给了，每句还写着后面做了几步、这会儿在做什么：本人和负责人拿到的仍只有两边说的话，几步、在做什么都不给', async () => {
      tellsAll = true;
      try {
        for (const viewer of [SESSIONS.alpha, SESSIONS.beta]) {
          const got = await read(viewer, {});
          assert.equal(got.status, 200);
          assert.deepEqual(got.json, { ok: true, events: [shown(0, 'user', line), { ...shown(1, 'assistant', ''), content: [{ type: 'text', text: '我去读一下', cut: true }] }, shown(6, 'assistant', '读完了')] }, '一共多长只写给属主的会话页');
          assert(!JSON.stringify(got.json).includes(inner));
          assert(!JSON.stringify(got.json).includes('steps'));
        }
      } finally { tellsAll = false; }
    });
    await check('revalidates the pinned peer after session discovery before sending a write', async () => {
      const status = db.prepare("UPDATE a2a_peers SET status = ? WHERE id='peer_ab12'");
      afterSessionList = () => status.run('disabled');
      const before = requests.length;
      try {
        const result = await write('stop');
        assert.equal(result.json.code, 'seat_session_node_changed');
        assert.deepEqual(requests.slice(before).map(x => x.method), ['GET']);
      } finally {
        afterSessionList = undefined;
        status.run('active');
      }
    });
    await check('a seat with no session on the node says so, only to people allowed to see it', async () => {
      noSession = true;
      try {
        const before = requests.length;
        const expected = assistantMark === 'off' ? 'seat_session_not_found' : 'seat_session_no_session';
        for (const res of [await read(SESSIONS.alpha), await write('stop')]) {
          assert.equal(res.status, 404);
          assert.equal(res.json.code, expected);
        }
        assert.deepEqual(requests.slice(before).map(x => x.method), ['GET', 'GET']);
        // 看不到这个席位的人问不出它有没有会话
        const stranger = await read(SESSIONS.noAdminFlag);
        assert.equal(stranger.json.code, 'seat_session_not_found');
        // 查清单期间节点被停用：按绑定变了回，不说有没有会话
        const status = db.prepare("UPDATE a2a_peers SET status = ? WHERE id='peer_ab12'");
        afterSessionList = () => status.run('disabled');
        try { assert.equal((await read(SESSIONS.alpha)).json.code, assistantMark === 'off' ? 'seat_session_not_found' : 'seat_session_node_changed'); }
        finally { afterSessionList = undefined; status.run('active'); }
      } finally { noSession = false; }
    });
    await check('duplicate session identity refuses before sending any write', async () => {
      duplicate = true;
      const before = requests.length;
      const refused = await write('stop');
      assert.equal(refused.status, 404);
      assert.equal(refused.json.code, 'seat_session_not_found');
      assert.deepEqual(requests.slice(before).map(x => x.method), ['GET']);
      duplicate = false;
    });
    await check('steer, queue and stop send one POST with its request ID and no token in reply', async () => {
      const before = requests.length;
      const a = await write('steer');
      const b = await write('queue', SESSIONS.beta);
      const c = await write('stop');
      // 席位空闲：先 trigger 叫醒并送进去（同一个请求号，只发一次），本人选的 steer / queue 照样回对应的 delivered
      assert.deepEqual(a.json, { ok: true, delivered: 'steered', woken: true, replayed: false });
      assert.deepEqual(b.json, { ok: true, delivered: 'queued', woken: true, replayed: false });
      assert.deepEqual(c.json, { ok: true, stopped: true, replayed: false });
      const writes = requests.slice(before).filter(x => x.method === 'POST');
      assert.deepEqual(writes.map(x => [x.body.id, x.body.request_id]), [[session,'fixture-steer'],[session,'fixture-queue'],[session,'fixture-stop']]);
      assert.deepEqual(writes.map(x => x.body.mode ?? null), ['trigger', 'trigger', null]);
      // 这时席位还不是谁的助理：原话照发，不加「先问再做」
      assert.deepEqual(writes.slice(0, 2).map(x => x.body.text), [input, input]);
    });
    await check('busy seat or old node: trigger is refused, then the chosen mode is sent once with the same request ID', async () => {
      for (const [flag, set] of [['busy', () => { seatBusy = true; }], ['old node', () => { oldNode = true; }]]) {
        set();
        const before = requests.length;
        const response = await write('queue');
        seatBusy = false; oldNode = false;
        assert.deepEqual(response.json, { ok: true, delivered: 'queued', woken: false, replayed: false }, flag);
        const posts = requests.slice(before).filter(x => x.method === 'POST' && x.path === '/__dsh_a2a/user/session/prompt');
        assert.deepEqual(posts.map(x => [x.body.mode, x.body.request_id]), [['trigger', 'fixture-queue'], ['queue', 'fixture-queue']], flag);
      }
    });
    await check('读回来以后、正忙要改发第二次之前，都按现状再核：不许了就不给内容，也不再往节点发', async () => {
      const status = db.prepare("UPDATE a2a_peers SET status = ? WHERE id='peer_ab12'");
      whileAnswering = () => status.run('disabled');
      try {
        const page = await read(SESSIONS.alpha);
        assert.deepEqual([page.status, page.json.code, 'events' in page.json], [409, 'seat_session_node_changed', false]);
        status.run('active'); seatBusy = true;
        const before = requests.length;
        const said = await write('queue');
        assert.deepEqual([said.status, said.json.code], [409, 'seat_session_node_changed']);
        assert.deepEqual(requests.slice(before).filter(x => x.method === 'POST').map(x => x.body.mode), ['trigger']);
      } finally { whileAnswering = undefined; seatBusy = false; status.run('active'); }
    });
    await check('node refusal preserves its code, redacts the delegate and does not send writes', async () => {
      refuse = true;
      const before = requests.length;
      const response = await write('queue');
      assert.equal(response.status, 403);
      assert.equal(response.json.code, 'owner-delegate-scope');
      assert.match(response.json.error, /合成节点拒绝/);
      assert(!response.json.error.includes(token));
      assert.equal(requests.length, before + 1);
      refuse = false;
    });
    await check('unanswered write does not retry', async () => {
      drop = true;
      const before = requests.length;
      assert.equal((await write('steer')).status, 502);
      assert.equal(requests.slice(before).filter(x => x.method === 'POST').length, 1);
      drop = false;
    });
    await check('a logged-in admin who is not the market owner cannot pair and nothing reaches the node', async () => {
      await call('GET', '/api/auth/viewer', undefined, SESSIONS.admin);
      const before = requests.length;
      const cards = cardRequests;
      for (const body of [{ action: 'start', peer_id: 'peer_ab12' }, { action: 'poll', handle: '00000000-0000-0000-0000-000000000000' }]) {
        const response = await call('POST', route + '/pair', body, SESSIONS.admin);
        assert.equal(response.status, 403);
        assert.equal(response.json.error, 'seat_session_owner_required');
      }
      assert.equal(requests.length, before);
      assert.equal(cardRequests, cards);
    });
    await check('a stored credential whose scope no longer matches is refused without any node request', async () => {
      // The vault HTTP surface is control-only here, so rewrite the stored entry through the vault store itself.
      const vault = await openVault({ masterPassword: fakeVaultPassword, path: join(data, 'vault', 'default.json'), clearStaleLock: false });
      const hit = vault.list().find(entry => entry.title.startsWith('Market seat sessions ') && !entry.deletedAt);
      assert(hit, 'seat session credential entry exists');
      const original = { ...vault.get(hit.id).fields };
      assert.equal(original.scope, JSON.stringify(scope));
      await vault.update(hit.id, { fields: { ...original, scope: JSON.stringify(['session.list']) } });
      const before = requests.length;
      try {
        for (const response of [await read(SESSIONS.alpha), await write('queue')]) {
          assert.equal(response.status, 503);
          assert.equal(response.json.code, 'seat_session_vault_unavailable');
        }
        assert.equal(requests.length, before);
      } finally {
        await vault.update(hit.id, { fields: original });
      }
      assert.equal((await read(SESSIONS.alpha)).status, 200);
    });
    await check('disabled node cannot reuse the stored delegate', async () => {
      const before = requests.length;
      const setStatus = db.prepare("UPDATE a2a_peers SET status = ? WHERE id = 'peer_ab12'");
      setStatus.run('disabled');
      try {
        await deniedRead(SESSIONS.alpha);
        assert.equal(requests.length, before);
      } finally {
        setStatus.run('active');
      }
    });
    if (assistantMark === 'on') {
      await check('#1107 assignee discovers marked seat, sends once, and reads the fixture reply', async () => {
        const marked = await call('POST', '/api/teams/assistant', { ...key, assistant: true }, SESSIONS.beta);
        assert.equal(marked.status, 200, JSON.stringify(marked));
        assert.equal(marked.json.assignment_id, assigned.json.id);
        const own = await mine(SESSIONS.alpha);
        assert.equal(own.status, 200);
        assert.equal(own.json.principal, 'user:alpha');
        assert.equal(own.json.members.find(matchesSeat)?.assistant, true);
        assert(!(await mine(SESSIONS.noAdminFlag)).json.members.some(matchesSeat));
        const before = requests.length;
        await deniedRead(SESSIONS.noAdminFlag);
        assert.equal(requests.length, before);
        assert.equal((await read(SESSIONS.alpha)).json.events[0]?.content[0].text, line);
        const message = { ...key, action: 'queue', text: assignmentMessage, request_id: assignmentRequest };
        const sent = await call('POST', route, message, SESSIONS.alpha);
        assert.equal(sent.status, 200);
        // 席位空闲：先叫醒再送话（#1107 12-20 现场体验：闲着的助理收不到排队的话）
        assert.deepEqual(sent.json, { ok: true, delivered: 'queued', woken: true, replayed: false });
        const prompt = requests.slice(before).filter(row => row.path === '/__dsh_a2a/user/session/prompt');
        assert.equal(prompt.length, 1);
        assert.equal(prompt[0].body.id, session);
        assert.equal(prompt[0].body.request_id, assignmentRequest);
        // 本人对自己的助理：前面带「先问再做」的约定，原话一字不改接在后面
        assert.equal(prompt[0].body.text, askFirstLine + '\n' + assignmentMessage);
        assert.equal(JSON.parse(prompt[0].headers['x-dsh-on-behalf-of']).id, 'user:alpha');
        const transcript = await read(SESSIONS.alpha, {});
        assert.equal(transcript.status, 200);
        assert.deepEqual(transcript.json.events.slice(1), [shown(1, 'user', assignmentMessage), shown(2, 'assistant', assignmentReply)]);
      });
    }
    await check('席位抽屉里标着「亲手发的」：本人和负责人都不算、一条都不送；是市场属主、又配了那一份，才按他本人说的送', async () => {
      const speak = (viewer, text = input, more = { own: true, time_zone: 'Asia/Shanghai' }) => call('POST', route, { ...key, action: 'queue', text, request_id: 'fixture-own', ...more }, viewer);
      const prompts = before => requests.slice(before).filter(row => row.path === '/__dsh_a2a/user/session/prompt').map(row => [row.headers['x-dsh-owner-delegate'] === voiceToken, row.body.speaker?.id ?? null, row.body.time_zone ?? null, row.body.text]);
      let before = requests.length;
      for (const viewer of [SESSIONS.alpha, SESSIONS.beta]) {
        const refused = await speak(viewer);
        assert.deepEqual([refused.status, refused.json.code], [403, 'owner_voice_required']);
        assert(!('voice' in (await read(viewer)).json), '不是属主的，不提这台认不认');
      }
      assert.deepEqual([(await speak(SESSIONS.alpha, input, { own: 'true' })).status, (await speak(SESSIONS.noAdminFlag)).status], [400, 404]);
      assert.deepEqual(prompts(before), []);
      // 让席位的本人临时当市场属主
      const grant = (await call('POST', '/api/grants', { principal: 'user:alpha', role: 'owner', scope: '*', reason: '合成：临时属主' })).json.grant.id;
      await call('POST', `/api/grants/${grant}/submit`);
      assert.equal((await call('POST', `/api/grants/${grant}/approve`)).status, 200);
      try {
        assert.equal((await read(SESSIONS.alpha)).json.voice, false);
        assert.equal((await speak(SESSIONS.alpha)).json.code, 'owner_voice_refused');
        assert.deepEqual(prompts(before), []);
        const pair = body => call('POST', '/api/node-sessions/pair', { use: 'voice', ...body }, SESSIONS.alpha);
        const started = await pair({ action: 'start', node: 'peer_ab12' });
        assert.equal((await pair({ action: 'poll', handle: started.json.handle })).json.state, 'approved', JSON.stringify(started.json));
        assert.equal((await read(SESSIONS.alpha)).json.voice, true);
        assert(!('voice' in (await read(SESSIONS.beta)).json));
        before = requests.length;
        assert.deepEqual((await speak(SESSIONS.alpha)).json, { ok: true, delivered: 'queued', woken: true, replayed: false });
        assert.deepEqual((await speak(SESSIONS.alpha, '/goal resume')).json, { ok: true, delivered: 'command', done: true, result: 'Goal resumed', replayed: false });
        // 不是亲手点的、不是属主的，说「/goal …」都不送：到了会话里只是一句话，目标不会动
        for (const viewer of [SESSIONS.alpha, SESSIONS.beta]) { const held = await speak(viewer, '/goal resume', {}); assert.deepEqual([held.status, held.json.code], [409, 'owner_voice_by_hand']); }
        assert.equal((await speak(SESSIONS.beta)).status, 403);
        // 席位是他自己的助理时，前面照旧带「先问再做」；本人说的 /goal 是给宿主的命令，原样送
        const first = assistantMark === 'on' ? askFirstLine + '\n' : '';
        assert.deepEqual(prompts(before), [[true, 'user:alpha', 'Asia/Shanghai', first + input], [true, 'user:alpha', 'Asia/Shanghai', '/goal resume']]);
      } finally { assert.equal((await call('POST', `/api/grants/${grant}/revoke`, { reason: '合成：撤' })).status, 200); }
      assert.deepEqual([(await speak(SESSIONS.alpha)).status, 'voice' in (await read(SESSIONS.alpha)).json], [403, false]);
    });
    await check('#1107 team lead unassigns and former assignee immediately loses access', async () => {
      const before = requests.length;
      const reversed = await call('POST', '/api/teams/unassign', key, SESSIONS.beta);
      assert.equal(reversed.status, 200);
      assert.deepEqual(reversed.json, { ok: true, removed: true });
      const own = await mine(SESSIONS.alpha);
      assert.equal(own.status, 200);
      assert(!own.json.members.some(matchesSeat));
      await deniedRead(SESSIONS.alpha);
      assert.equal(requests.length, before);
      assert.equal((await read(SESSIONS.beta)).status, 200, 'the test seat and its session still exist');
    });
    await check('audit keeps actor, node, seat, action and result only', () => {
      const audit = log.split('\n').filter(row => row.startsWith('{') && row.includes('"source":"seat-sessions"')).map(row => JSON.parse(row));
      assert(audit.some(row => row.by === 'user:alpha' && row.action === 'steer' && row.status === 200));
      for (const row of audit) assert.deepEqual(Object.keys(row).sort(), ['action','at','by','host',...(row.own === true ? ['own'] : []),'seat','seat_id','source','status','team']);
      assert(audit.some(row => row.own && row.status === 200) && audit.some(row => row.own && row.status === 403));
      for (const secret of [input, line, token, voiceToken, pairSecret, fakeVaultPassword]) assert(!JSON.stringify(audit).includes(secret));
    });
  }
  console.log('seat-sessions-smoke: ' + count + ' passed / 0 failed (outbound ' + outbound + ')');
} finally {
  db?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  await new Promise(resolve => peer.close(resolve));
  rmSync(work, { recursive: true, maxRetries: 5, retryDelay: 100 });
}
