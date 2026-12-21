#!/usr/bin/env node
// ci-suite: identity
/**
 * #1107 首片（「标记既有分配＋本人读回」）定向对抗测试。
 * 真实 server/src/index.ts + 合成名册/人员（identity-fake-provider.mjs），仅 127.0.0.1，不接触任何真实数据或外部系统。
 *
 * 覆盖验收：
 *   一、默认未标记、不自动补绑：既有分配在「我的 AI 员工」保持原样（无 assistant 字段），团队页无新增字段
 *   二、权限与输入校验：沿用既有分配管理权限（团队负责人/管理层）；本人/无权员工/别队负责人/系统管理员/远程匿名/跨站均拒；
 *       未分配席位、总工、未认领团队、名册外席位、跨队伪造 seat_id、非布尔 assistant 均拒
 *   三、标记与本人读回：标记后被分配本人在 GET /api/teams/mine 读回 assistant: true；他人无新增可见性；本人不获得任何新权限；幂等不重复写事件
 *   四、每人每节点至多一个：同节点同队/跨队第二个席位拒 409 assistant_already_marked；另一节点可独立标记；取消原标记后可改标；数据库部分唯一索引兜底
 *   五、生命周期即刻失效且不继承：unassign 收回、reassign 改派给他人、release 退回、node-changed 节点换钥后旧标记立即失效，新分配默认未标记
 *   三b、#1107 B：有分配权的负责人在 GET /api/teams 读到他人席位 assistant:true；本人（普通成员）、别队负责人、系统管理员读不到
 *   六、回滚开关 WM_ASSISTANT_SEAT_MARK=off：写入口回 404 assistant_mark_disabled，「我的 AI 员工」隐藏标记但既有分配与在途事项完好；非法值启动即拒
 *
 *   node scripts/team-assistant-mark-test.mjs
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { legacySeed, deptGrantRows, seedMigratedDepartment } from './lib/legacy-dept-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `team-assistant-mark-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-assistant-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.91' };
const tokenHdr = { ...REMOTE, 'x-admin-token': ADMIN_TOKEN };

const HOST1 = 'a1b2c3d4';
const FP1 = 'sha256:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';
const FP1_NEW = 'sha256:b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
const ROOT1 = 'https://node1.synthetic.invalid';

const HOST2 = 'e5f60708';
const FP2 = 'sha256:c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3';
const ROOT2 = 'https://node2.synthetic.invalid';

const TEAM1 = 'zone1/canvas/Team One';
const TEAM2 = 'zone1/canvas/Team Two';
const TEAM_UNCLAIMED = 'zone1/canvas/Team Unclaimed';
const TEAM_OTHER_NODE = 'zone2/canvas/Remote Team';

const ROUTER1 = { seat: 'zone1/0000000a', seat_id: 'seat-0000000a' };
const M1 = { seat: 'zone1/0000000b', seat_id: 'seat-0000000b' };
const M2 = { seat: 'zone1/0000000c', seat_id: 'seat-0000000c' };
const T2_M1 = { seat: 'zone1/0000000e', seat_id: 'seat-0000000e' };
const UNC_M1 = { seat: 'zone1/00000007', seat_id: 'seat-00000007' };
const N2_M1 = { seat: 'zone2/0000001b', seat_id: 'seat-0000001b' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`);
};
const show = (o) => JSON.stringify(o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

const data = join(OUT, 'data');
let child = null;

async function stopChild() {
  if (!child || child.exitCode !== null) { child = null; return; }
  child.kill('SIGTERM');
  for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(100);
  if (child.exitCode === null) child.kill('SIGKILL');
  child = null;
}

async function boot(extraEnv = {}) {
  await stopChild();
  const port = await freePort();
  const home = join(OUT, 'home'), ext = join(OUT, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test',
    MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT,
    IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: ext, ...extraEnv,
  });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
    cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 启动中 */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`隔离实例没起来：${log.trim().split('\n').slice(-6).join(' | ') || '没有输出'}`);
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual', signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: res.status, text, json };
  };
  return { base, host: new URL(base).host, call, log: () => log };
}

