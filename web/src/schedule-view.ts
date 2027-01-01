/**
 * 各台机器上设了哪些定时：一行写什么、晚没晚、是不是刚被停下、怎么排、哪几条要提醒他，都在这里，页面（会话页的「定时」、全景）只管画。
 * 多久跑一次的说法照 DSH 自己「自动化任务」里写的来，同一条在两处读到的是同一句；智能体自己写的规则，它那边只说「自定义」，这里说得出来的都说出来。认不出来的只写「自定义」，不猜，也不把原样的写法摆给人看。
 * 时刻都按那台自己的钟算（now 是它答的那一刻几点），这个浏览器的钟快了慢了都不算晚。
 */
import { waited } from './attention-view.ts';
import { clockOf, type Badge, type Marks } from './sessions-view.ts';

/** 多久跑一次。expression：cron 的写法，或者日历规则（分几行） */
export interface Rule { readonly kind: string; readonly seconds?: number; readonly time?: string; readonly zone?: string; readonly days?: readonly number[]; readonly expression?: string }
/** 一条定时（server/src/services/node-schedules.ts）。next_at：下一次该几时跑，过了还没跑的停在那一刻；last_at：上一次真的送出去是几时，last_due：那一次本来该是几时；
 *  updated_at：几时动过，停下、改过、跑过都算；archived：要送进去的那个会话归档了 */
export interface Schedule {
  readonly id: string; readonly title: string; readonly status: 'active' | 'paused' | 'ended'; readonly running?: true; readonly rule: Rule; readonly target: 'session' | 'new_once' | 'new';
  readonly next_at?: number; readonly last_at?: number; readonly last_due?: number; readonly updated_at?: number; readonly session?: string; readonly session_name?: string; readonly archived?: true;
}
/** 一台答的：它那边几点；看得懂的一共几条，没列全的比 schedules 多；unread：另有几条看不懂 */
export interface Timers { readonly now: number; readonly total: number; readonly unread?: number; readonly schedules: readonly Schedule[] }

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const two = (n: number): string => String(n).padStart(2, '0');
const list = (values: readonly (number | string)[]): string => values.join('、');
const dayName = (iso: number): string => '一二三四五六日'[iso - 1];
/** 连着的归成一串 */
const runs = (values: readonly number[]): number[][] => values.reduce<number[][]>((all, v) => { const last = all.at(-1); if (last && last.at(-1)! + 1 === v) last.push(v); else all.push([v]); return all; }, []);
/** 从头到尾隔得一样远的，隔几个；不是的没有 */
const evenly = (values: readonly number[], min: number, max: number): number | undefined => {
  const step = values[1] - values[0];
  return values[0] === min && values.every((v, i) => !i || v - values[i - 1] === step) && values.at(-1)! + step > max ? step : undefined;
};
/** cron 的一格：*、*／几、几、几-几、几-几／几，逗号连着；别的写法那台也不收 */
const field = (text: string, min: number, max: number): number[] | null => {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(?:\*(?:\/(\d+))?|(\d+)(?:-(\d+)(?:\/(\d+))?)?)$/.exec(part);
    if (!m) return null;
    const star = m[2] === undefined, from = star ? min : Number(m[2]), to = star ? max : Number(m[3] ?? m[2]), step = Number(m[1] ?? m[4] ?? 1);
    if (!step || from < min || to > max || from > to) return null;
    for (let n = from; n <= to; n += step) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
};
const weekdays = (cron: readonly number[]): string => list(runs(cron.map((d) => d || 7).sort((a, b) => a - b))
  .map((run) => (run.length > 2 ? `周${dayName(run[0])}至周${dayName(run.at(-1)!)}` : list(run.map((d) => `周${dayName(d)}`)))));
