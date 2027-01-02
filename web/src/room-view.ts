/**
 * 「聊天室」（/rooms，菜单先只给市场属主）怎么摆、写什么字。一间房就是 A2A-NET 上的一个队，名单只有网络那一份。
 * 送到、排着、在工作、收尾，都是网络和那个会话自己说的；页面只把它们摆出来，不替谁派活，也不替谁说做完了。
 * 说话的分三种：人（市场账号）、智能体（网络上的地址），和在那台宿主上发的（认不出是谁）。智能体说的算它自己的，不算负责人点过头。
 * 服务端给的一行行怎么变成这里的一句句，在 room-says.ts。不碰 React，scripts/rooms-unit.mjs 直接测。
 */
import { matterOf, quoteOf, type Reply } from '../../server/src/closing-words.ts';
import type { Spot } from './cordis-shell/seat-conversation/sessions.ts';
import { clockOf, heldIn, plain, type Badge } from './sessions-view.ts';
import type { Line } from './session-line.ts';
import { replyText } from './todo-view.ts';

export interface Person { readonly kind: 'person'; readonly id: string; readonly name: string }
/** full：名字太长、开头和房里别的几位一样，name 只留了看得出是谁的那一截，这是全名 */
export interface Agent { readonly kind: 'agent'; readonly id: string; readonly name: string; readonly harness: string; readonly full?: string }
export interface Host { readonly kind: 'host'; readonly name: string }
export type Who = Person | Agent | Host;

/** 它停在半路，写为什么。box：停在一件要他点的事上，打开它的会话去答 */
export interface Halt { readonly text: string; readonly box?: true }
/** 房里的一位智能体：清单上那一行和「会话」页写的一样（line）；lead：牵头，没点名就归它；busy：手上有一轮没完；rests：停着，没有在做的；can：此刻说得进去，不能的写为什么（no）；mute：那台的版本还报不上它是哪个会话，换了新版就好；
 *  home：它是哪个节点上的哪个会话，to 是它的会话页，web：从网页上开的；还没报上来的没有 */
export interface Member {
  readonly who: Agent; readonly line: Line; readonly lead?: true; readonly busy: boolean; readonly rests?: true; readonly can: boolean; readonly no?: string; readonly mute?: true;
  readonly home?: { readonly node: string; readonly session: string; readonly to: string; readonly web?: true }; readonly halt?: Halt;
}

/** 说给智能体的一句走到哪了。held：它还没看到（sending 正在送；step 在干活，插进去了，做完手上这一步就看到；round 它那边插不进话，排在这一轮后面；click 要有人在那台的窗口里点一下；lost 没送到，那台多半没连上；no 那台没收）；
 *  elsewhere：没送到的这一句是从别的浏览器说的；code：要他去那台电脑上点「允许」，短码是什么（没给的是空串）；got_at：几时看到的；done_at：那一轮几时收的尾；failed：没进去的、没收尾的为什么 */
export interface Trip { readonly held?: 'sending' | 'step' | 'round' | 'click' | 'lost' | 'no'; readonly elsewhere?: true; readonly code?: string; readonly got_at?: number; readonly done_at?: number; readonly failed?: string }

/** 他回的是什么。said：带着它的是房里的哪一句；soon：点了还没送出去，留几秒给他收回；away：在房间外面回的，自己打的字不记（没有 text）；picked：回的是它给的那几样里的一样；pairs：点的回答，各答的是哪一件 */
export interface Answer { readonly by: Who; readonly text?: string; readonly at?: number; readonly said?: string; readonly soon?: string; readonly away?: true; readonly picked?: true; readonly pairs?: readonly (readonly [quote: string, words: string])[] }
/** 它收尾时问的：等哪一位定、问的是什么、写明了回哪几个字的几样（和「会话」页认的一样，closing-words.ts）。left：还等着的，里面是剩下能点的几样，没有这一项就是不等了；answers：他回过的 */
export interface Ask { readonly of: Person; readonly ask: string; readonly about?: string; readonly offered: readonly Reply[]; readonly left?: readonly Reply[]; readonly answers: readonly Answer[] }

