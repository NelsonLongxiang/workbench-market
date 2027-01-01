/**
 * 会话里的事件 → DSH 对话组件认的会话事件。
 *
 * 节点给四种：两边说的话、它想的和调的工具、工具回了什么、它交出来的文件。第几轮、一轮从哪起到哪止，节点没有给；对话组件要靠它把两句话之间
 * 做的事收成一行、写用时，所以在这里照先后推出来（turnsOf）。别家的工具名换成对话组件认得的，被截短的参数补成读得懂的。
 *
 * 一件事在记录里的位置乘上 SEQ_SPAN 就是它占的那段序号，所以往前接更早的，不会和已有的撞号。
 * 事件形状照 `dsh-v0.2.2-rc.5` 的 `SessionEventMap`；上游包的类型不引进来（`api-session-controller` 会带进 DSH 运行时）。
 */
import type { SessionBlock, SessionEvent } from '../../seat-session.ts';
import { answered, saidIn, spoken, TYPED, unanswered, wordsIn } from '../../sessions-view.ts';
import { leftOf } from '../../whole-words.ts';

export interface SeatSessionEvent {
  readonly type: string;
  readonly seq: number;
  /** 节点没给时间就没有，那一条不写几点 */
  readonly time?: number;
  readonly data: Record<string, unknown>;
  readonly surfaceOp?: 'append';
}
export interface SeatEventEntry { readonly type: 'event'; readonly event: SeatSessionEvent }

export interface SeatEventWindow {
  readonly entries: readonly SeatEventEntry[];
  readonly hasMore: boolean;
  readonly revision: number;
  readonly change: { readonly kind: 'replace' | 'prepend' | 'append'; readonly entries: readonly SeatEventEntry[] };
}

/** 一件事占的序号，照先后：这一轮开始、这一步开始、它自己、它调的每个工具；最后几个是到这里完了的那几步、人问的还没答、这一轮完了 */
export const SEQ_SPAN = 1024;
/** 节点没给时间的回复，编号末尾带这个。消息列表会把没有时间的回复写成 1970 年，凭它把那几个字收掉（ChatParts.tsx 的 Untimed） */
export const UNTIMED = ':untimed';
/** 对它说的每一句后面跟一个这个：不画东西。没有它，消息列表见到最后一行是人说的，就当成是看的人自己刚说的，把正往上看的人拉到最下面 */
const QUIET = 'wm/quiet';
/** 人问的还没答完，这一轮就停了：末尾跟一个这个，写一句（ChatParts.tsx 的 Left）。ask：问的那句不在末尾，要写出是哪一句 */
export const LEFT = 'wm/left';
export interface LeftRow { readonly seq: number; readonly ask?: string }
interface OwnContext { readonly key: string; readonly id: string; readonly state?: LeftRow; readonly start?: { readonly location: unknown } }
/** 市场自己的一种事件在消息列表里占一行：登记进上游的事件表（`uiConversation.events`）才有，没登记的它跳过去。一行就是一行，不收进「做了几步」里 */
const ownRow = (type: string, kind: string) => ({
  kind, target: 'chat',
  match: (e: { type: string; seq: number }) => (e.type === type ? { id: String(e.seq), role: 'start' } : null),
  start: (_: unknown, { event }: { event: SeatSessionEvent }): LeftRow => ({ ...event.data, seq: event.seq }),
  update: (c: OwnContext) => c.state,
  buildViewNode: (c: OwnContext) => c.state && {
    key: c.key, kind, id: c.id, target: 'chat', anchorSeq: c.state.seq, location: c.start?.location ?? { kind: 'unresolved' }, visibility: 'visible', groupTree: 'turn', data: c.state,
  },
});
export const QUIET_ROW = ownRow(QUIET, 'wm-quiet'), LEFT_ROW = ownRow(LEFT, 'wm-left');
interface HandedContext { readonly state?: unknown; readonly matches: readonly { readonly event: { readonly data: Record<string, unknown> } }[] }
/** 官方的交付卡片从一轮的开头数起：很长的一轮，开头还没读到的，一张卡片都没有。没有开头的，拿手上有的几件数 */
export const fromHere = <Rule extends { update(c: HandedContext, match: HandedContext['matches'][number]): unknown; buildLocationData(c: HandedContext, ...more: unknown[]): unknown }>(rule: Rule): Rule => ({
  ...rule,
  buildLocationData: (c: HandedContext, ...more: unknown[]) => rule.buildLocationData(c.state ? c
    : { ...c, state: c.matches.reduce<unknown>((state, match) => rule.update({ ...c, state }, match), { turn: c.matches[0].event.data.turn, calls: new Map(), produced: [] }) }, ...more),
});
/** 一轮怎么完的：说完了，还是没说完就停了 */
export type End = 'completed' | 'aborted';
export const endOf = (last: SessionEvent): End => (answered(last) ? 'completed' : 'aborted');

