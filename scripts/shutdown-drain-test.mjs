#!/usr/bin/env node
/**
 * 停机收尾：收到 SIGTERM 后，把正在办的请求答完，落库、关库，再退出；挂着不会自己结束的连接不等。
 *
 *   一、挂着 MCP 通知流、经门户的 SSE、经门户的 WebSocket，停机时还有一个 1.2 秒才答得完的请求：
 *       慢请求拿到完整应答，进程两三秒内以 0 退出，库是关好的（没有留下 -wal 文件），刚答完的请求也记进了采纳统计；
 *       停机时正忙的长连接，答完又接着发来的请求照答，答完断开这条连接，再来就连不上了
 *   二、有一个请求永远不答：等到 5 秒就不再等，照样落库、关库、以 0 退出，日志写明有几个没等到
 *
 * 隔离：空的 DATA_DIR（tmp/ 下现建、跑完删），上游是本机的假服务，不连外网。
 *   node scripts/shutdown-drain-test.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { spawn } from './owned-script-fixture.mjs';

const ADMIN = 'shutdown-drain-synthetic-admin';
mkdirSync('tmp', { recursive: true });
const OUT = mkdtempSync(resolve('tmp', 'shutdown-drain-'));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await sleep(20); return f(); };

// 假上游：/slow 过 1.2 秒才答，/mid 过 0.3 秒，/never 永远不答，/sse 一直挂着，WebSocket 握手成功之后也一直挂着
const reached = { slow: 0, mid: 0, never: 0 };
const upstream = createServer((req, res) => {
  if (req.url.startsWith('/slow')) { reached.slow++; setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ done: 'x'.repeat(5000) })); }, 1200); return; }
  if (req.url.startsWith('/mid')) { reached.mid++; setTimeout(() => res.end('mid'), 300); return; }
  if (req.url.startsWith('/never')) { reached.never++; return; }
  if (req.url.startsWith('/sse')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':ok\n\n'); return; }
  res.writeHead(200).end('ok');
});
upstream.on('upgrade', (_req, socket) => { socket.on('error', () => {}); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); });
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));

async function bootOnce(name) {
  const port = await freePort(), data = join(OUT, name);
  mkdirSync(data, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, HOME: join(data, 'home'), NODE_ENV: 'test', PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, ADMIN_TOKEN: ADMIN, MCP_GATEWAY: 'on', REDIS_URL: '' },
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`, end = Date.now() + 60_000;
  let up = false;
  while (!up && Date.now() < end && child.exitCode === null) { try { up = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ } if (!up) await sleep(150); }
  if (!up) { child.kill('SIGKILL'); throw instanceStartError(`实例 ${name} 没起来`, log); }
  const post = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': ADMIN }, body: JSON.stringify(body) })).json();
  const bench = (await post('/api/workbenches', { name: '停机测试台', url: `http://127.0.0.1:${upstream.address().port}/`, description: '停机收尾测试夹具' })).id;
  return { name, port, base, data, child, bench, post, log: () => log };
}
const boot = (name) => startWithEnvironmentRetry((i) => bootOnce(i > 1 ? `${name}-r${i}` : name), { label: `实例 ${name}` });

/** 发一个请求，交回状态、头和正文；连接断了交回 error */
const hit = (srv, path, { agent, headers } = {}) => new Promise((done) => {
  const r = request({ host: '127.0.0.1', port: srv.port, path, agent, headers }, (res) => {
    let text = ''; res.setEncoding('utf8'); res.on('data', (c) => { text += c; });
    res.on('end', () => done({ status: res.statusCode, headers: res.headers, text })); res.on('error', (e) => done({ error: e.code ?? String(e) }));
  });
  r.on('error', (e) => done({ error: e.code ?? String(e) })); r.end();
});
/** 挂一条不会结束的流，等到第一段字节来了才算挂上 */
const hold = (srv, path, headers) => new Promise((done, bad) => {
  const r = request({ host: '127.0.0.1', port: srv.port, path, agent: false, headers }, (res) => { res.on('error', () => {}); res.once('data', () => done({ status: res.statusCode, type: res.headers['content-type'] })); });
  r.on('error', (e) => bad(e)); r.end();
});
const holdWs = (srv, path) => new Promise((done, bad) => {
  const s = connect(srv.port, '127.0.0.1', () => s.write([`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${srv.port}`, 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', '', ''].join('\r\n')));
  s.once('data', (d) => done(String(d).split('\r\n')[0])); s.on('error', (e) => bad(e));
});
/** 发 SIGTERM，等它自己退出 */
const stop = (srv) => new Promise((done) => {
  const t0 = performance.now();
  const giveUp = setTimeout(() => { srv.child.kill('SIGKILL'); }, 15_000);
  srv.child.once('exit', (code, signal) => { clearTimeout(giveUp); done({ code, signal, ms: Math.round(performance.now() - t0) }); });
  srv.child.kill('SIGTERM');
});
const walLeft = (srv) => existsSync(join(srv.data, 'workbench-market.db-wal'));
const shutdownLines = (srv) => srv.log().split('\n').filter((l) => l.includes('[shutdown]'));

async function busy() {
  const srv = await boot('busy');
  const { token } = await srv.post('/api/mcp/sessions', { name: 'shutdown-drain', grants: [] });
  const stream = await hold(srv, '/mcp', { authorization: `Bearer ${token}`, accept: 'text/event-stream' });
  const proxied = await hold(srv, `/go/${srv.bench}/sse`);
  const ws = await holdWs(srv, `/go/${srv.bench}/ws`);
  // 一条长连接：停机时手上有一个请求，答完马上又发一个，再发一个
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const chain = (async () => [await hit(srv, `/go/${srv.bench}/mid`, { agent }), await hit(srv, '/api/health', { agent }), await hit(srv, '/api/health', { agent })])();
  const slow = hit(srv, `/go/${srv.bench}/slow`);
  await until(() => reached.slow === 1 && reached.mid === 1, 5000);
  const wal = walLeft(srv);
  const exit = await stop(srv), left = walLeft(srv); // 先看有没有留下 -wal，下面开库核对会再带出一个
  const s = await slow, [first, second, third] = await chain; agent.destroy();
  const db = new DatabaseSync(join(srv.data, 'workbench-market.db'), { readOnly: true });
  const counted = Object.fromEntries(db.prepare("SELECT endpoint, SUM(hits) AS n FROM endpoint_stats GROUP BY endpoint").all().map((r) => [r.endpoint, r.n])); db.close();
  console.log(`一、挂着三种长连接、一个慢请求时停机（用了 ${exit.ms} 毫秒）`);
  ok('前提：通知流、经门户的 SSE、WebSocket 都挂上了，库正用着', stream.type?.startsWith('text/event-stream') && proxied.type?.startsWith('text/event-stream') && / 101 /.test(ws) && wal, { stream, proxied, ws, wal });
  ok('正在办的慢请求拿到完整的应答', s.status === 200 && JSON.parse(s.text).done.length === 5000, { ...s, text: s.text?.length });
  ok('以 0 退出，不等那几条不会结束的连接', exit.code === 0 && exit.ms >= 800 && exit.ms < 4000, exit);
  ok('库是关好的：没有留下 -wal 文件', !left);
  ok('停机时正忙的长连接：手上的答完，接着来的也照答，答完断开；再来就连不上了', first.status === 200 && first.text === 'mid' && second.status === 200 && second.headers.connection === 'close' && Boolean(third.error), [first, { ...second, text: undefined }, third]);
  ok('刚答完的请求也记进了采纳统计（经门户三次：SSE 没答完不算）', counted['/go/:id'] === 2, counted);
  ok('日志里没有「没等到」', shutdownLines(srv).length >= 2 && !shutdownLines(srv).some((l) => /没答完|timeout|failed/.test(l)), shutdownLines(srv));
}

async function stuck() {
  const srv = await boot('stuck');
  const never = hit(srv, `/go/${srv.bench}/never`);
  await until(() => reached.never === 1, 5000);
  const exit = await stop(srv), n = await never;
  console.log(`二、有一个请求永远不答时停机（用了 ${exit.ms} 毫秒）`);
  ok('等到 5 秒就不再等，以 0 退出', exit.code === 0 && exit.ms >= 4800 && exit.ms < 7500, exit);
  ok('照样关好了库', !walLeft(srv));
  ok('那个请求是连接断开，不是编出来的应答', Boolean(n.error), n);
  ok('日志写明有 1 个没等到', shutdownLines(srv).some((l) => /1 个请求 5 秒没答完/.test(l)), shutdownLines(srv));
}

try { await Promise.all([busy(), stuck()]); }
catch (e) { fail++; console.log(`  ✗ 没跑完：${String(e?.stack ?? e).slice(0, 900)}`); }
upstream.closeAllConnections(); upstream.close();
rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`\nshutdown-drain-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
