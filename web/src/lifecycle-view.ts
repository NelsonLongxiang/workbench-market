import type { LcObject, LcType } from './home-view';

export type LifecycleReply = {
  status: number;
  body: unknown;
  identityDown?: boolean;
  retryAt?: number;
  requestId?: string;
};
type FailureKind = 'not-installed' | 'unavailable' | 'unknown' | 'login' | 'forbidden' | 'identity-down';
export type LifecycleFailure = { kind: FailureKind; retryAt?: number; requestId?: string; code?: string };
export type LifecycleTime = { asOf?: string; lastOk?: string; stale: boolean };
type LifecycleSnapshot<T> = { value: T; time: LifecycleTime };
export type LifecycleResult<T> = LifecycleFailure | (LifecycleSnapshot<T> & { kind: 'ok' | 'stale' });

/** A complete stale reply is a historical snapshot even on the first request — but only when it says when it last
 *  succeeded (last_ok). A stale reply without last_ok is a source that never succeeded: its zeros are not a
 *  "last successful result" and its as_of is when the snapshot was built, not a success time (#1088). */
export function historicalLifecycleSnapshot<T>(result: LifecycleResult<T> | null, lastGood: LifecycleSnapshot<T> | null): LifecycleSnapshot<T> | null {
  if (result?.kind !== 'stale') return null;
  if (!result.time.lastOk) return lastGood;
  if (!lastGood) return result;
  // Compare the effective data times when both are known. On a tie, keep the
  // last complete live read, which may cover more than the degraded source.
  const asOf = result.time.asOf ?? result.time.lastOk;
  const lastAsOf = lastGood.time.asOf ?? lastGood.time.lastOk;
  return asOf && (!lastAsOf || Date.parse(asOf) > Date.parse(lastAsOf)) ? result : lastGood;
}
/** #1088 上次成功的时刻：过期快照只认 last_ok；本次会话里成功读过的（不 stale）才用它的数据时点 as_of */
export function lifecycleSuccessTime(time: LifecycleTime): string | undefined {
  return time.lastOk ?? (time.stale ? undefined : time.asOf);
}
export type LifecycleRead = (path: string) => Promise<LifecycleReply>;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function lifecycleRetryAt(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const value = header.trim();
  const deadline = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isSafeInteger(deadline) && deadline > now ? deadline : undefined;
}

/** #1088 重试按钮的字：没有 Retry-After 或已到时写「重试」；还没到时倒数，90 秒以内按秒、以上按分钟（向上取整） */
export function lifecycleRetryLabel(retryAt: number | undefined, now = Date.now()): string {
  if (!retryAt || now >= retryAt) return '重试';
  const seconds = Math.ceil((retryAt - now) / 1000);
  return seconds <= 90 ? seconds + ' 秒后可重试' : Math.ceil(seconds / 60) + ' 分钟后可重试';
}

/** #1088 最近一次读完（不论成败）的本地时刻，让人看得出点了重试确实又试了一次 */
export function lifecycleAttemptText(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms)) return null;
  const at = new Date(ms);
  return '最后尝试 ' + String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
}

function knownTime(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function freshness(payload: Record<string, unknown>, data = payload): LifecycleTime {
  const staleCount = record(data.summary)?.sources_stale;
  return {
    asOf: knownTime(data.as_of) ?? knownTime(payload.as_of),
    lastOk: knownTime(data.last_ok ?? data.last_ok_at) ?? knownTime(payload.last_ok ?? payload.last_ok_at),
    stale: payload.stale === true || data.stale === true || (count(staleCount) && staleCount > 0)
      || (Array.isArray(data.sources) && data.sources.some((source) => record(source)?.stale === true)),
  };
}

/** reason 里「denied：」后面只认这些已知的生命周期拒绝码；表外的大写文字（可能是令牌样内容）一律不显示，只留外层码（#1337 评审 F1）。
 *  扩展新增拒绝码时在这里加 */
export const LIFECYCLE_DENIAL_CODES: ReadonlySet<string> = new Set(['NOT_REGISTERED']);
/** 外层码（code / error.code / error）只照出这几个已知码：就是下面 response() 判「不可用」认的那两个。
 *  表外但格式像码的，只写「（未登记的错误码）」，不照出原值——32 位十六进制、令牌样小写串都可能落在格式里（#1337 复审 7478461858 非阻断）。
 *  扩展新增外层码时在这里加 */
export const LIFECYCLE_OUTER_CODES: ReadonlySet<string> = new Set(['lc_unavailable', 'NOT_REGISTERED']);
export const UNLISTED_CODE_TEXT = '（未登记的错误码）';
/** 先按单一大小写标识符过滤（不带连字符、空格和混写）；再看允许表，表外的值不照出 */
const CODE_TOKEN = /^(?:[a-z][a-z0-9_]{2,39}|[A-Z][A-Z0-9_]{2,39})$/;
/** #1088 给管理员看的错误码：只取应答里的码（code / error.code / error）和 reason 里「denied：」后面的内层码。
 *  两者都只照出允许表里的已知码：外层表外写「（未登记的错误码）」，内层表外不显示；不带 reason 原文和上游正文。
 *  取不到返回 undefined。只在「不可用」态带上（见 response） */
export function lifecycleFailureCode(body: unknown): string | undefined {
  const b = record(body);
  if (!b) return undefined;
  const raw = [b.code, record(b.error)?.code, b.error].find((v): v is string => typeof v === 'string' && CODE_TOKEN.test(v));
  const outer = raw === undefined ? undefined : LIFECYCLE_OUTER_CODES.has(raw) ? raw : UNLISTED_CODE_TEXT;
  const match = typeof b.reason === 'string' ? /denied[：:]\s*([A-Z][A-Z0-9_]{2,39})(?=$|[\s,;)，；。）])/.exec(b.reason)?.[1] : undefined;
  const inner = match && LIFECYCLE_DENIAL_CODES.has(match) ? match : undefined;
  if (outer === UNLISTED_CODE_TEXT && inner) return inner;
  if (outer && inner && inner !== outer) return outer + '（' + inner + '）';
  return outer ?? inner;
}

