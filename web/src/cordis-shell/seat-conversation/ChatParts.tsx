/**
 * 官方消息列表（DSH 的 ui-chat）里由市场自己画的几小块：这句是谁说的、长的先收起来、它写的正文、输入框上面那一行。
 * 画在上游自己的 React 根里，拿不到 antd 的主题，只用站里的样式（web/src/index.css 的 .wm-chat-*）。
 */
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { IconChevronDownOutlineRegular, IconGoalOutlineRegular, MarkdownDelegateProvider, MarkdownText, MenuSurface, UserTextRun, useDismissOnOutsidePointer, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives';
import { taskIn } from '../../../../server/src/task-lines.ts';
import { safeLink } from '../../bench-blocks/blocks-view.ts';
import { fileIn, fullerIn } from '../../file-words.ts';
import { AS_PROXY } from '../../seat-session.ts';
import { goalOwn, type GoalSaid } from '../../session-goal.ts';
import { formatImageSize, SESSION_IMAGE_MAX_COUNT } from '../../session-images.ts';
import { untouched } from '../../node-session.ts';
import { barredBy, keptText, longText, lostMessageText, plain, queuedFromLabel, type GoalNow } from '../../sessions-view.ts';
import { restText } from '../../whole-words.ts';
import { answerText } from './answer-text.ts';
import type { Desk } from './drafts.ts';
import { UNTIMED, type LeftRow } from './events.ts';
import type { AskedFor, CutText, Observable, Past, QueuedItem, SeatSnapshot } from './sessions.ts';

/** 一句话上面写是谁说的；节点写的来历原文，悬停能看到 */
export function Who({ matched }: { matched: { readonly who: string; readonly origin?: string } }) {
  return <strong className="wm-chat-who" title={matched.origin} data-testid="seat-conversation-who">{matched.who}</strong>;
}

/** 画着的几段话里没给全的（键是画出来的字），和点了「再试一次」。只有「会话」页有 */
export const CutContext = createContext<{ readonly cuts: Observable<ReadonlyMap<string, CutText>>; readonly readOn: (seqs: readonly number[]) => void } | undefined>(undefined);
const NO_CUTS = { getSnapshot: () => undefined, subscribe: () => () => {} };
/** 一段话底下：后面还有多少字、正在读，或者没读到、再试一次。给全了的没有这一行 */
function RestLine({ text }: { text: string }) {
  const from = useContext(CutContext), { subscribe, getSnapshot } = from?.cuts ?? NO_CUTS, cut = useSyncExternalStore(subscribe, () => getSnapshot()?.get(text));
  if (!cut) return null;
  return <p role="status" className="wm-chat-rest" data-missed={cut.missed || undefined} data-testid="seat-conversation-rest">{restText(cut)}
    {cut.missed && <button type="button" className="wm-chat-more" onClick={() => from!.readOn(cut.seqs)}>再试一次</button>}</p>;
}

/** 人和别的智能体发来的话，照原样写。长的先收起来，免得一段定时提醒占满一屏。interactive：排队那一条里的预览不是，给不了按钮 */
export function LongText({ node, interactive }: { node: { readonly data: { readonly text: string; readonly display?: string } }; interactive: boolean }) {
  const text = node.data.display ?? node.data.text;
  const [open, setOpen] = useState(false);
  if (!interactive || !longText(text)) return <UserTextRun text={text} />;
  return <>
    <span className={open ? undefined : 'wm-chat-clamp'}><UserTextRun text={text} /></span>
    {open && <RestLine text={node.data.text} />}
    <button type="button" className="wm-chat-more" aria-expanded={open} data-testid="seat-conversation-more" onClick={() => setOpen(!open)}>{open ? '收起' : '展开'}</button>
  </>;
}

/** 点了写着的一个文件：路径照它写的原样，从第几行看起。said：写在它说的话里；它想的、工具查回来的不算，那台只认它说过的 */
export interface FileWritten { readonly path: string; readonly line?: number; readonly said?: boolean }
/** 这个会话的文件能从这里看，点了怎么打开；from 是写着它的那一段。不能看的不给，点了链接只把路径放进剪贴板 */
export const FileOpenContext = createContext<((file: FileWritten, from: Element | null) => void) | undefined>(undefined);

/** 这台还没开通从网页看文件时，悬停在文件名上的提示 */
export const FILE_OFF_HINT = '这台电脑还没开通从网页看文件，点击复制路径';
/** 用这个窗口的那一页本来就不在这里开文件的，悬停写它自己的一句 */
export const FileHintContext = createContext(FILE_OFF_HINT);

export interface FileNotice {
  readonly words: string;
  readonly path: string;
  readonly rect: { readonly left: number; readonly top: number; readonly bottom: number; readonly width: number } | null;
  readonly seq: number;
}

/** 不能从网页看文件时，把提示弹在被点文件手边（且保证留在视口内） */
export const FileNoticeContext = createContext<((words: string, path: string, anchor: Element | null) => void) | undefined>(undefined);

/** 文件在它那台机器上，从这里打不开、取不到：点了就把路径放进剪贴板。回写在路径前面的那几个字 */
export const copyPath = async (path: string) => `这台电脑还没开通从网页看文件${await writeClipboard(path) ? '，路径已复制' : ''}：`;

/** 点了不能从网页看的文件后，在被点文件旁边（视口内防越界）弹出的轻提示 */
export function FileNoticeToast({ notice, onClose }: { notice: FileNotice | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!notice || !el) return;
    const vw = window.innerWidth, vh = window.innerHeight, pad = 12;
    const w = el.offsetWidth || 320, h = el.offsetHeight || 40;
    const r = notice.rect;
    let x = r ? r.left + r.width / 2 - w / 2 : (vw - w) / 2;
    let y = r ? r.bottom + 8 : Math.min(vh - h - 24, Math.max(pad, 72));
    if (r && y + h > vh - pad) y = r.top - h - 8;
    x = Math.max(pad, Math.min(vw - w - pad, x));
    y = Math.max(pad, Math.min(vh - h - pad, y));
    el.style.setProperty('--wm-toast-x', `${Math.round(x)}px`);
    el.style.setProperty('--wm-toast-y', `${Math.round(y)}px`);
  }, [notice]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(onClose, 6500);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    let armed = false;
    const raf = requestAnimationFrame(() => { armed = true; });
    const onDown = (e: PointerEvent) => {
      if (!armed) return;
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [notice, onClose]);
  if (!notice) return null;
  const node = (
    <div ref={ref} role="status" className="wm-chat-file wm-chat-file-toast" data-testid="seat-conversation-file">
      <span className="wm-chat-file-body">{notice.words}<span>{notice.path}</span></span>
      <button type="button" className="wm-chat-file-close" aria-label="关闭提示" onClick={onClose}>×</button>
    </div>
  );
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}

