/**
 * 「聊天室」（/rooms，菜单只给市场属主）：一间房就是 A2A-NET 上的一个队，名单只有网络那一份。
 * 左边是房间和房里的人，中间是这间房里说过的话，点一位智能体，右边就能单独和它聊；在那儿说的，房里收成一张卡，谁都看得到。
 * 送到、在工作、回执照网络和会话说的摆；要人定的，写明等的是哪一位；还说不了话的，写明为什么、几时就好。怎么算在 web/src/room-view.ts，从哪读、送到哪在 web/src/rooms-store.ts。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import { Alert, App, Button, Input } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { CloseOutlined, PauseOutlined, SendOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import WmPage from '../components/WmPage';
import SessionOrigin from '../components/SessionOrigin';
import Sign from '../components/Sign';
import { Doing, useByHand, type ByHand } from '../components/ByHand';
import { Aside, AskLine, Face, Mark, SaidRow, TripLine, type Acts } from '../components/RoomFlow';
import { stayPut } from '../cordis-shell/seat-conversation/stay-put';
import { useConversation } from '../cordis-shell/use-conversation';
import { aboutIn, entriesOf, firstTo, headOf, insteads, isLink, leadOf, quoteHead, roomSign, takesBack, undelivered, waitsOf, whoText, withOne, type Entry, type Member, type Room, type Said } from '../room-view';
import { pageShown } from '../page-stalls';
import type { RoomsNow, RoomsStore } from '../rooms-store';
import { byHand } from '../seat-session';
import { addPhrase, clockOf, PHRASES } from '../sessions-view';
import { useDraft, useRooms } from '../use-rooms';

/** 先摆最近这么多段，往上翻一回再摆这么多 */
const FIRST = 40, MORE = 60;
/** 点了要看的那一句，最多等它这么久：隔久了才读到的，不把他拉过去 */
const LOOKS = 15_000;
interface Look { readonly id: string; readonly at: number }
const holds = (e: Entry, id: string): boolean => (e.kind === 'said' ? e.said.id === id : e.kind === 'aside' && e.says.some((s) => s.id === id));

export default function Rooms() {
  const [params, setParams] = useSearchParams(), { message } = App.useApp();
  const { store, now: { me, rooms, problem, silent, canvases } } = useRooms(({ rooms: all }) => (all?.find((r) => r.id === params.get('room')) ?? all?.find((r) => !isLink(r)))?.id ?? '');
  const mine = me?.id ?? '', main = rooms?.filter((r) => !isLink(r)) ?? [], links = rooms?.filter(isLink) ?? [], room = rooms?.find((r) => r.id === params.get('room')) ?? main[0], withId = room?.members.some((m) => m.home && m.who.id === params.get('with')) ? params.get('with')! : '';
  const hold = useRef<() => void>(() => {}), keep = useSyncExternalStore(store.subscribe, () => store.drafted);
  useEffect(() => store.onTold((text) => void message.warning(text, 8)), [store, message]);
  const ready = !!rooms;
  useEffect(() => { if (ready) pageShown('rooms'); }, [ready]);
  /** 要看哪一句：点了「等谁定几件」、「回的哪一句」 */
  const [look, setLook] = useState<Look>();
  const go = (to: { room?: string; with?: string }, at?: string) => { hold.current(); const id = to.room ?? room?.id; setLook(at ? { id: at, at: Date.now() } : undefined); setParams({ ...(id ? { room: id } : {}), ...(to.with ? { with: to.with } : {}) }, { replace: true }); };
  const onLook = (id: string) => setLook({ id, at: Date.now() });
  /** 开着的这一间，房间上面自己写着；页头只写别的几间 */
  const waits = [...main, ...links].filter((r) => r !== room).flatMap((r) => { const w = waitsOf(r, mine); return w ? [{ ...w, room: r }] : []; });
  const row = (r: Room) => <RoomRow key={r.id} room={r} me={mine} picked={r === room} onPick={() => go({ room: r.id })} />;
  return <WmPage className="wm-ss wm-rm" tags={waits.length > 0 && <span className="wm-ss-many" data-testid="rooms-many">
    {waits.slice(0, 3).map((w) => <button key={w.room.id} type="button" className="wm-state" data-tone="waiting" onClick={() => go({ room: w.room.id }, w.first)}>{w.room.name}：{w.text}</button>)}
    {waits.length > 3 && <span className="wm-ss-quiet">还有 {waits.length - 3} 间在等</span>}
  </span>}>
    {problem && <Alert showIcon type="warning" message={problem} data-testid="rooms-problem" />}
    {!(problem && !rooms?.length) && <div className="wm-ss-two" data-keep={keep || undefined}>
      <section className="wm-box" aria-label="房间和房里的人" data-testid="rooms-side">
        <div className="wm-ss-scroll">
          {main.length > 0 && <Part name="房间" n={main.length}>{main.map(row)}</Part>}
          {links.length > 0 && <Others rooms={links} me={mine} open={!!room && isLink(room)}>{links.map(row)}</Others>}
          {room && <People room={room} me={mine} withId={withId} onTalk={(id) => go({ with: id === withId ? undefined : id })} />}
          {rooms && silent.map((s) => <p key={s.where} className="wm-ss-quiet" data-testid="rooms-silent">{s.where}：{s.text}</p>)}
        </div>
      </section>
      {room ? <RoomBox key={room.id} room={room} me={mine} store={store} look={look} hold={hold} onLook={onLook} onTalk={(id) => go({ with: id })} />
        : <section className="wm-box" data-testid="rooms-none">{rooms ? <How canvases={canvases} links={links.length} /> : <p className="wm-ss-pad" role="status">正在读房间…</p>}</section>}
      {room && withId && <TalkBox key={`${room.id} ${withId}`} room={room} me={mine} member={room.members.find((m) => m.who.id === withId)!} store={store} onLook={onLook} onBack={() => go({})} />}
    </div>}
  </WmPage>;
}

