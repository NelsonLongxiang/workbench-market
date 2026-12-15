import { useLayoutEffect, useRef, useState } from 'react';
import { Modal, Typography } from 'antd';
import { submitReportTemplateReview } from '../api';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export interface ReportReviewSubmitParams {
  dimension: string;
  version: number;
  note: string;
  onSubmitted: () => void;
  onError: (message: string) => void;
}

function ReviewSubmitConfirmation({
  dimension,
  version,
  note,
  onSubmitted,
  onError,
  close,
}: ReportReviewSubmitParams & { close: () => void }) {
  const active = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const submit = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const r = await submitReportTemplateReview(dimension, version, note);
      const result = await r.json().catch(() => ({})) as { message?: string };
      if (!r.ok) throw Error(result.message || '无法提交复核。');
      if (!active.current) return;
      onSubmitted();
      close();
    } catch (error) {
      if (!active.current) return;
      onError((error as Error).message);
      close();
    }
  };

  return <Modal
    open
    title="确认已核对该版本的判据？"
    closable={false}
    maskClosable={false}
    keyboard={!busy}
    okText="确认提交"
    cancelText="取消"
    confirmLoading={busy}
    okButtonProps={{ 'data-testid': 'report-review-submit-confirm' }}
    cancelButtonProps={{ disabled: busy }}
    onCancel={() => { if (!pending.current) close(); }}
    onOk={() => void submit()}
  >
    <Typography.Paragraph className="wm-wrap-any">
      即将提交 {dimension} · 第 {version} 版的复核结论。
    </Typography.Paragraph>
    {note.trim() ? <Typography.Paragraph type="secondary" className="wm-wrap-any">
      复核说明：{note.trim()}
    </Typography.Paragraph> : null}
  </Modal>;
}

export default function ReportReviewSubmitDialog({ state, dialog }: {
  state: DialogState<ReportReviewSubmitParams>;
  dialog: RegisteredDialog<ReportReviewSubmitParams>;
}) {
  if (!state.open || !state.params) return null;
  return <ReviewSubmitConfirmation
    key={`${state.params.dimension}:${state.params.version}`}
    {...state.params}
    close={dialog.close}
  />;
}
