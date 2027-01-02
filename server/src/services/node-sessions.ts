/**
 * 属主的会话页：各节点上有哪些会话，看其中一个的最近过程、对它说话、停它的当前轮。
 *
 * 用的就是「席位会话」那份配对（同一条凭据、同一组动作：session.list / read / prompt / stop），不另外配对；
 * 只有属主本人亲手发的话走另一份（owner-voice.ts），配了的节点才当成他本人说的。读一页时一并说明这个节点配没配（voice）。
 * 只有启用的市场属主能用。每次等过节点或凭据库之后，把内容交出去、再往节点发之前，都按现状再核一遍人和节点。
 * 一个节点一个请求：哪台没应答只影响它自己。会话内容只经过这里，不入库、不进日志。
 *
 * 清单一行的样子由 A2A-NET 定（GET /__dsh_a2a/user/sessions，0.8.28 起齐全），别家 harness 的会话也报到同一处。
 * 0.8.32 起清单外面还有 clicks：这台上要属主本人点「允许」的配对。没有这一项是那台还说不出，不是没有。
 * 还没报 harness、state、can 的节点，按它现有的 live、status 推；没见过的 harness、state、why 原样交出去。
 * 别的电脑上开着的窗口（也是 0.8.32 起），那台肯代他打字的，can 里有 say；不肯的写着为什么（mute）。那里只认他本人亲手发的话。
 * 0.8.41 起，能插进手上这一轮的写着 steer，能排到这一轮完的写着 queue，能停下的写着 stop；插不了、停不了的写着为什么（cannot）。
 * 从网页上开的会话（0.8.34 起，session-open.ts）不在窗口里：行上写着文件夹、动手前问不问（asks_first），正问着的几步在 permits 里，别处没有地方答。
 * 空着的窗口，说的话当场打进去，不当「排着」的送；先前排着的，会话空下来了由市场送（session-deliver.ts）。
 * 停下来让他选的（DSH 0.8.31 起，Claude Code 的窗口 0.8.38 起），waiting 的那一条带着编号和几题（key、questions），也在页面上答（session-open.ts）；没有这两样的，只能到它自己那里答。
 */
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { neighbourCard } from '../a2a/peer-card.ts';
import { db } from '../db.ts';
import { keyFingerprint } from './a2a-peers.ts';
import { CANNOT, fail, NodeDelegateService, nodeFailure, object, PAGE_TIMEOUT_MS, PROMPT_TIMEOUT_MS, type JsonObject } from './node-delegate.ts';
import { actOnSession, clientOptions, SEAT_SESSION_DELEGATE, SESSION_ID, sessionClient, type SessionClient, type SessionOperation } from './seat-sessions.ts';
import { unnumberedQueuedOf, type PageAsked } from './session-page.ts';
import type { OwnerHandsService } from './owner-hands.ts';
import { atRest, browserMark, typedIntoWindow, type SessionDeliverService } from './session-deliver.ts';
import type { SessionFilesService } from './session-files.ts';
import { goalByHand, isGoalCommand, type Browser, type OwnerVoiceService } from './owner-voice.ts';
import type { OwnerDeputyService } from './owner-deputy.ts';
import type { GrantService } from './grant.ts';
import type { PrincipalService } from './principal.ts';
import type { RoomService } from './rooms.ts';
import type { SessionLetsService } from './session-lets.ts';
import type { SessionWatchService } from './session-watches.ts';
import { acceptsIndexedText, acceptsWindowGoal, indexedReport } from '../session-sources.ts';
import { besidesTask } from '../task-lines.ts';
import { machineStatsOf, readMachineStatsHistory, recordMachineStats, sessionMemoryOf } from './machine-stats.ts';
import { detectImageType, IMAGE_MAX_BYTES } from './session-images.ts';
import type { CachedQuestionAsk, CachedQuestionItem } from './owner-choices.ts';

/** 别家 harness 报来的会话：前面是哪一家 */
const REPORTED_ID = /^[a-z0-9][a-z0-9-]{0,31}:[A-Za-z0-9._:-]{1,128}$/;
/** 会话编号写得对不对；有没有、能不能翻看和说话，由节点说了算 */
export const isSessionId = (v: unknown): v is string => typeof v === 'string' && v.length <= 161 && (SESSION_ID.test(v) || REPORTED_ID.test(v));

/** 节点一次最多给两百行，这里放宽到五百，再多的不收 */
const MAX_ROWS = 500;
export const clip = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const chars = [...v.trim()];
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
};
/** 时刻：毫秒数，或者能认出来的时间写法 */
export const instant = (v: unknown): number | undefined => {
  const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return ms > 0 && ms <= 8_640_000_000_000_000 ? ms : undefined;
};
const webLink = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v.length > 2000) return undefined;
  try { return ['http:', 'https:'].includes(new URL(v).protocol) ? v : undefined; } catch { return undefined; }
};
export const machineOf = (v: unknown): JsonObject | undefined => {
  if (!object(v)) return undefined;
  const id = clip(v.id, 200), name = clip(v.name, 200), seenAt = instant(v.seenAt);
  return id || name ? { ...(id ? { id } : {}), ...(name ? { name } : {}), ...(seenAt ? { seen_at: seenAt } : {}) } : undefined;
};

/** 断线、那台重启停下的目标，宿主自己会接着转（0.8.32 起）；没事可做的，自己歇一会儿再转（0.8.37 起）：接过几次、最近一次几时、下一次几时；over 是不再自己接，why 是为什么停、为什么歇 */
const pickupOf = (v: unknown): JsonObject | undefined => (object(v) && Number.isSafeInteger(v.times) && (v.times as number) >= 0
  ? { times: v.times, at: instant(v.at), next: instant(v.next), ...(v.over === true ? { over: true } : {}), why: clip(v.why, 40) } : undefined);
/** 它的目标走到哪：在转，或者停着、为什么停，转了几轮；id 认得出是不是同一个目标。立的是什么不交出去 */
const goalOf = (v: unknown): JsonObject | undefined => (object(v) && (v.state === 'active' || v.state === 'stopped') && [v.rounds, v.maxRounds].every((n) => Number.isSafeInteger(n) && (n as number) >= 0)
  ? { id: clip(v.id, 100), state: v.state, why: clip(v.why, 40), rounds: v.rounds, maxRounds: v.maxRounds, pickup: pickupOf(v.pickup) } : undefined);
/** 没入网、目标没做完的会话：在这里看不了、说不了话，只列出来 */
const outsideOf = (v: unknown): JsonObject[] => (object(v) && Array.isArray(v.goals) ? v.goals.slice(0, MAX_ROWS).flatMap((x) => {
  const goal = object(x) ? goalOf(x.goal) : undefined;
  return goal && typeof x.id === 'string' && SESSION_ID.test(x.id) ? [{ id: x.id, name: clip(x.name, 200) ?? x.id, goal }] : [];
}) : []);

/** 等属主到那台的页面上点「允许」的。名字是来要的那边自己报的，只当文字；link 只收那台上的路径。认不出是哪一种的也列出来 */
const clicksOf = (v: unknown[]): JsonObject[] => v.slice(0, 50).flatMap((x) => {
  if (!object(x) || typeof x.id !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(x.id) || typeof x.link !== 'string' || !/^\/(?![/\\])[\x21-\x7e]{1,500}$/.test(x.link)) return [];
  // 带台名的那种最长 41 个字（desk.ask: 加 32）：截短了，写出来的就是另一台
  const scope = Array.isArray(x.scope) ? x.scope.slice(0, 20).flatMap((s) => clip(s, 64) ?? []) : [];
  return [{
    id: x.id, kind: clip(x.kind, 40), name: clip(x.name, 80), code: clip(x.code, 20), link: x.link, since: instant(x.since), until: instant(x.until),
    ...(Number.isSafeInteger(x.days) && (x.days as number) > 0 ? { days: x.days } : {}), ...(scope.length ? { scope } : {}),
  }];
});

