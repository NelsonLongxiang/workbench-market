import { useEffect, useRef, useState, type RefObject } from 'react';
import type { MountedConversation } from './conversation-host.ts';

type Host = typeof import('./conversation-host.ts');

/**
 * 把 DSH 的一块界面装进页面里的一个盒子：一份独立的 Cordis 上下文，key 变了或关掉就整份拆掉。key 是空的，先不装。
 * DSH 的代码在 mount 里才加载，加载完先看还要不要（gone）。装好之前 mounted 是 null，没装上的写在 failed 里。
 */
export function useMounted<T extends { dispose: () => Promise<void> }>(box: RefObject<HTMLElement>, key: string, mount: (container: HTMLElement, gone: AbortSignal) => Promise<T>): { mounted: T | null; failed?: Error } {
  const [state, setState] = useState<{ mounted: T | null; failed?: Error }>({ mounted: null });
  const latest = useRef(mount);
  latest.current = mount;
  useEffect(() => {
    const parent = box.current;
    if (!parent || !key) return;
    // 每次装载用一个新节点：上一份还没拆完时，两个 React 根不会抢同一个容器
    const container = parent.appendChild(document.createElement('div')), gone = new AbortController();
    let ready: T | null = null;
    // 拆的时候让开当前这一轮 React 提交：里面是另一个 React 根，不能在外层提交中途同步卸掉它
    const release = (it: T) => setTimeout(() => { void it.dispose().finally(() => container.remove()); }, 0);
    setState({ mounted: null });
    void (async () => {
      try {
        const mounted = await latest.current(container, gone.signal);
        if (gone.signal.aborted) { release(mounted); return; }
        ready = mounted;
        setState({ mounted });
      } catch (e) {
        if (!gone.signal.aborted) setState({ mounted: null, failed: e instanceof Error ? e : new Error(String(e)) });
      }
    })();
    return () => {
      gone.abort();
      if (ready) release(ready);
      else container.remove();
    };
  }, [box, key]);
  return state;
}

/** 先把对话界面要的几个包取来装好，等定下来看哪个会话，直接画。取不到的不管：真打开的时候再取一次，那时候才说 */
export const prepareConversation = () => { void import('./conversation-host.ts').then((host) => host.prepare()).catch(() => {}); };

/** 把一个会话的对话界面装进去：每个会话一份。装好、第一页读回来之前 conversation 是 null */
export function useConversation(box: RefObject<HTMLElement>, key: string, mount: (host: Host, container: HTMLElement) => Promise<MountedConversation>): { conversation: MountedConversation | null; problem: string } {
  const { mounted, failed } = useMounted(box, key, async (container, gone) => {
    const host = await import('./conversation-host.ts');
    gone.throwIfAborted();
    return mount(host, container);
  });
  return { conversation: mounted, problem: failed ? '对话界面装载失败：' + failed.message : '' };
}
