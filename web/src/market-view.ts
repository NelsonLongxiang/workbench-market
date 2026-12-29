/**
 * 工作台市场（照产品化原型 3fbfd0b 的 #/market）的判断逻辑：把工作台、流程、技能三个来源合成一份卡片列表，
 * 分类、计数、每个来源读不到时怎么说。纯函数，不碰 React；页面在 pages/market/Market.tsx。
 *
 * 「连接器」只给管理员（MCP 上游的名字、状态、工具数是部署内部信息，GET /api/mcp/upstreams 只给管理员）；别人这一类整个不出现。
 * 原型里的「质量评级」没有数据来源，不出现（不造字母）。
 * 只能 import type，或带 .ts 后缀引别的纯函数文件：scripts/market-ui-unit.mjs 用 Node 直接加载这个文件。
 */
import { cardHealthKey } from './bench-link-view.ts';
import type { SopApp, SopRun, Workbench } from './types';

export type MarketKind = '工作台' | '流程' | '技能' | '连接器';
export const MARKET_TABS = ['全部', '工作台', '流程', '技能', '连接器'] as const;
export type MarketTab = (typeof MARKET_TABS)[number];
/** 看的人能看到的分类页签：连接器只给管理员 */
export function tabsFor(admin: boolean): MarketTab[] {
  return MARKET_TABS.filter((t) => admin || t !== '连接器');
}

/** /api/skills 的一行（只取卡片用到的） */
export interface SkillRow {
  slug: string; name: string; layer: number; layer_name: string; family_parent: string;
  description?: string; legacy: boolean; versions: number; active_version: number | null;
}

/** #1229: only explicit markers, never a substring such as “测试报告” in an ordinary title. */
const NON_OFFICIAL_MARKER = /^(?:test|demo|测试|演示)$/i;
const BRACKETED_MARKER = /（(?:test|demo|测试|演示)）|【(?:test|demo|测试|演示)】|\[(?:test|demo|测试|演示)\]|\((?:test|demo|测试|演示)\)/gi;
function hasEdgeMarker(text: string): boolean {
  return Array.from(text.matchAll(BRACKETED_MARKER)).some(match => match.index === 0 || match.index + match[0].length === text.length);
}
export function isTestOrDemo(name: string, description?: string, tags?: readonly string[]): boolean {
  const title = name.trim();
  const text = typeof description === 'string' ? description.trim() : '';
  return NON_OFFICIAL_MARKER.test(title) || hasEdgeMarker(title) || hasEdgeMarker(text)
    || (text.startsWith('一次性探测') && /(?:^|[，。；、,;\s])勿使用(?:$|[，。；、,;\s！!])/.test(text))
    || (tags?.some(tag => typeof tag === 'string' && NON_OFFICIAL_MARKER.test(tag.trim())) ?? false);
}

/** 侧栏「我的驾驶舱」列哪些：摆了面板的正式驾驶舱，最多八个，再加上正开着的那一个（open）。
 *  空的、测试与演示的不占菜单，在「驾驶舱」页里都找得到（属主 2026-12-24 的规范：菜单只放点进去有用的） */
export function menuCockpits<T extends { id: number; name: string; description?: string; panels?: unknown }>(items: readonly T[], open?: number): T[] {
  let n = 0;
  return items.filter((c) => {
    if (!c || typeof c.name !== 'string') return false;
    const listed = !isTestOrDemo(c.name, c.description) && !(Array.isArray(c.panels) && c.panels.length === 0) && n++ < 8;
    return listed || c.id === open;
  });
}

