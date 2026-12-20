import { Badge, Tooltip, Typography } from 'antd';
import dayjs from 'dayjs';
import type { HealthStatus } from '../types';
import { cardHealthKey, type CardHealthKey } from '../bench-link-view';

const map: Record<CardHealthKey, { badge: 'success' | 'error' | 'default' | 'warning'; text: string }> = {
  up: { badge: 'success', text: '在线' },
  down: { badge: 'error', text: '离线' },
  unknown: { badge: 'default', text: '未探测' },
  // #1086 地址是本站的数据视图台页面、还没对应到台：不判离线（悬停写下一步）
  pending: { badge: 'warning', text: '待对应' },
  // #1220 周期巡检关闭时：不标在线/离线；说法是「巡检已关」（研究第 10 节，属主 12-20「按你建议」）
  unchecked: { badge: 'default', text: '巡检已关' },
};

/** SQLite datetime('now') 是 UTC，补 Z 转本地时区展示 */
export function fmtCheckedAt(s?: string): string {
  if (!s) return '';
  return dayjs(`${s.replace(' ', 'T')}Z`).format('MM-DD HH:mm:ss');
}

export default function StatusBadge({
  status,
  latency,
  error,
  checkedAt,
  url,
  patrolOff = false,
}: {
  status: HealthStatus;
  latency?: number | null;
  error?: string;
  checkedAt?: string;
  /** 卡片地址：是本站 /use/<台> 时显示「待对应」，不显示「离线」（#1086） */
  url?: string;
  /** 周期巡检是否已关闭（#1220）：关闭时显示「巡检已关」 */
  patrolOff?: boolean;
}) {
  const key = cardHealthKey(status, error, url, window.location.origin, patrolOff);
  const m = map[key] ?? map.unknown;
  const tip: string[] = [];
  if (key === 'unchecked') tip.push('定期巡检已关闭');
  if (checkedAt) tip.push(`${key === 'unchecked' ? '上次检测' : '检测于'} ${fmtCheckedAt(checkedAt)}`);
  if (key === 'up' && latency != null) tip.push(`延迟 ${latency} ms`);
  if (error) tip.push(`${key === 'unchecked' ? '上次原因' : '原因'}：${error}`);
  const node = (
    <span>
      <Badge status={m.badge} text={m.text} />
      {key === 'up' && latency != null ? (
        <Typography.Text type="secondary" className="wm-num wm-caption wm-ml-2">
          {latency}ms
        </Typography.Text>
      ) : null}
    </span>
  );
  return tip.length ? <Tooltip title={tip.join(' · ')}>{node}</Tooltip> : node;
}
