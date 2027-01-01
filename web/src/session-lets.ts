/**
 * 「某某可以对他说话」这个开关。别的电脑上开着的窗口只收属主本人的话；他给哪个会话打开了，市场指定的那一个智能体才说得进去（server/src/services/session-lets.ts）。
 * 叫什么由服务端给，市场没指定谁的，没有这个开关。开和关只认他亲手点的。关了，市场这边当场就算；那台跟没跟着关、排着的撤没撤干净，照它答的写。
 */
import type { Waits } from './cordis-shell/conversation-datasource.ts';
import { denied, inChinese, insist, unasked } from './node-session.ts';
import { call, requestId, type SessionResult } from './seat-session.ts';
import { unsure } from './session-open.ts';
import type { Row, SessionRow } from './sessions-view.ts';

const LETS = '/api/node-sessions/lets';

/** 那台说现在开不了，照代号写为什么、怎么才开得了 */
const SHUT = new Map([
  ['older', '那台电脑上的程序还是旧的，换成新的才开得了。'],
  ['off', '那台电脑停用了「替你打字」，在那台上打开以后才开得了。'],
  ['lost', '那台电脑没有消息了，等它报上来再开。'],
  ['ambiguous', '有两台电脑都报了这个会话，分不清是哪一个，暂时开不了。'],
  ['window', '它不在能代打的窗口里（Mac 上只认「终端」和 tmux），从这里开不了。'],
  ['exited', '它没开着，重新打开这个会话以后才开得了。'],
  ['access', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，点掉以后才开得了。'],
  ['no-entry', '这个程序不从外面收话，开不了。'],
]);
const shutText = (why: unknown): string => SHUT.get(String(why)) ?? '那台现在开不了，过一会儿再看。';

/** name：给谁的；on：开着；half：这边关了，那台还没跟着关；no：现在开不了，为什么 */
export interface Lets { readonly name: string; readonly on: boolean; readonly half?: true; readonly no?: string }
/** 没有这个开关的：节点自己的 DSH 会话，市场没指定谁，本来就谁也说不了话的 */
export function letsOf({ speaker, lets, can, cannot }: Pick<Row, 'speaker' | 'lets' | 'can' | 'cannot'>): Lets | undefined {
  if (!speaker || !(lets || cannot?.lets || can.includes('lets') || can.includes('say'))) return undefined;
  if (lets?.on) return { name: speaker, on: true };
  return { name: speaker, on: false, ...(lets ? { half: true } : {}), ...(can.includes('lets') ? {} : { no: shutText(cannot?.lets ?? 'older') }) };
}

/** 办成了。lets：清单上这一行该写成什么；text：说一句办到哪一步了；left：还有没办干净的 */
export interface LetsDone { readonly lets?: SessionRow['lets']; readonly text: string; readonly left?: true }
/** 它排着的，一起撤下来几句、几句说不准。开的时候也可能有：上一次开着时说的、还没进去的，不再送 */
const drawn = (on: boolean, { recalled, going }: Record<string, unknown>): string => `${recalled ? `${on ? '先前' : '它'}排着的 ${recalled} 句一起撤下来了。` : ''}${going ? `有 ${going} 句来不及撤，可能已经进去了。` : ''}`;
/** 那台没跟着关，接下来会怎样。machine：有一台电脑没应答；lapsed：开它的那份授权已经收回或者到期了；别的，这里过一会儿再去关 */
const lateText = (late: unknown, some: boolean): string => (late === 'machine' ? `${some ? '还有一台' : '那台'}电脑没应答：它一连上就先关，排着的不会抢先进去。`
  : late === 'lapsed' ? '开它用的那份授权已经收回了，还排着的由那台自己撤下，最多一分钟。'
  : late ? '那台还没跟着关，它排着的可能还会进去；过一会儿这里自己再去关一次。' : '');
/** 关上了：排着的撤干净没有，那台跟没跟着关 */
function closed(name: string, body: Record<string, unknown>): LetsDone {
  const some = !!body.recalled || !!body.going, left = !!body.going || !!body.late;
  return { text: `关上了，${name}说不进去了。${drawn(false, body)}${lateText(body.late, some)}`, ...(left ? { left } : {}) };
}
/** 开、关。没收到答复的，自己拿同一个编号再送几次。hand：他亲手点的；waits：头一次从这个浏览器去动那台电脑，要等他在那台上点「允许」。没办成的，写的是一整句，看得出开着没有 */
export async function setLets(node: string, session: string, name: string, on: boolean, hand: object, signal: AbortSignal, waits: Waits): Promise<SessionResult<LetsDone>> {
  const id = requestId(), { r } = await insist(() => call(LETS, signal, { node, session, on, ...hand, request_id: id }), signal, waits, unsure);
  const { status, body } = r, code = String(body?.code ?? ''), no = (text: string): SessionResult<LetsDone> => ({ ok: false, unavailable: false, text: text + drawn(on, body ?? {}) });
  if (status === 200 && body?.ok === true) {
    return { ok: true, data: on ? { lets: body.lets as SessionRow['lets'], text: `打开了，${name}可以对他说话。${drawn(on, body)}它说的写着是它说的；要你点「允许」的框，照旧只认你。再点一下就关。` } : closed(name, body) };
  }
  // 那台收下了、没说开没开着的，也算没个准信
  if (unsure(r) || code === 'session_lets_unconfirmed') return no(`没收到结果，不知道${on ? '打开' : '关上'}没有。看一眼这个按钮，没变就再点一次。`);
  if (code === 'browser-asks') return no(`${unasked(waits)}没有打开。`);
  if (code === 'browser-refused') return no('这个浏览器在那台电脑上被点了「不允许」，没有打开。十分钟后可以再试一次。');
  const why = denied(body)?.text ?? (code === 'session_lets_cannot' ? shutText(body?.why) : inChinese(body) ?? '那台没有接，过一会儿再点。');
  return no(on ? `没有打开：${why}` : `没有关上：${why}`);
}
