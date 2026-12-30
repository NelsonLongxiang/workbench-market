/**
 * 智能体放给属主、等他点的两样东西，用自己的 MCP 令牌放进来：
 * - 替他拟好的一句话（text）：他在那个会话的输入框里看到，改不改随他，点「发出」才送到节点，按他本人说的算。
 * - 请他办的一件事（title）：他在首页「要你动手」里看到，写着做什么、建议、为什么、几点前、去哪点或者怎么做，下面是最多三个能点的回答。
 *   点哪个，哪一句就当他本人的话发进写着的那个会话；那个会话在市场里说不了话的，答复记在这一份上，放的人自己来读。
 *
 * - 登记过的智能体都能放，不用申请。请他办的事要写上推荐哪个（advice），一个会话同时最多两件：放的时候自己先想一遍，他打开首页也看得过来。
 * - 谁放的照令牌认，自报的名字不看。它只能放、看自己放的、收回自己放的，这里没有替他发、替他点的口子。
 * - 会话写命令行里看到的编号就行；在哪台市场自己找，每台问一遍有没有它。
 * - 看、发、点只有登录着的市场属主能做（routes/node-sessions.ts），和看会话、说话是同一道判断。
 * - 他看到的就是发出去的：点了发哪句，只认存着的这一份，不收页面传来的；看不见的字符（零宽、换方向、标签字符）一律不收，连着的空行并成一行。
 * - 点了发出去的那一句，末尾另起一行写着这张卡是谁放的：收话的会话看得出话是谁拟的。市场认得出的只有登记名，放的人是不是那个会话自己说不准，所以都写。算他本人说的才写「本人点的」：脚本点的、那台不认他本人的话的，不写。
 * - 三天没人理的过期，写了几点前的到点过期。结了、过期了再过三天，正文清掉；谁放的、几时放的、他发没发、点了哪个一直留着。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { safeLink } from '../bench-views.ts';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import { SPA_PAGE_SEGMENTS } from '../extensions.ts';
import { fail, type JsonObject } from './node-delegate.ts';
import { isSessionId, type NodeSessionService } from './node-sessions.ts';
import type { A2aPeerService, PeerRow } from './a2a-peers.ts';
import type { McpService } from './mcp.ts';
import type { OwnerChoiceService } from './owner-choices.ts';

const TEXT_MAX = 4000, DAY = 86_400_000, KEEP = 3 * DAY, BY_MAX = 30 * DAY;
/** 一个智能体、所有智能体最多有这么多份在等；请他办的事，一个会话最多这么多件 */
const MINE_MAX = 20, ALL_MAX = 200, ASKS_MAX = 2, LISTED = 50;
/** 带着哪个令牌来的（McpSess），一个席位一个会话。seat：拿席位短期令牌来的，是哪台宿主的哪个席位，用来写它的名字 */
interface Drafter { readonly id: number; readonly name: string; readonly seat?: string }
interface DraftRow {
  id: string; node: string; session: string; text: string; todo: string | null; author: string; created_at: number; expires_at: number;
  state: 'waiting' | 'sent' | 'dropped' | 'withdrawn'; changed: number | null; own: number | null; picked: string | null; delivered: number | null; closed_at: number | null; closed_by: string | null;
}
/** 请他办的一件事。answers 推荐的在最前，附着草稿的没有；by 是几点前（毫秒），没写就不给他看期限 */
export interface TodoAsk { title: string; advice?: string; why?: string; by?: number; link?: string; steps?: string[]; answers?: { label: string; text: string }[] }
const refuse = (status: number, code: string, message: string): never => { throw new HttpError(status, message, { code }); };
/** 眼睛看不出来的：控制字符（换行、制表符除外）、格式类和别的不显示的（零宽、换方向、标签字符、变体选择符；表情用的那一个除外）、行分隔符、不成对的半个字 */
const HIDDEN = /(?![\n\t\uFE0F])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}]/u;

