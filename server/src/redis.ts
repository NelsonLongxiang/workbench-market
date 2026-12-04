/**
 * SOP 执行数据分层治理——状态层（Redis）客户端。
 * 这条连接也给别的域用：经共用状态层服务 `state`（services/state-layer.ts）取，键带各自的域前缀。
 *
 * 分层语义（用户定案）：
 *   - 状态层（Redis，生产 <REDIS_HOST>:<PORT>）：进行中 run 的热数据（防抖写、亚毫秒读）、
 *     活跃 run 索引；finish/abandon 后整体落 SQLite 并 EXPIRE 平滑淘汰。
 *   - 持久层（SQLite sop_runs 表）：真源。开 run 即插行；30s checkpoint；finish 整体落盘。
 *     Redis 不可达时（降级模式）所有写直落 SQLite，功能保全。
 *
 * 凭据纪律：URL 不进源码/git。解析顺序：
 *   process.env.REDIS_URL → DATA_DIR/redis.url 文件（一行 URL，gitignore）→ 无则降级模式。
 */
import * as redisDriver from 'redis';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './db.ts';
import { stateDomain } from './services/state-layer.ts';

const { createClient } = redisDriver;

function resolveUrl(): string | null {
  // PR#45 TEST 红修复：空串/纯空白一律归入「未设」（评审席干净环境 '' 挂死；本机 6379 兜底掩盖）
  const env = (process.env.REDIS_URL ?? '').trim();
  if (env) return env;
  try {
    const line = readFileSync(join(dataDir, 'redis.url'), 'utf8').trim();
    return line || null;
  } catch {
    return null;
  }
}

let client: ReturnType<typeof createClient> | null = null;
let degraded = true; // 未连上即降级；连接成功后翻转

export type RedisErrorKind = 'timeout' | 'auth_error' | 'connection_error';
export type RedisProbeErrorKind = RedisErrorKind | 'unconfigured' | 'ping_error';

type RedisErrorSummary = { kind: RedisErrorKind; at: string };

export interface RedisProbeResult {
  ok: boolean;
  configured: boolean;
  latencyMs: number | null;
  error: RedisProbeErrorKind | null;
}

const REDIS_PING_TIMEOUT_MS = 1000;
const REDIS_AUTH_ERROR_RE = /\b(?:NOAUTH|WRONGPASS|NOPERM)\b|ERR\s+AUTH\b|invalid\s+(?:username-password|password)/i;
const REDIS_CONN_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENOTFOUND', 'EHOSTUNREACH', 'EAI_AGAIN']);

let redisLastError: RedisErrorSummary | null = null;

function isTimeoutError(error: unknown): boolean {
  const driverTimeout = [redisDriver.ConnectionTimeoutError, redisDriver.SocketTimeoutError, redisDriver.TimeoutError]
    .some((ErrorType) => typeof ErrorType === 'function' && error instanceof ErrorType);
  if (driverTimeout) return true;
  return (error as { code?: unknown } | null)?.code === 'ETIMEDOUT';
}

function isAuthError(error: unknown): boolean {
  const msg = typeof (error as { message?: unknown } | null)?.message === 'string'
    ? (error as { message: string }).message
    : '';
  return msg !== '' && REDIS_AUTH_ERROR_RE.test(msg);
}

function classifyRedisError(error: unknown): RedisErrorKind {
  // Never retain or expose the driver error itself: its message, properties and stack are private.
  if (isTimeoutError(error)) return 'timeout';
  if (isAuthError(error)) return 'auth_error';
  return 'connection_error';
}

function classifyPingError(error: unknown, timedOut: boolean): RedisProbeErrorKind {
  if (timedOut || isTimeoutError(error)) return 'timeout';
  if (isAuthError(error)) return 'auth_error';
  const driverConn = [redisDriver.SocketClosedUnexpectedlyError, redisDriver.ClientClosedError]
    .some((ErrorType) => typeof ErrorType === 'function' && error instanceof ErrorType);
  const code = (error as { code?: unknown } | null)?.code;
  if (driverConn || (typeof code === 'string' && REDIS_CONN_ERROR_CODES.has(code)) || !redisHealthy()) {
    return 'connection_error';
  }
  return 'ping_error';
}

function recordRedisError(error: unknown): void {
  redisLastError = { kind: classifyRedisError(error), at: new Date().toISOString() };
}