/** 房里的一句。cut：只读到开头；full：点出来的回答，发出去的整句是什么（text 只写回的那几个字）；to：说给哪一位；re、reText：回的是哪一句，它开头写着什么；receipt：这是它那一轮的收尾；aside：以前点进去单独和哪一位说的（那一位的 id） */
export interface Said {
  readonly id: string; readonly at: number; readonly by: Who; readonly to?: Agent; readonly text: string; readonly cut?: true; readonly full?: string;
  readonly re?: string; readonly reText?: string; readonly receipt?: true; readonly aside?: string; readonly trip?: Trip; readonly ask?: Ask;
}

/** 一间房。place：在哪台，几台上都有房间的才写；asks：还等着负责人定的几件，先问的在前；last：最后说的一句；says：打开过的才有，还没读到的没有；
 *  more：往前还有没读来的；loose：这一刻以前只读来了还等着的几件，中间隔着没读的；trouble：刚才没读成，为什么；ledger 是 false：那台还给不出他们互相说的话 */
export interface Room {
  readonly id: string; readonly name: string; readonly place?: string; readonly chief: Person; readonly people: readonly Person[]; readonly members: readonly Member[];
  readonly asks: readonly { readonly id: string; readonly at: number }[]; readonly last?: Pick<Said, 'by' | 'at' | 'text'>;
  readonly says?: readonly Said[]; readonly more?: true; readonly loose?: number; readonly reading?: true; readonly trouble?: string; readonly ledger?: false;
}

/** 叫谁：看的人自己的名字后面写「（你）」，两个同名的也分得出 */
export const whoText = (who: Who, me: string): string => (who.kind === 'host' ? (who.name ? `${who.name}（在那台宿主上发的）` : '在那台宿主上发的') : who.kind === 'person' && who.id === me ? `${who.name}（你）` : who.name);
/** 是哪一位；在宿主上发的认不出 */
export const idOf = (who: Who): string => (who.kind === 'host' ? '' : who.id);

// —— 说出去的一句走到哪了 ——

/** 三步：已收到、在工作、收尾。on：done 过了，now 正在这一步，wait 还没到、不知道，bad 没成 */
export interface Step { readonly key: 'got' | 'work' | 'end' | 'why'; readonly text: string; readonly on: 'done' | 'now' | 'wait' | 'bad' }
/** 那一轮没有收尾的话：写什么、为什么。没看到它怎么收尾的（blind），不说它没做完，也不说干了多久 */
const OVER = new Map<string, { end: string; on: Step['on']; why: string; blind?: true }>([
  ['stopped', { end: '没做完', on: 'bad', why: '被停下了' }],
  ['dead', { end: '作废了', on: 'bad', why: '网络上这一件过期，没人接' }],
  ['quiet', { end: '完了', on: 'done', why: '它没留话' }],
  ['gap', { end: '没看到收尾', on: 'wait', why: '中间断过一段，没读到', blind: true }],
  ['anew', { end: '没看到收尾', on: 'wait', why: '它的记录换过了', blind: true }],
]);
export function stepsOf({ got_at, done_at, failed }: Trip, now = Date.now(), halt?: Halt): readonly Step[] {
  const got: Step = { key: 'got', text: got_at === undefined ? '已收到' : `已收到 ${clockOf(got_at, now)}`, on: got_at === undefined ? 'wait' : 'done' };
  if (done_at === undefined) return [got, got_at === undefined ? { key: 'work', text: '在工作', on: 'wait' } : halt ? { key: 'work', text: halt.text, on: 'bad' } : { key: 'work', text: `在工作 ${spanText(now - got_at)}`, on: 'now' }, { key: 'end', text: '回执', on: 'wait' }];
  const over = failed ? OVER.get(failed) ?? { end: '没做完', on: 'bad' as const, why: '' } : undefined;
  return [
    ...(got_at === undefined ? [] : [got]), ...(got_at === undefined || done_at <= got_at || over?.blind ? [] : [{ key: 'work', text: `干了 ${spanText(done_at - got_at)}`, on: 'done' } as const]),
    { key: 'end', text: `${over?.end ?? '回执'}${over?.blind ? '' : ` ${clockOf(done_at, now)}`}`, on: over?.on ?? 'done' }, ...(over?.why ? [{ key: 'why', text: over.why, on: over.on } as const] : []),
  ];
}

/** 说出去的还撤不撤得回：排着的、等人点的、没送到的撤得回；正在送的、插进去了的、它看到了的撤不回 */
export const recallable = ({ held, got_at }: Trip): boolean => got_at === undefined && ['round', 'click', 'lost', 'no'].includes(held ?? '');

