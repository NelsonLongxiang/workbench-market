/**
 * 从会话页开一个会话、把关掉的一个接着用、答它停下来问的：动手前问的那一步，和让他选的几题（A2A-NET 0.8.31 到 0.8.38 陆续有的）。
 *
 * 能开在哪由节点说：它自己的 DSH 有哪几个工作区；有哪几台愿意让人从网页开的电脑（那台的上报程序带着 --open）、放行了哪几个文件夹、最近关掉了哪几个会话。
 * 开出来的会话能在那台上改文件、跑命令，所以只认市场属主本人在页面上亲手点的：走他本人那份委托（owner-voice.ts）；
 * 别的电脑上的还要报上是哪个浏览器，头一次那台的屏幕上会问让不让它来。
 *
 * - 一个请求编号只开一个：没等到答复的，拿原号再来，答的是它开过的那一个。
 * - 文件夹、工作区照节点给的原样还回去，在不在放行的里面由那台核；这里只管写法。
 * - 关掉的会话叫什么、在哪个文件夹，可能就是他说过的头一句话：只交给他本人的页面，不入库、不进日志。他答了什么也一样，只留一行谁、几时、答了哪个会话。
 * - 选得对不对（单选的只能一个、写了字就不能再选、每题都要有一份）由问的那边核；这里只管写法。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { HttpError } from '../errors.ts';
import { fail, object, PAGE_TIMEOUT_MS, PROMPT_TIMEOUT_MS, type JsonObject } from './node-delegate.ts';
import { clip, exact, instant, isSessionId, labelled, machineOf, OPTIONS_MAX, QUESTIONS_MAX, type NodeSessionService } from './node-sessions.ts';
import type { Browser, Hand, OwnerVoiceService } from './owner-voice.ts';
import type { OwnerChoiceService } from './owner-choices.ts';
import { SESSION_ID } from './seat-sessions.ts';

/** 每样至多列这么多：节点自己给的是文件夹二十个、关掉的三十个 */
const LISTED = 50, PATH_MAX = 1024;
/** 选项都不合适，自己写的一句最多这么长 */
const WORDS_MAX = 8000;
const HARNESS = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** 别的电脑上的会话编号，前面写着是哪一家 */
const elsewhere = (v: unknown): v is string => isSessionId(v) && !SESSION_ID.test(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, LISTED) : []);
const rows = (v: unknown): JsonObject[] => list(v).filter(object);

function hereOf(v: unknown): JsonObject | undefined {
  if (!object(v)) return undefined;
  const presets = rows(v.presets).flatMap(({ id, name }) => (exact(id) ? [{ id, name: clip(name, 100) ?? id }] : []));
  const workspaces = rows(v.workspaces).flatMap(({ id, title, path, preset }) => (exact(id)
    ? [{ id, title: clip(title, 200) ?? id, path: clip(path, PATH_MAX), preset: presets.find((p) => p.id === preset)?.id }] : []));
  return workspaces.length ? { workspaces, presets } : undefined;
}
/** 没有 closed 是那台的上报程序较旧，接不了关掉的；空的是最近没有关掉的 */
const machinesOf = (v: unknown): JsonObject[] => rows(v).flatMap((m) => {
  const machine = machineOf(m.machine), { home } = m;
  if (!machine?.id || !exact(home)) return [];
  return [{
    machine, home, opens: list(m.opens).filter((x) => typeof x === 'string' && HARNESS.test(x)), folders: list(m.folders).filter((x) => exact(x, PATH_MAX)),
    ...(Array.isArray(m.closed) ? { closed: rows(m.closed).flatMap(({ id, name, folder, at }) => (elsewhere(id) ? [{ id, name: clip(name, 200) ?? id, folder: clip(folder, PATH_MAX), at: instant(at) }] : [])) } : {}),
  }];
});

/** 页面要开的是哪一种：在那台 DSH 上开；在别的电脑上开；接着用别的电脑上关掉的一个。写法不对的在这里就回掉 */
export function openWhat(body: JsonObject): JsonObject {
  const no = (name: string, says = `${name} 写法不对`): never => { throw new HttpError(400, says, { code: `${name}_invalid` }); };
  const need = (name: string, max?: number): string => { const v = body[name]; return exact(v, max) ? v : no(name); };
  const { harness, session, preset, asks_first } = body;
  if (harness === 'dsh') return { harness, workspace: need('workspace'), ...(preset === undefined ? {} : { preset: need('preset') }) };
  // 不写，节点当成「动手前先问」。页面上写着选的是哪一种，这里也要它说清楚
  if (typeof asks_first !== 'boolean') return no('asks_first', 'asks_first 是 true 或 false');
  const where = { machine: need('machine'), home: need('home'), asks_first };
  if (session !== undefined) return elsewhere(session) ? { ...where, session } : no('session');
  return typeof harness === 'string' && HARNESS.test(harness) ? { ...where, harness, folder: need('folder', PATH_MAX) } : no('harness');
}

