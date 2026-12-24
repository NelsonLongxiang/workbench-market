/**
 * 「会话」（/sessions，菜单只给市场属主）：各台机器上有哪些会话、谁在等你、谁停了；点一个看它最近做了什么，直接说一句。
 * 左边清单、右边这一个会话，各滚各的。选中的写在地址里（?node=&s=），刷新、收藏回到同一个；没选过就先打开第一个等你的。
 * 只用鼠标就能办完：常用的话点一下填好、再点发出；排队还是插话、停下，都是看得见的按钮（#1720）。
 * 怎么分、怎么排、一句话是谁说的，判断在 web/src/sessions-view.ts；是不是属主、能不能读能不能说，每次由服务端判。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Input, Segmented, Select, Skeleton } from 'antd';
import WmPage from '../components/WmPage';
import RelTime from '../components/RelTime';
import { useDialog } from '../cordis-shell/ShellContext';
import { conversationDataSource } from '../cordis-shell/conversation-datasource';
import type { ConversationStopParams } from '../cordis-shell/dialogs/dsh-conversation-stop.dialog';
import { useConversation } from '../cordis-shell/use-conversation';
import { getNodes, getSessions, sessionChannel } from '../node-session';
import type { SessionProblem, SessionResult } from '../seat-session';
import { addPhrase, allRows, askText, harnessText, nextRead, partOf, parts, PHRASES, stateText, summary, type NodeList, type NodeRow, type Row } from '../sessions-view';
import { useRepeat } from '../use-repeat';

/** 空着的会话多，先列最近这些 */
const IDLE_FIRST = 20;
const ago = (ms?: number) => (ms ? <RelTime value={new Date(ms).toISOString()} /> : null);
/** 在哪台机器、是哪家的（自家的 DSH 不写）、状态、排着几句 */
const about = (r: Row, state: boolean) => [r.where, r.harness === 'dsh' ? '' : harnessText(r.harness), state ? stateText(r) : '', r.queued ? `排着 ${r.queued} 句` : ''].filter(Boolean).join(' · ');

