/**
 * 谁直接读过数据视图的哪张表（表 bench_dataset_reads 在 db.ts 建）。清一张表之前要知道还有没有会话在用它：视图用没用看视图就知道，直接查的没有别处可看。
 * 只记哪个台、哪张表、谁、最近一次和次数，不记查了什么。只记查成了的，表名是取数那一层认过的，键不会随外部输入变多；看视图不算。
 * 一天有十几万次查询：先攒在内存里，满一分钟由下一次查询顺带写掉，读之前、进程退出前也写。写不进去就留着下次再写，不挡查询。
 */
import { db, withImmediateTx } from '../db.ts';

const FLUSH_EVERY_MS = 60_000;
type Pending = { bench: string; dataset: string; reader: string; first: number; last: number; hits: number };
const pending = new Map<string, Pending>();
let flushedAt = 0;

export function flushDatasetReads(at: number): void {
  flushedAt = at;
  if (!pending.size) return;
  try {
    withImmediateTx(() => {
      const put = db.prepare(`INSERT INTO bench_dataset_reads (bench, dataset, reader, first_at, last_at, hits) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (bench, dataset, reader) DO UPDATE SET last_at = excluded.last_at, hits = bench_dataset_reads.hits + excluded.hits`);
      for (const p of pending.values()) put.run(p.bench, p.dataset, p.reader, p.first, p.last, p.hits);
    });
    pending.clear();
  } catch (e) { console.warn(`[bench-views] 谁读过哪张表没写进库，下次再写：${(e as Error).message}`); }
}

/** 一次查询查成了：reader 是会话（mcp:<名字>）或人的主体 id */
export function noteDatasetRead(bench: string, dataset: string, reader: string, at: number): void {
  const key = JSON.stringify([bench, dataset, reader]), p = pending.get(key);
  if (p) { p.last = at; p.hits += 1; } else pending.set(key, { bench, dataset, reader, first: at, last: at, hits: 1 });
  if (at - flushedAt >= FLUSH_EVERY_MS) flushDatasetReads(at);
}

/** 这个台每张表被谁直接读过，最近的在前。since 是从什么时候记起的（全站第一笔）：没有记录的表，只能说从那时起没人读过 */
export function datasetReads(bench: string, at: number): { since: number | null; by: Record<string, { reader: string; last_at: number; hits: number }[]> } {
  flushDatasetReads(at);
  const since = (db.prepare('SELECT MIN(first_at) AS t FROM bench_dataset_reads').get() as { t: number | null }).t;
  const by: Record<string, { reader: string; last_at: number; hits: number }[]> = Object.create(null);
  for (const r of db.prepare('SELECT dataset, reader, last_at, hits FROM bench_dataset_reads WHERE bench = ? ORDER BY last_at DESC, reader').all(bench) as { dataset: string; reader: string; last_at: number; hits: number }[]) {
    (by[r.dataset] ??= []).push({ reader: r.reader, last_at: Number(r.last_at), hits: Number(r.hits) });
  }
  return { since: since === null ? null : Number(since), by };
}
