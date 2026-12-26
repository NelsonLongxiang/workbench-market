#!/usr/bin/env node
/** 从一次工具调用里认出会话在让人选什么（web/src/asked-view.ts）：题目、选项、等到几时；认不出来的照实说认不出来。题目都是编的。
 *  过渡用：各节点都在清单里直接给题目和选项（A2A-NET 0.8.31）以后，连同那个文件一起拿掉。跑法：node scripts/asked-view-unit.mjs */
import assert from 'node:assert/strict';
import { askedIn, choiceIn } from '../web/src/asked-view.ts';

let ok = 0, bad = 0;
const test = (name, fn) => { try { fn(); ok++; console.log('  ✓', name); } catch (e) { bad++; console.log('  ✗', name, String(e.message).slice(0, 600)); } };
const T = Date.parse('2026-12-26T06:00:00Z'), MIN = 60_000;
const call = (name, args, id = 'c1') => ({ type: 'tool-call', id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) });
const code = (text, more = {}) => call('run_code', { code: text, description: '问停机窗口', ...more });
const it = (seq, at, ...content) => ({ type: 'assistant/message', seq, time: T + at, content });
const words = (text) => ({ type: 'text', text });
const back = (seq, at, id, text, failed) => ({ type: 'tool/result', seq, time: T + at, call: id, ...(failed ? { failed } : {}), content: [words(text)] });
const they = (seq, at, text, from = 'user') => ({ type: 'user/message', seq, time: T + at, from, content: [words(text)] });
const ONE = `const a = await tools.ask_user_question({questions: [{id: "when", header: "停机窗口", question: "三号泵哪个时段停？", options: [
  {label: "今晚 20:00（推荐）", description: "维修班在岗"}, {label: "明早 6:00"}]}]});
inspect(JSON.stringify(a.answers))`;
const WHEN = { id: 'when', header: '停机窗口', question: '三号泵哪个时段停？', options: [{ label: '今晚 20:00（推荐）', description: '维修班在岗' }, { label: '明早 6:00' }] };
const TIMED = 'Error: code run failed (timeout): execution timed out during execution (300000ms); retained variables were preserved';

test('包在代码里问的：题目、选项、说明、等多久都认得全；没写时限的等两分钟，最长十分钟', () => {
  assert.deepEqual(askedIn(code(ONE, { timeoutMs: 300_000 })), { questions: [WHEN], what: '问停机窗口', ms: 300_000 });
  assert.equal(askedIn(code(ONE)).ms, 2 * MIN);
  assert.equal(askedIn(code(ONE, { timeoutMs: 3_600_000 })).ms, 10 * MIN);
  assert.equal(askedIn(code(ONE, { timeoutMs: 'long' })).ms, 2 * MIN);
});
test('直接调的：参数就是题目，会一直等', () => assert.deepEqual(askedIn(call('ask_user_question', { questions: [{ ...WHEN, detail: '振动 3.1 → 4.3', multiSelect: true }] })), { questions: [{ ...WHEN, detail: '振动 3.1 → 4.3', multiSelect: true }], what: '' }));
test('写法不一样照样认：单引号、反引号、转义、加引号的键、多出来的逗号、注释、后面接着 .catch', () => {
  const asked = askedIn(code(String.raw`// 先问 ask_user_question 能不能停
    const r = await tools.ask_user_question ( {/* 两题 */'questions': [// 先问停机
      { "id": 'a', header: '甲\'乙', question: "第一行\n第二行 \u{4E09}\x21", options: [ { label: ${'`'}明早 6:00${'`'}, description: 'a, b: {c}' }, { label: "x\"y" }, ], multiSelect: false, },
      { id: 'b', question: '几套？', options: [{ label: '1 套' }], }, ], } ).catch(e => ({ error: String(e) }));`));
  assert.deepEqual(asked.questions, [{ id: 'a', header: "甲'乙", question: '第一行\n第二行 三!', options: [{ label: '明早 6:00', description: 'a, b: {c}' }, { label: 'x"y' }] }, { id: 'b', question: '几套？', options: [{ label: '1 套' }] }]);
});
test('代码里先干别的、再问：认真的问的那一处，写在字里、注释里的不算', () => assert.deepEqual(askedIn(code(`console.log("别用 ask_user_question({questions: []}) 问"); /* tools.ask_user_question({}) */ ${ONE}`)).questions, [WHEN]));
test('只是在代码里提到它、没有真的问：不算让人选', () => {
  for (const text of ['return "ask_user_question(…) 的说明"', '// tools.ask_user_question({questions: []})\nreturn 1', 'const ask_user_question = 1; return ask_user_question + 1', 'return `用 ask_user_question(…) 问`']) assert.equal(askedIn(code(text)), null, text);
  assert.equal(askedIn(call('bash', { command: 'grep ask_user_question *.md' })), null);
  assert.equal(askedIn(call('run_code', { code: 'return 1' })), null);
});
test('题目是拼出来的：照实说读不出来，不去猜、更不执行', () => {
  globalThis.__ran = 0;
  for (const text of ['tools.ask_user_question({questions: list})', 'tools.ask_user_question({questions: [{question: `停 ${n} 号泵？`, options: []}]})', 'tools.ask_user_question({questions: [{question: "停" + n, options: []}]})', 'tools.ask_user_question({questions: rows.map((r) => ({question: r}))})',
    'tools.ask_user_question({questions: [(globalThis.__ran = 1, {question: "x"})]})', 'tools.ask_user_question({questions: [{question: "没写完', 'tools.ask_user_question(']) assert.deepEqual(askedIn(code(text)).questions, [], text);
  assert.equal(askedIn(code('tools.ask_user_question({questions: list})')).what, '问停机窗口');
  assert.equal(globalThis.__ran, 0);
  assert.deepEqual(askedIn(call('ask_user_question', '{"questions": [{"question"')).questions, []);
});
test('参数只给了开头的：说要再读全', () => assert.deepEqual(askedIn({ ...code(ONE), cut: true }), { questions: [], what: '', cut: true }));
test('样子不对的一题一样一样地丢：没写问什么的、没写名字的选项；太长的截短', () => {
  const { questions } = askedIn(call('ask_user_question', { questions: [null, { header: '空的' }, { question: '问'.repeat(3000), header: 7, options: [null, { description: '没名字' }, { label: '甲'.repeat(900) }, { label: ' 乙 ' }] }, { question: '没有选项' }] }));
  assert.deepEqual(questions.map((q) => [q.id, q.question.length, q.header, q.options.map((o) => o.label.length)]), [['2', 1000, undefined, [200, 1]], ['3', 4, undefined, []]]);
});
test('又长又乱的代码：几毫秒读完', () => {
  const begun = performance.now();
  askedIn(code('tools.ask_user_question({questions: [' + '{"'.repeat(20_000))); askedIn(code('// '.repeat(20_000) + 'tools.ask_user_question(' + '\\'.repeat(20_000))); askedIn(code(`ask_user_question(${'['.repeat(3_000)}`));
  assert.ok(performance.now() - begun < 1_000, `${performance.now() - begun} ms`);
});

