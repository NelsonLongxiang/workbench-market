/**
 * 各台机器上的会话，读成一张清单：各节点报来的、停下来的停在哪、有没有让他选、替他拟好的草稿、他看到哪儿了。
 * 「会话」页和全景读的是同一份，两处说的个数、谁在等他就不会两样。怎么分、怎么排在 web/src/sessions-view.ts。
 * 从一页到另一页，先摆上一页读到的，再在后面接着读：只留在内存里，换了人就丢（web/src/api.ts 的 carry）。
 * 以前问过他、他还没答的几件，另在后台跟着看（web/src/use-asks.ts），添在这张清单上。
 * 看到哪儿了、钉了哪几个，记在这个人的浏览器里：只有会话编号和时刻，没有内容，也不告诉服务端。
 * 这几样里要他动手的有几件也在这里数，侧栏的角标加上它（sideCount）：全景的那一句、单子的标题、角标是同一个数。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import { carry, loginNow } from './api';
import type { Choice } from './choice-view';
import { getChoice, getDrafts, getNodes, getSessions, getTail } from './node-session';
import type { Watching } from './owner-asks';
import type { SessionProblem } from './seat-session';
import { allRows, lookFirst, MARKS_KEY, marksText, near, newMarks, parseMarks, seenTo, tellsAsks, withAnswered, withChoice, withDrafts, withLive, withTail, worthAsk, worthLook, worthScan, type Live, type Looked, type Marks, type NodeList, type NodeRow, type Row, type SessionRow, type SessionWatch, type Tail } from './sessions-view';
import { takenOut } from './todo-send';
import { inOrder, isOlder, sideTodos, type Placed } from './todo-view';
import { useAsks } from './use-asks';
import { useRepeat } from './use-repeat';

/** 去会话里看到的：停在哪、有没有停下来让他选；again 是没读到、几时再试；fresh 是刚重置过、新的记录还没看 */
type Found = Record<string, Tail & Looked & { again?: number; fresh?: true }>;
/** list：等他发的草稿、请他办的事；asked：几时去问的 */
export interface Drafts { list: readonly Placed[]; asked: number }
/** 离开一页时留给下一页的。read：往前翻过的，各翻到清单的哪一刻；asks：问过他的几件跟到哪了；began：从哪一刻等起；clear：清单在那一页摆出来过；whole：每个停在哪都看清过 */
interface Kept { who: string; lists: NodeList[]; drafts: Drafts | null; found: Found; read: ReadonlyMap<string, number>; asks: Watching; began: number; clear: boolean; whole: boolean }
const KEPT = 'sessions', SIDE = 'todo-side';
/** 会话、草稿、配对这几样里要他动手的有几件，最近一次数的；一台都没接通、不是市场属主的，没有。换了人一起丢（web/src/api.ts 的 carry） */
const watching = new Set<() => void>();
export const sideCount = { get: () => carry.get<number>(SIDE), subscribe: (on: () => void) => { watching.add(on); return () => { watching.delete(on); }; } };
const tellSide = (n?: number) => { if (n !== sideCount.get()) { carry.set(SIDE, n); for (const on of [...watching]) on(); } };
/** 留着的清单多久以内还拿来先摆：再旧的，谁在等他多半变了 */
const FRESH = 60_000;
/** 摆上一页读到的。先问到了有哪几台、还没读到会话的，补上那时候的 */
const sameNode = (a: NodeRow, b: NodeRow) => a.id === b.id && a.url === b.url && a.paired === b.paired;
const fill = (now: NodeList[] | null, kept: NodeList[]): NodeList[] => (now ? now.map((l) => (l.sessions === null && !l.problem ? { ...l, ...kept.find((k) => sameNode(k.node, l.node)), node: l.node } : l)) : kept);
/** 头一次：各台的清单、停下来的停在哪都看清了再一起摆，哪台慢，最多等这么久。从真的开始读算起：开在后台的标签页不读，等他翻到这一页再数 */
const PATIENCE = 2_500;
/** 各台的清单都读齐了，会话页最多再等这么久就先摆：停在哪要一个个去会话里看，几十个看完常常不止两三秒。没看完的写明还有几个，看完了一起换 */
const SOON = 600;

