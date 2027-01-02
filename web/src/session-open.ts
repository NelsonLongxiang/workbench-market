/**
 * 「开一个新会话」的判断和读写：能开在哪几处、没开成怎么说、最近关掉的接着用、它动手前问的那一步怎么答；会话停下来让他选的几题怎么答。页面只管画（components/OpenSession.tsx、PermitCard.tsx、QuestionCard.tsx）。
 * 能开什么由节点说（server/src/services/session-open.ts），按下时问一次，不轮询；文件夹、工作区照它给的原样还回去。
 * 开出来的会话能在那台电脑上改文件、跑命令，所以每一次都要他亲手点；是不是本人由服务端判。
 */
import type { Answer } from './choice-view.ts';
import { denied, inChinese, insist, sessionChannel, unasked, untouched, type Sent } from './node-session.ts';
import type { DraftBook } from './open-draft.ts';
import { call, requestId, type SessionProblem, type SessionResult } from './seat-session.ts';
import { deskPlace, harnessText, placesOf, type Machine, type NodeList, type Place } from './sessions-view.ts';
import type { Waits } from './cordis-shell/conversation-datasource.ts';

const OPEN = '/api/node-sessions/open', PERMITS = '/api/node-sessions/permits';

/** 一个节点答的。here：它自己那台 DSH，有哪几个工作区、哪几个角色；machines：经它能开的别的电脑，装了哪几家、放行了哪几个文件夹、最近关掉了哪几个（没有 closed 的，那台的程序较旧，接不了） */
export interface Offer {
  here?: { workspaces: { id: string; title: string; path?: string; preset?: string }[]; presets: { id: string; name: string }[] };
  machines: { machine: Machine; home: string; opens: string[]; folders: string[]; closed?: { id: string; name: string; folder?: string; at?: number }[] }[];
}
/** id：交回给节点的；name、under：文件夹叫什么、在哪；role：那个工作区最近用的角色 */
export interface Folder { id: string; name: string; under: string; path: string; role?: string }
interface Desk { machine: string; home: string }
/** 能开的一处：哪台机器上的哪一家。desk：别的电脑；没有的，就是那台 DSH 自己 */
export interface Spot extends Place { key: string; node: string; harness: string; desk?: Desk; folders: Folder[]; roles: { id: string; name: string }[] }
/** 最近关掉、还能接着用的一个 */
export interface Shut extends Place { key: string; node: string; id: string; name: string; harness: string; desk: Desk; folder?: string; at?: number }

/** 现成的第一句：先看、先说，不动手 */
export const OPENERS = ['先看这个目录的现状和最近改动，别改文件。', '看看这个仓库现在做到哪了、接下来该做什么。', '帮我查一下最近报错或卡住的地方，先汇报方案。'];

/** 各人自己的主目录写成「~」 */
const short = (path: string): string => path.replace(/^(\/(Users|home)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[\\/])/, '~').replace(/(?<=.)[\\/]+$/, '');
/** 在哪写得太长的，留后面那几层：同名的两个靠它分 */
const nearest = (under: string): string => { const ends = under.length > 28 && [...under.matchAll(/[\\/]/g)].map(({ index }) => under.slice(index)).find((s) => s.length <= 28); return ends ? `…${ends}` : under; };
/** 路径拆成文件夹名和它在哪 */
export function pathParts(path: string): { name: string; under: string } {
  const all = short(path), at = Math.max(all.lastIndexOf('/'), all.lastIndexOf('\\'));
  if (all === '~') return { name: '个人目录', under: all };
  return at < 0 || all.length === 1 ? { name: all, under: '' } : { name: all.slice(at + 1), under: nearest(all.slice(0, at) || all[0]) };
}

