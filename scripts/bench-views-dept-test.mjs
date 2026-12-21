#!/usr/bin/env node
/**
 * 数据视图：台绑领域之后谁进得来（docs/data-views.md 第三节）。部门已清退（属主 2026-12-21，docs/domains-step1.md 第六之二节）：
 * 台只绑领域（字段名照旧叫 department，里面是领域标识），判定只认这个领域上的 area: 授予，旧的 dept: 授予不再认。
 * 「成员」是在领域里只有读写授予的人（组织角色 dept-member 带 area:<领域>；area-member 带着台上的拍板动作，当不了只读写的成员），
 * 「负责人」是领域负责人（area-lead）。起隔离实例（假的登录提供方，NODE_ENV=test）：
 *
 *   一、绑定：登记时绑、只认领域：没有领域 x 拒（404），领域撤了拒（409），只剩部门痕迹（dept: 授予）、没有同名领域的也绑不上；没绑的台只有管理层
 *   二、本领域有已放行授予的人：自己领域的台读写都行，清单里只有自己进得去的；别的领域的台、没绑的台、没登记的台都是 403；只持旧的 dept: 授予不再认
 *   三、拍板：领域负责人批得了 MCP 授予、能把新台登记到自己领域；成员不行；改绑只有管理层
 *   四、关系不带来权限：一个人当上认领到这个领域的团队的负责人，没有授予照样 403
 *   五、授予要放行：dept: 范围的授予起草、放行都 422；系统管理员起草的领域范围授予停在待放行时 403，属主放行后才通
 *   六、改绑：原领域的人立即进不来，新领域的人进得来；解绑之后只有管理层；留痕；改绑到没有的领域 404、撤了的领域 409
 *   七、细到团队的台：同领域别的人写不了；团队负责人（有授予的）、领域负责人写得了
 *   七之二、席位不按领域认：团队认领到领域之后，这个团队的席位仍调不了这个领域的台，要按台批
 *   八、「等你拍板」：只看得到自己有拍板授予的领域的台上的申请
 *   九、对应市场登记的台：只有管理层设；一个登记的台最多对应一个视图台；清单里带台号，清单照旧按看的人裁剪；登记的台删了按没有对应
 *   十、主体停用：进不来
 *
 *   node scripts/bench-views-dept-test.mjs              测本仓库
 *   node scripts/bench-views-dept-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { areaSeed, scopeGrantRows } from './lib/area-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `bench-views-dept-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-dept-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.61' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

const running = [];
const openDbs = [];
const openDb = (p) => { const d = new DatabaseSync(p); openDbs.push(d); return d; };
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
  const stop = async () => { if (!exited()) { child.kill('SIGTERM'); await waitExit(3000); } if (!exited()) { child.kill('SIGKILL'); await waitExit(5000); } };
  if (!ready) {
    const selfExit = child.exitCode, listening = await fetch(`${base}/api/health`).then(() => true, () => false);
    await stop();
    if (expectFail) return { failed: true, refused: selfExit !== null && selfExit !== 0 && !listening, log };
    throw new Error(`隔离实例 ${name} 没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  }
  if (expectFail) { await stop(); return { failed: false, log }; }
  /** raw：请求体是原始字节（行的写入）；否则按 JSON 发 */
  const call = async (method, path, { headers = {}, body, raw, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (raw !== undefined) h['content-type'] = 'application/json';
    else if (body !== undefined) h['content-type'] = 'application/json';
    try {
      const res = await fetch(base + path, { method, headers: h, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(60000) });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      return { status: res.status, text, json };
    } catch (e) { return { status: 0, text: String(e?.name ?? e), json: null }; }
  };
  const srv = { name, base, host: new URL(base).host, data, stop, call, log: () => log, db: () => openDb(join(data, 'workbench-market.db')) };
  running.push(srv);
  return srv;
}


