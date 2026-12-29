/**
 * 给会话改名（DSH 自己的会话与别家 harness 的会话都走这一条）。
 *
 * 只认市场属主本人在页面上亲手点的，走他本人说话的那份委托（owner-voice.ts；开了 owner-hands.ts 就自动走那一份，不另配对）。
 * - 名字去换行、控制字符、方向控制字并去两头空格，空或超过 100 字在这里直接回 400 `name_invalid`；
 *   DSH 自己按 80 字节截断，回来以节点给的 `name` 为准，`shows: 'reopen'` 原样交回页面提示重开窗口。
 * - 别的电脑上开着的会话还要带上浏览器标识（browser）；一个 request_id 重复送只改一次。
 * - 审计只记谁、哪台、哪个会话、结果状态，绝不把会话新名字写进日志。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { HttpError } from '../errors.ts';
import { fail, PROMPT_TIMEOUT_MS, type Hand, type JsonObject } from './node-delegate.ts';
import type { NodeSessionService } from './node-sessions.ts';
import type { Browser, OwnerVoiceService } from './owner-voice.ts';

const clipName = (v: unknown, max: number): string => (typeof v === 'string' ? [...v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()].slice(0, max).join('') : '');

/** 会话新名字最长这么多字（按 Unicode 码点计，和 A2A-NET 一致） */
export const RENAME_NAME_MAX = 100;

/** 去掉换行、控制字符与方向控制字，再截两头空格；空或超 100 字直接 400 */
export function cleanRename(raw: unknown): string {
  if (typeof raw !== 'string') throw new HttpError(400, '会话名字须为 1 到 100 字', { code: 'name_invalid' });
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  if (!cleaned || [...cleaned].length > RENAME_NAME_MAX) {
    throw new HttpError(400, '会话名字须为 1 到 100 字', { code: 'name_invalid' });
  }
  return cleaned;
}

export class SessionRenameService extends Service {
  constructor(ctx: any) { super(ctx, 'sessionRename'); }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }

  /** 人、节点、他本人那份委托都过了才去办；办完再按现状核一遍，才把结果交出去 */
  private async byHand(person: string, node: string, lost: string, run: (hand: Hand) => Promise<UserResult<JsonObject>>): Promise<UserResult<JsonObject>> {
    const at = await this.sessions.reach(() => this.sessions.permit(person), node);
    if ('ok' in at) return at;
    const hand = await (this.ctx.get('ownerVoice') as OwnerVoiceService).hand(at.peer, at.actor, lost);
    if (typeof hand !== 'function') return hand;
    const done = await run(hand);
    if (done.ok) return at.still() ?? done;
    // 旧版节点没有这个地址，答的是没有代号的 404/405
    return done.code === 'node-refused' && (done.status === 404 || done.status === 405)
      ? fail(409, 'session_rename_node_version', '那台的 A2A-NET 还没升级，还不能从这里改名')
      : done;
  }

  async rename(person: string, node: string, session: string, name: string, requestId: string, browser?: Browser): Promise<UserResult<JsonObject>> {
    const made = await this.byHand(person, node, '这台现在不认你本人的授权，没有改名。', async (hand) => {
      const got = await hand('rename', { id: session, name, request_id: requestId, ...(browser ? { browser } : {}) }, PROMPT_TIMEOUT_MS);
      if (!got.ok) return got;
      const stored = clipName(got.name, 200);
      if (!stored) return fail(502, 'node_session_node_response', '节点收下了，没说清改成了什么名字。刷新清单看一眼');
      return {
        ok: true,
        id: session,
        name: stored,
        shows: got.shows === 'reopen' ? 'reopen' : 'now',
        ...(got.replayed === true ? { replayed: true } : {}),
      };
    });
    return this.sessions.audit(person, node, 'rename', session, made, true);
  }
}
