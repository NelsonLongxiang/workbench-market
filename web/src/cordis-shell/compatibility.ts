/**
 * #1108 第一步（docs/cordis-client-shell-step1.md §3）：
 * 客户端版本启动自检（client-cordis-compatibility）契约与候选外壳启用前门。
 *
 * 规则：
 * - 期望来源（expected）来自准入冻结清单，绝不从实际装到的包反向推导；
 * - 实际来源（actual）来自构建器从解析产物生成的清单，并核对加载资产内容摘要；
 * - 缺证据、版本不匹配、peer 不满足、重复 Cordis 实例或资产摘要不符时一律失败关闭（allowCandidateShell = false）；
 * - 自检报告只含包/构建标识和原因，不泄露私源地址、凭据或本机绝对路径。
 */

export const CLIENT_CORDIS_COMPATIBILITY_CHECK = 'client-cordis-compatibility' as const;

export type ClientCordisCheckStatus = 'pass' | 'fail' | 'unverified';

export interface ExpectedClientPackage {
  readonly name: string;
  readonly version: string;
  readonly cordisPeer: string;
  readonly license: string;
  readonly sourceCommit?: string;
}

export interface ExpectedClientCordisManifest {
  readonly schemaVersion: 1;
  readonly browserCordisVersion: string;
  readonly packages: readonly ExpectedClientPackage[];
  readonly lockDigest: string;
  readonly artifactId: string;
}

export interface ActualClientPackage {
  readonly name: string;
  readonly version?: string | null;
  readonly cordisPeer?: string | null;
}

export interface ActualClientBuildManifest {
  readonly schemaVersion: 1;
  readonly resolvedCordisVersion?: string | null;
  readonly cordisInstanceCount?: number | null;
  readonly packages: readonly ActualClientPackage[];
  readonly artifactId?: string | null;
  readonly lockDigest?: string | null;
  readonly assetDigests?: Readonly<Record<string, string>>;
}

export interface ClientCordisCheckReport {
  readonly check: typeof CLIENT_CORDIS_COMPATIBILITY_CHECK;
  readonly status: ClientCordisCheckStatus;
  readonly allowCandidateShell: boolean;
  readonly reasons: readonly string[];
  readonly summary: {
    readonly expectedCordis: string;
    readonly actualCordis: string | null;
    readonly cordisInstanceCount: number | null;
    readonly artifactId: string | null;
    readonly checkedPackages: readonly string[];
  };
}

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

export function parseStrictSemver(raw: string): ParsedSemver | null {
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  };
}

/** 严格核对实际版本是否满足 Cordis peer 范围（支持精确 X.Y.Z、~X.Y.Z、^X.Y.Z；非法表达式一律失败关闭）。 */
export function satisfiesCordisPeer(actualVersion: string, peerRange: string): boolean {
  const actual = parseStrictSemver(actualVersion);
  if (!actual) return false;
  const trimmed = peerRange.trim();
  if (!trimmed) return false;

  const op = trimmed[0] === '~' || trimmed[0] === '^' ? trimmed[0] : '=';
  const target = parseStrictSemver(op === '=' ? trimmed : trimmed.slice(1));
  if (!target) return false;

  // 预发布版本只允许精确同版本匹配，不自动滑入正式区间
  if (actual.prerelease !== null || target.prerelease !== null) {
    return actual.major === target.major
      && actual.minor === target.minor
      && actual.patch === target.patch
      && actual.prerelease === target.prerelease;
  }

  if (op === '=') {
    return actual.major === target.major && actual.minor === target.minor && actual.patch === target.patch;
  }
  if (op === '~') {
    return actual.major === target.major && actual.minor === target.minor && actual.patch >= target.patch;
  }
  // ^X.Y.Z
  if (target.major > 0) {
    return actual.major === target.major
      && (actual.minor > target.minor || (actual.minor === target.minor && actual.patch >= target.patch));
  }
  if (target.minor > 0) {
    return actual.major === 0 && actual.minor === target.minor && actual.patch >= target.patch;
  }
  return actual.major === 0 && actual.minor === 0 && actual.patch === target.patch;
}

/**
 * 执行 client-cordis-compatibility 启动自检。
 * @param expected - 审定冻结的期望清单（绝不从实际安装包反推，且 packages 不得为空）
 * @param actual - 构建器生成的实际解析与产物清单
 * @param loadedAssetDigests - 当前加载的 HTML/JS/CSS 产物摘要（必核项；缺席或与 actual.assetDigests 不一致一律阻止候选外壳启用）
 */
