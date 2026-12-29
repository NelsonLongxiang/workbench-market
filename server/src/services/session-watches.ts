/**
 * 会话「帮我盯」（按节点＋会话全号一行）：属主打开后，统筹等智能体定时巡看、按需接续。
 *
 * - 只有启用的市场属主本人能开关（经 NodeSessionService.permit 核验；路由层另核登录本人与同源亲手点）。
 * - 智能体（登记过的 MCP 令牌）只能读开启名单（listActive）、写「看过」记录（note）；关掉以后写入一律 409 拒绝。
 * - 会话不在清单里、那台机器读不到时，开关原样留着，不自动关。
 * - 所有时间由代码传入（毫秒），SQL 只用 SQLite 与 PostgreSQL 共认写法。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import type { A2aPeerService } from './a2a-peers.ts';
import { fail, type JsonObject } from './node-delegate.ts';
import type { NodeSessionService } from './node-sessions.ts';
import { noSecrets } from './session-agents.ts';
import { wordsFrom } from './session-drafts.ts';

const ACTION_MAX = 120;
const MAX_EPOCH_MS = 8_640_000_000_000_000;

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
}

export interface WatchListItem extends WatchView {
  node: string;
  session: string;
}

function toWatchView(r: WatchRow): WatchView {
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
  };
}

/** 规范化「做了什么」：合并空白为单行，去不可见字符，限制 1..120 字，遮住疑似令牌/密钥 */
export function cleanWatchAction(v: unknown): string {
  const flat = typeof v === 'string' ? v.replace(/\s+/g, ' ') : v;
  const clean = wordsFrom(flat, 'action', ACTION_MAX, 'session_watch_action');
  const safe = noSecrets(clean);
  const chars = [...safe];
  return chars.length > ACTION_MAX ? chars.slice(0, ACTION_MAX).join('') : safe;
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
  }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get peers(): A2aPeerService { return this.ctx.get('a2aPeers') as A2aPeerService; }

  private audit(by: string, node: string, session: string, action: string, at: number): void {
    console.log(JSON.stringify({ source: 'session-watches', by, node, session, action, at: new Date(at).toISOString() }));
  }

  /** 某节点上当前开着「帮我盯」的会话，供会话清单附带 watch 字段（未开的条目不带） */
  activeForNode(node: string): Map<string, WatchView> {
    const rows = db.prepare(
      'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND enabled = 1',
    ).all(node) as unknown as WatchRow[];
    return new Map(rows.map((r) => [r.session, toWatchView(r)]));
  }

  /** 智能体读取当前开着的「帮我盯」名单（含暂不可达节点与三天未动会话） */
  listActive(node?: string): WatchListItem[] {
    const rows = (node
      ? db.prepare(
        'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND enabled = 1 ORDER BY updated_at DESC, node, session',
      ).all(node)
      : db.prepare(
        'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE enabled = 1 ORDER BY updated_at DESC, node, session',
      ).all()) as unknown as WatchRow[];
    return rows.map((r) => ({ node: r.node, session: r.session, ...toWatchView(r) }));
  }

  /** 属主本人开关「帮我盯」；开着时再开幂等保留原记录，关后再开清空上次看过与说话记录 */
  set(principal: string, node: string, session: string, enabled: boolean, now = Date.now()): UserResult<JsonObject> {
    const may = this.sessions.permit(principal);
    if ('ok' in may) return may;
    const existing = db.prepare(
      'SELECT node, session, enabled, enabled_by, enabled_at, last_checked_by, last_checked_at, last_action, next_check_at, last_said_by, last_said_at, updated_at FROM session_watches WHERE node = ? AND session = ?',
    ).get(node, session) as WatchRow | undefined;
    if (enabled) {
      const peer = this.peers.byId(node);
      if (!peer || peer.status !== 'active') return fail(404, 'node_session_node_unknown', '没有登记这个节点');
      if (existing && existing.enabled === 1) {
        return { ok: true, watch: toWatchView(existing) as unknown as JsonObject };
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
      return { ok: true, watch: { enabled: true, enabled_by: principal, enabled_at: now } };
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
    return { node: row.node, session: row.session, ...toWatchView(row) };
  }
}
