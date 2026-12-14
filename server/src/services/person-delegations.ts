import { randomUUID } from 'node:crypto';
import { db } from '../db.ts';
import { svc } from '../context.ts';
import { HttpError } from '../errors.ts';
import type { JudgedActor } from '../judgment.ts';
import { canBenchAction } from './bench-access.ts';
import { getBench, resolveBenchRef, type BenchEntry } from './bench-registry.ts';
import type { PrincipalService } from './principal.ts';
import type { TeamService } from './team.ts';

/**
 * 按人代办委托（#1107 B-3 第一片，内部层）：一个启用的人，把自己的一部分台权限，委托给「分给他的助理席位」。
 *
 * 本片只有台账与判定，**没有路由、不发令牌、不接令牌认证**：没人调它，外部行为零变化。
 * 签发时核四件事，任何一件不成就拒（默认拒绝），并把拒绝也记进只增的 person_delegation_events：
 *   一、签的人是启用的人（kind=person、status=active）；
 *   二、要委托的席位当前确实分给了他，并且标了助理（用团队页同一个 assignedTo，含「节点换了不算」的核对）；
 *   三、每个作用域对每个台，都不超过他本人当下的权限——复用 canBenchAction，对每个作用域对应的每个动作逐个问；
 *   四、作用域只能是下面三档，期限 1～90 天，台必须是已登记的。
 * 处理 MCP 申请（grants）和报告维度（report-dimensions）两档普通人先不开（属主个人令牌仍可用，不受影响）。
 *
 * 第二片加：judgeDelegatedAction（拿一份委托去问「这个动作、这个台，现在能不能做」，读时现判、不写库，没有路由也不接令牌认证）；
 * 拒绝事件限速（每人、全局每小时各有上限，超出的仍拒、只是不再多记一行，免得能调入口的人撑大事件表）。
 *
 * 有效与否读时现判（effectiveDelegation）：没撤销、没到期、签的人仍启用、那条席位分配仍在且仍标助理且仍是同一条分配，
 * 并且每个作用域对每个台**此刻**仍不超过本人权限（按本人当下的权限重判，不是签发时那一次）。任何一件对不上就当失效，不改库。
 */
export const DELEGABLE_SCOPES = {
  'bench:read': ['bench-store.query', 'bench-store.dataset-list', 'bench-store.view-get', 'bench-store.view-versions', 'bench-store.view-diff', 'bench-store.report-read'],
  'bench:write': ['bench-store.dataset-define', 'bench-store.rows-write'],
  view: ['bench-store.view-put', 'bench-store.view-rollback'],
  // 回答提问不按台给，没有台上的动作；能不能答在调用时逐件判（delegated-asks.ts）
  'ask:answer': [],
  // 看本人安排的事的进度，只读；同样不按台（delegated-work.ts）
  'work:read': [],
  'work:create': [],
} as const satisfies Record<string, readonly string[]>;
export const ASK_SCOPE = 'ask:answer';
export const WORK_READ_SCOPE = 'work:read';
/** 不按台给的作用域：只选了这些时不用选台 */
export const WORK_CREATE_SCOPE = 'work:create';
const BENCHLESS: ReadonlySet<string> = new Set([ASK_SCOPE, WORK_READ_SCOPE, WORK_CREATE_SCOPE]);
export type DelegableScope = keyof typeof DELEGABLE_SCOPES;
/** 属主个人令牌里有、但普通人这片不开的作用域（和 owner-personal-tokens.ts 的名字一致） */
const NOT_DELEGABLE = new Set(['grants', 'report-dimensions']);
export const DELEGATION_LIMITS = { default_expires_in_days: 30, min_expires_in_days: 1, max_expires_in_days: 90 } as const;
/** 有效委托的数量上限（预审建议）：按人、按席位各一道；过期的、已撤的不算 */
export const ACTIVE_LIMITS = { perPerson: 8, perSeat: 3 } as const;
const DAY = 86_400_000;
const BENCH_REF = /^[a-z0-9][a-z0-9-]{0,63}$/;

type Row = {
  id: string; principal_id: string; assignment_id: number; host: string; team: string; seat: string; seat_id: string;
  scopes: string; benches: string; created_at: number; expires_at: number; revoked_at: number | null; revoked_by: string | null;
};
const decode = (r: Row) => ({ ...r, scopes: JSON.parse(r.scopes) as DelegableScope[], benches: JSON.parse(r.benches) as string[] });
export type PersonDelegation = ReturnType<typeof decode>;
export type DenyReason = 'input-invalid' | 'person-inactive' | 'seat-not-assistant' | 'scope-not-delegable' | 'bench-unknown' | 'over-ceiling' | 'too-many';

