/** 「重置」的小窗：现在能不能重置、会动到什么，排着没读的话放回去还是撤掉，点了以后到哪一步了，没放回去的是哪几样。怎么看、怎么开始、每一样怎么写在 web/src/session-reset.ts。
 *  点下去以后关掉小窗、换一个会话，那台照样办：没落下什么的，说一声就收走；有没放回去的、没办成的，再摆出来 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { App, Button, Modal, Skeleton } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import RelTime from './RelTime';
import { pause, sessionChannel } from '../node-session';
import { byHand } from '../seat-session';
import { clean, factsOf, lookReset, partOf, runReset, stepText, underWay, watchReset, wentHow, whyNot, type Ended, type Look, type Missing, type Step } from '../session-reset';
import { needsOf, type Row } from '../sessions-view';

type View = { at: 'looking'; text?: string } | { at: 'seen'; look: Look; note?: string } | { at: 'no'; text: string; open?: true } | { at: 'running'; step?: Step } | { at: 'ended'; end: Ended };

/** 没放回去的一样一张卡：原来是什么；能再说一遍的放进输入框，由他自己点「发出」 */
function Parts({ missing, onPut }: { missing: readonly Missing[]; onPut: (words: string) => void }) {
  const [put, setPut] = useState<readonly number[]>([]);
  return <ul className="wm-hands">{missing.map((m, i) => {
    const part = partOf(m), done = put.includes(i);
    return <li key={i} className="wm-state wm-state-card" data-tone="waiting" data-testid="reset-missing">
      <div><b>{part.name}</b><span className="wm-reset-was">{part.text}</span></div>
      {part.put ? <Button size="small" disabled={done} onClick={() => { setPut([...put, i]); onPut(part.put!); }}>{done ? '放好了' : '放进输入框'}</Button> : <span>{part.how}</span>}
    </li>;
  })}</ul>;
}

