/** 「聊天室」读写的几个接口（server/src/routes/rooms.ts）。是不是属主、说不说得进去，每次都由服务端判 */
import type { Waits } from './cordis-shell/conversation-datasource.ts';
import { deliverHeld, inChinese, insist, problem, ROOM, shutOut, unasked, type Put, type Sent } from './node-session.ts';
import type { Open, Row } from './room-says.ts';
import { call, notWoken, requestId, type SessionProblem, type SessionResult } from './seat-session.ts';

const ROOMS = '/api/node-sessions/rooms', SAYS = `${ROOMS}/says`;
/** 哪一间：哪台上的哪个队 */
export interface RoomKey { readonly node: string; readonly team: string }
/** 名单上的一位智能体。session：是哪个会话，还没报上来的没有；live：网络上听得到它 */
export interface Listed { readonly id: string; readonly name: string; readonly harness: string; readonly session?: string; readonly machine?: string; readonly joined: boolean; readonly live: boolean; readonly lead?: true }
export interface RoomRow { readonly team: string; readonly name: string; readonly chief: { readonly id: string; readonly name: string }; readonly members: readonly Listed[]; readonly asks: readonly { readonly id: string; readonly at: number }[]; readonly last?: Row }
/** 一台上的几间房。old：那台的版本还给不出名单 */
export interface RoomList { readonly rooms: readonly RoomRow[]; readonly old?: true }
/** 房里说过的。rev：记到第几回了；more：从哪一刻往前还有；reading：那几个会话还没读完；ledger 是 false：那台还给不出他们互相说的话 */
export interface RoomPage { readonly rev: number; readonly says: readonly (Row | { readonly id: string; readonly gone: true })[]; readonly asks: readonly Open[]; readonly more?: number; readonly reading?: true; readonly trouble?: string; readonly ledger?: false }
/** 没收到准信的（unsure）：可能送到了，也可能没有 */
export type Refused = SessionProblem & { readonly unsure?: true };

/** 房里的几种不行，服务端写好了给人看的那一句 */
const wrong = ({ status, body }: Sent, doing?: 'say'): SessionProblem => {
  const words = String(body?.code ?? '').startsWith('room_') ? inChinese(body) : undefined;
  return words ? { ok: false, text: words, unavailable: false } : notWoken({ action: 'steer' }, body, 'room') ?? problem(status, body, doing);
};
const lost = ({ status }: Sent): boolean => status === 0 || status === 502 || status === 504;

export async function getRooms(node: string, signal: AbortSignal): Promise<SessionResult<RoomList>> {
  const r = await call(`${ROOMS}?${new URLSearchParams({ node })}`, signal);
  return r.status === 200 && Array.isArray(r.body?.rooms) ? { ok: true, data: { rooms: r.body.rooms as RoomRow[], ...(r.body.old === true ? { old: true } : {}) } } : wrong(r);
}
/** since：那一回以后变过的；before：再往前翻的 */
export async function getSays({ node, team }: RoomKey, { since, before }: { readonly since?: number; readonly before?: number }, signal: AbortSignal): Promise<SessionResult<RoomPage>> {
  const query = new URLSearchParams({ node, team, ...(since ? { since: String(since) } : before ? { before: String(before) } : {}) }), r = await call(`${SAYS}?${query}`, signal), { body } = r;
  if (r.status !== 200 || !Array.isArray(body?.says) || !Array.isArray(body.asks)) return wrong(r);
  const trouble = body.trouble as { code?: string; error?: string } | undefined;
  return { ok: true, data: {
    rev: Number(body.rev) || 0, says: body.says as RoomPage['says'], asks: body.asks as Open[], ...(typeof body.more === 'number' ? { more: body.more } : {}), ...(body.reading === true ? { reading: true } : {}),
    ...(trouble ? { trouble: problem(409, trouble).text } : {}), ...(body.ledger === false ? { ledger: false } : {}),
  } };
}

/** 说给谁、说什么；re：回的是哪一次收尾；aside：单独聊的；id：这一句的编号，同一个编号只进一次 */
export interface Words { readonly to: string; readonly text: string; readonly re?: string; readonly aside?: true; readonly id: string }
/** said：记下的那一行 */
export type Told = { readonly ok: true; readonly said?: Row; readonly kept?: string } | Refused;
async function tell(key: RoomKey, body: object, signal: AbortSignal, waits?: Waits, last = false): Promise<Told> {
  const { r, asked } = await insist(() => call(SAYS, signal, { ...key, ...body }, last), signal, waits, lost);
  if (r.status === 200 && r.body?.ok === true) return { ok: true, ...(r.body.said ? { said: r.body.said as Row } : {}), ...(typeof r.body.kept === 'string' ? { kept: r.body.kept } : {}) };
  if (asked && r.body?.code === 'browser-asks') return { ok: false, text: `${unasked(waits!)}这句没有送过去，字还在。`, unavailable: false };
  return { ...wrong(r, 'say'), ...(lost(r) ? { unsure: true as const } : {}) };
}
export const sayIn = (key: RoomKey, { id, ...words }: Words, hand: object, signal: AbortSignal, waits?: Waits, last = false): Promise<Told> => tell(key, { action: 'say', ...words, request_id: id, ...hand }, signal, waits, last);
/** 他点了「再送一次」 */
export const sayAgain = (key: RoomKey, said: string, hand: object, signal: AbortSignal, waits?: Waits): Promise<Told> => tell(key, { action: 'again', said, request_id: requestId(), ...hand }, signal, waits);
/** 叫市场把还没送到的一句送进去（courier.ts）：只报编号，不说是他亲手点的。房里说的在这里，在「会话」页说的照旧。没问到是 null；登录过期、不是属主了是 undefined */
export async function deliverSaid(node: string, session: string, said: string, signal: AbortSignal): Promise<Put | null | undefined> {
  if (!session.startsWith(ROOM)) return deliverHeld(node, session, said, signal);
  const r = await call(SAYS, signal, { node, team: session.slice(ROOM.length), action: 'again', said, request_id: requestId() }), { body } = r;
  if (r.status !== 200 || body?.ok !== true) return shutOut(r) ? undefined : null;
  const trip = (body.said as Row | undefined)?.trip;
  return typeof body.kept === 'string' ? { put: 'kept', why: body.kept } : trip?.held === 'lost' ? { put: 'kept', why: trip.failed?.split(':')[1] ?? 'silent' } : { put: 'in' };
}
/** 撤回还没进去的一句。recalled 是 false：来不及了，它已经进去了 */
export async function takeBack(key: RoomKey, said: string, hand: object, signal: AbortSignal, waits?: Waits): Promise<{ readonly ok: true; readonly recalled: boolean } | SessionProblem> {
  const id = requestId(), { r, asked } = await insist(() => call(SAYS, signal, { ...key, action: 'recall', said, request_id: id, ...hand }), signal, waits, lost);
  if (r.status === 200 && r.body?.ok === true) return { ok: true, recalled: r.body.recalled === true };
  return asked && r.body?.code === 'browser-asks' ? { ok: false, text: `${unasked(waits!)}没有撤回。`, unavailable: false } : lost(r) ? { ok: false, text: '没问到，不知道撤没撤，再点一次。', unavailable: false } : wrong(r, 'say');
}

/** 那台没收，照记着的代号写成一句话：「window:draft」前面是哪一种，后面是为什么 */
export function whyNot(failed: string): string {
  const [code, why] = failed.split(':');
  return wrong({ status: 409, body: { code, ...(why ? { why } : {}) } }, 'say').text;
}
