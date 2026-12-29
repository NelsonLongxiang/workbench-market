#!/usr/bin/env node
/** #1108 S1 全路由「结构基线」：起一个全新的合成实例，管理员身份逐条打开网页的全部路由，记下每条路由的结构指纹，和录下的基线逐条比。
 *  口径（只比结构）：最终路径、页面标题、主标题、页面上 data-testid 的集合、未捕获的脚本错误数。另外每页量一遍字和图标看不看得清（scripts/lib/text-contrast.js），看不清就失败，不进基线。
 *  不在其内：页面正文文字、样式、像素；带参数的路由用的是不存在的对象或一张合成卡片，记的是空态／错误态，不是带数据的真页面；
 *  /use/{card} 只开默认视图；退役路径的跳转只测了一条未知路径。所以它能证明「路由、标题、结构骨架没变」，不能证明「页面零差异」。
 *  截图只作附件（ROUTE_BASELINE_SHOTS=<目录>），不比像素。
 *  路由守卫（起实例前）：逐个找 web/src/App.tsx 里的 <Route，字面量 path（双引号、单引号、{"…"}、不带插值的模板字符串）要和基线清单一致；
 *  path 是表达式的，必须在基线的 dynamic 里显式登记（如扩展注入的 route.path）；认不出 path 的写法（index 路由等）、对象路由（useRoutes、createBrowserRouter）一律失败。
 *  只读每个 <Route 开始标签里自己的 path 属性（按 JSX 属性边界，跳过 {…} 子树、data-* 等别的属性）；同一 path 出现两次失败；
 *  每次运行先跑守卫自检（评审反例：data-path、element 子树、index、展开属性、重复路由等），自检不过就失败；
 *  自检用脚本里固定的样本和基线，不依赖真实 App.tsx 的写法。
 *  页面在限定时间内没画完（转圈、骨架屏还在）的路由会点名并判失败；--record 遇到这种情况不写基线。
 *  例外只认基线里逐条写了原因的 known_unsettled（页面本身的已知问题），指纹照比。
 *  --ui（pnpm run test:ui）：不比指纹，改按桌面两档视口（desktop 1366×768、compact 1093×614 即 1366×768 下 125% 缩放；属主 2026-12-24 定只做桌面端）
 *  逐页量横向溢出（整页能横向滚动、内容超出右边又不在横向滚动容器里）、鼠标点得中的范围（不小于 32×32、行内操作不横着滚就看得见）和字看不看得清，记脚本错误和画没画完，每页每档截图到 tmp/test-ui/<时刻>/<档名>/
 *  （ROUTE_BASELINE_SHOTS 可改目录）；--route <地址> 可重复，只看这几页（不在基线里的地址照开，比如 /attention?view=one）。
 *  用法：node scripts/route-baseline-browser.mjs [--record | --check-routes | --ui [--route <地址>]…]；除 --check-routes 外需先 pnpm --filter web build。 */
import { freePort } from './lib/free-port.mjs';
import { pythonBin } from './python-bin.mjs';
import { BUILT_IN_ROUTE_MANIFEST, DYNAMIC_ROUTE_SOURCES, validateRouteManifest } from '../web/src/cordis-shell/route-manifest.ts';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve('.');
const BASELINE = join(ROOT, 'scripts/route-baseline.json');
const RECORD = process.argv.includes('--record');
const UI = process.argv.includes('--ui');
/** --ui 的两档视口（docs/09-测试与验证.md 9.2）；compact 用 1.25 倍像素比模拟 1366×768 下的 125% 缩放 */
const VIEWPORTS = Object.freeze([
  { name: 'desktop', width: 1366, height: 768, scale: 1 },
  { name: 'compact', width: 1093, height: 614, scale: 1.25 },
]);

/** 看不清的字怎么写出来 */
const paleText = (pale) => `看不清的字 ${pale.length} 处：${pale.slice(0, 3).map(([text, k, ink, paper]) => `「${text}」${k}:1（${ink} 在 ${paper} 上）`).join('、')}`;
/** --ui 的结果：每页每档一行。脚本错误、没画完（基线里写了原因的 known_unsettled 照旧放行）、整页能横向滚动、内容超出右边、页面标题折成多行、点得到的范围太小、字看不清，任一项就算没过 */
function uiReport(rows, knownSlow = new Map()) {
  const lines = [];
  let bad = 0;
  for (const r of rows) {
    const why = [];
    if (r.errors) why.push(`未捕获的脚本错误 ${r.errors} 个`);
    if (!r.settled && !knownSlow.has(r.url)) why.push('没画完（转圈或骨架屏还在）');
    if (r.overflow > 1) why.push(`整页能横向滚动 ${r.overflow}px`);
    if (r.clipped) why.push(`内容超出右边 ${r.clipped} 处：${(r.worst ?? []).join('、')}`);
    if (r.top_wrapped?.length) why.push(`页面标题折成多行：${r.top_wrapped.join('、')}`);
    if (r.small?.length) why.push(`鼠标点得到的范围不到 32×32 的 ${r.small.length} 处：${r.small.slice(0, 3).map(([name, w, h]) => `${name}（${w}×${h}）`).join('、')}`);
    if (r.pale?.length) why.push(paleText(r.pale));
    if (why.length) bad++;
    lines.push(`  ${why.length ? '✗' : '✓'} ${String(r.viewport).padEnd(7)} ${r.url}${why.length ? '：' + why.join('；') : ''}`);
  }
  return { bad, lines };
}

/** 从 <Route 开始，按 JSX 开始标签的边界读出它自己的属性。{…} 里的表达式（含 element 子树）、字符串、注释整段跳过，
 *  data-path 之类别的属性名不会当成 path。读不出（括号或引号不配、{...展开}、重复属性）返回 null，调用方失败关闭。 */
export function routeTagAttrs(src, at) {
  const n = src.length;
  let i = at + '<Route'.length;
  const attrs = new Map();
  const skipWs = () => { while (i < n && /\s/.test(src[i])) i++; };
  const skipQuoted = (q) => { i++; while (i < n && src[i] !== q) { if (src[i] === '\\') i++; i++; } if (i >= n) return false; i++; return true; };
  const readBraced = () => {
    const start = i;
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (c === '"' || c === "'" || c === '\x60') { if (!skipQuoted(c)) return null; continue; }
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) return null; i = e + 2; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { i++; return src.slice(start + 1, i - 1); } }
      i++;
    }
    return null;
  };
  for (;;) {
    skipWs();
    if (i >= n) return null;
    if (src[i] === '>' || (src[i] === '/' && src[i + 1] === '>')) return attrs;
    const m = /^[A-Za-z_$][\w$:.-]*/.exec(src.slice(i, i + 200));
    if (!m) return null;
    const name = m[0];
    i += name.length;
    skipWs();
    let val = { kind: 'bool' };
    if (src[i] === '=') {
      i++;
      skipWs();
      if (src[i] === '"' || src[i] === "'") {
        const q = src[i], e = src.indexOf(q, i + 1);
        if (e < 0) return null;
        val = { kind: 'string', text: src.slice(i + 1, e) };
        i = e + 1;
      } else if (src[i] === '{') {
        const inner = readBraced();
        if (inner === null) return null;
        val = { kind: 'expr', text: inner.trim() };
      } else return null;
    }
    if (attrs.has(name)) return null;
    attrs.set(name, val);
  }
}

/** 检测注释与字符串字面量之外是否出现 `\u` Unicode 转义标识符（如 `const Rx = \u0052oute;`，B18）。 */
function hasCodeUnicodeEscape(masked) {
  const n = masked.length;
  let i = 0;
  while (i < n) {
    const c = masked[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && masked[i] !== q) { if (masked[i] === '\\') i++; i++; }
      if (i < n) i++;
      continue;
    }
    if (c === '\\' && masked[i + 1] === 'u') return true;
    i++;
  }
  return false;
}

