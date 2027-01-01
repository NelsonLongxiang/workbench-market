/** 「会话」页读写各节点会话的接口（server/src/routes/node-sessions.ts），和智能体替他拟好的草稿、请他办的事。是不是属主、能不能读能不能说，每次都由服务端判 */
import { choiceIn } from './asked-view.ts';
import type { Choice } from './choice-view.ts';
import { settles } from './owner-asks.ts';
import { actionResult, call, notWoken, ownProblem, pageOf, pageQuery, requestId, type PageAsk, type RecallResult, type SaidWith, type SessionEvent, type SessionPage, type SessionProblem, type SessionResult } from './seat-session.ts';
import { noImages, uploadSessionImage, type UploadedSessionImage } from './session-images.ts';
import type { MachineHistoryPoint, MachineStat } from './machine-panel-view.ts';
import type { SessionChannel, Waits } from './cordis-shell/conversation-datasource.ts';
import { SAME_FOR } from './last-try.ts';
import type { Timers } from './schedule-view.ts';
import { goalAsked } from './session-goal.ts';
import { heldIn, noRecallText, noStopText, tailOf, UNSURE, UNSURE_GOAL, wordsIn, type NodeList, type NodeRow, type SessionRow, type SessionWatch, type Tail } from './sessions-view.ts';
import type { Placed } from './todo-view.ts';
import { indexedReport } from '../../server/src/session-sources.ts';

const LIST = '/api/node-sessions', MACHINES = '/api/node-sessions/machines', MESSAGES = '/api/node-sessions/messages', DRAFTS = '/api/node-sessions/drafts', WATCH = '/api/node-sessions/watch', HELD = '/api/node-sessions/held';

/** 节点不接、读不出来的几种，按它给的代号说清楚 */
const REFUSED: Record<string, string> = {
  'no-log': '这个会话还没有记录。',
  'not-readable': '这个会话的记录在这里读不出来。',
  'too-large': '这一段太大，节点没有给。',
  'machine-silent': '那台机器没应答，稍后会再试。',
  'ambiguous-session': '有两台电脑都报了这个会话，分不清是哪一个，暂时办不了。',
  node_session_read_only: '这个会话目前无法接收消息。请刷新清单，或回到原客户端继续。',
  archived: '这个会话归档了，不再接话。',
  'not-joined': '这个会话没有接入组网，不能从这里说话。',
  'browser-refused': '这个浏览器在那台电脑上被点了「不允许」，这句没有送过去。十分钟后可以再试一次。',
  command: '「/」「!」开头的是命令，要去它自己的窗口里打，这句没有送过去。',
  'no-goal': '这个窗口会话不支持目标，这句没有发出去。',
  'owner-voice-required': '只有市场属主本人亲手点才能操作目标，这句没有送过去。',
  'owner-deputy-not-open': '代办不能操作窗口会话，这句没有送过去。',
};
/** 去窗口里办的几样：说一句，把排着的一句送进去（held），停下这一轮，答它弹着的题（session-open.ts），换模型（session-model.ts） */
const WAYS = { say: ['这句没有送过去。', '要说话，去它自己的窗口里说。'], held: ['还没送进去。', '要说话，去它自己的窗口里说。'], stop: ['没有停它。', '要停，去它自己的窗口里停。'], answer: ['没有答上。', '要答，去它自己的窗口里答。'], model: ['没有换。', '要换，去它自己的窗口里打 /model。'] } as const;
/** 没动到别的电脑上的窗口，那台说的是为什么。除了最后一样，一个键都没按 */
export const untouched = (why: unknown, way: keyof typeof WAYS = 'say'): string | undefined => {
  const [no, there] = WAYS[way], held = way === 'held' ? heldIn(why) : undefined;
  if (held) return `${held.at}，${held.go}，这一句自己会进去。`;
  return new Map([
    ['off', `那台电脑上没开「替你打字」，${no}`],
    ['window', `它不在能代打的窗口里，${no}${there}`],
    ['exited', `它没开着，${no}`],
    ['dialog', `那个窗口里弹着一道题或者一个框，要先去那边点。${no}`],
    ['draft', `那个窗口里有你打了一半没发的字，先去发掉或删掉。${no}`],
    ['view', `那个窗口停在别的画面，看不到输入框。${no}`],
    ['closed', `那个会话已经不在它的窗口里了，${no}`],
    ['access', `那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，${no}`],
    ['unsent', '看不出它收下了：可能还停在它的输入框里，也可能没打进去。去那个窗口看一眼。'],
  ]).get(String(why));
};
/** 那台说从这里停不了的（A2A-NET 0.8.41 起的 no-stop）：去哪停、为什么 */
const unstoppable = (why: unknown): string => noStopText(String(why)) ?? untouched(why, 'stop')
  ?? (why === 'ambiguous' ? REFUSED['ambiguous-session'] : why === 'lost' ? '那台电脑没有消息了，没有停它。' : '从这里停不了它。要停，去它自己的窗口里停。');
