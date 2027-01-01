/**
 * 「<智能体>可以对他说话」：别的电脑上开着的窗口只收属主本人亲手说的话。他逐个会话打开这个开关，指定的那一个智能体才能用自己的名字说进去（A2A-NET 0.8.49 起）。
 *
 * - 是哪一个由部署方定（WM_SESSION_SPEAKER，写登记名）。没写就没有这个开关；别的登记名，窗口里照旧说不进去。
 * - 只有市场属主本人在页面上亲手点得动。开，要过他往那个窗口说话的同一道关（那台的屏幕上问让不让）；关，什么都不用过。
 * - 两道闸都开着才说得进去：市场这边一道（session_lets），打字的那台自己还有一道，认的是他开的时候那一份委托。
 * - 只能说话、撤回自己说的。「/」「!」开头的是命令，不送。会话看到的头一行写着是谁说的、不算属主本人的话，那一行由那台写，这里改不了。
 * - 关，市场这道当场就关，再去关那台的，它把排着没进去的一起撤下。那台没应答的，下一次读到它的清单就补上。
 * - 没说进去的，给智能体的是一句它照着就能办的话：为什么、接下来怎么办。那台答的是英文和代号，不原样递过去。
 */
import { randomUUID } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { defineConfig } from '../config.ts';
import { db } from '../db.ts';
import type { McpService } from './mcp.ts';
import { fail, nameTag, object, PROMPT_TIMEOUT_MS, type Hand, type JsonObject, type OwnDelegateService } from './node-delegate.ts';
import type { Actor, NodeSessionService } from './node-sessions.ts';
import type { OwnerHandsService } from './owner-hands.ts';
import type { Browser, OwnerVoiceService } from './owner-voice.ts';
import { SESSION_ID } from './seat-sessions.ts';

/** 指定的那个智能体在节点上怎么写 */
type Agent = ReturnType<typeof nameTag>;
/** 开过的一个会话。grant：用他的哪一份委托开的，说话也只用那一份；delegate：那台记着的这份委托的编号；closed_at：关了 */
interface Let { node: string; session: string; agent: string; opened_by: string; opened_at: number; grant_use: 'voice' | 'hands'; delegate: string; closed_at: number | null }
type Pass = { row: Let; agent: Agent; owner: Actor };
export interface SayAsk { readonly mode: 'queue' | 'steer'; readonly text: string; readonly requestId: string }

/** 那台还开着、这边已经关了的，隔这么久再去关一次 */
const AGAIN_MS = 60_000;
const NOT_OURS = '这台现在不认你本人的授权，重新开通以后再点。';

/** 那台说的几个开着的里，是这个智能体、写着哪一份委托开的那一个。给了名字的，名字也要对上：说话时那台两样都核，认的是开的时候记下的名字 */
const entryOf = (opened: unknown, id: string, name?: string): string | undefined => {
  const mine = Array.isArray(opened) ? opened.find((x) => object(x) && x.id === id && (name === undefined || x.name === name) && typeof x.by === 'string' && x.by !== '') as JsonObject | undefined : undefined;
  return mine && String(mine.by);
};
const many = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 100) : []);
const cannot = (why: unknown): UserFailure => ({ ...fail(409, 'session_lets_cannot', '这个会话现在开不了这个开关'), why }) as UserFailure;
const GONE = fail(404, 'session_lets_gone', '那台现在没列着这个会话，过一会儿再看');
/** 那台没跟着关，是哪一种。machine：有一台电脑没连着，它一连上，宿主自己先关它，再办别的；lapsed：开它的那份授权已经收回或到期，那台自己会关、会撤；node：别的，市场过一会儿再去关一次 */
const lateOf = ({ code }: UserFailure) => (code === 'machine-silent' ? 'machine' : code === 'owner-delegate' ? 'lapsed' : 'node');