/** 它写的正文：还是官方的 MarkdownText 画，写法先经 answer-text.ts 改过。写着的文件（链接、反引号里、正文里的都算）点一下就在旁边打开；
 *  这台的文件不能从这里看的，只有链接能点，文件名画得和能看的不一样并带悬停说明，点了在手边弹出提示并把路径放进剪贴板。quoted：不是它说的，是工具查回来的 */
export const AnswerText = memo(function AnswerText({ text, quoted, ...rest }: ComponentProps<typeof MarkdownText> & { quoted?: boolean }) {
  const onFile = useContext(FileOpenContext), onNotice = useContext(FileNoticeContext), hint = useContext(FileHintContext), files = !!onFile, said = !quoted && rest.variant !== 'compact';
  const drawn = useMemo(() => answerText(text, { files }), [text, files]);
  // 它说的话里可能夹着别处来的字。画好了、浏览器还没去取的这一刻，把不该有的摘掉，写法再怎么绕都一样：
  // 图一律不取（一取，就把谁在看、图址里带的东西送出去了）；链接照站里的规矩只认完整的网址，别的（会叫起这台电脑上的程序的、夹着账号密码的）只留字
  const box = useRef<HTMLDivElement>(null);
  const lastClicked = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const root = box.current!;
    for (const img of root.querySelectorAll('img')) img.removeAttribute('src');
    for (const a of root.querySelectorAll('a')) if (!safeLink(a.getAttribute('href'))) a.removeAttribute('href');
    for (const btn of root.querySelectorAll('button')) {
      if (!files) btn.setAttribute('title', hint);
      else if (btn.getAttribute('title') === hint) btn.removeAttribute('title');
    }
  });
  const [localNotice, setLocalNotice] = useState<FileNotice | null>(null);
  const openFile = useCallback(async (name: string, { line }: { line?: number } = {}) => {
    if (onFile) return onFile({ path: fullerIn(text, name), line, said }, box.current);
    const path = line ? `${name}:${line}` : name;
    const anchor = lastClicked.current ?? (document.activeElement instanceof Element && box.current?.contains(document.activeElement) ? document.activeElement : box.current);
    const words = await copyPath(path);
    if (onNotice) { onNotice(words, path, anchor); return; }
    const r = anchor?.getBoundingClientRect();
    setLocalNotice((prev) => ({ words, path, rect: r && r.width > 0 ? { left: r.left, top: r.top, bottom: r.bottom, width: r.width } : null, seq: (prev?.seq ?? 0) + 1 }));
  }, [onFile, onNotice, text, said]);
  const { fileMentions: ofTurn } = rest;
  const inCode = useMemo(() => (files ? { resolve(words: string) {
    // 只写了名字的：它这一轮写过、交出来的里面叫这个的只有一个，官方认得是哪一条路径。写了整条路径的走自己的，那台要看是哪一条里说的
    const exact = ofTurn?.resolve(words), spot = fileIn(words);
    return spot && (!exact || exact.title === words) ? { open: () => { void openFile(spot.path, spot); }, label: `打开 ${spot.path}`, title: spot.path } : exact;
  } } : undefined), [files, openFile, ofTurn]);
  return <MarkdownDelegateProvider openFile={openFile}>
    <div
      ref={box}
      className="wm-chat-answer"
      data-files-off={files ? undefined : '1'}
      onPointerDownCapture={(e) => { const b = (e.target as Element | null)?.closest('button'); if (b) lastClicked.current = b; }}
      onClickCapture={(e) => { const b = (e.target as Element | null)?.closest('button'); if (b) lastClicked.current = b; }}
    ><MarkdownText {...rest} text={drawn} pathImages={undefined} fileMentions={inCode} /></div>
    {!files && !onNotice && <FileNoticeToast notice={localNotice} onClose={() => setLocalNotice(null)} />}
  </MarkdownDelegateProvider>;
});
/** 工具查回来的东西里的正文 */
export const FoundText = (props: ComponentProps<typeof MarkdownText>) => <AnswerText {...props} quoted />;