/** 停别的电脑上的一轮（也是 0.8.41 起），那边看到它停了才算停：命令跟没跟着停，排着的话它是不是马上接着看，照它说的写 */
const halted = ({ stopped, why, command, resumed }: Record<string, unknown>): SessionResult<string> => (stopped === true
  ? { ok: true, data: `停下了。${command === 'ended' ? '正在跑的命令也停了。' : command === 'goes-on' ? '正在跑的那条命令没停，还在后台跑着。' : ''}${resumed ? '前面排着的话，它马上接着看了。' : ''}`, ...(resumed ? { resumed: true } : {}) }
  : { ok: true, data: why === 'helpers' ? '它手上没有一轮可停，在等后台的帮手做完。' : '它没在干活，没有要停的。' });
const AGAIN = '看一眼它的状态，还在干活就再点一次。';
const codeOf = (body: Record<string, unknown> | null): string => String(body?.code ?? body?.error ?? '');
const said = (text: string, unavailable = false): SessionProblem => ({ ok: false, text, unavailable });
/** 没收到准信：可能办了，也可能没有 */
const maybe = (text: string): SessionProblem => ({ ...said(text), unsure: true });
/** 服务端给人看的那一句；只有代号的没有 */
export const inChinese = (body: Record<string, unknown> | null): string | undefined => ([body?.message, body?.error].find((t) => typeof t === 'string' && /[^\x00-\x7f]/.test(t)) as string | undefined)?.slice(0, 300);
/** 还没轮到会话本身就停下的：是谁、市场和那个节点通不通。看、说、开会话都一样。unavailable：不许看了，已经显示的也要清掉 */
export function denied(body: Record<string, unknown> | null): SessionProblem | null {
  const code = codeOf(body), own = ownProblem(body ?? undefined);
  if (own) return own;
  if (code === 'node_session_login_required') return said('登录过期了，重新登录后再看。', true);
  if (code === 'node_session_owner_required') return said('只有市场属主能看各节点的会话。', true);
  if (code === 'outbound_off') return said('这个实例对外断开了，读不到节点。', true);
  if (code === 'node_session_node_changed') return said('这个节点现在连不上，稍后会再试。');
  if (/^node_session_(vault_unavailable|pairing_[a-z_]+|node_version)$/.test(code)) return said('市场还没和这个节点接通，要管理员配对。', true);
  if (/^owner-delegate/.test(code)) return said('市场在这个节点上的委托失效了，要管理员重新配对。', true);
  return null;
}
/** unavailable：不许看了、会话没了，已经显示的也要清掉。doing：办的是哪一样，说一句，停下这一轮，一条目标的命令，还是光问一声目标写着什么（ask）；不写就是在看 */
export function problem(status: number, body: Record<string, unknown> | null, doing?: 'say' | 'stop' | 'goal' | 'ask'): SessionProblem {
  const code = codeOf(body), no = denied(body), stop = doing === 'stop';
  const unsure = stop ? `没收到那台的答复，不知道停了没有。${AGAIN}` : doing === 'goal' ? UNSURE_GOAL : doing === 'ask' ? '没收到那台的答复。' : UNSURE;
  // 说一句的，再发就是代办；目标的事代办也不行，别叫他再点
  if (no) return (doing === 'goal' || doing === 'ask') && no.unheard ? { ...no, text: '这台现在不认你本人的话，目标没动。' } : no;
  if (code === 'session_draft_gone') return { ...said(String(body?.error)), gone: true };
  if (code === 'image-lost') return said('图没有送到那台电脑上，这句没有送过去。再点一次发送。');
  // 说不准办了没有的，和「自己再送几次」认的是同几种
  if (doing && lostIn({ status, body })) return maybe(unsure);
  if (status === 0 || (!code && lostIn({ status, body }))) return said('连不上市场，稍后会再试。');
  // 首页上点的没有地方等：写明去点哪个框，点完再来
  if (code === 'browser-asks') return said(`第一次从这个浏览器对它说话，这句没有送过去。去那台电脑的屏幕上点「允许」（短码 ${String(body?.confirm ?? '看那边的框')}），再点一次。`);
  if (code === 'image-gone') return said('刚才传的图已过期，再点一次发送会重新上传。');
  if (code === 'images') {
    const why = String(body?.why ?? '');
    return said(why === 'size' ? '单张图片不能超过 5 MB。' : why === 'type' ? '只支持 PNG、JPEG、WebP 图片。' : why === 'number' ? '一句话最多发 4 张图。' : '图片参数不对，请重试。');
  }
  if (code === 'window') return (body?.why === 'unsent' ? maybe : said)(untouched(body?.why, stop ? 'stop' : 'say') ?? (stop ? '没有停它，去那边看一眼。' : '没有打进它的窗口，去那边看一眼。'));
  if (code === 'no-stop') return said(unstoppable(body?.why));
  if (code === 'stop-unconfirmed') return said(`按了停，还没看到它停下来。${AGAIN}`);
  if (REFUSED[code]) return said(REFUSED[code]);
  if (status === 404) return said('节点上找不到这个会话了。', true);
  return said(inChinese(body) ?? (stop ? '没有停成，稍后再试。' : doing ? '节点没有接这句话，稍后再试。' : '这个节点没应答，稍后会再试。'));
}

