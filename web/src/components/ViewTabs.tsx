/** #1099 视图页签条：只占一行，放不下就横向滚动，最右出「更多」，里面列出没露全的页签；当前页签始终滚到看得见的地方。 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import { revealDelta } from '../view-tabs-scroll';

/** 只横向滚页签条本身，避免滚动页面。 */
function revealSelected(el: HTMLDivElement | null) {
  const selected = el?.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
  if (!el || !selected) return;
  const delta = revealDelta(el.getBoundingClientRect(), selected.getBoundingClientRect());
  if (delta) el.scrollLeft += delta;
}

export default function ViewTabs({ views, view, onPick, children }: { views: { key: string; title: string }[]; view: string; onPick: (key: string) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      setOver(el.scrollWidth > el.clientWidth + 1);
      revealSelected(el);
    };
    let live = true;
    const recheck = () => { if (live) check(); };
    check();
    const observer = new ResizeObserver(recheck);
    observer.observe(el);
    // 页签自己变宽（样式或字体晚到、标题变了）时页签条的尺寸不一定变，只看页签条就不会重算「放不下」：每个页签也看着。
    // CI 上换了字体栈以后撞过一次：「更多」没出来（#1603）
    for (const tab of Array.from(el.children)) observer.observe(tab);
    void document.fonts?.ready.then(recheck);
    return () => { live = false; observer.disconnect(); };
  }, [view, views]);
  // 打开「更多」时算哪些页签没露全
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    const tabs = [...el.querySelectorAll<HTMLElement>('[role=tab]')];
    const s = el.getBoundingClientRect();
    setHidden(views.filter((_, i) => { const t = tabs[i]; if (!t) return true; const r = t.getBoundingClientRect(); return r.left < s.left - 1 || r.right > s.right + 1; }).map((v) => v.key));
  };
  const items = views.filter((v) => hidden.includes(v.key)).map((v) => ({ key: v.key, label: <span data-testid="bench-page-tabs-more-item">{v.title}</span> }));
  return (
    <div className="wm-bp-tabbar">
      <div ref={ref} className="wm-bp-tabs" role="tablist" aria-label="视图" onScroll={() => { if (hidden.length) measure(); }}>{children}</div>
      {over ? (
        <Dropdown trigger={['click']} onOpenChange={(o) => { if (o) measure(); }}
          menu={{ items, selectedKeys: [view], onClick: ({ key }) => {
            if (key === view) revealSelected(ref.current);
            else onPick(key);
          } }}>
          <Button size="small" type="text" data-testid="bench-page-tabs-more">更多 <DownOutlined /></Button>
        </Dropdown>
      ) : null}
    </div>
  );
}
