/**
 * 「关注」条目上的显示名（汇总那一层统一补，不在各来源里各写一遍）：waiting_for_name、creator_name。
 *
 * 口径和关系提议列表的显示名一致，页面不露主体键：
 *   · 人（user:…，席位提问前面带 receiver: 的去掉前缀再认）：只给这个看的人本来就看得到的人的名字——
 *     管理员（口令、管理员登录）和本机命令行、本人、管理层（全公司的业务都看得到），以及和这个人对同一个领域（没撤的）都有生效授予的；
 *     部门清退（属主 2026-12-21，docs/domains-step1.md 第六节）后不再看部门成员表；
 *     别的给 null，页面退化成「一位同事」。停用的、不是人的、不存在的也给 null。
 *   · MCP 会话（mcp:<名字>）：类型加名字，名字就是键里本来有的，不多给信息。
 *   · 席位、对端、节点、来源方这些别的键：null，不给内部键以外的新信息。
 */
import { svc } from './context.ts';
import type { PrincipalService } from './services/principal.ts';
import type { AreaService } from './services/area.ts';
import type { GrantService } from './services/grant.ts';

/** 看的人：管理员（含本机命令行）、认出来的主体（没有为 null） */
export type NameViewer = { admin: boolean; principal: string | null };

/** 给一个看的人做一个取名函数：同一次汇总里，看的人的领域、是不是管理层只查一次 */
export function nameResolver(viewer: NameViewer): (key: string | null | undefined) => string | null {
  const principals = svc<PrincipalService>('principals'), areas = svc<AreaService>('areas'), grants = svc<GrantService>('grants');
  const wide = viewer.admin || (!!viewer.principal && grants.isBusinessSide(viewer.principal));
  // 领域撤了，这个组织就收了：撤了的领域上的授予不算同在一个领域
  const liveAreas = (principal: string): string[] => grants.areasOf(principal).filter((id) => { const a = areas.get(id); return !!a && a.status !== 'retired'; });
  const mine = new Set(viewer.principal ? liveAreas(viewer.principal) : []);
  const cache = new Map<string, string | null>();
  const person = (id: string): string | null => {
    const p = principals.get(id) as { kind?: string; status?: string; display_name?: string } | null;
    if (!p || p.kind !== 'person' || p.status !== 'active') return null;
    const sees = wide || id === viewer.principal || (mine.size > 0 && liveAreas(id).some((a) => mine.has(a)));
    return sees && p.display_name?.trim() ? p.display_name.trim() : null;
  };
  return (key) => {
    if (!key) return null;
    if (cache.has(key)) return cache.get(key)!;
    const k = key.startsWith('receiver:') ? key.slice('receiver:'.length) : key;
    const name = k.startsWith('user:') ? person(k) : k.startsWith('mcp:') && k.length > 4 ? `MCP 会话 ${k.slice(4)}` : null;
    cache.set(key, name);
    return name;
  };
}