export async function getNodes(signal: AbortSignal): Promise<SessionResult<NodeRow[]>> {
  const r = await call(LIST, signal);
  return r.status === 200 && Array.isArray(r.body?.nodes) ? { ok: true, data: r.body.nodes as NodeRow[] } : problem(r.status, r.body);
}

export async function getSessions(node: string, signal: AbortSignal): Promise<SessionResult<Pick<NodeList, 'machine' | 'machine_stats' | 'truncated' | 'direct' | 'outside' | 'clicks' | 'lets'> & { sessions: SessionRow[] }>> {
  const r = await call(`${LIST}?${new URLSearchParams({ node })}`, signal);
  if (r.status !== 200 || !Array.isArray(r.body?.sessions)) return problem(r.status, r.body);
  return { ok: true, data: { sessions: r.body.sessions as SessionRow[], machine: r.body.machine as NodeList['machine'], ...(Array.isArray(r.body.machine_stats) ? { machine_stats: r.body.machine_stats as MachineStat[] } : {}), outside: r.body.outside as NodeList['outside'], clicks: r.body.clicks as NodeList['clicks'], truncated: r.body.truncated === true, direct: r.body.direct === true, ...(typeof r.body.lets === 'string' ? { lets: r.body.lets } : {}) } };
}

export async function getMachinesHistory(signal?: AbortSignal): Promise<SessionResult<{ machines: MachineStat[]; history: Record<string, MachineHistoryPoint[]>; now: number }>> {
  const r = await call(MACHINES, signal ?? new AbortController().signal);
  if (r.status !== 200 || !Array.isArray(r.body?.machines)) return problem(r.status, r.body);
  return { ok: true, data: { machines: r.body.machines as MachineStat[], history: (r.body.history ?? {}) as Record<string, MachineHistoryPoint[]>, now: typeof r.body.now === 'number' ? r.body.now : Date.now() } };
}

/** 一台上设了哪些定时。那台没装的、版本不对的，和这一次没读成的，各写各的 */
const NO_TIMERS = new Map([['absent', '那台没装定时。'], ['version', '那台的定时版本不对，读不出来。']]);
export async function getSchedules(node: string, signal: AbortSignal): Promise<SessionResult<Timers>> {
  const r = await call(`${LIST}/schedules?${new URLSearchParams({ node })}`, signal), code = codeOf(r.body);
  if (r.status === 200 && Array.isArray(r.body?.schedules)) return { ok: true, data: r.body as unknown as Timers };
  return code === 'no-schedules' ? said(NO_TIMERS.get(String(r.body?.why)) ?? '那台现在读不到定时。', true) : code === 'schedules-failed' ? said('那台没读成，过一会儿再看。') : problem(r.status, r.body);
}

