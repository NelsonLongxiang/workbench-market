#!/usr/bin/env node
/**
 * #1582 验收一次性票据（起隔离实例，假的登录提供方，NODE_ENV=test；WM_ACCEPT_TICKETS=on）。
 *
 *   零、开关缺省关：签票 / 认票 / 回跳都 404
 *   一、签票：同源 + 登录主体 + 对应动作的权限；「仅提交」和「验收」是两个动作，能分给不同的人（按台授予）
 *   二、同一轮：提交 → 待验 → 通过；写进 accept_records 的只有 accept-decide，写入人是签票本人
 *   三、退回：不填原因签票时就拒；退回后新开一轮重提（只写 accept_rounds），再验收通过
 *   四、首轮两张同批提交；同一轮并发认票只成功一次
 *   五、伪造 / 过期 / 重放 / 换项 / 越权：各条拒绝
 *
 *   node scripts/accept-tickets-test.mjs
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'tmp', `accept-tickets-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-accept-tickets-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.158' };
const RETURN_ORIGIN = 'https://hosted.example';
let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

let child = null, log = '';
async function boot(extraEnv = {}) {
  const port = await freePort();
  const data = join(OUT, 'data-' + port), home = join(OUT, 'home-' + port), ext = join(OUT, 'ext-' + port);
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on', WM_EXTENSIONS_DIR: ext }, extraEnv);
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  log = '';
  child.stdout.on('data', (x) => { log += String(x); });
  child.stderr.on('data', (x) => { log += String(x); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`隔离实例没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, text, json, location: res.headers.get('location') };
  };
  return { base, host: new URL(base).host, data, call };
}
async function stop() { if (child && child.exitCode === null) { child.kill(); await new Promise((r) => setTimeout(r, 400)); } child = null; }
function finish(code) {
  try { if (child) child.kill(); } catch { /* 已经退了 */ }
  rmSync(OUT, { recursive: true, force: true });
  console.log(`accept-tickets: ${pass} passed / ${fail} failed`);
  process.exit(code ?? (fail ? 1 : 0));
}