/** 「会话」页的正文：它写在里面的「当前任务」，最新那份摆在窗口最上面（components/TaskLines.tsx），这里收成一行，点开是当时写的。它想的（compact）不收 */
export const TaskAnswer = memo(function TaskAnswer({ text, ...rest }: ComponentProps<typeof MarkdownText>) {
  const found = useMemo(() => (rest.variant === 'compact' ? null : taskIn(text)), [rest.variant, text]);
  if (!found) return <><AnswerText {...rest} text={text} />{rest.variant !== 'compact' && <RestLine text={text} />}</>;
  const { task: { parts, offer }, rest: words } = found;
  return <>
    <details className="wm-chat-task" data-testid="seat-conversation-task"><summary>写了当前任务</summary>
      {[...parts, ...(offer ? [['建议改成', offer] as const] : [])].map(([name, what]) => <p key={name}>{name}：{plain(what)}</p>)}</details>
    {words && <AnswerText {...rest} text={words} />}
    <RestLine text={text} />
  </>;
});

/** 放在回复下面「复制、几点」那一行里的记号：这条没有时间，样式凭它不写几点 */
export const Untimed = ({ messageId }: { messageId: string }) => (messageId.endsWith(UNTIMED) ? <i hidden className="wm-chat-untimed" /> : null);

export type UseSession = <T>(select: (s: SeatSnapshot) => T) => T;
/** 人问的还没答完，它就停了：写在它停下的地方。问的那句不挨着，就写出是哪一句。后面又说了话的，不再写 */
export function Left({ node: { data }, useSession }: { node: { readonly data: LeftRow }; useSession: UseSession }) {
  if (useSession((s) => s.left) !== data.seq) return null;
  return <p role="status" className="wm-chat-left" data-testid="seat-conversation-left">{data.ask && <span>「{data.ask}」</span>}这句还没有回答，那一轮停了</p>;
}

/** 输入框上方排队区：画还在排着（或没送进去）的几句，带「撤回」/「放回输入框」/「不要了」；2 句以上默认折叠可展开，出现没送进去的自动展开，他点过「收起」「展开」的照他点的。
 *  窗口空着、由市场替他送的（sends）不写「排着」：写正在送；没自动送的（kept）写为什么，由他点「还要」；那个窗口没收的写为什么、要他做什么。
 *  没有输入框的窗口（shut）：到这里来就是看这几句的，也先展开；每句只有一个按钮，收走的同时原文留进草稿；下面写着几时才送。
 *  looking：这里只给看，走到哪、为什么照写，一个按钮也不摆，要办的去会话页（cannotRecall 写着） */
