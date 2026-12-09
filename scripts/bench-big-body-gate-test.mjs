#!/usr/bin/env node
/**
 * #1438 大包闸（同一进程同时只收一个「大」rows 请求体）的 HTTP 层测试：
 *   正向：一个大包（>8 MB）单独放行，写进去；
 *   负向：一个大包进行中，第二个并发大包立刻 429 big_write_busy（Retry-After 2）；
 *   小请求不受闸影响：大包进行中，小请求照常 200；
 *   32/33 MB 边界在 store 层另有断言（bench-store-smoke L10b/#1438），这里不重复造 32 MB 体。
 * 夹具只在隔离实例（合成身份、只听回环），不访问任何外部系统。
 *
 *   node scripts/bench-big-body-gate-test.mjs
 */
import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(ROOT, 'tmp', `bench-big-body-gate-${process.pid}-${Date.now().toString(36)}`);
const ADMIN_TOKEN = 'synthetic-big-body-gate-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.77' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (cond, label, detail) => { if (cond) pass++; else fail++; console.log(`  ${cond ? '✓' : '✗'} ${label}`, cond ? '' : JSON.stringify(detail)?.slice(0, 300)); };
const show = (x) => JSON.stringify(x);
const eq = (a, b) => show(a) === show(b);
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }
try {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
  const port = await freePort();
  const data = join(OUT, 'data'), home = join(OUT, 'home');
  for (const d of [data, home]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin' });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const end = Date.now() + 40000; !ready && Date.now() < end && child.exitCode === null;) { try { ready = (await fetch(base + '/api/health')).status === 200; } catch { /* 还没起来 */ } if (!ready) await sleep(200); }
  if (!ready) throw new Error('实例没起来：' + log.slice(-500));
  const admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
  const session = SESSIONS.alpha;
  // 登录与授予：alpha 管理层，走 bench-views 路由
  const call = async (method, path, { headers = {}, body, raw, session: sid } = {}) => {
    const h = { ...headers };
    if (sid) h.cookie = `session_id=${sid}`;
    let payload;
    if (raw !== undefined) { payload = raw; h['content-type'] = 'application/json'; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const r = await fetch(base + path, { method, headers: h, body: payload });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  await call('GET', '/api/auth/viewer', { session });
  const grantFlow = async (body) => { const d = await call('POST', '/api/grants', { body }); const id = d.json?.grant?.id; await call('POST', `/api/grants/${id}/submit`); const a = await call('POST', `/api/grants/${id}/approve`); return a.status; };
  // 授予：management 带业务的拍板只有属主能放行——创建与批准都用属主会话（合成属主 root-admin）
  const ownerSession = SESSIONS.admin;
  const g = await call('POST', '/api/grants', { session: ownerSession, body: { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：大包闸' } });
  const gid = g.json?.grant?.id;
  await call('POST', `/api/grants/${gid}/submit`, { session: ownerSession });
  const approved = await call('POST', `/api/grants/${gid}/approve`, { session: ownerSession });
  ok(approved.status === 200, '（准备）alpha 拿到管理层授予（属主批）', { create: g.status, approve: approved.status, msg: approved.text.slice(0, 120) });
  const bv = (method, path, opts = {}) => call(method, `/api/bench-views${path}`, { ...opts, session });
  // 开一张台卡（要先有台）
  const mkWb = await call('POST', '/api/workbenches', { ...admin, body: { name: '合成·闸台', url: 'http://127.0.0.1:9/gate', type: 'web' } });
  const W1 = mkWb.json?.id;
  ok(Number.isInteger(W1), '（准备）合成台登记', mkWb.status);
  const bind = await bv('POST', '', { body: { workbench_id: W1 } });
  const ref = bind.json?.bench?.slug ?? bind.json?.slug ?? 'gate';
  ok(bind.status === 201 || bind.status === 200, '（准备）卡片绑台', bind.status);
  await bv('PUT', `/${ref}/datasets/big_ds`, { body: { key: ['id'], columns: [{ name: 'id', type: 'integer' }, { name: 'v', type: 'text' }] } });
  // 大包：9 MB（>8 MB 阈值、<32 MB replaceBytes）；小包：1 KB
  // 一格文本上限 1 万字符：大包靠「很多行」凑体积，不靠单格放长文本
  const bigRows = (from) => Array.from({ length: 1200 }, (_, i) => ({ id: from + i, v: 'x'.repeat(9_000) }));
  const bigBody = JSON.stringify(bigRows(1));
  const smallBody = JSON.stringify([{ id: 900001, v: 'small' }]);
  ok(Buffer.byteLength(bigBody) > 8 * 1024 * 1024 && Buffer.byteLength(bigBody) < 32 * 1024 * 1024, '（准备）大包真的超过 8 MB 阈值、且小于 32 MB replaceBytes', Buffer.byteLength(bigBody));
  // 造一个大包在途：声明整个长度、只发一半请求体就停住。闸在收包之前拿、写完才放，停多久它就占多久，不靠时间赛跑
  const rowsPath = `/api/bench-views/${ref}/datasets/big_ds/rows`;
  const bytes = Buffer.from(bigBody);
  const held = request({ host: '127.0.0.1', port, method: 'POST', path: `${rowsPath}?op=replace`,
    headers: { cookie: `session_id=${session}`, 'x-forwarded-for': REMOTE['x-forwarded-for'], 'content-type': 'application/json', 'content-length': bytes.length } });
  const first = new Promise((resolve, reject) => {
    held.on('error', reject);
    held.on('response', (r) => { let text = ''; r.on('data', (d) => { text += d; }); r.on('end', () => resolve({ status: r.statusCode, text })); });
  });
  held.write(bytes.subarray(0, bytes.length >> 1));
  // 第二个大包：第一个的请求头到服务端之前它可能抢先进去（照常写成功），所以撞到闸为止最多试几次
  let second = null;
  for (let i = 0; i < 20 && second?.status !== 429; i++) {
    await sleep(100);
    second = await call('POST', `${rowsPath}?op=replace`, { session, raw: bigBody });
  }
  ok(second.status === 429 && second.text.includes('big_write_busy'), '#1438 大包闸：第一个大包进行中，第二个并发大包立刻 429 big_write_busy', { status: second.status, text: second.text.slice(0, 160) });
  ok(second.headers.get('retry-after') === '2', '#1438 大包闸：429 带 Retry-After 2', second.headers.get('retry-after'));
  // 大包还停在半路上时发小包：闸放它过去，不等大包
  const smallDuring = await call('POST', `${rowsPath}?op=append`, { session, raw: smallBody });
  ok(smallDuring.status === 200, '#1438 大包闸：大包进行中，小请求不被闸挡', { status: smallDuring.status, text: smallDuring.text.slice(0, 120) });
  held.end(bytes.subarray(bytes.length >> 1));
  const firstResult = await first;
  ok(firstResult.status === 200, '#1438 大包闸：单个大包放行并写成功', { status: firstResult.status, text: firstResult.text.slice(0, 120) });
  // 大包是整份替换，会盖掉它在途时写进的小包；落地之后再追加一次，核两者都在
  await call('POST', `${rowsPath}?op=append`, { session, raw: smallBody });
  const after = await bv('GET', `/${ref}/datasets`);
  ok((after.json?.datasets ?? []).find((d) => d.name === 'big_ds')?.row_count === 1201, '#1438 大包闸：之后数据就位（大包 1200 行 + 小包 1 行）', show((after.json?.datasets ?? []).map((d) => [d.name, d.row_count])));
  const third = await call('POST', `/api/bench-views/${ref}/datasets/big_ds/rows?op=replace`, { session, raw: JSON.stringify(bigRows(1)) });
  ok(third.status === 200, '#1438 大包闸：闸释放后下一个大包照常进来', { status: third.status });
  await child.kill('SIGTERM');
  await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); });
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`bench-big-body-gate-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
