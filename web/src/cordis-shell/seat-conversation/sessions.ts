/**
 * #1107 D2 适配层：用市场现有的席位会话接口实现 DSH 对话组件要的 `sessions` 服务。
 *
 * 只实现 `ui-conversation`、`ui-chat` 和 `ui-session` 实际调到的成员。一份服务只管一个席位。鉴权和限权都在服务端，
 * 这里不放宽任何东西：读、插话、排队、停止就是现有的 `/api/teams/seat-session`。
 *
 * 接不上的能力（过渡期）：没有推送（要新内容就 `refresh`）、不知道在不在跑（知道的人用 `setStanding` 告诉它）、只能发纯文本、
 * 看不到队列、不能改名和执行命令。
 */
import { choiceIn } from '../../asked-view.ts';
import type { Choice } from '../../choice-view.ts';
import type { GoalBook } from '../../goal-book.ts';
import { SAME_FOR, type Try, type TryBook } from '../../last-try.ts';
import { byHand, newerIn, requestId as anyId, type PageAsk, type QueuedFrom, type QueuedMessage, type SessionBlock, type SessionEvent, type SessionPage, type SessionResult } from '../../seat-session.ts';
import { goalAsked, goalIn, goalSaid, type GoalSaid } from '../../session-goal.ts';
import { noImages } from '../../session-images.ts';
import { answered, bareWords, goalOpen, putText, saidIn, SOON, taskOf, triedText, UNALLOWED, unanswered, UNSURE, UNSURE_GOAL, wordsIn, type GoalNow, type Plan, type TaskSaid } from '../../sessions-view.ts';
import type { Shelf, Unseen } from '../../unseen.ts';
import { partial, wholeReader, type Rest } from '../../whole-words.ts';
import type { ConversationDataSource, ConversationPage, Waits } from '../conversation-datasource.ts';
import { cutTexts, drawFrom, endOf, eventDrawer, LEFT, opened, openFrom, SeatEventSource, SEQ_SPAN, type End, type SentImagePreview } from './events.ts';

export interface StagedDraftImage {
  readonly file: File;
  readonly mediaType: string;
  readonly name?: string;
}

export interface Observable<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

export interface SeatFailure { readonly code: string; readonly message: string }
/** 上游 `PendingSubmission` 的字段：发成功了、会话里还没看到的一句。接口读不到节点上的队列，这是页面自己记的（shelf 记在浏览器里，不给的关掉就没了）。
 *  排队的由上游画在输入框上面那一条里，别的画在消息列表末尾 */
export interface SentMessage {
  readonly requestId: string;
  readonly placement: Unseen['placement'];
  readonly time: number;
  readonly text: string;
  readonly attachments: readonly ({ readonly type: 'image'; readonly value: { readonly previewUrl: string; readonly name?: string } })[];
}
/** 排在后面（或没送进去）的一句，画在输入框上方队列区 */
export interface QueuedItem {
  readonly key: string;
  readonly requestId?: string;
  readonly text: string;
  readonly cut?: boolean;
  readonly from?: QueuedFrom;
  readonly kind: 'owner' | 'window' | 'other';
  readonly time: number;
  readonly mine: boolean;
  /** 节点在 queued 里明说它还在排着（或没送进去） */
  readonly serverBacked: boolean;
  readonly lost?: string;
  /** 本页发出并排着的图预览（仅留浏览器内存，不落盘） */
  readonly imagePreviews?: readonly SentImagePreview[];
  /** 会话空下来了，市场也没替他送，为什么（sessions-view.ts 的 keptText） */
  readonly kept?: string;
  /** 为什么还没进去：那台此刻说的（0.8.49 起，busy 是它在忙），没说的是上一回那个窗口怎么答的（node-session.ts 的 untouched） */
  readonly why?: string;
}
/** 撤回操作反馈：输入框已有字时附 restoreText / restoreFiles 供点「放回输入框」 */
export interface RecallNotice {
  readonly text: string;
  readonly tone: 'ok' | 'warn';
  readonly restoreText?: string;
  readonly restoreFiles?: readonly File[];
}
/** 画着的一段话没给全：还差多少，是哪几条（开头一模一样的几条，写着的是同一份） */
export interface CutText extends Rest { readonly seqs: readonly number[] }
/** 框里这一句上次没送到的那一行；there：后来在会话里见到它了 */
export interface Past { readonly text?: string; readonly there?: true }
export type SeatResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: SeatFailure };

/** 要他去那台电脑上点「允许」的是哪一样：说一句，撤回一句，换模型 */
export type AskedFor = 'say' | 'recall' | 'model';
/** 上游 `SessionSnapshot` 的字段 */
export interface SeatSnapshot {
  readonly sessionId: string;
  readonly pendingSubmissions: readonly SentMessage[];
  readonly running: boolean;
  readonly subagent: null;
  readonly removed: boolean;
  readonly openState: 'cold' | 'loading' | 'open' | 'error';
  readonly openError: SeatFailure | null;
  readonly hasMore: boolean;
  readonly historyWasPartial: boolean;
  readonly loadingOlder: boolean;
  /** pendingConsumption：更早的一页读回来了，等消息列表自己挑时候接（接的同时把看到的那一段稳住） */
  readonly historyLoadStatus: 'idle' | 'loading' | 'pendingConsumption' | 'error';
  /** 一直空着：上游见它有值就弹一条，几秒就没了，后面还跟着英文代号。没发成的原因写在输入框上面（unsent） */
  readonly promptError: null;
  readonly blank: boolean;
  readonly lastAgentError: null;
  readonly promptAttempted: boolean;
  readonly awaitingFirstTurn: boolean;
  /** 下面几样上游没有，给 ChatParts.tsx 用。刚才那句没发成的原因 */
  readonly unsent: string | null;
  /** 说过的几句，等它歇下来了记录里还是没有：多半没收下 */
  readonly missed: string | null;
  /** 刚开的，一句都还没说过。只有「会话」页有；席位会话的抽屉照上游的开场画面（blank） */
  readonly empty: boolean;
  /** 刚才那一下在等他去那台电脑上点「允许」：要对的短码；null 是没在等。confirmFor：等的是哪一样 */
  readonly confirm: string | null;
  readonly confirmFor: AskedFor;
  /** 停在末尾、人问的还没答的那一行；后面又说了话、又在干活，就没有 */
  readonly left: number | null;
  /** 往前补读了几段，还没见到最近一次有人对它说的那句 */
  readonly long: boolean;
  /** 它没做完的目标走到哪、点一下能怎么办；没有是 null */
  readonly goal: GoalNow | null;
  /** 目标的原话；还没读到、那台说不出来的是 null */
  readonly aim: GoalSaid | null;
  /** 停着，说了它还没看的有几句：要等人再说一句，它才接着看 */
  readonly parked: number;
  /** 它停下来让他选的一次。摆不摆由页面定（setChoice） */
  readonly choice: Choice | null;
  /** 看的人从这里说的话，那台当他本人说的（true）还是当代办（false）；看的人不是属主就是 null */
  readonly voice: boolean | null;
  /** 写在输入框上面的：接口对刚才那句的答复原话（叫醒了它、发给了当前轮、照这句办了），或者点了一个文件以后写的路径 */
  readonly receipt: string | null;
  /** 那句答复说的是目标：清单跟上之前，目标那一行就写它，按钮先收着 */
  readonly goalReceipt: boolean;
  /** 已经有内容以后，某一次重读没成：内容照样留着 */
  readonly readError: SeatFailure | null;
  /** 排在后面（与没送进去）的几句，由市场自己的 QueueLine 渲染，避免上游灰按钮遮挡 */
  readonly queuedItems: readonly QueuedItem[];
  /** 这一行此刻能不能撤回（can.recall，409 no-recall 后自动关闭） */
  readonly canRecall: boolean;
  /** 撤不了的原因（cannot.recall）；老节点两处都没有时为 null */
  readonly cannotRecall: string | null;
  /** 正在撤回的那一句编号 */
  readonly recallingId: string | null;
  /** 最近一次撤回结果提示 */
  readonly recallNotice: RecallNotice | null;
  /** 这里说不了话、没有输入框，却有几句没送进去：几时才送。没有是 null */
  readonly shut: string | null;
  /** 这一行此刻能不能发图（严格按节点 can.image） */
  readonly canImages: boolean;
  /** 窗口空着，排着的由市场替他送进去（courier.ts）：这时候不写「排着」 */
  readonly sends: boolean;
  /** 没自动送的那一句，他点了「还要」，正在送 */
  readonly againId: string | null;
}

export function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: (): T => value,
    subscribe: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set(next: T): void { value = next; for (const l of [...listeners]) l(); },
  };
}
const constant = <T>(value: T): Observable<T> => ({ getSnapshot: () => value, subscribe: () => () => {} });
const nextFrame = (run: () => void): void => { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 0); };

/** 头一页、往前翻、接不上时重读，一次要这么多件；平常重读只看最后几件 */
const PAGE = 100, RECENT = 20;
/** 线路慢的那台：头一页少要一点，先看得到。每段话只有开头的，随后接着读全（whole-words.ts） */
const FIRST: PageAsk = { limit: 40, chars: 2000 };
/** 读全了的换上来，整张要重画一遍。不在眼前的不急着画，攒这么久一起画 */
const GATHER = 1_500;
/** 刚打开先画末尾这么多件、这么多轮 */
const FEW = 20, ROUNDS = 3;
/** 画着的超过 MOST 件，又没人在看前面的，末尾留 KEEP 件就够，更早的收起来；为了从一轮的开头画起，最多留到 WHOLE 件 */
const MOST = 600, KEEP = 200, WHOLE = 1000;

