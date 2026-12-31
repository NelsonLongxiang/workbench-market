/**
 * 原地重置一个会话（A2A-NET 0.8.30 起，只有节点自己的 DSH 会话）：清空它的记录，编号和名字不变，最近几轮写成一份交接留给它；原来的全文在那台上另存一份。
 *
 * 只认市场属主本人在页面上亲手点的，走他亲手办事的那一份委托（owner-hands.ts）。看也要这一份：节点把看和做放在同一样权限里。
 * - 看（look）不动它：现在能不能重置、不能是为什么、会动到什么，上一次重置到哪一步了。睡着的会话那台要把整份记录读一遍，所以等得久一点。
 * - 做（begin）当场只答一个编号。有话排着没读的，放回去还是撤掉由他选，没选的那台不做。一个 request_id 只重置一次。
 * - 到哪一步了，看 last：words 收起排着的话、log 清空记录、back 放回去，最后 done 或 failed。没放回去的几样写在 missing 里。
 * - 挂着定时的会话，旧一点的那台重置不了：每次都停在核对定时那一步，再点也一样。看的时候就说清楚，点了也不送过去；那台升级了自己放开。
 * - 目标写的什么、没放回去的是哪句话，都是会话里的内容：只在答复里给他，不进市场的库和日志。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { HttpError } from '../errors.ts';
import { fail, object, PROMPT_TIMEOUT_MS, type Hand, type JsonObject } from './node-delegate.ts';
import { clip, exact, reached, type NodeSessionService } from './node-sessions.ts';
import type { OwnerHandsService } from './owner-hands.ts';

const OLD = fail(409, 'session_reset_node_version', '那台的 A2A-NET 还没升级，还不能从这里重置会话');
const STEPS = ['words', 'log', 'back', 'done', 'failed'], PARTS = ['model', 'permission', 'plan', 'goal', 'words'];
/** 从这一版起，挂着定时的会话也重置得了。再早的，那台把定时瞒着重置插件，插件拿两边一对，数目不一样就不办 */
const WITH_SCHEDULES = [0, 8, 49];
/** 没放回去的最多列这么多样，一样最多给这么多字：排着的话原样给，他好再说一遍 */
const MISSING_MAX = 50, WAS_MAX = 20_000;

/** 排着没读的话怎么办：放回去，还是撤掉 */
export type Waiting = 'keep' | 'drop';
export function waitingWords(v: unknown): Waiting | undefined {
  if (v === undefined || v === 'keep' || v === 'drop') return v;
  throw new HttpError(400, 'queue 只能是 keep（放回去）或 drop（撤掉）', { code: 'queue_invalid' });
}

const heldText = (n: number): string => `它挂着 ${n} 个定时，那台现在的版本还重置不了这样的会话，要等那台升级`;
const count = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined);
const flag = (v: unknown): true | undefined => (v === true ? v : undefined);
const one = (v: unknown, all: readonly string[]): string | undefined => all.find((x) => x === v);

/** 上一次重置到哪一步、怎么收的场；没成的带上那台说的为什么。没重置过的没有 */
const lastOf = (v: unknown): JsonObject | undefined => {
  if (!object(v)) return undefined;
  const step = one(v.step, STEPS);
  if (!step || !exact(v.operation)) return undefined;
  const missing = (Array.isArray(v.missing) ? v.missing : []).slice(0, MISSING_MAX).flatMap((m): JsonObject[] => {
    const what = object(m) ? one(m.what, PARTS) : undefined;
    if (!object(m) || !what) return [];
    const whole = typeof m.was === 'string' ? m.was.trim() : '', was = clip(whole, WAS_MAX) ?? '';
    return [{ what, was, cut: flag(m.cut) ?? (was === whole ? undefined : true) }];
  });
  return { operation: v.operation, step, at: count(v.at), ended_at: count(v.endedAt), backup: exact(v.backup) ? v.backup : undefined, backup_cut: flag(v.backupCut), backup_deleted: flag(v.backupDeleted), missing, shut: flag(v.shut), said: step === 'failed' ? clip(v.error, 300) : undefined };
};

