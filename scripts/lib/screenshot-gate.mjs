/** #1108 片 D 截图零差异门的配置与纯函数（不起浏览器、不起实例）：哪些页、哪些视口、哪些遮罩，哪些改动算「换外壳」，两个目录怎么比。
 *  口径来自 #1108 的界面分片方案第四节第 2 条与设计 docs/cordis-client-shell-step1.md §5：逐像素、阈值 0、基线现生成不入库、
 *  只遮事先逐条写明原因的动态区；不通过调阈值、删页面或重录基线来消除差异。 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparePixels, decodePng, encodePng } from './png-pixels.mjs';

/** #1108 F-APPS：合成自产台的 slug 与「台自己的脚本跑过、样式也加载上了」的标记（台的 app.js 核过样式表才写 data-ready=yes）。 */
export const APP_SLUG = 'shot-app';
export const APP_READY = '#shot-app[data-ready=yes]';
/** `/apps/` 是服务端路径（静态托管 + CSP sandbox），不进客户端路由清单，也不挂任何布局插件：单列一个类别，图名照非 shell 写法带上它。 */
export const SERVER_PATH = 'server';

/** 每个 .scene.json 注册一个场景，按文件名排序。候选树的清单供基线和候选共用。 */
export function loadScenes(directory = new URL('./screenshot-scenes/', import.meta.url)) {
  const folder = fileURLToPath(directory);
  const files = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.scene.json'))
    .map((entry) => entry.name).sort();
  if (files.length === 0) throw new Error('截图场景清单为空');
  const ids = new Set();
  const text = (value) => typeof value === 'string' && value.trim().length > 0;
  const layouts = ['shell', 'frameless-use', SERVER_PATH];
  return Object.freeze(files.map((file) => {
    let scene;
    try { scene = JSON.parse(readFileSync(join(folder, file), 'utf8')); }
    catch (error) { throw new Error(file + '：无法读取截图场景', { cause: error }); }
    const invalid = (field) => { throw new Error(file + '：无效或缺少 ' + field); };
    if (scene === null || typeof scene !== 'object' || Array.isArray(scene)) invalid('场景对象');
    if (typeof scene.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(scene.id)) invalid('id');
    if (ids.has(scene.id)) throw new Error(file + '：重复场景 id ' + scene.id);
    ids.add(scene.id);
    if (!text(scene.url) || !scene.url.startsWith('/') || scene.url.startsWith('//') || scene.url.includes('\\')) invalid('url');
    if (!layouts.includes(scene.layout)) invalid('layout');
    for (const field of ['click', 'pre_click', 'expect', 'seed_mcp_session']) {
      if (Object.hasOwn(scene, field) && !text(scene[field])) invalid(field);
    }
    if (scene.click && !scene.expect) invalid('expect');
    if (scene.pre_click && !scene.click) invalid('click');
    for (const field of ['admin', 'person', 'mcp_decision_fixture']) {
      if (Object.hasOwn(scene, field) && typeof scene[field] !== 'boolean') invalid(field);
    }
    if (Object.hasOwn(scene, 'frame_expect')) {
      if (!Array.isArray(scene.frame_expect) || scene.frame_expect.length !== 2 || !scene.frame_expect.every(text)) invalid('frame_expect');
      Object.freeze(scene.frame_expect);
    }
    return Object.freeze(scene);
  }));
}

export const PAGES = loadScenes();

/** 布局轴（#1108 第一步片 C 合入后，#1352 `25bf11ca`）：两个布局插件 `wm.layout.shell`（带侧栏）与 `wm.layout.frameless-use`（无侧栏）。
 *  布局是**路由**的属性（route-manifest 的 `layout`，由 layoutOfPath 选），同一页只会挂在一种布局下，强行换布局截出的不是真实画面——
 *  所以不是「每页 × 每种布局」的乘积，而是每页标明自己的布局（PAGES[].layout，单测核它与路由清单一致），矩阵须两种都覆盖。
 *  命名：`shell` 页保持片 D 的 `<页>@<视口>.png` 不变；其余布局写成 `<页>@<布局>@<视口>.png`，与片 D 的图不混。
 *  改名那一次基线在本片合入的头现生成（门本就每次从 main 头现生成基线，不入库）。 */
export const LAYOUTS = Object.freeze([
  Object.freeze({ id: 'shell', plugin: 'wm.layout.shell' }),
  Object.freeze({ id: 'frameless-use', plugin: 'wm.layout.frameless-use' }),
]);

/** 两档：宽屏，和窄屏（侧栏收起、折行）。 */
export const VIEWPORTS = Object.freeze([
  Object.freeze({ id: '1440', width: 1440, height: 900 }),
  Object.freeze({ id: '390', width: 390, height: 844 }),
]);

