/**
 * 会话「帮我盯」（按节点＋会话全号一行）：属主打开后，统筹等智能体定时巡看、按需接续。
 *
 * - 只有启用的市场属主本人能开关（经 NodeSessionService.permit 核验；路由层另核登录本人与同源亲手点）。
 * - 智能体（登记过的 MCP 令牌）只能读开启名单（listActive）、写「看过」记录（note）、在满足全部条件时替属主加 20 轮；关掉以后写入/加轮一律 409 拒绝。
 * - 加轮先在 BEGIN IMMEDIATE 事务里占名额（pending）再送；结果不明（unknown）按占用算、不重送；两个请求同时来只成一个。
 * - 会话不在清单里、那台机器读不到时，开关原样留着，不自动关。
 * - 所有时间由代码传入（毫秒），SQL 只用 SQLite 与 PostgreSQL 共认写法。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import type { A2aPeerService } from './a2a-peers.ts';
import { fail, type JsonObject } from './node-delegate.ts';
import type { Actor, NodeSessionService } from './node-sessions.ts';
import { noSecrets } from './session-agents.ts';
import { wordsFrom } from './session-drafts.ts';

const ACTION_MAX = 120;
const MAX_EPOCH_MS = 8_640_000_000_000_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;

/** 替属主加轮送出去的固定正文（服务端写死，不收智能体传入正文） */
export const WATCH_ADD_ROUNDS_TEXT = '目标再加 20 轮，接着做。';
/** 每次替属主加的轮数 */
export const WATCH_ADD_ROUNDS_DELTA = 20;
/** 每个会话每个北京时间自然日最多替属主加几次 */
export const WATCH_ADD_ROUNDS_DAILY_MAX = 3;

export interface WatchRow {
  node: string;
  session: string;
  enabled: number;
  enabled_by: string;
  enabled_at: number | null;
  last_checked_by: string;
  last_checked_at: number | null;
  last_action: string;
  next_check_at: number | null;
  last_said_by: string;
  last_said_at: number | null;
  updated_at: number;
}

export type RoundAddState = 'pending' | 'sent' | 'unknown' | 'refused';

export interface WatchRoundAddRow {
  id: string;
  mcp_session: number;
  author: string;
  node: string;
  session: string;
  day_key: string;
  day_seq: number;
  rounds: number;
  achievement: string;
  achievement_seq: number;
  baseline_seq: number;
  state: RoundAddState;
  result: string;
  created_at: number;
  finished_at: number | null;
}

export interface WatchRoundAddSummary {
  by: string;
  at: number;
  rounds: number;
  achievement: string;
  achievement_seq: number;
  day_seq: number;
  day_key: string;
  today: boolean;
  state: 'sent' | 'unknown';
  result: string;
}

export interface WatchView {
  enabled: true;
  enabled_by: string;
  enabled_at: number;
  last_checked_by?: string;
  last_checked_at?: number;
  last_action?: string;
  next_check_at?: number;
  last_said_by?: string;
  last_said_at?: number;
  rounds_added_today: number;
  rounds_daily_limit: number;
  last_round_add?: WatchRoundAddSummary;
}

export interface WatchListItem extends WatchView {
  node: string;
  session: string;
}

