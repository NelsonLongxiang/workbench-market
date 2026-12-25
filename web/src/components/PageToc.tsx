/** #1099 块锚点、本页目录、复制本块链接、回到顶部（数据视图页和报告页共用）。滚动的是页面里的 .wm-bp-body，不是整个窗口。 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Button, Dropdown, Typography } from 'antd';
import { CheckOutlined, DownOutlined, LinkOutlined, VerticalAlignTopOutlined } from '@ant-design/icons';
import { activeTocKey, anchorFromHash, anchorUrl, showBackToTop, type TocEntry } from '../page-toc-view';

/** 块的外框从这里拿自己的锚点（数据视图里由 jr/registry.tsx 按块给；驾驶舱面板不给） */
export const BlockAnchorContext = createContext<string | null>(null);
export const useBlockAnchor = () => useContext(BlockAnchorContext);

const scrollerOf = (el: Element | null): HTMLElement | null => (el?.closest('.wm-bp-body') as HTMLElement | null) ?? null;
function anchorElement(key: string): HTMLElement | null {
  const el = document.getElementById(key);
  return el?.dataset.anchor === key ? el : null;
}
const FLASH_MS = 1800;
function flash(el: HTMLElement) {
  el.classList.remove('wm-anchor-flash'); void el.offsetWidth; el.classList.add('wm-anchor-flash');
  window.setTimeout(() => el.classList.remove('wm-anchor-flash'), FLASH_MS);
}

/** 打开带 #<块键> 的地址：内容画好以后定位到那一块并短暂高亮。同一个地址只跳一次（后台刷新不再拉回去） */
export function useAnchorJump(ready: boolean, scope: string) {
  const { hash } = useLocation();
  const done = useRef('');
  useEffect(() => {
    const key = anchorFromHash(hash);
    if (!ready || !key || done.current === `${scope}#${key}`) return;
    const r = requestAnimationFrame(() => {
      const el = anchorElement(key);
      if (!el) return;
      done.current = `${scope}#${key}`;
      el.scrollIntoView({ block: 'start' });
      flash(el);
    });
    return () => cancelAnimationFrame(r);
  }, [ready, hash, scope]);
}

/** 块标题旁的「复制本块链接」。地址等点的时候再拼：那时筛的是什么，链接里就带什么。
 *  复制用 antd 的：按 http 访问时浏览器不给 navigator.clipboard，它走的那条路两种都行 */
export const CopyAnchorButton = ({ anchor }: { anchor: string }) => (
  <Typography.Text className="wm-anchor-copy" data-testid="copy-anchor" data-anchor={anchor} copyable={{
    text: () => anchorUrl(window.location.origin, window.location.pathname, window.location.search, anchor),
    icon: [<LinkOutlined key="copy" />, <CheckOutlined key="copied" />], tooltips: ['复制本块链接', '已复制这一块的链接'],
  }} />
);

/** 滚动区里现在看到的是哪一块 */
function seenIn(sc: HTMLElement, entries: TocEntry[]): string | null {
  const base = sc.getBoundingClientRect().top;
  const tops = entries.flatMap((e) => { const el = anchorElement(e.key); return el ? [{ key: e.key, top: el.getBoundingClientRect().top - base }] : []; });
  return activeTocKey(tops, 80, sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2 && sc.scrollTop > 0, sc.clientHeight, anchorFromHash(window.location.hash));
}
/** 平滑滚到那一块，闪一下，地址里的 # 换成它 */
function goTo(key: string) {
  const el = anchorElement(key);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}#${encodeURIComponent(key)}`);
  flash(el);
}

/** 数据视图的本页目录：顶栏上一个按钮，点开选一块跳过去，宽度都留给内容（属主 2026-12-25「我发现视图没有把宽度完全展开」）。打开时标出正看着哪一块 */
export function TocMenu({ entries }: { entries: TocEntry[] }) {
  const [seen, setSeen] = useState<string | null>(null);
  if (!entries.length) return null;
  return <Dropdown trigger={['click']} placement="bottomRight" rootClassName="wm-toc-menu" onOpenChange={(open) => { const sc = scrollerOf(anchorElement(entries[0].key)); if (open && sc) setSeen(seenIn(sc, entries)); }}
    menu={{ selectable: true, selectedKeys: seen ? [seen] : [], onClick: ({ key }) => goTo(key), items: entries.map((e) => ({ key: e.key, title: e.title, label: <span data-testid="page-toc-item">{e.title}</span> })) }}>
    <Button type="text" size="small" data-testid="page-toc">本页目录 <DownOutlined /></Button>
  </Dropdown>;
}

/** 报告的本页目录：正文右侧一列，随滚动区固定，滚动时高亮当前所在的一节 */
export function PageToc({ entries }: { entries: TocEntry[] }) {
  const ref = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string | null>(entries[0]?.key ?? null);
  const keys = entries.map((e) => e.key).join('|');
  useEffect(() => {
    const sc = scrollerOf(ref.current);
    if (!sc) return;
    const spy = () => setActive(seenIn(sc, entries));
    spy();
    sc.addEventListener('scroll', spy, { passive: true });
    return () => sc.removeEventListener('scroll', spy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
  return (
    <nav ref={ref} className="wm-toc" aria-label="本页目录" data-testid="page-toc">
      <div className="wm-toc-title">本页目录</div>
      <ul>
        {entries.map((e) => (
          <li key={e.key} className={`wm-toc-l${Math.min(e.level, 3)}`}>
            <a href={`#${encodeURIComponent(e.key)}`} aria-current={active === e.key ? 'true' : undefined} className={active === e.key ? 'on' : undefined}
              onClick={(ev) => { ev.preventDefault(); goTo(e.key); setActive(e.key); }} data-key={e.key}>{e.title}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** 回到顶部：滚过一屏出现。挂在滚动区里的任一处 */
export function BackToTop() {
  const ref = useRef<HTMLSpanElement>(null);
  const [show, setShow] = useState(false);
  useEffect(() => {
    const sc = scrollerOf(ref.current);
    if (!sc) return;
    const on = () => setShow(showBackToTop(sc.scrollTop, sc.clientHeight));
    on(); sc.addEventListener('scroll', on, { passive: true });
    return () => sc.removeEventListener('scroll', on);
  }, []);
  return (
    <span ref={ref}>
      {show ? <Button className="wm-back-top" shape="circle" icon={<VerticalAlignTopOutlined />} aria-label="回到顶部" title="回到顶部"
        onClick={() => scrollerOf(ref.current)?.scrollTo({ top: 0, behavior: 'smooth' })} data-testid="back-to-top" /> : null}
    </span>
  );
}

/** 报告：正文自己限宽，目录贴着正文放在右边；没有目录条目时原样只放正文 */
export function TocLayout({ entries, children }: { entries: TocEntry[]; children: React.ReactNode }) {
  if (!entries.length) return <>{children}</>;
  return <div className="wm-toc-layout"><div className="wm-toc-main">{children}</div><PageToc entries={entries} /></div>;
}
