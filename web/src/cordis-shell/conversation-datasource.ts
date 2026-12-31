/**
 * 对话界面的数据源：一个会话的「读一页、说一句、停当前轮」。席位会话（/api/teams/seat-session）和各节点的会话（/api/node-sessions）都是这三样。
 * 读到的事件怎么画，在 seat-conversation/ 里；这里不引 DSH 的包，也不留任何内容。
 */
import { readSeatSession, sendSeatAction, type PageAsk, type RecallResult, type SaidWith, type SeatAction, type SeatTarget, type SessionPage, type SessionResult } from '../seat-session.ts';
import type { Put } from '../node-session.ts';
import type { UploadedSessionImage } from '../session-images.ts';

/** 读到的一页；problem 是没读成的原因，这时候一件事都没有。`unavailable`＝没权限或会话没了，已经显示的内容该清掉 */
export type ConversationPage = SessionPage & { problem?: { text: string; unavailable: boolean } };

/** 送出去还要等他在那台电脑上点「允许」的。confirm：写出要对的短码，null 是不用等了；stop：他说不等了 */
export interface Waits { readonly confirm: (code: string | null) => void; readonly stop: AbortSignal }

export interface ConversationDataSource {
  /** 两边说的话都要是全文：一页里没给全的，按段接着读（whole-words.ts）。只有「会话」页有，席位会话照旧只看开头 */
  readonly whole?: true;
  /** 不给 before 就是最新的一页 */
  readonly readPage: (ask: PageAsk, signal: AbortSignal) => Promise<ConversationPage>;
  /** 插话或排队。hand：他本人亲手发的才带；requestId：本次发话编号（便于与节点 queued 对账）；images：已传到节点的图号 */
  readonly send: (text: string, mode: 'steer' | 'queue', signal: AbortSignal, hand?: SaidWith, waits?: Waits, requestId?: string, images?: readonly string[]) => Promise<SessionResult<string>>;
  /** 上传单张图片给节点，返回节点图号 */
  readonly uploadImage?: (file: File, signal: AbortSignal, requestId: string) => Promise<SessionResult<UploadedSessionImage>>;
  /** 停当前轮 */
  readonly stop: (signal: AbortSignal) => Promise<SessionResult<string>>;
  /** 撤回排着（或没送进去）的那一句；said 是发那句时的 request_id，requestId 用于 503/断线时同号重试 */
  readonly recall?: (said: string, signal: AbortSignal, hand?: SaidWith, waits?: Waits, requestId?: string) => Promise<RecallResult>;
  /** 市场没有自动送的那一句，他点了「还要」 */
  readonly deliver?: (said: string, signal: AbortSignal, hand: SaidWith, waits?: Waits) => Promise<SessionResult<Put>>;
}

/** 一个会话的读一页和办一件事，收成数据源 */
export interface SessionChannel {
  readonly read: (ask: PageAsk, signal: AbortSignal) => Promise<SessionResult<SessionPage>>;
  /** last：这一页要关了，照样送出去 */
  readonly act: (action: SeatAction, signal: AbortSignal, waits?: Waits, last?: boolean) => Promise<SessionResult<string>>;
  readonly uploadImage?: (file: File, signal: AbortSignal, requestId: string) => Promise<SessionResult<UploadedSessionImage>>;
  readonly recall?: (said: string, signal: AbortSignal, hand?: SaidWith, waits?: Waits, requestId?: string) => Promise<RecallResult>;
  readonly deliver?: (said: string, signal: AbortSignal, hand: SaidWith, waits?: Waits) => Promise<SessionResult<Put>>;
}

export const createSeatConversationDataSource = (target: SeatTarget): ConversationDataSource => conversationDataSource({
  read: (ask, signal) => readSeatSession(target, ask, signal),
  act: (action, signal) => sendSeatAction(target, action, signal),
});

export function conversationDataSource(channel: SessionChannel): ConversationDataSource {
  return {
    readPage: async (ask, signal) => {
      const result = await channel.read(ask, signal);
      return result.ok ? result.data : { events: [], problem: { text: result.text, unavailable: result.unavailable } };
    },
    send: (text, mode, signal, hand, waits, requestId, images) => channel.act({ action: mode, text, ...(images?.length ? { images } : {}), ...(requestId ? { requestId } : {}), ...hand }, signal, waits),
    ...(channel.uploadImage ? { uploadImage: (file, signal, requestId) => channel.uploadImage!(file, signal, requestId) } : {}),
    stop: (signal) => channel.act({ action: 'stop' }, signal),
    ...(channel.recall ? { recall: (said, signal, hand, waits, requestId) => channel.recall!(said, signal, hand, waits, requestId) } : {}),
    ...(channel.deliver ? { deliver: (said, signal, hand, waits) => channel.deliver!(said, signal, hand, waits) } : {}),
  };
}
