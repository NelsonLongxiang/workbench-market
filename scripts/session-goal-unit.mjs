#!/usr/bin/env node
// ci-suite: unit
/** 「一直做下去」的判断单测（web/src/session-goal.ts、goal-book.ts）：给不给、先替他填哪一句、对那台说哪几条命令、目标的原话从记录里哪读、在这个浏览器里记什么 */
import assert from 'node:assert/strict';
import { BOOK_MOST, goalBook, GOALS_KEY } from '../web/src/goal-book.ts';
import { ASK_GOAL, canGoal, GOAL_MOST, GOAL_STOPS, goalAsked, goalChoices, goalIn, goalMost, goalOwn, goalSaid, goalSteps, goalTold, goalWhole } from '../web/src/session-goal.ts';

let passed = 0, failed = 0;
const test = (name, run) => { try { run(); passed++; console.log('✓', name); } catch (e) { failed++; console.log('✗', name); console.log(e); } };

let seq = 0;
const text = (words) => [{ type: 'text', text: words }];
/** 人说的、宿主插的；它说的，带着调了什么工具；工具回的 */
const they = (words, more) => ({ type: 'user/message', seq: ++seq, content: text(words), ...more });
const it = (words, ...calls) => ({ type: 'assistant/message', seq: ++seq, content: [...(words ? text(words) : []), ...calls.map(([id, name, args]) => ({ type: 'tool-call', id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }))] });
const back = (call, failed) => ({ type: 'tool/result', seq: ++seq, call, content: text('好'), ...(failed ? { failed: true } : {}) });
const round = (goal, n = 3) => they(`<goal_round>\nObjective: ${JSON.stringify(goal)}\nRound: ${n}/20\n\nContinue working toward the objective in this same session.\n</goal_round>`, { from: 'goal' });
const goal = (state, why, rounds = 3) => ({ state, ...(why ? { why } : {}), rounds, maxRounds: 20 });
const words = (events) => goalSaid(events)?.text;

const AIM = '八台泵的润滑周期排成一张表。\n每台写明"上次"和 C:\\表\\润滑.xlsx 里的出处';