/** 照原样还给节点的编号、路径：太长的、带控制字的不要，不截短 */
export const exact = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/\p{Cc}/u.test(v);
/** 动手前问的几步：要跑的命令、要改的文件，和能选的回答。照着批的就是这些字，所以原样给；放不下截了的写明 */
const permitsOf = (v: unknown): JsonObject[] => (Array.isArray(v) ? v.slice(0, 8) : []).flatMap((x) => {
  if (!object(x) || !exact(x.key)) return [];
  let cut = x.cut === true;
  const whole = (text: unknown, max: number): string | undefined => { if (typeof text !== 'string') return undefined; cut ||= text.length > max; return text.slice(0, max); };
  const command = whole(x.command, 4000), changes = (Array.isArray(x.changes) ? x.changes.slice(0, 10) : []).flatMap((c) => (object(c) && typeof c.path === 'string' && typeof c.after === 'string'
    ? [{ path: whole(c.path, 1024), before: whole(c.before, 8000), after: whole(c.after, 8000), ...(c.cut === true ? { cut: true } : {}) }] : []));
  const options = (Array.isArray(x.options) ? x.options.slice(0, 10) : []).flatMap((o) => (object(o) && exact(o.key) ? [{ key: o.key, kind: clip(o.kind, 40), name: clip(o.name, 100) }] : []));
  return [{ key: x.key, at: instant(x.at), kind: clip(x.kind, 40), title: clip(x.title, 200), ...(command?.trim() ? { command } : {}), ...(changes.length ? { changes } : {}), ...(cut ? { cut } : {}), options }];
});

/** 一次最多问这么多题，一题最多这么多个选项 */
export const QUESTIONS_MAX = 20, OPTIONS_MAX = 50;
/** 选项的原文：答的时候一个字不差地还给那边 */
export const labelled = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 2000;
/** 停下来问他的几题。选项原样给，别的太长的截短、写明。有一题认不全的整次都不给：少答一题那边不收，猜着答更不行 */
const questionsOf = (v: unknown): JsonObject[] | undefined => {
  if (!Array.isArray(v) || v.length > QUESTIONS_MAX) return undefined;
  const all = v.flatMap((q) => {
    if (!object(q) || !exact(q.id)) return [];
    let cut = q.cut === true;
    const part = (text: unknown, max: number): string | undefined => { cut ||= typeof text === 'string' && [...text.trim()].length > max; return clip(text, max); };
    const { id, options = [] } = q, question = part(q.question, 2000), header = part(q.header, 200), detail = part(q.detail, 8000);
    if (!question || !Array.isArray(options) || options.length > OPTIONS_MAX || !options.every((o) => object(o) && labelled(o.label))) return [];
    const given = options.map(({ label, description }) => ({ label, description: part(description, 500) }));
    return [{ id, question, header, detail, options: given, ...(q.multiSelect === true ? { multiSelect: true } : {}), ...(cut ? { cut } : {}) }];
  });
  return all.length && all.length === v.length && new Set(all.map(({ id }) => id)).size === all.length ? all : undefined;
};

/** 页面上能对一个会话办的几样：翻看、说一句、停下这一轮 */
const ABILITIES = ['read', 'say', 'stop'];
/** 那一行亲口写着才有的：看它写的文件、给会话改名、撤回排着的话。没写 can 的旧节点不算 */
const TOLD = ['files', 'rename', 'recall'];
/** 别的电脑上的，另有换模型、让一个智能体对它说话的开关（0.8.49 起）。节点自己的 DSH 会话，换模型看的是他点没点过「亲手办的几样」那一份；开关用不着 */
const TOLD_FAR = [...TOLD, 'model', 'lets'];
/** 那台上，哪几个智能体可以对这个会话说话：是谁、开的时候记下的名字、凭哪一份委托开的。只给 session-lets.ts 核对，核完就拿掉，不交出去 */
const openedOf = (v: unknown): JsonObject[] => (Array.isArray(v) ? v.slice(0, 20).flatMap((x) => (object(x) && exact(x.id, 64) ? [{ id: x.id, ...(exact(x.name) ? { name: x.name } : {}), ...(exact(x.by) ? { by: x.by } : {}) }] : [])) : []);
/** 说得了话的才有意义：能插进手上这一轮，能排到这一轮完了再读，能发图，能立长期目标（0.8.44 起，严格按节点报的 can，不按家名写死） */
const WAYS = ['steer', 'queue', 'image', 'goal'];
/** 插不了话、停不下来、撤不回、换不了模型、开关动不了的，各写着为什么。没见过的代号不给，页面就不写 */
const cannotOf = (v: unknown, can: readonly string[], keys: readonly string[] = ['steer', 'stop', 'recall']): JsonObject | undefined => {
  const told = object(v) ? keys.flatMap((what) => (CANNOT.includes(v[what] as string) && !can.includes(what) ? [[what, v[what]]] : [])) : [];
  return told.length ? Object.fromEntries(told) : undefined;
};
/** 属主从市场发出的消息保留 7 天，用于跨电脑还原排队正文与撤回归属核对 */
const OWNER_SAY_KEEP_MS = 7 * 86_400_000;
/** 老宿主（不能撤回或尚未确认能撤回）发完未再读页的，超过 1 小时清扫时抹掉原话 */
const OWNER_SAY_OLD_HOST_TEXT_MS = 60 * 60 * 1000;
/** 别的电脑上的窗口，为什么不能代他打字：那台没开、不在能代打的窗口里、会话已经结束、那台 Mac 的「终端」这会儿不收字（0.8.37 起）、窗口里弹着一道题或者一个框（0.8.41 起） */
const MUTE = ['off', 'window', 'exited', 'access', 'dialog'];
/** 他的话排着，它没在干活，好几分钟还没进去，卡在哪（0.8.49 起）：窗口里有条命令没发出去、弹着框、关了、那台停了代打、没放行 */
const STUCK = ['draft', 'dialog', 'closed', 'off', 'access'];
const stuckOf = (v: unknown): JsonObject | undefined => {
  const since = object(v) ? instant(v.since) : undefined, why = object(v) ? STUCK.find((x) => x === v.why) : undefined;
  return since && why ? { since, why } : undefined;
};

