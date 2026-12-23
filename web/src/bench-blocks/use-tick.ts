/** 「3 分钟前」、甘特图上今天那条线都要按现在算：页面开着不动，数据没变，时间也在走。每隔 ms 毫秒让组件重画一次；on 是 false 就不计时 */
import { startTransition, useEffect, useState } from 'react';

export function useTick(ms: number, on = true): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => startTransition(() => setN((x) => x + 1)), ms);
    return () => clearInterval(t);
  }, [ms, on]);
  return n;
}
