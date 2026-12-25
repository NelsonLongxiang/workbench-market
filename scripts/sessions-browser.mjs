#!/usr/bin/env node
/** 「会话」页：真实后端 → 浏览器闭环，见 scripts/sessions-browser.py。
 *  全新的合成实例 + 回环上的三个假节点（两个配好对、一个没配对）：清单、读、说、停都真的经过服务端走到节点。
 *  闲着的会话有新有旧：最近一天说完话的三个，只被宿主提示碰过的一个，三天以内的十五个，更早的六个。
 *  浏览器脚本经一个小口子（POST <ctl>）让节点断开、让一个会话读不到、往会话里添话，并取节点收到的请求来核。需先 pnpm --filter web build。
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

| 设备 | 昨天 | 今天 | 看到了什么 | 打算怎么办 | 谁去 | 几时 |
| --- | ---: | ---: | --- | --- | --- | --- |
| 二号泵 | 2.1 | 2.2 | 运转平稳，声音和温度都和上周一样，没有新的渗漏 | 照常巡检，下周再量一次 | 早班 | 周一 |
| 三号泵 | 3.6 | 4.3 | 振动一天比一天大，联轴器一侧有轻微异响，轴承座比昨天热 6 度 | 今晚停机，先看对中和地脚螺栓，再决定换不换轴承 | 维修班 | 今晚八点 |

1. 停机窗口：今晚 20:00 到 22:00
2. 备件：库里还有 2 套

记录在 [巡检单](https://docs.synthetic.invalid/check/3)，现场照片 ![三号泵](https://img.synthetic.invalid/3.png)，趋势在 [原始数据](D:/巡检/三号泵.csv:12)。`;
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
  [dsh(40)]: log([['assistant', '上周的班次发过了。'], ['user', '排一下下周的点检班次。'], ['assistant', '两种排法都行：每人连上三天，或者隔天轮。连上三天交接少，隔天轮不累。选哪种？', ago(170 * MIN)]]),
};
/** 没单独写的会话：最后一句是记录变动的那一刻说的 */
const short = (id) => TALKS[id] ??= ((at) => log([['user', '上次的事做完了吗？', at - MIN], ['assistant', '做完了，结果在台上。', at]]))(Object.values(LISTS).flat().find((s) => s.id === id).mtimeMs);

