/**
 * #1107 D2 适配层：用市场现有的席位会话接口实现 DSH 对话组件要的 `sessions` 服务。
 *
 * 只实现 `ui-conversation`、`ui-chat` 和 `ui-session` 实际调到的成员。一份服务只管一个席位。鉴权和限权都在服务端，
 * 这里不放宽任何东西：读、插话、排队、停止就是现有的 `/api/teams/seat-session`。
 *
 * 接不上的能力（过渡期）：没有推送（要新内容就 `refresh`）、不知道在不在跑（知道的人用 `setRunning` 告诉它）、只有纯文本、
 * 看不到队列、不能改名和执行命令。
 */
import type { ConversationDataSource, ConversationMessage, ConversationPage } from '../conversation-datasource.ts';
import { pageEvents, SeatEventSource, SEQ_SPAN } from './events.ts';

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
  /** 外面那层 `error` 是上游要的形状：对话组件按 `const { error } = promptError` 读，少一层它会抛异常 */
  readonly promptError: { readonly error: SeatFailure } | null;
  readonly blank: boolean;
  readonly lastAgentError: null;
  readonly promptAttempted: boolean;
  readonly awaitingFirstTurn: boolean;
  /** 这两样上游没有，由 ChatParts.tsx 的 SayLine 写在输入框上面。接口对刚才那句的答复原话：叫醒了它、发给了当前轮、照这句办了 */
  readonly receipt: string | null;
  /** 已经有内容以后，某一次重读没成：内容照样留着 */
  readonly readError: SeatFailure | null;
}

