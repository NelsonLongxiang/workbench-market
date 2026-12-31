/**
 * 属主本人在页面上亲手办的几样，一份委托他只点一次「允许」：用他本人的名义说话、换模型、重置会话。
 * 看会话、替人说话那一份（seat-sessions.ts）不并进来：智能体也走那一份，出了错也不能变成他本人在说话。
 *
 * - 是谁配的就只认谁，和本人的话一个规矩（node-delegate.ts 的 OwnDelegateService）。
 * - 管一年，在那台自己的页面上随时能收回；收回以后当没配过。
 * - 有这一份的，本人的话也走它（owner-voice.ts）。节点自己的 DSH 会话换模型（session-model.ts）、重置（session-reset.ts），只认这一份。
 */
import type { UserFailure } from 'market-a2a-user-sdk/sdk/user';
import { fail, OwnDelegateService } from './node-delegate.ts';

export class OwnerHandsService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'ownerHands', {
      scope: Object.freeze(['session.owner-voice', 'session.model', 'session.reset']), days: 365, pairName: '工作台市场：你本人说话、换模型、重置会话', titlePrefix: 'Market owner hands',
      code: 'owner_hands', blocked: 'owner-hands',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试', notFoundText: '没有登记这个节点',
    });
  }

  protected notOwner(): UserFailure { return fail(403, 'owner_hands_required', '只有市场属主本人能这样办'); }
}