export interface MarketCard {
  key: string;
  kind: MarketKind;
  /** 图标：工作台登记的 emoji；没有就用名字的第一个字 */
  icon: string;
  /** 图标是不是名字的头一个字（样式上要换成色块里的字） */
  initial: boolean;
  name: string;
  /** 名字下面那一行小字：工作台的分类、流程的版本、技能的层 */
  caption: string;
  description: string;
  tags: string[];
  testDemo?: boolean;
  /** 卡片底部左边：一句有来源、用得上的事实（工作台离线了、流程在办几件、技能几个版本）。一切正常就空着，不占地方 */
  usage: string;
  /** 工作台最近一次检测的时间（服务端 UTC 时间）：页面在状态后面接相对时间 */
  checkedAt?: string;
  /** 卡片底部右边的去处 */
  href: string;
  /** 市场只索引当前发布版。任务入口留在交付空间的执行记录。 */
  sop?: { slug: string; version: number; workbenchId?: number };
  /** 只记录核对过的本站规程标识，卡片和链接不携带原始登记地址。 */
  registeredSop?: string;
  /** 仅在「全部」合并展示，保留工作台原名、搜索线索和详情入口。 */
  workbench?: MarketCard;
  /** 有同版流程图时直达双层图，旧版仍可查步骤。 */
  processMap?: boolean;
  action: '打开' | '查看';
}

/** 一个来源读下来的结果：状态码和应答体（页面按状态码给说法） */
export interface SourceResult { status: number; body: unknown }

/** 名字的头一个字（按字符算，不切坏 emoji 和汉字） */
export function initialOf(name: string): string {
  const first = Array.from(String(name ?? '').trim())[0];
  return first ? first.toUpperCase() : '·';
}

/** 登记的图标能不能直接显示：一两个字符的符号（emoji），不是网址、不是图标库的名字 */
export function usableIcon(icon: unknown): string | null {
  if (typeof icon !== 'string') return null;
  const s = icon.trim();
  if (!s || /^[\w.:/-]+$/.test(s)) return null; // 空、网址、英文图标名
  return Array.from(s).length <= 2 ? s : null;
}

/** 没开定期巡检时不用这里的说法：管理页和详情页写上次什么时候测的、通不通（StatusBadge 的 lastCheck） */
const HEALTH: Record<string, string> = { up: '在线', down: '离线', unknown: '还没检查过', pending: '待对应' };
function registeredSop(url: string, origin: string) {
  if (!origin || typeof url !== 'string' || !(url.startsWith('/sop/') || url.startsWith(origin + '/sop/'))) return;
  const path = url.startsWith('/') ? url : url.slice(origin.length);
  return /^\/sop\/([a-zA-Z0-9_-]+)\/$/.exec(path)?.[1];
}
export function healthLabel(status: unknown): string {
  return HEALTH[String(status)] ?? '还没检查过';
}

/** origin：页面的来源（地址是本站 /use/<台> 的卡片显示「待对应」，#1086）；patrolOff：周期巡检是否关闭（#1220） */
export function workbenchCards(list: unknown, origin = '', patrolOff = false): MarketCard[] {
  if (!Array.isArray(list)) return [];
  return (list as Workbench[])
    .filter((w) => w && typeof w === 'object' && w.enabled !== false && typeof w.name === 'string' && Number.isInteger(w.id))
    .sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || a.name.localeCompare(b.name, 'zh-CN'))
    .map((w) => {
      const icon = usableIcon(w.icon);
      const key = cardHealthKey(w.last_status, w.last_error, w.url, origin, patrolOff);
      // 在线、巡检关着：不用人做什么，卡片上不写（管理页和详情页照常有）
      const usage = key === 'up' || key === 'unchecked' ? '' : healthLabel(key);
      const checkedAt = usage && typeof w.last_checked_at === 'string' && w.last_checked_at.trim() ? w.last_checked_at.trim() : '';
      return {
        key: `wb-${w.id}`, kind: '工作台' as const,
        registeredSop: registeredSop(w.url, origin),
        icon: icon ?? initialOf(w.name), initial: !icon,
        testDemo: isTestOrDemo(w.name, String(w.description ?? ''), Array.isArray(w.tags) ? w.tags : []),
        name: w.name, caption: String(w.category ?? '').trim(),
        description: String(w.description ?? '').trim(),
        tags: Array.isArray(w.tags) ? w.tags.filter((t) => typeof t === 'string' && t.trim()).slice(0, 3) : [],
        usage,
        ...(checkedAt ? { checkedAt } : {}),
        href: `/use/${w.id}`, action: '打开' as const,
      };
    });
}

/** 正在办的流程 run 按流程数一下（任务中心的录入模板 run 不算） */
export function runningBySlug(runs: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(runs)) return out;
  for (const r of runs as SopRun[]) {
    if (!r || r.status !== 'running' || typeof r.sop_slug !== 'string') continue;
    out.set(r.sop_slug, (out.get(r.sop_slug) ?? 0) + 1);
  }
  return out;
}