/** 计算给定毫秒时刻对应的北京时间自然日（YYYY-MM-DD，东八区无夏令时） */
export function beijingDayKey(now = Date.now()): string {
  return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function toWatchView(
  r: WatchRow,
  roundsAddedToday: number,
  lastRound?: WatchRoundAddSummary,
): WatchView {
  return {
    enabled: true,
    enabled_by: r.enabled_by,
    enabled_at: r.enabled_at ?? r.updated_at,
    ...(r.last_checked_by ? { last_checked_by: r.last_checked_by } : {}),
    ...(r.last_checked_at !== null ? { last_checked_at: r.last_checked_at } : {}),
    ...(r.last_action ? { last_action: r.last_action } : {}),
    ...(r.next_check_at !== null ? { next_check_at: r.next_check_at } : {}),
    ...(r.last_said_by ? { last_said_by: r.last_said_by } : {}),
    ...(r.last_said_at !== null ? { last_said_at: r.last_said_at } : {}),
    rounds_added_today: roundsAddedToday,
    rounds_daily_limit: WATCH_ADD_ROUNDS_DAILY_MAX,
    ...(lastRound ? { last_round_add: lastRound } : {}),
  };
}

function toRoundSummary(row: WatchRoundAddRow, todayKey: string): WatchRoundAddSummary {
  return {
    by: row.author,
    at: row.created_at,
    rounds: row.rounds,
    achievement: row.achievement,
    achievement_seq: row.achievement_seq,
    day_seq: row.day_seq,
    day_key: row.day_key,
    today: row.day_key === todayKey,
    state: row.state === 'sent' ? 'sent' : 'unknown',
    result: row.result,
  };
}

/** 规范化单行短文（1..120 字，合并空白、去不可见字符、遮住疑似令牌/密钥） */
function cleanShortLine(v: unknown, field: string, codePrefix: string): string {
  const flat = typeof v === 'string' ? v.replace(/\s+/g, ' ') : v;
  const clean = wordsFrom(flat, field, ACTION_MAX, codePrefix);
  const safe = noSecrets(clean);
  const chars = [...safe];
  return chars.length > ACTION_MAX ? chars.slice(0, ACTION_MAX).join('') : safe;
}

/** 规范化「做了什么」：合并空白为单行，去不可见字符，限制 1..120 字，遮住疑似令牌/密钥 */
export function cleanWatchAction(v: unknown): string {
  return cleanShortLine(v, 'action', 'session_watch_action');
}

/** 规范化「成果一句话」：合并空白为单行，去不可见字符，限制 1..120 字，遮住疑似令牌/密钥 */
export function cleanWatchAchievement(v: unknown): string {
  return cleanShortLine(v, 'achievement', 'session_watch_achievement');
}

/** 解析可选的下次巡看时刻：支持毫秒时间戳或 ISO 时间字符串 */
export function parseNextCheckAt(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  let ms: number;
  if (typeof v === 'number') {
    ms = Number.isSafeInteger(v) ? v : NaN;
  } else if (typeof v === 'string' && v.trim()) {
    ms = Date.parse(v.trim());
  } else {
    ms = NaN;
  }
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_EPOCH_MS) {
    throw new HttpError(400, 'next_check_at 须为有效时间（ISO 时间字符串或毫秒数）', { code: 'session_watch_next_invalid' });
  }
  return Math.trunc(ms);
}

export class SessionWatchService extends Service {
  constructor(ctx: any) {
    super(ctx, 'sessionWatches');
    // 启动恢复：进程中断时滞留的 pending 记为 unknown（按已占名额算，同时解除并发锁，不自动重送）
    db.prepare(
      "UPDATE session_watch_round_adds SET state = 'unknown', result = 'interrupted', finished_at = ? WHERE state = 'pending'",
    ).run(Date.now());
  }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get peers(): A2aPeerService { return this.ctx.get('a2aPeers') as A2aPeerService; }

  private audit(by: string, node: string, session: string, action: string, at: number, extra?: JsonObject): void {
    console.log(JSON.stringify({ source: 'session-watches', by, node, session, action, ...(extra ?? {}), at: new Date(at).toISOString() }));
  }

