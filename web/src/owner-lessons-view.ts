/** 经验库「我的经验」的纯函数：应答怎么读、分成哪几段、每一条现在算哪一档、那一次选择怎么说。
 *  不引别的文件：scripts/knowledge-ui-unit.mjs 用 Node 直接加载。页面上不写编号和代号。 */

/** 哪一档由服务端定（server/src/services/owner-lessons.ts）；删掉的不算一档，另写几时删的 */
export type LessonStage = 'formal' | 'trial' | 'stopped' | 'away' | 'removed';
export type LessonRole = 'source' | 'same' | 'different';
export interface LessonLink { choice: string; role: LessonRole; matter: string; quote: string; at: string; counted: boolean; question: string; said: string; session: string; chosen: string }
export interface Lesson {
  id: string; stage: LessonStage; applies: string; advice: string; action: string; touches: string; tradeoff: string; how: string; author: string;
  /** 碰到要他本人点的：再怎么转正式，也只把推荐排到前面 */
  asks: boolean;
  agreed: number; needed: number; created: string; formal: string; stopped: string; removed: string; narrower: string; links: LessonLink[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});

function asLink(v: unknown): LessonLink[] {
  const x = obj(v), role = x.role === 'source' || x.role === 'same' || x.role === 'different' ? x.role : null;
  if (!role || !str(x.choice)) return [];
  const picked = Array.isArray(x.picked) ? x.picked.map(str).filter(Boolean) : [], wrote = str(x.wrote);
  return [{ choice: str(x.choice), role, matter: str(x.matter), quote: str(x.quote), at: str(x.at), counted: x.counted === true, question: str(x.question), said: [picked.join('、'), wrote].filter(Boolean).join(' · '), session: str(x.session_name), chosen: str(x.chosen_at) }];
}
function asLesson(v: unknown): Lesson[] {
  const x = obj(v), stage = x.stage === 'formal' || x.stage === 'trial' || x.stage === 'stopped' || x.stage === 'away' ? x.stage : null;
  if (!stage || !str(x.id) || !str(x.applies) || !str(x.advice)) return [];
  const removed = str(x.removed_at);
  return [{ id: str(x.id), stage: removed ? 'removed' : stage, applies: str(x.applies), advice: str(x.advice), action: str(x.action), touches: str(x.touches), tradeoff: str(x.tradeoff), how: removed ? '' : str(x.how), author: str(x.author), asks: x.use !== 'do',
    agreed: num(x.agreed), needed: num(x.needed), created: str(x.created_at), formal: str(x.formal_at), stopped: str(x.stopped_at), removed, narrower: str(x.narrower_of), links: Array.isArray(x.links) ? x.links.flatMap(asLink) : [] }];
}
export const asLessons = (body: unknown): Lesson[] => { const all = obj(body).lessons; return Array.isArray(all) ? all.flatMap(asLesson) : []; };

/** 每一档叫什么、用哪档颜色（index.css 的 .wm-state）、一句话说它现在管不管用 */
export const STAGES: Readonly<Record<LessonStage, { text: string; tone: 'working' | 'unread' | 'broken' | 'plain'; says: string }>> = {
  formal: { text: '正式', tone: 'working', says: '你后来又这样选过，智能体照着做' },
  trial: { text: '试用', tone: 'unread', says: '刚写成，智能体只当参考' },
  stopped: { text: '停用', tone: 'broken', says: '你后来有一次不是这样选的，不再用' },
  away: { text: '收起来了', tone: 'plain', says: '两周没再碰上，先不给智能体看；再碰上会自己回来' },
  removed: { text: '你删掉的', tone: 'plain', says: '不再用，同一类的也不许再写' },
};
export const saysOf = (x: Lesson): string => (x.stage === 'formal' && x.asks ? '你后来又这样选过。碰的是要你本人点的，智能体只把推荐排到前面，仍由你点' : STAGES[x.stage].says);
/** 智能体现在拿它怎么办，两三个字；不在用的没有 */
export const useText = (x: Lesson): string => (x.stage === 'formal' ? (x.asks ? '仍由你点' : '照着做') : x.stage === 'trial' ? '当参考' : '');
/** 两组：在用的（正式的在前）、不在用的 */
export type LessonGroup = 'use' | 'rest';
const GROUPS: Readonly<Record<LessonGroup, readonly LessonStage[]>> = { use: ['formal', 'trial'], rest: ['away', 'stopped', 'removed'] };
export const groupOf = (x: Lesson): LessonGroup => (GROUPS.use.includes(x.stage) ? 'use' : 'rest');
export const inGroup = (all: readonly Lesson[], group: LessonGroup): Lesson[] => GROUPS[group].flatMap((s) => all.filter((x) => x.stage === s));

/** 这一条的地址 */
export const lessonAt = (id: string): string => `/knowledge?k=lessons&lesson=${encodeURIComponent(id)}`;

export const sourcesOf = (x: Lesson): LessonLink[] => x.links.filter((l) => l.role === 'source');
/** 不一样的那一次放最前面：为什么停用先看它 */
const WEIGHT = (l: LessonLink): number => (l.role === 'different' ? 0 : l.counted ? 1 : 2);
export const laterOf = (x: Lesson): LessonLink[] => x.links.filter((l) => l.role !== 'source').sort((a, b) => WEIGHT(a) - WEIGHT(b));
/** 清单上那一行小字：出自几次，后来几次一致；试用的写还差几件 */
export function countText(x: Lesson): string {
  const from = `出自 ${sourcesOf(x).length} 次选择`;
  if (x.stage === 'stopped') return `${from}，后来有一次不一样`;
  if (x.stage === 'trial') return `${from}，${x.agreed ? `后来 ${x.agreed} 件事一致，` : ''}再有 ${Math.max(1, x.needed - x.agreed)} 件一致转正式`;
  return x.agreed ? `${from}，后来 ${x.agreed} 件事一致` : from;
}
/** 后来那一次怎么算的 */
export const roleText = (l: LessonLink): { text: string; tone: 'working' | 'broken' | 'plain' } => (l.role === 'different' ? { text: '不一样', tone: 'broken' } : l.counted ? { text: '一致', tone: 'working' } : { text: '一致，同一件事不另算', tone: 'plain' });

export function lessonsProblem(status: number): { text: string; retry: boolean } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return { text: '请用自己的账号登录后再看。', retry: false };
  if (status === 403) return { text: '这一页只给市场属主本人看。', retry: false };
  if (status === 0) return { text: '连不上服务器，稍后再试。', retry: true };
  return { text: '暂时读不到，稍后再试。', retry: true };
}
