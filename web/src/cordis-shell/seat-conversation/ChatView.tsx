/**
 * 对话窗里的消息列表（#1107 D2 的过渡做法：上游画气泡的 `ui-chat` 要再带十几个包，这里只画文字）。
 * 每句话写明谁说的、什么时候；系统塞给会话的提示折成一行。判断都在 web/src/sessions-view.ts。
 * 画在上游自己的 React 根里，拿不到 antd 的主题，所以只用站里的样式。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { noImage, tables } from '../../components/markdown.tsx';
import { safeLink } from '../../bench-blocks/blocks-view.ts';
import { chatItems, clock, inlineOnly, longText, type Said } from '../../sessions-view.ts';
import type { PlainChatSnapshot } from './plain-text-nodes.ts';
import type { SeatSnapshot, SentMessage } from './sessions.ts';

export interface ChatViewProps {
  useChat: <T>(select: (s: PlainChatSnapshot | undefined) => T) => T;
  useSession: <T>(select: (s: SeatSnapshot) => T) => T;
  useSent: <T>(select: (s: readonly SentMessage[]) => T) => T;
  loadOlder: () => void;
  refresh: () => void;
  /** 写在它说的话上面的名字 */
  name: string;
  /** 页面自己定时重读，不用给「刷新」 */
  live: boolean;
}

const INLINE = ['p', 'strong', 'em', 'del', 'code', 'a', 'img', 'br'];

/** 智能体写的话：照 Markdown 画。节点把换行压掉了的只认行内写法 */
const Written = memo(function Written({ text }: { text: string }) {
  return <Markdown remarkPlugins={[tables]} {...(inlineOnly(text) ? { allowedElements: INLINE, unwrapDisallowed: true } : {})} components={{
    // 只有完整的网址能点；写成那台机器上文件路径的，点了也到不了，照原样写出来
    a: ({ href, children }) => {
      const link = safeLink(href);
      return link ? <a href={link.href} target="_blank" rel="noopener noreferrer">{children}</a> : <span title={href}>{children}</span>;
    },
    img: noImage,
  }}>{text}</Markdown>;
});

/** 人和别的智能体发来的话：照原样写。长的先收起来，免得一段定时提醒占满一屏 */
function Sent({ text, onOpen }: { text: string; onOpen: () => void }) {
  const long = longText(text);
  const [open, setOpen] = useState(false);
  return <>
    <div className={long && !open ? 'wm-chat-text wm-chat-clamp' : 'wm-chat-text'}>{text}</div>
    {long && <button type="button" className="wm-chat-link" aria-expanded={open} data-testid="seat-conversation-more"
      onClick={() => { setOpen(!open); onOpen(); }}>{open ? '收起' : '展开'}</button>}
  </>;
}

const One = memo(function One({ item, again, onOpen }: { item: Said; /** 和上一句是同一个说的，名字不再写一遍 */ again: boolean; onOpen: () => void }) {
  return <li data-testid="seat-conversation-message" data-role={item.role}>
    <div className="wm-chat-by">
      {!again && <strong title={item.origin} data-testid="seat-conversation-who">{item.who}</strong>}
      {item.time !== undefined && <time dateTime={new Date(item.time).toISOString()} title={new Date(item.time).toLocaleString()}>{clock(item.time)}</time>}
    </div>
    {item.role === 'user' ? <Sent text={item.text} onOpen={onOpen} /> : <div className="wm-kn-body wm-chat-text"><Written text={item.text} /></div>}
  </li>;
});

