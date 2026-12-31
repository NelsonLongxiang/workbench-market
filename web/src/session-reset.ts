/**
 * 原地重置一个会话：现在能不能重置、会动到什么，开始，一直看到那台办完，和每一样怎么写出来（小窗在 components/ResetSession.tsx，服务端在 server/src/services/session-reset.ts）。
 * 只有节点自己的 DSH 会话能重置（A2A-NET 0.8.30 起），只有属主本人亲手点。清空的是它的记录，编号和名字不变；全文在那台上另存一份，市场里不存。
 * 只写那台答回来的：没收到答复的，不说重置了，也不说没有，先去看它记着的是不是这一次。
 */
import { denied, inChinese, insist, pause, type Sent } from './node-session.ts';
import { call, requestId } from './seat-session.ts';
import { unsure } from './session-open.ts';
import { usesText } from './session-model.ts';

const RESET = '/api/node-sessions/reset';
/** 睡着的会话，那台要把整份记录读一遍才说得出会动到什么：服务端等它 45 秒，这里多等一会儿 */
const LOOK_MS = 50_000;

/** 到哪一步了：收起排着的话、清空记录、放回去，再是办完了、没办成 */
export type Step = 'words' | 'log' | 'back' | 'done' | 'failed';
/** 没放回去的一样，原来是什么。cut：后面还有，没给全 */
export interface Missing { what: 'model' | 'permission' | 'plan' | 'goal' | 'words'; was: string; cut?: true }
/** 那台记着的最近一次重置。backup：另存的是哪一份，记录清空了才换；backup_cut：太大，那一份只有开头；backup_deleted：那台核对过，把另存的那个会话删掉了，全文在它的重置插件自己的文件夹里（A2A-NET 0.8.49 起）；shut：没收尾，它现在收不到话 */
export interface Last { operation: string; step: Step; at?: number; ended_at?: number; backup?: string; backup_cut?: true; backup_deleted?: true; missing: readonly Missing[]; shut?: true; said?: string }
/** 能重置，会动到什么。turns：一共几轮，null 是记录太大没数；keeps、messages：交接里最多留最近几轮、一共几句 */
export interface Able {
  can: true; turns?: number | null; messages?: number; keeps?: number; queued: number; schedules: number; last?: Last;
  goal?: { objective: string; phase?: string }; model?: { provider?: string; model: string; effort?: string }; permission?: string; plan?: true; stopped?: true;
}
/** 现在不能重置，为什么 */
export interface Unable { can: false; code?: string; why?: string; said?: string; last?: Last }
export type Look = Able | Unable;
/** 没看成。open：这台还没开通，或者收回了 */
export interface NotSeen { ok: false; text: string; open?: true }

const running = (step?: Step): boolean => step === 'words' || step === 'log' || step === 'back';
/** 照那台给的代号写清楚；没写在这里的，服务端给了中文就照原话 */
const REFUSED = new Map([
  ['unknown-session', '那台上找不到这个会话了。'],
  ['archived', '它已经归档了，重置不了。'],
  ['not-joined', '它没接进网络，要到那台的 DSH 里重置。'],
  ['audit', '那台现在记不了账，没有动它。过一会儿再试。'],
]);
const refused = ({ status, body }: Sent, otherwise: string): NotSeen => ({
  ok: false, text: denied(body)?.text ?? REFUSED.get(String(body?.code ?? '')) ?? (status === 0 ? '连不上市场，稍后再看。' : inChinese(body) ?? otherwise),
  ...(body?.code === 'owner_hands_refused' ? { open: true } : {}),
});

/** 看一眼：不动它 */
export async function lookReset(node: string, session: string, signal: AbortSignal): Promise<{ ok: true; look: Look } | NotSeen> {
  const r = await call(`${RESET}?${new URLSearchParams({ node, session })}`, signal, undefined, false, LOOK_MS);
  return r.status === 200 && typeof r.body?.can === 'boolean' ? { ok: true, look: r.body as unknown as Look } : refused(r, '那台没应答，稍后再看。');
}

/** 正在重置着：再打开小窗，接着看这一次 */
export const underWay = (look: Look): Last | undefined => (running(look.last?.step) ? look.last : undefined);

