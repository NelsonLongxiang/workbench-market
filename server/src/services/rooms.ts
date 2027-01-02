/**
 * 聊天室（web/src/pages/Rooms.tsx），先只给市场属主。一间房就是一个节点上的一个队：里面有谁、谁交给谁做什么，都是 A2A-NET 说的，市场不另建队、不另投递。
 *
 * 市场只多记一样：房里说过什么（room_says）。从三处来：
 * - 他在房里说的。送进那个会话走的就是会话页说话的那条路（node-sessions.ts 的 act）：同一份授权、同一套「允许」、同一个编号只进一次。
 * - 网络上他们互相交的活和回执：那台只留最近的几十条，读到就存下。
 * - 上面这两样起头的那几轮，收尾说的是什么（room-rounds.ts）。它在别处聊的读过就算，不留。
 *
 * 没有自己跑的定时器：页面开着、来问了，才接着上次看到的地方往后读。同一间房几个页面一起来问的，只读一趟。
 * 那台没连上的一句留在这里（lost），页面开着的时候拿同一个编号再送（again），送的只是他说过的那一句：换了人、换了浏览器、隔了半天、撤回过、停过那一轮的都不送。
 */
import { randomUUID } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { db, withImmediateTx } from '../db.ts';
import { answeredIn, askedIn, waitingIn, type Closing, type Waiting } from '../room-asks.ts';
import { look, type Halt, type Heard, type Look, type Mine, type Net, type Reader, type Seen } from '../room-rounds.ts';
import { fail, object, type JsonObject } from './node-delegate.ts';
import { clip, exact, instant, isSessionId, type Actor, type NodeSessionService } from './node-sessions.ts';
import { isGoalCommand, type Browser, type OwnWords } from './owner-voice.ts';
import type { PrincipalService } from './principal.ts';
import { SESSION_ID } from './seat-sessions.ts';
import { noSecrets } from './session-agents.ts';
import { atRest, browserMark } from './session-deliver.ts';
import type { PageAsked } from './session-page.ts';

export interface RoomKey { readonly node: string; readonly team: string }
interface Member { readonly id: string; readonly name: string; readonly harness: string; readonly session?: string; readonly machine?: string; readonly joined: boolean; readonly live: boolean; readonly lead?: true }
interface Team { readonly name: string; readonly label: string; readonly members: readonly Member[] }
interface Row {
  id: string; rev: number; at: number; kind: 'page' | 'net' | 'back' | 'word' | 'end'; by_kind: 'person' | 'agent' | 'host'; by_id: string; by_name: string; by_harness: string; to_id: string; to_name: string; to_harness: string;
  text: string; cut: number; re: string; aside: string; home: string; session: string; seq: number | null; base: number | null; browser: string; tries: number;
  held: '' | 'sending' | 'step' | 'round' | 'click' | 'lost' | 'no'; held_at: number | null; got_at: number | null; done_at: number | null; failed: string; net_seq: number | null; moved: string; moved_at: number | null; gone_at: number | null;
}
export interface RoomWords { readonly to: string; readonly text: string; readonly re?: string; readonly aside: boolean; readonly requestId: string }
/** 只有别的电脑上的窗口才要报上是哪个浏览器 */
const shownTo = (session: string, browser: Browser | undefined): Browser | undefined => (SESSION_ID.test(session) ? undefined : browser);

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** 说过的话留多久 */
export const KEEP_MS = 90 * DAY;
/** 名单现读现给，短短地留一下：一页里前后脚来问的不重复去读。从名片上读来的多留一会儿；里面有几位还没认出是哪个会话的，马上再看 */
const ROSTER_MS = 10 * SECOND, CARD_MS = 20 * SECOND, PART_MS = 2 * SECOND;
/** 同一间房两趟之间至少隔这么久；房里没有等着的，隔久一点才去看一眼它们又说了什么 */
const AGAIN_MS = 2 * SECOND, QUIET_MS = 20 * SECOND;
/** 没人打开、也没有等着的房，隔这么久跟一趟，一次最多跟这么几间：网络那本账那台只留最近的几十条，不读就漏了 */
const IDLE_MS = 5 * MINUTE, IDLE_ROOMS = 2;
/** 读一趟，页面最多等这么久；没读完的先给手上有的，下一次来拿 */
const PATIENCE_MS = 3 * SECOND;
/** 那台还没有这个地址（名单、队里的话）：过这么久再问。账也隔这么久整本读一遍：那台中间重启过，先后从头数起，光照上次看到的往后读会漏 */
const OLD_MS = 10 * MINUTE;
/** 哪台的清单上都没有的会话：过这么久再找 */
const NOWHERE_MS = 2 * MINUTE;
/** 收下了、它停着、记录里和排着的里面都找不到：这么久以后写明没看到 */
const UNSEEN_MS = 2 * MINUTE;
/** 隔了这么久还没送到的，不再自己送 */
const TOO_OLD_MS = 12 * HOUR;
/** 停之前看一眼它的记录，最多等这么久；一个会话记着最近停过的几次 */
const GLANCE_MS = 500, HALTS = 20;
/** 送到一半，服务重启了 */
const STALE_MS = 3 * MINUTE;
/** 说过的、问过的，看这么久以内的；数还有几件等他定的，最多看这么多次收尾 */
const ASKED_MS = 14 * DAY, ENDS = 1000;
/** 一段最多这么长；一句最多接着读到这么长；清单上写最后一句，只要个开头 */
const PIECE = 4000, WHOLE_MAX = 40_000, HEAD = 200;
/** 一趟往回翻最多这么多页；头一次打开、往前翻一次给这么多条 */
const PAGES_MAX = 30, FIRST = 200;

const older = ({ status, code }: UserFailure): boolean => code === 'owner-delegate-scope' || (code === 'node-refused' && [403, 404, 405].includes(status));
const ours = (r: Reader['round']): boolean => !!r && r.mine.length + r.net.length > 0;
/** 没收到准信：可能送到了，也可能没有 */
const unclear = ({ status, code }: UserFailure): boolean => status >= 500 && !['outbound_off', 'node_session_vault_unavailable'].includes(code);
const whyOf = (no: UserFailure & { why?: unknown }): string => (typeof no.why === 'string' ? `${no.code}:${no.why}` : no.code).slice(0, 80);
/** 过一会儿自己会好的：框点掉了、半句命令发出去了。别的再送一遍也是一样 */
const passing = (no: UserFailure & { why?: unknown }): boolean => no.status === 429 || (no.code === 'window' && ['dialog', 'draft', 'view'].includes(String(no.why)));

