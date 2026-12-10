/**
 * #1108 第二步 S2 · conversation-live 段：rc.5 ui-conversation 骨架装配（本仓席位会话数据源直供）。
 *
 * **验收分界（与 conversation-ready 段同口径，不冒充 PASS）**：
 * - node 无 DOM：单测只验「包浏览器产物服务面可调 + 引入边界 + 投影纯函数契约」；
 * - **骨架组件的真实渲染（ConversationRoot 捕获 → React 树 → 席位数据）走浏览器验收**：
 *   产物导出面不含骨架组件（只有 apply/UiConversation/registry 等服务面），
 *   骨架件由宿主 app 打包期取用，本文件按 ModuleLoader 协议捕获并以 props 直供；
 * - 该「浏览器验收」为未完成项，不得写成已通过。
 */

import React from 'react';
// ConversationRoot 骨架件不导出在 client 出口，其 src 直引会把可选宿主面（token-meter/lexical/llm-retry/
// api-workspace-controller…）的类型连锁拖进本仓 tsconfig——不引入（能不引入就不引入）。
// 运行时从包的 ModuleLoader 工厂捕获（同 ui-renderer 已验证链路），类型面本地化为消费子集。
interface ConversationRootProps {
  readonly sessionId: unknown;
  readonly useSession: (sel: (s: never) => unknown) => unknown;
  readonly useSessions: (sel: (s: never) => unknown) => unknown;
  readonly useConversation: (sel: (s: never) => unknown) => unknown;
  readonly renderSlot: (name: string, props?: unknown) => unknown;
  readonly renderFactorySlot: (name: string, props?: unknown, options?: { fallback?: React.ReactNode }) => unknown;
}
type ConversationRootComponent = React.ComponentType<ConversationRootProps>;
import { EMPTY_CONVERSATION_SNAPSHOT } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ConversationSnapshot } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionSnapshot, OpenState } from '@deepseek-ai/dsh-api-session-controller/client';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store';
import { SessionId as SessionIdOf } from '@deepseek-ai/dsh-session/types';
import type { SeatTarget } from '../seat-session.ts';
import {
  createSeatConversationDataSource,
  type ConversationDataSource,
  type ConversationMessage,
} from './conversation-datasource.ts';

type UseSesWS = <T, S>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T,
  getServerSnapshot: () => T,
  selector: (s: T) => S,
  isEqual?: (a: S, b: S) => boolean,
) => S;

type SnapshotSelectorHookLike = <S>(sel: (s: never) => S, eq?: (a: S, b: S) => boolean) => S;

async function loadCompositor(): Promise<UseSesWS> {
  const req = (await import('module')).createRequire(import.meta.url);
  const clientPath = req.resolve('@deepseek-ai/dsh-client-ui-renderer/client');
  let factory: ((require: (s: string) => unknown) => unknown) | null = null;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const fakeWin = { __ModuleLoader__: { load(entry: { id?: string; factory?: unknown }) { if (entry?.id === '@deepseek-ai/dsh-client-ui-renderer') factory = entry.factory as ((require: (s: string) => unknown) => unknown) ?? null; } } };
  (globalThis as Record<string, unknown>).window = fakeWin;
  try { await import(new URL('file://' + clientPath).href); } finally { if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window; else (globalThis as Record<string, unknown>).window = prevWin; }
  if (!factory) throw new Error('ui-renderer factory was not registered via __ModuleLoader__');
  const factoryFn = factory as (require: (s: string) => unknown) => unknown;
  const [react, reactDom, reactDomClient, jsx, slotsMod] = await Promise.all([
    import('react'), import('react-dom'), import('react-dom/client'), import('react/jsx-runtime'), import('@deepseek-ai/dsh-client-ui-slots'),
  ]);
  const exportsObj = factoryFn((spec: string) => {
    const deps: Record<string, unknown> = { react, 'react-dom': reactDom, 'react-dom/client': reactDomClient, 'react/jsx-runtime': jsx, '@deepseek-ai/dsh-client-ui-slots': slotsMod };
    if (!(spec in deps)) throw new Error('unexpected require: ' + spec);
    return deps[spec];
  }) as Record<string, unknown> | null;
  const ws = exportsObj?.useSyncExternalStoreWithSelector as UseSesWS | undefined;
  if (typeof ws !== 'function') throw new Error('ui-renderer did not export useSyncExternalStoreWithSelector');
  return ws;
}

