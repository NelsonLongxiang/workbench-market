/**
 * 验收一次性票据（#1582）：外部托管应用里一次点击，以本人身份提交单张或多张验收结论。
 *
 * 和 dataset-drop-tickets.ts / dataset-retire-tickets.ts 同一套做法：
 * - 票本身就是凭据：随机 32 字节（base64url）；这里只存它的 sha256，编号 ref（at-<8 位十六进制>）给审计，日志不出现票；
 * - 票绑一件事：台（slug + 登记时刻）、视图版本、kind（decide / request）和每一项的轮次号、指纹、结论与理由，以及签票人；
 *   托管应用换项、换台、换 kind 拿同一张票来兑都对不上；
 * - 有效期 5 分钟，只能用一次：take() 里同步删，并发重放拿不到第二次；
 * - 每个签票人最多同时 10 张，全局 500 张，满了拒绝（不挤掉别人的）；
 * - 只在内存里，重启全部作废；没有定时器，过期的在每次发票时顺手清掉。
 *
 * 兑付只有一条路：托管应用服务端 POST …/accept-redeem { ticket }。认票时逐项再核签票人此刻的权限、
 * 轮次状态和指纹，写入人记签票本人，不记应用会话。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, withImmediateTx } from './db.ts';

export type AcceptKind = 'decide' | 'request';
export type AcceptDecision = 'pass' | 'return';
export interface AcceptTicketItem { round: number; fingerprint: string; decision?: AcceptDecision; reason?: string }
export interface AcceptTicketBinding {
  bench: string;
  benchCreatedAt: number;
  view: string;
  version: number;
  kind: AcceptKind;
  items: AcceptTicketItem[];
}
export interface AcceptTicketIssue extends AcceptTicketBinding {
  /** 签票人（站内主体标识）：认票时逐项再核权限，写入记在这个人名下 */
  issuedBy: string;
}
interface Stored extends AcceptTicketIssue { ref: string; expiresAt: number }

export const ACCEPT_TICKET_TTL_MS = 5 * 60_000;
export const ACCEPT_TICKET_PER_ACTOR = 10;
export const ACCEPT_TICKET_GLOBAL = 500;
/** 票的写法：base64url 的 32 字节。别的形状一律当不存在 */
export const ACCEPT_TICKET_RE = /^[A-Za-z0-9_-]{43}$/;

const store = new Map<string, Stored>();
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const sweep = (now: number): void => { for (const [k, v] of store) if (v.expiresAt <= now) store.delete(k); };
const sameItem = (a: AcceptTicketItem, b: AcceptTicketItem): boolean =>
  a.round === b.round && a.fingerprint === b.fingerprint && a.decision === b.decision && (a.reason ?? '') === (b.reason ?? '');

export function issueAcceptTicket(b: AcceptTicketIssue, now = Date.now()): { ticket: string; ref: string; expires_at: number } | null {
  sweep(now);
  let mine = 0;
  for (const t of store.values()) if (t.issuedBy === b.issuedBy) mine++;
  if (store.size >= ACCEPT_TICKET_GLOBAL || mine >= ACCEPT_TICKET_PER_ACTOR) return null;
  const ticket = randomBytes(32).toString('base64url'), ref = 'at-' + randomBytes(4).toString('hex');
  store.set(sha(ticket), { ...b, items: b.items.map((i) => ({ ...i })), ref, expiresAt: now + ACCEPT_TICKET_TTL_MS });
  return { ticket, ref, expires_at: now + ACCEPT_TICKET_TTL_MS };
}

/**
 * 用票：对上就删掉并返回整张票；对不上（没有、过期、绑定不同）返回 null。
 * 绑定不同的票不会被删——拿错票不能烧掉别人的票。
 */
export function takeAcceptTicket(ticket: unknown, b: { bench: string; benchCreatedAt: number; view: string; version: number; kind: AcceptKind; items: AcceptTicketItem[] }, now = Date.now()): Stored | null {
  if (typeof ticket !== 'string' || !ACCEPT_TICKET_RE.test(ticket)) return null;
  sweep(now);
  const key = sha(ticket), t = store.get(key);
  if (!t) return null;
  const sameText = (['bench', 'view', 'kind'] as const).every(k => {
    const x = Buffer.from(String(t[k])), y = Buffer.from(String(b[k]));
    return x.length === y.length && timingSafeEqual(x, y);
  });
  if (!sameText || t.benchCreatedAt !== b.benchCreatedAt || t.version !== b.version) return null;
  if (t.items.length !== b.items.length || !t.items.every((item, i) => sameItem(item, b.items[i]))) return null;
  store.delete(key);
  return t;
}
/** 只查不烧：路由先用它确认票在、绑定一致，再决定要不要往下走 */
export function peekAcceptTicket(ticket: unknown, now = Date.now()): Stored | null {
  if (typeof ticket !== 'string' || !ACCEPT_TICKET_RE.test(ticket)) return null;
  sweep(now);
  return store.get(sha(ticket)) ?? null;
}
export const acceptTicketCount = (): number => store.size;
// ─── 开关 ───
/** 启动时读一次 WM_ACCEPT_TICKETS：没设或空是 off；只接受 on / off，别的值抛错（装配方拒绝启动） */
export function acceptTicketsOn(raw: string | undefined): boolean {
  const v = (raw ?? '').trim();
  if (v === '' || v === 'off') return false;
  if (v === 'on') return true;
  throw new Error(`WM_ACCEPT_TICKETS 只接受 on 或 off（缺省 off），现在是 ${JSON.stringify(v)}`);
}