  /** 批量取今天（北京时间）已占用的加轮次数，以及每个会话最近一次有效/不明的加轮记录 */
  private roundStatsFor(rows: readonly WatchRow[], now: number): { counts: Map<string, number>; latest: Map<string, WatchRoundAddSummary> } {
    const counts = new Map<string, number>();
    const latest = new Map<string, WatchRoundAddSummary>();
    if (rows.length === 0) return { counts, latest };
    const todayKey = beijingDayKey(now);
    const keyOf = (n: string, s: string) => `${n}\0${s}`;
    const keys = new Set(rows.map((r) => keyOf(r.node, r.session)));
    const dayRows = db.prepare(
      `SELECT node, session, COUNT(*) AS n
       FROM session_watch_round_adds
       WHERE day_key = ? AND state IN ('pending', 'sent', 'unknown')
       GROUP BY node, session`,
    ).all(todayKey) as unknown as { node: string; session: string; n: number }[];
    for (const d of dayRows) {
      const k = keyOf(d.node, d.session);
      if (keys.has(k)) counts.set(k, Number(d.n));
    }
    const recentRows = db.prepare(
      `SELECT id, mcp_session, author, node, session, day_key, day_seq, rounds, achievement, achievement_seq, baseline_seq, state, result, created_at, finished_at
       FROM session_watch_round_adds
       WHERE state IN ('sent', 'unknown')
       ORDER BY created_at DESC`,
    ).all() as unknown as WatchRoundAddRow[];
    for (const r of recentRows) {
      const k = keyOf(r.node, r.session);
      if (keys.has(k) && !latest.has(k)) latest.set(k, toRoundSummary(r, todayKey));
    }
    return { counts, latest };
  }

  private oneRoundStat(node: string, session: string, now: number): { count: number; last?: WatchRoundAddSummary } {
    const todayKey = beijingDayKey(now);
    const row = db.prepare(
      `SELECT COUNT(*) AS n FROM session_watch_round_adds
       WHERE node = ? AND session = ? AND day_key = ? AND state IN ('pending', 'sent', 'unknown')`,
    ).get(node, session, todayKey) as { n: number };
    const lastRow = db.prepare(
      `SELECT id, mcp_session, author, node, session, day_key, day_seq, rounds, achievement, achievement_seq, baseline_seq, state, result, created_at, finished_at
       FROM session_watch_round_adds
       WHERE node = ? AND session = ? AND state IN ('sent', 'unknown')
       ORDER BY created_at DESC LIMIT 1`,
    ).get(node, session) as unknown as WatchRoundAddRow | undefined;
    return { count: Number(row.n), last: lastRow ? toRoundSummary(lastRow, todayKey) : undefined };
  }

  /** 某节点上当前开着「帮我盯」的会话，供会话清单附带 watch 字段（未开的条目不带） */
  activeForNode(node: string, now = Date.now()): Map<string, WatchView> {
    const rows = db.prepare(
      'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND enabled = 1',
    ).all(node) as unknown as WatchRow[];
    const { counts, latest } = this.roundStatsFor(rows, now);
    return new Map(rows.map((r) => {
      const k = `${r.node}\0${r.session}`;
      return [r.session, toWatchView(r, counts.get(k) ?? 0, latest.get(k))];
    }));
  }

  /** 智能体读取当前开着的「帮我盯」名单（含暂不可达节点与三天未动会话，带上今天已加轮数与最近一次加轮记录） */
  listActive(node?: string, now = Date.now()): WatchListItem[] {
    const rows = (node
      ? db.prepare(
        'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND enabled = 1 ORDER BY updated_at DESC, node, session',
      ).all(node)
      : db.prepare(
        'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE enabled = 1 ORDER BY updated_at DESC, node, session',
      ).all()) as unknown as WatchRow[];
    const { counts, latest } = this.roundStatsFor(rows, now);
    return rows.map((r) => {
      const k = `${r.node}\0${r.session}`;
      return { node: r.node, session: r.session, ...toWatchView(r, counts.get(k) ?? 0, latest.get(k)) };
    });
  }

