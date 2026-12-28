/**
 * 一个会话用哪个模型、想多深：看有哪些能换、换成哪一个（A2A-NET 0.8.30 起，只有节点自己的 DSH 会话）。
 *
 * 只认市场属主本人在页面上亲手点的，走他亲手办事的那一份委托（owner-hands.ts）。看也要这一份：节点把看和换放在同一样权限里。
 * - 能换哪几家由部署定（WM_SESSION_MODEL_PROVIDERS）：写了的，别家的不列，直接来要的也拒；没写的，节点有什么列什么。
 * - 换了从下一次请求起生效，正在跑的这一轮里也算；它也成了那台给新会话用的默认，和在 DSH 页面上选一样。页面照这两句写。
 * - 只写节点读回来的：换完它说现在是哪个，就是哪个。放行的一个都没列出来，写明那台说没应答的是哪几家（missed）。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { defineConfig } from '../config.ts';
import { HttpError } from '../errors.ts';
import { fail, object, PAGE_TIMEOUT_MS, PROMPT_TIMEOUT_MS, type Hand, type JsonObject } from './node-delegate.ts';
import { clip, exact, type NodeSessionService } from './node-sessions.ts';
import type { OwnerHandsService } from './owner-hands.ts';

/** 一台最多列这么多个模型，一个模型最多这么多档 */
const MODELS_MAX = 200, EFFORTS_MAX = 20;
export interface ModelChoice { readonly provider: string; readonly model: string; readonly effort?: string }

/** 页面要换成哪一个。写法不对的在这里就回掉，有没有这个模型、有没有这一档由节点核 */
export function modelChoice({ provider, model, effort }: JsonObject): ModelChoice {
  const no = (name: string): never => { throw new HttpError(400, `${name} 写法不对`, { code: `${name}_invalid` }); };
  if (!exact(provider)) return no('provider');
  if (!exact(model)) return no('model');
  if (effort !== undefined && !exact(effort)) return no('effort');
  return { provider, model, ...(effort === undefined ? {} : { effort }) };
}

/** 它现在用的哪个。没选过也没跑过的没有：跟着那台的默认走 */
const nowOf = (v: unknown): JsonObject | undefined => (object(v) && exact(v.model) ? { provider: exact(v.provider) ? v.provider : undefined, model: v.model, effort: exact(v.effort) ? v.effort : undefined } : undefined);
const rowOf = (v: unknown): JsonObject | null => {
  if (!object(v) || !exact(v.id) || !exact(v.provider)) return null;
  const efforts = (Array.isArray(v.efforts) ? v.efforts : []).slice(0, EFFORTS_MAX).flatMap((e) => (object(e) && exact(e.id) ? [{ id: e.id, name: clip(e.name, 100) ?? e.id }] : []));
  return { provider: v.provider, id: v.id, name: clip(v.name, 200) ?? v.id, note: clip(v.note, 500), efforts, defaultEffort: efforts.find((e) => e.id === v.defaultEffort)?.id };
};

export class SessionModelService extends Service {
  static Config = defineConfig((env) => ({ providers: (env.WM_SESSION_MODEL_PROVIDERS ?? '').split(',').map((x) => x.trim()).filter(Boolean) }));
  private readonly providers: readonly string[];

  constructor(ctx: any, config: { providers: string[] }) {
    super(ctx, 'sessionModel');
    this.providers = config.providers;
  }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private lets(provider: unknown): boolean { return !this.providers.length || this.providers.includes(String(provider)); }

  /** 人、节点、他亲手办事的那份委托都过了才去办；办完再按现状核一遍，才把内容交出去 */
  private async byHand(person: string, node: string, lost: string, run: (hand: Hand) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const at = await this.sessions.reach(() => this.sessions.permit(person), node);
    if ('ok' in at) return at;
    const hand = await (this.ctx.get('ownerHands') as OwnerHandsService).hand(at.peer, at.actor, lost);
    if (typeof hand !== 'function') return hand;
    const done = await run(hand);
    if (done.ok) return at.still() ?? done;
    // 旧版没有这个地址，答的是没有代号的 404
    return done.code === 'node-refused' && (done.status === 404 || done.status === 405) ? fail(409, 'session_model_node_version', '那台的 A2A-NET 还没升级，还不能从这里换模型') : done;
  }

  async look(person: string, node: string, session: string): Promise<UserResult<JsonObject>> {
    const seen = await this.byHand(person, node, '这台还没开通换模型，或者收回了。', async (hand) => {
      const got = await hand('model?' + new URLSearchParams({ id: session }), undefined, PAGE_TIMEOUT_MS);
      if (!got.ok) return got;
      if (!Array.isArray(got.models)) return fail(502, 'node_session_node_response', '节点返回的模型清单不成样子');
      const models = got.models.slice(0, MODELS_MAX).flatMap((m): JsonObject[] => { const row = rowOf(m); return row && this.lets(row.provider) ? [row] : []; });
      const missed = models.length || !Array.isArray(got.unlisted) ? [] : got.unlisted.slice(0, 20).flatMap((name) => clip(name, 100) ?? []);
      return { ok: true, current: nowOf(got.current), models, ...(missed.length ? { missed } : {}) };
    });
    return this.sessions.audit(person, node, 'model-look', session, seen);
  }

  async change(person: string, node: string, session: string, choice: ModelChoice, requestId: string): Promise<UserResult<JsonObject>> {
    const no: UserFailure | null = this.lets(choice.provider) ? null : fail(403, 'session_model_provider', '这里不能换成这一家的模型。');
    const made = no ?? await this.byHand(person, node, '这台还没开通换模型，或者收回了。没有换。', async (hand) => {
      const got = await hand('model', { id: session, ...choice, request_id: requestId }, PROMPT_TIMEOUT_MS);
      if (!got.ok) return got;
      const current = nowOf(got.current);
      return current ? { ok: true, current, was: nowOf(got.was) } : fail(502, 'node_session_node_response', '节点没说清换成了没有。再点一次');
    });
    return this.sessions.audit(person, node, 'model', session, made, true);
  }
}