try {
  // 0. 非法开关值拒绝启动
  {
    const home = join(OUT, 'home-bad'), ext = join(OUT, 'ext-bad'), badData = join(OUT, 'data-bad');
    for (const d of [home, ext, badData]) mkdirSync(d, { recursive: true });
    const env = {};
    for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
    Object.assign(env, {
      HOME: home, PORT: '0', WM_CONTROL_PORT: '0', DATA_DIR: badData, NODE_ENV: 'test',
      ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: ext,
      WM_ASSISTANT_SEAT_MARK: 'bogus',
    });
    const bad = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
      cwd: join(ROOT, 'server'), env, encoding: 'utf8', timeout: 15000,
    });
    check(bad.status !== 0 && String(bad.stderr).includes('WM_ASSISTANT_SEAT_MARK'),
      '非法 WM_ASSISTANT_SEAT_MARK 值拒绝启动（fail-closed）',
      `status=${bad.status} stderr=${String(bad.stderr).trim().slice(0, 160)}`);
  }

  let srv = await boot();
  const dbPath = join(data, 'workbench-market.db');
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  const mkAs = (s, host = srv.host) => ({ headers: { ...REMOTE, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }, session: s });

  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) {
    await srv.call('GET', '/api/auth/viewer', { session: s });
  }

  const now = new Date().toISOString();
  // 种入两个合成节点、两个部门、四个团队
  const addNode = (host, root, zone, fp, peerId, name) => {
    db.prepare('INSERT INTO a2a_roster_nodes (host, peer_root, peer_zone, reported_at, received_at, key_fingerprint) VALUES (?, ?, ?, ?, ?, ?)')
      .run(host, root, zone, now, now, fp);
    db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, 'cli', ?, ?)")
      .run(peerId, root, zone, name, fp, now, now);
  };
  addNode(HOST1, ROOT1, 'zone1', FP1, 'peer-syn-1', '合成节点一');
  addNode(HOST2, ROOT2, 'zone2', FP2, 'peer-syn-2', '合成节点二');

  const seatIns = db.prepare('INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)');
  seatIns.run(ROOT1, FP1, HOST1, TEAM1, ROUTER1.seat, ROUTER1.seat_id, '合成总工一', 'router', now, now);
  seatIns.run(ROOT1, FP1, HOST1, TEAM1, M1.seat, M1.seat_id, '合成成员一', 'member', now, now);
  seatIns.run(ROOT1, FP1, HOST1, TEAM1, M2.seat, M2.seat_id, '合成成员二', 'member', now, now);
  seatIns.run(ROOT1, FP1, HOST1, TEAM2, 'zone1/0000000d', 'seat-0000000d', '合成总工二', 'router', now, now);
  seatIns.run(ROOT1, FP1, HOST1, TEAM2, T2_M1.seat, T2_M1.seat_id, '合成二队成员', 'member', now, now);
  seatIns.run(ROOT1, FP1, HOST1, TEAM_UNCLAIMED, 'zone1/0000000f', 'seat-0000000f', '合成待认领总工', 'router', now, now);
  seatIns.run(ROOT1, FP1, HOST1, TEAM_UNCLAIMED, UNC_M1.seat, UNC_M1.seat_id, '合成待认领成员', 'member', now, now);
  seatIns.run(ROOT2, FP2, HOST2, TEAM_OTHER_NODE, 'zone2/0000001a', 'seat-0000001a', '合成二号节点总工', 'router', now, now);
  seatIns.run(ROOT2, FP2, HOST2, TEAM_OTHER_NODE, N2_M1.seat, N2_M1.seat_id, '合成二号节点成员', 'member', now, now);

  // 种入一条在途事项，用来核对开关回滚不碰存量事项
  db.exec("INSERT INTO work_items (id, title, created_by, creator_principal, source_kind, seat) VALUES ('wi_assistant_canary', 'SYNTHETIC-CANARY-ITEM', 'user:alpha', 'user:alpha', 'agent', 'zone1/0000000b')");

  // 部门 sales（负责人 beta，成员 alpha）和 ops（负责人 no-flag，用于测别队负责人越权）。
  // 部门清退（属主 2026-12-21）：照迁移以后的样子造——同名领域，负责人带生效的领域负责人授予，团队负责人跟领域走
  const seed = legacySeed(dbPath);
  seedMigratedDepartment(dbPath, 'sales', '合成销售部', 'user:beta');
  seedMigratedDepartment(dbPath, 'ops', '合成运营部', 'user:no-flag');
  seed.member('sales', 'user:alpha');
  const grantRows = deptGrantRows(dbPath);
  if (!grantRows.includes('user:beta dept-lead dept:sales active') || !grantRows.includes('user:no-flag dept-lead dept:ops active')) {
    throw new Error(`部门负责人授予未就绪：${show(grantRows)}`);
  }

  // 本机命令行（属主）认领 TEAM1（sales）、TEAM2（ops）和 HOST2/TEAM_OTHER_NODE（sales）
  for (const [host, team, department] of [
    [HOST1, TEAM1, 'sales'],
    [HOST1, TEAM2, 'ops'],
    [HOST2, TEAM_OTHER_NODE, 'sales'],
  ]) {
    const r = await srv.call('POST', '/api/teams/claim', { body: { host, team, department } });
    if (r.status !== 200) throw new Error(`认领失败：${show({ host, team, r })}`);
  }
  // 把 beta 也加为 TEAM2 的显式负责人，方便测「同人跨队同节点」唯一约束；noAdminFlag 仍只负责 TEAM2（不负责 TEAM1）
  {
    const r = await srv.call('POST', '/api/teams/leads', { body: { host: HOST1, team: TEAM2, principal: 'user:beta' } });
    if (r.status !== 201) throw new Error(`加负责人失败：${show(r)}`);
  }

  // 分配前：未分配席位拒 409；总工拒 422；未认领团队拒 409；名册外席位拒 404；非布尔 assistant 拒 400
  const unAssigned = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const routerMark = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...ROUTER1, assistant: true } });
  const unclaimedMark = await srv.call('POST', '/api/teams/assistant', { body: { host: HOST1, team: TEAM_UNCLAIMED, ...UNC_M1, assistant: true } });
  const missingSeat = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, seat: 'zone1/00009999', seat_id: 'seat-00009999', assistant: true } });
  const badFlag = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, assistant: 'true' } });
  check(unAssigned.status === 409 && unAssigned.json?.error === 'seat_not_assigned'
      && routerMark.status === 422 && routerMark.json?.error === 'router_not_assignable'
      && unclaimedMark.status === 409 && unclaimedMark.json?.error === 'team_not_claimed'
      && missingSeat.status === 404 && missingSeat.json?.error === 'seat_not_in_roster'
      && badFlag.status === 400 && badFlag.json?.code === 'assistant_invalid',
    '目标与参数校验：未分配 409、总工 422、未认领 409、名册外席位 404、非布尔 400',
    show({ unAssigned, routerMark, unclaimedMark, missingSeat, badFlag }));

  // 分配席位：HOST1/TEAM1 的 M1、M2 给 alpha；HOST1/TEAM2 的 T2_M1 给 alpha；HOST2 的 N2_M1 给 alpha
  for (const [host, team, seatObj] of [
    [HOST1, TEAM1, M1],
    [HOST1, TEAM1, M2],
    [HOST1, TEAM2, T2_M1],
    [HOST2, TEAM_OTHER_NODE, N2_M1],
  ]) {
    const r = await srv.call('POST', '/api/teams/assign', { ...mkAs(SESSIONS.beta), body: { host, team, ...seatObj, principal: 'user:alpha' } });
    if (r.status !== 201) throw new Error(`分配失败：${show({ host, team, seatObj, r })}`);
  }

  // 一、默认未标记，不自动补绑，保持既有响应形状
  const mineBefore = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  const teamsBefore = await srv.call('GET', '/api/teams', mkAs(SESSIONS.beta));
  check(mineBefore.status === 200 && mineBefore.json?.members?.length === 4
      && mineBefore.json.members.every((m) => !('assistant' in m)),
    '默认未标记、不自动补绑：GET /api/teams/mine 普通分配保持原有字段形状',
    show(mineBefore.json?.members));

  // 二、权限边界：本人、无关员工、别队负责人、伪造跨队 seat_id、口令管理员、远程匿名、跨站均拒
  const bySelf = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.alpha), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const byOtherLead = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.noAdminFlag), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const forgedSeatId = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.noAdminFlag), body: { host: HOST1, team: TEAM2, seat: M1.seat, seat_id: M1.seat_id, assistant: true } });
  const byToken = await srv.call('POST', '/api/teams/assistant', { headers: tokenHdr, body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const byAdminLogin = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.admin), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const byAnon = await srv.call('POST', '/api/teams/assistant', { headers: REMOTE, body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const crossSite = await srv.call('POST', '/api/teams/assistant', {
    headers: { ...REMOTE, origin: 'https://evil.synthetic.invalid', 'sec-fetch-site': 'cross-site' },
    session: SESSIONS.beta,
    body: { host: HOST1, team: TEAM1, ...M1, assistant: true },
  });
  check(bySelf.status === 403 && byOtherLead.status === 403
      && forgedSeatId.status === 404
      && byToken.status === 403 && byAdminLogin.status === 403
      && byAnon.status === 401 && crossSite.status === 403,
    '权限边界：本人/别队负责人/口令管理员/系统管理员/跨站 403，伪造跨队 seat_id 404，远程匿名 401',
    show({ bySelf: bySelf.status, byOtherLead: byOtherLead.status, forgedSeatId: forgedSeatId.status, byToken: byToken.status, byAdminLogin: byAdminLogin.status, byAnon: byAnon.status, crossSite: crossSite.status }));

  // 三、负责人 beta 标记 M1 为 alpha 的个人助理 + 幂等 + 本人读回 + 他人无新增可见性 + 本人无新增权限
  const mark1 = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const mark1Again = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  const mineAlpha1 = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  const mineBeta1 = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.beta));
  const mineOther1 = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.noAdminFlag));
  const teamsAfter = await srv.call('GET', '/api/teams', mkAs(SESSIONS.beta));
  const teamsOther = await srv.call('GET', '/api/teams', mkAs(SESSIONS.noAdminFlag));
  const teamsAlpha = await srv.call('GET', '/api/teams', mkAs(SESSIONS.alpha));
  const teamsSysAdmin = await srv.call('GET', '/api/teams', mkAs(SESSIONS.admin));
  const alphaStillNoAssign = await srv.call('POST', '/api/teams/assign', { ...mkAs(SESSIONS.alpha), body: { host: HOST1, team: TEAM1, ...M1, principal: 'user:beta' } });
  const evAfterMark = await srv.call('GET', `/api/teams/events?host=${HOST1}&team=${encodeURIComponent(TEAM1)}`, mkAs(SESSIONS.beta));

  const m1Mine = mineAlpha1.json?.members?.find((m) => m.seat_id === M1.seat_id);
  const m2Mine = mineAlpha1.json?.members?.find((m) => m.seat_id === M2.seat_id);
  const markEvents = (evAfterMark.json?.events ?? []).filter((e) => e.kind === 'assistant-mark');
  check(mark1.status === 200 && mark1.json?.changed === true && mark1.json?.assistant === true && mark1.json?.principal === 'user:alpha'
      && mark1Again.status === 200 && mark1Again.json?.changed === false && markEvents.length === 1
      && m1Mine?.assistant === true && !('assistant' in (m2Mine ?? {}))
      && mineBeta1.json?.members?.length === 0 && mineOther1.json?.members?.length === 0
      && (teamsOther.json?.departments ?? []).every((d) => d.id !== 'sales')
      && alphaStillNoAssign.status === 403,
    '标记与本人读回：alpha 在 mine 读到 assistant:true，普通席位无该字段，他人无新增可见性，本人无新增权限，幂等不重记',
    show({ mark1: mark1.json, mark1Again: mark1Again.json, m1Mine, m2Mine, markEventsLen: markEvents.length, alphaStillNoAssign: alphaStillNoAssign.status }));

  // 三b、#1107 B：有分配权的负责人在 GET /api/teams 读到他人助理标记；只多这一个字段；普通成员、别队负责人、系统管理员读不到
  const teamOf = (json, host, team) => (json?.departments ?? []).flatMap((d) => d.teams ?? []).find((x) => x.host === host && x.team === team);
  const membersWithAssistant = (json) => JSON.stringify(json ?? {}).includes('"assistant"');
  const stripAssistant = (json) => JSON.parse(JSON.stringify(json), (k, v) => (k === 'assistant' ? undefined : v));
  const leadT1 = teamOf(teamsAfter.json, HOST1, TEAM1);
  const leadM1 = leadT1?.members?.find((m) => m.seat_id === M1.seat_id);
  const leadM2 = leadT1?.members?.find((m) => m.seat_id === M2.seat_id);
  const alphaT1 = teamOf(teamsAlpha.json, HOST1, TEAM1);
  check(!membersWithAssistant(teamsBefore.json)
      && leadT1?.can_assign === true && leadM1?.assistant === true && !('assistant' in (leadM2 ?? {}))
      && show(stripAssistant(teamsAfter.json)) === show(teamsBefore.json)
      && teamsAlpha.status === 200 && !membersWithAssistant(teamsAlpha.json) && (!alphaT1 || alphaT1.can_assign !== true)
      && teamsOther.status === 200 && !membersWithAssistant(teamsOther.json)
      && teamsSysAdmin.status === 200 && !membersWithAssistant(teamsSysAdmin.json),
    '#1107 B 读面：负责人在 GET /api/teams 读到他人席位 assistant:true，除此之外零变化；普通成员（本人）、别队负责人、系统管理员读不到',
    show({ leadM1, leadM2, alphaT1CanAssign: alphaT1?.can_assign, alphaHas: membersWithAssistant(teamsAlpha.json), otherHas: membersWithAssistant(teamsOther.json), sysAdminHas: membersWithAssistant(teamsSysAdmin.json) }));

  // 四、每人每节点至多一个（同队第二个、跨队同节点第二个都拒 409；另一节点允许；取消原标记后可改标；DB 唯一索引兜底）
  const dupSameTeam = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, assistant: true } });
  const dupCrossTeamSameNode = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM2, ...T2_M1, assistant: true } });
  const markNode2 = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST2, team: TEAM_OTHER_NODE, ...N2_M1, assistant: true } });
  let dbUniqueBlocked = false;
  try {
    db.prepare('UPDATE seat_assignments SET assistant = 1 WHERE host = ? AND seat_id = ? AND ended_at IS NULL').run(HOST1, M2.seat_id);
  } catch (e) {
    dbUniqueBlocked = String(e).includes('UNIQUE constraint failed');
  }
  const unmarkM1 = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, assistant: false } });
  const markM2AfterUnmark = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, assistant: true } });
  const mineAfterSwitch = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  const markedSeatIds = (mineAfterSwitch.json?.members ?? []).filter((m) => m.assistant === true).map((m) => m.seat_id).sort();
  check(dupSameTeam.status === 409 && dupSameTeam.json?.error === 'assistant_already_marked'
      && dupCrossTeamSameNode.status === 409 && dupCrossTeamSameNode.json?.error === 'assistant_already_marked'
      && markNode2.status === 200 && markNode2.json?.assistant === true
      && dbUniqueBlocked
      && unmarkM1.status === 200 && unmarkM1.json?.changed === true && unmarkM1.json?.assistant === false
      && markM2AfterUnmark.status === 200 && markM2AfterUnmark.json?.changed === true
      && show(markedSeatIds) === show([M2.seat_id, N2_M1.seat_id].sort()),
    '每人每节点至多一个：同队/跨队同节点第二个拒 409、DB 唯一索引兜底、异节点可独立标记、取消原标记后可改标',
    show({ dupSameTeam: dupSameTeam.json, dupCrossTeamSameNode: dupCrossTeamSameNode.json, markNode2: markNode2.json, dbUniqueBlocked, unmarkM1: unmarkM1.json, markM2AfterUnmark: markM2AfterUnmark.json, markedSeatIds }));

  // 五、生命周期即刻失效且不继承：unassign / reassign / release / node-changed
  // 5a. unassign：收回 M2 后旧标记失效，再分回 alpha 默认未标记，且能自由标记 M1
  const unassignM2 = await srv.call('POST', '/api/teams/unassign', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2 } });
  const reassignM2Alpha = await srv.call('POST', '/api/teams/assign', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, principal: 'user:alpha' } });
  const mineAfterUnassign = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  const markM1Again = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, assistant: true } });
  check(unassignM2.status === 200 && reassignM2Alpha.status === 201
      && !('assistant' in (mineAfterUnassign.json?.members?.find((m) => m.seat_id === M2.seat_id) ?? {}))
      && markM1Again.status === 200 && markM1Again.json?.assistant === true,
    'unassign 收回：旧标记立即失效，重新分配默认未标记且释放该节点唯一槽位',
    show({ unassignM2: unassignM2.status, reassignM2Alpha: reassignM2Alpha.status, markM1Again: markM1Again.json }));

  // 5b. reassign：将已标记的 M1 从 alpha 改派给 beta，旧标记即刻失效且绝不继承给 beta
  const reassignM1Beta = await srv.call('POST', '/api/teams/reassign', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M1, principal: 'user:beta' } });
  const mineBetaAfterReassign = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.beta));
  const mineAlphaAfterReassign = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  const betaM1 = mineBetaAfterReassign.json?.members?.find((m) => m.seat_id === M1.seat_id);
  check(reassignM1Beta.status === 200 && reassignM1Beta.json?.changed === true
      && !!betaM1 && !('assistant' in betaM1)
      && !mineAlphaAfterReassign.json?.members?.some((m) => m.seat_id === M1.seat_id),
    'reassign 改派：旧标记即刻失效且不继承给新接手人 beta',
    show({ reassignM1Beta: reassignM1Beta.json, betaM1 }));

  // 5c. release：先标记 M2 给 alpha，再退回 TEAM1，旧标记失效；重新认领并分配后默认未标记
  const markM2BeforeRelease = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, assistant: true } });
  const releaseT1 = await srv.call('POST', '/api/teams/release', { body: { host: HOST1, team: TEAM1 } });
  const reclaimT1 = await srv.call('POST', '/api/teams/claim', { body: { host: HOST1, team: TEAM1, department: 'sales' } });
  const assignM2PostRelease = await srv.call('POST', '/api/teams/assign', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, principal: 'user:alpha' } });
  const minePostRelease = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  check(markM2BeforeRelease.status === 200 && releaseT1.status === 200 && reclaimT1.status === 200 && assignM2PostRelease.status === 201
      && !('assistant' in (minePostRelease.json?.members?.find((m) => m.seat_id === M2.seat_id) ?? {})),
    'release 退回待认领：旧标记随分配结束即刻失效，重认领再分配默认未标记',
    show({ releaseT1: releaseT1.json, mineM2: minePostRelease.json?.members?.find((m) => m.seat_id === M2.seat_id) }));

  // 5d. node-changed：给 TEAM2 的 T2_M1 标助理，随后 HOST1 换钥（指纹变更）
  //     -> 旧标记即刻在读面失效；重认领 TEAM1（暂不重认领 TEAM2）并分配、标记 M2，能自动清掉旧节点残留的助理行而不误报冲突
  const markT2BeforeRotate = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM2, ...T2_M1, assistant: true } });
  db.prepare('UPDATE a2a_peers SET key_fingerprint = ? WHERE root_url = ?').run(FP1_NEW, ROOT1);
  db.prepare('UPDATE a2a_roster_nodes SET key_fingerprint = ? WHERE host = ?').run(FP1_NEW, HOST1);
  db.prepare('UPDATE a2a_roster_node_seats SET key_fingerprint = ? WHERE host = ?').run(FP1_NEW, HOST1);
  const mineAfterRotate = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  const reclaimAfterRotate = await srv.call('POST', '/api/teams/claim', { body: { host: HOST1, team: TEAM1, department: 'sales' } });
  const assignAfterRotate = await srv.call('POST', '/api/teams/assign', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, principal: 'user:alpha' } });
  const markAfterRotate = await srv.call('POST', '/api/teams/assistant', { ...mkAs(SESSIONS.beta), body: { host: HOST1, team: TEAM1, ...M2, assistant: true } });
  const mineAfterNewMark = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha));
  check(markT2BeforeRotate.status === 200
      && !(mineAfterRotate.json?.members ?? []).some((m) => m.host === HOST1)
      && reclaimAfterRotate.status === 200 && assignAfterRotate.status === 201
      && markAfterRotate.status === 200 && markAfterRotate.json?.assistant === true
      && mineAfterNewMark.json?.members?.find((m) => m.seat_id === M2.seat_id)?.assistant === true,
    'node-changed 节点换钥：旧节点标记即刻失效；新节点重认领后新标记自动收口旧节点残留行',
    show({ afterRotateHost1: (mineAfterRotate.json?.members ?? []).filter((m) => m.host === HOST1), markAfterRotate: markAfterRotate.json }));

  // 六、回滚开关 WM_ASSISTANT_SEAT_MARK=off：同库重启，写入口 404，读面不返回 assistant，既有分配与在途事项完好
  db.close();
  srv = await boot({ WM_ASSISTANT_SEAT_MARK: 'off' });
  const writeWhenOff = await srv.call('POST', '/api/teams/assistant', {
    ...mkAs(SESSIONS.beta, srv.host),
    body: { host: HOST1, team: TEAM1, ...M2, assistant: false },
  });
  const anonWhenOff = await srv.call('POST', '/api/teams/assistant', {
    headers: REMOTE,
    body: { host: HOST1, team: TEAM1, ...M2, assistant: true },
  });
  const mineWhenOff = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha, srv.host));
  const teamsLeadWhenOff = await srv.call('GET', '/api/teams', mkAs(SESSIONS.beta, srv.host));
  const dbVerify = new DatabaseSync(dbPath, { timeout: 5000 });
  const canaryItem = dbVerify.prepare("SELECT id, title FROM work_items WHERE id = 'wi_assistant_canary'").get();
  dbVerify.close();
  check(writeWhenOff.status === 404 && writeWhenOff.json?.error === 'assistant_mark_disabled'
      && anonWhenOff.status === 404 && anonWhenOff.json?.error === 'assistant_mark_disabled'
      && mineWhenOff.status === 200 && (mineWhenOff.json?.members ?? []).length === 2
      && mineWhenOff.json.members.every((m) => !('assistant' in m))
      && teamsLeadWhenOff.status === 200 && !JSON.stringify(teamsLeadWhenOff.json ?? {}).includes('"assistant"')
      && canaryItem?.title === 'SYNTHETIC-CANARY-ITEM',
    '回滚开关 WM_ASSISTANT_SEAT_MARK=off：写入口 404，mine 与负责人的 GET /api/teams 都隐藏标记，既有分配与在途事项完好无需迁移',
    show({ writeWhenOff, anonWhenOff, mineWhenOff: mineWhenOff.json?.members, canaryItem }));

  // 6b. 开关恢复 on 后，原有效标记重新可见（off 仅停用读写，不删除存量有效标记）
  srv = await boot({ WM_ASSISTANT_SEAT_MARK: 'on' });
  const mineWhenReenabled = await srv.call('GET', '/api/teams/mine', mkAs(SESSIONS.alpha, srv.host));
  const reenabledM2 = mineWhenReenabled.json?.members?.find((m) => m.seat_id === M2.seat_id);
  const reenabledN2 = mineWhenReenabled.json?.members?.find((m) => m.seat_id === N2_M1.seat_id);
  const teamsLeadReenabled = await srv.call('GET', '/api/teams', mkAs(SESSIONS.beta, srv.host));
  const leadN2 = (teamsLeadReenabled.json?.departments ?? []).flatMap((d) => d.teams ?? []).find((x) => x.host === HOST2 && x.team === TEAM_OTHER_NODE)?.members?.find((m) => m.seat_id === N2_M1.seat_id);
  check(leadN2?.assistant === true, '#1107 B 开关恢复 on：负责人在 GET /api/teams 重新读到他人助理标记', show({ leadN2 }));
  check(mineWhenReenabled.status === 200 && reenabledM2?.assistant === true && reenabledN2?.assistant === true,
    '回滚开关 off -> on 恢复：原有效标记重新可见，既有分配零损失',
    show({ reenabledM2, reenabledN2 }));

  console.log(`team-assistant-mark-test: ${pass} passed / ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
} finally {
  await stopChild();
  rmSync(OUT, { recursive: true, force: true });
}
