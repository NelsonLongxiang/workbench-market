/** 从网页上开的会话，动手前停下来问的一步。它没有自己的窗口，只能在这里批：要跑的命令、要改的内容原样摆全，点一个回答它就往下做。
 *  写什么、几个回答怎么排在 web/src/permit-view.ts，答了以后怎么说在 web/src/session-open.ts */
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Button, Popconfirm } from 'antd';
import { answersOf, namedIn, permitTitle, shown, type Answer, type Permit } from '../permit-view';
import { answerPermit } from '../session-open';
import { Doing, useByHand } from './ByHand';

/** 点了以后它多半一两秒就往下做，清单跟着收走这一张。过了这么久还在的，把按钮还给他 */
const PATIENCE = 30_000;
const marked = (text: string, sign: string) => shown(text).replace(/^/gm, `${sign} `);

/** lead：最上面那一张，最该点的画成主按钮；onTaken：答上了，或者这一步已经过去了，清单该再读一遍 */
export default function PermitCard({ permit, node, session, when, lead, onTaken }: { permit: Permit; node: string; session: string; when: ReactNode; lead: boolean; onTaken: () => void }) {
  const by = useByHand(), [done, setDone] = useState(''), { command, changes = [], cut } = permit, says = namedIn(permit);
  useEffect(() => { if (!done) return; const timer = setTimeout(() => setDone(''), PATIENCE); return () => clearTimeout(timer); }, [done]);
  const answer = (a: Answer) => by.run('', async (hand, signal, waits) => {
    const r = await answerPermit(node, session, permit.key, a.key, hand, signal, waits);
    if (signal.aborted) return undefined;
    if (r.ok) setDone(a.text);
    if (r.ok || r.gone) onTaken();
    return r.ok ? undefined : r.text;
  });
  const button = (a: Answer) => {
    const off = by.busy || !!done, how = { disabled: off, 'data-testid': 'permit-answer', 'data-yes': a.yes };
    // 以后都不再问的，先说清楚管到哪
    return a.lasting ? <Popconfirm key={a.key} title={a.yes ? '以后同样的都让它做，不再问你' : '以后同样的都不让它做，不再问你'} description={a.says && `那边写的是：${a.says}`} styles={{ root: { maxWidth: 420 } }} okText={a.text} cancelText="先不" onConfirm={() => { void answer(a); }}><Button {...how}>{a.text}</Button></Popconfirm>
      : <Button key={a.key} {...how} type={lead && a.yes ? 'primary' : 'default'} title={a.says} onClick={() => { void answer(a); }}>{a.text}</Button>;
  };
  return <div className="wm-decision wm-permit" data-testid="session-permit">
    <div className="wm-decision-title">{permitTitle(permit)} {when}</div>
    <div className="wm-decision-actions">{answersOf(permit).map(button)}</div>
    {(done || by.now) && <div className="wm-permit-state">{done ? <span role="status" className="wm-ss-quiet" data-testid="by-hand-doing">点了「{done}」，等它接着做。</span> : <Doing by={by} at="">正在答…</Doing>}</div>}
    {says && <div className="wm-permit-say">{says}</div>}
    {command && <pre data-testid="permit-command">{shown(command)}</pre>}
    {changes.map((c, i) => <Fragment key={i}>
      <div className="wm-permit-say">{c.before ? '改' : '新写'} {shown(c.path)}</div>
      <pre data-testid="permit-change">{c.before && <del>{marked(c.before, '−')}</del>}{c.after && <ins>{marked(c.after, '+')}</ins>}</pre>
      {c.cut && <div className="wm-ss-quiet">这一处太长，那台只给了前面一部分。</div>}
    </Fragment>)}
    {cut && <div className="wm-ss-quiet" data-testid="permit-cut">太长，那台只给了前面一部分。拿不准就先点「不行」，叫它拆开来做。</div>}
  </div>;
}