/** 智能体写的字：看得见的一个字不改，看不见的不收。code 是代号的前半截 */
export function wordsFrom(v: unknown, name: string, max: number, code: string): string {
  if (typeof v !== 'string') return refuse(400, `${code}_invalid`, `${name} 要是一段文字`);
  const text = v.replace(/\r\n?/g, '\n').replace(/\n(?:[ \t]*\n){2,}/g, '\n\n').trim(), chars = [...text], hidden = chars.findIndex((c) => HIDDEN.test(c));
  if (!chars.length || chars.length > max) return refuse(400, `${code}_invalid`, `${name} 要 1 到 ${max} 字，这段 ${chars.length} 字`);
  if (hidden >= 0) return refuse(400, `${code}_hidden`, `${name} 第 ${hidden + 1} 个字是看不见的字符（U+${chars[hidden].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}），人看不到，不收。去掉再来`);
  return text;
}
const draftText = (v: unknown, name = 'text', max = TEXT_MAX): string => wordsFrom(v, name, max, 'session_draft_text');
/** 点了一个回答，发进会话的整句。单子上写着会发什么、真的发什么，都用这一处 */
const answered = (text: string, { author }: Pick<DraftRow, 'author'>, own: boolean): string => `${text}\n（首页卡片，${author.replace(/\s+/g, ' ').trim().replace(/\w$/, '$& ')}放的${own ? '，本人点的' : ''}）`;
/** 给他看的那一份：几个回答写的都是他点了会发出去的整句。own：那台认不认他本人的话 */
const shown = (r: Pick<DraftRow, 'author' | 'todo'>, own: boolean): TodoAsk => {
  const todo = JSON.parse(r.todo!) as TodoAsk;
  return todo.answers ? { ...todo, answers: todo.answers.map((a) => ({ ...a, text: answered(a.text, r, own) })) } : todo;
};
/** 智能体写的是哪个节点：会话页地址里 node= 后面的编号，或者它的主机:端口。停用了的不算 */
export function nodeAt(peers: A2aPeerService, v: unknown): PeerRow | undefined {
  const at = String(v ?? ''), node = peers.byId(at) ?? peers.byRoot(/^https?:/.test(at) ? at : `http://${at}`);
  return node?.status === 'active' ? node : undefined;
}
const WHERE = '写你自己的会话编号（session）。命令行里看得到：DSH 是 echo $DSH_SESSION_ID，Claude Code 是 echo $CLAUDE_CODE_SESSION_ID；别的抄会话页地址里 s= 后面的。在哪台不用写，市场自己找';
/** 智能体写的编号说的可能是哪几个会话。命令行里看到的可能少前面那一截，市场补上 */
function idsOf(v: unknown): string[] {
  const id = typeof v === 'string' ? v.trim() : '';
  if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return ['session-', 'claude-code:', 'antigravity:'].map((head) => head + id.toLowerCase());
  return isSessionId(id) ? [id] : refuse(400, 'session_draft_session_invalid', (id ? '会话编号写法不对，要写全。' : '') + WHERE);
}
/** 只有一行的：换行、连着的空格并成一个空格 */
const oneLine = (v: unknown, name: string, max: number): string => draftText(typeof v === 'string' ? v.replace(/\s+/g, ' ') : v, name, max);
const bad = (message: string): never => refuse(400, 'session_draft_todo_invalid', message);
/** 去哪点：外面的网址照全站同一条规矩（http/https、不带账号），市场自己的页面写站内地址 */
function placeOf(v: unknown): string {
  const at = oneLine(v, 'link', 2000), out = safeLink(at);
  if (out) return out.href;
  if (!/^\/(?![/\\])/.test(at)) return bad('link 要是 http(s) 的完整网址，或者市场里的页面（以一个 / 开头）');
  const { pathname, search, hash } = new URL(at, 'http://market.invalid');
  return pathname === '/' || SPA_PAGE_SEGMENTS.includes(pathname.split('/')[1]) ? pathname + search + hash : bad('link 写的不是市场里的页面');
}
/** 几点前：带时区的时间，以后的，最远 30 天 */
function untilOf(v: unknown, now: number): number {
  const at = typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
  if (!(at > now)) return bad('by 要是以后的时间，写上日期和时区，比如 2026-01-05T18:00:00+08:00');
  return at > now + BY_MAX ? bad('by 最远写到 30 天以后') : at;
}
const list = <T>(v: unknown, name: string, max: number, each: (x: unknown, at: string) => T): T[] =>
  (Array.isArray(v) && v.length >= 1 && v.length <= max ? v.map((x, i) => each(x, `${name} 第 ${i + 1} 个`)) : bad(`${name} 要 1 到 ${max} 个`));
