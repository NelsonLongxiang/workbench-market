#!/usr/bin/env node
/**
 * #1015 剩余缺口的工程件：退役态数据集的显式物理清理通道（retirePurge / DELETE /datasets/:name/retired）。
 *
 * 口径（保留期、权限档）是属主裁定项，本片不代裁：
 *   WM_RETIRE_PURGE_AFTER_MS 缺省 null —— 未配置时这条通道永远拒绝（fail-closed）；
 *   配了以后也要数据集「退役满这个时长」才放行（按 bs_dataset_operations 里最近一次 retire 回执的 at）。
 *   权限档暂沿用 dataset-drop 的 { global: "decide" }，代码注释标注「待属主定口径」。
 *
 *   一、active 数据集调 purge：409（只清退役态）
 *   二、未配置 WM_RETIRE_PURGE_AFTER_MS：退役态调 purge 也拒（fail-closed）
 *   三、配了时长：退役未满拒；引用解掉后、满期放行
 *   四、别的数据集 ref 指它：拒并点名；解除后可走
 *   五、成功：快照在（reason=purge）、变更记录 dataset.purge、计数减少
 *   六、同名重建 + restore 那份快照：数据回来
 *
 * 用法：node scripts/dataset-retire-purge-test.mjs
 */
import { createServer } from 'node:net';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT = join(ROOT, 'tmp', `retire-purge-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const ADMIN_TOKEN = 'synthetic-bench-dept-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.71' };
let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}（${typeof detail === 'string' ? detail : JSON.stringify(detail)}）`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

let child = null;
async function boot(extraEnv = {}) {
  const port = await freePort();
  const data = extraEnv.PURGE_REUSE_DIR || join(OUT, 'data-' + port), home = join(OUT, 'home-' + port), ext = join(OUT, 'ext-' + port);
  for (const dir of [data, home, ext]) mkdirSync(dir, { recursive: true });
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, WM_BENCH_VIEWS: 'on', WM_EXTENSIONS_DIR: ext }, extraEnv);
  delete env.PURGE_REUSE_DIR;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = "";
  child.stdout.on('data', (x) => { log += String(x); });
  child.stderr.on('data', (x) => { log += String(x); });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (const deadline = Date.now() + 40000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`隔离实例没起来：${log.trim().split("\n").slice(-4).join(" | ") || "没有输出"}`);
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, text, json };
  };
  return { base, host: new URL(base).host, data, call };
}

function finish(code) {
  try { if (child) child.kill(); } catch { /* 已经退了 */ }
  rmSync(OUT, { recursive: true, force: true });
  console.log(`dataset-retire-purge: ${pass} passed / ${fail} failed`);
  process.exit(code ?? (fail ? 1 : 0));
}

