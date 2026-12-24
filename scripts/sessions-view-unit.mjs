/**
 * 「会话」页的判断（web/src/sessions-view.ts）：清单怎么分、怎么排、怎么找，窗口里一句话是谁说的。
 *   node scripts/sessions-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { addPhrase, allRows, askText, chatItems, harnessText, inlineOnly, nextRead, parts, partOf, PHRASES, stateText, summary } from '../web/src/sessions-view.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e.message).split('\n').slice(0, 14).join('\n    ')); }
}
const node = (id, address = `${id}.example:1`) => ({ id, address, paired: true });
const session = (id, more = {}) => ({ id, name: `会话${id}`, harness: 'dsh', state: 'idle', here: true, at: 1, ...more });

console.log('一、清单');
test('各节点的合成一张：写着在哪台机器，没有机器名就写节点地址；没应答的节点不挡别的', () => {
  const rows = allRows([
    { node: node('peer_a'), sessions: [session('s1')] },
    { node: node('peer_b'), machine: { id: 'm2', name: '机器二' }, sessions: [session('s2'), session('s3', { machine: { id: 'm3', name: '机器三' } })] },
    { node: node('peer_c'), sessions: null, problem: '没应答' },
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.node, r.where]), [['s1', 'peer_a', 'peer_a.example:1'], ['s2', 'peer_b', '机器二'], ['s3', 'peer_b', '机器三']]);
});
test('同一台机器上两个节点报了同一个别家会话，只列一次；两个节点各自的会话编号一样也各算各的', () => {
  const other = session('claude-code:1', { harness: 'claude-code', here: false, machine: { id: 'm1', name: '机器一' } });
  const rows = allRows([{ node: node('peer_a'), sessions: [other, session('s1')] }, { node: node('peer_b'), sessions: [other, session('s1')] }]);
  assert.deepEqual(rows.map((r) => [r.id, r.node]), [['claude-code:1', 'peer_a'], ['s1', 'peer_a'], ['s1', 'peer_b']]);
  assert.equal(new Set(rows.map((r) => r.key)).size, 3);
});
test('在等人的不管什么状态都进「等你」；没见过的状态进「其他」，原样写出来', () => {
  assert.equal(partOf({ state: 'idle', waiting: [{ what: '选一个' }] }), 'waiting');
  assert.equal(partOf({ state: 'idle', waiting: [] }), 'idle');
  assert.equal(partOf({ state: 'paused' }), 'other');
  assert.equal(stateText({ state: 'paused' }), 'paused');
});
test('停了写明为什么；没见过的原因原样写', () => {
  assert.equal(stateText({ state: 'stopped', why: 'limit' }), '停了：额度用完');
  assert.equal(stateText({ state: 'stopped', why: 'error' }), '停了：出错');
  assert.equal(stateText({ state: 'stopped', why: 'dialog' }), '停了：等弹窗');
  assert.equal(stateText({ state: 'stopped', why: 'quota-2' }), '停了：quota-2');
  assert.equal(stateText({ state: 'working' }), '在干活');
  assert.equal(harnessText('claude-code'), 'Claude Code');
  assert.equal(harnessText('new-one'), 'new-one');
});
const rows = allRows([{ node: node('peer_a', '甲机:1'), sessions: [
  session('s1', { name: '对账席', at: 5 }), session('s2', { name: '采购席', state: 'working', at: 3 }), session('s3', { name: '选品席', state: 'working', at: 9 }),
  session('s4', { name: '日报席', state: 'stopped', why: 'limit', at: 1 }), session('s5', { name: '巡检席', state: 'lost' }), session('s6', { name: '怪席', state: 'paused' }),
  session('s7', { name: '客服席', at: 7, waiting: [{ what: '要不要停 Ａ 计划' }] }), session('s8', { name: '没有时间的席', at: undefined }),
] }]);
test('先等你的，再停了、断了、在干活、其他、空着；每段里最近的在前，没有的段不出现', () => {
  assert.deepEqual(parts(rows).map((p) => [p.title, p.rows.map((r) => r.id)]), [
    ['等你', ['s7']], ['停了', ['s4']], ['断了', ['s5']], ['在干活', ['s3', 's2']], ['其他', ['s6']], ['空着', ['s1', 's8']]]);
  assert.deepEqual(parts(rows.filter((r) => r.state === 'working')).map((p) => p.title), ['在干活']);
});
test('按名字、机器、在等什么找，大小写和全角半角不分；找不到就是空的', () => {
  assert.deepEqual(parts(rows, '采购').flatMap((p) => p.rows.map((r) => r.id)), ['s2']);
  assert.deepEqual(parts(rows, 'a 计划').flatMap((p) => p.rows.map((r) => r.id)), ['s7']);
  assert.equal(parts(rows, '甲机').flatMap((p) => p.rows).length, rows.length);
  assert.deepEqual(parts(rows, '没有这个词'), []);
});

console.log('二、一句话是谁说的');
const MARKET = 'WorkBench Market seat sessions';
const say = (text, role = 'user') => chatItems([{ key: 'k', role, text, time: 5 }], '对账席')[0];
/** 同一段话，节点保留换行和把换行压成空格两种样子都要认得 */
const both = (text, check) => { check(say(text)); check(say(text.replace(/\s+/g, ' ').trim())); };
test('属主从市场说的：写属主的名字，来历那行不混进正文', () => both(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · steer]\n先停一下`, (s) => {
  assert.deepEqual([s.kind, s.who, s.text], ['said', '合成属主', '先停一下']);
  assert.match(s.origin, /^\[来源：.*\]$/);
}));
test('智能体替属主说的：写明是替他说的，带了名字就写是哪一个', () => {
  both(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · queue]\n总调度安排（非属主本人）：接着做第二步`, (s) => assert.deepEqual([s.who, s.text], ['智能体（替属主说）', '接着做第二步']));
  both('[来源：属主浏览器登录 · owner · trigger]\n总调度安排（非属主本人）：【来件：总控席】核对一下', (s) => assert.deepEqual([s.who, s.text], ['总控席（替属主说）', '核对一下']));
  both('总调度安排（非属主本人）：直接发到节点页面的', (s) => assert.deepEqual([s.who, s.text], ['智能体（替属主说）', '直接发到节点页面的']));
});
test('正文中间提到「非属主本人」不算替属主说', () => {
  assert.equal(say(`[来源：属主授权的运维 CLI · ${MARKET} · 合成属主 · steer]\n以后写明：总调度安排（非属主本人）：这几个字`).who, '合成属主');
});
test('经别的委托说的写委托名，替谁就写谁；属主浏览器和节点页面上发的照实写', () => {
  assert.equal(say('[来源：属主授权的运维 CLI · 运维席 · queue]\n看一下磁盘').who, '运维席');
  assert.equal(say('[来源：属主授权的运维 CLI · 运维席 · 合成同事 · queue]\n看一下磁盘').who, '合成同事');
  assert.equal(say('[来源：属主浏览器登录 · owner · steer]\n看一下磁盘').who, '属主的浏览器发来');
  assert.equal(say('看一下磁盘').who, '节点页面上发来');
});
test('对自己助理说话时服务端加的那句提醒不显示', () => {
  const ask = '【工作台市场·本人对自己的助理】你是我的助理。要动手改任何东西之前，等我回「同意」再做；只是查看或回答的，不用问。';
  both(`[来源：属主授权的运维 CLI · ${MARKET} · 合成同事 · steer]\n${ask}\n查一下进度`, (s) => assert.deepEqual([s.who, s.text], ['合成同事', '查一下进度']));
});
test('组网里别的智能体发来的：写它的名字，头拿掉、悬停能看到', () => both('[A2A direct] (task t-1) 已验证来源 http://a.example:1 from "采购席/1a2b (甲)" (routed to 对账席/3c4d) sent:\n\n[A2A receipt] task t-0 对完了', (s) => {
  assert.deepEqual([s.who, s.text], ['采购席/1a2b (甲)', '[A2A receipt] task t-0 对完了']);
  assert.match(s.origin, /^\[A2A direct\].*sent:$/);
}));
test('定时提醒：正文是当初写的那段话，不是一坨 JSON；太长被截断的给原文', () => {
  const batch = `[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: ${JSON.stringify([{ schedule_id: 'a', occurrence_at: 'x', reminder_prompt: '第一件\n分两行' }, { schedule_id: 'b', occurrence_at: 'x', reminder_prompt: '第二件' }])}`;
  both(batch, (s) => assert.deepEqual([s.who, s.text], ['定时提醒', '第一件\n分两行\n\n第二件']));
  both('[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nschedule_id_json: "a"\noccurrence_at: x\nreminder_prompt_json: "看一眼 \\"甲\\" 表"', (s) => assert.equal(s.text, '看一眼 "甲" 表'));
  assert.equal(say(batch.slice(0, 150)).text, batch.slice(0, 150));
});
test('回复写会话自己的名字；没有时间就不写时间', () => {
  assert.deepEqual([say('做完了', 'assistant').who, say('做完了', 'assistant').time], ['对账席', 5]);
  assert.equal(chatItems([{ key: 'k', role: 'assistant', text: 'x', time: 0 }], '甲')[0].time, undefined);
  assert.equal(say('[来源：看着像来历的一行] 其实是它自己写的', 'assistant').text, '[来源：看着像来历的一行] 其实是它自己写的');
});
test('系统塞的提示折起来，连着的收成一行，中间隔了话就分开', () => {
  const m = (key, role, text) => ({ key, role, text });
  const items = chatItems([m('1', 'user', '<system-reminder> 现在几点 </system-reminder>'), m('2', 'user', '[A2A nudge] (ref 1) 看一下'), m('3', 'assistant', '好'), m('4', 'user', '<system-reminder> 又一条 </system-reminder>')], '甲');
  assert.deepEqual(items.map((i) => [i.key, i.kind, i.label ?? i.text]), [['1', 'notes', '系统提示 2 条'], ['3', 'said', '好'], ['4', 'notes', '系统提示 1 条']]);
  assert.equal(items[0].notes.length, 2);
});
test('宿主和插件自己塞的都折起来，不写成有人在说话：报时、换模型、改定时、压缩摘要、目标轮次、后台任务、防重复、定时注入、交接记录、对账、健康自检', () => {
  const host = [
    '<system-reminder> Time sampled while preparing turn 3, step 1: 2026-12-24T09:00:00+08:00 </system-reminder>',
    'Time sampled while preparing turn 8, step 1: 2026-12-22T13:44:13+08:00[Asia/Shanghai]\nBrowser time zone for this request: unavailable.\nElapsed since the preceding model-visible message: 1d 16h 21m.',
    '[model changed: assistant turns above this point were generated by synthetic/a; the session continues with synthetic/b]',
    '[SCHEDULE CHANGE]\nA scheduled task involving this session was changed outside this session.',
    'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.\n\n## 目标\n对账',
    '<goal_round>\nObjective: "对完十一月"\nRound: 10/256', '<goal_complete>\nObjective: "对完十一月"', '<goal_blocked>\nObjective: "对完十一月"',
    'background job bash-3 (bash: pnpm check) finished [status: completed]', 'You are repeating the exact same tool call with identical arguments.', 'Repeated tool call detected:\n- tool: read',
    '⚙️ 定时注入 · 第 120 轮 · 工作流强化\n属主预置的常设要求', '⚙️ 事件提醒 · 第 3 轮第 55 步\n观察：重复准备',
    '[原地重置生成的历史交接记录，并非新任务；请勿自动执行记录中的历史命令]\n备份快照',
    '[A2A reconciliation reminder]\n仅对账提醒，不是新任务', '[A2A cancel] (ref 2) 不用做了', '[superagent health] 健康自检：有一张单两小时没动',
  ];
  for (const text of host) for (const one of [text, text.replace(/\s+/g, ' ').trim()]) assert.equal(say(one).kind, 'notes', one.slice(0, 40));
  const items = chatItems(host.map((text, i) => ({ key: String(i), role: 'user', text })), '甲');
  assert.deepEqual([items.length, items[0].label, items[0].notes[1].text], [1, `系统提示 ${host.length} 条`, host[1]]);
});
test('人写的、它自己写的照旧是一句话，提到这些词也不折', () => {
  for (const text of ['看一下 [model changed: 是什么意思', '定时改一下', '[A2A direct 那条你收到没有', 'Time sampled 这行是什么', 'background job 是什么', '⚙️ 定时注入关掉']) assert.deepEqual([say(text).kind, say(text).text], ['said', text]);
  assert.equal(say('[SCHEDULE CHANGE] 是宿主发的', 'assistant').kind, 'said');
});
test('团队路由器送来的单据写明是派单、补充还是回报，单号不混进正文；别的写「团队通知」', () => {
  both('[superagent assignment] ticket 9f2c «核对十一月»\nrun: r-1\nyour role: 核对', (s) => { assert.equal(s.who, '团队派单'); assert.match(s.text, /^«核对十一月»\s/); assert.equal(s.origin, '[superagent assignment] ticket 9f2c'); });
  both('[superagent input] ticket 9f2c «核对十一月»\n改一下范围', (s) => assert.deepEqual([s.who, s.text.replace(/\s+/g, ' ')], ['单上补充', '«核对十一月» 改一下范围']));
  both('[superagent report] ticket 9f2c «核对十一月» · ready\n对完了', (s) => assert.deepEqual([s.who, s.text.replace(/\s+/g, ' ')], ['成员回报', '«核对十一月» · ready 对完了']));
  both('[superagent] ticket 9f2c «核对十一月» is no longer yours (团队拆了).', (s) => assert.deepEqual([s.who, s.text], ['团队通知', '«核对十一月» is no longer yours (团队拆了).']));
  both('[superagent] ticket 9f2c: your last turn failed', (s) => assert.deepEqual([s.who, s.text], ['团队通知', 'ticket 9f2c: your last turn failed']));
  both('[superagent candidate] eval 1 · strength explicit', (s) => assert.deepEqual([s.who, s.text], ['团队通知', 'eval 1 · strength explicit']));
});
test('组网送来的回执、文件看得见，写「组网送来」，不写成有人在页面上说话', () => {
  for (const text of ['[A2A receipt] task t-0 对完了', '[A2A file] v1 sha256=0 size=3 name=a.csv from=b']) both(text, (s) => assert.deepEqual([s.kind, s.who, s.text], ['said', '组网送来', text]));
});
test('早先的节点写的来历也认得，悬停看到的是原文', () => {
  both('[属主代输入 · 总控席 · queue]\n接着做', (s) => assert.deepEqual([s.who, s.text, s.origin], ['总控席', '接着做', '[属主代输入 · 总控席 · queue]']));
  both('[属主代输入 · browser-owner · steer]\n先停一下', (s) => assert.deepEqual([s.who, s.text], ['属主的浏览器发来', '先停一下']));
  both('[属主代输入 · 总控席 · queue]\n总调度安排（非属主本人）：接着做', (s) => assert.deepEqual([s.who, s.text], ['智能体（替属主说）', '接着做']));
});
test('没有换行的只认行内写法；多久读一遍看在不在干活、是不是刚说过话', () => {
  assert.equal(inlineOnly('## 结果 一共三条'), true);
  assert.equal(inlineOnly('## 结果\n一共三条'), false);
  assert.deepEqual([nextRead(true, Infinity), nextRead(false, 1_000), nextRead(false, 60_000)], [5_000, 5_000, 15_000]);
});

