/**
 * 看会话里的一个文件：DSH 原样的文件预览（ui-sidebar-documentpreview）装进给它的容器，md、网页、图、表、PDF、代码都由它画。和对话界面（conversation-host.ts）一个装法。
 *
 * - 它要的服务由市场给：读文件走 web/src/session-file.ts，只认打开的这一份；侧栏的标签、开发者选项、往外拖这些没有对应物的给空实现；
 * - 上游留给「下载」「在本机打开」的插口空着，就没有那些按钮；
 * - md 的正文、网页外面的框是市场自己的（FileParts.tsx）；
 * - 表、PDF 那两块大的，打开这种文件时才取。
 *
 * 换一个文件＝dispose 后按新的再装一次。只由 components/FilePane.tsx 按需 import：这个文件往下的依赖都不进首屏。
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path';
import * as React from 'react';
import * as JsxRuntime from 'react/jsx-runtime';

import { fetchFile, openFile, type FileFound, type FileOf, type Hears } from '../session-file.ts';
import { constant, freshContext, given, plugin, putIcons, wording } from './dsh-plugins.ts';
import { loadDshUiRenderer } from './dsh-ui-renderer-loader.ts';
import './dsh-theme.css';
import { createPictures, DocContext, DocText, WebPage } from './FileParts.tsx';

/* eslint-disable @typescript-eslint/no-explicit-any -- 上游插件之间的服务类型不引进来（api 类包会带进 DSH 运行时） */
export interface FileHears extends Hears {
  /** 点了它里头写着的另一个文件 */
  readonly onFile: (path: string, line?: number) => void;
  /** 画到一半坏了，只剩一块空白。gone：画它的那份代码取不到了 */
  readonly broken: (gone: boolean) => void;
}
export interface MountedFile {
  /** 同一个文件又点了一次：写着第几行的，滚到那一行 */
  readonly go: (line?: number) => void;
  readonly dispose: () => Promise<void>;
}

/** PDF 那一块用到的写法（Map 的 getOrInsertComputed），2026 年以前的浏览器没有。这一段的字也原样放进它的 Worker 里跑，不能用外面的东西 */
function newer() {
  for (const proto of [Map.prototype, WeakMap.prototype] as any[]) {
    const add = (name: string, value: unknown) => { if (!(name in proto)) Object.defineProperty(proto, name, { value, configurable: true, writable: true }); };
    add('getOrInsert', function (this: Map<unknown, unknown>, key: unknown, value: unknown) { if (!this.has(key)) this.set(key, value); return this.get(key); });
    add('getOrInsertComputed', function (this: Map<unknown, unknown>, key: unknown, make: (key: unknown) => unknown) { if (!this.has(key)) this.set(key, make(key)); return this.get(key); });
  }
}
function forOlderBrowsers() {
  if ('getOrInsertComputed' in Map.prototype) return;
  newer();
  window.Worker = class extends window.Worker {
    constructor(url: string | URL, how?: WorkerOptions) {
      const first = how?.name === 'dsh-pdf' ? URL.createObjectURL(new Blob([`(${newer})();await import(${JSON.stringify(String(url))});`], { type: 'text/javascript' })) : url;
      super(first, how);
      if (first !== url) setTimeout(() => URL.revokeObjectURL(String(first)), 60_000);
    }
  };
}

const PREVIEW = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview';
/** 市场更新过，这一页还开着旧的：那份代码取不到了 */
const GONE = new Error('这一块预览的代码取不到');
const late = (load: () => Promise<unknown>) => () => load().catch(() => { throw GONE; });
/** 它自己分出来的三块：包没把它们列成入口，照文件取。最后那块取不到，上游会照原样写出来 */
const CHUNKS = {
  './client.excel.js': late(() => import('../../node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.excel.js' as string)),
  './client.pdf.js': late(() => { forOlderBrowsers(); return import('../../node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.pdf.js' as string); }),
  './client.frontmatter-fields.js': () => import('../../node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.frontmatter-fields.js' as string),
};
/** 网页一律画在市场自己的框里。表里没写平常行高的（有的工具存出来就没有），上游算成 NaN，有字也一行都画不出来：去掉它，就用平常的 */
const jsx: typeof JsxRuntime.jsx = (type, props: any, key) => {
  if (Array.isArray(props?.data)) for (const sheet of props.data) if (Number.isNaN(sheet?.defaultRowHeight)) delete sheet.defaultRowHeight;
  return JsxRuntime.jsx(type === 'iframe' ? WebPage : type, props, key);
};
// url、util：表、PDF 用的库在 Node 里才走到的地方
const PARTS = given(DocText, { 'react/jsx-runtime': { ...JsxRuntime, jsx }, url: {}, util: {} });