const Part = ({ name, n, more, children }: { name: string; n?: number; more?: string; children: ReactNode }) => <section>
  <div className="wm-ss-part"><h2>{name}{n !== undefined && <span className="wm-sec-n">{n}</span>}</h2>{more && <span className="wm-ss-quiet">{more}</span>}</div>
  <ul>{children}</ul>
</section>;

/** 一间都没有：写明怎么才有 */
const How = ({ canvases, links }: { canvases: RoomsNow['canvases']; links: number }) => <div className="wm-ss-pad wm-rm-how">
  <h2>还没有队</h2>
  <p>一间房就是网络上的一个队。到一台宿主的画布上，把要一起干活的几位放进同一个框里，起个名字，一分钟以内这里自己就有。框里排第一的那位牵头。</p>
  {canvases.length > 0 && <div>{canvases.map((c) => <Button key={c.href} href={c.href} target="_blank" rel="noopener noreferrer">打开 {c.where} 的画布</Button>)}</div>}
  {links > 0 && <p className="wm-ss-quiet">左边「其他」里的 {links} 个是直接连着的，也能点进去说话。</p>}
</div>;

/** 直接连着的，不和房间混着排。正开着的在里面、里面有事等他定的，不藏着 */
function Others({ rooms, me, open, children }: { rooms: readonly Room[]; me: string; open: boolean; children: ReactNode }) {
  const [more, setMore] = useState(false), waits = rooms.reduce((n, r) => n + (waitsOf(r, me)?.mine ? r.asks.length : 0), 0);
  return <details open={open || more} onToggle={(e) => setMore(e.currentTarget.open)} data-testid="rooms-others">
    <summary className="wm-ss-part"><h2>其他<span className="wm-sec-n">{rooms.length}</span></h2> <span className="wm-ss-quiet">只为说得上话，直接连着的</span>{waits > 0 && <span className="wm-state wm-ss-n" data-tone="waiting">等你定 {waits} 件</span>}</summary>
    <ul>{children}</ul>
  </details>;
}

function RoomRow({ room, me, picked, onPick }: { room: Room; me: string; picked: boolean; onPick: () => void }) {
  const sign = roomSign(room, me), { last, place } = room;
  return <li className="wm-state wm-state-card" data-tone={sign.tone}>
    <button type="button" className="wm-ss-row wm-rm-one" aria-current={picked} onClick={onPick} title={[room.name, place, last && `${whoText(last.by, me)}：${headOf(last.text, 60)}`].filter(Boolean).join('\n')} data-testid="room-row">
      <b>{room.name}</b><Sign {...sign} />{last && <time className="wm-num">{clockOf(last.at)}</time>}
    </button>
  </li>;
}

