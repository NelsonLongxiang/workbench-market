/**
 * 会话用平常的话问过他、他还没回的几件：照两边说的话从旧到新看，问了就挂上，他答了才撤；它自己说不用定了的也撤。
 * 别的会话替他答的，从「等他定」挪出来，写着是谁、怎么答的，他看过才退。
 * 纯函数。几时去读、存在哪在 web/src/use-asks.ts；摆出来和刚问的那一件是同一个样子（web/src/sessions-view.ts 的 needsOf）。
 */
import { taskIn } from '../../server/src/task-lines.ts';
import { askIn, forHim, isAbout, matterOf, same, sameAsk, takesBack } from './closing-view.ts';
import { alone, answerable, answered, drafted, far, goesOn, isClosed, noteReplied, partLeft, PHRASES, quoteOf, reportedChat, resting, saidIn, stillAsks, wordsIn, type Asked, type Asks, type By, type Handled, type Marks, type Row } from './sessions-view.ts';
import type { SessionEvent } from './seat-session.ts';

/** 跟到哪了。seq、time：最后看过的一件；by：这一轮是谁叫它做的；lets：开头的是他让对它说话的那个智能体；closed：这一轮收过尾了；open：还没答的，先问的在前；handled：替他答了的 */
export interface Followed { seq: number; time: number; by?: By; lets?: boolean; closed?: boolean; open: readonly Asked[]; handled: readonly Handled[] }
export const NOTHING: Followed = { seq: -1, time: 0, open: [], handled: [] };

const HOUR = 3_600_000, MINUTE = 60_000;
/** 写明了答的是几点问的那句：「你 12-25 13:38 问的」「接你 09:07 那条」「你 08:36、08:42 问的两件」。没写日子的，要在两天以内 */
const TIME = '(?:(\\d{1,2})[-/月](\\d{1,2})日? *)?(\\d{1,2}):(\\d{2})', CLOCK = new RegExp(TIME, 'g');
const QUOTES = new RegExp(`[你您][^，。；;：:\\n]{0,10}?((?:${TIME}[、和 ]*)+)的?(?:问|那|等|报|写|说|提|标|交|回)`, 'g');
const quotes = (text: string, at: number, now: number): boolean => {
  const d = new Date(at);
  return [...text.matchAll(QUOTES)].some(([, times]) => [...times.matchAll(CLOCK)].some(([, month, day, h, m]) => +h === d.getHours() && +m === d.getMinutes()
    && (month ? +month === d.getMonth() + 1 && +day === d.getDate() : now - at < 48 * HOUR)));
};
/** 别的会话说的一段里，替他答了这一件的那一行：要写着替他定了，又说得出是哪一件（写明几点问的，或者定的那一行说的就是它）。只有一样的，还留在单子上 */
function answerIn(a: Asked, text: string, now: number): string | undefined {
  const lines = text.split('\n').filter(forHim), line = lines.find((l) => isAbout(a.ask, l)) ?? (quotes(text, a.at, now) ? lines[0] : undefined);
  return line?.trim().slice(0, 200);
}
const handledBy = (a: Asked, { seq, time }: SessionEvent, who: string, text: string): Handled => ({ seq, at: time!, who, text, ask: a.ask, asked: a.seq, askedAt: a.at, ...(a.agent ? { agent: true } : {}) });

/** 他在全景上点的回答，一行答一件：「问的那句」：回的话（todo-view.ts 的 replyText）。不是这样写的，是他自己说的话 */
const QUOTED = /^「([^」]+)」：(\S.*)$/;
const quotedIn = (text: string): (readonly [quote: string, words: string])[] | null => {
  const all = text.trim().split('\n').flatMap((line) => { const found = QUOTED.exec(line.trim()); return found ? [[found[1], found[2].trim()] as const] : []; });
  return all.length && all.length === text.trim().split('\n').length ? all : null;
};
/** 这两句不算答：叫它说说做到哪了、先别动，问的事还没定 */
const NOT_YET: ReadonlySet<string> = new Set([PHRASES[2], PHRASES[3]]);
/** 他说了这一句，还剩哪几件没答：自己说的，那以前的都算答过了；点的回答只答它引着的那一件，那一段里写着的别的几件还留着 */
export function stillOpen<T extends Asks>(open: readonly T[], text: string): readonly T[] {
  const all = quotedIn(text), from = (a: T, is: (said: string) => boolean) => (a.replies ?? []).filter((r) => !!r.says && is(r.says));
  if (NOT_YET.has(text.trim().replace(/[。！!]$/, ''))) return open;
  if (!all) return [];
  return all.reduce<readonly T[]>((left, [quote, words]) => {
    const is = [(s: string) => quoteOf(s) === quote, (s: string) => same(quoteOf(s), quote)].find((like) => left.some((a) => like(a.ask) || from(a, like).length));
    return is ? left.flatMap((a) => {
      const mine = from(a, is);
      if (!mine.length) return is(a.ask) ? [] : a;
      // 引的那一句里写着两件的，看回的是哪几个字
      const said = mine.filter((r) => r.text === words), gone = new Set((said.length ? said : mine).map(matterOf));
      return partLeft(a, (r) => !gone.has(matterOf(r))) ?? [];
    }) : left;
  }, open);
}

