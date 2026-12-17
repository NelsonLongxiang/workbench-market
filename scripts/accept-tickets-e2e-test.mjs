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
  // 两个数据集：accept_rounds（轮次，主键 round，由市场发号：auto 整数主键）和 accept_records（结论，主键 round：同一轮只能有一条）
  // accept_rounds 不靠普通写入建行：提交待验时由市场发下一个整数轮次号并写入，提交人不需要普通写入权
  r = await srv.call('PUT', `${B}/datasets/accept_rounds`, { ...mgr, body: { title: '验收轮次', key: ['round'], columns: [{ name: 'round', type: 'integer', label: '轮次', auto: true }, { name: 'subject', type: 'text', label: '单号' }, { name: 'row', type: 'integer', label: '行号' }, { name: 'version', type: 'integer', label: '版本' }, { name: 'fingerprint', type: 'text', label: '指纹' }, { name: 'status', type: 'text', label: '状态' }, { name: 'submitted_by', type: 'text', label: '提交人' }] } });
  check(r.status === 200, '（准备）建 accept_rounds（主键 round，市场发号）', r.text.slice(0, 100));
  r = await srv.call('PUT', `${B}/datasets/accept_records`, { ...mgr, body: { title: '验收记录', key: ['round'], columns: [{ name: 'round', type: 'integer', label: '轮次' }, { name: 'fingerprint', type: 'text', label: '指纹' }, { name: 'view', type: 'text', label: '视图' }, { name: 'version', type: 'integer', label: '版本' }, { name: 'kind', type: 'text', label: '类别' }, { name: 'decision', type: 'text', label: '结论' }, { name: 'reason', type: 'text', label: '原因' }] } });
  check(r.status === 200, '（准备）建 accept_records（主键 round：同一轮只能有一条）', r.text.slice(0, 100));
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
  let V = versions.json?.versions?.[0]?.version ?? versions.json?.active ?? 1;
  const BACK = '/apps/accept-host/done';
  // ── 辅助 ──
  /** 提交待验的一项：单号、行号、版本、指纹。轮次号由市场发，调用方不传 */
  const reqItem = (subject, row, ver = V, f = fp(row)) => ({ subject, row, version: ver, fingerprint: f });
  /** 下结论的一项：市场发过的轮次号、那一轮的指纹、结论 */
  /** 下结论的一项。fingerprint 是那一轮提交时用的指纹（默认按行号算，见 reqItem），不是按轮次号算 */
  const decItem = (round, decision = 'verify', over = {}) => ({ round, fingerprint: fp(1), decision, ...over });
  const reqBody = (items, over = {}) => ({ view: 'accept', version: V, kind: 'request', items, return: BACK, ...over });
  const decBody = (items, over = {}) => ({ view: 'accept', version: V, kind: 'decide', items, return: BACK, ...over });
  /** 签票 + 认票一气呵成；认票是托管应用服务端做的（不登录） */
  const redeem = (ticket, headers = REMOTE) => srv.call('POST', `${B}/accept-redeem`, { headers, body: { ticket } });
  const issue = async (who, body) => srv.call('POST', `${B}/accept-tickets`, { ...who, body });
  const submit = async (who, items, over) => { const t = await issue(who, reqBody(items, over)); return t.status === 200 ? redeem(t.json.ticket) : t; };
  const decide = async (who, items, over) => { const t = await issue(who, decBody(items, over)); return t.status === 200 ? redeem(t.json.ticket) : t; };
  const q = (dataset, round) => srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset, filter: [{ col: 'round', op: '=', value: round }], limit: 5 } } });
  const roundRow = async (round) => (await q('accept_rounds', round)).json?.rows?.[0];
  const recordRow = async (round) => (await q('accept_records', round)).json?.rows?.[0];
  // 自定义角色从普通员工复制出来，再把权限收成只剩一个动作（角色只能复制着建：POST /api/roles/:id/copy；决定类的要属主认可）
  const customRole = async (id, name, action) => {
    const c = await srv.call('POST', `/api/roles/member/copy`, { ...owner, body: { id, name } });
    const u = await srv.call('PUT', `/api/roles/${id}`, { ...owner, body: { permissions: [{ actions: [action] }] } });
    const a = await srv.call('POST', `/api/roles/${id}/approve`, owner);
    check(c.status === 201 && u.status === 200 && (a.status === 200 || u.json?.pending === false), `（准备）建角色 ${name}（复制员工角色、收成只剩一个动作；属主建的决定类角色已生效）`, { c: c.status, u: u.status, a: a.status, t: `${u.text.slice(0, 60)} | ${a.text.slice(0, 60)}` });
    return c.status < 300 && u.status < 300 && a.status < 300;
  };
  await customRole('accept-requester', '提交验收人', 'bench-store.accept-request');
  await customRole('accept-decider', '验收人', 'bench-store.accept-decide');
  // 提交待验的人：只有 accept-request，没有普通写入权，也没有 accept-decide（提交人不需要普通写入权）
  const subG = await activate({ principal: 'user:no-flag', role: 'accept-requester', scope: 'bench:demo' });
  check(subG.ok, '（准备）no-flag 只拿到 accept-request（提交待验），范围是这个台', { d: subG.d.status, a: subG.a.status, t: subG.a.text.slice(0, 100) });
  // 验收人：只有 accept-decide
  const decG = await activate({ principal: 'user:beta', role: 'accept-decider', scope: 'bench:demo' });
  check(decG.ok, '（准备）beta 只拿到 accept-decide（下结论）', { d: decG.d.status, a: decG.a.status, t: decG.a.text.slice(0, 100) });
  const requester = who(SESSIONS.noAdminFlag), acceptor = who(SESSIONS.beta);

  console.log('二、认人');
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, ...same }, body: reqBody([reqItem('SO-1', 1)]) });
  check(r.status === 401, '没登录：401', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, ...same, 'x-admin-token': ADMIN_TOKEN }, body: reqBody([reqItem('SO-1', 1)]) });
  check(r.status === 403, '只带管理口令：403（票据要落到自然人名下，管理口令不是人）', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, origin: 'https://evil.example', 'sec-fetch-site': 'same-origin', cookie: `session_id=${SESSIONS.noAdminFlag}` }, body: reqBody([reqItem('SO-1', 1)]) });
  check(r.status === 403, '跨站带 cookie：403', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { ...requester, body: decBody([decItem(1)]) });
  check(r.status === 403, '只有提交权的人签下结论的票：403（按票的 kind 判对应动作）', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { ...acceptor, body: reqBody([reqItem('SO-1', 1)]) });
  check(r.status === 403, '只有下结论权的人签提交待验的票：403', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-tickets`, { ...nobody, body: reqBody([reqItem('SO-1', 1)]) });
  check(r.status === 403, '两个权都没有：403', r.text.slice(0, 80));
  r = await issue(acceptor, decBody([decItem(999)], { view: 'nosuch' }));
  check(r.status === 404, '视图不存在：404', r.text.slice(0, 80));

  // S2：托管应用预登记的 state 写进票、随应答返回；写法不对拒
  {
    const st = await issue(requester, reqBody([reqItem('SO-ST', 1)], { state: 'req_abc-123_X' }));
    check(st.status === 200 && st.json?.state === 'req_abc-123_X', '带 state 签票：200，应答原样带回 state', st.text.slice(0, 120));
    if (st.status === 200) await redeem(st.json.ticket);
    const badState = await issue(requester, reqBody([reqItem('SO-ST', 1)], { state: 'a b&c' }));
    check(badState.status === 400, 'state 含空格和 &：400（防查询串注入）', badState.text.slice(0, 100));
    for (const bad of ['', 123, null]) {
      const rBad = await issue(requester, reqBody([reqItem('SO-ST', 1)], { state: bad }));
      check(rBad.status === 400 && rBad.json?.error === 'invalid', 'state 为空串或非字符串（' + JSON.stringify(bad) + '）：400 invalid', rBad.text.slice(0, 100));
    }
  }

  console.log('三、请求体在服务端校验（只在前端拦不算数）');
  const badBody = async (label, body, want, who2 = requester, kind = 'request') => { const x = await issue(who2, body); check(x.status === 400 && (want === null || x.json?.error === want), label, `${x.status} ${x.text.slice(0, 90)}`); };
  await badBody('请求体不是对象', [], null);
  await badBody('items 不是数组', reqBody('x'), null);
  await badBody('items 是空的', reqBody([]), null);
  await badBody('提交项不带单号', reqBody([{ row: 1, version: V, fingerprint: fp(1) }]), null);
  await badBody('提交项行号不是正整数', reqBody([{ subject: 'SO-1', row: 0, version: V, fingerprint: fp(1) }]), null);
  await badBody('提交项指纹不是 64 位小写十六进制', reqBody([reqItem('SO-1', 1, V, 'ABC')]), null);
  await badBody('提交项带轮次号（轮次号由市场发，调用方不传）', reqBody([{ ...reqItem('SO-1', 1), round: 5 }]), null);
  await badBody('提交项带结论（提交不带结论）', reqBody([{ ...reqItem('SO-1', 1), decision: 'verify' }]), null);
  await badBody('同一张单同一行在一票里重复', reqBody([reqItem('SO-1', 1), reqItem('SO-1', 1)]), null);
  await badBody('下结论项的轮次号不是正整数', decBody([decItem(0)]), null, acceptor, 'decide');
  await badBody('下结论项不带结论', decBody([{ round: 1, fingerprint: fp(1) }]), null, acceptor, 'decide');
  await badBody('结论不在白名单（whatever）', decBody([decItem(1, 'whatever')]), null, acceptor, 'decide');
  await badBody('退回不带原因', decBody([decItem(1, 'return')]), null, acceptor, 'decide');
  await badBody('通过却带了原因', decBody([decItem(1, 'verify', { reason: '多余' })]), null, acceptor, 'decide');
  await badBody('请求体多了不认的字段', reqBody([reqItem('SO-1', 1)], { extra: 1 }), null);
  await badBody('version 不是正整数', reqBody([reqItem('SO-1', 1)], { version: 0 }), null);

  console.log('四、一次最多 50 项（items 走 GET 查询串，超了装不下）：回明确的错误码');
  r = await issue(requester, reqBody(Array.from({ length: 51 }, (_, i) => reqItem(`SO-${i}`, i + 1))));
  check(r.status === 400 && r.json?.error === 'items_limit' && /50/.test(r.json?.message ?? ''), '51 项：400 items_limit，说清上限', r.text.slice(0, 120));
  r = await issue(requester, reqBody(Array.from({ length: 50 }, (_, i) => reqItem(`SO-${i}`, i + 1))));
  check(r.status === 200, '50 项：照常签票', r.text.slice(0, 80));
  console.log('五、完整路径：提交待验（市场发轮次号）→ 有权限的人下结论 → 新开一轮重提');
  // 5.1 提交两张单（同一批）：市场各发一个轮次号，accept_rounds 多两行待验，accept_records 一行不写
  r = await submit(requester, [reqItem('SO-1001', 1), reqItem('SO-1002', 1)]);
  check(r.status === 200 && r.json?.results?.length === 2 && r.json.results.every((x) => x.ok === true && Number.isSafeInteger(x.round) && x.round >= 1 && typeof x.at === 'number'), '提交待验：逐项回市场发的整数轮次号', r.text.slice(0, 160));
  const R1 = r.json?.results?.[0]?.round, R2 = r.json?.results?.[1]?.round;
  check(R1 !== R2, '两项各发各的轮次号，不相同', { R1, R2 });
  const rr1 = await roundRow(R1);
  check(rr1?.status === 'pending' && rr1?.subject === 'SO-1001' && rr1?.row === 1 && rr1?.version === V && rr1?.fingerprint === fp(1), 'accept_rounds 多了这一轮：待验，绑定单号、行号、版本和指纹', rr1);
  check((await recordRow(R1)) === undefined, '提交待验不写 accept_records（不占这一轮唯一的结论位）', await recordRow(R1));
  r = await srv.call('GET', `${B}/log`, mgr);
  check(r.status === 200, '（准备）台日志可读（有管理层授予的登录人）', `${r.status} ${r.text.slice(0, 80)}`);

  // 5.2 提交人没有下结论的权：不能自己验自己
  r = await decide(requester, [decItem(R1)]);
  check(r.status === 403, '提交人签下结论的票：403（提交和结论分给不同的人）', r.text.slice(0, 80));

  // 5.3 验收人退回（必须带原因）：同一事务写 accept_records 并把这一轮置 decided
  r = await decide(acceptor, [decItem(R1, 'return', { reason: '缺附件' })]);
  check(r.status === 200 && r.json?.results?.[0]?.round === R1 && r.json?.results?.[0]?.ok === true, '退回：逐项 ok，带这一轮的轮次号', r.text.slice(0, 120));
  const rec1 = await recordRow(R1), st1 = await roundRow(R1);
  check(rec1?.decision === 'return' && rec1?.reason === '缺附件' && rec1?.kind === 'decide' && rec1?.view === 'accept' && rec1?.version === V && rec1?.fingerprint === fp(1), 'accept_records 多了这一行，内容对', rec1);
  check(st1?.status === 'decided', 'accept_rounds 这一轮置 decided', st1);
  {
    const w = await srv.call('GET', `${B}/log`, mgr);
    const mine = (w.json?.writes ?? w.json?.items ?? []).find((x) => x.dataset === 'accept_records' && String(x.actor) === 'user:beta');
    check(Boolean(mine), '结论的写入人记签票本人（验收人），不是托管应用', mine ?? Object.keys(w.json ?? {}));
  }
  // 退回原因在服务端核：签票时就拒，不发
  r = await issue(acceptor, decBody([decItem(R2, 'return')]));
  check(r.status === 400, '退回不带原因：签票就拒（服务端校验）', r.text.slice(0, 80));
  // 第二张单：通过
  r = await decide(acceptor, [decItem(R2, 'verify')]);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true && (await recordRow(R2))?.decision === 'verify', '通过：accept_records 多一行 verify', r.text.slice(0, 120));

  // 5.4 同一轮不能再下结论（主键是轮次号）
  r = await decide(acceptor, [decItem(R1, 'verify')]);
  check(r.status === 200 && r.json?.results?.[0]?.error === 'already_decided', '已结论的轮次再下结论：逐项 already_decided，不覆盖', r.text.slice(0, 120));
  check((await recordRow(R1))?.decision === 'return', '原来的结论没被改写', await recordRow(R1));

  // 5.5 新开一轮重提：市场发新的轮次号（不复用旧号），旧轮次和旧结论都不动
  r = await submit(requester, [reqItem('SO-1001', 1, V, fp(2))]);
  const R3 = r.json?.results?.[0]?.round;
  check(r.status === 200 && r.json?.results?.[0]?.ok === true && R3 > R2, '重提：新发一个轮次号，比之前的都大（号不复用）', { R3, R2, t: r.text.slice(0, 100) });
  check((await roundRow(R3))?.status === 'pending' && (await roundRow(R1))?.status === 'decided' && (await recordRow(R1))?.decision === 'return', '旧轮次还是 decided、旧结论原样；新一轮待验', { old: await roundRow(R1), rec: await recordRow(R1), now: await roundRow(R3) });
  r = await decide(acceptor, [decItem(R3, 'verify', { fingerprint: fp(2) })]);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true && (await recordRow(R3))?.decision === 'verify', '新一轮可以下结论', r.text.slice(0, 120));
  check((await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', limit: 50 } } })).json?.rows?.length === 3, 'accept_records 共 3 行：三轮各一条', (await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', limit: 50 } } })).json?.rows?.length);

  console.log('六、重提后旧轮次被取代，而且不能再验');
  // 同一张单同一行：先提交一轮（待验），不改内容直接再提交一轮 → 旧的待验轮次置 superseded
  r = await submit(requester, [reqItem('SO-2001', 7)]);
  const S1 = r.json?.results?.[0]?.round;
  check(r.status === 200 && r.json?.results?.[0]?.ok === true && (await roundRow(S1))?.status === 'pending', '（准备）第一轮：待验', { S1, row: await roundRow(S1) });
  r = await submit(requester, [reqItem('SO-2001', 7)]);
  const S2 = r.json?.results?.[0]?.round;
  check(r.status === 200 && r.json?.results?.[0]?.ok === true && S2 > S1, '同一张单再提交：市场又发一个新轮次号', { S1, S2 });
  check((await roundRow(S1))?.status === 'superseded', '更早的待验轮次置为 superseded（被新一轮取代）', await roundRow(S1));
  check((await roundRow(S2))?.status === 'pending', '新一轮是待验', await roundRow(S2));
  check((await recordRow(S1)) === undefined && (await recordRow(S2)) === undefined, '取代不写结论：两轮都没有 accept_records', { a: await recordRow(S1), b: await recordRow(S2) });
  // 被取代的轮次不能再验（指纹对得上也不行）
  r = await decide(acceptor, [decItem(S1, 'verify')]);
  check(r.status === 200 && r.json?.results?.[0]?.error === 'superseded' && (await recordRow(S1)) === undefined, '对被取代的旧轮次下结论：逐项 superseded，不写', r.text.slice(0, 120));
  r = await decide(acceptor, [decItem(S1, 'return', { reason: '想改旧结论' })]);
  check(r.status === 200 && r.json?.results?.[0]?.error === 'superseded' && (await recordRow(S1)) === undefined, '退回也不行：旧轮次没有结论位可占', r.text.slice(0, 120));
  check((await roundRow(S1))?.status === 'superseded', '旧轮次仍是 superseded（没被改动）', await roundRow(S1));
  r = await decide(acceptor, [decItem(S2, 'verify', { fingerprint: fp(7) })]);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '新一轮照常可以下结论', r.text.slice(0, 120));
  // 已结论的轮次不被后来的提交取代（旧结论不恢复也不改写）
  r = await submit(requester, [reqItem('SO-2001', 7, V, fp(9))]);
  const S3 = r.json?.results?.[0]?.round;
  check(r.status === 200 && (await roundRow(S2))?.status === 'decided' && (await recordRow(S2))?.decision === 'verify', '已结论的轮次不被取代，旧结论原样', { s2: await roundRow(S2), rec: await recordRow(S2), S3 });
  check((await roundRow(S3))?.status === 'pending', '第三次提交又是一轮新的（内容变了＝新一轮）', await roundRow(S3));
  // 连环取代：A 待验 → B 待验（A 取代）→ C 待验（B 取代），只有 C 能验
  r = await submit(requester, [reqItem('SO-3001', 1)]); const C1 = r.json?.results?.[0]?.round;
  r = await submit(requester, [reqItem('SO-3001', 1)]); const C2 = r.json?.results?.[0]?.round;
  r = await submit(requester, [reqItem('SO-3001', 1)]); const C3 = r.json?.results?.[0]?.round;
  check((await roundRow(C1))?.status === 'superseded' && (await roundRow(C2))?.status === 'superseded' && (await roundRow(C3))?.status === 'pending', '连环提交：前两轮都 superseded，只剩最后一轮待验', { C1, C2, C3 });
  // 不同张单互不取代
  r = await submit(requester, [reqItem('SO-4001', 1)]); const D1 = r.json?.results?.[0]?.round;
  r = await submit(requester, [reqItem('SO-4002', 1)]);
  check(r.status === 200 && (await roundRow(D1))?.status === 'pending', '另一张单的提交不取代这张单的待验轮次', await roundRow(D1));

  console.log('七、并发：同一轮下结论只成功一次');
  {
    r = await submit(requester, [reqItem('SO-5001', 1)]); const P = r.json?.results?.[0]?.round;
    const [t1, t2] = await Promise.all([issue(acceptor, decBody([decItem(P, 'verify')])), issue(mgr, decBody([decItem(P, 'verify')]))]);
    check(t1.status === 200 && t2.status === 200, '（准备）两个会话各签一张同一轮的票', { a: t1.status, b: t2.status });
    const [x1, x2] = await Promise.all([redeem(t1.json.ticket), redeem(t2.json.ticket)]);
    const oks = [x1, x2].filter((x) => x.json?.results?.[0]?.ok === true).length, dups = [x1, x2].filter((x) => x.json?.results?.[0]?.error === 'already_decided').length;
    check(x1.status === 200 && x2.status === 200 && oks === 1 && dups === 1, '同一轮并发认票：恰好一个成功、一个 already_decided', { oks, dups, a: x1.text.slice(0, 90), b: x2.text.slice(0, 90) });
    check((await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_records', filter: [{ col: 'round', op: '=', value: P }], limit: 5 } } })).json?.rows?.length === 1, 'accept_records 里这一轮只有一行', P);
  }
  {
    // 同一张单并发提交：各发各的号、不撞号，最后只剩一个待验
    const [a1, a2, a3] = await Promise.all([submit(requester, [reqItem('SO-6001', 1)]), submit(requester, [reqItem('SO-6001', 1)]), submit(requester, [reqItem('SO-6001', 1)])]);
    const nums = [a1, a2, a3].map((x) => x.json?.results?.[0]?.round);
    check([a1, a2, a3].every((x) => x.status === 200 && x.json?.results?.[0]?.ok === true) && new Set(nums).size === 3, '并发提交同一张单：三个号各不相同（市场发号不撞）', nums);
    const all = (await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'accept_rounds', filter: [{ col: 'subject', op: '=', value: 'SO-6001' }], limit: 20 } } })).json?.rows ?? [];
    check(all.length === 3 && all.filter((x) => x.status === 'pending').length >= 1 && all.filter((x) => x.status === 'superseded').length === all.length - all.filter((x) => x.status === 'pending').length, '并发提交后：每一轮不是待验就是被取代', all.map((x) => [x.round, x.status]));
  }
  console.log('八、伪造、过期、重放、换项、捈权限');
  r = await redeem('not-a-ticket');
  check(r.status === 409 && r.json?.error === 'conflict', '伪造的票：409（不泄露票是否存在）', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: {} });
  check(r.status === 400, '认票不带 ticket：400', r.text.slice(0, 80));
  r = await srv.call('POST', `${B}/accept-redeem`, { headers: REMOTE, body: { ticket: 'x', extra: 1 } });
  check(r.status === 400, '认票请求体多了不认的字段：400', r.text.slice(0, 80));
  r = await srv.call('POST', `/api/bench-views/nosuch/accept-redeem`, { headers: REMOTE, body: { ticket: 'x' } });
  check(r.status === 404, '台不存在：404', r.text.slice(0, 80));
  // 重放：一张票只能用一次
  r = await submit(requester, [reqItem('SO-7001', 1)]);
  { const t = await issue(requester, reqBody([reqItem('SO-7002', 1)])); const once = await redeem(t.json.ticket); const again = await redeem(t.json.ticket);
    check(once.status === 200 && once.json?.results?.[0]?.ok === true && again.status === 409, '重放：第一次成功，第二次 409', { a: once.text.slice(0, 80), b: again.status }); }
  // 换台：票绑台（slug + 登记时刻）
  { const t = await issue(requester, reqBody([reqItem('SO-7003', 1)])); const other = await srv.call('POST', `${B}/accept-redeem`.replace('/demo', '/other'), { headers: REMOTE, body: { ticket: t.json.ticket } });
    check(other.status === 404, '把票拿到别的台去认：那台不存在 404（票也绑台，对不上就作废）', other.status); }
  // 跨视图版本（agy-neon 必改 2）：只能按当前生效的视图版本签票；签票后视图升版，旧票不能再认
  {
    r = await issue(requester, reqBody([reqItem('SO-VER', 1, V + 99)], { version: V + 99 }));
    check(r.status === 409 && /当前生效/.test(r.json?.message ?? ''), '签票带不存在的旧/未来视图版本：409（只认当前生效版本）', r.text.slice(0, 120));
    const curView = (await srv.call('GET', `${B}/view`, mgr)).json;
    const doc = curView?.doc ?? { title: '验收台', views: [{ key: 'accept', title: '验收', blocks: [{ type: 'filter-bar', fields: [{ name: 'month', kind: 'month' }] }] }] };
    const v2 = await srv.call('PUT', `${B}/view`, { ...mgr, body: { base: V, note: '合成：升版测旧票', doc: { ...doc, title: '验收台·v2' } } });
    check(v2.status === 200, '（准备）存第 2 版视图', `${v2.status} ${v2.text.slice(0, 80)}`);
    r = await issue(requester, reqBody([reqItem('SO-VER', 1)], { version: V }));
    check(r.status === 409 && /当前生效/.test(r.json?.message ?? ''), '视图升到第 2 版后仍按第 1 版签票：409', r.text.slice(0, 120));
    const t = await issue(requester, reqBody([reqItem('SO-VER', 1, V + 1)], { version: V + 1 }));
    check(t.status === 200, '（准备）按当前第 2 版签票', t.text.slice(0, 100));
    const v3 = await srv.call('PUT', `${B}/view`, { ...mgr, body: { base: V + 1, note: '合成：再升版', doc: { ...doc, title: '验收台·v3' } } });
    check(v3.status === 200, '（准备）存第 3 版视图', `${v3.status} ${v3.text.slice(0, 80)}`);
    r = await redeem(t.json.ticket);
    check(r.status === 200 && r.json?.results?.[0]?.error === 'view_version_stale', '签票后视图升到第 3 版再认票：逐项 view_version_stale，不写', r.text.slice(0, 140));
    V = V + 2;
    r = await submit(requester, [reqItem('SO-VER-OK', 1)]);
    check(r.status === 200 && r.json?.results?.[0]?.ok === true, '（准备）后续按升版后的当前版本 V+2 照常提交', r.text.slice(0, 100));
    // 第三种越界（agy-neon 必改 2）：轮次行版本与票面版本对不上时，decideRound 事务内拒 version_mismatch（含预查后改动的 TOCTOU）
    const sub = await submit(requester, [reqItem('SO-VER-MISMATCH', 1)]); const Rm = sub.json?.results?.[0]?.round;
    const tm = await issue(acceptor, decBody([decItem(Rm, 'verify')]))
    check(tm.status === 200, '（准备）当前版本下签 decide 票', tm.text.slice(0, 80));
    const wr = await srv.call('POST', B + '/datasets/accept_rounds/rows?op=upsert', { ...mgr, body: [{ round: Rm, subject: 'SO-VER-MISMATCH', row: 1, version: V + 9, fingerprint: fp(1), status: 'pending', submitted_by: 'user:no-flag' }] });
    check(wr.status === 200, '（准备）把轮次行版本改成与票面不一致', wr.text.slice(0, 100));
    const rm = await redeem(tm.json.ticket);
    check(rm.status === 200 && rm.json?.results?.[0]?.error === 'version_mismatch' && (await recordRow(Rm)) === undefined, '轮次行版本与票面版本对不上：事务内 version_mismatch，不写结论', rm.text.slice(0, 140));
    // 新 P0（agy-neon 判词）：request 的 item.version 预伪造为 V+1（或回退目标 V-1）
    // 在 v2 下按 v2 签票、把轮次写成 v3 → 视图升 v3 后，v3 的 decide 票会把这条在 v2 提交的轮次验收落库
    const preforge = await issue(requester, reqBody([reqItem('SO-PREFORGE', 9, V + 1, fp(9))]));
    check(preforge.status === 400 && preforge.json?.error === 'invalid', '预伪造 item.version=V+1：签票须 400 invalid', preforge.text.slice(0, 120));
    const rollback = await issue(requester, reqBody([reqItem('SO-ROLLBACK', 8, V - 1, fp(8))]));
    check(rollback.status === 400 && rollback.json?.error === 'invalid', '伪造回退 item.version=V-1：签票须 400 invalid', rollback.text.slice(0, 120));
    // P1：并发升版竞态——签票后在认票的同时并发升版；openRound / decideRound 在写事务内复核当前生效视图版本，不得在升版后写入旧版本
    { const subT = await submit(requester, [reqItem('SO-TOCTOU', 1)]); const Rt = subT.json?.results?.[0]?.round;
      const tk = await issue(acceptor, decBody([decItem(Rt, 'verify')]));
      const [rvRace, upRace] = await Promise.all([
        redeem(tk.json.ticket),
        srv.call('PUT', B + '/view', { ...mgr, body: { base: V, note: '合成：并发升版竞态', doc: { title: '验收台', views: [{ key: 'accept', title: '验收·并发升版', blocks: [] }] } } }),
      ]);
      V = V + 1;
      check(rvRace.status === 200 && upRace.status === 200 && (rvRace.json?.results?.[0]?.ok === true || rvRace.json?.results?.[0]?.error === 'view_version_stale'), '并发升版与裁决：裁决要么在升版前完成，要么事务内拒 view_version_stale', { rv: rvRace.status, up: upRace.status, up_body: upRace.text.slice(0, 120) }); }
    { const tk = await issue(requester, reqBody([reqItem('SO-TOCTOU-REQ', 1)]));
      const [rvRace, upRace] = await Promise.all([
        redeem(tk.json.ticket),
        srv.call('PUT', B + '/view', { ...mgr, body: { base: V, note: '合成：并发升版竞态（提交）', doc: { title: '验收台', views: [{ key: 'accept', title: '验收·并发升版2', blocks: [] }] } } }),
      ]);
      V = V + 1;
      check(rvRace.status === 200 && upRace.status === 200 && (rvRace.json?.results?.[0]?.ok === true || rvRace.json?.results?.[0]?.error === 'view_version_stale'), '并发升版与提交：要么在升版前完成，要么事务内拒 view_version_stale', rvRace.text.slice(0, 120)); }
  }
  // 下结论的票：轮次不存在、指纹对不上
  r = await decide(acceptor, [decItem(999999)]);
  check(r.status === 200 && r.json?.results?.[0]?.error === 'round_not_found' && (await recordRow(999999)) === undefined, '轮次不存在：逐项 round_not_found，不写', r.text.slice(0, 120));
  { r = await submit(requester, [reqItem('SO-7004', 1)]); const P = r.json?.results?.[0]?.round;
    // 提交后内容变了：调用方拿新指纹来下结论，和轮次行上提交那一刻的指纹对不上
    r = await decide(acceptor, [{ ...decItem(P, 'verify'), fingerprint: fp(77) }]);
    check(r.status === 200 && r.json?.results?.[0]?.error === 'fingerprint_mismatch' && (await recordRow(P)) === undefined && (await roundRow(P))?.status === 'pending', '指纹和轮次行对不上：逐项 fingerprint_mismatch，不写，轮次还是待验', r.text.slice(0, 120)); }
  // C2（node-a）：自己提交的轮次不能自己下结论——即使本人同时有提交权和下结论权。轮次行记了提交人（签票人），decideRound 在同一个写事务里比
  { const gBoth = await activate({ principal: 'user:no-flag', role: 'accept-decider', scope: 'bench:demo' });
    check(gBoth.ok, '（准备）提交人 no-flag 同时有 accept-request 和 accept-decide（两种授予都有）', gBoth.a.status);
    r = await submit(requester, [reqItem('SO-SELF', 1)]);
    const RS = r.json?.results?.[0]?.round;
    check(r.status === 200 && Number.isInteger(RS) && (await roundRow(RS))?.submitted_by !== undefined && String((await roundRow(RS))?.submitted_by ?? '') !== '', '（准备）no-flag 提交一轮：轮次行记下提交人', { r: r.text.slice(0, 100), row: await roundRow(RS) });
    r = await decide(requester, [decItem(RS, 'verify')]);
    check(r.status === 200 && r.json?.results?.[0]?.error === 'self_decision_forbidden' && (await recordRow(RS)) === undefined && (await roundRow(RS))?.status === 'pending', '自己提交的轮次自己下结论（通过）：逐项 self_decision_forbidden，不写结论，轮次还是待验', r.text.slice(0, 140));
    r = await decide(requester, [decItem(RS, 'return', { reason: '合成：自己退回自己' })]);
    check(r.status === 200 && r.json?.results?.[0]?.error === 'self_decision_forbidden' && (await recordRow(RS)) === undefined, '自己提交的轮次自己退回：同样 self_decision_forbidden', r.text.slice(0, 140));
    // 同一轮换别人（验收人 beta）来下结论：照常可以——拒的只是「同人」，不是这一轮
    r = await decide(acceptor, [decItem(RS, 'verify')]);
    check(r.status === 200 && r.json?.results?.[0]?.ok === true && (await roundRow(RS))?.status === 'decided', '同一轮换验收人 beta 下结论：照常通过（拒的只是同人）', r.text.slice(0, 140));
    const rvBoth = await srv.call('POST', `/api/grants/${gBoth.id}/revoke`, { ...owner, body: { reason: '合成：同人拒测完撤权' } });
    check(rvBoth.status < 300, '（准备）撤掉 no-flag 的下结论权', rvBoth.status); }
  // 签票之后撤销签票人的权限：认票时逐项现查，拒
  { const g = await activate({ principal: 'user:no-flag', role: 'accept-decider', scope: 'bench:demo' });
    check(g.ok, '（准备）提交人 no-flag 额外拿到 accept-decide（有提交权也有下结论权）', g.a.status);
    r = await submit(requester, [reqItem('SO-7005', 1)]); const P = r.json?.results?.[0]?.round;
    const t = await issue(requester, decBody([decItem(P, 'verify')]));
    check(t.status === 200, '（准备）alpha 签了下结论的票', t.text.slice(0, 80));
    const rv = await srv.call('POST', `/api/grants/${g.id}/revoke`, { ...owner, body: { reason: '合成：撤权' } });
    check(rv.status < 300, '（准备）撤销 alpha 的授予', rv.text.slice(0, 80));
    r = await redeem(t.json.ticket);
    check(r.status === 200 && r.json?.results?.[0]?.error === 'forbidden' && (await recordRow(P)) === undefined, '签票后权限被撤：认票时逐项 forbidden，不写（认票时现查权限）', r.text.slice(0, 120)); }

  console.log('九、回跳：同源相对地址，或白名单里的外来源');
  const returnCheck = async (label, returnTo, wantStatus, wantError, who2 = requester) => { const x = await issue(who2, reqBody([reqItem('SO-RET', 1)], { return: returnTo })); check(x.status === wantStatus && (wantError === null || x.json?.error === wantError), label, `${x.status} ${x.text.slice(0, 90)}`); return x; };
  await returnCheck('同源、在台登记的应用路径下：照常签票', '/apps/accept-host/done?x=1', 200, null);
  await returnCheck('不在台登记的应用路径下：400（防开放重定向）', '/api/bench-views/demo/query', 400, 'invalid');
  await returnCheck('协议相对地址：400', '//evil.example/done', 400, 'invalid');
  await returnCheck('带反斜杠：400', '/apps/accept-host/\\..\\x', 400, 'invalid');
  await returnCheck('return 里已经带了 ticket：400', '/apps/accept-host/done?ticket=abc', 400, 'invalid');
  await returnCheck('不带 return：400', undefined, 400, 'invalid');
  await returnCheck('return 太长：400', '/apps/accept-host/' + 'a'.repeat(2100), 400, 'invalid');
  // 对抗组（node-a 7782146844 / 7783656663 S1 + agy-neon 7783699818 必改 1）：点段、编码点段/斜杠/反斜杠、路径内双斜杠、控制字符、前缀边界
  for (const bad of [
    '/apps/accept-host/../../api/x',
    '/apps/accept-host/%2e%2e/other/',
    '/apps/accept-host/..%2f..%2fapi/x',
    '/apps/accept-host/../accept-host-evil/steal',
    '/apps/accept-host/%2e%2e/%2e%2e/evil',
    '/apps/accept-host/%2E%2E%2F%2E%2E%2Fevil',
    '/apps/accept-host/%5c..%5cevil',
    '/apps/accept-host//../../evil',
    '/apps/accept-host//steal',
    '/apps/accept-host/\t/../evil',
    '/apps/accept-host/\r\n/../evil',
    '/apps/accept-hostX/',
  ]) {
    const rr = await issue(requester, reqBody([reqItem('SO-RET', 1)], { return: bad }));
    if (rr.status === 200) await redeem(rr.json.ticket);
    check(rr.status === 400, 'node-a S1 / agy-neon P0：同源相对路径变形须拒：' + JSON.stringify(bad), { status: rr.status });
  }
  { const norm = await issue(requester, reqBody([reqItem('SO-RET', 1)], { return: '/apps/accept-host/done?x=1' }));
    if (norm.status === 200) await redeem(norm.json.ticket);
    check(norm.status === 200 && norm.json?.return === '/apps/accept-host/done?x=1', '同源合法 return：签票应答返回规范化后的地址', { status: norm.status, return: norm.json?.return });
    const q = await issue(requester, reqBody([reqItem('SO-RET', 1)], { return: '/apps/accept-host/done?x=1' }));
    if (q.status === 200) await redeem(q.json.ticket);
    check(q.status === 200 && q.json?.return === '/apps/accept-host/done?x=1', '同源带查询串的合法 return：签票应答带回规范化地址', { status: q.status, return: q.json?.return }); }
  // 外来源：这台实例没配白名单，任何绝对地址都不认
  await returnCheck('没配白名单：绝对地址不认（只认同源）', 'http://shop.example.com:3230/done', 400, 'return_origin_denied');
  await returnCheck('没配白名单：连本机回环的绝对地址也不认', `http://${srv.host}/apps/accept-host/done`, 400, 'return_origin_denied');

  console.log('十、配了白名单的实例：origin 精确相同才回跳');
  {
    const ext = await bootRetry('on-origins', { WM_LOGIN_GATE: 'enforce', WM_ACCEPT_TICKETS: 'on', WM_ACCEPT_RETURN_ORIGINS: 'http://shop.example.com:3230, https://shop.example.com', WM_GITHUB_API: gh.api, MARKET_PUBLIC_URL: 'http://accept.invalid' });
    try {
      const same2 = { origin: `http://${ext.host}`, 'sec-fetch-site': 'same-origin' };
      for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) await ext.call('GET', '/api/auth/viewer', { session: s });
      const own = { headers: {} };
      const act2 = async (body) => { const d = await ext.call('POST', '/api/grants', { ...own, body: { reason: '合成：回跳白名单', ...body } }); const id = d.json?.grant?.id; await ext.call('POST', `/api/grants/${id}/submit`, own); const a = await ext.call('POST', `/api/grants/${id}/approve`, own); return { id, ok: a.status < 300 }; };
      await act2({ principal: 'user:alpha', role: 'management', scope: '*' });
      { const c = await ext.call('POST', `/api/roles/member/copy`, { ...own, body: { id: 'accept-requester', name: '提交验收人' } }); const u = await ext.call('PUT', `/api/roles/accept-requester`, { ...own, body: { permissions: [{ actions: ['bench-store.accept-request'] }] } }); const a = await ext.call('POST', `/api/roles/accept-requester/approve`, own);
        check(c.status === 201 && u.status === 200 && (a.status === 200 || u.json?.pending === false), '（准备）白名单实例：建角色，只有 accept-request', { c: c.status, u: u.status, a: a.status, t: `${u.text.slice(0, 60)} | ${a.text.slice(0, 60)}` }); }
      await act2({ principal: 'user:no-flag', role: 'accept-requester', scope: 'bench:demo' });
      const m2 = { headers: { ...REMOTE, ...same2 }, session: SESSIONS.alpha }, s2 = { headers: { ...REMOTE, ...same2 }, session: SESSIONS.noAdminFlag };
      await ext.call('POST', '/api/bench-views', { ...m2, body: { slug: 'demo', title: '验收票台' } });
      await ext.call('PUT', '/api/bench-views/demo/datasets/accept_rounds', { ...m2, body: { title: '验收轮次', key: ['round'], columns: [{ name: 'round', type: 'integer', label: '轮次', auto: true }, { name: 'subject', type: 'text', label: '单号' }, { name: 'row', type: 'integer', label: '行号' }, { name: 'version', type: 'integer', label: '版本' }, { name: 'fingerprint', type: 'text', label: '指纹' }, { name: 'status', type: 'text', label: '状态' }, { name: 'submitted_by', type: 'text', label: '提交人' }] } });
      await ext.call('PUT', '/api/bench-views/demo/view', { ...m2, body: { base: 0, note: '合成', doc: { title: '验收台', views: [{ key: 'accept', title: '验收', blocks: [] }] } } });
      const go = async (returnTo) => ext.call('POST', '/api/bench-views/demo/accept-tickets', { ...s2, body: { view: 'accept', version: 1, kind: 'request', items: [reqItem('SO-1', 1, 1)], return: returnTo } });
      let x = await go('http://shop.example.com:3230/accept/done?x=1');
      check(x.status === 200 && typeof x.json?.ticket === 'string', '白名单里的来源（带端口）：照常签票，票能回跳', x.text.slice(0, 100));
      x = await go('https://shop.example.com/');
      check(x.status === 200, '白名单里的另一个来源：照常签票', x.text.slice(0, 80));
      x = await go('http://shop.example.com/');
      check(x.status === 400 && x.json?.error === 'return_origin_denied', '同一主机但协议不同：origin 不同，拒', x.text.slice(0, 100));
      x = await go('http://shop.example.com:3231/');
      check(x.status === 400 && x.json?.error === 'return_origin_denied', '同一主机但端口不同：拒', x.text.slice(0, 100));
      x = await go('http://sub.shop.example.com/');
      check(x.status === 400 && x.json?.error === 'return_origin_denied', '子域不算同一个来源：拒（精确匹配）', x.text.slice(0, 100));
      x = await go('http://shop.example.com:3230.evil.example/');
      check(x.status === 400 && ['invalid', 'return_origin_denied'].includes(x.json?.error), '把白名单来源拼进另一个主机名（带非法端口）：拒', x.text.slice(0, 100));
      x = await go('http://192-168-3-88.example/');
      check(x.status === 400 && x.json?.error === 'return_origin_denied', '把白名单来源拼进另一个主机名：拒（origin 精确匹配）', x.text.slice(0, 100));
      x = await go('http://user:pw@shop.example.com:3230/');
      check(x.status === 400, '绝对地址里带账号口令：拒', x.text.slice(0, 100));
      x = await go('http://shop.example.com:3230/done?ticket=abc');
      check(x.status === 400, '绝对地址里已经带了 ticket：拒', x.text.slice(0, 100));
      for (const bad of [
        'http://shop.example.com:3230/a/../../evil',
        'http://shop.example.com:3230/%2e%2e/evil',
        'http://shop.example.com:3230//evil.com/steal',
        'http://shop.example.com:3230/%5c..%5cevil',
        'http://shop.example.com:3230/\t/../evil',
      ]) {
        const rr = await go(bad);
        check(rr.status === 400, 'agy-neon P0：白名单来源同样拒路径变形：' + JSON.stringify(bad), { status: rr.status });
      }
      x = await go('javascript:alert(1)');
      check(x.status === 400 && ['invalid', 'return_origin_denied'].includes(x.json?.error), 'javascript: 伪协议：不是 http(s)，也不是同源路径，拒', x.text.slice(0, 100));
      x = await go('/no-such-app/x');
      check(x.status === 400, '配了白名单也不放宽同源路径：仍须在台登记的应用路径下', x.text.slice(0, 100));
      // 登录门 enforce：兑票路由凭票放行（无需站内登录），但无效票、多余路径段、非 POST 都不能借放行越权
      const whoAnon = await ext.call('GET', '/api/auth/me', { headers: { origin: `http://${ext.host}`, 'sec-fetch-site': 'same-origin' } });
      console.log('  [diag] anon /api/auth/me:', whoAnon.status, whoAnon.text.slice(0, 140));
      const tkAnon = await ext.call('POST', '/api/bench-views/demo/accept-tickets', { ...s2, body: { view: 'accept', version: 1, kind: 'request', items: [reqItem('SO-ANON', 1, 1)], return: 'http://shop.example.com:3230/accept/done' } });
      check(tkAnon.status === 200, '（准备）登录门实例：登录用户签票', tkAnon.text.slice(0, 80));
      const anonHdr = { origin: `http://${ext.host}`, 'sec-fetch-site': 'same-origin' };
      const anonOk = await ext.call('POST', '/api/bench-views/demo/accept-redeem', { headers: anonHdr, body: { ticket: tkAnon.json.ticket } });
      check(anonOk.status === 200 && anonOk.json?.results?.[0]?.ok === true, '登录门开着：匿名（带浏览器标记、非 cli）兑有效票过门并写入', { status: anonOk.status, body: anonOk.text.slice(0, 100) });
      const anonBad = await ext.call('POST', '/api/bench-views/demo/accept-redeem', { headers: anonHdr, body: { ticket: 'at-invalid' } });
      check(anonBad.status === 409 && anonBad.json?.error !== 'login_required', '登录门开着：匿名兑无效票回 409（不是 401 login_required）', { status: anonBad.status, body: anonBad.text.slice(0, 80) });
      const anonExtra = await ext.call('POST', '/api/bench-views/demo/accept-redeem/extra', { headers: anonHdr, body: { ticket: tkAnon.json.ticket } });
      check(anonExtra.status === 401 && anonExtra.json?.error === 'login_required', '登录门开着：路径带多余段不放行（401 login_required）', { status: anonExtra.status, body: anonExtra.text.slice(0, 80) });
      for (const [label, badPath] of [
        ['前面多一段路径（钉住 ^ 锚点）', '/x/api/bench-views/a/accept-redeem'],
        ['台号里多一段（钉住单段台号边界）', '/api/bench-views/a/b/accept-redeem'],
        ['台号含下划线（非合法台号字符）', '/api/bench-views/a_b/accept-redeem'],
        ['台号以连字符开头（非合法台号首字符）', '/api/bench-views/-a/accept-redeem'],
        ['台号超 64 字符（超出台号长度上限）', `/api/bench-views/${'a'.repeat(65)}/accept-redeem`],
        ['末尾多斜杠（钉住 $ 锚点）', '/api/bench-views/demo/accept-redeem/'],
      ]) {
        const resBad = await ext.call('POST', badPath, { headers: anonHdr, body: { ticket: tkAnon.json.ticket } });
        check(resBad.status === 401 && resBad.json?.error === 'login_required', `登录门开着：${label}不放行（401 login_required）`, { badPath, status: resBad.status, body: resBad.text.slice(0, 80) });
      }
      const anonGet = await ext.call('GET', '/api/bench-views/demo/accept-redeem', { headers: anonHdr });
      check(anonGet.status === 401 && anonGet.json?.error === 'login_required', '登录门开着：非 POST 方法不放行（401 login_required）', { status: anonGet.status, body: anonGet.text.slice(0, 80) });
    } finally { await ext.stop(); }
  }
  // 白名单的值不合法：拒绝启动，说清是哪个变量
  { const badOrigin = await bootRetry('bad-origins', { WM_ACCEPT_TICKETS: 'on', WM_ACCEPT_RETURN_ORIGINS: 'ftp://x.example' }, { expectFail: true });
    check(badOrigin.failed && badOrigin.refused && /WM_ACCEPT_RETURN_ORIGINS/.test(badOrigin.log), '白名单的值不合法（非 http(s)）：拒绝启动，说清是哪个变量', badOrigin.log.slice(-200)); }
  { const badOrigin2 = await bootRetry('bad-origins-2', { WM_ACCEPT_TICKETS: 'on', WM_ACCEPT_RETURN_ORIGINS: 'http://x.example/path' }, { expectFail: true });
    check(badOrigin2.failed && badOrigin2.refused && /WM_ACCEPT_RETURN_ORIGINS/.test(badOrigin2.log), '白名单里带了路径：拒绝启动', badOrigin2.log.slice(-200)); }

  console.log('十一、签票被拒：回跳页带得走的错误码');
  // 回跳页（/accept-handoff）拿这些码回跳：return 合法（同源）时带 ?accept_error=<码> 回去；码就是应答里的 error
  const codes = {};
  for (const [label, who2, body] of [
    ['没登录', { headers: { ...REMOTE, ...same } }, reqBody([reqItem('SO-E', 1)])],
    ['没有权限', nobody, reqBody([reqItem('SO-E', 1)])],
    ['超过 50 项', requester, reqBody(Array.from({ length: 51 }, (_, i) => reqItem(`SO-E${i}`, i + 1)))],
    ['视图不存在', requester, reqBody([reqItem('SO-E', 1, V)], { view: 'nosuch', version: V })],
  ]) { const x = await srv.call('POST', `${B}/accept-tickets`, { ...who2, body }); codes[label] = { status: x.status, error: x.json?.error }; }
  check(codes['没登录'].status === 401 && codes['没登录'].error === 'login_required', '没登录：401 login_required（回跳页先引导登录，登录后自动重签）', codes['没登录']);
  check(codes['没有权限'].status === 403 && typeof codes['没有权限'].error === 'string', '没有权限：403，带错误码（回跳页带码回跳）', codes['没有权限']);
  check(codes['超过 50 项'].error === 'items_limit', '超过 50 项：items_limit（回跳页不必发请求就按同一上限拦）', codes['超过 50 项']);
  check(codes['视图不存在'].status === 404, '视图不存在：404，带错误码', codes['视图不存在']);
  // 回跳地址本身被拒：服务端回 return_origin_denied / invalid，回跳页不跳到没核过的地址
  { const x = await issue(requester, reqBody([reqItem('SO-E', 1)], { return: 'http://evil.example/' })); check(x.status === 400 && x.json?.error === 'return_origin_denied', '回跳地址被拒：return_origin_denied（回跳页停在错误页，不带着码跳外站）', x.text.slice(0, 100)); }

  await srv.stop();
} finally {
  if (typeof gh !== 'undefined' && gh.stop) await gh.stop();
}
console.log(`accept-tickets-e2e: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);