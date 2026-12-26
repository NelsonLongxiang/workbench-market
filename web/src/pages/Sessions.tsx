/**
 * 「会话」（/sessions，菜单只给市场属主）：各台机器上有哪些会话、谁在等你、谁说完了你还没看；点一个看它最近做了什么，直接说一句。
 * 左边清单、右边这一个会话，各滚各的。选中的写在地址里（?node=&s=），刷新、收藏回到同一个；没选过就先打开最急的那个等你的，没有就最近说完、你还没看的。
 * 看到哪儿了、钉了哪几个，记在这个人的浏览器里：只有会话编号和时刻，没有内容，也不告诉服务端。
 * 只用鼠标就能办完：常用的话点一下填好、再点发出；排队还是插话、停下，都是看得见的按钮（#1720）。
 * 智能体替他拟好的话放在那个会话的输入框里（cordis-shell/seat-conversation/drafts.ts），等他点「发出」；清单上归在「等你」。
 * 停下来的会话，去里面看一眼它收尾在说什么：在等他回话的归在「等你」，定时的例行回报、写明没有变化的收成一行，别的是「说完了你还没看」。
 * 会话停下来让他选一个的：排在「等你」最前，写着还剩几分钟；题目和选项摆在输入框上面，点一个写进输入框。过了时间没人选的，留到他看过。
 * 怎么分、怎么排、一句话是谁说的，判断在 web/src/sessions-view.ts；是不是属主、能不能读能不能说，每次由服务端判。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Input, Popconfirm, Segmented, Select, Skeleton } from 'antd';
import WmPage from '../components/WmPage';
import RelTime from '../components/RelTime';
import TaskLines from '../components/TaskLines';
import { loginNow } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import { conversationDataSource } from '../cordis-shell/conversation-datasource';
import type { ConversationStopParams } from '../cordis-shell/dialogs/dsh-conversation-stop.dialog';
import { useConversation } from '../cordis-shell/use-conversation';
import { createDesk, keptIn, type Draft } from '../cordis-shell/seat-conversation/drafts';
import { choiceText, nameOf, type Choice } from '../choice-view';
import { decideDraft, getChoice, getDrafts, getNodes, getSessions, getTail, sessionChannel } from '../node-session';
import type { SessionEvent, SessionProblem, SessionResult } from '../seat-session';
import { addPhrase, allRows, askedAt, askText, choosing, draftText, ENDLESS, firstUp, harnessText, letGo, MARKS_KEY, marksText, movedAt, newMarks, nextRead, noteAsleep, offerText, parseMarks, parts, PHRASES, placesOf, plain, resting, rowState, seenTo, siteOf, standingOf, stateText, stillAsked, stillAsleep, summary, swapPhrase,
  tailOf, taskText, taskWords, unread, withChoice, withDrafts, withPin, withSeen, withTail, worthAsk, worthLook, worthScan, type Look, type Looked, type Marks, type NodeList, type NodeRow, type Row, type Tail, type TaskSaid } from '../sessions-view';
import { doneWithUndo } from '../undo-message';
import { useRepeat } from '../use-repeat';

const ago = (ms?: number) => (ms ? <RelTime value={new Date(ms).toISOString()} /> : null);
/** 在哪台机器、是哪家的（自家的 DSH 不写）、状态、排着几句 */
const about = (r: Row, state: string) => [r.where, r.harness === 'dsh' ? '' : harnessText(r.harness), state, r.queued ? `排着 ${r.queued} 句` : ''].filter(Boolean).join(' · ');
/** 窗口矮（笔记本屏幕放大到 125%）的，「当前任务」先收着，把地方留给对话 */
const useLow = () => useSyncExternalStore((on) => { window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, () => window.innerHeight < 700);
/** 窗口读到了最新一页：哪个会话（读之前清单上的样子）、读到的几件事 */
type OnRead = (r: Row, events: readonly SessionEvent[]) => void;

/** 看到哪儿了、钉了哪几个；第三个是问清了是谁、读出来了没有。浏览器不让存，就只在这一页里记着 */
function useMarks() {
  const [marks, setMarks] = useState(() => newMarks(Date.now()));
  const [known, setKnown] = useState(false);
  const now = useRef(marks), who = useRef('');
  const stored = () => { try { return parseMarks(localStorage.getItem(MARKS_KEY), who.current); } catch { return null; } };
  useEffect(() => {
    let live = true;
    void loginNow().then((login) => { if (live) { who.current = login; setMarks(now.current = stored() ?? now.current); setKnown(true); } });
    return () => { live = false; };
  }, []);
  /** 先读一遍存着的再改：别的标签页也在记 */
  const change = useCallback((to: (m: Marks) => Marks) => {
    const was = stored() ?? now.current, next = to(was);
    if (next === was) return;
    setMarks(now.current = next);
    try { if (who.current) localStorage.setItem(MARKS_KEY, marksText(who.current, next)); } catch { /* 存不了就只在这一页里算数 */ }
  }, []);
  return [marks, change, known] as const;
}

/** 去会话里看到的：停在哪、有没有停下来让他选；again 是没读到、几时再试 */
type Found = Record<string, Tail & Looked & { again?: number }>;
/** 记下一个会话停在哪；这次没读到它说话，最后一句就留着上次的 */
const put = (all: Found, { key, at }: Row, tail: Tail): Found => {
  const was = all[key], now = { ...tail, said: tail.said ?? was?.said, at, upTo: was?.upTo, choice: was?.choice };
  return JSON.stringify(was) === JSON.stringify(now) ? all : { ...all, [key]: now };
};
/** 记下它有没有停下来让他选；看不出来的（undefined）留着上次的 */
const putChoice = (all: Found, { key, at }: Row, choice?: Choice | null): Found => ({ ...all, [key]: { ...all[key], upTo: at, ...(choice === undefined ? {} : { choice }) } });
/** 隔了这么久没读到清单：标签页被盖住了，或者那台没应答，中间问过什么没看见 */
const GAP = 90_000;

/** 去会话里看一眼，补到清单上：停下来的看停在哪，记录停住了的看是不是在等他选。六个六个来；记录没再变就不重看，没读到的过一分钟再试。正开着的（picked）让他选没有，由窗口说 */
function useLooks(rows: Row[], marks: Marks, reading: boolean, picked: string) {
  const [found, setFound] = useState<Found>({});
  const note = useCallback((r: Row, tail: Tail) => setFound((all) => put(all, r, tail)), []);
  const noteChoice = useCallback((r: Row, choice?: Choice | null) => setFound((all) => putChoice(all, r, choice)), []);
  /** 窗口开着、已经说过的那个：它读得更勤，不用另外去看，看到的也不拿来盖掉它说的 */
  const told = (all: Found, r: Row) => r.key === latest.current.picked && all[r.key]?.upTo !== undefined;
  const stops = (r: Row) => worthLook(r) && found[r.key]?.at !== r.at, asks = (r: Row) => !told(found, r) && worthAsk(r, found[r.key]);
  const latest = useRef({ rows, marks, reading, picked, stops, asks });
  latest.current = { rows, marks, reading, picked, stops, asks };
  /** 该看的看一遍，一起摆上去：清单只挪一次，不一个个往上冒 */
  const sweep = async (signal: AbortSignal, due: 'stops' | 'asks', look: (r: Row) => Promise<((all: Found) => Found) | null>) => {
    const asked = new Set<string>(), got: ((all: Found) => Found)[] = [], until = Date.now() + 1_500;
    const next = async () => {
      while (!signal.aborted) {
        const r = latest.current.rows.find((x) => !asked.has(x.key) && (found[x.key]?.again ?? 0) < Date.now() && latest.current[due](x));
        // 别的机器的清单还在路上：等一等，一起看完再摆
        if (!r && latest.current.reading && Date.now() < until) { await new Promise((on) => { setTimeout(on, 50); }); continue; }
        if (!r) return;
        asked.add(r.key);
        got.push(await look(r) ?? ((all) => ({ ...all, [r.key]: { ...all[r.key], again: Date.now() + 60_000 } })));
      }
    };
    await Promise.all(Array.from({ length: 6 }, next));
    if (!signal.aborted && got.length) setFound((all) => got.reduce((now, add) => add(now), all));
  };
  useRepeat((signal) => sweep(signal, 'stops', async (r) => {
    const answer = await getTail(r.node, r.id, signal);
    return answer.ok ? (all) => put(all, r, answer.data) : null;
  }), 1_000, rows.some(stops));
  // 在干活的，停住了才看，几时停住只有钟知道，所以一直转着
  useRepeat((signal) => sweep(signal, 'asks', async (r) => {
    // 刚才在等他选、又动了的：翻到问的那一件为止，看等到人没有
    const was = found[r.key]?.choice, answer = await getChoice(r.node, r.id, signal, was && !was.over ? was.at : undefined);
    return answer.ok ? (all) => (told(all, r) ? all : putChoice(all, r, answer.data)) : null;
  }), 1_000, rows.some((r) => asks(r) || (r.state === 'working' && r.can.includes('read'))));
  /** 还有没看过第一遍的：停在哪、是不是在等他选 */
  const first = (due: (r: Row) => boolean) => rows.some((r) => due(r) && !found[r.key]?.again);
  const looking = first(stops), asking = first(asks);

  /** 你上次看过以后动过的，往前多翻几页：有没有让你选过、过了时间没人答。连着每一步一起读，重得多，所以清单摆好了再在后面慢慢翻，一次两个，一个只翻一遍，没读到的过一分钟再试；
   *  以后一直读得到清单的，上面那样就看得见，隔了一阵没读到的再翻一遍 */
  const read = useRef(new Map<string, number>());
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
    const was = shown.current.get(r.key), saw = found[r.key], chose = saw?.choice && !saw.choice.over && saw.upTo !== r.at && !told(found, r);
    return was && ((worthLook(r) && saw?.at !== r.at) || chose) && !saw?.again ? was : withChoice(withTail(r, saw, marks), saw, marks);
  }), [rows, found, marks, picked]);
  useEffect(() => { shown.current = new Map(now.map((r) => [r.key, r])); }, [now]);
  return { rows: now, looking, asking, note, noteChoice };
}

