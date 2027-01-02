/**
 * 「聊天室」（/rooms，菜单只给市场属主）：一间房就是 A2A-NET 上的一个队，名单只有网络那一份。
 * 左边是房间和房里的人，中间是这间房里说过的话，右边是选中那一位的真实会话（components/RoomSession.tsx）。选中的只有一个：左边点的、中间「说给」的、右边看的，是同一位。
 * 两个框：中间的对房里说，说给谁点上面一位；右边的直接跟选中那一位说，和「会话」页一样能停、能撤回、能答它的选择题、能换模型。两边没发完的字各存各的。送到、在工作、回执照网络和会话说的摆；要人定的，写明等的是哪一位；还说不了话的，写明为什么、几时就好。怎么算在 web/src/room-view.ts，从哪读、送到哪在 web/src/rooms-store.ts。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import { Alert, App, Button, Input, Segmented } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { SendOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import WmPage from '../components/WmPage';
import Sign from '../components/Sign';
import { Doing, useByHand, type ByHand } from '../components/ByHand';
import { Aside, Face, Mark, SaidRow, type Acts } from '../components/RoomFlow';
import RoomSession, { RoomDesk, RoomFile, type Seek } from '../components/RoomSession';
import type { Spot } from '../cordis-shell/seat-conversation/sessions';
import { stayPut } from '../cordis-shell/seat-conversation/stay-put';
import { aboutIn, atFirst, entriesOf, firstTo, headOf, insteads, isLink, leadOf, quoteHead, roomSign, waitsOf, whoText, type Entry, type Member, type Room, type Said } from '../room-view';
import { pageShown } from '../page-stalls';
import { strayOf, type RoomsNow, type RoomsStore } from '../rooms-store';
import { byHand } from '../seat-session';
import { addPhrase, clockOf, PHRASES } from '../sessions-view';
import { useDraft, usePicked, useRooms, useRoomStore } from '../use-rooms';

/** 先摆最近这么多段，往上翻一回再摆这么多 */
const FIRST = 40, MORE = 60;
/** 点了要看的那一句，最多等它这么久：隔久了才读到的，不把他拉过去 */
const LOOKS = 15_000;
/** 三栏至少要这么宽；再窄，中间和右边用两个页签换着看 */
const ROOMY = 980;
interface Look { readonly id: string; readonly at: number }
const holds = (e: Entry, id: string): boolean => (e.kind === 'said' ? e.said.id === id : e.kind === 'aside' && e.says.some((s) => s.id === id));

/** 右边那一栏收着没有、占多宽：记在这个浏览器里，下次还是这样 */
interface Kept { readonly shut?: boolean; readonly share?: string }
const SIDE = 'wm.rooms.side';
const keptSide = (): Kept => { try { const was = JSON.parse(localStorage.getItem(SIDE) ?? 'null'); return { shut: was?.shut === true, ...(/^\d+(?:\.\d+)?%$/.test(was?.share) ? { share: was.share } : {}) }; } catch { return {}; } };
/** before：宽窄就要变了，先按住眼前的几处 */
function useSide(before: () => void) {
  const [grid, setGrid] = useState<HTMLDivElement | null>(null), [kept, setKept] = useState(keptSide), [roomy, setRoomy] = useState(true), [tab, setTab] = useState<'says' | 'session'>('says');
  useLayoutEffect(() => {
    if (!grid) return;
    const see = () => setRoomy(grid.clientWidth >= ROOMY), watch = new ResizeObserver(see);
    see(); watch.observe(grid);
    return () => watch.disconnect();
  }, [grid]);
  const keep = (more: Kept) => { const all = { ...kept, ...more }; setKept(all); try { localStorage.setItem(SIDE, JSON.stringify(all)); } catch { /* 存不了就只在这一次打开里记着 */ } };
  const shown = roomy ? !kept.shut : tab === 'session';
  return {
    setGrid, roomy, tab, shown, share: kept.share, wide: (share: string) => keep({ share }),
    turn: (on: boolean) => {
      if (on === shown) return;
      before();
      if (!roomy) { setTab(on ? 'session' : 'says'); return; }
      // 收起来的留着原来的宽，再打开还停在原来看的地方
      if (!on) grid?.style.setProperty('--wm-rm-was', `${grid.querySelector<HTMLElement>('.wm-rm-side')?.offsetWidth ?? 0}px`);
      keep({ shut: !on });
    },
  };
}

/** 右边那一栏手上的包在最外面：它读到新的，只有右边跟着重画 */
export default function Rooms() {
  const store = useRoomStore(), see = useRef<(who: string) => void>(() => {}), page = useMemo(() => <Page store={store} toSee={see} />, [store]);
  return <RoomDesk store={store} onSee={(who) => see.current(who)}>{page}</RoomDesk>;
}