/** 看到哪儿了、钉了哪几个；第三个是问清了是谁、读出来了没有。浏览器不让存，就只在这一页里记着。onWho：问清是谁的那一下，和读出来的一起摆 */
function useMarks(on: boolean, onWho: (who: string) => void) {
  const [marks, setMarks] = useState(() => newMarks(Date.now()));
  const [known, setKnown] = useState(false);
  const now = useRef(marks), who = useRef(''), told = useRef(onWho);
  told.current = onWho;
  const stored = () => { try { return parseMarks(localStorage.getItem(MARKS_KEY), who.current); } catch { return null; } };
  useEffect(() => {
    if (!on) return;
    let live = true;
    void loginNow().then((login) => { if (live) { who.current = login; setMarks(now.current = stored() ?? now.current); setKnown(true); told.current(login); } });
    return () => { live = false; };
  }, [on]);
  /** 先读一遍存着的再改：别的标签页也在记 */
  const change = useCallback((to: (m: Marks) => Marks) => {
    const was = stored() ?? now.current, next = to(was);
    if (next === was) return;
    setMarks(now.current = next);
    try { if (who.current) localStorage.setItem(MARKS_KEY, marksText(who.current, next)); } catch { /* 存不了就只在这一页里算数 */ }
  }, []);
  return [marks, change, known, who] as const;
}

/** 记下一个会话停在哪；这次没读到它说话，最后一句就留着上次的。从头到尾都读到了还没有的，是记录换过了（重置过）：不留 */
const put = (all: Found, { key, at }: Row, tail: Tail): Found => {
  const was = all[key], now = { ...tail, said: tail.said ?? (tail.whole ? undefined : was?.said), at, upTo: was?.upTo, choice: was?.choice };
  return JSON.stringify(was) === JSON.stringify(now) ? all : { ...all, [key]: now };
};
/** 记下它有没有停下来让他选；看不出来的（undefined）留着上次的 */
const putChoice = (all: Found, { key, at }: Row, choice?: Choice | null): Found => ({ ...all, [key]: { ...all[key], upTo: at, ...(choice === undefined ? {} : { choice }) } });
/** 隔了这么久没读到清单：标签页被盖住了，或者那台没应答，中间问过什么没看见 */
const GAP = 90_000;

