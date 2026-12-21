#!/usr/bin/env node
// ci-suite: identity
/**
 * 角色声明与授予的对抗组（阶段六 6b，安全面）。真实的 server/src/index.ts，身份来源是假提供方（identity-fake-provider.mjs），
 * 只在 127.0.0.1 上，不访问任何外部系统。库里的规则另用一个旁路连接直接改库来验（绕过服务也拦得住）。
 *
 *   一、五种状态之外的迁移全部被拒：库里直接改（25 对逐一试），和经接口走错步
 *   二、自授：起草给自己、放行给自己；库里的约束
 *   三、越级放行：管理员级的授予，口令管理员、不是属主的管理员登录放行都拒；属主（本机命令行、持 owner 授予的人）能放行
 *   四、没有在职责任人的非人主体不能被授予
 *   五、决定类权限不给非人主体：直接带、经 includes 一层层带进来的都拒
 *   六、范围：角色里写的范围要在授予之内；object: 只比相等；写法不对的拒
 *   七、到期自动失效、撤销要理由、每步留痕
 *   八、不是管理员、跨站：接口都拒
 *   九、站内管理员（docs/local-accounts.md P2）：持生效 admin 授予的人管理面放行，旧守卫也认；管理层（management）授予不算管理员
 *   十、角色声明不合格拒绝启动（同名、循环、不存在的包含和动作、类别和范围写法、不认识的键、路径和 JSON）
 *
 *   node scripts/grants-smoke.mjs              测本仓库
 *   node scripts/grants-smoke.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed, scopeGrantRows } from './lib/area-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `grants-smoke-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-grants-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.51' };
const token = { ...REMOTE, 'x-admin-token': ADMIN_TOKEN };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (o) => JSON.stringify(o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

const running = [];
/** 起一个隔离实例；起不来返回 { failed, log } 而不是抛（拒绝启动的那几例要用） */
async function boot(name, extraEnv = {}, { expectFail = false } = {}) {
  const port = await freePort();
  const data = join(OUT, name, 'data'), home = join(OUT, name, 'home'), ext = join(OUT, name, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: ext, ...extraEnv });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + (expectFail ? 20000 : 40000);
  let ready = false;
  while (!ready && Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const waitExit = (ms) => new Promise((r) => { if (exited()) r(); else { const t = setTimeout(r, ms); child.once('exit', () => { clearTimeout(t); r(); }); } });
  const stop = async () => {
    if (!exited()) { child.kill('SIGTERM'); await waitExit(3000); }
    if (!exited()) { child.kill('SIGKILL'); await waitExit(5000); }
  };
  if (!ready) {
    // 拒绝启动要是进程自己退出、退出码非 0、端口从没听过；被我们杀掉的、以 0 退出的都不算
    const selfExit = child.exitCode, listening = await fetch(`${base}/api/health`).then(() => true, () => false);
    await stop();
    if (expectFail) return { failed: true, code: selfExit, refused: selfExit !== null && selfExit !== 0 && !listening, log };
    throw new Error(`隔离实例 ${name} 没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`); }
  if (expectFail) { await stop(); return { failed: false, log }; }
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    try {
      const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      return { status: res.status, text, json };
    } catch (e) { return { status: 0, text: String(e?.name ?? e), json: null }; }
  };
  const srv = { name, base, host: new URL(base).host, data, stop, call, log: () => log, db: () => new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 }) };
  running.push(srv);
  return srv;
}

const rolesFile = (name, doc) => { const f = join(OUT, `${name}.json`); mkdirSync(OUT, { recursive: true }); writeFileSync(f, typeof doc === 'string' ? doc : JSON.stringify(doc)); return f; };

