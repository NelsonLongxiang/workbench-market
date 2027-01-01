import type { Member, Team } from './team-view';

export type SeatTarget = { host: string; team: string; seat: string; seat_id: string };
/** 他本人在页面上亲手发的才带（server/src/services/owner-voice.ts）：own 说明是亲手发的，time_zone 让话里说的几点按他这里算 */
export interface ByHand { own: true; time_zone: string }
/** 一句话带着的：是不是本人亲手发的；draft：照哪份智能体替他拟的草稿发的（只有「会话」页有） */
export type SaidWith = Partial<ByHand> & { draft?: string };
export type SeatAction = ({ action: 'steer' | 'queue'; text: string; images?: readonly string[]; requestId?: string } & SaidWith) | { action: 'stop' };
/** 非属主排着的话是谁发来的（0.8.44 起） */
export interface QueuedFrom { kind: string; name?: string }
/** 节点报上来的还在排着（或没送进去）的一句：said（或老宿主的 request_id）是说那句时的编号；没有编号的是窗内手打或别人说的话（0.8.44 起带 from）；text 与 mine 由节点或市场服务端补全。
 *  后三样是市场写的（server/src/services/session-deliver.ts）。kept：会话空下来了也不替他送，为什么；going：从那台撤回来了，手上正送着；why：上一回那个窗口没收，为什么 */
export interface QueuedMessage { said?: string; at?: number; lost?: string; text?: string; cut?: boolean; mine?: boolean; by?: 'window' | 'other'; from?: QueuedFrom; kept?: string; going?: boolean; why?: string }
/** 撤回排着的话的应答 */
export type RecallResult =
  | { ok: true; recalled: true; replayed?: boolean }
  | { ok: true; recalled: false; why: 'read' | 'gone' }
  | { ok: false; text: string; unavailable: boolean; unsure?: true; noRecall?: true; why?: string; code?: string };
/** 一件事里的一块：说的话、它想的（text）、一次调用（id、name、arguments）；别的（图、文件）只写是哪一种。cut：太长，只给了开头；total：一共多长（只给属主的「会话」页） */
export interface SessionBlock { type: string; text?: string; id?: string; name?: string; arguments?: string; cut?: boolean; total?: number }
/** 会话里的一件事（server/src/services/session-page.ts）。seq 是它在记录里的位置：越往后越大，不会变，不连着。from：这句话节点记的是哪种来历；speaker：节点写明了的是谁说的；call：是哪次调用的结果；
 *  steps：只要两边说的话时，这句后面又调了几个工具（只给属主）；files：它用「交付」交出来的文件，路径照它写的原样（只给属主的「会话」页） */
