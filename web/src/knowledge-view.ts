/** 经验库（照产品化原型 3fbfd0b 的 #/knowledge）的纯函数：四类条目叫什么、各是什么；读接口（#717，GET /api/knowledge、/api/knowledge/:key）的应答怎么读、怎么说。
 *  条目按这里的类别显示（类别名、图标、颜色同一处）。不引别的文件：scripts/knowledge-ui-unit.mjs 用 Node 直接加载。 */

export type KnowledgeKind = 'claim' | 'kb' | 'skill' | 'verify';

/** tone：图标底色用哪一档（antd 的 success / info / purple） */
export const KNOWLEDGE_KINDS: { key: KnowledgeKind; label: string; meaning: string; tone: 'success' | 'info' | 'purple' }[] = [
  { key: 'claim', label: '依据', meaning: '有原始记录、复核过的结论', tone: 'success' },
  { key: 'kb', label: '经验', meaning: '你拍过板的取舍，AI 员工以后照着办，不再问你', tone: 'info' },
  { key: 'skill', label: '方法', meaning: '反复用到的做法，整理成公司的标准方法', tone: 'purple' },
  { key: 'verify', label: '检查', meaning: '数据规范的检查结果，结果封存不改', tone: 'success' },
];

/** 页面顶上那一句（照原型） */
export const KNOWLEDGE_INTRO = '公司越用越聪明：你拍过板的取舍会记下来，下次 AI 员工照着办、不再问你；反复用到的做法会整理成公司的标准方法。';

/** 一条都没有时的说法：只说现在没有、以后从哪里来 */
export const KNOWLEDGE_EMPTY = '经验库里还没有内容。以后从事项里沉淀下来的东西会按这四类出现在这里：';

/** 类别的名字：认不出的类别不露代号，写「其他」 */
export function kindLabel(kind: unknown): string {
  return KNOWLEDGE_KINDS.find((k) => k.key === kind)?.label ?? '其他';
}

/** 列表里的一条（#717）。key 是不透明的编号，只用在地址里，不写在页面的字上 */
/** decided_by_name：经验（kb）是谁拍的板（#745，经市场记下的才有名字，别的是 null） */
export type KnowledgeItem = { key: string; kind: KnowledgeKind | string; title: string; summary: string; status: string | null; tags: string[]; created: string; updated: string; scope_label: string; decided_by_name: string | null };
export type KnowledgeSource = 'ok' | 'not_ready' | 'degraded' | 'not_connected';
export type KnowledgeEvidence = { quote: string; note: string; stance: string; created: string; source: { title: string; url: string | null } | null };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** 一条的形状核一遍：key、标题是文字才要；别的缺了给空。tags 只留文字 */
export function asItem(v: unknown): KnowledgeItem | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  if (!str(x.key) || !str(x.title)) return null;
  return { key: str(x.key), kind: str(x.kind), title: str(x.title), summary: str(x.summary), status: typeof x.status === 'string' && x.status ? x.status : null,
    tags: Array.isArray(x.tags) ? x.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '') : [], created: str(x.created), updated: str(x.updated), scope_label: str(x.scope_label), decided_by_name: typeof x.decided_by_name === 'string' && x.decided_by_name.trim() ? x.decided_by_name.trim() : null };
}
/** 旧应答缺计数时可以显示已收到的条目。 */
export function asList(body: unknown) {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const items = Array.isArray(b.items) ? b.items.map(asItem).filter((x): x is KnowledgeItem => x !== null) : [];
  const source: KnowledgeSource = b.source === 'not_ready' || b.source === 'degraded' || b.source === 'not_connected' ? b.source : 'ok';
  const counts = countsOf(items);
  const reported = b.counts;
  if (reported && typeof reported === 'object') {
    const values = reported as Record<string, unknown>;
    const keys = Object.keys(counts) as KnowledgeTab[];
    if (keys.every((k) => typeof values[k] === 'number' && Number.isSafeInteger(values[k]) && (values[k] as number) >= 0)) {
      for (const k of keys) counts[k] = values[k] as number;
    }
  }
  const offset = typeof b.offset === 'number' && Number.isSafeInteger(b.offset) && b.offset >= 0 ? b.offset : 0;
  return { items, source, counts, offset, previousCursor: str(b.previous_cursor) || null, nextCursor: str(b.next_cursor) || null };
}