/** 各节点答的合成一张：别的电脑在前，再是各台 DSH。同一台电脑报给几个节点的只算一处；没有放行文件夹的开不了，不列 */
export function spotsIn(lists: readonly NodeList[], offers: ReadonlyMap<string, Offer>): { spots: Spot[]; shut: Shut[] } {
  const desks = new Map<string, Spot>(), hosts: Spot[] = [], shut = new Map<string, Shut>(), places = placesOf(lists);
  for (const { node: { id: node } } of lists) {
    const offer = offers.get(node);
    if (!offer) continue;
    for (const { machine, home, opens, folders, closed } of offer.machines) {
      const at = deskPlace(lists, machine) ?? { where: '没写名字的电脑', place: '' }, desk = { machine: machine.id!, home };
      for (const harness of folders.length ? opens : []) {
        const key = `${desk.machine} ${home} ${harness}`;
        if (!desks.has(key)) desks.set(key, { key, node, harness, ...at, desk, roles: [], folders: folders.map((path) => ({ id: path, path, ...pathParts(path) })) });
      }
      for (const s of closed ?? []) {
        const key = `${desk.machine} ${s.id}`;
        if (!shut.has(key)) shut.set(key, { ...s, key, node, harness: s.id.split(':')[0], ...at, desk });
      }
    }
    const { workspaces = [], presets = [] } = offer.here ?? {};
    if (workspaces.length) hosts.push({ key: `${node} dsh`, node, harness: 'dsh', ...places.get(node)!, roles: presets, folders: workspaces.map(({ id, title, path = '', preset }) => ({ id, name: title, path, under: nearest(short(path)), ...(preset ? { role: preset } : {}) })) });
  }
  return { spots: [...desks.values(), ...hosts.sort((a, b) => a.where.localeCompare(b.where, 'zh', { numeric: true }))], shut: [...shut.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)) };
}

/** 没改过的时候，动手前问不问他。Antigravity 先勾上「跳过权限」（属主定的），别家先不勾 */
export const asksFirst = (harness: string): boolean => harness !== 'antigravity';
/** 在这一处开，要交给节点的 */
export const newIn = ({ harness, desk }: Spot, folder: Folder, { role, asks }: { role?: string; asks: boolean }): object => (desk ? { ...desk, harness, folder: folder.id, asks_first: asks } : { harness, workspace: folder.id, ...(role ? { preset: role } : {}) });
/** 关掉的里面有没有这一个 */
export function shutIn({ machines }: Offer, id: string): Pick<Shut, 'desk' | 'id' | 'harness'> | undefined {
  const from = machines.find(({ closed }) => closed?.some((s) => s.id === id));
  return from && { id, harness: id.split(':')[0], desk: { machine: from.machine.id!, home: from.home } };
}
/** 接着用关掉的一个。skips：他勾了「跳过权限」，没动过的照这一家平常的 */
export const takeUp = ({ desk, id, harness }: Pick<Shut, 'desk' | 'id' | 'harness'>, skips = !asksFirst(harness)): object => ({ ...desk, session: id, asks_first: !skips });

export async function getOffer(node: string, signal: AbortSignal): Promise<SessionResult<Offer>> {
  const { status, body } = await call(`${OPEN}?${new URLSearchParams({ node })}`, signal);
  if (status === 200 && Array.isArray(body?.machines)) return { ok: true, data: body as unknown as Offer };
  return denied(body) ?? { ok: false, text: status === 0 ? '连不上市场。' : inChinese(body) ?? '这台没应答。', unavailable: false };
}

/** 没收到准信：可能办了，也可能没有。没写代号的 5xx 是市场自己正在重启。别的都是明说的 */
export const unsure = ({ status, body }: Sent): boolean => status === 0 || (body?.code ? ['machine-silent', 'node-unavailable'].includes(String(body.code)) : status >= 500);
/** 清单旧了的几种：要重新问一次能开什么 */
const STALE = ['folder', 'workspace', 'preset', 'unknown-machine', 'unknown-session'];
/** 没开成，照那台给的代号写清楚。what：哪一家 */
const why = (code: string, what: string): string | undefined => (({
  'browser-refused': '这个浏览器在那台电脑上被点了「不允许」，没有开。十分钟后可以再试一次。',
  'not-live': '那台内存不够，现在开不了。过一会儿再点。',
  'not-signed-in': `那台电脑上的 ${what} 还没登录，先到那边登录。`,
  harness: `那台电脑上没装 ${what}。`,
  model: '那台没有要用的模型，没有开。',
  busy: '那台同时开着的已经满了，等一个歇下来再点。',
  'in-window': '它正开在那台电脑的窗口里：在那个窗口里说，或者先关掉那个窗口。',
  'unknown-machine': '那台电脑没开着，或者不让从网页开了。',
  'unknown-session': '它不在能接着用的里面了，没有接上。',
  folder: '那台现在不让在这个文件夹里开，换一个再点。',
  workspace: '那台已经没有这个工作区了，换一个再点。',
  preset: '那台已经没有这个角色了，换一个再点。',
  'open-failed': '没开成，原因记在那台的日志里。',
  failed: '没开成，原因记在那台的日志里。',
  'no-open-api': '这台 DSH 的版本还不能从这里开会话。',
  audit: '那台现在记不了账，没有开。过一会儿再点。',
}) as Record<string, string>)[code];
const no = ({ body }: Sent, text: string | undefined, otherwise: string) => ({ ok: false as const, text: denied(body)?.text ?? text ?? inChinese(body) ?? otherwise });

