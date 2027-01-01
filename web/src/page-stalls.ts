/** 各页卡顿：网页自己量，量完报给市场，在 /api/health 的 page_stalls 里读（server/src/page-stalls.ts）。
 *  浏览器的一个任务占住主线程超过 50 毫秒算卡一次（Long Tasks API；没有这个接口的浏览器不量）。分两段量：
 *    open  点开这一页的头 10 秒；fresh 表示整个网页刚装载，不是从别的页点过来的；
 *          shown 是等了多久才看得到这一页的主要内容（干等的时候页面不忙，上面的卡顿里看不出来），只有会说的那几页有（TELLS）。
 *          会话页另说两个时刻，等得久时好分清等的是什么：lists 是各台的清单都读齐了，settled 是每个会话停在哪也都看清了
 *    use   这之后停在这一页、看得见的时间，满 5 分钟报一次，离开时再报一次
 *  只报页名（地址的首段，固定那几个）和毫秒数，不带地址、会话、台名，也不带是谁。
 *  标签页切到后台时浏览器自己会放慢，那段时间不算；头 10 秒没看完就切走的，那一次不报。 */

export type StallReport =
  | { page: string; open: { fresh: boolean; total: number; longest: number } & { [what in Moment]?: number } }
  | { page: string; use: { seconds: number; total: number; longest: number } };

export const OPEN_MS = 10_000, USE_MS = 300_000, USE_LEAST_MS = 30_000;
export type Moment = 'shown' | 'lists' | 'settled';
/** 会说一声的页，各说哪几个时刻（pageShown） */
const TELLS: ReadonlyMap<string, readonly Moment[]> = new Map([['home', ['shown']], ['sessions', ['shown', 'lists', 'settled']], ['rooms', ['shown']]]);

export function stallMeter({ now, after, drain, send }: {
  now: () => number;
  /** 到点叫一次，返回取消 */
  after: (ms: number, run: () => void) => () => void;
  /** 浏览器记下了、还没交过来的长任务各多少毫秒：结一段之前先收齐 */
  drain: () => number[];
  send: (report: StallReport) => void;
}) {
  let page: string | undefined | null = null, fresh = false; // null：还没到过哪一页
  let phase: 'open' | 'use' | 'away' = 'away';
  let since = 0, total = 0, longest = 0;
  const told = new Map<Moment, number>();
  let cancel = () => {};

  // 任务结束时浏览器才记下，换段之前又都收齐了，所以交过来时是哪一段就算哪一段的：
  // 点一下换页，新页面就在这一下里画出来，算新页面的
  function add(tasks: readonly number[]) {
    if (phase === 'away') return;
    for (const ms of tasks) { total += ms; longest = Math.max(longest, ms); }
  }
  function begin(next: 'open' | 'use') {
    phase = next; since = now(); total = longest = 0;
    cancel = after(next === 'open' ? OPEN_MS : USE_MS, () => { settle(true); begin('use'); });
  }
  function settle(full = false) {
    add(drain());
    if (!page) return;
    const spent = now() - since, sum = { total: Math.round(total), longest: Math.round(longest) };
    // 整个网页刚装载的，从开始装载算起；到这时还没摆出来的，记到这时
    const waits = Object.fromEntries((TELLS.get(page) ?? []).map((what) => [what, Math.round((told.get(what) ?? now()) - (fresh ? 0 : since))]));
    if (phase === 'open' && full) send({ page, open: { fresh, ...sum, ...waits } });
    if (phase === 'use' && spent >= USE_LEAST_MS) send({ page, use: { seconds: Math.round(spent / 1000), ...sum } });
  }
  function rest() { settle(); cancel(); phase = 'away'; }

  return {
    add,
    /** 换到哪一页。同一页里换会话、换标签不算重新点开；认不出的页（扩展自己的）不量 */
    enter(next: string | undefined, visible = true) {
      if (next === page) return;
      // 第一次没有上一段要结：装载期间浏览器先记下的那几次留着，算进这一次
      const loading = page === null;
      if (!loading) rest();
      fresh = loading;
      page = next;
      told.clear();
      if (page && visible) begin('open');
    },
    /** 这一页到了哪个时刻，主要内容摆出来了、清单读齐了：只认头一次 */
    shown(which: string, what: Moment = 'shown') { if (which === page && !told.has(what)) told.set(what, now()); },
    /** 切到后台、关掉 */
    hide: rest,
    /** 又看得见了：接着量「停在这一页」 */
    show() {
      if (phase !== 'away') return;
      drain();
      if (page) begin('use');
    },
  };
}

let tell: ((which: string, what?: Moment) => void) | undefined;
/** 页面自己说主要内容摆出来了，或者到了另一个时刻。放在 useEffect 里说：那时外壳已经记下换到了哪一页 */
export const pageShown = (which: 'home' | 'sessions' | 'rooms', what?: Moment): void => tell?.(which, what);

/** 在浏览器里接上；返回「换到哪一页」 */
export function watchStalls(send: (report: StallReport) => void) {
  if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) return;
  const tasks = (entries: PerformanceEntryList) => entries.map((e) => e.duration);
  const observer = new PerformanceObserver((list) => meter.add(tasks(list.getEntries())));
  const meter = stallMeter({
    now: () => performance.now(),
    after: (ms, run) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
    drain: () => tasks(observer.takeRecords()),
    send,
  });
  tell = meter.shown;
  observer.observe({ type: 'longtask', buffered: true });
  document.addEventListener('visibilitychange', () => (document.hidden ? meter.hide() : meter.show()));
  window.addEventListener('pagehide', meter.hide);
  return (page: string | undefined) => meter.enter(page, !document.hidden);
}
