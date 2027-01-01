/**
 * 智能体用自己的名字进市场的「会话」：看清单、读一个会话、对它说一句（三个 MCP 工具，session-agent-mcp-tools.ts）。
 * 没有这几个的时候，它们只能借属主登录着的浏览器去做：权限是全的，也分不出是谁说的。
 *
 * - 是谁照令牌认，自报的名字不看。登记和授予每次等过节点以后都现查：刚被收回的，内容不交出去，话不再发。
 * - 说的话在节点上记成代办，写明「<名字>（智能体）」，从不算属主本人说的；改目标的命令不发。停会话、重置、换模型、看文件、答选择题都没有口子。
 * - 别的电脑上开着的窗口只收属主本人的话。属主给哪个会话打开了开关，指定的那一个智能体才说得进去，也撤得回自己排着的（session-lets.ts）。
 * - 每一句先记一笔再发（session_says）：谁、几时、对哪个会话、原话、送到没有。只有属主看得到，原话留三十天。
 * - 没等到节点答复的，不知道送到没有。照原样再说一遍，用的还是那一个编号：节点记得住十分钟，不会送两遍。
 * - 会话里什么都可能打印出来。认得出样子的令牌、私钥、密码先遮住再交出去，免得从一个会话流到另一个。
 * - 看到的不在市场留底：应答从最新的往前装，装满为止，装不下的留给下一页；一条太长的，点它的 seq 一段段读全。再大，市场就会改成存一份、只给引用（mcp-result-limits.ts）。
 */
import { randomBytes } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { db } from '../db.ts';
import { HttpError } from '../errors.ts';
import type { A2aPeerService, PeerRow } from './a2a-peers.ts';
import type { McpService } from './mcp.ts';
import { fail, object, type JsonObject } from './node-delegate.ts';
import { isSessionId, type Actor, type NodeSessionService } from './node-sessions.ts';
import type { OwnerDeputyService } from './owner-deputy.ts';
import type { SessionLetsService } from './session-lets.ts';
import { SESSION_ID, type SessionOperation } from './seat-sessions.ts';
import { nodeAt, wordsFrom } from './session-drafts.ts';
import { cleanWatchAchievement, WATCH_ADD_ROUNDS_DAILY_MAX, WATCH_ADD_ROUNDS_DELTA, WATCH_ADD_ROUNDS_TEXT, type SessionWatchService } from './session-watches.ts';
import { MAX_PLACE } from './session-page.ts';

const TEN_MINUTES = 10 * 60_000, KEEP = 30 * 86_400_000;
/** 一个登记十分钟里最多说这么多句：绕着圈互相说话的停得下来 */
const SAY_MAX = 30;
/** 照原样再说一遍算同一句的时限，比节点记编号的十分钟短一点 */
const AGAIN = 9 * 60_000;
const LISTED = 100;
/** 一次应答最多装这么多字节 */
const ANSWER_MAX = 56 * 1024;
/** 读全文时节点一次最多给一段这么长；一条最多读这么长，再长的只有工具的结果 */
const PIECE = 4000, WHOLE_MAX = 60_000;
/** 清单里这么久没动过的只写有几个 */
const QUIET = 3 * 86_400_000;

/** 带着哪个令牌来的（McpSess） */
interface Caller { readonly id: number; readonly name: string; readonly seat?: string }
interface SayRow { id: string; author: string; node: string; session: string; how: 'steer' | 'queue'; text: string; created_at: number; state: 'unknown' | 'sent' | 'refused'; result: string }
const refuse = (status: number, code: string, message: string): never => { throw new HttpError(status, message, { code }); };
const passOn = (no: UserFailure): never => refuse(no.status, no.code, no.error);

const SECRET = new RegExp([
  String.raw`\b(?:dshod_|sk-|gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|AKIA|AIza)[\w-]{12,}`,
  String.raw`\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}`,
  String.raw`\bBearer\s{1,3}[\w.~+/=-]{16,}`,
  String.raw`-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[^-]*(?:-----END [A-Z ]{0,30}PRIVATE KEY-----)?`,
  String.raw`(?<=(?:password|passwd|secret|token|api[_-]?key|密码|口令|令牌|密钥)["']?\s{0,3}[:=：]\s{0,3}["']?)[^\s"',;)\u0080-\uffff]{8,}`,
].join('|'), 'gi');
/** 像令牌、私钥的，写在「密码：」后面的，都遮住 */
export const noSecrets = (text: string): string => text.replace(SECRET, '［遮住了］');

