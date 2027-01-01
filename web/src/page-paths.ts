/** 站内页面路径（不碰 React、不引别的文件，scripts/page-paths-unit.mjs 直接测，并核对和 web/src/App.tsx 的路由一致）。
 *  服务端给的条目链接（「关注」的 link）不一定指着站内的页面：有的是接口地址（/api/…），有的指着已经没有的页面。
 *  卡片上只把站内真有的页面做成链接，别的一律不显示，免得点出一个空白页或一段 JSON。 */

/** App.tsx 里路由的首段（「/」本身另算）。加删页面时跟着改，单测会对 */
export const PAGE_SEGMENTS: readonly string[] = ['accept-handoff', 'access', 'areas', 'attention', 'bench-datasets', 'bench-mcp', 'cockpit', 'dev', 'knowledge', 'knowledge-tree', 'market', 'mcp-gateways', 'rooms', 'sessions', 'settings', 'sops', 'team', 'types', 'use', 'vault', 'work-items'];

/** 是站内页面就原样返回，不是就返回 null：要以单个「/」开头、不是 /api/、首段在路由表里（「/」本身也算） */
export function pageLink(link: unknown): string | null {
  if (typeof link !== 'string' || !link.startsWith('/') || link.startsWith('//') || /[\\\u0000-\u001f]/.test(link)) return null;
  const seg = link.slice(1).split(/[/?#]/)[0];
  if (seg === '') return link;
  if (seg === 'api') return null;
  return PAGE_SEGMENTS.includes(seg) ? link : null;
}

/** 这个地址是哪一页：只给固定的页名（首段，「/」叫 home），后面的编号、参数都不带；扩展自己的页认不出，不给 */
export function pageKind(pathname: string): string | undefined {
  const seg = pathname.split('/')[1];
  return !seg ? 'home' : PAGE_SEGMENTS.includes(seg) ? seg : undefined;
}

/** 条目没给可用的链接时去哪办：按来源给缺省的站内页面；实在没有页面的写一句去哪办。认不出的来源返回空 */
const FALLBACK: Record<string, { link?: string; text?: string }> = {
  'relation-proposals': { link: '/team' },
  'team-health': { link: '/team' },
  'principal-pending': { link: '/access', text: '到「谁能做什么」里处理这个外部账号' },
  'a2a-peers': { text: '管理员在 A2A 对端的设置里核对新公钥的指纹后确认' },
  'change-requests': { link: '/market' },
  'mcp-access': { link: '/mcp-gateways?tab=requests' },
};
export function fallbackPlace(source: string): { link: string; text: string } {
  const f = Object.hasOwn(FALLBACK, source) ? FALLBACK[source] : {};
  const link = f.link ? pageLink(f.link) : null;
  return { link: link ?? '', text: f.text ?? '' };
}

/** 删掉的页面，旧链接、书签来了去哪：不落到兜底的首页，跳到现在管这件事的地方。键是旧地址的首段 */
export const RETIRED_REDIRECTS: Readonly<Record<string, string>> = {
  skills: '/market?k=技能', // 2026-11-14 上一版的「技能市场」总表删了（属主：demo，没有用于生产）；技能在市场的「技能」分类里，一个技能一页
  'owner-pending': '/', // #1094 待属主看板退役：待答复的事已汇进全景的「等你拍板」，旧链接跳回全景
  lifecycle: '/', // 生命周期全景清退（属主 12-21：生产上没有在走的产品、数据源都已过期）：旧链接跳回全景
};
/** 已清退、扩展也不再挂的页面（键是首段）：部署的私有扩展还带着这些路径的路由或菜单时一律不挂、不进侧栏，旧链接照上表跳走。
 *  生命周期全景属主 2026-12-21 清退：页面与数据来自私有扩展，扩展从部署里撤掉之前也不再出现 */
export const RETIRED_EXTENSION_PATHS: ReadonlySet<string> = new Set(['lifecycle']);
export const retiredExtensionPath = (path: string): boolean => RETIRED_EXTENSION_PATHS.has(String(path ?? '').trim().replace(/^\/+/, '').split(/[/?#]/)[0]);
/** 一个地址是不是删掉的页面：是就给新去处，不是给 null */
export function retiredRedirect(pathname: string): string | null {
  const seg = pathname.replace(/^\/+/, '').split(/[/?#]/)[0];
  return Object.hasOwn(RETIRED_REDIRECTS, seg) ? RETIRED_REDIRECTS[seg] : null;
}
