/** 相对时间（PATTERNS.md §5：显示「3 小时前」，悬停看绝对时间）。服务端时间是 UTC 的 'YYYY-MM-DD HH:mm:ss'。 */
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { Tooltip, Typography } from 'antd';

dayjs.extend(relativeTime);

/** 纯日期（如截止日 2026-11-05）按本地日期；带时间但无时区的按 UTC（服务端 SQLite 时间）；带时区的照原样 */
export const parseServerTime = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s)
  ? dayjs(s)
  : dayjs(`${s.replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'}`));

/** 只要「3 分钟前」这几个字的 */
export const agoText = (at: number): string => dayjs(at).fromNow();

/** suffix：接在相对时间后面、同一个字样里的话（如「检测过」→「33 分钟前检测过」）；读不到时间时不接 */
export default function RelTime({ value, suffix }: { value?: string | null; suffix?: string }) {
  if (!value) return <Typography.Text type="secondary">-</Typography.Text>;
  const t = parseServerTime(value);
  if (!t.isValid()) return <Typography.Text type="secondary">{value}</Typography.Text>;
  return (
    <Tooltip title={t.format('YYYY-MM-DD HH:mm:ss')}>
      <Typography.Text type="secondary" className="wm-num wm-caption">{t.fromNow()}{suffix}</Typography.Text>
    </Tooltip>
  );
}