const iso = (ms: unknown): string | undefined => (typeof ms === 'number' ? new Date(ms).toISOString() : undefined);
/** 从前往后装，装满为止；一条就装不下的也给这一条 */
export function fitting<T>(all: readonly T[]): T[] {
  let left = ANSWER_MAX;
  const end = all.findIndex((x, n) => (left -= Buffer.byteLength(JSON.stringify(x), 'utf8') + 1) < 0 && n > 0);
  return end < 0 ? [...all] : all.slice(0, end);
}
/** 清单上的一行，照会话页那一行收成智能体用得着的几样。lent：属主的开关指定的就是它 */
function lineOf(r: JsonObject, lent: boolean): JsonObject {
  const { said, machine, waiting = [], permits, dialog_since: box } = r as { said?: { text: string; at?: number }; machine?: { id?: string; name?: string; seen_at?: number }; waiting?: { what: string }[]; permits?: unknown[]; dialog_since?: number };
  const own = SESSION_ID.test(String(r.id)), can = r.can as string[], { id: _, ...goal } = object(r.goal) ? r.goal : {};
  // 动手前问的是什么命令、改哪几个文件，只有属主看得到；这里只写它在等
  const waits = [...waiting.map((w) => noSecrets(w.what)), ...(permits ? [`等属主批它要做的 ${permits.length} 步`] : []), ...(box ? [`它的窗口里弹着一个框，等属主到那台上去点，${iso(box)} 弹出来的`] : [])];
  return {
    id: r.id, name: noSecrets(String(r.name)), ...(own ? {} : { harness: r.harness, machine: machine?.name ?? machine?.id, reported_at: iso(machine?.seen_at) }),
    state: r.state, why: r.why, failed: r.failed, goal: r.goal ? goal : undefined, queued: r.queued, ...(waits.length ? { waiting: waits } : {}),
    ...(said ? { said: noSecrets([...said.text].slice(0, 120).join('')), said_at: iso(said.at) } : {}), at: iso(r.at),
    // 别的机器报来的，就算说得了话，那台也只收属主本人的；他给这个会话打开了开关的，指定的那一个也说得进去
    ...(can.includes('read') ? {} : { read: false }), ...(can.includes('say') && (own || (lent && object(r.lets) && r.lets.on === true)) ? {} : { say: false }),
    ...(r.watch ? { watch: r.watch } : {}),
  };
}
/** 会话里的一件事：谁说的、说了什么；要过程的还有调了什么。它想的不给 */
function messageOf(e: JsonObject): JsonObject {
  const blocks = e.content as { type: string; text?: string; name?: string; arguments?: string; cut?: boolean }[];
  const words = blocks.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join('\n'), calls = blocks.filter((b) => b.type === 'tool-call');
  return {
    seq: e.seq, at: iso(e.time), by: e.type === 'assistant/message' ? 'session' : e.type === 'tool/result' ? 'tool' : e.from ?? 'user', speaker: e.speaker,
    ...(words ? { text: noSecrets(words) } : {}), ...(calls.length ? { calls: calls.map((c) => ({ tool: c.name, input: noSecrets(c.arguments ?? '') })) } : {}),
    failed: e.failed, steps: e.steps, ...(blocks.some((b) => b.cut && b.type !== 'reasoning') ? { cut: true } : {}),
  };
}

export class SessionAgentService extends Service {
  constructor(ctx: any) {
    super(ctx, 'sessionAgents');
    this.sweep(Date.now());
  }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get watches(): SessionWatchService { return this.ctx.get('sessionWatches') as SessionWatchService; }
  private get ownerDeputy(): OwnerDeputyService { return this.ctx.get('ownerDeputy') as OwnerDeputyService; }
  private get lets(): SessionLetsService { return this.ctx.get('sessionLets') as SessionLetsService; }
  private sweep(now: number): void { db.prepare(`UPDATE session_says SET text = '' WHERE text <> '' AND created_at < ?`).run(now - KEEP); }

