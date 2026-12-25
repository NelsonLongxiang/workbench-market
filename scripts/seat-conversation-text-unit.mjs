/**
 * 会话里智能体写的正文画成什么（web/src/cordis-shell/seat-conversation/answer-text.ts）：金额不变成公式，图写成一句说明，
 * 光写着的网址只到它自己为止，没人引用的说明照样看得到，只剩一行的不当标题。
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
/** 画出来以后人看到什么：字、能点开的网址、几张图。写不出来会抛 */
function seen(text) {
  const html = renderToStaticMarkup(h(MarkdownDelegateProvider, null, h(MarkdownText, { text, labels: { code: { copyLabel: '', copiedLabel: '' }, footnotes: '' } })));
  return {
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
test('网页写法照字面写，不当网页画', () => {
  const mine = drawn('<details>\n<summary>点开</summary>\n\n正文 $5 和 $6 <img src="https://o.test/i.png">\n\n</details>');
  assert.deepEqual([mine.pictures, mine.html.includes('<details'), mine.text.includes('<summary>点开</summary>'), mine.text.includes('正文 $5 和 $6')], [0, false, true, true]);
});

console.log(`\nseat-conversation-text-unit: ${passed} 过 / ${failed} 败`);
if (failed) process.exit(1);
