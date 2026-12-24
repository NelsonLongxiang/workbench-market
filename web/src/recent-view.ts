/** 全景的「接着用」：这个人在这个浏览器里开过哪些台，点一下回到原处。只存在本机浏览器里，服务端不记；
 *  按登录的人分：退出登录就清掉；没退出、换了一个人，上一个人的不显示，他一打开什么就整份换掉。这里只有纯函数，读写在 components/Recent.tsx。 */

import type { BenchEntry } from './api';
import { toViewPath } from './bench-page-view.ts';

export interface RecentItem {
  /** 站内地址：/use/<台>，停在某一份视图上的带视图 */
  path: string;
  name: string;
  /** 停在哪一份视图；只有一份视图的台、嵌进来的应用是空串 */
  view: string;
  at: number;
}

export const RECENT_KEY = 'wm.recent';
/** 全景首屏放得下的个数：最近那一个放大，下面六个；再早的不留。有事等着拍板时只列前三个 */
export const RECENT_MAX = 7;
export const RECENT_BESIDE = 3;

/** 存的东西要拿来当链接：只认「打开一个台」这一种地址，别的一律不收 */
const USE_PATH = /^\/use\/([^/?#\s]+)(?:\/[^/?#\s]+)?$/;
const benchOf = (path: string): string => USE_PATH.exec(path)?.[1] ?? '';

/** 读出来的那一段：不是这个人的、读不懂的，都当没有 */
export function parseRecent(raw: string | null, who: string): RecentItem[] {
  if (!raw || !who) return [];
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return []; }
  const { who: owner, list } = (d ?? {}) as { who?: unknown; list?: unknown };
  if (owner !== who || !Array.isArray(list)) return [];
  return list.filter((x): x is RecentItem => !!x && typeof x === 'object'
    && typeof x.path === 'string' && benchOf(x.path) !== '' && typeof x.name === 'string' && x.name.trim() !== ''
    && typeof x.view === 'string' && Number.isFinite(x.at)).slice(0, RECENT_MAX);
}

/** 视图台：停在默认那一份只记台；停在别的视图连视图一起记，下次回到原处。台对应着卡片就用卡片编号，免得同一个台记成两条 */
export function recentOfView(entry: BenchEntry, cardId: string, view: string): { path: string; label: string; view: string } {
  const id = String(entry.bench.workbench_id ?? cardId), label = entry.bench.title;
  const at = view === entry.default_view || view === 'reports' ? undefined : entry.views.find((x) => x.key === view);
  return at ? { path: toViewPath(entry, id, view, {}), label, view: at.title } : { path: `/use/${encodeURIComponent(id)}`, label, view: '' };
}

export const recentText = (who: string, list: RecentItem[]): string => JSON.stringify({ who, list });

/** 刚打开的排最前；同一个台只留最后停的那一份视图 */
export function withRecent(list: RecentItem[], item: RecentItem): RecentItem[] {
  return [item, ...withoutRecent(list, item.path)].slice(0, RECENT_MAX);
}

/** 台不在了、不让看了：从里面拿掉，免得下次又点到一个打不开的 */
export function withoutRecent(list: RecentItem[], path: string): RecentItem[] {
  return list.filter((x) => benchOf(x.path) !== benchOf(path));
}