export interface SessionEvent {
  type: 'user/message' | 'assistant/message' | 'tool/result' | 'deliverables/presented';
  seq: number; time?: number; from?: string; speaker?: { kind: 'owner' | 'colleague' | 'agent'; name: string; via?: string; note?: string }; call?: string; failed?: boolean; steps?: number; files?: { path: string; description?: string }[]; content: SessionBlock[];
}
/** 从旧到新。next：还有更早的，从它往前读；anew：那边的记录换过了，手上的都不算数；now：读的时候它在做什么；voice：他从这里说的话，那台当他本人说的（true），还是当代办（false）；queued：还在排着（或没送进去）的几句。后三样只给属主 */
export interface SessionPage { events: SessionEvent[]; next?: number; anew?: boolean; now?: Doing; voice?: boolean; queued?: QueuedMessage[] }
/** model、effort：在用哪个模型、想到哪一档，照那边的写法；goal：它的目标写着什么，停下的、做完了的也给，cut 是太长只给了开头。旧版本都不说 */
export interface Doing { state: string; why?: string; model?: string; effort?: string; goal?: { id?: string; objective: string; cut?: boolean } }
/** 读哪一段、多少件、每段话要多长；after：只要这一件以后的，和 before 不一起用；said：只要两边说的话；skip：每段话从第几个字给起，和 before 一起用（只有「会话」页认） */
export interface PageAsk { before?: number; after?: number; limit?: number; chars?: number; said?: boolean; skip?: number }
/** unheard：那台不认他本人的话了，这句没发出去，再发就是代办；gone：照着发的那份草稿刚被收回、发过了，这句也没发出去；asleep：没叫醒它，从那台的 DSH 打开可能把整台拖停；answered：送到了，那台答的是这条命令现在办不了；unsure：没收到准信，可能办了，也可能没有 */
export type SessionProblem = { ok: false; text: string; unavailable: boolean; unheard?: true; gone?: true; asleep?: true; answered?: true; unsure?: true };
/** decision：照这句办了，它不进会话；queued：打进了它的窗口，它在忙，话排在它自己那里；resumed：这一轮停了，它马上接着看前面排着的话；requestId：实际发给节点的请求编号 */
export type SessionResult<T> = { ok: true; data: T; decision?: boolean; queued?: boolean; resumed?: boolean; requestId?: string } | SessionProblem;
/** 发之前就写在输入框旁边的：节点太旧，或者还没给市场配「属主本人的话」那份委托 */
export const AS_PROXY_SHORT = '这台会当成代办的话';
export const AS_PROXY = '这台现在会把你的话当成代办。要算你本人说的，到它自己的 DSH 里说。';
/** 话从会话之间的管道送进它的窗口（清单上的 as_peer）：那边写的是别的会话说的，他点的头不算数 */
export const AS_PEER = '它会当成别的会话说的，要拍板的话请到窗口里说。';
const ROUTE = '/api/teams/seat-session';
/** 说一句可能要先把睡着的会话叫醒，服务端最多等节点 45 秒 */
const READ_MS = 30_000, WRITE_MS = 60_000;
const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const matchesTeam = (v: unknown, t: Team) => {
  const r = record(v);
  return r?.host === t.host && r.team === t.team;
};

/** 入口只看登录人的关系清单和当前团队卡。每次实际操作由服务端重新核权。 */
export function canOpenSeatSession(mine: unknown, team: Team, member: Member): boolean {
  const r = record(mine);
  if (!r || typeof r.principal !== 'string' || !r.principal || !team.in_roster || !team.host || !team.team || !member.seat) return false;
  if (Array.isArray(r.teams) && r.teams.some(t => matchesTeam(t, team)) && team.leads.some(lead => lead.principal === r.principal)) return true;
  return member.assigned_to?.principal === r.principal && Array.isArray(r.members) && r.members.some(value => {
    const seat = record(value);
    return seat && matchesTeam(seat, team) && seat.seat === member.seat && (seat.seat_id ?? '') === member.seat_id;
  });
}

/** status 为 0：没收到答复（断网、超时） */
/** last：这一页要关了，关掉以后也要送到；most：最多等多少毫秒 */
export async function call(url: string, signal: AbortSignal, body?: object, last = false, most = body ? WRITE_MS : READ_MS) {
  try {
    const response = await fetch(url, {
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(most)]),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), keepalive: last,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    });
    return { status: response.status, body: record(await response.json().catch(() => null)) };
  } catch {
    return { status: 0, body: null };
  }
}

export async function getSeatSessionRelations(signal: AbortSignal): Promise<unknown> {
  const r = await call('/api/teams/mine', signal);
  return r.status === 200 ? r.body : null;
}

/** 本人的话没按本人说的送成：照服务端的原话写，会话照样看 */
export const ownProblem = ({ code, error }: Record<string, unknown> = {}): SessionProblem | null =>
  (typeof code === 'string' && code.startsWith('owner_voice_') && typeof error === 'string' ? { ok: false, text: error, unavailable: false, ...(code === 'owner_voice_refused' ? { unheard: true } : {}) } : null);

/** 睡着的会话没叫醒，话没送到：照那台说的为什么写，没说的（A2A-NET 0.8.29 和更早）多半也是内存不够。
 *  在那台的 DSH 里打开它是不看内存的，装不下整台会停：内存那一关没过的（asleep），都不引他去那里。of：要办的是单子上的一件，还是一条目标的命令，还是聊天室里说的一句；不写是输入框里的一句 */
