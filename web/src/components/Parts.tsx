/** 一次只看一块（属主 2026-12-24 的 OA 规范：不做无限长的页面）：一排写着数的按钮，点哪个下面显示哪个，不一段接一段往下堆。
 *  选的是哪块记在地址里（缺省 ?v=），刷新、后退都还在原处；默认那块不写。 */
import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

export interface Part { key: string; label: string; /** 有几条；不给就不写数 */ n?: number }

/** 地址里认不出的、没写的，落在 first（默认那块） */
export function usePart(parts: Part[], first: string, param = 'v'): [string, (key: string) => void] {
  const [params, setParams] = useSearchParams();
  const want = params.get(param);
  const go = useCallback((key: string) => setParams((old) => {
    const next = new URLSearchParams(old);
    if (key === first) next.delete(param); else next.set(param, key);
    return next;
  }, { replace: true }), [first, param, setParams]);
  return [parts.some((p) => p.key === want) ? want! : first, go];
}

export default function Parts({ parts, value, onChange, label, testId, disabled }: { parts: Part[]; value: string; onChange: (key: string) => void; label: string; testId: string; disabled?: boolean }) {
  return (
    <div className="wm-parts" role="group" aria-label={label} data-testid={testId}>
      {parts.map((p) => (
        <button key={p.key} type="button" className="wm-pick" aria-pressed={p.key === value} disabled={disabled} data-part={p.key} data-testid={`${testId}-${p.key}`} onClick={() => onChange(p.key)}>
          {p.label}{p.n === undefined ? '' : ` ${p.n}`}
        </button>
      ))}
    </div>
  );
}
