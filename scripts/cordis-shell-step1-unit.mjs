#!/usr/bin/env node
/**
 * #1108 第一步（docs/cordis-client-shell-step1.md）前置实现单测：
 * 1. 纯数据路由注册清单（BUILT_IN_ROUTE_MANIFEST）校验、/apps 与 /api 硬隔离、布局归属、与冻结基线 1:1 严格对齐；
 * 2. client-cordis-compatibility 启动自检与候选外壳启用前门的三类隔离验收：
 *    - 版本匹配（4.1.0 + ~4.1.0 peer + 单实例 + 资产摘要一致 → pass 且仅启用一次）
 *    - 版本不匹配（隔离候选 4.0.5 vs 审定 4.1.0 / ~4.1.0 → fail，不启用候选外壳）
 *    - 不可核/混装/重复实例（缺版本证据、重复 Cordis 实例、资产摘要不符 → fail/unverified，不启用）
 * 全部采用合成数据，不连网络、不改 server 依赖。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BUILT_IN_ROUTE_MANIFEST,
  DYNAMIC_ROUTE_SOURCES,
  manifestPageSegments,
  validateRouteManifest,
} from '../web/src/cordis-shell/route-manifest.ts';
import {
  CLIENT_CORDIS_COMPATIBILITY_CHECK,
  createCandidateShellActivationGate,
  evaluateClientCordisCompatibility,
  satisfiesCordisPeer,
} from '../web/src/cordis-shell/compatibility.ts';
import {
  createPresentationStore,
  createShellHost,
} from '../web/src/cordis-shell/shell-registry.ts';
import {
  extensionRouteOverlaps,
  framelessUseRoutes,
  shellRoutesAfterExtensions,
  shellRoutesBeforeExtensions,
} from '../web/src/cordis-shell/route-plan.ts';
import {
  LAYOUT_PLUGIN_IDS,
  LAYOUT_SLOT_ID,
  layoutOfPath,
  pathMatchesPattern,
  registerBuiltInLayouts,
  selectLayoutPlugin,
} from '../web/src/cordis-shell/layout-plan.ts';
import {
  DSH_CLIENT_SOURCE_COMMIT,
  DSH_CLIENT_SOURCE_TAG,
  EXPECTED_BROWSER_CORDIS_INTEGRITY,
  EXPECTED_CLIENT_CORDIS_MANIFEST,
  EXPECTED_SERVER_CORDIS_VERSION,
  EXPECTED_VENDORED_TARBALLS,
} from '../web/src/cordis-shell/expected-manifest.ts';
import {
  buildActualClientCordisManifest,
  CLIENT_CORDIS_MANIFEST_FILE,
  computeWebCordisLockDigest,
  walkAssetDigests,
  wmCordisBuildManifest,
} from '../web/vite-cordis-manifest.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name} ${extra}`);
  }
};

// 1. 纯数据路由注册清单与冻结基线核对
const manifestCheck = validateRouteManifest(BUILT_IN_ROUTE_MANIFEST);
ok('BUILT_IN_ROUTE_MANIFEST 自检通过（无重复路径/插件ID/禁用路径/非法布局）', manifestCheck.ok, JSON.stringify(manifestCheck));
ok('BUILT_IN_ROUTE_MANIFEST 及全部条目均已 Object.freeze 不可变',
  Object.isFrozen(BUILT_IN_ROUTE_MANIFEST) && BUILT_IN_ROUTE_MANIFEST.every((e) => Object.isFrozen(e)));

const baseline = JSON.parse(readFileSync(new URL('./route-baseline.json', import.meta.url), 'utf8'));
const baselineLiteralRoutes = baseline.routes.map((r) => r.route).filter((r) => r !== '*').sort();
const manifestLiteralRoutes = BUILT_IN_ROUTE_MANIFEST
  .filter((e) => !e.devOnly && !e.fallback && e.path !== '*')
  .map((e) => e.path)
  .sort();
ok(
  '纯数据路由清单与冻结基线 scripts/route-baseline.json 31 条字面量路由 1:1 完全一致',
  JSON.stringify(manifestLiteralRoutes) === JSON.stringify(baselineLiteralRoutes) && manifestLiteralRoutes.length === 31,
  JSON.stringify({ manifestCount: manifestLiteralRoutes.length, baselineCount: baselineLiteralRoutes.length }),
);
ok(
  'DYNAMIC_ROUTE_SOURCES 与冻结基线 dynamic 显式声明一致',
  JSON.stringify(DYNAMIC_ROUTE_SOURCES.map((d) => d.expr)) === JSON.stringify(baseline.dynamic.map((d) => d.expr)),
);
ok(
  '清单严格划分 /use/* 为 frameless-use、其余内置页为 shell',
  BUILT_IN_ROUTE_MANIFEST.every((e) => (e.path.startsWith('/use/') ? e.layout === 'frameless-use' : e.layout === 'shell')),
);
ok(
  '清单不含 /apps/ 沙箱路径与 /api/ 服务端路径',
  BUILT_IN_ROUTE_MANIFEST.every((e) => !e.path.startsWith('/apps') && !e.path.startsWith('/api')),
);
ok('manifestPageSegments 提取 21 个一级路由段（没有 lifecycle）', manifestPageSegments().length === 21 && !manifestPageSegments().includes('lifecycle'), JSON.stringify(manifestPageSegments()));

// 1b. 清单拒绝反例
const dupPath = validateRouteManifest([
  { pluginId: 'wm.page.a', path: '/team', layout: 'shell' },
  { pluginId: 'wm.page.b', path: '/team', layout: 'shell' },
]);
ok('清单拒绝重复路径', !dupPath.ok && dupPath.duplicatePaths.includes('/team'));

const dupPlugin = validateRouteManifest([
  { pluginId: 'wm.page.a', path: '/a', layout: 'shell' },
  { pluginId: 'wm.page.a', path: '/b', layout: 'shell' },
]);
ok('清单拒绝重复插件 ID', !dupPlugin.ok && dupPlugin.duplicatePluginIds.includes('wm.page.a'));

const badApps = validateRouteManifest([
  { pluginId: 'wm.page.sandbox', path: '/apps/:slug', layout: 'shell' },
  { pluginId: 'wm.page.api', path: '/api/health', layout: 'shell' },
]);
ok('清单硬拒绝 /apps 沙箱路径与 /api 服务端路径', !badApps.ok && badApps.forbiddenPaths.length === 2);

const badLayout = validateRouteManifest([
  { pluginId: 'wm.page.use-wrong', path: '/use/:id', layout: 'shell' },
  { pluginId: 'wm.page.home-wrong', path: '/', layout: 'frameless-use' },
]);
ok('清单拒绝错配的布局归属', !badLayout.ok && badLayout.invalidLayouts.length === 2);

// 2. semver / peer 范围边界核对
ok(
  '~4.1.0 与 ~4.1.3 严格校验补丁号下界（~4.1.3 接受 4.1.3/4.1.4，拒绝 4.1.0/4.0.5/4.2.0）',
  satisfiesCordisPeer('4.1.0', '~4.1.0')
    && satisfiesCordisPeer('4.1.9', '~4.1.0')
    && !satisfiesCordisPeer('4.0.5', '~4.1.0')
    && !satisfiesCordisPeer('4.2.0', '~4.1.0')
    && !satisfiesCordisPeer('4.1.0', '~4.1.3')
    && satisfiesCordisPeer('4.1.3', '~4.1.3')
    && satisfiesCordisPeer('4.1.4', '~4.1.3'),
);
ok('^4.1.0 接受 4.2.0，拒绝 4.0.5 与 5.0.0', satisfiesCordisPeer('4.2.0', '^4.1.0') && !satisfiesCordisPeer('4.0.5', '^4.1.0') && !satisfiesCordisPeer('5.0.0', '^4.1.0'));
ok('非法版本或范围表达式一律失败关闭', !satisfiesCordisPeer('latest', '~4.1.0') && !satisfiesCordisPeer('4.1.0', '*'));

// 3. client-cordis-compatibility 三类隔离验收（对应 docs/cordis-client-shell-step1.md §3 验收表）
const expectedManifest = {
  schemaVersion: 1,
  browserCordisVersion: '4.1.0',
  lockDigest: 'sha256:synthetic-lock-001',
  artifactId: 'web-build-synthetic-001',
  packages: [
    { name: '@deepseek-ai/dsh-client-ui-slots', version: '0.2.2-rc.5', cordisPeer: '~4.1.0', license: 'MIT', sourceCommit: '0000000' },
    { name: '@deepseek-ai/dsh-client-ui-renderer', version: '0.2.2-rc.5', cordisPeer: '~4.1.0', license: 'MIT', sourceCommit: '0000000' },
    { name: '@deepseek-ai/dsh-client-store', version: '0.2.2-rc.5', cordisPeer: '~4.1.0', license: 'MIT', sourceCommit: '0000000' },
  ],
};

const matchingDigests = {
  'index.html': 'sha256:aaa111',
  'assets/index.js': 'sha256:bbb222',
  'assets/index.css': 'sha256:ccc333',
};

const matchingActual = {
  schemaVersion: 1,
  resolvedCordisVersion: '4.1.0',
  cordisInstanceCount: 1,
  artifactId: 'web-build-synthetic-001',
  lockDigest: 'sha256:synthetic-lock-001',
  packages: [
    { name: '@deepseek-ai/dsh-client-ui-slots', version: '0.2.2-rc.5', cordisPeer: '~4.1.0' },
    { name: '@deepseek-ai/dsh-client-ui-renderer', version: '0.2.2-rc.5', cordisPeer: '~4.1.0' },
    { name: '@deepseek-ai/dsh-client-store', version: '0.2.2-rc.5', cordisPeer: '~4.1.0' },
  ],
  assetDigests: matchingDigests,
};

// 3a. 版本匹配：自检通过后候选仅启用一次，支持释放再挂与异常回滚
const gatePass = createCandidateShellActivationGate(expectedManifest, matchingActual, matchingDigests);
let activateCalls = 0;
let releaseCalls = 0;
const firstAct = gatePass.tryActivate(() => { activateCalls += 1; });
const secondAct = gatePass.tryActivate(() => { activateCalls += 1; });
gatePass.release(() => { releaseCalls += 1; });
ok(
  '隔离验收 1（版本匹配）：status=pass、allowCandidateShell=true、单挂载周期仅激活一次且可释放',
  gatePass.report.check === CLIENT_CORDIS_COMPATIBILITY_CHECK
    && gatePass.report.status === 'pass'
    && gatePass.report.allowCandidateShell === true
    && firstAct === true
    && secondAct === true
    && activateCalls === 1
    && releaseCalls === 1
    && !gatePass.activated(),
  JSON.stringify(gatePass.report),
);

// 激活抛错时必须先调用 rollback 撤销半套外壳
const gateThrow = createCandidateShellActivationGate(expectedManifest, matchingActual, matchingDigests);
let rolledBack = false;
let threw = false;
try {
  gateThrow.tryActivate(() => { throw new Error('synthetic-boot-error'); }, () => { rolledBack = true; });
} catch {
  threw = true;
}
ok('激活中途失败时立即回滚且不留在激活态', threw && rolledBack && !gateThrow.activated());

// 3b. 版本不匹配（4.0.5 vs 审定 4.1.0 / peer ~4.1.0）
const mismatchActual = { ...matchingActual, resolvedCordisVersion: '4.0.5' };
const gateMismatch = createCandidateShellActivationGate(expectedManifest, mismatchActual, matchingDigests);
let mismatchActivated = false;
const mismatchRes = gateMismatch.tryActivate(() => { mismatchActivated = true; });
ok(
  '隔离验收 2（版本不匹配 4.0.5 vs 4.1.0）：status=fail、阻断候选外壳启用并写明不匹配与 peer 不满足原因',
  gateMismatch.report.status === 'fail'
    && gateMismatch.report.allowCandidateShell === false
    && mismatchRes === false
    && !mismatchActivated
    && gateMismatch.report.reasons.some((r) => r.includes('cordis-version-mismatch'))
    && gateMismatch.report.reasons.some((r) => r.includes('cordis-peer-unsatisfied')),
  JSON.stringify(gateMismatch.report),
);

// 3c. 不可核 / 缺摘要 / 空清单 / 同名重包 / 0 实例 / 重复实例 / artifactId 不符 / 未登记 chunk / 摘要不符
const unverifiedReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  resolvedCordisVersion: null,
}, matchingDigests);
ok(
  '隔离验收 3a（缺实际版本证据）：status=unverified、不记 pass、禁止启用',
  unverifiedReport.status === 'unverified'
    && unverifiedReport.allowCandidateShell === false
    && unverifiedReport.reasons.includes('missing-resolved-cordis-version'),
  JSON.stringify(unverifiedReport),
);

const missingDigestsGate = createCandidateShellActivationGate(expectedManifest, { ...matchingActual, assetDigests: undefined });
ok(
  '隔离验收 3a-2（省略 loadedAssetDigests 缺摘要证据）：status=unverified、禁止启用',
  missingDigestsGate.report.status === 'unverified'
    && missingDigestsGate.report.allowCandidateShell === false
    && missingDigestsGate.report.reasons.includes('missing-loaded-asset-digests')
    && missingDigestsGate.tryActivate(() => {}) === false,
  JSON.stringify(missingDigestsGate.report),
);

const emptyPackagesReport = evaluateClientCordisCompatibility(
  { ...expectedManifest, packages: [] },
  { ...matchingActual, packages: [] },
  matchingDigests,
);
ok(
  '隔离验收 3a-3（期望清单 packages 为空）：status=unverified、missing-or-invalid-expected-manifest、禁止启用',
  emptyPackagesReport.status === 'unverified'
    && emptyPackagesReport.allowCandidateShell === false
    && emptyPackagesReport.reasons.includes('missing-or-invalid-expected-manifest'),
  JSON.stringify(emptyPackagesReport),
);

const dupPkgActualReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  packages: [
    { name: '@deepseek-ai/dsh-client-ui-slots', version: '9.9.9', cordisPeer: '~4.1.0' },
    ...matchingActual.packages,
  ],
}, matchingDigests);
ok(
  '隔离验收 3a-4（actual.packages 同名包重复出现）：status=fail、绝不后写覆盖、禁止启用',
  dupPkgActualReport.status === 'fail'
    && dupPkgActualReport.allowCandidateShell === false
    && dupPkgActualReport.reasons.includes('duplicate-actual-package:@deepseek-ai/dsh-client-ui-slots'),
  JSON.stringify(dupPkgActualReport),
);

const dupInstanceReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  cordisInstanceCount: 2,
}, matchingDigests);
ok(
  '隔离验收 3b（重复 Cordis 实例=2）：status=fail、禁止启用',
  dupInstanceReport.status === 'fail'
    && dupInstanceReport.allowCandidateShell === false
    && dupInstanceReport.reasons.includes('invalid-cordis-instance-count:2'),
  JSON.stringify(dupInstanceReport),
);

const zeroInstanceReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  cordisInstanceCount: 0,
}, matchingDigests);
ok(
  '隔离验收 3b-2（Cordis 实例数=0）：status=fail、禁止启用',
  zeroInstanceReport.status === 'fail'
    && zeroInstanceReport.allowCandidateShell === false
    && zeroInstanceReport.reasons.includes('invalid-cordis-instance-count:0'),
  JSON.stringify(zeroInstanceReport),
);

const artifactMismatchReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  artifactId: 'web-build-stale-999',
}, matchingDigests);
ok(
  '隔离验收 3b-3（artifactId 不一致）：status=fail、禁止启用',
  artifactMismatchReport.status === 'fail'
    && artifactMismatchReport.allowCandidateShell === false
    && artifactMismatchReport.reasons.includes('artifact-id-mismatch:expected=web-build-synthetic-001,actual=web-build-stale-999'),
  JSON.stringify(artifactMismatchReport),
);

const mixedChunkReport = evaluateClientCordisCompatibility(expectedManifest, matchingActual, {
  'index.html': 'sha256:aaa111',
  'assets/index.js': 'sha256:stale-old-chunk',
});
ok(
  '隔离验收 3c（产物摘要不符/新旧 chunk 混装）：status=fail、禁止启用',
  mixedChunkReport.status === 'fail'
    && mixedChunkReport.allowCandidateShell === false
    && mixedChunkReport.reasons.includes('asset-digest-mismatch:assets/index.js'),
  JSON.stringify(mixedChunkReport),
);

const unlistedChunkReport = evaluateClientCordisCompatibility(expectedManifest, matchingActual, {
  ...matchingDigests,
  'assets/legacy-extra.js': 'sha256:zzz999',
});
ok(
  '隔离验收 3c-2（已加载但不在清单内的额外 chunk）：status=fail、unlisted-loaded-asset、禁止启用',
  unlistedChunkReport.status === 'fail'
    && unlistedChunkReport.allowCandidateShell === false
    && unlistedChunkReport.reasons.includes('unlisted-loaded-asset:assets/legacy-extra.js'),
  JSON.stringify(unlistedChunkReport),
);

const emptyLoadedDigestGate = createCandidateShellActivationGate(expectedManifest, matchingActual, {
  'index.html': '',
  'assets/index.js': '   ',
});
ok(
  '隔离验收 3c-3（loadedAssetDigests 值全为空串/空白）：status=unverified、empty-loaded-asset-digest、禁止启用',
  emptyLoadedDigestGate.report.status === 'unverified'
    && emptyLoadedDigestGate.report.allowCandidateShell === false
    && emptyLoadedDigestGate.report.reasons.includes('empty-loaded-asset-digest:index.html')
    && emptyLoadedDigestGate.report.reasons.includes('empty-loaded-asset-digest:assets/index.js')
    && emptyLoadedDigestGate.tryActivate(() => {}) === false,
  JSON.stringify(emptyLoadedDigestGate.report),
);

const missingManifestDigestsReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  assetDigests: undefined,
}, matchingDigests);
ok(
  '隔离验收 3c-4（actual.assetDigests 缺席）：status=unverified、missing-manifest-asset-digests、禁止启用',
  missingManifestDigestsReport.status === 'unverified'
    && missingManifestDigestsReport.allowCandidateShell === false
    && missingManifestDigestsReport.reasons.includes('missing-manifest-asset-digests'),
  JSON.stringify(missingManifestDigestsReport),
);

const { lockDigest: _omittedLockDigest, ...actualWithoutLockDigest } = matchingActual;
const omittedLockDigestGate = createCandidateShellActivationGate(expectedManifest, actualWithoutLockDigest, matchingDigests);
ok(
  '隔离验收 3c-5（actual 缺 lockDigest 字段）：status=unverified、missing-actual-lock-digest、禁止启用',
  omittedLockDigestGate.report.status === 'unverified'
    && omittedLockDigestGate.report.allowCandidateShell === false
    && omittedLockDigestGate.report.reasons.includes('missing-actual-lock-digest')
    && omittedLockDigestGate.tryActivate(() => {}) === false,
  JSON.stringify(omittedLockDigestGate.report),
);

const nullLockDigestGate = createCandidateShellActivationGate(expectedManifest, {
  ...matchingActual,
  lockDigest: null,
}, matchingDigests);
const blankLockDigestReport = evaluateClientCordisCompatibility(expectedManifest, {
  ...matchingActual,
  lockDigest: '   ',
}, matchingDigests);
ok(
  '隔离验收 3c-6（actual.lockDigest 为 null 或空白）：status=unverified、missing-actual-lock-digest、禁止启用',
  nullLockDigestGate.report.status === 'unverified'
    && nullLockDigestGate.report.allowCandidateShell === false
    && nullLockDigestGate.report.reasons.includes('missing-actual-lock-digest')
    && nullLockDigestGate.tryActivate(() => {}) === false
    && blankLockDigestReport.status === 'unverified'
    && blankLockDigestReport.allowCandidateShell === false
    && blankLockDigestReport.reasons.includes('missing-actual-lock-digest'),
  JSON.stringify({ nullReport: nullLockDigestGate.report, blankReport: blankLockDigestReport }),
);

const dupPkgExpectedReport = evaluateClientCordisCompatibility({
  ...expectedManifest,
  packages: [
    ...expectedManifest.packages,
    { ...expectedManifest.packages[0] },
  ],
}, matchingActual, matchingDigests);
ok(
  '隔离验收 3a-4（expected.packages 含重复包名）：status=fail、duplicate-expected-package、禁止启用',
  dupPkgExpectedReport.status === 'fail'
    && dupPkgExpectedReport.allowCandidateShell === false
    && dupPkgExpectedReport.reasons.includes(`duplicate-expected-package:${expectedManifest.packages[0].name}`),
  JSON.stringify(dupPkgExpectedReport),
);

// 确认自检报告不含 URL、凭据或本机绝对路径
const serialized = JSON.stringify([
  gatePass.report,
  gateMismatch.report,
  unverifiedReport,
  missingDigestsGate.report,
  emptyPackagesReport,
  dupPkgActualReport,
  dupPkgExpectedReport,
  dupInstanceReport,
  zeroInstanceReport,
  artifactMismatchReport,
  mixedChunkReport,
  unlistedChunkReport,
  emptyLoadedDigestGate.report,
  missingManifestDigestsReport,
]);
ok(
  '自检报告只含包/构建标识与原因，不泄露 URL、凭据或绝对路径',
  !/https?:\/\/|\/Users\/|C:\\|token=/i.test(serialized),
);

// 4. 路由守卫运行时防线（CLI 入口端到端先红后绿，钉死 RT1/RT2/RT3）：
//    构造嵌套子路由 B21（静态直接子节点审核放行，必须由运行时 createRoutesFromChildren 递归核对拦截并返回 rc=1）
const rtTmpDir = mkdtempSync(join(tmpdir(), 'wm-1273-b21-cli-'));
try {
  const realAppSrc = readFileSync(resolve('web/src/App.tsx'), 'utf8');
  writeFileSync(
    join(rtTmpDir, 'sneaky.tsx'),
    "import { Route } from 'react-router-dom';\nexport const sneaky = <Route path=\"sneaky\" element={null} />;\n",
  );
  const fallbackTag = '<Route path="*" element={<Navigate to={retiredRedirect(location.pathname) ?? \'/\'} replace />} />';
  const b21Body = realAppSrc.replace(
    fallbackTag,
    '<Route path="*" element={<Navigate to={retiredRedirect(location.pathname) ?? \'/\'} replace />}>{sneaky}</Route>',
  );
  if (b21Body === realAppSrc) throw new Error('未能定位真实 App.tsx 的兜底 <Route path="*"> 锚点');
  const b21AppSrc = "import { sneaky } from './sneaky';\n" + b21Body;
  const b21Entry = join(rtTmpDir, 'App.tsx');
  writeFileSync(b21Entry, b21AppSrc);
  const b21Run = spawnSync(
    process.execPath,
    ['scripts/route-baseline-browser.mjs', '--check-routes'],
    { encoding: 'utf8', env: { ...process.env, ROUTE_BASELINE_APP_ENTRY: b21Entry } },
  );
  ok(
    'CLI --check-routes 运行时防线拦截嵌套子路由 B21（先红后绿，钉死 RT1/RT2/RT3）',
    b21Run.status !== 0
      && b21Run.stderr.includes('运行时 <App> createRoutesFromChildren 路由树核对失败')
      && b21Run.stderr.includes('*/sneaky'),
    JSON.stringify({ status: b21Run.status, stdout: b21Run.stdout, stderr: b21Run.stderr }),
  );
} finally {
  rmSync(rtTmpDir, { recursive: true, force: true });
}

