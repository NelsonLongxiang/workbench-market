/** 会话的状态签：它自己此刻怎样，几个字、一种颜色（sessions-view.ts 的 badgeOf）；真在干活的，前面一个一亮一暗的点。
 *  有几件等他定的，另放一个橙色小标，不占签的位置。「会话」页的清单、窗口标题和全景的单子都用这两个。 */
import { toneOf, type Badge } from '../sessions-view';

const Sign = ({ text, tone, quiet }: Badge) => <span className="wm-state wm-ss-sign" data-tone={tone}>{tone === 'working' && !quiet && <i aria-hidden="true" />}{text}</span>;
export default Sign;

/** 「2 件等你定」；没有的不画 */
export const Count = ({ text }: { text: string }) => (text ? <span className="wm-state wm-ss-n" data-tone={toneOf('waiting')} data-testid="session-n">{text}</span> : null);
