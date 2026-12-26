/**
 * 「会话」（/sessions，菜单只给市场属主）：各台机器上有哪些会话、谁在等你、谁说完了你还没看；点一个看它最近做了什么，直接说一句。
 * 左边清单、右边这一个会话，各滚各的。选中的写在地址里（?node=&s=），刷新、收藏回到同一个；没选过就先打开最急的那个等你的，没有就最近说完、你还没看的。
 * 看到哪儿了、钉了哪几个，记在这个人的浏览器里：只有会话编号和时刻，没有内容，也不告诉服务端。
 * 只用鼠标就能办完：常用的话点一下填好、再点发出；排队还是插话、停下，都是看得见的按钮（#1720）。
 * 智能体替他拟好的话放在那个会话的输入框里（cordis-shell/seat-conversation/drafts.ts），等他点「发出」；清单上归在「等你」。
 * 怎么分、怎么排、一句话是谁说的，判断在 web/src/sessions-view.ts；是不是属主、能不能读能不能说，每次由服务端判。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Input, Segmented, Select, Skeleton } from 'antd';
import WmPage from '../components/WmPage';
import RelTime from '../components/RelTime';
import TaskLines from '../components/TaskLines';
import { loginNow } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import { conversationDataSource } from '../cordis-shell/conversation-datasource';
import type { ConversationStopParams } from '../cordis-shell/dialogs/dsh-conversation-stop.dialog';
import { useConversation } from '../cordis-shell/use-conversation';
import { createDesk, keptIn, type Draft } from '../cordis-shell/seat-conversation/drafts';
import { decideDraft, getDrafts, getNodes, getSessions, getTail, sessionChannel } from '../node-session';
import type { SessionEvent, SessionProblem, SessionResult } from '../seat-session';
import { addPhrase, allRows, askText, draftText, firstUp, harnessText, letGo, MARKS_KEY, marksText, movedAt, newMarks, nextRead, offerText, parseMarks, parts, PHRASES, placesOf, plain, rowState, standingOf, stateText, summary, tailOf, taskText, unread, unsure,
  withDrafts, withPin, withSeen, withTail, resting, type Look, type Marks, type NodeList, type NodeRow, type Row, type Tail, type TaskSaid } from '../sessions-view';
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

/** 去会话里看到的它停在哪：at 是看的时候清单上的时刻，again 是没读到、几时再试 */
type Found = Record<string, Tail & { at?: number; again?: number }>;
/** 记下一个会话停在哪；这次没读到它说话，最后一句就留着上次的 */
const put = (all: Found, { key, at }: Row, { said, left }: Tail): Found => {
  const was = all[key];
  return was && was.at === at && (!said || was.said?.at === said.at) && was.left?.at === left?.at ? all : { ...all, [key]: { at, said: said ?? was?.said, left } };
};

