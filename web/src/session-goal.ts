/**
 * 「一直做下去」：他写一句要的结果，会话自己一轮接一轮做到完。这里只管判断：给不给、先替他填哪一句、对那台说哪几条命令、目标的原话从记录里哪读。
 * 写目标的那一块画在 components/GoalEditor.tsx，输入框上面那一条画在 cordis-shell/seat-conversation/ChatParts.tsx。
 * DSH 和别的电脑上的窗口用同一套「/goal …」：那台当场办，不进对话。
 */
import type { Task } from '../../server/src/task-lines.ts';
import type { SessionBlock, SessionEvent } from './seat-session.ts';
import { far, helpless, plain, spent, wordsIn, type Goal, type Row } from './sessions-view.ts';

/** 他写的后面一定接上的一句，写的时候就摆在框下面 */
export const GOAL_STOPS = '连着两轮没有新东西就停下，写明缺什么；写业务系统、对外发送、花钱、删了找不回、给新权限，停下等我。';
/** 他最多写这么多字：再长，记录里那一条一次读不全，回头改的时候只看得到半句 */
export const GOAL_MOST = 2_000;
/** 给人看的那几句：接上的那一句不写 */
export const goalOwn = (text: string): string => (text.endsWith(`\n${GOAL_STOPS}`) ? text.slice(0, -GOAL_STOPS.length - 1) : text).trim();

/** 送去的全文 */
export const goalWhole = (words: string): string => `${words.trim()}\n${GOAL_STOPS}`;
/** 改的那一句本来就更长的（在它自己那边立的），能写到市场一次送得了的长度：不然一个字都加不进去 */
export const goalMost = (words: string): number => (words.length > GOAL_MOST ? 8_000 - `/goal edit \n${GOAL_STOPS}`.length : GOAL_MOST);
/** 照他写的立、改，要对那台说哪几条，办成一条才说下一条。window：别的电脑上的窗口，改了就接着做；DSH 的停着改完还停着，要再恢复。
 *  DSH 的轮数用完了，改字加不了轮数：撤掉旧的，照新的从头数 */
export function goalSteps(goal: Goal | null | undefined, words: string, window: boolean): readonly string[] {
  const text = goalWhole(words), fresh = `/goal ${/^edit\s/i.test(text) ? '目标：' : ''}${text}`;
  if (!goal || goal.why === 'complete') return [fresh];
  if (spent(goal) && !window) return ['/goal clear', fresh];
  return [`/goal edit ${text}`, ...(window || goal.state === 'active' ? [] : ['/goal resume'])];
}

/** 一条目标的命令后面写着什么；光问一声的是空的，不是目标命令的是 undefined。这些那台当场办，不进会话 */
export const goalAsked = (text: string): string | undefined => /^\/(?:goal|目标)(?=$|\s)([\s\S]*)$/.exec(text.trim())?.[1].trim();
/** 这一条办成了，目标的原话变成什么：立、改的是后面那一段，撤掉的是 null；停下、接着转不动它 */
export function goalIn(command: string): string | null | undefined {
  const asked = goalAsked(command);
  return !asked || /^(?:pause|resume|edit)$/i.test(asked) ? undefined : /^clear$/i.test(asked) ? null : asked.replace(/^edit\s+/i, '');
}

/** 给不给「一直做下去」：说得到它，没有没做完的目标，没有事在等他。在干活的也给，手上这一轮完了就接着转。seen：说不出目标走到哪的旧版，照记录看有没有没做完的 */
export function canGoal(r: Row, seen: boolean, asleep: boolean): boolean {
  if (asleep || helpless(r) || r.waiting?.length || !['idle', 'stopped', 'working'].includes(r.state)) return false;
  if (far(r)) return r.can.includes('goal') && (!r.goal || r.goal.why === 'complete');
  return r.goal === undefined ? !seen : !r.goal || r.goal.why === 'complete';
}

