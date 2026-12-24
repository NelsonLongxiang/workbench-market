/** 全景的「最近打开」那一行，和打开一个台时记一笔。存在本机浏览器里，读写失败都不出声：少一条捷径，不挡人干活。 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAuthMe } from '../api';
import { RECENT_KEY, parseRecent, recentText, withRecent, withoutRecent, type RecentItem } from '../recent-view';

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

/** 一条也没有就不占地方 */
export default function RecentRow() {
  const [items, setItems] = useState<RecentItem[]>([]);
  useEffect(() => {
    let live = true;
    void whoNow().then((who) => { if (live) setItems(read(who)); });
    return () => { live = false; };
  }, []);
  if (items.length === 0) return null;
  return (
    <nav className="wm-recent" aria-label="最近打开" data-testid="home-recent">
      <span className="wm-recent-h">最近打开</span>
      {items.map((x) => (
        <Link key={x.path} to={x.path} className="wm-view wm-recent-i" title={x.view ? `${x.name} · ${x.view}` : x.name} data-testid="home-recent-item">
          <span>{x.name}</span>{x.view && <small>{x.view}</small>}
        </Link>
      ))}
    </nav>
  );
}
