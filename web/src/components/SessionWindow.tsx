/**
 * 一个会话的窗口里「读」的那一半：它说过的话、正在做的步骤、排着的话、它写的「当前任务」，隔几秒自己往下走。
 * 说话、停、换模型、开文件在 SessionPane.tsx，从 own 加进来。
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject, type RefObject } from 'react';
import { Alert, Skeleton } from 'antd';
import RelTime from './RelTime';
import TaskLines from './TaskLines';
import { conversationDataSource, type ConversationDataSource, type SessionChannel } from '../cordis-shell/conversation-datasource';
import type { ConversationOptions, MountedConversation } from '../cordis-shell/conversation-host';
import { useConversation } from '../cordis-shell/use-conversation';
import type { Spot } from '../cordis-shell/seat-conversation/sessions';
import { onSent } from '../courier';
import { sessionChannel } from '../node-session';
import { newerIn, type Doing, type SessionEvent } from '../seat-session';
import { boxed, far, fromWeb, harnessText, JUST_SAID, nextRead, standingOf, type Row, type TaskSaid } from '../sessions-view';
import { useRepeat } from '../use-repeat';
import { unseenIn } from '../unseen';

export const ago = (ms?: number) => (ms ? <RelTime value={new Date(ms).toISOString()} /> : null);
/** 它最后说的：清单上就带着，不用另外去取 */
export const lastWords = ({ said }: Row) => said && <><p className="wm-ss-quiet">它最后说的 · {ago(said.at)}</p><p className="wm-ss-words">{said.text}</p></>;
/** 在这里打不开的会话：先看到它最后说的，写明去哪看 */
export const SaidOnly = ({ row }: { row: Row }) => <>
  {lastWords(row)}
  <p className="wm-ss-quiet">{row.ambiguous ? '多台机器上报了同一编号，无法确定正文来自哪台。请在原来的窗口里查看。'
    : <>这是 {harnessText(row.harness)} 的会话，{row.said ? '在这里还打不开，先看到这些。' : '在这里只看得到它的状态。要跟它说话，去它自己的窗口里说。'}</>}</p>
</>;

/** 窗口读到了最新一页：哪个会话（读之前清单上的样子）、最近的几件事、读的时候它在做什么 */
export type OnRead = (r: Row, events: readonly SessionEvent[], now?: Doing) => void;
/** 哪个会话、谁在看。asleep：话没送到、没叫醒它；on：这会儿露没露着，藏着的不去读；told：他几时从窗口外面对它说过一句；onActed：对它说了、停了、读到了新的，清单也马上再读 */
export interface WindowAsked { row: Row; me: string; asleep?: boolean; on?: boolean; told?: number; onRead?: OnRead; onActed: () => void }
export interface SessionWindow {
  readonly box: RefObject<HTMLDivElement>;
  /** 装好、第一页读回来之前是 null */
  readonly conversation: MountedConversation | null;
  readonly problem: string;
  /** 窗口里有内容了；第一次没读成的，还空着 */
  readonly opened: boolean;
  readonly task?: TaskSaid;
  /** 去那台的线路慢 */
  readonly slow: boolean;
  /** 清单上它此刻的样子 */
  readonly latest: MutableRefObject<Row>;
  /** 几时读过；几时对它说过。说过的，接着勤读一会儿 */
  readonly readAt: MutableRefObject<number>;
  readonly saidAt: MutableRefObject<number>;
  readonly channel: () => SessionChannel;
}