/** 状态怎么说：依据是仲裁结果，检查是总结论；认不出的不显示（不露代号） */
const STATUS: Record<string, { text: string; tone: 'success' | 'error' | 'warning' | 'default' }> = {
  supported: { text: '有依据支持', tone: 'success' }, refuted: { text: '被推翻了', tone: 'error' }, contested: { text: '有争议', tone: 'warning' }, open: { text: '还没定', tone: 'default' },
  PASS: { text: '通过', tone: 'success' }, FAIL: { text: '没通过', tone: 'error' }, 'NEEDS-MATERIAL': { text: '缺材料', tone: 'warning' }, ERROR: { text: '没查成', tone: 'warning' },
};
export function statusOf(status: string | null | undefined): { text: string; tone: 'success' | 'error' | 'warning' | 'default' } | null {
  return status ? STATUS[status] ?? null : null;
}
/** 依据的一条原文是支持还是反驳 */
export const stanceLabel = (s: unknown): string => (s === 'supports' ? '支持' : s === 'refutes' ? '反驳' : '');

/** 地址里的类别：?k=claim 这类；认不出、没写的当全部 */
export type KnowledgeTab = KnowledgeKind | 'all';
export function tabFromQuery(q: string | null): KnowledgeTab {
  return KNOWLEDGE_KINDS.some((k) => k.key === q) ? q as KnowledgeKind : 'all';
}
/** 各类有几条（全部也算上） */
export function countsOf(items: KnowledgeItem[]): Record<KnowledgeTab, number> {
  const c = { all: items.length, claim: 0, kb: 0, skill: 0, verify: 0 } as Record<KnowledgeTab, number>;
  for (const x of items) if (x.kind in c && x.kind !== 'all') c[x.kind as KnowledgeKind]++;
  return c;
}
export const itemsOf = (items: KnowledgeItem[], tab: KnowledgeTab): KnowledgeItem[] => (tab === 'all' ? items : items.filter((x) => x.kind === tab));

/** 读不到时怎么说（列表、详情共用）：401 请先登录；403 是管理口令或跨站；详情的 404 一律「没有这一条」；503 暂时读不到；别的读不到。不露代号 */
export const KNOWLEDGE_FORBIDDEN = '经验库是业务内容，请用自己的账号登录。';
export function problemOf(status: number, where: 'list' | 'detail'): { text: string; retry: boolean } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return { text: '请先登录。', retry: false };
  if (status === 403) return { text: KNOWLEDGE_FORBIDDEN, retry: false };
  if (status === 404 && where === 'detail') return { text: '没有这一条。', retry: false };
  if (where === 'list' && (status === 400 || status === 409)) return { text: '分页已更新，请回到第一页。', retry: false };
  if (status === 503) return { text: '经验库暂时读不到，稍后再试。', retry: true };
  if (status === 0) return { text: '连不上服务器，稍后再试。', retry: true };
  return { text: '读不到经验库，稍后再试。', retry: true };
}
/** 来源的说法：没接上（这个实例没接经验库的来源）——中性地说未接入，不当成出错；还没同步成过——整页说「还在准备」；最近一轮没同步上——列表照常，轻提示 */
export const SOURCE_NOT_CONNECTED = '经验库未接入。接上以后，从事项里沉淀下来的东西会按这四类出现在这里：';
export const SOURCE_NOT_READY = '经验库还在准备，过一会儿再来看。';
export const SOURCE_DEGRADED = '经验库最近一次没更新上，这里的内容可能不是最新的。';
/** 某一类空着时 */
export const emptyKindText = (tab: KnowledgeTab): string => (tab === 'all' ? KNOWLEDGE_EMPTY : `「${kindLabel(tab)}」这一类还没有内容。`);
/** 依据原文的出处链接：只认 http / https，别的不做成链接 */
export const safeUrl = (u: unknown): string | null => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);