function Page({ store, toSee }: { store: RoomsStore; toSee: MutableRefObject<(who: string) => void> }) {
  const [params, setParams] = useSearchParams(), { message } = App.useApp();
  const { me, rooms, problem, silent, canvases, settled } = useRooms(store, ({ rooms: all }) => (all?.find((r) => r.id === params.get('room')) ?? all?.find((r) => !isLink(r)))?.id ?? '');
  const mine = me?.id ?? '', main = rooms?.filter((r) => !isLink(r)) ?? [], links = rooms?.filter(isLink) ?? [], room = rooms?.find((r) => r.id === params.get('room')) ?? main[0];
  const hold = useRef<() => void>(() => {}), sideHold = useRef<() => void>(() => {}), before = () => { hold.current(); sideHold.current(); }, side = useSide(before), { roomy, shown } = side, keep = useSyncExternalStore(store.subscribe, () => store.drafted);
  useEffect(() => store.onTold((text) => void message.warning(text, 8)), [store, message]);
  const ready = !!rooms;
  useEffect(() => { if (ready) pageShown('rooms'); }, [ready]);
  /** 要看房里哪一句：点了「等谁定几件」、「回的哪一句」；要看谁的哪一轮：点了「看它怎么做的」 */
  const [look, setLook] = useState<Look>(), [seek, setSeek] = useState<Seek>();
  // 看着哪一位。地址里写着的（刷新过、从别处点过来的）就是那一位；没写的，等各台的清单到齐了再定，定了就不自己跳
  const picked = usePicked(store, room?.id ?? ''), asked = params.get('with') ?? '', member = room?.members.find((m) => m.who.id === picked), there = !!room?.members.some((m) => m.who.id === asked);
  useLayoutEffect(() => { if (room && there) store.aim(room.id, asked); }, [store, room?.id, asked, there]);
  useLayoutEffect(() => { const first = room && settled && !there && !member ? atFirst(room.members) : undefined; if (first) store.aim(room!.id, first.who.id); });
  const go = (id: string, who?: string) => setParams({ room: id, ...(who ? { with: who } : {}) }, { replace: true });
  const enter = (id: string, at?: string) => { setLook(at ? { id: at, at: Date.now() } : undefined); setSeek(undefined); if (!roomy) side.turn(false); go(id, store.draft(id).to); };
  const choose = (who: string) => { store.aim(room!.id, who); go(room!.id, who); }, see = (who: string) => { choose(who); side.turn(true); };
  toSee.current = see;
  /** 开着的这一间，房间上面自己写着；页头只写别的几间 */
  const waits = [...main, ...links].filter((r) => r !== room).flatMap((r) => { const w = waitsOf(r, mine); return w ? [{ ...w, room: r }] : []; });
  const row = (r: Room) => <RoomRow key={r.id} room={r} me={mine} picked={r === room} onPick={() => enter(r.id)} />;
  const tabs = roomy ? undefined : <Segmented value={side.tab} onChange={(v) => side.turn(v === 'session')} options={[{ value: 'says', label: '房里的话' }, { value: 'session', label: <span title={member?.who.full}>{member?.who.name ?? '它'}的会话</span> }]} data-testid="room-tabs" />;
  return <WmPage className="wm-ss wm-rm" tags={waits.length > 0 && <span className="wm-ss-many" data-testid="rooms-many">
    {waits.slice(0, 3).map((w) => <button key={w.room.id} type="button" className="wm-state" data-tone="waiting" onClick={() => enter(w.room.id, w.first)}>{w.room.name}：{w.text}</button>)}
    {waits.length > 3 && <span className="wm-ss-quiet">还有 {waits.length - 3} 间在等</span>}
  </span>}>
    {problem && <Alert showIcon type="warning" message={problem} data-testid="rooms-problem" />}
    {!(problem && !rooms?.length) && <div ref={side.setGrid} className="wm-ss-two wm-rm-grid" data-side={!room ? undefined : !roomy ? side.tab : shown ? 'open' : 'shut'} data-keep={keep || undefined} style={{ '--wm-rm-share': side.share } as CSSProperties}>
      <section className="wm-box" aria-label="房间和房里的人" data-testid="rooms-side">
        <div className="wm-ss-scroll">
          {main.length > 0 && <Part name="房间" n={main.length}>{main.map(row)}</Part>}
          {links.length > 0 && <Others rooms={links} me={mine} open={!!room && isLink(room)}>{links.map(row)}</Others>}
          {room && <People room={room} me={mine} picked={member?.who.id} onPick={see} />}
          {rooms && silent.map((s) => <p key={s.where} className="wm-ss-quiet" data-testid="rooms-silent">{s.where}：{s.text}</p>)}
        </div>
      </section>
      {room ? <RoomBox key={room.id} room={room} me={mine} store={store} look={look} hold={hold} tabs={tabs} member={member} onLook={(id) => setLook({ id, at: Date.now() })} onPick={choose} onSee={see} onHow={(who, spot) => { see(who); setSeek({ who, spot }); }} onShow={roomy && !shown ? () => side.turn(true) : undefined} />
        : <section className="wm-box wm-rm-room" data-testid="rooms-none">{rooms ? <How canvases={canvases} links={links.length} /> : <p className="wm-ss-pad" role="status">正在读房间…</p>}</section>}
      {room && <RoomSession member={member} on={shown} told={(member && room.says?.filter((s) => s.to?.id === member.who.id && s.by.kind === 'person').at(-1)?.at) ?? 0} seek={seek} tabs={tabs} hold={sideHold} before={before} onWide={side.wide} onShut={() => side.turn(false)} />}
      {room && <RoomFile />}
    </div>}
  </WmPage>;
}

