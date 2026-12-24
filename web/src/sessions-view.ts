/**
 * 「会话」页的判断都在这里，页面只管画：清单怎么分、怎么排、怎么找，窗口里一句话是谁说的。
 * 清单一行的样子由服务端给（server/src/services/node-sessions.ts 的 rowOf）；没见过的状态、原因、harness 原样写出来。
 */
import { findText, findWords, hasWords } from './bench-blocks/blocks-view.ts';

export interface SessionRow {
  id: string; name: string; harness: string; state: string;
  /** 能在这个窗口里打开 */
  here: boolean;
  why?: string;
  machine?: Machine;
  waiting?: { what: string; by?: string; since?: number }[];
  said?: { text: string; at?: number };
  queued?: number; at?: number; url?: string;
}
type Machine = { id?: string; name?: string; seen_at?: number };
export interface NodeRow { id: string; address: string; paired: boolean }
/** 一个节点读到的清单；sessions 为 null：还没读到，或者没应答（problem 写着原因） */
export interface NodeList { node: NodeRow; machine?: Machine; sessions: SessionRow[] | null; truncated?: boolean; problem?: string }
/** 清单里的一行：哪个节点报的、在哪台机器 */
export interface Row extends SessionRow { node: string; key: string; where: string }

/** 各节点报来的合成一张。别家的会话是从那台机器的盘上读的，同一台机器上的两个节点会报同一个，按机器和编号认一次 */
export function allRows(lists: readonly NodeList[]): Row[] {
  const seen = new Map<string, Row>();
  for (const l of lists) for (const s of l.sessions ?? []) {
    const machine = s.machine ?? l.machine;
    const key = `${s.machine?.id ?? l.node.id} ${s.id}`;
    if (!seen.has(key)) seen.set(key, { ...s, node: l.node.id, key, where: machine?.name ?? l.node.address });
  }
  return [...seen.values()];
}

const HARNESS: Record<string, string> = { dsh: 'DSH', 'claude-code': 'Claude Code', codex: 'Codex' };
export const harnessText = (h: string): string => HARNESS[h] ?? h;

/** 清单的几段，按要不要人管排：等你的在最前，空着的在最后 */
const PARTS = [['waiting', '等你'], ['stopped', '停了'], ['lost', '断了'], ['working', '在干活'], ['other', '其他'], ['idle', '空着']] as const;
export type Part = typeof PARTS[number][0];
export const partOf = (r: Pick<SessionRow, 'state' | 'waiting'>): Part =>
  (r.waiting?.length ? 'waiting' : (['stopped', 'lost', 'working', 'idle'] as const).find((s) => s === r.state) ?? 'other');

const WHY: Record<string, string> = { limit: '额度用完', error: '出错', dialog: '等弹窗' };
export function stateText(r: Pick<SessionRow, 'state' | 'why'>): string {
  const state = PARTS.find(([k]) => k === r.state)?.[1] ?? r.state;
  return r.why ? `${state}：${WHY[r.why] ?? r.why}` : state;
}

/** 等你定的一件事：有期限的先写期限 */
export function askText({ what, by }: { what: string; by?: string }): string {
  const day = by && /^\d{4}-(\d\d)-(\d\d)/.exec(by);
  return by ? `${day ? `${Number(day[1])}月${Number(day[2])}日` : by}前 · ${what}` : what;
}

/** 等你的：有期限的在前、期限近的更前，然后是等得久的 */
const urgent = (r: Row): string => `${r.waiting?.find((w) => w.by)?.by ?? '~'} ${String(r.waiting?.[0]?.since ?? r.at ?? 0).padStart(15, '0')}`;

/** 按段分好：等你的按紧急排，别的最近有动静的在前。没有的段不出现 */
export function parts(rows: readonly Row[], find = ''): { part: Part; title: string; rows: Row[] }[] {
  const words = findWords(find);
  const hit = words.length ? rows.filter((r) => hasWords(findText([r.name, r.where, harnessText(r.harness), ...(r.waiting ?? []).map((w) => w.what), r.said?.text ?? '']), words)) : rows;
  return PARTS.flatMap(([part, title]) => {
    const mine = hit.filter((r) => partOf(r) === part).sort((a, b) => (part === 'waiting' ? (urgent(a) < urgent(b) ? -1 : 1) : (b.at ?? 0) - (a.at ?? 0)));
    return mine.length ? [{ part, title, rows: mine }] : [];
  });
}

/** 页头一句：现在最该看的有几个。空着的不报 */
export function summary(rows: readonly Row[]): string {
  const busy = parts(rows).filter((g) => g.part !== 'idle').map((g) => (g.part === 'waiting' ? `${g.rows.length} 个在等你` : `${g.rows.length} 个${g.title}`));
  return busy.length ? busy.join('，') : `${rows.length} 个会话都空着`;
}

/** 常用的话：点一下填进输入框，看过再发 */
export const PHRASES = ['按你推荐的做', '接着做', '说说做到哪了、卡在哪', '先别动，等我看完'] as const;
/** 输入框空着、或者里面就是一句常用的话：换成这句；写了别的就接在后面 */
export function addPhrase(draft: string, phrase: string): string {
  const now = draft.trim();
  return !now || (PHRASES as readonly string[]).includes(now) ? phrase : `${draft.trimEnd()}\n${phrase}`;
}

// —— 窗口里的一句话 ——

