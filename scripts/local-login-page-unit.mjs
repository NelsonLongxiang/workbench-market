#!/usr/bin/env node
// ci-suite: identity
/**
 * 账号密码登录页的外壳（server/src/login-providers/local/page.ts，#1588 用色照模板）：
 *  一、写在页面里的令牌值和 web/src/design-tokens.ts 一致（令牌改了这里先红，照着改 page.ts）；
 *  二、页面只用这些令牌值上色，没有别的颜色；
 *  三、登录页的 CSP 只放行内联样式：页面不引外部资源（样式表、图片、字体、脚本），也不带脚本；
 *  四、标题照样转义，调用方拼好的正文原样放进去。
 * 纯函数，不起实例。
 */
import { readFileSync } from 'node:fs';
import { PAGE_TOKENS, esc, shell } from '../server/src/login-providers/local/page.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

const src = readFileSync(new URL('../web/src/design-tokens.ts', import.meta.url), 'utf8');
const tok = JSON.parse(/export const DESIGN_TOKENS = (\{.*\n\}) as const;/s.exec(src)[1]);
const want = {
  page: tok.colors.page, surface: tok.colors.surface, border: tok.colors.border, borderStrong: tok.colors['border-strong'],
  text: tok.colors.text, textSecondary: tok.colors['text-secondary'], primary: tok.colors.primary, primaryHover: tok.colors['primary-hover'],
  onPrimary: tok.colors['on-primary'], dangerText: tok.colors['danger-text'],
  radiusMd: tok.rounded.md, radiusLg: tok.rounded.lg, fontSans: tok.typography['family-sans'],
};
const drift = Object.keys(want).filter((k) => String(PAGE_TOKENS[k]).toUpperCase() !== String(want[k]).toUpperCase());
ok('一、页面里的令牌值和设计令牌一致（令牌改了就照着改 page.ts）', drift.length === 0 && Object.keys(PAGE_TOKENS).length === Object.keys(want).length,
  drift.map((k) => `${k}: 页面 ${PAGE_TOKENS[k]} ≠ 令牌 ${want[k]}`).join('；'));

const html = shell('账号密码登录', '<form method="post" action="/login/local/form?state=x"><button type="submit">登录</button></form>');
const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
const colors = [...style.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toUpperCase());
const allowed = new Set(Object.values(PAGE_TOKENS).filter((v) => v.startsWith('#')).map((v) => v.toUpperCase()));
ok('二、样式里只有令牌里的颜色', colors.length > 0 && colors.every((c) => allowed.has(c)), colors.filter((c) => !allowed.has(c)).join(','));
ok('二、主按钮是主色底、主色上的字（和登录门一样，不再是旧的深蓝）', style.includes(`button{`) && style.includes(`background:${PAGE_TOKENS.primary}`) && style.includes(`color:${PAGE_TOKENS.onPrimary}`) && !/#1E3A5F/i.test(html));

const shellOnly = shell('标题', '');
ok('三、外壳不引外部资源：没有 link、@import、url()、src=、srcset', !/<link\b|@import|url\(|\ssrc=|srcset/i.test(shellOnly), shellOnly.slice(0, 120));
ok('三、外壳不带脚本、不带事件属性', !/<script|\son[a-z]+=|javascript:/i.test(shellOnly));
ok('三、文档结构完整：doctype 在最前，有 head、body，语言是中文', shellOnly.startsWith('<!doctype html><html lang="zh-CN"><head>') && shellOnly.includes('</head><body>') && shellOnly.endsWith('</body></html>'));

const evil = '"><script>alert(1)</script><img src=x onerror=1>';
const page = shell(evil, '<p>正文</p>');
ok('四、标题在 title 和 h1 里都转义，注不进标签', !page.includes('<script>alert(1)') && !page.includes('<img src=x') && page.includes(`<title>${esc(evil)}</title>`) && page.includes(`<h1>${esc(evil)}</h1>`));
ok('四、转义覆盖 & < > " \'', esc(`&<>"'`) === '&#38;&#60;&#62;&#34;&#39;', esc(`&<>"'`));
ok('四、调用方拼好的正文原样放进去，底下一行回登录门', page.includes('<p>正文</p>') && page.includes('<a href="/login">换一种登录方式</a>'));

console.log(`\nlocal-login-page-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