  /** 属主本人开关「帮我盯」；开着时再开幂等保留原记录，关后再开清空上次看过与说话记录（不清空当天已加轮计数） */
  set(principal: string, node: string, session: string, enabled: boolean, now = Date.now()): UserResult<JsonObject> {
    const may = this.sessions.permit(principal);
    if ('ok' in may) return may;
    const existing = db.prepare(
      'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND session = ?',
    ).get(node, session) as WatchRow | undefined;
    if (enabled) {
      const peer = this.peers.byId(node);
      if (!peer || peer.status !== 'active') return fail(404, 'node_session_node_unknown', '没有登记这个节点');
      const { count, last } = this.oneRoundStat(node, session, now);
      if (existing && existing.enabled === 1) {
        return { ok: true, watch: toWatchView(existing, count, last) as unknown as JsonObject };
      }
      db.prepare(
        `INSERT INTO session_watches (node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at)
         VALUES (?, ?, 1, ?, ?, '', NULL, '', NULL, '', NULL, ?)
         ON CONFLICT (node, session) DO UPDATE SET
           enabled = 1,
           enabled_by = excluded.enabled_by,
           enabled_at = excluded.enabled_at,
           last_checked_by = '',
           last_checked_at = NULL,
           last_action = '',
           next_check_at = NULL,
           last_said_by = '',
           last_said_at = NULL,
           updated_at = excluded.updated_at`,
      ).run(node, session, principal, now, now);
      this.audit(principal, node, session, 'enable', now);
      return {
        ok: true,
        watch: {
          enabled: true,
          enabled_by: principal,
          enabled_at: now,
          rounds_added_today: count,
          rounds_daily_limit: WATCH_ADD_ROUNDS_DAILY_MAX,
          ...(last ? { last_round_add: last } : {}),
        },
      };
    }
    if (existing && existing.enabled === 1) {
      db.prepare('UPDATE session_watches SET enabled = 0, updated_at = ? WHERE node = ? AND session = ? AND enabled = 1').run(now, node, session);
      this.audit(principal, node, session, 'disable', now);
    }
    return { ok: true, watch: null };
  }

  /** 智能体写「看过」记录（可选 said: true 同步记最后一次谁替他说的话、几点）：仅对已打开（enabled = 1）的会话生效，未开或已关一律 409 拒绝 */
  note(author: string, node: string, session: string, rawAction: unknown, rawNextCheckAt?: unknown, rawSaid?: unknown, now = Date.now()): WatchListItem {
    const action = cleanWatchAction(rawAction);
    const nextCheckAt = parseNextCheckAt(rawNextCheckAt);
    if (rawSaid !== undefined && typeof rawSaid !== 'boolean') {
      throw new HttpError(400, 'said 只能是 true 或 false', { code: 'session_watch_said_invalid' });
    }
    const said = rawSaid === true;
    const res = said
      ? db.prepare(
        `UPDATE session_watches
         SET last_checked_by = ?, last_checked_at = ?, last_action = ?, next_check_at = ?, last_said_by = ?, last_said_at = ?, updated_at = ?
         WHERE node = ? AND session = ? AND enabled = 1`,
      ).run(author, now, action, nextCheckAt, author, now, now, node, session)
      : db.prepare(
        `UPDATE session_watches
         SET last_checked_by = ?, last_checked_at = ?, last_action = ?, next_check_at = ?, updated_at = ?
         WHERE node = ? AND session = ? AND enabled = 1`,
      ).run(author, now, action, nextCheckAt, now, node, session);
    if (Number(res.changes) === 0) {
      throw new HttpError(409, '这个会话没有打开「帮我盯」，不能写看过记录', { code: 'session_watch_not_enabled' });
    }
    this.audit(author, node, session, said ? 'note_said' : 'note', now);
    const row = db.prepare(
      'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND session = ? AND enabled = 1',
    ).get(node, session) as WatchRow | undefined;
    if (!row) {
      throw new HttpError(409, '这个会话没有打开「帮我盯」，不能写看过记录', { code: 'session_watch_not_enabled' });
    }
    const { count, last } = this.oneRoundStat(node, session, now);
    return { node: row.node, session: row.session, ...toWatchView(row, count, last) };
  }