/** 只列已发布的流程（草稿、已停用的不进市场；管理在 SOP 交付空间） */
export function sopCards(list: unknown, running: Map<string, number> | null): MarketCard[] {
  if (!Array.isArray(list)) return [];
  return (list as SopApp[])
    .filter((s) => s && typeof s === 'object' && s.status === 'published' && typeof s.slug === 'string' && s.slug !== 'task-center')
    .sort((a, b) => String(a.title || a.slug).localeCompare(String(b.title || b.slug), 'zh-CN'))
    .map((s) => {
      const name = String(s.title || s.slug);
      const n = running?.get(s.slug) ?? 0;
      return {
        key: `sop-${s.slug}`, kind: '流程' as const,
        processMap: s.has_process_map === true,
        icon: initialOf(name), initial: true,
        testDemo: isTestOrDemo(name, String(s.description ?? '')) || NON_OFFICIAL_MARKER.test(s.kind),
        name, caption: Number.isInteger(s.active_version) && s.active_version > 0 ? `第 ${s.active_version} 版` : '',
        description: String(s.description ?? '').trim(),
        tags: [],
        // 有在办的才写；没有、读不到都不写
        usage: n > 0 ? `在办 ${n} 件` : '',
        href: `/sops/${encodeURIComponent(s.slug)}`, action: '查看' as const,
        sop: { slug: s.slug, version: s.active_version, ...(s.workbench_id && Number.isSafeInteger(s.workbench_id) && s.workbench_id > 0
          ? { workbenchId: s.workbench_id } : {}) },
      };
    });
}

/** 只整合两份清单中都可见且绑定、登记目标一致的入口。单侧慢或不可见时保持另一侧可用。 */
export function combineEntrances(cards: MarketCard[]): MarketCard[] {
  const benches = new Map(cards.filter(c => c.kind === '工作台' && c.registeredSop).map(c => [c.key, c]));
  if (!benches.size) return cards;
  const paired = new Set<MarketCard>();
  const merged = cards.map(card => {
    const bench = card.sop?.workbenchId && benches.get('wb-' + card.sop.workbenchId);
    if (!bench || bench.registeredSop !== card.sop?.slug) return card;
    paired.add(bench);
    return { ...card, workbench: bench };
  });
  return merged.filter(card => !paired.has(card));
}

/** 只列有版本的技能（没有版本的拿不到、装不上） */
export function skillCards(body: unknown): MarketCard[] {
  const list = Array.isArray(body) ? body : (body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items) ? (body as { items: unknown[] }).items : null);
  if (!list) return [];
  return (list as SkillRow[])
    .filter((k) => k && typeof k === 'object' && typeof k.slug === 'string' && Number(k.versions) > 0)
    .sort((a, b) => (Number(a.layer) || 0) - (Number(b.layer) || 0) || String(a.name || a.slug).localeCompare(String(b.name || b.slug), 'zh-CN'))
    .map((k) => {
      const name = String(k.name || k.slug);
      const tags = [k.family_parent, k.legacy ? '旧版' : ''].filter((t): t is string => typeof t === 'string' && t.trim() !== '');
      return {
        key: `skill-${k.slug}`, kind: '技能' as const,
        icon: initialOf(name), initial: true,
        testDemo: isTestOrDemo(name, String(k.description ?? '')),
        name, caption: String(k.layer_name ?? '').trim(),
        description: String(k.description ?? '').trim(),
        tags,
        usage: `${Number(k.versions)} 个版本`,
        href: skillHref(k.slug), action: '查看' as const,
      };
    });
}

export function cardsOf(cards: MarketCard[], tab: MarketTab): MarketCard[] {
  return tab === '全部' ? cards : cards.filter((c) => c.kind === tab);
}

/** 「全部」里的一段：这一类一共几个、这里列哪些 */
export interface MarketSection { kind: MarketKind; total: number; cards: MarketCard[] }
/** 一页几行：一行三张（宽屏四张），三行连上面的筛选正好一屏（属主 2026-12-24 的 OA 规范：首屏 6 到 8 条，长清单分页） */
export const PAGE_ROWS = 3;
/** 「全部」按类分段，空的类不占位置。工作台全给（页面上翻页）：来这页多半是找它；别的类只列一行（row 张），其余到那一类的页签看。
 *  every：在搜索、在筛选时一条不藏 */