export function notWoken(action: Pick<SeatAction, 'action'>, body: Record<string, unknown> | null, of?: 'list' | 'goal' | 'room'): SessionProblem | null {
  if (body?.code !== 'not-live') return null;
  const said = (text: string, asleep = false): SessionProblem => ({ ok: false, text, unavailable: false, ...(asleep ? { asleep } : {}) });
  const [kept, again] = of === 'list' ? ['这件事还在单子上，', '再点。'] : of === 'goal' ? ['目标没动，', '再试。'] : of === 'room' ? ['这句没有送过去，', '再送一次。'] : ['你这句还留在输入框，', '再发。'], later = `${kept}过一会儿${again}`, stay = '先别去 DSH 打开它，会把整台拖停。';
  if (action.action === 'stop') return said('它没在跑，没有要停的。');
  if (body.why === 'loading') return said(`它正在醒过来，一时还没好。${kept}过半分钟${again}`);
  if (body.why === 'reset') return said(`上一次重置还没收尾，现在说什么它都收不到。${kept}先到那台 DSH 的重置插件里收尾。`);
  if (body.why === 'failed') return said(`那台没能把它加载起来，原因记在那台的 a2a/plugin.log 里。${later}`);
  if (body.why === 'excluded') return said(`那台设定了不叫醒它，只能在那台的 DSH 里打开。那样打开不看内存，装不下会把整台拖停，先看看那台还剩多少内存。${kept.slice(0, -1)}。`, true);
  return said((body.why === 'memory' ? '这台内存不够，暂时叫不醒它。' : '暂时叫不醒它，多半是这台内存不够。') + later + stay, true);
}

/** 助理所在节点还没和市场接通时，给本人看的话：说清现状和该由谁做，不把凭据库、配对这些管理员的词抛给本人 */
export const SEAT_NOT_CONNECTED = '助理暂时连不上：市场还没和它所在的节点接通。你不用做什么，管理员接通后就能直接跟它说话。';
function problem(status: number, body: Record<string, unknown> | null, writing = false): SessionProblem {
  const code = body?.code ?? body?.error, own = ownProblem(body ?? undefined);
  if (own) return own;
  if (code === 'outbound_off') return { ok: false, text: '对外已断开，暂时无法读取或操作席位会话。', unavailable: true };
  if (status === 401) return { ok: false, text: '请用个人账号重新登录后打开席位会话。', unavailable: true };
  if (code === 'seat_session_no_session') return { ok: false, text: '暂无会话：这个席位在节点上还没有可以打开的会话，等它在节点上开始会话后再来看。', unavailable: true };
  if (typeof code === 'string' && (/^(work_item_|conversation_)/.test(code) || code === 'reason_required')) {
    const message = code === 'conversation_release_no_longer_reversible' ? '这次放行已无法撤回，请刷新事项状态。' :
      code === 'reason_required' ? '请在指令中补上理由。' : '事项指令未执行，请核对事项状态、权限和输入。';
    return { ok: false, text: message, unavailable: false };
  }
  // 市场和席位所在的节点还没接通（凭据库取不到节点委托、还没配对、节点版本对不上）：这是管理员的事，普通人照原话看不懂也做不了什么
  if (typeof code === 'string' && /^seat_session_(vault_unavailable|pairing_[a-z_]+|node_version)$/.test(code)) {
    return { ok: false, text: SEAT_NOT_CONNECTED, unavailable: true };
  }
  if (status === 404 || code === 'seat_session_node_changed') {
    return { ok: false, text: '当前看不到这个席位的会话，请刷新团队页后重新打开。', unavailable: true };
  }
  if (status === 0) return { ok: false, text: writing ? '未收到操作结果，请先刷新会话确认。' : '暂时连不上市场，请重试。', unavailable: writing };
  const detail = typeof body?.message === 'string' ? body.message
    : typeof body?.code === 'string' && typeof body.error === 'string' ? body.error : '';
  return {
    ok: false, unavailable: status === 403 || status >= 500,
    text: detail.trim() ? '节点或市场拒绝了请求：' + detail.trim().slice(0, 512) : '暂时无法访问席位会话，请刷新后重试。',
  };
}

/** 只要了 after 以后的，那台照办了没有：中间没隔着，也没说记录换过，就是多出来的几件。旧版本不认，给的是一整页：null，要自己去对 */
export const newerIn = ({ events, next, anew }: SessionPage, after: number | undefined): readonly SessionEvent[] | null =>
  (after !== undefined && !anew && next === undefined && events.every((e) => e.seq > after) ? events : null);