export default function Sessions() {
  const [params, setParams] = useSearchParams();
  const [lists, setLists] = useState<NodeList[] | null>(null);
  const [problem, setProblem] = useState<SessionProblem | null>(null);

  /** 读一个节点；没应答就留着上次读到的，写明没应答 */
  const readNode = useCallback(async (node: NodeRow, signal: AbortSignal) => {
    const r = await getSessions(node.id, signal);
    if (!signal.aborted) setLists((all) => all && all.map((l) => (l.node.id !== node.id ? l : r.ok ? { node, ...r.data } : { ...l, node, problem: r.text })));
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
  const page = useRef(new AbortController());
  useEffect(() => { const now = page.current = new AbortController(); return () => now.abort(); }, []);

  const rows = useMemo(() => allRows(lists ?? []), [lists]);
  const reading = !problem && (lists === null || lists.some((l) => l.sessions === null && !l.problem));
  const node = params.get('node') ?? '', id = params.get('s') ?? '';
  const found = rows.find((r) => r.id === id && r.node === node) ?? rows.find((r) => r.id === id);
  /** 清单这一次没读到它（节点一时没应答）不关窗口 */
  const last = useRef<Row | undefined>(undefined);
  if (found) last.current = found;
  const row = found ?? (last.current?.id === id ? last.current : undefined);
  const pick = useCallback((r: Row) => setParams({ node: r.node, s: r.id }, { replace: true }), [setParams]);
  useEffect(() => {
    const first = !id && !reading ? rows.length > 0 && parts(rows)[0] : undefined;
    if (first && first.part === 'waiting') pick(first.rows[0]);
  }, [id, reading, rows, pick]);

  return <WmPage wide className="wm-ss" subTitle={rows.length ? summary(rows) : '各台机器上的会话：看它最近做了什么，直接说一句。'}>
    {problem && <Alert showIcon type="warning" message={problem.text} data-testid="sessions-problem" />}
    {!problem?.unavailable && <div className="wm-ss-two">
      <section className="wm-box" aria-label="会话清单"><List lists={lists} rows={rows} reading={reading} picked={row?.key} onPick={pick} /></section>
      <section className="wm-box" aria-label="这个会话" data-testid="session-window">
        {row ? <Window key={row.key} row={row} onActed={() => {
          const at = lists?.find((l) => l.node.id === row.node)?.node;
          if (at) void readNode(at, page.current.signal);
        }} />
          : reading ? <Skeleton active className="wm-ss-pad" />
            : <p className="wm-ss-pad wm-ss-quiet">{id ? '清单里没有这个会话了，可能已经归档。' : '没有会话在等你。点左边一个，看它最近做了什么。'}</p>}
      </section>
    </div>}
  </WmPage>;
}

function List({ lists, rows, reading, picked, onPick }: { lists: NodeList[] | null; rows: Row[]; reading: boolean; picked?: string; onPick: (r: Row) => void }) {
  const [where, setWhere] = useState<string>();
  const [find, setFind] = useState('');
  const [all, setAll] = useState(false);
  const machines = [...new Set(rows.map((r) => r.where))].sort((a, b) => a.localeCompare(b, 'zh'));
  const groups = parts(where ? rows.filter((r) => r.where === where) : rows, find);
  return <>
    <div className="wm-ss-find">
      <Select allowClear placeholder="全部机器" aria-label="哪台机器" value={where} onChange={setWhere} options={machines.map((m) => ({ value: m, label: m }))} data-testid="sessions-machine" />
      <Input allowClear placeholder="按名字找" aria-label="找会话" value={find} onChange={(e) => setFind(e.target.value)} data-testid="sessions-find" />
    </div>
    <div className="wm-ss-scroll">
      {groups.map((g) => {
        const shown = g.part === 'idle' && !all && !find.trim() ? g.rows.slice(0, IDLE_FIRST) : g.rows;
        return <div key={g.part} data-testid={`sessions-${g.part}`}>
          <h2 className="wm-ss-part">{g.title}<span className="wm-sec-n">{g.rows.length}</span></h2>
          <ul>{shown.map((r) => <li key={r.key}>
            <button type="button" className={r.key === picked ? 'wm-ss-row wm-wi-row on' : 'wm-ss-row wm-wi-row'} aria-current={r.key === picked} data-testid="session-row" onClick={() => onPick(r)}>
              <span className="wm-ss-name"><b>{r.name}</b>{ago(r.at)}</span>
              {/* 段名已经写了状态，再写一遍只在它多说了什么的时候 */}
              <span className="wm-ss-quiet">{about(r, partOf(r) !== r.state || !!r.why)}</span>
              {r.waiting?.length ? <span className="wm-ss-ask">{askText(r.waiting[0])}</span> : r.said && <span className="wm-ss-said">{r.said.text}</span>}
            </button>
          </li>)}</ul>
          {shown.length < g.rows.length && <Button block type="text" onClick={() => setAll(true)} data-testid="sessions-more">再看 {g.rows.length - shown.length} 个</Button>}
        </div>;
      })}
      {reading && <Skeleton active title={false} className="wm-ss-pad" data-testid="sessions-reading" />}
      {!reading && !groups.length && <p className="wm-ss-quiet">{find.trim() || where ? '没有找到，换个条件再看。' : lists?.length ? '这些机器上没有会话。' : '还没有登记节点。'}</p>}
      {lists?.filter((l) => l.problem).map((l) => <p key={l.node.id} className="wm-ss-quiet" data-testid="session-node-problem">{l.machine?.name ?? l.node.address}：{l.problem}{l.sessions ? '上面是上次读到的。' : ''}</p>)}
      {lists?.some((l) => l.truncated) && <p className="wm-ss-quiet">有的机器会话太多，只列了最近的。</p>}
    </div>
  </>;
}

function Window({ row, onActed }: { row: Row; onActed: () => void }) {
  const [stop, setStop] = useState<(() => void) | null>(null);
  return <>
    <header className="wm-ss-head">
      <h2>{row.name}</h2>
      <span className="wm-ss-quiet" data-testid="session-state">{about(row, true)}</span>
      {row.url && <Button href={row.url} target="_blank" rel="noopener noreferrer">去它自己的界面</Button>}
      {stop && row.state === 'working' && <Button danger onClick={stop} data-testid="session-stop">停下这一轮</Button>}
    </header>
    {row.waiting?.map((w, i) => <Alert key={i} banner type="warning" message={<>{askText(w)} {ago(w.since)}</>} data-testid="session-waiting" />)}
    {row.here ? <Conversation row={row} onActed={onActed} onStop={setStop} />
      : <div className="wm-ss-pad" data-testid="session-said">
        {row.said ? <><p className="wm-ss-quiet">它最后说的 · {ago(row.said.at)}</p><p className="wm-chat-text">{row.said.text}</p></> : null}
        <p className="wm-ss-quiet">这是 {harnessText(row.harness)} 的会话，在这里还打不开，先看到这些。</p>
      </div>}
  </>;
}

function Conversation({ row, onActed, onStop }: { row: Row; onActed: () => void; onStop: (stop: (() => () => void) | null) => void }) {
  const { message } = App.useApp();
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close]);
  const box = useRef<HTMLDivElement>(null);
  const readAt = useRef(0), saidAt = useRef(0);
  const working = row.state === 'working';
  const [how, setHow] = useState<'queue' | 'steer'>('queue');
  /** 说成了一句、停了一轮：清单里它的状态也变了，马上再读一遍 */
  const acted = useRef(onActed);
  acted.current = onActed;
  const { conversation, problem } = useConversation(box, row.key, async (dsh, container) => {
    const source = conversationDataSource(sessionChannel(row.node, row.id));
    const done = (r: SessionResult<string>) => { if (r.ok) { saidAt.current = Date.now(); acted.current(); } return r; };
    const mounted = await dsh.mountConversation(container, {
      id: row.id, name: row.name, live: true,
      datasource: {
        ...source,
        send: async (text, mode, signal) => done(await source.send(text, mode, signal)),
        stop: async (signal) => {
          const r = done(await source.stop(signal));
          if (!signal.aborted) void message[r.ok ? 'info' : 'warning'](r.ok ? r.data : r.text);
          return r;
        },
      },
      confirmStop: () => new Promise((yes) => { show({ confirm: async () => yes(true), cancel: () => yes(false) }); }),
    });
    readAt.current = Date.now();
    return mounted;
  });
  useEffect(() => { conversation?.setRunning(working); }, [conversation, working]);
  useEffect(() => { conversation?.setSendMode(how); }, [conversation, how]);
  useEffect(() => {
    onStop(conversation && (() => () => { void conversation.stop(); }));
    return () => onStop(null);
  }, [conversation, onStop]);
  useRepeat(async () => {
    if (!conversation || Date.now() - readAt.current < nextRead(working, Date.now() - saidAt.current)) return;
    await conversation.refresh(true);
    readAt.current = Date.now();
  }, 5_000, conversation !== null);
  return <>
    {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
    {!conversation && !problem && <div role="status" className="wm-ss-pad" data-testid="conversation-loading"><Skeleton active /></div>}
    <div ref={box} className="wm-dsh-conversation wm-ss-chat" data-testid="session-conversation" />
    {conversation && <div className="wm-ss-say" data-testid="session-phrases">
      {PHRASES.map((p) => <Button key={p} onClick={() => conversation.edit((draft) => addPhrase(draft, p))}>{p}</Button>)}
      {working && <Segmented value={how} onChange={setHow} options={[{ value: 'queue', label: '排在后面' }, { value: 'steer', label: '现在插话' }]} data-testid="session-how" />}
    </div>}
  </>;
}