const word = (v: unknown, max = 200): string | undefined => (exact(v, max) ? v : undefined);
/** 网络上的一个地址。跨宿主的后面带着 @八位（那台的钥匙），同一位在账上、名单上带不带都有，一律去掉再记 */
const handleOf = (v: unknown): string | undefined => word(v)?.replace(/@[0-9a-f]{8}$/, '');
/** 命令行和窗口里的身份：名字/十六位。别的是宿主自己的会话：区名/八位 */
const TYPED = /^(.+)\/[0-9a-f]{16}$/;
const memberOf = (v: unknown): Member | null => {
  if (!object(v)) return null;
  const id = handleOf(v.handle), name = clip(v.name, 120), machine = clip(object(v.machine) ? v.machine.name : v.machine, 120);
  return id && name ? { id, name, harness: word(v.harness, 32) ?? 'other', ...(isSessionId(v.session) ? { session: v.session } : {}), ...(machine ? { machine } : {}), joined: v.joined !== false, live: v.live === true, ...(v.lead === true ? { lead: true } : {}) } : null;
};
/** 同一位写了两遍的，只算一位 */
const once = (members: readonly Member[]): readonly Member[] => members.filter((m, n) => members.findIndex((x) => x.id === m.id) === n);
const teamOf = (v: unknown): Team | null => {
  const name = object(v) ? word(v.name) : undefined;
  if (!object(v) || !name || !Array.isArray(v.members)) return null;
  return { name, label: clip(v.label, 120) ?? name, members: once(v.members.slice(0, 64).flatMap((m) => memberOf(m) ?? [])) };
};
/** 网络那本账上说话的、收活的一方。认不出是谁的写 host：在那台宿主自己的页面或者脚本里发的 */
const partyOf = (v: unknown, members: readonly Member[]): { kind: 'agent' | 'host'; id: string; name: string; harness: string } => {
  const x = object(v) ? v : {}, id = handleOf(x.handle), name = clip(x.name, 120) ?? id ?? '';
  return id && (x.kind === undefined || x.kind === 'agent') ? { kind: 'agent', id, name, harness: members.find((m) => m.id === id)?.harness ?? '' } : { kind: 'host', id: '', name, harness: '' };
};
const whoOf = (kind: Row['by_kind'], id: string, name: string, harness: string): JsonObject => ({ kind, ...(id ? { id } : {}), name, ...(harness ? { harness } : {}) });
/** 一次收尾。交给它做的那件是别的智能体给的，话里的「你」是那个智能体；照回执接着说的不是：那一轮办的是他交代的事 */
const closingOf = (r: Row): Closing => ({ id: r.id, by: r.session, at: r.at, text: r.text, agents: r.re.startsWith('net:') && !r.re.endsWith(':back'), cut: !!r.cut, moved: r.moved, over: r.moved_at !== null });
/** 给页面的一行。撤回来的只报编号，页面照着去掉；收尾里问他的那一件写着（asked）。mark：来看的是哪个浏览器，没送到的一句不是从它说的，写明（elsewhere） */
const shown = (r: Row, mark?: string): JsonObject => (r.gone_at !== null ? { id: r.id, gone: true } : {
  id: r.id, at: r.at, kind: r.kind, by: whoOf(r.by_kind, r.by_id, r.by_name, r.by_harness), ...(r.to_id ? { to: whoOf('agent', r.to_id, r.to_name, r.to_harness) } : {}),
  text: r.text, ...(r.cut ? { cut: true } : {}), ...(r.re ? { re: r.re } : {}), ...(r.aside ? { aside: r.aside } : {}), ...(r.moved ? { moved: r.moved } : {}), ...(r.moved_at === null ? {} : { moved_at: r.moved_at }), ...(r.kind === 'end' ? { asked: askedIn(closingOf(r)) } : {}),
  ...(r.kind === 'page' || r.kind === 'net' ? { trip: {
    ...(r.held ? { held: r.held } : {}), ...(r.held === 'lost' && mark !== undefined && mark !== r.browser ? { elsewhere: true } : {}),
    ...(r.got_at === null ? {} : { got_at: r.got_at }), ...(r.done_at === null ? {} : { done_at: r.done_at }), ...(r.failed ? { failed: r.failed } : {}),
  } } : {}),
});
const keyOf = ({ node, team }: RoomKey): string => `${node}\0${team}`;

export class RoomService extends Service {
  /** 各台的名单，留到几时；还没有「名单」「队里的话」那两个地址的几台，几时再问；每间房正在读的一趟、上一趟几时读完、读不到是为什么 */
  private readonly rosters = new Map<string, { until: number; teams: readonly Team[]; old?: true }>();
  private readonly noTeams = new Map<string, number>();
  private readonly noLedger = new Map<string, number>();
  private readonly runs = new Map<string, Promise<void>>();
  private readonly ran = new Map<string, { at: number; trouble?: UserFailure }>();
  /** 每间房的账几时整本读过 */
  private readonly whole = new Map<string, number>();
  /** 每间房还有哪几件等着他：记录没再变，就不重数 */
  private readonly waits = new Map<string, { at: number; rev: number; asks: readonly Waiting[] }>();
  /** 刚才没读到的几个会话（多半是那台电脑没连上，一问就是十秒），几时再问：不拖住别的 */
  private readonly missed = new Map<string, number>();
  /** 他停过的几个会话，停的那一刻记录走到哪了 */
  private readonly halts = new Map<string, readonly Halt[]>();
  private swept = 0;

  constructor(ctx: any) { super(ctx, 'rooms'); }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get people(): PrincipalService { return this.ctx.get('principals') as PrincipalService; }

  // —— 名单 ——

  /** old：那台还给不出名单 */
  private async roster(person: string, node: string): Promise<UserResult<{ teams: readonly Team[]; old?: true }>> {
    const kept = this.rosters.get(node);
    if (kept && Date.now() < kept.until) return { ok: true, ...kept };
    const got = Date.now() < (this.noTeams.get(node) ?? 0) ? undefined : await this.sessions.askNode(person, node, '/teams');
    if (got && !got.ok && !older(got)) return got;
    if (got?.ok && !Array.isArray(got.teams)) return fail(502, 'node_session_node_response', '节点返回的名单不成样子');
    if (got && !got.ok) this.noTeams.set(node, Date.now() + OLD_MS);
    const now = got?.ok ? { ok: true as const, keep: ROSTER_MS, teams: (got.teams as unknown[]).slice(0, 200).flatMap((t) => teamOf(t) ?? []) } : await this.onCard(person, node);
    if (!now.ok) return now;
    const { keep, ...all } = now;
    this.rosters.set(node, { ...all, until: Date.now() + keep });
    return all;
  }
  /** 还没有「名单」那个地址的版本：队写在那台给邻居看的名片上，里面只有各人的地址。宿主自己的会话，照会话清单上写着的地址认出是哪一个；窗口里的身份报不上来是哪个会话，先空着 */
  private async onCard(person: string, node: string): Promise<UserResult<{ keep: number; teams: readonly Team[]; old?: true }>> {
    const got = await this.sessions.neighbour(person, node);
    if (!got.ok) return got;
    if (!Array.isArray(got.canvasOrg)) return { ok: true, keep: CARD_MS, teams: [], old: true };
    const teams = got.canvasOrg.slice(0, 200).flatMap((t: unknown) => { const name = object(t) ? word(t.name) : undefined; return object(t) && name && Array.isArray(t.members) && t.superagentTeam !== true ? [{ name, label: clip(t.label, 120) ?? name, all: t.members.slice(0, 64).flatMap((m: unknown) => word(m) ?? []) }] : []; });
    const rows = new Map((Array.isArray(got.sessionTeams) ? got.sessionTeams as unknown[] : []).flatMap((r) => (object(r) && word(r.team) ? [[r.team as string, r] as const] : [])));
    const { found, late } = await this.sessions.homes(person, [...new Set(teams.flatMap((t) => t.all))].filter((a) => !TYPED.test(handleOf(a)!)), node, PATIENCE_MS);
    const memberAt = (address: string): Member => {
      const id = handleOf(address)!, row = rows.get(id), home = found.get(address), typed = TYPED.exec(id)?.[1];
      return { id, name: home?.name ?? clip(row?.name, 120) ?? typed ?? id, harness: typed === undefined ? 'dsh' : word(row?.harness, 32) ?? 'other', ...(home ? { session: home.session } : {}), joined: true, live: row?.offline !== true };
    };
    return { ok: true, keep: late ? PART_MS : CARD_MS, teams: teams.map(({ name, label, all }) => ({ name, label, members: once(all.map(memberAt)) })) };
  }

