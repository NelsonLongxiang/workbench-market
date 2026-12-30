/** 「改授权」怎么把一串工具名摆成几行：按用途分组，每行一排挡位（不给、只看、能改、全给），点一下就换。
 *  存下来的始终是那一串名字（服务端认的写法：工具名，或者 工具@台号），挡位只是照着它算出来的；
 *  动一行只动这一行自己的名字，别的一个不碰，认不出来的也原样留着，由服务端判去留。纯函数，不碰 React、不碰网络。 */
import { TOOL_GROUPS } from './market-tool-names.ts';
import { benchToolSays } from './bench-tool-names.ts';
import { formatUnavailableGrantLabel, parseGrantToken, type GrantViewItem } from './mcp-gateways-view.ts';

/** GET /api/mcp/tools 的一项 */
export interface GrantTool { name: string; category?: string; description?: string; scopable?: boolean; always_allowed?: boolean; delegated_only?: boolean; bench_scoped?: boolean }
export type Level = 'none' | 'read' | 'write' | 'all' | 'some';
/** beside：只在「挑几个」里能点，不跟着挡位走（外接知识库只给到一张台的那种）；hint：别的服务自己写的说明，展开时才看 */
export interface GrantItem { token: string; tool: string; says: string; category: string; beside?: boolean; hint?: string }
/** alone：要单独给，「全部一起」给的时候不带上它 */
export interface GrantRow { key: string; title: string; note: string; items: GrantItem[]; alone?: true }
/** app 自产台，sop 流程，other 别的（外部地址） */
export type CardKind = 'app' | 'sop' | 'other';
export interface GrantCardRef { id: number; name: string; kind: CardKind }

export const LEVEL_TEXT: Record<Level, string> = { none: '不给', read: '只看', write: '能改', all: '全给', some: '挑几个' };
export const CATEGORY_TEXT: Record<string, string> = { read: '只看', write: '会改', admin: '管理' };

/** 没写明是哪一类的按最高的算：「只看」里绝不混进说不清的 */
const rank = (x: GrantItem): number => (x.category === 'read' ? 0 : x.category === 'write' ? 1 : 2);
const TOP: Record<Exclude<Level, 'some'>, number> = { none: -1, read: 0, write: 1, all: 2 };

/** 这个挡位给的是哪些 */
export const tokensAt = (row: GrantRow, level: Exclude<Level, 'some'>): string[] => row.items.filter((x) => !x.beside && rank(x) <= TOP[level]).map((x) => x.token);

/** 这一行有哪几挡：没有会改的就不出「能改」，没有管理的就不出「全给」；只有一样的不用挑 */
export function levelsOf(row: GrantRow): Level[] {
  const has = (n: number) => row.items.some((x) => !x.beside && rank(x) === n);
  return ['none', ...(has(0) ? ['read'] : []), ...(has(1) ? ['write'] : []), ...(has(2) ? ['all'] : []), ...(row.items.length > 1 ? ['some'] : [])] as Level[];
}

/** 现在在哪一挡；对不上任何一挡的是「挑几个」 */
export function levelOf(row: GrantRow, held: ReadonlySet<string>): Level {
  const n = row.items.filter((x) => held.has(x.token)).length;
  if (n === 0) return 'none';
  for (const l of levelsOf(row)) {
    if (l === 'none' || l === 'some') continue;
    const want = tokensAt(row, l);
    if (want.length === n && want.every((t) => held.has(t))) return l;
  }
  return 'some';
}

/** 把这一行换到某一挡：别的行、认不出来的都不动，留着的次序不变，新给的接在后面。不跟挡位走的那几样，只有「不给」才一起收回 */
export function setLevel(row: GrantRow, level: Exclude<Level, 'some'>, held: readonly string[]): string[] {
  const own = new Set(row.items.filter((x) => level === 'none' || !x.beside).map((x) => x.token)), want = tokensAt(row, level), keep = held.filter((t) => !own.has(t) || want.includes(t));
  return [...keep, ...want.filter((t) => !keep.includes(t))];
}
export const flip = (held: readonly string[], token: string): string[] => (held.includes(token) ? held.filter((t) => t !== token) : [...held, token]);

const upstreamOf = (name: string): string => { const i = name.indexOf('__'); return i > 0 ? name.slice(0, i) : ''; };
/** 外接的工具没有我们写的说法：写它自己的名字，说明取它自己写的头一句 */
const itemOf = (t: GrantTool, wid?: number): GrantItem => {
  const from = upstreamOf(t.name), hint = from ? (t.description ?? '').replace(/^\[[^\]]*\]\s*/, '').split(/(?<=[。！？])|\n/)[0].trim().slice(0, 80) : '';
  return { token: wid === undefined ? t.name : `${t.name}@${wid}`, tool: t.name, says: from ? t.name.slice(from.length + 2) : benchToolSays(t.name), category: t.category ?? '', ...(hint ? { hint } : {}) };
};
/** 各处都按同一个先后排：先看的，再改的，最后管理的 */
const ORDER = new Map(TOOL_GROUPS.flatMap((g) => Object.keys(g.says)).map((name, i) => [name, i]));
const place = (t: GrantTool): number => ORDER.get(t.name) ?? ORDER.size;