/** 数据源状态（store 快照）：一次 readPage 的结果 + 运行标记。 */
interface DsState {
  readonly messages: readonly ConversationMessage[];
  readonly from: number;
  readonly to: number;
  readonly total: number;
  readonly stale: boolean;
  readonly running: boolean;
}

const EMPTY_DS: DsState = { messages: [], from: 0, to: 0, total: 0, stale: false, running: false };

/** datasource 状态 → DSH SessionSnapshot 的最小如实投影（只填我们真有的字段，不改语义）。 */
function sessionSnapshotOf(target: SeatTarget, s: DsState): SessionSnapshot {
  const openState: OpenState = s.stale ? 'error' : 'open';
  return {
    sessionId: SessionIdOf(target.seat_id),
    pendingSubmissions: [],
    running: s.running,
    subagent: null,
    removed: false,
    openState,
    openError: s.stale ? new RemoteError('gateway/internal', 'seat session source stale', {}) : null,
    hasMore: false,
    historyWasPartial: false,
    loadingOlder: false,
    historyLoadStatus: s.stale ? 'error' : 'idle',
    promptError: null,
    blank: s.total === 0 && !s.stale,
    lastAgentError: null,
    promptAttempted: false,
    awaitingFirstTurn: false,
  };
}

/** 本仓消息视图（v1 内容投影：header 槽空、content factory 未装配，用这个兜底把会话内容显示出来）。 */
function MessageList(props: { readonly state: DsState }): React.ReactElement {
  return React.createElement(
    'div',
    { 'data-testid': 's2-conversation-messages' },
    props.state.messages.map((m) =>
      React.createElement(
        'div',
        { key: m.i, 'data-role': m.role },
        m.role === 'user' ? '你：' : '席：',
        m.text,
      ),
    ),
  );
}

/** 从包的 ModuleLoader 工厂捕获 ConversationRoot 骨架件（工厂 require 表仅 8 项：cordis/store/ui-primitives/ui-slots/react/react-dom/jsx-runtime/zod）。 */
async function loadConversationRoot(): Promise<ConversationRootComponent> {
  const req = (await import('module')).createRequire(import.meta.url);
  // 包 main 是 lib/index.js（非 ModuleLoader 件）；ModuleLoader 件在 ./client 出口
  const clientPath = req.resolve('@deepseek-ai/dsh-client-ui-conversation/client');
  let factory: ((require: (s: string) => unknown) => unknown) | null = null;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const fakeWin = { __ModuleLoader__: { load(entry: { id?: string; factory?: unknown }) { if (entry?.id === '@deepseek-ai/dsh-client-ui-conversation') factory = entry.factory as ((require: (s: string) => unknown) => unknown) ?? null; } } };
  (globalThis as Record<string, unknown>).window = fakeWin;
  try { await import(new URL('file://' + clientPath).href); } finally { if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window; else (globalThis as Record<string, unknown>).window = prevWin; }
  if (!factory) throw new Error('ui-conversation factory was not registered via __ModuleLoader__');
  if (typeof factory !== 'function') throw new Error('ui-conversation factory was not registered via __ModuleLoader__');
  const factoryFn: (require: (s: string) => unknown) => unknown = factory;
  const [cordisMod, storeMod, primitivesMod, slotsMod, react, reactDom, jsx, zod] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-client-store'), import('@deepseek-ai/dsh-client-ui-primitives'), import('@deepseek-ai/dsh-client-ui-slots'),
    import('react'), import('react-dom'), import('react/jsx-runtime'), import('zod'),
  ]);
  const exportsObj = factoryFn((spec: string) => {
    const deps: Record<string, unknown> = {
      '@deepseek-ai/cordis': cordisMod, '@deepseek-ai/dsh-client-store': storeMod, '@deepseek-ai/dsh-client-ui-primitives': primitivesMod,
      '@deepseek-ai/dsh-client-ui-slots': slotsMod, react, 'react-dom': reactDom, 'react/jsx-runtime': jsx, zod,
    };
    if (!(spec in deps)) throw new Error('unexpected require: ' + spec);
    return deps[spec];
  }) as Record<string, unknown> | null;
  const root = exportsObj?.ConversationRoot as ConversationRootComponent | undefined;
  if (typeof root !== 'function') throw new Error('ui-conversation did not export ConversationRoot');
  return root;
}

