/**
 * 一个会话用哪个模型、想多深：读有哪些能换、换成哪一个、怎么写出来，和交给官方组件的样子（cordis-shell/seat-conversation/models.ts）。
 * 能在这里换的有两种：节点自己的 DSH 会话（A2A-NET 0.8.30 起），别的电脑上开着的 Claude Code 窗口（0.8.49 起）。能换哪几家、是不是他本人，都由服务端判（server/src/services/session-model.ts）。
 * 只写节点读回来的：换成了没有、现在是哪个，以它答的为准；没收到答复的，不说换了，也不说没换。
 */
import type { Waits } from './cordis-shell/conversation-datasource.ts';
import { denied, inChinese, insist, unasked, untouched, type Sent } from './node-session.ts';
import { call, requestId, type SessionProblem, type SessionResult } from './seat-session.ts';
import { unsure } from './session-open.ts';
import { harnessText, noModel } from './sessions-view.ts';

const MODEL = '/api/node-sessions/model';

/** 用着哪一个。name：那个窗口里写着的，带着是哪一版；effort：想到哪一档，没写的照那个模型的默认 */
export interface Uses { provider?: string; model: string; name?: string; effort?: string }
/** 要换成的 */
export interface ModelPick { provider: string; model: string; effort?: string }
/** 能换的一个 */
export interface Offered { provider: string; id: string; name: string; efforts: { id: string; name: string }[]; defaultEffort?: string }
/** current：没有的，还没选过也没跑过，跟着那台的默认走；missed：能换的一个都没列出来，那台说没应答的是哪几家；touches：换了还会动到什么，那台以后新开的会话（new）、别的开着的窗口（open），空的就只有这一个 */
export interface Models { current?: Uses; models: Offered[]; missed?: string[]; touches?: readonly string[] }
/** 换成了。was：换之前是哪个；from：它在忙的时候换的，几时起用新的（模型从下一步，思考等级最晚从下一轮） */
export interface Changed { current: Uses; was?: Uses; from?: { model?: string; effort?: string } }

/** 照那台给的代号写清楚；没写在这里的，服务端给了中文就照原话 */
const LOOKING = new Map([
  ['unknown-session', '那台上找不到这个会话了。'],
  ['models', '那台没列出有哪些模型，原因记在它的日志里。'],
  ['no-model-api', '这台 DSH 的版本还不能从这里换模型。'],
  ['audit', '那台现在记不了账，过一会儿再试。'],
  ['ambiguous-session', '有两台电脑都报了这个会话，分不清是哪一个，暂时办不了。'],
]);
const CHANGING = new Map([
  ...LOOKING,
  ['model-unavailable', '那台现在用不了这个模型。'],
  ['effort', '这个模型没有这一档。'],
  ['not-live', '没叫醒它，多半是那台内存不够，过一会儿再点。'],
  ['archived', '它已经归档了，换不了。'],
  ['not-joined', '它没接进网络，要到那台的 DSH 里换。'],
  ['model-failed', '那台没换成，原因记在它的日志里。'],
  ['browser-refused', '这个浏览器在那台电脑上被点了「不允许」，没有换。十分钟后可以再试一次。'],
]);
const no = (text: string): SessionProblem => ({ ok: false, unavailable: false, text });
const reason = ({ status, body }: Sent, words: ReadonlyMap<string, string>, otherwise: string): string =>
  denied(body)?.text ?? (body?.code === 'no-model' ? noModel(String(body.why ?? '')).join('') : words.get(String(body?.code ?? ''))) ?? (status === 0 ? '连不上市场。' : inChinese(body) ?? otherwise);

export async function readModels(node: string, session: string, signal: AbortSignal): Promise<SessionResult<Models>> {
  const r = await call(`${MODEL}?${new URLSearchParams({ node, session })}`, signal);
  return r.status === 200 && Array.isArray(r.body?.models) ? { ok: true, data: r.body as unknown as Models } : no(reason(r, LOOKING, '那台没应答，稍后再试。'));
}

/** 换成 to。没收到答复的，自己拿同一个编号再送几次，那台认得出是同一下，不会换两遍。hand：他亲手点的；waits：头一次从这个浏览器去动别的电脑上的窗口，要等他在那台电脑上点「允许」。
 *  没换成的，写的是一整句，看得出换了没有；unsure：说不准的 */
export async function changeModel(node: string, session: string, { provider, model, effort }: ModelPick, hand: object, signal: AbortSignal, waits?: Waits): Promise<SessionResult<Changed>> {
  const id = requestId(), { r } = await insist(() => call(MODEL, signal, { node, session, provider, model, ...(effort ? { effort } : {}), ...hand, request_id: id }), signal, waits, unsure);
  const { status, body } = r, code = body?.code, look = '看看写着的是哪个，没变就再点一次。';
  if (status === 200 && body?.current) return { ok: true, data: { current: body.current as Uses, was: body.was as Uses | undefined, from: body.from as Changed['from'] } };
  if (unsure(r)) return { ...no(`没收到结果，不知道换了没有。${look}`), unsure: true };
  if (code === 'model-unconfirmed') return { ...no(`按了换，还没看到它换过来。${look}`), unsure: true };
  const text = waits && code === 'browser-asks' ? `${unasked(waits)}没有换。` : (code === 'window' ? untouched(body!.why, 'model') : undefined) ?? reason(r, CHANGING, '那台没有接，稍后再点。');
  return no(text.includes('没有换') ? text : `模型没有换：${text}`);
}

