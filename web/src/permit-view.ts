/**
 * 从网页上开的会话，动手前停下来问的那一步：要做什么、能怎么答。它没有自己的窗口，只能在这里答。
 * 批的就是看到的这些字：命令和要改的内容原样写，不截短、不排版；看不见的、会把字挪位置的字符写出来，别的字符照旧。
 */

/** kind：哪一类事（改文件、跑命令……）；cut：太长，只给了前面一部分。样子由服务端逐项核过（server/src/services/node-sessions.ts 的 permitsOf） */
export interface Permit {
  key: string; at?: number; kind?: string; title?: string; command?: string; cut?: boolean;
  /** before：原来的，没有的是新添的；after：改成的 */
  changes?: readonly { path: string; before?: string; after: string; cut?: boolean }[];
  /** 能怎么答。kind：这次可以、以后都可以、不行、以后都不行；name：那一家自己的说法 */
  options: readonly { key: string; kind?: string; name?: string }[];
}

const KINDS: Record<string, string> = { edit: '改文件', execute: '跑一条命令', delete: '删文件', move: '挪文件', read: '看文件', search: '找东西', fetch: '上网取东西' };
/** 它要做哪一类事 */
export const permitTitle = ({ kind, command, changes }: Permit): string => `要${KINDS[kind ?? ''] ?? (command ? KINDS.execute : changes?.length ? KINDS.edit : '做一步')}，等你批`;
/** 清单、全景上的一行：哪一类事，具体是什么（命令的头一行、改的是哪几个文件、它自己起的名字） */
export function permitLine(p: Permit): string {
  const files = p.changes?.map(({ path }) => path.split(/[\\/]/).pop()!), [first = '', ...rest] = p.command?.trim().split('\n') ?? [];
  const what = shown(first.replace(/ *\\$/, '') || (files?.length ? files.join('、') : p.title ?? '')), more = what.length > 160 || (first && rest.length);
  return `${permitTitle(p)}${what ? `：${what.slice(0, 160)}${more ? '…' : ''}` : ''}`;
}

/** 它自己给这一步起的名字；下面写着的命令、改的那个文件就是它的，不再写一遍 */
export function namedIn({ title = '', command = '', changes = [] }: Permit): string {
  const name = title.trim().replace(/^`([^`]*)`$/, '$1').replace(/(…|\.\.\.)$/, ''), [only, more] = changes;
  const said = !name || command.trim().startsWith(name) || (!command && only && !more && [only.path, only.path.split(/[\\/]/).pop()].includes(name.replace(/^[A-Za-z]+ /, '')));
  return said ? '' : shown(title.trim());
}

/** 看不见的、会让字倒着排的，写成编号。括起来的是正常写法，照旧：换行、制表，表情自带的变体符和连接符 */
const HIDDEN = /([\t\n]|(?<=[\p{Extended_Pictographic}\d#*])\ufe0f|(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic}))|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u00a0\u1680\u2000-\u200a\u202f\u205f]/gu;
export const shown = (text: string): string => text.replace(/\r\n/g, '\n').replace(HIDDEN, (c, fine?: string) => fine ?? `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);

/** 一个能点的回答。says：那一家自己的说法，和按钮上写的不一样才有；yes：让它做；lasting：以后同样的都照这个，不再问 */
export interface Answer { key: string; text: string; says?: string; yes: boolean; lasting: boolean }
const ANSWERS: Record<string, string> = { allow_once: '这次可以', reject_once: '不行', allow_always: '以后都可以', reject_always: '以后都不行' };
/** 先是只管这一次的，再是以后都照办的；认不出是哪一种的，照它自己的说法写在最后 */
export function answersOf({ options }: Permit): Answer[] {
  const order = Object.keys(ANSWERS), at = ({ kind = '' }: { kind?: string }) => (order.indexOf(kind) + order.length + 1) % (order.length + 1);
  return [...options].sort((a, b) => at(a) - at(b)).map(({ key, kind = '', name }) => {
    const text = ANSWERS[kind], twice = options.filter((o) => o.kind === kind).length > 1;
    return { key, text: text ? (twice && name ? `${text}：${shown(name)}` : text) : shown(name ?? key), ...(text && name && !twice ? { says: shown(name) } : {}), yes: kind.startsWith('allow'), lasting: kind.endsWith('_always') };
  });
}
