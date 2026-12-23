#!/usr/bin/env node
/** 坏请求和半路断开的连接要当场接住，不能漏到进程级兜底（index.ts 的 uncaughtException 只记一行 [fatal]、进程不退，平时看不出来）。
 *  判据：服务的错误输出里一行 [fatal] 都没有。合成实例、登录门打开、全新 DATA_DIR、随机回环端口；身份回答由本机替身给，断开的时机跟着「替身被问到」走，不猜毫秒数。
 *   X1 压缩的请求体后面还带着别的字节：没登录就能发的 JSON 口，答复和不压缩的一样，不留 [fatal]
 *   X2 升级请求在等登录判定时断开：不留 [fatal]
 *   X3 判定说可以、对方已经走了：不去连台
 *   X4 台一直不回话，等着的时候断开：不留 [fatal]
 *   X5 这些都发过以后：健康、压缩的请求体、正常的升级照旧 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';

const TMP = resolve('tmp/unhandled-errors-test-' + Date.now().toString(36));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (s) => new Promise((done) => s.listen(0, '127.0.0.1', () => done(s.address().port)));

// 身份替身：每个会话值一份安排（被问到时告诉测试；什么时候回答由测试定）
const plans = new Map();
const plan = (sid, held = false) => { const asked = Promise.withResolvers(), go = Promise.withResolvers(); if (!held) go.resolve(); plans.set(sid, { asked, go }); return plans.get(sid); };
const identity = createServer(async (rq, rs) => {
  const p = plans.get(/session_id=([^;\s]+)/.exec(rq.headers.cookie ?? '')?.[1] ?? '');
  p?.asked.resolve(); await p?.go.promise;
  rs.setHeader('content-type', 'application/json');
  rs.end(JSON.stringify(p ? { ok: true, viewer: { login: 'alpha', uid: 11, sub: 'user:alpha', name: null, admin: false } } : { ok: false, http: 401, error: '合成：不认识' }));
});
// 台的替身：/quiet 收下升级请求不回话，别的照常握手、原样送回
const came = [];
const upstream = createServer((_rq, rs) => rs.end('好的'));
upstream.on('upgrade', (rq, s) => { came.push(rq.url); s.on('error', () => {}); if (rq.url.startsWith('/quiet')) return; s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'); s.pipe(s); });
const [idPort, upPort] = await Promise.all([listen(identity), listen(upstream)]);

let server, err = '', PORT;
const fatals = () => err.match(/\[fatal\][^\n]*/g) ?? [];
const start = async () => {
  PORT = await freePort(); err = ''; rmSync(TMP, { recursive: true, force: true }); mkdirSync(join(TMP, 'data'), { recursive: true });
  const env = { ...process.env, MCP_GATEWAY: 'off', NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), ADMIN_TOKEN: 'unhandled-errors', REDIS_URL: '', WM_LOGIN_GATE: 'enforce', IDENTITY_SEAM_ROOT: resolve('.'), IDENTITY_FAKE_REMOTE_URL: `http://127.0.0.1:${idPort}/` };
  for (const k of ['WM_ODOO_URL', 'WM_EXTENSIONS_DIR', 'WM_ODOO_ORIGINS']) delete env[k];
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(resolve('scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
  server.stderr.on('data', (c) => (err += c));
  for (const end = Date.now() + 60_000; Date.now() < end && server.exitCode === null; await wait(150)) {
    const h = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.json()).catch(() => null);
    if (h?.self_probe?.passed) return;
  }
  const e = instanceStartError(`合成实例没起来：${err.slice(-600)}`, err); server.kill('SIGKILL'); throw e;
};