export function QueueLine({ looking, useSession, recall, again, putDraft, clearRecall }: {
  looking?: boolean;
  useSession: UseSession;
  recall: (said: string) => Promise<void>;
  again: (said: string) => Promise<void>;
  putDraft: (text: string, files?: readonly File[]) => void;
  clearRecall: () => void;
}) {
  const items = useSession((s) => s.queuedItems);
  const canRecall = useSession((s) => s.canRecall);
  const cannotRecall = useSession((s) => s.cannotRecall);
  const recallingId = useSession((s) => s.recallingId), againId = useSession((s) => s.againId), sends = useSession((s) => s.sends), busyAny = recallingId !== null || againId !== null;
  const notice = useSession((s) => s.recallNotice), shut = useSession((s) => s.shut);
  const [picked, setPicked] = useState<boolean | null>(null);
  const barred = (x: QueuedItem) => (sends ? barredBy(x) : undefined), hasLost = items.some((x) => !!x.lost || (sends && !!x.kept) || !!barred(x));
  /** 那台一次只试最前的一句，后面几句都在等它：卡在哪只写在它上面 */
  const front = items.find(barred);
  useEffect(() => { if (items.length <= 1) setPicked(null); }, [items.length]);
  if (!items.length && !notice) return null;
  const expanded = busyAny || (picked ?? (hasLost || !!shut));
  const listVisible = items.length === 1 || expanded;
  const hasNormal = items.some((x) => !x.lost), whyNot = looking ? items.some((x) => x.mine) : hasNormal;
  return <div className="wm-chat-queue-wrap">
    {items.length > 0 && <div className="wm-chat-queue" data-queue-dock="" data-wm-queue="">
      {items.length > 1 && <button type="button" className="wm-chat-queue-toggle" aria-expanded={expanded} disabled={busyAny}
        onClick={() => setPicked(!expanded)} data-testid="seat-conversation-queue-toggle">
        <span>{sends ? `还有 ${items.length} 句没进去` : `排着 ${items.length} 句`}</span>
        <span className="wm-chat-queue-chevron" aria-hidden>{expanded ? '收起' : '展开'}</span>
      </button>}
      <ul className="wm-chat-queue-list" hidden={!listVisible}>
        {listVisible && items.map((item) => {
          const busyThis = item.requestId !== undefined && recallingId === item.requestId;
          const lost = item.lost ? lostMessageText(item.lost) : null, kept = sends && !lost ? item.kept : undefined;
          const no = lost ? lost.label : kept ? keptText(kept) : item === front ? untouched(item.why, 'held') ?? '那个窗口没收，过一会儿再送' : '';
          const who = item.from ? queuedFromLabel(item.from) : '';
          const body = item.text ? (item.cut ? `${item.text}…` : item.text) : '';
          const imgCount = item.imagePreviews?.length ?? 0;
          const imgNote = imgCount > 0 ? `[图 ×${imgCount}]` : '';
          const label = who
            ? (body ? `${who}：${body}` : who)
            : (body ? (imgNote ? `${imgNote} ${body}` : body) : imgNote || (item.kind === 'other' ? '别人说的一句' : item.kind === 'window' ? '在它窗口里打的一句' : '原话没留下'));
          return <li key={item.key} className={no ? 'wm-chat-queue-row is-lost' : 'wm-chat-queue-row'} data-testid="seat-conversation-queued-item" data-said={item.requestId ?? undefined} data-lost={item.lost ?? undefined} data-kept={kept}>
            <div className="wm-chat-queue-text" title={label}>
              {imgCount > 0 && <span className="wm-chat-queue-imgs" data-testid="seat-conversation-queued-images">
                {item.imagePreviews!.map((p, idx) => <img key={`${p.url}:${idx}`} src={p.url} alt={p.name ?? '排队中的图片'} className="wm-chat-queue-thumb" />)}
              </span>}
              {who ? <><span className="wm-chat-queue-from">{who}{body ? '：' : ''}</span>{body}</> : (body || imgNote || label)}
            </div>
            <div className="wm-chat-queue-meta">
              <span className={no ? 'wm-chat-queue-status is-lost' : 'wm-chat-queue-status'} data-unsure={lost?.unsure ? '1' : undefined} role="status">
                {no || (barred(item) ? '等前面那句' : sends ? (item.mine ? '正在送进去' : '那台还没送进去') : item.serverBacked ? '排着' : '已加入队列')}
              </span>
              {looking ? null : lost ? <span className="wm-chat-queue-acts">
                {item.text && item.mine && !shut && <button type="button" className="wm-chat-more" data-testid="seat-conversation-lost-put" disabled={busyAny} onClick={() => putDraft(item.text)}>放回输入框</button>}
                {canRecall && item.serverBacked && item.mine && item.requestId && <button type="button" className="wm-chat-more" data-testid="seat-conversation-lost-drop" disabled={busyAny} onClick={() => { void recall(item.requestId!); }}>{busyThis ? '处理中…' : shut ? '收起' : '不要了'}</button>}
              </span> : kept && kept !== 'images' ? <span className="wm-chat-queue-acts">
                <button type="button" className="wm-chat-more" data-testid="seat-conversation-queued-again" disabled={busyAny} onClick={() => { void again(item.requestId!); }}>{againId === item.requestId ? '正在送…' : '还要'}</button>
                <button type="button" className="wm-chat-more" data-testid="seat-conversation-queued-drop" disabled={busyAny} onClick={() => { void recall(item.requestId!); }}>{busyThis ? '处理中…' : '不要了'}</button>
              </span> : canRecall && item.serverBacked && item.mine && item.requestId ? <span className="wm-chat-queue-acts">
                <button type="button" className="wm-chat-more wm-chat-recall-btn" data-testid="seat-conversation-recall" disabled={busyAny} onClick={() => { void recall(item.requestId!); }}>{busyThis ? '撤回中…' : '撤回'}</button>
              </span> : null}
            </div>
          </li>;
        })}
      </ul>
      {!canRecall && cannotRecall && whyNot && <p className="wm-chat-queue-why" data-testid="seat-conversation-no-recall">{cannotRecall}</p>}
      {shut && hasNormal && <p className="wm-chat-queue-why" data-testid="seat-conversation-queue-shut">{shut}</p>}
    </div>}
    {notice && <div className="wm-chat-line">
      <p role={notice.tone === 'warn' ? 'alert' : 'status'} className="wm-chat-goal" data-testid="seat-conversation-recall-status">
        <span>{notice.text}</span>
        {(notice.restoreText || notice.restoreFiles?.length) && <button type="button" className="wm-chat-more" data-testid="seat-conversation-recall-restore" onClick={() => { putDraft(notice.restoreText ?? '', notice.restoreFiles); clearRecall(); }}>{shut ? '原文先留着' : '放回输入框'}</button>}
      </p>
    </div>}
  </div>;
}

