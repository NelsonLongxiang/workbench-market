/** #1108 片 D 截图零差异门的配置与纯函数（不起浏览器、不起实例）：哪些页、哪些视口、哪些遮罩，哪些改动算「换外壳」，两个目录怎么比。
 *  口径来自 #1108 的界面分片方案第四节第 2 条与设计 docs/cordis-client-shell-step1.md §5：逐像素、阈值 0、基线现生成不入库、
 *  只遮事先逐条写明原因的动态区；不通过调阈值、删页面或重录基线来消除差异。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { comparePixels, decodePng, encodePng } from './png-pixels.mjs';

/** #1108 F-APPS：合成自产台的 slug 与「台自己的脚本跑过、样式也加载上了」的标记（台的 app.js 核过样式表才写 data-ready=yes）。 */
export const APP_SLUG = 'shot-app';
export const APP_READY = '#shot-app[data-ready=yes]';
/** `/apps/` 是服务端路径（静态托管 + CSP sandbox），不进客户端路由清单，也不挂任何布局插件：单列一个类别，图名照非 shell 写法带上它。 */
export const SERVER_PATH = 'server';

/** 13 页。{card} 在运行时换成合成卡片的编号，{app} 换成合成自产台的 slug，{app_card} 换成那张台的卡片编号。lifecycle 在合成实例上没装全景扩展，截到的是不可用态；最后一页是兜底 404。
 *  #1108 F-JSON：种子存了一份两张视图（board、detail）的数据视图描述，`/use/{card}/detail` 按 viewKey 截第二张，走 json-render 渲染链。
 *  `person: true` 的页带种子用的业务会话打开：视图台入口按业务身份判权，只带管理口令会被 403 退回嵌页面（截到的是「暂不内嵌」提示，
 *  不是数据视图——U2 时 use-entry 就是这样）。`expect` 是截图前必须出现的选择器，没出现就当没画完、门失败，不截错画面。
 *  #1108 U2（视觉与数据基线补全）在片 D 的 9 页上补了无侧栏入口页 `/use/{card}`（frameless-use 布局的入口，渲染该卡片的数据视图），
 *  并给合成实例种了管理层身份、一条台库与一份数据集行，让 market / work-items / use-entry 这三页有真实数据可截（见 screenshot-gate-browser.mjs 的 seedData）。
 *  #1108 F-APPS：种子经替身 GitHub 同步一张合成自产台（冻结的 index.html + 相对路径的 style.css / app.js）。两个入口：直接打开
 *  `/apps/{app}/`（服务端路径，`layout: 'server'`，截前要求出现 APP_READY——被 SPA 回退画成市场就没有它），与从卡片嵌入入口
 *  `/use/{app_card}`（frameless-use，iframe 走 /go/<卡>/）。`admin: false` 的页在不带管理口令的浏览器上下文里开：本标签页存着管理口令时
 *  GoFrame 不内嵌（#292 M4），带着口令截到的是「暂不内嵌」提示。`frame_expect` 是 [框的选择器, 框里必须出现的选择器]。 */
