/**
 * 会话窗口变宽变窄（旁边打开、关掉一个文件，拖中间那条边），字重新折行；断掉的长话补全了，一下长出好几屏。不管哪样，眼前那句都跑了。
 * 变之前记着它离屏幕顶上多高，变完挪回去：看完文件、补完长话，还是刚才那一句、那个位置。
 *
 * 官方的消息列表自己也盯着大小（跟着最新那句的，变完贴到底）。这里每次变之前新建一个观察，同一帧里排在它后面，以这里为准，画出来之前就挪好了，看不出跳。
 */
export interface StayPut {
  /** 就要变了。连着变（拖着的时候、几段话前后脚补全）的认头一次记下的那个位置；中间又点了别处，照新点的那一句重记。
   *  asIs：不是他动的，是字自己变长了：眼前的一点不挪，他点过的那一处只露着半截也照旧露着半截 */
  readonly hold: (asIs?: boolean) => void;
  readonly dispose: () => void;
}

/** 变完多久算完：那以后再折行，是他自己在翻，不管 */
const LASTS = 500;
/** 一帧最多算这么久：几万字画出来能把页面卡上一两秒，切到别的标签页也没有帧，都不算过去了 */
const BEAT = 50;
/** 一段字里能认的一小块。整条回话可能有几屏长，认它的头没有用 */
const PIECES = 'p, li, pre, tr, summary, button, h1, h2, h3, h4, h5, h6';
/** 他自己动了，就不再按着 */
const HIS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

/** 按住的一块：变之前离屏幕顶上多高；over：离会话顶边多高，负的就是有一截在外头 */
interface Mark { readonly el: Element; readonly top: number; readonly over: number }

/**
 * clicked：刚点过的是哪里，露着一点就认它。不然认离顶上三分之一屏的那一条，眼前大半屏都在它后头：
 * 它的头看得见就认头；看不见（一条话比屏幕还长），认里头最上面看得见头的一小块，都没有就认它露着的样子。
 */
export function stayPut(container: HTMLElement, clicked: () => Element | null): StayPut {
  let held: { at: Element | null; marks: readonly Mark[]; left: number } | null = null, watch: ResizeObserver | null = null, beat = 0, beatAt = 0;
  /** 多记几块：最上面那一块正好是「后面还有约 N 字」这样换上来就没了的，照下一块认 */
  const still = () => held?.marks.find((mark) => mark.el.isConnected);
  const scroller = () => container.querySelector('[data-conversation-scroll]');
  const release = () => { held = null; watch?.disconnect(); watch = null; cancelAnimationFrame(beat); };
  const count = (now: number) => {
    if (!held || (held.left -= Math.min(now - beatAt, BEAT)) <= 0) return release();
    beatAt = now; beat = requestAnimationFrame(count);
  };
  const settle = () => {
    const box = scroller(), mark = still();
    if (!box || !mark) return release();
    // 按住的时候就有一截在顶上外头的（over），照旧露那么多；他点的那一处要挪到看得全。窗口矮了、原来那个高度已经在外头的，挪到边上看得见的地方
    const edge = box.getBoundingClientRect(), want = mark.over < 0 ? edge.top + mark.over : mark.top < edge.top ? edge.top + 8 : Math.max(edge.top, Math.min(mark.top, edge.bottom - 48));
    box.scrollTop += mark.el.getBoundingClientRect().top - want;
  };
  for (const type of HIS) container.addEventListener(type, release, { capture: true, passive: true });
  return {
    hold(asIs = false) {
      const box = scroller(), at = clicked();
      if (held && held.at === at && still()) { held.left = LASTS; return; }
      release();
      if (!box) return;
      const edge = box.getBoundingClientRect(), shows = (el: Element) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > edge.top && r.top < edge.bottom; }, headed = (el: Element) => shows(el) && el.getBoundingClientRect().top >= edge.top;
      const rows = [...box.querySelectorAll('[data-chat-node-key]')].filter(shows), row = rows.find((r) => r.getBoundingClientRect().bottom > edge.top + edge.height / 3) ?? rows.at(-1);
      const seen = [...(at?.isConnected && box.contains(at) && shows(at) ? [at] : []), ...(row ? [...(headed(row) ? [] : [...row.querySelectorAll(PIECES)].filter(headed).slice(0, 3)), row] : [])];
      if (!seen.length) return;
      held = { at, marks: seen.map((el) => { const { top } = el.getBoundingClientRect(); return { el, top, over: el === at && !asIs ? 0 : top - edge.top }; }), left: LASTS };
      // 从这一处一层层往上盯到滚动的那一格：装着正文的那几层，哪一层长高了、变宽了都知道
      watch = new ResizeObserver(settle);
      for (let el: Element | null = seen[0]; el && el !== box; el = el.parentElement) watch.observe(el);
      watch.observe(box);
      beatAt = performance.now(); beat = requestAnimationFrame(count);
    },
    dispose() {
      release();
      for (const type of HIS) container.removeEventListener(type, release, { capture: true });
    },
  };
}
