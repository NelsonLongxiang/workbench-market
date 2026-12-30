/**
 * 会话问过他、他还没答的几件：在后台跟着两边说的话往后看，看到哪了记在他自己的浏览器里（只有编号和时刻，没有原话）。
 * 认哪句是在问、几时算答过，判断都在 web/src/owner-asks.ts；这里只管几时去读、存在哪。
 * 头一次看一个会话，往前翻到他上次说话为止；以后只读多出来的几句。清单先摆好再开始，一次两个，别的电脑上的一次一个：那边的线路慢，还要留给他正开着的窗口。
 * 只在页面开着、看得见的时候读。关着的时候问的，下次打开接着上次那一件往后补，不会漏。
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { getSaid, getThose } from './node-session';
import { ASKS_KEY, asksText, due, LOOK_BACK, lostSeqs, newer, parseAsks, recall, watched, withAsks, type Watched, type Watching } from './owner-asks';
import { far, type Marks, type Row } from './sessions-view';
import { useRepeat } from './use-repeat';

/** 没读成的，过这么久再试 */
const AGAIN = 60_000;
/** 一次最多往前翻几页，一页一百件：别的电脑上的一页要两三秒 */
const PAGES = 15, PAGES_FAR = 5;

/** ready：清单上停在哪都看过第一遍了。begin：问清是谁了，接上上一页记着的（原话都在），没有就照浏览器里存的编号读回来 */
export function useAsks(rows: Row[], marks: Marks, ready: boolean) {
  /** 记着的以 all 为准；挂着的几件有变化，才换到画面上（shown） */
  const all = useRef<Watching>({}), who = useRef(''), later = useRef(new Map<string, number>()), latest = useRef(rows);
  latest.current = rows;
  const [shown, setShown] = useState<Watching>({});
  const stored = () => { try { return parseAsks(localStorage.getItem(ASKS_KEY), who.current); } catch { return {}; } };
  const begin = useCallback((login: string, kept: Watching = {}) => { who.current = login; setShown(all.current = { ...newer(stored(), kept), ...all.current }); }, []);
  const draw = useCallback(() => setShown(all.current), []);
  /** together：先记着，等这一遍的都有了再一起换到画面上 */
  const put = (key: string, w: Watched, together = false) => {
    const was = all.current[key];
    all.current = { ...all.current, [key]: w };
    // 别的标签页也在记，看得更靠后的照它的存
    try { if (who.current) localStorage.setItem(ASKS_KEY, asksText(who.current, newer(stored(), all.current))); } catch { /* 存不了就只在这一页里算数 */ }
    if (!together && ([was, w].some((x) => x && (x.lost || x.open.length || x.handled.length)) || latest.current.some((r) => r.key === key && r.asks))) draw();
  };
  /** 刚重置过：以前问的都不算了，马上收走；它的新记录从头看起 */
  const forget = useCallback((key: string) => { const { [key]: _, ...rest } = all.current; setShown(all.current = rest); }, []);
  const waits = ({ key }: Row): boolean => (later.current.get(key) ?? 0) > Date.now();
  /** 该看的看一遍，每个看一次。next 每次现挑：刚动过的先看，不排在后面等 */
  const pass = async (signal: AbortSignal, next: () => Row[], look: (r: Row) => Promise<Watched | null>, together = false) => {
    const taken = new Set<string>();
    let slow = false;
    const one = async () => {
      for (;;) {
        const r = signal.aborted ? undefined : next().find((x) => !taken.has(x.key) && !waits(x) && !(slow && far(x)));
        if (!r) return;
        taken.add(r.key);
        if (far(r)) slow = true;
        const w = await look(r);
        if (far(r)) slow = false;
        if (signal.aborted) return;
        if (w) put(r.key, w, together); else later.current.set(r.key, Date.now() + AGAIN);
      }
    };
    await Promise.all([one(), one()]);
    if (together && !signal.aborted) draw();
  };
  const lost = (r: Row): boolean => !!shown[r.key]?.lost && r.can.includes('read');
  useRepeat((signal) => pass(signal, () => latest.current.filter((r) => all.current[r.key]?.lost && r.can.includes('read')), async (r) => {
    const was = all.current[r.key], got = await getThose(r.node, r.id, signal, lostSeqs(was));
    return got.ok ? recall(was, got.data) : null;
  }, true), 1_000, rows.some(lost));
  useRepeat((signal) => pass(signal, () => latest.current.filter((r) => due(r, all.current[r.key])).sort((a, b) => b.at! - a.at!), async (r) => {
    const was = all.current[r.key], got = await getSaid(r.node, r.id, signal, { after: was && was.seq >= 0 ? was.seq : undefined, since: Date.now() - LOOK_BACK, most: far(r) ? PAGES_FAR : PAGES });
    return got.ok ? watched(was, r, got.data, Date.now()) : null;
  }), 2_000, ready && rows.length > 0);

  return {
    rows: useMemo(() => rows.map((r) => withAsks(r, shown[r.key], marks)), [rows, shown, marks]), begin, forget, all, shown, draw,
    /** 刷新以前挂着的，一件都还没读回来 */
    recalling: rows.some((r) => lost(r) && !waits(r) && !shown[r.key].open.length && !shown[r.key].handled.length),
  };
}
