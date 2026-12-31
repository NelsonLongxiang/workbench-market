/** 全景上要看一眼的定时，只有市场属主看得到：该跑没跑的、刚被停下的。一件只说一次，点「知道了」收走；要看全部，到「会话」页的「定时」。怎么算在 web/src/schedule-view.ts */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { App, Button } from 'antd';
import { noted, timerLine, type Notice } from '../schedule-view';
import { forget, withSeen, type Marks } from '../sessions-view';
import { doneWithUndo } from '../undo-message';
import Sign from './Sign';
import { HarnessLabel } from './SessionOrigin';
import { ago, Card } from './TodoCard';

const here = Intl.DateTimeFormat().resolvedOptions().timeZone, SHOWN = 3;
/** 打开「会话」页，右边是「定时」 */
const PLACE = '/sessions?timers=1';
export default function HomeTimers({ items, change }: { items: readonly Notice[]; change: (to: (m: Marks) => Marks) => void }) {
  const { message } = App.useApp(), navigate = useNavigate(), [all, setAll] = useState(false), shown = all ? items : items.slice(0, SHOWN);
  if (!items.length) return null;
  return <section aria-label="要看一眼的定时" data-testid="home-timers">
    <div className="wm-sec-h"><h3>要看一眼的定时</h3><span className="wm-sec-n">{items.length}</span></div>
    <ul className="wm-talks wm-todos">{shown.map((n) => {
      const { sign, when, into } = timerLine(n.s, n.of.timers!.now, here, true), it = noted(n);
      return <li key={n.key} className="wm-state wm-state-card" data-tone={sign!.tone} data-testid="home-timer">
        <Card head={<span className="wm-talk-who"><Sign {...sign!} /><HarnessLabel source="dsh" /><span className="wm-ss-quiet">{n.of.where}</span></span>} when={ago(n.at)} title={`${n.s.title}：${n.kind === 'late' ? '该跑没跑' : '停下了'}`}
          acts={<>
            <Button onClick={() => { change((m) => withSeen(m, it)); doneWithUndo(message, '知道了，收起来了', () => change((m) => forget(m, it))); }} data-testid="home-timer-told">知道了</Button>
            <Button href={PLACE} onClick={(e) => { e.preventDefault(); navigate(PLACE); }} data-testid="home-timer-go">去看</Button>
          </>}>
          <div className="wm-decision-lines"><span>{when}</span><span>{into}</span></div>
        </Card>
      </li>;
    })}</ul>
    {shown.length < items.length && <Button type="link" className="wm-more-link" onClick={() => setAll(true)} data-testid="home-timers-more">再看 {items.length - shown.length} 条</Button>}
  </section>;
}