/** 那台没接智能体的一句：前半句为什么，后半句接下来怎么办。窗口收不了话的按原因（why），别的按代号 */
const BARS = new Map<string, readonly [why: string, next: string]>([
  ['draft', ['它的输入框里留着没发出去的字', '等那边发掉或者删掉了再试']],
  ['dialog', ['它的窗口里弹着一个框或者一道题，要人点掉才收话', '过几分钟再试']],
  ['view', ['它的窗口停在别的画面，看不到输入框', '过几分钟再试']],
  ['closed', ['它已经不在原来那个窗口里了', '先用 session_list 看它还在不在']],
  ['exited', ['它没开着', '等它再打开了再试']],
  ['off', ['那台电脑停用了代打字', '等属主在那台上打开了再试']],
  ['access', ['那台电脑的「终端」现在不收字，屏幕上可能有个框在等人点', '过几分钟再试']],
  ['window', ['它不在能代打字的窗口里', '从这里办不了，请属主去它自己的窗口里办']],
  ['older', ['那台电脑上的程序还是旧的，办不了这一样', '等那台升级了再试']],
  ['lost', ['那台电脑没有消息了', '等它报上来再试']],
  ['no-entry', ['这个程序不能从外面撤回排着的话', '要更正就再说一句']],
  ['queue-full', ['你说的已经有 50 句在那儿排着', '等它读过几句再说，或者先撤回几句']],
  ['unknown-session', ['那台现在没列着这个会话', '先用 session_list 看一眼']],
  ['ambiguous-session', ['有两台电脑都报着这个会话，分不清是哪一个', '等只剩一台报着再试']],
  ['text', ['这句里没有打得出来的字', '换个说法再说']],
]);
/** 已经是中文的（市场自己说的），照原样。按了键、看不出收没收下的（unsent）也照原样：它不是没接，给智能体的那句在 session-agents.ts 里写 */
const forAgent = (no: UserFailure & { why?: string }, done: string): UserFailure => {
  if (no.why === 'unsent' || /[^\x00-\x7f]/.test(no.error)) return no;
  const [why, next] = BARS.get(no.why ?? (no.code === 'window' ? '' : no.code)) ?? ['那台没有接', '过几分钟再试'];
  return { ...no, error: `${why}，${done}。${next}` };
};

export class SessionLetsService extends Service {
  static Config = defineConfig((env) => ({ agent: (env.WM_SESSION_SPEAKER ?? '').trim() }));
  /** 指定的登记名；没写是空的 */
  readonly named: string;
  /** 同一个会话的开、关一件一件办：补关的不会落到刚点的「开」后面 */
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly tried = new Map<string, number>();

  constructor(ctx: any, config: { agent: string }) {
    super(ctx, 'sessionLets');
    this.named = config.agent;
  }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get voice(): OwnerVoiceService { return this.ctx.get('ownerVoice') as OwnerVoiceService; }
  private get hands(): OwnerHandsService { return this.ctx.get('ownerHands') as OwnerHandsService; }

  /** 指定的那一个，此刻还登记着、还有「对会话说话」这一项的。没有就当没有这个开关 */
  agent(): Agent | undefined {
    const mcp = this.ctx.get('mcp') as McpService, row = this.named ? mcp.sessionActiveByName(this.named) : undefined;
    return row && (JSON.parse(row.grants) as unknown[]).includes('session_say') ? nameTag({ principal: `mcp:${row.name}`, display_name: mcp.callerName(row) }) : undefined;
  }

  private at(node: string, session: string): Let | undefined {
    return db.prepare('SELECT node, session, agent, opened_by, opened_at, grant_use, delegate, closed_at FROM session_lets WHERE node = ? AND session = ?').get(node, session) as Let | undefined;
  }

  /** 这一行此刻算不算开着：指定的还是它、没关、开它的人此刻还是市场属主。算的话，回开它的那一位 */
  private opener(row: Let | undefined): Actor | undefined {
    const owner = row && row.agent === this.named && row.closed_at === null ? this.sessions.permit(row.opened_by) : undefined;
    return owner && !('ok' in owner) ? owner : undefined;
  }

  /** 市场这道闸：是不是指定的那一个，这个会话开着没有 */
  gate(name: string, node: string, session: string): Pass | UserFailure {
    const agent = name !== '' && name === this.named ? this.agent() : undefined;
    if (!agent) return fail(409, 'session_say_mute', '这个会话是别的机器报来的，在市场里只有属主本人说得了话，你只能看');
    const row = this.at(node, session), owner = this.opener(row);
    return row && owner ? { row, agent, owner } : fail(409, 'session_say_shut', `这个会话没让你说话：要属主本人在会话页上给它打开「${agent.name}可以对他说话」`);
  }

