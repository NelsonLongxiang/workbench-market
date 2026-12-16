#!/usr/bin/env node
/**
 * #1108 片 D 截图零差异门的单测（纯函数，不起浏览器、不起实例）：
 * 1. PNG 读写往返：RGB/RGBA、五种行滤波、校验和不对、不是 PNG、不收的格式；
 * 2. 逐像素比对：阈值 0（一个通道差 1 也算不同）、尺寸不同、差异数与外框、差异图；
 * 3. 两个目录的比对：缺图判败、差异图落盘、全同判过；
 * 4. 「换外壳」判定：哪些文件算；遮罩清单的校验；全部现有场景保留，新增场景按文件发现。
 * 全部用合成数据，不连网络。
 */
import { deflateSync } from 'node:zlib';
import { crc32 } from 'node:zlib';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pythonBin } from './python-bin.mjs';
import { comparePixels, decodePng, encodePng } from './lib/png-pixels.mjs';
import { gate, selfcheck } from './screenshot-gate-browser.mjs';
import { BUILT_IN_ROUTE_MANIFEST } from '../web/src/cordis-shell/route-manifest.ts';
import { layoutOfPath } from '../web/src/cordis-shell/layout-plan.ts';
import { APP_READY, APP_SLUG, SERVER_PATH, GATE_SUNSET, LAYOUTS, MASKS, PAGES, imageName, SHELL_PATHS, SHELL_SWAP_MARKERS, VIEWPORTS, compareDirs, decideGate, imageNames, isShellFile, isShellSwapPr, shellChanged, loadScenes, validateMasks } from './lib/screenshot-gate.mjs';

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };
const throws = (fn, re, name) => { try { fn(); ok(false, name); } catch (e) { ok(re.test(String(e?.message ?? e)), name + '（' + String(e?.message ?? e).slice(0, 40) + '）'); } };

const img = (w, h, f) => { const rgba = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) { const [r, g, b, a] = f(i % w, Math.floor(i / w)); rgba.set([r, g, b, a], i * 4); } return { width: w, height: h, rgba }; };
const gradient = (w, h) => img(w, h, (x, y) => [(x * 7) & 255, (y * 13) & 255, ((x + y) * 5) & 255, 255]);

/** 手工拼一个指定颜色类型和行滤波的 PNG（编码器只会写滤波 0，别的滤波要自己做）。 */
function rawPng(w, h, color, filterOf, pixel, depth = 8, interlace = 0) {
  const bpp = color === 6 ? 4 : 3, stride = w * bpp, rows = [];
  const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride);
  const px = Array.from({ length: h }, (_, y) => { const r = Buffer.alloc(stride); for (let x = 0; x < w; x++) { const p = pixel(x, y); for (let k = 0; k < bpp; k++) r[x * bpp + k] = p[k]; } return r; });
  for (let y = 0; y < h; y++) {
    const f = filterOf(y), line = Buffer.alloc(stride + 1); line[0] = f;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y][x - bpp] : 0, b = y > 0 ? px[y - 1][x] : 0, c = x >= bpp && y > 0 ? px[y - 1][x - bpp] : 0;
      let pred = 0;
      if (f === 1) pred = a; else if (f === 2) pred = b; else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[x + 1] = (px[y][x] - pred) & 255;
    }
    rows.push(line);
  }
  void cur; void prev;
  const ch = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = color; ihdr[12] = interlace;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', ihdr), ch('IDAT', deflateSync(Buffer.concat(rows))), ch('IEND', Buffer.alloc(0))]);
}