/** 手上最早那一件所在的一轮是这一号，更早的往下数：往前接多少页，画出来的号都不变 */
const FIRST_TURN = 1_000_000_000;
/** 没有动静这么久，人才说的下一句，是前面那轮停了以后的事 */
const LATER = 60_000;
const isInput = (e: SessionEvent) => e.type === 'user/message';
/** 更早的读不到了（那台把记录裁短过，备份又找不到），节点在断开的地方放这么一句。自己占一行，不跟着哪一轮折进去，话写在外面，不用点开就看得到 */
const LOST = '更早的内容在备份里';
const isLost = (e: SessionEvent) => isInput(e) && !saidIn(e) && inputText(e).startsWith(LOST);
/** 折成一行的几条提示，外面写什么：读不到更早的那一句；他在窗口里打过哪几条命令；别的写有几条，只有一条的不写 */
function noteLabel(notes: readonly SessionEvent[]): string {
  const lost = notes.map((e) => inputText(e)).find((text) => text.startsWith(LOST)), typed = [...new Set(notes.flatMap((e) => (e.from === TYPED ? [inputText(e).split('\n')[0]] : [])))].join('、');
  return lost ? lost.split(/[。：:\n]/)[0] : typed ? `在窗口里打的 ${typed.slice(0, 120)}` : notes.length > 1 ? `${notes.length} 条` : '';
}
/** 到现在只有系统塞的提示：没人说话，它也没动 */
const onlyNotes = (events: readonly SessionEvent[]) => events.every((e) => isInput(e) && !saidIn(e));

/**
 * 从哪一件起是新的一轮：它把话说完了、或者停了，之后来的第一句（人说的、系统塞的提示都算）；正在做事的时候插进来的，还在这一轮里。
 * 拿 60 份真日志里的 4701 次换轮对过，推对 96%。多出来的界线几乎都是它答完以后系统又塞了一条提示、它接着干，那句答话照样摆在外面。
 *
 * 更早的还没读到（more）时，手上头几件先不画，从它又想了一次的地方画起：那几句是开头还是插话、那几个结果是谁的，要接上更早的才知道。
 * 系统塞了提示、没人接着说、它也没动的，不是一轮（idle），连着的并在一起。停在末尾的先不给（rest）：后面来了什么，才知道它是不是一轮的开头；
 * 整个会话只有提示的照给，不留一个空窗口。
 */
function turnsOf(held: readonly SessionEvent[], more: boolean, ends: ReadonlyMap<number, End>) {
  const turns: { events: SessionEvent[]; begun: boolean; idle?: boolean }[] = [];
  const from = more ? Math.max(0, held.findIndex((e, i) => i > 0 && e.type === 'assistant/message' && held[i - 1].type !== 'assistant/message')) : 0;
  held.slice(from).forEach((e, i) => {
    const last = held[from + i - 1], now = turns.at(-1)?.events;
    const begins = !i || !now || isLost(last) || (isInput(e) && (answered(last) || ends.has(last.seq)
      || ((e.time ?? NaN) - (last.time ?? NaN) > LATER && (!!saidIn(e) || onlyNotes(now)))));
    if (begins) turns.push({ events: [e], begun: i > 0 || !more });
    else now.push(e);
  });
  const idle = turns.map((t) => onlyNotes(t.events)), shown = idle.lastIndexOf(false) + 1 || idle.length;
  /** 从第几轮起到哪一轮为止都只有提示 */
  const until = (n: number) => { const next = idle.indexOf(false, n); return next < 0 ? shown : next; };
  return { rest: shown < idle.length, turns: turns.slice(0, shown).flatMap((t, n) => (!idle[n] ? [t] : idle[n - 1] ? [] : [{ ...t, idle: true, events: turns.slice(n, until(n)).flatMap((x) => x.events) }])) };
}

