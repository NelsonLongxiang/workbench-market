/**
 * 「关注」域（阶段八 8c）：等这个人处理的条目，从各来源汇到一处读。规格见产品化文档 02 附录 8c。
 *
 * 不合并表。每个来源注册一个提供方：给定这次请求（谁在看），列出等他处理的条目。
 *   · 可见性用各来源旧接口现有的守卫：提供方只返回这个人本来就能在旧页面看到的；看不到的不计数。
 *   · 注册是调用方上下文里的一个 effect（和 HTTP 服务注册路由同一个写法）：返回撤销函数；
 *     调用方是插件时，插件卸载自动撤销，它的条目就不再出现。
 *   · 一个提供方出错不拖垮别的：那个来源记成不可用，别的照常返回。
 * 阶段六切换之后，提供方不再自己判，改由统一判定决定能不能答（另排）。
 *
 * 8d「关注」的答：提供方再给一个 answer(这次请求, 条目 id, 答法, 要填的东西)。答复入口只认来源、确认这一条此刻在这个人的
 * 列表里（看不到的，用 deny 回旧入口无权时的那个拒绝），然后调 answer。answer 现在多半是「进程内转给原路由」，
 * 阶段三把处理函数抽出来之后逐个换成直接调用，接口不变。重复答、并发答的语义由这里的记账（once）统一给出。
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import { db } from '../db.ts';
import type { OwnerChoiceService } from './owner-choices.ts';

declare module '@deepseek-ai/cordis' {
  interface Context {
    attention: AttentionService;
  }
}

/** 类别：提问、审核、验收、过目、授权 */
export const CATEGORIES = ['ask', 'review', 'accept', 'glance', 'grant'] as const;
export type Category = typeof CATEGORIES[number];

/** 每条的统一形状 */
/**
 * 条目自带的答复地址（只增）。带了，卡片就照它答；没带，照旧走 POST /api/attention/answer。
 * 给「答复就是来源自己的一条路由」的来源用：卡片直接调那条路由，应答、报错都是它自己的，不用经答复入口再包一层。
 *（答复入口对登录的人放开之后（L20），不带 answer_via 的条目不是管理员也答得了；带了的，两条路是同一处判断。）
 *   method、path：调哪里。path 必须是同源的相对路径、以 /api/ 开头、不带查询串——前端只接受这种，不跟外部地址。
 *   answers：每种答法（和条目的 answers 一一对应）怎么拼请求体——
 *     path  可选：这种答法另调一个地址（一张卡上两种答法是两条路由时用）；不写就用顶层的 path。要求和顶层的一样；
 *     body  固定带的字段；
 *     input 这种答法让人填的字段：键是填写项的名字，to 是它放进请求体的哪个键，required 为真时必填，max 是字数上限，
 *           options 给了就是只能从这几个里选一个（下拉或单选），值照样放进 to 指定的键。
 *           前端的卡片一个答法只画一个填写项（有必填的画必填的那个）；一个答法有两个以上必填项的不会出现在卡片上。
 *   请求体 = { ...body, [to]: 填的值 }。应答就是那条路由自己的应答（不包 result）：2xx 成功；4xx 的正文有 error，多半还有 message，原样显示。
 * 地址背后的路由自己认人、自己判权限；这里只是告诉卡片该调哪里，不代表这个人一定答得成。
 */