function store<T>(initial: T) {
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

const same = (a: ConversationMessage, b: ConversationMessage) => a.role === b.role && a.text === b.text && a.time === b.time;

/**
 * 新读到的一页和手上的怎么对上：返回「手上的编号 - 节点这次给的编号」，对不上是 null。
 * 节点的编号不一定一直指同一条：日志太大时它只读末尾一段，编号跟着那一段往后走。所以从上次的错位起往后试，重叠的每一条都一样才算。
 */
export function align(held: readonly ConversationMessage[], page: readonly ConversationMessage[], shift: number): number | null {
  if (!held.length || !page.length) return null;
  const first = held[0].i, end = first + held.length;
  for (let s = shift; page[0].i + s < end; s++) {
    const both = page.filter((m) => m.i + s >= first && m.i + s < end);
    if (both.length && both.every((m) => same(m, held[m.i + s - first]))) return s;
  }
  return null;
}

const unsupported = (what: string): SeatResult<never> => ({ ok: false, error: { code: 'seat/unsupported', message: `席位会话接口不支持${what}` } });

/** `scope` 是这个会话的 Cordis 上下文：对话组件把按会话的状态挂在它上面，它拆掉时一起清 */
export function createSeatSessions<Scope>(options: {
  sessionId: string; datasource: ConversationDataSource; scope: Scope;
  /** 人在页面上选的发送方式。不给就由对话组件按「当前轮在不在跑」决定 */
  sendMode?: () => 'queue' | 'steer' | undefined;
  /** 停之前先问一句；回 false 就不停 */
  confirmStop?: () => Promise<boolean>;
}) {
  const { sessionId, datasource, scope } = options;
  const abort = new AbortController();
  const eventSource = new SeatEventSource();
  /** 手上的消息，连着的一段；编号从第一次读到的算起，见 align */
  let shown: readonly ConversationMessage[] = [];
  let shift = 0;
  /** 最早一条在节点那边现在是第几条：往前翻从它起，0 就是到头了 */
  const older = () => (shown.length ? Math.max(0, shown[0].i - shift) : 0);
  /** 会话现在到第几条（最近一次读到的）。发出去的话只会出现在它之后 */
  const end = () => (shown.length ? shown[0].i + shown.length : 0);
  /** 每次重读加一：在它之前发出、之后才回来的重读一律丢掉 */
  let generation = 0;
  /** 整窗换掉一次加一：换之前去要的更早一页，回来了也不接 */
  let epoch = 0;
  /** 读回来了、消息列表还没让接的更早一页 */
  let ready: readonly ConversationMessage[] | null = null;
  let disposed = false;
  /** 刚发出去的每句从第几条起算「出现了」；出现了就不在这里 */
  const since = new Map<string, number>();
  /** 第几条是刚发出去的哪一句：同一条不能认两次 */
  const sentAs = new Map<number, string>();
  /** 答复写的是哪一句；那句出现了，答复就收掉。照这句办了的（decision）不会出现，留到下一次发 */
  let receiptFor: string | null = null;

  const snapshot = store<SeatSnapshot>({
    sessionId, pendingSubmissions: [], running: false, subagent: null, removed: false,
    openState: 'loading', openError: null, hasMore: false, historyWasPartial: false, loadingOlder: false,
    historyLoadStatus: 'idle', promptError: null, blank: false, lastAgentError: null, promptAttempted: false, awaitingFirstTurn: false,
    receipt: null, readError: null,
  });
  const patch = (change: Partial<SeatSnapshot>) => snapshot.set({ ...snapshot.getSnapshot(), ...change });

  const read = async (before: number | undefined): Promise<ConversationPage> => datasource.readPage(before, abort.signal);
  const eventsOf = (messages: readonly ConversationMessage[]) => pageEvents(sessionId, messages, sentAs);
  /** 手上的都接不上了：之后读到的都算新的 */
  const restart = () => {
    epoch++;
    shown = []; shift = 0; ready = null;
    sentAs.clear();
    for (const id of since.keys()) since.set(id, 0);
  };
  /** 没权限了或席位没了：已经显示的内容一并清掉 */
  const withdraw = () => { restart(); since.clear(); eventSource.replace([], false); patch({ pendingSubmissions: [], receipt: null }); };

  /** 刚发出去的话出现了没有。节点可能在正文前加一行代输入标记，过长的还会截断，所以认「包含开头那一段」 */
  const settle = (messages: readonly ConversationMessage[]) => {
    for (const { requestId, text } of snapshot.getSnapshot().pendingSubmissions) {
      const from = since.get(requestId);
      const hit = from !== undefined && messages.find((e) => e.role === 'user' && e.i >= from && !sentAs.has(e.i) && e.text.includes(text.trim().slice(0, 200)));
      if (hit) { sentAs.set(hit.i, requestId); since.delete(requestId); }
    }
  };
  /** 出现了的撤掉。晚一帧：等真的那一条先画出来，中间不空一下 */
  const retire = () => {
    if (snapshot.getSnapshot().pendingSubmissions.every((m) => since.has(m.requestId))) return;
    nextFrame(() => {
      if (disposed) return;
      const { pendingSubmissions, receipt } = snapshot.getSnapshot();
      patch({ pendingSubmissions: pendingSubmissions.filter((m) => since.has(m.requestId)), receipt: receiptFor && !since.has(receiptFor) ? null : receipt });
    });
  };

  /** 重读最新一页。和手上的接得上就只把多出来的接在后面，翻出来的旧内容和看到哪一段都不动；接不上（中间隔了一整页以上、会话换了日志）才整窗重来。
   *  quiet：页面自己定时读的，上一次没发成的那句提示留着 */
  async function refresh(quiet = false): Promise<void> {
    if (disposed) return;
    const mine = ++generation;
    const page = await read(undefined);
    if (disposed || mine !== generation) return;
    if (page.problem) {
      if (page.problem.unavailable) withdraw();
      const error = { code: 'seat/read-failed', message: page.problem.text };
      // 已经有内容的照样开着：消息列表见到 error 会当成没打开，看到哪一段就丢了
      patch(shown.length ? { readError: error } : { openState: 'error', openError: error, readError: null, hasMore: false, loadingOlder: false, historyLoadStatus: 'idle' });
      return;
    }
    const found = align(shown, page.messages, shift);
    if (found === null) restart(); else shift = found;
    const messages = page.messages.map((m) => ({ ...m, i: m.i + shift }));
    settle(messages);
    if (found === null) {
      shown = messages;
      eventSource.replace(eventsOf(shown), older() > 0);
      patch({ loadingOlder: false, historyLoadStatus: 'idle', historyWasPartial: older() > 0 });
    } else {
      const fresh = messages.filter((m) => m.i >= end());
      shown = [...shown, ...fresh];
      if (fresh.length) eventSource.append(eventsOf(fresh));
    }
    retire();
    // 重读成功＝人已经能核对上一次到底发没发出去，那句提示收掉
    patch({ openState: 'open', openError: null, readError: null, ...(quiet ? {} : { promptError: null }), hasMore: older() > 0, blank: page.total === 0 });
  }

  /** defer：消息列表要自己挑时候接，读回来先放着，等它调 consumeOlder */
  async function loadOlder(defer = false, again = true): Promise<void> {
    if (!defer) consumeOlder();
    if (disposed || ready || older() <= 0 || snapshot.getSnapshot().loadingOlder) return;
    const mine = epoch;
    const from = shift;
    patch({ loadingOlder: true, historyLoadStatus: 'loading' });
    // 多要一条：和手上最早的那条对得上，才知道接的是同一段
    const page = await read(older() + 1);
    if (disposed || mine !== epoch) return;
    const found = page.problem ? null : align(shown, page.messages, from);
    if (found === null) {
      if (page.problem?.unavailable) {
        withdraw();
        patch({ openState: 'error', openError: { code: 'seat/read-failed', message: page.problem.text }, hasMore: false });
      }
      // 读到的页和手上的接不上（中间会话变了）也按失败算，等下一次重读
      patch({ loadingOlder: false, historyLoadStatus: 'error' });
      return;
    }
    // 等的时候重读过一次、编号又挪了：以重读的为准
    if (shift === from) shift = found;
    const before = page.messages.map((m) => ({ ...m, i: m.i + found })).filter((m) => m.i < shown[0].i);
    if (before.length) {
      ready = before;
      patch({ loadingOlder: false, historyLoadStatus: 'pendingConsumption' });
      if (!defer) consumeOlder();
      return;
    }
    patch({ loadingOlder: false, historyLoadStatus: 'idle', hasMore: older() > 0 });
    // 编号挪得多，这一页全是手上已有的：现在知道挪了多少，照新编号再要一次
    if (older() > 0 && again) await loadOlder(defer, false);
  }

  /** 把放着的那一页接到最前面。没有放着的回 false */
  function consumeOlder(): boolean {
    if (disposed || !ready) return false;
    const before = ready;
    ready = null;
    shown = [...before, ...shown];
    eventSource.prepend(eventsOf(before), older() > 0);
    patch({ historyLoadStatus: 'idle', hasMore: older() > 0 });
    return true;
  }

  /** `text` 是接口给的结果原话（发给了当前轮、排上了队、停了、本来就没在跑） */
  async function act(run: () => Promise<{ ok: true; data: string; decision?: boolean } | { ok: false; text: string; unavailable: boolean }>): Promise<SeatResult<{ accepted: true; text: string; decision?: boolean }>> {
    if (disposed) return { ok: false, error: { code: 'seat/closed', message: '会话已关闭' } };
    const result = await run();
    if (!result.ok) {
      if (result.unavailable && !disposed) withdraw();
      return { ok: false, error: { code: 'seat/action-failed', message: result.text } };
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
        patch({ promptError: refused.ok ? null : { error: refused.error }, promptAttempted: true });
        return refused;
      }
      const chosen = options.sendMode?.();
      const how = chosen ?? mode;
      // 页面不知道它在不在忙的（席位会话的抽屉），按人选的算
      const placement = !chosen && !snapshot.getSnapshot().running ? 'transcript' : how === 'steer' ? 'steering' : 'queued';
      const text = content.map((part) => part.text).join('');
      const from = end();
      const result = await act(() => datasource.send(text, how, abort.signal));
      if (disposed) return result;
      patch({ promptError: result.ok ? null : { error: result.error }, promptAttempted: true, receipt: null });
      if (!result.ok) return result;
      accepted?.();
      const waits = !result.value.decision;
      receiptFor = waits ? requestId : null;
      if (waits) since.set(requestId, from);
      patch({
        ...(waits ? { pendingSubmissions: [...snapshot.getSnapshot().pendingSubmissions, { requestId, placement, time: Date.now(), text, attachments: [] }] } : {}),
        // 排队的那一条自己写着「已加入队列」
        receipt: waits && placement === 'queued' ? null : result.value.text,
      });
      // 发的工夫里定时重读可能已经读到它了
      settle(shown);
      retire();
      await refresh();
      return result;
    },
    async cancel(): Promise<SeatResult<{ accepted: true; text: string }>> {
      if (options.confirmStop && !await options.confirmStop()) return { ok: true, value: { accepted: true, text: '没有停。' } };
      const result = await act(() => datasource.stop(abort.signal));
      if (result.ok) await refresh();
      return result;
    },
    loadOlder: (how?: { readonly deferConsumption?: boolean }) => loadOlder(how?.deferConsumption),
    consumeOlder,
    async loadThrough(seq: number): Promise<void> {
      while (!disposed && older() > 0 && shown[0].i * SEQ_SPAN >= seq) {
        const before = shown[0].i;
        await loadOlder();
        if (!shown.length || shown[0].i === before) return;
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
  const held = constant({ referenceCount: 1, retainedBy: { mainView: 1 } });
  const notHeld = constant({ referenceCount: 0, retainedBy: {} });

  /** 上游经服务找回来的上下文包过一层，不是 scope 这个对象；认的是同一次装载（fiber） */
  const fiberOf = (ctx: unknown) => (ctx as { fiber?: unknown } | null | undefined)?.fiber;
  const mine = (ctx: unknown) => !disposed && (ctx === scope || (fiberOf(scope) !== undefined && fiberOf(ctx) === fiberOf(scope)));

  const sessions = {
    list,
    retainInfo: (id: string) => (id === sessionId && !disposed ? held : notHeld),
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
    /** 当前轮在不在跑：决定输入框是发送还是停止、回车是直接说还是排队 */
    setRunning: (running: boolean): void => { if (!disposed && snapshot.getSnapshot().running !== running) patch({ running }); },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      abort.abort();
    },
  };
}