/**
 * 从哪一件画起，末尾才留得下 least 件。从一轮的开头画起；那一轮自己就太长、留下来要超过 most 件的，从它中间又想了一次的地方起。
 * fits：从这一件画起行不行。没有这么多件、前面本来就没有能画的、哪里都不行的，从头画（-Infinity）。
 */
export function drawFrom(held: readonly SessionEvent[], { more, ends }: Pick<Known, 'more' | 'ends'>, least: number, most: number, fits: (e: SessionEvent) => boolean = () => true): number {
  const near = held.length - least;
  if (near <= 0) return -Infinity;
  const { turns } = turnsOf(held, more, ends), first = turns[0]?.events[0].seq ?? Infinity;
  const begins = turns.filter((t) => !t.idle && t.events[0].seq <= held[near].seq).reverse().find((t) => t.events[0].seq === first || fits(t.events[0]))?.events[0].seq;
  const whole = begins === undefined || begins === first ? -Infinity : begins;
  if (begins !== undefined && begins >= held[Math.max(0, held.length - most)].seq) return whole;
  for (let i = near; i > 0 && held[i].seq > first; i--) if (held[i].type === 'assistant/message' && held[i - 1].type !== 'assistant/message' && fits(held[i])) return held[i].seq;
  return whole;
}

/**
 * 刚打开从哪一件画起：最近一次有人对它说的那一轮、和它后来自己接着转的，都画；不够 rounds 轮、least 件的，往前再带几轮，一屏才摆得满。
 * 更早的手上有，往上翻再画出来：一打开就把读到的都画上，看不到的几十块也要排版，页面要停一下。没有那样一轮的、本来就不多的，从头画（-Infinity）。
 */
export function openFrom(held: readonly SessionEvent[], { more, ends }: Pick<Known, 'more' | 'ends'>, least: number, rounds: number): number {
  const { turns } = turnsOf(held, more, ends), near = held[Math.max(0, held.length - least)]?.seq ?? -Infinity;
  const said = turns.map((t) => t.begun && t.events.some((e) => isInput(e) && !!saidIn(e))).lastIndexOf(true);
  return turns.slice(1, Math.max(0, Math.min(said, turns.length - rounds) + 1)).reverse().find((t) => !t.idle && t.events[0].seq <= near)?.events[0].seq ?? -Infinity;
}

/** 从 since 画起，看不看得懂：最近一次有人对它说的那句、连同那一轮的开头，都画着。更早的还没读到（more）时，头一轮的开头算没有 */
export const opened = (held: readonly SessionEvent[], more = true, since = -Infinity): boolean =>
  turnsOf(held, more, new Map()).turns.some((t) => t.begun && t.events[0].seq >= since && t.events.some((e) => isInput(e) && !!saidIn(e)));

/** 别家的工具换成对话组件认得的名字（它按名字挑标题、图标和卡片），参数名跟着换。不在这里的照原名画 */
const TOOLS: Readonly<Record<string, readonly [name: string, params?: Readonly<Record<string, string>>]>> = {
  // Claude Code
  Bash: ['bash'], Read: ['read'], Write: ['write'], Edit: ['edit'], NotebookEdit: ['edit'], Grep: ['grep'], Glob: ['glob'],
  WebSearch: ['web_search'], WebFetch: ['web_fetch'], TodoWrite: ['todo_write'], AskUserQuestion: ['ask_user_question'], Agent: ['subagent'], Task: ['subagent'],
  // Antigravity
  run_command: ['bash', { CommandLine: 'command', toolSummary: 'description' }], read_file: ['read', { Path: 'file_path' }],
  write_file: ['write', { Path: 'file_path', Content: 'content' }], edit_file: ['edit', { Path: 'file_path', Target: 'old_string', Replacement: 'new_string' }],
  search_web: ['web_search'], ask_question: ['ask_user_question'],
};

