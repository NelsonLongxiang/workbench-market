/** 端点命中、出错计数的存取（表 endpoint_stats 在 db.ts 建）。计数口径、内存累计与批量冲刷在 server/src/endpoint-stats.ts */
import { db, withImmediateTx } from '../db.ts';

export interface EndpointCount { endpoint: string; day: string; hits: number; errors: number }
const UPSERT = db.prepare('INSERT INTO endpoint_stats (endpoint, day, hits, errors) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint, day) DO UPDATE SET hits = endpoint_stats.hits + excluded.hits, errors = endpoint_stats.errors + excluded.errors');

/** 把一批计数累加进去 */
export function addEndpointCounts(rows: EndpointCount[]): void {
  for (const r of rows) UPSERT.run(r.endpoint, r.day, r.hits, r.errors);
}

const RESULT_KEY = '/api/mcp-rest/results/:id';
const RESULT_ROWS = '/api/mcp-rest/results/%';
/**
 * 早先每取一次大结果就多一行，键里是那一次的编号；结果 15 分钟就过期，编号留着没有用。把这种旧行按天并到模板那一行，返回并掉了多少行。
 * 并过的库里没有这种行，再调一次什么都不变。别的旧行（键里是台、用户名）不动，读的时候合并。
 */
export function foldResultRows(): number {
  return withImmediateTx(() => {
    db.prepare(`INSERT INTO endpoint_stats (endpoint, day, hits, errors) SELECT ?, day, SUM(hits), SUM(errors) FROM endpoint_stats WHERE endpoint LIKE ? AND endpoint <> ? GROUP BY day
      ON CONFLICT (endpoint, day) DO UPDATE SET hits = endpoint_stats.hits + excluded.hits, errors = endpoint_stats.errors + excluded.errors`).run(RESULT_KEY, RESULT_ROWS, RESULT_KEY);
    return Number(db.prepare('DELETE FROM endpoint_stats WHERE endpoint LIKE ? AND endpoint <> ?').run(RESULT_ROWS, RESULT_KEY).changes);
  });
}

/** 全部计数行，按端点、日期排；逐行给，不一次装进内存 */
export function endpointCountRows(): Iterable<EndpointCount> {
  return db.prepare('SELECT endpoint, day, hits, errors FROM endpoint_stats ORDER BY endpoint, day').iterate() as Iterable<EndpointCount>;
}