async function read(node: string, session: string, ask: PageAsk, signal: AbortSignal): Promise<SessionResult<SessionPage>> {
  const r = await call(`${MESSAGES}?${pageQuery({ node, session }, ask)}`, signal);
  return r.status !== 200 || r.body?.ok !== true ? problem(r.status, r.body) : pageOf(r.body);
}
/** 在后台看别的会话，一次最多四条在路上，多的排着。浏览器对同一个 http 地址最多同时六条，哪台机器慢的时候都占满了，他点开的会话、市场的别的页全得跟着等。
 *  看停在哪的只占三条：哪台慢，也挡不住去看「是不是在等他选」，那个有的只剩几分钟；也挡不住把刷新以前挂着的那几句认回来（those）。补看以前说过什么的（back）最不急，别的都不多了才轮到 */
const BEHIND = { back: 2, tail: 3, choice: 4, those: 4 };
let going = 0;
const queue: { most: number; start: () => void }[] = [];
const pump = () => { for (let i = 0; (i = queue.findIndex((q) => going < q.most)) >= 0;) { going++; queue.splice(i, 1)[0].start(); } };
const readBehind = async (kind: keyof typeof BEHIND, ...of: Parameters<typeof read>): ReturnType<typeof read> => {
  await new Promise<void>((start) => { queue.push({ most: BEHIND[kind], start }); pump(); });
  try { return await read(...of); } finally { going--; pump(); }
};
/** 它停在哪：只取两边最后说的几句，每句要全文：在问人的那一句多半在结尾。
 *  整页没有一件要他看的，再往前翻一页：出过事的，不能让后面一遍遍的例行回报顶掉。翻到他看过的那一刻（since）为止 */
export async function getTail(node: string, session: string, signal: AbortSignal, since = 0): Promise<SessionResult<Tail>> {
  const page = await readBehind('tail', node, session, { chars: 4000, said: true }, signal);
  if (!page.ok) return page;
  const { events, next } = page.data, { tail, more } = tailOf(events);
  if (next === undefined) return { ok: true, data: { ...tail, whole: true } };
  if (!more || (events[0]?.time ?? 0) <= since) return { ok: true, data: tail };
  const older = await readBehind('tail', node, session, { before: next, limit: 100, chars: 4000, said: true }, signal);
  return { ok: true, data: older.ok ? tailOf([...older.data.events, ...events]).tail : tail };
}
/** 它有没有停下来让人选，连着每一步翻。只看最后几件：正等着人选的，记录就停在那里。
 *  给了 back 就往前翻，翻到有人说过话、或者那一刻以前为止，最多三页：过了时间没人选的，后面它又做了很多步 */
export async function getChoice(node: string, session: string, signal: AbortSignal, back?: number): Promise<SessionResult<Choice | null | undefined>> {
  let events: SessionEvent[] = [], before: number | undefined;
  for (let left = back === undefined ? 1 : 3; left; left--) {
    const page = await readBehind('choice', node, session, { before, ...(back === undefined ? {} : { limit: 100, chars: 1000 }) }, signal);
    if (!page.ok) return page;
    events = [...page.data.events, ...events]; before = page.data.next;
    const choice = choiceIn(events);
    if (choice?.cut && back !== undefined) {
      // 题目长，那一页只给了开头：单独把那一件读全
      const whole = await readBehind('choice', node, session, { before: choice.seq + 1, limit: 1 }, signal), full = whole.ok ? choiceIn(whole.data.events) : null;
      return { ok: true, data: full ? { ...full, ...(choice.over ? { over: choice.over } : {}) } : choice };
    }
    if (choice !== undefined || before === undefined || (events[0]?.time ?? 0) <= back!) return { ok: true, data: choice };
  }
  return { ok: true, data: undefined };
}

