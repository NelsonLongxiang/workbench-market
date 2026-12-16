import { useEffect, useState } from 'react';
import { Result, Spin } from 'antd';
import { useSearchParams } from 'react-router-dom';
import { apiFetch } from '../admin-token';

/**
 * 验收一次性票据的回跳页（#1582）：托管应用把人送到这里，登录后自动签票，再回跳到 return?ticket=…，中间不弹确认。
 * 签票和权限都在服务端（POST /api/bench-views/:bench/accept-tickets）；这里只负责转交参数和重定向，失败就停在错误页，不跳。
 */
const ENTRY_TEXT = {
  working: '正在签发验收票…',
  bad: '回跳链接不完整',
  denied: '没有签发验收票：请确认已登录、且有权在这个台上验收',
};

type Handoff = { bench: string; view: string; version: number; kind: 'decide' | 'request'; items: unknown[]; return: string };

/** 只做形状核对；权限、视图版本、轮次和指纹都由服务端再核一遍 */
function parse(q: URLSearchParams): Handoff | null {
  const bench = q.get('bench') ?? '', view = q.get('view') ?? '', raw = q.get('items') ?? '', back = q.get('return') ?? '';
  const version = Number(q.get('version'));
  if (!bench || !view || !raw || !back || !Number.isSafeInteger(version) || version < 1) return null;
  let items: unknown;
  try { items = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(items) || !items.length) return null;
  // 只认同源的相对路径：外域、协议相对地址一律不跳（服务端还会按台登记的应用路径再核一遍）
  if (!back.startsWith('/') || back.startsWith('//') || back.includes('\\')) return null;
  return { bench, view, version, kind: (q.get('kind') === 'request' ? 'request' : 'decide'), items, return: back };
}

export default function AcceptHandoff() {
  const [params] = useSearchParams();
  const [state, setState] = useState<{ phase: 'working' } | { phase: 'error'; text: string }>({ phase: 'working' });
  useEffect(() => {
    let live = true;
    (async () => {
      const handoff = parse(params);
      if (!handoff) { if (live) setState({ phase: 'error', text: ENTRY_TEXT.bad }); return; }
      try {
        const r = await apiFetch(`/api/bench-views/${encodeURIComponent(handoff.bench)}/accept-tickets`, {
          method: 'POST', body: JSON.stringify({ view: handoff.view, version: handoff.version, kind: handoff.kind, items: handoff.items, return: handoff.return }),
        });
        const body = await r.json().catch(() => ({})) as { ticket?: unknown };
        if (!r.ok || typeof body.ticket !== 'string') { if (live) setState({ phase: 'error', text: ENTRY_TEXT.denied }); return; }
        // 回跳带上票：地址里原有的查询串保留，追加 ticket
        const target = new URL(handoff.return, window.location.origin);
        target.searchParams.set('ticket', body.ticket);
        window.location.replace(target.pathname + target.search + target.hash);
      } catch {
        if (live) setState({ phase: 'error', text: ENTRY_TEXT.denied });
      }
    })();
    return () => { live = false; };
  }, [params]);
  if (state.phase === 'working') return <div className="wm-entry-loading" data-testid="accept-handoff-loading"><Spin size="large" /><div className="wm-caption">{ENTRY_TEXT.working}</div></div>;
  return <div data-testid="accept-handoff-error"><Result status="warning" title={state.text} /></div>;
}