test('目标的原话：每一轮开头宿主写给它的那条里有，换行、引号、反斜杠都还原', () => {
  assert.equal(words([they('排一下'), round(AIM), it('排了两台')]), AIM);
  assert.equal(words([round('旧的'), it('好'), round(AIM, 4), it('排完四台')]), AIM, '认最近的一条');
  assert.equal(goalSaid([round(AIM)]).seq, seq, '写着是哪一件里读到的');
});
test('目标的原话：做完了、做不下去的那条里也有；没有目标的、别人引用的不认', () => {
  for (const kind of ['complete', 'blocked']) assert.equal(words([they(`<goal_${kind}>\nObjective: ${JSON.stringify(AIM)}\nBlocked: "缺表"\n</goal_${kind}>`, { from: 'tool-goal' })]), AIM, kind);
  assert.equal(words([they('排一下'), it('好')]), undefined);
  assert.equal(words([they(`你看它收到的是这样：\n<goal_round>\nObjective: "${'别的'}"`)]), undefined, '写在话中间的是引用');
  assert.equal(words([it('<goal_round>\nObjective: "它自己写的"')]), undefined, '它说的话里写的不算');
  assert.equal(words([they('<goal_round>\nObjective: 没有引号\nRound: 1/20')]), undefined, '写得不成样子的不猜');
});
test('目标的原话：它自己立的、改的在那次调用里；没立成的不算，只改轮数的往前找', () => {
  assert.equal(words([it('立一个', ['a', 'create_goal', { objective: AIM }]), back('a')]), AIM);
  assert.equal(words([it('', ['a', 'create_goal', { objective: '旧的' }]), back('a'), it('', ['b', 'update_goal', { action: 'edit', objective: AIM }]), back('b')]), AIM);
  assert.equal(words([it('', ['a', 'create_goal', { objective: AIM }]), back('a'), it('', ['b', 'create_goal', { objective: '又立一个' }]), back('b', true)]), AIM, '那次没成');
  assert.equal(words([it('', ['a', 'create_goal', { objective: AIM }]), it('', ['b', 'update_goal', { action: 'edit', objective: '', max_goal_rounds: 40 }])]), AIM, '没写目标的是只加轮数');
  assert.equal(words([it('', ['a', 'run_code', { objective: '不是目标' }])]), undefined);
  assert.equal(words([it('', ['a', 'create_goal', '不是 JSON'])]), undefined);
});
test('目标的原话：别的电脑上的窗口，只有头一句里有，后面接着那台写的「这是一个常设目标」，中文英文都认', () => {
  const first = (goal) => they(`${goal}\n\n这是一个常设目标：你每次停下来，A2A-NET 会替我接着说「接着做」，最多 20 轮，不用等我回话。`);
  assert.equal(words([first(AIM), it('好'), they('接着做刚才立的目标（A2A-NET 替我接的第 2/20 轮）。'), it('排完')]), AIM);
  assert.equal(words([they('sort the pumps\n\nThis is a standing goal: each time you come to rest A2A-NET says "go on" for me')]), 'sort the pumps');
  assert.equal(words([first('旧的'), it('好'), first(AIM)]), AIM, '改过的认新的');
  assert.equal(words([they('这是一个常设目标：你每次停下来')]), undefined, '前面没有话');
});
test('目标的原话：那台只给了开头的，认出来多少写多少，标明没读全', () => {
  const whole = `<goal_round>\nObjective: ${JSON.stringify(AIM)}`;
  for (const [cut, got] of [[whole.length - 1, AIM], [whole.length - 8, AIM.slice(0, -7)]]) {
    const e = { type: 'user/message', seq: 9, content: [{ type: 'text', text: whole.slice(0, cut), cut: true }] };
    assert.deepEqual(goalSaid([e]), { text: got, seq: 9, cut: true });
  }
  // 断在一个转义中间的：半个转义丢掉，不当成反斜杠
  const at = whole.indexOf('\\n') + 1, e = { type: 'user/message', seq: 9, content: [{ type: 'text', text: whole.slice(0, at), cut: true }] };
  assert.deepEqual(goalSaid([e]), { text: '八台泵的润滑周期排成一张表。', seq: 9, cut: true });
  const call = { type: 'assistant/message', seq: 7, content: [{ type: 'tool-call', id: 'a', name: 'create_goal', arguments: '{"objective":"算完十二', cut: true }] };
  assert.deepEqual(goalSaid([call]), { text: '算完十二', seq: 7, cut: true });
  const window = { type: 'user/message', seq: 5, content: [{ type: 'text', text: `${AIM}\n\n这是一个常设目标：你每次`, cut: true }] };
  assert.deepEqual(goalSaid([window]), { text: AIM, seq: 5 }, '后半截没给，目标那几句是全的');
});

