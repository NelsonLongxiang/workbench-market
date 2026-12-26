/**
 * 在单子上点了一个回答、点了「不用」以后怎么办，全景和「会话」页用同一份。
 * 点了回答不马上发：先从单子上拿走，写明要发的是哪一句，留几秒「撤回」。换到别的页照样发；关掉、刷新这一页，或者接着又点了一件，就马上发，不让它悄悄没了。
 * 发的是服务端存着的那一句，这里只说点的是第几个；是不是他亲手点的，点下去那一刻就认定。
 */
import type { MessageInstance } from 'antd/es/message/interface';
import { decideDraft, pickAnswer } from './node-session';
import { byHand } from './seat-session';
import type { Todo } from './todo-view';
import { doneWithUndo, UNDO_KEY } from './undo-message';

type Entry = Extract<Todo, { kind: 'entry' }>;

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

/** 点了第几个回答。again：办完了，清单该再读一遍 */
export function answer({ entry, name, voice }: Entry, n: number, message: MessageInstance, again: () => void): void {
  if (Date.now() - clicked < TWICE) return;
  clicked = Date.now();
  const hand = byHand(voice), to = name ? `「${name}」` : '它', { text } = entry.todo!.answers![n];
  flush();
  take(entry.id, true);
  const send = async (last = false) => {
    message.destroy(UNDO_KEY);
    const r = await pickAnswer(entry.id, n, hand, last);
    if (r.ok) void (r.data === 'kept' ? message.info(`记下了。${to}在这里说不了话，放这件事的智能体会来看你点了哪个。`, 8) : message.success(`已经发给${to}。`));
    else { if (!r.gone) take(entry.id, false); void message.warning(r.text, 8); }
    again();
  };
  const mine = held = { send: (last?: boolean) => { void send(last); }, timer: window.setTimeout(() => { if (held === mine) flush(); }, HOLD) };
  doneWithUndo(message, `这就发给${to}：${text}`, () => { if (held === mine) { window.clearTimeout(mine.timer); held = null; take(entry.id, false); } });
}

/** 这件事不用办了：马上收起来，还能要回来 */
export async function letDrop({ entry }: Entry, message: MessageInstance, again: () => void): Promise<void> {
  if (Date.now() - clicked < TWICE) return;
  clicked = Date.now();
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
