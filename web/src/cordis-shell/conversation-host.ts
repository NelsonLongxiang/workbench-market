/**
 * #1108 第二步 S2 主体 · conversation-ready 段（二）：ui-renderer 装载面（复用 probe 已验证的装载链）。
 *
 * 边界：只用**已 vendored** 的 `@deepseek-ai/dsh-client-ui-renderer`（SlotRegistry.installScope/register、
 * UiRendererService.mount，probe 实测可用）与自研 SlotCore 适配层；**不 import ui-conversation 本体**——
 * TODO(conversation-live) 处等 tarball 到位后接包的组件。
 *
 * 与 probe 的差异：probe 是 E1 验证探针（自带 store/视图）；这里是给 ui-conversation 用的**宿主装载器**——
 * 把数据源（conversation-datasource.ts）放进 DSH 会话作用域，并在 root 槽挂一个「conversation-ready」占位视图，
 * live 段把占位视图换成 ui-conversation 的组件即可（一处替换，装载链不动）。
 */

import React from 'react';
import type * as DshUiRendererTypes from '@deepseek-ai/dsh-client-ui-renderer/client';

import { createSeatConversationDataSource, type ConversationDataSource } from './conversation-datasource.ts';
import { loadDshUiRenderer } from './dsh-ui-renderer-loader.ts';
import type { SeatTarget } from '../seat-session.ts';

import * as Cordis from '@deepseek-ai/cordis';
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store';

/** 装载好的句柄：live 段拿 slots 换占位视图；dispose 走 probe 同款逆序。换席位＝dispose 后按新席位再装一次。 */
export interface MountedConversationReady {
  readonly slots: DshUiRendererTypes.SlotRegistry;
  /** 占位视图的撤销（root 槽）。 */
  readonly dispose: () => Promise<void>;
  /** 换占位文案（ready 段自检用；live 段换组件后即无用）。 */
  readonly setPlaceholder: (label: string) => void;
}

export async function mountConversationReady(
  container: HTMLElement,
  target: SeatTarget,
  datasource: ConversationDataSource = createSeatConversationDataSource(target),
  opts: { readonly strictMode?: boolean } = {},
): Promise<MountedConversationReady> {
  const uiRendererMod = await loadDshUiRenderer();
  const ctx = new Cordis.Context();
  const fiber = ctx.plugin({
    name: 'wm.s2.conversation.host',
    inject: [...uiRendererMod.inject],
    apply: uiRendererMod.apply,
  });
  await fiber.await();

  // 数据源进 DSH 会话作用域：live 段的 ui-conversation 从这里取（探针同款 installScope('session')）。
  const slots = ctx.get('slots') as DshUiRendererTypes.SlotRegistry;
  // TODO(conversation-live)：核 rc.5 ui-conversation 实际读取的作用域键与形状，必要时换 bindingSource 的形状。
  const binding: DshUiRendererTypes.StandardSourceBinding = { key: target.seat_id, hooks: {}, keyedHooks: {}, props: { datasource } };
  // installScope 要 HostObservable<StandardSourceBinding>（ObservableSnapshot：getSnapshot/subscribe），
  // 裸 binding 对象是类型面回归（评审 612d91ad TS2739）。ready 段用「恒不失效」包装：快照恒为 binding，
  // subscribe 返回空撤销——live 段换真数据源时再接失效通知。
  const bindingObservable: ObservableSnapshot<DshUiRendererTypes.StandardSourceBinding> = {
    getSnapshot: () => binding,
    subscribe: () => () => {},
  };
  slots.installScope('session', { current: bindingObservable, bindingSource: () => bindingObservable });

  // 占位视图：证明装载链通 + 给 ready 段一个可见面。live 段换成 ui-conversation 组件（一处替换）。
  let label = 'conversation-ready';
  let bump = 0;
  const listeners = new Set<() => void>();
  const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => listeners.delete(l); };
  function Placeholder() {
    React.useSyncExternalStore(subscribe, () => bump, () => bump);
    return React.createElement('div', { 'data-testid': 's2-conversation-ready' }, label);
  }
  const setPlaceholder = (next: string) => { label = next; bump += 1; for (const l of listeners) l(); };

  const Rendered = opts.strictMode === true
    ? () => React.createElement(React.StrictMode, null, React.createElement(Placeholder))
    : Placeholder;
  const disposeSlot = slots.register({ name: 'root' }, Rendered);
  const renderer = ctx.get('uiRenderer') as DshUiRendererTypes.UiRendererService | undefined;
  if (!renderer) {
    disposeSlot();
    await fiber.dispose();
    throw new Error('uiRenderer service was not provided by @deepseek-ai/dsh-client-ui-renderer');
  }
  const unmount = renderer.mount(container);
  let disposed = false;
  return {
    slots,
    setPlaceholder,
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      disposeSlot();
      unmount();
      await fiber.dispose();
    },
  };
}

// TODO(conversation-live)：
// 1. import ui-conversation 组件替换 Placeholder（装载链/installScope/register/mount 全不动）；
// 2. binding 形状按 rc.5 包实际消费核对（键名、字段）；
// 3. （已接）团队页的席位会话入口按开关走这里，见 pages/team/DshConversationDrawer.tsx；缺省仍走自研 drawer。