/** own：用的那一页自己加的几样，装的时候才问 */
export function useSessionWindow({ row, me, asleep = false, on = true, told = 0, onRead, onActed }: WindowAsked, own?: (source: ConversationDataSource) => Partial<ConversationOptions>): SessionWindow {
  const box = useRef<HTMLDivElement>(null), readAt = useRef(0), saidAt = useRef(0), latest = useRef(row), acted = useRef(onActed), read = useRef(onRead);
  latest.current = row;
  acted.current = onActed;
  read.current = onRead;
  const working = row.state === 'working', slow = far(row);
  /** 最新一页读成的那一次，清单上它的记录是几时的；还没读成过是 null */
  const upTo = useRef<number | undefined | null>(null);
  /** 最近读到的几件，后来的接在后面；heavy：线路慢，那台又不会只给新的（0.8.31 和更早），读一次就是一整页 */
  const recent = useRef<readonly SessionEvent[]>([]), heavy = useRef(false);
  /** 清单跟着再读，是几时的事 */
  const listedAt = useRef(0);
  const standing = useRef(standingOf(row, asleep));
  standing.current = standingOf(row, asleep);
  const [task, setTask] = useState<TaskSaid>();
  const channel = () => sessionChannel(row.node, row.id, fromWeb(row), () => boxed(latest.current));
  const { conversation, problem } = useConversation(box, row.key, async (dsh, container) => {
    const source = conversationDataSource(channel()), mine = own?.(source);
    const mounted = await dsh.mountConversation(container, {
      id: row.id, name: row.name, slow, shelf: unseenIn(me, row.key), standing: standing.current, onTask: setTask, ...mine,
      datasource: {
        ...source, ...mine?.datasource, whole: true,
        readPage: async (ask, signal) => {
          const listed = latest.current, page = await source.readPage(ask, signal);
          if (ask.before !== undefined || ask.said || page.problem || signal.aborted) return page;
          const newer = newerIn(page, ask.after);
          if (ask.after !== undefined) heavy.current = slow && !newer;
          recent.current = newer ? [...recent.current, ...newer].slice(-100) : page.events;
          upTo.current = listed.at;
          read.current?.(listed, recent.current, page.now);
          return page;
        },
      },
    });
    readAt.current = Date.now(); acted.current();
    return mounted;
  });
  useEffect(() => { conversation?.setStanding(standing.current); }, [conversation, row.state, row.at, row.asked, row.waiting?.length, JSON.stringify(row.goal), row.can.includes('goal'), asleep]);
  /** 送过一句的和他刚说完一样，窗口马上再读，接着勤读一会儿 */
  const spoke = () => { saidAt.current = Date.now(); readAt.current = 0; };
  useEffect(() => onSent((node, id) => { if (node === row.node && id === row.id) spoke(); }), [row.node, row.id]);
  useEffect(() => { if (Date.now() - told < JUST_SAID) spoke(); }, [told]);
  const onState = useCallback((hear: () => void) => conversation?.state.subscribe(hear) ?? (() => {}), [conversation]);
  const opened = useSyncExternalStore(onState, () => conversation?.state.getSnapshot().openState === 'open');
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
  }, 2_000, conversation !== null && on);
  return { box, conversation, problem, opened, task, slow, latest, readAt, saidAt, channel };
}

/** 翻到那一轮。去过一回就不再动：他翻到别处去了，不把他拉回来。回的是这会儿写着哪一句 */
export function useSeek({ conversation, opened }: SessionWindow, seek?: { readonly spot: Spot }): string {
  const [note, setNote] = useState(''), went = useRef<typeof seek>();
  useEffect(() => {
    if (!seek || went.current === seek || !conversation || !opened) return;
    const gone = new AbortController(), slow = setTimeout(() => setNote('正在往前翻，找那一轮…'), 500);
    void conversation.reveal(seek.spot, gone.signal).then((found) => {
      if (gone.signal.aborted) return;
      clearTimeout(slow); went.current = seek;
      setNote(found ? '' : '这里没翻到那一轮，再往前翻就有。');
    });
    return () => { gone.abort(); clearTimeout(slow); };
  }, [seek, conversation, opened]);
  return note;
}

/** 窗口的身子。onPut：「当前任务」上的「改」把话放进输入框；只能看的没有 */
export const SessionBody = ({ it: { box, conversation, problem, opened, task, slow }, row, look, folded, onFold, onPut }: {
  it: SessionWindow; row: Row; look?: 'mute' | 'aiming' | false; folded: boolean; onFold: (fold: boolean) => void; onPut?: (words: string) => void;
}) => <>
  {task && <TaskLines task={task} folded={folded} onFold={onFold} onPut={onPut} />}
  {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
  {/* 线路慢的、那台没应答的，先看得到它最后说的；没读成的原因写在下面，过一会儿自己再读 */}
  {!opened && !problem && row.said && (slow || conversation) && <div className="wm-ss-pad wm-ss-first" data-testid="session-first">{lastWords(row)}</div>}
  {!conversation && !problem && <div role="status" className="wm-ss-pad" data-testid="conversation-loading">{slow ? <span className="wm-ss-quiet">正在从那台机器取它最近做了什么，线路慢的话要几秒。</span> : <Skeleton active />}</div>}
  <div ref={box} className={look ? `wm-dsh-conversation wm-ss-chat ${look}` : 'wm-dsh-conversation wm-ss-chat'} data-testid="session-conversation" />
</>;