/** 只给了开头的参数补成一段完整的 JSON：断在一段字里就在那里收口，断在别处就退到上一样写完的。补不成的照原样 */
export function wholeJson(cut: string): string {
  const open: string[] = [];
  /** 到这里为止是写完的 */
  let safe = 0, closers = '', key = false, quoted = false;
  const mark = (at: number) => { safe = at; closers = open.join(''); };
  for (let i = 0; i < cut.length; i++) {
    const c = cut[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') { quoted = false; if (!key) mark(i + 1); }
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') { open.unshift(c === '{' ? '}' : ']'); key = c === '{'; mark(i + 1); }
    else if (c === '}' || c === ']') { open.shift(); key = false; mark(i + 1); }
    else if (c === ':') key = false;
    else if (c === ',') { mark(i); key = open[0] === '}'; }
  }
  // 断在一个转义（\n、\u4e2d）中间的，那半个不要
  const ways = quoted && !key ? [0, 1, 2, 3, 4, 5].map((n) => cut.slice(0, cut.length - n) + '…"' + open.join('')) : [cut.slice(0, safe) + closers];
  for (const whole of ways) try { JSON.parse(whole); return whole; } catch { /* 换下一种 */ }
  return cut + '…';
}

function toolCall({ id = '', name = '', arguments: args = '', cut }: SessionBlock) {
  const [known, params] = Object.hasOwn(TOOLS, name) ? TOOLS[name] : [name];
  let text = cut ? wholeJson(args) : args;
  if (params) try { text = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).map(([k, v]) => [params[k] ?? k, v]))); } catch { /* 不是 JSON 的照原样 */ }
  return { id, name: known, arguments: text };
}
/** 图、文件这些节点只说有一个，写成字 */
const THINGS: Readonly<Record<string, string>> = { image: '图', file: '文件' };
const thing = (type: string) => `（${THINGS[type] ?? type}）`;
/** 没给全的末尾写「…」。会接着读全的（whole），两边说的话不写：底下另有一行写着还差多少（ChatParts.tsx 的 RestLine） */
const short = (b: SessionBlock, whole = false) => (b.text ?? '') + (b.cut && !(whole && b.type === 'text') ? '…' : '');
/** apart：另外画的那一种（图），不写成字 */
const inputText = (e: SessionEvent, whole = false, apart?: string) => [wordsIn(e), ...e.content.flatMap((b) => (b.type === 'text' || b.type === apart ? [] : [thing(b.type)]))].filter(Boolean).join('\n') + (!whole && e.content.some((b) => b.cut) ? '…' : '');
/** 人说的一句：照谁说的画。没人在说话的（系统塞的提示）是 null */
const inputSaid = (e: SessionEvent, whole: boolean) => spoken(inputText(e, whole, 'image'), e.from, e.speaker);
/** 会接着读全的，这一条里没给全的几段：画出来的字，和各差几个字 */
export const cutTexts = (e: SessionEvent): (readonly [text: string, left: number | undefined])[] => (e.type === 'assistant/message'
  ? e.content.flatMap((b) => (b.type === 'text' && b.cut ? [[b.text ?? '', leftOf({ ...e, content: [b] })] as const] : [])) : [[inputSaid(e, true)?.text ?? '', leftOf(e)]]);

const answerBlock = (b: SessionBlock, whole: boolean) => (b.type === 'text' || b.type === 'reasoning' ? { type: b.type, text: short(b, whole) }
  : b.type === 'tool-call' ? { type: b.type, ...toolCall(b) } : { type: 'text', text: thing(b.type) });
/** 只有开头的结果分成两段写：命令成没成，卡片是看最后一行的退出码定的，没有那一行会当成成了；分成两段它就不下这个结论 */
const resultBlocks = (b: SessionBlock) => (b.type === 'text' ? [b.text ?? '', ...(b.cut ? ['（太长，这里只有开头）'] : [])] : [thing(b.type)]).map((text) => ({ type: 'text', text }));

export interface SentImagePreview {
  readonly url: string;
  readonly name?: string;
  readonly mediaType?: string;
}

