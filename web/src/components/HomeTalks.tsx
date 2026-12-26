/** 全景上的会话，只有市场属主看得到：在等他的、说完了他还没看的。一行一个，整行都能点，直接到那个会话。
 *  谁排在哪、那一句写什么，和「会话」页是同一份判断（web/src/sessions-view.ts）；在这里列出来不算看过，点进去才算。 */
import { Link } from 'react-router-dom';
import { leftText } from '../choice-view';
import { choosing, homeGo, homeLine, movedAt, type Row } from '../sessions-view';
import RelTime from './RelTime';

/** 让他选的写还剩几分钟，别的写几时 */
function When({ row }: { row: Row }) {
  const choice = choosing(row), at = movedAt(row);
  return <span className="wm-talk-at">{choice?.until && !choice.over ? leftText(choice.until) : at ? <RelTime value={new Date(at).toISOString()} /> : null}</span>;
}

/** max：最多列几个，其余到「会话」看；lead：第一个就是整页最先要办的，带主按钮 */
export default function HomeTalks({ part, title, rows, max, lead = false }: { part: 'waiting' | 'unread'; title: string; rows: readonly Row[]; max: number; lead?: boolean }) {
  if (!rows.length || max <= 0) return null;
  return <section aria-label={title} data-testid={`home-talks-${part}`}>
    <div className="wm-sec-h"><h3>{title}</h3><span className="wm-sec-n">{rows.length}</span><Link to="/sessions" className="wm-sec-more">全部 →</Link></div>
    <ul className="wm-talks">{rows.slice(0, max).map((r, i) => <li key={r.key}>
      <Link to={`/sessions?${new URLSearchParams({ node: r.node, s: r.id })}`} className="wm-talk" data-testid="home-talk">
        <span className="wm-talk-who" title={`${r.name} · ${r.place}`}><b>{r.name}</b><span>{r.where}</span></span>
        <span className={part === 'waiting' ? 'wm-talk-said ask' : 'wm-talk-said'}>{homeLine(r)}</span>
        <When row={r} />
        <span className={lead && i === 0 ? 'wm-go-btn' : 'wm-talk-go'}>{homeGo(r)}</span>
      </Link>
    </li>)}</ul>
    {rows.length > max && <Link to="/sessions" className="wm-more-link" data-testid={`home-more-${part}`}>还有 {rows.length - max} 个，到「会话」看全部 →</Link>}
  </section>;
}
