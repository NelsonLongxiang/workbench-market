#!/usr/bin/env node
/** 「会话」页：真实后端 → 浏览器闭环，见 scripts/sessions-browser.py。
 *  全新的合成实例 + 回环上的三个假节点（两个配好对、一个没配对）：清单、读、说、停都真的经过服务端走到节点。
 *  浏览器脚本经一个小口子（POST <ctl>）让节点断开、往会话里添话、翻页，并取节点收到的请求来核。需先 pnpm --filter web build。
 *  node scripts/sessions-browser.mjs [别的脚本.py]：同一套实例跑另一个脚本（出图用）。 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { pythonBin } from './python-bin.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.'), WORK = resolve(`tmp/sessions-browser-${Date.now().toString(36)}-${process.pid}`), ADMIN_TOKEN = 'synthetic-sessions-admin';
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'];
const MIN = 60_000, HOUR = 60 * MIN, ago = (ms) => Date.now() - ms;
const dsh = (n) => `session-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mark = (name, who, how) => `[来源：属主授权的运维 CLI · ${name} · ${who ? who + ' · ' : ''}${how}]\n`;

// —— 会话里的话 ——
const REPORT = `三号泵的振动值连续三天在涨，建议**先停机检查**，再决定换不换轴承。

| 设备 | 昨天 | 今天 | 上限 |
| --- | ---: | ---: | ---: |
| 二号泵 | 2.1 | 2.2 | 4.5 |
| 三号泵 | 3.6 | 4.3 | 4.5 |

1. 停机窗口：今晚 20:00 到 22:00
2. 备件：库里还有 2 套

记录在 [巡检单](https://docs.synthetic.invalid/check/3)，现场照片 ![三号泵](https://img.synthetic.invalid/3.png)，本机路径 [原始数据](file:///data/pump-3.csv)。`;
const LONG = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 条：核对 ${i + 1} 号位的铭牌、润滑和紧固，写进记录。`).join('\n');
const log = (rows) => rows.map(([role, text, time], i) => ({ i, role, text, time }));
const old = Array.from({ length: 70 }, (_, i) => [i % 2 ? 'assistant' : 'user', i % 2 ? `第 ${(i + 1) / 2} 轮巡检记好了，没有异常。` : `${mark('巡检脚本', '', 'queue')}开始第 ${i / 2 + 1} 轮巡检。`, ago(26 * HOUR - i * 5 * MIN)]);
const talk = log([
  ...old,
  ['user', '[SCHEDULE REMINDER] schedule_id: s-1 occurrence_at: 2026-12-24T00:30:00Z reminder_prompt_json: "每天早上：汇总昨晚的巡检，有超限的先说。"', ago(80 * MIN)],
  ['assistant', '昨晚 12 台设备都巡过了，没有超限的。三号泵的振动在涨，我再看一眼趋势。', ago(78 * MIN)],
  ['user', mark('WorkBench Market seat sessions', '合成属主', 'queue') + '三号泵什么情况？要不要停机？', ago(40 * MIN)],
  ['user', '<system-reminder>context: 41% used</system-reminder>', ago(40 * MIN)],
  ['user', 'Time sampled while preparing turn 72, step 1: 2026-12-24T09:00:00+08:00[Asia/Shanghai]\nElapsed since the preceding model-visible message: 38m.', ago(40 * MIN)],
  ['user', '[A2A nudge] 有一条回执还没确认', ago(39 * MIN)],
  ['assistant', REPORT, ago(36 * MIN)],
  ['user', '[A2A direct] (task direct-1) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n轴承 2 套已经预留，今晚 19:30 前送到现场。', ago(20 * MIN)],
  ['user', mark('运维脚本', '', 'steer') + '总调度安排（非属主本人）：【来件：巡检统筹】停机窗口定了，今晚 20:00。\n' + LONG, ago(12 * MIN)],
  ['assistant', '收到，今晚 20:00 停机。我先把停机前要核的 14 条排好。', ago(2 * MIN)],
]);
const TALKS = {
  [dsh(1)]: talk,
  [dsh(40)]: log([['user', '排一下下周的点检班次。', ago(3 * HOUR)], ['assistant', '两种排法都行：每人连上三天，或者隔天轮。连上三天交接少，隔天轮不累。选哪种？', ago(170 * MIN)]]),
};
const short = (id) => TALKS[id] ??= log([['user', '上次的事做完了吗？', ago(5 * HOUR)], ['assistant', '做完了，结果在台上。', ago(5 * HOUR - MIN)]]);

// —— 清单 ——
const office = { id: 'm-office', name: '合成办公室电脑', seenAt: new Date(ago(30_000)).toISOString() };
const same = { id: 'claude-code:c1', name: '合同模板校对', harness: 'claude-code', machine: office, state: 'stopped', why: 'limit', said: { text: '第 7 条和第 12 条的付款日期对不上，已经标出来。剩下 5 份等额度恢复再看。', at: ago(50 * MIN) }, mtimeMs: ago(50 * MIN), url: 'https://chat.synthetic.invalid/s/c1' };
const idleNames = ['备件库存核对', '巡检路线更新', '能耗日报', '工单归档', '供应商名录整理', '说明书翻译'];
const LISTS = {
  甲: [
    { id: dsh(1), name: '巡检记录整理', joined: true, live: true, archived: false, status: 'running', queued: 1, mtimeMs: ago(2 * MIN) },
    ...Array.from({ length: 24 }, (_, i) => ({ id: dsh(100 + i), name: idleNames[i % 6] + (i < 6 ? '' : ' ' + (Math.floor(i / 6) + 1)), joined: true, live: i < 3, archived: false, ...(i < 3 ? { status: 'idle' } : {}), mtimeMs: ago((i + 1) * 47 * MIN) })),
    { id: 'claude-code:c2', name: '采购比价', harness: 'claude-code', machine: office, state: 'working', waiting: [{ what: '两家报价差 8%：选便宜的，还是选交期短 6 天的？', since: ago(25 * MIN) }], said: { text: '两家都能做，差在交期。', at: ago(25 * MIN) }, mtimeMs: ago(25 * MIN), url: 'https://chat.synthetic.invalid/s/c2' },
    same,
    { id: 'codex:x1', name: '接口文档补全', harness: 'codex', machine: office, state: 'lost', said: { text: '还差三个接口的出参说明。', at: ago(4 * HOUR) }, mtimeMs: ago(4 * HOUR) },
  ],
  乙: [
    { id: dsh(40), name: '点检排班', joined: true, live: true, archived: false, status: 'idle', waiting: [{ what: '班次怎么排：每人连上三天，还是隔天轮？', since: ago(170 * MIN) }], mtimeMs: ago(170 * MIN) },
    { id: dsh(41), name: '夜班交接记录', joined: true, live: false, archived: false, mtimeMs: ago(9 * HOUR) },
    same,
  ],
};
const down = new Set();
const answers = (name) => ({
  '/__dsh_a2a/user/sessions': () => (down.has(name) ? [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }]
    : [200, { ok: true, count: 0, truncated: false, sessions: LISTS[name], machine: { id: 'node-' + name, name: `合成车间${name}` } }]),
  '/__dsh_a2a/user/session': ({ query }) => {
    if (down.has(name)) return [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }];
    const all = short(query.id), to = Math.min(Number(query.before ?? all.length), all.length), from = Math.max(0, to - Number(query.limit ?? 30));
    // 照真节点的样子：要了 lines=keep 才留换行，没要就压成一行（表格、列表就画不出来了）
    const as = (e) => (query.lines === 'keep' ? e : { ...e, text: e.text.replace(/\s+/g, ' ').trim() });
    return [200, { total: all.length, from, to, stale: false, entries: all.slice(from, to).map(as) }];
  },
  '/__dsh_a2a/user/session/prompt': ({ body }) => {
    const all = short(body.id);
    if (body.mode === 'trigger' && LISTS[name].find((s) => s.id === body.id)?.status === 'running') return [409, { ok: false, code: 'busy', error: 'trigger requires an idle session' }];
    all.push({ i: all.length, role: 'user', text: mark('WorkBench Market seat sessions', '合成属主', body.mode === 'trigger' ? 'trigger' : body.mode) + body.text, time: Date.now() });
    return [200, body.mode === 'trigger' ? { delivered: 'steered', woken: true } : { delivered: body.mode === 'steer' ? 'steered' : 'queued' }];
  },
  '/__dsh_a2a/user/session/stop': ({ body }) => {
    const row = LISTS[name].find((s) => s.id === body.id), was = row?.status === 'running';
    if (row) row.status = 'idle';
    return [200, { stopped: was }];
  },
});
const nodes = { 甲: fakeDshNode('jia', SCOPE, answers('甲')), 乙: fakeDshNode('yi', SCOPE, answers('乙')), 丙: fakeDshNode('bing', SCOPE, {}) };

/** 浏览器脚本用的口子：{ down, up, say: [会话号, 谁, 话], row: [节点, 会话号, 改什么] }，回节点收到过的说和停 */
const ctl = createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  const ask = JSON.parse(text || '{}');
  if (ask.down) down.add(ask.down);
  if (ask.up) down.delete(ask.up);
  if (ask.say) { const all = short(dsh(ask.say[0])); all.push({ i: all.length, role: ask.say[1], text: ask.say[2], time: Date.now() }); }
  if (ask.row) Object.assign(LISTS[ask.row[0]].find((s) => s.id === dsh(ask.row[1])), ask.row[2]);
  const got = Object.values(nodes).flatMap((n) => n.requests.filter((r) => /\/(prompt|stop)$/.test(r.path)).map((r) => ({ path: r.path, body: r.body })));
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ got, reads: nodes.甲.requests.filter((r) => r.path.endsWith('/user/session')).length }));
});

