#!/usr/bin/env node
/**
 * #1532 回放：对最近的 PR 逐张算「按路径选」会跑多少变体、省多少时间。
 *
 * 只读。改动清单取每张 PR 的真实文件列表（gh pr view --json files），
 * 用与 CI 同一个纯函数（scripts/lib/identity-mutation-scope.mjs）求值，不另写一套规则。
 *
 *   node scripts/identity-mutation-scope-replay.mjs <PR 号>[,<PR 号>...]
 */
import { execFileSync } from 'node:child_process';
import { selectMutantsForChanges } from './lib/identity-mutation-scope.mjs';

const REPO = 'NelsonLongxiang/workbench-market';
const ids = String(process.argv[2] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (ids.length === 0) { console.error('用法：node scripts/identity-mutation-scope-replay.mjs <PR 号>[,...]'); process.exit(2); }

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const mutants = gh(['api', `repos/${REPO}/contents/scripts/identity-seam-mutation.mjs?ref=main`]).length; // 触达一次确保 gh 可用
const listOut = execFileSync('node', ['scripts/identity-seam-mutation.mjs', '--list'], { encoding: 'utf8' });
const TOTAL = listOut.split('\n').filter((l) => l.includes('\t')).length;
// 全量基线：取 issue #1532 的实测，每个变体约 9 秒墙钟（--jobs 2），基线自检约 5.5 分钟
const BASELINE_MIN = 5.5, PER_MUTANT_SEC = 9;

const rows = [];
for (const id of ids) {
  const pr = JSON.parse(gh(['pr', 'view', id, '-R', REPO, '--json', 'number,title,state,mergedAt,files,baseRefName']));
  const files = pr.files.map((f) => f.path);
  const picked = selectMutantsForChanges(files, []);
  const run = picked === null ? TOTAL : picked.length;
  const minutes = picked === null ? BASELINE_MIN + (TOTAL * PER_MUTANT_SEC) / 60 : BASELINE_MIN + (run * PER_MUTANT_SEC) / 60;
  const full = BASELINE_MIN + (TOTAL * PER_MUTANT_SEC) / 60;
  rows.push({ n: pr.number, state: pr.state, files: files.length, run, verdict: picked === null ? '全量' : '只跑基线', savedMin: Math.round(full - minutes), estMin: Math.round(minutes), title: pr.title, paths: files });
}
for (const r of rows) {
  const sample = r.paths.filter((p) => !/^(web|docs)\//.test(p)).slice(0, 3).join(', ') || r.paths[0];
  console.log(`#${r.n} ${r.state}	文件 ${r.files}	变体 ${r.run}/${TOTAL}	${r.verdict}	预计 ${r.estMin} 分钟	省 ${r.savedMin} 分钟	${r.title.slice(0, 36)}`);
  console.log(`      触发全量的路径：${sample || '(无)'}`);
}
const scoped = rows.filter((r) => r.run === 0).length;
console.log(`\n合计 ${rows.length} 张：${scoped} 张缩到只跑基线，${rows.length - scoped} 张全量。变体总数 ${TOTAL}。`);