/** 没办完的那一次，编号留多久。那台一直记着哪个编号开了哪一个；过了这么久再点同样的，多半就是想另开一个 */
const SAME_FOR = 60 * 60_000;
/** joined 为 false：那台 DSH 开成了，没接进网络，在这里看不了、说不了话。stale：要重新问一次能开什么 */
export type Opened = { ok: true; id: string; joined: boolean } | { ok: false; text: string; stale?: boolean };
/** 开一个，或者把关掉的一个接起来。没收到准信的、开成了的，编号都留着：再点同样的还用它，那台认得出，不会开出两个；全办完了由叫它的抹掉。hand：他亲手点的；harness：开的是哪一家 */
export async function openSession(node: string, what: object, harness: string, book: DraftBook, hand: object, signal: AbortSignal, waits: Waits): Promise<Opened> {
  const key = JSON.stringify([node, what]), was = book.get().sent;
  let sent = was?.key === key && Date.now() - was.at < SAME_FOR ? was : { id: requestId(), key, at: Date.now() };
  for (let again = false; ; again = true) {
    book.set({ sent });
    const { r, asked } = await insist(() => call(OPEN, signal, { node, ...what, ...hand, request_id: sent.id }), signal, waits, unsure), code = String(r.body?.code ?? '');
    if (unsure(r)) return { ok: false, text: '没收到结果，不知道开了没有。再点一次就知道：开过的不会再开一个。' };
    // 收下了，没说清开的是哪一个：编号也留着
    if (code === 'node_session_node_response') return no(r, undefined, '那台没说清开的是哪一个。看看清单里有没有多出来。');
    if (r.status === 200 && typeof r.body?.id === 'string') return { ok: true, id: r.body.id, joined: r.body.joined !== false };
    book.set({ sent: undefined });
    // 这个编号那台记着开过别的：换一个再开
    if (code === 'request-id-conflict' && !again) { sent = { id: requestId(), key, at: Date.now() }; continue; }
    if (asked && code === 'browser-asks') return { ok: false, text: `${unasked(waits)}没有开。写的都还在。` };
    return { ...no(r, why(code, harnessText(harness)), '没开成，稍后再试。'), ...(STALE.includes(code) ? { stale: true } : {}) };
  }
}

/** 开一个新的，接着把第一句话发进去（没写就不发）。opened：开好了，正要说。unsaid：开好了，话没说成（或者说不准），为什么；字由页面放进它的输入框。
 *  说完才算办完：开好了、话还没说就离开了这一页的，回来再点，还是那一个 */
export async function startSession(node: string, what: object, harness: string, book: DraftBook, hand: object, signal: AbortSignal, waits: Waits, opened: () => void): Promise<(Opened & { ok: true; queued?: boolean; unsaid?: SessionProblem }) | (Opened & { ok: false })> {
  const { words } = book.get(), made = await openSession(node, what, harness, book, hand, signal, waits);
  if (!made.ok || signal.aborted) return made;
  let said: SessionResult<string> | undefined;
  if (words.trim() && made.joined) {
    opened();
    said = await sessionChannel(node, made.id).act({ action: 'steer', text: words, ...hand }, signal, waits);
    if (signal.aborted) return made;
  }
  // 在这里说不了话的那种，字留着给他带走
  book.set({ sent: undefined, asks: undefined, ...(made.joined ? { words: '' } : {}) });
  return { ...made, ...(!said ? {} : said.ok ? { queued: !!said.queued } : { unsaid: said }) };
}