export default function Sessions() {
  const [params, setParams] = useSearchParams();
  const [lists, setLists] = useState<NodeList[] | null>(null);
  const [problem, setProblem] = useState<SessionProblem | null>(null);

  /** 读一个节点；没应答就留着上次读到的，写明没应答。同时读了两次，先问的后到，不拿旧的盖新的 */
  const readNode = useCallback(async (node: NodeRow, signal: AbortSignal) => {
    const asked = Date.now(), r = await getSessions(node.id, signal);
    if (!signal.aborted) setLists((all) => all && all.map((l) => (l.node.id !== node.id || (l.asked ?? 0) > asked ? l : r.ok ? { node, ...r.data, asked } : { ...l, node, problem: r.text })));
  }, []);
  useRepeat(async (signal) => {
    const r = await getNodes(signal);
    if (signal.aborted) return;
    setProblem(r.ok ? null : r);
    if (!r.ok) { if (r.unavailable) setLists(null); return; }
    setLists((old) => r.data.map((node) => ({ sessions: null, ...old?.find((l) => l.node.id === node.id), node, ...(node.paired ? {} : { problem: '市场还没和它接通，要管理员配对。' }) })));
    // 一个节点一个请求：哪台慢、哪台没应答，不拖住别的
    await Promise.all(r.data.filter((n) => n.paired).map((n) => readNode(n, signal)));
  }, 30_000);
  /** 等他发的草稿，各台机器的一起问；没读成就留着上次的，一次都没读成过的 asked 是 0 */
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const readDrafts = useCallback(async (signal: AbortSignal) => {
    const asked = Date.now(), r = await getDrafts(signal);
    if (!signal.aborted) setDrafts((was) => (!r.ok ? was ?? { list: [], asked: 0 } : was && was.asked > asked ? was : { list: r.data, asked }));
  }, []);
  useRepeat(readDrafts, 15_000, lists !== null);
  const page = useRef(new AbortController());
  useEffect(() => { const now = page.current = new AbortController(); return () => now.abort(); }, []);

  const [marks, change, known] = useMarks();
  // 看没看过是按人记的：还没问清是谁，先不列，免得把看过的当没看过、替人开错一个
  const reading = !problem && (!known || lists === null || !drafts || lists.some((l) => l.sessions === null && !l.problem));
  const node = params.get('node') ?? '', id = params.get('s') ?? '';
  const pickOf = (all: Row[]) => all.find((r) => r.id === id && r.node === node) ?? all.find((r) => r.id === id);
  const read = useMemo(() => (known ? allRows(lists ?? []) : []), [known, lists]);
  const { rows: listed, looking, asking, note, noteChoice } = useLooks(read, marks, reading, pickOf(read)?.key ?? '');
  const drafted = useMemo(() => withDrafts(listed, drafts?.list ?? []), [listed, drafts]);
  /** 头一次：各台的清单、停下来的停在哪都看清了，再一起摆，免得刚摆上就换位置，手上正要点的跳走。哪台慢，最多等这么久 */
  const clear = useRef(false), [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), 2_500); return () => clearTimeout(timer); }, []);
  if (late || (!reading && !looking && !asking)) clear.current = true;
  const found = pickOf(drafted);
  /** 清单这一次没读到它（节点一时没应答）不关窗口 */
  const last = useRef<Row | undefined>(undefined);
  if (found) last.current = found;
  const now = found ?? (last.current?.id === id ? last.current : undefined);
  /** 正开着的这个；打开时还没看过的，留在原来的位置，直到它又干起活来、或者点了下一个 */
  const open = useRef({ key: '', stay: false, from: 0 });
  if (now && open.current.key !== now.key) open.current = { key: now.key, stay: unread(now, marks), from: seenTo(marks, now.key) };
  else if (now && !resting(now)) open.current.stay = false;
  const look: Look = { marks, open: { ...open.current } }, rows = drafted.map((r) => stillAsked(r, look)), row = now && stillAsked(now, look);
  /** 刚才记成看过了、不用管了的，还能撤回 */
  const [undo, setUndo] = useState<{ text: string; seen: Marks['seen'] } | null>(null);
  /** 清单上点的「就按这个」「改」：打开那个会话，窗口好了就放进输入框，由他自己点「发出」 */
  const [ready, setReady] = useState<{ key: string; words: string } | null>(null);
  const pick = useCallback((r: Row, words?: string) => { setUndo(null); setReady(words ? { key: r.key, words } : null); setParams({ node: r.node, s: r.id }, { replace: true }); }, [setParams]);
  useEffect(() => {
    const first = id || reading ? undefined : firstUp(rows, marks);
    // 停下来让你选的只等几分钟，先看清楚有没有；再是节点说在问你的、有草稿等你发的，在这里回得了就马上开；别的等每个都看清楚了再挑
    if (first && !asking && (((first.waiting?.length || first.draft || choosing(first)) && first.can.includes('say')) || !looking)) pick(first);
  }, [id, reading, looking, asking, rows, marks, pick]);

  /** 清单里写着的都算看到了：清单是先读的，窗口后读，不会把还没读到的也算进去 */
  const upTo = (r: Row, time = 0) => ({ [r.key]: Math.max(time, r.said?.at ?? 0, r.at ?? 0) });
  const onRead = useCallback<OnRead>((r, events) => {
    change((m) => withSeen(m, upTo(r, events.at(-1)?.time)));
    // 窗口读的一页连着它做的每一步，常翻不到人说话的地方：那时不拿它盖掉清单自己看到的
    const { tail, sure } = tailOf(events);
    if (sure && r.can.includes('read')) note(r, tail);
  }, [change, note]);
  const allSeen = (group: Row[]) => {
    open.current.stay = false;
    setUndo({ text: `${group.filter((r) => unread(r, marks)).length} 个记成看过了`, seen: marks.seen });
    change((m) => withSeen(m, Object.assign({}, ...group.map((r) => upTo(r)))));
  };
  const dismiss = (r: Row) => {
    setUndo({ text: '不再放在「等你」里', seen: marks.seen });
    change((m) => withSeen(m, letGo(r.key, askedAt(r))));
  };
  const unsee = () => { if (undo) change((m) => ({ ...m, seen: undo.seen })); setUndo(null); };

  return <WmPage className="wm-ss" subTitle={rows.length && clear.current ? summary(rows, look) : '各台机器上的会话：看它最近做了什么，直接说一句。'}>
    {problem && <Alert showIcon type="warning" message={problem.text} data-testid="sessions-problem" />}
    {!problem?.unavailable && <div className="wm-ss-two">
      <section className="wm-box" aria-label="会话清单"><List lists={lists} rows={rows} look={look} reading={reading} clear={clear.current} picked={row?.key} onPick={pick} onAllSeen={allSeen} undone={undo?.text} onUndo={unsee} /></section>
      <section className="wm-box" aria-label="这个会话" data-testid="session-window">
        {row ? <Window key={row.key} row={row} pinned={marks.pins.includes(row.key)} onPin={(on) => change((m) => withPin(m, row.key, on))} onRead={onRead} onLetGo={() => dismiss(row)}
          drafts={drafts} onDrafted={() => void readDrafts(page.current.signal)} words={ready?.key === row.key ? ready.words : undefined} onPlaced={() => setReady(null)} fold={marks.fold} onFold={(fold) => change((m) => ({ ...m, fold }))}
          onStopped={() => change((m) => withSeen(m, letGo(row.key, Math.max(Date.now(), row.at ?? 0))))} onChoice={noteChoice} onTold={(at) => change((m) => withSeen(m, letGo(row.key, at)))}
          asleep={stillAsleep(row, marks)} onAsleep={() => change((m) => withSeen(m, noteAsleep(row.key, Date.now())))} onActed={() => {
            const at = lists?.find((l) => l.node.id === row.node)?.node;
            if (at) void readNode(at, page.current.signal);
          }} />
          : reading || looking || !clear.current ? <Skeleton active className="wm-ss-pad" />
            : <p className="wm-ss-pad wm-ss-quiet">{id ? '清单里没有这个会话了，可能已经归档。' : '没有会话在等你，说完的你也都看过了。点左边一个，看它最近做了什么。'}</p>}
      </section>
    </div>}
  </WmPage>;
}

