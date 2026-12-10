/**
 * #1108 第一步 E1（docs/cordis-client-shell-step1.md §3–§4）：
 * 隔离最小装载探针（不接入 31 条内置路由、不改 App.tsx / main.tsx 根）。
 *
 * 证明：
 * 1. 浏览器侧 @deepseek-ai/cordis@4.1.0 Context 可在现有 React 18 / Vite 6 下独立创建并干净销毁；
 * 2. @deepseek-ai/dsh-client-store@0.2.2-rc.5 可在不启用 localStorage 持久化的前提下驱动订阅更新；
 * 3. 未改源码的 vendored @deepseek-ai/dsh-client-ui-slots@0.2.2-rc.5 与 @deepseek-ai/dsh-client-ui-renderer@0.2.2-rc.5
 *    仅依赖 6 个纯客户端/React 模块即可装载、渲染、响应状态变化并在卸下/StrictMode 重挂后零残留。
 */
import * as Cordis from '@deepseek-ai/cordis';
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type * as DshUiRendererTypes from '@deepseek-ai/dsh-client-ui-renderer/client';
import * as React from 'react';

import { loadDshUiRenderer } from './dsh-ui-renderer-loader.ts';

export { loadDshUiRenderer, type DshUiRendererModule } from './dsh-ui-renderer-loader.ts';

export interface CordisE1ProbeState {
  label: string;
  revision: number;
}

export interface MountedCordisE1Probe {
  readonly ctx: Cordis.Context;
  readonly store: SnapshotStore<CordisE1ProbeState>;
  readonly updateLabel: (label: string) => void;
  readonly listenerCount: () => number;
  readonly dispose: () => Promise<void>;
}

/**
 * 在指定容器里独立装起一份 Cordis 4.1.0 根上下文 + 无持久化 snapshot store + DSH SlotRegistry/UiRenderer，
 * 并提供完整可撤销的 dispose()（先卸 React root，再停止 Cordis 上下文，不留孤儿监听）。
 */
export async function mountIsolatedCordisProbe(
  container: HTMLElement,
  opts: { readonly initialLabel?: string; readonly strictMode?: boolean } = {},
): Promise<MountedCordisE1Probe> {
  const uiRendererMod = await loadDshUiRenderer();
  const ctx = new Cordis.Context();
  // 不传 persist 选项：严格遵守设计 §2（默认不启用 localStorage 持久化）
  const store = createSnapshotStore<CordisE1ProbeState>(
    { label: opts.initialLabel ?? 'e1-ready', revision: 1 },
    { flush: 'sync' },
  );

  let activeListeners = 0;
  const subscribeTracked = (listener: () => void): (() => void) => {
    activeListeners += 1;
    const unsub = store.subscribe(listener);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      activeListeners = Math.max(0, activeListeners - 1);
      unsub();
    };
  };

  const fiber = ctx.plugin({
    name: 'wm.e1.probe.ui-renderer',
    inject: [...uiRendererMod.inject],
    apply: uiRendererMod.apply,
  });
  await fiber.await();

  const slots = ctx.get('slots') as DshUiRendererTypes.SlotRegistry;
  const absentBinding: DshUiRendererTypes.StandardSourceBinding = {
    key: undefined,
    hooks: {},
    keyedHooks: {},
    props: {},
  };
  const current = {
    getSnapshot: () => absentBinding,
    subscribe: () => () => {},
  };
  slots.installScope('session', {
    current,
    bindingSource: () => current,
  });

  function ProbeView() {
    const snap = React.useSyncExternalStore(subscribeTracked, store.getSnapshot, store.getSnapshot);
    return React.createElement(
      'div',
      { 'data-testid': 'cordis-e1-probe-root', 'data-revision': String(snap.revision) },
      snap.label,
    );
  }

  const RenderedRoot = opts.strictMode === true
    ? () => React.createElement(React.StrictMode, null, React.createElement(ProbeView))
    : ProbeView;

  const disposeSlot = slots.register({ name: 'root' }, RenderedRoot);
  const renderer = ctx.get('uiRenderer') as DshUiRendererTypes.UiRendererService | undefined;
  if (!renderer) {
    disposeSlot();
    await fiber.dispose();
    throw new Error('uiRenderer service was not provided by @deepseek-ai/dsh-client-ui-renderer');
  }

  const unmount = renderer.mount(container);
  let disposed = false;

  return {
    ctx,
    store,
    updateLabel(label: string) {
      store.update((draft) => {
        draft.label = label;
        draft.revision += 1;
      });
    },
    listenerCount: () => activeListeners,
    async dispose() {
      if (disposed) return;
      disposed = true;
      unmount();
      disposeSlot();
      await fiber.dispose();
    },
  };
}
