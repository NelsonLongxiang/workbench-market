/**
 * 属主本人在页面上亲手办的几样，一份委托他只点一次「允许」：用他本人的名义说话、换模型、重置会话。
 * 看会话、替人说话那一份（seat-sessions.ts）不并进来：智能体也走那一份，出了错也不能变成他本人在说话。
 *
 * - 是谁配的就只认谁，和本人的话一个规矩（node-delegate.ts 的 OwnDelegateService）。
 * - 管一年，在那台自己的页面上随时能收回；收回以后当没配过。
 * - 有这一份的，本人的话也走它（owner-voice.ts）；换模型（session-model.ts）、重置会话（session-reset.ts）只认这一份。
 */
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { fail, OwnDelegateService, type Hand, type JsonObject } from './node-delegate.ts';
import type { NodeSessionService } from './node-sessions.ts';

export class OwnerHandsService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'ownerHands', {
      scope: Object.freeze(['session.owner-voice', 'session.model', 'session.reset']), days: 365, pairName: '工作台市场：你本人说话、换模型、重置会话', titlePrefix: 'Market owner hands',
      code: 'owner_hands', blocked: 'owner-hands',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试', notFoundText: '没有登记这个节点',
    });
  }

  protected notOwner(): UserFailure { return fail(403, 'owner_hands_required', '只有市场属主本人能这样办'); }

  /** 在一个节点上办一件：人、节点、这份委托都过了才去办；办完再按现状核一遍，才把内容交出去。gone：没有这一份、收回了怎么说；old：那台旧得没有这个地址，回哪一句；version：那台名片上写着的版本 */
  async byHand(person: string, node: string, gone: string, old: UserFailure, run: (hand: Hand, version?: string) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const sessions = this.ctx.get('nodeSessions') as NodeSessionService, at = await sessions.reach(() => sessions.permit(person), node);
    if ('ok' in at) return at;
    const hand = await this.hand(at.peer, at.actor, gone);
    if (typeof hand !== 'function') return hand;
    const done = await run(hand, at.card.version);
    if (done.ok) return at.still() ?? done;
    // 旧版没有这个地址，答的是没有代号的 404
    return done.code === 'node-refused' && (done.status === 404 || done.status === 405) ? old : done;
  }
}