let code = 1, server, serverErr = '';
async function start(i) {
  const TMP = join(WORK, 'on-' + i), PORT = await freePort(), base = `http://127.0.0.1:${PORT}`;
  for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: join(TMP, 'data'), HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'off', WM_CONTROL_PORT: '0',
    IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_OUTBOUND: 'on', DSH_VAULT_PASSWORD: 'IsolatedVault!Sessions-Browser-2026' };
  for (const k of ['WM_ODOO_URL', 'WM_ODOO_ORIGINS']) delete env[k];
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(ROOT, 'scripts/identity-fake-preload.mjs')).href, 'server/src/index.ts'], { stdio: ['ignore', 'ignore', 'pipe'], env });
  serverErr = '';
  server.stderr.on('data', (c) => (serverErr += c));
  for (const end = Date.now() + 40_000; ;) {
    try { if ((await fetch(base + '/api/health')).ok) return base; } catch { /* 还没起来 */ }
    if (Date.now() > end || server.exitCode !== null) throw instanceStartError('隔离实例没起来', serverErr);
    await new Promise((x) => setTimeout(x, 250));
  }
}
try {
  for (const s of [...Object.values(nodes).map((n) => n.server), ctl]) { s.listen(0, '127.0.0.1'); await once(s, 'listening'); }
  const base = await startWithEnvironmentRetry(start);
  const send = async (headers, path, body) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }), text = await r.text();
    if (!r.ok) throw new Error(`造数据没成：${path} → ${r.status} ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const owner = (path, body) => send({ origin: base, 'sec-fetch-site': 'same-origin', cookie: `session_id=${SESSIONS.admin}` }, path, body);
  await owner('/api/auth/viewer');
  for (const [name, n] of Object.entries(nodes)) {
    const peer = (await send({ 'x-admin-token': ADMIN_TOKEN }, '/api/a2a/peers', { root_url: `http://127.0.0.1:${n.server.address().port}` })).peer;
    if (name === '丙') continue;
    const { handle } = await owner('/api/teams/seat-session/pair', { action: 'start', peer_id: peer.id });
    await owner('/api/teams/seat-session/pair', { action: 'poll', handle });
  }
  const cfg = join(WORK, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, ctl: `http://127.0.0.1:${ctl.address().port}/`, owner: SESSIONS.admin, person: SESSIONS.alpha, talk: dsh(1), ask: dsh(40) }));
  const py = spawn(pythonBin(), [process.argv[2] ?? 'scripts/sessions-browser.py', cfg], { stdio: 'inherit' });
  code = await new Promise((x, j) => { py.on('error', j); py.on('exit', x); });
} catch (e) {
  console.error(String(e?.stack ?? e));
} finally {
  server?.kill();
  for (const s of [...Object.values(nodes).map((n) => n.server), ctl]) { s.close(); s.closeAllConnections(); }
  await new Promise((x) => setTimeout(x, 400));
  if (code && serverErr) console.log(serverErr.slice(-1500));
  rmSync(WORK, { recursive: true, force: true });
}
process.exitCode = code ? 1 : 0;
