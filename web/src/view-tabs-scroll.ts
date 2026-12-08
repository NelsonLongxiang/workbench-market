/** 视图页签条（components/ViewTabs.tsx）为让当前页签看得见，该横向挪多少。纯函数，单测在 scripts/bench-page-unit.mjs。 */
export interface Span { readonly left: number; readonly right: number }

/**
 * 页签比条还宽时靠左（看得到开头）。这一支不能省：只按「哪边出界就往哪边挪」的话，挪完另一边又出界，
 * 每调一次在靠左和靠右之间翻一次，最后停在哪边看调了几次（#1443：窄屏上页签位置因此不固定）。
 */
export function revealDelta(strip: Span, tab: Span): number {
  if (tab.left < strip.left || tab.right - tab.left > strip.right - strip.left) return tab.left - strip.left;
  if (tab.right > strip.right) return tab.right - strip.right;
  return 0;
}
