/**
 * OA 共享切换器与应用中心的同源只读代理（属主 2026-12-21 贴来《其他节点 OA 接入共享切换器与应用中心说明》，第五节第 2 步）。
 *
 * 浏览器只访问本站同源地址；公共样式、脚本、注册表、应用中心都在集中公共端（OA_APPS_REGISTRY_URL 所在站点），本仓不复制。
 * 开了它，就等于让那个站点的脚本在工作台市场同源运行：只填部署方自己维护的集中公共端。
 *
 *   · 没设 OA_APPS_REGISTRY_URL：样式、脚本回一段写明原因的注释（200，页面照常、控制台不报错），注册表与应用中心回 404（这个实例没有它们）；
 *   · 设了：服务端留上次取到的内容，30 秒内直接给；过了 30 秒先给旧的、后台重取，重取失败照给旧的；
 *   · 从没取到过时：样式、脚本最多等 3 秒，到点先回说明注释，取数在后台接着走、取到留着下次用；注册表与应用中心照常等（最多 8 秒），
 *     取不到回 502；失败后 30 秒内直接回失败、不再去取（公共端不通时各页不必每次都等）。
 *   · 给浏览器的一律 Cache-Control: no-store、X-Content-Type-Options: nosniff；内容类型按路径定死（不照搬上游的）；
 *     响应头 X-OA-Upstream 写明这次是 ok／stale／off／error。
 *
 * 不是 Cordis 服务：没有库、没有定时器，取数随请求发生。地址只取启动配置，请求里的任何东西都不参与拼上游地址。
 */
import { defineConfig, loadConfig } from '../config.ts';

/** 本站同源路径 → 集中公共端上的路径（/app-center 是应用中心页的短地址） */
export const OA_PATHS = {
  '/oa-apps.json': '/oa-apps.json',
  '/oa-switcher.css': '/oa-switcher.css',
  '/oa-switcher.js': '/oa-switcher.js',
  '/oa-app-center.html': '/oa-app-center.html',
  '/oa-app-center.js': '/oa-app-center.js',
  '/app-center': '/oa-app-center.html',
} as const;
export type OaPath = keyof typeof OA_PATHS;

/** 工作台市场在注册表里的标识（切换器按它标出当前应用） */
export const OA_CURRENT_APP_ID = 'workbench-market';

const TYPES: Record<OaPath, string> = {
  '/oa-apps.json': 'application/json; charset=utf-8',
  '/oa-switcher.css': 'text/css; charset=utf-8',
  '/oa-switcher.js': 'text/javascript; charset=utf-8',
  '/oa-app-center.html': 'text/html; charset=utf-8',
  '/oa-app-center.js': 'text/javascript; charset=utf-8',
  '/app-center': 'text/html; charset=utf-8',
};
/** 样式和脚本挡页面：取不到时回一段注释，不回错误 */
const ASSETS: ReadonlySet<OaPath> = new Set(['/oa-switcher.css', '/oa-switcher.js']);

export const OA_FRESH_MS = 30_000;
export const OA_TIMEOUT_MS = 8_000;
export const OA_BLOCKING_WAIT_MS = 3_000;
export const OA_RETRY_AFTER_FAIL_MS = 30_000;

/** 注册表地址：不带账号口令的 http(s) 地址；没设是 null；别的值拒绝启动 */
export const OaSwitcherConfig = defineConfig((env) => {
  const raw = env.OA_APPS_REGISTRY_URL?.trim();
  if (!raw) return { registry: null as string | null };
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('OA_APPS_REGISTRY_URL 要是 http(s) 地址（集中公共端的 oa-apps.json）'); }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) throw new Error('OA_APPS_REGISTRY_URL 要是不带账号口令的 http(s) 地址');
  return { registry: u.toString() as string | null };
});

/** 某条同源路径在集中公共端上的地址：注册表就是配置的地址本身，其余按它的站点拼；没配是 null */
export function oaUpstream(path: OaPath, registry: string | null): string | null {
  if (!registry) return null;
  const base = new URL(registry);
  return path === '/oa-apps.json' ? base.toString() : new URL(OA_PATHS[path], base).toString();
}

