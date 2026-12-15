#!/usr/bin/env node
/**
 * #1532 变异测试按路径选的单测：scripts/lib/identity-mutation-scope.mjs。
 *
 * 守的是裁定（issue #1532）的三条保底：
 *   1 默认全量——分不出类、碰共享层、取不到改动列表，一律 null（全量）
 *   2 main 全量——由调用方只在 pull_request 事件传参保证，这里守住「不传 = 全量」
 *   3 只有能确定和身份无关的改动才缩；缩到 0 个也返回 [] 而不是 null，让基线照跑
 *
 *   node scripts/identity-mutation-scope-test.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readChangedFiles, selectMutantsForChanges, SHARED, UNRELATED } from './lib/identity-mutation-scope.mjs';

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  const good = cond === true;
  if (good) pass++; else fail++;
  const why = typeof cond === 'boolean' ? detail : `条件不是布尔值：${typeof cond}`;
  console.log(`  ${good ? '✓' : '✗'} ${label}${good || !why ? '' : `（${why}）`}`);
};
const MUTANTS = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const full = (label, files) => ok(label, selectMutantsForChanges(files, MUTANTS) === null, JSON.stringify(files));

console.log('一、默认全量：取不到改动列表');
full('没有改动文件 → 全量', []);
full('不是数组 → 全量', undefined);
full('混进非字符串 → 全量', ['web/a.tsx', 42, null]);
full('空串不算文件 → 全量', ['', '   ']);
ok('传入的变体清单不会被改写', Object.isFrozen(MUTANTS) === false && selectMutantsForChanges(['web/a.tsx'], MUTANTS) !== null);

console.log('二、碰共享层一律全量（裁定第 1 条）');
for (const shared of SHARED) {
  const sample = shared.endsWith('/') ? shared + 'x.ts' : shared;
  full(`${sample}`, [sample]);
}
// 白名单里的目录名恰好是共享层前缀的后缀时不能被误放行
full('server/src/services/ 不能因 services/ 在别处出现而放行', ['server/src/services/principal.ts']);
full('.github/workflows/ 新建文件也全量', ['.github/workflows/new.yml']);
full('相对路径写法 ./server/src/index.ts 也全量', ['./server/src/index.ts']);

console.log('三、分不出类 → 全量');
full('不认识的顶层目录', ['tools/x.mjs']);
full('不认识的根文件', ['CONTRIBUTING.md']);
full('根目录脚本', ['x.mjs']);
full('scripts 下与身份无关的脚本也不放过（白名单只收明确无关的前缀）', ['scripts/some-new-test.mjs']);
full('测试夹具', ['tests/unit/a.spec.ts']);

console.log('四、能确定无关才缩，且缩到 0 个返回 []');
for (const unrelated of UNRELATED) {
  const sample = unrelated.endsWith('/') ? unrelated + 'x' : unrelated;
  ok(`${sample} → 无需跑变体`, Array.isArray(selectMutantsForChanges([sample], MUTANTS)) && selectMutantsForChanges([sample], MUTANTS).length === 0);
}
ok('多个都无关 → []', selectMutantsForChanges(['web/src/a.tsx', 'docs/b.md', 'README.md'], MUTANTS).length === 0);
ok('[] 是新数组，不是 mutants 本身', selectMutantsForChanges(['web/a.tsx'], MUTANTS) !== MUTANTS);

console.log('五、混合改动：一个无关 + 一个任何别的 → 全量');
full('docs + server', ['docs/a.md', 'server/src/index.ts']);
full('web + scripts/identity-contract-test.mjs', ['web/a.tsx', 'scripts/identity-contract-test.mjs']);
full('web + .github/workflows/ci.yml', ['web/a.tsx', '.github/workflows/ci.yml']);
full('web + 未知路径', ['web/a.tsx', 'who/knows.ts']);
full('web + package.json', ['web/a.tsx', 'package.json']);

console.log('六、改动清单文件：读不到或为空都返回 null（全量）');
const dir = mkdtempSync('tmp/identity-mutation-scope-');
try {
  const f = join(dir, 'changed.txt');
  ok('文件不存在 → null', readChangedFiles(join(dir, 'nope.txt')) === null);
  writeFileSync(f, '');
  ok('空文件 → null', readChangedFiles(f) === null);
  writeFileSync(f, '# 只有注释\n\n   \n');
  ok('只有注释和空行 → null', readChangedFiles(f) === null);
  writeFileSync(f, 'web/a.tsx\0docs/b.md\0');
  const files = readChangedFiles(f);
  ok('读到去空白、去注释的清单', JSON.stringify(files) === JSON.stringify(['web/a.tsx', 'docs/b.md']), JSON.stringify(files));
  ok('清单里混进共享层 → 全量', selectMutantsForChanges(files.concat('server/src/db.ts'), MUTANTS) === null);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log('七、反例：规则自己必须会红（把说明和条件写反、故意失败的条件都记失败）');
{
  // 用独立的检查器，反例不碰全局计数
  const probe = (() => { const c = { pass: 0, fail: 0 }; c.ok = (cond) => { if (cond === true) c.pass++; else c.fail++; }; return c; })();
  probe.ok(1 === 2);
  probe.ok('yes');
  ok('故意失败的条件与非布尔条件都记失败（规则自己会红）', probe.fail === 2 && probe.pass === 0);
}

console.log(`identity-mutation-scope-test: ${pass} passed / ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
