/**
 * 一个会话的整块窗口：标题栏上的按钮、等他定的几件、读的那一半（SessionWindow.tsx）、发话框和它旁边的。
 * 「会话」页和聊天室右边那一栏用的是同一块：这里加了什么，两处都有，不另写一份。窗口外面要记的（看没看过、开着的文件、重置的小窗）在 web/src/use-session-desk.tsx，也是两处一份。
 * 聊天室给的几样：narrow（放不下一排按钮的，不常用的收进「更多」；发话、停下、答题一直露着）、on（看过的几位都留着，露着的那一个才去读）、name（房里的短名，全名在悬停）、seek（翻到哪一轮）。
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react';
import { App, Button, Input, Popconfirm, Popover, Segmented, type InputRef } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import AskCard from './AskCard';
import GoalEditor, { type GoalOpened } from './GoalEditor';
import { useLetsSwitch } from './LetsSwitch';
import type { Purpose } from './OpenHands';
import { TakeUp, type Landing } from './OpenSession';
import PermitCard from './PermitCard';
import QuestionCard from './QuestionCard';
import SessionOrigin from './SessionOrigin';
import { ago, SaidOnly, SessionBody, useSeek, useSessionWindow, type OnRead, type SessionWindow } from './SessionWindow';
import Sign, { Count } from './Sign';
import { Entry, Options } from './TodoList';
import { useDialog } from '../cordis-shell/ShellContext';
import type { Waits } from '../cordis-shell/conversation-datasource';
import type { FileAsked } from '../cordis-shell/conversation-host';
import type { ConversationStopParams } from '../cordis-shell/dialogs/dsh-conversation-stop.dialog';
import { createDesk, keptIn } from '../cordis-shell/seat-conversation/drafts';
import type { Spot } from '../cordis-shell/seat-conversation/sessions';
import { nameOf, type Choice } from '../choice-view';
import { DONE } from '../../../server/src/closing-words';
import { hurry } from '../courier';
import { goalBook } from '../goal-book';
import { tryBook } from '../last-try';
import { decideDraft, setSessionWatch } from '../node-session';
import { AS_PEER, byHand, type SessionProblem, type SessionResult } from '../seat-session';
import { canGoal, goalChoices, goalSteps } from '../session-goal';
import { aboutOf } from '../session-line';
import { changeModel, readModels } from '../session-model';
import { OPENERS } from '../session-open';
import { cleanRenameInput, RENAME_NAME_MAX, renameSession } from '../session-rename';
import { addPhrase, answeredBy, AT_BOX, barredBy, boxed, choosing, countText, elsewhere, far, harnessText, heldText, inPlace, inRound, isClosed, modelWay, MORE_ROUNDS, moreRounds, muteText, needOfAsk, needsOf, noRecallText, noStopText, pauseFirst, PHRASES, phrasesFor, picks, plain, readsWhen, siteOf, swapPhrase, taskWords, tellsHeld, toneOf, typedInto,
  WATCH_ADD_ROUNDS_DESC, WATCH_NO_DEPUTY, WATCH_NO_NUDGE, watchCanNudge, watchLine, watchRoundLine, type Badge, type Marks, type Need, type NodeRow, type Row, type SessionWatch, skipsAsks } from '../sessions-view';
import { letAskGo } from '../todo-send';
import type { Todo } from '../todo-view';
import { doneWithUndo } from '../undo-message';
import type { Drafts } from '../use-sessions';

/** 窗口矮（笔记本屏幕放大到 125%）的，「当前任务」先收着，把地方留给对话 */
const useLow = () => useSyncExternalStore((on) => { window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, () => window.innerHeight < 700);

/** onOpened：把关掉的接上了；onTaken：批了一步，清单勤着读几遍；why：放进输入框的那句为什么没说成。me：是谁在看；onActed：对它说了、停了；onStopped：停成了。自己停的，没答完也不放进「等你」；onReset：打开「重置」的小窗，这里重置不了的没有；renewed：刚重置过，记录换了，是第几次；onChoice：窗口里看到它停下来让他选、有人选了、过了时间；onTold：说成了一句，那以前让他选的就算回过了；onAsleep：话没送到，没叫醒它，asleep：那以后它还没动过；onDrafted：一份草稿发了、不用了；onLetGo：没答完的、它在等回话的不用管了；onSaid：说成了一句，它问过的几件哪几件算答过了；words：点的、要放进输入框的一句，was 是它要换掉的那句，放好了说一声（onPlaced）；fold：「当前任务」收没收起，没点过的看窗口高矮；host：它所在的节点，给了市场哪几样委托；onOpenHands：要开通哪一样；onHostAgain：那台没让换，给没给委托再读一遍；onFile：点了它写着的一个文件；hold：窗口好了，把「眼前那一句留在原处」放在这里 */
interface Acts extends Room { me: string; aiming: GoalOpened | null; onAim: (to: GoalOpened | null) => void; host?: NodeRow; onOpenHands: (what: Purpose) => void; onReset?: () => void; renewed: number; onFile: (r: Row, file: FileAsked) => void; hold: MutableRefObject<() => void>; onHostAgain: () => void; onOpened: (to: Landing) => void; onTaken: () => void; why?: SessionProblem; onRead: OnRead; onActed: () => void; onRenamed: (name: string) => void; onWatched: (watch: SessionWatch | null) => void; onLets: (to: Row['lets']) => void; onStopped: () => void; onChoice: (r: Row, choice: Choice | null) => void; onTold: (at: number) => void; onSaid: (r: Row, text: string) => void; asleep: boolean; onAsleep: (on: boolean) => void; drafts: Drafts | null; onDrafted: () => void; words?: string; was?: string; onPlaced: () => void; fold?: boolean; onFold: (fold: boolean) => void }
/** 聊天室右边那一栏给的。on：这会儿露着没有；told：他几时从窗口外面对它说过一句；narrow：不常用的收进「更多」；name：短名；lead、tail、door：标题栏最前、最后、第二行末尾各放什么；hint：发话框下面那一行小字，写明在这里说的话去哪；seek：翻到哪一轮，换一个就再去一回 */
interface Room { on?: boolean; told?: number; narrow?: boolean; name?: string; lead?: ReactNode; tail?: ReactNode; door?: ReactNode; hint?: string; seek?: { readonly spot: Spot } }
/** 去那台的 DSH：平常就是一个链接。刚才从这里没叫醒它的（asleep）先问一句，开不开由他定。first：开之前先办的，没办成就不开 */
export function ToDsh({ row, asleep, first, children, ...button }: { row: Row; asleep?: boolean; first?: () => Promise<boolean>; children: ReactNode; size?: 'small'; 'data-testid'?: string }) {
  const to = siteOf(row), go = () => window.open(to.href, '_blank', 'noopener,noreferrer');
  return asleep ? <Popconfirm title="现在打开，可能把整台拖停" description="刚才从这里没叫醒它，多半是那台内存不够。在 DSH 打开不看内存，装不下的话，那台上的会话会一起停。" placement="bottomRight" styles={{ root: { maxWidth: 360 } }}
    okText="还是打开" okButtonProps={{ type: 'default', danger: true }} cancelText="先不打开" cancelButtonProps={{ type: 'primary' }} onConfirm={go}><Button {...button}>{children}</Button></Popconfirm>
    : <Button {...button} {...to} target="_blank" rel="noopener noreferrer" onClick={first && ((e) => { e.preventDefault(); void first().then((done) => done && go()); })}>{children}</Button>;
}

/** 智能体在这个会话上请他办的事 */
export type AskHim = Extract<Todo, { kind: 'entry' }>;
/** 等他的一件，摆在窗口最上面：问的是什么、几时起的；几样选项；到哪去答 */
const Asked = ({ need: { ask, at, options }, children, ...rest }: { need: Need; children?: ReactNode; 'data-testid'?: string }) => <div className="wm-decision" {...rest}>
  <div className="wm-decision-title">{ask} {ago(at)}</div>
  {options.length > 0 && <Options options={options} />}
  {children && <div className="wm-decision-lines"><span>{children}</span></div>}
</div>;
/** change：记下哪一件不用管了；onPut：最上面点的回答，放进输入框 */
interface Marked { change: (to: (m: Marks) => Marks) => void; onPut: (words: string, was?: string) => void }
export interface PaneOf extends Acts, Marked { row: Row; badge: Badge; asks: readonly AskHim[]; pinned: boolean; onPin: (on: boolean) => void; onLetGo: () => void }
export default function SessionPane({ row, badge, asks, pinned, onPin, onLetGo, onRead, change, onPut, narrow, name = row.name, lead, tail, door, ...acts }: PaneOf) {
  const { on = true } = acts, [more, setMore] = useState(false);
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
  useEffect(() => { if (on && shown) onRead(latest.current, []); }, [on, shown, onRead]);
  const rename = row.can.includes('rename') && <Button size="small" className="wm-ss-rename-btn" onClick={startRename} data-testid="session-rename">改名</Button>;
  const halt = stop && inRound(row) && row.can.includes('stop') && <Button size="small" danger loading={halting} onClick={stop} title="停下它正在做的这一轮" data-testid="session-stop">{halting ? '正在停' : <>停下<span className="wm-ss-wide">这一轮</span></>}</Button>;
  const tools = <>
        <Button size="small" type={isWatched ? 'primary' : 'default'} loading={watchBusy} aria-pressed={isWatched} title={watchTitle} onClick={() => { void toggleWatch(); }} data-testid="session-watch">{isWatched ? '在帮你盯' : '帮我盯'}</Button>
        {lets.button}
        <Button size="small" onClick={() => onPin(!pinned)} title={pinned ? undefined : '钉在清单最上面'} data-testid="session-pin">{pinned ? '不再钉住' : '钉住'}</Button>
        {row.url ? <Button size="small" href={row.url} target="_blank" rel="noopener noreferrer">去它自己的界面</Button>
          : row.site && <ToDsh size="small" row={row} asleep={acts.asleep}>在 DSH 打开</ToDsh>}
        {acts.onReset && <Button size="small" onClick={acts.onReset} title="清空它的记录，留最近几轮的交接；编号和名字不变" data-testid="session-reset">重置</Button>}
        {/* 它问的、停在弹窗上的，点了就不算等他；草稿、请他办的事，各有自己的「不用」 */}
        {loose > own && <Button size="small" onClick={onLetGo} title="不再放在「等你」里" data-testid="session-let-go">{loose > 1 ? '都不用管了' : '不用管了'}</Button>}
  </>;
  /** 收着的那几样：还是原来那几个按钮，点了一个就收起来。要先问一句的（刚才没叫醒它），问的那一句开在它旁边，先不收 */
  const folded = <div className="wm-ss-more" onClick={(e) => { if (!(acts.asleep && (e.target as Element).closest('.ant-btn')?.textContent === '在 DSH 打开')) setMore(false); }}>{rename}{tools}</div>;
  return <>
    <header className={narrow ? 'wm-state wm-ss-head wm-ss-slim' : 'wm-state wm-ss-head'} data-tone={badge.tone}>
      {lead}
      <SessionOrigin skips={skipsAsks(row)} row={row} words={words} windowTitle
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
            <h2 title={row.name}>{name}</h2>
            {!narrow && rename}
          </span>
          <Sign {...badge} />
        </div>}
      >{rest}</SessionOrigin>
      {count && strip.length > 0 ? <button type="button" className="wm-state wm-ss-n" data-tone={toneOf('waiting')} aria-expanded={!shut} title={shut ? '看是哪几件' : '先收起来'} onClick={() => setShut(!shut)} data-testid="session-n">{count}<DownOutlined rotate={shut ? 0 : 180} /></button> : <Count text={count} />}
      {narrow ? <div className="wm-ss-tools">
        {halt}
        <Popover open={more} onOpenChange={setMore} trigger="click" placement="bottomRight" content={folded}><Button size="small" aria-expanded={more} data-testid="session-more">更多</Button></Popover>
        {tail}
      </div> : <div className="wm-ss-acts">{tools}{halt}</div>}
      {door}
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
      : <div className="wm-ss-pad" data-testid="session-said"><SaidOnly row={row} /></div>}
  </>;
}