export function sectionsOf(cards: MarketCard[], every: boolean, row: number): MarketSection[] {
  return (MARKET_TABS.slice(1) as MarketKind[]).map((kind) => {
    const own = cardsOf(cards, kind);
    return { kind, total: own.length, cards: every || kind === '工作台' ? own : own.slice(0, row) };
  }).filter((s) => s.total > 0);
}

/** 主题：不打字也能筛。业务上常说的几个词，名字、分类、标签里带着它的归一堆；页面只列用得上的（至少两个、又不是全部），多的在前 */
const TOPICS = ['财务', '采购', '产品', '库存', '物流', '运营', '销售', '多平台', '工厂', '客服', '人事', '报告', '看板', '任务', '运维'];
export const TOPICS_MAX = 6;
export function inTopic(c: MarketCard, word: string): boolean {
  return [c.name, c.caption, ...c.tags].some((s) => s.includes(word)) || !!c.workbench && inTopic(c.workbench, word);
}
export function topicsOf(cards: MarketCard[], row: number): { word: string; n: number }[] {
  if (cards.length <= row * PAGE_ROWS) return []; // 一屏看得完，不用筛
  return TOPICS.map((word) => ({ word, n: cards.filter((c) => inTopic(c, word)).length }))
    .filter((t) => t.n >= 2 && t.n < cards.length).sort((a, b) => b.n - a.n).slice(0, TOPICS_MAX);
}

/** 按关键词筛卡片（名字、小字说明、正文说明、标签，大小写不敏感；空串原样返回） */
export function filterCards(cards: MarketCard[], query: string | null | undefined): MarketCard[] {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return cards;
  const hit = (c: MarketCard) => [c.name, c.caption, c.description, ...c.tags].some((s) => s.toLowerCase().includes(q));
  return cards.filter(c => hit(c) || !!c.workbench && hit(c.workbench));
}

/** 搜索词没命中的空状态说明 */
export function searchEmptyText(query: string, tab: MarketTab): string {
  const q = String(query ?? '').trim();
  return `没有找到含「${q}」的${tab === '全部' ? '条目' : tab}。`;
}

/** 市场里按名字找数据视图：一份一行，点开就到那一份。testDemo 和卡片同一个认法：视图或台标了测试、演示的 */
export interface ViewHit { key: string; title: string; bench: string; href: string; testDemo: boolean }
/** views：能打开的全部视图；unread：有几个台的库没读到；failed：整张清单没读到 */
export interface ViewIndex { views: ViewHit[]; unread: number; failed: boolean }

/** 台清单（GET /api/bench-views?include=views）的应答摊成一份一行。没登录、一个台都进不去、入口关着的都当没有，不报错；断网、5xx、形状不对算没读到 */
export function viewIndexOf(status: number, body: unknown): ViewIndex {
  const none = { views: [], unread: 0 };
  if (status === 401 || status === 403 || status === 404) return { ...none, failed: false };
  const benches = (body as { benches?: unknown } | null)?.benches;
  if (status !== 200 || !Array.isArray(benches)) return { ...none, failed: true };
  const views: ViewHit[] = [];
  let unread = 0;
  for (const b of benches as { slug?: unknown; title?: unknown; workbench_id?: unknown; views?: unknown }[]) {
    if (typeof b?.slug !== 'string') continue;
    if (!Array.isArray(b.views)) { unread++; continue; }
    const bench = typeof b.title === 'string' && b.title.trim() ? b.title : b.slug, open = `/use/${encodeURIComponent(String(b.workbench_id ?? b.slug))}`;
    // 键叫 reports 的那份走旧地址：/use/<台>/reports 是报告清单（见 bench-page-view.ts 的 toViewPath）
    for (const v of b.views as { key?: unknown; title?: unknown }[]) if (typeof v?.key === 'string' && typeof v.title === 'string')
      views.push({ key: `${b.slug}/${v.key}`, title: v.title, bench, href: v.key === 'reports' ? `${open}?v=reports` : `${open}/${encodeURIComponent(v.key)}`, testDemo: isTestOrDemo(v.title) || isTestOrDemo(bench) });
  }
  return { views, unread, failed: false };
}

