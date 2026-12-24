import { useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Space, Typography } from 'antd';
import { getReportReviewInvitation } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import type { ReportReviewSubmitParams } from './ReportReviewSubmitDialog';

type ReviewTarget = { dimension: string; template: { version: number; sha256: string; criteria_sha256: string; body: unknown; review?: unknown } };

export default function ReportReviewInvitation({ id }: { id: string }) {
  const [target, setTarget] = useState<ReviewTarget | null>(null);
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const { show: showSubmit, close: closeSubmit } = useDialog<ReportReviewSubmitParams>('report-review-submit');
  useEffect(() => () => closeSubmit(), [closeSubmit]);
  useEffect(() => {
    const controller = new AbortController();
    void getReportReviewInvitation(id, controller.signal).then(async r => {
      if (!r.ok) throw Error('此邀请已失效或不可查看。');
      setTarget(await r.json() as ReviewTarget);
    }).catch(() => { if (!controller.signal.aborted) setMessage('此邀请已失效或不可查看。'); });
    return () => controller.abort();
  }, [id]);
  const openConfirm = () => {
    if (!target) return;
    showSubmit({
      dimension: target.dimension,
      version: target.template.version,
      note,
      onSubmitted: () => {
        setDone(true);
        setMessage('复核已提交。');
      },
      onError: (err) => {
        setMessage(err);
      },
    });
  };
  return <Card title={target ? target.dimension + ' · 第 ' + target.template.version + ' 版' : '报告模板复核'}>
    {message && <Alert type={done ? 'success' : 'error'} showIcon message={message} />}
    {!target && !message && <Typography.Text>正在读取邀请…</Typography.Text>}
    {target && <Space direction="vertical" size="middle" className="wm-w-full">
      <Typography.Text copyable className="wm-break">正文摘要 {target.template.sha256}</Typography.Text>
      <Typography.Text copyable className="wm-break">判据摘要 {target.template.criteria_sha256}</Typography.Text>
      <details open><summary>模板正文</summary><pre className="wm-prewrap wm-wrap-any">{JSON.stringify(target.template.body, null, 2)}</pre></details>
      {target.template.review ? <Typography.Text>该版本已复核。</Typography.Text> : !done && <>
        <Input.TextArea aria-label="复核说明" value={note} onChange={event => setNote(event.target.value)} maxLength={200} placeholder="复核说明（可不填）" />
        <Button type="primary" data-testid="report-review-submit-open" onClick={openConfirm}>提交复核</Button>
      </>}
    </Space>}
  </Card>;
}
