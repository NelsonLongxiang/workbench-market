/**
 * #1107 D2 适配层 · 数据：市场的席位会话读页 → DSH 对话组件认的会话事件。
 *
 * 市场的接口只给 user / assistant 两种纯文本。每条记录合成一轮：turn/start、step/start、消息、step/end、turn/end。
 * 轮号和序号只由记录的游标 `i` 决定，所以把更早的一页接到前面时不会和已有的撞号。
 * 事件形状照 `dsh-v0.2.2-rc.5` 的 `SessionEventMap`；上游包的类型不引进来（`api-session-controller` 会带进 DSH 运行时）。
 */
import type { ConversationMessage } from '../conversation-datasource.ts';

export interface SeatSessionEvent {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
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

export function entryEvents(sessionId: string, entry: ConversationMessage): SeatEventEntry[] {
  const turn = entry.i + 1;
  const step = 1;
  // 节点不一定给时间，没有就给 0
  const time = entry.time ?? 0;
  const id = `${sessionId}:${entry.i}`;
  const content = [{ type: 'text', text: entry.text }];
  const at = (k: number, type: string, data: Record<string, unknown>, surface = false): SeatEventEntry =>
    ({ type: 'event', event: { type, seq: entry.i * SEQ_SPAN + k, time, data, ...(surface ? { surfaceOp: 'append' as const } : {}) } });
  const message = entry.role === 'user'
    ? at(3, 'user/message', { id, role: 'user', content, source: { kind: 'user' } }, true)
    : at(3, 'assistant/message', { turn, step, message: { id, role: 'assistant', content, source: { kind: 'model' } }, stream: [] }, true);
  return [
    at(1, 'turn/start', { turn }),
    at(2, 'step/start', { turn, step }),
    message,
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