/** 这一件是他本人说的，那以前问的都算答过了：再往前不用看 */
export function settles(e: SessionEvent): boolean {
  const said = e.type === 'user/message' ? saidIn(e) : null;
  return said?.by === 'person' && !NOT_YET.has(said.text.trim().replace(/[。！!]$/, '')) && !quotedIn(said.text);
}
/** 他在这个会话的窗口里说成了一句：答过的几件马上就不再提，不等那边的记录读回来（它在忙的时候，要过一阵才读得到） */
export function noteSaid(r: Row, text: string, now = Date.now()): Record<string, number> {
  const all = [...(r.asks ? [r.asks] : []), ...(r.owed ?? []), ...(r.older ?? [])], left = stillOpen(all, text);
  return Object.assign({}, ...all.filter((a) => !left.includes(a)).map((a) => {
    const rest = left.find((b) => b.at === a.at)?.replies ?? [];
    return noteReplied(r, { key: '', kind: 'asks', at: a.at, replies: a.replies }, (a.replies ?? []).filter((x) => !rest.includes(x)), now);
  }));
}

/** 它这一次收尾里问他的那件。agent：这一轮是别的智能体叫它做的，写明属主的才算。末尾那四行「当前任务」不看：每次收尾都带着，最新那份说了算 */
function askAt(e: SessionEvent, agent: boolean): Asked | undefined {
  const words = wordsIn(e), text = taskIn(words)?.rest ?? words, found = askIn(text, agent);
  return found && { ...answerable(found, text, e.content.some((b) => b.cut)), seq: e.seq, at: e.time!, ...(agent ? { agent: true } : {}) };
}

/** 往后看几件。dsh：DSH 的会话，一轮可能是别的智能体叫它做的；开在自己窗口里的，话都是对他说的，只有他让说话的那个智能体开头的几轮，话是对它说的 */
export function follow(was: Followed, events: readonly SessionEvent[], dsh: boolean): Followed {
  let { seq, time, by, lets, closed, open, handled } = was;
  for (const e of events) {
    if (e.seq <= seq) continue;
    seq = e.seq; time = Math.max(time, e.time ?? 0);
    if (e.type === 'user/message') {
      const said = saidIn(e);
      if (!said) continue;
      // 收过尾了、或者他自己开口，才算另起一轮；别人半途插进来的，还是原来那一轮
      if (closed || !by || said.by === 'person') { by = said.by; lets = by === 'agent' && !!e.speaker; }
      closed = false;
      if (said.by === 'person') { open = stillOpen(open, said.text); handled = []; continue; }
      if (said.by === 'plan' || !e.time) continue;
      const done = open.flatMap((a) => { const line = answerIn(a, said.text, e.time!); return line === undefined ? [] : [{ a, line }]; });
      open = open.filter((a) => !done.some((d) => d.a === a));
      handled = [...handled, ...done.map(({ a, line }) => handledBy(a, e, said.who, line))].slice(-3);
      continue;
    }
    if (!answered(e) || !e.time) continue;
    closed = true;
    const words = wordsIn(e), back = takesBack(taskIn(words)?.rest ?? words), one = askAt(e, (dsh || !!lets) && !!by && by !== 'person' && by !== 'plan');
    open = open.filter((a) => !back.some((line) => isAbout(a.ask, line)));
    // 又问了一遍的，只留这一次；列全了的那张单子顶掉以前零散问的；顺带提一句的，有新的就不留
    if (one) open = [...open.filter((a) => one.kind !== 'list' && a.kind !== 'aside' && !sameAsk(a, one)), one];
  }
  return { seq, time, ...(by ? { by } : {}), ...(lets ? { lets } : {}), ...(closed ? { closed } : {}), open, handled };
}

// —— 记着的：看到第几件、哪几件还挂着。浏览器里只存编号和时刻，原话刷新以后照着编号读回来 ——

