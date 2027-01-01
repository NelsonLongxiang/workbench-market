/**
 * 聊天室：他从一间房里说的一句，在那个会话的记录里走到哪了。
 *
 * 会话自己不知道有房间，记录里什么都有：别的项目的、他在会话页说的、定时提醒的。从上次看到的地方往后看，只认得出三样：
 * - 他从这间房说的一句，到了它眼前。照编号认；那台没写编号的，照字认，只认说的时候以后的。
 * - 网络送来的、这间房的一件：交给它做的，或者它交出去的那件有了回执。
 * - 这样起头的一轮收了尾，收尾说的是什么。
 * 不是从这间房起头的一轮，收尾不往外给：它在别处聊的，进不了房间的记录。启动自检核的就是这一条。
 *
 * 一轮几时算完：它说了一句、后面没再调工具，又有别的话进来了，或者那台说它停下了。还在干活的，那一句下次再看一遍：后面可能接着调工具。
 * 他那一句插进它手上的一轮里的，这一轮的收尾也是回他的；一轮常要几十分钟，它接着说的头一句先摆出来，不叫他干等。
 *
 * 纯函数：不碰库、不连网。看到哪、手上的一轮是谁起的头，都在 Reader 里，下一次接着看。
 */
import { INTERRUPTED, wordsOf, type Words } from './session-words.ts';

/** 记录里的一条，session-page.ts 重写过的样子。said：他说的时候用的编号；steps：说完这句又调了几个工具 */
export interface Heard {
  readonly type: string; readonly seq: number; readonly time?: number; readonly from?: string; readonly said?: string; readonly steps?: number;
  readonly speaker?: { readonly kind: string; readonly via?: string }; readonly content: readonly { readonly type: string; readonly text?: string; readonly cut?: boolean }[];
}
/** 他停过它手上的一轮：按下去的时候记录走到第几件，几时真停了。since：那台答得慢，seq 是停了以后才答的；只知道停的那一刻在这两件之间 */
export interface Halt { readonly seq: number; readonly at: number; readonly since?: number }
/** 这一次读到的，从旧到新。now：那台说它此刻怎样；anew：记录是重新开始的；at：几时读的，照市场的钟 */
export interface Look { readonly events: readonly Heard[]; readonly now?: { readonly state: string; readonly why?: string }; readonly anew?: boolean; readonly at: number; readonly halts?: readonly Halt[] }

/** 他从这间房说给它、还没收尾的一句。names：在那台用过的编号（自动送进去的换过一个）；base：说的时候记录到哪了；got：已经到它眼前了 */
export interface Mine { readonly id: string; readonly names: readonly string[]; readonly text: string; readonly base: number; readonly got?: boolean }
/** 网络送来的一件。back：那件是它交出去的，这是回执 */
export interface Net { readonly task: string; readonly back?: true }
/** 手上的一轮。mine：他的哪几句等着它收尾；net：这间房的哪几件起的头；两样都没有的是别处起的头。asked：插进来以后还没听见它接着说的那几句；from：最近进来的一句话是第几件（随着来的不算） */
export interface Round { readonly mine: readonly string[]; readonly net: readonly Net[]; readonly asked?: readonly string[]; readonly from?: number }
/** 看到第几件、手上的一轮（空着的是 null）。still：几时起看着它停着、一句收尾也没有 */
export interface Reader { readonly seq: number; readonly round: Round | null; readonly still?: number }

/** 它说的一句：回他的哪几句、哪几件起的头 */
export interface Told extends Words { readonly seq: number; readonly at: number; readonly mine: readonly string[]; readonly net: readonly Net[] }
export interface Seen {
  readonly reader: Reader;
  readonly got: readonly { readonly id: string; readonly seq: number; readonly at: number }[];
  /** 收了尾的几轮 */
  readonly ends: readonly Told[];
  /** 半路插进去的，它接着说的头一句 */
  readonly firsts: readonly Told[];
  /** 完了却一句话也没留下的：stopped 有人停了它；anew 那个会话的记录重新开始了；quiet 停下好一会儿了 */
  readonly over: readonly { readonly mine: readonly string[]; readonly why: 'stopped' | 'anew' | 'quiet'; readonly at: number }[];
  /** 停在半路的一轮，为什么：额度用完、出错、窗口关了。接着做了就没有 */
  readonly stuck?: { readonly mine: readonly string[]; readonly why: string };
  /** 他在房间外面对它说话的时刻，新的在后 */
  readonly outside: readonly { readonly at: number; readonly text: string }[];
  /** 网络送来的、不认得的编号：账上也许还没读到，读了照原来的 Reader 再看一遍 */
  readonly strangers: readonly string[];
}

