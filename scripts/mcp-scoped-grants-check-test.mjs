#!/usr/bin/env node
// ci-suite: identity
/**
 * scripts/mcp-scoped-grants-check.mjs 的单测（#452 G4）。
 *
 * 一、合成离线库：正常、指向已删台、台建于授予之后（可疑号复用）、全局授权不受影响、运行库被拒；
 *     另钉住 #1314 评审 7473741522 指出的语义：同一 token 加入两次取最近一次、授予与建台同一秒判不了、
 *     会话授权没有审计记录时用会话建立时间缩小范围、判不了的单独退出 3（不当作通过）、按审计判的可疑项标 needs_review；
 *     以及只读（库文件前后逐字节不变）。
 * 二、真实写入路径：起一个隔离实例，经真实接口建台、直接保存授权、申请并批准、直接收回再加回（#1317 起这些都写审计）；
 *     停实例后 VACUUM INTO 出离线副本，只改副本里台的 created_at / 会话的 revoked_at 造情形。夹具里的审计行
 *     因此与服务端实际写的一致，不是手工造的。#1317 部署之前的存量（直接保存没有审计行）在副本里删掉 grants_update 行来造。
 *
 *   node scripts/mcp-scoped-grants-check-test.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { freePort } from './lib/free-port.mjs';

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
let server = null;
try {
  console.log('一、合成离线库');
  // 1. 正常：按台授权指向在的台，授予晚于建台；全局授权在旁边也不出现
  const normal = makeDb(join(TMP, 'normal.db'), {
    benches: [{ id: 3, created_at: '2026-11-01 08:00:00' }],
    sessions: [{ id: 1, name: 'ok', grants: ['workbench_check@3', 'workbench_list'] }],
    audits: [{ session_id: 1, before: [], after: ['workbench_check@3', 'workbench_list'], at: '2026-11-02 08:00:00' }],
    requests: [{ session_id: 1, tools: ['use_url@3'], created_at: '2026-11-03 08:00:00' }],
  });
  const before = readFileSync(normal);
  let r = run(['--db', normal, '--json']); let j = json(r);
  ok('正常：退出 0，三类清单都空', r.status === 0 && j?.deleted.length === 0 && j?.suspicious_reuse.length === 0 && j?.undetermined.length === 0, `status=${r.status} ${r.stderr.slice(0, 200)}`);
  ok('正常：只数按台授权（会话 1 个 + 申请 1 个），全局授权不计', j?.checked.scoped_tokens === 2 && j?.checked.sessions === 1 && j?.checked.requests === 1, JSON.stringify(j?.checked));
  ok('只读：跑完库文件逐字节不变', Buffer.compare(before, readFileSync(normal)) === 0);

  // 2. 指向已删台：会话与未结申请各一个；已撤销会话、已结申请不算
  const deleted = makeDb(join(TMP, 'deleted.db'), {
    benches: [{ id: 3, created_at: '2026-11-01 08:00:00' }],
    sessions: [{ id: 1, name: 'stale', grants: ['workbench_check@9'] }, { id: 2, name: 'gone', grants: ['workbench_check@9'], revoked_at: '2026-11-05 00:00:00' }],
    requests: [{ session_id: 1, tools: ['use_url@8'], created_at: '2026-11-03 08:00:00' }, { session_id: 1, tools: ['use_url@7'], status: 'rejected', created_at: '2026-11-03 09:00:00' }],
  });
  r = run(['--db', deleted, '--json']); j = json(r);
  ok('已删台：退出 1，会话与未结申请各列一条', r.status === 1 && j?.deleted.length === 2
    && j.deleted.some((e) => e.source === 'session' && e.token === 'workbench_check@9' && e.session_id === 1)
    && j.deleted.some((e) => e.source === 'access_request' && e.token === 'use_url@8'), JSON.stringify(j?.deleted));
  ok('已删台：已撤销会话、已结申请不检查', j?.checked.sessions === 1 && j?.checked.requests === 1, JSON.stringify(j?.checked));

  // 3. 台建于授予之后：审计判的标 needs_review，申请判的不标
  const reuse = makeDb(join(TMP, 'reuse.db'), {
    benches: [{ id: 5, created_at: '2026-11-20 08:00:00' }],
    sessions: [{ id: 1, name: 'old', grants: ['workbench_vars_get@5'] }],
    audits: [
      { session_id: 1, before: [], after: ['workbench_vars_get@5'], at: '2026-11-10 08:00:00' },
      // 之后一次无关的批准：token 前后都在，不是「加入」，不能拿它的时间当授予时间
      { session_id: 1, before: ['workbench_vars_get@5'], after: ['workbench_vars_get@5', 'workbench_list'], at: '2026-11-25 08:00:00' },
    ],
    requests: [{ session_id: 1, tools: ['use_url@5'], created_at: '2026-11-15 08:00:00' }],
  });
  r = run(['--db', reuse, '--json']); j = json(r);
  const reused = j?.suspicious_reuse ?? [];
  ok('可疑复用：退出 1，会话（按加入那一行的时间，不按之后无关的批准）与申请各一条', r.status === 1 && reused.length === 2
    && reused.some((e) => e.source === 'session' && e.granted_at === '2026-11-10 08:00:00'), JSON.stringify(reused));
  ok('可疑复用：按审计时间判的标 needs_review，按申请时间判的不标', reused.find((e) => e.source === 'session')?.needs_review === true && reused.find((e) => e.basis === 'request')?.needs_review === undefined, JSON.stringify(reused));

  // 4. 同一 token 加入两次：取最近一次（收回后再加回，最近一次晚于建台，干净）
  const twice = makeDb(join(TMP, 'twice.db'), {
    benches: [{ id: 5, created_at: '2026-11-20 08:00:00' }],
    sessions: [{ id: 1, name: 'readded', grants: ['workbench_vars_get@5'] }],
    audits: [
      { session_id: 1, before: [], after: ['workbench_vars_get@5'], at: '2026-11-05 08:00:00' },
      { session_id: 1, before: ['workbench_vars_get@5'], after: [], at: '2026-11-06 08:00:00' },
      { session_id: 1, before: [], after: ['workbench_vars_get@5'], at: '2026-11-25 08:00:00' },
      { session_id: 1, before: ['workbench_vars_get@5'], after: ['workbench_vars_get@5', 'workbench_list'], at: '2026-11-26 08:00:00' },
    ],
  });
  r = run(['--db', twice, '--json']); j = json(r);
  ok('同一 token 加入两次取最近一次：干净，退出 0', r.status === 0 && j?.suspicious_reuse.length === 0 && j?.undetermined.length === 0, `status=${r.status} ${JSON.stringify(j?.suspicious_reuse)}`);

  // 5. 授予与建台同一秒：判不了；只有判不了的项时退出 3
  const same = makeDb(join(TMP, 'same.db'), {
    benches: [{ id: 5, created_at: '2026-11-20 08:00:00' }],
    sessions: [{ id: 1, name: 'tie', grants: ['workbench_vars_get@5'] }],
    audits: [{ session_id: 1, before: [], after: ['workbench_vars_get@5'], at: '2026-11-20 08:00:00' }],
  });
  r = run(['--db', same, '--json']); j = json(r);
  ok('同一秒：列进 undetermined（same-second），不算可疑也不算干净，退出 3', r.status === 3 && j?.suspicious_reuse.length === 0 && j?.undetermined.length === 1 && j.undetermined[0].reason === 'same-second', `status=${r.status} ${JSON.stringify(j?.undetermined)}`);

  // 6. 会话授权没有审计记录：会话建于台之后可判干净；会话不晚于台则判不了，退出 3，摘要写明
  const noaudit = makeDb(join(TMP, 'noaudit.db'), {
    benches: [{ id: 5, created_at: '2026-11-20 08:00:00' }],
    sessions: [{ id: 1, name: 'newer', grants: ['workbench_check@5'], created_at: '2026-11-21 08:00:00' }, { id: 2, name: 'older', grants: ['workbench_check@5'], created_at: '2026-11-19 08:00:00' }],
  });
  r = run(['--db', noaudit, '--json']); j = json(r);
  ok('无审计：会话晚于建台的判干净，不晚于的进 undetermined（no-audit），退出 3', r.status === 3 && j?.undetermined.length === 1 && j.undetermined[0].session === 'older' && j.undetermined[0].reason === 'no-audit', `status=${r.status} ${JSON.stringify(j?.undetermined)}`);
  r = run(['--db', noaudit]);
  ok('无审计：人读摘要写明「无法判定：1」且不算通过', r.status === 3 && /无法判定：1/.test(r.stdout) && /不算通过/.test(r.stdout), r.stdout.slice(0, 300));

  // 7. 全局授权不受影响
  const global = makeDb(join(TMP, 'global.db'), { sessions: [{ id: 1, name: 'g', grants: ['workbench_list', 'app_sync', 'access_info'] }], requests: [{ session_id: 1, tools: ['use_url'], created_at: '2026-11-03 08:00:00' }] });
  r = run(['--db', global, '--json']); j = json(r);
  ok('全局授权：退出 0，按台授权计数为 0', r.status === 0 && j?.checked.scoped_tokens === 0, `status=${r.status} ${JSON.stringify(j?.checked)}`);

  // 8. 运行库被拒：DATA_DIR 下的运行库、它的硬链接别名、带非空 -wal 的库、不给 --db
  const dataDir = join(TMP, 'data'); mkdirSync(dataDir, { recursive: true });
  const live = makeDb(join(dataDir, 'workbench-market.db'), { sessions: [{ id: 1, name: 'x', grants: ['workbench_check@9'] }] });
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

  console.log('二、真实写入路径（隔离实例）');
  const PORT = await freePort(), BASE = `http://127.0.0.1:${PORT}`, DATA = join(TMP, 'live-instance');
  const AT = { 'X-Admin-Token': 'g4-check-test-admin' };
  mkdirSync(DATA, { recursive: true });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
    cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: DATA, ADMIN_TOKEN: AT['X-Admin-Token'], MCP_GATEWAY: 'on', WM_BENCH_VIEWS: 'off' },
  });
  const call = async (method, path, body, headers = AT) => {
    const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    let b = null; try { b = await res.json(); } catch { /* 非 JSON */ }
    return { status: res.status, body: b };
  };
  let ready = false;
  for (const end = Date.now() + 30_000; Date.now() < end && !ready;) { try { ready = (await fetch(BASE + '/api/health')).status < 500; } catch { await new Promise((s) => setTimeout(s, 250)); } }
  ok('隔离实例就绪', ready);
  const wb = (await call('POST', '/api/workbenches', { name: 'g4-bench', url: 'http://127.0.0.1:19811', type: 'web', description: '用途·g4 按台授权测试台' })).body?.id;
  ok('建台', Number.isInteger(wb), String(wb));
  const token = `workbench_vars_get@${wb}`;
  // 会话甲：管理员直接保存授权（PUT grants，不写审计）
  const sa = (await call('POST', '/api/mcp/sessions', { name: 'g4-direct' })).body;
  ok('会话甲直接保存按台授权', (await call('PUT', `/api/mcp/sessions/${sa.id}/grants`, { grants: [token] })).status === 200);
  // 会话乙：申请并批准（写审计），再直接收回、直接加回（都不写审计）
  const sb = (await call('POST', '/api/mcp/sessions', { name: 'g4-approved' })).body;
  const asked = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'access_request', arguments: { tools: [token], reason: 'G4 检查测试' } } }, { Authorization: `Bearer ${sb.token}` });
  const reqId = JSON.parse(asked.body?.result?.content?.[0]?.text ?? '{}')?.request?.id;
  ok('会话乙提权限申请', reqId !== undefined, JSON.stringify(asked.body).slice(0, 200));
  ok('管理员批准', (await call('POST', `/api/mcp/access-requests/${reqId}/approve`, {})).status === 200);
  ok('会话乙直接收回再直接加回', (await call('PUT', `/api/mcp/sessions/${sb.id}/grants`, { grants: [] })).status === 200 && (await call('PUT', `/api/mcp/sessions/${sb.id}/grants`, { grants: [token] })).status === 200);
  server.kill(); await new Promise((s) => server.once('exit', s)); server = null;

  // 离线副本：VACUUM INTO 读出实例库（含尚未 checkpoint 的 WAL），再只改副本
  const liveDb = new DatabaseSync(join(DATA, 'workbench-market.db'));
  const audits = liveDb.prepare('SELECT session_id, action FROM mcp_grant_audit ORDER BY id').all();
  const copyOf = (name, edit) => { const p = join(TMP, name); liveDb.exec(`VACUUM INTO '${p.replace(/'/g, "''")}'`); const d = new DatabaseSync(p); edit(d); d.close(); return p; };
  const benchAt = (at) => (d) => d.prepare('UPDATE workbenches SET created_at = ? WHERE id = ?').run(at, wb);
  // #1317 部署之前的存量：直接保存没有审计行。副本里先去掉只增触发器，再删 grants_update 行来造
  const preAudit = (d) => { d.exec('DROP TRIGGER IF EXISTS mcp_grant_audit_no_delete'); d.prepare("DELETE FROM mcp_grant_audit WHERE action = 'grants_update'").run(); };
  const byAction = (sid) => audits.filter((a) => a.session_id === sid).map((a) => a.action);
  ok('真实审计表（#1317 起）：甲直接保存一行；乙批准一行、直接收回一行、直接加回一行', JSON.stringify(byAction(sa.id)) === '["grants_update"]'
    && JSON.stringify(byAction(sb.id)) === '["access_request_approve","grants_update","grants_update"]', JSON.stringify(audits));
  const later = copyOf('real-later.db', benchAt('2099-01-01 00:00:00'));
  const earlier = copyOf('real-earlier.db', benchAt('2000-01-01 00:00:00'));
  const preLater = copyOf('pre-later.db', (d) => { benchAt('2099-01-01 00:00:00')(d); preAudit(d); });
  const preOnlyDirect = copyOf('pre-only-direct.db', (d) => {
    benchAt('2099-01-01 00:00:00')(d); preAudit(d);
    d.prepare("UPDATE mcp_sessions SET revoked_at = '2099-01-02 00:00:00' WHERE id = ?").run(sb.id);
  });
  const preEarlier = copyOf('pre-earlier.db', (d) => { benchAt('2000-01-01 00:00:00')(d); preAudit(d); });
  liveDb.close();

  // 现行行为：直接保存也有审计，两个会话都按审计时间判
  r = run(['--db', later, '--json']); j = json(r);
  const sus = (name) => (j?.suspicious_reuse ?? []).find((e) => e.session === name);
  ok('现行：台建于两个会话之后，甲、乙都按审计判可疑复用，没有判不了的，退出 1', r.status === 1
    && sus('g4-direct')?.basis === 'audit' && sus('g4-approved')?.basis === 'audit' && j?.undetermined.length === 0, `status=${r.status} ${JSON.stringify({ s: j?.suspicious_reuse, u: j?.undetermined })}`);
  r = run(['--db', earlier, '--json']); j = json(r);
  ok('现行：台建于两个会话之前，两条都干净，退出 0', r.status === 0 && j?.suspicious_reuse.length === 0 && j?.undetermined.length === 0 && j?.checked.scoped_tokens === 2, `status=${r.status} ${JSON.stringify(j)}`);

  // #1317 之前的存量：直接保存没有记录
  r = run(['--db', preLater, '--json']); j = json(r);
  ok('#1317 之前：乙按批准时间判可疑复用（needs_review），甲没有审计判不了，退出 1', r.status === 1
    && j?.suspicious_reuse.length === 1 && j.suspicious_reuse[0].session === 'g4-approved' && j.suspicious_reuse[0].needs_review === true
    && j?.undetermined.length === 1 && j.undetermined[0].session === 'g4-direct' && j.undetermined[0].reason === 'no-audit', `status=${r.status} ${JSON.stringify({ s: j?.suspicious_reuse, u: j?.undetermined })}`);
  r = run(['--db', preOnlyDirect, '--json']); j = json(r);
  ok('#1317 之前：只剩直接授权的甲，不以「通过」收场，退出 3', r.status === 3 && j?.suspicious_reuse.length === 0 && j?.undetermined.length === 1, `status=${r.status} ${JSON.stringify(j?.undetermined)}`);
  r = run(['--db', preEarlier, '--json']); j = json(r);
  ok('#1317 之前：台建于两个会话之前，两条都干净（甲靠会话建立时间缩小范围），退出 0', r.status === 0 && j?.suspicious_reuse.length === 0 && j?.undetermined.length === 0, `status=${r.status} ${JSON.stringify(j)}`);
} finally {
  if (server) server.kill();
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\nmcp-scoped-grants-check-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
