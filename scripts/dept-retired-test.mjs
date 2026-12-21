#!/usr/bin/env node
// ci-suite: identity
/**
 * 部门清退（属主 2026-12-21，docs/domains-step1.md 第六之二节）。隔离实例（NODE_ENV=test，假的登录提供方）。
 * 先在空库上起一次（建好表、认出几个人）再停掉，往库里补上清退前的老样子：部门三张表（照清退前的建表语句）、同名领域 sales、
 * 没结束和已结束的 dept: 授予、待确认的部门负责人提议。然后用新代码起第二次，就是一次升级。
 *
 *   U1 升级：三张部门表的全部行进了只读存档（subject = departments，行数、摘要对得上）；随后三张表删掉（2c：删之前核对存档，
 *      内容和最新一份一样就不重复存）
 *   U2 升级：没结束（草稿、待核、生效）的 dept: 授予都撤了，每条一行留痕（理由「领域迁移收尾」，system:migration）；
 *      已经结束的、别的范围的（area:、*）一条不动、不多留痕
 *   U3 升级时还待确认的部门负责人提议：启动那一轮判失效，原因「部门已清退」
 *   U4 再起一次：存档还是一行、不再撤、不多留痕，三张表还是没有
 *   U5 存档只增不改：改、删、同号覆盖都被库拦下
 *   U6 三张表又出现、内容和存档不一样（比如退回过上一版的代码又写过）：先补存一份（第一份原样），再删表，不丢行
 *   U7 三张表又出现、但都是空的（退回上一版的代码时它照自己的建表语句建回来的）：没东西可丢，直接删、不补存
 *   A1 部门接口整组没了：读、写（本机命令行，鉴权最宽的一档）都是 404；「部门迁成领域」接口也是 404，领域清单的 can 里没有 migrate
 *   A2 [red-line:dept-scope-closed] dept: 授予：新起草 422 dept_scope_closed；库里剩下的草稿提交、待核放行也是 422
 *   A3 判定不认 dept: 授予：库里留着一条生效的 dept-member（dept:sales），按 dept:sales 问台的动作照样不放行；
 *      同一个范围上持 area-member（area:sales）的人放行（领域 sales 在、没撤）
 *   A4 新收进来的部门负责人提议（库里直接写的）：属主确认 410 dept_lead_retired，提议仍待确认，列表上 can_approve 是假；属主能驳回清掉
 *   A5 设置向导带 dept_leads：400 dept_leads_closed，什么都不落
 *   A6 红线 dept-scope-closed 换成「部门已清退」那一版，「部门负责人字段」那条没了；启动自检有 market.departments.gone（404，通过）
 *   A7 dept-lead 预设删了（2c）：起草（哪怕带 area: 范围）422 role_unknown；库里留着的生效 dept-lead（area:sales）在领域里触发任务不放行，
 *      同领域持 area-member 的照常放行；复制成叫 dept-lead 的自定义角色 409（已经清退，旧授予会复活）；角色清单里没有它
 *
 *   node scripts/dept-retired-test.mjs
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `dept-retired-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const RETIRE_REASON = '领域迁移收尾';
const DEPT_TABLES = ['departments', 'department_members', 'dept_lead_grants'];
let firstPayload = null;

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

const data = join(OUT, 'data'), home = join(OUT, 'home');
const db = () => new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 10000 });
const sql = (fn) => { const d = db(); try { return fn(d); } finally { d.close(); } };
const one = (q, ...a) => sql((d) => d.prepare(q).get(...a));
const all = (q, ...a) => sql((d) => d.prepare(q).all(...a));
const tableThere = (t) => !!one("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?", t);

/** 清退前的建表语句（照 main 上删之前的 server/src/db.ts 原样抄来）：升级前的老库就是这个样子 */
const OLD_DDL = `
CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  name TEXT NOT NULL CHECK (name <> ''),
  function_code TEXT NOT NULL DEFAULT '',
  lead_principal TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'odoo')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_departments_function_code ON departments (function_code) WHERE function_code <> '';
CREATE TABLE IF NOT EXISTS department_members (
  department_id TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'odoo')),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (department_id, principal_id)
);
CREATE INDEX IF NOT EXISTS idx_department_members_principal ON department_members (principal_id);
CREATE TABLE IF NOT EXISTS dept_lead_grants (
  department_id TEXT PRIMARY KEY,
  grant_id INTEGER NOT NULL,
  principal_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);`;

