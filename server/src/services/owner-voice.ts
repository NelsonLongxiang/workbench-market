/**
 * 属主本人的话。他登录市场、在会话窗口里亲手打、亲手点「发出」的，用单独一份委托（session.owner-voice）送到节点：
 * 会话看到的就是他本人说的，和他在 DSH 里打的一样算数。智能体替他说的、别的人说的，照旧走席位会话那份委托，节点标成代办。
 *
 * - 这份委托是谁配的，就只认谁：别的人就算也是市场属主，也不能用他的名义说话。
 * - A2A-NET 0.8.29 起的节点才给得出这份委托。更早的给不出，他的话在那里只能算代办，页面在发之前就写明。
 * - 别的电脑上开着的窗口（A2A-NET 0.8.32 起）也走这一份，还要报上是哪个浏览器：头一次，那台的屏幕上会问一次让不让它说话。
 * - 开会话、批它要做的一步（0.8.34 起，session-open.ts）也只认他本人，走的是同一份。
 * - 节点不认了（委托撤了、换回了旧版本）：这句不送，也不悄悄改成代办；之后当没配过，直到重新配对或者重启。
 *
 * 市场认得出的只有「登录着的是本人」和「这句标着是从页面上亲手发的」。拿着他的登录、替他点鼠标的程序，从这里分不出来。
 */
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { HttpError } from '../errors.ts';
import { vaultHasCredential } from '../vault-api.ts';
import { fail, NodeDelegateService, nameTag, object, PROMPT_TIMEOUT_MS, type JsonObject, type PinnedPeer } from './node-delegate.ts';
import type { GrantService } from './grant.ts';

/** 亲手发的一句带着的：浏览器的时区名，话里说的钟点按它算；browser：往别的电脑上的窗口里送的才有（owner-browser.ts） */
export interface OwnWords { readonly timeZone?: string; readonly browser?: { readonly id: string; readonly name: string } }
export interface PromptAsk { readonly mode: 'trigger' | 'steer' | 'queue'; readonly text: string; readonly requestId: string }
export type Prompt = (id: string, ask: PromptAsk) => Promise<UserResult<JsonObject>>;
/** 用他本人那份委托对一个节点办一件事。不带 body 是读；带的，写明是他本人 */
export type Hand = (path: string, body?: JsonObject, timeoutMs?: number) => Promise<UserResult<JsonObject>>;
export type Browser = NonNullable<OwnWords['browser']>;
type Person = { principal: string; display_name: string };
const notOwner = () => fail(403, 'owner_voice_required', '只有市场属主本人能这样说话');

/** 请求里标没标「亲手发的」（own）。只收页面来的：浏览器发的写请求一定带 Origin */
export function ownWords(body: JsonObject, origin: string | undefined): OwnWords | undefined {
  if (body.own === undefined) return undefined;
  if (body.own !== true) throw new HttpError(400, 'own 只能是 true', { code: 'own_invalid' });
  if (!origin) throw new HttpError(403, '本人的话只能从市场页面上发', { code: 'owner_voice_page_required' });
  const zone = body.time_zone;
  if (zone !== undefined && (typeof zone !== 'string' || !/^[A-Za-z0-9_+/-]{1,64}$/.test(zone))) throw new HttpError(400, 'time_zone 写法不对', { code: 'time_zone_invalid' });
  return zone ? { timeZone: zone } : {};
}

/** 「/goal …」：本人说的，宿主当场照办，不当成一句话 */
export const isGoalCommand = (text: string): boolean => /^\/(?:goal|目标)(?=$|\s)/.test(text.trim());
/** 不是他亲手发的「/goal …」，到了会话里只是一句话：目标一动不动，看着却像办了。所以不发，照实说 */
export const goalByHand = (text: string, own: OwnWords | undefined): UserFailure | undefined =>
  (own || !isGoalCommand(text) ? undefined : fail(409, 'owner_voice_by_hand', '它的目标只认市场属主本人亲手点：这句没有发出去，目标没动。'));

