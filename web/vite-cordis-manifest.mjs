/**
 * #1108 第一步 E1（docs/cordis-client-shell-step1.md §3）：
 * Vite 构建期插件：在所有最终产物落盘后（writeBundle），从实际解析到的浏览器侧 node_modules 包元数据、
 * pnpm-lock.yaml 中 web 工作区 Cordis/DSH 依赖闭包的确定性锁摘要，以及落盘的 HTML/JS/CSS 真实字节摘要
 * 生成 dist/client-cordis-manifest.json（ActualClientBuildManifest）。
 *
 * 规则：
 * - 实际版本号与 peer 一律读自解析落盘的 node_modules/<pkg>/package.json，绝不抄写期望清单；
 * - 统计解析到的 @deepseek-ai/cordis 物理包根数（单实例应为 1，重复实例 >1 会被兼容门拒绝）；
 * - lockDigest 采用公开可复算算法 wm-web-cordis-lock-v1：从 pnpm-lock.yaml 提取 importers.web.dependencies
 *   与 packages 段里 6 个浏览器侧 Cordis/DSH 闭包包的 specifier、version、resolution.integrity，按包名升序规范化
 *   为 JSON 后取 SHA-256；
 * - 摘要在 writeBundle 阶段按磁盘最终字节计算（确保与 HTML/CSS/JS 后处理落盘内容逐字节一致）；
 * - 只输出相对产物名与 sha256 摘要，不写私源地址、凭据或构建机绝对路径。
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';

export const CLIENT_CORDIS_MANIFEST_FILE = 'client-cordis-manifest.json';
// #1108 S2 batch2：清单覆盖 E1 三包 + 第二批 8 包，artifactId 随口径升级（compatibility 门两侧同源，见 expected-manifest.ts）
export const DEFAULT_CLIENT_CORDIS_ARTIFACT_ID = 'wm-web-cordis-e1-batch2-dsh-0.2.2-rc.5';
export const WEB_CORDIS_LOCK_DIGEST_SCHEMA = 'wm-web-cordis-lock-v1';

export const WEB_CORDIS_LOCK_PACKAGES = Object.freeze([
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-context-menu',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-workspace',
  '@deepseek-ai/dsh-client-file-upload',
  '@deepseek-ai/dsh-api-session-controller',
  'immer',
  'zustand',
]);

const TRACKED_CLIENT_PACKAGES = [
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-client-ui-context-menu',
  '@deepseek-ai/dsh-client-ui-settings',
  '@deepseek-ai/dsh-client-ui-workspace',
  '@deepseek-ai/dsh-client-file-upload',
  '@deepseek-ai/dsh-api-session-controller',
];

function sha256Digest(content) {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
  return `sha256:${createHash('sha256').update(buf).digest('hex')}`;
}

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * 算法 wm-web-cordis-lock-v1：
 * 从 pnpm-lock.yaml 的文本中提取 web 工作区 6 个 Cordis/DSH 客户端闭包包的锁定事实：
 *   - importers.web.dependencies.<pkg>.specifier
 *   - importers.web.dependencies.<pkg>.version
 *   - packages.<pkg>@<baseVersion>.resolution.integrity
 * 任一包或字段缺失即返回 null（失败关闭）；完整时对规范化 JSON 计算 sha256:<hex>。
 * @param {string} lockYaml
 * @returns {string | null}
 */
