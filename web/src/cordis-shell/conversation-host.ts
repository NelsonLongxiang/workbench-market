/**
 * #1107 D2：席位会话的 DSH 对话界面宿主。给一个容器和一个席位，装一份独立的 Cordis 上下文：
 *
 * - 上游原样的 `ui-renderer`、`client-locale`、`ui-session`、`ui-context-menu`、`ui-conversation`；
 * - 它们要的其它服务由市场给：`sessions` 是 seat-conversation/sessions.ts（接现有席位会话接口），
 *   远程通道、配置、文件上传、工作区这些没有对应物的给空实现；
 * - 一个只声明 `main` 插槽的最小外框（上游的整套应用框架不引）；
 * - 消息气泡是 seat-conversation/plain-text-nodes.ts 的过渡做法。
 *
 * 换席位＝dispose 后按新席位再装一次。只由页面按需 import：这个文件往下的依赖都不进首屏。
 */
import { Context } from '@deepseek-ai/cordis';
import { createSnapshotStore, defineStore, notifySubscribers } from '@deepseek-ai/dsh-client-store';
import * as DshUiPrimitives from '@deepseek-ai/dsh-client-ui-primitives';
import Schema from '@deepseek-ai/schemastery';
import * as React from 'react';
import * as ReactDom from 'react-dom';
import * as ReactDomClient from 'react-dom/client';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import { array, boolean, enum as zodEnum, number, object, string } from 'zod';

import { createSeatConversationDataSource, type ConversationDataSource } from './conversation-datasource.ts';
import { captureDshFactory, DSH_CORDIS, DSH_UI_SLOTS, loadDshUiRenderer } from './dsh-ui-renderer-loader.ts';
import { createSeatSessions, type SeatSnapshot, type SentMessage } from './seat-conversation/sessions.ts';
import { registerPlainTextNodes, type PlainChatSnapshot } from './seat-conversation/plain-text-nodes.ts';
import type { SeatTarget } from '../seat-session.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- 上游插件之间的服务类型不引进来（api 类包会带进 DSH 运行时） */
type Plugin = { name: string; inject?: any; apply: (ctx: any) => unknown };

export interface MountedSeatConversation {
  /** 重读最新一页（现在没有推送） */
  readonly refresh: () => Promise<void>;
  /** 停掉当前轮，排队的保留。返回给人看的结果 */
  readonly stop: () => Promise<{ ok: boolean; text: string }>;
  /** 之后在输入框里回车，是排队还是发给当前轮 */
  readonly setSendMode: (mode: 'queue' | 'steer') => void;
  readonly dispose: () => Promise<void>;
}

/** 应用首屏也在用的模块只点名成员（见 dsh-ui-renderer-loader.ts）；只有这里用的给整包 */
const SHARED: Record<string, unknown> = {
  '@deepseek-ai/cordis': DSH_CORDIS,
  '@deepseek-ai/dsh-client-store': { createSnapshotStore, defineStore, notifySubscribers },
  '@deepseek-ai/dsh-client-ui-slots': DSH_UI_SLOTS,
  '@deepseek-ai/dsh-client-ui-primitives': DshUiPrimitives,
  // 上游按 CommonJS 默认导入取它：整个模块就是默认值
  '@deepseek-ai/schemastery': Schema,
  react: React,
  'react-dom': ReactDom,
  'react-dom/client': ReactDomClient,
  'react/jsx-runtime': ReactJsxRuntime,
  zod: { z: { array, boolean, enum: zodEnum, number, object, string } },
};

async function plugin(id: string, importer: () => Promise<unknown>): Promise<Plugin> {
  const factory = await captureDshFactory(id, importer);
  const exports = factory((specifier) => {
    if (!(specifier in SHARED)) throw new Error(`unexpected dependency requested by ${id}: ${specifier}`);
    return SHARED[specifier];
  }) as { inject?: unknown; apply?: Plugin['apply'] } | null;
  if (!exports || typeof exports.apply !== 'function') throw new Error(`${id}/client returned an incomplete module surface`);
  return { name: id, inject: exports.inject, apply: exports.apply };
}

