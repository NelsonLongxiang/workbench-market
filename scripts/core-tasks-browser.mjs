#!/usr/bin/env node
/** 每页最常办的那件事，只用鼠标要点几下（属主 2026-12-24 的 OA 产品设计规范，验收十问的 1、3、4、5、6、8）。
 *  全新的合成实例，数据都造在里面：等人拍板的几件、一个有数据的台、经验、流程、别的机器上的会话……浏览器从全景出发，一件一件真的办完，
 *  数点了几下、打了几个字、往下滚了几次。怎么数、过线是多少，见 scripts/core-tasks-browser.py。需先 pnpm --filter web build。
 *  两种桌面尺寸各起一套实例，同时跑；CORE_SIZE=1093x614 只跑一种。
 *  node scripts/core-tasks-browser.mjs [别的脚本.py]：同一套实例跑另一个脚本（出图、摸索用）。 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { ghPublish, startFakeGithub } from './github-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { seedArea } from './lib/area-seed.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { pythonBin } from './python-bin.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const SIZE = process.env.CORE_SIZE ?? (process.argv[2] ? '1366x768' : '');
if (!SIZE) {
  // 事情办完状态就变了，两种尺寸不能共用一套：各起一个自己，谁先跑完谁先印
  const one = (size) => new Promise((done) => {
    const p = spawn(process.execPath, process.argv.slice(1), { env: { ...process.env, CORE_SIZE: size }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d));
    p.on('close', (code) => { process.stdout.write(out); done(code ?? 1); });
  });
  process.exit((await Promise.all(['1366x768', '1093x614'].map(one))).some(Boolean) ? 1 : 0);
}
const ROOT = resolve('.'), WORK = resolve(`tmp/core-tasks-browser-${Date.now().toString(36)}-${process.pid}`), ADMIN_TOKEN = 'synthetic-core-tasks-admin';
const HOUR = 3_600_000, ago = (h) => Date.now() - h * HOUR, day = (d) => new Date(Date.now() + (d * 24 + 8) * HOUR).toISOString().slice(0, 10); // 浏览器在东八区：「今天」「明天」照那边的日历
const HOST = 'a1b2c3d4', PEER = 'http://peer.synthetic.invalid', FP = 'sha256:' + (HOST + '0'.repeat(64)).slice(0, 64);
const TEAM = 'zone1/canvas/维修队', OWNER = 'user:root-admin';
const at = (p) => JSON.stringify(pathToFileURL(join(ROOT, p)).href);

// —— 经验 ——
const LESSONS = ['三号泵换轴承前先看对中', '停机窗口要提前一天跟仓库说', '振动连涨三天就先停', '备件按最近半年的用量备', '夜班交接先看没办完的', '点检路线从高处往低处走', '润滑脂别混用两个牌子', '滤芯换下来先拍照', '联轴器异响先查地脚螺栓', '报修单写清是哪一台', '温度读数以现场表为准', '外协来人先登记'];
const library = { items: { claim: [], skill: [], check: [], note: LESSONS.map((title, i) => ({ kind: 'note', id: `n${i + 1}`, title, summary: `合成经验 ${i + 1}：照这样做过，办成了。`, scope: '*', created: new Date(ago(24 * (i + 1))).toISOString(), updated: new Date(ago(24 * (i + 1))).toISOString() })) },
  bodies: Object.fromEntries(LESSONS.map((title, i) => [`note:n${i + 1}`, { body: `# ${title}\n\n合成正文：先看，再动手，做完记一笔。` }])) };

// —— 别的机器上的会话 ——
const dsh = (n) => `session-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TALK = { [dsh(1)]: [['user', '班次怎么排？', 3], ['assistant', '两种排法都行：每人连上三天，或者隔天轮。选哪种？', 2.8]] };
const rows = [
  { id: dsh(1), name: '点检排班', waiting: [{ what: '班次怎么排：每人连上三天，还是隔天轮？', since: ago(2.8) }], mtimeMs: ago(2.8) },
  ...['备件库存核对', '巡检路线更新', '能耗日报', '工单归档', '说明书翻译'].map((name, i) => ({ id: dsh(i + 2), name, mtimeMs: ago(4 + i * 6) })),
].map((s) => ({ joined: true, live: true, archived: false, status: 'idle', ...s }));
const talk = (id) => TALK[id] ??= [['user', '上次的事做完了吗？', 5], ['assistant', '做完了，结果在台上。', 4]];
const node = fakeDshNode('jia', ['session.list', 'session.read', 'session.prompt', 'session.stop'], {
  '/__dsh_a2a/user/sessions': () => [200, { ok: true, count: rows.length, truncated: false, machine: { id: 'node-jia', name: '合成车间甲' }, sessions: rows }],
  '/__dsh_a2a/user/session': ({ query }) => {
    const all = talk(query.id).map(([role, text, h], i) => ({ i, role, text, time: ago(h) })), to = Math.min(Number(query.before ?? all.length), all.length), from = Math.max(0, to - Number(query.limit ?? 30));
    return [200, { total: all.length, from, to, stale: false, entries: all.slice(from, to) }];
  },
  '/__dsh_a2a/user/session/prompt': ({ body }) => { talk(body.id).push(['user', body.text, 0]); return [200, { delivered: 'steered', woken: true }]; },
});

/** 事项：起实例之前，经事项服务和名册服务记进库（席位那一头报上来的事实没有 HTTP 入口） */
const SEED = `
const { db } = await import(${at('server/src/db.ts')});
const ev = await import(${at('server/src/workbench-events.ts')});
const { root } = await import(${at('server/src/root-context.ts')});
const { WorkItemService, itemIdForEvent } = await import(${at('server/src/services/work-item.ts')});
const { recordRoster } = await import(${at('server/src/services/a2a-roster.ts')});
ev.initWorkbenchEvents();
await root.plugin(WorkItemService);
const items = root.get('workItems'), TEAM = ${JSON.stringify(TEAM)}, OWNER = ${JSON.stringify(OWNER)}, now = Date.now();
db.prepare("INSERT INTO a2a_peers (id, root_url, zone, name, status, key_fingerprint, registered_by, registered_at, updated_at) VALUES ('peer-core', '${PEER}', 'zone1', '', 'active', '${FP}', 'seed', '0', '0')").run();
recordRoster({ host: '${HOST}', peerRoot: '${PEER}', keyFingerprint: '${FP}', peerZone: 'zone1', reportedAt: new Date(now).toISOString(), now,
  seats: [{ team: TEAM, seat: 'zone1/0000000a', seat_id: 'seat-0000000a', name: '维修总工', role: 'router', online: true, active: 0, queued: 0, last_active_at: new Date(now).toISOString() }] });
db.prepare("INSERT INTO bindings (target_type, target_slug, agent_node, direction, mode, notify_url, created_by) VALUES ('sop', 'task-center', ?, 'notify', 'read', ?, 'seed')").run(TEAM, '${PEER}');
const task = (title) => Number(db.prepare("INSERT INTO tasks (title, status) VALUES (?, 'published')").run(title).lastInsertRowid);
const arrange = (title, by, due, open) => {
  const id = task(title), f = { title, intent: '合成：照原来的做法办', references: '', deliverable: '一份记录', target: '', due };
  db.exec('BEGIN IMMEDIATE');
  const e = ev.recordTaskCenterEvent({ id, data: f, stepValue: (k) => f[k], publishedBy: 'x', requesterPrincipal: by, publisherPrincipal: by, templateVersion: 1, materialSha256: 'h', agentDispatch: open, centerOn: open, arranged: { team: TEAM, submitter: by } });
  db.exec('COMMIT');
  items.syncEvent(e);
  return itemIdForEvent(e);
};
const ready = (title) => {
  const it = items.create({ title, created_by: OWNER, creator_principal: OWNER, source_kind: 'agent' });
  for (const [k, x] of [['submit', { dispatch_open: true }], ['eval', { verdict: 'accept' }], ['report', { status: 'progress' }], ['report', { status: 'ready' }]]) items.apply(it.id, { kind: k, source: 'seed', id: it.id + ':' + k + ':' + (x.status ?? x.verdict ?? ''), ...x });
  return it.id;
};
console.log('SEEDED ' + JSON.stringify({
  release: arrange('换三号泵的轴承', 'user:alpha', '', false),
  accept: ready('夜班交接表改版'), redo: ready('巡检路线图重画'),
  due: arrange('核对九月的备件', OWNER, '${day(5)}', true),
}));
process.exit(0);`;

