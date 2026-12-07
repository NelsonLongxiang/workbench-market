#!/usr/bin/env node
/**
 * #452 G4 只读检查：按台授权（`工具@台号`）还指不指向现在这张台。
 *
 * 逐个看未撤销会话的 grants 和未结（pending）权限申请的 tools 里的 `工具@台号`（用 parseGrant 解析，与运行时判定同一口径），出两类清单：
 *   · deleted：台号在 workbenches 里已经没有了（台删除后，陈旧授权要到下次保存才被剔除，#452 G2）；
 *   · suspicious_reuse：授予时间早于这张台的 created_at——授予时这个号还不是这张台，可能是恢复库或 sqlite_sequence 重置后号被复用（#452 G1）。
 *     会话授权的授予时间取 mcp_grant_audit 里最近一次把这个 token 加进去的那一行；权限申请取申请的 created_at。
 *     会话授权找不到加入记录的，列进 unknown_grant_time（只提示，不算命中）。
 * 有 deleted 或 suspicious_reuse 命中时退出 1，没有退出 0，用法错误退出 2。
 *
 * 安全边界（与 scripts/owner-member-closure.mjs 同口径）：参数校验完成前不打开任何库；必须 --db 指定离线副本，
 * 按规范化路径与文件身份（dev/ino）拒绝已知运行库位置，拒绝带非空 -wal/-shm/-journal 的库；只读打开，不写库、不改授权与判定。
 *
 *   node scripts/mcp-scoped-grants-check.mjs --db <副本.db> [--json]
 */
import { realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseGrant } from '../server/src/mcp-scope.ts';

const ROOT = resolve(import.meta.dirname, '..');
const DB_SIDECARS = ['-wal', '-shm', '-journal'];

function usage() {
  console.error('用法：node scripts/mcp-scoped-grants-check.mjs --db <副本.db> [--json]');
  process.exit(2);
}

function parseArgs(argv) {
  const args = { db: '', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db') args.db = String(argv[++i] ?? '');
    else if (a === '--json') args.json = true;
    else if (a === '-h' || a === '--help') usage();
    else { console.error(`未知参数：${a}`); usage(); }
  }
  return args;
}

const tryRealpath = (p) => { try { return realpathSync(p); } catch { return null; } };
const tryStat = (p) => { try { return statSync(p); } catch { return null; } };
const sameFileIdentity = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);

/** 已知运行库候选路径（与 owner-member-closure.mjs 相同：只推导，不建目录、不打开库）。 */
function knownRuntimeDbPaths() {
  const paths = new Set([join(ROOT, 'server', 'data', 'workbench-market.db'), join(ROOT, 'data', 'workbench-market.db')]);
  const envDataDir = String(process.env.DATA_DIR ?? '').trim();
  if (envDataDir) {
    paths.add(join(resolve(envDataDir), 'workbench-market.db'));
    paths.add(join(resolve(envDataDir), 'market.db'));
  }
  const envDbPath = String(process.env.WM_DB_PATH ?? '').trim();
  if (envDbPath) paths.add(resolve(envDbPath));
  return [...paths];
}

function assertOfflineCopy(dbPath) {
  if (!dbPath.trim()) {
    console.error('拒绝执行：必须通过 --db 指定离线副本路径（不读默认运行库）。');
    process.exit(2);
  }
  const abs = resolve(dbPath);
  const dbStat = tryStat(abs);
  if (!dbStat || !dbStat.isFile()) {
    console.error(`数据库文件不存在或不是普通文件：${abs}`);
    process.exit(2);
  }
  const dbReal = realpathSync(abs);
  for (const runtimePath of knownRuntimeDbPaths()) {
    const runtimeReal = tryRealpath(runtimePath);
    if (abs === runtimePath || dbReal === runtimePath || (runtimeReal !== null && dbReal === runtimeReal) || sameFileIdentity(dbStat, tryStat(runtimePath))) {
      console.error(`拒绝执行：--db 指向已知运行库位置或同一文件身份（${runtimePath}），请先复制到独立离线副本。`);
      process.exit(2);
    }
  }
  for (const base of new Set([abs, dbReal])) {
    for (const suffix of DB_SIDECARS) {
      const side = tryStat(`${base}${suffix}`);
      if (side && side.size > 0) {
        console.error(`拒绝执行：检测到非空 ${suffix} 文件（${base}${suffix}），请先对运行库做离线 checkpoint 副本。`);
        process.exit(2);
      }
    }
  }
  return abs;
}

