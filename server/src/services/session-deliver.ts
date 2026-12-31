/**
 * 排着的话，会话空下来了替他送进去。
 *
 * 别的电脑上开着的窗口，排着的话由那台的程序等输入框空了才打。做完一轮，框里常会摆一句灰字建议，有的电脑上分不出那不是他没发完的，就一直等下去：会话空着，话进不去。
 * 这里换一条走得通的路：先把那一句撤回来，那台确认撤掉了，再看一眼它还空着，才当场打进去。市场开着哪一页都会来问（web/src/courier.ts），一页都没开着就没有人送。
 *
 * 用的是他亲手发那一句时的授权，所以只送那一句：
 * - 页面只报编号，送什么照市场自己记着的原文。换了会话、编号、浏览器，都不送。
 * - 一句只送成一次。每一步先记下再做：两个页面同时来问、服务重启、没收到答复，都不会送第二遍。拿不准送没送成的停在那里写明，不再送。
 * - 说过半天的、他撤过的、停过那一轮的、带图的、不是从这个浏览器说的，不自动送，写明为什么，由他点「还要」。他在那个窗口里自己又说过一遍的，收掉，不送。
 * - 又忙起来了的、窗口不收字的，放回去照旧排着，不插进手上这一轮。不收字的写明为什么（carry_why），过一会儿再试。
 * - 那台整个不收字的（停了「替你打字」），撤出来就放不回去：不去撤，留在它自己的队里。
 *
 * 一句走到哪一步（carry）：没有的，还排在那台，只是去看过一眼；taking 正在撤回；taken 撤回来了，手上只有这一份；sending 正在打进去或者放回去；in 进去了；back 放回去了（换了编号）；unsure 说不准；twice 他自己说过了。
 */
import { createHash, randomUUID } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { db } from '../db.ts';
import { fail, object, type JsonObject } from './node-delegate.ts';
import type { NodeSessionService } from './node-sessions.ts';
import type { Browser } from './owner-voice.ts';

/** 话由那台的程序替他打进窗口的 */
export const typedIntoWindow = (session: string): boolean => /^(?:claude-code|antigravity):/.test(session);
/** 它此刻空着：做完了，或者上一轮出错停下了。停在框上、关了、额度用完的不算；说不出来的也不算 */
export const atRest = (now: unknown): boolean => object(now) && (now.state === 'idle' || (now.state === 'stopped' && now.why === 'error'));

/** 说过这么久的不自动送 */
const TOO_OLD_MS = 12 * 3_600_000;
/** 那台没列着的一句：刚说的可能还在路上；过了这么久的，是它自己打进去了，原话不再留 */
const ON_ITS_WAY_MS = 60_000, SETTLED_MS = 5 * 60_000;
/** 一步最多走这么久；再没动静的，是服务重启时断在半路的 */
const STALE_MS = 3 * 60_000;
/** 那个窗口刚说过不收字：这么久以内不再去试 */
const JUST_REFUSED_MS = 45_000;
/** 他自己说过、收掉了的那一句，还写明多久 */
const TWICE_MS = 10 * 60_000;
const INTERRUPTED = '[Request interrupted by user';

interface Says {
  request_id: string; text: string; created_at: number; recalled_at: number | null; images: number; browser: string | null;
  recallable: number; said_at: number | null; stopped_at: number | null; wanted_at: number | null; carry: string | null; carry_at: number | null; carry_as: string | null; carry_why: string | null;
}
const COLUMNS = 'request_id, text, created_at, recalled_at, images, browser, recallable, said_at, stopped_at, wanted_at, carry, carry_at, carry_as, carry_why';
const saidAt = (row: Says): number => row.said_at ?? row.created_at;
/** 记在账上的浏览器：认得出是不是同一个，推不回它的编号 */
export const browserMark = (id: string): string => createHash('sha256').update('held\n' + id).digest('base64url').slice(0, 22);
/** 撤回这一句用的编号：同一句永远是同一个，再问一遍，那台认得出是同一次 */
const takeId = (said: string): string => 'take-' + createHash('sha256').update(said).digest('hex').slice(0, 40);
/** 为什么不自动送；没有就是能送 */
const keptWhy = (row: Says, mark: string | undefined, now = Date.now()): string | undefined => (row.images ? 'images' : row.wanted_at !== null ? 'recalled' : row.stopped_at !== null ? 'stopped'
  : now - saidAt(row) > TOO_OLD_MS ? 'old' : !row.browser || row.browser !== mark ? 'browser' : undefined);