console.log('PNG 读写');
{
  const a = gradient(17, 9);
  const back = decodePng(encodePng(a));
  ok(back.width === 17 && back.height === 9 && Buffer.compare(Buffer.from(back.rgba), Buffer.from(a.rgba)) === 0, '编码再解码，像素不变');
  const pix = (x, y) => [(x * 31 + y * 7) & 255, (x * 3 + y * 11) & 255, (x ^ y) & 255, 200 + ((x + y) & 31)];
  for (const f of [0, 1, 2, 3, 4]) {
    const d = decodePng(rawPng(11, 8, 6, () => f, pix));
    let same = true; for (let y = 0; y < 8; y++) for (let x = 0; x < 11; x++) { const p = pix(x, y); for (let k = 0; k < 4; k++) if (d.rgba[(y * 11 + x) * 4 + k] !== p[k]) same = false; }
    ok(same, '行滤波 ' + f + '（RGBA）还原对');
  }
  const mixed = decodePng(rawPng(11, 8, 6, (y) => y % 5, pix));
  ok(mixed.rgba[0] === pix(0, 0)[0], '每行换一种滤波也对');
  const rgb = decodePng(rawPng(6, 5, 2, (y) => (y % 4) + 1, (x, y) => [x * 40, y * 50, 7]));
  ok(rgb.rgba[3] === 255 && rgb.rgba[0] === 0 && rgb.rgba[4] === 40, 'RGB 补满不透明通道');
  throws(() => decodePng(Buffer.from('not a png at all, just text .............')), /不是 PNG/, '不是 PNG 直接抛');
  const good = encodePng(a); const broken = Buffer.from(good); broken[broken.length - 20] ^= 1;
  throws(() => decodePng(broken), /校验和|长度|IDAT|滤波/, '数据被改动（校验和不对）抛');
  throws(() => decodePng(rawPng(4, 4, 6, () => 0, () => [1, 2, 3, 4], 16)), /只收 8 位.*depth=16/, '16 位 PNG 不收（校验和是对的，是格式被拒）');
  throws(() => decodePng(rawPng(4, 4, 6, () => 0, () => [1, 2, 3, 4], 8, 1)), /interlace=1/, '隔行 PNG 不收');
  throws(() => decodePng(rawPng(4, 4, 0, () => 0, () => [1, 2, 3, 4])), /color=0/, '灰度 PNG 不收');
}

console.log('逐像素比对');
{
  const a = gradient(40, 30);
  ok(comparePixels(a, a).same && comparePixels(a, a).diffCount === 0, '同一张图：相同');
  const one = { ...a, rgba: new Uint8Array(a.rgba) }; one.rgba[(10 * 40 + 20) * 4 + 1] ^= 1; // 一个通道差 1
  const c1 = comparePixels(a, one);
  ok(!c1.same && c1.diffCount === 1 && c1.bbox.x0 === 20 && c1.bbox.y0 === 10 && c1.bbox.x1 === 20 && c1.bbox.y1 === 10, '一个像素的一个通道差 1：判不同，数得出，外框是那一点（阈值 0）');
  const alpha = { ...a, rgba: new Uint8Array(a.rgba) }; alpha.rgba[3] = 254;
  ok(!comparePixels(a, alpha).same, '透明度差 1 也算不同');
  const box = { ...a, rgba: new Uint8Array(a.rgba) }; for (const [x, y] of [[3, 4], [30, 25]]) box.rgba[(y * 40 + x) * 4] ^= 255;
  const c2 = comparePixels(a, box);
  ok(c2.diffCount === 2 && c2.bbox.x0 === 3 && c2.bbox.y0 === 4 && c2.bbox.x1 === 30 && c2.bbox.y1 === 25, '两处不同：数 2，外框框住两处');
  ok(c2.diff.rgba[(4 * 40 + 3) * 4] === 255 && c2.diff.rgba[(4 * 40 + 3) * 4 + 1] === 0 && c2.diff.rgba[(0 * 40 + 0) * 4 + 3] === 255, '差异图：不同处标红，别处压暗且不透明');
  const bigger = gradient(40, 31);
  const c3 = comparePixels(a, bigger);
  ok(!c3.same && /尺寸不同/.test(c3.reason) && c3.diffCount === -1, '高度差 1：尺寸不同，直接判不同');
  ok(!comparePixels(a, gradient(41, 30)).same, '宽度差 1：判不同');
}

