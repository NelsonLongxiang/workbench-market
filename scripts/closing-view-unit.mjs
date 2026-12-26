/**
 * 一个会话收尾说的几句是哪一种（web/src/closing-view.ts）：在等人回话、问的是哪一句；定时的例行回报、这次没有变化。
 * 例句都是现编的，每一条规矩配一句该认的、一句差一点不该认的。
 *   node scripts/closing-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { askIn, askOf, calmOf } from '../web/src/closing-view.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e.message).split('\n').slice(0, 14).join('\n    ')); }
}
/** 每一句都认得出在问，摆出来的就是这一句 */
const asked = (...texts) => assert.deepEqual(texts.map((t) => askOf(t)), texts);
const silent = (...texts) => assert.deepEqual(texts.map((t) => [t, askOf(t)]), texts.map((t) => [t, undefined]));

console.log('一、在不在等人回话');
test('带问号的：有你我、有得选、有「哪」「怎么」「吗」的是在问人；把题目念一遍、它在问自己的不是', () => {
  asked('三号泵要不要先停？', '你看先停哪一台？', '温度表是否够用?', '停三号，还是停四号？', '周一能不能停两小时？', '这样排可以吗？', '停机单怎么写？', '属主今晚在不在？', '我先停三号？', '（周一可不可以停？）', '两台备件够不够？');
  silent('为什么涨？轴承缺油。', '三号泵停了几次？三次。', '开工前先问自己：我看的是哪一份？', '反问一句：两台够不够？');
});
test('没有问号，也是在等：请你定、请到哪里点一下、需要你补、你选一个、你同意了我再动、回「可以」我就发', () => {
  asked('请确认停机时间', '请你本人先定一下顺序', '五台排好了，请选一种排法', '请在那台机器上登录一次', '请您在停机单上勾选两项', '还差你点头', '需要你在表里补两格', '等属主拍板', '停机时间由你决定', '你选一个就行', '你先挑两台', '你可以直接回一句',
    '你同意了我再动', '你确认后，我才停机', '属主批准之前不停机', '你回「停」我就停机', '回「可以」后，我就发', '五台排好了，回复「发」我就发');
  silent('停机申请确认单已经交了', '机器已经在那台上登录', '他选了三号', '你选了三号，已经排进去', '你选定的三台都排好了', '你确认过的三张都在表里', '他回「可以」我就发了', '表里补了两格', '同意书已经存好');
});
test('说的是不用他、照他定过的、以前问的、有问题再说：都不是在等', () => {
  silent('不需要你做什么', '方案由值班队请你点头，你现在不用做什么', '等你确认的两张补上了，你不用管', '无需你确认', '不用再等你点头', '没等你拍板的事', '按你确认的顺序排', '照您选的那种排', '因为你确认后才停机，所以晚了一天', '上次请你选的是三号', '之前请你定的顺序没有变', '打不开，请告诉我', '如果温度不对，请告诉我一声', '要是停不下来，你说一声');
  asked('如果没问题，请回复「可以」', '你不用改表，请选一种排法');
});
test('引号里的是别人的话、代码框里的是代码、表格里的是数据、网址里的问号不是问号：都不算在问', () => {
  silent('他问「三号泵要不要停？」，答了不停。', '那一栏写的是“请你确认”。', '单上印着『等你拍板』三个字。', '```\n要不要停？你定\n```', '```text\n请你选一种', '排好了。\n| 停不停？你定 | 请确认 |', '见 https://a.invalid/b?ask=你', '你要的单子在 https://a.invalid/b?page=1');
  assert.equal(askOf('单子已经交了：「停机单」。要不要现在发？'), '要不要现在发？');
});
test('摆出来的那一句：强调、链接、列表、标题的记号去掉，字留着；从在问的那句起，同一行后面的一起', () => {
  assert.deepEqual(['**请你选停机时间**', '- 请确认 [停机单](https://a.invalid/b?x=1)', '> ## 三号泵`P3`要不要停？', '1. 请看图 ![三号泵](<D:/图/三 号.png>)，你定停不停？'].map((t) => askOf(t)),
    ['请你选停机时间', '请确认 停机单', '三号泵P3要不要停？', '1. 请看图 三号泵，你定停不停？']);
  assert.equal(askOf('五台排好了。先停三号还是四号？我建议先停三号，备件齐。'), '先停三号还是四号？我建议先停三号，备件齐。');
});
test('问的那句后面还隔着三行依据，也认；再往上的不认，表格、代码、空行、分隔线不算一行', () => {
  const after = (n, line = '依据：巡检单') => ['三号泵要不要先停？', ...Array(n).fill(line)].join('\n');
  assert.deepEqual([askOf(after(3)), askOf(after(4)), askOf(`三号泵要不要先停？\n\n| 泵 | 温度 |\n| --- | --- |\n| 三号 | 71 |\n\n---\n\n\`\`\`\nP3 71\nP4 40\n\`\`\`\n\n依据：巡检单`)], ['三号泵要不要先停？', undefined, '三号泵要不要先停？']);
  assert.equal(askOf('三号泵要不要先停？\n四号泵要不要也停？\n依据：巡检单'), '四号泵要不要也停？', '问了两件，写最后问的那件');
});
test('写成一行小标题的「需要你定的几件」「请属主定：」，后面的话隔得再远也算，连着写下面第一行', () => {
  const far = (title) => `${title}\n三号泵停不停\n${Array(8).fill('依据：巡检单').join('\n')}`;
  assert.deepEqual(['## 需要你定的两件事', '**请属主定：**', '2. 还等你确认', '现在需要属主本人拍板的', '仍待您批准', '请本人定：'].map((t) => askOf(far(t))),
    ['需要你定的两件事：三号泵停不停', '请属主定：三号泵停不停', '2. 还等你确认：三号泵停不停', '现在需要属主本人拍板的：三号泵停不停', '仍待您批准：三号泵停不停', '请本人定：三号泵停不停']);
  silent(...['## 不需要你定的两件事', '## 需要我做的两件事', '## 已经定了的两件事', '## 写着「需要你定」的两件事', '上一轮需要你定的都定了'].map(far));
});
test('问的那句是个题头，就连着写下面一行；自己说完整了的不连', () => {
  assert.deepEqual([askOf('请你定停机时间：\n周一早上或者周二晚上'), askOf('等你选停机时间\n周一早上或者周二晚上'), askOf('请你定停机时间。\n周一早上或者周二晚上'), askOf('请你定停机时间：')],
    ['请你定停机时间：周一早上或者周二晚上', '等你选停机时间：周一早上或者周二晚上', '请你定停机时间。', '请你定停机时间：']);
  const long = `请你定${'三号泵和四号泵'.repeat(4)}的停机时间`;
  assert.equal(askOf(`${long}\n周一早上`), long, '一长句没写句号的不当题头');
});
test('别的智能体叫它做的那一轮：话里的「你」是那个智能体，写明属主的才算', () => {
  assert.deepEqual([askOf('你先把温度表发给我好吗？', true), askOf('请确认收到', true), askOf('## 需要你定的两件事\n一\n二\n三\n四\n五', true)], [undefined, undefined, undefined]);
  assert.deepEqual([askOf('三号泵停不停，请属主定。', true), askOf('## 需要属主定的两件事\n一\n二\n三\n四\n五', true)], ['三号泵停不停，请属主定。', '需要属主定的两件事：一']);
  assert.equal(askOf('三号泵停不停，请属主定。你收到了吗？', true), '三号泵停不停，请属主定。你收到了吗？');
});
test('问句太短、单看不懂的，带上它前面说的：最近的一行，太短就再往前；一串选项连着上面那句说明一起给；太长的截断', () => {
  const about = (text) => askIn(text)?.about, pump = '三号泵的轴承连着三天升温，备件今天到，建议先停三号。';
  assert.deepEqual([askIn(`${pump}\n\n你定 A 还是 B？`), askIn(`${pump}你定哪个？`)], [{ ask: '你定 A 还是 B？', about: pump }, { ask: '你定哪个？', about: pump }], '同一行里的也算前面');
  assert.equal(about(`巡检做完了。\n${pump}\n备件齐。\n选哪个？`), `${pump} 备件齐。`, '一行太短的，再往前一行');
  assert.equal(about(`巡检做完了，一共八台，都记在表里了，照片也传了。\n\n有两种停法：\n\n1. 今晚停三号，明早换轴承\n2. **明早**停四号，下午换\n\n选哪个？`), '有两种停法： 1. 今晚停三号，明早换轴承 2. 明早停四号，下午换');
  assert.equal(about(`1. ${'甲'.repeat(200)}\n选哪个？`), `1. ${'甲'.repeat(157)}…`);
  assert.deepEqual([about('选哪个？'), about(`${pump}\n明早八点停三号泵，还是今晚十点停四号泵？`), about(`${pump}\n## 需要你定\n一\n二\n三\n四\n五`), askIn('五台都排好了。')], [undefined, undefined, undefined, undefined], '前面没话的、问得够长的、写成小标题的不带');
  assert.equal(askIn(`${pump}\n停不停，请属主定。`, true).about, pump);
});
test('什么都没写的、只有记号的，不算', () => silent('', '\n\n---\n', '？', '五台都排好了。'));

