/**
 * #1108 U3b：`boot.ts` 在浏览器里的接线。导入本模块不读 window / document，只在启动时和结果出来后读写。
 */
import { createShellBoot } from './boot.ts';
import { assetNamesOfDocument, collectShellEvidence } from './boot-evidence.ts';
import { readShellSelfCheck, type ShellSelfCheckRecord, type ShellSelfCheckStorage } from './diagnostics.ts';
import { EXPECTED_CLIENT_CORDIS_MANIFEST } from './expected-manifest.ts';
import { createSeededShellHost } from './seed.ts';
import { builtinDialogComponents } from './builtin-dialogs.ts';
import { digestBytes } from './sha256.ts';

/** 有的浏览器设置下，读 window.localStorage 本身就抛错 */
function localStore(): ShellSelfCheckStorage | null {
  try { return window.localStorage; } catch { return null; }
}

function documentAssetUrls(): string[] {
  return Array.from(
    document.querySelectorAll('script[src], link[rel="modulepreload"][href], link[rel="stylesheet"][href]'),
    (el) => (el instanceof HTMLScriptElement ? el.src : (el as HTMLLinkElement).href),
  );
}

const storage: ShellSelfCheckStorage = {
  getItem: (key) => localStore()?.getItem(key) ?? null,
  setItem: (key, value) => { localStore()?.setItem(key, value); },
};

/** 首屏就用这一个宿主；身份世代由 ShellHostProvider 同步进去。构建期扩展的路由由 App.tsx 登记进来 */
export const shellSeed = createSeededShellHost(0, builtinDialogComponents.keys());

export const shellBoot = createShellBoot({
  expected: EXPECTED_CLIENT_CORDIS_MANIFEST,
  collect: () => collectShellEvidence({
    fetch: (path, init) => window.fetch(path, init),
    documentAssets: assetNamesOfDocument(documentAssetUrls(), window.location.origin),
    digest: (bytes) => digestBytes(bytes, window.crypto?.subtle),
  }),
  seeded: shellSeed,
  storage,
  logError: (message) => console.error(message),
  now: () => new Date().toISOString(),
});

export const shellSelfCheckRecord = (): ShellSelfCheckRecord => readShellSelfCheck(storage);

// 结果写在根元素上（data-wm-shell=active|fallback），浏览器回归和排障时看得到接手了没有；不影响样式
shellBoot.subscribe(() => { document.documentElement.dataset.wmShell = shellBoot.getSnapshot().status; });
