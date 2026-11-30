#!/usr/bin/env node
// 工作台事件层 v1 冒烟（契约：dsh-open-a2a-net docs/protocol/workbench-event.md）。
// 隔离 DATA_DIR + 本机回环假对端；对端用上游 verifyOriginClaim 按「不绑定窗已关」验每次投递。
// 判据：
//   W1 画布队名可作通知绑定的 agent_node（旧正则 400）
// 事件经「安排一件事」（POST /api/work-items，登录的员工 alpha）建；放行经事项的入口（POST /api/work-items/:id/release），
// 团队都没有负责人，由持有管理层授予的人代办。旧的「录入 run → 管理员发布」和管理员的放行入口已退役。
//   W2 先过目（review 缺省）→ 投递 held，对端收 0；W3 放行后投出，信封字段齐、task_id=<event_id>.d<投递>.a<尝试>、来源签名过验、明文 token 投后清空；
//      再放一次回 duplicate、不再放；旧的管理员放行入口 404
//   W4 决定端点：错 token 404 / 缺理由 400 / ask→accept 200 / 终态后再写 409；业务面浏览器请求可达（远程豁免）
//   W5 中心总开关和员工直派都开、不要先过目 → 自动投递；要先过目 → 仍 held
//   W6 对端前两次「登记幂等键后拒投」→ 退避重试后真的送达（不把 -32003 当已送达）；一直拒 → 5 次后 dead；
//      notify+both 双绑定按节点去重（可派团队里只出现一次）；每次投递的 token 不同
//   W7 没有绑定的团队派不了：安排回 400、不建事件；旧的发布入口 404
//   W8 自产台表单提交 → submitter_kind=unverified、dispatch:false、无 reply、旧字段保留
//   W9 只增日志：UPDATE/DELETE 被触发器拒
//   W10 撤回 → 未发出的投递 cancelled、release 409；未送达的投递不能回写决定；token 送达 7 天后过期 410
//   W11 超过传输上限的载荷 → 一次即 dead（不重试 5 次）；W12 画布名与上游同规则（中文、中间空格可；>40 / 纯数字拒）
//   W13 发送途中撤回：撤回如实报 in_flight，落定记 sent + sent-after-withdraw（不把 cancelled 事后改写）
//   终态判据非空：注入一条 73h 前的 held，判据必须抓到
//   W14 阶段八 8b / #1087：只通知或未验证事件保留来源但不建事项；合法派发状态对得上，回填与实时逐行相同
import { freePort } from './lib/free-port.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { signCard } from '@nelsonlongxiang/dsh-open-a2a-net/card';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const originSrc = process.env.A2A_ORIGIN_SRC ?? resolve('..', 'dsh-open-a2a-net', 'src', 'origin-claim.ts');
const { verifyOriginClaim } = await import(pathToFileURL(originSrc).href);