/** 目标那一行上点一下就办的 */
const GOAL_ACTS = { pause: ['停目标', '/goal pause'], resume: ['恢复目标', '/goal resume'], more: ['再加 20 轮，接着做', '/goal resume'] } as const;
/** 它没做完的目标：走到哪、那句原话、能怎么办，和官方的目标条摆在同一个位置。told：刚办过一条目标的命令，清单跟上之前先写那台的答复，按钮收着。原话放不下的只露开头，点「看全」连后面固定接的那一句都摆出来 */
function GoalStrip({ goal, aim, told, say, edit }: { goal: GoalNow; aim: GoalSaid | null; told: string | null; say: (text: string) => Promise<unknown>; edit?: () => void }) {
  const words = useRef<HTMLSpanElement>(null);
  const [saying, setSaying] = useState(false), [full, setFull] = useState(false), [cut, setCut] = useState(false);
  const act = goal.act && GOAL_ACTS[goal.act], own = aim && `${plain(goalOwn(aim.text))}${aim.cut ? '…' : ''}`;
  useEffect(() => {
    const e = words.current;
    if (!e) return undefined;
    // 一挂上就先报一次，以后窗口宽窄变了再报
    const watch = new ResizeObserver(() => setCut(e.scrollWidth > e.clientWidth));
    watch.observe(e);
    return () => watch.disconnect();
  }, [own]);
  const go = async (command: string) => { setSaying(true); try { await say(command); } finally { setSaying(false); } };
  return <p role="status" className="wm-chat-goal wm-chat-aim" data-testid={goal.act === 'pause' ? 'seat-conversation-goal-active' : 'seat-conversation-goal'}>
    <IconGoalOutlineRegular size={14} aria-hidden />
    <b>{told ?? goal.line}</b>
    {/* 全文摆在上面的时候，这一句空着位置：几个按钮都留在原地 */}
    {own && <span className="wm-chat-aim-words">
      <span ref={words} className="wm-chat-offer" title={own} style={full ? { visibility: 'hidden' } : undefined} data-testid={full ? undefined : 'seat-conversation-aim'}>{own}</span>
      {(cut || full) && <button type="button" className="wm-chat-more" aria-expanded={full} data-testid="seat-conversation-aim-full" onClick={() => setFull(!full)}>{full ? '收短' : '看全'}</button>}
    </span>}
    {!told && <span className="wm-chat-aim-acts">
      {act && <button type="button" className="wm-chat-more" disabled={saying} data-testid="seat-conversation-goal-act" onClick={() => { void go(act[1]); }}>{act[0]}</button>}
      {goal.edit && edit && <button type="button" className="wm-chat-more" data-testid="seat-conversation-goal-edit" onClick={edit}>改</button>}
    </span>}
    {own && full && <span className="wm-chat-aim-full" data-testid="seat-conversation-aim">{aim.text}{aim.cut ? '…' : ''}</span>}
  </p>;
}

