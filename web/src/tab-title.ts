/** 浏览器标签上的名字：先写具体的那一个，再写它在哪一页，最后写市场。标签一窄就从右边截，留在左边的得是能分清的那部分。
 *  带外壳的页面都经 WmPage 用它；全屏打开的应用用卡片名，数据视图和报告页自己写（写的是视图名、台名）。 */
import { useEffect } from 'react';

const MARKET = '工作台市场';

/** 只收文字：页面名、详情名可以是带图标的元素，那种跳过；「…」是还没读到名字；和前面一样的只留一份（事项详情的页面名和详情名是同一个） */
export function tabTitle(parts: readonly unknown[]): string {
  const out: string[] = [];
  for (const p of [...parts, MARKET]) {
    const t = typeof p === 'string' || typeof p === 'number' ? String(p).trim() : '';
    if (t && t !== '…' && !out.includes(t)) out.push(t);
  }
  return out.join(' · ');
}

export function useTabTitle(title: string): void {
  useEffect(() => { document.title = title; }, [title]);
}
