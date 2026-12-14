import { useEffect, useState } from 'react';
import { Alert, Button, Modal, Select, Space, Typography } from 'antd';
import { api, linkBenchCard } from '../api';
import { cardOptions, linkOutcome } from '../bench-link-view';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';
import type { BenchLinkParams } from './BenchLink';

export default function BenchLinkDialog({ state, dialog }: { state: DialogState<BenchLinkParams>; dialog: RegisteredDialog<BenchLinkParams> }) {
  if (!state.params) return null;
  return <BenchLinkModal key={state.params.opening} open={state.open} params={state.params} close={dialog.close} isCurrent={() => dialog.getSnapshot().params?.opening === state.params?.opening} />;
}

function BenchLinkModal({ open, params, close, isCurrent }: { open: boolean; params: BenchLinkParams; close: () => void; isCurrent: () => boolean }) {
  const { entry, onSaved } = params;
  const [cards, setCards] = useState<ReturnType<typeof cardOptions> | null>(null);
  const [pick, setPick] = useState(params.initialCard);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const cur = entry.bench.workbench_id;
  useEffect(() => {
    let active = true;
    void api.listWorkbenches().then((rows) => {
      if (active) setCards(cardOptions(rows));
    }).catch(() => {
      if (!active) return;
      setCards([]);
      setMsg('读不到卡片清单，稍后再试。');
    });
    return () => { active = false; };
  }, []);
  const send = async (wb: number | null) => {
    setBusy(true);
    const r = await linkBenchCard(entry.bench.slug, wb);
    const out = linkOutcome(r.status, r.body);
    setBusy(false);
    if (out.kind === 'error') { setMsg(out.text); return; }
    // An older request can finish after navigation, identity reset, or reopening.
    if (isCurrent()) {
      close();
      onSaved();
    }
  };
  return (
      <Modal open={open} title="对应卡片" onCancel={close} destroyOnClose maskClosable={!busy} data-testid="bench-link-dialog"
        footer={[
          cur !== null ? <Button key="unlink" danger disabled={busy} onClick={() => void send(null)} data-testid="bench-link-remove">去掉对应</Button> : null,
          <Button key="cancel" disabled={busy} onClick={close}>取消</Button>,
          <Button key="ok" type="primary" loading={busy} disabled={pick === null || pick === cur} onClick={() => void send(pick)} data-testid="bench-link-save">保存</Button>,
        ]}>
        <Space direction="vertical" className="wm-w-full">
          <Typography.Text data-testid="bench-link-current">{cur !== null ? `现在对应的卡片：${entry.bench.card_title || '（卡片没有名字）'}` : '还没对应卡片：主页上的卡片点进来打不开这个台。'}</Typography.Text>
          <Select className="wm-w-full" showSearch optionFilterProp="label" loading={cards === null} value={pick ?? undefined} placeholder="选一张卡片"
            options={cards ?? []} onChange={(v) => setPick(typeof v === 'number' ? v : null)} data-testid="bench-link-select" />
          <Typography.Text type="secondary">对应以后，从主页点这张卡片直接进到这个台；一张卡片只能对应一个台。只改对应关系，不改谁进得来。</Typography.Text>
          {msg ? <Alert type="warning" showIcon message={msg} data-testid="bench-link-msg" /> : null}
        </Space>
      </Modal>
  );
}
