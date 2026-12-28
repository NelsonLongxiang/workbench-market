/**
 * 会话里智能体写的正文画成什么（web/src/cordis-shell/seat-conversation/answer-text.ts）：金额不变成公式，图写成一句说明，
 * 光写着的网址只到它自己为止，没人引用的说明照样看得到，只剩一行的不当标题，紧挨着中文标点的粗体不露星号；能看文件的，写着的文件点得开。
 * 拿安装下来的官方组件（ui-primitives 的 MarkdownText）真画一遍再核，不只看改过的字；每一类先证明「不改就会画错」。全部合成数据。
 * 图一律不取、能点的只有网址和文件，是画好以后在页面上保证的，在 sessions-browser 里核。
 *
 *   node scripts/seat-conversation-text-unit.mjs
 */
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { answerText } from '../web/src/cordis-shell/seat-conversation/answer-text.ts';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + ': ' + (e?.stack ?? e)); }
}

// 只在 Node 里画成一段网页：样式文件给空的；公式那一步要浏览器的 DOMParser，给一个只写「〔公式〕」的
registerHooks({ load: (url, context, next) => (/\.(css|woff2?|ttf|png|svg)$/.test(url) ? { format: 'module', shortCircuit: true, source: 'export default {}' } : next(url, context)) });
globalThis.DOMParser = class { parseFromString() { return { body: { childNodes: [{ nodeType: 3, textContent: '〔公式〕', childNodes: [] }] } }; } };
globalThis.Node ??= { TEXT_NODE: 3, ELEMENT_NODE: 1 };
console.warn = () => {}; // 公式库对公式里的每个汉字都要说一句
const requireWeb = createRequire(join(resolve('web'), 'package.json'));
const load = async (spec) => { const m = await import(pathToFileURL(requireWeb.resolve(spec)).href); return m.default?.createElement || m.default?.renderToStaticMarkup ? m.default : m; };
const { createElement: h } = await load('react'), { renderToStaticMarkup } = await load('react-dom/server');
const { MarkdownDelegateProvider, MarkdownText } = await load('@deepseek-ai/dsh-client-ui-primitives');

