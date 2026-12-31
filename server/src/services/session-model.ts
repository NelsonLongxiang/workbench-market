/**
 * 一个会话用哪个模型、想多深：看有哪些能换、换成哪一个。只认市场属主本人在页面上亲手点的，看也一样。
 *
 * 节点自己的 DSH 会话（A2A-NET 0.8.30 起），走他亲手办事的那一份委托（owner-hands.ts）：节点把看和换放在同一样权限里。
 * - 能换哪几家由部署定（WM_SESSION_MODEL_PROVIDERS）：写了的，别家的不列，直接来要的也拒；没写的，节点有什么列什么。
 * - 换了从下一次请求起生效，正在跑的这一轮里也算；它也成了那台给新会话用的默认，和在 DSH 页面上选一样。页面照这两句写。
 * 别的电脑上开着的窗口（0.8.49 起，清单那一行写着能换的），由那台的程序替他在窗口里选，走他本人说话的那一份（owner-voice.ts），换的时候要报上是哪个浏览器。
 * - 能换的就是那个程序自己的几个模型，都列。
 * - 换了还动到什么（touches）、它在忙的时候几时起算（from），照那台说的给。
 * 只写节点读回来的：换完它说现在是哪个，就是哪个。放行的一个都没列出来，写明那台说没应答的是哪几家（missed）。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { defineConfig } from '../config.ts';
import { HttpError } from '../errors.ts';
import { fail, object, PAGE_TIMEOUT_MS, PROMPT_TIMEOUT_MS, type Hand, type JsonObject } from './node-delegate.ts';
import { clip, exact, type NodeSessionService } from './node-sessions.ts';
import type { OwnerHandsService } from './owner-hands.ts';
import type { Browser, OwnerVoiceService } from './owner-voice.ts';
import { SESSION_ID } from './seat-sessions.ts';

const OLD = fail(409, 'session_model_node_version', '那台的 A2A-NET 还没升级，还不能从这里换模型');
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

/** 它现在用的哪个。没选过也没跑过的没有：跟着那台的默认走。name：那个窗口里写着的，带着是哪一版；清单里的只写是哪一种 */
const nowOf = (v: unknown): JsonObject | undefined => (object(v) && exact(v.model) ? { provider: exact(v.provider) ? v.provider : undefined, model: v.model, name: clip(v.name, 100), effort: exact(v.effort) ? v.effort : undefined } : undefined);
const rowOf = (v: unknown): JsonObject | null => {
  if (!object(v) || !exact(v.id) || !exact(v.provider)) return null;
  const efforts = (Array.isArray(v.efforts) ? v.efforts : []).slice(0, EFFORTS_MAX).flatMap((e) => (object(e) && exact(e.id) ? [{ id: e.id, name: clip(e.name, 100) ?? e.id }] : []));
  return { provider: v.provider, id: v.id, name: clip(v.name, 200) ?? v.id, note: clip(v.note, 500), efforts, defaultEffort: efforts.find((e) => e.id === v.defaultEffort)?.id };
};

/** 换了还动到什么：那台以后新开的会话（new），别的开着的窗口（open）；一样都没有的，就只换这一个 */
const TOUCHES = ['new', 'open'];
/** 它在忙的时候换的，几时起用新的：模型从手上的下一步（next），思考等级从下一轮（turn） */
const fromOf = (v: unknown): JsonObject | undefined => (object(v) ? { model: v.model === 'next' ? v.model : undefined, effort: v.effort === 'turn' ? v.effort : undefined } : undefined);

export class SessionModelService extends Service {
  static Config = defineConfig((env) => ({ providers: (env.WM_SESSION_MODEL_PROVIDERS ?? '').split(',').map((x) => x.trim()).filter(Boolean) }));
  private readonly providers: readonly string[];

  constructor(ctx: any, config: { providers: string[] }) {
    super(ctx, 'sessionModel');
    this.providers = config.providers;
  }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get hands(): OwnerHandsService { return this.ctx.get('ownerHands') as OwnerHandsService; }
  private get voice(): OwnerVoiceService { return this.ctx.get('ownerVoice') as OwnerVoiceService; }
  /** 放行的几家只管节点自己的 DSH 会话：别的电脑上的窗口，用的是那个程序自己的模型 */
  private lets(session: string, provider: unknown): boolean { return !SESSION_ID.test(session) || !this.providers.length || this.providers.includes(String(provider)); }
  /** 走哪一份委托，看是哪一种会话。so：没有那一份、收回了的时候，接着写的结果 */
  private byHand(person: string, node: string, session: string, so: string, run: (hand: Hand) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    return SESSION_ID.test(session) ? this.hands.byHand(person, node, '这台还没开通换模型，或者收回了。' + so, OLD, run) : this.voice.byHand(person, node, '这台现在不认你本人的话。' + so, OLD, run);
  }

  async look(person: string, node: string, session: string): Promise<UserResult<JsonObject>> {
    const seen = await this.byHand(person, node, session, '', async (hand) => {
      const got = await hand('model?' + new URLSearchParams({ id: session }), undefined, PAGE_TIMEOUT_MS);
      if (!got.ok) return got;
      if (!Array.isArray(got.models)) return fail(502, 'node_session_node_response', '节点返回的模型清单不成样子');
      const models = got.models.slice(0, MODELS_MAX).flatMap((m): JsonObject[] => { const row = rowOf(m); return row && this.lets(session, row.provider) ? [row] : []; });
      const missed = models.length || !Array.isArray(got.unlisted) ? [] : got.unlisted.slice(0, 20).flatMap((name) => clip(name, 100) ?? []);
      return { ok: true, current: nowOf(got.current), models, ...(missed.length ? { missed } : {}), ...(Array.isArray(got.touches) ? { touches: TOUCHES.filter((what) => (got.touches as unknown[]).includes(what)) } : {}) };
    });
    return this.sessions.audit(person, node, 'model-look', session, seen);
  }

  /** browser：往别的电脑上的窗口里换才有 */
  async change(person: string, node: string, session: string, choice: ModelChoice, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const no: UserFailure | null = this.lets(session, choice.provider) ? null : fail(403, 'session_model_provider', '这里不能换成这一家的模型。');
    const made = no ?? await this.byHand(person, node, session, '没有换。', async (hand) => {
      const got = await hand('model', { id: session, ...choice, request_id: requestId, ...(browser ? { browser } : {}) }, PROMPT_TIMEOUT_MS);
      if (!got.ok) return got;
      const current = nowOf(got.current);
      return current ? { ok: true, current, was: nowOf(got.was), from: fromOf(got.from) } : fail(502, 'node_session_node_response', '节点没说清换成了没有。再点一次');
    });
    return this.sessions.audit(person, node, 'model', session, made, true);
  }
}
