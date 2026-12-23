#!/usr/bin/env node
/** 台打不开时，人在框里看到什么：说得清为什么、下一步做什么；程序来取数的照旧拿 JSON。
 *  合成上游按路径演几种坏法（没人听、连上就断、回到一半断、回的不是 HTTP、跳到登记地址之外），全新 DATA_DIR、随机回环端口，不碰真实的台。判据：
 *   P1 没人听：页面 504，写明多半没在运行、台的编号，带「再试一次」；代理库自带的英文报错一个字不出
 *   P2 登记的地址（带令牌）、端口都不出现在页面和 JSON 里
 *   P3 程序（Accept 不要页面，或 Sec-Fetch-Dest 是 empty）拿 JSON：workbench_unreachable 加错误码
 *   P4 页面能放进市场的框里（不带 X-Frame-Options、不限 frame-ancestors），除内联样式外什么都不放行
 *   P5 连上就断 504、回的不是 HTTP 502，各有说法；本机造不出来的几种按错误码核
 *   P6 回到一半断：客户端看到的是断开，不是一页「看着完整」的内容；市场进程不受影响
 *   P7 台删了：404，按钮去市场并跳出框；上游跳到登记地址之外：502 说明怎么改
 *   P8 WebSocket 连不上：断开，进程还在 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, createServer as createTcp } from 'node:net';
import { join, resolve } from 'node:path';
import { unreachable } from '../server/src/portal-failure.ts';

const TMP = resolve('tmp/portal-open-failed-test-' + Date.now().toString(36));
mkdirSync(join(TMP, 'data'), { recursive: true });
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const listen = (s) => new Promise((done) => s.listen(0, '127.0.0.1', () => done(s.address().port)));

const upstream = createServer((rq, rs) => {
  rq.resume();
  if (rq.url.startsWith('/reset')) return rq.socket.destroy();
  if (rq.url.startsWith('/half-text')) { rs.writeHead(200, { 'content-type': 'text/plain', 'content-length': '1000' }); rs.write('前半截'); return setTimeout(() => rq.socket.destroy(), 80); }
  if (rq.url.startsWith('/half-html')) { rs.writeHead(200, { 'content-type': 'text/html', 'content-length': '1000' }); rs.write('<p>前半截'); return setTimeout(() => rq.socket.destroy(), 80); }
  if (rq.url === '/web/') { rs.writeHead(303, { location: '/zh_CN/web/', 'x-frame-options': 'DENY' }); return rs.end(); }
  rs.writeHead(200, { 'content-type': 'text/plain' }); rs.end('好的');
});
const garbage = createTcp((s) => { s.on('error', () => {}); s.once('data', () => s.end('这不是 HTTP\r\n\r\n')); });
const upPort = await listen(upstream), badPort = await listen(garbage), deadPort = await freePort(), PORT = await freePort();
const env = { ...process.env, MCP_GATEWAY: 'off', NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), ADMIN_TOKEN: 'open-failed' };
for (const k of ['WM_ODOO_URL', 'WM_EXTENSIONS_DIR', 'WM_ODOO_ORIGINS']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));

/** broken：应答没收完整就断了 */
const http = (method, path, { headers = {}, body } = {}) => new Promise((done) => {
  const rq = request({ host: '127.0.0.1', port: PORT, method, path, headers: { ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}), ...headers } }, (rs) => {
    let s = ''; const end = (broken) => { let json = null; try { json = JSON.parse(s); } catch { /* 不是 JSON */ } done({ status: rs.statusCode, headers: rs.headers, text: s, json, broken }); };
    rs.setEncoding('utf8'); rs.on('data', (c) => (s += c)); rs.on('end', () => end(!rs.complete)); rs.on('error', () => end(true));
  });
  rq.on('error', (e) => done({ status: 0, headers: {}, text: String(e), json: null, broken: true }));
  rq.end(body);
});
const PAGE = { accept: 'text/html,application/xhtml+xml', 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' };
const LAN = { accept: 'text/html,application/xhtml+xml' }; // 内网 http：浏览器不带 Sec-Fetch-*
const add = async (name, url) => (await http('POST', '/api/workbenches', { headers: { 'content-type': 'application/json', 'x-admin-token': 'open-failed' }, body: JSON.stringify({ name, url, type: 'web', description: `用途·${name}`, access: 'all' }) })).json?.id;
const alive = async () => (await http('GET', '/api/health')).status === 200 && server.exitCode === null;
const plain = (r) => !/Error occurred|ECONN|EAI_|ENOTFOUND|HPE_/.test(r.text);

try {
  const end = Date.now() + 40_000;
  while (Date.now() < end && (await http('GET', '/api/health')).status !== 200) await new Promise((x) => setTimeout(x, 200));
  const [dead, up, bad, based] = await Promise.all([add('没在运行', `http://127.0.0.1:${deadPort}/?token=synthetic-secret`), add('会断', `http://127.0.0.1:${upPort}`), add('不是网页', `http://127.0.0.1:${badPort}`), add('带路径', `http://127.0.0.1:${upPort}/web`)]);
  ok('准备：四张卡片都登记上', [dead, up, bad, based].every(Number.isInteger), [dead, up, bad, based]);

  const [framed, lan] = await Promise.all([http('GET', `/go/${dead}/`, { headers: PAGE }), http('GET', `/go/${dead}/`, { headers: LAN })]);
  for (const [who, r] of [['框里（带 Sec-Fetch-Dest: iframe）', framed], ['内网 http（只带 Accept）', lan]])
    ok(`P1 没人听，${who}：504 的一页，写明多半没在运行、台的编号、再试一次`, r.status === 504 && /text\/html/.test(r.headers['content-type'] ?? '') && r.text.includes('打不开这个台') && r.text.includes('多半是台没在运行') && r.text.includes(`台的编号是 ${dead}`) && r.text.includes(`href="/go/${dead}/"`) && r.text.includes('再试一次') && plain(r), `${r.status} ${r.text.slice(-400)}`);
  const [api, empty, post] = await Promise.all([http('GET', `/go/${dead}/api/x`, { headers: { accept: 'application/json' } }), http('GET', `/go/${dead}/api/x`, { headers: { accept: 'text/html', 'sec-fetch-dest': 'empty' } }), http('POST', `/go/${dead}/submit`, { headers: { ...PAGE, 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1' })]);
  ok('P2 登记的地址、端口和令牌不出现在页面和 JSON 里', [framed, api].every((r) => !r.text.includes('synthetic-secret') && !r.text.includes(String(deadPort))), framed.text.slice(-300));
  ok('P3 程序来取数：504 JSON，错误名和原因码', api.status === 504 && api.json?.error === 'workbench_unreachable' && api.json?.reason === 'ECONNREFUSED' && /没在运行/.test(api.json?.message ?? ''), api);
  ok('P3 页面里的脚本来取数（Sec-Fetch-Dest: empty）：也是 JSON', empty.json?.error === 'workbench_unreachable', empty.text.slice(0, 200));
  ok('P3 框里交表单（POST）碰上连不上：给页面，不给 JSON', post.status === 504 && post.text.includes('打不开这个台'), `${post.status} ${post.text.slice(0, 200)}`);
  ok('P4 能放进市场的框里，除内联样式外什么都不放行，不缓存', framed.headers['x-frame-options'] === undefined && !/frame-ancestors/.test(framed.headers['content-security-policy'] ?? '') && /default-src 'none'/.test(framed.headers['content-security-policy'] ?? '') && framed.headers['cache-control'] === 'no-store', framed.headers);

  const [reset, junk] = await Promise.all([http('GET', `/go/${up}/reset`, { headers: PAGE }), http('GET', `/go/${bad}/`, { headers: PAGE })]);
  ok('P5 连上就断：504，说连上又断开了', reset.status === 504 && reset.text.includes('连上又断开了') && plain(reset), `${reset.status} ${reset.text.slice(-300)}`);
  ok('P5 回的不是 HTTP：502，只说连不上，不带报错原文', junk.status === 502 && junk.text.includes('市场连不上它登记的地址。') && plain(junk), `${junk.status} ${junk.text.slice(-300)}`);
  // 本机造不出来的几种（登记时就要求地址能解析，机器连不上要等系统超时）：直接核按错误码给的状态码和说法
  const by = Object.fromEntries(['ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EOUTBOUNDOFF', 'toString', ''].map((c) => [c, unreachable(c)]));
  ok('P5 地址找不到、机器连不上、等不到应答：都是 504 并各有说法；认不出的（含对象自带的名字）500、不编原因', ['ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'].every((c) => by[c].status === 504 && by[c].why) && by.EOUTBOUNDOFF.why.includes('预发') && by.toString.why === null && by[''].why === null && by[''].status === 500, by);

  const [halfText, halfHtml] = await Promise.all([http('GET', `/go/${up}/half-text`, { headers: PAGE }), http('GET', `/go/${up}/half-html`, { headers: PAGE })]);
  ok('P6 纯文本回到一半断：客户端看到断开，内容里没有接上别的话', halfText.broken && !/打不开|Error occurred/.test(halfText.text), halfText);
  ok('P6 网页回到一半断：客户端看到断开，不是一页看着完整的内容', halfHtml.broken && !/打不开|Error occurred/.test(halfHtml.text), halfHtml);
  ok('P6 市场还在、没有内部报错，别的页照常', await alive() && !/ERR_HTTP_HEADERS_SENT|uncaught/i.test(serverErr) && (await http('GET', `/go/${up}/fine`)).text === '好的', serverErr.slice(-600));

  const [missing, missingApi, outside] = await Promise.all([http('GET', '/go/999999/', { headers: PAGE }), http('GET', '/go/999999/'), http('GET', `/go/${based}/`, { headers: PAGE })]);
  ok('P7 台删了：404 的一页，按钮去市场、跳出框；程序照旧拿 JSON', missing.status === 404 && missing.text.includes('没有这个台') && missing.text.includes('href="/market" target="_top"') && missingApi.status === 404 && missingApi.json?.error === '工作台不存在: 999999', `${missing.text.slice(-300)} ${missingApi.text}`);
  ok('P7 上游跳到登记地址之外：502 的一页，说明让管理员怎么改，框里显示得出来', outside.status === 502 && /text\/html/.test(outside.headers['content-type'] ?? '') && outside.text.includes('只到端口、不带路径') && outside.text.includes(`台的编号是 ${based}`) && outside.headers['x-frame-options'] === undefined && !outside.broken, `${outside.status} ${JSON.stringify(outside.headers)} ${outside.text.slice(-300)}`);

  const ws = await new Promise((done) => {
    const s = connect(PORT, '127.0.0.1', () => s.write(`GET /go/${dead}/ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from('synthetic-key-16').toString('base64')}\r\nOrigin: http://127.0.0.1:${PORT}\r\n\r\n`));
    let got = ''; const t = setTimeout(() => { s.destroy(); done('超时没断开'); }, 8000);
    s.on('data', (c) => (got += c)); s.on('error', () => {}); s.on('close', () => { clearTimeout(t); done(got); });
  });
  ok('P8 WebSocket 连不上：断开，没有握手成功，进程还在', !ws.includes('101') && ws !== '超时没断开' && await alive(), ws.slice(0, 200));
} catch (e) { ok('过程没有出错', false, String(e?.stack ?? e)); }
finally {
  server.kill('SIGKILL'); upstream.closeAllConnections(); upstream.close(); garbage.close();
  if (!fail) rmSync(TMP, { recursive: true, force: true }); else console.log(serverErr.slice(-1500));
}
console.log(`portal-open-failed-test: ${pass} 过 / ${fail} 不过`);
process.exit(fail ? 1 : 0);