export function evaluateClientCordisCompatibility(
  expected: ExpectedClientCordisManifest | null | undefined,
  actual: ActualClientBuildManifest | null | undefined,
  loadedAssetDigests?: Readonly<Record<string, string>> | null,
): ClientCordisCheckReport {
  const expectedCordis = typeof expected?.browserCordisVersion === 'string' ? expected.browserCordisVersion.trim() : '';
  const actualCordis = typeof actual?.resolvedCordisVersion === 'string' && actual.resolvedCordisVersion.trim() !== ''
    ? actual.resolvedCordisVersion.trim()
    : null;
  const instanceCount = typeof actual?.cordisInstanceCount === 'number' && Number.isInteger(actual.cordisInstanceCount)
    ? actual.cordisInstanceCount
    : null;
  const artifactId = typeof actual?.artifactId === 'string' && actual.artifactId.trim() !== ''
    ? actual.artifactId.trim()
    : null;
  const checkedPackages = Array.isArray(expected?.packages) ? expected.packages.map((p) => p.name) : [];

  const failReasons: string[] = [];
  const unverifiedReasons: string[] = [];

  const expectedPackagesValid = Array.isArray(expected?.packages)
    && expected.packages.length > 0
    && expected.packages.every((p) => typeof p?.name === 'string' && p.name.trim() !== '' && typeof p.version === 'string' && p.version.trim() !== '' && typeof p.cordisPeer === 'string' && p.cordisPeer.trim() !== '');
  if (!expected || expected.schemaVersion !== 1 || !parseStrictSemver(expectedCordis) || !expected.artifactId?.trim() || !expected.lockDigest?.trim() || !expectedPackagesValid) {
    unverifiedReasons.push('missing-or-invalid-expected-manifest');
  }
  if (Array.isArray(expected?.packages)) {
    const seenExpected = new Set<string>();
    for (const pkg of expected.packages) {
      const name = typeof pkg?.name === 'string' ? pkg.name.trim() : '';
      if (!name) continue;
      if (seenExpected.has(name)) failReasons.push(`duplicate-expected-package:${name}`);
      else seenExpected.add(name);
    }
  }
  if (!actual || actual.schemaVersion !== 1) {
    unverifiedReasons.push('missing-actual-build-manifest');
  } else {
    if (actualCordis === null) {
      unverifiedReasons.push('missing-resolved-cordis-version');
    } else if (!parseStrictSemver(actualCordis)) {
      failReasons.push(`invalid-resolved-cordis-version:${actualCordis}`);
    } else if (expectedCordis && actualCordis !== expectedCordis) {
      failReasons.push(`cordis-version-mismatch:expected=${expectedCordis},actual=${actualCordis}`);
    }

    if (instanceCount === null) {
      unverifiedReasons.push('missing-cordis-instance-count');
    } else if (instanceCount !== 1) {
      failReasons.push(`invalid-cordis-instance-count:${String(instanceCount)}`);
    }

    if (artifactId === null) {
      unverifiedReasons.push('missing-actual-artifact-id');
    } else if (expected?.artifactId && artifactId !== expected.artifactId) {
      failReasons.push(`artifact-id-mismatch:expected=${expected.artifactId},actual=${artifactId}`);
    }

    if (actual.lockDigest !== undefined) {
      const actualLockDigest = typeof actual.lockDigest === 'string' && actual.lockDigest.trim() !== ''
        ? actual.lockDigest.trim()
        : null;
      if (actualLockDigest === null) {
        unverifiedReasons.push('missing-actual-lock-digest');
      } else if (expected?.lockDigest && actualLockDigest !== expected.lockDigest.trim()) {
        failReasons.push(`lock-digest-mismatch:expected=${expected.lockDigest.trim()},actual=${actualLockDigest}`);
      }
    }

    const actualByName = new Map<string, ActualClientPackage>();
    const duplicateActual = new Set<string>();
    for (const pkg of actual.packages ?? []) {
      const name = typeof pkg?.name === 'string' ? pkg.name.trim() : '';
      if (!name) continue;
      if (actualByName.has(name)) duplicateActual.add(name);
      else actualByName.set(name, pkg);
    }
    for (const dupName of duplicateActual) {
      failReasons.push(`duplicate-actual-package:${dupName}`);
    }

    for (const expPkg of expected?.packages ?? []) {
      const actPkg = actualByName.get(expPkg.name);
      if (!actPkg) {
        unverifiedReasons.push(`missing-package-evidence:${expPkg.name}`);
        continue;
      }
      const actVer = typeof actPkg.version === 'string' && actPkg.version.trim() !== '' ? actPkg.version.trim() : null;
      const actPeer = typeof actPkg.cordisPeer === 'string' && actPkg.cordisPeer.trim() !== '' ? actPkg.cordisPeer.trim() : null;
      if (actVer === null) {
        unverifiedReasons.push(`missing-package-version:${expPkg.name}`);
      } else if (actVer !== expPkg.version) {
        failReasons.push(`package-version-mismatch:${expPkg.name}:expected=${expPkg.version},actual=${actVer}`);
      }
      if (actPeer === null) {
        unverifiedReasons.push(`missing-package-peer:${expPkg.name}`);
      } else if (actPeer !== expPkg.cordisPeer) {
        failReasons.push(`package-peer-mismatch:${expPkg.name}:expected=${expPkg.cordisPeer},actual=${actPeer}`);
      }
      if (actualCordis !== null && parseStrictSemver(actualCordis)) {
        if (!satisfiesCordisPeer(actualCordis, expPkg.cordisPeer)) {
          failReasons.push(`cordis-peer-unsatisfied:${expPkg.name}:peer=${expPkg.cordisPeer},actual=${actualCordis}`);
        }
        if (actPeer !== null && !satisfiesCordisPeer(actualCordis, actPeer)) {
          failReasons.push(`cordis-actual-peer-unsatisfied:${expPkg.name}:peer=${actPeer},actual=${actualCordis}`);
        }
      }
    }

    // 产物清单摘要绑定必核（防止缺证据或新旧 chunk 混装）
    if (!loadedAssetDigests || Object.keys(loadedAssetDigests).length === 0) {
      unverifiedReasons.push('missing-loaded-asset-digests');
    } else if (!actual.assetDigests || Object.keys(actual.assetDigests).length === 0) {
      unverifiedReasons.push('missing-manifest-asset-digests');
    } else {
      for (const [assetName, loadedDigest] of Object.entries(loadedAssetDigests)) {
        if (typeof loadedDigest !== 'string' || loadedDigest.trim() === '') {
          unverifiedReasons.push(`empty-loaded-asset-digest:${assetName}`);
          continue;
        }
        const manifestDigest = actual.assetDigests[assetName];
        if (!manifestDigest) {
          failReasons.push(`unlisted-loaded-asset:${assetName}`);
        } else if (manifestDigest !== loadedDigest) {
          failReasons.push(`asset-digest-mismatch:${assetName}`);
        }
      }
    }
  }

  const reasons = [...failReasons, ...unverifiedReasons];
  const status: ClientCordisCheckStatus = failReasons.length > 0 ? 'fail' : unverifiedReasons.length > 0 ? 'unverified' : 'pass';

  return {
    check: CLIENT_CORDIS_COMPATIBILITY_CHECK,
    status,
    allowCandidateShell: status === 'pass',
    reasons,
    summary: {
      expectedCordis,
      actualCordis,
      cordisInstanceCount: instanceCount,
      artifactId,
      checkedPackages,
    },
  };
}

