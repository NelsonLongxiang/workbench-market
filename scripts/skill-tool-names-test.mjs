#!/usr/bin/env node
/**
 * 技能正文里写到的 MCP 工具名都得是真有的（冷读第二组：入门技能里写的 app_publish 早就移除了，席位照着找不到）。
 *
 * 工具目录取 surfaces/mcp-tools.json（市场自己的工具的快照；它和代码对不上时 surface-snapshot 会先红）。
 * 扫 skills/ 下全部 .md：凡是「目录里某个工具名的头一段 + 下划线 + …」这种写法（app_…、workbench_…、dataset_…），
 * 都当成工具名来核，不在目录里就报出来（文件、行号、名字）。不是工具名、只是碰巧长得像的（比如字段 workbench_id），登记在下面的 NOT_TOOLS 里，写明是什么。
 * 上游聚合进来的工具（taste__* 这类）不在本地目录里，头一段也不和本地工具撞，不受这条检查。
 *
 *   node scripts/skill-tool-names-test.mjs                 测本仓库
 *   node scripts/skill-tool-names-test.mjs --root DIR      测另一棵目录树（变异测试用）
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--root');
const ROOT = resolve(arg >= 0 ? process.argv[arg + 1] : join(HERE, '..'));
/** 长得像工具名、其实不是的：名字 → 是什么 */
const NOT_TOOLS = new Map([
  ['report_id', '报告审阅看板与移动请求的报告编号字段（HTTP），不是 MCP 工具名'],
  ['view_version', '报告绑定和冻结来源的视图版本响应字段，不是工具名（#1113）'],
  ['view_sha256', '报告绑定和冻结来源的视图描述摘要响应字段，不是工具名（#1113）'],
  ['workbench_id', '数据视图台对应的市场台号（GET /api/bench-views 的字段）'],
  ['workbench_ids', '流程图节点引用的工作台登记号列表（server/src/sop-process.ts 的字段）'],
  ['result_ref', '大结果的引用：工具结果太大时应答里的字段（{ id, url, sha256, bytes, expires_at }），见 wm-capability-access'],
  ['result_id', 'wm-capability-access 例子里的占位 {{result_id}}：换成上一步 result_ref.id'],
  ['report_scope', 'access_request 的报告治理授权范围字段（server/src/mcp-tools.ts），不是工具名'],
  ['report_image_unavailable', '生成报告时图片取不到的错误代号（server/src/services/bench-report.ts 的 details），见 wm-reports「图片」，不是工具名'],
  ['image_changed', '报告图片回读摘要变化时的错误代号（409 image_changed），见 wm-reports「图片」，不是工具名'],
  ['image_limit', '报告图片节点数或总字节数超限时的错误代号（server/src/services/report-compile.ts），见 wm-reports「图片」，不是工具名'],
  ['image_source_type', '报告图片节点引用非 image 列或参数时的错误代号（server/src/services/report-compile.ts），见 wm-reports「图片」，不是工具名'],
  ['report_only', '数据视图页签或块的「仅供报告取数」可见性字段（server/src/bench-views.ts），不是 MCP 工具名（#1237）'],
  ['knowledge_id', 'knowledge_tree_write 修改已有词条时的词条编号参数字段（server/src/knowledge-tree-mcp-tools.ts），不是 MCP 工具名'],
]);

const tools = new Set(JSON.parse(readFileSync(join(ROOT, 'surfaces/mcp-tools.json'), 'utf8')).map((x) => String(x).split(/\s+/)[0]));
const heads = [...new Set([...tools].map((n) => n.split('_')[0]))].sort((a, b) => b.length - a.length);
const RE = new RegExp(`(?<![A-Za-z0-9_./-])((?:${heads.join('|')})_[a-z0-9_]+)`, 'g');
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.md')) files.push(p); } };
walk(join(ROOT, 'skills'));

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const bad = [];
let seen = 0;
for (const f of files.sort()) {
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    for (const m of line.matchAll(RE)) {
      seen++;
      if (!tools.has(m[1]) && !NOT_TOOLS.has(m[1])) bad.push(`${relative(ROOT, f)}:${i + 1} ${m[1]}`);
    }
  });
}
ok(`工具目录读到了（${tools.size} 个），技能文件扫到了（${files.length} 份）`, tools.size > 20 && files.length > 5);
ok(`技能正文里写到的工具名（${seen} 处）都在工具目录里`, bad.length === 0, bad.join('；'));
ok('登记为「不是工具名」的，确实不是工具名', [...NOT_TOOLS.keys()].every((n) => !tools.has(n)));
console.log(`skill-tool-names-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