function List({ lists, rows, look, reading, clear, picked, onPick, onAllSeen, undone, onUndo }: {
  lists: NodeList[] | null; rows: Row[]; look: Look; reading: boolean; clear: boolean; picked?: string;
  /** words：打开它，顺手放进输入框的一句 */
  onPick: (r: Row, words?: string) => void;
  /** 「都看过了」；undone：刚才点了什么，还能撤回 */
  onAllSeen: (group: Row[]) => void; undone?: string; onUndo: () => void;
}) {
  const [where, setWhere] = useState<string>();
  const [find, setFind] = useState('');
  const machines = [...new Map(rows.map((r) => [r.where, r.place]))].sort(([a], [b]) => a.localeCompare(b, 'zh', { numeric: true })), places = placesOf(lists ?? []);
  const site = where && rows.find((r) => r.where === where && r.site)?.site;
  const groups = clear ? parts(where ? rows.filter((r) => r.where === where) : rows, { ...look, find }) : [];
  const top = groups.filter((g) => g.part === 'pinned' || g.part === 'waiting');
  const group = ({ part, title, rows: mine }: typeof groups[number]) => {
    const name = <h2>{title}<span className="wm-sec-n">{mine.length}</span></h2>;
    const list = <ul>{mine.map((r) => {
      const choice = choosing(r), ask = choice ? plain(choiceText(choice)) : r.waiting?.length ? askText(r.waiting[0]) : r.draft ? draftText(r.draft) : r.left ? `问的是：${plain(r.left.ask)}` : r.asks && `${r.asks.task ? '建议改成：' : ''}${plain(r.asks.ask)}`;
      const task = !choice && !r.waiting?.length && !r.draft && r.can.includes('say') ? r.asks?.task : undefined;
      return <li key={r.key}>
        <button type="button" className={r.key === picked ? 'wm-ss-row wm-wi-row on' : 'wm-ss-row wm-wi-row'} aria-current={r.key === picked} data-testid="session-row" onClick={() => onPick(r)}>
          <span className="wm-ss-name"><b>{r.name}</b>{ago(movedAt(r))}</span>
          <span className="wm-ss-quiet" title={r.place}>{about(r, rowState(r, part, look))}</span>
          {ask ? <span className="wm-ss-ask">{ask}</span> : r.said && <span className="wm-ss-said">{plain(r.said.text)}</span>}
        </button>
        {/* 只放进输入框，由他点「发出」 */}
        {task && <div className="wm-ss-do" data-testid="session-row-do">
          <Button size="small" onClick={() => onPick(r, offerText(task.offer!))}>就按这个</Button>
          <Button size="small" onClick={() => onPick(r, taskText(task))}>改</Button>
        </div>}
      </li>;
    })}</ul>;
    const seen = <Button type="link" size="small" onClick={() => onAllSeen(mine)} data-testid="sessions-all-seen">都看过了</Button>;
    // 例行回报、三天没动的收成一行；在找、或者开着的就在里面时摊开
    return part === 'old' || part === 'routine' ? <details key={part} open={!!find.trim() || !!where || mine.some((r) => r.key === picked)} data-testid={`sessions-${part}`}>
      <summary className="wm-ss-part">{name}</summary>{part === 'routine' && <div className="wm-ss-part">定时的回报，写明这次没有变化。{seen}</div>}{list}</details>
      : <div key={part} data-testid={`sessions-${part}`}>
        <div className="wm-ss-part">{name}{part === 'unread' && mine.length > 1 && seen}</div>{list}
      </div>;
  };
  return <>
    <div className="wm-ss-find">
      <Select allowClear placeholder="全部机器" aria-label="哪台机器" value={where} onChange={setWhere} options={machines.map(([value, title]) => ({ value, label: value, title }))} data-testid="sessions-machine" />
      {site && <Button href={site} target="_blank" rel="noopener noreferrer" title="在新标签页打开这台的 DSH 网页">打开这台</Button>}
      <Input allowClear placeholder="按名字找" aria-label="找会话" value={find} onChange={(e) => setFind(e.target.value)} data-testid="sessions-find" />
    </div>
    <div className="wm-ss-scroll">
      {top.map(group)}
      {undone && <div className="wm-ss-part" role="status" data-testid="sessions-undo">{undone}<Button type="link" size="small" onClick={onUndo}>撤回</Button></div>}
      {groups.slice(top.length).map(group)}
      {(reading || !clear) && <Skeleton active title={false} className="wm-ss-pad" data-testid="sessions-reading" />}
      {!reading && clear && !groups.length && <p className="wm-ss-quiet">{find.trim() || where ? '没有找到，换个条件再看。' : lists?.length ? '这些机器上没有会话。' : '还没有登记节点。'}</p>}
      {clear && lists?.filter((l) => l.problem).map((l) => <p key={l.node.id} className="wm-ss-quiet" title={places.get(l.node.id)!.place} data-testid="session-node-problem">{places.get(l.node.id)!.where}：{l.problem}{l.sessions ? '上面是上次读到的。' : ''}</p>)}
      {lists?.some((l) => l.truncated) && <p className="wm-ss-quiet">有的机器会话太多，只列了最近的。</p>}
    </div>
  </>;
}