function response(reply: LifecycleReply, legacyStages = false): LifecycleFailure | { kind: 'json'; value: Record<string, unknown> } {
  const { status, identityDown, retryAt, requestId } = reply;
  const body = record(reply.body);
  const code = body?.code ?? record(body?.error)?.code ?? body?.error;
  const failureCode = lifecycleFailureCode(body);
  // 码只跟「不可用」走：它已由 503 或已知生命周期码判定；未知态的 error 可能是任意文字，不带
  const fail = (kind: FailureKind): LifecycleFailure => ({ kind, retryAt, requestId, ...(kind === 'unavailable' && failureCode ? { code: failureCode } : {}) });
  if (status === 401) return fail('login');
  if (status === 403) return fail('forbidden');
  if (identityDown) return fail('identity-down');
  if (status === 404 && body) return fail('not-installed');
  if (status === 503 || code === 'lc_unavailable' || code === 'NOT_REGISTERED') return fail('unavailable');
  if (status !== 200 || !body || (body.ok !== true && !(legacyStages && body.ok === undefined))) return fail('unknown');
  return { kind: 'json', value: body };
}

const unknown = (reply?: LifecycleReply): LifecycleFailure => ({ kind: 'unknown', requestId: reply?.requestId });

function homepageType(value: unknown): value is LcType {
  const type = record(value);
  return !!type && text(type.type) && text(type.name) && type.panorama_row === true
    && Array.isArray(type.flags) && type.flags.every((value) => { const flag = record(value); return text(flag?.code) && text(flag?.name); })
    && Array.isArray(type.stages) && type.stages.length > 0 && type.stages.every((value) => {
      const stage = record(value);
      return !!stage && text(stage.code) && text(stage.name) && Number.isFinite(stage.order) && typeof stage.terminal === 'boolean';
    });
}

function lineObject(value: unknown, type: LcType): value is LcObject {
  const row = record(value);
  return !!row && row.type === type.type && text(row.id) && text(row.stage)
    && (row.name === null || typeof row.name === 'string') && (row.days === null || Number.isFinite(row.days))
    && Array.isArray(row.flags) && row.flags.every(text);
}

export type HomepageLines = { type: LcType; objects: LcObject[] };
export async function readHomepageLines(get: LifecycleRead): Promise<LifecycleResult<HomepageLines>> {
  const stages = await get('stages');
  // Earlier successful stage manifests are metadata and did not include ok. Object pages still require ok:true.
  const parsed = response(stages, true);
  if (parsed.kind !== 'json') return parsed;
  const body = parsed.value;
  const type = Array.isArray(body.types) ? body.types.find((candidate: unknown) => record(candidate)?.panorama_row === true) : undefined;
  if (!homepageType(type)) return unknown(stages);
  let time = freshness(body);
  const objects: LcObject[] = [];
  const cursors = new Set<string>();
  const objectIds = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ type: type.type, limit: '200', ...(cursor ? { cursor } : {}) });
    const reply = await get('objects?' + query.toString());
    const parsed = response(reply);
    if (parsed.kind !== 'json') return parsed;
    const { items, next_cursor } = parsed.value;
    if (!Array.isArray(items) || (next_cursor !== null && !text(next_cursor))) return unknown(reply);
    for (const item of items) {
      if (!lineObject(item, type) || objectIds.has(item.id)) return unknown(reply);
      objects.push(item);
      objectIds.add(item.id);
    }
    const nextTime = freshness(parsed.value);
    time = { asOf: nextTime.asOf ?? time.asOf, lastOk: nextTime.lastOk ?? time.lastOk, stale: time.stale || nextTime.stale };
    if (next_cursor === null) return { kind: time.stale ? 'stale' : 'ok', value: { type, objects }, time };
    if (cursors.has(next_cursor)) return unknown(reply);
    cursors.add(next_cursor);
    cursor = next_cursor;
  }
  return unknown();
}

export type LifecycleBoard = { products: number; stages: Record<string, number> };
export async function readLifecycleBoard(get: LifecycleRead, path: string): Promise<LifecycleResult<LifecycleBoard>> {
  const reply = await get(path);
  const parsed = response(reply);
  if (parsed.kind !== 'json') return parsed;
  const data = record(parsed.value.data);
  const summary = record(data?.summary);
  const stages = record(summary?.by_stage);
  if (!data || !summary || !stages || !count(summary.products) || !count(summary.sources_stale)
    || !Object.values(stages).every(count) || !Array.isArray(data.products)
    || data.products.some((value) => !text(record(value)?.pd))
    || (summary.products === 0 && (data.products.length > 0 || Object.values(stages).some((value) => value !== 0)))) return unknown(reply);
  const time = freshness(parsed.value, data);
  return { kind: time.stale ? 'stale' : 'ok', value: { products: summary.products, stages: stages as Record<string, number> }, time };
}