  /** 替智能体办一件。每等过一次就按现状再过一遍：它的登记、这道闸、节点的登记。用的是开它的那一份委托，写明说话的是它 */
  private async through(name: string, node: string, session: string, who: () => Actor | UserFailure, run: (hand: Hand) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const may = (): Actor | UserFailure => {
      const me = who(), pass = 'ok' in me ? me : this.gate(name, node, session);
      return 'ok' in pass ? pass : me as Actor;
    };
    const at = await this.sessions.reach(may, node);
    if ('ok' in at) return at;
    const pass = this.gate(name, node, session);
    if ('ok' in pass) return pass;
    const lender: OwnDelegateService = pass.row.grant_use === 'hands' ? this.hands : this.voice;
    const hand = await lender.hand(at.peer, pass.owner, '开这个开关的那一份授权，那台不认了：要属主本人在会话页上再开一次', { exact: true, speaker: { kind: 'agent', ...pass.agent } });
    if (typeof hand !== 'function') return hand;
    const gone = at.still();
    if (gone) return gone;
    const done = await run(hand);
    if (done.ok || (done.code !== 'speaker-not-open' && done.code !== 'owner-delegate')) return done;
    // 那台说没开着：在那边关了，或者他换过了授权、收回了开它的那一份。市场这条也关上，页面上不再写着开着。只关刚才用的这一条，他这时新点开的不动
    db.prepare("UPDATE session_lets SET closed_at = ?, closed_by = 'node' WHERE node = ? AND session = ? AND opened_at = ? AND closed_at IS NULL").run(Date.now(), node, session, pass.row.opened_at);
    return fail(409, 'session_say_shut', '那台上这个开关没开着：可能在那边关掉了，或者属主换过了授权。要属主本人在会话页上再开一次');
  }

  /** 说一句。until 是几时看得到，和他本人往窗口里说的一样 */
  async say(name: string, node: string, session: string, { mode, text, requestId }: SayAsk, who: () => Actor | UserFailure): Promise<UserResult<JsonObject>> {
    if (/^[/!]/.test(text)) return this.sessions.audit(`mcp:${name}`, node, mode, session, fail(422, 'session_say_command', '「/」「!」开头的是命令，不替你敲进窗口。要说的话换个开头'));
    const said = await this.through(name, node, session, who, (hand) => hand('prompt', { id: session, mode, text, request_id: requestId }, PROMPT_TIMEOUT_MS));
    const told = !said.ok ? forAgent(said, '这句没有送进去') : said.delivered === 'steered' || said.delivered === 'queued'
      ? { ok: true as const, delivered: said.delivered, ...(said.delivered === 'queued' && ['step', 'turn', 'click'].includes(said.until as string) ? { until: said.until } : {}), ...(said.replayed === true ? { replayed: true } : {}) }
      : fail(502, 'node_session_node_response', '节点返回了无效操作结果');
    return this.sessions.audit(`mcp:${name}`, node, mode, session, told);
  }

  /** 撤回它自己说过、还排着的一句。是不是它说的，那台也核 */
  async recall(name: string, node: string, session: string, said: string, who: () => Actor | UserFailure): Promise<UserResult<JsonObject>> {
    const got = await this.through(name, node, session, who, (hand) => hand('recall', { id: session, said, request_id: 'back_' + randomUUID() }, PROMPT_TIMEOUT_MS));
    const told = !got.ok ? forAgent(got, '没有撤回') : typeof got.recalled === 'boolean' ? { ok: true as const, recalled: got.recalled } : fail(502, 'node_session_node_response', '节点没说清撤回结果');
    return this.sessions.audit(`mcp:${name}`, node, 'recall', session, told);
  }

  /** 他点了开关 */
  async set(person: string, node: string, session: string, on: boolean, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const owner = this.sessions.permit(person);
    if ('ok' in owner) return owner;
    if (SESSION_ID.test(session)) return fail(409, 'session_lets_window', '节点自己的 DSH 会话没有这个开关：智能体本来就能用自己的名字对它说话');
    // 市场这道先关上，不等那台；排在前面的一次「开」刚好这时办成的，轮到自己时再关一遍
    if (!on) this.close(node, session, person);
    return this.sessions.audit(person, node, on ? 'lets-on' : 'lets-off', session, await this.inTurn(node, session, () => (on ? this.open(owner, node, session, requestId, browser) : this.shut(node, session, person, requestId))), true);
  }

  private inTurn<T>(node: string, session: string, run: () => Promise<T>): Promise<T> {
    const key = `${node}\0${session}`, mine = (this.turns.get(key) ?? Promise.resolve()).then(run), end = mine.catch(() => {}).then(() => { if (this.turns.get(key) === end) this.turns.delete(key); });
    this.turns.set(key, end);
    return mine;
  }