// —— 台：一张能改的表、两个筛选、一张登记单 ——
const COLUMNS = [
  { name: 'id', type: 'integer', label: '编号' }, { name: 'device', type: 'text', label: '设备' }, { name: 'day', type: 'date', label: '巡检日' },
  { name: 'state', type: 'text', label: '结论', values: { ok: '正常', watch: '要盯着', stop: '停机' } }, { name: 'memo', type: 'text', label: '备注' },
];
const LABELS = { state: { ok: { text: '正常', tone: 'success' }, watch: { text: '要盯着', tone: 'warning' }, stop: { text: '停机', tone: 'danger' } } };
const DEVICES = ['一号泵', '二号泵', '三号泵', '一号风机', '二号风机', '空压机', '冷却塔', '配电柜'];
const VIEW = { title: '合成巡检台', views: [{ key: 'day', title: '巡检明细', blocks: [
  { type: 'filter-bar', span: 12, fields: [{ name: 'device', kind: 'search', label: '设备' }, { name: 'day', kind: 'date', label: '巡检日' }] },
  { type: 'stat', title: '巡检次数', value: 'n', span: 4, query: { dataset: 'checks', measures: [{ fn: 'count', as: 'n' }], filter: [{ col: 'device', op: '=', value: '$device' }, { col: 'day', op: '=', value: '$day' }] } },
  { type: 'table', title: '明细', span: 12, page_size: 10, value_labels: LABELS, columns: COLUMNS.map((c) => c.name), editable: ['state', 'day'], query: { dataset: 'checks', filter: [{ col: 'device', op: '=', value: '$device' }, { col: 'day', op: '=', value: '$day' }], sort: [{ col: 'id' }] } },
] }] };

