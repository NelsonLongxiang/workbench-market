/**
 * #1107 D2 适配层 · 数据：市场的席位会话读页 → DSH 对话组件认的会话事件。
 *
 * 市场的接口只给 user / assistant 两种纯文本。每条记录合成一轮：turn/start、step/start、消息、step/end、turn/end。
 * 谁说的、哪些是系统自己塞的提示，由 web/src/sessions-view.ts 的 `chatItems` 认；连着的几条提示合成一条。
 * 轮号和序号只由记录的游标 `i` 决定，所以把更早的一页接到前面时不会和已有的撞号。
 * 事件形状照 `dsh-v0.2.2-rc.5` 的 `SessionEventMap`；上游包的类型不引进来（`api-session-controller` 会带进 DSH 运行时）。
 */
import type { ConversationMessage } from '../conversation-datasource.ts';
import { chatItems } from '../../sessions-view.ts';

export interface SeatSessionEvent {
  readonly type: string;
  readonly seq: number;
  /** 节点没给时间就没有，那一条不写几点 */
  readonly time?: number;
  readonly data: Record<string, unknown>;
  readonly surfaceOp?: 'append';
}
export interface SeatEventEntry { readonly type: 'event'; readonly event: SeatSessionEvent }

export interface SeatEventWindow {
  readonly entries: readonly SeatEventEntry[];
  readonly hasMore: boolean;
  readonly revision: number;
  readonly change: { readonly kind: 'replace' | 'prepend' | 'append'; readonly entries: readonly SeatEventEntry[] };
}

/** 一条记录占的序号段：第 i 条用 (i*SPAN, (i+1)*SPAN] */
export const SEQ_SPAN = 8;
/** 节点没给时间的回复，编号末尾带这个。消息列表会把没有时间的回复写成 1970 年，凭它把那几个字收掉（ChatParts.tsx 的 Untimed） */
export const UNTIMED = ':untimed';

/** 一页记录 → 事件。`sentAs`：第几条是这个页面刚发出去的哪一句，消息列表凭它把「还没到」的那一条换成这一条 */
export const pageEvents = (sessionId: string, messages: readonly ConversationMessage[], sentAs: ReadonlyMap<number, string>): SeatEventEntry[] =>
  chatItems(messages.map(({ i, role, text, time }) => ({ key: String(i), role, text, time }))).flatMap((item) => {
    const i = Number(item.key);
    // 不是人说的：消息列表折成一行「系统提示 · N 条」，点开看原文
    if (item.kind === 'notes') return record(sessionId, i, item.notes[0].time, 'user', item.notes.map((n) => n.text).join('\n\n'), { kind: `${item.notes.length} 条` });
    return item.role === 'user'
      ? record(sessionId, i, item.time, 'user', item.text, { kind: 'user', who: item.who, origin: item.origin, rpcId: sentAs.get(i) })
      // 上游按来源分段，要有后两样；市场不知道是哪个模型
      : record(sessionId, i, item.time, 'assistant', item.text, { kind: 'model', provider: '', model: '' });
  });

function record(sessionId: string, i: number, time: number | undefined, role: ConversationMessage['role'], text: string, source: Record<string, unknown>): SeatEventEntry[] {
  const turn = i + 1;
  const step = 1;
  const message = { id: `${sessionId}:${i}${time === undefined ? UNTIMED : ''}`, role, content: [{ type: 'text', text }], source };
  const at = (k: number, type: string, data: Record<string, unknown>, surface = false): SeatEventEntry =>
    ({ type: 'event', event: { type, seq: i * SEQ_SPAN + k, time, data, ...(surface ? { surfaceOp: 'append' as const } : {}) } });
  return [
    at(1, 'turn/start', { turn }),
    at(2, 'step/start', { turn, step }),
    role === 'user' ? at(3, 'user/message', message, true) : at(3, 'assistant/message', { turn, step, message, stream: [] }, true),
    at(4, 'step/end', { turn, step }),
    at(5, 'turn/end', { turn, reason: { kind: 'completed' } }),
  ];
}

/** 对话组件读事件的地方（上游的 `SessionEventSource`）：整窗替换＝重新读，往前接＝读更早页，往后接＝多出来的几条 */
export class SeatEventSource {
  private readonly listeners = new Set<() => void>();
  private snapshot: SeatEventWindow = { entries: [], hasMore: false, revision: 0, change: { kind: 'replace', entries: [] } };

  getSnapshot = (): SeatEventWindow => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  replace(entries: readonly SeatEventEntry[], hasMore: boolean): void {
    this.publish(entries, hasMore, { kind: 'replace', entries });
  }

  prepend(entries: readonly SeatEventEntry[], hasMore: boolean): void {
    this.publish([...entries, ...this.snapshot.entries], hasMore, { kind: 'prepend', entries });
  }

  append(entries: readonly SeatEventEntry[]): void {
    this.publish([...this.snapshot.entries, ...entries], this.snapshot.hasMore, { kind: 'append', entries });
  }

  private publish(entries: readonly SeatEventEntry[], hasMore: boolean, change: SeatEventWindow['change']): void {
    this.snapshot = { entries, hasMore, revision: this.snapshot.revision + 1, change };
    for (const listener of [...this.listeners]) listener();
  }
}
