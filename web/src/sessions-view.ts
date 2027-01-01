/**
 * 「会话」页的判断都在这里，页面只管画：清单怎么分、怎么排、怎么找，窗口里一句话是谁说的。
 * 清单一行的样子由服务端给（server/src/services/node-sessions.ts 的 rowOf）；没见过的状态、原因、harness 原样写出来。
 */
import { indexedReport, REPORT_SOURCES } from '../../server/src/session-sources.ts';
import { besidesTask, nextOf, taskIn, type Task } from '../../server/src/task-lines.ts';
import { waited } from './attention-view.ts';
import { findText, findWords, hasWords } from './bench-blocks/blocks-view.ts';
import { choiceText, leftText, offeredIn, type Choice, type Keyed, type Option, type Question } from './choice-view.ts';
import { askIn, asksToGoOn, DONE, haveOwn, isIt, matterOf, mattersIn, quietOf, repliesTo, troubled, type Ask, type Quiet, type Reply } from './closing-view.ts';
import { permitLine, type Permit } from './permit-view.ts';
import type { SessionEvent } from './seat-session.ts';
import type { MachineStat, SessionMemory } from './machine-panel-view.ts';

/** 一个会话的目标走到哪：在转（active），或者停着（stopped）、为什么停；转了几轮、最多几轮。
 *  pickup：模型断了、那台重启过停下的，宿主自己接（0.8.32 起）：接过几次、最近一次几时、下一次几时；over 是不再自己接；why 是那台重启停下的，或者（还在转的）它自己歇一会儿 */
export interface Goal { id?: string; state: string; why?: string; rounds: number; maxRounds: number; pickup?: { times: number; at?: number; next?: number; over?: boolean; why?: string } }
/** 会话「帮我盯」最近一次替属主加轮记录 */
export interface SessionWatchRoundAdd {
  by: string;
  at: number;
  rounds: number;
  achievement: string;
  achievement_seq: number;
  day_seq: number;
  day_key: string;
  today: boolean;
  state: 'sent' | 'unknown';
  result: string;
}
/** 会话「帮我盯」状态：只给开着的会话（未开不带 watch 字段） */
export interface SessionWatch {
  enabled: true;
  enabled_by: string;
  enabled_at: number;
  last_checked_by?: string;
  last_checked_at?: number;
  last_action?: string;
  next_check_at?: number;
  last_said_by?: string;
  last_said_at?: number;
  rounds_added_today?: number;
  rounds_daily_limit?: number;
  last_round_add?: SessionWatchRoundAdd;
}
export interface SessionRow {
  id: string; name: string; harness: string; state: string;
  /** 在这里能对它办的：翻看（read）、说一句（say）、停下这一轮（stop）、看它写的文件（files）、改名（rename）、撤回排着的话（recall）、立长期目标（goal）、换别的电脑上那个窗口的模型（model）、动「让一个智能体对它说话」的开关（lets）。别的电脑上的还写着，说的话能插进手上这一轮（steer）、能排到这一轮完（queue） */
  can: readonly string[];
  /** 插不了话（steer）、停不下来（stop）、撤不回（recall）、换不了模型（model）、动不了开关（lets）的，为什么：那台给的代号 */
  cannot?: { steer?: string; stop?: string; recall?: string; model?: string; lets?: string };
  /** 节点只按编号取正文，跨机器重号时只能展示摘要。 */
  ambiguous?: boolean;
  /** until：额度用完停下的（limit），几时恢复。那一家说了才有 */
  why?: string; until?: number;
  /** 它的窗口里弹着一个让不让做的框，十分钟没人点的：几时弹出来的（A2A-NET 0.8.48 起）。弹框的可能是它后台的帮手，它自己还在干活 */
  dialog_since?: number;
  /** 窗口关掉了的（mute 是 exited）：几时关的。那台看着它关的才有（A2A-NET 0.8.48 起） */
  closed_at?: number;
  /** 他说的话排着、它没在干活，满三分钟还没进去（A2A-NET 0.8.49 起）：从几时起就该进去了，卡在哪（heldIn）。不带那句话 */
  stuck?: { since: number; why: string };
  /** 别的电脑上开着的窗口，为什么不能从这里对它说：那台没开（off）、不在能代打的窗口里（window）、窗口关掉了（exited）、那台 Mac 的「终端」不收字（access）、窗口里弹着一道题或者一个框（dialog） */
  mute?: string;
  /** 从这里说的话，它当成是别的会话说的（AS_PEER） */
  as_peer?: true;
  /** 上一轮是怎么断的，DSH 的代号 */
  failed?: string;
  /** null：那台说得出目标走到哪，这个会话没有。没写的，那台说不出来（A2A-NET 0.8.30 以前） */
  goal?: Goal | null;
  machine?: Machine;
  /** told：他从全景回过这一件，是几时（这个浏览器的钟）；说了不用管的，写到无穷远。key、questions：那台给了编号和选项的几题，在这里就能答（until 是等到几时），哪一家的会话都一样 */
  waiting?: { what: string; by?: string; since?: number; told?: number; key?: string; questions?: Question[]; until?: number }[];
  /** 从网页上开的才有：动手前问不问他，在哪个文件夹；它没有自己的窗口。permits：停在这里等他批的几步 */
  asks_first?: boolean; folder?: string; permits?: Permit[];
  said?: { text: string; at?: number };
  queued?: number; at?: number; url?: string;
  /** 0.8.44 起会话内存占用；睡着的 DSH 会话不带此项而带 asleep: true。 */
  memory?: SessionMemory;
  asleep?: boolean;
  watch?: SessionWatch;
  /** 他让指定的那个智能体对它说话，几时开的（web/src/session-lets.ts）。on 是 false：这边关了，那台还没跟着关。没有的，没开 */
  lets?: { on: boolean; at?: number };
}
export type Machine = { id?: string; name?: string; seen_at?: number };
export interface NodeRow { id: string; address: string; /** 市场里起的名字（工作台名或唯一对端名） */ name?: string; /** 那台 DSH 的网页 */ url: string; paired: boolean; /** 他亲手说的话，那台认不认是他本人说的 */ voice?: boolean; /** 他亲手办的几样（换模型、重置），那台给没给；files：看会话文件夹里的文件；deputy：帮我盯轮数用完替他加轮数开通了没有；until：看会话、代办发话那一份管到几时，没记的是 null。都只告诉市场属主本人 */ hands?: boolean; files?: boolean; deputy?: boolean; until?: string | null }
/** 有程序想替他在那台上办事（terminal）、有另一台想和它配对（host），等他去那台的页面上点「允许」。name 是对方自己报的；link 是那台上的路径 */
export interface Click { id: string; kind: string; name?: string; code?: string; scope?: string[]; days?: number; since?: number; until?: number; link: string }
/** 一个节点读到的清单；sessions 为 null：还没读到，或者没应答（problem 写着原因） */
export interface NodeList { node: NodeRow; machine?: Machine; /** 0.8.44 起各台机器的 CPU、内存与 DSH 宿主水位 */ machine_stats?: readonly MachineStat[]; sessions: SessionRow[] | null; /** 没入网、目标没做完的 */ outside?: { id: string; name: string; goal: Goal }[]; /** 等他点「允许」的；没有这一项的，那台还说不出来 */ clicks?: Click[]; truncated?: boolean; /** 那台的网页能直接打开某一个会话 */ direct?: boolean; /** 别的电脑上的窗口，他可以让哪一个智能体对它说话：叫什么。没指定的没有 */ lets?: string; problem?: string; /** 几时去读的（这个浏览器的钟） */ asked?: number }
/** 在哪台机器。where：清单上写的，短的；place：全名，鼠标放上去看 */
export interface Place { where: string; place: string }
/** 人问了一句，它没答完就停了：问的是什么、几时问的 */
export interface Left { ask: string; at: number }
/** 它说完了，在等人回话：问的是哪一句、几时说的；about：那句太短、单看不懂的，它前面说的是什么；kind：列全了几件的、顺带一提的（closing-view.ts 的 Ask）；task：等的是它的「建议改成」，那份「当前任务」都带着；
 *  step：写在那份「当前任务」的「下一步」里；past：那以后它又收过尾，这句不在对话末尾了；
 *  replies：能直接点的几个回答，part：写着好几件、他回过其中几件，这是剩下的；whole：它说的整段，看全了才好点。只读到一部分的，没有回答、没有整段 */
export interface Asks extends Left { about?: string; kind?: Ask['kind']; task?: Task; step?: true; past?: true; replies?: readonly Reply[]; part?: true; whole?: string }
/** 它以前问过、他还没答的一件（web/src/owner-asks.ts）。seq：写在第几件里；agent：是别的智能体叫它做的那一轮里问的 */
export interface Asked extends Asks { seq: number; agent?: true }
/** 别的会话替他答了的一件：who 几时、哪一行说的；ask：答的是哪一件，那一件是第几件（asked）、几时问的 */
export interface Handled { seq: number; at: number; who: string; text: string; ask: string; asked: number; askedAt: number; agent?: true }
/** 清单里的一行：哪个节点报的、在哪台机器、这份清单几时去读的；site：它那台 DSH 的网页，direct：能直接打开这个会话，别家的会话两样都没有；held：智能体放在这里等他的几份；calm：最后这句没有要你看的，是哪一种；wrong：这一行写的那句说出了事；choice：它停下来让人选的一次；dialog：它自己的窗口里弹着一个框等人点，从几时起，那台没说里面问的是什么；
 *  owed：它以前问过、他还没答的几件，新的在前，older：更早的几件，handled：别的会话替他答了、他还没看过的几件；speaker：别的电脑上的窗口，他可以让哪一个智能体对它说话 */
export interface Row extends SessionRow, Place { node: string; key: string; asked: number; site?: string; direct?: boolean; speaker?: string; left?: Left; asks?: Asks; owed?: readonly Asked[]; older?: readonly Asked[]; handled?: readonly Handled[]; calm?: Quiet; wrong?: true; result?: Words; held?: readonly Held[]; choice?: Choice; dialog?: number }
/** 智能体放在一个会话上等他的一份：替他拟好的一句，或者请他办的一件事（todo，by 是几点前） */
export interface Held { id: string; session: string; by: string; at: number; todo?: { title: string; by?: number } }

/** 地址拆成主机和端口；主机写短，只留末段（「.65」），不是这种地址的照原样 */
const hostOf = (address: string): [host: string, short: string, port: string] => {
  const [, host, port = ''] = /^(.*?)(:\d+)?$/.exec(address)!;
  return [host, /^\d+\.\d+\.\d+(\.\d+)$/.exec(host)?.[1] ?? host, port];
};
/** 各节点写成什么：一台机器上只有一个的写「.65」，有几个的带上端口「.156:12080」，还分不开就写整个地址 */
export function placesOf(lists: readonly Pick<NodeList, 'node' | 'machine'>[]): Map<string, Place> {
  const ways = lists.map(({ node: { address } }) => { const [, short, port] = hostOf(address); return [short, short + port, address]; });
  return new Map(lists.map(({ node, machine }, n) => [node.id, {
    where: ways[n].find((way) => ways.every((other, k) => k === n || !other.includes(way))) ?? node.address,
    place: [machine?.name, node.address].filter(Boolean).join(' · '),
  }]));
}

