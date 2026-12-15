import { useState } from 'react';
import { Alert, Button, Input, Modal } from 'antd';
import type { ReportSubjectNameEntry } from '../api';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

type SubjectNameDraft = Pick<ReportSubjectNameEntry, 'subject' | 'display_name'>;

export interface ReportSubjectNamesParams {
  rows: SubjectNameDraft[];
  error: string;
  save: (names: Record<string, string | null>) => Promise<string | null>;
}

function SubjectNamesForm({ initial, close }: { initial: ReportSubjectNamesParams; close: () => void }) {
  const [rows, setRows] = useState(initial.rows);
  const [error, setError] = useState(initial.error);
  const [saving, setSaving] = useState(false);
  const change = (index: number, patch: Partial<SubjectNameDraft>) => {
    setRows((current) => current.map((row, i) => i === index ? { ...row, ...patch } : row));
  };
  const submit = async () => {
    if (saving) return;
    const names = Object.fromEntries(rows.filter((row) => row.subject.trim()).map((row) => [row.subject.trim(), row.display_name.trim() || null]));
    if (!Object.keys(names).length) { close(); return; }
    setSaving(true);
    try {
      const failure = await initial.save(names);
      if (failure) setError(failure);
    } finally { setSaving(false); }
  };
  return <Modal open title="对象显示名映射" onCancel={saving ? undefined : close} footer={null} closable={!saving} maskClosable={!saving}>
    <div data-testid="review-subject-names-modal">
      <p>报告自身没有对象名称时，清单和页眉按此映射显示中文名（不改冻结报告正文）。留空保存即清除映射。</p>
      {rows.map((row, i) => <div className="wm-review-column-row" key={i}>
        <Input aria-label="对象键" placeholder="种类:标识" value={row.subject} disabled={saving} onChange={e => change(i, { subject: e.target.value })} />
        <Input aria-label="中文显示名" placeholder="中文显示名（留空清除）" value={row.display_name} disabled={saving} onChange={e => change(i, { display_name: e.target.value })} />
      </div>)}
      <Button disabled={saving} onClick={() => setRows(current => [...current, { subject: '', display_name: '' }])} data-testid="review-subject-names-add">新增一条</Button>
      {error ? <Alert type="error" showIcon message={error} data-testid="review-subject-names-error" /> : null}
      <div className="wm-review-editor-actions">
        <Button disabled={saving} onClick={close}>取消</Button>
        <Button type="primary" loading={saving} disabled={saving} onClick={() => void submit()} data-testid="review-subject-names-save">保存映射</Button>
      </div>
    </div>
  </Modal>;
}

export default function ReportSubjectNamesDialog({ state, dialog }: { state: DialogState<ReportSubjectNamesParams>; dialog: RegisteredDialog<ReportSubjectNamesParams> }) {
  return state.open && state.params ? <SubjectNamesForm initial={state.params} close={dialog.close} /> : null;
}
