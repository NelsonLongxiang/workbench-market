import { useEffect, useRef, useState, type RefObject } from 'react';
import type { MountedConversation } from './conversation-host.ts';

type Host = typeof import('./conversation-host.ts');

/**
 * 把一个会话的对话界面装进页面里的一个盒子：每个会话一份独立的 Cordis 上下文，换会话（key 变了）或关掉就整份拆掉。
 * DSH 的代码到这里才加载。装好、第一页读回来之前 conversation 是 null。
 */
export function useConversation(box: RefObject<HTMLElement>, key: string, mount: (host: Host, container: HTMLElement) => Promise<MountedConversation>): { conversation: MountedConversation | null; problem: string } {
  const [state, setState] = useState<{ conversation: MountedConversation | null; problem: string }>({ conversation: null, problem: '' });
  const latest = useRef(mount);
  latest.current = mount;
  useEffect(() => {
    const parent = box.current;
    if (!parent) return;
    // 每次装载用一个新节点：上一份还没拆完时，两个 React 根不会抢同一个容器
    const container = parent.appendChild(document.createElement('div'));
    let gone = false;
    let dispose: (() => Promise<void>) | null = null;
    // 拆的时候让开当前这一轮 React 提交：里面是另一个 React 根，不能在外层提交中途同步卸掉它
    const release = (d: () => Promise<void>) => setTimeout(() => { void d().finally(() => container.remove()); }, 0);
    setState({ conversation: null, problem: '' });
    void (async () => {
      try {
        const host = await import('./conversation-host.ts');
        if (gone) return;
        const conversation = await latest.current(host, container);
        if (gone) { release(conversation.dispose); return; }
        dispose = conversation.dispose;
        setState({ conversation, problem: '' });
      } catch (e) {
        if (!gone) setState({ conversation: null, problem: '对话界面装载失败：' + (e instanceof Error ? e.message : String(e)) });
      }
    })();
    return () => {
      gone = true;
      if (dispose) release(dispose);
      else container.remove();
    };
  }, [box, key]);
  return state;
}