// —— 清单 ——
const office = { id: 'm-office', name: '合成办公室电脑', seenAt: new Date(ago(30_000)).toISOString() };
const same = { id: 'claude-code:c1', name: '合同模板校对', harness: 'claude-code', machine: office, state: 'stopped', why: 'limit', said: { text: '第 7 条和第 12 条的付款日期对不上，已经标出来。剩下 5 份等额度恢复再看。', at: ago(50 * MIN) }, mtimeMs: ago(50 * MIN), url: 'https://chat.synthetic.invalid/s/c1' };
const idleNames = ['备件库存核对', '巡检路线更新', '能耗日报', '工单归档', '供应商名录整理', '说明书翻译'];
/** 闲着的 24 个最后动过的时刻（小时前）：头两个刚说完；第三个的话是两天前说的，刚才只有宿主插了一条提示 */
const idleHours = [0.8, 3, 0.3, ...Array.from({ length: 15 }, (_, i) => 25 + i * 2), ...Array.from({ length: 6 }, (_, i) => 61 + i * 60)];
TALKS[dsh(100)] = log([['user', '备件对得怎么样了？', ago(HOUR)], ['assistant', '## 备件对完了\n\n账上 214 件，实数 212 件，**差的两件**在 [二号柜](https://docs.synthetic.invalid/box/2)，要不要补记？', ago(0.8 * HOUR)]]);
TALKS[dsh(102)] = log([['user', '发一下昨天的能耗日报。', ago(51 * HOUR)], ['assistant', '昨天的能耗日报发了。', ago(50 * HOUR)], ['user', '[SCHEDULE CHANGE] A scheduled task involving this session was changed outside this session.', ago(0.3 * HOUR)]]);
const LISTS = {
  甲: [
    { id: dsh(1), name: '巡检记录整理', joined: true, live: true, archived: false, status: 'running', queued: 1, mtimeMs: ago(2 * MIN) },
    ...Array.from({ length: 24 }, (_, i) => ({ id: dsh(100 + i), name: idleNames[i % 6] + (i < 6 ? '' : ' ' + (Math.floor(i / 6) + 1)), joined: true, live: i < 3, archived: false, ...(i < 3 ? { status: 'idle' } : {}), mtimeMs: ago(idleHours[i] * HOUR) })),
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
/** 乙节点是新版（A2A-NET 0.8.28）：自己的会话也写明在哪台机器、什么状态、能办哪几样、最后说了什么。甲节点是旧版，这些都不写 */
const rowsOf = (name) => (name === '甲' ? LISTS.甲 : LISTS[name].map((s) => {
  if (!s.id.startsWith('session-')) return { can: ['read'], ...s };
  const { status, ...row } = s, last = short(s.id).findLast((e) => e.role === 'assistant');
  return { ...row, harness: 'dsh', machine: { id: 'node-' + name, name: `合成车间${name}` }, state: status === 'running' ? 'working' : 'idle', can: ['read', 'say', ...(s.live ? ['stop'] : [])], said: { text: last.text, at: last.time } };
}));
/** 没应答的节点；读不到的会话 */
const down = new Set(), mute = new Set();
const answers = (name) => ({
  '/__dsh_a2a/user/sessions': () => (down.has(name) ? [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }]
    : [200, { ok: true, count: 0, truncated: false, sessions: rowsOf(name), machine: { id: 'node-' + name, name: `合成车间${name}` } }]),
  '/__dsh_a2a/user/session': ({ query }) => {
    if (down.has(name) || mute.has(query.id)) return [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }];
    const all = short(query.id), to = Math.min(Number(query.before ?? all.length), all.length), from = Math.max(0, to - Number(query.limit ?? 30));
    // 照真节点的样子：要了 lines=keep 才留换行，没要就压成一行（表格、列表就画不出来了）
    const as = (e) => (query.lines === 'keep' ? e : { ...e, text: e.text.replace(/\s+/g, ' ').trim() });
    return [200, { total: all.length, from, to, stale: false, entries: all.slice(from, to).map(as) }];
  },
  '/__dsh_a2a/user/session/prompt': ({ body }) => {
    if (down.has(name)) return [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }];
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

/** 浏览器脚本用的口子：{ down, up, mute: 会话号, say: [会话号, 谁, 话], row: [节点, 会话号, 改什么] }，回节点收到过的说和停，和甲节点被读过的会话 */
const ctl = createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  const ask = JSON.parse(text || '{}');
  if (ask.down) down.add(ask.down);
  if (ask.up) down.delete(ask.up);
  if (ask.mute) mute.add(dsh(ask.mute));
  if (ask.say) {
    const all = short(dsh(ask.say[0])), time = Date.now();
    all.push({ i: all.length, role: ask.say[1], text: ask.say[2], time });
    Object.values(LISTS).flat().find((s) => s.id === dsh(ask.say[0])).mtimeMs = time;
  }
  if (ask.row) Object.assign(LISTS[ask.row[0]].find((s) => [ask.row[1], dsh(ask.row[1])].includes(s.id)), ask.row[2]);
  const got = Object.values(nodes).flatMap((n) => n.requests.filter((r) => /\/(prompt|stop)$/.test(r.path)).map((r) => ({ path: r.path, body: r.body })));
  res.setHeader('content-type', 'application/json');
  const reads = nodes.甲.requests.filter((r) => r.path.endsWith('/user/session')).map((r) => [Number(r.query.id.slice(-12)), Number(r.query.chars)]);
  res.end(JSON.stringify({ got, reads }));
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
  writeFileSync(cfg, JSON.stringify({ base, ctl: `http://127.0.0.1:${ctl.address().port}/`, owner: SESSIONS.admin, person: SESSIONS.alpha, talk: dsh(1), ask: dsh(40), sites: Object.fromEntries(Object.entries(nodes).map(([name, n]) => [name, `http://127.0.0.1:${n.server.address().port}`])) }));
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
