#!/usr/bin/env node
/**
 * 数据集退役与恢复的接口（#1015 首版）：起隔离实例（假登录提供方，NODE_ENV=test），逐条看预检、短期确认票、确认、恢复和身份对抗。
 *
 *   一、谁进不了：没登录、管理口令、跨站、没有授予的员工，预检和确认都被拒（停用账号在身份层即 401，本测试不单列；路由里「必须是启用的自然人」是纵深防御，见 PR 说明）；台不存在对没权限的人也是 403，不泄露存在
 *   二、预检：被现行视图引用的阻断并列出位置；没引用的发票；已退役的退役预检阻断；预检不带请求体
 *   三、确认：不复述名字、没理由、没操作号、带多余字段都 400；票错、票是别的人的、票是别的数据集的、票用过、数据集变了（视图修订）都 409
 *   四、退役：成功后普通读写、同名定义、查询都拒；列表里没有；「已退役」列表有；票只能用一次
 *   五、恢复：独立预检和确认；恢复后读写照旧、数据还在；退役中的数据集再退役预检阻断
 *   六、数据集变了旧票作废
 *   八、预检的阻断：现行报告绑定引用、读不出的报告槽、公共区数据集；未用票过多回 429
 *   九、确认票模块：到期、只用一次、绑定、每账号上限
 *   十、删台与按台授权（#452 G2）：删台被拒（本机不带确认、远端只带口令）时授权原样；删成功才剔，只剔这张台（不按号前缀）；剔除失败不影响删台
 *   十一、只改说明（#1287）：身份对抗、写法不对、版本对不上不覆盖、只动说明；执行顺序排在八之前（八的夹具会挡住退役）
 */
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, statSync } from 'node:fs';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = join(ROOT, 'tmp', `dataset-retire-routes-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-dept-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.71' };
let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let child = null;
async function boot() {
  const port = await freePort();
  const data = join(OUT, 'data'), home = join(OUT, 'home'), ext = join(OUT, 'ext');
  for (const dir of [data, home, ext]) mkdirSync(dir, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on', WM_EXTENSIONS_DIR: ext });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (x) => { log += String(x); });
  child.stderr.on('data', (x) => { log += String(x); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`隔离实例没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, text, json };
  };
  return { base, host: new URL(base).host, data, call, log: () => log, db: () => new DatabaseSync(join(data, 'workbench-market.db'), { timeout: 5000 }) };
}

