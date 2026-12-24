/**
 * 第三方组件那一大块（vendor）的文件名只跟着第三方代码变（web/vite-vendor-surface.mjs）。
 * 真打两次包：一次照现在的源码，一次在一份副本里只动我们自己的代码——把谁先引用谁倒过来，多用几处已经在用的第三方名字，多一个文件。
 * 两次的 vendor 必须是同一个文件，否则每上线一批，每个人的浏览器都要把两兆多重下、重新编译一遍。
 * 副本建在 tmp/ 下，不碰 web/ 和 web/dist。用法：node scripts/vendor-surface-test.mjs
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'tmp'), { recursive: true });
const box = mkdtempSync(join(ROOT, 'tmp', 'vendor-surface-'));
const run = promisify(execFile);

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
  return { entry, vendor: vendor[0], bytes: statSync(join(web, 'dist', 'assets', vendor[0])).size, text: readFileSync(join(web, 'dist', 'assets', vendor[0]), 'utf8') };
}

let code = 1;
try {
  const same = copy('same'), moved = copy('moved');
  // 引用的先后全打乱：探针排在最前面，把首页入口已经在用的第三方名字倒着引用一遍
  const used = ['main.tsx', 'App.tsx'].flatMap((f) => [...readFileSync(join(ROOT, 'web', 'src', f), 'utf8').matchAll(/^import\s+(?!type\b)([^;'"]*?)\s*from\s*'([^.'][^']*)';/gm)]);
  const probe = used.reverse().map(([, spec, from], i) => ({ i, from, names: (/\{([^}]*)\}/.exec(spec)?.[1] ?? '').split(',').map((x) => x.trim().split(/\s+as\s+/)[0]).filter((x) => x && !x.startsWith('type ')).reverse(), whole: /^[A-Za-z_$]/.test(spec) }));
  const refs = probe.flatMap((p) => [...p.names.map((n) => `${n}_${p.i}`), ...(p.whole ? [`d_${p.i}`] : [])]);
  assert.ok(refs.length >= 10, `首页入口里只认出 ${refs.length} 个第三方名字，比较没有意义`);
  writeFileSync(join(moved, 'src', 'vendor-surface-probe.ts'), [
    ...probe.map((p) => `import ${[p.whole ? `d_${p.i}` : '', p.names.length ? `{ ${p.names.map((n) => `${n} as ${n}_${p.i}`).join(', ')} }` : ''].filter(Boolean).join(', ')} from '${p.from}';`),
    `export function vendorSurfaceProbe(): unknown[] { return [${refs.join(', ')}]; }`, ''].join('\n'));
  const main = join(moved, 'src', 'main.tsx');
  writeFileSync(main, `import { vendorSurfaceProbe } from './vendor-surface-probe';\n${readFileSync(main, 'utf8')}\n(window as unknown as { wmProbe?: unknown }).wmProbe = vendorSurfaceProbe();\n`);
  const [a, b] = await Promise.all([build(same), build(moved)]);
  console.log(`照现在：${a.entry}、${a.vendor}（${a.bytes} 字节）\n动过自己的代码：${b.entry}、${b.vendor}（${b.bytes} 字节）`);
  assert.notEqual(a.entry, b.entry, '自己的那一块没变：改动没进包，这次比较不算数');
  assert.equal(a.vendor, b.vendor, '只动了自己的代码，第三方那一块却换了名字');
  assert.ok(!/__ModuleLoader__/.test(a.text), '席位对话页的产物进了首屏的 vendor：没有它的加载器，整页白屏');
  console.log('✓ 只动自己的代码，第三方那一块还是同一个文件；对话页的产物没进来');
  code = 0;
} catch (e) { console.error(`✗ ${e.message}\n${String(e.stderr ?? '').split('\n').slice(0, 12).join('\n')}`); } finally { rmSync(box, { recursive: true, force: true }); }
process.exit(code);
