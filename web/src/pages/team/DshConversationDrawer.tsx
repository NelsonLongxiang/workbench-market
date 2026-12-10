import { useEffect, useRef, useState } from 'react';
import { Alert, Drawer } from 'antd';
import type { SeatTarget } from '../../seat-session';

/**
 * #1107 D2 第一片：席位会话走 DSH 装载链的抽屉，和自研的 SeatSessionDrawer 并存。
 * 开关只在本机浏览器：localStorage['wm.conversation.dsh'] = '1'。缺省关。
 * 现在里面只有装载链的占位视图：会话内容和输入框要等 ui-conversation 接上。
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
  const box = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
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
    void (async () => {
      try {
        const { mountConversationReady } = await import('../../cordis-shell/conversation-host.ts');
        if (gone) return;
        const mounted = await mountConversationReady(container, { host, team, seat, seat_id });
        if (gone) { release(mounted.dispose); return; }
        mounted.setPlaceholder('对话界面已装载。会话内容和输入框还没接上。');
        dispose = mounted.dispose;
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
  return (
    <div data-testid="conversation-host">
      <div data-testid="conversation-seat" data-seat-id={seat_id}>席位 {seat}</div>
      {problem && <Alert showIcon type="warning" message={problem} data-testid="conversation-problem" />}
      <div ref={box} />
    </div>
  );
}
