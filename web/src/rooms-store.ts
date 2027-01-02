/**
 * 「聊天室」手上的东西放在一处：哪几间房、房里说过什么、正在送的、点了还没送出去的。换一页再回来还在，正在送的照样送完。
 * 各台的会话清单和「会话」页读的是同一份（use-session-desk.tsx），读到了就交过来（hear），这里不另去读。别的从哪读、送到哪都经 Doors；不碰 React，scripts/rooms-unit.mjs 拿假的直接测。一句话到了哪一步由读回来的记录说，这里不先替它写；没读到的写没读到，不写成没有。
 */
import type { Reply } from '../../server/src/closing-words.ts';
import { quotedIn } from '../../server/src/closing-words.ts';
import type { Waits } from './cordis-shell/conversation-datasource.ts';
import { memberOf } from './room-members.ts';
import { saidOf, whoOf, type Open, type Row } from './room-says.ts';
import { shortNames, type Answer, type Person, type Room, type Said, type Who } from './room-view.ts';
import type { getRooms, getSays, Listed, RoomKey, RoomRow, sayAgain, sayIn, takeBack, Told } from './rooms-api.ts';
import { inPlace, nextRead, placesOf, type NodeList, type NodeRow, type Row as SessionRow } from './sessions-view.ts';
import { replyText } from './todo-view.ts';

/** 读写各走哪个门（use-rooms.ts 给真的）。me：登录着的是谁，没登录是 null；id：一句话的编号；live：登录的还是不是原来那一位 */
export interface Doors {
  readonly me: () => Promise<Person | null>; readonly rooms: typeof getRooms; readonly says: typeof getSays;
  readonly say: typeof sayIn; readonly again: typeof sayAgain; readonly recall: typeof takeBack;
  readonly id: () => string; readonly live: () => boolean;
}

/** 各台的会话清单。lists：还没读到是 null；rows：清单上的一行行，等他的、停在哪都补上了；known：问清了是谁在看；problem：没读成，gone：不让看了；again：那一台马上再读一遍 */
export interface Heard { readonly lists: readonly NodeList[] | null; readonly rows: readonly SessionRow[]; readonly known: boolean; readonly problem?: string; readonly gone?: boolean; readonly again: (node: string) => unknown }
const SILENT: Heard = { lists: null, rows: [], known: false, again: () => {} };
/** 一间房读来的。rows 照编号放，后读到的换掉先读到的；n：动过几回 */
interface Book { rev: number; readonly rows: Map<string, Row>; asks: readonly Open[]; more?: number; ledger?: false; reading?: true; at: number; n: number }
interface Roster { readonly rooms: readonly RoomRow[]; readonly old?: true; readonly problem?: string; readonly at: number }
/** 一间房里他手上的：to：正看着哪一位，话就说给哪一位，全页只有这一个；words：框里写着、还没发的；meant：框里这几个字原来是写给谁的；about：回哪一件（null：不算回它问的）；why：刚才没送过去，为什么 */
export interface Draft { readonly words: string; readonly to?: string; readonly meant?: { readonly to: string; readonly words: string }; readonly about?: string | null; readonly why?: string }
const BLANK: Draft = { words: '' };
/** 框里还留着写给别的一位的话：写给谁的 */
export const strayOf = ({ words, to, meant }: Draft): string | undefined => (meant && meant.to !== to && words.includes(meant.words) ? meant.to : undefined);
/** 说一句带着的：回的是哪一次收尾、是不是以前单独聊的那一段里的 */
export interface With { readonly re?: string; readonly aside?: true }
/** 页面看到的。rooms：还没读齐是 null；settled：各台的会话清单都到了（哪台太慢，不再等它），谁说得进话看得准了；silent：哪几台给不出房间、为什么；canvases：到哪台的画布上去建队 */
export interface RoomsNow {
  readonly me: Person | null; readonly rooms: readonly Room[] | null; readonly settled: boolean; readonly problem?: string;
  readonly silent: readonly { readonly where: string; readonly text: string }[]; readonly canvases: readonly { readonly where: string; readonly href: string }[];
}