const parseList = (raw) => { try { const v = JSON.parse(String(raw ?? '[]')); return Array.isArray(v) ? v.filter((t) => typeof t === 'string') : []; } catch { return []; } };

/** 只读检查一个已打开的库，返回清单。纯读：只有 SELECT。 */
export function checkScopedGrants(db) {
  const benches = new Map(db.prepare('SELECT id, created_at FROM workbenches').all().map((r) => [Number(r.id), String(r.created_at)]));
  const out = { checked: { sessions: 0, requests: 0, scoped_tokens: 0 }, deleted: [], suspicious_reuse: [], unknown_grant_time: [] };
  const judge = (entry, grantedAt) => {
    out.checked.scoped_tokens++;
    const createdAt = benches.get(entry.wid);
    if (createdAt === undefined) { out.deleted.push(entry); return; }
    if (grantedAt === null) { out.unknown_grant_time.push({ ...entry, workbench_created_at: createdAt }); return; }
    if (grantedAt < createdAt) out.suspicious_reuse.push({ ...entry, granted_at: grantedAt, workbench_created_at: createdAt });
  };
  const audits = db.prepare('SELECT id, grants_before, grants_after, at FROM mcp_grant_audit WHERE session_id = ? ORDER BY id DESC');
  for (const s of db.prepare("SELECT id, name, grants FROM mcp_sessions WHERE revoked_at = '' ORDER BY id").all()) {
    out.checked.sessions++;
    const rows = audits.all(s.id).map((a) => ({ at: String(a.at), before: parseList(a.grants_before), after: parseList(a.grants_after) }));
    for (const token of parseList(s.grants)) {
      const { tool, wid } = parseGrant(token);
      if (wid === null) continue; // 全局授权不按台，不在本检查范围
      const added = rows.find((a) => a.after.includes(token) && !a.before.includes(token));
      judge({ source: 'session', session_id: Number(s.id), session: String(s.name), token, tool, wid }, added ? added.at : null);
    }
  }
  for (const r of db.prepare("SELECT id, session_id, tools, created_at FROM mcp_access_requests WHERE status = 'pending' ORDER BY id").all()) {
    out.checked.requests++;
    for (const token of parseList(r.tools)) {
      const { tool, wid } = parseGrant(token);
      if (wid === null) continue;
      judge({ source: 'access_request', request_id: Number(r.id), session_id: Number(r.session_id), token, tool, wid }, String(r.created_at));
    }
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const abs = assertOfflineCopy(args.db);
  const db = new DatabaseSync(abs, { readOnly: true });
  let result;
  try { result = checkScopedGrants(db); } finally { db.close(); }
  const hits = result.deleted.length + result.suspicious_reuse.length;
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    const line = (e) => `  ${e.source === 'session' ? `会话 #${e.session_id}（${e.session}）` : `申请 #${e.request_id}（会话 #${e.session_id}）`} ${e.token}`;
    console.log(`检查了 ${result.checked.sessions} 个未撤销会话、${result.checked.requests} 条未结申请，共 ${result.checked.scoped_tokens} 个按台授权。`);
    console.log(`指向已删台：${result.deleted.length}`); for (const e of result.deleted) console.log(line(e));
    console.log(`授予早于台建立（可疑号复用）：${result.suspicious_reuse.length}`); for (const e of result.suspicious_reuse) console.log(`${line(e)}  授予 ${e.granted_at} < 建台 ${e.workbench_created_at}`);
    if (result.unknown_grant_time.length) { console.log(`授予时间未知（审计里找不到加入记录，只提示）：${result.unknown_grant_time.length}`); for (const e of result.unknown_grant_time) console.log(line(e)); }
  }
  process.exit(hits ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