/** 按给定的几段发一个压缩的请求体，段与段之间隔一下；要到答复的状态行和正文 */
const post = (path, parts, gap = 60) => new Promise((done) => {
  let got = '';
  const c = connect(PORT, '127.0.0.1', async () => {
    c.write(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: ${parts.reduce((n, p) => n + p.length, 0)}\r\n\r\n`);
    for (const p of parts) { c.write(p); await wait(gap); }
    await wait(200); c.destroy(); done({ status: Number(got.split(' ')[1]), body: got.slice(got.indexOf('\r\n\r\n') + 4) });
  });
  c.setNoDelay(true); c.on('data', (d) => (got += d)); c.on('error', () => {});
});
/** 从别的机器来的升级请求（带转发头，不走本机直连的放行） */
const upgrade = (path, sid) => {
  const c = connect(PORT, '127.0.0.1', () => c.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from('synthetic-key-16').toString('base64')}\r\nX-Forwarded-For: 198.51.100.7\r\nCookie: session_id=${sid}\r\n\r\n`));
  c.got = ''; c.on('data', (d) => (c.got += d)); c.on('error', () => {});
  return c;
};
const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (f()) return true; return false; };

try {
  await startWithEnvironmentRetry(start);
  const base = `http://127.0.0.1:${PORT}`;
  const made = await fetch(`${base}/api/workbenches`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'unhandled-errors' }, body: JSON.stringify({ name: '合成台', url: `http://127.0.0.1:${upPort}`, type: 'web', description: '用途·合成', access: 'all' }) });
  const id = (await made.json()).id;
  ok('准备：合成台登记上', made.status === 201 && Number.isInteger(id), `${made.status}`);

  // X1：压缩的正文到此为止，后面先是补零、再是别的字节。补零让解压提前收尾，别的字节在收尾之后才到
  const body = Buffer.from(JSON.stringify({ username: 'nobody', password: 'synthetic-wrong' }));
  const bad = [Buffer.concat([gzipSync(body), Buffer.alloc(16)]), Buffer.alloc(16, 0x41)];
  for (const path of ['/api/auth/login', '/a2a/direct']) {
    const plain = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const said = [plain.status, await plain.text()];
    const before = fatals().length, answers = [];
    for (const gap of [60, 120]) answers.push(await post(path, bad, gap)); // 一个接一个、只发两次：登录口自己有限流
    ok(`X1 ${path}：压缩体后面带着别的字节，不留 [fatal]，答复和不压缩的一样是 ${said[0]}`, fatals().length === before && answers.every((a) => a.status === said[0]), { 兜底: fatals().slice(before, before + 1), answers: answers.map((a) => a.status), said: said[1].slice(0, 120) });
  }

  // X2、X3：被问到是谁的那一刻对方断开；过一会儿才答「认得」
  const before2 = fatals().length, held = plan('unhandled-leaves-early-01', true), left = upgrade(`/go/${id}/left`, 'unhandled-leaves-early-01');
  await held.asked.promise; left.resetAndDestroy(); await wait(80); held.go.resolve(); await wait(400);
  ok('X2 等登录判定时断开：不留 [fatal]', fatals().length === before2, fatals().slice(before2));
  ok('X3 判定说可以、对方已经走了：不去连台', !came.includes('/left'), came);

  const before4 = fatals().length; plan('unhandled-quiet-bench-001');
  const quiet = upgrade(`/go/${id}/quiet`, 'unhandled-quiet-bench-001');
  const reached = await until(() => came.includes('/quiet')); quiet.resetAndDestroy(); await wait(300);
  ok('X4 台一直不回话，等着的时候断开：不留 [fatal]', reached && fatals().length === before4, { reached, 兜底: fatals().slice(before4) });

  plan('unhandled-stays-online-01');
  const fine = upgrade(`/go/${id}/fine`, 'unhandled-stays-online-01');
  const shaken = await until(() => fine.got.includes(' 101 ')); fine.write('你好'); const echoed = await until(() => Buffer.from(fine.got).toString().includes('你好')); fine.destroy();
  const packed = await post('/a2a/direct', [gzipSync(body)]);
  const health = await fetch(`${base}/api/health`);
  ok('X5 正常的升级照旧握手、来回送', shaken && echoed, fine.got.slice(0, 200));
  ok('X5 正常的压缩请求体照旧读得懂，健康 200，进程还在', packed.status === 401 && health.status === 200 && server.exitCode === null, { packed: packed.status, health: health.status });
  ok('从头到尾一行 [fatal] 都没有', fatals().length === 0, fatals().slice(0, 3));
} catch (e) { ok('过程没有出错', false, String(e?.stack ?? e)); }
finally {
  server?.kill('SIGKILL'); for (const s of [identity, upstream]) { s.closeAllConnections(); s.close(); }
  if (fail) console.log(err.slice(-1200)); await wait(100); rmSync(TMP, { recursive: true, force: true });
}
console.log(`unhandled-errors-test: ${pass} 过 / ${fail} 不过`);
process.exit(fail ? 1 : 0);
