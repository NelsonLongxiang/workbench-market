/**
 * 排着的话，那个会话空下来了替他送进去。该不该送、怎么送由服务端判（server/src/services/session-deliver.ts），这里只管一直来问、一句一句地叫它送。
 * 挂在市场的外壳上（App.tsx），不挂在「会话」页上：市场开着哪一页都在送，标签页藏在后面也送（那时浏览器一分钟才让它醒一次）。一页都没开着、或者浏览器让这一页睡了，就没有人送。
 * 只有市场属主本人登录着才转。这里只有会话和那一句的编号，看不到原话；也不替他说「是我亲手点的」。
 */
import type { Held, Put } from './node-session.ts';

export interface Doors {
  /** 有哪几句要送。没问到是 null；不许问是 undefined，以后不再问 */
  readonly held: (signal: AbortSignal) => Promise<readonly Held[] | null | undefined>;
  readonly deliver: (node: string, session: string, said: string, signal: AbortSignal) => Promise<Put | null | undefined>;
  /** 动过一句了：进去了，或者放回去换了编号 */
  readonly sent?: (node: string, session: string) => void;
}

const SECOND = 1_000, MINUTE = 60 * SECOND;
/** 隔多久问一次有没有要送的：手上有的、没有的；同时最多送几个会话 */
const SOME = 10 * SECOND, NONE = 30 * SECOND, TOGETHER = 2;
/** 没送成的，那个会话过多久再试。在忙的、前面还有一句的，头几回快一点；要等他去那边动手的，越等越慢 */
const again = ({ put, why = '' }: Put, tries: number): number => (why === 'silent' ? 30 * SECOND
  : (put === 'back' && !why) || ['working', 'busy', 'behind'].includes(why) ? (tries < 6 ? 10 : 30) * SECOND : Math.min(tries, 5) * MINUTE);
/** 这一句多久以内不用再问：那台已经没有它了的，过几分钟再问一次，服务端就收掉了；那台说没送成的；要他点了「还要」才送的，服务端不再列出来，他点过了、又列出来的接着送 */
const over = ({ put, why = '' }: Put): number => (put === 'gone' ? 6 * MINUTE : put !== 'kept' ? Infinity : why === 'lost' ? 10 * MINUTE : ['old', 'browser', 'stopped', 'recalled', 'images', 'words'].includes(why) ? MINUTE : 0);

export interface Courier {
  /** 他正看着的那个会话刚空下来：不等下一回，马上去送 */
  readonly hurry: (node: string, session: string) => void;
  readonly stop: () => void;
}

export function createCourier({ held, deliver, sent }: Doors): Courier {
  const quit = new AbortController(), { signal } = quit;
  const going = new Set<string>(), due = new Map<string, { at: number; tries: number }>(), skip = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined, asking = false, more = false;
  const wake = (ms: number) => { clearTimeout(timer); if (!signal.aborted) timer = setTimeout(() => void round(), ms); };
  const stop = () => { quit.abort(); clearTimeout(timer); };
  const send = async (key: string, { node, session }: Held, said: string) => {
    const got = await deliver(node, session, said, signal);
    going.delete(key);
    if (signal.aborted) return;
    if (got === undefined) { stop(); return; }
    const now = Date.now(), done = got ? over(got) : 0, next = done && got?.put !== 'back', tries = (due.get(key)?.tries ?? 0) + 1;
    if (done) skip.set(said, now + done);
    // 这一句有结果了，接着看后面的一句；没送成的、放回去了的歇一会儿
    if (next) due.delete(key); else due.set(key, { at: now + again(got ?? { put: 'kept', why: 'failed' }, tries), tries });
    if (got && got.put !== 'kept') sent?.(node, session);
    if (next || more) wake(SECOND);
  };
  async function round(): Promise<void> {
    if (asking) { more = true; return; }
    asking = true; more = false;
    const rows = await held(signal);
    asking = false;
    if (signal.aborted) return;
    if (rows === undefined) { stop(); return; }
    for (const row of rows ?? []) {
      const key = `${row.node} ${row.session}`, now = Date.now(), said = row.said.find((id) => (skip.get(id) ?? 0) <= now);
      if (said === undefined || going.has(key) || (due.get(key)?.at ?? 0) > now) continue;
      if (going.size >= TOGETHER) { more = true; break; }
      going.add(key);
      void send(key, row, said);
    }
    wake(more && !going.size ? 0 : rows?.length ? SOME : NONE);
  }
  // 刚打开这一页的时候，页面自己要读的先走
  wake(3 * SECOND);
  return {
    hurry: (node, session) => { due.delete(`${node} ${session}`); wake(0); },
    stop,
  };
}

let mine: Courier | null = null;
const ears = new Set<(node: string, session: string) => void>();
/** 有一句刚动过：开着那个会话的窗口好马上再读 */
export const onSent = (hear: (node: string, session: string) => void): (() => void) => { ears.add(hear); return () => { ears.delete(hear); }; };
/** 市场属主登录着：转起来。回来的一叫就停 */
export function startCourier(doors: Doors): () => void {
  mine?.stop();
  const now = mine = createCourier({ ...doors, sent: (node, session) => { for (const hear of [...ears]) hear(node, session); } });
  return () => { now.stop(); if (mine === now) mine = null; };
}
export const hurry = (node: string, session: string): void => mine?.hurry(node, session);
