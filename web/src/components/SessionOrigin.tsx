import type { ReactNode } from 'react';
import { siClaudecode, siDeepseek } from 'simple-icons';
import antigravity from '../assets/harnesses/antigravity.png';
import codex from '../assets/harnesses/codex.png';
import piWeb from '../assets/harnesses/pi-web.png';
import { harnessText, type Row } from '../sessions-view';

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

/** 图标跨两行，标题和来源各占一行。长标题不挤占来源，节点只提供纯文本。 */
export default function SessionOrigin({ row, heading, children, windowTitle = false }: {
  row: Pick<Row, 'harness' | 'place' | 'where' | 'folder'>; heading: ReactNode; children?: ReactNode; windowTitle?: boolean;
}) {
  const Tag = windowTitle ? 'div' : 'span';
  return <Tag className="wm-session-identity" data-harness={row.harness}>
    <Mark source={row.harness} />
    {heading}
    <span className="wm-session-origin">
      <span className="wm-harness">{harnessText(row.harness)}</span>
      <span className="wm-ss-quiet" title={[row.place, row.folder].filter(Boolean).join(' · ')} data-testid={windowTitle ? 'session-state' : undefined}>{children ?? row.where}</span>
    </span>
  </Tag>;
}

/** 全景的待办、未读共用，名字过长时仍能辨认来源。 */
export function TalkWho({ row, sign }: { row: Row; sign?: ReactNode }) {
  return <span className="wm-talk-who wm-talk-session" title={`${row.name} · ${row.place}`}>
    <SessionOrigin row={row} heading={<span className="wm-talk-heading">{sign}<b>{row.name}</b></span>} />
  </span>;
}
