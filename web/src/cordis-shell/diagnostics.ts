/**
 * #1108 U3b：外壳自检未通过的本机记录（设置页在次数大于 0 时显示）。
 *
 * 只记次数、最近一次的判定、原因代号和时刻——没有身份、凭据或业务数据。只在本浏览器里，不上报服务端。
 * 这不是外壳的呈现 store（那个不持久化）。浏览器不给用本地存储时当作没有记录，不影响启动。
 */
export const SHELL_SELF_CHECK_KEY = 'wm.shell.selfcheck.v1';
const MAX_REASONS = 8;
const MAX_REASON_LENGTH = 160;

export type ShellSelfCheckStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface ShellSelfCheckRecord {
  readonly failures: number;
  readonly lastStatus: 'fail' | 'unverified' | null;
  readonly lastReasons: readonly string[];
  readonly lastAt: string | null;
}

const NONE: ShellSelfCheckRecord = Object.freeze({ failures: 0, lastStatus: null, lastReasons: Object.freeze([]), lastAt: null });

export function readShellSelfCheck(storage: ShellSelfCheckStorage | null): ShellSelfCheckRecord {
  try {
    const raw = JSON.parse(storage?.getItem(SHELL_SELF_CHECK_KEY) ?? 'null') as Partial<ShellSelfCheckRecord> | null;
    if (!raw || !Number.isSafeInteger(raw.failures) || (raw.failures as number) < 0) return NONE;
    return {
      failures: raw.failures as number,
      lastStatus: raw.lastStatus === 'fail' || raw.lastStatus === 'unverified' ? raw.lastStatus : null,
      lastReasons: Array.isArray(raw.lastReasons) ? raw.lastReasons.filter((r): r is string => typeof r === 'string') : [],
      lastAt: typeof raw.lastAt === 'string' ? raw.lastAt : null,
    };
  } catch {
    return NONE;
  }
}

export function recordShellSelfCheckFailure(
  storage: ShellSelfCheckStorage | null,
  failure: { readonly status: 'fail' | 'unverified'; readonly reasons: readonly string[]; readonly at: string },
): void {
  try {
    storage?.setItem(SHELL_SELF_CHECK_KEY, JSON.stringify({
      failures: readShellSelfCheck(storage).failures + 1,
      lastStatus: failure.status,
      lastReasons: failure.reasons.slice(0, MAX_REASONS).map((r) => r.slice(0, MAX_REASON_LENGTH)),
      lastAt: failure.at,
    }));
  } catch { /* 记不下来不影响启动 */ }
}
