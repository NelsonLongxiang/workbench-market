/**
 * 数据集删除的一次性确认票（#1439 §2，评审 7532136559 方案 1）。
 *
 * 为什么不是「复述行数」：行数在 dataset_list、dataset_query 里都查得到，
 * 持有 dataset_drop 授予的会话读完就能自己填——那道门拦的是「不知道行数」，不是「没有属主同意」。
 * 所以确认不在调用方手里，而在能签发这张票的地方：登录后的市场页（POST …/datasets/:name/drop/precheck）。
 *
 * 与 dataset-retire-tickets.ts（#1015 退役/恢复）同一套做法，这里多绑一个「签发时有多少行」：
 * - 票本身就是凭据：随机 32 字节（base64url）；这里只存它的 sha256，编号 ref（dt-<8 位十六进制>）给审计，日志不出现票；
 * - 票绑一件事：台（slug + 登记时刻，同名台删建后对不上）、数据集、签发那一刻的行数、当时的整套上下文摘要
 *   （身份/修订/状态/视图与报告绑定修订），以及签发人（审计用）。用票时约束项变了都对不上，回冲突要求重新确认；
 * - 有效期 5 分钟，只能用一次：take() 里同步删，并发重放拿不到第二次；
 * - 每个签发人最多同时 10 张，全局 500 张，满了拒绝（不挤掉别人的）；
 * - 只在内存里，重启全部作废；没有定时器，过期的在每次发票时顺手清掉。
 *
 * 兑付的两条路（为什么 operator 参数是可选的）：
 * - 市场页 / REST：调用方是登录主体，必须就是签发人本人（operator 传 actor，对不上不给兑）；
 * - MCP：会话没有站内主体身份，凭票兑付（票只有属主能从页面拿到），但把签发人编号记进审计与变更记录。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface DropTicketBinding {
  bench: string;
  benchCreatedAt: number;
  dataset: string;
  /** 签发那一刻数据集有多少行：删的时候行数变了票就对不上 */
  rows: number;
  /** 签发那一刻的上下文摘要（datasetFence 的 canonical）：身份、修订、状态、视图与报告绑定修订 */
  contextSha256: string;
}
export interface DropTicketIssue extends DropTicketBinding {
  /** 签发人（站内主体标识）：审计与「页面/REST 只能本人兑付」用 */
  issuedBy: string;
}
interface Stored extends DropTicketIssue { ref: string; expiresAt: number }

export const DROP_TICKET_TTL_MS = 5 * 60_000;
export const DROP_TICKET_PER_ACTOR = 10;
export const DROP_TICKET_GLOBAL = 500;
/** 票的写法：base64url 的 32 字节。别的形状一律当不存在 */
export const DROP_TICKET_RE = /^[A-Za-z0-9_-]{43}$/;

const store = new Map<string, Stored>();
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const sweep = (now: number): void => { for (const [k, v] of store) if (v.expiresAt <= now) store.delete(k); };

export function issueDropTicket(b: DropTicketIssue, now = Date.now()): { ticket: string; ref: string; expires_at: number } | null {
  sweep(now);
  let mine = 0;
  for (const t of store.values()) if (t.issuedBy === b.issuedBy) mine++;
  if (store.size >= DROP_TICKET_GLOBAL || mine >= DROP_TICKET_PER_ACTOR) return null;
  const ticket = randomBytes(32).toString('base64url'), ref = 'dt-' + randomBytes(4).toString('hex');
  store.set(sha(ticket), { ...b, ref, expiresAt: now + DROP_TICKET_TTL_MS });
  return { ticket, ref, expires_at: now + DROP_TICKET_TTL_MS };
}

/**
 * 用票：对上就删掉并返回 { ref, issuedBy }；对不上（没有、过期、绑定不同）返回 null。
 * 绑定不同的票不会被删——拿错票不能烧掉别人的票。
 * operator 给了就要求是签发人本人（页面/REST 用）；不给则不核身份（MCP 会话没有站内主体，凭票兑付）。
 */
export function takeDropTicket(ticket: unknown, b: DropTicketBinding, operator?: string, now = Date.now()): { ref: string; issuedBy: string } | null {
  if (typeof ticket !== 'string' || !DROP_TICKET_RE.test(ticket)) return null;
  sweep(now);
  const key = sha(ticket), t = store.get(key);
  if (!t) return null;
  const sameText = (['bench', 'dataset', 'contextSha256'] as const).every(k => {
    const x = Buffer.from(String(t[k])), y = Buffer.from(String(b[k]));
    return x.length === y.length && timingSafeEqual(x, y);
  });
  if (!sameText || t.benchCreatedAt !== b.benchCreatedAt || t.rows !== b.rows) return null;
  if (operator !== undefined && t.issuedBy !== operator) return null;
  store.delete(key);
  return { ref: t.ref, issuedBy: t.issuedBy };
}
export const dropTicketCount = (): number => store.size;