/** 「项目 → 领域」对照（#729，GET/PUT /api/knowledge/project-depts，只有管理层和属主看得到、改得了；原来对的是部门，属主 2026-12-21 清退部门后改选领域）。
 *  经验库里有项目、没给范围的条目，按这张表当那个领域的领域级；对不上领域的只给管理层看。
 *  领域的标识只当下拉的值、在 PUT 里回传，不写在页面的字上；项目名照 ygl-trees 原样显示。 */
export type SuggestedDepartment = { id: string; name: string; reason: string };
export type ProjectDept = {
  project: string;
  department: { id: string; name: string } | null;
  department_missing: boolean;
  items: number;
  updated_at: number | null;
  suggested_department?: SuggestedDepartment | null;
};
export type ProjectDeptLog = { project: string; old_department: string | null; old_department_name: string | null; new_department: string | null; new_department_name: string | null; by_name: string | null; at: number };
export type ProjectDepts = { projects: ProjectDept[]; log: ProjectDeptLog[]; departments: { id: string; name: string }[] };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const nameOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const deptOf = (v: unknown): { id: string; name: string } | null => {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  return typeof d.id === 'string' && d.id && typeof d.name === 'string' ? { id: d.id, name: d.name } : null;
};
const suggestedDeptOf = (v: unknown): SuggestedDepartment | null => {
  const d = deptOf(v);
  if (!d) return null;
  const r = (v as Record<string, unknown>).reason;
  return { ...d, reason: typeof r === 'string' && r.trim() ? r.trim() : '按项目名称与性质建议' };
};
/** 应答整形：形状不对的行丢掉，不让页面在非数组上崩 */
export function asProjectDepts(body: unknown): ProjectDepts {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const projects = (Array.isArray(b.projects) ? b.projects : []).flatMap((v): ProjectDept[] => {
    if (!v || typeof v !== 'object') return [];
    const x = v as Record<string, unknown>;
    if (typeof x.project !== 'string' || !x.project) return [];
    const suggested = suggestedDeptOf(x.suggested_department);
    return [{
      project: x.project,
      department: deptOf(x.department),
      department_missing: x.department_missing === true,
      items: Math.max(0, num(x.items) ?? 0),
      updated_at: num(x.updated_at),
      ...(suggested ? { suggested_department: suggested } : {}),
    }];
  });
  const log = (Array.isArray(b.log) ? b.log : []).flatMap((v): ProjectDeptLog[] => {
    if (!v || typeof v !== 'object') return [];
    const x = v as Record<string, unknown>;
    if (typeof x.project !== 'string' || num(x.at) === null) return [];
    return [{ project: x.project, old_department: nameOrNull(x.old_department), old_department_name: nameOrNull(x.old_department_name), new_department: nameOrNull(x.new_department), new_department_name: nameOrNull(x.new_department_name), by_name: nameOrNull(x.by_name), at: num(x.at)! }];
  });
  const departments = (Array.isArray(b.departments) ? b.departments : []).map(deptOf).filter((d): d is { id: string; name: string } => d !== null);
  return { projects, log, departments };
}
/** 这个项目现在归谁看：对到领域写领域名；对到的领域撤了、不在了提示重设；没对写只给管理层。
 *  部门清退（属主 2026-12-21）后选的是领域，应答字段名沿用 department */
