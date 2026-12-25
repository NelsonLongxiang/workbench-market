/** #1099 数据视图和报告页的块锚点、本页目录：纯函数，不碰 React、不碰 DOM，Node 直接加载做单测。 */

/** 一页超过这么多块才出目录 */
export const TOC_MIN_BLOCKS = 3;
export interface TocEntry { key: string; title: string; level: number }

/** 数据视图的块键：json-render 元素的 key（jr/to-spec.ts 里的 b<序号>） */
export const blockAnchor = (index: number): string => `b${index}`;

/** 数据视图的目录：有标题的块按次序进目录（没标题的不进，默认隐藏的 report_only 块不进）；整页不超过 TOC_MIN_BLOCKS 块不出目录（空数组） */
export function viewTocEntries(blocks: readonly { type?: unknown; title?: unknown; report_only?: unknown }[] | null | undefined, showReportOnly = false): TocEntry[] {
  const list = Array.isArray(blocks) ? blocks : [];
  const visibleCount = list.filter((b) => showReportOnly || b?.report_only !== true).length;
  if (visibleCount <= TOC_MIN_BLOCKS) return [];
  return list.flatMap((b, i) => ((showReportOnly || b?.report_only !== true) && typeof b?.title === 'string' && b.title.trim() ? [{ key: blockAnchor(i), title: b.title.trim(), level: 1 }] : []));
}

/** 冻结正文的位置在报告生命周期内稳定。报告号和位置组成页面锚点，业务 ID 仍用于 data-node。 */
export function reportSectionAnchor(report: number, path: readonly number[]): string {
  return `report-section-${report}-${path.join('-')}`;
}

type RNode = { type?: unknown; title?: unknown; children?: unknown };
/** 报告的目录：章节（有标题的 section）按出现次序，层级跟着嵌套；章节不超过 TOC_MIN_BLOCKS 个不出目录 */
export function reportTocEntries(nodes: unknown, report: number): TocEntry[] {
  const out: TocEntry[] = [];
  const walk = (ns: unknown, level: number, parent: readonly number[]) => {
    if (!Array.isArray(ns)) return;
    (ns as RNode[]).forEach((n, index) => {
      if (!n || typeof n !== 'object') return;
      const path = [...parent, index];
      if (n.type === 'section') {
        if (typeof n.title === 'string' && n.title.trim()) out.push({ key: reportSectionAnchor(report, path), title: n.title.trim(), level });
        walk(n.children, level + 1, path);
      } else if (n.type === 'grid') walk(n.children, level, path);
    });
  };
  walk(nodes, 1, []);
  return out.length > TOC_MIN_BLOCKS ? out : [];
}

/** 地址里的 #<块键>：解码后只认字母、数字、下划线、点、冒号、短横线，至多 80 个；别的（空、坏编码、别的字符）是 null */
export function anchorFromHash(hash: string | null | undefined): string | null {
  const raw = String(hash ?? '').replace(/^#/, '');
  if (!raw) return null;
  let key: string;
  try { key = decodeURIComponent(raw); } catch { return null; }
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(key) ? key : null;
}

/** 本块链接：当前地址（保留视图和筛选），换掉原来的 #，接上这一块 */
export function anchorUrl(origin: string, pathname: string, search: string, key: string): string {
  return `${origin}${pathname}${search}#${encodeURIComponent(key)}`;
}

/** 滚动时高亮哪一条：地址里 # 指着的那块还在看得见的地方（上沿在 0～viewport 之间）就是它——刚跳过去的块靠近页底、滚不到顶时不被「滚到底」抢走；
 *  否则是上沿到了滚动区上沿以下 threshold 像素以内的最后一条，并排的几块算最前面那块；滚到底了就是最后一条；一条都没到是第一条 */
export function activeTocKey(tops: readonly { key: string; top: number }[], threshold: number, atBottom: boolean, viewport = 0, preferred: string | null = null): string | null {
  if (!tops.length) return null;
  const p = preferred ? tops.find((t) => t.key === preferred) : undefined;
  if (p && p.top >= -2 && p.top < viewport) return p.key;
  if (atBottom) return tops[tops.length - 1].key;
  let cur = tops[0];
  for (const t of tops) if (t.top <= threshold && t.top > cur.top + 1) cur = t;
  return cur.key;
}

/** 「回到顶部」：滚过一屏才出现 */
export const showBackToTop = (scrollTop: number, viewport: number): boolean => viewport > 0 && scrollTop > viewport;