/** 没收到准信：可能办了，也可能没办 */
const unclear = (r: UserFailure & { why?: unknown }): boolean => r.status >= 500 || r.why === 'unsent';
/** 明说没打进去的，那台说的是为什么 */
const whyOf = (r: UserFailure & { why?: unknown }): string => String(r.why ?? r.code).slice(0, 40);

const wordsOf = (event: JsonObject): { text: string; cut: boolean } => {
  const blocks = (Array.isArray(event.content) ? event.content : []).filter((b) => object(b) && b.type === 'text') as JsonObject[];
  return { text: blocks.map((b) => String(b.text ?? '')).join('\n').trim(), cut: blocks.some((b) => b.cut === true) };
};
/** 记录里这一条就是那句话。太长的只给了开头，开头一样就算 */
const same = (event: JsonObject, said: string): boolean => { const { text, cut } = wordsOf(event), want = said.trim(); return !!text && (cut ? want.startsWith(text) : want === text); };
/** 市场送进去的那一句，那台可能在后面添了几个字（写明从网页来的） */
const holds = (event: JsonObject, said: string): boolean => { const { text, cut } = wordsOf(event), want = said.trim(); return !!text && (text.includes(want) || (cut && want.startsWith(text))); };
const byUser = (events: readonly JsonObject[], since: number): JsonObject[] => events.filter((e) => e.type === 'user/message' && (e.from ?? 'user') === 'user' && typeof e.time === 'number' && e.time > since);