mkdirSync('tmp', { recursive: true });
const data = mkdtempSync(resolve('tmp', 'wbe-'));
const port = await freePort();
const base = 'http://127.0.0.1:' + port;
const gh = await startFakeGithub();
const env = { ...process.env, NODE_ENV: 'test', IDENTITY_SEAM_ROOT: resolve('.'), IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_GITHUB_API: gh.api, PORT: String(port), DATA_DIR: data, ADMIN_TOKEN: 'wbe-test', MCP_GATEWAY: 'on', REDIS_URL: '', LAYERFS_SERVICE_URL: '', MARKET_PUBLIC_URL: base, A2A_OUTBOX_BACKOFF_SCALE: '0.0001' };
const PRELOAD = pathToFileURL(resolve('scripts/identity-fake-preload.mjs')).href;
let child, logs = '', pass = 0;
const check = async (name, fn) => { await fn(); pass++; console.log('PASS ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 假对端：mode 决定应答；每次投递都过上游裁判
// 假对端按上游 /a2a/direct 的顺序：先验来源、再按 task_id 登记幂等键（全机唯一，指纹=team+caller+message+wait），
// 登记之后才判能否投递——拒投时回 200 + -32000，同一 task_id 再来就是 409 -32003/-32002。
function makePeer() {
  const peer = { got: [], verdicts: [], claims: new Map(), failFirst: 0, alwaysFail: false, delayMs: 0 };
  // 阶段七 R3：市场发出投递前会取对端名片记下对端是谁；假对端照真实宿主提供签名名片（zone = peer）
  const cardKey = generateKeyPairSync('ed25519').privateKey;
  peer.server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/.well-known/agent-card.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(signCard({ capabilities: {}, expiresAt: Date.now() + 3600_000, name: 'peer', session: 'peer', team: 'peer' }, cardKey)));
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const verdict = await verifyOriginClaim(req, {
        cardCache: new Map(), audiences: [peer.base], unboundOpen: false, onUnbound: () => {}, now: Date.now(),
        fetch: (url, init) => fetch(url, init).then((r) => ({ ok: r.ok, status: r.status, text: () => r.text() })),
      });
      peer.verdicts.push(verdict);
      let parsed = {}; try { parsed = JSON.parse(body); } catch {}
      const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const fp = JSON.stringify([parsed.team, parsed.caller_session, parsed.message, parsed.wait]);
      if (peer.claims.has(parsed.task_id)) {
        const replay = peer.claims.get(parsed.task_id) === fp;
        return reply(409, { error: replay ? 'duplicate task id within the idempotency window' : 'task id reused with a different payload', code: replay ? -32003 : -32002, task_id: parsed.task_id, replay });
      }
      peer.claims.set(parsed.task_id, fp);
      if (peer.alwaysFail || peer.failFirst > 0) {
        peer.failFirst--;
        return reply(200, { error: 'No live DSH session node accepts team ' + parsed.team, code: -32000, team: parsed.team, task_status: 'TASK_STATE_FAILED' });
      }
      if (peer.delayMs > 0) await sleep(peer.delayMs);
      peer.got.push(parsed);
      reply(200, { routed: true, delivered: true, task_status: 'TASK_STATE_DELIVERED', task_id: parsed.task_id, context_id: parsed.context_id });
    });
  });
  return new Promise((r) => peer.server.listen(0, '127.0.0.1', () => { peer.base = 'http://127.0.0.1:' + peer.server.address().port; r(peer); }));
}

async function start() {
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (c) => (logs += c)); child.stderr.on('data', (c) => (logs += c));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/health')).ok) return; } catch {} if (child.exitCode !== null) break; await sleep(150); }
  throw new Error('fixture boot failed ' + logs.slice(-800));
}
async function stop() { if (child?.exitCode === null) { const closed = once(child, 'close'); child.kill(); await closed; } }
async function call(path, body, method = 'POST', headers = {}) {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Admin-Token': 'wbe-test', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  let j; try { j = await r.json(); } catch { j = {}; }
  return { status: r.status, j };
}
async function waitFor(cond, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(100); } return false; }
const dbRead = () => new DatabaseSync(join(data, 'workbench-market.db'), { readOnly: true });

// 登录的员工 alpha 安排（同源、会话，不带管理口令）；持有管理层授予的人（admin 会话）放行
const ALPHA = { 'X-Admin-Token': '', 'Sec-Fetch-Site': 'same-origin', cookie: `session_id=${SESSIONS.alpha}` };
const MGMT = { 'X-Admin-Token': '', 'Sec-Fetch-Site': 'same-origin', cookie: `session_id=${SESSIONS.admin}` };
const CLI = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); let j; try { j = await r.json(); } catch { j = {}; } return { status: r.status, j }; };
let keyN = 0;
async function arrangeTask(values, { team = 'dsh/canvas/intake', review = true } = {}) {
  const key = 'wbe-smoke-key-' + String(++keyN).padStart(6, '0');
  const r = await call('/api/work-items', { title: values.title, intent: values.intent, deliverable: values.deliverable, due: values.due, team, review, idempotency_key: key }, 'POST', ALPHA);
  assert.equal(r.status, 201, JSON.stringify(r.j));
  return { id: r.j.task_id, event_id: r.j.event_id, item_id: r.j.item_id };
}
const release = (t) => call('/api/work-items/' + t.item_id + '/release', {}, 'POST', MGMT);
const eventOf = async (id) => (await call('/api/workbench-events/' + id, undefined, 'GET')).j;