/** 房里的人：先是能说话的，点一位单独聊；说不了的收在下面，为什么只写一遍 */
function People({ room, me, withId, onTalk }: { room: Room; me: string; withId: string; onTalk: (id: string) => void }) {
  const { members, people, chief } = room, lead = leadOf(members), open = members.filter((m) => m.can), shut = new Map<string, Member[]>();
  for (const m of members) if (!m.can) shut.set(m.no ?? '', [...shut.get(m.no ?? '') ?? [], m]);
  return <Part name="房里的人" n={people.length + members.length} more={open.length ? '点一位，单独聊' : undefined}>
    {people.map((p) => <li key={p.id} className="wm-rm-person"><Face who={p} /><b>{whoText(p, me)}</b><span className={p.id === chief.id ? 'wm-rm-tag chief' : 'wm-rm-tag'}>{p.id === chief.id ? '负责人' : '同事'}</span></li>)}
    {open.map(({ who, line }) => <li key={who.id} className="wm-state wm-state-card" data-tone={line.tone} data-state={line.state} data-testid="room-member">
      <button type="button" className="wm-ss-row wm-rm-one" aria-current={who.id === withId} onClick={() => onTalk(who.id)} title={[who.name, line.place, line.words].filter(Boolean).join('\n')}>
        <Mark harness={who.harness} /><b>{who.name}</b>{lead?.who.id === who.id && <span className="wm-ss-watch-tag">牵头</span>}<Sign text={line.sign} tone={line.tone} quiet={line.quiet} state={line.state} />
      </button>
    </li>)}
    {[...shut].map(([why, all]) => <li key={why} className="wm-rm-shut" data-testid="room-shut">
      <p>{open.length ? `另 ${all.length} 位先说不了：` : `${all.length} 位都先说不了：`}{why}</p>
      <ul>{all.map(({ who, line, home }) => <li key={who.id} title={[who.name, line.place].filter(Boolean).join('\n')}><Mark harness={who.harness} />{home ? <Link to={home.to}>{who.name}</Link> : <span>{who.name}</span>}{lead?.who.id === who.id && <i>牵头</i>}{line.sign === '不在线' && <i>不在线</i>}</li>)}</ul>
    </li>)}
  </Part>;
}

/** 停在最底下的，新来的、旁边打开一格变窄了，都还在最底下；他翻上去看着的，停在那一句。hold：旁边就要打开、关上单独聊，先按住眼前的 */
function useTail(flow: RefObject<HTMLDivElement>, mark: unknown, hold: MutableRefObject<() => void>): void {
  const near = useRef(true);
  useEffect(() => {
    const box = flow.current!, gone = new AbortController(), { signal } = gone, sized = () => `${box.clientWidth} ${box.clientHeight}`;
    // 旁边打开、关上一格，这一栏先变了宽窄，浏览器自己会挪一点：那不是他在翻。等下面照新的宽窄挪好了，才再看他在不在最底下
    let clicked: Element | null = null, size = sized();
    const see = () => { if (size === sized()) near.current = box.scrollHeight - box.scrollTop - box.clientHeight < 48; };
    const still = stayPut(box.parentElement!, () => clicked), watch = new ResizeObserver(() => { size = sized(); if (near.current) box.scrollTop = box.scrollHeight; });
    box.addEventListener('scroll', see, { passive: true, signal });
    // 点开一段，底下多出来几行：等画完再看他还在不在最底下
    box.addEventListener('click', ({ target }) => { clicked = target as Element; requestAnimationFrame(() => requestAnimationFrame(see)); }, { capture: true, signal });
    watch.observe(box); hold.current = () => { if (!near.current) still.hold(); };
    return () => { gone.abort(); watch.disconnect(); still.dispose(); hold.current = () => {}; };
  }, [flow, hold]);
  useLayoutEffect(() => { if (near.current) flow.current!.scrollTop = flow.current!.scrollHeight; }, [flow, mark]);
}
/** 走着的那几句写着「在工作几分钟」，半分钟重画一遍 */
function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  return Math.max(now, Date.now());
}
/** 一句话旁边的几个按钮点了办什么。back：撤回来的话放回哪个框；type：要他自己打字的，回的是哪一句 */
function useActs(room: Room, me: string, store: RoomsStore, by: ByHand, { back, type, onLook, onTalk }: { back: (words: string, to: { to?: string; about?: string | null }) => void; type: (said: Said) => void; onLook: (id: string) => void; onTalk?: (id: string) => void }): Acts {
  const now = useMinute();
  return {
    me, chief: room.chief.id, now, says: room.says ?? [], by, it: (id) => room.members.find((m) => m.who.id === id), onLook, onTalk, onType: type,
    onSettle: (said, picked) => store.settle(room.id, said, picked, byHand(true)),
    onUndo: (at, answer) => { if (answer.soon) void store.undo(room.id, answer, {}); else void by.run(at, (hand) => store.undo(room.id, answer, hand)); },
    onAct: (at, act, said) => {
      if (act === 'quit') store.quit(said.id);
      else if (act === 'again') void by.run(at, (hand) => store.again(room.id, said.id, hand));
      else void by.run(at, async (hand) => { const got = await store.recall(room.id, said.id, hand); if (typeof got === 'string') return got; back(got.words, got); return undefined; });
    },
  };
}

