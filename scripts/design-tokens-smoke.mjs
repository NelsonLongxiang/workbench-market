#!/usr/bin/env node
/** #315 token 管线冒烟：产物与 DESIGN.md 同步（--check）· 引用解析 · 改一处颜色产物随之变化 · 坏引用报错 ·
 *  main.tsx 主题与 App.tsx 侧栏不再写死色值。合成目录只放 DESIGN.md，不动仓库文件。 */
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadTokens, render } from './gen-design-tokens.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const err = (fn) => { try { fn(); return null; } catch (e) { return e; } };

let checkRc = 0; try { execFileSync(process.execPath, ['scripts/gen-design-tokens.mjs', '--check'], { stdio: 'pipe' }); } catch (e) { checkRc = e.status; }
ok('--check：仓库产物与 DESIGN.md 一致', checkRc === 0);
const t = loadTokens();
const out = render(t);
const css = out['web/src/tokens.css'];
ok('tokens.css 每个颜色都有 --wm-color-* 变量', Object.keys(t.colors).every((k) => css.includes(`--wm-color-${k}:`)));
ok('引用已解析：侧栏选中跟主色走（nav-text-active = primary、nav-item-active-bg = primary-subtle）', t.colors['nav-text-active'] === t.colors.primary && t.colors['nav-item-active-bg'] === t.colors['primary-subtle'] && !/\{colors\./.test(css));
ok('success 为 #076F60（1.1.0 跟 PM-OA 项目模板「已完成」，白字 6.08:1）', t.colors.success.toUpperCase() === '#076F60');
ok('组件规格也导出（antd 主题从这里取按钮、输入框高度）', t.components?.['button-primary']?.height === '36px' && out['web/src/design-tokens.ts'].includes('"button-primary"'));
ok('契约示例变量齐全', ['--wm-color-text-secondary', '--wm-font-size-body', '--wm-line-height-body', '--wm-space-3', '--wm-radius-lg', '--wm-shadow-2', '--wm-motion-base', '--wm-font-sans'].every((v) => css.includes(v + ':')));
ok('tokens.css 带版本号', css.includes(`--wm-version: "${t.version}"`));

// —— 深色（属主 2026-12-25）——
const night = out['web/src/tokens-dark.css'].replace(/\/\*[^]*?\*\//g, '');
const nightNames = [...night.matchAll(/(--wm-[\w-]+):/g)].map((m) => m[1]);
ok('tokens-dark.css：颜色一个不少，名字都是 tokens.css 里有的；只在屏幕上、只在 data-theme=dark 时生效，打印照旧浅色', Object.keys(t.colors).every((k) => nightNames.includes(`--wm-color-${k}`))
  && nightNames.every((n) => css.includes(`${n}:`)) && /^\s*@media screen \{\s*:root\[data-theme=dark\] \{[^{}]*\}\s*\}\s*$/.test(night) && !css.includes('data-theme'));
// 对比度照 WCAG 重算（和 scripts/lib/text-contrast.js 同一个公式），深浅两套同一张清单：字 4.5:1，键盘焦点的框 3:1
const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const FACES = ['page', 'surface', 'raised', 'table-header-bg', 'row-hover', 'primary-subtle', 'neutral-bg'];
const PAIRS = [
  ...['text', 'text-secondary'].flatMap((ink) => FACES.map((on) => [ink, on, 4.5])),
  ...['primary', 'primary-hover', 'danger-text', 'warning-text', 'success-text', 'info'].flatMap((ink) => ['page', 'surface', 'raised', 'row-hover'].map((on) => [ink, on, 4.5])),
  ['primary', 'primary-subtle', 4.5], ['nav-text', 'nav-bg', 4.5], ['nav-text-active', 'nav-item-active-bg', 4.5], ['text', 'nav-item-active-bg', 4.5],
  ['success-text', 'success-bg', 4.5], ['warning-text', 'warning-bg', 4.5], ['danger-text', 'danger-bg', 4.5], ['info', 'info-bg', 4.5], ['neutral', 'neutral-bg', 4.5],
  ...['success-bg', 'warning-bg', 'danger-bg', 'info-bg'].map((on) => ['text', on, 4.5]),
  ...['primary', 'primary-hover', 'success', 'warning', 'danger', 'info'].map((on) => ['on-primary', on, 4.5]),
  ...['page', 'surface', 'raised'].map((on) => ['focus', on, 3]),
];
for (const [name, colors] of [['浅色', t.colors], ['深色', t.dark.colors]]) {
  const low = PAIRS.map(([ink, on, need]) => [ink, on, contrast(colors[ink], colors[on]), need]).filter(([, , got, need]) => !(got >= need)).map(([ink, on, got, need]) => `${ink} 在 ${on} 上 ${got.toFixed(2)}，要 ${need}`);
  ok(`${name}：${PAIRS.length} 对字和底都看得清`, low.length === 0, low.join('；'));
}
// 图表各系列的颜色：相邻两种分得开。色差是 OKLab 里的距离 ×100，正常看要 15，红绿色弱（Machado 2009）要 8
const LMS = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]];
const LAB = [[0.2104542553, 0.793617785, -0.0040720468], [1.9779984951, -2.428592205, 0.4505937099], [0.0259040371, 0.7827717662, -0.808675766]];
const WEAK = [null, [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]], [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]]];
const times = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const lab = (hex, eye) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return times(LAB, times(LMS, eye ? times(eye, c).map((x) => Math.min(1, Math.max(0, x))) : c).map(Math.cbrt)); };
const apart = (a, b, eye) => { const [p, q] = [lab(a, eye), lab(b, eye)]; return 100 * Math.hypot(...p.map((x, i) => x - q[i])); };
ok('色差算得对：黑和白差 100，灰不带颜色', Math.abs(apart('#000000', '#FFFFFF') - 100) < 0.01 && Math.hypot(...lab('#808080').slice(1)) < 0.001, [apart('#000000', '#FFFFFF'), lab('#808080')].join(' '));
const series = (file) => [...(/series: \[((?:[^[\]\n]|\['[\w-]+'\])*)\]/.exec(readFileSync(file, 'utf8'))?.[1] ?? '').matchAll(/colors(?:\.([\w-]+)|\['([\w-]+)'\])/g)].map((m) => m[1] ?? m[2]);
const order = series('web/src/bench-blocks/Chart.tsx'), report = series('web/src/report-template/P0Report.tsx');
ok('报告里的图和数据视图的图，照同一个顺序取色', report.length > 1 && report.every((color, i) => color === order[i]), `${report.join('、')}；${order.join('、')}`);
for (const [name, colors] of [['浅色', t.colors], ['深色', t.dark.colors]]) {
  const near = order.slice(1).flatMap((b, i) => WEAK.map((eye, k) => [order[i], b, apart(colors[order[i]], colors[b], eye), k ? 8 : 15])).filter(([, , got, need]) => !(got >= need)).map(([a, b, got, need]) => `${a} 和 ${b} 只差 ${got.toFixed(1)}，要 ${need}`);
  ok(`${name}：图表 5 个系列，相邻两种颜色分得开，红绿色弱也是`, order.length === 5 && near.length === 0, `${order.join('、')}：${near.join('；')}`);
}

