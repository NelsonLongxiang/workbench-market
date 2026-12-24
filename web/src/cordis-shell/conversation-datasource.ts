/**
 * #1108 第二步 S2 主体 · conversation-ready 段（一）：`ui-conversation` 的数据源适配层。
 *
 * 边界（路由 18:4xZ 指示）：本文件**不 import 任何未 vendor 的 rc.5 包**（ui-conversation、
 * client-locale、ui-layout、ui-session、ui-settings、ui-workspace、ui-context-menu、
 * api-session-controller、client-file-upload 均未到）——那些在 conversation-live 段补。
 * 这里只把市场**已有的**席位会话数据面（`web/src/seat-session.ts` + 服务端 `teams.ts` 路由）
 * 整理成 ui-conversation 将来要的「读一页 / 追加一条」两种动作的最小形状，并钉住 TODO。
 *
 * 为什么现在做：服务端能力已在（session.list/read/prompt/stop + steer/queue + 审计），
 * 前端自研 drawer 也在；等 tarball 到位时，ui-conversation 只要拿到这个适配层就能接上，
 * 不用再动服务端。
 */

import { readSeatSession, sendSeatAction, type SeatAction, type SeatTarget, type SessionPage, type SessionResult } from '../seat-session.ts';

/** ui-conversation 需要的消息形状（TODO(conversation-live)：与 rc.5 包的实际 props 对齐后收紧字段名）。 */
export type ConversationMessage = {
  /** 顺序号，即服务端游标。 */
  readonly i: number;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** 毫秒；节点没给就没有 */
  readonly time?: number;
};

/** 数据源对外契约：ui-conversation 只看这两个动作（TODO(conversation-live)：包若要 streaming/stop 再扩）。 */
export interface ConversationDataSource {
  /** 从游标往前读一页（更早的方向）。 */
  readonly readPage: (before: number | undefined, signal: AbortSignal) => Promise<ConversationPage>;
  /** 插话或排队（steer/queue）。 */
  readonly send: (text: string, mode: 'steer' | 'queue', signal: AbortSignal) => Promise<SessionResult<string>>;
  /** 停掉当前会话动作。 */
  readonly stop: (signal: AbortSignal) => Promise<SessionResult<string>>;
}

export type ConversationPage = {
  readonly messages: readonly ConversationMessage[];
  readonly from: number;
  readonly to: number;
  readonly total: number;
  readonly stale: boolean;
  /** 读失败时的原因。`unavailable`＝没权限或席位没了，已经显示的内容该清掉 */
  readonly problem?: { readonly text: string; readonly unavailable: boolean };
};

const toMessages = (page: SessionPage): readonly ConversationMessage[] =>
  page.entries.map((e) => ({ i: e.i, role: e.role, text: e.text, ...(e.time === undefined ? {} : { time: e.time }) }));

/** 一个会话的读一页和说一句（席位会话、各节点的会话都是这两个动作），收成数据源 */
export interface SessionChannel {
  readonly read: (before: number | undefined, signal: AbortSignal) => Promise<SessionResult<SessionPage>>;
  readonly act: (action: SeatAction, signal: AbortSignal) => Promise<SessionResult<string>>;
}

/** 用市场现有席位会话通道造一个数据源（纯复用，无新服务端面）。 */
export const createSeatConversationDataSource = (target: SeatTarget): ConversationDataSource => conversationDataSource({
  read: (before, signal) => readSeatSession(target, before, signal),
  act: (action, signal) => sendSeatAction(target, action, signal),
});

export function conversationDataSource(channel: SessionChannel): ConversationDataSource {
  return {
    readPage: async (before, signal) => {
      // 不 ok 时把问题归一成空页 + stale（渲染层据 stale 显问题，同自研 drawer 的做法）
      const result = await channel.read(before, signal);
      if (!result.ok) return { messages: [], from: 0, to: 0, total: 0, stale: true, problem: { text: result.text, unavailable: result.unavailable } };
      const page = result.data;
      return { messages: toMessages(page), from: page.from, to: page.to, total: page.total, stale: page.stale };
    },
    send: (text, mode, signal) => channel.act({ action: mode, text }, signal),
    stop: (signal) => channel.act({ action: 'stop' }, signal),
  };
}

// TODO(conversation-live)：等 rc.5 tarball 到位后——
// 1. import ui-conversation 的 composer/queue 组件时核对本契约与包实际 props 的差异；
// 2. 「属主代输入」标识由服务端补（teams.ts 透传），本层不动；
// 3. stop 在 ui-conversation 里可能对应包内动作，接上后核语义（自研 stop 是服务端 session.stop）。
