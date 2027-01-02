/**
 * 「开一个新会话」：会话页右边那一块（/sessions?new=1）。挑在哪开、哪个文件夹、动手前问不问他，写第一句话；下面是最近关掉的，点一下接着用。
 * 只用鼠标就能开：第一句话有现成的，也可以不写，开好了再说。写了一半、没开成的都留着（web/src/open-draft.ts），去看一眼别的会话，回来还在。
 * 能开在哪、没开成怎么说，判断在 web/src/session-open.ts；开出来的能在那台电脑上改文件、跑命令，每次由服务端核是不是他本人亲手点的。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Checkbox, Input, Select, Skeleton } from 'antd';
import { openDraft, type OpenDraft } from '../open-draft';
import { requestId, type SessionProblem, type SessionResult } from '../seat-session';
import { asksFirst, getOffer, newIn, openSession, OPENERS, pathParts, shutIn, spotsIn, startSession, takeUp, type Offer, type Shut } from '../session-open';
import { addPhrase, inPlace, muteText, placesOf, siteOf, type NodeList, type Row } from '../sessions-view';
import { unseenIn } from '../unseen';
import { Doing, useByHand } from './ByHand';
import Pick from './Pick';
import RelTime from './RelTime';
import SessionOrigin, { HarnessLabel } from './SessionOrigin';

/** 开好了去哪个会话。words、why：先写好的第一句没说成，字放进它的输入框，写明为什么 */
export interface Landing { node: string; id: string; words?: string; why?: SessionProblem }

/** 各台一起问，最多等这么久就先画出来；慢的那台后到，接在后面 */
const PATIENCE = 3_000;
/** 先摆这么多个，别的点一下再摊开；选中的那个一直摆着 */
const FEW = 8;
const few = <T extends object>(all: readonly T[], open: boolean, on?: T): T[] => all.filter((x, i) => open || i < FEW || x === on);

const SKIPS = '勾上，它改文件、跑命令就不每步都问你。它问的选择题，还是等你答。';
/** 「跳过权限」：不勾，改文件、跑命令每一步都问他 */
const Skip = ({ on, off, set }: { on: boolean; off: boolean; set: (on: boolean) => void }) => <Checkbox className="wm-open-skip" title={SKIPS} checked={on} disabled={off} onChange={(e) => set(e.target.checked)} data-testid="open-skip">跳过权限</Checkbox>;

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section aria-label={title}><h3>{title}</h3>{children}</section>;

