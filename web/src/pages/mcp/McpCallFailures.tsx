/** MCP 网关页「调用记录」最上面一块：会话调工具没办成的，同一个会话、工具、原因归成一行，次数多的在前（GET /api/mcp/failures）。
 *  一天十几万次调用，翻最近一百条只看得到最近几秒，看不出谁一直卡在哪。 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Empty, Segmented, Space, Table, Typography } from 'antd';
import { apiFetch } from '../../admin-token';
import RelTime from '../../components/RelTime';
import { callErrorText, callLogHref } from '../../mcp-gateways-view';

interface Failure { session_name: string; tool: string; error: string; n: number; last_at: string }
interface Failures { hours: number; total: number; groups: Failure[] }
const SPANS = [{ value: 24, label: '近 24 小时' }, { value: 168, label: '近 7 天' }];
export const spanText = (hours: number) => SPANS.find((s) => s.value === hours)?.label ?? `近 ${hours} 小时`;

/** 页签上的次数和页签里的表用同一份数据，所以由页面取好再传进来 */
export function useCallFailures(active: boolean) {
  const [hours, setHours] = useState(24), [turn, setTurn] = useState(0);
  const [data, setData] = useState<Failures | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (!active) { setData(null); return; }
    let live = true;
    apiFetch(`/api/mcp/failures?hours=${hours}`)
      .then(async (r) => {
        const b = await r.json().catch(() => null);
        if (!r.ok || !b) throw new Error(b?.error ?? `HTTP ${r.status}`);
        if (live) { setData(b as Failures); setError(''); }
      })
      .catch((e) => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [active, hours, turn]);
  return { active, hours, setHours, data, error, again: () => setTurn((n) => n + 1) };
}

export default function McpCallFailures({ failures: f }: { failures: ReturnType<typeof useCallFailures> }) {
  const groups = f.data?.groups ?? [];
  return (
    <section data-testid="mcp-failures">
      <Space wrap className="wm-mb-3">
        <Typography.Title level={5} className="wm-m-0 wm-mb-0">没办成的调用</Typography.Title>
        <Segmented size="small" aria-label="看多久以内的" options={SPANS} value={f.hours} onChange={(v) => f.setHours(Number(v))} />
      </Space>
      <Typography.Paragraph type="secondary" className="wm-caption">
        同一个会话、同一个原因归成一行，次数多的在前。缺授权的到「权限申请」「台上的申请」里批；写法不对的，把原因转给用这个会话的人。
      </Typography.Paragraph>
      {f.error ? <Alert type="error" showIcon message={`没取到：${f.error}`} data-testid="mcp-failures-error" /> : (
        <Table<Failure> rowKey={(r) => JSON.stringify([r.session_name, r.tool, r.error])} size="small" dataSource={groups} loading={f.active && f.data?.hours !== f.hours}
          pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
          locale={{ emptyText: <Empty description={f.active ? `${spanText(f.hours)}的调用都办成了` : '需要管理员：输入口令，或用有管理员授予的站内账号登录'} /> }}
          columns={[
            { title: '原因', key: 'why', render: (_, r) => <>
              <Typography.Text className="wm-wrap-any">{callErrorText(r.error) || '没有写原因'}</Typography.Text>
              <br /><Typography.Text type="secondary" className="wm-mono wm-caption wm-wrap-any">{r.session_name} · {r.tool || '—'}</Typography.Text>
            </> },
            { title: '次数', dataIndex: 'n', width: 80, align: 'right', render: (n: number) => <span className="wm-num">{n.toLocaleString()}</span> },
            { title: '最近一次', dataIndex: 'last_at', width: 110, render: (at: string) => <RelTime value={at} /> },
            { title: '', key: 'see', width: 90, render: (_, r) => <Link className="wm-caption" to={callLogHref({ session: r.session_name, tool: r.tool, failed: true, error: r.error })}>看这几次</Link> },
          ]} />
      )}
      {groups.length >= 200 ? <Typography.Text type="secondary" className="wm-caption">只列次数最多的 200 行</Typography.Text> : null}
    </section>
  );
}