/** 那台说的「请重试」不照搬：再点有没有用，它不知道，由这里说 */
const plain = (said = ''): string => said.replace(/[，,；;]?\s*请(?:稍后|稍候)?(?:重试|再试)[^。；;]*/g, '');
/** 现在不能重置的，为什么、怎么办。working：清单上写着它正在干活，停下这一轮就行 */
export function whyNot({ code, why, said }: Unable, working: boolean): string {
  switch (code) {
    case 'busy': return working ? '它在干活。先停下这一轮，再重置。' : '它手上还有事：刚又干起活来，或者后台的命令、子任务还没完。等它歇下来再重置。';
    case 'not-live': return why === 'loading' ? '它正在醒过来，过半分钟再看。'
      : why === 'excluded' ? '那台设定了不叫醒它，从这里重置不了。要重置，得先在那台的 DSH 里打开它；那样打开不看内存，装不下会把整台拖停，先看看那台还剩多少内存。'
        : `它睡着，${why === 'memory' ? '那台现在内存不够，' : '那台现在'}叫不醒它，也就重置不了。过一会儿再看。`;
    // 服务端拦下的：挂着几个定时、为什么要等，那一句里写着
    case 'schedules': return `${said}。急的话点「在 DSH 打开」，在那边重置。`;
    case 'unfinished': return '上一次重置还没收尾。点右上角「在 DSH 打开」，在它的重置插件里收尾，再回来。';
    case 'no-reset-plugin': return '那台没装重置会话用的插件，或者版本对不上。';
    default: {
      // 那台放不回去的一种权限，说的是英文
      const odd = /none of the host's named permissions \((.+?)\)/.exec(said ?? '')?.[1];
      return odd ? `它现在的权限（${odd}）不在那台列着的几种里，重置以后放不回去。先到那台的 DSH 里给它选一种，再来重置。` : `那台说现在重置不了${plain(said) ? `：${plain(said)}` : '。'}`;
    }
  }
}

/** 会动到什么，三行：清空的、留给它的、照旧的 */
export function factsOf({ turns, messages, keeps, schedules, goal, model, permission, plan }: Able): (readonly [name: string, text: string])[] {
  const last = keeps && Math.min(keeps, turns ?? keeps);
  return [
    ['清空', `${turns === null ? '现在的全部记录（太大，没数有几轮）' : turns === undefined ? '现在的全部记录' : `现在的 ${turns} 轮`}。全文在那台上另存一份`],
    ['留给它', `最近${last ? ` ${last} ` : '几'}轮里说过的${messages ? ` ${messages} 句` : ''}话，写成一份交接`],
    ['照旧', ['编号', '名字', model && `模型（${usesText({ model: model.model, effort: model.effort })}）`, permission && '权限', plan && '只做计划', goal && '长期目标', schedules > 0 && `${schedules} 个定时`].filter(Boolean).join('、')],
  ];
}

const STEPS = new Map<Step, string>([['words', '正在收起排着的话'], ['log', '正在清空记录、写交接'], ['back', '正在放回模型、权限、目标和排着的话']]);
export const stepText = (step?: Step): string => (step && STEPS.get(step)) ?? '正在开始';

/** 没放回去的一样写成什么。put：能放进输入框的那一句，由他自己点「发出」；how：不能的，去哪补 */
export function partOf({ what, was, cut }: Missing): { name: string; text: string; put?: string; how?: string } {
  const text = cut ? `${was.replace(/…$/, '')}…（后面还有，这里没给全）` : was;
  switch (what) {
    case 'model': return { name: '模型', text, how: '在「发出」旁边再选一次' };
    case 'permission': return { name: '权限', text, how: '到那台的 DSH 里再设一次' };
    case 'plan': return { name: '只做计划', text: '原来开着', how: '到那台的 DSH 里再开一次' };
    // 那台在目标后面写着它当时在做还是停着
    case 'goal': { const goal = was.replace(/ \([a-z-]+\)$/, ''); return { name: '长期目标', text: cut ? text : goal, ...(cut ? { how: '再对它说一遍要的结果' } : { put: `/goal ${goal}` }) }; }
    default: return { name: '排着的一句', text, ...(cut ? { how: '太长，要再说一遍' } : { put: was }) };
  }
}

/** 怎么收的场。refused：没开始；lost：没等到结果。text：写给他看的那一句；twice：和上一次卡在同一处，再点多半还是这样，给他另一条路 */
export interface Ended { state: 'done' | 'failed' | 'refused' | 'lost'; text: string; last?: Last; twice?: true }
/** 什么都没落下，说一声就行，不用他再看 */
export const clean = ({ state, last }: Ended): boolean => state === 'done' && !last!.missing.length && !last!.shut;