const decoded = (html) => html.replace(/&(?:amp|lt|gt|quot|#x27);/g, (e) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" })[e]);
/** 画出来以后人看到什么：字、能点开的网址、几张图、能点的文件（写着的字、点它带着的路径）。写不出来会抛 */
function seen(text, gives = null) {
  const html = renderToStaticMarkup(h(MarkdownDelegateProvider, gives, h(MarkdownText, { text, labels: { code: { copyLabel: '', copiedLabel: '' }, footnotes: '' } })));
  return {
    files: [...html.matchAll(/<button[^>]* title="([^"]*)"[^>]*>(.*?)<\/button>/gs)].map((m) => [decoded(m[2].replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]*>/g, '')), decoded(m[1])]),
    text: decoded(html.replace(/<svg.*?<\/svg>/gs, '').replace(/<\/(?:p|li|h\d|tr|pre)>/g, '\n').replace(/<\/t[dh]>/g, ' ').replace(/<[^>]*>/g, '')).replaceAll('\uFEFF', '').replace(/\s*\n\s*/g, '\n').trim(),
    links: [...html.matchAll(/<a [^>]*?href="([^"]*)"/g)].map((m) => decodeURI(decoded(m[1]))),
    pictures: [...html.matchAll(/<img /g)].length,
    html,
  };
}
const drawn = (text) => seen(answerText(text));
const PIC = '![三号泵](https://o.test/a.png)';

console.log('一、金额和公式');
test('美元金额照字面写，不当公式：一句话里、表格里、自己写过反斜杠的', () => {
  for (const text of ['单价 $12.5，运费 $3.2，合计 $15.7。', '价格 $5 to $30', '- 甲 $5\n- 乙 $6 到 $7']) {
    assert.match(seen(text).text, /〔公式〕/, '不改就会画坏，这条才有意义');
    assert.equal(drawn(text).text, text.replace(/^- /gm, ''));
  }
  assert.equal(drawn('| 款 | 价 |\n|---|---|\n| 甲 $1 | $5 |\n| 乙 | $6 |').text, '款 价 \n甲 $1 $5 \n乙 $6'.replace(/ \n/g, '\n'));
  assert.equal(drawn('写成 \\$5 和 \\$6 的').text, '写成 $5 和 $6 的');
  assert.equal(drawn('路径 \\\\$5 到 \\\\$6').text, '路径 \\$5 到 \\$6');
});
test('真的公式还是公式', () => {
  for (const text of ['算法 $$x^2$$ 完', '算法 \\(a+b\\) 完', '算法\n\n\\[\na+b\n\\]\n\n完']) assert.match(drawn(text).text, /^算法\s*〔公式〕\s*完$/, text);
});
test('网址里的 $ 是网址的一部分', () => {
  assert.deepEqual(drawn('看 http://h.test/?a=$1&b=$2 花了 $5 和 $6').links, ['http://h.test/?a=$1&b=$2']);
  const one = drawn('看[清单 $5](http://h.test/$1 "题 $2")和 $6');
  assert.deepEqual([one.text, one.links], ['看清单 $5和 $6', ['http://h.test/$1']]);
});

console.log('二、图和网址');
test('图写成一句说明，外面套着链接的链接还在', () => {
  for (const text of [PIC, `[${PIC}](https://o.test/b)`, '![三号泵][p]\n\n[p]: https://o.test/a.png', '![三号泵][]\n\n[三号泵]: https://o.test/a.png', `单价 $5 和 $6 ${PIC}`]) {
    assert.equal(seen(text).pictures, 1, '不改就画成图：' + text);
    const mine = drawn(text);
    assert.deepEqual([mine.pictures, mine.text.includes('（图：三号泵）')], [0, true], text);
  }
  assert.deepEqual(drawn(`[${PIC}](https://o.test/b)`).links, ['https://o.test/b']);
  assert.equal(drawn('![](https://o.test/a.png)').text, '（图）');
  assert.equal(drawn('![\\*图\\* 花了 \\$5 和 \\$6 | *b*](https://o.test/a.png) 后').text, '（图：*图* 花了 $5 和 $6 | b） 后', '说明里只有字，不再当写法');
});
test('代码里的字一个不动', () => {
  for (const text of [`写成 \`${PIC}\` 和 \`$5\` 就行`, `例子：\n\n\`\`\`md\n${PIC}\necho "$HOME $PATH"\n\`\`\`\n完`, '`https://o.test/a，b` 里头的不算']) assert.equal(answerText(text), text);
});
test('光写着的网址只到它自己为止，后面的标点和字不算进去', () => {
  assert.deepEqual(seen('见 https://o.test/a，然后停机').links, ['https://o.test/a，然后停机'], '不改就把后面的字也算进网址');
  for (const [text, links, words = text] of [
    ['见 https://o.test/a，然后停机。', ['https://o.test/a']], ['（https://o.test/a/b.html?x=1&y=2）和 www.o.test。', ['https://o.test/a/b.html?x=1&y=2', 'http://www.o.test']],
    ['(见 https://o.test/a)，花了 $5 和 $6', ['https://o.test/a']], ['https://o.test/$1，花了$5和$6', ['https://o.test/$1']], ['https://o.test/数据/甲.csv 在这', ['https://o.test/数据/甲.csv']],
    ['| 单 |\n|---|\n| https://o.test/a<br>https://o.test/b |', ['https://o.test/a', 'https://o.test/b'], '单\nhttps://o.test/a<br>https://o.test/b'],
    ['<https://o.test/a，b>', ['https://o.test/a，b'], 'https://o.test/a，b'], ['[单，子](https://o.test/a，b)', ['https://o.test/a，b'], '单，子'],
  ]) assert.deepEqual([drawn(text).links, drawn(text).text], [links, words], text);
});

console.log('三、别的写法');
test('没有人引用的说明行照样看得到，有人引用的照样是链接', () => {
  assert.equal(seen('[说明]: 明天停机\n\n正文').text, '正文', '不改就整行不见');
  assert.equal(drawn('[说明]: 明天停机\n\n正文').text, '[说明]: 明天停机\n正文');
  const cited = drawn('见 [1]\n\n[1]: https://o.test/a');
  assert.deepEqual([cited.text, cited.links], ['见 1', ['https://o.test/a']]);
  assert.match(drawn('注[^1]\n\n[^1]: 花了 $5 和 $6\n\n[^2]: 没人引').text, /^注1\n\[\^2\]: 没人引\n花了 \$5 和 \$6/);
  assert.equal(drawn('见 [1]\n\n[1]: https://o.test/a\n\n[^1]: 同名的注没人引').text, '见 1\n[^1]: 同名的注没人引');
});
test('只剩一行的：开头那个符号不当标题、列表、引用；行内的写法照认', () => {
  for (const [text, words] of [['## 标题 一段 $5 和 $6', '标题 一段 $5 和 $6'], ['- a $5 - b $6', '- a $5 - b $6'], ['>95% 都好', '>95% 都好'], ['1. 做完了 2. 没做完', '1. 做完了 2. 没做完'], ['**「重点」** 说完', '「重点」 说完'], ['`code` 开头', 'code 开头']]) {
    const mine = drawn(text);
    assert.deepEqual([mine.text, /<(?:h\d|ul|ol|blockquote)/.test(mine.html)], [words, false], text);
  }
  assert.match(drawn('## 标题\n正文').html, /<h2/, '有换行的照样是标题');
});
test('粗体从标点开始、前面紧挨着中文的，照样是粗体，星号不露出来', () => {
  const strong = ({ html }) => [...html.matchAll(/<strong[^>]*>(.*?)<\/strong>/g)].map((m) => decoded(m[1].replace(/<[^>]*>/g, '')));
  for (const [text, words, bold] of [
    ['先看**「全景」**再看清单', '先看「全景」再看清单', ['「全景」']], ['照**《规程》**办', '照《规程》办', ['《规程》']], ['单子**（三号仓）**核过了', '单子（三号仓）核过了', ['（三号仓）']],
    ['他说**“先停”**两个字', '他说“先停”两个字', ['“先停”']], ['先看**「全景」**和**「会话」**两页', '先看「全景」和「会话」两页', ['「全景」', '「会话」']],
    ['写进**`a.csv`**里了', '写进a.csv里了', ['a.csv']], ['一共**（12 件）**，花了 $5 和 $6', '一共（12 件），花了 $5 和 $6', ['（12 件）']],
    ['- 先看**「全景」**\n- 再看清单', '先看「全景」\n再看清单', ['「全景」']], ['| 页 | 在哪 |\n|---|---|\n| 甲 | 见**「全景」**一节 |', '页 在哪\n甲 见「全景」一节', ['「全景」']],
    ['### 先看**「全景」**\n正文', '先看「全景」\n正文', ['「全景」']],
  ]) {
    assert.match(seen(text).text, /\*\*/, '不改就露着星号：' + text);
    const mine = drawn(text);
    assert.deepEqual([mine.text, strong(mine)], [words, bold], text);
  }
  assert.deepEqual(strong(drawn('先看***「全景」***再看清单')), ['「全景」'], '粗斜体也一样');
  assert.equal(answerText('把**重点**写上，先看**「全景」**那页'), '把**重点**写上，先看\uFEFF**「全景」**那页', '只垫认不出的那一处');
  for (const text of ['把**重点**「甲」写上', '把***重点***写上', '看 **「全景」** 一节', '3**（a）', 'a**"b"**c', '先看*「全景」*再看清单', '写成 `照**「甲」**办` 就行', '例子：\n\n```\n照**「甲」**办\n```']) assert.equal(answerText(text), text, '本来就认得的、该照字面写的，不动');
});
test('网页写法照字面写，不当网页画', () => {
  const mine = drawn('<details>\n<summary>点开</summary>\n\n正文 $5 和 $6 <img src="https://o.test/i.png">\n\n</details>');
  assert.deepEqual([mine.pictures, mine.html.includes('<details'), mine.text.includes('<summary>点开</summary>'), mine.text.includes('正文 $5 和 $6')], [0, false, true, true]);
});

console.log('四、能看文件的会话');
const S = String.raw, opens = (text, how = { files: true }) => seen(answerText(text, how), { openFile() {} });
test('写着的文件点得开，看到的字一个不变；不能看文件的会话照旧', () => {
  for (const [text, files, words = text] of [
    ['图：交付/振动趋势.png，说完', [['交付/振动趋势.png', '交付/振动趋势.png']]],
    ['先看**交付/a.md**再说', [['交付/a.md', '交付/a.md']], '先看交付/a.md再说'], ['先看*交付/a.md*再说', [['交付/a.md', '交付/a.md']], '先看交付/a.md再说'], ['照**《规程.pdf》**办', [['规程.pdf', '规程.pdf']], '照《规程.pdf》办'],
    ['| 甲 | 乙 |\n|---|---|\n| 停机报告.md | 2 页 |', [['停机报告.md', '停机报告.md']], '甲 乙\n停机报告.md 2 页'],
    [S`看 D:\合成\旧的\b.md:3 一下`, [[S`D:\合成\旧的\b.md:3`, S`D:\合成\旧的\b.md`]]], ['名字怪的 交付/100%#1.md', [['交付/100%#1.md', '交付/100%#1.md']]], ['存成 交付/_草稿/a_b_c.md 了', [['交付/_草稿/a_b_c.md', '交付/_草稿/a_b_c.md']]],
    ['注意!docs/a.md', [['docs/a.md', 'docs/a.md']]], ['花了 $5 和 $6，见 docs/a.md', [['docs/a.md', 'docs/a.md']]], ['先看 docs/a.md，再看 https://o.test/b.md，最后 docs/c.py:7', [['docs/a.md', 'docs/a.md'], ['docs/c.py:7', 'docs/c.py']]],
  ]) {
    const mine = opens(text), old = drawn(text);
    assert.deepEqual([mine.files, mine.text.replaceAll('\u2060', ''), mine.links, mine.pictures], [files, words, old.links, 0], text);
    assert.deepEqual([old.files, old.text], [[], words], text);
  }
  assert.match(opens('先看**交付/a.md**再说').html, /<strong[^>]*>.*<button/s, '粗体还是粗体');
  assert.equal(opens('先看**交付/a.md**再说').text.includes('*'), false);
  assert.deepEqual([drawn(S`看 D:\合成\_旧\b.md`).text, opens(S`看 D:\合成\_旧\b.md`).files], [S`看 D:\合成_旧\b.md`, [[S`D:\合成\_旧\b.md`, S`D:\合成\_旧\b.md`]]], '标点前面的反斜杠：平常当写法吃掉，写着文件的一个不少');
});
test('写成链接的照旧，里头不再套；代码块、命令、网址里的不动', () => {
  assert.deepEqual(opens('[报告 docs/b.md](交付/a.md:12)').files, [['报告 docs/b.md', '交付/a.md']]);
  assert.deepEqual([opens('[看 docs/b.md](https://o.test/a)').files, opens('[看 docs/b.md](https://o.test/a)').links], [[], ['https://o.test/a']]);
  for (const text of ['跑 `python3 docs/a.py` 就行', '例子：\n\n```\ndocs/a.md\n```\n完', '见 https://o.test/docs/a.md 。', '写了 3 个 .md']) assert.deepEqual([opens(text).files, answerText(text, { files: true })], [[], answerText(text)], text);
});
test('贴着的它那台上的图，点得开；站外的、套在链接里的还是一句话', () => {
  assert.deepEqual(opens('结果 ![三天的 *趋势*](交付/振动趋势.png "题") 如上').files, [['图：三天的 趋势', '交付/振动趋势.png']]);
  assert.deepEqual(opens(S`![](<D:\合成\图 1.png>)`).files, [['图', S`D:\合成\图 1.png`]]);
  for (const text of [PIC, '![三号泵](data:image/png;base64,AAAA)', `[![三号泵](交付/a.png)](https://o.test/b)`, '![三号泵][p]\n\n[p]: https://o.test/a.png']) {
    const mine = opens(text);
    assert.deepEqual([mine.files, mine.pictures, mine.text], [[], 0, '（图：三号泵）'], text);
  }
  assert.equal(drawn('![三天的](交付/振动趋势.png)').text, '（图：三天的）', '不能看文件的会话，还是一句话');
});
test('看一整份 md：只有一行的标题还是标题，旁边的图留着，别的图写成一句', () => {
  const whole = (text) => answerText(text, { picture: (said) => said.endsWith('.png') && !said.includes(':') });
  assert.match(seen(whole('# 停机报告')).html, /<h1/);
  assert.equal(whole('\uFEFF# 停机报告'), '# 停机报告');
  assert.equal(whole('![趋势](趋势.png) ![站外的](https://o.test/a.png)'), '![趋势](趋势.png) （图：站外的）');
  assert.equal(whole('花了 $5 和 $6，见 docs/a.md'), '花了 \\$5 和 \\$6，见 docs/a.md', '里头光写着的名字不认：照它自己写的看');
});

console.log(`\nseat-conversation-text-unit: ${passed} 过 / ${failed} 败`);
if (failed) process.exit(1);