console.log('两个目录的比对');
{
  const dir = mkdtempSync(join(tmpdir(), 'shot-gate-unit-'));
  try {
    const mk = (name, tweak) => { const d = join(dir, name); mkdirSync(d, { recursive: true }); for (const f of imageNames()) { const im = gradient(24, 18); if (tweak) tweak(f, im); writeFileSync(join(d, f), encodePng(im)); } return d; };
    const base = mk('base'), same = mk('same');
    ok(compareDirs(base, same).every((r) => r.ok) && compareDirs(base, same).length === imageNames().length, '清单中的截图全同：全过');
    const diff = mk('diff', (f, im) => { if (f === 'market@390.png') im.rgba[5 * 4] ^= 1; });
    const out = join(dir, 'diffs'), rows = compareDirs(base, diff, out);
    const bad = rows.filter((r) => !r.ok);
    ok(bad.length === 1 && bad[0].name === 'market@390.png' && /1 \/ 432 个像素不同/.test(bad[0].why), '只有被动过的那一张判败，说得出差异像素数');
    ok(bad[0].diffFile && existsSync(bad[0].diffFile) && decodePng(readFileSync(bad[0].diffFile)).width === 24, '差异图落了盘，是一张能读的 PNG');
    const missing = mk('missing'); rmSync(join(missing, 'team@1440.png'));
    const m = compareDirs(base, missing).filter((r) => !r.ok);
    ok(m.length === 1 && /缺图：候选/.test(m[0].why), '候选少一张：判败，不当成没差异');
    const emptyBase = join(dir, 'empty'); mkdirSync(emptyBase);
    ok(compareDirs(emptyBase, same).every((r) => !r.ok && /缺图：基线/.test(r.why)), '基线一张都没有：全部判败（不会因为没截到而通过）');
    const resized = mk('resized', (f) => {}); writeFileSync(join(resized, 'home@1440.png'), encodePng(gradient(24, 19)));
    ok(compareDirs(base, resized).filter((r) => !r.ok).some((r) => r.name === 'home@1440.png' && /尺寸不同/.test(r.why)), '页面变高 1 像素：判败并说尺寸不同');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log('清单与「换外壳」判定');
{
  // 固定基线取自主线 ca3c30db 拆分前的 PAGES。按发现顺序筛出旧场景，比较完整配置。
  const baseline = JSON.parse(readFileSync(new URL('./fixtures/screenshot-scenes-before-split.json', import.meta.url), 'utf8'));
  const baselineIds = new Set(baseline.map((scene) => scene.id));
  const existing = PAGES.filter((scene) => baselineIds.has(scene.id));
  const pagesById = new Map(PAGES.map((page) => [page.id, page]));
  const changed = baseline.filter((scene) => JSON.stringify(pagesById.get(scene.id)) !== JSON.stringify(scene)).map((scene) => scene.id);
  ok(JSON.stringify(existing) === JSON.stringify(baseline), '既有截图场景完整配置与相对顺序匹配主线快照'
    + (changed.length ? '，缺少或配置变化：' + changed.join('、') : ''));
  ok(VIEWPORTS.map((v) => v.width + 'x' + v.height).join(' ') === '1440x900 390x844', '视口是 1440×900 与 390×844');
  ok(new Set(imageNames()).size === PAGES.length * VIEWPORTS.length, '每个场景在每个视口有唯一图名');
  ok(LAYOUTS.map((l) => l.id + '=' + l.plugin).join(' ') === 'shell=wm.layout.shell frameless-use=wm.layout.frameless-use', '#1108 布局轴：片 C 的两个布局插件 shell 与 frameless-use');
  const fillUrl = (u) => u.replace('{app_card}', '43').replace('{app}', APP_SLUG).replace('{card}', '42');
  ok(PAGES.filter((p) => p.layout !== SERVER_PATH).every((p) => p.layout === layoutOfPath(fillUrl(p.url), BUILT_IN_ROUTE_MANIFEST)), '#1108 每页标的布局与路由清单选出的一致（layoutOfPath；服务端路径页除外）', PAGES.map((p) => p.id + ':' + p.layout + '/' + layoutOfPath(p.url.replace('{card}', '42'), BUILT_IN_ROUTE_MANIFEST)).join(' '));
  ok(LAYOUTS.every((l) => PAGES.some((p) => p.layout === l.id)), '#1108 矩阵两种布局都覆盖（至少一页挂在每种布局下）');
  ok(pagesById.get('apps-direct')?.layout === SERVER_PATH && PAGES.filter((p) => p.layout === SERVER_PATH).every((p) => p.url.startsWith('/apps/')) && !LAYOUTS.some((l) => l.id === SERVER_PATH)
    && !BUILT_IN_ROUTE_MANIFEST.some((r) => !r.fallback && String(r.path).startsWith('/apps')),
    '#1108 F-APPS：/apps/ 是服务端路径，只有它标 server，不是布局插件，客户端路由清单里也没有 /apps');
  {
    const direct = PAGES.find((p) => p.id === 'apps-direct'), embed = PAGES.find((p) => p.id === 'use-app');
    ok(direct?.expect === APP_READY && embed?.admin === false && embed?.layout === 'frameless-use' && embed?.frame_expect?.[1] === APP_READY
      && PAGES.find((p) => p.id === 'dataset-describe')?.admin === false
      && PAGES.find((p) => p.id === 'dataset-restore-snapshot')?.admin === false
      && PAGES.find((p) => p.id === 'dataset-lifecycle')?.admin === false
      && PAGES.find((p) => p.id === 'dataset-undo-write')?.person === true && PAGES.find((p) => p.id === 'dataset-undo-write')?.admin === false
      && PAGES.find((p) => p.id === 'dataset-undo-write')?.click === '[data-testid=datasets-writes] [data-testid=write-undo]' && PAGES.find((p) => p.id === 'dataset-undo-write')?.expect === '[data-testid=undo-dialog] [data-testid=undo-reason]',
      '#1456 第三片：撤销本批是独立场景、带业务会话不带管理口令开，截前要求弹窗里的理由框出现',
      '#1108 F-APPS：直开页截前要台自己的标记（SPA 回退画成市场就没有）；嵌入页不带管理口令开（带口令不内嵌），框里也要有同一标记');
    const src = readFileSync(new URL('./screenshot-gate-browser.mjs', import.meta.url), 'utf8');
    ok(src.includes('ghPublish(base, gh, { slug: APP_SLUG') && src.includes('WM_GITHUB_API: gh.api') && /setAttribute\('data-ready','yes'\)/.test(src) && src.includes('href="style.css"') && src.includes('src="app.js"'),
      '#1108 F-APPS：种子经替身 GitHub 同步合成自产台，资源用相对路径，脚本核过样式才写就绪标记');
    const py = readFileSync(new URL('./screenshot-gate-browser.py', import.meta.url), 'utf8');
    ok(/if page\.get\('frame_expect'\):[\s\S]{0,200}frame_locator\(fr_sel\)\.locator\(inner\)[\s\S]{0,120}unsettled\.append/.test(py) && /no_admin if page\.get\('admin'\) is False else with_admin/.test(py),
      '#1108 F-APPS：截图脚本核框里的台页、缺了记失败；admin: false 的页用不带口令的上下文');
  }
  ok(imageName(PAGES.find((p) => p.id === 'home'), VIEWPORTS[0]) === 'home@1440.png' && imageName(PAGES.find((p) => p.id === 'use-entry'), VIEWPORTS[1]) === 'use-entry@frameless-use@390.png'
    && VIEWPORTS.every((v) => imageName(pagesById.get('apps-direct'), v) === 'apps-direct@server@' + v.id + '.png'),
    '#1108 图名：shell 页保持片 D 原名，frameless-use 和 server 页带布局后缀');
  {
    const src = readFileSync(new URL('./screenshot-gate-browser.mjs', import.meta.url), 'utf8');
    const viewKey = PAGES.find((p) => p.id === 'use-view')?.url.split('/').pop();
    ok(viewKey === 'detail' && /\/view', \{\s*method: 'PUT'/.test(src) && src.includes("key: '" + viewKey + "'") && src.indexOf("key: 'board'") < src.indexOf("key: '" + viewKey + "'"),
      '#1108 F-JSON：种子经 PUT /view 存了数据视图，use-view 的 viewKey 在种子里有对应视图且不是第一张（与 /use/{card} 截到的画面不同）', viewKey);
    const dataPages = ['dataset-describe', 'dataset-restore-snapshot', 'dataset-lifecycle', 'dataset-drop', 'dataset-undo-write', 'bench-mcp-approve', 'bench-mcp-reject', 'use-entry', 'use-view', 'use-entry-rename', 'use-entry-link'];
    ok(dataPages.every((id) => pagesById.get(id)?.person === true)
      && ['use-entry', 'use-view'].every((id) => pagesById.get(id)?.expect === '[data-testid=bench-page]')
      && pagesById.get('use-entry-rename')?.expect === '[data-testid=bench-rename-input]'
      && PAGES.find((p) => p.id === 'use-entry-link')?.expect === '[data-testid=bench-link-current]'
      && src.includes('person_cookie: PERSON_COOKIE'), '#1108 F-JSON：两张数据视图页带业务会话打开、截前要求出现 bench-page（只带管理口令会被退回嵌页面）');
    // #1391 评审：Python 侧不执行 expect 时 selfcheck 照样 22 同（静默截到「暂不内嵌」），所以钉住截图脚本里的两道画面检查
    const py = readFileSync(new URL('./screenshot-gate-browser.py', import.meta.url), 'utf8');
    ok(py.includes('for pages in (ordinary, seeded_pages) if pages for vp')
      && py.includes('session_name not in seeded_names') && py.includes('seeded_names.add(session_name)'),
      '#1520：先拍完两个视口的既有场景，再为新场景创建一次会话');
    const grantsScenario = readFileSync(new URL('./screenshot-scenarios/mcp-grants-editor.py', import.meta.url), 'utf8');
    ok(grantsScenario.includes("check_mcp_grants_editor(pg, vp['id'], session_name")
      && grantsScenario.includes("dialog = pg.locator('[role=dialog]').filter") && grantsScenario.includes("dialog.wait_for(state='hidden'"),
      '#1520：同页撤权断言定位真正的对话框面板（已迁入独立场景模块）');
    ok(!/page\['id'\]\s*(?:==|!=|in\b)/.test(py) && !py.includes('mcp_decision_fixture') && py.includes('load_scenarios(SCENARIOS_DIR'),
      '#1108：主截图脚本不再包含逐场景分支，改为从 scripts/screenshot-scenarios 自动发现');
    ok(/if page\.get\('expect'\) and pg\.locator\(page\['expect'\]\)\.count\(\) == 0:\n\s+unsettled\.append/.test(py),
      '#1391 评审：截图脚本截前执行 expect，缺了就记为失败（不只是 mjs 里写了 expect）');
    ok(/page_w = pg\.evaluate\('\(\) => document\.documentElement\.scrollWidth'\)\n\s+if page_w > vp\['width'\]:[^\n]*\n\s+unsettled\.append/.test(py),
      '#1391 评审：截图脚本核整页不比视口宽，溢出记为失败（390 下 /use 顶栏撑宽不进基线）');
  }
  ok(Object.isFrozen(PAGES) && Object.isFrozen(VIEWPORTS) && Object.isFrozen(MASKS), '清单是冻结的');
  ok(MASKS.length === 0 && validateMasks().length === 0, '遮罩清单：现在为空，且合格');
  ok(validateMasks([{ page: 'home', selector: '.x', reason: '相对时间随运行时刻变化' }]).length === 0, '写明原因的遮罩合格');
  ok(validateMasks([{ page: 'home', selector: '.x', reason: '' }]).length === 1, '没写原因的遮罩不收');
  ok(validateMasks([{ page: 'nope', selector: '.x', reason: '这个页面不在清单里的遮罩' }]).length === 1, '遮罩指向清单外的页：不收');
  ok(validateMasks([{ page: 'home', selector: '  ', reason: '选择器是空的所以不收这一条' }]).length === 1, '选择器为空：不收');
  for (const f of ['web/src/App.tsx', 'web/src/main.tsx', 'web/index.html', 'web/src/cordis-shell/ShellContext.tsx', 'web/src/cordis-shell/sub/x.ts', './web/src/App.tsx', 'web\\src\\App.tsx']) ok(isShellFile(f), '算换外壳：' + f);
  for (const f of ['web/src/pages/Home.tsx', 'web/src/App.css', 'web/src/cordis-shell-notes.md', 'server/src/index.ts', 'docs/cordis-client-shell-step1.md', 'scripts/screenshot-gate-browser.mjs', 'web/src/AppShell.tsx']) ok(!isShellFile(f), '不算换外壳：' + f);
  ok(shellChanged(['docs/a.md', 'web/src/App.tsx', 'web/src/pages/Home.tsx']).join() === 'web/src/App.tsx', '一批文件里挑出换外壳的那几个');
  ok(shellChanged([]).length === 0, '空清单：没有');
  ok(SHELL_PATHS.length === 4, '换外壳的路径清单是 4 项');
  // 统筹裁定 7481029086：只对标明换外壳的 PR 比；写明临时与撤除时点
  ok(SHELL_SWAP_MARKERS.join() === '[换外壳],[shell-swap]', '换外壳的标记是 [换外壳] 与 [shell-swap] 两个');
  ok(isShellSwapPr('[换外壳] 根改 Cordis') && isShellSwapPr('feat(web): [shell-swap] layout') && isShellSwapPr('x [换外壳]'), '标题里任意位置带标记都算标明');
  ok(!isShellSwapPr('feat(web): #1108 换外壳 准备') && !isShellSwapPr('[换 外壳]') && !isShellSwapPr('shell-swap') && !isShellSwapPr('') && !isShellSwapPr(undefined) && !isShellSwapPr(42), '没带方括号的字样、空标题、不是字符串都不算标明');
  {
    const a = decideGate({ title: 'fix: 下线页', files: ['web/src/App.tsx', 'web/src/nav.tsx'] });
    ok(a.run === false && a.why.includes('web/src/App.tsx') && a.why.includes('[换外壳]'), '没标明但改了外壳文件：不比，提示点名文件并告诉怎么标明');
    const b = decideGate({ title: 'fix: 页面文案', files: ['web/src/pages/Home.tsx'] });
    ok(b.run === false && !b.why.includes('web/src/'), '没标明也没改外壳文件：不比，提示不点名文件');
    ok(decideGate({ title: '[换外壳] x', files: [] }).run === true && decideGate({ title: '', files: ['web/src/App.tsx'], force: true }).run === true, '标明或 --force：比');
  }
  ok(/E4/.test(GATE_SUNSET) && /撤/.test(GATE_SUNSET), '门写明了临时性质与撤除时点（E4 那一片撤）');
  {
    const { readFileSync: rf } = await import('node:fs');
    const ci = rf(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    const steps = ci.split('\n      - name: ').filter((s) => s.startsWith('截图零差异门'));
    const titleLines = steps.flatMap((s) => s.split('\n').filter((l) => l.includes('github.event.pull_request.title')));
    ok(steps.length === 4 && steps.every((s) => s.startsWith('截图零差异门（临时）') || s.startsWith('截图零差异门（临时·') || s.startsWith('截图零差异门·差异图')), 'CI 里门的各步都写明临时');
    ok(steps.filter((s) => s.includes('PR_TITLE: ${{ github.event.pull_request.title }}')).length === 2, '判要不要比、门本身两步都经 env 拿 PR 标题');
    ok(titleLines.length === 2 && titleLines.every((l) => /^\s+PR_TITLE: \$\{\{ github\.event\.pull_request\.title \}\}$/.test(l)), 'PR 标题只出现在 env 的 PR_TITLE 里，不在 run 里内联展开（免得标题里的字符被当成命令）');
    const doc = rf(new URL('../docs/cordis-client-shell-step1.md', import.meta.url), 'utf8');
    ok(doc.includes('截图零差异门（#1108 片 D，临时）') && doc.includes('临时性质与撤除时点') && doc.includes('只对标明换外壳的 PR 比'), '设计 §5 写明临时、撤除时点与只比标明的 PR');
  }
}

console.log('按文件注册截图场景');
{
  const dir = mkdtempSync(join(tmpdir(), 'shot-scenes-'));
  const directory = pathToFileURL(dir + sep);
  const save = (name, scene) => writeFileSync(join(dir, name), JSON.stringify(scene));
  const base = { id: 'example', url: '/team', layout: 'shell' };
  try {
    throws(() => loadScenes(directory), /清单为空/, '空注册目录报错');
    save('z-example.scene.json', base);
    save('README.json', { ignored: true });
    ok(loadScenes(directory).map((p) => p.id).join() === 'example', '只发现 .scene.json');
    const extraName = 'a-extra.scene.json';
    const extra = { ...base, id: 'extra', click: 'button', expect: '[role=dialog]' };
    save(extraName, extra);
    const scenes = loadScenes(directory);
    ok(scenes.map((p) => p.id).join() === 'extra,example' && Object.isFrozen(scenes[0]), '单独加文件即注册，允许同一路径多个场景，按文件名稳定排序');
    save(extraName, base);
    throws(() => loadScenes(directory), /重复场景 id example/, '拒绝重复 ID，避免覆盖截图');
    for (const field of ['id', 'url', 'layout', 'expect']) {
      const { [field]: omitted, ...invalid } = extra;
      save(extraName, invalid);
      throws(() => loadScenes(directory), new RegExp('a-extra.*缺少 ' + field), '缺少 ' + field + ' 的场景点名文件并拒绝');
    }
    save(extraName, { ...extra, frame_expect: ['iframe'] });
    throws(() => loadScenes(directory), /缺少 frame_expect/, '框内就绪检查需要两个选择器');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log('按文件自动发现截图场景脚本（scripts/screenshot-scenarios/<id>.py）');
{
  const scenariosDir = fileURLToPath(new URL('./screenshot-scenarios', import.meta.url));
  const loaderPath = join(scenariosDir, '_loader.py');
  const pageIds = PAGES.map((p) => p.id);
  const runPy = (code, args = []) => spawnSync(pythonBin(), ['-c', code, ...args], { encoding: 'utf8' });
  const realLoad = runPy(
    `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('_loader', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
scenarios = mod.load_scenarios(sys.argv[2], valid_ids=json.loads(sys.argv[3]))
print(json.dumps({k: sorted(v.keys()) for k, v in scenarios.items()}))`,
    [loaderPath, scenariosDir, JSON.stringify(pageIds)],
  );
  ok(realLoad.status === 0, '真实目录 scripts/screenshot-scenarios/*.py 全部通过自动发现与场景 ID 校验' + (realLoad.status ? '（' + realLoad.stderr.trim() + '）' : ''));
  const loaded = realLoad.status === 0 ? JSON.parse(realLoad.stdout) : {};
  const expectedFiles = readdirSync(scenariosDir).filter((f) => f.endsWith('.py') && !f.startsWith('_')).map((f) => f.slice(0, -3)).sort();
  ok(expectedFiles.length >= 19 && JSON.stringify(Object.keys(loaded).sort()) === JSON.stringify(expectedFiles),
    '现有场景脚本已按 id 拆分为独立模块并被自动发现');
  ok(Object.keys(loaded).every((id) => pageIds.includes(id)), '每个场景脚本都对应一个已注册场景 ID');

  const tmpScenarios = mkdtempSync(join(tmpdir(), 'shot-scenarios-py-'));
  try {
    writeFileSync(join(tmpScenarios, '_helper.py'), 'IGNORED = True\n');
    writeFileSync(join(tmpScenarios, 'demo-dialog.py'),
      'def setup(env): env["log"].append("setup")\n'
      + 'def before_click(env): env["log"].append("before_click")\n'
      + 'def before_screenshot(env): env["log"].append("before_screenshot")\n'
      + 'def capture(env, opts): env["log"].append("capture:" + str(opts["k"]))\n'
      + 'def after_screenshot(env): env["log"].append("after_screenshot")\n');
    const synth = runPy(
      `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('_loader', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
scenarios = mod.load_scenarios(sys.argv[2], valid_ids=['demo-dialog'])
env = {'log': []}
s = scenarios['demo-dialog']
s['setup'](env); s['before_click'](env); s['before_screenshot'](env); s['capture'](env, {'k': 1}); s['after_screenshot'](env)
print(json.dumps({'keys': sorted(scenarios.keys()), 'log': env['log']}))`,
      [loaderPath, tmpScenarios],
    );
    const synthOut = synth.status === 0 ? JSON.parse(synth.stdout) : null;
    ok(synth.status === 0 && JSON.stringify(synthOut) === JSON.stringify({
      keys: ['demo-dialog'],
      log: ['setup', 'before_click', 'before_screenshot', 'capture:1', 'after_screenshot'],
    }), '新增独立场景模块免改主脚本即可自动发现，忽略 _*.py 辅助文件并按序调用钩子');

    const orphan = runPy(
      `import importlib.util, sys
spec = importlib.util.spec_from_file_location('_loader', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.load_scenarios(sys.argv[2], valid_ids=['other-scene'])`,
      [loaderPath, tmpScenarios],
    );
    ok(orphan.status !== 0 && /未对应任何已注册场景/.test(orphan.stderr), '孤儿场景脚本（未在 scene 清单中）被拒绝');

    writeFileSync(join(tmpScenarios, 'empty-scene.py'), 'X = 1\n');
    const noHooks = runPy(
      `import importlib.util, sys
spec = importlib.util.spec_from_file_location('_loader', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.load_scenarios(sys.argv[2], valid_ids=['demo-dialog', 'empty-scene'])`,
      [loaderPath, tmpScenarios],
    );
    ok(noHooks.status !== 0 && /未导出任何已知钩子/.test(noHooks.stderr), '未导出任何钩子的场景脚本被拒绝');

    writeFileSync(join(tmpScenarios, 'empty-scene.py'), 'setup = 123\n');
    const badHook = runPy(
      `import importlib.util, sys
spec = importlib.util.spec_from_file_location('_loader', sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.load_scenarios(sys.argv[2], valid_ids=['demo-dialog', 'empty-scene'])`,
      [loaderPath, tmpScenarios],
    );
    ok(badHook.status !== 0 && /必须是可调用函数/.test(badHook.stderr), '非可调用钩子被拒绝');
  } finally { rmSync(tmpScenarios, { recursive: true, force: true }); }
}

console.log('门的编排（截图一步换成合成的，不起浏览器）');
{
  const dir = mkdtempSync(join(tmpdir(), 'shot-gate-flow-'));
  const log = console.log; const quiet = async (fn) => { console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
  /** 每个「树」对应一套图：tweak(树名, 第几次, 图名, 图) 可以让某一次截出的图不同。 */
  const maker = (tweak) => { const calls = []; const counts = new Map();
    return { calls, shoot: async (root, out) => { const n = (counts.get(root) ?? 0) + 1; counts.set(root, n); calls.push(root); mkdirSync(out, { recursive: true });
      for (const f of imageNames()) { const im = gradient(20, 12); if (tweak) tweak(root, n, f, im); writeFileSync(join(out, f), encodePng(im)); } } }; };
  const shell = ['web/src/App.tsx'], other = ['docs/a.md', 'web/src/pages/Home.tsx'];
  const SWAP = '[换外壳] 根改为 Cordis 客户端上下文';
  try {
    let t = maker();
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'skip'), files: other, shoot: t.shoot })) === 0 && t.calls.length === 0, '没标明换外壳、也没动外壳文件：通过，而且一次图都没截（也不要求有基线树）');
    // #1347 评审 7480945989 的场景：下线页同时改 App.tsx 与 nav.tsx，侧栏变了；没标明换外壳就不比、不挡
    t = maker((root, n, f, im) => { if (root === 'cand') im.rgba[0] ^= 1; });
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'route-change'), files: ['web/src/App.tsx', 'web/src/nav.tsx', 'web/src/pages/OwnerPending.tsx'], title: 'fix(web): 下线 /owner-pending', shoot: t.shoot })) === 0 && t.calls.length === 0,
      '改了 App.tsx 的普通界面改动（加页、下线页）、标题没标明：不比、通过，一次图都没截');
    t = maker();
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'marked-other'), files: other, title: '[shell-swap] layout plugins', shoot: t.shoot })) === 0 && t.calls.join() === 'base,base,cand',
      '标题标明换外壳（英文标记）：即使没动外壳文件也照样比');
    t = maker();
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'same'), files: shell, title: SWAP, shoot: t.shoot })) === 0, '换外壳、前后一样：通过');
    ok(t.calls.join() === 'base,base,cand', '先在基线树截两遍，再在候选树截一遍');
    const namesFor = (root) => root === 'base' ? ['shared.png'] : ['shared.png', 'added.png'];
    const additions = async (missing, removed = false) => {
      const messages = [];
      const shoot = async (root, out) => {
        mkdirSync(out, { recursive: true });
        for (const name of namesFor(root)) {
          if (root === 'cand' && (missing && name === 'added.png' || removed && name === 'shared.png')) continue;
          writeFileSync(join(out, name), encodePng(gradient(20, 12)));
        }
      };
      console.log = (s) => messages.push(s);
      try {
        const code = await gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'add-' + missing + removed), force: true, shoot, namesFor });
        return { code, messages };
      } finally { console.log = log; }
    };
    const added = await additions(false);
    ok(added.code === 0 && added.messages.includes('  ✓ 新增：added.png'), '候选新增图通过并单独标为新增，基线只截自己的图');
    ok((await additions(true)).code === 1, '候选新增图缺失判败');
    ok((await additions(false, true)).code === 1, '候选缺少既有图仍判败');
    t = maker((root, n, f, im) => { if (root === 'cand' && f === 'settings@390.png') im.rgba[7 * 4 + 2] ^= 1; });
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'diff'), files: shell, title: SWAP, shoot: t.shoot })) === 1, '换外壳、候选有一个像素差 1：红');
    ok(existsSync(join(dir, 'diff', 'diff', 'diff-settings@390.png')), '红的时候差异图落在 <out>/diff/（CI 作附件上传的就是这里）');
    t = maker((root, n, f, im) => { if (root === 'base' && n === 2 && f === 'home@1440.png') im.rgba[0] ^= 255; });
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'unstable'), files: shell, title: SWAP, shoot: t.shoot })) === 3, '基线自己两遍就不同：拒绝裁决（退出码 3），不当成通过也不当成差异');
    ok(t.calls.join() === 'base,base', '拒绝裁决时没去截候选');
    t = maker((root, n, f, im) => { if (root === 'cand') for (let i = 0; i < im.rgba.length; i += 4) im.rgba[i] ^= 1; });
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'all'), files: shell, title: SWAP, shoot: t.shoot })) === 1, '候选每个像素都差一点：红（没有「差得少就算过」）');
    ok(await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'force'), files: other, force: true, shoot: maker().shoot })) === 0, '--force：不是换外壳的清单也照样比');
    let threw = false; try { await quiet(() => gate({ root: 'cand', baseRoot: 'base', out: join(dir, 'boom'), files: shell, title: SWAP, shoot: async () => { throw new Error('浏览器起不来'); } })); } catch { threw = true; }
    ok(threw, '截图这一步失败：向上抛，不当成通过');
    t = maker((root, n, f, im) => { if (n === 2) im.rgba[0] ^= 1; });
    ok(await quiet(() => selfcheck('base', join(dir, 'sc'), t.shoot)) === 3, '确定性自检：两遍不同返回 3');
    ok(await quiet(() => selfcheck('base', join(dir, 'sc2'), maker().shoot)) === 0, '确定性自检：两遍相同返回 0');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log(`\nscreenshot-gate-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