export const NO_DEPT = '不对应领域（只给管理层看）';
export function projectDeptText(p: Pick<ProjectDept, 'department' | 'department_missing'>): { text: string; warn: boolean } {
  if (p.department_missing) return { text: '领域已撤或不在，请重设', warn: true };
  if (p.department) return { text: p.department.name, warn: false };
  return { text: NO_DEPT, warn: false };
}
/** 改动记录的一句：谁把哪个项目从哪个领域改到哪个领域。名字查不到时不露标识：人写「一位同事」，领域写「一个已不在的领域」；没对写「不对应领域」 */
const logDept = (id: string | null, name: string | null): string => (id === null ? '不对应领域' : name ? `「${name}」` : '一个已不在的领域');
export function projectDeptLogLine(l: ProjectDeptLog): string {
  return `${l.by_name ?? '一位同事'}把「${l.project}」从${logDept(l.old_department, l.old_department_name)}改成${logDept(l.new_department, l.new_department_name)}`;
}
/** 改没改成：401 请先登录；403 没有这个权限；404 选的领域撤了或不在了；400 别的不对；断网、别的稍后再试。不露代号 */
export function projectDeptSaveError(status: number, body: unknown): string {
  const code = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
  if (status === 401) return '请先登录。';
  if (status === 403) return '只有管理层和属主能改这张表。';
  if (status === 404 || code === 'department_missing') return '选的领域撤了或不在了，刷新一下再选。';
  if (status === 400) return '这一项改不了，刷新一下再试。';
  if (status === 0) return '连不上服务器，没改成，稍后再试。';
  return '没改成，稍后再试。';
}
/** 打开这张表读不到时怎么说 */
export function projectDeptsProblem(status: number): { text: string; retry: boolean } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return { text: '请先登录。', retry: false };
  if (status === 403) return { text: '项目对应哪个领域决定谁能看哪些经验，只有管理层和属主能看、能改这张表。', retry: false };
  if (status === 0) return { text: '连不上服务器，稍后再试。', retry: true };
  return { text: '读不到这张表，稍后再试。', retry: true };
}

// ---------- #1222 评审过程项目归并 + 建议领域（原「建议部门」） ----------

const REVIEW_PROJECT_RE = /^review-[a-z0-9._-]+$/i;
const DEPT_SUFFIX_RE = /(部门|部|中心|团队|小组|组)$/;
const FRONTEND_DEPT_RULES: readonly { projectRe: RegExp; deptRe: RegExp; reason: string }[] = [
  { projectRe: /^review-/i, deptRe: /研发|技术|开发|工程|产研|信息|dev|tech|eng|rd|it|qa|质量|品控/i, reason: '评审过程项目，建议归属研发或技术领域' },
  { projectRe: /(^|[-_./])(qa|qc|test|quality|audit|check)([-_./]|$)/i, deptRe: /品控|质量|测试|质检|审核|qa|qc/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(ops|sre|deploy|patrol|monitor|infra)([-_./]|$)/i, deptRe: /运维|基础架构|技术|研发|ops|sre/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(buy|purchase|procure|supply|vendor|stock|warehouse)([-_./]|$)/i, deptRe: /采购|供应|仓储|物流|buy|purchase|supply/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(fin|finance|cost|price|pricing|budget|tax|acct|accounting|invoice|billing)([-_./]|$)/i, deptRe: /财务|成本|核算|结算|fin|finance/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(sales|crm|biz|commerce|order|customer|client|marketing|growth|brand)([-_./]|$)/i, deptRe: /销售|商务|营销|市场|客服|运营|sales|crm|marketing/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(product|design|ux|ui|pm|proto)([-_./]|$)/i, deptRe: /产品|设计|产研|product|design/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(hr|admin|people|recruit|office|legal|contract|policy)([-_./]|$)/i, deptRe: /人事|人力|行政|法务|综合|hr|admin|legal/i, reason: '按项目名称与性质建议' },
  { projectRe: /(^|[-_./])(dev|tech|eng|code|repo|api|cli|sdk|mcp|a2a|tree|trees|workbench|market|prompt|bot|agent|platform|web|server|app|tool|system|data|ai|llm|sync|verify|spec|skill)([-_./]|$)/i, deptRe: /研发|技术|开发|工程|产研|信息|dev|tech|eng|rd|it/i, reason: '按项目名称与性质建议' },
];

/** 判断是否为按版本/提交/议题命名的评审过程项目（如 review-0.105.0、review-66d10ab、review-issue-3） */
export function isReviewProcessProject(project: string): boolean {
  return REVIEW_PROJECT_RE.test(project.trim());
}

