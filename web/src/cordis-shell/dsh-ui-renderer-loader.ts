/**
 * 装载 DSH ui-renderer 的唯一入口（#1108 E1 探针和 #1107 D2 对话宿主共用）。
 *
 * 上游产物 `lib/client.js` 只在**第一次** import 时向 `window.__ModuleLoader__` 登记工厂，模块不会再执行第二遍：
 * 两处各自装载的话，后来的那处拿不到工厂。所以捕获和缓存只能有这一份。浏览器和 Node 单测都能跑（不用 Node 专有接口）。
 */
import * as Cordis from '@deepseek-ai/cordis';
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