function RoomBox({ room, me, store, look, hold, onLook, onTalk }: { room: Room; me: string; store: RoomsStore; look?: Look; hold: MutableRefObject<() => void>; onLook: (id: string) => void; onTalk: (id: string) => void }) {
  const flow = useRef<HTMLDivElement>(null), box = useRef<TextAreaRef>(null), by = useByHand(), lead = leadOf(room.members), waits = waitsOf(room, me), { says } = room;
  const acts = useActs(room, me, store, by, {
    onLook, onTalk, back: (words, to) => store.giveBack(room.id, { ...to, words }),
    type: (said) => { store.write(room.id, { ...store.draft(room.id), to: said.by.kind === 'agent' ? said.by.id : undefined, about: said.id }); box.current?.focus(); },
  });
  const day = new Date(acts.now).toDateString(), entries = useMemo(() => entriesOf(says ?? [], Date.now(), room.loose), [says, room.loose, day]), [shown, setShown] = useState(FIRST), all = useRef(entries), low = useRef<number>();
  all.current = entries;
  useTail(flow, says, hold);
  // 往上又摆出来一段：他正看着的那一句留在原来的高度
  useLayoutEffect(() => { if (low.current !== undefined) { flow.current!.scrollTop = flow.current!.scrollHeight - low.current; low.current = undefined; } }, [shown]);
  const older = async () => {
    if (shown >= entries.length) { const why = await store.older(room.id); if (why) return why; }
    low.current = flow.current!.scrollHeight - flow.current!.scrollTop; setShown((n) => n + MORE);
    return undefined;
  };
  // 那一句还没读到的，读到了再过去；去过一回就不再动，后来又有新的也不把他拉回来
  const went = useRef<Look>();
  useEffect(() => {
    if (!look || went.current === look || Date.now() - look.at > LOOKS) return;
    const at = all.current.findIndex((e) => holds(e, look.id)), far = all.current.length - at;
    if (at >= 0 && far > shown) { setShown(far + 4); return; }
    const it = flow.current?.querySelector<HTMLElement>(`[data-said~=${JSON.stringify(look.id)}]`);
    if (!it) return;
    went.current = look;
    it.scrollIntoView({ block: 'center' }); it.classList.add('looked');
    setTimeout(() => it.classList.remove('looked'), 1600);
  }, [look, shown, entries]);
  return <section className="wm-box" aria-label={room.name} data-testid="room">
    <header className="wm-rm-head">
      <div><h2 title={room.name}>{room.name}</h2><span className="wm-ss-quiet">{[room.place, `负责人：${whoText(room.chief, me)}`, lead && `牵头：${lead.who.name}`].filter(Boolean).join(' · ')}</span></div>
      {waits && <button type="button" className="wm-state wm-ss-n" data-tone="waiting" onClick={() => onLook(waits.first)} data-testid="room-waits">{waits.text}</button>}
    </header>
    {room.ledger === false && <p className="wm-rm-note" data-testid="room-ledger">他们互相说的话还看不到：那台换上新版，这里自己就有。</p>}
    <div className="wm-rm-flow" ref={flow} data-conversation-scroll="" data-testid="room-flow">
      {(room.more || shown < entries.length) && <div className="wm-rm-day"><Button size="small" disabled={by.busy} onClick={() => void by.run('older', older)} data-testid="room-older">看更早的</Button><Doing by={by} at="older">正在读…</Doing></div>}
      {entries.slice(-shown).map((e) => ('text' in e ? <p key={e.key} className="wm-rm-day">{e.text}</p> : e.kind === 'aside' ? <Aside key={e.key} withId={e.withId} says={e.says} acts={acts} /> : <SaidRow key={e.key} said={e.said} acts={acts} />))}
      {!entries.length && <p className="wm-ss-quiet wm-rm-day" role="status">{!says || room.reading ? '正在读这间房里说过的话…' : '这间房里还没说过话。在下面说一句，谁收到了、谁在做、做完回了什么，都摆在这里。'}</p>}
      {room.trouble && <p className="wm-ss-quiet wm-rm-day" data-testid="room-trouble">{room.trouble}</p>}
    </div>
    <SayBox room={room} me={me} store={store} box={box} />
  </section>;
}

