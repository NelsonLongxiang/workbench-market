import { useEffect, useState } from 'react';
import { Result, Spin } from 'antd';
import { useSearchParams } from 'react-router-dom';
import { apiFetch } from '../admin-token';

/**
 * 验收一次性票据的回跳页（#1582）：托管应用把人送到这里，登录后自动签票，再回跳到 return?ticket=…，中间不弹确认。
 * 签票和权限都在服务端（POST /api/bench-views/:bench/accept-tickets）；这里只负责转交参数和重定向。
 *
 * 回跳地址两种写法（都由服务端核）：同源相对地址，须在台登记的托管应用路径下；绝对地址，来源须在
 * WM_ACCEPT_RETURN_ORIGINS 白名单里（独立来源的应用，如另一台机器上的 3230）。白名单缺省空＝只认同源。
 *
 * 签票被拒时不把人留在市场的错误页，带上 ?accept_error=<码> 回跳，由来源应用照码解释。边界：
 *   同源相对地址——市场自己的路径，被拒一律带码回去；
 *   外部来源的绝对地址——只有在服务端核过白名单之后才跳。签票成功时服务端一定核过；签票被拒时服务端可能
 *   还没核到白名单（比如先因为没有权限被拒），这时不跳：不能借「被拒」之名把登录的人送到没核过的外站。
 *   外来源被拒时停在错误页说明原因。回跳地址写法不对时也不跳。
 */
const ENTRY_TEXT = {
  working: '正在签发验收票…',
  bad: '回跳链接不完整',
  denied: '没有签发验收票：请确认已登录、且有权在这个台上验收',
  returnDenied: '回跳地址不在允许的来源里，不能回跳；请联系管理员把它加进 WM_ACCEPT_RETURN_ORIGINS',
  deniedExternal: '没有签发验收票，而且不能自动回到外部应用：请回到那个应用重新发起',
};

/** 一次最多带多少项：items 走 GET 查询串，每项约 150 字节，50 项约 7.5 KB（Node 缺省 16 KB 的请求头上限之内）。和服务端同一上限 */
const MAX_ITEMS = 50;

type Kind = 'decide' | 'request';
type Handoff = { bench: string; view: string; version: number; kind: Kind; items: unknown[]; return: string };

/** 只做形状核对；权限、视图版本、轮次和指纹都由服务端再核一遍 */
function parse(q: URLSearchParams): { handoff: Handoff | null; error: string | null } {
  const bench = q.get('bench') ?? '', view = q.get('view') ?? '', raw = q.get('items') ?? '', back = q.get('return') ?? '';
  const version = Number(q.get('version'));
  const kind: Kind = q.get('kind') === 'request' ? 'request' : 'decide';
  if (!bench || !view || !raw || !back || !Number.isSafeInteger(version) || version < 1) return { handoff: null, error: null };
  let items: unknown;
  try { items = JSON.parse(raw); } catch { return { handoff: null, error: null }; }
  if (!Array.isArray(items) || !items.length) return { handoff: null, error: null };
  // 超过上限直接回码，不发注定被拒的请求（服务端还会再核一次）
  if (items.length > MAX_ITEMS) return { handoff: null, error: 'items_limit' };
  // 回跳地址：同源相对路径（单个 / 开头），或 http(s) 绝对地址（来源由服务端对白名单核）。协议相对地址、反斜杠一律不跳
  const absolute = /^https?:\/\//i.test(back);
  if (!(absolute || back.startsWith('/')) || back.startsWith('//') || back.includes('\\')) return { handoff: null, error: null };
  return { handoff: { bench, view, version, kind, items, return: back }, error: null };
}

/** 回到来源：在 return 上追加一个查询参数（地址里原有的查询串保留） */
function backTo(returnTo: string, name: string, value: string): void {
  const base = /^https?:\/\//i.test(returnTo) ? returnTo : window.location.origin + returnTo;
  const target = new URL(base);
  target.searchParams.set(name, value);
  window.location.replace(target.href);
}

export default function AcceptHandoff() {
  const [params] = useSearchParams();
  const [state, setState] = useState<{ phase: 'working' } | { phase: 'error'; text: string }>({ phase: 'working' });
  useEffect(() => {
    let live = true;
    (async () => {
      const parsed = parse(params);
      const handoff = parsed.handoff;
      if (!handoff) {
        // 链接本身不完整：没有可信的回跳地址，只能停在市场里说明
        if (live) setState({ phase: 'error', text: parsed.error === 'items_limit' ? `一次最多 ${MAX_ITEMS} 项，请分几次提交` : ENTRY_TEXT.bad });
        return;
      }
      try {
        const r = await apiFetch(`/api/bench-views/${encodeURIComponent(handoff.bench)}/accept-tickets`, {
          method: 'POST', body: JSON.stringify({ view: handoff.view, version: handoff.version, kind: handoff.kind, items: handoff.items, return: handoff.return }),
        });
        const body = await r.json().catch(() => ({})) as { ticket?: unknown; error?: unknown };
        const code = typeof body.error === 'string' ? body.error : 'denied';
        if (r.ok && typeof body.ticket === 'string') { backTo(handoff.return, 'ticket', body.ticket); return; }
        // 签票被拒：回跳地址写法不对、或来源不在白名单里（服务端明确拒了）就不跳
        if (code === 'return_origin_denied' || code === 'invalid') { if (live) setState({ phase: 'error', text: code === 'return_origin_denied' ? ENTRY_TEXT.returnDenied : ENTRY_TEXT.bad }); return; }
        // 外部来源的绝对地址：被拒时服务端不一定核过白名单（可能先因为没权限被拒），不带着码跳到没核过的外站
        if (/^https?:\/\//i.test(handoff.return)) { if (live) setState({ phase: 'error', text: ENTRY_TEXT.deniedExternal }); return; }
        if (live) { backTo(handoff.return, 'accept_error', code); }
      } catch {
        if (live) setState({ phase: 'error', text: ENTRY_TEXT.denied });
      }
    })();
    return () => { live = false; };
  }, [params]);
  if (state.phase === 'working') return <div className="wm-entry-loading" data-testid="accept-handoff-loading"><Spin size="large" /><div className="wm-caption">{ENTRY_TEXT.working}</div></div>;
  return <div data-testid="accept-handoff-error"><Result status="warning" title={state.text} /></div>;
}