  /** 这间房的负责人。还没记下是谁的，就是看着它的这位市场属主：头一次在房里说话时记下 */
  private chief({ node, team }: RoomKey, viewer: Actor): JsonObject {
    const row = db.prepare("SELECT person FROM room_people WHERE node = ? AND team = ? AND role = 'chief'").get(node, team) as { person: string } | undefined;
    const id = row?.person ?? viewer.principal, p = id === viewer.principal ? viewer : this.people.get(id) as { display_name?: string } | null;
    return whoOf('person', id, p?.display_name ?? '', '');
  }

  /** 这台上有哪几间房，各有谁、还有哪几件等着他、最后说的是哪一句。有事没完的几间顺带接着往后读，不等它；别的隔一阵轮着跟一趟 */
  async list(person: string, node: string): Promise<UserResult<JsonObject>> {
    const may = this.sessions.permit(person);
    if ('ok' in may) return may;
    this.sweep();
    const got = await this.roster(person, node);
    if (!got.ok) return this.sessions.audit(person, node, 'rooms', null, got);
    const idle: RoomKey[] = [], ranAt = (room: RoomKey): number => this.ran.get(keyOf(room))?.at ?? 0, rooms = got.teams.map(({ name, label, members }) => {
      const room = { node, team: name }, asks = this.asks(room), last = this.last(room);
      // 等他定的几件也接着看：他许在别处回过了
      if (asks.length || this.waiting(room).size) void this.follow(person, room, QUIET_MS); else idle.push(room);
      return { team: name, name: label, chief: this.chief(room, may), members, asks: asks.map(({ id, at }) => ({ id, at })), ...(last ? { last: shown({ ...last, text: last.text.slice(0, HEAD) }) } : {}) };
    });
    for (const room of idle.sort((a, b) => ranAt(a) - ranAt(b)).slice(0, IDLE_ROOMS)) void this.follow(person, room, IDLE_MS);
    return this.sessions.audit(person, node, 'rooms', null, { ok: true, rooms, ...(got.old ? { old: true } : {}) });
  }

  // —— 记着的 ——

  private rows({ node, team }: RoomKey, where: string, ...values: (string | number)[]): Row[] {
    return db.prepare(`SELECT * FROM room_says WHERE node = ? AND team = ? AND ${where}`).all(node, team, ...values) as unknown as Row[];
  }
  /** 改到第几回了：只会变大，页面照它要上次以后变过的 */
  private top({ node, team }: RoomKey): number {
    return (db.prepare('SELECT MAX(rev) AS top FROM room_says WHERE node = ? AND team = ?').get(node, team) as { top: number | null }).top ?? 0;
  }
  private rev(room: RoomKey): number { return Math.max(Date.now(), this.top(room) + 1); }
  private add(room: RoomKey, row: Partial<Row> & Pick<Row, 'id' | 'at' | 'kind' | 'by_kind' | 'text'>): boolean {
    const all = { node: room.node, team: room.team, rev: this.rev(room), ...row }, names = Object.keys(all);
    return Number(db.prepare(`INSERT INTO room_says (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) ON CONFLICT (node, team, id) DO NOTHING`).run(...Object.values(all) as (string | number | null)[]).changes) === 1;
  }
  /** 改一行，改成了没有。when：还要是什么样才改 */
  private set(room: RoomKey, id: string, change: Partial<Row>, when = '1 = 1'): boolean {
    const names = Object.keys(change);
    return Number(db.prepare(`UPDATE room_says SET ${names.map((n) => `${n} = ?`).join(', ')}, rev = ? WHERE node = ? AND team = ? AND id = ? AND ${when}`).run(...Object.values(change) as (string | number | null)[], this.rev(room), room.node, room.team, id).changes) === 1;
  }
  private sweep(now = Date.now()): void {
    if (now - this.swept < DAY) return;
    this.swept = now;
    db.prepare('DELETE FROM room_says WHERE at < ?').run(now - KEEP_MS);
    db.prepare('DELETE FROM room_reads WHERE read_at < ?').run(now - KEEP_MS);
  }