/** 说给谁，一次一位；没点名就归牵头，牵头的说不进去，先给名单上头一位说得进去的。它正有一件等看着的人定，这一句就算回那一件，写在旁边，不算的点一下去掉。现成的话点一下放进框里，他看过再发 */
function SayBox({ room, me, store, box }: { room: Room; me: string; store: RoomsStore; box: RefObject<TextAreaRef> }) {
  const draft = useDraft(store, room.id), open = room.members.filter((m) => m.can), lead = leadOf(room.members), first = firstTo(room.members), to = open.find((m) => m.who.id === draft.to) ?? first, text = draft.words.trim();
  const about = to && aboutIn(room.says ?? [], to.who.id, me, draft.about), again = about?.ask && !about.ask.left ? insteads(about.ask) : undefined, ready = again ?? PHRASES.map((p) => ({ button: p, words: p }));
  const write = (more: { words?: string; to?: string; about?: string | null }) => store.write(room.id, { ...draft, why: undefined, ...more });
  if (!to) return <footer className="wm-rm-say"><p className="wm-ss-quiet" data-testid="room-mute">这间房里现在还没有说得进话的，左边写着为什么。</p></footer>;
  return <footer className="wm-rm-say">
    <div className="wm-rm-to" role="radiogroup" aria-label="说给谁">
      <span>说给</span>
      {open.map((m) => <button key={m.who.id} type="button" role="radio" aria-checked={m === to} className="wm-pick" title={m.who.name} onClick={() => { if (m !== to) write({ to: m.who.id, about: undefined }); }} data-testid="room-to"><b>{m.who.name}</b>{m === lead && <small>牵头</small>}</button>)}
      {about ? <span className="wm-rm-about" data-testid="room-about">回{quoteHead(about.ask?.ask ?? about.text, 10)}<Button onClick={() => write({ to: to.who.id, about: null })}>不回这句</Button></span>
        : <span className="wm-ss-quiet">{first !== lead && to === first ? '牵头的那位先说不了' : to === lead ? '没点名就归牵头' : '只有它会收到'}</span>}
    </div>
    {draft.why && <Alert showIcon type="warning" message={draft.why} data-testid="room-why" />}
    <div className="wm-rm-box">
      <Input.TextArea ref={box} value={draft.words} onChange={(e) => write({ words: e.target.value })} autoSize={{ minRows: 1, maxRows: 5 }} placeholder={`对 ${to.who.name} 说`} aria-label="说的话" data-testid="room-words" />
      <Button type="primary" icon={<SendOutlined />} disabled={!text} onClick={() => void store.send(room.id, to.who.id, about ? { re: about.id } : {}, byHand(true))} data-testid="room-send">发出</Button>
    </div>
    <div className="wm-rm-ready" data-again={again ? true : undefined}>{ready.map((p) => <Button key={p.button} title={p.words} onClick={() => write({ words: addPhrase(draft.words, p.words, ready.map((r) => r.words)) })}>{p.button}</Button>)}</div>
  </footer>;
}