export const PAGES = Object.freeze([
  { id: 'home', url: '/', layout: 'shell' },
  { id: 'team', url: '/team', layout: 'shell' },
  { id: 'access', url: '/access', layout: 'shell' },
  { id: 'access-revoke', url: '/access', layout: 'shell', person: true, pre_click: '[data-testid=acc-people-table] .ant-table-row-expand-icon', click: '[data-testid=acc-revoke]', expect: '[role=dialog] [aria-label="收回理由"]' },
  { id: 'market', url: '/market', layout: 'shell' },
  { id: 'work-items', url: '/work-items', layout: 'shell' },
  { id: 'lifecycle', url: '/lifecycle', layout: 'shell' },
  { id: 'settings', url: '/settings', layout: 'shell' },
  { id: 'type-editor', url: '/types', layout: 'shell', click: '.wm-page button:has-text("新增类型")', expect: '[role=dialog] input[id=key]' },
  { id: 'mcp-responsibility', url: '/mcp-gateways', layout: 'shell', click: ':text-is("提议归属")', expect: '[aria-label="站内个人主体"]' },
  { id: 'cockpit-views', url: '/cockpit/{cockpit}', layout: 'shell', pre_click: '[data-testid=ck-edit]', click: '[data-testid=ck-bv-manage]', expect: '[data-testid=ck-bv-manage-panel]' },
  { id: 'dataset-describe', url: '/bench-datasets/{bench}', layout: 'shell', person: true, admin: false, click: '[data-testid=dataset-describe][data-name=runs]', expect: '[data-testid=describe-text]' },
  { id: 'dataset-restore-snapshot', url: '/bench-datasets/{bench}', layout: 'shell', person: true, admin: false, click: '[data-testid=dataset-restore-snapshot][data-name=runs]', expect: '[data-testid=restore-empty]' },
  { id: 'dataset-lifecycle', url: '/bench-datasets/{bench}', layout: 'shell', person: true, admin: false, click: '[data-testid=dataset-retire][data-name=runs]', expect: '[data-testid=lifecycle-blockers]' },
  { id: 'dataset-drop', url: '/bench-datasets/{bench}', layout: 'shell', person: true, admin: false, click: '[data-testid=dataset-drop][data-name=runs]', expect: '[data-testid=drop-blockers]' },
  { id: 'bench-mcp-approve', url: '/bench-mcp/{bench}', layout: 'shell', person: true, admin: false, mcp_decision_fixture: true, click: '[data-testid=bench-mcp-approve]', expect: '[role=dialog]:has([data-testid=bench-mcp-dialog]) textarea[data-testid=bench-mcp-note-input][placeholder="可以留一句（会话看得到）"]' },
  { id: 'bench-mcp-reject', url: '/bench-mcp/{bench}', layout: 'shell', person: true, admin: false, mcp_decision_fixture: true, click: '[data-testid=bench-mcp-reject]', expect: '[role=dialog]:has([data-testid=bench-mcp-dialog]) textarea[data-testid=bench-mcp-note-input][placeholder="驳回理由（必填，会话看得到）"]' },
  { id: 'use-reports', url: '/use/{card}/reports', layout: 'frameless-use' },
  { id: 'use-entry', url: '/use/{card}', layout: 'frameless-use', person: true, expect: '[data-testid=bench-page]' },
  { id: 'use-view', url: '/use/{card}/detail', layout: 'frameless-use', person: true, expect: '[data-testid=bench-page]' },
  // #1108 对话框试点：同一入口页点开「改名」后的画面（对话框由外壳的槽 wm.dialog 画）。click 是截前点一下的选择器；
  // expect 是点完必须出现的。种子身份持属主授予（管理层），入口给 can.rename，顶栏才出这个按钮
  { id: 'use-entry-rename', url: '/use/{card}', layout: 'frameless-use', person: true, click: '[data-testid=bench-page-rename]', expect: '[data-testid=bench-rename-input]' },
  { id: 'use-entry-link', url: '/use/{card}', layout: 'frameless-use', person: true, click: '[data-testid=bench-page-link]', expect: '[data-testid=bench-link-current]' },
  { id: 'apps-direct', url: '/apps/{app}/', layout: SERVER_PATH, expect: APP_READY },
  { id: 'use-app', url: '/use/{app_card}', layout: 'frameless-use', admin: false, expect: 'iframe.wm-use-frame', frame_expect: Object.freeze(['iframe.wm-use-frame', APP_READY]) },
  { id: 'not-found', url: '/synthetic-unknown-page', layout: 'shell' },
].map((p) => Object.freeze(p)));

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

/** 一页一个视口的图名：shell 页 `<页>@<视口>.png`（片 D 原名），其余 `<页>@<布局>@<视口>.png`。浏览器一侧按 config 里每页的 names 存图，不自己拼。 */
export function imageName(page, viewport) {
  return page.layout === 'shell' ? `${page.id}@${viewport.id}.png` : `${page.id}@${page.layout}@${viewport.id}.png`;
}
export function imageNames() {
  return PAGES.flatMap((p) => VIEWPORTS.map((v) => imageName(p, v)));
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