/** 几点跑。everyHour、everyMinute：写明了每小时、每分钟都算的。头一样：自己说得清多久一次，前面不用再写「每天」 */
function clocks(hour: readonly number[], minute: readonly number[], everyHour: boolean, everyMinute: boolean): readonly [boolean, string] {
  const step = evenly(minute, 0, 59) ?? 0, hours = evenly(hour, 0, 23) ?? 0, sharp = minute.length === 1 && !minute[0], every = everyMinute ? 1 : step > 1 ? step : 0;
  const span = hour.length > 1 && hour.at(-1)! - hour[0] === hour.length - 1 ? `${two(hour[0])} 至 ${two(hour.at(-1)!)}` : list(hour.map(two));
  const times = hour.flatMap((h) => minute.map((m) => `${two(h)}:${two(m)}`));
  return everyHour
    ? every === 1 ? [true, '每分钟'] : every ? [true, `每 ${every} 分钟`] : sharp ? [true, '每小时'] : [false, `每小时的第 ${list(minute)} 分钟`]
    : every === 1 ? [false, `${span} 点的每分钟`] : every ? [false, `${span} 点内每 ${every} 分钟`] : sharp && hours > 1 ? [true, `每 ${hours} 小时`]
      : [false, times.length < 7 ? list(times) : `${span} 点的第 ${list(minute)} 分钟`];
}
const monthsText = (month: readonly number[]): string => (month.length % 12 ? `（${list(month.map((m) => `${'一 二 三 四 五 六 七 八 九 十 十一 十二'.split(' ')[m - 1]}月`))}）` : '');
/** 哪几天、几点，连成一句 */
const sayDays = (day: string, months: string, [often, time]: readonly [boolean, string]): string => (often && day === '每天' && !months ? time : `${day}${months} ${time}`);
/** 五格 cron 说成一句话；认不出来的没有 */
function cronText(expression: string): string | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, date, month, week] = parts.map((p, i) => field(p, [0, 0, 1, 1, 0][i], [59, 23, 31, 12, 7][i]));
  if (!minute || !hour || !date || !month || !week) return null;
  const days = [...new Set(week.map((d) => d % 7))].sort((a, b) => a - b), allDates = date.length === 31, allDays = days.length === 7;
  // 几号和周几都写了：哪一格是 * 开头的，两样都要对上；都不是的，对上一样就跑
  const both = /^\*/.test(parts[2]) || /^\*/.test(parts[4]), onDates = `每月 ${list(date)} 日`;
  const day = (both ? allDates && allDays : allDates || allDays) ? '每天' : allDates ? weekdays(days) : allDays ? onDates : `${onDates}${both ? '且' : '或'}${weekdays(days)}`;
  const star = (i: number, all: number[], full: number): boolean => parts[i].startsWith('*') && all.length === full;
  return sayDays(day, monthsText(month), clocks(hour, minute, star(1, hour, 24), star(0, minute, 60)));
}