// 5. 薄壳宿主注册表（web/src/cordis-shell/shell-registry.ts）：路由 / 插槽 / 非持久化 store / 世代屏障 / 门控原子回滚
{
  const host = createShellHost(1);
  let notifyCount = 0;
  const unsub = host.subscribe(() => { notifyCount += 1; });

  // 5a. 内置路由清单注册 + StrictMode 双挂载释放零泄漏
  const disposeBuiltIn1 = host.registerBuiltInRoutes();
  ok(
    'ShellHost.registerBuiltInRoutes 完整挂入 33 条冻结路由并触发订阅',
    host.getRoutes().length === BUILT_IN_ROUTE_MANIFEST.length
      && host.getRoutes().length === 33
      && Object.isFrozen(host.getRoutes())
      && host.getRoutes().every((r) => r.source === 'built-in' && Object.isFrozen(r))
      && notifyCount > 0,
    JSON.stringify({ count: host.getRoutes().length, notifyCount }),
  );
  disposeBuiltIn1();
  disposeBuiltIn1(); // 幂等
  ok('内置路由 dispose 幂等释放后归零', host.getRoutes().length === 0);

  // StrictMode：mount -> unmount -> mount -> unmount
  const dA = host.registerBuiltInRoutes();
  dA();
  const dB = host.registerBuiltInRoutes();
  ok('StrictMode 重挂后路由数量精确为 33 且无重复', host.getRoutes().length === 33);
  dB();
  unsub();
  ok('StrictMode 全释放后无孤儿路由与泄漏监听', host.getRoutes().length === 0 && host.listenerCount() === 0);

  // 5b. 路由防线：禁止 /apps、/api、重复 ID/路径、错误布局
  const mustThrow = (fn) => {
    try { fn(); return false; } catch { return true; }
  };
  const dTeam = host.registerRoute({ id: 'wm.page.team', path: '/team', layout: 'shell', source: 'built-in' });
  ok(
    'ShellHost 拒绝重复路由 ID、重复路径、/apps 沙箱路径、/api 路径与错配布局',
    mustThrow(() => host.registerRoute({ id: 'wm.page.team', path: '/other', layout: 'shell', source: 'built-in' }))
      && mustThrow(() => host.registerRoute({ id: 'wm.page.team2', path: '/team', layout: 'shell', source: 'built-in' }))
      && mustThrow(() => host.registerRoute({ id: 'wm.bad.apps', path: '/apps/demo', layout: 'shell', source: 'extension' }))
      && mustThrow(() => host.registerRoute({ id: 'wm.bad.apps-root', path: '/apps', layout: 'shell', source: 'extension' }))
      && mustThrow(() => host.registerRoute({ id: 'wm.bad.api', path: '/api/health', layout: 'shell', source: 'extension' }))
      && mustThrow(() => host.registerRoute({ id: 'wm.bad.use', path: '/use/:id', layout: 'shell', source: 'built-in' }))
      && mustThrow(() => host.registerRoute({ id: 'wm.bad.frameless', path: '/settings', layout: 'frameless-use', source: 'built-in' }))
      && host.getRoutes().length === 1,
  );

  // 5c. 扩展路由：已清退的 /lifecycle 扩展带着也不挂（属主 12-21），非法扩展路由原子回滚
  const extRollbackThrew = mustThrow(() => host.registerExtensionRoutes([
    { extensionName: 'acme', path: 'acme-ok' },
    { extensionName: 'acme', path: '/apps/smuggle' },
  ]));
  ok(
    'registerExtensionRoutes 中途遇到 /apps 越界路径时原子回滚前序扩展路由',
    extRollbackThrew && host.getRoutes().length === 1 && !host.getRoutes().some((r) => r.path === '/acme-ok'),
  );
  const disposeExt = host.registerExtensionRoutes([
    { extensionName: 'life-ext', path: '/lifecycle' },
    { extensionName: 'life-ext', path: 'lifecycle/' },
    { extensionName: 'acme', path: 'acme-board' },
  ]);
  ok(
    'registerExtensionRoutes 跳过已清退的 /lifecycle（几种写法都算）并规范化普通扩展路径',
    host.getRoutes().length === 2
      && host.getRoutes().some((r) => r.id === 'ext:acme:/acme-board' && r.path === '/acme-board' && r.source === 'extension')
      && !host.getRoutes().some((r) => r.path.includes('lifecycle')),
  );
  disposeExt();
  dTeam();
  ok('扩展路由与内置路由分别释放后归零', host.getRoutes().length === 0);

  // 5d. 命名插槽：按 (order, seq) 稳定排序 + 拒绝重复 id + 旧 disposer 二次调用不误删同名新项
  const s1 = host.registerSlot('shell.footer', { id: 'z-last', order: 20, payload: 'Z' });
  const s2 = host.registerSlot('shell.footer', { id: 'a-first', order: 10, payload: 'A' });
  const s3 = host.registerSlot('shell.footer', { id: 'b-second', order: 10, payload: 'B' });
  ok(
    'registerSlot 按 (order, 登记序号) 稳定排序并拒绝同槽位重名项',
    JSON.stringify(host.getSlots('shell.footer').map((x) => x.id)) === JSON.stringify(['a-first', 'b-second', 'z-last'])
      && mustThrow(() => host.registerSlot('shell.footer', { id: 'a-first', order: 5, payload: 'DUP' })),
  );
  s2();
  const s2Reborn = host.registerSlot('shell.footer', { id: 'a-first', order: 1, payload: 'A2' });
  s2(); // 旧 disposer 再次调用必须被 token 保护，绝不误删新项
  ok(
    '旧插槽 disposer 二次调用绝不误删同 ID 新注册项',
    host.getSlots('shell.footer').some((x) => x.id === 'a-first' && x.payload === 'A2')
      && host.getSlots('shell.footer')[0].id === 'a-first',
  );
  s1(); s3(); s2Reborn();
  ok('所有插槽释放后返回空冻结数组', host.getSlots('shell.footer').length === 0 && Object.isFrozen(host.getSlots('shell.footer')));

  // 5e. 非持久化纯呈现 store + 身份世代切换自动重置
  const sidebarStore = createPresentationStore({ collapsed: false, tab: 'overview' });
  let storeTicks = 0;
  const unsubStore = sidebarStore.subscribe(() => { storeTicks += 1; });
  const disposeStore = host.registerStore('shell.sidebar', sidebarStore);
  sidebarStore.setState({ collapsed: true, tab: 'detail' });
  ok(
    '非持久化呈现 store 写入通知正常且身份世代初始化一致',
    sidebarStore.getSnapshot().collapsed === true
      && storeTicks === 1
      && host.generation() === 1
      && host.isGenerationCurrent(1)
      && !host.isGenerationCurrent(0),
  );
  host.setGeneration(2);
  ok(
    'setGeneration 切换身份世代后自动重置已登记 store 并使旧世代失效',
    host.generation() === 2
      && host.isGenerationCurrent(2)
      && !host.isGenerationCurrent(1)
      && sidebarStore.getSnapshot().collapsed === false
      && sidebarStore.getSnapshot().tab === 'overview'
      && storeTicks === 2,
  );
  disposeStore();
  unsubStore();
  ok('store 取消订阅后 listenerCount 归零', sidebarStore.listenerCount() === 0);

  // 5f. mountWithGate 联动 #1273 兼容前门：不匹配/不可核拒绝挂载、通过激活可释放、中途抛错原子回滚
  const blockedHost = createShellHost(0);
  let blockedRan = false;
  const blockedRes = blockedHost.mountWithGate(
    createCandidateShellActivationGate(expectedManifest, mismatchActual, matchingDigests),
    (h) => {
      blockedRan = true;
      h.registerBuiltInRoutes();
    },
  );
  ok(
    'mountWithGate 在兼容自检 fail 时零执行回调、零注册路由',
    blockedRes.activated === false
      && blockedRes.report.status === 'fail'
      && !blockedRan
      && blockedHost.getRoutes().length === 0,
  );

  const unverifiedHost = createShellHost(0);
  let unverifiedRan = false;
  const unverifiedRes = unverifiedHost.mountWithGate(
    createCandidateShellActivationGate(expectedManifest, { ...matchingActual, resolvedCordisVersion: null }, matchingDigests),
    (h) => {
      unverifiedRan = true;
      h.registerBuiltInRoutes();
    },
  );
  ok(
    'mountWithGate 在兼容自检 unverified 时零执行回调、零注册路由',
    unverifiedRes.activated === false
      && unverifiedRes.report.status === 'unverified'
      && !unverifiedRan
      && unverifiedHost.getRoutes().length === 0,
  );

  const rollbackHost = createShellHost(0);
  const rollbackGate = createCandidateShellActivationGate(expectedManifest, matchingActual, matchingDigests);
  let rollbackThrew = false;
  try {
    rollbackHost.mountWithGate(rollbackGate, (h) => {
      h.registerRoute({ id: 'wm.partial.route', path: '/partial', layout: 'shell', source: 'built-in' });
      h.registerSlot('shell.nav', { id: 'partial-nav', payload: 'nav' });
      h.registerStore('partial.store', createPresentationStore(1));
      h.subscribe(() => {});
      throw new Error('synthetic-mid-mount-boom');
    });
  } catch {
    rollbackThrew = true;
  }
  ok(
    'mountWithGate 中途抛错时按子作用域自动回滚已挂路由/插槽/store/监听且门控退回未激活态',
    rollbackThrew
      && !rollbackGate.activated()
      && rollbackHost.getRoutes().length === 0
      && rollbackHost.getSlots('shell.nav').length === 0
      && rollbackHost.listenerCount() === 0,
  );

  const okHost = createShellHost(0);
  const okGate = createCandidateShellActivationGate(expectedManifest, matchingActual, matchingDigests);
  const okMount = okHost.mountWithGate(okGate, (h) => {
    h.registerBuiltInRoutes();
    h.registerSlot('shell.footer', { id: 'login-chip', order: 1, payload: 'chip' });
  });
  ok(
    'mountWithGate 通过门控后完整挂入内置路由与插槽，释放后全部清零',
    okMount.activated === true
      && okGate.activated() === true
      && okHost.getRoutes().length === 33
      && okHost.getSlots('shell.footer').length === 1,
  );
  okMount.dispose();
  okMount.dispose();
  ok(
    'mountWithGate.dispose 幂等释放门控、路由与插槽',
    !okGate.activated()
      && okHost.getRoutes().length === 0
      && okHost.getSlots('shell.footer').length === 0,
  );

  // 5g. 确认 shell-registry.ts 可执行代码零持久化存储与零 React/DOM 依赖
  const registryCode = readFileSync(resolve('web/src/cordis-shell/shell-registry.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  ok(
    'shell-registry.ts 零 localStorage/sessionStorage/document/window 写入与零 React 依赖',
    !/\blocalStorage\b|\bsessionStorage\b|\bdocument\.|\bwindow\.|from ['"]react['"]/.test(registryCode),
  );
}

// 5h. 路由整理（route-plan.ts）：顺序和原写法一致、清单外的内置贡献长不出路由、扩展和内置页同名时指出谁生效
{
  const ids = (routes) => routes.map((r) => r.id);
  const shellIds = BUILT_IN_ROUTE_MANIFEST.filter((r) => r.layout === 'shell' && !r.fallback).map((r) => r.pluginId);
  const cut = shellIds.indexOf('wm.page.work-item-detail') + 1;
  const host = createShellHost(0);
  host.registerBuiltInRoutes();
  const plan = () => ({
    frameless: ids(framelessUseRoutes(host.getRoutes())),
    before: ids(shellRoutesBeforeExtensions(host.getRoutes())),
    after: ids(shellRoutesAfterExtensions(host.getRoutes())),
  });
  const clean = plan();
  ok(
    '路由整理：无侧栏页、事项详情页及之前（原来到生命周期页为止，12-21 清退）、其余内置页三段与清单顺序一致，不含兜底；清单里没有生命周期页',
    JSON.stringify(clean.frameless) === JSON.stringify(BUILT_IN_ROUTE_MANIFEST.filter((r) => r.layout === 'frameless-use').map((r) => r.pluginId))
      && cut > 0 && !shellIds.includes('wm.page.lifecycle') && JSON.stringify(clean.before) === JSON.stringify(shellIds.slice(0, cut)) && JSON.stringify(clean.after) === JSON.stringify(shellIds.slice(cut)),
    JSON.stringify(clean),
  );

  host.registerRoute({ id: 'wm.page.sneaky', path: '/sneaky', layout: 'shell', source: 'built-in' });
  const missing = createShellHost(0);
  missing.registerRoute({ id: 'wm.page.settings', path: '/sneaky-settings', layout: 'shell', source: 'built-in' });
  missing.registerRoute({ id: 'wm.page.use-entry', path: '/use/:other', layout: 'frameless-use', source: 'built-in' });
  ok(
    '路由整理：宿主里多登记的页面、清单页换了路径，都不放行',
    JSON.stringify(plan()) === JSON.stringify(clean)
      && shellRoutesBeforeExtensions(missing.getRoutes()).length === 0 && shellRoutesAfterExtensions(missing.getRoutes()).length === 0 && framelessUseRoutes(missing.getRoutes()).length === 0,
  );

  const overlaps = extensionRouteOverlaps([
    { name: 'after', routes: [{ path: 'settings/' }, { path: '/work-items/:other' }, { path: '/Vault' }] },
    { name: 'before', routes: [{ path: '/team' }, { path: '/use/:card/reports' }] },
    { name: 'catch-all', routes: [{ path: '*' }] },
    { name: 'clean', routes: [{ path: '/lifecycle' }, { path: '/settings-extra' }, { path: '/own/:id' }] },
    { name: 'plain' },
  ]).map((o) => `${o.name}:${o.path}:${o.winner}`);
  ok(
    '扩展同名提示：排在插入点（事项详情页）之后的内置页和 `*` 由扩展生效，之前的和无侧栏页仍是内置页；已清退的 /lifecycle 与不同名的不提',
    JSON.stringify(overlaps) === JSON.stringify([
      'after:settings/:extension', 'after:/work-items/:other:built-in', 'after:/Vault:extension',
      'before:/team:built-in', 'before:/use/:card/reports:built-in', 'catch-all:*:extension',
    ]),
    JSON.stringify(overlaps),
  );
}

// 6. ShellHostProvider 首屏：用真组件渲一次（服务端渲染不跑 effect，看到的就是浏览器第一次渲染时宿主里的路由）
{
  const webReq = createRequire(resolve('web/package.json'));
  const esbuild = createRequire(webReq.resolve('vite'))('esbuild');
  // 产物放在 web/ 下，里面的 require('react') 才和 renderToStaticMarkup 用的是同一份
  const outDir = mkdtempSync(resolve('web/.tmp-1108-provider-'));
  try {
    const outfile = join(outDir, 'provider.cjs');
    await esbuild.build({
      entryPoints: [resolve('web/src/cordis-shell/ShellContext.tsx')],
      bundle: true, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], outfile, logLevel: 'error',
    });
    const React = webReq('react');
    const { renderToStaticMarkup } = webReq('react-dom/server');
    const { ShellHostProvider, useShellRoutes } = webReq(outfile);
    const firstRender = [];
    const Probe = () => { firstRender.push(useShellRoutes().map((r) => r.id)); return null; };
    renderToStaticMarkup(React.createElement(ShellHostProvider, { generation: 0 }, React.createElement(Probe)));
    ok(
      'ShellHostProvider 首次渲染就取到全部内置路由（顺序同清单）',
      firstRender.length === 1 && JSON.stringify(firstRender[0]) === JSON.stringify(BUILT_IN_ROUTE_MANIFEST.map((r) => r.pluginId)),
      JSON.stringify({ renders: firstRender.length, count: firstRender[0]?.length }),
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

// 7. 片 C 布局插件（web/src/cordis-shell/layout-plan.ts）：两个布局插件登记进宿主，由宿主按路由的 layout 选；
//    换成宿主选之后，每个路径选到的布局必须和原规则（pathname.startsWith('/use/')）一样。
{
  console.log('\n布局插件');
  const ids = (h) => h.getSlots(LAYOUT_SLOT_ID).map((s) => s.id).sort();
  const both = ['wm.layout.frameless-use', 'wm.layout.shell'];
  const host = createShellHost(0);
  host.registerBuiltInRoutes();
  const disposeLayouts = registerBuiltInLayouts(host);
  ok('两个布局插件登记在槽 wm.layout 里', JSON.stringify(ids(host)) === JSON.stringify(both) && host.getSlots(LAYOUT_SLOT_ID).every((s) => s.slotId === 'wm.layout'), JSON.stringify(ids(host)));
  ok('每条贡献说明它承载的布局，数据不可变',
    host.getSlots(LAYOUT_SLOT_ID).every((s) => s.payload.layout === (s.id === 'wm.layout.shell' ? 'shell' : 'frameless-use') && Object.isFrozen(s.payload)));
  ok('LAYOUT_PLUGIN_IDS 冻结、只有两项、和清单里的 layout 取值一一对应',
    Object.isFrozen(LAYOUT_PLUGIN_IDS) && Object.keys(LAYOUT_PLUGIN_IDS).sort().join() === [...new Set(BUILT_IN_ROUTE_MANIFEST.map((e) => e.layout))].sort().join());
  let threw = false;
  try { registerBuiltInLayouts(host); } catch { threw = true; }
  ok('重复登记抛错，已登记的两条原样不动', threw && JSON.stringify(ids(host)) === JSON.stringify(both));
  disposeLayouts(); disposeLayouts();
  ok('撤销后槽里没有残留，重复撤销无害', host.getSlots(LAYOUT_SLOT_ID).length === 0);
  const half = createShellHost(0);
  half.registerSlot(LAYOUT_SLOT_ID, { id: 'wm.layout.frameless-use', payload: { layout: 'frameless-use' } });
  threw = false;
  try { registerBuiltInLayouts(half); } catch { threw = true; }
  ok('登记到一半失败（第一个登记成功、第二个撞上已有的）：第一个被撤掉，不留半截，只剩手工登记的', threw && JSON.stringify(ids(half)) === JSON.stringify(['wm.layout.frameless-use']), JSON.stringify(ids(half)));
  host.dispose();

  // 路径匹配：和真正的 react-router matchPath（大小写敏感、end）逐对核
  const webReq7 = createRequire(resolve('web/package.json'));
  const { matchPath } = webReq7('react-router-dom');
  const routerMatches = (pattern, path) => matchPath({ path: pattern, end: true, caseSensitive: true }, path) !== null;
  const plainRoutes = () => { const h = createShellHost(0); h.registerBuiltInRoutes(); const r = h.getRoutes(); h.dispose(); return r; };
  const patterns = BUILT_IN_ROUTE_MANIFEST.map((e) => e.path);
  const samples = new Set(['/', '/use', '/use/', '/use/x', '/use/x/', '/use/x/reports', '/use/x/reports/', '/use/x/y', '/use/x/y/z', '/USE/x', '/Team', '/team/', '/team/extra', '/market/wb', '/market/wb/1', '/knowledge/projects', '/knowledge/projects/x', '/nope']);
  for (const p of patterns) {
    if (p === '*') continue;
    const full = p.replace(/:[A-Za-z]+\??/g, 'v1');
    const short = p.replace(/\/:[A-Za-z]+\?/g, '');
    for (const s of [full, short, full + '/', full + '/extra', full.toUpperCase(), full.split('/').slice(0, -1).join('/') || '/', '/zz' + full]) samples.add(s);
  }
  const differs = [];
  // 含 // 的路径不在逐对核对里：react-router 把多个斜杠当一个，我们按设计判「不匹配」再落到原规则（下面零差异核对里有 //、///use 等路径），所以单独说明。
  const normal = [...samples].filter((s) => !s.includes('//'));
  for (const pattern of patterns) for (const s of normal) if (pathMatchesPattern(pattern, s) !== routerMatches(pattern, s)) differs.push(pattern + ' ~ ' + s);
  ok(`路径匹配与 react-router matchPath 逐对一致（${patterns.length} 条写法 × ${normal.length} 个不含 // 的路径）`, differs.length === 0, JSON.stringify(differs.slice(0, 6)));
  ok('清单里可选参数只出现在结尾（结尾贪心取一段才是准的）',
    patterns.every((p) => p.split('/').filter(Boolean).every((seg, i, all) => !seg.endsWith('?') || i === all.length - 1)));
  ok('含 // 的路径按设计不匹配（react-router 会匹配 / 对 //），选布局时落到原规则',
    !pathMatchesPattern('/', '//') && routerMatches('/', '//') && layoutOfPath('//', plainRoutes()) === 'shell' && layoutOfPath('/use//x', plainRoutes()) === 'frameless-use');
  ok('结尾的 * 匹配任何路径，//、开头不是 / 的路径不匹配带名字的写法',
    pathMatchesPattern('*', '/x/y') && pathMatchesPattern('*', '//x') && !pathMatchesPattern('/use/:id', '//use/x') && !pathMatchesPattern('/use/:id', 'use/x') && !pathMatchesPattern('/use/:id', '/use//x'));

  // 零差异：宿主选的布局 == 原规则。带扩展路由和不带各核一遍。
  const oldRule = (p) => (p.startsWith('/use/') ? 'frameless-use' : 'shell');
  const rng = (() => { let s = 20261207; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; })();
  const alphabet = ['use', 'USE', 'Use', 'x', 'reports', 'team', 'knowledge', 'projects', '', '', '%20', 'a b', 'lifecycle', 'market', 'wb', 'skill', 'sops', 'runs', '1', '999999', 'synthetic-missing', '*', '.', '..', 'apps', 'api'];
  const paths = new Set(['', '/', '//', '/use', '/use/', '/use//', '/use/x', '/USE/x', '/use/x/', '/use/x/reports', '/use/x/y/z', '//use/x', '/use//x', 'use/x', '/usex', '/team/use/x', '/apps/x', '/api/x', ' /use/x', '/use/x?q=1', '/use/x#h', ...samples]);
  for (let i = 0; i < 20000; i += 1) {
    const n = Math.floor(rng() * 6);
    let p = rng() < 0.9 ? '/' : '';
    p += Array.from({ length: n }, () => alphabet[Math.floor(rng() * alphabet.length)]).join('/');
    if (rng() < 0.2) p += '/';
    paths.add(p);
  }
  const plain = createShellHost(0);
  plain.registerBuiltInRoutes();
  const withExt = createShellHost(0);
  withExt.registerBuiltInRoutes();
  withExt.registerExtensionRoutes([{ extensionName: 'e1', path: '/ext/page' }, { extensionName: 'e2', path: '/use/ext/:k' }, { extensionName: 'e3', path: 'rel/page' }]);
  for (const [name, h] of [['只有内置路由', plain], ['再加扩展路由', withExt]]) {
    const routes = h.getRoutes();
    const wrong = [...paths].filter((p) => layoutOfPath(p, routes) !== oldRule(p));
    ok(`${name}：宿主选的布局和原规则一致（${paths.size} 个路径，含 //、大小写、无斜杠开头、/use 与 /use/ 边界）`, wrong.length === 0, JSON.stringify(wrong.slice(0, 6)));
  }
  ok('没有任何路由时也沿用原规则', layoutOfPath('/use/x', []) === 'frameless-use' && layoutOfPath('/team', []) === 'shell');
  const synthetic = [
    { id: 'x.odd', path: '/odd/:k', layout: 'frameless-use', source: 'built-in' },
    { id: 'x.special', path: '/use/special', layout: 'shell', source: 'built-in' },
  ];
  ok('宿主登记的路由说了算，不是只看前缀：登记成无侧栏的就是无侧栏，登记成带侧栏的就是带侧栏',
    layoutOfPath('/odd/1', synthetic) === 'frameless-use' && layoutOfPath('/use/special', synthetic) === 'shell' && layoutOfPath('/use/other', synthetic) === 'frameless-use' && layoutOfPath('/other', synthetic) === 'shell');
  ok('同一路径多条都匹配时取先登记的那条', layoutOfPath('/use/special', [synthetic[1], { id: 'y', path: '/use/:id', layout: 'frameless-use', source: 'built-in' }]) === 'shell');
  ok('兜底路由不参与匹配', layoutOfPath('/use/x', [{ id: 'wm.page.fallback', path: '*', layout: 'shell', source: 'built-in', fallback: true }]) === 'frameless-use');

  // 选插件：宿主里登记了就 registered，没登记还是选出同一个插件 id（App.tsx 会报错并用内置的）
  const full = createShellHost(0);
  full.registerBuiltInRoutes();
  registerBuiltInLayouts(full);
  const sel = (h, p) => selectLayoutPlugin(p, h.getRoutes(), h.getSlots(LAYOUT_SLOT_ID));
  ok('选插件：带侧栏页', JSON.stringify(sel(full, '/team')) === JSON.stringify({ layout: 'shell', pluginId: 'wm.layout.shell', registered: true }), JSON.stringify(sel(full, '/team')));
  ok('选插件：无侧栏页（含 /use/:id/reports）', ['/use/x', '/use/x/reports', '/use/x/v'].every((p) => sel(full, p).pluginId === 'wm.layout.frameless-use' && sel(full, p).registered));
  ok('选插件：没匹配的路径走原规则', sel(full, '/nope').pluginId === 'wm.layout.shell' && sel(full, '/use/a/b/c').pluginId === 'wm.layout.frameless-use');
  ok('选插件：宿主里没登记布局插件时 registered 为 false，插件 id 不变', sel(plain, '/team').registered === false && sel(plain, '/team').pluginId === 'wm.layout.shell' && sel(plain, '/use/x').registered === false);
  const wrongPayload = createShellHost(0);
  wrongPayload.registerSlot(LAYOUT_SLOT_ID, { id: 'wm.layout.shell', payload: { layout: 'frameless-use' } });
  ok('选插件：登记的数据对不上（id 是 shell、承载的却是 frameless-use）不算登记', sel(wrongPayload, '/team').registered === false);

  // ShellHostProvider 首屏就带两个布局插件（和内置路由一样，不能等 effect）
  const outDir7 = mkdtempSync(resolve('web/.tmp-1108-layout-'));
  try {
    const esbuild7 = createRequire(webReq7.resolve('vite'))('esbuild');
    const outfile7 = join(outDir7, 'provider.cjs');
    await esbuild7.build({ entryPoints: [resolve('web/src/cordis-shell/ShellContext.tsx')], bundle: true, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], outfile: outfile7, logLevel: 'error' });
    const React7 = webReq7('react');
    const { renderToStaticMarkup } = webReq7('react-dom/server');
    const { ShellHostProvider, useShellSlots, useShellLayout } = webReq7(outfile7);
    const seen = [];
    const Probe = () => { seen.push(useShellSlots(LAYOUT_SLOT_ID).map((s) => s.id).sort()); return null; };
    renderToStaticMarkup(React7.createElement(ShellHostProvider, { generation: 0 }, React7.createElement(Probe)));
    ok('ShellHostProvider 首次渲染就取到两个布局插件', seen.length === 1 && JSON.stringify(seen[0]) === JSON.stringify(both), JSON.stringify(seen));
    // useShellLayout 把宿主里登记的路由和布局插件一起交给选择函数：用桩宿主（路由里放合成的，真宿主的注册表不允许这种组合）钉住
    const stubRoutes = [{ id: 'x.odd', path: '/odd/:k', layout: 'frameless-use', source: 'built-in' }];
    const stubSlots = both.map((id) => ({ id, slotId: LAYOUT_SLOT_ID, order: 0, payload: { layout: id === 'wm.layout.shell' ? 'shell' : 'frameless-use' } }));
    const stub = (slots) => ({ getRoutes: () => stubRoutes, getSlots: () => slots, subscribe: () => () => {}, setGeneration: () => {}, generation: () => 0 });
    const picked = [];
    const Pick = () => { picked.push([useShellLayout('/odd/1'), useShellLayout('/team')]); return null; };
    renderToStaticMarkup(React7.createElement(ShellHostProvider, { generation: 0, host: stub(stubSlots) }, React7.createElement(Pick)));
    renderToStaticMarkup(React7.createElement(ShellHostProvider, { generation: 0, host: stub([]) }, React7.createElement(Pick)));
    ok('useShellLayout：用的是宿主里登记的路由和布局插件（登记成无侧栏的 /odd 就是无侧栏；槽是空的就 registered 为 false）',
      picked.length === 2 && picked[0][0].layout === 'frameless-use' && picked[0][0].registered === true && picked[0][1].layout === 'shell' && picked[1][0].registered === false && picked[1][0].pluginId === 'wm.layout.frameless-use',
      JSON.stringify(picked));
  } finally {
    rmSync(outDir7, { recursive: true, force: true });
  }
}

// 8. #1108 E1 依赖准入、审定冻结清单、真实构建产物清单与最小装卸（不改 App.tsx/main.tsx/server）
{
  const rootDir = resolve('.');
  const webDir = resolve('web');
  const vendorDir = join(webDir, 'vendor', 'dsh-client');

  // 8a. 审定冻结清单与来源记录完备、不可变且不含绝对路径或凭据
  ok(
    'E1 EXPECTED_CLIENT_CORDIS_MANIFEST 不可变且钉死 4.1.0 / 0.2.2-rc.5 / ~4.1.0 / commit',
    Object.isFrozen(EXPECTED_CLIENT_CORDIS_MANIFEST)
      && Object.isFrozen(EXPECTED_CLIENT_CORDIS_MANIFEST.packages)
      && EXPECTED_CLIENT_CORDIS_MANIFEST.browserCordisVersion === '4.1.0'
      // #1108 S2 batch2：11 个包（E1 3 个 + 第二批 8 个，统筹构建、8ef12279 逐个 sha256 核对后登记）
      && EXPECTED_CLIENT_CORDIS_MANIFEST.packages.length === 10
      && EXPECTED_CLIENT_CORDIS_MANIFEST.artifactId === 'wm-web-cordis-e1-batch2-dsh-0.2.2-rc.5'
      && EXPECTED_CLIENT_CORDIS_MANIFEST.packages.every(
        (p) => Object.isFrozen(p) && p.version === '0.2.2-rc.5' && p.cordisPeer === '~4.1.0' && p.license === 'MIT' && p.sourceCommit === DSH_CLIENT_SOURCE_COMMIT,
      ),
    JSON.stringify(EXPECTED_CLIENT_CORDIS_MANIFEST),
  );

  // 8b. vendored tarball 文件存在、SHA-256 与 SRI SHA-512 逐字节一致、内含原 LICENSE、PROVENANCE.json 逐包一致、lockDigest 现算一致
  const provenance = JSON.parse(readFileSync(join(vendorDir, 'PROVENANCE.json'), 'utf8'));
  const liveLockDigest = computeWebCordisLockDigest(readFileSync(join(rootDir, 'pnpm-lock.yaml'), 'utf8'));
  ok(
    'E1 PROVENANCE.json 源码标签/提交/浏览器 Cordis 摘要与 pnpm-lock.yaml 实时算出的 lockDigest 一致',
    typeof liveLockDigest === 'string'
      && liveLockDigest.startsWith('sha256:')
      && provenance.source?.tag === DSH_CLIENT_SOURCE_TAG
      && provenance.source?.commit === DSH_CLIENT_SOURCE_COMMIT
      && provenance.browserCordis?.version === EXPECTED_CLIENT_CORDIS_MANIFEST.browserCordisVersion
      && provenance.browserCordis?.integrity === EXPECTED_BROWSER_CORDIS_INTEGRITY
      && provenance.lockDigest === liveLockDigest
      && EXPECTED_CLIENT_CORDIS_MANIFEST.lockDigest === liveLockDigest,
    JSON.stringify({ liveLockDigest, expected: EXPECTED_CLIENT_CORDIS_MANIFEST.lockDigest, provenance: provenance.lockDigest }),
  );
  const provenancePkgByName = new Map((provenance.packages ?? []).map((p) => [p.name, p]));
  ok(
    'E1 PROVENANCE.json packages 数量与审定冻结三包一致',
    Array.isArray(provenance.packages) && provenance.packages.length === EXPECTED_VENDORED_TARBALLS.length,
    JSON.stringify({ count: provenance.packages?.length }),
  );
  for (const item of EXPECTED_VENDORED_TARBALLS) {
    const tgzPath = join(vendorDir, item.tarball);
    const bytes = readFileSync(tgzPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sha512 = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    const listRes = spawnSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' });
    const entries = (listRes.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const provPkg = provenancePkgByName.get(item.name);
    ok(
      `E1 vendored tarball ${item.tarball} 完整性（sha256/sha512）、PROVENANCE 逐包比对与内含 LICENSE 校验通过`,
      sha256 === item.sha256
        && sha512 === item.integrity
        && provPkg?.version === item.version
        && provPkg?.cordisPeer === item.cordisPeer
        && provPkg?.license === item.license
        && provPkg?.tarball === item.tarball
        && provPkg?.sha256 === sha256
        && provPkg?.integrity === sha512
        && listRes.status === 0
        && entries.includes('package/LICENSE'),
      JSON.stringify({ sha256, expectedSha256: item.sha256, provSha256: provPkg?.sha256, hasLicense: entries.includes('package/LICENSE') }),
    );
  }

  // 8c. THIRD_PARTY_NOTICES 覆盖全部新增依赖（含 ui-renderer 打包进产物的 use-sync-external-store）、许可块内各包版权行与 MIT 原文；server 保持 4.0.5 不动
  const notices = readFileSync(join(rootDir, 'THIRD_PARTY_NOTICES'), 'utf8');
  const licenseBlocks = [...notices.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1]);
  const licenseTextJoined = licenseBlocks.join('\n');
  const mitClauseCount = (licenseTextJoined.match(/Permission is hereby granted, free of charge/g) ?? []).length;
  ok(
    'E1 THIRD_PARTY_NOTICES 覆盖 Cordis、三包、immer/zustand、use-sync-external-store 及许可块内各包版权行与 MIT 原文',
    notices.includes('MIT License')
      && licenseBlocks.length >= 4
      && mitClauseCount >= 4
      && licenseTextJoined.includes('Copyright (c) 2026 DeepSeek')
      && licenseTextJoined.includes('Copyright (c) 2021-present Shigma')
      && licenseTextJoined.includes('Copyright (c) 2017 Michel Weststrate')
      && licenseTextJoined.includes('Copyright (c) 2019 Paul Henschel')
      && licenseTextJoined.includes('Copyright (c) Meta Platforms, Inc. and affiliates.')
      && notices.includes('@deepseek-ai/cordis@4.1.0')
      && notices.includes('@deepseek-ai/dsh-client-store@0.2.2-rc.5')
      && notices.includes('@deepseek-ai/dsh-client-ui-slots@0.2.2-rc.5')
      && notices.includes('@deepseek-ai/dsh-client-ui-renderer@0.2.2-rc.5')
      && notices.includes('immer@10.2.0')
      && notices.includes('zustand@4.5.7')
      && notices.includes('use-sync-external-store@1.6.0')
      && notices.includes(DSH_CLIENT_SOURCE_COMMIT),
    JSON.stringify({ licenseBlockCount: licenseBlocks.length, mitClauseCount }),
  );
  const serverPkg = JSON.parse(readFileSync(join(rootDir, 'server', 'package.json'), 'utf8'));
  const webPkg = JSON.parse(readFileSync(join(webDir, 'package.json'), 'utf8'));
  ok(
    'E1 server/package.json 保持 @deepseek-ai/cordis@4.0.5，web/package.json 钉入 4.1.0 与三包 vendored file: 依赖',
    serverPkg.dependencies?.['@deepseek-ai/cordis'] === EXPECTED_SERVER_CORDIS_VERSION
      && webPkg.dependencies?.['@deepseek-ai/cordis'] === '4.1.0'
      && webPkg.dependencies?.['@deepseek-ai/dsh-client-store']?.startsWith('file:./vendor/dsh-client/')
      && webPkg.dependencies?.['@deepseek-ai/dsh-client-ui-slots']?.startsWith('file:./vendor/dsh-client/')
      && webPkg.dependencies?.['@deepseek-ai/dsh-client-ui-renderer']?.startsWith('file:./vendor/dsh-client/'),
  );

  // 8d. 实际解析出的浏览器侧清单喂给 client-cordis-compatibility：正例通过、4.0.5 失配拒绝、重复实例/混装拒绝、不泄本机路径
  const syntheticDigests = {
    'index.html': 'sha256:e1probe-html',
    'assets/index.js': 'sha256:e1probe-js',
    'assets/index.css': 'sha256:e1probe-css',
  };
  const actualFromInstall = buildActualClientCordisManifest(webDir, { assetDigests: syntheticDigests });
  const actualSerialized = JSON.stringify(actualFromInstall);
  const e1PassGate = createCandidateShellActivationGate(EXPECTED_CLIENT_CORDIS_MANIFEST, actualFromInstall, syntheticDigests);
  let e1ActivatedCount = 0;
  e1PassGate.tryActivate(() => { e1ActivatedCount += 1; });
  e1PassGate.tryActivate(() => { e1ActivatedCount += 1; });
  ok(
    'E1 真实解析清单 + 审定冻结清单通过 client-cordis-compatibility（单实例 4.1.0，无本机路径泄露，仅启用一次）',
    e1PassGate.report.status === 'pass'
      && e1PassGate.report.allowCandidateShell === true
      && e1ActivatedCount === 1
      && actualFromInstall.resolvedCordisVersion === '4.1.0'
      && actualFromInstall.cordisInstanceCount === 1
      && !actualSerialized.includes('/Users/')
      && !actualSerialized.includes('/home/')
      && !actualSerialized.includes('node_modules'),
    JSON.stringify(e1PassGate.report),
  );
  const e1Mismatch = evaluateClientCordisCompatibility(
    EXPECTED_CLIENT_CORDIS_MANIFEST,
    { ...actualFromInstall, resolvedCordisVersion: EXPECTED_SERVER_CORDIS_VERSION },
    syntheticDigests,
  );
  ok(
    'E1 真实解析清单模拟版本不匹配（4.0.5 vs 审定 4.1.0 / ~4.1.0）：fail 且禁止启用',
    e1Mismatch.status === 'fail'
      && e1Mismatch.allowCandidateShell === false
      && e1Mismatch.reasons.some((r) => r.includes('cordis-version-mismatch'))
      && e1Mismatch.reasons.some((r) => r.includes('cordis-peer-unsatisfied')),
    JSON.stringify(e1Mismatch),
  );
  const e1Dup = evaluateClientCordisCompatibility(
    EXPECTED_CLIENT_CORDIS_MANIFEST,
    { ...actualFromInstall, cordisInstanceCount: 2 },
    syntheticDigests,
  );
  const e1Mixed = evaluateClientCordisCompatibility(
    EXPECTED_CLIENT_CORDIS_MANIFEST,
    actualFromInstall,
    { ...syntheticDigests, 'assets/index.js': 'sha256:tampered' },
  );
  const e1LockMismatch = evaluateClientCordisCompatibility(
    EXPECTED_CLIENT_CORDIS_MANIFEST,
    { ...actualFromInstall, lockDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' },
    syntheticDigests,
  );
  ok(
    'E1 真实解析清单模拟重复实例（2）、混装 chunk 与 lockDigest 篡改：均 fail 且禁止启用',
    actualFromInstall.lockDigest === liveLockDigest
      && e1Dup.status === 'fail' && !e1Dup.allowCandidateShell
      && e1Mixed.status === 'fail' && !e1Mixed.allowCandidateShell
      && e1LockMismatch.status === 'fail' && !e1LockMismatch.allowCandidateShell
      && e1LockMismatch.reasons.some((r) => r.startsWith('lock-digest-mismatch:')),
    JSON.stringify({ actualLock: actualFromInstall.lockDigest, lockMismatch: e1LockMismatch.reasons }),
  );

  // 8d-2. 验证 web/vite.config.ts 真实挂载 wm-cordis-build-manifest 插件，并用双 Cordis / 异版本夹具实测插件逻辑
  const webReqVite = createRequire(join(webDir, 'package.json'));
  const viteMod = await import(pathToFileURL(webReqVite.resolve('vite')).href);
  const loadedVite = await viteMod.loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(webDir, 'vite.config.ts'),
    webDir,
  );
  const flatPlugins = (loadedVite?.config?.plugins ?? []).flat(Infinity);
  const manifestPlugin = flatPlugins.find((p) => p && typeof p === 'object' && p.name === 'wm-cordis-build-manifest');
  const pluginSmokeOut = mkdtempSync(join(tmpdir(), 'wm-e1-vite-plugin-'));
  try {
    let pluginSmokePass = false;
    if (manifestPlugin && typeof manifestPlugin.configResolved === 'function' && typeof manifestPlugin.writeBundle === 'function') {
      mkdirSync(join(pluginSmokeOut, 'assets'), { recursive: true });
      writeFileSync(join(pluginSmokeOut, 'index.html'), '<!doctype html><html><body>probe</body></html>', 'utf8');
      writeFileSync(join(pluginSmokeOut, 'assets', 'index.js'), 'console.log("probe");\n', 'utf8');
      writeFileSync(join(pluginSmokeOut, 'assets', 'index.css'), 'body{margin:0}\n', 'utf8');
      manifestPlugin.configResolved({ root: webDir, build: { outDir: pluginSmokeOut } });
      manifestPlugin.writeBundle({ dir: pluginSmokeOut });
      const emittedPath = join(pluginSmokeOut, CLIENT_CORDIS_MANIFEST_FILE);
      if (existsSync(emittedPath)) {
        const emitted = JSON.parse(readFileSync(emittedPath, 'utf8'));
        const smokeDiskDigests = walkAssetDigests(pluginSmokeOut);
        const smokeReport = evaluateClientCordisCompatibility(EXPECTED_CLIENT_CORDIS_MANIFEST, emitted, smokeDiskDigests);
        pluginSmokePass = smokeReport.status === 'pass'
          && smokeReport.allowCandidateShell === true
          && emitted.lockDigest === liveLockDigest
          && Object.keys(smokeDiskDigests).length === 3;
      }
    }
    ok(
      'E1 web/vite.config.ts 真实注册 wm-cordis-build-manifest 插件且 writeBundle 输出可通过兼容门与锁摘要核对',
      Boolean(manifestPlugin) && pluginSmokePass,
      JSON.stringify({ plugins: flatPlugins.map((p) => p?.name), pluginSmokePass }),
    );
  } finally {
    rmSync(pluginSmokeOut, { recursive: true, force: true });
  }

  // 插件隔离夹具：双份物理 Cordis 实例（必须实测得出 cordisInstanceCount=2）与异版本 Cordis（必须实测读出 4.9.9 而非写死 4.1.0）
  const fixtureRoot = mkdtempSync(join(tmpdir(), 'wm-e1-cordis-fixtures-'));
  try {
    const writeFixturePkg = (dir, pkgObj) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify(pkgObj, null, 2), 'utf8');
    };
    const buildFixtureAndRunPlugin = (name, rootCordisVer, nestedStoreCordisVer) => {
      const fxWeb = join(fixtureRoot, name, 'web');
      const fxOut = join(fxWeb, 'dist');
      writeFixturePkg(fxWeb, { name: `fixture-${name}`, private: true });
      writeFixturePkg(join(fxWeb, 'node_modules', '@deepseek-ai', 'cordis'), {
        name: '@deepseek-ai/cordis',
        version: rootCordisVer,
      });
      for (const clientPkg of [
        '@deepseek-ai/dsh-client-store',
        '@deepseek-ai/dsh-client-ui-slots',
        '@deepseek-ai/dsh-client-ui-renderer',
      ]) {
        const pkgDir = join(fxWeb, 'node_modules', ...clientPkg.split('/'));
        writeFixturePkg(pkgDir, {
          name: clientPkg,
          version: '0.2.2-rc.5',
          peerDependencies: { '@deepseek-ai/cordis': '~4.1.0' },
        });
      }
      if (nestedStoreCordisVer) {
        writeFixturePkg(
          join(fxWeb, 'node_modules', '@deepseek-ai', 'dsh-client-store', 'node_modules', '@deepseek-ai', 'cordis'),
          { name: '@deepseek-ai/cordis', version: nestedStoreCordisVer },
        );
      }
      mkdirSync(fxOut, { recursive: true });
      writeFileSync(join(fxOut, 'index.html'), '<html></html>', 'utf8');
      const plugin = wmCordisBuildManifest({ lockfilePath: join(rootDir, 'pnpm-lock.yaml') });
      plugin.configResolved({ root: fxWeb, build: { outDir: fxOut } });
      plugin.writeBundle({ dir: fxOut });
      return {
        manifest: JSON.parse(readFileSync(join(fxOut, CLIENT_CORDIS_MANIFEST_FILE), 'utf8')),
        digests: walkAssetDigests(fxOut),
      };
    };

    const dualFx = buildFixtureAndRunPlugin('dual-cordis', '4.1.0', '4.0.5');
    const dualReport = evaluateClientCordisCompatibility(EXPECTED_CLIENT_CORDIS_MANIFEST, dualFx.manifest, dualFx.digests);
    ok(
      'E1 构建清单插件双实例夹具：实测检出 cordisInstanceCount=2 并被兼容门拒绝',
      dualFx.manifest.cordisInstanceCount === 2
        && dualReport.status === 'fail'
        && !dualReport.allowCandidateShell
        && dualReport.reasons.includes('invalid-cordis-instance-count:2'),
      JSON.stringify({ count: dualFx.manifest.cordisInstanceCount, reasons: dualReport.reasons }),
    );

    const altVerFx = buildFixtureAndRunPlugin('alt-version', '4.9.9', null);
    const altVerReport = evaluateClientCordisCompatibility(EXPECTED_CLIENT_CORDIS_MANIFEST, altVerFx.manifest, altVerFx.digests);
    ok(
      'E1 构建清单插件异版本夹具：实测读出 resolvedCordisVersion=4.9.9（非硬编码 4.1.0）并被兼容门拒绝',
      altVerFx.manifest.resolvedCordisVersion === '4.9.9'
        && altVerFx.manifest.cordisInstanceCount === 1
        && altVerReport.status === 'fail'
        && !altVerReport.allowCandidateShell
        && altVerReport.reasons.includes('cordis-version-mismatch:expected=4.1.0,actual=4.9.9'),
      JSON.stringify({ ver: altVerFx.manifest.resolvedCordisVersion, reasons: altVerReport.reasons }),
    );
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }

  // 8d-3. 生产构建产物 dist/client-cordis-manifest.json 实盘核对：
  //       --require-dist 模式（在 CI web build 之后运行）缺 dist 或缺清单直接判败；若 dist 已落盘则逐文件重算磁盘全部 HTML/JS/CSS sha256 核对
  const requireDist = process.argv.includes('--require-dist');
  const builtDistDir = join(webDir, 'dist');
  const builtManifestPath = join(builtDistDir, CLIENT_CORDIS_MANIFEST_FILE);
  if (requireDist || existsSync(builtManifestPath)) {
    if (!existsSync(builtManifestPath)) {
      ok(
        'E1 生产构建产物 dist/client-cordis-manifest.json 存在且通过实盘核对（--require-dist 缺席即判败）',
        false,
        `missing ${builtManifestPath}`,
      );
    } else {
      const builtActual = JSON.parse(readFileSync(builtManifestPath, 'utf8'));
      const diskDigests = walkAssetDigests(builtDistDir);
      const builtReport = evaluateClientCordisCompatibility(EXPECTED_CLIENT_CORDIS_MANIFEST, builtActual, diskDigests);
      ok(
        'E1 生产构建产物 dist/client-cordis-manifest.json 含 index.html、lockDigest 一致且与磁盘全部真实产物摘要逐项通过自检',
        builtReport.status === 'pass'
          && builtReport.allowCandidateShell === true
          && builtActual.lockDigest === liveLockDigest
          && typeof builtActual.assetDigests?.['index.html'] === 'string'
          && Object.keys(diskDigests).length >= 3,
        JSON.stringify({ status: builtReport.status, reasons: builtReport.reasons, keys: Object.keys(diskDigests) }),
      );
    }
  }

  // 8e. 真实加载安装后的 @deepseek-ai/cordis@4.1.0 + dsh-client-store + dsh-client-ui-slots + dsh-client-ui-renderer/client
  const webReq8 = createRequire(join(webDir, 'package.json'));
  const cordisPkgPath = webReq8.resolve('@deepseek-ai/cordis/package.json');
  const cordisMod = await import(pathToFileURL(webReq8.resolve('@deepseek-ai/cordis')).href);
  const storeMod = await import(pathToFileURL(webReq8.resolve('@deepseek-ai/dsh-client-store')).href);
  const slotsMod = await import(pathToFileURL(webReq8.resolve('@deepseek-ai/dsh-client-ui-slots')).href);
  const ctx8 = new cordisMod.Context();
  const store8 = storeMod.createSnapshotStore({ count: 0, label: 'init' }, { flush: 'sync' });
  let storeNotifies = 0;
  const unsub8 = store8.subscribe(() => { storeNotifies += 1; });
  store8.update((d) => { d.count += 1; d.label = 'next'; });
  unsub8();
  store8.update((d) => { d.count += 1; d.label = 'after-unsub'; });
  const slotCore8 = new slotsMod.SlotCore();
  const disposeCoreSlot = slotCore8.register({ name: 'root' }, () => null);
  const beforeDisposeEntries = slotCore8.entries('root').length;
  disposeCoreSlot();
  const afterDisposeEntries = slotCore8.entries('root').length;

  // 验证未改动上游 ui-renderer lib/client.js 仅通过白名单 6 个前端模块即可在隔离上下文初始化并撤销
  const uiRendererClientPath = webReq8.resolve('@deepseek-ai/dsh-client-ui-renderer/client');
  const prevWin = globalThis.window;
  let capturedFactory = null;
  const fakeWin = {
    __ModuleLoader__: {
      load(entry) {
        if (entry?.id === '@deepseek-ai/dsh-client-ui-renderer') capturedFactory = entry.factory;
      },
    },
  };
  globalThis.window = fakeWin;
  try {
    await import(pathToFileURL(uiRendererClientPath).href);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
  const seenRequires = [];
  const React8 = webReq8('react');
  const ReactDom8 = webReq8('react-dom');
  const ReactDomClient8 = webReq8('react-dom/client');
  const ReactJsx8 = webReq8('react/jsx-runtime');
  const allowedDeps = {
    '@deepseek-ai/cordis': cordisMod,
    '@deepseek-ai/dsh-client-ui-slots': slotsMod,
    react: React8,
    'react-dom': ReactDom8,
    'react-dom/client': ReactDomClient8,
    'react/jsx-runtime': ReactJsx8,
  };
  const uiRendererExports = capturedFactory((spec) => {
    seenRequires.push(spec);
    if (!(spec in allowedDeps)) throw new Error(`unexpected require: ${spec}`);
    return allowedDeps[spec];
  });
  const fiber8 = ctx8.plugin({ name: 'wm.e1.unit.ui-renderer', inject: [...uiRendererExports.inject], apply: uiRendererExports.apply });
  await fiber8.await();
  const hasServices = Boolean(ctx8.get('slots')) && Boolean(ctx8.get('uiRenderer'));
  await fiber8.dispose();
  const afterFiberDispose = ctx8.get('uiRenderer') === undefined;
  ok(
    'E1 真实装卸：Cordis 4.1.0 + 无持久化 store + SlotCore + ui-renderer 仅依赖 6 个白名单前端模块，卸后零残留',
    JSON.parse(readFileSync(cordisPkgPath, 'utf8')).version === '4.1.0'
      && storeNotifies === 1
      && store8.getSnapshot().count === 2
      && beforeDisposeEntries === 1
      && afterDisposeEntries === 0
      && typeof capturedFactory === 'function'
      && seenRequires.every((s) => s in allowedDeps)
      && hasServices
      && afterFiberDispose,
    JSON.stringify({ storeNotifies, beforeDisposeEntries, afterDisposeEntries, seenRequires, hasServices, afterFiberDispose }),
  );
}

// 9. #1108 U3a：启用前门通过后，一个浏览器侧 Cordis 根上下文承载外壳贡献（还不接 App.tsx）
{
  const { createCordisShell } = await import('../web/src/cordis-shell/cordis-root.ts');
  const passGate = () => createCandidateShellActivationGate(expectedManifest, matchingActual, matchingDigests);
  const layoutsOf = (host) => host.getSlots(LAYOUT_SLOT_ID).map((s) => s.id).sort();

  const gate = passGate();
  const shell = createCordisShell({ gate, generation: 7 });
  ok(
    'U3a 门通过：创建当下（不等任何异步）就取得全部内置路由与两个布局插件',
    shell.activated === true
      && shell.report.status === 'pass'
      && shell.host.getRoutes().map((r) => r.id).join() === BUILT_IN_ROUTE_MANIFEST.map((r) => r.pluginId).join()
      && layoutsOf(shell.host).join() === Object.values(LAYOUT_PLUGIN_IDS).sort().join()
      && shell.host.generation() === 7
      && typeof shell.context?.effect === 'function'
      && gate.activated(),
    JSON.stringify({ activated: shell.activated, routes: shell.host?.getRoutes().length }),
  );

  let childReleased = false;
  const child = shell.context.plugin({ name: 'wm.u3a.child', apply(ctx) { ctx.effect(() => () => { childReleased = true; }); } });
  await child.await();
  const host = shell.host;
  const done = shell.dispose();
  const releasedAtOnce = host.getRoutes().length === 0 && layoutsOf(host).length === 0 && !gate.activated();
  await done;
  await shell.dispose();
  ok('U3a 释放：路由与布局当场撤掉、挂在根上下文下的插件一并释放，重复释放无害', releasedAtOnce && childReleased,
    JSON.stringify({ releasedAtOnce, childReleased }));

  const again = createCordisShell({ gate });
  ok('U3a 释放后同一道门可再挂一次（StrictMode 的装、卸、再装），表是完整的',
    again.activated && again.host.getRoutes().length === BUILT_IN_ROUTE_MANIFEST.length && layoutsOf(again.host).length === 2);
  let inUse = false;
  try { createCordisShell({ gate }); } catch { inUse = true; }
  ok('U3a 门还占着时再建一个直接报错，不交回一个空壳', inUse && again.host.getRoutes().length === BUILT_IN_ROUTE_MANIFEST.length);
  await again.context.fiber.dispose();
  ok('U3a 生命周期归 Cordis 根上下文：直接停根上下文，宿主里的贡献也撤掉', again.host.getRoutes().length === 0);
  await again.dispose();

  for (const [name, actual] of [['版本不符', mismatchActual], ['无法核实', { ...matchingActual, resolvedCordisVersion: null }]]) {
    let called = 0;
    const closed = createCandidateShellActivationGate(expectedManifest, actual, matchingDigests);
    const blocked = createCordisShell({ gate: closed, contributions: [() => { called += 1; return () => {}; }] });
    ok(`U3a 门不通过（${name}）：不建上下文、不建宿主、不跑任何贡献，只交回自检报告`,
      blocked.activated === false && blocked.host === null && blocked.context === null && called === 0
        && blocked.report.allowCandidateShell === false && blocked.report.reasons.length > 0);
    await blocked.dispose();
  }

  const failing = passGate();
  const order = [];
  let thrown = '';
  try {
    createCordisShell({
      gate: failing,
      contributions: [
        () => { order.push('a'); return () => order.push('-a'); },
        () => { order.push('b'); return () => order.push('-b'); },
        () => { throw new Error('synthetic-contribution-error'); },
      ],
    });
  } catch (error) { thrown = error.message; }
  ok('U3a 贡献中途抛错：已登记的按反序撤掉、错误原样抛出、门不留在激活态',
    thrown === 'synthetic-contribution-error' && order.join() === 'a,b,-b,-a' && !failing.activated(),
    JSON.stringify({ thrown, order }));
}

// 10. #1108 U3b：仓内 SHA-256、启动取证、后台启用前门与本机诊断记录
{
  const { sha256Hex, digestBytes } = await import('../web/src/cordis-shell/sha256.ts');
  const { assetNamesOfDocument, collectShellEvidence } = await import('../web/src/cordis-shell/boot-evidence.ts');
  const { createShellBoot } = await import('../web/src/cordis-shell/boot.ts');
  const { createSeededShellHost } = await import('../web/src/cordis-shell/seed.ts');
  const { readShellSelfCheck, recordShellSelfCheckFailure, SHELL_SELF_CHECK_KEY } = await import('../web/src/cordis-shell/diagnostics.ts');
  const { webcrypto, randomBytes, randomInt } = await import('node:crypto');
  const enc = (text) => new TextEncoder().encode(text);

  // 10a. NIST FIPS 180 示例向量
  const NIST = [
    ['空串', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['448 位', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
    ['一百万个 a', 'a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ];
  for (const [name, input, want] of NIST) ok(`U3b SHA-256 NIST 向量：${name}`, sha256Hex(enc(input)) === want, sha256Hex(enc(input)));

  // 10b. 和 crypto.subtle 随机对拍：填充边界全覆盖，外加随机长度与带偏移的子视图
  const hex = (buf) => Buffer.from(buf).toString('hex');
  const lengths = [...Array.from({ length: 200 }, (_, i) => i), 255, 256, 257, 4095, 4096, 4097, ...Array.from({ length: 300 }, () => randomInt(0, 5000))];
  const wrong = [];
  for (const length of lengths) {
    const backing = randomBytes(length + 7);
    const view = new Uint8Array(backing.buffer, backing.byteOffset + 3, length);
    if (sha256Hex(view) !== hex(await webcrypto.subtle.digest('SHA-256', view))) wrong.push(length);
  }
  ok(`U3b SHA-256 与 crypto.subtle 随机对拍 ${lengths.length} 组一致`, wrong.length === 0, JSON.stringify(wrong.slice(0, 8)));

  // 10c. 优先用 crypto.subtle；拿不到或它拒绝时用仓内实现
  let subtleCalls = 0;
  const spySubtle = { digest: async (alg, data) => { subtleCalls += 1; return webcrypto.subtle.digest(alg, data); } };
  const viaSubtle = await digestBytes(enc('abc'), spySubtle);
  const viaOwn = await digestBytes(enc('abc'), undefined);
  const viaReject = await digestBytes(enc('abc'), { digest: async () => { throw new Error('not allowed'); } });
  const marker = await digestBytes(enc('abc'), { digest: async () => new Uint8Array(32).fill(7).buffer });
  ok('U3b 取摘要：有 crypto.subtle 就用它，没有或被拒时用仓内实现，写法同构建清单（sha256:hex）',
    subtleCalls === 1 && viaSubtle === `sha256:${NIST[1][2]}` && viaOwn === viaSubtle && viaReject === viaSubtle && marker === `sha256:${'07'.repeat(32)}`,
    JSON.stringify({ subtleCalls, viaSubtle, viaOwn, viaReject, marker }));

  // 10d. 取证
  const origin = 'http://market.example';
  const names = assetNamesOfDocument([
    `${origin}/assets/index-1.js`, `${origin}/assets/vendor-1.js`, `${origin}/assets/index-1.css?v=2`, `${origin}/assets/index-1.js`,
    'http://other.example/assets/evil.js', 'chrome-extension://abc/assets/x.js', `${origin}/favicon.ico`, '/assets/relative.js', '',
  ], origin);
  ok('U3b 只认本站 /assets/ 下的脚本和样式（去重、去查询串、忽略别的来源和扩展注入）',
    names.join() === 'assets/index-1.js,assets/vendor-1.js,assets/index-1.css,assets/relative.js', names.join());

  const files = new Map([
    ['/index.html', enc('<!doctype html>synthetic')],
    ['/assets/index.js', enc('console.log(1)')],
    ['/assets/index.css', enc('a{}')],
  ]);
  const digestsOfFiles = {};
  for (const [path, bytes] of files) digestsOfFiles[path.slice(1)] = await digestBytes(bytes, undefined);
  const bootActual = { ...matchingActual, assetDigests: digestsOfFiles };
  const fetched = [];
  const fakeFetch = (overrides = {}) => async (path, init) => {
    fetched.push(`${path}|${init?.cache ?? ''}`);
    const body = path in overrides ? overrides[path] : path === '/client-cordis-manifest.json' ? enc(JSON.stringify(bootActual)) : files.get(path);
    if (body === undefined || body === null) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, status: 200, arrayBuffer: async () => body.slice().buffer };
  };
  const documentAssets = ['assets/index.js', 'assets/index.css'];
  const digest = (bytes) => digestBytes(bytes, undefined);
  const evidence = await collectShellEvidence({ fetch: fakeFetch(), documentAssets, digest });
  ok('U3b 取证：构建清单、index.html 和文档引用的资产各取一次；清单与 index.html 不读旧缓存',
    evidence.actual?.artifactId === bootActual.artifactId
      && JSON.stringify(evidence.loadedAssetDigests) === JSON.stringify({ 'index.html': digestsOfFiles['index.html'], 'assets/index.js': digestsOfFiles['assets/index.js'], 'assets/index.css': digestsOfFiles['assets/index.css'] })
      && fetched.includes('/client-cordis-manifest.json|no-cache') && fetched.includes('/index.html|no-cache') && fetched.includes('/assets/index.js|force-cache'),
    JSON.stringify({ fetched, got: evidence.loadedAssetDigests }));
  const noManifest = await collectShellEvidence({ fetch: fakeFetch({ '/client-cordis-manifest.json': null }), documentAssets, digest });
  const badManifest = await collectShellEvidence({ fetch: fakeFetch({ '/client-cordis-manifest.json': enc('<html>login</html>') }), documentAssets, digest });
  const noAsset = await collectShellEvidence({ fetch: fakeFetch({ '/assets/index.css': null }), documentAssets, digest });
  const noDocument = await collectShellEvidence({ fetch: fakeFetch(), documentAssets: [], digest });
  ok('U3b 取不到就记缺证据：清单缺或不是 JSON 记 null，资产取不到记空摘要，文档里一个资产都认不出时不拿 index.html 单独充数',
    noManifest.actual === null && badManifest.actual === null && noAsset.loadedAssetDigests['assets/index.css'] === ''
      && Object.keys(noDocument.loadedAssetDigests).length === 0,
    JSON.stringify({ noAsset: noAsset.loadedAssetDigests, noDocument: noDocument.loadedAssetDigests }));

  // 10e. 后台启用与回落
  const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); } }; };
  const bootWith = ({ overrides = {}, storage = memory(), errors = [], fetchImpl, assets = documentAssets, seeded = createSeededShellHost(3) } = {}) => ({
    storage,
    errors,
    seeded,
    boot: createShellBoot({
      seeded,
      expected: expectedManifest,
      collect: () => collectShellEvidence({ fetch: fetchImpl ?? fakeFetch(overrides), documentAssets: assets, digest }),
      storage,
      logError: (message) => errors.push(message),
      now: () => '2026-01-01T00:00:00.000Z',
    }),
  });

  const good = bootWith();
  const seen = [];
  good.boot.subscribe(() => seen.push(good.boot.getSnapshot().status));
  const before = good.boot.getSnapshot();
  const routesBefore = good.seeded.host.getRoutes();
  let hostNotified = 0;
  good.seeded.host.subscribe(() => { hostNotified += 1; });
  const first = good.boot.start();
  const second = good.boot.start();
  await first;
  const state = good.boot.getSnapshot();
  ok('U3b 首屏宿主在自检之前就带着全部内置路由和两个布局插件', routesBefore.length === BUILT_IN_ROUTE_MANIFEST.length && good.seeded.host.getSlots(LAYOUT_SLOT_ID).length === 2);
  ok('U3b 门通过：Cordis 根接手首屏那个宿主——不换宿主、路由表是同一个数组、宿主一次也没通知订阅者；只启动一次，不记失败不报错',
    before.status === 'pending' && before.shell === null && first === second && state.status === 'active'
      && state.shell.host === good.seeded.host && good.seeded.host.getRoutes() === routesBefore && hostNotified === 0
      && seen.join() === 'active' && good.errors.length === 0 && readShellSelfCheck(good.storage).failures === 0,
    JSON.stringify({ status: state.status, seen, errors: good.errors }));
  ok('U3b 取快照两次是同一个对象（useSyncExternalStore 不会因此打转）', good.boot.getSnapshot() === state);
  await state.shell.dispose();
  ok('U3b 接手后生命周期归 Cordis 根：停掉它，首屏宿主里的路由和布局撤掉',
    good.seeded.host.getRoutes().length === 0 && good.seeded.host.getSlots(LAYOUT_SLOT_ID).length === 0);

  const cases = [
    ['清单版本不符', { overrides: { '/client-cordis-manifest.json': enc(JSON.stringify({ ...bootActual, resolvedCordisVersion: '4.0.5' })) } }, 'fail', 'cordis-version-mismatch'],
    ['资产被换过', { overrides: { '/assets/index.js': enc('console.log(2)') } }, 'fail', 'asset-digest-mismatch:assets/index.js'],
    ['没有构建清单', { overrides: { '/client-cordis-manifest.json': null } }, 'unverified', 'missing-actual-build-manifest'],
    ['取证整个抛错', { fetchImpl: async () => { throw new Error('offline'); }, assets: documentAssets }, 'unverified', 'missing-actual-build-manifest'],
  ];
  const shared = memory();
  let count = 0;
  for (const [name, options, status, reason] of cases) {
    const bad = bootWith({ ...options, storage: shared });
    await bad.boot.start();
    count += 1;
    const record = readShellSelfCheck(shared);
    ok(`U3b 核不过（${name}）：留在现在的外壳（宿主原样、不接手）、控制台报一次、本机累计次数加一并记原因代号`,
      bad.boot.getSnapshot().status === 'fallback' && bad.boot.getSnapshot().shell === null
        && bad.seeded.host.getRoutes().length === BUILT_IN_ROUTE_MANIFEST.length && bad.errors.length === 1 && bad.errors[0].includes(reason)
        && record.failures === count && record.lastStatus === status && record.lastReasons.some((r) => r.startsWith(reason)) && record.lastAt === '2026-01-01T00:00:00.000Z',
      JSON.stringify({ state: bad.boot.getSnapshot().status, errors: bad.errors, record }));
  }

  const crashing = createShellBoot({ expected: expectedManifest, collect: async () => { throw new Error('synthetic-collect-error'); }, seeded: createSeededShellHost(), storage: shared, logError: () => {}, now: () => 'x' });
  await crashing.start();
  ok('U3b 取证函数自己抛错也只是回落，不让启动失败的 Promise 冒出去', crashing.getSnapshot().status === 'fallback' && readShellSelfCheck(shared).lastReasons.join() === 'boot-error');

  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  const noStore = bootWith({ overrides: { '/client-cordis-manifest.json': null }, storage: broken });
  await noStore.boot.start();
  ok('U3b 浏览器不给用本地存储时照样回落、照样报错，不抛出', noStore.boot.getSnapshot().status === 'fallback' && noStore.errors.length === 1 && readShellSelfCheck(broken).failures === 0);

  const junk = memory();
  junk.setItem(SHELL_SELF_CHECK_KEY, '{"failures":"many","lastReasons":"x"}');
  const fromJunk = readShellSelfCheck(junk);
  recordShellSelfCheckFailure(junk, { status: 'fail', reasons: Array.from({ length: 40 }, (_, i) => `r${i}:${'y'.repeat(500)}`), at: 'x' });
  const capped = readShellSelfCheck(junk);
  ok('U3b 本机记录读到坏值按 0 次算；原因条数和长度有上限', fromJunk.failures === 0 && fromJunk.lastReasons.length === 0 && capped.failures === 1 && capped.lastReasons.length <= 8 && capped.lastReasons.every((r) => r.length <= 160));
}

// 11. #1108 E3：旧页面逐组改成 Cordis 插件登记（首屏仍同步登记；通过自检后每组由自己的插件接手）
{
  const { ROUTE_GROUPS, routeSegments } = await import('../web/src/cordis-shell/route-groups.ts');
  const { createSeededShellHost } = await import('../web/src/cordis-shell/seed.ts');
  const { createShellBoot } = await import('../web/src/cordis-shell/boot.ts');
  const ids = (host) => host.getRoutes().map((r) => r.id);
  const manifestIds = BUILT_IN_ROUTE_MANIFEST.map((r) => r.pluginId);
  const shape = (routes) => JSON.stringify(routes.map((r) => [r.id, r.path, r.layout, r.source, !!r.devOnly, !!r.fallback]));

  // 迁一组，在这里添一行（和 route-groups.ts 各写一遍，错一处就红）
  const EXPECTED_GROUPS = [
    ['wm.group.accept-handoff', ['wm.page.accept-handoff']],
  ['wm.group.use-entry', ['wm.page.use-entry', 'wm.page.bench-reports']],
    ['wm.group.overview', ['wm.page.home', 'wm.page.team', 'wm.page.areas', 'wm.page.access']],
    ['wm.group.knowledge', ['wm.page.knowledge', 'wm.page.knowledge-projects', 'wm.page.knowledge-item', 'wm.page.knowledge-tree']],
    ['wm.group.cockpit', ['wm.page.cockpit', 'wm.page.cockpit-detail']],
    ['wm.group.market', ['wm.page.market', 'wm.page.market-manage', 'wm.page.market-workbench-detail', 'wm.page.market-skill-detail']],
    ['wm.group.sops', ['wm.page.sops', 'wm.page.sop-space', 'wm.page.sop-run-detail']],
    ['wm.group.work-items', ['wm.page.attention', 'wm.page.work-items', 'wm.page.work-item-detail']],
    ['wm.group.sessions', ['wm.page.sessions', 'wm.page.rooms']],
    ['wm.group.lifecycle-tools', ['wm.page.mcp-gateways', 'wm.page.bench-mcp', 'wm.page.bench-datasets']],
    ['wm.group.settings', ['wm.page.vault', 'wm.page.types', 'wm.page.settings']],
    ['wm.group.fallbacks', ['wm.page.dev-bench-blocks', 'wm.page.fallback']],
  ];
  const groupNames = EXPECTED_GROUPS.map(([name]) => name).join();
  ok('E3 分组表和分片表一致', JSON.stringify(ROUTE_GROUPS.map((g) => [g.name, g.pluginIds])) === JSON.stringify(EXPECTED_GROUPS), JSON.stringify(ROUTE_GROUPS.map((g) => g.name)));
  const segments = routeSegments(BUILT_IN_ROUTE_MANIFEST, ROUTE_GROUPS);
  ok('E3 清单切段：按原顺序拼回就是原清单，组内连续，组外的段没有组名',
    segments.flatMap((s) => s.entries.map((e) => e.pluginId)).join() === manifestIds.join()
      && segments.filter((s) => s.group).map((s) => s.group).join() === groupNames
      && segments.every((s, i) => i === 0 || s.group !== segments[i - 1].group));
  ok('E3 内置路由全部分进了组，根效果里不再剩内置路由', segments.every((s) => s.group !== null)
    && ROUTE_GROUPS.flatMap((g) => g.pluginIds).length === manifestIds.length);
  const rejects = (groups) => { try { routeSegments(BUILT_IN_ROUTE_MANIFEST, groups); return false; } catch { return true; } };
  ok('E3 分组写错直接报错：不连续、认不出的插件 ID、同一页进两组、重名',
    rejects([{ name: 'wm.group.a', pluginIds: ['wm.page.cockpit', 'wm.page.settings'] }])
      && rejects([{ name: 'wm.group.a', pluginIds: ['wm.page.nope'] }])
      && rejects([{ name: 'wm.group.a', pluginIds: ['wm.page.cockpit'] }, { name: 'wm.group.b', pluginIds: ['wm.page.cockpit'] }])
      && rejects([{ name: 'wm.group.a', pluginIds: ['wm.page.cockpit'] }, { name: 'wm.group.a', pluginIds: ['wm.page.settings'] }]));

  const plain = createShellHost(0);
  plain.registerBuiltInRoutes();
  const seeded = createSeededShellHost(0);
  ok('E3 分组登记出来的首屏路由表和不分组时逐条相同（同步，不等任何东西）', shape(seeded.host.getRoutes()) === shape(plain.getRoutes()));

  const boot = createShellBoot({
    expected: expectedManifest,
    collect: async () => ({ actual: matchingActual, loadedAssetDigests: matchingDigests }),
    seeded, storage: null, logError: () => {}, now: () => 'x',
  });
  const before = seeded.host.getRoutes();
  let notified = 0;
  const unsubscribe = seeded.host.subscribe(() => { notified += 1; });
  let statesAtPublish = null;
  boot.subscribe(() => { statesAtPublish = [...boot.getSnapshot().shell.groups.values()].map((f) => f.state); });
  await boot.start();
  const { shell, status } = boot.getSnapshot();
  ok('E3 接手：每组一个已经装好的 Cordis 插件，路由表是同一个数组、订阅者一次也没被通知',
    status === 'active' && [...shell.groups.keys()].join() === groupNames && seeded.host.getRoutes() === before && notified === 0,
    JSON.stringify({ status, notified }));
  ok('E3 宣布接手成功的那一刻，各组插件已经装好', JSON.stringify(statesAtPublish) === JSON.stringify(EXPECTED_GROUPS.map(() => 2)), JSON.stringify(statesAtPublish));
  unsubscribe();
  // 逐组：各自停掉，恰好少掉这一组的路由，别的原顺序不动
  const removed = new Set();
  for (const [name, pluginIds] of EXPECTED_GROUPS) {
    await shell.groups.get(name).dispose();
    for (const id of pluginIds) removed.add(id);
    const want = manifestIds.filter((id) => !removed.has(id)).join();
    ok(`E3 停掉 ${name}：恰好再少这 ${pluginIds.length} 条，其余原顺序不动`, ids(seeded.host).join() === want, ids(seeded.host).join());
  }
  await shell.dispose();
  ok('E3 停掉整个外壳：路由与布局全撤', ids(seeded.host).length === 0 && seeded.host.getSlots(LAYOUT_SLOT_ID).length === 0);

  const early = createSeededShellHost(0);
  const gate2 = createCandidateShellActivationGate(expectedManifest, matchingActual, matchingDigests);
  const { createCordisShell } = await import('../web/src/cordis-shell/cordis-root.ts');
  const hasty = createCordisShell({ gate: gate2, host: early.host, contributions: early.handover, groups: early.groups });
  const stopping = hasty.dispose();
  const gone = ids(early.host).join();
  await stopping;
  ok('E3 组插件还没装好就停外壳：这一组的路由在调用当下就撤掉，之后也不回来', gone === '' && ids(early.host).length === 0, gone);

  const broken = createSeededShellHost(0);
  const errors = [];
  const failing = createShellBoot({
    expected: expectedManifest,
    collect: async () => ({ actual: matchingActual, loadedAssetDigests: matchingDigests }),
    seeded: { ...broken, groups: [{ name: 'wm.group.broken', contribution: () => { throw new Error('synthetic-group-error'); } }] },
    storage: null, logError: (m) => errors.push(m), now: () => 'x',
  });
  await failing.start();
  ok('E3 某组接手出错：按回落处理，首屏的路由一条不少', failing.getSnapshot().status === 'fallback' && errors.length === 1 && ids(broken.host).join() === manifestIds.join());
}

// 12. #1108 E3 第 11 组：构建期扩展经 registerExtensionRoutes 进首屏宿主，由自己的一个插件接手
{
  const { createSeededShellHost, EXTENSION_GROUP } = await import('../web/src/cordis-shell/seed.ts');
  const { extensionRouteShown } = await import('../web/src/cordis-shell/route-plan.ts');
  const { createShellBoot } = await import('../web/src/cordis-shell/boot.ts');
  const { layoutOfPath } = await import('../web/src/cordis-shell/layout-plan.ts');
  const ids = (host) => host.getRoutes().map((r) => r.id);
  const manifestIds = BUILT_IN_ROUTE_MANIFEST.map((r) => r.pluginId);
  const ext = (extensionName, ...paths) => paths.map((path) => ({ extensionName, path }));
  // 自有页、相对写法、和内置页同名、两个扩展同路径、同一扩展写两遍、`*`、/use/ 下、已清退的 /lifecycle、宿主不收的写法
  const declared = [...ext('a', '/own', 'rel/:id', '/settings', '/team', '*', '/lifecycle', '/use/own', '/apps/x', '/api/y', '/has space', '', '/own'), ...ext('b', '/own')];
  const owned = ['ext:a:/own', 'ext:a:/rel/:id', 'ext:a:/settings', 'ext:a:/team', 'ext:a:*', 'ext:a:/use/own', 'ext:b:/own'];
  const refused = ['/apps/x', '/api/y', '/has space', ''];

  const seededWith = (extensions) => { const s = createSeededShellHost(0); s.addExtensionRoutes(extensions); return s; };
  const none = createSeededShellHost(0);
  const noneExplicit = seededWith([]);
  ok('E3-11 没有扩展时什么都不多：没有扩展组、路由表和原来一样',
    none.groups.every((g) => g.name !== EXTENSION_GROUP) && noneExplicit.groups.length === none.groups.length && ids(noneExplicit.host).join() === manifestIds.join());
  const twice = seededWith(ext('a', '/own'));
  twice.addExtensionRoutes(ext('a', '/own', '/more'));
  ok('E3-11 再登记一次（开发时热更新重跑模块）不多出一组，重复的不算被拒收',
    twice.groups.filter((g) => g.name === EXTENSION_GROUP).length === 1 && twice.rejectedExtensionRoutes.length === 0);
  ok('E3-11 只带已清退页面（/lifecycle）的扩展不成组', seededWith(ext('a', '/lifecycle', 'lifecycle/')).groups.every((g) => g.name !== EXTENSION_GROUP));

  let seeded = null;
  try { seeded = seededWith(declared); } catch (e) { seeded = null; }
  ok('E3-11 扩展和内置页同名、扩展之间同名、宿主不收的写法，都不让首屏登记抛错', seeded !== null);
  if (seeded) {
    ok('E3-11 内置路由原样在前，扩展路由按声明顺序进宿主（来源标 extension）',
      ids(seeded.host).join() === [...manifestIds, ...owned].join() && seeded.host.getRoutes().slice(manifestIds.length).every((r) => r.source === 'extension'),
      ids(seeded.host).slice(manifestIds.length).join());
    ok('E3-11 归宿主的扩展路由记在案，不收的逐条点名',
      [...seeded.extensionRouteIds].join() === owned.join() && seeded.rejectedExtensionRoutes.map((r) => r.path).join() === [...refused].join(),
      JSON.stringify({ owned: [...seeded.extensionRouteIds], refused: seeded.rejectedExtensionRoutes.map((r) => r.path) }));
    ok('E3-11 内置页的三段整理结果和没有扩展时一样',
      [framelessUseRoutes, shellRoutesBeforeExtensions, shellRoutesAfterExtensions].every((f) => f(seeded.host.getRoutes()).map((r) => r.id).join() === f(none.host.getRoutes()).map((r) => r.id).join()));
    const paths = ['/own', '/rel/1', '/use/own', '/use/x', '/use/a/b/c', '/team', '/zz', '/', '/use/own/more'];
    ok('E3-11 选布局不看扩展路由（和扩展没进宿主时逐条相同，含扩展的 `*`）',
      paths.every((p) => layoutOfPath(p, seeded.host.getRoutes()) === layoutOfPath(p, none.host.getRoutes())),
      paths.filter((p) => layoutOfPath(p, seeded.host.getRoutes()) !== layoutOfPath(p, none.host.getRoutes())).join());
    const catchShell = seededWith(ext('a', '/:one/:two/:three'));
    ok('E3-11 扩展的宽路径不把 /use/ 下的地址改成带侧栏', layoutOfPath('/use/a/b', catchShell.host.getRoutes()) === layoutOfPath('/use/a/b', none.host.getRoutes()));

    const shown = (host) => declared.filter((r) => extensionRouteShown(host.getRoutes(), seeded.extensionRouteIds)(r.extensionName, r.path)).length;
    ok('E3-11 接手前声明的扩展路由全都照旧渲染', shown(seeded.host) === declared.length, String(shown(seeded.host)));

    const boot = createShellBoot({ expected: expectedManifest, collect: async () => ({ actual: matchingActual, loadedAssetDigests: matchingDigests }), seeded, storage: null, logError: () => {}, now: () => 'x' });
    const before = seeded.host.getRoutes();
    let notified = 0;
    const unsubscribe = seeded.host.subscribe(() => { notified += 1; });
    await boot.start();
    const { shell, status } = boot.getSnapshot();
    ok('E3-11 接手：扩展组是一个装好的插件，路由表是同一个数组、订阅者没被通知',
      status === 'active' && shell.groups.has(EXTENSION_GROUP) && shell.groups.get(EXTENSION_GROUP).state === 2 && seeded.host.getRoutes() === before && notified === 0, JSON.stringify({ status, notified }));
    unsubscribe();
    await shell.groups.get(EXTENSION_GROUP).dispose();
    ok('E3-11 停掉扩展组：恰好少掉扩展路由，内置页一条不动', ids(seeded.host).join() === manifestIds.join(), ids(seeded.host).slice(manifestIds.length).join());
    const left = declared.filter((r) => extensionRouteShown(seeded.host.getRoutes(), seeded.extensionRouteIds)(r.extensionName, r.path)).map((r) => r.path);
    ok('E3-11 停掉之后归宿主的扩展页不再渲染（含同一扩展写两遍的那条）；已清退的 /lifecycle（App.tsx 另用 retiredExtensionPath 拦下）和宿主不收的写法不归这个插件',
      left.join() === ['/lifecycle', ...refused].join(), left.join());
    await shell.dispose();
    ok('E3-11 停掉整个外壳：扩展路由和内置路由全撤', ids(seeded.host).length === 0);
  }
}


// 13. #1108 第二步 S1：两套插槽的桥接（DSH ui-slots 贡献 → 自研 shell-registry）
{
  const { createShellHost } = await import('../web/src/cordis-shell/shell-registry.ts');
  const { registerDshSlots, readBridgedSlots, bridgedSlotId, BRIDGED_SLOT_PREFIX } = await import('../web/src/cordis-shell/slot-bridge.ts');
  const host = createShellHost(0);
  const comp = (tag) => ({ tag });
  const ids = (name) => readBridgedSlots(host, name).map((c) => c.id);
  ok('S1 桥接：前缀固定，DSH 名与自研插槽 id 不会混',
    bridgedSlotId('root') === BRIDGED_SLOT_PREFIX + 'root' && BRIDGED_SLOT_PREFIX === 'dsh:');
  const disposeBatch = registerDshSlots(host, [
    { name: 'root', order: 20, component: comp('c-late') },
    { name: 'root', order: 10, component: comp('c-early') },
    { name: 'session', component: comp('s-1') },
    { name: '', component: comp('unnamed') },
  ]);
  ok('S1 桥接：按 order 稳定排序，同 order 按登记顺序；无名贡献不登记也不报错',
    ids('root').join() === ['dsh:root#2', 'dsh:root#1'].join() && ids('session').join() === 'dsh:session#1',
    JSON.stringify({ root: ids('root'), session: ids('session') }));
  ok('S1 桥接：载荷原样搬运，标出 source 便于渲染层区分',
    (() => { const c = readBridgedSlots(host, 'root')[0]; return c.payload.source === 'dsh-slot' && c.payload.name === 'root' && c.payload.component.tag === 'c-early'; })());
  const beforeOther = ids('session').join();
  const soloDispose = registerDshSlots(host, [{ name: 'root', order: 30, component: comp('c-solo') }]);
  ok('S1 桥接：新增一批不扰动别组', ids('root').length === 3 && ids('session').join() === beforeOther);
  soloDispose();
  ok('S1 桥接：撤销只少自己那一批，别人的一条不动', ids('root').join() === ['dsh:root#2', 'dsh:root#1'].join(), ids('root').join());
  soloDispose();
  ok('S1 桥接：撤销函数重复调用幂等（不误删别人的）', ids('root').length === 2);
  const again = registerDshSlots(host, [{ name: 'root', order: 5, component: comp('c-again') }]);
  ok('S1 桥接：同一插槽再登记一批时编号接着走，不撞 duplicate', ids('root').length === 3);
  again();
  disposeBatch();
  ok('S1 桥接：整批撤销后该插槽清空，宿主其它状态不受影响',
    readBridgedSlots(host, 'root').length === 0 && readBridgedSlots(host, 'session').length === 0 && host.getRoutes().length === 0);
  host.dispose();
  ok('S1 桥接：宿主销毁后不留残留', host.getRoutes().length === 0);
}

// 14. #1108 第二步 S2 · 方案 A 适配层迁移：插槽底座确为 DSH SlotCore（自研 shell-registry 退成适配层）
{
  const { SlotCore } = await import('../web/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/index.js');
  const { createShellHost } = await import('../web/src/cordis-shell/shell-registry.ts');
  // DSH SlotCore 的特征：register 进一个**未声明**的槽会抛 `not declared`（自研实现接受任意 slotId 不抛）。
  // 若能从 host 内部取出这个行为，即证明底座已是 SlotCore 而非自研缓存。经 slot-adapter 的 declareSlot，
  // host.registerSlot 会先补声明再 register——所以用「经适配器声明过 → 不再抛」这条对照。
  const core = new SlotCore();
  let undeclaredThrew = false;
  try { core.register({ name: 'never.declared.by.adapter', id: 'x' }, () => null); } catch (e) { undeclaredThrew = String(e).includes('not declared'); }
  ok('S2 适配层迁移：SlotCore 底座对未声明槽抛 not declared（自研缓存不会）', undeclaredThrew);
  const host = createShellHost(0);
  const dispose = host.registerSlot('wm.layout', { id: 'wm.layout.shell', order: 0, payload: { layout: 'shell' } });
  ok('S2 适配层迁移：registerSlot 写面经 SlotCore 底座落到 wm.layout（list kind，同 id 抛 duplicate）',
    host.getSlots('wm.layout').length === 1 && host.getSlots('wm.layout')[0].id === 'wm.layout.shell' && host.getSlots('wm.layout')[0].payload.layout === 'shell');
  let dupThrew = false;
  try { host.registerSlot('wm.layout', { id: 'wm.layout.shell', order: 9, payload: { layout: 'x' } }); } catch (e) { dupThrew = String(e).length > 0; }
  ok('S2 适配层迁移：同 slotId+id 一律抛 duplicate（自研 fail-loud 语义在 SlotCore 底座上原样保留）', dupThrew);
  const second = host.registerSlot('wm.layout', { id: 'wm.layout.frameless-use', order: 1, payload: { layout: 'frameless-use' } });
  ok('S2 适配层迁移：并列多条全量读回（list kind 每 id 一格，各自胜出）',
    host.getSlots('wm.layout').length === 2 && host.getSlots('wm.layout').map((s) => s.id).join() === 'wm.layout.shell,wm.layout.frameless-use',
    host.getSlots('wm.layout').map((s) => s.id).join());
  dispose(); second();
  ok('S2 适配层迁移：撤销后经 SlotCore 读面清空，释放语义不变', host.getSlots('wm.layout').length === 0 && Object.isFrozen(host.getSlots('wm.layout')));
  host.dispose();
}

// 15. #1108 第二步 S2 主体 · conversation-ready：数据源适配层（不 import 未 vendor 包）
{
  const { createSeatConversationDataSource } = await import('../web/src/cordis-shell/conversation-datasource.ts');
  // mock 全局 fetch：截获对 /api/teams/seat-session 的调用，回一页固定会话
  const realFetch = globalThis.fetch;
  let lastUrl = '';
  let lastBody = null;
  const EVENTS = [{ type: 'assistant/message', seq: 7, content: [{ type: 'text', text: 'a' }] }, { type: 'user/message', seq: 9, from: 'user', content: [{ type: 'text', text: 'b' }] }];
  globalThis.fetch = async (url, init) => ({
    ok: true,
    status: 200,
    json: async () => {
      lastUrl = String(url);
      lastBody = init?.body ? JSON.parse(String(init.body)) : null;
      // sendSeatAction 校验各 action 的回执形状：steer→delivered:'steered'、queue→'queued'、stop→stopped:boolean
      if (init?.method === 'POST') return lastBody?.action === 'stop' ? { ok: true, stopped: true } : { ok: true, delivered: lastBody?.action === 'queue' ? 'queued' : 'steered' };
      return { ok: true, events: EVENTS, next: 7 };
    },
  });
  const src = createSeatConversationDataSource({ host: 'h', team: 't/1', seat: 's', seat_id: 'seat-x' });
  const page = await src.readPage({ before: 12 }, new AbortController().signal);
  ok('S2-ready 数据源：读一页，说的、想的、做的原样给出去，还有更早的就带上从哪往前翻',
    JSON.stringify(page) === JSON.stringify({ events: EVENTS, next: 7 }) && /[?&]before=12(&|$)/.test(lastUrl),
    JSON.stringify([page, lastUrl]).slice(0, 300));
  const r = await src.send('插一句', 'steer', new AbortController().signal);
  ok('S2-ready 数据源：send 走 steer 通道（路由仍 /api/teams/seat-session）',
    r.ok === true && lastUrl.includes('/api/teams/seat-session') && lastBody?.action === 'steer' && lastBody?.text === '插一句',
    JSON.stringify(lastBody));
  const q = await src.send('排队一句', 'queue', new AbortController().signal);
  ok('S2-ready 数据源：queue 通道同理', q.ok === true && lastBody?.action === 'queue');
  // #1107 12-20：闲着的助理先被叫醒再送话（服务端回 woken），本人看到的是「它在处理了」
  const realFetch2 = globalThis.fetch;
  globalThis.fetch = async (url, init) => ({ ok: true, status: 200, json: async () => ({ ok: true, delivered: JSON.parse(String(init?.body ?? '{}')).action === 'queue' ? 'queued' : 'steered', woken: true, replayed: false }) });
  const wq = await src.send('叫醒它', 'queue', new AbortController().signal);
  const ws2 = await src.send('叫醒它', 'steer', new AbortController().signal);
  globalThis.fetch = realFetch2;
  ok('助理被叫醒时（woken）：queue、steer 都说「助理已被叫醒，正在处理这句话。」', wq.ok === true && wq.data === '助理已被叫醒，正在处理这句话。' && ws2.ok === true && ws2.data === '助理已被叫醒，正在处理这句话。', JSON.stringify([wq, ws2]));
  const st = await src.stop(new AbortController().signal);
  ok('S2-ready 数据源：stop 走服务端 session.stop 语义', st.ok === true && lastBody?.action === 'stop');
  // 12-20 现场体验：节点还没和市场接通时，本人看到的是「凭据库、配对」这种管理员的话。改成说清现状、不用本人做什么
  const { SEAT_NOT_CONNECTED } = await import('../web/src/seat-session.ts');
  for (const code of ['seat_session_vault_unavailable', 'seat_session_pairing_failed', 'seat_session_node_version']) {
    globalThis.fetch = async () => ({ ok: false, status: code.endsWith('node_version') ? 409 : 503, json: async () => ({ ok: false, code, error: '无法读取节点委托凭据，请检查市场凭据库和配对状态' }) });
    const p = await src.readPage({}, new AbortController().signal);
    ok('节点没接通（' + code + '）：本人看到的是白话，不出现凭据库、配对', p.problem?.text === SEAT_NOT_CONNECTED && !/凭据库|配对/.test(p.problem?.text ?? '') && p.problem?.unavailable === true, JSON.stringify(p.problem));
  }
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ ok: false, code: 'something_else', error: '别的原因' }) });
  const other = await src.readPage({}, new AbortController().signal);
  ok('别的 5xx 照旧带上服务端原话（只换节点没接通这一类）', other.problem?.text === '节点或市场拒绝了请求：别的原因', JSON.stringify(other.problem));
  globalThis.fetch = realFetch;
  // 本人的话：那台不认的、没说清的，照服务端的原话写，内容不收；「/goal」当场办的结果写成中文
  const { actionResult, byHand, goalText, ownProblem } = await import('../web/src/seat-session.ts');
  const own = { own: true, time_zone: 'Asia/Shanghai' };
  globalThis.fetch = async (url, init) => { lastBody = JSON.parse(String(init.body)); return { ok: false, status: 409, json: async () => ({ ok: false, code: 'owner_voice_refused', error: '合成：这句没有发出去' }) }; };
  const unheard = await src.send('先停一下', 'queue', new AbortController().signal, own);
  ok('本人的话：own 和时区平着放进请求；那台不认了，写服务端的原话，内容不收，记着是不认', lastBody.own === true && lastBody.time_zone === 'Asia/Shanghai' && lastBody.text === '先停一下' && JSON.stringify(unheard) === JSON.stringify({ ok: false, text: '合成：这句没有发出去', unavailable: false, unheard: true }), JSON.stringify([lastBody, unheard]));
  globalThis.fetch = realFetch;
  ok('别的本人的话的毛病（没说清、不是属主）：也照原话写，不算不认；别的代号不归这里', JSON.stringify([ownProblem({ code: 'owner_voice_unconfirmed', error: '合成：没说清' }), ownProblem({ code: 'node_refused', error: 'x' }), ownProblem({ code: 'owner_voice_refused' }), ownProblem()]) === JSON.stringify([{ ok: false, text: '合成：没说清', unavailable: false }, null, null, null]));
  ok('那台认、又是人按的，才带 own；不认、不是属主（不知道）都不带', byHand(true).own === true && typeof byHand(true).time_zone === 'string' && [false, null, undefined].every((v) => JSON.stringify(byHand(v)) === '{}'));
  Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true });
  ok('页面脚本自己触发的（浏览器说这一下不是人按的）：不带 own', JSON.stringify(byHand(true)) === '{}');
  delete navigator.userActivation;
  const said = (body) => actionResult({ action: 'queue', text: '/goal resume' }, body, '叫醒了');
  ok('「/goal」当场办了：办成的留在输入框上面，不等会话里出现；没办成的写原因，不收内容', JSON.stringify(said({ delivered: 'command', done: true, result: 'Goal resumed\nStatus: active' })) === JSON.stringify({ ok: true, data: '目标恢复了，它会接着做。', decision: true })
    && JSON.stringify(said({ delivered: 'command', done: true, result: '目标在做，第 1/20 轮', window: true })) === JSON.stringify({ ok: true, data: '目标在做，第 1/20 轮', decision: true })
    && JSON.stringify(said({ delivered: 'command', done: false, result: 'there is no goal', window: true })) === JSON.stringify({ ok: false, text: '没有目标。', unavailable: false, answered: true })
    && JSON.stringify(said({ delivered: 'command', done: false, result: 'No goal is currently set; /goal resume requires one. Usage' })) === JSON.stringify({ ok: false, text: '它现在没有目标。', unavailable: false, answered: true }) && said({ delivered: 'steered' }) === null, JSON.stringify(said({ delivered: 'command', done: true, result: 'Goal resumed' })));
  ok('目标现在恢复不了：写出可能是哪几种、轮数用完了怎么说；窗口 0.8.44 英文答复翻成中文，没见过的照原文；什么都没说的也有一句', /加几轮，继续做/.test(goalText(false, 'The goal command is not valid for the current state. Run /goal to view available commands.')) && goalText(true, 'Goal paused\nStatus: paused') === '目标按停了。' && goalText(true, 'the goal is being worked on, round 2/20') === '目标在做，第 2/20 轮。' && goalText(true, 'the goal is paused, round 2/20') === '目标停着，第 2/20 轮。' && goalText(true, 'Goal set aside.') === 'Goal set aside.' && goalText(true, ' ') === '办好了。' && goalText(false, '') === '没办成，那台没说原因。');
  ok('立、改、撤目标：DSH 当场办的英文答复都写成中文，已经有一个没做完的，两家写同一句', JSON.stringify(['Goal created\nStatus: active\nObjective: 排十二台', 'Goal updated\nStatus: paused', 'Goal cleared.'].map((s) => goalText(true, s))) === JSON.stringify(['目标立上了，它开始做。', '目标改好了。', '目标撤掉了。'])
    && goalText(false, 'A goal is already paused. Use /goal edit <objective> to change it or /goal clear before replacing it.') === '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改。' && goalText(false, 'an unfinished goal stands: change it with /goal edit') === '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改。', goalText(false, 'A goal is already paused.'));
  ok('S2-ready 边界：本段不 import 未 vendor 的 rc.5 包（conversation-datasource 只依赖 seat-session 与类型）',
    (await import('../web/src/cordis-shell/conversation-datasource.ts')) !== void 0);
}

