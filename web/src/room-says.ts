/**
 * 服务端记着的一行行（server/src/services/rooms.ts），变成房里的一句句话：谁说给谁、走到哪了、哪一句是回执、哪几件还等着负责人定、他回的是什么。
 * 还没到服务端的几句（mine）也照这一套摆：正在送的先摆着，点了回答、留几秒给他收回的（soon）只写在那一件旁边。不碰 React，scripts/rooms-unit.mjs 直接测。
 */
import { mattersIn, quotedIn, stillOpen, type Ask as Question, type Asked, type Reply } from '../../server/src/closing-words.ts';
import { answersNothing } from '../../server/src/session-words.ts';
import { AGAIN, headOf, type Agent, type Answer, type Ask, type Person, type Said, type Trip, type Who } from './room-view.ts';

interface Party { readonly kind: 'person' | 'agent' | 'host'; readonly id?: string; readonly name: string; readonly harness?: string }
/** 服务端给的一行。page：在这个页面上说的；net：网络上交出去的一件；back：它的回执；word：插在半路的一句，它先回的一句；end：一轮的收尾，asked 是里面问负责人的。
 *  re：page 答的是哪一次收尾，别的是回的哪一行；moved、moved_at：他在房间外面点的现成回答（一行一件）、几时都答过了 */
export interface Row {
  readonly id: string; readonly at: number; readonly kind: 'page' | 'net' | 'back' | 'word' | 'end'; readonly by: Party; readonly to?: Party; readonly text: string; readonly cut?: true;
  readonly re?: string; readonly aside?: string; readonly moved?: string; readonly moved_at?: number; readonly asked?: Question; readonly trip?: Trip;
  /** 点了回答、还没送出去的：收回用的编号 */
  readonly soon?: string;
}
/** 还等着他的一件，写在哪一次收尾里；replies：写着好几件的，他回过其中几件，这是剩下的 */
export interface Open { readonly id: string; readonly replies?: readonly Reply[] }

export const whoOf = ({ kind, id = '', name, harness = '' }: Party): Who => (kind === 'person' ? { kind, id, name } : kind === 'agent' ? { kind, id, name, harness } : { kind, name });
const agentOf = (p: Party | undefined): Agent | undefined => (p?.kind === 'agent' && p.id ? { kind: 'agent', id: p.id, name: p.name, harness: p.harness ?? '' } : undefined);

const BACK = ':back';
const fold = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** 回执说的就是这次收尾的开头：网络那本账只留前 200 字 */
const begins = (end: Row, back: Row): boolean => fold(end.text).startsWith(fold(back.text).replace(/(?:…|\.{3})$/, '').trimEnd());
/** 替别的智能体做的那一轮：它的收尾和网络上的回执说的是同一件事 */
const forAgent = ({ kind, re = '' }: Row): boolean => kind === 'end' && re.startsWith('net:') && !re.endsWith(BACK);

/** 摆开的一句句，从早到晚。asks：服务端数出来还等着负责人的几件，和 rows 是同一次读到的；mine：自己手上、还没到服务端的几句 */
export function saidOf(rows: Iterable<Row>, asks: readonly Open[], chief: Person, mine: readonly Row[] = []): readonly Said[] {
  const all = [...rows, ...mine].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), at = new Map(all.map((r) => [r.id, r]));
  const open = new Map(asks.map((a) => [a.id, a])), ends = new Map(all.filter(forAgent).map((r) => [r.re!, r])), his = new Map<string, Row[]>();
  for (const r of all) if (r.kind === 'page' && r.re) his.set(r.re, [...his.get(r.re) ?? [], r]);
  const endOf = (back: Row): Row | undefined => { const end = ends.get(back.re ?? ''); return end && begins(end, back) ? end : undefined; };
  /** 同一件事只摆一份。收尾里问了负责人的，摆收尾：按钮要跟着它；没问的，摆回执 */
  const stands = (r: Row): boolean => !r.soon && (forAgent(r) ? !!r.asked || !at.has(r.re! + BACK) : r.kind !== 'back' || !endOf(r)?.asked);
  /** 回的是哪一句。那一句没摆出来、由收尾代它摆着的，指到收尾上 */
  const target = ({ re }: Row): Row | undefined => { const r = at.get(re ?? ''), to = r && (stands(r) ? r : r.kind === 'back' ? endOf(r) : undefined); return to && stands(to) ? to : undefined; };
  return all.filter(stands).map((r): Said => {
    const to = agentOf(r.to), re = target(r), pairs = r.kind === 'page' && re ? quotedIn(r.text) : null, back = forAgent(r) ? at.get(r.re! + BACK) : undefined, whole = r.kind === 'back' && r.cut ? endOf(r) : undefined;
    const text = pairs?.length === 1 ? pairs[0][1] : (whole ?? r).text, ask = r.asked && askOf(r, r.asked, open.get(r.id), his.get(r.id) ?? [], mine, chief);
    return {
      id: r.id, at: r.at, by: whoOf(r.by), ...(to ? { to } : {}), text, ...((whole ?? r).cut ? { cut: true as const } : {}), ...(text === r.text || r.kind !== 'page' ? {} : { full: r.text }),
      ...(re ? { re: re.id, reText: headOf(pairs?.length === 1 ? pairs[0][0] : re.asked?.ask ?? quotedIn(re.text)?.map(([, words]) => words).join('、') ?? re.text) } : {}),
      ...(r.kind === 'back' || (r.kind === 'end' && !r.re?.endsWith(BACK) && (!back || begins(r, back))) ? { receipt: true as const } : {}),
      ...(r.aside ? { aside: r.aside } : {}), ...(r.trip ? { trip: r.trip } : {}), ...(ask ? { ask } : {}),
    };
  });
}

