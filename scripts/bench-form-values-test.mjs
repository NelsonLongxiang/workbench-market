#!/usr/bin/env node
/** 表单两处缺口（现网 bench 1860「账单详情」页签遇到的）：
 *   一、自增主键（auto: true）可以不在表单的 fields 里，也可以留空：主键由服务端按现有最大值分配。
 *   二、带取值说明（values）的文本列只在限定值里选；非文本列（整数、布尔、小数）带 values 时仍按原控件提交、服务端按类型比对。
 *   三、其余必填列仍必须在表单里；直接 append 不受取值校验影响。
 * 隔离目录 tmp/bench-form-values-*，跑完清掉；数据都是合成的，不碰任何现网台。
 *   node scripts/bench-form-values-test.mjs              测本仓库
 *   node scripts/bench-form-values-test.mjs --root DIR   测另一棵目录树（变异测试用）
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { legacySeed } from './lib/legacy-dept-seed.mjs';

let ok = 0, fail = 0;
const check = (c, n, x = '') => { if (c) { ok++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, typeof x === 'string' ? x : JSON.stringify(x)); } };
const HERE = new URL('.', import.meta.url).pathname;
const ROOT = resolve(process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : join(HERE, '..'));
const TMP = resolve(ROOT, 'tmp/bench-form-values-' + Date.now().toString(36));
for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
const { SESSIONS } = await import(pathToFileURL(join(HERE, 'identity-fake-provider.mjs')).href);
const PORT = 21000 + Math.floor(Math.random() * 12000);
const base = 'http://127.0.0.1:' + PORT;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN: 'synthetic-form-values', REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
  IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_BENCH_VIEWS: 'on' };
for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS', 'MARKET_PUBLIC_URL']) delete env[k];
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
let serverErr = ''; server.stderr.on('data', (c) => (serverErr += c));
const call = async (method, path, { headers = {}, body, session } = {}) => {
  const h = { ...headers }; if (session) h.cookie = 'session_id=' + session; if (body !== undefined) h['content-type'] = 'application/json';
  try { const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch { /* 不是 JSON */ } return { status: r.status, text, json } }
  catch (e) { return { status: 0, text: String(e?.name ?? e), json: null } }
};
const detail = (r) => [r.json?.message, ...(r.json?.details ?? [])].join(' | ');
try {
  const end = Date.now() + 40_000;
  for (;;) { try { if ((await fetch(base + '/api/health')).ok) break } catch { /* 还没起来 */ } if (Date.now() > end) throw new Error('server not ready: ' + serverErr.slice(-400)); await new Promise((x) => setTimeout(x, 250)) }
  const mgr = { headers: { origin: base, 'sec-fetch-site': 'same-origin' }, session: SESSIONS.alpha };
  await call('GET', '/api/auth/viewer', { session: SESSIONS.alpha });
  legacySeed(join(TMP, 'data', 'workbench-market.db')).department('sales', 'sales');
  const g = await call('POST', '/api/grants', { body: { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：表单两处缺口' } });
  await call('POST', '/api/grants/' + g.json?.grant?.id + '/submit'); await call('POST', '/api/grants/' + g.json?.grant?.id + '/approve');

  const CATEGORY = { purchase: '采购', subscription: '订阅' };
  const STATUS = { pending_supplement: '待补充', unpaid: '未付', partial: '部分付款', paid: '已付' };
  const reg = await call('POST', '/api/bench-views', { ...mgr, body: { slug: 'bill', title: '合成·账单详情', department: 'sales' } });
  check(reg.status === 201, '（准备）登记台 bill', [reg.status, reg.json]);
  const def = await call('PUT', '/api/bench-views/bill/datasets/bill', { ...mgr, body: { title: '账单详情', key: ['id'], columns: [
    { name: 'id', type: 'integer', label: '编号', auto: true },
    { name: 'amount', type: 'decimal', label: '金额', required: true },
    { name: 'category', type: 'text', label: '类别', values: CATEGORY },
    { name: 'status', type: 'text', label: '状态', values: STATUS },
  ] } });
  check(def.status === 200, '（准备）数据集：自增主键 + 两列带取值', [def.status, def.json]);

  console.log('一、自增主键不在 fields 里也能保存视图');
  const putView = (fields) => call('PUT', '/api/bench-views/bill/view', { ...mgr, body: { base: 0, note: '合成', doc: { title: '账单详情', views: [{ key: 'detail', title: '账单详情', blocks: [
    { type: 'form', dataset: 'bill', fields, submit_label: '登记' },
  ] }] } } });
  const v1 = await putView(['amount', 'category', 'status']);
  check(v1.status === 200, '表单不含自增主键：视图保存通过', [v1.status, v1.json]);
  const version = v1.json?.version ?? 1;

  console.log('二、其余必填列仍必须在表单里（守住原规则）');
  const v2 = await call('PUT', '/api/bench-views/bill/view', { ...mgr, body: { base: version, note: '合成', doc: { title: '账单详情', views: [{ key: 'detail', title: '账单详情', blocks: [
    { type: 'form', dataset: 'bill', fields: ['category', 'status'], submit_label: '登记' },
  ] }] } } });
  check(v2.status === 400 && detail(v2).includes('必填列') && detail(v2).includes('amount'), '漏了必填列 amount：仍在保存时指出', [v2.status, detail(v2)]);

  console.log('三、留空主键可以提交，服务端分配编号；可空的取值列留空也算合格');
  const submit = (values) => call('POST', '/api/bench-views/bill/form', { ...mgr, body: { view: 'detail', block: 0, version, values } });
  const s1 = await submit({ amount: 100, category: 'purchase', status: 'unpaid' });
  check(s1.status === 200, '留空编号：提交成功', [s1.status, s1.json]);
  const ids = s1.json?.ids;
  check(Array.isArray(ids) && ids.length === 1 && Number.isInteger(ids[0]) && ids[0] >= 1, '服务端补上的编号在提交应答里回到', [s1.status, s1.json]);
  const s0 = await submit({ amount: 99, category: 'purchase' });
  check(s0.status === 200, '可空的取值列留空：提交通过', [s0.status, s0.json]);

  console.log('四、带 values 的文本列：写错被拒并列出可选值');
  const bad = await submit({ amount: 101, category: 'purchase', status: 'paidX' });
  check(bad.status === 400 && detail(bad).includes('只能是') && detail(bad).includes('paid'), '状态写 paidX：拒收且错误里列出可选值', [bad.status, detail(bad)]);
  const badcat = await submit({ amount: 102, category: 'lease', status: 'paid' });
  check(badcat.status === 400 && detail(badcat).includes('subscription'), '类别写 lease：同样拒收并列出可选值', [badcat.status, detail(badcat)]);

  console.log('五、合法取值通过');
  const good = await submit({ amount: 103, category: 'subscription', status: 'partial' });
  check(good.status === 200, '限定值内的提交通过', [good.status, good.json]);

  console.log('六、非文本列带 values：整数/布尔/小数仍可提交，服务端按类型比对');
  const reg2 = await call('POST', '/api/bench-views', { ...mgr, body: { slug: 'bill2', title: '合成·非文本取值', department: 'sales' } });
  check(reg2.status === 201, '（准备）登记台 bill2', [reg2.status, reg2.json]);
  const def2 = await call('PUT', '/api/bench-views/bill2/datasets/mixed', { ...mgr, body: { title: '非文本取值', key: ['id'], columns: [
    { name: 'id', type: 'integer', label: '编号', auto: true },
    { name: 'lvl', type: 'integer', label: '档位', values: { 1: '低', 2: '高' } },
    { name: 'flag', type: 'boolean', label: '标记', values: { true: '是', false: '否' } },
    { name: 'rate', type: 'decimal', label: '比例', values: { '0.5': '半', '1.0': '全' } },
  ] } });
  check(def2.status === 200, '（准备）整数/布尔/小数列都带 values', [def2.status, def2.json]);
  const v3 = await call('PUT', '/api/bench-views/bill2/view', { ...mgr, body: { base: 0, note: '合成', doc: { title: '非文本取值', views: [{ key: 'detail', title: '非文本取值', blocks: [
    { type: 'form', dataset: 'mixed', fields: ['lvl', 'flag', 'rate'], submit_label: '登记' },
  ] }] } } });
  check(v3.status === 200, '（准备）视图含三列', [v3.status, v3.json]);
  const version3 = v3.json?.version ?? 1;
  const submit3 = (values) => call('POST', '/api/bench-views/bill2/form', { ...mgr, body: { view: 'detail', block: 0, version: version3, values } });
  const i1 = await submit3({ lvl: 1, flag: true, rate: 0.5 });
  check(i1.status === 200, '整数 1 / 布尔 true / 小数 0.5：各取一个限定值都通过', [i1.status, i1.json]);
  const i3 = await submit3({ rate: 1 });
  check(i3.status === 200, '小数键写 1.0、值落 1：按数值相等收下', [i3.status, i3.json]);
  const i2 = await submit3({ lvl: 9 });
  check(i2.status === 400 && detail(i2).includes('只能是'), '整数列写 9：仍按取值拒收', [i2.status, detail(i2)]);

  console.log('七、直接 append 不受取值校验影响（W3 变异守住）');
  const raw = await call('POST', '/api/bench-views/bill2/datasets/mixed/rows?op=append', { ...mgr, body: [{ lvl: 7 }] });
  check(raw.status === 200, '直接 append 写取值外的值：照旧收下', [raw.status, raw.json]);

  console.log('\n' + ok + ' 过 / ' + fail + ' 败');
} finally {
  server.kill('SIGTERM');
  await new Promise((x) => setTimeout(x, 300));
  rmSync(TMP, { recursive: true, force: true });
}
process.exit(fail === 0 ? 0 : 1);