const ASK = it(10, 0, words('要你定。'), code(ONE, { timeoutMs: 300_000 }));
const OPEN = { seq: 10, at: T, questions: [WHEN], what: '问停机窗口', until: T + 5 * MIN };
test('还没有结果：在等，等到问的时候加上时限；它一次调了几样、别的先有了结果也一样', () => {
  assert.deepEqual(choiceIn([they(1, -MIN, '停不停？'), ASK]), OPEN);
  assert.deepEqual(choiceIn([it(10, 0, code(ONE, { timeoutMs: 300_000 }), call('read', { file_path: '/a' }, 'c2')), back(11, 1_000, 'c2', '看过了')]), OPEN);
});
test('过了时间没人选：记下几时过的，后面它又做了几步、说了什么、别的智能体和定时插进来都还算', () => {
  const missed = { ...OPEN, over: T + 5 * MIN + 200 }, log = [ASK, back(11, 5 * MIN + 200, 'c1', TIMED, true)];
  assert.deepEqual(choiceIn(log), missed);
  assert.deepEqual(choiceIn([...log, it(12, 6 * MIN, words('没等到答复，我按推荐的先做。')), they(13, 7 * MIN, '[A2A direct] (task direct-1) 已验证来源 仓库组 from "仓库助理" (routed to 巡检队) sent:\n\n到货了。', 'a2a-relay'), they(14, 8 * MIN, '<goal_round>\nRound: 2/9', 'goal'), it(15, 9 * MIN, words('收到。'))]), missed);
  assert.equal(choiceIn([it(10, 0, call('ask_user_question', { questions: [WHEN] })), back(11, MIN, 'c1', 'ask_user_question timed out before the user answered', true)]).over, T + MIN);
});
test('没有结果、它后来又说了话的：那次调用断了，照没人答算；同一刻发的别的话不算它后来说的', () => {
  assert.deepEqual(choiceIn([ASK, they(11, 9 * MIN, '看一眼甲表', 'schedule'), it(12, 10 * MIN, words('接着做。')), it(13, 11 * MIN, words('做完了。'))]), { ...OPEN, over: T + 10 * MIN });
  assert.deepEqual(choiceIn([it(9, -MIN, words('先说一句')), ASK, they(11, MIN, '[SCHEDULE REMINDER] 看一眼', 'schedule')]), OPEN);
});
test('选过了、被按停了、别的原因没成：不用再提', () => {
  for (const [text, failed] of [['[{"id":"when","selected":["明早 6:00"]}]'], ['[{"id":"when","selected":["timeout 那一档"]}]'], ['ask_user_question was aborted before the user answered', true], ['TypeError: tools is not defined', true]]) assert.equal(choiceIn([ASK, back(11, MIN, 'c1', text, failed)]), null, text);
});
test('那以后人说过话、别人替他说过话：就是回过了', () => {
  const log = [ASK, back(11, 5 * MIN, 'c1', TIMED, true)];
  assert.equal(choiceIn([...log, they(12, 5 * MIN, '你问的「停机窗口」，我选：明早 6:00')]), null);
  assert.equal(choiceIn([...log, they(12, 5 * MIN, '[来源：属主授权的运维 CLI · 巡检统筹 · steer]\n按推荐的做', 'a2a-owner-proxy')]), null);
});
test('问了几次的，看最近一次；没问过的，这一段里看不出来', () => {
  const again = it(20, 10 * MIN, code(ONE.replace('三号泵', '五号泵'), { timeoutMs: 60_000 }));
  assert.deepEqual([choiceIn([ASK, back(11, 5 * MIN, 'c1', TIMED, true), { ...again, content: [{ ...again.content[0], id: 'c9' }] }])].map((c) => [c.seq, c.questions[0].question, c.over]), [[20, '五号泵哪个时段停？', undefined]]);
  assert.equal(choiceIn([it(1, 0, words('做完了。')), it(2, MIN, call('bash', { command: 'ls' }))]), undefined);
  assert.equal(choiceIn([]), undefined);
});

console.log(`\nasked-view-unit: ${ok} 过 / ${bad} 败`);
process.exit(bad ? 1 : 0);
