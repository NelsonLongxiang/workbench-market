import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Radio, Space } from 'antd';
import { useDialog } from '../../cordis-shell/ShellContext';
import { useConversation } from '../../cordis-shell/use-conversation';
import type { ConversationStopParams } from '../../cordis-shell/dialogs/dsh-conversation-stop.dialog';
import type { SeatTarget } from '../../seat-session';

/**
 * #1107 D2 第一片：席位会话走 DSH 装载链的抽屉，和自研的 SeatSessionDrawer 并存。
 * 开关只在本机浏览器：localStorage['wm.conversation.dsh'] = '1'。缺省关。
 * 里面是 DSH 的对话组件，数据走现有的席位会话接口。没有推送：看新消息点「刷新」。
 */
const FLAG = 'wm.conversation.dsh';

export function dshConversationOn(): boolean {
  try { return window.localStorage.getItem(FLAG) === '1'; } catch { return false; }
}

export default function DshConversationDrawer({ target, name, onClose }: { target: SeatTarget; name: string; onClose: () => void }) {
  return (
    <Drawer open title={name + ' · 席位会话（试验界面）'} onClose={onClose} width="min(100vw, 600px)">
      <ConversationHost target={target} />
    </Drawer>
  );
}

function ConversationHost({ target }: { target: SeatTarget }) {
  const { host, team, seat, seat_id } = target;
  const key = [host, team, seat, seat_id].join('\n');
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close, key]);
  const box = useRef<HTMLDivElement>(null);
  const { conversation, problem } = useConversation(box, key, (dsh, container) => dsh.mountSeatConversation(container, target));
  const [stopping, setStopping] = useState(false);
  const [reading, setReading] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  /** 换了席位，上一个席位迟到的结果不显示 */
  const turn = useRef(0);
  /** 回车是排队还是发给当前轮；每次打开从排队起 */
  const [mode, setMode] = useState<'queue' | 'steer'>('queue');
  useEffect(() => {
    turn.current += 1;
    setStopping(false); setOutcome(null); setMode('queue');
  }, [key]);
  async function refresh() {
    setReading(true);
    try { await conversation?.refresh(); } finally { setReading(false); }
  }
  async function confirmStop() {
    if (!conversation || stopping) return;
    const mine = turn.current;
    setStopping(true); setOutcome(null);
    const result = await conversation.stop();
    if (mine !== turn.current) return;
    setStopping(false); setOutcome(result);
  }
  return (
    <div data-testid="conversation-host" className="wm-dsh-conversation">
      <div data-testid="conversation-seat" data-seat-id={seat_id}>席位 {seat}</div>
      {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
      {!conversation && !problem && <div role="status" data-testid="conversation-loading">正在加载对话界面…（第一次打开要下载一会儿）</div>}
      <Space>
        <Button size="small" disabled={!conversation || reading} data-testid="seat-conversation-refresh" onClick={() => void refresh()}>刷新</Button>
        <Button size="small" danger disabled={!conversation || stopping} data-testid="conversation-stop"
          onClick={() => show({ confirm: confirmStop })}>停止当前轮</Button>
      </Space>
      {outcome && <Alert showIcon type={outcome.ok ? 'success' : 'warning'} message={outcome.text} data-testid="conversation-action-result" />}
      <div ref={box} />
      <div>
        <span>回车发送时：</span>
        <Radio.Group size="small" optionType="button" value={mode} data-testid="conversation-send-mode"
          options={[{ value: 'queue', label: '加入队列' }, { value: 'steer', label: '发给当前轮' }]}
          onChange={(e) => { const next = e.target.value as 'queue' | 'steer'; setMode(next); conversation?.setSendMode(next); }} />
      </div>
    </div>
  );
}
