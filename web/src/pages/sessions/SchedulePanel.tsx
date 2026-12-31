/**
 * 会话页「定时」：靠右打开的一格。各台机器上设了哪些定时，多久跑一次、上次下次几点、送进哪个会话；该跑没跑的、刚被停下的在最上面，点「知道了」收走。
 * 只看，不在这里开关，也不显示定时要说的那段话。说法和判断在 web/src/schedule-view.ts。
 */
import type { ReactNode } from 'react';
import { App, Button } from 'antd';
import { ClockCircleOutlined, CloseOutlined, ReloadOutlined } from '@ant-design/icons';
import Sign from '../../components/Sign';
import { inTurn, noted, noticesOf, timerLine, type Notice, type Schedule, type Timed } from '../../schedule-view';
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
  const { message } = App.useApp(), all = known ?? [], notices = noticesOf(all, marks.seen), fresh = new Set(notices.map((n) => n.key));
  const total = all.reduce((n, of) => n + (of.timers?.total ?? 0), 0);
  const told = (n: Notice) => { const it = noted(n); change((m) => withSeen(m, it)); doneWithUndo(message, '知道了，收起来了', () => change((m) => forget(m, it))); };
  return <aside className="wm-box wm-mp" aria-label="定时" data-testid="schedules">
    <header className="wm-mp-head">
      <h2>定时{total > 0 && <span className="wm-sec-n">{total}</span>}</h2>
      <div className="wm-mp-head-acts">
        <Button size="small" icon={<ReloadOutlined />} loading={busy} onClick={again} data-testid="schedules-refresh">刷新</Button>
        <Button size="small" icon={<CloseOutlined />} onClick={onClose} data-testid="schedules-close">关闭</Button>
      </div>
    </header>
    <div className="wm-ss-scroll">
      {notices.length > 0 && <Part name="要看一眼" n={notices.length} data-testid="schedules-notices">
        <ul>{notices.map((n) => <TimerRow key={n.key} of={n.of} s={n.s} where={n.of.where} fresh {...acts}><Button size="small" onClick={() => told(n)} data-testid="schedule-told">知道了</Button></TimerRow>)}</ul>
      </Part>}
      {all.map((of) => <Machine key={of.node} of={of} fresh={fresh} {...acts} />)}
      {!all.length && <p className="wm-ss-quiet" role="status">{known ? '还没有接通的机器。' : '正在读…'}</p>}
    </div>
  </aside>;
}

const Part = ({ name, n, more, children, ...rest }: { name: string; n?: number; more?: string; children: ReactNode; 'data-testid': string }) => <section aria-label={name} {...rest}>
  <div className="wm-ss-part"><h2>{name}{n !== undefined && <span className="wm-sec-n">{n}</span>}</h2>{more && <span className="wm-ss-quiet">{more}</span>}</div>
  {children}
</section>;

/** 一台：在用的、停着的，到头了的折起来。在「要看一眼」里摆着的，这里不再摆一遍 */
function Machine({ of, fresh, ...acts }: Acts & { of: Timed; fresh: ReadonlySet<string> }) {
  const { timers, problem, at } = of;
  if (!timers) return <Part name={of.where} data-testid="schedules-machine"><p className="wm-ss-quiet" role={problem ? undefined : 'status'}>{problem ?? '正在读…'}</p></Part>;
  const { on, paused, ended } = inTurn(timers.schedules, timers.now), rest = timers.total - timers.schedules.length, up = (s: Schedule) => fresh.has(`timer ${of.node} ${s.id}`), rows = (list: readonly Schedule[]) => list.filter((s) => !up(s)).map((s) => <TimerRow key={s.id} of={of} s={s} {...acts} />);
  return <Part name={of.where} n={timers.total} more={[on.length && `${on.length} 条在用`, paused.length && `${paused.length} 条停着`].filter(Boolean).join('，')} data-testid="schedules-machine">
    {problem && at && <p className="wm-ss-quiet" role="status">{problem}下面是 {clockOf(at)} 读到的。</p>}
    {!timers.total && !timers.unread && <p className="wm-ss-quiet">没有设定时。</p>}
    <ul>{rows([...on, ...paused])}</ul>
    {ended.length > 0 && <details><summary className="wm-ss-part">已结束的 {ended.length} 条</summary><ul>{rows(ended)}</ul></details>}
    {(rest > 0 || !!timers.unread) && <p className="wm-ss-quiet">{[rest > 0 && `还有 ${rest} 条没列出来`, timers.unread && `有 ${timers.unread} 条读不懂`].filter(Boolean).join('，')}，要去那台上看。</p>}
  </Part>;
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
