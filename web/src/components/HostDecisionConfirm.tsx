/** 市场页确认节点决策卡（#1107 A）：选一个选项、可补一句，再确认一次才发。能不能办由服务端现判。
 *  没发成的原样说原因；定成了就把入口收起来（节点把「已定」推回来之前，清单里还会短暂有这张卡）。 */
import { useState } from 'react';
import { App, Button, Input, Popconfirm, Radio, Space, Typography } from 'antd';
import { postHostDecision } from '../api';
import { HOST_CONFIRM_PATH, hostConfirmError, hostConfirmWarning, type HostConfirm, type HostDecision } from '../review-view';

export default function HostDecisionConfirm({ decision, confirm, onDone }: { decision: HostDecision; confirm: HostConfirm; onDone: () => void }) {
  const { message } = App.useApp();
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      const r = await postHostDecision(HOST_CONFIRM_PATH, { ...confirm, option: choice, ...(note.trim() ? { note: note.trim() } : {}) });
      if (r.status < 200 || r.status >= 300) throw Error(hostConfirmError(r.status, r.body));
      setDone(true);
      void message.success(`已确认：${choice}`);
      onDone();
    } catch (e) { void message.error(e instanceof Error ? e.message : '没办成'); }
    finally { setBusy(false); }
  };
  if (done) return <Typography.Text type="secondary" data-testid="decision-host-done">已确认「{choice}」，等节点回报</Typography.Text>;
  return <div className="wm-decision-lines" data-testid="decision-host-confirm">
    <Radio.Group value={choice} onChange={(e) => setChoice(String(e.target.value))} optionType="button" data-testid="decision-host-options"
      options={decision.options.map((o) => ({ label: o === decision.recommended ? `${o}（建议）` : o, value: o }))} />
    <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} maxLength={2000} placeholder="补充说明（可不填）" value={note} onChange={(e) => setNote(e.target.value)} data-testid="decision-host-note" />
    <Space wrap size={8}>
      <Popconfirm title={`确定选「${choice}」？`} description={hostConfirmWarning(decision)} okText="确认" cancelText="再想想" onConfirm={() => void send()} disabled={!choice || busy}>
        <Button type="primary" loading={busy} disabled={!choice} data-testid="decision-host-submit">在市场确认</Button>
      </Popconfirm>
    </Space>
  </div>;
}