/** 页面从别处知道的：它在不在干活、停没停（在等人的不算停）、歇没歇着（rests，对它说过的都该在记录里了）；picks 是没算在干活、页面照样给他挑先后的；straight 是空着的窗口，话直接打进去，不当排着的送；typed 是话由那台替他打进去的窗口，sends 是它空着、排着的由市场替他送；goal 是它没做完的目标，那台说不出来的不写，照记录认；goalId 是清单上写着的是哪一个，做完了的也算；at 是它的记录最后动过的时刻（它那台机器的钟），asked 是几时去问的（这个浏览器的钟），queued 是那台说它那里还排着几句 */
export interface Standing { readonly running: boolean; readonly stopped: boolean; readonly rests?: boolean; readonly picks?: true; readonly straight?: true; readonly typed?: true; readonly sends?: true; readonly aborted?: true; readonly at?: number; readonly asked: number; readonly goal?: GoalNow | null; readonly goalId?: string; readonly queued?: number; readonly shut?: string }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 同一件事，两次要的长短不一样：短的那份正好是长的那份的开头，也算一样 */
const alike = (a: SessionEvent, b?: SessionEvent): boolean => {
  const textOf = (x: SessionBlock) => x.text ?? x.arguments ?? '';
  return same(a, b) || (!!b && a.seq === b.seq && a.type === b.type && a.content.length === b.content.length && a.content.every((x, i) => {
    const y = b.content[i], [s, t] = [textOf(x), textOf(y)];
    return same(x, y) || (x.type === y.type && (x.cut && t.startsWith(s) || !!y.cut && s.startsWith(t)));
  }));
};
/** 新读到的一页接不接得上手上的：重叠的每一件都一样才算，给出多出来的几件；接不上（隔了一整页以上、会话换了记录）是 null */
function freshIn(held: readonly SessionEvent[], events: readonly SessionEvent[]): readonly SessionEvent[] | null {
  const page = events.filter((e) => e.seq >= (held[0]?.seq ?? 0));
  const both = page.length ? held.filter((e) => e.seq >= page[0].seq) : [];
  return both.length && both.every((e, i) => alike(e, page[i])) ? page.slice(both.length) : null;
}

/** 比对说过的话：换行、空格那边会改；长的只比开头这么多 */
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim(), HEAD = 200;
const asSent = ({ id, placement, time, text }: Unseen, previews?: readonly SentImagePreview[]): SentMessage => ({
  requestId: id, placement, time, text,
  attachments: (previews ?? []).map((p) => ({ type: 'image' as const, value: { previewUrl: p.url, ...(p.name ? { name: p.name } : {}) } })),
});

/** 翻到哪一句：它的原话（长的只比开头）、几时的；它说的，知道是第几件（seq） */
export interface Spot { readonly text: string; readonly time: number; readonly seq?: number }
/** 往前读这么多段、这么久还没见到的，不找了；时刻差出这么多的，只是字一样，不是那一句 */
const SEEKS = 20, SEEK_MS = 20_000, APART = 30 * 60_000;

/** 送到了，那台答的是这条命令现在办不了；没收到准信，可能送到了 */
const REFUSED = 'seat/command-refused', UNKNOWN = 'seat/unsure';
/** 短的一句（「继续」）会反复说：离点的那一下 APART 以内的才认是它 */
const SHORT = 20;
const linesOf = (text: string): string[] => text.split('\n').map(flat).filter(Boolean);
/** 会话里的一句（words）是不是框里的那一句（mine）：一字不差，长的开头一样，或者和别的几句并成一件、它占着其中连着的几行 */
const tells = (words: string, mine: string): boolean => {
  const all = flat(words), whole = flat(mine), lines = linesOf(words), mines = linesOf(mine);
  return all === whole || (whole.length >= HEAD && all.includes(whole.slice(0, HEAD))) || lines.some((_, i) => mines.every((line, k) => lines[i + k] === line));
};
/** 那台说不出目标走到哪（旧版），记录里看得出还没做完的 */
const UNFINISHED: GoalNow = { line: '它的目标还没做完，现在停着', act: 'resume' };
/** 目标的命令办成了，别的电脑上的窗口要等那台自己报：这么久还没变的，就照清单写 */
const CAUGHT_UP = 60_000;
const unsupported = (what: string): SeatResult<never> => ({ ok: false, error: { code: 'seat/unsupported', message: `席位会话接口不支持${what}` } });

