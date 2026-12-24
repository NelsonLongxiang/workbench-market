import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Space, Typography } from 'antd';
import { ATTENTION_CHANGED, attentionChanged, getReportGovernanceInbox, decideReportGovernance } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import type { ReportGovernanceDecideParams } from './ReportGovernanceDecideDialog';

type ProposalSummary = {
  id: string;
  status: 'pending' | 'confirming';
  expires_at: number;
  snapshot_sha256: string;
};
type Proposal = ProposalSummary & ({
  op: 'bench-bind';
  frozen: {
    scope: { bench: string; dimension: string; area: string };
    args: { base: number; template_version: number; view_version: number; slots: Record<string, { view: string; block: number }> };
  };
} | {
  op: 'dimension-create';
  frozen: { scope: { area: string; dimension: string }; args: { title: string } };
} | {
  op: 'template-publish';
  frozen: { scope: { area: string; dimension: string }; args: { body_json: string; note: string };
    snapshot: { latest_version: number; kind: 'layout' | 'criteria'; body_sha256: string; criteria_sha256: string } };
} | {
  op: 'dimension-activate';
  frozen: { scope: { area: string; dimension: string }; snapshot: { active: { version: number } | null; target: { version: number }; review: { version: number } } };
});
const actionText = {
  'bench-bind': { confirm: '确认绑定', question: '确认更新该台的报告绑定？', done: '报告绑定已更新。' },
  'dimension-create': { confirm: '确认登记', question: '确认登记该报告维度？', done: '报告维度已登记。' },
  'dimension-activate': { confirm: '确认生效', question: '确认将生效指针移到这个模板版本？', done: '报告维度的生效版本已更新。' },
  'template-publish': { confirm: '确认发版', question: '确认发布这个模板版本？', done: '报告模板已发布，生效版本保持原样。' },
};

export default function ReportGovernanceInbox() {
  const [rows, setRows] = useState<Proposal[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const { show: showDecide, close: closeDecide } = useDialog<ReportGovernanceDecideParams>('report-governance-decide');
  useEffect(() => () => closeDecide(), [closeDecide]);
  const load = useCallback(async (after = 0, signal?: AbortSignal) => {
    try {
      const r = await getReportGovernanceInbox(after, signal);
      // 没权限：正文不读也要收掉，不然浏览器一直当这条请求没结束
      if (r.status === 401 || r.status === 403) { await r.body?.cancel(); setRows([]); setNext(null); return; }
      if (!r.ok) throw Error('未能读取待确认的报告治理请求');
      const page = await r.json() as { proposals: Proposal[]; next: number | null };
      setRows(current => after ? [...current, ...page.proposals] : page.proposals);
      setNext(page.next);
    } catch (error) {
      if (!signal?.aborted) setMessage({ error: true, text: (error as Error).message });
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(0, controller.signal);
    // 「关注」重读的时候跟着重读：总结句和角标数了它，这里就得有它；读完才放开按钮
    const again = () => { void load(0, controller.signal).then(() => setBusy(null)); };
    window.addEventListener(ATTENTION_CHANGED, again);
    return () => { controller.abort(); window.removeEventListener(ATTENTION_CHANGED, again); };
  }, [load]);
  const act = async (row: Proposal, action: 'confirm' | 'reject') => {
    setBusy(row.id);
    setMessage(null);
    try {
      const r = await decideReportGovernance(row.id, action, row.snapshot_sha256);
      const result = await r.json();
      if (!r.ok) throw Error(result.message || result.error || '操作未完成');
      const labels: Record<string, string> = { pending: '正在对账，请稍后再查。', confirmed: actionText[row.op].done, rejected: '请求已驳回。', expired: '请求已过期。', conflict: '授权或冻结目标已变化，需要重新提案。' };
      setMessage({ error: result.status === 'conflict' || result.status === 'expired', text: labels[result.status] ?? '请求状态已更新。' });
    } catch (error) { setMessage({ error: true, text: (error as Error).message }); }
    finally { attentionChanged(); }
  };
  if (!rows.length && next === null && !message) return null;
  return <section aria-label="报告治理待确认">
    <Typography.Title level={4}>报告治理</Typography.Title>
    {message && <Alert type={message.error ? 'error' : 'info'} showIcon message={message.text} />}
    {rows.map(row => <Card key={row.id} title={(row.op === 'bench-bind' ? row.frozen.scope.bench : row.frozen.scope.area) + ' · ' + row.frozen.scope.dimension}>
      <Typography.Paragraph>{row.op === 'dimension-create' ? <>登记「{row.frozen.args.title}」维度，尚无生效模板</> :
        row.op === 'template-publish' ? <>从第 {row.frozen.snapshot.latest_version} 版发布{row.frozen.snapshot.kind === 'criteria' ? '判据' : '版式'}更新，生效指针保持原样</> :
        row.op === 'dimension-activate' ? <>当前生效：{row.frozen.snapshot.active ? '第 ' + row.frozen.snapshot.active.version + ' 版' : '无'} · 目标第 {row.frozen.snapshot.target.version} 版 · 复核来自第 {row.frozen.snapshot.review.version} 版</> :
        <>绑定基版 {row.frozen.args.base} · 模板第 {row.frozen.args.template_version} 版 · 视图第 {row.frozen.args.view_version} 版</>}</Typography.Paragraph>
      <Typography.Text type="secondary">{row.id} · {row.status === 'confirming' ? '确认中' : '待确认'} · 截止 {new Date(row.expires_at).toLocaleString()}</Typography.Text>
      {row.op === 'bench-bind' && <ul>{Object.entries(row.frozen.args.slots).map(([name, slot]) => <li key={name}>{name} → {slot.view} 第 {slot.block + 1} 个块</li>)}</ul>}
      <details><summary>查看冻结详情与摘要</summary><pre className="wm-prewrap wm-wrap-any">{JSON.stringify(row.frozen, null, 2)}</pre><Typography.Text copyable className="wm-break">{row.snapshot_sha256}</Typography.Text></details>
      <Space>
        {row.status === 'pending' ? (
          <Button
            type="primary"
            loading={busy === row.id}
            disabled={busy !== null}
            data-testid="report-gov-confirm-open"
            onClick={() => {
              const scope = (row.op === 'bench-bind' ? row.frozen.scope.bench : row.frozen.scope.area) + ' · ' + row.frozen.scope.dimension;
              showDecide({
                proposalKey: `${row.id}:confirm`,
                title: actionText[row.op].question,
                okText: actionText[row.op].confirm,
                summary: `${scope}（${row.id}）`,
                onConfirm: () => act(row, 'confirm'),
              });
            }}
          >{actionText[row.op].confirm}</Button>
        ) : <Button loading={busy === row.id} disabled={busy !== null} onClick={() => void act(row, 'confirm')}>查询提交结果</Button>}
        {row.status === 'pending' && (
          <Button
            disabled={busy !== null}
            data-testid="report-gov-reject-open"
            onClick={() => {
              const scope = (row.op === 'bench-bind' ? row.frozen.scope.bench : row.frozen.scope.area) + ' · ' + row.frozen.scope.dimension;
              showDecide({
                proposalKey: `${row.id}:reject`,
                title: '驳回此请求？',
                okText: '驳回',
                danger: true,
                summary: `驳回后「${scope}」（${row.id}）将不会生效。`,
                onConfirm: () => act(row, 'reject'),
              });
            }}
          >驳回</Button>
        )}
      </Space>
    </Card>)}
    {next !== null && <Button onClick={() => void load(next)}>查看更多</Button>}
  </section>;
}
