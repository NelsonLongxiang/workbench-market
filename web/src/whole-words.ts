/**
 * 长话读全（「会话」页）。节点一次最多给一段话的 4000 字，更长的只有开头。两边说的话都要是全文：没给全的按段接着读，读齐了拼成整段，
 * 整条一次换上，断在一半的表格、代码块跟着画全。
 *
 * - 先读他眼前露着的，再读底下最近的，最后才是收起来还没画的：往上翻到的时候已经是全的。
 * - 同时最多问三段，不占满浏览器和那台的连接；有一段没读成，先一段一段来，读成了再放开。
 * - 没读成的隔一会儿自己再试，越隔越久。试过几回还不成的写明差多少字，他点「再试一次」马上就试。读到一半的先换上，少差一点是一点。
 *
 * 工具的输入输出、系统塞的提示照旧只看开头；它想的跟着同一段一起来，接得上就接。
 */
import type { PageAsk, SessionBlock, SessionEvent, SessionPage } from './seat-session.ts';
import { saidIn } from './sessions-view.ts';

/** 一段多少字：节点一次最多给这么多 */
export const PIECE = 4000;
/** 同时问几段；一条自己读到这么长先停，再往后由他点 */
const AT_ONCE = 3, MOST = 200_000;
/** 没读成的，隔多久再试。头两回当它是一时没接上，还写着正在读 */
const WAITS = [2_000, 5_000, 60_000, 120_000, 240_000, 600_000], QUIETLY = 2;

const short = (b: SessionBlock): boolean => b.type === 'text' && !!b.cut;
const size = (b: SessionBlock): number => b.text?.length ?? 0;
/** 两边说的话，有没给全的 */
export const partial = (e: SessionEvent): boolean => e.content.some(short) && (e.type === 'assistant/message' || (e.type === 'user/message' && !!saidIn(e)));
/** 从第几个字接着读：几段都没给全的，从手上最短的那段算起 */
const placeOf = (e: SessionEvent): number => Math.min(...e.content.filter(short).map(size));
/** 最长的那段一共多少字；有一段没说的，不知道 */
const endOf = (e: SessionEvent): number => Math.max(...e.content.filter(short).map((b) => b.total ?? NaN));
/** 还差多少字；那台没说一共多长的，说不出 */
export const leftOf = (e: SessionEvent): number | undefined => {
  const left = e.content.filter(short).reduce((sum, b) => sum + (b.total ?? NaN) - size(b), 0);
  return Number.isFinite(left) ? left : undefined;
};
/** 接上从第 skip 个字起的一段。不是同一件、中间缺着字、那台不认「从第几个字起」的（给的里没写一共多长），接不上，是 null */
export function joined(e: SessionEvent, piece: SessionEvent | undefined, skip: number): SessionEvent | null {
  if (piece?.seq !== e.seq || piece.type !== e.type || piece.content.length !== e.content.length) return null;
  const content = e.content.map((b, i): SessionBlock | null => {
    const more = piece.content[i];
    if (more.type !== b.type) return null;
    if (b.text === undefined || !b.cut) return b;
    if (more.total === undefined || size(b) < skip) return b.type === 'text' ? null : b;
    const { cut: _cut, total: _total, ...rest } = b, text = b.text + (more.text ?? '').slice(size(b) - skip);
    return { ...rest, text, ...(text.length < more.total ? { cut: true, total: more.total } : {}) };
  });
  return content.includes(null) ? null : { ...e, content: content as SessionBlock[] };
}

/** 一段话还差多少。left：差几个字，那台没说一共多长的没有；missed：试过几回没读到，等他点，或者过一阵自己再试 */
export interface Rest { readonly left?: number; readonly missed: boolean }
/** 写在那段话底下 */
export function restText({ left, missed }: Rest): string {
  const how = left === undefined ? '' : `约 ${left.toLocaleString('zh-CN')} `;
  return missed ? (how ? `还有${how}字没读到` : '后面还有字没读到') : `后面还有${how}字，正在读`;
}

export interface WholeReader {
  /** 手上的变了（读到新的、往前翻了、记录换过了）：有没给全的就接着读，已经不在手上的不算数 */
  readonly go: () => void;
  /** 他点了「再试一次」 */
  readonly again: (seq: number) => void;
  readonly rest: (e: SessionEvent) => Rest;
  readonly stop: () => void;
}

/** 正在读全的一条 */
interface Job {
  /** 手上的那一份；拼到现在的样子 */
  readonly held: SessionEvent;
  now: SessionEvent;
  /** 从第几个字起、读到第几个字为止；问了几段，接上了几段，先到的后面几段 */
  readonly from: number; readonly until: number;
  asked: number; done: number;
  readonly early: Map<number, SessionEvent>;
  /** 连着几回没读成，几时再试 */
  readonly fails: number; readonly at: number;
}

