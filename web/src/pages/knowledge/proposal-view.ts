/** 审新枝的那个窗里，首批词条怎么排、怎么说（纯函数，scripts/knowledge-tree-proposal-test.mjs 直接引） */
import type { EnrichedBranchProposal, FirstItem, InitialEntry, NearEntry } from '../../knowledge-tree-api';

/** 一处数量不一样：「三天」→「五天」 */
export const amountText = (c: { from: string; to: string }): string => (c.from && c.to ? `「${c.from}」→「${c.to}」` : c.from ? `少了「${c.from}」` : `多了「${c.to}」`);

/** 和树上哪条相近、要看什么。数量不一样的先说数量 */
export function nearText(n: Pick<NearEntry, 'knowledge_id' | 'term' | 'same' | 'amounts'> & { pieces?: NearEntry['pieces'] }): string {
  const it = `#${n.knowledge_id}「${n.term}」`;
  if (n.same) return `和 ${it}的解释一字不差，长出来会有两条`;
  if (n.pieces === null) return `名字和 ${it}一样，说的不是一回事`;
  return n.amounts.length ? `和 ${it}很像，数量不一样：${n.amounts.map(amountText).join('、')}` : `和 ${it}很像`;
}

/** 要迁入的这条现在在哪 */
export function movedText(k: InitialEntry, status: EnrichedBranchProposal['status']): string {
  const id = `#${k.knowledge_id}`;
  if (!k.from) return `${id} · 已经不在树上`;
  return status === 'pending' ? `${id} · 第 ${k.from.version} 版 · 从「${k.from.domain_name}」挪过来，编号和改动记录都留着` : `${id} · 现在在「${k.from.domain_name}」`;
}

/** 点同意之前最该看的排前面：迁不进来的、数量不一样的、提请之后改过的、和已有的很像的，其余照原来的先后 */
export function worthLooking(items: readonly InitialEntry[]): InitialEntry[] {
  const rank = (k: InitialEntry): number => (k.problem ? 0 : k.near && (k.near.amounts.length || k.near.same) ? 1 : k.from?.changed ? 2 : k.near ? 3 : 4);
  return items.map((k, i) => ({ k, i })).sort((a, b) => rank(a.k) - rank(b.k) || a.i - b.i).map((x) => x.k);
}

export function headText(items: readonly InitialEntry[]): string {
  const moved = items.filter((k) => k.knowledge_id).length;
  return `首批词条（${items.length} 条${moved ? `：新写 ${items.length - moved}，迁入 ${moved}` : ''}）`;
}

/** 提的时候首批送什么：选中的已有词条只送编号，空着没填的那几行不送 */
export const firstBatch = (rows: readonly { term?: string; definition?: string }[] = [], moved: readonly number[] = []): FirstItem[] => [
  ...rows.filter((r) => r.term?.trim() || r.definition?.trim()).map((r) => ({ term: r.term ?? '', definition: r.definition ?? '' })),
  ...moved.map((id) => ({ knowledge_id: id })),
];

/** 点同意时一起送：我看到的是哪几版 */
export const seenVersions = (items: readonly InitialEntry[]): Record<number, number> =>
  Object.fromEntries(items.flatMap((k) => (k.knowledge_id && k.from ? [[k.knowledge_id, k.from.version]] : [])));
