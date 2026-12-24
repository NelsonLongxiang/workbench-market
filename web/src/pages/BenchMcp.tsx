/** 台的 MCP 管理页（/bench-mcp/<台标识>，#904）：AI 会话在这个台上的工具授予、申请、写法对不上的申请、留痕；能批的人在这里批准或驳回。
 *  一次只看一块（?v=）：有待批的先看待批的，没有就看当前生效的；生效的一行一个会话，能用的工具和谁给的展开看。
 *  入口：视图台页面右上角「管理」里的「MCP 授权」（入口说 can.mcp 才出）、MCP 网关页「台上的申请」。
 *  页面只消费接口：谁能看（GET mcp-grants 的门）、谁能批（应答里的 can.decide）、批得了批不了，都由服务端说；没成照服务端的说法提示，读不到不显示成「没有申请」。 */
import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from 'react';
import { useParams } from 'react-router-dom';
import { Alert, Button, Empty, Input, Modal, Skeleton, Table, Tag, Typography } from 'antd';
import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';
import { subscribeAdminToken } from '../admin-token';
import Parts, { usePart } from '../components/Parts';
import WmPage from '../components/WmPage';
import ReasonPick from '../components/ReasonPick';
import { paging } from '../paging';
import { REASONS } from '../reasons';
import { decideBenchMcp, getBenchMcp, type BenchMcpEffectiveGrant, type BenchMcpPage, type BenchMcpRequest, type BenchMcpTool } from '../api';
import { benchToolText } from '../bench-tool-names';
import { actorDisplay, asMcpPage, categoryText, decideProblem, effectiveGrantsOf, grantAccessKinds, grantSource, logActionText, mcpError, requestStatusDisplay, splitRequests, statusOf, timeText } from '../bench-mcp-view';

type Load = { phase: 'loading' } | { phase: 'ok'; data: BenchMcpPage } | { phase: 'error'; text: string };

const Tools = ({ list }: { list: BenchMcpTool[] }) => (
  <span className="wm-bm-tools">{list.map((t) => <Tag key={t.tool} color={t.category === 'read' ? 'processing' : 'warning'} data-testid="bench-mcp-tool" data-category={t.category}>{benchToolText(t.tool)} · {categoryText(t.category)}</Tag>)}</span>
);
const Actor = ({ raw, actors }: { raw: string; actors?: Record<string, string | null> }) => {
  const { label, raw: title } = actorDisplay(raw, actors);
  return <span title={title ?? undefined} data-testid="bench-mcp-actor" data-raw={title ?? undefined}>{label}</span>;
};

type DecideParams = { bench: string; req: BenchMcpRequest; approve: boolean; onDone: () => Promise<void> };

export function BenchMcpDecideDialog({ state, dialog }: { state: DialogState<DecideParams>; dialog: RegisteredDialog<DecideParams> }) {
  if (!state.open || !state.params) return null;
  const { bench, req, approve } = state.params;
  return <DecideDialog key={JSON.stringify([bench, req.id, approve])} {...state.params} onClose={dialog.close} />;
}

