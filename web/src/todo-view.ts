/**
 * 全景上的一张单子「要你动手」，只给市场属主：凡是等他本人的都在这一张上——会话在等的、智能体请他办的、等他点「允许」的配对、等他拍板的。
 * 有期限的按期限，没有的新来的在前；办完自己消失。会话早先问过、没写期限的收成一行，另外数。这里只管判断：哪些上单子、怎么排、写什么话，画在 components/TodoList.tsx。
 * 件数只有一个：全景的那一句、单子的标题、侧栏的角标，都数这里给出来的。不碰 React，scripts/todo-view-unit.mjs 直接测。
 */
import { splitElsewhereStale, groupCards, isMine, waitingSince, type AttentionItem } from './attention-view.ts';
import { leftText } from './choice-view.ts';
import { mattersIn, quoteOf, type Reply } from '../../server/src/closing-words.ts';
import type { Draft } from './cordis-shell/seat-conversation/drafts.ts';
import type { Talks } from './home-view.ts';
import { canReply, clockOf, letAsk, letNeed, needsOf, parts, placesOf, stillAsked, talkKey, type Click, type Handled, type Marks, type Need, type NodeList, type Row } from './sessions-view.ts';

/** 智能体请他办的一件事（server/src/services/session-drafts.ts 核过长短、看不见的字、去处）。by：几点前；answers：能点的回答，按钮写 label，点了发 text */
export interface TodoAsk { title: string; advice?: string; why?: string; by?: number; link?: string; steps?: string[]; answers?: { label: string; text: string }[] }
/** 智能体放着等他的一份：拟好的一句话（text）、请他办的一件事（todo），或者两样都有 */
export interface Placed extends Draft { readonly node: string; readonly todo?: TodoAsk }

/** at：从几时等起；until：到几时为止；from：排先后照哪一刻，没有就照 at */
export type Todo = { key: string; at: number; until?: number; from?: number } & (
  /** 一个会话等着他的一件；一个会话有几件，就是几条。voice：那台认不认是他本人说的。need 里的 replies、choose 是当场就能点的，点不了的已经去掉；整段、几样选项照样留着给他看 */
  | { kind: 'talk'; row: Row; need: Need; voice?: boolean }
  /** name、where：说给哪个会话听、在哪台机器，row：清单上的那一行；voice：那台认不认是他本人说的 */
  | { kind: 'entry'; entry: Placed; row?: Row; name: string; where: string; voice?: boolean }
  | { kind: 'click'; click: Click; where: string; place: string; href: string }
  | { kind: 'decide'; item: AttentionItem });

/** 有期限的在前、近的更前；都没有的，新来的在前：放了几天没理的不总压在最上面，收起来的也是它们。同一刻来的，一个会话的几件照它窗口里的次序 */
export const inOrder = (all: readonly Todo[]): Todo[] => {
  const whose = (t: Todo) => (t.kind === 'talk' ? `talk ${t.row.key}` : t.key), when = (t: Todo) => t.from ?? t.at;
  return [...all].sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity) || when(b) - when(a) || (whose(a) === whose(b) ? 0 : whose(a) < whose(b) ? -1 : 1));
};

