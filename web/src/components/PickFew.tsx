import { Select } from 'antd';

export interface FewOption { readonly value: string; readonly label: string }

/** 从一串里挑：最可能要的先摆出来（first 在前），点一下就选上，不用先拉开一个下拉；摆不下的收在后面的下拉里。
 *  已经挑了的一直摆着。many：能挑几个，再点一下去掉；否则只留最后点的那个 */
export default function PickFew({ options, first = [], value, onChange, many = false, show = 6, label, rest, testId, disabled = false }: {
  options: readonly FewOption[];
  first?: readonly string[];
  value: readonly string[];
  onChange: (value: string[]) => void;
  many?: boolean;
  /** 最多摆几个；只多出一两个的也一起摆，不为它们另出下拉 */
  show?: number;
  label: string;
  /** 下拉上写的字：「别的台」 */
  rest: string;
  testId: string;
  disabled?: boolean;
}) {
  const at = (o: FewOption): number => { const i = first.indexOf(o.value); return i < 0 ? first.length : i; };
  const order = [...options].sort((a, b) => at(a) - at(b)); // 同名次的照原来的先后（sort 是稳定的）
  const front = order.length <= show + 2 ? order : order.slice(0, show);
  const out = order.filter((o) => front.includes(o) || value.includes(o.value)), left = order.filter((o) => !out.includes(o));
  const pick = (v: string) => onChange(!many ? [v] : value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <div className="wm-parts wm-mb-0" role="group" aria-label={label} data-testid={testId}>
      {out.map((o) => (
        <button key={o.value} type="button" className="wm-pick" aria-pressed={value.includes(o.value)} disabled={disabled} data-value={o.value} onClick={() => pick(o.value)}>{o.label}</button>
      ))}
      {left.length > 0 && <Select<string> className="wm-few-rest" value={null} placeholder={rest} disabled={disabled} showSearch optionFilterProp="label" popupMatchSelectWidth={280}
        options={left.map((o) => ({ value: o.value, label: o.label }))} onChange={(v) => { if (v) pick(v); }} data-testid={`${testId}-rest`} />}
    </div>
  );
}