  /** 还等着他定的几件，先问的在前（room-asks.ts） */
  private asks(room: RoomKey, now = Date.now()): readonly Waiting[] {
    const key = keyOf(room), rev = this.top(room), kept = this.waits.get(key);
    if (kept?.rev === rev && now - kept.at < MINUTE) return kept.asks;
    const ends = this.rows(room, "kind = 'end' AND at > ? ORDER BY at DESC, id DESC LIMIT ?", now - ASKED_MS, ENDS).reverse(), his = this.rows(room, "kind = 'page' AND re <> '' AND gone_at IS NULL AND at > ? ORDER BY at, id", now - ASKED_MS);
    const asks = waitingIn(ends.map(closingOf), his, now);
    this.waits.set(key, { at: now, rev, asks });
    return asks;
  }
  /** 最后说的一句，写在房间清单上。替别的智能体做完的那一轮，说的就是它的回执，不算两句 */
  private last(room: RoomKey): Row | undefined {
    return this.rows(room, "gone_at IS NULL AND (kind <> 'end' OR re NOT LIKE 'net:%' OR re LIKE '%:back') ORDER BY at DESC, id DESC LIMIT 1")[0];
  }
  /** 有话等着的几个会话：说出去了还没收尾的 */
  private waiting(room: RoomKey, now = Date.now()): Set<string> {
    return new Set(this.rows(room, "kind = 'page' AND done_at IS NULL AND gone_at IS NULL AND held NOT IN ('lost', 'no') AND failed <> 'unseen' AND at > ?", now - ASKED_MS).map((r) => r.session));
  }
  private reader({ node, team }: RoomKey, session: string): (Reader & { read_at: number }) | undefined {
    const r = db.prepare('SELECT seq, round, still, read_at FROM room_reads WHERE node = ? AND team = ? AND session = ?').get(node, team, session) as { seq: number; round: string; still: number | null; read_at: number } | undefined;
    return r && { seq: r.seq, round: r.round ? JSON.parse(r.round) as Reader['round'] : null, ...(r.still === null ? {} : { still: r.still }), read_at: r.read_at };
  }
  /** 看到哪了。first：头一次看这个会话的，已经有了就不动它 */
  private keep({ node, team }: RoomKey, session: string, { seq, round, still }: Reader, first = false): void {
    db.prepare(`INSERT INTO room_reads (node, team, session, seq, round, still, read_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (node, team, session) DO ${first ? 'NOTHING' : 'UPDATE SET seq = excluded.seq, round = excluded.round, still = excluded.still, read_at = excluded.read_at'}`)
      .run(node, team, session, seq, round ? JSON.stringify(round) : '', still ?? null, Date.now());
  }
  /** 他那一句在那台用过的编号：自动替他送进去的，换过新的（session-deliver.ts） */
  private names(id: string): string[] {
    const all = [id], next = db.prepare('SELECT carry_as FROM session_owner_says WHERE request_id = ?');
    for (let as = id; all.length < 10;) {
      const found = (next.get(as) as { carry_as: string | null } | undefined)?.carry_as;
      if (!found || all.includes(found)) break;
      all.push(as = found);
    }
    return all;
  }
  /** 说给这个会话、还没收尾的几句。没收到准信就撤回来的也算在内，排在后面：那一下也许送到了，看见了就照实写回来 */
  private open(room: RoomKey, session: string, events: readonly Heard[], now = Date.now()): (Mine & { row: Row })[] {
    return this.rows(room, "kind = 'page' AND session = ? AND done_at IS NULL AND held <> 'no' AND at > ? AND (gone_at IS NULL OR (held = 'lost' AND gone_at > ?)) ORDER BY CASE WHEN gone_at IS NULL THEN 0 ELSE 1 END, at, id", session, now - ASKED_MS, now - TOO_OLD_MS).map((row) => ({
      id: row.id, names: this.names(row.id), text: row.text, got: row.got_at !== null, row,
      // 说的时候没读到记录走到哪了的：照时刻找，那以前的不算
      base: row.base ?? seqBefore(events, row.at) ?? -1,
    }));
  }

  // —— 接着往后读 ——

  /** 读一趟。同一间房同时只有一趟，隔得太近的不读 */
  private follow(person: string, room: RoomKey, every = AGAIN_MS): Promise<void> {
    const key = keyOf(room), going = this.runs.get(key);
    if (going) return going;
    if (Date.now() - (this.ran.get(key)?.at ?? 0) < every) return Promise.resolve();
    const run = this.catchUp(person, room).catch((error) => { console.error('[rooms]', String(error)); return undefined; }).then((trouble) => { this.runs.delete(key); this.ran.set(key, { at: Date.now(), ...(trouble ? { trouble } : {}) }); });
    this.runs.set(key, run);
    return run;
  }

  private async catchUp(person: string, room: RoomKey): Promise<UserFailure | undefined> {
    const got = await this.roster(person, room.node);
    if (!got.ok) return got;
    const members = got.teams.find((t) => t.name === room.team)?.members ?? [], ledger = !got.old && await this.ledger(person, room, members);
    const queue = this.due(room, members, ledger), next = async (): Promise<void> => { for (let one = queue.shift(); one; one = queue.shift()) await this.read(person, room, one, members, ledger); };
    await Promise.all([next(), next(), next(), next()]);
    return undefined;
  }

  /** 这一趟读哪几个会话：有话等着的、这间房起头的一轮还没完的、账上刚动过的，每趟都读；别的隔一会儿看一眼，他也许在别处回了它，网络也许给它送了回执 */
  private due(room: RoomKey, members: readonly Member[], ledger: boolean, now = Date.now()): string[] {
    const here = new Set(members.flatMap((m) => m.session ?? [])), waiting = this.waiting(room, now), owed = new Set(this.asks(room, now).map((a) => a.by));
    // 网络送来的，只有节点自己的会话认得出是哪一件
    const net = ledger ? members.filter((m) => m.session && SESSION_ID.test(m.session)) : [], moved = net.length ? this.rows(room, "kind IN ('net', 'back') AND rev > ?", now - MINUTE).flatMap((r) => [r.by_id, r.to_id]) : [];
    const has = (all: readonly Member[], id: string): boolean => all.some((m) => m.session === id), stirred = net.filter((m) => moved.includes(m.id));
    const known = (db.prepare('SELECT session FROM room_reads WHERE node = ? AND team = ?').all(room.node, room.team) as { session: string }[]).map((r) => r.session);
    return [...new Set([...waiting, ...here, ...known])].filter((id) => {
      const r = this.reader(room, id);
      if (now < (this.missed.get(id) ?? 0)) return false;
      if (waiting.has(id) || (r && ours(r.round) && now - r.read_at < ASKED_MS) || has(stirred, id)) return true;
      return r ? now - r.read_at >= QUIET_MS && (owed.has(id) || has(net, id)) : here.has(id);
    });
  }