  /** 会话侧智能体工具都从这里进（mcpInvokeTool 已经核过授权）。没有登记过的身份不行，网关关着也一样 */
  async call(tool: string, args: JsonObject, by: Caller | null): Promise<JsonObject> {
    if (!by) return refuse(403, 'session_agent_unregistered', '看会话、对会话说话要带登记过的 MCP 令牌：市场要写明是谁');
    const mcp = this.ctx.get('mcp') as McpService, author = mcp.callerName(by);
    const who = (): Actor | UserFailure => {
      const now = mcp.sessionActiveByName(by.name);
      return now?.id === by.id && (JSON.parse(now.grants) as unknown[]).includes(tool) ? { principal: `mcp:${by.name}`, display_name: `${[...author].slice(0, 27).join('')}（智能体）` }
        : fail(403, 'session_agent_revoked', '你的登记，或者给你的这一项，刚被收回');
    };
    if (tool === 'session_watch_list') return this.watchList(args, who);
    if (tool === 'session_watch_note') return this.watchNote(args, author, who);
    if (tool === 'session_watch_add_rounds') return this.watchAddRounds(args, by, author, who);
    return tool === 'session_say' ? this.say(args, by, author, who) : tool === 'session_read' ? this.read(args, by, who) : this.list(args, by, who);
  }

  private nodeOf(v: unknown): PeerRow {
    return nodeAt(this.ctx.get('a2aPeers') as A2aPeerService, v) ?? refuse(404, 'session_agent_node_unknown', '没有登记这个节点：照 session_list 里的 node 写，或者写它的主机:端口');
  }
  private target(args: JsonObject): { node: string; session: string } {
    const node = this.nodeOf(args.node).id, { session } = args;
    return isSessionId(session) ? { node, session } : refuse(400, 'session_agent_session_invalid', '会话编号写法不对：照 session_list 里的 id 写全');
  }

  /** 读「帮我盯」名单：只读，不能开关 */
  private watchList(args: JsonObject, who: () => Actor | UserFailure): JsonObject {
    const may = who();
    if ('ok' in may) return passOn(may);
    for (const k of Object.keys(args)) {
      if (k === 'enabled') return refuse(403, 'session_watch_toggle_forbidden', '智能体不能替属主开关「帮我盯」，只能读名单与写看过记录');
      if (k !== 'node') return refuse(400, 'session_watch_args_invalid', `不支持参数：${k}`);
    }
    let nodeId: string | undefined;
    if (args.node !== undefined) {
      const raw = String(args.node ?? '');
      const peers = this.ctx.get('a2aPeers') as A2aPeerService;
      nodeId = nodeAt(peers, raw)?.id ?? (/^peer_[0-9a-f]{1,59}$/.test(raw) ? raw : undefined);
      if (!nodeId) return refuse(404, 'session_agent_node_unknown', '没有登记这个节点：照 session_list 里的 node 写，或者写它的主机:端口');
    }
    return { watches: this.watches.listActive(nodeId) };
  }

  /** 写「看过」记录（可选 said: true 同步记最后一次谁替他说的话、几点）：仅对已打开的会话生效，不能替属主开关，也不能自报谁看的/谁说的 */
  private watchNote(args: JsonObject, author: string, who: () => Actor | UserFailure): JsonObject {
    const may = who();
    if ('ok' in may) return passOn(may);
    const allowed = new Set(['node', 'session', 'action', 'next_check_at', 'said']);
    for (const k of Object.keys(args)) {
      if (k === 'enabled') return refuse(403, 'session_watch_toggle_forbidden', '智能体不能替属主开关「帮我盯」，只能写看过记录');
      if (!allowed.has(k)) return refuse(400, 'session_watch_args_invalid', `不支持参数：${k}`);
    }
    const rawNode = String(args.node ?? '');
    const peers = this.ctx.get('a2aPeers') as A2aPeerService;
    const nodeId = nodeAt(peers, rawNode)?.id ?? (/^peer_[0-9a-f]{1,59}$/.test(rawNode) && peers.byId(rawNode) ? rawNode : undefined);
    if (!nodeId) return refuse(404, 'session_agent_node_unknown', '没有登记这个节点：照 session_list 里的 node 写，或者写它的主机:端口');
    if (!isSessionId(args.session)) return refuse(400, 'session_agent_session_invalid', '会话编号写法不对：照 session_list 里的 id 写全');
    const watch = this.watches.note(author, nodeId, args.session, args.action, args.next_check_at, args.said);
    return { ok: true, watch };
  }

