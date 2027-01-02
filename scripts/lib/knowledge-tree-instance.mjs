/** 知识树的测试共用：起一台隔离的市场，以管理员、成员、智能体的身份说话。词条由各测试自己编 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from '../owned-script-fixture.mjs';
import { SESSIONS } from '../identity-fake-provider.mjs';
import { freePort } from './free-port.mjs';

const ROOT = process.cwd();
const ADMIN_TOKEN = 'kt-test-admin-token-0123456789abcdef';
const BARE = '--disable-warning=ExperimentalWarning';

/** 一条条记过没过。一节里中途抛错也记成一条不过，别的节照跑，末尾的计数照样打得出来 */
export function checks(name) {
  let pass = 0, fail = 0;
  const ok = (title, cond, detail) => {
    if (cond) { pass++; console.log(`  ✓ ${title}`); return; }
    fail++;
    console.error(`  ✗ ${title}${detail === undefined ? '' : `：${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 420)}`}`);
  };
  return {
    ok,
    async section(title, run) {
      console.log(title);
      try { await run(); } catch (e) { ok(`${title}：这一节没跑完`, false, e?.stack ?? String(e)); }
    },
    finish() { console.log(`\n${name}: ${pass} 过 / ${fail} 败`); return fail ? 1 : 0; },
  };
}

const ended = (child) => new Promise((r) => { if (child.exitCode !== null) r(child.exitCode); else child.once('exit', r); });

/** 另起一个进程，用干净的数据目录把同一个脚本带着 flag 再跑一遍：直接用服务、不经接口的那几段 */
export async function alone(file, flag, dir) {
  mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, [BARE, file, flag], { cwd: ROOT, env: { ...process.env, NODE_ENV: 'test', PORT: String(await freePort()), DATA_DIR: dir, HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout?.on('data', (d) => { out += String(d); });
  child.stderr?.on('data', (d) => { out += String(d); });
  return { rc: await ended(child), out };
}

export async function openKnowledgeTree(dataDir) {
  mkdirSync(join(dataDir, 'home'), { recursive: true });
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [BARE, '--import', join(ROOT, 'scripts', 'identity-fake-preload.mjs'), join(ROOT, 'server', 'src', 'index.ts')], {
    cwd: ROOT,
    env: {
      ...process.env, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1', WM_CONTROL_PORT: '0', DATA_DIR: dataDir, HOME: join(dataDir, 'home'),
      ADMIN_TOKEN, WM_LOGIN_GATE: 'off', MCP_GATEWAY: 'on', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (d) => { log += String(d); });
  child.stderr?.on('data', (d) => { log += String(d); });
  let up = false;
  for (const end = Date.now() + 40_000; !up && Date.now() < end && child.exitCode === null;) {
    try { up = (await fetch(`${base}/api/health`)).ok; } catch { /* 还没起来 */ }
    if (!up) await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(up, true, `隔离实例没起来：${log.slice(-600)}`);

  const api = async (method, path, body, headers = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await r.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* 不是 JSON */ }
    return { status: r.status, raw, json, code: json?.code ?? json?.error };
  };
  const K = '/api/knowledge-tree', asAdmin = { 'x-admin-token': ADMIN_TOKEN }, cookie = `session_id=${SESSIONS.alpha}`;
  const admin = (method, path, body) => api(method, K + path, body, asAdmin);
  const member = (method, path, body) => api(method, K + path, body, { 'x-forwarded-for': '192.0.2.88', 'sec-fetch-site': 'same-origin', cookie });
  const tool = (token, name, args) => api('POST', `/api/mcp-rest/tools/${name}`, args, token ? { authorization: `Bearer ${token}` } : {});
  return {
    api, admin, member, tool,
    anonymous: (method, path, body) => api(method, K + path, body, { 'x-forwarded-for': '192.0.2.88' }),
    crossSite: (method, path, body) => api(method, K + path, body, { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site', cookie }),
    waiting: async () => (await api('GET', '/api/attention', undefined, asAdmin)).json.items.filter((x) => x.source === 'knowledge-tree-proposals'),
    session: async (name, display) => (await api('POST', '/api/mcp/sessions', { name, display_name: display }, asAdmin)).json,
    revoke: (id) => api('DELETE', `/api/mcp/sessions/${id}`, undefined, asAdmin),
    branch: async (name, items) => {
      const r = await admin('POST', '/branches', { parent_id: 0, name, meta_domain_id: 'meta-evidence', initial_knowledge: items.map(([term, definition]) => ({ term, definition })) });
      assert.equal(r.status, 201, r.raw);
      return { id: r.json.domain.id, ids: r.json.knowledge.map((k) => k.id) };
    },
    lock: (kind, id, locked) => admin('POST', `/${kind}/${id}/lock`, { locked }),
    revisions: async (id) => (await member('GET', `/revisions?kind=knowledge&target_id=${id}`)).json.revisions,
    /** 把会话绑给一个只有「看」的人：直接在库里建人和授予（没有对外接口能一步做到） */
    onlyReads: async (sessionId) => {
      await api('POST', '/api/roles/guest/copy', { id: 'kt-readonly', name: '合成·只看知识树' }, asAdmin);
      await api('PUT', '/api/roles/kt-readonly', { permissions: [{ actions: ['knowledge-tree.read'] }] }, asAdmin);
      await api('POST', '/api/roles/kt-readonly/approve', {}, asAdmin);
      const db = new DatabaseSync(join(dataDir, 'workbench-market.db'), { timeout: 5000 });
      const now = Date.now(), pid = 'user:kt-readonly';
      db.prepare("INSERT INTO principals (id, id_key, kind, display_name, status, owner) VALUES (?, ?, 'person', '只看的人', 'active', '')").run(pid, pid);
      const grant = (role, source, end) => {
        const g = db.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?, ?, '*', NULL, 'test', 'draft', 'admin', ?, ?, ?) RETURNING id").get(pid, role, now, now, source);
        db.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(now, g.id);
        db.prepare("UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?").run(now, g.id);
        if (end) db.prepare("UPDATE grants SET status = 'revoked', updated_at = ? WHERE id = ?").run(now, g.id);
      };
      grant('member', 'migration', true);
      grant('kt-readonly', 'manual', false);
      db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run(pid, sessionId);
      db.close();
    },
    /** 把会话绑给一个人，给他一个现成的角色 */
    bind: (sessionId, pid, name, role) => {
      const db = new DatabaseSync(join(dataDir, 'workbench-market.db'), { timeout: 5000 }), now = Date.now();
      db.prepare("INSERT INTO principals (id, id_key, kind, display_name, status, owner) VALUES (?, ?, 'person', ?, 'active', '')").run(pid, pid, name);
      const g = db.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, status, created_by, created_at, updated_at, source) VALUES (?, ?, '*', NULL, 'test', 'draft', 'admin', ?, ?, 'manual') RETURNING id").get(pid, role, now, now);
      db.prepare("UPDATE grants SET status = 'pending', updated_at = ? WHERE id = ?").run(now, g.id);
      db.prepare("UPDATE grants SET status = 'active', approved_by = 'admin', updated_at = ? WHERE id = ?").run(now, g.id);
      db.prepare('UPDATE mcp_sessions SET is_system = 0, responsible_principal = ? WHERE id = ?').run(pid, sessionId);
      db.close();
    },
    /** 直接看一眼库（只有接口看不出来的才用） */
    inDb: (run) => { const db = new DatabaseSync(join(dataDir, 'workbench-market.db'), { timeout: 5000 }); try { return run(db); } finally { db.close(); } },
    log: () => log,
    stop: async () => { child.kill('SIGTERM'); await ended(child); },
  };
}
