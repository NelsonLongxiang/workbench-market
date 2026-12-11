/**
 * 市场页确认节点决策卡（#1107 A 片）。市场凭单独配对的一份属主委托（team.read、decision.decide）把选择发给节点，带上是谁定的。
 *
 * 节点是卡的唯一真相：市场不改自己的卡表，定了没定等节点推回来。每次确认都现做：
 *   · 判人：启用的市场属主可以确认总工、观察者的卡；任何启用的人可以确认自己助理提的卡（#1107，属主 12-11 定）。发给节点之前再判一次；
 *   · 对卡：市场里这张还在等、版本就是页面上看到的那一版；节点此刻也只有这一张、内容逐项一致；
 *   · 只发「选一个选项」（how: choose）。撤回、答工单、观察者纠偏这些节点上同一把委托也能做的事，这里没有入口。
 * 没收到节点结果时不重发，让属主去节点上核对。
 */
import type { OwnerAction, UserFailure, UserResult } from 'market-a2a-user-sdk/sdk/user';
import { vaultHasCredential } from '../vault-api.ts';
import { confirmableHere, fromOwnAssistant, sameAsShown, teamKey, waitingDecisionCard, type DecidableCard } from './a2a-decision-cards.ts';
import { fail, NodeDelegateService, nodeFailure, object, type JsonObject, type PinnedPeer } from './node-delegate.ts';
import type { GrantService } from './grant.ts';
import type { PrincipalService } from './principal.ts';
import type { TeamService } from './team.ts';

// 决卡要节点上的团队编号和现卡内容，所以带上 team.read；顺序同节点的动作清单（配对回显按顺序核对）
const DECISION_SCOPE: readonly OwnerAction[] = Object.freeze(['team.read', 'decision.decide']);
export const DECISION_NOTE_MAX = 2000;

export type CardRef = { key_fingerprint: string; team: string; card_id: string; rev: number };

const notWaiting = () => fail(409, 'node_decision_not_waiting', '这张卡已经不在等了（可能已经定了），请刷新看看');
const changed = () => fail(409, 'node_decision_changed', '这张卡在节点上变过了，请刷新后重新看一遍再定');
const notPaired = () => fail(409, 'node_decision_not_paired', '这个节点还没有可用的决卡委托，请到节点上拍板');
// 没权限的人问不出卡在不在：别人的卡、不存在的卡、已经定了的卡都是这一句
const notYours = () => fail(403, 'node_decision_owner_required', '只有市场属主，或卡出自自己的助理时的本人，能在市场里确认；这张卡也可能已经定了，请刷新看看');
type Actor = { principal: string; display_name: string };

export class NodeDecisionService extends NodeDelegateService {
  private readonly deciding = new Set<string>();

  constructor(ctx: any) {
    super(ctx, 'nodeDecisions', {
      scope: DECISION_SCOPE,
      pairName: 'WorkBench Market decision cards',
      titlePrefix: 'Market node decisions',
      code: 'node_decision',
      blocked: 'node-decision',
      nodeChangedText: '节点绑定已变化，请刷新后重试',
      notFoundText: '没有这个配对请求',
    });
  }

  /** 这张卡此刻能不能由这个人当作「自己助理提的」来确认。页面放不放入口也问这里。助理标记开关关着时一律不能 */
  ownAssistant(principal: string, card: Parameters<typeof fromOwnAssistant>[1]): boolean {
    return (this.ctx.get('teams') as TeamService).assistantMarkEnabled() && fromOwnAssistant(principal, card);
  }

  /** 这个人此刻能不能确认这张卡。能就给出卡和代办人，不能就给出回给他的话 */
  private permit(principal: string, card: DecidableCard | null): { actor: Actor; card: DecidableCard } | UserFailure {
    const p = (this.ctx.get('principals') as PrincipalService).get(principal) as { kind?: string; status?: string; display_name?: string } | null;
    if (!p || p.kind !== 'person' || p.status !== 'active') return notYours();
    const own = card !== null && this.ownAssistant(principal, card);
    if (!own && !(this.ctx.get('grants') as GrantService).isOwner(principal)) return notYours();
    if (!card) return notWaiting();
    // 页面上本来就不给这些卡确认入口；直接提交的在这里拒，不去碰节点
    if (!own && !confirmableHere(card.proposer_kind)) return fail(409, 'node_decision_not_here', '这张卡不能在市场页确认，请到节点上处理');
    return { actor: { principal, display_name: p.display_name ?? '' }, card };
  }