/** 一份请他办的事，说给哪个会话听、在哪台机器、那台认不认是他本人说的。会话不在清单上（归档了、那台没应答）的，不写名字 */
export function entryOf(entry: Placed, lists: readonly NodeList[], rows: readonly Row[]): Extract<Todo, { kind: 'entry' }> {
  const row = rows.find((r) => r.id === entry.session && r.node === entry.node) ?? rows.find((r) => r.id === entry.session);
  return { kind: 'entry', key: `entry ${entry.id}`, at: entry.at, until: entry.todo?.by, entry, row, name: row?.name ?? '', where: row?.where ?? placesOf(lists).get(entry.node)?.where ?? '', voice: lists.find((l) => l.node.id === entry.node)?.node.voice };
}
/** 不归「关注」管的几样：会话在等的、智能体请他办的、等他点「允许」的。一件一条，几件就是几条（sessions-view.ts 的 needsOf） */
export function sideTodos(lists: readonly NodeList[], rows: readonly Row[], placed: readonly Placed[], marks: Marks, now = Date.now()): Todo[] {
  const look = { marks: { ...marks, pins: [] }, now }, places = placesOf(lists);
  const waiting = parts(rows.map((r) => stillAsked(r, look)), look).find((g) => g.part === 'waiting')?.rows ?? [];
  return [
    ...waiting.flatMap((row) => {
      // 等他批的几步先问的在前，和窗口里一样；排到哪，照最后问的那一步
      const needs = needsOf(row, now).filter((need) => need.kind !== 'todo'), last = Math.max(...needs.filter((need) => need.kind === 'permit').map((need) => need.at));
      const voice = lists.find((l) => l.node.id === row.node)?.node.voice, here = canReply(row, marks, voice);
      // 它让他选的几题不用打字，窗口停在弹窗上、不收字的也答得了，只要那台认他本人
      return needs.map((need): Todo => ({ kind: 'talk', key: talkKey(row, need.key), at: need.at, until: need.until, ...(need.kind === 'permit' ? { from: last } : {}), row, need: { ...need, ...(here ? {} : { replies: undefined }), ...(voice ? {} : { choose: undefined }) }, voice }));
    }),
    ...placed.filter((d) => d.todo).map((d) => entryOf(d, lists, rows)),
    ...lists.flatMap(({ node, clicks }) => (clicks ?? []).flatMap((click): Todo[] => {
      // 去处只认那台自己的路径，拼在它登记的地址后面
      if (!/^\/(?![/\\])/.test(click.link) || (click.until ?? Infinity) <= now) return [];
      return [{ kind: 'click', key: `click ${node.id} ${click.id}`, at: click.since ?? now, until: click.until, click, ...places.get(node.id)!, href: new URL(click.link, node.url).href }];
    })),
  ];
}
/** 写着几时前要的：「最晚周三」「12-31 前」「今天 18:00 前」，或者下面另起一行「最晚：…」。拿不准的当是期限：多摆一件，不漏一件 */
const DUE = /最晚|截止|到期|(?:今[天晚早日]|明[天早晚日]|后天|[周月]末|[月年]底|周[一二三四五六日天]|[\d一二三四五六七八九十] ?[日号点]|\d[-/:：]\d{1,2}) ?(?:之|以)?前(?![面几天])/, DUE_ROW = /^[\s>*•·-]*(?:最晚|期限|截止|到期)/m;
const dated = ({ ask, about = '', replies = [], whole = '' }: Need): boolean => DUE_ROW.test(whole) || [ask, about, ...replies.map((r) => r.says ?? '')].some((said) => DUE.test(said));
/** 早先没答的：会话昨天以前问他的、没写期限的。不答它就停在那里动不了的不算。单子上只摆今天的和有期限的，这些收成一行，点开才列。
 *  半天以内的都算今天的：昨晚问的，早上打开就看得到 */
export const isOlder = (t: Todo, now = Date.now()): boolean => t.kind === 'talk' && ['asks', 'left', 'asked'].includes(t.need.kind) && !t.until && !t.need.stops
  && t.at < Math.min(new Date(now).setHours(0, 0, 0, 0), now - 12 * 3_600_000) && !dated(t.need);
/** 早先没答的一共几件：一个会话只摆得下最近几件，更早的也算在里面 */
export const olderCount = (all: readonly Todo[]): number => all.reduce((n, t) => n + 1 + ((t.kind === 'talk' && t.need.more) || 0), 0);
/** 都不用管了：摆着的、摆不下的，一件一件记下 */
export const olderMarks = (all: readonly Todo[], now = Date.now()): Record<string, number> => Object.assign({}, ...all.flatMap((t) => (t.kind !== 'talk' ? [] : [
  letNeed(t.row, t.need, now), ...(t.need.more ? t.row.older ?? [] : []).map((a) => letAsk(t.row.key, a.at, now)),
])));
/** 别的会话替他答了、他还没看过的几件，新的在前：不要他动手，单子下面另列，他点「知道了」、或者进去看过才退 */
export const handledOf = (rows: readonly Row[]): { key: string; row: Row; done: Handled }[] =>
  rows.flatMap((row) => (row.handled ?? []).map((done) => ({ key: `${row.key} ${done.askedAt}`, row, done }))).sort((a, b) => b.done.at - a.done.at);
/** 一段里写着好几件、各有各的回答的，题目只说有几件，是哪几件写在下面 */
export const titleOf = ({ ask, alone, replies }: Need): string => { const n = mattersIn(replies).length; return n > 1 ? `有 ${n} 件等你答` : alone ?? ask; };
/** 点了现成的回答，发出去的是哪几个字：答的是哪一件写在前面，它后来又说了别的也对得上。它写明了回哪几个字的，引的就是写着的那句；几件一起答的，一件一行 */
export const replyText = ({ ask, alone }: Pick<Need, 'ask' | 'alone'>, picked: readonly Reply[]): string => picked.map(({ text, says }) => `「${quoteOf(says ?? alone ?? ask)}」：${text}`).join('\n');
/** 「关注」里等他本人的：等他拍板的，和要到别处办的（折起来的陈旧运行、别人的事不算） */
export function decideTodos(items: AttentionItem[], choicesOf: (x: AttentionItem) => string[], now = Date.now()): Todo[] {
  const { now: here, elsewhere } = groupCards(items, choicesOf);
  return [...here, ...splitElsewhereStale(elsewhere.filter(isMine), now).active].map((item): Todo => ({ kind: 'decide', key: `decide ${item.source}:${item.source_id}`, at: waitingSince(item.since) ?? now, item }));
}