const short = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
const list = (v: unknown, items: number, n: number) => (Array.isArray(v) ? v.slice(0, items).map((x) => short(x, n)) : []);

/** 拒绝事件每小时的记账上限：每人一档、全局一档；超出的仍然拒绝，只是不再多记一行 */
export const DENY_EVENT_LIMITS = { per_person_per_hour: 50, total_per_hour: 1000 } as const;
const HOUR = 3_600_000;
function denyHasRoom(principal: string, now: number): boolean {
  const since = now - HOUR;
  const per = Number((db.prepare("SELECT COUNT(*) AS n FROM person_delegation_events WHERE kind = 'deny' AND principal_id = ? AND at > ?").get(short(principal, 256), since) as { n: number }).n);
  if (per >= DENY_EVENT_LIMITS.per_person_per_hour) return false;
  const all = Number((db.prepare("SELECT COUNT(*) AS n FROM person_delegation_events WHERE kind = 'deny' AND at > ?").get(since) as { n: number }).n);
  return all < DENY_EVENT_LIMITS.total_per_hour;
}

function note(kind: 'issue' | 'revoke' | 'deny', principal: string, delegation: string, detail: Record<string, unknown>, at: number) {
  db.prepare('INSERT INTO person_delegation_events (at, kind, principal_id, delegation_id, detail) VALUES (?, ?, ?, ?, ?)')
    .run(at, kind, short(principal, 256), delegation, JSON.stringify(detail));
}
function deny(principal: string, reason: DenyReason, message: string, input: Record<string, unknown> | null, now: number, more: Record<string, unknown> = {}): never {
  if (denyHasRoom(principal, now)) note('deny', principal, '', { reason, scopes: list(input?.scopes, 8, 32), benches: list(input?.benches, 16, 64), ...more }, now);
  throw new HttpError(reason === 'input-invalid' ? 400 : 403, message, { error: 'person_delegation_' + reason.replace(/-/g, '_'), message });
}

const actorOf = (principal: string): JudgedActor | null => {
  const p = svc<PrincipalService>('principals').get(principal);
  return p && p.kind === 'person' && p.status === 'active' ? { type: 'principal', id: p.id, kind: p.kind, status: p.status, owner: p.owner } : null;
};
/** 这个人此刻对这些台、这些作用域，是不是每一个动作都放行；第一个不放行的说出来 */
function ceilingGap(actor: JudgedActor, scopes: readonly DelegableScope[], benches: readonly BenchEntry[]): { scope: string; bench: string; action: string } | null {
  for (const bench of benches) for (const scope of scopes) for (const action of DELEGABLE_SCOPES[scope]) {
    if (!canBenchAction(actor, action, bench)) return { scope, bench: bench.slug, action };
  }
  return null;
}
const assistantAssignment = (principal: string, seat: Record<string, unknown>) => svc<TeamService>('teams').assignedTo(principal).find((a) =>
  (a as unknown as { assistant: number }).assistant === 1 && a.host === seat.host && a.team === seat.team && a.seat === seat.seat && a.seat_id === (seat.seat_id ?? ''));

