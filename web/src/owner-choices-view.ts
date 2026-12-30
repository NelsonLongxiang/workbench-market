/** 经验库「我的选择」纯函数与数据整形（不引其他模块，供单测直接加载）。
 *  所有页面文案均为自然中文，不暴露内部代号或原始编号。 */

export type ChoiceSource = 'session-question' | 'draft-todo' | 'attention';
export type ChoiceAction = 'pick' | 'custom' | 'skip' | 'drop' | 'answer';

export interface ChoiceOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface OwnerChoiceItem {
  id: string;
  source: ChoiceSource;
  category: string;
  category_label: string;
  asker: string;
  session: string | null;
  session_name: string | null;
  harness: string | null;
  harness_label: string | null;
  question: string;
  detail: string;
  options: ChoiceOption[];
  recommended: string | null;
  advice: string;
  selected: string[];
  custom: string;
  action: ChoiceAction;
  action_label: string;
  followed_recommended: boolean | null;
  created_at: string;
  created_at_ms: number;
}

export interface ChoiceSessionFacet {
  session: string;
  label: string;
  harness: string;
  count: number;
}

export interface OwnerChoiceListData {
  items: OwnerChoiceItem[];
  total: number;
  all_count: number;
  sessions: ChoiceSessionFacet[];
  next_cursor: string | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

function asOption(v: unknown): ChoiceOption | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const label = str(o.label).trim();
  if (!label) return null;
  const desc = str(o.description).trim();
  return { label, ...(desc ? { description: desc } : {}), ...(o.recommended === true ? { recommended: true } : {}) };
}

export function asChoiceItem(v: unknown): OwnerChoiceItem | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const id = str(o.id);
  const question = str(o.question).trim();
  if (!id || !question) return null;
  const source: ChoiceSource = o.source === 'session-question' || o.source === 'draft-todo' || o.source === 'attention' ? o.source : 'attention';
  const action: ChoiceAction = o.action === 'pick' || o.action === 'custom' || o.action === 'skip' || o.action === 'drop' || o.action === 'answer' ? o.action : 'answer';
  const options = Array.isArray(o.options) ? o.options.map(asOption).filter((x): x is ChoiceOption => x !== null) : [];
  const selected = Array.isArray(o.selected) ? o.selected.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  const followed = o.followed_recommended === true ? true : o.followed_recommended === false ? false : null;
  return {
    id,
    source,
    category: str(o.category),
    category_label: str(o.category_label) || '其他',
    asker: str(o.asker),
    session: typeof o.session === 'string' && o.session ? o.session : null,
    session_name: typeof o.session_name === 'string' && o.session_name ? o.session_name : null,
    harness: typeof o.harness === 'string' && o.harness ? o.harness : null,
    harness_label: typeof o.harness_label === 'string' && o.harness_label ? o.harness_label : null,
    question,
    detail: str(o.detail),
    options,
    recommended: typeof o.recommended === 'string' && o.recommended.trim() ? o.recommended.trim() : null,
    advice: str(o.advice),
    selected,
    custom: str(o.custom),
    action,
    action_label: str(o.action_label) || '已处理',
    followed_recommended: followed,
    created_at: str(o.created_at),
    created_at_ms: num(o.created_at_ms),
  };
}

export function asChoiceList(body: unknown): OwnerChoiceListData {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const items = Array.isArray(b.items) ? b.items.map(asChoiceItem).filter((x): x is OwnerChoiceItem => x !== null) : [];
  const sessions = Array.isArray(b.sessions)
    ? b.sessions.flatMap((x) => {
      if (!x || typeof x !== 'object') return [];
      const s = x as Record<string, unknown>;
      const session = str(s.session);
      const label = str(s.label).trim();
      if (!session || !label) return [];
      return [{ session, label, harness: str(s.harness), count: num(s.count) }];
    })
    : [];
  return {
    items,
    total: num(b.total),
    all_count: num(b.all_count),
    sessions,
    next_cursor: typeof b.next_cursor === 'string' && b.next_cursor ? b.next_cursor : null,
  };
}

/** 提问方对外显示名：去掉内部身份前缀，不暴露内部代号 */
export function askerDisplay(asker: string): string {
  const s = asker.trim();
  if (!s) return '—';
  return s.replace(/^(?:mcp|user|odoo):/i, '') || '—';
}

/** 会话对外显示名：不暴露原始会话编号 */
export function sessionDisplay(item: Pick<OwnerChoiceItem, 'session' | 'session_name' | 'harness_label' | 'source'>): string {
  if (item.session_name) return item.harness_label ? `${item.session_name}（${item.harness_label}）` : item.session_name;
  if (item.session) return item.harness_label ? `${item.harness_label} 会话` : '未命名会话';
  return item.source === 'attention' ? '关注答复' : '非会话';
}

/** 列表行右侧简洁摘要：他选了什么或怎么处理 */
export function choiceOutcomePreview(item: Pick<OwnerChoiceItem, 'action' | 'selected' | 'custom'>): string {
  if (item.action === 'drop') return '点了不用';
  if (item.action === 'skip') return '跳过，让它自己定';
  if (item.selected.length > 0 && item.custom) return `${item.selected.join('、')} · ${item.custom}`;
  if (item.selected.length > 0) return item.selected.join('、');
  if (item.custom) return item.custom;
  return '已处理';
}

/** 和推荐项的对比标签（跳过、不用、自己写了一句时 followed_recommended 为 null，不挂「和推荐不一样」） */
export function followBadge(followed: boolean | null): { text: string; short: string; tone: 'success' | 'warning' | 'default' } | null {
  if (followed === true) return { text: '和推荐一样', short: '同推荐', tone: 'success' };
  if (followed === false) return { text: '和推荐不一样', short: '与推荐不同', tone: 'warning' };
  return null;
}

/** 详情区「与推荐对比」说明文案（区分无推荐项与跳过/不用/自写未判） */
export function followComparisonText(item: Pick<OwnerChoiceItem, 'followed_recommended' | 'recommended' | 'advice' | 'action' | 'custom'>): string {
  if (item.followed_recommended === true) return '和推荐一样';
  if (item.followed_recommended === false) return '和推荐不一样';
  if (!item.recommended && !item.advice) return '当时没有推荐项';
  if (item.action === 'drop') return '未判（点了不用）';
  if (item.action === 'skip') return '未判（跳过，让它自己定）';
  if (item.custom) return '未判（自己写了内容）';
  return '未判';
}

/** 可读本地时间 */
export function formatChoiceTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function choicesProblem(status: number): { text: string; retry: boolean } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return { text: '请用自己的账号登录后查看我的选择。', retry: false };
  if (status === 403) return { text: '我的选择只给本人登录查看。', retry: false };
  if (status === 0) return { text: '连不上服务器，稍后再试。', retry: true };
  return { text: '暂时读不到我的选择，稍后再试。', retry: true };
}