/** 节点给的一行收成页面要的样子。认不出编号的、归档了的不要。tells：那台说得出目标走到哪，没写就是没有目标（null） */
function rowOf(raw: unknown, tells = false, withStats = false): JsonObject | null {
  if (!object(raw) || typeof raw.id !== 'string' || !/^[\x21-\x7e]{1,300}$/.test(raw.id) || raw.archived === true) return null;
  // 节点自己的 DSH 会话，编号是这种写法。它在哪台机器，清单开头写了；0.8.28 起行里也写，不重复交出去
  const own = SESSION_ID.test(raw.id), machine = own ? undefined : machineOf(raw.machine), permits = own ? [] : permitsOf(raw.asks);
  const waiting = Array.isArray(raw.waiting) ? raw.waiting.slice(0, 20).flatMap((x) => {
    // 动手前问的那几步，这里也有一行；页面照 permits 画，不重复列
    const what = object(x) && !permits.some((p) => p.key === x.key) ? clip(x.what, 500) : undefined;
    if (!what) return [];
    const { by, since, key, questions, until } = x as JsonObject, asked = exact(key) ? questionsOf(questions) : undefined;
    return [{ what, by: clip(by, 40), since: instant(since), ...(asked ? { key, questions: asked, until: instant(until) } : {}) }];
  }) : [];
  const chat = indexedReport(raw.id);
  const allowed = chat && !acceptsIndexedText(raw, raw.id, machine) ? ['read'] : ABILITIES;
  const says = Array.isArray(raw.can) ? raw.can : undefined;
  const id = raw.id;
  const does = allowed.filter((what) => says?.includes(what) ?? own), can = [...does, ...[...(own ? TOLD : TOLD_FAR), ...(does.includes('say') ? WAYS : [])].filter((what) => says?.includes(what) && (what !== 'goal' || own || acceptsWindowGoal(raw, id, machine)))];
  // Windows 上开着的 Claude Code 窗口，话是从会话之间的管道送进去的，它当成别的会话说的。Codex、Pi Web 也写 native，那两家算他本人说的
  const asPeer = raw.delivery === 'native' && raw.id.startsWith('claude-code:') && can.includes('say');
  // 打得开的，清单上只要最后一句的开头，它写在最前面的「当前任务」四行不算；打不开的，页面上就靠这一句。
  // 别的机器报上来的（写着几时报过）也整段给：内容要从那台现取，线路可能很慢，页面照这一句看它是不是在等人
  const last = object(raw.said) ? raw.said.text : undefined, opens = can.includes('read');
  const said = clip(opens && !chat && typeof last === 'string' ? besidesTask(last) : last, opens && !chat && !machine?.seen_at ? 300 : 2000);
  const cannot = cannotOf(raw.cannot, can, own ? ['recall'] : ['steer', 'stop', 'recall', 'model', 'lets']);
  const memory = sessionMemoryOf(raw.memory);
  const goal = goalOf(raw.goal);
  return {
    id: raw.id,
    name: clip(raw.name, 200) ?? raw.id,
    harness: chat ? raw.id.split(':', 1)[0] : clip(raw.harness, 40) ?? 'dsh',
    // 在干活的会话一定在内存里；收起来的（live 为 false）一叫就醒，等于空着
    state: clip(raw.state, 40) ?? (raw.live === true && raw.status === 'running' ? 'working' : 'idle'),
    ...(withStats && own && raw.live === false && !memory ? { asleep: true } : {}),
    ...(memory ? { memory } : {}),
    // here 只给第 76 批上线前就开着、一直没刷新的页面看：没有它，那种页面会说哪个都打不开。2026-12-29 起去掉
    can, here: own, why: clip(raw.why, 40), machine, ...(waiting.length ? { waiting } : {}),
    // 额度用完停下的，那一家说了几时恢复（0.8.47 起）
    ...(raw.why === 'limit' && instant(raw.until) ? { until: instant(raw.until) } : {}),
    // 它的窗口里弹着一个让不让做的框，十分钟没人点：几时弹出来的（0.8.48 起）。它自己可能还在干活
    ...(!own && instant(raw.dialogSince) ? { dialog_since: instant(raw.dialogSince) } : {}),
    ...(!own && stuckOf(raw.stuck) ? { stuck: stuckOf(raw.stuck) } : {}),
    ...(!own && openedOf(raw.opened).length ? { opened: openedOf(raw.opened) } : {}),
    // 它的窗口几时关的（0.8.48 起）：那台看着它关的才有
    ...(raw.mute === 'exited' && instant(raw.closedAt) ? { closed_at: instant(raw.closedAt) } : {}),
    // 上一轮是怎么断的，只给代号；宿主的原话节点也不给
    ...(own
      ? { failed: object(raw.failed) ? clip(raw.failed.code, 64) : undefined, goal: goal ?? (tells ? null : undefined), ...(cannot ? { cannot } : {}) }
      : { mute: chat ? undefined : MUTE.find((x) => x === raw.mute), ...(can.includes('goal') && goal ? { goal } : {}), cannot }),
    ...(asPeer ? { as_peer: true } : {}), ...(!own && typeof raw.asksFirst === 'boolean' ? { asks_first: raw.asksFirst, folder: clip(raw.folder, 1024) } : {}), ...(permits.length ? { permits } : {}),
    ...(said ? { said: { text: said, at: instant((raw.said as JsonObject).at) } } : {}),
    queued: Number.isSafeInteger(raw.queued) && (raw.queued as number) > 0 ? raw.queued : undefined,
    at: instant(raw.mtimeMs), url: webLink(raw.url),
  };
}

