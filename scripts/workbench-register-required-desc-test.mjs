#!/usr/bin/env node
// #1287 服务端必填用途（只新建生效）：REST 与 MCP 建台缺 description → 400 且写明缺的字段；编辑（PUT）不拦；存量零迁移。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join } from 'node:path';

const freePort = () => new Promise((ok) => { const srv = createServer().listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => ok(p)); }); });

async function startServer() {
  const port = await freePort();
  const data = mkdtempSync(join(tmpdir(), 'wm-1287-'));
  const env = { ...process.env, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, MCP_GATEWAY: 'off', NODE_ENV: 'test', ADMIN_TOKEN: 'wm-1287-test' };
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const s = { child, port, data, base: `http://127.0.0.1:${port}`, err: '' };
  child.stderr.on('data', (c) => (s.err += c));
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw new Error('server exited: ' + s.err.slice(-400));
    try { if ((await fetch(s.base + '/api/health')).ok) return s; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server not ready');
}
async function stop(s) { rmSync(s.data, { recursive: true, force: true }); if (s.child.exitCode === null) { const e = once(s.child, 'exit'); s.child.kill(); await e; } }
const call = async (s, method, path, body, headers = {}) => {
  const r = await fetch(s.base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined || method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};

let passed = 0, failed = 0;
const ok = (cond, name, extra = '') => { if (cond) { passed++; console.log('  ✓ ' + name); } else { failed++; console.log('  ✗ ' + name + (extra ? ' :: ' + String(extra).slice(0, 300) : '')); } };

const s = await startServer();
try {
  const ADM = { 'x-admin-token': 'wm-1287-test' };
  // ① REST 新建缺 description → 400 且写明字段
  const r1 = await call(s, 'POST', '/api/workbenches', { name: 'no-desc', url: 'http://127.0.0.1:9/' }, ADM);
  ok(r1.status === 400 && /description/.test(String(r1.body?.error ?? '')), 'REST 新建缺 description → 400 且写明字段', JSON.stringify(r1.body));
  // ② 空白 description 同样拦
  const r1b = await call(s, 'POST', '/api/workbenches', { name: 'blank-desc', url: 'http://127.0.0.1:9/', description: '   ' }, ADM);
  ok(r1b.status === 400 && /description/.test(String(r1b.body?.error ?? '')), 'REST 空白 description → 400', JSON.stringify(r1b.body));
  // ③ MCP workbench_register 缺 description → 错误同文（MCP 错误文本带回 400 消息）
  const mcpRes = await call(s, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'workbench_register', arguments: { name: 'mcp-no-desc', url: 'http://127.0.0.1:9/' } } }, ADM);
  const mcpText = JSON.stringify(mcpRes.body ?? '');
  ok(mcpText.includes('description') && mcpText.includes('缺失'), 'MCP workbench_register 缺 description → 错误写明字段', mcpText.slice(0, 200));
  // ④ 带 description → 201 建成
  const r2 = await call(s, 'POST', '/api/workbenches', { name: 'with-desc', url: 'http://127.0.0.1:9/', description: '用途·1287 必填测试台' }, ADM);
  ok(r2.status === 201 && r2.body?.id > 0, 'REST 带 description → 201 建成', JSON.stringify(r2.body).slice(0, 120));
  // ⑤ 编辑（PUT）不带 description 不拦——存量零迁移
  const r3 = await call(s, 'PUT', `/api/workbenches/${r2.body.id}`, { name: 'with-desc-renamed' }, ADM);
  ok(r3.status === 200 && r3.body?.name === 'with-desc-renamed', 'PUT 改名不带 description 不拦（存量不受影响）', JSON.stringify(r3.body).slice(0, 120));
  // ⑥ 存量台（本次建的）描述仍可读、未被动过
  const r4 = await call(s, 'GET', `/api/workbenches/${r2.body.id}`, ADM);
  ok(r4.body?.description === '用途·1287 必填测试台', '存量描述保持原值', r4.body?.description);
} finally { await stop(s); }
console.log(`workbench-register-required-desc: ${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);