try {
  const srv = await boot();
  const db = srv.db();
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const cross = { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' };
  const as = (session) => ({ headers: { ...REMOTE, ...same }, session });
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag, SESSIONS.truthyAdmin]) await srv.call('GET', '/api/auth/viewer', { session: s });
  // 授予：alpha 管理层（范围全部）；beta 没有授予；admin（属主）本来就有
  const grant = async (principal, role) => { const g = await srv.call('POST', '/api/grants', { body: { principal, role, scope: '*', reason: '合成：退役接口' } }); const id = g.json?.grant?.id; await srv.call('POST', `/api/grants/${id}/submit`); return (await srv.call('POST', `/api/grants/${id}/approve`)).status; };
  const makeRole = async (id, name, actions) => {
    const c = await srv.call('POST', '/api/roles/guest/copy', { body: { id, name } });
    const u = await srv.call('PUT', `/api/roles/${id}`, { body: { permissions: [{ actions }] } });
    return { ok: c.status === 201 && u.status === 200, statuses: [c.status, u.status] };
  };
  const gs = await grant('user:alpha', 'management');
  check(gs === 200, '（准备）alpha 拿到管理层、范围「全部」的授予', gs);
  const mgr = as(SESSIONS.alpha), nobody = as(SESSIONS.beta);
  const B = '/api/bench-views/demo';
  let r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '示例台' } });
  check(r.status === 201, '（准备）建台', r.text.slice(0, 120));
  const def = { title: '订单', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'region', type: 'text', label: '地区' }] };
  for (const n of ['old_orders', 'used_orders']) r = await srv.call('PUT', `${B}/datasets/${n}`, { ...mgr, body: def });
  r = await srv.call('POST', `${B}/datasets/old_orders/rows?op=append`, { ...mgr, body: undefined });
  const rowsRes = await fetch(srv.base + `${B}/datasets/old_orders/rows?op=append`, { method: 'POST', headers: { ...REMOTE, ...same, cookie: `session_id=${SESSIONS.alpha}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id: 1, region: '东' }, { id: 2, region: '西' }]) });
  check(rowsRes.status === 200, '（准备）写两行', rowsRes.status);
  const doc = { title: '台', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table', query: { dataset: 'used_orders', sort: [{ col: 'id' }] } }] }] };
  r = await srv.call('PUT', `${B}/view`, { ...mgr, body: { doc, base: 0, note: '引用 used_orders' } });
  check(r.status === 200, '（准备）视图引用 used_orders', r.text.slice(0, 160));

  console.log('一、谁进不了');
  const pre = (n, who) => srv.call('POST', `${B}/datasets/${n}/retire/precheck`, who);
  const denied = {
    anonymous: await pre('old_orders', { headers: { ...REMOTE, ...same } }),
    token: await pre('old_orders', { headers: { ...REMOTE, ...same, 'x-admin-token': ADMIN_TOKEN } }),
    cross: await pre('old_orders', { headers: { ...REMOTE, ...cross }, session: SESSIONS.alpha }),
    staff: await pre('old_orders', nobody),
    noBenchStaff: await srv.call('POST', '/api/bench-views/ghost/datasets/old_orders/retire/precheck', nobody),
  };
  const bad = Object.entries(denied).filter(([, x]) => ![401, 403].includes(x.status)).map(([k, x]) => [k, x.status]);
  check(bad.length === 0, '预检：没登录、管理口令、跨站、没有授予的员工都被拒（401/403）', bad);
  check(denied.noBenchStaff.status === 403 && denied.staff.status === 403 && denied.noBenchStaff.text === denied.staff.text, '没权限的人问不存在的台和存在的台，应答一样（不泄露台是否存在）', [denied.noBenchStaff.text, denied.staff.text]);
  const confirmBody = { ticket: 'x'.repeat(43), confirm_name: 'old_orders', reason: '合成', operation_id: 'op-denied-0001' };
  const deniedConfirm = [await srv.call('POST', `${B}/datasets/old_orders/retire`, { headers: { ...REMOTE, ...same }, body: confirmBody }), await srv.call('POST', `${B}/datasets/old_orders/retire`, { ...nobody, body: confirmBody }), await srv.call('POST', `${B}/datasets/old_orders/restore`, { ...nobody, body: confirmBody })];
  check(deniedConfirm.every((x) => [401, 403].includes(x.status)), '确认和恢复：没登录、没授予的员工被拒', deniedConfirm.map((x) => x.status));
  const list0 = await srv.call('GET', `${B}/retired-datasets`, nobody);
  check(list0.status === 403, '「已退役」清单：没授予的员工 403', list0.status);
  const opDenied = {
    anonymous: await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, { headers: { ...REMOTE, ...same } }),
    token: await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, { headers: { ...REMOTE, ...same, 'x-admin-token': ADMIN_TOKEN } }),
    cross: await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, { headers: { ...REMOTE, ...cross }, session: SESSIONS.alpha }),
    staff: await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, nobody),
    noBenchStaff: await srv.call('GET', '/api/bench-views/ghost/dataset-operations/op-retire-0001', nobody),
  };
  check(opDenied.anonymous.status === 401 && opDenied.token.status === 403 && opDenied.cross.status === 403 &&
    opDenied.staff.status === 403 && opDenied.noBenchStaff.status === 403 && opDenied.staff.text === opDenied.noBenchStaff.text,
    '历史回执查询：没登录/管理口令/跨站/普通员工均拒，且不泄露不存在的台', opDenied);

  console.log('二、预检');
  const p1 = await pre('old_orders', { ...mgr });
  check(p1.status === 200 && p1.json?.blockers?.length === 0 && typeof p1.json?.ticket === 'string' && p1.json.rows === 2 && p1.json.state === 'active', '没被引用的数据集：预检通过，发票，回行数', p1.text.slice(0, 200));
  const p2 = await pre('used_orders', mgr);
  check(p2.status === 200 && p2.json?.ticket === undefined && p2.json?.blockers?.some((x) => x.kind === 'view' && x.view === 'v' && x.block === 0), '被现行视图引用：预检不发票，列出视图和块位置', p2.text.slice(0, 240));
  const p3 = await srv.call('POST', `${B}/datasets/old_orders/retire/precheck`, { ...mgr, body: { x: 1 } });
  check(p3.status === 400, '预检带请求体：400', p3.status);
  const p4 = await srv.call('POST', `${B}/datasets/Bad-Name/retire/precheck`, mgr);
  check(p4.status === 400, '数据集名写法不对：400', p4.status);
  const p5 = await srv.call('POST', `${B}/datasets/ghost_ds/retire/precheck`, mgr);
  check(p5.status === 404, '没有这个数据集：404', p5.status);

  console.log('三、确认的拒绝（每一条都不能烧掉有效票）');
  const T = p1.json.ticket;
  const conf = (body, who = mgr, n = 'old_orders') => srv.call('POST', `${B}/datasets/${n}/retire`, { ...who, body });
  const ok0 = { ticket: T, confirm_name: 'old_orders', reason: '合成：废弃', operation_id: 'op-retire-0001' };
  const bads = [
    ['没复述名字', { ...ok0, confirm_name: 'other' }], ['没理由', { ...ok0, reason: ' ' }], ['理由太长', { ...ok0, reason: 'x'.repeat(501) }],
    ['没操作号', { ...ok0, operation_id: undefined }], ['操作号写法不对', { ...ok0, operation_id: 'a b' }], ['多余字段', { ...ok0, force: true }],
  ];
  for (const [label, body] of bads) { const x = await conf(body); check(x.status === 400, `${label}：400`, x.text.slice(0, 120)); }
  const wrongTicket = await conf({ ...ok0, ticket: 'A'.repeat(43) });
  check(wrongTicket.status === 409, '票是瞎写的：409', wrongTicket.status);
  const otherDs = await pre('used_orders', mgr);
  const p6 = await srv.call('POST', `${B}/datasets/old_orders/retire/precheck`, mgr);
  const crossDataset = await conf({ ...ok0, ticket: p6.json.ticket, confirm_name: 'used_orders' }, mgr, 'used_orders');
  check(crossDataset.status === 409 && /预检凭据/.test(crossDataset.text), '拿 old_orders 的票去确认 used_orders（名字复述对）：409 预检凭据无效，不是别的原因拒的', crossDataset.text.slice(0, 160));
  const crossActor = await conf({ ...ok0, ticket: p6.json.ticket }, as(SESSIONS.admin));
  check(crossActor.status === 409 && /预检凭据/.test(crossActor.text), '另一个有权限的人拿这张票：409 预检凭据无效（票绑发票的人）', crossActor.text.slice(0, 160));
  check(otherDs.status === 200, '（对照）另一个数据集预检本身正常', otherDs.status);

  console.log('四、退役');
  const done = await conf({ ...ok0, ticket: p6.json.ticket });
  check(done.status === 200 && done.json?.state === 'retired' && done.json?.action === 'retire', '带对票、复述名字、理由：退役成功', done.text.slice(0, 200));
  const replay = await conf({ ...ok0, ticket: p6.json.ticket });
  check(replay.status === 409, '同一张票第二次用：409（票只能用一次）', replay.status);
  const list = await srv.call('GET', `${B}/datasets`, mgr);
  check(!JSON.stringify(list.json ?? '').includes('old_orders'), '普通清单里没有已退役的数据集', list.text.slice(0, 160));
  const rd = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'old_orders', sort: [{ col: 'id' }] } } });
  check(rd.status === 409 && /已退役/.test(rd.text), '已退役的数据集普通查询被拒：409 已退役（不是别的错误）', rd.text.slice(0, 160));
  const redef = await srv.call('PUT', `${B}/datasets/old_orders`, { ...mgr, body: def });
  check(redef.status === 409, '同名重新定义被拒（不能借定义复活）', redef.status);
  const rlist = await srv.call('GET', `${B}/retired-datasets`, mgr);
  check(rlist.status === 200 && rlist.json?.datasets?.some((x) => x.name === 'old_orders' && x.row_count === 2), '「已退役」清单：有它，行数保留', rlist.text.slice(0, 200));
  const listed = rlist.json?.datasets?.find((x) => x.name === 'old_orders');
  check(listed?.retired_by === 'user:alpha' && listed?.reason === '合成：废弃' && Number.isSafeInteger(listed?.retired_at) && Math.abs(Date.now() - listed.retired_at) < 60_000,
    '「已退役」清单：写明什么时候、谁、为什么退的', listed);
  const again = await pre('old_orders', mgr);
  check(again.status === 200 && again.json?.ticket === undefined && again.json?.blockers?.some((x) => x.reason === 'already_retired'), '已退役的再预检退役：阻断，不发票', again.text.slice(0, 200));
  const aud = db.prepare("SELECT COUNT(*) n FROM sqlite_master").get();
  check(Number(aud.n) > 0, '（对照）主库可读', aud.n);

  console.log('五、恢复与历史回执查询（应答丢失兜底，不烧票）');
  const opBad = await srv.call('GET', `${B}/dataset-operations/short`, mgr);
  const opDot = await srv.call('GET', `${B}/dataset-operations/op.retire.01`, mgr);
  const opQuery = await srv.call('GET', `${B}/dataset-operations/op-retire-0001?extra=1`, mgr);
  const opMissing = await srv.call('GET', `${B}/dataset-operations/op-missing-0001`, mgr);
  const opNoBench = await srv.call('GET', '/api/bench-views/ghost/dataset-operations/op-retire-0001', mgr);
  check(opBad.status === 400 && opDot.status === 400 && opQuery.status === 400 && opMissing.status === 404 && opNoBench.status === 404,
    '历史回执查询：非法操作号（含带点号 op.retire.01）/带查询参数 400，不存在的台或操作号 404', [opBad.status, opDot.status, opQuery.status, opMissing.status, opNoBench.status]);
  const rp = await srv.call('POST', `${B}/datasets/old_orders/restore/precheck`, mgr);
  check(rp.status === 200 && rp.json?.state === 'retired' && typeof rp.json?.ticket === 'string', '恢复预检：发票', rp.text.slice(0, 200));
  const opRet = await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, mgr);
  check(opRet.status === 200 && opRet.json?.bench === 'demo' && opRet.json?.operation_id === 'op-retire-0001' &&
    opRet.json?.dataset === 'old_orders' && opRet.json?.action === 'retire' && opRet.json?.actor === 'user:alpha' &&
    opRet.json?.reason === '合成：废弃' && opRet.json?.state === 'retired' && opRet.json?.revision === done.json?.revision &&
    opRet.json?.at === listed?.retired_at && opRet.json?.current_generation === true,
    '按操作号查退役历史回执：返回提交态、修订、理由与操作时点，且不烧恢复票', opRet.text.slice(0, 240));
  const stale = await srv.call('POST', `${B}/datasets/old_orders/retire`, { ...mgr, body: { ...ok0, ticket: rp.json.ticket, operation_id: 'op-wrong-action1' } });
  check(stale.status === 409, '恢复票不能拿去退役', stale.status);
  const rest = await srv.call('POST', `${B}/datasets/old_orders/restore`, { ...mgr, body: { ticket: rp.json.ticket, confirm_name: 'old_orders', reason: '合成：恢复', operation_id: 'op-restore-0001' } });
  check(rest.status === 200 && rest.json?.state === 'active', '恢复成功（此前查历史回执未烧票）', rest.text.slice(0, 200));
  const opRetAfterRestore = await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, mgr);
  const opRes = await srv.call('GET', `${B}/dataset-operations/op-restore-0001`, mgr);
  check(opRetAfterRestore.status === 200 && opRetAfterRestore.json?.state === 'retired' && opRetAfterRestore.json?.revision === done.json?.revision &&
    opRes.status === 200 && opRes.json?.action === 'restore' && opRes.json?.state === 'active' && opRes.json?.revision === rest.json?.revision && opRes.json?.current_generation === true,
    '恢复后再查旧退役操作号仍回提交时历史态（不冒充当前 active），查恢复操作号回 active 回执', [opRetAfterRestore.json, opRes.json]);
  // 细粒度三道判权：缺 precheck 拒 403；只有 precheck + restore 查 retire 拒 403、查 restore 200（#1261 评审补强）
  const r1Ok = await makeRole('op-retire-no-precheck', '合成·仅退役无预检', ['bench-store.dataset-retire']);
  const r2Ok = await makeRole('op-restore-only', '合成·预检与仅恢复', ['bench-store.dataset-lifecycle-precheck', 'bench-store.dataset-restore']);
  const g1 = await grant('user:no-flag', 'op-retire-no-precheck');
  const g2 = await grant('user:truthy-flag', 'op-restore-only');
  check(r1Ok.ok && r2Ok.ok && g1 === 200 && g2 === 200, '（准备）创建并授予两个部分动作自定义角色', [r1Ok, r2Ok, g1, g2]);
  const noPre = as(SESSIONS.noAdminFlag), restoreOnly = as(SESSIONS.truthyAdmin);
  const opNoPre = await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, noPre);
  check(opNoPre.status === 403, '有 dataset-retire 但无 dataset-lifecycle-precheck 查历史回执 403', opNoPre.status);
  const opResReadsRetire = await srv.call('GET', `${B}/dataset-operations/op-retire-0001`, restoreOnly);
  const opResReadsRestore = await srv.call('GET', `${B}/dataset-operations/op-restore-0001`, restoreOnly);
  check(opResReadsRetire.status === 403 && opResReadsRestore.status === 200 && opResReadsRestore.json?.action === 'restore',
    '只有 precheck + dataset-restore 的人查退役操作号 403、查恢复操作号 200', [opResReadsRetire.status, opResReadsRestore.status, opResReadsRestore.json?.action]);
  const q = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'old_orders', sort: [{ col: 'id' }] } } });
  check(q.status === 200 && JSON.stringify(q.json).includes('东') && JSON.stringify(q.json).includes('西'), '恢复后数据一行不少', q.text.slice(0, 200));
  const rp2 = await srv.call('POST', `${B}/datasets/old_orders/restore/precheck`, mgr);
  check(rp2.status === 200 && rp2.json?.ticket === undefined && rp2.json?.blockers?.some((x) => x.reason === 'not_retired'), '没退役的数据集恢复预检：阻断', rp2.text.slice(0, 200));

  console.log('六、数据集变了，旧票作废');
  const p7 = await pre('old_orders', mgr);
  await srv.call('PUT', `${B}/view`, { ...mgr, body: { doc: { ...doc, title: '台二版' }, base: 1, note: '改视图，修订推进' } });
  const staleCtx = await conf({ ...ok0, ticket: p7.json.ticket, operation_id: 'op-retire-0002' });
  check(staleCtx.status === 409, '预检之后视图改了（修订推进）：旧票 409，要重新预检', staleCtx.status);

  console.log('七、旧视图回滚引用已退役数据集（冻结契约回归）');
  const docOldRef = {
    ...doc,
    title: '台旧版引用 old_orders',
    views: [{ ...doc.views[0], blocks: [{ type: 'table', title: '旧订单', query: { dataset: 'old_orders', sort: [{ col: 'id' }] } }] }],
  };
  const pvOld = await srv.call('PUT', `${B}/view`, { ...mgr, body: { doc: docOldRef, base: 2, note: '保存引用 old_orders 的版本' } });
  const vWithOld = pvOld.json?.active_version;
  const pvBack = await srv.call('PUT', `${B}/view`, { ...mgr, body: { doc: { ...doc, title: '台回切 used_orders' }, base: vWithOld, note: '改回引用 used_orders' } });
  const vWithUsed = pvBack.json?.active_version;
  check(pvOld.status === 200 && pvBack.status === 200 && Number.isSafeInteger(vWithOld) && vWithUsed === vWithOld + 1,
    '（准备）已存引用 old_orders 的旧版视图并切到不引用它的新版', { pvOld: pvOld.status, vWithOld, pvBack: pvBack.status, vWithUsed });
  const pRet7 = await pre('old_orders', mgr);
  const cRet7 = await conf({ ticket: pRet7.json?.ticket, confirm_name: 'old_orders', reason: '合成：验证旧视图回滚门禁', operation_id: 'op-retire-0003' });
  check(pRet7.status === 200 && cRet7.status === 200 && cRet7.json?.state === 'retired',
    '现行视图改指后可退役 old_orders', { pre: pRet7.status, conf: cRet7.status, state: cRet7.json?.state });
  const rbRefused = await srv.call('POST', `${B}/view/rollback`, { ...mgr, body: { to: vWithOld, base: vWithUsed, note: '尝试回滚到引用已退役数据集的旧版' } });
  const afterRefused = await srv.call('GET', `${B}/view`, mgr);
  check(rbRefused.status === 400 && /引用的数据集或列现在已经不在了/.test(rbRefused.text) && afterRefused.json?.view?.active_version === vWithUsed,
    '回滚到引用已退役数据集的旧视图版本被拒（400），现行生效版本保持不变', { status: rbRefused.status, text: rbRefused.text.slice(0, 180), active: afterRefused.json?.view?.active_version });
  const pRes7 = await srv.call('POST', `${B}/datasets/old_orders/restore/precheck`, mgr);
  const cRes7 = await srv.call('POST', `${B}/datasets/old_orders/restore`, { ...mgr, body: { ticket: pRes7.json?.ticket, confirm_name: 'old_orders', reason: '合成：恢复后验证回滚放行', operation_id: 'op-restore-0003' } });
  const rbAllowed = await srv.call('POST', `${B}/view/rollback`, { ...mgr, body: { to: vWithOld, base: vWithUsed, note: '恢复后回滚到旧版' } });
  const rbReset = await srv.call('POST', `${B}/view/rollback`, { ...mgr, body: { to: vWithUsed, base: vWithOld, note: '切回新版继续后续测试' } });
  check(cRes7.status === 200 && rbAllowed.status === 200 && rbAllowed.json?.active_version === vWithOld && rbReset.status === 200 && rbReset.json?.active_version === vWithUsed,
    '（对照）恢复 old_orders 后回滚到该旧版视图放行', { restore: cRes7.status, rbAllowed: rbAllowed.status, active: rbAllowed.json?.active_version, rbReset: rbReset.status });

  console.log('十一、只改说明（#1287）');
  {
    const nd = await srv.call('PUT', `${B}/datasets/note_orders`, { ...mgr, body: { ...def, description: '原来的说明' } });
    const ndRows = await fetch(srv.base + `${B}/datasets/note_orders/rows?op=append`, { method: 'POST', headers: { ...REMOTE, ...same, cookie: `session_id=${SESSIONS.alpha}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id: 1, region: '东' }]) });
    const nameOf = async (n) => (await srv.call('GET', `${B}/datasets`, mgr)).json?.datasets?.find((x) => x.name === n);
    const before = await nameOf('note_orders');
    check(nd.status === 200 && ndRows.status === 200 && before?.description === '原来的说明' && before?.version >= 1, '（准备）带说明的数据集和一行数据', [nd.status, ndRows.status, before]);
    const put = (body, who = mgr, n = 'note_orders', bench = 'demo') => srv.call('PUT', `/api/bench-views/${bench}/datasets/${n}/description`, { ...who, body });
    const want = { description: '别人想改的说明', base: before.version };
    // 前面授予过的那个角色，再加上读清单、读视图：能看不能定义，用来抓「改说明误挂在读动作上」
    const readMore = await srv.call('PUT', '/api/roles/op-restore-only', { body: { permissions: [{ actions: ['bench-store.dataset-lifecycle-precheck', 'bench-store.dataset-restore', 'bench-store.dataset-list', 'bench-store.view-get'] }] } });
    const noDefine = as(SESSIONS.truthyAdmin);
    const reads = await srv.call('GET', `${B}/datasets`, noDefine);
    check(readMore.status === 200 && reads.status === 200, '（准备）只能看、不能定义的角色', [readMore.status, reads.status]);
    const dd = {
      anonymous: await put(want, { headers: { ...REMOTE, ...same } }),
      token: await put(want, { headers: { ...REMOTE, ...same, 'x-admin-token': ADMIN_TOKEN } }),
      cross: await put(want, { headers: { ...REMOTE, ...cross }, session: SESSIONS.alpha }),
      staff: await put(want, nobody),
      noDefine: await put(want, noDefine),
      ghost: await put(want, nobody, 'note_orders', 'ghost'),
    };
    check(dd.anonymous.status === 401, '改说明：没登录 401', dd.anonymous.status);
    check(dd.token.status === 403, '改说明：只带管理口令 403', dd.token.status);
    check(dd.cross.status === 403, '改说明：跨站带着登录 403', dd.cross.status);
    check(dd.staff.status === 403 && dd.noDefine.status === 403, '改说明：没授予的员工、没有定义权的角色 403', [dd.staff.status, dd.noDefine.status]);
    check(dd.ghost.status === 403 && dd.ghost.text === dd.staff.text, '改说明：没权限的人问不存在的台和存在的台应答一样', [dd.ghost.text, dd.staff.text]);
    const ownerPage = { headers: { ...same }, session: SESSIONS.admin };
    const issued = await srv.call('POST', '/api/owner/personal-tokens', { ...ownerPage, body: { name: '合成令牌', scopes: ['bench:read', 'bench:write', 'view'], benches: ['demo'] } });
    const bearer = issued.json?.token ?? issued.json?.secret;
    const viaToken = await put(want, { headers: { authorization: `Bearer ${bearer}` } });
    check(issued.status === 201 && typeof bearer === 'string' && viaToken.status === 403 && viaToken.json?.error === 'personal_token_route_denied', '改说明：个人令牌不在准入清单里 403', [issued.status, viaToken.status, viaToken.text.slice(0, 120)]);
    const v = before.version;
    const shapes = [
      ['没带版本号', { description: 'x' }], ['版本号是字符串', { description: 'x', base: String(v) }], ['版本号是 0', { description: 'x', base: 0 }],
      ['说明不是字符串', { description: 5, base: v }], ['没带说明', { base: v }], ['超过 1000 字', { description: 'x'.repeat(1001), base: v }],
      ['顺手带列定义', { description: 'x', base: v, columns: [{ name: 'id', type: 'integer', label: '编号' }] }], ['整个是数组', [{ description: 'x', base: v }]],
    ];
    const shapeBad = [];
    for (const [label, body] of shapes) { const x = await put(body); if (x.status !== 400) shapeBad.push([label, x.status]); }
    check(shapeBad.length === 0, '改说明：写法不对的请求一律 400', shapeBad);
    const long = await put({ description: 'x'.repeat(1040), base: v });
    check(long.status === 400 && /这一份有 1040 个，至少要减掉 40 个/.test(long.text), '改说明：写长了报出要减掉几个', [long.status, long.text.slice(0, 160)]);
    const missing = await put({ description: 'x', base: 1 }, mgr, 'ghost_ds');
    const badName = await put({ description: 'x', base: 1 }, mgr, 'Bad-Name');
    check(missing.status === 404 && badName.status === 400, '改说明：没有这个数据集 404，名字写法不对 400', [missing.status, badName.status]);
    const oldBase = await put({ description: '照着旧版改的', base: v + 1 });
    check(oldBase.status === 409 && /请刷新后再改/.test(oldBase.text), '改说明：版本对不上 409', [oldBase.status, oldBase.text.slice(0, 120)]);
    const untouched = await nameOf('note_orders');
    check(JSON.stringify(untouched) === JSON.stringify(before), '改说明：上面每一条被拒之后定义原样', untouched);
    const done = await put({ description: '  用途：对账\n维护方：数据组  ', base: v });
    const after = await nameOf('note_orders');
    check(done.status === 200 && done.json?.version === v + 1 && done.json?.unchanged !== true && after?.description === '用途：对账\n维护方：数据组' && after?.version === v + 1, '改说明：成功，去掉首尾空白，版本加一', [done.status, done.json, after]);
    check(JSON.stringify([after?.title, after?.columns, after?.key]) === JSON.stringify([before.title, before.columns, before.key]), '改说明：标题、列、主键一字不动', after);
    const qn = await srv.call('POST', `${B}/query`, { ...mgr, body: { query: { dataset: 'note_orders', sort: [{ col: 'id' }] } } });
    check(qn.status === 200 && JSON.stringify(qn.json).includes('东'), '改说明：数据还在', qn.text.slice(0, 160));
    const again = await put({ description: '用途：对账\n维护方：数据组', base: v + 1 });
    check(again.status === 200 && again.json?.unchanged === true && again.json?.version === v + 1, '改说明：内容没变不记新版本', [again.status, again.json]);
    const replay = await put({ description: '第二个人照着旧页面改', base: v });
    check(replay.status === 409 && (await nameOf('note_orders'))?.description === '用途：对账\n维护方：数据组', '改说明：后到的人拿着旧版本，不覆盖', replay.status);
    const cleared = await put({ description: '', base: v + 1 });
    check(cleared.status === 200 && cleared.json?.version === v + 2 && (await nameOf('note_orders'))?.description === '', '改说明：允许清空', [cleared.status, cleared.json]);
    const canMgr = await srv.call('GET', `${B}/retired-datasets`, mgr);
    const canNot = await srv.call('GET', `${B}/retired-datasets`, noDefine);
    check(canMgr.json?.can?.describe === true && canNot.status === 200 && canNot.json?.can?.describe === false, '页面拿到「能不能改说明」，和路由判权一致', [canMgr.json?.can, canNot.status, canNot.json?.can]);
    const pn = await pre('note_orders', mgr);
    const cn = await conf({ ticket: pn.json?.ticket, confirm_name: 'note_orders', reason: '合成：退役后不能改说明', operation_id: 'op-retire-note-0001' }, mgr, 'note_orders');
    const onRetired = await put({ description: '给退役的改说明', base: v + 2 });
    check(cn.status === 200 && onRetired.status === 409, '改说明：已退役的数据集 409', [pn.status, cn.status, onRetired.status, onRetired.text.slice(0, 120)]);
  }

  console.log('八、预检的阻断（直接往台库里造夹具：报告绑定、公共区列）');
  const benchDbPath = (() => {
    const walk = (dir) => readdirSync(dir).flatMap((n) => { const f = join(dir, n); return statSync(f).isDirectory() ? walk(f) : [f]; });
    return walk(srv.data).filter((f) => /\.(db|sqlite)$/.test(f) && !f.endsWith('workbench-market.db')).find((f) => { try { const x = new DatabaseSync(f, { timeout: 5000 }); const ok = !!x.prepare("SELECT 1 FROM sqlite_master WHERE name = 'bs_dataset_catalog'").get(); x.close(); return ok; } catch { return false; } });
  })();
  check(!!benchDbPath, '（准备）找到台库文件', benchDbPath);
  const bdb = new DatabaseSync(benchDbPath, { timeout: 10000 });
  bdb.function('bench_protocol_v2', { deterministic: true }, () => 1); // 台库的协议守卫触发器要这个函数（和 bench-store-core.ts 同一写法）
  bdb.exec('CREATE TABLE IF NOT EXISTS bs_report_bindings (dimension_id TEXT NOT NULL, version INTEGER NOT NULL, template_version INTEGER NOT NULL, slots TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (dimension_id, version))');
  const bindReport = (dim, slots) => bdb.prepare('INSERT INTO bs_report_bindings (dimension_id, version, template_version, slots, created_by, created_at) VALUES (?, 1, 1, ?, ?, ?)').run(dim, JSON.stringify(slots), 'user:alpha', 1893456000000);
  // 表单块（dataset 字段）引用数据集：预检同样阻断，位置带块序号（不只认取数块的 query.dataset）
  const dpf = await srv.call('PUT', `${B}/datasets/form_orders`, { ...mgr, body: def });
  const curView = await srv.call('GET', `${B}/view`, mgr);
  const withForm = { ...doc, title: '台三版', views: [{ ...doc.views[0], blocks: [...doc.views[0].blocks, { type: 'form', dataset: 'form_orders', fields: ['id', 'region'] }] }] };
  const pv = await srv.call('PUT', `${B}/view`, { ...mgr, body: { doc: withForm, base: curView.json?.view?.active_version, note: '加表单块引用 form_orders' } });
  const rf = await pre('form_orders', mgr);
  check(dpf.status === 200 && pv.status === 200 && rf.status === 200 && rf.json?.ticket === undefined && rf.json?.blockers?.some((x) => x.kind === 'view' && x.view === 'v' && x.block === 1), '表单块引用的数据集：预检列出视图阻断（块 1），不发票', { pv: pv.status, body: rf.text.slice(0, 200) });
  // (a) 现行报告绑定的槽指向 used_orders 的那个块：预检要列出报告阻断（同时仍有视图阻断），不发票
  bindReport('monthly', { orders: { view: 'v', block: 0, params: {}, columns: {} } });
  const ra = await pre('used_orders', mgr);
  check(ra.status === 200 && ra.json?.ticket === undefined && ra.json?.blockers?.some((x) => x.kind === 'report' && x.dimension === 'monthly' && x.reason === undefined) && ra.json?.blockers?.some((x) => x.kind === 'view'), '现行报告绑定引用它：预检列出报告阻断（含维度），不发票', ra.text.slice(0, 260));
  const rb = await pre('old_orders', mgr);
  check(rb.status === 200 && typeof rb.json?.ticket === 'string' && !rb.json?.blockers?.some((x) => x.kind === 'report'), '（对照）绑定没指向它的数据集：没有报告阻断，照常发票', rb.text.slice(0, 200));
  // (c) 公共区数据集（带系统来源列）：首版不退役，预检阻断
  const dp = await srv.call('PUT', `${B}/datasets/pub_orders`, { ...mgr, body: def });
  const cat = bdb.prepare("SELECT columns FROM bs_dataset_catalog WHERE name = 'pub_orders'").get();
  const cols = JSON.parse(String(cat.columns)); cols.push({ name: '_area', type: 'text', label: '写入方领域', required: true, system: true });
  bdb.prepare("UPDATE bs_dataset_catalog SET columns = ? WHERE name = 'pub_orders'").run(JSON.stringify(cols));
  const rd2 = await pre('pub_orders', mgr);
  check(dp.status === 200 && rd2.status === 200 && rd2.json?.ticket === undefined && rd2.json?.blockers?.some((x) => x.kind === 'public_area' && x.reason === 'public_area_not_retirable'), '公共区数据集：预检以 public_area_not_retirable 阻断，不发票', rd2.text.slice(0, 260));
  // (d) 同一账号未用的票攒到上限：路由回 429，不再发票
  let tooMany = null, issued = 0;
  for (let i = 0; i < 15 && !tooMany; i++) { const x = await pre('old_orders', mgr); if (x.status === 429) tooMany = x; else if (x.json?.ticket) issued++; }
  check(!!tooMany && tooMany.json?.error === 'retire_ticket_limit' && issued <= 10, '未用的票攒满：预检回 429 retire_ticket_limit，不再发票（最多 10 张）', { issued, got: tooMany?.status });

  // (b) 读不出的报告槽（放在最后：报告绑定表是只追加的，造了就删不掉，之后 old_orders 的预检都会被它挡住）：也算阻断（解析失败继续阻断退役），标 unresolvable
  bindReport('broken', { x: { view: 'no-such-view', block: 9, params: {}, columns: {} } });
  const rc = await pre('old_orders', mgr);
  check(rc.status === 200 && rc.json?.ticket === undefined && rc.json?.blockers?.some((x) => x.kind === 'report' && x.dimension === 'broken' && x.reason === 'unresolvable'), '现行报告槽读不出来：预检以 unresolvable 阻断，不发票', rc.text.slice(0, 260));
  bdb.close();

  console.log('十、删台与按台授权（#452 G2）：删台被拒时授权原样，删成功才当场剔、只剔这张台');
  {
    const AT = { headers: { 'x-admin-token': ADMIN_TOKEN } };
    const grantsOf = async (id) => ((await srv.call('GET', '/api/mcp/sessions', AT)).json ?? []).find((x) => x.id === id)?.grants ?? null;
    const card = await srv.call('POST', '/api/workbenches', { ...AT, body: { name: 'g2-card', url: 'http://127.0.0.1:9/g2/', type: 'web', description: '用途·g2 挂卡台' } });
    const cid = card.json?.id;
    const bv = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'g2gated', title: 'g2', workbench_id: cid } });
    const ds = await srv.call('PUT', '/api/bench-views/g2gated/datasets/t', { ...mgr, body: def });
    check(Number.isInteger(cid) && bv.status === 201 && ds.status === 200, '（准备）卡片挂着有数据定义的台', [card.status, bv.status, ds.status]);
    const ses = await srv.call('POST', '/api/mcp/sessions', { ...AT, body: { name: 'g2-holder' } });
    const sid = ses.json?.id;
    const put = await srv.call('PUT', `/api/mcp/sessions/${sid}/grants`, { ...AT, body: { grants: ['workbench_list', `workbench_vars_get@${cid}`] } });
    // 号的前缀相同的陈旧授权（@<cid>0 指向不存在的台）：直接写库造，剔除只认解析出的台号，不能按前缀连带剔掉
    const prefixTwin = `workbench_vars_get@${cid}0`;
    db.prepare('UPDATE mcp_sessions SET grants = ? WHERE id = ?').run(JSON.stringify(['workbench_list', `workbench_vars_get@${cid}`, prefixTwin]), sid);
    const held = ['workbench_list', `workbench_vars_get@${cid}`, prefixTwin];
    check(put.status === 200 && JSON.stringify(await grantsOf(sid)) === JSON.stringify(held), '（准备）会话持有全局授权、这张台、号前缀相同的另一张台', [put.status, await grantsOf(sid)]);
    const auditN = () => Number(db.prepare("SELECT COUNT(*) AS n FROM mcp_grant_audit WHERE actor = 'system:workbench-delete'").get().n);
    const n0 = auditN();
    const noConfirm = await srv.call('DELETE', `/api/workbenches/${cid}`, AT);
    check(noConfirm.status === 409 && JSON.stringify(await grantsOf(sid)) === JSON.stringify(held) && auditN() === n0, '本机不带确认删有数据的台：409，授权原样、不写审计', [noConfirm.status, noConfirm.text.slice(0, 100)]);
    const remoteToken = await srv.call('DELETE', `/api/workbenches/${cid}`, { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN }, body: { confirm_bench_data: true } });
    check(remoteToken.status === 409 && JSON.stringify(await grantsOf(sid)) === JSON.stringify(held) && auditN() === n0, '远端只带管理口令删（无权删有数据的台）：409，授权原样、不写审计', [remoteToken.status, remoteToken.text.slice(0, 100)]);
    const okDel = await srv.call('DELETE', `/api/workbenches/${cid}`, { ...AT, body: { confirm_bench_data: true } });
    check(okDel.status === 200 && JSON.stringify(await grantsOf(sid)) === JSON.stringify(['workbench_list', prefixTwin]) && auditN() === n0 + 1,
      '带确认删成功：只剔 @这张台，全局授权和号前缀相同的另一张台原样；写一行审计', [okDel.status, await grantsOf(sid), auditN() - n0]);
    // 剔除失败不让删台失败：审计写不进去 → 剔除整段回滚，删台照样 200，授权原样
    const plain = await srv.call('POST', '/api/workbenches', { ...AT, body: { name: 'g2-plain', url: 'http://127.0.0.1:9/g2p/', type: 'web', description: '用途·g2 普通台' } });
    const pid = plain.json?.id;
    const ses2 = await srv.call('POST', '/api/mcp/sessions', { ...AT, body: { name: 'g2-holder-2' } });
    await srv.call('PUT', `/api/mcp/sessions/${ses2.json?.id}/grants`, { ...AT, body: { grants: [`workbench_vars_get@${pid}`] } });
    db.exec("CREATE TRIGGER g2_prune_fail BEFORE INSERT ON mcp_grant_audit WHEN NEW.actor = 'system:workbench-delete' BEGIN SELECT RAISE(ABORT, 'g2 prune fail'); END;");
    let failDel;
    try { failDel = await srv.call('DELETE', `/api/workbenches/${pid}`, AT); } finally { db.exec('DROP TRIGGER g2_prune_fail'); }
    check(failDel.status === 200 && JSON.stringify(await grantsOf(ses2.json?.id)) === JSON.stringify([`workbench_vars_get@${pid}`]),
      '剔除失败（审计写不进去）：删台照样 200，剔除整段回滚、授权原样（下次保存时再剔）', [failDel.status, await grantsOf(ses2.json?.id)]);
  }

  console.log('八（续）、占了几个位置、谁在用');
  {
    const U = '/api/bench-views/usage', put = (n, columns = def.columns) => srv.call('PUT', `${U}/datasets/${n}`, { ...mgr, body: { title: n, key: ['id'], columns } });
    const made = [(await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'usage', title: '占位台' } })).status];
    for (const n of ['shown', 'typed', 'picked', 'target', 'idle']) made.push((await put(n)).status);
    made.push((await put('lines', [...def.columns, { name: 'order_id', type: 'integer', label: '订单', ref: { dataset: 'target', column: 'id' } }, { name: 'parent', type: 'integer', label: '上级', ref: { dataset: 'lines', column: 'id' } }])).status);
    const filter = { type: 'filter-bar', fields: [{ name: 'region', kind: 'select', options: { dataset: 'picked', col: 'region' } }] };
    const doc = { title: '台', views: [
      { key: 'v', title: '总览', blocks: [filter, { type: 'table', query: { dataset: 'shown', sort: [{ col: 'id' }] } }, { type: 'stat', value: 'n', query: { dataset: 'shown', measures: [{ fn: 'count', as: 'n' }] } }] },
      { key: 'w', title: '录入', blocks: [{ type: 'form', dataset: 'typed', fields: ['id', 'region'] }, { type: 'table', query: { dataset: 'shown', sort: [{ col: 'id' }] } }] }] };
    const save = (base, d) => srv.call('PUT', `${U}/view`, { ...mgr, body: { base, note: '合成', doc: d } }), view = await save(0, doc);
    const usage = async () => (await srv.call('GET', `${U}/retired-datasets`, mgr)).json?.usage;
    const u1 = await usage();
    check(made.every((x) => [200, 201].includes(x)) && view.status === 200 && JSON.stringify(u1) === JSON.stringify({ limit: 50, used: 6, retired: 0, by: {
      picked: { views: ['总览'], datasets: [] }, shown: { views: ['总览', '录入'], datasets: [] }, typed: { views: ['录入'], datasets: [] }, target: { views: [], datasets: ['lines'] } }, before: { from: null, last: {} } }),
      '谁在用：取数块、表单、筛选条的备选值、别的数据集的引用列都算；同一个视图只记一次，指着自己的不算', [made, view.status, view.text.slice(0, 200), u1]);
    const second = await save(1, { title: '台', views: [doc.views[0]] });
    const was = (await usage())?.before, typed = was?.last?.typed;
    check(second.status === 200 && was.from === null && Object.keys(was.last).join() === 'typed' && typed.version === 1 && typed.views.join() === '录入' && typed.next?.version === 2 && typed.next.at >= typed.at,
      '没人用的：写明以前哪一版视图、在哪个视图里用过，从哪一版起不用了', [second.status, second.text.slice(0, 200), was]);
    const again = await save(2, doc);
    check(again.status === 200 && JSON.stringify((await usage())?.before) === JSON.stringify({ from: null, last: {} }), '又用上了：不再说「以前用过」', again.text.slice(0, 200));
    const drop = (n) => srv.call('POST', `${U}/datasets/${n}/drop/precheck`, mgr);
    const pt = await drop('target'), pl = await drop('lines');
    check(pt.status === 200 && JSON.stringify(pt.json?.blockers) === JSON.stringify([{ kind: 'dataset', dataset: 'lines' }]) && !pt.json?.ticket, '删除预检：别的数据集指着它，先列出来、不发票', pt.text.slice(0, 300));
    check(pl.status === 200 && pl.json?.blockers?.length === 0 && !!pl.json?.ticket, '删除预检：只有自己的列指着自己，不拦', pl.text.slice(0, 300));
    const owner = as(SESSIONS.admin), pi = await srv.call('POST', `${U}/datasets/idle/retire/precheck`, owner); // 换属主来退役：alpha 前面几节留下的票够多了，每人最多 10 张
    const off = await srv.call('POST', `${U}/datasets/idle/retire`, { ...owner, body: { ticket: pi.json?.ticket, confirm_name: 'idle', reason: '合成', operation_id: 'op-usage-0001' } });
    const u2 = await usage();
    check(off.status === 200 && u2?.used === 6 && u2.retired === 1, '退役一张：占的位置一个没少', [pi.status, off.status, off.text.slice(0, 200), u2]);
    for (let i = 7; i <= 50; i++) made.push((await put('more_' + i)).status);
    const rowed = await srv.call('POST', `${U}/datasets/more_7/rows?op=append`, { ...mgr, body: [{ id: 1, region: '东' }] });
    const full = await put('one_more'), msg = full.json?.message ?? '';
    check(made.every((x) => [200, 201].includes(x)) && rowed.status === 200 && full.status === 413 && msg.startsWith('数据集个数已到上限 50（在用 49、已退役 1，退役的也占位置），建不了新的。先删掉不用的'), '占满：第 51 张被拒，说清占了多少、怎么腾', [rowed.status, full.status, msg]);
    check(/在用的：lines、more_10、more_11、.* 等 44 个$/.test(msg) && !/shown|typed|picked|target|idle|more_7/.test(msg), '占满：点名空着又没人用的，最多列 10 个；有数据的、有人用的、已退役的不点', msg);
    const gone = await srv.call('DELETE', `${U}/datasets/more_8`, mgr), room = await put('one_more');
    check(gone.status === 200 && room.status === 200 && (await usage())?.used === 50, '删掉一张空的，马上建得了新的', [gone.status, room.status, room.text.slice(0, 120)]);
  }

  console.log('八（续二）、新建的撞上退役的');
  {
    const U = '/api/bench-views/again', columns = ['id:integer', 'region:text', 'day:date', 'amount:decimal'].map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] }));
    const put = (n) => srv.call('PUT', `${U}/datasets/${n}`, { ...mgr, body: { title: n, key: ['id'], columns } }), owner = as(SESSIONS.admin);
    await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'again', title: '再建台' } });
    await put('bills'); await put('bills_live');
    const pre = await srv.call('POST', `${U}/datasets/bills/retire/precheck`, owner);
    const off = await srv.call('POST', `${U}/datasets/bills/retire`, { ...owner, body: { ticket: pre.json?.ticket, confirm_name: 'bills', reason: '合成', operation_id: 'op-again-0001' } });
    const same = await put('bills'), near = await put('bills_2');
    check(off.status === 200 && same.status === 409 && /已退役/.test(same.json?.message) && /恢复它/.test(same.json.message) && /换一个名称/.test(same.json.message), '名称和退役的撞了：拒，说清要接着用找谁恢复、装别的就换名称', [off.status, same.text.slice(0, 260)]);
    const by = Object.fromEntries((near.json?.similar ?? []).map((x) => [x.name, x]));
    check(near.status === 200 && by.bills?.retired === true && by.bills_live && !('retired' in by.bills_live) && /标着 retired 的已经退役/.test(near.json.similar_note), '换个名称又建一张一样的：退役的那一张也点名，标着已退役，说清要先恢复', near.text.slice(0, 400));
  }

  console.log('八（再续）、谁直接查过哪张表');
  let queryAs = null;
  {
    const U = '/api/bench-views/usage', admin = { headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } };
    const mk = async (name) => { const r = await srv.call('POST', '/api/mcp/sessions', { ...admin, body: { name } }); await srv.call('PUT', `${U}/mcp-grants`, { ...mgr, body: { session: name, tools: ['dataset_query', 'dataset_list'] } }); return { headers: { authorization: `Bearer ${r.json?.token}` } }; };
    const one = await mk('reader-one'), two = await mk('reader-two');
    const mcp = (who, query) => srv.call('POST', '/mcp', { ...who, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dataset_query', arguments: { bench: 'usage', query } } } });
    const rest = (who, query) => srv.call('POST', '/api/mcp-rest/tools/dataset_query', { ...who, body: { bench: 'usage', query } });
    const reads = async () => (await srv.call('GET', `${U}/retired-datasets`, mgr)).json?.reads;
    const q = (dataset) => ({ dataset, sort: [{ col: 'id' }] }), names = (r, n) => (r?.by?.[n] ?? []).map((x) => [x.reader, x.hits]);
    const r0 = await reads();
    const shown = await srv.call('GET', `${U}/render`, mgr);
    check(r0 && Object.keys(r0.by).length === 0 && shown.status === 200 && Object.keys((await reads()).by).length === 0, '还没人直接查：是空的；打开视图不算', [r0, shown.status]);
    const t0 = Date.now(), got = [await mcp(one, q('shown')), await mcp(one, q('shown')), await rest(one, q('shown')), await srv.call('POST', `${U}/query`, { ...mgr, body: { query: q('typed') } })];
    const r1 = await reads(), row = r1.by.shown?.[0];
    check(got.every((x) => x.status === 200 && !/"isError":true/.test(x.text)) && JSON.stringify([names(r1, 'shown'), names(r1, 'typed')]) === JSON.stringify([[['mcp:reader-one', 3]], [['user:alpha', 1]]]), '会话从 MCP、REST 查，人从接口查，都记到那张表、那个人名下，次数对', [got.map((x) => [x.status, x.text.slice(0, 160)]), r1]);
    check(row?.last_at >= t0 && row.last_at <= Date.now() && Number.isSafeInteger(r1.since) && r1.since <= row.last_at, '最近一次的时刻是真的；从什么时候记起也给了', [t0, r1]);
    const bad = [await rest(one, q('no_such')), await rest(one, { dataset: 'picked', select: ['nope'] }), await rest(one, { dataset: 'more_7', filter: [{ col: 'id', op: '??', value: 1 }] })];
    await sleep(5); await rest(two, q('shown'));
    const r2 = await reads();
    check(bad.every((x) => x.status >= 400) && JSON.stringify(Object.keys(r2.by).sort()) === '["shown","typed"]', '没查成的不记（没有这张表、没有这一列、比较符不对）', [bad.map((x) => x.status), Object.keys(r2.by)]);
    check(JSON.stringify(names(r2, 'shown')) === JSON.stringify([['mcp:reader-two', 1], ['mcp:reader-one', 3]]), '几个会话都查过：最近的在前', r2.by.shown);
    await sleep(5); await rest(one, q('shown'));
    const r3 = await reads(), was = r2.by.shown[1];
    check(JSON.stringify(names(r3, 'shown')) === JSON.stringify([['mcp:reader-one', 4], ['mcp:reader-two', 1]]) && r3.by.shown[0].last_at > was.last_at && r3.since === r1.since, '写过库以后又查一次：次数接着加，最近一次跟着变，从什么时候记起不变', [was, r3]);
    const other = (await srv.call('GET', `${B}/retired-datasets`, mgr)).json?.reads;
    check(other && !Object.keys(other.by).some((n) => ['shown', 'typed'].includes(n)), '只说这个台的，别的台的不混进来', other);
    queryAs = () => rest(two, q('shown'));
  }

  console.log('九、确认票模块（到期、只用一次、绑定、数量上限）');
  const { issueRetireTicket, takeRetireTicket, RETIRE_TICKET_TTL_MS } = await import('../server/src/dataset-retire-tickets.ts');
  const bind = (o = {}) => ({ action: 'retire', actor: 'user:u1', bench: 'demo', benchCreatedAt: 1, dataset: 'ds', contextSha256: 'c1', ...o });
  const i1 = issueRetireTicket(bind(), 1000);
  check(takeRetireTicket(i1.ticket, bind(), 1000 + 1) === i1.ref && takeRetireTicket(i1.ticket, bind(), 1000 + 2) === null, '票用一次就作废', i1.ref);
  const i2 = issueRetireTicket(bind(), 1000);
  check(takeRetireTicket(i2.ticket, bind(), 1000 + RETIRE_TICKET_TTL_MS) === null, '到期的票不收（到期时刻整点就算过期）');
  const i3 = issueRetireTicket(bind(), 1000);
  check(takeRetireTicket(i3.ticket, bind(), 1000 + RETIRE_TICKET_TTL_MS - 1) === i3.ref, '到期前一毫秒还收');
  const i4 = issueRetireTicket(bind(), 5000);
  check(takeRetireTicket(i4.ticket, bind({ actor: 'user:u2' }), 5001) === null && takeRetireTicket(i4.ticket, bind({ action: 'restore' }), 5001) === null && takeRetireTicket(i4.ticket, bind({ dataset: 'other' }), 5001) === null
    && takeRetireTicket(i4.ticket, bind({ contextSha256: 'c2' }), 5001) === null && takeRetireTicket(i4.ticket, bind({ bench: 'b2' }), 5001) === null && takeRetireTicket(i4.ticket, bind({ benchCreatedAt: 2 }), 5001) === null, '换人、换动作、换数据集、换上下文、换台、同名台重建：都不收');
  check(takeRetireTicket(i4.ticket, bind(), 5002) === i4.ref, '对不上的尝试不烧掉有效票');
  const many = Array.from({ length: 10 }, () => issueRetireTicket(bind({ actor: 'user:cap' }), 9000));
  check(many.every(Boolean) && issueRetireTicket(bind({ actor: 'user:cap' }), 9000) === null && issueRetireTicket(bind({ actor: 'user:other' }), 9000) !== null, '每个账号最多 10 张未用的票，第 11 张拒；别的账号不受影响');
  check(takeRetireTicket('short', bind(), 9001) === null && takeRetireTicket(undefined, bind(), 9001) === null && takeRetireTicket('x'.repeat(200), bind(), 9001) === null, '票的写法不对：不收');

  console.log('最后、正常退出时，攒着没写的一起写进库');
  {
    const last = await queryAs(), exited = new Promise((r) => child.once('exit', r)); // 一分钟内的记录还在内存里
    const inDb = () => { const db = srv.db(); try { return db.prepare("SELECT reader, hits FROM bench_dataset_reads WHERE bench = 'usage' AND dataset = 'shown' ORDER BY reader").all().map((x) => [x.reader, Number(x.hits)]); } finally { db.close(); } };
    const before = inDb();
    child.kill('SIGTERM'); await Promise.race([exited, sleep(12000)]);
    check(last.status === 200 && JSON.stringify([before, inDb()]) === JSON.stringify([[['mcp:reader-one', 4], ['mcp:reader-two', 1]], [['mcp:reader-one', 4], ['mcp:reader-two', 2]]]), '退出前那一次也在库里；平时不是查一次写一次', [last.status, before, inDb()]);
  }

  console.log(`dataset-retire-routes-test: ${pass} passed / ${fail} failed`);
} catch (e) {
  check(false, '没跑完', String(e?.stack ?? e));
  console.log(`dataset-retire-routes-test: ${pass} passed / ${fail} failed`);
} finally {
  try { child?.kill('SIGTERM'); } catch { /* 已退出 */ }
  await sleep(300);
  try { rmSync(OUT, { recursive: true, force: true }); } catch { /* 留着也行 */ }
  process.exit(fail ? 1 : 0);
}
