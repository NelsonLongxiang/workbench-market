#!/usr/bin/env node
/**
 * #1093 回归测试：
 *  1. migrateOnSight：已持生效 owner / management（范围 *）的人不再补迁移 member；
 *     仅持系统管理员（admin）或普通无授予的人照旧只迁一次；撤销后按 refused_before 不再补。
 *  2. GET /api/access/non-human：仅管理员可读（匿名/普通员工拒），汇总 AI 员工 MCP 会话、
 *     挂在谁名下、未挂人标出、市场与台级工具授权及外部节点，且绝不泄露 token_sha256 或原始令牌。
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve('.');
const OUT = resolve('tmp/access-1093-cleanup-' + Date.now());
const DATA_DIR = join(OUT, 'data');
const YGL_HOME = join(OUT, 'ygl');
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(YGL_HOME, { recursive: true });

let checks = 0;
const ok = (name, cond, detail) => {
  checks += 1;
  assert.ok(cond, `${name}${detail !== undefined ? ': ' + JSON.stringify(detail) : ''}`);
  console.log('PASS ' + name);
};

// ---------- Part 1: 隔离进程直测 migrateOnSight ----------
async function runMigrateOnSightChecks() {
  const dataDir = join(OUT, 'migrate-data');
  mkdirSync(dataDir, { recursive: true });
  const script = `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { root } from './server/src/root-context.ts';
    import { svc } from './server/src/context.ts';
    import { buildRoles } from './server/src/roles.ts';
    import { MCP_TOOLS } from './server/src/mcp-tools.ts';
    import { migrateOnSight } from './server/src/judgment-compare.ts';

    const snap = JSON.parse(readFileSync('./surfaces/actions.json', 'utf8'));
    const catalog = new Map(MCP_TOOLS.map((t) => [t.name, t.category]));
    for (const line of snap.apps.flat()) {
      const m = /->\\s+([a-z][a-z0-9-]*\\.[a-z][a-z0-9-]*)\\s+(read|write|decide|admin)/.exec(line);
      if (m) catalog.set(m[1], m[2]);
      for (const r of String(line).matchAll(/细分：([a-z][a-z0-9-]*\\.[a-z][a-z0-9-]*)\\s+(read|write|decide|admin)/g)) catalog.set(r[1], r[2]);
    }
    const principals = svc('principals');
    const grants = svc('grants');
    grants.setRoles(buildRoles([], catalog));
    const ownerActor = { by: 'cli', principal: null, owner: true };

    for (const [id, name] of [
      ['user:syn-owner', '合成属主'],
      ['user:syn-mgmt', '合成管理层'],
      ['user:syn-sadmin', '合成系统管理员'],
      ['user:syn-normal', '合成普通员工'],
    ]) {
      principals.bindIdentity({ provider: 'fake', externalId: id.slice(5), principal: id, create: true, displayName: name });
    }

    // 给 owner、management、admin 分别发一条生效中的全局授予
    const grantActive = (principal, role) => {
      const d = grants.draft({ principal, role, scope: '*', expiresAt: null, reason: '测试预设' }, ownerActor);
      assert.equal(d.ok, true, 'draft ' + role + ': ' + JSON.stringify(d));
      const s = grants.submit(d.grant.id, ownerActor);
      assert.equal(s.ok, true, 'submit ' + role + ': ' + JSON.stringify(s));
      const a = grants.approve(d.grant.id, ownerActor);
      assert.equal(a.ok, true, 'approve ' + role + ': ' + JSON.stringify(a));
      return d.grant.id;
    };
    grantActive('user:syn-owner', 'owner');
    grantActive('user:syn-mgmt', 'management');
    grantActive('user:syn-sadmin', 'admin');

    const asPerson = (id) => ({ type: 'principal', id, kind: 'person', status: 'active', displayName: id });

    // 1. 持 owner 的属主首次见到时不迁 member
    migrateOnSight(asPerson('user:syn-owner'));
    const ownerRoles = grants.activeFor('user:syn-owner').map((g) => g.role);

    // 2. 持 management 的管理层首次见到时不迁 member
    migrateOnSight(asPerson('user:syn-mgmt'));
    const mgmtRoles = grants.activeFor('user:syn-mgmt').map((g) => g.role);

    // 3. 仅持 admin（系统侧）照旧迁一次 member（保留 L6）
    migrateOnSight(asPerson('user:syn-sadmin'));
    const sadminRoles = grants.activeFor('user:syn-sadmin').map((g) => g.role);

    // 4. 普通员工首次见到迁一条 member；再见不重复；撤销后不再补
    migrateOnSight(asPerson('user:syn-normal'));
    migrateOnSight(asPerson('user:syn-normal'));
    const normalFirst = grants.activeFor('user:syn-normal');
    const rev = grants.revoke(normalFirst[0].id, ownerActor, '测试撤销');
    assert.equal(rev.ok, true);
    migrateOnSight(asPerson('user:syn-normal'));
    const normalAfterRevoke = grants.activeFor('user:syn-normal');

    console.log(JSON.stringify({
      ownerRoles,
      mgmtRoles,
      sadminRoles,
      normalFirstCount: normalFirst.length,
      normalFirstRole: normalFirst[0]?.role ?? null,
      normalAfterRevokeCount: normalAfterRevoke.length,
    }));
    await root.fiber.dispose();
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', DATA_DIR: dataDir, YGL_HOME },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', (b) => { stdout += b; });
  child.stderr.on('data', (b) => { stderr += b; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, 'migrateOnSight child failed: ' + stderr);
  const line = stdout.trim().split('\n').filter((l) => l.startsWith('{')).at(-1);
  assert.ok(line, 'missing JSON output: ' + stdout);
  const r = JSON.parse(line);
  ok('migrateOnSight：持有生效 owner 不再补迁移 member', JSON.stringify(r.ownerRoles) === JSON.stringify(['owner']), r);
  ok('migrateOnSight：持有生效 management 不再补迁移 member', JSON.stringify(r.mgmtRoles) === JSON.stringify(['management']), r);
  ok('migrateOnSight：仅持 admin（系统管理员）照旧迁出 member（保留 L6）', r.sadminRoles.includes('admin') && r.sadminRoles.includes('member'), r);
  ok('migrateOnSight：普通员工只迁一次 member，撤销后按 refused_before 不再补', r.normalFirstCount === 1 && r.normalFirstRole === 'member' && r.normalAfterRevokeCount === 0, r);
}

// ---------- Part 2: 隔离 HTTP 实测 GET /api/access/non-human ----------
async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

function httpGet(port, path, headers = {}) {
  return new Promise((res, rej) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', agent: false, headers: { connection: 'close', ...headers } }, (r) => {
      let text = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { text += c; });
      r.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        res({ status: r.statusCode, text, json });
      });
    });
    req.on('error', rej);
    req.setTimeout(5000, () => req.destroy(new Error('HTTP timeout')));
    req.end();
  });
}

let child = null;
try {
  await runMigrateOnSightChecks();

  const port = await freePort();
  const adminToken = 'synthetic-1093-admin-token';
  const preload = "import net from 'node:net';const l=net.Server.prototype.listen;net.Server.prototype.listen=function(...a){if(typeof a[0]==='number'&&typeof a[1]!=='string')a.splice(1,0,'127.0.0.1');return l.apply(this,a)};";
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    PORT: String(port),
    WM_CONTROL_PORT: '0',
    MCP_GATEWAY: 'off',
    ADMIN_TOKEN: adminToken,
    NODE_ENV: 'test',
    DATA_DIR,
    YGL_HOME,
  });

  child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'server/src/index.ts'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (b) => { stderr += b; });
  const deadline = Date.now() + 30_000;
  let up = false;
  while (Date.now() < deadline) {
    try { if ((await httpGet(port, '/api/health')).status === 200) { up = true; break; } } catch { /* boot */ }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(up, 'server failed to boot: ' + stderr.slice(-600));

  // 往隔离库灌入合成非人主体数据（MCP 会话、台级授权、待审申请、外部节点），包含合成 token_sha256 核验绝不泄露
  const SECRET_HASH = 'deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567';
  const db = new DatabaseSync(join(DATA_DIR, 'workbench-market.db'), { timeout: 5000 });
  db.prepare("INSERT INTO principals (id, id_key, kind, display_name, status) VALUES ('user:owner-a', 'user:owner-a', 'person', '合成属主甲', 'active')").run();
  db.prepare("INSERT INTO principals (id, id_key, kind, display_name, owner, status) VALUES ('seat:alpha', 'seat:alpha', 'seat', '合成席位甲', 'user:owner-a', 'active')").run();
  const s1 = Number(db.prepare("INSERT INTO mcp_sessions (name, token_sha256, grants, responsible_principal, is_system) VALUES ('syn-ai-1', ?, '[\"workbench_list\"]', 'user:owner-a', 0)").run(SECRET_HASH).lastInsertRowid);
  db.prepare("INSERT INTO mcp_sessions (name, token_sha256, grants, responsible_principal, is_system) VALUES ('syn-ai-orphan', ?, '[]', NULL, 0)").run('cafebabe' + SECRET_HASH.slice(8));
  db.prepare("INSERT INTO bench_mcp_grants (session_id, bench, tool, granted_by, granted_at) VALUES (?, 'syn-bench', 'app_data_list', 'cli', datetime('now'))").run(s1);
  db.prepare("INSERT INTO bench_mcp_requests (session_id, bench, tools, reason, status, created_at) VALUES (?, 'syn-bench', '[\"app_data_submit\"]', '测试申请', 'pending', datetime('now'))").run(s1);
  db.prepare("INSERT INTO a2a_roster_nodes (peer_root, key_fingerprint, host, peer_zone, reported_at, received_at, needs_review) VALUES ('http://peer.synthetic.invalid', ?, 'peer-syn', 'zone-syn', '2030-01-01T00:00:00Z', '2030-01-01T00:00:00Z', 0)").run('sha256:' + 'a'.repeat(64));
  db.close();

  // 1. 远程匿名被拒 403
  const anon = await httpGet(port, '/api/access/non-human', { 'x-forwarded-for': '192.0.2.25' });
  ok('GET /api/access/non-human 远程匿名拒绝 403', anon.status === 403, anon.status);

  // 2. 管理员可读：返回 AI 员工（含责任人、未挂人告警、市场工具、台工具授权、待审数）、外部节点，绝不露 token_sha256
  const adminRes = await httpGet(port, '/api/access/non-human', { 'x-admin-token': adminToken });
  ok('GET /api/access/non-human 管理员返回 200', adminRes.status === 200 && adminRes.json !== null, adminRes.status);
  const ai1 = adminRes.json.ai_staff.find((x) => x.name === 'syn-ai-1');
  const aiOrphan = adminRes.json.ai_staff.find((x) => x.name === 'syn-ai-orphan');
  ok('AI 员工行汇总责任人、市场工具、台级工具授权与待审数',
    ai1?.responsible_name === '合成属主甲'
    && ai1?.unassigned === false
    && ai1?.market_tools?.includes('workbench_list')
    && ai1?.bench_grants?.some((bg) => bg.bench === 'syn-bench' && bg.tools.includes('app_data_list'))
    && ai1?.pending_requests === 1, ai1);
  ok('未挂人 AI 员工与外部节点均标 unassigned=true',
    aiOrphan?.unassigned === true && adminRes.json.external_nodes.some((n) => n.name === 'peer-syn' && n.unassigned === true),
    { aiOrphan, nodes: adminRes.json.external_nodes });
  ok('应答绝不包含 token_sha256 凭据哈希', !adminRes.text.includes(SECRET_HASH) && !adminRes.text.includes('token_sha256'));

  console.log(JSON.stringify({ checks, failures: 0, scope: '#1093 migrateOnSight + GET /api/access/non-human' }));
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    let wait; await Promise.race([exited, new Promise((r) => { wait = setTimeout(r, 4000); })]); clearTimeout(wait);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  rmSync(OUT, { recursive: true, force: true });
}
