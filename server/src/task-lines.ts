/**
 * 会话在自己的回复里写的「当前任务」：单独一行【当前任务】，下面一行一件，做成什么样、做到哪、下一步、能动什么；停下等人时再多一行「建议改成」。
 * 「会话」页把它摆在窗口最上面、在话里收成一行，服务端把它从清单那一句里拿掉：两头用这一份认法，浏览器按相对路径引它、构建时打进包里。
 * 纯函数、不引任何模块。
 *
 * 认得准才动，认不准的照原样留在话里：
 * - 写在代码框、引用里的是在讲这种写法、或者引别人的话，不认；
 * - 哪一行只有名目没有话（话写在下一行了），整份不认，免得拿走名目、剩下半截；
 * - 一段里写了几份，认最后一份，前面的不动。
 */

export const TASK_PARTS = ['做成什么样', '做到哪', '下一步', '能动什么'] as const;
/** parts：四行里写了的，照上面的先后；offer：它建议改成的那一句 */
export interface Task { readonly parts: readonly (readonly [name: string, words: string])[]; readonly offer?: string }

// 名目前后许有标题号、列表号、加粗；行尾的两个空格、反斜杠是 Markdown 的换行
const HEAD = /^ {0,3}(?:#{1,6} +)?(\*\*|__)?【当前任务】\1?\s*\\?$/;
const PART = /^ {0,3}(?:[-*+] +)?(\*\*|__)?(做成什么样|做到哪|下一步|能动什么|建议改成)(?:\1[：:]|[：:]\1)\s*(.*?)\s*\\?$/;
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
/** 一条分隔线：四行和正文之间常画一条，四行拿走了它就没有用处 */
const RULE = String.raw` {0,3}([-*_])(?:[ \t]*\1){2,}\s*`;

/** 从名目的下一行往下读；写得不成样子的是 null。to：读到哪一行为止 */
function partsBelow(lines: readonly string[], head: number): { task: Task; to: number } | null {
  const got = new Map<string, string>();
  let to = head + 1;
  for (let at = to; at < lines.length; at++) {
    if (!lines[at].trim()) continue;
    const [, , name, words] = PART.exec(lines[at]) ?? [];
    // 不是这几行、或者又写了一遍的：正文开始了
    if (!name || got.has(name)) break;
    if (!words) return null;
    got.set(name, words);
    to = at + 1;
  }
  const parts = TASK_PARTS.flatMap((name) => (got.has(name) ? [[name, got.get(name)!] as const] : [])), offer = got.get('建议改成');
  return parts.length ? { task: { parts, ...(offer ? { offer } : {}) }, to } : null;
}

/** 一段话里写的那份，和拿走它以后剩下的话；没写的是 null */
export function taskIn(text: string): { task: Task; rest: string } | null {
  if (!text.includes('【当前任务】')) return null;
  const lines = text.split('\n');
  let fence = '', found: { task: Task; from: number; to: number } | null = null;
  for (let from = 0; from < lines.length; from++) {
    const mark = FENCE.exec(lines[from])?.[1] ?? '';
    if (fence) { if (mark.startsWith(fence) && lines[from].trim() === mark) fence = ''; }
    else if (mark) fence = mark;
    else if (HEAD.test(lines[from])) { const below = partsBelow(lines, from); if (below) found = { ...below, from }; }
  }
  if (!found) return null;
  const { task, from, to } = found;
  let before = lines.slice(0, from).join('\n').trimEnd(), after = lines.slice(to).join('\n').replace(/^(?:[ \t\r]*\n)+/, '');
  if (!before.trim()) after = after.replace(new RegExp(`^${RULE}(?:\n|$)`), '');
  if (!after.trim()) before = before.replace(new RegExp(`(?:^|\n[ \t\r]*\n)${RULE}$`), '');
  return { task, rest: [before, after].filter((x) => x.trim()).join('\n\n') };
}

/** 只露一行时露哪一件：下一步；没写就头一件 */
export const nextOf = ({ parts }: Task): readonly [name: string, words: string] => parts.find(([name]) => name === '下一步') ?? parts[0];

/** 清单上的一句：不重复这四行；除了这四行没有别的话，写它的下一步 */
export function besidesTask(text: string): string {
  const found = taskIn(text);
  return found ? found.rest || nextOf(found.task).join('：') : text;
}
