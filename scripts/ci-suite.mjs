#!/usr/bin/env node
/**
 * CI 测试套件：按脚本自己写的归属自动收集，再逐个跑。
 *
 * 为什么有它：身份套件原来在 ci.yml 里用一行 && 串起四十多个脚本，每个新增测试的 PR 都改同一行，
 * 两个 PR 各加一项就必然合并冲突。现在新增测试只在测试脚本开头写一行归属，不改 ci.yml。
 *
 * 归属写法：脚本开头 20 行内单独一行 `// ci-suite: <套件名>`（只放在 scripts/ 下一层的 .mjs）。
 * 用法：
 *   node scripts/ci-suite.mjs <套件名>          按文件名排序逐个跑，遇到第一个失败就停（和原来 && 一样）
 *   node scripts/ci-suite.mjs <套件名> --list   只列出收集到的脚本
 * 收集到 0 个、套件名写法不对都直接失败，不会空跑成绿。
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SUITE_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const MARKER_RE = /^\/\/ ci-suite: ([a-z][a-z0-9-]{0,31})\s*$/;
const HEAD_LINES = 20;

/** 脚本正文写的套件名；没写就是 null。只看开头 20 行，只认整行一条标记。 */
export function suiteOf(text) {
  for (const line of String(text).split('\n').slice(0, HEAD_LINES)) {
    const m = MARKER_RE.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** ci.yml 里实际调用了哪些套件（`node scripts/ci-suite.mjs <名>`）。 */
export function suitesRunIn(ciText) {
  return new Set([...String(ciText).matchAll(/node scripts\/ci-suite\.mjs ([a-z][a-z0-9-]{0,31})(?![a-z0-9-])/g)].map((m) => m[1]));
}

/** 收集某套件的脚本：scripts/ 下一层的 .mjs，按文件名排序，返回 `scripts/<文件名>`。 */
export function collectSuite(root, name) {
  const dir = join(root, 'scripts');
  return readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== 'ci-suite.mjs').sort()
    .filter((f) => suiteOf(readFileSync(join(dir, f), 'utf8')) === name)
    .map((f) => `scripts/${f}`);
}

function main(argv) {
  const [name, ...rest] = argv;
  const listOnly = rest.includes('--list');
  if (!name || !SUITE_NAME_RE.test(name) || rest.some((a) => a !== '--list')) {
    console.error('用法：node scripts/ci-suite.mjs <套件名> [--list]');
    return 2;
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = collectSuite(root, name);
  if (files.length === 0) {
    console.error(`套件「${name}」一个脚本也没收集到：检查脚本开头是否写了 // ci-suite: ${name}`);
    return 1;
  }
  console.log(`套件「${name}」收集到 ${files.length} 个脚本：\n${files.map((f) => '  ' + f).join('\n')}`);
  if (listOnly) return 0;
  for (const f of files) {
    console.log(`\n=== ${f}`);
    const r = spawnSync(process.execPath, [f], { cwd: root, stdio: 'inherit' });
    if (r.status !== 0) {
      console.error(`套件「${name}」在 ${f} 失败（退出 ${r.status ?? r.signal}），后面的脚本不再跑`);
      return r.status || 1;
    }
  }
  console.log(`\n套件「${name}」${files.length} 个脚本全部通过`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