/** 上次看到的那一件（after）以后，两边都说了什么。头一次看的没有 after，那边的记录换过的也不作数（anew；旧版的不会说，最新的编号倒比上次的小），都往前翻到 since 为止；翻到他本人说话的地方就够了，那以前问的都算答过。
 *  整页都是它做的步骤、一句话也没有的，接着翻。whole：一句没漏；翻了 most 页还没接上的，中间漏了一段 */
export async function getSaid(node: string, session: string, signal: AbortSignal, { after, since, most }: { after?: number; since: number; most: number }): Promise<SessionResult<{ events: SessionEvent[]; whole: boolean; anew?: true }>> {
  let events: SessionEvent[] = [], before: number | undefined, from = after, whole = false;
  for (let left = most; left && !whole; left--) {
    const page = await readBehind('back', node, session, { limit: 100, chars: 4000, said: true, ...(before === undefined ? { after } : { before }) }, signal);
    if (!page.ok) return page;
    const { data } = page;
    if (data.anew || (before === undefined && (data.events.at(-1)?.seq ?? Infinity) < (from ?? 0))) from = undefined;
    events = [...data.events, ...events]; before = data.next;
    whole = before === undefined || data.events.some(settles) || (from === undefined ? (data.events[0]?.time ?? Infinity) <= since : before <= from + 1);
  }
  return { ok: true, data: { events, whole, ...(from === after ? {} : { anew: true }) } };
}
/** 照编号把几句原话读回来。那边没有这一件了的，记着问过，不再问 */
export async function getThose(node: string, session: string, signal: AbortSignal, seqs: readonly number[]): Promise<SessionResult<Map<number, SessionEvent | undefined>>> {
  const all = await Promise.all(seqs.map((seq) => readBehind('those', node, session, { before: seq + 1, limit: 1 }, signal))), failed = all.find((r) => !r.ok);
  return failed && !failed.ok ? failed : { ok: true, data: new Map(seqs.map((seq, i) => { const r = all[i]; return [seq, r.ok ? r.data.events.find((e) => e.seq === seq) : undefined]; })) };
}

/** 几毫秒再问一次他在那台电脑上点「允许」没有、最多等多久（那边的框五分钟没人点就收起来了）；没应答的送几次 */
const ASK_EVERY = 3_000, ASK_FOR = 5 * 60_000, TRIES = 3;
/** 歇这么多毫秒；不用等了的马上回来 */
export const pause = (ms: number, stop: AbortSignal) => new Promise<void>((go) => { if (stop.aborted) return go(); const t = setTimeout(go, ms); stop.addEventListener('abort', () => { clearTimeout(t); go(); }, { once: true }); });
export type Sent = Awaited<ReturnType<typeof call>>;
/** 同一件事拿同一个编号送到有个准信为止：要他去那台电脑上点「允许」的（waits），每 3 秒再问一次；没收到答复的（unsure 说哪些算），自己再送几次。
 *  asked：那边问过他；lost：最后连着几次没收到答复 */
export async function insist(send: () => Promise<Sent>, signal: AbortSignal, waits: Waits | undefined, unsure: (r: Sent) => boolean): Promise<{ r: Sent; asked: boolean; lost: number }> {
  const until = Date.now() + ASK_FOR, quit = waits ? AbortSignal.any([signal, waits.stop]) : signal;
  let r: Sent, lost = 0, asked = false;
  for (;;) {
    r = await send();
    if (waits && r.body?.code === 'browser-asks') {
      waits.confirm(String(r.body.confirm ?? '')); asked = true; lost = 0;
      if (Date.now() > until) break;
      // 等他去点的几分钟里线路断一下很常见，多送几次
    } else if (!unsure(r) || ++lost >= (asked ? 3 * TRIES : TRIES)) break;
    await pause(ASK_EVERY, quit);
    if (quit.aborted) break;
  }
  waits?.confirm(null);
  return { r, asked, lost };
}
/** 没等到他点的，为什么没再等 */
export const unasked = (waits: Waits): string => (waits.stop.aborted ? '没有再等，' : '五分钟没有等到你在那台电脑上点「允许」，');
/** 说不准办了没有：没收到答复；市场正在重启、它自己出了错（没写代号的 5xx）；那台没应答，或者答的看不出收没收下（502、504）。别的答复都是明说的 */
const lostIn = ({ status, body }: Sent): boolean => status === 0 || status === 502 || status === 504 || (status >= 500 && !body?.code);
const WHEN = new Map([['step', '送到了。它在忙，手上这一步完了就看到。'], ['turn', '送到了。它在忙，手上这一轮完了就看到。'], ['click', '送到那个窗口了，它先扣着：要你在那边点一下，它才收。'], 
  ['box-step', '送到那台了，先替你留着：它窗口里那个框点掉了，马上给它。'], ['box-turn', '送到那台了，排在后面：它窗口里那个框点掉了、手上这一轮也完了，就看到。']]);