let child = null, port = 0, base = '';
async function start() {
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on' });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); }); child.stderr.on('data', (d) => { log += String(d); });
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) { try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ } if (!ready) await sleep(200); }
  if (!ready) throw new Error(`实例没起来：${log.trim().split('\n').slice(-5).join(' | ')}`);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 50 && child.exitCode === null; i++) await sleep(100);
  if (child.exitCode === null) child.kill('SIGKILL');
}
/** 不带会话、不带转发头：本机命令行（属主，鉴权最宽的一档）；带会话：远程浏览器里登录的人 */
async function call(method, path, { session, body } = {}) {
  const host = new URL(base).host;
  const h = session ? { 'x-forwarded-for': '192.0.2.73', origin: `http://${host}`, 'sec-fetch-site': 'same-origin', cookie: `session_id=${session}` } : {};
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
  return { status: res.status, json, text };
}
const code = (r) => `${r.status}/${r.json?.code ?? r.json?.error ?? ''}`;

rmSync(OUT, { recursive: true, force: true });
for (const d of [data, home]) mkdirSync(d, { recursive: true });
try {
  // ---- 第一次起：空库建表，认出几个人（主体落库），然后停掉 ----
  await start();
  for (const s of [SESSIONS.alpha, SESSIONS.beta, SESSIONS.strasse]) await call('GET', '/api/auth/viewer', { session: s });
  await stop();
  if (tableThere('departments')) throw new Error('新代码在空库上不该再建 departments');

  // ---- 补上清退前的老样子 ----
  const ids = sql((d) => {
    d.exec(OLD_DDL);
    d.prepare("INSERT INTO departments (id, name, lead_principal, created_at, updated_at) VALUES ('sales', '合成销售', 'user:beta', 1, 1)").run();
    d.prepare("INSERT INTO departments (id, name, created_at, updated_at) VALUES ('legacy', '合成旧部门', 1, 1)").run();
    d.prepare("INSERT INTO department_members (department_id, principal_id, created_by, created_at) VALUES ('sales', 'user:alpha', 'cli', 1)").run();
    d.prepare("INSERT INTO areas (id, name, status, source, created_at, created_by, updated_at, updated_by) VALUES ('sales', '合成销售', 'active', 'department', 1, 'cli', 1, 'cli')").run();
    const grant = (principal, role, scope, to) => {
      // 要过期的那条带一个 0.3 秒后到的期限：库里拦着「过了期限的不能生效」「没到期限的不能标成过期」，等到期了再标（下面）
      const id = Number(d.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, '合成：清退前就有的', 'cli', 1, 1)").run(principal, role, scope, to === 'expired' ? Date.now() + 300 : null).lastInsertRowid);
      if (to !== 'draft') d.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id);
      if (to === 'active' || to === 'revoked' || to === 'expired') d.prepare("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?").run(id);
      if (to === 'revoked') d.prepare("UPDATE grants SET status = 'revoked' WHERE id = ?").run(id);
      return id;
    };
    const out = {
      memberActive: grant('user:alpha', 'dept-member', 'dept:sales', 'active'),
      leadActive: grant('user:beta', 'dept-lead', 'dept:sales', 'active'),
      pending: grant('user:strasse', 'dept-member', 'dept:legacy', 'pending'),
      draft: grant('user:alpha', 'dept-member', 'dept:legacy', 'draft'),
      revokedBefore: grant('user:beta', 'dept-member', 'dept:legacy', 'revoked'),
      expiredBefore: grant('user:strasse', 'dept-member', 'dept:sales', 'expired'),
      areaMember: grant('user:strasse', 'area-member', 'area:sales', 'active'),
      everywhere: grant('user:alpha', 'member', '*', 'active'),
    };
    d.prepare("INSERT INTO dept_lead_grants (department_id, grant_id, principal_id, created_at) VALUES ('sales', ?, 'user:beta', 1)").run(out.leadActive);
    d.prepare("INSERT INTO relation_proposals (id, kind, department_id, principal_id, proposed_by, proposed_at) VALUES (30, 'dept-lead', 'sales', 'user:alpha', 'admin-token', 1)").run();
    return out;
  });
  await sleep(500);
  sql((d) => d.prepare("UPDATE grants SET status = 'expired' WHERE id = ?").run(ids.expiredBefore));
  const readDeptRows = () => sql((d) => ({ departments: d.prepare('SELECT * FROM departments ORDER BY 1').all(), department_members: d.prepare('SELECT * FROM department_members ORDER BY 1').all(), dept_lead_grants: d.prepare('SELECT * FROM dept_lead_grants ORDER BY 1').all() }));
  const deptRows = readDeptRows();
  const eventsBefore = new Map(all('SELECT grant_id, count(*) AS n FROM grant_events GROUP BY grant_id').map((r) => [r.grant_id, r.n]));
  const status = (id) => one('SELECT status FROM grants WHERE id = ?', id)?.status;
  const statusBefore = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, status(id)]));
  check(statusBefore.memberActive === 'active' && statusBefore.pending === 'pending' && statusBefore.draft === 'draft' && statusBefore.revokedBefore === 'revoked'
    && statusBefore.expiredBefore === 'expired' && deptRows.departments.length === 2 && deptRows.department_members.length === 1 && deptRows.dept_lead_grants.length === 1,
  '前置：老库里有两个部门、一个成员、一条负责人记录，dept: 授予生效、待核、草稿、已撤、已过期各有', statusBefore);

  // ---- 第二次起：升级 ----
  await start();

  // U1
  {
    const rows = all('SELECT * FROM retired_archives ORDER BY id');
    const r = rows[0];
    const payload = r ? JSON.parse(r.payload) : null;
    const sha = r ? createHash('sha256').update(r.payload).digest('hex') : '';
    firstPayload = r?.payload ?? null;
    check(rows.length === 1 && r.subject === 'departments' && r.archived_by === 'system:migration' && sha === r.payload_sha256
      && r.row_counts === JSON.stringify({ departments: 2, department_members: 1, dept_lead_grants: 1 })
      && JSON.stringify(payload) === JSON.stringify(deptRows) && DEPT_TABLES.every((t) => !tableThere(t)),
    'U1 升级：三张部门表的全部行进了只读存档（行数、摘要对得上，内容和升级前逐行一样）；随后三张表删掉，存档只有这一份（删之前核对一致，不重复存）', { n: rows.length, subject: r?.subject, counts: r?.row_counts, shaOk: sha === r?.payload_sha256, left: DEPT_TABLES.filter(tableThere) });
  }
  // U2
  const retired = ['memberActive', 'leadActive', 'pending', 'draft'];
  const kept = ['revokedBefore', 'expiredBefore', 'areaMember', 'everywhere'];
  {
    const ev = (id) => all("SELECT event, from_status, to_status, actor, reason FROM grant_events WHERE grant_id = ? ORDER BY seq", id);
    const newEvents = (k) => ev(ids[k]).slice(eventsBefore.get(ids[k]) ?? 0);
    const good = retired.every((k) => {
      const e = newEvents(k);
      return status(ids[k]) === 'revoked' && e.length === 1 && e[0].event === 'revoke' && e[0].from_status === statusBefore[k] && e[0].to_status === 'revoked'
        && e[0].actor === 'system:migration' && e[0].reason === RETIRE_REASON;
    });
    const untouched = kept.every((k) => status(ids[k]) === statusBefore[k] && newEvents(k).length === 0);
    check(good && untouched, 'U2 升级：没结束的 dept: 授予（生效、待核、草稿）都撤了，各一行留痕「领域迁移收尾」；已撤、已过期、area:、* 的一条不动、不多留痕',
      Object.fromEntries([...retired, ...kept].map((k) => [k, [status(ids[k]), newEvents(k).map((e) => `${e.event}:${e.reason}`)]])));
  }
  // U3
  {
    let p = null;
    for (let i = 0; i < 50 && !p; i++) { p = (await call('GET', '/api/relations/proposals')).json?.proposals?.find((x) => x.id === 30 && x.outcome === 'expired') ?? null; if (!p) await sleep(100); }
    check(p?.outcome === 'expired' && p?.outcome_reason === '部门已清退' && p?.can_approve === false,
      'U3 升级时还待确认的部门负责人提议：启动那一轮判失效，原因「部门已清退」', p);
  }

  // A1
  {
    const got = {
      list: code(await call('GET', '/api/departments')), one: code(await call('GET', '/api/departments/sales')), of: code(await call('GET', '/api/departments/of/user:beta')),
      put: code(await call('PUT', '/api/departments/sales', { body: { name: '合成销售' } })), del: code(await call('DELETE', '/api/departments/sales')),
      addMember: code(await call('PUT', '/api/departments/sales/members/user:alpha')), migrate: code(await call('POST', '/api/areas/migrate')),
    };
    const can = (await call('GET', '/api/areas')).json?.can ?? null;
    check(Object.values(got).every((c) => c.startsWith('404/')) && can && !('migrate' in can) && can.create === true,
      'A1 部门接口整组没了：读、写（本机命令行）都是 404；「部门迁成领域」接口 404，领域清单的 can 里没有 migrate', { got, can });
  }
  // A2
  {
    const fresh = await call('POST', '/api/grants', { body: { principal: 'user:beta', role: 'dept-member', scope: 'dept:sales', reason: '合成' } });
    const leftover = sql((d) => {
      const mk = (to) => {
        const id = Number(d.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES ('user:beta', 'dept-member', 'dept:legacy', NULL, '合成：升级后才写进来的', 'cli', 2, 2)").run().lastInsertRowid);
        if (to === 'pending') d.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id);
        return id;
      };
      return { draft: mk('draft'), pending: mk('pending') };
    });
    const sub = await call('POST', `/api/grants/${leftover.draft}/submit`);
    const app = await call('POST', `/api/grants/${leftover.pending}/approve`);
    check(code(fresh) === '422/dept_scope_closed' && code(sub) === '422/dept_scope_closed' && code(app) === '422/dept_scope_closed'
      && status(leftover.draft) === 'draft' && status(leftover.pending) === 'pending',
    'A2 [red-line:dept-scope-closed] dept: 授予：新起草、库里剩下的草稿提交、待核放行都是 422 dept_scope_closed，状态不变', { fresh: code(fresh), sub: code(sub), app: code(app) });
  }
  // A3
  {
    sql((d) => {
      const id = Number(d.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES ('user:beta', 'dept-member', 'dept:sales', NULL, '合成：漏撤的', 'cli', 2, 2)").run().lastInsertRowid);
      d.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id); d.prepare("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?").run(id);
    });
    const ask = async (who) => (await call('GET', `/api/principals/${who}/access?action=bench-store.dataset-list&scope=dept:sales`)).json?.decision ?? null;
    const beta = await ask('user:beta'), strasse = await ask('user:strasse');
    check(beta?.verdict === 'deny' && strasse?.verdict === 'allow',
      'A3 判定不认 dept: 授予：持生效 dept-member（dept:sales）的人按 dept:sales 问台的动作不放行；持 area-member（area:sales）的人放行', { beta, strasse });
  }
  // A4
  {
    sql((d) => d.prepare("INSERT INTO relation_proposals (id, kind, department_id, principal_id, proposed_by, proposed_at) VALUES (31, 'dept-lead', 'sales', 'user:strasse', 'admin-token', ?)").run(Date.now()));
    const r = await call('POST', '/api/relations/proposals/31/approve');
    const p = (await call('GET', '/api/relations/proposals')).json?.proposals?.find((x) => x.id === 31);
    const pending = one('SELECT status FROM relation_proposals WHERE id = 31')?.status;
    const rej = await call('POST', '/api/relations/proposals/31/reject', { body: { reason: '合成：清掉' } });
    check(code(r) === '410/dept_lead_retired' && pending === 'pending' && p?.can_approve === false && p?.can_reject === true
      && rej.status === 200 && one('SELECT status FROM relation_proposals WHERE id = 31')?.status === 'rejected',
    'A4 新收进来的部门负责人提议：属主确认 410 dept_lead_retired，提议仍待确认，列表上 can_approve 是假；属主能驳回把它清掉', { r: code(r), pending, p: p && { outcome: p.outcome, can_approve: p.can_approve, can_reject: p.can_reject }, rej: code(rej) });
  }
  // A5
  {
    const runs = () => Number(one('SELECT count(*) AS n FROM setup_wizard_runs').n);
    const before = runs();
    const r = await call('POST', '/api/setup/wizard', { body: { shape: 'standard', assignments: { dept_leads: [{ principal: 'user:beta', department: 'sales' }] } } });
    check(code(r) === '400/dept_leads_closed' && runs() === before, 'A5 设置向导带 dept_leads：400 dept_leads_closed，什么都不落', code(r));
  }
  // A6
  {
    const lines = (await call('GET', '/api/access/red-lines')).json?.red_lines ?? [];
    const red = lines.find((x) => x.id === 'dept-scope-closed');
    const row = ((await call('GET', '/api/health')).json?.self_probe?.rows ?? []).find((x) => x.id === 'market.departments.gone');
    check(red?.title === '部门已清退，不再发部门范围的授予' && !lines.some((x) => x.id === 'dept-lead-field-no-power') && row?.verdict === 'pass' && row?.status === 404,
      'A6 红线 dept-scope-closed 是「部门已清退」那一版，「部门负责人字段」那条没了；启动自检 market.departments.gone 404 通过', { red: red?.title, row });
  }

  // A7（2c）：dept-lead 预设删了
  {
    const drafted = await call('POST', '/api/grants', { body: { principal: 'user:strasse', role: 'dept-lead', scope: 'area:sales', reason: '合成' } });
    const legacy = sql((d) => {
      const id = Number(d.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES ('user:alpha', 'dept-lead', 'area:sales', NULL, '合成：清退前留下的', 'cli', 2, 2)").run().lastInsertRowid);
      d.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id); d.prepare("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?").run(id);
      return id;
    });
    // 在领域里触发任务（写类，按领域的授予判）：旧代码上 dept-lead 带「写」，漏撤的这条会放行
    const ask = async (who) => (await call('GET', `/api/principals/${who}/access?action=area.trigger&scope=area:sales`)).json?.decision ?? null;
    const alpha = await ask('user:alpha'), strasse = await ask('user:strasse');
    const copy = await call('POST', '/api/roles/member/copy', { body: { id: 'dept-lead', name: '我们的部门负责人' } });
    const roles = (await call('GET', '/api/roles')).json?.roles ?? [];
    check(code(drafted) === '422/role_unknown' && status(legacy) === 'active' && alpha?.verdict === 'deny' && strasse?.verdict === 'allow'
      && copy.status === 409 && /已经清退/.test(copy.json?.error ?? '') && roles.length > 0 && !roles.some((x) => x.id === 'dept-lead'),
      'A7 dept-lead 预设删了：起草（哪怕带 area: 范围）422 role_unknown；库里留着的生效 dept-lead（area:sales）在领域里触发任务不放行，同领域持 area-member 的照常放行；复制成叫 dept-lead 的自定义角色 409（已经清退）；角色清单里没有它',
      { drafted: code(drafted), alpha, strasse, copy: `${copy.status}/${String(copy.json?.error ?? '').slice(0, 40)}`, roles: roles.length });
  }

  // U4：再起一次
  await stop();
  const revokesBefore = Number(one("SELECT count(*) AS n FROM grant_events WHERE reason = ?", RETIRE_REASON).n);
  await start();
  check(Number(one('SELECT count(*) AS n FROM retired_archives').n) === 1 && Number(one("SELECT count(*) AS n FROM grant_events WHERE reason = ?", RETIRE_REASON).n) === revokesBefore
    && revokesBefore === retired.length && DEPT_TABLES.every((t) => !tableThere(t)),
  'U4 再起一次：存档还是一行、不再撤、不多留痕，三张部门表还是没有', { revokesBefore });

  // U5：存档只增不改（库这一层拦）
  {
    const tryRun = (q) => { try { sql((d) => d.prepare(q).run()); return 'ok'; } catch (e) { return String(e?.message ?? e).includes('只增不改') ? 'blocked' : `error:${String(e?.message ?? e).slice(0, 60)}`; } };
    const got = {
      update: tryRun("UPDATE retired_archives SET subject = 'x'"),
      del: tryRun('DELETE FROM retired_archives'),
      replace: tryRun("INSERT OR REPLACE INTO retired_archives (id, subject, archived_at, archived_by, row_counts, payload, payload_sha256) SELECT id, 'x', 0, 'x', '{}', '{}', '' FROM retired_archives LIMIT 1"),
    };
    check(Object.values(got).every((x) => x === 'blocked') && one('SELECT subject FROM retired_archives').subject === 'departments',
      'U5 存档只增不改：改、删、同号覆盖都被库拦下，内容没变', got);
  }

  // U6（2c）：三张表又出现了、内容和存档不一样（比如退回过上一版的代码又往里写过）：先补存一份，再删表，不丢行
  await stop();
  const reborn = sql((d) => {
    d.exec(OLD_DDL);
    d.prepare("INSERT INTO departments (id, name, created_at, updated_at) VALUES ('late', '合成退回后建的', 3, 3)").run();
    d.prepare("INSERT INTO department_members (department_id, principal_id, created_by, created_at) VALUES ('late', 'user:strasse', 'cli', 3)").run();
    return { departments: d.prepare('SELECT * FROM departments ORDER BY 1').all(), department_members: d.prepare('SELECT * FROM department_members ORDER BY 1').all(), dept_lead_grants: d.prepare('SELECT * FROM dept_lead_grants ORDER BY 1').all() };
  });
  const revokes6 = Number(one("SELECT count(*) AS n FROM grant_events WHERE reason = ?", RETIRE_REASON).n);
  await start();
  {
    const rows = all('SELECT * FROM retired_archives ORDER BY id');
    const last = rows[rows.length - 1];
    check(rows.length === 2 && rows[0].payload === firstPayload && last.subject === 'departments' && last.archived_by === 'system:migration'
      && last.payload === JSON.stringify(reborn) && last.payload_sha256 === createHash('sha256').update(last.payload).digest('hex')
      && last.row_counts === JSON.stringify({ departments: 1, department_members: 1, dept_lead_grants: 0 })
      && DEPT_TABLES.every((t) => !tableThere(t)) && Number(one("SELECT count(*) AS n FROM grant_events WHERE reason = ?", RETIRE_REASON).n) === revokes6,
      'U6 三张表又出现、内容和存档不一样：先补存一份（存档两行，第一份原样，最新一份逐行就是表里的），再删表；不多撤授予',
      { n: rows.length, counts: last?.row_counts, left: DEPT_TABLES.filter(tableThere) });
  }

  // U7（2c）：三张表又出现、但都是空的（退回上一版的代码时它照自己的建表语句建回来的）：直接删，不补存
  await stop();
  sql((d) => d.exec(OLD_DDL));
  const recreated = DEPT_TABLES.every(tableThere);
  await start();
  check(recreated && Number(one('SELECT count(*) AS n FROM retired_archives').n) === 2 && DEPT_TABLES.every((t) => !tableThere(t)),
    'U7 三张表又出现、但都是空的：直接删，存档还是两行（不为空表补存）', { recreated, n: Number(one('SELECT count(*) AS n FROM retired_archives').n), left: DEPT_TABLES.filter(tableThere) });
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}`);
} finally {
  await stop();
  rmSync(OUT, { recursive: true, force: true });
}
console.log(`\n${fail ? '✗' : '✓'} 部门清退：${pass} 过、${fail} 不过`);
process.exit(fail ? 1 : 0);