const peers = [];
try {
  const ok = await makePeer(); const flaky = await makePeer(); const down = await makePeer();
  peers.push(ok, flaky, down);
  await start();
  for (const h of [ALPHA, MGMT]) await call('/api/auth/me', undefined, 'GET', h);
  { // 持有管理层授予的人：团队都没有负责人，过目由他代办（本机命令行起草、提交、批准）
    const g = await CLI('POST', '/api/grants', { principal: 'user:root-admin', role: 'management', scope: '*', reason: '合成：代办放行' });
    await CLI('POST', `/api/grants/${g.j?.grant?.id}/submit`, {});
    const ga = await CLI('POST', `/api/grants/${g.j?.grant?.id}/approve`, {});
    assert.ok(ga.status >= 200 && ga.status < 300, JSON.stringify(ga.j));
    // 一个人一分钟内要安排十来件：放宽限流（缺省每分钟 5 件）
    assert.equal((await call('/api/settings', { arrange_rate_per_minute: 1000, arrange_rate_per_day: 10000 }, 'PUT')).status, 200);
  }

  const bind = await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/intake', direction: 'notify', notify_url: ok.base });
  await check('W1 画布队名可作通知绑定的 agent_node', () => assert.equal(bind.status, 201, JSON.stringify(bind.j)));

  // W2：中心开关默认关 → held
  const values = { title: '采购对账', intent: '核对十月 PO', references: [], deliverable: '差异表', target: '', due: '2026-11-09' };
  const t1 = await arrangeTask(values);
  await check('W2a 安排返回 event_id', () => assert.match(String(t1.event_id), /^wbe-[0-9a-f]{16}$/));
  const e1 = await eventOf(t1.event_id);
  await check('W2b 事件 human / 派给选中的团队 / 投递 held', () => {
    assert.equal(e1.submitter_kind, 'human'); assert.equal(e1.submitter, 'user:alpha'); assert.equal(e1.routed, 'target');
    assert.match(String(e1.data_sha256), /^[0-9a-f]{64}$/);
    assert.equal(e1.deliveries.length, 1); assert.equal(e1.deliveries[0].status, 'held'); assert.equal(e1.deliveries[0].target_team, 'dsh/canvas/intake');
  });
  await sleep(600);
  await check('W2c held 时对端收 0', () => assert.equal(ok.got.length, 0));

  // W3：放行 → 投出
  const rel = await release(t1);
  await check('W3a 放行 200（管理层代办，没有负责人的团队）', () => { assert.equal(rel.status, 200, JSON.stringify(rel.j)); assert.equal(rel.j.acting_for, 'team-lead'); });
  await waitFor(() => ok.got.length >= 1);
  const env1 = JSON.parse(ok.got[0].message ?? '{}');
  await check('W3b 信封字段齐（契约 v1）', () => {
    assert.equal(ok.got[0].task_id, `${t1.event_id}.d${e1.deliveries[0].id}.a1`); assert.equal(ok.got[0].context_id, `wb:task-center:${t1.id}`);
    assert.equal(ok.got[0].team, 'dsh/canvas/intake'); assert.match(String(ok.got[0].caller_session), /^market\/[0-9a-f]{8}$/);
    assert.equal(ok.got[0].wait, false);
    assert.equal(env1.type, 'workbench-event'); assert.equal(env1.v, 1); assert.equal(env1.event_id, t1.event_id);
    assert.equal(env1.submitter_kind, 'human'); assert.equal(env1.dispatch, true); assert.equal(env1.data_sha256, e1.data_sha256);
    assert.equal(env1.task.title, '采购对账'); assert.equal(env1.task.due, '2026-11-09');
    assert.equal(env1.reply.url, `${base}/api/workbench-events/${t1.event_id}/decision`); assert.ok(env1.reply.token.length >= 32);
  });
  await check('W3c 来源签名过上游裁判（窗已关·绑定形式）', () => assert.deepEqual([ok.verdicts.at(-1).ok, ok.verdicts.at(-1).bound], [true, true]));
  await waitFor(async () => (await eventOf(t1.event_id)).deliveries[0].status === 'sent');
  {
    const db = dbRead();
    const row = db.prepare('SELECT status, message, reply_token_sha256 FROM workbench_event_deliveries WHERE event_id = ?').get(t1.event_id);
    db.close();
    await check('W3d sent 后明文信封清空、只留 token 哈希', () => { assert.equal(row.status, 'sent'); assert.equal(row.message, ''); assert.equal(row.reply_token_sha256.length, 64); });
  }
  await check('W3e 读面不出现 token', async () => assert.ok(!JSON.stringify(await eventOf(t1.event_id)).includes(env1.reply.token)));
  await check('W3f 再放一次 → 200 duplicate，不再放、不再记', async () => {
    const again = await release(t1);
    assert.equal(again.status, 200); assert.equal(again.j.duplicate, true);
    assert.equal((await eventOf(t1.event_id)).log.filter((l) => l.action === 'released').length, 1);
  });
  await check('W3g 旧的管理员放行入口已退役：404', async () => assert.equal((await call('/api/workbench-events/' + t1.event_id + '/release', {})).status, 404));

  // W4：决定端点（模拟业务面上的远程/浏览器请求：带 Sec-Fetch-Site、不带口令）
  const remote = { 'X-Admin-Token': '', 'Sec-Fetch-Site': 'cross-site' };
  const dpath = '/api/workbench-events/' + t1.event_id + '/decision';
  const bad = await call(dpath, { token: 'wrong', decision: 'accept', reason: 'x' }, 'POST', remote);
  await check('W4a 错 token → 404', () => assert.equal(bad.status, 404, JSON.stringify(bad.j)));
  await check('W4b 缺理由 / 非法决定 → 400', async () => {
    assert.equal((await call(dpath, { token: env1.reply.token, decision: 'accept' }, 'POST', remote)).status, 400);
    assert.equal((await call(dpath, { token: env1.reply.token, decision: 'merge', reason: 'x' }, 'POST', remote)).status, 400);
  });
  const ask = await call(dpath, { token: env1.reply.token, decision: 'ask', reason: '需要确认对账口径', by: 'dsh/6a6b6c6d' }, 'POST', remote);
  await check('W4c ask 200（远程面可达）', () => assert.equal(ask.status, 200, JSON.stringify(ask.j)));
  const acc = await call(dpath, { token: env1.reply.token, decision: 'accept', reason: '口径已确认', ref: 'https://github.com/NelsonLongxiang/dsh-open-a2a-net/issues/1', by: 'dsh/6a6b6c6d' }, 'POST', remote);
  await check('W4d ask 之后 accept 200', () => assert.equal(acc.status, 200, JSON.stringify(acc.j)));
  const again = await call(dpath, { token: env1.reply.token, decision: 'decline', reason: '改主意' }, 'POST', remote);
  await check('W4e 终态后再写 → 409', () => assert.equal(again.status, 409));
  const e1b = await eventOf(t1.event_id);
  await check('W4f 决定落在投递行、日志按序', () => {
    assert.equal(e1b.deliveries[0].decision, 'accept'); assert.equal(e1b.deliveries[0].decided_by, 'dsh/6a6b6c6d');
    assert.deepEqual(e1b.log.map((l) => l.action), ['recorded', 'held', 'released', 'sent', 'decision:ask', 'decision:accept']);
  });
  await check('W4g 列表需口令', async () => assert.equal((await call('/api/workbench-events', undefined, 'GET', { 'X-Admin-Token': '' })).status, 403));

  // W5：中心总开关、员工直派都开，不要先过目 → 自动
  assert.equal((await call('/api/task-center/policy', { agent_dispatch_enabled: true }, 'PUT')).status, 200);
  assert.equal((await call('/api/settings', { staff_direct_dispatch: 'on' }, 'PUT')).status, 200);
  const before = ok.got.length;
  const t2 = await arrangeTask({ ...values, title: '自动派发' }, { review: false });
  await waitFor(() => ok.got.length > before);
  const e2 = await eventOf(t2.event_id);
  await check('W5 自动投递（不经放行）', () => { assert.equal(ok.got.length, before + 1); assert.equal(e2.routed, 'target'); assert.notEqual(e2.deliveries[0].status, 'held'); assert.ok(!e2.log.some((l) => l.action === 'released')); });
  const t2b = await arrangeTask({ ...values, title: '要先过目' });
  await check('W5b 要先过目 → 仍 held', async () => assert.equal((await eventOf(t2b.event_id)).deliveries[0].status, 'held'));

  // W6：重试与 dead（worker 每 5s 一轮；退避倍率压到毫秒级）。每件只派给一个团队
  flaky.failFirst = 2; down.alwaysFail = true;
  await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/flaky', direction: 'notify', notify_url: flaky.base });
  await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/down', direction: 'notify', notify_url: down.base });
  const dual = await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/intake', direction: 'both', notify_url: ok.base }); // 同节点再来一行 both
  await check('W6-pre notify+both 双绑定可建，可派团队里按节点去重只出现一次', async () => {
    assert.equal(dual.status, 201);
    const teams = (await call('/api/work-items/teams', undefined, 'GET', ALPHA)).j;
    const list = Array.isArray(teams) ? teams : teams?.teams ?? [];
    assert.equal(list.filter((t) => (t.agent_node ?? t.team ?? t) === 'dsh/canvas/intake').length, 1, JSON.stringify(teams));
  });
  const tf = await arrangeTask({ ...values, title: '重试' }, { team: 'dsh/canvas/flaky', review: false });
  const td = await arrangeTask({ ...values, title: '判死' }, { team: 'dsh/canvas/down', review: false });
  const settledOf = async (t) => waitFor(async () => (await eventOf(t.event_id)).deliveries.every((d) => d.status === 'sent' || d.status === 'dead'), 40_000);
  const settled = (await settledOf(tf)) && (await settledOf(td));
  const ef = await eventOf(tf.event_id), ed = await eventOf(td.event_id);
  await check('W6a 每件一行投递、都落定', () => { assert.ok(settled, JSON.stringify([ef.deliveries, ed.deliveries])); assert.equal(ef.deliveries.length, 1); assert.equal(ed.deliveries.length, 1); });
  await check('W6b 登记后拒投两次 → 重试后对端真的收到（-32003 不算送达）', () => {
    assert.equal(ef.deliveries[0].status, 'sent'); assert.equal(ef.deliveries[0].attempts, 3);
    assert.equal(flaky.got.filter((g) => JSON.parse(g.message).event_id === tf.event_id).length, 1);
  });
  await check('W6c 一直拒 → 5 次后 dead（带最后错误）', () => { assert.equal(ed.deliveries[0].status, 'dead'); assert.equal(ed.deliveries[0].attempts, 5); assert.ok(ed.deliveries[0].last_error.length > 0); });
  await check('W6d 每次投递的 token 不同', () => {
    const tokens = [...ok.got, ...flaky.got].map((g) => JSON.parse(g.message).reply?.token).filter(Boolean);
    assert.ok(tokens.length >= 3); assert.equal(new Set(tokens).size, tokens.length);
  });

  // W10：撤回、未送达不能回写、token 过期
  {
    const tw = await arrangeTask({ ...values, title: '将撤回' }); // 先过目 → held
    const heldRows = (await eventOf(tw.event_id)).deliveries;
    const wd = await call('/api/task-center/tasks/' + tw.id + '/withdraw', {});
    await check('W10a 撤回 → 未发出的投递全部 cancelled', async () => {
      assert.equal(wd.status, 200, JSON.stringify(wd.j)); assert.equal(wd.j.cancelled_deliveries, heldRows.length); assert.equal(wd.j.in_flight_deliveries, 0);
      assert.ok((await eventOf(tw.event_id)).deliveries.every((d) => d.status === 'cancelled'));
    });
    await check('W10b 撤回后放行 → 409', async () => assert.equal((await release(tw)).status, 409));
    const th = await arrangeTask({ ...values, title: '未送达回写' });
    const db = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 }); db.exec('PRAGMA busy_timeout=5000');
    const heldMsg = db.prepare("SELECT message FROM workbench_event_deliveries WHERE event_id = ? LIMIT 1").get(th.event_id).message;
    const heldToken = JSON.parse(heldMsg).reply.token;
    const early = await call('/api/workbench-events/' + th.event_id + '/decision', { token: heldToken, decision: 'accept', reason: '抢答' }, 'POST', remote);
    await check('W10c held（未送达）的投递不能回写决定 → 409', () => assert.equal(early.status, 409));
    // 自动派出、还没决定的那件（W5）：把送达时刻挪到 8 天前
    const t2sent = ok.got.find((g) => JSON.parse(g.message).event_id === t2.event_id);
    const t2token = JSON.parse(t2sent.message).reply.token;
    db.prepare("UPDATE workbench_event_deliveries SET sent_at = datetime('now', '-8 days') WHERE event_id = ?").run(t2.event_id);
    db.close();
    const late = await call('/api/workbench-events/' + t2.event_id + '/decision', { token: t2token, decision: 'accept', reason: '晚了' }, 'POST', remote);
    await check('W10d 送达 7 天后 token 过期 → 410', () => assert.equal(late.status, 410, JSON.stringify(late.j)));
  }

  // W11：超过传输上限 → 一次即 dead
  {
    assert.ok([200, 201].includes((await ghPublish(base, gh, { slug: 'wbe-big', title: 'B', files: [{ path: 'index.html', content: '<h1>b</h1>' }] }, { 'X-Admin-Token': 'wbe-test' })).status));
    await call('/api/bindings', { target_type: 'app', target_slug: 'wbe-big', agent_node: 'dsh/6a6b6c6d', direction: 'notify', notify_url: ok.base });
    const big = await call('/api/apps/wbe-big/data', { data: { blob: 'x'.repeat(600_000) } }, 'POST', { 'X-Admin-Token': '' });
    assert.equal(big.status, 201);
    // 201 先于事件落库返回（推送不阻塞提交），等投递落到终态再读
    const readBig = () => { const db = dbRead(); const r = db.prepare("SELECT d.status, d.attempts, d.last_error FROM workbench_event_deliveries d JOIN workbench_events e ON e.event_id = d.event_id WHERE e.workbench = 'wbe-big'").get(); db.close(); return r; };
    await waitFor(() => ['sent', 'dead'].includes(readBig()?.status));
    const row = readBig();
    await check('W11 超限载荷一次即 dead', () => { assert.equal(row.status, 'dead'); assert.equal(row.attempts, 1); assert.match(row.last_error, /transport cap/); });
  }

  // W12：画布名规则与上游 canvas-store 一致
  {
    const zh = await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/采购组', direction: 'notify', notify_url: ok.base });
    const long = await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/' + 'a'.repeat(41), direction: 'notify', notify_url: ok.base });
    const digits = await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/12345', direction: 'notify', notify_url: ok.base });
    const spaced = await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/采购 组', direction: 'notify', notify_url: ok.base });
    await check('W12 中文 / 中间空格画布名 201，>40 字 400，纯数字 400', () => { assert.equal(zh.status, 201); assert.equal(spaced.status, 201); assert.equal(long.status, 400); assert.equal(digits.status, 400); });
  }

  // W13：发送途中撤回（对端 2.5s 才应答）
  {
    const slow = await makePeer(); peers.push(slow); slow.delayMs = 2500;
    const binds0 = (await call('/api/bindings?type=sop&slug=task-center', undefined, 'GET')).j;
    for (const b of Array.isArray(binds0) ? binds0 : []) if (!b.revoked_at) await call('/api/bindings/' + b.id, undefined, 'DELETE');
    await call('/api/bindings', { target_type: 'sop', target_slug: 'task-center', agent_node: 'dsh/canvas/slow', direction: 'notify', notify_url: slow.base });
    const ts = await arrangeTask({ ...values, title: '途中撤回' }, { team: 'dsh/canvas/slow', review: false });
    await sleep(600); // 已在发送、对端还没应答
    const wd = await call('/api/task-center/tasks/' + ts.id + '/withdraw', {});
    await waitFor(async () => (await eventOf(ts.event_id)).deliveries[0].status !== 'pending', 8000);
    const es = await eventOf(ts.event_id);
    await check('W13 途中撤回：如实报 in_flight=1，落定 sent + sent-after-withdraw', () => {
      assert.equal(wd.status, 200); assert.equal(wd.j.cancelled_deliveries, 0); assert.equal(wd.j.in_flight_deliveries, 1);
      assert.equal(es.deliveries[0].status, 'sent'); assert.equal(slow.got.length, 1);
      assert.ok(es.log.some((l) => l.action === 'sent-after-withdraw'), JSON.stringify(es.log.map((l) => l.action)));
      assert.ok(!es.log.some((l) => l.action === 'cancelled'));
    });
  }

  // W7：撤掉全部通知绑定 → 派不了（不建事件）；旧的发布入口已退役
  const binds = (await call('/api/bindings?type=sop&slug=task-center', undefined, 'GET')).j;
  for (const b of Array.isArray(binds) ? binds : []) if (!b.revoked_at) await call('/api/bindings/' + b.id, undefined, 'DELETE');
  {
    const n0e = (await call('/api/workbench-events?limit=200', undefined, 'GET')).j.length;
    const r = await call('/api/work-items', { title: '无人接', intent: 'i', deliverable: 'd', team: 'dsh/canvas/slow', idempotency_key: 'wbe-smoke-unrouted-0001' }, 'POST', ALPHA);
    const n1e = (await call('/api/workbench-events?limit=200', undefined, 'GET')).j.length;
    await check('W7a 没有绑定的团队派不了：400 team_not_assignable，不建事件', () => { assert.equal(r.status, 400, JSON.stringify(r.j)); assert.equal(r.j.error, 'team_not_assignable'); assert.equal(n1e, n0e); });
    const legacy = await call('/api/task-center/tasks', { intake_run_id: 1, published_by: 'x' });
    const legacyById = await call('/api/task-center/tasks/1/publish', {});
    await check('W7b 旧的录入发布、按编号发布已退役：404', () => { assert.equal(legacy.status, 404); assert.equal(legacyById.status, 404); });
  }

  // W8：自产台表单提交
  assert.ok([200, 201].includes((await ghPublish(base, gh, { slug: 'wbe-form', title: 'F', files: [{ path: 'index.html', content: '<h1>x</h1>' }] }, { 'X-Admin-Token': 'wbe-test' })).status));
  await call('/api/bindings', { target_type: 'app', target_slug: 'wbe-form', agent_node: 'dsh/6a6b6c6d', direction: 'notify', notify_url: ok.base });
  const n0 = ok.got.length;
  const sub = await call('/api/apps/wbe-form/data', { data: { po: 'PO-1' }, created_by: 'someone' }, 'POST', { 'X-Admin-Token': '' });
  await check('W8a 提交 201', () => assert.equal(sub.status, 201));
  await waitFor(() => ok.got.length > n0);
  const env8 = JSON.parse(ok.got.at(-1).message);
  await check('W8b unverified、dispatch:false、无 reply、旧字段保留', () => {
    assert.equal(env8.type, 'app-data-submitted'); assert.equal(env8.slug, 'wbe-form'); assert.equal(env8.id, sub.j.id); assert.deepEqual(env8.data, { po: 'PO-1' });
    assert.equal(env8.submitter_kind, 'unverified'); assert.equal(env8.dispatch, false); assert.equal(env8.reply, undefined);
    assert.equal(ok.got.at(-1).context_id, `wb:wbe-form:${sub.j.id}`); assert.ok(ok.got.at(-1).task_id.startsWith(env8.event_id + '.d'));
  });

  // W9：只增日志
  {
    const db = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 }); db.exec('PRAGMA busy_timeout=5000');
    let updateRefused = false, deleteRefused = false, eventDeleteRefused = false;
    try { db.exec("UPDATE workbench_event_log SET action = 'x'"); } catch { updateRefused = true; }
    try { db.exec('DELETE FROM workbench_event_log'); } catch { deleteRefused = true; }
    try { db.exec('DELETE FROM workbench_events'); } catch { eventDeleteRefused = true; }
    db.close();
    await check('W9 日志 UPDATE/DELETE 与事件 DELETE 被拒', () => { assert.ok(updateRefused); assert.ok(deleteRefused); assert.ok(eventDeleteRefused); });
  }

  // 终态判据（契约 §9）：每个 human 事件 = unrouted，或每个投递 ∈ {sent, dead, cancelled}；held 是等人确认，超过 72h 判不通过
  {
    const db = dbRead();
    const open = db.prepare("SELECT d.event_id, d.status FROM workbench_event_deliveries d JOIN workbench_events e ON e.event_id = d.event_id WHERE e.submitter_kind = 'human' AND (d.status = 'pending' OR (d.status = 'held' AND d.created_at < datetime('now', '-72 hours')))").all();
    const held = db.prepare("SELECT COUNT(*) AS n FROM workbench_event_deliveries d JOIN workbench_events e ON e.event_id = d.event_id WHERE e.submitter_kind = 'human' AND d.status = 'held'").get().n;
    const humans = db.prepare("SELECT COUNT(*) AS n FROM workbench_events WHERE submitter_kind = 'human'").get().n;
    db.close();
    await check(`终态：${humans} 个 human 事件无 pending、无超时 held（${held} 个 held 在 72h 内等确认）`, () => assert.deepEqual(open, []));
    // 阶段七 R3：每个真正发出去的任务号都记下了对端（名片 team 与根地址），回执只认这台宿主的签名
    const sentTasks = (() => { const ro = new DatabaseSync(join(data, 'workbench-market.db'), { readOnly: true }); try { return ro.prepare('SELECT task_id, peer_zone, peer_root FROM a2a_sent_tasks').all(); } finally { ro.close(); } })();
    await check(`R3 发出的 ${sentTasks.length} 个任务号都记下了对端 zone 与根地址`, () => {
      assert.ok(sentTasks.length > 0);
      for (const t of sentTasks) { assert.equal(t.peer_zone, 'peer'); assert.match(t.peer_root, /^http:\/\/127\.0\.0\.1:\d+$/); }
    });
    // 判据非空：把一条 held 的投递时刻（created_at，72h 由此起算）挪到 73h 前，判据必须抓到它
    const rw = new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 }); rw.exec('PRAGMA busy_timeout=5000');
    rw.prepare("UPDATE workbench_event_deliveries SET created_at = datetime('now', '-73 hours') WHERE id = (SELECT MIN(id) FROM workbench_event_deliveries WHERE status = 'held')").run();
    const caught = rw.prepare("SELECT COUNT(*) AS n FROM workbench_event_deliveries d JOIN workbench_events e ON e.event_id = d.event_id WHERE e.submitter_kind = 'human' AND (d.status = 'pending' OR (d.status = 'held' AND d.created_at < datetime('now', '-72 hours')))").get().n;
    rw.close();
    await check('终态判据非空：73h 前的 held 被判不通过', () => assert.equal(caught, 1));
  }
  // W14（阶段八 8b / #1087）：核两类不投影的来源及合法派发；本组无提交人票据，验票分支另有专测。
  {
    const db = dbRead();
    const evs = db.prepare('SELECT event_id, submitter_kind, dispatch, routed FROM workbench_events ORDER BY id').all();
    const byEvent = (sql, id) => db.prepare(sql).all(id);
    const expected = (e) => {
      if (Number(e.dispatch) === 0 || e.submitter_kind === 'unverified') return undefined;
      if (e.routed === 'unrouted') return 'draft';
      const ds = byEvent('SELECT status, decision FROM workbench_event_deliveries WHERE event_id = ?', e.event_id);
      const acts = byEvent('SELECT action FROM workbench_event_log WHERE event_id = ?', e.event_id).map((r) => r.action);
      if (ds.some((d) => d.decision === 'accept')) return 'accepted';
      if (ds.some((d) => d.decision === 'ask')) return 'blocked';
      const alive = ds.filter((d) => ['held', 'pending'].includes(d.status) || (d.status === 'sent' && d.decision === ''));
      if (ds.length && ds.every((d) => d.status === 'cancelled')) return acts.some((a) => a.startsWith('sent')) ? 'delivered' : 'cancelled';
      if (!alive.length && ds.some((d) => d.status === 'dead' || d.decision === 'decline')) return 'failed';
      if (ds.length && ds.every((d) => d.status === 'held' || d.status === 'cancelled')) return 'held';
      return 'delivered';
    };
    const wrong = [];
    for (const e of evs) {
      const item = db.prepare('SELECT state FROM work_items WHERE id = ?').get(`wi_${e.event_id}`);
      if (item?.state !== expected(e)) wrong.push(`${e.event_id}（${e.submitter_kind}/${e.routed}）：应为 ${expected(e)}，得到 ${item?.state ?? '没有事项'}`);
    }
    const dumpOf = (conn) => JSON.stringify(conn.prepare('SELECT id, state, eval, eval_reason, open_asks, created_by, source_ref FROM work_items ORDER BY id').all().map((i) => [i,
      conn.prepare('SELECT fact, fact_source, fact_id, from_state, to_state, actor, detail FROM work_item_log WHERE item_id = ? ORDER BY seq').all(i.id)]));
    const live = dumpOf(db);
    const copyDir = mkdtempSync(resolve('tmp', 'wbe-backfill-'));
    db.exec(`VACUUM INTO '${join(copyDir, 'workbench-market.db').replace(/'/g, "''")}'`);
    db.close();
    const rw = new DatabaseSync(join(copyDir, 'workbench-market.db'), { timeout: 5000 });
    rw.exec('DROP TABLE work_item_log; DROP TABLE work_items;');
    rw.close();
    const script = `const { root } = await import(${JSON.stringify(pathToFileURL(resolve('server/src/root-context.ts')).href)});
      const { WorkItemService } = await import(${JSON.stringify(pathToFileURL(resolve('server/src/services/work-item.ts')).href)});
      await root.plugin(WorkItemService); root.get('workItems').backfill(); root.get('workItems').backfill(); console.log('BACKFILLED');`;
    const out = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { env: { ...process.env, DATA_DIR: copyDir }, encoding: 'utf8' });
    const back = new DatabaseSync(join(copyDir, 'workbench-market.db'), { readOnly: true });
    const backfilled = out.stdout.includes('BACKFILLED') ? dumpOf(back) : `回填没跑完：${out.stderr.slice(-500)}`;
    back.close();
    await check('W14a ' + evs.length + ' 个事件：通知/未验证不建事项，合法派发状态一致', () => {
      assert.ok(evs.some((e) => Number(e.dispatch) === 0 && e.submitter_kind === 'unverified'), '存在只通知且未验证的来源正例');
      assert.ok(evs.some((e) => Number(e.dispatch) === 1 && e.submitter_kind === 'human'), '存在合法已验证派发对照');
      assert.deepEqual(wrong, []);
    });
    await check('W14b 监听器没出过错（服务日志里没有「没推进到事项」）', () => assert.ok(!logs.includes('没推进到事项'), logs.slice(-800)));
    await check('W14c 只跑回填（两遍）建出来的事项和事项日志，和实时建的逐行相同', () => assert.equal(backfilled, live));
  }
  console.log(`workbench-events-smoke: ${pass} PASS`);
} catch (e) {
  console.error('FAIL', e?.stack ?? e);
  console.error(logs.slice(-1500));
  process.exitCode = 1;
} finally {
  await stop();
  for (const p of peers) p.server.close();
  await gh.close();
}