export interface CandidateShellActivationGate {
  readonly report: ClientCordisCheckReport;
  readonly activated: () => boolean;
  /** 仅在自检通过时启用候选外壳且最多启用一次；激活抛错时立即调用 rollback 释放半成品。 */
  tryActivate: (activate: () => void, rollback?: () => void) => boolean;
  /** 重置激活态（仅用于释放/回退旧壳后重新挂载）。 */
  release: (onRelease?: () => void) => void;
}

/** 候选外壳启用前门：自检未通过不启用、失败先撤销、同一挂载周期只启用一次。 */
export function createCandidateShellActivationGate(
  expected: ExpectedClientCordisManifest | null | undefined,
  actual: ActualClientBuildManifest | null | undefined,
  loadedAssetDigests?: Readonly<Record<string, string>> | null,
): CandidateShellActivationGate {
  const report = evaluateClientCordisCompatibility(expected, actual, loadedAssetDigests);
  let active = false;
  return {
    report,
    activated: () => active,
    tryActivate(activate, rollback) {
      if (!report.allowCandidateShell) return false;
      if (active) return true;
      try {
        activate();
        active = true;
        return true;
      } catch (err) {
        active = false;
        try { rollback?.(); } catch { /* 释放阶段不掩盖原始启动错误 */ }
        throw err;
      }
    },
    release(onRelease) {
      if (!active) return;
      active = false;
      onRelease?.();
    },
  };
}
