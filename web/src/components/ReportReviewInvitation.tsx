import { useEffect, useState } from 'react';
import { Alert, App, Button, Card, Input, Typography } from 'antd';
import { attentionChanged, getReportReviewInvitation } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import type { ReportReviewSubmitParams } from './ReportReviewSubmitDialog';

type ReviewTarget = { dimension: string; template: { version: number; sha256: string; criteria_sha256: string; body: unknown; review?: unknown } };

export default function ReportReviewInvitation({ id }: { id: string }) {
  const [target, setTarget] = useState<ReviewTarget | null>(null);
  const [note, setNote] = useState('');
  const { message } = App.useApp();
  const [failed, setFailed] = useState('');
  const [done, setDone] = useState(false);
  const { show: showSubmit, close: closeSubmit } = useDialog<ReportReviewSubmitParams>('report-review-submit');
  useEffect(() => () => closeSubmit(), [closeSubmit]);
  useEffect(() => {
    const controller = new AbortController();
    void getReportReviewInvitation(id, controller.signal).then(async r => {
      if (!r.ok) throw Error('此邀请已失效或不可查看。');
      setTarget(await r.json() as ReviewTarget);
    }).catch(() => { if (!controller.signal.aborted) setFailed('此邀请已失效或不可查看。'); });
    return () => controller.abort();
  }, [id]);
  const openConfirm = () => {
    if (!target) return;
    showSubmit({
      dimension: target.dimension,
      version: target.template.version,
      note,
      onSubmitted: () => {
        setDone(true); setFailed('');
        void message.success('复核已提交。');
        attentionChanged();
      },
      onError: setFailed,
    });
  };
  return <Card title={target ? target.dimension + ' · 第 ' + target.template.version + ' 版' : '报告模板复核'}>
    {failed && <Alert type="error" showIcon message={failed} />}
    {!target && !failed && <Typography.Text>正在读取邀请…</Typography.Text>}
    {target && <>
      <details open><summary>模板正文</summary><pre className="wm-prewrap wm-wrap-any">{JSON.stringify(target.template.body, null, 2)}</pre></details>
      <details><summary>核对是不是这一版：两串摘要</summary>
        <Typography.Paragraph copyable className="wm-break">正文摘要 {target.template.sha256}</Typography.Paragraph>
        <Typography.Paragraph copyable className="wm-break">判据摘要 {target.template.criteria_sha256}</Typography.Paragraph>
      </details>
      <div className="wm-act-foot">
        {target.template.review || done ? <Typography.Text>该版本已复核。</Typography.Text> : <>
          <Input.TextArea aria-label="复核说明" value={note} onChange={event => setNote(event.target.value)} maxLength={200} autoSize={{ minRows: 1, maxRows: 3 }} placeholder="复核说明（可不填）" />
          <Button type="primary" data-testid="report-review-submit-open" onClick={openConfirm}>提交复核</Button>
        </>}
      </div>
    </>}
  </Card>;
}