export class SessionDeliverService extends Service {
  constructor(ctx: any) { super(ctx, 'sessionDeliver'); }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }

  private find(principal: string, node: string, session: string, said: string): Says | undefined {
    return db.prepare(`SELECT ${COLUMNS} FROM session_owner_says WHERE request_id = ? AND principal = ? AND node = ? AND session = ?`).get(said, principal, node, session) as Says | undefined;
  }
  /** 断在「正在打进去」的，过了时候就是说不准，不再送 */
  private lapse(principal: string, now: number): void {
    db.prepare("UPDATE session_owner_says SET carry = 'unsure' WHERE principal = ? AND carry = 'sending' AND carry_at < ?").run(principal, now - STALE_MS);
  }
  /** 从一步走到下一步（from 是空的：还没开始）。中间他撤了它、停了那一轮的，走不下去 */
  private step(said: string, from: '' | 'taking' | 'taken' | 'sending', to: 'taking' | 'taken' | 'sending', as: string | null = null): boolean {
    return Number(db.prepare("UPDATE session_owner_says SET carry = ?, carry_at = ?, carry_as = COALESCE(?, carry_as) WHERE request_id = ? AND COALESCE(carry, '') = ? AND wanted_at IS NULL AND stopped_at IS NULL").run(to, Date.now(), as, said, from).changes) === 1;
  }
  /** 这一趟到此为止，留在哪一步、为什么；下一趟从这一步接着走 */
  private rest(said: string, carry: 'taking' | 'taken' | null, why: string | null = null): void {
    db.prepare('UPDATE session_owner_says SET carry = ?, carry_at = 0, carry_why = ? WHERE request_id = ?').run(carry, why, said);
  }
  /** 有结果了。进去了的、放回去了的，原话不再留；说不准的、他自己说过的，留着给他看 */
  private end(said: string, carry: 'in' | 'back' | 'unsure' | 'twice', as: string | null = null): void {
    const now = Date.now();
    if (carry === 'in' || carry === 'back') db.prepare("UPDATE session_owner_says SET carry = ?, carry_at = ?, carry_as = COALESCE(?, carry_as), text = '', recalled_at = COALESCE(recalled_at, ?) WHERE request_id = ?").run(carry, now, as, now, said);
    else db.prepare('UPDATE session_owner_says SET carry = ?, carry_at = ?, carry_as = COALESCE(?, carry_as) WHERE request_id = ?').run(carry, now, as, said);
  }
  /** 记账：谁、哪一句、换成了哪个编号、送成没有，写明是自动送的还是他点的。不写原话 */
  private note(by: string, node: string, session: string, said: string, as: string, outcome: string, auto: boolean): void {
    const at = Date.now();
    db.prepare('INSERT INTO session_recall_audit (by, node, session, said, request_id, result, status, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(by, node, session, said, as, `${auto ? 'auto' : 'hand'}:${outcome}`, 200, at);
    console.log(JSON.stringify({ source: 'node-sessions', by, node, session, action: 'deliver', said, request_id: as, result: outcome, auto, at: new Date(at).toISOString() }));
  }

  /** 他亲手停了这一轮：那以前排着的，不再自动送 */
  stopped(principal: string, node: string, session: string): void {
    db.prepare("UPDATE session_owner_says SET stopped_at = ? WHERE principal = ? AND node = ? AND session = ? AND text <> '' AND recalled_at IS NULL AND stopped_at IS NULL").run(Date.now(), principal, node, session);
  }
  /** 他点了撤回：先记下，那台答没答复都不再自动送。已经撤到手上、说不准的、他自己说过的，那台没有这一句了，在这里收掉就是（true）；正在打进去的来不及了（false）；别的照旧去问那台 */
  recalling(principal: string, node: string, session: string, said: string): boolean | undefined {
    const now = Date.now(), at = db.prepare('UPDATE session_owner_says SET wanted_at = ? WHERE request_id = ? AND principal = ? AND node = ? AND session = ?').run(now, said, principal, node, session);
    const row = Number(at.changes) ? this.find(principal, node, session, said) : undefined;
    if (row?.carry === 'sending') return row.carry_at! < now - STALE_MS ? this.dropped(said, now) : false;
    return row?.carry === 'taken' || row?.carry === 'unsure' || row?.carry === 'twice' ? this.dropped(said, now) : undefined;
  }
  private dropped(said: string, now: number): true {
    db.prepare("UPDATE session_owner_says SET recalled_at = ?, text = '' WHERE request_id = ?").run(now, said);
    return true;
  }

  /** 从这个浏览器说的、能自动送的几句，按说的先后。那台可能早就自己打进去了一些，去问了才知道。going：撤回来了，手上正送着 */
  private held(principal: string, browser: string | undefined): { node: string; session: string; said: string; going: boolean }[] {
    const now = Date.now(), mark = browser && browserMark(browser);
    if (!mark) return [];
    const rows = db.prepare(`SELECT node, session, ${COLUMNS} FROM session_owner_says WHERE principal = ? AND browser = ? AND text <> '' AND recalled_at IS NULL AND (carry IS NULL OR carry IN ('taking', 'taken')) ORDER BY COALESCE(said_at, created_at), request_id`)
      .all(principal, mark) as unknown as (Says & { node: string; session: string })[];
    return rows.filter((row) => typedIntoWindow(row.session) && !keptWhy(row, mark, now)).map((row) => ({ node: row.node, session: row.session, said: row.request_id, going: !!row.carry }));
  }
  /** 同一个会话里，还排在前面的几句 */
  ahead(principal: string, node: string, session: string, browser: string): { said: string; going: boolean }[] {
    return this.held(principal, browser).filter((x) => x.node === node && x.session === session);
  }
  /** 页面来问有没有要送的：一个会话一行，只看自己记的，不去问那台 */
  async waiting(principal: string, browser: string | undefined): Promise<UserResult<JsonObject>> {
    const may = this.sessions.permit(principal);
    if ('ok' in may) return may;
    const rows = new Map<string, { node: string; session: string; said: string[] }>();
    for (const { node, session, said } of this.held(principal, browser)) {
      const key = `${node} ${session}`, row = rows.get(key);
      if (row) row.said.push(said); else rows.set(key, { node, session, said: [said] });
    }
    return { ok: true, held: [...rows.values()] };
  }

  /** 给他看的最新一页：排着的每一句写上为什么没自动送（kept）；手上正送着的（going）、说不准的、他自己说过了的，那台没有了，添在这里。queued 是那台说的，已经认过是不是他的 */
  onPage(principal: string, node: string, session: string, queued: JsonObject[], events: readonly JsonObject[], browser: string | undefined): JsonObject[] {
    const now = Date.now(), mark = browser && browserMark(browser), there = new Set(queued.map((x) => x.said));
    this.lapse(principal, now);
    const rows = new Map((db.prepare(`SELECT ${COLUMNS} FROM session_owner_says WHERE principal = ? AND node = ? AND session = ? AND text <> '' AND recalled_at IS NULL ORDER BY COALESCE(said_at, created_at), request_id`)
      .all(principal, node, session) as unknown as Says[]).map((row) => [row.request_id, row]));
    const marked = queued.map((x) => {
      const row = x.mine === true && !x.lost ? rows.get(String(x.said)) : undefined, why = row && keptWhy(row, mark, now);
      // 卡在哪，那台此刻说了的照它的；没说的，是上一回去打的时候那个窗口怎么答的
      return { ...x, ...(why ? { kept: why } : {}), ...(!x.why && row?.carry_why ? { why: row.carry_why } : {}) };
    });
    const more = [...rows.values()].flatMap((row): JsonObject[] => {
      if (!row.carry || there.has(row.request_id)) return [];
      // 说不准的那一句，后来看到它排在那台了，或者记录里有了：有准信了，不用再摆
      if (row.carry === 'unsure' && (there.has(row.carry_as) || byUser(events, row.carry_at! - 60_000).some((e) => e.speaker && holds(e, row.text)))) { this.end(row.request_id, there.has(row.carry_as) ? 'back' : 'in'); return []; }
      if (row.carry === 'twice' && now - row.carry_at! > TWICE_MS) return [];
      const why = keptWhy(row, mark, now), shown = { said: row.request_id, at: saidAt(row), text: row.text, mine: true };
      return [row.carry === 'unsure' || row.carry === 'twice' ? { ...shown, lost: row.carry } : { ...shown, going: true, ...(why ? { kept: why } : {}), ...(row.carry_why ? { why: row.carry_why } : {}) }];
    });
    return [...more, ...marked];
  }

  /** 看一眼它此刻空没空着、那台自己说还排着哪几句、最近说过什么 */
  private look(principal: string, node: string, session: string, limit: number): Promise<UserResult<JsonObject>> {
    return this.sessions.act(principal, node, session, { kind: 'read', said: true, steps: true, page: { limit, chars: 1000 } });
  }

  /**
   * 送排着的一句。again：他亲手点了「还要」，以前撤过、停过、隔久了、换了浏览器的都不再算。
   * put：in 进去了，back 又忙起来、放回去照旧排着了（带着 why 的是窗口不收字），gone 那台已经没有这一句，twice 他自己说过了，unsure 说不准，kept 没送、why 是为什么。
   */
  async deliver(principal: string, node: string, session: string, said: string, browser: Browser | undefined, again = false): Promise<UserResult<JsonObject>> {
    const done = (put: string, more: JsonObject = {}): UserResult<JsonObject> => ({ ok: true, id: session, said, put, ...more });
    const kept = (why: string, more: JsonObject = {}) => done('kept', { why, ...more });
    const may = this.sessions.permit(principal);
    if ('ok' in may) return may;
    if (!browser || !typedIntoWindow(session)) return fail(409, 'session_deliver_not_here', '这个会话排着的话不用市场送');
    const mark = browserMark(browser.id);
    this.lapse(principal, Date.now());
    let row = this.find(principal, node, session, said);
    if (!row) return fail(403, 'session_deliver_not_yours', '只送你本人从市场发出的话');
    if (again && !row.images) {
      db.prepare("UPDATE session_owner_says SET said_at = ?, browser = ?, stopped_at = NULL, wanted_at = NULL WHERE request_id = ? AND text <> '' AND recalled_at IS NULL AND (carry IS NULL OR carry IN ('taking', 'taken'))").run(Date.now(), mark, said);
      row = this.find(principal, node, session, said)!;
    }
    if (row.carry && !['taking', 'taken'].includes(row.carry)) return row.carry === 'sending' ? kept('busy') : done(row.carry, row.carry_as ? { as: row.carry_as } : {});
    if (row.recalled_at !== null) return kept('recalled');
    if (!row.text) return kept('words');
    const why = keptWhy(row, mark);
    if (why) return kept(why);
    if (!again && !row.carry && row.carry_why && Date.now() - row.created_at < JUST_REFUSED_MS) return kept('refused', { no: row.carry_why });
    // 谁先记下谁去送；同时来的另一个到此为止。只记有人在办（carry_at），走到哪一步要真去撤了才写
    const now = Date.now(), was = row.carry, claimed = db.prepare("UPDATE session_owner_says SET carry_at = ? WHERE request_id = ? AND text <> '' AND recalled_at IS NULL AND (carry IS NULL OR carry IN ('taking', 'taken')) AND COALESCE(carry_at, 0) < ?").run(now, said, now - STALE_MS);
    if (Number(claimed.changes) !== 1) return kept('busy');
    try { return await this.carry(principal, node, session, row, was, browser, !again, done, kept); }
    catch (error) {
      // 自己这边出了岔子：还没开始打的，下一趟接着；已经开始的说不准
      const at = this.find(principal, node, session, said)?.carry;
      if (at === 'sending') this.end(said, 'unsure'); else if (at === null || at === 'taking' || at === 'taken') this.rest(said, at);
      throw error;
    }
  }

  private async carry(principal: string, node: string, session: string, row: Says, was: string | null, browser: Browser, auto: boolean, done: (put: string, more?: JsonObject) => UserResult<JsonObject>, kept: (why: string, more?: JsonObject) => UserResult<JsonObject>): Promise<UserResult<JsonObject>> {
    const said = row.request_id, back = was as 'taking' | 'taken' | null;
    const finish = (put: 'in' | 'back' | 'unsure' | 'twice', as?: string, more: JsonObject = {}): UserResult<JsonObject> => { this.end(said, put, as); this.note(principal, node, session, said, as ?? takeId(said), put, auto); return done(put, { ...(as ? { as } : {}), ...more }); };
    /** 走不下去：他刚撤了它，或者停了那一轮 */
    const halted = (at: 'taken' | null) => { this.rest(said, at); return kept(this.find(principal, node, session, said)?.wanted_at === null ? 'stopped' : 'recalled'); };

    if (was !== 'taken') {
      const seen = await this.look(principal, node, session, 40);
      if (!seen.ok) { this.rest(said, back); return seen.status === 401 || seen.status === 403 ? seen : kept('silent'); }
      // 说不出排着哪几句的旧程序，也撤不回来。撤得回来的程序没提，就是一句都没排着
      if (!Array.isArray(seen.queued) && !row.recallable) { this.rest(said, back); return kept('no-recall'); }
      const now = object(seen.now) ? seen.now : {}, queued = (seen.queued ?? []) as JsonObject[], item = queued.find((x) => x.said === said);
      if (!atRest(now)) { this.rest(said, back); return kept(now.why === 'dialog' || now.why === 'exited' || now.why === 'limit' ? now.why : now.state === 'working' ? 'working' : 'silent'); }
      if (item?.lost) { this.rest(said, back); return kept('lost'); }
      // 那台没有这一句了，我们也没撤过它：它自己打进去了。刚说的可能还在路上，等一等再看
      if (!item && was === null) {
        const old = Date.now() - saidAt(row);
        this.rest(said, null);
        if (old > SETTLED_MS) db.prepare("UPDATE session_owner_says SET text = '' WHERE request_id = ?").run(said);
        return old < ON_ITS_WAY_MS ? kept('silent') : done('gone');
      }
      // 他先说的先送。那几句自己不能自动送的，不挡后面的
      const first = this.ahead(principal, node, session, browser.id).find((x) => x.said === said || x.going || queued.some((q) => q.said === x.said && !q.lost))?.said;
      if (first !== undefined && first !== said) { this.rest(said, back); return kept('behind', { first }); }
      const since = Math.max(typeof item?.at === 'number' ? item.at : row.created_at, row.said_at ?? 0), after = byUser((seen.events ?? []) as JsonObject[], since);
      if (after.some((e) => wordsOf(e).text.startsWith(INTERRUPTED))) { this.stopped(principal, node, session); this.rest(said, back); return kept('stopped'); }
      // 他在那个窗口里亲手又打过一遍的（从市场送过去的，记录里写着是谁说的）
      const twice = after.some((e) => !e.speaker && same(e, row.text));
      // 那台自己去看过那个窗口，说得出卡在哪（0.8.49 起）：撤出来也打不进去，放回去还得重新排、重新数它等了多久。留在它那里，那边好了它自己会打
      if (item?.why && item.why !== 'busy' && !twice) { this.rest(said, back); return kept('refused', { no: item.why }); }
      // 那台此刻收不收字。不收的、问不到的，撤出来就放不回去：留在它自己的队里，收字了它也会打
      const takes = await this.sessions.says(() => this.sessions.permit(principal), node, session);
      if (takes !== 'yes') { this.rest(said, back); return kept(takes === 'mute' ? 'mute' : 'silent'); }

      if (was === null && !this.step(said, '', 'taking')) return halted(null);
      let took = await this.sessions.take(principal, node, session, said, takeId(said), browser), asked = 1;
      if (!took.ok && unclear(took)) { asked++; took = await this.sessions.take(principal, node, session, said, takeId(said), browser); }
      if (!took.ok) {
        // 没问到准信的留在这一步：下一趟用同一个编号再问，那台认得出。明说不行的，那一句还好好排在那里
        if (unclear(took)) { this.rest(said, 'taking'); return kept('silent'); }
        this.rest(said, back);
        // 他亲手点的，那台又要他点一次「允许」：短码要给他看
        return took.status === 401 || took.code === 'owner_voice_refused' || (!auto && took.code === 'browser-asks') ? took : kept(took.code === 'browser-asks' ? 'asks' : took.code === 'no-recall' ? 'no-recall' : 'refused');
      }
      if (took.recalled !== true) {
        if (took.why === 'read') return finish('in');
        // 那台没有这一句，也没说读过：我们撤过它的，说不准它去哪了
        if (was !== null) return finish('unsure');
        this.rest(said, null);
        return done('gone');
      }
      // 头一次问就说「早就撤掉了」：是他自己撤的
      if (took.replayed === true && was === null && asked === 1) { this.recalling(principal, node, session, said); this.dropped(said, Date.now()); return kept('recalled'); }
      if (twice) return finish('twice');
      if (!this.step(said, 'taking', 'taken')) return halted('taken');
    }

    // 手上只有这一份了：再看一眼它还空着才打进去；又忙起来了就放回去排着
    const still = await this.look(principal, node, session, 1);
    if (!still.ok || !object(still.now)) { this.rest(said, 'taken'); return kept('silent'); }
    let hold = !atRest(still.now), from: 'taken' | 'sending' = 'taken', sent: UserResult<JsonObject>, as = '', no: string | null = null;
    for (;;) {
      as = randomUUID();
      if (!this.step(said, from, 'sending', as)) return halted('taken');
      const op = { kind: hold ? 'queue' as const : 'steer' as const, text: row.text, requestId: as, own: { browser }, placed: true as const };
      sent = await this.sessions.act(principal, node, session, op);
      // 没收到答复的拿同一个编号再问一次：那台认得出是同一句，打过的不会再打
      if (!sent.ok && sent.status >= 500) sent = await this.sessions.act(principal, node, session, op);
      if (sent.ok || unclear(sent) || hold) break;
      // 那个窗口这会儿不收字：放回去，让那台等
      hold = true; from = 'sending'; no = whyOf(sent);
    }
    if (sent.ok) {
      if (!hold || sent.delivered !== 'queued') return finish('in', as);
      db.prepare('UPDATE session_owner_says SET said_at = ?, carry_why = ? WHERE request_id = ?').run(saidAt(row), no, as);
      return finish('back', as, no ? { why: no } : {});
    }
    if (unclear(sent)) {
      // 当场打的那个编号不用再排：进没进去，看记录
      if (!hold) db.prepare("UPDATE session_owner_says SET text = '' WHERE request_id = ?").run(as);
      return finish('unsure', as);
    }
    // 明说没打进去，也没放回去：还在手上，写明为什么，下一趟再送
    no = whyOf(sent);
    this.rest(said, 'taken', no);
    return kept('refused', { no });
  }
}

