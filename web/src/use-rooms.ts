/**
 * 「聊天室」页接上真的接口：手上的东西在 rooms-store.ts，换一页还留着，换了人就丢（web/src/api.ts 的 carry）。
 * 各台的清单半分钟一遍；正开着的那一间一秒看一次该不该读，几时该读由它自己定。页面藏起来就停。
 */
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { carry, getAuthMe } from './api';
import { onSent } from './courier';
import { getNodes, getSessions, ROOM, sessionChannel } from './node-session';
import { getRooms, getSays, sayAgain, sayIn, takeBack } from './rooms-api';
import { RoomsStore, type Draft, type RoomsNow } from './rooms-store';
import { requestId } from './seat-session';
import { useRepeat } from './use-repeat';

const KEPT = 'rooms';
function make(): RoomsStore {
  const store: RoomsStore = new RoomsStore({
    me: () => getAuthMe().then((m) => (m?.authenticated && m.principal ? { kind: 'person', id: m.principal, name: m.display_name || m.login || '' } : null)),
    nodes: getNodes, sessions: getSessions, rooms: getRooms, says: getSays, say: sayIn, again: sayAgain, recall: takeBack, id: requestId, live: () => carry.get(KEPT) === store,
    stop: ({ node, session, web }, signal) => sessionChannel(node, session, web).act({ action: 'stop' }, signal),
  });
  carry.set(KEPT, store);
  window.addEventListener('pagehide', () => store.flush());
  return store;
}

/** pick：从读到的几间里挑出要看的那一间 */
export function useRooms(pick: (now: RoomsNow) => string): { readonly store: RoomsStore; readonly now: RoomsNow; readonly open: string } {
  const [store] = useState(() => carry.get<RoomsStore>(KEPT) ?? make()), now = useSyncExternalStore(store.subscribe, store.get), open = pick(now);
  useEffect(() => store.enter(), [store]);
  useLayoutEffect(() => { store.pick(open); }, [store, open]);
  useEffect(() => onSent((node, session) => { if (session.startsWith(ROOM)) store.sent(node, session.slice(ROOM.length)); }), [store]);
  useRepeat((signal) => store.readAll(signal), 30_000);
  useRepeat((signal) => store.homes(signal), 2_000);
  useRepeat((signal) => store.follow(signal), 1_000);
  useEffect(() => { void store.follow(new AbortController().signal); }, [store, open]);
  return { store, now, open };
}
/** 哪个框里写着什么：只有那个框跟着重画 */
export const useDraft = (store: RoomsStore, id: string): Draft => useSyncExternalStore(store.subscribe, () => store.draft(id));
