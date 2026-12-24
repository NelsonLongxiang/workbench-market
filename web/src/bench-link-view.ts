/** #1086 数据视图台和主页卡片的对应：卡片地址指向本站台页面时怎么说、卡片的健康状态怎么显示、「对应卡片」的结果怎么说。
 *  纯函数，不碰 React、不碰网络，Node 直接加载做单测。 */

/** 服务端记「待对应」时 last_error 的前缀（server/src/services/bench-card-health.ts 同一个） */
export const PENDING_LINK_PREFIX = '待对应：';

/** 卡片地址是不是本站的 /use/<台>（同源或相对地址）；是就回 <台> 的引用，不是回 null */
export function benchUseRef(url: unknown, origin: string): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const s = url.trim();
  let u: URL;
  try { u = new URL(s, origin || 'http://relative.invalid'); } catch { return null; }
  const relative = s.startsWith('/') && !s.startsWith('//');
  if (!relative && u.origin !== origin) return null;
  const m = /^\/use\/([^/?#]+)(?:\/|$)/.exec(u.pathname);
  if (!m) return null;
  try { return decodeURIComponent(m[1]).trim() || null; } catch { return null; }
}

export type CardHealthKey = 'up' | 'down' | 'unknown' | 'pending' | 'unchecked';

/** 周期健康巡检是否处于关闭状态（#1220）：与服务端 armPatrol 同口径，间隔小于 10 秒（含 0）即视为关闭；读不到设置时返回 false */
export function isPatrolOff(settings: unknown): boolean {
  if (!settings || typeof settings !== 'object') return false;
  const raw = (settings as { health_interval_seconds?: unknown }).health_interval_seconds;
  if (raw === undefined || raw === null || raw === '') return false;
  const seconds = Number(raw);
  return !Number.isFinite(seconds) || seconds < 10;
}

/** 设置页在周期巡检关闭时的提示文案（#1220）；开启或未读到设置时返回 null */
export function patrolDisabledNotice(settings: unknown): string | null {
  if (!isPatrolOff(settings)) return null;
  return '当前未开启定期巡检，卡片只会显示「巡检已关」和上次检测的时间，不会自动刷新在线状态。如需定时巡检，请将巡检间隔设为 10 秒及以上并保存。';
}

/** 卡片的健康状态：服务端记了「待对应」，或地址是本站 /use/<台> 而且不在线——都是「待对应」，不显示「离线」；
 *  周期巡检关闭时（#1220）不标「在线 / 离线」，统一标「巡检已关」（仍保留「待对应」提示）。 */
export function cardHealthKey(status: unknown, lastError: unknown, url: unknown, origin: string, patrolOff = false): CardHealthKey {
  if (typeof lastError === 'string' && lastError.startsWith(PENDING_LINK_PREFIX)) return 'pending';
  if (status !== 'up' && benchUseRef(url, origin) !== null) return 'pending';
  if (patrolOff) return 'unchecked';
  if (status === 'up') return 'up';
  return status === 'down' ? 'down' : 'unknown';
}

/** /use/<卡片 id> 打开、卡片地址又是本站台页面时的说法：写明下一步（不在这里跳转——入口按卡片 id 判权） */
export function benchUseText(title: string | null): string {
  return `这张卡片的地址是市场里的数据视图台${title ? `「${title}」` : ''}，从这里打不开。请管理层打开台的页面，点右上角「管理」里的「对应卡片」，选这张卡片；对应好以后，从主页点这张卡片就直接进到数据视图页。`;
}

/** 卡片登记的就是本站台页面、台本身这个人也读不到时的说法。服务端对「没有权限」「台不存在」「还没有视图」的应答是一样的
 *  （不透露是哪一种），所以两种可能都说；先给一句能直接转给管理员的话 */
export const BENCH_DENIED_TITLE = '你还打不开这个数据视图台';
export const BENCH_DENIED_TEXT = '多半是还没给你开通查看权限，把下面这句话发给管理员就行。也可能是这个台的视图还没做好。';
export function benchAskText(card: { id: number; name: string }, me: string | null): string {
  return `请给我开通「${card.name.trim() || '未命名'}」的查看权限，台的编号是 ${card.id}${me ? `，我的账号是 ${me}` : ''}。`;
}

/** 「对应卡片」里能选的卡片：启用的、id 是正整数的，按名字排；写成「名字（#id）」 */
export function cardOptions(list: unknown): { value: number; label: string }[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((w): w is { id: number; name: string; enabled?: unknown } => !!w && typeof w === 'object' && Number.isInteger((w as { id?: unknown }).id) && (w as { id: number }).id > 0 && typeof (w as { name?: unknown }).name === 'string' && (w as { enabled?: unknown }).enabled !== false)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id - b.id)
    .map((w) => ({ value: w.id, label: `${w.name.trim() || '未命名'}（#${w.id}）` }));
}

/** 改对应的结果：办成了说变没变；被拒的照服务端写成中文句子的说，代号不露 */
export function linkOutcome(status: number, body: unknown): { kind: 'ok'; changed: boolean } | { kind: 'error'; text: string } {
  const b = body && typeof body === 'object' ? (body as { changed?: unknown; message?: unknown; error?: unknown }) : {};
  if (status >= 200 && status < 300) return { kind: 'ok', changed: b.changed === true };
  for (const v of [b.message, b.error]) if (typeof v === 'string' && v.trim() && /[^\x00-\x7f]/.test(v)) return { kind: 'error', text: v.trim() };
  if (status === 409) return { kind: 'error', text: '这张卡片已经对应了别的视图台；先在那个台上去掉对应，再来这里选。' };
  if (status === 403) return { kind: 'error', text: '只有管理层能改台对应的卡片。' };
  if (status === 404) return { kind: 'error', text: '找不到这个台了，刷新页面看看。' };
  if (status === 0) return { kind: 'error', text: '连不上服务器，检查网络后再试。' };
  return { kind: 'error', text: '没改成，稍后再试。' };
}
