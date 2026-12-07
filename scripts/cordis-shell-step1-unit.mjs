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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
  extensionRouteId,
} from '../web/src/cordis-shell/shell-registry.ts';
import {
  acceptedExtensionRoutes,
  framelessUseRoutes,
  registerExtensions,
  shellRoutesAfterExtensions,
  shellRoutesBeforeExtensions,
} from '../web/src/cordis-shell/route-plan.ts';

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
  '纯数据路由清单与冻结基线 scripts/route-baseline.json 28 条字面量路由 1:1 完全一致',
  JSON.stringify(manifestLiteralRoutes) === JSON.stringify(baselineLiteralRoutes) && manifestLiteralRoutes.length === 28,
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
ok('manifestPageSegments 提取 18 个一级路由段', manifestPageSegments().length === 18, JSON.stringify(manifestPageSegments()));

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
    'ShellHost.registerBuiltInRoutes 完整挂入 30 条冻结路由并触发订阅',
    host.getRoutes().length === BUILT_IN_ROUTE_MANIFEST.length
      && host.getRoutes().length === 30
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
  ok('StrictMode 重挂后路由数量精确为 30 且无重复', host.getRoutes().length === 30);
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

  // 5c. 扩展路由：保留 lifecycle 给内置页，非法扩展路由原子回滚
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
    'registerExtensionRoutes 跳过 lifecycle 特例并规范化普通扩展路径',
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
      && okHost.getRoutes().length === 30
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

// 5h. 路由整理（route-plan.ts）：顺序和原写法一致、清单外的内置贡献长不出路由、扩展按整个登记或整个撤掉
{
  const ids = (routes) => routes.map((r) => r.id);
  const shellIds = BUILT_IN_ROUTE_MANIFEST.filter((r) => r.layout === 'shell' && !r.fallback).map((r) => r.pluginId);
  const cut = shellIds.indexOf('wm.page.lifecycle') + 1;
  const host = createShellHost(0);
  host.registerBuiltInRoutes();
  const plan = () => ({
    frameless: ids(framelessUseRoutes(host.getRoutes())),
    before: ids(shellRoutesBeforeExtensions(host.getRoutes())),
    after: ids(shellRoutesAfterExtensions(host.getRoutes())),
  });
  const clean = plan();
  ok(
    '路由整理：无侧栏页、生命周期页及之前、其余内置页三段与清单顺序一致，不含兜底',
    JSON.stringify(clean.frameless) === JSON.stringify(BUILT_IN_ROUTE_MANIFEST.filter((r) => r.layout === 'frameless-use').map((r) => r.pluginId))
      && cut > 0 && JSON.stringify(clean.before) === JSON.stringify(shellIds.slice(0, cut)) && JSON.stringify(clean.after) === JSON.stringify(shellIds.slice(cut)),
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

  const extHost = createShellHost(0);
  extHost.registerBuiltInRoutes();
  const extensions = [
    { name: 'good', routes: [{ path: 'good-page' }, { path: '/lifecycle' }] },
    { name: 'clash', routes: [{ path: '/clash-other' }, { path: '/settings' }] },
    { name: 'outside', routes: [{ path: '/apps/x' }] },
    { name: 'late', routes: [{ path: '/good-page' }] },
    { name: 'plain' },
  ];
  const rejected = registerExtensions(extHost, extensions);
  const candidates = extensions.flatMap((e) => (e.routes ?? []).map((r) => ({ name: e.name, path: r.path, hostId: extensionRouteId(e.name, r.path) })));
  const accepted = acceptedExtensionRoutes(candidates, extHost.getRoutes()).map((r) => `${r.name}:${r.path}`);
  ok(
    '扩展登记：和内置页同名、越界路径、和别的扩展同名的整个扩展撤掉并给原因，不抛错；其余照常',
    JSON.stringify(rejected.map((r) => r.name)) === JSON.stringify(['clash', 'outside', 'late'])
      && rejected.every((r) => r.reason.startsWith('shell-registry:'))
      && JSON.stringify(accepted) === JSON.stringify(['good:good-page'])
      && extHost.getRoutes().length === BUILT_IN_ROUTE_MANIFEST.length + 1,
    JSON.stringify({ rejected, accepted }),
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
    const withExtension = [];
    const ExtProbe = () => { withExtension.push(useShellRoutes().filter((r) => r.source === 'extension').map((r) => r.id)); return null; };
    renderToStaticMarkup(React.createElement(ShellHostProvider, { generation: 0, onCreate: (h) => { registerExtensions(h, [{ name: 'good', routes: [{ path: 'good-page' }] }]); } }, React.createElement(ExtProbe)));
    ok('ShellHostProvider 的 onCreate 登记的扩展路由首屏就在', JSON.stringify(withExtension) === JSON.stringify([['ext:good:/good-page']]), JSON.stringify(withExtension));
    ok(
      'ShellHostProvider 首次渲染就取到全部内置路由（顺序同清单）',
      firstRender.length === 1 && JSON.stringify(firstRender[0]) === JSON.stringify(BUILT_IN_ROUTE_MANIFEST.map((r) => r.pluginId)),
      JSON.stringify({ renders: firstRender.length, count: firstRender[0]?.length }),
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

console.log(`\ncordis-shell-step1-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