/** 去会话里看一眼，补到清单上：停下来的看停在哪，记录停住了的看是不是在等他选。几个一起来（node-session.ts 的 BEHIND）；记录没再变就不重看，没读到的过一分钟再试。正开着的（picked）让他选没有，由窗口说 */
function useLooks(rows: Row[], marks: Marks, reading: boolean, picked: string, read: MutableRefObject<Map<string, number>>) {
  const [found, setFound] = useState<Found>({});
  const note = useCallback((r: Row, tail: Tail) => setFound((all) => put(all, r, tail)), []);
  const noteChoice = useCallback((r: Row, choice?: Choice | null) => setFound((all) => putChoice(all, r, choice)), []);
  /** 刚重置过：以前在它的记录里看到的都不算了，连着没等到你选的那几题；正摆着的那一行也不再留着等看清楚 */
  const forget = useCallback(({ key }: Row) => setFound((all) => ({ ...all, [key]: { fresh: true } })), []);
  /** 窗口开着、已经说过的那个：它读得更勤，不用另外去看，看到的也不拿来盖掉它说的 */
  const told = (all: Found, r: Row) => r.key === latest.current.picked && all[r.key]?.upTo !== undefined;
  const stops = (r: Row) => worthLook(r, marks) && found[r.key]?.at !== r.at, asks = (r: Row) => !told(found, r) && worthAsk(r, found[r.key]);
  const latest = useRef({ rows, marks, reading, picked, stops, asks });
  latest.current = { rows, marks, reading, picked, stops, asks };
  /** 正在看的几遍，各看到了什么。没看完就离开这一页的，看到的留给下一页（half），不从头再看；没看完清单就先摆了的，看到的先用上（flush） */
  const going = useRef(new Set<((all: Found) => Found)[]>());
  const half = useCallback((all: Found) => [...going.current].flat().reduce((now, add) => add(now), all), []);
  const apply = useCallback((got: ((all: Found) => Found)[]) => { const saw = got.splice(0); if (saw.length) setFound((all) => saw.reduce((now, add) => add(now), all)); }, []);
  const flush = useCallback(() => going.current.forEach(apply), [apply]);
  /** 该看的看一遍，一起摆上去：清单只挪一次，不一个个往上冒。先看你还没看过的、刚动过的 */
  const sweep = async (signal: AbortSignal, due: 'stops' | 'asks', look: (r: Row) => Promise<((all: Found) => Found) | null>) => {
    const asked = new Set<string>(), got: ((all: Found) => Found)[] = [], until = Date.now() + 1_500;
    going.current.add(got);
    const next = async () => {
      while (!signal.aborted) {
        const r = lookFirst(latest.current.rows.filter((x) => !asked.has(x.key) && (found[x.key]?.again ?? 0) < Date.now() && latest.current[due](x)), latest.current.marks);
        // 别的机器的清单还在路上：等一等，一起看完再摆
        if (!r && latest.current.reading && Date.now() < until) { await new Promise((on) => { setTimeout(on, 50); }); continue; }
        if (!r) return;
        asked.add(r.key);
        const saw = await look(r);
        if (signal.aborted) return;
        got.push(saw ?? ((all) => ({ ...all, [r.key]: { ...all[r.key], again: Date.now() + 60_000 } })));
      }
    };
    await Promise.all(Array.from({ length: 6 }, next));
    going.current.delete(got);
    apply(got);
  };
  useRepeat((signal) => sweep(signal, 'stops', async (r) => {
    const answer = await getTail(r.node, r.id, signal, seenTo(latest.current.marks, r.key));
    return answer.ok ? (all) => put(all, r, answer.data) : null;
  }), 1_000, rows.some(stops));
  // 在干活的，停住了才看，几时停住只有钟知道，所以一直转着
  useRepeat((signal) => sweep(signal, 'asks', async (r) => {
    // 刚才在等他选、又动了的：翻到问的那一件为止，看等到人没有
    const was = found[r.key]?.choice, answer = await getChoice(r.node, r.id, signal, was && !was.over ? was.at : undefined);
    return answer.ok ? (all) => (told(all, r) ? all : putChoice(all, r, answer.data)) : null;
  }), 1_000, rows.some((r) => asks(r) || (r.state === 'working' && near(r))));
  /** 还有没看过第一遍的：停在哪、是不是在等他选；left：还剩几个 */
  const first = (due: (r: Row) => boolean) => rows.filter((r) => due(r) && !found[r.key]?.again).length;
  const looking = first(stops) > 0, asking = first(asks) > 0, left = first((r) => stops(r) || asks(r));

  /** 你上次看过以后动过的，往前多翻几页：有没有让你选过、过了时间没人答。连着每一步一起读，重得多，所以清单摆好了再在后面慢慢翻，一次两个，一个只翻一遍，没读到的过一分钟再试；
   *  以后一直读得到清单的，上面那样就看得见，隔了一阵没读到的再翻一遍 */
  useRepeat(async (signal) => {
    const { rows: all, marks: seen, picked: open } = latest.current;
    const todo = all.filter((r) => r.asked - (read.current.get(r.key) ?? 0) > GAP && r.key !== open && worthScan(r, seen));
    for (const r of all) if (!todo.includes(r)) read.current.set(r.key, r.asked);
    const next = async () => {
      for (let r = todo.shift(); r; r = todo.shift()) {
        const row = r, answer = await getChoice(row.node, row.id, signal, seenTo(seen, row.key) - 600_000);
        if (signal.aborted) return;
        read.current.set(row.key, answer.ok ? row.asked : row.asked - GAP + 60_000);
        if (answer.ok && answer.data) setFound((all) => (told(all, row) ? all : putChoice(all, row, answer.data)));
      }
    };
    await Promise.all([next(), next()]);
  }, 5_000, rows.length > 0 && !reading && !looking && !asking);

  /** 摆出来过的样子。停着的又动过了，等去看清楚再换：在等你的那个又被别的智能体插了一句，不先跳走再跳回来；在等你选的也一样 */
  const shown = useRef(new Map<string, Row>());
  const now = useMemo(() => rows.map((r) => {
    const was = shown.current.get(r.key), saw = found[r.key], chose = saw?.choice && !saw.choice.over && saw.upTo !== r.at && !tellsAsks(r) && !told(found, r);
    return was && ((worthLook(r, marks) && saw?.at !== r.at) || chose) && !saw?.again && !saw?.fresh ? (was.name === r.name ? was : { ...was, name: r.name }) : withChoice(withTail(r, saw, marks), saw, marks);
  }), [rows, found, marks, picked]);
  useEffect(() => { shown.current = new Map(now.map((r) => [r.key, r])); }, [now]);
  return { rows: now, looking, asking, left, note, noteChoice, forget, found, setFound, half, flush };
}

