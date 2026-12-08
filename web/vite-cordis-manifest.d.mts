import type { Plugin } from 'vite';

export declare const CLIENT_CORDIS_MANIFEST_FILE: string;
export declare const DEFAULT_CLIENT_CORDIS_ARTIFACT_ID: string;
export declare function buildActualClientCordisManifest(
  webRoot: string,
  opts?: { artifactId?: string; assetDigests?: Record<string, string> },
): Record<string, unknown>;
export declare function wmCordisBuildManifest(opts?: { artifactId?: string }): Plugin;
