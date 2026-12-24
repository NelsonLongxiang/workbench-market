import { Badge, Tooltip, Typography } from 'antd';
import dayjs from 'dayjs';
import type { HealthStatus } from '../types';
import { cardHealthKey, type CardHealthKey } from '../bench-link-view';
import { parseServerTime } from './RelTime';

const map: Record<CardHealthKey, { badge: 'success' | 'error' | 'default' | 'warning'; text: string }> = {
  up: { badge: 'success', text: '在线' },
  down: { badge: 'error', text: '离线' },
  unknown: { badge: 'default', text: '未探测' },
  // #1086 地址是本站的数据视图台页面、还没对应到台：不判离线（悬停写下一步）
  pending: { badge: 'warning', text: '待对应' },
  // #1220 没开定期巡检：不标在线、离线，写上次什么时候测的、通不通（见 lastCheck）；「没有开定期巡检」在表格上面说一次，不逐行重复（属主 2026-12-24 的 OA 规范）
  unchecked: { badge: 'default', text: '没测过' },
};

/** 「3 天前测过，通」：有时刻、有结果的事实，不是现在在不在线的判断；没测过的写「没测过」 */
export function lastCheck(status: HealthStatus, checkedAt?: string | null): string {
  const at = checkedAt ? parseServerTime(checkedAt) : null;
  return at?.isValid() && (status === 'up' || status === 'down') ? `${at.fromNow()}测过，${status === 'up' ? '通' : '不通'}` : map.unchecked.text;
}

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
  /** 没开定期巡检（#1220）：写上次测的结果，不写在线、离线 */
  patrolOff?: boolean;
}) {
  const key = cardHealthKey(status, error, url, window.location.origin, patrolOff);
  const m = map[key] ?? map.unknown;
  const tip: string[] = [];
  if (checkedAt) tip.push(`${key === 'unchecked' ? '上次检测' : '检测于'} ${fmtCheckedAt(checkedAt)}`);
  if (key === 'up' && latency != null) tip.push(`延迟 ${latency} ms`);
  if (error) tip.push(`${key === 'unchecked' ? '上次原因' : '原因'}：${error}`);
  const node = (
    <span>
      {key === 'unchecked'
        ? <Badge status={status === 'down' && checkedAt ? 'warning' : 'default'} text={lastCheck(status, checkedAt)} />
        : <Badge status={m.badge} text={m.text} />}
      {key === 'up' && latency != null ? (
        <Typography.Text type="secondary" className="wm-num wm-caption wm-ml-2">
          {latency}ms
        </Typography.Text>
      ) : null}
    </span>
  );
  return tip.length ? <Tooltip title={tip.join(' · ')}>{node}</Tooltip> : node;
}
