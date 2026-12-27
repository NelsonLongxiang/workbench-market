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
import { byHand, newerIn, type PageAsk, type SessionBlock, type SessionEvent, type SessionPage, type SessionResult } from '../../seat-session.ts';
import { answered, goalOpen, SOON, taskOf, unanswered, wordsIn, type Plan, type TaskSaid } from '../../sessions-view.ts';
import type { ConversationDataSource, ConversationPage, Waits } from '../conversation-datasource.ts';
import { endOf, eventDrawer, LEFT, opened, SeatEventSource, SEQ_SPAN, type End } from './events.ts';

export interface Observable<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

export interface SeatFailure { readonly code: string; readonly message: string }
/** 上游 `PendingSubmission` 的字段：发成功了、会话里还没看到的一句。接口读不到节点上的队列，这是页面自己记的，关掉就没了。
 *  排队的由上游画在输入框上面那一条里，别的画在消息列表末尾 */
export interface SentMessage {
  readonly requestId: string;
  readonly placement: 'transcript' | 'queued' | 'steering';
  readonly time: number;
  readonly text: string;
  readonly attachments: readonly never[];
}
export type SeatResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: SeatFailure };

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
  /** 刚才那句在等他去那台电脑上点「允许」：要对的短码；null 是没在等 */
  readonly confirm: string | null;
  /** 停在末尾、人问的还没答的那一行；后面又说了话、又在干活，就没有 */
  readonly left: number | null;
  /** 往前补读了几段，还没见到最近一次有人对它说的那句 */
  readonly long: boolean;
  /** 停着，它的目标还没做完 */
  readonly goal: boolean;
  /** 它停下来让他选的一次。摆不摆由页面定（setChoice） */
  readonly choice: Choice | null;
  /** 看的人从这里说的话，那台当他本人说的（true）还是当代办（false）；看的人不是属主就是 null */
  readonly voice: boolean | null;
  /** 写在输入框上面的：接口对刚才那句的答复原话（叫醒了它、发给了当前轮、照这句办了），或者点了一个文件以后写的路径 */
  readonly receipt: string | null;
  /** 已经有内容以后，某一次重读没成：内容照样留着 */
  readonly readError: SeatFailure | null;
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
/** 线路慢的那台：头一页少要一点，先看得到。每段话只有开头的，随后把最后几句取全 */
const FIRST: PageAsk = { limit: 40, chars: 2000 }, FILL = 3;

/** 页面从别处知道的：它在不在干活、停没停（在等人的不算停）；at 是它的记录最后动过的时刻（它那台机器的钟），asked 是几时去问的（这个浏览器的钟） */
export interface Standing { readonly running: boolean; readonly stopped: boolean; readonly at?: number; readonly asked: number; readonly goal?: boolean }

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

/** 送到了，那台答的是这条命令现在办不了 */
const REFUSED = 'seat/command-refused';
const unsupported = (what: string): SeatResult<never> => ({ ok: false, error: { code: 'seat/unsupported', message: `席位会话接口不支持${what}` } });