function Conversation({ row, me, aiming, onAim, host, renewed, onOpenHands, onHostAgain, onOpened, onTaken, why, was, onRead, onActed, onStopped, onChoice, onTold, onSaid, asleep, onAsleep, onStop, onHalting, onFile, hold, drafts, onDrafted, words, onPlaced, fold, onFold, on = true, told: toldAt, hint, seek }: Acts & { row: Row; onStop: (stop: (() => () => void) | null) => void; onHalting: (on: boolean) => void }) {
  const { message } = App.useApp();
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close]);
  const held = needsOf(row).some((need) => need.choose && need.stops);
  /** Claude Code / Antigravity 窗口支持排着以后，默认仍是「现在插话」，「排在后面」由他自己选（FIRST-174） */
  const windowHold = typedInto(row);
  const asking = !!row.choice;
  const [how, setHow] = useState<'queue' | 'steer'>(() => (asking || windowHold ? 'steer' : 'queue'));
  /** 它停下来等他选、或者没等到自己往下做了：排在后面的，要等它做完这一轮才读得到，所以先换成现在插话 */
  useEffect(() => setHow(asking || windowHold ? 'steer' : 'queue'), [asking, windowHold]);
  const canRecall = row.can.includes('recall'), cannotRecall = noRecallText(row.cannot?.recall), canImage = row.can.includes('image');
  /** 说成了一句、停了一轮、窗口又读了一遍：清单里它的状态也马上再读，标题上写的和窗口里看到的是同一刻的 */
  const acted = useRef(onActed), taken = useRef(onTaken), stopped = useRef(onStopped), drafted = useRef(onDrafted), told = useRef(onTold), spoke = useRef(onSaid), slept = useRef(onAsleep), aim = useRef(onAim), choose = useRef<(words: string, was: string) => void>(undefined), openHands = useRef(() => {}), files = row.can.includes('files');
  acted.current = onActed;
  taken.current = onTaken;
  stopped.current = onStopped;
  drafted.current = onDrafted;
  told.current = onTold;
  spoke.current = onSaid;
  slept.current = onAsleep;
  aim.current = onAim;
  openHands.current = () => onOpenHands('hands');
  const [desk] = useState(() => createDesk({
    ...keptIn(row.id), decide: decideDraft, acted: () => drafted.current(), dropped: ({ by }, undo) => doneWithUndo(message, `${by}拟的那句不用了`, undo),
  }));
  useEffect(() => { if (drafts?.asked) desk.set(drafts.list.filter((d) => d.session === row.id && d.text), drafts.asked); }, [desk, drafts, row.id]);
  const low = useLow();
  /** 在这里立的、改的目标，写了一半的，都记在这个浏览器里 */
  const [book] = useState(() => goalBook(me, row.key)), [tried] = useState(() => tryBook(me, row.key));
  /** 办成了：清单也马上再读。等窗口先记下几时办成的，再去问，问回来的才算是以后的 */
  const done = (r: SessionResult<string>) => { if (r.ok) { slept.current(false); saidAt.current = Date.now(); setTimeout(() => (r.decision && slow ? taken : acted).current(), 0); } return r; };
  /** 读的那一半和在 SessionWindow.tsx；这里加上说话、停、换模型、开文件 */
  const it: SessionWindow = useSessionWindow({ row, me, asleep, on, told: toldAt, onRead, onActed }, (source) => ({
    desk, goals: book, tried, onAim: () => aim.current({}), onChoice: (choice) => onChoice(latest.current, choice), onChoose: (words, was) => choose.current?.(words, was), files, onFile: (file) => onFile(latest.current, file), canRecall: latest.current.can.includes('recall'), cannotRecall: noRecallText(latest.current.cannot?.recall), onRecalled: () => (slow ? taken : acted).current(), images: latest.current.can.includes('image'),
    // 没成的，多半是刚收回了、那边换不了了：马上再读一遍，那一处照现状摆
    models: {
      far: !row.site,
      read: async (signal) => { const r = await readModels(row.node, row.id, signal); if (!r.ok) onHostAgain(); return r; },
      change: async (to, signal, waits) => { const r = await changeModel(row.node, row.id, to, byHand(true), signal, waits); if (!r.ok) onHostAgain(); return r; },
    },
    datasource: {
      ...source,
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
  }));
  const { conversation, task, slow, latest, readAt, saidAt, channel } = it;
  useEffect(() => { conversation?.setFiles(files); }, [conversation, files]);
  useEffect(() => { conversation?.setRecall(canRecall, cannotRecall); }, [conversation, canRecall, cannotRecall]);
  useEffect(() => { conversation?.setImages(canImage); }, [conversation, canImage]);
  useEffect(() => { if (on) hold.current = () => conversation?.hold(); }, [conversation, hold, on]);
  const sought = useSeek(it, seek);
  useEffect(() => { if (conversation && renewed) void conversation.refresh(true).then(() => { readAt.current = Date.now(); }); }, [renewed]);
  /** 它在忙的时候，这一句几时读得到。只有一种的不用他挑；那台没说的旧版，一律当插话送 */
  const when = readsWhen(row), mode = when === 'both' ? how : when === 'turn' ? 'queue' : 'steer';
  useEffect(() => { conversation?.setSendMode(mode); }, [conversation, mode]);
  const onState = useCallback((on: () => void) => conversation?.state.subscribe(on) ?? (() => {}), [conversation]);
  /** 它空下来了，还有他说的话没进去：马上去送 */
  const unsent = useSyncExternalStore(onState, () => { const s = conversation?.state.getSnapshot(); return !!s?.sends && s.queuedItems.some((x) => x.mine && !x.lost && !x.kept && !barredBy(x)); });
  useEffect(() => { if (unsent) hurry(row.node, row.id); }, [unsent, row.node, row.id]);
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
    {sought && <p className="wm-rm-note" role="status" data-testid="room-seek">{sought}</p>}
    <SessionBody it={it} row={row} look={!says ? 'mute' : aims && 'aiming'} folded={fold ?? low} onFold={onFold} onPut={says ? put : undefined} />
    {/* 还在取的时候就写上，不等他找输入框 */}
    {isClosed(row) ? <TakeUp row={row} me={me} onOpened={onOpened} /> : !says && <p className="wm-ss-pad wm-ss-quiet" data-testid="session-mute">{muteText(row, voice !== false)}</p>}
    {says && (row.as_peer || there) && <p className="wm-ss-peer wm-ss-quiet">{row.as_peer && <span data-testid="session-as-peer">{AS_PEER}</span>}{there && <span data-testid="session-no-stop">{there}</span>}</p>}
    {hint && conversation && says && !aims && <p className="wm-ss-hint wm-ss-quiet" data-testid="session-hint">{hint}</p>}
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
