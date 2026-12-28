/**
 * 会话窗口变宽变窄（旁边打开、关掉一个文件，拖中间那条边），字重新折行，眼前那句就跑了。
 * 变之前记着它离屏幕顶上多高，折完挪回去：看完文件，还是刚才那一句、那个位置。
 *
 * 官方的消息列表自己也盯着宽窄（跟着最新那句的，折完贴到底）。这里每次变之前新建一个观察，同一帧里排在它后面，以这里为准，画出来之前就挪好了，看不出跳。
 */
export interface StayPut {
  /** 就要变了。连着变（拖着的时候）的认头一次记下的那个位置；中间又点了别处，照新点的那一句重记 */
  readonly hold: () => void;
  readonly dispose: () => void;
}

/** 变完多久算完：那以后再折行，是他自己在翻，不管 */
const LASTS = 500;
/** 一段字里能认的一小块。整条回话可能有几屏长，认它的头没有用 */
const PIECES = 'p, li, pre, tr, summary, button, h1, h2, h3, h4, h5, h6';

/** clicked：刚点过的是哪里，露着一点就认它；不然认最上面整个看得见的那一小块 */
export function stayPut(container: HTMLElement, clicked: () => Element | null): StayPut {
  let held: { at: Element | null; el: Element; top: number; until: number } | null = null, watch: ResizeObserver | null = null;
  const scroller = () => container.querySelector('[data-conversation-scroll]');
  const settle = () => {
    const box = scroller();
    if (!held || !box || !held.el.isConnected || performance.now() > held.until) { held = null; return; }
    // 窗口矮了、原来那个高度已经在外头的，挪到边上看得见的地方
    const edge = box.getBoundingClientRect(), want = Math.max(edge.top + 8, Math.min(held.top, edge.bottom - 48));
    box.scrollTop += held.el.getBoundingClientRect().top - want;
  };
  const release = () => { held = null; };
  for (const type of ['wheel', 'touchstart', 'keydown']) container.addEventListener(type, release, { capture: true, passive: true });
  return {
    hold() {
      const until = performance.now() + LASTS, box = scroller(), at = clicked();
      if (held && held.at === at && held.el.isConnected && performance.now() <= held.until) { held.until = until; return; }
      held = null;
      if (!box) return;
      const edge = box.getBoundingClientRect(), shows = (el: Element) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > edge.top && r.top < edge.bottom; };
      const row = [...box.querySelectorAll('[data-chat-node-key]')].find(shows);
      const el = at?.isConnected && box.contains(at) && shows(at) ? at : row && ([...row.querySelectorAll(PIECES)].find((one) => shows(one) && one.getBoundingClientRect().top >= edge.top) ?? row);
      if (!el) return;
      held = { at, el, top: el.getBoundingClientRect().top, until };
      watch?.disconnect();
      watch = new ResizeObserver(settle);
      watch.observe(box);
      for (const child of box.children) watch.observe(child);
    },
    dispose() {
      watch?.disconnect();
      for (const type of ['wheel', 'touchstart', 'keydown']) container.removeEventListener(type, release, { capture: true });
    },
  };
}