/** 允许遮罩的动态区。每一条要写 page、selector、reason；没有写明原因的不收。初始为空：浏览器时钟已钉住，实测确定性自检不需要遮罩，
 *  需要时在这里加一条并写清原因，不在别处放宽。 */
export const MASKS = Object.freeze([]);

/** **临时的门**（统筹裁定 #1347 评论 7481029086）：只为 #1108 第一步「换外壳」存在。第一步各片合入后撤掉——
 *  删 .github/workflows/ci.yml 里「截图零差异门」三步与单测一步、本文件、scripts/screenshot-gate-browser.{mjs,py}、
 *  scripts/screenshot-gate-unit.mjs、scripts/lib/screenshot-scenes/、scripts/lib/png-pixels.mjs（若别处没用），并改设计 §5 那一段；
 *  由第一步最后一片（设计 §4 的 E4「同头完整验收」）的作者在同一个 PR 里删，统筹在 #1108 第一步收口时核。 */
export const GATE_SUNSET = '#1108 第一步各片合入后撤掉（由 E4 同头完整验收那一片的作者删，统筹收口时核）';

/** 只对**标明**换外壳的 PR 做完整比对：PR 标题里带下面任一个标记。改了外壳文件但没标明的 PR 不比、只提示——
 *  App.tsx 是路由表，加页、下线页的普通界面改动都会碰它，不能被这道门挡住（#1347 评审 7480945989）。 */
export const SHELL_SWAP_MARKERS = Object.freeze(['[换外壳]', '[shell-swap]']);
export function isShellSwapPr(title) {
  const t = typeof title === 'string' ? title : '';
  return SHELL_SWAP_MARKERS.some((m) => t.includes(m));
}

/** 这几个路径只用来在没标明时给提示（「改了外壳文件、但没标明换外壳，所以没比」），不再决定比不比。 */
export const SHELL_PATHS = Object.freeze(['web/src/cordis-shell/', 'web/src/App.tsx', 'web/src/main.tsx', 'web/index.html']);

export function isShellFile(file) {
  const f = String(file).replace(/\\/g, '/').replace(/^\.\//, '');
  return SHELL_PATHS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
}
export function shellChanged(files) { return files.filter(isShellFile); }

/** 比不比：--force 或 PR 标题标明换外壳才比；否则跳过，改了外壳文件时在说明里点出来。 */
export function decideGate({ title, files = [], force = false }) {
  const touched = shellChanged(files);
  if (force) return { run: true, why: '强制运行' };
  if (isShellSwapPr(title)) return { run: true, why: 'PR 标题标明了换外壳' + (touched.length ? '，改了：' + touched.slice(0, 8).join('、') + (touched.length > 8 ? ' 等' + touched.length + ' 个' : '') : '') };
  const hint = touched.length
    ? '改了外壳相关文件（' + touched.slice(0, 8).join('、') + '），但 PR 标题没标明换外壳（' + SHELL_SWAP_MARKERS.join(' 或 ') + '），按普通界面改动处理、不比。若这就是换外壳，请在标题加标记后再推一次或重跑 CI。'
    : '这个 PR 没标明换外壳（' + SHELL_SWAP_MARKERS.join(' 或 ') + '），不比。';
  return { run: false, why: hint };
}

export function validateMasks(masks = MASKS) {
  const bad = [];
  for (const [i, m] of masks.entries()) {
    if (!PAGES.some((p) => p.id === m?.page)) bad.push(`遮罩 ${i}：page 不是这组页之一`);
    if (typeof m?.selector !== 'string' || !m.selector.trim()) bad.push(`遮罩 ${i}：缺 selector`);
    if (typeof m?.reason !== 'string' || m.reason.trim().length < 8) bad.push(`遮罩 ${i}：没写明原因（至少 8 个字）`);
  }
  return bad;
}

/** 一页一个视口的图名：shell 页 `<页>@<视口>.png`（片 D 原名），其余 `<页>@<布局>@<视口>.png`。浏览器一侧按 config 里每页的 names 存图，不自己拼。 */
export function imageName(page, viewport) {
  return page.layout === 'shell' ? `${page.id}@${viewport.id}.png` : `${page.id}@${page.layout}@${viewport.id}.png`;
}
export function imageNames() {
  return PAGES.flatMap((p) => VIEWPORTS.map((v) => imageName(p, v)));
}

/** 比两个目录里同一组截图。缺任何一张都算败（不能因为没截到就当没差异）。
 *  @param {string} baseDir 基线（换外壳前）；@param {string} candDir 候选；@param {string} [diffDir] 有差异时把差异图写在这里 */
export function compareDirs(baseDir, candDir, diffDir, names = imageNames()) {
  const rows = [];
  for (const name of names) {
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