  /** 这个节点配没配决卡委托（给页面决定放不放确认入口；不读密钥、不记凭据库读取） */
  async paired(peerRoot: string, keyFingerprint: string): Promise<boolean> {
    if (this.off()) return false;
    const node = this.pin({ peer_root: peerRoot, key_fingerprint: keyFingerprint });
    return !!node && vaultHasCredential(this.credentialTitle(node), node.key_fingerprint, { scope: JSON.stringify(this.spec.scope) });
  }

  async decide(principal: string, ref: CardRef, option: string, note: string): Promise<UserResult<JsonObject>> {
    const may = this.permit(principal, waitingDecisionCard(ref.key_fingerprint, ref.team, ref.card_id));
    if ('ok' in may) return may;
    const { card } = may;
    if (card.rev !== ref.rev) return changed();
    const index = card.options.indexOf(option);
    if (index < 0) return fail(400, 'node_decision_option_invalid', '选的不是这张卡的选项');
    const audit = <T extends UserResult<JsonObject>>(result: T): T => {
      console.log(JSON.stringify({ source: 'node-decisions', by: principal, team: card.team, card_id: card.card_id, option_index: index,
        status: result.ok ? 200 : result.status, ...(result.ok ? {} : { code: result.code }), at: new Date().toISOString() }));
      return result;
    };
    const key = JSON.stringify([card.key_fingerprint, card.team, card.card_id]);
    // 在第一次等待之前占住：同一张卡的并发提交只放一个出去
    if (this.deciding.has(key)) return audit(fail(409, 'node_decision_busy', '这张卡正在提交，请稍后刷新'));
    this.deciding.add(key);
    try {
      return audit(await this.send(principal, card, index, note));
    } finally { this.deciding.delete(key); }
  }

  /** 授权、卡、节点在等节点和凭据库的时候都可能变，发请求前按现状重判 */
  private recheck(principal: string, card: DecidableCard, node: PinnedPeer): { actor: Actor } | UserFailure {
    const may = this.permit(principal, waitingDecisionCard(card.key_fingerprint, card.team, card.card_id));
    if ('ok' in may) return may;
    if (may.card.rev !== card.rev) return changed();
    return this.current(node) ? { actor: may.actor } : this.nodeChanged();
  }

  private async send(principal: string, card: DecidableCard, index: number, note: string): Promise<UserResult<JsonObject>> {
    const off = this.off();
    if (off) return off;
    const node = this.pin({ peer_root: card.peer_root, key_fingerprint: card.key_fingerprint });
    if (!node || !await this.checkCard(node)) return this.nodeChanged();
    const stored = await this.storedDelegate(node);
    if (!stored) return notPaired();

    const before = this.recheck(principal, card, node);
    if ('ok' in before) return before;
    const listed = await this.clientFor(node, stored.delegate, before.actor).decisions();
    if (!listed.ok) return this.refusal(listed, stored.secret);
    const rows: unknown = (listed as unknown as JsonObject).decisions;
    if (!Array.isArray(rows)) return fail(502, 'node_decision_node_response', '节点返回了无效的决策卡清单');
    const hits = rows.filter((row): row is JsonObject => object(row) && row.id === card.card_id && typeof row.address === 'string' && teamKey(row.address) === card.team);
    if (hits.length !== 1) return notWaiting();
    const live = hits[0];
    if (typeof live.teamId !== 'string' || !sameAsShown(card, live)) return changed();

    const again = this.recheck(principal, card, node);
    if ('ok' in again) return again;
    const result = await this.clientFor(node, stored.delegate, again.actor).decide({
      id: card.card_id, teamId: live.teamId, how: 'choose', option: (live.options as string[])[index], note: note || undefined,
    });
    if (!result.ok) {
      if (result.status === 0) return fail(502, 'node_decision_unconfirmed', '没有收到节点的结果，请到节点上核对这张卡，不要直接重试');
      return this.refusal(result, stored.secret);
    }
    return { ok: true, state: 'decided', option: card.options[index] };
  }

  /** 节点的拒绝：它常以 200 带 ok:false 回；委托不认（401、403）不能原样回给浏览器当成市场没登录 */
  private refusal(result: UserFailure, secret: string): UserFailure {
    const safe = nodeFailure(result, secret);
    if (result.status === 401 || result.status === 403) return notPaired();
    if (result.code === 'needs-input') return fail(422, 'node_decision_needs_input', '节点要求补充内容：' + safe.error);
    if (result.code === 'stale') return notWaiting();
    if (result.status >= 200 && result.status < 400) return fail(409, 'node_decision_refused', '节点没有接受：' + safe.error);
    return fail(502, 'node_decision_node_response', '节点没能处理这次请求：' + safe.error);
  }
}