/** list：哪几个会话有草稿等他发；asked：几时去问的 */
interface Drafts { list: readonly Draft[]; asked: number }
/** onActed：对它说了、停了；onStopped：停成了。自己停的，没答完也不放进「等你」；onChoice：窗口里看到它停下来让他选、有人选了、过了时间；onTold：说成了一句，那以前让他选的就算回过了；onAsleep：话没送到，没叫醒它，asleep：那以后它还没动过；onDrafted：一份草稿发了、不用了；onLetGo：没答完的、它在等回话的不用管了；words：清单上点的、要放进输入框的一句，放好了说一声（onPlaced）；fold：「当前任务」收没收起，没点过的看窗口高矮 */
interface Acts { onRead: OnRead; onActed: () => void; onStopped: () => void; onChoice: (r: Row, choice: Choice | null) => void; onTold: (at: number) => void; asleep: boolean; onAsleep: () => void; drafts: Drafts | null; onDrafted: () => void; words?: string; onPlaced: () => void; fold?: boolean; onFold: (fold: boolean) => void }
/** 去那台的 DSH：平常就是一个链接。刚才从这里没叫醒它的（asleep）先问一句，开不开由他定。first：开之前先办的，没办成就不开 */
function ToDsh({ row, asleep, first, children, ...button }: { row: Row; asleep: boolean; first?: () => Promise<boolean>; children: ReactNode; size?: 'small'; 'data-testid'?: string }) {
  const to = siteOf(row), go = async () => { if (!first || await first()) window.open(to.href, '_blank', 'noopener,noreferrer'); };
  return asleep ? <Popconfirm title="现在打开，可能把整台拖停" description="刚才从这里没叫醒它，多半是那台内存不够。在 DSH 打开不看内存，装不下的话，那台上的会话会一起停。" placement="bottomRight" styles={{ root: { maxWidth: 360 } }}
    okText="还是打开" okButtonProps={{ type: 'default', danger: true }} cancelText="先不打开" cancelButtonProps={{ type: 'primary' }} onConfirm={() => void go()}><Button {...button}>{children}</Button></Popconfirm>
    : <Button {...button} {...to} target="_blank" rel="noopener noreferrer" onClick={first && ((e) => { e.preventDefault(); void go(); })}>{children}</Button>;
}

