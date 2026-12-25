/** MCP 网关页「调用记录」下面一块：一条条的调用，新的在前（GET /api/mcp/calls）。一天十几万条，最近一百条只盖得住几秒，
 *  所以能按会话、工具找，能从某个时刻往前翻。条件写在网址里：刷新、后退、把地址发给别人都还在。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { Alert, Button, Checkbox, DatePicker, Empty, Select, Space, Table, Tag, Typography } from 'antd';
import { apiFetch } from '../../admin-token';
import { parseServerTime } from '../../components/RelTime';
import { SINCE } from '../../date-pick';
import { callAsked, CALLS_PAGE, callErrorText, callFrom, callLogHref, callQuery, callsUrl, type CallOrigin } from '../../mcp-gateways-view';

interface McpCall extends CallOrigin { id: number; at: string; session_name: string; method: string; tool: string; ok: number; error: string; duration_ms: number }

export default function McpCallLog({ active, sessions, tools, turn }: { active: boolean; sessions: { name: string; revoked_at: string }[]; tools: string[]; turn: number }) {
  const [params, setParams] = useSearchParams();
  const want = callQuery(params), first = callsUrl(want), any = callAsked(want);
  // full：这一次找满了一页；没找满又还有更早的，就是找了一阵还没找完
  const [got, setGot] = useState<{ rows: McpCall[]; next: string; full: boolean }>({ rows: [], next: '', full: true });
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), run = useRef(0);
  const load = useCallback((before = '') => {
    const mine = ++run.current; // 条件换了以后，前一次晚到的应答不算
    setBusy(true); setError('');
    apiFetch(before ? `${first}&before_id=${before}` : first).then(async (r) => {
      const b = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(b)) throw new Error(b?.error ?? `HTTP ${r.status}`);
      if (mine === run.current) setGot((old) => ({ rows: before ? [...old.rows, ...b] : b, next: r.headers.get('X-WM-Next-Before-Id') ?? '', full: b.length === CALLS_PAGE }));
    }).catch((e) => {
      if (mine !== run.current) return;
      setError((e as Error).message);
      if (!before) setGot({ rows: [], next: '', full: true }); // 旧的几行不是照现在的条件找的，不留着
    }).finally(() => { if (mine === run.current) setBusy(false); });
  }, [first]);
  useEffect(() => {
    if (active) load(); else setGot({ rows: [], next: '', full: true });
    return () => { run.current++; };
  }, [active, load, turn]);
  const put = (f: Record<string, string>) => setParams((old) => { const n = new URLSearchParams(old); for (const [k, v] of Object.entries(f)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const options = (names: string[], now: string) => [...new Set(now ? [now, ...names] : names)].sort().map((value) => ({ value, label: value }));
  const gone = new Set(sessions.filter((s) => s.revoked_at).map((s) => s.name));
  const only = (text: string, f: { session?: string; tool?: string }, on: boolean) => (on || !text ? <span className="wm-mono wm-wrap-any">{text || '—'}</span>
    : <Link className="wm-mono wm-wrap-any" to={callLogHref({ ...want, ...f })} title={`只看 ${text} 的`}>{text}</Link>);
  return (
    <section data-testid="mcp-call-log">
      <Typography.Title level={5} className={any ? 'wm-m-0' : 'wm-mt-6'}>一条条的调用</Typography.Title>
      <Space wrap className="wm-mb-3">
        <Select className="wm-w-240" showSearch allowClear aria-label="哪个会话" placeholder="全部会话" value={want.session || undefined} onChange={(v) => put({ session: v ?? '' })}
          options={options(sessions.map((s) => s.name), want.session).map((o) => (gone.has(o.value) ? { ...o, label: `${o.value}（已吊销）` } : o))} />
        <Select className="wm-w-240" showSearch allowClear aria-label="哪个工具" placeholder="全部工具" value={want.tool || undefined} onChange={(v) => put({ tool: v ?? '' })} options={options(tools, want.tool)} />
        <DatePicker {...SINCE} aria-label="从哪个时刻往前" placeholder="从现在往前" value={want.until ? dayjs(want.until) : null} onChange={(d) => put({ until: d ? d.toISOString() : '' })} disabledDate={(d) => d.isAfter(dayjs(), 'day')} />
        <Checkbox checked={want.failed} onChange={(e) => put(e.target.checked ? { failed: '1' } : { failed: '', error: '' })}>只看没办成的</Checkbox>
        {want.error ? <Tag closable className="wm-wrap-any" data-testid="mcp-call-reason" onClose={(e) => { e.preventDefault(); put({ error: '' }); }}>原因：{callErrorText(want.error)}</Tag> : null}
        {any ? <Link to={callLogHref({})} className="wm-tap" data-testid="mcp-call-clear">去掉条件</Link> : null}
      </Space>
      {error ? <Alert type="error" showIcon className="wm-mb-3" message={`没取到：${error}`} data-testid="mcp-call-error" action={<Button size="small" onClick={() => load(got.rows.length ? got.next : '')}>再试一次</Button>} /> : null}
      <Table<McpCall> rowKey="id" size="small" className="wm-table-narrow" dataSource={got.rows} loading={busy} pagination={false}
        locale={{ emptyText: <Empty description={!active ? '需要管理员：输入口令，或用有管理员授予的站内账号登录' : busy ? '正在找' : error ? '没取到' : got.next ? '找了一阵还没找到，接着往前找' : any ? '从头到尾找过了，没有对得上的' : '还没有调用记录'} /> }}
        columns={[
          { title: '时间', dataIndex: 'at', width: 130, render: (at: string) => <span className="wm-num" title={parseServerTime(at).format('YYYY-MM-DD HH:mm:ss')}>{parseServerTime(at).format('MM-DD HH:mm:ss')}</span> },
          { title: '会话', dataIndex: 'session_name', width: 190, render: (name: string) => only(name, { session: name }, name === want.session) },
          { title: '工具', key: 'tool', width: 200, render: (_, c) => (c.tool ? only(c.tool, { tool: c.tool }, c.tool === want.tool) : <Typography.Text type="secondary" className="wm-mono">{c.method}</Typography.Text>) },
          { title: '结果', key: 'ok', render: (_, c) => (c.ok ? <Tag color="success">成功</Tag> : <><Tag color="error">失败</Tag><Typography.Text type="secondary" className="wm-caption wm-wrap-any">{callErrorText(c.error)}</Typography.Text></>) },
          { title: '耗时', dataIndex: 'duration_ms', width: 90, align: 'right', render: (ms: number) => <span className="wm-num">{ms} ms</span> },
          { title: '从哪来', key: 'from', width: 190, render: (_, c) => <Typography.Text type="secondary" className="wm-caption wm-wrap-any">{callFrom(c)}</Typography.Text> },
        ]} />
      {got.rows.length || got.next ? <p className="wm-caption" data-testid="mcp-call-more">
        {got.next ? <Button size="small" loading={busy} onClick={() => load(got.next)}>{got.full ? `再往前 ${CALLS_PAGE} 条` : '接着往前找'}</Button> : <Typography.Text type="secondary">{any ? '从头到尾就这些' : '到头了'}</Typography.Text>}
      </p> : null}
    </section>
  );
}