const tmp = 'tmp/design-tokens-fixture';
rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
const design = readFileSync('DESIGN.md', 'utf8');
writeFileSync(join(tmp, 'DESIGN.md'), design.replace(/primary: "#007466"/, 'primary: "#123456"'));
const t2 = loadTokens(tmp);
const o2 = render(t2);
ok('改 DESIGN.md 一处颜色：tokens.css 与 design-tokens.ts 同步变化（引用它的 nav-text-active 也跟着变）', o2['web/src/tokens.css'].includes('--wm-color-primary: #123456;') && o2['web/src/tokens.css'].includes('--wm-color-nav-text-active: #123456;') && o2['web/src/design-tokens.ts'].includes('"primary": "#123456"'));
writeFileSync(join(tmp, 'DESIGN.md'), design.replace('nav-text-active: "{colors.primary}"', 'nav-text-active: "{colors.nope}"'));
ok('坏引用 → 报错点名', /colors\.nope/.test(err(() => loadTokens(tmp))?.message ?? ''));
const trial = (from, to) => { if (design.split(from).length !== 2) return `样本没改动：${from}`; writeFileSync(join(tmp, 'DESIGN.md'), design.replace(from, to)); return err(() => loadTokens(tmp))?.message ?? '没报错'; };
const [nameLine] = /^ {4}page: .*\n/m.exec(design) ?? ['没找到'];
const said = [trial(nameLine, ''), trial(nameLine, nameLine.replace('page:', 'paeg:'))];
ok('深色漏了一个名字、写错一个名字 → 报错点名', /dark\.colors 缺 page/.test(said[0]) && /浅色没有的名字：paeg/.test(said[1]), said.join(' | '));
writeFileSync(join(tmp, 'DESIGN.md'), '# 无 front matter\n');
ok('缺 front matter → 报错', /front matter/.test(err(() => loadTokens(tmp))?.message ?? ''));
rmSync(tmp, { recursive: true, force: true });