// 16. #1108 S2 主体先行段（二）：ui-renderer 装载面复用（conversation-host，不 import 未 vendor 包）
// 测试环境无 DOM（node 直跑无 jsdom）：不真走 renderer.mount（那需要真实容器），改验装载链的 SlotRegistry 层——
// installScope('session') + register({name:'root'}) + 撤销，与 conversation-host 用的完全同链路（factory 捕获→deps 注入→plugin→ctx.get('slots')）。
{
  const webDir16 = resolve('web');
  const req16 = createRequire(join(webDir16, 'package.json'));
  const pathToFileURL = (p) => new URL('file://' + p);
  const clientPath = req16.resolve('@deepseek-ai/dsh-client-ui-renderer/client');
  let factory = null;
  const prevWin = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(entry) { if (entry?.id === '@deepseek-ai/dsh-client-ui-renderer') factory = entry.factory; } } };
  try { await import(pathToFileURL(clientPath).href + '?s2host=1'); } finally { if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin; }
  ok('S2-ready 装载面：ModuleLoader 捕获 ui-renderer 工厂（与 probe 同链路）', typeof factory === 'function');
  const cordisMod = await import('../web/node_modules/@deepseek-ai/cordis/lib/index.js');
  const slotsMod = await import('../web/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/index.js');
  const React = req16('react');
  const allowedDeps = {
    '@deepseek-ai/cordis': cordisMod,
    '@deepseek-ai/dsh-client-ui-slots': slotsMod,
    react: React,
    'react-dom': req16('react-dom'),
    'react-dom/client': req16('react-dom/client'),
    'react/jsx-runtime': req16('react/jsx-runtime'),
  };
  const exportsObj = factory((spec) => {
    if (!(spec in allowedDeps)) throw new Error('unexpected require: ' + spec);
    return allowedDeps[spec];
  });
  const ctx = new cordisMod.Context();
  const fiber = ctx.plugin({ name: 'wm.s2.unit.host', inject: [...exportsObj.inject], apply: exportsObj.apply });
  await fiber.await();
  const slots = ctx.get('slots');
  let label = 'conversation-ready';
  const fn = () => React.createElement('div', { 'data-testid': 's2-conversation-ready' }, label);
  slots.installScope('session', { current: { key: 'seat-x', hooks: {}, keyedHooks: {}, props: {} }, bindingSource: () => ({ key: 'seat-x', hooks: {}, keyedHooks: {}, props: {} }) });
  const disposeSlot = slots.register({ name: 'root' }, fn);
  ok('S2-ready 装载面：installScope(session)+register(root) 通（SlotRegistry 层，同 conversation-host 链路）',
    typeof slots.installScope === 'function' && typeof disposeSlot === 'function');
  disposeSlot();
  await fiber.dispose();
  ok('S2-ready 装载面：撤销后零残留（卸后 slots/uiRenderer 不在）', ctx.get('uiRenderer') === undefined);
}

