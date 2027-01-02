/**
 * 「聊天室」页接上真的接口：手上的东西在 rooms-store.ts，换一页还留着，换了人就丢（web/src/api.ts 的 carry）。
 * 有哪几间半分钟一遍；各台的会话清单和「会话」页同一份，读到了就交给它（hear）；正开着的那一间一秒看一次该不该读，几时该读由它自己定。页面藏起来就停。
 */
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { carry, getAuthMe } from './api';
import { onSent } from './courier';
import { ROOM } from './node-session';
import { getRooms, getSays, sayAgain, sayIn, takeBack } from './rooms-api';
import { RoomsStore, type Draft, type RoomsNow } from './rooms-store';
import { requestId } from './seat-session';
import type { SessionDesk } from './use-session-desk';
import { useRepeat } from './use-repeat';

const KEPT = 'rooms';
function make(): RoomsStore {
  const store: RoomsStore = new RoomsStore({
    me: () => getAuthMe().then((m) => (m?.authenticated && m.principal ? { kind: 'person', id: m.principal, name: m.display_name || m.login || '' } : null)),
    rooms: getRooms, says: getSays, say: sayIn, again: sayAgain, recall: takeBack, id: requestId, live: () => carry.get(KEPT) === store,
  });
  carry.set(KEPT, store);
  window.addEventListener('pagehide', () => store.flush());
  return store;
}

export function useRoomStore(): RoomsStore { const [store] = useState(() => carry.get<RoomsStore>(KEPT) ?? make()); return store; }
/** pick：从读到的几间里挑出要看的那一间 */
export function useRooms(store: RoomsStore, pick: (now: RoomsNow) => string): RoomsNow {
  const now = useSyncExternalStore(store.subscribe, store.get), open = pick(now);
  useEffect(() => store.enter(), [store]);
  useLayoutEffect(() => { store.pick(open); }, [store, open]);
  useEffect(() => onSent((node, session) => { if (session.startsWith(ROOM)) store.sent(node, session.slice(ROOM.length)); }), [store]);
  useRepeat((signal) => store.readAll(signal), 30_000);
  useRepeat(async () => store.homes(), 2_000);
  useRepeat((signal) => store.follow(signal), 1_000);
  useEffect(() => { void store.follow(new AbortController().signal); }, [store, open]);
  return now;
}
/** 框里写着什么：只有那个框跟着重画 */
export const useDraft = (store: RoomsStore, id: string): Draft => useSyncExternalStore(store.subscribe, () => store.draft(id));
/** 看着哪一位：打字的时候整页不跟着重画 */
export const usePicked = (store: RoomsStore, id: string): string | undefined => useSyncExternalStore(store.subscribe, () => store.draft(id).to);
/** 读到的清单交给它 */
export function useHeard(store: RoomsStore, { lists, rows, known, problem, again }: SessionDesk): void {
  useEffect(() => store.hear({ lists, rows, known, again, ...(problem ? { problem: problem.text, gone: !!problem.unavailable } : {}) }));
}
/** 正看着的那一位的会话：「哪台 哪个会话」 */
export const useSeat = (store: RoomsStore): string => useSyncExternalStore(store.subscribe, store.seat);