export function startRedis(): void {
  const url = resolveUrl();
  if (!url) {
    console.warn('[redis] 未配置 REDIS_URL（且无 server/data/redis.url）——SOP 状态层降级：直写 SQLite');
    return;
  }
  client = createClient({ url });
  redisLastError = null;
  const connection = client;
  degraded = true;
  connection.on('ready', () => {
    if (client !== connection || !connection.isReady) return;
    const recovered = degraded;
    degraded = false;
    if (recovered) console.log('[redis] 状态层已就绪（SOP run 热数据走 Redis）');
  });
  const unavailable = () => { if (client === connection) degraded = true; };
  connection.on('reconnecting', unavailable);
  connection.on('end', unavailable);
  connection.on('error', (error) => {
    if (client !== connection) return;
    recordRedisError(error);
    if (!degraded) console.warn('[redis] 连接错误，进入降级模式（直写 SQLite）');
    degraded = true;
  });
  // Only ready events restore availability; a delayed initial Promise must not undo a newer error.
  void connection.connect().catch((error) => {
    if (client !== connection || !degraded) return;
    if (!redisLastError) recordRedisError(error);
    console.warn('[redis] 首连失败，降级模式（直写 SQLite）');
  });
}

/** 配了 Redis（不论此刻连没连上）。#466：热写标记按「配置了」判断，避免判断健康与发布之间 Redis 恰好恢复的窄窗 */
export function redisConfigured(): boolean {
  return client !== null;
}

export function redisHealthy(): boolean {
  return !degraded && client !== null && client.isReady;
}

/** Public health observation only: synchronous, no Redis command, wait, or retry. */
export function redisHealthSignal(): { redis: 'ok' | 'down'; redis_configured: boolean; redis_last_error: RedisErrorSummary | null } {
  return {
    redis: redisHealthy() ? 'ok' : 'down',
    redis_configured: redisConfigured(),
    redis_last_error: redisLastError ? { ...redisLastError } : null,
  };
}

/**
 * Read-only Redis liveness/auth probe on the existing connection (bounded timeout, no new client or reconnect wait).
 * Returns strictly allowlisted fields `{ ok, configured, latencyMs, error }`; never exposes URLs, hosts, or credentials.
 */
export async function redisPingProbe(timeoutMs = REDIS_PING_TIMEOUT_MS): Promise<RedisProbeResult> {
  if (!redisConfigured()) {
    return { ok: false, configured: false, latencyMs: null, error: 'unconfigured' };
  }
  const conn = client;
  if (!conn || !redisHealthy()) {
    return { ok: false, configured: true, latencyMs: null, error: redisLastError?.kind ?? 'connection_error' };
  }
  const boundMs = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(Math.trunc(timeoutMs), 5000)
    : REDIS_PING_TIMEOUT_MS;
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const pingPromise = Promise.resolve().then(() => (conn as unknown as { ping: () => Promise<unknown> }).ping());
    pingPromise.catch(() => {});
    const reply = await Promise.race([
      pingPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(new Error('redis_ping_timeout')); }, boundMs);
      }),
    ]);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (reply === 'PONG') {
      return { ok: true, configured: true, latencyMs, error: null };
    }
    return { ok: false, configured: true, latencyMs, error: 'ping_error' };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const kind = classifyPingError(error, timedOut);
    if (kind === 'timeout' || kind === 'auth_error' || kind === 'connection_error') {
      redisLastError = { kind, at: new Date().toISOString() };
    }
    return { ok: false, configured: true, latencyMs, error: kind };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 共用状态层（services/state-layer.ts）取这条连接：连着时给，降级态给 null。SOP 执行实例和别的域用的是同一条 */
export function redisClient(): unknown {
  return redisHealthy() ? client : null;
}

/** 随根上下文停：断开这条连接，之后一律降级（读写回落 SQLite）。没配 Redis 时什么都不做 */
export function stopRedis(): void {
  const c = client as unknown as { destroy?: () => void } | null;
  client = null;
  degraded = true;
  redisLastError = null;
  try { c?.destroy?.(); } catch { /* 断开失败也当已停：之后不再用这条连接 */ }
}

// —— 领域函数：降级态一律 no-op / 返回空，调用方据此回落 SQLite ——

export interface RunMeta {
  slug: string; version: number; status: string; started_by: string; updated_at: number;
}