/** 排着的那句几时看得到：那台说了（until）就照它说的，窗口里弹着框的（box），都要等框点掉。没说的是旧版程序，照是哪一家写：从网页上开的、Antigravity 要等这一轮做完，开在窗口里的 Claude Code 是手上这一步 */
const whenSeen = (until: unknown, harness: string, web: boolean, box: boolean): string => WHEN.get(box ? `box-${until}` : '') ?? WHEN.get(String(until))
  ?? (harness === 'codex' ? '已进入 Codex 队列。如果会话已关闭，下次打开时处理。' : harness === 'pi-web' ? '已排队，当前一轮结束后处理。' : WHEN.get(web || harness !== 'claude-code' ? 'turn' : 'step')!);
/** 不知道送到没有的那一句，一个会话记最近一句。他再发同一句还用这个编号、照头一次的送法（它这会儿闲了、忙了都不换），那台认得出是同一句，不会送两遍；
 *  在会话里见到它了就不用记了。换个会话再回来也认得 */
const doubts = new Map<string, { key: string; how: 'steer' | 'queue'; id: string; text: string; at: number; after: number }>();
/** 读一页、说一句、停当前轮。别的电脑上开着的窗口，话由那台的程序打进去：没应答的自己再送几次；头一次从这个浏览器说，要等他去那台电脑上点「允许」（waits）。web：是从网页上开的；box：它的窗口里这会儿是不是弹着框、说的话先留着 */
export function sessionChannel(node: string, session: string, web = false, box = () => false): SessionChannel {
  const place = `${node} ${session}`, inWindow = !session.startsWith('session-');
  let newest = -1;
  return {
    async read(ask, signal) {
      const page = await read(node, session, ask, signal), doubt = doubts.get(place);
      for (const e of page.ok ? page.data.events : []) {
        if (doubt && e.seq > doubt.after && e.type === 'user/message' && wordsIn(e).includes(doubt.text)) doubts.delete(place);
        newest = Math.max(newest, e.seq);
      }
      return page;
    },
    async act(action, signal, waits, closing = false) {
      const text = action.action === 'stop' ? '' : action.text, images = action.action === 'stop' ? undefined : action.images, command = goalAsked(text), goal = command === undefined ? undefined : command ? 'goal' : 'ask';
      const key = JSON.stringify([text, images ?? null, 'own' in action]), last = doubts.get(place);
      const again = (text || images?.length) && last?.key === key && Date.now() - last.at < SAME_FOR ? last : undefined;
      const id = again?.id ?? (action.action !== 'stop' && action.requestId ? action.requestId : requestId());
      const wire = action.action === 'stop' ? action : (() => { const { requestId: _drop, ...rest } = action; return again ? { ...rest, action: again.how } : rest; })();
      const { r, asked, lost } = await insist(() => call(MESSAGES, signal, { node, session, ...wire, request_id: id }, closing), signal, waits, (x) => inWindow && lostIn(x));
      // 草稿刚被收走：多半就是没收到答复的那一次送到了
      const taken = lost > 0 && r.body?.code === 'session_draft_gone';
      // 光问一声的什么都没动：自己不用记着，先前没准信的那一条还是没准信
      if (goal === 'ask') { /* 下次照新的问 */ } else if (wire.action !== 'stop' && (lostIn(r) || taken)) doubts.set(place, { key, how: wire.action, id, text: text.trim().slice(0, 200), at: again?.at ?? Date.now(), after: again?.after ?? newest });
      // 目标又办过一条：上一条没准信的不能再拿旧编号送，那台会照当时的答复回，不真的去办
      else if (last?.id === id || (goal && last && goalAsked(last.text) !== undefined)) doubts.delete(place);
      if (asked && r.body?.code === 'browser-asks') return said(`${unasked(waits!)}${goal ? '目标没动。' : '这句没有送过去，字还在。'}`);
      if (taken) return { ...maybe(UNSURE), gone: true };
      if (indexedReport(session) && r.body?.code === 'window' && r.body.why === 'unsent') return maybe('没有收到客户端确认。请先去原会话核对，避免重复发送。');
      if (codeOf(r.body) === 'no-images') return said(noImages(session));
      if (r.status !== 200 || r.body?.ok !== true) return notWoken(wire, r.body, goal && 'goal') ?? problem(r.status, r.body, wire.action === 'stop' ? 'stop' : goal ?? 'say');
      if (wire.action === 'stop' && inWindow) return halted(r.body);
      const sent = actionResult(wire, r.body, '已叫醒它，正在处理这句话。') ?? maybe('节点没说清结果。先看看会话里有没有这句话。');
      if (!sent.ok) return sent;
      return { ...sent, ...(action.action !== 'stop' && action.requestId ? { requestId: id } : {}), ...(sent.queued ? { data: whenSeen(r.body.until, session.split(':')[0], web, box()) } : {}) };
    },
    uploadImage: (file: File, signal: AbortSignal, reqId: string): Promise<SessionResult<UploadedSessionImage>> =>
      uploadSessionImage(node, session, file, reqId, signal),
    async recall(targetSaid: string, signal: AbortSignal, hand?: SaidWith, waits?: Waits, reqId?: string): Promise<RecallResult> {
      const id = reqId ?? requestId();
      const { r, asked } = await insist(() => call(MESSAGES, signal, { node, session, action: 'recall', said: targetSaid, request_id: id, ...hand }), signal, waits, () => false);
      if (asked && r.body?.code === 'browser-asks') return { ok: false, text: `${unasked(waits!)}没有撤回。`, unavailable: false };
      const code = codeOf(r.body);
      if (r.status === 200 && r.body?.ok === true) {
        if (r.body.recalled === true) return { ok: true, recalled: true, ...(r.body.replayed === true ? { replayed: true } : {}) };
        if (r.body.recalled === false && (r.body.why === 'read' || r.body.why === 'gone')) return { ok: true, recalled: false, why: r.body.why };
      }
      if (r.status === 409 && code === 'no-recall') {
        const why = typeof r.body?.why === 'string' ? r.body.why : undefined;
        return { ok: false, noRecall: true, why, code, text: noRecallText(why) ?? '这台不支持撤回排着的话。', unavailable: false };
      }
      if (r.status === 0 || r.status === 502 || r.status === 504 || code === 'recall-unconfirmed' || code === 'machine-silent' || code === 'node-unavailable') {
        return { ok: false, unsure: true, code, text: '没问到，不知道撤没撤', unavailable: false };
      }
      const p = problem(r.status, r.body, 'say');
      return { ok: false, code, text: p.text, unavailable: p.unavailable };
    },
    async deliver(held: string, signal: AbortSignal, hand: SaidWith, waits?: Waits): Promise<SessionResult<Put>> {
      const id = requestId(), { r, asked } = await insist(() => call(MESSAGES, signal, { node, session, action: 'deliver', said: held, request_id: id, ...hand }), signal, waits, lostIn);
      if (asked && r.body?.code === 'browser-asks') return said(`${unasked(waits!)}这句还排着。`);
      const put = putOf(r);
      return put ? { ok: true, data: put } : problem(r.status, r.body, 'say');
    },
  };
}

