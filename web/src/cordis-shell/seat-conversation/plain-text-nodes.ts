/**
 * #1107 D2 适配层 · 过渡做法：两种纯文本消息节点。
 *
 * 上游把会话事件画成气泡的节点定义在 `ui-chat` 里，引它要再带十几个包，这一片不引。这里只登记用户消息和
 * 回复两种，**节点名、目标名和数据形状照 `ui-chat`**（`input-message` / `assistant-step`，目标 `chat`），
 * 以后换成整包时删掉这个文件即可。
 */
import type { SeatSessionEvent } from './events.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- 上游的节点上下文类型不引进来（见 events.ts 开头） */
type Context = any;
type Match = { readonly event: SeatSessionEvent };

export interface PlainChatNode {
  readonly key: string;
  readonly kind: 'user' | 'assistant-step';
  readonly id: string;
  readonly target: 'chat';
  readonly anchorSeq: number;
  readonly location: unknown;
  readonly visibility: 'visible';
  readonly groupTree: undefined;
  readonly data: any;
}

function chatNode(context: Context, kind: PlainChatNode['kind'], anchorSeq: number, data: unknown): PlainChatNode {
  const location = context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' };
  return { key: context.key, kind, id: context.id, target: 'chat', anchorSeq, location, visibility: 'visible', groupTree: undefined, data };
}

export const userMessageDefinition = {
  kind: 'input-message',
  target: 'chat',
  match: (event: SeatSessionEvent) => (event.type === 'user/message' && event.surfaceOp === 'append'
    ? { id: String(event.data.id), role: 'start' as const }
    : null),
  start: (_context: Context, { event }: Match) => ({
    kind: 'user', messageId: event.data.id, seq: event.seq, time: event.time, content: event.data.content, source: event.data.source,
  }),
  update: (context: Context) => context.state,
  buildViewNode: (context: Context) => (context.state === undefined ? null : chatNode(context, 'user', context.state.seq, context.state)),
};

export const assistantStepDefinition = {
  kind: 'assistant-step',
  target: 'chat',
  match: (event: SeatSessionEvent) => {
    const id = `${event.data.turn}:${event.data.step}`;
    if (event.type === 'step/start') return { id, role: 'start' as const };
    if (event.type === 'assistant/message' && event.surfaceOp === 'append') return { id, role: 'update' as const };
    return null;
  },
  start: (_context: Context, { event }: Match) => ({ turn: event.data.turn, step: event.data.step, message: undefined as SeatSessionEvent | undefined }),
  update: (context: Context, { event }: Match) => (event.type === 'assistant/message' ? { ...context.state, message: event } : context.state),
  buildViewNode: (context: Context) => {
    // 每条记录都开一步，但只有回复那一步有内容；用户消息那一步不出节点
    const event: SeatSessionEvent | undefined = context.state?.message;
    if (!event) return null;
    const { turn, step } = context.state;
    const message = event.data.message as { id: string; content: ReadonlyArray<{ type: string; text: string }> };
    const blocks = message.content.map((part) => ({ kind: 'text' as const, text: part.text }));
    const finalNode = { kind: 'assistant' as const, seq: event.seq, messageId: message.id, time: event.time, turn, step, blocks };
    return chatNode(context, 'assistant-step', event.seq, { status: 'settled', turn, step, blocks, time: event.time, finalNode });
  },
};

export interface PlainChatSnapshot { readonly nodes: readonly PlainChatNode[] }
const EMPTY: PlainChatSnapshot = { nodes: [] };

export const plainChatView = {
  target: 'chat',
  create() {
    const byKey = new Map<string, PlainChatNode>();
    const snapshot = (): PlainChatSnapshot => ({ nodes: [...byKey.values()].sort((a, b) => a.anchorSeq - b.anchorSeq) });
    return {
      empty: EMPTY,
      replace({ nodes }: { nodes: readonly PlainChatNode[] }) {
        byKey.clear();
        for (const node of nodes) byKey.set(node.key, node);
        return snapshot();
      },
      apply({ upserts }: { upserts: readonly PlainChatNode[] }) {
        for (const node of upserts) byKey.set(node.key, node);
        return snapshot();
      },
    };
  },
  isActive: (snapshot: PlainChatSnapshot) => snapshot.nodes.length > 0,
};

/** 登记到对话组件上；返回撤销函数 */
export function registerPlainTextNodes(uiConversation: {
  events: { register(definition: any): () => void };
  views: { register(definition: any): () => void };
}): () => void {
  const disposers = [
    uiConversation.views.register(plainChatView),
    uiConversation.events.register(userMessageDefinition),
    uiConversation.events.register(assistantStepDefinition),
  ];
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}
