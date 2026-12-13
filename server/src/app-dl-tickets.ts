/**
 * 自产台单文件下载票（#266 §3.2「下载票据」，页面侧）。
 *
 * 与 `download-tickets.ts`（MCP 附件短时下载票）是两件事，刻意不复用：
 * - MCP 那张票给「取件工具」（shell 里的 curl）用，取件口是 `/api/mcp-rest/downloads/<票>`，
 *   绑的是**会话**（sessionId/session），会话没了票就废；
 * - 这张票给**浏览器**用：页面把它拼进 `GET /api/apps/<s>/files/<id>?dl=<票>`，
 *   下载是浏览器自己发的请求，未必带得上页面会话（新标签页、`<img>`、另存为），所以票里不带会话，
 *   只绑「哪个台、哪份文件、票能用几次」——能不能用由读守卫在用票时再判一次台与文件是否还对得上。
 *
 * 语义（照 §3.2 的三条硬要求）：
 * - **绑单个文件**：slug + 台编号 + 建台时刻 + 文件编号，四样全对上才算。拿去下别的文件、别的台、
 *   或台被删了重建，一律不认（返回 null）。
 * - **不做一次性**：浏览器下载会断点续传、重试，`<img>` 也会重复请求。所以给一个**有限次数**
 *   （缺省 20 次，上限 50）：够一轮 Range/重试，用尽后这张票就没用了（「用尽」是这次落地补的
 *   第四个语义，设计稿 §3.2 只写了「10 分钟 + 绑定」，没写次数——见下）。
 * - **过期即拒**：10 分钟（`APP_DL_TICKET_TTL_MS`）。
 *
 * 为什么补「次数」：设计稿说「如果属主要求一次性，第 3 阶段可以加一张消费表」。这张表就是最小形态的
 * 消费表——不用落库，只在内存里数。没有它，一张泄漏的票在 10 分钟内可以无限次拉同一个文件；
 * 有了它，泄漏面变成「最多 20 次、且只对那一份文件」。
 *
 * 存法照 `download-tickets.ts`：只存票的 sha256，原文只签发时返回一次；编号 ref（`dl-<8 位十六进制>`）
 * 不保密，给审计和排障用。只在内存里，重启全部作废；没有定时器，过期的在每次发票时顺手清掉。
 */
import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from './errors.ts';

export interface AppDlTicketBinding {
  /** 台 slug（URL 里那一段） */
  slug: string;
  /** 台在 apps 表里的编号：同名台删了重建就变了 */
  appId: number;
  /** 建台时刻：同上 */
  appCreatedAt: string;
  /** 只对这一份文件有效 */
  fileId: number;
}

interface Stored extends AppDlTicketBinding {
  ref: string;
  maxUses: number;
  uses: number;
  issuedAt: number;
  expiresAt: number;
}

/** 10 分钟：设计稿 §3.2 的取值（页面要能先拿到链接、用户再点下载） */
export const APP_DL_TICKET_TTL_MS = 10 * 60_000;
export const APP_DL_TICKET_USES_DEFAULT = 20;
export const APP_DL_TICKET_USES_MAX = 50;
export const APP_DL_TICKETS_MAX = 2000;
/** 票的写法：base64url 的 32 字节（43 个字符）。别的形状一律当不存在 */
export const APP_DL_TICKET_RE = /^[A-Za-z0-9_-]{43}$/;
/** 编号写法 */
export const APP_DL_TICKET_REF_RE = /^dl-[0-9a-f]{8}$/;

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

export class AppDlTickets {
  private readonly byHash = new Map<string, Stored>();
  private readonly now: () => number;
  constructor(now: () => number = () => Date.now()) { this.now = now; }

  /** 发一张票；返回原文（只这一次给出）、编号和过期时刻。次数不合法按 400，票太多按 503 */
  issue(b: AppDlTicketBinding & { maxUses?: number }): { ticket: string; ref: string; expiresAt: number } {
    this.sweep();
    const maxUses = b.maxUses === undefined ? APP_DL_TICKET_USES_DEFAULT : b.maxUses;
    if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > APP_DL_TICKET_USES_MAX) {
      throw new HttpError(400, `max_uses 是 1 到 ${APP_DL_TICKET_USES_MAX} 的整数`);
    }
    if (this.byHash.size >= APP_DL_TICKETS_MAX) throw new HttpError(503, '下载票发得太多，稍后再试');
    const ticket = randomBytes(32).toString('base64url');
    const ref = 'dl-' + randomBytes(4).toString('hex');
    const issuedAt = this.now();
    const expiresAt = issuedAt + APP_DL_TICKET_TTL_MS;
    this.byHash.set(hashOf(ticket), { ...b, maxUses, ref, uses: 0, issuedAt, expiresAt });
    return { ticket, ref, expiresAt };
  }

  /** 登录门只预校验。下载路由随后重新验票并扣次。 */
  canTake(token: unknown, b: AppDlTicketBinding): boolean {
    return this.match(token, b, false) !== null;
  }

  private match(token: unknown, b: AppDlTicketBinding, pruneExpired: boolean): { key: string; t: Stored } | null {
    if (typeof token !== 'string' || !APP_DL_TICKET_RE.test(token)) return null;
    const key = hashOf(token);
    const t = this.byHash.get(key);
    if (!t) return null;
    if (this.now() >= t.expiresAt) {
      if (pruneExpired) this.byHash.delete(key);
      return null;
    }
    if (t.slug !== b.slug || t.appId !== b.appId || t.appCreatedAt !== b.appCreatedAt || t.fileId !== b.fileId) return null;
    return { key, t };
  }

  /**
   * 验票并扣一次：形状不对、没有、过期、用尽、绑定对不上都是 null。
   * 绑定对不上时**不扣也不删**——拿错票不能烧掉别人的票（同 `download-tickets` 的口径）。
   * 这一步是同步的：同一线程里并发请求各扣各的，不会超出次数。
   */
  take(token: unknown, b: AppDlTicketBinding): { ref: string; uses: number; maxUses: number } | null {
    const matched = this.match(token, b, true);
    if (!matched) return null;
    const { key, t } = matched;
    t.uses += 1;
    if (t.uses >= t.maxUses) this.byHash.delete(key);
    return { ref: t.ref, uses: t.uses, maxUses: t.maxUses };
  }

  /** 作废这一张（用票时发现台或文件已经不对了）：后面再来的也拿不到 */
  drop(token: unknown): void {
    if (typeof token === 'string' && APP_DL_TICKET_RE.test(token)) this.byHash.delete(hashOf(token));
  }

  /** 还没用完、没过期的张数（自检和测试用） */
  outstanding(): number { this.sweep(); return this.byHash.size; }

  private sweep(): void {
    const now = this.now();
    for (const [k, v] of this.byHash) if (now >= v.expiresAt) this.byHash.delete(k);
  }
}
