/** #292 M1 面（surface）：同一个 express app 挂在多个端口上，每个端口一个面。
 *  - market（PORT，默认 9800）：业务面，照旧承载 /go、/sop、/apps、/tasks 及扩展页面等；**不接受浏览器发来的管理写**；
 *  - control（WM_CONTROL_PORT，默认 9801；设 0 关闭）：管理控制面，口令只在这里输入和使用，不承载任何不可信内容。
 *  #291 的内容 listener 也从这里注册（registerSurface），不另写一套 listen。
 *
 *  权威来源：面只按 **req.socket.localPort** 判（内核给的、客户端改不了），不看 Host、不看 X-Forwarded-*。
 *  Host 只用于拼显示链接与 Origin 比对；内容面若需按 Host 选 target，由内容模块自己在本面内做白名单。
 *  WS upgrade 不经过 Express：调用方在每个 server 上挂 'upgrade'，用 surfaceOf(req) 同样判面（req.socket 照样可用）。 */
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Express } from 'express';
import { defineConfig, loadConfig } from './config.ts';

export type SurfaceName = 'market' | 'control' | (string & {});
type Registered = { name: SurfaceName; port: number; server: Server };
const surfaces: Registered[] = [];

const publicMarketConfig = defineConfig(env => {
  const raw = env.MARKET_PUBLIC_URL?.trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    return { origin: url.origin, host: url.host };
  } catch { return null; }
});
const publicMarket = loadConfig(publicMarketConfig);
export const marketPublicOrigin = (): string | null => publicMarket?.origin ?? null;

/**
 * 经入口网关访问业务面的别名地址（MARKET_ALIAS_URLS，逗号分隔）：只收不带路径、查询、账号口令的 https 站点地址，别的值拒绝启动。
 * 浏览器从别名来的请求——Origin 正好是某个别名、Host 也正好是它——在业务面算本站来源，和直连同一个口径；控制面不认。
 * 只管来源判断：链接、回调、A2A 名片照旧按 MARKET_PUBLIC_URL。用途：内网统一入口网关（如 OA 切换器的本地域名）转进来的访问，
 * 网关保留原始的 Host 和 Origin，监听端口和浏览器看到的端口不一样，按端口比的同源判断认不出来。
 */
export const MarketAliasConfig = defineConfig((env) => {
  const raw = env.MARKET_ALIAS_URLS?.trim();
  if (!raw) return [] as { origin: string; host: string }[];
  return raw.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    let u: URL;
    try { u = new URL(x); } catch { throw new Error(`MARKET_ALIAS_URLS 里的「${x}」不是地址`); }
    if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
      throw new Error(`MARKET_ALIAS_URLS 只收不带路径、查询、账号口令的 https 站点地址：「${x}」`);
    }
    return { origin: u.origin, host: u.host.toLowerCase() };
  });
});
const marketAliases = loadConfig(MarketAliasConfig);
/** 配置的别名站点（启动自检用：拿第一个造「Host 是别名、Origin 是外站」的请求） */
export const marketAliasOrigins = (): readonly string[] => marketAliases.map((a) => a.origin);
/** 这个请求是不是从别名来的：业务面，Origin 和 Host 都正好对上同一个别名 */
export function fromMarketAlias(req: IncomingMessage): boolean {
  if (!marketAliases.length || surfaceOf(req) !== 'market') return false;
  const origin = String(req.headers.origin ?? ''), host = String(req.headers.host ?? '').toLowerCase();
  return marketAliases.some((a) => origin === a.origin && host === a.host);
}

/** 读端口配置：WM_CONTROL_PORT 缺省不开（属主 2026-11-02 撤销 #292 M1 控制面强制：管理写凭口令或 Odoo 管理员在业务面即可）；
 *  显式给端口才开一个可选的独立管理端口；'0' 或与业务端口相同 → 不开 */
export function surfacePorts(env: NodeJS.ProcessEnv = process.env): { market: number; control: number | null } {
  const market = Number(env.PORT) || 9800;
  const raw = String(env.WM_CONTROL_PORT ?? '').trim();
  const n = raw === '' ? 0 : Number(raw);
  const control = Number.isInteger(n) && n > 0 && n < 65536 && n !== market ? n : null;
  return { market, control };
}

/** 在 port 上挂一个面（同一个 app）；返回 server，调用方自己挂 upgrade / close。
 *  host 可选：只监听该地址（如内容面绑专用内容 IP）；缺省与原来一样监听全部接口。
 *  判面仍只看 localPort，所以同一端口不能在两个地址上注册成不同的面。 */
export function registerSurface(app: Express, name: SurfaceName, port: number, onListen?: () => void, host?: string): Server {
  if (surfaces.some((s) => s.port === port)) throw new Error(`端口 ${port} 已注册为面 ${surfaces.find((s) => s.port === port)!.name}`);
  const server = host ? app.listen(port, host, onListen) : app.listen(port, onListen);
  surfaces.push({ name, port, server });
  trackInflight(server);
  // 业务面绑不上时由启动自检拒绝启动（reason 只写 surface-not-listening），这里补一行带错误码的原因（如 EADDRINUSE）便于排查
  if (name === 'market') server.on('error', (e) => console.error(`[surfaces] 业务面监听 ${host ?? '*'}:${port} 失败：${String((e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? e)}`));
  if (name !== 'market') {
    // 附属面绑不上（端口被占等）：告警并撤销该面，业务面照常；控制面缺席时浏览器管理写一律拒绝（fail closed）
    server.on('error', (e) => {
      console.warn(`[surfaces] 面 ${name} 监听 ${host ?? '*'}:${port} 失败，已撤销：${String((e as Error)?.message ?? e)}`);
      const i = surfaces.findIndex((x) => x.server === server);
      if (i >= 0) surfaces.splice(i, 1);
    });
  }
  return server;
}