const ABOUT = ['advice', 'why', 'by', 'link', 'steps', 'answers'] as const;
/** 请他办的一件事；没写 title 的就是一句话，null。没给回答的，给一个「办好了」：每一件都能当场了结 */
function todoOf(args: JsonObject, now: number): TodoAsk | null {
  const { title, text, advice, why, by, link, steps, answers } = args, given = ABOUT.filter((k) => args[k] !== undefined);
  if (title === undefined) return given.length ? bad(`${given.join('、')} 要和 title 一起给：先写请他做什么`) : null;
  // 当场退回去想一遍：多半自己就能定，比他看到以后再追问省一轮
  if (advice === undefined) return refuse(400, 'session_draft_advice_required', '先写你推荐哪个、为什么（advice、why）。能退回的事和只读能查到的，自己做完再报，不用问');
  if (text !== undefined && answers !== undefined) return bad('text 和 answers 只能给一样：拟好的话他改过再发，回答点了就发');
  const what = oneLine(title, 'title', 60);
  return {
    title: what, advice: oneLine(advice, 'advice', 200), ...(why !== undefined ? { why: oneLine(why, 'why', 300) } : {}),
    ...(by !== undefined ? { by: untilOf(by, now) } : {}), ...(link !== undefined ? { link: placeOf(link) } : {}),
    ...(steps !== undefined ? { steps: list(steps, 'steps', 5, (s, at) => oneLine(s, at, 200)) } : {}),
    ...(text !== undefined ? {} : { answers: answers === undefined ? [{ label: '办好了', text: '办好了：' + what }] : answersOf(answers) }),
  };
}
function answersOf(v: unknown): { label: string; text: string }[] {
  const all = list(v, 'answers', 3, (a, at) => {
    const { label, text } = (a && typeof a === 'object' && !Array.isArray(a) ? a : {}) as JsonObject, name = oneLine(label, at + '的 label', 12);
    const say = text === undefined ? name : oneLine(text, at + '的 text', 200);
    return say.startsWith('/') ? bad(`${at}是「/」开头的命令：点一下就发的不收命令，要他改目标就用 text 拟好那一句`) : { label: name, text: say };
  });
  return new Set(all.map((a) => a.label)).size === all.length ? all : bad('answers 的 label 不能一样：他分不出哪个是哪个');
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
    db.prepare(`UPDATE session_drafts SET text = '', todo = NULL WHERE (text <> '' OR todo IS NOT NULL) AND ((state = 'waiting' AND expires_at < ?) OR closed_at < ?)`).run(now - KEEP, now - KEEP);
  }

  // —— 智能体这边 ——

  /** 三个工具都从这里进。登记过的都能用，没有登记过的身份不行，网关关着也一样 */
  async call(tool: string, args: JsonObject, by: Drafter | null, origin: string): Promise<JsonObject> {
    if (!by) return refuse(403, 'session_draft_unregistered', '放给属主的东西要带登记过的 MCP 令牌：市场要写明是谁放的');
    return tool === 'session_draft_put' ? this.put(args, by, origin) : tool === 'session_draft_withdraw' ? this.withdraw(args, by) : this.mine(by);
  }

  /** 送进哪台的哪个会话。没写哪台的，登记着的每台问一遍谁那里有；写了的，那台没应答也照收 */
  private async place(args: JsonObject, by: Drafter): Promise<{ node: string; session: string; found: 'yes' | 'mute' | 'unknown' }> {
    const peers = this.ctx.get('a2aPeers') as A2aPeerService, sessions = this.ctx.get('nodeSessions') as NodeSessionService, ids = idsOf(args.session);
    const named = args.node === undefined ? undefined : nodeAt(peers, args.node) ?? refuse(404, 'session_draft_node_unknown', '没有登记这个节点。不写 node 就行，市场照会话编号自己找');
    const told = await Promise.all((named ? [named] : peers.list({ status: 'active' })).map(async ({ id, root_url }) => (
      { node: id, at: new URL(root_url).host, ...(await sessions.find(() => ({ principal: `mcp:${by.name}`, display_name: by.name }), id, ids)) })));
    // 两台都有的，给在这里说得了话的那台
    const hit = told.find((x) => x.found === 'yes') ?? told.find((x) => x.found === 'mute'), silent = told.filter((x) => x.found === 'unknown');
    if (hit) return { node: hit.node, session: hit.session!, found: hit.found as 'yes' | 'mute' };
    if (named && silent.length && ids.length === 1) return { node: named.id, session: ids[0], found: 'unknown' };
    return refuse(404, 'session_draft_session_unknown', `${named ? '那台上' : '登记着的节点上'}没有这个会话：编号要写全，归档了的也不行${silent.length ? `。${silent.map((x) => x.at).join('、')} 没应答，在那台上的话写上 node，编号写全再放` : ''}`);
  }

  private async put(args: JsonObject, by: Drafter, origin: string): Promise<JsonObject> {
    const asked = todoOf(args, Date.now()), text = asked?.answers ? '' : draftText(args.text), { node, session, found } = await this.place(args, by);
    if (found === 'mute' && text) return refuse(409, 'session_draft_session_mute', '这个会话在市场里只能看，不能对它说话，放了也发不出去。请他办事不用 text，用 title：他点了哪个回答，你用 session_draft_list 读');
    const now = Date.now(), todo = asked && JSON.stringify(asked);
    if (asked?.by && asked.by <= now) return bad('by 写的时间已经过了');
    this.sweep(now);
    // 没等到应答、又放一遍的同一份：还是原来那份
    const same = db.prepare(`SELECT id, expires_at FROM session_drafts WHERE mcp_session = ? AND node = ? AND session = ? AND text = ? AND COALESCE(todo, '') = ? AND state = 'waiting' AND expires_at > ?`)
      .get(by.id, node, session, text, todo ?? '', now) as Pick<DraftRow, 'id' | 'expires_at'> | undefined;
    const { id, expires_at } = same ?? this.add({ node, session, text, todo, expires_at: asked?.by ?? now + KEEP }, by, now);
    return {
      id, state: 'waiting', node, session, expires_at: new Date(expires_at).toISOString(), link: `${origin}/${asked?.answers ? '' : `sessions?${new URLSearchParams({ node, s: session })}`}`,
      ...(found === 'mute' ? { reply: '这个会话在市场里只能看：他点了哪个回答，记在这一份上，用 session_draft_list 读' } : {}),
      ...(found === 'unknown' ? { unchecked: '那台现在没应答，没核到有没有这个会话。编号写错的话，他的答复到不了' } : {}),
    };
  }

  private add(ask: Pick<DraftRow, 'node' | 'session' | 'text' | 'todo' | 'expires_at'>, by: Drafter, now: number): Pick<DraftRow, 'id' | 'expires_at'> {
    const { total, mine } = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN mcp_session = ? THEN 1 ELSE 0 END), 0) AS mine FROM session_drafts WHERE state = 'waiting' AND expires_at > ?`)
      .get(by.id, now) as { total: number; mine: number };
    if (mine >= MINE_MAX || total >= ALL_MAX) return refuse(409, 'session_draft_too_many', mine >= MINE_MAX ? `你放的已经有 ${mine} 份在等他点，先收回用不着的` : '等他点的太多了，过些时候再放');
    const asks = ask.todo ? db.prepare(`SELECT id, todo, mcp_session FROM session_drafts WHERE session = ? AND todo IS NOT NULL AND state = 'waiting' AND expires_at > ? ORDER BY created_at, id`)
      .all(ask.session, now) as unknown as (Pick<DraftRow, 'id' | 'todo'> & { mcp_session: number })[] : [];
    if (asks.length >= ASKS_MAX) {
      const own = asks.filter((r) => r.mcp_session === by.id).map((r) => `「${(JSON.parse(r.todo!) as TodoAsk).title}」（${r.id}）`);
      return refuse(409, 'session_draft_session_full', `这个会话已经有 ${asks.length} 件在等他点${own.length ? `，你放的是${own.join('、')}。先用 session_draft_withdraw 收回一件，再放这件` : '，都是别的智能体放的，等他点完再放'}`);
    }
    const row = { ...ask, id: 'draft_' + randomBytes(12).toString('hex') };
    db.prepare('INSERT INTO session_drafts (id, node, session, text, todo, mcp_session, author, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.node, row.session, row.text, row.todo, by.id, (this.ctx.get('mcp') as McpService).callerName(by), now, row.expires_at);
    this.log('put', row, `mcp:${by.name}`);
    return row;
  }

  private mine(by: Drafter): JsonObject {
    const now = Date.now();
    const rows = db.prepare('SELECT * FROM session_drafts WHERE mcp_session = ? ORDER BY created_at DESC, id LIMIT ?').all(by.id, LISTED) as unknown as DraftRow[];
    return { drafts: rows.map((r) => ({
      id: r.id, node: r.node, session: r.session, state: r.state === 'waiting' && r.expires_at <= now ? 'expired' : r.state,
      ...(r.todo ? { title: (JSON.parse(r.todo) as TodoAsk).title } : {}), ...(r.text ? { text: [...r.text].slice(0, 80).join('') } : {}),
      created_at: new Date(r.created_at).toISOString(), ...(r.closed_at ? { closed_at: new Date(r.closed_at).toISOString() } : {}),
      // 点了回答的：哪一个、送没送进那个会话。没送进去的，答复就在这里
      ...(r.state !== 'sent' ? {} : r.picked !== null ? { picked: r.picked, delivered: r.delivered === 1, own: r.own === 1 } : { changed: r.changed === 1, own: r.own === 1 }),
    })) };
  }

  private withdraw(args: JsonObject, by: Drafter): JsonObject {
    const id = String(args.draft ?? ''), now = Date.now();
    const row = db.prepare('SELECT * FROM session_drafts WHERE id = ? AND mcp_session = ?').get(id, by.id) as unknown as DraftRow | undefined;
    if (!row) return refuse(404, 'session_draft_unknown', '你没有放过这一份');
    if (!this.close(row, 'withdrawn', `mcp:${by.name}`, now)) return refuse(409, 'session_draft_closed', '收不回来了：他已经发了、不用了，或者已经过期。用 session_draft_list 看是哪一种');
    return { id, state: 'withdrawn' };
  }

  private close(row: Pick<DraftRow, 'id' | 'node' | 'session'>, state: 'dropped' | 'withdrawn', by: string, now: number): boolean {
    const done = db.prepare(`UPDATE session_drafts SET state = ?, closed_at = ?, closed_by = ? WHERE id = ? AND state = 'waiting' AND expires_at > ?`).run(state, now, by, row.id, now).changes > 0;
    if (done) this.log(state, row, by);
    return done;
  }

  // —— 属主这边：是不是属主由路由先问过 nodeSessions ——

  /** 在等他点的，先放的在前。todo：请他办的一件事；text 空着就是没附草稿 */
  async waiting(principal: string): Promise<JsonObject> {
    const rows = db.prepare(`SELECT id, node, session, author, text, todo, created_at FROM session_drafts WHERE state = 'waiting' AND expires_at > ? ORDER BY created_at, id`).all(Date.now()) as unknown as DraftRow[];
    const at = rows.some((r) => r.todo) ? await (this.ctx.get('nodeSessions') as NodeSessionService).nodes(principal) : undefined;
    const his = new Set(at?.ok ? (at.nodes as { id: string; voice?: boolean }[]).filter((n) => n.voice).map((n) => n.id) : []);
    return { ok: true, drafts: rows.map((r) => ({ id: r.id, node: r.node, session: r.session, by: r.author, text: r.text, at: r.created_at, ...(r.todo ? { todo: shown(r, his.has(r.node)) } : {}) })) };
  }

  /** 不用了；back 是点错了要回来 */
  decide(id: string, action: 'drop' | 'back', principal: string): UserResult<JsonObject> {
    const now = Date.now(), row = db.prepare('SELECT * FROM session_drafts WHERE id = ?').get(id) as unknown as DraftRow | undefined;
    const done = !!row && (action === 'drop' ? this.close(row, 'dropped', principal, now)
      : db.prepare(`UPDATE session_drafts SET state = 'waiting', closed_at = NULL, closed_by = NULL WHERE id = ? AND state = 'dropped' AND (text <> '' OR todo IS NOT NULL) AND expires_at > ?`).run(id, now).changes > 0);
    if (done && action === 'back') this.log('back', row, principal);
    if (done && row.todo) {
      const choices = this.ctx.get('ownerChoices') as OwnerChoiceService | undefined;
      if (action === 'drop') {
        try {
          const todo = JSON.parse(row.todo) as TodoAsk;
          const meta = (this.ctx.get('nodeSessions') as NodeSessionService | undefined)?.cachedSessionMeta(row.node, row.session);
          choices?.recordDraftTodo({
            principal,
            draftId: row.id,
            node: row.node,
            session: row.session,
            sessionName: meta?.name,
            harness: meta?.harness,
            author: row.author,
            todo,
            action: 'drop',
            delivered: 'dropped',
            atMs: now,
          });
        } catch { /* 留底失败不挡原操作 */ }
      } else {
        choices?.retractDraftDrop(principal, row.id);
      }
    }
    return done ? { ok: true } : gone();
  }

  /** 他点了发出。先占住再送：两个标签页同时点、刚好被收回，只会成一个；没送成就放回去等他再点。只对会话编号：同一个会话，放草稿时写的和他打开时经过的可能是两个节点 */
  async send(ask: { id: string; node: string; session: string; text: string; own: boolean }, principal: string, run: () => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const now = Date.now();
    const took = db.prepare(`UPDATE session_drafts SET state = 'sent', closed_at = ?, closed_by = ?, changed = CASE WHEN text = ? THEN 0 ELSE 1 END, own = ?
      WHERE id = ? AND session = ? AND text <> '' AND state = 'waiting' AND expires_at > ?`).run(now, principal, ask.text.trim(), ask.own ? 1 : 0, ask.id, ask.session, now).changes > 0;
    return took ? this.settle(ask, principal, run) : gone('字还在，要发就再点一次。');
  }

  /** 占住了，送出去。没送成就放回去等他再点 */
  private async settle(row: Pick<DraftRow, 'id' | 'node' | 'session'>, principal: string, run: () => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    let sent = false;
    try {
      const result = await run();
      sent = result.ok;
      return result;
    } finally {
      if (!sent) db.prepare(`UPDATE session_drafts SET state = 'waiting', closed_at = NULL, closed_by = NULL, changed = NULL, own = NULL, picked = NULL, delivered = NULL WHERE id = ?`).run(row.id);
      this.log(sent ? 'sent' : 'unsent', row, principal);
    }
  }

  /** 他点了一个回答。发哪句只认存着的这一份：先占住，再看那个会话说不说得了话。说得了的当他说的发进去；说不了的（只能看的、已经不在了的）答复就记在这一份上 */
  async pick(ask: { id: string; answer: number; own: boolean }, principal: string, say: (to: { node: string; session: string; text: string }) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const now = Date.now(), row = db.prepare(`SELECT * FROM session_drafts WHERE id = ? AND state = 'waiting' AND expires_at > ?`).get(ask.id, now) as unknown as DraftRow | undefined;
    const answers = row?.todo ? (JSON.parse(row.todo) as TodoAsk).answers : undefined;
    if (!row || !answers) return gone();
    const chosen = answers[ask.answer];
    if (!chosen) return fail(400, 'session_draft_answer_invalid', '没有这个回答');
    const took = db.prepare(`UPDATE session_drafts SET state = 'sent', closed_at = ?, closed_by = ?, changed = 0, own = ?, picked = ?, delivered = 1 WHERE id = ? AND state = 'waiting' AND expires_at > ?`)
      .run(now, principal, ask.own ? 1 : 0, chosen.label, row.id, now).changes > 0;
    if (!took) return gone();
    const sessions = this.ctx.get('nodeSessions') as NodeSessionService, { node, session } = row;
    const result = await this.settle(row, principal, async () => {
      const found = await sessions.says(() => sessions.permit(principal), node, session);
      if (found !== 'mute' && found !== 'none') return say({ node, session, text: answered(chosen.text, row, ask.own) });
      const no = sessions.permit(principal);
      if ('ok' in no) return no;
      db.prepare('UPDATE session_drafts SET delivered = 0 WHERE id = ?').run(row.id);
      return { ok: true, delivered: 'kept' };
    });
    if (result.ok && row.todo) {
      try {
        const todo = JSON.parse(row.todo) as TodoAsk;
        const meta = sessions.cachedSessionMeta(node, session);
        (this.ctx.get('ownerChoices') as OwnerChoiceService | undefined)?.recordDraftTodo({
          principal,
          draftId: row.id,
          node,
          session,
          sessionName: meta?.name,
          harness: meta?.harness,
          author: row.author,
          todo,
          action: 'pick',
          pickedIndex: ask.answer,
          delivered: result.delivered === 'kept' ? 'kept' : 'sent',
          atMs: now,
        });
      } catch { /* 留底失败不挡原操作 */ }
    }
    return result;
  }
}
const gone = (more = '') => fail(409, 'session_draft_gone', `这一份刚被收回，或者已经办了、过期了，这一下没有发出去。${more}`);
