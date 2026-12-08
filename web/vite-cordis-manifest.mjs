/**
 * #1108 第一步 E1（docs/cordis-client-shell-step1.md §3）：
 * Vite 构建期插件：在所有最终产物落盘后（writeBundle），从实际解析到的浏览器侧 node_modules 包元数据
 * 与落盘的 HTML/JS/CSS 真实字节摘要生成 dist/client-cordis-manifest.json（ActualClientBuildManifest）。
 *
 * 规则：
 * - 实际版本号与 peer 一律读自解析落盘的 node_modules/<pkg>/package.json，绝不抄写期望清单；
 * - 统计解析到的 @deepseek-ai/cordis 物理包根数（单实例应为 1，重复实例 >1 会被兼容门拒绝）；
 * - 摘要在 writeBundle 阶段按磁盘最终字节计算（确保与 HTML/CSS/JS 后处理落盘内容逐字节一致）；
 * - 只输出相对产物名与 sha256 摘要，不写私源地址、凭据或构建机绝对路径。
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';

export const CLIENT_CORDIS_MANIFEST_FILE = 'client-cordis-manifest.json';
export const DEFAULT_CLIENT_CORDIS_ARTIFACT_ID = 'wm-web-cordis-e1-dsh-0.2.2-rc.5';

const TRACKED_CLIENT_PACKAGES = [
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-store',
];

function sha256Digest(content) {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
  return `sha256:${createHash('sha256').update(buf).digest('hex')}`;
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

function walkAssetDigests(outDir, relPrefix = '', acc = {}) {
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
 * @param {{ artifactId?: string, assetDigests?: Record<string, string> }} [opts]
 */
export function buildActualClientCordisManifest(webRoot, opts = {}) {
  const anchor = join(webRoot, 'package.json');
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

  return {
    schemaVersion: 1,
    resolvedCordisVersion,
    cordisInstanceCount: cordisRoots.size,
    artifactId,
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
      });
      writeFileSync(join(outDir, CLIENT_CORDIS_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    },
  };
}