/** 哪台慢，最多等它这么久就先摆；点了回答留这么久给他收回；双击的第二下不算；没收到准信的那一句，同一句话多久以内还用原来的编号（那台记十分钟） */
const PATIENCE = 2_500, HOLD = 5_000, TWICE = 600, SAME_FOR = 9 * 60_000;
/** 手上留几间房的记录 */
const KEEP = 4;
export const roomId = ({ node, team }: RoomKey): string => `${node}:${team}`;
const keyOf = (id: string): RoomKey => { const cut = id.indexOf(':'); return { node: id.slice(0, cut), team: id.slice(cut + 1) }; };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const never = (): AbortSignal => new AbortController().signal;

export class RoomsStore {
  private readonly doors: Doors;
  private me: Person | null = null;
  private heard: Heard = SILENT;
  private readonly rosters = new Map<string, Roster>();
  /** 头一次去读房间、还在路上的几台 */
  private readonly fetching = new Set<string>();
  private readonly books = new Map<string, Book>();
  private readonly troubles = new Map<string, string>();
  /** 自己手上的几句：正在送的、点了还没送出去的（soon）。服务端的记录里有了，就照记录的 */
  private readonly mine = new Map<string, { readonly room: string; readonly row: Row }>();
  /** 要他去那台电脑上点「允许」的：那一句的编号 → 短码，和不等了 */
  private readonly codes = new Map<string, string>();
  private readonly quits = new Map<string, AbortController>();
  private readonly holds = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly go: (last?: boolean) => void }>();
  private readonly doubts = new Map<string, { readonly id: string; readonly at: number }>();
  private readonly drafts = new Map<string, Draft>();
  /** 摆好的一句句，没动过的不重算 */
  private readonly laid = new Map<string, { readonly stamp: string; readonly says: readonly Said[] }>();
  private readonly going = new Map<string, Promise<void>>();
  /** 替正开着的这一间催过哪台再读，几时催的 */
  private readonly urged = new Map<string, number>();
  private order: readonly string[] = [];
  private open = '';
  private due = 0;
  private spoke = 0;
  private clicked = 0;
  private late = false;
  private now: RoomsNow = { me: null, rooms: null, settled: false, silent: [], canvases: [] };
  private readonly ears = new Set<() => void>();
  private readonly tells = new Set<(text: string) => void>();
  constructor(doors: Doors) { this.doors = doors; }

  readonly subscribe = (on: () => void): (() => void) => { this.ears.add(on); return () => { this.ears.delete(on); }; };
  readonly get = (): RoomsNow => this.now;
  /** 点了没办成的，为什么：旁边没有地方写的，页面弹一句 */
  readonly onTold = (on: (text: string) => void): (() => void) => { this.tells.add(on); return () => { this.tells.delete(on); }; };

  // —— 读 ——

  /** 进到这一页：次序重新排一遍，以后就不动了，正看着的那一行不跑 */
  enter(): () => void { this.order = []; this.late = false; const t = setTimeout(() => { this.late = true; this.draw(); }, PATIENCE); this.draw(); return () => clearTimeout(t); }
  /** 各台的会话清单读到了新的。头一次见到的那台，房间马上去读 */
  hear(heard: Heard): void {
    // 还没问清是谁在看的，照旧摆上一回读到的
    this.heard = heard.known || heard.gone ? heard : { ...this.heard, again: heard.again };
    if (heard.gone) this.forget();
    const on = this.paired().map((n) => n.id);
    if (this.heard.lists) for (const id of [...this.rosters.keys()]) if (!on.includes(id)) this.rosters.delete(id);
    this.draw();
    for (const id of on) if (!this.rosters.has(id) && !this.fetching.has(id)) { this.fetching.add(id); void this.readRoster(id, never()).finally(() => this.fetching.delete(id)); }
  }
  private paired(): NodeRow[] { return (this.heard.lists ?? []).flatMap(({ node }) => (node.paired ? [node] : [])); }
  /** 是谁在看，各台有哪几间房 */
  async readAll(signal: AbortSignal): Promise<void> {
    await Promise.all([this.doors.me().then((me) => { if (!signal.aborted) { this.me = me; this.draw(); } }), ...this.paired().map((n) => this.readRoster(n.id, signal))]);
  }
  private async readRoster(id: string, signal: AbortSignal): Promise<void> {
    const at = Date.now(), r = await this.doors.rooms(id, signal);
    if (signal.aborted) return;
    // 这一回没读成的，留着上回读到的几间
    this.rosters.set(id, r.ok ? { ...r.data, at } : { rooms: r.unavailable ? [] : this.rosters.get(id)?.rooms ?? [], problem: r.text, at: this.rosters.get(id)?.at ?? 0 });
    const open = this.nowOpen(), row = open && this.rowOf(open), book = this.books.get(open);
    // 清单上又多了一件等他的，正开着的这一间马上再读
    if (row && book && row.asks.some((a) => !book.asks.some((b) => b.id === a.id))) this.due = 0;
    this.draw();
  }
  /** 正开着的这一间，房里几位的清单：他们有在做的，看得勤一点 */
  homes(): void {
    const room = this.room(this.nowOpen()), going = room?.members.some((m) => m.busy) || room?.says?.some((s) => s.trip && s.trip.done_at === undefined && !s.trip.failed), now = Date.now();
    if (!room || !(going || now - this.spoke < 60_000)) return;
    const old = now - (now - this.spoke < 20_000 ? 4_000 : 10_000), read = (id: string) => Math.max(this.urged.get(id) ?? 0, this.heard.lists?.find((l) => l.node.id === id)?.asked ?? 0);
    for (const id of new Set(room.members.flatMap((m) => (m.home ? [m.home.node] : [])))) if (read(id) < old) { this.urged.set(id, now); this.heard.again(id); }
  }
  /** 正开着的这一间说过的话：到时候了才读，只要变过的 */
  async follow(signal: AbortSignal): Promise<void> { const id = this.nowOpen(); if (id && Date.now() >= this.due) await this.read(id, signal); }
  private nowOpen(): string { return this.rowOf(this.open) ? this.open : ''; }
  private read(id: string, signal: AbortSignal): Promise<void> {
    const going = this.going.get(id);
    if (going) return going;
    const now = this.readSays(id, signal).finally(() => { if (this.going.get(id) === now) this.going.delete(id); });
    this.going.set(id, now);
    return now;
  }
  /** 在路上的那一回是办这件事以前问的：等它完了再问一回 */
  private async fresh(id: string): Promise<void> { await this.going.get(id); await this.read(id, never()); }
  private async readSays(id: string, signal: AbortSignal): Promise<void> {
    const was = this.books.get(id), r = await this.doors.says(keyOf(id), { since: was?.rev }, signal);
    if (signal.aborted) return;
    const room = this.room(id);
    this.due = Date.now() + (r.ok && r.data.reading ? 1_000 : Math.min(5_000, nextRead(!!room?.members.some((m) => m.busy), Date.now() - this.spoke)));
    if (!r.ok) { this.troubles.set(id, r.text); if (r.unavailable) this.books.delete(id); this.draw(); return; }
    // 倒回去了：那边换过一份记录，手上的都不算
    if (was && r.data.rev < was.rev) { this.books.delete(id); await this.readSays(id, signal); return; }
    const { rev, says, asks, more, reading, trouble, ledger } = r.data, book: Book = was ?? { rev, rows: new Map(), asks, at: 0, n: 0, ...(more === undefined ? {} : { more }) };
    for (const row of says) {
      if ('gone' in row) book.rows.delete(row.id); else book.rows.set(row.id, row);
      // 记录里有了、收走了，自己手上的那一份就不用了；正在送的等它有了答复再说
      if (!this.quits.has(row.id)) this.mine.delete(row.id);
    }
    if (says.length || !same(asks, book.asks)) book.n++;
    Object.assign(book, { rev, asks, ledger, reading, at: Date.now() });
    if (trouble) this.troubles.set(id, trouble); else this.troubles.delete(id);
    this.books.set(id, book);
    if (!was) for (const old of [...this.books.entries()].filter(([x]) => x !== this.open && x !== id).sort((a, b) => b[1].at - a[1].at).slice(KEEP - 1)) this.books.delete(old[0]);
    this.draw();
  }
  /** 再往前翻一段。回一句话的是没读成 */
  async older(id: string): Promise<string | undefined> {
    const book = this.books.get(id);
    if (!book?.more) return undefined;
    const r = await this.doors.says(keyOf(id), { before: book.more }, never());
    if (!r.ok) return r.text;
    // 手上已经有的，是跟着读过来的，比这一份新
    for (const row of r.data.says) if (!('gone' in row) && !book.rows.has(row.id)) book.rows.set(row.id, row);
    book.more = r.data.more; book.n++;
    this.draw();
    return undefined;
  }
  /** 看着哪一间 */
  pick(id: string): void { if (id === this.open) return; this.open = id; this.due = 0; this.draw(); }
  private forget(): void { for (const all of [this.rosters, this.books, this.troubles]) all.clear(); }

  // —— 说 ——

  draft(id: string): Draft { return this.drafts.get(id) ?? BLANK; }
  write(id: string, draft: Draft): void { if (Object.entries(draft).some(([, v]) => v !== undefined && v !== '')) this.drafts.set(id, draft); else this.drafts.delete(id); this.tell(); }
  /** 框里写着的发出去。没送过去的，字放回框里，后来又写了的接在后面 */
  async send(room: string, to: string, more: With, hand: object): Promise<void> {
    const { words, about } = this.draft(room), text = words.trim();
    if (!text) return;
    // 说完还停在这一位
    this.write(room, { words: '', to });
    const why = await this.say(room, to, text, more, hand);
    if (why !== undefined) this.giveBack(room, { words: text, to, about, why });
  }
  /** 看着哪一位，接着的话就说给哪一位。框里已经写了字的，字留着，记下原来是写给谁的 */
  aim(room: string, to: string): void {
    const now = this.draft(room), { words } = now, text = words.trim();
    if (now.to === to) return;
    const meant = strayOf(now) !== undefined ? now.meant : now.to !== undefined && text ? { to: now.to, words: text } : undefined;
    this.write(room, { words, to, ...(meant ? { meant } : {}) });
  }
  /** 撤回来的、没送过去的，字放回框里，后来又写了的接在后面。他这会儿看着别的一位的，不把他带走，只记下这几个字是写给谁的 */
  giveBack(room: string, { words, to, about, why }: Draft): void {
    const now = this.draft(room), more = now.words.trim() !== '', away = to !== undefined && now.to !== undefined && now.to !== to;
    this.write(room, { ...now, words: more ? `${words}\n${now.words}` : words, to: now.to ?? to, why, ...(more || away ? {} : { about }), ...(away ? { meant: { to, words: words.trim() } } : {}) });
  }
  /** 哪一间里有写了没发的：这一页先别自己换成新版 */
  get drafted(): boolean { return [...this.drafts.values()].some((d) => d.words.trim() !== '') || this.holds.size > 0; }

  /** 说一句。hand：是他亲手发的，点下去那一刻就算好。回一句话的是没送过去，为什么 */
  async say(room: string, to: string, text: string, { re, aside }: With, hand: object, { id: given, last }: { readonly id?: string; readonly last?: boolean } = {}): Promise<string | undefined> {
    const who = this.room(room)?.members.find((m) => m.who.id === to)?.who;
    if (given) this.mine.delete(given);
    if (!this.me || !who || !this.doors.live()) return '登录换过了，或者它已经不在这间房里，这句没有送出去。';
    // 刚才同一句没收到准信：还用那个编号，那边认得出是同一句，不会送两遍
    const key = JSON.stringify([room, to, text, re, aside]), doubt = this.doubts.get(key), id = doubt && Date.now() - doubt.at < SAME_FOR ? doubt.id : given ?? this.doors.id();
    this.spoke = Date.now();
    this.put(room, { id, at: this.after(room), kind: 'page', by: this.me, to: { ...who }, text, ...(re ? { re } : {}), ...(aside ? { aside: to } : {}), trip: { held: 'sending' } });
    const r = await this.wait(id, (waits) => this.doors.say(keyOf(room), { to, text, id, ...(re ? { re } : {}), ...(aside ? { aside } : {}) }, hand, never(), waits, last));
    if (!r.ok && r.unsure) await this.fresh(room);
    const inside = r.ok || !!this.books.get(room)?.rows.has(id);
    if (inside) this.doubts.delete(key); else if (!r.ok && r.unsure) this.doubts.set(key, { id, at: doubt?.id === id ? doubt.at : Date.now() });
    // 送到了的，先摆服务端记下的那一行，读到了再换
    if (r.ok && r.said) this.mine.set(id, { room, row: r.said }); else this.mine.delete(id);
    this.spoke = Date.now(); this.draw();
    void this.fresh(room);
    return inside || r.ok ? undefined : r.text;
  }
  /** 点了它写明的那几个字：先摆着，留几秒给他收回，再照原样回它一句 */
  settle(room: string, said: Said, picked: readonly Reply[], hand: object): void {
    const now = Date.now();
    if (!said.ask || !this.me || said.by.kind !== 'agent' || now - this.clicked < TWICE) return;
    this.clicked = now;
    const id = this.doors.id(), { by, ask: { ask }, aside } = said, text = replyText({ ask }, picked);
    this.put(room, { id, at: this.after(room), kind: 'page', by: this.me, to: { ...by }, text, re: said.id, ...(aside ? { aside } : {}), soon: id });
    const go = (last = false) => {
      clearTimeout(this.holds.get(id)?.timer); this.holds.delete(id);
      void this.say(room, by.id, text, { re: said.id, ...(aside ? { aside: true } : {}) }, hand, { id, last }).then((why) => { if (why) for (const on of [...this.tells]) on(`对「${by.name}」说的「${picked.map((p) => p.text).join('、')}」没有送过去。${why}`); });
    };
    this.holds.set(id, { timer: setTimeout(go, HOLD), go });
  }
  /** 这一页要关了：点了还没送出去的马上送 */
  flush(): void { for (const { go } of [...this.holds.values()]) go(true); }
  /** 回过的收回来。回一句话的是没收成 */
  async undo(room: string, { soon, said }: Answer, hand: object): Promise<string | undefined> {
    if (soon !== undefined) { clearTimeout(this.holds.get(soon)?.timer); this.holds.delete(soon); this.mine.delete(soon); this.draw(); return undefined; }
    const back = said === undefined ? undefined : await this.recall(room, said, hand);
    return typeof back === 'string' ? back : undefined;
  }
  /** 还没进去的撤回来，原话和说给谁的一起还他。回一句话的是没撤成，为什么 */
  async recall(room: string, said: string, hand: object): Promise<Draft | string> {
    const book = this.books.get(room), row = book?.rows.get(said) ?? this.mine.get(said)?.row, r = await this.wait(said, (waits) => this.doors.recall(keyOf(room), said, hand, never(), waits));
    if (r.ok && r.recalled) { this.mine.delete(said); if (book?.rows.delete(said)) book.n++; }
    this.draw();
    void this.fresh(room);
    return !r.ok ? r.text : !r.recalled ? '来不及了：它已经看到了。' : { words: row?.text ?? '', ...(row?.to?.id ? { to: row.to.id } : {}), ...(row?.re ? { about: row.re } : {}) };
  }
  /** 没送到的再送一次。回一句话的是还没送过去，为什么 */
  async again(room: string, said: string, hand: object): Promise<string | undefined> {
    this.spoke = Date.now();
    const r = await this.wait(said, (waits) => this.doors.again(keyOf(room), said, hand, never(), waits));
    await this.fresh(room);
    return !r.ok ? r.text : r.kept ? '还没送过去，再点一次。' : undefined;
  }
  /** 不等他去那台点「允许」了 */
  quit(said: string): void { this.quits.get(said)?.abort(); }
  /** 有一句刚由 courier.ts 送过去：开着的就是这一间，马上再读 */
  sent(node: string, team: string): void { if (roomId({ node, team }) === this.open) { this.spoke = Date.now(); void this.fresh(this.open); } }

  private async wait<T extends Told | Awaited<ReturnType<typeof takeBack>>>(said: string, run: (waits: Waits) => Promise<T>): Promise<T> {
    const quit = new AbortController();
    this.quits.set(said, quit);
    try { return await run({ stop: quit.signal, confirm: (code) => { if (code === null) this.codes.delete(said); else this.codes.set(said, code); this.draw(); } }); }
    finally { this.quits.delete(said); this.codes.delete(said); }
  }
  private put(room: string, row: Row): void { this.mine.set(row.id, { room, row }); this.draw(); }
  /** 接在最后一句后面：别的机器的钟快一点，也不插到前面去 */
  private after(room: string): number { return Math.max(Date.now(), (this.room(room)?.says?.at(-1)?.at ?? 0) + 1); }

  // —— 摆成页面看的 ——

  /** 正看着的那一位的会话：「哪台 哪个会话」，还没有的是空的。右边那一栏打开的就是它 */
  readonly seat = (): string => { const to = this.draft(this.open).to, home = this.room(this.open)?.members.find((m) => m.who.id === to)?.home; return home ? `${home.node} ${home.session}` : ''; };
  /** 正开着的这一间里，这个会话是谁的 */
  whoIs(node: string, session: string): string | undefined { return this.room(this.open)?.members.find((m) => m.home?.node === node && m.home.session === session)?.who.id; }
  private rowOf(id: string): RoomRow | undefined { const { node, team } = keyOf(id); return this.rosters.get(node)?.rooms.find((r) => r.team === team); }
  private room(id: string): Room | undefined { return this.now.rooms?.find((r) => r.id === id); }
  private tell(): void { for (const on of [...this.ears]) on(); }
  /** 没变的照旧是原来那一个：一秒一遍地读，画面不跟着重画 */
  private draw(): void {
    const next = this.make(), was = this.now;
    const rooms = next.rooms && was.rooms && next.rooms.length === was.rooms.length && next.rooms.every((r, i) => r === was.rooms![i]) ? was.rooms : next.rooms;
    if (rooms === was.rooms && same({ ...next, rooms: null }, { ...was, rooms: null })) return;
    this.now = { ...next, rooms };
    this.tell();
  }
  private make(): RoomsNow {
    const { me, heard: { lists: heard, rows: listed, known, problem } } = this, lists = (heard ?? []).filter((l) => l.node.paired), paired = this.paired(), places = placesOf(lists);
    const more = problem === undefined ? {} : { problem }, silent = paired.flatMap((n) => { const { old, problem: why } = this.rosters.get(n.id) ?? {}; return old || why ? [{ where: places.get(n.id)!.where, text: why ?? '那台的版本还给不出队的名单，换上新版，这里自己就有。' }] : []; });
    const canvases = paired.flatMap((n) => { const root = /^https?:\/\/[^/]+/.exec(n.url)?.[0]; return root ? [{ where: places.get(n.id)!.where, href: `${root}/__dsh_a2a_nexus/` }] : []; });
    if (!me || !heard || !(this.now.rooms || this.late || paired.every((n) => this.rosters.has(n.id)))) return { me, rooms: problem && !heard ? [] : null, settled: false, silent, canvases, ...more };
    const rows = new Map<string, SessionRow[]>(), all = known && lists.every((l) => l.sessions !== null), several = paired.filter((n) => this.rosters.get(n.id)?.rooms.length).length > 1, codes = this.codes;
    for (const row of listed) rows.set(row.id, [...rows.get(row.id) ?? [], row]);
    const made = paired.flatMap((n) => (this.rosters.get(n.id)?.rooms ?? []).map((row) => this.make1(n, row, { rows, all, me, codes, ...(several ? { place: places.get(n.id)!.where } : {}) })));
    const waits = (r: Room): number => (r.chief.id === me.id && r.asks.length ? 1 : 0), first = this.order.length ? made : [...made].sort((a, b) => waits(b) - waits(a) || (b.last?.at ?? 0) - (a.last?.at ?? 0));
    const rooms = inPlace(this.order, first.map((room) => ({ key: room.id, room }))).map(({ room }) => room);
    this.order = rooms.map((r) => r.id);
    return { me, rooms, settled: all || this.late, silent, canvases, ...more };
  }
  private make1(node: NodeRow, row: RoomRow, { rows, all, me, codes, place }: { readonly rows: ReadonlyMap<string, readonly SessionRow[]>; readonly all: boolean; readonly me: Person; readonly codes: ReadonlyMap<string, string>; readonly place?: string }): Room {
    // 换去看别的房了，刚才在这一间读到的照旧算数，等清单上有比它新的
    const id = roomId({ node: node.id, team: row.team }), kept = this.books.get(id), book = id === this.open || (kept && kept.at > (this.rosters.get(node.id)?.at ?? 0)) ? kept : undefined, was = this.room(id), now = Date.now();
    const chief: Person = { kind: 'person', id: row.chief.id, name: row.chief.name || (row.chief.id === me.id ? me.name : '') || '负责人' };
    const names = shortNames(row.members.map((m) => m.name)), members = row.members.map((m: Listed, i) => {
      const of = m.session ? rows.get(m.session) ?? [] : [], it = of.find((r) => r.node === node.id) ?? of[0];
      return memberOf({ ...m, name: names[i], ...(names[i] === m.name ? {} : { full: m.name }) }, it, it && this.heard.lists?.find((l) => l.node.id === it.node)?.node, all, now);
    });
    // 名单上有的，叫名单上的名字；已经离开的，照那时候记的
    const known = new Map(members.map((m) => [m.who.id, m.who])), call = <W extends Who>(who: W): W => (who.kind === 'agent' ? (known.get(who.id) as W | undefined) ?? who : who);
    const mine = [...this.mine.values()].filter((m) => m.room === id && !book?.rows.has(m.row.id)).map((m) => m.row);
    const coded = (r: Row): Row => (codes.has(r.id) ? { ...r, trip: { ...r.trip, code: codes.get(r.id)! } } : r);
    const laid = this.laid.get(id), stamp = JSON.stringify([book?.n, chief, mine, [...codes], [...known.values()]]), old = new Map(laid?.says.map((s) => [s.id, s]));
    const says = book && (laid?.stamp === stamp ? laid.says : saidOf([...book.rows.values()].map(coded), book.asks, chief, mine.map(coded)).map((it) => { const s: Said = { ...it, by: call(it.by), ...(it.to ? { to: call(it.to) } : {}) }, before = old.get(s.id); return before && same(before, s) ? before : s; })), tail = says?.at(-1);
    if (says && laid?.stamp !== stamp) this.laid.set(id, { stamp, says });
    const last = tail ? { by: tail.by, at: tail.at, text: tail.text } : row.last && { by: call(whoOf(row.last.by)), at: row.last.at, text: (row.last.kind === 'page' && row.last.re && quotedIn(row.last.text)?.map(([, words]) => words).join('；')) || row.last.text };
    const trouble = this.troubles.get(id), next: Room = {
      id, name: row.name, ...(place ? { place } : {}), chief, people: chief.id === me.id ? [chief] : [chief, me], members, asks: says ? says.filter((s) => s.ask?.left).map((s) => ({ id: s.id, at: s.at })) : row.asks, ...(last ? { last } : {}),
      ...(says ? { says } : {}), ...(book?.more ? { more: true as const, loose: book.more - 1 } : {}), ...(book?.reading ? { reading: true as const } : {}), ...(trouble ? { trouble } : {}), ...(book?.ledger === false ? { ledger: false as const } : {}),
    };
    return was && was.says === next.says && same({ ...was, says: null }, { ...next, says: null }) ? was : next;
  }
}