/** 答它动手前问的那一步。gone：这一步已经过去了，或者交还给那台的窗口了，在这里不用再答 */
export async function answerPermit(node: string, session: string, permit: string, option: string, hand: object, signal: AbortSignal, waits: Waits): Promise<{ ok: true } | { ok: false; text: string; gone?: boolean }> {
  const id = requestId(), { r, asked } = await insist(() => call(PERMITS, signal, { node, session, key: permit, option, ...hand, request_id: id }), signal, waits, unsure), code = String(r.body?.code ?? '');
  if (r.status === 200 && r.body?.taken === true) return { ok: true };
  if (unsure(r)) return { ok: false, text: '没收到结果，不知道答上没有。看看它往下做了没有，没有就再点一次。' };
  if (code === 'gone') return { ok: false, text: '这一步已经过去了，不用再答。', gone: true };
  if (code === 'not-held') return { ok: false, text: '它回到那台电脑的窗口里了，去那边答。', gone: true };
  if (code === 'option') return { ok: false, text: '它给的回答变了，过几秒看看再点。' };
  if (code === 'browser-refused') return { ok: false, text: '这个浏览器在那台电脑上被点了「不允许」，没有答上。十分钟后可以再试一次。' };
  if (asked && code === 'browser-asks') return { ok: false, text: `${unasked(waits)}没有答上，再点一次。` };
  return no(r, undefined, '没有答上，再点一次。');
}

/** 答不上的几种，照那台给的代号写清楚 */
const UNANSWERED: Record<string, string> = {
  answers: '题目变了，过几秒看看再点。',
  'browser-refused': '这个浏览器在那台电脑上被点了「不允许」，没有答上。十分钟后可以再试一次。',
  'ambiguous-session': '两台电脑报来了同一道题，分不清是哪一台的，没有答上。去它自己的窗口里答。',
  failed: '送过去了，看不出它收下了没有。去那个窗口看一眼。',
  audit: '那台现在记不了账，没有答上。过一会儿再点。',
};
/** 题弹在别的电脑的窗口里，答案是替他按键按进去的，没按成，那台说的是为什么。答了一半的、看不出收没收下的，说法和说一句话的不同；别的照 node-session.ts */
const IN_ITS_WINDOW = '没有答上，去那个窗口里答。', UNPRESSED = new Map([
  ['draft', '你在那个窗口里已经答了一半，没有答上。去那个窗口里答完。'],
  ['view', '在这里答不了这道题，去那个窗口里答。'],
  ['unsent', '按下去了，看不出它收下没有。去那个窗口看一眼，先别再点。'],
  ['dialog', IN_ITS_WINDOW],
]);
/** 答它停下来问的几题（choice-view.ts 的 Keyed），一次交齐，跳过的也写着。text：接在会话名后面的一句；gone：这道题已经过去了，在这里不用再答。last：关掉、刷新这一页之前的最后一下。
 *  那台电脑还没认得这个浏览器的，不在这里干等，写明短码，点过「允许」再答一次 */
export async function answerQuestion(node: string, session: string, key: string, answers: readonly Answer[], hand: object, last = false): Promise<{ ok: true; text: string } | { ok: false; text: string; gone?: boolean }> {
  const id = requestId(), { signal } = new AbortController(), { r } = await insist(() => call(PERMITS, signal, { node, session, key, answers, ...hand, request_id: id }, last), signal, undefined, unsure), { code = '', confirm, why } = r.body ?? {};
  if (r.status === 200 && r.body?.taken === true) return { ok: true, text: '收下了，接着往下做。' };
  if (r.status === 200 && r.body?.delivered === 'queued') return { ok: true, text: r.body.until === 'turn' ? '在忙，手上这一轮完了就看到。' : '那边排着，轮到就看到。' };
  if (unsure(r)) return { ok: false, text: '没收到结果，不知道答上没有。看看它往下做了没有，没有就再点一次。' };
  if (code === 'gone') return { ok: false, text: '这道题已经过去了：在它那边答了，或者它已经自己往下做了。', gone: true };
  if (code === 'browser-asks') return { ok: false, text: `第一次从这个浏览器在那台电脑上办事，没有答上。去那台电脑上点「允许」${confirm ? `（短码 ${String(confirm)}）` : ''}，再点一次。` };
  if (code === 'window') return { ok: false, text: UNPRESSED.get(String(why)) ?? untouched(why, 'answer') ?? IN_ITS_WINDOW };
  return no(r, Object.hasOwn(UNANSWERED, String(code)) ? UNANSWERED[String(code)] : undefined, '没有答上，再点一次。');
}