/** 从这个浏览器说的、还没进去的几句：一个会话一行，按说的先后，只有编号。在聊天室里说的，session 是「room:」加队名 */
export interface Held { readonly node: string; readonly session: string; readonly said: readonly string[] }
/** 聊天室里的那一间写成 courier.ts 认的样子 */
export const ROOM = 'room:';
/** 送一句的结果（server/src/services/session-deliver.ts 的 deliver）：in 进去了，back 放回去照旧排着，gone 那台已经没有它了，twice 他自己说过了，unsure 说不准，kept 没送；why 是为什么 */
export interface Put { readonly put: string; readonly why?: string }
/** 不许问的：没登录、不是属主 */
const barred = ({ status }: Sent): boolean => status === 401 || status === 403;
/** 登录过期了、不是属主了：别再叫它送 */
export const shutOut = ({ body }: Sent): boolean => ['node_session_login_required', 'node_session_owner_required'].includes(codeOf(body));
/** 有没有要替他送的（courier.ts）。没问到是 null，不许问是 undefined */
export async function getHeld(signal: AbortSignal): Promise<readonly Held[] | null | undefined> {
  const r = await call(HELD, signal);
  if (r.status !== 200 || !Array.isArray(r.body?.held)) return barred(r) ? undefined : null;
  const rooms = new Map<string, { node: string; session: string; said: string[] }>();
  for (const { node, team, said } of (r.body.rooms ?? []) as { node: string; team: string; said: string }[]) {
    const key = `${node} ${team}`, row = rooms.get(key) ?? { node, session: ROOM + team, said: [] };
    row.said.push(said); rooms.set(key, row);
  }
  return [...r.body.held as Held[], ...rooms.values()];
}
const putOf = ({ status, body }: Sent): Put | null => (status === 200 && typeof body?.put === 'string' ? { put: body.put, ...(typeof body.why === 'string' ? { why: body.why } : {}) } : null);
/** 叫市场把排着的一句送进去：只报编号。没问到是 null；登录过期、不是属主了是 undefined */
export async function deliverHeld(node: string, session: string, said: string, signal: AbortSignal): Promise<Put | null | undefined> {
  const r = await call(MESSAGES, signal, { node, session, action: 'deliver', said, request_id: requestId() });
  return putOf(r) ?? (shutOut(r) ? undefined : null);
}