export type AnswerVia = {
  method: 'POST' | 'PUT';
  path: string;
  answers: Record<string, { path?: string; body: Record<string, unknown>; input?: Record<string, { to: string; required?: boolean; max?: number; options?: string[] }> }>;
};
/** answer_via 请求体里卡片固定带的标记：来源路由凭它把这次答复记进「关注」的答复账（见 attention-via.ts）。别处直接调接口的不带 */
export const VIA_MARK = 'from_attention';
const ANSWER_VIA_PATH = /^\/api\/[A-Za-z0-9][A-Za-z0-9._~:@/-]{0,300}$/;
/** 拼一个 answer_via：地址不合规（不是 /api/ 开头的同源相对路径、带 ..、带查询串）直接抛错，不交给前端 */
export function answerVia(method: AnswerVia['method'], path: string, answers: AnswerVia['answers']): AnswerVia {
  for (const p of [path, ...Object.values(answers).map((a) => a.path).filter((x): x is string => x !== undefined)]) {
    if (typeof p !== 'string' || !ANSWER_VIA_PATH.test(p) || /(^|\/)\.\.?(\/|$)/.test(p) || p.includes('//')) throw new Error(`attention：answer_via 的地址不合规：${String(p).slice(0, 80)}`);
  }
  return { method, path, answers };
}

export type AttentionItem = {
  source: string;
  source_id: string;
  category: Category;
  title: string;
  /** 谁在等（发起这件事的人或席位） */
  waiting_for: string;
  /** 从什么时候开始等（来源里的时间，SQLite UTC「YYYY-MM-DD HH:MM:SS」或 ISO） */
  since: string;
  /** 可选的答法（8d 的答复入口按这些分发） */
  answers: string[];
  object: string;
  phase: string;
  /** 原件所在的站内页面路径；市场里没有对应页面的是 null（这时要么条目自带 answer_via 当场办，要么在 title 里写清去哪办） */
  link: string | null;
  /** 审核卡片当场办所需的最少内容（变更申请：要动什么、从第几版到第几版、谁为什么申请、删除连带几个版本几个文件、不可恢复） */
  detail?: Record<string, unknown>;
  /** 条目自带的答复地址：带了就照它答，见 AnswerVia */
  answer_via?: AnswerVia;
  /** 统一待办条目是哪一类：task（任务中心任务）、sop-run（SOP 执行）、ygl、a2a、other。前端据此不把它们放进「等你审核」 */
  kind?: string;
  /** 和事项挂钩的条目（work-items、seat-asks）：事项是从哪个驾驶舱安排的（只增）。没有就是 null；别的来源没有这个字段 */
  cockpit_id?: number | null;
  /** 是不是轮到看的这个人（只增）：事项的验收、席位的提问轮到建立人；过目放行轮到有放行权限的人（和事项详情的 turn 同一个函数）。
   *  别的来源本来就只给负责的人看，一律为真。为假就是「你能代办的别人的事」 */
  mine?: boolean;
  /** 事项和席位提问条目上的建立人（只增）：主体和显示名，没有显示名是 null；建立人空着是 null */
  creator?: { principal: string; display_name: string | null } | null;
};

/**
 * 提供方。list 返回 null 表示这个人在这个来源的旧接口上看不到任何东西（守卫没过）：不报错、不计数。
 * 返回数组时，就是这个人在旧接口上能看到的、等他处理的条目。
 */
export type AttentionChoiceMeta = {
  asker?: string;
  options?: string[];
  custom?: string;
  /** 凡是助理、代办、令牌替本人办的，标记后一律不记入「我的选择」 */
  delegated?: 'assistant' | 'token' | 'delegate';
};

export type AttentionProvider<R = unknown> = {
  source: string;
  label: string;
  /** req 是这次请求（谁在看）。领域服务不认 HTTP 框架，这里不定它的类型，提供方自己知道 */
  list: (req: R) => Promise<AttentionList | null> | AttentionList | null;
  /** 这个来源的条目是「卡住的事」：没有当场的答法、不算进角标，汇总里单独数（counts.stuck_count） */
  stuck?: boolean;
  /** 答一条。返回来源给的状态码和正文（转给原路由的，就是原路由的应答，原样）。不提供就是这个来源没有答法。
   *  title：这一条在这个人清单里写着的标题，跟着记进账（「我处理过的」用）；答过的再答一次时没有 */
  answer?: (req: R, sourceId: string, answer: string, input: Record<string, unknown>, title?: string, choiceMeta?: AttentionChoiceMeta) => Promise<AnswerOutcome>;
  /** 这个人在这个来源看不到任何东西时，旧入口会怎么拒（状态码和正文）。不提供就回 403 */
  deny?: (req: R) => Promise<AnswerOutcome> | AnswerOutcome;
  /** 记账用的键：缺省就是条目 id。同一个 id 先后可能是不同的待决（席位在同一个投递上又问了一次）时，键要能分开它们 */
  key?: (sourceId: string) => string | Promise<string>;
};