/** 刚立上，还不知道转到第几轮 */
const SET: GoalNow = { line: '' };
/** 等他点「允许」的那一行：第一次从这里做的是哪一样，点了以后怎样 */
const ASKED: Record<AskedFor, readonly [string, string]> = { say: ['对它说话', '这句自动送进去'], recall: ['撤回它那里的话', '这句自动撤回来'], model: ['给它换模型', '模型自动换好'] };
/** 输入框上面那一行：刚才那句的答复、停下以后还排着几句、没发成的原因、重读没成的原因（「请先刷新确认」这种话得留着），
 *  没收下的那几句，要他去那台电脑上点的「允许」，它没做完的目标，和这台把从这里说的话当成谁说的。say：替人说一句现成的，和他自己打的一样算；edit：他要改目标；giveUp：不等他点「允许」了；back：没收下的放回输入框；
 *  past：框里这一句上次为什么没送到，重新打开以后照样写；clear：它后来到了，把框清空 */
export function SayLine({ useSession, say, edit, giveUp, back, past, clear }: { useSession: UseSession; say: (text: string) => Promise<unknown>; edit?: () => void; giveUp: () => void; back: (words: string) => void; past: Observable<Past | null>; clear: () => void }) {
  const receipt = useSession((s) => s.receipt), goalReceipt = useSession((s) => s.goalReceipt), parked = useSession((s) => s.parked);
  const before = useSyncExternalStore(past.subscribe, past.getSnapshot), now = useSession((s) => s.unsent), unsent = before?.there ? null : now ?? before?.text;
  const missed = useSession((s) => s.missed);
  const confirm = useSession((s) => s.confirm), [first, then] = ASKED[useSession((s) => s.confirmFor)], empty = useSession((s) => s.empty);
  const unread = useSession((s) => s.readError?.message);
  const long = useSession((s) => s.long);
  const voice = useSession((s) => s.voice), goal = useSession((s) => (s.voice === true ? s.goal : null)), aim = useSession((s) => s.aim);
  // 头一次立的，清单还没跟上：那台的答复和他写的那几句先摆在同一个位置
  const strip = goal ?? (goalReceipt && aim && voice === true ? SET : null), showReceipt = !!receipt && !(goalReceipt && strip);
  if (!showReceipt && !parked && !unsent && !before?.there && !missed && !unread && !long && !strip && !empty && confirm === null && voice !== false) return null;
  return <div className="wm-chat-line">
    {unread && <p role="alert" data-testid="seat-conversation-error">{unread}</p>}
    {unsent && <p role="alert" data-testid="seat-conversation-send-error" data-past={now ? undefined : '1'}>{unsent}</p>}
    {before?.there && <p role="status" className="wm-chat-goal" data-testid="seat-conversation-tried"><span>这句已经送到了，不用再发。</span>
      <button type="button" className="wm-chat-more" onClick={clear}>清掉</button></p>}
    {missed && <p role="alert" className="wm-chat-goal" data-testid="seat-conversation-missed"><span className="wm-chat-offer" title={missed}>没在它的记录里看到，可能没收下：{plain(missed)}</span>
      <button type="button" className="wm-chat-more" onClick={() => back(missed)}>放回输入框</button></p>}
    {confirm !== null && <p role="status" className="wm-state wm-chat-goal wm-chat-confirm" data-tone="waiting" data-testid="seat-conversation-confirm"><span>第一次从这个浏览器{first}，要你点一下：那台电脑上弹出了一个框，{confirm ? <>短码是 <b>{confirm}</b> 就点「允许」</> : '点「允许」'}，{then}</span>
      <button type="button" className="wm-chat-more" onClick={giveUp}>不等了</button></p>}
    {/* 停下了，「手上这一轮完了就看到」就不对了 */}
    {parked > 0 ? <p role="status" data-testid="seat-conversation-parked">停下了。排着的 {parked} 句它还没看，你再说一句，它按先后接着看。</p>
      : showReceipt && <p role="status" data-testid="seat-conversation-receipt">{receipt}</p>}
    {empty && <p role="status" data-testid="seat-conversation-empty">还没说过话。在下面说第一句。</p>}
    {long && <p role="status" data-testid="seat-conversation-long">这一轮较长，开头没摆出来：往上翻到头，点「加载更早」</p>}
    {strip && <GoalStrip goal={strip} aim={aim} told={goalReceipt ? receipt : null} say={say} edit={edit} />}
    {voice === false && <p className="wm-chat-proxy" data-testid="seat-conversation-proxy">{AS_PROXY}</p>}
  </div>;
}