  /**
   * 替属主给「帮我盯」的 DSH 会话加 20 轮：
   * - 参数严格仅收 node、session、achievement（≤120 字）、achievement_seq（非负整数）；拒绝正文、轮数、说话人、开关等任何多余字段；
   * - 送出去的话固定由服务端写死（WATCH_ADD_ROUNDS_TEXT）；
   * - 逐道现查：调用者授权、开关开着且是有效属主本人开的、节点已开通代办发话、目标确因轮数用完停下、achievement_seq 确是该会话自己说的新成果且晚于上次加轮、北京时间当天不到 3 次；
   * - 先在 BEGIN IMMEDIATE 事务里占名额再发；结果不明（502/504/异常）按占用算且不重送；两个并发请求只成一个。
   */
  private async watchAddRounds(args: JsonObject, by: Caller, author: string, who: () => Actor | UserFailure): Promise<JsonObject> {
    const checkCaller = (): void => {
      const may = who();
      if ('ok' in may) passOn(may);
    };
    checkCaller();
    const forbiddenTextKeys = new Set(['text', 'message', 'prompt', 'body', 'content', 'rounds', 'delta', 'count', 'speaker', 'via', 'by', 'author']);
    const allowed = new Set(['node', 'session', 'achievement', 'achievement_seq']);
    for (const k of Object.keys(args)) {
      if (k === 'enabled') return refuse(403, 'session_watch_toggle_forbidden', '智能体不能替属主开关「帮我盯」');
      if (forbiddenTextKeys.has(k)) return refuse(400, 'session_watch_rounds_text_forbidden', '加轮话术和轮数由服务端写死，不收智能体传入正文、轮数或说话人');
      if (!allowed.has(k)) return refuse(400, 'session_watch_args_invalid', `不支持参数：${k}`);
    }
    const { node, session } = this.target(args);
    if (!SESSION_ID.test(session)) {
      return refuse(409, 'session_watch_rounds_dsh_only', '只有节点自己的 DSH 会话支持替属主加轮数，外部窗口不支持');
    }
    const achievement = cleanWatchAchievement(args.achievement);
    const seq = args.achievement_seq;
    if (!Number.isSafeInteger(seq) || (seq as number) < 0 || (seq as number) >= MAX_PLACE) {
      return refuse(400, 'session_watch_achievement_seq_invalid', 'achievement_seq 须为非负整数（照 session_read 里的 seq 写）');
    }
    const achievementSeq = seq as number;

    // 预检本地门禁（开关开着且是有效属主本人开的、未并发占中、成果序号晚于上次、北京时间当天不到 3 次）
    const pre = this.watches.precheckRoundAdd(node, session, achievementSeq);

    // 核节点名片与代办发话授权（不占名额）
    const reached = await this.sessions.reach(who, node);
    if ('ok' in reached) return passOn(reached);
    const hasDeputy = await this.ownerDeputy.holds(reached.peer, pre.owner.principal);
    if (!hasDeputy) {
      return refuse(409, 'owner_deputy_not_paired', '这个节点还没开通「代办加轮」授权，请属主在会话页开通后再试');
    }

    // 现查节点上的会话清单：必须是目标因轮数用完（round-limit）而停下，且未在运行
    const listed = await this.sessions.sessions(`mcp:${by.name}`, node, who);
    if (!listed.ok) return passOn(listed);
    const row = (listed.sessions as JsonObject[]).find((r) => String(r.id) === session);
    if (!row) {
      return refuse(404, 'session_watch_rounds_session_missing', '节点上找不到这个会话，不能加轮');
    }
    const goal = object(row.goal) ? row.goal : undefined;
    if (row.state === 'working' || !goal || goal.state !== 'stopped' || goal.why !== 'round-limit') {
      return refuse(409, 'session_watch_rounds_not_round_limit', '这个会话当前不是因为目标轮数用完而停下的，不能加轮');
    }

    // 现查节点上的成果消息：必须存在于这个会话、是会话自己说的（assistant/message）且带非空正文
    const evPage = await this.sessions.act(
      `mcp:${by.name}`,
      node,
      session,
      { kind: 'read', said: false, steps: true, page: { before: achievementSeq + 1, limit: 1, chars: 400 } },
      who,
    );
    if (!evPage.ok) return passOn(evPage);
    const ev = (evPage.events as JsonObject[]).find((x) => x.seq === achievementSeq);
    if (!ev) {
      return refuse(404, 'session_watch_rounds_achievement_not_found', '这个会话里找不到这条成果消息（seq 不存在）');
    }
    if (ev.type !== 'assistant/message') {
      return refuse(409, 'session_watch_rounds_achievement_not_session', '成果消息必须是会话自己说的话，不能用人或工具的消息');
    }
    const blocks = Array.isArray(ev.content) ? ev.content as { type?: string; text?: string }[] : [];
    if (!blocks.some((b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim().length > 0)) {
      return refuse(409, 'session_watch_rounds_achievement_empty', '这条成果消息没有可核对的文字内容，不能作为新成果');
    }

    // 读当前会话最新 seq 作为本次加轮基线，防止事后拿加轮前就已存在的旧消息冒充新成果
    const latestPage = await this.sessions.act(
      `mcp:${by.name}`,
      node,
      session,
      { kind: 'read', said: false, steps: true, page: { limit: 1, chars: 100 } },
      who,
    );
    if (!latestPage.ok) return passOn(latestPage);
    const latestEv = (latestPage.events as JsonObject[]).at(-1);
    const newestSeq = latestEv && Number.isSafeInteger(latestEv.seq) ? Number(latestEv.seq) : achievementSeq;
    const baselineSeq = Math.max(achievementSeq, newestSeq);

    // 原子占名额（BEGIN IMMEDIATE 内复核调用者、开关、有效属主、并发锁、成果序号与当天 3 次上限）
    const slot = this.watches.reserveRoundAdd({
      mcpSession: by.id,
      author,
      node,
      session,
      achievement,
      achievementSeq,
      baselineSeq,
      checkCaller,
    });

    // 发送前经 OwnerDeputyService（内含 outboundOff 与属主/节点复核）用固定正文送出，绝不重送
    let sent: UserResult<JsonObject>;
    try {
      sent = await this.ownerDeputy.prompt(
        reached.peer,
        slot.owner,
        { principal: `mcp:${by.name}`, display_name: author },
        { session, mode: 'queue', text: WATCH_ADD_ROUNDS_TEXT, requestId: slot.id },
      );
    } catch {
      this.watches.finishRoundAdd(slot.id, 'unknown', 'send_error');
      return refuse(502, 'session_watch_rounds_unknown', `没等到那台的答复，不知道这 ${WATCH_ADD_ROUNDS_DELTA} 轮送到没有；已占今天第 ${slot.daySeq} 次名额且不自动重送，请先用 session_read 查看。`);
    }

    if (!sent.ok) {
      // 502 / 503 / 504（且非 outbound_off）结果不明：按占用算，不重送；明确 4xx 或 outbound_off 确认未送出，释放名额但留痕
      const uncertain = (sent.status === 502 || sent.status === 504 || (sent.status === 503 && sent.code !== 'outbound_off'));
      if (uncertain) {
        this.watches.finishRoundAdd(slot.id, 'unknown', sent.code || 'unknown');
        return refuse(sent.status, 'session_watch_rounds_unknown', `没等到那台的答复，不知道这 ${WATCH_ADD_ROUNDS_DELTA} 轮送到没有；已占今天第 ${slot.daySeq} 次名额且不自动重送，请先用 session_read 查看。`);
      }
      this.watches.finishRoundAdd(slot.id, 'refused', sent.code || 'refused');
      return passOn(sent);
    }

    const delivered = sent.woken ? 'woken' : String(sent.delivered ?? 'queued');
    this.watches.finishRoundAdd(slot.id, 'sent', delivered);
    return {
      ok: true,
      id: slot.id,
      node,
      session,
      rounds: WATCH_ADD_ROUNDS_DELTA,
      day_key: slot.dayKey,
      day_seq: slot.daySeq,
      rounds_added_today: slot.daySeq,
      rounds_daily_limit: WATCH_ADD_ROUNDS_DAILY_MAX,
      delivered,
      state: 'sent',
      achievement,
      achievement_seq: achievementSeq,
    };
  }

  private async list({ node, find }: JsonObject, by: Caller, who: () => Actor | UserFailure): Promise<JsonObject> {
    const want = find === undefined ? '' : wordsFrom(find, 'find', 60, 'session_agent_find').toLowerCase();
    const peers = node === undefined ? (this.ctx.get('a2aPeers') as A2aPeerService).list({ status: 'active' }) : [this.nodeOf(node)];
    const read = await Promise.all(peers.map(async (peer) => {
      const at = { node: peer.id, address: new URL(peer.root_url).host }, r = await this.sessions.sessions(`mcp:${by.name}`, peer.id, who);
      if (!r.ok) return node === undefined && r.code !== 'session_agent_revoked' ? { at: { ...at, error: r.error } } : passOn(r);
      return { at: { ...at, ...(r.truncated ? { truncated: true } : {}) }, lines: (r.sessions as JsonObject[]).map((row) => lineOf(row, this.lets.named === by.name)).filter((l) => [l.id, l.name, l.machine].some((x) => String(x ?? '').toLowerCase().includes(want))) };
    }));
    const since = new Date(Date.now() - QUIET).toISOString(), late = (l: JsonObject): string => String(l.at ?? '');
    const all = read.flatMap(({ lines = [] }) => lines).sort((a, b) => late(b).localeCompare(late(a), 'en'));
    const shown = new Set(fitting(all.filter((l) => want || l.waiting || l.state === 'working' || late(l) > since)));
    return { nodes: read.map(({ at, lines }) => {
      if (!lines) return at;
      const sessions = all.filter((l) => shown.has(l) && lines.includes(l));
      return { ...at, sessions, ...(sessions.length < lines.length ? { older: lines.length - sessions.length } : {}) };
    }) };
  }

  private async read(args: JsonObject, by: Caller, who: () => Actor | UserFailure): Promise<JsonObject> {
    const { node, session } = this.target(args), { before, limit = 20, steps = false, seq, from } = args;
    const whole = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
    if (seq !== undefined || from !== undefined) {
      if (!whole(seq, 0, MAX_PLACE - 1) || !whole(from ?? 0, 0, MAX_PLACE)) return refuse(400, 'session_agent_page_invalid', 'seq 照应答里那一条的写，from 写上一段应答里的 next');
      if (before !== undefined || args.limit !== undefined || typeof steps !== 'boolean') return refuse(400, 'session_agent_page_invalid', '读一条的全文只写 seq、from、steps，不和 before、limit 一起用');
      return this.whole(seq, (from ?? 0) as number, { kind: 'read', said: !steps, steps: true }, (op) => this.sessions.act(`mcp:${by.name}`, node, session, op, who));
    }
    if (before !== undefined && !whole(before, 0, MAX_PLACE)) return refuse(400, 'session_agent_page_invalid', 'before 写上一页应答里的 next');
    if (!whole(limit, 1, 50)) return refuse(400, 'session_agent_page_invalid', 'limit 是 1 到 50 的整数');
    if (typeof steps !== 'boolean') return refuse(400, 'session_agent_page_invalid', 'steps 是 true 或 false');
    const r = await this.sessions.act(`mcp:${by.name}`, node, session, { kind: 'read', said: !steps, steps: true, page: { before, limit, chars: steps ? 1500 : 4000 } }, who);
    if (!r.ok) return passOn(r);
    const all = (r.events as JsonObject[]).map(messageOf).filter((m) => m.text || m.calls || m.by === 'tool'), messages = fitting([...all].reverse()).reverse();
    const next = messages.length < all.length ? messages[0].seq : r.next;
    return { messages, ...(next === undefined ? {} : { next }) };
  }

  /** 一条从头读到尾。节点一次给一段，都接上了再遮：令牌断在两段中间也认得出来。一次应答装不下的，剩下的从 next 接着读 */
  private async whole(seq: number, from: number, op: { kind: 'read'; said: boolean; steps: true }, act: (op: SessionOperation) => Promise<UserResult<JsonObject>>): Promise<JsonObject> {
    const texts: string[] = [];
    let head: JsonObject | undefined, total = 1, cut = false;
    for (let skip = 0; skip < Math.min(total, WHOLE_MAX); skip += PIECE) {
      const r = await act({ ...op, page: { before: seq + 1, limit: 1, chars: PIECE, skip } });
      if (!r.ok) return passOn(r);
      const e = (r.events as JsonObject[]).find((x) => x.seq === seq);
      if (!e) return refuse(404, 'session_agent_message_unknown', '没有这一条：seq 照应答里那一条的写；调了什么、回了什么的那几条还要写上 steps');
      const blocks = (e.content as { type: string; text?: string; name?: string; arguments?: string; cut?: boolean; total?: number }[]).filter((b) => b.type !== 'reasoning');
      blocks.forEach((b, n) => { texts[n] = (texts[n] ?? (b.type === 'tool-call' ? `${b.name} ` : '')) + (b.text ?? b.arguments ?? ''); total = Math.max(total, b.total ?? 0); });
      cut = blocks.some((b) => b.cut);
      head ??= e;
    }
    const all = noSecrets(texts.filter(Boolean).join('\n')), most = ANSWER_MAX - 1024;
    if (from > 0 && from >= all.length) return refuse(400, 'session_agent_page_invalid', '这一条没有这么长：from 写上一段应答里的 next');
    let part = all.slice(from);
    for (let size = 0; (size = Buffer.byteLength(JSON.stringify(part), 'utf8')) > most;) part = part.slice(0, Math.floor(part.length * most / size * 0.99));
    if (from + part.length < all.length) part = part.replace(/[\uD800-\uDBFF]$/, '');
    const next = from + part.length, { calls: _calls, steps: _steps, cut: _cut, ...message } = messageOf(head!);
    return { messages: [{ ...message, text: part, ...(next === all.length && cut ? { cut: true } : {}) }], ...(next < all.length ? { next } : {}) };
  }

  private async say(args: JsonObject, by: Caller, author: string, who: () => Actor | UserFailure): Promise<JsonObject> {
    const { node, session } = this.target(args), far = !SESSION_ID.test(session), now = Date.now();
    if (far) {
      const pass = this.lets.gate(by.name, node, session);
      if ('ok' in pass) return passOn(pass);
      // 那台收的是他开了开关的这一个说的话：多写的一样都不替它传，自称是谁也不行
      const more = Object.keys(args).find((k) => !['node', 'session', 'text', 'how', 'recall'].includes(k));
      if (more) return refuse(400, 'session_say_args_invalid', `不支持参数：${more}`);
    }
    if (args.recall !== undefined) return this.takeBack(args, by, node, session, far, who);
    // 不写怎么送的就是现在插进去：排在后面的，常要等它几十分钟的一轮做完才读到
    const text = wordsFrom(args.text, 'text', 4000, 'session_say_text'), { how = 'steer' } = args;
    if (how !== 'queue' && how !== 'steer') return refuse(400, 'session_say_how_invalid', 'how 写 steer（现在插进去）或者 queue（排在后面）');
    this.sweep(now);
    const again = db.prepare(`SELECT id FROM session_says WHERE mcp_session = ? AND node = ? AND session = ? AND how = ? AND text = ? AND state = 'unknown' AND created_at > ? ORDER BY created_at DESC LIMIT 1`)
      .get(by.id, node, session, how, text, now - AGAIN) as { id: string } | undefined;
    const id = again?.id ?? this.note({ node, session, how, text, author }, by, now);
    const r = await (far ? this.lets.say(by.name, node, session, { mode: how, text, requestId: id }, who) : this.sessions.act(`mcp:${by.name}`, node, session, { kind: how, text, requestId: id }, who));
    // 502、504：没收到答复，也可能送到了；按了键、没看到它收下的（unsent），也说不准。别的都是明说没送
    if (!r.ok && 'why' in r && r.why === 'unsent') return refuse(r.status, 'session_say_unknown', '看不出它收下没有：可能还停在它的输入框里，也可能已经进去了。先用 session_read 看一眼，记录里没有再照原样说一遍，十分钟里不会打两遍');
    if (!r.ok && (r.status === 502 || r.status === 504)) return refuse(r.status, 'session_say_unknown', '没等到那台的答复，不知道送到没有。十分钟里照原样再说一遍，不会送两遍；也可以先用 session_read 看一眼');
    const result = r.ok ? (r.woken ? 'woken' : String(r.delivered)) : r.code;
    db.prepare('UPDATE session_says SET state = ?, result = ? WHERE id = ?').run(r.ok ? 'sent' : 'refused', result, id);
    if (!r.ok) return passOn('why' in r && r.why === 'memory' ? { ...r, error: '它的记录太大，那台现在放不下，叫不醒。也别去那台的网页里点开它，会把整台拖停' } : r);
    return { id, delivered: result, ...(r.until ? { until: r.until } : {}), ...(r.replayed ? { replayed: true } : {}) };
  }

  /** 撤回它自己对窗口说过、还排着的一句。照账上记的认：是不是它说的、是不是对这个会话说的 */
  private async takeBack(args: JsonObject, by: Caller, node: string, session: string, far: boolean, who: () => Actor | UserFailure): Promise<JsonObject> {
    if (args.text !== undefined || args.how !== undefined) return refuse(400, 'session_say_recall_alone', '撤回只写 node、session、recall，不和 text、how 一起写');
    if (!far) return refuse(409, 'session_say_recall_window', '只有别的电脑上开着的窗口，撤得回排着的话');
    const said = String(args.recall), mine = /^say_[0-9a-f]{24}$/.test(said) && db.prepare('SELECT id FROM session_says WHERE id = ? AND mcp_session = ? AND node = ? AND session = ?').get(said, by.id, node, session);
    if (!mine) return refuse(404, 'session_say_unknown_id', '你没有对这个会话说过这一句：recall 照说的时候应答里的 id 写');
    const r = await this.lets.recall(by.name, node, session, said, who);
    if (!r.ok) return r.status === 502 || r.status === 504 || r.code === 'recall-unconfirmed' ? refuse(r.status, 'session_say_recall_unsure', '没等到那台的答复，不知道撤回来没有。照原样再撤一次') : passOn(r);
    if (r.recalled) db.prepare("UPDATE session_says SET result = 'recalled' WHERE id = ?").run(said);
    return r.recalled ? { id: said, recalled: true } : { id: said, recalled: false, note: '已经进去了，或者没在排着' };
  }

  private note(row: Pick<SayRow, 'node' | 'session' | 'how' | 'text' | 'author'>, by: Caller, now: number): string {
    const { n, first } = db.prepare('SELECT COUNT(*) AS n, MIN(created_at) AS first FROM session_says WHERE mcp_session = ? AND created_at > ?').get(by.id, now - TEN_MINUTES) as { n: number; first: number };
    if (n >= SAY_MAX) return refuse(429, 'session_say_too_many', `十分钟里已经说了 ${n} 句，过 ${Math.ceil((first + TEN_MINUTES - now) / 60_000)} 分钟再说`);
    // 一句一个时刻：往前翻照它翻，两句落在同一毫秒的会漏一句
    const id = 'say_' + randomBytes(12).toString('hex'), { last } = db.prepare('SELECT MAX(created_at) AS last FROM session_says').get() as { last: number | null };
    db.prepare('INSERT INTO session_says (id, mcp_session, author, node, session, how, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, by.id, row.author, row.node, row.session, row.how, row.text, Math.max(now, (last ?? 0) + 1));
    return id;
  }

  /** 说过的话，新的在前。是不是属主由路由先问过 nodeSessions */
  said(before = Infinity): JsonObject {
    const rows = db.prepare('SELECT id, author, node, session, how, text, created_at, state, result FROM session_says WHERE created_at < ? ORDER BY created_at DESC LIMIT ?')
      .all(Math.min(before, Number.MAX_SAFE_INTEGER), LISTED) as unknown as SayRow[];
    return { ok: true, says: rows.map(({ author, created_at, ...r }) => ({ ...r, by: author, at: created_at })) };
  }
}
