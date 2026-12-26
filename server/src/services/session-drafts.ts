/**
 * 智能体替属主拟好、等他发的话。智能体用自己的 MCP 令牌放进来，他在那个会话的输入框里看到，改不改随他，点「发出」才送到节点，按他本人说的算。
 *
 * - 谁拟的照令牌认，自报的名字不看。它只能放、看自己放的、收回自己放的，这里没有替他发的口子。
 * - 看草稿、发草稿只有登录着的市场属主能做（routes/node-sessions.ts），和看会话、说话是同一道判断。
 * - 他看到的就是发出去的：看不见的字符（零宽、换方向、标签字符）一律不收，连着的空行并成一行。
 * - 三天没发的过期。结了、过期了再过三天，正文清掉；谁拟的、几时拟的、他发没发、改没改过一直留着。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import { fail, type JsonObject } from './node-delegate.ts';
import { isSessionId, type NodeSessionService } from './node-sessions.ts';
import type { A2aPeerService } from './a2a-peers.ts';
import { rosterSeatName } from './a2a-roster.ts';

const TEXT_MAX = 4000, DAY = 86_400_000, KEEP = 3 * DAY;
/** 一个智能体、所有智能体最多有这么多份在等 */
const MINE_MAX = 20, ALL_MAX = 200, LISTED = 50;
/** 带着哪个令牌来的（McpSess），一个席位一个会话。seat：拿席位短期令牌来的，是哪台宿主的哪个席位，用来写它的名字 */
interface Drafter { readonly id: number; readonly name: string; readonly seat?: string }
interface DraftRow {
  id: string; node: string; session: string; text: string; author: string; created_at: number; expires_at: number;
  state: 'waiting' | 'sent' | 'dropped' | 'withdrawn'; changed: number | null; own: number | null; closed_at: number | null; closed_by: string | null;
}
const refuse = (status: number, code: string, message: string): never => { throw new HttpError(status, message, { code }); };
/** 眼睛看不出来的：控制字符（换行、制表符除外）、格式类和别的不显示的（零宽、换方向、标签字符、变体选择符；表情用的那一个除外）、行分隔符、不成对的半个字 */
const HIDDEN = /(?![\n\t\uFE0F])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}]/u;

/** 智能体给的原话：该他看清楚的一个字不改，看不见的不收 */
function draftText(v: unknown): string {
  if (typeof v !== 'string') return refuse(400, 'session_draft_text_invalid', 'text 要是一段文字');
  const text = v.replace(/\r\n?/g, '\n').replace(/\n(?:[ \t]*\n){2,}/g, '\n\n').trim(), chars = [...text], hidden = chars.findIndex((c) => HIDDEN.test(c));
  if (!chars.length || chars.length > TEXT_MAX) return refuse(400, 'session_draft_text_invalid', `text 要 1 到 ${TEXT_MAX} 字，这段 ${chars.length} 字`);
  if (hidden >= 0) return refuse(400, 'session_draft_text_hidden', `第 ${hidden + 1} 个字是看不见的字符（U+${chars[hidden].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}），他看不到，不能放。去掉再放`);
  return text;
}

export class SessionDraftService extends Service {
  constructor(ctx: any) {
    super(ctx, 'sessionDrafts');
    this.sweep(Date.now());
  }

  private log(action: string, { id, node, session }: Pick<DraftRow, 'id' | 'node' | 'session'>, by: string): void {
    console.log(JSON.stringify({ source: 'session-drafts', action, id, node, session, by, at: new Date().toISOString() }));
  }
  /** 结了、过期了满三天的，正文不留 */
  private sweep(now: number): void {
    db.prepare(`UPDATE session_drafts SET text = '' WHERE text <> '' AND ((state = 'waiting' AND expires_at < ?) OR closed_at < ?)`).run(now - KEEP, now - KEEP);
  }

  // —— 智能体这边 ——