/**
 * 启动自检：替他送排着的话，用的是他说那一句时的授权，所以绑死那个会话、那一句的编号、他当时用的浏览器。
 * 编一句记进库里，换一样来送一遍，哪一遍都不许有请求出去；一样没换的要真往下走，不然「全都不送」也算过。
 * 节点那一头换成只数次数的，永远不答；做完整个回滚，库里不留东西。不过就拒绝启动
 */
export function deliverSelfCheck(): { ok: boolean; reason: string | null } {
  let asked = 0;
  const node = 'peer_self-probe', session = 'claude-code:self-probe', person = 'user:~self-probe', said = 'self-probe-' + randomUUID();
  const mine: Browser = { id: 'self-probe-mine', name: 'self-probe' }, other: Browser = { id: 'self-probe-other', name: 'self-probe' };
  const never = () => { asked++; return new Promise<never>(() => {}); };
  const self = Object.create(SessionDeliverService.prototype, { sessions: { value: { permit: () => ({}), act: never, take: never, says: never } } }) as SessionDeliverService;
  /** 到头一次等节点之前都是当场做完的：回来时有没有去问，已经定了 */
  const goes = (...ask: Parameters<SessionDeliverService['deliver']>): boolean => { const before = asked; self.deliver(...ask).catch(() => {}); return asked > before; };
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("INSERT INTO session_owner_says (request_id, principal, node, session, text, recallable, created_at, browser, images) VALUES (?, ?, ?, ?, 'self-probe', 1, ?, ?, 0)").run(said, person, node, session, Date.now(), browserMark(mine.id));
    if (goes(person, node, session + '-2', said, mine) || goes(person, node + '-2', session, said, mine)) return { ok: false, reason: 'sent-to-other-session' };
    if (goes(person, node, session, said + '-2', mine)) return { ok: false, reason: 'sent-other-words' };
    if (goes(person, node, session, said, other) || goes(person, node, session, said, undefined)) return { ok: false, reason: 'sent-from-other-browser' };
    if (goes(person + '-2', node, session, said, mine)) return { ok: false, reason: 'sent-for-other-person' };
    return goes(person, node, session, said, mine) ? { ok: true, reason: null } : { ok: false, reason: 'not-sent' };
  } catch { return { ok: false, reason: 'error' }; } finally {
    try { db.exec('ROLLBACK'); } catch { /* 事务已经不在了 */ }
  }
}