export interface Known {
  /** 还有更早的没读到 */
  readonly more: boolean;
  /** 停在哪一件的那一轮已经完了。后面又接着干的不算数 */
  readonly ends: ReadonlyMap<number, End>;
  /** 第几件是这个页面刚发出去的哪一句：消息列表凭它把「还没到」的那一条换成这一条 */
  readonly sentAs: ReadonlyMap<number, string>;
  /** 这个页面刚发出去的图片在浏览器内存里的预览（不落盘、不入库） */
  readonly sentImages?: ReadonlyMap<number, readonly SentImagePreview[]>;
  /** 从这一件画起，更早的手上有、先不画（drawFrom 挑的）；不给就都画 */
  readonly since?: number;
}

/** 它每答一次是一步，步号是那一条的号加上这个：0 和 1 留给开头还没轮到它的那几句 */
const STEP = 2;
/** 消息列表上的一行是第几条。一行的键是「种类有几个字：种类、是哪一件」：它答的记着第几轮第几步，人说的记着哪个会话第几条；工具那几行记的是它那一步的编号，说不出 */
export function seqOfRow(key: string, sessionId: string): number | undefined {
  const n = parseInt(key, 10), from = key.indexOf(':') + 1, id = key.slice(from + n);
  const seq = key.slice(from, from + n) === 'assistant-step' ? parseInt(id.split(':')[1], 10) - STEP : id.startsWith(`${sessionId}:`) ? parseInt(id.slice(sessionId.length + 1), 10) : NaN;
  return Number.isSafeInteger(seq) ? seq : undefined;
}

