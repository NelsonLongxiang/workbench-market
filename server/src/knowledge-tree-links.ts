/**
 * 知识树词条之间的指向与别名（纯函数，不碰库、不判权）：
 *   · superseded_by 记「被哪一条取代」，see_also 记「另见哪几条」，aliases 记「也叫什么」；
 *   · 写进去之前核：不能指自己、不能指不在树上的、不能兜圈；同一根枝里一个说法（名词或别名）只归一条；
 *   · 现在以哪条为准是读的时候算的：顺着「被取代」一路走到还在树上的最后一条。取代它的那条撤回了，标记先不算数，
 *     这条照旧有效；那条恢复了，标记自动又算数，两头都不用再改一遍。
 */

/** 「另见」最多几条 */
export const MAX_SEE_ALSO = 10;
/** 别名最多几个 */
export const MAX_ALIASES = 10;

/** 一次改动里动到的指向与别名：没动到的不写 */
export interface EntryLinks {
  superseded_by?: number;
  see_also?: number[];
  aliases?: string[];
}

export interface LinkedEntry {
  id: number;
  domain_id: number;
  term: string;
  superseded_by: number;
  see_also: number[];
  aliases: string[];
}

function parsed(v: unknown): unknown {
  if (typeof v !== 'string' || !v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

/** 台库里存的编号列表（JSON 文本）读回来；空的、坏的一律当没有 */
export function readIds(v: unknown): number[] {
  const list = parsed(v);
  return Array.isArray(list) ? list.filter((x): x is number => Number.isSafeInteger(x) && Number(x) > 0) : [];
}

/** 台库里存的说法列表（JSON 文本）读回来；空的、坏的一律当没有 */
export function readTexts(v: unknown): string[] {
  const list = parsed(v);
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && x !== '') : [];
}

export const packList = (list: readonly (number | string)[]): string => (list.length ? JSON.stringify(list) : '');

/** 留底里存的「这次改到哪几项指向」读回来 */
export function readLinks(v: unknown): EntryLinks | null {
  const o = parsed(v);
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  const out: EntryLinks = {};
  if (Number.isSafeInteger(r.superseded_by)) out.superseded_by = Number(r.superseded_by);
  if (Array.isArray(r.see_also)) out.see_also = r.see_also.filter((x): x is number => Number.isSafeInteger(x));
  if (Array.isArray(r.aliases)) out.aliases = r.aliases.filter((x): x is string => typeof x === 'string');
  return Object.keys(out).length ? out : null;
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** 改前改后哪几项不一样：只留不一样的；一样就是 null */
export function linkDiff(before: Required<EntryLinks>, after: Required<EntryLinks>): { before: EntryLinks; after: EntryLinks } | null {
  const b: EntryLinks = {}, a: EntryLinks = {};
  if (before.superseded_by !== after.superseded_by) { b.superseded_by = before.superseded_by; a.superseded_by = after.superseded_by; }
  if (!sameList(before.see_also, after.see_also)) { b.see_also = before.see_also; a.see_also = after.see_also; }
  if (!sameList(before.aliases, after.aliases)) { b.aliases = before.aliases; a.aliases = after.aliases; }
  return Object.keys(b).length ? { before: b, after: a } : null;
}

/** 别名里和名词本身一样的那个不用留（改了名、旧别名正好成了名词时会这样） */
export const aliasesBeside = (term: string, aliases: readonly string[]): string[] =>
  aliases.filter((a) => a.toLowerCase() !== term.toLowerCase());

/** 从 to 起顺着「被取代」走，会不会绕回 self；会就给出这一圈的编号。撤回的也走：它哪天恢复了，照样会绕回来 */
export function supersedeLoop(self: number, to: number, byId: ReadonlyMap<number, LinkedEntry>): number[] | null {
  const chain: number[] = [];
  for (let cur = to; cur > 0 && !chain.includes(cur); cur = byId.get(cur)?.superseded_by ?? 0) {
    chain.push(cur);
    if (cur === self) return chain;
  }
  return null;
}

/** 这条现在以哪条为准：没被取代、或取代它的都不在树上了，是 null */
export function successorOf<T extends LinkedEntry>(entry: LinkedEntry, byId: ReadonlyMap<number, T>, alive: (id: number) => boolean): T | null {
  const seen = new Set<number>([entry.id]);
  let last: T | null = null;
  for (let cur = entry.superseded_by; cur > 0 && !seen.has(cur);) {
    const next = byId.get(cur);
    if (!next) break;
    seen.add(cur);
    if (alive(cur)) last = next;
    cur = next.superseded_by;
  }
  return last;
}

/** 同一根枝里谁已经叫这个名字（名词和别名放在一起比，不分大小写）；自己不算。names 按要紧的在前，先撞上哪个报哪个 */
export function nameTaken<T extends LinkedEntry>(
  entries: readonly T[], domainId: number, self: number, names: readonly string[],
): { entry: T; name: string; as: 'term' | 'alias' } | null {
  const others = entries.filter((k) => k.domain_id === domainId && k.id !== self);
  for (const name of names) {
    const low = name.toLowerCase();
    for (const k of others) {
      if (k.term.toLowerCase() === low) return { entry: k, name, as: 'term' };
      if (k.aliases.some((a) => a.toLowerCase() === low)) return { entry: k, name, as: 'alias' };
    }
  }
  return null;
}

/** 一批要放进同一根新枝的词条，自己和自己撞不撞名（名词和别名放在一起比，不分大小写）：撞上的是哪个说法、第几条和第几条 */
export function clash(list: readonly { term: string; aliases: readonly string[] }[]): { name: string; first: number; second: number } | null {
  const seen = new Map<string, number>();
  for (const [i, k] of list.entries()) {
    for (const name of [k.term, ...k.aliases]) {
      const at = seen.get(name.toLowerCase());
      if (at !== undefined && at !== i) return { name, first: at, second: i };
      seen.set(name.toLowerCase(), i);
    }
  }
  return null;
}

/** 读出来给人和智能体看的那几项：有才写，没有指向和别名的词条读出来和以前一样 */
export interface LinkView {
  aliases?: string[];
  /** 现在以哪条为准（已被它取代）；note 是给人看的同一句话 */
  superseded_by?: number;
  superseded_by_term?: string;
  superseded_by_domain_id?: number;
  note?: string;
  see_also?: { id: number; term: string; domain_id: number }[];
}

export function linkView(entry: LinkedEntry, byId: ReadonlyMap<number, LinkedEntry>, alive: (id: number) => boolean): LinkView {
  const to = successorOf(entry, byId, alive);
  const see = entry.see_also.filter(alive).map((id) => byId.get(id)).filter((k): k is LinkedEntry => Boolean(k));
  return {
    ...(entry.aliases.length ? { aliases: entry.aliases } : {}),
    ...(to
      ? { superseded_by: to.id, superseded_by_term: to.term, superseded_by_domain_id: to.domain_id, note: `已被 #${to.id}「${to.term}」取代，以那条为准` }
      : entry.superseded_by
        ? { note: `标过被 #${entry.superseded_by} 取代，那条已经撤回，这条照旧有效` }
        : {}),
    ...(see.length ? { see_also: see.map((k) => ({ id: k.id, term: k.term, domain_id: k.domain_id })) } : {}),
  };
}
