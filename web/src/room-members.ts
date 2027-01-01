/**
 * 房里的一位智能体写成什么：名单上有他（A2A-NET 说的），再对到「会话」页清单上的那一行，此刻怎样和那一页写的一样。
 * 对不上的写明为什么先说不了、几时就好。不碰 React，scripts/rooms-unit.mjs 直接测。
 */
import type { Halt, Member } from './room-view.ts';
import type { Listed } from './rooms-api.ts';
import { lineOf, type Line } from './session-line.ts';
import { fromWeb, isClosed, muteText, needsOf, sessionParams, unheard, type NodeRow, type Row } from './sessions-view.ts';

/** 没对上清单的：签上写什么、为什么说不了 */
const blank = ({ name, harness }: Listed, sign: string): Line => ({ name, harness, where: '', place: '', watched: false, part: 'idle', state: 'idle', sign, tone: 'plain', words: '', rest: '', count: '', offers: false });
/** 停在半路：弹着题、等他批的，到它的会话页去答；别的写为什么 */
function haltOf(row: Row, line: Line, now: number): Halt | undefined {
  if (needsOf(row, now).some((need) => need.stops)) return { text: '停着等你答', box: true };
  return row.state === 'stopped' ? { text: ['停在半路', line.words.split(' · ')[0]].filter(Boolean).join('：') } : undefined;
}

/** row：清单上对到的那一行；node：那一行是哪台报的；all：各台的清单都读到了没有 */
export function memberOf(it: Listed & { readonly full?: string }, row: Row | undefined, node: NodeRow | undefined, all: boolean, now = Date.now()): Member {
  const who = { kind: 'agent' as const, id: it.id, name: it.name, harness: it.harness, ...(it.full ? { full: it.full } : {}) }, base = { who, ...(it.lead ? { lead: true as const } : {}), busy: false, can: false };
  if (!row) {
    if (it.session && !all) return { ...base, line: blank(it, '正在看'), no: '正在看它在哪台上。' };
    const dsh = it.harness === 'dsh';
    return { ...base, line: blank(it, it.live ? dsh || it.session ? '没找到' : '还没报上来' : '不在线'), no: dsh || it.session ? '哪台的清单上都没有它，先说不了。' : '那台换上新版就能说。', ...(dsh || it.session ? {} : { mute: true as const }) };
  }
  const line = lineOf(row, { marks: { since: now, seen: {}, pins: [] }, now }), silent = !!unheard(row), halt = haltOf(row, line, now), busy = row.state === 'working' && !silent;
  // 断了的没写能不能说：说了先记在这里，连上了再送
  const can = !!node?.voice && !isClosed(row) && (row.can.includes('say') || row.state === 'lost');
  return {
    ...base, line, busy, ...(row.state === 'idle' || (row.state === 'stopped' && row.why === 'error') ? { rests: true as const } : {}), can, ...(can ? {} : { no: node?.voice ? muteText(row, true) : '那台还没开通「你本人的话」，在这里先说不了。' }),
    home: { node: row.node, session: row.id, to: `/sessions?${new URLSearchParams(sessionParams(row))}`, ...(fromWeb(row) ? { web: true as const } : {}) }, ...(halt && !silent ? { halt } : {}),
  };
}
