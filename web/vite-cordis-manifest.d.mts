import type { Plugin } from 'vite';

export declare const CLIENT_CORDIS_MANIFEST_FILE: string;
export declare const DEFAULT_CLIENT_CORDIS_ARTIFACT_ID: string;
export declare const WEB_CORDIS_LOCK_DIGEST_SCHEMA: string;
export declare const WEB_CORDIS_LOCK_PACKAGES: readonly string[];
export declare function computeWebCordisLockDigest(lockYaml: string): string | null;
export declare function walkAssetDigests(outDir: string): Record<string, string>;
export declare function buildActualClientCordisManifest(
  webRoot: string,
  opts?: { artifactId?: string; assetDigests?: Record<string, string>; lockfilePath?: string | null },
): Record<string, unknown>;
export declare function wmCordisBuildManifest(opts?: { artifactId?: string; lockfilePath?: string | null }): Plugin;
