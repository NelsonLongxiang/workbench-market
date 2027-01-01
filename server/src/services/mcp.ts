/** MCP 网关域（mcp_sessions ×9 + mcp_calls ×2）：SQL 原文自 index.ts 搬入（S1）。 */
import { Service } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import { root } from '../root-context.ts';
import { HttpError } from '../errors.ts';
import type { PrincipalService } from './principal.ts';
import { sqlTime } from './a2a-replies.ts';
import { EXPIRED_NOTE, requestDueBefore } from './request-ttl.ts';
import { rosterSeatName } from './a2a-roster.ts';
import { seatOfSubject, seatResponsiblePrincipal } from './seat-tokens.ts';
import { notifyToolsChanged } from '../mcp-tool-list-bus.ts';

/** 找调用记录时能给的条件；until 是毫秒数，只要这个时刻和更早的 */
export type CallFilter = { session?: string; tool?: string; error?: string; failed?: boolean; until?: number; beforeId?: number; clientAddr?: string; clientInfo?: string; transportId?: string };
const CALLS_STEP = 20_000;

type SessionRow = { id: number; name: string; grants: string; revoked_at: string; created_by: string; responsible_principal: string | null; is_system: number };
function eligiblePerson(id: string): boolean {
  const p = (root.get('principals') as unknown as PrincipalService).get(id);
  return p?.kind === 'person' && p.status === 'active';
}
function responsibilityError(status: number, code: string, message: string): never {
  throw new HttpError(status, message, { code });
}

/** skill_search 的审计行（显式写 at，与 McpService.callInsert 不是同一句） */
export function insertSkillSearchAudit(needDigest: string): void {
  db.prepare("INSERT INTO mcp_calls (at, session_name, method, tool, ok, error, duration_ms, args_sha256) VALUES (datetime('now'), ?, 'tools/call', 'skill_search', 1, '', 0, ?)").run('skill_search', needDigest);
}