try {
  const srv = await boot('on', { WM_BENCH_VIEWS: 'on' });
  const db = srv.db();
  const P = { boss: SESSIONS.alpha, member: SESSIONS.beta, lead: SESSIONS.strasse, other: SESSIONS.noAdminFlag, sys: SESSIONS.admin };
  for (const s of Object.values(P)) await srv.call('GET', '/api/auth/viewer', { session: s });
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const who = (session) => ({ headers: { ...REMOTE, ...same }, session });
  const token = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
  const boss = who(P.boss), member = who(P.member), lead = who(P.lead), other = who(P.other), sys = who(P.sys);
  // 授予：本机命令行（属主）起草、提交、放行
  const grantIds = new Map();
  const activate = async (body) => { const d = await srv.call('POST', '/api/grants', { body: { reason: '合成：台绑领域', ...body } }); const id = d.json?.grant?.id; grantIds.set(body.principal, id); await srv.call('POST', `/api/grants/${id}/submit`); const a = await srv.call('POST', `/api/grants/${id}/approve`); return a.status < 300; };
  const otherId = db.prepare("SELECT id FROM principals WHERE id = 'user:no-flag'").get()?.id;
  // 部门已清退：两个领域和领域上的授予直接写库造（scripts/lib/area-seed.mjs）。sales 带领域负责人 strasse（领域是 active）；
  // ops 没有负责人（pending-lead：负责人授予到期、停用时领域就退回这样，上面已有的授予判定照认）。成员用组织角色 dept-member 带 area: 范围（只有读写）
  const dbFile = join(srv.data, 'workbench-market.db');
  const seed = areaSeed(dbFile);
  const seeded = (principal, role, scope) => { grantIds.set(principal, seed.grant(principal, role, scope, { reason: '合成：台绑领域' })); return true; };
  grantIds.set('user:strasse', seed.area('sales', '合成销售', { lead: 'user:strasse' }));
  seed.area('ops', '合成运营');
  const prep = [
    await activate({ principal: 'user:alpha', role: 'management', scope: '*' }),
    seeded('user:beta', 'dept-member', 'area:sales'),
    seeded('user:no-flag', 'dept-member', 'area:ops'),
  ];
  { const rows = scopeGrantRows(dbFile, 'area:'); check(JSON.stringify(rows) === JSON.stringify(['user:beta dept-member area:sales active', 'user:no-flag dept-member area:ops active', 'user:strasse area-lead area:sales active']), '（前置）领域上的授予确实在、状态对（直接写库造；没造出来时后面「被拒 / 不认」的断言不能白白成立）', rows); }
  const areasNow = db.prepare("SELECT id, status FROM areas WHERE id IN ('sales', 'ops') ORDER BY id").all().map((a) => `${a.id}:${a.status}`).join();
  check(prep.every(Boolean) && otherId === 'user:no-flag' && areasNow === 'ops:pending-lead,sales:active', '（准备）两个领域；管理层一人；sales 的成员、领域负责人各一人；ops 的成员一人', { prep, otherId, areasNow });
  const st = async (opts, method, path, body) => (await srv.call(method, `/api/bench-views${path}`, { ...opts, ...(body === undefined ? {} : { body }) })).status;
  const COLS = { columns: [{ name: 'a', type: 'text' }] };
  const benchCount = () => db.prepare('SELECT COUNT(*) AS n FROM bench_views').get().n;

  console.log('一、绑定');
  let r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'x', title: 'x', department: 'nope' } });
  check(r.status === 404 && r.json?.error === 'not_found' && (r.json?.message ?? '').includes('没有领域 nope') && benchCount() === 0, '绑到没有的领域：404（没有领域 nope），没有登记出台', r.text.slice(0, 100));
  // 领域撤了：属主（本机命令行）建一个领域再撤掉，都经接口
  const gone = [await srv.call('POST', '/api/areas', { body: { id: 'gone', name: '合成已撤领域' } }), await srv.call('POST', '/api/areas/gone/retire', { body: { reason: '合成：撤了的领域不能再绑台' } })];
  r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'x', title: 'x', department: 'gone' } });
  check(gone[0].status === 201 && gone[1].status === 200 && r.status === 409 && r.json?.error === 'conflict' && (r.json?.message ?? '').includes('已经撤了') && benchCount() === 0,
    '绑到撤了的领域：409，没有登记出台', { made: gone.map((x) => x.status), got: r.text.slice(0, 100) });
  // 只有部门、没有同名领域：部门表已删，没迁成领域的旧部门 legacy 只剩一条 dept:legacy 的部门负责人授予（清退前发的那种，直接写库造）。
  // 原来这样的部门照样绑得上、它的负责人还能往里登记台（部门在、没迁成领域也认）；现在管理层登记 404，持那条授予的人登记 403。用完收回
  const legacyLead = seed.grant('user:no-flag', 'dept-lead', 'dept:legacy', { reason: '合成：清退前发的部门负责人授予' });
  const legacyRow = db.prepare('SELECT principal_id, role, scope, status FROM grants WHERE id = ?').get(legacyLead);
  const lgBoss = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'x', title: 'x', department: 'legacy' } });
  const lgLead = await st(other, 'POST', '', { slug: 'x', title: 'x', department: 'legacy' });
  const lgOff = await srv.call('POST', `/api/grants/${legacyLead}/revoke`, { body: { reason: '合成：用完收回' } });
  check(legacyRow?.scope === 'dept:legacy' && legacyRow.role === 'dept-lead' && legacyRow.status === 'active' && lgBoss.status === 404 && (lgBoss.json?.message ?? '').includes('没有领域 legacy') && lgLead === 403 && lgOff.status === 200 && benchCount() === 0,
    '只有部门（一条 dept:legacy 负责人授予）、没有同名领域：管理层登记 404（没有领域 legacy），持那条授予的人登记 403，没有登记出台', { legacyRow, boss: lgBoss.text.slice(0, 100), lead: lgLead, revoke: lgOff.status });
  r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'x', title: 'x', department: 'Sales' } });
  const r1 = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'x', title: 'x', team_host: 'aaaaaaaa', team: 'z/canvas/t' } });
  check(r.status === 400 && r1.status === 400, '领域标识写法不对、只写团队不写领域：拒', { area: r.status, team: r1.status });
  r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'sales-b', title: '销售台', department: 'sales' } });
  const r2 = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'ops-b', title: '运营台', department: 'ops' } });
  const r3 = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'free', title: '没绑的台' } });
  check(r.status === 201 && r.json?.bench?.department_id === 'sales' && r2.status === 201 && r3.status === 201 && r3.json?.bench?.department_id === '', '管理层登记三个台：两个各绑一个领域，一个不绑', r.text.slice(0, 160));
  for (const b of ['sales-b', 'ops-b', 'free']) await srv.call('PUT', `/api/bench-views/${b}/datasets/d`, { ...boss, body: COLS });

  console.log('二、本领域有已放行授予的人');
  r = await srv.call('GET', '/api/bench-views', member);
  check(r.status === 200 && r.json?.benches?.map((b) => b.slug).join() === 'sales-b', '成员的清单里只有自己领域的台', r.text.slice(0, 160));
  const read = await st(member, 'GET', '/sales-b/datasets'), write = await st(member, 'PUT', '/sales-b/datasets/mine', COLS);
  const rows = await srv.call('POST', '/api/bench-views/sales-b/datasets/mine/rows?op=replace', { ...member, raw: JSON.stringify([{ a: 'x' }]) });
  check(read === 200 && write === 200 && rows.status === 200, '自己领域的台：读、建数据集、写行都行', { read, write, rows: rows.status });
  // 幂等键按写的人隔开：同一个领域里另一个人用同一个键，拿不到前一个人的结果，也不报「键已用在另一份内容上」
  const keyed = (opts, k) => ({ ...opts, headers: { ...opts.headers, 'idempotency-key': k } });
  const put = (opts, rowsJson) => srv.call('POST', '/api/bench-views/sales-b/datasets/mine/rows?op=replace', { ...keyed(opts, 'shared-key-0001'), raw: rowsJson });
  const k1 = await put(member, JSON.stringify([{ a: 'member-wrote-this' }]));
  const k2 = await put(lead, JSON.stringify([{ a: 'lead-wrote-this' }]));
  const k3 = await put(lead, JSON.stringify([{ a: 'lead-wrote-this' }])), k4 = await put(member, JSON.stringify([{ a: 'member-wrote-this' }]));
  const k5 = await put(lead, JSON.stringify([{ a: 'member-wrote-this' }]));
  check(k1.status === 200 && k1.json?.duplicate === undefined && k2.status === 200 && k2.json?.duplicate === undefined && k3.json?.duplicate === true && k4.json?.duplicate === true && k5.status === 409,
    '同领域另一个人用同一个幂等键：照常写入（不是 409、不算重复）；各人重试各自认得；自己的键换内容才是冲突', { k1: k1.status, k2: `${k2.status}/${k2.json?.duplicate}`, k3: k3.json?.duplicate, k4: k4.json?.duplicate, k5: k5.status });
  r = await srv.call('GET', '/api/bench-views/sales-b/log', member);
  check(r.status === 200 && r.json?.writes?.some((w) => w.actor === 'user:beta') && r.json.writes.some((w) => w.actor === 'user:strasse'), '留痕记的是各自写的人');
  // #1456 第二片：按批次撤销的权限边界（普通写入者只能撤自己，撤他人须台管理员判权）与必填理由留痕回读
  {
    const KEYED = { columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }], key: ['id'] };
    const def = await srv.call('PUT', '/api/bench-views/sales-b/datasets/undo_ds', { ...boss, body: KEYED });
    const wMember1 = await srv.call('POST', '/api/bench-views/sales-b/datasets/undo_ds/rows?op=append', { ...member, raw: JSON.stringify([{ id: 1, v: 'm1' }]) });
    const wLead = await srv.call('POST', '/api/bench-views/sales-b/datasets/undo_ds/rows?op=append', { ...lead, raw: JSON.stringify([{ id: 2, v: 'l1' }]) });
    const wMember2 = await srv.call('POST', '/api/bench-views/sales-b/datasets/undo_ds/rows?op=append', { ...member, raw: JSON.stringify([{ id: 3, v: 'm2' }]) });
    const noNote = await srv.call('POST', `/api/bench-views/sales-b/datasets/undo_ds/writes/${wMember1.json?.write_id}/undo`, { ...member, body: {} });
    const blankNote = await srv.call('POST', `/api/bench-views/sales-b/datasets/undo_ds/writes/${wMember1.json?.write_id}/undo`, { ...member, body: { note: '   ' } });
    const crossDenied = await srv.call('POST', `/api/bench-views/sales-b/datasets/undo_ds/writes/${wLead.json?.write_id}/undo`, { ...member, body: { note: '成员尝试撤负责人批次' } });
    const ownOk = await srv.call('POST', `/api/bench-views/sales-b/datasets/undo_ds/writes/${wMember1.json?.write_id}/undo`, { ...member, body: { note: '本人撤回误写' } });
    const adminCrossOk = await srv.call('POST', `/api/bench-views/sales-b/datasets/undo_ds/writes/${wMember2.json?.write_id}/undo`, { ...lead, body: { note: '领域负责人代撤' } });
    const qAfter = await srv.call('POST', '/api/bench-views/sales-b/query', { ...member, body: { query: { dataset: 'undo_ds', sort: [{ col: 'id' }] } } });
    const logAfter = await srv.call('GET', '/api/bench-views/sales-b/log', member);
    const undoChanges = (logAfter.json?.changes ?? []).filter((c) => c.kind === 'data.undo');
    check(def.status === 200 && noNote.status === 400 && blankNote.status === 400,
      '批次撤销缺少或空白理由：400 拒绝', { def: def.status, noNote: noNote.status, blankNote: blankNote.status });
    check(crossDenied.status === 403 && crossDenied.json?.error === 'forbidden'
      && (qAfter.json?.rows ?? []).some((row) => row.id === 2),
      '普通写入者（成员）撤销他人批次：403 forbidden，他人数据原样保留', { status: crossDenied.status, body: crossDenied.json, rows: qAfter.json?.rows });
    check(ownOk.status === 200 && ownOk.json?.undo_of === wMember1.json?.write_id && ownOk.json?.note === '本人撤回误写'
      && adminCrossOk.status === 200 && adminCrossOk.json?.undo_of === wMember2.json?.write_id && adminCrossOk.json?.note === '领域负责人代撤'
      && JSON.stringify((qAfter.json?.rows ?? []).map((row) => row.id)) === '[2]',
      '普通写入者可撤销自己批次；台管理员（领域负责人）可撤销他人批次，数据正确回滚',
      { own: ownOk.json, admin: adminCrossOk.json, rows: qAfter.json?.rows });
    check(undoChanges.some((c) => c.actor === 'user:beta' && c.note === `撤销批次 #${wMember1.json?.write_id}：本人撤回误写`)
      && undoChanges.some((c) => c.actor === 'user:strasse' && c.note === `撤销批次 #${wMember2.json?.write_id}：领域负责人代撤`),
      'GET /log 变更记录可读回 data.undo 的理由与原批次号', undoChanges);
    // #1456 第三片：读接口 GET …/datasets/:name/writes——按数据集列最近写入，每行带服务端判好的 can_undo（口径与 undoWrite 一致）
    {
      const asMember = await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes', member);
      const asLead = await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes', lead);
      const by = (list, id) => list.find((w) => w.id === id);
      const wm = asMember.json?.writes ?? [], wl = asLead.json?.writes ?? [];
      const a = wMember1.json?.write_id, b = wLead.json?.write_id, c = wMember2.json?.write_id;
      // 新的在前：两条撤销批次（撤 #C、撤 #A）在最上，然后是原始写入 #C、#B、#A；只列这个数据集的
      check(asMember.status === 200 && wm.length === 5
        && JSON.stringify(wm.map((w) => [w.id, w.op, w.undo_of])) === JSON.stringify([[c + 2, 'undo', c], [a + 3, 'undo', a], [c, 'append', null], [b, 'append', null], [a, 'append', null]]),
        '读接口：按数据集列出最近写入，新的在前，撤销批次也在清单里', { status: asMember.status, ids: wm.map((w) => w.id) });
      // 成员看：自己的 #A 已撤（undone）；#B 是别人的（other）；#C 也已撤（undone）
      check(by(wm, a)?.undo_blocked === 'undone' && by(wm, a)?.can_undo === false
        && by(wm, b)?.undo_blocked === 'other' && by(wm, b)?.can_undo === false
        && by(wm, c)?.undo_blocked === 'undone' && by(wm, c)?.can_undo === false
        && wm.every((w) => w.can_undo === (w.undo_blocked === null)),
        '成员看：自己已撤的批次 undone、别人的批次 other；can_undo 与 undo_blocked 一致', { a: by(wm, a), b: by(wm, b), c: by(wm, c) });
      // 负责人看：#B 是自己的但目标行 id=2 没被后来的批次改过——然而 undo_fence 链上后面的撤销批次都带围栏，#B 可撤
      check(by(wl, b)?.can_undo === true && by(wl, b)?.undo_blocked === null,
        '台管理员看：自己的 #B 行没被后续批次改过，can_undo 为真', { b: by(wl, b) });
      // 撤销行带 undo_of 与当时的理由，页面据此显示「撤销了批次 #N：理由」
      const undone = wm.filter((w) => w.undo_of !== null).map((w) => w.undo_of).sort((x, y) => x - y);
      check(JSON.stringify(undone) === JSON.stringify([a, c].sort((x, y) => x - y)) && wm.some((w) => w.note === '本人撤回误写'),
        '撤销批次行带 undo_of 和当时的理由', { undone, notes: wm.map((w) => w.note) });
      // 权限：别的领域的人读不到（dataset-list 的门）；没这个数据集 404；limit 写坏 400
      const crossDept = await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes', other);
      const missing = await srv.call('GET', '/api/bench-views/sales-b/datasets/no_such_ds/writes', member);
      const badLimit = await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes?limit=abc', member);
      const noLogin = await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes', { headers: { ...REMOTE } });
      check(crossDept.status === 403 && missing.status === 404 && badLimit.status === 400 && noLogin.status === 401,
        '读接口的门与入参：别的领域 403、没有的数据集 404、limit 写坏 400、没登录 401', { cross: crossDept.status, missing: missing.status, badLimit: badLimit.status, noLogin: noLogin.status });
      // 真正的撤销之后再读：被撤的那批变成 undone，新出的撤销批次自己 op=undo 不可撤
      const undoB = await srv.call('POST', `/api/bench-views/sales-b/datasets/undo_ds/writes/${b}/undo`, { ...lead, body: { note: '负责人撤自己的批次' } });
      const after = (await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes', lead)).json?.writes ?? [];
      const afterMember = (await srv.call('GET', '/api/bench-views/sales-b/datasets/undo_ds/writes', member)).json?.writes ?? [];
      check(undoB.status === 200 && by(afterMember, b)?.undo_blocked === 'undone' && by(afterMember, b)?.can_undo === false && by(after, b)?.undo_blocked === 'undone' && after[0]?.op === 'undo' && after[0]?.undo_of === b && after[0]?.undo_blocked === 'op',
        '撤销后再读：那一批变成 undone，新出的撤销批次自己不可撤（op）', { status: undoB.status, head: after[0], b: by(after, b) });
    }
  }
  const denied = {};
  for (const [name, path] of [['别的领域的台', '/ops-b/datasets'], ['没绑的台', '/free/datasets'], ['没登记的台', '/ghost/datasets']]) denied[name] = `${await st(member, 'GET', path)}/${await st(member, 'PUT', `${path}/x`, COLS)}`;
  check(Object.values(denied).every((x) => x === '403/403'), '别的领域的台、没绑的台、没登记的台：读写都是 403（看不出台存不存在）', denied);
  r = await srv.call('GET', '/api/bench-views', other);
  const o1 = await st(other, 'GET', '/sales-b/datasets'), o2 = await st(other, 'GET', '/ops-b/datasets');
  check(r.json?.benches?.map((b) => b.slug).join() === 'ops-b' && o1 === 403 && o2 === 200, '别的领域的人：进不了这个领域的台，进得了自己的', { list: r.text.slice(0, 80), sales: o1, ops: o2 });
  // 旧的 dept:<x> 授予不再认（原来过渡期 dept:x 等同 area:x，过渡名单已随部门清退删掉）。给 ops 的成员再造一条生效的 dept:sales
  // （清退前发的那种，直接写库造）：领域 sales 在，这条照样不认——sales 的台读写 403、清单里没有。用完收回
  const oldDept = seed.grant('user:no-flag', 'dept-member', 'dept:sales', { reason: '合成：清退前发的部门授予' });
  const oldRow = db.prepare('SELECT principal_id, role, scope, status FROM grants WHERE id = ?').get(oldDept);
  const od = { read: await st(other, 'GET', '/sales-b/datasets'), write: await st(other, 'PUT', '/sales-b/datasets/x', COLS), list: (await srv.call('GET', '/api/bench-views', other)).json?.benches?.map((b) => b.slug).join() };
  const odOff = await srv.call('POST', `/api/grants/${oldDept}/revoke`, { body: { reason: '合成：用完收回' } });
  check(oldRow?.scope === 'dept:sales' && oldRow.status === 'active' && od.read === 403 && od.write === 403 && od.list === 'ops-b' && odOff.status === 200,
    '只持旧的 dept:sales 授予（领域 sales 在）：不再认，sales 的台读写都是 403、清单里没有', { oldRow, ...od, revoke: odOff.status });

  console.log('三、拍板');
  const seat = (await srv.call('POST', '/api/mcp/sessions', { ...token, body: { name: 'sess-d' } })).json;
  const grantBody = { session: 'sess-d', tools: ['dataset_list'] };
  const m1 = await st(member, 'PUT', '/sales-b/mcp-grants', grantBody), m2 = await st(member, 'GET', '/sales-b/mcp-grants');
  check(m1 === 403 && m2 === 200, '成员（只有读写）：看得到台上的授予，给不了', { put: m1, get: m2 });
  const l1 = await st(lead, 'PUT', '/sales-b/mcp-grants', grantBody), l2 = await st(lead, 'PUT', '/ops-b/mcp-grants', grantBody);
  check(l1 === 200 && l2 === 403 && db.prepare("SELECT granted_by FROM bench_mcp_grants WHERE bench = 'sales-b'").get()?.granted_by === 'user:strasse', '领域负责人：给得了自己领域的台，给不了别的领域的', { sales: l1, ops: l2 });
  const c1 = await st(lead, 'POST', '', { slug: 'sales-2', title: '销售二台', department: 'sales' });
  const c2 = await st(lead, 'POST', '', { slug: 'lead-ops', title: 'x', department: 'ops' }), c3 = await st(lead, 'POST', '', { slug: 'lead-free', title: 'x' });
  const c4 = await st(member, 'POST', '', { slug: 'member-b', title: 'x', department: 'sales' });
  check(c1 === 201 && c2 === 403 && c3 === 403 && c4 === 403 && db.prepare("SELECT COUNT(*) AS n FROM bench_views WHERE slug IN ('lead-ops', 'lead-free', 'member-b')").get().n === 0,
    '登记新台：领域负责人只能登记到自己领域（别的领域、不绑都不行）；成员不行', { own: c1, ops: c2, unbound: c3, member: c4 });
  const b1 = await st(lead, 'PUT', '/sales-b/binding', { department: 'ops' }), b2 = await st(member, 'PUT', '/sales-b/binding', { department: '' }), b3 = await st(token, 'PUT', '/sales-b/binding', { department: 'ops' });
  check(b1 === 403 && b2 === 403 && b3 === 403 && db.prepare("SELECT department_id FROM bench_views WHERE slug = 'sales-b'").get().department_id === 'sales', '改绑：领域负责人、成员、管理口令都不行', { lead: b1, member: b2, token: b3 });

  console.log('四、关系不带来权限');
  // 部门的成员表、负责人字段随部门清退删了；领域里成员、负责人都是授予，不带授予的关系只剩团队这一层。
  // 一个团队认领到 sales、系统管理员（root-admin）是它直接指定的团队负责人（都是确认过的关系，直接写库造；节点登记照「七」的写法，七里再写一遍不会重复）
  db.prepare("INSERT OR IGNORE INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('abcdef01', 'https://node.synthetic.invalid', 'sha256:abcdef0100000000000000000000000000000000000000000000000000000000', 'z', '0', '0')").run();
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) SELECT 'peer-tigers', peer_root, 'z', '', 'active', 'sha256:abcdef0100000000000000000000000000000000000000000000000000000000', 'seed', '0', '0' FROM a2a_roster_nodes WHERE host = 'abcdef01' ON CONFLICT(root_url) DO UPDATE SET status = 'active', key_fingerprint = CASE WHEN a2a_peers.key_fingerprint = '' THEN excluded.key_fingerprint ELSE a2a_peers.key_fingerprint END").run();
  db.prepare('INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run('abcdef01', 'z/canvas/lions', 'sales', 'admin-token', 1, 1);
  db.prepare('INSERT INTO team_leads (host, team, principal_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)').run('abcdef01', 'z/canvas/lions', 'user:root-admin', 'admin-token', 1);
  for (const t of ['teams', 'team_leads', 'seat_assignments']) db.prepare(`UPDATE ${t} SET peer_root = COALESCE((SELECT r.peer_root FROM a2a_roster_nodes r WHERE r.host = ${t}.host), ''), key_fingerprint = COALESCE((SELECT p.key_fingerprint FROM a2a_roster_nodes r JOIN a2a_peers p ON p.root_url = r.peer_root WHERE r.host = ${t}.host), '') WHERE peer_root = ''`).run(); // 种子行按当前名册记下节点
  // 关系确实成立：团队页（管理口令看）里 lions 挂在 sales 下，root-admin 是它直接指定的负责人
  const lions = (await srv.call('GET', '/api/teams', token)).json?.departments?.find((d) => d.id === 'sales')?.teams?.find((t) => t.team === 'z/canvas/lions');
  const NINE = [['GET', ''], ['GET', '/sales-b/datasets'], ['PUT', '/sales-b/datasets/x', COLS], ['GET', '/sales-b/render'], ['GET', '/sales-b/log'], ['GET', '/sales-b/mcp-grants'], ['PUT', '/sales-b/mcp-grants', grantBody], ['POST', '', { slug: 'sys-b', title: 'x', department: 'sales' }], ['PUT', '/sales-b/binding', { department: 'ops' }]];
  const got = []; for (const [m, path, body] of NINE) got.push(await st(sys, m, path, body));
  check(!!lions?.leads?.some((l) => l.principal === 'user:root-admin' && l.source === 'explicit') && got.every((x) => x === 403),
    '一个人是认领到这个领域的团队的负责人（关系成立、属主确认过）：没有授予，对这个领域的台照样 403（清单、读、写、拍板、登记、改绑）', { leads: lions?.leads, got: got.join() });

  console.log('五、授予要放行');
  // dept: 范围的授予一律 422 dept_scope_closed：系统管理员新起草的拒；清退前就在待核的那条（直接写库造），属主也放行不了，一直停在待核
  const fresh = await srv.call('POST', '/api/grants', { ...token, body: { principal: 'user:root-admin', role: 'dept-member', scope: 'dept:sales', reason: '合成：系统管理员起草' } });
  const oldPending = seed.grant('user:root-admin', 'dept-member', 'dept:sales', { reason: '合成：清退前起草、待核', to: 'pending' });
  const oldApprove = await srv.call('POST', `/api/grants/${oldPending}/approve`);
  const oldState = db.prepare('SELECT status FROM grants WHERE id = ?').get(oldPending)?.status;
  const oldRead = await st(sys, 'GET', '/sales-b/datasets');
  check(fresh.status === 422 && fresh.json?.error === 'dept_scope_closed' && oldApprove.status === 422 && oldApprove.json?.error === 'dept_scope_closed' && oldState === 'pending' && oldRead === 403,
    'dept: 范围的授予：系统管理员新起草 422；清退前就在待核的那条属主也放行不了（422 dept_scope_closed，仍是待核），照样 403', { fresh: fresh.text.slice(0, 120), approve: oldApprove.text.slice(0, 120), state: oldState, read: oldRead });
  // 领域范围的授予要放行：管理口令（系统管理员）起草、提交一条 sales 的成员授予，自己放行不了；停在待放行时 403，属主放行后才通
  const draft = await srv.call('POST', '/api/grants', { ...token, body: { principal: 'user:root-admin', role: 'dept-member', scope: 'area:sales', reason: '合成：系统管理员起草' } });
  const gid = draft.json?.grant?.id;
  const sub = await srv.call('POST', `/api/grants/${gid}/submit`, token);
  const self = await srv.call('POST', `/api/grants/${gid}/approve`, token);
  const pend = await st(sys, 'GET', '/sales-b/datasets');
  check(draft.status < 300 && Number.isInteger(gid) && sub.status < 300 && self.status >= 400 && pend === 403, '系统管理员起草、提交领域范围（area:sales）的授予，自己放行不了；停在待放行时仍是 403', { draft: draft.text.slice(0, 120), submit: sub.status, approve: self.status, read: pend });
  const rel2 = await srv.call('POST', `/api/grants/${gid}/approve`);
  const ok1 = await st(sys, 'GET', '/sales-b/datasets'), ok2 = await st(sys, 'GET', '/ops-b/datasets');
  check(rel2.status < 300 && ok1 === 200 && ok2 === 403, '属主放行之后：进得了这个领域的台，别的领域的照样进不了', { approve: rel2.status, sales: ok1, ops: ok2 });

  console.log('六、改绑');
  // 改绑之前：sess-d 在这个台上有领域负责人批的一个工具，另有一条没定的申请
  const askD = await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${seat.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'access_request', arguments: { tools: ['dataset_snapshots@bench:sales-b'], reason: '改绑之前提的' } } } });
  const call = async (tk, name, args) => {
    const response = await srv.call('POST', '/mcp', {
      headers: { authorization: `Bearer ${tk}` },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
    return response.json;
  };
  const datasetsReturned = (reply) => {
    if (!reply?.result || reply.error !== undefined || reply.result.isError === true) return false;
    try { return Array.isArray(JSON.parse(reply.result.content[0].text).datasets); } catch { return false; }
  };
  const forbiddenWithoutData = (reply) => {
    const result = reply?.result;
    if (reply?.error !== undefined || result?.isError !== true || result.structuredContent !== undefined
      || result.content?.length !== 1 || result.content[0]?.type !== 'text') return false;
    const text = result.content[0].text;
    if (typeof text !== 'string') return false;
    const lines = text.split('\n');
    if (lines.length !== 2 || !lines[0].startsWith('执行失败：')) return false;
    try {
      const payload = JSON.parse(lines[1]);
      return payload.ok === false && payload.code === 'forbidden'
        && typeof payload.error === 'string' && typeof payload.hint === 'string'
        && Object.keys(payload).length === 4;
    } catch { return false; }
  };
  const toolD = () => call(seat.token, 'dataset_list', { bench: 'sales-b' });
  const beforeMove = await toolD();
  r = await srv.call('PUT', '/api/bench-views/sales-b/binding', { ...boss, body: { department: 'ops', note: '划给运营' } });
  const a1 = await st(member, 'GET', '/sales-b/datasets'), a2 = await st(other, 'GET', '/sales-b/datasets'), a3 = await st(lead, 'PUT', '/sales-b/mcp-grants', grantBody);
  check(r.status === 200 && r.json?.changed === true && a1 === 403 && a2 === 200 && a3 === 403, '管理层把台改绑到别的领域：原领域的人（含负责人）立即进不来，新领域的人进得来', { put: r.status, old: a1, now: a2, oldLead: a3 });
  // 改绑之后，新领域的人用旧领域的人用过的键、发同样的内容：等于没人用过，拿不到那个人那次写入的结果
  const moved1 = await srv.call('POST', '/api/bench-views/sales-b/datasets/mine/rows?op=replace', { ...other, headers: { ...other.headers, 'idempotency-key': 'shared-key-0001' }, raw: JSON.stringify([{ a: 'member-wrote-this' }]) });
  const moved2 = await srv.call('POST', '/api/bench-views/sales-b/datasets/mine/rows?op=replace', { ...other, headers: { ...other.headers, 'idempotency-key': 'shared-key-0001' }, raw: JSON.stringify([{ a: 'something-else' }]) });
  check(moved1.status === 200 && moved1.json?.duplicate === undefined && moved2.status === 409, '改绑之后新领域的人用旧领域的人用过的幂等键：同样的内容也不算重复（拿不到旧结果）；冲突只和他自己的那次比', { same: `${moved1.status}/${moved1.json?.duplicate}`, own: moved2.status });
  const afterMove = await toolD();
  const moved = { grants: db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE bench = 'sales-b'").get().n, pending: db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_requests WHERE bench = 'sales-b' AND status = 'pending'").get().n,
    note: db.prepare("SELECT note, decided_by FROM bench_mcp_requests WHERE bench = 'sales-b' AND status = 'rejected' ORDER BY id DESC").get(), audit: db.prepare("SELECT actor, tools, note FROM bench_mcp_audit WHERE bench = 'sales-b' AND action = 'revoke' ORDER BY id DESC").get() };
  check(askD.status === 200 && datasetsReturned(beforeMove) && forbiddenWithoutData(afterMove) && r.json?.revoked_mcp_grants === 1 && r.json?.rejected_mcp_requests === 1 && moved.grants === 0 && moved.pending === 0
    && moved.note?.decided_by === 'user:alpha' && /改绑/.test(moved.note?.note ?? '') && moved.audit?.actor === 'user:alpha' && moved.audit.tools === '["dataset_list"]' && /改绑/.test(moved.audit.note),
    '改绑时：原领域批给 MCP 会话的授予全部收回（会话立即调不了）、没定的申请驳回并写明原因，应答里有数，留痕记是谁', { beforeMove, afterMove, resp: r.text.slice(0, 200), moved });
  // 解绑、从没绑到绑上，同样是台换了主人：各自也要收回授予、驳回申请
  const askSeat = (tools) => srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${seat.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'access_request', arguments: { tools, reason: '改绑之前提的' } } } });
  const mcpState = () => ({ grants: db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE bench = 'sales-b'").get().n, pending: db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_requests WHERE bench = 'sales-b' AND status = 'pending'").get().n });
  const rejectLog = () => db.prepare("SELECT COUNT(*) AS n FROM bench_mcp_audit WHERE bench = 'sales-b' AND action = 'reject' AND actor = 'user:alpha' AND request_id IS NOT NULL").get().n;
  const p1 = await st(boss, 'PUT', '/sales-b/mcp-grants', grantBody); await askSeat(['view_get@bench:sales-b']);
  const beforeUnbind = { ...mcpState(), tool: await toolD() };
  r = await srv.call('PUT', '/api/bench-views/sales-b/binding', { ...boss, body: { department: '' } });
  const u1 = await st(other, 'GET', '/sales-b/datasets'), u2 = await st(boss, 'GET', '/sales-b/datasets');
  check(r.status === 200 && u1 === 403 && u2 === 200, '解绑之后：只有管理层进得来', { other: u1, boss: u2 });
  const afterUnbind = { ...mcpState(), tool: await toolD() };
  check(p1 === 200 && beforeUnbind.grants === 1 && beforeUnbind.pending === 1 && datasetsReturned(beforeUnbind.tool) && r.json?.revoked_mcp_grants === 1 && r.json?.rejected_mcp_requests === 1 && afterUnbind.grants === 0 && afterUnbind.pending === 0 && forbiddenWithoutData(afterUnbind.tool) && rejectLog() === 2,
    '绑着的台解绑：原来的 MCP 授予没了、没定的申请被驳回（驳回也各留一行痕）', { beforeUnbind, afterUnbind, resp: r.text.slice(0, 160), rejectLog: rejectLog() });
  const p2 = await st(boss, 'PUT', '/sales-b/mcp-grants', grantBody); await askSeat(['view_versions@bench:sales-b']);
  const beforeBind = { ...mcpState(), tool: await toolD() };
  r = await srv.call('PUT', '/api/bench-views/sales-b/binding', { ...boss, body: { department: 'sales' } });
  const afterBind = { ...mcpState(), tool: await toolD() };
  check(p2 === 200 && beforeBind.grants === 1 && beforeBind.pending === 1 && datasetsReturned(beforeBind.tool) && r.json?.revoked_mcp_grants === 1 && r.json?.rejected_mcp_requests === 1 && afterBind.grants === 0 && afterBind.pending === 0 && forbiddenWithoutData(afterBind.tool) && rejectLog() === 3,
    '没绑的台（管理层批过授予）绑到领域：同样收回、驳回', { beforeBind, afterBind, resp: r.text.slice(0, 160) });
  const again = await srv.call('PUT', '/api/bench-views/sales-b/binding', { ...boss, body: { department: 'sales' } });
  const bad = await st(boss, 'PUT', '/sales-b/binding', {}), bad2 = await st(boss, 'PUT', '/ghost/binding', { department: 'sales' });
  // 改绑只认领域：没有领域 x 回 404（没有领域 x），领域撤了回 409（一、里建好又撤掉的 gone）
  const bad3 = await srv.call('PUT', '/api/bench-views/sales-b/binding', { ...boss, body: { department: 'nope' } }), bad4 = await srv.call('PUT', '/api/bench-views/sales-b/binding', { ...boss, body: { department: 'gone' } });
  const audit = db.prepare("SELECT action, before, after, actor FROM bench_bind_audit WHERE slug = 'sales-b' ORDER BY id").all();
  check(again.json?.changed === false && again.json?.revoked_mcp_grants === 0 && bad === 400 && bad2 === 404
    && bad3.status === 404 && (bad3.json?.message ?? '').includes('没有领域 nope') && bad4.status === 409 && (bad4.json?.message ?? '').includes('已经撤了')
    && audit.map((x) => `${x.action}:${x.before}>${x.after}`).join() === 'bind:>sales,bind:sales>ops,unbind:ops>,bind:>sales' && audit.every((x) => x.actor === 'user:alpha'),
    '改绑留痕：谁、从哪到哪；和现在一样的不记；没写 department、台没登记、没有的领域（404 没有领域 x）、撤了的领域（409）都拒', { audit, bad, bad2, bad3: bad3.text.slice(0, 100), bad4: bad4.text.slice(0, 100) });

  console.log('七、细到团队的台');
  // 团队归属绑节点：这个 host 要在名册里、根地址在对端登记里启用、有指纹（合成的）
  db.prepare("INSERT OR IGNORE INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('abcdef01', 'https://node.synthetic.invalid', 'sha256:abcdef0100000000000000000000000000000000000000000000000000000000', 'z', '0', '0')").run();
  db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) SELECT 'peer-tigers', peer_root, 'z', '', 'active', 'sha256:abcdef0100000000000000000000000000000000000000000000000000000000', 'seed', '0', '0' FROM a2a_roster_nodes WHERE host = 'abcdef01' ON CONFLICT(root_url) DO UPDATE SET status = 'active', key_fingerprint = CASE WHEN a2a_peers.key_fingerprint = '' THEN excluded.key_fingerprint ELSE a2a_peers.key_fingerprint END").run();
  db.prepare('INSERT INTO teams (host, team, department_id, claimed, claimed_by, claimed_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run('abcdef01', 'z/canvas/tigers', 'sales', 'admin-token', 1, 1);
  for (const t of ['teams', 'team_leads', 'seat_assignments']) db.prepare(`UPDATE ${t} SET peer_root = COALESCE((SELECT r.peer_root FROM a2a_roster_nodes r WHERE r.host = ${t}.host), ''), key_fingerprint = COALESCE((SELECT p.key_fingerprint FROM a2a_roster_nodes r JOIN a2a_peers p ON p.root_url = r.peer_root WHERE r.host = ${t}.host), '') WHERE peer_root = ''`).run(); // 种子行按当前名册记下节点
  r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'team-b', title: '团队台', department: 'ops', team_host: 'abcdef01', team: 'z/canvas/tigers' } });
  check(r.status === 400, '团队没有认领到这个领域：绑不上', r.text.slice(0, 100));
  r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'team-b', title: '团队台', department: 'sales', team_host: 'abcdef01', team: 'z/canvas/tigers' } });
  const t1 = await st(member, 'GET', '/team-b/datasets'), t2 = await st(member, 'PUT', '/team-b/datasets/x', COLS), t3 = await st(lead, 'PUT', '/team-b/datasets/x', COLS);
  check(r.status === 201 && t1 === 403 && t2 === 403 && t3 === 200, '同领域、不在这个团队里的成员：进不来；领域负责人进得来', { create: r.status, read: t1, write: t2, lead: t3 });
  db.prepare('INSERT INTO team_leads (host, team, principal_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)').run('abcdef01', 'z/canvas/tigers', 'user:beta', 'admin-token', 1);
  db.prepare('INSERT INTO team_leads (host, team, principal_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)').run('abcdef01', 'z/canvas/tigers', 'user:no-flag', 'admin-token', 1);
  for (const t of ['teams', 'team_leads', 'seat_assignments']) db.prepare(`UPDATE ${t} SET peer_root = COALESCE((SELECT r.peer_root FROM a2a_roster_nodes r WHERE r.host = ${t}.host), ''), key_fingerprint = COALESCE((SELECT p.key_fingerprint FROM a2a_roster_nodes r JOIN a2a_peers p ON p.root_url = r.peer_root WHERE r.host = ${t}.host), '') WHERE peer_root = ''`).run(); // 种子行按当前名册记下节点
  const t4 = await st(member, 'PUT', '/team-b/datasets/y', COLS), t5 = await st(other, 'PUT', '/team-b/datasets/z', COLS), t6 = await st(other, 'GET', '/team-b/datasets');
  check(t4 === 200 && t5 === 403 && t6 === 403, '设成团队负责人之后：有这个领域授予的人进得来；没有这个领域授予的人（别的领域的）当了团队负责人也进不来', { withGrant: t4, noGrantWrite: t5, noGrantRead: t6 });
  r = await srv.call('GET', '/api/bench-views', member);
  check(r.json?.benches?.map((b) => b.slug).sort().join() === 'sales-2,sales-b,team-b', '清单跟着变：现在进得去的三个', r.text.slice(0, 200));

  console.log('七之二、席位不按领域认');
  // 团队已经认领到 sales（上面那一行）。名册里放一个这个团队的席位，再给它一个同名的 MCP 会话：
  // 团队挂在领域下不等于席位能碰这个领域的台——席位没有授予这一层，在「认领要业务侧放行」做完之前只认按台批的授予（3b）
  db.prepare("INSERT INTO a2a_roster_nodes (host, peer_root, key_fingerprint, peer_zone, reported_at, received_at) VALUES ('abcdef01', 'https://node.synthetic.invalid', 'sha256:abcdef0100000000000000000000000000000000000000000000000000000000', 'z', ?, ?) ON CONFLICT(peer_root, key_fingerprint) DO UPDATE SET reported_at = excluded.reported_at, received_at = excluded.received_at").run(Date.now(), Date.now());
  db.prepare("INSERT INTO a2a_roster_node_seats (peer_root, key_fingerprint, host, team, seat, seat_id, name, role, online, queued, last_active_at, first_seen_at) VALUES ('https://node.synthetic.invalid', 'sha256:abcdef0100000000000000000000000000000000000000000000000000000000', 'abcdef01', 'z/canvas/tigers', 'seat-t', 'sid-seat-t', 'seat-t', 'member', 1, 0, ?, ?)").run(Date.now(), Date.now());
  const seatT = (await srv.call('POST', '/api/mcp/sessions', { ...token, body: { name: 'sess-t' } })).json;
  const s1 = await call(seatT.token, 'dataset_list', { bench: 'team-b' }), s2 = await call(seatT.token, 'dataset_list', { bench: 'sales-b' }), s3 = await call(seatT.token, 'dataset_query', { bench: 'team-b', query: { dataset: 'x' } });
  const listed = ((await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${seatT.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json?.result?.tools ?? []).map((t) => t.name);
  check(typeof seatT?.token === 'string' && forbiddenWithoutData(s1) && forbiddenWithoutData(s2) && forbiddenWithoutData(s3) && !listed.includes('dataset_list') && db.prepare('SELECT COUNT(*) AS n FROM bench_mcp_grants WHERE session_id = ?').get(seatT.id).n === 0,
    '团队认领到领域之后，这个团队的席位仍调不了这个领域的台（细到这个团队的台也不行）：没有按台授予时返回 forbidden 且不带数据', { team: s1, dept: s2, query: s3 });
  const g1 = await st(lead, 'PUT', '/team-b/mcp-grants', { session: 'sess-t', tools: ['dataset_list'] });
  const s4 = await call(seatT.token, 'dataset_list', { bench: 'team-b' }), s5 = await call(seatT.token, 'dataset_list', { bench: 'sales-b' });
  check(g1 === 200 && datasetsReturned(s4) && forbiddenWithoutData(s5), '领域负责人按台批给它之后：批了的那个台调得了，同领域别的台照样不行', { grant: g1, granted: s4, other: s5 });

  r = await srv.call('PUT', '/api/bench-views/team-b/binding', { ...boss, body: { department: 'sales' } });
  const kept = await call(seatT.token, 'dataset_list', { bench: 'team-b' });
  check(r.status === 200 && r.json?.changed === true && r.json.revoked_mcp_grants === 0 && datasetsReturned(kept), '同一个领域里从细到团队放开：领域没变，已有的 MCP 授予不动', { resp: r.text.slice(0, 160), kept });
  await srv.call('PUT', '/api/bench-views/team-b/binding', { ...boss, body: { department: 'sales', team_host: 'abcdef01', team: 'z/canvas/tigers' } });

  console.log('八、「等你拍板」');
  const ask = async (tools) => (await srv.call('POST', '/mcp', { headers: { authorization: `Bearer ${seat.token}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'access_request', arguments: { tools, reason: '合成' } } } })).status;
  await ask(['dataset_query@bench:sales-b']); await ask(['dataset_query@bench:ops-b']);
  const mine = async (opts) => { const v = (await srv.call('GET', '/api/attention', opts)).json; return { ids: (v?.items ?? []).filter((x) => x.source === 'bench-mcp').map((x) => x.source_id.split(':')[0]).sort().join(), visible: v?.sources?.['bench-mcp']?.visible }; };
  const vLead = await mine(lead), vMember = await mine(member), vBoss = await mine(boss), vSys = await mine(sys);
  check(vLead.ids === 'sales-b' && vLead.visible === true && vBoss.ids === 'ops-b,sales-b' && vMember.ids === '' && vMember.visible === false && vSys.ids === '' && vSys.visible === false,
    '领域负责人只看到自己领域的台上的申请；管理层看到全部；成员（没有拍板）看不到这一类', { lead: vLead, member: vMember, boss: vBoss, sys: vSys });
  const reqOps = db.prepare("SELECT id FROM bench_mcp_requests WHERE bench = 'ops-b' AND status = 'pending'").get().id, reqSales = db.prepare("SELECT id FROM bench_mcp_requests WHERE bench = 'sales-b' AND status = 'pending'").get().id;
  const dOps = await st(lead, 'POST', `/ops-b/mcp-requests/${reqOps}`, { approve: true }), dSales = await st(lead, 'POST', `/sales-b/mcp-requests/${reqSales}`, { approve: true });
  check(dOps === 403 && dSales === 200, '领域负责人批：自己领域的台上的批得了，别的领域的批不了', { ops: dOps, sales: dSales });

  console.log('九、对应市场登记的台');
  const mkWb = async (name, path) => (await srv.call('POST', '/api/workbenches', { ...token, body: { name, url: `http://127.0.0.1:9/${path}`, type: 'web', description: `用途·${name}` } })).json?.id;
  const wbA = await mkWb('合成·登记台甲', 'a'), wbB = await mkWb('合成·登记台乙', 'b');
  const benchOf = async (opts, slug) => (await srv.call('GET', '/api/bench-views', opts)).json?.benches?.find((b) => b.slug === slug);
  const beforeLink = await srv.call('GET', '/api/bench-views', boss);
  check(Number.isInteger(wbA) && Number.isInteger(wbB) && beforeLink.json?.benches?.every((b) => b.workbench_id === null), '（准备）登记两个市场的台；还没对应时，清单里每个台的 workbench_id 都是 null', beforeLink.json?.benches?.map((b) => [b.slug, b.workbench_id]));
  r = await srv.call('PUT', '/api/bench-views/sales-b/workbench', { ...boss, body: { workbench_id: wbA, note: '合成' } });
  check(r.status === 200 && r.json?.changed === true && r.json?.bench?.workbench_id === wbA && (await benchOf(boss, 'sales-b'))?.workbench_id === wbA, '管理层把销售台对应到登记台甲：清单里带上台号', r.text.slice(0, 160));
  const seenByMember = await benchOf(member, 'sales-b');
  const otherList = await srv.call('GET', '/api/bench-views', other);
  check(seenByMember?.workbench_id === wbA && !otherList.json?.benches?.some((b) => b.slug === 'sales-b' || b.workbench_id === wbA), '本领域的人在清单里看得到这个对应；别的领域的人清单里没有这个台，也就看不出登记台甲有没有视图', { member: seenByMember?.workbench_id, other: otherList.json?.benches?.map((b) => [b.slug, b.workbench_id]) });
  const noRight = { lead: await st(lead, 'PUT', '/sales-b/workbench', { workbench_id: null }), member: await st(member, 'PUT', '/sales-b/workbench', { workbench_id: null }), token: (await srv.call('PUT', '/api/bench-views/sales-b/workbench', { ...token, body: { workbench_id: null } })).status, leadCreate: await st(lead, 'POST', '', { slug: 'lead-wb', title: 'x', department: 'sales', workbench_id: wbB }) };
  check(Object.values(noRight).every((x) => x === 403) && (await benchOf(boss, 'sales-b'))?.workbench_id === wbA && !(await benchOf(boss, 'lead-wb')), '领域负责人、成员、管理口令改对应：403；领域负责人登记新台时带台号：403（没登记出来）；对应没变', noRight);
  const badLink = { taken: await st(boss, 'PUT', '/ops-b/workbench', { workbench_id: wbA }), text: await st(boss, 'PUT', '/ops-b/workbench', { workbench_id: String(wbB) }), zero: await st(boss, 'PUT', '/ops-b/workbench', { workbench_id: 0 }), missing: await st(boss, 'PUT', '/ops-b/workbench', { workbench_id: 999999 }), none: await st(boss, 'PUT', '/ops-b/workbench', {}), extra: await st(boss, 'PUT', '/ops-b/workbench', { workbench_id: wbB, x: 1 }), ghost: await st(boss, 'PUT', '/ghost/workbench', { workbench_id: wbB }) };
  check(badLink.taken === 409 && badLink.text === 400 && badLink.zero === 400 && badLink.missing === 404 && badLink.none === 400 && badLink.extra === 400 && badLink.ghost === 404 && (await benchOf(boss, 'ops-b'))?.workbench_id === null,
    '登记台甲已经对应了别的视图台：409；台号写成文字、0、不存在、没给、多给键：拒；没登记的视图台：404；运营台的对应没变', badLink);
  r = await srv.call('POST', '/api/bench-views', { ...boss, body: { slug: 'wb-born', title: '登记时就对应', workbench_id: wbB } });
  check(r.status === 201 && r.json?.bench?.workbench_id === wbB && (await benchOf(boss, 'wb-born'))?.workbench_id === wbB, '管理层登记新台时带台号：直接对应上', r.text.slice(0, 160));
  r = await srv.call('DELETE', `/api/workbenches/${wbB}`, token);
  // 第 3 步起删卡片连带删它的台（台库是空的：不用确认、不留备份）。原来是「台留着、对应读作 null」
  check(r.status === 200 && !(await benchOf(boss, 'wb-born')), '登记台乙删掉之后：对应的视图台一起删了（台库是空的，不用确认）', r.text.slice(0, 160));
  await srv.call('PUT', '/api/workbenches/' + wbA + '/vars/kpi', { body: { value: 42 } });
  await srv.call('PUT', '/api/workbenches/' + wbA + '/vars/not_selected', { body: { value: 123456 } });
  const saved = await srv.call('GET', '/api/bench-views/sales-b/view', boss);
  const doc = { title: '合成领域引用', views: [{ key: 'v', title: 'v', blocks: [{ type: 'stat', value: { var: 'kpi' } }] }] };
  const published = await srv.call('PUT', '/api/bench-views/sales-b/view', { ...boss, body: { doc, base: saved.json?.view?.active_version ?? 0, note: '合成发布一个数' } });
  const shown = await srv.call('GET', '/api/bench-views/sales-b/render', member);
  const direct = await srv.call('GET', '/api/workbenches/' + wbA + '/vars/kpi', member);
  check(published.status === 200 && shown.status === 200 && shown.json?.blocks?.[0]?.data?.rows?.[0]?.[shown.json.blocks[0].value] === 42 && direct.status === 403 && !shown.text.includes('not_selected') && !shown.text.includes('123456'), '领域读者只见视图显式发布的数，不获得变量接口权或未引用值', { publish: published.status, render: shown.status, direct: direct.status });
  const extraKey = await srv.call('GET', '/api/bench-views/sales-b/render?var=not_selected', member);
  check(extraKey.status === 200 && extraKey.json?.blocks?.[0]?.error?.code === 'invalid' && !extraKey.json.blocks[0].data, '领域读者不能从 render 参数选其他 key');
  const revokedReader = await srv.call('POST', '/api/grants/' + grantIds.get('user:beta') + '/revoke', { body: { reason: '合成：收回读者授予' } });
  const readerAfterRevoke = await srv.call('GET', '/api/bench-views/sales-b/render', member);
  const bossAfterRevoke = await srv.call('GET', '/api/bench-views/sales-b/render', boss);
  check(revokedReader.status === 200 && readerAfterRevoke.status === 403 && !readerAfterRevoke.text.includes('42') && bossAfterRevoke.status === 200, '读者授予收回：下一次取数立即拒绝，未撤权读者照常', { revoke: revokedReader.status, denied: readerAfterRevoke.status, control: bossAfterRevoke.status });
  r = await srv.call('PUT', '/api/bench-views/sales-b/workbench', { ...boss, body: { workbench_id: null } });
  const againLink = await srv.call('PUT', '/api/bench-views/sales-b/workbench', { ...boss, body: { workbench_id: null } });
  const trailLink = db.prepare("SELECT before, after, actor FROM bench_bind_audit WHERE slug = 'sales-b' AND action = 'workbench' ORDER BY id").all();
  check(r.status === 200 && r.json?.bench?.workbench_id === null && againLink.json?.changed === false && trailLink.length === 2 && trailLink[0].after === String(wbA) && trailLink[1].before === String(wbA) && trailLink[1].after === '' && trailLink.every((t) => t.actor === 'user:alpha'),
    '去掉对应：null；和现在一样的不留痕；对上、去掉各留一行，记的是管理层这个人', { trailLink, again: againLink.json?.changed });

  console.log('十、主体停用');
  await srv.call('POST', '/api/principals/disable', { body: { id: 'user:beta', reason: '合成' } });
  const off1 = await st(member, 'GET', '/sales-b/datasets');
  check(off1 === 401 || off1 === 403, '主体停用之后：进不来', off1);
} catch (e) {
  fail++; console.log(`  ✗ 中途抛错：${e?.stack ?? e}`);
} finally {
  for (const d of openDbs) d.close();
  for (const s of running) await s.stop();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`bench-views-dept-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
