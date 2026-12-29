/**
 * 看会话里写着的文件：哪些字写的是文件、路径怎么接（web/src/file-words.ts），取回来的字节怎么变成字、怎么分页、网页怎么关在框里（web/src/file-view.ts），
 * 问那台、取、断了、没给怎么说，交给官方预览的那几样读法（web/src/session-file.ts）。
 * 接口和钟都是假的，文件名和话是现编的。
 *   node scripts/file-view-unit.mjs
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { asUtf8, boxed, linesOf, pagesOf, PREVIEW_SANDBOX, spread, textPage, wantsOf, wordsOf } from '../web/src/file-view.ts';
import { besideFile, elsewhere, fileIn, filesIn, fullerIn, mayNameFiles, pictureFile, splitPath } from '../web/src/file-words.ts';
import { atMost, fetchFile, lookAt, MOST, openFile, refusalOf } from '../web/src/session-file.ts';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + String(e?.message ?? e).split('\n').slice(0, 14).join('\n    ')); }
}
const S = String.raw, NUL = String.fromCharCode(0);
const spot = (f) => f && f.path + (f.line ? `@${f.line}` : ''), bytes = (words) => new TextEncoder().encode(words);
/** 一张对照表：左边是写着的，右边是认出来的 */
const each = (run, rows) => assert.deepEqual(rows.map(([words]) => [words, run(words)]), rows);