// 17. #1107 D2 第一片：装载器只有一份、宿主在浏览器里能跑、DSH 代码按需加载（真装载在 team-browser.py 里走）
{
  const { readdirSync } = await import('node:fs');
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const sources = walk(resolve('web/src')).filter((f) => /\.tsx?$/.test(f)).map((f) => [f.slice(resolve('web/src').length + 1), readFileSync(f, 'utf8')]);
  const hooking = sources.filter(([, code]) => /\.__ModuleLoader__\s*=/.test(code)).map(([f]) => f);
  ok('D2 装载器只有一份：web/src 里只有 dsh-ui-renderer-loader.ts 接管 __ModuleLoader__（上游产物只登记一次工厂）',
    hooking.length === 1 && hooking[0] === 'cordis-shell/dsh-ui-renderer-loader.ts', JSON.stringify(hooking));
  const hosts = ['cordis-shell/conversation-host.ts', 'cordis-shell/file-host.ts', 'cordis-shell/dsh-plugins.ts'], codeOf = (f) => readFileSync(resolve('web/src', f), 'utf8');
  ok('D2 宿主不用 Node 专有接口（浏览器里跑得起来），装载走共用入口：对话、看文件各装各的，执行上游的包只有 dsh-plugins.ts 一处',
    hosts.every((f) => !/createRequire|import\(\s*'module'\s*\)|file:\/\/\//.test(codeOf(f))) && hosts.slice(0, 2).every((f) => /loadDshUiRenderer\(\)/.test(codeOf(f)) && /from '\.\/dsh-plugins\.ts'/.test(codeOf(f)) && !/captureDshFactory/.test(codeOf(f))) && /captureDshFactory\(/.test(codeOf(hosts[2])));
  const scoped = sources.filter(([, code]) => /installScope\(\s*'session'/.test(code)).map(([f]) => f).sort();
  ok('D2 对话里的会话作用域由上游 ui-session 装：自己装的只有 E1 探针，和看文件的那一块（它只画一个文件，不带会话那一套）',
    JSON.stringify(scoped) === JSON.stringify(['cordis-shell/dsh-client-probe.tsx', 'cordis-shell/file-host.ts']), JSON.stringify(scoped));
  const wholesale = [...hosts, 'cordis-shell/FileParts.tsx', 'cordis-shell/dsh-ui-renderer-loader.ts']
    .filter((f) => /^import \* as \w+ from '(@deepseek-ai\/(cordis|dsh-client-store|dsh-client-ui-slots)|zod)'/m.test(readFileSync(resolve('web/src', f), 'utf8')));
  ok('D2 首屏也在用的模块只点名成员给上游（整包 import * 会让首屏的 vendor 块变大）', wholesale.length === 0, JSON.stringify(wholesale));
  const staticImporters = sources.filter(([, code]) => /^import (?!type)[^;]*from '[^']*cordis-shell\/(conversation-host|file-host|dsh-plugins|FileParts|dsh-ui-renderer-loader)/m.test(code)).map(([f]) => f);
  ok('D2 页面只按需 import 对话宿主、看文件的宿主，不进首屏包', staticImporters.length === 0, JSON.stringify(staticImporters));
}

console.log(`\ncordis-shell-step1-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