  /** 三个工具都从这里进（mcpInvokeTool 已经核过授权）。没有登记过的身份不行，网关关着也一样 */
  async call(tool: string, args: JsonObject, by: Drafter | null, origin: string): Promise<JsonObject> {
    if (!by) return refuse(403, 'session_draft_unregistered', '替属主拟话要带登记过的 MCP 令牌：市场要写明是谁拟的');
    return tool === 'session_draft_put' ? this.put(args, by, origin) : tool === 'session_draft_withdraw' ? this.withdraw(args, by) : this.mine(by);
  }

  private async put(args: JsonObject, by: Drafter, origin: string): Promise<JsonObject> {
    const text = draftText(args.text), at = String(args.node ?? ''), peers = this.ctx.get('a2aPeers') as A2aPeerService;
    const node = peers.byId(at) ?? peers.byRoot(/^https?:/.test(at) ? at : `http://${at}`);
    if (!node || node.status !== 'active') return refuse(404, 'session_draft_node_unknown', '没有登记这个节点：写会话页地址里 node= 后面的编号，或者它的地址（主机:端口）');
    const session = args.session;
    if (!isSessionId(session)) return refuse(400, 'session_draft_session_invalid', '会话编号写法不对：写全，会话页地址里 s= 后面的就是');
    const found = await (this.ctx.get('nodeSessions') as NodeSessionService).says(node.id, session, by.name);
    if (found === 'none') return refuse(404, 'session_draft_session_unknown', '那台上没有这个会话：编号要写全，归档了的也不行');
    if (found === 'mute') return refuse(409, 'session_draft_session_mute', '这个会话在市场里只能看，不能对它说话，放了也发不出去');
    const now = Date.now();
    this.sweep(now);
    // 没等到应答、又放一遍的同一句：还是原来那份
    const same = db.prepare(`SELECT id, expires_at FROM session_drafts WHERE mcp_session = ? AND node = ? AND session = ? AND text = ? AND state = 'waiting' AND expires_at > ?`)
      .get(by.id, node.id, session, text, now) as Pick<DraftRow, 'id' | 'expires_at'> | undefined;
    const { id, expires_at } = same ?? this.add({ node: node.id, session, text }, by, now);
    return {
      id, state: 'waiting', expires_at: new Date(expires_at).toISOString(), link: `${origin}/sessions?${new URLSearchParams({ node: node.id, s: session })}`,
      ...(found === 'unknown' ? { unchecked: '那台现在没应答，没核到有没有这个会话。编号写错的话他看不到这份草稿' } : {}),
    };
  }