export default function BenchMcp() {
  const { bench = '' } = useParams();
  const [s, setS] = useState<Load>({ phase: 'loading' });
  const { show, close } = useDialog<DecideParams>('bench-mcp-decide');
  const reads = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const mine = ++reads.current;
    if (!quiet) setS({ phase: 'loading' });
    const r = await getBenchMcp(bench);
    if (mine !== reads.current) return; // 后发的那次才算
    const page = r.status === 200 ? asMcpPage(r.body) : null;
    setS(page ? { phase: 'ok', data: page } : { phase: 'error', text: r.status === 200 ? '读到的内容不完整，稍后再试' : mcpError(r.status, r.body) });
  }, [bench]);
  useEffect(() => { void load(); }, [load]);

  const refresh = useCallback(async () => { close(); await load(); }, [close, load]);
  const canDecide = s.phase === 'ok' && s.data.can.decide;
  useEffect(() => { if (!canDecide) close(); }, [canDecide, close]);
  useEffect(() => () => close(), [bench, close]);
  // 管理员身份比清单晚一步读到、口令换了：按新身份悄悄重读，页面不闪、点开的弹窗不收。重读后不能批了，上面那条会收
  useEffect(() => subscribeAdminToken(() => { void load(true); }), [load]);
  const refreshButton = <Button loading={s.phase === 'loading'} onClick={() => void refresh()} data-testid="bench-mcp-refresh">{s.phase === 'error' ? '重试' : '刷新'}</Button>;
  const data = s.phase === 'ok' ? s.data : null;
  const effective = data ? effectiveGrantsOf(data) : [];
  const { pending, done } = splitRequests(data?.requests ?? []);
  const parts = [
    { key: 'pending', label: '待批的申请', n: pending.length }, { key: 'effective', label: '当前生效', n: effective.length }, { key: 'done', label: '办过的申请', n: done.length },
    ...(data?.unmatched.length ? [{ key: 'unmatched', label: '写法对不上的', n: data.unmatched.length }] : []), { key: 'log', label: '留痕' },
  ];
  const [part, toPart] = usePart(parts, pending.length ? 'pending' : 'effective');
  if (s.phase === 'loading') return <WmPage title="台的 MCP 授权" extra={refreshButton}><Skeleton active /></WmPage>;
  if (s.phase === 'error') return <WmPage title="台的 MCP 授权" extra={refreshButton}><Alert type="error" showIcon message={s.text} data-testid="bench-mcp-error" /></WmPage>;
  const d = s.data;
  const actors = d.names?.actors;
  const reqCols = (withActions: boolean) => [
    { title: '编号', dataIndex: 'id', width: 70, render: (v: number) => `#${v}` },
    { title: '会话', dataIndex: 'session', width: 140, render: (v: string) => v || '（已删）' },
    { title: '工具', dataIndex: 'tool_kinds', render: (v: BenchMcpTool[]) => <Tools list={v ?? []} /> },
    { title: '理由', dataIndex: 'reason', render: (v: string) => <span className="wm-bm-wrap">{v}</span> },
    { title: '提出', dataIndex: 'created_at', width: 140, render: (v: number) => timeText(v) },
    { title: '状态', dataIndex: 'status', width: withActions ? 90 : 180, render: (_: string, r: BenchMcpRequest) => { const st = requestStatusDisplay(r); return <Tag color={st.color} data-testid="bench-mcp-status">{st.text}</Tag>; } },
    ...(withActions ? (d.can.decide ? [{
      title: '办理', key: 'act', width: 150, fixed: 'right' as const,
      render: (_: unknown, r: BenchMcpRequest) => (
        <span className="wm-bm-acts">
          <Button size="small" type="primary" onClick={() => show({ bench: d.bench.slug, req: r, approve: true, onDone: refresh })} data-testid="bench-mcp-approve">批准</Button>
          <Button size="small" danger onClick={() => show({ bench: d.bench.slug, req: r, approve: false, onDone: refresh })} data-testid="bench-mcp-reject">驳回</Button>
        </span>
      ),
    }] : []) : [
      { title: '谁定的', dataIndex: 'decided_by', width: 130, render: (v: string, r: BenchMcpRequest) => (r.status === 'expired' ? '到期' : <Actor raw={v} actors={actors} />) },
      { title: '定的时候写的', dataIndex: 'note', render: (v: string) => <span className="wm-bm-wrap" data-testid="bench-mcp-note">{v || '—'}</span> },
    ]),
  ];
  return (
    <WmPage title="台的 MCP 授权" detail={d.bench.title} extra={refreshButton} wide>
      <Typography.Paragraph type="secondary" className="wm-caption" data-testid="bench-mcp-bench">
        台：{d.bench.title}（标识 <Typography.Text code>{d.bench.slug}</Typography.Text>{d.bench.workbench_id !== null ? `，卡片 ${d.bench.workbench_id}` : ''}）。
        AI 会话经 MCP 申请在这个台上用工具；批准后立即生效，会话看得到结果和理由。{d.can.decide ? '' : '你能看、不能批（要有这个台的拍板授予）。'}
      </Typography.Paragraph>

      <Parts parts={parts} value={part} onChange={toPart} label="看哪一块" testId="bench-mcp-part" />
      {part === 'effective' ? <div data-testid="bench-mcp-grants">
        <Table<BenchMcpEffectiveGrant> rowKey="session_id" size="small" dataSource={effective} pagination={paging(effective.length)} scroll={{ x: true }} data-testid="bench-mcp-effective"
          locale={{ emptyText: <Empty description="这个台上当前没有生效的会话授权" /> }}
          onRow={(g) => ({ 'data-testid': 'bench-mcp-grant', 'data-session': g.session } as HTMLAttributes<HTMLElement>)}
          columns={[
            { title: '会话', dataIndex: 'session', width: 260, render: (v: string) => v || '（已删）' },
            {
              title: '能用的工具', key: 'kinds', width: 180,
              render: (_: unknown, g: BenchMcpEffectiveGrant) => {
                const k = grantAccessKinds(g.tools);
                return (
                  <span className="wm-bm-tools" data-testid="bench-mcp-effective-kinds">
                    {k.read ? <Tag color="processing">只读 {k.read}</Tag> : null}
                    {k.write ? <Tag color="warning">写 {k.write}</Tag> : null}
                  </span>
                );
              },
            },
            {
              title: '最近一次给的', key: 'last',
              render: (_: unknown, g: BenchMcpEffectiveGrant) => {
                const t = g.tools.reduce((a, b) => (b.granted_at > a.granted_at ? b : a), g.tools[0]!);
                return <span className="wm-caption" data-testid="bench-mcp-last">{grantSource(t.request_id, t.inherited)} · <Actor raw={t.granted_by} actors={actors} /> · {timeText(t.granted_at)}</span>;
              },
            },
          ]}
          expandable={{ expandedRowRender: (g: BenchMcpEffectiveGrant) => (
            <ul className="wm-bm-grant-tools">
              {g.tools.map((t) => (
                <li key={t.tool} data-testid="bench-mcp-grant-tool" data-tool={t.tool} data-category={t.category} data-source={t.inherited ? 'inherited' : t.request_id === null ? 'direct' : 'request'}>
                  <Tag color={t.category === 'read' ? 'processing' : 'warning'}>{benchToolText(t.tool)} · {categoryText(t.category)}</Tag>
                  <span className="wm-caption">{grantSource(t.request_id, t.inherited)} · <Actor raw={t.granted_by} actors={actors} /> · {timeText(t.granted_at)}</span>
                </li>
              ))}
            </ul>
          ) }} />
      </div> : null}

      {part === 'pending' ? <div data-testid="bench-mcp-pending">
        <Table<BenchMcpRequest> rowKey="id" size="small" columns={reqCols(true)} dataSource={pending} pagination={paging(pending.length)} scroll={{ x: true }}
          locale={{ emptyText: <Empty description="没有待批的申请" /> }} />
      </div> : null}

      {part === 'unmatched' ? (
        <div data-testid="bench-mcp-unmatched">
          <Typography.Paragraph type="secondary" className="wm-caption">申请里写的工具或台和这个台对不上，这里批不了，要对方照对的写法重新申请。</Typography.Paragraph>
          {d.unmatched.map((u) => (
            <Alert key={u.id} type="warning" showIcon className="wm-bm-gap"
              message={<>#{u.id} · 会话 {u.session || '（已删）'} · {statusOf(u.status).text} · {timeText(u.created_at)}</>}
              description={<><div>{u.why}</div><Tools list={u.tool_kinds ?? []} /></>} />
          ))}
        </div>
      ) : null}

      {part === 'done' ? <div data-testid="bench-mcp-done">
        <Table<BenchMcpRequest> rowKey="id" size="small" columns={reqCols(false)} dataSource={done} pagination={paging(done.length)} scroll={{ x: true }}
          locale={{ emptyText: <Empty description="还没有办过的申请" /> }} />
      </div> : null}

      {part === 'log' ? <><Typography.Paragraph type="secondary" className="wm-caption">最近 100 条。</Typography.Paragraph>
      <Table rowKey="id" size="small" dataSource={d.log} pagination={paging(d.log.length)} scroll={{ x: true }} data-testid="bench-mcp-log"
        columns={[
          { title: '时间', dataIndex: 'at', width: 140, render: (v: number) => timeText(v) },
          { title: '动作', dataIndex: 'action', width: 100, render: (v: string) => logActionText(v) },
          { title: '工具', dataIndex: 'tools', render: (v: string[]) => v.join('、') },
          { title: '谁', dataIndex: 'actor', width: 130, render: (v: string) => <Actor raw={v} actors={actors} /> },
          { title: '申请', dataIndex: 'request_id', width: 80, render: (v: number | null) => (v === null ? '—' : `#${v}`) },
          { title: '说明', dataIndex: 'note', render: (v: string) => <span className="wm-bm-wrap">{v || '—'}</span> },
        ]} /></> : null}

    </WmPage>
  );
}