export type OaReply = { status: number; headers: Record<string, string>; body: Buffer | string };
type Hit = { body: Buffer; at: number };
export type OaProxyOptions = { registry: string | null; fetchImpl?: typeof fetch; now?: () => number; blockingWaitMs?: number; timeoutMs?: number };

const why = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 120);
const OFF_NOTE = '工作台市场：没设 OA_APPS_REGISTRY_URL，不接 OA 切换器（见 README）';

/** 一个代理：自带缓存（测试各起各的，互不影响） */
export function createOaProxy(opts: OaProxyOptions) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const blockingWaitMs = opts.blockingWaitMs ?? OA_BLOCKING_WAIT_MS;
  const timeoutMs = opts.timeoutMs ?? OA_TIMEOUT_MS;
  const memo = new Map<string, Hit>();
  const inflight = new Map<string, Promise<Hit>>();
  const failed = new Map<string, { at: number; msg: string }>();

  const refresh = (url: string): Promise<Hit> => {
    let p = inflight.get(url);
    if (!p) {
      p = (async () => {
        const r = await fetchImpl(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (!r.ok) throw new Error(`公共端回 HTTP ${r.status}`);
        const hit = { body: Buffer.from(await r.arrayBuffer()), at: now() };
        memo.set(url, hit);
        failed.delete(url);
        return hit;
      })()
        .catch((e) => { failed.set(url, { at: now(), msg: why(e) }); throw e; })
        .finally(() => inflight.delete(url));
      inflight.set(url, p);
    }
    return p;
  };

  return async function get(path: OaPath): Promise<OaReply> {
    const headers = (state: string, type = TYPES[path]): Record<string, string> =>
      ({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-OA-Upstream': state, 'Content-Type': type });
    const fail = (status: number, state: string, error: string): OaReply =>
      ({ status, headers: headers(state, 'application/json; charset=utf-8'), body: JSON.stringify({ ok: false, error }) });
    const note = (state: string, text: string): OaReply => ({ status: 200, headers: headers(state), body: `/* ${text} */\n` });
    const url = oaUpstream(path, opts.registry);
    if (!url) return ASSETS.has(path) ? note('off', OFF_NOTE) : fail(404, 'off', OFF_NOTE);
    const old = memo.get(url);
    const give = (h: Hit, state: string): OaReply => ({ status: 200, headers: headers(state), body: h.body });
    if (old && now() - old.at < OA_FRESH_MS) return give(old, 'ok');
    if (old) { void refresh(url).catch(() => {}); return give(old, 'stale'); }
    const recent = failed.get(url);
    if (recent && now() - recent.at < OA_RETRY_AFTER_FAIL_MS) {
      return ASSETS.has(path) ? note('error', `取不到 OA 公共端：${recent.msg}`) : fail(502, 'error', `取不到 OA 公共端：${recent.msg}`);
    }
    if (ASSETS.has(path)) {
      // 从没取到过：样式、脚本挡页面，最多等一会儿，到点先回说明注释，取数在后台接着走
      const pending = refresh(url);
      const timer = new Promise<null>((resolve) => { const t = setTimeout(() => resolve(null), blockingWaitMs); t.unref?.(); });
      try {
        const hit = await Promise.race([pending, timer]);
        if (hit) return give(hit, 'ok');
        pending.catch(() => {});
        return note('error', '正在取 OA 公共端，稍后刷新');
      } catch (e) {
        return note('error', `取不到 OA 公共端：${why(e)}`);
      }
    }
    try { return give(await refresh(url), 'ok'); } catch (e) { return fail(502, 'error', `取不到 OA 公共端：${why(e)}`); }
  };
}

const configured = loadConfig(OaSwitcherConfig).registry;
/** 本实例接没接 OA（配了注册表地址）：页面据此决定插不插切换器（index.ts 往 index.html 注入 <meta name="wm-oa-switcher">） */
export const oaSwitcherOn = (): boolean => configured !== null;
/** 本实例按启动配置用的那一个 */
export const oaSwitcher = createOaProxy({ registry: configured });
