/**
 * 设置读出去的样子，分两级：
 *   · 管理员（口令或管理员登录，同源）和本机命令行：全部设置，但**凭据类的值一律不出**——只说有没有（'****' 或空串）。
 *     凭据类：键名以 token、secret、password、passwd、api_key、apikey 结尾的（开关类的例外见 FLAG_KEYS），
 *     加上 MCP 上游的 headers 值。管理口令的哈希整项剔除。
 *   · 内部簿记值（BOOKKEEPING_KEYS）不是设置：任何一级都不给，也不进导出文件。
 *   · 别人（登录的员工；登录门关着时的匿名）：只给一张白名单（PUBLIC_KEYS）——巡检参数和几个开关。
 *     内网地址（MCP 上游、A2A 对端、LayerFS 服务地址）和凭据都不给。
 * 导出（掩码的和带 reveal 的）用管理员那一级：凭据类的值不进导出文件。
 */
import { ADMIN_TOKEN_KEY } from './services/setting.ts';

/** 存在 settings 表里、但不是「设置」的内部簿记值：进程自己记的事实，人不该改，换一个实例也不该带过去。
 *  管理员那一级是「全部给出」，所以不放进来就会出现在设置页和导出文件里（#1587 第 2 片：起算日就这样漏了出去，
 *  是路线回放报出来的——导出和设置两个域的应答多了一个谁也不该动的键）。 */
export const BOOKKEEPING_KEYS: ReadonlySet<string> = new Set([
  'app_files_stale_since_epoch', // #1587 第 2 片：台文件久未使用的起算日（db.ts 加列时写一次）
]);

/** 别人能看到的设置：巡检参数和开关 */
export const PUBLIC_KEYS: readonly string[] = ['health_interval_seconds', 'health_timeout_ms', 'health_concurrency', 'dispatch_sorting_enabled', 'run_upload_require_token', 'patrol_armed_at'];
/** 名字像凭据、其实是开关的键：照常给值 */
const FLAG_KEYS: ReadonlySet<string> = new Set(['run_upload_require_token']);
const SECRET_RE = /(^|_)(token|secret|password|passwd|api_?key)$/i;

/** 这个键的值是不是凭据 */
export const isSecretKey = (key: string): boolean => !FLAG_KEYS.has(key) && SECRET_RE.test(key);

/** 管理员看到的设置：全部，凭据类的值只说有没有，MCP 上游的 headers 值掩掉，管理口令哈希和内部簿记值剔除 */
export function settingsForAdmin(settings: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (k === ADMIN_TOKEN_KEY || BOOKKEEPING_KEYS.has(k)) continue;
    out[k] = isSecretKey(k) ? (v ? '****' : '') : v;
  }
  const raw = out.mcp_upstreams;
  if (!raw) return out;
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return { ...out, mcp_upstreams: '' };
    const masked = arr.map((u: { headers?: unknown } & Record<string, unknown>) => ({
      ...u,
      headers: u?.headers && typeof u.headers === 'object' ? Object.fromEntries(Object.keys(u.headers as object).map((h) => [h, '****'])) : {},
    }));
    return { ...out, mcp_upstreams: JSON.stringify(masked) };
  } catch {
    return { ...out, mcp_upstreams: '' };
  }
}

/** 别人看到的设置：只有白名单里的 */
export function settingsForPublic(settings: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of PUBLIC_KEYS) if (k in settings) out[k] = settings[k];
  return out;
}

/**
 * 启动时的自检：拿真实的设置跑一遍两级出口，凭据类的值（和 MCP 上游 headers 的值）出现在任何一级里就算漏了；
 * 内部簿记值（BOOKKEEPING_KEYS）的键名出现在任何一级里同样算漏——它不是凭据，但也不该出现在设置页和导出里。
 * 返回漏了的键名（不带值）；空数组是没漏。views 留给测试换成故意漏的出口
 */
export function settingsViewsLeak(
  settings: Record<string, string>,
  views: readonly ((s: Record<string, string>) => Record<string, string>)[] = [settingsForPublic, settingsForAdmin],
): string[] {
  const secrets: [string, string][] = Object.entries(settings).filter(([k, v]) => isSecretKey(k) && v.length >= 4).map(([k, v]) => [k, v]);
  try {
    const ups = JSON.parse(settings.mcp_upstreams || '[]');
    if (Array.isArray(ups)) for (const u of ups) for (const v of Object.values((u?.headers ?? {}) as Record<string, unknown>)) if (typeof v === 'string' && v.length >= 4 && v !== '****') secrets.push(['mcp_upstreams.headers', v]);
  } catch { /* 不是 JSON：出口也给空 */ }
  const leaked = new Set<string>();
  for (const view of views) {
    const shown = view(settings);
    const out = JSON.stringify(shown);
    for (const [k, v] of secrets) if (out.includes(v)) leaked.add(k);
    for (const k of Object.keys(shown)) if (BOOKKEEPING_KEYS.has(k)) leaked.add(k);
  }
  return [...leaked].sort();
}