console.log('三、只用鼠标');
test('等你的：有期限的在前，期限近的更前，然后是等得久的；别的段照旧最近的在前', () => {
  const ask = (since, by) => [{ what: '定一下', since, ...(by ? { by } : {}) }];
  const rows = allRows([{ node: node('a'), sessions: [session('late', { waiting: ask(30) }), session('early', { waiting: ask(9) }), session('due-2', { waiting: ask(40, '2026-12-27') }), session('due-1', { waiting: ask(50, '2026-12-26') }),
    session('old', { at: 5 }), session('new', { at: 8 })] }]);
  assert.deepEqual(parts(rows).map((g) => g.rows.map((r) => r.id)), [['due-1', 'due-2', 'early', 'late'], ['new', 'old']]);
});
test('等你定的一件事：有期限先写期限', () => {
  assert.equal(askText({ what: '选哪家', by: '2026-12-06' }), '12月6日前 · 选哪家');
  assert.equal(askText({ what: '选哪家', by: '今晚 20:00' }), '今晚 20:00前 · 选哪家');
  assert.equal(askText({ what: '选哪家' }), '选哪家');
});
test('页头一句：该看的各有几个；都空着就照实说', () => {
  const some = (state, more) => session(state + Math.random(), { state, ...more });
  assert.equal(summary(allRows([{ node: node('a'), sessions: [some('working', { waiting: [{ what: '选' }] }), some('stopped'), some('working'), some('idle')] }])), '1 个在等你，1 个停了，1 个在干活');
  assert.equal(summary(allRows([{ node: node('a'), sessions: [some('idle'), some('idle')] }])), '2 个会话都空着');
});
test('点常用的话：空着就填上，换一句就换掉，自己写了字就接在后面', () => {
  const [a, b] = PHRASES;
  assert.deepEqual([addPhrase('', a), addPhrase('  \n', a), addPhrase(a, b), addPhrase(a, a)], [a, a, b, a]);
  assert.equal(addPhrase('先写完三号\n', a), `先写完三号\n${a}`);
});

console.log(`\nsessions-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
