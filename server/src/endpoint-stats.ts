/**
 * 端点命中计数（总工程师 B 类单 direct-10eba7cb · ops-patterns 第一式：采纳监测）。
 *
 * 设计（零业务侵入 K2）：
 * - 一个 app.use 中间件在 res.finish 时按端点计数：键是路由模板，路径参数写成占位（规则在 endpoint-key.ts）
 * - SQLite 表 endpoint_stats(endpoint, day, hits, errors)，主键 (endpoint, day)——跨重启持久（K1）；errors 是回了 5xx 的次数，只有次数，不记内容
 * - 存取在 services/endpoint-stats-store.ts，表在 db.ts 建；本模块只管计数口径与批量冲刷
 * - GET /api/stats 只读暴露 per-endpoint 总量 + 按日分桶（K3）；早先按网址原样记的旧行，读的时候按同一条规则合并。
 *   其中取结果的那种（键里是一次性编号，几十万行）启动时就在库里按天并好
 */
import type express from 'express';
import { addEndpointCounts, endpointCountRows, foldResultRows, type EndpointCount } from './services/endpoint-stats-store.ts';
import { isStartupProbeRequest } from './startup-security-self-probe.ts';
import { root } from './root-context.ts';
import { endpointKey, normalizeEndpoint, storedKeyFold } from './endpoint-key.ts';

try {
  const n = foldResultRows();
  if (n) console.log(`[stats] 取结果的旧计数行按天并好，并掉 ${n} 行，次数不变`);
} catch (e) { console.warn(`[stats] 取结果的旧计数行没并成，下次启动再试：${(e as Error).message}`); } // 统计不挡启动

/** 内存累计 + 5s 批量落库：避免每命中同步写放大（token-smoke 直连读库曾撞 database is locked）。挂在根上下文的 effect 上，卸载时一起停 */
const pending = new Map<string, EndpointCount>();
/** 把攒着的一批写掉：每 5 秒一次、读统计之前、进程退出前。写不进去就丢这一批，不挡业务 */
export function flushEndpointStats(): void {
  if (pending.size === 0) return;
  const rows = [...pending.values()];
  pending.clear();
  try { addEndpointCounts(rows); } catch { /* 落库失败丢本批，不阻塞业务 */ }
}
root.effect(() => {
  const flushTimer = setInterval(flushEndpointStats, 5_000);
  flushTimer.unref?.();
  return () => { clearInterval(flushTimer); };
}, 'endpoint-stats.flush(5s)');

export { normalizeEndpoint, endpointKey };

/** 计数中间件：只记 GET/POST 等业务请求，跳过静态资源与 stats 自身（防自增噪声） */
export function endpointStatsMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (isStartupProbeRequest(req)) return next(); // self-probe has its own credential-free audit, not adoption traffic
    // 入口即取路径：门户 /go/:id/* 的 pathRewrite 会把 req.url 改成上游路径（#39）
    const url = String(req.originalUrl ?? req.url ?? '').split('?')[0];
    next();
    res.on('finish', () => {
      try {
        // R1 关缝（direct-e9059b62）：内部活性探测（评审席 sup-live.mjs 带 X-Internal-Probe: 1）不计入采纳
        if (String(req.headers['x-internal-probe'] ?? '') === '1') return;
        // 只计命中业务路由且非 404 的请求：任意路径的 404 与远程收口 403 不入库，键空间不随外部输入无界增长（#39）
        if (!req.route && !/^\/go\/\d+/.test(url)) return; // 门户路径无路由对象，单独放行
        if (res.statusCode === 404) return;
        // 门户面计数（direct-53caaed3 关缝）：/go/<id>/* 归一为 /go/:id——台维度天然可聚合。
        // 注：/go/ 非业务路由（无 req.route），放行条件单列
        const isPortal = /^\/go\/\d+/.test(url);
        if (!url.startsWith('/api/') && !isPortal) return; // 统一待办页（/tasks）已退役（#664），不再单列
        const failed = res.statusCode >= 500;
        if (isPortal && res.statusCode >= 400 && !failed) return; // 门户 4xx/5xx 不计入活跃，5xx 只记出错
        if (url === '/api/stats') return; // 自身不计
        const endpoint = endpointKey(req.route?.path, url, res.statusCode < 400), day = new Date().toISOString().slice(0, 10), key = `${endpoint}|${day}`;
        const c = pending.get(key) ?? { endpoint, day, hits: 0, errors: 0 };
        if (!isPortal || !failed) c.hits++;
        if (failed) c.errors++;
        pending.set(key, c);
      } catch { /* 计数失败不影响业务 */ }
    });
  };
}

/** templates：现在登记着的路由路径，合并旧行用 */
interface EndpointUse { endpoint: string; total: number; by_day: Record<string, number>; errors?: Record<string, number> } // errors：按天，出过 5xx 的才有
export function statsPayload(templates: readonly string[]): { endpoints: EndpointUse[]; generated_at: string } {
  flushEndpointStats(); // 读前冲刷，视图不滞后于在途计数
  const fold = storedKeyFold(templates);
  const map = new Map<string, EndpointUse>();
  for (const r of endpointCountRows()) {
    const endpoint = fold(r.endpoint);
    let e = map.get(endpoint);
    if (!e) { e = { endpoint, total: 0, by_day: {} }; map.set(endpoint, e); }
    e.total += r.hits;
    if (r.hits) e.by_day[r.day] = (e.by_day[r.day] ?? 0) + r.hits;
    if (r.errors) { e.errors ??= {}; e.errors[r.day] = (e.errors[r.day] ?? 0) + r.errors; }
  }
  return { endpoints: [...map.values()], generated_at: new Date().toISOString() };
}
