/**
 * 第三方组件那一大块（vendor）的文件名只跟着第三方代码变（web/vite-vendor-surface.mjs）。
 * 真打两次包：一次照现在的源码，一次在一份副本里只动我们自己的代码——把谁先引用谁倒过来，多用几处已经在用的第三方名字。
 * 两次的 vendor 必须是同一个文件，否则每上线一批，每个人的浏览器都要把两兆多重下、重新编译一遍。
 * 顺带核打包时去掉的两句（web/vite-lazy-highlighter.mjs）：正好是它们，别的一个字不动。
 * 副本建在 tmp/ 下，不碰 web/ 和 web/dist。用法：node scripts/vendor-surface-test.mjs
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { withoutWarmUp, wmLazyHighlighter } from '../web/vite-lazy-highlighter.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'tmp'), { recursive: true });
const box = mkdtempSync(join(ROOT, 'tmp', 'vendor-surface-'));
const run = promisify(execFile);
/** 现在 238 万字节；对话页那一支要是整个进来就是 660 万 */
const FIRST_SCREEN_MAX = 3_000_000;

/** 一份能单独打包的副本：web/ 拷过来，别的都链回去 */
function copy(name) {
  const root = join(box, name); mkdirSync(root);
  for (const f of readdirSync(ROOT)) if (!['web', 'tmp', '.git', '.worktrees'].includes(f)) symlinkSync(join(ROOT, f), join(root, f));
  cpSync(join(ROOT, 'web'), join(root, 'web'), { recursive: true, filter: (p) => !['node_modules', 'dist'].includes(basename(p)) });
  symlinkSync(join(ROOT, 'web', 'node_modules'), join(root, 'web', 'node_modules'));
  return join(root, 'web');
}
async function build(web) {
  await run(process.execPath, [join('node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'error'], { cwd: web, maxBuffer: 1 << 26 });
  const files = readdirSync(join(web, 'dist', 'assets')).filter((f) => /^(index|vendor)-.*\.js$/.test(f));
  const entry = /assets\/(index-[\w-]+\.js)/.exec(readFileSync(join(web, 'dist', 'index.html'), 'utf8'))[1];
  const vendor = files.filter((f) => f.startsWith('vendor-'));
  assert.equal(vendor.length, 1, `vendor 应该只有一块：${vendor}`);
  return { entry, vendor: vendor[0], bytes: statSync(join(web, 'dist', 'assets', vendor[0])).size };
}

/** DSH 的组件包预先编译上色规则的两句，照它现在的写法：一装上就先建好、建的时候三种语言都编译一遍 */
const AT_ONCE = 'setTimeout(() => {\n\thighlighter();\n}, 0).unref?.();';
const ALL_THREE = '\tfor (const sample of BOOT_GRAMMAR_WARMUPS) instance.codeToTokens(sample.code, {\n\t\tlang: sample.lang,\n\t\ttheme: "css-variables",\n\t\ttokenizeTimeLimit: 0\n\t});';

let code = 1;
try {
  const whole = readFileSync(createRequire(join(ROOT, 'web', 'package.json')).resolve('@deepseek-ai/dsh-client-ui-primitives'), 'utf8');
  assert.equal(withoutWarmUp(whole), whole.split(AT_ONCE).join('').split(ALL_THREE).join(''), '去掉的不只是那两句，或者没去掉');
  for (const [said, a, b] of [[AT_ONCE, ', 0)', ', 50)'], [ALL_THREE, 'of BOOT_GRAMMAR_WARMUPS', 'of WARMUPS']]) for (const other of ['', said.replace(a, b), `${said}\n${said}`]) assert.throws(() => withoutWarmUp(whole.replace(said, () => other)), /应该正好 1 处/, '上游换了写法却照样打包：预先编译又悄悄回来了');
  /** 打包走到末尾停不停：经过了哪个文件、是不是别处先坏了 */
  const stops = (id, broken) => { const plugin = wmLazyHighlighter(); let said = false; if (id) plugin.transform(whole, id); plugin.buildEnd.call({ error: () => { said = true; } }, broken); return said; };
  assert.deepEqual([stops('/合成/dsh-client-ui-primitives/lib/index.js'), stops('/合成/别的包/lib/index.js'), stops(), stops(undefined, new Error('别处先坏了'))], [false, true, true, false], '从头到尾没见到那个组件包，要停下来；别处先坏了的不插嘴');
  console.log('✓ 打开会话时不预先编译上色规则：去掉的正好是那两句，上游换了写法、换了地方就停下来');
  const same = copy('same'), moved = copy('moved');
  // 引用的先后全打乱：把首页入口已经在用的第三方名字，倒着在 main.tsx 最前面再引用一遍
  const used = ['main.tsx', 'App.tsx'].flatMap((f) => [...readFileSync(join(ROOT, 'web', 'src', f), 'utf8').matchAll(/^import\s+(?!type\b)([^;'"]*?)\s*from\s*'([^.'][^']*)';/gm)]);
  const probe = used.reverse().map(([, spec, from], i) => ({ i, from, whole: /^[A-Za-z_$]/.test(spec), names: (/\{([^}]*)\}/.exec(spec)?.[1] ?? '').split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter((x) => x && !x.startsWith('type ')).reverse() }));
  const refs = probe.flatMap((p) => [...p.names.map((n) => `${n}_${p.i}`), ...(p.whole ? [`d_${p.i}`] : [])]);
  assert.ok(refs.length >= 10, `首页入口里只认出 ${refs.length} 个第三方名字，比较没有意义`);
  // 再加一个最先执行的小文件，先用别处后用的两个老式包：它们之间共用的那几样东西也会换先后
  writeFileSync(join(moved, 'src', 'vendor-surface-probe.ts'), "import { flushSync } from 'react-dom';\nimport { createElement } from 'react';\nexport const probed = [flushSync, createElement];\n");
  const main = join(moved, 'src', 'main.tsx');
  writeFileSync(main, [
    "import { probed } from './vendor-surface-probe';",
    ...probe.map((p) => `import ${[p.whole ? `d_${p.i}` : '', p.names.length ? `{ ${p.names.map((n) => `${n} as ${n}_${p.i}`).join(', ')} }` : ''].filter(Boolean).join(', ')} from '${p.from}';`),
    readFileSync(main, 'utf8'), `(window as unknown as { wmProbe?: unknown }).wmProbe = [probed, ${refs.join(', ')}];`, ''].join('\n'));
  const [a, b] = await Promise.all([build(same), build(moved)]);
  console.log(`照现在：${a.entry}、${a.vendor}（${a.bytes} 字节）\n动过自己的代码：${b.entry}、${b.vendor}（${b.bytes} 字节）`);
  assert.notEqual(a.entry, b.entry, '自己的那一块没变：改动没进包，这次比较不算数');
  assert.equal(a.vendor, b.vendor, '只动了自己的代码，第三方那一块却换了名字');
  assert.ok(a.bytes < FIRST_SCREEN_MAX, `首屏的第三方代码有 ${a.bytes} 字节，超过 ${FIRST_SCREEN_MAX}：多半把只有对话页、图表才用的库带进来了`);
  console.log('✓ 只动自己的代码，第三方那一块还是同一个文件；大小也在上限之内');
  code = 0;
} catch (e) { console.error(`✗ ${e.message}\n${String(e.stderr ?? '').split('\n').slice(0, 12).join('\n')}`); } finally { rmSync(box, { recursive: true, force: true }); }
process.exit(code);
