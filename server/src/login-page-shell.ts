/**
 * 登录这一路上几张小页面共用的外壳（#1588 用色照模板）：和登录门（/login）同一套样式——白卡片居中，主色按钮，输入框 36px 高。
 * 用它的：账号密码的表单页（login-providers/local）、走不通时的说明页（routes/login-flows.ts）、等管理员处理的页（login-gate.ts）、
 * 台打不开时框里的说明页（portal.ts 的 sendFrameNote）。
 *
 * 这些页的 CSP 只放行内联样式（style-src 'unsafe-inline'），引不了站内的令牌样式表，
 * 所以设计令牌的当前值直接写在 PAGE_TOKENS 里。scripts/local-login-page-unit.mjs 核它们和 web/src/design-tokens.ts 一致：
 * 令牌改了（DESIGN.md 升版），那里先红，照着把这里改了。
 *
 * 这个文件不引任何服务，只出字符串；页面里不引外部资源、不带脚本。
 */

/** 填进页面的字一律先转义（标题、报错、用户名回填） */
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 设计令牌的当前值（DESIGN.md）；键名对应 web/src/design-tokens.ts 里的 colors / rounded / typography */
export const PAGE_TOKENS = {
  page: '#F3F6F9',
  surface: '#FFFFFF',
  border: '#DCE5EA',
  borderStrong: '#CBD8E0',
  text: '#192E44',
  textSecondary: '#576B80',
  primary: '#007466',
  primaryHover: '#005D53',
  onPrimary: '#FFFFFF',
  dangerText: '#AE321F',
  radiusMd: '7px',
  radiusLg: '12px',
  fontSans: "'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif",
} as const;

const T = PAGE_TOKENS;
const CSS = [
  `body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:${T.fontSans};font-size:14px;line-height:22px;color:${T.text};background:${T.page}}`,
  `main{box-sizing:border-box;width:360px;max-width:calc(100vw - 32px);background:${T.surface};border:1px solid ${T.border};border-radius:${T.radiusLg};padding:32px}`,
  'h1{margin:0 0 16px;font-size:25px;line-height:34px;font-weight:700}',
  `a{color:${T.primary}}`,
  'label{display:block;margin:12px 0 4px}',
  `input{box-sizing:border-box;width:100%;height:36px;padding:0 12px;border:1px solid ${T.borderStrong};border-radius:${T.radiusMd};font:inherit;font-size:13px;color:${T.text};background:${T.surface}}`,
  `input:focus{outline:2px solid ${T.primary};outline-offset:-1px}`,
  `button{margin-top:20px;width:100%;height:36px;border:0;border-radius:${T.radiusMd};background:${T.primary};color:${T.onPrimary};font:inherit;font-size:13px;font-weight:600;cursor:pointer}`,
  `button:hover{background:${T.primaryHover}}`,
  `a.go{display:block;margin-top:20px;height:36px;border-radius:${T.radiusMd};background:${T.primary};color:${T.onPrimary};font-size:13px;line-height:36px;font-weight:600;text-align:center;text-decoration:none}`,
  `a.go:hover{background:${T.primaryHover}}`,
  `p.err{margin:0 0 8px;color:${T.dangerText}}`,
  `p.hint{color:${T.textSecondary};font-size:12px;line-height:20px}`,
].join('');

/** 整页：标题转义；body 由调用方拼好（里面要填的字已经转义过）；底下一行「换一种登录方式」回登录门，other 为假时不给 */
export function shell(title: string, body: string, other = true): string {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<title>${esc(title)}</title><style>${CSS}</style></head>`
    + `<body><main><h1>${esc(title)}</h1>${body}${other ? '<p class="hint"><a href="/login">换一种登录方式</a></p>' : ''}</main></body></html>`;
}

/** 只有字的说明页：几句话（在这里转义），加一个回登录页的按钮；回去也没用的，back 给假 */
export function note(title: string, lines: string[], back = true): string {
  return shell(title, lines.map((x) => `<p>${esc(x)}</p>`).join('') + (back ? '<a class="go" href="/login">回到登录页</a>' : ''), false);
}
/** 框里的说明页（/go/<id>/ 打不开台时）：和 note 同一个外壳，按钮去哪由调用方给；top 为真时在整个窗口里打开，不留在框里 */
export function frameNote(title: string, lines: string[], go?: { href: string; text: string; top?: boolean }): string {
  return shell(title, lines.map((x) => `<p>${esc(x)}</p>`).join('') + (go ? `<a class="go" href="${esc(go.href)}"${go.top ? ' target="_top"' : ''}>${esc(go.text)}</a>` : ''), false);
}
/** 框里的说明页的头：不缓存，除了内联样式什么都不放行。不限谁能内嵌：页面里只有字和一个打开页面的链接，没有能被骗着点出后果的东西 */
export const FRAME_NOTE_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
} as const;
/** 说明页的头：不缓存、不许内嵌；除了内联样式什么都不放行，也没有表单可交 */
export const NOTE_HEADERS = {
  'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
} as const;