/** 清单摆出来了，还有几个会话没看清停在哪：里头说不定还有在等他的 */
export const seekingText = (n: number): string => `还有 ${n} 个会话正在看`;
/** 全景的那一句：几件要他动手，后面另说别的有几件。有机器没读到、有会话还没看完、会话读不成，就不说「没有」 */
export function todoLine(n: number, { news = 0, done = 0, timers = 0, older = 0, missed = 0, busy = false, down = false, seeking = 0 }: Partial<Talks>, { proxy = 0, others = 0, stuck = 0, stale = 0 } = {}): string {
  const more = [
    older > 0 ? `${older} 件早先没答的` : '', done > 0 ? `${done} 件别的会话替你答了` : '', news > 0 ? `${news} 个会话说完了你还没看` : '', timers > 0 ? `${timers} 条定时要看一眼` : '', proxy > 0 ? `${proxy} 件别人的事你可以代办` : '', others > 0 ? `${others} 件别人的事要到别处处理` : '',
    stuck > 0 ? `${stuck} 件停太久` : '', stale > 0 ? `${stale} 件陈旧 SOP 运行（已折叠）` : '',
  ].filter(Boolean).join('，'), gap = down ? '会话这会儿读不到。' : busy ? '会话还在读。' : `${seeking > 0 ? `${seekingText(seeking)}。` : ''}${missed > 0 ? `${missed} 台机器的会话没读到。` : ''}`;
  if (n > 0) return `有 ${n} 件要你动手。${more ? `另有 ${more}。` : ''}${gap}`;
  return `${gap ? '眼下没看到要你动手的' : '眼下没有要你动手的'}${more ? `，另有 ${more}。` : '。'}${gap}`;
}

/** 到几时为止：一小时以内写还剩几分钟，再远写几点前，不是今天的带上哪天 */
export function dueText(until: number, now = Date.now()): string {
  if (until - now < 3_600_000) return leftText(until, now);
  const day = (ms: number) => new Date(ms).toDateString(), d = new Date(until), clock = clockOf(until).slice(-5);
  return `${day(until) === day(now) ? '今天' : day(until) === day(now + 86_400_000) ? '明天' : `${d.getMonth() + 1}月${d.getDate()}日`} ${clock} 前`;
}

/** 那台给出去的权限，写成人看得懂的 */
const SCOPES = new Map([
  ['*', '没有限定，大多数事都能替你做'], ['state.read', '看这台宿主的状态，什么都改不了'], ['session.list', '看会话清单'], ['session.report', '报告它那台机器上的会话在做什么'], ['session.read', '看会话内容'], ['session.prompt', '替你说话'], ['session.stop', '停会话'],
  ['session.owner-voice', '用你本人的名义说话'], ['session.owner-deputy', '替你向会话发话，写明是谁代发的'], ['session.files', '看会话目录里的文件'], ['session.handed', '看会话亲手交给你的文件，放在哪都行'], ['session.queue', '看排着的话、撤回'], ['session.reset', '重置会话'], ['session.model', '换模型'],
  ['member.accept', '开关团队成员接不接活'], ['team.read', '看团队'], ['decision.decide', '替你决卡'], ['deliverable.score', '给交付物打分'], ['lesson.read', '看会话的体会'],
  ['builder.read', '看组队顾问的对话和蓝图'], ['builder.request', '向组队顾问提需求'], ['builder.review', '给待批的蓝图写评审结论'], ['builder.withdraw', '撤回它自己要来的待批蓝图'],
]);
/** 只能问一个接待台的那种，台名写在后面；这一句和那台「允许」页上的一字不差，他两边对得上。没见过的照原样 */
const scopeText = (scope: string): string => { const desk = /^desk\.ask:([a-z0-9-]{1,32})$/.exec(scope)?.[1]; return desk ? `替同事问接待台「${desk}」，只看同事发来的那一页和使用说明` : SCOPES.get(scope) ?? scope; };
/** 等他点「允许」的一件：谁想做什么。名字是对方自己报的，只当文字，短码摆在它旁边；认不出是哪一种的，照实说在等他点 */
export const clickTitle = ({ kind, name = '有一个程序', code }: Click): string => `「${name}」${code ? `（短码 ${code}）` : ''}${kind === 'terminal' ? '想替你在这台上办事' : kind === 'host' ? '想和这台配对' : '在等你点「允许」'}`;
/** 点之前看清的几样 */
export const clickLines = ({ kind, code, scope, days }: Click): string[] => [
  code ? '短码和它自己那边显示的一样，才点「允许」' : kind === 'host' ? '到那台的页面上先核对指纹，对得上才点「允许」' : '',
  [scope?.length ? `它要的权限：${scope.map(scopeText).join('、')}` : '', days ? `管 ${days} 天` : ''].filter(Boolean).join('，'),
].filter(Boolean);
