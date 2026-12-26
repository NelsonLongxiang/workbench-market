/**
 * 会话停下来让人选一个：题目和选项怎么写，选了的写成哪句话。清单（sessions-view.ts）和窗口（seat-conversation/ChoiceCard.tsx）都用这一处。
 * 题目的样子照节点 0.8.31 在 waiting 里给的写；在那以前从它那次调用里认出来，见 asked-view.ts。
 */

export interface Option { label: string; description?: string }
export interface Question { id: string; question: string; header?: string; detail?: string; options: Option[]; multiSelect?: boolean }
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

/** 选了的写成一句放进输入框，几题就一题一行；一样都没选是空的。chosen：每一题选了哪几样，按题目的先后 */
export function chosenText(questions: readonly Question[], chosen: readonly (readonly string[])[]): string {
  const done = questions.flatMap(({ header, question }, n) => (chosen[n]?.length ? [{ about: header || (question.length > 30 ? question.slice(0, 30) + '…' : question), picked: chosen[n].map((label) => nameOf({ label }).name).join('、') }] : []));
  if (done.length < 2) return done.map(({ about, picked }) => `你问的「${about}」，我选：${picked}`).join('');
  return ['你问我的，我选：', ...done.map(({ about, picked }) => `${about}：${picked}`)].join('\n');
}

/** 还剩多久。不满一分钟的不写成 0 */
export function leftText(until: number, now = Date.now()): string {
  const minutes = Math.floor((until - now) / 60_000);
  return until <= now ? '时间到了' : minutes ? `还剩 ${minutes} 分钟` : '还剩不到 1 分钟';
}
