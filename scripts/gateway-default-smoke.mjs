#!/usr/bin/env node
/** #284 网关缺省开冒烟：未设 / 空串 / on 均要求会话令牌（匿名 initialize·tools/list·tools/call 全 401）；
 *  只有显式 off 才匿名可调且启动 stderr 告警，这时别的站的网页也不能带着参数经 REST 调工具；无法识别的值拒绝启动（不按关处理）。独立实例、合成数据目录、随机端口。 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

async function start(mode, tag) {
  const PORT = await freePort();
  const DATA = `tmp/e2e-gwdef-${tag}`;
  rmSync(DATA, { recursive: true, force: true });
  mkdirSync(DATA, { recursive: true });
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: `../${DATA}`, ADMIN_TOKEN: 'gwdef-admin-tok' };
  delete env.MCP_GATEWAY;
  if (mode !== undefined) env.MCP_GATEWAY = mode;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: 'server', env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', (c) => (err += c));
  const exited = new Promise((r) => child.once('exit', (code) => r(code)));
  return { base: `http://127.0.0.1:${PORT}`, child, exited, stderr: () => err, DATA };
}
async function ready(inst, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (inst.child.exitCode !== null) return false;
    try { const r = await fetch(inst.base + '/api/health'); if (r.status < 500) return true; } catch { /* 未起 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
async function stop(inst) {
  if (inst.child.exitCode === null && inst.child.signalCode === null) { inst.child.kill(); await inst.exited; }
  rmSync(inst.DATA, { recursive: true, force: true });
}
const rpc = (base, method, params) => fetch(base + '/mcp', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});

for (const [label, mode] of [['未设', undefined], ['空串', ''], ['on', 'on']]) {
  const inst = await start(mode, label === '未设' ? 'unset' : label === '空串' ? 'empty' : 'on');
  try {
    ok(`${label}：实例就绪`, await ready(inst), inst.stderr().slice(-300));
    for (const [m, p] of [['initialize', { protocolVersion: '2025-06-18' }], ['tools/list', {}], ['tools/call', { name: 'gwdef-nonexistent-probe', arguments: {} }]]) {
      const r = await rpc(inst.base, m, p);
      ok(`${label}：匿名 ${m} → 401`, r.status === 401 && /Bearer/.test(r.headers.get('www-authenticate') ?? ''), `status=${r.status}`);
    }
    ok(`${label}：无 off 告警`, !/MCP_GATEWAY=off/.test(inst.stderr()));
  } finally { await stop(inst); }
}

{
  const inst = await start('off', 'off');
  try {
    ok('off：实例就绪', await ready(inst), inst.stderr().slice(-300));
    const r = await rpc(inst.base, 'tools/list', {});
    const j = await r.json().catch(() => null);
    ok('off：匿名 tools/list → 200（显式关闭的开发形态）', r.status === 200 && Array.isArray(j?.result?.tools), `status=${r.status}`);
    ok('off：启动 stderr 告警', /\[#284\] 警告：MCP_GATEWAY=off/.test(inst.stderr()));
    // 关着时经 REST 调工具不要令牌：别的站的网页不能借访问者的浏览器带着参数调；脚本不受影响
    const register = (name, headers, path = '/api/mcp-rest/tools/workbench_register') => fetch(inst.base + path, { method: 'POST', headers, body: name === null ? undefined : Buffer.from(JSON.stringify({ name, url: 'http://127.0.0.1:9/', description: '合成：跨站对抗' })) });
    const built = async (name) => (await (await fetch(inst.base + '/api/workbenches')).text()).includes(name);
    const page = { Origin: 'https://evil.example' };
    let n = 0;
    for (const [what, headers, path] of [
      ['写成纯文本', { ...page, 'Content-Type': 'text/plain' }], ['写成表单', { ...page, 'Content-Type': 'application/x-www-form-urlencoded' }], ['写成多段表单', { ...page, 'Content-Type': 'multipart/form-data; boundary=x' }],
      ['不写类型', page], ['沙箱里的网页（Origin 是 null）', { Origin: 'null', 'Content-Type': 'text/plain' }], ['只带 Sec-Fetch-Site', { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'text/plain' }],
      ['地址换大小写、末尾加斜杠', { ...page, 'Content-Type': 'text/plain' }, '/API/MCP-Rest/tools/workbench_register/'],
    ]) {
      const name = `syn-foreign-${++n}`, x = await register(name, headers, path); // 地址本身登记得上（下面脚本那条建成了），没建成只会是因为拒了
      ok(`off：别的站的网页带参数调工具，${what} → 415，什么都没建`, x.status === 415 && !(await built(name)), `status=${x.status} ${(await x.text()).slice(0, 160)}`);
    }
    const empty = await register(null, page, '/api/mcp-rest/tools/access_info');
    ok('off：别的站的网页不带参数调工具 → 一样 415', empty.status === 415, `status=${empty.status}`);
    const asked = await fetch(inst.base + '/api/mcp-rest/tools/workbench_register', { method: 'OPTIONS', headers: { ...page, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    ok('off：写成 JSON 的浏览器会先来问，本站不答应（没有 Access-Control-Allow-Origin）', !asked.headers.has('access-control-allow-origin'), [...asked.headers].join(' '));
    const x = await register('syn-script', { 'Content-Type': 'text/plain' });
    ok('off：脚本写成纯文本，参数照样认，建成了', x.status === 200 && (await built('syn-script')), `status=${x.status} ${(await x.text()).slice(0, 160)}`);
  } finally { await stop(inst); }
}

for (const bad of ['OFF', 'false', '0', 'yes']) {
  const inst = await start(bad, 'bad-' + bad);
  try {
    const code = await Promise.race([inst.exited, new Promise((r) => setTimeout(() => r('timeout'), 15000))]);
    ok(`无法识别值 ${JSON.stringify(bad)}：拒绝启动（非 0 退出）`, typeof code === 'number' && code !== 0, `exit=${code}`);
    ok(`无法识别值 ${JSON.stringify(bad)}：stderr 点名拒绝`, /\[#284\] 拒绝启动/.test(inst.stderr()));
  } finally { await stop(inst); }
}

console.log(`gateway-default-smoke: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