export interface Message { key: string; role: 'user' | 'assistant'; text: string; time?: number }
/** who：谁说的；origin：节点写在正文前的来历原文，悬停能看到 */
export interface Said { key: string; kind: 'said'; role: Message['role']; who: string; text: string; time?: number; origin?: string }
/** 系统自己塞给会话的提示，不是人说的话：连着的收成一行，点开看 */
export interface Notes { key: string; kind: 'notes'; label: string; notes: Message[] }

/** 市场替人把话送过去用的委托名（server/src/services/seat-sessions.ts 的 SEAT_SESSION_DELEGATE） */
const MARKET = 'WorkBench Market seat sessions';
/** 智能体替属主说话时写在最前面的话；后面可以带是哪一个 */
const DEPUTY = /^总调度安排（非属主本人）：\s*(?:【来件：([^】\n]{1,60})】\s*)?/;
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

/** 会话里「用户」那一侧的一句话到底是谁说的。节点把来历写在正文前面，这里认出来、从正文里拿掉 */
function saidBy(text: string): { who: string; text: string; origin?: string } {
  if (text.startsWith('[SCHEDULE REMINDER')) return { who: '定时提醒', text: scheduled(text) };
  const peer = /^\[A2A direct\] .*?from ("(?:[^"\\]|\\.)*") \(routed to .*?\) sent:\s*/s.exec(text);
  if (peer) {
    let name = peer[1];
    try { name = String(JSON.parse(name)); } catch { /* 照原样写 */ }
    return { who: name, text: text.slice(peer[0].length), origin: peer[0].trim() };
  }
  // 组网送来的别的东西（回执、文件、补送）：没有写明是谁，就不冒充有人在页面上说话
  if (/^\[A2A [a-z ]+\]/.test(text)) return { who: '组网送来', text };
  const team = /^\[superagent(?: ([a-z ]+))?\](?: ticket \S+(?= «))?\s*/.exec(text);
  if (team) return { who: TEAM[team[1]] ?? '团队通知', text: text.slice(team[0].length), origin: team[0].trim() };
  // [来源：<哪条路> · <委托名或登录名> · <代谁> · <怎么送的>]，没有代谁就少一段。早先的节点写成 [属主代输入 · <委托名> · <怎么送的>]
  const now = text.replace(/^\[属主代输入 · (?=(browser-owner)?)/, (_, browser?: string) => `[来源：${browser ? '属主浏览器登录' : '属主授权的运维 CLI'} · `);
  const mark = /^\[来源：([^\]]{1,300})\]\s*/.exec(now);
  const body = mark ? now.slice(mark[0].length).replace(ASK_FIRST, '') : text;
  const deputy = DEPUTY.exec(body);
  const [way, name, ...rest] = mark?.[1].split(' · ') ?? [];
  const person = rest.slice(0, -1).join(' · ');
  const who = deputy ? `${deputy[1] ?? '智能体'}（替属主说）`
    : !mark ? '节点页面上发来'
      : name === MARKET ? person || '市场'
        : way === '属主浏览器登录' ? '属主的浏览器发来' : person || name;
  return { who, text: deputy ? body.slice(deputy[0].length) : body, ...(mark ? { origin: text.slice(0, text.indexOf(']') + 1) } : {}) };
}

/** 宿主和插件自己塞的：报时、换模型、改定时、压缩后的摘要、目标走到哪、后台任务办完、同一个调用重复了、定时注入、重置留下的交接记录、A2A 的催办和对账、团队的健康自检 */
const NOTE = /^(<system-reminder>|<goal_[a-z]+>|Time sampled while preparing turn \d|This is an automatically generated checkpoint |background job \S+ \(|You are repeating the exact same tool call |Repeated tool call detected:|⚙️ (定时注入|事件提醒) · 第 \d|\[(A2A (nudge|cancel|note|reconciliation reminder|reconciliation notice|receipt delivery blocked)\]|model changed: |SCHEDULE CHANGE\]|superagent health\]|原地重置生成的历史交接记录))/;
const isNote = (m: Message) => m.role === 'user' && NOTE.test(m.text);

/** 一段会话画成什么：每句话写明谁说的；系统塞的提示折起来 */
export function chatItems(messages: readonly Message[], name: string): (Said | Notes)[] {
  const out: (Said | Notes)[] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (isNote(m)) {
      if (last?.kind === 'notes') last.notes.push(m);
      else out.push({ key: m.key, kind: 'notes', label: '', notes: [m] });
    } else {
      const said = m.role === 'user' ? saidBy(m.text) : { who: name, text: m.text };
      out.push({ key: m.key, kind: 'said', role: m.role, time: m.time || undefined, ...said });
    }
  }
  for (const item of out) if (item.kind === 'notes') item.label = `系统提示 ${item.notes.length} 条`;
  return out;
}

/** A2A-NET 0.8.26 以前的节点会把换行压成空格：没有换行的只认行内写法（加粗、代码、链接），免得一整段变成一个大标题 */
export const inlineOnly = (text: string): boolean => !text.includes('\n');

/** 多久再读一遍这个会话：在干活或者刚说过话就勤一点 */
export const nextRead = (working: boolean, sinceSaid: number): number => (working || sinceSaid < 60_000 ? 5_000 : 15_000);

/** 人和别的智能体发来的长话先收起来 */
export const longText = (text: string): boolean => text.length > 400 || text.split('\n').length > 8;

/** 今天的只写几点几分，别的日子带上哪天 */
export function clock(time: number, now = Date.now()): string {
  const d = new Date(time);
  const hm = [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}