export class OwnerVoiceService extends NodeDelegateService {
  /** 节点已经说过不认的那几份 */
  private readonly refused = new Set<string>();

  constructor(ctx: any) {
    super(ctx, 'ownerVoice', {
      scope: Object.freeze(['session.owner-voice']), pairName: 'WorkBench Market owner voice', titlePrefix: 'Market owner voice',
      code: 'owner_voice', blocked: 'owner-voice',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试', notFoundText: '没有登记这个节点',
    });
  }

  private isOwner(principal: string): boolean { return (this.ctx.get('grants') as GrantService).isOwner(principal); }
  protected override credentialFields(by: string): Record<string, string> { return { ...super.credentialFields(by), by }; }

  override async startPairing(peerId: string, by: string): ReturnType<NodeDelegateService['startPairing']> {
    return this.isOwner(by) ? super.startPairing(peerId, by) : notOwner();
  }
  override async pollPairing(handle: string, by: string): ReturnType<NodeDelegateService['pollPairing']> {
    if (!this.isOwner(by)) return notOwner();
    const result = await super.pollPairing(handle, by);
    if (result.ok && result.state === 'approved') this.refused.clear();
    return result;
  }

  /** 这个人从市场对这个节点说的话，算不算他本人说的；不是市场属主的不答 */
  async heard(node: PinnedPeer, principal: string): Promise<boolean | undefined> {
    if (!this.isOwner(principal)) return undefined;
    const title = this.credentialTitle(node);
    return !this.refused.has(title) && await vaultHasCredential(title, node.key_fingerprint, this.credentialFields(principal));
  }

  /** 能用他本人那份委托办事的口子；没有这份、不是他配的给不出。同一件事可能发几次，每次都按现状再核一遍人和节点。lost：那台不认这份委托时怎么说 */
  async hand(node: PinnedPeer, who: Person, lost: string): Promise<Hand | UserFailure> {
    if (!this.isOwner(who.principal)) return notOwner();
    const title = this.credentialTitle(node), gone = () => fail(409, 'owner_voice_refused', lost);
    const secret = this.refused.has(title) ? null : await this.storedSecret(node, who.principal);
    if (!secret) return gone();
    const speaker = { kind: 'owner', ...nameTag(who) };
    return async (path, body, timeoutMs) => {
      if (!this.isOwner(who.principal)) return notOwner();
      if (!this.current(node)) return this.nodeChanged();
      const done = await this.ask(node, secret, path, body && { ...body, speaker }, timeoutMs);
      // 那台不让这一个浏览器来，不是不认这份委托
      if (done.ok || done.code === 'browser-refused' || (done.status !== 401 && done.status !== 403)) return done;
      this.refused.add(title);
      return gone();
    };
  }

  /** 标着亲手发的，换成用他本人名义说的口子；没标的原样还回去。没有这份委托就不发 */
  async through<C extends { prompt: Prompt }>(client: C, own: OwnWords | undefined, node: PinnedPeer, who: Person): Promise<C | UserFailure> {
    if (!own) return client;
    const hand = await this.hand(node, who, '这台现在不认你本人的话，这句没有发出去。再发一次，会按代办发。');
    if (typeof hand !== 'function') return hand;
    const prompt: Prompt = async (id, { mode, text, requestId }) => {
      const send = (zone?: string) => hand('prompt', { id, mode, text, request_id: requestId, ...(own.browser ? { browser: own.browser } : zone ? { time_zone: zone } : {}) }, PROMPT_TIMEOUT_MS);
      const first = await send(own.timeZone);
      // 那台宿主不认识这个时区名：不带它再发一次，头一次什么都没投
      const said = !first.ok && first.code === 'time-zone' ? await send() : first;
      if (!said.ok) return said;
      return own.browser || (object(said.speaker) && said.speaker.kind === 'owner') ? said
        : fail(502, 'owner_voice_unconfirmed', '节点收下了这句，但没说算不算你本人说的。看看会话里它上面写的是谁。');
    };
    return { ...client, prompt };
  }
}