export default function ChatView({ useChat, useSession, useSent, loadOlder, refresh, name, live }: ChatViewProps) {
  const nodes = useChat((s) => s?.nodes);
  const hasMore = useSession((s) => s.hasMore);
  const loading = useSession((s) => s.loadingOlder || s.openState === 'loading');
  const problem = useSession((s) => s.openError?.message);
  /** 上一次发送没成。上游自己只弹一下就没了，「请先刷新确认」这种话得留着 */
  const unsent = useSession((s) => s.promptError?.error.message);
  const sent = useSent((s) => s);
  const items = useMemo(() => chatItems((nodes ?? []).map((node) => {
    const user = node.kind === 'user';
    const parts = (user ? node.data.content : node.data.blocks) as { text: string }[];
    return { key: node.key, role: user ? 'user' : 'assistant', text: parts.map((p) => p.text).join(''), time: node.data.time as number };
  }), name), [nodes, name]);

  const box = useRef<HTMLDivElement>(null);
  const scroller = () => box.current?.closest<HTMLElement>('[data-conversation-scroll]') ?? null;
  /** bottom：人停在最下面，来了新的就跟着走；fromEnd：点「更早」那一刻离底多远，接上以后还停在原处 */
  const at = useRef<{ first?: string; bottom: boolean; fromEnd: number | null; sent: number }>({ bottom: true, fromEnd: null, sent: 0 });
  /** 不在最下面：给一个「回到最新」 */
  const [away, setAway] = useState(false);
  const measure = useCallback(() => {
    const s = scroller();
    if (!s) return;
    at.current.bottom = s.scrollHeight - s.scrollTop - s.clientHeight < 40;
    setAway(!at.current.bottom);
  }, []);
  useEffect(() => {
    const s = scroller(), typing = s?.querySelector<HTMLElement>('[data-composer-seat]');
    s?.addEventListener('scroll', measure, { passive: true });
    // 输入框变高会盖住最后一句：人在最下面就跟着让开；「回到最新」也照它的高度浮在上面
    const grown = new ResizeObserver(() => {
      box.current?.style.setProperty('--wm-chat-seat', `${typing?.offsetHeight ?? 0}px`);
      if (s && at.current.bottom) s.scrollTop = s.scrollHeight;
    });
    if (typing) grown.observe(typing);
    return () => { s?.removeEventListener('scroll', measure); grown.disconnect(); };
  }, [measure]);
  useLayoutEffect(() => {
    const s = scroller(), was = at.current, first = items[0]?.key, said = sent.at(-1)?.id ?? 0;
    // 自己刚说了一句：不管停在哪，回到最下面看它
    if (said > was.sent) { was.sent = said; was.bottom = true; }
    if (s && was.fromEnd !== null && first !== was.first) s.scrollTop = s.scrollHeight - was.fromEnd;
    else if (s && (was.bottom || was.first === undefined)) s.scrollTop = s.scrollHeight;
    if (first !== was.first) was.fromEnd = null;
    was.first = first;
  }, [items, sent]);
  const older = () => {
    const s = scroller();
    at.current.fromEnd = s ? s.scrollHeight - s.scrollTop : null;
    loadOlder();
  };
  const latest = () => { const s = scroller(); if (s) s.scrollTop = s.scrollHeight; };

  return <div ref={box} className="wm-chat">
    {(hasMore || !live) && <div className="wm-chat-top">
      {hasMore && <button type="button" data-testid="seat-conversation-older" disabled={loading} onClick={older}>更早的消息</button>}
      {!live && <button type="button" data-testid="seat-conversation-refresh" disabled={loading} onClick={refresh}>刷新</button>}
    </div>}
    <ol data-testid="seat-conversation-messages" aria-label="会话内容">
      {items.map((item, i) => {
        if (item.kind === 'notes') return <li key={item.key} className="wm-chat-notes" data-testid="seat-conversation-notes">
          <details onToggle={measure}><summary>{item.label}</summary>{item.notes.map((n) => <pre key={n.key}>{n.text}</pre>)}</details>
        </li>;
        const last = items[i - 1];
        return <One key={item.key} item={item} again={last?.kind === 'said' && last.who === item.who && last.role === item.role} onOpen={measure} />;
      })}
    </ol>
    {sent.length > 0 && <ul className="wm-chat-sent" data-testid="seat-conversation-sent" role="status" aria-label="刚发出去、会话里还没出现的">
      {sent.map((m) => <li key={m.id} data-testid="seat-conversation-sent-item"><span className="wm-chat-by">{m.receipt}</span><div className="wm-chat-text">{m.text}</div></li>)}
    </ul>}
    {problem && <div role="alert" className="wm-chat-problem" data-testid="seat-conversation-error">{problem}</div>}
    {unsent && <div role="alert" className="wm-chat-problem" data-testid="seat-conversation-send-error">{unsent}</div>}
    {away && <button type="button" className="wm-chat-latest" data-testid="seat-conversation-latest" onClick={latest}>回到最新</button>}
  </div>;
}
