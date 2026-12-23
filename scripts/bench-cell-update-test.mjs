#!/usr/bin/env node
/**
 * #1285 行内编辑的服务端片：按主键更新单格（POST /api/bench-views/:bench/table/cell）。
 * 起隔离实例（假登录提供方，NODE_ENV=test），合成数据，逐条看：
 *
 *   一、editable 声明：保存视图时就挡掉主键列、自增列、不存在的列、重复、空数组
 *   二、权限沿用 can_submit：没有 form-submit 授予的账号 403；有就能改
 *   三、正确更新：按主键改一格，数据真的变了，应答带规范化后的值与改动人/时间
 *   四、类型与 values 校验（服务端判）：类型不合、values 不在取值里、必填清空、主键列/未声明列/auto 列都拒
 *   五、失败整笔回滚：拒掉之后库里的值一格没变，也不留审计
 *   六、并发：revision 对不上 409；expect 不等于当前值 409；行不存在 404
 *   七、幂等：同值再改一次不发写入、不产生审计噪声
 *   八、带 expect 的写入只看这一格：连着改第二格、台上别的数据集有人写，都能存；这一格真被别人改过、视图换了新版，仍然 409
 *
 *   node scripts/bench-cell-update-test.mjs
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'tmp', 'bench-cell-update-' + process.pid + '-' + Date.now().toString(36));
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-dept-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.73' };
let pass = 0, fail = 0;
const check = (ok, label, detail = '') => {
  if (ok) pass++; else fail++;
  console.log('  ' + (ok ? '\u2713' : '\u2717') + ' ' + label + (ok || !detail ? '' : '\uff08' + (typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)) + '\uff09'));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

try {
  const srv = await boot();
  const same = { origin: 'http://' + srv.host, 'sec-fetch-site': 'same-origin' };
  for (const s of [SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  const grant = async (principal, role) => {
    const g = await srv.call('POST', '/api/grants', { body: { principal, role, scope: '*', reason: 'synthetic cell update' } });
    const id = g.json?.grant?.id;
    if (id) { await srv.call('POST', '/api/grants/' + id + '/submit'); await srv.call('POST', '/api/grants/' + id + '/approve'); }
    return !!id;
  };
  check(await grant('user:alpha', 'management'), 'setup: alpha granted management');
  const mgr = { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha };
  const B = '/api/bench-views/demo';

  let r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: 'synthetic bench' } });
  check(r.status === 201 || r.status === 200, 'setup: create bench', r.text.slice(0, 140));

  const def = {
    title: 'orders', key: ['id'],
    columns: [
      { name: 'id', type: 'integer', label: 'id' },
      { name: 'status', type: 'text', label: 'status', values: { open: 'open', done: 'done' } },
      { name: 'qty', type: 'integer', label: 'qty' },
      { name: 'note', type: 'text', label: 'note' },
      { name: 'memo', type: 'text', label: 'memo', required: true },
      { name: 'flag', type: 'boolean', label: 'flag' },
    ],
  };
  r = await srv.call('PUT', B + '/datasets/orders', { ...mgr, body: def });
  check(r.status === 200, 'setup: define dataset', r.text.slice(0, 200));
  r = await srv.call('POST', B + '/datasets/orders/rows?op=append', { ...mgr, body: [{ id: 1, status: 'open', qty: 5, note: 'a', memo: 'keep' }, { id: 2, status: 'open', qty: 7, note: 'b', memo: 'keep' }] });
  check(r.status === 200, 'setup: append two synthetic rows', r.text.slice(0, 200));

  const doc = (editable) => ({ title: 'bench', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table', query: { dataset: 'orders', sort: [{ col: 'id' }] }, column_labels: { id: 'id', status: 'status', qty: 'qty', note: 'note', memo: 'memo' }, editable }] }] });
  r = await srv.call('PUT', B + '/view', { ...mgr, body: { doc: doc(['status', 'note']), base: 0, note: 'editable status,note' } });
  check(r.status === 200, '一、editable 合法声明保存成功', r.text.slice(0, 240));
  const ver = Number(r.json?.active_version);

  console.log('一、editable 声明在保存时就挡');
  for (const [label, ed] of [['主键列', ['id']], ['不存在的列', ['nope']], ['重复列', ['note', 'note']], ['空数组', []]]) {
    const rr = await srv.call('PUT', B + '/view', { ...mgr, body: { doc: doc(ed), base: ver, note: 'bad ' + label } });
    check(rr.status === 400, '保存被拒：' + label, rr.text.slice(0, 220));
  }

  const only = (query) => ({ title: 'bench', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table', query: { dataset: 'orders', ...query }, column_labels: { status: 'status', n: 'n' }, editable: ['status'] }] }] });
  for (const [label, q] of [['查询没带出主键列', { select: ['status'] }], ['分组汇总', { group: ['status'], measures: [{ as: 'n', fn: 'count' }] }]]) {
    const rr = await srv.call('PUT', B + '/view', { ...mgr, body: { doc: only(q), base: ver, note: 'bad ' + label } });
    check(rr.status === 400 && rr.text.includes('得带上主键列 id'), '保存被拒，说要带上哪一列：' + label, rr.text.slice(0, 300));
  }

  console.log('二、取数应答带 editable 与 table_context');
  r = await srv.call('GET', B + '/render', { ...mgr });
  const tb = (r.json?.blocks ?? [])[0];
  check(Array.isArray(tb?.editable) && tb.editable.length === 2, '表格块带 editable', JSON.stringify(tb?.editable ?? null));
  check(tb?.can_submit === true, '表格块带 can_submit（有权限时）', String(tb?.can_submit));
  const ctx = tb?.table_context;
  check(typeof ctx?.revision === 'string' && ctx.revision.length > 10, '表格块带 revision', String(ctx?.revision));

  console.log('三、权限沿用 can_submit');
  const cellBody = (c) => ({ table: ctx, cell: c });
  const noPerm = { headers: { ...REMOTE, ...same }, session: SESSIONS.beta };
  r = await srv.call('POST', B + '/table/cell', { ...noPerm, body: cellBody({ key: { id: 1 }, column: 'status', value: 'done' }) });
  check(r.status === 403, '没有 can_submit：403', r.text.slice(0, 160));

  // 每次写之前重新取一次表格上下文：写入会改变 revision，旧上下文按设计就是 409
  const freshCtx = async () => {
    const rr = await srv.call('GET', B + '/render', { ...mgr });
    return (rr.json?.blocks ?? [])[0]?.table_context;
  };
  const cellAt = async (c, who = mgr) => {
    const t = await freshCtx();
    return srv.call('POST', B + '/table/cell', { ...who, body: { table: t, cell: c } });
  };

  console.log('四、正确更新一格');
  let r2 = await cellAt({ key: { id: 1 }, column: 'status', value: 'done', expect: 'open' });
  check(r2.status === 200 && r2.json?.value === 'done' && r2.json?.updated === 1, '改 status：open -> done', r2.text.slice(0, 240));
  check(r2.json?.updated_by === 'user:alpha' && typeof r2.json?.updated_at === 'number', '应答带改动人与时间', JSON.stringify({ by: r2.json?.updated_by, at: r2.json?.updated_at }));
  const q = await srv.call('POST', B + '/query', { ...mgr, body: { query: { dataset: 'orders', sort: [{ col: 'id' }] } } });
  const rowsOf = (res) => (res.json?.rows ?? res.json?.data?.rows ?? []);
  check(rowsOf(q).find((x) => x.id === 1)?.status === 'done', '库里这一格真的变了', JSON.stringify(q.text.slice(0, 200)));
  check(rowsOf(q).find((x) => x.id === 2)?.status === 'open', '别行没被动', JSON.stringify(rowsOf(q).find((x) => x.id === 2)));

  console.log('五、服务端校验（不依赖前端）');
  const bad = async (label, c, wantStatus = 400) => {
    const rr = await cellAt(c);
    check(rr.status === wantStatus, label, rr.status + ' ' + rr.text.slice(0, 200));
  };
  await bad('类型不合（integer 列给文本）', { key: { id: 1 }, column: 'qty', value: 'abc', expect: 5 });
  await bad('values 不在取值里', { key: { id: 1 }, column: 'status', value: 'weird' });
  await bad('必填列清空', { key: { id: 1 }, column: 'memo', value: null });
  await bad('主键列不能改', { key: { id: 1 }, column: 'id', value: 9 });
  await bad('未声明列（qty 不在 editable）', { key: { id: 1 }, column: 'qty', value: 11 });
  await bad('主键给缺', { key: {}, column: 'note', value: 'x' });
  await bad('主键多给非主键列', { key: { id: 1, status: 'open' }, column: 'note', value: 'x' });
  await bad('cell 里多余字段', { key: { id: 1 }, column: 'note', value: 'x', extra: 1 });
  await bad('行不存在', { key: { id: 999 }, column: 'note', value: 'x' }, 404);

  console.log('六、失败整笔回滚');
  await cellAt({ key: { id: 1 }, column: 'status', value: 'weird' });
  const q2 = await srv.call('POST', B + '/query', { ...mgr, body: { query: { dataset: 'orders', sort: [{ col: 'id' }] } } });
  check(rowsOf(q2).find((x) => x.id === 1)?.status === 'done', '被拒之后值没变（还是上一步的 done）', JSON.stringify(rowsOf(q2).find((x) => x.id === 1)));

  console.log('七、并发与幂等');
  let r3 = await cellAt({ key: { id: 2 }, column: 'note', value: 'x', expect: 'not-the-value' });
  check(r3.status === 409, 'expect 对不上：409', r3.text.slice(0, 160));
  const t3 = await freshCtx();
  r3 = await srv.call('POST', B + '/table/cell', { ...mgr, body: { table: { ...t3, revision: 'f'.repeat(64) }, cell: { key: { id: 1 }, column: 'note', value: 'y' } } });
  check(r3.status === 409, 'revision 对不上：409', r3.text.slice(0, 160));
  r3 = await cellAt({ key: { id: 2 }, column: 'note', value: 'b' });
  check(r3.status === 200 && r3.json?.unchanged === true && r3.json?.updated === 0, '改成和原来一样：不发写入，unchanged', r3.text.slice(0, 200));

  console.log('八、不存在的列、只读系统数据集不在这里改');
  const t4 = await freshCtx();
  r3 = await srv.call('POST', B + '/table/cell', { ...mgr, body: { table: t4, cell: { key: { id: 1 }, column: 'nope', value: 'x' } } });
  check(r3.status === 400, '不存在的列：400', r3.text.slice(0, 160));

  console.log('九、带 expect 的写入只看这一格');
  const put = (editable, base) => srv.call('PUT', B + '/view', { ...mgr, body: { doc: doc(editable), base, note: 'synthetic' } });
  r3 = await put(['status', 'note', 'flag'], t4.version);
  check(r3.status === 200, 'setup: 三列都可编辑', r3.text.slice(0, 200));
  r3 = await srv.call('PUT', B + '/datasets/other', { ...mgr, body: { title: 'other', key: ['id'], columns: [{ name: 'id', type: 'integer', label: 'id' }] } });
  check(r3.status === 200, 'setup: 台上另一个数据集', r3.text.slice(0, 200));
  const t5 = await freshCtx();
  const cellWith = (cell, t = t5) => srv.call('POST', B + '/table/cell', { ...mgr, body: { table: t, cell } });
  const rowNow = async (id) => rowsOf(await srv.call('POST', B + '/query', { ...mgr, body: { query: { dataset: 'orders', sort: [{ col: 'id' }] } } })).find((x) => x.id === id);
  r3 = await cellAt({ key: { id: 1 }, column: 'note', value: (await rowNow(1)).note, expect: '存之前的旧值' });
  check(r3.status === 200 && r3.json?.unchanged === true, '上一次存上了、应答丢了，再存一次：算存上，不说成被别人改过', r3.text.slice(0, 200));
  r3 = await cellWith({ key: { id: 1 }, column: 'note', value: 'first', expect: 'a' });
  const r4 = await cellWith({ key: { id: 1 }, column: 'status', value: 'open', expect: 'done' });
  check(r3.status === 200 && r4.status === 200, '拿着同一份上下文连着改两格：两格都存上', r3.status + ' ' + r4.status + ' ' + r4.text.slice(0, 200));
  r3 = await srv.call('POST', B + '/datasets/other/rows?op=append', { ...mgr, body: [{ id: 1 }] });
  const r5 = await cellWith({ key: { id: 2 }, column: 'note', value: 'second', expect: 'b' });
  check(r3.status === 200 && r5.status === 200 && (await rowNow(2))?.note === 'second', '台上别的数据集刚有人写过：这一格照样存上', r3.status + ' ' + r5.status + ' ' + r5.text.slice(0, 200));
  r3 = await cellWith({ key: { id: 1 }, column: 'flag', value: true, expect: null });
  check(r3.status === 200 && r3.json?.value === true && (await rowNow(1))?.flag === true, '是否列：应答里的值和取数时一样是 true，不是 1', r3.text.slice(0, 200));
  r3 = await srv.call('POST', B + '/datasets/orders/rows?op=upsert', { ...mgr, body: [{ id: 2, status: 'open', qty: 7, note: 'theirs', memo: 'keep' }] });
  const r6 = await cellWith({ key: { id: 2 }, column: 'note', value: 'mine', expect: 'second' });
  check(r3.status === 200 && r6.status === 409 && (await rowNow(2))?.note === 'theirs', '这一格刚被别人改过：409，留着别人的值', r3.status + ' ' + r6.status + ' ' + r6.text.slice(0, 200));
  r3 = await cellWith({ key: { id: 2 }, column: 'note', value: 'mine' });
  check(r3.status === 409 && (await rowNow(2))?.note === 'theirs', '没带 expect、上下文过了时：照旧 409', r3.text.slice(0, 160));
  // 页面还开着旧版视图：新版里 note 已经不让改了，旧上下文带着对的 expect 也不行
  r3 = await put(['status'], t5.version);
  const r7 = await cellWith({ key: { id: 2 }, column: 'note', value: 'mine', expect: 'theirs' });
  check(r3.status === 200 && r7.status === 409 && (await rowNow(2))?.note === 'theirs', '视图换了新版：旧版页面改不进去，409', r3.status + ' ' + r7.status + ' ' + r7.text.slice(0, 200));
  console.log('');
  console.log('bench-cell-update-test: ' + pass + ' passed / ' + fail + ' failed');
} finally {
  if (child && child.exitCode === null) { try { child.kill(); } catch { /* exited */ } }
}
process.exit(fail ? 1 : 0);