const Part = ({ name, n, more, children }: { name: string; n?: number; more?: string; children: ReactNode }) => <section>
  <div className="wm-ss-part"><h2>{name}{n !== undefined && <span className="wm-sec-n">{n}</span>}</h2>{more && <span className="wm-ss-quiet" title={more}>{more}</span>}</div>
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
    <summary className="wm-ss-part"><h2>其他<span className="wm-sec-n">{rooms.length}</span></h2> <span className="wm-ss-quiet" title="直接连着的两三位，只为说得上话，不是一间房">只为说得上话</span>{waits > 0 && <span className="wm-state wm-ss-n" data-tone="waiting">等你定 {waits} 件</span>}</summary>
    <ul>{children}</ul>
  </details>;
}

function RoomRow({ room, me, picked, onPick }: { room: Room; me: string; picked: boolean; onPick: () => void }) {
  const sign = roomSign(room, me), { last, place } = room;
  return <li className="wm-state wm-state-card" data-tone={sign.tone}>
    <button type="button" className="wm-ss-row wm-rm-one" aria-current={picked} onClick={onPick} title={[room.name, place, last && `${whoText(last.by, me)}：${headOf(last.text, 60)}`].filter(Boolean).join('\n')} data-testid="room-row">
      <span className="wm-rm-name"><b>{room.name}</b><Sign {...sign} />{last && <time className="wm-num">{clockOf(last.at)}</time>}</span>
    </button>
  </li>;
}

/** 房里的人：先是能说话的，说不了的收在下面，为什么只写一遍。点哪一位，右边就是它的会话，接着的话也说给它 */
function People({ room, me, picked, onPick }: { room: Room; me: string; picked?: string; onPick: (id: string) => void }) {
  const { members, people, chief } = room, lead = leadOf(members), open = members.filter((m) => m.can), shut = new Map<string, Member[]>(), about = ({ who, line }: Member) => [who.full ?? who.name, line.place, line.words].filter(Boolean).join('\n');
  for (const m of members) if (!m.can) shut.set(m.no ?? '', [...shut.get(m.no ?? '') ?? [], m]);
  const alone = people.length === 1 && people[0].id === chief.id;
  return <Part name="房里的人" n={people.length + members.length} more={alone ? `负责人：${chief.id === me ? '你' : chief.name}` : undefined}>
    {!alone && people.map((p) => <li key={p.id} className="wm-rm-person"><Face who={p} /><b>{whoText(p, me)}</b><span className={p.id === chief.id ? 'wm-rm-tag chief' : 'wm-rm-tag'}>{p.id === chief.id ? '负责人' : '同事'}</span></li>)}
    {open.map((m) => { const { who, line } = m; return <li key={who.id} className="wm-state wm-state-card" data-tone={line.tone} data-state={line.state} data-testid="room-member">
      <button type="button" className="wm-ss-row wm-rm-one" aria-current={who.id === picked} onClick={() => onPick(who.id)} title={about(m)}>
        <Mark harness={who.harness} /><span className="wm-rm-name"><b>{who.name}</b>{lead === m && <span className="wm-ss-watch-tag">牵头</span>}<Sign text={line.sign} tone={line.tone} quiet={line.quiet} state={line.state} /></span>
      </button>
    </li>; })}
    {[...shut].map(([why, all]) => <li key={why} className="wm-rm-shut" data-testid="room-shut">
      <p>{open.length ? `另 ${all.length} 位先说不了：` : `${all.length} 位都先说不了：`}{why}</p>
      <ul>{all.map((m) => <li key={m.who.id}><button type="button" aria-current={m.who.id === picked} onClick={() => onPick(m.who.id)} title={about(m)}><Mark harness={m.who.harness} /><span>{m.who.name}</span>{lead === m && <i>牵头</i>}{m.line.sign === '不在线' && <i>不在线</i>}</button></li>)}</ul>
    </li>)}
  </Part>;
}

