/**
 * 给会话改名（server/src/routes/node-sessions.ts 的 POST /api/node-sessions/rename）。
 * 只有行上 can 含 rename 时页面才显示入口；回来以节点给的 name 为准，shows 为 'reopen' 时提示去重开那边的窗口。
 * 没收到答复时拿同一个 request_id 重试，避免重复改名；别的电脑上首次改名若弹出「允许」框，照 waits 轮询直到通过或取消。
 */
import type { Waits } from './cordis-shell/conversation-datasource.ts';
import { denied, inChinese, insist, unasked, type Sent } from './node-session.ts';
import { call, requestId, type SessionResult } from './seat-session.ts';
import { unsure } from './session-open.ts';

const RENAME = '/api/node-sessions/rename';

/** 会话新名字最长这么多字（按 Unicode 码点计，和服务端、A2A-NET 一致） */
export const RENAME_NAME_MAX = 100;

/** 去掉换行、控制字符与方向控制字并去两头空格 */
export const cleanRenameInput = (raw: string): string => raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();

export interface Renamed {
  readonly id: string;
  readonly name: string;
  readonly shows: 'now' | 'reopen';
  readonly replayed?: boolean;
}

const WINDOW_WHY = new Map([
  ['off', '那台电脑上没开「替你打字」，没有改名。'],
  ['window', '它不在能代打的窗口里，去它自己的窗口里改名。'],
  ['exited', '它已经结束了，没有改名。'],
  ['dialog', '那个窗口里弹着一道题或者一个框，要先去那边点。没有改名。'],
  ['draft', '那个窗口里有你打了一半没发的字，先去发掉或删掉。没有改名。'],
  ['view', '那个窗口停在别的画面，看不到输入框。没有改名。'],
  ['closed', '那个会话已经不在它的窗口里了，没有改名。'],
  ['access', '那台 Mac 的「终端」现在不收字，屏幕上可能有个框在等你点，没有改名。'],
  ['unsent', '看不出它收下了，去那个窗口看一眼。'],
]);

const NOT_LIVE_WHY = new Map([
  ['memory', '那台现在内存不够，没叫醒它，没有改名。'],
  ['excluded', '这个会话被那台排除了，没有改名。'],
  ['loading', '它正在加载，过一会儿再试。'],
  ['reset', '它正在重置，过一会儿再试。'],
  ['failed', '没叫醒它，没有改名，原因记在那台的日志里。'],
]);

const REFUSED = new Map([
  ['name_invalid', '名字须为 1 到 100 字，不能为空。'],
  ['name', '名字须为 1 到 100 字，不能为空。'],
  ['unknown-session', '节点上找不到这个会话了，没有改名。'],
  ['archived', '它已经归档了，不能改名。'],
  ['not-joined', '它没接进网络，要到那台的 DSH 里改名。'],
  ['older', '那台电脑上的程序还是旧的，换成新的才能从这里改名。'],
  ['rename-unconfirmed', '已经发过去改名，但还没看到那边换过来。刷新清单看一眼。'],
  ['request-id-conflict', '上一次改名请求还没结束，请再试一次。'],
  ['ambiguous-session', '有两台电脑都报了这个会话，分不清是哪一个，暂时改不了名。'],
  ['browser-refused', '这个浏览器在那台电脑上被点了「不允许」，没有改名。十分钟后可以再试一次。'],
]);

const problemOf = ({ status, body }: Sent): SessionResult<never> => {
  const no = denied(body);
  if (no) return no;
  const code = String(body?.code ?? body?.error ?? '');
  if (code === 'window') return { ok: false, unavailable: false, text: WINDOW_WHY.get(String(body?.why ?? '')) ?? '没有改进它的窗口，去那边看一眼。' };
  if (code === 'not-live') return { ok: false, unavailable: false, text: NOT_LIVE_WHY.get(String(body?.why ?? '')) ?? '没叫醒它，没有改名，过一会儿再试。' };
  if (code === 'browser-asks') return { ok: false, unavailable: false, text: `第一次从这个浏览器操作它，没有改名。去那台电脑的屏幕上点「允许」（短码 ${String(body?.confirm ?? '看那边的框')}），再试一次。` };
  if (REFUSED.has(code)) return { ok: false, unavailable: false, text: REFUSED.get(code)! };
  if (status === 0) return { ok: false, unavailable: false, text: '连不上市场，没有改名，稍后再试。' };
  return { ok: false, unavailable: false, text: inChinese(body) ?? '没有改名成功，稍后再试。' };
};

/** 给一个会话改名。同一动作共用一个 request_id，重试不会改两次；回来以节点给的 name 为准 */
export async function renameSession(
  node: string,
  session: string,
  name: string,
  hand: object,
  signal: AbortSignal,
  waits?: Waits,
): Promise<SessionResult<Renamed>> {
  const id = requestId();
  const { r, asked } = await insist(
    () => call(RENAME, signal, { node, session, name, ...hand, request_id: id }),
    signal,
    waits,
    unsure,
  );
  if (asked && r.body?.code === 'browser-asks') {
    return { ok: false, unavailable: false, text: `${unasked(waits!)}没有改名。` };
  }
  if (r.status === 200 && r.body?.ok === true && typeof r.body.name === 'string' && r.body.name.trim()) {
    return {
      ok: true,
      data: {
        id: typeof r.body.id === 'string' ? r.body.id : session,
        name: r.body.name,
        shows: r.body.shows === 'reopen' ? 'reopen' : 'now',
        ...(r.body.replayed === true ? { replayed: true } : {}),
      },
    };
  }
  if (unsure(r)) return { ok: false, unavailable: false, text: '没收到结果，不知道改没改成。刷新清单看一眼，没变再试一次。' };
  return problemOf(r);
}