function Window({ row, pinned, onPin, onLetGo, onRead, ...acts }: Acts & { row: Row; pinned: boolean; onPin: (on: boolean) => void; onLetGo: () => void }) {
  const [stop, setStop] = useState<(() => void) | null>(null);
  // 在这里打不开的，它最后说的就摆在窗口里：摆出来就算看过
  const opens = row.can.includes('read'), choice = choosing(row);
  const shown = opens ? undefined : row.said?.at, latest = useRef(row);
  latest.current = row;
  useEffect(() => { if (shown) onRead(latest.current, []); }, [shown, onRead]);
  return <>
    <header className="wm-ss-head">
      <div className="wm-ss-who"><h2 title={row.name}>{row.name}</h2><span className="wm-ss-quiet" title={row.place} data-testid="session-state">{about(row, stateText(row))}</span></div>
      <div className="wm-ss-acts">
        <Button size="small" onClick={() => onPin(!pinned)} data-testid="session-pin">{pinned ? '不再钉住' : '钉在最上面'}</Button>
        {row.url ? <Button size="small" href={row.url} target="_blank" rel="noopener noreferrer">去它自己的界面</Button>
          : row.site && <ToDsh size="small" row={row} asleep={acts.asleep}>在 DSH 打开</ToDsh>}
        {/* 有草稿等着发的，点了也还在「等你」里：先发出去，或者点草稿旁边的「不用」 */}
        {(row.left || row.asks || choice) && !row.draft && <Button size="small" onClick={onLetGo} title="不再放在「等你」里" data-testid="session-let-go">不用管了</Button>}
        {stop && row.state === 'working' && row.can.includes('stop') && <Button size="small" danger onClick={stop} data-testid="session-stop">停下这一轮</Button>}
      </div>
    </header>
    {(!row.choice || row.choice.over) && row.waiting?.map((w, i) => <Alert key={i} banner type="warning" message={<>{askText(w)} {ago(w.since)}</>} data-testid="session-waiting" />)}
    {/* 在这里说得了话的，题目摆在输入框上面 */}
    {choice && !row.can.includes('say') && <Alert banner type="warning" message={choiceText(choice)} description={choice.questions.map((q) => q.options.map((o) => nameOf(o).name).join(' / ')).join('；')} data-testid="session-choice" />}
    {opens ? <Conversation row={row} onRead={onRead} {...acts} onStop={setStop} />
      : <div className="wm-ss-pad" data-testid="session-said">
        {row.said ? <><p className="wm-ss-quiet">它最后说的 · {ago(row.said.at)}</p><p className="wm-ss-words">{row.said.text}</p></> : null}
        <p className="wm-ss-quiet">这是 {harnessText(row.harness)} 的会话，在这里还打不开，先看到这些。</p>
      </div>}
  </>;
}