// ─── 写入规则 ───
export type RoundState = 'submitted' | 'pending' | 'passed' | 'returned';
export const ACCEPT_ITEM_MAX = 200;
const FP_RE = /^[A-Za-z0-9_-]{8,128}$/;
const REASON_MAX = 2000;

export type AcceptWriteError = { code: 'invalid' | 'conflict' | 'forbidden'; message: string };
/** 一项写不进去的原因（逐项返回，不整单拒） */

/** 请求体的形状与写法；写法不对整单拒（400），不进逐项 */
export function parseAcceptItems(body: unknown, kind: AcceptKind): AcceptTicketItem[] {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  if (!b) throw new AcceptError('invalid', '请求体要是对象');
  if (b.kind !== kind) throw new AcceptError('invalid', `kind 须为 ${kind}`);
  const items = b.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > ACCEPT_ITEM_MAX) throw new AcceptError('invalid', `items 须为 1～${ACCEPT_ITEM_MAX} 项`);
  const seen = new Set<number>();
  return items.map((raw, i) => {
    const it = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    if (!it) throw new AcceptError('invalid', `items[${i}] 要是对象`);
    if (typeof it.round !== 'number' || !Number.isSafeInteger(it.round) || it.round <= 0) throw new AcceptError('invalid', `items[${i}].round 须为正整数`);
    if (seen.has(it.round)) throw new AcceptError('invalid', `items[${i}].round 重复`);
    seen.add(it.round);
    if (typeof it.fingerprint !== 'string' || !FP_RE.test(it.fingerprint)) throw new AcceptError('invalid', `items[${i}].fingerprint 写法不对`);
    const decision = it.decision;
    if (kind === 'decide') {
      if (decision !== 'pass' && decision !== 'return') throw new AcceptError('invalid', `items[${i}].decision 须为 pass 或 return`);
      if (it.reason !== undefined && (typeof it.reason !== 'string' || it.reason.length > REASON_MAX)) throw new AcceptError('invalid', `items[${i}].reason 写法不对`);
      // 「退回」必须填原因：签票时就拒，不给「签出来、认票时才失败」的票
      if (decision === 'return' && !(typeof it.reason === 'string' && it.reason.trim())) throw new AcceptError('invalid', `items[${i}].reason 退回必须填原因`);
    } else {
      if (decision !== undefined) throw new AcceptError('invalid', `items[${i}].decision 只在 decide 时给`);
      if (typeof it.reason !== 'string' || !it.reason.trim() || it.reason.length > REASON_MAX) throw new AcceptError('invalid', `items[${i}].reason 须为非空文字`);
    }
    return { round: it.round, fingerprint: it.fingerprint, ...(kind === 'decide' ? { decision } : {}), ...(it.reason !== undefined ? { reason: it.reason as string } : {}) };
  });
}

export class AcceptError extends Error {
  readonly code: 'invalid' | 'conflict' | 'forbidden' | 'not_found';
  constructor(code: AcceptError['code'], message: string) { super(message); this.code = code; }
}
const HTTP: Record<AcceptError['code'], number> = { invalid: 400, conflict: 409, forbidden: 403, not_found: 404 };
export const acceptErrorHttp = (code: AcceptError['code']): number => HTTP[code];

/** 认票那一轮签票时请求体里的 view / version 的写法 */
export function parseViewRef(view: unknown, version: unknown): { view: string; version: number } {
  if (typeof view !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(view)) throw new AcceptError('invalid', 'view 写法不对');
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version <= 0) throw new AcceptError('invalid', 'version 须为正整数');
  return { view, version };
}

// ─── 库上的读写（主库的 accept_rounds / accept_records）───
export type RoundRow = { round: number; bench: string; view: string; fingerprint: string; state: RoundState; submitted_by: string; submitted_at: number; submit_reason: string };
export type AcceptDb = {
  getRound(round: number): Promise<RoundRow | null>;
  /** 认票写入：在事务里逐项判、逐项写；返回每项结果 */
  apply(ticket: { issuedBy: string; bench: string; kind: AcceptKind; items: AcceptTicketItem[] }, now: number, may: (principal: string) => boolean): Promise<{ round: number; ok: boolean; at?: number; error?: AcceptItemError }[]>;
};// ─── 主库读写（server/src/db.ts 的 accept_rounds / accept_records）───