/** 他答的几题：每题选了哪几个（原文），或者自己写的一句；两样都没有是这一题跳过 */
export function answersOf(v: unknown): JsonObject[] {
  const no = (): never => { throw new HttpError(400, 'answers 写法不对', { code: 'answers_invalid' }); };
  if (!Array.isArray(v) || !v.length || v.length > QUESTIONS_MAX) return no();
  return v.map((a) => {
    if (!object(a) || !exact(a.id) || !Array.isArray(a.selected) || a.selected.length > OPTIONS_MAX || !a.selected.every(labelled)) return no();
    const { id, selected, custom } = a;
    if (custom === undefined) return { id, selected };
    return typeof custom === 'string' && custom.trim() && [...custom.trim()].length <= WORDS_MAX ? { id, selected, custom: custom.trim() } : no();
  });
}

export class SessionOpenService extends Service {
  constructor(ctx: any) { super(ctx, 'sessionOpen'); }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }

  /** 人、节点、他本人的委托都过了才去办；办完再按现状核一遍，才把内容交出去 */
  private async byHand(person: string, node: string, lost: string, run: (hand: Hand) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const at = await this.sessions.reach(() => this.sessions.permit(person), node);
    if ('ok' in at) return at;
    const hand = await (this.ctx.get('ownerVoice') as OwnerVoiceService).hand(at.peer, at.actor, lost);
    if (typeof hand !== 'function') return hand;
    const done = await run(hand);
    return done.ok ? at.still() ?? done : done;
  }

  /** 这个节点说得出的：它自己能开的，和经它能开的别的电脑。打开那一页时问一次 */
  async choices(person: string, node: string): Promise<UserResult<JsonObject>> {
    const told = await this.byHand(person, node, '这台现在不认你本人的授权，问不出能在哪开。', async (hand) => {
      const got = await hand('open', undefined, PAGE_TIMEOUT_MS);
      if (got.ok) return { ok: true, here: hereOf(got.here), machines: machinesOf(got.machines) };
      // 旧版没有这个地址，答的是没有代号的 404
      return got.code === 'node-refused' && (got.status === 404 || got.status === 405) ? fail(409, 'session_open_node_version', '那台的 A2A-NET 还没升级，还不能从这里开会话') : got;
    });
    return this.sessions.audit(person, node, 'open-list', null, told);
  }

  /** 开一个，或者把关掉的一个接起来（what 照 openWhat）。成了给出编号 */
  async open(person: string, node: string, what: JsonObject, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const made = await this.byHand(person, node, '这台现在不认你本人的授权，没有开。', async (hand) => {
      const got = await hand('open', { ...what, request_id: requestId, ...(browser ? { browser } : {}) }, PROMPT_TIMEOUT_MS);
      if (!got.ok) return got;
      const { id } = got, right = what.harness === 'dsh' ? typeof id === 'string' && SESSION_ID.test(id) : elsewhere(id) && (what.session === undefined || id === what.session);
      // joined 为 false：那台 DSH 开成了，没接进网络，在这里看不了、说不了话
      return right ? { ok: true, id, ...(got.joined === false ? { joined: false } : {}), ...(got.replayed === true ? { replayed: true } : {}) }
        : fail(502, 'node_session_node_response', '节点收下了，没说清开的是哪一个。看看清单里有没有多出来');
    });
    return this.sessions.audit(person, node, 'open', made.ok ? String(made.id) : typeof what.session === 'string' ? what.session : null, made, true);
  }

  /** 答它停下来问的，key 是哪一次：动手前问的那一步选它给的一个回答（option），让他选的几题一题一份（answers）。别的电脑上的报上是哪个浏览器 */
  async answer(person: string, node: string, session: string, what: { key: string } & ({ option: string } | { answers: JsonObject[] }), requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const taken = await this.byHand(person, node, '这台现在不认你本人的授权，没有答。', async (hand) => {
      const got = await hand('answer', { id: session, ...what, request_id: requestId, ...(browser ? { browser } : {}) }, PROMPT_TIMEOUT_MS);
      if (!got.ok || got.taken === true) return got.ok ? { ok: true, taken: true } : got;
      // 问了不停下来等人的（Codex），正忙的时候答案先排着
      if ('answers' in what && got.taken === false && got.delivered === 'queued') return { ok: true, taken: false, delivered: 'queued', ...(got.until === 'turn' ? { until: 'turn' } : {}) };
      return fail(502, 'node_session_node_response', '节点没说清收没收下。看看它往下做了没有');
    });
    const out = this.sessions.audit(person, node, 'answers' in what ? 'answer' : 'permit', session, taken, true);
    if ('answers' in what && out.ok) {
      (this.ctx.get('ownerChoices') as OwnerChoiceService | undefined)?.recordSessionQuestion({
        principal: person,
        node,
        session,
        key: what.key,
        answers: what.answers as { id: string; selected: string[]; custom?: string }[],
        cached: this.sessions.cachedQuestionAsk(node, session, what.key),
        sessionMeta: this.sessions.cachedSessionMeta(node, session),
        delivered: out.taken === true ? 'taken' : 'queued',
      });
    }
    return out;
  }
}