function Conversation({ row, onRead, onActed, onStopped, onChoice, onTold, asleep, onAsleep, onStop, drafts, onDrafted, words, onPlaced, fold, onFold }: Acts & { row: Row; onStop: (stop: (() => () => void) | null) => void }) {
  const { message } = App.useApp();
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close]);
  const box = useRef<HTMLDivElement>(null);
  const readAt = useRef(0), saidAt = useRef(0);
  const working = row.state === 'working', says = row.can.includes('say');
  const [how, setHow] = useState<'queue' | 'steer'>('queue');
  /** 它停下来等他选、或者没等到自己往下做了：排在后面的，要等它做完这一轮才读得到，所以先换成现在插话 */
  const asking = !!row.choice;
  useEffect(() => setHow(asking ? 'steer' : 'queue'), [asking]);
  /** 说成了一句、停了一轮、窗口又读了一遍：清单里它的状态也马上再读，标题上写的和窗口里看到的是同一刻的 */
  const acted = useRef(onActed), stopped = useRef(onStopped), drafted = useRef(onDrafted), told = useRef(onTold), slept = useRef(onAsleep), choose = useRef<(words: string, was: string) => void>(undefined), latest = useRef(row);
  acted.current = onActed;
  stopped.current = onStopped;
  drafted.current = onDrafted;
  told.current = onTold;
  slept.current = onAsleep;
  latest.current = row;
  const [desk] = useState(() => createDesk({
    ...keptIn(row.id), decide: decideDraft, acted: () => drafted.current(), dropped: ({ by }, undo) => doneWithUndo(message, `${by}拟的那句不用了`, undo),
  }));
  useEffect(() => { if (drafts?.asked) desk.set(drafts.list.filter((d) => d.session === row.id), drafts.asked); }, [desk, drafts, row.id]);
  const [task, setTask] = useState<TaskSaid>(), low = useLow();
  const { conversation, problem } = useConversation(box, row.key, async (dsh, container) => {
    const source = conversationDataSource(sessionChannel(row.node, row.id));
    const done = (r: SessionResult<string>) => { if (r.ok) { saidAt.current = Date.now(); acted.current(); } return r; };
    const mounted = await dsh.mountConversation(container, {
      id: row.id, name: row.name, standing: standingOf(latest.current), desk, onTask: setTask, onChoice: (choice) => onChoice(latest.current, choice), onChoose: (words, was) => choose.current?.(words, was),
      datasource: {
        ...source,
        readPage: async (ask, signal) => {
          const listed = latest.current, page = await source.readPage(ask, signal);
          if (ask.before === undefined && !page.problem && !signal.aborted) onRead(listed, page.events);
          return page;
        },
        send: async (text, mode, signal, hand) => {
          const { choice } = latest.current, r = done(await desk.send(text, (draft) => source.send(text, mode, signal, draft ? { ...hand, draft } : hand)));
          // 没有时限的，它停在那道题上，说的话读不到：还放在「等你」里
          if (r.ok && (choice?.until || choice?.over)) told.current(choice.at);
          if (!r.ok && r.asleep) slept.current();
          return r;
        },
        stop: async (signal) => {
          const r = done(await source.stop(signal));
          if (r.ok) stopped.current();
          if (!signal.aborted) void message[r.ok ? 'info' : 'warning'](r.ok ? r.data : r.text);
          return r;
        },
      },
      confirmStop: () => new Promise((yes) => { show({ confirm: async () => yes(true), cancel: () => yes(false) }); }),
    });
    readAt.current = Date.now(); acted.current();
    return mounted;
  });
  useEffect(() => { conversation?.setStanding(standingOf(latest.current)); }, [conversation, row.state, row.at, row.asked, row.waiting?.length]);
  useEffect(() => { conversation?.setSendMode(how); }, [conversation, how]);
  /** 只能看的，题目写在窗口最上面 */
  const choice = (says && row.choice) || null, choiceKey = JSON.stringify(choice);
  useEffect(() => { conversation?.setChoice(choice); }, [conversation, choiceKey]);
  useEffect(() => {
    onStop(conversation && (() => () => { void conversation.stop(); }));
    return () => onStop(null);
  }, [conversation, onStop]);
  useRepeat(async () => {
    if (!conversation || Date.now() - readAt.current < nextRead(working, Date.now() - saidAt.current)) return;
    await conversation.refresh(true);
    readAt.current = Date.now(); acted.current();
  }, 5_000, conversation !== null);
  /** 停着、没有目标的，能不能在这里叫它自己一直做：那台把他说的话当他本人说的才行（true），当代办的不行（false）；有目标的、还不知道的是 null */
  const alone = useSyncExternalStore(useCallback((on: () => void) => conversation?.state.subscribe(on) ?? (() => {}), [conversation]), () => {
    const now = conversation?.state.getSnapshot();
    return now && !now.goal ? now.voice : null;
  });
  const [copied, setCopied] = useState<boolean>();
  /** 点一下就填进输入框的现成话：还没动过的换成新点的这句 */
  const ready = [...PHRASES, ENDLESS, ...taskWords(task), ...taskWords(row.asks?.task)];
  const put = (words: string) => conversation?.edit((draft) => addPhrase(draft, words, ready));
  choose.current = (words, was) => conversation?.edit((draft) => swapPhrase(draft, was, words, ready));
  useEffect(() => { if (conversation && words) { put(words); onPlaced(); } }, [conversation, words]);
  return <>
    {task && <TaskLines task={task} folded={fold ?? low} onFold={onFold} onPut={says ? put : undefined} />}
    {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
    {!conversation && !problem && <div role="status" className="wm-ss-pad" data-testid="conversation-loading"><Skeleton active /></div>}
    <div ref={box} className={says ? 'wm-dsh-conversation wm-ss-chat' : 'wm-dsh-conversation wm-ss-chat mute'} data-testid="session-conversation" />
    {conversation && !says && <p className="wm-ss-pad wm-ss-quiet" data-testid="session-mute">这个会话在这里只能看。要说话，去它自己的窗口里说。</p>}
    {conversation && says && <div className="wm-ss-say" data-testid="session-phrases">
      {PHRASES.map((p) => <Button key={p} onClick={() => put(p)}>{p}</Button>)}
      {/* 当代办的那台立不了目标：复制好要说的话，到它自己的 DSH 里说。复制成了再开，不然新开的那一页抢走焦点，剪贴板写不进 */}
      {standingOf(row).stopped && (alone ? <Button onClick={() => put(ENDLESS)} data-testid="session-endless">让它自己一直做</Button>
        : alone === false && row.site && <ToDsh row={row} asleep={asleep} first={async () => { const done = await conversation.copy(ENDLESS); setCopied(done); return done; }} data-testid="session-endless-there">
          {copied === undefined ? '让它自己一直做（复制好，去 DSH 说）' : copied ? '已复制，在那边贴上、发出' : '没复制成，再点一次'}</ToDsh>)}
      {working && <Segmented value={how} onChange={setHow} options={[{ value: 'queue', label: '排在后面' }, { value: 'steer', label: '现在插话' }]} data-testid="session-how" />}
    </div>}
  </>;
}
