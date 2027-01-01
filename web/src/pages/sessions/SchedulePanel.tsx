/**
 * 会话页「定时」：靠右打开的一格，看哪些在跑、哪些该跑没跑。从上往下：要看一眼的（该跑没跑、刚被停下，点「知道了」收走）；到点也送不到的；在用的，各台合在一起，照下次几点排；
 * 最下面每台一行，停着的、已结束的收在里头，点了才摊开。多半的定时是停着的，摆在前头就把在跑的挤没了。
 * 只看，不在这里开关，也不显示定时要说的那段话。说法、判断和排法在 web/src/schedule-view.ts。
 */
import type { ReactNode } from 'react';
import { App, Button } from 'antd';
import { ClockCircleOutlined, CloseOutlined, ReloadOutlined } from '@ant-design/icons';
import Sign from '../../components/Sign';
import { laidOut, noted, noticesOf, timerLine, type Notice, type Place, type Schedule, type Timed, type Timer } from '../../schedule-view';
import { clockOf, forget, withSeen, type Marks } from '../../sessions-view';
import { doneWithUndo } from '../../undo-message';
import type { TimersNow } from '../../use-schedules';

const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** 页头的「定时」：有要看一眼的，写着几条；晚了的是红的 */
export function ScheduleButton({ timers, marks, open, onToggle }: { timers: TimersNow; marks: Marks; open: boolean; onToggle: () => void }) {
  const notices = noticesOf(timers.all ?? [], marks.seen);
  return <Button icon={<ClockCircleOutlined />} type={open ? 'primary' : 'default'} ghost={open} aria-pressed={open} onClick={onToggle} className="wm-mp-toggle" data-testid="sessions-schedules-toggle">
    <span>定时</span>{notices.length > 0 && <span className="wm-mp-pill" data-tone={notices[0].kind === 'late' ? 'danger' : 'warn'} data-testid="schedules-badge">{notices.length}</span>}
  </Button>;
}

interface Acts { readonly picked?: string; readonly opens: (node: string, session: string) => (() => void) | undefined }
export default function SchedulePanel({ timers: { all: known, busy, again }, marks, change, onClose, ...acts }: Acts & { timers: TimersNow; marks: Marks; change: (to: (m: Marks) => Marks) => void; onClose: () => void }) {
  const { message } = App.useApp(), all = known ?? [], notices = noticesOf(all, marks.seen), { shut, on, places } = laidOut(all, new Set(notices.map((n) => n.key))), blind = all.filter((of) => !of.timers).length;
  const rows = (list: readonly Timer[]) => <ul>{list.map(({ of, s }) => <TimerRow key={`${of.node} ${s.id}`} of={of} s={s} where={of.where} {...acts} />)}</ul>;
  const told = (n: Notice) => { const it = noted(n); change((m) => withSeen(m, it)); doneWithUndo(message, '知道了，收起来了', () => change((m) => forget(m, it))); };
  return <aside className="wm-box wm-mp" aria-label="定时" data-testid="schedules">
    <header className="wm-mp-head">
      <h2>定时</h2>
      <div className="wm-mp-head-acts">
        <Button size="small" icon={<ReloadOutlined />} loading={busy} onClick={again} data-testid="schedules-refresh">刷新</Button>
        <Button size="small" icon={<CloseOutlined />} onClick={onClose} data-testid="schedules-close">关闭</Button>
      </div>
    </header>
    <div className="wm-ss-scroll">
      {notices.length > 0 && <Part name="要看一眼" n={notices.length} data-testid="schedules-notices">
        <ul>{notices.map((n) => <TimerRow key={n.key} of={n.of} s={n.s} where={n.of.where} fresh {...acts}><Button size="small" onClick={() => told(n)} data-testid="schedule-told">知道了</Button></TimerRow>)}</ul>
      </Part>}
      {shut.length > 0 && <Part name="到点也送不到" n={shut.length} data-testid="schedules-shut">{rows(shut)}</Part>}
      {blind < all.length && <Part name="在用的" n={on.length} more={blind ? `有 ${blind} 台看不到，见最下面` : on.length > 1 ? '下次几点近的在前' : undefined} data-testid="schedules-on">
        {on.length ? rows(on) : <p className="wm-ss-quiet">{notices.length + shut.length ? '除了上面的，没有别的在用的。' : '没有在用的定时。'}</p>}
      </Part>}
      {all.length > 0 && <Part name="各台机器" data-testid="schedules-places">{places.map((p) => <Machine key={p.of.node} {...p} {...acts} />)}</Part>}
      {!all.length && <p className="wm-ss-quiet" role="status">{known ? '还没有接通的机器。' : '正在读…'}</p>}
    </div>
  </aside>;
}

const Part = ({ name, n, more, children, ...rest }: { name: string; n?: number; more?: string; children: ReactNode; 'data-testid': string }) => <section aria-label={name} {...rest}>
  <div className="wm-ss-part"><h2>{name}{n !== undefined && <span className="wm-sec-n">{n}</span>}</h2>{more && <span className="wm-ss-quiet">{more}</span>}</div>
  {children}
</section>;

/** 一台收成一行：几条在用、几条停着；停着的、已结束的点了才摊开。没读成的、看不到的，写明为什么 */
function Machine({ of, on, shut, paused, ended, ...acts }: Acts & Place) {
  const { timers, problem, at, where } = of, more = timers ? timers.total - timers.schedules.length : 0, kept = [...paused, ...ended];
  const counts = [on && `${on} 条在用`, shut && `${shut} 条送不到`, paused.length && `${paused.length} 条停着`, ended.length && `${ended.length} 条已结束`].filter(Boolean).join('，'), head = <><b>{where}</b> <span className="wm-ss-quiet">{counts}</span></>;
  const notes = !timers ? [problem ?? '正在读…'] : [problem && at && `${problem}下面是 ${clockOf(at)} 读到的。`, !timers.total && !timers.unread && '没有设定时。',
    (more > 0 || timers.unread) && `${[more > 0 && `还有 ${more} 条没列出来`, timers.unread && `有 ${timers.unread} 条读不懂`].filter(Boolean).join('，')}，要去那台上看。`];
  return <section className="wm-tm-place" aria-label={where} data-testid="schedules-machine">
    {kept.length ? <details><summary>{head}</summary><ul>{kept.map((s) => <TimerRow key={s.id} of={of} s={s} {...acts} />)}</ul></details> : <div>{head}</div>}
    {notes.map((note) => note && <p key={note} className="wm-ss-quiet" role={timers || problem ? undefined : 'status'}>{note}</p>)}
  </section>;
}

/** 一条。送进的那个会话在清单里的，点一下就在中间打开它 */
function TimerRow({ of, s, where, fresh = false, picked, opens, children }: Acts & { of: Timed; s: Schedule; where?: string; fresh?: boolean; children?: ReactNode }) {
  const { sign, when, into } = timerLine(s, of.timers!.now, here, fresh), go = s.session ? opens(of.node, s.session) : undefined;
  const own = <><span className="wm-tm-name"><b>{s.title}</b>{sign && <Sign {...sign} />}</span><span className="wm-ss-said wm-tm-when">{when}</span><span className="wm-ss-quiet">{[where, into].filter(Boolean).join(' · ')}</span></>;
  return <li className="wm-state wm-state-card wm-tm-row" data-tone={sign?.tone ?? 'plain'} data-testid="schedule-row">
    {go ? <button type="button" className="wm-ss-row" aria-current={!!picked && picked === `${of.node} ${s.session}`} onClick={go}>{own}</button> : <div className="wm-ss-row">{own}</div>}
    {children}
  </li>;
}
