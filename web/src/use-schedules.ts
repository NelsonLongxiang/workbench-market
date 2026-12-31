/**
 * 各台机器上设了哪些定时，会话页的「定时」和全景共用这一份：打开就读一遍，以后五分钟一遍，点「刷新」马上再读。
 * 一台一个请求，哪台慢不拖住别的；这一次没读成的留着上次读到的，写明没读成，过一分钟再试。只带他亲手点过「允许」的那份委托去问，没开通的那台一条请求都不发。
 * 怎么写、哪几条要看一眼，在 schedule-view.ts。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { carry } from './api';
import { getSchedules } from './node-session';
import type { Timed } from './schedule-view';
import { placesOf, type NodeList } from './sessions-view';
import { useRepeat } from './use-repeat';

const KEPT = 'timers', EVERY = 5 * 60_000, AGAIN = 60_000;
/** 全景要等它读到再一起摆，最多等这么久 */
const PATIENCE = 2_000;
type Got = Pick<Timed, 'timers' | 'at' | 'problem'>;

/** all：没读到有哪些机器之前没有；settled：各台都答过了，或者等够了 */
export interface TimersNow { readonly all?: readonly Timed[]; readonly busy: boolean; readonly settled: boolean; readonly again: () => void }
export function useTimers(lists: readonly NodeList[] | null): TimersNow {
  /** got：各台读到的；due：各台几时再读。换一页接着用，不从头再问 */
  const [{ got, due }, setKept] = useState(() => carry.get<{ got: Readonly<Record<string, Got>>; due: Readonly<Record<string, number>> }>(KEPT) ?? { got: {}, due: {} }), [busy, setBusy] = useState(0), [late, setLate] = useState(false);
  useEffect(() => { carry.set(KEPT, { got, due }); }, [got, due]);
  const nodes = (lists ?? []).filter((l) => l.node.paired), asks = nodes.filter((l) => l.node.voice || l.node.hands).map((l) => l.node.id);
  const latest = useRef({ asks, due });
  latest.current = { asks, due };
  const read = useCallback(async (ids: readonly string[], signal: AbortSignal) => {
    if (!ids.length) return;
    setBusy((n) => n + 1);
    try {
      await Promise.all(ids.map(async (id) => {
        const r = await getSchedules(id, signal), at = Date.now();
        // 看不到了的（撤了委托、那台没装），上次读到的也不再摆
        if (!signal.aborted) setKept((was) => ({ got: { ...was.got, [id]: r.ok ? { timers: r.data, at } : r.unavailable ? { problem: r.text } : { ...was.got[id], problem: r.text } }, due: { ...was.due, [id]: at + (r.ok || r.unavailable ? EVERY : AGAIN) } }));
      }));
    } finally { setBusy((n) => n - 1); }
  }, []);
  // 到了时候的才去读：新开通的那台马上读，没读成的过一分钟再试
  useRepeat((signal) => read(latest.current.asks.filter((id) => (latest.current.due[id] ?? 0) <= Date.now()), signal), 5_000, asks.length > 0);
  const page = useRef(new AbortController());
  useEffect(() => { const now = page.current = new AbortController(); return () => now.abort(); }, []);
  const again = useCallback(() => void read(latest.current.asks, page.current.signal), [read]);
  const waiting = asks.some((id) => !got[id]);
  useEffect(() => { if (!waiting) return; const timer = setTimeout(() => setLate(true), PATIENCE); return () => clearTimeout(timer); }, [waiting]);
  const all = useMemo(() => {
    if (!lists) return undefined;
    const places = placesOf(lists);
    return nodes.map(({ node }): Timed => ({ node: node.id, where: places.get(node.id)!.where, ...(node.voice || node.hands ? got[node.id] : { problem: '还没开通你本人的话，看不到它的定时。' }) }));
  }, [lists, got]);
  return { all, busy: busy > 0, settled: !waiting || late, again };
}