export const ASKS_KEY = 'wm.asks';
/** 记到这么多个会话，再多就去掉最早的 */
const KEEP = 300;
/** 问的一件：第几件、几时、是不是别的智能体叫它做的那一轮；替他答了的，另带答的那句是第几件、几时 */
type AskPin = readonly [seq: number, at: number, agent: number];
type DonePin = readonly [...AskPin, seq: number, at: number];
interface Pins { q: readonly AskPin[]; d: readonly DonePin[] }
/** 盯着的一个会话。at：看的时候清单上的时刻；looked：几时看的；rested：那时它停着没有；lost：刷新以后还没读回来的几件 */
export interface Watched extends Followed { at: number; looked: number; rested: boolean; lost?: Pins }
export type Watching = Readonly<Record<string, Watched>>;

const pinsOf = ({ open, handled, lost }: Watched): Pins => ({
  q: [...(lost?.q ?? []), ...open.map((a): AskPin => [a.seq, a.at, a.agent ? 1 : 0])], d: [...(lost?.d ?? []), ...handled.map((h): DonePin => [h.asked, h.askedAt, h.agent ? 1 : 0, h.seq, h.at])],
});
const isPins = (all: unknown, size: number): boolean => Array.isArray(all) && all.every((p) => Array.isArray(p) && p.length === size && p.every(Number.isFinite));
const BY = ['person', 'deputy', 'agent', 'plan'] as const;
/** 读出来的那一段：不是这个人的、读不懂的，都当没有 */
export function parseAsks(raw: string | null, who: string): Watching {
  let d: { who?: unknown; at?: Record<string, Record<string, unknown>> } | null = null;
  try { d = JSON.parse(raw ?? ''); } catch { /* 没存过、存坏了 */ }
  if (!who || d?.who !== who || !d.at || typeof d.at !== 'object') return {};
  return Object.fromEntries(Object.entries(d.at).flatMap(([key, x]) => {
    const { s, t, a, b, l, c, q = [], d: done = [] } = x ?? {}, by = BY.find((k) => k === b);
    if (![s, t, a].every(Number.isFinite) || !isPins(q, 3) || !isPins(done, 5)) return [];
    const lost = { q, d: done } as Pins;
    return [[key, { ...NOTHING, seq: s as number, time: t as number, at: a as number, looked: 0, rested: true, ...(by ? { by } : {}), ...(l ? { lets: true } : {}), ...(c ? { closed: true } : {}), ...(lost.q.length || lost.d.length ? { lost } : {}) }]];
  }));
}
export function asksText(who: string, all: Watching): string {
  const newest = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP);
  return JSON.stringify({ who, at: Object.fromEntries(newest.map(([key, w]) => {
    const { q, d } = pinsOf(w);
    return [key, { s: w.seq, t: w.time, a: w.at, ...(w.by ? { b: w.by } : {}), ...(w.lets ? { l: 1 } : {}), ...(w.closed ? { c: 1 } : {}), ...(q.length ? { q } : {}), ...(d.length ? { d } : {}) }];
  })) });
}
/** 别的标签页也在记：它看得更靠后的那几个，照它的存 */
export const newer = (stored: Watching, mine: Watching): Watching => Object.fromEntries(Object.entries({ ...stored, ...mine }).map(([key, w]) => [key, (stored[key]?.at ?? 0) > w.at ? stored[key] : w]));

/** 刷新以后先读回来的是哪几件：新的几件先读，摆得出来的就是它们；剩下的下一次接着读 */
export const lostSeqs = ({ lost }: Watched): number[] => (lost ? [...new Set([...lost.q.slice(-SHOWN).map(([seq]) => seq), ...lost.d.flatMap(([asked, , , seq]) => [asked, seq])])] : []);
/** 读回来了几件，照原话再认一遍。时刻差得远的（那个会话重置过，编号从头来了）、那边没有了的、认不出在问他的，不要 */
export function recall({ lost, ...was }: Watched, got: ReadonlyMap<number, SessionEvent | undefined>): Watched {
  const { q = [], d = [] } = lost ?? {}, eventAt = (seq: number, at: number) => { const e = got.get(seq); return e?.time && Math.abs(e.time - at) < MINUTE ? e : undefined; };
  const askOf = ([seq, at, agent]: readonly [number, number, number, ...unknown[]]) => { const e = eventAt(seq, at), a = e && askAt(e, !!agent); return a && { ...a, at }; };
  const left = q.filter(([seq]) => !got.has(seq)), undone = d.filter(([asked, , , seq]) => !got.has(asked) || !got.has(seq));
  return {
    ...was, open: [...q.flatMap((pin) => askOf(pin) ?? []), ...was.open],
    handled: [...d.flatMap((pin) => {
      const a = askOf(pin), e = eventAt(pin[3], pin[4]), said = e && saidIn(e), line = a && said ? answerIn(a, said.text, e.time!) : undefined;
      return line === undefined ? [] : [handledBy(a!, e!, said!.who, line)];
    }), ...was.handled],
    ...(left.length || undone.length ? { lost: { q: left, d: undone } } : {}),
  };
}