const ONCE = '仅一次', OWN = '自定义', CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
/** 第几个：倒着数的只认最后一个 */
const nthText = (n: number): string | null => (n === -1 ? '最后一个' : n > 0 && n < 6 ? `第 ${n} 个` : null);
/** 日历规则（DTSTART 一行、RRULE 一行）说成一句话；认不出来的没有。几点几分、周几、几号没写的照头一次那天的；几秒不说 */
function calendarText(text: string, there: (own: string, zone?: string) => string): string | null {
  const start = /^DTSTART(?:;TZID=([^:]+))?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}Z?$/m.exec(text), line = /^RRULE:(.+)$/m.exec(text)?.[1].trim();
  if (!start || !line) return null;
  const [, zone = 'UTC'] = start, [year, month, date, h, m] = start.slice(2).map(Number), by = new Map(line.split(';').map((x) => x.split('=') as [string, string])), of = by.get('FREQ'), n = Number(by.get('INTERVAL') ?? 1);
  if (!Number.isSafeInteger(n) || n < 1 || [...by.keys()].some((k) => !/^(FREQ|INTERVAL|COUNT|UNTIL|WKST|BY(SECOND|MINUTE|HOUR|DAY|MONTHDAY|MONTH|SETPOS))$/.test(k))) return null;
  if (by.get('COUNT') === '1') return ONCE;
  const stops = by.has('COUNT') ? `，共 ${by.get('COUNT')} 次` : by.has('UNTIL') ? untilText(by.get('UNTIL')!, zone) : '';
  if (stops === null) return null;
  if (of === 'MINUTELY' || of === 'HOURLY') return [...by.keys()].some((k) => k.startsWith('BY')) ? null : `每 ${n} ${of === 'HOURLY' ? '小时' : '分钟'}${stops}`;
  const some = (key: string, min: number, max: number, or: readonly number[] = []): readonly number[] | null => {
    const all = by.get(key)?.split(',');
    return !all ? or : all.every((x) => /^[+-]?\d{1,2}$/.test(x) && Number(x) >= min && Number(x) <= max) ? [...new Set(all.map(Number))].sort((x, y) => x - y) : null;
  };
  const hour = some('BYHOUR', 0, 23, [h]), minute = some('BYMINUTE', 0, 59, [m]), months = some('BYMONTH', 1, 12), dates = some('BYMONTHDAY', -1, 31), pos = some('BYSETPOS', -1, 5);
  const days = (by.get('BYDAY')?.split(',') ?? []).map((d) => { const [, nth = 0, code = ''] = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(d) ?? []; return { nth: Number(nth), day: CODES.indexOf(code) + 1 }; });
  if (!hour || !minute || !months || !dates || !pos || dates.includes(0) || pos.length > 1 || pos[0] === 0 || days.some((d) => !d.day) || (n > 1 && months.length)) return null;
  const day = dayText(of, n, { days, dates, months, pos: pos[0], once: hour.length * minute.length === 1, year, month, date });
  return day === null ? null : there(sayDays(day[0], of === 'YEARLY' ? '' : monthsText(months), clocks(hour, minute, hour.length === 24, minute.length === 60)) + day[1], zone) + stops;
}
/** 到哪一刻为止：写的是世界时，照这条定时自己的时区说 */
function untilText(until: string, zone: string): string | null {
  const at = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}Z$/.exec(until)?.slice(1).map(Number);
  try { return at ? `，到 ${new Date(Date.UTC(at[0], at[1] - 1, at[2], at[3], at[4])).toLocaleString('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' })} 为止` : null; } catch { return null; }
}
interface Days { readonly days: readonly { nth: number; day: number }[]; readonly dates: readonly number[]; readonly months: readonly number[]; readonly pos?: number; readonly once: boolean; readonly year: number; readonly month: number; readonly date: number }
/** 哪几天，和跟在时刻后面的一句。once：一天只跑一次 */
function dayText(of: string | undefined, n: number, { days, dates, months, pos, once, year, month, date }: Days): readonly [string, string] | null {
  const plain = days.every((d) => !d.nth), names = (all: readonly { day: number }[]): string => list([...all].sort((x, y) => x.day - y.day).map((d) => dayName(d.day)));
  // 一个周期里只有一次的，挑第几个都一样
  const idle = (size: number): boolean => pos === undefined || (size === 1 && once && Math.abs(pos) === 1);
  if (of === 'DAILY' || of === 'WEEKLY') {
    const on = days.length || of === 'DAILY' ? days : [{ day: new Date(Date.UTC(year, month - 1, date)).getUTCDay() || 7 }];
    if (!plain || dates.length || !idle(of === 'DAILY' ? 1 : on.length) || (of === 'DAILY' && n > 1 && on.length)) return null;
    return [on.length ? `${n === 1 ? '每周' : `每 ${n} 周的周`}${names(on)}` : n === 1 ? '每天' : `每 ${n} 天`, ''];
  }
  if (of === 'YEARLY' && !days.length && pos === undefined && n === 1 && !dates.includes(-1) && (months.length || !dates.length)) return [`每年 ${list(months.length ? months : [month])} 月 ${list(dates.length ? dates : [date])} 日`, ''];
  if (of !== 'MONTHLY') return null;
  const own = n === 1 ? '每月' : `每 ${n} 个月的`, last = dates.includes(-1), named = dates.filter((d) => d > 0);
  if (!days.length) {
    if (last && named.length === 1 && pos === 1 && once) return [`${own} ${named[0]} 日`, '，不足该日则月末'];
    return pos !== undefined ? null : [[named.length || !last ? `${own} ${list(named.length ? named : [date])} 日` : own, last && '最后一天'].filter(Boolean).join(named.length ? '和' : ''), ''];
  }
  if (dates.length) return null;
  if (plain) {
    // 这几个周几里的第几个：只说得清一个周几的，和周一至周五一起的
    const nth = pos !== undefined && once ? nthText(pos) : null, what = days.length === 1 ? `周${dayName(days[0].day)}` : names(days) === '一、二、三、四、五' ? '工作日（周一至周五）' : null;
    return nth && what ? [`${own}${nth}${what}`, ''] : null;
  }
  const each = days.map((d) => { const nth = nthText(d.nth); return nth && `${nth}周${dayName(d.day)}`; });
  return pos === undefined && each.every(Boolean) ? [`${own}${list(each as string[])}`, ''] : null;
}
/** 09:00:00.000 写成 09:00，带秒的留着秒 */
const clockText = (time: string): string => time.replace(/\.\d+$/, '').replace(/^(\d+:\d+):00$/, '$1');
/** 多久跑一次，一句话。here：这个浏览器在哪个时区，那条定时不照这个时区走的，写明是哪个 */
export function ruleText({ kind, seconds = 0, time, zone, days, expression = '' }: Rule, here: string): string {
  const there = (own: string, its = zone): string => (its && its !== here ? `${own}（${its}）` : own);
  if (kind === 'at' || kind === 'after') return ONCE;
  if (kind === 'daily' && time) return there(`每天 ${clockText(time)}`);
  if (kind === 'weekly' && time && days?.length) return there(`每周${list(days.map(dayName))} ${clockText(time)}`);
  if (kind === 'cron') { const own = cronText(expression); return own === null ? OWN : there(own); }
  const unit = ([[86_400, '天'], [3_600, '小时'], [60, '分钟'], [1, '秒']] as const).find(([n]) => seconds % n === 0);
  if (kind === 'every' && seconds && unit) return `每 ${seconds / unit[0]} ${unit[1]}`;
  return calendarText(expression, there) ?? OWN;
}

