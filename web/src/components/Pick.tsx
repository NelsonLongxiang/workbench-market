/** 点一下选上、再点取消的一样，两行：叫什么，在哪、什么意思。「开一个新会话」和全景的单子用同一个 */
import type { ReactNode } from 'react';
import { CheckOutlined } from '@ant-design/icons';

export default function Pick({ on, name, more, title, off = false, onPick, testId }: { on: boolean; name: ReactNode; more: string; title?: string; off?: boolean; onPick: () => void; testId: string }) {
  return <button type="button" className="wm-pick wm-pick-two" aria-pressed={on} title={title} disabled={off} onClick={onPick} data-testid={testId}>{on && <CheckOutlined />}<b>{name}</b><span>{more}</span></button>;
}
