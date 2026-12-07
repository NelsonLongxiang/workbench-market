/** #1108 片 D 截图零差异门的配置与纯函数（不起浏览器、不起实例）：哪些页、哪些视口、哪些遮罩，哪些改动算「换外壳」，两个目录怎么比。
 *  口径来自 #1108 的界面分片方案第四节第 2 条与设计 docs/cordis-client-shell-step1.md §5：逐像素、阈值 0、基线现生成不入库、
 *  只遮事先逐条写明原因的动态区；不通过调阈值、删页面或重录基线来消除差异。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { comparePixels, decodePng, encodePng } from './png-pixels.mjs';

/** 9 页。{card} 在运行时换成合成卡片的编号。lifecycle 在合成实例上没装全景扩展，截到的是不可用态；最后一页是兜底 404。 */
export const PAGES = Object.freeze([
  { id: 'home', url: '/' },
  { id: 'team', url: '/team' },
  { id: 'access', url: '/access' },
  { id: 'market', url: '/market' },
  { id: 'work-items', url: '/work-items' },
  { id: 'lifecycle', url: '/lifecycle' },
  { id: 'settings', url: '/settings' },
  { id: 'use-reports', url: '/use/{card}/reports' },
  { id: 'not-found', url: '/synthetic-unknown-page' },
].map((p) => Object.freeze(p)));

/** 两档：宽屏，和窄屏（侧栏收起、折行）。 */
export const VIEWPORTS = Object.freeze([
  Object.freeze({ id: '1440', width: 1440, height: 900 }),
  Object.freeze({ id: '390', width: 390, height: 844 }),
]);

/** 允许遮罩的动态区。每一条要写 page、selector、reason；没有写明原因的不收。初始为空：浏览器时钟已钉住，实测确定性自检不需要遮罩，
 *  需要时在这里加一条并写清原因，不在别处放宽。 */
export const MASKS = Object.freeze([]);

/** 改了这些路径之一，才算「换外壳」的 PR，门才做完整比对。设计 §5：零未解释变化只对换外壳这一步成立；对所有 PR 生效的话，任何正常的界面改动都会变红。 */
export const SHELL_PATHS = Object.freeze(['web/src/cordis-shell/', 'web/src/App.tsx', 'web/src/main.tsx', 'web/index.html']);

export function isShellFile(file) {
  const f = String(file).replace(/\\/g, '/').replace(/^\.\//, '');
  return SHELL_PATHS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
}
export function shellChanged(files) { return files.filter(isShellFile); }

export function validateMasks(masks = MASKS) {
  const bad = [];
  for (const [i, m] of masks.entries()) {
    if (!PAGES.some((p) => p.id === m?.page)) bad.push(`遮罩 ${i}：page 不是这 9 页之一`);
    if (typeof m?.selector !== 'string' || !m.selector.trim()) bad.push(`遮罩 ${i}：缺 selector`);
    if (typeof m?.reason !== 'string' || m.reason.trim().length < 8) bad.push(`遮罩 ${i}：没写明原因（至少 8 个字）`);
  }
  return bad;
}

export function imageNames() {
  return PAGES.flatMap((p) => VIEWPORTS.map((v) => `${p.id}@${v.id}.png`));
}

/** 比两个目录里同一组截图。缺任何一张都算败（不能因为没截到就当没差异）。
 *  @param {string} baseDir 基线（换外壳前）；@param {string} candDir 候选；@param {string} [diffDir] 有差异时把差异图写在这里 */
export function compareDirs(baseDir, candDir, diffDir) {
  const rows = [];
  for (const name of imageNames()) {
    const a = join(baseDir, name), b = join(candDir, name);
    if (!existsSync(a) || !existsSync(b)) { rows.push({ name, ok: false, why: `缺图：${!existsSync(a) ? '基线' : '候选'}没有 ${name}` }); continue; }
    let cmp;
    try { cmp = comparePixels(decodePng(readFileSync(a)), decodePng(readFileSync(b))); } catch (e) { rows.push({ name, ok: false, why: '读图失败：' + (e?.message ?? e) }); continue; }
    if (cmp.same) { rows.push({ name, ok: true }); continue; }
    let diffFile;
    if (diffDir && cmp.diff) { mkdirSync(diffDir, { recursive: true }); diffFile = join(diffDir, 'diff-' + name); writeFileSync(diffFile, encodePng(cmp.diff)); }
    rows.push({ name, ok: false, why: cmp.reason ?? `${cmp.diffCount} / ${cmp.total} 个像素不同，外框 (${cmp.bbox.x0},${cmp.bbox.y0})–(${cmp.bbox.x1},${cmp.bbox.y1})`, ...(diffFile ? { diffFile } : {}) });
  }
  return rows;
}