// SOP 执行实例的热态经共用状态层的 sop 句柄（services/state-layer.ts）：只碰 wm:sop: 开头的键。连接和健康状态仍在本文件
const sop = () => stateDomain('sop');
const kData = (id: number) => `wm:sop:run:${id}:data`;
const kMeta = (id: number) => `wm:sop:run:${id}:meta`;
const kActive = 'wm:sop:runs:active';

/** Legacy step adapter; callers must supply the current durable SQLite checkpoint. */
export async function runStateSave(id: number, meta: RunMeta, stepKey: string, value: unknown, checkpoint: string): Promise<boolean> {
  const hot = await runStateRead(id, checkpoint);
  return runStateRestore(id, meta, { ...(hot.kind === 'hit' ? hot.data : {}), [stepKey]: value }, checkpoint);
}

/** One atomic field binds the whole hot snapshot to its durable SQLite generation. */
export async function runStateRestore(id: number, meta: RunMeta, data: Record<string, unknown>, checkpoint: string): Promise<boolean> {
  const c = sop().ops(); // 不通、没配都是 null
  if (!c || typeof checkpoint !== 'string' || checkpoint.length !== 64) return false;
  try {
    await c.hSet(kMeta(id), { slug: meta.slug, version: String(meta.version), status: meta.status, started_by: meta.started_by, updated_at: String(meta.updated_at) });
    // Never refresh a base marker separately from its data: a later HSET failure could bless old fields.
    if (meta.status === 'running') await c.sAdd(kActive, String(id));
    await c.hSet(kData(id), '__wm_snapshot_v2', JSON.stringify({ format: 2, checkpoint, meta, data })); // publication is last; failed metadata/index writes never publish rejected data
    return true;
  } catch { return false; }
}

/**
 * #442 读热态的五种结果，调用方据此区分：
 *   off  未配置 Redis（纯 SQLite）；down 配了但没连上；error 连着但这次读出错；
 *   miss 没有热态，或是旧格式/残缺/校验点对不上的快照（SQLite 为准）；hit 读到当前一代的热态。
 * down/error 时 Redis 里可能还有已确认、尚未落 SQLite 的写入，调用方不能把它当成 miss。
 */
export type RunStateRead =
  | { kind: 'off' | 'down' | 'error' | 'miss' }
  | { kind: 'hit'; meta: RunMeta; data: Record<string, unknown> };
export async function runStateRead(id: number, checkpoint: string): Promise<RunStateRead> {
  if (!sop().configured()) return { kind: 'off' };
  const c = sop().ops();
  if (!c) return { kind: 'down' };
  if (typeof checkpoint !== 'string' || checkpoint.length !== 64) return { kind: 'miss' };
  let d: Record<string, string>;
  try {
    d = await c.hGetAll(kData(id));
  } catch { return { kind: 'error' }; }
  let snapshot: { format?: unknown; checkpoint?: unknown; meta?: RunMeta; data?: unknown } | null;
  try { snapshot = JSON.parse(d.__wm_snapshot_v2 ?? 'null'); } catch { return { kind: 'miss' }; }
  if (snapshot?.format !== 2 || snapshot.checkpoint !== checkpoint || !snapshot.meta || typeof snapshot.meta.slug !== 'string' || !snapshot.data || typeof snapshot.data !== 'object' || Array.isArray(snapshot.data)) return { kind: 'miss' };
  return { kind: 'hit', meta: snapshot.meta, data: snapshot.data as Record<string, unknown> };
}

/** finish/abandon：退出活跃索引 + 热态 status 同步为最终态 + 条目 1h 平滑淘汰（SQLite 已是真源；热态必须同步最终态，否则 TTL 窗口内热读拿到过期 running） */
export async function runStateRetire(id: number, finalStatus = 'finished'): Promise<boolean> {
  const c = sop().ops();
  if (!c) return false;
  try {
    await c.sRem(kActive, String(id));
    await c.hSet(kMeta(id), 'status', finalStatus);
    await c.expire(kMeta(id), 3600);
    await c.expire(kData(id), 3600);
    return true;
  } catch {
    return false;
  }
}

/** 活跃 run 索引（驾驶舱「我的进行中」热路径） */
export async function runActiveIds(): Promise<number[]> {
  const c = sop().ops();
  if (!c) return [];
  try {
    const ids = await c.sMembers(kActive);
    return ids.map(Number).filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}