  private async open(owner: Actor, node: string, session: string, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const agent = this.agent();
    if (!agent) return fail(409, 'session_lets_none', '还没有指定让哪个智能体说话，或者它的登记收回了');
    if (!browser) return fail(403, 'owner_voice_by_hand', '这个开关只认市场属主本人在页面上亲手点');
    // 先看那台此刻的清单：旧一点的不认得这个开关，拿他的授权去问，答的像是那份授权不认了
    const may = () => this.sessions.permit(owner.principal), told = await this.sessions.line(may, node, session);
    if ('ok' in told) return told;
    if (told.twice) return cannot('ambiguous');
    const { row } = told, why = object(row?.cannot) ? row.cannot.lets : undefined, was = this.at(node, session);
    if (!row) return GONE;
    // 已经开着的又点了一次（别处开着的页面还是旧的）：那台列着的还是它、还是那一份委托，就什么都不用办。再去开一次，那台当成新开的，它排着的几句就丢了
    if (was && this.opener(was) && entryOf(row.opened, agent.id, agent.name) === was.delegate) return { ok: true, lets: { on: true, at: was.opened_at } };
    if (!(row.can as string[]).includes('lets')) return cannot(why ?? 'older');
    const at = await this.sessions.reach(may, node);
    if ('ok' in at) return at;
    const use = await this.hands.holds(at.peer, owner.principal) ? 'hands' : 'voice', hand = await (use === 'hands' ? this.hands : this.voice).hand(at.peer, at.actor, NOT_OURS, { exact: true });
    if (typeof hand !== 'function') return hand;
    const done = await hand('lets', { id: session, agent, on: true, request_id: requestId, browser }, PROMPT_TIMEOUT_MS), gone = at.still(), drawn = this.drawn(node, session, done);
    if (!done.ok) {
      // 清单上写着开得了、真去开的时候说开不了的，和清单上写着开不了的是同一套
      const no = done.code === 'ambiguous-session' ? cannot('ambiguous') : done.code === 'no-lets' || done.code === 'window' ? cannot((done as JsonObject & UserFailure).why) : done.code === 'unknown-session' ? GONE : done;
      return { ...no, ...drawn };
    }
    if (gone) return gone;
    const by = entryOf(done.opened, agent.id), now = Date.now();
    if (!by) return fail(502, 'session_lets_unconfirmed', '那台收下了，但没说开没开着：再点一次');
    db.prepare(`INSERT INTO session_lets (node, session, agent, opened_by, opened_at, grant_use, delegate, closed_at, closed_by) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '')
      ON CONFLICT (node, session) DO UPDATE SET agent = excluded.agent, opened_by = excluded.opened_by, opened_at = excluded.opened_at, grant_use = excluded.grant_use, delegate = excluded.delegate, closed_at = NULL, closed_by = ''`)
      .run(node, session, this.named, owner.principal, now, use, by);
    return { ok: true, lets: { on: true, at: now }, ...drawn };
  }

  /** 开、关的时候，它排着的几句撤下来了、几句来不及：撤下来的账上写明，往外只交句数。没全办成的答复里也可能有 */
  private drawn(node: string, session: string, done: UserResult<JsonObject>): { recalled?: number; going?: number } {
    const { recalled, going } = done as JsonObject, back = many(recalled);
    for (const id of back) db.prepare("UPDATE session_says SET result = 'recalled' WHERE id = ? AND node = ? AND session = ?").run(id, node, session);
    return { recalled: back.length || undefined, going: many(going).length || undefined };
  }

  private close(node: string, session: string, person: string): void {
    db.prepare('UPDATE session_lets SET closed_at = ?, closed_by = ? WHERE node = ? AND session = ? AND closed_at IS NULL').run(Date.now(), person, node, session);
  }

  /** 那台的也关上。用的是开它的那一份委托；那台没跟着关的，照实说是哪一种：市场这边已经关了，它再也说不了，只是排着的可能还会进去 */
  private async shut(node: string, session: string, person: string, requestId: string): Promise<UserResult<JsonObject>> {
    this.close(node, session, person);
    const row = this.at(node, session);
    if (!row) return { ok: true, lets: null };
    this.tried.set(`${node}\0${session}`, Date.now());
    const done = await this.tellShut(row, requestId);
    return { ok: true, lets: null, ...this.drawn(node, session, done), ...(done.ok ? {} : { late: lateOf(done) }) };
  }