/** 停在最底下的，新来的、旁边打开一格变窄了，都还在最底下；他翻上去看着的，停在那一句。hold：旁边就要打开、收起，先按住眼前的 */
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
function useActs(room: Room, me: string, store: RoomsStore, by: ByHand, { back, type, onLook, onHow, onSee }: { back: (words: string, to: { to?: string; about?: string | null }) => void; type: (said: Said) => void; onLook: (id: string) => void; onHow: (who: string, spot: Spot) => void; onSee: (who: string) => void }): Acts {
  const now = useMinute();
  return {
    me, chief: room.chief.id, now, says: room.says ?? [], by, it: (id) => room.members.find((m) => m.who.id === id), onLook, onHow, onSee, onType: type,
    onSettle: (said, picked) => store.settle(room.id, said, picked, byHand(true)),
    onUndo: (at, answer) => { if (answer.soon) void store.undo(room.id, answer, {}); else void by.run(at, (hand) => store.undo(room.id, answer, hand)); },
    onAct: (at, act, said) => {
      if (act === 'quit') store.quit(said.id);
      else if (act === 'again') void by.run(at, (hand) => store.again(room.id, said.id, hand));
      else void by.run(at, async (hand) => { const got = await store.recall(room.id, said.id, hand); if (typeof got === 'string') return got; back(got.words, got); return undefined; });
    },
  };
}

