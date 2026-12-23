/**
 * 大结果给引用（渐进开放第 5 步，docs/productization/16-progressive-capability-access.md）的阈值和期限，分段读一段多长、怎么留痕。
 *
 * 生产上固定：结果（紧凑 JSON）超过 64 KB 就换成引用，引用 15 分钟过期。
 * WM_MCP_RESULT_LIMITS（inline=<字节>,ttl=<毫秒>）只给测试调小用：只在 NODE_ENV=test 时认；
 * 别的环境设了它就拒绝启动——不让生产上悄悄把阈值关掉或放大。写法不对也拒绝启动。
 */
import { defineConfig, loadConfig } from './config.ts';

export type McpResultLimits = { inline: number; ttl: number };
export const MCP_RESULT_DEFAULTS: McpResultLimits = { inline: 64 * 1024, ttl: 15 * 60_000 };

export const Config = defineConfig((env): McpResultLimits => {
  const raw = String(env.WM_MCP_RESULT_LIMITS ?? '');
  if (!raw) return MCP_RESULT_DEFAULTS;
  if (env.NODE_ENV !== 'test') throw new Error('[mcp] 拒绝启动：WM_MCP_RESULT_LIMITS 只给测试用（NODE_ENV=test），生产上不要设');
  const m = /^inline=(\d{1,9}),ttl=(\d{1,9})$/.exec(raw.trim());
  if (!m || Number(m[1]) < 1 || Number(m[2]) < 1) throw new Error('[mcp] 拒绝启动：WM_MCP_RESULT_LIMITS 写成 inline=<字节>,ttl=<毫秒>');
  return { inline: Number(m[1]), ttl: Number(m[2]) };
});

/** 启动时取一次 */
export const MCP_RESULT_LIMITS: McpResultLimits = loadConfig(Config);

/** result_read 一段缺省多少字符（聊天客户端放得下），写明 length 时最多多少（在代码里循环读的写大，少来回） */
export const MCP_RESULT_READ_DEFAULT = 32768;
export const MCP_RESULT_READ_MAX = 1024 * 1024;

/**
 * 分段读的留痕：同一行（key 是结果编号加审计行里的各列）只写一次。一份几 MB 的结果要读上百段，逐段都写，审计里就只剩它了，库也跟着长。
 * 写成了才算写过：write 抛错就照样抛出去，下一次还会再写。
 * 只放在内存里，和结果同寿命，最多 5000 条、满了丢最旧的：进程重启或者被丢掉，后果是多写一行，不会漏写。
 */
const seen = new Map<string, number>();
const SEEN_MAX = 5000;
export function auditReadOnce(key: string, now: number, write: () => void): void {
  for (const [k, at] of seen) { // 先进先出，前面的最旧
    if (now - at < MCP_RESULT_LIMITS.ttl && seen.size < SEEN_MAX) break;
    seen.delete(k);
  }
  if (seen.has(key)) return;
  write();
  seen.set(key, now);
}