export function computeWebCordisLockDigest(lockYaml) {
  if (typeof lockYaml !== 'string' || lockYaml.trim() === '') return null;
  const lines = lockYaml.replace(/\r\n/g, '\n').split('\n');

  // 1. 解析 importers -> web -> dependencies 下的目标包
  const webDeps = new Map();
  let inImporters = false;
  let inWeb = false;
  let inWebDeps = false;
  let currentPkg = null;

  for (const line of lines) {
    if (!inImporters) {
      if (line === 'importers:') inImporters = true;
      continue;
    }
    if (/^\S/.test(line)) break; // 离开 importers 顶层段
    if (!inWeb) {
      if (line === '  web:') inWeb = true;
      continue;
    }
    if (/^  \S/.test(line)) break; // 离开 importers.web
    if (!inWebDeps) {
      if (line === '    dependencies:') inWebDeps = true;
      continue;
    }
    if (/^    \S/.test(line)) break; // 离开 importers.web.dependencies

    const pkgMatch = /^      ([^:\s][^:]*|'[^']+'|"[^"]+"):$/.exec(line);
    if (pkgMatch) {
      const name = unquoteYamlScalar(pkgMatch[1]);
      currentPkg = WEB_CORDIS_LOCK_PACKAGES.includes(name) ? name : null;
      if (currentPkg && !webDeps.has(currentPkg)) webDeps.set(currentPkg, { specifier: null, version: null });
      continue;
    }
    if (currentPkg) {
      const fieldMatch = /^        (specifier|version):\s*(.+)$/.exec(line);
      if (fieldMatch) {
        webDeps.get(currentPkg)[fieldMatch[1]] = unquoteYamlScalar(fieldMatch[2]);
      }
    }
  }

  // 2. 解析 packages 段下各包的 resolution.integrity
  const pkgIntegrity = new Map();
  let inPackages = false;
  let currentPkgKey = null;

  for (const line of lines) {
    if (!inPackages) {
      if (line === 'packages:') inPackages = true;
      continue;
    }
    if (/^\S/.test(line)) break; // 离开 packages 顶层段
    const keyMatch = /^  ('[^']+'|"[^"]+"|[^:\s][^:]*):$/.exec(line);
    if (keyMatch) {
      currentPkgKey = unquoteYamlScalar(keyMatch[1]);
      continue;
    }
    if (currentPkgKey && /^    resolution:\s*\{/.test(line)) {
      const intMatch = /integrity:\s*([^,}\s]+)/.exec(line);
      if (intMatch) {
        pkgIntegrity.set(currentPkgKey, unquoteYamlScalar(intMatch[1]));
      }
    }
  }

  const canonicalPackages = [];
  for (const name of WEB_CORDIS_LOCK_PACKAGES) {
    const dep = webDeps.get(name);
    if (!dep || !dep.specifier || !dep.version) return null;
    // 去掉 pnpm peer 后缀，如 4.5.7(@types/react@18.3.31)(immer@10.2.0)(react@18.3.1) -> 4.5.7
    const baseVersion = dep.version.replace(/\(.*$/, '');
    const pkgKey = `${name}@${baseVersion}`;
    const integrity = pkgIntegrity.get(pkgKey);
    if (!integrity) return null;
    canonicalPackages.push({
      name,
      specifier: dep.specifier,
      version: dep.version,
      integrity,
    });
  }

  const payload = JSON.stringify({
    schema: WEB_CORDIS_LOCK_DIGEST_SCHEMA,
    packages: canonicalPackages,
  });
  return sha256Digest(payload);
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function resolvePackageJsonPath(req, pkgName) {
  try {
    return realpathSync(req.resolve(`${pkgName}/package.json`));
  } catch {
    return null;
  }
}

export function walkAssetDigests(outDir, relPrefix = '', acc = {}) {
  let names;
  try {
    names = readdirSync(outDir).sort();
  } catch {
    return acc;
  }
  for (const name of names) {
    const abs = join(outDir, name);
    const rel = relPrefix ? posix.join(relPrefix, name) : name;
    if (statSync(abs).isDirectory()) {
      walkAssetDigests(abs, rel, acc);
    } else if (/\.(?:html|js|mjs|css)$/.test(name)) {
      acc[rel] = sha256Digest(readFileSync(abs));
    }
  }
  return acc;
}

/**
 * 从指定 web 根目录解析实际安装的浏览器 Cordis 与 DSH 客户端三包元数据。
 * @param {string} webRoot
 * @param {{ artifactId?: string, assetDigests?: Record<string, string>, lockfilePath?: string | null }} [opts]
 */
export function buildActualClientCordisManifest(webRoot, opts = {}) {
  const absWebRoot = resolve(webRoot);
  const anchor = join(absWebRoot, 'package.json');
  const req = createRequire(anchor);

  const cordisRoots = new Set();
  let resolvedCordisVersion = null;

  const directCordisPkgPath = resolvePackageJsonPath(req, '@deepseek-ai/cordis');
  if (directCordisPkgPath) {
    const pkg = readJsonSafe(directCordisPkgPath);
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim() !== '') {
      resolvedCordisVersion = pkg.version.trim();
      cordisRoots.add(dirname(directCordisPkgPath));
    }
  }

  const packages = [];
  for (const pkgName of TRACKED_CLIENT_PACKAGES) {
    const pkgPath = resolvePackageJsonPath(req, pkgName);
    if (!pkgPath) continue;
    const pkg = readJsonSafe(pkgPath);
    if (!pkg) continue;
    const version = typeof pkg.version === 'string' && pkg.version.trim() !== '' ? pkg.version.trim() : null;
    const peerRaw = pkg.peerDependencies?.['@deepseek-ai/cordis'];
    const cordisPeer = typeof peerRaw === 'string' && peerRaw.trim() !== '' ? peerRaw.trim() : null;
    packages.push({ name: pkgName, version, cordisPeer });

    // 从每个客户端包自身视角再解析一次 @deepseek-ai/cordis，若出现第二份物理副本则计入实例数
    try {
      const pkgReq = createRequire(pkgPath);
      const peerCordisPath = resolvePackageJsonPath(pkgReq, '@deepseek-ai/cordis');
      if (peerCordisPath && existsSync(peerCordisPath)) {
        cordisRoots.add(dirname(peerCordisPath));
      }
    } catch {
      // ignore unresolved peer; instance count check below handles missing/duplicate roots
    }
  }

  const artifactId = typeof opts.artifactId === 'string' && opts.artifactId.trim() !== ''
    ? opts.artifactId.trim()
    : DEFAULT_CLIENT_CORDIS_ARTIFACT_ID;

  const lockfilePath = opts.lockfilePath === undefined ? resolve(webRoot, '..', 'pnpm-lock.yaml') : opts.lockfilePath;
  let lockDigest = null;
  if (typeof lockfilePath === 'string' && existsSync(lockfilePath)) {
    lockDigest = computeWebCordisLockDigest(readFileSync(lockfilePath, 'utf8'));
  }

  return {
    schemaVersion: 1,
    resolvedCordisVersion,
    cordisInstanceCount: cordisRoots.size,
    artifactId,
    lockDigest,
    packages,
    assetDigests: opts.assetDigests ?? {},
  };
}

/** Vite 构建插件：在全部产物写盘后输出 dist/client-cordis-manifest.json。 */
export function wmCordisBuildManifest(opts = {}) {
  let rootDir = process.cwd();
  let configuredOutDir = 'dist';
  return {
    name: 'wm-cordis-build-manifest',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      rootDir = config.root;
      configuredOutDir = config.build?.outDir || 'dist';
    },
    writeBundle(outputOptions) {
      const outDir = outputOptions?.dir ? resolve(outputOptions.dir) : resolve(rootDir, configuredOutDir);
      const assetDigests = walkAssetDigests(outDir);
      const manifest = buildActualClientCordisManifest(rootDir, {
        artifactId: opts.artifactId,
        assetDigests,
        lockfilePath: opts.lockfilePath,
      });
      writeFileSync(join(outDir, CLIENT_CORDIS_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    },
  };
}