/** 目标的原话：seq 是写在记录的哪一件里；cut 是那台只给了开头；told 是读最新一页时那台直接写着的，就是现在的，不用再去问 */
export interface GoalSaid { readonly text: string; readonly seq: number; readonly cut?: true; readonly told?: true }
/** 一个写成 JSON 的字符串，可能只有开头：认出来多少算多少 */
function unquote(quoted: string): { text: string; whole: boolean } | undefined {
  for (const [text, whole] of [[quoted, true], [`${quoted.replace(/\\(?:u[\da-f]{0,3})?$/i, '')}"`, false]] as const) {
    try { const said: unknown = JSON.parse(text); if (typeof said === 'string' && said.trim()) return { text: said, whole }; } catch { /* 换下一种认法 */ }
  }
  return undefined;
}
/** 宿主每开一轮、做完、做不下去，都把目标原样写在它插的那条里；别的电脑上的窗口，只有头一句里有，后面接着那台自己写的说明 */
const NOTE = /^<goal_[a-z]+>\nObjective: (".*)/, STANDING = /^([\s\S]*?\S)\s*\n\n(?:这是一个常设目标：|This is a standing goal: )/;
const inCall = ({ name = '', arguments: args = '' }: SessionBlock) => (/^(?:create|update)_goal$/.test(name) ? unquote(/"objective"\s*:\s*("(?:[^"\\]|\\[\s\S]?)*"?)/.exec(args)?.[1] ?? '') : undefined);
/** 目标的原话，认最近写的一次：宿主插的、会话自己立的改的（没成的不算）。他在 DSH 里用命令改的，要等下一轮开头才写进记录 */
export function goalSaid(events: readonly SessionEvent[]): GoalSaid | undefined {
  const failed = new Set(events.flatMap((e) => (e.type === 'tool/result' && e.failed && e.call ? [e.call] : [])));
  for (const { type, seq, content } of [...events].reverse()) {
    if (type === 'assistant/message') {
      const said = content.filter((b) => b.type === 'tool-call' && !failed.has(b.id ?? '')).map(inCall).reverse().find(Boolean);
      if (said) return { text: said.text, seq, ...(said.whole ? {} : { cut: true }) };
    } else if (type === 'user/message') {
      const words = wordsIn({ content }), quoted = NOTE.exec(words)?.[1], said = quoted ? unquote(quoted) : undefined, standing = quoted ? undefined : STANDING.exec(words)?.[1];
      if (said) return { text: said.text, seq, ...(said.whole ? {} : { cut: true }) };
      if (standing) return { text: standing, seq };
    }
  }
  return undefined;
}

/** 光说一声「/goal」，DSH 的会话当场答它的目标走到哪、原话是什么，不开工也不进对话；原话可以有好几行，夹在这两行中间。别家的窗口只答走到哪 */
export const ASK_GOAL = '/goal';
export const goalTold = (answer: string): string | undefined => /^Objective: ([\s\S]*\S)\nRounds: \d+\/\d+\nActivation: /m.exec(answer)?.[1];

/** 先替他填好的几句，头一句已经在框里，点别的就换 */
export interface GoalChoice { readonly key: 'now' | 'last' | 'task' | 'this' | 'post'; readonly label: string; readonly text: string }
/** said：目标的原话；没读全的不填，免得半句盖掉整句。行上没有目标、记录里还有的，是他撤掉了的，不替他填回去。task：它自己写的「当前任务」；blank：还没说过话，手上没有事 */
export function goalChoices(r: Row, { said, task, blank }: { said?: GoalSaid; task?: Task; blank?: boolean }): readonly GoalChoice[] {
  const now = r.goal && said && !said.cut ? goalOwn(said.text) : '', what = plain(task?.parts.find(([name]) => name === '做成什么样')?.[1] ?? '');
  return [
    ...(now ? [r.goal!.why === 'complete' ? { key: 'last', label: '上次的目标', text: now } as const : { key: 'now', label: '现在的目标', text: now } as const] : []),
    ...(what ? [{ key: 'task', label: '它自己写的目标', text: what } as const] : []),
    ...(blank ? [] : [{ key: 'this', label: '把手上这件做完', text: '接着把手上这件事做完，做到全部完成为止。每轮先看上一轮的真实结果，不对的先改。' } as const]),
    ...(far(r) ? [] : [{ key: 'post', label: '一直管好它那一段', text: '照你的系统提示词，只管你该管的那一段，一件接一件做下去。每轮先看上一轮的真实结果，改一条自己的规则，再接下一件；没有新成果就换方法。' } as const]),
  ];
}