/** 一句话能办的：back 撤回，again 再送一次，how 看它怎么做的（右边翻到那一轮），see 在右边打开它的会话，quit 不等他去那台点「允许」了 */
export type Act = 'back' | 'again' | 'how' | 'see' | 'quit';
export interface Way { readonly steps?: readonly Step[]; readonly text?: string; readonly acts: readonly Act[] }
/** 隔了这么久还没送到的，不再自己送（服务端也这么判）；排着的那一句，它停下这么久还没进去，才说它卡住了：清单报得慢，刚停的那一下不算 */
const TOO_OLD = 12 * 3_600_000, CALM = 90_000;
/** 走到哪了、接下来会怎样、此刻能点什么。it：说给的那一位此刻怎样；whyNot：那台没收，照它的代号写成一句话；told：它的回执就摆在房里，「看它怎么做的」写在回执那一句上 */
export function wayOf({ at, trip = {} }: Pick<Said, 'at' | 'trip'>, it: Pick<Member, 'rests' | 'line' | 'halt' | 'home'> | undefined, now: number, whyNot: (failed: string) => string, told = false): Way {
  const { held, elsewhere, code, got_at, done_at, failed = '' } = trip, see: Act[] = it?.home ? ['see'] : [];
  if (got_at !== undefined || done_at !== undefined) {
    const halt = done_at === undefined ? it?.halt : undefined;
    return { steps: stepsOf(trip, now, halt), acts: halt?.box ? see : it?.home && got_at !== undefined && !told ? ['how'] : [] };
  }
  if (code !== undefined) return { text: `头一次从这个浏览器对它说话，要你到那台电脑上点一下：那边弹出了一个框，${code ? `短码是「${code}」就点「允许」` : '点「允许」'}，这里自己接着送。`, acts: ['quit'] };
  if (held === 'sending') return { text: '正在送…', acts: [] };
  if (held === 'step') return { text: '插进去了：它在干活，做完手上这一步就看到。', acts: [] };
  if (held === 'round') return it?.rests && now - Math.max(at, it.line.at ?? 0) > CALM ? { text: '它停下了，这句还没进去：打开它的会话看卡在哪。', acts: ['back', ...see] } : { text: '排着：它那边插不进话，手上这一轮完了就看到。', acts: ['back'] };
  if (held === 'click') return { text: '排着：要有人在那台的窗口里点一下收下，它才看到。', acts: ['back'] };
  if (held === 'no') return { text: whyNot(failed), acts: ['again', 'back'] };
  if (held === 'lost') {
    const [, why = ''] = failed.split(':'), stuck = failed.startsWith('window:') ? heldIn(why === 'view' ? 'dialog' : why) : undefined;
    if (failed === 'stopped') return { text: '没送到：你停了它那一轮，不再自己送。', acts: ['again', 'back'] };
    if (now - at > TOO_OLD) return { text: '没送到，隔得太久了，不再自己送。', acts: ['again', 'back'] };
    if (elsewhere) return { text: '还没送到。要在你说这句的那个浏览器里开着市场，才会自己再送；也可以在这里再送一次。', acts: ['again', 'back'] };
    return { text: stuck ? `还没送进去：${stuck.at}，${stuck.go}，这一句自己会进去。` : '还没送到：那台电脑没连上。连上以后，有一个市场的页面开着，就自己送进去，不用再说一遍。', acts: ['back'] };
  }
  return failed === 'unseen' ? { text: '那边收下了，可它的记录里没有这一句：打开它的会话看一眼。', acts: see } : { steps: stepsOf(trip, now), acts: [] };
}
/** 「看它怎么做的」翻到哪。它看到这一句的那一刻起，就是那一轮；它说的，找得到回的是他哪一句，也从那一句看起，找不到的从它说的这一句往回看。
 *  在网络上交代的几件，还不知道落在哪一轮里：没有 */
export function spotOf(said: Said, says: readonly Said[]): Spot | undefined {
  if (said.by.kind === 'person') return said.to && said.trip?.got_at !== undefined ? { text: said.full ?? said.text, time: said.trip.got_at } : undefined;
  const [, seq] = /^(?:end|word):.+:(\d+)$/.exec(said.id) ?? [];
  if (seq === undefined) return undefined;
  const his = said.re === undefined ? undefined : says.find((s) => s.id === said.re && s.by.kind === 'person');
  return (his && spotOf(his, says)) ?? { text: said.text, time: said.at, seq: Number(seq) };
}
/** 说出去了、它还没看到的 */
export const undelivered = ({ trip }: Pick<Said, 'trip'>): boolean => !!trip && trip.got_at === undefined && trip.done_at === undefined;

