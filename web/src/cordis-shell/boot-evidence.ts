/**
 * #1108 U3b：给启用前门取「实际加载的是什么」的证据。
 *
 * - 实际清单：构建写出的 `/client-cordis-manifest.json`；
 * - 加载摘要：当前文档引用的本站 `/assets/` 脚本与样式，加上 `/index.html`。
 *   页面拿到的首页由服务端按面注入过 meta，和磁盘上的不是同一份字节；`/index.html` 走静态托管回的是磁盘原文，核的是它；
 * - 取不到就记缺证据（清单记 null、资产记空摘要），由门判「无法核实」，这里不抛。
 */
import type { ActualClientBuildManifest } from './compatibility.ts';

export const CLIENT_CORDIS_MANIFEST_PATH = '/client-cordis-manifest.json';

export interface ShellEvidence {
  readonly actual: ActualClientBuildManifest | null;
  readonly loadedAssetDigests: Readonly<Record<string, string>>;
}

export interface EvidenceResponse {
  readonly ok: boolean;
  readonly arrayBuffer: () => Promise<ArrayBuffer>;
}

export interface EvidenceDeps {
  readonly fetch: (path: string, init: { readonly cache: 'no-cache' | 'force-cache'; readonly credentials: 'same-origin' }) => Promise<EvidenceResponse>;
  /** `assetNamesOfDocument` 认出来的资产名 */
  readonly documentAssets: readonly string[];
  readonly digest: (bytes: Uint8Array) => Promise<string>;
}

/** 文档里引用的地址 → 清单里的资产名。只认本站 `/assets/` 下的脚本和样式，别的来源和浏览器扩展注入的不算。 */
export function assetNamesOfDocument(urls: readonly string[], origin: string): string[] {
  const own = new URL(origin).origin;
  const names = new Set<string>();
  for (const raw of urls) {
    let url: URL;
    try { url = new URL(raw, own); } catch { continue; }
    if (url.origin !== own || !url.pathname.startsWith('/assets/') || !/\.(?:m?js|css)$/.test(url.pathname)) continue;
    names.add(url.pathname.slice(1));
  }
  return [...names];
}

export async function collectShellEvidence({ fetch, documentAssets, digest }: EvidenceDeps): Promise<ShellEvidence> {
  const bytesOf = async (path: string, cache: 'no-cache' | 'force-cache'): Promise<Uint8Array | null> => {
    try {
      const response = await fetch(path, { cache, credentials: 'same-origin' });
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    } catch {
      return null;
    }
  };

  let actual: ActualClientBuildManifest | null = null;
  const manifest = await bytesOf(CLIENT_CORDIS_MANIFEST_PATH, 'no-cache');
  if (manifest) {
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(manifest));
      if (parsed && typeof parsed === 'object') actual = parsed as ActualClientBuildManifest;
    } catch { /* 不是 JSON（比如被带去了登录页）：当作没有清单 */ }
  }

  // 文档里一个资产都认不出时，不能只拿 index.html 充数：交空表，门判缺证据
  const names = documentAssets.length ? ['index.html', ...documentAssets] : [];
  const digests = await Promise.all(names.map(async (name) => {
    // 带 hash 名的资产读浏览器已经装进来的那一份；index.html 名字不变，要向服务端确认
    const bytes = await bytesOf(`/${name}`, name === 'index.html' ? 'no-cache' : 'force-cache');
    return [name, bytes ? await digest(bytes) : ''] as const;
  }));
  return { actual, loadedAssetDigests: Object.fromEntries(digests) };
}