  /** 网络那本账，从上次看到的往后。这台还没有这个地址的，过一阵再问 */
  private async ledger(person: string, room: RoomKey, members: readonly Member[]): Promise<boolean> {
    if ((this.noLedger.get(room.node) ?? 0) > Date.now()) return false;
    const key = keyOf(room), whole = Date.now() - (this.whole.get(key) ?? 0) >= OLD_MS;
    const { seq } = whole ? { seq: null } : db.prepare('SELECT MAX(net_seq) AS seq FROM room_says WHERE node = ? AND team = ?').get(room.node, room.team) as { seq: number | null };
    const ask = (after: number | null) => this.sessions.askNode(person, room.node, `/team?${new URLSearchParams({ name: room.team, limit: '200', ...(after === null ? {} : { after: String(after) }) })}`);
    let got = await ask(seq);
    // 那台重启过，账上的先后从头数起了：手上记的不作数，整本再读一遍
    if (got.ok && seq !== null && Number.isSafeInteger(got.seq) && (got.seq as number) < seq) {
      db.prepare('UPDATE room_says SET net_seq = NULL WHERE node = ? AND team = ?').run(room.node, room.team);
      got = await ask(null);
    }
    if (!got.ok) { if (older(got)) this.noLedger.set(room.node, Date.now() + OLD_MS); return false; }
    if (whole) this.whole.set(key, Date.now());
    const all = Array.isArray(got.messages) ? got.messages : [];
    if (all.length) withImmediateTx(() => { for (const m of all) if (object(m)) this.entry(room, m, members); });
    return true;
  }
  /** 账上的一件，和它的回执。原话那台过一阵就只剩开头：读到过整句的，留着整句 */
  private entry(room: RoomKey, m: JsonObject, members: readonly Member[]): void {
    // 那台的钟许快一点：读到的时候已经发生了，晚不过此刻
    const now = Date.now(), when = (v: unknown): number | null => { const t = instant(v); return t ? Math.min(t, now) : null; }, task = word(m.task, 80), at = when(m.at);
    if (!task || /\s/.test(task) || !at || typeof m.text !== 'string' || !Number.isSafeInteger(m.seq)) return;
    const by = partyOf(m.from, members), to = partyOf(m.to, members), id = `net:${task}`, done = when(m.done_at), dead = m.state === 'dead';
    const trip = { got_at: when(m.taken_at) ?? done, done_at: done ?? (dead ? now : null), failed: dead ? 'dead' : '', net_seq: m.seq as number }, text = noSecrets(m.text.slice(0, WHOLE_MAX)), cut = m.cut === true ? 1 : 0;
    if (!this.add(room, { id, at, kind: 'net', by_kind: by.kind, by_id: by.id, by_name: by.name, by_harness: by.harness, to_id: to.id, to_name: to.name, to_harness: to.harness, text, cut, ...trip })) {
      const [was] = this.rows(room, 'id = ?', id);
      if (was.net_seq !== m.seq || (was.cut && !cut)) this.set(room, id, { ...trip, done_at: trip.done_at === null ? null : was.done_at ?? trip.done_at, ...(was.cut && !cut ? { text, cut } : {}) });
    }
    const { receipt } = m, words = object(receipt) && typeof receipt.text === 'string' ? receipt.text : '';
    if (words) this.add(room, { id: `${id}:back`, at: Math.max(when((receipt as JsonObject).at) ?? done ?? now, at + 1), kind: 'back', by_kind: to.kind, by_id: to.id, by_name: to.name, by_harness: to.harness, to_id: by.id, to_name: by.name, to_harness: by.harness, text: noSecrets(words), cut: (receipt as JsonObject).cut === true ? 1 : 0, re: id });
  }
  private tasks(room: RoomKey): Set<string> {
    return new Set(this.rows(room, "kind = 'net' AND at > ?", Date.now() - ASKED_MS).map((r) => r.id.slice(4)));
  }

  /** 一个会话从上次看到的地方往后读。中间断了的不记，下一趟从原来的地方再来 */
  private async read(person: string, room: RoomKey, session: string, members: readonly Member[], ledger: boolean): Promise<void> {
    const home = await this.sessions.homeOf(person, session, room.node);
    if (!home) { this.missed.set(session, Date.now() + NOWHERE_MS); return; }
    const page = async (ask: PageAsked) => {
      const got = await this.sessions.glance(person, home, session, { chars: PIECE, ...ask });
      if (got.ok) this.missed.delete(session); else this.missed.set(session, Date.now() + QUIET_MS);
      return got;
    };
    const was = this.reader(room, session), [oldest] = was ? [] : this.open(room, session, []);
    if (!was && !oldest) {
      const start = await page({ limit: 1 });
      if (start.ok) this.keep(room, session, beginAt(start), true);
      return;
    }
    const first = await page({ limit: 100, ...(was && was.seq >= 0 ? { after: was.seq } : {}) });
    if (!first.ok) return;
    let events = first.events as unknown as Heard[], next = first.next as number | undefined;
    const anew = first.anew === true, more = () => !!was && !anew && next !== undefined && next > was.seq + 1;
    for (let n = 1; more() && n < PAGES_MAX; n++) {
      const back = await page({ limit: 100, before: next });
      if (!back.ok) return;
      events = [...back.events as unknown as Heard[], ...events]; next = back.next as number | undefined;
    }
    if (anew) this.halts.delete(session);
    const at = Date.now(), halts = this.halts.get(session), seen: Look = { events, ...(object(first.now) ? { now: first.now as unknown as Look['now'] } : {}), anew, at, ...(halts ? { halts } : {}) };
    // 他说的时候没读到它的记录（那台没连上）：从说的那一刻往后看。隔得太久、中间没读全一段的：手上那一轮的收尾在不在里面，不知道
    const from: Reader = !was ? { seq: seqBefore(events, oldest!.row.at) ?? (events[0]?.seq ?? 0) - 1, round: { mine: [], net: [] } } : more() ? { seq: (events[0]?.seq ?? was.seq + 1) - 1, round: { mine: [], net: [] } } : was;
    // 网络送来的、账上还没有的：再读一遍账。还是没有的，不是这间房的
    if (ledger && look(from, seen, this.open(room, session, events), this.tasks(room)).strangers.length) await this.ledger(person, room, members);
    withImmediateTx(() => {
      const mine = this.open(room, session, events), who = members.find((m) => m.session === session);
      if (more()) for (const m of mine) if (m.got) this.set(room, m.id, { done_at: at, failed: 'gap' });
      this.note(room, session, home, look(from, seen, more() ? mine.filter((m) => !m.got) : mine, this.tasks(room)), mine.map((m) => m.row), who, at);
      this.unseen(room, mine.map((m) => m.row), first, at);
    });
    await this.fill(room, session, page);
  }

  /** 看到了什么，照着记。时刻有的是那台的钟：不早于它回的那一句 */
  private note(room: RoomKey, session: string, home: string, seen: Seen, rows: readonly Row[], who: Member | undefined, now: number): void {
    const his = new Map(rows.map((r) => [r.id, r])), after = (at: number, ids: readonly string[]) => Math.max(at, ...ids.map((id) => (his.get(id)?.at ?? 0) + 1));
    // 到它眼前了，原话不用再送：像密码、令牌的一段不长留
    for (const g of seen.got) this.set(room, g.id, { got_at: after(g.at, [g.id]), seq: g.seq, held: '', held_at: null, failed: '', gone_at: null, text: noSecrets(his.get(g.id)?.text ?? '') });
    const told = (t: Seen['ends'][number], kind: 'end' | 'word'): void => {
      const mine = t.mine.flatMap((id) => his.get(id) ?? []), last = mine.at(-1), net = t.net.at(-1);
      // 等着它的几句都不在了：说的是什么、回的是谁，摆出来也看不懂
      if (!last && !net) return;
      const by = who ?? (last && { id: last.to_id, name: last.to_name, harness: last.to_harness });
      const re = last?.id ?? (net ? netId(net) : ''), [start] = !last && net ? this.rows(room, 'id = ?', re) : [], at = Math.max(after(t.at, t.mine), (start?.at ?? 0) + 1);
      if (by) this.add(room, { id: `${kind}:${session}:${t.seq}`, at, kind, by_kind: 'agent', by_id: by.id, by_name: by.name, by_harness: by.harness, text: noSecrets(t.text), cut: t.cut ? 1 : 0, re, aside: mine.length && mine.every((m) => m.aside === mine[0].aside) ? mine[0].aside : '', home, session, seq: t.seq });
      if (kind === 'end') for (const m of mine) this.set(room, m.id, { done_at: at, failed: '' }, 'done_at IS NULL');
    };
    for (const t of seen.firsts) told(t, 'word');
    for (const t of seen.ends) told(t, 'end');
    for (const o of seen.over) for (const id of o.mine) this.set(room, id, { done_at: after(o.at, [id]), failed: o.why }, 'done_at IS NULL');
    // 他在房间外面回过它了：那以前问他的不再等他，只答了其中几件的，剩下的还等着
    for (const o of seen.outside) for (const r of this.rows(room, "kind = 'end' AND session = ? AND at < ? AND moved_at IS NULL", session, o.at)) {
      const got = answeredIn(closingOf(r), o.text);
      if (got) this.set(room, r.id, { moved: got.moved, ...(got.over ? { moved_at: o.at } : {}) });
    }
    this.keep(room, session, seen.reader);
    if (seen.ends.length + seen.got.length) console.log(JSON.stringify({ source: 'rooms', node: room.node, session, got: seen.got.length, ends: seen.ends.length, at: new Date(now).toISOString() }));
  }

