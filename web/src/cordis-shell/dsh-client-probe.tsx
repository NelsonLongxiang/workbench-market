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
import * as DshUiSlots from '@deepseek-ai/dsh-client-ui-slots';
import type * as DshUiRendererTypes from '@deepseek-ai/dsh-client-ui-renderer/client';
import * as React from 'react';
import * as ReactDom from 'react-dom';
import * as ReactDomClient from 'react-dom/client';
import * as ReactJsxRuntime from 'react/jsx-runtime';

export interface DshUiRendererModule {
  readonly inject: readonly string[];
  readonly apply: (ctx: Cordis.Context) => void;
  readonly SlotRegistry: typeof DshUiRendererTypes.SlotRegistry;
}

interface ModuleLoaderRegistration {
  readonly id: string;
  readonly factory: (require: (specifier: string) => unknown) => unknown;
}

interface ModuleLoaderHost {
  __ModuleLoader__?: {
    load(entry: ModuleLoaderRegistration): void;
  };
}

const DSH_UI_RENDERER_ID = '@deepseek-ai/dsh-client-ui-renderer';

let cachedUiRenderer: DshUiRendererModule | null = null;
let uiRendererFactory: ModuleLoaderRegistration['factory'] | null = null;

function resolveUiRendererDep(specifier: string): unknown {
  switch (specifier) {
    case '@deepseek-ai/cordis':
      return Cordis;
    case '@deepseek-ai/dsh-client-ui-slots':
      return DshUiSlots;
    case 'react':
      return React;
    case 'react-dom':
      return ReactDom;
    case 'react-dom/client':
      return ReactDomClient;
    case 'react/jsx-runtime':
      return ReactJsxRuntime;
    default:
      throw new Error(`unexpected dependency requested by ${DSH_UI_RENDERER_ID}: ${specifier}`);
  }
}

/**
 * 装载未改动上游产物（lib/client.js closure-factory）：
 * 无 eval / new Function，仅向工厂注入 6 个显式白名单前端模块，并完整还原既有 __ModuleLoader__。
 */
export async function loadDshUiRenderer(): Promise<DshUiRendererModule> {
  if (cachedUiRenderer !== null) return cachedUiRenderer;

  if (uiRendererFactory === null) {
    const host = (typeof window !== 'undefined' ? window : globalThis) as unknown as ModuleLoaderHost;
    const prevLoader = host.__ModuleLoader__;
    let captured: ModuleLoaderRegistration['factory'] | null = null;
    host.__ModuleLoader__ = {
      load(entry: ModuleLoaderRegistration) {
        if (entry?.id === DSH_UI_RENDERER_ID && typeof entry.factory === 'function') {
          captured = entry.factory;
          return;
        }
        prevLoader?.load(entry);
      },
    };
    try {
      await import('@deepseek-ai/dsh-client-ui-renderer/client');
    } finally {
      if (prevLoader === undefined) delete host.__ModuleLoader__;
      else host.__ModuleLoader__ = prevLoader;
    }
    if (captured === null) {
      throw new Error(`${DSH_UI_RENDERER_ID}/client did not register its factory`);
    }
    uiRendererFactory = captured;
  }

  const exportsObj = uiRendererFactory(resolveUiRendererDep) as Partial<DshUiRendererModule> | null;
  if (!exportsObj || typeof exportsObj.apply !== 'function' || !Array.isArray(exportsObj.inject) || typeof exportsObj.SlotRegistry !== 'function') {
    throw new Error(`${DSH_UI_RENDERER_ID}/client returned an incomplete module surface`);
  }
  cachedUiRenderer = {
    inject: exportsObj.inject,
    apply: exportsObj.apply,
    SlotRegistry: exportsObj.SlotRegistry,
  };
  return cachedUiRenderer;
}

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
