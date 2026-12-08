/**
 * #1108 第一步 E1（docs/cordis-client-shell-step1.md §3）：
 * 审定冻结的浏览器侧 Cordis 与 DSH 客户端基础包期望清单。
 *
 * 规则：
 * - 期望值来自准入冻结常量，绝不从运行时或 node_modules 反推；
 * - 浏览器侧采用 @deepseek-ai/cordis@4.1.0，服务端保持 4.0.5（独立进程、E1 不动服务端）；
 * - 仅包含包版本、peer、许可与产物标识，不含私源地址、凭据或构建机绝对路径。
 */
import type { ExpectedClientCordisManifest } from './compatibility.ts';

export const DSH_CLIENT_SOURCE_TAG = 'dsh-v0.2.2-rc.5' as const;
export const DSH_CLIENT_SOURCE_COMMIT = '9c2670d3bce5275e0d1610272958121af87787bb' as const;
export const EXPECTED_SERVER_CORDIS_VERSION = '4.0.5' as const;
export const EXPECTED_BROWSER_CORDIS_INTEGRITY =
  'sha512-CJrjNyBkKn1SfvBQUcgFYKFnLjS+uKrhdMsbHU60xabvi12d+xQ+IQSNlME5Z+B+4Zi6n4BDknKY94tEPeo47w==' as const;

export interface ExpectedVendoredTarball {
  readonly name: string;
  readonly version: string;
  readonly cordisPeer: string;
  readonly license: string;
  readonly tarball: string;
  readonly sha256: string;
  readonly integrity: string;
}

export const EXPECTED_VENDORED_TARBALLS: readonly ExpectedVendoredTarball[] = Object.freeze([
  Object.freeze({
    name: '@deepseek-ai/dsh-client-store',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-store-0.2.2-rc.5.tgz',
    sha256: 'bcaa0eb5630734dceba2fb5a074470daa6e1c9e7427f26ed9d6965e50969dfbe',
    integrity: 'sha512-FMe5B/w+P5GMg0e+5a7dgERvPGK1tuuPio25ltN55vO/FyCJPsQ2wtTQXSfclmu3bcDFrry3Z2uumCyIUcFvQw==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-slots',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-slots-0.2.2-rc.5.tgz',
    sha256: 'a734b277eea7bf58d26e6342e12981c9feac9d7f90b3af3089ece4b712053584',
    integrity: 'sha512-0Gg0KVhB296K8z4EiQ7IPuyRPGDSMaPIgmdoLDtEZJECZyf1mOCEgM4owZnAgmA3n5lgBhDNsGvuDH4fVdp4sQ==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-renderer',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-renderer-0.2.2-rc.5.tgz',
    sha256: '97d318ffa5e7f8b4528af792afb9127260ab959d79f0ce506a2607760094451e',
    integrity: 'sha512-1HsGt0eA8grpchskTBoSX8S0JUrX6bLNu9pI46LTby00MhDf6/a9IaJKbFcd9xfnkSVFjzOAeYUTEfG8dyYShw==',
  }),
]);

export const EXPECTED_CLIENT_CORDIS_MANIFEST: ExpectedClientCordisManifest = Object.freeze({
  schemaVersion: 1,
  browserCordisVersion: '4.1.0',
  artifactId: 'wm-web-cordis-e1-dsh-0.2.2-rc.5',
  // 由 web/vite-cordis-manifest.mjs#computeWebCordisLockDigest(pnpm-lock.yaml) 按 wm-web-cordis-lock-v1 实时复算
  // 升级 peer 依赖导致 pnpm-lock.yaml 变化时重算：node -e "import('node:fs').then(async fs => console.log((await import('./web/vite-cordis-manifest.mjs')).computeWebCordisLockDigest(fs.readFileSync('pnpm-lock.yaml','utf8'))))"
  lockDigest: 'sha256:5314e9b40465b51aeb81f7b5f730cdd878930856518c54cc4c6290d712451a6f',
  packages: Object.freeze([
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-slots',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-renderer',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-store',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
  ]),
});