/** 该跑没跑，晚了多久：过了 15 分钟、也过了它自己的一个周期（一天以上的照一天）才算。正在跑的、送不进去的不算在这里 */
export function lateBy({ status, running, next_at, last_due, archived, target }: Schedule, now: number): number {
  if (status !== 'active' || running || !next_at || (archived && target === 'session')) return 0;
  const late = now - next_at, turn = last_due && last_due < next_at ? next_at - last_due : 0;
  return late > Math.max(15 * MIN, Math.min(turn, DAY)) ? late : 0;
}
/** 刚被停下：两天以内停的。重置会话的那几秒里，那台自己把它停下又放回去，过两分钟还停着的才算 */
export const justPaused = ({ status, updated_at = 0 }: Schedule, now: number): boolean => status === 'paused' && now - updated_at < 2 * DAY && now - updated_at > 2 * MIN;
/** 在用、可是送不到：那个会话归档了，那台不会替他打开 */
export const shutOut = ({ status, archived, target }: Schedule): boolean => status === 'active' && !!archived && target === 'session';

/** 一台读到的。timers 没有的还没读到；problem：本来就看不到，或者这一次没读成（timers 还是上次的），写着为什么；at：几时读到的，照这个浏览器的钟 */
export interface Timed { readonly node: string; readonly where: string; readonly timers?: Timers; readonly at?: number; readonly problem?: string }
/** 一条记在他名下的号：点过「知道了」的照它认 */
const keyOf = (of: Timed, s: Schedule): string => `timer ${of.node} ${s.id}`;
/** 要提醒他的只有两种：该跑没跑（late）、刚被停下（paused）。at：该跑的那一刻、停下的那一刻 */
export interface Notice { readonly key: string; readonly of: Timed; readonly s: Schedule; readonly kind: 'late' | 'paused'; readonly at: number }
const noticeOf = (s: Schedule, now: number): Pick<Notice, 'kind' | 'at'> | null => (lateBy(s, now) ? { kind: 'late', at: s.next_at! } : justPaused(s, now) ? { kind: 'paused', at: s.updated_at! } : null);
/** 一件只提醒一次：同一次该跑的、同一回停下的，点过「知道了」就不再说；下一次又晚了、又停了，是另一件 */
export const noticesOf = (all: readonly Timed[], seen: Marks['seen']): Notice[] => all.flatMap((of) => (of.timers?.schedules ?? []).flatMap((s): Notice[] => {
  const it = noticeOf(s, of.timers!.now), key = keyOf(of, s);
  return it && (seen[key] ?? 0) < it.at ? [{ key, of, s, ...it }] : [];
})).sort((a, b) => Number(a.kind === 'paused') - Number(b.kind === 'paused') || b.at - a.at);
/** 「知道了」：记到这会儿。那台的钟快一点的，记到它写的那一刻 */
export const noted = ({ key, at }: Notice, now = Date.now()): Record<string, number> => ({ [key]: Math.max(now, at) });