/** 从 start（指向 '{'）读取配平花括号（跳过字符串字面量），返回右花括号后一个下标；不配平返回 -1。 */
function readBalancedBraces(masked, start) {
  if (masked[start] !== '{') return -1;
  const n = masked.length;
  let i = start;
  let depth = 0;
  while (i < n) {
    const c = masked[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && masked[i] !== q) { if (masked[i] === '\\') i++; i++; }
      if (i >= n) return -1;
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

/** 从 start（指向 '<'）读取 JSX 开始标签直到匹配的 '>' 或 '/>'（跳过引号与 '{...}'），返回标签结束后下标与是否自闭合；失败返回 null。 */
function readJsxOpeningTagEnd(masked, start) {
  if (masked[start] !== '<') return null;
  const n = masked.length;
  let i = start + 1;
  while (i < n) {
    const c = masked[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && masked[i] !== q) { if (masked[i] === '\\') i++; i++; }
      if (i >= n) return null;
      i++;
      continue;
    }
    if (c === '{') {
      const next = readBalancedBraces(masked, i);
      if (next < 0) return null;
      i = next;
      continue;
    }
    if (c === '/' && masked[i + 1] === '>') return { end: i + 2, selfClosing: true };
    if (c === '>') return { end: i + 1, selfClosing: false };
    i++;
  }
  return null;
}

/** 校验 `<Routes>` 内单个 `{ ... }` 表达式子节点必须是纯 `<ident>[.filter(...)|.slice(...)]*.map((...) => (<Route .../>))` 形态，
 *  拒绝 `{sneaky}`（B19）、`{React.createElement(Route, ...)}`（B9）、数组拼接或夹带表达式。 */
function isCleanMappedRouteExpr(masked, openBrace, closeBrace, verifiedRouteOpenStarts) {
  const insideRoutes = [];
  for (const rStart of verifiedRouteOpenStarts) {
    const ltAt = rStart - 1;
    if (ltAt > openBrace && ltAt < closeBrace) insideRoutes.push(ltAt);
  }
  if (insideRoutes.length !== 1) return false;
  const routeAt = insideRoutes[0];
  const tagEnd = readJsxOpeningTagEnd(masked, routeAt);
  if (!tagEnd || !tagEnd.selfClosing || tagEnd.end >= closeBrace) return false;

  const prefix = masked.slice(openBrace + 1, routeAt).trim();
  const suffix = masked.slice(tagEnd.end, closeBrace - 1).trim();
  if (!/^\)*$/.test(suffix)) return false;

  const n = prefix.length;
  let pos = 0;
  const skipWs = () => { while (pos < n && /\s/.test(prefix[pos])) pos++; };
  const idMatch = /^([A-Za-z_$][\w$]*)/.exec(prefix);
  if (!idMatch) return false;
  pos += idMatch[0].length;
  while (true) {
    skipWs();
    const chainMatch = /^\.\s*(filter|slice)\s*(?=\()/.exec(prefix.slice(pos));
    if (!chainMatch) break;
    pos += chainMatch[0].length;
    const afterArgs = readBalancedParens(prefix, pos);
    if (afterArgs < 0) return false;
    pos = afterArgs;
  }
  skipWs();
  return /^\.\s*map\s*\(\s*(?:\(\s*[A-Za-z_$][\w$]*(?:\s*:[^)]+)?\s*\)|[A-Za-z_$][\w$]*)\s*=>\s*\(?\s*$/.test(prefix.slice(pos));
}

/** 严格扫描每个 `<Routes>...</Routes>` 块的直接子节点：只允许已核验的 `<Route .../>` 或纯 `.map(...) => <Route .../>` 表达式，
 *  彻底封死 `<Rt .../>`（B17 旁路模块重导出）与 `{sneaky}`（B19 外部模块预建元素）。 */
function auditRoutesBlocks(src, masked, verifiedRouteOpenStarts, outUnknown) {
  const openRe = /<Routes(?=[\s/>])/g;
  const openMatches = [...masked.matchAll(openRe)];
  for (const m of openMatches) {
    const tag = readJsxOpeningTagEnd(masked, m.index);
    if (!tag) {
      outUnknown.push('Routes 开始标签读不出：' + src.slice(m.index, m.index + 40).replace(/\s+/g, ' '));
      continue;
    }
    if (tag.selfClosing) continue;
    const closeIdx = masked.indexOf('</Routes>', tag.end);
    if (closeIdx < 0) {
      outUnknown.push('Routes 缺少闭合标签 </Routes>');
      continue;
    }
    let i = tag.end;
    while (i < closeIdx) {
      while (i < closeIdx && /\s/.test(masked[i])) i++;
      if (i >= closeIdx) break;
      if (masked[i] === '<') {
        const childTag = readJsxOpeningTagEnd(masked, i);
        if (!childTag || childTag.end > closeIdx) {
          outUnknown.push('Routes 内子标签读不出：' + src.slice(i, Math.min(closeIdx, i + 60)).replace(/\s+/g, ' '));
          break;
        }
        if (!verifiedRouteOpenStarts.has(i + 1)) {
          outUnknown.push('Routes 内出现非 <Route> 子节点（禁止旁路重导出/组件别名绕过）：' + src.slice(i, Math.min(childTag.end, i + 80)).replace(/\s+/g, ' '));
          i = childTag.end;
          continue;
        }
        i = childTag.end;
        if (!childTag.selfClosing) {
          const endRoute = masked.indexOf('</Route>', i);
          if (endRoute < 0 || endRoute > closeIdx) {
            outUnknown.push('Routes 内 <Route> 缺少闭合标签 </Route>');
            break;
          }
          i = endRoute + '</Route>'.length;
        }
        continue;
      }
      if (masked[i] === '{') {
        const afterBrace = readBalancedBraces(masked, i);
        if (afterBrace < 0 || afterBrace > closeIdx) {
          outUnknown.push('Routes 内 JSX 表达式花括号未闭合：' + src.slice(i, Math.min(closeIdx, i + 60)).replace(/\s+/g, ' '));
          break;
        }
        if (!isCleanMappedRouteExpr(masked, i, afterBrace, verifiedRouteOpenStarts)) {
          outUnknown.push('Routes 内出现未核验 JSX 表达式（禁止外部预建 Route / createElement 绕过）：' + src.slice(i, Math.min(afterBrace, i + 90)).replace(/\s+/g, ' '));
        }
        i = afterBrace;
        continue;
      }
      outUnknown.push('Routes 内出现非法子节点文本：' + src.slice(i, Math.min(closeIdx, i + 60)).replace(/\s+/g, ' '));
      break;
    }
  }
}

/** App.tsx 里每个 <Route 自己的 path：literal 字面量、dynamic 表达式、dynamicSites 含源码偏移、unknown 认不出（失败关闭）。
 *  同时把 `Route`/`Routes` 标识纳入全文件出现白名单、禁止代码区 `\u` Unicode 转义（B18）、并按结构严格审核每个 `<Routes>` 块直接子节点，
 *  彻底封死 `React.createElement(Route, ...)`（B9）、`const R2 = Route`（B15）、旁路重导出 `<Rt .../>`（B17）与外部预建元素 `{sneaky}`（B19）。 */
export function scanRoutes(src) {
  const out = { literal: [], dynamic: [], dynamicSites: [], unknown: [] };
  const masked = maskComments(src);
  if (/\buseRoutes\s*\(|\bcreate\w*Router\s*\(/.test(masked)) out.unknown.push('对象路由（useRoutes / createBrowserRouter）');
  if (/\bcloneElement\s*\(/.test(masked)) out.unknown.push('cloneElement 绕过（禁止复制改写 Route 元素）');
  if (hasCodeUnicodeEscape(masked)) out.unknown.push('源码含 Unicode 转义标识符（禁止 \\u 转义绕过路由守卫）');

  // 校验所有 react-router / react-router-dom 导入：禁止命名空间导入、默认导入、动态导入/require，以及 `Route`/`Routes` 别名重命名
  if (/\b(?:import|require)\s*\(\s*['"]react-router(?:-dom)?['"]\s*\)/.test(masked)) {
    out.unknown.push('动态导入 react-router(-dom)（禁止绕过 <Route> 守卫）');
  }
  const allowedRouteSpans = [];
  for (const imp of masked.matchAll(/\bimport\s+([^;\n]+?)\s+from\s+['"]react-router(?:-dom)?['"]\s*;?/g)) {
    const clause = imp[1].trim();
    const isNamedOnly = /^\{[^}]*\}$/.test(clause);
    if (!isNamedOnly || /\b(?:Route|Routes)\s+as\b/.test(clause)) {
      out.unknown.push('非法 react-router 导入（禁止命名空间/默认/Route 别名导入）：' + imp[0].trim());
      continue;
    }
    allowedRouteSpans.push([imp.index, imp.index + imp[0].length]);
  }

  const verifiedRouteOpenStarts = new Set();
  for (const m of masked.matchAll(/<Route(?=[\s/>])/g)) {
    verifiedRouteOpenStarts.add(m.index + 1);
    const where = src.slice(m.index, m.index + 60).replace(/\s+/g, ' ');
    const attrs = routeTagAttrs(src, m.index);
    if (!attrs) { out.unknown.push('开始标签读不出：' + where); continue; }
    const p = attrs.get('path');
    if (!p || p.kind === 'bool') { out.unknown.push((attrs.has('index') ? 'index 路由：' : '没有 path：') + where); continue; }
    if (p.kind === 'string') { out.literal.push(p.text); continue; }
    const lit = /^(?:"([^"\\]*)"|'([^'\\]*)'|\x60([^\x60$\\]*)\x60)$/.exec(p.text);
    if (lit) out.literal.push(lit[1] ?? lit[2] ?? lit[3]);
    else {
      out.dynamic.push(p.text);
      out.dynamicSites.push({ expr: p.text, at: m.index });
    }
  }

  // 全文件 `Route` / `Routes` 标识符白名单：仅允许在合法 react-router 命名导入或 JSX `<Route`/`<Routes` 开关标签出现
  for (const [s, e] of findIdentifierSpans(masked, 'Route')) {
    if (spanInsideAny([s, e], allowedRouteSpans)) continue;
    if (verifiedRouteOpenStarts.has(s)) continue;
    if (s >= 2 && masked[s - 2] === '<' && masked[s - 1] === '/' && /^\s*>/.test(masked.slice(e, e + 16))) continue;
    const snippet = src.slice(Math.max(0, s - 24), Math.min(src.length, e + 36)).replace(/\s+/g, ' ').trim();
    out.unknown.push('非法 Route 引用（禁止 createElement / 别名绕过 <Route> 守卫）：' + snippet);
  }
  for (const [s, e] of findIdentifierSpans(masked, 'Routes')) {
    if (spanInsideAny([s, e], allowedRouteSpans)) continue;
    if (s >= 1 && masked[s - 1] === '<' && /[\s/>]/.test(masked[e] ?? '')) continue;
    if (s >= 2 && masked[s - 2] === '<' && masked[s - 1] === '/' && /^\s*>/.test(masked.slice(e, e + 16))) continue;
    const snippet = src.slice(Math.max(0, s - 24), Math.min(src.length, e + 36)).replace(/\s+/g, ' ').trim();
    out.unknown.push('非法 Routes 引用（禁止别名绕过 <Routes> 守卫）：' + snippet);
  }

  auditRoutesBlocks(src, masked, verifiedRouteOpenStarts, out.unknown);
  return out;
}

/** 用空格遮蔽注释（保留字符串字面量、换行和全部字符下标），让扫描位置与原源码下标严格 1:1 对齐。 */
function maskComments(src) {
  const n = src.length;
  const out = src.split('');
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      if (i < n) i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') { out[i] = ' '; i++; }
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      out[i] = ' '; out[i + 1] = ' '; i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      if (i + 1 < n) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    i++;
  }
  return out.join('');
}

/** 从 start（指向 '('）读取严格括号配平的参数串，跳过字符串字面量，返回右括号后一个下标；不配平返回 -1。 */
function readBalancedParens(src, start) {
  if (src[start] !== '(') return -1;
  const n = src.length;
  let i = start;
  let depth = 0;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      if (i >= n) return -1;
      i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

/** #1108：路由来自外壳宿主。下面这几条声明逐字钉死（归一化空白后比对），配合标识符全文件出现白名单，杜绝原地修改、别名篡改或换来源。
 *  宿主里实际放了什么、整理函数放行什么，静态看不出来，靠运行时路由树核对（auditRuntimeAppRoutes）和 cordis-shell-step1-unit。 */
const PINNED_HOST_BINDINGS = new Map([
  ['HOST_ROUTES', 'useShellRoutes()'],
  ['FRAMELESS_USE_ROUTES', 'framelessUseRoutes(HOST_ROUTES)'],
  ['SHELL_ROUTES_BEFORE_EXT', 'shellRoutesBeforeExtensions(HOST_ROUTES)'],
  ['SHELL_ROUTES_AFTER_EXT', 'shellRoutesAfterExtensions(HOST_ROUTES)'],
]);

/** 上面声明里调用的函数只能从这里原名导入。 */
const PINNED_HOST_IMPORTS = new Map([
  ['./cordis-shell/ShellContext', ['useShellRoutes']],
  ['./cordis-shell/route-plan', ['framelessUseRoutes', 'shellRoutesBeforeExtensions', 'shellRoutesAfterExtensions']],
]);

const PINNED_RENDER_BINDINGS = new Set([
  'FRAMELESS_USE_ROUTES',
  'SHELL_ROUTES_BEFORE_EXT',
  'SHELL_ROUTES_AFTER_EXT',
]);

/** 统计标识名在源码（已遮蔽注释且跳过字符串字面量）中所有词边界出现的起止区间。 */
function findIdentifierSpans(masked, name) {
  const spans = [];
  const n = masked.length;
  const len = name.length;
  const isWord = (ch) => ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
  let i = 0;
  while (i < n) {
    const c = masked[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && masked[i] !== q) { if (masked[i] === '\\') i++; i++; }
      if (i < n) i++;
      continue;
    }
    if (masked.startsWith(name, i) && !isWord(masked[i - 1]) && !isWord(masked[i + len])) {
      spans.push([i, i + len]);
      i += len;
      continue;
    }
    i++;
  }
  return spans;
}

const spanInsideAny = ([s, e], ranges) => ranges.some(([rs, re]) => s >= rs && e <= re);

/** 验证宿主路由的导入与钉死声明逐字一致、无遮蔽、无额外引用；返回可以拿来渲染 entry.path 的常量名。 */
function collectHostDerivedVars(src, entrySiteStarts = []) {
  const masked = maskComments(src);
  const allowedSpans = new Map();
  for (const [from, names] of PINNED_HOST_IMPORTS) {
    const importRe = new RegExp(`\\bimport\\s*\\{([^}]*)\\}\\s*from\\s*['"]${from.replace(/[.\/]/g, '\\$&')}['"]\\s*;`, 'g');
    const matches = [...masked.matchAll(importRe)];
    if (matches.length !== 1) return new Set();
    // 按整个说明符比对：`x as y` 不等于 `y`，别名顶替进不来
    const specifiers = matches[0][1].split(',').map((x) => x.trim());
    for (const name of names) {
      if (!specifiers.includes(name) || isShadowedInParams(masked, name) || isMutatedOrRedeclared(masked, name, false)) return new Set();
      allowedSpans.set(name, [[matches[0].index, matches[0].index + matches[0][0].length]]);
    }
  }

  const declRanges = new Map();
  for (const [name, canonicalRhs] of PINNED_HOST_BINDINGS) {
    if (isShadowedInParams(masked, name) || isMutatedOrRedeclared(masked, name, true)) return new Set();
    const decls = [...masked.matchAll(new RegExp(`\\bconst\\s+${name}\\b(?:\\s*:[^=;\n]+)?\\s*=\\s*([^;\n]+);`, 'g'))];
    if (decls.length !== 1 || decls[0][1].replace(/\s+/g, ' ').trim() !== canonicalRhs) return new Set();
    declRanges.set(name, [decls[0].index, decls[0].index + decls[0][0].length]);
  }

  // 白名单引用区间：函数名只许出现在导入和钉死声明里；HOST_ROUTES 只许出现在各钉死声明里；派生常量只许出现在声明和已验证的渲染点
  for (const [name, range] of declRanges) {
    allowedSpans.set(name, [range]);
    const callee = /^[A-Za-z_$][\w$]*/.exec(PINNED_HOST_BINDINGS.get(name))[0];
    allowedSpans.get(callee)?.push(range);
  }
  for (const [name, range] of declRanges) {
    if (name !== 'HOST_ROUTES') allowedSpans.get('HOST_ROUTES').push(range);
  }
  for (const site of entrySiteStarts) {
    if (declRanges.has(site.ident)) allowedSpans.get(site.ident).push([site.start, site.end]);
  }
  for (const [name, ranges] of allowedSpans) {
    if (findIdentifierSpans(masked, name).some((sp) => !spanInsideAny(sp, ranges))) return new Set();
  }
  return new Set([...declRanges.keys()].filter((name) => PINNED_RENDER_BINDINGS.has(name)));
}

/** 检查标识名是否在源码中被参数遮蔽（箭头函数、普通函数、catch 参数列表）。 */
function isShadowedInParams(masked, name) {
  const identRe = new RegExp(`\\b${name}\\b`);
  if (new RegExp(`\\b${name}\\s*=>`).test(masked)) return true;
  const n = masked.length;
  for (let i = 0; i < n; i++) {
    const c = masked[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i++;
      while (i < n && masked[i] !== q) { if (masked[i] === '\\') i++; i++; }
      continue;
    }
    if (c !== '(') continue;
    const end = readBalancedParens(masked, i);
    if (end < 0) continue;
    const inside = masked.slice(i + 1, end - 1);
    if (!identRe.test(inside)) continue;
    const before = masked.slice(Math.max(0, i - 64), i);
    const after = masked.slice(end, Math.min(n, end + 80));
    const isArrowParams = /^\s*(?::[^=>{;\n]+)?=>/.test(after);
    const isFnOrCatchParams = /\b(?:function(?:\s+[A-Za-z_$][\w$]*)?|catch)\s*$/.test(before);
    if (isArrowParams || isFnOrCatchParams) return true;
  }
  return false;
}

/** 检查标识名是否被非法重声明、解构绑定或原地修改。 */
function isMutatedOrRedeclared(masked, name, allowSingleConst) {
  if (new RegExp(`\\b(?:let|var|function|class)\\s+${name}\\b`).test(masked)) return true;
  if (new RegExp(`\\b(?:const|let|var)\\s*(?:\\{[^}]*\\b${name}\\b[^}]*\\}|\\[[^\\]]*\\b${name}\\b[^\\]]*\\])\\s*=`).test(masked)) return true;
  if (new RegExp(`\\b${name}\\s*(?:\\.\\s*(?:push|unshift|splice|fill|copyWithin)\\s*\\(|\\[[^\\]]*\\]\\s*=)`).test(masked)) return true;
  if (new RegExp(`(?<!const\\s+)(?<!let\\s+)(?<!var\\s+)\\b${name}\\s*=(?!=)`).test(masked)) return true;
  if (!allowSingleConst && new RegExp(`\\bconst\\s+${name}\\b`).test(masked)) return true;
  return false;
}

/** 从 routeAt 向前按引号与花括号配平找到直接包裹该 `<Route .../>` 的 JSX 表达式容器 `{` 下标；找不到返回 -1。 */
function findEnclosingJsxBrace(masked, routeAt) {
  let i = routeAt - 1;
  let braceDepth = 0;
  while (i >= 0) {
    const c = masked[i];
    if (c === '"' || c === "'" || c === '\x60') {
      const q = c;
      i--;
      while (i >= 0) {
        if (masked[i] === q) {
          let slashes = 0;
          let k = i - 1;
          while (k >= 0 && masked[k] === '\\') { slashes++; k--; }
          if (slashes % 2 === 0) break;
        }
        i--;
      }
      i--;
      continue;
    }
    if (c === '}') braceDepth++;
    else if (c === '{') {
      if (braceDepth === 0) return i;
      braceDepth--;
    }
    i--;
  }
  return -1;
}

/** 解析某处 `<Route path={entry.path} .../>` 的直接 `{ <钉死标识>[.filter(...)|.slice(...)]*.map((entry) => (<Route ...)) }` 渲染点，返回根标识及其在源码中的起止下标；不合规范返回 null。 */
function parseManifestEntrySite(masked, routeAt) {
  const openBrace = findEnclosingJsxBrace(masked, routeAt);
  if (openBrace < 0) return null;
  const rawPrefix = masked.slice(openBrace + 1, routeAt);
  const leadingWs = rawPrefix.length - rawPrefix.trimStart().length;
  const prefix = rawPrefix.trim();
  const n = prefix.length;
  let pos = 0;
  const skipWs = () => { while (pos < n && /\s/.test(prefix[pos])) pos++; };

  const idMatch = /^([A-Za-z_$][\w$]*)/.exec(prefix);
  if (!idMatch) return null;
  const rootIdent = idMatch[1];
  if (!PINNED_RENDER_BINDINGS.has(rootIdent)) return null;
  pos += rootIdent.length;

  // 允许 0 个或多个严格配平的 .filter(...) / .slice(...)
  while (true) {
    skipWs();
    const chainMatch = /^\.\s*(filter|slice)\s*(?=\()/.exec(prefix.slice(pos));
    if (!chainMatch) break;
    pos += chainMatch[0].length;
    const afterArgs = readBalancedParens(prefix, pos);
    if (afterArgs < 0) return null;
    pos = afterArgs;
  }

  // 下一步必须紧接 .map((entry) => ( 且直抵 <Route，禁止中间插任何 .map() / 包装函数
  skipWs();
  const mapHead = /^\.\s*map\s*\(\s*(?:\(\s*entry(?:\s*:[^)]+)?\s*\)|entry)\s*=>\s*\(?\s*$/.exec(prefix.slice(pos));
  if (!mapHead) return null;
  const start = openBrace + 1 + leadingWs;
  return { ident: rootIdent, start, end: start + rootIdent.length };
}

function hasProblems(p) { return Object.values(p).some((v) => v.length); }
function onlyProblems(p) { return Object.fromEntries(Object.entries(p).filter(([, v]) => v.length)); }

/** 守卫判定：App.tsx 源码（以及可选的纯数据路由注册清单）对上冻结基线，返回各类问题（都空才通过）。
 *  同一 path 出现两次也算问题，不靠去重掩盖；清单元数据模式同步拒绝 /apps、/api、重复插件 ID、非法布局与绕过清单的硬编码路由。 */
export function routeProblems(src, baseline, manifestEntries = null) {
  const scan = scanRoutes(src);
  const listed = [...new Set(baseline.routes.map((r) => r.route).filter((r) => r !== '*'))].sort();
  const known = (baseline.dynamic ?? []).map((d) => d.expr);

  if (manifestEntries === null) {
    const lits = scan.literal.filter((r) => r !== '*' && !r.startsWith('/dev/'));
    const declared = [...new Set(lits)].sort();
    return {
      基线里缺: declared.filter((r) => !listed.includes(r)),
      基线里多: listed.filter((r) => !declared.includes(r)),
      重复的路由: [...new Set(lits.filter((r, k) => lits.indexOf(r) !== k))],
      认不出的路由写法: scan.unknown,
      没登记的动态路由: scan.dynamic.filter((d) => !known.includes(d)),
      已登记但找不到的动态路由: known.filter((d) => !scan.dynamic.includes(d)),
    };
  }

  const check = validateRouteManifest(manifestEntries);
  const manifestPaths = manifestEntries
    .filter((entry) => typeof entry?.path === 'string' && !entry.devOnly && !entry.fallback && entry.path !== '*' && !entry.path.startsWith('/dev/'))
    .map((entry) => entry.path);
  const declared = [...new Set(manifestPaths)].sort();
  const rogueLiterals = scan.literal.filter((r) => r !== '*');
  const maskedSrc = maskComments(src);
  const entrySites = scan.dynamicSites.filter((s) => s.expr === 'entry.path');
  const parsedSites = entrySites.map((s) => ({ site: s, parsed: parseManifestEntrySite(maskedSrc, s.at) }));
  const hostVars = collectHostDerivedVars(
    src,
    parsedSites.map((p) => p.parsed).filter((p) => p !== null),
  );
  const backedEntrySites = parsedSites.filter((p) => p.parsed !== null && hostVars.has(p.parsed.ident));
  const rogueEntrySites = parsedSites.filter((p) => p.parsed === null || !hostVars.has(p.parsed.ident));
  const unknown = [
    ...scan.unknown,
    ...check.invalidPaths,
    ...(backedEntrySites.length > 0 ? [] : ['App.tsx 未通过宿主路由（useShellRoutes）渲染 entry.path']),
  ];
  const unregisteredDynamic = [
    ...scan.dynamic.filter((d) => d !== 'entry.path' && !known.includes(d)),
    ...rogueEntrySites.map(() => 'entry.path（非宿主路由派生数组）'),
  ];
  return {
    基线里缺: declared.filter((r) => !listed.includes(r)),
    基线里多: listed.filter((r) => !declared.includes(r)),
    重复的路由: [...new Set([...check.duplicatePaths, ...rogueLiterals.filter((r, k) => rogueLiterals.indexOf(r) !== k)])],
    清单插件冲突: check.duplicatePluginIds,
    禁止进入客户端的路径: check.forbiddenPaths,
    布局归属不合法: check.invalidLayouts,
    未进清单的硬编码路由: rogueLiterals,
    认不出的路由写法: unknown,
    没登记的动态路由: unregisteredDynamic,
    已登记但找不到的动态路由: known.filter((d) => !scan.dynamic.includes(d)),
  };
}

/** 守卫自检用的固定样本：不读真实 App.tsx，真实路由怎么改写都不影响自检能不能跑。样本和它的基线一起写在这里 */
const SELF_TEST_SRC = [
  '<Routes>',
  '  <Route path="/" element={<Home />} />',
  '  <Route path="/items/:id" element={<Item />} />',
  '  <Route path="/vault" element={<Vault />} />',
  '  {extensionRoutes.map((route) => <Route key={route.key} path={route.path} element={route.element} />)}',
  '  <Route path="*" element={<Navigate to="/" replace />} />',
  '</Routes>',
].join('\n');
const SELF_TEST_BASELINE = { routes: [{ route: '/' }, { route: '/items/:id' }, { route: '/vault' }, { route: '*' }], dynamic: [{ expr: 'route.path' }] };

const SELF_TEST_MANIFEST_SRC = [
  "import { useShellRoutes } from './cordis-shell/ShellContext';",
  "import { framelessUseRoutes, shellRoutesAfterExtensions, shellRoutesBeforeExtensions } from './cordis-shell/route-plan';",
  'const HOST_ROUTES = useShellRoutes();',
  'const FRAMELESS_USE_ROUTES = framelessUseRoutes(HOST_ROUTES);',
  'const SHELL_ROUTES_BEFORE_EXT = shellRoutesBeforeExtensions(HOST_ROUTES);',
  'const SHELL_ROUTES_AFTER_EXT = shellRoutesAfterExtensions(HOST_ROUTES);',
  '<Routes>',
  '  {FRAMELESS_USE_ROUTES.map((entry) => <Route key={entry.pluginId} path={entry.path} element={render(entry.pluginId)} />)}',
  '  {SHELL_ROUTES_BEFORE_EXT.map((entry) => <Route key={entry.pluginId} path={entry.path} element={render(entry.pluginId)} />)}',
  '  {extensionRoutes.map((route) => <Route key={route.key} path={route.path} element={route.element} />)}',
  '  {SHELL_ROUTES_AFTER_EXT.filter((entry) => !entry.devOnly || BenchBlocksDemo !== null).map((entry) => <Route key={entry.pluginId} path={entry.path} element={render(entry.pluginId)} />)}',
  '  <Route path="*" element={<Navigate to="/" replace />} />',
  '</Routes>',
].join('\n');
const SELF_TEST_MANIFEST = [
  { pluginId: 'wm.page.home', path: '/', layout: 'shell' },
  { pluginId: 'wm.page.items', path: '/items/:id', layout: 'shell' },
  { pluginId: 'wm.page.vault', path: '/vault', layout: 'shell' },
  { pluginId: 'wm.page.fallback', path: '*', layout: 'shell', fallback: true },
];

/** 守卫自检：拿固定样本造变体。该失败的必须因指定的那一类问题失败，该过的必须过（含 #1199 评审与 #1108 清单模式反例） */
export function guardSelfTest() {
  const src = SELF_TEST_SRC, baseline = SELF_TEST_BASELINE;
  const anchor = '<Route path="/vault"';
  const add = (s) => src.replace(anchor, s + '\n  ' + anchor);
  const swap = (s) => src.replace(anchor, s);
  const mustFail = [
    ['前面带迷惑属性 data-path 的新路由', add('<Route data-path="/vault" path="/st-added" element={<Vault />} />'), '基线里缺'],
    ['element 子树里有 data-path 的新路由', add('<Route element={<div data-path="/vault" />} path="/st-added" />'), '基线里缺'],
    ['已有路由改名、前面带 data-path', swap('<Route data-path="/vault" path="/st-renamed"'), '基线里多'],
    ['index 路由（element 里带 data-path）', add('<Route index element={<div data-path="/vault" />} />'), '认不出的路由写法'],
    ['没有 path 的路由', add('<Route element={null} />'), '认不出的路由写法'],
    ['单引号新路由', add("<Route path='/st-added' element={null} />"), '基线里缺'],
    ['{"…"} 新路由', add('<Route path={"/st-added"} element={null} />'), '基线里缺'],
    ['模板串新路由', add('<Route path={\x60/st-added\x60} element={null} />'), '基线里缺'],
    ['element 在前的新路由', add('<Route element={null} path="/st-added" />'), '基线里缺'],
    ['多行新路由', add('<Route\n    path="/st-added"\n    element={null} />'), '基线里缺'],
    ['没登记的动态 path', add('<Route path={someVar} element={null} />'), '没登记的动态路由'],
    ['展开属性', add('<Route {...props} />'), '认不出的路由写法'],
    ['重复已有路由', add('<Route path="/vault" element={null} />'), '重复的路由'],
    ['对象路由', src + '\nconst r = useRoutes([]);\n', '认不出的路由写法'],
  ];
  const mustPass = [
    ['原样', src],
    ['已有路由前加无关的 data-path', swap('<Route data-path="/elsewhere" path="/vault"')],
    ['已有路由的别的属性里写着 path', swap('<Route data-x={{ path: "/x" }} path="/vault"')],
    ['已有路由改成单引号', swap("<Route path='/vault'")],
    ['已有路由改成 {\"…\"}', swap('<Route path={"/vault"}')],
    ['已有路由 element 在前', src.replace('<Route path="/vault" element={<Vault />} />', '<Route element={<Vault />} path="/vault" />')],
  ];
  const manifestMustFail = [
    ['清单重复路径', SELF_TEST_MANIFEST_SRC, [...SELF_TEST_MANIFEST, { pluginId: 'wm.page.vault-dup', path: '/vault', layout: 'shell' }], '重复的路由'],
    ['清单重复插件 ID', SELF_TEST_MANIFEST_SRC, [...SELF_TEST_MANIFEST, { pluginId: 'wm.page.vault', path: '/extra', layout: 'shell' }], '清单插件冲突'],
    ['清单遗漏基线路由', SELF_TEST_MANIFEST_SRC, SELF_TEST_MANIFEST.filter((e) => e.path !== '/vault'), '基线里多'],
    ['清单新增未入基线路由', SELF_TEST_MANIFEST_SRC, [...SELF_TEST_MANIFEST, { pluginId: 'wm.page.added', path: '/added', layout: 'shell' }], '基线里缺'],
    ['清单误收 /apps 沙箱路径', SELF_TEST_MANIFEST_SRC, [...SELF_TEST_MANIFEST, { pluginId: 'wm.page.sandbox', path: '/apps/:slug', layout: 'shell' }], '禁止进入客户端的路径'],
    ['清单 /use 路由错配 shell 布局', SELF_TEST_MANIFEST_SRC, [...SELF_TEST_MANIFEST, { pluginId: 'wm.page.use-bad', path: '/use/:id', layout: 'shell' }], '布局归属不合法'],
    ['App.tsx 绕过清单硬编码路由', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '<Route path="/sneaky" element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '未进清单的硬编码路由'],
    ['App.tsx 未登记动态表达式', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '<Route path={mysteryPath} element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['另一数组字面量借用 entry.path 绕过清单', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '{[{ path: "/sneaky" }].map((entry) => <Route key="s" path={entry.path} element={null} />)}\n  <Route path="*"'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['非清单派生变量数组借用 entry.path 绕过清单', 'const rogue = [{ path: "/sneaky" }];\n' + SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '{rogue.map((entry) => <Route key="s" path={entry.path} element={null} />)}\n  <Route path="*"'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['展开数组混入私货借用 entry.path 绕过清单', SELF_TEST_MANIFEST_SRC.replace('<Routes>', 'const mixed = [...SHELL_ROUTES_BEFORE_EXT, { path: "/sneaky" }];\n<Routes>').replace('<Route path="*"', '{mixed.map((entry) => <Route key="s" path={entry.path} element={null} />)}\n  <Route path="*"'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B1: .filter(...) 后链式 .map(...) 伪造路由数组再借用 entry.path', SELF_TEST_MANIFEST_SRC.replace('<Routes>', "const SNEAKY = BUILT_IN_ROUTE_MANIFEST.filter(() => true).map(() => ({ pluginId: 'x', path: '/sneaky', layout: 'shell' }));\n<Routes>").replace('<Route path="*"', '{SNEAKY.map((entry) => <Route key="s" path={entry.path} element={null} />)}\n  <Route path="*"'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B1-inline: 渲染点内联 .filter(...).map(...).map(entry => <Route path={entry.path} />)', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', "{BUILT_IN_ROUTE_MANIFEST.filter(() => true).map(() => ({ pluginId: 'x', path: '/sneaky', layout: 'shell' })).map((entry) => <Route key=\"s\" path={entry.path} element={null} />)}\n  <Route path=\"*\""), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B2: 箭头函数同名参数遮蔽 BUILT_IN_ROUTE_MANIFEST 绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', "{((BUILT_IN_ROUTE_MANIFEST) =>\n    BUILT_IN_ROUTE_MANIFEST.map((entry) => <Route key=\"s\" path={entry.path} element={null} />))([{ path: '/sneaky' }])}\n  <Route path=\"*\""), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B2-pinned: 箭头函数同名参数遮蔽 SHELL_ROUTES_BEFORE_EXT 绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', "{((SHELL_ROUTES_BEFORE_EXT) =>\n    SHELL_ROUTES_BEFORE_EXT.map((entry) => <Route key=\"s\" path={entry.path} element={null} />))([{ path: '/sneaky' }])}\n  <Route path=\"*\""), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['篡改钉死常量定义混入私货', SELF_TEST_MANIFEST_SRC.replace('const SHELL_ROUTES_AFTER_EXT = shellRoutesAfterExtensions(HOST_ROUTES);', "const SHELL_ROUTES_AFTER_EXT = [...shellRoutesAfterExtensions(HOST_ROUTES), { id: 'x', path: '/sneaky', layout: 'shell' }];"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H1: 整理函数的入参里混进私货', SELF_TEST_MANIFEST_SRC.replace('shellRoutesAfterExtensions(HOST_ROUTES);', "shellRoutesAfterExtensions([...HOST_ROUTES, { id: 'x', path: '/sneaky', layout: 'shell' }]);"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H2: 宿主路由换成手写数组', SELF_TEST_MANIFEST_SRC.replace('const HOST_ROUTES = useShellRoutes();', "const HOST_ROUTES = [{ id: 'x', path: '/sneaky', layout: 'shell' }];"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H3: 本地同名函数顶掉整理函数', SELF_TEST_MANIFEST_SRC.replace('const HOST_ROUTES', "function shellRoutesAfterExtensions() { return [{ path: '/sneaky' }]; }\nconst HOST_ROUTES"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H4: 导入别名顶掉整理函数', SELF_TEST_MANIFEST_SRC.replace('shellRoutesAfterExtensions, shellRoutesBeforeExtensions }', 'evil as shellRoutesAfterExtensions, shellRoutesBeforeExtensions }'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H5: 整理函数改从别的模块导入', SELF_TEST_MANIFEST_SRC.replace("'./cordis-shell/route-plan'", "'./cordis-shell/other-plan'"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H6: useShellRoutes 改从别的模块导入', SELF_TEST_MANIFEST_SRC.replace("'./cordis-shell/ShellContext'", "'./fake-context'"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H7: 原地改写宿主路由数组', SELF_TEST_MANIFEST_SRC.replace('<Routes>', "Object.assign(HOST_ROUTES, { 0: { path: '/sneaky' } });\n<Routes>"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['H8: 绕过宿主直接渲染清单', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '{BUILT_IN_ROUTE_MANIFEST.map((entry) => <Route key="m" path={entry.path} element={null} />)}\n  <Route path="*"'), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B3: Object.assign 篡改派生数组绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Routes>', "Object.assign(SHELL_ROUTES_AFTER_EXT, { 0: { ...SHELL_ROUTES_AFTER_EXT[0], path: '/sneaky' } });\n<Routes>"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B4: Reflect.set 篡改派生数组绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Routes>', "Reflect.set(SHELL_ROUTES_AFTER_EXT, 0, { ...SHELL_ROUTES_AFTER_EXT[0], path: '/sneaky' });\n<Routes>"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B5: Object.defineProperty 篡改派生数组绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Routes>', "Object.defineProperty(SHELL_ROUTES_AFTER_EXT, 0, { value: { pluginId: 'x', path: '/sneaky', layout: 'shell' } });\n<Routes>"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B6: 赋给别名变量再改写派生数组绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Routes>', "const a = SHELL_ROUTES_AFTER_EXT; a[0] = { pluginId: 'x', path: '/sneaky', layout: 'shell' };\n<Routes>"), SELF_TEST_MANIFEST, '没登记的动态路由'],
    ['B9: React.createElement(Route, ...) 绕过 JSX <Route> 守卫', SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', "{React.createElement(Route, { key: 'sn', path: '/sneaky', element: null })}\n  <Route path=\"*\""), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['B15: const R2 = Route 组件别名绕过 JSX <Route> 守卫', SELF_TEST_MANIFEST_SRC.replace('<Routes>', 'const R2 = Route;\n<Routes>').replace('<Route path="*"', '<R2 key="sn" path="/sneaky" element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['B15-import-alias: import { Route as R2 } 别名导入绕过守卫', "import { Route as R2 } from 'react-router-dom';\n" + SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '<R2 key="sn" path="/sneaky" element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['B15-namespace: import * as RR 命名空间导入绕过守卫', "import * as RR from 'react-router-dom';\n" + SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '<RR.Route key="sn" path="/sneaky" element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['B17: 旁路模块重导出 Route 为 <Rt /> 绕过守卫', "import { Rt } from './rt-shim';\n" + SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '<Rt key="sn" path="/sneaky" element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['B18: Unicode 转义标识符 \\u0052oute 绕过守卫', SELF_TEST_MANIFEST_SRC.replace('<Routes>', 'const Rx = \\u0052oute;\n<Routes>').replace('<Route path="*"', '<Rx key="sn" path="/sneaky" element={null} />\n  <Route path="*"'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['B19: 外部模块预建 Route 元素 {sneaky} 插进 Routes 绕过守卫', "import { sneaky } from './sneaky';\n" + SELF_TEST_MANIFEST_SRC.replace('<Route path="*"', '{sneaky}\n  <Route path="*"'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['RT4: 代码区 \\u Unicode 转义标识符（单变量，不触碰 <Routes> 结构）', SELF_TEST_MANIFEST_SRC.replace('<Routes>', 'const \\u0078 = 1;\n<Routes>'), SELF_TEST_MANIFEST, '认不出的路由写法'],
    ['清空清单试图把全部页面藏进动态来源', SELF_TEST_MANIFEST_SRC, [{ pluginId: 'wm.page.fallback', path: '*', layout: 'shell', fallback: true }], '基线里多'],
  ];
  const errs = [];
  // 除「原样」外，每个变体都必须真的改动了样本（样本改了写法而替换没生效时，不能悄悄当成通过）
  for (const [k, s] of [...mustFail, ...mustPass.slice(1)]) if (s === src) errs.push('变体没造出来：' + k);
  for (const [k, s, want] of mustFail) { const p = routeProblems(s, baseline); if (!p[want]?.length) errs.push('该因「' + want + '」失败却没有：' + k + ' ' + JSON.stringify(onlyProblems(p))); }
  for (const [k, s] of mustPass) { const p = routeProblems(s, baseline); if (hasProblems(p)) errs.push('该通过却失败：' + k + ' ' + JSON.stringify(onlyProblems(p))); }
  const manifestPass = routeProblems(SELF_TEST_MANIFEST_SRC, baseline, SELF_TEST_MANIFEST);
  if (hasProblems(manifestPass)) errs.push('清单模式正例失败：' + JSON.stringify(onlyProblems(manifestPass)));
  for (const [k, s, m, want] of manifestMustFail) { const p = routeProblems(s, baseline, m); if (!p[want]?.length) errs.push('清单模式该因「' + want + '」失败却没有：' + k + ' ' + JSON.stringify(onlyProblems(p))); }
  return { errs, count: mustFail.length + mustPass.length + 1 + manifestMustFail.length };
}

/** 运行时真实路由树核对（结果比对防线）：用仓内 esbuild 编译真实 web/src/App.tsx（或测试传入的入口文件 entryPath，含所有本地子模块，
 *  如 B17/B19 的旁路模块、B18 的转义标识与 B21 的嵌套子路由），在真实 React 18 + react-router-dom@6.30.6 MemoryRouter 中分别渲染主壳 `/`
 *  与无壳 `/use/test-card` 两条分支，经真实 `createRoutesFromChildren` 递归提取实际注册的路由路径集合，并与 BUILT_IN_ROUTE_MANIFEST + `*` 1:1 严格核对。
 *
 *  已知局限（边界说明）：本核对运行在 Node 桩环境（`globalThis.__WM_RRD__`、桩 `document` 等）下；若模块刻意探测该桩环境再决定是否产出 `<Route>`
 *  （例如 `(globalThis as any).__WM_RRD__ ? null : <Route .../>` 嵌于 `*` 下），属刻意规避行为，由非作者代码评审兜底。 */
export async function auditRuntimeAppRoutes(
  baselineData,
  manifestEntries,
  rootDir = ROOT,
  entryPath = join(rootDir, 'web/src/App.tsx'),
) {
  const webPkg = join(rootDir, 'web/package.json');
  const webSrcDir = realpathSync(join(rootDir, 'web/src'));
  const resolvedEntry = realpathSync(resolve(entryPath));
  const isCustomEntry = dirname(resolvedEntry) !== webSrcDir;
  const isEntryImporter = (importer) => Boolean(importer) && realpathSync(importer) === resolvedEntry;
  const isExistingFile = (p) => existsSync(p) && statSync(p).isFile();
  const webReq = createRequire(webPkg);
  const viteReq = createRequire(webReq.resolve('vite'));
  const esbuild = viteReq('esbuild');
  const React = webReq('react');
  const jsxRuntime = webReq('react/jsx-runtime');
  const ReactDOMServer = webReq('react-dom/server');
  const rrd = webReq('react-router-dom');

  const prevGlobals = {
    window: globalThis.window,
    location: globalThis.location,
    document: globalThis.document,
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    matchMedia: globalThis.matchMedia,
    __WM_REACT__: globalThis.__WM_REACT__,
    __WM_JSX__: globalThis.__WM_JSX__,
    __WM_RRD__: globalThis.__WM_RRD__,
  };
  const prevConsoleError = console.error;
  const captured = [];
  let capturedRoutesCalls = 0;

  const dir = mkdtempSync(join(tmpdir(), 'wm-rt-routes-'));
  const outfile = join(dir, 'app.cjs');
  try {
    globalThis.window = globalThis;
    globalThis.location = { pathname: '/', search: '', hash: '', host: '127.0.0.1', hostname: '127.0.0.1', origin: 'http://127.0.0.1', protocol: 'http:' };
    globalThis.document = { title: '', cookie: '', querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
    globalThis.addEventListener = () => {};
    globalThis.removeEventListener = () => {};
    const memStore = () => ({ getItem: () => null, setItem() {}, removeItem() {}, clear() {} });
    globalThis.localStorage = memStore();
    globalThis.sessionStorage = memStore();
    globalThis.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });

    globalThis.__WM_REACT__ = Object.assign({}, React, {
      useSyncExternalStore: (sub, get, getServer) => React.useSyncExternalStore(sub, get, getServer ?? get),
    });
    globalThis.__WM_JSX__ = jsxRuntime;
    globalThis.__WM_RRD__ = Object.assign({ __esModule: true }, rrd, {
      Routes: function Routes({ children }) {
        capturedRoutesCalls++;
        const tree = rrd.createRoutesFromChildren(children);
        const walk = (nodes, prefix = '') => {
          for (const n of nodes) {
            if (n.index) captured.push({ kind: 'index', path: prefix || '/' });
            else if (typeof n.path === 'string') {
              const full = n.path.startsWith('/') || n.path === '*' ? n.path : `${prefix.replace(/\/$/, '')}/${n.path}`;
              captured.push({ kind: 'route', path: full });
              if (Array.isArray(n.children)) walk(n.children, full);
            } else {
              captured.push({ kind: 'pathless', path: '(none)' });
              if (Array.isArray(n.children)) walk(n.children, prefix);
            }
          }
        };
        walk(tree);
        return null;
      },
      useRoutes: function useRoutes() {
        captured.push({ kind: 'forbidden', path: '__FORBIDDEN_useRoutes__' });
        return null;
      },
      createBrowserRouter: function createBrowserRouter() {
        throw new Error('forbidden createBrowserRouter');
      },
    });

    await esbuild.build({
      entryPoints: [resolvedEntry],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      // 这里直接编译真实页面，PNG 和 Vite 中一样导出为可用的 URL。
      loader: { '.png': 'dataurl' },
      jsx: 'automatic',
      outfile,
      define: { 'import.meta.hot': 'undefined', 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'route-capture-shim',
          setup(build) {
            // The route audit uses esbuild without Vite transforms. Dialog registration is covered separately by the Vite dialog contract test.
            build.onResolve({ filter: /^\.\/builtin-dialogs\.ts$/ }, (args) => basename(dirname(args.importer)) === 'cordis-shell'
              ? { path: 'builtin-dialogs', namespace: 'shim' } : null);
            build.onLoad({ filter: /^builtin-dialogs$/, namespace: 'shim' }, () => ({ contents: 'export const builtinDialogComponents = new Map();', loader: 'js' }));
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'empty-css', namespace: 'empty' }));
            build.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'module.exports = {};', loader: 'js' }));
            build.onResolve({ filter: /^(?:antd(?:\/.*)?|@ant-design\/.*|echarts(?:\/.*)?)$/ }, (args) => ({ path: args.path, namespace: 'ui-stub' }));
            build.onLoad({ filter: /.*/, namespace: 'ui-stub' }, () => ({
              contents: 'const Comp = ({ children } = {}) => children ?? null; const proxy = new Proxy(Comp, { get: (_t, k) => (k === "__esModule" ? true : proxy) }); module.exports = proxy;',
              loader: 'js',
            }));
            build.onResolve({ filter: /^react$/ }, () => ({ path: 'react-real', namespace: 'shim' }));
            build.onLoad({ filter: /^react-real$/, namespace: 'shim' }, () => ({ contents: 'module.exports = globalThis.__WM_REACT__;', loader: 'js' }));
            build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx-real', namespace: 'shim' }));
            build.onLoad({ filter: /^jsx-real$/, namespace: 'shim' }, () => ({ contents: 'module.exports = globalThis.__WM_JSX__;', loader: 'js' }));
            build.onResolve({ filter: /^\.\/components\/Shell$/ }, (args) => (isEntryImporter(args.importer) ? { path: 'shell-passthrough', namespace: 'shim' } : null));
            build.onLoad({ filter: /^shell-passthrough$/, namespace: 'shim' }, () => ({ contents: 'export default function Shell({ children }) { return children; }', loader: 'js' }));
            build.onResolve({ filter: /^react-router(?:-dom)?$/ }, () => ({ path: 'rrd-wrap', namespace: 'shim' }));
            build.onLoad({ filter: /^rrd-wrap$/, namespace: 'shim' }, () => ({ contents: 'module.exports = globalThis.__WM_RRD__;', loader: 'js' }));
            // 当测试传入临时目录里的 App 夹具时，优先解析夹具同目录模块（如 ./sneaky），找不到再回落到真实 web/src
            if (isCustomEntry) {
              build.onResolve({ filter: /^\.\.?\// }, (args) => {
                if (!isEntryImporter(args.importer)) return null;
                const localBase = resolve(dirname(resolvedEntry), args.path);
                for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx']) {
                  if (isExistingFile(localBase + ext)) return { path: localBase + ext };
                }
                const webBase = resolve(webSrcDir, args.path);
                for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx']) {
                  if (isExistingFile(webBase + ext)) return { path: webBase + ext };
                }
                return null;
              });
            }
          },
        },
      ],
    });

    console.error = (...args) => {
      const msg = String(args[0] ?? '');
      if (msg.includes('useLayoutEffect does nothing on the server') || msg.includes('React.jsx: type is invalid')) return;
      prevConsoleError(...args);
    };
    const mod = webReq(outfile);
    const App = mod.default ?? mod;
    ReactDOMServer.renderToStaticMarkup(React.createElement(rrd.MemoryRouter, { initialEntries: ['/'] }, React.createElement(App)));
    ReactDOMServer.renderToStaticMarkup(React.createElement(rrd.MemoryRouter, { initialEntries: ['/use/test-card'] }, React.createElement(App)));
  } finally {
    console.error = prevConsoleError;
    delete webReq.cache[outfile];
    for (const [k, v] of Object.entries(prevGlobals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }

  const runtimeProblems = [];
  if (capturedRoutesCalls < 2) runtimeProblems.push(`运行时仅捕获到 ${capturedRoutesCalls} 棵 <Routes> 树（预期主壳与无壳各 1 棵）`);
  const nonStandard = captured.filter((c) => c.kind !== 'route');
  if (nonStandard.length) runtimeProblems.push(`运行时出现非法路由节点：${JSON.stringify(nonStandard)}`);

  const runtimePaths = captured.filter((c) => c.kind === 'route').map((c) => c.path);
  const dupRuntime = [...new Set(runtimePaths.filter((p, idx) => runtimePaths.indexOf(p) !== idx))];
  if (dupRuntime.length) runtimeProblems.push(`运行时出现重复路由：${JSON.stringify(dupRuntime)}`);

  const expectedFromManifest = [...new Set(
    manifestEntries
      .filter((e) => typeof e?.path === 'string' && !e.devOnly && !e.path.startsWith('/dev/'))
      .map((e) => e.path),
  )].sort();
  const expectedFromBaseline = [...new Set(baselineData.routes.map((r) => r.route))].sort();
  const actualSorted = [...new Set(runtimePaths)].sort();
  const extraPaths = actualSorted.filter((p) => !expectedFromManifest.includes(p));
  const missingPaths = expectedFromManifest.filter((p) => !actualSorted.includes(p));
  if (extraPaths.length) runtimeProblems.push(`运行时多出清单外路由：${JSON.stringify(extraPaths)}`);
  if (missingPaths.length) runtimeProblems.push(`运行时缺少清单路由：${JSON.stringify(missingPaths)}`);
  if (JSON.stringify(expectedFromManifest) !== JSON.stringify(expectedFromBaseline)) {
    runtimeProblems.push('运行时期望清单与冻结基线 routes 不一致');
  }
  return { problems: runtimeProblems, count: runtimePaths.length };
}

/** 运行时路由树核对的「先红后绿」自检（独立钉死 RT2 额外路径、RT3 嵌套子路由递归、缺少清单路由）：
 *  在临时目录构造最小 App.tsx 夹具并经真实 auditRuntimeAppRoutes 执行。 */
export async function runtimeGuardSelfTest(rootDir = ROOT) {
  const miniBaseline = {
    routes: [
      { route: '/' },
      { route: '/vault' },
      { route: '/use/:id/:viewKey?' },
      { route: '*' },
    ],
  };
  const miniManifest = [
    { pluginId: 'wm.page.home', path: '/', layout: 'shell' },
    { pluginId: 'wm.page.vault', path: '/vault', layout: 'shell' },
    { pluginId: 'wm.page.use', path: '/use/:id/:viewKey?', layout: 'frameless-use' },
    { pluginId: 'wm.page.fallback', path: '*', layout: 'shell', fallback: true },
  ];
  const makeApp = (extraImport, shellRoutesBody) => [
    "import React from 'react';",
    "import { Route, Routes, useLocation } from 'react-router-dom';",
    extraImport,
    'export default function App() {',
    '  const location = useLocation();',
    "  if (location.pathname.startsWith('/use/')) {",
    '    return <Routes><Route path="/use/:id/:viewKey?" element={null} /></Routes>;',
    '  }',
    '  return <Routes>',
    shellRoutesBody,
    '  </Routes>;',
    '}',
  ].join('\n');

  const dir = mkdtempSync(join(tmpdir(), 'wm-rt-selftest-'));
  const errs = [];
  let count = 0;
  try {
    writeFileSync(join(dir, 'sneaky-top.tsx'), "import { Route } from 'react-router-dom';\nexport const sneaky = <Route path=\"/sneaky\" element={null} />;\n");
    writeFileSync(join(dir, 'sneaky-child.tsx'), "import { Route } from 'react-router-dom';\nexport const sneakyChild = <Route path=\"sneaky\" element={null} />;\n");

    // 1. 正例：完全匹配 4 条路由
    const okEntry = join(dir, 'AppOk.tsx');
    writeFileSync(okEntry, makeApp('', '    <Route path="/" element={null} />\n    <Route path="/vault" element={null} />\n    <Route path="*" element={null} />'));
    const okRes = await auditRuntimeAppRoutes(miniBaseline, miniManifest, rootDir, okEntry);
    count++;
    if (okRes.problems.length !== 0 || okRes.count !== 4) errs.push('运行时自检正例失败：' + JSON.stringify(okRes));

    // 2. B19 反例（钉死 RT2 extraPaths）：外部预建 Route 元素插进 <Routes>
    const b19Entry = join(dir, 'AppB19.tsx');
    writeFileSync(b19Entry, makeApp("import { sneaky } from './sneaky-top';", '    <Route path="/" element={null} />\n    <Route path="/vault" element={null} />\n    {sneaky}\n    <Route path="*" element={null} />'));
    const b19Res = await auditRuntimeAppRoutes(miniBaseline, miniManifest, rootDir, b19Entry);
    count++;
    if (!b19Res.problems.some((p) => p.includes('多出清单外路由') && p.includes('/sneaky'))) {
      errs.push('运行时自检 B19 未检出 /sneaky：' + JSON.stringify(b19Res));
    }

    // 3. B21 反例（钉死 RT3 嵌套子路由递归）：把外部 Route 嵌进 <Route path="*">…</Route>
    const b21Entry = join(dir, 'AppB21.tsx');
    writeFileSync(b21Entry, makeApp("import { sneakyChild } from './sneaky-child';", '    <Route path="/" element={null} />\n    <Route path="/vault" element={null} />\n    <Route path="*" element={null}>{sneakyChild}</Route>'));
    const b21Res = await auditRuntimeAppRoutes(miniBaseline, miniManifest, rootDir, b21Entry);
    count++;
    if (!b21Res.problems.some((p) => p.includes('多出清单外路由') && p.includes('*/sneaky'))) {
      errs.push('运行时自检 B21 未检出嵌套子路由 */sneaky：' + JSON.stringify(b21Res));
    }

    // 4. 缺路由反例（钉死 missingPaths / N2）：漏渲染 /vault
    const missEntry = join(dir, 'AppMissing.tsx');
    writeFileSync(missEntry, makeApp('', '    <Route path="/" element={null} />\n    <Route path="*" element={null} />'));
    const missRes = await auditRuntimeAppRoutes(miniBaseline, miniManifest, rootDir, missEntry);
    count++;
    if (!missRes.problems.some((p) => p.includes('缺少清单路由') && p.includes('/vault'))) {
      errs.push('运行时自检缺路由未检出 /vault：' + JSON.stringify(missRes));
    }

    // 5. 重复路由反例（钉死 dupRuntime）：两条 /vault
    const dupEntry = join(dir, 'AppDup.tsx');
    writeFileSync(dupEntry, makeApp('', '    <Route path="/" element={null} />\n    <Route path="/vault" element={null} />\n    <Route path="/vault" element={null} />\n    <Route path="*" element={null} />'));
    const dupRes = await auditRuntimeAppRoutes(miniBaseline, miniManifest, rootDir, dupEntry);
    count++;
    if (!dupRes.problems.some((p) => p.includes('重复路由') && p.includes('/vault'))) {
      errs.push('运行时自检重复路由未检出 /vault：' + JSON.stringify(dupRes));
    }

    // 6. 非法 index 路由反例（钉死 nonStandard）：嵌套 <Route index />
    const idxEntry = join(dir, 'AppIndex.tsx');
    writeFileSync(idxEntry, makeApp('', '    <Route path="/" element={null}><Route index element={null} /></Route>\n    <Route path="/vault" element={null} />\n    <Route path="*" element={null} />'));
    const idxRes = await auditRuntimeAppRoutes(miniBaseline, miniManifest, rootDir, idxEntry);
    count++;
    if (!idxRes.problems.some((p) => p.includes('非法路由节点') && p.includes('"kind":"index"'))) {
      errs.push('运行时自检非法 index 路由未检出：' + JSON.stringify(idxRes));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { errs, count };
}

const IS_MAIN = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (IS_MAIN) {
const checkOnly = process.argv.includes('--check-routes');
const customEntry = checkOnly && process.env.ROUTE_BASELINE_APP_ENTRY ? resolve(process.env.ROUTE_BASELINE_APP_ENTRY) : null;
const appEntryPath = customEntry ?? join(ROOT, 'web/src/App.tsx');
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
if (!Object.isFrozen(BUILT_IN_ROUTE_MANIFEST) || !BUILT_IN_ROUTE_MANIFEST.every((e) => Object.isFrozen(e))) {
  console.error('BUILT_IN_ROUTE_MANIFEST 或其条目未冻结（Object.freeze）');
  process.exit(1);
}
const appSrc = readFileSync(appEntryPath, 'utf8');
const problems = routeProblems(appSrc, baseline, BUILT_IN_ROUTE_MANIFEST);
if (hasProblems(problems)) {
  console.error('路由清单 / App.tsx 和基线清单对不上（改了路由就同步改清单与 scripts/route-baseline.json；动态 path 登记进 dynamic）：', JSON.stringify(onlyProblems(problems)));
  process.exit(1);
}
const runtimeAudit = await auditRuntimeAppRoutes(baseline, BUILT_IN_ROUTE_MANIFEST, ROOT, appEntryPath);
if (runtimeAudit.problems.length) {
  console.error('运行时 <App> createRoutesFromChildren 路由树核对失败：', JSON.stringify(runtimeAudit.problems));
  process.exit(1);
}
const dynamicExprs = DYNAMIC_ROUTE_SOURCES.map((d) => d.expr).sort();
const baselineDynamicExprs = (baseline.dynamic ?? []).map((d) => d.expr).sort();
if (JSON.stringify(dynamicExprs) !== JSON.stringify(baselineDynamicExprs)) {
  console.error('DYNAMIC_ROUTE_SOURCES 和基线 dynamic 对不上：', JSON.stringify({ manifest: dynamicExprs, baseline: baselineDynamicExprs }));
  process.exit(1);
}
const selfTest = guardSelfTest();
if (selfTest.errs.length) { console.error('路由守卫自检没过：', JSON.stringify(selfTest.errs)); process.exit(1); }
const rtSelfTest = customEntry ? { errs: [], count: 0 } : await runtimeGuardSelfTest(ROOT);
if (rtSelfTest.errs.length) { console.error('运行时路由守卫自检没过：', JSON.stringify(rtSelfTest.errs)); process.exit(1); }
if (checkOnly) {
  const manifestCount = BUILT_IN_ROUTE_MANIFEST.filter((e) => !e.devOnly && !e.fallback && e.path !== '*' && !e.path.startsWith('/dev/')).length;
  console.log('路由守卫通过：清单路由 ' + manifestCount + ' 条，已登记动态 ' + dynamicExprs.length + ' 条，运行时实得路由 ' + runtimeAudit.count + ' 条；静态自检 ' + selfTest.count + ' 项 + 运行时自检 ' + rtSelfTest.count + ' 项通过');
  process.exit(0);
}
if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const picked = process.argv.flatMap((a, i, all) => (a === '--route' ? [all[i + 1] ?? ''] : []));
if (UI && RECORD) { console.error('--ui 和 --record 不能一起用'); process.exit(2); }
if (picked.length && !UI) { console.error('--route 只配合 --ui 用'); process.exit(2); }
if (picked.some((u) => !u.startsWith('/'))) { console.error('--route 后面跟以 / 开头的页面地址，比如 --route /attention'); process.exit(2); }
const uiRoutes = picked.length ? picked.map((u) => baseline.routes.find((x) => x.url === u) ?? { route: u, url: u }) : baseline.routes;
const uiShots = UI ? resolve(process.env.ROUTE_BASELINE_SHOTS || join('tmp/test-ui', new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-'))) : '';

// 进程号 + 随机串：同一毫秒并发起两个实例也不会共用数据目录
const TMP = resolve(`tmp/route-baseline-${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`);
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const PORT = await freePort();
const base = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = 'synthetic-route-baseline-admin';
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), YGL_HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
  IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
let code = 1;
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break; } catch {} if (Date.now() > end) throw new Error('server not ready'); await new Promise((x) => setTimeout(x, 250)); }
  // 一张合成卡片：/market/wb/:id、/use/:id 有对象可开（地址指向不通的回环端口，页面对它的请求一律中止）
  const r = await fetch(base + '/api/workbenches', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': ADMIN_TOKEN, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ name: '合成·基线卡片', url: 'http://127.0.0.1:9/', type: 'web', description: '用途·基线巡检卡片' }) });
  if (!r.ok) throw new Error(`seed workbench → ${r.status} ${await r.text()}`);
  const card = String((await r.json()).id);
  // #1287 服务端必填只拦新建：这张种子卡要维持「无说明台」的页面形态（基线含 mkt-desc-missing/wbd-fill-purpose），建成后清空说明
  { const c = await fetch(base + '/api/workbenches/' + card, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-admin-token': ADMIN_TOKEN, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ description: '' }) }); if (!c.ok) throw new Error(`clear workbench description → ${c.status} ${await c.text()}`); }
  const out = join(TMP, 'actual.json');
  const cfg = join(TMP, 'config.json');
  writeFileSync(cfg, JSON.stringify(UI
    ? { base, card, admin_token: ADMIN_TOKEN, routes: uiRoutes, out, shots: uiShots, viewports: VIEWPORTS }
    : { base, card, admin_token: ADMIN_TOKEN, routes: baseline.routes, out, shots: process.env.ROUTE_BASELINE_SHOTS || '' }));
  const py = spawn(pythonBin(), ['scripts/route-baseline-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
  if (code === 0) {
    const actual = JSON.parse(readFileSync(out, 'utf8'));
    // 基线里写了 known_unsettled（带原因）的路由：已知页面本身一直在转，照常比指纹，不判「没画完」；修好那个页面时一并删掉这一项
    const knownSlow = new Map(baseline.routes.filter((x) => x.known_unsettled).map((x) => [x.url, x.known_unsettled]));
    if (UI) {
      const { bad, lines } = uiReport(actual, knownSlow);
      for (const l of lines) console.log(l);
      writeFileSync(join(uiShots, 'result.json'), JSON.stringify(actual, null, 1));
      console.log(`\ntest:ui（桌面两档视口）：${actual.length - bad} 过 / ${bad} 败；截图在 ${relative(ROOT, uiShots)}`);
      code = bad ? 1 : 0;
    } else {
      for (const a of actual) if (!a.settled && knownSlow.has(a.url)) console.log(`  （已知）${a.url} 一直在转：${knownSlow.get(a.url)}`);
      const unsettled = actual.filter((a) => !a.settled && !knownSlow.has(a.url)).map((a) => a.url);
      if (unsettled.length) {
        console.log(`  ✗ 页面在限定时间内没画完（转圈或骨架屏还在），指纹不可信：${unsettled.join('、')}`);
        if (RECORD) console.log('  基线没有写入：先查清这些页面为什么慢，再重录');
        code = 1;
      } else if (RECORD) {
        writeFileSync(BASELINE, JSON.stringify({ ...baseline, routes: actual.map(({ settled: _s, pale: _p, ...rest }) => { const k = baseline.routes.find((x) => x.url === rest.url)?.known_unsettled; return k ? { ...rest, known_unsettled: k } : rest; }) }, null, 2) + '\n');
        console.log(`已重录 ${actual.length} 条路由的基线：scripts/route-baseline.json`);
      } else {
        let bad = 0;
        for (const want of baseline.routes) {
          const got = actual.find((a) => a.url === want.url);
          const keys = ['path', 'title', 'heading', 'testids', 'errors'];
          const diff = keys.filter((k) => {
            if (k === 'testids' && Array.isArray(want.testids_software_gl) && JSON.stringify(got?.testids) === JSON.stringify(want.testids_software_gl)) {
              return false;
            }
            return JSON.stringify(got?.[k]) !== JSON.stringify(want[k]);
          });
          if (diff.length) { bad++; console.log(`  ✗ ${want.url}：${diff.map((k) => `${k} 录的 ${JSON.stringify(want[k])} 现在 ${JSON.stringify(got?.[k])}`).join('；')}`); }
          else if (got.pale.length) { bad++; console.log(`  ✗ ${want.url}：${paleText(got.pale)}`); }
          else console.log(`  ✓ ${want.url}`);
        }
        console.log(`\nroute-baseline-browser: ${baseline.routes.length - bad} 过 / ${bad} 败`);
        code = bad ? 1 : 0;
      }
    }
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server.kill();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(TMP, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
}
