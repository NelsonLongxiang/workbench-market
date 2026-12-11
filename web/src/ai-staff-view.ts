/** 驾驶舱右栏「AI 员工」的纯函数（scripts/ai-staff-ui-unit.mjs 直接测）。
 *  数据：GET /api/teams/mine 的 members（分给我的成员）；负责人另从 GET /api/teams 里挑出自己负责的团队的成员。
 *  卡上写「手上在办 N 件」——那是这个成员一共多忙（active_items 按席位数），不叫「你的」；
 *  点进去是事项列表「我的 AI 员工手上的」视角按这个席位筛，那里只算你交给它的（协调裁定 2026-11-12）。 */

import type { SeatTarget } from './seat-session';

export type StaffCard = { key: string; seat: string; seat_id: string; name: string; team: string; online: boolean; active: number | null; queued: number; initial: string; assistant: boolean;
  /** 能直接点开对话时给席位会话的定位；只有本人的助理有 */
  talk?: SeatTarget };
export type LedTeam = { key: string; name: string; members: StaffCard[] };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 名字自带的「 (0a1b2c3d)」句柄后缀去掉（同 people.ts / names.ts 的写法） */
const clean = (name: string): string => name.replace(/\s*[（(][0-9a-f]{6,}[)）]\s*$/i, '').trim();
/** 团队显示名：画布团队（<区>/canvas/<名字>）写名字，别的照原样；服务端给了名字就用它 */
const teamName = (team: string, given = ''): string => given.trim() || (/^[^/]+\/canvas\/(.+)$/.exec(team)?.[1] ?? team);

/** 一个成员 → 卡。没名字用句柄；头像是名字的第一个字 */
export function staffCard(m: unknown, team = '', given = ''): StaffCard | null {
  const o = obj(m);
  if (!o || !str(o.seat)) return null;
  const seat = str(o.seat);
  const name = clean(str(o.name)) || seat;
  const active = rosterCount(o.active_items);
  const queued = rosterCount(o.queued) ?? 0;
  return { key: `${seat}#${str(o.seat_id)}`, seat, seat_id: str(o.seat_id), name, team: teamName(str(o.team) || team, str(o.team_name) || given), online: o.online === true, active, queued, initial: Array.from(name)[0] ?? '?', assistant: o.assistant === true };
}

/** 分给我的成员（/api/teams/mine 的 members）；已标为本人助理的排前面，其余保持原顺序 */
export function myStaff(mine: unknown): StaffCard[] {
  return list(obj(mine)?.members)
    .map((m) => {
      const c = staffCard(m);
      if (!c?.assistant) return c;
      // team 用原名（不是显示名）：服务端按它认席位
      const target = { host: str(obj(m)?.host), team: str(obj(m)?.team), seat: c.seat, seat_id: c.seat_id };
      return target.host && target.team ? { ...c, talk: target } : c;
    })
    .filter((c): c is StaffCard => !!c)
    .sort((a, b) => Number(b.assistant) - Number(a.assistant));
}

/** 我负责的团队和它们的成员：/api/teams 里 leads 有我（principal）的团队；分给我的成员在上面那组已经有了，这里不再重复；不显示他人的助理标记 */
export function ledTeams(teams: unknown, me: string, mineKeys: Set<string> = new Set()): LedTeam[] {
  if (!me) return [];
  const out: LedTeam[] = [];
  for (const d of list(obj(teams)?.departments)) {
    for (const t of list(obj(d)?.teams)) {
      const o = obj(t);
      if (!o || !list(o.leads).some((l) => str(obj(l)?.principal) === me)) continue;
      const team = str(o.team);
      const members = list(o.members)
        .map((m) => staffCard(m, team, str(o.name)))
        .filter((c): c is StaffCard => !!c && !mineKeys.has(c.key))
        .map((c) => (c.assistant ? { ...c, assistant: false } : c));
      out.push({ key: `${str(o.host)}/${team}`, name: teamName(team, str(o.name)), members });
    }
  }
  return out;
}

/** 0 是节点明确上报；缺字段的旧应答保持未知。 */
export const rosterCount = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export const busyText = (active: number | null): string => active === null ? '在办数未上报' : active > 0 ? `手上在办 ${active} 件` : '手上没有在办的';
export const sessionLoadedText = (online: boolean): string => online ? '会话已在宿主加载' : '会话未在宿主加载';

/** 点卡去哪：事项列表「我的 AI 员工手上的」视角，按席位筛（有 seat_id 用它，没有用句柄） */
export function staffLink(c: Pick<StaffCard, 'seat' | 'seat_id'>): string {
  return `/work-items?${new URLSearchParams({ view: 'seats', seat: c.seat_id || c.seat })}`;
}