export type AnswerOutcome = { status: number; body: unknown; duplicate?: boolean };
/**
 * 提供方给的条目：一个数组；或者条目有上限时，给出来的那几条和这个人一共有几条（total ≥ items.length）。
 * 数不出一共几条、只知道超了上限的，给 more: true（来源的 sources 里带 more，前端说一句「还有更多」）
 */
export type AttentionList = AttentionItem[] | { items: AttentionItem[]; total: number; more?: boolean; degraded?: true };
/** 提供方给的条目（两种形状统一成数组） */
export const itemsOf = (l: AttentionList | null): AttentionItem[] | null => (l === null ? null : Array.isArray(l) ? l : l.items);

/** 答复占位的期限：转给原路由一次用不了这么久；过了还没收尾的就是卡死或被杀了 */
export const PENDING_TTL_SECONDS = 120;

/** more：这个来源超过了一次能列的上限，后面还有没列出来的（只在为真时出现） */
export type AttentionSourceMeta = { label: string; visible: boolean; count: number; more?: true; error?: string };
export type AttentionView = {
  items: AttentionItem[];
  /** stuck_count：「卡住的事」这个人一共有几件（各卡住来源的总数，含超出上限没给出来的）。和角标分开，前端在总结句里另说一句 */
  counts: { total: number; by_category: Record<Category, number>; by_source: Record<string, number>; stuck_count: number };
  sources: Record<string, AttentionSourceMeta>;
};

export class AttentionService extends Service {
  private readonly providers = new Map<string, AttentionProvider<never>>();

  constructor(ctx: Context) {
    super(ctx, 'attention');
    // 上次运行时答到一半就退出（占了位、没来得及记结果或删掉）：这些占位不会再有人收尾，启动时清掉，那几条可以再答
    const stale = db.prepare("DELETE FROM attention_answers WHERE state = 'pending'").run();
    if (Number(stale.changes) > 0) console.log(`[attention] 启动时清掉 ${stale.changes} 条上次没答完的占位`);
  }

  /** 注册一个来源的提供方。同名的来源只能有一个。挂在调用方的作用域上，返回撤销函数。 */
  provide<R>(provider: AttentionProvider<R>): () => void {
    const revoke = this.ctx.effect(() => {
      if (this.providers.has(provider.source)) throw new Error(`attention：来源 ${provider.source} 已经有提供方了`);
      this.providers.set(provider.source, provider as AttentionProvider<never>);
      return () => { if (this.providers.get(provider.source) === (provider as AttentionProvider<never>)) this.providers.delete(provider.source); };
    }, `ctx.attention.provide(${provider.source})`);
    return () => { void revoke(); };
  }

  sources(): string[] {
    return [...this.providers.keys()];
  }

  provider<R>(source: string): AttentionProvider<R> | undefined {
    return this.providers.get(source) as AttentionProvider<R> | undefined;
  }

  /** 某个条目按「条目 id@序号」分轮记过的账里，序号最大的那一个键（答完、不在清单里之后，重复答靠它认出是哪一轮）；没有返回 null */
  latestKey(source: string, base: string): string | null {
    const rows = db.prepare("SELECT source_id FROM attention_answers WHERE source = ? AND source_id LIKE ? ESCAPE '\\'")
      .all(source, `${base.replace(/[\\%_]/g, '\\$&')}@%`) as { source_id: string }[];
    let best: { n: number; key: string } | null = null;
    for (const r of rows) {
      const n = Number(r.source_id.slice(base.length + 1));
      if (Number.isInteger(n) && (!best || n > best.n)) best = { n, key: r.source_id };
    }
    return best?.key ?? null;
  }