export default function OpenSession({ lists, me, onOpened, onBack }: { lists: readonly NodeList[]; me: string; onOpened: (to: Landing) => void; onBack: () => void }) {
  const [book] = useState(() => openDraft(me)), [draft, setDraft] = useState(book.get);
  const put = (next: Partial<OpenDraft>) => setDraft(book.set(next));

  // 能开什么，打开这一页时问一次，不轮询；那台说选的已经没有了，再问它一次
  const [offers, setOffers] = useState<ReadonlyMap<string, SessionResult<Offer>>>(new Map()), [late, setLate] = useState(false), page = useRef<{ signal: AbortSignal; asked: Set<string> }>(undefined);
  useEffect(() => {
    const mine = new AbortController(), timer = setTimeout(() => setLate(true), PATIENCE);
    page.current = { signal: mine.signal, asked: new Set() };
    return () => { mine.abort(); clearTimeout(timer); };
  }, []);
  const ask = useCallback(async (node: string) => {
    const { signal } = page.current!, r = await getOffer(node, signal);
    if (!signal.aborted) setOffers((all) => new Map(all).set(node, r));
  }, []);
  const nodes = lists.filter(({ node }) => node.paired && node.voice).map(({ node }) => node.id), key = nodes.join(' ');
  useEffect(() => { for (const id of nodes) if (!page.current!.asked.has(id)) { page.current!.asked.add(id); void ask(id); } }, [key, ask]);

  const { spots: found, shut } = useMemo(() => spotsIn(lists, new Map([...offers].flatMap(([id, r]) => (r.ok ? [[id, r.data] as const] : [])))), [lists, offers]);
  /** 摆出来过的不挪位置：手上正要点的不会跳走 */
  const laid = useRef<readonly string[]>([]), drawn = laid.current.length > 0 || late || nodes.every((id) => offers.has(id)), spots = inPlace(laid.current, found);
  if (drawn) laid.current = spots.map((s) => s.key);
  /** 头一次画出来，没选过的、选过的那一处这会儿没有的，先替他选第一处。以后那一处没有了就要他自己再选，不在手底下换成别的 */
  const chosen = useRef(false), spot = spots.find((s) => s.key === draft.spot) ?? (chosen.current ? undefined : spots[0]);
  useEffect(() => { if (drawn && spot && !chosen.current) { chosen.current = true; put({ spot: spot.key }); } }, [drawn, spot?.key]);
  const folder = spot?.folders.find((f) => f.id === draft.folder) ?? (spot?.folders.length === 1 ? spot.folders[0] : undefined);
  const role = [draft.role, folder?.role].find((id) => spot?.roles.some((r) => r.id === id)) ?? '', asks = draft.asks ?? asksFirst(spot?.harness ?? '');
  /** 开不了的几台，一个缘故写一行 */
  const places = placesOf(lists), unable = new Map<string, string[]>();
  for (const { node } of lists) {
    const r = offers.get(node.id), why = !node.paired || !node.voice ? '市场还不能替你在那台上开，要先配对' : !r ? '还没应答，应答了会接在上面' : r.ok ? '' : r.text;
    if (why) unable.set(why, [...(unable.get(why) ?? []), places.get(node.id)!.where]);
  }

  const by = useByHand(), [all, setAll] = useState({ folders: false, shut: false }), below = useRef<HTMLDivElement>(null);
  /** 那台 DSH 开成了，没接进网络：在这里看不了、说不了话 */
  const [alone, setAlone] = useState<{ node: string; id: string } | null>(null);
  const begin = () => by.run('new', async (hand, signal, waits, tell) => {
    if (!spot || !folder) return undefined;
    setAlone(null);
    const { words } = book.get(), made = await startSession(spot.node, newIn(spot, folder, { role, asks }), spot.harness, book, hand, signal, waits, () => tell('开好了，正在发第一句…'));
    if (signal.aborted) return undefined;
    setDraft(book.get());
    if (!made.ok) { if (made.stale) void ask(spot.node); return made.text; }
    const { id, joined, queued, unsaid } = made;
    if (!joined) { setAlone({ node: spot.node, id }); return undefined; }
    // 说成了的，窗口里先照样摆着，等在它的记录里看到了再撤
    if (words.trim() && unsaid === undefined) unseenIn(me, `${spot.desk?.machine ?? spot.node} ${id}`).keep([{ id: requestId(), placement: queued ? 'queued' : 'transcript', time: Date.now(), text: words, after: -1 }]);
    onOpened({ node: spot.node, id, ...(unsaid === undefined ? {} : { words, why: unsaid }) });
    return undefined;
  });
  const resume = (s: Shut) => by.run(s.key, async (hand, signal, waits) => {
    const made = await openSession(s.node, takeUp(s, skips.get(s.key)), s.harness, book, hand, signal, waits);
    if (signal.aborted) return undefined;
    if (!made.ok) { if (made.stale) void ask(s.node); return made.text; }
    // 上面写着的第一句不是说给它的，留着
    book.set({ sent: undefined });
    onOpened({ node: s.node, id: made.id });
    return undefined;
  });

  /** 接着用的那几个，他勾过、取消过「跳过权限」的 */
  const [skips, setSkips] = useState<ReadonlyMap<string, boolean>>(new Map());
  const near = spot && !spot.desk, folders = few(spot?.folders ?? [], all.folders, folder), closed = few(shut, all.shut), said = !!draft.words.trim();
  return <>
    <header className="wm-state wm-ss-head">
      <div className="wm-ss-who"><h2>开一个新会话</h2></div>
      {drawn && shut.length > 0 && <div className="wm-ss-acts"><Button size="small" onClick={() => below.current?.scrollIntoView({ block: 'start' })} data-testid="open-to-shut">最近关掉的 {shut.length} 个</Button></div>}
    </header>
    {!drawn ? <Skeleton active className="wm-ss-pad" data-testid="open-reading" /> : <div className="wm-ss-open" data-testid="open-session">
      {!spots.length ? <p className="wm-ss-quiet" data-testid="open-nowhere">现在没有一台能从这里开。{unable.size ? '缘故写在下面。' : '要在那台电脑上先让它从网页开会话，或者把那台的 DSH 接进来。'}</p>
        : <Part title="在哪开"><div className="wm-pick-grid">{spots.map((s) => <Pick key={s.key} on={s === spot} name={<HarnessLabel source={s.harness} />} more={s.where} title={s.place} off={by.busy} testId="open-spot"
          onPick={() => { setAll({ ...all, folders: false }); put({ spot: s.key, role: undefined, asks: undefined }); }} />)}</div></Part>}
      {spot && <>
        <Part title={near ? '在哪个工作区' : '在哪个文件夹'}>
          <div className="wm-pick-grid">{folders.map((f) => <Pick key={f.id} on={f === folder} name={f.name} more={f.under} title={f.path} off={by.busy} testId="open-folder" onPick={() => put({ spot: spot.key, folder: f.id, role: undefined })} />)}</div>
          {folders.length < spot.folders.length && <Button type="link" size="small" onClick={() => setAll({ ...all, folders: true })} data-testid="open-more-folders">再看 {spot.folders.length - folders.length} 个</Button>}
        </Part>
        {near ? spot.roles.length > 0 && <Part title="用哪个角色"><Select value={role} disabled={by.busy} popupMatchSelectWidth={false} className="wm-open-role" aria-label="用哪个角色" onChange={(to: string) => put({ role: to })} data-testid="open-role"
          options={[{ value: '', label: '照那台平常的' }, ...spot.roles.map((r) => ({ value: r.id, label: r.name }))]} /></Part>
          : <Part title="它要改文件、跑命令的时候"><Skip on={!asks} off={by.busy} set={(on) => put({ asks: !on })} /> <span className="wm-ss-quiet">{SKIPS}</span></Part>}
        <Part title="第一句话（可以不写，开好了再说）">
          <div className="wm-ss-phrases">{OPENERS.map((p) => <Button key={p} size="small" disabled={by.busy} onClick={() => put({ words: addPhrase(draft.words, p, OPENERS) })} data-testid="open-phrase">{p}</Button>)}</div>
          <Input.TextArea value={draft.words} disabled={by.busy} onChange={(e) => put({ words: e.target.value })} maxLength={8000} autoSize={{ minRows: 3, maxRows: 10 }} aria-label="第一句话" placeholder="想让它先做什么" data-testid="open-words" />
        </Part>
      </>}
      {unable.size > 0 && <div>{[...unable].map(([why, names]) => <p key={why} className="wm-ss-quiet" data-testid="open-unable">{names.join('、')}：{why}</p>)}</div>}
      {shut.length > 0 && <div ref={below}><Part title="最近关掉的，接着用">
        <p className="wm-ss-quiet">「跳过权限」{SKIPS}</p>
        <ul data-testid="open-shut">{closed.map((s) => <li key={s.key} className="wm-state-card wm-state">
          <div className="wm-ss-out"><div className="wm-ss-row"><SessionOrigin row={s} heading={<span className="wm-ss-name"><b title={s.name}>{s.name}</b>{s.at ? <RelTime value={new Date(s.at).toISOString()} /> : null}</span>}>{[s.where, s.folder && pathParts(s.folder).name].filter(Boolean).join(' · ')}</SessionOrigin></div>
            <Skip on={skips.get(s.key) ?? !asksFirst(s.harness)} off={by.busy} set={(on) => setSkips(new Map(skips).set(s.key, on))} />
            <Button size="small" disabled={by.busy} onClick={() => { void resume(s); }} data-testid="open-resume">接着用</Button></div>
          {by.now?.at === s.key && <div className="wm-open-doing"><Doing by={by} at={s.key}>正在接上…</Doing></div>}
        </li>)}</ul>
        {closed.length < shut.length && <Button type="link" size="small" onClick={() => setAll({ ...all, shut: true })} data-testid="open-more-shut">再看 {shut.length - closed.length} 个</Button>}
      </Part></div>}
    </div>}
    <footer className="wm-ss-foot">
      {alone && <Alert showIcon type="info" data-testid="open-alone" message={`开好了。它没接进网络，在这里说不了话，到那台 DSH 里打开它。${said ? '第一句话还在上面，可以带过去。' : ''}`}
        action={<Button size="small" {...siteOf({ id: alone.id, name: '', site: lists.find((l) => l.node.id === alone.node)?.node.url, direct: true })} target="_blank" rel="noopener noreferrer">在 DSH 打开</Button>} />}
      <Doing by={by} at="new">正在开…</Doing>
      <div className="wm-open-acts">
        {spots.length > 0 && <Button type="primary" disabled={!folder || by.busy} onClick={() => { void begin(); }} data-testid="open-go">{said ? '开好并发出' : '开新会话'}</Button>}
        <Button onClick={onBack} data-testid="open-back">返回</Button>
        {drawn && spots.length > 0 && !folder && <span className="wm-ss-quiet" data-testid="open-need">{!spot ? '先选在哪开' : near ? '先选一个工作区' : '先选一个文件夹'}</span>}
      </div>
    </footer>
  </>;
}