export function issuePersonDelegation(principal: string, input: Record<string, unknown>, now = Date.now()): PersonDelegation {
  const o = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  const bad = (m: string): never => deny(principal, 'input-invalid', m, o, now);
  if (!o || Object.keys(o).some((k) => !['seat', 'scopes', 'benches', 'expires_in_days'].includes(k))) bad('代办委托设置有不认识的字段');
  const actor = actorOf(principal);
  if (!actor) deny(principal, 'person-inactive', '只有启用的人能签代办委托', o, now);
  const { seat, scopes, benches, expires_in_days: rawDays = DELEGATION_LIMITS.default_expires_in_days } = o as Record<string, unknown>;
  if (!seat || typeof seat !== 'object' || Array.isArray(seat) || ['host', 'team', 'seat'].some((k) => typeof (seat as Record<string, unknown>)[k] !== 'string' || !(seat as Record<string, string>)[k])
    || ((seat as Record<string, unknown>).seat_id !== undefined && typeof (seat as Record<string, unknown>).seat_id !== 'string')) bad('席位要写 host、team、seat（有 seat_id 也写上）');
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 8 || scopes.some((s) => typeof s !== 'string') || new Set(scopes).size !== scopes.length) bad('请选择有效且不重复的作用域');
  const blocked = (scopes as string[]).filter((s) => NOT_DELEGABLE.has(s));
  if (blocked.length) deny(principal, 'scope-not-delegable', '这个作用域暂不能委托给助理席位：' + blocked.join('、'), o, now, { scope: blocked[0] });
  if ((scopes as string[]).some((s) => !Object.hasOwn(DELEGABLE_SCOPES, s))) bad('请选择有效且不重复的作用域');
  if ((scopes as string[]).every((s) => BENCHLESS.has(s))) {
    if (benches !== undefined && !(Array.isArray(benches) && benches.length === 0)) bad('选的这几项不按台给，不用选台');
  } else if (!Array.isArray(benches) || benches.length === 0 || benches.length > 128 || benches.some((b) => typeof b !== 'string' || !BENCH_REF.test(b))) bad('请选择可用的台');
  if (typeof rawDays !== 'number' || !Number.isInteger(rawDays) || rawDays < DELEGATION_LIMITS.min_expires_in_days || rawDays > DELEGATION_LIMITS.max_expires_in_days) bad('有效期须为 1～90 天');
  const days = rawDays as number;
  const assignment = assistantAssignment(principal, seat as Record<string, unknown>);
  if (!assignment) deny(principal, 'seat-not-assistant', '这个席位当前没有分给你，或没有标成你的助理', o, now);
  const entries = [...new Set(((benches ?? []) as string[]).map(resolveBenchRef))].map((slug) => ({ slug, bench: getBench(slug) }));
  const unknown = entries.find((e) => !e.bench);
  if (unknown) deny(principal, 'bench-unknown', '有台没有登记：' + unknown.slug, o, now, { bench: unknown.slug });
  const found = entries.map((e) => e.bench as BenchEntry);
  const gap = ceilingGap(actor as JudgedActor, scopes as DelegableScope[], found);
  if (gap) deny(principal, 'over-ceiling', '委托的权限不能超过你本人：' + gap.bench + ' 上的 ' + gap.scope + ' 你本人没有', o, now, gap);
  // 有效委托的数量上限（预审建议）：过期的、已撤的不算。按人一个总数、同一席位再各一份上限，免得清单和事件表被撑大
  const liveRows = (db.prepare('SELECT * FROM person_delegations WHERE principal_id = ?').all(principal) as Row[]).map(decode)
    .filter((d) => effectiveDelegation(d.id, now).ok);
  if (liveRows.length >= ACTIVE_LIMITS.perPerson) deny(principal, 'too-many', '你的有效委托已经有 ' + liveRows.length + ' 份（上限 ' + ACTIVE_LIMITS.perPerson + '）：先撤掉几份再签', o, now);
  const sameSeat = liveRows.filter((d) => d.assignment_id === assignment!.id).length;
  if (sameSeat >= ACTIVE_LIMITS.perSeat) deny(principal, 'too-many', '这个席位的有效委托已经有 ' + sameSeat + ' 份（上限 ' + ACTIVE_LIMITS.perSeat + '）：先撤掉几份再签', o, now, { assignment_id: assignment!.id });
  const id = randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO person_delegations (id, principal_id, assignment_id, host, team, seat, seat_id, scopes, benches, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, principal, assignment!.id, assignment!.host, assignment!.team, assignment!.seat, assignment!.seat_id, JSON.stringify(scopes), JSON.stringify(found.map((b) => b.slug)), now, now + days * DAY);
    note('issue', principal, id, { assignment_id: assignment!.id, scopes, benches: found.map((b) => b.slug), expires_in_days: days }, now);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return decode(db.prepare('SELECT * FROM person_delegations WHERE id = ?').get(id) as Row);
}

export function listPersonDelegations(principal: string): PersonDelegation[] {
  return (db.prepare('SELECT * FROM person_delegations WHERE principal_id = ? ORDER BY created_at DESC, id').all(principal) as Row[]).map(decode);
}

/** 撤销：只有签的人自己能撤自己的；已撤的再撤返回 false，不改撤销时间。留痕记谁、何时；
 *  UPDATE 与审计 INSERT 包在同一个事务里（预审建议）：极端情况下不会「撤掉了却没有审计行」 */
