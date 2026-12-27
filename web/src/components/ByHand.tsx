/** 他亲手点一下、要那台电脑去办的事（开一个会话、接着用一个、批它要做的一步）：办的时候写着办到哪，没办成写原因，头一次从这个浏览器办的写出要对的短码。
 *  页面别处的按钮照样能点；离开这一页就不等了，已经送出去的那台照办 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button } from 'antd';
import type { Waits } from '../cordis-shell/conversation-datasource';
import { byHand } from '../seat-session';

/** at：点的是哪一个按钮；words：办到哪了；code：要他去那台电脑上点「允许」，短码是什么（没给的是空串） */
interface Doing { at: string; busy: boolean; words?: string; code?: string | null; fault?: string }
/** 办这件事。hand：是他亲手点的，照原样交给接口；tell：办到下一步了，写一句。回一句话的就是没办成，写明原因 */
type Act = (hand: object, signal: AbortSignal, waits: Waits, tell: (words: string) => void) => Promise<string | undefined>;
export interface ByHand { now: Doing | null; busy: boolean; run: (at: string, act: Act) => Promise<void>; quit: () => void }

export function useByHand(): ByHand {
  const [now, setNow] = useState<Doing | null>(null), page = useRef<AbortController>(undefined), stop = useRef<AbortController>(undefined), busy = useRef(false);
  useEffect(() => { const mine = page.current = new AbortController(); busy.current = false; return () => mine.abort(); }, []);
  const run = useCallback(async (at: string, act: Act) => {
    if (busy.current) return;
    // 是不是亲手点的，点的这一下就要算好：开一个会话要好几秒，过后再问浏览器就认不出了
    const hand = byHand(true), { signal } = page.current!, quit = stop.current = new AbortController(), show = (more: Partial<Doing>) => { if (!signal.aborted) setNow((was) => ({ words: was?.words, at, busy: true, ...more })); };
    busy.current = true;
    setNow({ at, busy: true });
    const fault = await act(hand, signal, { stop: quit.signal, confirm: (code) => show({ code }) }, (words) => show({ words }));
    if (signal.aborted) return;
    busy.current = false;
    setNow(fault ? { at, busy: false, fault } : null);
  }, []);
  return { now, busy: !!now?.busy, run, quit: useCallback(() => stop.current?.abort(), []) };
}

/** 写在那个按钮旁边的：没办成的原因，要对的短码，或者办到哪了（children 是刚点下去写的那句） */
export function Doing({ by: { now, quit }, at, children }: { by: ByHand; at: string; children: ReactNode }) {
  if (now?.at !== at) return null;
  if (now.fault) return <Alert showIcon type="warning" message={now.fault} data-testid="by-hand-fault" />;
  if (now.code === undefined || now.code === null) return <span role="status" className="wm-ss-quiet" data-testid="by-hand-doing">{now.words ?? children}</span>;
  return <p role="status" className="wm-state wm-confirm" data-tone="waiting" data-testid="by-hand-confirm">
    <span>第一次从这个浏览器在那台电脑上办事，要你点一下：那边弹出了一个框，{now.code ? <>短码是 <b>{now.code}</b> 就点「允许」</> : '点「允许」'}，这里自动接着办</span>
    <Button size="small" onClick={quit}>不等了</Button>
  </p>;
}