/** 找视图：空格隔开的几个词都要对上视图名或台名，至少一个对上视图名（只对上台名的，那个台的卡片已经在下面）。名字就是要找的、以它开头的排前面 */
export function findViews(views: readonly ViewHit[], query: string | null | undefined): ViewHit[] {
  const words = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (t: string) => (t === words.join(' ') ? 0 : t.startsWith(words[0]) ? 1 : 2);
  return views.map((v) => ({ v, t: v.title.toLowerCase(), b: v.bench.toLowerCase() }))
    .filter(({ t, b }) => words.some((w) => t.includes(w)) && words.every((w) => t.includes(w) || b.includes(w)))
    .sort((x, y) => rank(x.t) - rank(y.t)).map(({ v }) => v);
}

/** 没有说明的卡片在说明区写这一句（卡片等高、同一排底部对齐） */
export const NO_DESCRIPTION = '待补说明';

/** #1287：建台的「用途」要写点内容——至少一个文字或数字；只有空白、标点、符号、表情或占位提示语都不算。 */
export const PURPOSE_REQUIRED = '请写用途：给谁、解决什么问题（建台必填）';
export const PURPOSE_PLACEHOLDER = '请写实际用途，不要直接用提示语';
export const COPY_PURPOSE_EXTRA = '复制来的台需要写自己的用途';
export function purposeProblem(value: unknown): string | null {
  if (typeof value !== 'string' || !/[\p{L}\p{N}]/u.test(value)) return PURPOSE_REQUIRED;
  const trimmed = value.trim();
  if (trimmed === NO_DESCRIPTION || trimmed === '待补用途') return PURPOSE_PLACEHOLDER;
  return null;
}

/** #1287：复制工作台时的表单初值——不照抄原台用途（留空由复制者填写自己的用途），其余配置照旧复制。 */
export function copyWorkbenchInitial(copySource: Workbench) {
  return {
    name: `${copySource.name} (副本)`,
    url: copySource.url,
    type: copySource.type,
    icon: copySource.icon || '',
    category: copySource.category || '',
    tags: copySource.tags ?? [],
    health_path: copySource.health_path || '',
    enabled: copySource.enabled,
    sort: copySource.sort ?? 0,
    description: '',
    authType: copySource.auth?.type ?? 'none',
    authValue: copySource.auth?.value ?? '',
    access: 'auto',
    access_logins: [] as string[],
  };
}

/** 用途字段的表单规则：新建（含复制）必填；编辑沿用原值，不强制回填。 */
export function purposeRules(editing: boolean) {
  if (editing) return [];
  return [{
    required: true,
    validator: (_rule: unknown, value: unknown) => {
      const problem = purposeProblem(value);
      return problem ? Promise.reject(new Error(problem)) : Promise.resolve();
    },
  }];
}

/** 缺台说明时的标黄提示（属主 2026-12-06 裁定：新建仍放行、列表与详情标黄不阻断；新建必填随 #1287）。 */
export const MISSING_DESCRIPTION_HINT = '这台还没写台说明：用途 · 数据来源 · 谁维护 · 更新方式';

/** 说明标记和筛选用同一个判断。 */
export function needsDescription(card: Pick<MarketCard, 'description'>): boolean {
  const description = card.description.trim();
  return !description || description === NO_DESCRIPTION;
}

/** #1287 终点 3：管理页拉台清单的查询参数。只看没写用途的 → { no_purpose: '1' }（服务端筛，口径同 needsDescription 对空和空白的判断）；否则不带参数 */
export function workbenchListParams(onlyNoPurpose: boolean): Record<string, string> {
  return onlyNoPurpose ? { no_purpose: '1' } : {};
}

/** #1288：只有工作台卡片缺说明时标黄。流程 / 技能 / 连接器的说明区保持中性占位——连接器的说明恒为空串，
 *  贴「这台还没写台说明」会指错对象（评审必改 2）。 */
export function shouldWarnMissingDescription(card: Pick<MarketCard, 'kind' | 'description'>): boolean {
  return card.kind === '工作台' && needsDescription(card);
}