/** 机器名写短：「某某's Mac mini」只写「Mac mini」；有两台写出来一样的，才写全 */
const nameIn = (names: readonly string[], name: string): string => { const own = name.replace(/^.{1,60}?['’]s\s+(?=\S)/, ''); return names.filter((n) => n.endsWith(own)).length > 1 ? name : own; };
/** 别的机器怎么称呼：那台上有我们的节点，也写它的末段（几个节点都算那一台，不带端口）；没有的写机器名。names：清单里一共有哪几个机器名 */
export function deskPlace(lists: readonly NodeList[], { id, name = '' }: Machine, names = deskNames(lists)): Place | undefined {
  const near = id ? lists.find((x) => x.machine?.id === id) : undefined, [host = '', short = ''] = near ? hostOf(near.node.address) : [];
  return short || name ? { where: short || nameIn(names, name), place: [name, host].filter(Boolean).join(' · ') } : undefined;
}
const deskNames = (lists: readonly NodeList[]): string[] => [...new Set(lists.flatMap((l) => (l.sessions ?? []).map((s) => s.machine?.name ?? '')))];
/** 各节点报来的合成一张。别家的会话是从那台机器的盘上读的，几个节点会报同一个，按机器和编号认一次，留能做的事多的那个节点。一台机器有两个名字的，都写先见到的那个。
 *  同一道题又写成了一句话、又给了编号和选项的，只留在这里答得了的那一份 */
export function allRows(lists: readonly NodeList[]): Row[] {
  const seen = new Map<string, Row>(), told = new Map<string, Place>(), places = placesOf(lists), names = deskNames(lists);
  for (const l of lists) for (const s of l.sessions ?? []) {
    const at = s.machine?.id ?? l.node.id, key = `${at} ${s.id}`;
    const desk = s.machine && !told.has(at) ? deskPlace(lists, s.machine, names) : undefined;
    if (desk) told.set(at, desk);
    if ((seen.get(key)?.can.length ?? -1) < s.can.length) seen.set(key, { ...s, ...(s.waiting?.some((w) => w.questions) ? { waiting: s.waiting.filter((w) => w.questions || !offeredIn(w.what)) } : {}), node: l.node.id, key, ...(told.get(at) ?? places.get(l.node.id)!), asked: l.asked ?? 0, ...(s.machine || s.harness !== 'dsh' ? (l.lets ? { speaker: l.lets } : {}) : { site: l.node.url, direct: l.direct }) });
  }
  return [...seen.values()];
}
/** 「在 DSH 打开」去哪、悬停写什么：那台认得的（A2A-NET 0.8.30 起）直接打开这个会话，不认得的开它的首页 */
export const siteOf = (r: Pick<Row, 'site' | 'direct' | 'id' | 'name'>): { href?: string; title: string } => (r.direct
  ? { href: `${r.site}/#a2a-session=${encodeURIComponent(r.id)}`, title: '直接打开这个会话。那台还没登录的话，先登录，再点一次' } : { href: r.site, title: `打开后按名字找：${r.name}` });

/** 没入网、目标没做完的：在这里看不了、说不了话，只能去那台的 DSH */
export type Outside = NonNullable<NodeList['outside']>[number] & Place & Pick<Row, 'key' | 'site' | 'direct'>;
export function outsideRows(lists: readonly NodeList[], where?: string, find = ''): Outside[] {
  const places = placesOf(lists), words = findWords(find);
  const all = lists.flatMap((l) => (l.outside ?? []).map((s) => ({ ...s, ...places.get(l.node.id)!, key: `${l.node.id} ${s.id}`, site: l.node.url, direct: l.direct })));
  return all.filter((s) => (!where || s.where === where) && hasWords(findText([s.name, s.where, s.place]), words));
}

/** 从这里没叫醒它（内存那一关没过），是几时的：和看到哪儿记在同一处，刷新还在；后来又有一句送到了，就撤掉 */
export const noteAsleep = (key: string, at: number): Record<string, number> => ({ [`${key} asleep`]: at });
export const noteAwake = (m: Marks, key: string): Marks => forget(m, noteAsleep(key, 0));
/** 那以后它也没再动过：要去那台的 DSH 打开它，先问一句 */
export const stillAsleep = (r: Pick<Row, 'key' | 'state' | 'at'>, m: Marks): boolean => r.state !== 'working' && (m.seen[`${r.key} asleep`] ?? 0) > (r.at ?? 0);

/** 清单上添上等他发的草稿、请他办的事。只能看的会话草稿发不出去，不提；请他办的事照提，点了哪个回答由放的智能体来读 */
export const withDrafts = (rows: readonly Row[], drafts: readonly Held[]): Row[] => rows.map((r) => {
  const held = drafts.filter((d) => d.session === r.id && (d.todo || r.can.includes('say')));
  return held.length ? { ...r, held } : r;
});

export const harnessText = (h: string): string => h === 'dsh' ? 'DSH' : REPORT_SOURCES.find((s) => s.id === h)?.name ?? h;
/** harness 筛选按钮的固定次序；不认识的排最后。 */
export const HARNESS_ORDER = ['dsh', 'claude-code', 'codex', 'antigravity', 'pi-web'] as const;
export interface SessionSift { where?: string; sources: readonly string[]; watched?: boolean; lets?: boolean; find: string }
export interface HarnessChoice { source: string; count?: number; active: boolean }
export function compareHarness(a: string, b: string): number {
  const ia = HARNESS_ORDER.indexOf(a as typeof HARNESS_ORDER[number]);
  const ib = HARNESS_ORDER.indexOf(b as typeof HARNESS_ORDER[number]);
  if (ia !== -1 && ib !== -1) return ia - ib;
  if (ia !== -1) return -1;
  if (ib !== -1) return 1;
  return a.localeCompare(b, 'en');
}
/** 切换一个 harness 的选中态；再点取消，全部取消为空数组（等于全部）。 */
export const toggleHarness = (selected: readonly string[], source: string): string[] =>
  (selected.includes(source) ? selected.filter((s) => s !== source) : [...selected, source]).sort(compareHarness);
/** 未选任何来源（即全部）或包含 DSH 时，DSH 专属区块（打开这台、没入网）照常显示。 */
export const includesDsh = (sources: readonly string[]): boolean => sources.length === 0 || sources.includes('dsh');
type Sifted = Pick<Row, 'where' | 'harness' | 'watch' | 'lets'>;
/** 除了来源，别的几样都对得上：哪台机器，在帮你盯的，让那个智能体说话的 */
const kept = (r: Sifted, { where, watched, lets }: Pick<SessionSift, 'where' | 'watched' | 'lets'>): boolean => (!where || r.where === where) && (!watched || !!r.watch?.enabled) && (!lets || !!r.lets?.on);
/** 按机器、多选 harness、「在帮你盯」、「让某某说话」组合筛选会话清单。 */
export const filterRows = <T extends Sifted>(rows: readonly T[], sift: Omit<SessionSift, 'find'>): T[] => rows.filter((r) => kept(r, sift) && (!sift.sources.length || sift.sources.includes(r.harness)));
/** 计算各 harness 筛选按钮的固定次序、选中态与个数：按别的几样筛后计数，正在按名字找时不写个数；已选但当前 0 会话的来源也保留在原位。 */
export function harnessCounts(
  rows: readonly Sifted[],
  sift: SessionSift,
): HarnessChoice[] {
  const all = [...new Set([...rows.map((r) => r.harness), ...sift.sources])].sort(compareHarness);
  const showCount = !sift.find.trim();
  const counts = new Map<string, number>();
  if (showCount) {
    for (const r of rows) {
      if (kept(r, sift)) counts.set(r.harness, (counts.get(r.harness) ?? 0) + 1);
    }
  }
  return all.map((source) => ({
    source,
    ...(showCount ? { count: counts.get(source) ?? 0 } : {}),
    active: sift.sources.includes(source),
  }));
}
/** 通过客户端索引发现的会话始终按需取页。是否能发送另看每条的 say 权限。 */
export const reportedChat = (r: Pick<SessionRow, 'id' | 'harness'>): boolean => indexedReport(r.id, r.harness);
/** 在全景、会话和书签里都指向原来那台机器。 */
export const sessionParams = (r: Row) => ({ node: r.node, s: r.id, ...(reportedChat(r) && r.machine?.id ? { machine: r.machine.id } : {}) });
/** 旧书签没记机器时，只打开能唯一确定的外部会话。原来的 DSH 会话仍可跟随节点迁移。 */
export function pickedSession(rows: Row[], node: string, id: string, machine = ''): Row | undefined {
  const matches = rows.filter((r) => r.id === id);
  if (!matches.some(reportedChat)) return matches.find((r) => r.node === node) ?? matches[0];
  const exact = matches.filter((r) => (!node || r.node === node) && (!machine || r.machine?.id === machine));
  return exact.length === 1 ? exact[0] : undefined;
}

// —— 看到哪儿了、钉了哪几个：每个人记在自己的浏览器里，只有会话的编号和时刻 ——

export const MARKS_KEY = 'wm.sessions';
const HOUR = 3_600_000;
/** 记到这么多个会话，再多就去掉最早的 */
const SEEN_MAX = 500;
/** seen：每个会话看到哪一刻（节点的钟）；since 以前说的都当看过；pins 按钉的先后；fold：窗口顶上的「当前任务」收没收起，没点过就没有 */
export interface Marks { since: number; seen: Readonly<Record<string, number>>; pins: readonly string[]; fold?: boolean }
/** 头一次用：最近一天说完的才算没看过，更早的不翻旧账 */
export const newMarks = (now: number): Marks => ({ since: now - 24 * HOUR, seen: {}, pins: [] });

/** 读出来的那一段：不是这个人的、读不懂的，都当没有 */
export function parseMarks(raw: string | null, who: string): Marks | null {
  if (!raw || !who) return null;
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return null; }
  const { who: owner, since, seen, pins, fold } = (d ?? {}) as Record<string, unknown>;
  if (owner !== who || !Number.isFinite(since) || !seen || typeof seen !== 'object' || !Array.isArray(pins)) return null;
  return { since: since as number, seen: Object.fromEntries(Object.entries(seen).filter(([, at]) => Number.isFinite(at))), pins: pins.filter((p): p is string => typeof p === 'string'), ...(typeof fold === 'boolean' ? { fold } : {}) };
}
export const marksText = (who: string, marks: Marks): string => JSON.stringify({ who, ...marks });

export const seenTo = (m: Marks, key: string): number => Math.max(m.since, m.seen[key] ?? 0);
/** 看到了哪一刻，只往后记；没有新的就原样还回去。去掉最早的时候 since 跟着往后挪，免得去掉的又算没看过 */
export function withSeen(m: Marks, read: Readonly<Record<string, number>>): Marks {
  const news = Object.entries(read).filter(([key, at]) => at > seenTo(m, key));
  if (!news.length) return m;
  const all = Object.entries({ ...m.seen, ...Object.fromEntries(news) }).sort((a, b) => b[1] - a[1]);
  return { ...m, since: Math.max(m.since, all[SEEN_MAX]?.[1] ?? 0), seen: Object.fromEntries(all.slice(0, SEEN_MAX)) };
}
/** 撤回刚才记的几条；一条都没记过的，原样还回去 */
export const forget = (m: Marks, keys: Readonly<Record<string, number>>): Marks => (Object.keys(keys).some((key) => Object.hasOwn(m.seen, key)) ? { ...m, seen: Object.fromEntries(Object.entries(m.seen).filter(([key]) => !(key in keys))) } : m);
export const withPin = (m: Marks, key: string, on: boolean): Marks => ({ ...m, pins: [...m.pins.filter((p) => p !== key), ...(on ? [key] : [])] });

/** 没答完的、让人选的，不用管了：和看到哪儿记在同一处，这个会话里那以前的都不再提 */
export const letGo = (key: string, at: number): Record<string, number> => ({ [`${key} left`]: at });
/** 他按了停：没答完的那句、停在弹窗上的，不再提。它问他的几件还挂着，按停不算答 */
export const noteStopped = (key: string, at: number): Record<string, number> => ({ [`${key} stopped`]: at });
/** 一句话的短记号：记下回过哪一件时用，原话不存 */
const tagOf = (text: string): string => { let h = 0x811c9dc5; for (const c of text) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0; return h.toString(36); };
type Waiting = NonNullable<SessionRow['waiting']>[number];
const askedKey = ({ since, what }: Waiting): string => `${since ?? ''} ${tagOf(what)}`;
/** 它用平常的话问他的一件，答过了、不用管了、别人替他答的看过了：几时问的写在名字里，记的是这会儿，早就问了的也记得住 */
const askMark = (key: string, at: number): string => `${key} ask ${at}`;
export const letAsk = (key: string, at: number, now = Date.now()): Record<string, number> => ({ [askMark(key, at)]: now });
/** 一段里写着好几件怎么回的，去掉回过的几件（keeps 为否的），还剩哪几件。都回过了的，没有了 */
export function partLeft<T extends Asks>(a: T, keeps: (r: Reply) => boolean): T | undefined {
  const all = a.replies ?? [], rest = all.filter(keeps);
  if (rest.length === all.length) return a;
  return rest.length ? { ...a, about: undefined, part: true, replies: rest, ask: [...new Set(rest.map((r) => r.says))].join(' ') } : undefined;
}
/** 这一件他在这个浏览器里答过、点过「不用管了」没有。写着好几件、只回了其中几件的，留剩下的 */
export const stillAsks = <T extends Asks>(a: T, key: string, m: Marks): T | undefined =>
  (m.seen[askMark(key, a.at)] ? undefined : partLeft(a, (r) => !m.seen[`${askMark(key, a.at)} ${tagOf(matterOf(r))}`]));
/** 一段里的这几件，回过了 */
const letSome = (key: string, at: number, some: readonly Reply[], now: number): Record<string, number> => Object.fromEntries(some.map((x) => [`${askMark(key, at)} ${tagOf(matterOf(x))}`, now]));
/** 它最后那句问的，和它另外记着的是同一件：那一件办了，这一句也算办了，不然那一件刚走、这一句又冒出来。列着几件的，记着的那几件算 */
const sameAsked = (r: Row, now: number): Record<string, number> => {
  const { asks } = r, rest = asks && alone(asks, r);
  return !asks ? {} : rest ? letSome(r.key, asks.at, (asks.replies ?? []).filter((x) => !rest.replies?.includes(x)), now) : letAsk(r.key, asks.at, now);
};
/** 他从全景回过一个会话的一件，picked 是点了哪几个。它用平常的话问的，那一段他看过全文了；写着好几件、只回了几件的，只记那几件。
 *  它记着等他定的，要等它自己收起来，单独记这一件 */
export function noteReplied(r: Row, need: Pick<Need, 'key' | 'kind' | 'at' | 'replies'>, picked: readonly Reply[] = [], now = Date.now()): Record<string, number> {
  if (need.kind === 'asked') return { [`${r.key} told ${need.key}`]: now, ...sameAsked(r, now) };
  const some = picked.length > 0 && mattersIn(picked).length < mattersIn(need.replies).length;
  return { ...(some ? letSome(r.key, need.at, picked, now) : letAsk(r.key, need.at, now)), [r.key]: need.at };
}
/** 等他的一件，不用管了：它用平常的话问的、没答完的、另外记着的，各记各的。另外记着的，那边一直挂着也不再提 */
export const letNeed = (r: Row, { kind, key, at }: Partial<Pick<Need, 'kind' | 'key'>> & Pick<Need, 'at'>, now = Date.now()): Record<string, number> => (kind === 'left' ? letGo(r.key, at) : kind !== 'asked' ? letAsk(r.key, at, now)
  : { [`${r.key} drop ${key!.replace(/ still$/, '')}`]: now, ...sameAsked(r, now) });
/** 标题栏上的「不用管了」：没答完的、没等到他选的、停在弹窗上的，和它问着他的几件，都过去了 */
export const letAllGo = (r: Row, now = Date.now()): Record<string, number> => Object.assign(
  letGo(r.key, Math.max(r.left?.at ?? 0, r.choice?.at ?? 0, r.dialog ?? 0)), ...[...(r.asks ? [r.asks] : []), ...(r.owed ?? []), ...(r.older ?? [])].map((a) => letAsk(r.key, a.at, now)));
/** 自己写着已经挂到首页上的：「我也挂上首页了」「在首页等你回一句」「首页那条你点头」。问首页怎么改的不是 */
const HUNG = /(?:挂|放|写|列)[^。；;，,]{0,8}(?:首页|全景|要你动手)|(?:首页|全景)[上里]?也?(?:挂|那[条件]|第[一二三四五六七八九十\d]+[条件]|等你)/;
/** 它另外记着等他定的、请他办的事里就有这一件：不数两遍。那边记着几件、这边总说一句「等你定」、写着已经挂到首页的，说的就是那几件 */
export function covered(a: Pick<Asks, 'ask' | 'about' | 'kind'>, { waiting = [], held = [] }: Pick<Row, 'waiting' | 'held'>): boolean {
  const named = [...waiting.map((w) => w.what), ...held.flatMap((d) => d.todo?.title ?? [])];
  return named.some((what) => isIt(a, what)) || (named.length > 0 && (a.kind === 'aside' || (a.kind === 'list' && a.ask.length <= 16) || HUNG.test(a.ask)));
}
/** 它用平常的话问他的，去掉另外记着的，还剩什么；没有剩的，没有了。写着好几件的一件一件比：记着的那几件各有自己的一张，别的照旧摆。
 *  写着都挂到首页上了的，记着的够这么多件才信：写的也可能是「前两件挂在首页」 */
export function alone<T extends Asks>(a: T, r: Pick<Row, 'waiting' | 'held'>): T | undefined {
  const { waiting = [], held = [] } = r, many = mattersIn(a.replies).length;
  const named = [...waiting.map((w) => ({ what: w.what, until: endOf(w.by) })), ...held.flatMap(({ todo }) => (todo ? [{ what: todo.title, until: todo.by }] : []))];
  if (many < 2 || (named.length >= many && HUNG.test(a.ask))) return covered(a, r) ? undefined : a;
  const gone = haveOwn(a.replies!.map(({ says = '' }) => says), named);
  return partLeft(a, ({ says = '' }) => !gone.has(says));
}
/** 它问过以后，有人照着替他拟了一句：等他发的就是那一句 */
export const drafted = ({ at }: Pick<Asks, 'at'>, { held = [] }: Pick<Row, 'held'>): boolean => held.some((d) => !d.todo && d.at > at);

/** 它自己最后有动静是什么时候；几时放了东西等他的不算。空着的看最后一句是几时说的：宿主插的提示、重启也会改记录的时刻，不算它动过。窗口关掉了的，知道几时关的就照那一刻 */
export const movedAt = (r: Pick<Row, 'state' | 'said' | 'at' | 'left' | 'asks' | 'closed_at'>): number | undefined => r.closed_at ?? (r.state === 'idle' ? r.left?.at ?? r.asks?.at ?? r.said?.at ?? r.at : r.at ?? r.said?.at);
/** 窗口里目标那一行。line：走到哪，和清单、标题上写的是同一句；act：点一下，停下、接着转，都是一条命令。more 也是接着转，轮数用完的窗口会再加 20 轮；edit：能在这里改 */
export interface GoalNow { readonly line: string; readonly act?: 'pause' | 'resume' | 'more'; readonly edit?: true }
/** 停着，轮数也用完了：按停、说做不下去的时候正好用完的也是。DSH 的这时候「恢复」那台不办，要先加轮数 */
export const spent = ({ state, why, rounds, maxRounds }: Goal): boolean => state !== 'active' && why !== 'complete' && (why === 'round-limit' || rounds >= maxRounds);
/** 没做完的目标。命令送不到、办不了的不摆；没有的、做完了的是 null；那台说不出来的（旧版）是 undefined，窗口照记录认。
 *  DSH 的轮数用完了，一条命令加不了：叫它自己加（MORE_ROUNDS），或者改目标 */
export function goalNow(r: Row, asleep = false, now = Date.now()): GoalNow | null | undefined {
  const { goal } = r, remote = far(r);
  if (asleep || helpless(r) || (remote && !r.can.includes('goal'))) return null;
  if (goal === undefined && !remote) return undefined;
  if (!goal || goal.why === 'complete') return null;
  const act = goal.state === 'active' ? 'pause' : !spent(goal) ? 'resume' : remote ? 'more' : undefined;
  return { line: goalOf(r, now) + (goal.why === 'blocked' ? '，先答它缺什么' : ''), ...(act ? { act } : {}), edit: true };
}
/** 窗口要知道的：它在不在干活、停没停、清单是几时的、它那里还排着几句、目标走到哪、是哪一个（goalId，做完了的也写）、说不了话却有几句没送进去的写几时才送（shut）、话是不是由那台替他打进窗口的（typed）、这会儿排着的由不由市场替他送（sends）。停在一道题上等他答的不算停；断了联系的不知道停没停，也不替它说「已停止」。asleep：从这里叫不醒它，命令也送不到 */
export const standingOf = (r: Row, asleep = false): { running: boolean; stopped: boolean; rests: boolean; picks?: true; straight?: true; typed?: true; sends?: true; aborted?: true; at?: number; asked: number; goal?: GoalNow | null; goalId?: string; queued?: number; shut?: string } => {
  const goal = goalNow(r, asleep), shut = heldText(r), running = r.state === 'working' && !unheard(r);
  return {
    running, ...(picks(r) && !running ? { picks: true } : {}), ...(straight(r) ? { straight: true } : {}), ...(typedInto(r) ? { typed: true } : {}), ...(sends(r) ? { sends: true } : {}), stopped: (r.state === 'idle' || r.state === 'stopped') && !needsOf(r).some((n) => n.stops), at: r.at, asked: r.asked,
    // 歇着：没停在弹窗上，那台队里也没有排着的话。对它说过的都该在记录里了
    rests: (r.state === 'idle' || (r.state === 'stopped' && r.why !== 'dialog')) && !unheard(r) && !r.queued, ...(r.queued ? { queued: r.queued } : {}),
    ...(reportedChat(r) && r.state === 'stopped' && ['interrupted', 'error', 'limit'].includes(r.why ?? '') ? { aborted: true } : {}),
    ...(goal === undefined ? {} : { goal }), ...(r.goal?.id ? { goalId: r.goal.id } : {}), ...(shut ? { shut } : {}),
  };
};
/** 这一轮停下了。记着有事等他的也算：那是另一回事 */
export const resting = (r: Row): boolean => r.state === 'idle';
/** 说完的一件摆多久：一天没看的就不再占着最前面；写着出了事的，摆到你看过为止 */
const lasts = ({ at }: { at?: number }, wrong: boolean | undefined, now: number): boolean => !!wrong || now - (at ?? 0) < 24 * HOUR;
/** 说完了你还没看：停下了，最后一句是你上次看过以后说的 */
export const unread = (r: Row, m: Marks, now = Date.now()): boolean => resting(r) && (r.said?.at ?? 0) > seenTo(m, r.key) && lasts(r.said!, r.wrong, now);
/** 别的机器报上来的：内容要从那台现取，线路可能很慢（家里、办公室的一台电脑，上行常常一秒只有几万字节）。清单带着它整段的最后一句和在等什么，就照这些看，点开了才去取 */
export const far = (r: Row): boolean => !!r.machine?.seen_at || reportedChat(r);
/** 从网页上开的：没有自己的窗口，说话、批它要做的一步都在这里 */
export const fromWeb = ({ asks_first }: Pick<Row, 'asks_first'>): boolean => asks_first !== undefined;
/** 话由那台的程序替他打进窗口的 */
export const typedInto = (r: Row): boolean => !fromWeb(r) && (r.harness === 'claude-code' || r.harness === 'antigravity');
/** 开在别的电脑自己的窗口里 */
const inWindow = (r: Row): boolean => far(r) && !fromWeb(r);
/** 没开着：它的窗口关掉了，在这里看得到、说不了话。那台后来没消息了，它也还是关着。从网页上开的没有窗口，进程没了对它说一句就接着做，不算 */
export const isClosed = (r: Row): boolean => r.mute === 'exited' || (r.why === 'exited' && inWindow(r));
/** 他说的话还没送进去，窗口就关了、那台就停了代打：说不了话，却还撤得回，排着的就是这几句。清单刚说它关了的先不算，等那台报上来 */
export const unsent = (r: Row): boolean => (isClosed(r) || r.mute === 'off') && r.can.includes('recall');
/** 排着的那几句几时才送得出去；窗口里没有输入框，写在它们下面。那台替他留一天 */
export const heldText = (r: Row): string | undefined => (!unsent(r) ? undefined
  : `${isClosed(r) ? '它在那台上重新打开' : '那台又打开「替你打字」'}，这几句才送得进去；说过一天还没送成，就不送了。`);
/** 窗口里弹着让不让做的框，说的话那台先替他留着，框没了才送进去（0.8.48 起）。停不了它：按 Esc 就是答了那个框 */
export const boxed = ({ can, cannot }: Pick<Row, 'can' | 'cannot'>): boolean => can.includes('say') && cannot?.stop === 'dialog';
/** 说的话不是马上看得到、给他挑先后的：在干活的，窗口里弹着框的 */
export const picks = (r: Pick<Row, 'state' | 'can' | 'cannot'>): boolean => r.state === 'working' || boxed(r);
/** 空着的窗口：说的话直接打进去。当「排着」送的，那台要等它的输入框里没有字才打：做完一轮，框里常会摆一句灰字建议，有的电脑上分不出那不是他没发完的，就一直等下去 */
const straight = (r: Row): boolean => typedInto(r) && !picks(r) && r.can.includes('steer');
/** 在这里回不了它：不许说话的；停在它自己窗口的一道题上的，打字进不去，要去那个窗口里点 */
export const elsewhere = (r: Row): boolean => !r.can.includes('say') || (inWindow(r) && ((r.why === 'dialog' && !boxed(r)) || !!r.waiting?.some((w) => !w.questions && offeredIn(w.what))));
/** 这会儿排着的话由市场替他送（courier.ts）：窗口空着，和服务端认的一样。停在框上的、额度用完的、关了的，那台自己等 */
export const sends = (r: Row): boolean => straight(r) && r.can.includes('recall') && (r.state === 'idle' || (r.state === 'stopped' && r.why === 'error'));
type Waits = NonNullable<SessionRow['waiting']>[number];
/** 这一件就是它此刻停在那里问的，不答它动不了。DSH 的会话停着，说的就是它问的那句；别的电脑上开着的窗口，说的是它自己记着的几件，写了选项的才是停在它窗口里的那一题。
 *  给了编号的几题，它停在弹窗上的才算：Codex 问了不等人，接着干别的 */
const blocks = (r: Row, { what, questions }: Waits): boolean => (questions ? r.why === 'dialog' : !!offeredIn(what) || (r.why === 'dialog' && !inWindow(r)));
/** 窗口刚从那台读到它在做什么。heard：几时读的（这个浏览器的钟）；at：它最近一件事的时刻 */
export interface Live { key: string; state: string; why?: string; heard: number; at?: number }
/** 别的电脑一分钟才往上报一次：窗口读到的比清单新，先照窗口的，等它再报上来。不停在弹窗上了，原来等他点的那一题、它自己停在上面的那个框也就过去了；它记着等他定的几件还在等，它帮手的那个框也还不知道 */
export function withLive(r: Row, live?: Live): Row {
  if (!r.machine || live?.key !== r.key || live.heard <= (r.machine.seen_at ?? Infinity)) return r;
  const now: Row = { ...r, state: live.state, why: live.why, at: Math.max(r.at ?? 0, live.at ?? 0) || undefined, machine: { ...r.machine, seen_at: live.heard }, ...(live.why === 'dialog' ? {} : { waiting: r.waiting?.filter((w) => (w.questions ? !blocks(r, w) : !offeredIn(w.what))), permits: undefined, ...(r.why === 'dialog' ? { dialog_since: undefined } : {}) }), mute: r.mute === 'exited' ? undefined : r.mute, ...(live.state === 'working' ? { stuck: undefined } : {}) };
  // 又打开了的，等那台报上来才说得了话。刚关掉的，从这一刻起就只能看；那台早就报过关了的，撤不撤得回排着的话照它说的
  if (!isClosed(now)) return { ...now, closed_at: undefined };
  return { ...now, mute: 'exited', can: r.mute === 'exited' ? r.can : r.can.filter((c) => c === 'read' || c === 'files') };
}
const MUTE: Record<string, string> = { off: '那台电脑上还没打开「替你打字」，', window: '它不在能代打的窗口里（Mac 上只认「终端」和 tmux），', access: '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，', dialog: '它的窗口里弹着一道题，或者一个要你点的框，' };
/** 开在自己的窗口里的几家；别的（Codex、Pi Web）是一个程序管着好些会话，写去哪台的哪一个里说 */
const WINDOWED = new Set(['dsh', 'claude-code', 'antigravity']);
/** 只能看的，写明为什么、去哪说。heard：那台认不认他从这里说的话；offer：没开着，可是那台列着它，从这里就能接着用 */
export function muteText(r: Row, heard: boolean, offer = false): string {
  // 从网页上接着用的，没送进去的那几句不跟过去
  if (isClosed(r)) return `它没开着。要接着说，${offer ? '点「接着用」，或者' : ''}到「${r.where}」上重新打开。${offer && unsent(r) ? '没送进去的那几句不会跟到「接着用」里，要用先撤回。' : ''}`;
  // 弹着的那道题、要他批的那一件，上面就能答
  if (r.mute === 'dialog' && needsOf(r).some((need) => need.stops && (need.choose || need.kind === 'permit'))) return '先答上面那一件。答了以后，这里就能接着说。';
  if (reportedChat(r) && r.can.includes('say') && !heard) return '这个节点尚未授权市场以你的身份发送消息。';
  const name = harnessText(r.harness), own = WINDOWED.has(r.harness), there = own ? '它自己的窗口' : ` ${r.where} 的 ${name} `, why = MUTE[r.mute ?? ''] ?? (heard ? own ? '这个会话' : `${name} 的会话` : '那台现在不认你从这里说的话，');
  // 答了那道题，那台几秒就报上来；「终端」又收字了，要一两分钟
  if (r.mute === 'dialog') return `${why}在这里只能看。去${there}里答了以后，这里就能接着说。`;
  return `${why}在这里只能看。${r.mute === 'access' ? '点过以后一两分钟，这里就又能说了。' : ''}要说话，去${there}里说。`;
}
/** 它在忙的时候对它说一句，几时读得到：由他挑（both），手上这一步做完（step），这一轮做完（turn）。0.8.41 以前的节点没写别的电脑上的是哪一种，不说 */
export function readsWhen(r: Row): 'both' | 'step' | 'turn' | undefined {
  const steer = !far(r) || r.can.includes('steer'), queue = !far(r) || r.can.includes('queue');
  return steer && queue ? 'both' : steer ? 'step' : queue ? 'turn' : undefined;
}
const NO_STOP = new Map([
  ['no-entry', '要停下它，去它的窗口里按 Esc：这个程序没留从外面停的入口。'],
  ['no-server', '要停下它，去它自己的窗口里停：桌面版和管理员终端里的 Codex，从外面停不了，也插不了话；在普通终端里开的可以。'],
  ['older', '要停下它，去它自己的窗口里停：那台电脑上的程序还是旧的，换成新的才能从这里停、插话。'],
]);
/** 手上有一轮可停：在干活，或者停在几步要他批的上面 */
export const inRound = (r: Pick<Row, 'state' | 'permits'>): boolean => r.state === 'working' || !!r.permits?.length;
/** 停不了的，去哪停、为什么；别的原因，说不了话那一行已经写着 */
export const noStopText = (why: string | undefined): string | undefined => NO_STOP.get(why ?? '');
const NO_RECALL = new Map([
  ['no-entry', '这个程序不支持撤回排着的话。'],
  ['no-server', '这个 Codex 没开共用服务，撤不了排着的话。'],
  ['older', '那台电脑上的程序还是旧的，换成新的才能撤回。'],
  ['off', '那台电脑停用了代打，现在撤不了。'],
  ['window', '它不在能代打的窗口里，现在撤不了。'],
  ['access', '那台电脑没给打字的权限，现在撤不了。'],
  ['exited', '它没开着，撤不了。'],
  ['dialog', '它的窗口里弹着一道题或者一个框，现在撤不了。'],
  ['ambiguous', '有两台电脑都报了这个会话，暂时撤不了。'],
  ['lost', '那台电脑没有消息了，暂时撤不了。'],
]);
/** 撤不了排着的话的原因；没写原因的老节点返回 undefined（只收起按钮，不多说） */
export const noRecallText = (why: string | undefined): string | undefined => NO_RECALL.get(why ?? '');
/** 别的电脑上的窗口，这会儿不能从这里换模型：为什么、去哪换。没写原因的，是那台还没升级 */
export const noModel = (why = 'older'): readonly string[] => (why === 'dialog' ? ['它的窗口里弹着一道题，或者一个要你点的框。先答了它，就能从这里换。']
  : [why === 'older' ? '要等那台电脑升级，才能从这里换。' : '现在还不能从这里换。', '现在就要换：去它自己的窗口里打 /model，模型和思考等级都在那里选。']);
/** 「发出」旁边，它在用哪个模型的那一处。pick：在这里就能换；open：那台还没开通，旁边放一个按钮；why：换不了，点开写着为什么、去哪换；title：只写着。null 是还不知道，先不摆。hands：节点自己的会话，那台开通了没有 */
export type ModelWay = 'pick' | 'open' | { readonly why: readonly string[] } | { readonly title: string } | null;
export const modelWay = (r: Row, hands: boolean | undefined): ModelWay => (r.site ? hands === undefined ? null : hands ? 'pick' : 'open'
  : r.can.includes('model') ? 'pick'
  : fromWeb(r) ? { title: '现在还不能从这里换' }
  : r.harness === 'claude-code' ? { why: noModel(r.cannot?.model) } : { title: '要换，在它自己的窗口里换' });
const HELD = new Map([
  ['draft', ['它的输入框里有没发出去的字', '去那边发掉或者删掉']],
  ['dialog', ['它的窗口弹着框或别的画面', '去那边点掉或者退出来']],
  ['closed', ['它的窗口关了', '重新打开这个会话']],
  ['off', ['那台停用了「替你打字」', '到那台上打开']],
  ['access', ['那台没给打字的权限', '到那台屏幕上点「允许」']],
]);
/** 排着的话进不了它的窗口：卡在哪（at）、他去做什么（go）；做完话自己会进去。它只是在忙的、不认得的，没有 */
export const heldIn = (why: unknown): { readonly at: string; readonly go: string } | undefined => { const [at, go] = HELD.get(String(why)) ?? []; return at && go ? { at, go } : undefined; };
/** 它空下来了，排着的这一句还卡着：那台此刻怎么说的。只说它在忙的、没说的，不算卡着，马上去送；没送进去的（lost）、市场不替他送的（kept）另有写法 */
export const barredBy = ({ why, lost, kept }: { readonly why?: string; readonly lost?: string; readonly kept?: string }): string | undefined => (lost || kept || why === 'busy' ? undefined : why);
/** 排着的那几句自己写着为什么没进去：没有输入框的窗口写在下面（heldText），市场替它送的写在每一句旁边 */
export const tellsHeld = (r: Row): boolean => unsent(r) || sends(r);
const LOST_WHY = new Map([
  ['busy', '等了一天，它一直没歇下来'],
  ['closed', '它的窗口关了，没再打开'],
  ['draft', '它的窗口里有没发出去的字'],
  ['dialog', '它的窗口里一直弹着一道题或者一个框'],
  ['off', '那台电脑停用了代打'],
  ['access', '那台电脑没给打字的权限'],
]);
const KEPT = new Map([
  ['old', '隔太久没送，还要不要'],
  ['browser', '不是从这个浏览器说的，没自动送'],
  ['stopped', '你停过那一轮，没自动送'],
  ['recalled', '你点过撤回，没自动送'],
  ['images', '带着图，没自动送。撤回来，再点一次发送'],
]);
/** 窗口空下来了，这一句市场没有替他送，为什么（server/src/services/session-deliver.ts 的 keptWhy） */
export const keptText = (kept: string): string => KEPT.get(kept) ?? '没自动送，还要不要';
const NOT_YET = new Map([
  ['busy', '正在送进去。'],
  ['working', '它又忙起来了，这一轮完了就送进去。'],
  ['behind', '前面还有一句没进去，先送那一句。'],
  ['silent', '那台这会儿没应答，过一会儿再送。'],
  ['dialog', '它的窗口里弹着一道题或者一个框，先去那边点掉，再送进去。'],
  ['exited', '它的窗口关了，重新打开这个会话再送。'],
  ['limit', '它的额度用完了，恢复了再送进去。'],
  ['mute', '那台这会儿不收字，这一句还排在它那里，收字了再送。'],
  ['no-recall', '那台撤不回这一句，由它自己等着送。'],
  ['words', '原话没留下，要说就重新写。'],
]);
/** 他点了「还要」，没当场进去：接下来怎样。进去了的看会话；那一句自己写着为什么的，不再写一遍 */
export const putText = ({ put, why = '' }: { readonly put: string; readonly why?: string }): string | undefined => (put === 'gone' ? '那台已经没有这一句了，到会话里看一眼。' : put === 'back' && !why ? NOT_YET.get('working') : put === 'kept' ? NOT_YET.get(why) : undefined);
/** 没送进去（queued[].lost）的提示文案：unsure 不写「没送进去」改写「说不准」，不认识的值写「没送进去，原因不明」 */
export function lostMessageText(lost: string): { label: string; unsure?: true } {
  if (lost === 'unsure') return { label: '说不准送没送到，先到会话里看一眼', unsure: true };
  if (lost === 'twice') return { label: '你在它的窗口里又说过同一句，这句没有再送' };
  const reason = LOST_WHY.get(lost);
  return { label: reason ? `没送进去：${reason}` : '没送进去，原因不明' };
}
/** 非属主排着的话（0.8.44 起 queued[].from）是谁发来的 */
export function queuedFromLabel(from: { readonly kind: string; readonly name?: string }): string {
  const name = from.name?.trim() || '';
  switch (from.kind) {
    case 'schedule': return '定时提醒';
    case 'goal': return '目标的下一轮';
    case 'deputy': return name ? `${name}替你说的` : '代办替你说的';
    case 'agent': return name ? `${name}发来的` : '智能体发来的';
    case 'a2a': return name ? `${name}发来的` : '别的会话发来的';
    case 'plugin': return name ? `${name}发来的` : '插件发来的';
    default: return '别人发来的';
  }
}
/** 单子上的一件认哪个名字：点了回答先收走、没发成再放回来，都照它（todo-send.ts） */
export const talkKey = (r: Pick<Row, 'key'>, need: string): string => `talk ${r.key} ${need}`;
/** 在这里答了的几题先收走：几秒内还能撤回，没答成会放回来。它停在那里等的都答了，就算接着往下做了；清单再读到它，照清单写。out：单子上先不摆的几件 */
export function withAnswered(r: Row, out: ReadonlySet<string>): Row {
  const waiting = r.waiting?.filter((w) => !w.questions || !out.has(talkKey(r, `choice ${w.key}`)));
  return waiting?.length === r.waiting?.length ? r : { ...r, waiting, ...(r.why === 'dialog' && !r.permits?.length && !waiting!.some((w) => blocks(r, w)) ? { state: 'working', why: undefined } : {}) };
}
/** 清单能不能在后台去会话里看 */
export const near = (r: Row): boolean => r.can.includes('read') && !far(r);
/** 停下了的都去会话里看一眼它停在哪（节点说了在等他定什么的不用看）：清单只带它最后一句的开头，在问人的那句多半在结尾，也不知道这一轮是谁叫它做的。三天没动的不去翻，开头说出了事、你还没看过的还翻 */
export const worthLook = (r: Row, m: Marks, now = Date.now()): boolean => resting(r) && !r.waiting?.length && near(r) && (now - (r.at ?? 0) < OLD || ((r.said?.at ?? 0) > seenTo(m, r.key) && troubled(r.said!.text)));
/** 几十个要一个个去看，先看哪个：你还没看过的在前，再是最近动过的。看完以前清单就摆出来的，上面那几个多半已经看清了 */
export function lookFirst(due: readonly Row[], m: Marks, now = Date.now()): Row | undefined {
  let first: Row | undefined, top = -1;
  for (const r of due) { const n = (unread(r, m, now) ? 1e15 : 0) + (r.at ?? 0); if (n > top) { first = r; top = n; } }
  return first;
}
/** 去看过了什么：at 是看停在哪的时候、upTo 是看有没有让人选的时候，清单上的时刻 */
export interface Looked { at?: number; upTo?: number; choice?: Choice | null }
/** 在干活、记录停了这么久的，多半在跑一件长的，也可能停在那里等人选：一直等着的话，记录不会再动 */
const QUIET = 10_000;
/** 要不要去看它是不是停下来让人选：记录停下了的；刚才在等人选、记录又动了的，马上看有没有人选了 */
export const worthAsk = (r: Row, saw?: Looked, now = Date.now()): boolean => near(r) && saw?.upTo !== r.at && now - (r.at ?? 0) < OLD
  && ((saw?.choice && !saw.choice.over) || !!r.waiting?.length || (r.state === 'working' && now - (r.at ?? 0) >= QUIET));
/** 值不值得往前翻几页，看有没有让人选过、过了时间没人选：看过以后又动过的 */
export const worthScan = (r: Row, m: Marks, now = Date.now()): boolean => near(r) && now - (r.at ?? 0) < OLD && (r.at ?? 0) > seenTo(m, r.key);

// —— 停在哪 ——

/** wrong：说出了事 */
interface Words { text: string; at: number; wrong?: true }
const wordsOf = (e: SessionEvent): Words => ({ text: besidesTask(wordsIn(e)).slice(0, 200), at: e.time! });
/** 一段会话里它自己说的最后一句；没写时刻的不算 */
export function lastSaid(events: readonly SessionEvent[]): Words | undefined {
  const last = [...events].reverse().find((e) => e.type === 'assistant/message' && e.time && wordsIn(e).trim());
  return last && wordsOf(last);
}
/** 人问的哪一句，它没答完就停在那里了（停没停由叫的人看）。从最后往回看：先见到人问的，就是那一件；先见到它答完的、或者人自己按了停，是 undefined。
 *  替他转的、别的智能体、定时提醒来的不算人问的。都没见到是 null：说不准，更早的不在这一段里 */
export function unanswered(events: readonly SessionEvent[]): SessionEvent | null | undefined {
  for (const e of [...events].reverse()) {
    if (answered(e) || (e.type === 'user/message' && wordsIn(e).startsWith('[Request interrupted by user'))) return undefined;
    if (e.type === 'user/message' && saidIn(e)?.by === 'person') return e;
  }
  return null;
}
/** 它每一轮的收尾，新的在前，和那一轮是谁叫它做的（这一段里没见到的空着；他叫它做的，中途别人插了话，做完的还是给他看的）。done：翻到人说话的地方了。
 *  人开过口、智能体替人开过口的，那以前它问的就都回过了（past），别的智能体、定时的插进来，宿主自己叫它接着做，都不算回。
 *  智能体替他开口以前说完的，他照样没看过，接着往前收；到他本人开口为止 */
function closings(events: readonly SessionEvent[]): { all: { e: SessionEvent; by?: By; past?: true }[]; done: boolean; him: boolean; spoke?: number } {
  const all: { e: SessionEvent; by?: By; past?: true }[] = [];
  let spoke: SessionEvent | undefined, him = false, round: typeof all = [];
  for (const e of [...events].reverse()) {
    const by = e.type === 'user/message' ? saidIn(e)?.by : undefined;
    if (e.time && answered(e)) {
      if (round[0]?.by) round = [];
      round.push({ e, ...(spoke ? { past: true } : {}) });
      all.push(round[round.length - 1]);
    }
    if (by) for (const x of round) if (!x.by || by === 'person') x.by = by;
    if (by === 'person' || by === 'deputy') spoke ??= e;
    if (by === 'person') { him = true; break; }
  }
  return { all, done: !!spoke, him, ...(spoke ? { spoke: spoke.time } : {}) };
}
/** 停在哪。said：它自己说的最后一句；left：人问了、它没答完的那一句；asks：它在等人回话的那一句；spoke：最近一次有人（或者替人的）对它说话是几时；
 *  wrong：最后这句说出了事；calm：最后这句没有要他看的，是哪一种，result 是它前面最近一次有的；whole：它的记录从头到尾都在这一段里，没见到的就是没有 */
export interface Tail { said?: Words; left?: Left; asks?: Asks; spoke?: number; calm?: Quiet; wrong?: true; result?: Words; whole?: true }
/** 整段都读到了的，才给现成的回答：没看全就点，说不清答的是什么 */
export const answerable = ({ replies, ...ask }: Ask, text: string, cut: boolean): Omit<Asks, 'at'> => ({ ...ask, ask: ask.ask.slice(0, 200), ...(cut ? {} : { whole: text.trim(), ...(replies ? { replies } : {}) }) });
/** 照一段会话看它停在哪。sure：人问没问过、它答没答完都看清了；没看清的，更早问的那句可能不在这一段里，不拿它盖掉看得更全的那一次。
 *  more：这一段里没有一件要他看的，也没翻到他本人说过话，更早的说不定有 */
export function tailOf(events: readonly SessionEvent[]): { tail: Tail; sure: boolean; more: boolean } {
  const ask = unanswered(events), { all, done, him, spoke } = closings(events);
  const read = all.map(({ e, by, past }) => { const text = wordsIn(e), found = taskIn(text); return { e, by, past, task: found?.task, text: found ? found.rest : text }; });
  // 新写的一份「当前任务」顶掉旧的：旧的那份里「建议改成」「下一步」等人回的不算了，话里问的还算
  const fresh = read.find((x) => x.task);
  let asks: Asks | undefined;
  for (const [n, { e, by, past, task, text }] of read.entries()) {
    if (past) break;
    // 智能体叫它做的、替他转的，收尾里的「你」说的是那一位；点了他的名才是在问他（和 owner-asks.ts 一样）
    const own = e === fresh?.e ? task : undefined, agent = by === 'agent' || by === 'deputy';
    // 四行里只看这两处：「能动什么」「做成什么样」里提到人的不是在问
    const inText = own?.offer ? undefined : askIn(text, agent), found = own?.offer ? { ask: own.offer } : inText ?? (own && askIn(nextOf(own)[1], agent));
    // 「下一步」里问的，摆不出它前后说了什么，不给现成的回答
    if (found) { asks = { ...answerable(found, text, !inText || e.content.some((b) => b.cut)), at: e.time!, ...(own?.offer ? { task: own } : !inText ? { step: true as const } : n ? { past: true as const } : {}) }; break; }
  }
  const quiet = (x: typeof read[number]) => quietOf(x.text, x.by), wrong = (x: typeof read[number]) => (troubled(x.text) ? { wrong: true as const } : {});
  const calm = read.length ? quiet(read[0]) : undefined, result = calm && read.find((x) => (x.by ? !quiet(x) : troubled(x.text)));
  return {
    sure: done && ask !== null, more: !!calm && !result && !him,
    tail: { said: lastSaid(events), ...(ask?.time ? { left: { ask: saidIn(ask)!.text.slice(0, 200), at: ask.time } } : {}), ...(asks ? { asks } : {}), ...(spoke ? { spoke } : {}), ...(calm ? { calm } : read.length ? wrong(read[0]) : {}), ...(result ? { result: { ...wordsOf(result.e), ...wrong(result) } } : {}) },
  };
}
/** 清单上的一句最多带这么长；满了的，多半后面还有 */
const SAID_MAX = 2000;
/** 清单带来的最后一句看得出它停在哪：是不是在等人回话，有没有要他看的，是不是说出了事 */
const tailIn = ({ said }: Row): Tail => {
  if (!said?.at) return {};
  const found = askIn(said.text), calm = quietOf(said.text, undefined, true);
  return found ? { asks: { ...answerable(found, said.text, said.text.length >= SAID_MAX), at: said.at } } : calm ? { calm } : troubled(said.text) ? { wrong: true } : {};
};
/** 刚问的一句先等它这么久：叫醒、排上队都要一会儿 */
export const SOON = 60_000;
/** 目标在转的，问的只是要不要接着做：下一轮它自己就接着做，不用他答。目标停了、满轮了，再提 */
export const goesOn = ({ goal }: Pick<Row, 'goal'>, a: Asks): boolean => goal?.state === 'active' && asksToGoOn(a);
/** 清单上的一行，添上去会话里看到的；at 是看的时候清单上的时刻。那以后它又说过话、或者正在干活，看到的就不作数了。
 *  最后这句没有要你看的、它前面还有一次你没看过的，这一行写那一次的；看过了的留在 result 里，正开着的那一行还要用。停在弹窗上的，点了「不用管了」、按过停以后又动过才再提；那台说了框是几时弹出来的，换了一个框才再提 */
export function withTail(r: Row, tail: (Tail & { at?: number }) | undefined, m: Marks, now = Date.now()): Row {
  const { left, asks, calm, wrong, result }: Tail = !resting(r) ? {} : tail && (r.said?.at ?? 0) <= (tail.at ?? 0) ? tail : far(r) ? tailIn(r) : {}, dropped = m.seen[`${r.key} left`] ?? 0, gone = Math.max(dropped, m.seen[`${r.key} stopped`] ?? 0);
  const ask = asks && asks.at > dropped && !goesOn(r, asks) ? stillAsks(asks, r.key, m) : undefined;
  const said = result && result.at > seenTo(m, r.key) && lasts(result, result.wrong, now) ? result : undefined;
  // 说了不用管的，哪天停在那一件上动不了了，照样提
  const waiting = r.waiting?.map((w) => { const told = m.seen[`${r.key} drop asked ${askedKey(w)}`] && !blocks(r, w) ? Infinity : m.seen[`${r.key} told asked ${askedKey(w)}`]; return told ? { ...w, told } : w; });
  const box = r.dialog_since ?? (r.state === 'stopped' && r.why === 'dialog' && !fromWeb(r) && !r.waiting?.some((w) => blocks(r, w)) ? r.at ?? now : 0);
  return { ...r, ...(waiting ? { waiting } : {}), said: said ?? r.said ?? tail?.said, ...(left && now - left.at >= SOON && left.at > Math.max(gone, m.since) ? { left } : {}), ...(ask ? { asks: ask } : {}), ...(calm && !said ? { calm, ...(result ? { result } : {}) } : {}), ...((said ? said.wrong : wrong) ? { wrong: true } : {}),
    ...(box > gone ? { dialog: box } : {}) };
}
/** 清单上的一行，添上从记录里认出来、它停下来让人选的那一次。以后有人说过话的不作数；停下了的，也不再等人选。
 *  0.8.31 起那台自己说得出停在哪几题上（也说得出目标），还等着的照清单，不看记录：刚问的、刚答的，两边会差几秒。它只写了一句、没给选项的，才还照记录。
 *  他回过话、点了「不用管了」的（told）：还在等的留着，窗口里要写它几时才读得到；过了时间的不提。那以后它又在问别的，写新的那句 */
/** 停在哪道题上，那台自己说得出来（说得出目标的，都带着题目的编号）：以它说的为准，不去记录里认 */
export const tellsAsks = (r: Pick<Row, 'goal' | 'waiting'>): boolean => r.goal !== undefined && !r.waiting?.some((w) => !w.questions);
export function withChoice(r: Row, saw: Pick<Tail, 'spoke'> & Looked | undefined, m: Marks): Row {
  const choice = saw?.choice;
  if (!choice || (saw.spoke ?? 0) > choice.at || (!choice.over && (tellsAsks(r) || resting(r))) || (choice.over && (r.asks?.at ?? 0) > choice.over)) return r;
  if (choice.at > seenTo(m, `${r.key} left`)) return { ...r, choice };
  // 节点也说它停在这里问人（0.8.30 起）：他回过了，就不再当成在等他
  return choice.over ? r : { ...r, ...(r.waiting?.length ? { state: 'working', why: undefined, waiting: undefined } : {}), choice: { ...choice, told: true } };
}
/** 过了时间、没人选的，别的会话替他答了的，你看过就不再提；正开着的按打开那一刻算，不在眼前收走 */
export function stillAsked(r: Row, { marks, open }: Pick<Look, 'marks' | 'open'>): Row {
  const from = r.key === open?.key ? open.from : seenTo(marks, r.key), over = !!r.choice?.over && r.choice.over <= from, handled = r.handled?.filter((h) => h.at > from);
  return over || handled?.length !== r.handled?.length ? { ...r, ...(over ? { choice: undefined } : {}), handled: handled?.length ? handled : undefined } : r;
}
/** 正开着、还留在原来位置的：打开时写着前面那一次的，看过了也还写那一次的，不在眼前换成例行的那句、挪进收着的那一行 */
export const stillTold = (r: Row, { open, now = Date.now() }: Look): Row =>
  (r.key === open?.key && open.stay && r.result && r.result.at > open.from && lasts(r.result, r.result.wrong, now) ? { ...r, said: r.result, calm: undefined } : r);
/** 在等他选的，或者没等到、他还不知道的 */
export const choosing = ({ choice }: Pick<Row, 'choice'>): Choice | undefined => (choice?.told ? undefined : choice);

// —— 清单 ——

/** 清单的几段，按要不要人管排：你钉的、等你的、说完了你还没看的在前；没有要你看的（定时说一声没有变化的、智能体之间的）收成一行；空着的、三天没动的、窗口关掉了的在最后 */
const PARTS = [['pinned', '常用'], ['waiting', '等你'], ['unread', '说完了你还没看'], ['routine', '例行的、智能体之间的'], ['stopped', '停了'], ['lost', '断了'], ['working', '在干活'], ['other', '其他'], ['idle', '空着'], ['old', '三天没动的'], ['closed', '没开着']] as const;
export type Part = typeof PARTS[number][0];
const titleOf = (part: Part): string => PARTS.find(([k]) => k === part)![1];
const STATES = ['stopped', 'lost', 'working', 'idle'] as const;
/** 清单怎么看。open：正开着的那个，stay 是打开时它还没看过、要留在原来的位置，from 是打开时看到了哪一刻 */
export interface Look { marks: Marks; find?: string; open?: { key: string; stay: boolean; from: number }; now?: number }
/** 算不算没看过。正开着的，窗口里就看得到它说了什么：打开时没看过的留在原来的位置，点下一个才走，不在手底下挪；别的不算。钉住的本来就不挪 */
const isNew = (r: Row, { marks, open, now }: Look): boolean => (r.key === open?.key ? open.stay && !marks.pins.includes(r.key) : unread(r, marks, now));
/** 多久没动算三天没动。一行里的时间按天四舍五入，满两天半就写「3 天前」：照它算，写着「3 天前」的不会还留在空着里 */
const OLD = 60 * HOUR;
const recent = (r: Row, now: number): boolean => now - (movedAt(r) ?? 0) < OLD;
/** 停下了；停着、可是宿主到点会自己接着转的，一轮做到一半被打断的（多半是人按停的、关掉的），也是歇着 */
const idle = (r: Row): boolean => r.state === 'idle' || (r.state === 'stopped' && (healing(r) || r.why === 'interrupted'));
/** 它自己此刻怎样：在干活、停了、断了、空着、没开着。有没有事等他、他看没看过，都不影响 */
const selfOf = (r: Row): Part => (isClosed(r) ? 'closed' : unheard(r) ? 'lost' : idle(r) ? (stuck(r) ? 'stopped' : 'idle') : STATES.find((s) => s === r.state) ?? 'other');
/** 该在哪一段；钉没钉另算。有事等他的都在「等你」，不因为它在干活就掉下去。停了、断了三天的不再占红的，和别的三天没动的在一起；窗口关掉了的，多久没动都在它自己那一段 */
export function partOf(r: Row, look: Look): Part {
  const now = look.now ?? Date.now(), self = selfOf(r);
  if (needsOf(r, now).length) return 'waiting';
  // 别的会话替他答了一件的，收尾再平常也要他看一眼
  if (self !== 'lost' && idle(r) && isNew(r, look)) return r.calm && !r.handled ? 'routine' : 'unread';
  return self === 'working' || self === 'closed' || recent(r, now) ? self : 'old';
}

// —— 等他本人的 ——

/** 一个会话里等他本人的一件。permit：动手前等他批的一步；choice：让他选的几题，choose：在这里就答得了的，编号和每一题都在；asked：它问的、记着等他定的；dialog：它自己的窗口里弹着一个框，只能到那台上去点；unsent：他说的话没送进去；todo：请他办的事；draft：替他拟好的话；left：他问了没答完的；asks：它最后在问他的。
 *  ask：清单上写的那一句，alone：单独摆出来时怎么写，about：那句太短、单看不懂的，它前面说的；options、rest：几样选项、到哪去答；
 *  replies：能直接点的几个回答，whole：点之前给他看的整段（没有的，ask 就是全部）；past：它后来又说了别的，这一件是以前问的；more：更早还有几件没答，没单独摆出来；
 *  at：从几时等起；until：到几时为止；stops：不答这一件，它就停在那里动不了 */
export interface Need { key: string; kind: 'permit' | 'choice' | 'asked' | 'dialog' | 'unsent' | 'todo' | 'draft' | 'left' | 'asks'; ask: string; alone?: string; about?: string; options: readonly Option[]; rest: string; choose?: Keyed; replies?: readonly Reply[]; whole?: string; past?: true; more?: number; at: number; until?: number; stops?: boolean }
/** 歇着，最后那句在问他，或者他问的没答完；三天没动的不算 */
const hangs = (r: Row, now: number): boolean => r.state === 'idle' && !!(r.left || r.asks) && recent(r, now);
/** 期限写成字的：只写了哪天的，算到那天结束；认不出是几时的，没有 */
function endOf(by = ''): number | undefined {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(by.trim()) ?? [], at = Date.parse(by);
  return Number.isNaN(at) ? undefined : y ? new Date(+y, +m - 1, +d + 1).getTime() - 1 : at;
}
/** 节点给的一件最多这么长；满了的，多半后面还有 */
const WHAT_MAX = 500;
/** 它用平常的话问他的一件，摆出来是什么样 */
export const needOfAsk = (a: Asks, more: Partial<Need> = {}): Need => ({
  kind: 'asks', key: `asks ${a.at}${a.part ? ` ${tagOf(a.ask)}` : ''}`, at: a.at, ask: `${a.task ? '建议改成：' : ''}${plain(a.ask)}`, options: [], rest: '',
  ...(a.about ? { about: `前面说的是：${a.about}` } : {}), ...(a.whole ? { whole: a.whole } : {}), ...(a.replies ? { replies: a.replies } : {}), ...more,
});
/** 等他本人的几件，最要紧的在前：等他批的几步（照它问的先后），别的不答它就动不了的，再是有期限的、近的更前，其余新挂的在前——清单上只写得下一件，后来的急事不能被早先放着没理的盖住 */
export function needsOf(r: Row, now = Date.now()): Need[] {
  const all: Need[] = [], choice = choosing(r), { left, asks } = r;
  const add = (kind: Need['kind'], id: string | number, at: number | undefined, ask: string, more: Partial<Need> = {}) => { all.push({ kind, key: `${kind} ${id}`, at: at ?? movedAt(r) ?? 0, ask, options: [], rest: '', ...more }); };
  for (const p of r.permits ?? []) add('permit', p.key, p.at, permitLine(p), { stops: true });
  const some = (questions: readonly Question[]) => ({ options: questions[0]?.options ?? [], rest: questions.length > 1 ? `一共 ${questions.length} 题` : '' });
  for (const w of r.waiting ?? []) if (w.questions) add('choice', w.key!, w.since, plain(w.questions[0].question), { ...some(w.questions), ...(w.until ? { until: w.until } : {}), stops: blocks(r, w), choose: { key: w.key!, questions: w.questions } });
  if (choice) {
    const { questions, over, until } = choice, ask = plain(choiceText(choice));
    add('choice', choice.at, over ?? choice.at, ask, { ...some(questions), ...(over ? { alone: `没人答，它已经自己往下做了：${ask}` } : { until, stops: true }) });
  }
  // 正停在一道题上的，节点也说它停在这里问人：是同一件
  if (!choice || choice.over) r.waiting?.forEach((w) => {
    if (w.questions) return;
    // 从全景回过了，等它读到、自己收起来；它后来又说过话、还挂着的，再提
    const stands = !!w.told && resting(r) && (r.said?.at ?? 0) > w.told;
    if (w.told && !stands) return;
    const { text, options, rest } = askedIn(w), until = endOf(w.by), stops = blocks(r, w), replies = stops || stands || w.what.length >= WHAT_MAX ? [] : repliesTo(w.what);
    // 单独摆出来的，几号前另有一栏写着。回过、又提起来的，算另一件：单子上收走的是上一次那件
    add('asked', `${askedKey(w)}${stands ? ' still' : ''}`, w.since, text, { options, rest, ...(until ? { until, alone: askedIn({ what: w.what }).text } : {}), ...(replies.length ? { replies } : {}), ...(stands ? { about: `你 ${clockOf(w.told!, now)} 回过它，它还挂着` } : {}), stops });
  });
  // 框挂了多久，清单上写在签后面（beside）；写了的，这一行只写办了会怎样
  if (r.dialog) add('dialog', r.dialog_since ?? '', r.dialog, boxText(r, now) ? CLICK_IT : AT_DIALOG, { alone: AT_DIALOG, stops: r.state === 'stopped' && r.why === 'dialog' });
  // 会话歇着、话却一直没进去的，那台说得出卡在哪。停在一道题、一个框上的，要他点的就是那一件，不另算一件；那台好几分钟没报过的，说不准
  const held = r.stuck && !unheard(r) && !(r.stuck.why === 'dialog' && all.some(({ kind, stops }) => stops || kind === 'dialog')) ? heldIn(r.stuck.why) : undefined;
  if (unsent(r)) add('unsent', r.closed_at ?? '', r.closed_at, `你说的话没送进去，${isClosed(r) ? '它的窗口关了' : '那台停了「替你打字」'}`);
  else if (held) add('unsent', `stuck ${r.stuck!.since}`, r.stuck!.since, `你说的话还没送进去：${held.at}`, { rest: `${held.go}，话自己会进去。` });
  for (const { id, by, at, todo } of r.held ?? []) if (todo) add('todo', id, at, todo.title, { until: todo.by }); else add('draft', id, at, draftText({ by }));
  const hung = hangs(r, now), last = hung && !left ? asks : undefined;
  // 他问了、它没答完的：上面一件都没有才算，免得一件事数成两件
  if (hung && left && !all.length) add('left', left.at, left.at, `问的是：${plain(left.ask)}`, { alone: `没答完就停了，问的是：${plain(left.ask)}` });
  // 它用平常的话问他的：最后那句正问着的，和以前问过、他还没答的
  const owed = [...(last ? [last] : []), ...(r.owed ?? []).filter((a) => a.at !== last?.at)].filter((a) => !drafted(a, r)).flatMap((a) => alone(a, r) ?? []);
  owed.forEach((a, n) => all.push(needOfAsk(a, { ...(a.at === last?.at && !a.past ? {} : { past: true }), ...(n === owed.length - 1 && r.older?.length ? { more: r.older.length } : {}) })));
  const rank = ({ kind, stops }: Need): number => (kind === 'permit' ? 0 : stops ? 1 : 2);
  // 窗口关掉了的，它问过的、停在那里等他点的、替他拟好的话，都要等它再打开才办得了，先不提；请他办的事和它开没开着无关，没送进去的话现在就能撤回
  return all.filter(({ kind }) => kind === 'todo' || kind === 'unsent' || !isClosed(r)).sort((a, b) => rank(a) - rank(b) || (a.kind === 'permit' ? a.at - b.at : (a.until ?? Infinity) - (b.until ?? Infinity) || b.at - a.at));
}
/** 在别处能不能直接回它，不用进它的窗口：说得了话、叫得醒、没停在弹窗上，也没有等他批的。别的电脑上的，那台要认他本人的话（voice） */
export const canReply = (r: Row, m: Marks, voice?: boolean): boolean => !elsewhere(r) && r.why !== 'dialog' && !r.permits?.length && !helpless(r) && !stillAsleep(r, m) && (!far(r) || !!voice);
/** 摆出来的不挪位置，后来的接在后面：手上正要点的不会跳走 */
export const inPlace = <T extends { key: string }>(was: readonly string[], now: readonly T[]): T[] => [...was.flatMap((key) => now.filter((x) => x.key === key)), ...now.filter((x) => !was.includes(x.key))];
/** 它真停下来等他，不答就动不了：最后那句在问他，或者停在一道题、一个弹窗上。问过以后又办了别的，不算停着。那台好几分钟没报过的，说不准 */
const halted = (r: Row, now: number): boolean => !unheard(r) && ((hangs(r, now) && !!(r.left || !r.asks?.past)) || needsOf(r, now).some((n) => n.stops));
/** 有几件等他，另放一个小标。只有一件、签上又写着「停着等你」的，不再说一遍 */
export const countText = (r: Row, now = Date.now()): string => { const n = needsOf(r, now).length; return n > 1 || (n && !halted(r, now)) ? `${n} 件等你定` : ''; };
/** 点过去办什么。这里回不了话的，只能去看 */
export const goOf = (r: Row, { kind }: Need): string => (elsewhere(r) || kind === 'dialog' || kind === 'unsent' ? '去看' : kind === 'permit' ? '去批' : kind === 'choice' ? '去选' : kind === 'draft' ? '去发' : '去回话');

/** 一种状态一种颜色，全站只认这一张表：橙是停着等你（还有几件等你定的小标），绿是在干活，红是停了、断了，蓝是说完了你还没看；不在表里的不上色。每一档用模板的哪几个颜色，在 index.css 的 .wm-state */
export type Tone = 'waiting' | 'working' | 'broken' | 'unread' | 'plain';
const TONES: Partial<Record<Part, Tone>> = { waiting: 'waiting', working: 'working', stopped: 'broken', lost: 'broken', unread: 'unread' };
export const toneOf = (part: Part): Tone => TONES[part] ?? 'plain';

const WHY: Record<string, string> = { limit: '额度用完', error: '出错', dialog: '在等你答', exited: '进程没了', interrupted: '上一轮中断了' };
/** 额度用完的，那一家说了几时恢复就接着写；过了那个时刻的，说一声就能接着做 */
const whyText = ({ why, until }: Row, now: number): string => (why ? WHY[why] ?? why : '') + (why === 'limit' && until ? `，${clockOf(until, now)} ${until > now ? '恢复' : '已经恢复'}` : '');
/** 这两种先要修好，在那以前说什么它都做不了 */
const NO_KEY = '模型的凭据不能用', NO_MODEL = '它用的模型没有了';
/** 上一轮怎么断的：DSH 的代号（它的 LLM_FAILURE_CODES）和节点加的两个（interrupted、max-tokens），按意思归成几类 */
const BROKE: readonly (readonly [RegExp, string])[] = [
  [/^(AUTH|(INVALID|MISSING)_CREDENTIAL|NO_CREDENTIAL_STORE|ACCOUNT_(SIGN_IN_REQUIRED|TOKEN_INVALID)|HTTP_40[13])$/, NO_KEY],
  [/^(UNKNOWN_MODEL|MODEL_UNSUPPORTED|NO_ADAPTER)$/, NO_MODEL],
  [/^(RATE_LIMIT|HTTP_429)$/, '模型限流'],
  [/^(ACCOUNT_)?QUOTA$/, '模型的额度用完'],
  [/^CONTEXT_WINDOW_EXCEEDED$/, '上下文满了'],
  [/^max-tokens$/, '一次写得太长，被截断'],
  [/^interrupted$/, '做到一半，那台停过'],
  [/^(SERVER|TIMEOUT|TRANSPORT|STREAM_CLOSED|(EMPTY|MALFORMED|INVALID)_RESPONSE|PI_AI_ERROR|HTTP_5\d\d)$/, '模型断了'],
  // 那台自己也没认出是什么
  [/^(UNKNOWN|error)$/, WHY.error],
];
const brokeText = (code: string): string => BROKE.find(([re]) => re.test(code))?.[1] ?? `${WHY.error}（${code}）`;
export const helpless = ({ failed }: Pick<Row, 'failed'>): boolean => !!failed && [NO_KEY, NO_MODEL].includes(brokeText(failed));

/** 目标停着，是哪一种停：他按停的；那台重启过、它睡过、上一轮断了；它自己说做不下去；轮数用完 */
const STANDS: Record<string, string> = { paused: '目标按停了', disarmed: '目标停着', blocked: '它说目标做不下去', 'round-limit': '目标的轮数用完了' };
/** 停着、可是宿主到点会自己接着转的：不用他管 */
const healing = ({ goal }: Pick<Row, 'goal'>): boolean => goal?.state === 'stopped' && !!goal.pickup?.next && !goal.pickup.over;
/** 还在转、可是自己歇着的：没事可做，或者连着几轮停在同一句报错/同一处上。到点接着转，不用他管 */
const RESTS = new Map([
  ['rest', ['目标歇着', '再看']],
  ['same-error', ['同一个工具连着出错，目标歇着', '再试']],
  ['same-mark', ['连着几轮停在同一处，目标歇着', '再看']],
]);
const napping = ({ goal }: Pick<Row, 'goal'>): boolean => goal?.state === 'active' && !!goal.pickup?.next;
/** 停下的目标，宿主几时自己接、接没接成；接回了的，也写一句断过；歇着的，写明几时再看 */
function pickupLine({ state, pickup }: Goal, now: number, broke: string): string {
  if (!pickup) return '';
  const { times, at, next, over, why = '' } = pickup, rest = RESTS.get(why);
  if (state === 'active' && next) {
    const [say, then] = rest ?? RESTS.get('rest')!;
    return `${say}，${clockOf(next, now)} ${then}`;
  }
  if (state === 'active') return rest || !at ? '' : `模型断过，${clockOf(at, now)} 已自动接回`;
  if (next && !over) return why.startsWith('restart') ? `那台重启过，${clockOf(next, now)} 自动接着做` : `${broke}，${clockOf(next, now)} 自动接回（第 ${times + 1} 次）`;
  if (why === 'restart-old') return '那台停了太久，没有自动接，等你处理';
  if (why === 'restart-twice') return '那台连着重启，没有自动接，等你处理';
  return over ? `${broke}，自动接了 ${times} 次没成，等你处理` : '';
}
/** 它的目标走到哪；没有目标的、做完了的不写。broke：上一轮怎么断的 */
export function goalLine(goal?: Goal | null, now = Date.now(), broke = '模型断线'): string {
  if (!goal || goal.why === 'complete') return '';
  const picked = pickupLine(goal, now, broke), rounds = `${goal.rounds}/${goal.maxRounds} 轮`;
  return goal.state === 'active' && !napping({ goal }) ? [`目标在转 ${rounds}`, picked].filter(Boolean).join(' · ') : picked ? `${picked} · ${rounds}` : `${STANDS[goal.why!] ?? STANDS.disarmed} ${rounds}`;
}
const goalOf = (r: Row, now: number): string => goalLine(r.goal, now, r.failed && brokeText(r.failed));
/** 目标没做完、停在那里，要他说一声才接着转。他自己按停的、宿主会自己接的不算 */
const stuck = (r: Row): boolean => r.goal?.state === 'stopped' && r.goal.why !== 'complete' && r.goal.why !== 'paused' && !healing(r);

/** 在干活的，记录这么久没动过就要写出来：可能在跑一件长的，也可能卡住了，和正常干活的要看得出区别 */
const STILL = 5 * 60_000;
/** 别的机器报来的：读这份清单时，那台已经这么久没报过，它这会儿在做什么说不准。给最后一次报是几时。节点要过十五分钟才写断了 */
export const unheard = ({ machine, asked }: Pick<NodeList, 'machine' | 'asked'>): number | undefined => (machine?.seen_at && asked && asked - machine.seen_at >= STILL ? machine.seen_at : undefined);
/** 多久没有新记录；停在一道题上的不算，窗口里有个框等他点的不算，回过话了、等它读到的也不算。写一段长回答、跑一条很久的命令时都不添记录，所以只说没有新记录，不说卡住了 */
const still = (r: Row, now: number): string =>
  (r.state === 'working' && r.at && now - r.at >= STILL && !r.dialog_since && !(r.choice && !r.choice.over) && !halted(r, now) ? `${waited(new Date(r.at).toISOString(), now)}没有新记录` : '');
/** 窗口里的框等他点了多久。那台好几分钟没报过的，框还在不在说不准，不写 */
const boxText = (r: Row, now: number): string => (r.dialog_since && !unheard(r) ? `有个框等你点，已经 ${waited(new Date(r.dialog_since).toISOString(), now)}` : '');
const besides = (r: Row, now: number): string => {
  const heard = unheard(r);
  return [heard ? `这台 ${waited(new Date(heard).toISOString(), r.asked)}没报了` : still(r, now), goalOf(r, now)].filter(Boolean).join(' · ');
};
/** 状态签：几个字、一种颜色。state：说的是哪一种；quiet：写着在干活，可是很久没有新记录了 */
export interface Badge { text: string; tone: Tone; state: Part; quiet?: true }
const SIGNS: Partial<Record<Part, string>> = { waiting: '停着等你', unread: '还没看' };
/** 没有要他看的，写明是哪一种 */
const CALM: Record<Quiet, string> = { relay: '智能体之间', same: '没有变化', ack: '应了一声' };
/** 签只说它自己此刻怎样：有事等他、它还在干活的，写在干活，几件另放小标；真停下来等他答的才写「停着等你」 */
export function badgeOf(r: Row, look: Look): Badge {
  const part = partOf(r, look);
  return part === 'waiting' ? signOf(r, look.now) : signed(r, part, look.now ?? Date.now());
}
/** 有事等他的那几个，签上写什么：和他看没看过无关，全景的单子也用 */
export const signOf = (r: Row, now = Date.now()): Badge => signed(r, halted(r, now) ? 'waiting' : selfOf(r), now);
const signed = (r: Row, state: Part, now: number): Badge => {
  // 三天没动的照旧写它停了还是空着，只是不上色
  const self = state === 'old' ? selfOf(r) : state;
  return { text: self === 'other' ? r.state : self === 'idle' && healing(r) ? '等着接回' : self === 'idle' && napping(r) ? '歇着' : self === 'routine' ? CALM[r.calm!] : SIGNS[self] ?? titleOf(self), tone: toneOf(state), state, ...(state === 'working' && still(r, now) ? { quiet: true } : {}) };
};
/** 签后面接着写的：为什么停、窗口里的框等他点了多久、目标走到哪、还剩几分钟，签上已经说了的不写 */
export function beside(r: Row, now = Date.now()): string {
  if (isClosed(r)) return [r.closed_at ? `${clockOf(r.closed_at, now)} 关的` : '', besides(r, now)].filter(Boolean).join(' · ');
  const choice = choosing(r), stands = r.waiting?.find((w) => w.questions && blocks(r, w)) ?? (choice?.over ? undefined : choice);
  if (stands) return [stands.questions!.length > 1 ? `${stands.questions!.length} 题` : '', stands.until ? leftText(stands.until, now) : ''].filter(Boolean).join(' · ');
  // 很久没报的，停下来的原因是那时候的；停在弹窗上的，签上写着「停着等你」、或者后面写着框挂了多久，也不用再说一遍
  const box = boxText(r, now), why = unheard(r) || (r.why === 'dialog' && (box || halted(r, now))) || (r.goal && pickupLine(r.goal, now, '')) ? '' : r.why === 'error' && r.failed ? brokeText(r.failed) : whyText(r, now);
  return [choice ? '没人答，它已经自己往下做了' : '', r.left ? '没答完就停了' : '', why, box, besides(r, now)].filter(Boolean).join(' · ');
}

/** 清单里那一句只写字：标题号、加粗、代码、链接、表格这些写法去掉 */
export const plain = (text: string): string => text
  .replace(/^[\s|:-]+$/gm, ' ')
  .replace(/^\s*(?:#{1,6}|[>*+-])\s+/gm, '')
  .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
  .replace(/```\w*|\*\*|`/g, '')
  .replace(/[\s|]+/g, ' ').trim();

/** 点了现成的回答，答的是哪一件：引它写着的那句，长的只引开头。发的时候照它写（todo-view.ts 的 replyText），认的时候照它比（owner-asks.ts 的 stillOpen） */
export const quoteOf = (text: string): string => { const what = inner(text); return what.length > 40 ? `${what.slice(0, 40)}…` : what; };

/** 引一句原话放进「」里：原话里自己的引号换成里层的 */
const inner = (text: string): string => plain(text).replace(/[「」]/g, (c) => (c === '「' ? '『' : '』'));
/** 别的会话替他答了的一件怎么写：谁、怎么答的，照它的原话引（那句里的「你」说的是会话）。名字后面的说明（「（替属主说）」）去掉，以字母、数字结尾的隔开一格 */
export const answeredBy = ({ who, text }: Pick<Handled, 'who' | 'text'>): string => `${who.replace(/（[^（）]*）$/, '').replace(/\w$/, '$& ')}替你答了：「${inner(text)}」`;

/** 清单里等他发的草稿怎么写 */
export const draftText = ({ by }: { by: string }): string => `${by}替你拟了一句，等你发`;
/** 等你定的一件事：有期限的先写期限 */
export function askText({ what, by }: { what: string; by?: string }): string {
  const day = by && /^\d{4}-(\d\d)-(\d\d)/.exec(by);
  return by ? `${day ? `${Number(day[1])}月${Number(day[2])}日` : by}前 · ${what}` : what;
}

/** 等你定的一件事，拆成：问的那句、几样选项、到哪去答。没给选项的只有那句 */
export const askedIn = (w: { what: string; by?: string }): { text: string; options: readonly Option[]; rest: string } => {
  const it = offeredIn(w.what);
  return { text: askText({ ...w, what: it?.question ?? w.what }), options: it?.options ?? [], rest: it?.rest ?? '' };
};

/** 只知道它自己的窗口里弹着一个框（让它选、批计划、让不让做）：网页点不进那个窗口，写明要到那台上去 */
export const AT_DIALOG = '它的窗口里弹着一个框，等你到那台上去点', CLICK_IT = '到那台上去点，卡着的那一步才往下走';
/** 在这里还说得了话的（boxed），输入框边上一直写着 */
export const AT_BOX = '它的窗口里弹着一个框：这时候说的话先替你留着，框点掉了才送进去；要停下它，也要先点掉那个框。';
/** 等你的：有期限的在前、近的更前（停下来让你选、过了时间就自己往下做的，也是期限）；没有期限的，新的在前（放了两天没理的，不总压在最上面） */
const urgent = (a: Row, b: Row, now: number): number => {
  const [x, y] = [a, b].map((r) => needsOf(r, now)), until = (all: Need[]) => Math.min(...all.map((n) => n.until ?? Infinity)), since = (all: Need[]) => Math.max(...all.map((n) => n.at));
  return (until(x) - until(y)) || since(y) - since(x);
};

/** 按段分好：钉住的按钉的先后，等你的按紧急，别的最近有动静的在前。在干活的一直在动，刚动过的几个按名字排，不在手底下换来换去。没有的段不出现 */
export function parts(rows: readonly Row[], look: Look): { part: Part; title: string; rows: Row[] }[] {
  const words = findWords(look.find ?? ''), pins = look.marks.pins, now = look.now ?? Date.now(), just = now - STILL;
  const moved = (part: Part, r: Row): number => Math.min(movedAt(r) ?? 0, part === 'working' ? just : Infinity);
  const hit = words.length ? rows.filter((r) => hasWords(findText([r.name, r.where, r.place, harnessText(r.harness), r.harness === 'antigravity' ? 'agy' : '', ...(r.waiting ?? []).map((w) => w.what), ...(r.held ?? []).flatMap((d) => [d.by, d.todo?.title ?? '']), r.choice ? choiceText(r.choice) : '', r.left?.ask ?? '', r.asks?.ask ?? '', ...[...(r.owed ?? []), ...(r.older ?? [])].map((a) => a.ask), r.said?.text ?? '']), words)) : rows;
  const order = (part: Part) => (a: Row, b: Row): number => (part === 'pinned' ? pins.indexOf(a.key) - pins.indexOf(b.key)
    : part === 'waiting' ? urgent(a, b, now) : moved(part, b) - moved(part, a) || (part === 'working' ? a.name.localeCompare(b.name, 'zh') : 0));
  return PARTS.flatMap(([part, title]) => {
    const mine = hit.filter((r) => (pins.includes(r.key) ? 'pinned' : partOf(r, look)) === part).sort(order(part));
    return mine.length ? [{ part, title, rows: mine }] : [];
  });
}

/** 没选过时先打开哪个：等你的里头最急的，在这里回不了的往后排；没有就最近说完、你还没看的 */
export function firstUp(rows: readonly Row[], marks: Marks, now?: number): Row | undefined {
  const up = parts(rows.filter((r) => !reportedChat(r)), { marks: { ...marks, pins: [] }, now }).find((g) => g.part === 'waiting' || g.part === 'unread');
  const here = (r: Row): boolean => !!r.waiting?.some((w) => w.questions) || (!elsewhere(r) && needsOf(r, now).some(({ kind }) => kind !== 'dialog' && kind !== 'unsent'));
  return up?.rows.find((r) => (up.part === 'waiting' ? here(r) : r.can.includes('read'))) ?? up?.rows[0];
}

/** 页头的几张小卡：每种状态几个，钉住的也算；有事等他、自己还在干活的，两张上都算。没有要他看的、空着的、没开着的不报。一张都没有的是都空着 */
export const tally = (rows: readonly Row[], look: Look): { part: Part; tone: Tone; n: number; text: string }[] => PARTS.slice(1, -3).flatMap(([part, title]) => {
  const n = part === 'routine' ? 0 : rows.filter((r) => partOf(r, look) === part || badgeOf(r, look).state === part).length;
  return n ? [{ part, tone: toneOf(part), n, text: `个${part === 'waiting' ? '在等你' : title}` }] : [];
});

/** 常用的话：点一下填进输入框，看过再发 */
export const PHRASES = ['按你推荐的做', '接着做', '说说做到哪了、卡在哪', '先别动，等我看完'] as const;
/** 输入框上面那一排。等着他的只有一件、又要他亲手办的，头一句换成「我弄好了」：照建议办，没人替他办得了 */
export function phrasesFor(r: Row, now = Date.now()): readonly string[] {
  const needs = needsOf(r, now), only = needs.length === 1 && !needs[0].past ? needs[0].replies : undefined;
  return only?.length === 1 && only[0].text === DONE ? [DONE, ...PHRASES.slice(1)] : PHRASES;
}
/** 目标的轮数用完了，要他说加几轮，会话自己先加上再接着转 */
export const MORE_ROUNDS = '目标再加 20 轮，接着做。';
/** 他这一句送去之前，先叫那台办的一条目标命令。done、refused：办成了、那台答办不了的时候，写在输入框上面的 */
export interface Plan { readonly command: string; readonly done: string; readonly refused: string }
/** 他说的话都原样送到：不换成别的，也不替他多办一件事。「继续」「接着做」就只做这一轮，停着的目标照旧停着，轮数用完的也不替他加；要它接着转，得是他点了写着「恢复目标」「再加 20 轮」的按钮，或者自己打 /goal。
 *  只有「先别动，等我看完」要先办一件：目标在转的时候，只说一句停不住它，答完这句，那台马上开下一轮。所以先按停目标，再原样说这句。整句就是这几个字才算 */
export function pauseFirst(words: string, goal: Goal | null | undefined): Plan | undefined {
  if (words.trim().replace(/[。！!]$/, '') !== PHRASES[3] || !(goal?.state === 'active' || (goal?.state === 'stopped' && goal.why === 'disarmed'))) return undefined;
  return { command: '/goal pause', done: '目标先按停了，它不会自己开下一轮。', refused: '目标没停住：那台说现在停不了，可能它已经停着，或者做完了。' };
}
/** 常用的话后面，给不给「再加 20 轮」：只有 DSH 停着、轮数用完的，一条命令加不了，要他说一句，它自己加。别家的一条命令就加，写在目标那一行；说了也送不到、做不了的不给 */
export const moreRounds = (r: Row, asleep: boolean): boolean => !far(r) && !!r.goal && spent(r.goal) && standingOf(r).stopped && !r.waiting?.length && !asleep && !helpless(r);
/** 输入框空着、或者里面就是一句现成的（ready：点一下填进去的那几句）：换成这句；写了别的就接在后面 */
export function addPhrase(draft: string, phrase: string, ready: readonly string[] = PHRASES): string {
  const now = draft.trim();
  return !now || ready.includes(now) ? phrase : `${draft.trimEnd()}\n${phrase}`;
}
/** 选项写成的那一句：上一次选的还在里面就原处换掉，他在前后添的字都留着；一样都不选了就拿走 */
export function swapPhrase(draft: string, was: string, now: string, ready: readonly string[] = PHRASES): string {
  if (was && draft.includes(was)) return draft.replace(was, () => now).trim();
  return now ? addPhrase(draft, now, ready) : draft;
}

// —— 它自己写的「当前任务」：最新那份摆在窗口最上面 ——

/** seq、at：写在哪一件事里、几时写的 */
export interface TaskSaid extends Task { readonly seq: number; readonly at?: number }
/** 只认它自己说的话里写的，别人发给它的、它查到的不算。它写完以后人又对它说过话的，「建议改成」不再提：那是在等人回话，回过了 */
export function taskOf(events: readonly SessionEvent[]): TaskSaid | undefined {
  let replied = false;
  for (const e of [...events].reverse()) {
    if (e.type === 'user/message') replied ||= saidIn(e)?.by === 'person';
    if (e.type !== 'assistant/message') continue;
    const task = e.content.flatMap((b) => (b.type === 'text' && b.text && taskIn(b.text)?.task) || []).at(-1);
    if (task) return { parts: task.parts, ...(task.offer && !replied ? { offer: task.offer } : {}), seq: e.seq, ...(e.time ? { at: e.time } : {}) };
  }
  return undefined;
}
/** 几点写的：当天的只写几点，早些的带上哪天，隔了半年以上的才写哪年 */
export function clockOf(at: number, now = Date.now()): string {
  const d = new Date(at), two = (x: number) => String(x).padStart(2, '0'), year = Math.abs(at - now) > 183 * 86_400_000 ? `${d.getFullYear()}年` : '';
  const day = d.toDateString() === new Date(now).toDateString() ? '' : `${year}${d.getMonth() + 1}月${d.getDate()}日 `;
  return `${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}
const CHANGE = '把当前任务改成：';
/** 放进输入框、由人点「发出」的两句：照着改的四行，和它建议改成的那一句 */
export const taskText = ({ parts }: Task): string => [CHANGE, ...parts.map(([name, words]) => `${name}：${plain(words)}`)].join('\n');
export const offerText = (offer: string): string => CHANGE + plain(offer);
/** 这份「当前任务」放得进输入框的几句，原样在里面、他没改过的可以换掉 */
export const taskWords = (task?: Task): string[] => (task ? [taskText(task), ...(task.offer ? [offerText(task.offer)] : [])] : []);

// —— 窗口里的一句话 ——

/** 一件事里说的话；想的、调用的不算 */
export const wordsIn = (e: Pick<SessionEvent, 'content'>): string => e.content.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join('\n');
/** 它说了一句，没有接着调工具：这一轮多半到这里为止。只读了说的话时，这句后面又做了几步写在 steps 里 */
export const answered = (e: SessionEvent): boolean => e.type === 'assistant/message' && !e.steps && !!wordsIn(e).trim() && !e.content.some((b) => b.type === 'tool-call');

/** 它有个目标，最后一次提到时还没做完（第几轮、刚立的）。做完了的、它自己说做不下去的不算 */
export function goalOpen(events: readonly SessionEvent[]): boolean {
  for (const e of [...events].reverse()) {
    const note = e.type === 'user/message' && !e.speaker && /^<goal_([a-z]+)>/.exec(wordsIn(e)), tool = [...e.content].reverse().find((b) => b.type === 'tool-call' && /^(create|update)_goal$/.test(b.name ?? ''));
    if (note || tool) return note ? note[1] === 'round' : tool!.name === 'create_goal';
  }
  return false;
}

/** person：人自己打的字（在它自己的窗口里、经市场、从浏览器登录发的）；deputy：智能体替人说的；agent：别的会话、别的智能体送来的；plan：定时提醒 */
export type By = 'person' | 'deputy' | 'agent' | 'plan';
/** who：谁说的；by：是哪一类；origin：节点写在正文前的来历原文，悬停能看到 */
export interface Said { who: string; by: By; text: string; origin?: string }

/** 市场替人把话送过去用的委托名（server/src/services/seat-sessions.ts 的 SEAT_SESSION_DELEGATE） */
const MARKET = 'WorkBench Market seat sessions';
/** 智能体用自己的名字经市场说的：名字后面服务端加了这几个字（server/src/services/session-agents.ts） */
const ITSELF = /（智能体）$/;
/** 智能体替属主说话时写在最前面的话；后面可以带是哪一个 */
const DEPUTY = /^总调度安排（非属主本人）：\s*(?:【来件：([^】\n]{1,60})】\s*)?/;
/** 没照上面那样写、开头用括号写明不是本人的：「值班调度（甲，非属主本人）：……」「【代发 · 非属主本人】……」「替他转一句（不是他本人发的）：……」。旧版节点上，他说的和别人代转的来历一个样，只能照这个分 */
const NOT_HIM = /^[^\n]{0,60}?[（(【][^）)】\n]*(?:非|不是)[^我）)】\n]{0,6}本人/;
/** 对自己的助理说话时服务端加在前面的那句提醒（ASK_FIRST_LINE） */
const ASK_FIRST = /^【工作台市场·本人对自己的助理】.*?不用问。\s*/;

/** 定时提醒的正文在 JSON 里；读不出来就给原文 */
function scheduled(text: string): string {
  const batch = /^\[SCHEDULE REMINDER BATCH\].*?reminders_json:\s*(\[.*\])\s*$/s.exec(text);
  const one = /^\[SCHEDULE REMINDER\].*?reminder_prompt_json:\s*(".*")\s*$/s.exec(text);
  try {
    if (one) return String(JSON.parse(one[1]));
    if (batch) return (JSON.parse(batch[1]) as { reminder_prompt: string }[]).map((r) => r.reminder_prompt).join('\n\n');
  } catch { /* 太长被截断的 */ }
  return text;
}

/** 团队的路由器往会话里送的单据；没列出来的都写「团队通知」 */
const TEAM: Record<string, string> = { assignment: '团队派单', input: '单上补充', reply: '单上回复', report: '成员回报', question: '成员提问' };

/** 同一台电脑上别的会话发来的：外面有一层信封，写着是谁。一次可能来几封；长的只读到一半，收尾的标签就没有了。信封后面那段给模型看的说明不算话 */
const LETTER = /<cross-session-message\b([^>]*)>(.*?)(?:<\/cross-session-message>|$)/gs;
const ENVELOPE = /^(?:<artifact-content-authored-by-others[^>]*>\s*)?(?:Another Claude session sent a message:\s*)?$/;
function letterIn(text: string, from?: string): Said | null {
  const at = text.indexOf('<cross-session-message');
  if (from !== 'peer' && (at < 0 || !ENVELOPE.test(text.slice(0, at)))) return null;
  const all = [...text.matchAll(LETTER)].map(([, tag, body]) => ({ who: /\sfrom-name="([^"]*)"/.exec(tag)?.[1] || '别的会话发来', body: body.trim() }));
  const names = [...new Set(all.map((l) => l.who))];
  return {
    who: names.length > 1 ? `${names[0]}等 ${names.length} 个会话` : names[0] ?? '别的会话发来', by: 'agent',
    text: all.length ? all.map((l) => (names.length > 1 ? `${l.who}：${l.body}` : l.body)).join('\n\n') : text,
  };
}

/** 他打开了开关的智能体对窗口说的：那台在最前面固定接的一行。名字照节点核过的写，这一行只收起来 */
const BY_ITSELF = /^（智能体「[^」\n]{1,64}」发来的，不是属主本人说的[^）\n]{0,60}）\s*/;
/** 收起那一行，只剩它说的 */
export const bareWords = (text: string): string => text.replace(BY_ITSELF, '');

/** 会话里「用户」那一侧的一句话到底是谁说的。节点写明了是人说的（0.8.29 起）照它写；没写明的，来历在正文前面，这里认出来、从正文里拿掉 */
function saidBy(text: string, from?: string, speaker?: SessionEvent['speaker']): Said {
  // 他批准过的智能体替他说的：会话照着办，页面上不写成他本人说的
  if (speaker?.via !== undefined) return { who: `${speaker.via || '智能体'}（替属主说）`, by: 'deputy', text, ...(speaker.note ? { origin: speaker.note } : {}) };
  const itself = speaker?.kind === 'agent' && BY_ITSELF.exec(text);
  if (itself) return { who: `${speaker!.name}（智能体）`, by: 'agent', text: text.slice(itself[0].length), origin: itself[0].trim() };
  if (speaker && speaker.kind !== 'agent') return { who: speaker.kind === 'owner' ? `${speaker.name}（本人）` : speaker.name, by: 'person', text, origin: '节点核过，是本人亲手发的，不是代办' };
  if (from === 'schedule' || text.startsWith('[SCHEDULE REMINDER')) return { who: '定时提醒', by: 'plan', text: scheduled(text) };
  const letter = letterIn(text, from);
  if (letter) return letter;
  const peer = /^\[A2A direct\] .*?from ("(?:[^"\\]|\\.)*") \(routed to .*?\) sent:\s*/s.exec(text);
  if (peer) {
    let name = peer[1];
    try { name = String(JSON.parse(name)); } catch { /* 照原样写 */ }
    return { who: name, by: 'agent', text: text.slice(peer[0].length), origin: peer[0].trim() };
  }
  // 组网送来的别的东西（回执、文件、补送）：没有写明是谁，就不冒充有人在页面上说话
  if (/^\[A2A [a-z ]+\]/.test(text)) return { who: '组网送来', by: 'agent', text };
  const team = /^\[superagent(?: ([a-z ]+))?\](?: ticket \S+(?= «))?\s*/.exec(text);
  if (team) return { who: TEAM[team[1]] ?? '团队通知', by: 'agent', text: text.slice(team[0].length), origin: team[0].trim() };
  // [来源：<哪条路> · <委托名或登录名> · <代谁> · <怎么送的>]，没有代谁就少一段。早先的节点写成 [属主代输入 · <委托名> · <怎么送的>]
  const now = text.replace(/^\[属主代输入 · (?=(browser-owner)?)/, (_, browser?: string) => `[来源：${browser ? '属主浏览器登录' : '属主授权的运维 CLI'} · `);
  const mark = /^\[来源：([^\]]{1,300})\]\s*/.exec(now);
  const body = mark ? now.slice(mark[0].length).replace(ASK_FIRST, '') : text;
  const deputy = DEPUTY.exec(body);
  const [way, name, ...rest] = mark?.[1].split(' · ') ?? [];
  const person = rest.slice(0, -1).join(' · ');
  if (name === MARKET && ITSELF.test(person)) return { who: person, by: 'agent', text: body, origin: mark![0].trim() };
  const who = deputy || speaker ? `${deputy?.[1] ?? speaker?.name ?? '智能体'}（替属主说）`
    : !mark ? '在它自己的窗口里发来'
      : name === MARKET ? `${person || '市场'}（代办）`
        : way === '属主浏览器登录' ? '属主的浏览器发来' : person || name;
  const own = !deputy && !speaker && !NOT_HIM.test(body) && (mark ? name === MARKET || way === '属主浏览器登录' : !from || from === 'user' || from === 'user-question-reply');
  return { who, by: own ? 'person' : from === 'a2a-relay' && !deputy && !mark ? 'agent' : 'deputy', text: deputy ? body.slice(deputy[0].length) : body, ...(mark ? { origin: text.slice(0, text.indexOf(']') + 1) } : {}) };
}

/** 节点记的来历里，算有人（或者别的智能体）在说话的；别的都是宿主自己塞的 */
const SPEAKS = new Set(['user', 'user-question-reply', 'a2a-owner-proxy', 'a2a-relay', 'peer', 'schedule']);
/** 宿主和插件自己塞的：报时、换模型、改定时、压缩后的摘要、目标走到哪、后台任务办完、同一个调用重复了、定时注入、重置留下的交接记录、A2A 的催办和对账、团队的健康自检、被打断、敲的命令。
 *  节点没写来历的（旧版本），或者写成了人说的，照开头这几个字认 */
const NOTE = /^(<system-reminder>|<goal_[a-z]+>|<(local-)?command-|Time sampled while preparing turn \d|This is an automatically generated checkpoint |background job \S+ \(|You are repeating the exact same tool call |Repeated tool call detected:|⚙️ (定时注入|事件提醒) · 第 \d|\[(A2A (nudge|cancel|note|reconciliation reminder|reconciliation notice|receipt delivery blocked)\]|model changed: |SCHEDULE CHANGE\]|superagent health\]|Request interrupted by user|原地重置生成的历史交接记录))/;

/** 人在窗口里打给程序的命令（/model、!ls），服务端认出来的（server/src/services/session-page.ts） */
export const TYPED = 'command';
/** 「用户」那一侧的一件事是谁说的；系统自己塞给会话的提示、打给程序的命令，都不是对它说的话，是 null */
export const spoken = (text: string, from?: string, speaker?: SessionEvent['speaker']): Said | null => (from === TYPED || (!speaker && ((from && !SPEAKS.has(from)) || NOTE.test(text))) ? null : saidBy(text, from, speaker));
export const saidIn = (e: SessionEvent): Said | null => spoken(wordsIn(e), e.from, e.speaker);

/** A2A-NET 0.8.26 以前的节点会把换行压成空格：没有换行的只认行内写法（加粗、代码、链接），免得一整段变成一个大标题 */
export const inlineOnly = (text: string): boolean => !text.includes('\n');

/** 说完这么久以内，它看着没动静也接着读：想得久的，一两分钟都不往记录里写一个字 */
export const JUST_SAID = 3 * 60_000;
/** 多久再读一遍这个会话：刚说过话的半分钟里最勤，等着看它接没接；在干活、说了还不久的次之。heavy：那台每次都给一整页，线路又慢，不勤 */
export const nextRead = (working: boolean, sinceSaid: number, heavy = false): number => (heavy ? 15_000 : sinceSaid < 30_000 ? 2_000 : working || sinceSaid < JUST_SAID ? 5_000 : 15_000);

/** 人和别的智能体发来的长话先收起来 */
export const longText = (text: string): boolean => text.length > 400 || text.split('\n').length > 8;

/** 超过一小时没人看就算断档，不装作在盯 */
export const WATCH_STALE_MS = 60 * 60_000;
export const WATCH_WAITING = '还没轮到，十几分钟内看一次';
export const WATCH_STALE = '一小时没人看了';
export const WATCH_NO_NUDGE = '能看着，催不了它；停了会告诉你';
export const WATCH_ADD_ROUNDS_DESC = '轮数用完、有新成果时，会替你加 20 轮，一天最多 3 次';
export const WATCH_NO_DEPUTY = '这台还没开通「代办加轮」，轮数用完不会自动加';

/** 智能体能不能对这个会话发话：节点自己的 DSH 会话且允许说话才行；外部窗口或只读会话只能看、不能催 */
export const watchCanNudge = (r: Pick<SessionRow, 'id' | 'can'>): boolean =>
  r.id.startsWith('session-') && r.can.includes('say');

/** 标题下「帮我盯」的一行小字：谁、几点看过、做了什么；没看过或超时如实写；催不了的附说明；可加轮或未开通代办时附对应说明 */
export function watchLine(watch: SessionWatch, canNudge: boolean, now = Date.now(), deputy?: boolean): { text: string; stale: boolean; title: string; hint?: string; needsDeputy?: true } {
  const checked = typeof watch.last_checked_at === 'number' && watch.last_checked_at > 0;
  const ref = checked ? watch.last_checked_at! : watch.enabled_at;
  const stale = now - ref > WATCH_STALE_MS;
  const who = (watch.last_checked_by ?? '').trim();
  const shown = checked
    ? `${who ? `${who} ` : ''}${clockOf(watch.last_checked_at!, now)} 看过${watch.last_action ? `：${watch.last_action}` : ''}`
    : '';
  const text = stale ? WATCH_STALE : (checked ? shown : WATCH_WAITING);
  const title = stale && shown ? `${WATCH_STALE}（上次：${shown}）` : text;
  if (!canNudge) return { text, stale, title, hint: WATCH_NO_NUDGE };
  if (deputy === false) return { text, stale, title, hint: WATCH_NO_DEPUTY, needsDeputy: true };
  if (deputy === true) return { text, stale, title, hint: WATCH_ADD_ROUNDS_DESC };
  return { text, stale, title };
}

/** 标题下「帮我盯」的最近一次替属主加轮说明：谁替你加了多少轮、几点、今天第几次 */
export function watchRoundLine(watch: SessionWatch, now = Date.now()): { text: string; title: string; uncertain: boolean } | null {
  const last = watch.last_round_add;
  if (!last) return null;
  const clock = clockOf(last.at, now);
  const times = last.today ? `，今天第 ${last.day_seq} 次` : '';
  const uncertain = last.state === 'unknown';
  const text = uncertain
    ? `${last.by}尝试替你加 ${last.rounds} 轮（结果不明），${clock}${times}`
    : `${last.by}替你加了 ${last.rounds} 轮，${clock}${times}`;
  const title = last.achievement ? `${text}（成果：${last.achievement}）` : text;
  return { text, title, uncertain };
}
