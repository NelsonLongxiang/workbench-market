/**
 * 「开一个新会话」选到哪、第一句话写到哪，记在这个浏览器里：没开成、刷新、去看一眼别的会话，回来都还在。
 * 换了人登录不给看，退出登录时清掉（api.ts）。浏览器不让存，就只在这一次打开里算数。
 */
export const OPEN_KEY = 'wm.open';

/** spot、folder、role：上次选的是哪一处、哪个文件夹、哪个角色；asks：动手前问不问他，自己改过才有。
 *  sent：还没办完的那一次（不知道开没开成，或者开好了、第一句话还没说出去），用的编号、开的是什么、几时。再开同样的还用这个编号，那台给出的还是那一个，不会开出两个 */
export interface OpenDraft {
  words: string; spot?: string; folder?: string; role?: string; asks?: boolean;
  sent?: { id: string; key: string; at: number };
}
export interface DraftBook { get(): OpenDraft; /** 只改给了的几样；写着 undefined 的抹掉 */ set(next: Partial<OpenDraft>): OpenDraft }

const isText = (v: unknown): v is string => typeof v === 'string';
const EMPTY: OpenDraft = { words: '' };

function parse(raw: string | null, who: string): OpenDraft | null {
  const was = JSON.parse(raw ?? 'null');
  if (!was || was.who !== who || !isText(was.words)) return null;
  const { words, spot, folder, role, asks, sent } = was;
  return {
    words, ...(isText(spot) ? { spot } : {}), ...(isText(folder) ? { folder } : {}), ...(isText(role) ? { role } : {}), ...(typeof asks === 'boolean' ? { asks } : {}),
    ...(isText(sent?.id) && isText(sent.key) && Number.isFinite(sent.at) ? { sent: { id: sent.id, key: sent.key, at: sent.at } } : {}),
  };
}

/** 存不进浏览器的，先记在这里 */
const unsaved = new Map<string, OpenDraft>();
/** who 的那一份；还没问清是谁的（空着），只记在这一次打开里 */
export function openDraft(who: string): DraftBook {
  const get = (): OpenDraft => {
    const kept = unsaved.get(who);
    if (kept) return kept;
    try { return parse(localStorage.getItem(OPEN_KEY), who) ?? EMPTY; } catch { return EMPTY; }
  };
  return {
    get,
    set: (next) => {
      const now = { ...get(), ...next };
      try {
        if (!who) throw new Error('还不知道是谁');
        localStorage.setItem(OPEN_KEY, JSON.stringify({ who, ...now }));
        unsaved.delete(who);
      } catch { unsaved.set(who, now); }
      return now;
    },
  };
}