export function directoryCards(cards: MarketCard[], showTestDemo: boolean, onlyNeedsDescription: boolean): MarketCard[] {
  return cards.filter(c => (showTestDemo || !c.testDemo) && (!onlyNeedsDescription || needsDescription(c)));
}

/** GET /api/mcp/upstreams 的一行（只取卡片用到的） */
export interface UpstreamRow { prefix: string; kind?: string; enabled?: boolean; reachable?: boolean | null; tools?: number; last_checked_at?: string }
/** 连接器卡片（只给管理员）：名字是上游的前缀；底部写连得上几个工具 / 连不上 / 还没检查过；停用的写停用。点了去 MCP 网关的管理页 */
export function connectorCards(list: unknown): MarketCard[] {
  if (!Array.isArray(list)) return [];
  return (list as UpstreamRow[])
    .filter((u) => u && typeof u === 'object' && typeof u.prefix === 'string' && u.prefix.trim() !== '')
    .sort((a, b) => a.prefix.localeCompare(b.prefix))
    .map((u) => {
      const tools = Number.isInteger(u.tools) && (u.tools as number) >= 0 ? (u.tools as number) : 0;
      const usage = u.enabled === false ? '已停用' : u.reachable === true ? `连得上 · ${tools} 个工具` : u.reachable === false ? '连不上' : '还没检查过';
      return {
        key: `conn-${u.prefix}`, kind: '连接器' as const,
        icon: initialOf(u.prefix), initial: true,
        testDemo: isTestOrDemo(u.prefix),
        name: u.prefix, caption: u.kind === 'ygl-trees' ? '经验库连接' : 'MCP 上游',
        description: '', tags: [], usage,
        ...(typeof u.last_checked_at === 'string' && u.last_checked_at.trim() && u.enabled !== false ? { checkedAt: u.last_checked_at.trim() } : {}),
        href: '/mcp-gateways?tab=upstreams', action: '查看' as const,
      };
    });
}

/** 地址里的分类（?k=流程）：认不出的当「全部」 */
export function tabFromQuery(raw: string | null): MarketTab {
  return (MARKET_TABS as readonly string[]).includes(String(raw)) ? (raw as MarketTab) : '全部';
}

const NOUN: Record<MarketKind, string> = { 工作台: '工作台', 流程: '流程', 技能: '技能', 连接器: '连接器' };

/** 一个来源读不到时怎么说；读到了返回 null。type 对应 antd Alert 的 type */
export function sourceProblem(kind: MarketKind, r: SourceResult | null): { type: 'warning' | 'info'; text: string } | null {
  if (!r) return null;
  const noun = NOUN[kind];
  if (r.status === 401) return { type: 'warning', text: `请先登录，登录后才能看到${noun}。` };
  if (r.status === 403) return { type: 'warning', text: `你的账号现在不能查看${noun}。` };
  if (r.status === 404) return { type: 'info', text: `${noun}的服务还没上线。` };
  if (r.status === 0 || r.status >= 400) return { type: 'warning', text: `读不到${noun}，稍后再试。` };
  return null;
}

/** 某一类空着时怎么说：为什么空、下一步能做什么 */
export function emptyText(tab: MarketTab, admin: boolean): string {
  if (tab === '工作台') return admin ? '还没有登记的工作台。点右上角「管理」里的「管理工作台」登记第一个。' : '还没有登记的工作台。工作台由管理员登记，登记后会出现在这里。';
  if (tab === '流程') return '还没有发布的流程。流程在 SOP 交付空间发布之后会出现在这里。';
  if (tab === '技能') return '还没有发布的技能。技能发布第一个版本之后会出现在这里。';
  if (tab === '连接器') return '还没有接上的连接器。在管理菜单的「MCP 网关」里加上游之后会出现在这里。';
  return '市场里还什么都没有。工作台、流程、技能上架之后会出现在这里。';
}