const constant = <T>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} });

/** 市场没有对应物的服务：给最小的空实现，凡是会写东西的一律如实说不支持 */
function standIns() {
  const form = { ...constant({ value: undefined }), set: async () => {} };
  const refuse = async () => { throw new Error('席位会话不支持上传文件'); };
  return {
    configForms: { get: () => form, developerTools: { enabled: constant(false) } },
    remote: { $on: () => () => {} },
    remoteAccess: { source: () => constant(undefined), whenAccess: () => () => {} },
    fileUpload: { upload: refuse, uploadImage: refuse },
    uiWorkspace: { openWorkspace: () => {}, openSession: () => {} },
    // 快捷键不接管：市场页面有自己的
    shortcuts: { catalog: constant([]), describeBinding: () => ({ keys: [] }), registerFixed: () => () => {}, observeFixedInput: () => () => {} },
  };
}

/** 只声明 `main`，把对话面板放进去 */
function Frame(props: { renderSlot: (name: string, p: object, o: { entryKey: string }) => React.ReactNode }) {
  return React.createElement('div', { 'data-testid': 'seat-conversation-frame' }, props.renderSlot('main', {}, { entryKey: 'conversation' }));
}

interface ChatViewProps {
  useChat: <T>(select: (s: PlainChatSnapshot | undefined) => T) => T;
  useSession: <T>(select: (s: SeatSnapshot) => T) => T;
  useSent: <T>(select: (s: readonly SentMessage[]) => T) => T;
  loadOlder: () => void;
  refresh: () => void;
}

/** 过渡做法的消息列表：只画两种纯文本节点。上游的「读更早」和刷新在 `ui-chat` 里，这里各给一个按钮 */
function ChatView(props: ChatViewProps) {
  const nodes = props.useChat((s) => s?.nodes);
  const hasMore = props.useSession((s) => s.hasMore);
  const loading = props.useSession((s) => s.loadingOlder || s.openState === 'loading');
  const problem = props.useSession((s) => s.openError?.message);
  /** 上一次发送没成。上游自己只弹一下就没了，「请先刷新确认」这种话得留着 */
  const unsent = props.useSession((s) => s.promptError?.error.message);
  const sent = props.useSent((s) => s);
  const button = (testid: string, label: string, onClick: () => void) =>
    React.createElement('button', { type: 'button', 'data-testid': testid, disabled: loading, onClick }, label);
  return React.createElement(
    'div',
    null,
    React.createElement('div', { style: { display: 'flex', gap: 8 } },
      hasMore ? button('seat-conversation-older', '更早的消息', props.loadOlder) : null,
      button('seat-conversation-refresh', '刷新', props.refresh)),
    problem ? React.createElement('div', { role: 'alert', 'data-testid': 'seat-conversation-error' }, problem) : null,
    unsent ? React.createElement('div', { role: 'alert', 'data-testid': 'seat-conversation-send-error' }, unsent) : null,
    React.createElement(
      'ol',
      { 'data-testid': 'seat-conversation-messages', 'aria-label': '会话内容' },
      (nodes ?? []).map((node) => {
        const user = node.kind === 'user';
        const text: string = (user ? node.data.content : node.data.blocks).map((part: { text: string }) => part.text).join('');
        return React.createElement(
          'li',
          { key: node.key, 'data-testid': 'seat-conversation-message', 'data-role': user ? 'user' : 'assistant' },
          React.createElement('strong', null, user ? '用户' : '席位'),
          React.createElement('div', { style: { whiteSpace: 'pre-wrap' } }, text),
        );
      }),
    ),
    sent.length ? React.createElement('div', { 'data-testid': 'seat-conversation-sent', role: 'status' },
      React.createElement('div', null, '最近发送与事项操作'),
      React.createElement('ul', null, sent.map((m) => React.createElement('li', { key: m.id, 'data-testid': 'seat-conversation-sent-item' },
        React.createElement('strong', null, m.receipt ?? (m.how === 'queue' ? '已加入队列' : '已发给当前轮')),
        React.createElement('div', { style: { whiteSpace: 'pre-wrap' } }, m.text))))) : null,
  );
}