/** 清单没说清停在哪的，去会话里看一眼补上：三个三个来；记录没再变就不重看，没读到的过一分钟再试 */
function useTails(rows: Row[], marks: Marks) {
  const [found, setFound] = useState<Found>({});
  const note = useCallback((r: Row, tail: Tail) => setFound((all) => put(all, r, tail)), []);
  const todo = rows.filter((r) => unsure(r) && found[r.key]?.at !== r.at);
  useRepeat(async (signal) => {
    const left = todo.filter((r) => (found[r.key]?.again ?? 0) < Date.now()), got: ((all: Found) => Found)[] = [];
    const next = async () => {
      for (let r = left.shift(); r && !signal.aborted; r = left.shift()) {
        const at = r, answer = await getTail(r.node, r.id, signal);
        got.push(answer.ok ? (all) => put(all, at, answer.data) : (all) => ({ ...all, [at.key]: { ...all[at.key], again: Date.now() + 60_000 } }));
      }
    };
    await Promise.all([next(), next(), next()]);
    // 看完一遍一起摆上去：清单只挪一次，不一个个往上冒
    if (!signal.aborted && got.length) setFound((all) => got.reduce((now, add) => add(now), all));
  }, 1_000, todo.length > 0);
  return {
    rows: useMemo(() => rows.map((r) => withTail(r, found[r.key], marks)), [rows, found, marks]),
    /** 还有没看过第一遍的 */
    asking: todo.some((r) => !found[r.key]?.again), note,
  };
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
  const { rows: listed, asking, note } = useTails(useMemo(() => (known ? allRows(lists ?? []) : []), [known, lists]), marks);
  const rows = useMemo(() => withDrafts(listed, drafts?.list ?? []), [listed, drafts]);
  const reading = !problem && (!known || lists === null || !drafts || lists.some((l) => l.sessions === null && !l.problem));
  const node = params.get('node') ?? '', id = params.get('s') ?? '';
  const found = rows.find((r) => r.id === id && r.node === node) ?? rows.find((r) => r.id === id);
  /** 清单这一次没读到它（节点一时没应答）不关窗口 */
  const last = useRef<Row | undefined>(undefined);
  if (found) last.current = found;
  const row = found ?? (last.current?.id === id ? last.current : undefined);
  /** 刚才记成看过了、不用管了的，还能撤回 */
  const [undo, setUndo] = useState<{ text: string; seen: Marks['seen'] } | null>(null);
  const pick = useCallback((r: Row) => { setUndo(null); setParams({ node: r.node, s: r.id }, { replace: true }); }, [setParams]);
  useEffect(() => {
    const first = id || reading ? undefined : firstUp(rows, marks);
    // 在问你的马上开；没答完的、没看过的，等每个都看清楚了再挑
    if (first && (first.waiting?.length || first.draft || !asking)) pick(first);
  }, [id, reading, asking, rows, marks, pick]);

  /** 正开着的这个；打开时还没看过的，留在原来的位置，直到它又干起活来、或者点了下一个 */
  const open = useRef({ key: '', stay: false });
  if (row && open.current.key !== row.key) open.current = { key: row.key, stay: unread(row, marks) };
  else if (row && !resting(row)) open.current.stay = false;
  const look: Look = { marks, open: { ...open.current } };
  /** 清单里写着的都算看到了：清单是先读的，窗口后读，不会把还没读到的也算进去 */
  const upTo = (r: Row, time = 0) => ({ [r.key]: Math.max(time, r.said?.at ?? 0, r.at ?? 0) });
  const onRead = useCallback<OnRead>((r, events) => {
    change((m) => withSeen(m, upTo(r, events.at(-1)?.time)));
    const tail = r.can.includes('read') && tailOf(events);
    if (tail) note(r, tail);
  }, [change, note]);
  const allSeen = (group: Row[]) => {
    open.current.stay = false;
    setUndo({ text: `${group.filter((r) => unread(r, marks)).length} 个记成看过了`, seen: marks.seen });
    change((m) => withSeen(m, Object.assign({}, ...group.map((r) => upTo(r)))));
  };
  const dismiss = ({ key, left }: Row) => {
    setUndo({ text: '不再放在「等你」里', seen: marks.seen });
    change((m) => withSeen(m, letGo(key, left!.at)));
  };
  const unsee = () => { if (undo) change((m) => ({ ...m, seen: undo.seen })); setUndo(null); };

  return <WmPage className="wm-ss" subTitle={rows.length ? summary(rows, look) : '各台机器上的会话：看它最近做了什么，直接说一句。'}>
    {problem && <Alert showIcon type="warning" message={problem.text} data-testid="sessions-problem" />}
    {!problem?.unavailable && <div className="wm-ss-two">
      <section className="wm-box" aria-label="会话清单"><List lists={lists} rows={rows} look={look} reading={reading} picked={row?.key} onPick={pick} onAllSeen={allSeen} undone={undo?.text} onUndo={unsee} /></section>
      <section className="wm-box" aria-label="这个会话" data-testid="session-window">
        {row ? <Window key={row.key} row={row} pinned={marks.pins.includes(row.key)} onPin={(on) => change((m) => withPin(m, row.key, on))} onRead={onRead} onLetGo={() => dismiss(row)}
          drafts={drafts} onDrafted={() => void readDrafts(page.current.signal)} fold={marks.fold} onFold={(fold) => change((m) => ({ ...m, fold }))}
          onStopped={() => change((m) => withSeen(m, letGo(row.key, Math.max(Date.now(), row.at ?? 0))))} onActed={() => {
            const at = lists?.find((l) => l.node.id === row.node)?.node;
            if (at) void readNode(at, page.current.signal);
          }} />
          : reading || asking ? <Skeleton active className="wm-ss-pad" />
            : <p className="wm-ss-pad wm-ss-quiet">{id ? '清单里没有这个会话了，可能已经归档。' : '没有会话在等你，说完的你也都看过了。点左边一个，看它最近做了什么。'}</p>}
      </section>
    </div>}
  </WmPage>;
}

