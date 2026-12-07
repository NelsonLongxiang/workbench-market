#!/usr/bin/env node
// ci-suite: identity
/**
 * scripts/mcp-scoped-grants-check.mjs 的单测（#452 G4）：合成离线库，五种情形——
 * 正常、指向已删台、台建于授予之后（可疑号复用）、全局授权不受影响、运行库被拒；另核只读（库文件前后字节不变）。
 *
 *   node scripts/mcp-scoped-grants-check-test.mjs
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts/mcp-scoped-grants-check.mjs');
const TMP = join(ROOT, 'tmp', `mcp-scoped-grants-check-test-${process.pid}`);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond === true) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? `（${detail}）` : ''}`); } };

/** 建一个只含本检查读到的表的合成库。 */
function makeDb(file, { benches = [], sessions = [], audits = [], requests = [] }) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE workbenches (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE mcp_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, grants TEXT NOT NULL DEFAULT '[]', revoked_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    CREATE TABLE mcp_grant_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, grants_before TEXT NOT NULL DEFAULT '[]', grants_after TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL);
    CREATE TABLE mcp_access_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, tools TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);`);
  for (const b of benches) db.prepare('INSERT INTO workbenches (id, name, created_at) VALUES (?, ?, ?)').run(b.id, `台${b.id}`, b.created_at);
  for (const s of sessions) db.prepare('INSERT INTO mcp_sessions (id, name, grants, revoked_at, created_at) VALUES (?, ?, ?, ?, ?)').run(s.id, s.name, JSON.stringify(s.grants), s.revoked_at ?? '', s.created_at ?? '2026-11-01 00:00:00');
  for (const a of audits) db.prepare('INSERT INTO mcp_grant_audit (session_id, grants_before, grants_after, at) VALUES (?, ?, ?, ?)').run(a.session_id, JSON.stringify(a.before), JSON.stringify(a.after), a.at);
  for (const r of requests) db.prepare('INSERT INTO mcp_access_requests (session_id, tools, status, created_at) VALUES (?, ?, ?, ?)').run(r.session_id, JSON.stringify(r.tools), r.status ?? 'pending', r.created_at);
  db.close();
  return file;
}
const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
const json = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };

mkdirSync(TMP, { recursive: true });
try {
  // 1. 正常：按台授权指向在的台，授予晚于建台；全局授权在旁边也不出现
  const normal = makeDb(join(TMP, 'normal.db'), {
    benches: [{ id: 3, created_at: '2026-11-01 08:00:00' }],
    sessions: [{ id: 1, name: 'ok', grants: ['workbench_check@3', 'workbench_list'] }],
    audits: [{ session_id: 1, before: [], after: ['workbench_check@3', 'workbench_list'], at: '2026-11-02 08:00:00' }],
    requests: [{ session_id: 1, tools: ['use_url@3'], created_at: '2026-11-03 08:00:00' }],
  });
  const before = readFileSync(normal);
  let r = run(['--db', normal, '--json']); let j = json(r);
  ok('正常：退出 0，两类清单都空', r.status === 0 && j?.deleted.length === 0 && j?.suspicious_reuse.length === 0, `status=${r.status} ${r.stderr.slice(0, 200)}`);
  ok('正常：只数按台授权（会话 1 个 + 申请 1 个），全局授权不计', j?.checked.scoped_tokens === 2 && j?.checked.sessions === 1 && j?.checked.requests === 1, JSON.stringify(j?.checked));
  ok('只读：跑完库文件逐字节不变', Buffer.compare(before, readFileSync(normal)) === 0);

  // 2. 指向已删台：会话与未结申请各一个；已撤销会话、已结申请不算
  const deleted = makeDb(join(TMP, 'deleted.db'), {
    benches: [{ id: 3, created_at: '2026-11-01 08:00:00' }],
    sessions: [{ id: 1, name: 'stale', grants: ['workbench_check@9'] }, { id: 2, name: 'gone', grants: ['workbench_check@9'], revoked_at: '2026-11-05 00:00:00' }],
    audits: [{ session_id: 1, before: [], after: ['workbench_check@9'], at: '2026-11-02 08:00:00' }],
    requests: [{ session_id: 1, tools: ['use_url@8'], created_at: '2026-11-03 08:00:00' }, { session_id: 1, tools: ['use_url@7'], status: 'rejected', created_at: '2026-11-03 09:00:00' }],
  });
  r = run(['--db', deleted, '--json']); j = json(r);
  ok('已删台：退出 1，会话与未结申请各列一条', r.status === 1 && j?.deleted.length === 2
    && j.deleted.some((e) => e.source === 'session' && e.token === 'workbench_check@9' && e.session_id === 1)
    && j.deleted.some((e) => e.source === 'access_request' && e.token === 'use_url@8'), JSON.stringify(j?.deleted));
  ok('已删台：已撤销会话、已结申请不检查', j?.checked.sessions === 1 && j?.checked.requests === 1, JSON.stringify(j?.checked));

  // 3. 台建于授予之后：同一个号，授予在先、建台在后（恢复库或序号重置后号被复用的信号）
  const reuse = makeDb(join(TMP, 'reuse.db'), {
    benches: [{ id: 5, created_at: '2026-11-20 08:00:00' }],
    sessions: [{ id: 1, name: 'old', grants: ['workbench_vars_get@5'] }, { id: 2, name: 'noaudit', grants: ['workbench_check@5'] }],
    audits: [
      { session_id: 1, before: [], after: ['workbench_vars_get@5'], at: '2026-11-10 08:00:00' },
      { session_id: 1, before: ['workbench_vars_get@5'], after: ['workbench_vars_get@5', 'workbench_list'], at: '2026-11-25 08:00:00' },
    ],
    requests: [{ session_id: 2, tools: ['use_url@5'], created_at: '2026-11-15 08:00:00' }],
  });
  r = run(['--db', reuse, '--json']); j = json(r);
  const reused = j?.suspicious_reuse ?? [];
  ok('可疑复用：退出 1，会话（按加入那一行的时间，不按之后无关的改动）与申请各一条', r.status === 1 && reused.length === 2
    && reused.some((e) => e.source === 'session' && e.granted_at === '2026-11-10 08:00:00' && e.workbench_created_at === '2026-11-20 08:00:00')
    && reused.some((e) => e.source === 'access_request' && e.token === 'use_url@5'), JSON.stringify(reused));
  ok('审计里找不到加入记录的会话授权：只进 unknown_grant_time，不算命中', j?.unknown_grant_time.length === 1 && j.unknown_grant_time[0].session === 'noaudit'
    && !reused.some((e) => e.session === 'noaudit'), JSON.stringify(j?.unknown_grant_time));

  // 4. 全局授权不受影响：只有全局授权时，即使没有任何台也退出 0、不计数
  const global = makeDb(join(TMP, 'global.db'), { sessions: [{ id: 1, name: 'g', grants: ['workbench_list', 'app_sync', 'access_info'] }], requests: [{ session_id: 1, tools: ['use_url'], created_at: '2026-11-03 08:00:00' }] });
  r = run(['--db', global, '--json']); j = json(r);
  ok('全局授权：退出 0，按台授权计数为 0', r.status === 0 && j?.checked.scoped_tokens === 0 && j?.deleted.length === 0, `status=${r.status} ${JSON.stringify(j?.checked)}`);

  // 5. 运行库被拒：--db 是 DATA_DIR 下的运行库（含硬链接别名），以及带非空 -wal 的库，都拒绝且不读
  const dataDir = join(TMP, 'data'); mkdirSync(dataDir, { recursive: true });
  const live = makeDb(join(dataDir, 'workbench-market.db'), { benches: [], sessions: [{ id: 1, name: 'x', grants: ['workbench_check@9'] }] });
  r = run(['--db', live, '--json'], { DATA_DIR: dataDir });
  ok('运行库被拒：退出 2、点明运行库、没有输出清单', r.status === 2 && /运行库/.test(r.stderr) && json(r) === null, `status=${r.status} ${r.stderr.slice(0, 160)}`);
  const alias = join(TMP, 'alias.db');
  spawnSync('ln', [live, alias]);
  r = run(['--db', alias, '--json'], { DATA_DIR: dataDir });
  ok('运行库的硬链接别名同样被拒', r.status === 2 && /同一文件身份|运行库/.test(r.stderr), `status=${r.status}`);
  const walDb = join(TMP, 'wal.db'); copyFileSync(normal, walDb); copyFileSync(normal, walDb + '-wal');
  r = run(['--db', walDb, '--json']);
  ok('带非空 -wal 的库被拒', r.status === 2 && /-wal/.test(r.stderr), `status=${r.status}`);
  r = run(['--json']);
  ok('不给 --db：退出 2', r.status === 2 && /--db/.test(r.stderr));
  r = run(['--db', normal]);
  ok('人读摘要：写出检查数量与两类计数', r.status === 0 && /检查了 1 个未撤销会话/.test(r.stdout) && /指向已删台：0/.test(r.stdout), r.stdout.slice(0, 200));
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\nmcp-scoped-grants-check-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