/** 没开着的：写明去哪打开；还能从这里接着用的，给一个按钮。刚关掉的那台要过半分钟才列出来：没有就再问一次 */
export function TakeUp({ row, me, onOpened }: { row: Row; me: string; onOpened: (to: Landing) => void }) {
  const by = useByHand(), [shut, setShut] = useState<ReturnType<typeof shutIn>>(), [skips, setSkips] = useState<boolean>();
  useEffect(() => {
    const mine = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (more: boolean) => {
      const r = await getOffer(row.node, mine.signal), found = r.ok ? shutIn(r.data, row.id) : undefined;
      if (mine.signal.aborted) return;
      if (found) setShut(found); else if (more) timer = setTimeout(() => { void look(false); }, 35_000);
    };
    void look(true);
    return () => { mine.abort(); clearTimeout(timer); };
  }, [row.node, row.id]);
  const how = <p className="wm-ss-pad wm-ss-quiet" data-testid="session-mute">{muteText(row, true, !!shut)}</p>;
  if (!shut) return how;
  return <>{how}<div className="wm-open-doing" data-testid="session-take-up">
    <Button type="primary" disabled={by.busy} onClick={() => { void by.run('', async (hand, signal, waits) => {
      const book = openDraft(me), made = await openSession(row.node, takeUp(shut, skips), shut.harness, book, hand, signal, waits);
      if (signal.aborted) return undefined;
      if (!made.ok) return made.text;
      book.set({ sent: undefined });
      onOpened({ node: row.node, id: made.id });
      // 接上了。那台报上来以前，清单上还是没开着：这几秒别让他再点一次。报上来，这里就换成输入框
      return new Promise<undefined>((done) => { setTimeout(done, 20_000); });
    }); }}>接着用</Button>
    <Skip on={skips ?? !asksFirst(shut.harness)} off={by.busy} set={setSkips} />
    <Doing by={by} at="">正在接上…</Doing>
  </div></>;
}
