/**
 * 「聊天室」里的一句句：谁说给谁、走到哪了、哪一句是回执、等谁定；每一轮都能点「看它怎么做的」，右边翻到那里。怎么算、写什么字在 web/src/room-view.ts。
 * 人打的字照原样摆；智能体写的按它的写法排版，只当文字显示，里面的链接和按钮都不算数。
 */
import { memo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from 'antd';
import { CheckOutlined, CloseOutlined, CommentOutlined, DesktopOutlined, EyeOutlined, UndoOutlined } from '@ant-design/icons';
import { matterOf, mattersIn, type Reply } from '../../../server/src/closing-words';
import type { Spot } from '../cordis-shell/seat-conversation/sessions';
import { answered, headOf, idOf, quoteHead, spotOf, takesBack, undelivered, waitText, wayOf, whoText, type Act, type Answer, type Member, type Said, type Who } from '../room-view';
import { whyNot } from '../rooms-api';
import { clockOf, HARNESS_ORDER } from '../sessions-view';
import { replyText } from '../todo-view';
import { Doing, type ByHand } from './ByHand';
import { Told } from './markdown';
import { HarnessLabel } from './SessionOrigin';
import Sign from './Sign';
import { Matters } from './TodoList';

/** 一句话旁边能点的几样。by：点了以后办到哪，写在那个按钮旁边；it：名单上的那一位此刻怎样；onHow：右边翻到谁的哪一轮 */
export interface Acts {
  readonly me: string; readonly chief: string; readonly now: number; readonly says: readonly Said[]; readonly by: ByHand; readonly it: (id: string) => Member | undefined;
  readonly onLook: (id: string) => void; readonly onHow: (who: string, spot: Spot) => void; readonly onAct: (at: string, act: Act, said: Said) => void;
  readonly onSettle: (said: Said, picked: readonly Reply[]) => void; readonly onUndo: (at: string, answer: Answer) => void; readonly onType: (said: Said) => void;
}

/** 是哪一家的：认得的用它的标志，认不得的、在宿主上发的画一台电脑 */
export const Mark = ({ harness }: { harness: string }) => <span className="wm-rm-mark" title={harness === 'other' ? undefined : harness} aria-hidden="true">{HARNESS_ORDER.some((h) => h === harness) ? <HarnessLabel source={harness} /> : <DesktopOutlined />}</span>;
/** 说话的是谁：人写名字的头一个字，智能体是它那一家的标志 */
export const Face = ({ who }: { who: Who }) => (who.kind === 'person' ? <span className="wm-avatar wm-rm-face" aria-hidden="true">{[...who.name][0]}</span> : <span className="wm-rm-face"><Mark harness={who.kind === 'agent' ? who.harness : ''} /></span>);

/** 说的什么。排版一段话最费工夫，字没变就不重排 */
const Words = memo(({ person, text }: { person: boolean; text: string }) => (person ? <p className="wm-rm-plain">{text}</p> : <Told text={text} />));
const fullOf = (who: Who): string | undefined => (who.kind === 'agent' ? who.full : undefined);

export function SaidRow({ said, acts }: { said: Said; acts: Acts }) {
  const { me, chief, onLook, onHow } = acts, { by } = said, mine = idOf(by) === me, person = by.kind === 'person', how = by.kind === 'agent' && acts.it(by.id)?.home ? spotOf(said, acts.says) : undefined;
  return <article className={mine ? 'wm-rm-said mine' : 'wm-rm-said'} data-said={said.id} data-chat-node-key={said.id} data-testid="room-said">
    {!mine && <Face who={by} />}
    <div className="wm-rm-body">
      <p className="wm-rm-who">
        {!mine && <b title={fullOf(by)}>{whoText(by, me)}</b>}
        {person && idOf(by) !== chief && <span className="wm-rm-tag">同事</span>}
        {said.receipt && <span className="wm-rm-tag done"><CheckOutlined />回执</span>}
        {said.to && <span title={fullOf(said.to)}>{mine ? '说给' : '→'} {said.to.name}</span>}
        <time className="wm-num">{clockOf(said.at, acts.now)}</time>
        {(said.re || how) && <span className="wm-rm-links">
          {said.re && <button type="button" className="wm-rm-re" onClick={() => onLook(said.re!)}>回{quoteHead(said.reText!)}</button>}
          {how && <button type="button" className="wm-rm-re" onClick={() => onHow(idOf(by), how)} data-testid="room-do-how">看它怎么做的</button>}
        </span>}
      </p>
      <div className={mine ? 'wm-told wm-rm-words mine' : 'wm-told wm-rm-words'}><Words person={person} text={said.text} />{said.cut && <p className="wm-ss-quiet">后面还有，这里只读到开头。</p>}</div>
      {said.ask && <AskLine said={said} acts={acts} />}
      {said.trip && said.to && <TripLine said={said} acts={acts} />}
    </div>
  </article>;
}

const BUTTONS: Record<Exclude<Act, 'see'>, { readonly icon?: ReactNode; readonly text: string }> = {
  back: { icon: <UndoOutlined />, text: '撤回' }, again: { text: '再送一次' }, quit: { text: '不等了' }, how: { icon: <EyeOutlined />, text: '看它怎么做的' },
};
/** 说给它的这一句走到哪了：已收到、在工作、回执；还没进去的写为什么、接下来会怎样 */
export function TripLine({ said, acts: { now, by, says, it, onAct, onHow } }: { said: Said; acts: Acts }) {
  const told = says.some((s) => s.receipt && s.re === said.id && spotOf(s, says)), member = it(said.to!.id), { steps, text, acts } = wayOf(said, member, now, whyNot, told), at = `${said.id} trip`;
  return <div className="wm-rm-trip" data-held={steps ? undefined : said.trip!.held} data-testid="room-trip">
    {text && <span>{text}</span>}
    {steps?.map((s) => <span key={s.key} data-on={s.on}><i aria-hidden="true">{s.on === 'done' && <CheckOutlined />}{s.on === 'bad' && <CloseOutlined />}</i>{s.text}</span>)}
    {acts.map((act) => (act === 'see' ? member?.home && <Link key={act} to={member.home.to}><Button size="small">到它的会话页去</Button></Link>
      : <Button key={act} size="small" icon={BUTTONS[act].icon} disabled={act !== 'quit' && act !== 'how' && by.busy} onClick={() => (act === 'how' ? onHow(said.to!.id, spotOf(said, says)!) : onAct(at, act, said))} data-testid={`room-do-${act}`}>{BUTTONS[act].text}</Button>))}
    <Doing by={by} at={at}>正在办…</Doing>
  </div>;
}

/** 认得出是哪一个回答：几件都写着「按推荐」的，字一样，答的不是一件 */
const keyOf = (r: Reply): string => `${matterOf(r)}\n${r.text}`;
/** 等谁定。等的是看着的人，写明了回哪几个字的点一下就回；等的是别人，只写等谁。回过的，它还没看到就收得回，看到了要改只能再说一句 */
export function AskLine({ said, acts }: { said: Said; acts: Acts }) {
  const { ask, of, offered, left, answers } = said.ask!, { me, now, says, by, onSettle, onUndo, onType } = acts, member = acts.it(idOf(said.by)), several = mattersIn(offered).length > 1, mine = of.id === me;
  const [picked, setPicked] = useState<readonly string[]>([]), chosen = (left ?? []).filter((r) => picked.includes(keyOf(r)));
  const pick = (r: Reply) => setPicked((all) => (all.includes(keyOf(r)) ? all.filter((x) => x !== keyOf(r)) : [...all.filter((x) => !offered.some((o) => keyOf(o) === x && matterOf(o) === matterOf(r))), keyOf(r)]));
  const sends = (some: readonly Reply[]) => ({ title: some.length ? `会发：${replyText({ ask }, some)}` : undefined, onClick: () => { onSettle(said, some); setPicked([]); }, 'data-testid': 'room-reply' });
  return <div className="wm-state wm-state-card wm-rm-ask" data-tone={left ? 'waiting' : 'plain'} data-testid="room-ask">
    {answers.map((a, i) => {
      const at = `${said.id} ${a.soon ?? a.said ?? i}`, back = idOf(a.by) === me && takesBack(a, says);
      return <div key={at}>
        <Sign text={answered(a)} tone="plain" state="idle" />
        <span>{whoText(a.by, me)}{a.text === undefined ? '在房间外面回过了，说的什么不在这里' : <>：<b title={a.text}>{headOf(a.text, 40)}</b></>}{a.at !== undefined && <> <time className="wm-num wm-ss-quiet">{clockOf(a.at, now)}</time></>}{(a.soon || (a.away && a.text !== undefined)) && <span className="wm-ss-quiet"> · {a.soon ? '几秒后送出去' : '在房间外面回的'}</span>}</span>
        {back ? <Button icon={<UndoOutlined />} disabled={by.busy && !a.soon} onClick={() => onUndo(at, a)} data-testid="room-undo">撤回</Button>
          : mine && !left && i === answers.length - 1 && member?.can && <Button onClick={() => onType(said)} data-testid="room-again">改主意，再说一句</Button>}
        <Doing by={by} at={at}>正在撤回…</Doing>
      </div>;
    })}
    {left && <div>
      <Sign text={waitText(of, me)} tone="waiting" state="waiting" />
      {!mine ? null : !member?.can ? <span className="wm-ss-quiet">{member ? `现在回不进去。${member.no ?? ''}` : '它已经不在这间房里，在这里回不了。'}</span>
        : several ? <><Matters replies={left} act={(r) => { const on = picked.includes(keyOf(r)); return <button key={r.text} type="button" className="wm-pick" aria-pressed={on} onClick={() => pick(r)} data-testid="room-pick">{on && <CheckOutlined />}{r.text}</button>; }} /><Button type="primary" disabled={!chosen.length} {...sends(chosen)}>{chosen.length > 1 ? `发出这 ${chosen.length} 句` : '发出'}</Button></>
          : left.length ? left.map((r) => <Button key={r.text} {...sends([r])}>{r.text}</Button>) : <Button onClick={() => onType(said)} data-testid="room-type">打字回它</Button>}
    </div>}
  </div>;
}

/** 以前点进去单独聊的一段：收成一张，点开看全部。收着的时候，还等着他定的、还没进去的照样露在外面 */
export function Aside({ withId, says, acts }: { withId: string; says: readonly Said[]; acts: Acts }) {
  const [open, setOpen] = useState(false), { me, now } = acts, member = acts.it(withId), person = says.find((s) => s.by.kind === 'person')?.by, last = says.at(-1)!, name = member?.who.name ?? says.find((s) => s.by.kind === 'agent')?.by.name ?? says.find((s) => s.to)?.to?.name;
  const out = (s: Said) => !!s.ask?.left || !!s.ask?.answers.some((a) => takesBack(a, acts.says)) || undelivered(s);
  const line = (s: Said) => <>{s.ask && <AskLine said={s} acts={acts} />}{s.trip && s.to && <TripLine said={s} acts={acts} />}</>;
  return <section className="wm-rm-aside" data-said={says.map((s) => s.id).join(' ')} data-chat-node-key={says[0].id} data-testid="room-aside">
    <header>
      <CommentOutlined /><span>单独聊：<b>{person && `${whoText(person, me)}和 `}{name ?? '一位已经离开的智能体'}</b> · {says.length} 句 · <span className="wm-num">{clockOf(says[0].at, now)}{says.length > 1 && `–${clockOf(last.at, now).slice(-5)}`}</span></span>
      <Button size="small" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="room-aside-open">{open ? '收起' : '看全部'}</Button>
    </header>
    {open ? <ul>{says.map((s) => <li key={s.id}><b>{whoText(s.by, me)}</b><time className="wm-num">{clockOf(s.at, now)}</time><div className="wm-told wm-rm-words"><Words person={s.by.kind === 'person'} text={s.text} /></div>{line(s)}</li>)}</ul>
      : <>{!out(last) && <p>{whoText(last.by, me)}：{headOf(last.text, 60)}</p>}{says.filter(out).map((s) => <div key={s.id} className="wm-rm-out"><p>{whoText(s.by, me)}：{headOf(s.ask?.ask ?? s.text, 60)}</p>{line(s)}</div>)}</>}
  </section>;
}