/** 停着这么久还没有一句收尾，才算它没留下话：刚送到、还没动起来的那一下，看着也是空着的 */
const REST_MS = 20_000;
const ELSEWHERE: Round = { mine: [], net: [] };
const ours = (r: Round): boolean => r.mine.length + r.net.length > 0;

/** 随着一轮来的，不另起一轮：宿主塞进去的报时、压缩后的摘要、同一个调用重复了、换了模型；他在窗口里打给程序的命令（command）和程序回的几行（host） */
const ALONG: ReadonlySet<string> = new Set(['runtime-context', 'compact-checkpoint', 'agent-instructions', 'context', 'command', 'host']);
const NOTE = /^(<system-reminder>|<(local-)?command-|Time sampled while preparing turn \d|This is an automatically generated checkpoint |You are repeating the exact same tool call |Repeated tool call detected:|\[model changed: )/;
const DIRECT = /^\[A2A direct\](?: \(task ([^\s)]{1,80})\))?[^\n]* sent:\n\n/, AGAIN = /^\[A2A redelivery\] task (\S{1,80}) /, RECEIPT = /^\[A2A receipt\] task (\S{1,80})/;

/** 网络送来的：这一件的编号，是回执的写明回的哪一件。只认宿主写的来历：别人的话里也许抄着同样的字 */
function carried({ from }: Heard, text: string): { id?: string; back?: string } | undefined {
  if (from !== undefined && from !== 'a2a-relay') return undefined;
  const head = DIRECT.exec(text), id = head?.[1] ?? AGAIN.exec(text)?.[1], back = RECEIPT.exec(text.slice(head?.[0].length ?? 0))?.[1];
  return head || id || back ? { ...(id ? { id } : {}), ...(back ? { back } : {}) } : undefined;
}