  /** 现查开关开着、且开启人此刻仍是有效市场属主本人 */
  requireEnabledOwnerWatch(node: string, session: string): { owner: Actor } {
    const row = db.prepare(
      'SELECT enabled, enabled_by FROM session_watches WHERE node = ? AND session = ?',
    ).get(node, session) as { enabled: number; enabled_by: string } | undefined;
    if (!row || row.enabled !== 1) {
      throw new HttpError(409, '这个会话没有打开「帮我盯」，不能替属主加轮数', { code: 'session_watch_not_enabled' });
    }
    const by = typeof row.enabled_by === 'string' ? row.enabled_by.trim() : '';
    const may = by ? this.sessions.permit(by) : fail(403, 'session_watch_owner_required', '没有记录开启人');
    if ('ok' in may) {
      throw new HttpError(403, '这个会话的「帮我盯」不是由当前有效属主本人开的，不能替属主加轮数', { code: 'session_watch_owner_required' });
    }
    return { owner: may };
  }

  /** 核对当前会话的并发占用、成果序号晚于上次加轮、当天（北京时间）不到 3 次 */
  private checkRoundAddLimits(node: string, session: string, achievementSeq: number, dayKey: string): { usedToday: number } {
    const inflight = db.prepare(
      "SELECT id FROM session_watch_round_adds WHERE node = ? AND session = ? AND state = 'pending' LIMIT 1",
    ).get(node, session) as { id: string } | undefined;
    if (inflight) {
      throw new HttpError(409, '这个会话正在执行加轮，请等本次结束再看，不重复发送', { code: 'session_watch_rounds_in_flight' });
    }
    const prev = db.prepare(
      `SELECT MAX(CASE WHEN baseline_seq >= achievement_seq THEN baseline_seq ELSE achievement_seq END) AS last_seq
       FROM session_watch_round_adds
       WHERE node = ? AND session = ? AND state IN ('pending', 'sent', 'unknown')`,
    ).get(node, session) as { last_seq: number | null };
    if (prev.last_seq !== null && achievementSeq <= Number(prev.last_seq)) {
      throw new HttpError(409, '这条成果消息不比上次加轮更晚，没有新成果不能再加轮', { code: 'session_watch_rounds_stale_achievement' });
    }
    const used = db.prepare(
      `SELECT COUNT(*) AS n
       FROM session_watch_round_adds
       WHERE node = ? AND session = ? AND day_key = ? AND state IN ('pending', 'sent', 'unknown')`,
    ).get(node, session, dayKey) as { n: number };
    const usedToday = Number(used.n);
    if (usedToday >= WATCH_ADD_ROUNDS_DAILY_MAX) {
      throw new HttpError(429, `今天（北京时间）已经替这个会话加过 ${WATCH_ADD_ROUNDS_DAILY_MAX} 次轮数，今天不能再加`, { code: 'session_watch_rounds_daily_limit' });
    }
    return { usedToday };
  }

  /** 访问节点前的快速预检（不占名额） */
  precheckRoundAdd(node: string, session: string, achievementSeq: number, now = Date.now()): { owner: Actor; dayKey: string; usedToday: number } {
    const { owner } = this.requireEnabledOwnerWatch(node, session);
    const dayKey = beijingDayKey(now);
    const { usedToday } = this.checkRoundAddLimits(node, session, achievementSeq, dayKey);
    return { owner, dayKey, usedToday };
  }

