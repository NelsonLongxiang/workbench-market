/**
 * 聊天室右边那一栏：选中那一位的真实会话，和「会话」页打开它看到的是同一份（SessionWindow.tsx）。这里只看：话在中间那一个框里说，停它、撤回、换模型到它的会话页去。
 * 看过的几位留着不拆，换回来还停在原来看的地方；露着的那一个才去读。还看不到的，写明为什么、几时就有。
 */
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Button } from 'antd';
import { CloseOutlined, ExportOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import PaneEdge from './PaneEdge';
import SessionOrigin from './SessionOrigin';
import { SaidOnly, SessionBody, useSessionWindow } from './SessionWindow';
import Sign from './Sign';
import type { Spot } from '../cordis-shell/seat-conversation/sessions';
import type { Member } from '../room-view';
import type { RoomsStore } from '../rooms-store';
import type { Row } from '../sessions-view';
import { useSeat } from '../use-rooms';

/** 点了「看它怎么做的」：翻到谁的哪一句 */
export interface Seek { readonly who: string; readonly spot: Spot }
/** 留着几位的窗口不拆 */
const KEEP = 4;
const ASIDE = { looking: true, canRecall: false, cannotRecall: '要撤回，到它的会话页去。', fileHint: '点一下复制路径；要打开看，到它的会话页' } as const;

/** on：这一栏露着没有；told：最近一句是几时对它说的；tabs：放不下三栏时的两个页签；hold：这一栏就要变宽变窄，先按住眼前那一句 */
export default function RoomSession({ member, me, store, on, told, seek, tabs, hold, before, onWide, onShut }: {
  member?: Member; me: string; store: RoomsStore; on: boolean; told: number; seek?: Seek; tabs?: ReactNode; hold: MutableRefObject<() => void>; before: () => void; onWide: (share: string) => void; onShut: () => void;
}) {
  const home = member?.home, row = useSeat(store, home), reads = !!row?.can.includes('read'), now = row && reads ? row.key : '';
  /** 看过的几位，照头一次看到的先后放：挪了次序，浏览器会把它们翻到的地方清掉 */
  const kept = useRef(new Map<string, { row: Row; used: number }>()), turn = useRef(0);
  if (row && reads && on) kept.current.set(now, { row, used: ++turn.current });
  while (kept.current.size > KEEP) kept.current.delete([...kept.current].reduce((a, b) => (b[1].used < a[1].used ? b : a))[0]);
  return <section className="wm-box wm-rm-side" aria-label={member ? `${member.who.name}的会话` : '它的会话'} data-on={on || undefined} data-testid="room-session">
    {!tabs && <PaneEdge name="--wm-rm-share" label="它的会话占多宽" hold={before} done={onWide} data-testid="room-edge" />}
    <header className="wm-ss-head wm-state" data-tone={member?.line.tone ?? 'plain'}>
      {tabs}
      {member && <SessionOrigin windowTitle row={member.line} heading={<div className="wm-ss-who"><div className="wm-ss-title"><h2 title={member.who.full ?? member.who.name}>{member.who.name}</h2></div><Sign text={member.line.sign} tone={member.line.tone} quiet={member.line.quiet} state={member.line.state} /></div>}>{member.line.rest}</SessionOrigin>}
      <div className="wm-ss-acts">
        {home && <Link to={home.to} title="要停它、撤回、换模型、开它的文件，到那一页去" data-testid="room-session-open"><Button icon={<ExportOutlined />}>到会话页打开</Button></Link>}
        {!tabs && <Button icon={<CloseOutlined />} onClick={onShut} data-testid="room-session-shut">收起</Button>}
      </div>
    </header>
    {member?.halt?.box && home && <p className="wm-state wm-rm-halt" data-tone="waiting" data-testid="room-session-halt">它停着，等你答一件事。<Link to={home.to}><Button>到会话页去答</Button></Link></p>}
    <div className="wm-rm-windows">
      {[...kept.current].map(([key, { row: its }]) => <Window key={key} row={its} me={me} on={on && key === now} told={key === now ? told : 0} seek={key === now && seek?.who === member?.who.id ? seek : undefined} hold={hold} onActed={() => void store.peek(its.node)} />)}
      {!now && <div className="wm-ss-pad" data-testid="room-session-none">{row ? <SaidOnly row={row} /> : <p className="wm-ss-quiet">{whyNone(member)}</p>}</div>}
    </div>
  </section>;
}

/** 看不到它的会话，为什么、几时就有 */
function whyNone(member: Member | undefined): string {
  if (!member) return '正在看他们各在哪台上…';
  if (member.mute) return '它还没报上来自己是哪个会话，所以在这里看不到它在做什么。那台换上新版，这里自己就有，不用你做什么。';
  return member.home ? '正在取它的会话…' : member.no ?? '';
}

function Window({ row, me, on, told, seek, hold, onActed }: { row: Row; me: string; on: boolean; told: number; seek?: Seek; hold: MutableRefObject<() => void>; onActed: () => void }) {
  const [folded, setFolded] = useState(true), [note, setNote] = useState(''), went = useRef<Seek>();
  const it = useSessionWindow({ row, me, on, told, onActed }, () => ASIDE), { conversation, opened } = it;
  useEffect(() => {
    if (!on || !conversation) return;
    hold.current = conversation.hold;
    return () => { hold.current = () => {}; };
  }, [on, conversation, hold]);
  // 翻到那一轮。去过一回就不再动：他翻到别处去了，不把他拉回来
  useEffect(() => {
    if (!seek || went.current === seek || !conversation || !opened) return;
    const gone = new AbortController(), slow = setTimeout(() => setNote('正在往前翻，找那一轮…'), 500);
    void conversation.reveal(seek.spot, gone.signal).then((found) => {
      if (gone.signal.aborted) return;
      clearTimeout(slow); went.current = seek;
      setNote(found ? '' : '这里没翻到那一轮。到它的会话页，往前翻就有。');
    });
    return () => { gone.abort(); clearTimeout(slow); };
  }, [seek, conversation, opened]);
  return <div className="wm-rm-window" data-on={on || undefined}>
    {note && <p className="wm-rm-note" role="status" data-testid="room-seek">{note}</p>}
    <SessionBody it={it} row={row} look="mute" folded={folded} onFold={setFolded} />
  </div>;
}
