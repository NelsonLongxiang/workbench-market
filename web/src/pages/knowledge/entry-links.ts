/** 词条挪枝、「已被取代」、另见和别名：页面上怎么排、怎么说、存的时候送哪几项（纯函数，scripts/knowledge-tree-move-test.mjs 直接引） */
import type { DomainTreeNode, KnowledgeEntry, KnowledgeRevision } from '../../knowledge-tree-api';

type ById = ReadonlyMap<number, KnowledgeEntry>;
type Domains = readonly DomainTreeNode[];

export const entriesById = (domains: Domains): Map<number, KnowledgeEntry> =>
  new Map(domains.flatMap((d) => d.knowledge).map((k) => [k.id, k]));

/** #3「留存率」；树上已经没有那条的，只剩编号 */
export const entryName = (id: number, byId: ById): string => { const k = byId.get(id); return k ? `#${id}「${k.term}」` : `#${id}`; };

/** 一根枝里的先后：已被取代的排到最后，其余照原来的 */
export const currentFirst = (list: readonly KnowledgeEntry[]): KnowledgeEntry[] =>
  [...list.filter((k) => !k.replaced_by), ...list.filter((k) => k.replaced_by)];

/** 这条还算不算数。to 是现在以哪条为准（点得过去）；取代它的那条撤回了，to 是 0，只剩一句说明；没标过是 null */
export function standing(k: KnowledgeEntry, byId: ById): { to: number; text: string } | null {
  if (k.replaced_by) return { to: k.replaced_by, text: `已被 ${entryName(k.replaced_by, byId)}取代，以那条为准` };
  if (k.superseded_by) return { to: 0, text: `标过被 #${k.superseded_by} 取代，那条已经撤回，这条照旧有效` };
  return null;
}

/** 两个名字像不像：一样是 1，一个包含另一个 0.9，其余看相邻两个字重合多少 */
export function alike(a: string, b: string): number {
  const x = a.trim().toLowerCase(), y = b.trim().toLowerCase();
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.9;
  const pairs = (s: string): Set<string> => { const cs = [...s]; return new Set(cs.slice(1).map((c, i) => cs[i] + c)); };
  const p = pairs(x), q = pairs(y);
  const both = [...p].filter((s) => q.has(s)).length;
  return p.size + q.size ? (2 * both) / (p.size + q.size) : 0;
}

export interface Choice { value: number; label: string; disabled?: boolean }

/** 能放在哪几根枝上：锁着的看得到、选不了 */
export const homeChoices = (domains: Domains): Choice[] =>
  [...domains].sort((a, b) => a.depth - b.depth || a.id - b.id).map((d) => ({
    value: d.id, label: `第 ${d.depth} 层 · ${d.name}${d.locked ? '（锁着）' : ''}`, ...(d.locked ? { disabled: true } : {}),
  }));

/** 能迁进新枝的：同一根枝的排在一起，锁着的看得到、选不了 */
export const takeChoices = (domains: Domains): Choice[] => domains.flatMap((d) => d.knowledge.map((k) => ({
  value: k.id, label: `#${k.id} ${k.term} · ${d.name}${k.locked || d.locked ? '（锁着）' : ''}`, ...(k.locked || d.locked ? { disabled: true } : {}),
})));

/** 能指到哪几条：名字最像的在前；自己不列。current 是现在算数的才列（选「被哪一条取代」时用），原来选着的那条一直留着 */
export function entryChoices(entry: KnowledgeEntry, domains: Domains, kept: readonly number[], current = false): Choice[] {
  const names = new Map(domains.map((d) => [d.id, d.name]));
  const byId = entriesById(domains);
  const list = [...byId.values()].filter((k) => k.id !== entry.id && (!current || !k.replaced_by || kept.includes(k.id)));
  const near = new Map(list.map((k) => [k.id, Math.max(...[k.term, ...(k.aliases ?? [])].map((t) => alike(entry.term, t)))]));
  return [
    ...list.sort((a, b) => near.get(b.id)! - near.get(a.id)! || a.id - b.id).map((k) => ({ value: k.id, label: `#${k.id} ${k.term} · ${names.get(k.domain_id) ?? ''}` })),
    ...kept.filter((id) => !byId.has(id)).map((id) => ({ value: id, label: `#${id}（已撤回）` })),
  ];
}

export interface EntryForm { term: string; definition: string; domain_id?: number; superseded_by?: number | null; see_also?: number[]; aliases?: string[]; why: string }
export type EntryPatch = Pick<EntryForm, 'term' | 'definition' | 'domain_id' | 'see_also' | 'aliases' | 'why'> & { superseded_by?: number };

