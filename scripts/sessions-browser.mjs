#!/usr/bin/env node
/** 「会话」页：真实后端 → 浏览器闭环，见 scripts/sessions-browser.py。
 *  全新的合成实例 + 回环上的三个假节点（两个配好对、一个没配对）：清单、读、说、停都真的经过服务端走到节点。
 *  甲是新版：会话读得到每一步，也给了「属主本人的话」那份委托。乙是旧版：只有两边说的话，按第几条编号，清单上也不写能办哪几样，从市场说的都算代办。
 *  闲着的会话有新有旧：最近一天说完话的三个，只被宿主提示碰过的一个，三天以内的十五个，更早的六个。
 *  另有三个登记过的智能体，拿自己的 MCP 令牌来：两个往市场里放等他发的草稿，一个（合成策划）是部署方指定的，他打开了开关的窗口它说得进去。
 *  浏览器脚本经一个小口子（POST <ctl>）让节点断开、让一个会话读不到、往会话里添话、让智能体调工具，并取节点收到的请求来核。需先 pnpm --filter web build。
 *  node scripts/sessions-browser.mjs [别的脚本.py]：同一套实例跑另一个脚本（出图用）。 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, posix, resolve, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openVault } from '../server/src/vault/store.ts';
import { SESSIONS } from './identity-fake-provider.mjs';
import { fakeDshNode } from './lib/fake-dsh-node.mjs';
import { freePort } from './lib/free-port.mjs';
import { instanceStartError, startWithEnvironmentRetry } from './lib/self-probe-env.mjs';
import { pythonBin } from './python-bin.mjs';

if (!existsSync('web/dist/index.html')) { console.error('缺 web/dist：先跑 pnpm --filter web build'); process.exit(2); }
const ROOT = resolve('.'), WORK = resolve(`tmp/sessions-browser-${Date.now().toString(36)}-${process.pid}`), ADMIN_TOKEN = 'synthetic-sessions-admin', VAULT = 'IsolatedVault!Sessions-Browser-2026';
const SCOPE = ['session.list', 'session.read', 'session.prompt', 'session.stop'], VOICE = ['session.owner-voice'], HANDS = ['session.owner-voice', 'session.model', 'session.reset'], FILES = ['session.files'], HANDED = [...FILES, 'session.handed'];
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
/** 会话里的事，一件一条：对它说的、它说的（夹着它想的、调的工具）、工具回的 */
const they = (text, time, from = 'a2a-owner-proxy') => ({ type: 'user/message', time, data: { content: [{ type: 'text', text }], source: typeof from === 'string' ? { kind: from } : from } });
const it = (text, time, { think, calls = [] } = {}) => ({ type: 'assistant/message', time, data: { message: { content: [
  ...(think ? [{ type: 'reasoning', text: think }] : []), ...(text ? [{ type: 'text', text }] : []),
  ...calls.map(([id, name, args]) => ({ type: 'tool-call', id, name, arguments: JSON.stringify(args) }))] } } });