/** 装的版本到没到：逐段比，它自己的试用版不算 */
export const reached = (version = '', want: readonly number[]): boolean => {
  const have = version.split('.').map(Number), n = want.findIndex((w, k) => have[k] !== w);
  return have.length === 3 && (n < 0 || have[n] > want[n]);
};
/** 到了的，网页地址后面带上会话编号就直接打开那个会话 */
const DIRECT = [0, 8, 30];
/** 到了的，行上写着目标走到哪 */
const GOALS = [0, 8, 31];
/** 到了的，支持排队原话与撤回 */
const RECALL: readonly [number, number, number] = [0, 8, 44];
const parseSemver = (version = ''): readonly [number, number, number] | undefined => {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const versionBefore = (version: string | undefined, want: readonly [number, number, number]): boolean => {
  const have = parseSemver(version);
  if (!have) return false;
  const n = want.findIndex((w, k) => have[k] !== w);
  return n >= 0 && have[n] < want[n];
};
const versionAtLeast = (version: string | undefined, want: readonly [number, number, number]): boolean => {
  const have = parseSemver(version);
  if (!have) return false;
  const n = want.findIndex((w, k) => have[k] !== w);
  return n < 0 || have[n] > want[n];
};

export type Actor = { principal: string; display_name: string };

export class NodeSessionService extends NodeDelegateService {
  /** 最近在清单或读页上见过的「这行能不能撤」，发话时手里已有就不多问节点 */
  private readonly knownRecall = new Map<string, boolean>();
  /** 最近在清单上见过的会话名与类型、以及选择题快照（仅内存有界缓存，供答题成功时留底用，不落库） */
  private readonly knownSessions = new Map<string, { name: string; harness: string; seenAt: number }>();
  private readonly knownQuestions = new Map<string, CachedQuestionAsk>();
  /** 各台几时读过清单，清单上写着的网络地址（区名/八位）各是哪个会话 */
  private readonly addresses = new Map<string, { at: number; of: ReadonlyMap<string, { session: string; name: string }> }>();
  constructor(ctx: any) {
    super(ctx, 'nodeSessions', {
      ...SEAT_SESSION_DELEGATE,
      code: 'node_session',
      blocked: 'node-session',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试',
      notFoundText: '没有登记这个节点',
    });
  }

  /** 此刻是不是启用的属主。是就给出代办人，不是就给回给他的话 */
  permit(principal: string): Actor | UserFailure {
    const p = (this.ctx.get('principals') as PrincipalService).get(principal) as { kind?: string; status?: string; display_name?: string } | null;
    if (!p || p.kind !== 'person' || p.status !== 'active' || !(this.ctx.get('grants') as GrantService).isOwner(principal)) {
      return fail(403, 'node_session_owner_required', '只有市场属主能看各节点的会话');
    }
    return { principal, display_name: p.display_name ?? '' };
  }

  /** 每一下谁办的、办成没有。没办成的写是哪一种：只写代号和节点给的原因代号（why），话和给人看的句子都不写 */
  audit<T extends UserResult<JsonObject>>(by: string, node: string, action: string, session: string | null, result: T, own = false): T {
    const word = (x: unknown) => (typeof x === 'string' && /^[\w-]{1,64}$/.test(x) ? x : undefined), no = result.ok ? {} : { code: word(result.code), why: word((result as { why?: unknown }).why) };
    console.log(JSON.stringify({ source: 'node-sessions', by, node, session, action, ...(own ? { own } : {}), status: result.ok ? 200 : result.status, ...no, at: new Date().toISOString() }));
    return result;
  }

  /** 看会话、替人说话那一份，属主在会话页上也能配、能续。和席位那边配的是同一份 */
  override async startPairing(peerId: string, by: string): ReturnType<NodeDelegateService['startPairing']> {
    const may = this.permit(by);
    return 'ok' in may ? may : super.startPairing(peerId, by);
  }
  override async pollPairing(handle: string, by: string): ReturnType<NodeDelegateService['pollPairing']> {
    const may = this.permit(by);
    return 'ok' in may ? may : super.pollPairing(handle, by);
  }

  /**
   * 登记着、能用的节点。各节点名片上的名字都一样，页面认地址；接没接通只看有没有那条凭据，不取出来。
   * voice：他亲手发的话在那台算不算他本人说的；hands：他亲手办的几样（换模型、重置）在那台开通了没有；files：看会话的文件开通了没有。
   * until：看会话那一份管到几时，以前配的没记下，是 null。
   */
  async nodes(principal: string): Promise<UserResult<JsonObject>> {
    const may = this.permit(principal);
    if ('ok' in may) return may;
    this.sweepOwnerSays();
    const off = this.off();
    if (off) return off;
    const activePeers = this.peers.list({ status: 'active' });
    // 市场里他起的名字：优先找同源的已启用工作台名；再退回对端登记表里互不重复的非空名。
    const wbNamesByOrigin = new Map<string, Set<string>>();
    for (const wb of db.prepare('SELECT name, url FROM workbenches WHERE enabled = 1').all() as { name: string; url: string }[]) {
      const clean = clip(wb.name, 120);
      if (!clean) continue;
      try {
        const origin = new URL(wb.url).origin;
        const set = wbNamesByOrigin.get(origin) ?? new Set<string>();
        set.add(clean);
        wbNamesByOrigin.set(origin, set);
      } catch { /* ignore invalid workbench url */ }
    }
    const peerNameCounts = new Map<string, number>();
    for (const p of activePeers) {
      const clean = clip(p.name, 120);
      if (clean) peerNameCounts.set(clean, (peerNameCounts.get(clean) ?? 0) + 1);
    }
    const found = activePeers.flatMap((p) => {
      const node = this.pin({ peer_root: p.root_url, key_fingerprint: p.key_fingerprint });
      if (!node) return [];
      const wbSet = wbNamesByOrigin.get(new URL(node.root_url).origin);
      const wbName = wbSet && wbSet.size === 1 ? [...wbSet][0] : undefined;
      const peerName = clip(p.name, 120);
      const uniquePeerName = peerName && (peerNameCounts.get(peerName) ?? 0) === 1 ? peerName : undefined;
      return [{ node, marketName: wbName ?? uniquePeerName }];
    });
    const voice = this.ctx.get('ownerVoice') as OwnerVoiceService, hands = this.ctx.get('ownerHands') as OwnerHandsService, files = this.ctx.get('sessionFiles') as SessionFilesService, deputy = this.ctx.get('ownerDeputy') as OwnerDeputyService;
    const nodes = await Promise.all(found.map(async ({ node, marketName }) => {
      const until = await this.lasts(node);
      return {
        id: node.id, address: new URL(node.root_url).host, url: node.root_url, ...(marketName ? { name: marketName } : {}), voice: await voice.heard(node, principal), hands: await hands.holds(node, principal), files: await files.holds(node, principal), deputy: await deputy.ready(node, principal),
        paired: until !== undefined, until,
      };
    }));
    return { ok: true, nodes };
  }

  /** 人、节点、名片都过了。who 每次现问：这个人此刻还许不许；still 是等过之后按现状再核一遍 */
  async reach(who: () => Actor | UserFailure, peerId: string) {
    const may = who();
    if ('ok' in may) return may;
    const off = this.off();
    if (off) return off;
    const row = this.peers.byId(peerId);
    const node = row && this.pin({ peer_root: row.root_url, key_fingerprint: row.key_fingerprint });
    if (!node) return this.missing();
    const card = await this.checkCard(node);
    if (!card) return this.nodeChanged();
    const still = () => {
      const now = who();
      return 'ok' in now ? now : this.current(node) ? undefined : this.nodeChanged();
    };
    return still() ?? { peer: node, card, actor: may, still };
  }
  /** 再加上看会话的那份委托，给出一个能发请求的口子 */
  private async open(who: () => Actor | UserFailure, peerId: string) {
    const at = await this.reach(who, peerId);
    if ('ok' in at) return at;
    const stored = await this.storedDelegate(at.peer);
    if (!stored) return this.vaultLocked();
    return at.still() ?? { ...at, secret: stored.secret, client: (options?: ReturnType<typeof clientOptions>) => this.clientFor(at.peer, stored.delegate, at.actor, options) };
  }

  /** 问那台的一份清单，走看会话的那一份委托。不记账，由来问的人记 */
  async askNode(person: string, peerId: string, path: `/${string}`): Promise<UserResult<JsonObject>> {
    const node = await this.open(() => this.permit(person), peerId);
    if ('ok' in node) return node;
    const got = await this.ask(node.peer, node.secret, path, undefined, PAGE_TIMEOUT_MS);
    return node.still() ?? got;
  }
  /** 读一页说的话，写着他那几句的编号。聊天室在后头接着看记录用的：不当成他打开过这个会话，排着的话一概不动，也不记账 */
  async glance(person: string, peerId: string, session: string, page: PageAsked): Promise<UserResult<JsonObject>> {
    const node = await this.open(() => this.permit(person), peerId);
    if ('ok' in node) return node;
    const op: SessionOperation = { kind: 'read', said: true, steps: true, numbers: true, page };
    return actOnSession(sessionClient(node.client(clientOptions(op))), session, op, node.secret, node.still);
  }
  /** 这个会话列在哪一台的清单上：先看 first，再看别的。照最近读过的清单认，都没见过的现读一遍；哪台都没有的是 undefined */
  async homeOf(person: string, session: string, first: string): Promise<string | undefined> {
    const all = [first, ...this.peers.list({ status: 'active' }).map((p) => p.id).filter((id) => id !== first)], seen = () => all.find((id) => this.cachedSessionMeta(id, session));
    if (seen()) return seen();
    await this.sessions(person, first);
    if (!seen()) await Promise.all(all.slice(1).map((id) => this.sessions(person, id)));
    return seen();
  }
  /** 那台给邻居看的名片：比给外人的多写着它上面有哪些队、各有谁。和它的会话清单一样，是它自己说的，不在签名里 */
  async neighbour(person: string, peerId: string): Promise<UserResult<JsonObject>> {
    const at = await this.reach(() => this.permit(person), peerId);
    if ('ok' in at) return at;
    const card = await neighbourCard(at.peer.root_url, (key) => keyFingerprint(key) === at.peer.key_fingerprint);
    return at.still() ?? (card ? { ...card, ok: true } : this.nodeChanged());
  }
  /** 这几个网络地址，各是哪台上的哪个会话：照会话清单上写着的认。后面带 @八位 的是那把钥匙的宿主上的；没带的先认 first 那台的，再认只有一台写着的。
   *  一分钟内没读过清单的几台现读一遍，最多等 wait 毫秒，哪台慢先不等它（late） */
  async homes(person: string, addresses: readonly string[], first: string, wait: number): Promise<{ found: ReadonlyMap<string, { node: string; session: string; name: string }>; late: boolean }> {
    const peers = this.peers.list({ status: 'active' }), others = peers.map((p) => p.id).filter((id) => id !== first);
    const on = (address: string): readonly string[] => { const mark = /@([0-9a-f]{8})$/.exec(address)?.[1]; return mark ? peers.filter((p) => p.key_fingerprint.startsWith(`sha256:${mark}`)).map((p) => p.id) : [first, ...others]; };
    const find = (address: string): { node: string; session: string; name: string } | undefined => {
      const bare = address.replace(/@[0-9a-f]{8}$/, ''), hits = on(address).flatMap((node) => { const hit = this.addresses.get(node)?.of.get(bare); return hit ? [{ node, ...hit }] : []; });
      return hits.length > 1 && hits[0].node !== first ? undefined : hits[0];
    };
    const now = Date.now(), stale = (): string[] => [...new Set(addresses.filter((a) => !find(a)).flatMap(on))].filter((id) => now - (this.addresses.get(id)?.at ?? 0) > 60_000);
    const all = stale();
    if (all.length) await Promise.race([Promise.all(all.map((id) => this.sessions(person, id))), new Promise<void>((go) => { setTimeout(go, wait).unref(); })]);
    return { found: new Map(addresses.flatMap((a) => { const hit = find(a); return hit ? [[a, hit] as const] : []; })), late: stale().length > 0 };
  }
  /** 没送到的一句，不当排着的记：要不要再送，由记着它的那一处管（rooms.ts） */
  unsaid(principal: string, requestId: string): void { this.forgetOwnerSay(requestId, principal); }

  /** 智能体要往一个会话里放草稿，先问：那台上有没有这个会话、在市场里能不能对它说话。只答这一句，清单不交出去；没接通、没应答是 unknown */
  async says(who: () => Actor | UserFailure, peerId: string, session: string): Promise<'yes' | 'none' | 'mute' | 'unknown'> {
    return (await this.find(who, peerId, [session])).found;
  }
  /** 那台上有没有这几个编号里的哪一个，是哪个；found 和 says 一样 */
  async find(who: () => Actor | UserFailure, peerId: string, ids: readonly string[]): Promise<{ found: 'yes' | 'none' | 'mute' | 'unknown'; session?: string }> {
    const node = await this.open(who, peerId);
    if ('ok' in node) return { found: 'unknown' };
    const listed = await node.client().sessions();
    if (!listed.ok || !Array.isArray(listed.sessions)) return { found: 'unknown' };
    const row = (listed.sessions as unknown[]).map((raw) => rowOf(raw)).find((r) => ids.includes(String(r?.id)));
    return row ? { found: (row.can as string[]).includes('say') ? 'yes' : 'mute', session: String(row.id) } : { found: listed.truncated === true ? 'unknown' : 'none' };
  }

  /** 那台清单上此刻的这一行。没列着的没有；两台电脑都报着、分不清是哪一个的，写明 twice */
  async line(who: () => Actor | UserFailure, peerId: string, session: string): Promise<{ row?: JsonObject; twice?: true } | UserFailure> {
    const node = await this.open(who, peerId);
    if ('ok' in node) return node;
    const listed = await node.client().sessions();
    if (!listed.ok) return nodeFailure(listed, node.secret);
    const same = (Array.isArray(listed.sessions) ? listed.sessions as unknown[] : []).filter((r) => object(r) && r.id === session) as JsonObject[];
    return node.still() ?? (same.length > 1 || same[0]?.ambiguous === true ? { twice: true } : { row: (same.length === 1 && rowOf(same[0])) || undefined });
  }

  /** 一个节点上的会话。direct：那台的网页认得「直接打开某个会话」的地址；outside：没入网、目标没做完的；lets：页面上给哪一个智能体开关，叫什么。
   *  who：不是属主本人来的（智能体带着自己的令牌，session-agents.ts），由那边说此刻还许不许 */
  async sessions(principal: string, peerId: string, who: () => Actor | UserFailure = () => this.permit(principal)): Promise<UserResult<JsonObject>> {
    const list = async (): Promise<UserResult<JsonObject>> => {
      const node = await this.open(who, peerId);
      if ('ok' in node) return node;
      const listed = await node.client().sessions();
      if (!listed.ok) return nodeFailure(listed, node.secret);
      const gone = node.still();
      if (gone) return gone;
      const rows: unknown = listed.sessions;
      if (!Array.isArray(rows)) return fail(502, 'node_session_node_response', '节点返回了无效的会话清单');
      const { machine, outside, clicks } = listed as unknown as JsonObject, { version } = node.card, unjoined = outsideOf(outside), tells = reached(version, GOALS);
      this.addresses.set(peerId, { at: Date.now(), of: new Map(rows.flatMap((r) => (object(r) && typeof r.id === 'string' && SESSION_ID.test(r.id) && exact(r.team, 200) ? [[r.team, { session: r.id, name: clip(r.name, 200) ?? r.id }] as const] : []))) });
      // 节点的取页接口只收编号。多台机器报了同号对话时只给各自的清单，避免把甲的正文放在乙的窗口里。
      const seen = new Set<string>(), repeated = new Set<string>();
      for (const row of rows) if (object(row) && typeof row.id === 'string' && indexedReport(row.id) && row.archived !== true) {
        if (seen.has(row.id)) repeated.add(row.id);
        seen.add(row.id);
      }
      const machineStats = machineStatsOf((listed as unknown as JsonObject).machineStats);
      const withStats = machineStats.length > 0;
      const sessions = rows.slice(0, MAX_ROWS).flatMap((raw) => {
        const row = rowOf(raw, tells, withStats);
        if (!row) return [];
        const ambiguous = repeated.has(String(row.id)) || (object(raw) && raw.ambiguous === true);
        if (ambiguous) return [{ ...row, can: [], as_peer: undefined, cannot: undefined, ambiguous: true }];
        if (listed.truncated === true && indexedReport(String(row.id))) {
          return [{ ...row, can: (row.can as string[]).filter((what) => what === 'read'), cannot: undefined }];
        }
        return [row];
      });
      this.sweepOwnerSays();
      for (const row of sessions) {
        const sid = String(row.id);
        const sname = String(row.name ?? sid);
        const harness = String(row.harness ?? 'dsh');
        this.rememberRecall(peerId, sid, (row.can as string[]).includes('recall'));
        this.rememberSessionMeta(peerId, sid, sname, harness);
        if (Array.isArray(row.waiting)) {
          for (const w of row.waiting as JsonObject[]) {
            if (typeof w.key === 'string' && Array.isArray(w.questions) && w.questions.length > 0) {
              this.rememberQuestionAsk(peerId, sid, w.key, {
                sessionName: sname,
                harness,
                what: typeof w.what === 'string' ? w.what : '',
                questions: w.questions as unknown as CachedQuestionItem[],
                seenAt: Date.now(),
              });
            }
          }
        }
      }
      if (withStats) {
        try { recordMachineStats(machineStats); } catch { /* 采样入库失败不影响会话清单返回 */ }
      }
      const watches = (this.ctx.get('sessionWatches') as SessionWatchService).activeForNode(peerId);
      const rowsWithWatch = watches.size
        ? sessions.map((row) => {
            const watch = watches.get(String(row.id));
            return watch ? { ...row, watch } : row;
          })
        : sessions;
      const lets = this.ctx.get('sessionLets') as SessionLetsService, speaker = lets.agent();
      return {
        ok: true, sessions: lets.mark(peerId, rowsWithWatch), ...(speaker ? { lets: speaker.name } : {}), truncated: listed.truncated === true || rows.length > MAX_ROWS,
        machine: machineOf(machine), ...(machineStats.length ? { machine_stats: machineStats } : {}), ...(Array.isArray(clicks) ? { clicks: clicksOf(clicks) } : {}), ...(unjoined.length ? { outside: unjoined } : {}), ...(reached(version, DIRECT) ? { direct: true } : {}),
      };
    };
    return this.audit(principal, peerId, 'list', null, await list());
  }

  /** 各台机器近 24 小时走势与最新采样快照（7 天保留，过期清扫；只给属主本人看）。 */
  async machines(principal: string): Promise<UserResult<JsonObject>> {
    const may = this.permit(principal);
    if ('ok' in may) return may;
    const now = Date.now();
    const data = readMachineStatsHistory(now);
    return { ok: true, machines: data.machines, history: data.history, now };
  }

  /** 送进别的电脑上的会话：没有「先叫醒」。mode 是他选的插话还是排着；那台做不到的那种照做得到的送（0.8.41 起），再早的只有一种送法，不看它。回执说的是真发生的：steered 是它读到了，queued 是它在忙；
   *  until 是几时看得到：step 手上这一步做完，turn 这一轮做完，click 等人在那个窗口里点收。没说的（旧版程序，或者只排进了它的队）不带 */
  private async typeInto(client: Pick<SessionClient, 'prompt'>, session: string, mode: 'steer' | 'queue', text: string, requestId: string, secret: string, images?: readonly string[]): Promise<UserResult<JsonObject>> {
    const said = await client.prompt(session, { mode, text, requestId, ...(images?.length ? { images } : {}) });
    if (!said.ok) return nodeFailure(said, secret);
    if (said.delivered === 'command') {
      const { kind, text: reply } = object(said.result) ? said.result : {};
      if (kind !== 'success' && kind !== 'error') return fail(502, 'node_session_node_response', '节点没说那条命令办成没有');
      return { ok: true, delivered: 'command', done: kind === 'success', result: typeof reply === 'string' ? reply.slice(0, 2000) : '', window: true, replayed: said.replayed === true };
    }
    if (isGoalCommand(text)) return fail(502, 'node_session_node_response', '节点没有按目标命令处理这句');
    if (said.delivered !== 'steered' && said.delivered !== 'queued') return fail(502, 'node_session_node_response', '节点返回了无效操作结果');
    const until = said.delivered === 'queued' && ['step', 'turn', 'click'].includes(said.until as string) ? { until: said.until } : {};
    return { ok: true, delivered: said.delivered, ...until, window: true, replayed: said.replayed === true };
  }

  private rememberRecall(node: string, session: string, can: boolean): void {
    const key = `${node}\0${session}`;
    if (!this.knownRecall.has(key) && this.knownRecall.size >= 2000) {
      const oldest = this.knownRecall.keys().next().value;
      if (oldest !== undefined) this.knownRecall.delete(oldest);
    }
    this.knownRecall.set(key, can);
  }

  private rememberSessionMeta(node: string, session: string, name: string, harness: string): void {
    const key = `${node}\0${session}`;
    if (!this.knownSessions.has(key) && this.knownSessions.size >= 2000) {
      const oldest = this.knownSessions.keys().next().value;
      if (oldest !== undefined) this.knownSessions.delete(oldest);
    }
    this.knownSessions.set(key, { name, harness, seenAt: Date.now() });
  }

  private rememberQuestionAsk(node: string, session: string, askKey: string, ask: CachedQuestionAsk): void {
    const key = `${node}\0${session}\0${askKey}`;
    if (!this.knownQuestions.has(key) && this.knownQuestions.size >= 500) {
      const oldest = this.knownQuestions.keys().next().value;
      if (oldest !== undefined) this.knownQuestions.delete(oldest);
    }
    this.knownQuestions.set(key, ask);
  }

  private static readonly SESSION_CACHE_TTL_MS = 24 * 60 * 60_000;

  cachedSessionMeta(node: string, session: string): { name: string; harness: string } | undefined {
    const key = `${node}\0${session}`;
    const hit = this.knownSessions.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.seenAt > NodeSessionService.SESSION_CACHE_TTL_MS) {
      this.knownSessions.delete(key);
      return undefined;
    }
    return { name: hit.name, harness: hit.harness };
  }

  cachedQuestionAsk(node: string, session: string, askKey: string): CachedQuestionAsk | undefined {
    const key = `${node}\0${session}\0${askKey}`;
    const hit = this.knownQuestions.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.seenAt > NodeSessionService.SESSION_CACHE_TTL_MS) {
      this.knownQuestions.delete(key);
      return undefined;
    }
    return hit;
  }

  /** 清理超过 7 天的本人发话记录；老宿主超过 1 小时抹掉原话，能撤的宿主照旧最长 7 天 */
  private sweepOwnerSays(now = Date.now()): void {
    db.prepare('DELETE FROM session_owner_says WHERE created_at < ?').run(now - OWNER_SAY_KEEP_MS);
    db.prepare("UPDATE session_owner_says SET text = '' WHERE recallable = 0 AND text != '' AND created_at < ?").run(now - OWNER_SAY_OLD_HOST_TEXT_MS);
  }
  /** 记下属主本人从市场发往会话的一句（仅本人页面发话；智能体与外部窗不入此表） */
  private recordOwnerSay(requestId: string, principal: string, node: string, session: string, text: string, recallable: boolean, browser: Browser | undefined, images: number, now = Date.now()): void {
    this.sweepOwnerSays(now);
    db.prepare('INSERT INTO session_owner_says (request_id, principal, node, session, text, recallable, created_at, browser, images) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (request_id) DO NOTHING')
      .run(requestId, principal, node, session, text, recallable ? 1 : 0, now, browser ? browserMark(browser.id) : null, images);
  }
  /** 保留归属核对所需的编号与主体，立即抹掉原文（插进当前轮、撤回成功或超过 5 分钟已不在排着时调用） */
  private clearOwnerSayText(requestId: string, principal: string): void {
    db.prepare("UPDATE session_owner_says SET text = '' WHERE request_id = ? AND principal = ?").run(requestId, principal);
  }
  /** 读页确认还在 queued 的行标为可撤，保留原文最长 7 天 */
  private markQueuedRecallable(principal: string, node: string, session: string, queuedIds: readonly string[]): void {
    if (queuedIds.length === 0) return;
    const placeholders = queuedIds.map(() => '?').join(', ');
    db.prepare(`UPDATE session_owner_says SET recallable = 1 WHERE principal = ? AND node = ? AND session = ? AND recallable = 0 AND request_id IN (${placeholders})`)
      .run(principal, node, session, ...queuedIds);
  }
  /** 读会话页发现某句已不在 queued（或老宿主无 queued）且发出超过 5 分钟，清除原文；仍排着和带 lost 的、市场正在送的（carry）保留原文至多 7 天 */
  private pruneNonQueuedOwnerSayTexts(principal: string, node: string, session: string, queuedIds: readonly string[], now = Date.now()): void {
    this.sweepOwnerSays(now);
    const cutoff = now - 5 * 60 * 1000;
    if (queuedIds.length === 0) {
      db.prepare("UPDATE session_owner_says SET text = '' WHERE principal = ? AND node = ? AND session = ? AND text != '' AND carry IS NULL AND created_at < ?")
        .run(principal, node, session, cutoff);
      return;
    }
    const placeholders = queuedIds.map(() => '?').join(', ');
    db.prepare(`UPDATE session_owner_says SET text = '' WHERE principal = ? AND node = ? AND session = ? AND text != '' AND carry IS NULL AND created_at < ? AND request_id NOT IN (${placeholders})`)
      .run(principal, node, session, cutoff, ...queuedIds);
  }
  private forgetOwnerSay(requestId: string, principal: string): void {
    db.prepare('DELETE FROM session_owner_says WHERE request_id = ? AND principal = ?').run(requestId, principal);
  }
  private findOwnerSay(requestId: string, principal: string, node: string, session: string): { text: string; created_at: number; recalled_at: number | null } | undefined {
    this.sweepOwnerSays();
    return db.prepare('SELECT text, created_at, recalled_at FROM session_owner_says WHERE request_id = ? AND principal = ? AND node = ? AND session = ?')
      .get(requestId, principal, node, session) as { text: string; created_at: number; recalled_at: number | null } | undefined;
  }
  private auditRecall(by: string, node: string, session: string, said: string, requestId: string, outcome: string, status: number): void {
    const at = Date.now();
    db.prepare('INSERT INTO session_recall_audit (by, node, session, said, request_id, result, status, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(by, node, session, said, requestId, outcome, status, at);
    console.log(JSON.stringify({ source: 'node-sessions', by, node, session, action: 'recall', said, request_id: requestId, result: outcome, own: true, status, at: new Date(at).toISOString() }));
  }

  /** 把属主本人选的图片转给节点：只看文件头和大小、只许属主本人、不入库也不进日志（只记字节数和类型） */
  async uploadImage(principal: string, peerId: string, session: string, requestId: string, data: Buffer): Promise<UserResult<JsonObject>> {
    let mediaType = 'unknown';
    const run = async (): Promise<UserResult<JsonObject>> => {
      const may = this.permit(principal);
      if ('ok' in may) return may;
      if (data.length === 0) return fail(400, 'image_empty', '图片内容为空');
      if (data.length > IMAGE_MAX_BYTES) return fail(413, 'image_too_large', '单张图片不能超过 5 MB');
      const detected = detectImageType(data);
      if (!detected) return fail(400, 'image_type_invalid', '只支持 PNG、JPEG、WebP 图片');
      mediaType = detected;
      const at = await this.reach(() => this.permit(principal), peerId);
      if ('ok' in at) return at;
      const voice = this.ctx.get('ownerVoice') as OwnerVoiceService;
      const uploaded = await voice.uploadImage(at.peer, at.actor, session, requestId, data, detected);
      const gone = at.still();
      if (gone) return gone;
      return uploaded;
    };
    const res = await run();
    console.log(JSON.stringify({ source: 'node-sessions', by: principal, node: peerId, session, action: 'image-upload', bytes: data.length, type: mediaType, own: true, status: res.ok ? 200 : res.status, at: new Date().toISOString() }));
    return res;
  }

  /** 读一页、说一句、停当前轮。who 同上 */
  async act(principal: string, peerId: string, session: string, op: SessionOperation, who: () => Actor | UserFailure = () => this.permit(principal)): Promise<UserResult<JsonObject>> {
    const own = op.kind === 'steer' || op.kind === 'queue' ? op.own : undefined;
    const images = op.kind === 'steer' || op.kind === 'queue' ? op.images : undefined;
    const isHuman = !principal.startsWith('mcp:');
    const run = async (): Promise<UserResult<JsonObject>> => {
      if (images?.length && (!isHuman || !own)) {
        const may = who();
        return 'ok' in may ? may : fail(403, 'owner_voice_by_hand', '发图只认市场属主本人在页面上亲手点');
      }
      const says = op.kind === 'steer' || op.kind === 'queue';
      const held = says && goalByHand(op.text, own);
      if (held) {
        const may = who();
        return 'ok' in may ? may : held;
      }
      const indexed = indexedReport(session);
      if (indexed && says && !own?.browser) {
        const may = who();
        return 'ok' in may ? may : fail(403, 'node_session_read_only', '这个会话只接受属主本人从浏览器发来的文字');
      }
      const node = await this.open(who, peerId);
      if ('ok' in node) return node;
      const typed = !SESSION_ID.test(session) && (op.kind === 'steer' || op.kind === 'queue') ? op : undefined;
      if (typed && !own?.browser) return fail(403, 'owner_voice_by_hand', '别的电脑上开着的窗口只认市场属主本人亲手点：这句没有送过去。');
      const goalCmd = (op.kind === 'steer' || op.kind === 'queue') && isGoalCommand(op.text);
      if (goalCmd && images?.length) return fail(422, 'command', '命令不能和图片一起发，目标没动。');
      if (typed && (indexed || goalCmd)) {
        // 页面打开后可能归档、离线、出现同号副本或不再支持目标。派发前按当前清单再核对，保留原请求编号。
        const listed = await node.client().sessions();
        if (!listed.ok) return nodeFailure(listed, node.secret);
        const gone = node.still();
        if (gone) return gone;
        const matches = Array.isArray(listed.sessions) ? listed.sessions.filter((r) => object(r) && r.id === session) : [];
        const raw = (indexed ? matches.length === 1 && listed.truncated !== true : matches.length === 1) ? matches[0] : null;
        const row = raw && raw.ambiguous !== true ? rowOf(raw) : null;
        if (indexed) {
          if (!row || !(row.can as string[]).includes('say')) return fail(403, 'node_session_read_only', '这个会话目前无法接收消息，文字已保留。');
          if (images?.length && !(row.can as string[]).includes('image')) return fail(409, 'no-images', '这个会话收不了图');
        }
        if (goalCmd && (!row || !(row.can as string[]).includes('goal'))) {
          return fail(409, 'no-goal', '这个窗口会话不支持目标，这句没有发出去。');
        }
        if (row) this.rememberRecall(peerId, session, (row.can as string[]).includes('recall'));
      }
      const voice = this.ctx.get('ownerVoice') as OwnerVoiceService;
      const client = await voice.through(sessionClient(node.client(clientOptions(op))), own, node.peer, node.actor);
      if ('ok' in client) return client;
      /** 只看一眼它此刻怎样、记录走到哪了 */
      const glance = (): Promise<UserResult<JsonObject>> => { const op: SessionOperation = { kind: 'read', said: true, steps: true, page: { limit: 1, chars: 1 } }; return actOnSession(sessionClient(node.client(clientOptions(op))), session, op, node.secret, node.still); };
      // 他停下这一轮：那以前排着的，不再自动送；聊天室里等着这一轮的，真停了再叫它一声（halted）
      let halted: (() => void) | undefined;
      if (op.kind === 'stop' && isHuman) { this.deliveries.stopped(principal, peerId, session); halted = await (this.ctx.get('rooms') as RoomService).stopped(principal, peerId, session, glance); }
      // 空着的窗口，说的话当场打进去，页面还是旧的也一样：当「排着」送的，那台要等它的输入框里没有字才打，可能一直进不去。
      // 前面还排着他说过的，这一句就排在后面，先说的先进去。看不出它空着的，照他选的送
      const mayType = typed && own?.browser && !typed.placed && !goalCmd && typedIntoWindow(session), ahead = mayType ? this.deliveries.ahead(principal, peerId, session, own.browser!.id) : [];
      let mode = typed?.kind, straight = false;
      if (mayType && (mode === 'queue' || ahead.length)) {
        const page = await glance();
        if (page.ok && atRest(page.now)) {
          const behind = ahead.some((x) => x.going || (page.queued as JsonObject[] | undefined)?.some((q) => q.said === x.said && !q.lost));
          straight = mode === 'queue' && !behind;
          mode = behind ? 'queue' : 'steer';
        }
      }
      const heard = op.kind === 'read' ? await voice.heard(node.peer, principal) : undefined, gone = node.still();
      if (gone) return gone;
      const trackOwn = isHuman && (op.kind === 'steer' || op.kind === 'queue') && !!own;
      if (trackOwn) {
        const known = this.knownRecall.get(`${peerId}\0${session}`);
        // 能不能撤先看会话行的 can.recall，手里没见过行时再看宿主版本
        const noRecall = known === false || (known === undefined && versionBefore(node.card.version, RECALL));
        const recallable = known === true || (known === undefined && versionAtLeast(node.card.version, RECALL));
        // 手上已经知道那一行没有 recall 的，干脆不存原话，只记编号和本人；图片不落市场库
        this.recordOwnerSay(op.requestId, principal, peerId, session, noRecall ? '' : op.text, recallable, own?.browser, images?.length ?? 0);
      }
      const type = (mode: 'steer' | 'queue') => this.typeInto(client, session, mode, typed!.text, typed!.requestId, node.secret, images);
      let result = await (typed ? type(mode!) : actOnSession(client, session, op, node.secret, node.still));
      // 它的输入框里有他打了一半的字、弹着框：一个键都没按，照他选的排着
      if (straight && !result.ok && result.code === 'window' && (result as { why?: unknown }).why !== 'unsent') result = node.still() ?? await type('queue');
      if (result.ok && result.stopped === true) halted?.();
      if (trackOwn && ((!result.ok && result.status >= 400 && result.status < 500) || (result.ok && result.delivered === 'command'))) {
        this.forgetOwnerSay(op.requestId, principal);
      } else if (trackOwn && result.ok && result.delivered === 'steered') {
        // 插进当前轮的消息立刻抹掉原文，只保留编号与主体供归属核对
        this.clearOwnerSayText(op.requestId, principal);
      }
      if (result.ok && op.kind === 'read' && isHuman) {
        const known = this.knownRecall.get(`${peerId}\0${session}`);
        // 能不能撤只认会话行的 can.recall 与宿主版本，某一页没有 queued 不改这个判断
        const isRecallable = known === true || (known !== false && versionAtLeast(node.card.version, RECALL));
        if (Array.isArray(result.queued)) {
          const queuedIds = (result.queued as JsonObject[])
            .map((item) => (typeof item.said === 'string' ? item.said : typeof item.request_id === 'string' ? item.request_id : ''))
            .filter(Boolean);
          if (isRecallable) this.markQueuedRecallable(principal, peerId, session, queuedIds);
          this.pruneNonQueuedOwnerSayTexts(principal, peerId, session, queuedIds);
          result.queued = (result.queued as JsonObject[]).map((item) => {
            const id = typeof item.said === 'string' ? item.said : typeof item.request_id === 'string' ? item.request_id : undefined;
            if (!id) return unnumberedQueuedOf(item);
            const mine = this.findOwnerSay(id, principal, peerId, session);
            if (mine && mine.recalled_at === null) {
              const { request_id: _dropReq, cut: nodeCut, from: _dropFrom, ...rest } = item;
              return {
                ...rest,
                said: id,
                ...(item.at === undefined ? { at: mine.created_at } : {}),
                ...(mine.text ? { text: mine.text } : nodeCut === true ? { cut: true } : {}),
                mine: true,
              };
            }
            // 有 said/request_id 但不是本人的：照次序留位，绝不露原话
            const { text: _dropText, cut: _dropCut, request_id: _dropReq, from: _dropFrom, ...rest } = item;
            return { ...rest, said: id };
          });
        } else if (!isRecallable && op.page?.before === undefined) {
          this.pruneNonQueuedOwnerSayTexts(principal, peerId, session, []);
        }
        if (op.browser !== undefined && op.page.before === undefined && typedIntoWindow(session)) {
          const queued = this.deliveries.onPage(principal, peerId, session, (result.queued ?? []) as JsonObject[], result.events as JsonObject[], op.browser ?? undefined);
          if (queued.length || Array.isArray(result.queued)) result.queued = queued;
        }
      }
      return result.ok && heard !== undefined ? { ...result, voice: heard } : result;
    };
    return this.audit(principal, peerId, op.kind, session, await run(), !!own);
  }

  private get deliveries(): SessionDeliverService { return this.ctx.get('sessionDeliver') as SessionDeliverService; }

  /** 去那台把排着的一句拿回来，不动自己记的：拿到了没有，由叫它的人记 */
  async take(principal: string, peerId: string, session: string, said: string, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const at = await this.reach(() => this.permit(principal), peerId);
    if ('ok' in at) return at;
    const hand = await (this.ctx.get('ownerVoice') as OwnerVoiceService).hand(at.peer, at.actor, '这台现在不认你本人的授权，没有撤回。');
    if (typeof hand !== 'function') return hand;
    const got = await hand('recall', { id: session, said, request_id: requestId, ...(browser ? { browser } : {}) }, PROMPT_TIMEOUT_MS);
    const gone = at.still();
    if (gone) return gone;
    if (!got.ok) return got.code === 'node-refused' && (got.status === 404 || got.status === 405) ? { ...fail(409, 'no-recall', '那台的 A2A-NET 还没升级，还不能撤回'), why: 'no-entry' } as UserFailure : got;
    if (got.recalled === true) return { ok: true, recalled: true, ...(got.replayed === true ? { replayed: true } : {}) };
    return got.recalled === false && (got.why === 'read' || got.why === 'gone') ? { ok: true, recalled: false, why: got.why } : fail(502, 'node_session_node_response', '节点没说清撤回结果');
  }

  /** 撤回排在后面的那一句：只能撤本人从市场发出的话；走已有 session.owner-voice 委托，不多要一次授权。每次尝试记留痕（谁、哪句、结果） */
  async recall(principal: string, peerId: string, session: string, said: string, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const finish = (outcome: string, res: UserResult<JsonObject>): UserResult<JsonObject> => {
      this.auditRecall(principal, peerId, session, said, requestId, outcome, res.ok ? 200 : res.status);
      if (outcome === 'recalled') (this.ctx.get('rooms') as RoomService | undefined)?.takenBack(principal, peerId, session, said);
      return res;
    };
    const may = this.permit(principal);
    if ('ok' in may) return finish('denied', may);
    const owned = this.findOwnerSay(said, principal, peerId, session);
    if (!owned) return finish('denied', fail(403, 'node_session_recall_not_yours', '只能撤回你本人从市场发出的消息'));
    if (!SESSION_ID.test(session) && !browser) return finish('denied', fail(403, 'owner_voice_by_hand', '别的电脑上开着的窗口只认市场属主本人亲手点：没有撤回。'));
    // 市场正替他送着的：撤到手上了的，在这里收掉；正在打进去的来不及了
    const here = this.deliveries.recalling(principal, peerId, session, said);
    if (here !== undefined) return here ? finish('recalled', { ok: true, id: session, said, recalled: true }) : finish('read', { ok: true, id: session, said, recalled: false, why: 'read' });
    const got = await this.take(principal, peerId, session, said, requestId, browser);
    if (!got.ok) return finish(got.code === 'recall-unconfirmed' ? 'unconfirmed' : got.code === 'machine-silent' || got.code === 'node-unavailable' ? 'silent' : got.code === 'node_session_node_response' ? 'error' : got.code, got);
    if (got.recalled === true) {
      db.prepare("UPDATE session_owner_says SET recalled_at = ?, text = '' WHERE request_id = ? AND principal = ?").run(Date.now(), said, principal);
      return finish('recalled', { ...got, id: session, said });
    }
    this.clearOwnerSayText(said, principal);
    return finish(String(got.why), { ...got, id: session, said });
  }
}