/** 单个台的详情（/market/wb/:id）：读不到时怎么说。null = 读到了 */
export function detailProblem(status: number): { kind: 'gone' | 'login' | 'denied' | 'error'; text: string } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 404) return { kind: 'gone', text: '这个台不在了，可能已经被删掉。' };
  if (status === 401) return { kind: 'login', text: '请先登录，登录后才能看这个台。' };
  if (status === 403) return { kind: 'denied', text: '你的账号现在不能查看这个台。' };
  return { kind: 'error', text: '读不到这个台，稍后再试。' };
}
/** 地址里的台号：正整数才认 */
export function workbenchIdOf(raw: string | undefined): number | null {
  return raw && /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null;
}
/** 「编辑」先回到管理页的那一行：按名字筛出来（管理页读 ?q=） */
export function manageHref(name: string): string {
  return `/market/manage?q=${encodeURIComponent(name)}`;
}

/** 这个登记的台对应哪个数据视图的台（#674：GET /api/bench-views 每一项带 workbench_id）。只认 workbench_id 正好是这个台号的那一项，不按名字配。
 *  清单没取到（没登录、没权限 403、没开启 404、出错）或者没有对应的，都是 null——详情页这一块就不出现 */
export function benchSlugFor(status: number, body: unknown, workbenchId: number): string | null {
  if (status !== 200) return null;
  const list = (body as { benches?: unknown } | null)?.benches;
  if (!Array.isArray(list)) return null;
  const hit = list.find((b) => !!b && typeof b === 'object' && (b as { workbench_id?: unknown }).workbench_id === workbenchId && typeof (b as { slug?: unknown }).slug === 'string');
  return hit ? (hit as { slug: string }).slug : null;
}
/** 一个数据视图的台有哪些视图的名字（GET /api/bench-views/<台>/view 的 view.content.views[]）。没取到、没有视图都是空——这一块不出现。
 *  名字没写的用不上（不拿视图键顶替：键是代号） */
export function viewTitles(status: number, body: unknown): string[] {
  if (status !== 200) return [];
  const views = (body as { view?: { content?: { views?: unknown } } | null } | null)?.view?.content?.views;
  if (!Array.isArray(views)) return [];
  return views.flatMap((v) => (v && typeof v === 'object' && (v as { report_only?: unknown }).report_only !== true && typeof (v as { title?: unknown }).title === 'string' && (v as { title: string }).title.trim() ? [(v as { title: string }).title.trim()] : []));
}