/** `scope` 是这个会话的 Cordis 上下文：对话组件把按会话的状态挂在它上面，它拆掉时一起清 */
export function createSeatSessions<Scope>(options: {
  sessionId: string; datasource: ConversationDataSource; scope: Scope;
  /** 人在页面上选的发送方式。对话组件只在它在干活时照选的发，别的一律算排队：页面不知道它在不在忙的、没算在干活也给他挑的（picks），照这里的发；空着的窗口（straight）直接送 */
  sendMode?: () => 'queue' | 'steer' | undefined;
  /** 停之前先问一句；回 false 就不停 */
  confirmStop?: () => Promise<boolean>;
  /** 他亲手发的这句，送去之前要不要先叫那台办一条目标命令。这句话自己总是原样送 */
  plan?: (text: string) => Plan | undefined;
  /** 在这里立的、改的目标记在哪 */
  goals?: GoalBook;
  /** 点了发送没送到的那一句，为什么，记在哪 */
  tried?: TryBook;
  /** 它自己写的「当前任务」，读到了更新的一份、或者没有了就说一声 */
  onTask?: (task: TaskSaid | undefined) => void;
  /** 它停下来让人选了、有人理了、过了时间，都说一声；手上这一段看不出来就不说 */
  onChoice?: (choice: Choice | null) => void;
  /** 去那台的线路很慢：打开时只读一页，不自己往前补；隔得更久才整页对一遍 */
  slow?: boolean;
  /** 说出去了、还没看到的几句记在哪：重新打开时拿出来接着等 */
  shelf?: Shelf;
  /** 停在最新一句上、好一会儿没人碰过的时候，说得出哪一件离眼前够远，从它起往前收起来看不出来；这会儿不该收的回 null。不给就都画着 */
  above?: () => ((e: SessionEvent) => boolean) | null;
  /** 眼前露着的是哪几件；就要整张重画了，他正看着的那一句留在原来的高度 */
  eyes?: { readonly near: () => ReadonlySet<number>; readonly steady: () => void };
  /** 上游要看的投影里市场给得出的几样（现在只有 modelSelection）；别的都是没有 */
  faces?: Readonly<Record<string, Observable<unknown>>>;
  /** 这一行能不能撤回排着的话，及做不到的原因 */
  canRecall?: boolean;
  cannotRecall?: string;
  /** 撤回成功或遇到 no-recall 后通知页面刷新清单 */
  onRecalled?: () => void;
  /** 这一行此刻能不能发图，以及读取/清理暂存草稿图 */
  canImages?: boolean;
  resolveDraftImage?: (receiptId: string) => StagedDraftImage | undefined;
  dropDraftImage?: (receiptId: string) => void;
}) {
  const { sessionId, datasource, scope } = options;
  const abort = new AbortController();
  const eventSource = new SeatEventSource();
  /** 手上的事件，从旧到新，中间不缺 */
  let held: readonly SessionEvent[] = [];
  /** 还有更早的，从它往前读。节点自己的写法，原样还给它 */
  let next: number | undefined;
  /** 从这一件画起；更早的手上有，收起来了 */
  let since = -Infinity;
  /** 收起来几件 */
  const tucked = () => Math.max(0, held.findIndex((e) => e.seq >= since)), older = () => next !== undefined || tucked() > 0;
  /** 停在哪一件的那一轮已经完了 */
  const ends = new Map<number, End>();
  /** 第几件是刚发出去的哪一句：同一件不能认两次 */
  const sentAs = new Map<number, string>();
  /** 第几件里还没认走的字：那边把排着的几句并成一件交给它的，认走一句划掉一句 */
  const unclaimed = new Map<number, string>();
  /** 说出去了、会话里还没看到的几句。known：说了以后的记录都看过，确实还没有；重新打开、中间隔着一段的，回头找过才算 */
  const waiting = new Map<string, Unseen & { known: boolean; missed?: boolean; imageCount?: number }>();
  /** 本页发出的图片预览（按 requestId 和按已落定 seq），仅驻浏览器内存，关闭会话即 revoke */
  const sentImagePreviews = new Map<string, readonly SentImagePreview[]>();
  const eventImagePreviews = new Map<number, readonly SentImagePreview[]>();
  /** 排在队里时保留原始 File，撤回时原样放回输入框 */
  const queuedFiles = new Map<string, readonly File[]>();
  const createdUrls: string[] = [];
  /** 节点最近一次明确报回来的 queued 列表；老节点没给过时为 null */
  let serverQueued: readonly QueuedMessage[] | null = null;
  /** 最近一次成功读页开始时间，用于区分「刚发出还没来得及进上一拍 queued」的新消息 */
  let lastReadBegan = 0;
  const keep = () => options.shelf?.keep([...waiting.values()]);
  /** 没收下的那几句不再提 */
  const drop = () => { for (const said of [...waiting.values()]) if (said.missed) waiting.delete(said.id); };
  /** 几时歇下来的（这个浏览器的钟）；没歇着是 0 */
  let restedAt = 0, looking = false;
  let drawEvents = eventDrawer(sessionId, datasource.whole);
  /** 每次重读加一：在它之前发出、之后才回来的重读一律丢掉 */
  let generation = 0;
  /** 整窗换掉一次加一：换之前去要的更早一页，回来了也不接 */
  let epoch = 0;
  /** 消息列表还没让接的更早一页：刚读回来的，或者手上收起来的（'tucked'） */
  let ready: SessionPage | 'tucked' | null = null;
  let disposed = false;
  /** 答复写的是哪一句；那句出现了，答复就收掉。照这句办了的（decision）不会出现，留到下一次发 */
  let receiptFor: string | null = null;
  let standing: Standing | null = null;
  /** 手上最后一件是几时读到的（这个浏览器的钟） */
  let freshAt = 0;
  /** 先后：第几个知道的 standing，手上这一份是第几个去要的。同一毫秒里也分得出 */
  let order = 0, told = 0, asked = 0;
  /** 在这里按停的，是几时停成的（这个浏览器的钟），又说了话就不算；别处停的，它停着、那台说还排着话，是从几时看到的 */
  let halted = 0, heldUp = 0;
  /** 几时整页对过一遍。平常只要手上最后一件以后的；隔一阵、页面藏起来再回来，先整页取一次，那边的记录换过也看得出来 */
  let wholeAt = 0;
  const whole = () => Date.now() - wholeAt >= (options.slow ? 5 : 1) * 60_000;
  /** 正在等他去那台电脑上点「允许」的那几下：发的一句、撤回、换模型 */
  const knocking = new Set<AbortController>();
  let wrote: TaskSaid | undefined;
  let chose: Choice | null | undefined;
  /** 办成了目标的命令，清单还没跟上：几时办成的，点的时候目标走到哪 */
  let ruled: { readonly at: number; readonly was: GoalNow | null | undefined } | null = null;
  /** 正在写目标；另外去取来的目标原话，几时可以再去取 */
  let aiming = false, sought: GoalSaid | undefined, seekAt = 0;
  /** 最新一页上那台自己写着的目标原话（0.8.49 起），是哪一个目标的 */
  let stated: (GoalSaid & { readonly id?: string }) | undefined;

  const snapshot = store<SeatSnapshot>({
    sessionId, pendingSubmissions: [], running: false, subagent: null, removed: false,
    openState: 'loading', openError: null, hasMore: false, historyWasPartial: false, loadingOlder: false,
    historyLoadStatus: 'idle', promptError: null, unsent: null, missed: null, empty: false, confirm: null, confirmFor: 'say', blank: false, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false,
    left: null, long: false, goal: null, aim: null, parked: 0, choice: null, voice: null, receipt: null, goalReceipt: false, readError: null,
    queuedItems: [], canRecall: !!options.canRecall, cannotRecall: options.cannotRecall ?? null, recallingId: null, recallNotice: null, shut: null, canImages: !!options.canImages, sends: false, againId: null,
  });
  const patch = (change: Partial<SeatSnapshot>) => snapshot.set({ ...snapshot.getSnapshot(), ...change });

  /** 读一页，只要 upTo 之前的；这一段里没有能看的就接着往前，最多连读几段。只写在最新一页上的（它此刻怎样、还排着哪几句、记录换过没有）照样带着 */
  async function read(ask: PageAsk, upTo = Infinity): Promise<ConversationPage> {
    let top: ConversationPage | undefined;
    for (let left = 4; ; left--) {
      const page = await datasource.readPage(ask, abort.signal), events = page.events.filter((e) => e.seq < upTo);
      top ??= page;
      if (events.length || page.problem || page.next === undefined || !left) return { ...top, ...page, next: page.next, events };
      ask = { ...ask, before: page.next, after: undefined };
    }
  }
  /** 刚打开时一页可能不够，再往前读几段。看的人要先知道问的是什么；没有那一轮的开头，消息列表也当它是旧的一轮，收成一行，看不到它在做哪一步，
   *  写不出用时。停着的，还要看得出人问的答了没有 */
  async function toOpening(page: SessionPage): Promise<SessionPage> {
    for (let left = options.slow ? 0 : 4; left && page.events.length && page.next !== undefined && (!opened(page.events) || (standing?.stopped && unanswered(page.events) === null)); left--) {
      const older = await read({ before: page.next, limit: PAGE }, page.events[0].seq);
      if (older.problem) break;
      page = { ...page, events: [...older.events, ...page.events], next: older.next };
    }
    return page;
  }
  /** 老节点（既没报过 queued、行上也没有 recall/cannot.recall）维持原样走上游 QueueDock，文字和次序与线上完全一致 */
  const useMarketQueue = (): boolean => serverQueued !== null || snapshot.getSnapshot().canRecall || !!snapshot.getSnapshot().cannotRecall;
  /** 停下以后，排着的它先不看，等人再说一句才按先后接着看：DSH 和从网页上开的都是这样。在这里按停的马上就算，清单还是停以前读的也算；
   *  别处停的，过 10 秒还这样才算：两轮之间也会空一下。在等他批、等他选的不算停。撤得回排着的话的窗口不写：市场替他送，没送的每一句自己写着为什么，用不着再说一句 */
  const activeQueuedCount = (): number => useMarketQueue()
    ? buildQueuedItems().filter((x) => !x.lost).length
    : [...waiting.values()].filter((x) => x.known && !x.missed && x.placement === 'queued').length;
  const parkedNow = (): number => {
    const still = !standing || standing.stopped || standing.asked < halted;
    return !(standing?.typed && snapshot.getSnapshot().canRecall) && still && (halted || (heldUp && Date.now() - heldUp >= 10_000)) ? activeQueuedCount() : 0;
  };
  /** 清单是后来问的，上面已经是另一个目标：手上这一页写的旧了 */
  const swapped = (): boolean => !!stated?.id && !!standing?.goalId && stated.id !== standing.goalId && standing.asked > lastReadBegan;
  /** 目标的原话。那台自己写着的，照它的写，做完了的也先备着：写目标的那一块一打开就填好；太长只给了开头的，问来的全文对得上，就用全文。说不出来的旧版：记录里最近写的一次，和在这里刚立、刚改的那一份，
   *  认后来的。什么都还没读到的不说。清单还没跟上的，不知道现在是哪一个目标 */
  const aimNow = (): GoalSaid | null => {
    if (!asked || swapped()) return null;
    if (stated && !stated.cut) return stated;
    const read = goalSaid(held), known = options.goals?.best(sought && sought.seq >= (read?.seq ?? 0) ? sought : read, held.at(-1)?.seq, ruled ? undefined : standing?.goalId) ?? null;
    return !stated || (known && !known.cut && known.text.startsWith(stated.text)) ? known : stated;
  };
  /** 目标的命令办成了：原话跟着变（text；null 是撤掉了，没动它的不给），那台的答复写在目标那一行，等清单跟上。
   *  办的工夫里那台可能照旧的那句又开了一轮，读到最新的一件再记一次，从那里算起 */
  const rule = async (text: string | null | undefined, words: string | null, was: GoalNow | null | undefined): Promise<void> => {
    const keep = () => { if (text === null) options.goals?.drop(); else if (text !== undefined) options.goals?.keep(text, held.at(-1)?.seq ?? -1); };
    keep();
    // 手上这一页写的是改以前的
    if (text !== undefined) stated = undefined;
    // 办的时候他换了一个会话看：记下来就行
    if (disposed) return;
    ruled = { at: Date.now(), was };
    if (words !== null) { receiptFor = null; patch({ receipt: words, goalReceipt: true, missed: null, unsent: null }); }
    draw();
    await refresh(words !== null);
    if (!disposed) { keep(); draw(); }
  };
  const draw = () => {
    const entries = drawEvents(held, { more: next !== undefined, ends, sentAs, sentImages: eventImagePreviews, since }), end = entries.at(-2)?.event;
    const left = standing?.stopped && end?.type === LEFT ? end.seq : null;
    const was = snapshot.getSnapshot(), at = tucked(), long = (was.long || (at > 0 && held[at].type === 'assistant/message' && !standing?.running)) && older() && !opened(held, next !== undefined, since), parked = parkedNow();
    const goal = standing?.goal !== undefined ? standing.goal : standing?.stopped && goalOpen(held) ? UNFINISHED : null, aim = goal?.edit || aiming || ruled || stated ? aimNow() : null;
    if (was.left !== left || was.long !== long || !same(was.goal, goal) || !same(was.aim, aim) || was.parked !== parked) patch({ left, long, goal, aim, parked });
    const task = options.onTask && taskOf(held);
    if (task?.seq !== wrote?.seq || task?.offer !== wrote?.offer) options.onTask?.(wrote = task);
    const choice = options.onChoice && choiceIn(held);
    if (choice !== undefined && (chose === undefined || choice?.seq !== chose?.seq || choice?.over !== chose?.over)) options.onChoice?.(chose = choice);
    tellCuts();
    eventSource.show(entries, older());
  };
  /** 几段话没给全，键是画出来的字 */
  const cuts = store<ReadonlyMap<string, CutText>>(new Map());
  const tellCuts = () => {
    if (!reader || disposed) return;
    const was = cuts.getSnapshot(), now = new Map<string, CutText>();
    for (const e of held) if (partial(e)) for (const [text, left] of cutTexts(e)) {
      const { seqs = [], missed = true } = now.get(text) ?? {}, cut = { seqs: [...seqs, e.seq], left, missed: missed && reader.rest(e).missed };
      now.set(text, same(cut, was.get(text)) ? was.get(text)! : cut);
    }
    if (now.size !== was.size || [...now].some(([text, cut]) => was.get(text) !== cut)) cuts.set(now);
  };
  /** 换上来的还没画：几时一起画 */
  let gathering: ReturnType<typeof setTimeout> | undefined;
  const redraw = () => {
    clearTimeout(gathering); gathering = undefined;
    if (disposed) return;
    options.eyes?.steady();
    draw();
  };
  /** 先读眼前露着的，再从最近的往上读，收起来还没画的自然在最后 */
  const reader = datasource.whole && wholeReader({
    read: (ask) => datasource.readPage(ask, abort.signal),
    order() {
      const cut = held.filter(partial).reverse(), near = cut.length ? options.eyes?.near() : undefined;
      return near ? [...cut.filter((e) => near.has(e.seq)), ...cut.filter((e) => !near.has(e.seq))] : cut;
    },
    put(e) {
      held = held.map((x) => (x.seq === e.seq ? e : x));
      if (e.seq < since) return;
      if (options.eyes?.near().has(e.seq)) redraw(); else gathering ??= setTimeout(redraw, GATHER);
    },
    told: tellCuts,
    quiet() { if (gathering) redraw(); },
  });
  /** 开着的窗口里它一直在干活，画着的越积越多：没人在看前面的，就先收起来，往上翻再画出来 */
  const shed = () => {
    if (held.length - tucked() <= MOST || ready || snapshot.getSnapshot().loadingOlder) return;
    const above = options.above?.(), from = above ? drawFrom(held, { more: next !== undefined, ends }, KEEP, WHOLE, above) : -Infinity;
    if (from <= since) return;
    since = from;
    patch({ historyWasPartial: true });
  };
  /** 手上的都不要了，换成这一页：之后读到的都算新的 */
  const restart = (page: SessionPage, renewed = false) => {
    epoch++;
    held = page.events; next = page.next; ready = null; since = -Infinity;
    sought = undefined; seekAt = 0;
    if (renewed) options.goals?.drop();
    ends.clear(); sentAs.clear(); unclaimed.clear();
    for (const said of waiting.values()) {
      // 那边的记录换过，说的时候记到哪一件就不算数了：只看换上来的这一页
      const gone = renewed || said.after > (held.at(-1)?.seq ?? said.after);
      if (gone) said.after = -1;
      said.known = gone || covers(said.after);
    }
    drawEvents = eventDrawer(sessionId, datasource.whole);
  };
  /** 这一件以后的，手上都有 */
  const covers = (after: number) => next === undefined || after >= (held[0]?.seq ?? Infinity);
  /** 没权限了或席位没了：已经显示的内容一并清掉 */
  const withdraw = () => { restart({ events: [] }); asked = 0; waiting.clear(); serverQueued = null; draw(); patch({ pendingSubmissions: [], queuedItems: [], receipt: null, goalReceipt: false, recallNotice: null }); };

  /** 说出去的话出现了没有。先认一字不差的；节点可能在正文前加一行代输入标记，过长的还会截断，几句也可能并成一件，再认「包含开头那一段」 */
  const settle = (events: readonly SessionEvent[] = held) => {
    const before = waiting.size;
    if (!before) return;
    // 宿主替目标补的几行不算：里面写着「停下」「先别做了」这些字，他排着的那一句会被当成到了
    const said = events.filter((e) => e.type === 'user/message' && !e.from?.startsWith('goal'));
    const claim = (is: (words: string, text: string, e: SessionEvent, imageCount: number) => boolean) => {
      for (const [id, { after, text, imageCount = 0 }] of waiting) {
        const mine = flat(text);
        const hit = said.find((e) => {
          if (e.seq <= after) return false;
          const evImgs = e.content.filter((b) => b.type === 'image').length;
          if (mine === '' && imageCount > 0) return !sentAs.has(e.seq) && flat(saidIn(e)?.text ?? wordsIn(e)) === '' && evImgs === imageCount;
          if (mine === '') return false;
          return is(unclaimed.get(e.seq) ?? flat(saidIn(e)?.text ?? wordsIn(e)), mine, e, imageCount);
        });
        if (!hit) continue;
        if (mine !== '') unclaimed.set(hit.seq, (unclaimed.get(hit.seq) ?? flat(saidIn(hit)?.text ?? wordsIn(hit))).replace(mine.slice(0, HEAD), () => ''));
        if (!sentAs.has(hit.seq)) sentAs.set(hit.seq, id);
        const previews = sentImagePreviews.get(id);
        if (previews?.length && !eventImagePreviews.has(hit.seq)) eventImagePreviews.set(hit.seq, previews);
        queuedFiles.delete(id);
        waiting.delete(id);
      }
    };
    claim((words, text, e, imageCount) => words === text && (imageCount === 0 || e.content.filter((b) => b.type === 'image').length >= imageCount));
    claim((words, text) => words.includes(text.slice(0, HEAD)));
    if (waiting.size < before) keep();
  };
  /** 生成给 QueueLine 画的排队清单：节点给过 queued 或具备 recall/cannot.recall 时走市场自己的 QueueLine；老节点返回空数组，沿用上游 QueueDock */
  const buildQueuedItems = (): QueuedItem[] => {
    if (!useMarketQueue()) return [];
    if (serverQueued !== null) {
      const items: QueuedItem[] = [];
      const seen = new Set<string>();
      let anon = 0;
      for (const q of serverQueued) {
        const id = q.said;
        if (id) {
          const local = waiting.get(id);
          const mine = q.mine === true || !!local;
          seen.add(id);
          if (mine) {
            const text = q.cut && local?.text ? local.text : (typeof q.text === 'string' && q.text !== '' ? q.text : (local?.text ?? ''));
            const cut = q.cut === true && !local?.text;
            const previews = sentImagePreviews.get(id);
            items.push({ key: id, requestId: id, text, ...(cut ? { cut: true } : {}), kind: 'owner', time: q.at ?? local?.time ?? Date.now(), mine: true, serverBacked: true, ...(q.lost ? { lost: q.lost } : {}), ...(q.kept ? { kept: q.kept } : {}), ...(q.why ? { why: q.why } : {}), ...(previews?.length ? { imagePreviews: previews } : {}) });
          } else {
            // 有 said 但不是本人的：照次序列出来、不给撤、不显示原话
            items.push({ key: id, requestId: id, text: '', kind: 'other', time: q.at ?? Date.now(), mine: false, serverBacked: true, ...(q.lost ? { lost: q.lost } : {}) });
          }
        } else {
          // 没有 said / request_id：在窗口里打的或别人说的（0.8.44 起带 from），照次序列出、不画撤回；节点给了原话就显示
          const kind = q.from || q.by === 'other' ? 'other' : 'window';
          // 他让进来的智能体说的：那台固定接在前面的一行不摆，是谁说的已经写着
          const text = typeof q.text !== 'string' ? '' : q.from?.kind === 'agent' ? bareWords(q.text) : q.text;
          items.push({
            key: `anon-${anon++}-${q.at ?? 0}`,
            text,
            ...(q.cut === true ? { cut: true } : {}),
            ...(q.from ? { from: q.from } : {}),
            kind,
            time: q.at ?? Date.now(),
            mine: false,
            serverBacked: true,
            ...(q.lost ? { lost: q.lost } : {}),
          });
        }
      }
      for (const said of waiting.values()) {
        if (said.placement === 'queued' && said.known && !said.missed && !seen.has(said.id) && said.time >= lastReadBegan) {
          const previews = sentImagePreviews.get(said.id);
          items.push({ key: said.id, requestId: said.id, text: said.text, kind: 'owner', time: said.time, mine: true, serverBacked: false, ...(previews?.length ? { imagePreviews: previews } : {}) });
        }
      }
      return items;
    }
    return [...waiting.values()]
      .filter((said) => said.placement === 'queued' && said.known && !said.missed)
      .map((said) => {
        const previews = sentImagePreviews.get(said.id);
        return { key: said.id, requestId: said.id, text: said.text, kind: 'owner' as const, time: said.time, mine: true, serverBacked: false, ...(previews?.length ? { imagePreviews: previews } : {}) };
      });
  };
  /** 列出来的就是还没看到的那几句。看到了的晚一帧撤：等真的那一条先画出来，中间不空一下。启用 QueueLine 时 queued 不重复放进上游 QueueDock */
  const retire = () => {
    const listed = () => {
      const mq = useMarketQueue();
      return [...waiting.values()].filter((said) => said.known && !said.missed && (!mq || said.placement !== 'queued'));
    };
    const queued = buildQueuedItems();
    const missed = () => [...waiting.values()].filter((said) => said.missed).map(({ text }) => text).join('\n') || null;
    const { pendingSubmissions: was, queuedItems: wasQ, missed: told } = snapshot.getSnapshot();
    const sameQ = queued.length === wasQ.length && queued.every((a, i) => a.key === wasQ[i].key && a.requestId === wasQ[i].requestId && a.kind === wasQ[i].kind && a.mine === wasQ[i].mine && a.lost === wasQ[i].lost && a.kept === wasQ[i].kept && a.why === wasQ[i].why && a.serverBacked === wasQ[i].serverBacked && a.text === wasQ[i].text && a.cut === wasQ[i].cut && a.from?.kind === wasQ[i].from?.kind && a.from?.name === wasQ[i].from?.name && (a.imagePreviews?.length ?? 0) === (wasQ[i].imagePreviews?.length ?? 0));
    if (sameQ && missed() === told && listed().map(({ id }) => id).join() === was.map((m) => m.requestId).join()) return;
    nextFrame(() => {
      if (disposed) return;
      const { pendingSubmissions, receipt, goalReceipt } = snapshot.getSnapshot();
      const nextQueued = buildQueuedItems();
      const stillActive = (id: string) => waiting.has(id) || nextQueued.some((q) => q.requestId === id);
      const clearReceipt = !!receiptFor && !stillActive(receiptFor);
      patch({ pendingSubmissions: listed().map((said) => pendingSubmissions.find((m) => m.requestId === said.id) ?? asSent(said, sentImagePreviews.get(said.id))), queuedItems: nextQueued, missed: missed(), receipt: clearReceipt ? null : receipt, goalReceipt: clearReceipt ? false : goalReceipt });
    });
  };
  /** from 那一件以后两边说的话，从最新的往前读，每句只要开头。far：读了几页还没接上；没读成的是 null */
  async function saidSince(from: number): Promise<{ events: SessionEvent[]; far: boolean } | null> {
    const mine = epoch, events: SessionEvent[] = [], words = { limit: PAGE, chars: 300, said: true };
    let ask: PageAsk = { ...words, ...(from < 0 ? {} : { after: from }) }, far = true;
    for (let left = 4; far && left; left--) {
      const page = await datasource.readPage(ask, abort.signal);
      if (disposed || mine !== epoch || page.problem) return null;
      events.unshift(...page.events);
      far = page.next !== undefined && (page.events[0]?.seq ?? Infinity) > from;
      ask = { ...words, before: page.next };
    }
    return { events, far };
  }
  /** 说的时候到手上这一页，中间隔着一段：回头把那一段里两边说的话找一遍，找到的就是收下了。隔得太远的看不出来，不再提；没读成的下一次再找 */
  async function lookBack(): Promise<void> {
    const asked = [...waiting.values()].filter((said) => !said.known);
    if (looking || !asked.length) return;
    looking = true;
    try {
      const got = await saidSince(Math.min(...asked.map((said) => said.after)));
      if (!got) return;
      const { events, far } = got;
      settle(events);
      for (const said of asked) if (far) waiting.delete(said.id); else said.known = true;
      if (far) keep();
      draw(); retire();
    } finally { looking = false; }
  }
  /** 没送到的那一句（now），这几件里有没有它：点了以后才有的、他本人说的。认作了别的一句的不算。点的时候记录还没读到的（after 是 -1），一样的话可能早说过，看是几时说的 */
  const landed = ({ text, at, as }: Try, after: number, events: readonly SessionEvent[] = held): boolean => events.some((e) => {
    const said = e.seq > after && e.type === 'user/message' ? saidIn(e) : null, id = sentAs.get(e.seq), gap = (e.time ?? NaN) - at;
    return said?.by === 'person' && (id === undefined || id === as?.id) && (flat(text).length < SHORT ? Math.abs(gap) < APART : after >= 0 || gap > -APART) && tells(said.text, text);
  });
  /** 他说的几句里有只给了开头的：它可能藏在后半截里，不能说没有 */
  const clipped = (after: number, events: readonly SessionEvent[] = held): boolean => events.some((e) => e.seq > after && e.type === 'user/message' && partial(e));
  /** 点的时候到手上这一段，中间隔着的找过了没有（sifted）；写过「已经送到了」的那句，框里换了字就不再记 */
  let sifting = '', sifted = '', arrived = false;
  async function sift(was: Try, after: number, key: string): Promise<void> {
    sifting = key;
    const got = await saidSince(after);
    if (disposed || sifting !== key) return;
    if (!got) { sifting = ''; return; }
    if (landed(was, after, got.events)) options.tried?.keep({ ...was, there: true });
    else if (!got.far && !clipped(after, got.events)) sifted = key;
    patch({});
  }
  /** 目标的原话不在手上这一段里：往前找，最多翻三页，还没有就不找了；记着的那一句比这一段还早的，也看看后来换过没有。只有开头的，再把那一条取全。没读成的过半分钟再试。
   *  DSH 的写在宿主插的那几条里，要翻普通的页，写目标的那一块自己会去问；别的电脑上的窗口写在他说的头一句里，只翻两边说的话 */
  async function seekAim(): Promise<void> {
    const { goal, aim } = snapshot.getSnapshot(), mine = epoch;
    if (!asked || stated || !(goal?.edit || (aiming && options.slow)) || Date.now() < seekAt) return;
    seekAt = Infinity;
    /** 没读成、这个窗口已经换了记录的是 null */
    const look = async (ask: PageAsk): Promise<ConversationPage | null> => {
      const page = await datasource.readPage(ask, abort.signal);
      if (disposed || mine !== epoch) return null;
      if (page.problem) seekAt = Date.now() + 30_000;
      return page.problem ? null : page;
    };
    let found = aim?.cut ? aim : undefined, before = next === undefined ? undefined : held[0]?.seq;
    for (let left = 3; !found && left && before !== undefined && before > (aim?.seq ?? -1); left--) {
      const page = await look({ before, limit: PAGE, chars: 1000, ...(options.slow ? { said: true } : {}) });
      if (!page) return;
      found = goalSaid(page.events); before = page.next;
    }
    if (found?.cut) {
      const page = await look({ before: found.seq + 1, limit: 1 });
      if (!page) return;
      found = goalSaid(page.events) ?? found;
    }
    if (found) { sought = found; draw(); }
  }
  /** 它歇下来一分钟了，说了也有两分钟，记录里还是没有：多半没收下（那个窗口关过、那边撤了队）。写出来，字还给他，别让人一直等。以后又出现了的照样收掉 */
  const giveBack = (now: number) => {
    if (restedAt && now - restedAt >= 60_000) for (const said of waiting.values()) said.missed ||= said.known && now - said.time >= 2 * 60_000;
  };

  /** 它没在干活，而且那时手上最后这一件已经有了：它说完了的，这一轮就完了（在等你定的也是）。话没说完的，要知道它停了、
   *  以后又读过一遍才算，免得把还没读到的当成没有；刚对它说的先等一会儿，叫醒、排上队都要工夫，除非是人在这里按停的 */
  const finish = () => {
    const last = held.at(-1);
    if (!last || !standing || standing.running) return;
    const seen = last.time !== undefined && standing.at !== undefined ? standing.at >= last.time : standing.asked >= freshAt;
    const soon = !halted && last.type === 'user/message' && Date.now() - (last.time ?? 0) < SOON;
    if (!seen) return;
    if (standing.stopped && standing.aborted) ends.set(last.seq, 'aborted');
    else if (answered(last) || (standing.stopped && asked > told && !soon)) ends.set(last.seq, endOf(last));
  };

  /** 重读最新的。和手上的接得上就只把多出来的接在后面，翻出来的旧内容和看到哪一段都不动；接不上才整窗重来。
   *  quiet：页面自己定时读的，上一次没发成的那句提示留着 */
  async function refresh(quiet = false): Promise<void> {
    if (disposed) return;
    const mine = ++generation;
    let page: ConversationPage, turn: number, began: number, fresh: readonly SessionEvent[] | null, renewed = false;
    let after = whole() ? undefined : held.at(-1)?.seq;
    for (let limit = held.length ? RECENT : PAGE; ; limit = PAGE, after = undefined) {
      turn = ++order; began = Date.now();
      page = await read(after !== undefined ? { after, limit } : options.slow && limit === PAGE ? FIRST : { limit });
      if (disposed || mine !== generation) return;
      renewed ||= !!page.anew;
      fresh = newerIn(page, after) ?? freshIn(held, page.events);
      if (fresh || page.problem || limit === PAGE) break;
    }
    if (page.problem) {
      if (page.problem.unavailable) withdraw();
      const error = { code: 'seat/read-failed', message: page.problem.text };
      // 打开了的照样开着，还没说过话的也是：消息列表见到 error 会当成没打开，看到哪一段、刚说的那一句就丢了。不让看了的才收掉
      patch(!page.problem.unavailable && snapshot.getSnapshot().openState === 'open' ? { readError: error } : { openState: 'error', openError: error, readError: null, hasMore: false, loadingOlder: false, historyLoadStatus: 'idle' });
      return;
    }
    asked = turn;
    lastReadBegan = began;
    if (after === undefined) wholeAt = Date.now();
    const { voice = null, now } = page;
    stated = now?.goal && { id: now.goal.id, text: now.goal.objective, seq: -1, told: true, ...(now.goal.cut ? { cut: true } as const : {}) };
    // 那台自己说得出来，这个浏览器里就不另外记着
    if (stated && !stated.cut) options.goals?.drop();
    if (!fresh) {
      page = await toOpening(page);
      if (disposed || mine !== generation) return;
      if (!held.length) for (const said of options.shelf?.list() ?? []) if (!waiting.has(said.id)) waiting.set(said.id, { ...said, known: false });
      restart(page, renewed);
      since = openFrom(held, { more: next !== undefined, ends }, FEW, ROUNDS);
      patch({ loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: older(), long: true });
    } else held = [...held, ...fresh];
    if (!fresh || fresh.length) freshAt = Date.now();
    // 节点明确报回 queued 时，按节点为准同步本地排队集合（支持换电脑打开与已送出/已撤回同步）。这一回没报的（没有排着的就不写、换了旧程序），上一回那份不作数了，照自己记的来
    serverQueued = page.queued ?? null;
    if (page.queued !== undefined) {
      const liveIds = new Set(page.queued.map((q) => q.said).filter((id): id is string => typeof id === 'string' && id !== '')), seen = new Set(sentAs.values());
      let changed = false;
      for (const q of page.queued) {
        // 对话里已经看到了的，不再当成没看到的记回去
        if (q.said && q.mine && typeof q.text === 'string' && q.text !== '' && !waiting.has(q.said) && !seen.has(q.said)) {
          waiting.set(q.said, { id: q.said, placement: 'queued', time: q.at ?? Date.now(), text: q.text, after: held.at(-1)?.seq ?? -1, known: true });
          changed = true;
        }
      }
      for (const [id, entry] of [...waiting]) {
        if (entry.placement === 'queued' && !liveIds.has(id) && entry.time < began) {
          waiting.delete(id);
          changed = true;
        }
      }
      if (changed) keep();
    }
    settle();
    giveBack(began);
    finish();
    shed();
    draw();
    retire();
    void lookBack(); void seekAim();
    const none = !held.length && next === undefined;
    // 重读成功＝人已经能核对上一次到底发没发出去，那句提示收掉
    patch({ openState: 'open', openError: null, readError: null, voice, ...(quiet ? {} : { unsent: null }), hasMore: older(), blank: none && !standing, empty: none && !!standing && !waiting.size && !buildQueuedItems().length });
    reader?.go();
  }

  /** defer：消息列表要自己挑时候接，读回来先放着，等它调 consumeOlder。手上收起来的先画，不用去问节点 */
  async function loadOlder(defer = false): Promise<void> {
    if (!defer) consumeOlder();
    if (disposed || ready || !older() || snapshot.getSnapshot().loadingOlder) return;
    const mine = epoch, got = (page: typeof ready) => {
      ready = page;
      patch({ loadingOlder: false, historyLoadStatus: 'pendingConsumption' });
      if (!defer) consumeOlder();
    };
    if (tucked()) { got('tucked'); return; }
    patch({ loadingOlder: true, historyLoadStatus: 'loading' });
    const page = await read({ before: next, limit: options.slow ? FIRST.limit : PAGE }, held[0]?.seq);
    if (disposed || mine !== epoch) return;
    if (page.problem) {
      if (page.problem.unavailable) {
        withdraw();
        patch({ openState: 'error', openError: { code: 'seat/read-failed', message: page.problem.text }, hasMore: false });
      }
      patch({ loadingOlder: false, historyLoadStatus: 'error' });
      return;
    }
    got(page);
  }

  /** 把放着的那一页接到最前面。没有放着的回 false */
  function consumeOlder(): boolean {
    if (disposed || !ready) return false;
    if (ready === 'tucked') { const shown = held.length - tucked(); since = drawFrom(held, { more: next !== undefined, ends }, shown + PAGE, shown + WHOLE); }
    else { held = [...ready.events, ...held]; next = ready.next; }
    ready = null;
    draw();
    patch({ historyLoadStatus: 'idle', hasMore: older() });
    reader?.go();
    return true;
  }

  /** 那一句是手上第几件：手上没有的往前读着找，收起来的画出来。读到比它还早了也没有、太远了、没读成的是 undefined */
  async function seek({ text, time, seq }: Spot, signal: AbortSignal): Promise<number | undefined> {
    const words = flat(text).slice(0, HEAD), until = Date.now() + SEEK_MS, apart = (e: SessionEvent) => Math.abs((e.time ?? Infinity) - time);
    // 两台的钟有出入：读到比那个时刻再早半小时，才算那一段都看过了
    const passed = () => next === undefined || (seq === undefined ? (held[0]?.time ?? Infinity) <= time - APART : (held[0]?.seq ?? 0) <= seq);
    /** 「继续」这样的话说过好几遍：时刻最近的那一句。前面还有没读到的，差出一分钟就先不认 */
    const find = (): SessionEvent | undefined => {
      const like = (e: SessionEvent) => flat(saidIn(e)?.text ?? wordsIn(e)).includes(words);
      if (seq !== undefined) return held.find((e) => e.seq === seq && (like(e) || apart(e) <= APART));
      const hit = held.filter((e) => e.type === 'user/message' && !e.from?.startsWith('goal') && like(e)).sort((a, b) => apart(a) - apart(b)).at(0);
      return hit && apart(hit) <= (passed() ? APART : 60_000) ? hit : undefined;
    };
    for (let left = SEEKS; !disposed && !signal.aborted; left--) {
      consumeOlder();
      const hit = find(), at = hit ? held.indexOf(hit) : -1;
      if (hit && hit.seq < since) since = drawFrom(held, { more: next !== undefined, ends }, held.length - at, held.length - at + WHOLE);
      if (hit || !left || passed() || Date.now() > until) {
        draw(); patch({ hasMore: older(), historyWasPartial: older() }); reader?.go();
        return hit?.seq;
      }
      // 消息列表自己也在往前读：等它读完
      if (snapshot.getSnapshot().loadingOlder) { left++; await new Promise((go) => { setTimeout(go, 100); }); continue; }
      const mine = epoch, first = held[0]?.seq;
      patch({ loadingOlder: true, historyLoadStatus: 'loading' });
      const page = await read({ before: next, limit: options.slow ? FIRST.limit : PAGE }, first);
      if (disposed) return undefined;
      if (mine !== epoch) continue;
      patch({ loadingOlder: false, historyLoadStatus: 'idle' });
      if (page.problem) return undefined;
      // 一段一段先接上，不画；找到了一起画
      if (since === -Infinity && first !== undefined) since = first;
      held = [...page.events, ...held]; next = page.next;
    }
    return undefined;
  }

  /** `text` 是接口给的结果原话（发给了当前轮、排上了队、停了、本来就没在跑） */
  async function act(run: () => Promise<SessionResult<string>>): Promise<SeatResult<{ accepted: true; text: string; decision?: boolean; queued?: boolean; resumed?: boolean; requestId?: string }>> {
    if (disposed) return { ok: false, error: { code: 'seat/closed', message: '会话已关闭' } };
    const result = await run();
    if (!result.ok) {
      if (result.unavailable && !disposed) withdraw();
      return { ok: false, error: { code: result.answered ? REFUSED : result.unsure ? UNKNOWN : 'seat/action-failed', message: result.text } };
    }
    return { ok: true, value: { accepted: true, text: result.data, ...(result.decision ? { decision: true } : {}), ...(result.queued ? { queued: true } : {}), ...(result.resumed ? { resumed: true } : {}), ...(result.requestId ? { requestId: result.requestId } : {}) } };
  }

  /** 等他去那台电脑上点「允许」：短码写在输入框上面，他点「不等了」就不再等。换模型的，上一句没发成的原因还留着 */
  const asking = (confirmFor: AskedFor): Waits => {
    const quit = new AbortController();
    return { stop: quit.signal, confirm: (confirm) => {
      if (confirm === null) knocking.delete(quit); else knocking.add(quit);
      if (!disposed && confirm !== snapshot.getSnapshot().confirm) patch({ confirm, confirmFor, ...(confirmFor === 'model' ? {} : { unsent: null }) });
    } };
  };

  /** 重新打开以后还认得上次那几句：编号不能重 */
  const newId = () => `seat-${anyId()}`;
  /** 输入框交来、还没发出去的几句：发成了告诉它一声，它好把草稿清掉 */
  const begun = new Map<string, { readonly onAccept?: () => void }>();
  const projections = new Map<string, Observable<unknown>>(Object.entries(options.faces ?? {}));

  const session = {
    sessionId,
    getSnapshot: snapshot.getSnapshot,
    subscribe: snapshot.subscribe,
    projections: {
      faceOf(key: string): Observable<unknown> {
        let face = projections.get(key);
        if (!face) projections.set(key, (face = constant(undefined)));
        return face;
      },
    },
    beginSubmission(input: { readonly onAccept?: () => void }) {
      const requestId = newId();
      begun.set(requestId, input);
      return { requestId, abandon: () => { begun.delete(requestId); } };
    },
    async prompt(content: ReadonlyArray<{ type: string; text?: string; receiptId?: string }>, mode: 'queue' | 'steer', _signal?: AbortSignal, requestId = newId()): Promise<SeatResult<{ accepted: true }>> {
      const typed = begun.has(requestId), accepted = begun.get(requestId)?.onAccept;
      begun.delete(requestId);
      const isText = (part: { type: string; text?: string }) => part.type === 'text' && typeof part.text === 'string';
      const text = content.map((part) => (isText(part) ? part.text : '')).join(''), others = content.filter((part) => !isText(part));
      const clicked = Date.now(), hand = byHand(snapshot.getSnapshot().voice), before = typed ? options.tried?.of(text) : undefined, open = before?.there ? undefined : before;
      // 上次没准信的同一句：拿原来的编号、照原来的送法再送，那台认得出，不会送两遍。目标的命令不能：那台会照当时的答复回，不真的去办
      const last = hand.own && !others.length && open?.as && !open.images && clicked - open.as.at < SAME_FOR ? open.as : undefined;
      // 到会话里去认它，从哪一件以后找：上次那一下还没准信的，从那时算起
      const now = held.at(-1)?.seq ?? -1, since = open && (open.as || open.end === 'unsure') ? Math.min(open.after, now) : now, after = last ? since : now;
      /** 字还在框里，为什么没送到跟着它记下。点的是页面上现成的一句，框里的不是它，不记 */
      const note = (why: string, more: Pick<Try, 'end' | 'as' | 'there'> = {}) => { if (typed && text.trim()) options.tried?.keep({ text: text.trim(), why, at: clicked, after: since, ...(others.length ? { images: others.length } : {}), ...more }); };
      const refuse = (code: string, message: string): SeatResult<never> => { patch({ unsent: message, promptAttempted: true }); note(message); return { ok: false, error: { code, message } }; };
      const stagedImages: { readonly receiptId: string; readonly draft: StagedDraftImage }[] = [];
      for (const { type, receiptId } of others) {
        const draft = type === 'file' && typeof receiptId === 'string' ? options.resolveDraftImage?.(receiptId) : undefined;
        if (!draft) return refuse('seat/unsupported', `席位会话接口不支持${snapshot.getSnapshot().canImages ? '这种附件，只能发 PNG、JPEG、WebP 图片' : '图片或附件，只能发纯文字'}`);
        stagedImages.push({ receiptId: receiptId!, draft });
      }
      const was = standing?.goal, chosen = !standing || standing.picks ? options.sendMode?.() : undefined;
      const how = last?.how ?? chosen ?? (standing?.straight ? 'steer' : mode), sendId = last?.id ?? requestId;
      const placement: Unseen['placement'] = !chosen && !snapshot.getSnapshot().running ? 'transcript' : how === 'steer' ? 'steering' : 'queued';
      // 目标只认他本人的话：代办的只送这一句
      const plan = hand.own ? options.plan?.(text) : undefined;
      let uploadedIds: string[] | undefined;
      if (stagedImages.length > 0) {
        if (!snapshot.getSnapshot().canImages || !datasource.uploadImage) {
          return refuse('seat/no-images', noImages(sessionId));
        }
        if (!hand.own) return refuse('seat/owner-required', '只有属主本人在页面上亲手点才能发图，字和图都留在输入框。');
        if (plan) return refuse('seat/command-with-images', '命令不能和图片一起发，请先去掉图片再发命令。');
        note('图还没传完，这一页就关了。');
        // 逐张传给节点：任一张断了或失败立刻中止，不发消息，字和图全留在输入框
        const ids: string[] = [];
        for (let i = 0; i < stagedImages.length; i++) {
          const up = await datasource.uploadImage(stagedImages[i].draft.file, abort.signal, `${requestId}-i${i}`);
          if (disposed) return { ok: false, error: { code: 'seat/closed', message: '会话已关闭' } };
          if (!up.ok) {
            if (up.unavailable) withdraw();
            return refuse('seat/image-upload-failed', up.text);
          }
          ids.push(up.data.image);
        }
        uploadedIds = ids;
      }
      // 先记成「没收到准信」再送：路上这一页关了、刷新了，打开还写着。等他去点「允许」的时候关了的，写去点哪里
      const goal = goalAsked(text) !== undefined, as = hand.own && !goal ? { as: { id: sendId, how, at: last?.at ?? clicked } } : {}, asks = asking('say');
      const going = () => note(goal ? UNSURE_GOAL : UNSURE, { end: 'unsure', ...as });
      const waits: Waits = { stop: asks.stop, confirm(code) { asks.confirm(code); if (disposed) return; if (code === null) going(); else note(UNALLOWED, as); } };
      going();
      const say = (words: string, rid?: string, imgs?: readonly string[]) => act(() => datasource.send(words, how, abort.signal, hand, waits, rid, imgs));
      let result = await say(plan?.command ?? text, plan ? undefined : sendId, plan ? undefined : uploadedIds), told: string | undefined;
      // 目标那一下有了答复，再原样说这一句：办成了、那台说办不了，都照样说。没送到的到此为止，字还留着
      if (plan && !disposed && (result.ok || result.error.code === REFUSED)) {
        told = result.ok ? plan.done : plan.refused;
        result = await say(text, sendId, uploadedIds);
      }
      if (disposed) {
        if (result.ok) note('', { there: true });
        return result;
      }
      patch({ unsent: result.ok ? null : result.error.message, promptAttempted: true, receipt: told ?? null, goalReceipt: false });
      if (!result.ok) {
        const { code, message } = result.error;
        note(message, code === UNKNOWN ? { end: 'unsure', ...as } : code === REFUSED ? { end: 'answered' } : {});
        // 本人的话没送成：那台可能不认了。再读一遍，输入框上面照现状写
        if (hand.own) void refresh(true);
        return result;
      }
      halted = heldUp = 0;
      // 目标的命令，那一行先写那台的答复。光打「/goal」是问一声，答复另写一行，留着给他看
      const decided = !!result.value.decision, rules = decided && !told && !!goalAsked(text);
      const wireId = result.value.requestId ?? sendId;
      let previews: SentImagePreview[] | undefined;
      if (stagedImages.length > 0) {
        previews = stagedImages.map(({ draft }) => {
          const url = URL.createObjectURL(draft.file);
          createdUrls.push(url);
          return { url, name: draft.name ?? draft.file.name, mediaType: draft.mediaType };
        });
        sentImagePreviews.set(wireId, previews);
        queuedFiles.set(wireId, stagedImages.map(({ draft }) => draft.file));
        for (const { receiptId } of stagedImages) options.dropDraftImage?.(receiptId);
      }
      accepted?.();
      if (typed) options.tried?.drop();
      receiptFor = decided || told ? null : wireId;
      // 又说了一句：上次没收下的那几句不再提
      drop();
      const finalPlacement: Unseen['placement'] = result.value.queued ? 'queued' : placement;
      const mine: Unseen & { known: boolean; imageCount?: number } = {
        id: wireId, placement: finalPlacement, time: Date.now(), text, after, known: covers(after),
        ...(stagedImages.length > 0 ? { imageCount: stagedImages.length } : {}),
      };
      if (!decided) waiting.set(wireId, mine);
      // 发的工夫里定时重读可能已经读到它了：那就不用再写一条
      settle();
      keep();
      const still = waiting.has(wireId), mq = useMarketQueue();
      patch({
        ...(still && (!mq || finalPlacement !== 'queued') ? { pendingSubmissions: [...snapshot.getSnapshot().pendingSubmissions, asSent(mine, previews)] } : {}),
        queuedItems: buildQueuedItems(),
        missed: null, empty: false, parked: 0, recallNotice: null,
        // 目标怎么样了先写。排在那台队里的那一条自己写着「排着」；打进窗口的，几时看得到只有那台说得清，照写。窗口空着、前面还有话的，那一条自己写着正在送
        receipt: told ?? (decided || (still && (result.value.queued ? !standing?.sends : placement !== 'queued')) ? result.value.text : null),
        goalReceipt: rules,
      });
      if (rules) await rule(goalIn(text), null, was); else await refresh();
      return result;
    },
    async cancel(): Promise<SeatResult<{ accepted: true; text: string }>> {
      if (options.confirmStop && !await options.confirmStop()) return { ok: true, value: { accepted: true, text: '没有停。' } };
      const result = await act(() => datasource.stop(abort.signal));
      // 停了又马上接着看排着的话，就不写「排着的它还没看」
      if (result.ok) { if (!result.value.resumed) halted = Date.now(); draw(); await refresh(); }
      return result;
    },
    loadOlder: (how?: { readonly deferConsumption?: boolean }) => loadOlder(how?.deferConsumption),
    consumeOlder,
    async loadThrough(seq: number): Promise<void> {
      const top = () => held[tucked()]?.seq ?? -1;
      while (!disposed && older() && top() * SEQ_SPAN > seq) {
        const before = top();
        await loadOlder();
        if (top() === before) return;
      }
    },
    readAttachment: async () => unsupported('读附件'),
    updateQueue: async () => unsupported('查看和修改排队的消息'),
    rename: async () => unsupported('改名'),
    command: async (): Promise<SeatResult<{ matched: boolean }>> => ({ ok: true, value: { matched: false } }),
  };

  const binding = { sessionId, session, eventSource, ctx: scope };

  // `id` 和 `retainedBy.mainView` 是上游挑「当前会话」用的
  const row = { id: sessionId, sessionId, title: '', cwd: '', running: false, retainedBy: { mainView: 1 } };
  const list = constant({ phase: 'ready' as const, ids: [sessionId], byId: { [sessionId]: row } });
  const kept = constant({ referenceCount: 1, retainedBy: { mainView: 1 } });
  const notKept = constant({ referenceCount: 0, retainedBy: {} });

  /** 上游经服务找回来的上下文包过一层，不是 scope 这个对象；认的是同一次装载（fiber） */
  const fiberOf = (ctx: unknown) => (ctx as { fiber?: unknown } | null | undefined)?.fiber;
  const mine = (ctx: unknown) => !disposed && (ctx === scope || (fiberOf(scope) !== undefined && fiberOf(ctx) === fiberOf(scope)));

  const sessions = {
    list,
    retainInfo: (id: string) => (id === sessionId && !disposed ? kept : notKept),
    binding: (id: string) => (id === sessionId && !disposed ? binding : undefined),
    scope: (id: string) => (id === sessionId && !disposed ? scope : undefined),
    scopeOf: (ctx: unknown) => (mine(ctx) ? sessionId : undefined),
    sessionOf: (ctx: unknown) => (mine(ctx) ? session : undefined),
    subagentAddress: () => undefined,
  };

  return {
    sessions,
    binding,
    refresh,
    seek,
    /** 撤回排着（或没送进去）的那一句：先问节点，没问到不提前拿掉，重读一遍 queued 再下结论 */
    async recall(said: string, readDraft: () => string, writeDraft: (text: string) => void, restoreImages?: (files: readonly File[]) => Promise<void> | void): Promise<void> {
      if (disposed || !datasource.recall || snapshot.getSnapshot().recallingId !== null || snapshot.getSnapshot().againId !== null) return;
      const item = snapshot.getSnapshot().queuedItems.find((x) => x.mine && x.requestId === said);
      if (!item) return;
      const isLost = !!item.lost, unwanted = snapshot.getSnapshot().sends && !!item.kept && item.kept !== 'images';
      const savedFiles = queuedFiles.get(said);
      const hand = byHand(snapshot.getSnapshot().voice ?? true);
      const asks = asking('recall');
      patch({ recallingId: said, recallNotice: null });
      const removeLocal = () => {
        waiting.delete(said);
        queuedFiles.delete(said);
        if (serverQueued !== null) serverQueued = serverQueued.filter((q) => q.said !== said);
        keep();
        const clearReceipt = receiptFor === said;
        if (clearReceipt) receiptFor = null;
        patch({ queuedItems: buildQueuedItems(), parked: parkedNow(), ...(clearReceipt ? { receipt: null, goalReceipt: false } : {}) });
      };
      const doneRecalled = () => {
        removeLocal();
        // 撤回来的字放回框里：它不是「已经送到了」的那一句了
        if (options.tried?.of(item.text)) options.tried.drop();
        const hasFiles = !!savedFiles?.length, draft = readDraft().trimEnd();
        if (snapshot.getSnapshot().shut !== null && (item.text || hasFiles)) {
          // 这里没有输入框：原文先放进草稿里，它再打开就看得到；图存不住
          if (item.text) writeDraft(draft ? `${draft}\n${item.text}` : item.text);
          patch({ recallNotice: { text: `${isLost ? '收起了' : '撤回了'}。${item.text ? '原文留着：这里又能说话的时候，它就在输入框里。' : ''}${hasFiles ? '图没留下来，要用就重新选。' : ''}`, tone: 'ok' } });
        } else if (isLost) {
          patch({ recallNotice: { text: '已收起。', tone: 'ok' } });
        } else if (unwanted) {
          // 点的是「不要了」：字不进输入框，点错了还拿得回来
          patch({ recallNotice: { text: '不送了。', tone: 'ok', ...(item.text ? { restoreText: item.text } : {}) } });
        } else if (!item.text && !hasFiles) {
          // 是一张图、还是一句字没留下来，这里分不出：两样都说
          patch({ recallNotice: { text: '撤回了。原来的字和图没留在这个浏览器里，要用就重新写、重新选。', tone: 'ok' } });
        } else if (!readDraft().trim()) {
          if (item.text) writeDraft(item.text);
          if (hasFiles) void restoreImages?.(savedFiles!);
          const msg = item.text && hasFiles ? '撤回了，原文和图片已放回输入框。' : hasFiles ? '撤回了，图片已放回输入框。' : '撤回了，原文已放回输入框。';
          patch({ recallNotice: { text: msg, tone: 'ok' } });
        } else {
          patch({ recallNotice: { text: '撤回了。', tone: 'ok', ...(item.text ? { restoreText: item.text } : {}), ...(hasFiles ? { restoreFiles: savedFiles } : {}) } });
        }
        options.onRecalled?.();
      };
      const applyDefinitive = (res: Awaited<ReturnType<NonNullable<typeof datasource.recall>>>): boolean => {
        // 说不准送没送到的，那台只收走记号，不算撤回：也一样收起
        if (res.ok && (res.recalled || (isLost && res.why === 'gone'))) {
          doneRecalled();
          void refresh(true);
          return true;
        }
        if (res.ok && !res.recalled) {
          if (res.why === 'read') patch({ recallNotice: { text: '它已经读到了，撤不回。', tone: 'warn' } });
          else patch({ recallNotice: { text: '这句已经不在排着了。', tone: 'warn' } });
          void refresh(true);
          return true;
        }
        if (!res.ok && res.noRecall) {
          patch({ canRecall: false, cannotRecall: res.text, recallNotice: { text: res.text, tone: 'warn' } });
          options.onRecalled?.();
          return true;
        }
        return false;
      };
      const recallReqId = anyId();
      try {
        let res = await datasource.recall(said, abort.signal, hand, asks, recallReqId);
        if (disposed) return;
        if (applyDefinitive(res) || res.ok) return;
        if (res.unsure) {
          // 断线/503/504：用同一个 request_id 再问一次节点拿准话（节点认得会回 replayed）；
          // 仍无准话绝不猜「撤回了」或按前缀猜「已经读到了」，写明没问到并保留原文与「放回输入框」。
          patch({ recallNotice: { text: '没问到，不知道撤没撤，正在用同一个编号再问一次…', tone: 'warn' } });
          res = await datasource.recall(said, abort.signal, hand, asks, recallReqId);
          if (disposed) return;
          if (applyDefinitive(res) || res.ok) return;
          void refresh(true);
          if (res.unavailable) withdraw();
          patch({
            recallNotice: {
              text: res.unsure ? '没问到，不知道撤没撤。' : res.text,
              tone: 'warn',
              ...(item.text ? { restoreText: item.text } : {}),
            },
          });
          return;
        }
        if (res.unavailable) withdraw();
        patch({ recallNotice: { text: res.text, tone: 'warn' } });
      } finally {
        if (!disposed) patch({ recallingId: null });
      }
    },
    /** 市场没自动送的那一句，他点了「还要」：当场去送。没进去的，那一句自己写着为什么；它没写的写在下面 */
    async again(said: string): Promise<void> {
      const { queuedItems, recallingId, againId, voice } = snapshot.getSnapshot();
      if (disposed || !datasource.deliver || recallingId !== null || againId !== null || !queuedItems.some((x) => x.mine && x.requestId === said)) return;
      const hand = byHand(voice ?? true), asks = asking('say');
      patch({ againId: said, recallNotice: null });
      try {
        const r = await datasource.deliver(said, abort.signal, hand, asks), text = r.ok ? putText(r.data) : r.text;
        if (disposed) return;
        if (!r.ok && r.unavailable) withdraw();
        patch({ recallNotice: text ? { text, tone: 'warn' } : null });
        await refresh(true);
        options.onRecalled?.();
      } finally { if (!disposed) patch({ againId: null }); }
    },
    clearRecallNotice(): void { if (!disposed) patch({ recallNotice: null }); },
    setRecall(can: boolean, cannot?: string): void {
      if (disposed) return;
      const cur = snapshot.getSnapshot(), nextCannot = can ? null : cannot ?? null;
      if (cur.canRecall !== can || cur.cannotRecall !== nextCannot) {
        patch({ canRecall: can, cannotRecall: nextCannot });
        retire();
      }
    },
    setImages(can: boolean): void {
      if (disposed) return;
      if (snapshot.getSnapshot().canImages !== can) patch({ canImages: can });
    },
    /** 画着的几段话里没给全的 */
    cuts: cuts as Observable<ReadonlyMap<string, CutText>>,
    /** 没读到的那几段，他点了「再试一次」 */
    readOn(seqs: readonly number[]): void { if (reader && !disposed) for (const seq of seqs) reader.again(seq); },
    /** 换模型也要等他点的（models.ts） */
    asking,
    /** 不等他去那台电脑上点「允许」了：在等的都停，那句不送，字留着 */
    giveUp: (): void => { for (const quit of knocking) quit.abort(); },
    /** 没收下的那几句他拿回去了 */
    forget(): void { drop(); keep(); patch({ missed: null }); },
    /** 开会话时先写好的第一句（words）没说成，字已经放进输入框：原因和在这里说没发成的写在一处，也一样记下。unsure：可能送到了 */
    fail(why: string | null, words = '', unsure = false): void {
      if (disposed) return;
      patch({ unsent: why || null });
      if (why && words.trim()) options.tried?.keep({ text: words.trim(), why, at: Date.now(), after: held.at(-1)?.seq ?? -1, ...(unsure ? { end: 'unsure' as const } : {}) });
    },
    /** 框里的这一句（box）上次没送到：写什么；没有是 null。staged：这会儿框里添着几张图 */
    past(box: string, staged = 0): Past | null {
      const { tried } = options;
      if (!tried || disposed) return null;
      const was = tried.of(box), { openState } = snapshot.getSnapshot();
      if (!was) { if (arrived) tried.drop(); arrived = false; return null; }
      // 记录还没读到：先不写，免得写了「没送到」又改口。读不出来的照记着的写
      if (!asked) return openState === 'error' ? { text: triedText(was, false, staged) } : null;
      // 手上最后一件比那时的还早：那边的记录换过，从头看
      const after = was.after > (held.at(-1)?.seq ?? -1) ? -1 : was.after, key = `${epoch} ${was.at}`;
      if (was.there || landed(was, after) || (was.as && serverQueued?.some((q) => q.said === was.as!.id && !q.lost))) {
        if (!was.there) tried.keep({ ...was, there: true });
        arrived = true;
        return { there: true };
      }
      const near = covers(after);
      if (was.end === 'unsure' && !near && sifting !== key) void sift(was, after, key);
      return { text: triedText(was, near ? !clipped(after) : sifted === key, staged) };
    },
    /** 在输入框上面写一句，留到下一次发 */
    note(words: string): void { if (!disposed) { receiptFor = null; patch({ receipt: words, goalReceipt: false }); } },
    setChoice(choice: Choice | null): void { if (!disposed) patch({ choice }); },
    /** 他点开、收起了写目标的那一块：目标的原话要拿给他改 */
    setAiming(on: boolean): void { if (!disposed) { aiming = on; draw(); void (on && stated ? refresh(true) : seekAim()); } },
    /** 目标在那一块里立上了、改好了、撤掉了，照 rule 写；was 是点的时候 getSnapshot 里的 goal */
    aimed: rule,
    /** 打开那一块时问来的：那台说，它现在的目标写的就是这一句。是哪一个目标的，画的时候照清单记上 */
    aimIs(text: string): void { options.goals?.keep(text, held.at(-1)?.seq ?? -1); if (!disposed) draw(); },
    /** 它交出来的文件里有没有这个：路径照它写的原样，写在第几条里。消息列表把反斜杠都换成了斜杠再问；交过几回的认最近一回 */
    handed(path: string): { path: string; at: number } | undefined {
      for (const e of [...held].reverse()) for (const file of e.files ?? []) if (file.path.replaceAll('\\', '/') === path.replaceAll('\\', '/')) return { path: file.path, at: e.seq };
      return undefined;
    },
    /** 它在不在干活：决定输入框是发送还是停止、回车是直接说还是排队、最后这一轮算不算完 */
    setStanding(now: Standing): void {
      if (disposed) return;
      standing = now; told = ++order;
      // 办成以后才问的清单：节点自己的会话当场就准，别的电脑上的等它变了才算跟上。说不出目标走到哪的旧版，那句答复就留着
      if (ruled && now.asked >= ruled.at && (!options.slow || !same(now.goal, ruled.was) || now.asked - ruled.at >= CAUGHT_UP)) { ruled = null; if (snapshot.getSnapshot().goalReceipt) patch({ goalReceipt: false, ...(now.goal === undefined ? {} : { receipt: null }) }); }
      restedAt = now.rests ? restedAt || Date.now() : 0;
      heldUp = now.stopped && now.queued ? heldUp || Date.now() : 0;
      const { running, shut, sends } = snapshot.getSnapshot(), closed = now.shut ?? null;
      if (running !== now.running || shut !== closed || sends !== !!now.sends) patch({ running: now.running, shut: closed, sends: !!now.sends });
      // 它空下来了，「它在忙，这一轮完了就看到」就不对了：那一句自己写着正在送
      if (now.sends && receiptFor && waiting.get(receiptFor)?.placement === 'queued') { receiptFor = null; patch({ receipt: null, goalReceipt: false }); }
      finish();
      draw();
      // 停在半路的，马上再读一遍：可能它的答话刚写完，还没读到。在别处换了一个目标的也再读
      const last = held.at(-1);
      if (swapped() || (last && now.stopped && !ends.has(last.seq))) void refresh(true);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      abort.abort();
      if (reader) reader.stop();
      clearTimeout(gathering);
      for (const url of createdUrls.splice(0)) {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }
    },
  };
}