/** 单独聊：和「会话」页同一个对话窗口。在这里说的，房里的人都看得到。它还没看到的几句、等着他定的几件，摆在输入框上面 */
function TalkBox({ room, me, member: { who, line, busy, can, no, home }, store, onLook, onBack }: { room: Room; me: string; member: Member; store: RoomsStore; onLook: (id: string) => void; onBack: () => void }) {
  const box = useRef<HTMLDivElement>(null), by = useByHand(), key = `${room.id} ${who.id}`, draft = useDraft(store, key), [talk] = useState(() => store.talk(room.id, who.id));
  const { conversation, problem } = useConversation(box, key, (dsh, container) => dsh.mountConversation(container, { id: who.id, name: who.name, datasource: talk.datasource, standing: talk.standing() }));
  useEffect(() => { conversation?.setSendMode('steer'); }, [conversation]);
  useEffect(() => (conversation ? talk.changed(() => { conversation.setStanding(talk.standing()); void conversation.refresh(true); }) : undefined), [conversation, talk]);
  const all = room.says ?? [], says = withOne(all, who.id), asks = says.filter((s) => s.ask && (s.ask.left || s.ask.answers.some((a) => takesBack(a, all)))), out = says.filter(undelivered), about = can ? aboutIn(all, who.id, me, draft.about) : undefined;
  const acts = useActs(room, me, store, by, { onLook, back: (words, to) => { store.write(key, { words: '', about: to.about }); void conversation?.edit((was) => (was.trim() ? `${words}\n${was}` : words)); }, type: (said) => store.write(key, { words: '', about: said.id }) });
  const again = about?.ask && !about.ask.left ? insteads(about.ask) : undefined, ready = again ?? PHRASES.slice(0, 3).map((p) => ({ button: p, words: p }));
  return <section className="wm-box wm-fp wm-rm-talk" aria-label={`和 ${who.name} 单独聊`} data-testid="room-talk">
    <header className="wm-ss-head wm-state" data-tone={line.tone}>
      <SessionOrigin windowTitle row={line} heading={<div className="wm-ss-who"><div className="wm-ss-title"><h2 title={who.name}>{who.name}</h2></div><Sign text={line.sign} tone={line.tone} quiet={line.quiet} state={line.state} /></div>}>{line.rest}</SessionOrigin>
      <div className="wm-ss-acts">
        {busy && <Button icon={<PauseOutlined />} disabled={by.busy} onClick={() => void by.run('stop', () => store.stop(room.id, who.id))} data-testid="room-stop">停下</Button>}
        <Button icon={<CloseOutlined />} onClick={onBack} data-testid="room-back">回到房间</Button>
      </div>
    </header>
    <p className="wm-rm-note">这里说的，房里的人都看得到。它在别处聊的，不带进来{home && <>，要看到 <Link to={home.to}>它的会话页</Link></>}。</p>
    <Doing by={by} at="stop">正在停它…</Doing>
    <div className={can ? 'wm-ss-chat wm-dsh-conversation' : 'wm-ss-chat wm-dsh-conversation mute'} ref={box}>{!conversation && <p className="wm-ss-pad" role="status">{problem || '正在打开…'}</p>}</div>
    {(asks.length > 0 || out.length > 0) && <div className="wm-rm-strip" data-testid="room-strip">
      {asks.map((s) => <div key={s.id}><p>{headOf(s.ask!.ask, 60)}</p><AskLine said={s} acts={acts} /></div>)}
      {out.map((s) => <div key={s.id}><p>{headOf(s.text, 60)}</p><TripLine said={s} acts={acts} /></div>)}
    </div>}
    {can ? <div className="wm-ss-say every">
      {about && <span className="wm-rm-about" data-testid="room-talk-about">接着说的算回{quoteHead(about.ask?.ask ?? about.text, 12)}<Button onClick={() => store.write(key, { words: '', about: null })}>不回这句</Button></span>}
      {ready.map((p) => <Button key={p.button} title={p.words} disabled={!conversation} onClick={() => void conversation?.edit((was) => addPhrase(was, p.words, ready.map((r) => r.words)))}>{p.button}</Button>)}
    </div> : <p className="wm-ss-pad wm-ss-quiet">{no}</p>}
  </section>;
}
