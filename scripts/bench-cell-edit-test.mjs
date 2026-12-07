#!/usr/bin/env node
/**
 * #1285 行内编辑的前端片（配套服务端读路径）：表格块声明了 editable 时，取数应答的列上带主键／自增／必填／取值。
 * 起隔离实例（假登录提供方，NODE_ENV=test），合成数据，逐条看：
 *
 *   一、声明解析：带 editable 的表格块，列上有 key／auto／required／values，取值与数据集定义一致
 *   二、不影响别人：不带 editable 的表格块，列上没有这四项；表单块、records 块照旧
 *   三、权限沿用 can_submit：同一段视图，有 form-submit 的账号块上 can_submit 为 true，没有的为 false；
 *       没权限的账号直接打写接口仍 403（前端拿到的可编辑只是提示，不是授权）
 *   四、类型校验（服务端判）：整数列给非数字、values 列给取值外的值、必填列清空——都 400，库里不变
 *   五、失败回滚：revision 过期、expect 不符、行已删——库里原值不动，bs_writes 不多审计行
 *
 *   node scripts/bench-cell-edit-test.mjs
 */
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'tmp', 'bench-cell-edit-' + process.pid + '-' + Date.now().toString(36));
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-cell-edit-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.74' };
let pass = 0, fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) pass++; else fail++;
  console.log('  ' + (ok ? '\u2713' : '\u2717') + ' ' + label + (ok || !detail ? '' : '\uff08' + (typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)) + '\uff09'));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

let child = null;
async function boot() {
  const port = await freePort();
  const data = join(OUT, 'data'), home = join(OUT, 'home'), ext = join(OUT, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on', WM_EXTENSIONS_DIR: ext });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (x) => { log += String(x); });
  child.stderr.on('data', (x) => { log += String(x); });
  const base = 'http://127.0.0.1:' + port;
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(base + '/api/health')).status === 200; } catch { /* not yet */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error('isolated instance failed to start: ' + (log.trim().split('\n').slice(-40).join('\n') || 'no output'));
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = 'session_id=' + session;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, json, headers: res.headers };
  };
  return { base, host: new URL(base).host, call, data, log: () => log };
}

// 这四项只在声明了 editable 的表格块上出现；别处不该有
const EDIT_META = ['key', 'auto', 'required', 'values'];
const metaOf = (col) => Object.fromEntries(EDIT_META.filter((k) => Object.hasOwn(col, k)).map((k) => [k, col[k]]));
const withoutMeta = (cols) => cols.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => !EDIT_META.includes(k))));