/** 那台说的英文里认得的两句：记录放回原样了的，前面已经说过，不再说一遍 */
const toldOf = (said = ''): string => (/^it did not go through, and the log was put back/.test(said) ? '' : /^the host stopped before it was over/.test(said) ? '那台中途停过，没办完。' : plain(said) && `那台说：${plain(said).replace(/([^。.!！?？])$/, '$1。')}`);
/** 上一次办成了没有：没成的带上为什么，他再点之前就看得到 */
export const wentHow = ({ step, said }: Last): string => (step === 'done' ? '办完了。' : `没办成。${toldOf(said)}`);
/** 记录清空了没有，看另存的那一份换没换；没看到点之前是什么样的，说不准 */
function endOf(last: Last, was?: Able): Ended {
  const { step, backup, backup_cut, backup_deleted, missing, shut, said } = last, emptied = was && backup !== was.last?.backup, done = step === 'done';
  const twice = !done && !shut && emptied === false && !!said && was?.last?.said === said;
  const how = shut ? '重置没收尾，现在说什么它都收不到。点右上角「在 DSH 打开」，在它的重置插件里收尾。'
    : done ? `重置好了。${backup_deleted ? '全文在那台重置插件自己的文件夹里。' : backup_cut ? '记录太大，全文在那台重置插件自己的文件夹里。' : ''}${was?.stopped ? '它先歇着，等你说下一句。' : ''}`
      : emptied ? '记录清空了，可是那台没能重新载入它。' : emptied === false ? '没重置成，记录还是原来的样子。' : '没重置成。';
  return { state: done ? 'done' : 'failed', last, ...(twice ? { twice } : {}), text: how + toldOf(said) + (twice ? '和上一次卡在同一处。急的话点「在 DSH 打开」，在那边重置。' : '') + (missing.length ? `有 ${missing.length} 样没放回去：` : '') };
}

/** 几毫秒看一次到哪一步了；一直没有结果的，最多看多久 */
const EVERY = 1_000, WATCH_FOR = 3 * 60_000, LATER = '过一会儿再点「重置」，那里写着这一次怎么样了。';

/** 看着这一次（operation）办完。不知道编号的，那台记着的换了一次就是它；看到了没换的，是没有开始 */
export async function watchReset(node: string, session: string, operation: string | undefined, was: Able | undefined, signal: AbortSignal, onStep: (step: Step) => void): Promise<Ended> {
  for (const until = Date.now() + WATCH_FOR; Date.now() < until && !signal.aborted; await pause(EVERY, signal)) {
    const seen = await lookReset(node, session, signal);
    if (!seen.ok) continue;
    const { last } = seen.look;
    if (operation === undefined) {
      if (last === undefined || last.operation === was?.last?.operation) return { state: 'refused', text: '没收到那台的答复；看过了，它没有开始重置。再点一次。' };
      operation = last.operation;
    }
    if (last?.operation !== operation) continue;
    if (!running(last.step)) return endOf(last, was);
    onStep(last.step);
  }
  return { state: 'lost', text: (operation === undefined ? '没收到那台的答复，不知道重置了没有。' : '还没看到它办完，那台会接着办。') + LATER };
}

/** 点下去那一刻，它已经不是刚才看到的样子了 */
const BEGAN = new Map([
  ['queued', '刚才又有话排进来了，没有重置。'],
  ['busy', '它刚才又忙起来了，没有重置。'],
  ['resetting', '它已经在重置了。'],
  ['not-live', '那台没叫醒它，没有重置。'],
  ['no-reset-plugin', '那台没装重置会话用的插件，或者版本对不上。'],
]);
/** 重置：开始，再看着它办完。was：点之前看到的样子；queue：排着的话放回去还是撤掉；hand：他亲手点的。没收到答复的拿同一个编号再送几次，那台认得出是同一下，不会重置两遍 */
export async function runReset(node: string, session: string, was: Able, queue: 'keep' | 'drop' | undefined, hand: object, signal: AbortSignal, onStep: (step: Step) => void): Promise<Ended> {
  const id = requestId(), { r } = await insist(() => call(RESET, signal, { node, session, ...(queue ? { queue } : {}), ...hand, request_id: id }), signal, undefined, unsure);
  const operation = r.status === 200 && typeof r.body?.operation === 'string' ? r.body.operation : undefined;
  if (operation === undefined && !unsure(r) && r.body?.code !== 'node_session_node_response') return { state: 'refused', text: BEGAN.get(String(r.body?.code ?? '')) ?? refused(r, '那台没有接，稍后再点。').text };
  return watchReset(node, session, operation, was, signal, onStep);
}