/** on：该不该读，不是市场属主的一条请求都不发；pickOf：哪一个正在窗口里开着；live：窗口刚读到它在做什么 */
export function useSessions(on: boolean, pickOf: (all: Row[]) => Row | undefined = () => undefined, live?: Live) {
  const [lists, setLists] = useState<NodeList[] | null>(null);
  const [problem, setProblem] = useState<SessionProblem | null>(null);
  /** 等他发的草稿，各台机器的一起问；没读成就留着上次的，一次都没读成过的 asked 是 0 */
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const read = useRef(new Map<string, number>());
  /** 上一页读到的，是这个人的才用。清单放久了的不摆，去会话里看到的还作数：那以后没动过的不用再看 */
  const [marks, change, known, who] = useMarks(on, (login) => {
    const kept = login ? carry.get<Kept>(KEPT) : undefined, mine = kept?.who === login ? kept : undefined;
    if (login) begin(login, mine?.asks);
    if (!mine) return;
    read.current = new Map([...mine.read, ...read.current]);
    setFound((now) => ({ ...mine.found, ...now }));
    if (Date.now() - Math.max(0, ...mine.lists.map((l) => l.asked ?? 0)) < FRESH) {
      setLists((now) => fill(now, mine.lists)); setDrafts((now) => now ?? mine.drafts);
      // 上一页摆出来过的，这一页接着摆；等了一半的接着等，都不从头再等一遍
      if (mine.clear) clear.current = true;
      if (mine.whole) whole.current = true;
      setBegan(mine.began); if (Date.now() - mine.began >= PATIENCE) setLate(true);
    }
  });

  /** 读一个节点；没应答就留着上次读到的，写明没应答。同时读了两次，先问的后到，不拿旧的盖新的 */
  const readNode = useCallback(async (node: NodeRow, signal: AbortSignal) => {
    const asked = Date.now(), r = await getSessions(node.id, signal);
    if (!signal.aborted) setLists((all) => all && all.map((l) => {
      if (!sameNode(l.node, node) || (l.asked ?? 0) > asked) return l;
      if (r.ok) return { node, ...r.data, asked };
      // 撤权、撤销配对时不展示旧会话。线路一时没应答才沿用原来的清单。
      return r.unavailable ? { node, sessions: null, problem: r.text, asked } : { ...l, problem: r.text };
    }));
  }, []);
  const [began, setBegan] = useState(0), [late, setLate] = useState(false), [soon, setSoon] = useState(false);
  /** 有哪几台、各台给没给哪几样委托，再各读各的。刚在那台上点过「允许」的，页面叫它马上再读一遍（nodesAgain） */
  const nodesAt = useRef(0), readNodes = useCallback(async (signal: AbortSignal) => {
    setBegan((was) => was || Date.now());
    const asked = Date.now(), r = await getNodes(signal);
    if (signal.aborted || nodesAt.current > asked) return;
    nodesAt.current = asked;
    setProblem(r.ok ? null : r);
    if (!r.ok) { if (r.unavailable) setLists(null); return; }
    setLists((old) => r.data.map((node) => node.paired
      ? { sessions: null, ...old?.find((l) => sameNode(l.node, node)), node }
      : { node, sessions: null, problem: '市场还没和它接通，要管理员配对。' }));
    // 一个节点一个请求：哪台慢、哪台没应答，不拖住别的
    await Promise.all(r.data.filter((n) => n.paired).map((n) => readNode(n, signal)));
  }, [readNode]);
  useRepeat(readNodes, 30_000, on);
  const readDrafts = useCallback(async (signal: AbortSignal) => {
    const asked = Date.now(), r = await getDrafts(signal);
    if (!signal.aborted) setDrafts((was) => (!r.ok ? was ?? { list: [], asked: 0 } : was && was.asked > asked ? was : { list: r.data, asked }));
  }, []);
  useRepeat(readDrafts, 15_000, on && !!lists?.length);
  /** 办了一件事马上再读一遍的，离开这一页就不等了 */
  const page = useRef(new AbortController());
  useEffect(() => { const now = page.current = new AbortController(); return () => now.abort(); }, []);
  const again = useCallback((id: string) => {
    const node = latest.current?.find((l) => l.node.id === id)?.node;
    if (node?.paired) return readNode(node, page.current.signal);
  }, [readNode]);
  /** 在这里办成了一件，清单上那一行当时就改，不等那台再报：另一页上的也跟着是新的 */
  const setRow = useCallback((nodeId: string, sessionId: string, to: (s: SessionRow) => SessionRow) => {
    setLists((all) => all && all.map((l) => (l.node.id === nodeId && l.sessions ? { ...l, sessions: l.sessions.map((s) => (s.id === sessionId ? to(s) : s)) } : l)));
  }, []);
  /** 改了名：列表、标题、首页的卡片一起换上新名 */
  const renamed = useCallback((nodeId: string, sessionId: string, name: string) => setRow(nodeId, sessionId, (s) => ({ ...s, name })), [setRow]);
  /** 开了、关了「帮我盯」 */
  const watched = useCallback((nodeId: string, sessionId: string, watch: SessionWatch | null) => setRow(nodeId, sessionId, ({ watch: _, ...rest }) => (watch ? { ...rest, watch } : rest)), [setRow]);
  /** 开了、关了「让它对他说话」 */
  const letIn = useCallback((nodeId: string, sessionId: string, lets: SessionRow['lets']) => setRow(nodeId, sessionId, ({ lets: _, ...rest }) => (lets ? { ...rest, lets } : rest)), [setRow]);
  const latest = useRef(lists);
  latest.current = lists;

  // 看没看过是按人记的：还没问清是谁，先不列，免得把看过的当没看过、替人开错一个
  const reading = !problem && (!known || lists === null || (lists.length > 0 && !drafts) || lists.some((l) => l.sessions === null && !l.problem));
  /** 点了回答的、不用了的，先从单子上拿走 */
  const out = useSyncExternalStore(takenOut.subscribe, takenOut.get);
  const all = useMemo(() => (known ? allRows(lists ?? []).map((r) => withAnswered(withLive(r, live), out)) : []), [known, lists, live, out]);
  const { rows: looked, looking, asking, left, note, noteChoice, forget, found, setFound, half, flush } = useLooks(all, marks, reading, pickOf(all)?.key ?? '', read);
  const placed = useMemo(() => drafts && { ...drafts, list: drafts.list.filter((d) => !out.has(d.id)) }, [drafts, out]);
  /** 都看清了再一起摆，免得刚摆上就换位置，手上正要点的跳走；摆出来过就一直摆着。whole：都看清了，settled：看清了，或者等够了；clear：清单读齐以后又等了一小会儿的，也先摆。
   *  begun：停在哪都看过第一遍了，以前问过的可以在后面慢慢补 */
  const clear = useRef(false), whole = useRef(false), begun = useRef(false), seen = !reading && !looking && !asking;
  if (late || seen) begun.current = true;
  const { rows, begin, forget: unasked, all: asks, shown, recalling, draw } = useAsks(useMemo(() => withDrafts(looked, placed?.list ?? []), [looked, placed]), marks, begun.current);
  if (seen && !recalling) whole.current = true;
  const settled = whole.current || late;
  if (settled || soon) clear.current = true;
  // 没看完就摆的那一下，已经看到的、认回来的一起用上
  useEffect(() => { if (!began) return; const timer = setTimeout(() => { if (whole.current) return; flush(); draw(); setLate(true); }, Math.max(0, began + PATIENCE - Date.now())); return () => clearTimeout(timer); }, [began, flush, draw]);
  useEffect(() => { if (reading) return; const timer = setTimeout(() => { if (clear.current) return; flush(); draw(); setSoon(true); }, SOON); return () => clearTimeout(timer); }, [reading, flush, draw]);
  /** 重置好了：在它的记录里看到的、它问过的、清单上写着的最后一句，都是原来那份记录的，当时就收走 */
  const renewed = useCallback((r: Row) => { forget(r); unasked(r.key); setRow(r.node, r.id, ({ said: _, ...rest }) => rest); }, [forget, unasked, setRow]);
  /** 要他动手的几件；一台都没接通的，没有这张单子。older：早先没答的，收成一行，不算在数里 */
  const { todos, older } = useMemo(() => {
    const list = lists?.some((l) => l.node.paired) ? sideTodos(lists, rows, placed?.list ?? [], marks).filter((t) => !out.has(t.key)) : undefined, now = Date.now();
    return { todos: list?.filter((t) => !isOlder(t, now)), older: inOrder((list ?? []).filter((t) => isOlder(t, now))) };
  }, [lists, rows, placed, marks, out]);
  useEffect(() => { if (on && known && settled) tellSide(todos?.length); }, [on, known, todos, settled]);
  useEffect(() => { if (known && lists) carry.set(KEPT, { who: who.current, lists, drafts, found, read: read.current, asks: asks.current, began, clear: clear.current, whole: whole.current } satisfies Kept); }, [known, lists, drafts, found, who, asks, shown, began, clear.current, whole.current]);
  useEffect(() => () => { const kept = carry.get<Kept>(KEPT); if (kept) carry.set(KEPT, { ...kept, found: half(kept.found) }); }, [half]);
  return { lists, problem, rows, drafts: placed, todos, older, me: who.current, known, marks, change, reading, looking, asking, clear: clear.current, settled, whole: whole.current, seeking: whole.current ? 0 : left, note, noteChoice, forget: renewed, again, renamed, watched, letIn, nodesAgain: useCallback(() => void readNodes(page.current.signal), [readNodes]), draftsAgain: useCallback(() => void readDrafts(page.current.signal), [readDrafts]) };
}