/** 读一页的查询参数 */
export function pageQuery(target: Record<string, string>, { before, after, limit = 20, chars = 4000, said, skip }: PageAsk): URLSearchParams {
  const query = new URLSearchParams({ ...target, limit: String(limit), chars: String(chars) });
  if (before !== undefined) query.set('before', String(before));
  if (after !== undefined) query.set('after', String(after));
  if (said) query.set('steps', 'none');
  if (skip !== undefined) query.set('skip', String(skip));
  return query;
}
/** 读到的一页。每件事的样子服务端逐项核过；这里只认得出是不是这种页（刚上线时，开着的旧页面会读到新写法，反过来也有） */
export function pageOf({ events, next, anew, now, voice, queued }: Record<string, unknown>): SessionResult<SessionPage> {
  const listed = Array.isArray(queued) ? queued.flatMap((x) => {
    const r = record(x);
    if (!r) return [];
    const said = typeof r.said === 'string' && r.said
      ? r.said
      : typeof r.request_id === 'string' && r.request_id
        ? r.request_id
        : undefined;
    const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : undefined;
    const text = typeof r.text === 'string' ? r.text : undefined;
    const rawFrom = record(r.from);
    const fromKind = typeof rawFrom?.kind === 'string' && rawFrom.kind.trim() ? rawFrom.kind.trim() : undefined;
    const fromName = typeof rawFrom?.name === 'string' && rawFrom.name.trim() ? rawFrom.name.trim() : undefined;
    const from: QueuedFrom | undefined = !said && fromKind ? { kind: fromKind, ...(fromName ? { name: fromName } : {}) } : undefined;
    if (said === undefined && text === undefined && at === undefined && from === undefined) return [];
    const by: 'window' | 'other' | undefined = r.by === 'window' || r.by === 'other' ? r.by : undefined;
    return [{
      ...(said !== undefined ? { said } : {}),
      ...(at !== undefined ? { at } : {}),
      ...(typeof r.lost === 'string' && r.lost ? { lost: r.lost } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(r.cut === true ? { cut: true } : {}),
      ...(r.mine === true ? { mine: true } : {}),
      ...(by !== undefined ? { by } : {}),
      ...(from ? { from } : {}),
      ...(typeof r.kept === 'string' && r.kept ? { kept: r.kept } : {}),
      ...(r.going === true ? { going: true } : {}),
      ...(typeof r.why === 'string' && r.why ? { why: r.why } : {}),
    }];
  }) : undefined;
  return Array.isArray(events) ? { ok: true, data: { events, ...(typeof next === 'number' ? { next } : {}), ...(anew === true ? { anew } : {}), ...(now ? { now: now as Doing } : {}), ...(typeof voice === 'boolean' ? { voice } : {}), ...(listed !== undefined ? { queued: listed } : {}) } }
    : { ok: false, text: '市场刚更新过，请刷新页面再看。', unavailable: true };
}

export async function readSeatSession(target: SeatTarget, ask: PageAsk, signal: AbortSignal): Promise<SessionResult<SessionPage>> {
  const r = await call(ROUTE + '?' + pageQuery({ ...target }, ask), signal);
  return r.status !== 200 || r.body?.ok !== true ? problem(r.status, r.body) : pageOf(r.body);
}

/** 他在页面上亲手打、亲手点「发出」的，算他本人说的：那台认，这一下也是人按的（页面脚本自己触发的不算） */
export const byHand = (voice?: boolean | null): Partial<ByHand> =>
  (voice && navigator.userActivation?.isActive !== false ? { own: true, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {});

export const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');

export async function sendSeatAction(target: SeatTarget, action: SeatAction, signal: AbortSignal): Promise<SessionResult<string>> {
  const r = await call(ROUTE, signal, { ...target, ...action, request_id: requestId() });
  if (r.status !== 200 || r.body?.ok !== true) return notWoken(action, r.body) ?? problem(r.status, r.body, true);
  if (r.body.conversation_decision === true) {
    const state = r.body.state === 'held' ? '已撤回放行' : r.body.state === 'delivered' ? '已放行，等待派出' :
      r.body.state === 'done' ? '已验收' : '已退回';
    const undo = typeof r.body.undo_command === 'string' && typeof r.body.undo_until === 'string'
      ? '。派出前可输入 ' + r.body.undo_command + ' 撤回。截止时间 ' + new Date(r.body.undo_until).toLocaleTimeString() : '';
    return { ok: true, data: state + undo, decision: true };
  }
  return actionResult(action, r.body, '助理已被叫醒，正在处理这句话。') ?? { ok: false, text: '节点未确认操作结果，请先刷新会话确认。', unavailable: true };
}

const STANDS = '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改。';
/** 「/goal …」那台当场办的结果可能是英文的：常见的几句写成中文，别的照原文 */
export function goalText(done: boolean, said: string): string {
  const s = said.trim();
  if (/^Goal created/.test(s)) return '目标立上了，它开始做。';
  if (/^Goal updated/.test(s)) return '目标改好了。';
  if (/^Goal resumed/.test(s)) return '目标恢复了，它会接着做。';
  if (/^Goal paused/.test(s)) return '目标按停了。';
  if (/^Goal cleared/.test(s)) return '目标撤掉了。';
  if (/^No goal/.test(s)) return '它现在没有目标。';
  if (/^A goal is already /.test(s)) return STANDS;
  if (/not valid for the current state/.test(s)) return '这条现在办不了：它的目标可能已经在做、已经做完，或者轮数用完了。轮数用完的，说一句「加几轮，继续做」。';
  const round = (prefix: RegExp, zh: string) => {
    const m = prefix.exec(s);
    return m ? `${zh}${m[1] ? `，第 ${m[1]} 轮` : ''}。` : null;
  };
  return round(/^the goal is being worked on(?:, round (\d+\/\d+))?$/, '目标在做')
    ?? round(/^the goal is paused(?:, round (\d+\/\d+))?$/, '目标停着')
    ?? round(/^the goal is reached(?:, round (\d+\/\d+))?$/, '目标做完了')
    ?? round(/^the goal has stopped: the session says it cannot go on(?:, round (\d+\/\d+))?$/, '目标停下了，会话说做不下去')
    ?? round(/^the goal has stopped: its rounds are used up(?:, round (\d+\/\d+))?$/, '目标停下了，轮数用完')
    ?? (/^there is no goal$/.test(s) ? '没有目标。'
      : /^the goal is taken away$/.test(s) ? '目标撤掉了。'
      : /^say what the goal is$/.test(s) ? '要写目标是什么。'
      : /^an unfinished goal stands:/.test(s) ? STANDS
      : s || (done ? '办好了。' : '没办成，那台没说原因。'));
}

/** 说或停成了之后给人看的；节点的答复对不上做的事，就是没确认（null） */
export function actionResult(action: SeatAction, body: Record<string, unknown>, woken: string): SessionResult<string> | null {
  if (action.action === 'stop') {
    return typeof body.stopped !== 'boolean' ? null : { ok: true, data: body.stopped ? '已停止当前轮，队列保留。' : '当前没有可停止的轮次。' };
  }
  // 本人说的「/goal …」：那台当场办了，不进会话（DSH 与支持目标的窗口会话都走这里）
  if (body.delivered === 'command') {
    const text = goalText(body.done === true, String(body.result ?? ''));
    return body.done === true ? { ok: true, data: text, decision: true } : { ok: false, text, unavailable: false, answered: true };
  }
  // 别的电脑上的：那台的程序替他打进窗口，或者送进从网页上开的会话
  if (body.window === true) return body.delivered === 'steered' ? { ok: true, data: '送到了，它已经读到。' } : body.delivered === 'queued' ? { ok: true, data: '送到了。它在忙，手上这一步完了就看到。', queued: true } : null;
  if (body.delivered !== (action.action === 'steer' ? 'steered' : 'queued')) return null;
  // #1107：席位闲着时服务端先叫醒它再送话（woken），本人看到的是「它已经在处理」，不是「排上了」
  return { ok: true, data: body.woken === true ? woken : action.action === 'steer' ? '已发给当前轮。' : '已加入队列。' };
}
