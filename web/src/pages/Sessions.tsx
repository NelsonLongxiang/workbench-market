/**
 * 「会话」（/sessions，菜单只给市场属主）：各台机器上有哪些会话、谁在等你、谁说完了你还没看；点一个看它最近做了什么，直接说一句。
 * 左边清单、右边这一个会话，各滚各的。选中的写在地址里（?node=&s=），刷新、收藏回到同一个；没选过就先打开最急的那个等你的，没有就最近说完、你还没看的。
 * 清单怎么读、看到哪儿了记在哪，在 web/src/use-sessions.ts，和全景用同一份。
 * 别的电脑上开着的 Claude Code、Antigravity 窗口也能说：那台的程序替他打进去。头一次从这个浏览器说，要他去那台上点一次「允许」，页面上写着要对的短码。
 * 只用鼠标就能办完：常用的话点一下填好、再点发出；排队还是插话、停下，都是看得见的按钮（#1720）。
 * 状态签只说这个会话自己此刻怎样，有几件等他定的另放一个小标：在干活的照写在干活，不因为有事等他就看不出它在动。
 * 智能体替他拟好的话放在那个会话的输入框里（cordis-shell/seat-conversation/drafts.ts），等他点「发出」；请他办的、它问的，一件一张摆在窗口最上面。清单上都归在「等你」。
 * 它问过的，他答了才撤（web/src/owner-asks.ts）：后来又说了别的、又做起别的，都还在；别的会话替他答了的，清单上写着是谁、怎么答的。
 * 停下来的会话，去里面看一眼它收尾在说什么：在等他回话的归在「等你」，没有要他看的（定时说一声没有变化的、回别的智能体的、只应了一声的）收成一行，别的是「说完了你还没看」。
 * 从网页上开的会话没有自己的窗口：动手前问的那一步在这里批（components/PermitCard.tsx）。开一个新的、把关掉的接着用，在右边那一块（?new=1，components/OpenSession.tsx）。
 * 节点自己的 DSH 会话，「发出」旁边能换模型和思考等级，标题栏上能原地重置（components/ResetSession.tsx）；那台还没开通的，点了先开通（components/OpenHands.tsx）。别家的只写着在用哪个模型。
 * 说得到它、它又没有没做完的目标，常用的话后面有一个「一直做下去」：点开写一句要的结果，设上以后它自己一轮接一轮做（components/GoalEditor.tsx）；目标原话、第几轮、改和停，摆在输入框上面。
 * 会话里写着的文件，点一下在右边打开（components/FilePane.tsx）：图、网页、md、表、PDF、代码。关了，还停在刚才那一句。
 * 会话停下来让他选一个的：排在「等你」最前，写着还剩几分钟；题目和选项摆在输入框上面，点一个写进输入框。过了时间没人选的，留到他看过。
 * 怎么分、怎么排、一句话是谁说的，判断在 web/src/sessions-view.ts；是不是属主、能不能读能不能说，每次由服务端判。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Input, Popconfirm, Segmented, Select, Skeleton, type InputRef } from 'antd';
import { BorderOutlined, CheckSquareFilled, DownOutlined } from '@ant-design/icons';
import WmPage from '../components/WmPage';
import AskCard from '../components/AskCard';
import FilePane, { type FileOpened } from '../components/FilePane';
import GoalEditor, { type GoalOpened } from '../components/GoalEditor';
import { useLetsSwitch } from '../components/LetsSwitch';
import OpenHands, { type Purpose } from '../components/OpenHands';
import OpenSession, { TakeUp, type Landing } from '../components/OpenSession';
import PermitCard from '../components/PermitCard';
import ResetSession from '../components/ResetSession';
import SessionLine from '../components/SessionLine';
import SessionOrigin, { HarnessLabel, HarnessPicked } from '../components/SessionOrigin';
import MachinePanel, { MachinePanelButton } from './sessions/MachinePanel';
import SchedulePanel, { ScheduleButton } from './sessions/SchedulePanel';
import SessionReportDrawer from './sessions/SessionReportDrawer';
import RelTime, { agoText } from '../components/RelTime';
import Sign, { Count } from '../components/Sign';
import TaskLines from '../components/TaskLines';
import QuestionCard, { LostPicks } from '../components/QuestionCard';
import { Entry, Options } from '../components/TodoList';
import { useDialog } from '../cordis-shell/ShellContext';
import { conversationDataSource, type Waits } from '../cordis-shell/conversation-datasource';
import type { ConversationStopParams } from '../cordis-shell/dialogs/dsh-conversation-stop.dialog';
import { prepareConversation, useConversation } from '../cordis-shell/use-conversation';
import type { FileAsked } from '../cordis-shell/conversation-host';
import { createDesk, keptIn } from '../cordis-shell/seat-conversation/drafts';
import { nameOf, type Choice } from '../choice-view';
import { DONE } from '../../../server/src/closing-words';
import { hurry, onSent } from '../courier';
import { buildMachineCards, createMachineHistoryGate, MACHINE_HISTORY_MIN_INTERVAL_MS, type MachineHistoryPoint, type MachineStat } from '../machine-panel-view';
import { goalBook } from '../goal-book';
import { decideDraft, getMachinesHistory, sessionChannel, setSessionWatch } from '../node-session';
import { askFor, opening as handsAsked, toOpen } from '../open-hands';
import { noteSaid } from '../owner-asks';
import { pageShown } from '../page-stalls';
import { AS_PEER, byHand, newerIn, type Doing, type SessionEvent, type SessionResult } from '../seat-session';
import { canGoal, goalChoices, goalSteps } from '../session-goal';
import { changeModel, readModels } from '../session-model';
import { cleanRenameInput, RENAME_NAME_MAX, renameSession } from '../session-rename';
import { aboutOf, lineOf, taskOn } from '../session-line';
import { OPENERS } from '../session-open';
import { addPhrase, answeredBy, AT_BOX, badgeOf, barredBy, boxed, choosing, countText, elsewhere, far, filterRows, firstUp, fromWeb, goalLine, harnessCounts, harnessText, heldText, includesDsh, inPlace, inRound, isClosed, JUST_SAID, letAllGo, letGo, modelWay, MORE_ROUNDS, moreRounds, muteText, needOfAsk, needsOf, nextRead, noRecallText, noStopText, noteAsleep, noteAwake, noteStopped, offerText, outsideRows, parts, pauseFirst, PHRASES, phrasesFor, picks, placesOf, plain, readsWhen, resting, seenTo, siteOf, standingOf, stillAsked, stillTold, stillAsleep, swapPhrase, tellsHeld, typedInto,
  pickedSession, reportedChat, sessionParams, tailOf, tally, taskText, taskWords, toggleHarness, toneOf, unread, WATCH_ADD_ROUNDS_DESC, WATCH_NO_DEPUTY, WATCH_NO_NUDGE, watchCanNudge, watchLine, watchRoundLine, withPin, withSeen, type Badge, type Live, type Look, type Marks, type Need, type NodeList, type NodeRow, type Part, type Row, type SessionSift, type SessionWatch, type TaskSaid } from '../sessions-view';
import { letAskGo } from '../todo-send';
import { seekingText, type Todo } from '../todo-view';
import { doneWithUndo } from '../undo-message';
import { useRepeat } from '../use-repeat';
import { useTimers } from '../use-schedules';
import { useSessions, type Drafts } from '../use-sessions';
import { unseenIn } from '../unseen';

const ago = (ms?: number) => (ms ? <RelTime value={new Date(ms).toISOString()} /> : null);
/** 它最后说的：清单上就带着，不用另外去取 */
const lastWords = ({ said }: Row) => said && <><p className="wm-ss-quiet">它最后说的 · {ago(said.at)}</p><p className="wm-ss-words">{said.text}</p></>;
/** 窗口矮（笔记本屏幕放大到 125%）的，「当前任务」先收着，把地方留给对话 */
const useLow = () => useSyncExternalStore((on) => { window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, () => window.innerHeight < 700);
/** 窗口读到了最新一页：哪个会话（读之前清单上的样子）、最近的几件事、读的时候它在做什么 */
type OnRead = (r: Row, events: readonly SessionEvent[], now?: Doing) => void;

export default function Sessions() {
  const [params, setParams] = useSearchParams();
  const node = params.get('node') ?? '', id = params.get('s') ?? '', machine = params.get('machine') ?? '', opening = params.has('new');
  /** 地址里写着的这一个；开新会话的那一块开着时，留着它，点「返回」还回到它 */
  const here = id ? { node, s: id, ...(machine ? { machine } : {}) } : undefined;
  const pickOf = (all: Row[]) => (opening ? undefined : pickedSession(all, node, id, machine));
  const [live, setLive] = useState<Live>();
  const { lists, problem, rows: listed, drafts, todos, me, marks, change, reading, looking, asking, clear, whole, seeking: left, note, noteChoice, forget, again, renamed, watched, letIn, nodesAgain, draftsAgain } = useSessions(true, pickOf, live);
  useEffect(prepareConversation, []);
  useEffect(() => { if (clear) pageShown('sessions'); }, [clear]);
  useEffect(() => { if (!reading) pageShown('sessions', 'lists'); }, [reading]);
  useEffect(() => { if (whole) pageShown('sessions', 'settled'); }, [whole]);
  const found = pickOf(listed);
  /** 清单这一次没读到它（节点一时没应答）不关窗口 */
  const last = useRef<Row | undefined>(undefined);
  if (found) last.current = found;
  const previous = last.current;
  // 临时读不到的清单由 useSessions 保留。已从清单撤下的外部会话，连同旧正文一起收起。
  const keep = !opening && previous?.id === id && !reportedChat(previous);
  const now = found ?? (keep ? previous : undefined);
  if (!now) last.current = undefined;
  /** 正开着的这个；打开时还没看过的，留在原来的位置，直到它又干起活来、或者点了下一个 */
  const open = useRef({ key: '', stay: false, from: 0 });
  if (now && open.current.key !== now.key) open.current = { key: now.key, stay: unread(now, marks), from: seenTo(marks, now.key) };
  else if (now && !resting(now)) open.current.stay = false;
  const look: Look = { marks, open: { ...open.current } }, still = (r: Row) => stillTold(stillAsked(r, look), look), rows = listed.map(still), row = now && still(now);
  const list = useRef<HTMLElement>(null), [sift, setSift] = useState(ALL);
  /** 刚才记成看过了、不用管了的，还能撤回 */
  const [undo, setUndo] = useState<{ text: string; seen: Marks['seen'] } | null>(null);
  /** 右边打开着的文件，是哪个会话的；换一个会话就收起来。hold：对话就要变宽变窄了，眼前那一句留在原处 */
  const [file, setFile] = useState<(FileOpened & { row: string }) | null>(null), hold = useRef<() => void>(() => {});
  const [machinesOpen, setMachinesOpen] = useState(false);
  /** 各台机器的定时：清单摆好了再去读，不和它抢；从全景点「去看」来的，一来就开着 */
  const timers = useTimers(clear ? lists : null), [timersOpen, setTimersOpen] = useState(() => params.has('timers'));
  const [machineHistory, setMachineHistory] = useState<{ machines: MachineStat[]; history: Record<string, MachineHistoryPoint[]> }>({ machines: [], history: {} });
  const [machinesLoading, setMachinesLoading] = useState(false);
  const loadMachinesHistory = useCallback(async () => {
    setMachinesLoading(true);
    try {
      const data = await getMachinesHistory();
      if (data.ok) setMachineHistory({ machines: data.data.machines, history: data.data.history });
    } catch {
      // 机器历史库读不到时退回列表实时带回的采样，不阻断会话页
    } finally {
      setMachinesLoading(false);
    }
  }, []);
  const machineHistoryGate = useMemo(() => createMachineHistoryGate(loadMachinesHistory), [loadMachinesHistory]);
  const requestMachinesHistory = useCallback((force = false) => {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    machineHistoryGate.request({ open: machinesOpen, hidden, unavailable: !!problem?.unavailable, force });
  }, [machineHistoryGate, machinesOpen, problem?.unavailable]);
  useEffect(() => {
    if (!machinesOpen || problem?.unavailable) return;
    requestMachinesHistory(false);
    const timer = window.setInterval(() => requestMachinesHistory(false), MACHINE_HISTORY_MIN_INTERVAL_MS);
    const onVisible = () => requestMachinesHistory(false);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [machinesOpen, problem?.unavailable, requestMachinesHistory]);
  const machineCards = useMemo(
    () => buildMachineCards(lists ?? [], rows, machineHistory.machines, machineHistory.history),
    [lists, rows, machineHistory],
  );
  const toggleTimers = () => { hold.current(); setMachinesOpen(false); setFile(null); setTimersOpen(!timersOpen); };
  const toggleMachines = useCallback(() => {
    hold.current();
    setTimersOpen(false);
    setMachinesOpen((was) => {
      const next = !was;
      if (next) setFile(null);
      return next;
    });
  }, []);
  const openFile = useCallback((r: Row, asked: FileAsked) => {
    setMachinesOpen(false); setTimersOpen(false);
    setFile((was) => ({ row: r.key, asked, n: (was?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => { setFile((f) => (f?.row === row?.key ? f : null)); }, [row?.key]);
  /** 清单上点的「就按这个」「改」、窗口最上面点的回答（was 是上一次点的，换掉它）、开新会话时先写好没说成的第一句（why 是为什么）：打开那个会话，窗口好了就放进输入框，由他自己点「发出」 */
  const [ready, setReady] = useState<{ id: string; words: string; was?: string; why?: string } | null>(null);
  const goTo = useCallback((to: Landing, at: Record<string, string> = { node: to.node, s: to.id }) => { setUndo(null); setReady(to.words ? { id: to.id, words: to.words, why: to.why } : null); setParams(at, { replace: true }); }, [setParams]);
  const pick = useCallback((r: Row, words?: string) => goTo({ node: r.node, id: r.id, words }, sessionParams(r)), [goTo]);
  /** 刚开好的，清单里还没有它；刚接上的，清单上还写着没开着；刚批过一步的，它还没接着做：勤着再读那一台，读到能对它说话了、过了一阵（till）就停 */
  const [chase, setChase] = useState<{ node: string; till: number; opened?: string } | null>(null), landed = chase?.opened && found?.id === chase.opened && found.can.includes('say');
  useEffect(() => { if (landed) setChase(null); }, [landed]);
  useRepeat(async () => { if (chase && Date.now() < chase.till) again(chase.node); else setChase(null); }, 2_000, !!chase);
  const land = (to: Landing) => { setChase({ node: to.node, till: Date.now() + 20_000, opened: to.id }); setFresh(to.id); goTo(to); };
  /** 刚从这里开的：清单里没有，不是归档了，是那台还没报上来 */
  const [fresh, setFresh] = useState('');
  /** 「开通换模型」「开通看文件」的小窗开着的是哪一台、他来开的是哪一样。他在那台的页面上点成了一样，各台给了什么就马上再读一遍，小窗关了也一样 */
  const [handsOf, setHandsOf] = useState<{ node: string; where: string; what: Purpose } | null>(null), granted = useSyncExternalStore(handsAsked.subscribe, handsAsked.count), counted = useRef(granted);
  useEffect(() => { if (counted.current !== granted) { counted.current = granted; nodesAgain(); } }, [granted, nodesAgain]);
  /** 写目标的那一块开在哪个会话里：去看了别的再回来还开着。撤掉了又点「撤回」的，这时候在看别的，也回到它那里 */
  const [aiming, setAiming] = useState<(GoalOpened & { key: string }) | null>(null);
  const openAim = (r: Row, to: GoalOpened | null) => { setAiming((was) => (to ? { ...to, key: r.key } : was?.key === r.key ? null : was)); if (to?.gone) pick(r); };
  /** 「重置」的小窗，一个会话一个：点下去以后能先收起来，各自看着自己那一个办完。n：第几次点开；renewed：哪个会话的记录刚动过，窗口马上再读一遍 */
  const [resets, setResets] = useState<readonly { row: Row; n: number }[]>([]), [renewed, setRenewed] = useState({ key: '', n: 0 });
  const openReset = (r: Row) => setResets((all) => (all.some((x) => x.row.key === r.key) ? all.map((x) => (x.row.key === r.key ? { ...x, n: x.n + 1 } : x)) : [...all, { row: r, n: 1 }]));
  useEffect(() => {
    const first = id || reading || opening ? undefined : firstUp(rows, marks);
    // 停下来让你选的只等几分钟，先看清楚有没有；再是节点说在问你的、有草稿等你发的，在这里回得了就马上开；别的等每个都看清楚了再挑
    if (first && !asking && (((first.waiting?.length || first.held?.some((d) => !d.todo) || choosing(first)) && !elsewhere(first)) || !looking)) pick(first);
  }, [id, opening, reading, looking, asking, rows, marks, pick]);

  /** 清单里写着的都算看到了：清单是先读的，窗口后读，不会把还没读到的也算进去 */
  const upTo = (r: Row, time = 0) => ({ [r.key]: Math.max(time, r.said?.at ?? 0, r.at ?? 0) });
  /** 在后台的标签页里读到的，不算他看过：等他回到这一页再记 */
  const unmarked = useRef<(() => void) | null>(null);
  useEffect(() => {
    const back = () => { if (document.hidden) return; unmarked.current?.(); unmarked.current = null; };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  const onRead = useCallback<OnRead>((r, events, now) => {
    const at = events.at(-1)?.time, mark = () => change((m) => withSeen(m, upTo(r, at)));
    // 清单上已经是这个样子的，不用再说
    if (now && far(r) && (now.state !== r.state || now.why !== r.why || (at ?? 0) > (r.at ?? 0))) setLive({ ...now, key: r.key, heard: Date.now(), at });
    if (document.hidden) unmarked.current = mark; else mark();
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
    change((m) => withSeen(m, letAllGo(r)));
  };
  const unsee = () => { if (undo) change((m) => ({ ...m, seen: undo.seen })); setUndo(null); };
  const host = row && lists?.find((l) => l.node.id === row.node)?.node;
  const openHands = (what: Purpose) => { if (!row || !host) return; setHandsOf({ node: host.id, where: row.where, what }); void askFor(host.id, toOpen(host, what === 'reset' ? 'hands' : what, Date.now())); };
  /** 停成了：他自己停的，没答完也不放进「等你」 */
  const stopped = (r: Row) => change((m) => withSeen(m, noteStopped(r.key, Math.max(Date.now(), r.at ?? 0))));
  /** 点页头的小卡：筛着的先放开，再把那一段滚到清单最上面；都在「常用」「等你」里的，滚到头一个。看着文件、清单收起来了的，先把文件关掉 */
  const show = (part: Part) => {
    flushSync(() => { setSift(ALL); if (!list.current?.offsetParent) setFile(null); });
    (list.current?.querySelector(`[data-testid=sessions-${part}]`) ?? list.current?.querySelector(`:is([data-part=${part}], [data-state=${part}])`))?.scrollIntoView({ block: 'start' });
  };
  /** 清单先摆出来了、还没看清停在哪的几个：看完了一起换，说不定还有在等他的 */
  const many = clear ? tally(rows, look) : [], seeking = clear ? left : 0;
  const watchCount = clear ? rows.filter((r) => !!r.watch?.enabled).length : 0, letIns = clear ? rows.filter((r) => r.lets?.on) : [], letsCount = letIns.length;
  // 筛着的一样一个都没有了，就不再筛它：不留一张空清单
  useEffect(() => {
    if (clear && ((sift.watched && !watchCount) || (sift.lets && !letsCount))) setSift((s) => ({ ...s, ...(watchCount ? {} : { watched: undefined }), ...(letsCount ? {} : { lets: undefined }) }));
  }, [sift.watched, sift.lets, clear, watchCount, letsCount]);
  /** 开好了，清单里还没有它，或者头一秒还读不了 */
  const arriving = chase?.opened === id && !!id && !row?.can.includes('read');

  return <WmPage className="wm-ss" subTitle={many.length > 0 || watchCount > 0 || letsCount > 0 ? <span className="wm-ss-many" data-testid="sessions-many">
    {many.map((x) => <button key={x.part} type="button" className="wm-state" data-tone={x.tone} onClick={() => show(x.part)}><b>{x.n}</b> {x.text}</button>)}
    {watchCount > 0 && <button type="button" className="wm-ss-watch-chip" aria-pressed={!!sift.watched} onClick={() => setSift((s) => ({ ...s, watched: s.watched ? undefined : true }))} data-testid="sessions-filter-watch"><b>{watchCount}</b> 个在帮你盯</button>}
    {letsCount > 0 && <button type="button" className="wm-ss-watch-chip" aria-pressed={!!sift.lets} onClick={() => setSift((s) => ({ ...s, lets: s.lets ? undefined : true }))} data-testid="sessions-filter-lets"><b>{letsCount}</b> 个让{letIns[0].speaker}说话</button>}
    {seeking > 0 && <span role="status" data-testid="sessions-seeking">{seekingText(seeking)}</span>}
  </span>
    : seeking > 0 ? <span role="status" data-testid="sessions-seeking">{seekingText(seeking)}</span> : rows.length && clear ? `${rows.length} 个会话都空着` : '各台机器上的会话：看它最近做了什么，直接说一句。'}
    extra={lists && !problem?.unavailable && <>
      <MachinePanelButton cards={machineCards} open={machinesOpen} onToggle={toggleMachines} />
      <ScheduleButton timers={timers} marks={marks} open={timersOpen} onToggle={toggleTimers} />
      <SessionReportDrawer lists={lists} refresh={again} />
      {lists.some((l) => l.node.paired && l.node.voice) && <Button type="primary" disabled={opening} onClick={() => { setUndo(null); setParams({ new: '1', ...here }, { replace: true }); }} data-testid="session-new">开一个新会话</Button>}
    </>}>
    {problem && <Alert showIcon type="warning" message={problem.text} data-testid="sessions-problem" />}
    <LostPicks rows={rows} />
    {!problem?.unavailable && <div className="wm-ss-two" data-place={file || machinesOpen || timersOpen ? '' : undefined}>
      <section className="wm-box" aria-label="会话清单" ref={list}><List lists={lists} rows={rows} look={look} sift={sift} onSift={setSift} reading={reading} clear={clear} picked={row?.key} onPick={pick} onAllSeen={allSeen} undone={undo?.text} onUndo={unsee} /></section>
      <section className="wm-box" aria-label="这个会话" data-testid="session-window">
        {opening ? lists && (me || !reading) ? <OpenSession lists={lists} me={me} onOpened={land} onBack={() => setParams(here ?? {}, { replace: true })} /> : <Skeleton active className="wm-ss-pad" />
          : arriving ? <div className="wm-ss-pad" data-testid="session-opening"><p role="status" className="wm-ss-quiet">开好了，正在取它的窗口。</p><Skeleton active title={false} /></div>
          : row ? <Window key={row.key} row={row} host={host} onOpenHands={openHands} hold={hold} onFile={openFile} onHostAgain={nodesAgain} badge={badgeOf(row, { ...look, open: { ...open.current, stay: false } })} asks={(todos ?? []).filter((t) => t.kind === 'entry' && t.entry.session === row.id) as AskHim[]} pinned={marks.pins.includes(row.key)} onPin={(on) => change((m) => withPin(m, row.key, on))} onRead={onRead} onLetGo={() => dismiss(row)} change={change} onPut={(words, was) => setReady({ id: row.id, words, was })}
          drafts={drafts} onDrafted={draftsAgain} words={ready?.id === row.id ? ready.words : undefined} was={ready?.id === row.id ? ready.was : undefined} why={ready?.id === row.id ? ready.why : undefined} onPlaced={() => setReady(null)} onOpened={land} onTaken={() => { again(row.node); setChase({ node: row.node, till: Date.now() + 10_000 }); }} fold={marks.fold} onFold={(fold) => change((m) => ({ ...m, fold }))}
          onStopped={() => stopped(row)} onReset={row.site && host?.hands !== undefined ? () => (host.hands ? openReset(row) : openHands('reset')) : undefined} renewed={renewed.key === row.key ? renewed.n : 0} onSaid={(r, text) => change((m) => withSeen(m, noteSaid(r, text)))} onChoice={noteChoice} onTold={(at) => change((m) => withSeen(m, letGo(row.key, at)))}
          aiming={aiming?.key === row.key ? aiming : null} onAim={(to) => openAim(row, to)} me={me} asleep={stillAsleep(row, marks)} onAsleep={(on) => change((m) => (on ? withSeen(m, noteAsleep(row.key, Date.now())) : noteAwake(m, row.key)))} onActed={() => again(row.node)} onRenamed={(name) => { renamed(row.node, row.id, name); void again(row.node); }} onWatched={(w) => { watched(row.node, row.id, w); void again(row.node); }} onLets={(to) => { letIn(row.node, row.id, to); void again(row.node); }} />
          : reading || looking || !clear ? <Skeleton active className="wm-ss-pad" />
            : <p className="wm-ss-pad wm-ss-quiet">{id && id === fresh ? '开好了，那台还没把它报上来。过一会儿它会出现在左边，这里也会自己打开。'
              : id ? '清单里没有这个会话了，可能已经归档。'
              : rows.some(reportedChat) ? '从左侧选择会话，查看状态和对话详情。'
                : '没有会话在等你，说完的你也都看过了。点左边一个，看它最近做了什么。'}</p>}
      </section>
      {!opening && row && file?.row === row.key && <FilePane node={row.node} session={row.id} folder={row.folder} file={file} onOpen={openHands} hold={() => hold.current()} onClose={() => { hold.current(); setFile(null); }} />}
      {machinesOpen && <MachinePanel cards={machineCards} pickedSessionKey={row?.key} loading={machinesLoading} onPickSession={(r) => pick(r)} onRefresh={() => { nodesAgain(); requestMachinesHistory(true); }} onClose={() => { hold.current(); setMachinesOpen(false); }} />}
      {timersOpen && <SchedulePanel timers={timers} marks={marks} change={change} picked={row && `${row.node} ${row.id}`} opens={(node, session) => { const r = rows.find((x) => x.node === node && x.id === session); return r && (() => pick(r)); }} onClose={toggleTimers} />}
    </div>}
    {handsOf && <OpenHands {...handsOf} onClose={(done) => { setHandsOf(null); if (done && handsOf.what === 'reset' && row) openReset(row); }} />}
    {resets.map(({ row: was, n }) => {
      const r = still(listed.find(({ key }) => key === was.key) ?? was), gone = () => setResets((all) => all.filter((x) => x.row.key !== was.key));
      return <ResetSession key={was.key} row={r} n={n} there={r.site && <ToDsh row={r} asleep={stillAsleep(r, marks)} data-testid="reset-there">在 DSH 打开</ToDsh>} onGone={gone} onOpenHands={() => { gone(); openHands('reset'); }} onStopped={() => { stopped(r); again(r.node); }} onReset={() => { forget(r); again(r.node); setRenewed(({ n: times }) => ({ key: r.key, n: times + 1 })); }} onPut={(words) => pick(r, words)} />;
    })}
  </WmPage>;
}

/** 收成一行的一段：点开了才画里面的几十行。must：非摊开不可的时候跟着摊开，过后照他点的 */
function Fold({ must, title, children, ...rest }: { must: boolean; title: ReactNode; children: () => ReactNode; 'data-testid': string }) {
  const [open, setOpen] = useState(must), [was, setWas] = useState(must);
  if (was !== must) { setWas(must); setOpen(must); }
  return <details open={open} {...rest}><summary className="wm-ss-part" onClick={(e) => { e.preventDefault(); setOpen(!open); }}>{title}</summary>{open && children()}</details>;
}

/** 机器、客户端、「在帮我盯」和搜索词可以一起筛。 */
const ALL: SessionSift = { sources: [], find: '' };
function List({ lists, rows, look, sift, onSift, reading, clear, picked, onPick, onAllSeen, undone, onUndo }: {
  lists: NodeList[] | null; rows: Row[]; look: Look; sift: SessionSift; onSift: (sift: SessionSift) => void; reading: boolean; clear: boolean; picked?: string;
  /** words：打开它，顺手放进输入框的一句 */
  onPick: (r: Row, words?: string) => void;
  /** 「都看过了」；undone：刚才点了什么，还能撤回 */
  onAllSeen: (group: Row[]) => void; undone?: string; onUndo: () => void;
}) {
  const { where, sources, watched, lets, find } = sift;
  const filtered = !!(find.trim() || where || sources.length || watched || lets);
  const machines = [...new Map(rows.map((r) => [r.where, r.place]))].sort(([a], [b]) => a.localeCompare(b, 'zh', { numeric: true })), places = placesOf(lists ?? []);
  const withDsh = includesDsh(sources);
  const site = where && withDsh && rows.find((r) => r.where === where && r.site)?.site;
  const visible = filterRows(rows, sift);
  const harnesses = harnessCounts(rows, sift);
  const showHarnesses = harnesses.some((h) => h.source !== 'dsh') || sources.length > 0, pickSource = (h: string) => onSift({ ...sift, sources: toggleHarness(sources, h) });
  const groups = clear ? parts(visible, { ...look, find }) : [];
  const top = groups.filter((g) => g.part === 'pinned' || g.part === 'waiting'), outside = clear && !watched && !lets && withDsh ? outsideRows(lists ?? [], where, find) : [];
  /** 点的是哪一行，照清单此刻的那一份找：没变的行不重画，手里拿的可能是上一份的 */
  const now = useRef({ rows, onPick });
  now.current = { rows, onPick };
  const pick = useCallback((key: string, put?: 'offer' | 'change') => {
    const r = now.current.rows.find((x) => x.key === key), task = r && taskOn(r);
    if (r) now.current.onPick(r, put && task ? put === 'offer' ? offerText(task.offer!) : taskText(task) : undefined);
  }, []);
  const group = ({ part, title, rows: mine }: typeof groups[number]) => {
    const name = <h2>{title}<span className="wm-sec-n">{mine.length}</span></h2>;
    const list = () => <ul>{mine.map((r) => { const line = lineOf(r, look); return <SessionLine key={r.key} id={r.key} {...line} when={line.at ? agoText(line.at) : undefined} picked={r.key === picked} onPick={pick} />; })}</ul>;
    const seen = <Button type="link" size="small" onClick={() => onAllSeen(mine)} data-testid="sessions-all-seen">都看过了</Button>;
    // 没有要他看的、三天没动的、窗口关掉了的，各收成一行；在找、或者开着的就在里面时摊开
    return part === 'old' || part === 'routine' || part === 'closed' ? <Fold key={part} must={filtered || mine.some((r) => r.key === picked)} title={name} data-testid={`sessions-${part}`}>
      {() => <>{part === 'routine' && <div className="wm-ss-part">定时说一声没有变化的、回别的智能体的，没有要你看的。{seen}</div>}{list()}</>}</Fold>
      : <div key={part} data-testid={`sessions-${part}`}>
        <div className="wm-ss-part">{name}{part === 'unread' && mine.length > 1 && seen}</div>{list()}
      </div>;
  };
  return <>
    <div className="wm-ss-find" data-place={filtered ? '' : undefined}>
      <Select size="small" allowClear placeholder="全部机器" aria-label="只看哪台机器" popupMatchSelectWidth={false} listHeight={480} value={where} onChange={(where?: string) => onSift({ ...sift, where })} data-testid="sessions-machine"
        options={machines.map(([value, title]) => ({ value, label: value, title }))} />
      {/* 可以同时点亮几种：点了不收起，再点一下放开 */}
      {showHarnesses && <Select<string[]> size="small" mode="multiple" showSearch={false} allowClear placeholder="全部来源" aria-label="只看哪几种来源" popupMatchSelectWidth={false} data-testid="sessions-sources"
        value={[...sources]} onSelect={pickSource} onDeselect={pickSource} onClear={() => onSift({ ...sift, sources: [] })} maxTagCount={0} maxTagPlaceholder={<HarnessPicked sources={sources} />} menuItemSelectedIcon={null}
        options={harnesses.map(({ source: h, count, active }) => ({ value: h, title: harnessText(h), label: <span className="wm-ss-source" data-testid={`sessions-source-${h}`}>
          {active ? <CheckSquareFilled /> : <BorderOutlined />}<HarnessLabel source={h} />{count !== undefined && <span className="wm-num">{count}</span>}</span> }))} />}
      <Input size="small" allowClear placeholder="按名字找" aria-label="找会话" value={find} onChange={(e) => onSift({ ...sift, find: e.target.value })} data-testid="sessions-find" />
      {site && <Button size="small" href={site} target="_blank" rel="noopener noreferrer" title="在新标签页打开这台的 DSH 网页">打开这台</Button>}
    </div>
    <div className="wm-ss-scroll">
      {top.map(group)}
      {undone && <div className="wm-ss-part" role="status" data-testid="sessions-undo">{undone}<Button type="link" size="small" onClick={onUndo}>撤回</Button></div>}
      {groups.slice(top.length).map(group)}
      {(reading || !clear) && <Skeleton active title={false} className="wm-ss-pad" data-testid="sessions-reading" />}
      {outside.length > 0 && <details open={filtered} data-testid="sessions-outside">
        <summary className="wm-ss-part"><h2>没入网，目标没做完<span className="wm-sec-n">{outside.length}</span></h2></summary>
        <div className="wm-ss-part">在这里看不了、说不了话，要去那台的 DSH。</div>
        <ul>{outside.map((s) => <li key={s.key} className="wm-ss-out">
          <div className="wm-ss-row"><SessionOrigin row={{ ...s, harness: 'dsh' }} heading={<span className="wm-ss-name"><b title={s.name}>{s.name}</b></span>}>{s.where} · {goalLine(s.goal)}</SessionOrigin></div>
          <Button size="small" {...siteOf(s)} target="_blank" rel="noopener noreferrer">在 DSH 打开</Button>
        </li>)}</ul></details>}
      {!reading && clear && !groups.length && !outside.length && <p className="wm-ss-quiet">{watched && !find.trim() && !where && !sources.length ? '没有正在「帮我盯」的会话。' : filtered ? '没有找到，换个条件再看。' : lists?.length ? '这些机器上没有会话。' : '还没有登记节点。'}</p>}
      {clear && lists?.filter((l) => l.problem).map((l) => <p key={l.node.id} className="wm-ss-quiet" title={places.get(l.node.id)!.place} data-testid="session-node-problem">{places.get(l.node.id)!.where}：{l.problem}{l.sessions ? '上面是上次读到的。' : ''}</p>)}
      {lists?.some((l) => l.truncated) && <p className="wm-ss-quiet">有的机器会话太多，只列了最近的。</p>}
    </div>
  </>;
}

/** onOpened：把关掉的接上了；onTaken：批了一步，清单勤着读几遍；why：放进输入框的那句为什么没说成。me：是谁在看；onActed：对它说了、停了；onStopped：停成了。自己停的，没答完也不放进「等你」；onReset：打开「重置」的小窗，这里重置不了的没有；renewed：刚重置过，记录换了，是第几次；onChoice：窗口里看到它停下来让他选、有人选了、过了时间；onTold：说成了一句，那以前让他选的就算回过了；onAsleep：话没送到，没叫醒它，asleep：那以后它还没动过；onDrafted：一份草稿发了、不用了；onLetGo：没答完的、它在等回话的不用管了；onSaid：说成了一句，它问过的几件哪几件算答过了；words：点的、要放进输入框的一句，was 是它要换掉的那句，放好了说一声（onPlaced）；fold：「当前任务」收没收起，没点过的看窗口高矮；host：它所在的节点，给了市场哪几样委托；onOpenHands：要开通哪一样；onHostAgain：那台没让换，给没给委托再读一遍；onFile：点了它写着的一个文件；hold：窗口好了，把「眼前那一句留在原处」放在这里 */
interface Acts { me: string; aiming: GoalOpened | null; onAim: (to: GoalOpened | null) => void; host?: NodeRow; onOpenHands: (what: Purpose) => void; onReset?: () => void; renewed: number; onFile: (r: Row, file: FileAsked) => void; hold: MutableRefObject<() => void>; onHostAgain: () => void; onOpened: (to: Landing) => void; onTaken: () => void; why?: string; onRead: OnRead; onActed: () => void; onRenamed: (name: string) => void; onWatched: (watch: SessionWatch | null) => void; onLets: (to: Row['lets']) => void; onStopped: () => void; onChoice: (r: Row, choice: Choice | null) => void; onTold: (at: number) => void; onSaid: (r: Row, text: string) => void; asleep: boolean; onAsleep: (on: boolean) => void; drafts: Drafts | null; onDrafted: () => void; words?: string; was?: string; onPlaced: () => void; fold?: boolean; onFold: (fold: boolean) => void }
/** 去那台的 DSH：平常就是一个链接。刚才从这里没叫醒它的（asleep）先问一句，开不开由他定。first：开之前先办的，没办成就不开 */
function ToDsh({ row, asleep, first, children, ...button }: { row: Row; asleep?: boolean; first?: () => Promise<boolean>; children: ReactNode; size?: 'small'; 'data-testid'?: string }) {
  const to = siteOf(row), go = () => window.open(to.href, '_blank', 'noopener,noreferrer');
  return asleep ? <Popconfirm title="现在打开，可能把整台拖停" description="刚才从这里没叫醒它，多半是那台内存不够。在 DSH 打开不看内存，装不下的话，那台上的会话会一起停。" placement="bottomRight" styles={{ root: { maxWidth: 360 } }}
    okText="还是打开" okButtonProps={{ type: 'default', danger: true }} cancelText="先不打开" cancelButtonProps={{ type: 'primary' }} onConfirm={go}><Button {...button}>{children}</Button></Popconfirm>
    : <Button {...button} {...to} target="_blank" rel="noopener noreferrer" onClick={first && ((e) => { e.preventDefault(); void first().then((done) => done && go()); })}>{children}</Button>;
}

/** 智能体在这个会话上请他办的事 */
type AskHim = Extract<Todo, { kind: 'entry' }>;
/** 等他的一件，摆在窗口最上面：问的是什么、几时起的；几样选项；到哪去答 */
const Asked = ({ need: { ask, at, options }, children, ...rest }: { need: Need; children?: ReactNode; 'data-testid'?: string }) => <div className="wm-decision" {...rest}>
  <div className="wm-decision-title">{ask} {ago(at)}</div>
  {options.length > 0 && <Options options={options} />}
  {children && <div className="wm-decision-lines"><span>{children}</span></div>}
</div>;
/** change：记下哪一件不用管了；onPut：最上面点的回答，放进输入框 */
interface Marked { change: (to: (m: Marks) => Marks) => void; onPut: (words: string, was?: string) => void }
function Window({ row, badge, asks, pinned, onPin, onLetGo, onRead, change, onPut, ...acts }: Acts & Marked & { row: Row; badge: Badge; asks: readonly AskHim[]; pinned: boolean; onPin: (on: boolean) => void; onLetGo: () => void }) {
  const { message } = App.useApp();
  const [stop, setStop] = useState<(() => void) | null>(null), [halting, setHalting] = useState(false), [shut, setShut] = useState(false), laid = useRef<readonly string[]>([]), cards = useRef<HTMLDivElement>(null);
  const [watchBusy, setWatchBusy] = useState(false);
  const isWatched = !!row.watch?.enabled, canNudge = watchCanNudge(row);
  const watchInfo = row.watch?.enabled ? watchLine(row.watch, canNudge, Date.now(), canNudge ? (acts.host?.deputy ?? true) : undefined) : null;
  const watchRounds = row.watch?.enabled ? watchRoundLine(row.watch) : null;
  const watchTitle = !canNudge ? WATCH_NO_NUDGE : acts.host?.deputy === false ? `${WATCH_ADD_ROUNDS_DESC}（${WATCH_NO_DEPUTY}）` : WATCH_ADD_ROUNDS_DESC;
  const toggleWatch = async () => {
    if (watchBusy) return;
    setWatchBusy(true);
    const r = await setSessionWatch(row.node, row.id, !isWatched, byHand(true));
    setWatchBusy(false);
    if (r.ok) acts.onWatched(r.data);
    else void message.warning(r.text, 6);
  };
  const lets = useLetsSwitch(row, acts.onLets);
  const [renaming, setRenaming] = useState<'edit' | 'saving' | null>(null), [draftName, setDraftName] = useState(''), [renameErr, setRenameErr] = useState<string | null>(null), [renameConfirm, setRenameConfirm] = useState<string | null>(null);
  const renameBox = useRef<InputRef>(null), renameAbort = useRef<AbortController | null>(null);
  useEffect(() => () => { renameAbort.current?.abort(); }, []);
  const startRename = () => {
    setDraftName(row.name);
    setRenameErr(null);
    setRenameConfirm(null);
    setRenaming('edit');
    queueMicrotask(() => { renameBox.current?.focus({ cursor: 'all' }); });
  };
  const cancelRename = () => {
    renameAbort.current?.abort();
    renameAbort.current = null;
    setRenameConfirm(null);
    setRenameErr(null);
    setRenaming(null);
  };
  const saveRename = async () => {
    if (renaming === 'saving') return;
    const cleaned = cleanRenameInput(draftName);
    if (!cleaned) { setRenameErr('名字不能为空'); return; }
    if ([...cleaned].length > RENAME_NAME_MAX) { setRenameErr(`名字最多 ${RENAME_NAME_MAX} 字`); return; }
    if (cleaned === row.name) { cancelRename(); return; }
    const ac = new AbortController();
    renameAbort.current = ac;
    setRenaming('saving');
    setRenameErr(null);
    setRenameConfirm(null);
    const waits = { stop: ac.signal, confirm: (code: string | null) => setRenameConfirm(code) };
    const r = await renameSession(row.node, row.id, cleaned, byHand(true), ac.signal, waits);
    if (renameAbort.current === ac) renameAbort.current = null;
    if (ac.signal.aborted) return;
    setRenameConfirm(null);
    if (r.ok) {
      setRenaming(null);
      setRenameErr(null);
      acts.onRenamed(r.data.name);
      if (r.data.shows === 'reopen') void message.info('已改名。那边的窗口要重开才看得到新名。', 6);
      else void message.success('已改名。');
    } else {
      setRenaming('edit');
      setRenameErr(r.text);
      void message.warning(r.text, 6);
    }
  };
  // 在这里打不开的，它最后说的就摆在窗口里：摆出来就算看过
  const opens = row.can.includes('read'), says = row.can.includes('say'), choice = choosing(row), needs = needsOf(row), count = countText(row);
  /** 在这里办不了的，写明去哪办：回不了它的，去那边答；它窗口里的框，在这里回得了它也只能去那边点 */
  const go = (does: '答' | '点') => (row.url ? `点右上角「去它自己的界面」，在那边${does}。` : `到 ${row.place} 上，找叫「${row.name}」的 ${harnessText(row.harness)} 窗口，在里面${does}。${does}完，这一条自己消失。`), there = elsewhere(row) ? go('答') : undefined;
  /** 在输入框那里就办得了的：选项摆在它上面，拟好的话放在它里面，没送进去的话排在那里，刚问的那句在对话末尾。只有这一件的，最上面不再摆一遍 */
  const below = ({ kind, past, choose }: Need) => (kind === 'choice' ? says && !choose : kind === 'draft' || kind === 'left' || (kind === 'unsent' && opens && tellsHeld(row)) || (kind === 'asks' && !past)), placed = laid.current;
  /** 摆出来的不挪位置，后来的接在后面。刚停下来、不答就动不了的例外，摆到最前：窗口矮，接在后面就看不见了；鼠标、光标正在这几张卡上的照旧接在后面，手上正要点的不会跳走 */
  const first = cards.current?.matches(':hover, :focus-within') ? [] : needs.flatMap(({ key, stops }) => (stops && !placed.includes(key) ? [key] : [])), strip = inPlace([...first, ...placed], needs.length > 1 || !needs.every(below) ? needs : []);
  laid.current = strip.map(({ key }) => key);
  const owed = (need: Need) => <AskCard key={need.key} need={need} says={says} there={there} onPut={onPut} onLetGo={() => letAskGo(row, need, change, message)} />;
  /** 标题栏上的「不用管了」一起收走的；摆在最上面的几件问话，各有自己的「不用管了」，只有它们的时候标题栏上不再放一个 */
  const loose = needs.filter(({ kind, choose }) => ['left', 'asks', 'dialog', 'choice'].includes(kind) && !choose).length, own = strip.filter(({ kind }) => kind === 'asks').length;
  const card = (need: Need, i: number) => {
    const { key, kind, rest } = need, entry = kind === 'todo' && asks.find((t) => key === `todo ${t.entry.id}`), permit = kind === 'permit' && row.permits?.find((p) => key === `permit ${p.key}`);
    if (kind === 'permit') return permit && <PermitCard key={key} permit={permit} node={row.node} session={row.id} when={ago(need.at)} lead={i === 0} onTaken={acts.onTaken} />;
    if (kind === 'todo') return entry && <Entry key={key} todo={entry} lead={i === 0} inside again={acts.onDrafted} />;
    if (kind === 'asks') return owed(need);
    // 那台认是他本人说的，才能在这里答
    if (need.choose && acts.host?.voice) return <QuestionCard key={key} row={row} need={need} lead={i === 0} inside again={acts.onTaken} />;
    if (need.choose) return <Asked key={key} need={need} data-testid="session-waiting">{there ?? '点右上角「在 DSH 打开」，在那边答。'}</Asked>;
    if (kind === 'choice') return <Asked key={key} need={{ ...need, options: [] }} data-testid="session-choice">{says ? '选项在下面，输入框上面：点一个就写进去。' : choice!.questions.map((q) => q.options.map((o) => nameOf(o).name).join(' / ')).join('；')}</Asked>;
    if (kind === 'unsent') return <Asked key={key} need={need} data-testid="session-waiting">{rest ? `${rest}${opens && row.can.includes('recall') ? '不想说了，在下面撤回。' : ''}` : opens ? '就在下面排着，能撤回。' : `在这里打不开它，撤不了。${heldText(row)}`}</Asked>;
    if (kind === 'dialog') return <Asked key={key} need={{ ...need, ask: need.alone! }} data-testid="session-waiting">{go('点')}</Asked>;
    return <Asked key={key} need={need} data-testid="session-waiting">{kind === 'draft' ? '拟好的话放在下面的输入框里，看过再点「发出」。' : there ?? rest}</Asked>;
  };
  const shown = opens ? undefined : row.said?.at, latest = useRef(row), { words, rest } = aboutOf(row, { full: true });
  latest.current = row;
  useEffect(() => { if (shown) onRead(latest.current, []); }, [shown, onRead]);
  return <>
    <header className="wm-state wm-ss-head" data-tone={badge.tone}>
      <SessionOrigin row={row} words={words} windowTitle
        heading={renaming ? <div className="wm-ss-who">
          <form className="wm-ss-rename" onSubmit={(e) => { e.preventDefault(); void saveRename(); }} data-testid="session-rename-form">
            <Input ref={renameBox} size="small" aria-label="会话新名字" value={draftName} disabled={renaming === 'saving'}
              onChange={(e) => { setDraftName(e.target.value); if (renameErr) setRenameErr(null); }}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); cancelRename(); } }}
              data-testid="session-rename-input" />
            <Button type="primary" size="small" htmlType="submit" loading={renaming === 'saving'} data-testid="session-rename-save">保存</Button>
            <Button size="small" onClick={cancelRename} data-testid="session-rename-cancel">取消</Button>
          </form>
        </div> : <div className="wm-ss-who">
          <span className="wm-ss-title">
            <h2 title={row.name}>{row.name}</h2>
            {row.can.includes('rename') && <Button size="small" className="wm-ss-rename-btn" onClick={startRename} data-testid="session-rename">改名</Button>}
          </span>
          <Sign {...badge} />
        </div>}
      >{rest}</SessionOrigin>
      {count && strip.length > 0 ? <button type="button" className="wm-state wm-ss-n" data-tone={toneOf('waiting')} aria-expanded={!shut} title={shut ? '看是哪几件' : '先收起来'} onClick={() => setShut(!shut)} data-testid="session-n">{count}<DownOutlined rotate={shut ? 0 : 180} /></button> : <Count text={count} />}
      <div className="wm-ss-acts">
        <Button size="small" type={isWatched ? 'primary' : 'default'} loading={watchBusy} aria-pressed={isWatched} title={watchTitle} onClick={() => { void toggleWatch(); }} data-testid="session-watch">{isWatched ? '在帮你盯' : '帮我盯'}</Button>
        {lets.button}
        <Button size="small" onClick={() => onPin(!pinned)} title={pinned ? undefined : '钉在清单最上面'} data-testid="session-pin">{pinned ? '不再钉住' : '钉住'}</Button>
        {row.url ? <Button size="small" href={row.url} target="_blank" rel="noopener noreferrer">去它自己的界面</Button>
          : row.site && <ToDsh size="small" row={row} asleep={acts.asleep}>在 DSH 打开</ToDsh>}
        {acts.onReset && <Button size="small" onClick={acts.onReset} title="清空它的记录，留最近几轮的交接；编号和名字不变" data-testid="session-reset">重置</Button>}
        {/* 它问的、停在弹窗上的，点了就不算等他；草稿、请他办的事，各有自己的「不用」 */}
        {loose > own && <Button size="small" onClick={onLetGo} title="不再放在「等你」里" data-testid="session-let-go">{loose > 1 ? '都不用管了' : '不用管了'}</Button>}
        {stop && inRound(row) && row.can.includes('stop') && <Button size="small" danger loading={halting} onClick={stop} title="停下它正在做的这一轮" data-testid="session-stop">{halting ? '正在停' : <>停下<span className="wm-ss-wide">这一轮</span></>}</Button>}
      </div>
      {renameConfirm && <div className="wm-ss-rename-note wm-ss-quiet" role="status" data-testid="session-rename-confirm">去那台电脑点「允许」（短码 {renameConfirm}）</div>}
      {renameErr && <div className="wm-ss-rename-err" role="alert" data-testid="session-rename-error">{renameErr}</div>}
      {lets.line}
      {watchInfo && <div className="wm-ss-watch-line" data-stale={watchInfo.stale ? 'true' : undefined} data-testid="session-watch-line">
        <span className="wm-ss-watch-status" title={watchInfo.title} data-testid="session-watch-status">{watchInfo.text}</span>
        {watchRounds && <span className="wm-ss-watch-rounds" data-uncertain={watchRounds.uncertain ? 'true' : undefined} title={watchRounds.title} data-testid="session-watch-rounds">{watchRounds.text}</span>}
        {watchInfo.hint && <span className="wm-ss-watch-hint" data-testid="session-watch-hint">{watchInfo.hint}</span>}
        {watchInfo.needsDeputy && <Button size="small" type="link" className="wm-ss-watch-open" onClick={() => acts.onOpenHands('deputy')} data-testid="session-watch-open-deputy">开通代办加轮</Button>}
      </div>}
    </header>
    {strip.length > 0 && <div ref={cards} className="wm-state wm-ss-todo" data-tone={toneOf('waiting')} hidden={shut} data-testid="session-todo">{strip.map(card)}
      {!!row.older?.length && <details data-testid="session-older"><summary>更早问过、还没答的 {row.older.length} 件</summary>{row.older.map((a) => owed(needOfAsk(a, { past: true })))}</details>}</div>}
    {/* 答得不对，直接在下面再说一句 */}
    {row.handled && <div className="wm-state wm-ss-todo" data-tone={toneOf('unread')} data-testid="session-answered">{[...row.handled].reverse().map((h) => <div key={h.askedAt} className="wm-decision">
      <div className="wm-decision-title">{answeredBy(h)} {ago(h.at)}</div>
      <div className="wm-decision-lines"><span>问的是：{plain(h.ask)}</span></div>
      <div className="wm-decision-actions"><Button onClick={() => letAskGo(row, { ask: h.ask, at: h.askedAt }, change, message, '知道了，收起来了')} data-testid="answered-seen">知道了</Button></div>
    </div>)}</div>}
    {opens ? <Conversation row={row} onRead={onRead} {...acts} onStop={setStop} onHalting={setHalting} />
      : <div className="wm-ss-pad" data-testid="session-said">
        {lastWords(row)}
        <p className="wm-ss-quiet">{row.ambiguous ? '多台机器上报了同一编号，无法确定正文来自哪台。请在原来的窗口里查看。'
          : <>这是 {harnessText(row.harness)} 的会话，{row.said ? '在这里还打不开，先看到这些。' : '在这里只看得到它的状态。要跟它说话，去它自己的窗口里说。'}</>}</p>
      </div>}
  </>;
}

function Conversation({ row, me, aiming, onAim, host, renewed, onOpenHands, onHostAgain, onOpened, onTaken, why, was, onRead, onActed, onStopped, onChoice, onTold, onSaid, asleep, onAsleep, onStop, onHalting, onFile, hold, drafts, onDrafted, words, onPlaced, fold, onFold }: Acts & { row: Row; onStop: (stop: (() => () => void) | null) => void; onHalting: (on: boolean) => void }) {
  const { message } = App.useApp();
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close]);
  const box = useRef<HTMLDivElement>(null);
  const readAt = useRef(0), saidAt = useRef(0);
  const working = row.state === 'working', slow = far(row), held = needsOf(row).some((need) => need.choose && need.stops);
  /** 最新一页读成的那一次，清单上它的记录是几时的；还没读成过是 null */
  const upTo = useRef<number | undefined | null>(null);
  /** 最近读到的几件，后来的接在后面；heavy：线路慢，那台又不会只给新的（0.8.31 和更早），读一次就是一整页 */
  const recent = useRef<readonly SessionEvent[]>([]), heavy = useRef(false);
  /** 清单跟着再读，是几时的事 */
  const listedAt = useRef(0);
  /** Claude Code / Antigravity 窗口支持排着以后，默认仍是「现在插话」，「排在后面」由他自己选（FIRST-174） */
  const windowHold = typedInto(row);
  const asking = !!row.choice;
  const [how, setHow] = useState<'queue' | 'steer'>(() => (asking || windowHold ? 'steer' : 'queue'));
  /** 它停下来等他选、或者没等到自己往下做了：排在后面的，要等它做完这一轮才读得到，所以先换成现在插话 */
  useEffect(() => setHow(asking || windowHold ? 'steer' : 'queue'), [asking, windowHold]);
  const canRecall = row.can.includes('recall'), cannotRecall = noRecallText(row.cannot?.recall), canImage = row.can.includes('image');
  /** 说成了一句、停了一轮、窗口又读了一遍：清单里它的状态也马上再读，标题上写的和窗口里看到的是同一刻的 */
  const acted = useRef(onActed), taken = useRef(onTaken), stopped = useRef(onStopped), drafted = useRef(onDrafted), told = useRef(onTold), spoke = useRef(onSaid), slept = useRef(onAsleep), aim = useRef(onAim), choose = useRef<(words: string, was: string) => void>(undefined), latest = useRef(row), openHands = useRef(() => {}), files = row.can.includes('files');
  acted.current = onActed;
  taken.current = onTaken;
  stopped.current = onStopped;
  drafted.current = onDrafted;
  told.current = onTold;
  spoke.current = onSaid;
  slept.current = onAsleep;
  aim.current = onAim;
  latest.current = row;
  openHands.current = () => onOpenHands('hands');
  const standing = useRef(standingOf(row, asleep));
  standing.current = standingOf(row, asleep);
  const [desk] = useState(() => createDesk({
    ...keptIn(row.id), decide: decideDraft, acted: () => drafted.current(), dropped: ({ by }, undo) => doneWithUndo(message, `${by}拟的那句不用了`, undo),
  }));
  useEffect(() => { if (drafts?.asked) desk.set(drafts.list.filter((d) => d.session === row.id && d.text), drafts.asked); }, [desk, drafts, row.id]);
  const [task, setTask] = useState<TaskSaid>(), low = useLow();
  /** 在这里立的、改的目标，写了一半的，都记在这个浏览器里 */
  const [book] = useState(() => goalBook(me, row.key));
  const channel = () => sessionChannel(row.node, row.id, fromWeb(row), () => boxed(latest.current));
  /** 办成了：清单也马上再读。等窗口先记下几时办成的，再去问，问回来的才算是以后的 */
  const done = (r: SessionResult<string>) => { if (r.ok) { slept.current(false); saidAt.current = Date.now(); setTimeout(() => (r.decision && slow ? taken : acted).current(), 0); } return r; };
  const { conversation, problem } = useConversation(box, row.key, async (dsh, container) => {
    const source = conversationDataSource(channel());
    const mounted = await dsh.mountConversation(container, {
      id: row.id, name: row.name, slow, shelf: unseenIn(me, row.key), standing: standing.current, desk, goals: book, onAim: () => aim.current({}), onTask: setTask, onChoice: (choice) => onChoice(latest.current, choice), onChoose: (words, was) => choose.current?.(words, was), files, onFile: (file) => onFile(latest.current, file), canRecall: latest.current.can.includes('recall'), cannotRecall: noRecallText(latest.current.cannot?.recall), onRecalled: () => (slow ? taken : acted).current(), images: latest.current.can.includes('image'),
      // 没成的，多半是刚收回了、那边换不了了：马上再读一遍，那一处照现状摆
      models: {
        far: !row.site,
        read: async (signal) => { const r = await readModels(row.node, row.id, signal); if (!r.ok) onHostAgain(); return r; },
        change: async (to, signal, waits) => { const r = await changeModel(row.node, row.id, to, byHand(true), signal, waits); if (!r.ok) onHostAgain(); return r; },
      },
      datasource: {
        ...source, whole: true,
        readPage: async (ask, signal) => {
          const listed = latest.current, page = await source.readPage(ask, signal);
          if (ask.before !== undefined || ask.said || page.problem || signal.aborted) return page;
          const newer = newerIn(page, ask.after);
          if (ask.after !== undefined) heavy.current = slow && !newer;
          recent.current = newer ? [...recent.current, ...newer].slice(-100) : page.events;
          upTo.current = listed.at;
          onRead(listed, recent.current, page.now);
          return page;
        },
        send: async (text, mode, signal, hand, waits, requestId, images) => {
          const { choice } = latest.current;
          const r = done(images?.length
            ? await source.send(text, mode, signal, hand, waits, requestId, images)
            : await desk.send(text, (draft) => source.send(text, mode, signal, draft ? { ...hand, draft } : hand, waits, requestId)));
          // 目标的命令那台当场就办，不是回它的话：它问着的那几件都还在
          const spoken = r.ok && !r.decision;
          // 没有时限的，它停在那道题上，说的话读不到：还放在「等你」里
          if (spoken && (choice?.until || choice?.over)) told.current(choice.at);
          if (spoken) spoke.current(latest.current, text);
          if (!r.ok && r.asleep) slept.current(true);
          return r;
        },
        // 别的电脑上的，要看到它真停了才有答复，常要几秒。没停成的，为什么、去哪办，留久一点让他看完
        stop: async (signal) => {
          onHalting(true);
          const r = done(await source.stop(signal));
          if (r.ok) stopped.current();
          if (!signal.aborted) void (r.ok ? message.info(r.data) : message.warning(r.text, 8));
          return r;
        },
      },
      confirmStop: () => new Promise((yes) => { show({ confirm: async () => yes(true), cancel: () => yes(false) }); }),
      plan: (text) => pauseFirst(text, !far(latest.current) || latest.current.can.includes('goal') ? latest.current.goal : null),
    });
    readAt.current = Date.now(); acted.current();
    return mounted;
  });
  useEffect(() => { conversation?.setStanding(standing.current); }, [conversation, row.state, row.at, row.asked, row.waiting?.length, JSON.stringify(row.goal), row.can.includes('goal'), asleep]);
  useEffect(() => { conversation?.setFiles(files); }, [conversation, files]);
  useEffect(() => { conversation?.setRecall(canRecall, cannotRecall); }, [conversation, canRecall, cannotRecall]);
  useEffect(() => { conversation?.setImages(canImage); }, [conversation, canImage]);
  useEffect(() => { hold.current = () => conversation?.hold(); }, [conversation, hold]);
  useEffect(() => { if (conversation && renewed) void conversation.refresh(true).then(() => { readAt.current = Date.now(); }); }, [renewed]);
  /** 它在忙的时候，这一句几时读得到。只有一种的不用他挑；那台没说的旧版，一律当插话送 */
  const when = readsWhen(row), mode = when === 'both' ? how : when === 'turn' ? 'queue' : 'steer';
  useEffect(() => { conversation?.setSendMode(mode); }, [conversation, mode]);
  const onState = useCallback((on: () => void) => conversation?.state.subscribe(on) ?? (() => {}), [conversation]);
  /** 它空下来了，还有他说的话没进去：马上去送。送过一句的和他刚说完一样，窗口马上再读，接着勤读一会儿 */
  const unsent = useSyncExternalStore(onState, () => { const s = conversation?.state.getSnapshot(); return !!s?.sends && s.queuedItems.some((x) => x.mine && !x.lost && !x.kept && !barredBy(x)); });
  useEffect(() => { if (unsent) hurry(row.node, row.id); }, [unsent, row.node, row.id]);
  useEffect(() => onSent((node, id) => { if (node === row.node && id === row.id) { saidAt.current = Date.now(); readAt.current = 0; } }), [row.node, row.id]);
  /** 那台把他从这里说的话当他本人说的（true），还是当代办的（false）；还没读到是 null。别的电脑上的窗口只认他本人说的 */
  const voice = useSyncExternalStore(onState, () => conversation?.state.getSnapshot().voice ?? null), says = row.can.includes('say') && !(slow && voice === false);
  /** 只能看的，题目写在窗口最上面 */
  const choice = (says && row.choice) || null, choiceKey = JSON.stringify(choice);
  useEffect(() => { conversation?.setChoice(choice); }, [conversation, choiceKey]);
  /** 「发出」旁边写着它用哪个模型的那一处：能换的由官方的菜单画，换不了的写着为什么 */
  const way = modelWay(row, host?.hands);
  useEffect(() => {
    conversation?.setModel(way === 'pick' ? { pick: true } : way === 'open' ? { open: () => openHands.current() } : way);
  }, [conversation, JSON.stringify(way)]);
  useEffect(() => {
    onStop(conversation && (() => () => { void conversation.stop().finally(() => onHalting(false)); }));
    return () => onStop(null);
  }, [conversation, onStop, onHalting]);
  useRepeat(async () => {
    if (!conversation) return;
    // 刷新以后，还没看到的那几句也算刚说的
    const snap = conversation.state.getSnapshot();
    const unseen = [...snap.pendingSubmissions, ...snap.queuedItems], sinceSaid = Date.now() - Math.max(saidAt.current, ...unseen.map((m) => m.time));
    if (Date.now() - readAt.current < nextRead(working, sinceSaid, heavy.current)) return;
    // 停着的，清单上它的记录没动过，就不去占那条线。刚对它说过话的、有话还没看到它收下的照读：那台一分钟才报一次
    if (slow && !working && !unseen.length && sinceSaid >= JUST_SAID && upTo.current === row.at) return;
    const was = recent.current.at(-1)?.seq;
    await conversation.refresh(true);
    readAt.current = Date.now();
    // 清单一读就是一整台的：窗口读得再勤，没有新的也隔几秒才跟一次
    if (recent.current.at(-1)?.seq !== was || Date.now() - listedAt.current >= 5_000) { listedAt.current = Date.now(); acted.current(); }
  }, 2_000, conversation !== null);
  /** 写目标的那一块，摆在输入框的位置上。目标的事只认他本人的话 */
  const aims = !!conversation && says && voice === true && !!aiming, now = useSyncExternalStore(onState, () => conversation?.state.getSnapshot().goal ?? null), wrote = useSyncExternalStore(onState, () => conversation?.state.getSnapshot().aim ?? null);
  useEffect(() => { conversation?.setAiming(aims); }, [conversation, aims]);
  /** 对它说一条目标的命令。点了就去看别的会话，也照样办完 */
  const order = async (command: string, hand: object, waits: Waits) => {
    const r = done(await channel().act({ action: 'queue', text: command, ...hand }, new AbortController().signal, waits));
    if (r.ok) return r;
    if (r.asleep) slept.current(true);
    acted.current();
    // 那台不认他本人的话了：在这里写不成了。先收起，窗口再读一遍，照现状写去哪说；写的字还记着
    if (r.unheard) { aim.current(null); await conversation?.refresh(true); }
    return r;
  };
  /** 给不给「一直做下去」。刚办过一条目标的命令、清单还没跟上的先不给 */
  const endless = useSyncExternalStore(onState, () => { const s = conversation?.state.getSnapshot(); return !!s && !s.goalReceipt && canGoal(row, !!s.goal, asleep); }), more = moreRounds(row, asleep);
  const [copied, setCopied] = useState<boolean>();
  /** 旁边开着文件、窗口又矮的，只摆头两句现成话（index.css 的 .wm-ss-say），点了「更多」才都摆出来 */
  const [every, setEvery] = useState(false);
  /** 窗口里有内容了；第一次没读成的，还空着 */
  const opened = useSyncExternalStore(onState, () => conversation?.state.getSnapshot().openState === 'open');
  /** 还没说过话的，给头一句的现成话 */
  const blank = useSyncExternalStore(onState, () => !!conversation?.state.getSnapshot().empty);
  /** 点一下就填进输入框的现成话：还没动过的换成新点的这句 */
  const ready = [DONE, ...PHRASES, ...OPENERS, MORE_ROUNDS, ...taskWords(task), ...taskWords(row.asks?.task)];
  const put = (words: string) => conversation?.edit((draft) => addPhrase(draft, words, ready));
  /** 停不了它的，去哪停：和「停下这一轮」一样，手上有一轮可停才写。窗口里弹着框的，说的话几时送进去也写在这里 */
  const there = !says || row.can.includes('stop') ? undefined : boxed(row) ? AT_BOX : inRound(row) ? noStopText(row.cannot?.stop) : undefined;
  const choosing = choose.current = (words: string, was: string) => conversation?.edit((draft) => swapPhrase(draft, was, words, ready));
  useEffect(() => { if (conversation && words) { choosing(words, was ?? ''); if (why) conversation.setUnsent(why); onPlaced(); } }, [conversation, words]);
  return <>
    {task && <TaskLines task={task} folded={fold ?? low} onFold={onFold} onPut={says ? put : undefined} />}
    {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
    {/* 线路慢的、那台没应答的，先看得到它最后说的；没读成的原因写在下面，过一会儿自己再读 */}
    {!opened && !problem && row.said && (slow || conversation) && <div className="wm-ss-pad wm-ss-first" data-testid="session-first">{lastWords(row)}</div>}
    {!conversation && !problem && <div role="status" className="wm-ss-pad" data-testid="conversation-loading">{slow ? <span className="wm-ss-quiet">正在从那台机器取它最近做了什么，线路慢的话要几秒。</span> : <Skeleton active />}</div>}
    <div ref={box} className={!says ? 'wm-dsh-conversation wm-ss-chat mute' : aims ? 'wm-dsh-conversation wm-ss-chat aiming' : 'wm-dsh-conversation wm-ss-chat'} data-testid="session-conversation" />
    {/* 还在取的时候就写上，不等他找输入框 */}
    {isClosed(row) ? <TakeUp row={row} me={me} onOpened={onOpened} /> : !says && <p className="wm-ss-pad wm-ss-quiet" data-testid="session-mute">{muteText(row, voice !== false)}</p>}
    {says && (row.as_peer || there) && <p className="wm-ss-peer wm-ss-quiet">{row.as_peer && <span data-testid="session-as-peer">{AS_PEER}</span>}{there && <span data-testid="session-no-stop">{there}</span>}</p>}
    {/* 停在一道题上的，说什么它都还读不到：先答上面那道 */}
    {aims && <GoalEditor row={row} now={now} aim={wrote} task={task} blank={blank} from={aiming} book={book} say={order} onTold={conversation.aimIs} onAimed={(text, words, was) => { void conversation.aimed(text, words, was); }} onOpen={onAim} />}
    {conversation && says && !held && !aims && <div className={every ? 'wm-ss-say every' : 'wm-ss-say'} data-testid="session-phrases">
      {(blank ? OPENERS : phrasesFor(row)).map((p) => <Button key={p} onClick={() => put(p)}>{p}</Button>)}
      {voice && endless && <Button onClick={() => onAim({})} data-testid="session-endless">一直做下去</Button>}
      {voice && more && <Button onClick={() => put(MORE_ROUNDS)} data-testid="session-more-rounds">再加 20 轮，接着做</Button>}
      {/* 那台把从这里说的当代办的：复制好，到它自己的 DSH 里说。复制成了再开，不然新开的那一页抢走焦点，剪贴板写不进 */}
      {voice === false && row.site && !blank && (endless || more) && <ToDsh row={row} first={async () => { const ok = await conversation.copy(endless ? goalSteps(null, goalChoices(row, { task })[0].text, false)[0] : MORE_ROUNDS); setCopied(ok); return ok; }} data-testid="session-endless-there">
        {copied === undefined ? `${endless ? '一直做下去' : '再加 20 轮，接着做'}（复制好，去 DSH 说）` : copied ? '已复制，在那边贴上、发出' : '没复制成，再点一次'}</ToDsh>}
      <Button className="wm-ss-say-more" onClick={() => setEvery(!every)} data-testid="session-phrases-more">{every ? '收起' : '更多'}</Button>
      {picks(row) && (when === 'both' ? <>
        <Segmented value={how} onChange={setHow} options={[{ value: 'queue', label: '排在后面' }, { value: 'steer', label: '现在插话' }]} data-testid="session-how" />
        {windowHold && how === 'queue' && <span className="wm-ss-when wm-ss-quiet" data-testid="session-queue-hint">等它这一轮做完再给它。你在它窗口里直接打的字会先被读到。</span>}
      </>
        : when && <span className="wm-ss-when wm-ss-quiet" data-testid="session-when">{when === 'step' ? '它做完手上这一步就读到' : '这一轮完了它才读到'}</span>)}
    </div>}
  </>;
}
