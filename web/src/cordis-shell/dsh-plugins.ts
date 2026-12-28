/**
 * 装 DSH 原样的客户端包：它们要的共用模块从这里给，执行过的记着，图标表也从这里放。
 * 对话界面（conversation-host.ts）和看文件（file-host.ts）共用，只经它们按需 import，不进首屏。
 */
import { Context } from '@deepseek-ai/cordis';
import { createSnapshotStore, defineStore, notifySubscribers } from '@deepseek-ai/dsh-client-store';
import * as DshUiPrimitives from '@deepseek-ai/dsh-client-ui-primitives';
import Schema from '@deepseek-ai/schemastery';
import { defaultRangeExtractor, elementScroll, observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';
import * as React from 'react';
import * as ReactDom from 'react-dom';
import * as ReactDomClient from 'react-dom/client';
import * as ReactJsxRuntime from 'react/jsx-runtime';
import { array, boolean, enum as zodEnum, number, object, string } from 'zod';

import { captureDshFactory, DSH_CORDIS, DSH_UI_SLOTS } from './dsh-ui-renderer-loader.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- 上游插件之间的服务类型不引进来（api 类包会带进 DSH 运行时） */
export type Plugin = { name: string; inject?: any; apply: (ctx: any) => unknown };
/** 给上游包的共用模块，按名字 */
export type Given = Record<string, unknown>;

/** 应用首屏也在用的模块只点名成员（见 dsh-ui-renderer-loader.ts）；只有这里用的给整包 */
const SHARED: Given = {
  '@deepseek-ai/cordis': DSH_CORDIS,
  '@deepseek-ai/dsh-client-store': { createSnapshotStore, defineStore, notifySubscribers },
  '@deepseek-ai/dsh-client-ui-slots': DSH_UI_SLOTS,
  '@deepseek-ai/dsh-client-ui-primitives': DshUiPrimitives,
  // 上游按 CommonJS 默认导入取它：整个模块就是默认值
  '@deepseek-ai/schemastery': Schema,
  '@tanstack/react-virtual': { defaultRangeExtractor, elementScroll, observeElementOffset, useVirtualizer },
  react: React,
  'react-dom': ReactDom,
  'react-dom/client': ReactDomClient,
  'react/jsx-runtime': ReactJsxRuntime,
  zod: { z: { array, boolean, enum: zodEnum, number, object, string } },
};
/** 换掉几样再给：正文换用哪个组件画（MarkdownText，不给就是官方的），别的模块（more） */
export const given = (MarkdownText: unknown = DshUiPrimitives.MarkdownText, more: Given = {}): Given => ({ ...SHARED, '@deepseek-ai/dsh-client-ui-primitives': { ...DshUiPrimitives, MarkdownText }, ...more });

/** 执行过的包，按给的是哪一份共用模块分开记。一页里只执行一次，每个窗口各自 apply，上游就是这么用的。每开一个窗口都重新执行，
 *  对话组件带的编辑器每次往 window 上挂一个监听、从不摘，那一整份就一直留着，换一次会话多占约 0.4 MB */
const installed = new Map<Given, Map<string, Promise<Plugin>>>();
/** chunks：它自己按需再取的几块（require.async），用到了才装 */
export function plugin(id: string, importer: () => Promise<unknown>, modules = SHARED, chunks: Record<string, () => Promise<unknown>> = {}): Promise<Plugin> {
  const those = installed.get(modules) ?? new Map<string, Promise<Plugin>>();
  installed.set(modules, those);
  let ready = those.get(id);
  if (!ready) {
    those.set(id, (ready = install(id, importer, modules, chunks)));
    ready.catch(() => those.delete(id));
  }
  return ready;
}

async function install(id: string, importer: () => Promise<unknown>, modules: Given, chunks: Record<string, () => Promise<unknown>>): Promise<Plugin> {
  const factory = await captureDshFactory(id, importer), pieces = new Map<string, Promise<unknown>>();
  const require = Object.assign((specifier: string) => {
    if (!(specifier in modules)) throw new Error(`unexpected dependency requested by ${id}: ${specifier}`);
    return modules[specifier];
  }, {
    // 上游样式里的图片（在跑的时候那条鲸鱼）：这里装的不都是 DSH 的会话，不画
    asset: () => 'data:,',
    async: (chunk: string): Promise<unknown> => {
      const load = chunks[chunk];
      if (!load) return Promise.reject(new Error(`unexpected chunk requested by ${id}: ${chunk}`));
      let piece = pieces.get(chunk);
      if (!piece) {
        pieces.set(chunk, (piece = captureDshFactory(id, load, chunk.replace('./', '')).then((run) => run(require))));
        piece.catch(() => pieces.delete(chunk));
      }
      return piece;
    },
  });
  const exports = factory(require) as { inject?: unknown; apply?: Plugin['apply'] } | null;
  if (!exports || typeof exports.apply !== 'function') throw new Error(`${id}/client returned an incomplete module surface`);
  return { name: id, inject: exports.inject, apply: exports.apply };
}

/** 一份独立的上下文：一样一样装进去，拆的时候倒着来 */
export function freshContext() {
  const root = new Context() as any, fibers: Array<{ dispose: () => Promise<void> }> = [];
  return {
    root, fibers,
    /** at：装在哪一层。有几样服务只给它一家的，在 root.isolate(…) 分出来的那一层里给 */
    use: async (p: Plugin, at = root) => { const fiber = at.plugin(p); fibers.push(fiber); await fiber.await(); },
    dispose: async () => { for (const fiber of fibers.reverse()) await fiber.dispose(); },
  };
}

/** 市场页面是中文的，不跟浏览器语言走：用上游的中文，其中几句换掉，照它自己的分组写 */
export const wording = (words: Record<string, Record<string, string>>): Plugin => ({
  name: 'wm.language',
  inject: ['locale'],
  apply(ctx: any) {
    ctx.effect(() => ctx.locale.addLanguage({ id: 'zh-market', label: '中文（工作台市场）', fallback: 'zh' }));
    for (const [group, said] of Object.entries(words)) ctx.effect(() => ctx.locale.register(group, 'zh-market', said));
    ctx.locale.setLocale('zh-market');
  },
});

export const constant = <T>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} });

/** DSH 的图标都写成「引用页面里那张图标表」，那张表由它的主题包放进页面。这里没有那个包，自己放；不放就是一个个空按钮 */
export function putIcons(): () => void {
  const sheet = document.createElement('div');
  sheet.hidden = true;
  sheet.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${Object.entries(DshUiPrimitives.ICON_SYMBOLS)
    .map(([id, svg]) => svg.replace(/^<svg /, `<symbol id="${id}" `).replace(/<\/svg>$/, '</symbol>')).join('')}</svg>`;
  document.body.prepend(sheet);
  return () => sheet.remove();
}