/** `scope` 是这个会话的 Cordis 上下文：对话组件把按会话的状态挂在它上面，它拆掉时一起清 */
export function createSeatSessions<Scope>(options: {
  sessionId: string; datasource: ConversationDataSource; scope: Scope;
  /** 人在页面上选的发送方式。不给就由对话组件按「当前轮在不在跑」决定 */
  sendMode?: () => 'queue' | 'steer' | undefined;
  /** 停之前先问一句；回 false 就不停 */
  confirmStop?: () => Promise<boolean>;
  /** 他亲手发的这句，要不要先动它的目标；goal：照记录看，它有没有停着、没做完的 */
  plan?: (text: string, goal: boolean) => Plan;
  /** 它自己写的「当前任务」，读到了更新的一份、或者没有了就说一声 */
  onTask?: (task: TaskSaid | undefined) => void;
  /** 它停下来让人选了、有人理了、过了时间，都说一声；手上这一段看不出来就不说 */
  onChoice?: (choice: Choice | null) => void;
  /** 去那台的线路很慢：打开时只读一页，不自己往前补；隔得更久才整页对一遍 */
  slow?: boolean;
}) {
  const { sessionId, datasource, scope } = options;
  const abort = new AbortController();
  const eventSource = new SeatEventSource();
  /** 手上的事件，从旧到新，中间不缺 */
  let held: readonly SessionEvent[] = [];
  /** 还有更早的，从它往前读。节点自己的写法，原样还给它 */
  let next: number | undefined;
  /** 停在哪一件的那一轮已经完了 */
  const ends = new Map<number, End>();
  /** 第几件是刚发出去的哪一句：同一件不能认两次 */
  const sentAs = new Map<number, string>();
  /** 刚发出去、会话里还没出现的几句：发的时候手上到哪一件 */
  const waiting = new Map<string, { after: number; readonly text: string }>();
  let drawEvents = eventDrawer(sessionId);
  /** 每次重读加一：在它之前发出、之后才回来的重读一律丢掉 */
  let generation = 0;
  /** 整窗换掉一次加一：换之前去要的更早一页，回来了也不接 */
  let epoch = 0;
  /** 读回来了、消息列表还没让接的更早一页 */
  let ready: SessionPage | null = null;
  let disposed = false;
  /** 答复写的是哪一句；那句出现了，答复就收掉。照这句办了的（decision）不会出现，留到下一次发 */
  let receiptFor: string | null = null;
  let standing: Standing | null = null;
  /** 手上最后一件是几时读到的（这个浏览器的钟） */
  let freshAt = 0;
  /** 先后：第几个知道的 standing，手上这一份是第几个去要的。同一毫秒里也分得出 */
  let order = 0, told = 0, asked = 0;
  /** 是在这里按停的，还没再说话 */
  let halted = false;
  /** 几时整页对过一遍。平常只要手上最后一件以后的；隔一阵、页面藏起来再回来，先整页取一次，那边的记录换过也看得出来 */
  let wholeAt = 0;
  const whole = () => Date.now() - wholeAt >= (options.slow ? 5 : 1) * 60_000;
  /** 不再等他去点「允许」 */
  let giveUp: (() => void) | null = null;
  let wrote: TaskSaid | undefined;
  let chose: Choice | null | undefined;

  const snapshot = store<SeatSnapshot>({
    sessionId, pendingSubmissions: [], running: false, subagent: null, removed: false,
    openState: 'loading', openError: null, hasMore: false, historyWasPartial: false, loadingOlder: false,
    historyLoadStatus: 'idle', promptError: null, unsent: null, confirm: null, blank: false, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false,
    left: null, long: false, goal: false, choice: null, voice: null, receipt: null, readError: null,
  });
  const patch = (change: Partial<SeatSnapshot>) => snapshot.set({ ...snapshot.getSnapshot(), ...change });

  /** 读一页，只要 upTo 之前的；这一段里没有能看的就接着往前，最多连读几段 */
  async function read(ask: PageAsk, upTo = Infinity): Promise<ConversationPage> {
    for (let left = 4; ; left--) {
      const page = await datasource.readPage(ask, abort.signal), events = page.events.filter((e) => e.seq < upTo);
      if (events.length || page.problem || page.next === undefined || !left) return { ...page, events };
      ask = { ...ask, before: page.next, after: undefined };
    }
  }
  /** 刚打开时一页可能不够，再往前读几段。看的人要先知道问的是什么；没有那一轮的开头，消息列表也当它是旧的一轮，收成一行，看不到它在做哪一步，
   *  写不出用时。停着的，还要看得出人问的答了没有 */
  async function toOpening(page: SessionPage): Promise<SessionPage> {
    for (let left = options.slow ? 0 : 4; left && page.events.length && page.next !== undefined && (!opened(page.events) || (standing?.stopped && unanswered(page.events) === null)); left--) {
      const older = await read({ before: page.next, limit: PAGE }, page.events[0].seq);
      if (older.problem) break;
      page = { events: [...older.events, ...page.events], next: older.next };
    }
    return page;
  }
  const draw = () => {
    const entries = drawEvents(held, { more: next !== undefined, ends, sentAs }), end = entries.at(-2)?.event;
    const left = standing?.stopped && end?.type === LEFT ? end.seq : null;
    const was = snapshot.getSnapshot(), long = was.long && next !== undefined && !opened(held), goal = !!standing?.stopped && (standing.goal ?? goalOpen(held));
    if (was.left !== left || was.long !== long || was.goal !== goal) patch({ left, long, goal });
    const task = options.onTask && taskOf(held);
    if (task?.seq !== wrote?.seq || task?.offer !== wrote?.offer) options.onTask?.(wrote = task);
    const choice = options.onChoice && choiceIn(held);
    if (choice !== undefined && (chose === undefined || choice?.seq !== chose?.seq || choice?.over !== chose?.over)) options.onChoice?.(chose = choice);
    eventSource.show(entries, next !== undefined);
  };
  /** 手上的都不要了，换成这一页：之后读到的都算新的 */
  const restart = (page: SessionPage) => {
    epoch++;
    held = page.events; next = page.next; ready = null;
    ends.clear(); sentAs.clear();
    for (const sent of waiting.values()) sent.after = -1;
    drawEvents = eventDrawer(sessionId);
  };
  /** 没权限了或席位没了：已经显示的内容一并清掉 */
  const withdraw = () => { restart({ events: [] }); waiting.clear(); draw(); patch({ pendingSubmissions: [], receipt: null }); };

  /** 刚发出去的话出现了没有。节点可能在正文前加一行代输入标记，过长的还会截断，所以认「包含开头那一段」 */
  const settle = () => {
    for (const [requestId, { after, text }] of waiting) {
      const hit = held.find((e) => e.seq > after && e.type === 'user/message' && !sentAs.has(e.seq) && wordsIn(e).includes(text.trim().slice(0, 200)));
      if (hit) { sentAs.set(hit.seq, requestId); waiting.delete(requestId); }
    }
  };
  /** 出现了的撤掉。晚一帧：等真的那一条先画出来，中间不空一下 */
  const retire = () => {
    if (snapshot.getSnapshot().pendingSubmissions.every((m) => waiting.has(m.requestId))) return;
    nextFrame(() => {
      if (disposed) return;
      const { pendingSubmissions, receipt } = snapshot.getSnapshot();
      patch({ pendingSubmissions: pendingSubmissions.filter((m) => waiting.has(m.requestId)), receipt: receiptFor && !waiting.has(receiptFor) ? null : receipt });
    });
  };

  /** 它没在干活，而且那时手上最后这一件已经有了：它说完了的，这一轮就完了（在等你定的也是）。话没说完的，要知道它停了、
   *  以后又读过一遍才算，免得把还没读到的当成没有；刚对它说的先等一会儿，叫醒、排上队都要工夫，除非是人在这里按停的 */
  const finish = () => {
    const last = held.at(-1);
    if (!last || !standing || standing.running) return;
    const seen = last.time !== undefined && standing.at !== undefined ? standing.at >= last.time : standing.asked >= freshAt;
    const soon = !halted && last.type === 'user/message' && Date.now() - (last.time ?? 0) < SOON;
    if (seen && (answered(last) || (standing.stopped && asked > told && !soon))) ends.set(last.seq, endOf(last));
  };

  /** 重读最新的。和手上的接得上就只把多出来的接在后面，翻出来的旧内容和看到哪一段都不动；接不上才整窗重来。
   *  quiet：页面自己定时读的，上一次没发成的那句提示留着 */
  async function refresh(quiet = false): Promise<void> {
    if (disposed) return;
    const mine = ++generation;
    let page: ConversationPage, turn: number, fresh: readonly SessionEvent[] | null;
    let after = whole() ? undefined : held.at(-1)?.seq;
    for (let limit = held.length ? RECENT : PAGE; ; limit = PAGE, after = undefined) {
      turn = ++order;
      page = await read(after !== undefined ? { after, limit } : options.slow && limit === PAGE ? FIRST : { limit });
      if (disposed || mine !== generation) return;
      fresh = newerIn(page, after) ?? freshIn(held, page.events);
      if (fresh || page.problem || limit === PAGE) break;
    }
    if (page.problem) {
      if (page.problem.unavailable) withdraw();
      const error = { code: 'seat/read-failed', message: page.problem.text };
      // 已经有内容的照样开着：消息列表见到 error 会当成没打开，看到哪一段就丢了
      patch(held.length ? { readError: error } : { openState: 'error', openError: error, readError: null, hasMore: false, loadingOlder: false, historyLoadStatus: 'idle' });
      return;
    }
    asked = turn;
    if (after === undefined) wholeAt = Date.now();
    const { voice = null } = page;
    if (!fresh) {
      page = await toOpening(page);
      if (disposed || mine !== generation) return;
      restart(page);
      patch({ loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: next !== undefined, long: true });
    } else held = [...held, ...fresh];
    if (!fresh || fresh.length) freshAt = Date.now();
    settle();
    finish();
    draw();
    retire();
    // 重读成功＝人已经能核对上一次到底发没发出去，那句提示收掉
    patch({ openState: 'open', openError: null, readError: null, voice, ...(quiet ? {} : { unsent: null }), hasMore: next !== undefined, blank: !held.length && next === undefined });
    if (!fresh && options.slow) void fill();
  }

  /** 头一页每段话只有开头的，把最后几句取全：它在问人的那一句多半在结尾。取齐了一起换上，换一件就要整张重画一遍。
   *  只换手上还在的那几件：等的工夫里换过记录，迟到的就没有地方放 */
  async function fill(): Promise<void> {
    const cut = held.filter((e) => e.type !== 'tool/result' && e.content.some((b) => b.type === 'text' && b.cut)).slice(-FILL);
    const full = new Map((await Promise.all(cut.map(({ seq }) => datasource.readPage({ before: seq + 1, limit: 1 }, abort.signal)))).flatMap(({ events }) => events.map((e) => [e.seq, e] as const)));
    if (disposed || !cut.some((e) => full.has(e.seq))) return;
    held = held.map((e) => (cut.includes(e) && full.get(e.seq)) || e);
    draw();
  }

  /** defer：消息列表要自己挑时候接，读回来先放着，等它调 consumeOlder */
  async function loadOlder(defer = false): Promise<void> {
    if (!defer) consumeOlder();
    if (disposed || ready || next === undefined || snapshot.getSnapshot().loadingOlder) return;
    const mine = epoch;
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
    ready = page;
    patch({ loadingOlder: false, historyLoadStatus: 'pendingConsumption' });
    if (!defer) consumeOlder();
  }

  /** 把放着的那一页接到最前面。没有放着的回 false */
  function consumeOlder(): boolean {
    if (disposed || !ready) return false;
    held = [...ready.events, ...held]; next = ready.next; ready = null;
    draw();
    patch({ historyLoadStatus: 'idle', hasMore: next !== undefined });
    return true;
  }

  /** `text` 是接口给的结果原话（发给了当前轮、排上了队、停了、本来就没在跑） */
  async function act(run: () => Promise<SessionResult<string>>): Promise<SeatResult<{ accepted: true; text: string; decision?: boolean }>> {
    if (disposed) return { ok: false, error: { code: 'seat/closed', message: '会话已关闭' } };
    const result = await run();
    if (!result.ok) {
      if (result.unavailable && !disposed) withdraw();
      return { ok: false, error: { code: result.answered ? REFUSED : 'seat/action-failed', message: result.text } };
    }
    return { ok: true, value: { accepted: true, text: result.data, ...(result.decision ? { decision: true } : {}) } };
  }

  let submissions = 0;
  /** 输入框交来、还没发出去的几句：发成了告诉它一声，它好把草稿清掉 */
  const begun = new Map<string, { readonly onAccept?: () => void }>();
  const projections = new Map<string, Observable<undefined>>();

  const session = {
    sessionId,
    getSnapshot: snapshot.getSnapshot,
    subscribe: snapshot.subscribe,
    projections: {
      faceOf(key: string): Observable<undefined> {
        let face = projections.get(key);
        if (!face) projections.set(key, (face = constant(undefined)));
        return face;
      },
    },
    beginSubmission(input: { readonly onAccept?: () => void }) {
      const requestId = `seat-${++submissions}`;
      begun.set(requestId, input);
      return { requestId, abandon: () => { begun.delete(requestId); } };
    },
    async prompt(content: ReadonlyArray<{ type: string; text?: string }>, mode: 'queue' | 'steer', _signal?: AbortSignal, requestId = `seat-${++submissions}`): Promise<SeatResult<{ accepted: true }>> {
      const accepted = begun.get(requestId)?.onAccept;
      begun.delete(requestId);
      if (!content.every((part) => part.type === 'text' && typeof part.text === 'string')) {
        const refused = unsupported('图片和附件，只能发纯文字');
        patch({ unsent: refused.ok ? null : refused.error.message, promptAttempted: true });
        return refused;
      }
      const chosen = options.sendMode?.();
      const how = chosen ?? mode;
      // 页面不知道它在不在忙的（席位会话的抽屉），按人选的算
      const placement = !chosen && !snapshot.getSnapshot().running ? 'transcript' : how === 'steer' ? 'steering' : 'queued';
      const typed = content.map((part) => part.text).join('');
      const after = held.at(-1)?.seq ?? -1;
      const hand = byHand(snapshot.getSnapshot().voice);
      // 目标只认他本人的话：代办的照原样说
      const plan: Plan = (hand.own && options.plan?.(typed, snapshot.getSnapshot().goal)) || { text: typed }, text = plan.text ?? typed;
      const asking = new AbortController(), asks: Waits = { stop: asking.signal, confirm: (confirm) => { if (!disposed && confirm !== snapshot.getSnapshot().confirm) patch({ confirm, unsent: null }); } };
      giveUp = () => asking.abort();
      const say = (words: string) => act(() => datasource.send(words, how, abort.signal, hand, asks));
      let result = await say(plan.command ?? text), told: string | undefined;
      // 目标那一下有了答复，再说这一句：办成了、没有要说的就到这里；说办不了的，这句照样说。没送到的到此为止，字还留着
      if (plan.command && !disposed && (result.ok ? plan.text !== undefined : result.error.code === REFUSED)) {
        told = result.ok ? plan.done : plan.refused;
        result = await say(text);
      }
      if (disposed) return result;
      patch({ unsent: result.ok ? null : result.error.message, promptAttempted: true, receipt: told ?? null });
      if (!result.ok) {
        // 本人的话没送成：那台可能不认了。再读一遍，输入框上面照现状写
        if (hand.own) void refresh(true);
        return result;
      }
      halted = false;
      accepted?.();
      const decided = !!result.value.decision;
      receiptFor = decided || told ? null : requestId;
      if (!decided) waiting.set(requestId, { after, text });
      // 发的工夫里定时重读可能已经读到它了：那就不用再写一条
      settle();
      const waits = waiting.has(requestId);
      patch({
        ...(waits ? { pendingSubmissions: [...snapshot.getSnapshot().pendingSubmissions, { requestId, placement, time: Date.now(), text, attachments: [] }] } : {}),
        // 目标怎么样了先写。排队的那一条自己写着「已加入队列」
        receipt: told ?? (decided || (waits && placement !== 'queued') ? result.value.text : null),
      });
      await refresh();
      return result;
    },
    async cancel(): Promise<SeatResult<{ accepted: true; text: string }>> {
      if (options.confirmStop && !await options.confirmStop()) return { ok: true, value: { accepted: true, text: '没有停。' } };
      const result = await act(() => datasource.stop(abort.signal));
      if (result.ok) { halted = true; await refresh(); }
      return result;
    },
    loadOlder: (how?: { readonly deferConsumption?: boolean }) => loadOlder(how?.deferConsumption),
    consumeOlder,
    async loadThrough(seq: number): Promise<void> {
      while (!disposed && next !== undefined && held.length && held[0].seq * SEQ_SPAN > seq) {
        const before = held[0].seq;
        await loadOlder();
        if (held[0]?.seq === before) return;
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
    /** 不等他去那台电脑上点「允许」了：那句不送，字留着 */
    giveUp: (): void => giveUp?.(),
    /** 在输入框上面写一句，留到下一次发 */
    note(words: string): void { if (!disposed) { receiptFor = null; patch({ receipt: words }); } },
    setChoice(choice: Choice | null): void { if (!disposed) patch({ choice }); },
    /** 它在不在干活：决定输入框是发送还是停止、回车是直接说还是排队、最后这一轮算不算完 */
    setStanding(now: Standing): void {
      if (disposed) return;
      standing = now; told = ++order;
      if (snapshot.getSnapshot().running !== now.running) patch({ running: now.running });
      finish();
      draw();
      // 停在半路的，马上再读一遍：可能它的答话刚写完，还没读到
      const last = held.at(-1);
      if (last && now.stopped && !ends.has(last.seq)) void refresh(true);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      abort.abort();
    },
  };
}
