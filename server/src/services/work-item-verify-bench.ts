/**
 * #941 收口①：机器验收所在的台，以及三项操作（挂判据、复跑、看报告）在台上的按台授权。
 *
 * 台归属只有两种来源，都不收客户端自报：
 *   · 来源台：事项是从哪张台的事件来的（workbench_events.workbench，建事项时由服务端核过并记进 context）；
 *   · 显式绑定：没有可核验来源台的普通事项，由有权人在事项上绑一次（只增表，换绑是追加新一行）。
 * 按台授权沿用台现有的读写授予（范围 bench:<台标识>，#1293 的展示照 scopeView 给）；没有台的事项三项操作都不开。
 * 这里只判「这个人在这张台上有没有这项动作」，事项可见性、是不是负责人、状态对不对仍由原来的入口判。
 */
import { db } from '../db.ts';
import { benchVerdict } from '../judgment.ts';
import { scopedKind } from '../judgment-builtins.ts';
import { getBench, type BenchEntry } from './bench-registry.ts';

/** 三项操作各问哪个动作（都是台现有的读写动作，不另立按领域的体系） */
export const VERIFY_BENCH_ACTIONS = {
  /** 挂判据：把判据写进这张台的验收工作区 */
  spec: 'bench-store.dataset-define',
  /** 复跑：在这张台上生成一份验收 run */
  run: 'bench-store.report-generate',
  /** 看报告：读这张台上的验收报告 */
  report: 'bench-store.report-read',
} as const;
export type VerifyBenchAction = keyof typeof VERIFY_BENCH_ACTIONS;

const sourceBenchOf = (item: { source_kind: string; context: string }): string | null => {
  if (item.source_kind !== 'app-data') return null;
  try {
    const wb = (JSON.parse(item.context || '{}') as { workbench?: unknown }).workbench;
    return typeof wb === 'string' && wb !== '' ? wb : null;
  } catch { return null; }
};

/**
 * 这件事项的验收台：显式绑定优先（最新一行），否则来源台；台没登记时返回 null（不猜、不回落到别的台）。
 * bound 说明台是来源还是显式绑定。
 */
export function verifyBenchOf(item: { id: string; source_kind: string; context: string }): { slug: string; bench: BenchEntry | null; bound: 'source' | 'explicit' } | null {
  const explicit = db.prepare('SELECT bench FROM work_item_verify_benches WHERE item_id = ? ORDER BY seq DESC LIMIT 1').get(item.id) as { bench: string } | undefined;
  const slug = explicit?.bench ?? sourceBenchOf(item);
  if (!slug) return null;
  const bench = getBench(slug);
  return { slug, bench, bound: explicit ? 'explicit' : 'source' };
}

/** 绑一次验收台（只增）：最新一行已是这张台时幂等；换绑是追加新一行，旧行留痕 */
export function bindVerifyBench(itemId: string, bench: string, principal: string): { changed: boolean } {
  const last = db.prepare('SELECT bench FROM work_item_verify_benches WHERE item_id = ? ORDER BY seq DESC LIMIT 1').get(itemId) as { bench: string } | undefined;
  if (last?.bench === bench) return { changed: false };
  db.prepare('INSERT INTO work_item_verify_benches (item_id, bench, bound_by, bound_at) VALUES (?, ?, ?, ?)').run(itemId, bench, principal, new Date().toISOString());
  return { changed: true };
}

/**
 * 按台授权（只认授予，judgment.ts 的 benchVerdict）：范围正好是 bench:<台标识> 的生效授予，角色展开后盖住这项动作和它的类别。
 * 范围「全部」的不算——按台授予就是只认这一台；全局放行由调用方按原来的入口另判。只给人。
 */
export function benchScopedAllows(principal: string | null, bench: BenchEntry | null, action: VerifyBenchAction): boolean {
  if (!principal || !bench) return false;
  const name = VERIFY_BENCH_ACTIONS[action];
  return benchVerdict({ principal, action: name, kind: scopedKind(name) ?? 'write', bench: bench.slug }).verdict === 'allow';
}

/** 读面用：这个人在这张验收台上三项操作各自的按台授权；没有台就都是 false */
export function verifyBenchGrants(principal: string | null, target: { bench: BenchEntry | null } | null): Record<VerifyBenchAction, boolean> {
  if (!principal || !target) return { spec: false, run: false, report: false };
  return { spec: benchScopedAllows(principal, target.bench, 'spec'), run: benchScopedAllows(principal, target.bench, 'run'), report: benchScopedAllows(principal, target.bench, 'report') };
}