export async function mountSeatConversation(
  container: HTMLElement,
  target: SeatTarget,
  datasource: ConversationDataSource = createSeatConversationDataSource(target),
): Promise<MountedSeatConversation> {
  const renderer = await loadDshUiRenderer();
  const locale = await plugin('@deepseek-ai/dsh-client-locale', () => import('@deepseek-ai/dsh-client-locale/client' as string));
  const uiSession = await plugin('@deepseek-ai/dsh-client-ui-session', () => import('@deepseek-ai/dsh-client-ui-session/client' as string));
  const contextMenu = await plugin('@deepseek-ai/dsh-client-ui-context-menu', () => import('@deepseek-ai/dsh-client-ui-context-menu/client' as string));
  const conversation = await plugin('@deepseek-ai/dsh-client-ui-conversation', () => import('@deepseek-ai/dsh-client-ui-conversation/client' as string));

  const root = new Context() as any;
  const fibers: Array<{ dispose: () => Promise<void> }> = [];
  const use = async (p: Plugin) => {
    const fiber = root.plugin(p);
    fibers.push(fiber);
    await fiber.await();
  };
  let seat: ReturnType<typeof createSeatSessions<unknown>> | null = null;
  let sendMode: 'queue' | 'steer' = 'queue';
  let unmount: (() => void) | null = null;
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    unmount?.();
    seat?.dispose();
    for (const fiber of fibers.reverse()) await fiber.dispose();
  };

  try {
    await use({ name: 'wm.seat.ui-renderer', inject: [...renderer.inject], apply: renderer.apply });
    await use({
      name: 'wm.seat.services',
      apply(ctx: any) {
        for (const [name, value] of Object.entries(standIns())) ctx.provide(name, value);
        seat = createSeatSessions<unknown>({ sessionId: target.seat_id, datasource, scope: ctx, sendMode: () => sendMode });
        ctx.provide('sessions', seat.sessions);
      },
    });
    await use(locale);
    // 市场页面是中文的，不跟浏览器语言走
    await use({ name: 'wm.seat.language', inject: ['locale'], apply: (ctx: any) => { ctx.locale.setLocale('zh'); } });
    await use(uiSession);
    await use(contextMenu);
    await use(conversation);
    await use({
      name: 'wm.seat.view',
      inject: ['slots', 'uiConversation'],
      apply(ctx: any) {
        ctx.effect(() => registerPlainTextNodes(ctx.uiConversation));
        // 对话组件要知道会话属于哪个工作区：市场没有工作区，给一个只装着这个席位的
        ctx.slots.provideRoot({
          hooks: { workspaces: constant({ phase: 'ready', items: [{ workspaceId: 'wm-seat', title: target.seat, cwd: '', sessionIds: [target.seat_id] }] }) },
          keyedHooks: { workspaceAccess: () => constant(undefined) },
        });
        ctx.slots.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } }, Frame);
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'chat',
          order: 0,
          label: () => '对话',
          inject: (sessionId: string) => ({
            hooks: { chat: ctx.uiConversation.binding(sessionId).target('chat'), sent: seat!.sent },
            loadOlder: () => { void seat!.binding.session.loadOlder(); },
            refresh: () => { void seat!.refresh(); },
          }),
        }, ChatView));
      },
    });
    unmount = root.get('uiRenderer').mount(container) as () => void;
  } catch (e) {
    await dispose();
    throw e;
  }
  const refresh = () => seat!.refresh();
  const stop = async () => {
    const r = await seat!.binding.session.cancel();
    return r.ok ? { ok: true, text: r.value.text } : { ok: false, text: r.error.message };
  };
  await refresh();
  return { refresh, stop, setSendMode: (mode) => { sendMode = mode; }, dispose };
}