/** 智能体替他拟好的话，紧挨着输入框：已经放进框里的写明是谁拟的，没放的先摆在这里，点了才放 */
export function DraftLine({ desk }: { desk: Desk }) {
  const { held, offer, more, note } = useSyncExternalStore(desk.view.subscribe, desk.view.getSnapshot);
  return <div className="wm-chat-line">
    {note && <p role="status" data-testid="seat-conversation-draft-note">{note}</p>}
    {(held || offer) && <p role="status" className="wm-chat-goal" data-testid="seat-conversation-draft">
      {held ? <span>{held.by}替你拟的，可以改{held.size ? `。共 ${held.size} 字，看完再发` : ''}</span>
        : <span className="wm-chat-offer" title={offer!.text}>{offer!.by}替你拟了一句：{plain(offer!.text)}</span>}
      {offer && <button type="button" className="wm-chat-more" onClick={desk.take}>放进输入框</button>}
      <button type="button" className="wm-chat-more" onClick={() => { void desk.drop(); }}>不用</button>
      {more > 0 && <span className="wm-ss-quiet">还有 {more} 份</span>}
    </p>}
  </div>;
}

/** 「发出」旁边，它在用哪个模型那一处怎么摆。pick：能在这里换，由官方的菜单画；open：还没开通，旁边放一个按钮，点了走它；why：这会儿换不了，点开写着为什么、去哪换；title：只写着不能换的，悬停时写为什么 */
export interface ModelSeat { readonly pick?: true; readonly open?: () => void; readonly why?: readonly string[]; readonly title?: string }
/** 现在换不了的，写着它在用哪个 */
export function ModelLine({ uses, seat }: { uses: Observable<string>; seat: Observable<ModelSeat | null> }) {
  const words = useSyncExternalStore(uses.subscribe, uses.getSnapshot), how = useSyncExternalStore(seat.subscribe, seat.getSnapshot);
  if (how?.why) return <ModelWhy words={words} why={how.why} />;
  if (!how || !(words || how.open)) return null;
  return <span className="wm-chat-model" data-testid="seat-conversation-model">
    {words && <span title={[words, how.title].filter(Boolean).join('。')}>{words}</span>}
    {how.open && <button type="button" className="wm-chat-more" onClick={how.open}>开通换模型</button>}
  </span>;
}
/** 长得和能换的那颗一样，点开是一张小卡片，写着为什么换不了、去哪换 */
function ModelWhy({ words, why }: { words: string; why: readonly string[] }) {
  const root = useRef<HTMLSpanElement>(null), [open, setOpen] = useState(false);
  useDismissOnOutsidePointer(root, open, setOpen);
  return <span ref={root} className="wm-chat-model wm-chat-model-why" data-testid="seat-conversation-model">
    <button type="button" className="wm-chat-model-pick" aria-expanded={open} title={words || undefined} onClick={() => setOpen(!open)}><span>{words || '模型'}</span><IconChevronDownOutlineRegular /></button>
    {open && <MenuSurface role="note" className="wm-chat-model-card" data-testid="seat-conversation-model-why">{why.map((line) => <p key={line}>{line}</p>)}</MenuSurface>}
  </span>;
}
/** 换模型的菜单打开时，写在两行选择下面：换了几时起算、还动到什么 */
export const ModelAfter = ({ after }: { after: Observable<string> }) => <p className="wm-chat-after">{useSyncExternalStore(after.subscribe, after.getSnapshot)}</p>;

/** 输入框左下角「选图」按钮：只在节点报了 can.image 时出现；不支图的会话不渲染 */
export function ImagePickButton({ canImages, count, onPick }: {
  canImages: Observable<boolean>;
  count: Observable<number>;
  onPick: (files: readonly File[]) => void;
}) {
  const enabled = useSyncExternalStore(canImages.subscribe, canImages.getSnapshot);
  const current = useSyncExternalStore(count.subscribe, count.getSnapshot);
  const inputRef = useRef<HTMLInputElement>(null);
  if (!enabled) return null;
  const full = current >= SESSION_IMAGE_MAX_COUNT;
  return <>
    <input
      ref={inputRef}
      type="file"
      accept="image/png,image/jpeg,image/webp"
      multiple
      hidden
      data-testid="session-image-input"
      onChange={(e) => {
        const picked = e.target.files ? [...e.target.files] : [];
        e.target.value = '';
        if (picked.length > 0) onPick(picked);
      }}
    />
    <button
      type="button"
      className="wm-chat-img-pick"
      data-testid="session-image-pick"
      aria-label="添加图片"
      title={full ? `一句话最多发 ${SESSION_IMAGE_MAX_COUNT} 张图` : `添加图片（最多 ${SESSION_IMAGE_MAX_COUNT} 张，支持粘贴和拖拽）`}
      disabled={full}
      onClick={() => inputRef.current?.click()}
    >
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="2" />
        <circle cx="5.7" cy="6.2" r="1.1" />
        <path d="M2.5 11.5l3.2-3.2 2.4 2.4 2-2 3.4 2.8" />
      </svg>
      <span>发图</span>
    </button>
  </>;
}

