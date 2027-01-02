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
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { Alert, Button, Input, Select, Skeleton } from 'antd';
import { BorderOutlined, CheckSquareFilled } from '@ant-design/icons';
import WmPage from '../components/WmPage';
import FilePane from '../components/FilePane';
import OpenSession from '../components/OpenSession';
import SessionPane from '../components/SessionPane';
import SessionLine from '../components/SessionLine';
import SessionOrigin, { HarnessLabel, HarnessPicked } from '../components/SessionOrigin';
import MachinePanel, { MachinePanelButton } from './sessions/MachinePanel';
import SchedulePanel, { ScheduleButton } from './sessions/SchedulePanel';
import SessionReportDrawer from './sessions/SessionReportDrawer';
import { agoText } from '../components/RelTime';
import { LostPicks } from '../components/QuestionCard';
import { buildMachineCards, createMachineHistoryGate, MACHINE_HISTORY_MIN_INTERVAL_MS, type MachineHistoryPoint, type MachineStat } from '../machine-panel-view';
import { getMachinesHistory } from '../node-session';
import { pageShown } from '../page-stalls';
import { lineOf, taskOn } from '../session-line';
import { choosing, elsewhere, filterRows, firstUp, goalLine, harnessCounts, harnessText, includesDsh, offerText, outsideRows, parts, placesOf, siteOf, pickedSession, reportedChat, tally, taskText, toggleHarness, type Look, type Marks, type NodeList, type Part, type Row, type SessionSift } from '../sessions-view';
import { seekingText } from '../todo-view';
import { useTimers } from '../use-schedules';
import { useSessionDesk } from '../use-session-desk';

export default function Sessions() {
  const [params, setParams] = useSearchParams();
  const node = params.get('node') ?? '', id = params.get('s') ?? '', machine = params.get('machine') ?? '', opening = params.has('new');
  /** 地址里写着的这一个；开新会话的那一块开着时，留着它，点「返回」还回到它 */
  const here = id ? { node, s: id, ...(machine ? { machine } : {}) } : undefined;
  const pickOf = (all: Row[]) => (opening ? undefined : pickedSession(all, node, id, machine));
  /** 刚才记成看过了、不用管了的，还能撤回 */
  const [undo, setUndo] = useState<{ text: string; seen: Marks['seen'] } | null>(null);
  const desk = useSessionDesk({
    id: opening ? '' : id, pickOf, go: (_to, at) => { setUndo(null); setParams(at, { replace: true }); }, undoable: (text, seen) => setUndo({ text, seen }),
    onFile: () => { setMachinesOpen(false); setTimersOpen(false); },
  }), { lists, problem, rows, row, look, me, marks, change, reading, looking, asking, clear, whole, seeking: left, again, nodesAgain, hold, file, setFile, pick, land, chase, fresh, allSeen, paneOf, openHands } = desk;
  useEffect(() => { if (clear) pageShown('sessions'); }, [clear]);
  useEffect(() => { if (!reading) pageShown('sessions', 'lists'); }, [reading]);
  useEffect(() => { if (whole) pageShown('sessions', 'settled'); }, [whole]);
  const list = useRef<HTMLElement>(null), [sift, setSift] = useState(ALL);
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
  useEffect(() => {
    const first = id || reading || opening ? undefined : firstUp(rows, marks);
    // 停下来让你选的只等几分钟，先看清楚有没有；再是节点说在问你的、有草稿等你发的，在这里回得了就马上开；别的等每个都看清楚了再挑
    if (first && !asking && (((first.waiting?.length || first.held?.some((d) => !d.todo) || choosing(first)) && !elsewhere(first)) || !looking)) pick(first);
  }, [id, opening, reading, looking, asking, rows, marks, pick]);

  const unsee = () => { if (undo) change((m) => ({ ...m, seen: undo.seen })); setUndo(null); };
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
          : row ? <SessionPane key={row.key} {...paneOf(row)} />
          : reading || looking || !clear ? <Skeleton active className="wm-ss-pad" />
            : <p className="wm-ss-pad wm-ss-quiet">{id && id === fresh ? '开好了，那台还没把它报上来。过一会儿它会出现在左边，这里也会自己打开。'
              : id ? '清单里没有这个会话了，可能已经归档。'
              : rows.some(reportedChat) ? '从左侧选择会话，查看状态和对话详情。'
                : '没有会话在等你，说完的你也都看过了。点左边一个，看它最近做了什么。'}</p>}
      </section>
      {!opening && row && file?.row === row.key && <FilePane node={row.node} session={row.id} folder={row.folder} file={file} onOpen={(use) => openHands(row, use)} hold={() => hold.current()} onClose={() => { hold.current(); setFile(null); }} />}
      {machinesOpen && <MachinePanel cards={machineCards} pickedSessionKey={row?.key} loading={machinesLoading} onPickSession={(r) => pick(r)} onRefresh={() => { nodesAgain(); requestMachinesHistory(true); }} onClose={() => { hold.current(); setMachinesOpen(false); }} />}
      {timersOpen && <SchedulePanel timers={timers} marks={marks} change={change} picked={row && `${row.node} ${row.id}`} opens={(node, session) => { const r = rows.find((x) => x.node === node && x.id === session); return r && (() => pick(r)); }} onClose={toggleTimers} />}
    </div>}
    {desk.dialogs}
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