console.log('一、哪些字写的是文件');
await test('整个是一个文件的：反引号里、链接上写着的。命令、网址、通配的、省略号代替的都不是', () => {
  each((w) => spot(fileIn(w)), [
    ['交付/停机报告.md', '交付/停机报告.md'], [' 报告.md ', '报告.md'], [S`C:\合成\a.md`, S`C:\合成\a.md`], ['D:/合成/a.md', 'D:/合成/a.md'], [S`\\合成机\共享\表.xlsx`, S`\\合成机\共享\表.xlsx`], ['~/合成/a.pdf', '~/合成/a.pdf'], ['/合成/a.PDF', '/合成/a.PDF'],
    ['/合成/a.py:12', '/合成/a.py@12'], ['src/a.ts:18:5', 'src/a.ts@18'], ['src/a.ts:24-30', 'src/a.ts@24'], ['a.md#L24-L30', 'a.md@24'], ['a.md#L7C2-L9C1', 'a.md@7'], [S`C:\合成\a.py:3`, S`C:\合成\a.py@3`], ['a.md:0', 'a.md'],
    ['/合成/月报 12 月.md', '/合成/月报 12 月.md'], [S`D:\合成 资料\月报 12.xlsx`, S`D:\合成 资料\月报 12.xlsx`],
    ['index.ts', null], ['python3 scripts/a.py', null], ['cat a.md', null], ['/bin/cat /合成/a.md', null], ['/合成/a b.md /合成/c.md', null], ['~/a b.py', null], ['交付/2026 年.xlsx', null],
    ['https://docs.synthetic.invalid/a.md', null], ['//docs.synthetic.invalid/a.md', null], ['docs.synthetic.com/a.md', null], ['www.synthetic.invalid/a.md', null], ['/index.html', null],
    ['*.md', null], ['<名字>.md', null], ['{日期}.md', null], ['$HOME/a.md', null], ['…/a.md', null], ['.../a.md', null], ['a|b.md', null], ['"a.md"', null], ['a=b.md', null], ['a.md](b', null],
    ['main:docs/a.md', null], ['a.md、b.md', null], ['a.md -> b.md', null], ['a.md b.md', null], ['@scope/a.md', null], ['-a.md', null],
    ['a.mdx', null], ['.md', null], ['交付/.md', null], ['交付/没后缀', null], ['', null], ['   ', null], ['a\nb.md', null], [`a${NUL}.md`, null], ['甲'.repeat(1_000) + '.md', null],
  ]);
});
await test('一段话里写着的：带路径的、光一个名字的、中文名字，各从哪开始、到哪完', () => {
  each((w) => filesIn(w).map(spot), [
    ['图：交付/振动趋势.png，数在 交付/读数.csv、交付/读数.xlsx 里', ['交付/振动趋势.png', '交付/读数.csv', '交付/读数.xlsx']], ['，方案在 交付/方案.docx', ['交付/方案.docx']], ['合同/订单.xlsx', ['合同/订单.xlsx']], ['在途/清单.md 里有', ['在途/清单.md']], ['存成 交付/2026/报告.md 了', ['交付/2026/报告.md']], ['交付/scripts/trend.py:12', ['交付/scripts/trend.py@12']], ['（见 交付/甲/_乙/丙.xlsx）', ['交付/甲/_乙/丙.xlsx']], ['交付/振动.png（柱状图）', ['交付/振动.png']],
    ['都放在交付/图.png', ['交付/图.png']], ['都放在交付/2026/图.png', ['交付/2026/图.png']], ['放在2026/图.png', ['2026/图.png']], ['写进已核对的表.xlsx', ['已核对的表.xlsx']], ['导出到交付/表.csv 了', ['交付/表.csv']], ['已写进对账表.xlsx。', ['对账表.xlsx']], ['三样：都放在对账表.xlsx', ['对账表.xlsx']], ['写进README.md', ['README.md']], ['详见规程.pdf', ['规程.pdf']], ['（见附件：清单.xlsx）', ['清单.xlsx']],
    ['放在/合成/a.md', ['/合成/a.md']], ['见/Users/x/a.md', ['/Users/x/a.md']], ['见docs/a.md', ['docs/a.md']], ['改了.synthetic/a/b.md', ['.synthetic/a/b.md']], ['对比~/合成/a.md', ['~/合成/a.md']], [S`存到D:\合成\a.md`, [S`D:\合成\a.md`]], [S`C:\合成\巡检\停机报告.md 里`, [S`C:\合成\巡检\停机报告.md`]], [S`\\合成机\共享\月报.xlsx`, [S`\\合成机\共享\月报.xlsx`]], ['~/合成/规程.pdf', ['~/合成/规程.pdf']], ['./a.md 和 ../b/c.csv', ['./a.md', '../b/c.csv']],
    ['写在 交付/表.csv:12', ['交付/表.csv@12']], ['src/index.ts:24:5 那里', ['src/index.ts@24']], ['src/index.ts:24-30', ['src/index.ts@24']], ['docs/a.md#L24-L30', ['docs/a.md@24']],
    ['看 report_v2.pdf', ['report_v2.pdf']], ['pump-三号泵.xlsx 是新的', ['pump-三号泵.xlsx']], ['《三号泵停机规程.docx》和「交付/停机报告.md」', ['三号泵停机规程.docx', '交付/停机报告.md']],
  ]);
});
await test('拿不准的不画成能点的：不知道从哪开始的中文名、名字的后半截、网址、邮箱、命令里的变量、不是后缀的', () => {
  each((w) => filesIn(w).map(spot), [
    ['存在问题的清单.md', []], ['我写好了停机报告.md', []], ['对账表2026-12.xlsx 收好了', []], ['清单v2.xlsx', []], ['先看交付/2026/报告.md', []], ['三号泵的报告在交付/2026/报告.md', []], ['下一步：先看对账表.xlsx', []], ['在v2/报告.md', []], ['把资料v2/报告.md 发来', []], ['读数.csv、报告.md', ['报告.md']],
    ['https://docs.synthetic.invalid/rule/3.pdf', []], ['见 https://docs.synthetic.invalid/a.md 。', []], ['www.synthetic.com/a.html', []], ['docs.synthetic.com/a/b.pdf', []], ['pump@synthetic.invalid/a.md', []], ['main:docs/a.md', []],
    ['a.md.bak', []], ['a.mdx', []], ['a/b.md/c', []], ['node.js 和 index.ts', []], ['*.md 都行', []], ['<名字>.md', []], ['$HOME/a.md', []], ['${dir}/x/a.md', []], ['…/x/a.md', []], ['.../a.md', []], ['**/x/a.md', []], ['没写文件', []],
  ]);
});
await test('从哪到哪照原样写着的数，换回去一个字不差；照 Markdown 写法多出来的反斜杠不算名字，Windows 的路径不动', () => {
  const words = S`先看 交付/振动\_趋势.png，再看 D:\合成\_旧\b.md:3，和 pump\_3.md。`, found = filesIn(words);
  assert.deepEqual(found.map((f) => [words.slice(f.from, f.to), f.said, f.path, f.line]), [[S`交付/振动\_趋势.png`, '交付/振动_趋势.png', '交付/振动_趋势.png', undefined], [S`D:\合成\_旧\b.md:3`, S`D:\合成\_旧\b.md:3`, S`D:\合成\_旧\b.md`, 3], [S`pump\_3.md`, 'pump_3.md', 'pump_3.md', undefined]]);
});
await test('表里自成一格的、一处粗体整个是名字的：中文名字也认；一格里还有别的话的照平常认', () => {
  each((w) => filesIn(w, true).map(spot), [['三号泵停机报告.md', ['三号泵停机报告.md']], [' 对账表2026-12.xlsx ', ['对账表2026-12.xlsx']], ['见 停机报告.md，别改', []], ['停机报告.md、读数.csv', ['读数.csv']], ['python3 a.md', ['a.md']]]);
  assert.deepEqual(filesIn('三号泵停机报告.md'), []);
});
await test('很长、很别扭的字，也不卡住页面', () => {
  const long = (s) => s.repeat(Math.ceil(200_000 / s.length)), begun = performance.now();
  for (const words of ['a/', '交付/', '/a', 'a.', '「', '放在', '放在/', '、甲', S`C:\ `.trim(), ' 甲/乙', '交付/图.png，', '../', '三号泵停机检查。'].map((s) => long(s) + '图.md')) filesIn(words);
  assert.ok(performance.now() - begun < 3_000, `${Math.round(performance.now() - begun)} 毫秒`);
  assert.deepEqual([mayNameFiles('三号泵停机'), mayNameFiles('a.mdx'), mayNameFiles('A.MD')], [false, false, true]);
});
await test('光写着名字的：同一段话里别处写过它的路径，按那一处找；写过两处不一样的，还按名字', () => {
  assert.equal(fullerIn('报告在 交付/报告.md。先看 报告.md', '报告.md'), '交付/报告.md');
  assert.equal(fullerIn('交付/报告.md、旧版/报告.md', '报告.md'), '报告.md'); assert.equal(fullerIn('交付/报告.md 两处都写 交付/报告.md', '报告.md'), '交付/报告.md');
  assert.equal(fullerIn('交付/报告.md', 'b/报告.md'), 'b/报告.md'); assert.equal(fullerIn('没写路径', '报告.md'), '报告.md'); assert.equal(fullerIn('交付/新报告.md', '报告.md'), '报告.md');
});
await test('名字和文件夹分开；写在一份文件里的相对路径，接在它的文件夹后面，走不出盘符和根', () => {
  each((p) => Object.values(splitPath(p)), [['交付/a.md', ['a.md', '交付']], ['a.md', ['a.md', '']], ['/a.md', ['a.md', '/']], [S`C:\a.md`, ['a.md', S`C:\ `.trim()]], [S`C:\合成\a.md`, ['a.md', S`C:\合成`]], ['交付/', ['交付/', '交付']]]);
  const beside = (rows) => assert.deepEqual(rows.map(([base, path]) => [base, path, besideFile(base, path)]), rows);
  beside([['/合成/交付/a.md', '图.png', '/合成/交付/图.png'], ['/合成/交付/a.md', './图/../b.png', '/合成/交付/b.png'], ['/合成/交付/a.md', '../../../../b.md', '/b.md'], ['/合成/a.md', '/别处/b.md', '/别处/b.md'], ['/合成/a.md', '~/b.md', '~/b.md'],
    [S`C:\合成\交付\a.md`, '图/b.png', S`C:\合成\交付\图\b.png`], [S`C:\合成\交付\a.md`, S`..\b.png`, S`C:\合成\b.png`], [S`C:\合成\a.md`, '../../../b.png', S`C:\b.png`], [S`\\合成机\共享\交付\a.md`, '../../../b.png', S`\\合成机\共享\b.png`], ['交付/a.md', 'b.png', '交付/b.png'], ['a.md', S`c\d.png`, S`c\d.png`]]);
});
await test('md 里的图写的是哪个文件：编过码的、file:// 的认得出；站外的不算', () => {
  const of = (to, base = '/合成/a.md') => pictureFile(base, to);
  assert.deepEqual([of('图.png'), of('%E5%9B%BE%201.png'), of('图.png?raw=1#x'), of('100%.png'), of('file:///合成/b.png'), of('file://localhost/合成/b.png'), of('file:///D:/合成/b.png')], ['/合成/图.png', '/合成/图 1.png', '/合成/图.png', '/合成/100%.png', '/合成/b.png', '/合成/b.png', 'D:/合成/b.png']);
  assert.deepEqual([of('https://img.synthetic.invalid/a.png'), of('//img.synthetic.invalid/a.png'), of('data:image/png;base64,AA'), of('  '), of('a%00.png'), of('#x')], [null, null, null, null, null, null]);
  assert.equal(of(S`D:\合成\b.png`, S`D:\合成\a.md`), S`D:\合成\b.png`);
});
await test('明摆着不在那个文件夹里的才算在外面；说不准的不算', () => {
  each(([p, folder]) => elsewhere(p, folder), [[['/别处/a.md', '/合成/巡检'], true], [['/合成/巡检2/a.md', '/合成/巡检'], true], [['/合成/巡检/a.md', '/合成/巡检/'], false], [['交付/a.md', '/合成/巡检'], false], [['~/a.md', '/合成/巡检'], false], [['/别处/a.md', undefined], false],
    [[S`d:\合成\巡检\a.md`, S`D:\合成\巡检`], false], [['D:/合成/巡检/a.md', S`D:\合成\巡检`], false], [[S`E:\a.md`, S`D:\合成\巡检`], true], [['/合成/A/a.md', '/合成/a'], true]]);
});