test('接上的那一句：一定写在最后；给人看的时候去掉，他自己写的一个字不少', () => {
  const [sent] = goalSteps(null, `  ${AIM}\n `, false);
  assert.equal(sent, `/goal ${AIM}\n${GOAL_STOPS}`);
  assert.equal(goalOwn(sent.slice(6)), AIM);
  assert.equal(goalWhole(goalOwn(goalWhole(AIM))), goalWhole(AIM), '改了又改，只接一遍');
  assert.equal(goalOwn(AIM), AIM);
  assert.equal(goalOwn(`${GOAL_STOPS}\n${AIM}`), `${GOAL_STOPS}\n${AIM}`, '不在最后的不动');
  for (const must of ['连着两轮没有新东西就停下', '写明缺什么', '写业务系统', '对外发送', '花钱', '删了找不回', '给新权限', '停下等我']) assert(GOAL_STOPS.includes(must), must);
  assert(!GOAL_STOPS.includes('\n'), '一行，去掉的时候才认得准');
});
test('说哪几条：没有的、做完了的新立；在转的只改；停着的改完再恢复；窗口里的改了就接着做', () => {
  const w = `要的结果\n${GOAL_STOPS}`, steps = (g, window = false) => goalSteps(g, '要的结果', window);
  for (const g of [null, undefined, goal('stopped', 'complete')]) assert.deepEqual([steps(g), steps(g, true)], [[`/goal ${w}`], [`/goal ${w}`]], JSON.stringify(g));
  assert.deepEqual([steps(goal('active')), steps(goal('active'), true)], [[`/goal edit ${w}`], [`/goal edit ${w}`]]);
  for (const why of ['paused', 'disarmed', 'blocked', '将来的停法']) assert.deepEqual([steps(goal('stopped', why)), steps(goal('stopped', why), true)], [[`/goal edit ${w}`, '/goal resume'], [`/goal edit ${w}`]], why);
});
test('说哪几条：DSH 的轮数用完了，改字加不了轮数，撤掉旧的从头数；窗口里的改了自己再加', () => {
  const w = `要的结果\n${GOAL_STOPS}`;
  assert.deepEqual(goalSteps(goal('stopped', 'round-limit', 20), '要的结果', false), ['/goal clear', `/goal ${w}`]);
  assert.deepEqual(goalSteps(goal('stopped', 'round-limit', 20), '要的结果', true), [`/goal edit ${w}`]);
  for (const why of ['paused', 'blocked', 'disarmed']) assert.deepEqual([goalSteps(goal('stopped', why, 20), '要的结果', false), goalSteps(goal('stopped', why, 20), '要的结果', true)], [['/goal clear', `/goal ${w}`], [`/goal edit ${w}`]], `${why}，正好也用完了`);
  assert.deepEqual(goalSteps(goal('active', undefined, 20), '要的结果', false), [`/goal edit ${w}`], '最后一轮还在转的，只改字');
});
test('说哪几条：他写的正好以 edit 开头，那台会当成改目标：前面加上「目标：」', () => {
  assert.equal(goalSteps(null, 'edit the report', false)[0], `/goal 目标：edit the report\n${GOAL_STOPS}`);
  assert.equal(goalSteps(null, 'Edit\n第二行', true)[0], `/goal 目标：Edit\n第二行\n${GOAL_STOPS}`);
  assert.equal(goalSteps(null, 'editor 换新版', false)[0], `/goal editor 换新版\n${GOAL_STOPS}`);
  assert.equal(goalSteps(goal('active'), 'edit the report', false)[0], `/goal edit edit the report\n${GOAL_STOPS}`);
});
test('最多写多少字：平常两千；改的那一句本来就更长的，能写到市场一次送得了的 8,000 字，连命令和后面固定接的那一句一个字也不超', () => {
  assert.deepEqual([goalMost(''), goalMost(AIM), goalMost('核'.repeat(GOAL_MOST))], [GOAL_MOST, GOAL_MOST, GOAL_MOST]);
  const most = goalMost('核'.repeat(GOAL_MOST + 1)), longest = (g, window, text) => Math.max(...goalSteps(g, text, window).map((x) => x.length));
  assert.equal(longest(goal('active'), false, '核'.repeat(most)), 8_000);
  for (const g of [null, goal('active'), goal('stopped', 'paused'), goal('stopped', 'round-limit', 20)]) for (const window of [false, true]) assert(longest(g, window, `edit ${'核'.repeat(most - 5)}`) <= 8_000, `${JSON.stringify(g)} ${window}`);
});

test('哪些是目标的命令：「/goal」「/目标」后面空着、隔着空白写着什么；像它的词、写在话中间的都不是', () => {
  for (const [said, got] of [['/goal', ''], [' /goal \n', ''], ['/目标', ''], ['/goal pause', 'pause'], ['/goal\n排十二台\n再排六台 ', '排十二台\n再排六台'], ['/目标 排十二台', '排十二台'], ['/goals', undefined], ['/goal。排十二台', undefined], ['说说 /goal 怎么用', undefined], ['', undefined], ['接着做', undefined]]) assert.equal(goalAsked(said), got, JSON.stringify(said));
});
test('一条目标的命令办成了，原话变成什么：立的改的是后面那一段，撤掉的是没有了，停、接着转、光问一声都不动它；这里自己拼的几条，读回来就是送去的那一段', () => {
  for (const [said, got] of [['/goal 排十二台', '排十二台'], ['/goal edit 排十二台', '排十二台'], ['/goal Edit\n排十二台', '排十二台'], ['/goal editor 换新版', 'editor 换新版'], ['/goal clear', null], ['/goal CLEAR ', null], ['/goal clear 旧表', 'clear 旧表'], ['/goal pause', undefined], ['/goal Resume', undefined], ['/goal edit', undefined], ['/goal', undefined], ['接着做', undefined]]) assert.equal(goalIn(said), got, JSON.stringify(said));
  for (const g of [null, goal('active'), goal('stopped', 'paused'), goal('stopped', 'round-limit', 20)]) for (const window of [true, false]) {
    const all = goalSteps(g, AIM, window).map(goalIn);
    assert.equal(all.filter((x) => x !== undefined).at(-1), goalWhole(AIM), `${JSON.stringify(g)} ${window}`);
  }
  assert.equal(goalIn(goalSteps(null, 'edit the report', false)[0]), `目标：edit the report\n${GOAL_STOPS}`, '前面替他加了「目标：」的，那台记的也是加了的');
});

