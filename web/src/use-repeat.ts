import { useEffect, useRef } from 'react';

/** 马上跑一遍、以后每隔 ms 再跑：上一遍没完不叠着跑。页面藏起来就停，在路上的也不等了（慢线路上别白占着），回来马上补一遍。
 *  头一遍不管看不看得见：在后台打开的、在后台自己换到新版的（renew.ts），他一回来就摆着 */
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
      try { await latest.current(mine.signal); } finally { if (now === mine) { now = null; if (!document.hidden) timer = window.setTimeout(go, ms); } }
    };
    const turn = () => { if (document.hidden) halt(); else if (!now) void go(); };
    document.addEventListener('visibilitychange', turn);
    void go();
    return () => { document.removeEventListener('visibilitychange', turn); halt(); };
  }, [ms, on]);
}