  private add(ask: Pick<DraftRow, 'node' | 'session' | 'text'>, by: Drafter, now: number): Pick<DraftRow, 'id' | 'expires_at'> {
    const { total, mine } = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN mcp_session = ? THEN 1 ELSE 0 END), 0) AS mine FROM session_drafts WHERE state = 'waiting' AND expires_at > ?`)
      .get(by.id, now) as { total: number; mine: number };
    if (mine >= MINE_MAX || total >= ALL_MAX) return refuse(409, 'session_draft_too_many', mine >= MINE_MAX ? `你放的已经有 ${mine} 份在等他发，先收回用不着的` : '等他发的草稿太多了，过些时候再放');
    const row = { ...ask, id: 'draft_' + randomBytes(12).toString('hex'), expires_at: now + KEEP };
    db.prepare('INSERT INTO session_drafts (id, node, session, text, mcp_session, author, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.node, row.session, row.text, by.id, rosterSeatName(by.seat ?? '') || by.name, now, row.expires_at);
    this.log('put', row, `mcp:${by.name}`);
    return row;
  }

  private mine(by: Drafter): JsonObject {
    const now = Date.now();
    const rows = db.prepare('SELECT * FROM session_drafts WHERE mcp_session = ? ORDER BY created_at DESC, id LIMIT ?').all(by.id, LISTED) as unknown as DraftRow[];
    return { drafts: rows.map((r) => ({
      id: r.id, node: r.node, session: r.session, state: r.state === 'waiting' && r.expires_at <= now ? 'expired' : r.state, text: [...r.text].slice(0, 80).join(''),
      created_at: new Date(r.created_at).toISOString(), ...(r.closed_at ? { closed_at: new Date(r.closed_at).toISOString() } : {}),
      ...(r.state === 'sent' ? { changed: r.changed === 1, own: r.own === 1 } : {}),
    })) };
  }

  private withdraw(args: JsonObject, by: Drafter): JsonObject {
    const id = String(args.draft ?? ''), now = Date.now();
    const row = db.prepare('SELECT * FROM session_drafts WHERE id = ? AND mcp_session = ?').get(id, by.id) as unknown as DraftRow | undefined;
    if (!row) return refuse(404, 'session_draft_unknown', '你没有放过这份草稿');
    if (!this.close(row, 'withdrawn', `mcp:${by.name}`, now)) return refuse(409, 'session_draft_closed', '收不回来了：他已经发了、不用了，或者已经过期。用 session_draft_list 看是哪一种');
    return { id, state: 'withdrawn' };
  }

  private close(row: Pick<DraftRow, 'id' | 'node' | 'session'>, state: 'dropped' | 'withdrawn', by: string, now: number): boolean {
    const done = db.prepare(`UPDATE session_drafts SET state = ?, closed_at = ?, closed_by = ? WHERE id = ? AND state = 'waiting' AND expires_at > ?`).run(state, now, by, row.id, now).changes > 0;
    if (done) this.log(state, row, by);
    return done;
  }

  // —— 属主这边：是不是属主由路由先问过 nodeSessions ——

  /** 在等他发的，先放的在前 */
  waiting(): JsonObject {
    const rows = db.prepare(`SELECT id, node, session, author, text, created_at FROM session_drafts WHERE state = 'waiting' AND expires_at > ? ORDER BY created_at, id`).all(Date.now()) as unknown as DraftRow[];
    return { ok: true, drafts: rows.map((r) => ({ id: r.id, node: r.node, session: r.session, by: r.author, text: r.text, at: r.created_at })) };
  }

  /** 不用了；back 是点错了要回来 */
  decide(id: string, action: 'drop' | 'back', principal: string): UserResult<JsonObject> {
    const now = Date.now(), row = db.prepare('SELECT * FROM session_drafts WHERE id = ?').get(id) as unknown as DraftRow | undefined;
    const done = !!row && (action === 'drop' ? this.close(row, 'dropped', principal, now)
      : db.prepare(`UPDATE session_drafts SET state = 'waiting', closed_at = NULL, closed_by = NULL WHERE id = ? AND state = 'dropped' AND text <> '' AND expires_at > ?`).run(id, now).changes > 0);
    if (done && action === 'back') this.log('back', row, principal);
    return done ? { ok: true } : gone();
  }

  /** 他点了发出。先占住再送：两个标签页同时点、刚好被收回，只会成一个；没送成就放回去等他再点。只对会话编号：同一个会话，放草稿时写的和他打开时经过的可能是两个节点 */
  async send(ask: { id: string; node: string; session: string; text: string; own: boolean }, principal: string, run: () => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const now = Date.now();
    const took = db.prepare(`UPDATE session_drafts SET state = 'sent', closed_at = ?, closed_by = ?, changed = CASE WHEN text = ? THEN 0 ELSE 1 END, own = ?
      WHERE id = ? AND session = ? AND state = 'waiting' AND expires_at > ?`).run(now, principal, ask.text.trim(), ask.own ? 1 : 0, ask.id, ask.session, now).changes > 0;
    if (!took) return gone();
    let sent = false;
    try {
      const result = await run();
      sent = result.ok;
      return result;
    } finally {
      if (!sent) db.prepare(`UPDATE session_drafts SET state = 'waiting', closed_at = NULL, closed_by = NULL, changed = NULL, own = NULL WHERE id = ?`).run(ask.id);
      this.log(sent ? 'sent' : 'unsent', ask, principal);
    }
  }
}
const gone = () => fail(409, 'session_draft_gone', '这份草稿刚被收回，或者已经发了、过期了，这一下没有发出去。字还在，要发就再点一次。');