const insertRound = db.prepare(`INSERT INTO accept_rounds (round, bench, view, fingerprint, state, submitted_by, submitted_at, submit_reason)
  VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`);
const selectRound = db.prepare('SELECT round, bench, view, fingerprint, state, submitted_by, submitted_at, submit_reason FROM accept_rounds WHERE round = ?');
const selectRecord = db.prepare('SELECT round FROM accept_records WHERE round = ?');
const insertRecord = db.prepare("INSERT INTO accept_records (round, decision, reason, decided_by, decided_at) VALUES (?, ?, ?, ?, ?)");
const reopenRound = db.prepare("UPDATE accept_rounds SET state = 'pending', fingerprint = ?, submitted_by = ?, submitted_at = ?, submit_reason = ? WHERE round = ? AND state = 'returned'");

/** 回跳白名单（WM_ACCEPT_RETURN_ORIGINS，逗号分隔的 origin，缺省空）：return 只认这里的来源，防开放重定向 */
export function acceptReturnOrigins(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? '').split(',')) {
    const v = part.trim();
    if (!v) continue;
    let origin: string;
    try { origin = new URL(v).origin; } catch { throw new Error(`WM_ACCEPT_RETURN_ORIGINS 里的 ${JSON.stringify(v)} 不是合法的 origin`); }
    if (origin === 'null' || !/^https?:\/\//.test(v)) throw new Error(`WM_ACCEPT_RETURN_ORIGINS 只收 http(s) 的 origin，现在是 ${JSON.stringify(v)}`);
    if (!out.includes(origin)) out.push(origin);
  }
  return out;
}

/** 供路由和 e2e 查一轮（只读） */
export function readAcceptRound(round: number): RoundRow | null {
  const r = selectRound.get(round);
  return r ? r as unknown as RoundRow : null;
}

/**
 * 认票写入。在一个 BEGIN IMMEDIATE 事务里逐项判、逐项写，所以同一轮并发认票只有一个进得来（另一个进事务时已看到结论）：
 *  - kind=request：只写 accept_rounds——没有的轮次新建，状态就是「待验」（pending）；退回的轮次按新指纹回到 pending（新开一轮重提）。不碰 accept_records；
 *  - kind=decide：只写 accept_records（主键轮次号）并把这轮标成 passed / returned；只对 pending 的轮次，已结的拒。
 * may：签票人此刻还有没有这个动作的权限（签票后被撤权的整单拒，一项不写）。
 */
export function applyAcceptTicket(
  t: { issuedBy: string; bench: string; view: string; kind: AcceptKind; items: AcceptTicketItem[] },
  now: number,
  may: (principal: string) => boolean,
): { round: number; ok: boolean; at?: number; error?: AcceptItemError }[] {
  if (!may(t.issuedBy)) return t.items.map((item) => ({ round: item.round, ok: false, error: 'forbidden' as const }));
  const one = (item: AcceptTicketItem): AcceptItemError | null => {
    const row = selectRound.get(item.round) as unknown as RoundRow | undefined;
    if (row && (row.bench !== t.bench || row.view !== t.view)) return 'bench_mismatch';
    if (t.kind === 'request') {
      if (!row) {
        insertRound.run(item.round, t.bench, t.view, item.fingerprint, t.issuedBy, now, item.reason ?? '');
        return null;
      }
      if (row.state !== 'returned') return 'already_pending';
      if (row.fingerprint === item.fingerprint) return 'fingerprint_mismatch';
      reopenRound.run(item.fingerprint, t.issuedBy, now, item.reason ?? '', item.round);
      return null;
    }
    if (!row) return 'round_not_found';
    if (row.state === 'passed' || row.state === 'returned' || selectRecord.get(item.round)) return 'already_decided';
    if (row.state === 'submitted') return 'already_pending';
    if (row.fingerprint !== item.fingerprint) return 'fingerprint_mismatch';
    if (item.decision === 'return' && !(item.reason ?? '').trim()) return 'return_reason_required';
    insertRecord.run(item.round, item.decision!, item.reason ?? '', t.issuedBy, now);
    db.prepare(`UPDATE accept_rounds SET state = ? WHERE round = ?`).run(item.decision === 'pass' ? 'passed' : 'returned', item.round);
    return null;
  };
  return withImmediateTx(() => t.items.map((item) => {
    const err = one(item);
    return err ? { round: item.round, ok: false, error: err } : { round: item.round, ok: true, at: now };
  }));
}