let code = 1, server, serverErr = '', TMP = '', gh, base = '';
async function start(i) {
  TMP = join(WORK, 'on-' + i);
  const PORT = await freePort();
  base = `http://127.0.0.1:${PORT}`;
  for (const d of ['data', 'home', 'ext', 'ygl']) mkdirSync(join(TMP, d), { recursive: true });
  writeFileSync(join(TMP, 'ygl', 'library-fixture.json'), JSON.stringify(library));
  writeFileSync(join(TMP, 'ygl', 'ygl-trees.db'), ''); // 有这个文件才当作有库可同步
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'on', WM_CONTROL_PORT: '0', IDENTITY_SEAM_ROOT: ROOT,
    WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_OUTBOUND: 'on', WM_BENCH_VIEWS: 'on', MARKET_PUBLIC_URL: 'http://market.synthetic.invalid', WM_GITHUB_API: gh.api, DSH_VAULT_PASSWORD: 'IsolatedVault!Core-Tasks-2026',
    WM_YGL_CLI: resolve('scripts/fixtures/ygl-library-fake.mjs'), YGL_HOME: join(TMP, 'ygl') };
  for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
  const seeded = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SEED], { env, encoding: 'utf8' });
  const items = /SEEDED (.*)/.exec(seeded.stdout);
  if (!items) throw new Error('事项没造出来：' + seeded.stderr.slice(-800));
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
  serverErr = '';
  server.stderr.on('data', (c) => (serverErr += c));
  for (const end = Date.now() + 40_000; ;) {
    try { if ((await fetch(base + '/api/health')).ok) return JSON.parse(items[1]); } catch { /* 还没起来 */ }
    if (Date.now() > end || server.exitCode !== null) throw instanceStartError('隔离实例没起来', serverErr);
    await new Promise((x) => setTimeout(x, 250));
  }
}
try {
  gh = await startFakeGithub();
  node.server.listen(0, '127.0.0.1'); await once(node.server, 'listening');
  const items = await startWithEnvironmentRetry(start);
  const send = async (headers, method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }), text = await r.text();
    if (!r.ok) throw new Error(`造数据没成：${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const admin = { 'x-admin-token': ADMIN_TOKEN }, me = (session) => ({ origin: base, 'sec-fetch-site': 'same-origin', cookie: `session_id=${session}` });
  const owner = (...a) => send(me(SESSIONS.admin), ...a), local = (...a) => send({}, ...a);
  for (const s of [SESSIONS.admin, SESSIONS.alpha, SESSIONS.beta, SESSIONS.noAdminFlag]) await send(me(s), 'GET', '/api/auth/me'); // 登录一次，人就在名单里了
  // 领域和团队：维修队归「合成维修部」，负责人就是看页面的这个人
  seedArea(join(TMP, 'data', 'workbench-market.db'), 'maintenance', '合成维修部', OWNER);
  await local('POST', '/api/teams/claim', { host: HOST, team: TEAM, department: 'maintenance' });
  // 一条能收回的授予
  const g = await local('POST', '/api/grants', { principal: 'user:beta', role: 'management', scope: '*', reason: '合成：代管一周' });
  for (const step of ['submit', 'approve']) await local('POST', `/api/grants/${g.grant.id}/${step}`, {});
  // 卡片和台
  const CARDS = [['设备巡检', '维修'], ['备件库存', '维修'], ['能耗日报', '维修'], ['报价比较', '采购'], ['到货登记', '采购'], ['会议室', '行政'], ['用章登记', '行政'], ['培训报名', '行政']];
  const cards = [];
  for (const [name, category] of CARDS) cards.push(await send(admin, 'POST', '/api/workbenches', { name, url: 'http://127.0.0.1:9/', type: 'web', category, description: `合成：${name}` }));
  const B = '/api/bench-views/checks';
  await owner('POST', '/api/bench-views', { slug: 'checks', title: '合成巡检台' });
  await owner('PUT', `${B}/workbench`, { workbench_id: cards[0].id });
  await owner('PUT', `${B}/datasets/checks`, { title: '巡检记录', key: ['id'], columns: COLUMNS });
  await owner('POST', `${B}/datasets/checks/rows?op=append`, Array.from({ length: 48 }, (_, i) => ({ id: i + 1, device: DEVICES[i % 8], day: day(-Math.floor(i / 8)), state: i % 11 === 2 ? 'watch' : 'ok', memo: i % 11 === 2 ? '振动比昨天大' : '' })));
  for (const [name, title] of [['old_checks', '去年的巡检'], ['trial', '试填的表']]) {
    await owner('PUT', `${B}/datasets/${name}`, { title, key: ['id'], columns: [{ name: 'id', type: 'integer', label: '编号' }] });
    await owner('POST', `${B}/datasets/${name}/rows?op=append`, [{ id: 1 }]);
  }
  await owner('PUT', `${B}/view`, { doc: VIEW, base: 0, note: '首版' });
  // 智能体：两个会话，一个在等台的权限
  for (const name of ['inspect-bot', 'stock-bot']) await send(admin, 'POST', '/api/mcp/sessions', { name, responsibility: 'system' });
  const db = new DatabaseSync(join(TMP, 'data', 'workbench-market.db'), { timeout: 10_000 });
  const sid = db.prepare("SELECT id FROM mcp_sessions WHERE name = 'inspect-bot'").get().id;
  db.prepare("INSERT INTO bench_mcp_requests (session_id, bench, tools, reason, created_at) VALUES (?, 'checks', '[\"dataset_list\",\"dataset_query\"]', '合成：每天早上汇总巡检结果', ?)").run(sid, ago(1));
  db.close();
  // 流程
  const sop = await ghPublish(base, gh, { slug: 'pump-check', kind: 'sop', title: '水泵点检', changelog: '合成首版', files: [{ path: 'sop.yaml', content: 'title: 水泵点检\nsteps:\n  - key: look\n    title: 看一遍外观\n  - key: sound\n    title: 听有没有异响\n' }] }, admin);
  if (!sop.ok) throw new Error('流程没同步上：' + sop.status);
  await send(admin, 'POST', '/api/sops/pump-check/publish', {});
  // 驾驶舱
  const cockpit = await send(admin, 'POST', '/api/cockpits', { name: '维修早会', panels: [{ i: 'wb-a', workbenchId: cards[0].id, x: 0, y: 0, w: 6, h: 8 }] });
  // 会话：节点登记、配对
  const peer = (await send(admin, 'POST', '/api/a2a/peers', { root_url: `http://127.0.0.1:${node.server.address().port}` })).peer;
  const { handle } = await owner('POST', '/api/teams/seat-session/pair', { action: 'start', peer_id: peer.id });
  await owner('POST', '/api/teams/seat-session/pair', { action: 'poll', handle });
  const cfg = join(WORK, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, items, card: cards[0].id, cockpit: cockpit.id, owner: SESSIONS.admin, tomorrow: day(1), size: SIZE.split('x').map(Number) }));
  const py = spawn(pythonBin(), ['-u', process.argv[2] ?? 'scripts/core-tasks-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server?.kill(); node.server.close(); node.server.closeAllConnections(); await gh?.close();
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(WORK, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
