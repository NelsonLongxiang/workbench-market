/**
 * 各页卡顿（/api/health 的 page_stalls）：网页自己量、自己报（web/src/page-stalls.ts），这里只在进程里留着。
 *
 * 每页每段留最近 20 次，读的时候给次数、中位数和最长的一下。重启清零，所以读到的就是这一版上线以来的。
 *   load   整个网页刚装载时点开这一页的头 10 秒
 *   enter  从别的页点过来的头 10 秒
 *   use    之后停在这一页的时间，折成每分钟
 * load、enter 里有几页还带着等了多久才看得到主要内容（shown）：干等的时候页面不忙，卡顿里看不出来。
 * 会话页另有各台清单几时读齐（lists）、每个会话停在哪几时都看清（settled）：等得久时，看得出等的是哪一样。
 * 上线前就开着、还没刷新的网页也会报，那是旧版的数，不混进去，只数个数（older）。
 *
 * /api/health 谁都能读，所以只认固定的页名和毫秒数，别的一律不收：不记地址、会话、台名，也不记是谁报的。
 */
import { SPA_PAGE_SEGMENTS } from './extensions.ts';

const PAGES: ReadonlySet<string> = new Set(['home', ...SPA_PAGE_SEGMENTS]);
const KEEP = 20;
const HOUR = 3_600_000;

type Part = 'load' | 'enter' | 'use';
const WAITS = ['shown', 'lists', 'settled'] as const;
type Sample = { total: number; longest: number } & { [what in typeof WAITS[number]]?: number };

const kept = new Map<string, Map<Part, Sample[]>>();
let older = 0;

const amount = (v: unknown, least: number, most: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= least && v <= most;

function read(body: unknown): { page: string; part: Part; sample: Sample } | null {
  const { page, open, use } = (body ?? {}) as { page?: unknown; open?: Record<string, unknown>; use?: Record<string, unknown> };
  const seen = open ?? use;
  if (typeof page !== 'string' || !PAGES.has(page) || typeof seen !== 'object' || seen === null || (open && use)) return null;
  const { total, longest, fresh, seconds } = seen;
  if (!amount(total, 0, HOUR) || !amount(longest, 0, total)) return null;
  const waits = WAITS.map((what) => [what, seen[what]] as const).filter(([, ms]) => ms !== undefined);
  if (open) return typeof fresh === 'boolean' && waits.every(([, ms]) => amount(ms, 0, HOUR)) ? { page, part: fresh ? 'load' : 'enter', sample: { total, longest, ...Object.fromEntries(waits) } } : null;
  return amount(seconds, 1, HOUR / 1000) ? { page, part: 'use', sample: { total: total / seconds * 60, longest } } : null;
}

/** current：报来的网页是不是现在这一版（它的入口文件就在现在的外壳里） */
export function notePageStall(body: unknown, current: (build: string) => boolean): 'kept' | 'older' | 'bad' {
  const report = read(body), build = (body as { build?: unknown } | null)?.build;
  if (!report || typeof build !== 'string' || !/^\/assets\/index-[\w-]{1,64}\.js$/.test(build)) return 'bad';
  if (!current(build)) { older++; return 'older'; }
  const parts = kept.get(report.page) ?? new Map<Part, Sample[]>();
  parts.set(report.part, [...(parts.get(report.part) ?? []), report.sample].slice(-KEEP));
  kept.set(report.page, parts);
  return 'kept';
}

const middle = (values: number[]): number => {
  const sorted = values.sort((a, b) => a - b), half = sorted.length >> 1;
  return Math.round(sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2);
};

function summary(part: Part, samples: readonly Sample[]) {
  const waits = (what: typeof WAITS[number]) => samples.flatMap((s) => s[what] ?? []), shown = waits('shown');
  return {
    n: samples.length,
    [part === 'use' ? 'per_minute_ms' : 'total_ms']: middle(samples.map((s) => s.total)),
    longest_ms: middle(samples.map((s) => s.longest)),
    worst_ms: Math.round(Math.max(...samples.map((s) => s.longest))),
    ...(shown.length ? { shown_ms: middle(shown), shown_worst_ms: Math.round(Math.max(...shown)) } : {}),
    ...Object.fromEntries((['lists', 'settled'] as const).flatMap((what) => { const all = waits(what); return all.length ? [[`${what}_ms`, middle(all)]] : []; })),
  };
}

/** 没人打开过的页不列 */
export function pageStalls() {
  return {
    older,
    pages: Object.fromEntries([...kept].sort(([a], [b]) => a.localeCompare(b)).map(([page, parts]) =>
      [page, Object.fromEntries([...parts].map(([part, samples]) => [part, summary(part, samples)]))])),
  };
}

/** 测试用：清零 */
export function resetPageStalls(): void { kept.clear(); older = 0; }