/** 批准（可以留一句）或驳回（必须写理由）：没成照服务端说，保留对话框；用户可只读最新状态，不重发决定 */
function DecideDialog({ bench, req, approve, onClose, onDone }: { bench: string; req: BenchMcpRequest; approve: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const problem = decideProblem(approve, note);
  const send = async () => {
    setBusy(true);
    const r = await decideBenchMcp(bench, req.id, approve, note);
    setBusy(false);
    if (r.status === 200) { await onDone(); return; }
    setMsg(mcpError(r.status, r.body));
  };
  return (
    <Modal open title={`${approve ? '批准' : '驳回'}申请 #${req.id}`} onCancel={onClose} maskClosable={!busy}
      footer={[
        <Button key="c" onClick={onClose} disabled={busy}>取消</Button>,
        ...(msg ? [<Button key="refresh" onClick={() => void onDone()} disabled={busy} data-testid="bench-mcp-refresh-status">查看最新状态</Button>] : []),
        <Button key="ok" type="primary" danger={!approve} loading={busy} disabled={!!problem} title={problem || undefined} onClick={() => void send()} data-testid="bench-mcp-confirm">{approve ? '批准' : '驳回'}</Button>,
      ]}>
      <div className="wm-bm-dialog" data-testid="bench-mcp-dialog">
        <div>会话 {req.session || '（已删）'} 申请：<Tools list={req.tool_kinds ?? []} /></div>
        <div className="wm-caption">理由：{req.reason}</div>
        {approve
          ? <Input.TextArea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} showCount autoSize={{ minRows: 1, maxRows: 5 }} placeholder="可以留一句（可不填，会话看得到）" aria-label="说明" data-testid="bench-mcp-note-input" />
          : <ReasonPick options={REASONS.deny} label="驳回的理由，会话看得到" disabled={busy} onChange={setNote} testId="bench-mcp-note-input" />}
        {msg ? <Alert type="error" showIcon message={msg} data-testid="bench-mcp-dialog-msg" /> : null}
      </div>
    </Modal>
  );
}