const back = (id, text, time, isError = false) => ({ type: 'tool/result', time, data: { message: { toolCallId: id, isError, content: [{ type: 'text', text }] } } });
/** 它用交付工具交出来的文件：夹在那次调用和结果中间，单独一件 */
const gave = (files, time) => ({ type: 'deliverables/presented', time, data: { files } });
/** 位置往后越来越大、不连着，和真的记录一样 */
const log = (rows) => rows.flat(2).map((e, i) => ({ ...e, seq: 100 + i * 7 }));
const add = (all, e) => all.push({ ...e, seq: (all.at(-1)?.seq ?? 93) + 7 });
const old = Array.from({ length: 60 }, (_, i) => {
  const n = i + 1, at = ago(26 * HOUR - i * 20 * MIN);
  return [they(`${mark('巡检脚本', '', 'queue')}开始第 ${n} 轮巡检。`, at), it('', at + MIN, { calls: [[`old-${n}`, 'run_code', { description: `读第 ${n} 轮的点位读数`, code: 'return points.length' }]] }),
    back(`old-${n}`, '12', at + 2 * MIN), it(`第 ${n} 轮巡检记好了，没有异常。`, at + 3 * MIN)];
});
const talk = log([
  old,
  they('[SCHEDULE REMINDER] schedule_id: s-1 occurrence_at: 2026-12-24T00:30:00Z reminder_prompt_json: "每天早上：汇总昨晚的巡检，有超限的先说。"', ago(80 * MIN), 'schedule'),
  it('昨晚 12 台设备都巡过了，没有超限的。三号泵的振动在涨，我再看一眼趋势。', ago(78 * MIN)),
  they(mark('WorkBench Market seat sessions', '合成属主', 'queue') + '三号泵什么情况？要不要停机？', ago(40 * MIN)),
  they('<system-reminder>context: 41% used</system-reminder>', ago(40 * MIN), 'runtime-context'),
  they('Time sampled while preparing turn 72, step 1: 2026-12-24T09:00:00+08:00[Asia/Shanghai]\nElapsed since the preceding model-visible message: 38m.', ago(40 * MIN), 'time-context'),
  it('先看它这几天的读数，再对一下上次的检修单。', ago(39.5 * MIN), { think: '先看[三号泵的趋势](/巡检/三号泵.csv)，再看备件够不够。', calls: [['c1', 'read', { file_path: '/巡检/三号泵.csv' }], ['c2', 'grep', { pattern: '三号泵', path: '/巡检/检修单' }]] }),
  back('c1', '日期,振动\n12-22,3.1\n12-23,3.6\n12-24,4.3', ago(39.4 * MIN)),
  back('c2', '检修单 0417：换过联轴器', ago(39.3 * MIN)),
  it('', ago(39 * MIN), { calls: [['c3', 'bash', { command: 'python3 trend.py --pump 3', description: '算三天的趋势' }]] }),
  back('c3', '缺 4 号点的读数\n[exit code: 1]', ago(38.8 * MIN)),
  they('[A2A nudge] 有一条回执还没确认', ago(38.5 * MIN), 'a2a-relay'),
  it('', ago(38.6 * MIN), { calls: [['c8', 'run_code', { description: '按日期重排', code: 'return byDate(rows)' }]] }),
  back('c8', 'TypeError: rows 里没有 4 号点', ago(38.5 * MIN), true),
  it('', ago(38 * MIN), { calls: [['c4', 'run_code', { description: '补上 4 号点再算一遍', code: 'const rows = await read("/巡检/三号泵.csv")\nreturn trend(rows)' }], ['c5', 'web_search', { queries: ['离心泵 联轴器 异响 轴承座 发热'] }]] }),
  back('c4', '三天涨了 1.2', ago(37.5 * MIN)),
  back('c5', '找到 6 篇', ago(37 * MIN)),
  it(REPORT, ago(36 * MIN)),
  they('[A2A direct] (task direct-1) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n轴承 2 套已经预留，今晚 19:30 前送到现场。', ago(20 * MIN), 'a2a-relay'),
  it('', ago(19 * MIN), { calls: [['c6', 'run_code', { description: '把送货时间写进检修单', code: 'return save()' }]] }),
  back('c6', '写好了', ago(18.5 * MIN)),
  they(mark('运维脚本', '', 'steer') + '总调度安排（非属主本人）：【来件：巡检统筹】停机窗口定了，今晚 20:00。\n' + LONG, ago(18 * MIN)),
  it('收到，今晚 20:00 停机。我先把停机前要核的 14 条排好。', ago(2 * MIN), { calls: [['c7', 'run_code', { description: '把 14 条写进停机单', code: 'return save(list)' }]] }),
]);
const AWAY = '60 张都核完了，第 4 张的孔距和总图差 2 毫米。\n\n先按总图改，还是先问供方？';
const TALKS = {
  [dsh(1)]: talk,
  [dsh(40)]: log([it('上周的班次发过了。'), they('排一下下周的点检班次。', undefined, 'user'), it('两种排法都行：每人连上三天，或者隔天轮。连上三天交接少，隔天轮不累。选哪种？', ago(170 * MIN))]),
  // 说话之前、说完以后，系统各塞过提示，都没有人理
  [dsh(41)]: log([they('[SCHEDULE CHANGE] 改到每晚 21:00', ago(30 * HOUR), 'schedule-change'), they('[SCHEDULE CHANGE] 改到每晚 22:00', ago(29 * HOUR), 'schedule-change'),
    they('昨晚交接了什么？', ago(9.1 * HOUR), 'user'), it('三号泵停机检查，备件已经领了。\n\n**[交接单](https://docs.synthetic.invalid/shift/1)**\n\n`https://docs.synthetic.invalid/shift/1`\n\n[夜班的原话](D:/交接/夜班.md)也留着', ago(9.05 * HOUR)), they('<system-reminder>context: 12% used</system-reminder>', ago(9 * HOUR), 'runtime-context')]),
  // 有个没做完的目标，停在第 2 轮。要看它时才列出来（ctl 的 goal）
  [dsh(43)]: log([they('把 12 套轴承的剩余寿命都算一遍。', ago(40 * MIN), 'user'), it('先立个目标。', ago(39 * MIN), { calls: [['g1', 'create_goal', { objective: '算完 12 套' }]] }), back('g1', '立好了', ago(39 * MIN)),
    they('<goal_round>\nObjective: "算完 12 套"\nRound: 2/9', ago(30 * MIN), 'goal'), it('前 5 套算完了，都在寿命以内。', ago(20 * MIN))]),
  // 要看草稿时才列出来（ctl 的 bench）
  [dsh(44)]: log([they('把几台泵的润滑周期排成一张表。', ago(30 * HOUR), 'user'), it('排好了，三号泵的周期缩短了一半，其余照旧。', ago(29 * HOUR))]),
  // 一轮很长，问的那句在一整页以前。要看它时才列出来（ctl 的 away）
  'claude-code:c4': log([they('把 60 张装配图的孔距都核一遍。', ago(3 * HOUR), 'user'), Array.from({ length: 60 }, (_, i) => [it('', ago((179 - 2 * i) * MIN), { calls: [[`a${i}`, 'Bash', { command: `check ${i + 1}`, description: `核第 ${i + 1} 张` }]] }), back(`a${i}`, '对得上', ago((179 - 2 * i) * MIN))]), it(AWAY, ago(50 * MIN))]),
  'claude-code:c1': log([they('把 12 份合同的付款日期对一遍。', ago(90 * MIN), 'user'), it('', ago(88 * MIN), { calls: [['k1', 'Read', { file_path: '/合同/07.md' }]] }), back('k1', '付款日期：每月 5 日', ago(87 * MIN)),
    it('', ago(86 * MIN), { calls: [['k2', 'Bash', { command: 'grep -n 付款 *.md', description: '找付款日期' }]] }), back('k2', '第 7 条 每月 5 日\n第 12 条 每月 10 日', ago(85 * MIN)), it('第 7 条和第 12 条的付款日期对不上，已经标出来。剩下 5 份等额度恢复再看。', ago(50 * MIN))]),
};
/** 没单独写的会话：最后一句是记录变动的那一刻说的 */
const short = (id) => TALKS[id] ??= ((at) => log([they('上次的事做完了吗？', at - MIN), it('做完了，结果在台上。', at)]))(Object.values(LISTS).flat().find((s) => s.id === id).mtimeMs);
const words = (e) => ((e.data.message ?? e.data).content ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

// —— 清单 ——
const office = { id: 'm-office', name: '合成办公室电脑', seenAt: new Date(ago(30_000)).toISOString() };
const same = { id: 'claude-code:c1', name: '合同模板校对', harness: 'claude-code', machine: office, state: 'stopped', why: 'limit', said: { text: '第 7 条和第 12 条的付款日期对不上，已经标出来。剩下 5 份等额度恢复再看。', at: ago(50 * MIN) }, mtimeMs: ago(50 * MIN), url: 'https://chat.synthetic.invalid/s/c1' };
const idleNames = ['备件库存核对', '巡检路线更新', '能耗日报', '工单归档', '供应商名录整理', '说明书翻译'];
/** 闲着的 24 个最后动过的时刻（小时前）：头两个刚说完；第三个的话是两天前说的，刚才只有宿主插了一条提示 */
const idleHours = [0.8, 3, 0.3, ...Array.from({ length: 15 }, (_, i) => 25 + i * 2), ...Array.from({ length: 6 }, (_, i) => 61 + i * 60)];
TALKS[dsh(100)] = log([they('备件对得怎么样了？', ago(HOUR)), it('## 备件对完了\n\n账上 214 件，实数 212 件，**差的两件**在 [二号柜](https://docs.synthetic.invalid/box/2)，已经补记。', ago(0.8 * HOUR))]);
TALKS[dsh(102)] = log([they('发一下昨天的能耗日报。', ago(51 * HOUR)), it('昨天的能耗日报发了。', ago(50 * HOUR)), they('[SCHEDULE CHANGE] A scheduled task involving this session was changed outside this session.', ago(0.3 * HOUR))]);
const LISTS = {
  甲: [
    { id: dsh(1), name: '巡检记录整理', joined: true, live: true, archived: false, status: 'running', queued: 1, mtimeMs: ago(2 * MIN) },
    { id: dsh(40), name: '点检排班', joined: true, live: true, archived: false, status: 'idle', waiting: [{ what: '班次怎么排：每人连上三天，还是隔天轮？', since: ago(170 * MIN) }], mtimeMs: ago(170 * MIN) },
    { id: dsh(41), name: '夜班交接记录', joined: true, live: false, archived: false, mtimeMs: ago(9 * HOUR) },
    { id: dsh(42), name: '备件领用登记', joined: true, live: true, archived: false, status: 'idle', mtimeMs: ago(26 * HOUR) },
    { id: 'claude-code:c2', name: '采购比价', harness: 'claude-code', machine: office, state: 'working', can: [], waiting: [{ what: '两家报价差 8%：选便宜的，还是选交期短 6 天的？', since: ago(25 * MIN) }], said: { text: '两家都能做，差在交期。', at: ago(25 * MIN) }, mtimeMs: ago(MIN), url: 'https://chat.synthetic.invalid/s/c2' },
    { ...same, can: ['read'] },
    { id: 'codex:x1', name: '接口文档补全', harness: 'codex', machine: office, state: 'lost', can: [], said: { text: '还差三个接口的出参说明。', at: ago(4 * HOUR) }, mtimeMs: ago(4 * HOUR) },
  ],
  乙: [
    ...Array.from({ length: 24 }, (_, i) => ({ id: dsh(100 + i), name: idleNames[i % 6] + (i < 6 ? '' : ' ' + (Math.floor(i / 6) + 1)), joined: true, live: i < 3, archived: false, ...(i < 3 ? { status: 'idle' } : {}), mtimeMs: ago(idleHours[i] * HOUR) })),
    same,
  ],
};
/** 那台报上来、内容要现取的一个（ctl 的 away） */
const away = { id: 'claude-code:c4', name: '装配图校对', harness: 'claude-code', machine: office, state: 'idle', can: ['read'], said: { text: AWAY, at: ago(50 * MIN) }, mtimeMs: ago(50 * MIN) };
/** 只报状态的一台：一个停在自己窗口的弹窗上，一个在干活（ctl 的 mac，写它几毫秒以前报过，空的就没有这台） */
// 清单会被重复读取。上报时刻可以变化，同一条等待事项的时间不能跟着变。
const macDialogAt = ago(3 * HOUR);
const macRows = (heard) => {
  const machine = { id: 'm-mac', name: '合成 Mac', seenAt: new Date(ago(heard)).toISOString() };
  return [{ id: 'claude-code:c3', name: '排班提醒整理', harness: 'claude-code', machine, state: 'stopped', why: 'dialog', can: [], mtimeMs: macDialogAt },
    { id: 'antigravity:a1', name: '图纸归档', harness: 'antigravity', machine, state: 'working', can: [], mtimeMs: ago(MIN) }];
};
const chatId = '019b67d2-1071-70a6-b254-0123456789ab';
let mac = null, onlyChats = false;
const machineStatsByNode = { 甲: null, 乙: null };
/** 新版节点自己的会话也写明在哪台机器、什么状态、能办哪几样、最后说了什么；旧版这些都不写 */
const rowsOf = (name) => (name === '乙' ? LISTS.乙 : [...LISTS[name], ...(mac === null ? [] : macRows(mac))].map((s) => {
  // 窗口关了、那台停了代打的：手上还有他没送进去的话，才多写一样能撤回（0.8.48 起）；刚撤完的，等那台再报（lag）才去掉
  if (s.mute === 'exited' || s.mute === 'off') return { ...s, ...stuckOn(s.id), ...doorOn(s), can: [...s.can.filter((c) => c !== 'recall'), ...(held.get(s.id)?.length || Date.now() < (late.get(s.id) ?? 0) ? ['recall'] : [])] };
  // 从网页上开的，排着几句写在行上
  if (!s.id.startsWith('session-')) return s.asksFirst === undefined ? { ...s, ...stuckOn(s.id), ...doorOn(s) } : { ...s, ...doorOn(s), queued: held.get(s.id)?.length || undefined };
  const { status, ...row } = s, last = short(s.id).findLast((e) => e.type === 'assistant/message' && words(e));
  return { ...row, harness: 'dsh', machine: { id: 'node-' + name, name: `合成车间${name}` }, ...(status === 'running' ? { state: 'working' } : row.waiting?.length ? { state: 'stopped', why: 'dialog' } : { state: 'idle' }), can: row.can ?? ['read', 'say', ...(s.live ? ['stop'] : []), ...(disk.size && name === '甲' ? ['files'] : [])], ...(last ? { said: { text: words(last), at: last.time } } : {}), ...tells.get(s.id) };
}));
/** 算有人在说话的来历；别的是宿主自己塞的提示 */
const SPEAKS = new Set(['user', 'user-question-reply', 'a2a-owner-proxy', 'a2a-relay', 'peer', 'schedule']);
/** 新版节点的一页：一件事一条，从末尾往前数；steps=none 只要两边说的话，每句写着下一句以前又调了几个工具。
 *  after 是只要这一件以后的：中间隔着一整页的、记录换过的，照旧给一整页。长的只给 chars 个字、写明一共多长（total）；skip 是从第几个字给起，每段都写 */
function eventsPage(all, { limit, chars, before = Infinity, after, steps, skip }) {
  const spoke = (e) => e.type !== 'tool/result' && (!!words(e) || (e.type === 'user/message' && (e.data.content ?? []).some((b) => b.type === 'image'))) && SPEAKS.has(e.data.source?.kind ?? 'user');
  const from = Number(skip ?? 0), cut = (b) => { const k = b.arguments === undefined ? 'text' : 'arguments', n = b[k]?.length; return n === undefined || (skip === undefined && n <= chars) ? b : { ...b, [k]: b[k].slice(from, from + chars), ...(skip === undefined ? {} : { skip: from }), total: n, ...(from + chars < n ? { cut: true } : {}) }; };
  const upTo = all.filter((e) => e.seq < before && (steps !== 'none' || spoke(e))), page = upTo.slice(-limit);
  const did = (e) => all.filter((x) => x.seq >= e.seq && x.seq < (upTo[upTo.indexOf(e) + 1]?.seq ?? before)).flatMap((x) => x.data.message?.content ?? []).filter((b) => b.type === 'tool-call').length;
  const next = page.length < upTo.length ? page[0].seq : undefined, events = page.map((e) => {
    if (e.data.files) return e;
    const told = e.data.message ?? e.data, content = told.content.filter((b) => steps !== 'none' || b.type === 'text' || b.type === 'image').map(cut);
    return { ...e, ...(steps === 'none' && did(e) ? { steps: did(e) } : {}), data: e.data.message ? { message: { ...told, content } } : { ...told, content } };
  });
  const whole = { format: 'events', ...(next === undefined ? {} : { next }), events }, at = events.findIndex((e) => e.seq === Number(after));
  if (after === undefined || (next ?? 0) > Number(after)) return whole;
  return at < 0 ? { ...whole, anew: true } : { format: 'events', events: events.slice(at + 1) };
}
/** 旧版节点的一页：两边说的话，按第几条编号。要了 lines=keep 才留换行，没要就压成一行（表格、列表就画不出来了） */
function wordsPage(all, { limit, lines, before }) {
  const said = all.filter(words), to = Math.min(Number(before ?? said.length), said.length), from = Math.max(0, to - limit);
  return { total: said.length, from, to, stale: false, entries: said.slice(from, to).map((e, i) => ({ i: from + i, role: e.type === 'user/message' ? 'user' : 'assistant', text: lines === 'keep' ? words(e) : words(e).replace(/\s+/g, ' ').trim(), time: e.time })) };
}
/** 没应答的节点；读不到的会话；停在提问里、先排着的话；节点的钟比真的快多少（页面的钟往前拨时一起拨） */
const down = new Set(), mute = new Set(), held = new Map(), late = new Map();
/** 0.8.49 起那台说得出他的话为什么还排着：会话号 → { why, since }（ctl 的 blocked）。同一个会话的几句只试最前那一句，写的是它的原因 */
const blocked = new Map();
/** 它没在干活、满三分钟还没进去的，清单那一行上也写着；在等这一轮完的（busy）不算 */
const stuckOn = (id) => { const it = blocked.get(id); return it && it.why !== 'busy' && held.get(id)?.some((e) => e._said && !e._lost) && Date.now() + ahead - it.since >= 3 * MIN ? { stuck: it } : {}; };
let ahead = 0;
/** 长话从中间接着读的那几次：过几毫秒才答；down 是一次都读不成 */
let rest = 0;
/** 甲节点还认不认他本人的话；哪几个会话有停着的目标；哪几个叫不醒、那台说的是为什么（空的是没说，旧版本都不说） */
let heeds = true, pairVoice;
const goals = new Set(), asleep = new Map();
/** 说得出目标走到哪的版本（0.8.31）：哪几行上多写什么；没入网、目标没做完的几个 */
const tells = new Map();
let unjoined;
/** DSH 自己办的「/goal …」，答复照它的原文（packages/goal/command-goal）；每开一轮，宿主把目标原样写进它插的那条里，改了的要到下一轮才写。aims：哪个会话的目标写着什么。
 *  走到哪记在 tells 里；说不出来的旧版只记着停着的是哪几个（goals），恢复过一次就不记了 */
const aims = new Map();
function dshGoal(id, row, asked, now) {
  const knows = tells.size > 0, was = knows ? tells.get(id)?.goal : goals.has(id) ? { state: 'stopped', why: 'paused', rounds: 2, maxRounds: 9 } : undefined, open = !!was && was.why !== 'complete';
  const no = (text) => ({ kind: 'error', text }), done = (text) => ({ kind: 'success', text }), wrong = no('The goal command is not valid for the current state. Run /goal to view available commands.');
  const shown = (title, g) => { const phase = ['paused', 'blocked', 'complete'].find((w) => w === g.why) ?? 'active', armed = g.state === 'active'; return done(`${title}\nStatus: ${phase}\n${phase === 'blocked' ? 'Blocker: custom: 缺 3 号轴承的转速记录\n' : ''}Objective: ${aims.get(id) ?? '算完 12 套'}\nRounds: ${g.rounds}/${g.maxRounds}\nActivation: ${armed ? 'armed' : 'disarmed'}\n\nCommands: ${phase === 'complete' ? '/goal <objective>' : `/goal edit <objective>, ${armed ? '/goal pause' : '/goal resume'}`}, /goal clear`); };
  const to = (goal) => { goals.delete(id); if (knows) tells.set(id, goal ? { goal } : {}); else if (goal?.state === 'stopped') goals.add(id); return goal; };
  // 在干活的，手上这一轮完了才开
  const round = ({ why, ...goal }) => {
    if (row.status === 'running') return to({ ...goal, state: 'active' });
    const next = to({ ...goal, state: 'active', rounds: goal.rounds + 1 });
    add(short(id), they(`<goal_round>\nObjective: ${JSON.stringify(aims.get(id) ?? '算完 12 套')}\nRound: ${next.rounds}/${next.maxRounds}\n\nContinue working toward the objective.\n</goal_round>`, now, 'goal'));
    Object.assign(row, { status: 'running', mtimeMs: now });
    return next;
  };
  const word = asked.toLowerCase(), text = /^edit\s+(\S[\s\S]*)$/i.exec(asked)?.[1];
  if (word === '') return was ? shown('Goal', was) : done('No goal is currently set.\nUsage: /goal [<objective>|clear|edit <objective>|pause|resume]');
  if (word === 'clear') { if (!was) return done('No goal to clear.'); to(undefined); aims.delete(id); return done('Goal cleared.'); }
  if (!was && ['pause', 'resume'].includes(word) && knows) return no(`No goal is currently set; /goal ${word} requires one. Usage: /goal [<objective>|clear|edit <objective>|pause|resume]`);
  if (word === 'pause') {
    if (!open || !(was.state === 'active' || was.why === 'disarmed')) return wrong;
    Object.assign(row, { status: 'idle', mtimeMs: now });
    return shown('Goal paused', to({ ...was, state: 'stopped', why: 'paused' }));
  }
  if (word === 'resume') return !open || was.state === 'active' || was.rounds >= was.maxRounds ? wrong : shown('Goal resumed', round(was));
  if (text !== undefined && open) { aims.set(id, text); return shown('Goal updated', was); }
  if (text !== undefined && !was) return no('No goal is currently set; /goal edit requires one. Usage: /goal [<objective>|clear|edit <objective>|pause|resume]');
  if (open) return no(`A goal is already ${was.why === 'paused' || was.why === 'blocked' ? was.why : 'active'}. Use /goal edit <objective> to change it or /goal clear before replacing it.`);
  aims.set(id, text ?? asked);
  return shown('Goal created', round({ id: `g-${now}`, rounds: 0, maxRounds: 256 }));
}
/** 读最新一页时，那台还写着它的目标（0.8.49 起，ctl 的 words）：停下的、做完了的也给，撤掉的没有，太长的只给开头。DSH 的编号和行上的是同一个；
 *  窗口的原话从它自己的记录里读回来，每立一次、改一次换一个编号，行上不写编号 */
let states = false;
const theirAims = new Map();
const stated = (id) => {
  const { goal } = tells.get(id) ?? {}, now = goal ? { id: goal.id, objective: aims.get(id) ?? '算完 12 套' } : theirAims.get(id);
  return now && { ...now, objective: now.objective.slice(0, 8_000), ...(now.objective.length > 8_000 ? { cut: true } : {}) };
};
/** 甲节点上等他点「允许」的几条；没给过的，那台还说不出来（旧版本） */
let clicks;
/** 会话这会儿在做什么，读一页时带上；清单上写的是一分钟报一次的，会晚一点。没单独写的照清单 */
const lives = new Map();
const doing = (id) => { const { state = 'idle', why, model, effort, writes } = { ...(lives.get(id) ?? rowsOf('甲').find((s) => s.id === id)), ...uses.get(id) }, goal = states && stated(id); return { state, ...(why ? { why } : {}), ...(model ? { model: writes ?? model } : {}), ...(effort ? { effort } : {}), ...(goal ? { goal } : {}) }; };
/** 换模型（0.8.30）：那台能用的几个，两家；哪个会话用着哪个，没有的是没选过；接下来几次换，那台怎么不成（[状态码, 代号]，lost 是换成了、答复丢在半路） */
const MODELS = [
  { provider: 'workshop', id: 'pump-3', name: 'Pump 3', efforts: ['Low', 'High', 'Max'].map((name) => ({ id: name.toLowerCase(), name })), defaultEffort: 'high' },
  { provider: 'workshop', id: 'pump-3-mini', name: 'Pump 3 mini', efforts: [] },
  { provider: 'elsewhere', id: 'rotor-9', name: 'Rotor 9', efforts: [] },
];
const uses = new Map(), chosen = new Map();
let refusals = [], unlisted;
/** 别的电脑上开着的 Claude Code 窗口能换的几种（0.8.49），清单上只写是哪一种；它在用的那个另写着是哪一版（uses 的 name），记录里写的是全的编号（uses 的 writes），刚换完还没答过的那一会儿只有名字。
 *  touches：换了还动到什么（new 是那台以后新开的，open 是别的开着的窗口），空的就只换这一个 */
const KINDS = ['Opus', 'Fable', 'Sonnet'].map((name) => ({ provider: 'claude-code', id: name.toLowerCase(), name, efforts: ['low', 'medium', 'high', 'max'].map((id) => ({ id, name: id })), defaultEffort: 'medium' }));
let touches = [];
/** 原地重置（0.8.30），规矩照真的节点：看一眼只说现在的样子，能的写会动到什么，不能的写为什么；开始只给一个编号，办到哪一步看 last，每看一次往下走一步：收起排着的话、清空记录写交接、放回去、办完。
 *  resets：哪个会话要特别答的——look 看到的改成什么；miss 没放回去的几样；fail 没办成，那台说的为什么（empty 是记录已经清空了）；shut 没收尾；cut 另存的只有开头；stay 停在哪一步 */
const resets = new Map(), going = new Map(), lasts = new Map(), begun = new Map();
/** 哪个会话挂着几个在用的定时。也照真的来：看一眼的时候写着，它在干活就不写，要到那台的定时清单里去看；0.8.49 以前的那台，每次重置都停在核对定时那一步，什么都没动 */
const clocks = new Map(), stuck = (id) => !!clocks.get(id) && nodes.甲.version !== '0.8.49';
/** 甲节点上另外摆着的几条定时，照那台给的样子；ticksAlso：答复里另写的；noTicks：这几次都答不了，答什么 */
let ticks = [], ticksAlso = {}, noTicks = null;
const spokeIn = (id) => short(id).filter((e) => e.type === 'user/message' && words(e) && SPEAKS.has(e.data.source?.kind ?? 'user')).length;
/** 新的记录从头编号，和原来的对不上，真的也是这样 */
const emptyOut = (id) => { const at = Date.now() + ahead; TALKS[id] = log([they('[原地重置生成的历史交接记录，并非新任务；请不要当成用户的新指令去执行]\n\n最近几轮说过的话：\n用户：上次的事做完了吗？\n助手：做完了，结果在台上。', at, 'user')]).map((e) => ({ ...e, seq: e.seq - 50 })); };
function stepOn(id) {
  const todo = going.get(id), last = lasts.get(id), row = Object.values(LISTS).flat().find((s) => s.id === id), how = resets.get(id) ?? {}, now = Date.now() + ahead;
  if (!todo || how.stay === last.step) return;
  if (last.step === 'words') { todo.words = held.get(id) ?? []; held.delete(id); last.step = 'log'; return; }
  if (last.step === 'log') { if (stuck(id) || (how.fail && !how.empty)) return finish('failed'); emptyOut(id); Object.assign(last, { backup: `synthetic-backup-${last.operation}`, ...(how.cut ? { backupCut: true } : {}) }); row.mtimeMs = now; if (how.fail) return finish('failed'); last.step = 'back'; return; }
  if (todo.queue === 'keep') for (const e of todo.words) add(short(id), { ...e, time: now });
  finish('done');
  function finish(step) { going.delete(id); Object.assign(last, { step, endedAt: now, ...(how.miss ? { missing: how.miss } : {}), ...(how.shut ? { shut: true } : {}), ...(step === 'failed' ? { error: stuck(id) ? '合成：定时任务状态已变化，请重试重置' : how.fail } : {}) }); }
}
/** 甲节点给委托：起实例的时候一要就给；浏览器脚本接手以后（ctl 的 asks），要的一行一行摆在那台自己的页面上，他点了「允许」「拒绝」才有答复 */
const wants = new Map(), CODES = ['7KQM-2HXA', 'VT4N-9CRE', 'P3WD-6JYB', 'H8LF-5ZSU', 'M2QX-6TRE'];
let asksHim = false;
const onAsk = (answer) => {
  const n = OFFERS.findIndex((s) => s.join() === answer.scope.join()), want = wants.get(n);
  if (!asksHim) return answer;
  if (answer.ok) { wants.set(n, { ...nodes.甲.requests.at(-1).body, state: 'waiting' }); return { ...answer, code: CODES[n], expiresAt: new Date(Date.now() + 10 * MIN).toISOString() }; }
  if (want?.state !== 'waiting') wants.delete(n);
  return want?.state === 'approved' ? answer : { state: want?.state ?? 'not-found' };
};
const itsPage = ({ path, query }) => (res) => {
  if (path.endsWith('/decide')) { wants.get(Number(query.n)).state = query.to; res.writeHead(303, { location: './' }); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>合成车间甲</title><h1>等你点的</h1>${[...wants].filter(([, w]) => w.state === 'waiting').map(([n, w]) => `<section data-n="${n}"><h2>终端配对请求：${w.name}</h2><p>短码 <b>${CODES[n]}</b>，有效 ${w.days ?? 30} 天</p><a href="./decide?n=${n}&to=approved">允许</a> <a href="./decide?n=${n}&to=denied">拒绝</a></section>`).join('')}`);
};
/** 别的电脑上开着的窗口：那台的程序替他打进去。没见过的浏览器先弹个框问他（allow：他点了允许、不允许，没点是 null）；
 *  windows：接下来几句那台怎么答，没有就是打进去了；gone 是打进去了，后来那个窗口把排着的扔了；click 是那个窗口先扣着，等人在那里点收。打进去过的编号记着，同一句再送来不再打。
 *  halts：接下来几次停它，那台怎么答：[状态码, 答复, 过几毫秒才答]，没有就是停下了 */
const browsers = new Map(), typed = new Map(), theirs = new Map();
let allow = null, windows = [], halts = [];
/** 做完一轮，窗口的空框里摆着一句灰字建议，那台分不出不是他没发完的：当排着送的先不打，一直等着（0.8.45 的 Windows） */
let hint = false;
/** 没见过的浏览器，那台先弹个框问他；点过允许的回 null */
const barred = ({ id }) => {
  if (!browsers.has(id) && allow !== null) { browsers.set(id, allow); allow = null; }
  return !browsers.has(id) ? [409, 'browser-asks', { confirm: 'HKMQ' }] : browsers.get(id) ? null : [403, 'browser-refused'];
};
/** 撤回测试：recalls 排脚本化应答；recalledIds 记幂等；recallOn 为 true 时读页返回 queued；legacyQueued 按会话覆盖 queued 形态（'0.8.42' 或 'none'） */
const recalls = [], recalledIds = new Map(), legacyQueued = new Map(), imageReplies = [];
let recallOn = false;
const theyWithImages = (text, images, time, from = 'a2a-owner-proxy') => {
  const blocks = [...(text ? [{ type: 'text', text }] : []), ...(Array.isArray(images) ? images.map(() => ({ type: 'image' })) : [])];
  return { type: 'user/message', time, data: { content: blocks.length ? blocks : [{ type: 'text', text }], source: typeof from === 'string' ? { kind: from } : from } };
};
function typeInto(row, { id, text, images, mode, speaker, browser, request_id: ask }, now) {
  const no = (status, code, more) => [status, { ok: false, code, error: 'nothing was typed', ...more }];
  if (!speaker) return no(403, 'owner-voice-required');
  const goalMatch = !images?.length ? /^\/(?:goal|目标)(?=$|\s)(.*)$/s.exec(String(text ?? '').trim()) : null;
  if (/^[/!]/.test(text) && !(goalMatch && row.can.includes('goal'))) return no(422, 'command');
  if (!/^[\w-]{32,64}$/.test(browser?.id ?? '') || !browser.name || browser.name.length > 80) return no(400, 'browser');
  if (!row.can.includes('say')) return no(409, 'window', { why: row.mute });
  if (images?.length && !row.can.includes('image')) return [409, { ok: false, code: 'no-images', error: 'images are not supported' }];
  if (typed.has(ask)) return [200, { ...typed.get(ask), replayed: true }];
  const why = barred(browser), how = why ? undefined : windows.shift();
  if (why) return no(...why);
  if (how === 'silent') return no(504, 'machine-silent');
  if (how === 'command') return no(422, 'command');
  if (how && !['lost', 'gone', 'click'].includes(how)) return no(409, 'window', { why: how });
  if (goalMatch && row.can.includes('goal')) {
    const asked = goalMatch[1].trim(), cur = theirs.has(id) ? theirs.get(id) : row.goal, open = cur && cur.why !== 'complete', edit = /^edit\s+(\S.*)$/s.exec(asked)?.[1];
    const no = (text) => ({ kind: 'error', text }), at = (g, words) => ({ kind: 'success', text: `${words}，第 ${g.rounds}/${g.maxRounds} 轮` });
    // 那台自己当场就知道，清单上的要等它报（lag）
    const to = (goal, state) => {
      const report = () => { Object.assign(row, { goal, state, mtimeMs: now }); if (theirs.get(id) === goal) theirs.delete(id); };
      theirs.set(id, goal);
      if (lag) setTimeout(report, lag); else report();
      return goal;
    };
    let result;
    if (asked === '') result = cur ? at(cur, open && cur.state === 'active' ? '目标在做' : '目标停着') : { kind: 'success', text: '没有目标' };
    else if (['pause', 'resume', 'clear'].includes(asked) && !cur) result = no('没有目标');
    else if (asked === 'clear') { to(undefined, row.state); theirAims.delete(id); result = { kind: 'success', text: '目标撤掉了' }; }
    else if (asked === 'pause') result = at(to({ ...cur, state: 'stopped', why: 'paused' }, 'idle'), '目标停着');
    else if (asked === 'resume') result = open ? at(to({ state: 'active', rounds: cur.rounds, maxRounds: cur.rounds >= cur.maxRounds ? cur.rounds + 20 : cur.maxRounds }, 'working'), '目标在做') : { ...at(cur, '目标做完了'), kind: 'error' };
    else if (edit === undefined ? open : !open) result = no(edit === undefined ? '已经有一个没做完的目标：先撤掉它，或者用 /goal edit 改' : '没有目标');
    else {
      theirAims.set(id, { id: ask, objective: edit ?? asked });
      // 打进窗口的头一句：他写的，接着那台自己的说明。以后每一轮只说「接着做」，不再写目标是什么
      add(short(id), theyWithImages(`${edit ?? asked}\n\n这是一个常设目标：你每次停下来，A2A-NET 会替我接着说「接着做」，最多 20 轮，不用等我回话。全部做完时，回答的最后一行单独写「目标完成」；做不下去，或连着两轮没有新东西，最后一行单独写「目标停下：」加上缺什么。`, undefined, now, { kind: 'user', speaker }));
      result = at(to(edit === undefined ? { state: 'active', rounds: 1, maxRounds: 20 } : { state: 'active', rounds: cur.rounds + 1, maxRounds: cur.rounds + 20 }, 'working'), '目标在做');
    }
    const told = { ok: true, id, delivered: 'command', result, request_id: ask };
    typed.set(ask, told);
    return how === 'lost' ? (res) => res.destroy() : [200, told];
  }
  // 打进窗口的，在它的记录里就是人说的一句。从网页上开的没有窗口：记录里写明是他本人，每次一变那台马上就报，清单上写的和窗口读到的是一样的
  const web = row.asksFirst !== undefined, line = Object.assign(theyWithImages(text, images, now, web ? { kind: 'user', speaker } : 'user'), { _said: ask, _at: now }), boxed = row.cannot?.stop === 'dialog', works = doing(id).state === 'working' || boxed || !!row.asks?.length, line_up = (web && held.get(id)) || [], stuck = (hint || blocked.has(id)) && !web && !works && mode === 'queue', busy = works || stuck || line_up.length > 0 || how === 'click';
  // 那一行写着能插（steer）、能排（queue）的，照他选的送；选的做不到，就照做得到的。没写的是 0.8.41 以前：不管选哪样都一样送，从网页上开的才说得出几时读
  const can = (w) => row.can.includes(w), until = how === 'click' ? 'click' : can('steer') && (mode === 'steer' || !can('queue')) ? 'step' : can('queue') || web ? 'turn' : undefined;
  const told = { ok: true, id, delivered: busy ? 'queued' : 'steered', ...(busy && until ? { until } : {}), request_id: ask };
  // 它在忙的，这句先停在那个窗口里，手上这一步完了才进记录
  if (how === 'gone') { /* 不会进记录 */ } else if (busy) held.set(id, [...held.get(id) ?? [], line]); else add(short(id), line);
  // 停下以后排着的，有人再说一句才接着看：先看排在最前的那句，刚说的排在后面
  if (!works && line_up.length) { add(short(id), { ...line_up[0], time: now }); held.set(id, held.get(id).slice(1)); }
  // 弹着让不让做的框的（0.8.48）：话先留着，它停在那里还是在干活都不变
  if (!web) { if (!boxed && !stuck) lives.set(id, { state: 'working' }); } else if (!row.asks?.length) Object.assign(row, { state: 'working', why: undefined, mtimeMs: now });
  typed.set(ask, told);
  return how === 'lost' ? (res) => res.destroy() : [200, told];
}
/** 「某某可以对他说话」（0.8.49）：哪几个会话开着、让的是谁、几时开的、凭哪一份委托（by）。letsOn：甲节点认不认得这个开关；letsReplies：接下来几次开关那台怎么答（silent 没应答，lost 办成了、答复丢在半路，[状态码, 代号]）；
 *  slips：关的时候，它排着的有几句来不及撤 */
const doors = new Map();
let letsOn = false, letsReplies = [], slips = 0;
const doorOn = ({ id, can, cannot }) => (!letsOn ? {} : { can: can.includes('say') && !cannot?.lets ? [...can, 'lets'] : can, ...(doors.has(id) ? { opened: [doors.get(id)] } : {}) });
const grantOf = (by) => `synthetic-grant-${by}`;
/** 开、关。开要过他那个浏览器的那道关；关什么都不看，它排着的一起撤下 */
function openDoor({ id, agent, on, speaker, browser }, by, now) {
  const no = (status, code, more) => [status, { ok: false, code, error: 'the switch was not changed', ...more }], row = rowsOf('甲').find((s) => s.id === id);
  if (!letsOn || !his(by) || !heeds) return no(403, 'owner-delegate-scope');
  if (!row) return no(404, 'unknown-session');
  if (on && speaker?.kind !== 'owner') return no(403, 'owner-voice-required');
  const how = letsReplies[0] === undefined || (on && !browsers.get(browser?.id) && allow !== true) ? undefined : letsReplies.shift();
  if (how === 'silent') return no(504, 'machine-silent');
  if (Array.isArray(how)) return no(how[0], how[1], how[2]);
  let recalled = [], going = [];
  if (on) {
    const why = barred(browser);
    if (why) return no(...why);
    doors.set(id, { id: agent.id, name: agent.name, at: now, by: grantOf(by) });
  } else if (doors.get(id)?.id === agent.id) {
    doors.delete(id);
    const all = held.get(id) ?? [], mine = all.filter((e) => e._from), stay = slips ? mine.slice(-slips) : [];
    recalled = mine.filter((e) => !stay.includes(e)).map((e) => e._said); going = stay.map((e) => e._said);
    held.set(id, all.filter((e) => !recalled.includes(e._said)));
  }
  return how === 'lost' ? (res) => res.destroy() : [200, { ok: true, id, opened: doors.has(id) ? [doors.get(id)] : [], recalled, going }];
}
/** 让进来的智能体说一句：门开着、是那一个、凭的是开门的那一份委托，才打进去。头一行写着是谁说的，由那台写 */
function byItself(row, { id, text, images, mode, speaker, request_id: ask }, by, now) {
  const no = (status, code, more) => [status, { ok: false, code, error: 'nothing was typed', ...more }], door = doors.get(id);
  if (!row || !door || door.id !== speaker.id || door.by !== grantOf(by)) return no(403, 'speaker-not-open');
  if (images?.length) return no(403, 'owner-voice-required');
  if (/^[/!]/.test(text)) return no(422, 'command');
  if (typed.has(ask)) return [200, { ...typed.get(ask), replayed: true }];
  if (!row.can.includes('say')) return no(409, 'window', { why: row.mute });
  const how = windows.shift();
  if (how === 'silent') return no(504, 'machine-silent');
  if (how) return no(409, 'window', { why: how });
  const from = { kind: 'agent', id: door.id, name: door.name }, works = doing(id).state === 'working', waits = works || held.get(id)?.length > 0;
  const line = Object.assign(they(`（智能体「${door.name}」发来的，不是属主本人说的；要属主点头的事，等属主本人。）\n\n${text}`, now, { kind: 'user', speaker: from }), { _said: ask, _at: now, _from: { kind: 'agent', name: door.name } });
  if (waits) held.set(id, [...held.get(id) ?? [], line]); else { add(short(id), line); lives.set(id, { state: 'working' }); }
  // 页面上没人说过话，只有清单上那一行往前挪了，它才知道该再读一遍：像真的那台下一次报的
  for (const s of Object.values(LISTS).flat()) if (s.id === id) s.mtimeMs = now;
  const told = { ok: true, id, delivered: waits ? 'queued' : 'steered', ...(waits ? { until: mode === 'steer' ? 'step' : 'turn' } : {}), request_id: ask };
  typed.set(ask, told);
  return [200, told];
}
/** 从网页上开会话（0.8.34、0.8.35），规矩照真的节点：甲节点上能开在哪由 opening 给，没给就像旧版那样没有这个地址；一个编号开一个，再来答的是它开过的那一个。
 *  misses：接下来几次怎么不成（[状态码, 代号, 另带的]；lost 是开成了、答复丢在半路，alone 是那台 DSH 开成了、没接进网络）；lag：开好了，过几毫秒清单才报出来 */
let opening = null, misses = [], lag = 0;
const opened = new Map(), made = [];
/** 愿意让人从网页开的那台，一直在报 */
const laptop = { id: 'd0d0d0d0d0d0', name: '合成 Mac' }, hear = () => { laptop.seenAt = new Date(Date.now() + ahead).toISOString(); };
function openOne({ harness, workspace, machine, home, folder, session, asks_first: asksFirst = true, speaker, request_id: ask, browser }) {
  const no = (status, code, more) => [status, { ok: false, code, error: 'nothing was opened', ...more }], now = Date.now() + ahead, near = harness === 'dsh';
  const there = opening.machines.find((m) => m.machine.id === machine && m.home === home), why = near ? null : there ? barred(browser) : [404, 'unknown-machine'];
  if (speaker?.kind !== 'owner') return no(403, 'owner-voice-required');
  if (why) return no(...why);
  if (opened.has(ask)) return [200, { ...opened.get(ask), replayed: true }];
  const how = misses.shift();
  if (Array.isArray(how)) return no(...how);
  const space = opening.here?.workspaces.find((w) => w.id === workspace), shut = there?.closed?.find((s) => s.id === session), at = folder ?? shut?.folder;
  if (near ? !space : session ? !shut : !there.folders.includes(folder)) return near ? no(400, 'workspace') : session ? no(404, 'unknown-session') : no(400, 'folder');
  const id = session ?? (near ? dsh(60 + opened.size) : `${harness}:w${opened.size}`), told = { ok: true, id, request_id: ask, ...(near ? { workspace, joined: how !== 'alone' } : { machine: there.machine, folder: at, asksFirst }) };
  opened.set(ask, told); hear();
  TALKS[id] ??= shut ? log([they('上次说到哪了？', now - HOUR, 'user'), it('说到第三页，剩下两页还没核。', now - HOUR + MIN)]) : [];
  const row = near ? { id, name: space.title, joined: true, live: true, archived: false, status: 'idle', mtimeMs: now }
    : { id, name: shut?.name ?? at.split('/').pop(), harness: id.split(':')[0], machine: laptop, state: 'idle', can: ['read', 'say', 'stop'], folder: at, asksFirst, mtimeMs: now };
  if (how !== 'alone') setTimeout(() => { LISTS.甲 = [...LISTS.甲.filter((s) => s.id !== id), row]; }, lag);
  if (shut) there.closed = there.closed.filter((s) => s !== shut);
  return how === 'lost' ? (res) => res.destroy() : [200, told];
}
/** 会话的文件（0.8.40），在哪、怎么给由浏览器脚本放（ctl 的 files）：{ 全路径: { text 或 data（base64）, at 几时改的, sealed, no: [状态码, 代号, 另带的] 不给, pace: [一次几个字节, 隔几毫秒], cut: 给到第几个字节断开 } }。
 *  规矩照真的节点：第四、第五份委托才许看；文件夹外面的只认第五份，还要那一条里真写着、真交出了这个路径。节点自己的会话在 /合成/巡检 干活，别的电脑上的在 D:\合成\巡检 */
const disk = new Map();
function placeOf({ id, path, at }, by) {
  const near = id.startsWith('session-'), way = near ? posix : win32, folder = near ? '/合成/巡检' : 'D:\\合成\\巡检', full = way.resolve(folder, path), file = disk.get(full);
  const no = (status, code, more) => ({ no: [status, { ok: false, code, error: 'synthetic refusal', ...more }] });
  if (by < 3) return no(403, 'owner-delegate-scope');
  if (full !== folder && !full.startsWith(folder + way.sep)) {
    if (by !== 4) return no(403, 'outside', { needs: 'session.handed' });
    if (!short(id).some((e) => String(e.seq) === at && (e.data.files?.some((f) => f.path === path) || (e.type === 'assistant/message' && words(e).includes(path))))) return no(403, 'outside');
  }
  if (file?.no) return no(...file.no);
  if (!file) return [...disk.keys()].some((k) => k.startsWith(full + way.sep)) ? { folder, full, entries: [] } : no(404, 'not-found');
  return { ...file, folder, full, bytes: Buffer.from(file.data ?? file.text ?? '', file.data ? 'base64' : 'utf8'), mtimeMs: file.at ?? ago(MIN) };
}
/** 一段一段地给，给到一半断开 */
const pour = ({ full, bytes, pace: [most, wait] = [bytes.length || 1, 0], cut }) => async (res) => {
  res.writeHead(200, { 'content-type': /\.png$/i.test(full) ? 'image/png' : /\.svg$/i.test(full) ? 'image/svg+xml' : /\.html?$/i.test(full) ? 'text/html; charset=utf-8' : 'application/octet-stream', 'content-length': String(bytes.length) });
  for (let at = 0; at < bytes.length && !res.destroyed; at += most) {
    if (cut !== undefined && at >= cut) return res.destroy();
    res.write(bytes.subarray(at, at + most));
    if (wait) await new Promise((x) => setTimeout(x, wait));
  }
  res.end();
};
/** 算他本人的两份委托：只管说话的，和他亲手办的几样 */
const his = (by) => by === 1 || by === 2;
const renames = [], renamedIds = new Map();
const answers = (name) => ({
  '/__dsh_a2a/user/session/image': ({ query, rawBody, by }) => {
    if (name !== '甲') return (res) => { res.writeHead(404); res.end(); };
    if (!his(by) || !heeds) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    const row = rowsOf(name).find((s) => s.id === query.id);
    if (!row) return [404, { ok: false, code: 'unknown-session', error: 'not found' }];
    const scripted = imageReplies.shift();
    if (scripted === 'lost') return (res) => res.destroy();
    if (Array.isArray(scripted)) return [scripted[0], scripted[1]];
    if (!row.can?.includes('image')) return [409, { ok: false, code: 'no-images', error: 'images are not supported' }];
    const id = createHash('sha256').update(rawBody).digest('hex').slice(0, 32);
    return [200, { ok: true, image: id, bytes: rawBody.length }];
  },
  '/__dsh_a2a/user/session/recall': ({ body, by }) => {
    if (name !== '甲') return (res) => { res.writeHead(404); res.end(); };
    const self = body.speaker?.kind === 'agent' && his(by) && heeds;
    if (self) {
      const list = held.get(body.id) ?? [], mine = doors.get(body.id)?.id === body.speaker.id && doors.get(body.id).by === grantOf(by) && list.find((e) => e._from && e._said === body.said);
      if (mine) held.set(body.id, list.filter((e) => e !== mine));
      return [200, { ok: true, id: body.id, recalled: !!mine, ...(mine ? {} : { why: 'gone' }) }];
    }
    if (!his(by) || body.speaker?.kind !== 'owner' || !heeds) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    const row = LISTS[name].find((s) => s.id === body.id);
    if (!row) return [404, { ok: false, code: 'unknown-session', error: 'not found' }];
    if (!body.id.startsWith('session-')) {
      const why = barred(body.browser);
      if (why) return [why[0], { ok: false, code: why[1], error: 'synthetic refusal', ...why[2] }];
    }
    const prev = recalledIds.get(body.request_id);
    if (prev) return prev.said === body.said ? [200, { ...prev.told, replayed: true }] : [409, { ok: false, code: 'request-id-conflict', error: 'conflict' }];
    const scripted = recalls.shift();
    if (scripted === 'lost') return (res) => res.destroy();
    if (Array.isArray(scripted)) {
      if (scripted[0] === 200 && scripted[1]?.recalled === true) {
        held.set(body.id, (held.get(body.id) ?? []).filter((e) => e._said !== body.said));
      }
      return [scripted[0], scripted[0] === 200 ? { ok: true, id: body.id, ...scripted[1] } : { ok: false, error: 'synthetic refusal', ...scripted[1] }];
    }
    const list = held.get(body.id) ?? [], idx = list.findIndex((e) => e._said === body.said);
    if (idx >= 0) {
      held.set(body.id, list.filter((_, i) => i !== idx)); if (lag) late.set(body.id, Date.now() + lag);
      const told = { ok: true, id: body.id, recalled: true };
      recalledIds.set(body.request_id, { said: body.said, told });
      return [200, told];
    }
    const inLog = short(body.id).some((e) => e._said === body.said);
    const told = { ok: true, id: body.id, recalled: false, why: inLog ? 'read' : 'gone' };
    recalledIds.set(body.request_id, { said: body.said, told });
    return [200, told];
  },
  '/__dsh_a2a/user/session/lets': ({ body, by }) => (name === '甲' ? openDoor(body, by, Date.now() + ahead) : (res) => { res.writeHead(404); res.end(); }),
  // 给会话改名：只认属主本人委托（voice 或 hands）；支持脚本排错/截断/reopen/幂等
  '/__dsh_a2a/user/session/rename': ({ body, by }) => {
    if (name !== '甲') return (res) => { res.writeHead(404); res.end(); };
    if (!his(by) || body.speaker?.kind !== 'owner' || !heeds) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    const row = LISTS[name].find((s) => s.id === body.id);
    if (!row) return [404, { ok: false, code: 'unknown-session', error: 'not found' }];
    if (!body.id.startsWith('session-')) {
      const why = barred(body.browser);
      if (why) return [why[0], { ok: false, code: why[1], error: 'synthetic refusal', ...why[2] }];
    }
    const key = JSON.stringify([body.id, body.name]);
    const prev = renamedIds.get(body.request_id);
    if (prev) return prev.key === key ? [200, { ...prev.told, replayed: true }] : [409, { ok: false, code: 'request-id-conflict', error: 'conflict' }];
    const scripted = renames.shift();
    if (Array.isArray(scripted)) return [scripted[0], { ok: false, ...scripted[1] }];
    const stored = scripted?.name ?? body.name;
    const shows = scripted?.shows ?? (body.id.startsWith('codex:') ? 'reopen' : 'now');
    row.name = stored;
    const told = { ok: true, id: body.id, name: stored, shows, request_id: body.request_id };
    renamedIds.set(body.request_id, { key, told });
    return [200, told];
  },
  // 看有哪些能换、换成哪一个。自己的会话只认他亲手办的那一份；别的电脑上的窗口认他本人说话的那一份，那一行写着能换的才收，换的时候要写明是他、是哪个浏览器；这会儿弹着框的，说那个窗口动不了
  '/__dsh_a2a/user/session/model': ({ query, body, by }) => {
    const id = body?.id ?? query.id, far = !id.startsWith('session-'), row = far && rowsOf('甲').find((s) => s.id === id), { writes, ...seen } = uses.get(id) ?? {}, was = uses.has(id) ? seen : undefined, no = (status, code, more) => [status, { ok: false, code, error: 'the model was not changed', ...more }];
    if (far && row?.cannot?.model === 'dialog') return no(409, 'window', { why: 'dialog' });
    if (!heeds || (far ? ![1, 2].includes(by) || !row?.can?.includes('model') : by !== 2)) return no(403, 'owner-delegate-scope');
    if (!body) return [200, { ok: true, id, ...(was ? { current: was } : {}), models: far ? KINDS : unlisted ? [] : MODELS, ...(far ? { touches } : unlisted ? { unlisted } : {}) }];
    made.push(body);
    if (chosen.has(body.request_id)) return [200, { ...chosen.get(body.request_id), replayed: true }];
    if (far && body.speaker?.kind !== 'owner') return no(403, 'owner-voice-required');
    if (far && !/^[\w-]{32,64}$/.test(body.browser?.id ?? '')) return no(400, 'browser');
    const shut = far ? barred(body.browser) : null, how = shut ? undefined : refusals.shift();
    if (shut) return no(...shut);
    if (Array.isArray(how)) return no(...how);
    const name = far && `${KINDS.find((x) => x.id === body.model).name} 9.1`, current = { provider: body.provider, model: body.model, ...(far ? { name } : {}), ...(body.effort ? { effort: body.effort } : {}) };
    const told = { ok: true, id, ...(was ? { was } : {}), current, ...(far && doing(id).state === 'working' ? { from: { model: 'next', effort: 'turn' } } : {}) };
    uses.set(id, far ? { ...current, writes: name } : current); chosen.set(body.request_id, told);
    return how === 'lost' ? (res) => res.destroy() : [200, told];
  },
  // 原地重置：看和做在同一样权限里，只认他亲手办的那一份
  '/__dsh_a2a/user/session/reset': ({ query, body, by }) => {
    if (by !== 2 || !heeds) return [403, { ok: false, code: 'owner-delegate-scope', error: 'synthetic refusal' }];
    const id = body?.id ?? query.id, row = LISTS[name].find((s) => s.id === id), waits = held.get(id)?.length ?? 0, no = (status, code, more) => [status, { ok: false, code, error: 'nothing was reset', ...more }];
    if (!row) return no(404, 'unknown-session');
    const { look = {} } = resets.get(id) ?? {}, busy = row.status === 'running';
    if (!body) {
      const on = going.has(id), last = lasts.get(id);
      if (on) stepOn(id);
      const told = { ok: true, id, ...(last ? { last: structuredClone(last) } : {}) };
      if (on || busy) return [200, { ...told, can: false, code: on ? 'resetting' : 'busy', error: 'synthetic' }];
      const turns = spokeIn(id), model = uses.get(id);
      return [200, { ...told, can: true, turns, messages: Math.min(turns, 20) * 2, keeps: 20, queued: waits, schedules: Array(clocks.get(id) ?? 0).fill('合成：每天 09:00'), ...(model ? { model: { provider: model.provider, model: model.model, ...(model.effort ? { reasoningEffort: model.effort } : {}) } } : {}), ...look }];
    }
    made.push({ reset: true, ...body });
    if (body.speaker?.kind !== 'owner') return no(403, 'owner-voice-required');
    if (begun.has(body.request_id)) return [202, { ok: true, id, operation: begun.get(body.request_id), replayed: true }];
    const how = refusals.shift();
    if (Array.isArray(how)) return no(...how);
    if (going.has(id)) return no(409, 'resetting');
    if (busy) return no(409, 'busy');
    if (waits && !body.queue) return no(409, 'queued');
    const operation = `synthetic-op-${begun.size + 1}`;
    begun.set(body.request_id, operation); going.set(id, { queue: body.queue }); lasts.set(id, { ...lasts.get(id), operation, at: Date.now() + ahead, step: 'words', endedAt: undefined, error: undefined, missing: undefined, shut: undefined });
    return how === 'lost' ? (res) => res.destroy() : [202, { ok: true, id, operation }];
  },
  '/__dsh_a2a/user/schedules': ({ by }) => {
    if (name !== '甲') return (res) => { res.writeHead(404); res.end(); };
    if (!his(by)) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    if (noTicks) return [noTicks[0], { ok: false, error: 'synthetic refusal', ...noTicks[1] }];
    const all = [...ticks, ...[...clocks].flatMap(([session, n]) => Array.from({ length: n }, (_, k) => ({ id: `synthetic-clock-${k}`, title: '合成定时', status: 'active', kind: 'daily', time: '09:00:00.000', timeZone: 'Asia/Shanghai', target: 'session', session })))];
    return [200, { ok: true, now: new Date(Date.now() + ahead).toISOString(), total: all.length, schedules: all, ...ticksAlso }];
  },
  '/__dsh_a2a/user/teams': () => (name === '甲' && teams ? [200, { ok: true, teams }] : (res) => { res.writeHead(404); res.end(); }),
  '/__dsh_a2a/user/session/files': ({ query, by }) => {
    const { no, folder, full, bytes, mtimeMs, sealed, entries } = placeOf(query, by), at = { ok: true, id: query.id, folder, path: query.path };
    return no ?? [200, entries ? { ...at, kind: 'folder', entries } : { ...at, kind: 'file', bytes: bytes.length, mtimeMs, absolutePath: full, version: `${mtimeMs}-${bytes.length}`, ...(sealed ? { sealed } : {}) }];
  },
  '/__dsh_a2a/user/session/file': ({ query, by }) => {
    const file = placeOf(query, by);
    return file.no ?? (file.sealed ? [403, { ok: false, code: 'sealed', error: 'synthetic refusal' }] : file.entries ? [409, { ok: false, code: 'not-a-file', error: 'synthetic refusal' }] : pour(file));
  },
  '/__dsh_a2a/user/session/open': ({ body, by }) => {
    if (name !== '甲' || !opening) return (res) => { res.writeHead(404); res.end(); };
    if (!his(by)) return [403, { ok: false, code: 'owner-voice-required', error: 'synthetic refusal' }];
    if (!body) return [200, { ok: true, ...opening }];
    made.push(body);
    return openOne(body);
  },
  // 动手前问的那一步：选了一个，没有别的在等了就往下做。停下来让他选的几题（answers）也走这里：一次交齐，答上了接着做；问了没停手的，题当场拿掉，答案排着
  '/__dsh_a2a/user/session/answer': ({ body }) => {
    if (!heeds) return [403, { ok: false, code: 'owner-delegate', error: 'revoked' }];
    const row = LISTS[name].find((s) => s.id === body.id), near = body.id.startsWith('session-'), list = body.answers ? 'waiting' : 'asks', step = row?.[list]?.find((a) => a.key === body.key);
    const why = (near ? null : barred(body.browser)) ?? (!step ? [409, 'gone'] : body.answers || step.options.some((o) => o.key === body.option) ? misses.shift() : [400, 'option']), on = !!body.answers && !near && row.state === 'working';
    made.push(body);
    if (why) return [why[0], { ok: false, code: why[1], error: 'nothing was answered', ...why[2] }];
    row[list] = row[list].filter((a) => a !== step);
    Object.assign(row, { mtimeMs: Date.now() + ahead, ...(row[list].length || on ? {} : near ? { status: 'running' } : { state: 'working', why: undefined, waiting: [] }) });
    return [200, { ok: true, id: body.id, key: body.key, ...(body.answers ? {} : { option: body.option }), ...(on ? { taken: false, delivered: 'queued', until: 'turn' } : { taken: true }), speaker: body.speaker, request_id: body.request_id }];
  },
  '/__dsh_a2a/user/sessions': () => (hear(), down.has(name) ? [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }]
    : [200, { ok: true, count: 0, truncated: false, sessions: rowsOf(name).filter((s) => !onlyChats || s.id.endsWith(chatId)), machine: { id: 'node-' + name, name: `合成车间${name}` }, ...(machineStatsByNode[name] ? { machineStats: machineStatsByNode[name] } : {}), ...(name === '甲' && tells.size ? { outside: { total: unjoined.length, goals: unjoined } } : {}), ...(name === '甲' && clicks ? { clicks } : {}) }]),
  '/__dsh_a2a/user/session': async ({ query }) => {
    if (query.skip !== undefined && rest > 0) await new Promise((yes) => { setTimeout(yes, rest); });
    if (down.has(name) || mute.has(query.id) || (query.skip !== undefined && rest === 'down')) return [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }];
    const row = rowsOf(name).find((s) => s.id === query.id);
    const list = held.get(query.id) ?? [];
    const legacy = legacyQueued.get(query.id);
    let queued;
    if (legacy === 'none' || query.before) {
      queued = undefined;
    } else if (legacy === '0.8.42') {
      // 0.8.42 真实宿主形态：{ text, at, request_id }，没有 said 字段
      queued = list.map((e) => ({
        ...(typeof e._rawText === 'string' ? { text: e._rawText } : words(e) ? { text: words(e) } : {}),
        at: e._at ?? e.time ?? Date.now() + ahead,
        ...(e._said ? { request_id: e._said } : {}),
      }));
    } else if (name === '甲' && (recallOn || row?.can?.includes('recall') || list.some((e) => e._lost || e._rawQueued))) {
      queued = list.flatMap((e) => (e._rawQueued
        ? [e._rawQueued]
        : e._from
          ? [{ text: words(e).slice(0, 300), at: e._at, ...(words(e).length > 300 ? { cut: true } : {}), from: e._from }]
        : e._said
          ? [{ said: e._said, at: e._at ?? e.time, ...(e._lost ? { lost: e._lost } : blocked.has(query.id) ? { why: blocked.get(query.id).why } : {}) }]
          : []));
    }
    return [200, { ok: true, id: query.id, ...(name === '乙' ? wordsPage : eventsPage)(short(query.id), { ...query, limit: Number(query.limit), chars: Number(query.chars) }), ...(name === '乙' || query.before ? {} : { now: doing(query.id) }), ...(queued !== undefined ? { queued } : {}) }];
  },
  '/__dsh_a2a/user/session/prompt': ({ body, by }) => {
    if (down.has(name)) return [500, { ok: false, code: 'fixture-down', error: 'node is restarting' }];
    const all = short(body.id), row = LISTS[name].find((s) => s.id === body.id), now = Date.now() + ahead, own = his(by);
    if (own && heeds && body.speaker?.kind === 'agent') return byItself(rowsOf(name).find((s) => s.id === body.id), body, by, now);
    // 本人的话只认单独那份委托，那份只送本人的话和他让进来的智能体的话；委托撤了就都不认
    if (own !== (body.speaker?.kind === 'owner')) return [403, { ok: false, code: 'owner-voice-required', error: 'nothing was delivered' }];
    if (own && !heeds) return [403, { ok: false, code: 'owner-delegate', error: 'revoked' }];
    if (!body.id.startsWith('session-')) return typeInto(row, body, now);
    if (asleep.has(body.id)) return [409, { ok: false, code: 'not-live', error: 'the session is joined but not running', ...(asleep.get(body.id) ? { why: asleep.get(body.id) } : {}) }];
    const asked = own ? /^\/goal(?=$|\s)([\s\S]*)$/.exec(body.text.trim())?.[1].trim() : undefined;
    if (asked !== undefined) return [200, { ok: true, delivered: 'command', speaker: body.speaker, result: dshGoal(body.id, row, asked, now) }];
    if (body.mode === 'trigger' && row.status === 'running') return [409, { ok: false, code: 'busy', error: 'trigger requires an idle session' }];
    const said = Object.assign(own ? theyWithImages(body.text, body.images, now, { kind: 'user', speaker: body.speaker, request_id: body.request_id }) : theyWithImages(mark('WorkBench Market seat sessions', '合成属主', body.mode) + body.text, body.images, now), { _said: body.request_id, _at: now, _rawText: body.text });
    // 停在提问里的，或者撤回/老宿主排队模式下正忙并选排队的：先排着
    if (all.at(-1)?.data.message?.content.some((b) => `${b.name} ${b.arguments}`.includes('ask_user_question')) || ((recallOn || legacyQueued.has(body.id)) && row.status === 'running' && body.mode === 'queue')) held.set(body.id, [...held.get(body.id) ?? [], said]);
    else { add(all, said); row.mtimeMs = now; }
    return [200, { ok: true, ...(own ? { speaker: body.speaker } : {}), ...(body.mode === 'trigger' ? { delivered: 'steered', woken: true } : { delivered: body.mode === 'steer' ? 'steered' : 'queued' }) }];
  },
  '/__dsh_a2a/user/session/stop': async ({ body }) => {
    const row = LISTS[name].find((s) => s.id === body.id), own = body.id.startsWith('session-'), was = row.status === 'running' || row.state === 'working';
    const [status, more = {}, wait = 0] = (own ? undefined : halts.shift()) ?? [200];
    await new Promise((r) => setTimeout(r, wait));
    if (status !== 200) return [status, { ok: false, error: 'nothing was pressed', ...more }];
    const time = Date.now() + ahead, told = own ? { stopped: was } : { ok: true, id: body.id, stopped: was, request_id: body.request_id, ...more };
    // 停下后马上拿起排着的（resumed）：排在最前的那句进了记录，又在干活
    if (more.resumed) { add(short(body.id), { ...held.get(body.id)[0], time }); held.set(body.id, held.get(body.id).slice(1)); row.mtimeMs = time; return [200, told]; }
    if (told.stopped || own) { Object.assign(row, own ? { status: 'idle' } : { state: 'idle', why: undefined, asks: undefined }, { mtimeMs: time }); if (!own && lives.has(body.id)) lives.set(body.id, { state: 'idle' }); }
    return [200, told];
  },
});
const OFFERS = [SCOPE, VOICE, HANDS, FILES, HANDED];
const nodes = { 甲: fakeDshNode('jia', OFFERS, answers('甲')), 乙: fakeDshNode('yi', [SCOPE], answers('乙')), 丙: fakeDshNode('bing', SCOPE, {}) };
Object.assign(nodes.甲, { version: '0.8.30', pairs: onAsk, front: itsPage }); nodes.乙.version = '0.8.27';

/** 浏览器脚本用的口子：{ down, up, mute: 会话号, unmute: 会话号, say: [会话号, 谁（it、they、back、gave）, 话、哪次调用或者交出来的文件, 接着的几样, 那次调用没成], work: [会话号, 刚做了几步], row: [节点, 会话号, 改什么], ahead: 节点的钟拨快几毫秒,
 *  asleep: [[会话号, 那台说的为什么], …] 叫不醒的就这几个, goal: 列不列那个有目标的会话, bench: 列不列放草稿用的那个, tells: { 会话号: 行上多写的 } 甲节点升到说得出目标走到哪的版本（空的就退回去）；目标的 objective 是它的原话，行上不写，问了才答, words: 再升到读最新一页就写着目标原话的版本, outside: [[会话号, 名字, 目标], …] 它没入网的, clicks: 甲节点上等他点「允许」的几条（null 是那台还说不出来）, voice: 甲节点认不认他本人的话（重新认要再配一次对）, mac: 只报状态的那台几毫秒以前报过（null 是没有这台）, away: 列不列别的机器报上来、内容要现取的那个（写成几样的，照着改它那一行）,
 *  live: [会话号, 这会儿在做什么] 比清单新的（空的照清单）, heard: 办公室那台刚报过, allow: 那台弹出的框，他点了允许没有, windows: [接下来几句往窗口里打，那台怎么答] 不能打的原因、silent 没应答、lost 打进去了答复没回来、gone 排着的后来没了、click 那个窗口先扣着等人点收, hint: 空着的窗口框里摆不摆灰字建议（摆着的，排着送的话那台一直不打）,
 *  halts: [[状态码, 答复, 过几毫秒才答], …] 接下来几次停别的电脑上的一轮，那台怎么答, rest: 长话从中间接着读的那几次过几毫秒才答（down 是一次都读不成，0 是照常）,
 *  opening: 甲节点上能从网页开在哪（照 GET …/user/session/open 的写法，null 是那台还是旧版）, misses: 接下来几次开会话、批一步怎么不成, lag: 开好了、别的电脑上的目标变了、没送进去的话撤回了，过几毫秒清单才报出来,
 *  files: { 全路径: 怎么给 } 会话的文件，写成 null 的拿走；给过一次，甲节点自己的会话就都写着能看文件,
 *  asks: 甲节点给委托，是等他在那台自己的页面上点（true），还是一要就给, uses: [会话号, 用着哪个] 在它自己那边换过（空的是没选过）, touches: 别的电脑上的窗口换模型还动到什么, refusals: 接下来几次换模型、重置那台怎么不成,
 *  reset: [会话号, 怎么答] 重置时要特别答的几样（看上面 resets，空的照常）, queue: [会话号, 几句] 排着没读的话, blocked: [会话号, 他的话卡在哪, 卡了几毫秒] 那台说得出排着的话为什么没进去（空的就是不卡了）, timers: [会话号, 几个] 挂着的定时, ticks: [{ 照那台给的写，几时的几样（next、last、due、updated）写成离这会儿几毫秒 }, …] 甲节点上摆着的几条定时, ticksAlso: 它答定时的时候另写的（一共几条、几条看不懂）, noTicks: [状态码, 答复] 定时读不成时那台怎么答（空的是读得成）, version: 甲节点换成哪一版, unlisted: [哪几家没应答] 能换的一个都列不出来（null 是都好）,
 *  org: 甲节点的名片上写着有哪些队、各有谁（只给核得过签名的邻居），清单上那一行自己的地址写在 team, teams: 甲节点给得出的名单（A2A-NET 0.8.49 起；空的是还没有这个地址）,
 *  lets: 甲节点认不认得「某某可以对他说话」, letsReplies: 接下来几次开关那台怎么答, slips: 关的时候它排着的几句来不及撤, door: [会话号, 那台上此刻开着的那一条（空的是关掉）] 在那台自己的页面上动过的,
 *  agent: [第几个智能体, 工具, 参数] }，会话号写整个的也行；回向甲节点要过的委托（wanted）、节点收到过的说和停（by：用第几份委托来的）、乙节点被读过的会话（第二样：是不是清单去看它停在哪；跟着它往后看问没问过他的那几次，一次要一百件，不算）、智能体那一下的结果、收到过的开会话、批一步、换模型和重置（made）、甲节点被要过的文件（looked：是什么还是内容、路径、写在哪一条、用第几份委托） */
let agents = [], teams = null;
const numbered = (n) => (typeof n === 'number' ? dsh(n) : n);
const ctl = createServer(async (req, res) => {
  let text = '';
  for await (const c of req) text += c;
  const ask = JSON.parse(text || '{}');
  ahead = ask.ahead ?? ahead;
  rest = ask.rest ?? rest;
  if (ask.down) down.add(ask.down);
  if (ask.up) down.delete(ask.up);
  if (ask.mute) mute.add(numbered(ask.mute));
  if (ask.unmute) mute.delete(numbered(ask.unmute));
  if (ask.live) { if (ask.live[1]) lives.set(ask.live[0], ask.live[1]); else lives.delete(ask.live[0]); }
  if (ask.heard) office.seenAt = new Date(Date.now() + ahead).toISOString();
  if (ask.allow !== undefined) allow = ask.allow;
  if (ask.windows) windows = ask.windows;
  hint = ask.hint ?? hint;
  if (ask.halts) halts = ask.halts;
  letsOn = ask.lets ?? letsOn;
  if (ask.letsReplies) letsReplies = ask.letsReplies;
  slips = ask.slips ?? slips;
  if (ask.door) { const [n, door] = ask.door; if (door) doors.set(numbered(n), { ...door, at: Date.now() + ahead }); else doors.delete(numbered(n)); }
  if (ask.opening !== undefined) opening = ask.opening;
  if (ask.misses) misses = ask.misses;
  lag = ask.lag ?? lag;
  asksHim = ask.asks ?? asksHim;
  if (ask.uses) { if (ask.uses[1]) uses.set(numbered(ask.uses[0]), ask.uses[1]); else uses.delete(numbered(ask.uses[0])); }
  if (ask.refusals) refusals = ask.refusals;
  touches = ask.touches ?? touches;
  if (ask.reset) { if (ask.reset[1]) resets.set(numbered(ask.reset[0]), ask.reset[1]); else resets.delete(numbered(ask.reset[0])); }
  if (ask.timers) clocks.set(numbered(ask.timers[0]), ask.timers[1]);
  // 几时的几样写成离这会儿几毫秒，摆的时候定下来，往后再读还是那一刻
  if (ask.ticks) { const at = (ms) => (ms === undefined ? undefined : new Date(Date.now() + ahead + ms).toISOString()); ticks = ask.ticks.map(({ next, last, due, updated, session, ...t }) => ({ status: 'active', target: 'session', ...t, ...(session && { session: numbered(session) }), nextAt: at(next), lastAt: at(last), lastDue: at(due), updatedAt: at(updated) })); }
  ticksAlso = ask.ticksAlso ?? ticksAlso; if (ask.noTicks !== undefined) noTicks = ask.noTicks;
  if (ask.version) nodes.甲.version = ask.version;
  if (ask.org) nodes.甲.org = ask.org;
  if (ask.teams !== undefined) teams = ask.teams;
  if (ask.queue) held.set(numbered(ask.queue[0]), ask.queue[1].map((text) => ({ ...they(text, Date.now() + ahead, 'user') })));
  for (const [path, file] of Object.entries(ask.files ?? {})) if (file) disk.set(path, file); else disk.delete(path);
  if (ask.unlisted !== undefined) unlisted = ask.unlisted ?? undefined;
  if (ask.say) {
    const [n, who, text, more, failed] = ask.say, id = numbered(n), time = Date.now() + ahead;
    if (!id.startsWith('session-')) { for (const e of held.get(id) ?? []) add(short(id), { ...e, time }); held.delete(id); }
    add(short(id), who === 'back' ? back(text, more, time, failed) : who === 'gave' ? gave(text, time) : who === 'it' ? it(text, time, more) : they(text, time, more));
    if (who === 'back') { for (const e of held.get(id) ?? []) add(short(id), { ...e, time }); held.delete(id); }
    // 别的电脑报来的，清单上的要等它下一次报
    if (id.startsWith('session-')) Object.values(LISTS).flat().find((s) => s.id === id).mtimeMs = time;
  }
  if (ask.work) {
    const [n, steps] = ask.work, all = short(dsh(n)), begun = Date.now() + ahead - steps * 1000;
    add(all, they('把这一批都核一遍。', begun, 'user'));
    for (let i = 1; i <= steps; i++) { const id = `work-${all.length}`; add(all, it('', begun + i * 1000, { calls: [[id, 'run_code', { description: `核第 ${i} 件`, code: 'return check()' }]] })); add(all, back(id, '对得上', begun + i * 1000)); }
  }
  if (ask.asleep) { asleep.clear(); for (const [n, why] of ask.asleep) asleep.set(dsh(n), why); }
  if (ask.tells) {
    const was = new Map(tells); tells.clear();
    for (const [n, { goal, ...more }] of Object.entries(ask.tells)) {
      const id = dsh(n), { objective, ...at } = goal ?? {};
      if (objective) aims.set(id, objective);
      tells.set(id, goal ? { ...more, goal: { id: was.get(id)?.goal?.id ?? `g-${n}`, ...at } } : more);
    }
    unjoined = (ask.outside ?? []).map(([n, name, goal]) => ({ id: dsh(n), name, state: 'idle', goal }));
  }
  states = ask.words ?? states;
  if (ask.tells || ask.words !== undefined) nodes.甲.version = states ? '0.8.49' : tells.size ? '0.8.31' : '0.8.30';
  if (ask.mac !== undefined) mac = ask.mac;
  if (ask.onlyChats !== undefined) onlyChats = ask.onlyChats;
  if (ask.chats !== undefined) {
    LISTS.甲 = LISTS.甲.filter((s) => !s.id.endsWith(chatId));
    if (ask.chats) for (const [harness, name, question, answer] of [
      ['codex', '巡检脚本复核', '漏了哪些巡检点？', '正核对三号泵的采样记录。'],
      ['pi-web', '到货数量复核', '到货数量和清单一致吗？', '已核对前两箱，数量一致。'],
      ...(ask.native ? [['claude-code', '出库单复核', '出库单都收齐了吗？', '都收到了。']] : []),
    ]) {
      const id = harness + ':' + chatId, at = ago(MIN);
      TALKS[id] = log([they(question, at - MIN, 'user'), it(answer, at)]);
      LISTS.甲.push({ id, name, harness, machine: { ...office, seenAt: new Date().toISOString() }, mtimeMs: at, can: ['read'], said: { text: answer, at },
        ...(ask.native ? { state: harness === 'codex' ? 'working' : 'idle', can: ['read', 'say'], ...(harness === 'codex' ? {} : { delivery: 'native' }) }
          : onlyChats ? (harness === 'codex' ? { state: 'idle' } : { state: 'stopped', why: 'dialog' })
          : harness === 'codex' ? { state: 'working' } : { state: 'stopped', why: 'interrupted' }) });
      if (ask.duplicate && harness === 'codex') LISTS.甲.push({ ...LISTS.甲.at(-1), name: '分厂巡检', machine: { id: 'branch', name: '分厂' }, said: { text: '另一台的进展', at } });
    }
  }
  if (ask.clicks !== undefined) clicks = ask.clicks ?? undefined;
  if (ask.goal !== undefined) {
    if (!ask.goal) LISTS.甲 = LISTS.甲.filter((s) => s.id !== dsh(43));
    else if (!LISTS.甲.some((s) => s.id === dsh(43))) LISTS.甲.push({ id: dsh(43), name: '轴承寿命试算', joined: true, live: true, archived: false, status: 'idle', mtimeMs: ago(20 * MIN) });
    if (ask.goal) goals.add(dsh(43));
  }
  if (ask.bench !== undefined) {
    LISTS.甲 = LISTS.甲.filter((s) => s.id !== dsh(44));
    if (ask.bench) LISTS.甲.push({ id: dsh(44), name: '润滑周期表', joined: true, live: true, archived: false, status: 'idle', mtimeMs: short(dsh(44)).at(-1).time });
  }
  if (ask.away !== undefined) LISTS.甲 = [...LISTS.甲.filter((s) => s.id !== away.id), ...(ask.away ? [{ ...away, ...ask.away }] : [])];
  if (ask.voice !== undefined) { heeds = ask.voice; if (heeds) await pairVoice(); }
  if (ask.renames) { renames.splice(0, renames.length, ...ask.renames); }
  if (ask.recallOn !== undefined) recallOn = !!ask.recallOn;
  if (ask.legacyQueued) {
    const [n, mode] = ask.legacyQueued, id = numbered(n);
    if (mode) legacyQueued.set(id, mode); else legacyQueued.delete(id);
  }
  if (ask.clearHeld) { held.delete(numbered(ask.clearHeld)); }
  if (ask.blocked) { const [n, why, past = 0] = ask.blocked; if (why) blocked.set(numbered(n), { why, since: Date.now() + ahead - past }); else blocked.delete(numbered(n)); }
  if (ask.injectQueued) {
    const [n, items] = ask.injectQueued, id = numbered(n);
    held.set(id, [...held.get(id) ?? [], ...items.map((raw) => ({ _rawQueued: raw }))]);
  }
  if (ask.recalls) { recalls.splice(0, recalls.length, ...ask.recalls); }
  if (ask.imageReplies) { imageReplies.splice(0, imageReplies.length, ...ask.imageReplies); }
  if (ask.markLost) {
    const [n, targetSaid, why] = ask.markLost, id = numbered(n);
    for (const item of held.get(id) ?? []) if (item._said === targetSaid) item._lost = why;
  }
  if (ask.deliverOne) {
    const [n, targetSaid] = ask.deliverOne, id = numbered(n), list = held.get(id) ?? [], item = list.find((e) => e._said === targetSaid);
    if (item) {
      held.set(id, list.filter((e) => e !== item));
      add(short(id), { ...item, time: Date.now() + ahead });
    }
  }
  if (ask.machineStats) {
    const [nodeName, stats] = ask.machineStats;
    machineStatsByNode[nodeName] = stats ?? null;
  }
  if (ask.addRow) {
    const [nodeName, row] = ask.addRow;
    LISTS[nodeName] = [...LISTS[nodeName].filter((s) => s.id !== row.id), row];
    if (!TALKS[row.id]) TALKS[row.id] = log([they('近况如何？', (row.mtimeMs ?? Date.now()) - MIN, 'user'), it('一切正常，已就绪。', row.mtimeMs ?? Date.now())]);
  }
  if (ask.row) Object.assign(LISTS[ask.row[0]].find((s) => [ask.row[1], dsh(ask.row[1])].includes(s.id)), ask.row[2]);
  const got = Object.values(nodes).flatMap((n) => n.requests.filter((r) => /\/(prompt|stop|rename|recall|image|lets)$/.test(r.path)).map((r) => ({ path: r.path, body: r.body, query: r.query, by: r.by })));
  res.setHeader('content-type', 'application/json');
  const reads = nodes.乙.requests.filter((r) => r.path.endsWith('/user/session')).map((r) => [Number(r.query.id.slice(-12)), r.query.steps === 'none' && r.query.limit !== '100']);
  const wanted = nodes.甲.requests.filter((r) => r.path.endsWith('/pair') && r.body.action === 'start').map(({ body: { name, scope, days } }) => ({ name, scope, days }));
  const looked = nodes.甲.requests.filter((r) => /\/session\/files?$/.test(r.path)).map((r) => [r.path.split('/').at(-1), r.query.path, r.query.at, r.by]);
  res.end(JSON.stringify({ got, reads, made, wanted, looked, did: ask.agent && await agents[ask.agent[0]](...ask.agent.slice(1)) }));
});

let code = 1, server, serverErr = '', data;
async function start(i) {
  const TMP = join(WORK, 'on-' + i), PORT = await freePort(), base = `http://127.0.0.1:${PORT}`;
  for (const d of ['data', 'home', 'ext']) mkdirSync(join(TMP, d), { recursive: true });
  data = join(TMP, 'data');
  const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: data, HOME: join(TMP, 'home'), ADMIN_TOKEN, REDIS_URL: '', MCP_GATEWAY: 'on', WM_CONTROL_PORT: '0',
    IDENTITY_SEAM_ROOT: ROOT, WM_EXTENSIONS_DIR: join(TMP, 'ext'), WM_OUTBOUND: 'on', DSH_VAULT_PASSWORD: VAULT, WM_SESSION_MODEL_PROVIDERS: 'workshop', WM_SESSION_SPEAKER: 'synthetic-speaker' };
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
  // 几台按地址排，端口有的电脑顺着给、有的随机给：开起来的先后每次打乱，走查不许当作头一台就有会话，也不许当作第几台是谁。NODES=乙甲丙 定住这一次的先后
  const turns = process.env.NODES ? [...process.env.NODES] : Object.keys(nodes).map((name) => [Math.random(), name]).sort(([a], [b]) => a - b).map(([, name]) => name);
  for (const s of [...turns.map((name) => nodes[name].server), ctl]) { s.listen(0, '127.0.0.1'); await once(s, 'listening'); }
  console.log(`节点照这个先后开：${turns.join('')}`);
  const base = await startWithEnvironmentRetry(start);
  const send = async (headers, path, body, method = body ? 'POST' : 'GET') => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) }), text = await r.text();
    if (!r.ok) throw new Error(`造数据没成：${path} → ${r.status} ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  const owner = (path, body, method) => send({ origin: base, 'sec-fetch-site': 'same-origin', cookie: `session_id=${SESSIONS.admin}` }, path, body, method);
  await owner('/api/auth/viewer');
  for (const [name, n] of Object.entries(nodes)) {
    const peer = (await send({ 'x-admin-token': ADMIN_TOKEN }, '/api/a2a/peers', { root_url: `http://127.0.0.1:${n.server.address().port}` })).peer;
    if (name === '丙') continue;
    const { handle } = await owner('/api/teams/seat-session/pair', { action: 'start', peer_id: peer.id });
    await owner('/api/teams/seat-session/pair', { action: 'poll', handle });
    if (name !== '甲') continue;
    pairVoice = async () => {
      const voice = await owner('/api/node-sessions/pair', { use: 'voice', action: 'start', node: peer.id });
      await owner('/api/node-sessions/pair', { use: 'voice', action: 'poll', handle: voice.handle });
    };
    await pairVoice();
  }
  // 看会话那一份都是以前配的，没记管到几时：「开通换模型」的时候一起请他续上
  const vault = await openVault({ masterPassword: VAULT, path: join(data, 'vault', 'default.json'), clearStaleLock: false });
  for (const { id } of vault.list().filter((e) => e.title.startsWith('Market seat sessions '))) { const { until: _, ...fields } = vault.get(id).fields; await vault.update(id, { fields }); }
  const DRAFTS = ['session_draft_put', 'session_draft_list', 'session_draft_withdraw'];
  for (const [name, grants, display_name] of [['synthetic-planner', DRAFTS], ['synthetic-keeper', DRAFTS], ['synthetic-speaker', ['session_list', 'session_read', 'session_say'], '合成策划']]) {
    const admin = { 'x-admin-token': ADMIN_TOKEN }, { id, token } = await send(admin, '/api/mcp/sessions', { name, responsibility: 'system', ...(display_name ? { display_name } : {}) });
    await owner(`/api/mcp/sessions/${id}/grants`, { grants }, 'PUT');
    agents.push(async (tool, args = {}) => (await fetch(base + '/api/mcp-rest/tools/' + tool, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(args) })).json());
  }
  const cfg = join(WORK, 'browser.json');
  writeFileSync(cfg, JSON.stringify({ base, ctl: `http://127.0.0.1:${ctl.address().port}/`, owner: SESSIONS.admin, person: SESSIONS.alpha, talk: dsh(1), ask: dsh(40), bench: dsh(44), sites: Object.fromEntries(Object.entries(nodes).map(([name, n]) => [name, `http://127.0.0.1:${n.server.address().port}`])) }));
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
