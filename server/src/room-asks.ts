/**
 * 聊天室里还有哪几件在等负责人定：照房里的智能体收尾时说的、他回的，从早到晚看一遍。
 * 认问句、认回答和会话页、全景是同一份（closing-words.ts）；房间清单上写的件数、打开以后摆着的那几件，都是在这里数出来的。
 * 纯函数。哪几次收尾、哪几句回答由 services/rooms.ts 给。
 */
import { askIn, isAbout, quotedIn, sameAsk, stays, stillOpen, takesBack, type Ask, type Asked } from './closing-words.ts';
import { taskIn } from './task-lines.ts';

/** 一次收尾。by：哪个会话说的；agents：这一轮是别的智能体交给它做的，话里的「你」是那个智能体，写明属主的才算在问他；cut：只有开头；
 *  moved：他在房间外面点的现成回答，一行一件；over：在外面都答过了 */
export interface Closing { readonly id: string; readonly by: string; readonly at: number; readonly text: string; readonly agents?: boolean; readonly cut?: boolean; readonly moved?: string; readonly over?: boolean }
/** 他回的一句，回的是哪一次收尾 */
export interface Answer { readonly re: string; readonly at: number; readonly text: string }
/** 还等着他的一件，写在哪一次收尾里；part：写着好几件的，他回过其中几件，这是剩下的 */
export interface Waiting extends Asked { readonly id: string; readonly by: string; readonly at: number; readonly kind?: Ask['kind'] }

const wordsOf = ({ text }: Pick<Closing, 'text'>): string => taskIn(text)?.rest ?? text;
/** 这一次收尾里问他的那一件。只有开头的，能点的回答一个都不给：还问着什么、怎么回，多半写在后面 */
export function askedIn(c: Pick<Closing, 'text' | 'agents' | 'cut'>): Ask | undefined {
  const found = askIn(wordsOf(c), c.agents), { replies, ...ask } = found ?? { ask: '' };
  return found && { ...ask, ask: ask.ask.slice(0, 200), ...(replies && !c.cut ? { replies } : {}) };
}

/** 在外面答过的不算，这一次收尾里还问着他什么 */
const leftOf = (c: Closing): Ask | undefined => { const one = c.over ? undefined : askedIn(c); return one && c.moved ? stillOpen([one], c.moved)[0] : one; };
/** 他在房间外面说了这一句，答的有没有这一次收尾里问的。点的是现成的回答，只记答它的那几行，还剩着别的没答的不算完；自己打的字，那以前问的都算答过了，打的是什么不记 */
export function answeredIn(c: Closing, text: string): Required<Pick<Closing, 'moved' | 'over'>> | undefined {
  const one = leftOf(c), left = one && stillOpen([one], text);
  if (!one || left![0] === one) return undefined;
  const hits = quotedIn(text) ? text.trim().split('\n').filter((line) => stillOpen([one], line)[0] !== one) : [];
  return { moved: [c.moved, ...hits].filter(Boolean).join('\n'), over: !left!.length };
}

/** 还等着他的几件，先问的在前。又问了一遍的只留后一次，列全了的单子顶掉以前零散问的，它自己说不用定了的去掉 */
export function waitingIn(closings: readonly Closing[], answers: readonly Answer[], now: number): readonly Waiting[] {
  let open: readonly Waiting[] = [];
  for (const x of [...closings, ...answers].sort((a, b) => a.at - b.at)) {
    if ('re' in x) { open = open.flatMap((a) => (a.id === x.re ? stillOpen([a], x.text) : a)); continue; }
    const back = takesBack(wordsOf(x)), one = leftOf(x);
    open = open.filter((a) => a.by !== x.by || !(back.some((line) => isAbout(a.ask, line)) || (one && (one.kind === 'list' || a.kind === 'aside' || sameAsk(a, one)))));
    if (one) open = [...open, { ...one, id: x.id, by: x.by, at: x.at }];
  }
  return open.filter((a) => now - a.at < stays(a));
}