  /** 它停着：收下了的一句，记录里没有，排着的里面也没有 */
  private unseen(room: RoomKey, rows: readonly Row[], page: JsonObject, now: number): void {
    if (!atRest(page.now)) return;
    const queued = new Set((Array.isArray(page.queued) ? page.queued as JsonObject[] : []).map((q) => q.said));
    for (const r of rows) if (['', 'step', 'round', 'click'].includes(r.held) && now - (r.held_at ?? r.at) > UNSEEN_MS && !this.names(r.id).some((n) => queued.has(n))) this.set(room, r.id, { held: '', failed: 'unseen' }, "got_at IS NULL AND done_at IS NULL AND gone_at IS NULL AND failed = ''");
  }

  /** 太长、先只有开头的收尾，接着读全 */
  private async fill(room: RoomKey, session: string, page: (ask: PageAsked) => Promise<UserResult<JsonObject>>): Promise<void> {
    for (const { id, seq, tries } of this.rows(room, "session = ? AND kind IN ('end', 'word') AND cut = 1 AND tries < 3 ORDER BY at DESC LIMIT 3", session)) {
      const texts: string[] = [];
      let cut = true, read = true;
      for (let skip = 0; cut && read && skip < WHOLE_MAX; skip += PIECE) {
        const r = await page({ before: seq! + 1, limit: 1, skip }), e = r.ok ? (r.events as unknown as Heard[]).find((x) => x.seq === seq) : undefined, blocks = (e?.content ?? []).filter((b) => b.type === 'text');
        read = !!e; cut = blocks.some((b) => b.cut);
        blocks.forEach((b, n) => { texts[n] = (texts[n] ?? '') + (b.text ?? ''); });
      }
      if (read) this.set(room, id, { text: noSecrets(texts.join('\n').trim()), cut: cut ? 1 : 0, tries: 3 });
      else this.set(room, id, { tries: tries + 1 });
    }
  }

  /** 房里说过的，和还等着他的几件。since：上次以后变过的；before：再往前翻的。more：从哪一刻往前还有。读一趟读得久的先给手上有的，写明还在读 */
  async says(person: string, room: RoomKey, { since, before }: { since?: number; before?: number }, browser: string | undefined): Promise<UserResult<JsonObject>> {
    const may = this.sessions.permit(person);
    if ('ok' in may) return may;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = before !== undefined || await Promise.race([this.follow(person, room).then(() => true), new Promise<boolean>((done) => { timer = setTimeout(() => done(false), PATIENCE_MS); })]);
    clearTimeout(timer);
    const still = this.sessions.permit(person);
    if ('ok' in still) return still;
    const rev = this.top(room), asks = this.asks(room), mark = browser ? browserMark(browser) : '', rows = since ? this.rows(room, 'rev > ? ORDER BY at, id', since) : this.rows(room, 'at < ? AND gone_at IS NULL ORDER BY at DESC, id DESC LIMIT ?', before ?? Number.MAX_SAFE_INTEGER, FIRST + 1).reverse();
    const cut = !since && rows.length > FIRST, says = cut ? rows.slice(1) : rows, trouble = this.ran.get(keyOf(room))?.trouble;
    // 还等着他的，早过这一页的也一起给：清单上写着几件，点进来就摆着几件
    const early = cut && before === undefined ? asks.filter((a) => a.at < says[0].at).flatMap((a) => this.rows(room, 'id = ?', a.id)) : [];
    return this.sessions.audit(person, room.node, 'room-read', null, {
      ok: true, rev, says: [...early, ...says].map((r) => shown(r, mark)), asks: asks.map(({ id, part, replies }) => ({ id, ...(part ? { replies } : {}) })), ...(cut ? { more: says[0].at + 1 } : {}), ...(read ? {} : { reading: true }),
      ...(trouble ? { trouble: { code: trouble.code, error: trouble.error } } : {}), ...((this.noLedger.get(room.node) ?? 0) > Date.now() ? { ledger: false } : {}),
    });
  }

  // —— 说一句 ——

  private his(person: string, room: RoomKey, id: string): Row | undefined {
    return this.rows(room, "id = ? AND kind = 'page' AND by_id = ?", id, person)[0];
  }
  private answer(room: RoomKey, id: string): UserResult<JsonObject> {
    const [row] = this.rows(room, 'id = ?', id);
    return row ? { ok: true, said: shown(row) } : fail(404, 'room_said_unknown', '房里没有这一句');
  }

