import { useEffect, useRef } from 'react';

/** 页面看得见的时候马上跑一遍、以后每隔 ms 再跑：上一遍没完不叠着跑；页面藏起来就停，回来马上补一遍 */
export function useRepeat(run: (signal: AbortSignal) => Promise<void>, ms: number, on = true): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    let timer = 0, busy = false;
    const go = async () => {
      window.clearTimeout(timer);
      if (busy || stop.signal.aborted || document.visibilityState !== 'visible') return;
      busy = true;
      try { await latest.current(stop.signal); } finally { busy = false; }
      if (!stop.signal.aborted) timer = window.setTimeout(go, ms);
    };
    const back = () => { void go(); };
    document.addEventListener('visibilitychange', back);
    back();
    return () => { stop.abort(); window.clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, [ms, on]);
}
