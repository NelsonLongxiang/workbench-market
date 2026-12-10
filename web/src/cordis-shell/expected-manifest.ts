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
  // #1108 S2 第二批（batch2）：统筹「工作台市场任务」会话按 BATCH2-MANIFEST.json 的 buildCommands 构建，
  // 8ef12279 从 vendor/dsh-rc5-batch2@b30b082f 取件并逐个 sha256 核对一致后登记。
  Object.freeze({
    name: '@deepseek-ai/dsh-client-locale',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-locale-0.2.2-rc.5.tgz',
    sha256: '9bb35795d1981ba3e4d06ad4e829300cd65ee95ca964e96de7c90a0a23d8bb57',
    integrity: 'sha512-Sz+XpbeRsDP3V6tMCiGBF8jYlu3s3fvTSJcgHJEEMZoKjxk/q/rnrSQL3Yi8reb25VzHCb/8OlVlmpC18embqg==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-layout',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-layout-0.2.2-rc.5.tgz',
    sha256: '44b305d66f022b00f4decc0e8195fc9e288a900e8c1b61343c4e277bdccd96e2',
    integrity: 'sha512-8OFNWK1UH26asaRidjsuipHcwWkL3dy9vn1I+hV6xR84hB35EEqzh66NYRUBa8LTe80QDWOBiZX+AiosKzqsXQ==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-session',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-session-0.2.2-rc.5.tgz',
    sha256: 'a556b8f03570d0f4e744d1c69c3fbdc50e96025e5a599f31444bdfc2dab2de0d',
    integrity: 'sha512-NbBNUTpjU30dq3nREGR8A5n4lE7IgwRcXK5+4U2BpIwy9M5G0gcZdI2rDEbyiBGIwOgLa1wTkg8DGnP7cAq3Pg==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-context-menu',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-context-menu-0.2.2-rc.5.tgz',
    sha256: 'eaa4ed5151d92e26b7918797789f44202abea57d8cdeb6f6da2b25f6933ee04e',
    integrity: 'sha512-5uYSnnkwxPaRheMJKNEfO/f5522ylreFHd+hpzx3B7HHcgudNHCwqjePtmubQkuI73a6xWXb30NLDV9F4n3ZGw==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-settings',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-settings-0.2.2-rc.5.tgz',
    sha256: 'd08dbcfcade0dc4b2ffb1ca2a4d2ec9531f499136c8797511b985527fb3515f2',
    integrity: 'sha512-4G7kT/jm4WGtfIpk3y8bVoRu+H+DLxXWikOaSIAb/ID/7rCJsWxHmqxu6cES3wntIXa4XISzm5oC8K6G+7npHg==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-ui-workspace',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-ui-workspace-0.2.2-rc.5.tgz',
    sha256: '272736d2ab2b9328d9071200e77020d9884264793d688fa43bd7d1e9ef0581f4',
    integrity: 'sha512-Lk5croXXTLxYnqoeHSwLqyiQciUHNIZ95LxWrU19PhjIT1ms3ubgo5lRyJmd2puscbM/Bkbn1BpHE1Y5NIWGMg==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-client-file-upload',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-client-file-upload-0.2.2-rc.5.tgz',
    sha256: '395b2df291727994326beb062429cb7a83c15f76a1b81670b02fba2a254f4cef',
    integrity: 'sha512-JBFS1pKuzApEmC/MhRMgCzcvssHnS1EK/y3JY9clMIxmqT8YpdvvZNtpBQTpVYCNcYkvJsjvurOmrYLheXz5Uw==',
  }),
  Object.freeze({
    name: '@deepseek-ai/dsh-api-session-controller',
    version: '0.2.2-rc.5',
    cordisPeer: '~4.1.0',
    license: 'MIT',
    tarball: 'deepseek-ai-dsh-api-session-controller-0.2.2-rc.5.tgz',
    sha256: 'ebd1218d7d0cbf64c9fc77d4270a5e94b556652e963c24bca31b848135b8702e',
    integrity: 'sha512-yHHV+NDQlSwFotp2wd5yC0kN9+3SiAEhb3pcLZA4O8KStT7lx0TwZfdIaXmSHeh8cmXUTMsr3IA5G0bRgHegAw==',
  }),
]);

export const EXPECTED_CLIENT_CORDIS_MANIFEST: ExpectedClientCordisManifest = Object.freeze({
  schemaVersion: 1,
  browserCordisVersion: '4.1.0',
  artifactId: 'wm-web-cordis-e1-batch2-dsh-0.2.2-rc.5',
  // 由 web/vite-cordis-manifest.mjs#computeWebCordisLockDigest(pnpm-lock.yaml) 按 wm-web-cordis-lock-v1 实时复算
  // 升级 peer 依赖导致 pnpm-lock.yaml 变化时重算：node -e "import('node:fs').then(async fs => console.log((await import('./web/vite-cordis-manifest.mjs')).computeWebCordisLockDigest(fs.readFileSync('pnpm-lock.yaml','utf8'))))"
  lockDigest: 'sha256:3336ba3563e23b348ef799530ed548424f30d7e8e042ef9afb0ec501fa1e18e0',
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
    Object.freeze({
      name: '@deepseek-ai/dsh-client-locale',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-layout',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-session',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-context-menu',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-settings',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-ui-workspace',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-client-file-upload',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
    Object.freeze({
      name: '@deepseek-ai/dsh-api-session-controller',
      version: '0.2.2-rc.5',
      cordisPeer: '~4.1.0',
      license: 'MIT',
      sourceCommit: DSH_CLIENT_SOURCE_COMMIT,
    }),
  ]),
});
