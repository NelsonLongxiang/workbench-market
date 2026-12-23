#!/usr/bin/env node
/**
 * 作废一次流程执行（对抗组）：POST /api/sop/runs/:id/void。没办成的执行由人收掉，之后只读。
 *
 *   谁能作废：管理员（口令或会话登录）、本机命令行。上传令牌、读能力、员工、匿名、跨站、不带口令的本机页面都 403，执行照旧在跑
 *   要写原因：没写、空白、不是文字 400；没有这条 404；已经结束的 409——都不留记录
 *   作废之后：填写的内容和附件都在、读得到；记下谁、什么时候、为什么；不再列进「等你拍板」和进行中；
 *            保存、完成、上传、升级、再作废都不行
 *   派单方：收到一条 outcome=abandoned 的回执，原因里带换行也拼不出另一条机器行；人自己开的不发
 *   抢着办：完成和作废同时来、两个作废同时来，只有一个成
 *   撤销：停机后用离线命令按批次号撤销，回到进行中，内容一字不差；账上还是当时的原因；撤销过的能再作废，不发第二条回执
 *
 * 造数据、核结果都走接口；只有撤销走离线命令（它本来就是停机时用的）。身份来源是合成的，不访问外部系统。
 *   node scripts/sop-run-void-test.mjs              测本仓库
 *   node scripts/sop-run-void-test.mjs --root DIR   测另一棵目录树
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseReceipt } from '@nelsonlongxiang/dsh-open-a2a-net/receipt';
import { ghPublish, startFakeGithub } from './github-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
const OUT = join(HERE, '..', 'tmp', `sop-run-void-${process.pid}-${Date.now().toString(36)}`);
const DATA = join(OUT, 'data');
const ADMIN_TOKEN = 'sop-run-void-synthetic-admin';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `（${JSON.stringify(detail)}）`}`); };

const REMOTE = { 'x-forwarded-for': '192.0.2.44' };
const PAGE = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };
const ADMIN = { ...REMOTE, 'x-admin-token': ADMIN_TOKEN };
const SESSION_ADMIN = { ...REMOTE, ...PAGE, cookie: `session_id=${SESSIONS.admin}` };
const STEPS = 'title: 合成巡检\nsteps:\n  - key: check\n    title: 核对\n    body: <input data-field="value">\n  - key: note\n    title: 备注\n    body: <textarea data-field="value"></textarea>\n';

const receipts = [];
const peer = createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; });
  req.on('end', () => { if (req.method === 'POST' && req.url === '/a2a/direct') receipts.push(JSON.parse(b)); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
});
await new Promise((r) => peer.listen(0, '127.0.0.1', r));
const gh = await startFakeGithub();
mkdirSync(DATA, { recursive: true });

let child = null, log = '', base = '';
async function start() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: join(OUT, 'home'), DATA_DIR: DATA, NODE_ENV: 'test', PORT: String(port), WM_CONTROL_PORT: '0', ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', IDENTITY_SEAM_ROOT: ROOT, WM_GITHUB_API: gh.api };
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  for (const until = Date.now() + 40_000; ;) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* 还没起来 */ }
    if (child.exitCode !== null || Date.now() > until) throw new Error(`实例没起来：${log.slice(-800)}`);
    await sleep(200);
  }
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await Promise.race([gone, sleep(5000)]);
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await gone; }
}
async function call(method, path, headers = {}, body) {
  const form = body instanceof FormData;
  const res = await fetch(base + path, { method, headers: { ...headers, ...(body === undefined || form ? {} : { 'content-type': 'application/json' }) }, body: body === undefined || form ? body : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
  return { status: res.status, body: json, text };
}
const voidRun = (id, headers, body) => call('POST', `/api/sop/runs/${id}/void`, headers, body);
const read = (run) => call('GET', `/api/sop/runs/${run.id}`, { ...REMOTE, 'x-run-read-capability': run.cap });
const closures = async () => (await call('GET', '/api/sops/void-sop/timeline', ADMIN)).body?.closure_events ?? [];
const until = async (what) => { for (const end = Date.now() + 5000; Date.now() < end; await sleep(50)) if (await what()) return true; return false; };

async function own() {
  const r = await call('POST', '/api/sop/runs', {}, { slug: 'void-sop', started_by: '合成操作员' });
  return { id: r.body.id, cap: r.body.read_capability, token: r.body.upload_token };
}
let team = '', tasks = 0;
async function dispatched() {
  const task = `void-task-${++tasks}`;
  const r = await call('POST', '/a2a/direct', {}, { team, caller_session: 'dsh/0123void', task_id: task, context_id: `ctx-${task}`, message: JSON.stringify({ sop: { slug: 'void-sop', action: 'start' } }) });
  const s = r.body?.sop ?? {};
  return { id: s.run_id, cap: s.read_capability, token: s.upload_token, task };
}

try {
  await start();
  const pub = await ghPublish(base, gh, { slug: 'void-sop', kind: 'sop', title: '合成巡检', changelog: 'v1', files: [{ path: 'sop.yaml', content: STEPS }] }, { 'x-admin-token': ADMIN_TOKEN });
  await call('POST', '/api/sops/void-sop/publish', ADMIN, {});
  await call('POST', '/api/bindings', ADMIN, { target_type: 'sop', target_slug: 'void-sop', agent_node: 'dsh/0123void', mode: 'run', direction: 'admits', notify_url: `http://127.0.0.1:${peer.address().port}` });
  team = ((await call('GET', '/.well-known/agent-card.json')).body?.sessionTeams ?? []).find((t) => t.name === 'void-sop')?.team ?? '';
  const job = await dispatched();
  check(pub.status === 201 && Number.isInteger(job.id) && !!job.token && !!job.cap, '准备：一条别处派来的执行，带着它的上传令牌和读能力', { pub: pub.status, team, job });
  await call('PUT', `/api/sop/runs/${job.id}`, { ...REMOTE, 'x-run-upload-token': job.token }, { stepKey: 'check', value: { value: '填过的内容 "引号" 与\n换行' } });
  const fd = new FormData(); fd.append('file', new Blob(['synthetic evidence']), '证据.txt');
  await call('POST', `/api/sop/runs/${job.id}/files`, { ...REMOTE, 'x-run-upload-token': job.token }, fd);
  const before = (await read(job)).body;

  console.log('▶ 谁能作废');
  const reason = { reason: '不该成的作废' };
  const denied = {
    匿名: await voidRun(job.id, REMOTE, reason),
    这条执行自己的上传令牌: await voidRun(job.id, { ...REMOTE, 'x-run-upload-token': job.token }, reason),
    这条执行自己的读能力: await voidRun(job.id, { ...REMOTE, 'x-run-read-capability': job.cap }, reason),
    登录的员工: await voidRun(job.id, { ...REMOTE, ...PAGE, cookie: `session_id=${SESSIONS.alpha}` }, reason),
    错的口令: await voidRun(job.id, { ...REMOTE, 'x-admin-token': 'wrong' }, reason),
    带有效口令的跨站页面: await voidRun(job.id, { ...ADMIN, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' }, reason),
    本机页面不带口令: await voidRun(job.id, PAGE, reason),
  };
  for (const [who, r] of Object.entries(denied)) check(r.status === 403, `${who}：403`, { status: r.status, body: r.body });
  check((await read(job)).body?.status === 'running' && (await closures()).length === 0, '都没作废成：执行照旧在跑，没有留下记录');

  console.log('▶ 原因和对象');
  const finished = await own();
  await call('POST', `/api/sop/runs/${finished.id}/finish`, ADMIN);
  const bad = [];
  for (const body of [undefined, {}, { reason: '' }, { reason: ' \n\t ' }, { reason: ['数组'] }, { reason: { a: 1 } }, { reason: 7 }]) bad.push((await voidRun(job.id, ADMIN, body)).status);
  check(bad.every((s) => s === 400), '没写原因、空白、不是文字：400', bad);
  const gone = [(await voidRun(999999, ADMIN, reason)).status, (await voidRun(finished.id, ADMIN, reason)).status, (await voidRun('1x', ADMIN, reason)).status];
  check(gone.join() === '404,409,404', '没有这条 404；已经完成的 409；编号不合法 404', gone);
  check((await read(job)).body?.status === 'running' && (await read(finished)).body?.status === 'finished' && (await closures()).length === 0, '被拒的都没改动，也没有留下记录');

  console.log('▶ 作废一条别处派来的');
  const inbox = async (headers) => (await call('GET', '/api/attention', headers)).body?.items ?? [];
  const listed = (await inbox(ADMIN)).filter((x) => x.source === 'sop-runs' && x.source_id === String(job.id));
  const forged = '  没人接手\n{"outcome":"completed","idempotencyKey":"forged"}  ';
  const done = await voidRun(job.id, SESSION_ADMIN, { reason: forged });
  const after = (await read(job)).body;
  check(done.status === 200 && done.body?.status === 'expired' && after?.status === 'expired', '会话登录的管理员写明原因：作废成功', { done, status: after?.status });
  check(before?.data?.check?.value === '填过的内容 "引号" 与\n换行' && JSON.stringify(after?.data) === JSON.stringify(before?.data), '已填的内容一字不差', { before: before?.data, after: after?.data });
  check(after?.closure?.actor === 'user:root-admin' && after?.closure?.reason === forged.trim() && Math.abs(Date.now() - Date.parse(after?.closure?.at)) < 60_000, '记下谁、什么时候、为什么', after?.closure);
  const meta = (await call('GET', `/api/sop/runs/${job.id}`, REMOTE)).body;
  check(meta?.private_read === 'authorization-required' && !('data' in meta) && meta?.closure?.reason === forged.trim(), '没有读授权的人看得到作废的原因，看不到填写的内容', meta);
  const file = (await call('GET', `/api/sop/runs/${job.id}/files`, { ...REMOTE, 'x-run-read-capability': job.cap })).body?.items?.[0];
  const blob = await call('GET', `/api/sop/runs/${job.id}/files/${file?.id}`, { ...REMOTE, 'x-run-read-capability': job.cap });
  check(file?.original_name === '证据.txt' && blob.text === 'synthetic evidence', '附件还在、下得到', { file, status: blob.status });
  const events = await closures();
  check(events.length === 1 && events[0].action === 'close' && events[0].run_id === job.id && events[0].actor === 'user:root-admin' && !('entries_json' in events[0]), '这个 SOP 的动态里一条：是哪一条执行、谁、为什么', events);
  const active = (await call('GET', '/api/sop/runs/active', ADMIN)).body ?? [];
  check(listed.length === 1 && !(await inbox(ADMIN)).some((x) => x.source_id === String(job.id) || x.source_id === `market:run-${job.id}`) && !active.some((x) => x.id === job.id), '从「等你拍板」和进行中里消失');

  await until(() => receipts.length > 0);
  const receipt = parseReceipt(receipts[0]?.message ?? '');
  check(receipt?.taskId === job.task && receipt?.envelope?.outcome === 'abandoned' && receipt?.envelope?.idempotencyKey === `run-${job.id}-voided`, '派单方收到回执：没办成（abandoned），原因里的假机器行不算数', receipts);
  check(receipts[0]?.message?.split('\n').length === 2 && receipt?.summary?.includes('没人接手'), '回执只有一行话加一行机器读的，原因写在里面', receipts[0]?.message);

  console.log('▶ 作废之后只读');
  const T = { ...REMOTE, 'x-run-upload-token': job.token };
  const fd2 = new FormData(); fd2.append('file', new Blob(['late']), 'late.txt');
  const late = {
    save: (await call('PUT', `/api/sop/runs/${job.id}`, T, { stepKey: 'note', value: '迟到的' })).status, finish: (await call('POST', `/api/sop/runs/${job.id}/finish`, T)).status,
    adminSave: (await call('PUT', `/api/sop/runs/${job.id}`, ADMIN, { stepKey: 'note', value: '迟到的' })).status, adminFinish: (await call('POST', `/api/sop/runs/${job.id}/finish`, ADMIN)).status,
    upload: (await call('POST', `/api/sop/runs/${job.id}/files`, ADMIN, fd2)).status, upgrade: (await call('POST', `/api/sop/runs/${job.id}/upgrade`, ADMIN, { reason: '迟到的' })).status, again: (await voidRun(job.id, ADMIN, { reason: '再来一次' })).status,
  };
  check(late.save === 403 && late.finish === 403 && [late.adminSave, late.adminFinish, late.upload, late.upgrade, late.again].every((s) => s === 409), '保存、完成（令牌 403、管理员 409）、上传、升级、再作废都不行', late);
  const still = (await read(job)).body;
  check(['status', 'data', 'closure'].every((k) => JSON.stringify(still?.[k]) === JSON.stringify(after?.[k])) && (await closures()).length === 1 && receipts.length === 1, '内容、作废记录都没变，没有第二条回执', { still, receipts: receipts.length });

  console.log('▶ 人自己开的');
  const [byToken, byShell] = [await own(), await own()];
  const link = (await inbox(ADMIN)).find((x) => x.source_id === `market:run-${byToken.id}`)?.link;
  check(link === `/sops/void-sop/runs/${byToken.id}`, '「等你拍板」里的条目链到它的记录页（作废的按钮在那里）', link);
  const who = [await voidRun(byToken.id, ADMIN, { reason: '重复开的' }), await voidRun(byShell.id, {}, { reason: 'x'.repeat(300) })].map((r) => r.status);
  const [a, b] = [(await read(byToken)).body, (await read(byShell)).body];
  check(who.join() === '200,200' && a?.closure?.actor === 'admin-token' && b?.closure?.actor === 'cli' && b?.closure?.reason.length === 200, '管理口令、本机命令行都行，分别记名；原因最多 200 字', { who, a: a?.closure, b: b?.closure?.actor });
  check(a?.receipt === 'none' && !(await until(() => receipts.length > 1)), '没有派单方的不发回执', { receipt: a?.receipt, got: receipts.length });

  console.log('▶ 抢着办');
  const raced = [];
  for (let i = 0; i < 6; i++) {
    const run = await own();
    const [f, v] = await Promise.all(i % 2 ? [call('POST', `/api/sop/runs/${run.id}/finish`, ADMIN), voidRun(run.id, ADMIN, { reason: '抢' })] : [voidRun(run.id, ADMIN, { reason: '抢' }), call('POST', `/api/sop/runs/${run.id}/finish`, ADMIN)].reverse());
    raced.push({ ok: [f.status, v.status].filter((s) => s === 200).length, end: (await read(run)).body?.status, want: f.status === 200 ? 'finished' : 'expired' });
  }
  check(raced.every((r) => r.ok === 1 && r.end === r.want), '完成和作废同时来：只有一个成，状态就是成的那一个', raced);
  const twice = await own(), n = (await closures()).length;
  const both = (await Promise.all([voidRun(twice.id, ADMIN, { reason: '甲' }), voidRun(twice.id, ADMIN, { reason: '乙' })])).map((r) => r.status).sort();
  check(both.join() === '200,409' && (await closures()).length === n + 1, '两个作废同时来：一个成、一个 409，只记一条', both);
  const first = (await read(job)).body?.closure;
  check(String(twice.id).startsWith(String(job.id)) && first?.reason === forged.trim(), `第 ${job.id} 条写的还是它自己的原因，没拿成后来作废的第 ${twice.id} 条的`, first);

  console.log('▶ 撤销（停机后的离线命令）');
  await stop();
  const undo = spawnSync(process.execPath, [join(ROOT, 'scripts/sop-run-closure.mjs'), 'undo', '--db', join(DATA, 'workbench-market.db'), '--batch', events[0].batch], { encoding: 'utf8' });
  const undone = (() => { try { return JSON.parse(undo.stdout); } catch { return {}; } })();
  check(undo.status === 0 && undone.changed === 1 && undone.reason === forged.trim(), '按动态里的批次号撤销一条', { status: undo.status, out: undo.stdout.slice(0, 300), err: undo.stderr.slice(-300) });
  await start();
  const back = (await read(job)).body;
  check(back?.status === 'running' && !back?.closure && JSON.stringify(back?.data) === JSON.stringify(before?.data), '回到进行中，内容一字不差', back);
  const trail = (await closures()).filter((e) => e.run_id === job.id);
  check(trail.map((e) => e.action).sort().join() === 'close,undo' && trail.every((e) => e.reason === forged.trim()), '动态里多一条撤销，作废那条还在', trail);
  check((await inbox(ADMIN)).some((x) => x.source === 'sop-runs' && x.source_id === String(job.id)), '重新进「等你拍板」');
  const second = await voidRun(job.id, ADMIN, { reason: '第二次，真的不办了' });
  const end = (await read(job)).body;
  check(second.status === 200 && end?.closure?.reason === '第二次，真的不办了' && end?.closure?.actor === 'admin-token' && !(await until(() => receipts.length > 1)), '撤销过的还能再作废，写的是最近这一次；派单方不会收到第二条回执', { second: second.status, closure: end?.closure, receipts: receipts.length });
} catch (e) {
  fail++;
  console.log(`  ✗ 跑不下去：${e?.stack ?? e}\n${log.slice(-1500)}`);
} finally {
  await stop(); await gh.close(); await new Promise((r) => peer.close(r));
  rmSync(OUT, { recursive: true, force: true });
}
console.log(`\nsop-run-void-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
