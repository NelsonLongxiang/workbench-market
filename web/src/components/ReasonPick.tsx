import { useState } from 'react';
import { Input } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { joinReason } from '../reasons';

/** 点了哪几个、补了哪一句：要在收起、换一组理由之后还留着的，由父组件收着，再从 initial 给回来 */
export type ReasonDraft = { readonly picks: readonly string[]; readonly note: string };

/** 写理由：现成的排成一排，点一下就算写好，再点去掉，可以点几个；要说别的才在下面补一句，不补也能交。
 *  label 写问的是什么。父组件只收拼好的整句（第二个参数是草稿）；换一件事时用 key 重新挂载。没有现成理由的就只有一格输入 */
export default function ReasonPick({ id, options, label, note = '补一句（可不填）', max = 500, initial, disabled = false, testId, onChange }: {
  /** 放在 antd 的 Form.Item 里时由它给：漏填时好滚到这里 */
  id?: string;
  options: readonly string[];
  label: string;
  note?: string;
  max?: number;
  initial?: Partial<ReasonDraft>;
  disabled?: boolean;
  testId?: string;
  onChange: (text: string, draft: ReasonDraft) => void;
}) {
  const [draft, setDraft] = useState<ReasonDraft>({ picks: initial?.picks ?? [], note: initial?.note ?? '' });
  const put = (d: ReasonDraft) => { setDraft(d); onChange(joinReason(options, d.picks, d.note, max), d); };
  const used = joinReason(options, draft.picks, '', max).length;
  return <div id={id} className="wm-reason" role="group" aria-label={label} data-testid="reason-pick">
    <span className="wm-reason-q">{label}</span>
    {options.length > 0 && <div className="wm-reason-tags">{options.map((o) => {
      const on = draft.picks.includes(o);
      return <button key={o} type="button" className="wm-pick" aria-pressed={on} disabled={disabled}
        onClick={() => put({ ...draft, picks: on ? draft.picks.filter((x) => x !== o) : [...draft.picks, o] })}>{on && <CheckOutlined aria-hidden />}{o}</button>;
    })}</div>}
    <Input.TextArea value={draft.note} readOnly={disabled} onChange={(e) => put({ ...draft, note: e.target.value })} maxLength={Math.max(0, max - (used ? used + 1 : 0))}
      autoSize={{ minRows: 1, maxRows: 5 }} placeholder={note} aria-label={`${label}：${note}`} data-testid={testId} />
  </div>;
}