  /** 说给房里的一位。先记下再送：两边同时读着也不会丢。没送成的当场收掉，话还在他的输入框里；没收到准信的留着，照同一个编号再送 */
  async say(person: string, room: RoomKey, { to, text, re = '', aside, requestId }: RoomWords, own: OwnWords, browser: Browser | undefined): Promise<UserResult<JsonObject>> {
    const may = this.sessions.permit(person);
    if ('ok' in may) return may;
    const [was] = this.rows(room, 'id = ?', requestId);
    if (was && (was.by_id !== person || was.text !== text || was.to_id !== to)) return fail(409, 'room_say_conflict', '这个编号已经用来说过别的话了');
    // 上一次没说成、收掉了的，同一个编号再来：等他在那台点「允许」的时候，几秒就来一次
    const fell = !!was && was.gone_at !== null && was.held === 'no';
    if (was && !fell) return this.answer(room, requestId);
    if (isGoalCommand(text)) return fail(409, 'room_command', '「/goal」是命令，不在房里说：到它的会话页上发。');
    const got = await this.roster(person, room.node);
    if (!got.ok) return got;
    const member = got.teams.find((t) => t.name === room.team)?.members.find((m) => m.id === to);
    if (!member) return fail(404, 'room_member_gone', '房里没有这一位了，这句没有送出去');
    const { session } = member;
    if (!session) return fail(409, 'room_member_unknown', '它还没报上来是哪个会话，这句没有送出去');
    if (re && this.rows(room, "id = ? AND kind = 'end'", re)[0]?.by_id !== to) return fail(409, 'room_re_invalid', '回的那一件不是它问的');
    const home = await this.sessions.homeOf(person, session, room.node);
    if (!home) return fail(404, 'room_session_unknown', '哪台的清单上都没有它的会话，这句没有送出去');
    // 它的记录此刻走到哪了：以后认这一句只往后找，早先在别处说过的同一句不算。没读到的照时刻找
    const start = await this.sessions.glance(person, home, session, { limit: 1, chars: 1 }), base = start.ok ? beginAt(start).seq : null;
    if (start.ok) this.keep(room, session, beginAt(start), true);
    const at = Date.now(), row = { at, to_name: member.name, to_harness: member.harness, re, aside: aside ? to : '', home, session, base, browser: browser ? browserMark(browser.id) : '', held: 'sending' as const, held_at: at };
    const added = withImmediateTx(() => {
      // 一间房只有一位负责人（idx_room_people_chief）：已经有了的，这一句什么也不做
      db.prepare("INSERT INTO room_people (node, team, person, role, added_by, added_at) VALUES (?, ?, ?, 'chief', ?, ?) ON CONFLICT DO NOTHING").run(room.node, room.team, person, person, at);
      return fell ? this.set(room, requestId, { ...row, failed: '', gone_at: null }, "held = 'no' AND gone_at IS NOT NULL") : this.add(room, { id: requestId, kind: 'page', by_kind: 'person', by_id: person, by_name: may.display_name, to_id: to, text, ...row });
    });
    if (!added) return this.answer(room, requestId);
    const no = await this.send(person, room, this.rows(room, 'id = ?', requestId)[0], own, browser, false);
    return no ?? this.answer(room, requestId);
  }

  /** 送进那个会话，照那台说的记。again：又送一遍的，送不进去也留着，写明为什么 */
  private async send(person: string, room: RoomKey, { id, home, session, text, tries }: Row, { timeZone }: OwnWords, from: Browser | undefined, again: boolean): Promise<UserFailure | undefined> {
    const browser = shownTo(session, from), own: OwnWords = { ...(timeZone ? { timeZone } : {}), ...(browser ? { browser } : {}) }, held = (state: Row['held'], more: Partial<Row> = {}) => this.set(room, id, { held: state, held_at: Date.now(), failed: '', ...more }, "held = 'sending'");
    let sent: UserResult<JsonObject>;
    try { sent = await this.sessions.act(person, home, session, { kind: 'steer', text, requestId: id, own }); } catch (error) { held('lost', { tries: tries + 1 }); throw error; }
    if (sent.ok) {
      const { until } = sent;
      // 送得进去就读得到：刚才那台没连上、歇着不读的，这就接着读
      this.missed.delete(session);
      held(sent.delivered === 'queued' ? until === 'step' || until === 'click' ? until : 'round' : sent.window === true || sent.woken === true ? '' : 'step');
      return undefined;
    }
    // 没收到准信：不当排着的（session-deliver.ts 会以为它自己进去了），留在这里照同一个编号再送
    if (unclear(sent)) { this.sessions.unsaid(person, id); held('lost', { tries: tries + 1 }); return undefined; }
    if (again) { held(passing(sent) ? 'lost' : 'no', { tries: tries + 1, failed: whyOf(sent) }); return sent; }
    // 没说成的不算说过。留个记号：别的开着的页面照着它去掉，同一个编号再来的也认得
    held('no', { failed: whyOf(sent), gone_at: Date.now() });
    return sent;
  }

  /** 从这个浏览器说的、还没送到的几句，先说的在前：页面开着的时候拿原来的编号再送 */
  held(person: string, browser: string | undefined): readonly (RoomKey & { said: string })[] {
    const now = Date.now();
    // 送到一半断了的（服务重启），也照没收到准信的算
    for (const r of db.prepare("SELECT node, team, id FROM room_says WHERE held = 'sending' AND held_at < ?").all(now - STALE_MS) as unknown as (RoomKey & { id: string })[]) this.set(r, r.id, { held: 'lost' }, "held = 'sending'");
    return browser ? db.prepare("SELECT node, team, id AS said FROM room_says WHERE held = 'lost' AND failed <> 'stopped' AND by_id = ? AND browser = ? AND gone_at IS NULL AND at > ? ORDER BY at, id").all(person, browserMark(browser), now - TOO_OLD_MS) as unknown as (RoomKey & { said: string })[] : [];
  }

  /** 没送到的一句再送一遍。hand：他亲手点的「再送一次」，隔久了的、换了浏览器的、先前送不进去的都再试 */
  async again(person: string, room: RoomKey, said: string, own: OwnWords, browser: Browser | undefined, hand: boolean): Promise<UserResult<JsonObject>> {
    const may = this.sessions.permit(person);
    if ('ok' in may) return may;
    const row = this.his(person, room, said), now = Date.now(), mark = browser ? browserMark(browser.id) : '';
    if (!row) return fail(404, 'room_said_unknown', '房里没有你说的这一句');
    const kept = hand ? undefined : now - row.at > TOO_OLD_MS ? 'old' : row.browser !== mark ? 'browser' : row.failed === 'stopped' ? 'stopped' : undefined;
    if (kept) return { ok: true, kept };
    if (!this.set(room, said, { held: 'sending', held_at: now, ...(hand ? { browser: mark } : {}) }, `held ${hand ? "IN ('lost', 'no')" : "= 'lost'"} AND got_at IS NULL AND gone_at IS NULL`)) return this.answer(room, said);
    const no = await this.send(person, room, row, own, browser, true);
    return hand && no ? no : this.answer(room, said);
  }

  /** 撤回来：还在这里的当场收掉；排在那台的，去那台撤 */
  async recall(person: string, room: RoomKey, said: string, requestId: string, browser: Browser | undefined): Promise<UserResult<JsonObject>> {
    const may = this.sessions.permit(person);
    if ('ok' in may) return may;
    const row = this.his(person, room, said), taken = (recalled: boolean): UserResult<JsonObject> => ({ ok: true, recalled });
    if (!row) return fail(404, 'room_said_unknown', '房里没有你说的这一句');
    if (row.gone_at !== null) return taken(true);
    if (this.set(room, said, { gone_at: Date.now() }, "held IN ('lost', 'no') AND got_at IS NULL")) return taken(true);
    if (row.held === 'sending') return fail(409, 'room_said_going', '正在送，过几秒再撤');
    if (row.got_at !== null || (row.held !== 'round' && row.held !== 'click')) return taken(false);
    const got = await this.sessions.recall(person, row.home, row.session, this.names(said).at(-1)!, requestId, shownTo(row.session, browser));
    if (!got.ok) return got;
    // 撤回来了的，那台说准了没送到（held 不是 lost）；来不及的，它已经进去了，等记录里看见
    this.set(room, said, got.recalled === true ? { gone_at: Date.now(), held: '' } : { held: '' }, 'got_at IS NULL');
    return taken(got.recalled === true);
  }