/** onPick：换成看着、说给哪一位；onShow：右边那一栏收着，点了打开 */
function RoomBox({ room, me, store, look, hold, tabs, member, onLook, onPick, onHow, onSee, onShow }: { room: Room; me: string; store: RoomsStore; look?: Look; hold: MutableRefObject<() => void>; tabs?: ReactNode; member?: Member; onLook: (id: string) => void; onPick: (id: string) => void; onHow: (who: string, spot: Spot) => void; onSee: (who: string) => void; onShow?: () => void }) {
  const flow = useRef<HTMLDivElement>(null), box = useRef<TextAreaRef>(null), by = useByHand(), lead = leadOf(room.members), waits = waitsOf(room, me), { says } = room;
  const acts = useActs(room, me, store, by, {
    onLook, onHow, onSee, back: (words, to) => store.giveBack(room.id, { ...to, words }),
    type: (said) => { if (said.by.kind === 'agent') onPick(said.by.id); store.write(room.id, { ...store.draft(room.id), about: said.id }); box.current?.focus(); },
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
  return <section className="wm-box wm-rm-room" aria-label={room.name} data-testid="room">
    <header className="wm-rm-head">
      {tabs ?? <div><h2 title={room.name}>{room.name}</h2><span className="wm-ss-quiet">{[room.place, lead && `牵头：${lead.who.name}`].filter(Boolean).join(' · ')}</span></div>}
      {waits && <button type="button" className="wm-state wm-ss-n" data-tone="waiting" onClick={() => onLook(waits.first)} data-testid="room-waits">{waits.text}</button>}
      {onShow && <Button onClick={onShow} title={member?.who.full} data-testid="room-session-show">看「{member?.who.name ?? '它'}」的会话</Button>}
    </header>
    {room.ledger === false && <p className="wm-rm-note" data-testid="room-ledger">他们互相说的话还看不到：那台换上新版，这里自己就有。</p>}
    <div className="wm-rm-flow" ref={flow} data-conversation-scroll="" data-testid="room-flow">
      {(room.more || shown < entries.length) && <div className="wm-rm-day"><Button size="small" disabled={by.busy} onClick={() => void by.run('older', older)} data-testid="room-older">看更早的</Button><Doing by={by} at="older">正在读…</Doing></div>}
      {entries.slice(-shown).map((e) => ('text' in e ? <p key={e.key} className="wm-rm-day">{e.text}</p> : e.kind === 'aside' ? <Aside key={e.key} withId={e.withId} says={e.says} acts={acts} /> : <SaidRow key={e.key} said={e.said} acts={acts} />))}
      {!entries.length && <p className="wm-ss-quiet wm-rm-day" role="status">{!says || room.reading ? '正在读这间房里说过的话…' : '这间房里还没说过话。在下面说一句，谁收到了、谁在做、做完回了什么，都摆在这里。'}</p>}
      {room.trouble && <p className="wm-ss-quiet wm-rm-day" data-testid="room-trouble">{room.trouble}</p>}
    </div>
    <SayBox room={room} me={me} store={store} box={box} onPick={onPick} />
  </section>;
}

/** 说给谁，一次一位，就是右边看着的那一位；没点过名的归牵头，牵头的说不进去，先给名单上头一位说得进去的。框里有写给别的一位的话，写明现在会发给谁。
 *  它正有一件等看着的人定，这一句就算回那一件，写在旁边，不算的点一下去掉。现成的话点一下放进框里，他看过再发 */
function SayBox({ room, me, store, box, onPick }: { room: Room; me: string; store: RoomsStore; box: RefObject<TextAreaRef>; onPick: (id: string) => void }) {
  const draft = useDraft(store, room.id), { members } = room, [every, setEvery] = useState(false), open = members.filter((m) => m.can), lead = leadOf(members), at = members.find((m) => m.who.id === draft.to), to = at ? (at.can ? at : undefined) : firstTo(members), text = draft.words.trim();
  /** 换过人没有：换了，「发给谁」那几个字亮一下；刚打开的那一位不亮 */
  const last = useRef(to?.who.id), turned = useRef(false);
  if (to && last.current !== to.who.id) { turned.current ||= !!last.current; last.current = to.who.id; }
  const stray = members.find((m) => m.who.id === strayOf(draft)), about = to && aboutIn(room.says ?? [], to.who.id, me, draft.about), again = about?.ask && !about.ask.left ? insteads(about.ask) : undefined, ready = again ?? PHRASES.map((p) => ({ button: p, words: p }));
  const write = (more: { words?: string; about?: string | null }) => store.write(room.id, { ...draft, to: draft.to ?? to?.who.id, why: undefined, ...more });
  if (!open.length) return <footer className="wm-rm-say"><p className="wm-ss-quiet" data-testid="room-mute">这间房里现在还没有说得进话的，左边写着为什么。</p></footer>;
  return <footer className="wm-rm-say">
    <div className="wm-rm-to" role="radiogroup" aria-label="说给谁">
      <span>说给</span>
      {open.map((m) => <button key={m.who.id} type="button" role="radio" aria-checked={m === to} className="wm-pick" title={m.who.full ?? m.who.name} onClick={() => { if (m !== to || !draft.to) onPick(m.who.id); }} data-testid="room-to"><b>{m.who.name}</b>{m === lead && <small>牵头</small>}</button>)}
      {about && <span className="wm-rm-about" data-testid="room-about">回{quoteHead(about.ask?.ask ?? about.text, 10)}<Button onClick={() => write({ about: null })}>不回这句</Button></span>}
    </div>
    {at && !to && <p className="wm-ss-quiet" data-testid="room-mute-one">「{at.who.name}」先说不了：{at.no}要说给别人，点上面一位。</p>}
    {stray && <p className="wm-state wm-rm-stray" data-tone="waiting" data-testid="room-for"><span>框里有写给「{stray.who.name}」的话{to && `，现在会发给「${to.who.name}」`}。</span><Button onClick={() => onPick(stray.who.id)} title={`换回「${stray.who.name}」`}>换回去</Button></p>}
    {draft.why && <Alert showIcon type="warning" message={draft.why} data-testid="room-why" />}
    <Input.TextArea ref={box} value={draft.words} onChange={(e) => write({ words: e.target.value })} autoSize={{ minRows: 1, maxRows: 5 }} placeholder={to ? '对房里说' : '先点上面一位'} aria-label="说的话" data-testid="room-words" />
    <div className="wm-rm-go">
      <div className="wm-rm-ready">{(every || again ? ready : ready.slice(0, 2)).map((p) => <Button key={p.button} title={p.words} onClick={() => write({ words: addPhrase(draft.words, p.words, ready.map((r) => r.words)) })}>{p.button}</Button>)}
        {!again && <Button onClick={() => setEvery(!every)} data-testid="room-ready-more">{every ? '收起' : '更多'}</Button>}</div>
      <Button type="primary" icon={<SendOutlined />} disabled={!text || !to} title={to?.who.full ?? to?.who.name} onClick={() => { if (to) void store.send(room.id, to.who.id, about ? { re: about.id } : {}, byHand(true)); }} data-testid="room-send"><span>{to ? <>发给<b key={to.who.id} data-turned={turned.current || undefined}>{to.who.name}</b></> : '发出'}</span></Button>
    </div>
  </footer>;
}