/** 这里能给的：谁都能用的不用给，只凭代办委托的给不了，台上的工具在各台自己的「MCP 授权」里给 */
export const givable = (tools: readonly GrantTool[]): GrantTool[] => tools.filter((t) => !t.always_allowed && !t.delegated_only && !t.bench_scoped);

/** 给到所有台的那几行：市场自己的工具按用途一组一行，外接的一个上游一行，哪组都没收录的归到「别的」。owner：来改的是不是属主本人；不是的，只有他给得出去的那一组不摆 */
export function toolRows(tools: readonly GrantTool[], owner: boolean): GrantRow[] {
  const left = new Map(givable(tools).map((t) => [t.name, t])), rows: GrantRow[] = [];
  for (const g of TOOL_GROUPS) {
    const items = Object.keys(g.says).flatMap((name) => { const t = left.get(name); left.delete(name); return t ? [itemOf(t)] : []; });
    if (items.length && (owner || !g.byOwner)) rows.push({ key: g.key, title: g.title, note: g.note, items, ...(g.byOwner ? { alone: true } : {}) });
  }
  const other: GrantItem[] = [], up = new Map<string, GrantItem[]>();
  for (const t of left.values()) {
    const from = upstreamOf(t.name);
    if (from) up.set(from, [...(up.get(from) ?? []), itemOf(t)]); else other.push(itemOf(t));
  }
  for (const [from, items] of up) rows.push({ key: `up-${from}`, title: `外接：${from}`, note: '别的服务接进来的工具', items });
  if (other.length) rows.push({ key: 'other', title: '别的', note: '新加的、还没归类的工具', items: other });
  return rows;
}

/** 「全部一起」那一行；管理类的、要单独给的不在这里一下给完，要一组一组给。换成「不给」是都收回 */
export const everyRow = (rows: readonly GrantRow[]): GrantRow => ({ key: 'every', title: '全部一起', note: `下面每一组都换成这一挡；登记、上架这类管理的${rows.some((r) => r.alone) ? `，还有${rows.flatMap((r) => (r.alone ? [`「${r.title}」`] : [])).join('')}` : ''}，一组一组给`, items: rows.flatMap((r) => (r.alone ? r.items.map((x) => ({ ...x, beside: true })) : r.items)) });

export const cardKind = (url: string): CardKind => (url.startsWith('/apps/') ? 'app' : url.startsWith('/sop/') ? 'sop' : 'other');
/** 哪些工具对这种台有用，和服务端认目标的规矩一样（server/src/mcp-scope.ts 的 resolveScopedGrantSlug） */
export const fitsCard = (tool: string, kind: CardKind): boolean => (tool === 'app_sync' || tool === 'change_request_create' ? kind !== 'other'
  : tool.startsWith('app_') ? kind === 'app' : tool.startsWith('sop_') ? kind === 'sop' : true);

/** 只给到这一张台的一行：对它有用的才摆出来；它已经有的，对不对得上都摆，免得看不见 */
export function cardRow(tools: readonly GrantTool[], card: GrantCardRef, held: readonly string[]): GrantRow {
  const mine = new Set(held.filter((t) => parseGrantToken(t).wid === card.id).map((t) => parseGrantToken(t).tool));
  const items = givable(tools).filter((t) => t.scopable && (fitsCard(t.name, card.kind) || mine.has(t.name))).sort((a, b) => place(a) - place(b))
    .map((t) => ({ ...itemOf(t, card.id), ...(upstreamOf(t.name) || !fitsCard(t.name, card.kind) ? { beside: true } : {}) }));
  return { key: `card-${card.id}`, title: card.name, note: '只对这张台有用', items };
}
/** 单独给过的是哪几张台，照给的先后 */
export const cardsHeld = (held: readonly string[], cards: readonly GrantCardRef[]): number[] => {
  const known = new Set(cards.map((c) => c.id));
  return [...new Set(held.map((t) => parseGrantToken(t).wid).filter((w): w is number => w !== null && known.has(w)))];
};

/** 哪一行里都没有的：台删了、上游没连上、工具下线了，现在谁都能用、不用单独给了，或者只有属主本人给得出去、来改的不是他。留在名单里给人看，点掉才拿走 */
export const strays = (held: readonly string[], rows: readonly GrantRow[]): string[] => {
  const known = new Set(rows.flatMap((r) => r.items.map((x) => x.token)));
  return held.filter((t) => !known.has(t));
};
const BY_OWNER = new Set(TOOL_GROUPS.flatMap((g) => (g.byOwner ? Object.keys(g.says) : [])));
export const strayText = (token: string, tools: readonly GrantTool[], view?: readonly GrantViewItem[] | null): string => (tools.some((t) => t.name === token && t.always_allowed)
  ? `${benchToolSays(token)}（${token}），现在谁都能用，不用单独给`
  : BY_OWNER.has(token) && tools.some((t) => t.name === token) ? `${benchToolSays(token)}（${token}），只有属主本人给得出去，你这里只能收回` : formatUnavailableGrantLabel(token, view));

/** 比打开时多给了几个、收回几个；没动过就是空串 */
export function changeText(before: readonly string[], now: readonly string[]): string {
  const more = now.filter((t) => !before.includes(t)).length, less = before.filter((t) => !now.includes(t)).length;
  return [more ? `多给 ${more} 个` : '', less ? `收回 ${less} 个` : ''].filter(Boolean).join('，');
}