export interface MountedConversationLive {
  /** 刷新一次数据（readPage 最近一页）。 */
  readonly refresh: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

export async function mountConversationLive(
  container: HTMLElement,
  target: SeatTarget,
  datasource: ConversationDataSource = createSeatConversationDataSource(target),
  opts: { readonly strictMode?: boolean } = {},
): Promise<MountedConversationLive> {
  const useSesWS = await loadCompositor();
  const ConversationRootComponent = await loadConversationRoot();
  const store: SnapshotStore<DsState> = createSnapshotStore(EMPTY_DS);

  const refresh = async (): Promise<void> => {
    const page = await datasource.readPage(undefined, new AbortController().signal);
    store.set({ messages: page.messages, from: page.from, to: page.to, total: page.total, stale: page.stale, running: store.getSnapshot().running });
  };
  await refresh();

  // PropsRuntime<'main.conversation'> 桥：三个 selector hook 全部从同一 store 出（selector 恒等）。
  const sessionId = SessionIdOf(target.seat_id);
  const useSession = ((sel: (s: SessionSnapshot) => unknown) => {
    const get = () => sessionSnapshotOf(target, store.getSnapshot());
    return useSesWS(store.subscribe, get, get, sel as (s: SessionSnapshot) => unknown, Object.is);
  }) as never;
  type SessionsState = { byId: Record<string, { blank: boolean | undefined }> };
  const useSessions = ((sel: (s: SessionsState) => unknown) => {
    const get = (): SessionsState => ({ byId: { [target.seat_id]: { blank: store.getSnapshot().total === 0 } } });
    return useSesWS<SessionsState, unknown>(store.subscribe, get, get, sel, Object.is);
  }) as unknown as SnapshotSelectorHookLike;
  const conversation: ConversationSnapshot = EMPTY_CONVERSATION_SNAPSHOT;
  const useConversation = ((sel: (s: ConversationSnapshot) => unknown) => {
    return useSesWS(store.subscribe, () => conversation, () => conversation, sel as (s: ConversationSnapshot) => unknown, Object.is);
  }) as never;
  const renderSlot = (() => null) as never;
  const renderFactorySlot = ((_name: string, _props: unknown, options?: { fallback?: React.ReactNode }) =>
    options?.fallback ?? null) as never;

  const Root = (): React.ReactElement =>
    React.createElement(ConversationRootComponent as unknown as React.FC<Record<string, unknown>>, {
      sessionId,
      useSession,
      useSessions,
      useConversation,
      renderSlot,
      renderFactorySlot,
    });

  const useDsState = (): DsState =>
    useSesWS(store.subscribe, () => store.getSnapshot(), () => store.getSnapshot(), (s0: DsState) => s0, Object.is);
  const contentWrap = (): React.ReactElement => {
    const state = useDsState();
    return React.createElement('div', null, React.createElement(Root), React.createElement(MessageList, { state }));
  };

  // 挂载：React 18 createRoot（与 ui-renderer 的 mount 同栈；严格模式按 opts）。
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  const Tree = opts.strictMode === true
    ? () => React.createElement(React.StrictMode, null, React.createElement(contentWrap))
    : contentWrap;
  root.render(React.createElement(Tree));

  let disposed = false;
  return {
    refresh: async () => { await refresh(); },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      root.unmount();
    },
  };
}
