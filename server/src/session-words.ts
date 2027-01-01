/**
 * 会话记录里的一条说了什么、算不算一句答话：读记录的几处都照这一份认（排着的话替他送进去、聊天室），页面按相对路径引它。
 * 纯函数，不引任何模块。
 */

/** 一条里的字。cut：太长，那台只给了开头 */
export interface Words { readonly text: string; readonly cut: boolean }
export function wordsOf({ content }: { readonly content?: unknown }): Words {
  const blocks = (Array.isArray(content) ? content : []).filter((b) => b?.type === 'text') as { text?: unknown; cut?: unknown }[];
  return { text: blocks.map((b) => String(b.text ?? '')).join('\n').trim(), cut: blocks.some((b) => b.cut === true) };
}

/** 有人在那个窗口里停了这一轮，记录里写的就是这一句开头 */
export const INTERRUPTED = '[Request interrupted by user';

/** 这两句不算答：叫它说说做到哪了、先别动。它问的那件还没定 */
export const NOT_ANSWERS = ['说说做到哪了、卡在哪', '先别动，等我看完'] as const;
const NOT: ReadonlySet<string> = new Set(NOT_ANSWERS);
export const answersNothing = (text: string): boolean => NOT.has(text.trim().replace(/[。！!]$/, ''));
