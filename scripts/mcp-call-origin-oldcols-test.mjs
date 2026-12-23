#!/usr/bin/env node
/**
 * #1462：旧库（mcp_calls 还没有 client_addr / client_info / transport_id 三列）升级后能打开、补齐、旧行不丢。
 * 没人用的旧索引 idx_mcp_calls_session 升级时撤掉，旧行一条不少。
 * 独立实例；只在本机回环；合成数据。
 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = 'tmp/e2e-mcp-oldcols-' + Date.now().toString(36);
const ADMIN = 'oldcols-synthetic-admin';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);
const OLD_ROWS = 300;

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });

// 先造一个「旧库」：只有老列、带着旧索引，且已有历史调用
const DB = join(DATA, 'workbench-market.db');
{
  const db = new DatabaseSync(DB);
  db.exec(`
    CREATE TABLE mcp_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL DEFAULT (datetime('now')),
      session_name TEXT NOT NULL,
      method TEXT NOT NULL,
      tool TEXT NOT NULL DEFAULT '',
      ok INTEGER NOT NULL DEFAULT 1,
      error TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      args_sha256 TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX idx_mcp_calls_session ON mcp_calls (session_name, at);
  `);
  const old = db.prepare("INSERT INTO mcp_calls (session_name, method, tool) VALUES ('legacy-session', 'tools/call', 'workbench_list')");
  for (let i = 0; i < OLD_ROWS; i++) old.run();
  db.close();
}

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
  env: { PATH: process.env.PATH, HOME: join(DATA, 'home'), NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: DATA, ADMIN_TOKEN: ADMIN, MCP_GATEWAY: 'on' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });
const end = Date.now() + 60000;
let up = false;
while (!up && Date.now() < end && child.exitCode === null) {
  try { up = (await fetch(BASE + '/api/health')).status === 200; } catch { /* 还没起来 */ }
  if (!up) await new Promise((x) => setTimeout(x, 150));
}
try {
  ok('旧库能打开（补列不报错）', up, log.slice(-400));
  if (up) {
    const rows = await (await fetch(BASE + '/api/mcp/calls', { headers: { 'x-admin-token': ADMIN } })).json();
    ok('历史行还在', Array.isArray(rows) && rows.some((r) => r.session_name === 'legacy-session'), J(rows).slice(0, 150));
    const legacy = rows.find((r) => r.session_name === 'legacy-session');
    ok('历史行补上的三列是空串（旧行不补）',
      legacy && legacy.client_addr === '' && legacy.client_info === '' && legacy.transport_id === '',
      J(legacy && { a: legacy.client_addr, i: legacy.client_info, t: legacy.transport_id }));
    const db2 = new DatabaseSync(DB);
    const cols = db2.prepare("PRAGMA table_info('mcp_calls')").all().map((c) => c.name);
    const idx = db2.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'mcp_calls'").all().map((r) => r.name);
    const kept = db2.prepare("SELECT count(*) AS n FROM mcp_calls WHERE session_name = 'legacy-session'").get().n;
    const sound = db2.prepare('PRAGMA integrity_check').get().integrity_check;
    db2.close();
    ok(`旧索引撤掉了，只剩「没办成的」那一个，${OLD_ROWS} 行历史调用一条不少，库是好的`, idx.join() === 'idx_mcp_calls_failed' && kept === OLD_ROWS && sound === 'ok', J({ idx, kept, sound }));
    ok('三列都在表里', ['client_addr', 'client_info', 'transport_id'].every((c) => cols.includes(c)), J(cols));
  }
} catch (e) { console.error(String(e?.stack ?? e)); fail += 1; }
finally {
  child.kill();
  await new Promise((x) => setTimeout(x, 300));
  rmSync(DATA, { recursive: true, force: true });
}
console.log(`mcp-call-origin-oldcols-test: ${pass} 过 / ${fail} 败`);
process.exitCode = fail ? 1 : 0;