  /**
   * 这个人用这种答法答成过这一条（答完它就不在列表里了，重复答时用它认出来）。键里带答的人和答法：
   * 别人答的、换了答法的都不算，入口对它们回「没有这一条」，和这一条从没存在过一样
   */
  /**
   * 这个人（bys：他在答复账上可能的几种写法）最近 hours 小时内答成过的这一条（2xx）：那一轮的键、答法和当时的标题；没有为 null。
   * 账上的键可能带「:那一轮」「@出现序号」的后缀（见 attention-answers.ts 的 keyOf），按前缀认，取最近的一次
   */
  answeredRecently(source: string, sourceId: string, bys: readonly string[], hours: number): { key: string; answer: string; title: string } | null {
    if (!bys.length || !sourceId) return null;
    const marks = bys.map(() => '?').join(', ');
    const row = db.prepare(`SELECT source_id AS key, answer, title FROM attention_answers
      WHERE source = ? AND state = 'done' AND status BETWEEN 200 AND 299 AND answered_by IN (${marks})
        AND (source_id = ? OR substr(source_id, 1, ?) IN (? || ':', ? || '@'))
        AND at >= datetime('now', ?)
      ORDER BY at DESC LIMIT 1`).get(source, ...bys, sourceId, sourceId.length + 1, sourceId, sourceId, `-${Math.max(1, Math.floor(hours))} hours`) as { key: string; answer: string; title: string } | undefined;
    return row ?? null;
  }

  /** 这个人（bys 里任一写法）最近 hours 小时内答成过的全部条目（2xx），新的在前，最多 limit 条：来源、那一轮的键、答法、什么时候（SQLite 时刻，UTC）、当时的标题（没记过是空串） */
  answersBy(bys: readonly string[], hours: number, limit = 200): { source: string; key: string; answer: string; at: string; title: string }[] {
    if (!bys.length) return [];
    const marks = bys.map(() => '?').join(', ');
    return db.prepare(`SELECT source, source_id AS key, answer, at, title FROM attention_answers
      WHERE state = 'done' AND status BETWEEN 200 AND 299 AND answered_by IN (${marks}) AND at >= datetime('now', ?)
      ORDER BY at DESC, source, source_id LIMIT ?`).all(...bys, `-${Math.max(1, Math.floor(hours))} hours`, limit) as { source: string; key: string; answer: string; at: string; title: string }[];
  }

  answered(source: string, sourceId: string, by: string, answer: string): boolean {
    return Boolean(db.prepare("SELECT 1 FROM attention_answers WHERE source = ? AND source_id = ? AND state = 'done' AND answered_by = ? AND answer = ?").get(source, sourceId, by, answer));
  }

  /**
   * 来源自己的路由已经答成了（「关注」卡片经 answer_via 直接调的，见 attention-via.ts）：补记一行已答的账。
   * 这一条已经有账（经答复入口答过、或者重复调）的不动；只在原动作成功之后调，记不上由调用方告警，不回滚原动作
   */
  recordAnswered(source: string, sourceId: string, answer: string, by: string, status: number, body: unknown, title = '', choiceMeta?: AttentionChoiceMeta): void {
    const info = db.prepare("INSERT OR IGNORE INTO attention_answers (source, source_id, answer, state, status, body, answered_by, title) VALUES (?, ?, ?, 'done', ?, ?, ?, ?)")
      .run(source, sourceId, answer, status, JSON.stringify(body ?? null), by, title);
    if (status >= 200 && status < 300 && Number(info.changes) > 0) {
      (this.ctx.get('ownerChoices') as OwnerChoiceService | undefined)?.recordAttention({
        source,
        sourceId,
        answer,
        answeredBy: by,
        title,
        asker: choiceMeta?.asker,
        options: choiceMeta?.options,
        custom: choiceMeta?.custom,
        delegated: choiceMeta?.delegated,
        atMs: Date.now(),
      });
    }
  }

