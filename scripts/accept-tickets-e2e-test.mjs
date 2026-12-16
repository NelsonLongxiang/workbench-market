#!/usr/bin/env node
// ci-suite: identity
/**
 * 验收一次性票据的端到端（#1582）。起隔离实例（假的登录提供方，NODE_ENV=test），走真实 HTTP。
 *
 *   一、开关：WM_ACCEPT_TICKETS 缺省关——签票、认票两条路由都回 404（不认人）；值不合法拒绝启动；显式 on 才开
 *   二、认人：没登录 401；管理口令 403；跨站 403；停用的主体 403
 *   三、权限：两个动作独立——只有「仅提交」的人签不了 decide；只有「验收」的人签不了 request；
 *       自定义角色里单独授到 bench:<台> 范围就能签；没有授予的人 403，且看不出台存不存在
 *   四、签票的服务端校验：伪造的结果、未知字段、重复轮次、request 带结论、退回不填原因、指纹写法不对、
 *       视图版本不存在、回跳地址不在台登记的应用路径下（外域、协议相对、别的应用）——都 400
 *   五、认票（托管应用服务端，不登录）：单张通过；逐项返回 { round, ok, at }；写入人记签票本人（查 bs_writes）
 *   六、认票的服务端拒绝：伪造的票、过期的票、重放（同一张票第二次）、换项（拿别的台的票）、
 *       签票后权限被撤（逐项 forbidden）、指纹对不上（fingerprint_mismatch）、该轮已有结论（already_decided）
 *   七、多张：一张票三项，逐项各自成功或各自失败，互不影响
 *   八、并发同一轮：两个会话各签一张票，同一轮并发认票，恰好一个成功、一个 already_decided，accept_records 里只有一行
 *   九、退回必须填原因：签票时就拒（400），认票时不会出现没有原因的退回
 *
 *   node scripts/accept-tickets-e2e-test.mjs              测本仓库
 *   node scripts/accept-tickets-e2e-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `accept-tickets-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-accept-tickets-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.62' };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }
const fp = (n) => (n.toString(16).padStart(64, '0'));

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
    throw instanceStartError(`隔离实例 ${name} 没起来`, log);
  }
  if (expectFail) { await stop(); return { failed: false, log }; }
  const call = async (method, path, init = {}, inlineBody) => {
    const { headers = {}, body = inlineBody ?? init.body, session } = init;
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    try {
      const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(60000) });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
      return { status: res.status, text, json };
    } catch (e) { return { status: 0, text: String(e?.name ?? e), json: null }; }
  };
  return { name, base, host: new URL(base).host, data, stop, call, log: () => log };
}
/** 起不来时区分环境问题和被测行为失败：环境问题有限次重试（CONTRIBUTING：测试里起隔离实例） */
const bootRetry = (name, extraEnv = {}, opts = {}) => startWithEnvironmentRetry(() => boot(name, extraEnv, opts), { label: `实例 ${name}` });

