/** 全景上说完了他还没看的会话，和别的会话替他答了的几件，只有市场属主看得到。在等他的在上面那张单子里（TodoList.tsx）。
 *  说完了没看的一行一个，整行都能点，直接到那个会话。谁排在哪、那一句写什么，和「会话」页是同一份判断（web/src/sessions-view.ts）；在这里列出来不算看过，点进去才算。 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { App, Button } from 'antd';
import { answeredBy, sessionParams, movedAt, plain, signOf, toneOf, type Marks, type Row } from '../sessions-view';
import { letAskGo } from '../todo-send';
import type { handledOf } from '../todo-view';
import RelTime from './RelTime';
import { TalkWho } from './SessionOrigin';
import Sign from './Sign';
import { Card, placeOf } from './TodoList';

/** 替他答了的先摆这么几件 */
const DONE = 3;
/** 会话问他的、别的会话替他答了的：谁、怎么答的、答的是哪一件。答得不对，进去再说一句；点「知道了」、或者进去看过就退 */
export function HomeAnswered({ items, change }: { items: ReturnType<typeof handledOf>; change: (to: (m: Marks) => Marks) => void }) {
  const { message } = App.useApp(), navigate = useNavigate(), [all, setAll] = useState(false), shown = all ? items : items.slice(0, DONE);
  if (!items.length) return null;
  return <section aria-label="别的会话替你答了" data-testid="home-answered">
    <div className="wm-sec-h"><h3>别的会话替你答了</h3><span className="wm-sec-n">{items.length}</span></div>
    <ul className="wm-talks wm-todos">{shown.map(({ key, row, done }) => <li key={key} className="wm-state wm-state-card" data-tone={toneOf('unread')} data-testid="home-answered-item">
      <Card head={<TalkWho row={row} sign={<Sign {...signOf(row)} />} />} when={<RelTime value={new Date(done.at).toISOString()} />} title={answeredBy(done)}
        acts={<>
          <Button onClick={() => letAskGo(row, { ask: done.ask, at: done.askedAt }, change, message, '知道了，收起来了')} data-testid="answered-seen">知道了</Button>
          <Button href={placeOf(row)} onClick={(e) => { e.preventDefault(); navigate(placeOf(row)); }} data-testid="answered-go">去看</Button>
        </>}>
        <div className="wm-decision-lines"><span>问的是：{plain(done.ask)}</span></div>
      </Card>
    </li>)}</ul>
    {shown.length < items.length && <Button type="link" className="wm-more-link" onClick={() => setAll(true)} data-testid="home-answered-more">再看 {items.length - shown.length} 件</Button>}
  </section>;
}

/** max：最多列几个，其余到「会话」看 */
export default function HomeTalks({ rows, max }: { rows: readonly Row[]; max: number }) {
  if (!rows.length) return null;
  return <section aria-label="说完了你还没看的会话" data-testid="home-talks-unread">
    <div className="wm-sec-h"><h3>说完了你还没看的会话</h3><span className="wm-sec-n">{rows.length}</span><Link to="/sessions" className="wm-sec-more">全部 →</Link></div>
    <ul className="wm-talks">{rows.slice(0, max).map((r) => {
      const at = movedAt(r);
      return <li key={r.key} className="wm-state wm-state-card" data-tone={toneOf('unread')}><Link to={`/sessions?${new URLSearchParams(sessionParams(r))}`} className="wm-talk" data-testid="home-talk">
        <TalkWho row={r} />
        <span className="wm-talk-said">{plain(r.said?.text ?? '')}</span>
        <span className="wm-talk-at">{at ? <RelTime value={new Date(at).toISOString()} /> : null}</span>
        <span className="wm-talk-go">去看</span>
      </Link></li>;
    })}</ul>
    {rows.length > max && <Link to="/sessions" className="wm-more-link" data-testid="home-more-unread">还有 {rows.length - max} 个，到「会话」看全部 →</Link>}
  </section>;
}