try {
  // 外部声明文件：几个测试用的组织角色（合法的）
  const goodRoles = rolesFile('good', { roles: [
    { id: 'dept-member', name: '部门成员', permissions: [{ kinds: ['read', 'write'] }] },
    // 业务负责人：读、写、拍板，范围由授予给（和清退前的内置预设 dept-lead 同一个形状；那个预设随部门清退删了，这里用组织角色顶上）
    { id: 'biz-lead', name: '业务负责人', permissions: [{ kinds: ['read', 'write', 'decide'] }] },
    { id: 'mid', name: '中间层', includes: ['biz-lead'], permissions: [] },
    { id: 'deep', name: '最外层', includes: ['mid'], permissions: [{ actions: ['workbench_list'] }] },
    { id: 'scoped', name: '只在甲域', permissions: [{ kinds: ['read'], scope: 'domain:a' }] },
    { id: 'obj', name: '观测层对象', permissions: [{ kinds: ['read'], scope: 'object:stage-7f' }] },
    { id: 'cfg', name: '配置员', permissions: [{ kinds: ['admin'] }] },
    // 按 HTTP 服务登记的动作写的权限：动作清单里要有，类别从清单里取
    { id: 'viewer', name: '只看台', permissions: [{ actions: ['workbench.list', 'workbench.read', 'attention.read'] }] },
    { id: 'approver', name: '审批变更', permissions: [{ actions: ['change-request.approve'] }] },
    { id: 'deactivator', name: '停用主体', permissions: [{ actions: ['principal.disable'] }] },
  ] });
  const srv = await boot('main', { WM_ROLES_FILE: goodRoles });
  const db = srv.db();
  // 让假提供方认出的人进主体表；再放几个非人的主体（有责任人的、责任人不存在的）
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  db.exec("INSERT INTO principals (id, id_key, kind, display_name, owner) VALUES ('seat:bot', 'seat:bot', 'seat', '合成席位', 'user:alpha'), ('seat:orphan', 'seat:orphan', 'seat', '没人管的席位', 'user:nobody')");
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const asRoot = { headers: { ...REMOTE, ...same }, session: SESSIONS.admin }; // 管理员登录（root-admin 只持 admin 授予：系统管理员），不是属主
  const draft = (body, who = {}) => srv.call('POST', '/api/grants', { body: { scope: '*', reason: '合成：对抗例', ...body }, ...who });
  const step = (id, s, who = {}, body) => srv.call('POST', `/api/grants/${id}/${s}`, { ...who, ...(body ? { body } : {}) });
  /** 本机命令行（属主）走完起草→提交→放行 */
  const activate = async (body) => { const d = await draft(body); await step(d.json?.grant?.id, 'submit'); const a = await step(d.json?.grant?.id, 'approve'); return { id: d.json?.grant?.id, d, a }; };

  // ---------- 对照：一条授予正常走完 ----------
  {
    const d = await draft({ principal: 'user:alpha', role: 'member' }, { headers: token });
    const s = await step(d.json?.grant?.id, 'submit', { headers: token });
    // 两人制（docs/local-accounts.md 第 5 节）：给业务数据的授予，起草、提交的人不能自己放行——口令自己放行 403，另一位（属主，本机命令行）放行
    const self = await step(d.json?.grant?.id, 'approve', { headers: token });
    const a = await step(d.json?.grant?.id, 'approve', {});
    const one = await srv.call('GET', `/api/grants/${d.json?.grant?.id}`, { headers: token });
    const ev = one.json?.grant?.events?.map((e) => `${e.event}:${e.from_status}->${e.to_status}:${e.actor}`);
    check(d.status === 201 && s.status === 200 && self.status === 403 && self.json?.error === 'drafter_cannot_approve' && a.status === 200 && a.json?.grant?.status === 'active' && a.json.grant.approved_by === 'cli'
      && show(ev) === show(['draft:null->draft:admin-token', 'submit:draft->pending:admin-token', 'approve:pending->active:cli']),
      '对照：口令管理员给成员角色——起草 201、提交；口令自己放行 403（两人制），另一位放行生效；每一步留一行痕', show({ d: d.status, s: s.status, self: [self.status, self.json?.error], a: a.status, ev }));
  }

  // ---------- 一、五种状态之外的迁移 ----------
  {
    // 经接口走错步
    const d = await draft({ principal: 'user:beta', role: 'member' });
    const id = d.json?.grant?.id;
    const r1 = await step(id, 'approve'); // 草稿直接放行
    await step(id, 'submit');
    const r2 = await step(id, 'submit'); // 待核再提交
    await step(id, 'approve');
    const r3 = await step(id, 'approve'); // 生效再放行
    const r4 = await step(id, 'submit'); // 生效再提交
    await step(id, 'revoke', {}, { reason: '合成：收回' });
    const r5 = await step(id, 'revoke', {}, { reason: '再撤一次' }); // 撤销了再撤
    const r6 = await step(id, 'submit'); // 撤销了再提交
    const r7 = await step(id, 'approve'); // 撤销了再放行
    const codes = [r1, r2, r3, r4, r5, r6, r7].map((r) => r.status);
    check(codes.every((c) => c === 409), '经接口走错步（草稿直接放行、重复提交、重复放行、撤销之后再动）：都 409', show(codes));

    // 库里直接改：25 对逐一试。每一对用一条新授予，先按合法的路走到起点
    const STATES = ['draft', 'pending', 'active', 'revoked', 'expired'];
    const allowed = new Set(['draft>pending', 'draft>revoked', 'pending>active', 'pending>revoked', 'active>revoked', 'active>expired']);
    const now = () => Date.now();
    let seq = 0;
    const fresh = (status, expires = null) => {
      const id = Number(db.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at) VALUES ('user:beta', 'member', '*', ?, ?, 'cli', ?, ?)").run(expires, `直改 ${++seq}`, now(), now()).lastInsertRowid);
      const go = (to, extra = '') => db.prepare(`UPDATE grants SET status = ?${extra} WHERE id = ?`).run(to, id);
      if (status === 'pending' || status === 'active' || status === 'expired') go('pending');
      if (status === 'active' || status === 'expired') go('active', ", approved_by = 'cli'");
      if (status === 'revoked') go('revoked');
      return id;
    };
    // 「过期」的起点和「生效→过期」那一对要真的到期：期限设在 1.5 秒之后，放行之后等它过
    const dueIds = {};
    for (const from of ['expired', 'active']) dueIds[from] = fresh('active', now() + 1500);
    await sleep(1700);
    db.prepare("UPDATE grants SET status = 'expired' WHERE id = ?").run(dueIds.expired);
    const wrong = [];
    for (const from of STATES) for (const to of STATES) {
      if (from === to) continue;
      const id = from === 'active' && to === 'expired' ? dueIds.active : from === 'expired' ? fresh('active', now() + 1500) : fresh(from);
      if (from === 'expired') { await sleep(1600); db.prepare("UPDATE grants SET status = 'expired' WHERE id = ?").run(id); }
      let ok = true;
      try { db.prepare(`UPDATE grants SET status = ?${to === 'active' ? ", approved_by = 'cli'" : ''} WHERE id = ?`).run(to, id); } catch { ok = false; }
      if (ok !== allowed.has(`${from}>${to}`)) wrong.push(`${from}>${to}:${ok ? '放过了' : '拦了'}`);
    }
    check(wrong.length === 0, '库里直接改状态：20 对不同状态之间，只有 草稿→待核/撤销、待核→生效/撤销、生效→撤销/过期 这 6 对能过，其余 14 对都拦', show(wrong));

    const blocked = (sql, ...a) => { try { db.prepare(sql).run(...a); return false; } catch { return true; } };
    const someId = fresh('active');
    const notDue = fresh('active', now() + 3600_000);
    const pend = fresh('pending', now() - 1000);
    const dbRules = {
      insertActive: blocked("INSERT INTO grants (principal_id, role, scope, reason, status, created_by, approved_by, created_at, updated_at) VALUES ('user:beta', 'member', '*', 'x', 'active', 'cli', 'cli', 1, 1)"),
      deleteRow: blocked('DELETE FROM grants WHERE id = ?', someId),
      changeRole: blocked("UPDATE grants SET role = 'owner' WHERE id = ?", someId),
      changeScope: blocked("UPDATE grants SET scope = 'domain:x' WHERE id = ?", someId),
      changePrincipal: blocked("UPDATE grants SET principal_id = 'user:alpha' WHERE id = ?", someId),
      changeExpiry: blocked('UPDATE grants SET expires_at = 1 WHERE id = ?', someId),
      approverLater: blocked("UPDATE grants SET approved_by = 'someone' WHERE id = ?", someId),
      activateNoApprover: blocked("UPDATE grants SET status = 'active' WHERE id = ?", fresh('pending')),
      expireNotDue: blocked("UPDATE grants SET status = 'expired' WHERE id = ?", notDue),
      activateExpired: blocked("UPDATE grants SET status = 'active', approved_by = 'cli' WHERE id = ?", pend),
      eventUpdate: blocked("UPDATE grant_events SET actor = 'x' WHERE seq = (SELECT MIN(seq) FROM grant_events)"),
      eventDelete: blocked('DELETE FROM grant_events WHERE seq = (SELECT MIN(seq) FROM grant_events)'),
    };
    const leaks = Object.entries(dbRules).filter(([, v]) => !v).map(([k]) => k);
    check(leaks.length === 0, '库里的其他规则：不能直接建生效的、不能删、主体角色范围期限建好不能改、放行人只在放行那一步写、生效要有放行人、没到期不能标过期、过了期限不能生效、留痕只增不改', show(leaks));
  }

  // ---------- 二、自授 ----------
  {
    const own = await draft({ principal: 'user:root-admin', role: 'member' }, asRoot);
    const d = await draft({ principal: 'user:root-admin', role: 'member' }); // 本机命令行起草给 root-admin
    await step(d.json?.grant?.id, 'submit');
    const selfApprove = await step(d.json?.grant?.id, 'approve', asRoot);
    const ctl = await step(d.json?.grant?.id, 'approve'); // 对照：别人（本机命令行）放行
    const d2 = await draft({ principal: 'user:root-admin', role: 'member' });
    const selfSubmit = await step(d2.json?.grant?.id, 'submit', asRoot);
    let dbSelf = false;
    try { db.prepare("INSERT INTO grants (principal_id, role, scope, reason, created_by, created_by_principal, created_at, updated_at) VALUES ('user:alpha', 'member', '*', 'x', 'odoo:alpha', 'user:alpha', 1, 1)").run(); } catch { dbSelf = true; }
    check(own.status === 403 && own.json?.error === 'self_grant' && selfApprove.status === 403 && selfApprove.json?.error === 'self_grant' && selfSubmit.status === 403
      && ctl.status === 200 && dbSelf,
      '自授：起草给自己、提交给自己的、放行给自己的都 403；库里的约束也拦（起草人就是被授予的主体）；对照：别人放行 200 [red-line:no-self-grant]', show({ own: own.status, selfApprove: selfApprove.status, selfSubmit: selfSubmit.status, ctl: ctl.status, dbSelf }));
  }

  // ---------- 三、越级放行 ----------
  {
    const levels = {};
    for (const role of ['admin', 'owner', 'cfg']) {
      const d = await draft({ principal: 'user:beta', role }, { headers: token });
      await step(d.json?.grant?.id, 'submit', { headers: token });
      levels[role] = { id: d.json?.grant?.id, byToken: (await step(d.json?.grant?.id, 'approve', { headers: token })).status, byAdminLogin: (await step(d.json?.grant?.id, 'approve', asRoot)).status };
    }
    // 属主：本机命令行放行 admin 那一条；再给 root-admin 一个 owner 授予之后，它能放行 cfg 那一条
    const byCli = await step(levels.admin.id, 'approve');
    const owner = await activate({ principal: 'user:root-admin', role: 'owner' });
    const byOwner = await step(levels.cfg.id, 'approve', asRoot);
    check(Object.values(levels).every((l) => l.byToken === 403 && l.byAdminLogin === 403) && byCli.status === 200 && owner.a.status === 200 && byOwner.status === 200,
      '越级放行：管理员级的授予（admin、owner、带管理类权限的组织角色）口令管理员、不是属主的管理员登录放行都 403；对照：本机命令行放行 200，持 owner 授予的人放行 200 [red-line:owner-approves-admin-grants]',
      show({ levels, byCli: byCli.status, owner: owner.a.status, byOwner: byOwner.status }));
    // 收回 root-admin 的 owner：之后它就不是属主了，再放行管理员级的授予要被拒
    const revoked = await step(owner.id, 'revoke', {}, { reason: '合成：收回' });
    const again = await draft({ principal: 'user:beta', role: 'admin' }, { headers: token });
    await step(again.json?.grant?.id, 'submit', { headers: token });
    const afterRevoke = await step(again.json?.grant?.id, 'approve', asRoot);
    check(revoked.status === 200 && afterRevoke.status === 403 && afterRevoke.json?.error === 'owner_required',
      '属主身份跟着授予走：owner 授予撤销之后，同一个人再放行管理员级的授予 403', show({ revoked: revoked.status, afterRevoke: afterRevoke.status }));
  }

  // ---------- 三之二、属主身份看期限：owner 授予一过期立即不是属主（不等周期任务标过期） ----------
  {
    const pending = await draft({ principal: 'user:beta', role: 'admin' }, { headers: token });
    await step(pending.json?.grant?.id, 'submit', { headers: token });
    const d = await draft({ principal: 'user:root-admin', role: 'owner', expires_at: Date.now() + 1500 });
    await step(d.json?.grant?.id, 'submit');
    const a = await step(d.json?.grant?.id, 'approve');
    await sleep(1700);
    // 中间不列授予（列的时候会顺手把到期的标成过期，那就测不到「现比期限」了）
    const after = await step(pending.json?.grant?.id, 'approve', asRoot);
    const one = await srv.call('GET', `/api/grants/${d.json?.grant?.id}`, { headers: token });
    check(a.status === 200 && after.status === 403 && after.json?.error === 'owner_required' && one.json?.grant?.status === 'active',
      '属主身份现比期限：owner 授予过了期限（库里还标着生效）就立即不是属主，放行管理员级的授予 403', show({ approveOwner: a.status, after: after.status, stillMarked: one.json?.grant?.status }));
  }
  // ---------- 三之三、带浏览器标记的本机请求不算本机命令行（不是属主，也不是管理员） ----------
  {
    const local = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
    const list = await srv.call('GET', '/api/grants', { headers: local });
    const roles = await srv.call('GET', '/api/roles', { headers: { 'sec-fetch-site': 'same-origin' } });
    const one = await srv.call('GET', '/api/grants/1', { headers: { origin: 'http://attacker.invalid' } });
    const cli = await srv.call('GET', '/api/grants');
    check(list.status === 401 && roles.status === 403 && one.status === 403 && cli.status === 200,
      '本机浏览器（带 Origin 或 Sec-Fetch-Site）不带口令：列授予 401（没登录；L19 起授予的读认登录的人）、看角色 403、跨站看一条 403；对照：本机命令行 200', show({ list: list.status, roles: roles.status, one: one.status, cli: cli.status }));
  }

  // ---------- 三之四、放行分三档：带业务写的要管理层或属主，带业务拍板的要属主；管理口令、只有系统管理员身份的放行不了 ----------
  {
    db.exec("INSERT INTO principals (id, id_key, kind, display_name) VALUES ('user:gamma', 'user:gamma', 'person', '合成：被授的人')");
    const verdicts = async () => {
      const out = {};
      for (const a of ['work-item.read', 'sop-run.assign']) out[a] = (await srv.call('GET', `/api/principals/user:gamma/access?action=${a}`, { headers: token })).json?.decision?.verdict;
      return out;
    };
    const pending = async (role, principal = 'user:gamma', who = { headers: token }) => {
      const d = await draft({ principal, role }, who);
      await step(d.json?.grant?.id, 'submit', who);
      return d.json?.grant?.id;
    };
    const state = async (id) => (await srv.call('GET', `/api/grants/${id}`, { headers: token })).json?.grant?.status;
    const tried = (r) => `${r.status}:${r.json?.error ?? r.json?.grant?.status}`;
    // 每次放行之前，同一个人先读这条授予的 can_approve：说能就要放行成功，说不能就要被拒、代码一致（页面照它显示，规则只在服务端一份）
    const agree = [];
    const approve = async (id, who) => {
      const read = await srv.call('GET', `/api/grants/${id}`, who);
      const seen = read.json?.grant ?? {};
      const r = await step(id, 'approve', who);
      // 读不到这一条的人（不是管理员、又放行不了）：单条 404、放行也是和不存在一样的 404，两边一致
      const hidden = read.status === 404 && r.status === 404 && r.json?.error === 'grant_missing';
      agree.push({ id, can: seen.can_approve, denied: hidden ? 'hidden' : seen.approve_denied, text: seen.approve_denied_text, got: tried(r), ok: hidden || (seen.can_approve === (r.status === 200) && (r.status === 200 || seen.approve_denied === r.json?.error)) });
      return r;
    };
    // 验收实测的三条：管理口令起草、提交、放行，范围全部
    const dm = await pending('dept-member'), dl = await pending('biz-lead'), mg = await pending('management');
    const byToken = { dm: tried(await approve(dm, { headers: token })), dl: tried(await approve(dl, { headers: token })), mg: tried(await approve(mg, { headers: token })) };
    const byAdmin = { dm: tried(await approve(dm, asRoot)), dl: tried(await approve(dl, asRoot)), mg: tried(await approve(mg, asRoot)) };
    const states = [await state(dm), await state(dl), await state(mg)];
    const before = await verdicts();
    const ai = await pending('ai-staff', 'seat:bot');
    const aiByToken = tried(await approve(ai, { headers: token }));
    // 普通员工（给业务数据的第一档）：系统管理员放行不了；口令自己起草提交的，口令自己放行也不行（两人制）；属主（本机命令行）放行照常
    const mem = await pending('member', 'user:gamma');
    const memByAdmin = tried(await approve(mem, asRoot));
    const memByTokenSelf = tried(await approve(mem, { headers: token }));
    const memByOwner = tried(await approve(mem, {}));
    const msgs = { business: (await approve(dm, asRoot)).json?.message, owner: (await approve(mg, asRoot)).json?.message };
    check(show(byToken) === show({ dm: '403:business_approval_required', dl: '403:owner_required', mg: '403:owner_required' })
      && show(byAdmin) === show(byToken) && show(states) === show(['pending', 'pending', 'pending'])
      && before['work-item.read'] !== 'allow' && before['sop-run.assign'] !== 'allow'
      && aiByToken === '403:business_approval_required' && memByAdmin === '403:system_admin_business_grant' && memByTokenSelf === '403:drafter_cannot_approve' && memByOwner === '200:active'
      && msgs.business?.includes('要管理层或属主放行') && msgs.owner?.includes('带业务的拍板，只有属主能放行'),
      '三档放行：部门成员（带业务写）、部门负责人和管理层（带业务拍板）以范围全部授给人，管理口令、只有系统管理员身份的登录放行都 403，全部停在待核，被授的人这时事项的读写都拿不到；给席位的 AI 员工同样；普通员工：系统管理员放行不了、口令起草的口令自己放行不了，由属主放行（两人制）；对照：普通员工由另一位管理员放行 200（两人制） [red-line:business-grants-business-approval]',
      show({ byToken, byAdmin, states, before, aiByToken, memByAdmin, memByTokenSelf, memByOwner, msgs }));
    // 不能放行授给自己的（root-admin 这时还是系统管理员、读得到）：授予的各项核对在档位之前，先回 self_grant
    const selfG = await pending('dept-member', 'user:root-admin');
    await approve(selfG, asRoot);
    const listed = (await srv.call('GET', '/api/grants?status=pending', asRoot)).json?.grants?.find((g) => g.id === selfG);
    // 业务侧：root-admin 先起草一条第二档（这时还是系统管理员，能起草），再收回他的 admin 授予、给一个管理层授予（本机命令行放行）。
    // 他现在是业务侧的普通人：能放行第二档，第三档仍不行（读不到这一条，和不存在一样 404）；自己起草的第二档也不行
    const own = await pending('ai-staff', 'seat:bot', asRoot);
    const sysGrants = ((await srv.call('GET', '/api/grants?principal=user:root-admin&status=active', {})).json?.grants ?? []).filter((g) => g.role === 'admin');
    for (const g of sysGrants) await step(g.id, 'revoke', {}, { reason: '合成：改成业务侧' });
    const mgmt = await activate({ principal: 'user:root-admin', role: 'management' });
    const byMgmt = { dm: tried(await approve(dm, asRoot)), dl: tried(await approve(dl, asRoot)), mg: tried(await approve(mg, asRoot)) };
    const ownByMgmt = tried(await approve(own, asRoot));
    const aiByMgmt = tried(await approve(ai, asRoot));
    check(show(byMgmt) === show({ dm: '200:active', dl: '404:grant_missing', mg: '404:grant_missing' })
      && ownByMgmt === '404:grant_missing' && aiByMgmt === '200:active' && mgmt.a.status === 200 && sysGrants.length === 1,
      '业务侧放行：持管理层授予的人放行带业务写的 200，放行带业务拍板的（部门负责人、管理层）不行——管理层不能再造管理层（他读不到这一条，404）；自己起草的第二档放行不了，别人起草的能',
      show({ mgmt: mgmt.a.status, byMgmt, ownByMgmt, aiByMgmt, sysGrants: sysGrants.length }));
    // 属主（本机命令行）放行第三档；之后被授的人才有业务读写
    const byOwner = { dl: tried(await approve(dl, {})), mg: tried(await approve(mg, {})) };
    const after = await verdicts();
    const roles = (await srv.call('GET', '/api/roles', { headers: token })).json?.roles ?? [];
    const ap = Object.fromEntries(roles.filter((r) => ['dept-member', 'biz-lead', 'ai-staff', 'member', 'guest', 'admin', 'management'].includes(r.id)).map((r) => [r.id, `${r.approval}:${r.approval_text}`]).sort(([x], [y]) => (x < y ? -1 : 1)));
    check(show(byOwner) === show({ dl: '200:active', mg: '200:active' }) && after['work-item.read'] === 'allow' && after['sop-run.assign'] === 'allow'
      && show(ap) === show({ admin: 'owner:只有属主能放行', 'ai-staff': 'business:要管理层或属主放行', 'biz-lead': 'owner:只有属主能放行', 'dept-member': 'business:要管理层或属主放行', guest: 'admin:管理员即可放行', management: 'owner:只有属主能放行', member: 'admin:管理员即可放行' }),
      '属主放行带业务拍板的 200，之后被授的人才有事项的读写；角色清单给出每个角色是哪一档和说法（页面照着显示） [red-line:business-decide-grants-owner-approval]',
      show({ byOwner, after, ap }));
    // can_approve 和放行接口一致：三档、口令、自己起草的、不能放行授给自己的，各至少一例
    const kinds = new Set(agree.map((a) => (a.can ? 'ok' : a.denied)));
    check(agree.every((a) => a.ok) && ['ok', 'owner_required', 'business_approval_required', 'drafter_cannot_approve', 'self_grant'].every((k) => kinds.has(k))
      && agree.some((a) => a.can && a.got === '200:active' && a.id === mem) && agree.find((a) => a.denied === 'business_approval_required')?.text === '要管理层或属主放行'
      && agree.find((a) => a.denied === 'owner_required')?.text === '只有属主能放行' && agree.find((a) => a.denied === 'self_grant')?.text === '不能放行授给自己的'
      && listed?.can_approve === false && listed.approve_denied === 'self_grant',
      '授予的 can_approve 和放行接口一致：说能的放行都成功，说不能的都被拒且代码相同（三档、管理口令、自己起草的、授给自己的各有例子）；列表也带这三个字段，说法照服务端',
      show({ mismatch: agree.filter((a) => !a.ok), kinds: [...kinds], listed: listed && { can: listed.can_approve, denied: listed.approve_denied } }));
    for (const id of [mgmt.id, dm, dl, mg, ai, mem, own, selfG]) await step(id, 'revoke', {}, { reason: '合成：收回' });
  }

  // ---------- 三之四·二、管理面上只认属主的事：管理员登录（不是属主）做不了 ----------
  {
    const byRoot = await srv.call('POST', '/api/grants/revoke-migration', { headers: token, body: { reason: '合成：管理口令试整批撤销' } });
    check(byRoot.status === 403 && byRoot.json?.error === 'owner_required', '迁移出来的授予整批撤销只认属主：管理口令（是管理员、不是属主）403 owner_required', show({ status: byRoot.status, body: byRoot.json }));
    // root-admin 的 admin 授予上面已经收回：这里另给 beta 一条 admin 授予（本机命令行放行），用 beta 的会话试，试完收回
    const sysG = await activate({ principal: 'user:beta', role: 'admin' });
    const sysActive = ((await srv.call('GET', '/api/grants?principal=user:beta&status=active')).json?.grants ?? []).map((g) => g.role);
    const bySys = await srv.call('POST', '/api/grants/revoke-migration', { headers: { ...REMOTE, ...same }, session: SESSIONS.beta, body: { reason: '合成：系统管理员试整批撤销' } });
    await step(sysG.id, 'revoke', {}, { reason: '合成：收回' });
    check(sysActive.includes('admin') && !sysActive.includes('owner') && bySys.status === 403 && bySys.json?.error === 'owner_required',
      '迁移出来的授予整批撤销只认属主：登录的系统管理员（持 admin 授予、不是属主）也是 403 owner_required', show({ sysActive, status: bySys.status, body: bySys.json }));
  }

  // ---------- 三之五、放行入口对登录的人放开（L19）：只有管理层、没有管理员身份的人能放行第二档，第一档、第三档照旧放行不了 ----------
  {
    const MG = { headers: { ...REMOTE, ...same }, session: SESSIONS.noAdminFlag }; // 只持管理层授予，不是管理员
    const PLAIN = { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha };
    await srv.call('GET', '/api/auth/viewer', { session: SESSIONS.noAdminFlag });
    const mg = await activate({ principal: 'user:no-flag', role: 'management' });
    const pend = async (role) => { const d = await draft({ principal: 'user:gamma', role }, { headers: token }); await step(d.json?.grant?.id, 'submit', { headers: token }); return d.json?.grant?.id; };
    const biz = await pend('dept-member'), basic = await pend('member'), top = await pend('biz-lead'), biz2 = await pend('dept-member');
    const list = await srv.call('GET', '/api/grants', MG);
    const listed = (list.json?.grants ?? []).map((g) => g.id);
    const readBasic = await srv.call('GET', `/api/grants/${basic}`, MG);
    const tried = (r) => `${r.status}:${r.json?.error ?? r.json?.grant?.status}`;
    const r = {
      mgBiz: tried(await step(biz, 'approve', MG)), mgBasic: tried(await step(basic, 'approve', MG)), mgTop: tried(await step(top, 'approve', MG)),
      plainBiz: tried(await step(biz2, 'approve', PLAIN)), anonBiz: tried(await step(biz2, 'approve', { headers: REMOTE })),
      crossBiz: tried(await step(biz2, 'approve', { headers: { ...REMOTE, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' }, session: SESSIONS.noAdminFlag })),
      // 第一档给业务数据的（普通员工）已经由管理层放行了：再放行 409（不在待核）
      tokenBasic: tried(await step(basic, 'approve', {})),
    };
    // 读不到的（不能放行的）对登录的人来说就是不存在：放行被拒的应答和一条根本不存在的授予一模一样（只差 id），不带档位、角色、状态
    const ghostId = 999999;
    const norm = (x, id) => ({ status: x.status, body: JSON.parse(JSON.stringify(x.json ?? null).split(String(id)).join('N')) });
    const ghostMg = norm(await step(ghostId, 'approve', MG), ghostId), ghostPlain = norm(await step(ghostId, 'approve', PLAIN), ghostId);
    const hidden = {
      mgBasic: norm(await step(basic, 'approve', MG), basic), mgTop: norm(await step(top, 'approve', MG), top),
      plainBiz: norm(await step(biz2, 'approve', PLAIN), biz2), mgDone: norm(await step(biz, 'approve', MG), biz),
    };
    // 普通员工对五种 id 放行：不存在、第一档、第三档、授给他自己的、被授人已停用的——应答完全相同（不露角色、档位、主体 id）
    const pendFor = async (principal, role) => { const d = await draft({ principal, role }, { headers: token }); await step(d.json?.grant?.id, 'submit', { headers: token }); return d.json?.grant?.id; };
    const selfG = await pendFor('user:alpha', 'dept-member'), offG = await pendFor('user:gamma', 'dept-member');
    const disabled = await srv.call('POST', '/api/principals/disable', { body: { id: 'user:gamma', reason: '合成：停用被授人' } });
    const realDisabled = await step(offG, 'approve', {}); // 对照：属主（本机命令行）放行它，确实被「被授人停用」拒
    const realSelf = (await srv.call('GET', `/api/grants/${selfG}`, {})).json?.grant?.status;
    hidden.plainBasic = norm(await step(basic, 'approve', PLAIN), basic);
    hidden.plainTop = norm(await step(top, 'approve', PLAIN), top);
    hidden.plainSelf = norm(await step(selfG, 'approve', PLAIN), selfG);
    hidden.plainDisabled = norm(await step(offG, 'approve', PLAIN), offG);
    await srv.call('POST', '/api/principals/restore', { body: { id: 'user:gamma' } });
    for (const id of [selfG, offG]) await step(id, 'revoke', {}, { reason: '合成：收回' });
    const leaks = Object.entries(hidden).filter(([k, v]) => show(v) !== show(k.startsWith('plain') ? ghostPlain : ghostMg));
    check(Number.isInteger(selfG) && Number.isInteger(offG) && disabled.status === 200 && realDisabled.status === 422 && realSelf === 'pending' && ghostMg.status === 404 && leaks.length === 0 && !/admin_required|owner_required|business_approval|self_grant|principal_disabled|user:|dept-|member|active|pending/.test(show(hidden)),
      '登录的人放行读不到的授予（第一档、第三档、普通员工放行第二档、授给自己的、被授人已停用的、已经生效的）：应答和一条不存在的授予一模一样，不带档位、角色、状态',
      show({ ghostMg, ghostPlain, leaks, selfG, offG, disabled: disabled.status, realDisabled: [realDisabled.status, realDisabled.json?.error], realSelf }));
    check(mg.a.status === 200 && listed.includes(biz) && listed.includes(basic) && !listed.includes(top) && readBasic.status === 200
      && show(r) === show({ mgBiz: '200:active', mgBasic: '200:active', mgTop: '404:grant_missing', plainBiz: '404:grant_missing', anonBiz: '401:grants_auth_required', crossBiz: '403:grants_cross_origin_denied', tokenBasic: '409:state' }),
      '放行入口对登录的人放开（L19）：只有管理层、没有管理员身份的人列得到、放行得了带业务写的和给业务数据的第一档（普通员工）（200，业务侧真能放行）；部门负责人这类第三档放行不了；列表里只有自己能放行的，看别的单条 404；普通员工放行不了；远程匿名 401；跨站 403',
      show({ listed, ids: { biz, basic, top }, readBasic: readBasic.status, r }));
    for (const id of [mg.id, biz, basic, top, biz2]) await step(id, 'revoke', {}, { reason: '合成：收回' });
  }

  // ---------- 四、没有在职责任人的非人主体 ----------
  {
    const orphan = await draft({ principal: 'seat:orphan', role: 'ai-staff' });
    const ok = await draft({ principal: 'seat:bot', role: 'ai-staff' });
    await srv.call('POST', '/api/principals/disable', { body: { id: 'user:alpha', reason: '合成' } });
    const afterOwnerOff = await step(ok.json?.grant?.id, 'submit');
    await srv.call('POST', '/api/principals/restore', { body: { id: 'user:alpha' } });
    const back = await step(ok.json?.grant?.id, 'submit');
    let dbNoOwner = false;
    try { db.exec("INSERT INTO principals (id, id_key, kind, owner) VALUES ('seat:none', 'seat:none', 'seat', '')"); } catch { dbNoOwner = true; }
    check(orphan.status === 422 && orphan.json?.error === 'no_responsible' && ok.status === 201 && afterOwnerOff.status === 422 && afterOwnerOff.json?.error === 'no_responsible' && back.status === 200 && dbNoOwner,
      '非人主体：责任人不存在 422；责任人停用之后提交 422，恢复之后能提交；库里不许建没有责任人的非人主体；对照：有在职责任人的能起草 [red-line:non-person-needs-responsible]',
      show({ orphan: orphan.status, ok: ok.status, afterOwnerOff: afterOwnerOff.status, back: back.status, dbNoOwner }));
  }

  // ---------- 五、决定类权限不给非人主体 ----------
  {
    const direct = await draft({ principal: 'seat:bot', role: 'biz-lead' });
    const nested = await draft({ principal: 'seat:bot', role: 'deep' }); // deep → mid → biz-lead（带 decide）
    const owner = await draft({ principal: 'seat:bot', role: 'owner' });
    const member = await draft({ principal: 'seat:bot', role: 'dept-member' });
    const person = await draft({ principal: 'user:beta', role: 'deep' });
    check([direct, nested, owner].every((r) => r.status === 422 && r.json?.error === 'decide_non_person') && member.status === 201 && person.status === 201,
      '决定类权限不给非人主体：直接带的、经两层 includes 带进来的、owner 都 422；对照：不带决定类的给席位、带决定类的给人都能起草 [red-line:decide-person-only]',
      show({ direct: direct.status, nested: nested.status, owner: owner.status, member: member.status, person: person.status }));
  }

  // ---------- 五之二、按动作写的权限：类别从 HTTP 服务登记的动作清单里取 ----------
  {
    const decideToSeat = await draft({ principal: 'seat:bot', role: 'approver' });
    const readToSeat = await draft({ principal: 'seat:bot', role: 'viewer' });
    const d = await draft({ principal: 'user:beta', role: 'deactivator' }, { headers: token });
    await step(d.json?.grant?.id, 'submit', { headers: token });
    const byToken = await step(d.json?.grant?.id, 'approve', { headers: token });
    const byCli = await step(d.json?.grant?.id, 'approve');
    const roles = (await srv.call('GET', '/api/roles', { headers: token })).json?.roles ?? [];
    const flags = Object.fromEntries(roles.filter((r) => ['viewer', 'approver', 'deactivator'].includes(r.id)).map((r) => [r.id, [r.admin_level, r.decides]]));
    check(decideToSeat.status === 422 && decideToSeat.json?.error === 'decide_non_person' && readToSeat.status === 201 && byToken.status === 403 && byCli.status === 200
      && show(flags) === show({ viewer: [false, false], approver: [false, true], deactivator: [true, false] }),
      '按动作写的权限：带决定类动作（change-request.approve）的不给席位，带管理类动作（principal.disable）的算管理员级、只有属主能放行；对照：只读动作的能给席位',
      show({ decideToSeat: decideToSeat.status, readToSeat: readToSeat.status, byToken: byToken.status, byCli: byCli.status, flags }));
  }

  // ---------- 六、范围 ----------
  {
    const wider = await draft({ principal: 'user:beta', role: 'scoped', scope: 'domain:b' });
    const sameScope = await draft({ principal: 'user:beta', role: 'scoped', scope: 'domain:a' });
    const all = await draft({ principal: 'user:beta', role: 'scoped', scope: '*' });
    const objOther = await draft({ principal: 'user:beta', role: 'obj', scope: 'object:stage-8a' });
    const objSame = await draft({ principal: 'user:beta', role: 'obj', scope: 'object:stage-7f' });
    const bad = [];
    for (const scope of ['', 'domain:', '域:采购', 'bench', 'all', 'domain:a b', 'object:', 'tool:\u0007']) {
      const r = await draft({ principal: 'user:beta', role: 'member', scope });
      if (r.status !== 400) bad.push([scope, r.status]);
    }
    check(wider.status === 422 && wider.json?.error === 'scope_wider' && objOther.status === 422 && sameScope.status === 201 && all.status === 201 && objSame.status === 201 && bad.length === 0,
      '范围：角色写的范围不在授予之内 422（object: 只比相等）；写法不对的 8 种 400；对照：相等、授予是 * 都能起草',
      show({ wider: wider.status, objOther: objOther.status, sameScope: sameScope.status, all: all.status, objSame: objSame.status, bad }));
  }

  // ---------- 六之二、部门范围（dept:）：部门已清退，起草、提交、放行一律 422；清退前留下的那种，范围的名字只取同标识领域的名字，取不到给 null ----------
  {
    // 部门都已迁成同名领域（部门表已删）：syn-sales 有同标识的领域，syn-gone 没有。清退前留下的 dept: 授予起草就拒，只能直接写库造（scripts/lib/area-seed.mjs）
    const dbFile = join(srv.data, 'workbench-market.db');
    const seed = areaSeed(dbFile);
    seed.area('syn-sales', '合成销售');
    const issue = async (body) => { const d = await draft(body); await step(d.json?.grant?.id, 'submit'); const a = await step(d.json?.grant?.id, 'approve'); return { id: d.json?.grant?.id, draft: d.status, approve: a.status }; };
    // 三步都拒，不论角色、同标识的领域在不在：新起草的；清退前就在草稿里的去提交；清退前就在待核的去放行（本机命令行，属主）
    const fresh = await draft({ principal: 'user:beta', role: 'dept-member', scope: 'dept:syn-sales' });
    const inDraft = seed.grant('user:beta', 'dept-member', 'dept:syn-sales', { reason: '合成：清退前的草稿', to: 'draft' });
    const inPending = seed.grant('user:beta', 'dept-member', 'dept:syn-gone', { reason: '合成：清退前的待核', to: 'pending' });
    const sub = await step(inDraft, 'submit'), appr = await step(inPending, 'approve');
    const stay = [];
    for (const id of [inDraft, inPending]) stay.push((await srv.call('GET', `/api/grants/${id}`)).json?.grant?.status);
    const closed = (r) => `${r.status}:${r.json?.error}`;
    check(closed(fresh) === '422:dept_scope_closed' && closed(sub) === '422:dept_scope_closed' && closed(appr) === '422:dept_scope_closed' && show(stay) === show(['draft', 'pending']),
      '部门已清退：dept: 范围的授予起草、提交、放行都 422 dept_scope_closed（同标识的领域在也一样，属主也一样）；清退前的草稿、待核原样不动',
      show({ fresh: closed(fresh), sub: closed(sub), appr: closed(appr), stay }));
    const dept = { id: seed.grant('user:beta', 'dept-member', 'dept:syn-sales', { reason: '合成：清退前留下的' }), draft: 201, approve: 200 };
    const gone = { id: seed.grant('user:beta', 'dept-member', 'dept:syn-gone', { reason: '合成：清退前留下的' }), draft: 201, approve: 200 };
    { const rows = scopeGrantRows(dbFile, 'dept:'); check(['user:beta dept-member dept:syn-sales active', 'user:beta dept-member dept:syn-gone active'].every((x) => rows.includes(x)), '（前置）清退前留下的 dept: 授予确实在、状态是生效（直接写库造；没造出来时后面名字的断言不能白白成立）', rows); }
    const wide = await issue({ principal: 'user:beta', role: 'member', scope: '*' });
    const list = (await srv.call('GET', '/api/grants?principal=user:beta')).json?.grants ?? [];
    const byId = (id) => list.find((g) => g.id === id);
    const one = (await srv.call('GET', `/api/grants/${dept.id}`)).json;
    const oneGone = (await srv.call('GET', `/api/grants/${gone.id}`)).json;
    const me = await srv.call('GET', '/api/auth/me', { headers: { ...REMOTE, ...same }, session: SESSIONS.beta });
    const myRoles = me.json?.roles ?? [];
    const myDept = myRoles.find((r) => r.scope === 'dept:syn-sales'), myGone = myRoles.find((r) => r.scope === 'dept:syn-gone'), myWide = myRoles.find((r) => r.scope === '*' && r.id === 'member');
    check(dept.approve === 200 && wide.approve === 200
      && byId(dept.id)?.scope_name === '合成销售' && byId(gone.id)?.scope_name === null && byId(wide.id)?.scope_name === null
      && (one?.grant ?? one)?.scope_name === '合成销售' && (oneGone?.grant ?? oneGone)?.scope_name === null
      && myDept?.scope_name === '合成销售' && myGone && myGone.scope_name === null && myWide && myWide.scope_name === null
      && list.every((g) => g.scope_name === null || (typeof g.scope_name === 'string' && !g.scope_name.includes(':'))),
      '范围的名字：清退前留下的 dept: 授予在授予列表、单条、本人的 /api/auth/me 里都带同标识领域的名字，没有这个领域的给 null（部门表已删，不再有部门名）；* 等别的范围给 null；名字里不带标识',
      show({ dept, gone, wide, list: list.map((g) => [g.scope, g.status, g.scope_name]), one: (one?.grant ?? one)?.scope_name, oneGone: (oneGone?.grant ?? oneGone)?.scope_name, me: myRoles.map((r) => [r.id, r.scope, r.scope_name]) }));
  }

  // ---------- 六之三、范围起不起作用（scope_effect）和领域的名字：口径由领域第 1 步的后端定（11-20），授予页照它只显示一个状态 ----------
  //   * → all；area:<x> → area，scope_name 给领域名；dept:<x>（清退前留下的）→ dept，scope_name 给同标识领域的名字；未登记的 bench: → none，scope_name 回退到 slug；object: → none。只看范围前缀，和状态无关。
  //   列表、单条、本人的 /api/auth/me、以某人的身份看（/api/principals/:id/access 的 effective 跟着 scope_effect）口径一样；领域撤了，scope_name 照样给名字。
  {
    const mk = await srv.call('POST', '/api/areas', { body: { id: 'syn-fin', name: '合成利润核算' } }); // 本机命令行（属主）建领域
    const issue = async (body) => { const d = await draft(body); await step(d.json?.grant?.id, 'submit'); const a = await step(d.json?.grant?.id, 'approve'); return { id: d.json?.grant?.id, draft: d.status, approve: a.status, err: a.json?.error ?? d.json?.error }; };
    const all = await issue({ principal: 'user:alpha', role: 'member', scope: '*' });
    const area = await issue({ principal: 'user:alpha', role: 'area-lead', scope: 'area:syn-fin' });
    const dept = { id: areaSeed(join(srv.data, 'workbench-market.db')).grant('user:alpha', 'dept-member', 'dept:syn-sales', { reason: '合成：清退前留下的' }), draft: 201, approve: 200 }; // 部门已清退：起草就拒，直接写库造清退前留下的
    const bench = await issue({ principal: 'user:alpha', role: 'member', scope: 'bench:7' });
    const obj = await issue({ principal: 'user:alpha', role: 'obj', scope: 'object:stage-7f' });
    const list = (await srv.call('GET', '/api/grants?principal=user:alpha')).json?.grants ?? [];
    const pick = (id) => { const g = list.find((x) => x.id === id); return g ? [g.status, g.scope_effect, g.scope_name] : null; };
    const one = async (id) => { const r = (await srv.call('GET', `/api/grants/${id}`)).json; const g = r?.grant ?? r; return [g?.scope_effect, g?.scope_name]; };
    const me = (await srv.call('GET', '/api/auth/me', { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha })).json?.roles ?? [];
    const myArea = me.find((r) => r.scope === 'area:syn-fin'), myBench = me.find((r) => r.scope === 'bench:7');
    const acc = (await srv.call('GET', '/api/principals/user:alpha/access', { headers: token })).json?.active ?? [];
    const accOf = (scope) => { const g = acc.find((x) => x.scope === scope); return g ? [g.scope_effect, g.effective, g.scope_name] : null; };
    const want = {
      all: ['active', 'all', null], area: ['active', 'area', '合成利润核算'], dept: ['active', 'none', '合成销售'], bench: ['active', 'none', '7'], obj: ['active', 'none', null],
    };
    const got = { all: pick(all.id), area: pick(area.id), dept: pick(dept.id), bench: pick(bench.id), obj: pick(obj.id) };
    check(mk.status === 201 && [all, area, dept, bench, obj].every((x) => x.approve === 200) && show(got) === show(want)
      && show(await one(area.id)) === show(['area', '合成利润核算']) && show(await one(bench.id)) === show(['none', '7'])
      && myArea?.scope_effect === 'area' && myArea?.scope_name === '合成利润核算' && myBench?.scope_effect === 'none' && myBench?.scope_name === '7'
      && show(accOf('area:syn-fin')) === show(['area', true, '合成利润核算']) && show(accOf('dept:syn-sales')) === show(['none', false, '合成销售']) && show(accOf('bench:7')) === show(['none', false, '7']) && show(accOf('*')) === show(['all', true, null]),
      '范围起不起作用：* 是 all，area: 是 area 并带领域名，dept:（清退前留下的）是 none（判定一律不认）但带同标识领域的名字，bench:、object: 是 none；列表、单条、本人的 /api/auth/me、以某人的身份看（effective 跟着它）一样',
      show({ mk: mk.status, issued: { all, area, dept, bench, obj }, got, one: [await one(area.id), await one(bench.id)], me: me.map((r) => [r.scope, r.scope_effect, r.scope_name]), acc: acc.map((g) => [g.scope, g.scope_effect, g.effective, g.scope_name]) }));
    const ret = await srv.call('POST', '/api/areas/syn-fin/retire', { body: { reason: '合成：撤掉看名字还在不在' } });
    const after = (await srv.call('GET', '/api/grants?principal=user:alpha')).json?.grants?.find((x) => x.id === area.id);
    check(ret.status === 200 && after?.status === 'revoked' && after?.scope_effect === 'area' && after?.scope_name === '合成利润核算',
      '领域撤了：它上面的授予一并撤销，授予上的 scope_name 照样给领域名（状态另看），scope_effect 照样是 area', show({ ret: ret.status, after: after && [after.status, after.scope_effect, after.scope_name] }));
  }

  // ---------- 七、到期、撤销、留痕 ----------
  {
    const d = await draft({ principal: 'user:beta', role: 'member', expires_at: Date.now() + 1500 });
    await step(d.json?.grant?.id, 'submit');
    const a = await step(d.json?.grant?.id, 'approve');
    await sleep(1700);
    const listed = await srv.call('GET', '/api/grants?principal=user:beta&status=expired', { headers: token });
    const one = await srv.call('GET', `/api/grants/${d.json?.grant?.id}`, { headers: token });
    const late = await draft({ principal: 'user:beta', role: 'member', expires_at: Date.now() + 800 });
    await step(late.json?.grant?.id, 'submit');
    await sleep(1000);
    const lateApprove = await step(late.json?.grant?.id, 'approve');
    const past = await draft({ principal: 'user:beta', role: 'member', expires_at: Date.now() - 1 });
    const noReason = await step(late.json?.grant?.id, 'revoke', {}, {});
    const noDraftReason = await srv.call('POST', '/api/grants', { body: { principal: 'user:beta', role: 'member', scope: '*' } });
    check(a.status === 200 && one.json?.grant?.status === 'expired' && listed.json?.grants?.some((g) => g.id === d.json?.grant?.id) && one.json.grant.events.at(-1)?.event === 'expire'
      && lateApprove.status === 409 && past.status === 400 && noReason.status === 400 && noDraftReason.status === 400,
      '到期自动失效：生效的到期之后标成过期并留痕；过了期限的待核不能放行（409）；期限在过去的不能起草；起草、撤销都要写理由',
      show({ a: a.status, status: one.json?.grant?.status, lateApprove: lateApprove.status, past: past.status, noReason: noReason.status, noDraftReason: noDraftReason.status }));
  }

  // ---------- 八、不是管理员、跨站 ----------
  {
    const cross = { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' };
    const results = {
      anonList: (await srv.call('GET', '/api/grants', { headers: REMOTE })).status,
      anonRoles: (await srv.call('GET', '/api/roles', { headers: REMOTE })).status,
      anonDraft: (await draft({ principal: 'user:beta', role: 'member' }, { headers: REMOTE })).status,
      memberDraft: (await draft({ principal: 'user:beta', role: 'member' }, { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha })).status,
      memberList: await srv.call('GET', '/api/grants', { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha }),
      crossToken: (await draft({ principal: 'user:beta', role: 'member' }, { headers: { ...token, ...cross } })).status,
      crossLogin: (await draft({ principal: 'user:beta', role: 'member' }, { headers: { ...REMOTE, ...cross }, session: SESSIONS.admin })).status,
      wrongToken: (await srv.call('GET', '/api/grants', { headers: { ...REMOTE, 'x-admin-token': 'nope' } })).status,
    };
    const roles = await srv.call('GET', '/api/roles', { headers: token });
    const ids = roles.json?.roles?.map((r) => r.id);
    // L19：授予的读认登录的人——没登录、口令错是 401；登录的普通员工列得到，但只有自己能放行的（他一条也放行不了，是空的）
    const memberList = results.memberList;
    results.memberList = memberList.status;
    const reads = { anonList: results.anonList, wrongToken: results.wrongToken, memberList: results.memberList };
    const rest = Object.entries(results).filter(([k]) => !(k in reads)).map(([, s]) => s);
    check(rest.every((s) => s === 403) && reads.anonList === 401 && reads.wrongToken === 401 && reads.memberList === 200 && Array.isArray(memberList.json?.grants) && memberList.json.grants.length === 0
      && show(ids?.slice(0, 6)) === show(['owner', 'admin', 'management', 'member', 'guest', 'ai-staff']) && roles.json?.source === 'file',
      '接口：起草、看角色——匿名、登录的非管理员、跨站都 403；授予的读——没登录、口令错 401，登录的普通员工列得到但是空的（只看自己能放行的）；对照：管理员能列出角色', show({ results, ids }));
  }

  // ---------- 九、站内管理员（P2）：admin 授予就是管理员；管理层授予不是 ----------
  {
    // 先给 alpha 一条管理层授予（beta 在三里已经有了 admin 授予，是管理员，不拿来做对照）
    const gm = await activate({ principal: 'user:alpha', role: 'management' });
    const mWrite = await srv.call('POST', '/api/types', { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha, body: { key: 'zz-grant-probe-m', name: '探针' } });
    const mList = await srv.call('GET', '/api/principals', { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha });
    check(gm.a.status === 200 && mWrite.status === 403 && mList.status === 403,
      '管理层（management）授予不算管理员：管理写和管理读照样 403', show({ grant: gm.a.status, write: mWrite.status, list: mList.status }));
    const g = await activate({ principal: 'user:alpha', role: 'admin' });
    const write = await srv.call('POST', '/api/types', { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha, body: { key: 'zz-grant-probe', name: '探针' } });
    const list = await srv.call('GET', '/api/principals', { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha });
    const cross = await srv.call('POST', '/api/types', { headers: { ...REMOTE, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' }, session: SESSIONS.alpha, body: { key: 'zz-grant-probe-x', name: '探针' } });
    check(g.a.status === 200 && write.status === 201 && list.status === 200 && cross.status === 403,
      '站内管理员：alpha 有了生效的 admin 授予，管理写和管理读放行（提供方说他不是管理员）；跨站写照样 403', show({ grant: g.a.status, write: write.status, list: list.status, cross: cross.status }));
  }
  db.close();
  await srv.stop();

  // ---------- 十、角色声明不合格拒绝启动 ----------
  {
    const bad = {
      platformId: { roles: [{ id: 'admin', name: '我的管理员', permissions: [] }] },
      platformName: { roles: [{ id: 'my-admin', name: '系统管理员', permissions: [] }] },
      presetId: { roles: [{ id: 'area-lead', name: '我们的领域负责人', permissions: [] }] },
      retiredId: { roles: [{ id: 'dept-lead', name: '我们的部门负责人', permissions: [] }] },
      cycle: { roles: [{ id: 'a', name: '甲', includes: ['b'], permissions: [] }, { id: 'b', name: '乙', includes: ['a'], permissions: [] }] },
      missingInclude: { roles: [{ id: 'a', name: '甲', includes: ['nope'], permissions: [] }] },
      unknownAction: { roles: [{ id: 'a', name: '甲', permissions: [{ actions: ['nope.do'] }] }] },
      badKind: { roles: [{ id: 'a', name: '甲', permissions: [{ kinds: ['execute'] }] }] },
      badScope: { roles: [{ id: 'a', name: '甲', permissions: [{ kinds: ['read'], scope: '域:采购' }] }] },
      unknownKey: { roles: [{ id: 'a', name: '甲', permissions: [], admin: true }] },
      duplicate: { roles: [{ id: 'a', name: '甲', permissions: [] }, { id: 'a', name: '乙', permissions: [] }] },
      emptyPermission: { roles: [{ id: 'a', name: '甲', permissions: [{}] }] },
    };
    const refused = {};
    const codes = {}, logs = {};
    const tryBoot = async (k, file) => {
      const r = await boot(`bad-${k}`, { WM_ROLES_FILE: file }, { expectFail: true });
      codes[k] = r.code; logs[k] = r.log;
      refused[k] = r.failed && r.refused === true && r.log.includes('[grants] 拒绝启动');
    };
    for (const [k, doc] of Object.entries(bad)) await tryBoot(k, rolesFile(`bad-${k}`, doc));
    await tryBoot('relativePath', 'roles.json');
    await tryBoot('missingFile', join(OUT, 'no-such-roles.json'));
    await tryBoot('notJson', rolesFile('bad-json', '{ roles: '));
    const fine = (await boot('fine-initial', {}, { expectFail: true })).failed;
    const missed = Object.entries(refused).filter(([, v]) => !v).map(([k]) => k);
    check(missed.length === 0 && fine === false,
      `角色声明不合格拒绝启动：进程自己以非 0 退出、留一行「拒绝启动」、端口没听过（${Object.keys(refused).length} 种：和平台角色同 id、同名，用已清退的预设 id，循环包含，包含不存在的角色，引用不存在的动作，类别、范围写法不对，不认识的键，id 重复，空权限，相对路径，文件不存在，不是 JSON）；对照：不设外部文件用初始集合，照常启动`,
      show({ missed, codes, fine }));
    // 升级之后声明文件里还有和后来才升为预设的角色同 id 的（area-lead）：报错说清是哪个名字、怎么改
    check(refused.presetId && /area-lead/.test(logs.presetId ?? '') && /改法/.test(logs.presetId ?? '') && /改个 id 和名字，或者删掉它/.test(logs.presetId ?? ''),
      '升级后声明文件里有和内置预设同 id 的角色（area-lead）：拒绝启动，报错点名这个 id，并说清怎么改（改 id 和名字，或者删掉改用内置预设）', (logs.presetId ?? '').slice(-300));
    // 部门清退（属主 2026-12-21）：dept-lead 预设删了，库里可能还留着引用它的旧授予；声明文件再用这个 id，旧授予就会凭空带上新角色的权限
    check(refused.retiredId && /dept-lead/.test(logs.retiredId ?? '') && /已经清退/.test(logs.retiredId ?? '') && /旧授予/.test(logs.retiredId ?? '') && /换一个 id/.test(logs.retiredId ?? ''),
      '声明文件用已清退的预设 id（dept-lead）：拒绝启动，报错点名这个 id、说清旧授予会复活，改法是换一个 id', (logs.retiredId ?? '').slice(-300));
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 对抗组没跑完：${e?.stack ?? e}`);
} finally {
  for (const s of running) await s.stop();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`grants-smoke: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