/** 技能的说明文件：打开技能先看它，别的文件（references/ 下的细则、脚本）从它链过去或在上面选 */
export const SKILL_MAIN = 'SKILL.md';
/** 技能自己的页面（/market/skill/<标识>，?file= 是在看哪份文件）：标识只在地址里，不写在页面的字上。上一版的「技能市场」总表（/skills）属主 2026-11-14 定了删掉 */
export const skillHref = (slug: string, file = SKILL_MAIN): string => `/market/skill/${encodeURIComponent(slug)}${file === SKILL_MAIN ? '' : `?file=${encodeURIComponent(file)}`}`;
/** 技能列表里按标识找一条（没有单条的读接口，从 /api/skills 里找）；应答是数组或 { items } 都认 */
const skillRows = (body: unknown): SkillRow[] => {
  const list = Array.isArray(body) ? body : (body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items) ? (body as { items: unknown[] }).items : []);
  return (list as SkillRow[]).filter((k) => !!k && typeof k === 'object');
};
export const skillOf = (body: unknown, slug: string): SkillRow | null => skillRows(body).find((k) => k.slug === slug) ?? null;
export const skillSlugs = (body: unknown): string[] => skillRows(body).map((k) => k.slug);
/** 一个技能的一个版本（GET /api/skills/:slug/versions 的一行，只取页面用到的；摘要 digest、快照路径这类内部的东西不取） */
export type SkillVersion = { version: number; changelog: string; breaking: boolean; active: boolean; files: number; bytes: number; reviewer: string; at: string };
export function skillVersionsOf(body: unknown): SkillVersion[] {
  const list = body && typeof body === 'object' && Array.isArray((body as { versions?: unknown }).versions) ? (body as { versions: unknown[] }).versions : [];
  return list.flatMap((v): SkillVersion[] => {
    if (!v || typeof v !== 'object') return [];
    const x = v as Record<string, unknown>;
    if (typeof x.version !== 'number') return [];
    return [{ version: x.version, changelog: typeof x.changelog === 'string' ? x.changelog.trim() : '', breaking: x.breaking === true || x.breaking === 1, active: x.active === true,
      files: typeof x.file_count === 'number' ? x.file_count : 0, bytes: typeof x.total_bytes === 'number' ? x.total_bytes : 0, reviewer: reviewerLabel(x.reviewed_by), at: typeof x.created_at === 'string' ? x.created_at : '' }];
  }).sort((a, b) => b.version - a.version);
}
/** 版本请求的提示不能只看列表长度：读失败和未登记是两回事。 */
export function skillVersionHistory(status: number, body: unknown): { versions: SkillVersion[]; message: string | null } {
  if (status < 200 || status >= 300) return { versions: [], message: '读不到版本记录，稍后再试。' };
  const versions = skillVersionsOf(body);
  return { versions, message: versions.length === 0 ? '还没有登记版本（旧版技能）' : null };
}
/** 技能的一个文件（GET /api/skills/:slug/file）。text 是 null：不是文字，或者太大，页面上不显示 */
export type SkillFile = { path: string; text: string | null; files: string[] };
export function skillFileOf(status: number, body: unknown): SkillFile | null {
  const x = (status === 200 && body && typeof body === 'object' ? body : {}) as { path?: unknown; content?: unknown; files?: unknown };
  if (typeof x.path !== 'string') return null;
  const files = Array.isArray(x.files) ? x.files.flatMap((f: { path?: unknown } | null) => (typeof f?.path === 'string' ? [f.path] : [])) : [];
  // 开头两行 --- 之间是给程序读的名字和说明，页面上面已经写了
  return { path: x.path, text: typeof x.content === 'string' ? x.content.replace(/^\uFEFF?---\r?\n(?=[\w-]+\s*:)[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '') : null, files };
}
/** 技能的短名字：去掉来源前缀（agents:wm-data-views → wm-data-views） */
const skillShort = (slug: string): string => slug.slice(slug.lastIndexOf(':') + 1);
/** 正文里的链接去哪：外面的网址原样给；相对路径按正在看的文件算，落在这个技能里（files 里要有）或者并排放着的另一个技能里（known 里要有，同一个来源）给页面地址；
 *  别的（页内锚点、指不到的文件、mailto 之类）给 null，照字显示，不留点了没反应的链接 */
export function skillLink(href: string, at: { slug: string; path: string; files: readonly string[]; known: readonly string[] }): { to: string } | { out: string } | null {
  if (!href || href.startsWith('#')) return null;
  const base = 'http://skill.invalid';
  try {
    const u = new URL(href, `${base}/${[skillShort(at.slug), ...at.path.split('/')].map(encodeURIComponent).join('/')}`);
    if (u.origin !== base) return /^https?:$/.test(u.protocol) ? { out: u.href } : null;
    const [short, ...rest] = u.pathname.slice(1).split('/').map(decodeURIComponent);
    const path = rest.join('/');
    if (short === skillShort(at.slug)) return at.files.includes(path) ? { to: skillHref(at.slug, path) } : null;
    const other = at.slug.slice(0, at.slug.lastIndexOf(':') + 1) + short;
    return path && at.known.includes(other) ? { to: skillHref(other, path) } : null;
  } catch { return null; }
}
/** 谁审的：写的是名字就写名字；像内部标识（带冒号的 user:…、cli:… 这类）就不写 */
export function reviewerLabel(v: unknown): string {
  const t = typeof v === 'string' ? v.trim() : '';
  return !t || /[:/@]/.test(t) ? '' : t;
}
/** 大小：KB / MB，一位小数 */
export function sizeLabel(bytes: number): string {
  if (!(bytes > 0)) return '';
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(0.1, bytes / 1024).toFixed(1)} KB`;
}
/** 技能页读不到时怎么说 */
export function skillProblem(status: number): { kind: 'gone' | 'login' | 'denied' | 'error'; text: string } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 404) return { kind: 'gone', text: '没有这个技能，可能已经下架了。' };
  if (status === 401) return { kind: 'login', text: '请先登录，登录后才能看这个技能。' };
  if (status === 403) return { kind: 'denied', text: '你的账号现在不能查看技能。' };
  return { kind: 'error', text: '读不到这个技能，稍后再试。' };
}
