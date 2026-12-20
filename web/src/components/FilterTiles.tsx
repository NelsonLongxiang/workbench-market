/** 汇总格（照 PM-OA 项目模板的 .filters，产品形态研究 S2）：一排格子，每格是带浅底的图标方块、墨色大数字、名称和一句提示。
 *  点一格就筛下面的清单；选中的格浅绿底、下边一道主色线。颜色只走令牌：状态色只作图标方块的浅底和同色图标，数字一律墨色。
 *  色调写在 data-tone 上（样式见 index.css 的 .wm-tile-sym），不用全站只管字色的 .wm-tone-*。
 *  件数读不到时由调用方传「—」之类的字，不显示成 0。 */
import type { ReactNode } from 'react';
import { RightOutlined } from '@ant-design/icons';

export type TileTone = 'warning' | 'info' | 'success' | 'danger' | 'neutral';

export interface Tile {
  key: string;
  icon: ReactNode;
  tone: TileTone;
  /** 件数；读不到时传说明字，不要传 0 */
  count: number | string;
  label: string;
  hint?: string;
}

export default function FilterTiles({ tiles, value, onChange, label, testid = 'tiles' }: {
  tiles: Tile[];
  value: string | null;
  onChange: (key: string) => void;
  /** 读屏用的组名 */
  label: string;
  testid?: string;
}) {
  return (
    <div className="wm-tiles-box wm-box" role="group" aria-label={label} data-testid={testid}>
      <div className="wm-tiles">
      {tiles.map((t) => (
        <button type="button" key={t.key} className="wm-tile" aria-pressed={value === t.key} data-tile={`${t.label} ${t.count}`}
          data-testid={`${testid}-${t.key}`} onClick={() => onChange(t.key)}>
          <span className="wm-tile-sym" data-tone={t.tone} aria-hidden>{t.icon}</span>
          <span className="wm-tile-text">
            <span className="wm-tile-metric"><b data-testid={`${testid}-${t.key}-n`}>{t.count}</b>{t.label}</span>
            {t.hint && <small>{t.hint}</small>}
          </span>
          <RightOutlined className="wm-tile-go" aria-hidden />
        </button>
      ))}
      </div>
    </div>
  );
}