  /** 从房间外面（它的会话窗口里）撤回来了一句：是在哪间房里说的，那里也收掉，不留着等到写成「没送到」。said 是它送进那个会话时的编号 */
  takenBack(person: string, home: string, session: string, said: string): void {
    const all = db.prepare("SELECT node, team, id FROM room_says WHERE kind = 'page' AND by_id = ? AND home = ? AND session = ? AND got_at IS NULL AND gone_at IS NULL").all(person, home, session) as unknown as (RoomKey & { id: string })[];
    for (const r of all) if (this.names(r.id).includes(said)) this.set(r, r.id, { gone_at: Date.now(), held: '' }, 'got_at IS NULL AND gone_at IS NULL');
  }

  /** 他要停这个会话手上的一轮：那以前没送到的，不再自己送。有哪间房看着它的，先看一眼它的记录走到哪了（glance），停的就是那一刻开着的一轮。
   *  回来的这个，那台说真停了再叫：房里还等着那一轮的，写成没做完（room-rounds.ts 的 halts），不等他回到房间才读 */
  async stopped(person: string, home: string, session: string, glance: () => Promise<UserResult<JsonObject>>): Promise<() => void> {
    const all = db.prepare("SELECT node, team, id FROM room_says WHERE held = 'lost' AND by_id = ? AND home = ? AND session = ? AND gone_at IS NULL").all(person, home, session) as unknown as (RoomKey & { id: string })[];
    for (const r of all) this.set(r, r.id, { failed: 'stopped' });
    const rooms = db.prepare('SELECT node, team, seq FROM room_reads WHERE session = ?').all(session) as unknown as (RoomKey & { seq: number })[];
    if (!rooms.length) return () => {};
    let timer: ReturnType<typeof setTimeout> | undefined, late = false;
    const page = glance().catch(() => undefined);
    // 先问到再停，停了以后才来的就分得开。那台答得慢，不叫他等：答回来的也许已经是停了以后的，连同停之前房里读到的那一件一起记
    await Promise.race([page, new Promise<void>((done) => { timer = setTimeout(() => { late = true; done(); }, GLANCE_MS); })]);
    clearTimeout(timer);
    return () => void page.then((got) => {
      if (!got?.ok) return;
      this.halts.set(session, [...this.halts.get(session) ?? [], { seq: beginAt(got).seq, at: Date.now(), ...(late ? { since: Math.max(...rooms.map((r) => r.seq)) } : {}) }].slice(-HALTS));
      for (const room of rooms) void this.follow(person, room, 0);
    });
  }
}

/**
 * 启动自检：别处说的一轮、别处送来的一件，收尾进不了房间的记录；没送到的一句，只在那间房里、替说它的那个人、从他当时那个浏览器、半天以内再送。
 * 每一样都有一个会过的对照。库里写的两行当场回滚，节点那头只数有没有去问
 */
export function roomsSelfCheck(): { ok: boolean; reason: string | null } {
  const no = (reason: string) => ({ ok: false, reason }), text = 'self-probe', content = [{ type: 'text', text }], told: Heard = { type: 'assistant/message', seq: 2, time: 2, content };
  const ends = (first: Partial<Heard>): boolean => look({ seq: 0, round: null }, { events: [{ type: 'user/message', seq: 1, time: 1, content, ...first }, told], now: { state: 'idle' }, at: DAY }, [{ id: 'here', names: ['here'], text, base: 0 }], new Set(['here'])).ends.length > 0;
  const sent = (task: string): Partial<Heard> => ({ from: 'a2a-relay', content: [{ type: 'text', text: `[A2A direct] (task ${task}) from "self-probe" sent:\n\n${text}` }] });
  let asked = 0;
  const room = { node: 'peer_self-probe', team: text }, person = 'user:~self-probe', id = 'self-probe-' + randomUUID(), now = Date.now();
  const mine: Browser = { id: 'self-probe-mine', name: text }, other: Browser = { id: 'self-probe-other', name: text };
  const self = Object.create(RoomService.prototype, { sessions: { value: { permit: () => ({}), act: () => { asked++; return new Promise<never>(() => {}); } } } }) as RoomService;
  /** 到头一次等节点之前都是当场做完的：回来时有没有去问，已经定了 */
  const goes = (who: string, where: RoomKey, said: string, browser: Browser): boolean => { const before = asked; self.again(who, where, said, {}, browser, false).catch(() => {}); return asked > before; };
  db.exec('BEGIN IMMEDIATE');
  try {
    if (ends({ said: 'there' })) return no('round-from-elsewhere');
    if (ends(sent('there'))) return no('task-from-elsewhere');
    if (!ends({ said: 'here' }) || !ends(sent('here'))) return no('round-not-kept');
    const put = db.prepare("INSERT INTO room_says (node, team, id, rev, at, kind, by_kind, by_id, text, home, session, browser, held) VALUES (?, ?, ?, 1, ?, 'page', 'person', ?, ?, ?, 'claude-code:self-probe', ?, 'lost')");
    for (const [said, at] of [[id, now], [id + '-old', now - TOO_OLD_MS - MINUTE]] as const) put.run(room.node, room.team, said, at, person, text, room.node, browserMark(mine.id));
    if (goes(person, room, id, other)) return no('sent-from-other-browser');
    if (goes(person + '-2', room, id, mine)) return no('sent-for-other-person');
    if (goes(person, { ...room, team: text + '-2' }, id, mine)) return no('sent-in-other-room');
    if (goes(person, room, id + '-old', mine)) return no('sent-too-late');
    return goes(person, room, id, mine) ? { ok: true, reason: null } : no('not-sent');
  } catch { return no('error'); } finally {
    try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ }
  }
}

/** 这个时刻以前、手上最后的一件是第几件 */
const seqBefore = (events: readonly Heard[], at: number): number | undefined => events.filter((e) => (e.time ?? Infinity) < at).at(-1)?.seq;
const netId = ({ task, back }: Net): string => `net:${task}${back ? ':back' : ''}`;
/** 头一次看一个会话：从它此刻说到的地方往后。它正忙着的那一轮，不是这间房起的头 */
const beginAt = ({ events, now }: JsonObject): Reader => ({ seq: ((events as Heard[]).at(-1)?.seq) ?? -1, round: atRest(now) ? null : { mine: [], net: [] } });
