import { useState } from 'react';
import { Modal, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

export type SopPublishParams = { title: string; slug: string; publish: (note: string) => Promise<void> };

export default function SopPublishDialog({ state, dialog }: { state: DialogState<SopPublishParams>; dialog: RegisteredDialog<SopPublishParams> }) {
  if (!state.open || !state.params) return null;
  return <PublishForm {...state.params} close={dialog.close} />;
}

function PublishForm({ title, publish, close }: SopPublishParams & { close: () => void }) {
  const [note, setNote] = useState('');
  return <Modal open title={`上架 ${title}`} okText="上架" cancelText="取消" onCancel={close}
    onOk={() => { close(); void publish(note); }}>
    <div className="wm-mt-2">
      <Typography.Paragraph type="secondary" className="wm-mb-2 wm-caption">
        上架以后市场里看得到，也能执行。
      </Typography.Paragraph>
      <Typography.Title level={5} className="wm-mb-1">发布说明（可不写）</Typography.Title>
      <input
        className="wm-input wm-w-full"
        placeholder="如：v2 增加通电自检步骤"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </div>
  </Modal>;
}
