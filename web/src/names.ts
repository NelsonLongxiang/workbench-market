/** 把席位句柄换成名册里的名字（GET /api/a2a/teams）的纯函数（不碰 React，单测由 Node 直接加载；引别的纯函数文件时写全 .ts 后缀）。
 *  名字只当显示用，查不到就退回显示句柄。事项上带着的线、阶段代号哪里都不显示：名字原来从生命周期取，那边清退了（属主 2026-12-21）。 */

// 席位名字的两件（去句柄后缀、名册拍平）只在 people.ts 一处
import { cleanSeatName, rosterNames } from './people.ts';
export { cleanSeatName, rosterNames };

/** 事项上的席位只有句柄时，补上名册里的名字，写成服务端「名字 · 句柄」的样子（页面再按各自的规则显示）；
 *  已经带名字的、名册里查不到的原样返回 */
export function withRoster(seat: string, roster: Record<string, string>): string {
  const s = (seat || '').trim();
  if (!s || s.includes(' · ')) return s;
  return roster[s] ? `${roster[s]} · ${s}` : s;
}
