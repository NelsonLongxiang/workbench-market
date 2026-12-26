/**
 * 智能体替他拟好的话（server/src/services/session-drafts.ts）怎么进这个会话的输入框。这里只管判断，画在 ChatParts.tsx 的 DraftLine。
 *
 * - 头一次见到、框里空着：直接放进去，每份只有这一次。框里有他自己的字、他点进了框里正要打、清空过、刚发过一句：只摆出来，由他点「放进输入框」。一次只放一份。
 * - 发出去的正是框里的字，才带上是哪一份；别的（「恢复目标」这种现成的）不算。
 * - 智能体收回了、过期了、在别处发掉了：没动过的一起拿走，他改过的留着。他自己点「不用」：整句拿走，改过的也一样，「撤回」照原样放回来。
 * - 输入框会把没发的字留在这个浏览器里，下次打开还在。放着草稿的另记一笔：再打开时没动过的先拿出来，照那时候还在不在等重新来过，不留一句已经收回的话冒充他自己打的。
 */
import type { SessionResult } from '../../seat-session.ts';
import { longText } from '../../sessions-view.ts';
import { store, type Observable } from './sessions.ts';

export interface Draft { readonly id: string; readonly session: string; readonly by: string; readonly text: string; readonly at: number }
/** 框里放着的那份：放之前框里的字、放好以后整个框里的字 */
export interface Held { readonly id: string; readonly by: string; readonly before: string; readonly text: string }
/** 输入框上面那一行：框里放着谁拟的（size：长得要往下翻、他还没动过的，写明多少字）；摆着等他点的那一份；除了这一份还有几份；刚才怎么了 */
export interface DeskView { readonly held?: { readonly by: string; readonly size?: number }; readonly offer?: Draft; readonly more: number; readonly note: string }
/** typing：他点进了框里、按过键，还没离开 */
export interface Box { read(): string; write(text: string): void; focus(): void; typing(): boolean; subscribe(on: () => void): () => void }

export interface Desk {
  readonly view: Observable<DeskView>;
  /** 输入框装好了、拆掉了 */
  open(box: Box): void;
  close(): void;
  /** 这个会话此刻有哪几份在等，几时去问的 */
  set(drafts: readonly Draft[], asked: number): void;
  /** 发一句：run 收到的是这句照哪份草稿发的 */
  send(text: string, run: (draft?: string) => Promise<SessionResult<string>>): Promise<SessionResult<string>>;
  /** 点了「放进输入框」「不用」 */
  take(): void;
  drop(): Promise<void>;
}

/** 双击「发出」的第二下别落在下一份上 */
const JUST_SENT = 3_000;
const NOTHING: DeskView = { more: 0, note: '' };

/** 放着哪一份：和官方输入框记没发的字一样，按会话记在这个浏览器里。存不了就只在这一页里算数 */
export function keptIn(session: string): { kept: Held | null; keep: (held: Held | null) => void } {
  const key = `wm.draft.${session}`;
  let kept: Held | null = null;
  try {
    const was = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null;
    if (was && ['id', 'by', 'before', 'text'].every((k) => typeof was[k] === 'string')) kept = was as unknown as Held;
  } catch { /* 读不懂的当没有 */ }
  return { kept, keep: (held) => { try { if (held) localStorage.setItem(key, JSON.stringify(held)); else localStorage.removeItem(key); } catch { /* 存不了 */ } } };
}