  /**
   * 记账着答一次：
   *   · 同一个人用同一种答法答成过：返回第一次的应答（duplicate），不再生效；
   *   · 别人答成过、或换了答法：409，不带上一次的应答（调用方已经判过权，这里只是不把别人的结果给他）；
   *   · 正有人在答：409，告诉他已在处理（并发的两个人，一个生效、另一个被告知）；
   *   · 否则先占住这一条，再 run；成功（2xx）记下应答，失败删掉占位、原样返回失败（不吞），可以再答。
   * title 跟着占位一起写：办完的那一行不能再改
   */
  async once(source: string, sourceId: string, answer: string, by: string, run: () => Promise<AnswerOutcome>, title = '', choiceMeta?: AttentionChoiceMeta): Promise<AnswerOutcome> {
    // 占位有期限：超过 PENDING_TTL_SECONDS 还没收尾的（进程在答的途中卡死、或被杀了），当它不存在
    db.prepare(`DELETE FROM attention_answers WHERE source = ? AND source_id = ? AND state = 'pending' AND at < datetime('now', '-${PENDING_TTL_SECONDS} seconds')`).run(source, sourceId);
    type Row = { state: string; status: number; body: string; answer: string; answered_by: string };
    const prior = () => db.prepare('SELECT state, status, body, answer, answered_by FROM attention_answers WHERE source = ? AND source_id = ?').get(source, sourceId) as Row | undefined;
    const seen = (row: Row): AnswerOutcome => row.state !== 'done'
      ? { status: 409, body: { error: 'attention_answer_in_progress', message: '这一条正在被别人处理' } }
      : row.answered_by === by && row.answer === answer
        ? { status: row.status, body: JSON.parse(row.body || 'null'), duplicate: true }
        : { status: 409, body: { error: 'attention_already_answered', message: '这一条已经处理过了' } };
    const before = prior();
    if (before) return seen(before);
    const claimed = db.prepare("INSERT OR IGNORE INTO attention_answers (source, source_id, answer, state, answered_by, title) VALUES (?, ?, ?, 'pending', ?, ?)").run(source, sourceId, answer, by, title);
    if (Number(claimed.changes) === 0) return seen(prior()!);
    let out: AnswerOutcome;
    try { out = await run(); } catch (e) { db.prepare("DELETE FROM attention_answers WHERE source = ? AND source_id = ? AND state = 'pending'").run(source, sourceId); throw e; }
    if (out.status >= 200 && out.status < 300) {
      db.prepare("UPDATE attention_answers SET state = 'done', status = ?, body = ?, at = datetime('now') WHERE source = ? AND source_id = ?").run(out.status, JSON.stringify(out.body ?? null), source, sourceId);
      (this.ctx.get('ownerChoices') as OwnerChoiceService | undefined)?.recordAttention({
        source,
        sourceId,
        answer,
        answeredBy: by,
        title,
        asker: choiceMeta?.asker,
        options: choiceMeta?.options,
        custom: choiceMeta?.custom,
        delegated: choiceMeta?.delegated,
        atMs: Date.now(),
      });
    } else {
      db.prepare("DELETE FROM attention_answers WHERE source = ? AND source_id = ? AND state = 'pending'").run(source, sourceId);
    }
    return out;
  }

  /**
   * 一个来源最多等多久（#1471）。超了就按「这个来源暂时取不到」降级，别的来源照常返回——
   * 首页不等任何一个慢来源。取值依据：首页目标 2 秒内显示，留出身份解析与序列化的余量。
   */
  static readonly SOURCE_TIMEOUT_MS = 1500;