/** MCP 权限申请的写事务：BEGIN IMMEDIATE，fn 成功提交，抛错回滚并原样抛出（fn 必须同步） */
export function inAccessRequestTx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export class McpService extends Service {
  constructor(ctx: any) {
    super(ctx, 'mcp');
    void this.recallClients();
  }

  sessionByToken(sha: string) {
    return db.prepare('SELECT id, name, grants FROM mcp_sessions WHERE token_sha256 = ? AND revoked_at = ?').get(sha, '');
  }
  sessionByName(name: string) {
    return db.prepare('SELECT id FROM mcp_sessions WHERE name = ?').get(name);
  }
  /** 上传票用票时复核：这个名字的会话还在（没吊销），连同它此刻的 grants */
  sessionActiveByName(name: string) {
    const row = db.prepare('SELECT id, name, grants FROM mcp_sessions WHERE name = ? AND revoked_at = ?').get(name, '') as
      Pick<SessionRow, 'id' | 'name' | 'grants'> | undefined;
    return row && this.sessionOwnerEnabled(row.id) ? row : undefined;
  }
  callInsertStmt() {
    return db.prepare('INSERT INTO mcp_calls (session_name, method, tool, ok, error, duration_ms, args_sha256, channel, seat, claimed_seat, token_ref, client_addr, client_info, transport_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  }
  createSession(name: string, sha: string, principal: string | null, by: string, displayName = '') {
    return this.responsibilityTx(() => {
      if (principal !== null && !eligiblePerson(principal)) responsibilityError(422, 'mcp_responsible_invalid', '责任人必须是启用的站内个人主体');
      if (this.sessionByName(name)) responsibilityError(400, 'mcp_session_name_used', '会话名已存在: ' + name);
      const row = db.prepare('INSERT INTO mcp_sessions (name, token_sha256, created_by, responsible_principal, is_system, display_name) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
        .get(name, sha, by, principal, Number(principal === null), displayName) as { id: number };
      return row.id;
    });
  }
  sessions() {
    return db.prepare(`SELECT id, name, display_name, grants, revoked_at, last_used_at, created_at, responsible_principal,
      CASE WHEN is_system = 1 THEN 'system'
        WHEN EXISTS (SELECT 1 FROM a2a_seat_subjects s WHERE s.session_id = mcp_sessions.id) THEN 'seat'
        WHEN responsible_principal IS NOT NULL THEN 'named' ELSE 'legacy' END AS responsibility_kind
      FROM mcp_sessions ORDER BY id DESC`).all();
  }
  /** 带着令牌来的是谁，写给人看的名字：席位照名册，登记时起了名字的照那个，都没有就是登记名 */
  callerName({ id, name, seat = '' }: { id: number; name: string; seat?: string }): string {
    const row = db.prepare('SELECT display_name FROM mcp_sessions WHERE id = ?').get(id) as { display_name: string } | undefined;
    return rosterSeatName(seat) || row?.display_name || name;
  }
  /** 登记认出来的是谁。shared：没起名字、也不是席位的登记，几个会话可能合用它，单凭登记认不出是哪一个 */
  callerIs(id: number): { registered: string; shared: boolean } | undefined {
    const row = db.prepare('SELECT name, display_name FROM mcp_sessions WHERE id = ?').get(id) as { name: string; display_name: string } | undefined;
    return row && { registered: row.display_name || row.name, shared: !row.display_name && !seatOfSubject(id) };
  }

  // ── 一个登记都从哪些客户端来过：知识树的流水靠它写「是哪一家」。只是对方自己报的，不当身份用 ──
  /** 这个登记的一种客户端（agent 是请求头里的 User-Agent）自报叫什么，没报是空的。一个登记只留最近五十种。记不上不挡住它接进来 */
  clientSeen(id: number, agent: string, client: { name: string; version: string }, now = Date.now()): void {
    try {
      db.prepare(`INSERT INTO mcp_clients (session_id, agent, name, version, seen_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (session_id, agent, name) DO UPDATE SET version = excluded.version, seen_at = excluded.seen_at`).run(id, agent, client.name, client.version, now);
      db.prepare('DELETE FROM mcp_clients WHERE session_id = ? AND seen_at < (SELECT seen_at FROM mcp_clients WHERE session_id = ? ORDER BY seen_at DESC LIMIT 1 OFFSET 49)').run(id, id);
    } catch (e) { console.error(JSON.stringify({ source: 'mcp-clients', event: 'failed', error: String((e as Error)?.message ?? e).slice(0, 200) })); }
  }
  /** 这个登记、这种请求头的客户端都自报过什么名字。读不出来当没报过，不挡住它这次要办的事 */
  clientsOf(id: number, agent: string): string[] {
    try {
      return (db.prepare('SELECT name FROM mcp_clients WHERE session_id = ? AND agent = ?').all(id, agent) as { name: string }[]).map((r) => r.name);
    } catch { return []; }
  }
  /** 这张表刚有的时候，照最近七天审计里的 initialize 补一遍：早就连着的客户端，市场换了容器也不会再报一次名字。一段一段往回翻，不挡别的请求 */
  private async recallClients(): Promise<void> {
    try {
      if (db.prepare('SELECT 1 AS n FROM mcp_clients LIMIT 1').get()) return;
      const since = sqlTime(Date.now() - 7 * 24 * 60 * 60_000), found = new Map<string, [number, string, string, string, number]>();
      const first = (db.prepare('SELECT MIN(id) AS id FROM mcp_calls').get() as { id: number | null }).id ?? 0;
      const page = db.prepare(`SELECT s.id AS session, c.at, c.client_info, c.transport_id FROM mcp_calls c JOIN mcp_sessions s ON s.name = c.session_name
        WHERE c.id < ? AND c.id >= ? AND c.method = 'initialize' AND c.at >= ? ORDER BY c.id DESC`);
      for (let hi = ((db.prepare('SELECT MAX(id) AS id FROM mcp_calls').get() as { id: number | null }).id ?? 0) + 1; hi > first; await new Promise((go) => setImmediate(go))) {
        const lo = Math.max(first, hi - CALLS_STEP);
        for (const r of page.all(hi, lo, since) as { session: number; at: string; client_info: string; transport_id: string }[]) {
          const agent = /^ua:(.*)\|[^|]*$/s.exec(r.transport_id)?.[1] ?? '', client = JSON.parse(r.client_info || '{}') as { name?: string; version?: string };
          const key = JSON.stringify([r.session, agent, client.name ?? '']);
          if (!found.has(key)) found.set(key, [r.session, agent, client.name ?? '', client.version ?? '', Date.parse(`${r.at.replace(' ', 'T')}Z`)]);
        }
        hi = lo;
        if ((db.prepare('SELECT at FROM mcp_calls WHERE id >= ? ORDER BY id LIMIT 1').get(hi) as { at: string }).at < since) break;
      }
      if (!found.size) return;
      const put = db.prepare('INSERT INTO mcp_clients (session_id, agent, name, version, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (session_id, agent, name) DO NOTHING');
      inAccessRequestTx(() => { for (const row of found.values()) put.run(...row); });
      console.log(JSON.stringify({ source: 'mcp-clients', event: 'recalled', clients: found.size }));
    } catch (e) { console.error(JSON.stringify({ source: 'mcp-clients', event: 'recall-failed', error: String((e as Error)?.message ?? e).slice(0, 200) })); }
  }
  sessionById(id: number) {
    return db.prepare('SELECT id, grants FROM mcp_sessions WHERE id = ?').get(id);  // #379：grants 用于识别会话已持有的旧授权
  }
  sessionRevoke(id: number) {
    const out = db.prepare("UPDATE mcp_sessions SET revoked_at = datetime('now') WHERE id = ?").run(id);
    notifyToolsChanged(id); // 在线连接重新拉目录，下一次就是 401
    return out;
  }
  sessionGrants(id: number, grants: string) {
    const out = db.prepare('UPDATE mcp_sessions SET grants = ? WHERE id = ?').run(grants, id);
    // 常在事务提交前调用。通知最早也是同步写进套接字，宿主的重拉是之后的另一次请求，提交先完成（#1452）
    notifyToolsChanged(id);
    return out;
  }
  /** 这个登记的工具表（sha 是它的指纹）和上回挂通知流时比，换过没有。换了不到十分钟的也算：几条连接共用一个登记时，别的几条多半还没听说 */
  toolsChanged(id: number, sha: string, now = Date.now()): boolean {
    const was = db.prepare('SELECT tools_sha256, tools_since FROM mcp_sessions WHERE id = ?').get(id) as { tools_sha256: string; tools_since: number };
    if (was.tools_sha256 === sha) return now - was.tools_since < 10 * 60_000;
    db.prepare('UPDATE mcp_sessions SET tools_sha256 = ?, tools_since = ? WHERE id = ?').run(sha, now, id);
    return true;
  }
  sessionTouched(id: number) {
    return db.prepare("UPDATE mcp_sessions SET last_used_at = datetime('now') WHERE id = ?").run(id);
  }
  callInsert(name: string, method: string, tool: string, ok: number, error: string, durationMs: number, argsSha: string) {
    return db.prepare('INSERT INTO mcp_calls (session_name, method, tool, ok, error, duration_ms, args_sha256) VALUES (?, ?, ?, ?, ?, ?, ?)').run(name, method, tool, ok, error, durationMs, argsSha);
  }
  // ── 大结果给引用（渐进开放第 5 步）──
  /** 存一份结果：先清掉过期的，存进去，再把这个会话超出 keep 份的旧结果删掉。同一个事务 */
  resultPut(r: { id: string; sessionId: number; tool: string; bench: string; target: number | null; sha256: string; bytes: number; body: string; createdAt: number; expiresAt: number }, keep: number) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM mcp_result_refs WHERE expires_at <= ?').run(r.createdAt);
      db.prepare('INSERT INTO mcp_result_refs (id, session_id, tool, bench, target, sha256, bytes, body, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(r.id, r.sessionId, r.tool, r.bench, r.target, r.sha256, r.bytes, r.body, r.createdAt, r.expiresAt);
      db.prepare('DELETE FROM mcp_result_refs WHERE session_id = ? AND id NOT IN (SELECT id FROM mcp_result_refs WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT ?)').run(r.sessionId, r.sessionId, keep);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  /** 取一份：只认没过期的；会话对不对由调用方核 */
  resultGet(id: string, now: number) {
    return db.prepare('SELECT id, session_id, tool, bench, target, sha256, bytes, body, created_at, expires_at FROM mcp_result_refs WHERE id = ? AND expires_at > ?').get(id, now) as
      { id: string; session_id: number; tool: string; bench: string; target: number | null; sha256: string; bytes: number; body: string; created_at: number; expires_at: number } | undefined;
  }
  /**
   * 调用记录，新的在前。能按会话、工具、没办成的原因、来源地址、客户端标识、连接 id（#1462）筛，都是精确匹配，空的不筛；也能只要没办成的、只要某个时刻以前的。
   * 一天十几万条，除了 id 没有索引（加一个，每次调用就多写一笔）。所以从新往旧两万条一段地找，段和段之间让别的请求先走；
   * 找够了、到头了、或者找满 budgetMs 就停。next：接着往前找从哪个 id 起，到头了是 0。
   */
  async calls(limit: number, f: CallFilter = {}, budgetMs = 3000): Promise<{ rows: Record<string, unknown>[]; next: number }> {
    const where: string[] = [], args: string[] = [];
    for (const [col, v] of [['session_name', f.session], ['tool', f.tool], ['error', f.error], ['client_addr', f.clientAddr], ['client_info', f.clientInfo], ['transport_id', f.transportId]]) if (v) { where.push(` AND ${col} = ?`); args.push(v); }
    if (f.failed) where.push(' AND ok = 0');
    // 两头各取一次：写进一句里 SQLite 要把整张表走一遍
    const first = (db.prepare('SELECT MIN(id) AS id FROM mcp_calls').get() as { id: number | null }).id ?? 0;
    let hi = ((db.prepare('SELECT MAX(id) AS id FROM mcp_calls').get() as { id: number | null }).id ?? 0) + 1;
    if (f.until) { // 时刻跟着 id 往上长，折半找第一条比它晚的
      const at = db.prepare('SELECT at FROM mcp_calls WHERE id >= ? ORDER BY id LIMIT 1'), until = sqlTime(f.until);
      for (let lo = first; lo < hi;) {
        const mid = Math.floor((lo + hi) / 2), row = at.get(mid) as { at: string } | undefined;
        if (row && row.at <= until) lo = mid + 1; else hi = mid;
      }
    }
    if (f.beforeId) hi = Math.min(hi, f.beforeId);
    const page = db.prepare(`SELECT * FROM mcp_calls WHERE id < ? AND id >= ?${where.join('')} ORDER BY id DESC LIMIT ?`);
    const rows: Record<string, unknown>[] = [];
    for (const stop = Date.now() + budgetMs; hi > first; await new Promise((go) => setImmediate(go))) {
      const lo = Math.max(first, hi - CALLS_STEP);
      rows.push(...page.all(hi, lo, ...args, limit - rows.length) as Record<string, unknown>[]);
      if (rows.length >= limit) return { rows, next: Number(rows[rows.length - 1].id) > first ? Number(rows[rows.length - 1].id) : 0 };
      hi = lo;
      if (Date.now() >= stop) break;
    }
    return { rows, next: hi > first ? hi : 0 };
  }
  /** 某个时刻以来没办成的调用：同一个会话、工具、原因归成一堆，次数多的在前 */
  failures(since: string, limit: number) {
    const groups = db.prepare(`SELECT session_name, tool, error, COUNT(*) AS n, MAX(at) AS last_at FROM mcp_calls
      WHERE ok = 0 AND at >= ? GROUP BY session_name, tool, error ORDER BY n DESC, last_at DESC, session_name, tool, error LIMIT ?`).all(since, limit) as
      { session_name: string; tool: string; error: string; n: number; last_at: string }[];
    return { total: (db.prepare('SELECT COUNT(*) AS n FROM mcp_calls WHERE ok = 0 AND at >= ?').get(since) as { n: number }).n, groups };
  }
  // ── 权限自助申请（access_request）与授权审计 ──
  sessionFull(id: number) {
    return db.prepare('SELECT id, name, grants, revoked_at, created_by, responsible_principal, is_system FROM mcp_sessions WHERE id = ?').get(id) as SessionRow | undefined;
  }
  /** 席位归属经当前名册与市场分配查询，命名会话只认正式绑定。 */
  areaAccessPrincipal(sessionId: number, now = Date.now()): string | null {
    const row = this.sessionFull(sessionId);
    if (!row || row.is_system || row.revoked_at) return null;
    return seatOfSubject(sessionId) ? seatResponsiblePrincipal(sessionId, now) : row.responsible_principal;
  }
  sessionOwnerEnabled(sessionId: number): boolean {
    const principal = this.areaAccessPrincipal(sessionId);
    return principal === null || eligiblePerson(principal);
  }

  private responsibilityTx<T>(fn: () => T): T {
    this.accessTxBegin();
    try { const value = fn(); this.accessTxCommit(); return value; }
    catch (error) { this.accessTxRollback(); throw error; }
  }
  private legacySession(sessionId: number) {
    const row = this.sessionFull(sessionId);
    if (!row) responsibilityError(404, 'mcp_session_missing', '会话不存在');
    if (row.responsible_principal || row.is_system || row.revoked_at || seatOfSubject(sessionId)) {
      responsibilityError(409, 'mcp_responsibility_not_legacy', '只可为未吊销、仍无归属的存量命名会话提出归属');
    }
    return row;
  }
  proposeResponsibility(sessionId: number, principal: string, by: string, now = Date.now()) {
    return this.responsibilityTx(() => {
      this.legacySession(sessionId);
      if (!eligiblePerson(principal)) responsibilityError(422, 'mcp_responsible_invalid', '责任人必须是启用的站内个人主体');
      const row = db.prepare('INSERT INTO mcp_responsibility_proposals (session_id, principal_id, proposed_by, created_at) VALUES (?, ?, ?, ?) RETURNING id')
        .get(sessionId, principal, by, now) as { id: number };
      return row.id;
    });
  }
  pendingResponsibilities(principal: string) {
    return db.prepare("SELECT p.id, s.name AS session, p.proposed_by, p.created_at FROM mcp_responsibility_proposals p JOIN mcp_sessions s ON s.id = p.session_id WHERE p.principal_id = ? AND p.confirmed_at IS NULL AND s.responsible_principal IS NULL AND s.is_system = 0 AND s.revoked_at = '' AND p.id = (SELECT MAX(q.id) FROM mcp_responsibility_proposals q WHERE q.session_id = p.session_id) ORDER BY p.id DESC LIMIT 100").all(principal);
  }
  confirmResponsibility(id: number, principal: string, now = Date.now()) {
    return this.responsibilityTx(() => {
      if (!eligiblePerson(principal)) responsibilityError(403, 'mcp_responsible_invalid', '责任人必须是启用的站内个人主体');
      const row = db.prepare('SELECT session_id FROM mcp_responsibility_proposals WHERE id = ? AND principal_id = ? AND confirmed_at IS NULL AND id = (SELECT MAX(q.id) FROM mcp_responsibility_proposals q WHERE q.session_id = mcp_responsibility_proposals.session_id)')
        .get(id, principal) as { session_id: number } | undefined;
      if (!row) responsibilityError(404, 'mcp_responsibility_missing', '没有这条待你确认的归属提议');
      this.legacySession(row.session_id);
      db.prepare('UPDATE mcp_sessions SET responsible_principal = ? WHERE id = ?').run(principal, row.session_id);
      db.prepare('UPDATE mcp_responsibility_proposals SET confirmed_at = ? WHERE id = ?').run(now, id);
      return { session_id: row.session_id, responsible_principal: principal };
    });
  }
  /** 把到期还没定的工具申请标成失效（期限见 request-ttl.ts，和台的申请同一个），各留一行痕：做的人记 system，授权前后一样。读、提、批之前都先做一遍 */
  expireAccessRequests(at = Date.now()) {
    const due = db.prepare("SELECT id, session_id FROM mcp_access_requests WHERE status = 'pending' AND created_at <= ? ORDER BY id").all(sqlTime(requestDueBefore(at))) as { id: number; session_id: number }[];
    for (const q of due) {
      const grants = (this.sessionFull(q.session_id) as { grants: string } | undefined)?.grants || '[]';
      this.grantAuditInsert(q.session_id, q.id, 'access_request_expire', 'system', grants, grants, EXPIRED_NOTE);
      this.accessRequestDecide(q.id, 'rejected', 'system', EXPIRED_NOTE, at);
    }
  }
  accessRequestsBySession(sessionId: number, limit = 50) {
    this.expireAccessRequests();
    return db.prepare('SELECT id, tools, reason, status, decided_by, note, decided_at, created_at FROM mcp_access_requests WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sessionId, limit);
  }
  accessRequestPendingSame(sessionId: number, tools: string) {
    this.expireAccessRequests();
    return db.prepare("SELECT id, tools, reason, status, decided_by, note, decided_at, created_at FROM mcp_access_requests WHERE session_id = ? AND tools = ? AND status = 'pending' ORDER BY id LIMIT 1").get(sessionId, tools);
  }
  accessRequestCountLastHour(sessionId: number, at = Date.now()) {
    return (db.prepare('SELECT COUNT(*) AS n FROM mcp_access_requests WHERE session_id = ? AND created_at > ?').get(sessionId, sqlTime(at - 3_600_000)) as { n: number }).n;
  }
  accessRequestInsert(sessionId: number, tools: string, reason: string, at = Date.now()) {
    return db.prepare('INSERT INTO mcp_access_requests (session_id, tools, reason, created_at) VALUES (?, ?, ?, ?)').run(sessionId, tools, reason, sqlTime(at));
  }
  accessRequestById(id: number) {
    this.expireAccessRequests();
    return db.prepare('SELECT * FROM mcp_access_requests WHERE id = ?').get(id);
  }
  accessRequests(status: string, limit: number) {
    this.expireAccessRequests();
    const sql = 'SELECT r.*, s.name AS session_name, s.revoked_at AS session_revoked_at FROM mcp_access_requests r LEFT JOIN mcp_sessions s ON s.id = r.session_id';
    return status
      ? db.prepare(`${sql} WHERE r.status = ? ORDER BY r.id DESC LIMIT ?`).all(status, limit)
      : db.prepare(`${sql} ORDER BY r.id DESC LIMIT ?`).all(limit);
  }
  accessRequestDecide(id: number, status: 'approved' | 'rejected', by: string, note: string, at = Date.now()) {
    return db.prepare("UPDATE mcp_access_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'").run(status, by, sqlTime(at), note, id);
  }
  grantAuditInsert(sessionId: number, requestId: number | null, action: string, actor: string, before: string, after: string, note: string) {
    return db.prepare('INSERT INTO mcp_grant_audit (session_id, request_id, action, actor, grants_before, grants_after, note) VALUES (?, ?, ?, ?, ?, ?, ?)').run(sessionId, requestId, action, actor, before, after, note);
  }

  /** 这一项是谁给出去的：留痕里最近一次把它加进来的经手人。改授权和写留痕在同一个事务里，留痕只增不改 */
  grantedBy(sessionId: number, tool: string): string | undefined {
    const rows = db.prepare('SELECT actor, grants_before, grants_after FROM mcp_grant_audit WHERE session_id = ? ORDER BY id DESC').all(sessionId) as { actor: string; grants_before: string; grants_after: string }[];
    const has = (list: string): boolean => (JSON.parse(list) as unknown[]).includes(tool);
    return rows.find((r) => has(r.grants_after) && !has(r.grants_before))?.actor;
  }

  // ---- 以下原文自 index.ts 的 /api/mcp/access-requests/:id/approve、reject 搬入：批准、驳回各自的事务语句（两处相同，合成一组） ----
  accessTxBegin() {
    db.exec('BEGIN IMMEDIATE');
  }
  accessTxCommit() {
    db.exec('COMMIT');
  }
  accessTxRollback() {
    db.exec('ROLLBACK');
  }
}
