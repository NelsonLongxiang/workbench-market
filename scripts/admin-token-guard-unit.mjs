#!/usr/bin/env node
/** #292 M4 口令守卫单测（node 直跑 .ts；替身 window/sessionStorage）：
 *  设口令写 sessionStorage 并广播变更 · pagehide 抹掉 sessionStorage（新文档读不到）但本文档内存保留 · 清除口令后 present=false。 */
import { readFileSync } from 'node:fs';
const store = new Map();
const listeners = new Map();
globalThis.sessionStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.window = {
  addEventListener: (t, f) => { (listeners.get(t) ?? listeners.set(t, new Set()).get(t)).add(f); },
  removeEventListener: (t, f) => listeners.get(t)?.delete(f),
  dispatchEvent: (e) => { for (const f of listeners.get(e.type) ?? []) f(e); return true; },
};
const fire = (t) => window.dispatchEvent(new Event(t));

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${x}`); } };

const m = await import('../web/src/admin-token.ts');
m.installAdminTokenLeaveGuard();
let changes = 0;
const off = m.subscribeAdminToken(() => changes++);

ok('初始无口令', m.adminTokenPresent() === false);
m.setAdminToken('synthetic-admin-token');
ok('设口令：present=true、写进 sessionStorage', m.adminTokenPresent() && store.get('wm-admin-token') === 'synthetic-admin-token');
ok('设口令广播一次变更（GoFrame/顶栏据此切换）', changes === 1, String(changes));
fire('pagehide');
ok('pagehide（同标签页跳去 /go/、/sop/、刷新）后 sessionStorage 里没有口令', !store.has('wm-admin-token'));
ok('本文档内存副本仍在（只证明内存；真实 bfcache 恢复见浏览器用例，未命中记 SKIP）', m.getAdminToken() === 'synthetic-admin-token');
m.setAdminToken('');
ok('清除口令：present=false、存储为空、再广播一次', !m.adminTokenPresent() && !store.has('wm-admin-token') && changes === 2, String(changes));
off();
m.setAdminToken('x');
ok('退订后不再收到变更', changes === 2, String(changes));

globalThis.fetch = async () => Response.json({ error: 'bench_views_cross_origin_denied' }, { status: 403 });
const originErr = await m.apiFetch('/api/bench-views/example/mcp-requests/1').catch((e) => e);
ok('来源不对的 403：说从正式地址打开，不引导输入管理员口令', String(originErr.message).includes('请求来源') && !originErr.needAdminToken, String(originErr.message));
// 页面自己有话要说的（答一件事、看自己的归属提议、被拒还有退路的列表）：原样拿回应答，正文还读得到
for (const status of [401, 403]) {
  let raw; globalThis.fetch = async () => (raw = Response.json({ error: 'synthetic_refused', message: '合成的理由' }, { status, headers: { 'X-Synthetic': 'kept' } }));
  const r = await m.apiFetch('/api/attention/answer', { method: 'POST', body: '{}' }, 'return').catch((e) => e);
  const ended = raw.bodyUsed; // 页面还没读，原来那份应答就该读完了：只看状态码的页面不会把请求挂在那里
  ok(`refused: 'return'：${status} 原样交给页面，正文、头都读得到`, r.status === status && r.headers.get('X-Synthetic') === 'kept' && (await r.json()).message === '合成的理由', String(r));
  ok(`refused: 'return'：${status} 的正文已经收尾，页面只看状态码也不挂着请求`, ended === true, String(ended));
}
globalThis.fetch = async () => ({ status: 401, statusText: '', headers: new Headers(), text: async () => { throw new Error('合成：读不出来'); } });
ok("refused: 'return'：正文读不出来也照样交回状态码", (await m.apiFetch('/api/attention', {}, 'return').catch((e) => e)).status === 401);
{
  let went = ''; window.location = { pathname: '/attention', search: '', hash: '', assign: (to) => { went = to; } };
  globalThis.fetch = async () => new Response('{}', { status: 401, headers: { 'X-WM-Login-Required': '1' } });
  const err = await m.apiFetch('/api/attention', {}, 'return').catch((e) => e);
  ok('登录门的 401 照旧去登录页，传了 return 也一样', went === '/login?next=%2Fattention' && err instanceof Error, went);
}
globalThis.fetch = async () => Response.json({ error: 'forbidden' }, { status: 403 });
const adminErr = await m.apiFetch('/api/admin-token').catch((e) => e);
ok('未分类的管理接口 403 仍提示管理员', adminErr.needAdminToken === true);

for (const broken of [false, true]) {
  let consumed = false;
  globalThis.fetch = async () => ({ status: 401, headers: new Headers(), text: async () => { consumed = true; if (broken) throw new Error('synthetic body error'); return '{"error":"mcp_responsibility_person_required"}'; } });
  const err = await m.apiFetch('/api/mcp/responsibilities/mine').catch((e) => e);
  ok('401 正文在拒绝前收尾' + (broken ? '（正文读取失败仍拒绝）' : ''), consumed && err.needAdminToken === true, err.message);
}
// 自己会说被拒的原因、或者被拒还有退路的地方，漏传 'return' 那些话和退路就走不到，编译和别的测试都看不出来：照源码核每一处调用
const callsIn = (file) => {
  const s = readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8'), out = [];
  for (let i = s.indexOf('apiFetch('); i >= 0; i = s.indexOf('apiFetch(', i + 1)) { let d = 0, j = i + 8; do { if (s[j] === '(') d++; else if (s[j] === ')') d--; j++; } while (d); out.push(s.slice(i, j)); }
  return out;
};
for (const [file, which] of [['components/DecisionCard.tsx', /method/], ['pages/WorkItem.tsx', /method/], ['components/cockpit/SidePanes.tsx', /./], ['pages/AcceptHandoff.tsx', /./], ['pages/McpGateways.tsx', /responsibilities\/mine/]]) {
  const calls = callsIn(file).filter((c) => which.test(c)), missed = calls.filter((c) => !/, 'return'\)$/.test(c));
  ok(`${file}：${calls.length} 处都拿得回被拒的应答`, calls.length > 0 && missed.length === 0, missed.join('\n'));
}
console.log(`admin-token-guard-unit: ${pass} passed / ${fail} failed`);
process.exitCode = fail ? 1 : 0;
