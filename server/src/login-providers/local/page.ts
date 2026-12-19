/**
 * 账号密码登录方式的页面外壳（#1588 用色照模板）：和登录门（/login）同一套样式——白卡片居中，主色按钮，输入框 36px 高。
 *
 * 登录方式的页面由 routes/login-flows.ts 发出，CSP 只放行内联样式（style-src 'unsafe-inline'），引不了站内的令牌样式表，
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
  'label{display:block;margin:12px 0 4px}',
  `input{box-sizing:border-box;width:100%;height:36px;padding:0 12px;border:1px solid ${T.borderStrong};border-radius:${T.radiusMd};font:inherit;font-size:13px;color:${T.text};background:${T.surface}}`,
  `input:focus{outline:2px solid ${T.primary};outline-offset:-1px}`,
  `button{margin-top:20px;width:100%;height:36px;border:0;border-radius:${T.radiusMd};background:${T.primary};color:${T.onPrimary};font:inherit;font-size:13px;font-weight:600;cursor:pointer}`,
  `button:hover{background:${T.primaryHover}}`,
  `p.err{margin:0 0 8px;color:${T.dangerText}}`,
  `p.hint{color:${T.textSecondary};font-size:12px;line-height:20px}`,
  `a{color:${T.primary}}`,
].join('');

/** 整页：标题转义；body 由调用方拼好（里面要填的字已经转义过）；底下一行「换一种登录方式」回登录门 */
export function shell(title: string, body: string): string {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<title>${esc(title)}</title><style>${CSS}</style></head>`
    + `<body><main><h1>${esc(title)}</h1>${body}<p class="hint"><a href="/login">换一种登录方式</a></p></main></body></html>`;
}
