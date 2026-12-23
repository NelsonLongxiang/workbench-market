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
 * 回跳只跳服务端在签票应答里返回的规范化 return：签票成功时服务端已核过前缀/白名单；签票被拒时服务端
 *   可能还没核过 return（比如先因为没有权限被拒），所以被拒一律停在市场的错误页，不拿查询串里的原始 return 回跳。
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
type Handoff = { bench: string; view: string; version: number; kind: Kind; items: unknown[]; return: string; state?: string };

/** 只做形状核对；权限、视图版本、轮次和指纹都由服务端再核一遍 */
function parse(q: URLSearchParams): { handoff: Handoff | null; error: string | null } {
  const bench = q.get('bench') ?? '', view = q.get('view') ?? '', raw = q.get('items') ?? '', back = q.get('return') ?? '';
  const version = Number(q.get('version'));
  const kind: Kind = q.get('kind') === 'request' ? 'request' : 'decide';
  if (!bench || !view || !raw || !back || !Number.isSafeInteger(version) || version < 1) return { handoff: null, error: null };
  // 托管应用预登记的随机 state（防 CSRF）：1～128 位字母、数字、下划线或连字符，原样带回给应用核
  const state = q.get('state');
  if (state !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(state)) return { handoff: null, error: null };
  let items: unknown;
  try { items = JSON.parse(raw); } catch { return { handoff: null, error: null }; }
  if (!Array.isArray(items) || !items.length) return { handoff: null, error: null };
  // 超过上限直接回码，不发注定被拒的请求（服务端还会再核一次）
  if (items.length > MAX_ITEMS) return { handoff: null, error: 'items_limit' };
  // 回跳地址：同源相对路径（单个 / 开头），或 http(s) 绝对地址（来源由服务端对白名单核）。协议相对地址、反斜杠一律不跳
  const absolute = /^https?:\/\//i.test(back);
  if (!(absolute || back.startsWith('/')) || back.startsWith('//') || back.includes('\\')) return { handoff: null, error: null };
  return { handoff: { bench, view, version, kind, items, return: back, ...(state !== null ? { state } : {}) }, error: null };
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
          method: 'POST', body: JSON.stringify({ view: handoff.view, version: handoff.version, kind: handoff.kind, items: handoff.items, return: handoff.return, ...(handoff.state !== undefined ? { state: handoff.state } : {}) }),
        }, 'return');
        const body = await r.json().catch(() => ({})) as { ticket?: unknown; return?: unknown; state?: unknown; error?: unknown };
        const code = typeof body.error === 'string' ? body.error : 'denied';
        // 成功也只跳服务端返回的规范化 return（同源相对地址或白名单内的绝对地址）
        if (r.ok && typeof body.ticket === 'string' && typeof body.return === 'string' && body.return) {
          if (typeof body.state === 'string' && body.state) {
            const target = /^https?:\/\//i.test(body.return) ? body.return : window.location.origin + body.return;
            const url = new URL(target);
            url.searchParams.set('ticket', body.ticket);
            url.searchParams.set('state', body.state);
            window.location.replace(url.href);
          } else backTo(body.return, 'ticket', body.ticket);
          return;
        }
        // 签票被拒（或应答没带 return）：服务端可能还没核过查询串里的 return，一律停在市场的错误页，不带码回跳
        if (live) setState({ phase: 'error', text: code === 'return_origin_denied' ? ENTRY_TEXT.returnDenied : /^https?:\/\//i.test(handoff.return) ? ENTRY_TEXT.deniedExternal : ENTRY_TEXT.denied });
      } catch {
        if (live) setState({ phase: 'error', text: ENTRY_TEXT.denied });
      }
    })();
    return () => { live = false; };
  }, [params]);
  if (state.phase === 'working') return <div className="wm-entry-loading" data-testid="accept-handoff-loading"><Spin size="large" /><div className="wm-caption">{ENTRY_TEXT.working}</div></div>;
  return <div data-testid="accept-handoff-error"><Result status="warning" title={state.text} /></div>;
}