const row = (more) => ({ id: 'session-1', state: 'idle', can: ['read', 'say'], goal: null, ...more });
const far = (more) => row({ id: 'codex:1', harness: 'codex', chat: false, machine: { id: 'office', name: '合成办公室电脑', seen_at: 1 }, can: ['read', 'say', 'goal'], ...more });
test('给不给「一直做下去」：没有目标、做完了的给，在干活的也给；有没做完的、在等他的、叫不醒的、模型用不了的不给', () => {
  const at = (more, seen = false, asleep = false) => canGoal(row(more), seen, asleep);
  assert.deepEqual([at({}), at({ goal: goal('stopped', 'complete') }), at({ state: 'working' }), at({ state: 'stopped', why: 'interrupted' })], [true, true, true, true]);
  assert.deepEqual([at({ goal: goal('active') }), at({ goal: goal('stopped', 'paused') }), at({ goal: goal('stopped', 'round-limit') }), at({ goal: goal('stopped', 'blocked') })], [false, false, false, false]);
  assert.deepEqual([at({ waiting: [{ what: '选一个' }] }), at({}, false, true), at({ state: 'stopped', why: 'error', failed: 'AUTH' }), at({ state: 'lost' })], [false, false, false, false]);
  assert.deepEqual([at({ goal: undefined }), at({ goal: undefined }, true), at({ goal: null }, true)], [true, false, true], '说不出来的看记录，说得出来的照它说的');
});
test('给不给「一直做下去」：别的电脑上的窗口，报了 can: goal 的才给', () => {
  assert.deepEqual([canGoal(far(), false, false), canGoal(far({ can: ['read', 'say'] }), false, false), canGoal(far({ goal: goal('active') }), false, false), canGoal(far({ goal: goal('stopped', 'complete') }), false, false), canGoal(far({ goal: undefined }), false, false)],
    [true, false, false, true, true]);
});

const task = (what) => ({ parts: [...(what ? [['做成什么样', what]] : []), ['下一步', '接着排']] });
const keys = (r, more) => goalChoices(r, { ...more }).map(({ key }) => key), first = (r, more) => goalChoices(r, { ...more })[0]?.text;
test('先替他填哪一句：没做完的目标在最前，其次上次做完的、它自己写的「做成什么样」，都没有就把手上这件做完', () => {
  const said = { text: `${AIM}\n${GOAL_STOPS}`, seq: 1 };
  assert.deepEqual([first(row({ goal: goal('stopped', 'paused') }), { said, task: task('十二套都算完') }), first(row({ goal: goal('stopped', 'complete') }), { said, task: task('十二套都算完') })], [AIM, AIM]);
  assert.equal(first(row(), { task: task('**十二套**都算完') }), '十二套都算完', '加粗这些写法去掉');
  assert.match(first(row(), {}), /^接着把手上这件事做完/);
  assert.match(first(row(), { task: task() }), /^接着把手上这件事做完/, '那一行没写的不算');
  assert.deepEqual(keys(row({ goal: goal('active') }), { said, task: task('十二套都算完') }), ['now', 'task', 'this', 'post']);
  assert.deepEqual(keys(row({ goal: goal('stopped', 'complete') }), { said }), ['last', 'this', 'post']);
});
test('先替他填哪一句：他撤掉的目标不替他填回去；没读全的不填，免得半句盖掉整句', () => {
  const said = { text: AIM, seq: 1 };
  assert.deepEqual([keys(row(), { said }), keys(row({ goal: undefined }), { said })], [['this', 'post'], ['this', 'post']]);
  assert.deepEqual(keys(row({ goal: goal('active') }), { said: { ...said, cut: true } }), ['this', 'post']);
});
test('先替他填哪一句：还没说过话的，手上没有事；别的电脑上的窗口没有系统提示词', () => {
  assert.deepEqual([keys(row(), { blank: true }), keys(far()), keys(far(), { blank: true })], [['post'], ['this'], []]);
  for (const { label, text } of [...goalChoices(row(), {}), ...goalChoices(far(), {})]) assert(label && text && text.length <= GOAL_MOST && !text.includes(GOAL_STOPS), label);
});

