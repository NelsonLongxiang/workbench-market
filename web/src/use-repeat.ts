import { useEffect, useRef } from 'react';

/** 页面看得见的时候马上跑一遍、以后每隔 ms 再跑：上一遍没完不叠着跑。页面藏起来就停，在路上的也不等了（慢线路上别白占着），回来马上补一遍 */
export function useRepeat(run: (signal: AbortSignal) => Promise<void>, ms: number, on = true): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!on) return;
    let timer = 0, now: AbortController | null = null;
    const halt = () => { window.clearTimeout(timer); now?.abort(); now = null; };
    const go = async () => {
      const mine = now = new AbortController();
      window.clearTimeout(timer);
      try { await latest.current(mine.signal); } finally { if (now === mine) { now = null; timer = window.setTimeout(go, ms); } }
    };
    const turn = () => { if (document.visibilityState !== 'visible') halt(); else if (!now) void go(); };
    document.addEventListener('visibilitychange', turn);
    turn();
    return () => { document.removeEventListener('visibilitychange', turn); halt(); };
  }, [ms, on]);
}
