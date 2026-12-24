/** 「给智能体用」（SOP 的 A2A 人工绑定）的纯函数：名册拍成下拉里的选项、一条绑定给了谁、能做到哪一步。
 *  不碰 React（scripts/sop-binding-unit.mjs 直接测）。句柄（<区>/<编号>）不写在页面的字上。 */
import { cleanSeatName, teamLabel } from './people.ts';

export interface SopBinding { id: number; agent_node: string; direction: string; mode: string; notify_url?: string; remote_api_key?: string; revoked_at: string; created_at: string }
export type BindMode = 'read' | 'run';
export type NodeOption = { value: string; label: string };

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 名册（GET /api/a2a/teams）→ 下拉的两组：整个团队、单个智能体。绑定只认句柄，不分机器：同一个句柄只留一项；
 *  没有名字的席位不列（选了也不知道是谁）。given：已经给过、还有效的句柄，不再列 */
export function nodeOptions(teams: unknown, given: readonly string[] = []): { label: string; options: NodeOption[] }[] {
  const skip = new Set(given), team = new Map<string, string>(), seat = new Map<string, string>();
  for (const t of Array.isArray(teams) ? teams : []) {
    const o = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    // 画布队没给名字时取地址里的那一段；进程团队（<区>/<编号>）没有名字，也不当成「整个团队」
    const h = str(o.team), canvas = /^[^/]+\/canvas\/[^/]+$/.test(h), name = str(o.name) || (canvas ? teamLabel(h) : '');
    if (canvas && !skip.has(h)) team.set(h, name);
    for (const s of Array.isArray(o.seats) ? o.seats : []) {
      const x = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
      const id = str(x.seat), n = cleanSeatName(str(x.name));
      if (id && n && !skip.has(id) && !seat.has(id)) seat.set(id, name ? `${n}（${name}）` : n);
    }
  }
  const list = (m: Map<string, string>) => [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  return [{ label: '整个团队', options: list(team) }, { label: '单个智能体', options: list(seat) }].filter((g) => g.options.length > 0);
}

/** 给了谁：画布团队写团队名；席位查名册，查不到写「一位 AI 员工」 */
export function boundTo(node: string, roster: Record<string, string>): string {
  if (/^[^/]+\/canvas\//.test(node)) return teamLabel(node);
  return roster[node] || '一位 AI 员工';
}

/** 能做到哪一步。admits：它能把这条流程叫起来，只看还是可以执行看 mode；notify：执行交上来以后通知它；both：两样都有 */
export function boundText(b: Pick<SopBinding, 'direction' | 'mode'>): string {
  const call = b.mode === 'run' ? '能执行' : '只能看';
  return b.direction === 'notify' ? '交上来以后通知它' : b.direction === 'both' ? `${call}，交上来以后通知它` : call;
}