/** n：又点了一次「重置」，把收起来的小窗再摆出来；onGone：没有要看的了；onOpenHands：这台还没开通，或者收回了；onStopped：停下了它这一轮；onReset：记录动过了，窗口和清单马上再读一遍；onPut：放进它的输入框；there：「在 DSH 打开」那个按钮，从这里重置不了的，到那边去 */
export default function ResetSession({ row, n, there, onGone, onOpenHands, onStopped, onReset, onPut }: { row: Row; n: number; there?: ReactNode; onGone: () => void; onOpenHands: () => void; onStopped: () => void; onReset: () => void; onPut: (words: string) => void }) {
  const { message } = App.useApp(), { node, id } = row;
  const [view, setView] = useState<View>({ at: 'looking' }), [away, setAway] = useState(false), quit = useRef<AbortSignal>(undefined);
  const onStep = (step: Step) => setView({ at: 'running', step });
  /** 看一眼现在能不能重置。刚停下的，那台还要收一会儿尾：在忙的多看几次 */
  const look = async (note?: string, tries = 1): Promise<void> => {
    const signal = quit.current!;
    setView((was) => (was.at === 'looking' ? was : { at: 'looking' }));
    let r = await lookReset(node, id, signal);
    for (; --tries && r.ok && !r.look.can && r.look.code === 'busy' && !signal.aborted; r = await lookReset(node, id, signal)) await pause(1_000, signal);
    if (signal.aborted) return;
    const on = r.ok && underWay(r.look);
    if (on) return follow(watchReset(node, id, on.operation, undefined, signal, onStep), on.step);
    setView(!r.ok ? { at: 'no', text: r.text, open: r.open } : { at: 'seen', look: r.look, note });
  };
  const follow = async (going: Promise<Ended>, step?: Step): Promise<void> => {
    const signal = quit.current!;
    setView({ at: 'running', step });
    const end = await going;
    if (signal.aborted) return;
    if (end.state === 'refused') return look(end.text);
    onReset();
    if (clean(end)) { void message.success(end.text, 6); return onGone(); }
    setAway(false);
    setView({ at: 'ended', end });
  };
  const stop = async () => {
    const signal = quit.current!;
    setView({ at: 'looking', text: '正在停下这一轮。' });
    const r = await sessionChannel(node, id).act({ action: 'stop' }, signal);
    if (signal.aborted) return;
    if (!r.ok) return setView({ at: 'no', text: r.text });
    onStopped();
    return look(undefined, 6);
  };
  useEffect(() => { const ac = new AbortController(); quit.current = ac.signal; void look(); return () => ac.abort(); }, []);
  useEffect(() => { setAway(false); }, [n]);

  const working = row.state === 'working' || !!row.permits?.length, seen = view.at === 'seen' ? view.look : undefined, able = seen?.can ? seen : undefined;
  const go = (queue?: 'keep' | 'drop') => { if (able) void follow(runReset(node, id, able, queue, byHand(true), quit.current!, onStep)); };
  /** 它用平常的话问过、他还没答的：清空以后就不再列了 */
  const asks = !!row.older?.length || needsOf(row).some(({ kind }) => kind === 'asks');
  const again = <Button onClick={() => void look()} data-testid="reset-again">再看一次</Button>;
  const card = (tone: string, text: ReactNode, more?: ReactNode) => <div className="wm-state wm-state-card wm-reset-note" data-tone={tone}><span>{text}</span>{more}</div>;
  const over = view.at === 'running' || view.at === 'ended', close = () => (view.at === 'running' ? setAway(true) : onGone());
  const body = () => {
    switch (view.at) {
      case 'looking': return <><p role="status" className="wm-ss-quiet">{view.text ?? '正在看它能不能重置。它睡着的话，那台要把整份记录读一遍，大的要几十秒。'}</p><Skeleton active title={false} paragraph={{ rows: 3 }} /></>;
      case 'no': return card('broken', view.text, view.open ? <Button type="primary" onClick={onOpenHands} data-testid="reset-open-hands">开通重置会话</Button> : again);
      case 'running': return <p role="status" data-testid="reset-step"><LoadingOutlined /> {stepText(view.step)}。<span className="wm-ss-quiet">关掉这个小窗，那台也会接着办。</span></p>;
      case 'ended': return <>{card(view.end.state === 'done' ? 'waiting' : 'broken', view.end.text, view.end.state === 'done' ? null : <>{view.end.twice && there}{again}</>)}<Parts missing={view.end.last?.missing ?? []} onPut={onPut} /></>;
    }
    if (!able) return card('waiting', whyNot(view.look as Extract<Look, { can: false }>, working), <>{seen?.can === false && seen.code === 'schedules' ? there : working && row.can.includes('stop') && <Button onClick={() => void stop()} data-testid="reset-stop">停下这一轮</Button>}{again}</>);
    const { queued, stopped, last } = able;
    return <>
      {view.note && card('broken', view.note)}
      <dl className="wm-reset-facts">{factsOf(able).map(([name, text]) => [<dt key={name}>{name}</dt>, <dd key={`${name} text`}>{text}</dd>])}</dl>
      {stopped && <p>它是停着的，重置以后也先歇着，等你说下一句。</p>}
      {asks && card('waiting', '它问你的，还有没答的。先答了再重置：清空以后，这里就不再列了。')}
      {queued > 0 && card('waiting', `它还有 ${queued} 句排着没读。放回去还是撤掉，点下面的按钮定；工单里的话不会撤，照样放回去。`)}
      {!!last?.missing.length && <>{card('waiting', `上一次重置有 ${last.missing.length} 样没放回去。这次一重置，这里就不再列了：`)}<Parts missing={last.missing} onPut={onPut} /></>}
      {last?.ended_at && <p className="wm-ss-quiet">上一次从这里重置：<RelTime value={new Date(last.ended_at).toISOString()} />，{wentHow(last)}</p>}
    </>;
  };
  return <Modal open={!away} title={`重置「${row.name}」`} width={600} onCancel={close} data-testid="reset-session" footer={<div className="wm-reset-foot">
    {!over && <Button onClick={close}>先不重置</Button>}
    <span>{over ? <Button type={view.at === 'ended' ? 'primary' : 'default'} onClick={close}>{view.at === 'ended' ? '知道了' : '关掉'}</Button> : <>
      {able && able.queued > 0 && <Button onClick={() => go('drop')} data-testid="reset-go-drop">重置，{able.queued} 句撤掉</Button>}
      <Button type="primary" disabled={!able} onClick={() => go(able?.queued ? 'keep' : undefined)} data-testid="reset-go">{able?.queued ? `重置，${able.queued} 句放回去` : '重置'}</Button>
    </>}</span>
  </div>}>{body()}</Modal>;
}