export function createDesk({ kept, keep, decide, dropped, acted }: {
  /** 放着的那份记在哪：上次留下的，和记下、抹掉 */
  kept: Held | null; keep: (held: Held | null) => void;
  decide: (id: string, action: 'drop' | 'back') => Promise<SessionResult<null>>;
  /** 收掉了一份，undo 是要回来 */
  dropped: (draft: Pick<Draft, 'by'>, undo: () => Promise<void>) => void;
  /** 有一份的去向变了：清单该再读一遍 */
  acted: () => void;
}): Desk {
  let box: Box | null = null, off = () => {};
  let drafts: readonly Draft[] = [], held = kept, note = '';
  const seen = new Set<string>();
  /** 正在办的时候问来的、办之前问来的，都不算数 */
  let busy = false, since = 0, sentAt = 0;
  const view = store<DeskView>(NOTHING);

  const hold = (next: Held | null) => { if (next !== held) keep(held = next); };
  /** 输入框还没装好就先什么都不说；清空了的不算放着 */
  const show = () => {
    if (held && box && !busy && !box.read().trim()) hold(null);
    const offer = held ? undefined : drafts[0], size = held && box?.read() === held.text && longText(held.text) ? [...held.text].length : undefined;
    view.set(box ? { ...(held ? { held: { by: held.by, ...(size ? { size } : {}) } } : {}), ...(offer ? { offer } : {}), more: Math.max(0, drafts.length - 1), note } : NOTHING);
  };
  const put = (d: Draft) => {
    const before = box!.read(), own = before.trimEnd();
    box!.write(own ? `${own}\n${d.text}` : d.text);
    hold({ id: d.id, by: d.by, before, text: box!.read() });
    note = '';
  };
  /** 框里放着的这份不算了：没动过的拿走，动过的是他的字，留着。回的是拿走了没有 */
  const release = (): boolean => {
    const was = held!, same = box?.read() === was.text;
    hold(null);
    if (same) box!.write(was.before);
    return same;
  };
  const settle = () => {
    if (box && !busy) {
      if (held && !drafts.some((d) => d.id === held!.id)) {
        const { by } = held;
        note = `${by}拟的那句收回了，或者已经发过了${release() ? '' : '；你改过的字还留着'}`;
      }
      const next = held || box.read().trim() || box.typing() || Date.now() - sentAt < JUST_SENT ? undefined : drafts.find((d) => !seen.has(d.id));
      if (next) put(next);
      for (const d of drafts) seen.add(d.id);
    }
    show();
  };
  /** 去办一件：办的时候不收别处问来的 */
  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    busy = true;
    try { return await work(); } finally { busy = false; since = Date.now(); }
  };
  const without = (id: string) => { drafts = drafts.filter((d) => d.id !== id); };

  return {
    view,
    open(b) {
      box = b;
      // 上次留在框里的：没动过就拿出来，改过的还算那一份
      if (held && b.read() === held.text) release();
      off = b.subscribe(() => { if (held && (view.getSnapshot().held?.size || !b.read().trim())) show(); });
      if (since) settle(); else show();
    },
    close() { off(); box = null; show(); },
    set(list, asked) {
      if (busy || asked < since) return;
      drafts = list; since = asked;
      settle();
    },
    async send(text, go) {
      const mine = held && box?.read().trim() === text.trim() ? held.id : undefined;
      const r = await run(() => go(mine));
      if (r.ok) { sentAt = Date.now(); note = ''; }
      if (mine && (r.ok || r.gone)) { without(mine); hold(null); acted(); }
      show();
      return r;
    },
    take() {
      if (!box || held || busy || !drafts[0]) return;
      put(drafts[0]);
      box.focus();
      show();
    },
    async drop() {
      const d = held ?? drafts[0];
      if (!d || busy) return;
      const r = await run(() => decide(d.id, 'drop')), whole = drafts.find((x) => x.id === d.id);
      const was = box && held?.id === d.id ? { held, text: box.read() } : undefined;
      note = r.ok || r.gone ? '' : r.text;
      if (r.ok || r.gone) {
        without(d.id);
        // 已经没有了的要不回来：他改过的字这时候得留着
        if (was && r.ok) { hold(null); box!.write(was.held.before); } else if (was) release();
        acted();
      }
      show();
      if (r.ok) dropped(d, async () => {
        const back = await run(() => decide(d.id, 'back'));
        if (back.ok && whole) drafts = [whole, ...drafts];
        if (!back.ok) note = back.text;
        else if (was && box && !held && box.read() === was.held.before) { box.write(was.text); hold(was.held); }
        acted();
        show();
      });
    },
  };
}