/** 一行：标题旁的签，底下的两行。照它自己平常那样跑着的没有签 */
export interface TimerLine { readonly sign?: Badge; readonly when: string; readonly into: string }
/** fresh：还没点过「知道了」的，签才上色 */
export function timerLine(s: Schedule, now: number, here: string, fresh = false): TimerLine {
  const late = lateBy(s, now), next = s.next_at ? clockOf(s.next_at, now) : '', last = s.last_at ? clockOf(s.last_at, now) : '';
  const sign: Badge | undefined = s.running ? { text: '在跑', tone: 'working', state: 'working' } : late ? { text: `晚了 ${waited(new Date(now - late).toISOString(), now)}`, tone: 'broken', state: 'stopped' }
    : shutOut(s) ? { text: '送不到', tone: 'broken', state: 'stopped' } : s.status === 'paused' ? { text: '已暂停', tone: fresh ? 'waiting' : 'plain', state: 'other' } : s.status === 'ended' ? { text: '已结束', tone: 'plain', state: 'other' } : undefined;
  const goes = s.status === 'paused' ? (s.updated_at ? `${clockOf(s.updated_at, now)} 停的或改的，谁停的没有记录` : '几时停的、谁停的，都没有记录') : s.running || !next ? '' : late ? `该在 ${next} 跑` : `下次 ${next}`;
  // 清单照下次几点排，这一句就摆在最前头
  return { sign, when: [goes, ruleText(s.rule, here), last && `上次 ${last}`].filter(Boolean).join(' · '),
    into: s.target === 'new' ? '每次新开一个会话' : s.session_name ? `送进 ${s.session_name}${s.archived ? '，它已经归档了' : ''}` : s.target === 'new_once' && !s.session ? '头一次跑的时候新开一个会话，以后都送进那一个' : '送进哪个会话，那台没说' };
}
/** 一条，和它在哪一台 */
export interface Timer { readonly of: Timed; readonly s: Schedule }
/** 一台收成的一行，照那台全部的算。on、shut：几条在用、几条到点也送不到；停着的、已结束的，照几时动过，新的在前 */
export interface Place { readonly of: Timed; readonly on: number; readonly shut: number; readonly paused: readonly Schedule[]; readonly ended: readonly Schedule[] }
/** 几台的合在一起怎么摆。up：已经摆在「要看一眼」里的，在用的里头不再摆一遍；每台那一行说的是那台一共有几条，不减。
 *  shut：到点也送不到的；on：在用的，先是晚了的、正在跑的，别的照下次几点，近的在前；places：每台一行，停着的、已结束的收在里头 */
export function laidOut(all: readonly Timed[], up: ReadonlySet<string>): { shut: readonly Timer[]; on: readonly Timer[]; places: readonly Place[] } {
  const active = all.flatMap((of) => (of.timers?.schedules ?? []).filter((s) => s.status === 'active' && !up.has(keyOf(of, s))).map((s): Timer => ({ of, s })));
  const first = ({ of, s }: Timer) => (lateBy(s, of.timers!.now) ? 0 : s.running ? 1 : 2), next = ({ s }: Timer) => s.next_at ?? Number.MAX_SAFE_INTEGER;
  return {
    shut: active.filter(({ s }) => shutOut(s)).sort((a, b) => next(a) - next(b)), on: active.filter(({ s }) => !shutOut(s)).sort((a, b) => first(a) - first(b) || next(a) - next(b)),
    places: all.map((of): Place => {
      const list = of.timers?.schedules ?? [], kept = (status: Schedule['status']) => list.filter((s) => s.status === status).sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
      return { of, on: list.filter((s) => s.status === 'active' && !shutOut(s)).length, shut: list.filter(shutOut).length, paused: kept('paused'), ended: kept('ended') };
    }),
  };
}
