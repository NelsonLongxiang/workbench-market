import type { CSSProperties, ReactNode } from 'react';
import { siClaudecode, siDeepseek } from 'simple-icons';
import antigravity from '../assets/harnesses/antigravity.png';
import codex from '../assets/harnesses/codex.png';
import piWeb from '../assets/harnesses/pi-web.png';
import { HARNESS_ORDER, harnessText, type Row } from '../sessions-view';

/** 品牌图只取打包时确定的本地资源。名称一直可见，读屏只读一次。 */
function Mark({ source }: { source: string }) {
  const icon = source === 'dsh' ? siDeepseek : source === 'claude-code' ? siClaudecode : null;
  if (icon) return <svg aria-hidden="true" viewBox="0 0 24 24" fill={`#${icon.hex}`}><path d={icon.path} /></svg>;
  const image = source === 'antigravity' ? antigravity : source === 'codex' ? codex : source === 'pi-web' ? piWeb : null;
  return image && <img src={image} alt="" />;
}

export function HarnessLabel({ source }: { source: string }) {
  return <span className="wm-harness" data-harness={source}><Mark source={source} />{harnessText(source)}</span>;
}

/** 选中的几种来源，写在窄的一格里：一种是标志带名称，几种只摆标志，摆不下的写还有几种。全名在悬停和读屏里。 */
export function HarnessPicked({ sources }: { sources: readonly string[] }) {
  const names = sources.map(harnessText).join('、'), one = sources.length === 1;
  const shown = sources.filter((h) => HARNESS_ORDER.some((known) => known === h)).slice(0, sources.length > 3 ? 2 : 3), more = sources.length - shown.length;
  return <span className="wm-harness-picked" title={names} {...(one ? {} : { role: 'img', 'aria-label': names })}>
    {shown.map((h) => <span key={h} className="wm-harness" data-harness={h}><Mark source={h} /></span>)}
    {one ? <b>{names}</b> : more > 0 && <i>+{more}</i>}
  </span>;
}

/** 粗体的几个字大约多宽，按字号的倍数：汉字和全角标点算 1，别的都按最宽的数字算，宁可多算一点 */
const widthOf = (text: string): number => [...text].reduce((n, c) => n + (c > '\u2e7f' ? 1 : 0.65), 0);
/** 清单上自己占一行也放不下的，折成两行；125% 缩放时那一行放得下这么多 */
const LINE = 16;

/** 图标跨两行，标题和来源各占一行。长标题不挤占来源，节点只提供纯文本。words：停下的原因这些，粗体，写在机器前面；清单上放不下来源后面的，自己占一行（index.css 的 --wm-words）。skips：动手前不问他的，挂着「跳过权限」，不跟着后面的字截掉 */
export default function SessionOrigin({ row, heading, words, children, skips = false, windowTitle = false }: {
  row: Pick<Row, 'harness' | 'place' | 'where' | 'folder'>; heading: ReactNode; words?: string; children?: ReactNode; skips?: boolean; windowTitle?: boolean;
}) {
  const Tag = windowTitle ? 'div' : 'span', wide = words ? widthOf(words) : 0;
  return <Tag className="wm-session-identity" data-harness={row.harness}>
    <Mark source={row.harness} />
    {heading}
    <span className="wm-session-origin">
      <span className="wm-harness">{harnessText(row.harness)}</span>
      {skips && <b className="wm-ss-skips" title="它改文件、跑命令不停下来问你；它问的选择题还是等你答" data-testid="session-skips">跳过权限</b>}
      <span className="wm-ss-quiet" title={[row.place, row.folder].filter(Boolean).join(' · ')} style={{ '--wm-words': wide } as CSSProperties} data-long={wide > LINE || undefined} data-testid={windowTitle ? 'session-state' : undefined}>{words && <><b>{words}</b> · </>}{children ?? row.where}</span>
    </span>
  </Tag>;
}

/** 全景的待办、未读共用，名字过长时仍能辨认来源。 */
export function TalkWho({ row, sign }: { row: Row; sign?: ReactNode }) {
  return <span className="wm-talk-who wm-talk-session" title={`${row.name} · ${row.place}`}>
    <SessionOrigin row={row} heading={<span className="wm-talk-heading">{sign}<b>{row.name}</b></span>} />
  </span>;
}
