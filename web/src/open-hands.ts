/**
 * 「开通换模型」「开通看文件」的判断和读写：这一台要他点哪几样、向那台要、一直问到他点了没有。页面只管画（components/OpenHands.tsx）。
 * 一样一份委托，各管各的，能分开收回。「允许」只在那台自己的页面上点，市场替不了他；能要的只有这几样，范围和天数在服务端定死（server/src/services/node-delegate.ts）。
 * 要到哪了只记在内存里，不跟着小窗走：他去别的标签页点的时候这一页在后台，关了小窗、换到市场的别的页，也照样问。委托是来领的时候才发的，没人问，那一下就白点了。
 */
import { denied, inChinese, type Sent } from './node-session.ts';
import { call } from './seat-session.ts';
import type { NodeRow } from './sessions-view.ts';

const PAIR = '/api/node-sessions/pair';

/** hands：说的话算他本人的、换模型、重置会话；files：看会话文件夹里的文件；handed：连它在回话里亲手交给他的那个也看，放在哪儿都行；deputy：帮我盯轮数用完替他加轮数；sessions：看会话、替人发话，早就有的那一份 */
export type Use = 'hands' | 'files' | 'handed' | 'deputy' | 'sessions';
/** 向那台要的一样。asking：正在要；waiting：等他到那台的页面上点，对着短码；approved：开通了；denied：他在那边点了「拒绝」；gone：过了时间没点；failed：没要成，text 写着为什么 */
export interface Wanted { use: Use; state: 'asking' | 'waiting' | 'approved' | 'denied' | 'gone' | 'failed'; handle?: string; code?: string; url?: string; till?: number; text?: string }

/** 早就有的那一份，不到两个月就到期的，这次一起续上，免得过一阵又要他点一回。没记几时到期的，是按三十天要的老的 */
const SOON = 60 * 86_400_000;
/** 这一台要他点哪几样：他来开的那一样（first）最前，还没开的别的几样跟着，免得他改天再去点一趟。
 *  handed 比 files 大，两样只要一样；他头一次点到文件夹外面的才要 */
export const toOpen = ({ hands, files, until }: NodeRow, first: Use, now: number): Use[] => {
  if (first === 'deputy') return ['deputy'];
  const uses: Use[] = [first];
  if (hands === false) uses.push('hands');
  if (files === false && first !== 'handed') uses.push('files');
  if (until !== undefined && (until === null || Date.parse(until) - now < SOON)) uses.push('sessions');
  return [...new Set(uses)];
};

/** 那台的页面照先后摆，小窗里也照这个 */
const ORDER: readonly Use[] = ['hands', 'files', 'handed', 'deputy', 'sessions'];

const NONE: readonly Wanted[] = [];
const rows = new Map<string, readonly Wanted[]>(), listening = new Set<() => void>();
let opened = 0;
const put = (node: string, all: readonly Wanted[]) => { rows.set(node, all); for (const on of [...listening]) on(); };
const change = (node: string, use: Use, to: Omit<Wanted, 'use'>) => put(node, opening.get(node).map((w) => (w.use === use ? { use, ...to } : w)));
const pending = ({ state }: Wanted) => state === 'waiting' || state === 'asking';
export const opening = {
  subscribe: (on: () => void) => { listening.add(on); return () => { listening.delete(on); }; },
  /** 这一台要到哪了 */
  get: (node: string): readonly Wanted[] => rows.get(node) ?? NONE,
  /** 开成过几样：多了一样，节点那几行就该重读 */
  count: () => opened,
  /** 小窗关了：有了结果的收掉，还等他点的留着接着问 */
  close: (node: string) => put(node, opening.get(node).filter(pending)),
};

/** 不会停的：小窗关了、换了一页也接着办 */
const { signal } = new AbortController();
const ask = (body: object): Promise<Sent> => call(PAIR, signal, body);
/** 没要成、领不到，写给他看的原因 */
const why = ({ status, body }: Sent): string => (/_vault_unavailable$/.test(String(body?.code)) ? '市场的凭据库锁着，收不进来。到「凭据库」解锁以后，再要一次。'
  : status === 0 ? '连不上市场，再要一次。' : (status !== 502 && (inChinese(body) ?? denied(body)?.text)) || '那台没应答，过一会儿再要一次。');

/** 那台的页面上，一样最多摆十分钟 */
const LASTS = 10 * 60_000;
/** 向这一台要这几样，一样一样来。正在要的、等他点的不重复要。头一样是他来开的，没要成就不要后面的，免得他白去点一趟 */
export async function askFor(node: string, uses: readonly Use[]): Promise<void> {
  const was = opening.get(node), fresh = uses.filter((use) => !was.some((w) => w.use === use && pending(w))), mine = ({ use }: Wanted) => fresh.includes(use);
  put(node, [...was.filter((w) => !mine(w)), ...fresh.map((use) => ({ use, state: 'asking' as const }))].sort((a, b) => ORDER.indexOf(a.use) - ORDER.indexOf(b.use)));
  for (const use of fresh) {
    const r = await ask({ action: 'start', use, node }), { handle, code, url } = r.body ?? {};
    if (r.status === 200 && typeof handle === 'string' && typeof url === 'string') change(node, use, { state: 'waiting', handle, code: String(code ?? ''), url, till: Date.now() + LASTS });
    else change(node, use, { state: 'failed', text: why(r) });
    if (opening.get(node).some((w) => w.use === uses[0] && w.state === 'failed')) { put(node, opening.get(node).filter((w) => w.state !== 'asking' || !mine(w))); break; }
    later();
  }
}

/** 隔几秒问一遍点了没有；他从那台的页面回来的那一下，马上问 */
const EVERY = 2_500;
let timer: ReturnType<typeof setTimeout> | undefined, looking = false;
const waiting = () => [...rows].flatMap(([node, all]) => all.filter(({ state }) => state === 'waiting').map((w) => ({ ...w, node })));
function later(): void { if (!looking && timer === undefined && waiting().length) timer = setTimeout(() => void look(), EVERY); }
async function look(): Promise<void> {
  if (looking) return;
  looking = true;
  clearTimeout(timer);
  timer = undefined;
  await Promise.all(waiting().map(async ({ node, use, handle, till }) => {
    const r = await ask({ action: 'poll', use, handle }), state = r.status === 200 ? r.body?.state : undefined;
    // 问的工夫里又要了一次的，这一答不算
    if (opening.get(node).find((w) => w.use === use)?.handle !== handle) return;
    if (state === 'approved') opened++;
    if (state === 'approved' || state === 'denied') change(node, use, { state });
    // 过了时间，那台忘了、市场重启过也一样：手上这个号都不认了
    else if (r.status === 404 || state === 'expired' || state === 'not-found' || Date.now() > till!) change(node, use, { state: 'gone' });
    // 没登录、不是本人、凭据库锁着的，再等也领不到，先说。一时没应答的接着问
    else if ([401, 403, 503].includes(r.status)) change(node, use, { state: 'failed', text: why(r) });
  }));
  looking = false;
  later();
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void look(); });
