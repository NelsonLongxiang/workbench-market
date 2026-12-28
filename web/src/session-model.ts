/**
 * 一个会话用哪个模型、想多深：读有哪些能换、换成哪一个、怎么写出来，和交给官方组件的样子（cordis-shell/seat-conversation/models.ts）。
 * 能在这里换的只有节点自己的 DSH 会话（A2A-NET 0.8.30 起）。能换哪几家、是不是他本人，都由服务端判（server/src/services/session-model.ts）。
 * 只写节点读回来的：换成了没有、现在是哪个，以它答的为准；没收到答复的，不说换了，也不说没换。
 */
import { denied, inChinese, insist, type Sent } from './node-session.ts';
import { call, requestId, type SessionResult } from './seat-session.ts';
import { unsure } from './session-open.ts';

const MODEL = '/api/node-sessions/model';

/** 用着哪一个。effort：想到哪一档，没写的照那个模型的默认 */
export interface Uses { provider?: string; model: string; effort?: string }
/** 要换成的 */
export type ModelPick = Uses & { provider: string };
/** 能换的一个 */
export interface Offered { provider: string; id: string; name: string; efforts: { id: string; name: string }[]; defaultEffort?: string }
/** current：没有的，还没选过也没跑过，跟着那台的默认走；missed：能换的一个都没列出来，那台说没应答的是哪几家 */
export interface Models { current?: Uses; models: Offered[]; missed?: string[] }

/** 照那台给的代号写清楚；没写在这里的，服务端给了中文就照原话 */
const LOOKING = new Map([
  ['unknown-session', '那台上找不到这个会话了。'],
  ['models', '那台没列出有哪些模型，原因记在它的日志里。'],
  ['no-model-api', '这台 DSH 的版本还不能从这里换模型。'],
  ['audit', '那台现在记不了账，过一会儿再试。'],
]);
const CHANGING = new Map([
  ...LOOKING,
  ['model-unavailable', '那台现在用不了这个模型。'],
  ['effort', '这个模型没有这一档。'],
  ['not-live', '没叫醒它，多半是那台内存不够，过一会儿再点。'],
  ['archived', '它已经归档了，换不了。'],
  ['not-joined', '它没接进网络，要到那台的 DSH 里换。'],
  ['model-failed', '那台没换成，原因记在它的日志里。'],
]);
const no = ({ status, body }: Sent, words: ReadonlyMap<string, string>, otherwise: string): SessionResult<never> =>
  ({ ok: false, unavailable: false, text: denied(body)?.text ?? words.get(String(body?.code ?? '')) ?? (status === 0 ? '连不上市场。' : inChinese(body) ?? otherwise) });

export async function readModels(node: string, session: string, signal: AbortSignal): Promise<SessionResult<Models>> {
  const r = await call(`${MODEL}?${new URLSearchParams({ node, session })}`, signal);
  return r.status === 200 && Array.isArray(r.body?.models) ? { ok: true, data: r.body as unknown as Models } : no(r, LOOKING, '那台没应答，稍后再试。');
}

/** 换成 to。没收到答复的，自己拿同一个编号再送几次，那台认得出是同一下，不会换两遍。hand：他亲手点的 */
export async function changeModel(node: string, session: string, { provider, model, effort }: ModelPick, hand: object, signal: AbortSignal): Promise<SessionResult<Uses>> {
  const id = requestId(), { r } = await insist(() => call(MODEL, signal, { node, session, provider, model, ...(effort ? { effort } : {}), ...hand, request_id: id }), signal, undefined, unsure);
  if (r.status === 200 && r.body?.current) return { ok: true, data: r.body.current as Uses };
  if (unsure(r)) return { ok: false, unavailable: false, text: '没收到结果，不知道换了没有。看看写着的是哪个，没变就再点一次。' };
  return no(r, CHANGING, '那台没有接，稍后再点。');
}

const find = (models: readonly Offered[], { provider, model }: Uses): Offered | undefined => models.find((m) => m.id === model && (provider === undefined || m.provider === provider));
/** 写出来的样子：「模型 · 哪一档」。清单里有的写它的名字，没有的照编号写 */
export function usesText(uses: Uses, models: readonly Offered[] = []): string {
  const row = find(models, uses), effort = uses.effort ?? row?.defaultEffort;
  return [row?.name ?? uses.model, effort && (row?.efforts.find((e) => e.id === effort)?.name ?? effort)].filter(Boolean).join(' · ');
}

/** 官方组件要的目录：一家一组。它现在用的不在能换的里面（别家的、下架的），单独添上，写得出它是哪个；换走以后就没有了 */
export function catalogOf({ current, models }: Models) {
  const groups = new Map<string, { id: string; name: string; models: { id: string; name: string; reasoning?: { efforts: Offered['efforts']; defaultEffort?: string } }[] }>();
  const put = (provider: string, { id, name, efforts, defaultEffort }: Omit<Offered, 'provider'>) => {
    const group = groups.get(provider) ?? { id: provider, name: provider, models: [] };
    groups.set(provider, group);
    group.models.push({ id, name, ...(efforts.length ? { reasoning: { efforts, ...(defaultEffort ? { defaultEffort } : {}) } } : {}) });
  };
  for (const { provider, ...row } of models) put(provider, row);
  if (current && !find(models, current)) put(current.provider ?? '', { id: current.model, name: current.model, efforts: [] });
  // 没选过的，那台不说默认是哪个：给一个谁都对不上的，它就不写名字，请人来选
  return { default: { provider: '', model: '' }, routableProviders: [...groups.keys()], groups: [...groups.values()], failures: [] };
}
/** 官方组件要的「现在用的」。空的是没选过；整个没有（undefined）是还没读到 */
export const nextOf = (current?: Uses): { next?: { provider: string; model: string; reasoningEffort?: string } } =>
  (current ? { next: { provider: current.provider ?? '', model: current.model, ...(current.effort ? { reasoningEffort: current.effort } : {}) } } : {});

/** 窗口里读到它在用 said 的那一个，和手上的不一样：清单里认得出是哪一家的，直接照着写；认不出的（null）要重新问 */
export function heardIn({ models }: Models, said: Uses): Uses | null {
  const rows = models.filter((m) => m.id === said.model);
  return rows.length === 1 && (!said.effort || rows[0].efforts.some((e) => e.id === said.effort)) ? { provider: rows[0].provider, model: said.model, ...(said.effort ? { effort: said.effort } : {}) } : null;
}