  /** 用开它的那一份委托去收回。开它的人不再是市场属主的，那一份不拿出来用，关不到那台；市场这道已经关着，说不进去 */
  private async tellShut(row: Let, requestId: string): Promise<UserResult<JsonObject>> {
    const at = await this.sessions.reach(() => ({ principal: row.opened_by, display_name: '' }), row.node);
    if ('ok' in at) return at;
    const hand = await (row.grant_use === 'hands' ? this.hands : this.voice).hand(at.peer, at.actor, NOT_OURS, { exact: true });
    return typeof hand === 'function' ? hand('lets', { id: row.session, agent: nameTag({ principal: `mcp:${row.agent}`, display_name: row.agent }), on: false, request_id: requestId }, PROMPT_TIMEOUT_MS) : hand;
  }

  /** 清单上的几行各写上开着没有：两道闸都开着才算开着。他点过关、那台还开着的，写明还没关上，顺手再去关一次。在那台自己的页面上开的、别的授权开的，不写 */
  mark(node: string, rows: readonly JsonObject[], now = Date.now()): JsonObject[] {
    return rows.map(({ opened, ...row }) => {
      const session = String(row.id), mine = opened ? this.at(node, session) : undefined;
      if (!mine || entryOf(opened, `mcp:${mine.agent}`) !== mine.delegate) return row;
      if (mine.closed_at === null) return this.opener(mine) ? { ...row, lets: { on: true, at: mine.opened_at } } : row;
      const key = `${node}\0${session}`;
      if (now - (this.tried.get(key) ?? -Infinity) > AGAIN_MS) {
        this.tried.set(key, now);
        void this.inTurn(node, session, async () => {
          const still = this.at(node, session);
          if (!still || still.closed_at === null) return;
          const done = await this.tellShut(still, 'shut_' + randomUUID());
          this.drawn(node, session, done);
          this.sessions.audit(still.opened_by, node, 'lets-off', session, done);
        }).catch(() => {});
      }
      return { ...row, lets: { on: false } };
    });
  }
}

/** 启动自检：没开的会话、别的登记名、命令、开它的人不再是市场属主、关了以后，一样都问不到节点；开着的那一个问得到。
 *  合成的一行写在当场撤回的事务里，走的是真的 say()，问节点那一步只数不问 */
export function letsSelfCheck(): { ok: boolean; reason: string | null } {
  let asked = 0;
  const node = 'peer_self-probe', session = 'claude-code:self-probe', agent = 'self-probe', person = 'user:~self-probe', owner: Actor = { principal: person, display_name: '' };
  const sessions = {
    permit: (p: string) => (p === person ? owner : fail(403, 'self-probe', '')), audit: (_by: string, _node: string, _action: string, _session: string, result: unknown) => result,
    reach: (who: () => Actor | UserFailure) => { if (!('ok' in who())) asked++; return new Promise<never>(() => {}); },
  };
  const self = Object.create(SessionLetsService.prototype, { named: { value: agent }, agent: { value: () => ({ id: `mcp:${agent}`, name: agent }) }, sessions: { value: sessions } }) as SessionLetsService;
  /** 到头一次等节点之前都是当场做完的：回来时有没有去问，已经定了 */
  const goes = (name: string, at: string, text = 'self-probe'): boolean => { const before = asked; self.say(name, node, at, { mode: 'queue', text, requestId: 'self-probe' }, () => owner).catch(() => {}); return asked > before; };
  const change = (opener: string, closed: number | null) => db.prepare('UPDATE session_lets SET opened_by = ?, closed_at = ? WHERE node = ? AND session = ?').run(opener, closed, node, session);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("INSERT INTO session_lets (node, session, agent, opened_by, opened_at, grant_use, delegate) VALUES (?, ?, ?, ?, ?, 'voice', 'self-probe')").run(node, session, agent, person, Date.now());
    if (goes(agent, session + '-2')) return { ok: false, reason: 'said-to-other-session' };
    if (goes(agent + '-2', session)) return { ok: false, reason: 'said-by-other-agent' };
    if (goes(agent, session, '/self-probe')) return { ok: false, reason: 'sent-command' };
    if (!goes(agent, session)) return { ok: false, reason: 'not-said' };
    change(person + '-2', null);
    if (goes(agent, session)) return { ok: false, reason: 'said-without-owner' };
    change(person, Date.now());
    return goes(agent, session) ? { ok: false, reason: 'said-after-closing' } : { ok: true, reason: null };
  } catch { return { ok: false, reason: 'error' }; } finally {
    try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ }
  }
}
