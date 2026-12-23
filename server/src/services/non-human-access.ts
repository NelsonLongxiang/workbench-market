/**
 * #1093：非人主体清单只读聚合（AI 员工 MCP 会话、台级 MCP 工具授权、外部 A2A 节点及主体表非人登记）。
 *
 * 严格只读：不暴露 token_sha256 或任何凭据字段，仅汇总「挂在谁名下、在哪些台有哪些工具授权、是否有未挂人告警」。
 */
import type { DatabaseSync } from 'node:sqlite';
import { db as defaultDb } from '../db.ts';
import { getBench } from './bench-registry.ts';
import { EXPIRED_NOTE } from './request-ttl.ts';

export interface NonHumanBenchGrant {
  readonly bench: string;
  readonly bench_title: string;
  readonly tools: readonly string[];
}

export interface NonHumanAiStaffRow {
  readonly id: string;
  readonly session_id: number;
  readonly name: string;
  readonly kind: 'seat' | 'system';
  readonly responsibility_kind: 'seat' | 'named' | 'system' | 'legacy';
  readonly status: 'active' | 'revoked';
  readonly responsible_principal: string | null;
  readonly responsible_name: string | null;
  readonly responsible_active: boolean | null;
  readonly unassigned: boolean;
  readonly market_tools: readonly string[];
  readonly bench_grants: readonly NonHumanBenchGrant[];
  readonly pending_requests: number;
  readonly last_used_at: string;
}

export interface NonHumanNodeRow {
  readonly id: string;
  readonly name: string;
  readonly peer_zone: string;
  readonly host: string;
  readonly seat_count: number;
  readonly needs_review: boolean;
  readonly reported_at: string;
  readonly responsible_principal: string | null;
  readonly responsible_name: string | null;
  readonly unassigned: boolean;
}

export interface NonHumanPrincipalRow {
  readonly id: string;
  readonly kind: 'seat' | 'app' | 'system' | 'node';
  readonly display_name: string;
  readonly status: string;
  readonly responsible_principal: string | null;
  readonly responsible_name: string | null;
  readonly unassigned: boolean;
  readonly active_grants: number;
}

export interface NonHumanAccessSnapshot {
  readonly ai_staff: readonly NonHumanAiStaffRow[];
  readonly external_nodes: readonly NonHumanNodeRow[];
  readonly other_principals: readonly NonHumanPrincipalRow[];
  readonly counts: {
    readonly ai_staff: number;
    readonly active_ai_staff: number;
    readonly external_nodes: number;
    readonly other_principals: number;
    readonly unassigned: number;
  };
}

const parseJsonStrings = (raw: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.trim() !== '').sort() : [];
  } catch {
    return [];
  }
};