/** 能重置的，写会动到什么；不能的，写为什么。turns 是 null：记录太大，那台没数 */
const lookOf = (v: JsonObject): JsonObject | null => {
  const last = lastOf(v.last);
  if (v.can === false) return { can: false, code: clip(v.code, 100), why: exact(v.why, 40) ? v.why : undefined, said: clip(v.error, 300), last };
  if (v.can !== true) return null;
  const goal = object(v.goal) ? { objective: clip(v.goal.objective, 500) ?? '', phase: exact(v.goal.phase, 40) ? v.goal.phase : undefined } : undefined;
  const model = object(v.model) && exact(v.model.model) ? { provider: exact(v.model.provider) ? v.model.provider : undefined, model: v.model.model, effort: exact(v.model.reasoningEffort) ? v.model.reasoningEffort : undefined } : undefined;
  return {
    can: true, turns: v.turns === null ? null : count(v.turns), messages: count(v.messages), keeps: count(v.keeps), queued: count(v.queued) ?? 0,
    schedules: Array.isArray(v.schedules) ? v.schedules.length : 0, goal, model, permission: clip(v.permission, 100), plan: flag(v.plan), stopped: flag(v.stopped), last,
  };
};

export class SessionResetService extends Service {
  constructor(ctx: any) { super(ctx, 'sessionReset'); }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get hands(): OwnerHandsService { return this.ctx.get('ownerHands') as OwnerHandsService; }

  /** 那台还重置不了挂着定时的会话时，它挂着几个在用的定时。seen：看的时候那台说了的就用它；没说的去问，没问出来的当没有，照旧由那台自己答 */
  private async held(hand: Hand, version: string | undefined, session: string, seen?: unknown): Promise<number> {
    if (reached(version, WITH_SCHEDULES)) return 0;
    if (typeof seen === 'number') return seen;
    const got = await hand('/schedules');
    return got.ok && Array.isArray(got.schedules) ? got.schedules.filter((s) => object(s) && s.status === 'active' && s.session === session).length : 0;
  }

  async look(person: string, node: string, session: string): Promise<UserResult<JsonObject>> {
    const seen = await this.hands.byHand(person, node, '这台还没开通重置会话，或者收回了。', OLD, async (hand, version) => {
      const got = await hand('reset?' + new URLSearchParams({ id: session }), undefined, PROMPT_TIMEOUT_MS);
      if (!got.ok) return got;
      const look = lookOf(got);
      if (!look) return fail(502, 'node_session_node_response', '那台没说清能不能重置，稍后再看');
      // 它在干活的时候，那台不说有没有定时：先问清楚，免得他停下这一轮，再发现还是重置不了
      const held = look.can || look.code === 'busy' ? await this.held(hand, version, session, look.schedules) : 0;
      return held ? { ok: true, can: false, code: 'schedules', said: heldText(held), last: look.last } : { ok: true, ...look };
    });
    return this.sessions.audit(person, node, 'reset-look', session, seen);
  }

  async begin(person: string, node: string, session: string, queue: Waiting | undefined, requestId: string): Promise<UserResult<JsonObject>> {
    const made = await this.hands.byHand(person, node, '这台还没开通重置会话，或者收回了。没有重置。', OLD, async (hand, version) => {
      const held = await this.held(hand, version, session);
      if (held) return fail(409, 'session_reset_schedules', heldText(held));
      const got = await hand('reset', { id: session, ...(queue ? { queue } : {}), request_id: requestId }, PROMPT_TIMEOUT_MS);
      if (!got.ok) return got;
      return exact(got.operation) ? { ok: true, operation: got.operation } : fail(502, 'node_session_node_response', '那台没说清开始了没有，先看看它现在的样子');
    });
    return this.sessions.audit(person, node, 'reset', session, made, true);
  }
}
