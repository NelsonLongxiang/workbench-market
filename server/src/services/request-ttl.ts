/**
 * 权限申请没人处理的总期限：会话申请 MCP 工具（mcp_access_requests）和申请台（bench_mcp_requests）同一个期限、同一句话。
 * WM_BENCH_REQUEST_TTL_HOURS，缺省 72 小时，1～720；启动时读一次（requestTtlConfig），不合法拒绝启动。
 *
 * 到期还没定的申请标成「失效：没有人处理」：申请的会话查状态时看得到这个结局（status = expired），「等你拍板」里那条也一起消失。
 * 库里存成驳回（status = rejected、decided_by = system、note 是这句话）：表上的取值约束不用改；对外由 outcomeOf 换成 expired。
 */
export const REQUEST_TTL_DEFAULT_HOURS = 72;
export const EXPIRED_NOTE = '失效：没有人处理';
let hours = REQUEST_TTL_DEFAULT_HOURS;
export function requestTtlConfig(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.WM_BENCH_REQUEST_TTL_HOURS ?? '').trim();
  if (raw === '') return REQUEST_TTL_DEFAULT_HOURS;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1 || n > 720) throw new Error(`WM_BENCH_REQUEST_TTL_HOURS 要是 1～720 的整数（小时），现在是 ${JSON.stringify(raw)}`);
  return n;
}
export function setRequestTtlHours(n: number): void { hours = n; }
export const requestTtlHours = (): number => hours;
/** 这个时刻（毫秒）及之前提的、还没定的，都到期了 */
export const requestDueBefore = (at: number): number => at - hours * 3_600_000;
/** 对外的结局：系统按期限收掉的是 expired；人驳回的一律 rejected，理由正好写成那句话也一样 */
export const outcomeOf = (r: Record<string, unknown>): string =>
  (String(r.status) === 'rejected' && String(r.decided_by) === 'system' && String(r.note) === EXPIRED_NOTE ? 'expired' : String(r.status));