/** 头一次看，往前翻到这么久以前为止 */
export const LOOK_BACK = 72 * HOUR;
/** 一直在干活的，隔多久看一次：挂着问题的勤一点，他可能在那个窗口里答了 */
const OWED_EVERY = MINUTE, BUSY_EVERY = 5 * MINUTE;
/** 该不该去看它又说了什么。停下来了的、刚又动起来的马上看；最后那句在问他、还没记下的也马上，别等它动起来就没了 */
export function due(r: Row, was: Watched | undefined, now = Date.now()): boolean {
  if (!r.can.includes('read') || r.ambiguous || reportedChat(r) || isClosed(r) || !r.at || was?.lost) return false;
  if (!was) return now - r.at < LOOK_BACK;
  const since = now - was.looked, unwritten = (r.asks?.at ?? 0) > was.time;
  if (r.at <= was.at) return unwritten && since >= OWED_EVERY;
  return resting(r) || was.rested || unwritten || since >= (was.open.length ? OWED_EVERY : BUSY_EVERY);
}
/** 别的电脑上的，清单写的时刻和记录里的可能差一点（从网页上开的会话，清单记的是那一轮结束的时候）：同一句的照清单的记，摆出来才是一件，点过「不用管了」的也对得上 */
const asListed = (a: Asked, r: Row): Asked => (far(r) && r.said?.at && Math.abs(r.said.at - a.at) < MINUTE && askIn(r.said.text)?.ask === a.ask ? { ...a, at: r.said.at } : a);
/** 读到的接上去。anew：那个会话的记录换过，从头来；中间漏了一段没读到的（whole 不是 true），这一轮是谁叫它做的就不知道了 */
export function watched(was: Watched | undefined, r: Row, { events, whole, anew }: { events: readonly SessionEvent[]; whole: boolean; anew?: boolean }, looked: number): Watched {
  const from = !was || anew ? NOTHING : whole ? was : { seq: was.seq, time: was.time, open: was.open, handled: was.handled }, now = follow(from, events, r.harness === 'dsh');
  // 它另外记着、请他办的事里已经有的，就照那一件：几时收起来由它自己管，收起来以后这边也不再提。清单上写着的那一句，这一次一定读到了
  return { ...now, time: Math.max(now.time, r.said?.at ?? 0), open: now.open.flatMap((a) => alone(asListed(a, r), r) ?? []), at: r.at!, looked, rested: resting(r) };
}

/** 顺带提一句的摆这么久，明明白白问的摆两周：再旧的多半已经过去了 */
const ASIDE = 60 * HOUR, PLAIN = 14 * 24 * HOUR;
/** 一个会话在单子上最多摆这么几件，更早的收在它的窗口里 */
const SHOWN = 3;
/** 清单上看它停在哪，只看最后几句；从头跟着看的知道得多：那句它自己收回了、别的会话替他答了、说的「你」是叫它做事的那个智能体，就不是在等他。
 *  写在「当前任务」里的这边不跟，照清单的 */
const settled = ({ asks }: Row, w: Watched): boolean => !!asks && !asks.task && !asks.step && !w.lost && w.time >= asks.at && !w.open.some((a) => a.at === asks.at);
/** 清单上的一行，添上它以前问过、他还没答的几件，和别的会话替他答了的（看没看过，sessions-view.ts 的 stillAsked 管）。
 *  点过「不用管了」、在全景上回过的，不再提；最后那句正在问的也占一个位置 */
export function withAsks(row: Row, w: Watched | undefined, m: Marks, now = Date.now()): Row {
  if (!w || isClosed(row)) return row;
  // 清单上那句是整段的，这边已经去掉了答过的、另有一张的几件：照这边的
  const kept = w.open.find((a) => a.at === row.asks?.at), r = settled(row, w) ? { ...row, asks: undefined } : kept?.part ? { ...row, asks: { ...row.asks!, ...kept } } : row;
  const dropped = m.seen[`${r.key} left`] ?? 0;
  const open = w.open.filter((a) => a.at > dropped && now - a.at < (a.kind === 'aside' ? ASIDE : PLAIN) && !drafted(a, r) && !goesOn(r, a)).flatMap((a) => alone(a, r) ?? []).flatMap((a) => stillAsks(a, r.key, m) ?? []).reverse();
  const most = SHOWN - (r.asks && !open.some((a) => a.at === r.asks!.at) ? 1 : 0), owed = open.slice(0, most), older = open.slice(most);
  const handled = w.handled.filter((h) => stillAsks({ at: h.askedAt, ask: h.ask }, r.key, m));
  return { ...r, ...(owed.length ? { owed } : {}), ...(older.length ? { older } : {}), ...(handled.length ? { handled } : {}) };
}