console.log('二、字节变成字，网页关在框里');
const gb = Uint8Array.from([0xd5, 0xf1, 0xb6, 0xaf, 0x2c, 0x34, 0x2e, 0x33, 0x0a]), utf16 = (words, little) => { const out = new Uint8Array(2 + words.length * 2); out.set(little ? [0xff, 0xfe] : [0xfe, 0xff]); [...words].forEach((c, i) => { const n = c.charCodeAt(0); out.set(little ? [n & 255, n >> 8] : [n >> 8, n & 255], 2 + i * 2); }); return out; };
await test('UTF-8、国标码、UTF-16 都认得出；坏了一两处的 UTF-8 还是 UTF-8；夹着空字节的不是字', () => {
  assert.equal(wordsOf(gb), '振动,4.3\n'); assert.equal(wordsOf(bytes('振动,4.3')), '振动,4.3'); assert.equal(wordsOf(bytes('\uFEFF振动')), '振动', '开头的记号不留在字里');
  assert.equal(wordsOf(utf16('振动', true)), '振动'); assert.equal(wordsOf(utf16('振动', false)), '振动'); assert.equal(wordsOf(new Uint8Array(0)), '');
  const hurt = bytes('三号泵的振动值连续三天在涨，先停机检查。'); hurt[1] = 0xff; assert.match(wordsOf(hurt), /号泵的振动值连续三天在涨/); assert.equal(wordsOf(bytes(`a${NUL}b`)), null);
  assert.equal(wordsOf(Uint8Array.from(Buffer.from('uanTpsnMw/vCvKO6us+zybv6teehorrPs8nW4bPQoaK6z7PJzuW98KO7uLa/7sj9yq7M7KGj', 'base64'))), '供应商名录：合成机电、合成轴承、合成五金；付款三十天。', '一整句国标码：碰巧像 UTF-8 的那几个字不算数');
  assert.equal(new TextDecoder().decode(asUtf8('读数.CSV', gb)), '振动,4.3\n'); assert.equal(new TextDecoder().decode(asUtf8('a.html', gb)), '振动,4.3\n'); assert.equal(asUtf8('a.xlsx', gb), gb, '不是字的原样给'); assert.equal(new TextDecoder().decode(asUtf8('a.css', bytes('b{}'))), 'b{}');
  const binary = Uint8Array.from([1, 0, 2]); assert.equal(asUtf8('a.csv', binary), binary);
});
await test('一页一页给：最多几行、多大；一行就超过的也给；接起来一个字不少', () => {
  assert.deepEqual([linesOf('a\r\nb\rc\n'), linesOf(''), linesOf('\n'), linesOf('a\n\n')], [['a', 'b', 'c'], [], [''], ['a', '']]);
  const lines = linesOf(Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 行`).join('\n')); const five = { lines: 5, bytes: 1e6 }; assert.deepEqual(textPage(lines, 1, five), { text: lines.slice(0, 5).join('\n'), lines: 5, eof: false }); assert.deepEqual(textPage(lines, 11, five), { text: '第 11 行\n第 12 行', lines: 2, eof: true });
  assert.deepEqual([textPage([], 1), textPage(lines, 99)], [{ text: '', lines: 0, eof: true }, { text: '', lines: 0, eof: true }]);
  const wide = ['短', '长'.repeat(50), '短'], small = { lines: 9, bytes: 20 }; assert.deepEqual([textPage(wide, 1, small).lines, textPage(wide, 2, small).lines, textPage(wide, 3, small).eof], [1, 1, true]);
  const all = []; for (let at = 1; ;) { const p = textPage(lines, at, { lines: 5, bytes: 40 }); all.push(...p.text.split('\n')); at += p.lines; if (p.eof) break; assert.ok(p.lines > 0); } assert.deepEqual(all, lines);
  const many = Array(30_000).fill('a').join('\n'), first = (name, words) => { const { text: _, ...rest } = pagesOf(name, words).from(1); return rest; };
  assert.deepEqual([first('a.log', many), first('a.md', many), first('a.MARKDOWN', '# a')], [{ lines: 2_000, eof: false }, { lines: 20_000, eof: false }, { lines: 1, eof: true }], 'md 没给完以前里头的链接不活，一页多给');
  assert.deepEqual([first('a.log', Array(40).fill('a'.repeat(20_000)).join('\n')).lines, first('a.md', Array(40).fill('a'.repeat(20_000)).join('\n')).lines], [26, 40], '代码、纯文字一页最多半兆');
});
await test('太长的一行只摆前面两万个字，写明还有多少；一个字不会被切成两半', () => {
  const page = (line) => textPage([line], 1).text;
  assert.equal(page('泵'.repeat(20_000)), '泵'.repeat(20_000)); assert.equal(page('泵'.repeat(20_001)), `${'泵'.repeat(20_000)}…（这一行还有 1 个字，没有摆出来）`); assert.equal(page('a'.repeat(1_465_780)).slice(20_000), '…（这一行还有 1,445,780 个字，没有摆出来）');
  assert.equal(page(`${'a'.repeat(19_999)}😀b`), `${'a'.repeat(19_999)}…（这一行还有 3 个字，没有摆出来）`);
});
await test('挤在一起没换行的 JSON 排开：和照规矩写的一样，值一个字都不改；不是这样的原样给', () => {
  const out = (words) => [...spread(words)].join('\n');
  for (const value of [{ 泵号: '三号', 读数: [4.1, -2e-7, true, null], 空的: {}, 也空: [], 里: { 层: [[1], [], [{ 深: '{"a":[1,2]}' }]] } }, [], {}, [[]], 'a', 7, null, { 'a"b\\': '他说："停机"，\\', 'c:,{}[]': ' 前后有空 ', '': '\t\n' }, [{ a: 1 }, { b: 2 }]]) {
    const right = JSON.stringify(value, null, 2); assert.equal(out(JSON.stringify(value)), right); assert.equal(out(right), right, '排好的再排一遍还是它'); assert.equal(out(` \n${JSON.stringify(value, null, '\t')}\r\n`), right);
  }
  assert.equal(out('{"单号":1234567890123456789,"比例":1.0,"大":1E400,"a":"\\u4e09"}'), '{\n  "单号": 1234567890123456789,\n  "比例": 1.0,\n  "大": 1E400,\n  "a": "\\u4e09"\n}', '先读成数再写回来的，这几样都会变');
  assert.equal(out('{"a":1}\n{"b":2}[3]'), '{\n  "a": 1\n}\n{\n  "b": 2\n}\n[\n  3\n]', '一份接一份写的'); assert.deepEqual([out('{"a":[1,'), out('}]'), out('"没写完'), out('"a\\'), out('tru e 1'), out('["a\nb"]')], ['{\n  "a": [\n    1,\n    ', '\n}\n]', '"没写完', '"a\\', 'tru e 1', '[\n  "a\nb"\n]'], '不成样子的也排得完，字都在');
  const packed = JSON.stringify(Array.from({ length: 3_000 }, (_, i) => ({ 序: i, 泵: '三号' }))), whole = pagesOf('读数.JSON', packed), seen = []; assert.equal(whole.loose, true);
  for (let at = 1, p; !p?.eof; at += p.lines) { p = whole.from(at); seen.push(...p.text.split('\n')); assert.ok(p.lines > 0 && p.lines <= 2_000); } assert.equal(seen.join('\n'), JSON.stringify(JSON.parse(packed), null, 2)); assert.equal(whole.from(1).text.split('\n')[1], '  {', '往回翻还是那几行');
  for (const [name, words] of [['a.json', JSON.stringify(JSON.parse(packed), null, 2)], ['a.jsonl', packed], ['a.json', '{"短":1}'], ['a.json', '']]) { const p = pagesOf(name, words); assert.equal(p.loose, false, name); if (words.length < 99) assert.equal(p.from(1).text, words); }
});
await test('再大、再怪的 JSON，头一页也很快：要到哪一行才排到哪一行', () => {
  const begun = performance.now();
  for (const words of ['[' + '{"a":"b"},'.repeat(2_000_000) + '1]', '['.repeat(20_000_000), '{"a":'.repeat(4_000_000), `"${'\\\\'.repeat(10_000_000)}`, `{"图":"${'A'.repeat(20_000_000)}"}`, ' '.repeat(20_000_000) + '1', '1,'.repeat(10_000_000)]) { const p = pagesOf('a.json', words); assert.equal(p.loose, true); assert.ok(p.from(1).text.length < 1_000_000); }
  assert.ok(performance.now() - begun < 4_000, `${Math.round(performance.now() - begun)} 毫秒`);
});
await test('网页关在框里：两层都写着放开 https/http 的规矩，沙盒不含 allow-same-origin 与顶层跳转；链接拦截脚本插在页面脚本前面', () => {
  const evil = '<!doctype html><meta charset="utf-8"><script>1</script><p title="&quot;">"></iframe><script>parent.x=1</script>&amp;', page = boxed(evil, { token: 'tok-1', protocol: 'https:' }), at = page.indexOf('srcdoc="') + 8, end = page.indexOf('"', at);
  const inner = page.slice(at, end).replaceAll('&quot;', '"').replaceAll('&amp;', '&'), rule = (html) => /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.equal(page.slice(end), '"></iframe>');
  assert.match(page.slice(0, at), new RegExp(`<iframe sandbox="${PREVIEW_SANDBOX}" referrerpolicy="no-referrer" srcdoc="$`));
  assert.equal((page.match(/<iframe /g) ?? []).length, 1);
  assert.ok(!PREVIEW_SANDBOX.includes('allow-same-origin'), '绝不能带 allow-same-origin');
  assert.ok(!PREVIEW_SANDBOX.includes('allow-top-navigation'), '绝不能带顶层跳转');
  for (const tok of ['allow-scripts', 'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-forms', 'allow-modals', 'allow-downloads']) {
    assert.ok(PREVIEW_SANDBOX.includes(tok), `沙盒应含 ${tok}`);
  }
  assert.ok(inner.indexOf(rule(inner)[0]) < inner.indexOf('<script>1'), 'CSP 须写在页面脚本之前');
  assert.ok(inner.indexOf('wm-preview-file') > inner.indexOf(rule(inner)[0]) && inner.indexOf('wm-preview-file') < inner.indexOf('<script>1'), '链接拦截脚本须在 CSP 之后、页面脚本之前');
  assert.equal(rule(page)[1], rule(inner)[1]); assert.ok(page.indexOf(rule(page)[0]) < page.indexOf('<iframe'));
  const rules = Object.fromEntries(rule(inner)[1].split('; ').map((r) => [r.split(' ')[0], r.split(' ').slice(1).join(' ')]));
  for (const what of ['script-src', 'style-src', 'img-src', 'font-src', 'media-src', 'connect-src', 'frame-src', 'form-action']) {
    assert.ok(rules[what].includes('https:') && rules[what].includes('http:'), `${what} 须放开 https: 与 http:`);
  }
  for (const what of ['default-src', 'worker-src', 'object-src', 'base-uri']) assert.equal(rules[what], "'none'", what);
  assert.equal(rules.webrtc, "'block'");
  assert.match(boxed('<p>没写开头的'), /srcdoc="&lt;|srcdoc="<!doctype html><meta charset=&quot;utf-8&quot;><meta http-equiv=/);
});
await test('网页提示：检测 http:// 子资源与旁边未带进来的图；纯 https 资源与普通 http 链接不算混合内容', () => {
  assert.deepEqual(wantsOf('<img src="https://img.synthetic.invalid/a.png"><IMG src=\'图/a.png\'><img src=图/a.png><img src="data:image/png;base64,AA"><script src="//cdn.synthetic.invalid/x.js"></script><link rel="stylesheet" href="https://CSS.synthetic.invalid/a.css"><a href="http://link.synthetic.invalid/a">x</a>'),
    { http: false, pictures: 1 });
  assert.deepEqual(wantsOf('<img src="http://plain.synthetic.invalid/a.png">'), { http: true, pictures: 0 });
  assert.deepEqual(wantsOf('<style>@import "http://plain.synthetic.invalid/i.css";</style>'), { http: true, pictures: 0 });
  assert.deepEqual(wantsOf('<h1>都带着</h1><script>fetch("https://no.synthetic.invalid")</script>'), { http: false, pictures: 0 });
});

console.log('三、问那台、取、没给怎么说');
mock.timers.enable({ apis: ['setTimeout'] });
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const live = () => new AbortController().signal, FILE = { node: 'peer_a', session: 'dsh:1 2', path: '交付/a&b.md', at: 107 };
/** 市场那一头收到的，和怎么答：函数，或者 [状态, 内容]；'断' 是连不上。停了的请求照浏览器那样断开 */
let got = [], reply;
globalThis.fetch = (url, { signal }) => new Promise((ok, no) => {
  got.push(url); const quit = () => no(new DOMException('synthetic', 'AbortError')); if (signal.aborted) return quit(); signal.addEventListener('abort', quit);
  const how = typeof reply === 'function' ? reply(url, signal) : reply;
  if (how === '断') no(new TypeError('fetch failed')); else if (how instanceof Response) ok(how); else if (how) ok(Response.json(how[1] ?? null, { status: how[0] }));
});
const start = (how) => { got = []; reply = how; }, asked = () => got.map((url) => { const at = new URL(url, 'http://x'); return [at.pathname.split('/').at(-1), Object.fromEntries(at.searchParams)]; });
const found = (more) => [200, { ok: true, kind: 'file', path: '交付/a&b.md', folder: '/合成/巡检', bytes: 9, at: 1_000, type: 'text/markdown', full: '/合成/巡检/交付/a&b.md', version: 'v1', ...more }];
/** 一块一块来的一份；all 是说好多大 */
const sent = (parts, all = parts.reduce((n, p) => n + bytes(p).length, 0), more = {}) => new Response(new ReadableStream({ async pull(c) { const next = parts.shift(); if (next === undefined) return c.close(); if (next === '断') return c.error(new TypeError('terminated')); if (next === '等') return new Promise(() => {}); c.enqueue(typeof next === 'string' ? bytes(next) : next); } }), { headers: { ...(all === null ? {} : { 'content-length': String(all) }), ...more } });
await test('问在哪、多大：路径照它写的递，带着写在哪一条里；不知道的不带', async () => {
  start(found()); assert.deepEqual(await lookAt(FILE, live()), { ok: true, value: { full: '/合成/巡检/交付/a&b.md', bytes: 9, at: 1_000, version: 'v1' } });
  start(found({ full: undefined, at: undefined })); assert.deepEqual(await lookAt({ ...FILE, at: undefined }, live()), { ok: true, value: { full: '交付/a&b.md', bytes: 9, version: 'v1' } });
  assert.deepEqual(asked(), [['files', { node: 'peer_a', session: 'dsh:1 2', path: '交付/a&b.md' }]]); start(found()); await lookAt(FILE, live()); assert.equal(asked()[0][1].at, '107');
});
await test('不去取的：文件夹、别的东西、密钥、太大的', async () => {
  const text = async (more) => { start(found(more)); const r = await lookAt(FILE, live()); return [r.why.text, r.why.next]; };
  assert.deepEqual([await text({ kind: 'folder' }), await text({ kind: 'other' }), await text({ sealed: true }), await text({ bytes: MOST + 1 }), await text({ bytes: 52_428_800 }), await text({ bytes: undefined })],
    [['这是一个文件夹，这里只能看文件。', undefined], ['这不是一个文件，这里看不了。', undefined], ['密钥、密码这类文件，从网页上不给看。', undefined], ['这个文件 20 MB，这里最多看 20 MB 的。', undefined], ['这个文件 50 MB，这里最多看 20 MB 的。', undefined], ['这个文件太大，这里最多看 20 MB 的。', undefined]]);
  start(found({ bytes: MOST })); assert.equal((await lookAt(FILE, live())).ok, true);
});
await test('没给的，各写成一句，写着接下来能点什么；代号从没见过的也有一句', () => {
  const of = (status, code, more, said) => { const { text, next } = refusalOf(status, code === null ? null : { ok: false, code, ...more }, said); return [text, next]; };
  assert.deepEqual([of(409, 'session_files_refused'), of(403, 'outside', { needs: 'session.handed' }, true), of(403, 'outside', { needs: 'session.handed' }), of(403, 'outside', {}, true)],
    [['这台还没开通看文件，或者收回了。', 'files'], ['这个文件不在这个会话的文件夹里。它在回话里交给你的，点一下允许就能看。', 'handed'], ['这个文件不在这个会话的文件夹里，从这里不给看。', undefined], ['这个文件不在这个会话的文件夹里，从这里不给看。', undefined]]);
  assert.deepEqual([of(404, 'not-found'), of(504, 'machine-silent'), of(502, 'node-unavailable'), of(500, 'unreadable'), of(500, 'unreadable', { why: 'asks' }), of(0, null)].map(([, next]) => next), Array(6).fill('again'));
  assert.equal(of(500, 'unreadable', { why: 'asks' })[0], '那台 Mac 的屏幕上正在问能不能读这个文件夹。到那台 Mac 上点一下，再打开一次。'); assert.equal(of(413, 'too-large', { bytes: 52_428_800, most: 10_485_760 })[0], '这个文件 50 MB，这里最多看 10 MB 的。');
  assert.deepEqual(of(401, 'node_session_login_required'), ['登录过期了，重新登录后再看。', undefined]); assert.deepEqual(of(502, 'whatever'), ['现在打不开这个文件。', 'again']); assert.deepEqual(of(502, 'constructor'), ['现在打不开这个文件。', 'again'], '别的机器写来的代号，不当成对象自己带的名字'); assert.deepEqual(of(502, 'x', { error: '市场这边写的中文' }), ['市场这边写的中文', 'again']);
});
await test('取：一块一块收，写着取到多少；说好多大、来的不够，不当成整个', async () => {
  const told = [], take = async (how, more) => { start(() => how); const r = await fetchFile(FILE, live(), { tell: (n, all) => told.push([n, all]), ...more }); return r.ok ? new TextDecoder().decode(r.value.data) : r.why; };
  assert.equal(await take(sent(['三号', '泵'])), '三号泵'); assert.deepEqual(asked(), [['file', { node: 'peer_a', session: 'dsh:1 2', path: '交付/a&b.md', at: '107' }]]); assert.deepEqual(told.map(([n]) => n), [6, 9]);
  const CUT = { text: '没取全，线路断了一下。', next: 'again' };
  assert.deepEqual(await take(sent(['三号', '泵'], 9)), '三号泵'); assert.deepEqual(await take(sent(['三号'], 9)), CUT); assert.deepEqual(await take(sent(['三号', '断'], 9)), CUT); assert.equal(await take(sent(['三号'], 9, { 'content-encoding': 'gzip' })), '三号', '压过的，说的是压过以后多大'); assert.equal(await take(sent([], 0)), '');
  assert.equal(await take(sent(['abc'], null)), 'abc'); assert.equal((await take(sent(['abc'], 9), { most: 8 })).text, '这个文件 9 B，这里最多看 8 B 的。'); assert.equal((await take(sent(['abcde', 'fghij'], null), { most: 8 })).text, '这个文件 10 B，这里最多看 8 B 的。');
  assert.equal((await take([404, { ok: false, code: 'not-found' }])).next, 'again'); assert.equal((await take('断')).text, '连不上市场。');
});
await test('一分钟出头没来一点才算断；有一点来就接着等；不看了马上停', async () => {
  const over = (p) => { let r; void p.then((x) => { r = x; }); return async (ms) => { mock.timers.tick(ms); await settle(); return r?.ok === false ? r.why.text : r; }; };
  start(() => undefined); let after = over(lookAt(FILE, live())); await settle(); assert.equal(await after(64_000), undefined); assert.equal(await after(1_500), '那台电脑这会儿没回话。');
  after = over(fetchFile(FILE, live())); await settle(); assert.equal(await after(64_000), undefined); assert.equal(await after(1_500), '那台电脑这会儿没回话。');
  let feed; start((_, signal) => new Response(new ReadableStream({ start(c) { feed = c; signal.addEventListener('abort', () => c.error(new DOMException('synthetic', 'AbortError'))); } }), { headers: { 'content-length': '9' } })); after = over(fetchFile(FILE, live())); await settle();
  for (const word of ['三', '号']) { assert.equal(await after(60_000), undefined); feed.enqueue(bytes(word)); await settle(); } assert.equal(await after(60_000), undefined); feed.enqueue(bytes('泵')); feed.close(); await settle(); assert.equal((await after(0)).ok, true);
  const quit = new AbortController(); start(() => undefined); after = over(fetchFile(FILE, quit.signal)); await settle(); quit.abort(); assert.equal(await after(0), '连不上市场。');
  for (const again of [fetchFile, lookAt]) assert.equal(await over(again(FILE, quit.signal))(0), '连不上市场。');
});
await test('同时最多几样：别的排着，哪一样坏了也轮得到下一样', async () => {
  const lane = atMost(2), order = [], ends = [], run = (n) => lane(() => { order.push(n); return new Promise((ok, no) => { ends[n] = [ok, no]; }); }).catch(() => {});
  for (let n = 0; n < 4; n++) void run(n); await settle(); assert.deepEqual(order, [0, 1]); ends[0][1](new Error('synthetic')); await settle(); assert.deepEqual(order, [0, 1, 2]); ends[1][0](); ends[2][0](); await settle(); assert.deepEqual(order, [0, 1, 2, 3]); ends[3][0](); await settle(); void run(4); void run(5); void run(6); await settle(); assert.deepEqual(order.slice(4), [4, 5]);
});

console.log('四、交给官方预览的那几样读法');
const FOUND = { full: '/合成/巡检/交付/a&b.md', bytes: 9, version: 'v1' }, heard = () => { const all = { told: [], wants: [], missed: [], renewed: [], loose: [] }; return { all, hears: { loose: (x) => all.loose.push(x), tell: (...x) => all.told.push(x), wants: (x) => all.wants.push(x), missed: (x) => all.missed.push(x), renewed: (x) => all.renewed.push(x) } }; };
const node = (files) => (url) => { const at = new URL(url, 'http://x'), path = at.searchParams.get('path'), body = files[path]; return at.pathname.endsWith('/files') ? found({ version: 'v2', bytes: 12 }) : body === undefined ? [404, { ok: false, code: 'not-found' }] : body instanceof Response ? body : sent([body]); };
await test('字一页一页给，整份给字节；换一种看法不用重取；同一种接连要两遍，是点了「重新读取」：重取，也问它现在多大', async () => {
  const { all, hears } = heard(), f = openFile(FILE, FOUND, hears); start(node({ [FILE.path]: 'a\nb\n' }));
  const first = await f.read('s', 'x', {}, live()); assert.deepEqual(first, { ok: true, value: { absolutePath: FOUND.full, version: 'v1.1', offset: 1, bytes: 4, text: 'a\nb', lines: 2, eof: true } }); assert.deepEqual(all.told.at(-1), [0, 0], '取完了说一声');
  const whole = await f.readBytes('s', 'x', {}, live()); assert.equal(new TextDecoder().decode(whole.value.data), 'a\nb\n'); assert.equal(whole.value.version, 'v1.1'); assert.equal(got.length, 1, '换一种看法'); await f.read('s', 'x', { offset: 1 }, live()); assert.equal(got.length, 1);
  start(node({ [FILE.path]: 'a\nb\nc\n' })); const again = await f.read('s', 'x', { offset: 1 }, live()); await settle(); assert.equal(again.value.text, 'a\nb\nc'); assert.equal(again.value.version, 'v1.2', '号变了，它才知道换'); assert.deepEqual(asked().map(([what]) => what).sort(), ['file', 'files']); assert.deepEqual(all.renewed.map((x) => x.bytes), [12]);
  assert.equal((await f.read('s', 'x', { offset: 3 }, live())).value.text, 'c'); assert.equal(got.length, 2, '往后翻的不重取');
});
await test('挤在一起没换行的 JSON：排开了给，说一声行号对不上；重新读取以后不挤了的，也说一声', async () => {
  const { all, hears } = heard(), DATA = { ...FILE, path: '交付/读数.json' }, f = openFile(DATA, FOUND, hears), packed = JSON.stringify(Array(200).fill({ 泵: '三号' })); start(node({ [DATA.path]: packed }));
  const first = await f.read('s', 'x', {}, live()); assert.equal(first.value.text, JSON.stringify(JSON.parse(packed), null, 2)); assert.equal(first.value.lines, 602); assert.equal(first.value.bytes, bytes(packed).length, '多大照原来的说'); assert.deepEqual(all.loose, [true]);
  start(node({ [DATA.path]: '{\n}' })); assert.equal((await f.read('s', 'x', { offset: 1 }, live())).value.text, '{\n}'); assert.deepEqual(all.loose, [true, false]); await settle();
});
await test('没取到的：写着为什么，带着它要找的那几样；不是字的写明还看不了；不盯着改没改', async () => {
  const f = openFile(FILE, FOUND); start(node({})); const no = { ok: false, error: { code: 'wm-file/refused', message: '找不到这个文件：可能还没写出来，也可能挪走、改名了。', details: {} } };
  assert.deepEqual([await f.read('s', 'x', {}, live()), await f.readBytes('s', 'x', {}, live())], [no, no]); start(node({ [FILE.path]: `a${NUL}` })); assert.equal((await f.read('s', 'x', {}, live())).error.code, 'workspace-file/not-text'); assert.equal((await f.changes()).error.code, 'workspace-file/watch-unsupported');
  start(node({ [FILE.path]: 'a' })); assert.equal((await f.read('s', 'x', {}, live())).value.text, 'a', '再要一遍就好');
});
await test('网页：外面要的、旁边的图说一声；旁边的样式、脚本接在它找到的地方后面取，一样没取到的空着给，不连累整张', async () => {
  const { all, hears } = heard(), PAGE = { ...FILE, path: S`交付\报告.html` }, at = { ...FOUND, full: S`D:\合成\交付\报告.html` }, f = openFile(PAGE, at, hears);
  start(node({ [PAGE.path]: '<img src="图.png"><script src="https://cdn.synthetic.invalid/x.js"></script>', [S`D:\合成\交付\样式\a.css`]: 'b{}', [S`D:\合成\交付\bin.js`]: `a${NUL}`, [S`D:\合成\交付\大.js`]: sent(['a'], 5 * 1024 * 1024) }));
  await f.readBytes('s', 'x', {}, live()); assert.deepEqual(all.wants, [{ http: false, pictures: 1 }]);
  const beside = async (path) => { const r = await f.readBytes('s', path, { baseFile: '交付/报告.html' }, live()); return [r.ok, r.value.absolutePath, new TextDecoder().decode(r.value.data)]; };
  assert.deepEqual([await beside('样式/a.css'), await beside('没有.js'), await beside('bin.js'), await beside('大.js')], [[true, S`D:\合成\交付\样式\a.css`, 'b{}'], [true, S`D:\合成\交付\没有.js`, ''], [true, S`D:\合成\交付\bin.js`, ''], [true, S`D:\合成\交付\大.js`, '']]);
  assert.deepEqual(all.missed, ['没有.js', 'bin.js', '大.js']); assert.ok(asked().every(([, q]) => q.at === '107' && q.session === FILE.session));
  start(() => undefined); for (let n = 0; n < 5; n++) void f.readBytes('s', `样式/${n}.css`, { baseFile: '交付/报告.html' }, live()); await settle(); assert.equal(got.length, 3, '那台一次只取三块，别的排着');
});

console.log(`\nfile-view-unit: ${passed} 过 / ${failed} 败`);
process.exit(failed ? 1 : 0);
