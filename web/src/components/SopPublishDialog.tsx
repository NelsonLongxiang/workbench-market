import { useState } from 'react';
import { Modal, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export type SopPublishParams = { title: string; slug: string; publish: (note: string) => Promise<void> };

export default function SopPublishDialog({ state, dialog }: { state: DialogState<SopPublishParams>; dialog: RegisteredDialog<SopPublishParams> }) {
  if (!state.open || !state.params) return null;
  return <PublishForm {...state.params} close={dialog.close} />;
}

function PublishForm({ title, slug, publish, close }: SopPublishParams & { close: () => void }) {
  const [note, setNote] = useState('');
  return <Modal open title={`上架 ${title}`} okText="上架" cancelText="取消" onCancel={close}
    onOk={() => { close(); void publish(note); }}>
    <div className="wm-mt-2">
      <Typography.Paragraph type="secondary" className="wm-mb-2 wm-caption">
        上架后市场在册（{slug} 入册、Runner 可执行）；发布说明可选，会记入当前版本 changelog。
      </Typography.Paragraph>
      <Typography.Title level={5} className="wm-mb-1">发布说明（可选）</Typography.Title>
      <input
        className="wm-mono wm-input wm-w-full"
        placeholder="如：v2 增加通电自检步骤"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </div>
  </Modal>;
}