export function revokePersonDelegation(principal: string, id: string, now = Date.now()): boolean {
  db.exec('BEGIN IMMEDIATE');
  try {
    const hit = db.prepare('UPDATE person_delegations SET revoked_at = ?, revoked_by = ? WHERE id = ? AND principal_id = ? AND revoked_at IS NULL RETURNING id').get(now, principal, id, principal);
    if (!hit) { db.exec('COMMIT'); return false; }
    note('revoke', principal, id, {}, now);
    db.exec('COMMIT');
    return true;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** 读时现判：这份委托此刻还有没有效。没有效返回 null（原因在 reason）；不改库 */
export function effectiveDelegation(id: string, now = Date.now()): { ok: true; delegation: PersonDelegation } | { ok: false; reason: 'missing' | 'revoked' | 'expired' | 'person-inactive' | 'seat-lapsed' | 'over-ceiling' } {
  const row = db.prepare('SELECT * FROM person_delegations WHERE id = ?').get(id) as Row | undefined;
  if (!row) return { ok: false, reason: 'missing' };
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' };
  if (row.expires_at <= now) return { ok: false, reason: 'expired' };
  const actor = actorOf(row.principal_id);
  if (!actor) return { ok: false, reason: 'person-inactive' };
  const same = svc<TeamService>('teams').assignedTo(row.principal_id).find((a) => a.id === row.assignment_id && (a as unknown as { assistant: number }).assistant === 1);
  if (!same) return { ok: false, reason: 'seat-lapsed' };
  const delegation = decode(row);
  const benches = delegation.benches.map((s) => getBench(s));
  if (benches.some((b) => !b) || ceilingGap(actor, delegation.scopes, benches as BenchEntry[])) return { ok: false, reason: 'over-ceiling' };
  return { ok: true, delegation };
}

/** 本人确认助理卡时，委托须仍有效，且绑定到卡来源席位的同一条分配。 */
export function hasEffectiveSeatDelegation(principal: string, assignmentId: number, now = Date.now()): boolean {
  const candidates = db.prepare(
    'SELECT id FROM person_delegations WHERE principal_id = ? AND assignment_id = ? AND revoked_at IS NULL AND expires_at > ?',
  ).all(principal, assignmentId, now) as { id: string }[];
  return candidates.some(({ id }) => effectiveDelegation(id, now).ok);
}

/** 动作到作用域的反查：一个动作只属于一个作用域；不在表里的动作（比如处理 MCP 申请）不能凭委托做 */
const ACTION_SCOPE = new Map<string, DelegableScope>((Object.entries(DELEGABLE_SCOPES) as [DelegableScope, readonly string[]][]).flatMap(([scope, actions]) => actions.map((a) => [a, scope] as const)));
export type DelegatedVerdict =
  | { ok: true; delegation: PersonDelegation; scope: DelegableScope; bench: string }
  | { ok: false; reason: Exclude<ReturnType<typeof effectiveDelegation>, { ok: true }>['reason'] | 'action-not-delegable' | 'scope-not-granted' | 'bench-not-delegated' };

/**
 * 拿一份委托去问：这个动作、这个台，现在能不能做。读时现判、不写库：
 *   先过 effectiveDelegation（撤销、到期、人停用、席位分配还在且仍标助理、本人当下权限仍不低于委托）；
 *   动作必须是委托的作用域里的动作，台必须是委托里写明的台（台的写法认卡片编号和台标识两种，先换成台标识）。
 * 任何一项对不上就拒，原因分得开。本片没有调用方；接路由、令牌认证、审计「经助理」标记是下一片。
 */
export function judgeDelegatedAction(id: string, action: unknown, benchRef: unknown, now = Date.now()): DelegatedVerdict {
  const e = effectiveDelegation(id, now);
  if (!e.ok) return e;
  const scope = typeof action === 'string' ? ACTION_SCOPE.get(action) : undefined;
  if (!scope) return { ok: false, reason: 'action-not-delegable' };
  if (!e.delegation.scopes.includes(scope)) return { ok: false, reason: 'scope-not-granted' };
  const bench = typeof benchRef === 'string' && BENCH_REF.test(benchRef) ? resolveBenchRef(benchRef) : '';
  if (!bench || !e.delegation.benches.includes(bench)) return { ok: false, reason: 'bench-not-delegated' };
  return { ok: true, delegation: e.delegation, scope, bench };
}