try {
  const srv = await boot();
  const same = { origin: 'http://' + srv.host, 'sec-fetch-site': 'same-origin' };
  for (const s of [SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  const grant = async (principal, role) => {
    const g = await srv.call('POST', '/api/grants', { body: { principal, role, scope: '*', reason: 'synthetic cell edit' } });
    const id = g.json?.grant?.id;
    if (id) { await srv.call('POST', '/api/grants/' + id + '/submit'); await srv.call('POST', '/api/grants/' + id + '/approve'); }
    return !!id;
  };
  check(await grant('user:alpha', 'management'), 'setup: alpha granted management');
  const mgr = { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha };
  const plain = { headers: { ...REMOTE, ...same }, session: SESSIONS.beta };
  const B = '/api/bench-views/demo';

  let r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: 'synthetic bench' } });
  check(r.status === 201 || r.status === 200, 'setup: create bench', r.text.slice(0, 140));

  const def = {
    title: 'orders', key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: 'id', auto: true }, // auto 只能用于唯一的整数主键列（#1280）：主键与自增在同一列上
      { name: 'status', type: 'text', label: 'status', values: { open: 'open', done: 'done' } },
      { name: 'qty', type: 'integer', label: 'qty' },
      { name: 'memo', type: 'text', label: 'memo', required: true },
    ],
  };
  r = await srv.call('PUT', B + '/datasets/orders', { ...mgr, body: def });
  check(r.status === 200, 'setup: define dataset', r.text.slice(0, 200));
  r = await srv.call('POST', B + '/datasets/orders/rows?op=append', { ...mgr, body: [{ status: 'open', qty: 5, memo: 'keep' }, { status: 'open', qty: 7, memo: 'hold' }] });
  check(r.status === 200, 'setup: append two synthetic rows', r.text.slice(0, 200));

  const LABELS = { id: 'id', status: 'status', qty: 'qty', memo: 'memo' };
  const table = (editable) => ({ type: 'table', query: { dataset: 'orders', sort: [{ col: 'id' }] }, column_labels: LABELS, ...(editable ? { editable } : {}) });
  const doc = (editable) => ({ title: 'bench', views: [{ key: 'v', title: 'v', blocks: [table(editable), { type: 'table', query: { dataset: 'orders', sort: [{ col: 'id' }] }, column_labels: LABELS }] }] });

  r = await srv.call('PUT', B + '/view', { ...mgr, body: { doc: doc(['status', 'qty', 'memo']), base: 0, note: 'one editable table, one plain table' } });
  check(r.status === 200, 'setup: save view with an editable table and a plain table', r.text.slice(0, 240));

  console.log('一、声明解析：带 editable 的表格块，列上带主键／自增／必填／取值');
  r = await srv.call('GET', B + '/render', { ...mgr });
  const blocks = r.json?.blocks ?? [];
  const ed = blocks.find((b) => b.type === 'table' && Array.isArray(b.editable));
  const plainBlock = blocks.find((b) => b.type === 'table' && !Array.isArray(b.editable));
  check(!!ed && !!plainBlock, '视图里两种表格块都在', JSON.stringify(blocks.map((b) => b.type + (b.editable ? '+editable' : ''))));
  const col = (b, name) => (b?.data?.columns ?? []).find((c) => c.name === name);
  check(Array.isArray(ed?.editable) && ed.editable.join(',') === 'status,qty,memo', '可编辑块带 editable', JSON.stringify(ed?.editable));
  check(col(ed, 'id')?.key === true, '主键列 id 上 key 为 true', JSON.stringify(metaOf(col(ed, 'id') ?? {})));
  check(!('key' in (col(ed, 'qty') ?? {})), '非主键列 qty 上没有 key', JSON.stringify(metaOf(col(ed, 'qty') ?? {})));
  check(col(ed, 'id')?.auto === true, '自增主键列 id 上 auto 为 true', JSON.stringify(metaOf(col(ed, 'id') ?? {})));
  check(!('auto' in (col(ed, 'qty') ?? {})), '普通列 qty 上没有 auto', JSON.stringify(metaOf(col(ed, 'qty') ?? {})));
  check(col(ed, 'memo')?.required === true, '必填列 memo 上 required 为 true', JSON.stringify(metaOf(col(ed, 'memo') ?? {})));
  check(!('required' in (col(ed, 'qty') ?? {})), '非必填列 qty 上没有 required', JSON.stringify(metaOf(col(ed, 'qty') ?? {})));
  check(JSON.stringify(col(ed, 'status')?.values) === JSON.stringify({ open: 'open', done: 'done' }), 'values 列 status 带取值表', JSON.stringify(col(ed, 'status')?.values));
  check(!('values' in (col(ed, 'qty') ?? {})), '没有取值的列不带 values', JSON.stringify(metaOf(col(ed, 'qty') ?? {})));
  check(ed?.editable.every((n) => n !== 'id'), 'editable 里没有主键列／自增列（保存时已挡）', JSON.stringify(ed?.editable));

  console.log('二、不影响别人：不带 editable 的块与应答的其余部分不变');
  check(plainBlock?.data?.columns.every((c) => EDIT_META.every((k) => !Object.hasOwn(c, k))), '普通表格块的列上没有这四项', JSON.stringify(plainBlock?.data?.columns.map(metaOf)));
  check(JSON.stringify(withoutMeta(ed.data.columns)) === JSON.stringify(plainBlock.data.columns), '去掉这四项后，两种块的列完全一样', '');
  check(JSON.stringify(ed.data.rows) === JSON.stringify(plainBlock.data.rows), '两种块的行数据完全一样（读路径没被改动）', '');
  check(ed.table_context && Object.keys(ed.table_context).sort().join(',') === 'block,params,revision,version,view', 'table_context 仍是严格六键，editable 没有混进去', JSON.stringify(Object.keys(ed.table_context ?? {}).sort()));
  const exportRes = await srv.call('POST', B + '/table/export', { ...mgr, body: { table: ed.table_context } });
  check(exportRes.status !== 404, '导出接口照旧可用（带 editable 的块也能导出）', String(exportRes.status));

  console.log('三、权限沿用 can_submit');
  check(ed?.can_submit === true, '有 form-submit 的账号：块上 can_submit 为 true', String(ed?.can_submit));
  check(!('can_submit' in (plainBlock ?? {})), '普通表格块不带 can_submit（没声明 editable 就不出现）', JSON.stringify(Object.keys(plainBlock ?? {})));
  // 这个账号连台视图都读不了（没有 bench_views 读权），到不了「块上 can_submit 为 false」那一步；
  // can_submit === false 只出现在「能读台视图、但没有 form-submit」的账号上，那要另配角色，本片不造，如实留作没测到。
  r = await srv.call('GET', B + '/render', { ...plain });
  check(r.status === 403 && r.json?.error === 'bench_views_forbidden', '连台视图都读不了的账号：整个取数 403，拿不到块', r.status + ' ' + r.text.slice(0, 120));
  const ctx = ed.table_context;
  r = await srv.call('POST', B + '/table/cell', { ...plain, body: { table: ctx, cell: { key: { id: 1 }, column: 'status', value: 'done' } } });
  check(r.status === 403, '没有权限的账号直接打写接口：403（前端拿到的可编辑不是授权）', r.text.slice(0, 160));

  // 每次写之前重新取一次表格上下文：写入会改变 revision，旧上下文按设计就是 409
  const freshCtx = async () => {
    const rr = await srv.call('GET', B + '/render', { ...mgr });
    return (rr.json?.blocks ?? []).find((b) => b.type === 'table' && Array.isArray(b.editable))?.table_context;
  };
  const cellAt = async (c, who = mgr) => {
    const t = await freshCtx();
    return srv.call('POST', B + '/table/cell', { ...who, body: { table: t, cell: c } });
  };
  const rowsNow = async () => {
    const q = await srv.call('POST', B + '/query', { ...mgr, body: { query: { dataset: 'orders', sort: [{ col: 'id' }] } } });
    return q.json?.rows ?? q.json?.data?.rows ?? [];
  };
  // 审计走现有的 GET /log（动作 bench-store.log-list）：writes 里每次写入一行，op 为 cell-update
  const auditCount = async () => {
    const a = await srv.call('GET', B + '/log', { ...mgr });
    if (a.status !== 200 || !Array.isArray(a.json?.writes)) throw new Error('读不到写入日志：' + a.status + ' ' + a.text.slice(0, 160));
    return a.json.writes.filter((w) => w.op === 'cell-update').length;
  };

  console.log('四、类型校验（服务端判，库里不变）');
  const before = await rowsNow();
  const audit0 = await auditCount();
  for (const [label, cell, want] of [
    ['整数列给非数字', { key: { id: 1 }, column: 'qty', value: 'abc' }, 400],
    ['values 列给取值外的值', { key: { id: 1 }, column: 'status', value: 'later' }, 400],
    ['必填列清空', { key: { id: 1 }, column: 'memo', value: null }, 400],
    ['主键列', { key: { id: 1 }, column: 'id', value: 9 }, 400],
    ['没在 editable 里声明的列', { key: { id: 1 }, column: 'id', value: 9 }, 400],
  ]) {
    const rr = await cellAt(cell);
    check(rr.status === want && rr.json?.error === 'invalid', label + '：400 invalid', rr.text.slice(0, 200));
  }
  check(JSON.stringify(await rowsNow()) === JSON.stringify(before), '拒掉之后库里一行没变', JSON.stringify(await rowsNow()));
  check(await auditCount() === audit0, '拒掉之后没有多出 cell-update 审计行', String(await auditCount()) + ' vs ' + audit0);

  console.log('五、失败回滚');
  const stale = await freshCtx();
  let ok = await cellAt({ key: { id: 2 }, column: 'status', value: 'done' });
  check(ok.status === 200 && ok.json?.updated === 1, '先用新上下文改一格（制造一次真实修改）', ok.text.slice(0, 200));
  const afterFirst = await rowsNow();
  r = await srv.call('POST', B + '/table/cell', { ...mgr, body: { table: stale, cell: { key: { id: 1 }, column: 'status', value: 'done' } } });
  check(r.status === 409 && r.json?.error === 'conflict', 'revision 过期：409 conflict', r.text.slice(0, 200));
  check(JSON.stringify(await rowsNow()) === JSON.stringify(afterFirst), 'revision 过期后库里没有被动', '');
  r = await cellAt({ key: { id: 1 }, column: 'status', value: 'done', expect: 'done' });
  check(r.status === 409 && r.json?.error === 'conflict', 'expect 不等于当前值：409 conflict', r.text.slice(0, 200));
  r = await cellAt({ key: { id: 999 }, column: 'status', value: 'done' });
  check(r.status === 404 && r.json?.error === 'not_found', '行已不存在：404 not_found', r.text.slice(0, 200));
  check(JSON.stringify(await rowsNow()) === JSON.stringify(afterFirst), '三种失败之后库里都停在第一次成功修改后的样子', '');
  const audit1 = await auditCount();
  check(audit1 === audit0 + 1, '只多了成功那一次的审计行', audit1 + ' vs ' + audit0 + '+1');
  // 服务端先判修订、后判 editable：旧 revision 去改未声明的列拿到 409，不是 400
  const stale2 = await freshCtx();
  await cellAt({ key: { id: 1 }, column: 'qty', value: 42 });
  r = await srv.call('POST', B + '/table/cell', { ...mgr, body: { table: stale2, cell: { key: { id: 2 }, column: 'id', value: 9 } } });
  check(r.status === 409, '旧 revision 改不可编的列：是 409 不是 400（前端按状态码分流时别当成「列不可编」）', String(r.status));

  console.log('');
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error('cell edit test crashed:', e);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) { child.kill(); await new Promise((r) => child.once('exit', r)); }
}
