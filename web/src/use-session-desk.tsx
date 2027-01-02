/**
 * 一个会话的窗口（components/SessionPane.tsx）外面要记的：看没看过、不用管了的、正开着哪个文件、写目标的那一块、重置和开通的小窗、刚开好的勤着再读。
 * 「会话」页和聊天室右边那一栏用同一份，清单也读同一份（web/src/use-sessions.ts）。两处不一样的只有：换到哪一个会话怎么走（go）、刚才那一下怎么撤回（undoable）。
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { FileOpened } from './components/FilePane';
import type { GoalOpened } from './components/GoalEditor';
import OpenHands, { type Purpose } from './components/OpenHands';
import type { Landing } from './components/OpenSession';
import ResetSession from './components/ResetSession';
import { ToDsh, type AskHim, type PaneOf } from './components/SessionPane';
import type { OnRead } from './components/SessionWindow';
import type { FileAsked } from './cordis-shell/conversation-host';
import { prepareConversation } from './cordis-shell/use-conversation';
import { askFor, opening as handsAsked, toOpen } from './open-hands';
import { noteSaid } from './owner-asks';
import type { SessionProblem } from './seat-session';
import { badgeOf, far, letAllGo, letGo, noteAsleep, noteAwake, noteStopped, reportedChat, resting, seenTo, sessionParams, stillAsked, stillAsleep, stillTold, tailOf, unread, withPin, withSeen, type Live, type Look, type Marks, type Row } from './sessions-view';
import { useRepeat } from './use-repeat';
import { useSessions } from './use-sessions';

/** id：正开着哪一个，没有的是空的；pickOf：清单上哪一行是它；go：换到那一个会话；undoable：刚才那一下说一声，给他撤回；onFile：旁边就要打开文件了，别的先让开 */
export interface DeskAsked {
  readonly id: string; readonly pickOf: (all: Row[]) => Row | undefined; readonly go: (to: Landing, at: Record<string, string>) => void;
  readonly undoable: (text: string, seen: Marks['seen']) => void; readonly onFile?: () => void;
}