function List({ lists, rows, look, reading, picked, onPick, onAllSeen, undone, onUndo }: {
  lists: NodeList[] | null; rows: Row[]; look: Look; reading: boolean; picked?: string; onPick: (r: Row) => void;
  /** 「都看过了」；undone：刚才点了什么，还能撤回 */
  onAllSeen: (group: Row[]) => void; undone?: string; onUndo: () => void;
}) {
  const [where, setWhere] = useState<string>();
  const [find, setFind] = useState('');
  const machines = [...new Map(rows.map((r) => [r.where, r.place]))].sort(([a], [b]) => a.localeCompare(b, 'zh', { numeric: true })), places = placesOf(lists ?? []);
  const site = where && rows.find((r) => r.where === where && r.site)?.site;
  const groups = parts(where ? rows.filter((r) => r.where === where) : rows, { ...look, find });
  const top = groups.filter((g) => g.part === 'pinned' || g.part === 'waiting');
  const group = ({ part, title, rows: mine }: typeof groups[number]) => {
    const name = <h2>{title}<span className="wm-sec-n">{mine.length}</span></h2>;
    const list = <ul>{mine.map((r) => <li key={r.key}>
      <button type="button" className={r.key === picked ? 'wm-ss-row wm-wi-row on' : 'wm-ss-row wm-wi-row'} aria-current={r.key === picked} data-testid="session-row" onClick={() => onPick(r)}>
        <span className="wm-ss-name"><b>{r.name}</b>{ago(movedAt(r))}</span>
        <span className="wm-ss-quiet" title={r.place}>{about(r, rowState(r, part, look))}</span>
        {r.waiting?.length || r.draft ? <span className="wm-ss-ask">{r.waiting?.length ? askText(r.waiting[0]) : draftText(r.draft!)}</span> : r.left ? <span className="wm-ss-ask">问的是：{plain(r.left.ask)}</span> : r.said && <span className="wm-ss-said">{plain(r.said.text)}</span>}
      </button>
    </li>)}</ul>;
    // 三天没动的收成一行；在找、或者开着的就在里面时摊开
    return part === 'old' ? <details key={part} open={!!find.trim() || !!where || mine.some((r) => r.key === picked)} data-testid="sessions-old"><summary className="wm-ss-part">{name}</summary>{list}</details>
      : <div key={part} data-testid={`sessions-${part}`}>
        <div className="wm-ss-part">{name}{part === 'unread' && mine.length > 1 && <Button type="link" size="small" onClick={() => onAllSeen(mine)} data-testid="sessions-all-seen">都看过了</Button>}</div>{list}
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
      {reading && <Skeleton active title={false} className="wm-ss-pad" data-testid="sessions-reading" />}
      {!reading && !groups.length && <p className="wm-ss-quiet">{find.trim() || where ? '没有找到，换个条件再看。' : lists?.length ? '这些机器上没有会话。' : '还没有登记节点。'}</p>}
      {lists?.filter((l) => l.problem).map((l) => <p key={l.node.id} className="wm-ss-quiet" title={places.get(l.node.id)!.place} data-testid="session-node-problem">{places.get(l.node.id)!.where}：{l.problem}{l.sessions ? '上面是上次读到的。' : ''}</p>)}
      {lists?.some((l) => l.truncated) && <p className="wm-ss-quiet">有的机器会话太多，只列了最近的。</p>}
    </div>
  </>;
}

/** list：哪几个会话有草稿等他发；asked：几时去问的 */
interface Drafts { list: readonly Draft[]; asked: number }
/** onActed：对它说了、停了；onStopped：停成了。自己停的，没答完也不放进「等你」；onDrafted：一份草稿发了、不用了；onLetGo：没答完的不用管了；fold：「当前任务」收没收起，没点过的看窗口高矮 */
interface Acts { onRead: OnRead; onActed: () => void; onStopped: () => void; drafts: Drafts | null; onDrafted: () => void; fold?: boolean; onFold: (fold: boolean) => void }
function Window({ row, pinned, onPin, onLetGo, onRead, ...acts }: Acts & { row: Row; pinned: boolean; onPin: (on: boolean) => void; onLetGo: () => void }) {
  const [stop, setStop] = useState<(() => void) | null>(null);
  // 在这里打不开的，它最后说的就摆在窗口里：摆出来就算看过
  const opens = row.can.includes('read');
  const shown = opens ? undefined : row.said?.at, latest = useRef(row);
  latest.current = row;
  useEffect(() => { if (shown) onRead(latest.current, []); }, [shown, onRead]);
  return <>
    <header className="wm-ss-head">
      <h2 title={row.name}>{row.name}</h2>
      <span className="wm-ss-quiet" title={row.place} data-testid="session-state">{about(row, stateText(row))}</span>
      <div className="wm-ss-acts">
        <Button onClick={() => onPin(!pinned)} data-testid="session-pin">{pinned ? '不再钉住' : '钉在最上面'}</Button>
        {row.url ? <Button href={row.url} target="_blank" rel="noopener noreferrer">去它自己的界面</Button>
          : row.site && <Button href={row.site} target="_blank" rel="noopener noreferrer" title={`打开后按名字找：${row.name}`}>在 DSH 打开</Button>}
        {row.left && <Button onClick={onLetGo} title="不再放在「等你」里" data-testid="session-let-go">不用管了</Button>}
        {stop && row.state === 'working' && row.can.includes('stop') && <Button danger onClick={stop} data-testid="session-stop">停下这一轮</Button>}
      </div>
    </header>
    {row.waiting?.map((w, i) => <Alert key={i} banner type="warning" message={<>{askText(w)} {ago(w.since)}</>} data-testid="session-waiting" />)}
    {opens ? <Conversation row={row} onRead={onRead} {...acts} onStop={setStop} />
      : <div className="wm-ss-pad" data-testid="session-said">
        {row.said ? <><p className="wm-ss-quiet">它最后说的 · {ago(row.said.at)}</p><p className="wm-ss-words">{row.said.text}</p></> : null}
        <p className="wm-ss-quiet">这是 {harnessText(row.harness)} 的会话，在这里还打不开，先看到这些。</p>
      </div>}
  </>;
}

function Conversation({ row, onRead, onActed, onStopped, onStop, drafts, onDrafted, fold, onFold }: Acts & { row: Row; onStop: (stop: (() => () => void) | null) => void }) {
  const { message } = App.useApp();
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close]);
  const box = useRef<HTMLDivElement>(null);
  const readAt = useRef(0), saidAt = useRef(0);
  const working = row.state === 'working', says = row.can.includes('say');
  const [how, setHow] = useState<'queue' | 'steer'>('queue');
  /** 说成了一句、停了一轮、窗口又读了一遍：清单里它的状态也马上再读，标题上写的和窗口里看到的是同一刻的 */
  const acted = useRef(onActed), stopped = useRef(onStopped), drafted = useRef(onDrafted), latest = useRef(row);
  acted.current = onActed;
  stopped.current = onStopped;
  drafted.current = onDrafted;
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
      id: row.id, name: row.name, standing: standingOf(latest.current), desk, onTask: setTask,
      datasource: {
        ...source,
        readPage: async (ask, signal) => {
          const listed = latest.current, page = await source.readPage(ask, signal);
          if (ask.before === undefined && !page.problem && !signal.aborted) onRead(listed, page.events);
          return page;
        },
        send: async (text, mode, signal, hand) => done(await desk.send(text, (draft) => source.send(text, mode, signal, draft ? { ...hand, draft } : hand))),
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
  useEffect(() => {
    onStop(conversation && (() => () => { void conversation.stop(); }));
    return () => onStop(null);
  }, [conversation, onStop]);
  useRepeat(async () => {
    if (!conversation || Date.now() - readAt.current < nextRead(working, Date.now() - saidAt.current)) return;
    await conversation.refresh(true);
    readAt.current = Date.now(); acted.current();
  }, 5_000, conversation !== null);
  /** 点一下就填进输入框的现成话：还没动过的换成新点的这句 */
  const put = (words: string) => conversation?.edit((draft) => addPhrase(draft, words, [...PHRASES, ...(task ? [taskText(task), ...(task.offer ? [offerText(task.offer)] : [])] : [])]));
  return <>
    {task && <TaskLines task={task} folded={fold ?? low} onFold={onFold} onPut={says ? put : undefined} />}
    {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
    {!conversation && !problem && <div role="status" className="wm-ss-pad" data-testid="conversation-loading"><Skeleton active /></div>}
    <div ref={box} className={says ? 'wm-dsh-conversation wm-ss-chat' : 'wm-dsh-conversation wm-ss-chat mute'} data-testid="session-conversation" />
    {conversation && !says && <p className="wm-ss-pad wm-ss-quiet" data-testid="session-mute">这个会话在这里只能看。要说话，去它自己的窗口里说。</p>}
    {conversation && says && <div className="wm-ss-say" data-testid="session-phrases">
      {PHRASES.map((p) => <Button key={p} onClick={() => put(p)}>{p}</Button>)}
      {working && <Segmented value={how} onChange={setHow} options={[{ value: 'queue', label: '排在后面' }, { value: 'steer', label: '现在插话' }]} data-testid="session-how" />}
    </div>}
  </>;
}