/** 把手上的事件画成对话组件要的。没有变的那几件，每次给的是同一个对象：谁多出来了，比一比就知道。whole：没给全的话会接着读全 */
export function eventDrawer(sessionId: string, whole = false): (held: readonly SessionEvent[], known: Known) => readonly SeatEventEntry[] {
  /** 这件事的几样，和后面跟着的「这一步、这一轮完了」，分开记：完没完晚一点才知道，那时已经画着的不用重画 */
  const drawn = new WeakMap<SessionEvent, { how: string; entries: SeatEventEntry[] }>(), closed = new WeakMap<SessionEvent, { how: string; entries: SeatEventEntry[] }>();
  const kept = (at: typeof drawn, e: SessionEvent, given: object, make: () => SeatEventEntry[]) => {
    const how = JSON.stringify(given), was = at.get(e);
    if (was?.how === how) return was.entries;
    const entries = make();
    at.set(e, { how, entries });
    return entries;
  };
  const entry = (e: SessionEvent, k: number, type: string, data: Record<string, unknown>, more: Partial<SeatSessionEvent> = {}): SeatEventEntry =>
    ({ type: 'event', event: { type, seq: e.seq * SEQ_SPAN + k, time: e.time, data, ...more } });
  /** 停在它那里的，人问的还没答。写过的就留着：后面又说了话，已经画着的不用重画，那一行自己不写字 */
  const left = new WeakMap<SessionEvent, { ask?: string }>();
  const append = { surfaceOp: 'append' as const }, idOf = (e: SessionEvent) => `${sessionId}:${e.seq}${e.time === undefined ? UNTIMED : ''}`;
  let anchor: number | undefined;

  /** opens：这一轮的开头，还没轮到它；start：这一轮从它画起，写的是这一轮几时开始的；steps：这一步从它起；calls：它调的工具里头一回见到的；drop：不知道是谁的结果 */
  type How = { turn: number; step: number; opens: boolean; start?: number; steps: boolean; calls: readonly number[]; drop: boolean; imgKey?: string };
  function draw(e: SessionEvent, { turn, step, opens, start, steps, calls, drop }: How, rpcId?: string, previews?: readonly SentImagePreview[]): SeatEventEntry[] {
    const out: SeatEventEntry[] = [];
    const put = (...what: [k: number, type: string, data: Record<string, unknown>, more?: Partial<SeatSessionEvent>]) => { out.push(entry(e, ...what)); };
    const id = idOf(e);
    if (start !== undefined) put(0, 'turn/start', { turn }, { time: start });
    // 一步不先说开始，往后接的时候消息列表认不出它在哪一步，那句答话就不画；几时开始的不知道，不给
    if (steps) put(1, 'step/start', { turn, step }, { time: undefined });
    if (e.type === 'assistant/message') {
      const content = e.content.map((b) => answerBlock(b, whole)).filter((_, i) => e.content[i].type !== 'tool-call' || calls.includes(i));
      // 上游按来源分段，要有后两样；市场不知道是哪个模型
      if (content.length) put(2, 'assistant/message', { turn, step, message: { id, role: 'assistant', content, source: { kind: 'model', provider: '', model: '' } }, stream: [] }, append);
      calls.forEach((i, n) => { const { id: callId, ...call } = toolCall(e.content[i]); put(3 + n, 'tool/call', { callId, ...call, turn, step }); });
    } else if (e.type === 'tool/result') {
      if (!drop) put(2, 'tool/result', { turn, message: { id, role: 'tool', source: { kind: 'tool', callId: e.call }, content: e.content.flatMap(resultBlocks), ...(e.failed ? { isError: true } : {}) } }, append);
    } else if (e.type === 'deliverables/presented') {
      // 是哪次调用，节点没说；上游只看有没有写
      put(2, e.type, { turn, callId: id, files: e.files });
    } else {
      const imageBlocks = e.content.filter((b) => b.type === 'image');
      if (imageBlocks.length > 0) {
        const text = inputText(e, false, 'image'), said = inputSaid(e, whole);
        const source = said ? { kind: 'user', who: said.who, origin: said.origin, rpcId } : { kind: noteLabel([e]) };
        const textOut = said?.text ?? text;
        const images = imageBlocks.map((_, idx) => {
          const prev = previews?.[idx];
          return {
            type: 'image',
            attachment: {
              attachmentId: `${sessionId}:${e.seq}:${idx}`,
              mediaType: prev?.mediaType ?? 'image/png',
              ...(prev ? { previewUrl: prev.url, ...(prev.name ? { name: prev.name } : {}) } : {}),
            },
          };
        });
        put(2, 'user/message', { id, role: 'user', content: [...(textOut ? [{ type: 'text', text: textOut }] : []), ...images], source, turn, ...(opens ? { step } : {}) }, append);
        if (said) put(3, QUIET, { turn });
      } else {
        const text = inputText(e), said = inputSaid(e, whole);
        // 没人在说话的（系统塞的提示）不写来历：消息列表折成一行，点开看原文
        const source = said ? { kind: 'user', who: said.who, origin: said.origin, rpcId } : { kind: noteLabel([e]) };
        put(2, 'user/message', { id, role: 'user', content: [{ type: 'text', text: said?.text ?? text }], source, turn, ...(opens ? { step } : {}) }, append);
        if (said) put(3, QUIET, { turn });
      }
    }
    return out;
  }

  return (held, { more, ends, sentAs, sentImages, since = -Infinity }) => {
    const { turns, rest } = turnsOf(held, more, ends);
    anchor ??= turns[0]?.events[0].seq;
    const zero = turns.findIndex((t) => t.events.at(-1)!.seq >= anchor!);
    const called = new Set<string>(), replied = new Set<string>();
    return turns.flatMap(({ events, begun, idle }, n) => {
      /** 这一轮从第几件画起：前面收起来的不画、画过的也不记了，轮和步照整份的数 */
      const from = events.findIndex((e) => e.seq >= since);
      for (const e of from < 0 ? events : events.slice(0, from)) { drawn.delete(e); closed.delete(e); }
      if (from < 0) return [];
      if (idle) return kept(drawn, events[0], { notes: events.length }, () => [entry(events[0], 2, 'user/message',
        { id: idOf(events[0]), role: 'user', content: [{ type: 'text', text: events.map((x) => inputText(x)).join('\n\n') }], source: { kind: noteLabel(events) } }, append)]);
      const last = events.at(-1)!, opening = events.findIndex((e) => !isInput(e)), turn = FIRST_TURN + n - zero;
      const kind = ends.get(last.seq) ?? (rest || n < turns.length - 1 ? endOf(last) : undefined);
      const time = events.reduce<number | undefined>((t, e) => e.time ?? t, undefined);
      // 和清单上一样看：人问的那句答了没有。中间只隔着系统提示的，不用再写是哪一句
      const asked = kind === 'aborted' && n === turns.length - 1 && unanswered(held);
      if (asked) left.set(last, onlyNotes(held.slice(held.indexOf(asked) + 1)) ? {} : { ask: saidIn(asked)!.text });
      /** 开头那几句是第 1 步，之后它每答一次是一步 */
      let step = 1;
      /** 还没完的步，和它等着的工具。工具都回了、后面又有新的一步，才算完：Claude Code 同时调几个工具，是一个工具记一行，
       *  见到新的一步就收口，还在跑的那几个会画成「已中断」 */
      const open = new Map<number, Set<string>>();
      return events.flatMap((e, i) => {
        if (i < from) return [];
        if (e.type === 'assistant/message') step = e.seq + STEP;
        const calls = e.type !== 'assistant/message' ? [] : e.content.flatMap((b, k) => (b.type === 'tool-call' && b.id && !called.has(b.id) ? [called.add(b.id) && k] : []));
        // 一个调用只留头一个结果；不知道是谁的不画（它的调用在更早的一页里）
        const drop = e.type === 'tool/result' && (!called.has(e.call!) || replied.has(e.call!));
        if (e.call) { replied.add(e.call); for (const left of open.values()) left.delete(e.call); }
        const previews = sentImages?.get(e.seq);
        const imgKey = previews?.map((p) => p.url).join('\0');
        const how: How = { turn, step, opens: opening < 0 || i < opening, start: begun && i === from ? events[0].time : undefined, steps: i === from || e.type === 'assistant/message', calls, drop, ...(imgKey ? { imgKey } : {}) };
        if (how.steps) open.set(step, new Set(calls.map((k) => e.content[k].id!)));
        const entries = kept(drawn, e, how, () => draw(e, how, sentAs.get(e.seq), previews));
        if (e === last && !kind) return entries;
        // 一轮完了，里头还没收口的步跟着完，不用再各写一条
        const over = e === last ? [step] : [...open.keys()].filter((s) => !open.get(s)!.size && (s !== step || events[i + 1].type === 'assistant/message'));
        for (const s of over) open.delete(s);
        const ask = e === last ? left.get(e) : undefined;
        return [...entries, ...kept(closed, e, { turn, over, ...(e === last ? { kind, time, ask } : {}) }, () => [
          ...over.map((s, k) => entry(e, SEQ_SPAN - 2 - over.length + k, 'step/end', { turn, step: s })),
          ...(ask ? [entry(e, SEQ_SPAN - 2, LEFT, { turn, ...ask })] : []),
          // 停了的，上游还要一层是谁停的；节点没说
          ...(e === last ? [entry(e, SEQ_SPAN - 1, 'turn/end', { turn, reason: kind === 'aborted' ? { kind, reason: { kind: 'unknown' } } : { kind } }, { time })] : []),
        ])];
      });
    });
  };
}

