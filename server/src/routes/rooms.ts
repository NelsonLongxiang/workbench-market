/**
 * 聊天室（services/rooms.ts；只给市场属主）。
 *   GET  /api/node-sessions/rooms?node=<节点>                  这个节点上的几间房：谁在里面、负责人是谁、哪几件等着他、最后说的是哪一句。一个节点一个请求
 *   GET  /api/node-sessions/rooms/says?node&team&since|before  房里说过的，各到哪一步了，哪几件还等着他；since 只要那一回以后变过的，before 往前翻
 *   POST /api/node-sessions/rooms/says                         对房里的一位说一句（say；re 是答哪一件收尾，aside 是单独聊的），撤回还没进去的一句（recall），
 *                                                              没送到的再送一遍（again；市场的页面照 /api/node-sessions/held 里的编号自己来送，标着亲手点的是他点了「再送一次」）
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { HttpError } from '../errors.ts';
import { knownBrowser } from '../owner-browser.ts';
import { ownWords } from '../services/owner-voice.ts';
import type { RoomKey, RoomService } from '../services/rooms.ts';
import { bodyOf, browserOf, byHand, JUDGED_HERE, nodeOf, ownerRoute, page, requestOf, saidOf, str } from '../owner-page.ts';

const TEXT = /^\P{Cc}+$/u;
const roomOf = ({ node, team }: Record<string, unknown>): RoomKey => ({ node: nodeOf(node), team: str(team, 'team', TEXT, 200) });

export function registerRoomRoutes(app: HttpService, crossOriginDenied: (req: express.Request) => boolean): void {
  const rooms = () => svc<RoomService>('rooms'), route = ownerRoute(crossOriginDenied);

  app.get('/api/node-sessions/rooms', { action: 'node-session.room-list', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => rooms().list(person, nodeOf(req.query.node))));

  app.get('/api/node-sessions/rooms/says', { action: 'node-session.room-read', kind: 'read', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const room = roomOf(req.query), since = page(req.query.since, 'since', 0, Number.MAX_SAFE_INTEGER), before = page(req.query.before, 'before', 1, Number.MAX_SAFE_INTEGER);
    if (since !== undefined && before !== undefined) throw new HttpError(400, 'since 和 before 只能给一个', { code: 'since_invalid' });
    return rooms().says(person, room, { since, before }, knownBrowser(req, person));
  }));

  app.post('/api/node-sessions/rooms/says', { action: 'node-session.room-write', kind: 'write', statusNotVerdict: JUDGED_HERE }, route((req, person) => {
    const body = bodyOf(req), room = roomOf(body), { origin } = req.headers;
    if (body.action === 'recall') {
      const said = saidOf(body.said), requestId = requestOf(body.request_id);
      byHand(req, body, '撤回消息');
      return rooms().recall(person, room, said, requestId, browserOf(req, person));
    }
    if (body.action === 'again') {
      // 送的是他亲手说过的话：只认从市场页面上来的
      const said = saidOf(body.said), hand = !!ownWords(body, origin), own = ownWords({ ...body, own: true }, origin)!;
      return rooms().again(person, room, said, own, browserOf(req, person), hand);
    }
    if (body.action !== 'say') throw new HttpError(400, '未知操作', { code: 'room_action_invalid' });
    const { text, aside = false } = body, to = str(body.to, 'to', TEXT, 200), requestId = requestOf(body.request_id), re = body.re === undefined ? undefined : str(body.re, 're', /^end:\P{Cc}+$/u, 300);
    if (typeof text !== 'string' || !text.trim() || [...text].length > 8000) throw new HttpError(400, '要说的话须为 1 到 8000 字', { code: 'node_session_text_invalid' });
    if (typeof aside !== 'boolean') throw new HttpError(400, 'aside 只能是 true 或 false', { code: 'aside_invalid' });
    byHand(req, body, '在房里说话');
    return rooms().say(person, room, { to, text, re, aside, requestId }, ownWords(body, origin)!, browserOf(req, person));
  }));
}