export function useSessionDesk({ id, pickOf, go, undoable, onFile }: DeskAsked) {
  const [live, setLive] = useState<Live>(), sessions = useSessions(true, pickOf, live);
  const { lists, rows: listed, drafts, todos, me, marks, change, note, noteChoice, forget, again, renamed, watched, letIn, nodesAgain, draftsAgain } = sessions;
  useEffect(prepareConversation, []);
  const found = pickOf(listed);
  /** 清单这一次没读到它（节点一时没应答）不关窗口 */
  const last = useRef<Row | undefined>(undefined);
  if (found) last.current = found;
  const previous = last.current;
  // 临时读不到的清单由 useSessions 保留。已从清单撤下的外部会话，连同旧正文一起收起。
  const now = found ?? (previous && previous.id === id && !reportedChat(previous) ? previous : undefined);
  if (!now) last.current = undefined;
  /** 正开着的这个；打开时还没看过的，留在原来的位置，直到它又干起活来、或者点了下一个 */
  const open = useRef({ key: '', stay: false, from: 0 });
  if (now && open.current.key !== now.key) open.current = { key: now.key, stay: unread(now, marks), from: seenTo(marks, now.key) };
  else if (now && !resting(now)) open.current.stay = false;
  const look: Look = { marks, open: { ...open.current } }, still = (r: Row) => stillTold(stillAsked(r, look), look), rows = listed.map(still), row = now && still(now);
  /** 旁边打开着的文件，是哪个会话的；换一个会话就收起来。hold：对话就要变宽变窄了，眼前那一句留在原处 */
  const [file, setFile] = useState<(FileOpened & { row: string }) | null>(null), hold = useRef<() => void>(() => {}), asked = useRef({ go, onFile });
  asked.current = { go, onFile };
  const openFile = useCallback((r: Row, file: FileAsked) => {
    asked.current.onFile?.();
    setFile((was) => ({ row: r.key, asked: file, n: (was?.n ?? 0) + 1 }));
  }, []);
  useEffect(() => { setFile((f) => (f?.row === row?.key ? f : null)); }, [row?.key]);
  /** 清单上点的「就按这个」「改」、窗口最上面点的回答（was 是上一次点的，换掉它）、开新会话时先写好没说成的第一句（why 是为什么）：打开那个会话，窗口好了就放进输入框，由他自己点「发出」 */
  const [ready, setReady] = useState<{ id: string; words: string; was?: string; why?: SessionProblem } | null>(null);
  const goTo = useCallback((to: Landing, at: Record<string, string> = { node: to.node, s: to.id }) => { setReady(to.words ? { id: to.id, words: to.words, why: to.why } : null); asked.current.go(to, at); }, []);
  const pick = useCallback((r: Row, words?: string) => goTo({ node: r.node, id: r.id, words }, sessionParams(r)), [goTo]);
  /** 刚开好的，清单里还没有它；刚接上的，清单上还写着没开着；刚批过一步的，它还没接着做：勤着再读那一台，读到能对它说话了、过了一阵（till）就停 */
  const [chase, setChase] = useState<{ node: string; till: number; opened?: string } | null>(null), landed = chase?.opened && found?.id === chase.opened && found.can.includes('say');
  useEffect(() => { if (landed) setChase(null); }, [landed]);
  useRepeat(async () => { if (chase && Date.now() < chase.till) again(chase.node); else setChase(null); }, 2_000, !!chase);
  /** 刚从这里开的：清单里没有，不是归档了，是那台还没报上来 */
  const [fresh, setFresh] = useState('');
  const land = (to: Landing) => { setChase({ node: to.node, till: Date.now() + 20_000, opened: to.id }); setFresh(to.id); goTo(to); };
  /** 「开通换模型」「开通看文件」的小窗开着的是哪一台、他来开的是哪一样。他在那台的页面上点成了一样，各台给了什么就马上再读一遍，小窗关了也一样 */
  const [handsOf, setHandsOf] = useState<{ node: string; where: string; what: Purpose } | null>(null), granted = useSyncExternalStore(handsAsked.subscribe, handsAsked.count), counted = useRef(granted);
  useEffect(() => { if (counted.current !== granted) { counted.current = granted; nodesAgain(); } }, [granted, nodesAgain]);
  /** 写目标的那一块开在哪个会话里：去看了别的再回来还开着。撤掉了又点「撤回」的，这时候在看别的，也回到它那里 */
  const [aiming, setAiming] = useState<(GoalOpened & { key: string }) | null>(null);
  const openAim = (r: Row, to: GoalOpened | null) => { setAiming((was) => (to ? { ...to, key: r.key } : was?.key === r.key ? null : was)); if (to?.gone) pick(r); };
  /** 「重置」的小窗，一个会话一个：点下去以后能先收起来，各自看着自己那一个办完。n：第几次点开；renewed：哪个会话的记录刚动过，窗口马上再读一遍 */
  const [resets, setResets] = useState<readonly { row: Row; n: number }[]>([]), [renewed, setRenewed] = useState({ key: '', n: 0 });
  const openReset = (r: Row) => setResets((all) => (all.some((x) => x.row.key === r.key) ? all.map((x) => (x.row.key === r.key ? { ...x, n: x.n + 1 } : x)) : [...all, { row: r, n: 1 }]));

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
    undoable(`${group.filter((r) => unread(r, marks)).length} 个记成看过了`, marks.seen);
    change((m) => withSeen(m, Object.assign({}, ...group.map((r) => upTo(r)))));
  };
  const hostOf = (r: Row) => lists?.find((l) => l.node.id === r.node)?.node;
  const openHands = (r: Row, what: Purpose) => { const host = hostOf(r); if (!host) return; setHandsOf({ node: host.id, where: r.where, what }); void askFor(host.id, toOpen(host, what === 'reset' ? 'hands' : what, Date.now())); };
  /** 停成了：他自己停的，没答完也不放进「等你」 */
  const stopped = (r: Row) => change((m) => withSeen(m, noteStopped(r.key, Math.max(Date.now(), r.at ?? 0))));

  /** 这一个会话的窗口要的全部 */
  const paneOf = (row: Row): PaneOf => {
    const host = hostOf(row), mine = ready?.id === row.id ? ready : undefined, { node } = row;
    return {
      row, host, me, hold, drafts, badge: badgeOf(row, { ...look, open: { ...open.current, stay: false } }), asks: (todos ?? []).filter((t): t is AskHim => t.kind === 'entry' && t.entry.session === row.id),
      pinned: marks.pins.includes(row.key), onPin: (on) => change((m) => withPin(m, row.key, on)),
      change, fold: marks.fold, onFold: (fold) => change((m) => ({ ...m, fold })),
      words: mine?.words, was: mine?.was, why: mine?.why, onPut: (words, was) => setReady({ id: row.id, words, was }), onPlaced: () => setReady(null),
      onRead, onActed: () => again(node), onDrafted: draftsAgain, onFile: openFile, onHostAgain: nodesAgain, onOpenHands: (what) => openHands(row, what), onOpened: land, onChoice: noteChoice,
      onLetGo: () => { undoable('不再放在「等你」里', marks.seen); change((m) => withSeen(m, letAllGo(row))); },
      onTaken: () => { again(node); setChase({ node, till: Date.now() + 10_000 }); },
      onStopped: () => stopped(row), onSaid: (r, text) => change((m) => withSeen(m, noteSaid(r, text))), onTold: (at) => change((m) => withSeen(m, letGo(row.key, at))),
      asleep: stillAsleep(row, marks), onAsleep: (on) => change((m) => (on ? withSeen(m, noteAsleep(row.key, Date.now())) : noteAwake(m, row.key))),
      aiming: aiming?.key === row.key ? aiming : null, onAim: (to) => openAim(row, to),
      onReset: row.site && host?.hands !== undefined ? () => (host.hands ? openReset(row) : openHands(row, 'reset')) : undefined, renewed: renewed.key === row.key ? renewed.n : 0,
      onRenamed: (name) => { renamed(node, row.id, name); void again(node); }, onWatched: (w) => { watched(node, row.id, w); void again(node); }, onLets: (to) => { letIn(node, row.id, to); void again(node); },
    };
  };
  /** 重置、开通的几个小窗 */
  const dialogs: ReactNode = <>
    {handsOf && <OpenHands {...handsOf} onClose={(done) => { setHandsOf(null); if (done && handsOf.what === 'reset' && row) openReset(row); }} />}
    {resets.map(({ row: was, n }) => {
      const r = still(listed.find(({ key }) => key === was.key) ?? was), gone = () => setResets((all) => all.filter((x) => x.row.key !== was.key));
      return <ResetSession key={was.key} row={r} n={n} there={r.site && <ToDsh row={r} asleep={stillAsleep(r, marks)} data-testid="reset-there">在 DSH 打开</ToDsh>} onGone={gone} onOpenHands={() => { gone(); openHands(r, 'reset'); }} onStopped={() => { stopped(r); again(r.node); }} onReset={() => { forget(r); again(r.node); setRenewed(({ n: times }) => ({ key: r.key, n: times + 1 })); }} onPut={(words) => pick(r, words)} />;
    })}
  </>;
  return { ...sessions, found, rows, row, look, hold, file, setFile, pick, land, chase, fresh, allSeen, paneOf, openHands, dialogs };
}
export type SessionDesk = ReturnType<typeof useSessionDesk>;