async function main() {
  // same-origin 头要带真实主机（端口每次随机）：origin 写死会被跨站拦截
  const sameFor = (srv) => ({ origin: `http://${srv.host}`, "sec-fetch-site": "same-origin" });
  // 实例一：没配 WM_RETIRE_PURGE_AFTER_MS（缺省 null）—— 通道 fail-closed
  const srv = await boot();
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv.call('GET', '/api/auth/viewer', { session: s });
  const same = sameFor(srv);
  const as = (s) => ({ headers: { ...REMOTE, ...same }, session: s });
  const grant = async (principal, role) => { const g = await srv.call('POST', '/api/grants', { body: { principal, role, scope: '*', reason: '合成：purge' } }); const id = g.json?.grant?.id; await srv.call('POST', `/api/grants/${id}/submit`); return (await srv.call('POST', `/api/grants/${id}/approve`)).status; };
  check((await grant('user:alpha', 'management')) === 200, '（准备）alpha 拿到管理层授予', '');
  const mgr = as(SESSIONS.alpha);
  const B = '/api/bench-views/demo';
  let r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo', title: '示例台' } });
  check(r.status === 201, '（准备）建台', r.text.slice(0, 120));
  const def = { title: '订单', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'region', type: 'text', label: '地区' }] };
  r = await srv.call('PUT', `${B}/datasets/old_orders`, { ...mgr, body: def });
  check(r.status === 200, '（准备）定义数据集', r.text.slice(0, 120));
  const wr = await fetch(`${srv.base}${B}/datasets/old_orders/rows?op=append`, { method: 'POST', headers: { ...REMOTE, ...same, cookie: `session_id=${SESSIONS.alpha}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id: 1, region: '东' }, { id: 2, region: '西' }]) });
  check(wr.status === 200, '（准备）写两行', wr.status);
  const p1 = await srv.call('POST', `${B}/datasets/old_orders/retire/precheck`, mgr);
  check(p1.status === 200 && typeof p1.json?.ticket === 'string', '（准备）退役预检发票', p1.text.slice(0, 160));
  const done = await srv.call('POST', `${B}/datasets/old_orders/retire`, { ...mgr, body: { ticket: p1.json.ticket, confirm_name: 'old_orders', reason: '合成：废弃', operation_id: 'op-purge-0001' } });
  check(done.status === 200 && done.json?.state === 'retired', '（准备）退役成功', done.text.slice(0, 160));

  console.log('一、active 数据集调 purge：409（只清退役态）');
  r = await srv.call('POST', '/api/bench-views', { ...mgr, body: { slug: 'demo2', title: '示例台2' } });
  check(r.status === 201, '（准备）第二个台', r.status);
  r = await srv.call('PUT', '/api/bench-views/demo2/datasets/live_ds', { ...mgr, body: def });
  check(r.status === 200, '（准备）active 数据集', r.status);
const redActive = await srv.call('DELETE', '/api/bench-views/demo2/datasets/live_ds/retired', { ...mgr, body: { confirm_name: 'live_ds', reason: '合成：active 拒' } });
  check(redActive.status === 409 && /只有退役中的/.test(redActive.text), 'active 数据集调 purge：409 且点名「只有退役中的」（不靠后面的回执检查兜底）', redActive.status + ' ' + redActive.text.slice(0, 130));

  console.log('二、未配置 WM_RETIRE_PURGE_AFTER_MS：退役态也拒（fail-closed）');
const redNull = await srv.call('DELETE', `${B}/datasets/old_orders/retired`, { ...mgr, body: { confirm_name: 'old_orders', reason: '合成：fail-closed' } });
  check(redNull.status === 409 && /未配置保留期/.test(redNull.text), '未配置时长：退役态 purge 被拒（fail-closed）', redNull.status + ' ' + redNull.text.slice(0, 130));

  await new Promise((r2) => { child.kill(); setTimeout(r2, 500); });

  // 实例二：配 WM_RETIRE_PURGE_AFTER_MS —— 覆盖三、四、五、六
  const srv2 = await boot({ WM_RETIRE_PURGE_AFTER_MS: '3600000' });
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta]) await srv2.call('GET', '/api/auth/viewer', { session: s });
  const same2 = sameFor(srv2);
  const as2 = (s) => ({ headers: { ...REMOTE, ...same2 }, session: s });
  const grant2 = async (principal, role) => { const g = await srv2.call('POST', '/api/grants', { body: { principal, role, scope: '*', reason: '合成：purge' } }); const id = g.json?.grant?.id; await srv2.call('POST', `/api/grants/${id}/submit`); return (await srv2.call('POST', `/api/grants/${id}/approve`)).status; };
  check((await grant2('user:alpha', 'management')) === 200, '（准备2）alpha 管理层', '');
  const mgr2 = as2(SESSIONS.alpha);
  let r2 = await srv2.call('POST', '/api/bench-views', { ...mgr2, body: { slug: 'demo', title: '示例台' } });
  r2 = await srv2.call('POST', '/api/bench-views', { ...mgr2, body: { slug: 'other', title: '另一台' } });
  const defSpecs = { title: '订单', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'region', type: 'text', label: '地区' }] };
  r2 = await srv2.call('PUT', '/api/bench-views/demo/datasets/old_orders', { ...mgr2, body: defSpecs });
  check(r2.status === 200, '（准备2）定义数据集', r2.status);
  const wr2 = await fetch(`${srv2.base}/api/bench-views/demo/datasets/old_orders/rows?op=append`, { method: 'POST', headers: { ...REMOTE, ...same2, cookie: `session_id=${SESSIONS.alpha}`, 'content-type': 'application/json' }, body: JSON.stringify([{ id: 1, region: '东' }]) });
  check(wr2.status === 200, '（准备2）写一行', wr2.status);
  const p2 = await srv2.call('POST', '/api/bench-views/demo/datasets/old_orders/retire/precheck', mgr2);
  const d2 = await srv2.call('POST', '/api/bench-views/demo/datasets/old_orders/retire', { ...mgr2, body: { ticket: p2.json?.ticket, confirm_name: 'old_orders', reason: '合成：废弃', operation_id: 'op-purge-1001' } });
  check(d2.status === 200 && d2.json?.state === 'retired', '（准备2）old_orders 退役', d2.text.slice(0, 160));

  console.log('四、别的数据集 ref 指它：拒并点名；解除后可走');
  const refDef = { title: '引用方', key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }, { name: 'old_ref', type: 'text', label: '引用', ref: { dataset: 'old_orders', column: 'region' } }] };
  const rd = await srv2.call('PUT', '/api/bench-views/demo/datasets/referrer', { ...mgr2, body: refDef });
  check(rd.status === 200, '（四）建 referrer（ref 指向 old_orders）', rd.text.slice(0, 160));
const refPurge = await srv2.call('DELETE', '/api/bench-views/demo/datasets/old_orders/retired', { ...mgr2, body: { confirm_name: 'old_orders', reason: '合成：有引用' } });
  check(refPurge.status === 409 && /referrer/.test(refPurge.text), '（四）别的数据集 ref 指它：拒并点名', refPurge.status + ' ' + refPurge.text.slice(0, 140));
  const dropRef = await srv2.call('DELETE', '/api/bench-views/demo/datasets/referrer', mgr2);
  check(dropRef.status === 200, '（四）删掉 referrer，解除引用', dropRef.status);

  console.log('三、配了时长：退役未满拒');
const early = await srv2.call('DELETE', '/api/bench-views/demo/datasets/old_orders/retired', { ...mgr2, body: { confirm_name: 'old_orders', reason: '合成：未满' } });
  const wrongName = await srv2.call('DELETE', '/api/bench-views/demo/datasets/old_orders/retired', { ...mgr2, body: { confirm_name: 'other', reason: '合成：错名' } });
  check(wrongName.status === 400 && /复述数据集名/.test(wrongName.text), '（二）错名 confirm：400 且点名复述', wrongName.status + ' ' + wrongName.text.slice(0, 120));
  const noReason = await srv2.call('DELETE', '/api/bench-views/demo/datasets/old_orders/retired', { ...mgr2, body: { confirm_name: 'old_orders' } });
  check(noReason.status === 400 && /理由/.test(noReason.text), '（二）缺 reason：400 且点名理由（不是落在保留期的 409 上）', noReason.status + ' ' + noReason.text.slice(0, 110));
  check(early.status === 409 && /退役未满保留期/.test(early.text), '退役未满 1 小时：purge 被拒', early.status + ' ' + early.text.slice(0, 140));

  console.log('（权限）只有台管理员能清：普通员工、有「做」没有「拍板」的、管理口令都 403，数据集原样');
  for (const s2 of [SESSIONS.admin, SESSIONS.beta, SESSIONS.strasse]) await srv2.call('GET', '/api/auth/viewer', { session: s2 });
  check((await grant2('user:beta', 'member')) === 200 && (await grant2('user:strasse', 'dept-member')) === 200, '（准备2）beta 是普通员工、strasse 是有「做」没有「拍板」的部门成员', '');
  const purgeAs = (who) => srv2.call('DELETE', '/api/bench-views/demo/datasets/old_orders/retired', { ...who, body: { confirm_name: 'old_orders', reason: '合成：越权' } });
  const pMember = await purgeAs(as2(SESSIONS.beta)), pStaff = await purgeAs(as2(SESSIONS.strasse)), pToken = await purgeAs({ headers: { ...REMOTE, 'x-admin-token': ADMIN_TOKEN } });
  check(pMember.status === 403 && pStaff.status === 403 && pToken.status === 403, '（权限）普通员工、有「做」没有「拍板」的、管理口令清理：都 403', { member: pMember.status, staff: pStaff.status, token: pToken.status });
  const noAuth = await srv2.call('DELETE', '/api/bench-views/demo/datasets/old_orders/retired', { headers: { ...REMOTE, ...same2 }, body: { confirm_name: 'old_orders', reason: '合成：未登录' } });
  check(noAuth.status === 401 || noAuth.status === 403, '（权限）没登录清理：被拒', noAuth.status);

  console.log('（只对退役态）退役后恢复、再调 purge：409 点名「只有退役中的」');
  const cyc = async (action, name, opId) => {
    const pre = await srv2.call('POST', `/api/bench-views/demo/datasets/${name}/${action}/precheck`, mgr2);
    return srv2.call('POST', `/api/bench-views/demo/datasets/${name}/${action}`, { ...mgr2, body: { ticket: pre.json?.ticket, confirm_name: name, reason: '合成：来回', operation_id: opId } });
  };
  check((await srv2.call('PUT', '/api/bench-views/demo/datasets/flip_ds', { ...mgr2, body: defSpecs })).status === 200, '（准备2）flip_ds 定义', '');
  const f1 = await cyc('retire', 'flip_ds', 'op-purge-2001'), f2 = await cyc('restore', 'flip_ds', 'op-purge-2002');
  check(f1.status === 200 && f2.status === 200 && f2.json?.state === 'active', '（准备2）flip_ds 退役后恢复成 active', { retire: f1.status, restore: f2.status + ' ' + f2.text.slice(0, 100) });
  const flipPurge = await srv2.call('DELETE', '/api/bench-views/demo/datasets/flip_ds/retired', { ...mgr2, body: { confirm_name: 'flip_ds', reason: '合成：恢复后清理' } });
  check(flipPurge.status === 409 && /只有退役中的/.test(flipPurge.text), '退役后恢复成 active：purge 被拒，点名「只有退役中的」（它有旧退役回执，不能靠回执检查兜底）', flipPurge.status + ' ' + flipPurge.text.slice(0, 130));

  // 把退役回拨 2 小时（合成夹具：直接改台库里回执的 at），模拟「已满」
  await new Promise((r3) => { child.kill(); setTimeout(r3, 500); });
  const { DatabaseSync } = await import("node:sqlite");
  const dbPath = join(srv2.data, 'bench-stores', 'demo.sqlite');
  check(existsSync(dbPath), "（夹具）台库文件在", dbPath);
  const db2 = new DatabaseSync(dbPath);
  const n = db2.prepare("UPDATE bs_dataset_operations SET at = at - 7200000 WHERE operation_id = ?").run("op-purge-1001").changes;
  db2.close();
  check(n > 0, "（夹具）退役回执时间拨回 2 小时前", n);

  // 实例三：同一个 DATA_DIR 重启（数据延续），「已满」的 purge 应放行
  const srv3 = await boot({ WM_RETIRE_PURGE_AFTER_MS: '3600000', PURGE_REUSE_DIR: srv2.data });
  const B3 = '/api/bench-views/demo';
  for (const s of [SESSIONS.admin, SESSIONS.alpha]) await srv3.call('GET', '/api/auth/viewer', { session: s });
  const g3 = await srv3.call('POST', '/api/grants', { body: { principal: 'user:alpha', role: 'management', scope: '*', reason: '合成：purge' } });
  const g3id = g3.json?.grant?.id; await srv3.call('POST', `/api/grants/${g3id}/submit`);
  check((await srv3.call('POST', `/api/grants/${g3id}/approve`)).status === 200, '（准备3）alpha 管理层', '');
  const mgr3 = { headers: { ...REMOTE, ...sameFor(srv3) }, session: SESSIONS.alpha };

  console.log('三（续）、已满：放行');
const ok3 = await srv3.call('DELETE', `${B3}/datasets/old_orders/retired`, { ...mgr3, body: { confirm_name: 'old_orders', reason: '合成：已满，清理' } });
  check(ok3.status === 200 && ok3.json?.purged === true, '退役已满：purge 放行', ok3.status + ' ' + ok3.text.slice(0, 200));

  console.log('五、审计与计数');
  check(typeof ok3.json?.snapshot_id === 'number', '应答带快照号', ok3.json?.snapshot_id);
  check(Number.isInteger(ok3.json?.datasets_left), '应答带 datasets_left', ok3.json?.datasets_left);
  const gone = await srv3.call('GET', `${B3}/datasets/old_orders`, mgr3);
  check([404, 409].includes(gone.status), 'purge 后原数据集不可读写', gone.status);

  console.log('六、回滚通道：按 definition 重建 + restore 快照');
  const def3 = ok3.json?.definition ?? {};
  const rd2 = await srv3.call('PUT', `${B3}/datasets/old_orders`, { ...mgr3, body: { title: def3.title ?? defSpecs.title, key: def3.key ?? defSpecs.key, columns: def3.columns ?? defSpecs.columns } });
  check(rd2.status === 200, '按应答里的 definition 重建同名数据集', rd2.text.slice(0, 160));
  const rs = await srv3.call('POST', `/api/bench-views/demo/restore`, { ...mgr3, body: { snapshot_id: ok3.json?.snapshot_id } });
  check(rs.status === 200 && rs.json?.restored_from === ok3.json?.snapshot_id, 'restore 快照：数据回来', rs.status + ' ' + rs.text.slice(0, 160));
  // 必改①（评审 7495261006）：主键贯穿全链——purge 应答里的 definition、删前快照、回滚后的数据集都要带 ['id']，且回滚后按主键写行可用
  check(JSON.stringify(ok3.json?.definition?.key) === '["id"]', '（必改①）purge 应答 definition.key = ["id"]', JSON.stringify(ok3.json?.definition?.key));
  const snaps = await srv3.call('GET', `/api/bench-views/demo/datasets/old_orders/snapshots`, mgr3);
  const snapList = Array.isArray(snaps.json) ? snaps.json : snaps.json?.snapshots ?? [];
  const purgeSnap = snapList.find((s) => s.id === ok3.json?.snapshot_id);
  check(!!purgeSnap && purgeSnap.reason === 'purge', '（必改①）快照 reason=purge 在列', JSON.stringify(snapList.slice(-2)));
  const up2 = await srv3.call('POST', `/api/bench-views/demo/datasets/old_orders/rows?op=upsert`, { headers: { ...REMOTE, ...sameFor(srv3), cookie: `session_id=${SESSIONS.alpha}`, 'content-type': 'application/json' }, body: [{ id: 9, region: '北' }] });
  check(up2.status === 200, '（必改①）回滚后按主键 upsert 可用', up2.status + ' ' + up2.text.slice(0, 140));
  // 必改（复核 7497843206）：reason 是必填的理由，要进持久回执和变更记录；note 可选（上面放行的调用没带 ?note=）
  check(ok3.json?.row_count === 1, '（必改）清理应答 row_count 与退役时一致（权限用例没动到数据）', ok3.json?.row_count);
  {
    const { DatabaseSync: DB3 } = await import('node:sqlite');
    const db3 = new DB3(join(srv3.data, 'bench-stores', 'demo.sqlite'), { readOnly: true });
    const purgeRow = db3.prepare("SELECT dataset_id, reason, receipt FROM bs_dataset_operations WHERE action = 'purge' AND receipt LIKE '%old_orders%'").get();
    const retireRow = db3.prepare("SELECT dataset_id FROM bs_dataset_operations WHERE operation_id = 'op-purge-1001'").get();
    const chg = db3.prepare("SELECT note FROM bs_changes WHERE kind = 'dataset.purge' AND target = 'old_orders' ORDER BY id DESC LIMIT 1").get();
    db3.close();
    check(purgeRow?.reason === '合成：已满，清理', '（必改）持久回执 reason 就是传入的理由', purgeRow?.reason);
    check(!!purgeRow && purgeRow.dataset_id === retireRow?.dataset_id && /^[0-9a-f-]{36}$/.test(String(purgeRow.dataset_id)), '（非阻断）purge 回执的 dataset_id 是生命周期 id，与退役回执同一个（按它联表对得上）', { purge: purgeRow?.dataset_id, retire: retireRow?.dataset_id });
    check(JSON.parse(String(purgeRow?.receipt ?? '{}')).reason === '合成：已满，清理', '（必改）回执 JSON 里也带 reason', purgeRow?.receipt);
    check(/理由：合成：已满，清理/.test(String(chg?.note)) && /删前快照 #\d+/.test(String(chg?.note)), '（必改）变更记录 dataset.purge 的说明里有理由和快照号', chg?.note);
  }
}

main().then(() => finish()).catch((e) => { console.error('夹具失败：', e?.message ?? e); finish(2); });