/** Claude 的编号写成名字：claude-opus-9-1 是 Opus 9.1。认不出的照编号写 */
function spoken(id: string): string {
  const [, kind, version, more] = /^claude-([a-z]+)-(\d+)-(\d{1,2})(?:-\d{8})?$/.exec(id) ?? [];
  return kind ? `${kind[0].toUpperCase()}${kind.slice(1)} ${version}.${more}` : id;
}
const find = (models: readonly Offered[], { provider, model }: Uses): Offered | undefined => models.find((m) => m.id === model && (provider === undefined || m.provider === provider));
/** 别的电脑上的窗口，那台没说它在用哪一档的（刚在那边换过模型、还没答过一句）：不当成那个模型的默认那一档，写着的不会错，点哪一档都算数。节点自己的会话，没选过的就是默认那一档 */
const plainly = (models: readonly Offered[], current: Uses | undefined, far: boolean): readonly Offered[] => {
  const row = far && current && !current.effort && find(models, current);
  return row ? models.map((m) => (m === row ? { ...m, defaultEffort: undefined } : m)) : models;
};
/** 写出来的样子：「模型 · 哪一档」。那台说了叫什么的照它写，清单里有的写它的名字，没有的照编号认 */
export function usesText(uses: Uses, models: readonly Offered[] = []): string {
  const row = find(models, uses), effort = uses.effort ?? row?.defaultEffort;
  return [uses.name ?? row?.name ?? spoken(uses.model), effort && (row?.efforts.find((e) => e.id === effort)?.name ?? effort)].filter(Boolean).join(' · ');
}
/** 菜单里写在两行选择下面、点之前就看得到的：几时起算，还动到什么，要多花多少。far：别的电脑上的窗口 */
export function afterText(far: boolean, touches?: readonly string[]): string {
  if (!far) return '换了从它下一次请求起生效，这台以后新开的会话也用它';
  const more = [touches?.includes('new') && '这台电脑以后新开的会话也用它', touches?.includes('open') && '这台电脑上别的开着的会话也跟着换'].filter(Boolean);
  return `${more.length ? `换了以后，${more.join('，')}。` : touches ? '只换这一个会话。' : ''}换模型的话，下一句会把整段对话重新读一遍，慢一些、多用额度。`;
}
/** 换成了，写在输入框上面的那一句。它在忙的时候换的，还没起用：几时起，只写真换了的那一样 */
export function changedText({ current, was, from }: Changed, models: readonly Offered[], far: boolean): string {
  const now = usesText(current, plainly(models, current, far)), model = !!from?.model && was?.model !== current.model, effort = !!from?.effort && was?.effort !== current.effort;
  if (!far) return `换好了，现在用 ${now}。从它下一次请求起生效，这台以后新开的会话也用它。`;
  const when = model && effort ? '模型从它的下一步起，思考等级最晚从下一轮起，' : model ? '从它的下一步起' : effort ? '最晚从它的下一轮起' : '';
  return when ? `换好了，换成 ${now}：${when}用新的。` : `换好了，现在用 ${now}。`;
}
/** 清单里那一行叫什么。是它在用的那一个，写出是哪一版 */
function rowName({ provider, id, name }: Offered, current?: Uses): string {
  const full = current?.model === id && (current.provider === undefined || current.provider === provider) ? current.name : undefined;
  return !full || full === name ? name : full.startsWith(name) ? full : `${name}（${full}）`;
}

/** 官方组件要的目录：一家一组。它现在用的不在能换的里面（别家的、下架的），单独添上，写得出它是哪个；换走以后就没有了 */
export function catalogOf({ current, models }: Models, far = false) {
  const groups = new Map<string, { id: string; name: string; models: { id: string; name: string; reasoning?: { efforts: Offered['efforts']; defaultEffort?: string } }[] }>();
  const put = (provider: string, { id, name, efforts, defaultEffort }: Omit<Offered, 'provider'>) => {
    const group = groups.get(provider) ?? { id: provider, name: harnessText(provider), models: [] };
    groups.set(provider, group);
    group.models.push({ id, name, ...(efforts.length ? { reasoning: { efforts, ...(defaultEffort ? { defaultEffort } : {}) } } : {}) });
  };
  for (const row of plainly(models, current, far)) put(row.provider, { ...row, name: rowName(row, current) });
  if (current && !find(models, current)) put(current.provider ?? '', { id: current.model, name: current.name ?? spoken(current.model), efforts: [] });
  // 没选过的，那台不说默认是哪个：给一个谁都对不上的，它就不写名字，请人来选
  return { default: { provider: '', model: '' }, routableProviders: [...groups.keys()], groups: [...groups.values()], failures: [] };
}
/** 只点了模型的，思考等级不跟着变：还是它现在这一档。那个模型没有这一档的、不知道现在是哪一档的，不带，照那个模型的默认 */
export const keptEffort = ({ current, models }: Models, to: Uses): string | undefined => find(models, to)?.efforts.find((e) => e.id === current?.effort)?.id;
/** 官方组件要的「现在用的」。空的是没选过；整个没有（undefined）是还没读到 */
export const nextOf = (current?: Uses): { next?: { provider: string; model: string; reasoningEffort?: string } } =>
  (current ? { next: { provider: current.provider ?? '', model: current.model, ...(current.effort ? { reasoningEffort: current.effort } : {}) } } : {});

/** 窗口里读到它在用 said 的那一个，和手上的不一样：清单里认得出是哪一家的，直接照着写；认不出的（null）要重新问 */
export function heardIn({ models }: Models, said: Uses): Uses | null {
  const rows = models.filter((m) => m.id === said.model);
  return rows.length === 1 && (!said.effort || rows[0].efforts.some((e) => e.id === said.effort)) ? { provider: rows[0].provider, model: said.model, ...(said.effort ? { effort: said.effort } : {}) } : null;
}
