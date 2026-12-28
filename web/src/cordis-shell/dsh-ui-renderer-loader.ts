/**
 * 装载 DSH ui-renderer 的唯一入口（#1108 E1 探针和 #1107 D2 对话宿主共用）。
 *
 * 上游产物 `lib/client.js` 只在**第一次** import 时向 `window.__ModuleLoader__` 登记工厂，模块不会再执行第二遍：
 * 两处各自装载的话，后来的那处拿不到工厂。所以捕获和缓存只能有这一份。浏览器和 Node 单测都能跑（不用 Node 专有接口）。
 */
import type * as Cordis from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import { SlotCore, SlotOwnershipError, StaleAuthorizationError, resolveSlotLabel, standardHookPropName } from '@deepseek-ai/dsh-client-ui-slots';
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
  readonly chunk?: string;
  readonly factory: (require: (specifier: string) => unknown) => unknown;
}

interface ModuleLoaderHost {
  __ModuleLoader__?: {
    load(entry: ModuleLoaderRegistration): void;
  };
}

const DSH_UI_RENDERER_ID = '@deepseek-ai/dsh-client-ui-renderer';

/**
 * 给上游产物的共享模块**只点名它们实际取用的成员**。整包 `import *` 会让打包器摇不掉树，首屏的 vendor 块跟着变大
 * （zod 连各语言包一起进去）。上游升级后多取了成员，对话界面的浏览器测试会报错，在这里补上。
 */
export const DSH_CORDIS = { Service };
export const DSH_UI_SLOTS = { SlotCore, SlotOwnershipError, StaleAuthorizationError, resolveSlotLabel, standardHookPropName };

let cachedUiRenderer: DshUiRendererModule | null = null;
let uiRendererFactory: ModuleLoaderRegistration['factory'] | null = null;

function resolveUiRendererDep(specifier: string): unknown {
  switch (specifier) {
    case '@deepseek-ai/cordis':
      return DSH_CORDIS;
    case '@deepseek-ai/dsh-client-ui-slots':
      return DSH_UI_SLOTS;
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

const factories = new Map<string, Promise<ModuleLoaderRegistration['factory']>>();

/**
 * import 一个 DSH 客户端产物，接住它向 `window.__ModuleLoader__` 登记的工厂。每个包只能成功接一次，所以按 id 记住。
 * 上游产物执行时还装着装载器，执行完把原来的还回去。chunk：包自己按需再取的那一块（`client.pdf.js` 这种），登记时带着这个名字。
 */
export function captureDshFactory(id: string, importer: () => Promise<unknown>, chunk?: string): Promise<ModuleLoaderRegistration['factory']> {
  const key = chunk ? `${id}/${chunk}` : id;
  let pending = factories.get(key);
  if (!pending) {
    pending = captureOnce(id, importer, chunk);
    factories.set(key, pending);
    pending.catch(() => factories.delete(key));
  }
  return pending;
}

/** 接管 `__ModuleLoader__` 是全局动作：几个包要一个接一个地装 */
let queue: Promise<unknown> = Promise.resolve();
function captureOnce(id: string, importer: () => Promise<unknown>, chunk?: string): Promise<ModuleLoaderRegistration['factory']> {
  const run = queue.then(async () => {
    const host = (typeof window !== 'undefined' ? window : globalThis) as unknown as ModuleLoaderHost;
    const prevLoader = host.__ModuleLoader__;
    let captured: ModuleLoaderRegistration['factory'] | null = null;
    host.__ModuleLoader__ = {
      load(entry: ModuleLoaderRegistration) {
        if (entry?.id === id && entry.chunk === chunk && typeof entry.factory === 'function') {
          captured = entry.factory;
          return;
        }
        prevLoader?.load(entry);
      },
    };
    try {
      await importer();
    } finally {
      if (prevLoader === undefined) delete host.__ModuleLoader__;
      else host.__ModuleLoader__ = prevLoader;
    }
    if (captured === null) throw new Error(`${id}/${chunk ?? 'client'} did not register its factory`);
    return captured as ModuleLoaderRegistration['factory'];
  });
  queue = run.catch(() => {});
  return run;
}

/**
 * 装载未改动上游产物（lib/client.js closure-factory）：
 * 无 eval / new Function，仅向工厂注入 6 个显式白名单前端模块，并完整还原既有 __ModuleLoader__。
 */
export async function loadDshUiRenderer(): Promise<DshUiRendererModule> {
  if (cachedUiRenderer !== null) return cachedUiRenderer;

  uiRendererFactory ??= await captureDshFactory(DSH_UI_RENDERER_ID, () => import('@deepseek-ai/dsh-client-ui-renderer/client'));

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
