/**
 * 属主本人的话。他登录市场、在会话窗口里亲手打、亲手点「发出」的，用单独一份委托（session.owner-voice）送到节点：
 * 会话看到的就是他本人说的，和他在 DSH 里打的一样算数。智能体替他说的、别的人说的，照旧走席位会话那份委托，节点标成代办。
 *
 * - 这份委托是谁配的，就只认谁：别的人就算也是市场属主，也不能用他的名义说话。
 * - A2A-NET 0.8.29 起的节点才给得出这份委托。更早的给不出，他的话在那里只能算代办，页面在发之前就写明。
 * - 别的电脑上开着的窗口（A2A-NET 0.8.32 起）也走这一份，还要报上是哪个浏览器：头一次，那台的屏幕上会问一次让不让它说话。
 * - 开会话、批它要做的一步（0.8.34 起，session-open.ts）、给别的电脑上的窗口换模型（0.8.49 起，session-model.ts）也只认他本人，走的是同一份。
 * - 他点过「亲手办的几样」那一份的（owner-hands.ts），说话也走那一份；没点过的，还走这一份。
 * - 节点不认了（委托撤了、换回了旧版本）：这句不送，也不悄悄改成代办；之后当没配过，直到重新配对或者重启。
 *
 * 市场认得出的只有「登录着的是本人」和「这句标着是从页面上亲手发的」。拿着他的登录、替他点鼠标的程序，从这里分不出来。
 */
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { HttpError } from '../errors.ts';
import { bounded, fail, object, OwnDelegateService, PROMPT_TIMEOUT_MS, refusal, silent, type Hand, type JsonObject, type Person, type PinnedPeer } from './node-delegate.ts';
import type { OwnerHandsService } from './owner-hands.ts';
import { IMAGE_ID_SHAPE, type ImageMime } from './session-images.ts';

/** 亲手发的一句带着的：浏览器的时区名，话里说的钟点按它算；browser：往别的电脑上的窗口里送的才有（owner-browser.ts） */
export interface OwnWords { readonly timeZone?: string; readonly browser?: { readonly id: string; readonly name: string } }
export interface PromptAsk { readonly mode: 'trigger' | 'steer' | 'queue'; readonly text: string; readonly requestId: string; readonly images?: readonly string[] }
export type Prompt = (id: string, ask: PromptAsk) => Promise<UserResult<JsonObject>>;
export type { Hand };
export type Browser = NonNullable<OwnWords['browser']>;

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

export class OwnerVoiceService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'ownerVoice', {
      scope: Object.freeze(['session.owner-voice']), pairName: 'WorkBench Market owner voice', titlePrefix: 'Market owner voice',
      code: 'owner_voice', blocked: 'owner-voice',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试', notFoundText: '没有登记这个节点',
    });
  }

  protected notOwner(): UserFailure { return fail(403, 'owner_voice_required', '只有市场属主本人能这样说话'); }
  /** 亲手办的几样里也有说话 */
  protected override get wider(): OwnerHandsService { return this.ctx.get('ownerHands') as OwnerHandsService; }
  /** 旧一点的那台，换模型不认这一份，答的是「不在范围里」：说话的那一份还好好的。当成不认，他在那台就说不了话了 */
  protected override lost(done: UserFailure, path = ''): boolean { return super.lost(done, path) && !(path.startsWith('model') && done.code === 'owner-delegate-scope'); }

  /** 这个人从市场对这个节点说的话，算不算他本人说的；不是市场属主的不答 */
  async heard(node: PinnedPeer, principal: string): Promise<boolean | undefined> {
    return this.isOwner(principal) ? this.holds(node, principal) : undefined;
  }

  /** 标着亲手发的，换成用他本人名义说的口子；没标的原样还回去。没有这份委托就不发 */
  async through<C extends { prompt: Prompt }>(client: C, own: OwnWords | undefined, node: PinnedPeer, who: Person): Promise<C | UserFailure> {
    if (!own) return client;
    const hand = await this.hand(node, who, '这台现在不认你本人的话，这句没有发出去。再发一次，会按代办发。');
    if (typeof hand !== 'function') return hand;
    const prompt: Prompt = async (id, { mode, text, requestId, images }) => {
      const send = (zone?: string) => hand('prompt', {
        id, mode, text, ...(images?.length ? { images } : {}), request_id: requestId,
        ...(own.browser ? { browser: own.browser } : zone ? { time_zone: zone } : {}),
      }, PROMPT_TIMEOUT_MS);
      const first = await send(own.timeZone);
      // 那台宿主不认识这个时区名：不带它再发一次，头一次什么都没投
      const said = !first.ok && first.code === 'time-zone' ? await send() : first;
      if (!said.ok) return said;
      return own.browser || (object(said.speaker) && said.speaker.kind === 'owner') ? said
        : fail(502, 'owner_voice_unconfirmed', '节点收下了这句，但没说算不算你本人说的。看看会话里它上面写的是谁。');
    };
    return { ...client, prompt };
  }

  /** 用本人说话的同一份委托把原始图片字节直接转给节点（不落市场库、不写盘、不进日志） */
  async uploadImage(node: PinnedPeer, who: Person, session: string, requestId: string, data: Buffer, mediaType: ImageMime): Promise<UserResult<JsonObject>> {
    const mine = await this.own(node, who.principal, '这台现在不认你本人的话，图片没有送出去。', this.spec.code + '_refused');
    if ('ok' in mine) return mine;
    if (!this.isOwner(who.principal)) return this.notOwner();
    if (!this.current(node)) return this.nodeChanged();
    const url = `${node.root_url}/__dsh_a2a/user/session/image?${new URLSearchParams({ id: session, request_id: requestId })}`;
    try {
      const reply = await bounded(await fetch(url, {
        method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(PROMPT_TIMEOUT_MS),
        headers: { 'content-type': mediaType, 'x-dsh-owner-delegate': mine.secret },
        body: new Uint8Array(data),
      }));
      const fields: unknown = await reply.json().catch(() => null);
      if (reply.ok && object(fields) && fields.ok === true && typeof fields.image === 'string' && IMAGE_ID_SHAPE.test(fields.image)) {
        const bytes = Number.isSafeInteger(fields.bytes) ? fields.bytes as number : data.length;
        return { ok: true, image: fields.image, bytes, type: mediaType };
      }
      const done = refusal(reply.status, fields, mine.secret);
      return !this.lost(done) ? done : mine.refuse();
    } catch {
      return silent();
    }
  }
}