function tableExists(database: DatabaseSync, name: string): boolean {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function resolveBenchTitle(slug: string): string {
  try {
    const b = getBench(slug);
    const title = b && typeof b.title === 'string' ? b.title.trim() : '';
    return title || slug;
  } catch {
    return slug;
  }
}

/** 只读汇总全部非人主体及其责任人、市场/台 MCP 工具授权与外部节点。 */
export function listNonHumanAccess(database: DatabaseSync = defaultDb, now = Date.now()): NonHumanAccessSnapshot {
  const people = new Map<string, { display_name: string; status: string; kind: string }>();
  if (tableExists(database, 'principals')) {
    const pRows = database.prepare('SELECT id, kind, display_name, status FROM principals').all() as
      { id: string; kind: string; display_name: string; status: string }[];
    for (const r of pRows) people.set(String(r.id), { display_name: String(r.display_name || ''), status: String(r.status || ''), kind: String(r.kind || '') });
  }

  // 1. 汇总台级 MCP 工具授予与待审申请
  const benchGrantsBySession = new Map<number, Map<string, string[]>>();
  if (tableExists(database, 'bench_mcp_grants')) {
    const bgRows = database.prepare('SELECT session_id, bench, tool FROM bench_mcp_grants ORDER BY session_id, bench, tool').all() as
      { session_id: number; bench: string; tool: string }[];
    for (const r of bgRows) {
      const sid = Number(r.session_id);
      let byBench = benchGrantsBySession.get(sid);
      if (!byBench) { byBench = new Map(); benchGrantsBySession.set(sid, byBench); }
      const slug = String(r.bench);
      const list = byBench.get(slug) ?? [];
      list.push(String(r.tool));
      byBench.set(slug, list);
    }
  }

  const pendingBySession = new Map<number, number>();
  if (tableExists(database, 'bench_mcp_requests')) {
    const prRows = database.prepare(
      "SELECT session_id, COUNT(*) AS n FROM bench_mcp_requests WHERE status = 'pending' AND NOT (decided_by = 'system' AND note = ?) GROUP BY session_id",
    ).all(EXPIRED_NOTE) as { session_id: number; n: number }[];
    for (const r of prRows) pendingBySession.set(Number(r.session_id), Number(r.n));
  }

  // 2. 席位绑定责任人（通过 a2a_seat_subjects + seat_assignments 查当前有效归属）
  const seatPrincipalBySession = new Map<number, string>();
  const seatSessionIds = new Set<number>();
  if (tableExists(database, 'a2a_seat_subjects')) {
    const subRows = database.prepare('SELECT session_id, host, seat_id FROM a2a_seat_subjects').all() as
      { session_id: number; host: string; seat_id: string }[];
    const hasAssign = tableExists(database, 'seat_assignments');
    const bySeatId = hasAssign
      ? database.prepare('SELECT principal_id FROM seat_assignments WHERE host = ? AND seat_id = ? AND ended_at IS NULL LIMIT 1')
      : null;
    for (const s of subRows) {
      const sid = Number(s.session_id);
      seatSessionIds.add(sid);
      if (!hasAssign || !s.seat_id) continue;
      const found = bySeatId!.get(s.host, s.seat_id) as { principal_id: string } | undefined;
      if (found?.principal_id) seatPrincipalBySession.set(sid, String(found.principal_id));
    }
  }

  // 3. MCP 会话清单（绝不返回 token_sha256）
  const aiStaff: NonHumanAiStaffRow[] = [];
  if (tableExists(database, 'mcp_sessions')) {
    const sRows = database.prepare(
      'SELECT id, name, grants, revoked_at, last_used_at, responsible_principal, is_system FROM mcp_sessions ORDER BY (revoked_at = \'\') DESC, id DESC',
    ).all() as {
      id: number; name: string; grants: string; revoked_at: string; last_used_at: string;
      responsible_principal: string | null; is_system: number;
    }[];
    for (const r of sRows) {
      const sid = Number(r.id);
      const isSystem = Number(r.is_system) === 1;
      const isSeat = seatSessionIds.has(sid);
      const responsibilityKind: NonHumanAiStaffRow['responsibility_kind'] =
        isSystem ? 'system' : isSeat ? 'seat' : r.responsible_principal ? 'named' : 'legacy';
      const responsible = isSystem ? null : (isSeat ? (seatPrincipalBySession.get(sid) ?? r.responsible_principal ?? null) : (r.responsible_principal ?? null));
      const ownerRow = responsible ? people.get(responsible) : undefined;
      const responsibleActive = responsible ? (ownerRow?.kind === 'person' && ownerRow?.status === 'active') : null;
      const status: 'active' | 'revoked' = String(r.revoked_at || '') ? 'revoked' : 'active';
      const unassigned = status === 'active' && !isSystem && (!responsible || responsibleActive !== true);
      const byBench = benchGrantsBySession.get(sid);
      const benchGrants: NonHumanBenchGrant[] = byBench
        ? [...byBench.entries()].map(([bench, tools]) => ({
          bench,
          bench_title: resolveBenchTitle(bench),
          tools: [...new Set(tools)].sort(),
        }))
        : [];
      aiStaff.push({
        id: `mcp-session:${sid}`,
        session_id: sid,
        name: String(r.name),
        kind: isSystem ? 'system' : 'seat',
        responsibility_kind: responsibilityKind,
        status,
        responsible_principal: responsible,
        responsible_name: responsible ? (ownerRow?.display_name || responsible.replace(/^[a-z]+:/, '')) : null,
        responsible_active: responsibleActive,
        unassigned,
        market_tools: parseJsonStrings(r.grants),
        bench_grants: benchGrants,
        pending_requests: pendingBySession.get(sid) ?? 0,
        last_used_at: String(r.last_used_at ?? ''),
      });
    }
  }

  // 4. 外部节点清单（a2a_roster_nodes）
  const externalNodes: NonHumanNodeRow[] = [];
  if (tableExists(database, 'a2a_roster_nodes')) {
    const hasSeats = tableExists(database, 'a2a_roster_node_seats');
    const seatCounts = new Map<string, number>();
    if (hasSeats) {
      const cRows = database.prepare('SELECT peer_root, key_fingerprint, COUNT(*) AS n FROM a2a_roster_node_seats GROUP BY peer_root, key_fingerprint').all() as
        { peer_root: string; key_fingerprint: string; n: number }[];
      for (const c of cRows) seatCounts.set(`${c.peer_root}|${c.key_fingerprint}`, Number(c.n));
    }
    const nRows = database.prepare('SELECT peer_root, key_fingerprint, host, peer_zone, reported_at, needs_review FROM a2a_roster_nodes ORDER BY host ASC, peer_zone ASC').all() as
      { peer_root: string; key_fingerprint: string; host: string; peer_zone: string; reported_at: string; needs_review: number }[];
    for (const n of nRows) {
      const key = `${n.peer_root}|${n.key_fingerprint}`;
      const label = String(n.host || n.peer_zone || n.peer_root);
      externalNodes.push({
        id: `node:${String(n.peer_zone || n.host || n.peer_root)}`,
        name: label,
        peer_zone: String(n.peer_zone || ''),
        host: String(n.host || ''),
        seat_count: seatCounts.get(key) ?? 0,
        needs_review: Number(n.needs_review) === 1,
        reported_at: String(n.reported_at || ''),
        responsible_principal: null,
        responsible_name: null,
        unassigned: true,
      });
    }
  }

  // 5. 主体表登记的非人主体（seat / app / system / node）
  const otherPrincipals: NonHumanPrincipalRow[] = [];
  if (tableExists(database, 'principals')) {
    const activeCounts = new Map<string, number>();
    if (tableExists(database, 'grants')) {
      const gRows = database.prepare(
        "SELECT principal_id, COUNT(*) AS n FROM grants WHERE status = 'active' AND (expires_at IS NULL OR expires_at > ?) GROUP BY principal_id",
      ).all(now) as { principal_id: string; n: number }[];
      for (const g of gRows) activeCounts.set(String(g.principal_id), Number(g.n));
    }
    const npRows = database.prepare("SELECT id, kind, display_name, owner, status FROM principals WHERE kind <> 'person' ORDER BY kind ASC, id ASC").all() as
      { id: string; kind: 'seat' | 'app' | 'system' | 'node'; display_name: string; owner: string; status: string }[];
    for (const p of npRows) {
      const ownerId = String(p.owner || '').trim() || null;
      const ownerRow = ownerId ? people.get(ownerId) : undefined;
      const ownerActive = ownerId ? (ownerRow?.kind === 'person' && ownerRow?.status === 'active') : false;
      otherPrincipals.push({
        id: String(p.id),
        kind: p.kind,
        display_name: String(p.display_name || p.id),
        status: String(p.status || 'active'),
        responsible_principal: ownerId,
        responsible_name: ownerId ? (ownerRow?.display_name || ownerId.replace(/^[a-z]+:/, '')) : null,
        unassigned: p.status === 'active' && p.kind !== 'system' && !ownerActive,
        active_grants: activeCounts.get(String(p.id)) ?? 0,
      });
    }
  }

  const activeAiStaff = aiStaff.filter((s) => s.status === 'active').length;
  const unassigned =
    aiStaff.filter((s) => s.unassigned).length
    + externalNodes.filter((n) => n.unassigned).length
    + otherPrincipals.filter((p) => p.unassigned).length;

  return {
    ai_staff: aiStaff,
    external_nodes: externalNodes,
    other_principals: otherPrincipals,
    counts: {
      ai_staff: aiStaff.length,
      active_ai_staff: activeAiStaff,
      external_nodes: externalNodes.length,
      other_principals: otherPrincipals.length,
      unassigned,
    },
  };
}