/** 人自己说的：在会话页说的，在它的窗口里打的。看着像程序写的不算：算错了，等他定的事会自己不见 */
const personal = ({ speaker, from }: Heard, text: string): boolean =>
  (speaker ? speaker.kind !== 'agent' && speaker.via === undefined : (from === undefined || from === 'user') && !/^(?:[<[【⚙]|Another Claude session|background job \S+ \(|总调度安排)/.test(text) && !NOTE.test(text));

/** 那台没写编号的一条，是他的哪几句。几句并成一条的，各占其中完整的几行；末尾许添一个括号，写明从网页来的；太长只给了开头的，开头一样才算 */
const ADDED = /^\s*（[^（）]{1,40}）$/;
function written({ text, cut }: Words, mine: readonly Mine[]): string[] {
  const body = text.replace(/^\[来源：[^\]]{1,300}\]\s*/, '');
  if (cut) return mine.filter((m) => m.text.trim().startsWith(body)).slice(0, 1).map((m) => m.id);
  const lines = body.split('\n');
  return mine.flatMap((m) => {
    const want = m.text.trim().split('\n'), last = want.length - 1;
    const at = lines.findIndex((_, n) => want.every((w, k) => lines[n + k] === w || (k === last && lines[n + k]?.startsWith(w) && ADDED.test(lines[n + k].slice(w.length)))));
    if (at < 0) return [];
    lines.splice(at, want.length);
    return [m.id];
  });
}

/** 接着往后看。mine：他从这间房说给它、还没收尾的，先说的在前；tasks：这间房在网络上的几件 */
export function look(was: Reader, { events, now, anew, at, halts = [] }: Look, mine: readonly Mine[], tasks: ReadonlySet<string>): Seen {
  let seq = anew ? -1 : was.seq, round = anew ? ELSEWHERE : was.round, end: Heard | undefined, moved = false;
  const got: { id: string; seq: number; at: number }[] = [], ends: Told[] = [], firsts: Told[] = [], over: { mine: readonly string[]; why: 'stopped' | 'anew' | 'quiet'; at: number }[] = [];
  const outside: { at: number; text: string }[] = [], strangers: string[] = [];
  let left = mine.filter((m) => !m.got);
  const named = new Map(left.flatMap((m) => m.names.map((name) => [name, m.id] as const)));
  // 那台的钟许快一点：读到的时候已经发生了，晚不过读的这一刻
  const when = (e: Heard): number => Math.min(e.time ?? at, at);
  const told = (e: Heard, r: Round): Told => ({ seq: e.seq, at: when(e), ...wordsOf(e), mine: r.mine, net: r.net });
  const heard = (e: Heard): void => {
    if (!round?.asked) return;
    firsts.push(told(e, { mine: round.asked, net: [] }));
    const { asked: _, ...rest } = round;
    round = rest;
  };
  const close = (): void => {
    if (end && round && ours(round)) ends.push(told(end, round));
    end = undefined; round = null;
  };
  /** 他停的那一刻开着的是这一轮：停之前那半句照常摆，不当收尾。next：后面接着来的一件，没有的是到此为止。说不准停在哪一句后面的（since 和 seq 之间又进来了话：许是插进去的，许是停了以后才轮到的），都不写停 */
  const halted = (next?: Heard): void => {
    const from = round?.from ?? -1, halt = round && ours(round) ? halts.find((h) => from <= (h.since ?? h.seq) && !(next && next.seq <= h.seq)) : undefined;
    if (!halt || !round) return;
    if (end) firsts.push(told(end, round));
    if (round.mine.length) over.push({ mine: round.mine, why: 'stopped', at: halt.at });
    end = undefined; round = null;
  };
  if (anew && mine.some((m) => m.got)) over.push({ mine: mine.filter((m) => m.got).map((m) => m.id), why: 'anew', at });
  for (const e of events) {
    if (e.seq <= seq) continue;
    seq = e.seq; moved = true;
    const words = wordsOf(e), { text } = words;
    if (e.type === 'assistant/message') {
      if (!text) continue;
      round ??= ELSEWHERE;
      // 后面又说了一句：前面那句不是收尾
      if (end) heard(end);
      end = undefined;
      if (e.steps) heard(e); else end = e;
      continue;
    }
    if (e.type !== 'user/message') continue;
    halted(e);
    if (text.startsWith(INTERRUPTED)) {
      if (round?.mine.length) over.push({ mine: round.mine, why: 'stopped', at: when(e) });
      end = undefined; round = null;
      continue;
    }
    if (end) close();
    const id = e.said === undefined ? undefined : named.get(e.said);
    const his = id ? [id] : e.said === undefined && !anew && (e.speaker ? personal(e, text) : e.from === undefined || e.from === 'user' || e.from === 'a2a-owner-proxy') ? written(words, left.filter((m) => m.base < e.seq)) : [];
    if (his.length) {
      got.push(...his.map((one) => ({ id: one, seq: e.seq, at: when(e) })));
      left = left.filter((m) => !his.includes(m.id));
      round = round ? { ...round, mine: [...round.mine, ...his], asked: [...(round.asked ?? []), ...his], from: e.seq } : { mine: his, net: [], from: e.seq };
      continue;
    }
    const net = carried(e, text), task = net && [net.back, net.id].find((x) => x !== undefined && tasks.has(x));
    if (task !== undefined && (!round || ours(round))) {
      const one: Net = { task, ...(net!.back === task ? { back: true } : {}) };
      round = round ? { ...round, net: [...round.net, one], from: e.seq } : { mine: [], net: [one], from: e.seq };
      continue;
    }
    if (net && task === undefined) strangers.push(...[net.back ?? net.id].filter((x): x is string => x !== undefined));
    if (ALONG.has(e.from ?? '') || NOTE.test(text)) continue;
    if (personal(e, text)) outside.push({ at: when(e), text });
    // 别处的事起的头、插进来的：等着他那几句的一轮照旧；只是网络起头的，分不出后面说的是哪一件，不往房里带
    round = round?.mine.length ? { ...round, from: e.seq } : ELSEWHERE;
  }
  const { state, why } = now ?? {}, rests = state === 'idle' || (state === 'stopped' && why !== 'dialog');
  if (rests) halted();
  if (end && rests) close();
  // 还在干活：这一句后面也许接着调工具，下一次从它起再看
  if (end) return { reader: { seq: end.seq - 1, round }, got, ends, firsts, over, outside, strangers };
  const still = round && rests ? (moved ? at : was.still ?? at) : undefined;
  const stuck = round?.mine.length && state === 'stopped' && rests ? { mine: round.mine, why: why ?? 'stopped' } : undefined;
  if (round && still !== undefined && !stuck && at - still >= REST_MS) {
    if (round.mine.length) over.push({ mine: round.mine, why: 'quiet', at: still });
    round = null;
  }
  return { reader: { seq, round, ...(round && still !== undefined ? { still } : {}) }, got, ends, firsts, over, ...(stuck ? { stuck } : {}), outside, strangers };
}