export function surfaceOf(req: IncomingMessage): SurfaceName | null {
  const port = req.socket?.localPort;
  return surfaces.find((s) => s.port === port)?.name ?? null;
}

export function surfacePort(name: SurfaceName): number | null {
  return surfaces.find((s) => s.name === name)?.port ?? null;
}

export function allSurfaceServers(): Server[] {
  return surfaces.map((s) => s.server);
}

/** 各面上还没答完的请求，停机时等的就是它们 */
const inflight = new Set<ServerResponse>();
let draining = false;
function trackInflight(server: Server): void {
  server.prependListener('request', (_req, res) => {
    inflight.add(res);
    res.once('close', () => inflight.delete(res));
    if (draining) res.setHeader('Connection', 'close'); // 停机中，老连接上又来的请求照答，答完断开这条连接
  });
}
/** 挂着的通知流：自己的（GET /mcp）和经门户转的，都不会自己结束 */
const isEventStream = (res: ServerResponse): boolean => res.headersSent && String(res.getHeader('content-type') ?? '').startsWith('text/event-stream');

/**
 * 停机：不再接新连接，等正在办的请求答完，最多等 limitMs。
 * 通知流和 WebSocket 不等（等它们就永远等不完），进程退出时一起断。
 * 交回没等到的请求数；0 是都答完了。
 */
export async function drainSurfaces(limitMs: number): Promise<number> {
  draining = true;
  for (const server of allSurfaceServers()) server.close();
  const waiting = () => [...inflight].filter((res) => !isEventStream(res)).length;
  const end = Date.now() + limitMs;
  while (waiting() > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return waiting();
}

/** 浏览器标记：现代浏览器的非 GET/HEAD 请求一律带 Origin；Sec-Fetch-Site 只在 https/回环时有，作补充。
 *  不看 Sec-Fetch-Mode：Node 自带 fetch（undici）默认发 `sec-fetch-mode: cors`，会把本机脚本误判成浏览器。 */
export function browserMarked(req: IncomingMessage): boolean {
  const h = req.headers;
  return h.origin !== undefined || h['sec-fetch-site'] !== undefined;
}

/** 经过（同机）反代：带 X-Forwarded-For / Forwarded / X-Real-IP 的一律不算本机直连 */
export function forwarded(req: IncomingMessage): boolean {
  const h = req.headers;
  return h['x-forwarded-for'] !== undefined || h.forwarded !== undefined || h['x-real-ip'] !== undefined;
}

/** 本机直连：socket 对端是回环地址，且没有反代转发头（同机 nginx 转进来的远程请求不算） */
export function rawLoopback(req: IncomingMessage): boolean {
  const ip = String(req.socket?.remoteAddress ?? '');
  return (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') && !forwarded(req);
}

/** 直连仍按监听端口判。业务路由可以接受部署方配置的公共来源，来源信任与监听面均不取自转发头。 */
export function originIsThisSurface(req: IncomingMessage, allowPublicMarket = false): boolean {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return false;
  if (allowPublicMarket && publicMarket && surfaceOf(req) === 'market' &&
      origin === publicMarket.origin && req.headers.host === publicMarket.host) return true;
  if (fromMarketAlias(req)) return true; // 经入口网关的别名（MARKET_ALIAS_URLS）：和直连同一个口径
  try {
    const u = new URL(String(origin));
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    return u.host === String(req.headers.host ?? '') && port === req.socket?.localPort;
  } catch { return false; }
}

/** 公共地址只由启动配置和真实 Origin/Host 声明识别，反代头不参与。 */
export function addressesPublicMarketHttps(req: IncomingMessage): boolean {
  return !!publicMarket?.origin.startsWith('https://') &&
    (req.headers.host?.toLowerCase() === publicMarket.host || req.headers.origin === publicMarket.origin);
}

/** 明确面向公共 HTTPS 的业务确认。非公共直连仍由原路由校验。 */
export function publicBusinessConfirmationOrigin(req: IncomingMessage): 'local' | 'public' | 'denied' {
  if (!publicMarket?.origin.startsWith('https://')) return 'local';
  if (fromMarketAlias(req)) return 'local'; // 内网入口网关的别名和直连同一个口径：回到路由原有的检查
  const { host, origin } = req.headers;
  const addressedPublic = addressesPublicMarketHttps(req);
  if (!addressedPublic && !origin && (browserMarked(req) || (req.headers.cookie && !rawLoopback(req)))) return 'denied';
  if (!addressedPublic) return req.headers.cookie && forwarded(req) ? 'denied' : 'local';
  const site = req.headers['sec-fetch-site'];
  return surfaceOf(req) === 'market' && host === publicMarket.host && origin === publicMarket.origin && (site === undefined || site === 'same-origin')
    ? 'public' : 'denied';
}

/** 给浏览器显示的另一面地址（只用请求里的主机名拼链接，不据此做任何授权） */
export function surfaceUrl(req: IncomingMessage, name: SurfaceName): string | null {
  const port = surfacePort(name);
  if (!port) return null;
  const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
  if (!/^[A-Za-z0-9.\-[\]:]+$/.test(host)) return null;
  return `http://${host}:${port}`;
}
