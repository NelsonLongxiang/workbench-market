/**
 * 在单子上点了一个回答、点了「不用」以后怎么办，全景和「会话」页用同一份。
 * 点了回答不马上发：先从单子上拿走，写明要发的是哪一句，留几秒「撤回」。换到别的页照样发；关掉、刷新这一页，或者接着又点了一件，就马上发，不让它悄悄没了。
 * 请他办的事，发的是服务端存着的那一句，这里只说点的是第几个；会话问他的，发的就是写给他看的那一句；它停下来让他选的几题，交回去的是选了哪几样。是不是他亲手点的，点下去那一刻就认定。
 */
import type { MessageInstance } from 'antd/es/message/interface';
import { answerText, type Answer, type Keyed } from './choice-view';
import { quoteOf, type Reply } from '../../server/src/closing-words';
import { decideDraft, pickAnswer, sessionChannel } from './node-session';
import { byHand } from './seat-session';
import { answerQuestion } from './session-open';
import { forget, fromWeb, letNeed, talkKey, withSeen, type Marks, type Need, type Row } from './sessions-view';
import { olderCount, olderMarks, replyText, type Todo } from './todo-view';
import { doneWithUndo, UNDO_KEY } from './undo-message';

type Entry = Extract<Todo, { kind: 'entry' }>;
type Talk = Extract<Todo, { kind: 'talk' }>;

/** 留这么久给他撤回 */
const HOLD = 5_000;
/** 双击的第二下别落在顶上来的下一件上 */
const TWICE = 600;

/** 点了的几份，单子上先不摆：发成了就一直不摆，没发成、撤回了再放回来 */
let out: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
export const takenOut = { get: () => out, subscribe: (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; } };
const take = (id: string, away: boolean) => { const next = new Set(out); if (away) next.add(id); else next.delete(id); out = next; for (const on of [...listeners]) on(); };

/** 还没真的发出去的那一件 */
let held: { send: (last?: boolean) => void; timer: number } | null = null;
let clicked = 0;
const flush = (last = false) => { const now = held; held = null; if (now) { window.clearTimeout(now.timer); now.send(last); } };
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => flush(true));

/** 先从单子上拿走、写明要发的是哪一句（say），留几秒撤回，再真的发。send 回 false 是没发成，放回单子上。wait：最多留这么久，来不及撤回的马上发 */
function hold(key: string, say: string, message: MessageInstance, send: (last: boolean) => Promise<boolean>, wait = HOLD): void {
  flush();
  take(key, true);
  const go = async (last = false) => { message.destroy(UNDO_KEY); if (!await send(last)) take(key, false); };
  if (wait < 1_000) { void go(); return; }
  const mine = held = { send: (last?: boolean) => { void go(last); }, timer: window.setTimeout(() => { if (held === mine) flush(); }, wait) };
  doneWithUndo(message, say, () => { if (held === mine) { window.clearTimeout(mine.timer); held = null; take(key, false); } });
}
/** 双击的第二下不算 */
const twice = (): boolean => { const now = Date.now(); if (now - clicked < TWICE) return true; clicked = now; return false; };

/** 请他办的事，点了第几个回答。again：办完了，清单该再读一遍 */
export function answer({ entry, name, voice }: Entry, n: number, message: MessageInstance, again: () => void): void {
  if (twice()) return;
  const hand = byHand(voice), to = name ? `「${name}」` : '它', { text } = entry.todo!.answers![n];
  hold(entry.id, `这就发给${to}：${text}`, message, async (last) => {
    const r = await pickAnswer(entry.id, n, hand, last);
    if (r.ok) void (r.data === 'kept' ? message.info(`记下了。${to}在这里说不了话，放这件事的智能体会来看你点了哪个。`, 8) : message.success(`已经发给${to}。`));
    else void message.warning(r.text, 8);
    again();
    return r.ok || !!r.gone;
  });
}

/** 会话问他的，点了现成的回答：答的是哪一件写在那句话里，发进那个会话。done：送到了，记下这一件回过了 */
export function reply({ key, row, need, voice }: Talk, picked: readonly Reply[], message: MessageInstance, done: () => void): void {
  if (twice()) return;
  const hand = byHand(voice), text = replyText(need, picked);
  hold(key, `这就发给「${row.name}」：${text}`, message, async (last) => {
    const r = await sessionChannel(row.node, row.id, fromWeb(row)).act({ action: 'steer', text, ...hand }, new AbortController().signal, undefined, last);
    if (r.ok) { void message.success(`已经发给「${row.name}」。`); done(); } else void message.warning(r.text, 8);
    return r.ok;
  });
}

/** 停下来让他选的几题，选好了一次交齐：那台收下就真的答上了。until：它等到几时；快到点的少留几秒撤回，最后几秒的马上交。done：答上了，或者那道题已经过去了；again：那台的清单再读一遍 */
export function choose(row: Row, { key, questions }: Keyed, answers: readonly Answer[], until: number | undefined, message: MessageInstance, done: () => void, again: () => void): void {
  if (twice()) return;
  const hand = byHand(true);
  hold(talkKey(row, `choice ${key}`), `这就答给「${row.name}」：${answerText(questions, answers)}`, message, async (last) => {
    const r = await answerQuestion(row.node, row.id, key, answers, hand, last);
    if (r.ok) void message.success(`「${row.name}」${r.text}`); else void message[r.gone ? 'info' : 'warning'](`「${row.name}」${r.text}`, 8);
    if (r.ok || r.gone) done();
    again();
    return r.ok || !!r.gone;
  }, Math.min(HOLD, (until ?? Infinity) - Date.now() - HOLD));
}

/** 会话等他的一件，不用管了、别人替他答的看过了：只在他自己的浏览器里收起来，还能要回来 */
export function letAskGo(row: Row, need: Pick<Need, 'ask' | 'at'> & Partial<Pick<Need, 'kind' | 'key'>>, change: (to: (m: Marks) => Marks) => void, message: MessageInstance, say = `「${quoteOf(need.ask)}」不用管了`): void {
  if (twice()) return;
  const mark = letNeed(row, need);
  change((m) => withSeen(m, mark));
  doneWithUndo(message, say, () => change((m) => forget(m, mark)));
}

/** 早先没答的几件，一起不用管了：也只在他自己的浏览器里收起来，还能一起要回来 */
export function letOlderGo(all: readonly Todo[], change: (to: (m: Marks) => Marks) => void, message: MessageInstance): void {
  if (twice()) return;
  const mark = olderMarks(all);
  change((m) => withSeen(m, mark));
  doneWithUndo(message, `早先没答的 ${olderCount(all)} 件都收起来了`, () => change((m) => forget(m, mark)));
}

/** 这件事不用办了：马上收起来，还能要回来 */
export async function letDrop({ entry }: Entry, message: MessageInstance, again: () => void): Promise<void> {
  if (twice()) return;
  take(entry.id, true);
  const r = await decideDraft(entry.id, 'drop');
  if (!r.ok) { if (!r.gone) take(entry.id, false); void message.warning(r.text, 8); again(); return; }
  doneWithUndo(message, `「${entry.todo!.title}」不用办了`, async () => {
    const back = await decideDraft(entry.id, 'back');
    if (back.ok) take(entry.id, false); else void message.warning(back.text, 8);
    again();
  });
  again();
}
