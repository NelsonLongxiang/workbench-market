/** 市场页确认节点决策卡（#1107 A）：选一个选项、可补一句，再确认一次才发。能不能办由服务端现判。
 *  没发成的原样说原因；定成了就把入口收起来（节点把「已定」推回来之前，清单里还会短暂有这张卡）。 */
import { useEffect, useId, useRef, useState } from 'react';
import { App, Button, Input, Radio, Space, Typography } from 'antd';
import { postHostDecision } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import { HOST_CONFIRM_PATH, hostConfirmError, hostConfirmWarning, type HostConfirm, type HostDecision } from '../review-view';
import type { HostDecisionConfirmParams } from './HostDecisionConfirmDialog';

export default function HostDecisionConfirm({ decision, confirm, onDone }: { decision: HostDecision; confirm: HostConfirm; onDone: () => void }) {
  const { message } = App.useApp();
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const busyRef = useRef(false);
  const ownerId = useId();
  const { params, show: showConfirm, close: closeConfirm } = useDialog<HostDecisionConfirmParams>('host-decision-confirm');
  const paramsRef = useRef(params);
  paramsRef.current = params;
  useEffect(() => () => {
    if (paramsRef.current?.ownerId === ownerId) closeConfirm();
  }, [closeConfirm, ownerId]);

  const send = async (selectedChoice: string, rawNote: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const trimmedNote = rawNote.trim();
      const r = await postHostDecision(HOST_CONFIRM_PATH, { ...confirm, option: selectedChoice, ...(trimmedNote ? { note: trimmedNote } : {}) });
      if (r.status < 200 || r.status >= 300) throw Error(hostConfirmError(r.status, r.body));
      setDone(true);
      void message.success(`已确认：${selectedChoice}`);
      onDone();
    } catch (e) { void message.error(e instanceof Error ? e.message : '没办成'); }
    finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  if (done) return <Typography.Text type="secondary" data-testid="decision-host-done">已确认「{choice}」，等节点回报</Typography.Text>;
  return <div className="wm-decision-lines" data-testid="decision-host-confirm">
    <Radio.Group value={choice} onChange={(e) => setChoice(String(e.target.value))} optionType="button" data-testid="decision-host-options"
      options={decision.options.map((o) => ({ label: o === decision.recommended ? `${o}（建议）` : o, value: o }))} />
    <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} maxLength={2000} placeholder="补充说明（可不填）" value={note} onChange={(e) => setNote(e.target.value)} data-testid="decision-host-note" />
    <Space wrap size={8}>
      <Button
        type="primary"
        loading={busy}
        disabled={!choice || busy}
        data-testid="decision-host-submit"
        onClick={() => {
          if (!choice || busyRef.current) return;
          const selectedChoice = choice;
          const currentNote = note;
          showConfirm({
            ownerId,
            confirmKey: `${ownerId}:${confirm.card_id}:${confirm.rev}:${selectedChoice}`,
            choice: selectedChoice,
            warning: hostConfirmWarning(decision),
            onConfirm: () => send(selectedChoice, currentNote),
          });
        }}
      >在市场确认</Button>
    </Space>
  </div>;
}
