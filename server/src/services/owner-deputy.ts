/**
 * 属主授权的「代办发话」（session.owner-deputy）：给「帮我盯」轮数用完、有新成果时替属主加 20 轮使用。
 *
 * - 单独一份委托（scope: ['session.owner-deputy']），与属主本人说话（session.owner-voice / owner-hands）和席位会话（session.*）互不替代。
 * - 配对只认登录着的市场属主本人；凭据按配对人（by）绑定，别的属主也借用不到。
 * - 发出时节点按 speaker.via 写入「谁替属主发出」的宿主引导段，并保留 source.kind = 'user'，会话内 update_goal 认得。
 * - 若节点回复 401/403（委托被吊销或降级），立即记为失效（之后当没配过，直到重配或重启）；只针对单个会话的拒绝（owner-deputy-not-open）不算委托失效。
 */
import type { UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { fail, nameTag, object, OwnDelegateService, PROMPT_TIMEOUT_MS, type JsonObject, type Person, type PinnedPeer } from './node-delegate.ts';
import type { PrincipalService } from './principal.ts';

export interface DeputyPromptAsk {
  readonly session: string;
  readonly mode: 'queue' | 'steer';
  readonly text: string;
  readonly requestId: string;
}

export class OwnerDeputyService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'ownerDeputy', {
      scope: Object.freeze(['session.owner-deputy']),
      days: 365,
      pairName: '工作台市场：帮我盯替你加轮数',
      titlePrefix: 'Market owner deputy',
      code: 'owner_deputy',
      blocked: 'owner-deputy',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试',
      notFoundText: '没有登记这个节点',
    });
  }

  protected notOwner(): UserFailure {
    return fail(403, 'owner_deputy_required', '只有市场属主本人能开通或使用代办加轮授权');
  }

  protected override lost(res: UserFailure): boolean {
    return super.lost(res) && res.code !== 'owner-deputy-not-open';
  }

  /** 按现状复核属主主体仍启用且仍持有属主授予 */
  private activeOwner(principal: string): boolean {
    const p = (this.ctx.get('principals') as PrincipalService).get(principal) as { kind?: string; status?: string } | null;
    return !!p && p.kind === 'person' && p.status === 'active' && this.isOwner(principal);
  }

  /** 这个节点对这位属主是否已配好代办发话授权（不取令牌）；不是属主时不答 */
  async ready(node: PinnedPeer, principal: string): Promise<boolean | undefined> {
    return this.activeOwner(principal) ? this.holds(node, principal) : undefined;
  }

  /** 以 owner 名义、经由 via（智能体登记）向本机 DSH 会话发送代办话术 */
  async prompt(node: PinnedPeer, owner: Person, via: Person, ask: DeputyPromptAsk): Promise<UserResult<JsonObject>> {
    const off = this.off();
    if (off) return off;
    if (!this.activeOwner(owner.principal)) return this.notOwner();
    const mine = await this.own(
      node,
      owner.principal,
      '这个节点还没开通「代办加轮」授权，或授权已失效，请属主在会话页开通后再试。',
      'owner_deputy_not_paired',
    );
    if ('ok' in mine) return mine;
    if (!this.activeOwner(owner.principal)) return this.notOwner();
    if (!this.current(node)) return this.nodeChanged();
    const speaker = { kind: 'owner', ...nameTag(owner), via: nameTag(via) };
    const done = await this.ask(
      node,
      mine.secret,
      'prompt',
      { id: ask.session, mode: ask.mode, text: ask.text, request_id: ask.requestId, speaker },
      PROMPT_TIMEOUT_MS,
    );
    if (!done.ok) return this.lost(done) ? mine.refuse() : done;
    return object(done.speaker) && done.speaker.kind === 'owner' && object(done.speaker.via)
      ? done
      : fail(502, 'owner_deputy_unconfirmed', '节点收下了这句，但没确认按代办属主送出。请先用 session_read 查看会话是否已收到。');
  }
}
