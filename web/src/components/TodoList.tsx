/** 全景上唯一的一张单子「要你动手」，只有市场属主看得到。每一件写清做什么、建议选哪个、为什么、几点前，旁边一个按钮：能当场办的当场办，办不了的直接带到那一处。
 *  会话问他的，写明了怎么回、或者旁边就有它的建议的，也在这里答：先把它说的整段摆出来，看过再点。它后来又说了别的，问过的还在，他答了、点了「不用管了」才走。
 *  哪些上单子、怎么排、写什么话在 web/src/todo-view.ts；点了回答以后怎么发在 web/src/todo-send.ts。智能体写的都当普通文字显示。 */
import { useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { App, Button } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { goOf, plain, sessionParams, signOf, toneOf, type Marks, type Row } from '../sessions-view';
import { nameOf, type Option } from '../choice-view';
import { findNav } from '../nav';
import { pageLink } from '../page-paths';
import { safeLink } from '../bench-blocks/blocks-view';
import { AS_PROXY_SHORT } from '../seat-session';
import { matterOf, mattersIn, type Reply as Answer } from '../closing-view';
import { answer, letAskGo, letDrop, reply } from '../todo-send';
import { clickLines, clickTitle, dueText, replyText, titleOf, type Todo } from '../todo-view';
import DecisionCard from './DecisionCard';
import { Told } from './markdown';
import RelTime from './RelTime';
import Sign from './Sign';
import { TalkWho } from './SessionOrigin';

/** 先摆这么多件，其余的点一下在原处展开 */
const SHOWN = 8;

const ago = (at: number) => <RelTime value={new Date(at).toISOString()} />;
/** 几样选项：只给他看有哪几样、哪一样是它推荐的，到会话里才点 */
export const Options = ({ options }: { options: readonly Option[] }) => <ol className="wm-todo-options" data-testid="todo-options">{options.map((o, i) => {
  const { name, best } = nameOf(o);
  return <li key={i}><b>{name}</b>{best && <i>它推荐</i>}{o.description && <span>{o.description}</span>}</li>;
})}</ol>;

/** 一段里写着好几件的，一件一行。act：右边摆它的几个回法；没摊开全文的时候先不摆 */
export const Matters = ({ replies, act }: { replies: readonly Answer[]; act?: (r: Answer) => ReactNode }) => <ul className="wm-matters" data-testid="todo-matters">{mattersIn(replies).map((all) => {
  const says = plain(all[0].says ?? '');
  return <li key={matterOf(all[0])} role="group" aria-label={says}><span>{says}</span>{act && <div>{all.map(act)}</div>}</li>;
})}</ul>;

type TalkTodo = Extract<Todo, { kind: 'talk' }>;
export const placeOf = (row: Row): string => `/sessions?${new URLSearchParams(sessionParams(row))}`;
/** 一个会话等着他的一件，在这里答不了的：整行都能点，直接到那个会话。名字前面写它自己此刻怎样 */
function Talk({ row, need, until, at, lead }: TalkTodo & { lead: boolean }) {
  const { ask, alone, about, options, rest } = need;
  return <Link to={placeOf(row)} className="wm-talk" data-testid="home-talk">
    <TalkWho row={row} sign={<Sign {...signOf(row)} />} />
    <span className="wm-talk-said ask">{alone ?? ask}</span>
    <span className="wm-talk-at">{until ? dueText(until) : ago(at)}</span>
    <span className={lead ? 'wm-go-btn' : 'wm-talk-go'}>{goOf(row, need)}</span>
    {about && <span className="wm-talk-more wm-talk-about">{about}</span>}
    {(options.length > 0 || rest) && <span className="wm-talk-more">{options.length > 0 && <Options options={options} />}{rest}</span>}
  </Link>;
}

/** 卡片那样的一件：谁、几时；做什么；几行说明；按钮；最下面一行小字 */
export const Card = ({ head, when, title, children, acts, foot }: { head: ReactNode; when: ReactNode; title: string; children?: ReactNode; acts: ReactNode; foot?: string }) => <div className="wm-decision wm-todo-card">
  <div className="wm-decision-head">{head}<span className="wm-talk-at">{when}</span></div>
  <div className="wm-decision-title">{title}</div>
  {children}
  <div className="wm-decision-actions">{acts}</div>
  {foot && <div className="wm-decision-lines">{foot}</div>}
</div>;

/** 它说的整段这么短，直接摆；第一件不超过这么多字、这么多行的，自己摊开，一屏放得下 */
const BRIEF = 160, ONE_SCREEN = 600, LINES = 14;
/** 一个会话问他的，在这里点一下就能答。先看整段，按钮在它下面：没看全就点，说不清答的是什么。答完上面一件，下一件自己摊开。
 *  只问一件的，点了就发；一段里写着几件、各有各的回答的，先选上再一起发，同一件的几个回法只选一个。没有现成回答的，看过再进去说；用平常的话问的，都能「不用管了」 */
function Reply({ todo, lead, onReplied, change }: { todo: TalkTodo; lead: boolean } & Pick<Acts, 'onReplied' | 'change'>) {
  const { message } = App.useApp(), navigate = useNavigate(), { row, need, until, at, voice } = todo, { ask, alone, about, replies = [], more } = need;
  /** 整段就是标题那一句的，不摆第二遍 */
  const whole = need.whole && plain(need.whole) !== (alone ?? ask) ? need.whole : undefined;
  const brief = !whole || plain(whole).length <= BRIEF, fits = !!whole && whole.length <= ONE_SCREEN && whole.split('\n').filter((l) => l.trim()).length <= LINES;
  const [open, setOpen] = useState(brief || (lead && fits)), [picked, setPicked] = useState<readonly string[]>([]), several = mattersIn(replies).length > 1;
  if (!open && (brief || (lead && fits))) setOpen(true);
  const first = lead ? 'primary' : 'default', chosen = replies.filter((r) => picked.includes(r.text));
  const pick = (r: Answer) => setPicked((all) => { const others = all.filter((t) => t !== r.text && !replies.some((x) => x.text === t && matterOf(x) === matterOf(r))); return all.includes(r.text) ? others : [...others, r.text]; });
  /** 会发的原话，鼠标停在按钮上就看得到；点了还写在「撤回」旁边 */
  const sends = (some: readonly Answer[]) => ({ title: some.length ? `会发：${replyText(need, some)}` : undefined, onClick: () => reply(todo, some, message, () => onReplied(todo, some)), 'data-testid': 'todo-reply' });
  return <Card head={<TalkWho row={row} sign={<Sign {...signOf(row)} />} />} when={until ? dueText(until) : ago(at)} title={titleOf(need)} foot={more ? `更早还有 ${more} 件没答，进去看` : undefined}
    acts={<>
      {!open ? <Button type={first} onClick={() => setOpen(true)} data-testid="todo-read">看它说的全文</Button>
        : several ? <Button type={first} disabled={!chosen.length} {...sends(chosen)}>{chosen.length > 1 ? `发出这 ${chosen.length} 句` : '发出'}</Button>
          : replies.map((r, i) => <Button key={r.text} type={i ? 'default' : first} {...sends([r])}>{r.text}</Button>)}
      <Button type={open && !replies.length ? first : 'default'} href={placeOf(row)} onClick={(e) => { e.preventDefault(); navigate(placeOf(row)); }} data-testid="todo-talk">{goOf(row, need)}</Button>
      {need.kind === 'asks' && <Button type="text" onClick={() => letAskGo(row, need, change, message)} data-testid="todo-let-go">不用管了</Button>}
      {open && replies.length > 0 && voice === false && <span className="wm-ss-quiet">{AS_PROXY_SHORT}</span>}
    </>}>
    {open && whole ? <div className="wm-told" data-testid="todo-whole"><Told text={whole} /></div> : !several && about && <div className="wm-decision-lines"><span>{about}</span></div>}
    {several && <Matters replies={replies} act={open ? (r) => { const on = picked.includes(r.text); return <button key={r.text} type="button" className="wm-pick" aria-pressed={on} onClick={() => pick(r)} data-testid="todo-say">{on && <CheckOutlined />}{r.text}</button>; } : undefined} />}
  </Card>;
}

/** 智能体请他办的一件事。inside：已经在那个会话的窗口里了，不再写是哪个会话 */
export function Entry({ todo, lead = false, inside = false, again }: { todo: Extract<Todo, { kind: 'entry' }>; lead?: boolean; inside?: boolean; again: () => void }) {
  const { message } = App.useApp(), navigate = useNavigate(), { entry, row, name, where, voice, until, at } = todo, ask = entry.todo!, { answers } = ask;
  const page = pageLink(ask.link), out = page ? null : safeLink(ask.link), go = page ? `去「${findNav(page.split(/[?#]/)[0])?.page.name ?? '那一页'}」` : out ? `打开 ${out.host}` : '';
  const there = `/sessions?${new URLSearchParams({ node: entry.node, s: entry.session })}`;
  /** 有去处的，先去那里办；没有的，第一个回答就是最该点的 */
  const first = (on: boolean) => (lead && on ? 'primary' : 'default');
  return <Card head={<span className="wm-talk-who">{!inside && row && <Sign {...signOf(row)} />}{!inside && name && <b title={name}>{name}</b>}<span>{[inside ? '' : where, `${entry.by.trimEnd()} 放的`].filter(Boolean).join(' · ')}</span></span>} when={until ? dueText(until) : ago(at)} title={ask.title}
    acts={<>
      {page ? <Button type={first(true)} href={page} onClick={(e) => { e.preventDefault(); navigate(page); }} data-testid="todo-go">{go}</Button>
        : out && <Button type={first(true)} href={out.href} target="_blank" rel="noopener noreferrer" title={out.href} data-testid="todo-go">{go}</Button>}
      {answers?.map((a, n) => <Button key={n} type={first(!go && n === 0)} title={`会发：${a.text}`} onClick={() => answer(todo, n, message, again)} data-testid="todo-answer">{a.label}</Button>)}
      {entry.text && !inside && <Button type={first(!go)} href={there} onClick={(e) => { e.preventDefault(); navigate(there); }} data-testid="todo-draft">去看那句话</Button>}
      {!(entry.text && inside) && <Button type="text" onClick={() => { void letDrop(todo, message, again); }} data-testid="todo-drop">不用</Button>}
      {answers && voice === false && <span className="wm-ss-quiet">{AS_PROXY_SHORT}</span>}
    </>}>
    {(ask.advice || ask.why) && <div className="wm-decision-lines">{ask.advice && <span>建议：{ask.advice}</span>}{ask.why && <span>为什么：{ask.why}</span>}</div>}
    {ask.steps && <ol className="wm-todo-options" data-testid="todo-steps">{ask.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
    {entry.text && inside && <div className="wm-decision-lines"><span>拟好的话放在下面的输入框里，看过再点「发出」。</span></div>}
  </Card>;
}

/** 有程序、有机器在等他点「允许」：只能在那台自己的页面上点，带他到那一行 */
const Ask = ({ click, where, place, href, until, at, lead }: Extract<Todo, { kind: 'click' }> & { lead: boolean }) => <Card head={<span className="wm-talk-who"><b title={place}>{where}</b><span>要你点一次「允许」</span></span>} when={until ? dueText(until) : ago(at)} title={clickTitle(click)}
  acts={<Button type={lead ? 'primary' : 'default'} href={href} target="_blank" rel="noopener noreferrer" data-testid="todo-allow">去点「允许」</Button>}>
  <div className="wm-decision-lines">{clickLines(click).map((l) => <span key={l}>{l}</span>)}</div>
</Card>;

/** again：办了请他办的事，再读一遍；onReplied：发成了，picked 是点了哪几个；change：记下哪一件不用管了 */
interface Acts { items: readonly Todo[]; admin: boolean; again: () => void; onReplied: (todo: TalkTodo, picked: readonly Answer[]) => void; change: (to: (m: Marks) => Marks) => void }
export default function TodoList({ items, admin, again, onReplied, change }: Acts) {
  const [all, setAll] = useState(false);
  /** 摆出来过的一直摆着：正填着的那张不会被新来的挤下去 */
  const seen = useRef(new Set<string>());
  /** 鼠标在单子上时不换位置，免得手上正要点的跳走；新来的先接在最后面 */
  const [over, setOver] = useState<readonly string[] | null>(null);
  const place = (x: Todo) => { const at = over!.indexOf(x.key); return at < 0 ? Infinity : at; };
  const order = over ? [...items].sort((a, b) => place(a) - place(b) || 0) : items, shown = order.filter((x, i) => all || i < SHOWN || seen.current.has(x.key));
  for (const x of shown) seen.current.add(x.key);
  if (!items.length) return null;
  return <section aria-label="要你动手" data-testid="home-todo">
    <div className="wm-sec-h"><h3>要你动手</h3><span className="wm-sec-n" data-testid="home-todo-n">{items.length}</span></div>
    <ul className="wm-talks wm-todos" onMouseEnter={() => setOver(order.map((x) => x.key))} onMouseLeave={() => setOver(null)}>{shown.map((x, i) => <li key={x.key} className="wm-state wm-state-card" data-tone={toneOf('waiting')} data-testid="home-todo-item" data-kind={x.kind}>
      {x.kind === 'talk' ? (x.need.kind === 'asks' || x.need.replies?.length ? <Reply todo={x} lead={i === 0} onReplied={onReplied} change={change} /> : <Talk {...x} lead={i === 0} />) : x.kind === 'entry' ? <Entry todo={x} lead={i === 0} again={again} />
        : x.kind === 'click' ? <Ask {...x} lead={i === 0} /> : <DecisionCard item={x.item} admin={admin} onDone={() => undefined} lead={i === 0} />}
    </li>)}</ul>
    {shown.length < items.length && <Button type="link" className="wm-more-link" onClick={() => setAll(true)} data-testid="home-todo-more">再看 {items.length - shown.length} 件</Button>}
  </section>;
}
