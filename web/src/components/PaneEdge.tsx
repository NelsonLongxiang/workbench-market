/** 两块并排，右边那一块左边的那条边：按住拖，改它占多宽。记在并排的那一层上（name），换一个、关了再开都还是这么宽。done：放手了，此刻占多宽 */
import { useRef } from 'react';

export default function PaneEdge({ name, label, hold, done, 'data-testid': id }: { name: `--wm-${string}`; label: string; hold: () => void; done?: (share: string) => void; 'data-testid': string }) {
  const from = useRef<{ x: number; width: number; share?: string } | null>(null);
  const end = () => { const { share } = from.current ?? {}; from.current = null; if (share) done?.(share); };
  return <div className="wm-fp-edge" role="separator" aria-orientation="vertical" aria-label={label} title="按住左右拖，改宽窄" data-testid={id}
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, width: e.currentTarget.parentElement!.offsetWidth }; }}
    onPointerMove={(e) => {
      if (!from.current) return;
      const all = e.currentTarget.parentElement!.parentElement!, share = `${((from.current.width + from.current.x - e.clientX) / all.clientWidth) * 100}%`;
      hold();
      from.current.share = share;
      all.style.setProperty(name, share);
    }} onPointerUp={end} onLostPointerCapture={end} />;
}