/** 对话组件读事件的地方（上游的 `SessionEventSource`） */
export class SeatEventSource {
  private readonly listeners = new Set<() => void>();
  private snapshot: SeatEventWindow = { entries: [], hasMore: false, revision: 0, change: { kind: 'replace', entries: [] } };

  getSnapshot = (): SeatEventWindow => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** 换成这一份。已经画着的还原样连在里面，就只把前面、后面多出来的接上，翻到哪、展开了哪几行都不动；不然整窗换掉 */
  show(entries: readonly SeatEventEntry[], hasMore: boolean): void {
    const now = this.snapshot.entries, at = now.length ? entries.indexOf(now[0]) : entries.length ? -1 : 0;
    if (at < 0 || !now.every((e, i) => entries[at + i] === e)) { this.publish(entries, hasMore, { kind: 'replace', entries }); return; }
    if (at > 0 || hasMore !== this.snapshot.hasMore) this.publish(entries.slice(0, at + now.length), hasMore, { kind: 'prepend', entries: entries.slice(0, at) });
    if (entries.length > at + now.length) this.publish(entries, hasMore, { kind: 'append', entries: entries.slice(at + now.length) });
  }

  private publish(entries: readonly SeatEventEntry[], hasMore: boolean, change: SeatEventWindow['change']): void {
    this.snapshot = { entries, hasMore, revision: this.snapshot.revision + 1, change };
    for (const listener of [...this.listeners]) listener();
  }
}