/** file：照会话写着的原样；found：那台找到的，先问过了（lookAt） */
export async function mountFile(container: HTMLElement, { file, found, line }: { file: FileOf; found: FileFound; line?: number }, { onFile, broken, ...hears }: FileHears): Promise<MountedFile> {
  const renderer = await loadDshUiRenderer();
  const locale = await plugin('@deepseek-ai/dsh-client-locale', () => import('@deepseek-ai/dsh-client-locale/client' as string));
  const preview = await plugin(PREVIEW, () => import('@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client' as string), PARTS, CHUNKS);

  const { root, use, dispose: undo } = freshContext();
  const closed = new AbortController(), address = sessionFileAddress(file.session, file.path);
  const pictures = createPictures(async (path, signal) => { const r = await fetchFile({ ...file, path }, signal); return r.ok ? new Blob([r.value.data], { type: r.value.type }) : null; });
  /** 上游侧栏上的一个标签：它按这个认自己的内容。revision：他点一次加一，它看到变了才滚 */
  const tabAt = (line: number | undefined, revision: number) => ({
    tab: { id: 'wm-file', type: 'text', contentId: address, signal: closed.signal, navigation: { params: line ? { line } : {}, revision }, actions: { openResource: () => {}, bindCommands: () => () => {}, close: () => {} } },
    panel: { id: 'wm-file', activeTabId: 'wm-file', visible: true, current: true },
  });
  const tab = createSnapshotStore(tabAt(line, 1)), useTabInfo = () => React.useSyncExternalStore(tab.subscribe, tab.getSnapshot);
  /** 排开了给的，行号对不上：不滚、不标 */
  let loose = false;
  const heard: Hears = { ...hears, loose: (yes) => { loose = yes; if (yes) tab.set(tabAt(undefined, tab.getSnapshot().tab.navigation.revision)); hears.loose?.(yes); } };
  let unmount: (() => void) | null = null;
  const dispose = async () => {
    closed.abort();
    pictures.dispose();
    unmount?.();
    await undo();
  };

  try {
    await use({ name: 'wm.file.ui-renderer', inject: [...renderer.inject], apply: renderer.apply });
    const here = constant({ status: 'live', value: { absolutePath: found.full, version: found.version, bytes: found.bytes }, failure: undefined }), none = constant({ status: 'none', value: undefined, failure: undefined });
    const resource = (which: string) => (which === address ? here : none);
    await use({
      name: 'wm.file.services',
      apply(ctx: any) {
        const files = openFile(file, found, heard), form = { ...constant({ value: undefined }), set: async () => {} };
        for (const [name, value] of Object.entries({
          sidebarRightTabs: { register: () => () => {} },
          remote: { $on: () => () => {}, $host: {}, workspaceFiles: files },
          'remote.workspaceFiles': files,
          // 开着，网页里的脚本才跑：很多报告是脚本画出来的。跑在市场自己的框里
          configForms: { get: () => form, developerTools: { enabled: constant(true) } },
          resources: { source: resource },
          fileDrag: { actions: { prepare: async () => undefined, reportFailure: () => {} } },
        })) ctx.provide(name, value);
      },
    });
    await use(locale);
    await use(preview);
    // 没读成的，原因已经是一整句；上游叫人「用系统应用打开」「在主机上启用服务」的，这里都没有
    await use(wording({
      sidebarDocumentPreview: { loading: '正在取…', 'error.unavailable': '{message}', 'error.notText': '这种还看不了。', unsupportedFile: '这种还看不了。', rendererUnavailable: '这种预览没装上，刷新这一页再试。' },
      sidebarExcel: { unsupportedNotice: '表里的{features}，这里画不出来。', encoding: '认不出这个文件是哪种编码，这里看不了。', timeout: '表太大，没画出来。' },
      documentMarkdown: { 'codeBlock.title': '代码', 'codeBlock.wrap': '自动换行', 'codeBlock.unwrap': '取消换行' },
      documentHtml: { title: '网页', frame: '网页', failed: '这张网页画不出来。' },
    }));
    await use({
      name: 'wm.file.view',
      inject: ['slots'],
      apply(ctx: any) {
        ctx.effect(putIcons);
        ctx.effect(() => ctx.slots.onEntryError((_slot: string, _entry: unknown, error: unknown) => broken(error === GONE)));
        const session = constant({ key: file.session, ctx: root, hooks: {}, keyedHooks: {}, props: { sessionId: file.session } });
        ctx.slots.installScope('session', { current: session, bindingSource: () => session, renderArea: (_: unknown, { children }: { children?: React.ReactNode }) => children });
        ctx.slots.provideRoot({ props: { useContextMenu: () => ({ getTriggerProps: () => ({}) }) }, keyedHooks: { resource } });
        /** 只声明上游侧栏里放一个标签内容的那个插口，把预览放进去 */
        const Frame = ({ renderSlot }: { renderSlot: (name: string, p: object, o: object) => React.ReactNode }) =>
          React.createElement(DocContext.Provider, { value: { full: found.full, picture: pictures.put, onFile } }, renderSlot('sidebar.right.pane.tab', {}, { entryKey: PREVIEW, hookContext: useTabInfo }));
        ctx.slots.register({ name: 'root', children: { 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: (_: unknown, use: unknown) => use } } } } }, Frame);
      },
    });
    unmount = root.get('uiRenderer').mount(container) as () => void;
  } catch (e) {
    await dispose();
    throw e;
  }
  return { go: (line) => { if (line && !loose) tab.set(tabAt(line, tab.getSnapshot().tab.navigation.revision + 1)); }, dispose };
}