try {
  console.log('一、开关：缺省关');
  const dflt = await bootRetry('default');
  for (const s of [SESSIONS.admin, SESSIONS.alpha]) await dflt.call('GET', '/api/auth/viewer', { session: s });
  let r = await dflt.call('POST', '/api/bench-views/x/accept-tickets', { headers: { ...REMOTE, origin: `http://${dflt.host}`, 'sec-fetch-site': 'same-origin' }, session: SESSIONS.admin, body: {} });
  check(r.status === 404 && r.json?.error === 'accept_tickets_off', '缺省不设开关：签票 404（accept_tickets_off）', r.text.slice(0, 80));
  r = await dflt.call('POST', '/api/bench-views/x/accept-redeem', { headers: REMOTE, body: { ticket: 'x' } });
  check(r.status === 404 && r.json?.error === 'accept_tickets_off', '缺省不设开关：认票 404，而且是在认人之前就回了', r.text.slice(0, 80));
  r = await dflt.call('POST', '/api/bench-views/x/accept-redeem', { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { ticket: 'x' } });
  check(r.status === 404, '缺省不设开关：带管理口令也是 404', r.status);
  await dflt.stop();
  const explicit = await bootRetry('explicit-off', { WM_ACCEPT_TICKETS: 'off' });
  r = await explicit.call('POST', '/api/bench-views/x/accept-tickets', { headers: REMOTE, session: SESSIONS.admin, body: {} });
  check(r.status === 404, '显式 off：签票 404', r.status);
  await explicit.stop();
  const bad = await bootRetry('bad', { WM_ACCEPT_TICKETS: 'yes' }, { expectFail: true });
  check(bad.failed && bad.refused && /WM_ACCEPT_TICKETS/.test(bad.log), '开关的值不合法：拒绝启动，说清是哪个变量', bad.log.slice(-200));

  const gh = await startFakeGithub();
  const srv = await bootRetry('on', { WM_ACCEPT_TICKETS: 'on', WM_GITHUB_API: gh.api, MARKET_PUBLIC_URL: 'http://accept.invalid' });
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const who = (session) => ({ headers: { ...REMOTE, ...same }, session });
  const cli = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
  // 属主＝本机命令行：回环、不带浏览器标记、不带管理口令、不带 x-forwarded-for（grants.ts 的 actorOf / approverOf）
  const owner = { headers: {} };
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) await srv.call('GET', '/api/auth/viewer', { session: s });
  // 属主（本机命令行）起草、提交、放行
  const activate = async (body) => { const d = await srv.call('POST', '/api/grants', { ...owner, body: { reason: '合成：验收票', ...body } }); const id = d.json?.grant?.id; await srv.call('POST', `/api/grants/${id}/submit`, owner); const a = await srv.call('POST', `/api/grants/${id}/approve`, owner); return { id, ok: a.status >= 200 && a.status < 300, d, a }; };
  const mgrG = await activate({ principal: 'user:alpha', role: 'management', scope: '*' });
  check(mgrG.ok, '（准备）alpha 拿到管理层（建台、建数据集用）', { d: mgrG.d.status, a: mgrG.a.status, t: mgrG.a.text.slice(0, 100) });
  const mgr = who(SESSIONS.alpha), nobody = who(SESSIONS.beta);
  const B = '/api/bench-views/demo';
  r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '验收票台' } });
  check(r.status === 201, '（准备）登记台', r.text.slice(0, 100));
  // 两个数据集：accept_rounds（轮次，主键 round）和 accept_records（结论，主键 round）
  r = await srv.call('PUT', `${B}/datasets/accept_rounds`, { ...mgr, body: { title: '验收轮次', key: ['round'], columns: [{ name: 'round', type: 'integer', label: '轮次' }, { name: 'fingerprint', type: 'text', label: '指纹' }, { name: 'status', type: 'text', label: '状态' }] } });
  check(r.status === 200, '（准备）建 accept_rounds（主键 round）', r.text.slice(0, 100));
  r = await srv.call('PUT', `${B}/datasets/accept_records`, { ...mgr, body: { title: '验收记录', key: ['round'], columns: [{ name: 'round', type: 'integer', label: '轮次' }, { name: 'fingerprint', type: 'text', label: '指纹' }, { name: 'view', type: 'text', label: '视图' }, { name: 'version', type: 'integer', label: '版本' }, { name: 'kind', type: 'text', label: '类别' }, { name: 'decision', type: 'text', label: '结论' }, { name: 'reason', type: 'text', label: '原因' }] } });
  check(r.status === 200, '（准备）建 accept_records（主键 round：同一轮只能有一条）', r.text.slice(0, 100));
  const rounds = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ round: n, fingerprint: fp(n) }));
  r = await srv.call('POST', `${B}/datasets/accept_rounds/rows?op=replace`, { ...mgr, body: rounds });
  check(r.status === 200, '（准备）写 7 轮', r.text.slice(0, 100));
  // 台对应的托管应用：登记一张卡片（url 是应用路径），再把台关联到它
  // 托管应用是一个自产台：市场只给已发布的台登记内部路径的卡片（url-admission），所以先经替身仓库发布它
  const pub = await ghPublish(srv.base, gh, { slug: 'accept-host', title: '合成·验收托管应用', files: [{ path: 'index.html', content: '<h1>合成</h1>' }] }, { 'X-Admin-Token': ADMIN_TOKEN });
  check(pub.status < 300, '（准备）发布托管应用（自产台 accept-host）', (await pub.text()).slice(0, 120));
  r = await srv.call('POST', '/api/workbenches', { ...cli, body: { name: '合成·验收托管应用', url: '/apps/accept-host/', type: 'web', description: '用途·验收票回跳合成应用' } });
  const cardId = r.json?.id ?? r.json?.workbench?.id;
  check(r.status < 300 && cardId, '（准备）登记托管应用的卡片（url 是应用路径）', r.text.slice(0, 120));
  r = await srv.call('PUT', `${B}/workbench`, { ...mgr, body: { workbench_id: cardId } });
  check(r.status === 200, '（准备）台关联到卡片', r.text.slice(0, 100));
  // 视图第 1 版（签票要核视图版本存在）：随便存一份
  r = await srv.call('PUT', `${B}/view`, { ...mgr, body: { base: 0, note: '合成：验收票测试的视图', doc: { title: '验收台', views: [{ key: 'accept', title: '验收', blocks: [{ type: 'filter-bar', fields: [{ name: 'month', kind: 'month' }] }] }] } } });
  check(r.status === 200, '（准备）视图', r.text.slice(0, 200));
  const versions = await srv.call('GET', `${B}/view/versions`, mgr);
  const V = versions.json?.versions?.[0]?.version ?? versions.json?.active ?? 1;
  const BACK = '/apps/accept-host/done';
  const baseItem = (round, over = {}) => ({ round, fingerprint: fp(round), decision: 'verify', ...over });
  const body = (over = {}) => ({ view: 'accept', version: V, kind: 'decide', items: [baseItem(1)], return: BACK, ...over });

  console.log('二、认人');
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, ...same }, body: body() });
  check(r.status === 401, '没登录：401', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, ...same, 'x-admin-token': ADMIN_TOKEN }, body: body() });
  check(r.status === 403, '管理口令：403', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' }, session: SESSIONS.alpha, body: body() });
  check(r.status === 403, '跨站：403', r.text.slice(0, 80));

  console.log('三、权限：两个动作独立，能单独授到 bench:<台>');
  // 两个自定义角色，各只带一个动作
  // 自定义角色从普通员工复制出来，再把权限收成只剩一个动作（角色只能复制着建：POST /api/roles/:id/copy）
  // 角色从普通员工复制出来、收成只剩一个动作；带拍板类的不是属主建的先待放行，由属主（本机命令行）放行后才能授予
  const customRole = async (id, name, action) => {
    const c = await srv.call('POST', `/api/roles/member/copy`, { ...owner, body: { id, name } });
    const u = await srv.call('PUT', `/api/roles/${id}`, { ...owner, body: { permissions: [{ actions: [action] }] } });
    const a = await srv.call('POST', `/api/roles/${id}/approve`, owner);
    return { c, u, a };
  };
  const roleDec = await customRole('accept-decider', '验收人', 'bench-store.accept-decide');
  check(roleDec.c.status === 201 && roleDec.u.status === 200, '（准备）自定义角色：只有 accept-decide', roleDec.u.text.slice(0, 160));
  check(roleDec.a.status === 200 || roleDec.u.json?.pending === false, '（准备）带拍板类的自定义角色由属主放行', roleDec.a.text.slice(0, 160));
  const roleReq = await customRole('accept-requester', '提交验收人', 'bench-store.accept-request');
  check(roleReq.c.status === 201 && roleReq.u.status === 200, '（准备）自定义角色：只有 accept-request', roleReq.u.text.slice(0, 160));
  // beta 只能提交验收，gamma 只能验收，范围都只到这个台
  const gReq = await activate({ principal: 'user:beta', role: 'accept-requester', scope: 'bench:demo' });
  const gDec = await activate({ principal: 'user:no-flag', role: 'accept-decider', scope: 'bench:demo' });
  check(gReq.ok && gDec.ok, '（准备）两个角色分别授给 beta、gamma，范围 bench:demo', { a: gReq.a.status, b: gDec.a.status });
  const requester = who(SESSIONS.beta), decider = who(SESSIONS.noAdminFlag), stranger = who(SESSIONS.admin);
  r = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body() });
  check(r.status === 403, '只有「仅提交」的人签不了 decide', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ kind: 'request', items: [{ round: 1, fingerprint: fp(1) }] }) });
  check(r.status === 403, '只有「验收」的人签不了 request', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { ...stranger, body: body() });
  check(r.status === 403, '没有授予的人：403', r.text.slice(0, 80));
  r = await srv.call('POST', '/api/bench-views/ghost/accept-tickets', { ...stranger, body: body() });
  check(r.status === 403, '没有授予的人看不出台存不存在（没登记的台也是 403）', r.status);
  r = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 1, fingerprint: fp(1) }] }) });
  check(r.status === 200 && typeof r.json?.ticket === 'string' && r.json?.ticket_ref?.startsWith('at-'), '仅提交的人按台范围授予后签得到 request', r.text.slice(0, 120));

  console.log('四、签票的服务端校验：伪造的结果一律 400');
  const bad400 = async (over, label) => { const x = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body(over) }); check(x.status === 400, label, x.text.slice(0, 100)); };
  await bad400({ items: [baseItem(1, { decision: 'VERIFY' })] }, '结论的写法不对（大写）');
  await bad400({ items: [baseItem(1, { decision: 'whatever' })] }, '不在约定里的结论');
  await bad400({ items: [baseItem(1, { decision: 'return' })] }, '退回不填原因');
  await bad400({ items: [baseItem(1, { decision: 'return', reason: '   ' })] }, '退回原因全是空白');
  await bad400({ items: [baseItem(1, { decision: 'verify', reason: '不该带' })] }, '通过却带了原因');
  await bad400({ items: [baseItem(1, { fingerprint: 'ABC' })] }, '指纹不是 64 位小写十六进制');
  await bad400({ items: [baseItem(1), baseItem(1)] }, '同一张票里轮次重复');
  await bad400({ kind: 'request', items: [baseItem(1)] }, 'request 却带了结论');
  await bad400({ kind: 'request', items: [{ round: 1, fingerprint: fp(1), reason: 'x' }] }, 'request 却带了原因');
  await bad400({ version: 999 }, '视图版本不存在');
  await bad400({ extra: 1 }, '请求体多了不认的字段');
  await bad400({ items: [] }, '空的 items');
  await bad400({ items: [{ round: 1, fingerprint: fp(1), decision: 'verify', forged: 'x' }] }, '单项多了不认的字段');
  await bad400({ items: [{ round: 0, fingerprint: fp(0) }] }, '轮次号不是正整数');
  await bad400({ return: 'https://evil.example/steal' }, '回跳到外域');
  await bad400({ return: '//evil.example/steal' }, '回跳到协议相对地址');
  await bad400({ return: '/apps/other-app/done' }, '回跳到别的应用的路径');
  await bad400({ return: '/api/bench-views/demo/accept-redeem' }, '回跳到市场自己的接口');
  await bad400({ return: '/apps/accept-host/done?ticket=steal' }, '回跳地址自带 ticket');
  await bad400({ return: undefined, items: [baseItem(1)] }, '没有回跳地址');
  r = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: { view: 'accept', version: V, kind: 'decide', items: [baseItem(1)], return: '/apps/accept-host/done' } });
  check(r.status === 200, '合规则的签得到', r.text.slice(0, 100));
  check(r.json?.expiresAt - Date.now() > 4 * 60_000 && r.json?.expiresAt - Date.now() <= 5 * 60_000, '票 5 分钟有效', r.json?.expiresAt - Date.now());

  console.log('五、认票：单张通过，写入人记签票本人');
  const preReq = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 2, fingerprint: fp(2) }] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: preReq.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '（准备）第 2 轮先提交待验', r.text.slice(0, 100));
  const issued = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(2)] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: issued.json.ticket } });
  check(r.status === 200 && r.json?.results?.length === 1 && r.json.results[0].round === 2 && r.json.results[0].ok === true && typeof r.json.results[0].at === 'number', '不登录、凭票认：逐项返回 { round, ok, at }', r.text.slice(0, 160));
  const rec = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', filter: [{ col: 'round', op: '=', value: 2 }], limit: 5 } } });
  const row = rec.json?.rows?.[0];
  check(row && row.decision === 'verify' && row.kind === 'decide' && row.view === 'accept' && row.fingerprint === fp(2), 'accept_records 多了这一行，内容对', row);
  const writes = await srv.call('GET', `${B}/log`, mgr);
  check(writes.json?.writes?.some((w) => w.dataset === 'accept_records' && String(w.actor) === 'user:no-flag'), '写入人记签票本人 user:no-flag（台日志的写入记录）', writes.json?.writes?.filter((w) => w.dataset === 'accept_records').map((w) => [w.dataset, w.actor]));

  console.log('六、认票的服务端拒绝');
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: 'A'.repeat(43) } });
  check(r.status === 409, '伪造的票：409', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: issued.json.ticket } });
  check(r.status === 409, '重放：同一张票第二次 409', r.status);
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: issued.json.ticket, extra: 1 } });
  check(r.status === 400, '认票的请求体多了字段：400', r.status);
  r = await srv.call('POST', '/api/bench-views/ghost/accept-redeem', { headers: REMOTE, body: { ticket: issued.json.ticket } });
  check(r.status === 404, '台不存在：404', r.status);
  // 换台：给 demo 签的票拿到别的台去认
  const other = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo2', title: '另一个台' } });
  const i2 = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(3)] }) });
  r = await srv.call('POST', '/api/bench-views/demo2/accept-redeem', { headers: REMOTE, body: { ticket: i2.json.ticket } });
  check(r.status === 409, '换台：给 demo 签的票在 demo2 认不出，而且不烧票', r.status);
  // 指纹对不上：签票后 accept_rounds 那一行被改了
  const i3 = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(4)] }) });
  await srv.call('POST', `${B}/datasets/accept_rounds/rows?op=upsert`, { ...mgr, body: [{ round: 4, fingerprint: fp(99) }] });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: i3.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.error === 'fingerprint_mismatch', '指纹和 accept_rounds 那一行对不上：逐项 fingerprint_mismatch，不写', r.text.slice(0, 120));
  r = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', filter: [{ col: 'round', op: '=', value: 4 }], limit: 1 } } });
  check(r.json?.rows?.length === 0, '指纹不对的那一项没有写进去', r.text.slice(0, 80));
  // 签票后权限被撤：认票时逐项再核
  const i4 = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(5)] }) });
  const revoked = await srv.call('POST', `/api/grants/${gDec.id}/revoke`, { ...owner, body: { reason: '合成：撤权' } });
  check(revoked.status < 300, '（准备）撤掉 no-flag 的授予', revoked.text.slice(0, 100));
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: i4.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.error === 'forbidden', '签票后权限被撤：认票时逐项 forbidden，不写', r.text.slice(0, 120));
  await activate({ principal: 'user:no-flag', role: 'accept-decider', scope: 'bench:demo' });

  console.log('七、多张：一张票三项，逐项各自成败');
  // 第 2 轮已经有结论了（第五节写的）；第 6 轮正常；第 7 轮轮次不存在
  const m0 = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 6, fingerprint: fp(6) }] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: m0.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '（准备）第 6 轮先提交待验', r.text.slice(0, 100));
  const multi = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(2), baseItem(6), baseItem(777)] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: multi.json.ticket } });
  const byRound = Object.fromEntries((r.json?.results ?? []).map((x) => [x.round, x]));
  check(r.status === 200 && r.json.results.length === 3 && byRound[2]?.error === 'already_decided' && byRound[6]?.ok === true && byRound[777]?.error === 'round_not_found', '三项各自返回：已结论、成功、轮次不存在', r.json?.results);
  r = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', filter: [{ col: 'round', op: '=', value: 6 }], limit: 1 } } });
  check(r.json?.rows?.length === 1, '多张里成功的那一项写进去了', r.text.slice(0, 80));

  console.log('八、并发同一轮：只能成功一次');
  const c0 = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 1, fingerprint: fp(1) }] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: c0.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '（准备）第 1 轮先提交待验', r.text.slice(0, 100));
  const c1 = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(1)] }) });
  const c2 = await srv.call('POST', `${B}/accept-tickets`, { ...mgr, body: body({ items: [baseItem(1, { decision: 'return', reason: '并发里的另一个' })] }) });
  check(c1.status === 200 && c2.status === 200, '（准备）两张票都带第 1 轮', [c1.status, c2.status]);
  const [r1, r2] = await Promise.all([
    srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: c1.json.ticket } }),
    srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: c2.json.ticket } }),
  ]);
  const oks = [r1, r2].filter((x) => x.json?.results?.[0]?.ok === true).length, dups = [r1, r2].filter((x) => x.json?.results?.[0]?.error === 'already_decided').length;
  check(r1.status === 200 && r2.status === 200 && oks === 1 && dups === 1, '同一轮并发认票：恰好一个成功、一个 already_decided', { r1: r1.json?.results, r2: r2.json?.results });
  const all = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', filter: [{ col: 'round', op: '=', value: 1 }], limit: 5 } } });
  check(all.json?.rows?.length === 1, 'accept_records 里第 1 轮只有一行', all.json?.rows?.length);

  console.log('九、退回必须填原因（端到端再核一次）');
  const r0 = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 3, fingerprint: fp(3) }] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: r0.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '（准备）第 3 轮先提交待验', r.text.slice(0, 100));
  const ret = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(3, { decision: 'return', reason: '缺附件' })] }) });
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: ret.json.ticket } });
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '带原因的退回认得过', r.text.slice(0, 100));
  const rr = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', filter: [{ col: 'round', op: '=', value: 3 }], limit: 1 } } });
  check(rr.json?.rows?.[0]?.decision === 'return' && rr.json?.rows?.[0]?.reason === '缺附件', '退回的原因落库', rr.json?.rows?.[0]);
  const noReason = await srv.call('POST', `${B}/accept-tickets`, { ...decider, body: body({ items: [baseItem(3, { decision: 'return' })] }) });
  check(noReason.status === 400, '不填原因的退回签不出票', noReason.text.slice(0, 100));

  console.log('十、完整路径：提交与结论分开存、新开一轮重提、首轮并发提交不重复');
  const qds = (ds, round) => srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: ds, filter: [{ col: 'round', op: '=', value: round }], limit: 1 } } });
  const issueAndRedeem = async (whoH, spec) => {
    const i = await srv.call('POST', `${B}/accept-tickets`, { ...whoH, body: body(spec) });
    if (i.status !== 200) return { issue: i, d: i };
    const d = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: i.json.ticket } });
    return { issue: i, d };
  };
  let x = await issueAndRedeem(requester, { kind: 'request', items: [{ round: 7, fingerprint: fp(7) }] });
  check(x.d.status === 200 && x.d.json?.results?.[0]?.ok === true, '第 7 轮提交待验成功', x.d.text.slice(0, 120));
  const st7 = await qds('accept_rounds', 7), rec7 = await qds('accept_records', 7);
  check(st7.json?.rows?.[0]?.status === 'pending' && rec7.json?.rows?.length === 0, '提交只推进 accept_rounds 状态为 pending，不占 accept_records 的结论位', { status: st7.json?.rows?.[0]?.status, records: rec7.json?.rows?.length });
  x = await issueAndRedeem(requester, { kind: 'request', items: [{ round: 7, fingerprint: fp(7) }] });
  check(x.d.status === 200 && x.d.json?.results?.[0]?.error === 'already_requested', '同一轮重复提交：already_requested，不覆盖状态', x.d.text.slice(0, 120));
  x = await issueAndRedeem(requester, { items: [baseItem(7)] });
  check(x.issue.status === 403, '提交人只有 request 权限：自己签不了结论（不能自己提交自己验收）', x.issue.status);
  x = await issueAndRedeem(mgr, { items: [baseItem(7, { decision: 'return', reason: '首轮退回，补材料' })] });
  const st7b = await qds('accept_rounds', 7), rec7b = await qds('accept_records', 7);
  check(x.d.status === 200 && x.d.json?.results?.[0]?.ok === true && st7b.json?.rows?.[0]?.status === 'decided' && rec7b.json?.rows?.[0]?.decision === 'return' && rec7b.json?.rows?.[0]?.reason === '首轮退回，补材料', '退回落库：结论进 accept_records，状态变 decided', { r: x.d.json?.results, st: st7b.json?.rows?.[0]?.status });
  await srv.call('POST', `${B}/datasets/accept_rounds/rows?op=append`, { ...mgr, body: [{ round: 8, fingerprint: fp(8) }] });
  const p8 = await issueAndRedeem(requester, { kind: 'request', items: [{ round: 8, fingerprint: fp(8) }] });
  const d8 = await issueAndRedeem(mgr, { items: [baseItem(8, { decision: 'verify' })] });
  const recOld = await qds('accept_records', 7), st8 = await qds('accept_rounds', 8);
  check(p8.d.json?.results?.[0]?.ok === true && d8.d.json?.results?.[0]?.ok === true && st8.json?.rows?.[0]?.status === 'decided' && recOld.json?.rows?.length === 1 && recOld.json?.rows?.[0]?.decision === 'return', '新开第 8 轮重提并通过：旧轮退回记录保留不动', { p8: p8.d.json?.results, d8: d8.d.json?.results });
  await srv.call('POST', `${B}/datasets/accept_rounds/rows?op=append`, { ...mgr, body: [{ round: 9, fingerprint: fp(9) }] });
  x = await issueAndRedeem(mgr, { items: [baseItem(9)] });
  check(x.d.status === 200 && x.d.json?.results?.[0]?.error === 'not_requested', '未提交待验的轮次不能直接下结论：not_requested', x.d.text.slice(0, 120));
  await srv.call('POST', `${B}/datasets/accept_rounds/rows?op=append`, { ...mgr, body: [{ round: 10, fingerprint: fp(10) }] });
  const q1 = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 10, fingerprint: fp(10) }] }) });
  const q2 = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: body({ kind: 'request', items: [{ round: 10, fingerprint: fp(10) }] }) });
  const [qr1, qr2] = await Promise.all([
    srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: q1.json.ticket } }),
    srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: q2.json.ticket } }),
  ]);
  const reqOks = [qr1, qr2].filter((v) => v.json?.results?.[0]?.ok === true).length, reqDups = [qr1, qr2].filter((v) => v.json?.results?.[0]?.error === 'already_requested').length;
  const st10 = await qds('accept_rounds', 10);
  check(qr1.status === 200 && qr2.status === 200 && reqOks === 1 && reqDups === 1 && st10.json?.rows?.[0]?.status === 'pending', '首轮两张同批提交并发：恰好一个成功、一个 already_requested，状态为 pending', { qr1: qr1.json?.results, qr2: qr2.json?.results, st: st10.json?.rows?.[0]?.status });

  await srv.stop();
  await gh.close();
  console.log(`\naccept-tickets-e2e-test: ${pass} 过 / ${fail} 败`);
  process.exit(fail ? 1 : 0);
} catch (e) {
  console.error(e);
  process.exit(1);
}