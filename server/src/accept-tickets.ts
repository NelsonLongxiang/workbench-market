/**
 * 验收一次性票据（#1582）。照 dataset-drop-tickets.ts 的做法，给外部托管应用用：
 * 托管应用里一次点击提交单张或多张验收结论，结论要记在「点的人」名下，而不是应用会话。
 *
 * 两段：
 * - 签票：登录后的市场页（POST /api/bench-views/:bench/accept-tickets），同源加登录；签之前先核本人有没有这个动作的权限。
 * - 认票：托管应用服务端（POST /api/bench-views/:bench/accept-redeem）凭票来兑，没有登录；认票时逐项再核签票人此刻的权限。
 *
 * 票的规矩和删除票一样：
 * - 票本身就是凭据：随机 32 字节（base64url），这里只存它的 sha256，编号 ref（at-<8 位十六进制>）给审计，日志不出现票；
 * - 票绑一件事：签票人、台（slug + 登记时刻）、视图版本、kind，以及每一项的内容——换项、改结论、捈权限都对不上；
 * - 有效期 5 分钟，只能用一次：take() 里同步删，并发重放拿不到第二次；
 * - 每个签票人最多同时 10 张，全局 500 张，满了拒绝（不挤掉别人的）；
 * - 只在内存里，重启全部作废；没有定时器，过期的在每次发票时顺手清掉。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type AcceptKind = 'decide' | 'request';
/**
 * 验收结论的取值（白名单，不是写法）：和事项的建立人验收用同一组词（attention-answers.ts 的 CREATOR_ANSWERS = verify / return）。
 * 通过是 verify，退回是 return（退回必须带原因，由路由校验）。别的字符串一律拒：结论不能是「写法合法」就算数
 */
export const ACCEPT_DECISIONS = ['verify', 'return'] as const;
export type AcceptDecision = (typeof ACCEPT_DECISIONS)[number];
export const isAcceptDecision = (v: unknown): v is AcceptDecision => typeof v === 'string' && (ACCEPT_DECISIONS as readonly string[]).includes(v);
/**
 * 一张票上的一项。两种票的项形状不同——提交和结论真正分开：
 *  request（提交待验）：单号、行号、版本、指纹；轮次号由市场发，调用方不传；
 *  decide（下结论）：市场发过的轮次号、指纹、结论（退回带原因）
 */
export type AcceptRequestItem = { subject: string; row: number; version: number; fingerprint: string };
export type AcceptDecideItem = { round: number; fingerprint: string; decision: AcceptDecision; reason?: string };
export type AcceptTicketItem = AcceptRequestItem | AcceptDecideItem;
/** accept_rounds.status 的取值：待验、已结论、被新一轮取代。业务方建 accept_rounds 时列名照此：主键 round（整数）、subject、row、version、fingerprint、status */
export const ACCEPT_ROUND_PENDING = 'pending';
export const ACCEPT_ROUND_DECIDED = 'decided';
export const ACCEPT_ROUND_SUPERSEDED = 'superseded';
export interface AcceptTicketBinding {
  bench: string;
  benchCreatedAt: number;
  view: string;
  version: number;
  kind: AcceptKind;
  items: readonly AcceptTicketItem[];
  /** 托管应用预登记的随机 state（防回跳页打开即签票的 CSRF）：签票应答和回跳都原样带回，由应用核 */
  state?: string;
}
export interface AcceptTicketIssue extends AcceptTicketBinding {
  /** 签票人（站内主体标识）：认票时按他复核权限，写入也记他 */
  issuedBy: string;
}
interface Stored extends AcceptTicketIssue { ref: string; expiresAt: number }

export const ACCEPT_TICKET_TTL_MS = 5 * 60_000;
export const ACCEPT_TICKET_PER_ACTOR = 10;
export const ACCEPT_TICKET_GLOBAL = 500;
/** 票的写法：base64url 的 32 字节。别的形状一律当不存在 */
export const ACCEPT_TICKET_RE = /^[A-Za-z0-9_-]{43}$/;
export const FINGERPRINT_RE = /^[a-f0-9]{64}$/;
const store = new Map<string, Stored>();
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const sweep = (now: number): void => { for (const [k, v] of store) if (v.expiresAt <= now) store.delete(k); };
/** 逐项比较用的规范化串：轮次号、指纹、结论、原因都参与，顺序固定 */
const itemKey = (i: AcceptTicketItem): string => JSON.stringify(['round' in i ? i.round : null, i.fingerprint, 'decision' in i ? i.decision : null, 'reason' in i ? i.reason : null, 'subject' in i ? i.subject : null, 'row' in i ? i.row : null, 'version' in i ? i.version : null]);
export const itemsKey = (items: readonly AcceptTicketItem[]): string => JSON.stringify(items.map(itemKey));

export function issueAcceptTicket(b: AcceptTicketIssue, now = Date.now()): { ticket: string; ref: string; expiresAt: number } | null {
  sweep(now);
  let mine = 0;
  for (const t of store.values()) if (t.issuedBy === b.issuedBy) mine++;
  if (store.size >= ACCEPT_TICKET_GLOBAL || mine >= ACCEPT_TICKET_PER_ACTOR) return null;
  const ticket = randomBytes(32).toString('base64url'), ref = 'at-' + randomBytes(4).toString('hex');
  store.set(sha(ticket), { ...b, items: b.items.map((i) => ({ ...i })), ref, expiresAt: now + ACCEPT_TICKET_TTL_MS });
  return { ticket, ref, expiresAt: now + ACCEPT_TICKET_TTL_MS };
}

/**
 * 认票：对上就删掉并返回票上签发时的全部内容；对不上（没有、过期、绑定不同）返回 null。
 * 绑定不同的票不会被删——拿错票不能烧掉别人的票。
 * 认票的调用方（托管应用服务端）没有站内身份，所以这里不核 operator；权限由调用方按 issuedBy 逐项现查。
 */
export function takeAcceptTicket(ticket: unknown, b: { bench: string; benchCreatedAt: number }, now = Date.now()): (AcceptTicketIssue & { ref: string }) | null {
  if (typeof ticket !== 'string' || !ACCEPT_TICKET_RE.test(ticket)) return null;
  sweep(now);
  const key = sha(ticket), t = store.get(key);
  if (!t) return null;
  // 台由认票的地址决定（URL 里的 :bench）：核台标识和登记时刻；视图版本、kind 和逐项内容都在票里，原样带回归调用方逐项复核
  const x = Buffer.from(String(t.bench)), y = Buffer.from(String(b.bench));
  if (x.length !== y.length || !timingSafeEqual(x, y) || t.benchCreatedAt !== b.benchCreatedAt) return null;
  store.delete(key);
  return { issuedBy: t.issuedBy, bench: t.bench, benchCreatedAt: t.benchCreatedAt, view: t.view, version: t.version, kind: t.kind, items: t.items, ref: t.ref };
}
export const acceptTicketCount = (): number => store.size;
/** 单测用：清空 */
export const resetAcceptTickets = (): void => { store.clear(); };