  /** 在 BEGIN IMMEDIATE 写事务内复核全部本地条件并原子占下今天的一个名额（先占再送；同时两个请求只成一个） */
  reserveRoundAdd(input: {
    mcpSession: number;
    author: string;
    node: string;
    session: string;
    achievement: string;
    achievementSeq: number;
    baselineSeq: number;
    checkCaller: () => void;
    now?: number;
  }): { id: string; dayKey: string; daySeq: number; owner: Actor; createdAt: number } {
    const now = input.now ?? Date.now();
    const dayKey = beijingDayKey(now);
    db.exec('BEGIN IMMEDIATE');
    try {
      input.checkCaller();
      const { owner } = this.requireEnabledOwnerWatch(input.node, input.session);
      const { usedToday } = this.checkRoundAddLimits(input.node, input.session, input.achievementSeq, dayKey);
      const daySeq = usedToday + 1;
      const id = 'wra_' + randomBytes(12).toString('hex');
      const baseline = Math.max(input.achievementSeq, input.baselineSeq);
      db.prepare(
        `INSERT INTO session_watch_round_adds
          (id, mcp_session, author, node, session, day_key, day_seq, rounds, achievement, achievement_seq, baseline_seq, state, result, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?)`,
      ).run(
        id,
        input.mcpSession,
        input.author,
        input.node,
        input.session,
        dayKey,
        daySeq,
        WATCH_ADD_ROUNDS_DELTA,
        input.achievement,
        input.achievementSeq,
        baseline,
        now,
      );
      db.exec('COMMIT');
      return { id, dayKey, daySeq, owner, createdAt: now };
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  /** 落定一次加轮占位的最终状态：sent 送达、unknown 结果不明（按占用算不重送）、refused 节点明确拒绝（释放名额但保留留痕） */
  finishRoundAdd(id: string, state: 'sent' | 'unknown' | 'refused', result: string, now = Date.now()): void {
    db.prepare(
      "UPDATE session_watch_round_adds SET state = ?, result = ?, finished_at = ? WHERE id = ? AND state = 'pending'",
    ).run(state, result.slice(0, 120), now, id);
    const row = db.prepare(
      'SELECT author, node, session, day_key, day_seq, achievement_seq FROM session_watch_round_adds WHERE id = ?',
    ).get(id) as { author: string; node: string; session: string; day_key: string; day_seq: number; achievement_seq: number } | undefined;
    if (row) {
      this.audit(row.author, row.node, row.session, `add_rounds_${state}`, now, {
        id,
        day_key: row.day_key,
        day_seq: row.day_seq,
        achievement_seq: row.achievement_seq,
        result: result.slice(0, 120),
      });
    }
  }

  /** 属主查看替自己加轮数的留痕（新的在前；包含 sent / unknown / refused 全部记录） */
  listRoundAdds(filter: { node?: string; session?: string; limit?: number } = {}): JsonObject {
    const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 50)), 200);
    const rows = (filter.node && filter.session
      ? db.prepare(
        `SELECT id, author, node, session, day_key, day_seq, rounds, achievement, achievement_seq, baseline_seq, state, result, created_at, finished_at
         FROM session_watch_round_adds
         WHERE node = ? AND session = ?
         ORDER BY created_at DESC LIMIT ?`,
      ).all(filter.node, filter.session, limit)
      : filter.node
        ? db.prepare(
          `SELECT id, author, node, session, day_key, day_seq, rounds, achievement, achievement_seq, baseline_seq, state, result, created_at, finished_at
           FROM session_watch_round_adds
           WHERE node = ?
           ORDER BY created_at DESC LIMIT ?`,
        ).all(filter.node, limit)
        : db.prepare(
          `SELECT id, author, node, session, day_key, day_seq, rounds, achievement, achievement_seq, baseline_seq, state, result, created_at, finished_at
           FROM session_watch_round_adds
           ORDER BY created_at DESC LIMIT ?`,
        ).all(limit)) as unknown as WatchRoundAddRow[];
    return {
      ok: true,
      rounds: rows.map((r) => ({
        id: r.id,
        by: r.author,
        node: r.node,
        session: r.session,
        day_key: r.day_key,
        day_seq: r.day_seq,
        rounds: r.rounds,
        achievement: r.achievement,
        achievement_seq: r.achievement_seq,
        state: r.state,
        result: r.result,
        at: r.created_at,
        ...(r.finished_at !== null ? { finished_at: r.finished_at } : {}),
      })),
    };
  }
}
