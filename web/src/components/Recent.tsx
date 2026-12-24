/** 全景的「接着用」，和打开一个台时记一笔。存在本机浏览器里，读写失败都不出声：少一条捷径，不挡人干活。 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAuthMe } from '../api';
import { RECENT_BESIDE, RECENT_KEY, parseRecent, recentText, withRecent, withoutRecent, type RecentItem } from '../recent-view';
import RelTime from './RelTime';

/** 没登录是空串：不记，也不显示 */
const whoNow = async (): Promise<string> => { const m = await getAuthMe(); return m?.authenticated ? m.login ?? '' : ''; };
const read = (who: string): RecentItem[] => { try { return parseRecent(localStorage.getItem(RECENT_KEY), who); } catch { return []; } };

/** 打开了一个台：放进打开成功的那段画面里，记一笔；不给 label 是打不开（不在了、不让看），从里面拿掉。不画东西 */
export function RecentMark({ path, label = '', view = '' }: { path: string; label?: string; view?: string }) {
  useEffect(() => {
    void whoNow().then((who) => {
      if (!who) return;
      const list = label ? withRecent(read(who), { path, name: label, view, at: Date.now() }) : withoutRecent(read(who), path);
      try { localStorage.setItem(RECENT_KEY, recentText(who, list)); } catch { /* 存不了就没有这条捷径 */ }
    });
  }, [path, label, view]);
  return null;
}

/** 这个人开过的台，刚开的在前；null＝还在问是谁 */
export function useRecent(): RecentItem[] | null {
  const [items, setItems] = useState<RecentItem[] | null>(null);
  useEffect(() => {
    let live = true;
    void whoNow().then((who) => { if (live) setItems(read(who)); }, () => { if (live) setItems([]); });
    return () => { live = false; };
  }, []);
  return items;
}

/** 一个台一格，整格都能点；名字写全，不截断 */
function Bench({ item, lead = false }: { item: RecentItem; lead?: boolean }) {
  return <Link to={item.path} className={lead ? 'wm-go wm-go-lead' : 'wm-go'} data-testid="home-recent-item">
    <b>{item.name}</b>
    <span className="wm-go-at">{item.view && <span>停在「{item.view}」</span>}<RelTime value={new Date(item.at).toISOString()} suffix="打开过" /></span>
    {lead && <span className="wm-go-btn">接着用</span>}
  </Link>;
}

/** 「接着用」：眼下没有等着拍板的，最近那一个放大、带主按钮，下面再列六个；有事等着时（beside）只在后面列三个。
 *  一条也没有：beside 时不占地方，否则说一句去哪儿选 */
export default function ContinueWith({ items, beside = false }: { items: RecentItem[]; beside?: boolean }) {
  if (items.length === 0) {
    if (beside) return null;
    return <div className="wm-home-box wm-go-none" data-testid="home-start">
      <span>还没有打开过台。选一个常用的，下次在这里点一下就回来。</span>
      <Link to="/market" className="wm-go-btn" data-testid="home-empty-market">去工作台市场，选一个台</Link>
    </div>;
  }
  const [first, ...rest] = items;
  return <nav className="wm-continue" aria-label="接着用" data-testid="home-recent">
    <div className="wm-sec-h"><h3>接着用</h3><Link to="/market" className="wm-sec-more">找别的台 →</Link></div>
    {!beside && <Bench item={first} lead />}
    <div className="wm-go-grid">{(beside ? items.slice(0, RECENT_BESIDE) : rest).map((x) => <Bench key={x.path} item={x} />)}</div>
  </nav>;
}