/** 智能体替他拟好、等他发的几句，和请他办的事，先放的在前。谁放的后面都接着汉字写：名字以字母、数字结尾的隔开一格 */
export async function getDrafts(signal: AbortSignal): Promise<SessionResult<Placed[]>> {
  const r = await call(DRAFTS, signal);
  if (r.status !== 200 || !Array.isArray(r.body?.drafts)) return problem(r.status, r.body);
  return { ok: true, data: (r.body.drafts as Placed[]).map((d) => ({ ...d, by: d.by.replace(/\w$/, '$& ') })) };
}
/** 一份不用了；back 是点错了要回来 */
export async function decideDraft(id: string, action: 'drop' | 'back'): Promise<SessionResult<null>> {
  const r = await call(DRAFTS, new AbortController().signal, { id, action });
  if (r.status === 200 && r.body?.ok === true) return { ok: true, data: null };
  return r.status === 0 ? { ok: false, text: '连不上市场，这一下没办成，再点一次。', unavailable: false } : problem(r.status, r.body, 'say');
}
/** 点了第几个回答。发的是服务端存着的那一句；hand：是他亲手点的，last：这一页要关了。
 *  sent：送到那个会话了；kept：它在市场里说不了话，记下来等放的智能体来读 */
export async function pickAnswer(id: string, answer: number, hand: object, last = false): Promise<SessionResult<'sent' | 'kept'>> {
  const r = await call(DRAFTS, new AbortController().signal, { id, action: 'pick', answer, request_id: requestId(), ...hand }, last);
  return r.status === 200 && r.body?.ok === true ? { ok: true, data: r.body.delivered === 'kept' ? 'kept' : 'sent' } : notWoken({ action: 'steer' }, r.body, 'list') ?? problem(r.status, r.body, 'say');
}

/** 属主本人开关「帮我盯」：点一下立即生效，不弹确认框 */
export async function setSessionWatch(node: string, session: string, enabled: boolean, hand: object): Promise<SessionResult<SessionWatch | null>> {
  const r = await call(WATCH, new AbortController().signal, { node, session, enabled, ...hand });
  if (r.status === 200 && r.body?.ok === true) return { ok: true, data: (r.body.watch as SessionWatch | null) ?? null };
  return r.status === 0 ? { ok: false, text: '连不上市场，这一下没办成，再点一次。', unavailable: false } : problem(r.status, r.body, 'say');
}