/** 前端侧兜底建议领域（服务端未带 suggested_department 时使用；不露标识） */
export function suggestDepartmentForProject(
  project: string,
  departments: readonly { id: string; name: string }[],
): SuggestedDepartment | null {
  if (departments.length === 0) return null;
  const lower = project.trim().toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9\u4e00-\u9fff]+/).filter((t) => t.length >= 2));
  for (const d of departments) {
    const nameLower = d.name.trim().toLowerCase();
    const stem = nameLower.replace(DEPT_SUFFIX_RE, '');
    const idLower = d.id.toLowerCase();
    const idParts = idLower.split('-').filter((p) => p.length >= 2 && p !== 'dept' && p !== 'syn');
    if (
      (nameLower.length >= 2 && lower.includes(nameLower)) ||
      (stem.length >= 2 && lower.includes(stem)) ||
      tokens.has(idLower) ||
      idParts.some((p) => tokens.has(p))
    ) {
      return { id: d.id, name: d.name, reason: '项目名与该领域名称相关' };
    }
  }
  for (const rule of FRONTEND_DEPT_RULES) {
    if (!rule.projectRe.test(project)) continue;
    const hit = departments.find((d) => rule.deptRe.test(`${d.name} ${d.id}`));
    if (hit) return { id: hit.id, name: hit.name, reason: rule.reason };
  }
  if (departments.length === 1) {
    return { id: departments[0].id, name: departments[0].name, reason: '当前仅有一个可选领域' };
  }
  return null;
}

/** 取一个项目的有效建议领域：优先服务端建议（确认领域仍在可选里），否则走前端规则 */
export function effectiveSuggestion(
  p: ProjectDept,
  departments: readonly { id: string; name: string }[],
): SuggestedDepartment | null {
  if (p.department && !p.department_missing) return null;
  const validIds = new Set(departments.map((d) => d.id));
  if (p.suggested_department && validIds.has(p.suggested_department.id)) return p.suggested_department;
  return suggestDepartmentForProject(p.project, departments);
}

export type ProjectDeptGroupRow =
  | {
    kind: 'formal';
    key: string;
    project: string;
    primary: ProjectDept;
    children: ProjectDept[];
    totalItems: number;
    department: { id: string; name: string } | null;
    department_missing: boolean;
    mixed: boolean;
    mappedCount: number;
    updated_at: number | null;
    suggested_department: SuggestedDepartment | null;
  }
  | {
    kind: 'review-group';
    key: '__review_group__';
    project: string;
    children: ProjectDept[];
    totalItems: number;
    department: { id: string; name: string } | null;
    department_missing: boolean;
    mixed: boolean;
    mappedCount: number;
    updated_at: number | null;
    suggested_department: SuggestedDepartment | null;
  };

function majoritySuggestion(
  members: readonly ProjectDept[],
  departments: readonly { id: string; name: string }[],
  fallbackProject: string,
): SuggestedDepartment | null {
  const counts = new Map<string, { n: number; sug: SuggestedDepartment }>();
  for (const m of members) {
    const sug = effectiveSuggestion(m, departments);
    if (!sug) continue;
    const cur = counts.get(sug.id);
    if (cur) cur.n++;
    else counts.set(sug.id, { n: 1, sug });
  }
  if (counts.size > 0) {
    const ranked = [...counts.values()].sort((a, b) => b.n - a.n || (a.sug.id < b.sug.id ? -1 : 1));
    return ranked[0].sug;
  }
  return suggestDepartmentForProject(fallbackProject, departments);
}

function summarizeGroupState(members: readonly ProjectDept[]): {
  department: { id: string; name: string } | null;
  department_missing: boolean;
  mixed: boolean;
  mappedCount: number;
  updated_at: number | null;
  totalItems: number;
} {
  let totalItems = 0;
  let mappedCount = 0;
  let anyMissing = false;
  let maxUpdated: number | null = null;
  const distinctIds = new Set<string>();
  let sampleDept: { id: string; name: string } | null = null;
  for (const m of members) {
    totalItems += m.items;
    if (m.department_missing) anyMissing = true;
    if (m.department && !m.department_missing) {
      mappedCount++;
      distinctIds.add(m.department.id);
      sampleDept = m.department;
    } else {
      distinctIds.add('');
    }
    if (m.updated_at !== null && (maxUpdated === null || m.updated_at > maxUpdated)) maxUpdated = m.updated_at;
  }
  const uniform = distinctIds.size === 1;
  return {
    department: uniform && mappedCount === members.length ? sampleDept : null,
    department_missing: anyMissing && mappedCount === 0,
    mixed: !uniform,
    mappedCount,
    updated_at: maxUpdated,
    totalItems,
  };
}