/** 输入框上方已选小图条（conversation.input.attachments）：支持逐张去掉，同步把上游 onAddFiles 接给粘贴/拖拽/撤回 */
export function ImageDraftTray({ attachments, onAddFiles, onRemoveAttachment, bindBridge }: {
  attachments: readonly { readonly kind: string; readonly id: string; readonly file: File; readonly previewUrl?: string }[];
  onAddFiles: (files: readonly File[]) => void;
  onRemoveAttachment: (id: string) => void;
  bindBridge: (bridge: { addFiles: (files: readonly File[]) => void; count: number } | null) => void;
}) {
  const images = attachments.filter((a) => a.kind === 'image');
  useEffect(() => {
    bindBridge({ addFiles: onAddFiles, count: images.length });
    return () => bindBridge(null);
  }, [bindBridge, onAddFiles, images.length]);
  if (images.length === 0) return null;
  return <div className="wm-chat-img-tray" data-keep="" data-testid="session-image-tray">
    {images.map((item) => (
      <div key={item.id} className="wm-chat-img-item" data-testid="session-image-draft">
        {item.previewUrl && <img src={item.previewUrl} alt={item.file.name || '待发图片'} className="wm-chat-img-thumb" />}
        <span className="wm-chat-img-size">{formatImageSize(item.file.size)}</span>
        <button
          type="button"
          className="wm-chat-img-remove"
          data-testid="session-image-remove"
          aria-label={`移除图片 ${item.file.name || ''}`.trim()}
          title="移除这张图"
          onClick={() => onRemoveAttachment(item.id)}
        >×</button>
      </div>
    ))}
    <span className="wm-chat-img-count" data-testid="session-image-count">{images.length}/{SESSION_IMAGE_MAX_COUNT}</span>
  </div>;
}

/** 正文里展示用户发出的图（conversation.chat.user.images）：本页发出的有本地预览直接出图并可点开放大；刷新后/别处发的无字节时出清晰图签 */
export function UserMessageImages({ images, compact }: {
  images: readonly ({ readonly attachment?: { readonly attachmentId?: string; readonly previewUrl?: string; readonly name?: string }; readonly preview?: { readonly url: string; readonly name?: string } })[];
  compact?: boolean;
}) {
  const [zoom, setZoom] = useState<{ url: string; name?: string } | null>(null);
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setZoom(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);
  if (!images.length) return null;
  const lightbox = zoom ? (
    <div className="wm-chat-img-lightbox" role="dialog" aria-modal="true" aria-label="查看大图" data-testid="seat-conversation-image-lightbox" onClick={() => setZoom(null)}>
      <div className="wm-chat-img-lightbox-inner" onClick={(e) => e.stopPropagation()}>
        <img src={zoom.url} alt={zoom.name ?? '已发送图片'} />
        <button type="button" className="wm-chat-img-lightbox-close" aria-label="关闭预览" onClick={() => setZoom(null)}>×</button>
      </div>
    </div>
  ) : null;
  return <>
    <div className={compact ? 'wm-chat-msg-imgs is-compact' : 'wm-chat-msg-imgs'} data-testid="seat-conversation-user-images">
      {images.map((item, idx) => {
        const url = item.preview?.url ?? item.attachment?.previewUrl;
        const name = item.preview?.name ?? item.attachment?.name ?? '图片';
        if (url) {
          return <button key={`${url}:${idx}`} type="button" className="wm-chat-msg-img-btn" data-testid="seat-conversation-user-image" title="点击查看大图" onClick={() => setZoom({ url, name })}>
            <img src={url} alt={name} className="wm-chat-msg-img" />
          </button>;
        }
        return <span key={`${item.attachment?.attachmentId ?? idx}`} className="wm-chat-msg-img-chip" data-testid="seat-conversation-user-image-chip">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <circle cx="5.7" cy="6.2" r="1.1" />
            <path d="M2.5 11.5l3.2-3.2 2.4 2.4 2-2 3.4 2.8" />
          </svg>
          <span>图片</span>
        </span>;
      })}
    </div>
    {lightbox && (typeof document === 'undefined' ? lightbox : createPortal(lightbox, document.body))}
  </>;
}
