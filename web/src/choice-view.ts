/**
 * 会话停下来让人选一个：题目和选项怎么写，选了的写成哪句话、交回去的是哪几样。清单（sessions-view.ts）和窗口都用这一处。
 * 节点在 waiting 里连编号带选项都给了的（Keyed），在这里点了就真的答上，画在 components/QuestionCard.tsx；
 * 没给的，从它那次调用里认出来（asked-view.ts），选了的只能写成一句话，画在 seat-conversation/ChoiceCard.tsx。
 */

export interface Option { label: string; description?: string }
/** cut：太长，或者选项带着图，那台没给全 */
export interface Question { id: string; question: string; header?: string; detail?: string; options: Option[]; multiSelect?: boolean; cut?: true }
/** 停在这里的一次提问，几题一起答：key 是那台给它的编号，答的时候带回去 */
export interface Keyed { key: string; questions: Question[] }
/** 一次让人选。seq：是哪一次问的；at：几时问的；until：等到几时，没有的会一直等；over：没人选，几时过的时间，那以后它自己往下做了；
 *  what：题目读不出来时，它给这一步写的说明；told：他回过话了，或者点了「不用管了」；cut：题目太长，只读到开头 */
export interface Choice { seq: number; at: number; questions: Question[]; what: string; until?: number; over?: number; told?: true; cut?: true }

/** 它推荐的那一样，标签末尾这么写着（DSH 自己的题目面板也这么认） */
const BEST = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
/** 一样选项写给人看的名字，是不是它推荐的 */
export const nameOf = ({ label }: Option): { name: string; best: boolean } => ({ name: label.replace(BEST, '') || label, best: BEST.test(label) });

/** 别家的会话把一道题写成了一句话：「题目 选项：1. 甲：说明；2. 乙。去哪里点。」拆成题目、几样选项、最后那句。编号要从 1 连着数；不是这个样子的不拆，照原样写 */
export function offeredIn(what: string): { question: string; options: Option[]; rest: string } | undefined {
  const [, question, body] = /^(.*?) 选项：(1\. .*)$/s.exec(what) ?? [], [, list, rest] = /^(.*?)。(去[^。；]*)。?$/s.exec(body ?? '') ?? [undefined, body, ''];
  const options = (list ?? '').split(/；(?=\d+\. )/).map((one) => /^(\d+)\. ([^：]*)(?:：(.*))?$/s.exec(one));
  if (!question || !options.every((m, i) => m && Number(m[1]) === i + 1)) return undefined;
  return { question, rest: rest ?? '', options: options.map((m) => ({ label: m![2], ...(m![3] ? { description: m![3] } : {}) })) };
}

/** 清单上写的那一句 */
export const choiceText = ({ questions, what }: Choice): string => questions[0]?.question ?? (what || '它在问你一件事，题目在这里读不出来');

const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most)}…` : text);
/** 说到这一题时怎么称呼它 */
const aboutOf = ({ header, question }: Question): string => header || cut(question, 30);
const namesOf = (labels: readonly string[]): string => labels.map((label) => nameOf({ label }).name).join('、');
/** 选了的写成一句放进输入框，几题就一题一行；一样都没选是空的。chosen：每一题选了哪几样，按题目的先后 */
export function chosenText(questions: readonly Question[], chosen: readonly (readonly string[])[]): string {
  const done = questions.flatMap((q, n) => (chosen[n]?.length ? [{ about: aboutOf(q), picked: namesOf(chosen[n]) }] : []));
  if (done.length < 2) return done.map(({ about, picked }) => `你问的「${about}」，我选：${picked}`).join('');
  return ['你问我的，我选：', ...done.map(({ about, picked }) => `${about}：${picked}`)].join('\n');
}

/** 一题选到哪了。words：他自己写的一句，writes：算这一句（收起来的字留着，不算） */
export interface Picked { readonly selected: readonly string[]; readonly words?: string; readonly writes?: boolean }
/** 点了一样选项：再点一次是不选；只能选一样的，换成它，自己写的那句也就不算了 */
export function pickOne({ multiSelect }: Question, { selected, ...own }: Picked = { selected: [] }, label: string): Picked {
  const on = selected.includes(label);
  return multiSelect ? { ...own, selected: on ? selected.filter((x) => x !== label) : [...selected, label] } : { ...own, writes: false, selected: on ? [] : [label] };
}
/** 自己写一句，或者收起来：只能选一样的，写了就不算选的那样 */
export const writeOne = ({ multiSelect }: Question, { selected, words }: Picked = { selected: [] }, writes: boolean): Picked => ({ selected: writes && !multiSelect ? [] : selected, words, writes });

/** 交回去的一题：选项照原文、照题目里的先后；一样没选、也没写字的，是跳过这一题 */
export interface Answer { id: string; selected: string[]; custom?: string }
export function answerTo({ id, options, multiSelect }: Question, { selected, words = '', writes }: Picked = { selected: [] }): Answer {
  const custom = writes || !options.length ? words.trim() : '';
  return { id, selected: custom && !multiSelect ? [] : [...new Set(options.map(({ label }) => label))].filter((label) => selected.includes(label)), ...(custom ? { custom } : {}) };
}
export const skips = ({ selected, custom }: Answer): boolean => !selected.length && !custom;
/** 一题答的是什么，写成几个字：自己写的长了只引开头 */
export const saysOf = ({ selected, custom }: Answer): string => [namesOf(selected), custom ? `「${cut(custom.replace(/\s+/g, ' '), 60)}」` : ''].filter(Boolean).join('，');
/** 交回去的几题写成一句，放在「撤回」旁边：只有一题的不重复题目 */
export function answerText(questions: readonly Question[], answers: readonly Answer[]): string {
  const done = answers.flatMap((a, n) => (skips(a) ? [] : [questions.length > 1 ? `${aboutOf(questions[n])}：${saysOf(a)}` : saysOf(a)])), left = questions.length - done.length;
  return [...done, ...(!left ? [] : done.length ? [`另 ${left} 题跳过`] : ['跳过，让它自己定'])].join('；');
}

/** 还剩多久。不满一分钟的不写成 0 */
export function leftText(until: number, now = Date.now()): string {
  const minutes = Math.floor((until - now) / 60_000);
  return until <= now ? '时间到了' : minutes ? `还剩 ${minutes} 分钟` : '还剩不到 1 分钟';
}