const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** 存的时候送什么：名词、解释、原因照填的送；枝、被取代、另见、别名只在改到了才送 */
export function entryPatch(k: KnowledgeEntry, v: EntryForm): EntryPatch {
  const by = v.superseded_by ?? 0, see = v.see_also ?? [], aliases = v.aliases ?? [];
  return {
    term: v.term, definition: v.definition, why: v.why,
    ...(v.domain_id && v.domain_id !== k.domain_id ? { domain_id: v.domain_id } : {}),
    ...(by !== (k.superseded_by ?? 0) ? { superseded_by: by } : {}),
    ...(!same(see, k.see_also ?? []) ? { see_also: see } : {}),
    ...(!same(aliases, k.aliases ?? []) ? { aliases } : {}),
  };
}

/** 存好之后说一句：挪了写到了哪根枝，标了被取代写搜的时候先给哪条，别的照旧 */
export function savedText(before: KnowledgeEntry, after: KnowledgeEntry, domains: Domains): string {
  const moved = after.domain_id !== before.domain_id ? `已挪到「${domains.find((d) => d.id === after.domain_id)?.name ?? `#${after.domain_id}`}」，编号和改动记录都还在` : '';
  const by = after.superseded_by && after.superseded_by !== before.superseded_by ? `已标成被 ${entryName(after.superseded_by, entriesById(domains))}取代，搜的时候先给那条` : '';
  return moved || by ? `「${after.term}」${[moved, by].filter(Boolean).join('；')}` : '词条已更新并留底';
}

/** 留底的一行里，除了名词和解释还动了什么 */
export function revisionNotes(r: KnowledgeRevision, byId: ById): string[] {
  const b = r.before_links ?? {}, a = r.after_links ?? {};
  const list = (ids?: number[]): string => ids?.length ? ids.map((id) => entryName(id, byId)).join('、') : '无';
  const words = (w?: string[]): string => w?.length ? w.join('、') : '无';
  const branch = (name: string | undefined, id: number | undefined): string => name ? `「${name}」` : `#${id}`;
  return [
    r.before_domain_id ? `从${branch(r.before_domain_name, r.before_domain_id)}挪到${branch(r.after_domain_name, r.after_domain_id)}` : '',
    a.superseded_by ? `标成已被 ${entryName(a.superseded_by, byId)}取代` : b.superseded_by ? `去掉「已被 ${entryName(b.superseded_by, byId)}取代」` : '',
    b.see_also || a.see_also ? `另见：${list(b.see_also)} → ${list(a.see_also)}` : '',
    b.aliases || a.aliases ? `别名：${words(b.aliases)} → ${words(a.aliases)}` : '',
  ].filter(Boolean);
}

/** 这一次改没改名词和解释：没改的只写上面那几句，不摆改前改后两栏 */
export const wroteText = (r: KnowledgeRevision): boolean =>
  r.before_term !== r.after_term || r.before_definition !== r.after_definition || !(r.before_domain_id || r.before_links);

/** 退回的按钮写明退的是什么 */
export const undoText = (r: KnowledgeRevision): string =>
  wroteText(r) && !r.before_domain_id && !r.before_links ? '退回这一版' : !wroteText(r) && !r.before_links ? '挪回原来的枝' : '退回这一次';

/** 退回之后说一句。done 是退回新记下的那一行 */
export function undoneText(r: KnowledgeRevision, done: KnowledgeRevision, domains: Domains): string {
  const home = done.after_domain_id ? domains.find((d) => d.id === done.after_domain_id)?.name : undefined;
  const what = home ? `已挪回「${home}」` : wroteText(r) ? `已退回到第 ${r.from_version} 版` : '已退回这一次的改动';
  return `${what}（已记为新一次改动）`;
}

/** 撤回这条之前要知道的：哪几条现在以它为准，它撤回了那几条就重新算数（中间还隔着一条在树上的，会改以那条为准，不列） */
export function leaning(id: number, domains: Domains): string {
  const all = domains.flatMap((d) => d.knowledge), here = new Set(all.map((k) => k.id));
  const list = all.filter((k) => k.replaced_by === id && (k.superseded_by === id || !here.has(k.superseded_by ?? 0)));
  return list.length ? `${list.map((k) => `#${k.id}「${k.term}」`).join('、')}标着被它取代，撤回后${list.length > 1 ? '那几条' : '那条'}重新算数。` : '';
}
