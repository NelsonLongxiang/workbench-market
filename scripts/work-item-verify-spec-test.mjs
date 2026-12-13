#!/usr/bin/env node
/**
 * #941 分片 2c-1（设计 docs/task-goal-verify-design.md §七.3）：判据候选的来源由服务端核，两个写入口只认按会话认出的人。
 *
 * 攻击组（每条回退修法都要红）：事项没冻结材料就挂；目标摘要不是本事项那份；只带管理口令（两种通道）挂或确认；
 * 不是团队负责人挂；请求体自带材料号、作者归属、判据摘要；spec 编号写成命令行参数；别的材料的判据、版本已被替换、
 * 作者未登记的判据进不了「已核」；未核就确认；确认不带 spec_digest；同一个人换通道自审；名单外、停用的人确认。
 * 对照：负责人挂 → 服务端核过 → 属主确认，一路走通，事项状态不变。
 *
 * #941 分片 2c-2（统筹按 10:56 帖放行）：确认即采用——候选转 active、原来的 active 转 superseded；重复确认幂等；
 * 确认人被停用或移出名单后，已有确认保留但不再采用，要重新挂、重新确认；2c-1 时代「已确认、仍待确认」的记录，再确认时补上采用。
 *
 * 隔离实例（假登录提供方、NODE_ENV=test）、合成名册与团队、只认约定参数的假 ygl 命令行。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { seedDepartmentAsOwnerDid } from './lib/legacy-dept-seed.mjs';

const arg = process.argv.indexOf('--root');
const root = resolve(arg >= 0 ? process.argv[arg + 1] : join(dirname(fileURLToPath(import.meta.url)), '..'));
const tmpRoot = resolve(root, 'tmp');
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, 'work-item-verify-spec-'));
const data = join(tmp, 'data'), serverYgl = join(tmp, 'server-ygl'), verifyYgl = join(tmp, 'verify-ygl'), ext = join(tmp, 'ext');
for (const d of [data, serverYgl, verifyYgl, ext]) mkdirSync(d);
for (const d of [serverYgl, verifyYgl]) writeFileSync(join(d, 'ygl-trees.db'), 'synthetic CLI marker');
const DB = join(data, 'workbench-market.db');

// 假命令行：submit 回正文摘要；trace、export 读测试写进工作区的 specs.json；每次调用记下参数和工作区
const callsFile = join(tmp, 'calls.jsonl'), specsFile = join(verifyYgl, 'specs.json'), cli = join(tmp, 'fake-cli.cjs');
writeFileSync(cli, `
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const a=process.argv.slice(2),home=process.env.YGL_HOME;
fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({a,home,allow:process.env.YGL_VERIFY_ALLOW_CMD,token:process.env.ADMIN_TOKEN??null})+'\\n');
const out=(v,rc=0)=>{process.stdout.write(JSON.stringify(v));process.exitCode=rc;};
if(a[0]!=='verify')process.exit(2);
if(a[1]==='submit'){const raw=fs.readFileSync(0,'utf8'),d=createHash('sha256').update(raw).digest('hex');out({material_id:'mat_'+d.slice(0,12),text_sha256:d});}
else{
  const f=path.join(home,'specs.json'),all=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):{},s=all[a[2]];
  if(!s)out({error:'not found'},1);
  else if(a[1]==='trace')out(s.trace);
  else if(a[1]==='export'){fs.writeFileSync(a[a.indexOf('--out')+1],JSON.stringify(s.spec));out({spec_id:a[2],version:s.spec.spec_version});}
  else process.exit(2);
}
`);
chmodSync(cli, 0o755);

const HOST = 'a1b2c3d4', PEER = 'http://peer.synthetic.invalid', TEAM = 'zone1/canvas/Team A';
const env = {
  PATH: process.env.PATH, DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', REDIS_URL: '',
  ADMIN_TOKEN: 'verify-spec-synthetic-admin', WM_CONTROL_PORT: '0', WM_EXTENSIONS_DIR: ext,
  IDENTITY_FAKE_ADMIN_GRANT: 'admin', IDENTITY_SEAM_ROOT: root, WM_KNOWLEDGE_SYNC_MINUTES: '0',
  MARKET_PUBLIC_URL: 'http://market.synthetic.invalid', YGL_HOME: serverYgl, WM_YGL_CLI: cli,
  WM_WORK_ITEM_VERIFY_MATERIAL: 'on', WM_WORK_ITEM_VERIFY_HOME: verifyYgl,
};

let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 300)}`); };
const until = async (fn, message, ms = 15000) => {
  const end = Date.now() + ms;
  do { const r = await fn(); if (r) return r; await delay(100); } while (Date.now() < end);
  return null;
};

let child, base, log = '';
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  child.kill('SIGTERM');
  try { await ended; } finally { clearTimeout(timer); }
}
async function boot(over = {}) {
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  log = '';
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/identity-fake-preload.mjs')).href, 'src/index.ts'], {
    cwd: join(root, 'server'), env: { ...env, PORT: String(port), ...over }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { log += c; });
  const up = await until(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('实例退出：' + log.slice(-800));
    try { return (await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).ok; } catch { return false; }
  }, 'health', 20000);
  if (!up) throw Error('实例没起来：' + log.slice(-800));
}
async function call(method, path, headers, body) {
  const r = await fetch(base + path, { method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const q = (sql, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(sql).all(...a).map((r) => ({ ...r })); } finally { d.close(); } };

const SAME = { 'sec-fetch-site': 'same-origin' };
const TOKEN = { 'x-admin-token': env.ADMIN_TOKEN };
const cookie = (s) => ({ cookie: 'session_id=' + s });
// 浏览器里登录的人（远程写总门要口令，所以带上；认人只看会话）
const browser = (s) => ({ ...SAME, ...TOKEN, ...cookie(s) });
// 同一个人从本机回环直接调（不带浏览器标记、不带口令）
const loopback = (s) => cookie(s);
const alpha = SESSIONS.alpha, beta = SESSIONS.beta, admin = SESSIONS.admin;

const canonical = (v) => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
const sha = (s) => createHash('sha256').update(s).digest('hex');

const specs = {};
function makeSpec(id, materialId, { version = 1, exportVersion = version, source = 'flag', threshold = 1, traceExtra = {} } = {}) {
  specs[id] = {
    trace: { material_id: materialId, spec_id: id, spec_version: version, authors: { candidates: { id: source === 'default' ? 'cli' : 'seat-a', source }, reviews: { id: source === 'default' ? 'cli' : 'seat-b', source } }, units: [{ id: 'V1', title: '合成判据', checker: 'count' }], ...traceExtra },
    spec: { spec_id: id, spec_version: exportVersion, vu: [{ id: 'V1', checker: { type: 'count', op: '>=', value: threshold } }] },
  };
  writeFileSync(specsFile, JSON.stringify(specs));
}
const SPEC_ID = (n) => 'spec_' + String(n).padStart(12, '0');

try {
  await boot();
  // ---------- 合成团队：beta 是团队 A 的负责人；root-admin 和 beta 持属主授予 ----------
  for (const s of [alpha, beta, admin]) await call('GET', '/api/auth/me', { ...SAME, ...cookie(s) });
  {
    const d = new DatabaseSync(DB), now = Date.now(), iso = new Date(now).toISOString();
    d.prepare('INSERT INTO a2a_roster_nodes (host, peer_root, peer_zone, reported_at, received_at, key_fingerprint) VALUES (?1, ?2, ?3, ?4, ?5, char(115, 104, 97, 50, 53, 54, 58) || substr(?1 || hex(zeroblob(32)), 1, 64))').run(HOST, PEER, 'zone1', iso, iso);
    d.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES (?, ?, 'zone1', '', 'active', ?, 'seed', '0', '0') ON CONFLICT(root_url) DO UPDATE SET status = 'active', key_fingerprint = CASE WHEN a2a_peers.key_fingerprint = '' THEN excluded.key_fingerprint ELSE a2a_peers.key_fingerprint END").run(`peer-${HOST}`, PEER, `sha256:${HOST.padEnd(64, '0')}`);
    d.prepare('INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES ((SELECT peer_root FROM a2a_roster_nodes WHERE host = ?1 ORDER BY rowid LIMIT 1), (SELECT key_fingerprint FROM a2a_roster_nodes WHERE host = ?1 ORDER BY rowid LIMIT 1), ?1, ?2, ?3, ?4, ?5, ?6, 1, 0, ?7, ?8)').run(HOST, TEAM, 'zone1/0000000a', 'seat-0000000a', '合成总工', 'router', now, now);
    d.close();
  }
  const dept = seedDepartmentAsOwnerDid(DB, 'sales', '合成部门', 'user:beta');
  const claim = await call('POST', '/api/teams/claim', {}, { host: HOST, team: TEAM, department: 'sales' });
  assert.ok(dept.status < 300 && claim.status < 300, '团队搭不起来 ' + JSON.stringify({ dept, claim }));
  for (const principal of ['user:root-admin', 'user:beta']) {
    const g = await call('POST', '/api/grants', {}, { principal, role: 'owner', scope: '*', reason: '合成属主' });
    await call('POST', `/api/grants/${g.body?.grant?.id}/submit`, {}, {});
    const a = await call('POST', `/api/grants/${g.body?.grant?.id}/approve`, {}, {});
    assert.equal(a.status, 200, '合成属主授予失败 ' + JSON.stringify(a.body));
  }
  // #941 收口①：挂判据按台授予。给事项绑一张合成台，并让负责人 beta 在这张台上有写授予（范围 bench:<台标识>）
  const benchSlug = 'verify-spec-bench';
  {
    // 台面拒管理口令：用有属主授予的 beta 登录建台（beta 在上面刚拿到 owner）
    // 台面只认登录的人：不带管理口令（带了口令会被当成管理口令先拒）
    const made = await call('POST', '/api/bench-views', { ...SAME, ...cookie(beta) }, { slug: benchSlug, title: '合成验收台', department: 'sales' });
    assert.ok(made.status === 201, '建台失败 ' + JSON.stringify(made.body));
    const g = await call('POST', '/api/grants', {}, { principal: 'user:beta', role: 'dept-member', scope: 'bench:' + benchSlug, reason: '合成：941 按台授予' });
    assert.ok(g.body?.grant?.id, '按台授予建不起来 ' + JSON.stringify(g.body));
    await call('POST', `/api/grants/${g.body.grant.id}/submit`, {}, {});
    const ap = await call('POST', `/api/grants/${g.body.grant.id}/approve`, {}, {});
    assert.equal(ap.status, 200, '按台授予批不下来 ' + JSON.stringify(ap.body));
  }
  const seeded = await call('POST', '/api/bindings', { ...SAME, 'x-admin-token': env.ADMIN_TOKEN, cookie: 'session_id=' + admin }, { target_type: 'sop', target_slug: 'task-center', agent_node: TEAM, direction: 'notify', mode: 'read', notify_url: PEER });
  assert.equal(seeded.status, 201, '派单绑定建不起来 ' + JSON.stringify(seeded.body));

  const arrange = async (key) => {
    const r = await call('POST', '/api/work-items', { ...SAME, ...cookie(alpha) }, { title: '合成事项 ' + key, intent: '合成目标 ' + key, deliverable: '合成交付', team: TEAM, idempotency_key: 'verify-spec-' + key });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // #941 收口①：事项没有可核验来源台（task-center 事件），建好后由负责人 beta 显式绑到合成台（beta 在台上有写授予）
    const b = await call('POST', `/api/work-items/${r.body.item_id}/verify/bench`, { ...SAME, ...TOKEN, ...cookie(beta) }, { bench: benchSlug });
    assert.ok(b.status === 201, '绑验收台失败 ' + JSON.stringify([b.status, b.body]));
    return r.body.item_id;
  };
  const goalOf = async (id) => (await call('GET', `/api/work-items/${id}/verify`, { ...SAME, ...cookie(beta) })).body.goal;
  const frozen = async (id) => until(async () => { const g = await goalOf(id); return g?.status === 'frozen' ? g : null; }, 'frozen');

  const id = await arrange('main');
  const goal = await frozen(id);
  assert.ok(goal, '材料没有冻结 ' + log.slice(-600));
  const path = (i = id) => `/api/work-items/${i}/verify/spec`;
  const cpath = (bid, i = id) => `${path(i)}/${bid}/confirm`;
  const body = (spec, extra = {}) => ({ spec_id: spec, spec_version: 1, goal_payload_sha256: goal.payload_sha256, ...extra });
  const count = () => q('SELECT COUNT(*) AS n FROM work_item_verify_spec_bindings')[0].n;
  const view = async (i = id) => (await call('GET', `/api/work-items/${i}/verify`, { ...SAME, ...cookie(beta) })).body;
  const settled = async (bid) => until(() => { const r = q('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?', bid)[0]; return r && r.status !== 'checking' ? r : null; }, 'settled');
  const stateOf = () => q('SELECT state FROM work_items WHERE id = ?', id)[0].state;
  const statusOf = (bindingId) => q('SELECT status FROM work_item_verify_spec_bindings WHERE id = ?', bindingId)[0].status;
  const activeCount = (i = id) => q("SELECT COUNT(*) AS n FROM work_item_verify_spec_bindings WHERE item_id = ? AND status = 'active'", i)[0].n;
  const state0 = stateOf(), facts0 = q('SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ?', id)[0].n;
  makeSpec(SPEC_ID(1), goal.material_id);

  console.log('一、谁能挂、挂什么');
  let before = count();
  const tokenBrowser = await call('POST', path(), { ...SAME, ...TOKEN }, body(SPEC_ID(1)));
  const tokenLoop = await call('POST', path(), TOKEN, body(SPEC_ID(1)));
  const cliOnly = await call('POST', path(), {}, body(SPEC_ID(1)));
  check([tokenBrowser, tokenLoop].every((r) => r.status === 403 && r.body.error === 'work_item_verify_identity_required') && cliOnly.status === 401 && count() === before,
    '只带管理口令（浏览器、本机回环两种通道）或本机命令行：认不出是谁，挂不了', [tokenBrowser.status, tokenLoop.status, cliOnly.status, tokenBrowser.body.error]);
  const creator = await call('POST', path(), browser(alpha), body(SPEC_ID(1)));
  const mgmt = await call('POST', path(), browser(admin), body(SPEC_ID(1)));
  check(creator.status === 403 && mgmt.status === 403 && count() === before, '建立人、管理层（不是这支团队的负责人）挂不了', [creator.status, mgmt.status]);
  const cross = await call('POST', path(), { ...browser(beta), 'sec-fetch-site': 'cross-site' }, body(SPEC_ID(1)));
  check(cross.status === 403 && count() === before, '跨站来的拒', cross.status);
  const flag = await call('POST', path(), browser(beta), body('--help'));
  check(flag.status === 400 && flag.body.error === 'spec_id_invalid' && count() === before, 'spec 编号写成命令行参数的拒', flag);
  const wrongGoal = await call('POST', path(), browser(beta), body(SPEC_ID(1), { goal_payload_sha256: 'f'.repeat(64) }));
  check(wrongGoal.status === 409 && wrongGoal.body.error === 'goal_digest_mismatch' && count() === before, '目标摘要不是本事项冻结的那份：拒', wrongGoal);
  await stop();
  await boot({ WM_WORK_ITEM_VERIFY_MATERIAL: 'off' });
  const bare = await arrange('not-frozen');
  const unfrozen = await call('POST', path(bare), browser(beta), body(SPEC_ID(1), { goal_payload_sha256: 'f'.repeat(64) }));
  check(unfrozen.status === 409 && unfrozen.body.error === 'goal_not_frozen' && count() === before, '事项还没冻结材料：挂不了', unfrozen);
  await stop();
  await boot();

  console.log('二、来源由服务端核');
  const bound = await call('POST', path(), browser(beta), body(SPEC_ID(1), {
    material_id: 'mat_000000000000', namespace_ref: 'caller', spec_digest: 'd'.repeat(64), author_principal: 'user:someone', author_team: 'caller-team', goal_text_sha256: 'e'.repeat(64), provenance_verified: true,
  }));
  check(bound.status === 202 && bound.body.binding?.status === 'checking' && bound.body.binding?.provenance_verified === false, '负责人挂：202，先是 checking', bound);
  const ok = bound.body.binding ? await settled(bound.body.binding.id) : null;
  check(ok?.status === 'pending_confirm' && ok.provenance_verified === 1, '服务端核过：待确认且来源已核', ok);
  check(ok?.material_id === goal.material_id && ok?.spec_digest === sha(canonical(specs[SPEC_ID(1)].spec)) && ok?.author_principal === 'user:beta' && ok?.submitted_by === 'user:beta'
    && ok?.namespace_ref === 'work-item-verify' && ok?.author_team === TEAM && ok?.goal_text_sha256 === '',
    '材料号、判据摘要、作者归属、命名空间都由服务端取，请求体里的同名字段不生效', ok);
  const calls = readFileSync(callsFile, 'utf8').trim().split('\n').map(JSON.parse);
  check(calls.length > 0 && calls.every((c) => c.home === verifyYgl && c.allow === '' && c.token === null),
    '命令行只在验收专用工作区里跑，不带命令型检查开关和管理口令', calls.slice(-2));

  const reject = async (n, opts, materialId, status, reason, label) => {
    makeSpec(SPEC_ID(n), materialId ?? goal.material_id, opts);
    const r = await call('POST', path(), browser(beta), body(SPEC_ID(n)));
    const row = r.body.binding ? await settled(r.body.binding.id) : null;
    check(row?.status === status && row.provenance_verified === 0 && row.check_reason === reason, label, row ?? r);
    return row;
  };
  await reject(2, {}, 'mat_999999999999', 'rejected', 'material_mismatch', '别的材料构造的判据：拒收');
  await reject(3, { exportVersion: 2 }, undefined, 'rejected', 'version_superseded', '所挂版本已经不是最新冻结版：拒收');
  const noAuthor = await reject(4, { source: 'default' }, undefined, 'unverified', 'author_unregistered', '构造时没登记作者：停在 unverified');
  const missing = await call('POST', path(), browser(beta), body(SPEC_ID(404)));
  const miss = missing.body.binding ? await until(() => { const r = q('SELECT * FROM work_item_verify_spec_bindings WHERE id = ?', missing.body.binding.id)[0]; return r.check_attempts > 0 ? r : null; }, 'attempt') : null;
  check(miss?.status === 'checking' && miss.provenance_verified === 0 && miss.check_reason === 'trace_failed', '查不到的判据：记一次失败、待重试，不算已核', miss ?? missing);

  console.log('二之二、构造里没进判据的条款随读视图给确认人');
  {
    // 用主事项挂（建事项有每分钟限量，不另建）；后面「三、确认」会再挂一个更新的修订
    const bindWith = async (n, traceExtra) => {
      makeSpec(SPEC_ID(n), goal.material_id, { traceExtra });
      const r = await call('POST', path(), browser(beta), body(SPEC_ID(n)));
      const row = r.body.binding ? await settled(r.body.binding.id) : null;
      const v = await view();
      return { row, seen: v.latest_binding?.id === row?.id ? v.latest_binding.unjudged : 'not-latest', machine: v.machine_state };
    };
    const none = await bindWith(11, {});
    check(none.row?.status === 'pending_confirm' && none.row.unjudged_json === '' && none.seen === null, 'trace 没给清单：记成没记到（null），不当作没有', none);
    const empty = await bindWith(12, { rejected: [], coverage_exempt: [] });
    check(empty.row?.status === 'pending_confirm' && empty.seen?.total === 0 && empty.seen.items.length === 0, '清单是空的：记 0 条，和没记到分得开', empty);
    const dropped = { source_clause: 'C2 交付说明要读得懂', stage: 'P2', reason: 'agent checkers are out of scope (internal wording)' };
    const some = await bindWith(13, {
      units: [{ id: 'V1', title: '合成判据', checker: 'count', source_clause: 'C1 至少一行' }],
      rejected: [{ source_clause: 'C1 至少一行', stage: 'P3', reason: 'review said no' }, dropped, dropped],
      coverage_exempt: [{ id: 'C3', clause_text: 'C3 包装要结实', reason: '到货人工看', clause_id: 'C3' }],
    });
    check(some.machine === 'pending_confirm' && some.seen?.total === 3 && JSON.stringify(some.seen.items) === JSON.stringify([
      { clause: 'C3 包装要结实', kind: 'exempt', stage: '', note: '到货人工看', also_judged: false },
      { clause: 'C2 交付说明要读得懂', kind: 'rejected', stage: 'P2', note: '', also_judged: false },
      { clause: 'C1 至少一行', kind: 'rejected', stage: 'P3', note: '', also_judged: true },
    ]), '待确认：豁免的、被剔的都带上；重复的算一条；另有判据在判的标出来并排后面；引擎的原因原文不带', some);
    const many = await bindWith(14, {
      units: [{ id: 'V1', source_clause: 'D0' }],
      rejected: [{ source_clause: 'D0', stage: 'P3' }, ...Array.from({ length: 59 }, (_, i) => ({ source_clause: `D${i + 1} ` + '长'.repeat(600), stage: 'P2' })), 'garbled'],
    });
    check(many.seen?.total === 61 && many.seen.items.length === 50 && many.seen.items.every((x) => !x.also_judged) && many.seen.items[0].clause.length === 501
      && many.row.unjudged_json.length < 40_000, '条数和长度有上限，总数照实；截掉的先是另有判据在判的', { total: many.seen?.total, n: many.seen?.items.length, bytes: many.row?.unjudged_json.length });
    const odd = await bindWith(15, { rejected: ['garbled', { source_clause: 'E1', stage: 'P9' }] });
    check(odd.seen?.total === 2 && odd.seen.items.some((x) => x.clause === '' && x.stage === '') && odd.seen.items.some((x) => x.clause === 'E1' && x.stage === ''), '认不出的条目照样计数，不悄悄丢', odd);
  }

  console.log('三、确认');
  const latest = await call('POST', path(), browser(beta), body(SPEC_ID(1), { idempotency_key: 'final' }));
  const row = await settled(latest.body.binding.id);
  const bid = row.id;
  const confirm = (headers, extra = {}, target = bid, revision = row.revision) => call('POST', cpath(target), headers, { revision, goal_payload_sha256: goal.payload_sha256, spec_digest: row.spec_digest, ...extra });
  const confirmations = () => q('SELECT COUNT(*) AS n FROM work_item_verify_spec_confirmations')[0].n;
  before = confirmations();
  const t1 = await confirm(TOKEN), t2 = await confirm({ ...SAME, ...TOKEN }), t3 = await confirm({});
  check([t1, t2].every((r) => r.status === 403 && r.body.error === 'work_item_verify_identity_required') && t3.status === 401 && confirmations() === before,
    '挂完换通道、只拿同一个管理口令去确认（本机回环、浏览器、命令行）：认不出是谁，拒', [t1.status, t2.status, t3.status, t1.body.error]);
  const s1 = await confirm(browser(beta)), s2 = await confirm(loopback(beta));
  check([s1, s2].every((r) => r.status === 400 && r.body.error === 'self_confirm_denied') && confirmations() === before,
    '挂的人换通道确认自己的（浏览器带口令、本机回环只带会话）：认成同一个人，自审拒', [s1.body, s2.body]);
  const outsider = await confirm(browser(alpha)), plainAdmin = await confirm(browser(SESSIONS.noAdminFlag));
  check(outsider.status === 403 && outsider.body.error === 'work_item_verify_not_confirmer' && plainAdmin.status === 404 && confirmations() === before,
    '不在确认人里的（建立人）403；看不到事项的 404', [outsider.body, plainAdmin.status]);
  const noDigest = await call('POST', cpath(bid), browser(admin), { revision: row.revision, goal_payload_sha256: goal.payload_sha256 });
  check(noDigest.status === 400 && noDigest.body.error === 'spec_digest_required' && confirmations() === before, '不带 spec_digest 确认：拒', noDigest);
  const badDigest = await confirm(browser(admin), { spec_digest: 'a'.repeat(64) });
  check(badDigest.status === 400 && badDigest.body.error === 'spec_digest_mismatch' && confirmations() === before, 'spec_digest 对不上：拒', badDigest);
  const unverified = noAuthor ? await call('POST', cpath(noAuthor.id), browser(admin), { revision: noAuthor.revision, goal_payload_sha256: goal.payload_sha256, spec_digest: 'a'.repeat(64) }) : null;
  check(unverified?.status === 409 && unverified.body.error === 'binding_not_verified' && confirmations() === before, '来源没核过的候选：确认不了', unverified);
  const older = await confirm(browser(admin), { spec_digest: ok.spec_digest }, ok.id, ok.revision);
  check(older.status === 409 && older.body.error === 'binding_superseded' && confirmations() === before, '已经有更新的修订：旧候选确认不了', older);
  {
    const d = new DatabaseSync(DB); d.prepare("UPDATE principals SET status = 'disabled' WHERE id = 'user:root-admin'").run(); d.close();
    const off = await confirm(browser(admin));
    check((off.status === 403 || off.status === 404) && confirmations() === before, '停用的属主确认不了', off);
    const e = new DatabaseSync(DB); e.prepare("UPDATE principals SET status = 'active' WHERE id = 'user:root-admin'").run(); e.close();
  }
  const actionsOf = async (s) => (await call('GET', `/api/work-items/${id}/verify`, { ...SAME, ...cookie(s) })).body.actions;
  const acts = { lead: await actionsOf(beta), owner: await actionsOf(admin), creator: await actionsOf(alpha) };
  check(acts.lead?.submit_spec === true && acts.lead.confirm_spec === false && acts.owner?.submit_spec === false && acts.owner.confirm_spec === true && acts.creator?.submit_spec === false && acts.creator.confirm_spec === false,
    '读面的 actions 和写入口同一个判法', acts);

  console.log('四、对照：正常授权路径走得通');
  const done = await confirm(browser(admin));
  check(done.status === 202 && done.body.confirmation?.confirmed_by === 'user:root-admin' && done.body.confirmation.auth_basis === 'owner' && done.body.binding.provenance_verified === true
    && done.body.binding.status === 'active',
    '属主确认：落账，记确认人和依据，候选转 active', done);
  const updated0 = q('SELECT updated_at FROM work_item_verify_spec_bindings WHERE id = ?', bid)[0].updated_at;
  const again = await confirm(browser(admin));
  check(again.status === 202 && again.body.confirmation?.confirmed_by === 'user:root-admin' && confirmations() === before + 1 && statusOf(bid) === 'active' && activeCount() === 1
    && q('SELECT updated_at FROM work_item_verify_spec_bindings WHERE id = ?', bid)[0].updated_at === updated0,
    '重复确认：返回原记录，不再多记，也不二次改状态', [again.status, statusOf(bid), activeCount()]);
  const v = await view();
  check(v.machine_state === 'active' && v.active_binding?.id === bid && v.active_binding.revision === row.revision && v.active_binding.status === 'active'
    && v.active_binding.confirmation.confirmed_by === 'user:root-admin', '确认即采用：读面的 active_binding 是刚确认的那一修订', v);
  check(stateOf() === state0 && q('SELECT COUNT(*) AS n FROM work_item_log WHERE item_id = ?', id)[0].n === facts0, '事项状态和事实不变', [state0, stateOf()]);

  const nextBound = await call('POST', path(), browser(beta), body(SPEC_ID(1), { idempotency_key: 'next' }));
  const nrow = await settled(nextBound.body.binding.id);
  const vNext = await view();
  check(nrow.status === 'pending_confirm' && vNext.machine_state === 'active' && vNext.active_binding?.id === bid && vNext.latest_binding.id === nrow.id && activeCount() === 1,
    '再挂一份新候选：新候选待确认，原来采用的那份仍有效', [nrow.status, vNext.machine_state]);
  const confirmNew = await call('POST', cpath(nrow.id), browser(admin), { revision: nrow.revision, goal_payload_sha256: goal.payload_sha256, spec_digest: nrow.spec_digest });
  const vNew = await view();
  check(confirmNew.status === 202 && statusOf(bid) === 'superseded' && statusOf(nrow.id) === 'active' && activeCount() === 1 && vNew.active_binding?.id === nrow.id,
    '确认新候选：原来的转 superseded，唯一的 active 是新的', [confirmNew.status, statusOf(bid), statusOf(nrow.id), activeCount()]);
  const oldAgain = await confirm(browser(admin));
  check(oldAgain.status === 409 && ['binding_not_pending', 'binding_superseded'].includes(oldAgain.body.error) && activeCount() === 1, '被取代的旧修订再确认：拒，不会把它再变回 active', oldAgain);
  await stop();

  console.log('五、旧记录作废；确认人名单；工作区');
  {
    const d = new DatabaseSync(DB), at = '2026-12-07T00:00:00.000Z', old = 'wivb_' + 'a'.repeat(18);
    d.prepare("INSERT INTO work_item_verify_spec_bindings (id, item_id, revision, status, provenance_verified, goal_payload_sha256, spec_id, spec_version, spec_digest, submitted_by, created_at, updated_at) VALUES (?, ?, 90, 'pending_confirm', 0, ?, ?, 1, '', 'admin', ?, ?)").run(old, id, goal.payload_sha256, SPEC_ID(1), at, at);
    d.prepare("INSERT INTO work_item_verify_spec_confirmations (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, confirmed_at) VALUES (?, ?, 90, ?, '', 'cli', ?)").run(old, id, goal.payload_sha256, at);
    d.close();
    await boot({ WM_WORK_ITEM_VERIFY_CONFIRMERS: 'user:alpha' });
    const o = q('SELECT status, provenance_verified, check_reason FROM work_item_verify_spec_bindings WHERE id = ?', old)[0];
    const c = q('SELECT revoked_at, revoked_reason FROM work_item_verify_spec_confirmations WHERE binding_id = ?', old)[0];
    const kept = q('SELECT status FROM work_item_verify_spec_bindings WHERE id = ?', nrow.id)[0];
    check(o.status === 'superseded' && o.provenance_verified === 0 && o.check_reason === 'pre_provenance_check' && c.revoked_at !== '' && c.revoked_reason === 'pre_provenance_check' && kept.status === 'active',
      '本片之前落下的候选和确认一律作废；本片的记录（含已采用的）不受影响', { o, c, kept });
    // 名单改成只有 alpha：确认 nrow 的属主不在名单里了——已有确认保留，但不再采用
    const cnt = confirmations();
    const vOff = await view();
    const keptConfirmation = q('SELECT confirmed_by, revoked_at FROM work_item_verify_spec_confirmations WHERE binding_id = ?', nrow.id)[0];
    check(vOff.active_binding === null && vOff.machine_state === 'unverified' && keptConfirmation.confirmed_by === 'user:root-admin' && keptConfirmation.revoked_at === '' && statusOf(nrow.id) === 'active',
      '确认人名单撤销了原确认人：已有确认不再采用（读面不当作有效判据），确认记录保留', { vOff: vOff.machine_state, keptConfirmation });
    const stale = await call('POST', cpath(nrow.id), browser(alpha), { revision: nrow.revision, goal_payload_sha256: goal.payload_sha256, spec_digest: nrow.spec_digest });
    check(stale.status === 409 && stale.body.error === 'confirmation_not_current' && confirmations() === cnt && activeCount() === 1,
      '重复确认不能把已不作数的确认当成现在的', stale);
    const reBound = await call('POST', path(), browser(beta), body(SPEC_ID(1), { idempotency_key: 're' }));
    const rrow = await settled(reBound.body.binding.id);
    const vMid = await view();
    check(vMid.machine_state === 'pending_confirm' && vMid.active_binding === null && vMid.latest_binding.id === rrow.id && vMid.latest_binding.provenance_verified === true,
      '确认人不作数后重挂、来源核过：machine_state 是 pending_confirm（不再停在 unverified），旧确认仍不采用', [vMid.machine_state, vMid.latest_binding?.status]);
    const reConfirm = await call('POST', cpath(rrow.id), browser(alpha), { revision: rrow.revision, goal_payload_sha256: goal.payload_sha256, spec_digest: rrow.spec_digest });
    const vRe = await view();
    check(reConfirm.status === 202 && reConfirm.body.confirmation.auth_basis === 'listed' && statusOf(rrow.id) === 'active' && statusOf(nrow.id) === 'superseded' && activeCount() === 1
      && vRe.machine_state === 'active' && vRe.active_binding?.id === rrow.id, '重新挂、重新确认：名单里的人确认后重新采用，旧的转 superseded', [reConfirm.status, vRe.machine_state]);
  }
  const second = await arrange('listed');
  const g2 = await frozen(second);
  makeSpec(SPEC_ID(7), g2.material_id);
  const b2 = await call('POST', path(second), browser(beta), { spec_id: SPEC_ID(7), spec_version: 1, goal_payload_sha256: g2.payload_sha256 });
  const r2 = await settled(b2.body.binding.id);
  const c2 = (s) => call('POST', cpath(r2.id, second), browser(s), { revision: r2.revision, goal_payload_sha256: g2.payload_sha256, spec_digest: r2.spec_digest });
  const setAlpha = (status) => { const d = new DatabaseSync(DB); d.prepare("UPDATE principals SET status = ? WHERE id = 'user:alpha'").run(status); d.close(); };
  const before2 = confirmations();
  setAlpha('disabled');
  const offListed = await c2(alpha);
  setAlpha('active');
  check([401, 403, 404].includes(offListed.status) && confirmations() === before2, '名单里的人停用了：确认不了（建立人看得到事项，靠停用这一条挡）', offListed);
  const ownerOff = await c2(admin), listed = await c2(alpha);
  check(ownerOff.status === 403 && listed.status === 202 && listed.body.confirmation.auth_basis === 'listed', '配了确认人名单：只认名单里的人，属主不在名单里也不算', [ownerOff.body, listed.body.confirmation]);
  const viewSecond = async () => (await call('GET', `/api/work-items/${second}/verify`, { ...SAME, ...cookie(beta) })).body;
  const vOn1 = await viewSecond();
  setAlpha('disabled');
  const vDisabled = await viewSecond();
  setAlpha('active');
  const vOn2 = await viewSecond();
  check(statusOf(r2.id) === 'active' && vOn1.active_binding?.id === r2.id && vDisabled.active_binding === null && vDisabled.machine_state === 'unverified'
    && q('SELECT COUNT(*) AS n FROM work_item_verify_spec_confirmations WHERE binding_id = ?', r2.id)[0].n === 1 && vOn2.active_binding?.id === r2.id && vOn2.machine_state === 'active',
    '确认人被停用：停止采用，确认记录一直在；恢复启用后又作数', [vOn1.machine_state, vDisabled.machine_state, vOn2.machine_state]);

  // 2c-1 时代落下的「已确认、仍待确认」记录（来源已核）：再确认时沿用原记录，只补上采用，不多记一条（同一件事项上再挂一个修订来做，事项创建有每分钟限额）
  const b3 = await call('POST', path(second), browser(beta), { spec_id: SPEC_ID(7), spec_version: 1, goal_payload_sha256: g2.payload_sha256, idempotency_key: 'legacy' });
  const r3 = await settled(b3.body.binding.id);
  {
    const d = new DatabaseSync(DB);
    d.prepare("INSERT INTO work_item_verify_spec_confirmations (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at) VALUES (?, ?, ?, ?, ?, 'user:alpha', ?, 'listed', ?)")
      .run(r3.id, second, r3.revision, g2.payload_sha256, r3.spec_digest, r3.author_principal, '2026-12-07T00:00:00.000Z');
    d.close();
  }
  const cLegacy = confirmations();
  const canLegacy = (await call('GET', `/api/work-items/${second}/verify`, { ...SAME, ...cookie(alpha) })).body;
  check(canLegacy.actions?.confirm_spec === true, '读面和写入口同一判定：旧确认的确认人仍作数，can.confirm_spec 为真', canLegacy.actions);
  const lc = await call('POST', cpath(r3.id, second), browser(alpha), { revision: r3.revision, goal_payload_sha256: g2.payload_sha256, spec_digest: r3.spec_digest });
  check(lc.status === 202 && statusOf(r3.id) === 'active' && statusOf(r2.id) === 'superseded' && confirmations() === cLegacy && activeCount(second) === 1,
    '2c-1 时代已确认、仍待确认的记录：再确认补上采用，不多记确认，原来的 active 转 superseded', [lc.status, statusOf(r3.id), confirmations() - cLegacy]);

  // 旧确认的确认人已不在名单里（名单只有 alpha，旧确认是属主下的）：不得补采用，候选仍待确认，原 active 不动；读面也点不了
  const b4 = await call('POST', path(second), browser(beta), { spec_id: SPEC_ID(7), spec_version: 1, goal_payload_sha256: g2.payload_sha256, idempotency_key: 'legacy-stale' });
  const r4 = await settled(b4.body.binding.id);
  {
    const d = new DatabaseSync(DB);
    d.prepare("INSERT INTO work_item_verify_spec_confirmations (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at) VALUES (?, ?, ?, ?, ?, 'user:root-admin', ?, 'owner', ?)")
      .run(r4.id, second, r4.revision, g2.payload_sha256, r4.spec_digest, r4.author_principal, '2026-12-07T00:00:00.000Z');
    d.close();
  }
  const cStale = confirmations();
  const canStale = (await call('GET', `/api/work-items/${second}/verify`, { ...SAME, ...cookie(alpha) })).body;
  const stale4 = await call('POST', cpath(r4.id, second), browser(alpha), { revision: r4.revision, goal_payload_sha256: g2.payload_sha256, spec_digest: r4.spec_digest });
  check(stale4.status === 409 && stale4.body.error === 'confirmation_not_current' && statusOf(r4.id) === 'pending_confirm' && statusOf(r3.id) === 'active' && activeCount(second) === 1 && confirmations() === cStale,
    '2c-1 时代旧确认的确认人已不在名单：不补采用（409），候选仍待确认，原 active 不动', [stale4.status, stale4.body, statusOf(r4.id), statusOf(r3.id)]);
  check(canStale.actions?.confirm_spec === false, '同一情形读面 can.confirm_spec 为假，和写入口一致', canStale.actions);

  // 旧确认的摘要和候选对不上（确认人仍作数）：同样不补采用，读面也点不了
  const b5 = await call('POST', path(second), browser(beta), { spec_id: SPEC_ID(7), spec_version: 1, goal_payload_sha256: g2.payload_sha256, idempotency_key: 'legacy-bad-digest' });
  const r5 = await settled(b5.body.binding.id);
  {
    const d = new DatabaseSync(DB);
    d.prepare("INSERT INTO work_item_verify_spec_confirmations (binding_id, item_id, revision, goal_payload_sha256, spec_digest, confirmed_by, author_principal, auth_basis, confirmed_at) VALUES (?, ?, ?, ?, ?, 'user:alpha', ?, 'listed', ?)")
      .run(r5.id, second, r5.revision, g2.payload_sha256, '0'.repeat(64), r5.author_principal, '2026-12-07T00:00:00.000Z');
    d.close();
  }
  const canBad = (await call('GET', `/api/work-items/${second}/verify`, { ...SAME, ...cookie(alpha) })).body;
  const bad5 = await call('POST', cpath(r5.id, second), browser(alpha), { revision: r5.revision, goal_payload_sha256: g2.payload_sha256, spec_digest: r5.spec_digest });
  check(bad5.status === 409 && bad5.body.error === 'confirmation_not_current' && statusOf(r5.id) === 'pending_confirm' && statusOf(r3.id) === 'active' && activeCount(second) === 1 && canBad.actions?.confirm_spec === false,
    '旧确认和候选对不上（摘要不符）：不补采用（409），读面 can.confirm_spec 为假，原 active 不动', [bad5.status, bad5.body, canBad.actions]);  await stop();

  for (const [label, over] of [['没配验收专用工作区', { WM_WORK_ITEM_VERIFY_HOME: '' }], ['验收工作区配成服务端自己的那份', { WM_WORK_ITEM_VERIFY_HOME: serverYgl }]]) {
    const n0 = readFileSync(callsFile, 'utf8').split('\n').length;
    await boot(over);
    const i = await arrange('home-' + sha(label).slice(0, 6));
    await delay(2500);
    const g = await goalOf(i);
    const r = await call('POST', path(i), browser(beta), { spec_id: SPEC_ID(1), spec_version: 1, goal_payload_sha256: g.payload_sha256 });
    check(g.status !== 'frozen' && r.status === 409 && r.body.error === 'goal_not_frozen' && readFileSync(callsFile, 'utf8').split('\n').length === n0 && log.includes('验收专用工作区'),
      `${label}：不交材料、不调命令行、挂不了，启动时说明`, { g: g.status, r: r.body, said: log.includes('验收专用工作区') });
    await stop();
  }
} catch (error) {
  console.error(log.split('\n').slice(-25).join('\n'));
  fail++;
  console.error(error.stack || error);
} finally {
  await stop();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
console.log(`\nwork-item-verify-spec-test: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