const main = readFileSync('web/src/main.tsx', 'utf8');
const theme = main.slice(main.indexOf('theme={{'), main.indexOf('<AntApp>'));
ok('main.tsx 主题不写死色值，跟着深浅换（useTokens）', !/['"]#[0-9a-f]{3,8}['"]/i.test(theme) && theme.includes('T.colors.primary') && main.includes('const T = useTokens();') && main.includes("import './tokens.css'") && main.includes("import './tokens-dark.css'"));
// 放在模块最外面的常量只在载入时取一次，换了深浅还是旧颜色：除了主题自己和单独拿出去看的报告，前端别处不直接拿 DESIGN_TOKENS
const frozen = globSync('web/src/**/*.{ts,tsx}').filter((f) => /\bDESIGN_TOKENS\b/.test(readFileSync(f, 'utf8')) && !/(design-tokens|theme)\.ts$|report-template\//.test(f));
ok('用到颜色取值的都经 useTokens，不直接拿 DESIGN_TOKENS', frozen.length === 0, frozen.join('、'));
// 状态色三档都映射（DESIGN.md「状态色分三档」）：漏一个（原来漏了 warning）antd 就用它自己的默认色
const STATUS = [['Success', 'success'], ['Warning', 'warning'], ['Error', 'danger']];
const missing = STATUS.flatMap(([a, d]) => [[`color${a}:`, `T.colors.${d}`], [`color${a}Text:`, `T.colors['${d}-text']`], [`color${a}Bg:`, `T.colors['${d}-bg']`]])
  .filter(([k, v]) => !theme.includes(`${k} ${v}`)).map(([k]) => k);
if (!theme.includes('colorInfo: T.colors.info')) missing.push('colorInfo:');
const tagLine = theme.slice(theme.indexOf('Tag:'));
ok('main.tsx 主题：链接跟主色走（不随 info 变蓝），控件高度取 DESIGN.md 的按钮规格', theme.includes('colorLink: T.colors.primary') && theme.includes("controlHeight: parseInt(T.components['button-primary'].height, 10)"));
ok('main.tsx 主题：success / warning / error 的主值、*-text、*-bg 和 info 都映射到 DESIGN_TOKENS；状态标签用 *-text 写字', missing.length === 0
  && STATUS.every(([a, d]) => tagLine.includes(`color${a}: T.colors['${d}-text']`)), missing.join(','));
// antd 写说明、画图标、写占位用的是第三档和占位那档，它自己推的是 45%、25% 的黑，对白底 3.36:1、1.84:1
ok('main.tsx 主题：说明文字、图标、占位都用 text-secondary，停用的用 text-disabled', ["colorTextTertiary: T.colors['text-secondary']", "colorTextPlaceholder: T.colors['text-secondary']", "colorTextQuaternary: T.colors['text-disabled']"].every((x) => theme.includes(x)));
// text-disabled 对白底只有 2.56:1，写不了要人看的字（DESIGN.md「用色」）。表头上可以排序的小三角不是字；dsh-theme.css 只是把名字对过来
const paleRules = globSync('web/src/**/*.css').filter((f) => !/(tokens|dsh-theme)\.css$/.test(f))
  .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/([^{}]+)\{[^{}]*var\(--wm-color-text-disabled\)/g)].map((m) => m[1].replace(/\/\*[^]*?\*\//g, '').trim())).filter((s) => !/:disabled|\.wm-bb-sort-mark::/.test(s));
ok('样式里 text-disabled 只给停用的', paleRules.length === 0, paleRules.join(' | '));
const app = readFileSync('web/src/App.tsx', 'utf8');
// 外壳（产品化原型起）：侧栏在 components/Shell.tsx，颜色只走 index.css 里的 nav-* 变量
const shell = readFileSync('web/src/components/Shell.tsx', 'utf8');
const indexCss = readFileSync('web/src/index.css', 'utf8');
ok('App.tsx、Shell.tsx 不写死色值；侧栏用 nav-* token', !/'#[0-9a-f]{3,8}'/i.test(app) && !/'#[0-9a-f]{3,8}'/i.test(shell) && /\.wm-side\s*\{[^}]*var\(--wm-color-nav-bg\)/.test(indexCss) && /\.wm-nav-item\.on\s*\{[^}]*var\(--wm-color-nav-text-active\)/.test(indexCss));

console.log(`design-tokens-smoke: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
