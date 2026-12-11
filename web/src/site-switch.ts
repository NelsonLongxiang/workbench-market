/** 左上角的「工作台 / 数据中心」切换：数据中心是部署方另起的一套系统，地址由构建参数 WM_DATA_CENTER_URL 给（前端读 VITE_WM_DATA_CENTER_URL）。
 *  没给、写错或不是 http(s)、带账号密码的地址，一律不显示切换（外壳回到只有品牌行）。纯函数：scripts/site-switch-unit.mjs 直接测。 */
export function dataCenterHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || /\s/.test(s)) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u.href;
}