/** 换一个浏览器的存处，跑完还回去 */
function stored(run) {
  const kept = new Map(), box = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } }, real = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: box, configurable: true, writable: true });
  try { run(box, kept); } finally { Object.defineProperty(globalThis, 'localStorage', { value: real, configurable: true, writable: true }); }
}
const PLACE = 'peer_a session-1', SENT = `${AIM}\n${GOAL_STOPS}`;
test('光问一声「/goal」：原话夹在「Objective: 」和「Rounds: 」两行中间，几行、写着一样字样的都取得全；没有目标的、别家窗口的、被截短的答复里没有', () => {
  const told = (words, { title = 'Goal', blocker = '', end = '\n\nCommands: /goal edit <objective>, /goal pause, /goal clear' } = {}) => goalTold(`${title}\nStatus: active\n${blocker}Objective: ${words}\nRounds: 3/20\nActivation: armed${end}`);
  assert.equal(goalAsked(ASK_GOAL), '', '是问，不是立');
  for (const words of ['排十二台', `${AIM}\n${GOAL_STOPS}`, '第一行\n\n第三行', 'Rounds: 9/9\nObjective: 写在正文里的\nRounds: 1/2\n最后一行', '照抄这两行：\nRounds: 1/2\nActivation: armed\n别改']) assert.equal(told(words), words);
  assert.equal(told('排十二台', { blocker: 'Blocker: no-input: 缺三张表\n' }), '排十二台', '停下的那种多一行原因');
  for (const bad of ['No goal is currently set.\nUsage: /goal [<objective>|clear|edit <objective>|pause|resume]', '目标在做，第 3/20 轮', 'Goal\nStatus: active\nObjective: 只收到开头', '']) assert.equal(goalTold(bad), undefined, bad);
});
test('记着的那句是哪一个目标的：刚记下的头一次看到编号就记上；以后编号对不上，是在别处换了一个，不要了；说不出编号的照旧', () => stored(() => {
  const mine = goalBook('甲', PLACE); mine.keep(SENT, 40);
  assert.deepEqual([mine.best(undefined, 41), mine.best(undefined, 41, 'g-1'), goalBook('甲', PLACE).best(undefined, 60, 'g-1'), goalBook('甲', PLACE).best(undefined, 60)].map((x) => x?.text), Array(4).fill(SENT));
  assert.deepEqual([goalBook('甲', PLACE).best({ text: '记录里的', seq: 12 }, 60, 'g-2')?.text, goalBook('甲', PLACE).best(undefined, 60)], ['记录里的', undefined]);
  mine.keep(SENT, 40); mine.best(undefined, 41, 'g-1'); mine.keep('改过的', 44); assert.equal(mine.best(undefined, 45, 'g-2')?.text, '改过的', '在这里撤了旧的、立了新的，编号重新记');
}));
test('在这里立的那一句：记录里还读不到的时候照它写，读到更新的就不要了；记录整个换过的也不要了', () => stored(() => {
  const mine = goalBook('甲', PLACE);
  assert.equal(mine.best(undefined), undefined);
  mine.keep(SENT, 40);
  const again = goalBook('甲', PLACE);
  assert.deepEqual([again.best(undefined), again.best(undefined, 40), again.best({ text: '旧的', seq: 40 }, 45)].map((x) => x.text), [SENT, SENT, SENT], '立以前就在记录里的那句不算数');
  assert.equal(again.best({ text: '新的', seq: 41 }, 45).text, '新的');
  assert.equal(goalBook('甲', PLACE).best(undefined), undefined, '读到更新的，就不留了');
  again.keep(SENT, 40);
  assert.equal(again.best({ text: '重置以后立的', seq: 5 }, 12).text, '重置以后立的', '记录才到第 12 件，记着的是换以前的');
  assert.equal(goalBook('甲', PLACE).best(undefined), undefined);
  again.keep(SENT, -1);
  assert.equal(again.best(undefined, undefined).text, SENT, '一句话都还没有的会话');
  again.drop();
  assert.equal(goalBook('甲', PLACE).best(undefined), undefined, '撤掉了');
}));
test('写了一半的：回来还在；换了一句目标，照旧的那句改的就不算了；设上了就抹掉', () => stored(() => {
  const mine = goalBook('甲', PLACE);
  mine.write('', '排十二');
  assert.deepEqual([goalBook('甲', PLACE).half(''), goalBook('甲', PLACE).half('旧目标')], ['排十二', undefined]);
  mine.write('旧目标', '');
  assert.deepEqual([goalBook('甲', PLACE).half('旧目标'), goalBook('甲', PLACE).half('')], ['', undefined], '清空了也算写过');
  mine.write('旧目标');
  assert.equal(goalBook('甲', PLACE).half('旧目标'), undefined);
}));
test('他走开又回来，手上是两份：一份里写的，另一份马上看得到；晚一步记下的不盖掉他新写的', () => stored(() => {
  const left = goalBook('甲', PLACE); left.write('', '点设上的时候那一句');
  const back = goalBook('甲', PLACE); back.write('', '回来又写的');
  assert.equal(left.half(''), '回来又写的');
  left.keep(SENT, 40);
  assert.deepEqual([back.best(undefined)?.text, back.half('')], [SENT, '回来又写的']);
}));
test('各会话各记各的；换了人登录看不到，退出登录要清掉的就这一份；存不了、读不懂的都不出错', () => stored((box, kept) => {
  goalBook('甲', PLACE).keep(SENT, 40);
  goalBook('甲', 'peer_a session-2').write('', '半句');
  assert.deepEqual([goalBook('甲', PLACE).best(undefined)?.text, goalBook('甲', PLACE).half(''), goalBook('甲', 'peer_a session-2').best(undefined), goalBook('甲', 'peer_a session-2').half('')], [SENT, undefined, undefined, '半句']);
  assert.deepEqual([...kept.keys()], [GOALS_KEY]);
  assert.deepEqual([goalBook('乙', PLACE).best(undefined), goalBook('', PLACE).best(undefined)], [undefined, undefined]);
  goalBook('甲', PLACE).drop();
  assert.equal(goalBook('甲', 'peer_a session-2').half(''), '半句', '撤一个，别的还在');
  for (const bad of ['不是 JSON', '3', '{"who":"甲"}', '{"who":"甲","at":3}', JSON.stringify({ who: '甲', at: { [PLACE]: { aim: { text: 3, seq: 1 }, half: { of: 1, text: '半句' } } } })]) {
    kept.set(GOALS_KEY, bad);
    assert.deepEqual([goalBook('甲', PLACE).best(undefined), goalBook('甲', PLACE).half('')], [undefined, undefined], bad);
  }
  const before = kept.get(GOALS_KEY);
  goalBook('', PLACE).keep(SENT, 1);
  assert.equal(kept.get(GOALS_KEY), before, '还不知道是谁的，不往浏览器里记');
  box.setItem = () => { throw new Error('满了'); };
  const full = goalBook('甲', PLACE); full.keep(AIM, 1);
  assert.equal(full.best(undefined).text, AIM, '只在这一次打开里算数');
}));
test('不越攒越多：只留最近写过的那些会话；一直在写的那个不会被挤掉', () => stored((box, kept) => {
  const name = (i) => `peer_a session-${i}`, there = () => Object.keys(JSON.parse(kept.get(GOALS_KEY)).at);
  for (let i = 0; i < BOOK_MOST + 5; i++) { goalBook('甲', name(i)).write('', `第 ${i} 个`); goalBook('甲', name(0)).write('', '一直在写'); }
  assert.deepEqual([there().length, there().at(-1), there()[0]], [BOOK_MOST, name(0), name(6)]);
  goalBook('甲', name(0)).write(''); assert.equal(there().length, BOOK_MOST - 1, '抹掉的不占地方');
}));

console.log(`session-goal-unit: ${passed} 过 / ${failed} 败`);
process.exitCode = failed ? 1 : 0;
