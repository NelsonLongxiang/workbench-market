/**
 * 看各节点上会话的文件：会话工作目录里面的，只能看，不能改也不能删。单独一份委托（session.files），和看会话、他亲手办的几样各管各的，能单独吊销。
 *
 * - 只给市场属主本人，这份委托是谁配的就只认谁（node-delegate.ts 的 OwnDelegateService）。
 * - 哪些能看由节点定：出了工作目录的不给，名字像密钥、口令的只给名字。A2A-NET 0.8.30 起的节点才给得出这份委托。
 * - 现在只有配对：和换模型那份一起，他在那台的页面上一次点完。
 */
import type { UserFailure } from 'market-a2a-user-sdk/sdk/user';
import { fail, OwnDelegateService } from './node-delegate.ts';

export class SessionFilesService extends OwnDelegateService {
  constructor(ctx: any) {
    super(ctx, 'sessionFiles', {
      scope: Object.freeze(['session.files']), days: 365, pairName: '工作台市场：看会话文件夹里的文件，只能看', titlePrefix: 'Market session files',
      code: 'session_files', blocked: 'session-files',
      nodeChangedText: '这个节点连不上，或者登记变了，请稍后重试', notFoundText: '没有登记这个节点',
    });
  }

  protected notOwner(): UserFailure { return fail(403, 'session_files_owner_required', '只有市场属主本人能看会话的文件'); }
}
