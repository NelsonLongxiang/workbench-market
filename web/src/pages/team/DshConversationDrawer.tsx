import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Radio } from 'antd';
import { useDialog } from '../../cordis-shell/ShellContext';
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

/** 每个席位装一份独立的 Cordis 上下文；换席位或关掉就整份拆掉。DSH 的代码到这里才加载。 */
function ConversationHost({ target }: { target: SeatTarget }) {
  const { host, team, seat, seat_id } = target;
  const { show, close } = useDialog<ConversationStopParams>('dsh-conversation-stop');
  useEffect(() => () => close(), [close, host, team, seat, seat_id]);
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  /** 停当前轮的动作；对话界面装好了才有 */
  const [stop, setStop] = useState<(() => Promise<{ ok: boolean; text: string }>) | null>(null);
  const [stopping, setStopping] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  /** 换了席位，上一个席位迟到的结果不显示 */
  const turn = useRef(0);
  /** 对话界面装好、第一页读回来了 */
  const [ready, setReady] = useState(false);
  /** 回车是排队还是发给当前轮；每次打开从排队起 */
  const [mode, setMode] = useState<'queue' | 'steer'>('queue');
  const apply = useRef<((mode: 'queue' | 'steer') => void) | null>(null);
  useEffect(() => {
    const parent = box.current;
    if (!parent) return;
    // 每次装载用一个新节点：上一份还没拆完时，两个 React 根不会抢同一个容器
    const container = parent.appendChild(document.createElement('div'));
    let gone = false;
    let dispose: (() => Promise<void>) | null = null;
    // 拆的时候让开当前这一轮 React 提交：里面是另一个 React 根，不能在外层提交中途同步卸掉它
    const release = (d: () => Promise<void>) => setTimeout(() => { void d().finally(() => container.remove()); }, 0);
    setProblem('');
    setStop(null); setStopping(false); setOutcome(null);
    turn.current += 1;
    setReady(false);
    setMode('queue'); apply.current = null;
    void (async () => {
      try {
        const { mountSeatConversation } = await import('../../cordis-shell/conversation-host.ts');
        if (gone) return;
        const mounted = await mountSeatConversation(container, { host, team, seat, seat_id });
        if (gone) { release(mounted.dispose); return; }
        dispose = mounted.dispose;
        setStop(() => mounted.stop);
        setReady(true);
        apply.current = mounted.setSendMode;
      } catch (e) {
        if (!gone) setProblem('对话界面装载失败：' + (e instanceof Error ? e.message : String(e)));
      }
    })();
    return () => {
      gone = true;
      if (dispose) release(dispose);
      else container.remove();
    };
  }, [host, team, seat, seat_id]);
  async function confirmStop() {
    if (!stop || stopping) return;
    const mine = turn.current;
    setStopping(true); setOutcome(null);
    const result = await stop();
    if (mine !== turn.current) return;
    setStopping(false); setOutcome(result);
  }
  return (
    <div data-testid="conversation-host" className="wm-dsh-conversation">
      <div data-testid="conversation-seat" data-seat-id={seat_id}>席位 {seat}</div>
      {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
      {!ready && !problem && <div role="status" data-testid="conversation-loading">正在加载对话界面…（第一次打开要下载一会儿）</div>}
      <Button size="small" danger disabled={!stop || stopping} data-testid="conversation-stop"
        onClick={() => show({ confirm: confirmStop })}>停止当前轮</Button>
      {outcome && <Alert showIcon type={outcome.ok ? 'success' : 'warning'} message={outcome.text} data-testid="conversation-action-result" />}
      <div ref={box} />
      <div>
        <span>回车发送时：</span>
        <Radio.Group size="small" optionType="button" value={mode} data-testid="conversation-send-mode"
          options={[{ value: 'queue', label: '加入队列' }, { value: 'steer', label: '发给当前轮' }]}
          onChange={(e) => { const next = e.target.value as 'queue' | 'steer'; setMode(next); apply.current?.(next); }} />
      </div>
    </div>
  );
}
