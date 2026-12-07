/** #1108 片 D 截图零差异门的配置与纯函数（不起浏览器、不起实例）：哪些页、哪些视口、哪些遮罩，哪些改动算「换外壳」，两个目录怎么比。
 *  口径来自 #1108 的界面分片方案第四节第 2 条与设计 docs/cordis-client-shell-step1.md §5：逐像素、阈值 0、基线现生成不入库、
 *  只遮事先逐条写明原因的动态区；不通过调阈值、删页面或重录基线来消除差异。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { comparePixels, decodePng, encodePng } from './png-pixels.mjs';

/** 10 页。{card} 在运行时换成合成卡片的编号。lifecycle 在合成实例上没装全景扩展，截到的是不可用态；最后一页是兜底 404。
 *  #1108 U2（视觉与数据基线补全）在片 D 的 9 页上补了无侧栏入口页 `/use/{card}`（frameless-use 布局的入口，渲染该卡片的数据视图），
 *  并给合成实例种了管理层身份、一条台库与一份数据集行，让 market / work-items / use-entry 这三页有真实数据可截（见 screenshot-gate-browser.mjs 的 seedData）。 */
export const PAGES = Object.freeze([
  { id: 'home', url: '/' },
  { id: 'team', url: '/team' },
  { id: 'access', url: '/access' },
  { id: 'market', url: '/market' },
  { id: 'work-items', url: '/work-items' },
  { id: 'lifecycle', url: '/lifecycle' },
  { id: 'settings', url: '/settings' },
  { id: 'use-reports', url: '/use/{card}/reports' },
  { id: 'use-entry', url: '/use/{card}' },
  { id: 'not-found', url: '/synthetic-unknown-page' },
].map((p) => Object.freeze(p)));

/** 布局轴（#1108 第一步片 C 起）：现在只有一种布局，片 C(#1352) 合入后这里加 `{ id: 'frameless-use' }` 之外的第二项（`shell` 与
 *  `frameless-use` 两种挂法各截一套）。加项后 imageNames() 会多出一组名字，**基线要在片 C 合入的那个头重生成一次**，
 *  旧基线不跨布局复用（同一页在两种布局下的排版本就该不同，跨布局比只会误报）。 */
export const LAYOUTS = Object.freeze([
  Object.freeze({ id: 'default' }),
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
 *  scripts/screenshot-gate-unit.mjs、scripts/lib/png-pixels.mjs（若别处没用），并改设计 §5 那一段；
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

export function imageNames() {
  // 布局轴的命名：`default` 保持片 D 的名字不变（旧基线还能用）；将来第二种布局用 `<页>@<布局>@<视口>.png`，与片 D 的图不混。
  return LAYOUTS.flatMap((l) => PAGES.flatMap((p) => VIEWPORTS.map((v) => (l.id === 'default' ? `${p.id}@${v.id}.png` : `${p.id}@${l.id}@${v.id}.png`))));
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