/** 多久：不到一分钟写「不到 1 分钟」，过了一小时写到分 */
export function spanText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  return min < 1 ? '不到 1 分钟' : min < 60 ? `${min} 分钟` : min % 60 ? `${Math.floor(min / 60)} 小时 ${min % 60} 分` : `${min / 60} 小时`;
}

// —— 从早到晚摆开 ——

/** 单独聊的，隔了这么久又说的，另起一张 */
export const PAUSE = 10 * 60_000;
/** 摆出来的一格：哪一天、一句话、单独聊的一段（收成一张，点开看全部）、中间隔着没读的 */
export type Entry = { readonly kind: 'day' | 'gap'; readonly key: string; readonly text: string } | { readonly kind: 'said'; readonly key: string; readonly said: Said }
  | { readonly kind: 'aside'; readonly key: string; readonly withId: string; readonly says: readonly Said[] };

/** 从早到晚摆开。单独聊的几句收在它开始的那个位置，后面再说的长在同一张里，不往下跑；停了十分钟以上又聊的，另起一张。
 *  loose：这一刻以前只读来了还等着的几件，和后面的隔开 */
export function entriesOf(says: readonly Said[], now = Date.now(), loose?: number): readonly Entry[] {
  const out: Entry[] = [], open = new Map<string, { at: number; says: Said[] }>();
  let day = '', apart = loose === undefined;
  for (const said of says) {
    if (!apart && said.at >= loose!) { apart = true; if (out.length) { out.push({ kind: 'gap', key: 'gap', text: '上面这几件问得早，还等着；中间说过的没摆出来。' }); day = ''; } }
    const going = said.aside === undefined ? undefined : open.get(said.aside);
    if (going && said.at - going.at < PAUSE) { going.says.push(said); going.at = said.at; continue; }
    const today = dayText(said.at, now);
    if (today !== day) { day = today; out.push({ kind: 'day', key: `day ${today} ${apart}`, text: today }); }
    if (said.aside === undefined) { out.push({ kind: 'said', key: said.id, said }); continue; }
    const talk = { at: said.at, says: [said] };
    open.set(said.aside, talk);
    out.push({ kind: 'aside', key: `aside ${said.id}`, withId: said.aside, says: talk.says });
  }
  return out;
}
/** 哪一天。去年的写上年份 */
function dayText(at: number, now: number): string {
  const of = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((of(now) - of(at)) / 86_400_000), d = new Date(at);
  return days === 0 ? '今天' : days === 1 ? '昨天' : `${d.getFullYear() === new Date(now).getFullYear() ? '' : `${d.getFullYear()} 年 `}${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/** 一句话的开头，写在「回哪一句」后面。很长的先截一段再去掉写法 */
export const headOf = (text: string, most = 18): string => { const words = [...plain(text.slice(0, 20 * most + 400))]; return words.length > most ? `${words.slice(0, most).join('')}…` : words.join(''); };
/** 回哪一句，连引号一起写：那一句里面的引号换一种，不和外面的混 */
export const quoteHead = (text: string, most?: number): string => `「${headOf(text, most).replace(/「/g, '『').replace(/」/g, '』')}」`;

// —— 等谁定 ——

/** 改了主意再说的，开头写明白 */
export const AGAIN = '改主意了，';
/** 回过的这一件还收不收得回：点了还没送出去的、送了还没到它眼前的收得回；它看到了的、在别处回的收不回，要改只能再说一句 */
export const takesBack = ({ soon, said }: Answer, says: readonly Said[]): boolean => soon !== undefined || (said !== undefined && recallable(says.find((s) => s.id === said)?.trip ?? { got_at: 0 }));
/** 改主意时现成的几句：回过的那一件里，没选的几样。button：按钮上写的；words：放进框里、发出去的整句 */
export function insteads({ ask, offered, left = [], answers }: Ask): readonly { readonly button: string; readonly words: string }[] {
  const open = new Set(left.map(matterOf)), of = (r: Reply): string => quoteOf(r.says ?? ask), several = new Set(offered.map(of)).size > 1;
  const now = (r: Reply): boolean => answers.some(({ text = '', pairs }) => (pairs ?? [[of(r), text]]).some(([quote, words]) => quote === of(r) && (words === r.text || words === AGAIN + r.text)));
  return offered.filter((r) => !open.has(matterOf(r)) && !now(r)).map((r) => ({ button: (several ? `「${headOf(of(r), 8)}」` : '') + AGAIN + r.text, words: replyText({ ask }, [{ ...r, text: AGAIN + r.text }]) }));
}
/** 回的是它给的那几样里的一样，写「定了」；说了别的、在别处说的，只写「回了」，不替他说成定了 */
export const answered = ({ picked }: Answer): string => (picked ? '定了' : '回了');

/** 它正有一件等看着的这位定，接着打的字算回哪一件：点过「不回这句」（null）的不算，点过「改主意」的照那一件，别的是它最后问的 */
export function aboutIn(says: readonly Said[], to: string, me: string, about?: string | null): Said | undefined {
  return about === null ? undefined : about !== undefined ? says.find((s) => s.id === about) : says.filter((s) => s.ask?.left && s.ask.of.id === me && idOf(s.by) === to).at(-1);
}
/** 等谁定：看的人自己就是，写「等你定」；等别人的，写那一位的名字 */
export const waitText = (of: Person, me: string): string => (of.id === me ? '等你定' : `等 ${of.name} 定`);
/** 页头和房间清单上写的：等谁定几件 */
export const waitsOf = ({ chief, asks }: Pick<Room, 'chief' | 'asks'>, me: string): { readonly text: string; readonly mine: boolean; readonly first: string } | undefined => (asks.length ? { text: `${waitText(chief, me)} ${asks.length} 件`, mine: chief.id === me, first: asks[0].id } : undefined);

/** 没点名归谁：牵头那一位，没有写明谁牵头的归名单上第一位 */
export const leadOf = (members: readonly Member[]): Member | undefined => members.find((m) => m.lead) ?? members[0];
/** 没点名先说给谁：牵头的说得进去就是它，不然是名单上头一位说得进去的 */
export const firstTo = (members: readonly Member[]): Member | undefined => { const lead = leadOf(members); return lead?.can ? lead : members.find((m) => m.can); };
/** 刚进来先看着哪一位：没点名先说给的那位；一位都说不进去的，先看在干活的，再是看得到会话的 */
export const atFirst = (members: readonly Member[]): Member | undefined => firstTo(members) ?? members.find((m) => m.busy) ?? members.find((m) => m.home) ?? members[0];
/** 房里几位的名字：「--」隔开的几截里，开头和别的一位一样的去掉，看得出是谁的那一截写在最前。去掉以后分不清谁是谁的，写全名 */
export function shortNames(names: readonly string[]): readonly string[] {
  const cut = names.map((name) => name.split('--')), short = cut.map((its, i) => {
    let n = 0;
    while (n < its.length - 1 && cut.some((other, j) => j !== i && its.slice(0, n + 1).every((part, k) => part === other[k]))) n++;
    return its.slice(n).join('--').trim() || names[i];
  });
  return names.map((name, i) => (short.some((s, j) => j !== i && (s === short[i] || names[j] === short[i])) ? name : short[i]));
}
/** 只为说得上话、直接连着的，网络上也写成一个队：只有两位的、建的人在名字里写明「直连」的。收在「其他」里，不和房间混着排 */
export const isLink = ({ name, members }: Pick<Room, 'name' | 'members'>): boolean => members.length < 3 || name.includes('直连');
/** 房间清单上那一行的颜色和签：有等你定的最前，有断开的其次，再是有在干活的。一位都还看不清的，不说都空着 */
export function roomSign({ members, chief, asks }: Pick<Room, 'members' | 'chief' | 'asks'>, me: string): Badge {
  const waits = chief.id === me ? asks.length : 0, lost = members.filter((m) => m.line.state === 'lost').length, busy = members.filter((m) => m.busy).length, seen = members.some((m) => m.home);
  return waits ? { text: `等你定 ${waits} 件`, tone: 'waiting', state: 'waiting' } : lost ? { text: `${lost} 个断了`, tone: 'broken', state: 'lost' } : busy ? { text: `${busy} 个在干活`, tone: 'working', state: 'working' }
    : { text: !members.length ? '还没有人' : seen ? '都空着' : '还没报上来', tone: 'plain', state: 'idle' };
}