console.log('二、是不是例行回报');
test('定时叫起来的、写明这次没有变化的才是；人和智能体叫的不是', () => {
  const same = ['核过三张表，没有变化。', '本次无变更', '三张表无新增', '没有新的进展', '改了 0 行，0 处变更', '和昨天比，变化 0 条', '两份文件未到齐', '三张表都未到', '两边全同'];
  assert.deepEqual(same.map((t) => calmOf(t, true)), same.map(() => true));
  assert.deepEqual(same.map((t) => calmOf(t, false)), same.map(() => false));
  const more = ['三张表都排好了。', '核过三张表，10 行改动', '新增 3 条', '第 2.0 项改动已写进表里', '有变化：多了三行'];
  assert.deepEqual(more.map((t) => calmOf(t, true)), more.map(() => false));
});
test('出了错、没取到的不收起来；写明没有异常的不算出错；在问他的不收起来', () => {
  const bad = ['没有变化，但是甲表没取到。', '无变更。乙表读取失败', '没有变化，登录过期了', '没有新增，两张表对不上'];
  assert.deepEqual(bad.map((t) => calmOf(t, true)), bad.map(() => false));
  assert.deepEqual(['未见异常，没有变化。', '没有报错，无新增。', '未发现冲突；没有变化'].map((t) => calmOf(t, true)), [true, true, true]);
  assert.equal(calmOf('没有变化。要不要改成每周核一次？', true), false);
});
test('看的是开头几句：后面贴着的长清单里提到失败的不算，变化写在很后面的也不算例行', () => {
  const long = '三号泵温度七十一度，'.repeat(45);
  assert.deepEqual([calmOf(`没有变化。\n${long}\n往年失败过两次`, true), calmOf(`${long}\n没有变化。`, true)], [true, false]);
});

test('只回了一个记号、一个字没写的：不管谁叫的，都是没有新的要说', () => {
  assert.deepEqual(['·', '。', ' — \n\n…', '✓'].flatMap((t) => [calmOf(t, true), calmOf(t, false)]), Array(8).fill(true));
  assert.deepEqual(['好', '1', 'ok', '', ' \n'].map((t) => calmOf(t, false)), Array(5).fill(false), '空的不算：那一次只写了四行「当前任务」，四行另外摆着');
});

console.log(`\nclosing-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