  /**
   * 汇总这个人的全部条目和各类条数。按「从什么时候开始等」从早到晚排。
   *
   * #1471：来源**并行**取，且每个来源有上限。原来是 `for...of` 串行 `await`，管理员视图来源多
   * （待对接清单、团队决策卡、团队归属、事项验收……），各来源自己还要解析一次身份，
   * 耗时是全部来源之和——属主视图 TTFB 实测 9.1s/6.9s，而排队与下载只有几毫秒。
   * 并行后总耗时 ≈ 最慢的那个来源（封顶 SOURCE_TIMEOUT_MS），不再是求和。
   *
   * 语义保持：一个来源出错或超时只影响它自己（记成不可用），顺序仍按 source 登记序写入，结果排序不变。
   */
  async collect<R>(req: R): Promise<AttentionView> {
    const items: AttentionItem[] = [];
    const sources: Record<string, AttentionSourceMeta> = {};
    let stuck = 0;
    const entries = [...this.providers.values()];
    const settled = await Promise.all(entries.map(async (p) => {
      try {
        // list() 允许同步返回裸值（原实现 `await` 也接受）：先包成 Promise 再计时，接受范围不收窄。
        return { ok: true as const, raw: await withTimeout(Promise.resolve((p as AttentionProvider<R>).list(req)), AttentionService.SOURCE_TIMEOUT_MS) };
      } catch (e) {
        return { ok: false as const, error: e };
      }
    }));
    entries.forEach((p, i) => {
      const r = settled[i];
      if (r.ok) {
        const got = itemsOf(r.raw);
        const total = r.raw === null ? 0 : Array.isArray(r.raw) ? r.raw.length : Math.max(r.raw.total, r.raw.items.length);
        const meta = r.raw !== null && !Array.isArray(r.raw) ? r.raw : null;
        sources[p.source] = {
          label: p.label, visible: got !== null, count: total,
          ...(meta?.more ? { more: true as const } : {}),
          ...(meta?.degraded ? { error: `${p.source}_source_unavailable` } : {}),
        };
        if (got) items.push(...got);
        if (p.stuck) stuck += total;
      } else {
        sources[p.source] = { label: p.label, visible: false, count: 0, error: `${p.source}_source_unavailable` };
        const timedOut = (r.error as { name?: string })?.name === 'AttentionSourceTimeout';
        console.error(`[attention] 来源 ${p.source} ${timedOut ? `超过 ${AttentionService.SOURCE_TIMEOUT_MS}ms 未返回，本次先降级` : '取不到'}（只影响它自己）：${(r.error as Error)?.message ?? r.error}`);
      }
    });
    return this.assemble(items, sources, stuck);
  }

  /** 条目排序与各类计数（与并行前同一套，抽出来便于两种取法共用）。 */
  private assemble(items: AttentionItem[], sources: Record<string, AttentionSourceMeta>, stuck: number): AttentionView {
    items.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.source.localeCompare(b.source) || a.source_id.localeCompare(b.source_id)));
    const by_category = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
    const by_source: Record<string, number> = {};
    for (const it of items) { by_category[it.category]++; by_source[it.source] = (by_source[it.source] ?? 0) + 1; }
    return { items, counts: { total: items.length, by_category, by_source, stuck_count: stuck }, sources };
  }
}

/** 单个来源的等待上限：到点还没回来就抛 AttentionSourceTimeout（由 collect 记成那个来源不可用，别的照常）。 */
class AttentionSourceTimeout extends Error {
  readonly sourceMs: number;
  constructor(sourceMs: number) {
    super(`attention source timed out after ${sourceMs}ms`);
    this.sourceMs = sourceMs;
    this.name = 'AttentionSourceTimeout';
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AttentionSourceTimeout(ms)), ms);
    // 只是本次响应不再等它，不拖住进程退出
    timer.unref?.();
  });
  // 超时后败方的 Promise 仍在跑：它的拒绝没人接会变成 unhandledRejection，这里挂一个空接（结果已弃用，只防崩）。
  p.catch(() => {});
  return Promise.race([p, gate]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}