async function main() {
  const sameFor = (srv) => ({ origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' });
  const cli = { headers: { 'x-admin-token': ADMIN_TOKEN, 'sec-fetch-site': 'same-origin', ...REMOTE } };
  // 建台拒管理口令（台里是业务数据）；带拍板的角色只有属主能放行：用 admin 会话（夹具里默认带 owner 授予）放行，alpha 建台
  // 属主会话（夹具里 admin 默认带 owner 授予）：建台、放行带「决定」的角色和授予都用它
  const owner = (same) => ({ headers: { ...REMOTE, ...same }, session: SESSIONS.admin });
  // 建台拒管理口令（台里是业务数据）；属主会话（夹具里 admin 默认带 owner 授予）过全局那一档，直接用它建台。
  // 不把管理层给 alpha / beta：他们只该有各自的验收动作，否则「提交人没有验收动作」这条测不出来
  const manager = async (_srv, same) => owner(same);

  console.log('零、开关缺省关');
  let srv = await boot();
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  let same = sameFor(srv);
  let mgr = await manager(srv, same);
  let r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '示例台' } });
  check(r.status === 201, '（准备）建台', r.text.slice(0, 120));
  let a = await srv.call('POST', '/api/bench-views/demo/accept-tickets', { headers: { ...same, ...REMOTE, cookie: `session_id=${SESSIONS.admin}` }, body: { view: 'v', version: 1, kind: 'request', items: [{ round: 1, fingerprint: 'fp-aaaa1111', reason: 'x' }] } });
  check(a.status === 404 && a.json?.error === 'accept_tickets_off', '开关关着：签票 404', a.status + ' ' + a.text.slice(0, 100));
  a = await srv.call('POST', '/api/bench-views/demo/accept-redeem', { ...cli, body: { ticket: 'x'.repeat(43) } });
  check(a.status === 404 && a.json?.error === 'accept_tickets_off', '开关关着：认票 404', a.status + ' ' + a.text.slice(0, 100));
  a = await srv.call('GET', '/accept-handoff?bench=demo&view=v&version=1&kind=request&items=[]&return=' + encodeURIComponent(RETURN_ORIGIN + '/back'), { headers: { ...REMOTE, ...same } });
  check(a.status === 404 && a.json?.error === 'accept_tickets_off', '开关关着：回跳 404', a.status + ' ' + a.text.slice(0, 100));
  await stop();

  console.log('一、签票');
  srv = await boot({ WM_ACCEPT_TICKETS: 'on', WM_ACCEPT_RETURN_ORIGINS: RETURN_ORIGIN });
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  same = sameFor(srv);
  mgr = await manager(srv, same);
  r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '示例台' } });
  check(r.status === 201, '（准备）建台', r.text.slice(0, 120));
  // 自定义角色：只带一个动作；按台授予。alpha 只「提交」，beta 只「验收」（建台另给第三人，免得提交人同时是管理层）
  for (const [id, actions] of [['accept-submitter', ['bench-store.accept-request']], ['accept-judge', ['bench-store.accept-decide']]]) {
    const c = await srv.call('POST', `/api/roles/guest/copy`, { ...owner(same), body: { id, name: `合成${id}` } });
    const u = await srv.call('PUT', `/api/roles/${id}`, { ...owner(same), body: { permissions: [{ actions }] } });
    const ap = await srv.call('POST', `/api/roles/${id}/approve`, { ...owner(same) });
    check(c.status < 300 && u.status < 300 && (ap.status < 300 || ap.status === 409), `（准备）自定义角色 ${id}`, `${c.status} ${u.status} ${ap.status} ${u.text.slice(0, 160)} ${ap.text.slice(0, 160)}`);
  }
  // 带「决定」的角色只有属主能放行：起草、提交、放行都走 admin 会话（夹具里默认带 owner 授予）
  const grant = async (principal, role, scope) => { const g = await srv.call('POST', '/api/grants', { ...owner(same), body: { principal, role, scope, reason: '合成：验收票' } }); const id = g.json?.grant?.id; await srv.call('POST', `/api/grants/${id}/submit`, owner(same)); const a = await srv.call('POST', `/api/grants/${id}/approve`, owner(same)); return a.status; };
  check(await grant('user:alpha', 'accept-submitter', 'bench:demo') === 200 && await grant('user:beta', 'accept-judge', 'bench:demo') === 200, '（准备）alpha 只提交、beta 只验收，各按台授予');
  const B = '/api/bench-views/demo';
  const as = (s) => ({ headers: { ...REMOTE, ...same }, session: s });
  const issue = (s, body) => srv.call('POST', `${B}/accept-tickets`, { ...as(s), body });
  const redeem = (ticket, headers = cli) => srv.call('POST', `${B}/accept-redeem`, { headers, body: { ticket } });
  const reqBody = (rounds, extra = {}) => ({ view: 'orders', version: 1, kind: 'request', items: rounds.map((n) => ({ round: n, fingerprint: `fp-r${n}-aaaabbbb`, reason: '首次提交' })), ...extra });

  r = await issue(SESSIONS.alpha, reqBody([1]));
  check(r.status === 200 && /^[A-Za-z0-9_-]{43}$/.test(r.json?.ticket ?? '') && r.json?.expiresAt > Date.now(), '提交人签票：返回票与过期时刻', r.text.slice(0, 160));
  r = await issue(SESSIONS.beta, reqBody([1]));
  check(r.status === 403 && r.json?.error === 'accept_forbidden', '验收人没有「提交」动作：签不出 request 票', r.status + ' ' + r.text.slice(0, 100));

  r = await issue(SESSIONS.alpha, reqBody([1], { kind: 'decide', items: [{ round: 1, fingerprint: 'fp-r1-aaaabbbb', decision: 'pass' }] }));
  check(r.status === 403 && r.json?.error === 'accept_forbidden', '提交人没有「验收」动作：签不出 decide 票', r.status + ' ' + r.text.slice(0, 100));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, ...same }, body: reqBody([1]) });
  check(r.status === 401 && r.json?.error === 'login_required', '没登录：401', r.status + ' ' + r.text.slice(0, 100));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { 'x-admin-token': ADMIN_TOKEN, ...REMOTE, ...same }, body: reqBody([1]) });
  check(r.status === 401 && r.json?.error === 'login_required', '管理口令不认：票要以本人身份走', r.status + ' ' + r.text.slice(0, 100));
  r = await issue(SESSIONS.alpha, reqBody([1]));
  check(r.status === 200, '（准备）再签一张给跨站用', r.text.slice(0, 100));
  r = await srv.call('POST', `${B}/accept-tickets`, { headers: { ...REMOTE, ...same, 'sec-fetch-site': 'cross-site' }, session: SESSIONS.alpha, body: reqBody([1]) });
  check(r.status === 403 && r.json?.error === 'accept_cross_origin_denied', '跨站：403', r.status + ' ' + r.text.slice(0, 100));
  r = await issue(SESSIONS.alpha, reqBody([1], { items: [{ round: 1, fingerprint: 'fp-r1-aaaabbbb', decision: 'pass' }] }));
  check(r.status === 400 && r.json?.error === 'accept_invalid', 'request 带 decision：400', r.status + ' ' + r.text.slice(0, 100));
  r = await issue(SESSIONS.alpha, reqBody([1], { items: [{ round: 1, fingerprint: 'fp-r1-aaaabbbb' }] }));
  check(r.status === 400 && r.json?.error === 'accept_invalid', 'request 不填理由：400', r.status + ' ' + r.text.slice(0, 100));
  r = await issue(SESSIONS.alpha, reqBody([1], { kind: 'decide', items: [{ round: 1, fingerprint: 'fp-r1-aaaabbbb', decision: 'return' }] }));
  check(r.status === 403, '（前置）alpha 没有 decide，先看权限', r.status);
  r = await issue(SESSIONS.beta, reqBody([1], { kind: 'decide', items: [{ round: 1, fingerprint: 'fp-r1-aaaabbbb', decision: 'return' }] }));
  check(r.status === 400 && r.json?.error === 'accept_invalid', '退回不填原因：签票时就拒（400）', r.status + ' ' + r.text.slice(0, 200));

  console.log('二、同一轮：提交 → 待验 → 通过');
  let t = (await issue(SESSIONS.alpha, reqBody([1]))).json;
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.round === 1 && r.json?.results?.[0]?.ok === true && r.json?.results?.[0]?.at > 0, '认票：这一项 ok、带时刻', r.text.slice(0, 200));
  const dbOf = () => new DatabaseSync(join(srv.data, 'workbench-market.db'), { readOnly: true });
  let d = dbOf();
  let rows = d.prepare('SELECT round, bench, view, fingerprint, state, submitted_by FROM accept_rounds').all();
  check(rows.length === 1 && rows[0].state === 'pending' && rows[0].submitted_by === 'user:alpha' && rows[0].view === 'orders', 'accept_rounds：一轮一行，提交人是签票本人', rows);
  check(d.prepare('SELECT COUNT(*) AS n FROM accept_records').get().n === 0, 'accept-request 不写 accept_records');
  d.close();
  r = await redeem(t.ticket);
  check(r.status === 401 && r.json?.error === 'accept_ticket_invalid', '同一张票重放：401', r.status + ' ' + r.text.slice(0, 100));

  t = (await issue(SESSIONS.beta, reqBody([1], { kind: 'decide', items: [{ round: 1, fingerprint: 'fp-r1-aaaabbbb', decision: 'pass', reason: '符合' }] }))).json;
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '验收通过', r.text.slice(0, 200));
  d = dbOf();
  rows = d.prepare('SELECT round, decision, decided_by FROM accept_records').all();
  check(rows.length === 1 && rows[0].round === 1 && rows[0].decision === 'pass' && rows[0].decided_by === 'user:beta', 'accept_records：主键是轮次号，写入人是签票人本人（不是应用会话）', rows);
  check(d.prepare("SELECT state FROM accept_rounds WHERE round = 1").get().state === 'passed', '这一轮标为 passed');
  d.close();

  console.log('三、退回后新开一轮重提');
  t = (await issue(SESSIONS.alpha, reqBody([2]))).json;
  await redeem(t.ticket);
  t = (await issue(SESSIONS.beta, reqBody([2], { kind: 'decide', items: [{ round: 2, fingerprint: 'fp-r2-aaaabbbb', decision: 'return', reason: '资料不全' }] }))).json;
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '退回（带原因）', r.text.slice(0, 200));
  d = dbOf();
  check(d.prepare("SELECT state FROM accept_rounds WHERE round = 2").get().state === 'returned', '这一轮标为 returned');
  d.close();
  // 新开一轮重提：退回的轮次按新指纹回到 pending；旧票的指纹对不上
  t = (await issue(SESSIONS.beta, reqBody([2], { kind: 'decide', items: [{ round: 2, fingerprint: 'fp-r2-aaaabbbb', decision: 'pass' }] }))).json;
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.ok === false && r.json?.results?.[0]?.error === 'already_decided', '已结的轮不能再结', r.text.slice(0, 200));
  t = (await issue(SESSIONS.alpha, { view: 'orders', version: 1, kind: 'request', items: [{ round: 2, fingerprint: 'fp-r2-newfff0000', reason: '补齐后重提' }] })).json;
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '新开一轮重提：退回的轮次回到 pending', r.text.slice(0, 200));
  d = dbOf();
  rows = d.prepare('SELECT round, fingerprint, state FROM accept_rounds WHERE round = 2').all();
  check(rows[0].state === 'pending' && rows[0].fingerprint === 'fp-r2-newfff0000', 'accept_rounds 只改这一轮：新指纹、pending；accept_records 原样');
  check(d.prepare('SELECT COUNT(*) AS n FROM accept_records WHERE round = 2').get().n === 1, '重提不碰 accept_records');
  d.close();

  console.log('四、首轮两张同批提交；同一轮并发认票只成功一次');
  t = (await issue(SESSIONS.alpha, reqBody([11, 12]))).json;
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.length === 2 && r.json?.results?.every((x) => x.ok), '两张同批提交：都 ok', r.text.slice(0, 240));
  // 同一轮两张票（提交人各签一张），并发认票
  const pair = await Promise.all([issue(SESSIONS.alpha, reqBody([13])), issue(SESSIONS.alpha, reqBody([13]))]);
  const two = pair.map((x) => x.json?.ticket);
  check(two.every(Boolean), '（准备）同一轮签出两张票', pair.map((x) => x.status));
  r = await Promise.all([redeem(two[0]), redeem(two[1])]);
  const oks = r.filter((x) => x.json?.results?.[0]?.ok === true).length;
  check(oks === 1 && r.some((x) => x.json?.results?.[0]?.error === 'already_pending'), '同一轮并发认票：只成功一次，另一个 already_pending', r.map((x) => x.text.slice(0, 140)));
  d = dbOf();
  check(d.prepare('SELECT COUNT(*) AS n FROM accept_rounds WHERE round = 13').get().n === 1, '库里只有一轮');
  d.close();

  console.log('五、伪造 / 过期 / 换项 / 越权');
  r = await redeem('x'.repeat(43));
  check(r.status === 401 && r.json?.error === 'accept_ticket_invalid', '伪造的票：401', r.status + ' ' + r.text.slice(0, 100));
  r = await srv.call('POST', `${B}/accept-redeem`, { ...cli, body: {} });
  check(r.status === 401 && r.json?.error === 'accept_ticket_invalid', '不带票：401', r.status + ' ' + r.text.slice(0, 100));
  t = (await issue(SESSIONS.alpha, reqBody([21]))).json;
  // 换台：拿 demo 的票去别的台认
  r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'other', title: '另一个台' } });
  check(r.status === 201, '（准备）第二个台', r.status);
  r = await srv.call('POST', '/api/bench-views/other/accept-redeem', { ...cli, body: { ticket: t.ticket } });
  check(r.status === 401 && r.json?.error === 'accept_ticket_invalid', '拿错台认票：401', r.status + ' ' + r.text.slice(0, 100));
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.ok === true, '拿错台没烧票：改对了还能用', r.text.slice(0, 160));
  // 指纹对不上（签票后内容变了）
  t = (await issue(SESSIONS.beta, reqBody([22], { kind: 'decide', items: [{ round: 22, fingerprint: 'fp-wrong00000000', decision: 'pass' }] }))).json;
  await redeem((await issue(SESSIONS.alpha, reqBody([22]))).json.ticket);
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.error === 'fingerprint_mismatch', '指纹和 accept_rounds 对不上：这一项拒', r.text.slice(0, 200));
  // 认票时签票人已被撤权
  t = (await issue(SESSIONS.beta, reqBody([23], { kind: 'decide', items: [{ round: 23, fingerprint: 'fp-r23-aaaabbbb', decision: 'pass' }] }))).json;
  await redeem((await issue(SESSIONS.alpha, reqBody([23]))).json.ticket);
  const list = (await srv.call('GET', '/api/grants?principal=user:beta', { ...cli })).json?.grants ?? [];
  const g = list.find((x) => x.role === 'accept-judge' && x.status === 'active');
  let revoked = null;
  if (g) revoked = await srv.call('POST', `/api/grants/${g.id}/revoke`, { ...cli, body: { reason: '合成：撤权' } });
  check(!!g, '（准备）找到 beta 的授予', list.map((x) => [x.id, x.role, x.status]));
  r = await redeem(t.ticket);
  check(r.status === 200 && r.json?.results?.[0]?.ok === false && r.json?.results?.[0]?.error === 'forbidden', '签票后被撤权：认票整单拒（forbidden）', r.status + ' ' + r.text.slice(0, 200));

  // 回跳
  const handoff = (qs, headers) => srv.call('GET', '/accept-handoff?' + new URLSearchParams(qs).toString(), { headers });
  r = await handoff({ bench: 'demo', view: 'orders', version: '1', kind: 'request', items: JSON.stringify([{ round: 31, fingerprint: 'fp-r31-aaaabbbb', reason: '回跳' }]), return: RETURN_ORIGIN + '/back' }, { ...REMOTE, ...same });
  check(r.status === 302 && (r.location ?? '').startsWith('/login?next='), '回跳：没登录先去登录（带上原地址）', r.status + ' ' + r.location);
  r = await handoff({ bench: 'demo', view: 'orders', version: '1', kind: 'request', items: JSON.stringify([{ round: 31, fingerprint: 'fp-r31-aaaabbbb', reason: '回跳' }]), return: RETURN_ORIGIN + '/back' }, { ...REMOTE, ...same, cookie: `session_id=${SESSIONS.alpha}` });
  check(r.status === 302 && r.location?.startsWith(RETURN_ORIGIN + '/back?ticket='), '回跳：登录后自动签票再回跳 return?ticket=', r.status + ' ' + r.location);
  r = await handoff({ bench: 'demo', view: 'orders', version: '1', kind: 'request', items: JSON.stringify([{ round: 31, fingerprint: 'fp-r31-aaaabbbb', reason: '回跳' }]), return: 'https://evil.example/phish' }, { ...REMOTE, ...same });
  check(r.status === 403 && r.json?.error === 'accept_return_origin_denied', '回跳到没登记的来源：403（防开放重定向）', r.status + ' ' + r.text.slice(0, 100));
  r = await handoff({ bench: 'demo', view: 'orders', version: '1', kind: 'decide', items: JSON.stringify([{ round: 31, fingerprint: 'fp-r31-aaaabbbb', decision: 'pass' }]), return: RETURN_ORIGIN + '/back' }, { ...REMOTE, ...same, cookie: `session_id=${SESSIONS.alpha}` });
  check(r.status === 403 && r.json?.error === 'accept_forbidden', '回跳也核权限：提交人走不出验收票', r.status + ' ' + r.text.slice(0, 100));

  await stop();
  finish();
}

main().catch((e) => { console.error(e); try { if (child) child.kill(); } catch { /* 已经退了 */ } rmSync(OUT, { recursive: true, force: true }); process.exit(1); });