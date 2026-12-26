/**
 * 过渡：会话停下来让人选一个（DSH 的 ask_user_question），从它那次工具调用里认出题目、选项和等到几时。
 * 节点从 0.8.31 起在清单的 waiting 里直接给这几样，各节点都装上以后整个文件拿掉。
 *
 * 它多半包在一段代码（run_code）里问，那段代码有时限，过了就当没人答，自己往下做。
 * 只认代码里写死的字，一个词一个词地读，绝不执行；题目是拼出来的，就说读不出来。
 */
import type { Choice, Option, Question } from './choice-view.ts';
import type { SessionBlock, SessionEvent } from './seat-session.ts';
import { saidIn, wordsIn } from './sessions-view.ts';

/** questions 是空的：读不出来。what：它给这一步写的说明；ms：等多久，没有的会一直等；cut：只读到开头，要再读全 */
interface Asked { questions: Question[]; what: string; ms?: number; cut?: true }

const CALL = 'ask_user_question';
/** run_code 不写时限是两分钟，最长十分钟（DSH ptc-runtime-node 的缺省） */
const USUAL = 120_000, LONGEST = 600_000;

/** 一段代码拆成一个个词：空白和注释不要；第一组是字符串，里面的字不会被当成代码 */
const TOKEN = /(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)+|("(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|`(?:[^`\\$]|\\[\s\S]|\$(?!\{))*`)|[\p{L}_$][\p{L}\p{N}_$]*|\d[\w.]*|[\s\S]/gu;
type Token = { word: string; quoted: boolean };
const tokensOf = (code: string): Token[] => [...code.matchAll(TOKEN)].map(([word, quoted]) => ({ word, quoted: !!quoted })).filter(({ word, quoted }) => quoted || !/^(?:\s|\/[/*])/.test(word));

const ESCAPED: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '', b: '', f: '', v: '', 0: '' };
const unquote = (word: string): string => word.slice(1, -1).replace(/\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|\r?\n|([\s\S]))/g,
  (_, long?: string, four?: string, two?: string, one?: string) => { const hex = long ?? four ?? two; return hex ? String.fromCodePoint(parseInt(hex, 16)) : one ? ESCAPED[one] ?? one : ''; });
const FIXED: Readonly<Record<string, unknown>> = { true: true, false: false, null: null, undefined };

/** 从头读一个写死的值，读过的拿走。碰到变量、拼接、函数就抛出：那不是写死的 */
function literal(tokens: Token[]): unknown {
  const next = (want?: string): Token => {
    const token = tokens.shift();
    if (!token || (want && (token.quoted || token.word !== want))) throw new Error('不是写死的');
    return token;
  };
  const items = <T>(end: string, one: () => T): T[] => {
    const all: T[] = [];
    while (tokens[0]?.word !== end) { all.push(one()); if (tokens[0]?.word !== end) next(','); }
    next(end);
    return all;
  };
  const { word, quoted } = next();
  if (quoted) return unquote(word);
  if (word === '[') return items(']', () => literal(tokens));
  if (word === '{') return Object.fromEntries(items('}', () => { const key = next(); next(':'); return [key.quoted ? unquote(key.word) : key.word, literal(tokens)] as const; }));
  if (/^\d/.test(word)) return Number(word);
  if (Object.hasOwn(FIXED, word)) return FIXED[word];
  throw new Error('不是写死的');
}

const fields = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
const words = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const optionOf = (v: unknown): Option[] => {
  const { label, description } = fields(v), name = words(label, 200), more = words(description, 500);
  return name ? [{ label: name, ...(more ? { description: more } : {}) }] : [];
};
function questionsOf(v: unknown): Question[] {
  const { questions } = fields(v);
  return (Array.isArray(questions) ? questions : []).slice(0, 10).flatMap((raw, n) => {
    const { id, question, header, detail, options, multiSelect } = fields(raw), asked = words(question, 1000), short = words(header, 40), more = words(detail, 2000);
    return asked ? [{ id: words(id, 100) || String(n), question: asked, ...(short ? { header: short } : {}), ...(more ? { detail: more } : {}), options: (Array.isArray(options) ? options : []).slice(0, 20).flatMap(optionOf), ...(multiSelect === true ? { multiSelect: true } : {}) }] : [];
  });
}

/** 一次调用是不是在让人选；不是的是 null */
export function askedIn({ name, arguments: given = '', cut }: SessionBlock): Asked | null {
  const inCode = name === 'run_code';
  if (inCode ? !given.includes(CALL) : name !== CALL) return null;
  if (cut) return { questions: [], what: '', cut: true };
  let args: Record<string, unknown> = {};
  try { args = fields(JSON.parse(given)); } catch { /* 读不懂的参数：题目就读不出来 */ }
  if (!inCode) return { questions: questionsOf(args), what: '' };
  const tokens = tokensOf(words(args.code, Infinity)), at = tokens.findIndex((t, n) => !t.quoted && t.word === CALL && tokens[n + 1]?.word === '(');
  // 只是在字里、注释里提到它的，没有真的问
  if (at < 0) return null;
  let questions: Question[] = [];
  try { questions = questionsOf(literal(tokens.slice(at + 2))); } catch { /* 题目是拼出来的 */ }
  const { timeoutMs } = args;
  return { questions, what: words(args.description, 200), ms: typeof timeoutMs === 'number' && timeoutMs > 0 ? Math.min(timeoutMs, LONGEST) : USUAL };
}

/** 那次调用是等不到人、过了时间才结束的 */
const TIMED_OUT = /\btime(?:d\s+)?out\b|超时/i;
/** 最近一次让人选、还没人理的。从最后往回看：先见到人（或者替人的）说话，就是回过了；先见到有人选了、被按停了的，也不用再提：都是 null。
 *  一样都没见到是 undefined：更早的不在这一段里。宿主自己叫它接着做、别的智能体插进来，都不算回。
 *  没有结果、它后来又说了话的，是那次调用断了（宿主重启过）：也是没人答 */
export function choiceIn(events: readonly SessionEvent[]): Choice | null | undefined {
  const ends = new Map<string, SessionEvent>();
  let later: SessionEvent | undefined;
  for (const e of [...events].reverse()) {
    const by = e.type === 'user/message' ? saidIn(e)?.by : undefined;
    if (by === 'person' || by === 'deputy') return null;
    if (e.type === 'tool/result' && e.call) ends.set(e.call, e);
    if (e.type !== 'assistant/message') continue;
    for (const b of [...e.content].reverse()) {
      const asked = b.type === 'tool-call' ? askedIn(b) : null;
      if (!asked) continue;
      const { ms, ...what } = asked, at = e.time ?? 0, end = ends.get(b.id ?? '');
      if (end && !(end.failed && TIMED_OUT.test(wordsIn(end)))) return null;
      const over = end ?? later;
      return { seq: e.seq, at, ...what, ...(ms ? { until: at + ms } : {}), ...(over ? { over: over.time ?? at } : {}) };
    }
    later = e;
  }
  return undefined;
}