/** 这一次收尾里问的：还剩什么没答，他回过什么。不等了、也没有回过的（它又问了一遍、自己说不用定了），不写 */
function askOf(r: Row, { ask, about, replies = [] }: Question, still: Open | undefined, his: readonly Row[], mine: readonly Row[], chief: Person): Ask | undefined {
  const one: Asked = { ask, ...(about ? { about } : {}), replies }, answers = answersOf(r, one, his, chief);
  // 服务端数的时候还没看到的几句，在这里先算上：点下去，按钮当场就换成他回的那几个字
  const left = still && his.filter((a) => mine.includes(a)).reduce<readonly Asked[]>((all, a) => stillOpen(all, a.text), [{ ...one, replies: still.replies ?? replies }])[0];
  return left || answers.length ? { of: chief, ask, ...(about ? { about } : {}), offered: replies, ...(left ? { left: left.replies ?? [] } : {}), answers } : undefined;
}

/** 他回过的，一句一行，先回的在前。同一件回过两遍的只留后一遍；写着好几件的，写明各答的是哪一件 */
function answersOf(r: Row, one: Asked, his: readonly Row[], chief: Person): readonly Answer[] {
  const offered = new Set((one.replies ?? []).flatMap(({ text }) => [text, AGAIN + text])), several = mattersIn(one.replies).length > 1, told = new Set<string>(), out: Answer[] = [];
  const all: { text?: string; answer: Omit<Answer, 'text' | 'picked' | 'pairs'> }[] = [
    ...(r.moved ? [{ text: r.moved, answer: { by: chief, away: true as const } }] : []),
    // 都答过了，点过的那几行却没答全：后面是他自己打的字，说了什么不记
    ...(r.moved_at !== undefined && (!r.moved || stillOpen([one], r.moved).length) ? [{ answer: { by: chief, away: true as const, at: r.moved_at } }] : []),
    ...his.map((a) => ({ text: a.text, answer: { by: whoOf(a.by), at: a.at, ...(a.soon ? { soon: a.soon } : { said: a.id }) } })),
  ];
  for (const { text, answer } of all.reverse()) {
    if (text !== undefined && answersNothing(text)) continue;
    const quoted = text === undefined ? null : quotedIn(text), pairs = several && quoted ? quoted.filter(([quote]) => !told.has(quote)) : quoted, key = several && quoted ? pairs!.map(([quote]) => quote) : [''];
    if (!key.length || (key[0] === '' && told.has(''))) continue;
    for (const k of key) told.add(k);
    const words = pairs ? pairs.map(([quote, said]) => (several ? `「${headOf(quote, 12)}」${said}` : said)).join('；') : text, picked = pairs ? pairs.every(([, said]) => offered.has(said)) : offered.has((text ?? '').trim());
    out.unshift({ ...answer, ...(words === undefined ? {} : { text: words }), ...(pairs ? { pairs } : {}), ...(picked ? { picked: true as const } : {}) });
  }
  return out;
}