export function wholeReader(on: {
  readonly read: (ask: PageAsk) => Promise<SessionPage & { problem?: unknown }>;
  /** 手上没给全的（partial），照先读哪一条排好 */
  readonly order: () => readonly SessionEvent[];
  /** 一条读齐了，或者又多读到一截：换上 */
  readonly put: (e: SessionEvent) => void;
  /** 有一条不再试了、又开始试了：写着的那几个字跟着变 */
  readonly told: () => void;
  /** 能读的都读完了 */
  readonly quiet: () => void;
}): WholeReader {
  const jobs = new Map<number, Job>();
  let flying = 0, wide = AT_ONCE, stopped = false, timer: ReturnType<typeof setTimeout> | undefined;

  const start = (e: SessionEvent, { fails = 0, at = 0, most = MOST } = {}): Job => {
    const from = placeOf(e), end = endOf(e);
    // 没说一共多长的，先问一段，问到了就知道
    const job: Job = { held: e, now: e, from, until: Number.isNaN(end) ? from + PIECE : Math.min(end, Math.max(most, from)), asked: 0, done: 0, early: new Map(), fails, at };
    jobs.set(e.seq, job);
    return job;
  };
  const jobOf = (e: SessionEvent): Job => { const job = jobs.get(e.seq); return job?.held === e ? job : start(e); };
  /** 到了自己读的长度，后面的等他点 */
  const full = (job: Job): boolean => job.from >= job.until;
  const missed = (job: Job): boolean => full(job) || job.fails > QUIETLY;
  const next = (order: readonly SessionEvent[]): [job: Job, k: number] | null => {
    const now = Date.now();
    for (const e of order) {
      const job = jobOf(e);
      if (!full(job) && job.from + job.asked * PIECE < job.until && job.at <= now) return [job, job.asked++];
    }
    return null;
  };
  /** 这一条先到这里：拼成的比手上的长就换上。没读成的（again）记下几时再试 */
  const settle = (job: Job, again: boolean) => {
    const e = job.now, grown = e !== job.held, fails = again ? (grown ? 1 : job.fails + 1) : 0;
    jobs.delete(e.seq);
    if (partial(e)) start(e, { fails, at: fails ? Date.now() + WAITS[Math.min(fails, WAITS.length) - 1] : 0, most: Math.max(job.until, MOST) });
    if (grown) on.put(e); else on.told();
  };
  async function ask(job: Job, k: number): Promise<void> {
    flying++;
    const { seq } = job.held, page = await on.read({ before: seq + 1, limit: 1, skip: job.from + k * PIECE }).catch(() => null);
    flying--;
    if (stopped) return;
    if (jobs.get(seq) === job) {
      const piece = page && !page.problem ? page.events.find((e) => e.seq === seq) : undefined;
      if (piece) job.early.set(k, piece);
      let broken = !piece;
      for (let more = job.early.get(job.done); more && !broken; more = job.early.get(job.done)) {
        const e = joined(job.now, more, job.from + job.done * PIECE);
        // 接了等于没接的也算没读成：那台说后面还有，又给不出来
        if (e && (!partial(e) || placeOf(e) > placeOf(job.now))) { job.now = e; job.early.delete(job.done++); } else broken = true;
      }
      wide = broken ? 1 : AT_ONCE;
      if (broken) settle(job, true);
      else if (!partial(job.now) || job.from + job.done * PIECE >= job.until) settle(job, false);
    }
    go();
  }
  function go(): void {
    clearTimeout(timer);
    const order = on.order(), here = new Set(order);
    for (const [seq, { held }] of jobs) if (!here.has(held)) jobs.delete(seq);
    for (let n = flying < wide ? next(order) : null; n; n = flying < wide ? next(order) : null) void ask(...n);
    if (!flying) on.quiet();
    const now = Date.now(), at = Math.min(...[...jobs.values()].map((job) => (!full(job) && job.at > now ? job.at : Infinity)));
    if (at < Infinity) timer = setTimeout(go, at - now);
  }
  return {
    go,
    again(seq) {
      const e = on.order().find((x) => x.seq === seq);
      if (!e || !missed(jobOf(e))) return;
      start(e, { most: placeOf(e) + MOST });
      on.told();
      go();
    },
    rest: (e) => ({ left: leftOf(e), missed: missed(jobOf(e)) }),
    stop() { stopped = true; clearTimeout(timer); },
  };
}