/**
 * 将项目列表归并：
 * 1) 属于某个正式项目的 review-<正式项目>* 合并到该正式项目行下；
 * 2) 其余按版本/提交/议题命名的 review-* 过程项目折叠为一行「评审过程项目」，避免淹没正式项目；
 * 3) 没有 review-* 项目时，行序与内容与原表完全一致。
 */
export function groupProjectDepts(
  projects: readonly ProjectDept[],
  departments: readonly { id: string; name: string }[],
): ProjectDeptGroupRow[] {
  const formal: ProjectDept[] = [];
  const reviews: ProjectDept[] = [];
  for (const p of projects) {
    if (isReviewProcessProject(p.project)) reviews.push(p);
    else formal.push(p);
  }

  // 最长正式项目名优先匹配 review-<formal> 或 review-<formal>-*
  const formalByLen = [...formal].sort((a, b) => b.project.length - a.project.length);
  const attached = new Map<string, ProjectDept[]>();
  const standaloneReviews: ProjectDept[] = [];
  for (const r of reviews) {
    const rest = r.project.slice('review-'.length).toLowerCase();
    const owner = formalByLen.find((f) => {
      const fl = f.project.toLowerCase();
      return rest === fl || rest.startsWith(`${fl}-`) || rest.startsWith(`${fl}_`);
    });
    if (owner) {
      const arr = attached.get(owner.project) ?? [];
      arr.push(r);
      attached.set(owner.project, arr);
    } else {
      standaloneReviews.push(r);
    }
  }

  const rows: ProjectDeptGroupRow[] = formal.map((p) => {
    const children = attached.get(p.project) ?? [];
    if (children.length === 0) {
      return {
        kind: 'formal',
        key: p.project,
        project: p.project,
        primary: p,
        children: [],
        totalItems: p.items,
        department: p.department,
        department_missing: p.department_missing,
        mixed: false,
        mappedCount: p.department && !p.department_missing ? 1 : 0,
        updated_at: p.updated_at,
        suggested_department: effectiveSuggestion(p, departments),
      };
    }
    const members = [p, ...children];
    const st = summarizeGroupState(members);
    const sug = st.department && !st.mixed
      ? null
      : (p.department && !p.department_missing
        ? { id: p.department.id, name: p.department.name, reason: '与所属正式项目保持一致' }
        : effectiveSuggestion(p, departments) ?? majoritySuggestion(children, departments, p.project));
    return {
      kind: 'formal',
      key: p.project,
      project: p.project,
      primary: p,
      children,
      ...st,
      suggested_department: sug,
    };
  });

  if (standaloneReviews.length > 0) {
    const st = summarizeGroupState(standaloneReviews);
    const sug = st.department && !st.mixed
      ? null
      : majoritySuggestion(standaloneReviews, departments, 'review-process');
    rows.push({
      kind: 'review-group',
      key: '__review_group__',
      project: '评审过程项目',
      children: standaloneReviews,
      ...st,
      suggested_department: sug,
    });
  }
  return rows;
}

/** 汇总项目与未对应领域的数量，供页头通俗提示使用 */
export function projectDeptsSummary(projects: readonly ProjectDept[]): {
  total: number;
  formalCount: number;
  reviewCount: number;
  unmappedCount: number;
} {
  let reviewCount = 0;
  let unmappedCount = 0;
  for (const p of projects) {
    if (isReviewProcessProject(p.project)) reviewCount++;
    if (!p.department || p.department_missing) unmappedCount++;
  }
  return { total: projects.length, formalCount: projects.length - reviewCount, reviewCount, unmappedCount };
}
