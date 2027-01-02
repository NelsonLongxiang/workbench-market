/**
 * 聊天室右边那一栏：选中那一位的真实会话，和「会话」页打开它是同一块窗口（SessionPane.tsx）：能说、能停、能撤回、能答它的选择题、能换模型、能打开它写着的文件。
 * 看过的几位留着不拆，换回来还停在原来看的地方；露着的那一个才去读。还看不到的，写明为什么、几时就有。
 * 读清单、记看没看过的那一份（use-session-desk.tsx）在这一页最外面：它读到新的，只有这一栏跟着重画，中间说过的话不跟着。
 */
import { createContext, useContext, useEffect, useRef, type MutableRefObject, type ReactNode } from 'react';
import { App, Button } from 'antd';
import { CloseOutlined, ExportOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import FilePane from './FilePane';
import PaneEdge from './PaneEdge';
import SessionOrigin from './SessionOrigin';
import SessionPane from './SessionPane';
import Sign from './Sign';
import type { Spot } from '../cordis-shell/seat-conversation/sessions';
import type { Member } from '../room-view';
import type { RoomsStore } from '../rooms-store';
import type { Row } from '../sessions-view';
import { doneWithUndo } from '../undo-message';
import { useSessionDesk, type SessionDesk } from '../use-session-desk';
import { useHeard, useSeat } from '../use-rooms';

/** 点了「看它怎么做的」：翻到谁的哪一句 */
export interface Seek { readonly who: string; readonly spot: Spot }
/** 留着几位的窗口不拆 */
const KEEP = 4;
const Desk = createContext<SessionDesk | null>(null);
const useDesk = (): SessionDesk => useContext(Desk)!;

/** 右边那一栏手上的。onSee：要打开这间房里另一位的会话 */
export function RoomDesk({ store, onSee, children }: { store: RoomsStore; onSee: (who: string) => void; children: ReactNode }) {
  const { message } = App.useApp(), nav = useNavigate(), [node = '', id = ''] = useSeat(store).split(' ');
  const desk: SessionDesk = useSessionDesk({
    id, pickOf: (all) => all.find((r) => r.id === id && r.node === node),
    go: (to, at) => { const who = store.whoIs(to.node, to.id); if (who) onSee(who); else nav(`/sessions?${new URLSearchParams(at)}`); },
    undoable: (text, seen) => doneWithUndo(message, text, () => desk.change((m) => ({ ...m, seen }))),
  });
  useHeard(store, desk);
  return <Desk.Provider value={desk}>{children}{desk.dialogs}</Desk.Provider>;
}

/** on：这一栏露着没有；told：最近一句是几时对它说的；tabs：放不下三栏时的两个页签；hold：这一栏就要变宽变窄，先按住眼前那一句 */
export default function RoomSession({ member, on, told, seek, tabs, hold, before, onWide, onShut }: {
  member?: Member; on: boolean; told: number; seek?: Seek; tabs?: ReactNode; hold: MutableRefObject<() => void>; before: () => void; onWide: (share: string) => void; onShut: () => void;
}) {
  const desk = useDesk(), home = member?.home, { setFile } = desk, here = (r?: Row) => !!r && !!home && r.id === home.session && r.node === home.node, row = here(desk.row) ? desk.row : desk.rows.find(here), now = row?.key ?? '';
  useEffect(() => { hold.current = () => desk.hold.current(); return () => { hold.current = () => {}; }; }, [hold, desk.hold]);
  // 收起来了、换去看房里的话了，旁边打开着的文件也收起
  useEffect(() => { if (!on) setFile(null); }, [on, setFile]);
  /** 看过的几位，照头一次看到的先后放：挪了次序，浏览器会把它们翻到的地方清掉 */
  const kept = useRef(new Map<string, { row: Row; used: number }>()), turn = useRef(0);
  for (const [key, it] of kept.current) it.row = desk.rows.find((r) => r.key === key) ?? it.row;
  if (row && on) kept.current.set(now, { row, used: ++turn.current });
  while (kept.current.size > KEEP) kept.current.delete([...kept.current].reduce((a, b) => (b[1].used < a[1].used ? b : a))[0]);
  const shut = !tabs && <Button size="small" icon={<CloseOutlined />} onClick={onShut} data-testid="room-session-shut">收起</Button>;
  const door = home && <Link className="wm-rm-door" to={home.to} title="到「会话」页打开这一个" data-testid="room-session-open"><ExportOutlined />到会话页打开</Link>;
  return <section className="wm-box wm-rm-side" aria-label={member ? `${member.who.name}的会话` : '它的会话'} data-on={on || undefined} data-testid="room-session">
    {!tabs && <PaneEdge name="--wm-rm-share" label="它的会话占多宽" hold={before} done={onWide} data-testid="room-edge" />}
    <div className="wm-rm-windows">
      {[...kept.current].map(([key, { row: its }]) => { const shown = on && key === now; return <div key={key} className="wm-rm-window" data-on={shown || undefined}>
        <SessionPane {...desk.paneOf(its)} narrow on={shown} {...(shown && member ? { name: member.who.name, told, lead: tabs, tail: shut, door, hint: `直接跟「${member.who.name}」说`, seek: seek?.who === member.who.id ? seek : undefined } : {})} />
      </div>; })}
      {!now && <div className="wm-rm-window" data-on="">
        <header className="wm-ss-head wm-ss-slim wm-state" data-tone={member?.line.tone ?? 'plain'}>
          {tabs}
          {member && <SessionOrigin windowTitle skips={member.line.skips} row={member.line} heading={<div className="wm-ss-who"><div className="wm-ss-title"><h2 title={member.who.full ?? member.who.name}>{member.who.name}</h2></div><Sign text={member.line.sign} tone={member.line.tone} quiet={member.line.quiet} state={member.line.state} /></div>}>{member.line.rest}</SessionOrigin>}
          <div className="wm-ss-tools">{shut}</div>
        </header>
        <div className="wm-ss-pad" data-testid="room-session-none"><p className="wm-ss-quiet">{whyNone(member)}</p></div>
      </div>}
    </div>
  </section>;
}

/** 点了会话里写着的文件：打开在左边，盖着房间清单和房里的话，它的会话还在原处、一样宽；关了，房里的话还停在刚才看的地方 */
export function RoomFile() {
  const { file, setFile, row, hold, openHands } = useDesk(), stay = () => hold.current();
  return row && file?.row === row.key ? <FilePane node={row.node} session={row.id} folder={row.folder} file={file} onOpen={(use) => openHands(row, use)} hold={stay} onClose={() => { stay(); setFile(null); }} /> : null;
}

/** 看不到它的会话，为什么、几时就有 */
function whyNone(member: Member | undefined): string {
  if (!member) return '正在看他们各在哪台上…';
  if (member.mute) return '它还没报上来自己是哪个会话，所以在这里看不到它在做什么。那台换上新版，这里自己就有，不用你做什么。';
  return member.home ? '正在取它的会话…' : member.no ?? '';
}
